import crypto from 'crypto';
import https from 'https';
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

const ALLOWED_DARAJA_HOSTS = new Set(['api.safaricom.co.ke', 'sandbox.safaricom.co.ke']);

const DARAJA_USER_AGENTS = [
  'PostmanRuntime/7.43.0',
  'curl/8.7.1',
  'AviatorX-Daraja/1.0',
];

function isImpervaWafHtml(status: number, body: string): boolean {
  if (status !== 403) return false;
  return /<html|<head|incapsula|imperva|noindex,\s*nofollow|_incapsula_resource/i.test(body);
}

function sanitizeDarajaErrorSnippet(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/<html|<head|<body|<!doctype/i.test(trimmed)) return undefined;
  return trimmed.replace(/\s+/g, ' ').slice(0, 140);
}

function nodeHttpsRequest(
  urlStr: string,
  options: {
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  },
): Promise<{ status: number; text: string }> {
  const parsedUrl = new URL(urlStr);
  if (parsedUrl.protocol !== 'https:' || !ALLOWED_DARAJA_HOSTS.has(parsedUrl.hostname)) {
    throw new Error('Blocked outbound payment request to non-Safaricom host.');
  }

  return new Promise((resolve, reject) => {
    const bodyBuf = options.body ? Buffer.from(options.body, 'utf8') : undefined;
    const reqHeaders: Record<string, string | number> = {
      ...options.headers,
      Host: parsedUrl.hostname,
      'Accept-Encoding': 'identity',
      Connection: 'close',
    };
    if (bodyBuf) {
      reqHeaders['Content-Length'] = bodyBuf.byteLength;
    }

    const req = https.request(
      {
        protocol: 'https:',
        hostname: parsedUrl.hostname,
        port: 443,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: options.method,
        headers: reqHeaders,
        timeout: options.timeoutMs ?? 15000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('Safaricom Daraja request timed out.'));
    });
    req.on('error', reject);

    if (bodyBuf) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

async function darajaHttpsRequest(
  urlStr: string,
  options: {
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
  },
): Promise<{ status: number; text: string; wafBlocked: boolean }> {
  let lastResult = { status: 0, text: '', wafBlocked: false };

  for (const userAgent of DARAJA_USER_AGENTS) {
    const res = await nodeHttpsRequest(urlStr, {
      method: options.method,
      headers: {
        'User-Agent': userAgent,
        Accept: '*/*',
        ...options.headers,
      },
      body: options.body,
    });
    const wafBlocked = isImpervaWafHtml(res.status, res.text);
    lastResult = { status: res.status, text: res.text, wafBlocked };
    if (!wafBlocked) {
      return lastResult;
    }
  }

  return lastResult;
}

async function requestDarajaOAuthAt(
  baseUrl: string,
  consumerKey: string,
  consumerSecret: string,
): Promise<{
  ok: boolean;
  status: number;
  wafBlocked: boolean;
  accessToken?: string;
  detail?: string;
}> {
  const basic = Buffer.from(`${consumerKey}:${consumerSecret}`, 'utf8').toString('base64');
  const res = await darajaHttpsRequest(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    method: 'GET',
    headers: {
      Authorization: `Basic ${basic}`,
    },
  });
  let parsed: { access_token?: string; errorMessage?: string; fault?: { faultstring?: string } } = {};
  try {
    parsed = res.text ? JSON.parse(res.text) : {};
  } catch {
    // Non-JSON response body
  }
  if (res.status >= 200 && res.status < 300 && parsed.access_token) {
    return { ok: true, status: res.status, wafBlocked: false, accessToken: parsed.access_token };
  }
  return {
    ok: false,
    status: res.status,
    wafBlocked: res.wafBlocked,
    detail:
      parsed.errorMessage ||
      parsed.fault?.faultstring ||
      sanitizeDarajaErrorSnippet(res.text),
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

  let alt: Awaited<ReturnType<typeof requestDarajaOAuthAt>> | null = null;
  if (primary.status === 400 || primary.status === 401 || primary.status === 403) {
    alt = await requestDarajaOAuthAt(alternateUrl, cfg.consumerKey, cfg.consumerSecret);
    if (alt.ok && alt.accessToken) {
      return { accessToken: alt.accessToken, baseUrl: alternateUrl, resolvedEnv: alternateEnv };
    }
  }

  if (primary.wafBlocked && (!alt || alt.wafBlocked)) {
    throw new Error(
      'Safaricom firewall (HTTP 403) blocked this hosting server IP before checking your M-PESA keys. Redeploy on Vercel in the Cape Town (cpt1) region or use a non-blocked server IP for Daraja STK Push.',
    );
  }

  const effective = primary.wafBlocked && alt ? alt : primary;
  const detailSuffix = effective.detail ? ` (${effective.detail})` : '';
  throw new Error(
    `Safaricom Daraja OAuth rejected credentials on both production and sandbox (HTTP ${effective.status})${detailSuffix}. Double-check MPESA_CONSUMER_KEY and MPESA_CONSUMER_SECRET from your Daraja app.`,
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

  const stkRes = await darajaHttpsRequest(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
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

  if (stkRes.wafBlocked) {
    throw new Error(
      'Safaricom firewall (HTTP 403) blocked the STK Push request from this hosting server IP. Redeploy in the Cape Town (cpt1) region or use a non-blocked server IP.',
    );
  }

  let stkJson: {
    CheckoutRequestID?: string;
    MerchantRequestID?: string;
    CustomerMessage?: string;
    ResponseCode?: string;
    errorMessage?: string;
    ResponseDescription?: string;
  } = {};
  try {
    stkJson = stkRes.text ? JSON.parse(stkRes.text) : {};
  } catch {
    // Non-JSON response
  }

  if (stkRes.status < 200 || stkRes.status >= 300 || !stkJson.CheckoutRequestID) {
    throw new Error(
      stkJson.errorMessage ||
        stkJson.ResponseDescription ||
        sanitizeDarajaErrorSnippet(stkRes.text) ||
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

export const MPESA_PIN_GRACE_WINDOW_MS = 20 * 60 * 1000; // 20 minutes to enter M-PESA PIN

function isDarajaStillProcessing(
  resultCode?: string | number | null,
  resultDesc?: string | null,
  errorCode?: string | null,
  errorMessage?: string | null,
): boolean {
  const errCodeStr = String(errorCode || '').trim();
  const codeStr = resultCode !== undefined && resultCode !== null ? String(resultCode).trim() : '';
  const desc = `${String(resultDesc || '')} ${String(errorMessage || '')}`.toLowerCase();

  if (errCodeStr === '500.001.1001' || codeStr === '500.001.1001' || codeStr === '4999') {
    return true;
  }
  return (
    desc.includes('being processed') ||
    desc.includes('under processing') ||
    desc.includes('still processing') ||
    desc.includes('in progress') ||
    desc.includes('accepted for processing') ||
    desc.includes('pending')
  );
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
    const res = await darajaHttpsRequest(`${baseUrl}/mpesa/stkpushquery/v1/query`, {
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
    if (res.wafBlocked || res.status === 429 || res.status >= 500) {
      return { status: 'PENDING', resultDesc: 'Waiting for M-PESA PIN confirmation on your phone...' };
    }
    let data: {
      ResultCode?: string | number;
      ResultDesc?: string;
      errorCode?: string;
      errorMessage?: string;
    } = {};
    try {
      data = res.text ? JSON.parse(res.text) : {};
    } catch {
      return null;
    }
    if (isDarajaStillProcessing(data.ResultCode, data.ResultDesc, data.errorCode, data.errorMessage)) {
      return {
        status: 'PENDING',
        resultDesc: 'The transaction is being processed. Waiting for your M-PESA PIN confirmation...',
      };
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
        resultDesc: data.ResultDesc || 'M-PESA prompt timed out or was cancelled on handset.',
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

  const createdAtMs = tx.createdAt ? new Date(tx.createdAt).getTime() : Date.now();
  const elapsedMs = Math.max(0, Date.now() - createdAtMs);
  const remainingMs = Math.max(0, MPESA_PIN_GRACE_WINDOW_MS - elapsedMs);
  const hasGraceExpired = elapsedMs >= MPESA_PIN_GRACE_WINDOW_MS;

  if (tx.status === 'COMPLETED' || (tx.status === 'FAILED' && hasGraceExpired)) {
    const [u] = await db.select().from(users).where(eq(users.id, tx.userId));
    return {
      status: tx.status,
      remainingMs: 0,
      transaction: tx,
      sandboxCashBalance: u?.sandboxCashBalance ?? 0,
      resultDesc: tx.resultDesc || undefined,
    };
  }

  const queryRes = await queryDarajaStkStatus(tx.checkoutRequestId);
  if (queryRes && queryRes.status === 'COMPLETED') {
    const reconciled = await processMpesaCallback({
      checkoutRequestId: tx.checkoutRequestId,
      resultCode: 0,
      resultDesc: queryRes.resultDesc || 'The service request is processed successfully.',
    });
    return {
      status: reconciled.transaction.status,
      transaction: reconciled.transaction,
      sandboxCashBalance: reconciled.sandboxCashBalance,
      resultDesc: reconciled.transaction.resultDesc || queryRes.resultDesc,
    };
  }

  if (queryRes && queryRes.status === 'FAILED' && !hasGraceExpired) {
    const [u] = await db.select().from(users).where(eq(users.id, tx.userId));
    return {
      status: 'PENDING',
      canResend: true,
      remainingMs,
      promptHint: queryRes.resultDesc || 'Safaricom prompt timed out or was dismissed on your handset.',
      transaction: tx,
      sandboxCashBalance: u?.sandboxCashBalance ?? 0,
      resultDesc:
        'Still waiting for your M-PESA PIN confirmation (20-minute window active). If the prompt disappeared on your phone, tap "Resend M-PESA Prompt".',
    };
  }

  if (hasGraceExpired) {
    const finalDesc =
      (queryRes?.status === 'FAILED' && queryRes.resultDesc) ||
      'M-PESA payment window (20 minutes) expired without PIN confirmation.';
    const reconciled = await processMpesaCallback({
      checkoutRequestId: tx.checkoutRequestId,
      resultCode: queryRes?.resultCode ?? 1032,
      resultDesc: finalDesc,
      forceExpire: true,
    });
    return {
      status: reconciled.transaction.status,
      remainingMs: 0,
      transaction: reconciled.transaction,
      sandboxCashBalance: reconciled.sandboxCashBalance,
      resultDesc: reconciled.transaction.resultDesc || finalDesc,
    };
  }

  const [u] = await db.select().from(users).where(eq(users.id, tx.userId));
  return {
    status: 'PENDING',
    remainingMs,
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
  forceExpire?: boolean;
}) {
  const [tx] = await db
    .select()
    .from(paymentTransactions)
    .where(eq(paymentTransactions.checkoutRequestId, params.checkoutRequestId));

  if (!tx) {
    throw new Error('CheckoutRequestID not found.');
  }

  // Strictly idempotent: never double-credit an already COMPLETED transaction
  if (tx.status === 'COMPLETED') {
    const [u] = await db.select().from(users).where(eq(users.id, tx.userId));
    return {
      alreadyProcessed: true,
      transaction: tx,
      sandboxCashBalance: u?.sandboxCashBalance ?? 0,
    };
  }

  if (params.resultCode !== 0 && isDarajaStillProcessing(params.resultCode, params.resultDesc)) {
    const [u] = await db.select().from(users).where(eq(users.id, tx.userId));
    return {
      alreadyProcessed: false,
      transaction: tx,
      sandboxCashBalance: u?.sandboxCashBalance ?? 0,
    };
  }

  if (params.resultCode !== 0 && !params.forceExpire) {
    const createdAtMs = tx.createdAt ? new Date(tx.createdAt).getTime() : Date.now();
    if (Date.now() - createdAtMs < MPESA_PIN_GRACE_WINDOW_MS) {
      const note = params.resultDesc || 'Awaiting PIN confirmation within 20-minute window.';
      const [updatedTx] = await db
        .update(paymentTransactions)
        .set({
          resultDesc: `Pending (20m window): ${note}`,
          updatedAt: new Date(),
        })
        .where(eq(paymentTransactions.id, tx.id))
        .returning();
      const [u] = await db.select().from(users).where(eq(users.id, tx.userId));
      return {
        alreadyProcessed: false,
        transaction: updatedTx || tx,
        sandboxCashBalance: u?.sandboxCashBalance ?? 0,
      };
    }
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
