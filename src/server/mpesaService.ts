import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  complianceSettings,
  notifications,
  paymentTransactions,
  users,
} from '../db/schema.ts';
import { logAudit, recordDoubleEntry } from '../db/repository.ts';
import { aviatorEngine } from './aviatorEngine.ts';

const MIN_DEPOSIT_KES = 10;
const MAX_DEPOSIT_KES = 70000;

// Ephemeral HMAC key for verifying sandbox callback signatures
const CALLBACK_HMAC_SECRET =
  process.env['MPESA_CALLBACK_SECRET'] || crypto.randomBytes(32).toString('hex');

export function normalizeKenyanPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (/^254(7|1)\d{8}$/.test(digits)) return digits;
  if (/^0(7|1)\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^(7|1)\d{8}$/.test(digits)) return `254${digits}`;
  return null;
}

export function signSandboxCallback(checkoutRequestId: string, resultCode: number): string {
  return crypto
    .createHmac('sha256', CALLBACK_HMAC_SECRET)
    .update(`${checkoutRequestId}:${resultCode}`)
    .digest('hex');
}

export function verifySandboxCallbackSignature(
  checkoutRequestId: string,
  resultCode: number,
  signature: string,
): boolean {
  const expected = signSandboxCallback(checkoutRequestId, resultCode);
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}

function getDarajaConfig() {
  const consumerKey = (process.env['MPESA_CONSUMER_KEY'] || '').trim();
  const consumerSecret = (process.env['MPESA_CONSUMER_SECRET'] || '').trim();
  const shortcode = (process.env['MPESA_SHORTCODE'] || '174379').trim();
  const partyB = (process.env['MPESA_PARTY_B'] || shortcode).trim();
  const passkey = (process.env['MPESA_PASSKEY'] || '').trim();
  const transactionType =
    process.env['MPESA_TRANSACTION_TYPE'] === 'CustomerBuyGoodsOnline'
      ? 'CustomerBuyGoodsOnline'
      : 'CustomerPayBillOnline';
  const isProd = (process.env['MPESA_ENV'] || '').trim().toLowerCase() === 'production';
  const baseUrl = isProd ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
  const hasCreds = Boolean(consumerKey && consumerSecret && passkey);
  return {
    consumerKey,
    consumerSecret,
    shortcode,
    partyB,
    passkey,
    transactionType,
    isProd,
    baseUrl,
    hasCreds,
  };
}

async function fetchDarajaAccessToken(): Promise<string> {
  const cfg = getDarajaConfig();
  const authTokenRes = await fetch(
    `${cfg.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
    {
      headers: {
        Authorization: `Basic ${Buffer.from(`${cfg.consumerKey}:${cfg.consumerSecret}`).toString('base64')}`,
      },
    },
  );
  if (!authTokenRes.ok) {
    throw new Error(`Safaricom Daraja OAuth failed (HTTP ${authTokenRes.status}). Check MPESA_CONSUMER_KEY and MPESA_CONSUMER_SECRET.`);
  }
  const tokenJson = (await authTokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new Error('Missing Daraja OAuth access token.');
  }
  return tokenJson.access_token;
}

function buildDarajaTimestampAndPassword(shortcode: string, passkey: string): {
  timestamp: string;
  password: string;
} {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const timestamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const password = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
  return { timestamp, password };
}

async function initiateRealDarajaStkPush(params: {
  phone: string;
  amountKes: number;
  accountRef: string;
  originUrl?: string;
}): Promise<{ CheckoutRequestID: string; MerchantRequestID: string; CustomerMessage: string }> {
  const cfg = getDarajaConfig();
  const baseCallbackOrigin =
    (process.env['APP_URL'] || params.originUrl || 'http://localhost:3000').replace(/\/$/, '');
  const callbackSecret = (process.env['MPESA_CALLBACK_SECRET'] || '').trim();
  const callbackUrl =
    (process.env['MPESA_CALLBACK_URL'] || '').trim() ||
    `${baseCallbackOrigin}/api/payments/mpesa/callback${callbackSecret ? `?token=${encodeURIComponent(callbackSecret)}` : ''}`;

  const accessToken = await fetchDarajaAccessToken();
  const { timestamp, password } = buildDarajaTimestampAndPassword(cfg.shortcode, cfg.passkey);

  const stkRes = await fetch(`${cfg.baseUrl}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      BusinessShortCode: cfg.shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: cfg.transactionType,
      Amount: Math.round(params.amountKes),
      PartyA: params.phone,
      PartyB: cfg.partyB,
      PhoneNumber: params.phone,
      CallBackURL: callbackUrl,
      AccountReference: params.accountRef.slice(0, 12),
      TransactionDesc: 'AVIATOR X Deposit',
    }),
  });

  const stkJson = (await stkRes.json().catch(() => ({}))) as {
    CheckoutRequestID?: string;
    MerchantRequestID?: string;
    CustomerMessage?: string;
    ResponseCode?: string;
    errorMessage?: string;
    ResponseDescription?: string;
  };

  if (!stkRes.ok || !stkJson.CheckoutRequestID) {
    throw new Error(
      stkJson.errorMessage ||
        stkJson.ResponseDescription ||
        `Safaricom Daraja STK Push rejected (HTTP ${stkRes.status}).`,
    );
  }

  return {
    CheckoutRequestID: stkJson.CheckoutRequestID,
    MerchantRequestID: stkJson.MerchantRequestID || `MR_${Date.now()}`,
    CustomerMessage:
      stkJson.CustomerMessage ||
      'M-PESA STK Push sent to your phone. Enter your M-PESA PIN on your handset to complete.',
  };
}

export async function queryDarajaStkStatus(checkoutRequestId: string): Promise<{
  status: 'PENDING' | 'COMPLETED' | 'FAILED';
  resultCode?: number;
  resultDesc?: string;
} | null> {
  const cfg = getDarajaConfig();
  if (!cfg.hasCreds) return null;
  try {
    const accessToken = await fetchDarajaAccessToken();
    const { timestamp, password } = buildDarajaTimestampAndPassword(cfg.shortcode, cfg.passkey);
    const res = await fetch(`${cfg.baseUrl}/mpesa/stkpushquery/v1/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        BusinessShortCode: cfg.shortcode,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: checkoutRequestId,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ResultCode?: string | number;
      ResultDesc?: string;
      errorCode?: string;
    };
    if (data.errorCode === '500.001.1001') {
      return { status: 'PENDING', resultDesc: 'Waiting for M-PESA PIN confirmation on your phone...' };
    }
    if (data.ResultCode !== undefined && data.ResultCode !== null && String(data.ResultCode) !== '') {
      const code = Number(data.ResultCode);
      if (code === 0) {
        return {
          status: 'COMPLETED',
          resultCode: 0,
          resultDesc: data.ResultDesc || 'The service request is processed successfully.',
        };
      }
      return {
        status: 'FAILED',
        resultCode: Number.isFinite(code) ? code : 1032,
        resultDesc: data.ResultDesc || 'M-PESA payment was cancelled or failed.',
      };
    }
    return { status: 'PENDING', resultDesc: 'Waiting for M-PESA confirmation...' };
  } catch {
    return null;
  }
}

export async function createMpesaStkPush(params: {
  userId: number;
  uid: string;
  email: string;
  phone: string;
  amountKes: number;
  idempotencyKey: string;
  originUrl?: string;
}) {
  const normalizedPhone = normalizeKenyanPhone(params.phone);
  if (!normalizedPhone) {
    throw new Error('Enter a valid Kenyan M-PESA phone number (e.g. 0712345678 or 254712345678).');
  }

  const amount = Math.round(Number(params.amountKes));
  if (!Number.isFinite(amount) || amount < MIN_DEPOSIT_KES || amount > MAX_DEPOSIT_KES) {
    throw new Error(`Deposit amount must be between KSh ${MIN_DEPOSIT_KES} and KSh ${MAX_DEPOSIT_KES.toLocaleString()}.`);
  }

  // Idempotency guard: return existing transaction if already submitted
  const existing = await db
    .select()
    .from(paymentTransactions)
    .where(eq(paymentTransactions.idempotencyKey, params.idempotencyKey));
  if (existing.length > 0) {
    const tx = existing[0];
    const darajaSent = tx.environment === 'PRODUCTION' || getDarajaConfig().hasCreds;
    return {
      transaction: tx,
      mode: tx.environment,
      darajaSent,
      sandboxConfirmSignature:
        !darajaSent && tx.status === 'PENDING'
          ? signSandboxCallback(tx.checkoutRequestId, 0)
          : undefined,
      sandboxCancelSignature:
        !darajaSent && tx.status === 'PENDING'
          ? signSandboxCallback(tx.checkoutRequestId, 1032)
          : undefined,
      customerMessage:
        tx.status === 'PENDING'
          ? 'STK Push already initiated. Check your M-PESA handset prompt.'
          : `Transaction already finalized (${tx.status}).`,
    };
  }

  const [compliance] = await db
    .select()
    .from(complianceSettings)
    .where(eq(complianceSettings.key, 'global'));

  const cfg = getDarajaConfig();
  const canUseProd = Boolean(
    cfg.hasCreds &&
      cfg.isProd &&
      (compliance?.mpesaProductionEnabled ?? true) &&
      (compliance?.realMoneyEnabled ?? true),
  );

  const environment: 'SANDBOX' | 'PRODUCTION' = canUseProd ? 'PRODUCTION' : 'SANDBOX';
  let checkoutRequestId = `ws_CO_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  let merchantRequestId = `MR_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  let customerMessage =
    'Enter your M-PESA PIN below to confirm your sandbox deposit.';
  let darajaSent = false;

  if (cfg.hasCreds) {
    try {
      const darajaRes = await initiateRealDarajaStkPush({
        phone: normalizedPhone,
        amountKes: amount,
        accountRef: `AVX-${params.userId}`,
        originUrl: params.originUrl,
      });
      checkoutRequestId = darajaRes.CheckoutRequestID;
      merchantRequestId = darajaRes.MerchantRequestID;
      customerMessage = darajaRes.CustomerMessage;
      darajaSent = true;
    } catch (err) {
      if (cfg.isProd) {
        throw err instanceof Error
          ? err
          : new Error('Unable to send Safaricom M-PESA STK Push. Verify Daraja credentials.');
      }
      console.error('Daraja Sandbox API call fell back to local sandbox simulator:', err);
    }
  }

  const [tx] = await db
    .insert(paymentTransactions)
    .values({
      userId: params.userId,
      idempotencyKey: params.idempotencyKey,
      provider: 'MPESA_DARAJA',
      environment,
      phone: normalizedPhone,
      amountKes: amount,
      currency: 'KES',
      checkoutRequestId,
      merchantRequestId,
      status: 'PENDING',
      accountCreditType: 'SANDBOX_CASH',
    })
    .returning();

  // Save phone on profile for convenience
  await db
    .update(users)
    .set({ phone: normalizedPhone })
    .where(eq(users.id, params.userId));

  await logAudit({
    actorUserId: params.userId,
    actorEmail: params.email,
    actorRole: 'USER',
    action: 'MPESA_STK_PUSH_INITIATED',
    targetType: 'payment_transactions',
    targetId: String(tx.id),
    details: { amountKes: amount, phone: normalizedPhone, environment, darajaSent, checkoutRequestId },
  });

  return {
    transaction: tx,
    mode: environment,
    darajaSent,
    sandboxConfirmSignature: !darajaSent ? signSandboxCallback(checkoutRequestId, 0) : undefined,
    sandboxCancelSignature: !darajaSent ? signSandboxCallback(checkoutRequestId, 1032) : undefined,
    customerMessage,
  };
}

export async function checkMpesaTransactionStatus(params: {
  userId: number;
  checkoutRequestId: string;
}) {
  const [tx] = await db
    .select()
    .from(paymentTransactions)
    .where(eq(paymentTransactions.checkoutRequestId, params.checkoutRequestId));

  if (!tx || tx.userId !== params.userId) {
    throw new Error('Transaction not found.');
  }

  if (tx.status !== 'PENDING') {
    const [u] = await db.select().from(users).where(eq(users.id, tx.userId));
    return {
      status: tx.status,
      transaction: tx,
      sandboxCashBalance: u?.sandboxCashBalance ?? 0,
      resultDesc: tx.resultDesc || undefined,
    };
  }

  const queryRes = await queryDarajaStkStatus(tx.checkoutRequestId);
  if (queryRes && queryRes.status !== 'PENDING') {
    const reconciled = await processMpesaCallback({
      checkoutRequestId: tx.checkoutRequestId,
      resultCode: queryRes.status === 'COMPLETED' ? 0 : (queryRes.resultCode ?? 1032),
      resultDesc: queryRes.resultDesc || '',
    });
    return {
      status: reconciled.transaction.status,
      transaction: reconciled.transaction,
      sandboxCashBalance: reconciled.sandboxCashBalance,
      resultDesc: reconciled.transaction.resultDesc || queryRes.resultDesc,
    };
  }

  const [u] = await db.select().from(users).where(eq(users.id, tx.userId));
  return {
    status: 'PENDING',
    transaction: tx,
    sandboxCashBalance: u?.sandboxCashBalance ?? 0,
    resultDesc: queryRes?.resultDesc || 'Waiting for M-PESA PIN confirmation on your phone...',
  };
}

export async function processMpesaCallback(params: {
  checkoutRequestId: string;
  resultCode: number;
  resultDesc: string;
  mpesaReceipt?: string;
  rawCallback?: Record<string, unknown>;
}) {
  const [tx] = await db
    .select()
    .from(paymentTransactions)
    .where(eq(paymentTransactions.checkoutRequestId, params.checkoutRequestId));

  if (!tx) {
    throw new Error('CheckoutRequestID not found.');
  }

  // Strictly idempotent: never double-credit an already finalized transaction
  if (tx.status !== 'PENDING') {
    const [u] = await db.select().from(users).where(eq(users.id, tx.userId));
    return {
      alreadyProcessed: true,
      transaction: tx,
      sandboxCashBalance: u?.sandboxCashBalance ?? 0,
    };
  }

  if (params.resultCode === 0) {
    const receipt =
      params.mpesaReceipt ||
      `UBK${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    const [updatedTx] = await db
      .update(paymentTransactions)
      .set({
        status: 'COMPLETED',
        resultCode: 0,
        resultDesc: params.resultDesc || 'The service request is processed successfully.',
        mpesaReceipt: receipt,
        rawCallback: params.rawCallback ?? {
          Body: {
            stkCallback: {
              MerchantRequestID: tx.merchantRequestId,
              CheckoutRequestID: tx.checkoutRequestId,
              ResultCode: 0,
              ResultDesc: 'The service request is processed successfully.',
              CallbackMetadata: {
                Item: [
                  { Name: 'Amount', Value: tx.amountKes },
                  { Name: 'MpesaReceiptNumber', Value: receipt },
                  { Name: 'PhoneNumber', Value: tx.phone },
                ],
              },
            },
          },
        },
        updatedAt: new Date(),
      })
      .where(eq(paymentTransactions.id, tx.id))
      .returning();

    const ledgerRes = await recordDoubleEntry({
      userId: tx.userId,
      accountType: 'SANDBOX_CASH',
      direction: 'CREDIT',
      amount: tx.amountKes,
      referenceType: 'MPESA_DEPOSIT',
      referenceId: receipt,
      description: `M-PESA ${tx.environment} Deposit (${receipt}) from ${tx.phone}`,
    });

    await db.insert(notifications).values({
      userId: tx.userId,
      title: 'M-PESA Deposit Confirmed',
      message: `KSh ${tx.amountKes.toLocaleString()} credited to your Sandbox KES balance. Receipt: ${receipt}.`,
      category: 'PAYMENT',
    });

    const [userRow] = await db.select().from(users).where(eq(users.id, tx.userId));
    if (userRow) {
      aviatorEngine.notifyPaymentUpdate({
        uid: userRow.uid,
        checkoutRequestId: tx.checkoutRequestId,
        status: 'COMPLETED',
        amountKes: tx.amountKes,
        mpesaReceipt: receipt,
        sandboxCashBalance: ledgerRes?.balanceAfter ?? userRow.sandboxCashBalance,
      });
    }

    return {
      alreadyProcessed: false,
      transaction: updatedTx,
      sandboxCashBalance: ledgerRes?.balanceAfter ?? userRow?.sandboxCashBalance ?? 0,
    };
  } else {
    const [updatedTx] = await db
      .update(paymentTransactions)
      .set({
        status: 'FAILED',
        resultCode: params.resultCode,
        resultDesc: params.resultDesc || 'Request cancelled by user.',
        rawCallback: params.rawCallback ?? {
          Body: {
            stkCallback: {
              MerchantRequestID: tx.merchantRequestId,
              CheckoutRequestID: tx.checkoutRequestId,
              ResultCode: params.resultCode,
              ResultDesc: params.resultDesc || 'Request cancelled by user.',
            },
          },
        },
        updatedAt: new Date(),
      })
      .where(eq(paymentTransactions.id, tx.id))
      .returning();

    await db.insert(notifications).values({
      userId: tx.userId,
      title: 'M-PESA Deposit Not Completed',
      message: `Your KSh ${tx.amountKes.toLocaleString()} M-PESA request was not completed: ${updatedTx.resultDesc}`,
      category: 'PAYMENT',
    });

    const [userRow] = await db.select().from(users).where(eq(users.id, tx.userId));
    if (userRow) {
      aviatorEngine.notifyPaymentUpdate({
        uid: userRow.uid,
        checkoutRequestId: tx.checkoutRequestId,
        status: 'FAILED',
        amountKes: tx.amountKes,
        mpesaReceipt: null,
        sandboxCashBalance: userRow.sandboxCashBalance,
      });
    }

    return {
      alreadyProcessed: false,
      transaction: updatedTx,
      sandboxCashBalance: userRow?.sandboxCashBalance ?? 0,
    };
  }
}
