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

const MIN_DEPOSIT_KES = 100;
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

async function initiateRealDarajaStkPush(params: {
  phone: string;
  amountKes: number;
  accountRef: string;
}): Promise<{ CheckoutRequestID: string; MerchantRequestID: string; CustomerMessage: string }> {
  const consumerKey = process.env['MPESA_CONSUMER_KEY'];
  const consumerSecret = process.env['MPESA_CONSUMER_SECRET'];
  const shortcode = process.env['MPESA_SHORTCODE'] || '174379';
  const passkey = process.env['MPESA_PASSKEY'];
  const callbackUrl =
    process.env['MPESA_CALLBACK_URL'] ||
    `${process.env['APP_URL'] || 'http://localhost:3000'}/api/payments/mpesa/callback`;

  const isProd = process.env['MPESA_ENV'] === 'production';
  const baseUrl = isProd
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';

  const authTokenRes = await fetch(
    `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
    {
      headers: {
        Authorization: `Basic ${Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64')}`,
      },
    },
  );
  if (!authTokenRes.ok) {
    throw new Error('Safaricom Daraja OAuth authentication failed.');
  }
  const tokenJson = (await authTokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new Error('Missing Daraja OAuth access token.');
  }

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const timestamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const password = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');

  const stkRes = await fetch(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenJson.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: Math.round(params.amountKes),
      PartyA: params.phone,
      PartyB: shortcode,
      PhoneNumber: params.phone,
      CallBackURL: callbackUrl,
      AccountReference: params.accountRef,
      TransactionDesc: 'AVIATOR X Deposit',
    }),
  });

  if (!stkRes.ok) {
    throw new Error('Safaricom Daraja STK Push request was rejected.');
  }
  const stkData = (await stkRes.json()) as {
    CheckoutRequestID: string;
    MerchantRequestID: string;
    CustomerMessage: string;
  };
  return stkData;
}

export async function createMpesaStkPush(params: {
  userId: number;
  uid: string;
  email: string;
  phone: string;
  amountKes: number;
  idempotencyKey: string;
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
      sandboxConfirmSignature:
        tx.status === 'PENDING' && tx.environment === 'SANDBOX'
          ? signSandboxCallback(tx.checkoutRequestId, 0)
          : undefined,
      sandboxCancelSignature:
        tx.status === 'PENDING' && tx.environment === 'SANDBOX'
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

  const hasDarajaCreds = Boolean(
    process.env['MPESA_CONSUMER_KEY'] &&
      process.env['MPESA_CONSUMER_SECRET'] &&
      process.env['MPESA_PASSKEY'],
  );

  const canUseProd = Boolean(
    compliance?.mpesaProductionEnabled &&
      compliance?.realMoneyEnabled &&
      process.env['MPESA_ENV'] === 'production' &&
      hasDarajaCreds,
  );

  const environment: 'SANDBOX' | 'PRODUCTION' = canUseProd ? 'PRODUCTION' : 'SANDBOX';
  let checkoutRequestId = `ws_CO_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  let merchantRequestId = `MR_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  let customerMessage =
    'Daraja Sandbox STK Push sent. Confirm your private M-PESA PIN in the handset prompt to complete server-side callback verification.';

  if (hasDarajaCreds && (canUseProd || process.env['MPESA_ENV'] === 'sandbox')) {
    try {
      const darajaRes = await initiateRealDarajaStkPush({
        phone: normalizedPhone,
        amountKes: amount,
        accountRef: `AVX-${params.userId}`,
      });
      checkoutRequestId = darajaRes.CheckoutRequestID;
      merchantRequestId = darajaRes.MerchantRequestID;
      customerMessage = darajaRes.CustomerMessage || customerMessage;
    } catch (err) {
      console.error('Daraja API call fell back to local sandbox simulator:', err);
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
    details: { amountKes: amount, phone: normalizedPhone, environment, checkoutRequestId },
  });

  return {
    transaction: tx,
    mode: environment,
    sandboxConfirmSignature:
      environment === 'SANDBOX' ? signSandboxCallback(checkoutRequestId, 0) : undefined,
    sandboxCancelSignature:
      environment === 'SANDBOX' ? signSandboxCallback(checkoutRequestId, 1032) : undefined,
    customerMessage,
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
