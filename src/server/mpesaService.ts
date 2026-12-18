import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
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

function cleanEnvValue(val: string | undefined): string {
  if (!val) return '';
  let s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/[\r\n]+/g, '');
}

function getDarajaConfig() {
  const consumerKey = cleanEnvValue(
    process.env['MPESA_CONSUMER_KEY'] || process.env['DARAJA_CONSUMER_KEY'],
  );
  const consumerSecret = cleanEnvValue(
    process.env['MPESA_CONSUMER_SECRET'] || process.env['DARAJA_CONSUMER_SECRET'],
  );
  const shortcode = cleanEnvValue(
    process.env['MPESA_SHORTCODE'] ||
      process.env['MPESA_BUSINESS_SHORTCODE'] ||
      process.env['MPESA_PAYBILL'] ||
      process.env['DARAJA_SHORTCODE'],
  );
  const partyB =
    cleanEnvValue(process.env['MPESA_PARTY_B'] || process.env['MPESA_TILL_NUMBER']) || shortcode;
  const passkey = cleanEnvValue(process.env['MPESA_PASSKEY'] || process.env['DARAJA_PASSKEY']);
  const txTypeEnv = cleanEnvValue(process.env['MPESA_TRANSACTION_TYPE']);
  const transactionType =
    txTypeEnv === 'CustomerBuyGoodsOnline' ||
    Boolean(cleanEnvValue(process.env['MPESA_TILL_NUMBER']) && !txTypeEnv)
      ? 'CustomerBuyGoodsOnline'
      : 'CustomerPayBillOnline';
  const isProd = cleanEnvValue(process.env['MPESA_ENV']).toLowerCase() === 'production';
  const baseUrl = isProd ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';

  const missing: string[] = [];
  if (!consumerKey) missing.push('MPESA_CONSUMER_KEY');
  if (!consumerSecret) missing.push('MPESA_CONSUMER_SECRET');
  if (!shortcode) missing.push('MPESA_SHORTCODE');
  if (!passkey) missing.push('MPESA_PASSKEY');

  return {
    consumerKey,
    consumerSecret,
    shortcode,
    partyB,
    passkey,
    transactionType,
    isProd,
    baseUrl,
    hasCreds: missing.length === 0,
    missing,
  };
}

async function requestDarajaOAuthAt(
  baseUrl: string,
  consumerKey: string,
  consumerSecret: string,
): Promise<{ ok: boolean; status: number; accessToken?: string; detail?: string }> {
  const basic = Buffer.from(`${consumerKey}:${consumerSecret}`, 'utf8').toString('base64');
  const res = await fetch(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    method: 'GET',
    headers: {
      Authorization: `Basic ${basic}`,
      Accept: 'application/json',
      'Cache-Control': 'no-cache',
    },
  });
  const text = await res.text();
  let parsed: { access_token?: string; errorMessage?: string; fault?: { faultstring?: string } } = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    // Non-JSON response body
  }
  if (res.ok && parsed.access_token) {
    return { ok: true, status: res.status, accessToken: parsed.access_token };
  }
  return {
    ok: false,
    status: res.status,
    detail: parsed.errorMessage || parsed.fault?.faultstring || text.slice(0, 140) || undefined,
  };
}

async function fetchDarajaAccessToken(): Promise<{
  accessToken: string;
  baseUrl: string;
  resolvedEnv: 'PRODUCTION' | 'SANDBOX';
}> {
  const cfg = getDarajaConfig();
  const primaryUrl = cfg.baseUrl;
  const primaryEnv: 'PRODUCTION' | 'SANDBOX' = cfg.isProd ? 'PRODUCTION' : 'SANDBOX';
  const alternateUrl = cfg.isProd
    ? 'https://sandbox.safaricom.co.ke'
    : 'https://api.safaricom.co.ke';
  const alternateEnv: 'PRODUCTION' | 'SANDBOX' = cfg.isProd ? 'SANDBOX' : 'PRODUCTION';

  const primary = await requestDarajaOAuthAt(primaryUrl, cfg.consumerKey, cfg.consumerSecret);
  if (primary.ok && primary.accessToken) {
    return { accessToken: primary.accessToken, baseUrl: primaryUrl, resolvedEnv: primaryEnv };
  }

  if (primary.status === 400 || primary.status === 401) {
    const alt = await requestDarajaOAuthAt(alternateUrl, cfg.consumerKey, cfg.consumerSecret);
    if (alt.ok && alt.accessToken) {
      return { accessToken: alt.accessToken, baseUrl: alternateUrl, resolvedEnv: alternateEnv };
    }
  }

  const detailSuffix = primary.detail ? ` (${primary.detail})` : '';
  throw new Error(
    `Safaricom Daraja OAuth rejected credentials on both production and sandbox (HTTP ${primary.status})${detailSuffix}. Double-check MPESA_CONSUMER_KEY and MPESA_CONSUMER_SECRET from your Daraja app.`,
  );
}

function buildDarajaTimestampAndPassword(shortcode: string, passkey: string): {
  timestamp: string;
  password: string;
} {
  // Safaricom Daraja expects East Africa Time (EAT, UTC+3)
  const eat = new Date(Date.now() + 3 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const timestamp = `${eat.getUTCFullYear()}${pad(eat.getUTCMonth() + 1)}${pad(eat.getUTCDate())}${pad(eat.getUTCHours())}${pad(eat.getUTCMinutes())}${pad(eat.getUTCSeconds())}`;
  const password = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
  return { timestamp, password };
}

async function initiateRealDarajaStkPush(params: {
  phone: string;
  amountKes: number;
  accountRef: string;
  originUrl?: string;
}): Promise<{
  CheckoutRequestID: string;
  MerchantRequestID: string;
  CustomerMessage: string;
  resolvedEnv: 'SANDBOX' | 'PRODUCTION';
}> {
  const cfg = getDarajaConfig();
  const baseCallbackOrigin = (
    cleanEnvValue(process.env['APP_URL']) ||
    params.originUrl ||
    'https://localhost'
  ).replace(/\/$/, '');
  const callbackSecret = cleanEnvValue(process.env['MPESA_CALLBACK_SECRET']);
  const callbackUrl =
    cleanEnvValue(process.env['MPESA_CALLBACK_URL']) ||
    `${baseCallbackOrigin}/api/payments/mpesa/callback${callbackSecret ? `?token=${encodeURIComponent(callbackSecret)}` : ''}`;

  if (!callbackUrl.startsWith('https://')) {
    throw new Error(
      'Safaricom Daraja requires a public HTTPS callback URL. Set MPESA_CALLBACK_URL (or APP_URL) to your HTTPS domain.',
    );
  }

  const { accessToken, baseUrl, resolvedEnv } = await fetchDarajaAccessToken();
  const { timestamp, password } = buildDarajaTimestampAndPassword(cfg.shortcode, cfg.passkey);

  const stkRes = await fetch(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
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
    resolvedEnv,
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
    const { accessToken, baseUrl } = await fetchDarajaAccessToken();
    const { timestamp, password } = buildDarajaTimestampAndPassword(cfg.shortcode, cfg.passkey);
    const res = await fetch(`${baseUrl}/mpesa/stkpushquery/v1/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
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
    return {
      transaction: tx,
      mode: tx.environment,
      darajaSent: true,
      customerMessage:
        tx.status === 'PENDING'
          ? 'M-PESA STK Push already sent. Check your phone to enter your M-PESA PIN.'
          : `Transaction already finalized (${tx.status}).`,
    };
  }

  const cfg = getDarajaConfig();
  if (!cfg.hasCreds) {
    throw new Error(
      `Real M-PESA Daraja STK Push is not configured yet. Missing server environment variables: ${cfg.missing.join(', ')}. Add your Safaricom Daraja credentials in Settings -> Secrets / Vercel Environment Variables.`,
    );
  }

  const darajaRes = await initiateRealDarajaStkPush({
    phone: normalizedPhone,
    amountKes: amount,
    accountRef: `AVX-${params.userId}`,
    originUrl: params.originUrl,
  });

  const environment: 'SANDBOX' | 'PRODUCTION' = darajaRes.resolvedEnv;
  const checkoutRequestId = darajaRes.CheckoutRequestID;
  const merchantRequestId = darajaRes.MerchantRequestID;
  const customerMessage = darajaRes.CustomerMessage;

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
    details: { amountKes: amount, phone: normalizedPhone, environment, darajaSent: true, checkoutRequestId },
  });

  return {
    transaction: tx,
    mode: environment,
    darajaSent: true,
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
