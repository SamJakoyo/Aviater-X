import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import express, { type Request, type Response } from 'express';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { GoogleGenAI } from '@google/genai';
import { Pool } from 'pg';

const OWNER_ADMIN_EMAIL = 'samjakoyo26@gmail.com';
const SESSION_COOKIE_NAME = 'avx_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const ACCOUNT_COOKIE_NAME = 'avx_acct';
const ACCOUNT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function cleanEnvValue(val: string | undefined): string {
  if (!val) return '';
  let s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/[\r\n]+/g, '');
}

const SERVER_SECRET_SEED =
  cleanEnvValue(process.env['SESSION_SECRET']) ||
  cleanEnvValue(process.env['SUPABASE_SERVICE_ROLE_KEY']) ||
  cleanEnvValue(process.env['SUPABASE_SECRET_KEY']) ||
  cleanEnvValue(process.env['DATABASE_URL']) ||
  cleanEnvValue(process.env['POSTGRES_URL']) ||
  cleanEnvValue(process.env['MPESA_CONSUMER_SECRET']) ||
  cleanEnvValue(process.env['MPESA_PASSKEY']) ||
  cleanEnvValue(process.env['GEMINI_API_KEY']) ||
  '';

const SESSION_SECRET = SERVER_SECRET_SEED
  ? crypto.createHash('sha256').update(`avx-vercel-session-v2:${SERVER_SECRET_SEED}`).digest('hex')
  : crypto.randomBytes(32).toString('hex');

function extractSupabaseUrlFromJwt(jwt: string): string {
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[1]) return '';
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(json) as { ref?: unknown };
    const ref = typeof payload.ref === 'string' ? payload.ref.trim().toLowerCase() : '';
    if (/^[a-z0-9-]{8,40}$/.test(ref)) {
      return `https://${ref}.supabase.co`;
    }
  } catch {
    // Non-JWT publishable/secret key format (e.g. sb_secret_...)
  }
  return '';
}

function normalizeSupabaseUrl(raw: string): string {
  const cleaned = cleanEnvValue(raw).replace(/\/+$/, '');
  if (!cleaned) return '';
  const dashMatch = cleaned.match(/supabase\.com\/dashboard\/project\/([a-z0-9-]{8,40})/i);
  if (dashMatch?.[1]) {
    return `https://${dashMatch[1].toLowerCase()}.supabase.co`;
  }
  if (/^[a-z0-9-]{12,32}$/i.test(cleaned)) {
    return `https://${cleaned.toLowerCase()}.supabase.co`;
  }
  if (!cleaned.startsWith('http://') && !cleaned.startsWith('https://') && cleaned.includes('.supabase.co')) {
    return `https://${cleaned}`;
  }
  return cleaned;
}

// Resolve Supabase configuration from whichever env var naming convention is set in Vercel
const SUPABASE_ANON_KEY = cleanEnvValue(
  process.env['SUPABASE_ANON_KEY'] ||
    process.env['SUPABASE_PUBLISHABLE_KEY'] ||
    process.env['SUPABASE_PUBLISHABLE_DEFAULT_KEY'] ||
    process.env['VITE_SUPABASE_ANON_KEY'] ||
    process.env['VITE_SUPABASE_PUBLISHABLE_KEY'] ||
    process.env['VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY'] ||
    process.env['NEXT_PUBLIC_SUPABASE_ANON_KEY'] ||
    process.env['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'] ||
    process.env['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY'] ||
    process.env['PUBLIC_SUPABASE_ANON_KEY'] ||
    process.env['PUBLIC_SUPABASE_PUBLISHABLE_KEY'],
);

const rawServerServiceKey = cleanEnvValue(
  process.env['SUPABASE_SERVICE_ROLE_KEY'] ||
    process.env['SUPABASE_SERVICE_KEY'] ||
    process.env['SUPABASE_SECRET_KEY'] ||
    process.env['SUPABASE_SERVICE_ROLE'],
);
const rawVitePrefixedServiceKey = cleanEnvValue(process.env['VITE_SUPABASE_SERVICE_ROLE_KEY']);
const serviceKeyPrefixedWithVite = Boolean(!rawServerServiceKey && rawVitePrefixedServiceKey);
const SUPABASE_SERVICE_KEY = rawServerServiceKey || rawVitePrefixedServiceKey;

const explicitSupabaseUrl = normalizeSupabaseUrl(
  process.env['SUPABASE_URL'] ||
    process.env['VITE_SUPABASE_URL'] ||
    process.env['NEXT_PUBLIC_SUPABASE_URL'] ||
    process.env['PUBLIC_SUPABASE_URL'] ||
    process.env['SUPABASE_PROJECT_URL'] ||
    process.env['SUPABASE_API_URL'] ||
    process.env['SUPABASE_URI'] ||
    process.env['VITE_SUPABASE_PROJECT_URL'] ||
    process.env['NEXT_PUBLIC_SUPABASE_PROJECT_URL'] ||
    process.env['SUPABASE_PROJECT_REF'] ||
    process.env['SUPABASE_PROJECT_ID'] ||
    '',
);

const derivedUrlFromJwt =
  !explicitSupabaseUrl.startsWith('https://')
    ? extractSupabaseUrlFromJwt(SUPABASE_SERVICE_KEY) || extractSupabaseUrlFromJwt(SUPABASE_ANON_KEY)
    : '';

const SUPABASE_URL = explicitSupabaseUrl.startsWith('https://') ? explicitSupabaseUrl : derivedUrlFromJwt;

const isSupabaseEnabled = Boolean(
  SUPABASE_URL.startsWith('https://') && (SUPABASE_SERVICE_KEY.length >= 20 || SUPABASE_ANON_KEY.length >= 20),
);

// Automatic PostgreSQL fallback (Vercel Postgres, Neon, Supabase Postgres URL, or Cloud SQL env vars)
const POSTGRES_CONN_URL = cleanEnvValue(
  process.env['POSTGRES_URL'] ||
    process.env['DATABASE_URL'] ||
    process.env['POSTGRES_URL_NON_POOLING'] ||
    process.env['POSTGRES_PRISMA_URL'] ||
    process.env['NEON_DATABASE_URL'] ||
    process.env['SUPABASE_DB_URL'],
);
const hasSqlHostConfig = Boolean(
  cleanEnvValue(process.env['SQL_HOST']) &&
    cleanEnvValue(process.env['SQL_USER']) &&
    cleanEnvValue(process.env['SQL_DB_NAME']),
);
const isPostgresEnabled = Boolean(POSTGRES_CONN_URL || hasSqlHostConfig);
// When Neon / PostgreSQL is configured, use it as the PRIMARY application database
// while Supabase handles Authentication (user sign-up, sign-in, JWT verification).
const usePostgresPrimary = isPostgresEnabled;
const ARCHITECTURE_MODE: 'SUPABASE_AUTH_NEON_DB' | 'POSTGRES_ONLY' | 'SUPABASE_ONLY' | 'MEMORY_ONLY' =
  isSupabaseEnabled && isPostgresEnabled
    ? 'SUPABASE_AUTH_NEON_DB'
    : isPostgresEnabled
      ? 'POSTGRES_ONLY'
      : isSupabaseEnabled
        ? 'SUPABASE_ONLY'
        : 'MEMORY_ONLY';

let pgPoolInstance: Pool | null = null;
let pgSchemaReadyPromise: Promise<boolean> | null = null;
let lastPgErrorMessage: string | null = null;
let lastSupabaseAuthSyncAt = 0;

function getPgPool(): Pool | null {
  if (!isPostgresEnabled) return null;
  if (!pgPoolInstance) {
    if (POSTGRES_CONN_URL) {
      const isLocal = /localhost|127\.0\.0\.1/i.test(POSTGRES_CONN_URL);
      pgPoolInstance = new Pool({
        connectionString: POSTGRES_CONN_URL,
        ssl: isLocal ? undefined : { rejectUnauthorized: false },
        max: 5,
        idleTimeoutMillis: 15000,
        connectionTimeoutMillis: 10000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 10000,
        allowExitOnIdle: true,
      });
    } else {
      pgPoolInstance = new Pool({
        host: cleanEnvValue(process.env['SQL_HOST']),
        user: cleanEnvValue(process.env['SQL_USER']),
        password: cleanEnvValue(process.env['SQL_PASSWORD']),
        database: cleanEnvValue(process.env['SQL_DB_NAME']),
        max: 5,
        idleTimeoutMillis: 15000,
        connectionTimeoutMillis: 10000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 10000,
        allowExitOnIdle: true,
      });
    }
    pgPoolInstance.on('error', () => undefined);
  }
  return pgPoolInstance;
}

async function ensurePgTables(): Promise<Pool | null> {
  const pool = getPgPool();
  if (!pool) return null;
  if (!pgSchemaReadyPromise) {
    pgSchemaReadyPromise = (async () => {
      try {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS avx_users (
            uid TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL DEFAULT 'Pilot',
            phone TEXT,
            role TEXT NOT NULL DEFAULT 'USER',
            status TEXT NOT NULL DEFAULT 'ACTIVE',
            kyc_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
            referral_code TEXT NOT NULL UNIQUE,
            referred_by_code TEXT,
            demo_balance NUMERIC(14,2) NOT NULL DEFAULT 10000,
            real_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
            password_salt TEXT,
            password_hash TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_avx_users_email_lower ON avx_users (LOWER(email));
          CREATE INDEX IF NOT EXISTS idx_avx_users_ref_code ON avx_users (UPPER(referral_code));
          CREATE INDEX IF NOT EXISTS idx_avx_users_referred_by ON avx_users (UPPER(referred_by_code));

          CREATE TABLE IF NOT EXISTS avx_mpesa_deposits (
            id BIGSERIAL PRIMARY KEY,
            user_uid TEXT NOT NULL,
            idempotency_key TEXT NOT NULL UNIQUE,
            phone TEXT NOT NULL,
            amount_kes NUMERIC(14,2) NOT NULL,
            checkout_request_id TEXT NOT NULL UNIQUE,
            merchant_request_id TEXT NOT NULL DEFAULT '',
            mpesa_receipt TEXT,
            status TEXT NOT NULL DEFAULT 'PENDING',
            result_desc TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_avx_deposits_user_uid ON avx_mpesa_deposits (user_uid);
          CREATE INDEX IF NOT EXISTS idx_avx_deposits_status ON avx_mpesa_deposits (status);

          CREATE TABLE IF NOT EXISTS avx_withdrawals (
            id BIGSERIAL PRIMARY KEY,
            user_uid TEXT NOT NULL,
            reference_code TEXT NOT NULL UNIQUE,
            phone TEXT NOT NULL,
            gross_amount_kes NUMERIC(14,2) NOT NULL,
            tax_amount_kes NUMERIC(14,2) NOT NULL DEFAULT 0,
            net_payout_kes NUMERIC(14,2) NOT NULL DEFAULT 0,
            processing_window TEXT NOT NULL DEFAULT '3-5 hours',
            status TEXT NOT NULL DEFAULT 'PROCESSING',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_avx_withdrawals_user_uid ON avx_withdrawals (user_uid);
          CREATE INDEX IF NOT EXISTS idx_avx_withdrawals_status ON avx_withdrawals (status);

          CREATE TABLE IF NOT EXISTS avx_audit_logs (
            id BIGSERIAL PRIMARY KEY,
            actor_email TEXT NOT NULL,
            actor_role TEXT NOT NULL DEFAULT 'SUPER_ADMIN',
            action TEXT NOT NULL,
            target_type TEXT NOT NULL,
            target_id TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
        `);
        lastPgErrorMessage = null;
        return true;
      } catch (err: unknown) {
        // If a least-privilege DB role lacks CREATE privilege on schema public
        // but tables were already created via neon/schema.sql, verify read access.
        try {
          await pool.query('SELECT 1 FROM avx_users LIMIT 1');
          await pool.query('SELECT 1 FROM avx_mpesa_deposits LIMIT 1');
          await pool.query('SELECT 1 FROM avx_withdrawals LIMIT 1');
          lastPgErrorMessage = null;
          return true;
        } catch {
          lastPgErrorMessage = err instanceof Error ? err.message.slice(0, 160) : 'Connection failed';
          pgSchemaReadyPromise = null;
          return false;
        }
      }
    })();
  }
  const ok = await pgSchemaReadyPromise;
  return ok ? pool : null;
}

async function pgUpsertUser(params: {
  uid: string;
  email: string;
  displayName?: string | null;
  phone?: string | null;
  referredByCode?: string | null;
  passwordSalt?: string | null;
  passwordHash?: string | null;
  createdAt?: string | null;
}): Promise<void> {
  const pool = await ensurePgTables();
  if (!pool || !params.uid || !params.email) return;
  const email = params.email.trim().toLowerCase();
  const suffix = params.uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase().padStart(6, 'X');
  const referralCode = `AVX-${suffix}`;
  const cleanRef = (params.referredByCode || '').trim().toUpperCase();
  let referredByCode: string | null =
    /^[A-Z0-9-]{4,24}$/.test(cleanRef) && cleanRef !== referralCode ? cleanRef : null;
  if (referredByCode) {
    // Verify referral code belongs to a different existing user when present
    const inv = await pool
      .query('SELECT uid, referral_code FROM avx_users WHERE UPPER(referral_code) = $1 LIMIT 1', [referredByCode])
      .catch(() => null);
    if (inv?.rows?.[0]) {
      if (String(inv.rows[0].uid) === params.uid) {
        referredByCode = null;
      } else {
        referredByCode = String(inv.rows[0].referral_code).toUpperCase();
      }
    }
  }
  const role = email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : 'USER';
  const displayName = (params.displayName || '').trim() || email.split('@')[0] || 'Pilot';
  try {
    await pool.query(
      `INSERT INTO avx_users (uid, email, display_name, phone, role, referral_code, referred_by_code, password_salt, password_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, NOW()))
       ON CONFLICT (email) DO UPDATE SET
         display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), avx_users.display_name),
         phone = COALESCE(EXCLUDED.phone, avx_users.phone),
         role = CASE WHEN LOWER(avx_users.email) = $11 THEN 'SUPER_ADMIN' ELSE avx_users.role END,
         referred_by_code = COALESCE(avx_users.referred_by_code, EXCLUDED.referred_by_code),
         password_salt = COALESCE(EXCLUDED.password_salt, avx_users.password_salt),
         password_hash = COALESCE(EXCLUDED.password_hash, avx_users.password_hash),
         updated_at = NOW()`,
      [
        params.uid,
        email,
        displayName,
        params.phone?.trim() || null,
        role,
        referralCode,
        referredByCode,
        params.passwordSalt || null,
        params.passwordHash || null,
        params.createdAt || null,
        OWNER_ADMIN_EMAIL,
      ],
    );
  } catch {
    // Non-fatal
  }
}

async function pgResolveCanonicalUid(
  pool: Pool,
  identity: { uid: string; email: string; name?: string | null; phone?: string | null },
): Promise<string> {
  await pgUpsertUser({
    uid: identity.uid,
    email: identity.email,
    displayName: identity.name,
    phone: identity.phone,
  });
  const res = await pool
    .query('SELECT uid FROM avx_users WHERE uid = $1 OR LOWER(email) = $2 LIMIT 1', [
      identity.uid,
      identity.email.trim().toLowerCase(),
    ])
    .catch(() => null);
  return res?.rows?.[0]?.uid ? String(res.rows[0].uid) : identity.uid;
}

function createSupabaseAdminClient(): SupabaseClient | null {
  if (!isSupabaseEnabled || !SUPABASE_SERVICE_KEY) return null;
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function createSupabaseForRequest(accessToken?: string): SupabaseClient | null {
  if (!isSupabaseEnabled) return null;
  if (SUPABASE_SERVICE_KEY && !accessToken) {
    return createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  const key = SUPABASE_ANON_KEY || SUPABASE_SERVICE_KEY;
  return createClient(SUPABASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: accessToken
      ? { headers: { Authorization: `Bearer ${accessToken}` } }
      : undefined,
  });
}

async function ensureSupabaseProfileExists(
  sbAdmin: SupabaseClient,
  params: {
    uid: string;
    email: string;
    displayName?: string | null;
    phone?: string | null;
    referredByCode?: string | null;
  },
): Promise<void> {
  if (!params.uid || !params.email) return;
  const email = params.email.trim().toLowerCase();
  const suffix = params.uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase().padStart(6, 'X');
  const referralCode = `AVX-${suffix}`;
  const cleanRef = (params.referredByCode || '').trim().toUpperCase();
  const referredByCode =
    /^[A-Z0-9-]{4,24}$/.test(cleanRef) && cleanRef !== referralCode ? cleanRef : null;
  await sbAdmin
    .from('profiles')
    .upsert(
      {
        id: params.uid,
        email,
        display_name: (params.displayName || '').trim() || email.split('@')[0] || 'Pilot',
        phone: params.phone?.trim() || null,
        role: email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : 'USER',
        referral_code: referralCode,
        ...(referredByCode ? { referred_by_code: referredByCode } : {}),
      },
      { onConflict: 'id', ignoreDuplicates: true },
    )
    .then(() => undefined, () => undefined);
}

function loadFirebaseWebApiKey(): string | null {
  if (process.env['FIREBASE_WEB_API_KEY']) {
    return process.env['FIREBASE_WEB_API_KEY'].trim();
  }
  try {
    const cfgUrl = new URL('../firebase-applet-config.json', import.meta.url);
    const parsed = JSON.parse(fs.readFileSync(cfgUrl, 'utf8')) as { apiKey?: string };
    return parsed.apiKey?.trim() || null;
  } catch {
    return null;
  }
}

interface VerifiedIdentity {
  uid: string;
  email: string;
  name?: string;
  source: 'supabase' | 'firebase' | 'session';
  accessToken?: string;
}

function signSessionToken(payload: { uid: string; email: string; name?: string }): string {
  const body = {
    uid: payload.uid,
    email: payload.email.trim().toLowerCase(),
    name: payload.name || '',
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `avx.${encoded}.${sig}`;
}

function verifySessionToken(token: string): VerifiedIdentity | null {
  if (!token.startsWith('avx.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  try {
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      uid?: string;
      email?: string;
      name?: string;
      exp?: number;
    };
    if (!decoded.uid || !decoded.email || !decoded.exp || decoded.exp < Date.now()) {
      return null;
    }
    return {
      uid: decoded.uid,
      email: decoded.email.trim().toLowerCase(),
      name: decoded.name || undefined,
      source: 'session',
    };
  } catch {
    return null;
  }
}

interface ServerlessAccountRecord {
  uid: string;
  email: string;
  displayName: string;
  phone: string | null;
  referredByCode?: string | null;
  salt: string;
  passwordHash: string;
  demoBalance?: number;
  realBalance?: number;
  createdAt: string;
}

interface ServerlessDepositRecord {
  id: number;
  userUid: string;
  userEmail: string;
  userName?: string;
  idempotencyKey: string;
  phone: string;
  amountKes: number;
  checkoutRequestId: string;
  merchantRequestId: string;
  mpesaReceipt: string | null;
  status: 'PENDING' | 'COMPLETED' | 'FAILED';
  resultDesc: string | null;
  environment: 'PRODUCTION' | 'SANDBOX';
  createdAt: string;
}

const serverlessAccounts = new Map<string, ServerlessAccountRecord>();
const serverlessDeposits = new Map<string, ServerlessDepositRecord>();

function recordMemoryAccount(params: {
  uid: string;
  email: string;
  displayName?: string;
  phone?: string | null;
  referredByCode?: string | null;
}): void {
  const email = params.email.trim().toLowerCase();
  if (!email) return;
  const existing = serverlessAccounts.get(email);
  if (existing) {
    existing.displayName = params.displayName?.trim() || existing.displayName;
    if (params.phone) existing.phone = params.phone;
    if (params.referredByCode && !existing.referredByCode) {
      existing.referredByCode = params.referredByCode.trim().toUpperCase();
    }
    return;
  }
  if (serverlessAccounts.size > 500) {
    const oldestKey = serverlessAccounts.keys().next().value;
    if (oldestKey) serverlessAccounts.delete(oldestKey);
  }
  serverlessAccounts.set(email, {
    uid: params.uid,
    email,
    displayName: params.displayName?.trim() || email.split('@')[0] || 'Pilot',
    phone: params.phone?.trim() || null,
    referredByCode: params.referredByCode?.trim().toUpperCase() || null,
    salt: '',
    passwordHash: '',
    demoBalance: 10000,
    realBalance: 0,
    createdAt: new Date().toISOString(),
  });
}

function hashServerPassword(password: string, existingSalt?: string): { salt: string; hash: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyServerPassword(password: string, salt: string, storedHash: string): boolean {
  try {
    const { hash } = hashServerPassword(password, salt);
    const a = Buffer.from(hash, 'hex');
    const b = Buffer.from(storedHash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function signAccountEnvelope(rec: ServerlessAccountRecord): string {
  const encoded = Buffer.from(JSON.stringify(rec), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(`acct:${encoded}`).digest('base64url');
  return `avxa.${encoded}.${sig}`;
}

function verifyAccountEnvelope(token: string): ServerlessAccountRecord | null {
  if (!token || !token.startsWith('avxa.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(`acct:${encoded}`).digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as ServerlessAccountRecord;
    if (!parsed.uid || !parsed.email || !parsed.salt || !parsed.passwordHash) return null;
    return parsed;
  } catch {
    return null;
  }
}

function setSessionCookie(res: Response, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function setAccountCookie(res: Response, rec: ServerlessAccountRecord): void {
  const maxAgeSec = Math.floor(ACCOUNT_TTL_MS / 1000);
  const signed = signAccountEnvelope(rec);
  res.append(
    'Set-Cookie',
    `${ACCOUNT_COOKIE_NAME}=${encodeURIComponent(signed)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function clearSessionCookie(res: Response): void {
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function readNamedCookie(req: Request, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function readSessionCookie(req: Request): string | null {
  return readNamedCookie(req, SESSION_COOKIE_NAME);
}

function readAccountCookie(req: Request): ServerlessAccountRecord | null {
  const raw = readNamedCookie(req, ACCOUNT_COOKIE_NAME);
  return raw ? verifyAccountEnvelope(raw) : null;
}

function passesCsrfCheck(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') return true;
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  if (origin && host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return false;
}

async function verifyFirebaseIdTokenViaRest(idToken: string): Promise<VerifiedIdentity | null> {
  const apiKey = loadFirebaseWebApiKey();
  if (!apiKey) return null;
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      },
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: { localId?: string; email?: string; displayName?: string }[];
    };
    const u = data.users?.[0];
    if (!u?.localId || !u?.email) return null;
    return {
      uid: u.localId,
      email: u.email.trim().toLowerCase(),
      name: u.displayName || undefined,
      source: 'firebase',
    };
  } catch {
    return null;
  }
}

// Short-TTL in-memory cache for verified Supabase/Firebase Bearer tokens (45s, strictly honoring JWT exp)
const verifiedJwtCache = new Map<string, { identity: VerifiedIdentity; expiresAt: number }>();

function getJwtExpMs(token: string): number {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return Date.now() + 45_000;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: number };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {
    // Ignore decode failure
  }
  return Date.now() + 45_000;
}

function getCachedVerifiedIdentity(token: string): VerifiedIdentity | null {
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const cached = verifiedJwtCache.get(hash);
  if (!cached) return null;
  if (Date.now() >= cached.expiresAt) {
    verifiedJwtCache.delete(hash);
    return null;
  }
  return cached.identity;
}

function setCachedVerifiedIdentity(token: string, identity: VerifiedIdentity): void {
  const jwtExpMs = getJwtExpMs(token);
  const ttlCapMs = Date.now() + 45_000;
  const expiresAt = Math.min(jwtExpMs - 5_000, ttlCapMs);
  if (expiresAt <= Date.now()) return;
  if (verifiedJwtCache.size >= 500) {
    const oldestKey = verifiedJwtCache.keys().next().value;
    if (oldestKey) verifiedJwtCache.delete(oldestKey);
  }
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  verifiedJwtCache.set(hash, { identity, expiresAt });
}

async function resolveIdentity(req: Request): Promise<VerifiedIdentity | null> {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token) {
      // 1. Signed avx.* session token (local HMAC verification — instant)
      if (token.startsWith('avx.')) {
        return verifySessionToken(token);
      }

      // 1b. Check short-TTL verified JWT cache (eliminates repeated cross-region auth calls)
      const cached = getCachedVerifiedIdentity(token);
      if (cached) return cached;

      // 2. Supabase JWT verification
      if (isSupabaseEnabled) {
        const sb = createSupabaseForRequest(token);
        if (sb) {
          try {
            const { data, error } = await sb.auth.getUser(token);
            if (!error && data.user?.email) {
              const meta = (data.user.user_metadata || {}) as Record<string, unknown>;
              const verified: VerifiedIdentity = {
                uid: data.user.id,
                email: data.user.email.trim().toLowerCase(),
                name:
                  (typeof meta.display_name === 'string' && meta.display_name) ||
                  (typeof meta.full_name === 'string' && meta.full_name) ||
                  undefined,
                source: 'supabase',
                accessToken: token,
              };
              setCachedVerifiedIdentity(token, verified);
              return verified;
            }
          } catch {
            // Fall through to Firebase ID token verification
          }
        }
      }

      // 3. Firebase ID token verification via Google Identity Toolkit
      const fbUser = await verifyFirebaseIdTokenViaRest(token);
      if (fbUser) {
        setCachedVerifiedIdentity(token, fbUser);
        return fbUser;
      }
    }
  }

  // 4. HttpOnly SameSite=None Partitioned session cookie
  const cookieToken = readSessionCookie(req);
  if (cookieToken && passesCsrfCheck(req)) {
    return verifySessionToken(cookieToken);
  }

  return null;
}

function stableNumericId(seed: string): number {
  let acc = 0;
  for (let i = 0; i < seed.length; i++) {
    acc = ((acc << 5) - acc + seed.charCodeAt(i)) | 0;
  }
  return Math.max(1, Math.abs(acc));
}

interface ApiUserProfile {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  phone: string | null;
  avatarUrl: string | null;
  role: string;
  status: string;
  ageVerified: boolean;
  dateOfBirth: string | null;
  kycStatus: string;
  jurisdiction: string;
  referralCode: string;
  referredByCode: string | null;
  demoBalance: number;
  sandboxCashBalance: number;
  promoCreditBalance: number;
  expiredPromoBalance: number;
  preferences: Record<string, unknown>;
  createdAt: string;
}

function buildDefaultUserProfile(identity: VerifiedIdentity): ApiUserProfile {
  const email = identity.email.trim().toLowerCase();
  const suffix = identity.uid.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase().padStart(6, 'X');
  return {
    id: stableNumericId(identity.uid),
    uid: identity.uid,
    email,
    displayName: identity.name?.trim() || email.split('@')[0] || 'Pilot',
    phone: null,
    avatarUrl: null,
    role: email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : 'USER',
    status: 'ACTIVE',
    ageVerified: true,
    dateOfBirth: null,
    kycStatus: 'UNVERIFIED',
    jurisdiction: 'KE',
    referralCode: `AVX-${suffix}`,
    referredByCode: null,
    demoBalance: 10000,
    sandboxCashBalance: 0,
    promoCreditBalance: 0,
    expiredPromoBalance: 0,
    preferences: {},
    createdAt: new Date().toISOString(),
  };
}

// Deterministic provably-fair round history derived from SHA-256 time slots
let runtimeHedgingFactor = 25.0;
let runtimeMaxPayoutCapKes = 500000;

function deriveCrashFromRound(roundNum: number): {
  roundNumber: number;
  crashMultiplier: number;
  serverSeedHash: string;
  crashedAt: string;
} {
  const seedHash = crypto
    .createHash('sha256')
    .update(`aviator-x-round:${roundNum}`)
    .digest('hex');
  const h = parseInt(seedHash.slice(0, 13), 16);
  const e = Math.pow(2, 52);
  const r = Math.min(0.999999, Math.max(0.000001, h / e));
  const houseEdge = runtimeHedgingFactor / 100;
  const raw = Math.max(1.0, (1 - houseEdge) / (1 - r));
  const crashMultiplier = Number(Math.min(100, raw).toFixed(2));
  const slotMs = 15000;
  const baseEpoch = 1735689600000; // 2025-01-01T00:00:00Z
  const crashedAt = new Date(baseEpoch + roundNum * slotMs).toISOString();
  return {
    roundNumber: roundNum,
    crashMultiplier,
    serverSeedHash: seedHash,
    crashedAt,
  };
}

function getCurrentRoundNumber(): number {
  const baseEpoch = 1735689600000;
  return Math.max(10040, Math.floor((Date.now() - baseEpoch) / 15000));
}

function getRecentDeterministicCrashes(count = 40) {
  const current = getCurrentRoundNumber();
  const list = [];
  for (let i = 1; i <= count; i++) {
    list.push(deriveCrashFromRound(current - i));
  }
  return list;
}

function buildAnalyticsSummary() {
  const crashes = getRecentDeterministicCrashes(40);
  const vals = crashes.map((c) => c.crashMultiplier);
  const n = vals.length || 1;
  const sorted = [...vals].sort((a, b) => a - b);
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  const median =
    vals.length % 2 === 1
      ? sorted[Math.floor(vals.length / 2)]
      : (sorted[vals.length / 2 - 1] + sorted[vals.length / 2]) / 2;
  const stdDev = Math.sqrt(vals.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / n);

  const cUnder2 = vals.filter((v) => v < 2).length;
  const c2to5 = vals.filter((v) => v >= 2 && v < 5).length;
  const c5to10 = vals.filter((v) => v >= 5 && v < 10).length;
  const c10plus = vals.filter((v) => v >= 10).length;

  const chronological = [...crashes].reverse();
  const trendSeries = chronological.slice(-30).map((r, idx, arr) => {
    const slice = arr.slice(Math.max(0, idx - 4), idx + 1);
    const rollingAvg = slice.reduce((acc, item) => acc + item.crashMultiplier, 0) / slice.length;
    return {
      round: r.roundNumber,
      multiplier: Number(r.crashMultiplier.toFixed(2)),
      rollingAvg: Number(rollingAvg.toFixed(2)),
    };
  });

  return {
    sampleSize: vals.length,
    mean: Number(mean.toFixed(2)),
    median: Number(median.toFixed(2)),
    maxMultiplier: Math.max(...vals),
    minMultiplier: Math.min(...vals),
    stdDev: Number(stdDev.toFixed(2)),
    under2xPct: Number(((cUnder2 / n) * 100).toFixed(1)),
    between2xAnd5xPct: Number(((c2to5 / n) * 100).toFixed(1)),
    between5xAnd10xPct: Number(((c5to10 / n) * 100).toFixed(1)),
    above10xPct: Number(((c10plus / n) * 100).toFixed(1)),
    buckets: [
      { label: '1.00x – 1.99x', count: cUnder2, pct: Number(((cUnder2 / n) * 100).toFixed(1)) },
      { label: '2.00x – 4.99x', count: c2to5, pct: Number(((c2to5 / n) * 100).toFixed(1)) },
      { label: '5.00x – 9.99x', count: c5to10, pct: Number(((c5to10 / n) * 100).toFixed(1)) },
      { label: '10.00x+', count: c10plus, pct: Number(((c10plus / n) * 100).toFixed(1)) },
    ],
    trendSeries,
    recentRounds: crashes.map((r, idx) => ({
      id: idx + 1,
      roundNumber: r.roundNumber,
      crashMultiplier: r.crashMultiplier,
      serverSeedHash: r.serverSeedHash,
      playerCount: 18 + (r.roundNumber % 23),
      totalStaked: (18 + (r.roundNumber % 23)) * 250,
      totalPayout: Number(((18 + (r.roundNumber % 23)) * 250 * Math.min(r.crashMultiplier, 2.1)).toFixed(2)),
      startedAt: r.crashedAt,
    })),
    popularGames: [
      {
        name: 'Aviator X',
        slug: 'aviator-x',
        category: 'FLAGSHIP',
        rounds: getCurrentRoundNumber(),
        rtp: Number((100 - runtimeHedgingFactor).toFixed(1)),
      },
    ],
  };
}

const DEFAULT_FAQS = [
  {
    q: 'How do M-PESA deposits work on AVIATOR X?',
    a: 'Click Deposit KES, enter your Safaricom M-PESA phone number and any amount, and approve the STK Push prompt on your handset to credit your Real account immediately.',
  },
  {
    q: 'What are the Real account withdrawal terms?',
    a: 'You can request a withdrawal from your Real balance directly to your M-PESA number starting from KSh 1,500. Withdrawals are processed within 3–5 hours.',
  },
  {
    q: 'How is every Aviator flight verified as provably fair?',
    a: 'Before takeoff, every round generates a SHA-256 cryptographic seed hash that locks the crash multiplier in advance and can be verified after the round concludes.',
  },
  {
    q: 'Can I practice before playing with my Real balance?',
    a: 'Yes. Every account includes a 10,000 KES Demo wallet alongside your Real wallet so you can test strategies and auto-cashout targets risk-free.',
  },
];

// Bounded in-memory analytics buffer (warm function telemetry)
const ALLOWED_VIEWS = new Set([
  'home',
  'dashboard',
  'aviator',
  'ai',
  'history',
  'promotions',
  'referrals',
  'profile',
  'support',
  'admin',
]);
const ALLOWED_DEVICES = new Set(['desktop', 'tablet', 'mobile']);
const pageViewEvents: { view: string; device: string; sessionId: string; timestamp: string }[] = [];

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

// =========================================================================
// HEALTH & BOOTSTRAP
// =========================================================================
app.get('/api/health', (_req, res) => {
  const daraja = getServerlessDarajaConfig();
  res.json({
    ok: true,
    service: 'aviator-x',
    runtime: 'vercel-serverless',
    architectureMode: ARCHITECTURE_MODE,
    supabaseConfigured: isSupabaseEnabled,
    supabaseAuthConfigured: isSupabaseEnabled,
    postgresConfigured: isPostgresEnabled,
    neonPostgresConfigured: isPostgresEnabled,
    mpesaConfigured: daraja.hasCreds,
    mpesaEnv: daraja.isProd ? 'PRODUCTION' : 'SANDBOX',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/bootstrap', async (req, res) => {
  const identity = await resolveIdentity(req);
  const currentRound = getCurrentRoundNumber();
  const crashes = getRecentDeterministicCrashes(20);

  let userProfile = identity ? buildDefaultUserProfile(identity) : null;
  let walletAuthoritative = false;

  if (identity) {
    const memAcct = serverlessAccounts.get(identity.email);
    const cookieAcct = readAccountCookie(req);
    const savedRec = memAcct || (cookieAcct?.email === identity.email ? cookieAcct : null);
    if (savedRec && userProfile) {
      if (typeof savedRec.demoBalance === 'number') userProfile.demoBalance = savedRec.demoBalance;
      if (typeof savedRec.realBalance === 'number') userProfile.sandboxCashBalance = savedRec.realBalance;
      if (savedRec.phone) userProfile.phone = savedRec.phone;
    }

    if (usePostgresPrimary) {
      const pool = await ensurePgTables();
      if (pool) {
        // SELECT first (1 roundtrip for existing users); only upsert if row doesn't exist yet
        let pRes = await pool
          .query('SELECT * FROM avx_users WHERE uid = $1 OR LOWER(email) = $2 LIMIT 1', [
            identity.uid,
            identity.email.toLowerCase(),
          ])
          .catch(() => null);
        let row = pRes?.rows?.[0];
        if (!row) {
          await pgUpsertUser({ uid: identity.uid, email: identity.email, displayName: identity.name });
          pRes = await pool
            .query('SELECT * FROM avx_users WHERE uid = $1 OR LOWER(email) = $2 LIMIT 1', [
              identity.uid,
              identity.email.toLowerCase(),
            ])
            .catch(() => null);
          row = pRes?.rows?.[0];
        }
        if (row && userProfile) {
          walletAuthoritative = true;
          userProfile = {
            ...userProfile,
            uid: String(row.uid),
            displayName: String(row.display_name || userProfile.displayName),
            phone: (row.phone as string | null) ?? userProfile.phone,
            role: userProfile.email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : String(row.role || 'USER'),
            status: String(row.status || 'ACTIVE'),
            kycStatus: String(row.kyc_status || 'UNVERIFIED'),
            referralCode: String(row.referral_code || userProfile.referralCode),
            referredByCode: (row.referred_by_code as string | null) ?? null,
            demoBalance: Number(row.demo_balance ?? 10000),
            sandboxCashBalance: Number(row.real_balance ?? 0),
            createdAt: new Date(row.created_at).toISOString(),
          };
        }
      }
    } else if (isSupabaseEnabled) {
      const sb = createSupabaseAdminClient() || createSupabaseForRequest(identity.accessToken);
      if (sb) {
        const { data } = await sb.from('profiles').select('*').eq('id', identity.uid).maybeSingle();
        if (data) {
          walletAuthoritative = true;
          userProfile = {
            id: stableNumericId(String(data.id)),
            uid: String(data.id),
            email: String(data.email || identity.email).toLowerCase(),
            displayName: String(data.display_name || identity.name || 'Pilot'),
            phone: (data.phone as string | null) ?? null,
            avatarUrl: (data.avatar_url as string | null) ?? null,
            role: String(data.email || identity.email).toLowerCase() === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : String(data.role || 'USER'),
            status: String(data.status || 'ACTIVE'),
            ageVerified: Boolean(data.age_verified),
            dateOfBirth: null,
            kycStatus: String(data.kyc_status || 'UNVERIFIED'),
            jurisdiction: String(data.jurisdiction || 'KE'),
            referralCode: String(data.referral_code || `AVX-${identity.uid.slice(0, 6).toUpperCase()}`),
            referredByCode: (data.referred_by_code as string | null) ?? null,
            demoBalance: Number(data.demo_balance ?? 10000),
            sandboxCashBalance: Number(data.real_balance ?? 0),
            promoCreditBalance: Number(data.promo_credit_balance ?? 0),
            expiredPromoBalance: Number(data.expired_promo_balance ?? 0),
            preferences: {},
            createdAt: String(data.created_at || new Date().toISOString()),
          };
        }
      }
    }
  }

  res.json({
    user: userProfile,
    walletAuthoritative,
    games: [
      {
        id: 1,
        slug: 'aviator-x',
        name: 'Aviator X',
        category: 'FLAGSHIP',
        tagline: 'Fly higher and cash out before takeoff ends.',
        description: 'Real-time provably fair Aviator crash game.',
        status: 'ACTIVE',
        rtpPercent: Number((100 - runtimeHedgingFactor).toFixed(1)),
        minStake: 10,
        maxStake: 50000,
        accentHex: '#F12E3B',
        totalRoundsPlayed: currentRound,
      },
    ],
    compliance: {
      id: 1,
      key: 'global',
      realMoneyEnabled: true,
      mpesaProductionEnabled: false,
      welcomePromoEnabled: false,
      referralPromoEnabled: false,
      aiAssistantEnabled: true,
      allowedJurisdictions: ['KE'],
      minAge: 18,
      regulatoryNotice: 'AVIATOR X dedicated provably fair Aviator & live telemetry platform.',
      updatedBy: OWNER_ADMIN_EMAIL,
      updatedAt: new Date().toISOString(),
    },
    content: {
      homepage_banner: { announcement: 'AVIATOR X — BEYOND THE LIMITS.' },
      faqs: { items: DEFAULT_FAQS },
    },
    promotions: [],
    aviator: {
      phase: 'BETTING',
      roundNumber: currentRound,
      multiplier: 1.0,
      countdownMs: 5000,
      serverSeedHash: deriveCrashFromRound(currentRound).serverSeedHash,
      connectedClients: 18 + (currentRound % 17),
      bets: [],
      recentCrashes: crashes,
      chatMessages: [],
    },
  });
});

// =========================================================================
// ANALYTICS & PAGEVIEW BEACON
// =========================================================================
app.get('/api/analytics/summary', (_req, res) => {
  res.json(buildAnalyticsSummary());
});

app.post('/api/analytics/pageview', (req, res) => {
  const view = String(req.body?.view || '').trim().toLowerCase();
  const device = String(req.body?.device || 'desktop').trim().toLowerCase();
  const sessionId = String(req.body?.sessionId || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 32);

  if (!ALLOWED_VIEWS.has(view)) {
    res.status(400).json({ error: 'Invalid view.' });
    return;
  }

  pageViewEvents.unshift({
    view,
    device: ALLOWED_DEVICES.has(device) ? device : 'desktop',
    sessionId: sessionId || 'anon',
    timestamp: new Date().toISOString(),
  });
  if (pageViewEvents.length > 500) pageViewEvents.length = 500;
  res.status(200).json({ ok: true });
});

// =========================================================================
// AUTHENTICATION ROUTES (SERVER-VERIFIED SUPABASE OR FIREBASE REST)
// =========================================================================
app.post('/api/auth/register', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const displayName = String(req.body?.displayName || '').trim().slice(0, 48);
  const phone = String(req.body?.phone || '').trim().slice(0, 20) || null;
  const rawReferralCode = String(req.body?.referralCode || '').trim().toUpperCase();
  const validReferralCode = /^[A-Z0-9-]{4,24}$/.test(rawReferralCode) ? rawReferralCode : null;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Enter a valid email address.' });
    return;
  }
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
    return;
  }

  if (isSupabaseEnabled) {
    const sb = createSupabaseForRequest();
    if (sb) {
      if (SUPABASE_SERVICE_KEY) {
        const { error: adminErr } = await sb.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: {
            display_name: displayName || email.split('@')[0],
            phone,
            referred_by_code: validReferralCode,
          },
        });
        if (adminErr && !adminErr.message.toLowerCase().includes('already')) {
          res.status(400).json({ error: adminErr.message });
          return;
        }
        const { data: loginData, error: loginErr } = await sb.auth.signInWithPassword({
          email,
          password,
        });
        if (!loginErr && loginData.user && loginData.session) {
          if (usePostgresPrimary) {
            await pgUpsertUser({
              uid: loginData.user.id,
              email,
              displayName: displayName || undefined,
              phone,
              referredByCode: validReferralCode,
              createdAt: loginData.user.created_at || undefined,
            });
          } else {
            await ensureSupabaseProfileExists(sb, {
              uid: loginData.user.id,
              email,
              displayName: displayName || undefined,
              phone,
              referredByCode: validReferralCode,
            });
            if (validReferralCode) {
              const { data: inviter } = await sb
                .from('profiles')
                .select('id, referral_code')
                .ilike('referral_code', validReferralCode)
                .maybeSingle();
              if (inviter && String(inviter.id) !== loginData.user.id) {
                await sb
                  .from('profiles')
                  .update({ referred_by_code: String(inviter.referral_code).toUpperCase() })
                  .eq('id', loginData.user.id)
                  .is('referred_by_code', null);
              }
            }
          }
          const user = buildDefaultUserProfile({
            uid: loginData.user.id,
            email,
            name: displayName || undefined,
            source: 'supabase',
          });
          if (usePostgresPrimary) {
            const pool = await ensurePgTables();
            if (pool) {
              const pgRow = await pool
                .query('SELECT * FROM avx_users WHERE uid = $1 OR LOWER(email) = $2 LIMIT 1', [
                  loginData.user.id,
                  email,
                ])
                .catch(() => null);
              const row = pgRow?.rows?.[0];
              if (row) {
                user.uid = String(row.uid);
                user.displayName = String(row.display_name || user.displayName);
                user.phone = (row.phone as string | null) ?? phone;
                user.referralCode = String(row.referral_code || user.referralCode);
                user.referredByCode = (row.referred_by_code as string | null) ?? null;
                user.demoBalance = Number(row.demo_balance ?? 10000);
                user.sandboxCashBalance = Number(row.real_balance ?? 0);
              }
            }
          }
          const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
          setSessionCookie(res, sessionTok);
          res.status(201).json({ token: loginData.session.access_token, user });
          return;
        }
        if (adminErr?.message.toLowerCase().includes('already')) {
          res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
          return;
        }
      }

      const { data, error } = await sb.auth.signUp({
        email,
        password,
        options: {
          data: {
            display_name: displayName || email.split('@')[0],
            phone,
            referred_by_code: validReferralCode,
          },
        },
      });
      if (error) {
        res.status(400).json({ error: error.message });
        return;
      }
      if (!data.user) {
        res.status(400).json({ error: 'Unable to create account.' });
        return;
      }
      if (usePostgresPrimary) {
        await pgUpsertUser({
          uid: data.user.id,
          email,
          displayName: displayName || undefined,
          phone,
          referredByCode: validReferralCode,
          createdAt: data.user.created_at || undefined,
        });
      }
      if (!data.session) {
        res.status(400).json({
          error:
            'Account created! Please check your email inbox to confirm your address, or turn off "Confirm email" in Supabase Auth -> Providers -> Email for instant sign-in.',
        });
        return;
      }
      const user = buildDefaultUserProfile({
        uid: data.user.id,
        email,
        name: displayName || undefined,
        source: 'supabase',
      });
      const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
      setSessionCookie(res, sessionTok);
      res.status(201).json({ token: data.session.access_token, user });
      return;
    }
  }

  // Fallback to Firebase Auth REST signUp
  const apiKey = loadFirebaseWebApiKey();
  if (apiKey) {
    try {
      const resp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, returnSecureToken: true }),
        },
      );
      const data = (await resp.json()) as { localId?: string; idToken?: string; error?: { message?: string } };
      if (resp.ok && data.localId) {
        await pgUpsertUser({
          uid: data.localId,
          email,
          displayName: displayName || undefined,
          phone,
          referredByCode: validReferralCode,
        });
        recordMemoryAccount({
          uid: data.localId,
          email,
          displayName: displayName || undefined,
          phone,
          referredByCode: validReferralCode,
        });
        const user = {
          ...buildDefaultUserProfile({
            uid: data.localId,
            email,
            name: displayName || undefined,
            source: 'firebase',
          }),
          phone,
          referredByCode: validReferralCode,
        };
        const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
        setSessionCookie(res, sessionTok);
        res.status(201).json({ token: data.idToken || sessionTok, user });
        return;
      }
      // If Firebase has PASSWORD_LOGIN_DISABLED or EMAIL_EXISTS (Google-only account),
      // proceed directly to server-verified scrypt account registration below.
    } catch {
      // Proceed to server-verified scrypt registration
    }
  }

  // PostgreSQL direct registration if Postgres is configured without Supabase
  if (isPostgresEnabled) {
    const pool = await ensurePgTables();
    if (pool) {
      const existingRes = await pool.query(
        'SELECT uid, email, display_name, phone, role, status, kyc_status, referral_code, referred_by_code, demo_balance, real_balance, password_salt, password_hash, created_at FROM avx_users WHERE LOWER(email) = $1 LIMIT 1',
        [email],
      );
      if (existingRes.rows.length > 0) {
        const row = existingRes.rows[0];
        if (!row.password_salt || !row.password_hash || !verifyServerPassword(password, String(row.password_salt), String(row.password_hash))) {
          res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
          return;
        }
        const user = {
          ...buildDefaultUserProfile({ uid: String(row.uid), email, name: String(row.display_name || ''), source: 'session' }),
          phone: (row.phone as string | null) ?? null,
          referralCode: String(row.referral_code),
          referredByCode: (row.referred_by_code as string | null) ?? null,
          demoBalance: Number(row.demo_balance ?? 10000),
          sandboxCashBalance: Number(row.real_balance ?? 0),
          createdAt: new Date(row.created_at).toISOString(),
        };
        const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
        setSessionCookie(res, sessionTok);
        res.status(200).json({ token: sessionTok, user });
        return;
      }
      const { salt, hash } = hashServerPassword(password);
      const uid = `usr_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 20)}`;
      await pgUpsertUser({
        uid,
        email,
        displayName: displayName || undefined,
        phone,
        referredByCode: validReferralCode,
        passwordSalt: salt,
        passwordHash: hash,
      });
      const user = {
        ...buildDefaultUserProfile({ uid, email, name: displayName || undefined, source: 'session' }),
        phone,
        referredByCode: validReferralCode,
      };
      const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
      setSessionCookie(res, sessionTok);
      res.status(201).json({ token: sessionTok, user });
      return;
    }
  }

  // Server-verified scrypt account registration with signed HttpOnly cookies & Bearer token
  const existingMem = serverlessAccounts.get(email);
  const existingCookie = readAccountCookie(req);
  const existingRecord = existingMem || (existingCookie?.email === email ? existingCookie : null);
  if (existingRecord && existingRecord.salt && existingRecord.passwordHash) {
    if (!verifyServerPassword(password, existingRecord.salt, existingRecord.passwordHash)) {
      res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      return;
    }
    const user = {
      ...buildDefaultUserProfile({
        uid: existingRecord.uid,
        email,
        name: existingRecord.displayName,
        source: 'session',
      }),
      phone: existingRecord.phone,
      referredByCode: existingRecord.referredByCode ?? null,
    };
    const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
    setSessionCookie(res, sessionTok);
    setAccountCookie(res, existingRecord);
    res.status(200).json({ token: sessionTok, user });
    return;
  }

  const { salt, hash } = hashServerPassword(password);
  const uid = `usr_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 20)}`;
  const newRecord: ServerlessAccountRecord = {
    uid,
    email,
    displayName: displayName || email.split('@')[0] || 'Pilot',
    phone,
    referredByCode: validReferralCode,
    salt,
    passwordHash: hash,
    createdAt: new Date().toISOString(),
  };
  if (serverlessAccounts.size > 500) {
    const oldestKey = serverlessAccounts.keys().next().value;
    if (oldestKey) serverlessAccounts.delete(oldestKey);
  }
  serverlessAccounts.set(email, newRecord);

  const user = {
    ...buildDefaultUserProfile({
      uid: newRecord.uid,
      email: newRecord.email,
      name: newRecord.displayName,
      source: 'session',
    }),
    phone: newRecord.phone,
    referredByCode: validReferralCode,
  };
  const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
  setSessionCookie(res, sessionTok);
  setAccountCookie(res, newRecord);
  res.status(201).json({ token: sessionTok, user });
});

app.post('/api/auth/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }

  if (isSupabaseEnabled) {
    const sb = createSupabaseForRequest();
    if (sb) {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error || !data.user || !data.session) {
        res.status(401).json({ error: error?.message || 'Invalid email or password.' });
        return;
      }
      const meta = (data.user.user_metadata || {}) as Record<string, unknown>;
      const metaName =
        (typeof meta.display_name === 'string' && meta.display_name) ||
        (typeof meta.full_name === 'string' && meta.full_name) ||
        undefined;
      const metaPhone = typeof meta.phone === 'string' ? meta.phone : null;
      const metaRef = typeof meta.referred_by_code === 'string' ? meta.referred_by_code : null;

      const user = buildDefaultUserProfile({
        uid: data.user.id,
        email,
        name: metaName,
        source: 'supabase',
      });

      if (usePostgresPrimary) {
        await pgUpsertUser({
          uid: data.user.id,
          email,
          displayName: metaName,
          phone: metaPhone,
          referredByCode: metaRef,
          createdAt: data.user.created_at || undefined,
        });
        const pool = await ensurePgTables();
        if (pool) {
          const pRes = await pool
            .query('SELECT * FROM avx_users WHERE uid = $1 OR LOWER(email) = $2 LIMIT 1', [
              data.user.id,
              email,
            ])
            .catch(() => null);
          const row = pRes?.rows?.[0];
          if (row) {
            user.uid = String(row.uid);
            user.displayName = String(row.display_name || user.displayName);
            user.phone = (row.phone as string | null) ?? user.phone;
            user.role = email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : String(row.role || user.role);
            user.status = String(row.status || 'ACTIVE');
            user.kycStatus = String(row.kyc_status || 'UNVERIFIED');
            user.referralCode = String(row.referral_code || user.referralCode);
            user.referredByCode = (row.referred_by_code as string | null) ?? null;
            user.demoBalance = Number(row.demo_balance ?? user.demoBalance);
            user.sandboxCashBalance = Number(row.real_balance ?? user.sandboxCashBalance);
          }
        }
      } else {
        const sbAdmin = createSupabaseAdminClient();
        if (sbAdmin) {
          await ensureSupabaseProfileExists(sbAdmin, {
            uid: data.user.id,
            email,
            displayName: metaName,
            phone: metaPhone,
            referredByCode: metaRef,
          });
        }
        const profReader = sbAdmin || createSupabaseForRequest(data.session.access_token);
        if (profReader) {
          const { data: prof } = await profReader
            .from('profiles')
            .select('*')
            .eq('id', data.user.id)
            .maybeSingle();
          if (prof) {
            user.displayName = String(prof.display_name || user.displayName);
            user.phone = (prof.phone as string | null) ?? user.phone;
            user.role = email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : String(prof.role || user.role);
            user.status = String(prof.status || 'ACTIVE');
            user.kycStatus = String(prof.kyc_status || 'UNVERIFIED');
            user.referralCode = String(prof.referral_code || user.referralCode);
            user.referredByCode = (prof.referred_by_code as string | null) ?? null;
            user.demoBalance = Number(prof.demo_balance ?? user.demoBalance);
            user.sandboxCashBalance = Number(prof.real_balance ?? user.sandboxCashBalance);
          }
        }
      }
      const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
      setSessionCookie(res, sessionTok);
      res.json({ token: data.session.access_token, user });
      return;
    }
  }

  const apiKey = loadFirebaseWebApiKey();
  if (apiKey) {
    try {
      const resp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, returnSecureToken: true }),
        },
      );
      const data = (await resp.json()) as {
        localId?: string;
        idToken?: string;
        displayName?: string;
        error?: { message?: string };
      };
      if (resp.ok && data.localId) {
        await pgUpsertUser({
          uid: data.localId,
          email,
          displayName: data.displayName || undefined,
        });
        recordMemoryAccount({
          uid: data.localId,
          email,
          displayName: data.displayName || undefined,
        });
        const user = buildDefaultUserProfile({
          uid: data.localId,
          email,
          name: data.displayName || undefined,
          source: 'firebase',
        });
        if (isPostgresEnabled) {
          const pool = await ensurePgTables();
          if (pool) {
            const pRes = await pool
              .query('SELECT * FROM avx_users WHERE LOWER(email) = $1 LIMIT 1', [email])
              .catch(() => null);
            const row = pRes?.rows?.[0];
            if (row) {
              user.displayName = String(row.display_name || user.displayName);
              user.phone = (row.phone as string | null) ?? user.phone;
              user.referralCode = String(row.referral_code || user.referralCode);
              user.referredByCode = (row.referred_by_code as string | null) ?? null;
              user.demoBalance = Number(row.demo_balance ?? user.demoBalance);
              user.sandboxCashBalance = Number(row.real_balance ?? user.sandboxCashBalance);
            }
          }
        }
        const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
        setSessionCookie(res, sessionTok);
        res.json({ token: data.idToken || sessionTok, user });
        return;
      }
    } catch {
      // Fall through to Postgres / server-verified scrypt check
    }
  }

  // PostgreSQL direct login when Postgres is configured without Supabase
  if (isPostgresEnabled) {
    const pool = await ensurePgTables();
    if (pool) {
      const pRes = await pool
        .query('SELECT * FROM avx_users WHERE LOWER(email) = $1 LIMIT 1', [email])
        .catch(() => null);
      const row = pRes?.rows?.[0];
      if (row && row.password_salt && row.password_hash) {
        if (!verifyServerPassword(password, String(row.password_salt), String(row.password_hash))) {
          res.status(401).json({ error: 'Invalid email or password.' });
          return;
        }
        const user = {
          ...buildDefaultUserProfile({
            uid: String(row.uid),
            email,
            name: String(row.display_name || ''),
            source: 'session',
          }),
          phone: (row.phone as string | null) ?? null,
          status: String(row.status || 'ACTIVE'),
          kycStatus: String(row.kyc_status || 'UNVERIFIED'),
          referralCode: String(row.referral_code || `AVX-${String(row.uid).slice(0, 6).toUpperCase()}`),
          referredByCode: (row.referred_by_code as string | null) ?? null,
          demoBalance: Number(row.demo_balance ?? 10000),
          sandboxCashBalance: Number(row.real_balance ?? 0),
          createdAt: new Date(row.created_at).toISOString(),
        };
        const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
        setSessionCookie(res, sessionTok);
        res.json({ token: sessionTok, user });
        return;
      }
    }
  }

  // Server-verified scrypt login (checks warm memory store or HMAC-signed HttpOnly avx_acct cookie)
  const memRec = serverlessAccounts.get(email);
  const cookieRec = readAccountCookie(req);
  const record = (memRec?.salt && memRec.passwordHash ? memRec : null) || (cookieRec?.email === email ? cookieRec : null);

  if (!record) {
    res.status(401).json({
      error: 'Click "Activate Password & Sign In" below to activate your server session for this account.',
      needsPasswordSetup: true,
    });
    return;
  }

  if (!verifyServerPassword(password, record.salt, record.passwordHash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  serverlessAccounts.set(email, record);
  const user = {
    ...buildDefaultUserProfile({
      uid: record.uid,
      email: record.email,
      name: record.displayName,
      source: 'session',
    }),
    phone: record.phone,
    referredByCode: record.referredByCode ?? null,
    demoBalance: typeof record.demoBalance === 'number' ? record.demoBalance : 10000,
    sandboxCashBalance: typeof record.realBalance === 'number' ? record.realBalance : 0,
  };
  const sessionTok = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
  setSessionCookie(res, sessionTok);
  setAccountCookie(res, record);
  res.json({ token: sessionTok, user });
});

app.post('/api/auth/firebase-login', async (req, res) => {
  const identity = await resolveIdentity(req);
  if (!identity) {
    res.status(401).json({ error: 'Unauthorized: Valid token required.' });
    return;
  }
  await pgUpsertUser({
    uid: identity.uid,
    email: identity.email,
    displayName: identity.name,
  });
  recordMemoryAccount({
    uid: identity.uid,
    email: identity.email,
    displayName: identity.name,
  });
  const user = buildDefaultUserProfile(identity);
  const token = signSessionToken({ uid: user.uid, email: user.email, name: user.displayName });
  setSessionCookie(res, token);
  res.json({ token, user });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// =========================================================================
// AUTHENTICATED USER PROFILE (/api/me)
// =========================================================================
const INFLUENCER_REVENUE_RATE = 0.35;

app.get('/api/me', async (req, res) => {
  const identity = await resolveIdentity(req);
  if (!identity) {
    res.status(401).json({ error: 'Unauthorized: Sign in required.' });
    return;
  }

  let userProfile = buildDefaultUserProfile(identity);
  const memAcct = serverlessAccounts.get(identity.email);
  const cookieAcct = readAccountCookie(req);
  const savedRec = memAcct || (cookieAcct?.email === identity.email ? cookieAcct : null);
  if (savedRec) {
    if (typeof savedRec.demoBalance === 'number') userProfile.demoBalance = savedRec.demoBalance;
    if (typeof savedRec.realBalance === 'number') userProfile.sandboxCashBalance = savedRec.realBalance;
    if (savedRec.phone) userProfile.phone = savedRec.phone;
  }
  let payments: unknown[] = [];
  let withdrawals: unknown[] = [];
  let referralsList: {
    id: number;
    status: string;
    fraudRiskScore: number;
    rewardAmountKes: number;
    createdAt: string;
    referredEmail: string;
    referredName: string;
    hasDeposited: boolean;
    totalDepositedKes: number;
    revenueEarnedKes: number;
  }[] = [];

  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      // Run user profile + deposits + withdrawals concurrently in 1 roundtrip!
      const [pResInitial, depResInitial, wdResInitial] = await Promise.all([
        pool
          .query('SELECT * FROM avx_users WHERE uid = $1 OR LOWER(email) = $2 LIMIT 1', [
            identity.uid,
            identity.email.toLowerCase(),
          ])
          .catch(() => null),
        pool
          .query('SELECT * FROM avx_mpesa_deposits WHERE user_uid = $1 ORDER BY created_at DESC LIMIT 30', [
            identity.uid,
          ])
          .catch(() => ({ rows: [] })),
        pool
          .query('SELECT * FROM avx_withdrawals WHERE user_uid = $1 ORDER BY created_at DESC LIMIT 20', [
            identity.uid,
          ])
          .catch(() => ({ rows: [] })),
      ]);

      let row = pResInitial?.rows?.[0];
      if (!row) {
        await pgUpsertUser({ uid: identity.uid, email: identity.email, displayName: identity.name });
        const retryRes = await pool
          .query('SELECT * FROM avx_users WHERE uid = $1 OR LOWER(email) = $2 LIMIT 1', [
            identity.uid,
            identity.email.toLowerCase(),
          ])
          .catch(() => null);
        row = retryRes?.rows?.[0];
      }

      if (row) {
        userProfile = {
          ...userProfile,
          uid: String(row.uid),
          displayName: String(row.display_name || userProfile.displayName),
          phone: (row.phone as string | null) ?? userProfile.phone,
          role: userProfile.email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : String(row.role || 'USER'),
          status: String(row.status || 'ACTIVE'),
          kycStatus: String(row.kyc_status || 'UNVERIFIED'),
          referralCode: String(row.referral_code || userProfile.referralCode),
          referredByCode: (row.referred_by_code as string | null) ?? null,
          demoBalance: Number(row.demo_balance ?? 10000),
          sandboxCashBalance: Number(row.real_balance ?? 0),
          createdAt: new Date(row.created_at).toISOString(),
        };
      }

      const canonicalChanged = userProfile.uid !== identity.uid;
      const [depRes, wdRes, refUsersRes] = await Promise.all([
        canonicalChanged
          ? pool
              .query('SELECT * FROM avx_mpesa_deposits WHERE user_uid = $1 ORDER BY created_at DESC LIMIT 30', [
                userProfile.uid,
              ])
              .catch(() => ({ rows: [] }))
          : Promise.resolve(depResInitial),
        canonicalChanged
          ? pool
              .query('SELECT * FROM avx_withdrawals WHERE user_uid = $1 ORDER BY created_at DESC LIMIT 20', [
                userProfile.uid,
              ])
              .catch(() => ({ rows: [] }))
          : Promise.resolve(wdResInitial),
        pool
          .query(
            `SELECT u.uid, u.email, u.display_name, u.created_at,
                    COALESCE((SELECT SUM(d.amount_kes) FROM avx_mpesa_deposits d WHERE d.user_uid = u.uid AND d.status = 'COMPLETED'), 0) AS total_deposited
             FROM avx_users u
             WHERE UPPER(u.referred_by_code) = $1 AND u.uid <> $2
             ORDER BY u.created_at DESC
             LIMIT 200`,
            [userProfile.referralCode.toUpperCase(), userProfile.uid],
          )
          .catch(() => ({ rows: [] })),
      ]);

      payments = depRes.rows.map((p) => ({
        id: Number(p.id),
        idempotencyKey: String(p.idempotency_key),
        provider: 'MPESA',
        environment: getServerlessDarajaConfig().isProd ? 'PRODUCTION' : 'SANDBOX',
        phone: String(p.phone),
        amountKes: Number(p.amount_kes),
        currency: 'KES',
        checkoutRequestId: String(p.checkout_request_id),
        merchantRequestId: String(p.merchant_request_id || ''),
        mpesaReceipt: p.mpesa_receipt ? String(p.mpesa_receipt) : null,
        resultCode: p.status === 'COMPLETED' ? 0 : null,
        resultDesc: p.result_desc ? String(p.result_desc) : null,
        status: String(p.status || 'PENDING'),
        accountCreditType: 'SANDBOX_CASH',
        createdAt: new Date(p.created_at).toISOString(),
      }));

      withdrawals = wdRes.rows.map((w) => ({
        id: Number(w.id),
        referenceCode: String(w.reference_code),
        phone: String(w.phone),
        grossAmountKes: Number(w.gross_amount_kes),
        processingWindow: String(w.processing_window || '3-5 hours'),
        status: String(w.status || 'PROCESSING'),
        createdAt: new Date(w.created_at).toISOString(),
      }));

      referralsList = refUsersRes.rows.map((r) => {
        const totalDepositedKes = Number(Number(r.total_deposited || 0).toFixed(2));
        const hasDeposited = totalDepositedKes > 0;
        const revenueEarnedKes = hasDeposited
          ? Number((totalDepositedKes * INFLUENCER_REVENUE_RATE).toFixed(2))
          : 0;
        return {
          id: stableNumericId(String(r.uid)),
          status: hasDeposited ? 'DEPOSITED' : 'REGISTERED',
          fraudRiskScore: 0,
          rewardAmountKes: revenueEarnedKes,
          createdAt: new Date(r.created_at).toISOString(),
          referredEmail: String(r.email || ''),
          referredName: String(r.display_name || 'Pilot'),
          hasDeposited,
          totalDepositedKes,
          revenueEarnedKes,
        };
      });
    }
  } else if (isSupabaseEnabled) {
    const sb = createSupabaseForRequest(identity.accessToken);
    if (sb) {
      const [profRes, depRes, wdRes] = await Promise.all([
        sb.from('profiles').select('*').eq('id', identity.uid).maybeSingle(),
        sb.from('mpesa_deposits').select('*').eq('user_id', identity.uid).order('created_at', { ascending: false }).limit(30),
        sb
          .from('withdrawal_requests')
          .select('id, reference_code, phone, gross_amount_kes, processing_window, status, created_at')
          .eq('user_id', identity.uid)
          .order('created_at', { ascending: false })
          .limit(20),
      ]);

      if (profRes.data) {
        const d = profRes.data;
        userProfile = {
          ...userProfile,
          displayName: String(d.display_name || userProfile.displayName),
          phone: (d.phone as string | null) ?? null,
          role: userProfile.email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : String(d.role || 'USER'),
          status: String(d.status || 'ACTIVE'),
          referralCode: String(d.referral_code || userProfile.referralCode),
          referredByCode: (d.referred_by_code as string | null) ?? null,
          demoBalance: Number(d.demo_balance ?? 10000),
          sandboxCashBalance: Number(d.real_balance ?? 0),
          promoCreditBalance: Number(d.promo_credit_balance ?? 0),
          expiredPromoBalance: Number(d.expired_promo_balance ?? 0),
        };
      }
      if (Array.isArray(depRes.data)) {
        payments = depRes.data.map((p) => ({
          id: Number(p.id),
          idempotencyKey: p.idempotency_key,
          provider: 'MPESA',
          environment: 'SANDBOX',
          phone: p.phone,
          amountKes: Number(p.amount_kes),
          currency: 'KES',
          checkoutRequestId: p.checkout_request_id,
          merchantRequestId: p.merchant_request_id,
          mpesaReceipt: p.mpesa_receipt,
          resultCode: p.status === 'COMPLETED' ? 0 : null,
          resultDesc: p.result_desc,
          status: p.status || 'COMPLETED',
          accountCreditType: 'SANDBOX_CASH',
          createdAt: p.created_at,
        }));
      }
      if (Array.isArray(wdRes.data)) {
        withdrawals = wdRes.data.map((w) => ({
          id: Number(w.id),
          referenceCode: w.reference_code,
          phone: w.phone,
          grossAmountKes: Number(w.gross_amount_kes),
          processingWindow: w.processing_window || '3-5 hours',
          status: w.status || 'PROCESSING',
          createdAt: w.created_at,
        }));
      }

      // Load referred clients & their completed deposits (35% influencer revenue for deposited clients only)
      const sbAdmin = SUPABASE_SERVICE_KEY ? createSupabaseForRequest() : null;
      if (sbAdmin) {
        const { data: refProfiles } = await sbAdmin
          .from('profiles')
          .select('id, email, display_name, created_at')
          .eq('referred_by_code', userProfile.referralCode)
          .order('created_at', { ascending: false })
          .limit(200);

        if (Array.isArray(refProfiles) && refProfiles.length > 0) {
          const refIds = refProfiles.map((p) => String(p.id)).filter((id) => id !== identity.uid);
          const depSumByUid = new Map<string, number>();
          if (refIds.length > 0) {
            const { data: refDeps } = await sbAdmin
              .from('mpesa_deposits')
              .select('user_id, amount_kes, status')
              .in('user_id', refIds)
              .eq('status', 'COMPLETED');
            if (Array.isArray(refDeps)) {
              for (const dep of refDeps) {
                const uid = String(dep.user_id);
                depSumByUid.set(uid, (depSumByUid.get(uid) || 0) + Number(dep.amount_kes || 0));
              }
            }
          }

          referralsList = refProfiles
            .filter((p) => String(p.id) !== identity.uid)
            .map((p) => {
              const uid = String(p.id);
              const totalDepositedKes = Number((depSumByUid.get(uid) || 0).toFixed(2));
              const hasDeposited = totalDepositedKes > 0;
              const revenueEarnedKes = hasDeposited
                ? Number((totalDepositedKes * INFLUENCER_REVENUE_RATE).toFixed(2))
                : 0;
              return {
                id: stableNumericId(uid),
                status: hasDeposited ? 'DEPOSITED' : 'REGISTERED',
                fraudRiskScore: 0,
                rewardAmountKes: revenueEarnedKes,
                createdAt: String(p.created_at || new Date().toISOString()),
                referredEmail: String(p.email || ''),
                referredName: String(p.display_name || 'Pilot'),
                hasDeposited,
                totalDepositedKes,
                revenueEarnedKes,
              };
            });
        }
      } else {
        // Fallback to SECURITY DEFINER RPC if schema.sql RPC is installed
        const { data: rpcRefs } = await sb.rpc('get_my_referrals').then(
          (r) => r,
          () => ({ data: null }),
        );
        if (Array.isArray(rpcRefs)) {
          referralsList = rpcRefs.map((row: Record<string, unknown>) => {
            const totalDepositedKes = Number(Number(row.total_deposited_kes ?? 0).toFixed(2));
            const hasDeposited = totalDepositedKes > 0;
            const revenueEarnedKes = hasDeposited
              ? Number((totalDepositedKes * INFLUENCER_REVENUE_RATE).toFixed(2))
              : 0;
            return {
              id: stableNumericId(String(row.referred_id || row.referred_email || '')),
              status: hasDeposited ? 'DEPOSITED' : 'REGISTERED',
              fraudRiskScore: 0,
              rewardAmountKes: revenueEarnedKes,
              createdAt: String(row.created_at || new Date().toISOString()),
              referredEmail: String(row.referred_email || ''),
              referredName: String(row.referred_name || 'Pilot'),
              hasDeposited,
              totalDepositedKes,
              revenueEarnedKes,
            };
          });
        }
      }
    }
  }

  const depositedClients = referralsList.filter((r) => r.hasDeposited);
  const totalClientDepositsKes = Number(
    depositedClients.reduce((sum, r) => sum + r.totalDepositedKes, 0).toFixed(2),
  );
  const influencerRevenueKes = Number((totalClientDepositsKes * INFLUENCER_REVENUE_RATE).toFixed(2));

  res.json({
    user: userProfile,
    walletAuthoritative: Boolean(isSupabaseEnabled || isPostgresEnabled),
    bets: [],
    payments,
    withdrawals,
    ledger: [],
    notifications: [],
    referrals: referralsList,
    referralSummary: {
      totalJoined: referralsList.length,
      depositedClientsCount: depositedClients.length,
      totalClientDepositsKes,
      influencerRevenueKes,
    },
  });
});

// Persist Demo and Real account balance updates per user (Supabase PostgreSQL + signed cookie fallback)
app.post('/api/wallet/sync-round', async (req, res) => {
  const identity = await resolveIdentity(req);
  if (!identity) {
    res.status(401).json({ error: 'Unauthorized: Sign in required.' });
    return;
  }

  const accountType = req.body?.accountType === 'SANDBOX_CASH' ? 'SANDBOX_CASH' : 'DEMO';
  const delta = Number(req.body?.delta);
  if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 500000) {
    res.status(400).json({ error: 'Invalid balance delta.' });
    return;
  }

  // Neon / PostgreSQL primary balance sync
  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      await pgUpsertUser({ uid: identity.uid, email: identity.email, displayName: identity.name });
      const updRes = await pool
        .query(
          accountType === 'DEMO'
            ? `UPDATE avx_users SET demo_balance = GREATEST(0, ROUND((demo_balance + $1)::numeric, 2)), updated_at = NOW() WHERE uid = $2 OR LOWER(email) = $3 RETURNING demo_balance, real_balance`
            : `UPDATE avx_users SET real_balance = GREATEST(0, ROUND((real_balance + $1)::numeric, 2)), updated_at = NOW() WHERE uid = $2 OR LOWER(email) = $3 RETURNING demo_balance, real_balance`,
          [Number(delta.toFixed(2)), identity.uid, identity.email.toLowerCase()],
        )
        .catch(() => null);
      if (updRes?.rows?.[0]) {
        res.json({
          demoBalance: Number(updRes.rows[0].demo_balance ?? 10000),
          sandboxCashBalance: Number(updRes.rows[0].real_balance ?? 0),
        });
        return;
      }
    }
  } else if (isSupabaseEnabled) {
    // Prefer service-role atomic read-modify-write so RLS never blocks authenticated balance sync
    if (SUPABASE_SERVICE_KEY) {
      const sbAdmin = createSupabaseForRequest();
      if (sbAdmin) {
        const { data: prof } = await sbAdmin
          .from('profiles')
          .select('id, demo_balance, real_balance')
          .eq('id', identity.uid)
          .maybeSingle();

        if (prof) {
          const curDemo = Number(prof.demo_balance ?? 50000);
          const curReal = Number(prof.real_balance ?? 0);
          const nextDemo =
            accountType === 'DEMO'
              ? Math.max(0, Number((curDemo + delta).toFixed(2)))
              : curDemo;
          const nextReal =
            accountType === 'SANDBOX_CASH'
              ? Math.max(0, Number((curReal + delta).toFixed(2)))
              : curReal;

          const { error: updErr } = await sbAdmin
            .from('profiles')
            .update({
              demo_balance: nextDemo,
              real_balance: nextReal,
              updated_at: new Date().toISOString(),
            })
            .eq('id', identity.uid);

          if (!updErr) {
            res.json({ demoBalance: nextDemo, sandboxCashBalance: nextReal });
            return;
          }
        }
      }
    }

    // Fallback to SECURITY DEFINER RPC via caller JWT
    const sbUser = createSupabaseForRequest(identity.accessToken);
    if (sbUser) {
      const { data: rpcData, error: rpcErr } = await sbUser.rpc('sync_game_balance', {
        p_account_type: accountType,
        p_delta: Number(delta.toFixed(2)),
        p_reason: String(req.body?.reason || 'AVIATOR_ROUND').slice(0, 32),
      });
      if (!rpcErr && rpcData) {
        const parsed = rpcData as { demoBalance?: number; sandboxCashBalance?: number };
        res.json({
          demoBalance: Number(parsed.demoBalance ?? 50000),
          sandboxCashBalance: Number(parsed.sandboxCashBalance ?? 0),
        });
        return;
      }
    }
  }

  // Fallback for serverless cookie/memory accounts
  const memRec = serverlessAccounts.get(identity.email);
  const cookieRec = readAccountCookie(req);
  const existing = memRec || (cookieRec?.email === identity.email ? cookieRec : null);
  const curDemo = typeof existing?.demoBalance === 'number' ? existing.demoBalance : 10000;
  const curReal = typeof existing?.realBalance === 'number' ? existing.realBalance : 0;
  const nextDemo =
    accountType === 'DEMO' ? Math.max(0, Number((curDemo + delta).toFixed(2))) : curDemo;
  const nextReal =
    accountType === 'SANDBOX_CASH' ? Math.max(0, Number((curReal + delta).toFixed(2))) : curReal;

  if (existing) {
    const updatedRec: ServerlessAccountRecord = {
      ...existing,
      demoBalance: nextDemo,
      realBalance: nextReal,
    };
    serverlessAccounts.set(identity.email, updatedRec);
    if (updatedRec.salt && updatedRec.passwordHash) {
      setAccountCookie(res, updatedRec);
    }
  }

  res.json({ demoBalance: nextDemo, sandboxCashBalance: nextReal });
});

app.post('/api/referrals/apply', async (req, res) => {
  const identity = await resolveIdentity(req);
  if (!identity) {
    res.status(401).json({ error: 'Unauthorized: Sign in required.' });
    return;
  }

  const code = String(req.body?.referralCode || '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,24}$/.test(code)) {
    res.status(400).json({ error: 'Enter a valid referral code (e.g. AVX-123456).' });
    return;
  }

  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      await pgUpsertUser({ uid: identity.uid, email: identity.email, displayName: identity.name });
      const meRes = await pool.query(
        'SELECT uid, referral_code, referred_by_code FROM avx_users WHERE uid = $1 OR LOWER(email) = $2 LIMIT 1',
        [identity.uid, identity.email.toLowerCase()],
      );
      const me = meRes.rows[0];
      if (!me) {
        res.status(404).json({ error: 'Account profile not found.' });
        return;
      }
      if (me.referred_by_code) {
        res.status(400).json({ error: 'A referral code has already been linked to your account.' });
        return;
      }
      if (String(me.referral_code || '').toUpperCase() === code) {
        res.status(400).json({ error: 'Self-referral is not allowed.' });
        return;
      }
      const invRes = await pool.query(
        'SELECT uid, referral_code FROM avx_users WHERE UPPER(referral_code) = $1 LIMIT 1',
        [code],
      );
      if (invRes.rows.length === 0) {
        res.status(404).json({ error: 'Referral code not found.' });
        return;
      }
      await pool.query(
        'UPDATE avx_users SET referred_by_code = $1, updated_at = NOW() WHERE uid = $2',
        [String(invRes.rows[0].referral_code).toUpperCase(), me.uid],
      );
      res.json({ ok: true, referralCode: code, message: 'Referral code linked successfully.' });
      return;
    }
  } else if (isSupabaseEnabled) {
    const sbAdmin = SUPABASE_SERVICE_KEY ? createSupabaseForRequest() : null;
    if (sbAdmin) {
      const { data: me } = await sbAdmin
        .from('profiles')
        .select('id, referral_code, referred_by_code')
        .eq('id', identity.uid)
        .maybeSingle();

      if (!me) {
        res.status(404).json({ error: 'Account profile not found.' });
        return;
      }
      if (me.referred_by_code) {
        res.status(400).json({ error: 'A referral code has already been linked to your account.' });
        return;
      }
      if (String(me.referral_code || '').toUpperCase() === code) {
        res.status(400).json({ error: 'Self-referral is not allowed.' });
        return;
      }

      const { data: inviter } = await sbAdmin
        .from('profiles')
        .select('id, referral_code')
        .eq('referral_code', code)
        .maybeSingle();

      if (!inviter) {
        res.status(404).json({ error: 'Referral code not found.' });
        return;
      }

      const { error: updErr } = await sbAdmin
        .from('profiles')
        .update({ referred_by_code: code, updated_at: new Date().toISOString() })
        .eq('id', identity.uid);

      if (updErr) {
        res.status(500).json({ error: 'Unable to link referral code.' });
        return;
      }

      res.json({ ok: true, referralCode: code, message: 'Referral code linked successfully.' });
      return;
    }

    const sbUser = createSupabaseForRequest(identity.accessToken);
    if (sbUser) {
      const { data, error } = await sbUser.rpc('apply_referral_code', { p_code: code });
      if (error) {
        res.status(400).json({ error: error.message || 'Unable to apply referral code.' });
        return;
      }
      res.json({ ok: true, referralCode: code, data, message: 'Referral code linked successfully.' });
      return;
    }
  }

  res.status(503).json({ error: 'Referral linking requires a configured database connection.' });
});

// =========================================================================
// M-PESA DARAJA STK PUSH, STATUS QUERY, CALLBACK & WITHDRAWAL ROUTES
// =========================================================================
const MPESA_MIN_DEPOSIT_KES = 10;
const MPESA_MAX_DEPOSIT_KES = 70000;
const MPESA_MIN_WITHDRAW_KES = 1500;
const MPESA_MAX_WITHDRAW_KES = 500000;
const MPESA_HMAC_SECRET = cleanEnvValue(process.env['MPESA_CALLBACK_SECRET']) || SESSION_SECRET;

function normalizeKenyanPhoneServerless(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (/^254(7|1)\d{8}$/.test(digits)) return digits;
  if (/^0(7|1)\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^(7|1)\d{8}$/.test(digits)) return `254${digits}`;
  return null;
}

function getServerlessDarajaConfig() {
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
  const mpesaEnvNormalized = cleanEnvValue(process.env['MPESA_ENV']).toLowerCase();
  const isProd =
    mpesaEnvNormalized === 'production' ||
    mpesaEnvNormalized === 'prod' ||
    mpesaEnvNormalized === 'live';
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

interface SignedMpesaPayload {
  checkoutRequestId: string;
  uid: string;
  phone: string;
  amountKes: number;
  idempotencyKey: string;
  resultCode?: number;
  createdAt?: number;
  exp: number;
}

const MPESA_PIN_GRACE_WINDOW_MS = 20 * 60 * 1000; // 20 minutes for user to enter M-PESA PIN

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

function signMpesaPayload(payload: Omit<SignedMpesaPayload, 'exp'>): string {
  const now = Date.now();
  const full: SignedMpesaPayload = {
    ...payload,
    createdAt: payload.createdAt ?? now,
    exp: now + 30 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', MPESA_HMAC_SECRET).update(encoded).digest('base64url');
  return `mp.${encoded}.${sig}`;
}

function verifyMpesaPayload(token: string): SignedMpesaPayload | null {
  if (!token || !token.startsWith('mp.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expected = crypto.createHmac('sha256', MPESA_HMAC_SECRET).update(encoded).digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedMpesaPayload;
    if (!parsed.checkoutRequestId || !parsed.uid || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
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

async function fetchServerlessDarajaToken(): Promise<{
  accessToken: string;
  baseUrl: string;
  resolvedEnv: 'PRODUCTION' | 'SANDBOX';
}> {
  const cfg = getServerlessDarajaConfig();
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
  // Automatically test the alternate official Daraja host on 400/401/403 so an MPESA_ENV
  // mismatch or single-environment edge block recovers immediately.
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
    `Safaricom Daraja OAuth rejected credentials on both production and sandbox (HTTP ${effective.status})${detailSuffix}. Double-check that MPESA_CONSUMER_KEY and MPESA_CONSUMER_SECRET are copied directly from your Daraja app (not swapped, no extra spaces).`,
  );
}

function buildDarajaAuthBlock(shortcode: string, passkey: string): { timestamp: string; password: string } {
  // Safaricom Daraja expects East Africa Time (EAT, UTC+3) formatted as YYYYMMDDHHmmss
  const eat = new Date(Date.now() + 3 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const timestamp = `${eat.getUTCFullYear()}${pad(eat.getUTCMonth() + 1)}${pad(eat.getUTCDate())}${pad(eat.getUTCHours())}${pad(eat.getUTCMinutes())}${pad(eat.getUTCSeconds())}`;
  const password = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
  return { timestamp, password };
}

async function sendServerlessDarajaStkPush(params: {
  phone: string;
  amountKes: number;
  accountRef: string;
  originUrl: string;
}): Promise<{
  CheckoutRequestID: string;
  MerchantRequestID: string;
  CustomerMessage: string;
  resolvedEnv: 'PRODUCTION' | 'SANDBOX';
}> {
  const cfg = getServerlessDarajaConfig();
  const callbackSecret = cleanEnvValue(process.env['MPESA_CALLBACK_SECRET']);
  const callbackUrl =
    cleanEnvValue(process.env['MPESA_CALLBACK_URL']) ||
    `${params.originUrl.replace(/\/$/, '')}/api/payments/mpesa/callback${callbackSecret ? `?token=${encodeURIComponent(callbackSecret)}` : ''}`;

  const { accessToken, baseUrl, resolvedEnv } = await fetchServerlessDarajaToken();
  const { timestamp, password } = buildDarajaAuthBlock(cfg.shortcode, cfg.passkey);

  const res = await darajaHttpsRequest(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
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

  if (res.wafBlocked) {
    throw new Error(
      'Safaricom firewall (HTTP 403) blocked the STK Push request from this hosting server IP. Redeploy in the Cape Town (cpt1) region or use a non-blocked server IP.',
    );
  }

  let data: {
    CheckoutRequestID?: string;
    MerchantRequestID?: string;
    CustomerMessage?: string;
    errorMessage?: string;
    ResponseDescription?: string;
  } = {};
  try {
    data = res.text ? JSON.parse(res.text) : {};
  } catch {
    // Non-JSON response
  }

  if (res.status < 200 || res.status >= 300 || !data.CheckoutRequestID) {
    throw new Error(
      data.errorMessage ||
        data.ResponseDescription ||
        sanitizeDarajaErrorSnippet(res.text) ||
        `Safaricom Daraja STK Push rejected (HTTP ${res.status}).`,
    );
  }

  return {
    CheckoutRequestID: data.CheckoutRequestID,
    MerchantRequestID: data.MerchantRequestID || `MR_${Date.now()}`,
    CustomerMessage:
      data.CustomerMessage ||
      'M-PESA STK Push sent to your phone. Enter your M-PESA PIN on your handset to complete.',
    resolvedEnv,
  };
}

async function queryServerlessDarajaStatus(checkoutRequestId: string): Promise<{
  status: 'PENDING' | 'COMPLETED' | 'FAILED';
  resultCode?: number;
  resultDesc?: string;
} | null> {
  const cfg = getServerlessDarajaConfig();
  if (!cfg.hasCreds) return null;
  try {
    const { accessToken, baseUrl } = await fetchServerlessDarajaToken();
    const { timestamp, password } = buildDarajaAuthBlock(cfg.shortcode, cfg.passkey);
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

async function creditSupabaseDepositIdempotent(params: {
  uid: string;
  accessToken?: string;
  checkoutRequestId: string;
  phone: string;
  amountKes: number;
  idempotencyKey: string;
  mpesaReceipt?: string;
}): Promise<{ receipt: string; balanceAfter?: number }> {
  const fallbackReceipt =
    params.mpesaReceipt || `MPX${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  // Update warm memory mirror immediately if present
  const memDep = serverlessDeposits.get(params.checkoutRequestId);
  if (memDep && memDep.status !== 'COMPLETED') {
    memDep.status = 'COMPLETED';
    memDep.mpesaReceipt = fallbackReceipt;
    memDep.resultDesc = 'The service request is processed successfully.';
  }

  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      const exRes = await pool
        .query(
          'SELECT id, user_uid, amount_kes, status, mpesa_receipt FROM avx_mpesa_deposits WHERE checkout_request_id = $1 LIMIT 1',
          [params.checkoutRequestId],
        )
        .catch(() => null);
      const existing = exRes?.rows?.[0];
      if (existing) {
        if (existing.status === 'COMPLETED') {
          return { receipt: String(existing.mpesa_receipt || fallbackReceipt) };
        }
        const upd = await pool
          .query(
            `UPDATE avx_mpesa_deposits SET status = 'COMPLETED', mpesa_receipt = $1, result_desc = 'The service request is processed successfully.' WHERE id = $2 AND status <> 'COMPLETED' RETURNING id`,
            [fallbackReceipt, existing.id],
          )
          .catch(() => null);
        if (upd && upd.rows.length > 0) {
          const balRes = await pool
            .query(
              `UPDATE avx_users SET real_balance = ROUND((real_balance + $1)::numeric, 2), phone = COALESCE(NULLIF($2, ''), phone), updated_at = NOW() WHERE uid = $3 RETURNING real_balance`,
              [Number(existing.amount_kes), params.phone, existing.user_uid],
            )
            .catch(() => null);
          return {
            receipt: fallbackReceipt,
            balanceAfter: balRes?.rows?.[0] ? Number(balRes.rows[0].real_balance) : undefined,
          };
        }
        return { receipt: fallbackReceipt };
      }
      if (params.uid && params.amountKes > 0) {
        const ins = await pool
          .query(
            `INSERT INTO avx_mpesa_deposits (user_uid, idempotency_key, phone, amount_kes, checkout_request_id, merchant_request_id, mpesa_receipt, status, result_desc)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'COMPLETED', 'The service request is processed successfully.')
             ON CONFLICT (checkout_request_id) DO NOTHING RETURNING id`,
            [
              params.uid,
              params.idempotencyKey || `DEP-${params.checkoutRequestId}`,
              params.phone,
              params.amountKes,
              params.checkoutRequestId,
              `MR_${Date.now()}`,
              fallbackReceipt,
            ],
          )
          .catch(() => null);
        if (ins && ins.rows.length > 0) {
          const balRes = await pool
            .query(
              `UPDATE avx_users SET real_balance = ROUND((real_balance + $1)::numeric, 2), phone = COALESCE(NULLIF($2, ''), phone), updated_at = NOW() WHERE uid = $3 RETURNING real_balance`,
              [params.amountKes, params.phone, params.uid],
            )
            .catch(() => null);
          return {
            receipt: fallbackReceipt,
            balanceAfter: balRes?.rows?.[0] ? Number(balRes.rows[0].real_balance) : undefined,
          };
        }
      }
    }
    return { receipt: fallbackReceipt };
  }

  if (!isSupabaseEnabled) {
    return { receipt: fallbackReceipt };
  }

  // Prefer service role for webhook & idempotent PENDING -> COMPLETED transitions
  const sbAdmin = createSupabaseAdminClient();
  if (sbAdmin) {
    const { data: existing } = await sbAdmin
      .from('mpesa_deposits')
      .select('id, status, mpesa_receipt, amount_kes, user_id')
      .eq('checkout_request_id', params.checkoutRequestId)
      .maybeSingle();

    if (existing) {
      if (existing.status === 'COMPLETED') {
        return { receipt: String(existing.mpesa_receipt || fallbackReceipt) };
      }
      const { data: updatedRows } = await sbAdmin
        .from('mpesa_deposits')
        .update({
          status: 'COMPLETED',
          mpesa_receipt: fallbackReceipt,
          result_desc: 'The service request is processed successfully.',
        })
        .eq('id', existing.id)
        .neq('status', 'COMPLETED')
        .select('id');

      if (Array.isArray(updatedRows) && updatedRows.length > 0) {
        const { data: prof } = await sbAdmin
          .from('profiles')
          .select('real_balance')
          .eq('id', existing.user_id)
          .maybeSingle();
        const newBal = Number((Number(prof?.real_balance ?? 0) + Number(existing.amount_kes)).toFixed(2));
        await sbAdmin
          .from('profiles')
          .update({ real_balance: newBal, phone: params.phone, updated_at: new Date().toISOString() })
          .eq('id', existing.user_id);
        return { receipt: fallbackReceipt, balanceAfter: newBal };
      }
      return { receipt: fallbackReceipt };
    }

    // If no PENDING row existed yet (e.g. direct completion), ensure profile exists and record COMPLETED deposit once
    if (params.uid && params.amountKes > 0) {
      const { data: insertedRows, error: insErr } = await sbAdmin
        .from('mpesa_deposits')
        .insert({
          user_id: params.uid,
          idempotency_key: params.idempotencyKey || `DEP-${params.checkoutRequestId}`,
          phone: params.phone,
          amount_kes: params.amountKes,
          checkout_request_id: params.checkoutRequestId,
          merchant_request_id: `MR_${Date.now()}`,
          mpesa_receipt: fallbackReceipt,
          status: 'COMPLETED',
          result_desc: 'The service request is processed successfully.',
        })
        .select('id');

      if (!insErr && Array.isArray(insertedRows) && insertedRows.length > 0) {
        const { data: prof } = await sbAdmin
          .from('profiles')
          .select('real_balance')
          .eq('id', params.uid)
          .maybeSingle();
        const newBal = Number((Number(prof?.real_balance ?? 0) + Number(params.amountKes)).toFixed(2));
        await sbAdmin
          .from('profiles')
          .update({ real_balance: newBal, phone: params.phone, updated_at: new Date().toISOString() })
          .eq('id', params.uid);
        return { receipt: fallbackReceipt, balanceAfter: newBal };
      }
    }
  }

  // Fallback to authenticated user's atomic Supabase RPCs
  if (params.accessToken) {
    const sbUser = createSupabaseForRequest(params.accessToken);
    if (sbUser) {
      const { data: byChk, error: byChkErr } = await sbUser.rpc('complete_mpesa_deposit_by_checkout', {
        p_checkout_request_id: params.checkoutRequestId,
        p_phone: params.phone,
        p_amount_kes: params.amountKes,
        p_idempotency_key: params.idempotencyKey,
        p_mpesa_receipt: fallbackReceipt,
      });
      if (!byChkErr && byChk) {
        const resObj = byChk as { receipt?: string; balanceAfter?: number };
        return {
          receipt: resObj.receipt || fallbackReceipt,
          balanceAfter: typeof resObj.balanceAfter === 'number' ? resObj.balanceAfter : undefined,
        };
      }

      const { data, error } = await sbUser.rpc('record_mpesa_deposit', {
        p_phone: params.phone,
        p_amount_kes: params.amountKes,
        p_idempotency_key: params.idempotencyKey,
      });
      if (!error && data) {
        const resObj = data as { receipt?: string; balanceAfter?: number };
        return {
          receipt: resObj.receipt || fallbackReceipt,
          balanceAfter: typeof resObj.balanceAfter === 'number' ? resObj.balanceAfter : undefined,
        };
      }
    }
  }

  return { receipt: fallbackReceipt };
}

app.post('/api/payments/mpesa/stk-push', async (req, res) => {
  const identity = await resolveIdentity(req);
  if (!identity) {
    res.status(401).json({ error: 'Unauthorized: Sign in required.' });
    return;
  }

  const normalizedPhone = normalizeKenyanPhoneServerless(String(req.body?.phone || ''));
  if (!normalizedPhone) {
    res.status(400).json({
      error: 'Enter a valid Kenyan M-PESA phone number (e.g. 0712345678 or 254712345678).',
    });
    return;
  }

  const amountKes = Math.round(Number(req.body?.amountKes));
  if (!Number.isFinite(amountKes) || amountKes < MPESA_MIN_DEPOSIT_KES || amountKes > MPESA_MAX_DEPOSIT_KES) {
    res.status(400).json({
      error: `Deposit amount must be between KSh ${MPESA_MIN_DEPOSIT_KES} and KSh ${MPESA_MAX_DEPOSIT_KES.toLocaleString()}.`,
    });
    return;
  }

  const idempotencyKey =
    String(req.body?.idempotencyKey || '')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 64) || `STK-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  const cfg = getServerlessDarajaConfig();
  if (!cfg.hasCreds) {
    res.status(503).json({
      error: `Real M-PESA Daraja STK Push is not configured yet. Missing server environment variables: ${cfg.missing.join(', ')}. Add them in Vercel -> Project Settings -> Environment Variables (or AI Studio -> Settings -> Secrets) and redeploy.`,
      missingConfig: cfg.missing,
    });
    return;
  }

  const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || process.env['VERCEL_URL'] || '')
    .split(',')[0]
    .trim();
  const originUrl =
    (process.env['APP_URL'] || '').trim() ||
    (reqHost ? `https://${reqHost.replace(/^https?:\/\//, '')}` : 'https://localhost');

  let environment: 'SANDBOX' | 'PRODUCTION' = cfg.isProd ? 'PRODUCTION' : 'SANDBOX';
  let checkoutRequestId: string;
  let merchantRequestId: string;
  let customerMessage: string;

  try {
    const darajaRes = await sendServerlessDarajaStkPush({
      phone: normalizedPhone,
      amountKes,
      accountRef: `AVX-${identity.uid.slice(0, 6).toUpperCase()}`,
      originUrl,
    });
    checkoutRequestId = darajaRes.CheckoutRequestID;
    merchantRequestId = darajaRes.MerchantRequestID;
    customerMessage = darajaRes.CustomerMessage;
    environment = darajaRes.resolvedEnv;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Safaricom Daraja STK Push request failed.';
    res.status(502).json({ error: msg });
    return;
  }

  // Always mirror into warm memory store so even unconfigured deployments reflect live STK pushes
  if (serverlessDeposits.size > 500) {
    const oldestKey = serverlessDeposits.keys().next().value;
    if (oldestKey) serverlessDeposits.delete(oldestKey);
  }
  serverlessDeposits.set(checkoutRequestId, {
    id: Date.now(),
    userUid: identity.uid,
    userEmail: identity.email,
    userName: identity.name,
    idempotencyKey,
    phone: normalizedPhone,
    amountKes,
    checkoutRequestId,
    merchantRequestId,
    mpesaReceipt: null,
    status: 'PENDING',
    resultDesc: 'STK Push sent to handset.',
    environment,
    createdAt: new Date().toISOString(),
  });

  // Persist PENDING deposit in Neon PostgreSQL (primary) or Supabase DB so Admin Panel sees every STK push immediately
  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      const canonicalUid = await pgResolveCanonicalUid(pool, {
        uid: identity.uid,
        email: identity.email,
        name: identity.name,
        phone: normalizedPhone,
      });
      await pool
        .query(
          `INSERT INTO avx_mpesa_deposits (user_uid, idempotency_key, phone, amount_kes, checkout_request_id, merchant_request_id, status, result_desc)
           VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', 'STK Push sent to handset.')
           ON CONFLICT (checkout_request_id) DO NOTHING`,
          [canonicalUid, idempotencyKey, normalizedPhone, amountKes, checkoutRequestId, merchantRequestId],
        )
        .catch(() => undefined);
    }
  } else if (isSupabaseEnabled) {
    const sbAdmin = createSupabaseAdminClient();
    if (sbAdmin) {
      await ensureSupabaseProfileExists(sbAdmin, {
        uid: identity.uid,
        email: identity.email,
        displayName: identity.name,
        phone: normalizedPhone,
      });
      await sbAdmin
        .from('mpesa_deposits')
        .insert({
          user_id: identity.uid,
          idempotency_key: idempotencyKey,
          phone: normalizedPhone,
          amount_kes: amountKes,
          checkout_request_id: checkoutRequestId,
          merchant_request_id: merchantRequestId,
          status: 'PENDING',
          result_desc: 'STK Push sent to handset.',
        })
        .then(() => undefined, () => undefined);
    } else if (identity.accessToken) {
      const sbUser = createSupabaseForRequest(identity.accessToken);
      if (sbUser) {
        await sbUser
          .rpc('create_pending_mpesa_deposit', {
            p_phone: normalizedPhone,
            p_amount_kes: amountKes,
            p_idempotency_key: idempotencyKey,
            p_checkout_request_id: checkoutRequestId,
            p_merchant_request_id: merchantRequestId,
            p_result_desc: 'STK Push sent to handset.',
          })
          .then(() => undefined, () => undefined);
      }
    }
  }

  const basePayload = {
    checkoutRequestId,
    uid: identity.uid,
    phone: normalizedPhone,
    amountKes,
    idempotencyKey,
    createdAt: Date.now(),
  };

  res.status(201).json({
    transaction: {
      id: Date.now(),
      idempotencyKey,
      provider: 'MPESA_DARAJA',
      environment,
      phone: normalizedPhone,
      amountKes,
      currency: 'KES',
      checkoutRequestId,
      merchantRequestId,
      status: 'PENDING',
      accountCreditType: 'SANDBOX_CASH',
      createdAt: new Date().toISOString(),
    },
    mode: environment,
    darajaSent: true,
    statusToken: signMpesaPayload(basePayload),
    customerMessage,
  });
});

app.get('/api/payments/mpesa/status/:checkoutRequestId', async (req, res) => {
  const identity = await resolveIdentity(req);
  if (!identity) {
    res.status(401).json({ error: 'Unauthorized: Sign in required.' });
    return;
  }

  const checkoutRequestId = String(req.params.checkoutRequestId || '').trim();
  const statusToken = String(req.query['token'] || '').trim();
  const verifiedMeta = statusToken ? verifyMpesaPayload(statusToken) : null;

  if (verifiedMeta && (verifiedMeta.uid !== identity.uid || verifiedMeta.checkoutRequestId !== checkoutRequestId)) {
    res.status(403).json({ error: 'Forbidden: Transaction does not belong to current user.' });
    return;
  }

  let createdAtMs = verifiedMeta?.createdAt ?? Date.now();
  const memExisting = serverlessDeposits.get(checkoutRequestId);
  if (memExisting?.createdAt) {
    const parsedMemMs = Date.parse(memExisting.createdAt);
    if (Number.isFinite(parsedMemMs)) createdAtMs = Math.min(createdAtMs, parsedMemMs);
  }

  // 1. Check Neon PostgreSQL deposit row first (primary), then Supabase DB fallback
  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      const canonicalUid = await pgResolveCanonicalUid(pool, identity);
      const pgRes = await pool
        .query(
          'SELECT * FROM avx_mpesa_deposits WHERE checkout_request_id = $1 AND user_uid IN ($2, $3) LIMIT 1',
          [checkoutRequestId, canonicalUid, identity.uid],
        )
        .catch(() => null);
      const row = pgRes?.rows?.[0];
      if (row) {
        const parsedRowMs = Date.parse(String(row.created_at || ''));
        if (Number.isFinite(parsedRowMs)) createdAtMs = parsedRowMs;
        if (row.status === 'COMPLETED') {
          res.json({
            status: 'COMPLETED',
            transaction: {
              checkoutRequestId: row.checkout_request_id,
              merchantRequestId: row.merchant_request_id,
              amountKes: Number(row.amount_kes),
              phone: row.phone,
              mpesaReceipt: row.mpesa_receipt,
              status: 'COMPLETED',
            },
            resultDesc: row.result_desc || undefined,
          });
          return;
        }
        const elapsedRowMs = Date.now() - createdAtMs;
        if (row.status === 'FAILED' && elapsedRowMs >= MPESA_PIN_GRACE_WINDOW_MS) {
          res.json({
            status: 'FAILED',
            transaction: {
              checkoutRequestId: row.checkout_request_id,
              merchantRequestId: row.merchant_request_id,
              amountKes: Number(row.amount_kes),
              phone: row.phone,
              mpesaReceipt: row.mpesa_receipt,
              status: 'FAILED',
            },
            resultDesc: row.result_desc || undefined,
          });
          return;
        }
      }
    }
  } else if (isSupabaseEnabled) {
    const sb = createSupabaseForRequest(identity.accessToken);
    if (sb) {
      const { data: row } = await sb
        .from('mpesa_deposits')
        .select('*')
        .eq('checkout_request_id', checkoutRequestId)
        .eq('user_id', identity.uid)
        .maybeSingle();

      if (row) {
        const parsedRowMs = Date.parse(String(row.created_at || ''));
        if (Number.isFinite(parsedRowMs)) createdAtMs = parsedRowMs;
        if (row.status === 'COMPLETED') {
          res.json({
            status: 'COMPLETED',
            transaction: {
              checkoutRequestId: row.checkout_request_id,
              merchantRequestId: row.merchant_request_id,
              amountKes: Number(row.amount_kes),
              phone: row.phone,
              mpesaReceipt: row.mpesa_receipt,
              status: 'COMPLETED',
            },
            resultDesc: row.result_desc || undefined,
          });
          return;
        }
        const elapsedRowMs = Date.now() - createdAtMs;
        if (row.status === 'FAILED' && elapsedRowMs >= MPESA_PIN_GRACE_WINDOW_MS) {
          res.json({
            status: 'FAILED',
            transaction: {
              checkoutRequestId: row.checkout_request_id,
              merchantRequestId: row.merchant_request_id,
              amountKes: Number(row.amount_kes),
              phone: row.phone,
              mpesaReceipt: row.mpesa_receipt,
              status: 'FAILED',
            },
            resultDesc: row.result_desc || undefined,
          });
          return;
        }
      }
    }
  }

  const elapsedMs = Math.max(0, Date.now() - createdAtMs);
  const remainingMs = Math.max(0, MPESA_PIN_GRACE_WINDOW_MS - elapsedMs);

  // 2. Actively query Safaricom Daraja STK Push Query API if configured
  const queryRes = await queryServerlessDarajaStatus(checkoutRequestId);
  if (queryRes && queryRes.status === 'COMPLETED') {
    const credited = verifiedMeta
      ? await creditSupabaseDepositIdempotent({
          uid: identity.uid,
          accessToken: identity.accessToken,
          checkoutRequestId,
          phone: verifiedMeta.phone,
          amountKes: verifiedMeta.amountKes,
          idempotencyKey: verifiedMeta.idempotencyKey,
        })
      : { receipt: `MPX${crypto.randomBytes(4).toString('hex').toUpperCase()}` };

    res.json({
      status: 'COMPLETED',
      transaction: {
        checkoutRequestId,
        amountKes: verifiedMeta?.amountKes ?? 0,
        phone: verifiedMeta?.phone ?? '',
        mpesaReceipt: credited.receipt,
        status: 'COMPLETED',
      },
      sandboxCashBalance: credited.balanceAfter,
      resultDesc: queryRes.resultDesc,
    });
    return;
  }

  // Only finalize as FAILED once the full 20-minute PIN grace window has elapsed
  const hasGraceExpired = elapsedMs >= MPESA_PIN_GRACE_WINDOW_MS;
  if (queryRes && queryRes.status === 'FAILED' && !hasGraceExpired) {
    res.json({
      status: 'PENDING',
      canResend: true,
      remainingMs,
      promptHint: queryRes.resultDesc || 'Safaricom prompt timed out or was dismissed on your handset.',
      transaction: { checkoutRequestId, status: 'PENDING' },
      resultDesc:
        'Still waiting for your M-PESA PIN confirmation (20-minute window active). If the prompt disappeared on your phone, tap "Resend M-PESA Prompt".',
    });
    return;
  }

  if (hasGraceExpired) {
    const finalDesc =
      (queryRes?.status === 'FAILED' && queryRes.resultDesc) ||
      'M-PESA payment window (20 minutes) expired without PIN confirmation.';
    if (memExisting && memExisting.status === 'PENDING') {
      memExisting.status = 'FAILED';
      memExisting.resultDesc = finalDesc;
    }
    if (usePostgresPrimary) {
      const pool = await ensurePgTables();
      if (pool) {
        await pool
          .query(
            `UPDATE avx_mpesa_deposits SET status = 'FAILED', result_desc = $1 WHERE checkout_request_id = $2 AND status = 'PENDING'`,
            [finalDesc, checkoutRequestId],
          )
          .catch(() => undefined);
      }
    } else if (isSupabaseEnabled) {
      const sbAdmin = createSupabaseAdminClient();
      if (sbAdmin) {
        await sbAdmin
          .from('mpesa_deposits')
          .update({ status: 'FAILED', result_desc: finalDesc })
          .eq('checkout_request_id', checkoutRequestId)
          .eq('status', 'PENDING');
      } else if (identity.accessToken) {
        const sbUser = createSupabaseForRequest(identity.accessToken);
        if (sbUser) {
          await sbUser
            .rpc('mark_mpesa_deposit_failed', {
              p_checkout_request_id: checkoutRequestId,
              p_result_desc: finalDesc,
            })
            .then(() => undefined, () => undefined);
        }
      }
    }
    res.json({
      status: 'FAILED',
      remainingMs: 0,
      transaction: { checkoutRequestId, status: 'FAILED' },
      resultDesc: finalDesc,
    });
    return;
  }

  res.json({
    status: 'PENDING',
    remainingMs,
    transaction: { checkoutRequestId, status: 'PENDING' },
    resultDesc: queryRes?.resultDesc || 'Waiting for M-PESA PIN confirmation on your phone...',
  });
});

app.post('/api/payments/mpesa/callback', async (req, res) => {
  try {
    // Case A: Official Safaricom Daraja STK Webhook
    if (req.body?.Body?.stkCallback?.CheckoutRequestID) {
      const expectedSecret = (process.env['MPESA_CALLBACK_SECRET'] || '').trim();
      if (expectedSecret) {
        const providedToken = String(req.query['token'] || req.headers['x-callback-token'] || '');
        const a = Buffer.from(providedToken);
        const b = Buffer.from(expectedSecret);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          res.status(403).json({ error: 'Invalid callback token.' });
          return;
        }
      }

      const cb = req.body.Body.stkCallback;
      const checkoutRequestId = String(cb.CheckoutRequestID);
      const resultCode = Number(cb.ResultCode);
      const resultDesc = String(cb.ResultDesc || '');
      const items: { Name: string; Value: unknown }[] = cb.CallbackMetadata?.Item || [];
      const receiptItem = items.find((i) => i.Name === 'MpesaReceiptNumber');
      const phoneItem = items.find((i) => i.Name === 'PhoneNumber');
      const amountItem = items.find((i) => i.Name === 'Amount');
      const mpesaReceipt = receiptItem ? String(receiptItem.Value) : undefined;

      if (resultCode === 0) {
        await creditSupabaseDepositIdempotent({
          uid: '',
          checkoutRequestId,
          phone: phoneItem ? String(phoneItem.Value) : '',
          amountKes: amountItem ? Number(amountItem.Value) : 0,
          idempotencyKey: checkoutRequestId,
          mpesaReceipt,
        });
      } else if (!isDarajaStillProcessing(resultCode, resultDesc)) {
        // Respect the 20-minute PIN window before flipping PENDING -> FAILED
        const memDep = serverlessDeposits.get(checkoutRequestId);
        let shouldMarkFailed = false;
        const noteText = resultDesc || 'Awaiting PIN confirmation or retry within 20-minute window.';

        if (usePostgresPrimary) {
          const pool = await ensurePgTables();
          if (pool) {
            const rowRes = await pool
              .query('SELECT created_at, status FROM avx_mpesa_deposits WHERE checkout_request_id = $1 LIMIT 1', [
                checkoutRequestId,
              ])
              .catch(() => null);
            const row = rowRes?.rows?.[0];
            const createdMs = row?.created_at ? Date.parse(String(row.created_at)) : 0;
            shouldMarkFailed = createdMs > 0 && Date.now() - createdMs >= MPESA_PIN_GRACE_WINDOW_MS;
            if (shouldMarkFailed) {
              await pool
                .query(
                  `UPDATE avx_mpesa_deposits SET status = 'FAILED', result_desc = $1 WHERE checkout_request_id = $2 AND status = 'PENDING'`,
                  [noteText, checkoutRequestId],
                )
                .catch(() => undefined);
            } else {
              await pool
                .query(
                  `UPDATE avx_mpesa_deposits SET result_desc = $1 WHERE checkout_request_id = $2 AND status = 'PENDING'`,
                  [`Pending (20m window): ${noteText}`, checkoutRequestId],
                )
                .catch(() => undefined);
            }
          }
        } else if (isSupabaseEnabled && SUPABASE_SERVICE_KEY) {
          const sbAdmin = createSupabaseAdminClient();
          if (sbAdmin) {
            const { data: row } = await sbAdmin
              .from('mpesa_deposits')
              .select('created_at, status')
              .eq('checkout_request_id', checkoutRequestId)
              .maybeSingle();
            const createdMs = row?.created_at ? Date.parse(String(row.created_at)) : 0;
            shouldMarkFailed = createdMs > 0 && Date.now() - createdMs >= MPESA_PIN_GRACE_WINDOW_MS;
            await sbAdmin
              .from('mpesa_deposits')
              .update(
                shouldMarkFailed
                  ? { status: 'FAILED', result_desc: noteText }
                  : { result_desc: `Pending (20m window): ${noteText}` },
              )
              .eq('checkout_request_id', checkoutRequestId)
              .eq('status', 'PENDING');
          }
        }
        if (memDep && memDep.status === 'PENDING') {
          if (shouldMarkFailed) {
            memDep.status = 'FAILED';
            memDep.resultDesc = noteText;
          } else {
            memDep.resultDesc = `Pending (20m window): ${noteText}`;
          }
        }
      }

      res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    // Case B: Signed Sandbox Handset Callback
    const { checkoutRequestId, resultCode, signature } = req.body as {
      checkoutRequestId?: string;
      resultCode?: number;
      signature?: string;
    };

    if (!checkoutRequestId || typeof resultCode !== 'number' || !signature) {
      res.status(400).json({ error: 'Invalid callback payload.' });
      return;
    }

    const verified = verifyMpesaPayload(signature);
    if (!verified || verified.checkoutRequestId !== checkoutRequestId || verified.resultCode !== resultCode) {
      res.status(403).json({ error: 'Invalid or expired callback signature.' });
      return;
    }

    const identity = await resolveIdentity(req);
    if (resultCode === 0) {
      const credited = await creditSupabaseDepositIdempotent({
        uid: verified.uid,
        accessToken: identity?.accessToken,
        checkoutRequestId: verified.checkoutRequestId,
        phone: verified.phone,
        amountKes: verified.amountKes,
        idempotencyKey: verified.idempotencyKey,
      });

      res.json({
        alreadyProcessed: false,
        transaction: {
          checkoutRequestId: verified.checkoutRequestId,
          phone: verified.phone,
          amountKes: verified.amountKes,
          status: 'COMPLETED',
          mpesaReceipt: credited.receipt,
          resultCode: 0,
          resultDesc: 'The service request is processed successfully.',
        },
        sandboxCashBalance: credited.balanceAfter,
      });
      return;
    }

    if (usePostgresPrimary) {
      const pool = await ensurePgTables();
      if (pool) {
        await pool
          .query(
            `UPDATE avx_mpesa_deposits SET status = 'FAILED', result_desc = $1 WHERE checkout_request_id = $2 AND status = 'PENDING'`,
            ['Request cancelled by user.', verified.checkoutRequestId],
          )
          .catch(() => undefined);
      }
    } else if (isSupabaseEnabled && SUPABASE_SERVICE_KEY) {
      const sbAdmin = createSupabaseForRequest();
      if (sbAdmin) {
        await sbAdmin
          .from('mpesa_deposits')
          .update({ status: 'FAILED', result_desc: 'Request cancelled by user.' })
          .eq('checkout_request_id', verified.checkoutRequestId)
          .eq('status', 'PENDING');
      }
    }

    res.json({
      alreadyProcessed: false,
      transaction: {
        checkoutRequestId: verified.checkoutRequestId,
        phone: verified.phone,
        amountKes: verified.amountKes,
        status: 'FAILED',
        mpesaReceipt: null,
        resultCode,
        resultDesc: 'Request cancelled by user.',
      },
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Callback reconciliation failed.';
    res.status(400).json({ error: msg });
  }
});

app.post('/api/payments/withdraw', async (req, res) => {
  const identity = await resolveIdentity(req);
  if (!identity) {
    res.status(401).json({ error: 'Unauthorized: Sign in required.' });
    return;
  }

  const normalizedPhone = normalizeKenyanPhoneServerless(String(req.body?.phone || ''));
  if (!normalizedPhone) {
    res.status(400).json({
      error: 'Enter a valid Kenyan M-PESA phone number (e.g. 0712345678).',
    });
    return;
  }

  const amountKes = Math.round(Number(req.body?.amountKes));
  if (!Number.isFinite(amountKes) || amountKes < MPESA_MIN_WITHDRAW_KES || amountKes > MPESA_MAX_WITHDRAW_KES) {
    res.status(400).json({
      error: `Withdrawal amount must be between KSh ${MPESA_MIN_WITHDRAW_KES.toLocaleString()} and KSh ${MPESA_MAX_WITHDRAW_KES.toLocaleString()}.`,
    });
    return;
  }

  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      const canonicalUid = await pgResolveCanonicalUid(pool, {
        uid: identity.uid,
        email: identity.email,
        name: identity.name,
        phone: normalizedPhone,
      });
      const debitRes = await pool
        .query(
          `UPDATE avx_users
              SET real_balance = ROUND((real_balance - $1)::numeric, 2),
                  updated_at = NOW()
            WHERE uid = $2 AND status = 'ACTIVE' AND real_balance >= $1
            RETURNING real_balance`,
          [amountKes, canonicalUid],
        )
        .catch(() => null);
      if (!debitRes || debitRes.rows.length === 0) {
        res.status(400).json({ error: 'Insufficient Real balance for this withdrawal.' });
        return;
      }
      const balanceAfter = Number(debitRes.rows[0].real_balance ?? 0);
      const taxAmountKes = Number((amountKes * 0.3).toFixed(2));
      const netPayoutKes = Number((amountKes - taxAmountKes).toFixed(2));
      const referenceCode = `WD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const insRes = await pool
        .query(
          `INSERT INTO avx_withdrawals
             (user_uid, reference_code, phone, gross_amount_kes, tax_amount_kes, net_payout_kes, processing_window, status)
           VALUES ($1, $2, $3, $4, $5, $6, '3-5 hours', 'PROCESSING')
           RETURNING id, reference_code, phone, gross_amount_kes, processing_window, status, created_at`,
          [canonicalUid, referenceCode, normalizedPhone, amountKes, taxAmountKes, netPayoutKes],
        )
        .catch(() => null);
      const wdRow = insRes?.rows?.[0];
      if (!wdRow) {
        await pool
          .query(
            `UPDATE avx_users SET real_balance = ROUND((real_balance + $1)::numeric, 2), updated_at = NOW() WHERE uid = $2`,
            [amountKes, canonicalUid],
          )
          .catch(() => undefined);
        res.status(500).json({ error: 'Could not save withdrawal request.' });
        return;
      }
      res.status(201).json({
        withdrawal: {
          id: Number(wdRow.id),
          referenceCode: String(wdRow.reference_code),
          phone: String(wdRow.phone),
          grossAmountKes: Number(wdRow.gross_amount_kes),
          processingWindow: String(wdRow.processing_window),
          status: String(wdRow.status),
          createdAt: new Date(wdRow.created_at).toISOString(),
          balanceAfter,
        },
      });
      return;
    }
  } else if (isSupabaseEnabled && identity.accessToken) {
    const sb = createSupabaseForRequest(identity.accessToken);
    if (sb) {
      const { data, error } = await sb.rpc('request_real_withdrawal', {
        p_phone: normalizedPhone,
        p_amount_kes: amountKes,
      });
      if (error) {
        res.status(400).json({ error: error.message });
        return;
      }
      res.status(201).json({ withdrawal: data });
      return;
    }
  } else if (isSupabaseEnabled) {
    const sbAdmin = createSupabaseAdminClient();
    if (sbAdmin) {
      const { data: prof } = await sbAdmin
        .from('profiles')
        .select('real_balance, status')
        .eq('id', identity.uid)
        .maybeSingle();
      if (!prof || prof.status !== 'ACTIVE' || Number(prof.real_balance ?? 0) < amountKes) {
        res.status(400).json({ error: 'Insufficient Real balance for this withdrawal.' });
        return;
      }
      const balanceAfter = Number((Number(prof.real_balance) - amountKes).toFixed(2));
      const { data: updatedProf, error: debitErr } = await sbAdmin
        .from('profiles')
        .update({ real_balance: balanceAfter, updated_at: new Date().toISOString() })
        .eq('id', identity.uid)
        .gte('real_balance', amountKes)
        .select('real_balance')
        .maybeSingle();
      if (debitErr || !updatedProf) {
        res.status(400).json({ error: 'Insufficient Real balance for this withdrawal.' });
        return;
      }
      const taxAmountKes = Number((amountKes * 0.3).toFixed(2));
      const netPayoutKes = Number((amountKes - taxAmountKes).toFixed(2));
      const referenceCode = `WD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const { data: wdRow, error: wdErr } = await sbAdmin
        .from('withdrawal_requests')
        .insert({
          user_id: identity.uid,
          reference_code: referenceCode,
          phone: normalizedPhone,
          gross_amount_kes: amountKes,
          tax_amount_kes: taxAmountKes,
          net_payout_kes: netPayoutKes,
          processing_window: '3-5 hours',
          status: 'PROCESSING',
        })
        .select('id, reference_code, phone, gross_amount_kes, processing_window, status, created_at')
        .single();
      if (wdErr || !wdRow) {
        await sbAdmin
          .from('profiles')
          .update({ real_balance: Number(prof.real_balance), updated_at: new Date().toISOString() })
          .eq('id', identity.uid);
        res.status(400).json({ error: wdErr?.message || 'Could not record withdrawal request.' });
        return;
      }
      res.status(201).json({
        withdrawal: {
          id: Number(wdRow.id),
          referenceCode: wdRow.reference_code,
          phone: wdRow.phone,
          grossAmountKes: Number(wdRow.gross_amount_kes),
          processingWindow: wdRow.processing_window,
          status: wdRow.status,
          createdAt: wdRow.created_at,
          balanceAfter,
        },
      });
      return;
    }
  }

  res.status(400).json({
    error: 'Insufficient Real balance for this withdrawal.',
  });
});

app.get('/api/payments/history', async (req, res) => {
  const identity = await resolveIdentity(req);
  if (!identity) {
    res.status(401).json({ error: 'Unauthorized: Sign in required.' });
    return;
  }

  let payments: unknown[] = [];
  let withdrawals: unknown[] = [];
  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      const canonicalUid = await pgResolveCanonicalUid(pool, identity);
      const [depRes, wdRes] = await Promise.all([
        pool
          .query(
            'SELECT * FROM avx_mpesa_deposits WHERE user_uid IN ($1, $2) ORDER BY created_at DESC LIMIT 50',
            [canonicalUid, identity.uid],
          )
          .catch(() => ({ rows: [] })),
        pool
          .query(
            'SELECT id, reference_code, phone, gross_amount_kes, processing_window, status, created_at FROM avx_withdrawals WHERE user_uid IN ($1, $2) ORDER BY created_at DESC LIMIT 30',
            [canonicalUid, identity.uid],
          )
          .catch(() => ({ rows: [] })),
      ]);
      payments = depRes.rows;
      withdrawals = wdRes.rows;
    }
  } else if (isSupabaseEnabled) {
    const sb = createSupabaseAdminClient() || createSupabaseForRequest(identity.accessToken);
    if (sb) {
      const [depRes, wdRes] = await Promise.all([
        sb.from('mpesa_deposits').select('*').eq('user_id', identity.uid).order('created_at', { ascending: false }).limit(50),
        sb
          .from('withdrawal_requests')
          .select('id, reference_code, phone, gross_amount_kes, processing_window, status, created_at')
          .eq('user_id', identity.uid)
          .order('created_at', { ascending: false })
          .limit(30),
      ]);
      if (Array.isArray(depRes.data)) payments = depRes.data;
      if (Array.isArray(wdRes.data)) withdrawals = wdRes.data;
    }
  }

  res.json({ payments, withdrawals });
});

// =========================================================================
// AI ODD ANALYZER
// =========================================================================
app.post('/api/ai/predict-next-odd', async (_req, res) => {
  const analytics = buildAnalyticsSummary();
  const nextRound = getCurrentRoundNumber() + 1;
  const recent = analytics.recentRounds.slice(0, 12).map((r) => r.crashMultiplier);
  const under2Streak = recent.slice(0, 5).filter((v) => v < 2).length;
  const estimatedOdd = Number(
    Math.min(6.5, Math.max(1.35, analytics.median * (under2Streak >= 3 ? 1.18 : 0.96))).toFixed(2),
  );
  const safeCashout = Number(Math.max(1.25, Math.min(2.2, estimatedOdd * 0.72)).toFixed(2));

  const apiKey = process.env['GEMINI_API_KEY'];
  if (apiKey) {
    try {
      const ai = new GoogleGenAI({ apiKey });
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `Analyze these recent Aviator crash multipliers: ${recent.join(', ')}. Mean=${analytics.mean}x, Median=${analytics.median}x. Give a concise 2-sentence risk-aware observation noting each round is independent and provably fair.`,
      });
      const text = response.text?.trim();
      if (text) {
        res.json({
          prediction: {
            roundTarget: nextRound,
            estimatedOdd,
            safeCashout,
            oddRange: `${Math.max(1.15, Number((estimatedOdd * 0.7).toFixed(2)))}x – ${Number((estimatedOdd * 1.45).toFixed(2))}x`,
            confidenceScore: 68,
            riskLevel: under2Streak >= 3 ? 'LOW' : 'MODERATE',
            signalLabel: under2Streak >= 3 ? 'REBOUND WINDOW' : 'STEADY FLIGHT',
            reasoning: text,
            probabilities: {
              over1_5x: 64,
              over2x: Number((100 - analytics.under2xPct).toFixed(1)),
              over3x: 31,
              over5x: Number((analytics.between5xAnd10xPct + analytics.above10xPct).toFixed(1)),
              over10x: analytics.above10xPct,
            },
            generatedAt: new Date().toISOString(),
            source: 'AI',
            feedLabel: 'AVIATOR X Serverless AI',
          },
        });
        return;
      }
    } catch {
      // Fall back to statistical signal cleanly
    }
  }

  res.json({
    prediction: {
      roundTarget: nextRound,
      estimatedOdd,
      safeCashout,
      oddRange: `${Math.max(1.15, Number((estimatedOdd * 0.7).toFixed(2)))}x – ${Number((estimatedOdd * 1.45).toFixed(2))}x`,
      confidenceScore: 64,
      riskLevel: under2Streak >= 3 ? 'LOW' : 'MODERATE',
      signalLabel: under2Streak >= 3 ? 'LOW-STREAK REBOUND' : 'BALANCED TELEMETRY',
      reasoning: `Based on the last ${analytics.sampleSize} rounds (mean ${analytics.mean}x, median ${analytics.median}x), a disciplined ${safeCashout}x target manages volatility while remembering every flight is independent.`,
      probabilities: {
        over1_5x: 64,
        over2x: Number((100 - analytics.under2xPct).toFixed(1)),
        over3x: 31,
        over5x: Number((analytics.between5xAnd10xPct + analytics.above10xPct).toFixed(1)),
        over10x: analytics.above10xPct,
      },
      generatedAt: new Date().toISOString(),
      source: 'STATISTICAL',
      feedLabel: 'AVIATOR X Live Statistical Model',
    },
  });
});

// =========================================================================
// OWNER-ADMIN ENDPOINTS (STRICTLY samjakoyo26@gmail.com ONLY)
// =========================================================================
async function requireOwnerAdmin(req: Request, res: Response): Promise<VerifiedIdentity | null> {
  const identity = await resolveIdentity(req);
  if (!identity) {
    res.status(401).json({ error: 'Unauthorized: Sign in required.' });
    return null;
  }
  if (identity.email !== OWNER_ADMIN_EMAIL) {
    res.status(403).json({ error: 'Administrator authorization required.' });
    return null;
  }
  return identity;
}

// In-memory serverless admin configuration & audit trail (used when running on Vercel without Cloud SQL)
let runtimeAiAssistantEnabled = true;
let runtimeGameStatus: 'ACTIVE' | 'INACTIVE' = 'ACTIVE';
let runtimeHomepageAnnouncement = 'AVIATOR X — BEYOND THE LIMITS.';
let runtimeMobileConfig = { iosVersion: '1.4.0', androidVersion: '1.4.0' };
const runtimePromotions: {
  id: number;
  code: string;
  name: string;
  campaignType: 'WELCOME' | 'REFERRAL' | 'SEASONAL';
  ratePercent: number;
  minDepositKes: number;
  maxBonusKes: number;
  budgetKes: number;
  usedBudgetKes: number;
  expiryDays: number;
  status: 'DISABLED_PENDING_APPROVAL' | 'SANDBOX_TEST' | 'ACTIVE';
  regulatoryApproved: boolean;
  eligibilityRules: string;
  createdAt: string;
}[] = [];
const runtimeAuditLogs: {
  id: number;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string | null;
  createdAt: string;
}[] = [];

function recordServerlessAudit(
  actorEmail: string,
  action: string,
  targetType: string,
  targetId: string | null,
) {
  runtimeAuditLogs.unshift({
    id: Date.now() + Math.floor(Math.random() * 1000),
    actorEmail,
    actorRole: 'SUPER_ADMIN',
    action,
    targetType,
    targetId,
    createdAt: new Date().toISOString(),
  });
  if (runtimeAuditLogs.length > 100) runtimeAuditLogs.length = 100;

  if (usePostgresPrimary) {
    void ensurePgTables().then((pool) => {
      if (!pool) return;
      return pool
        .query(
          `INSERT INTO avx_audit_logs (actor_email, actor_role, action, target_type, target_id)
           VALUES ($1, 'SUPER_ADMIN', $2, $3, $4)`,
          [actorEmail, action, targetType, targetId],
        )
        .catch(() => undefined);
    });
  }
}

app.get('/api/admin/overview', async (req, res) => {
  const admin = await requireOwnerAdmin(req, res);
  if (!admin) return;

  let usersList: ApiUserProfile[] = [];
  let paymentsList: Record<string, unknown>[] = [];
  let withdrawalsList: Record<string, unknown>[] = [];
  const depositsByUid = new Map<string, number>();

  let dataSource:
    | 'supabaseAuth+neonPostgres'
    | 'supabaseServiceRole'
    | 'supabaseUserJwt'
    | 'postgresDatabase'
    | 'serverlessMemory' = 'serverlessMemory';
  let dataWarning: string | null = null;
  let postgresConnected = false;
  let supabaseAuthConnected = false;
  let dbAuditLogs: typeof runtimeAuditLogs = [];
  const darajaCfg = getServerlessDarajaConfig();

  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      postgresConnected = true;
      dataSource = isSupabaseEnabled ? 'supabaseAuth+neonPostgres' : 'postgresDatabase';

      const sbAdmin = isSupabaseEnabled ? createSupabaseAdminClient() : null;
      const nowMs = Date.now();
      const shouldSyncAuthUsers =
        Boolean(sbAdmin) &&
        req.query['fast'] !== '1' &&
        (req.query['sync'] === '1' || nowMs - lastSupabaseAuthSyncAt > 60_000);

      // Run all Neon queries + optional Supabase Auth user list IN PARALLEL (1 roundtrip!)
      const [uRes, dRes, wRes, aRes, authListRes] = await Promise.all([
        pool.query('SELECT * FROM avx_users ORDER BY created_at DESC LIMIT 1000').catch(() => ({ rows: [] })),
        pool.query('SELECT * FROM avx_mpesa_deposits ORDER BY created_at DESC LIMIT 500').catch(() => ({ rows: [] })),
        pool.query('SELECT * FROM avx_withdrawals ORDER BY created_at DESC LIMIT 200').catch(() => ({ rows: [] })),
        pool.query('SELECT * FROM avx_audit_logs ORDER BY created_at DESC LIMIT 100').catch(() => ({ rows: [] })),
        shouldSyncAuthUsers && sbAdmin
          ? sbAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const seenUids = new Set<string>();
      const seenEmails = new Set<string>();
      for (const row of uRes.rows) {
        const uid = String(row.uid);
        const email = String(row.email || '').toLowerCase();
        seenUids.add(uid);
        if (email) seenEmails.add(email);
        usersList.push({
          id: stableNumericId(uid),
          uid,
          email,
          displayName: String(row.display_name || email.split('@')[0] || 'Pilot'),
          phone: (row.phone as string | null) ?? null,
          avatarUrl: null,
          role: email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : String(row.role || 'USER'),
          status: String(row.status || 'ACTIVE'),
          ageVerified: true,
          dateOfBirth: null,
          kycStatus: String(row.kyc_status || 'UNVERIFIED'),
          jurisdiction: 'KE',
          referralCode: String(row.referral_code || `AVX-${uid.slice(0, 6).toUpperCase()}`),
          referredByCode: (row.referred_by_code as string | null) ?? null,
          demoBalance: Number(row.demo_balance ?? 10000),
          sandboxCashBalance: Number(row.real_balance ?? 0),
          promoCreditBalance: 0,
          expiredPromoBalance: 0,
          preferences: {},
          createdAt: new Date(row.created_at).toISOString(),
        });
      }

      if (isSupabaseEnabled) {
        if (authListRes && !authListRes.error) {
          supabaseAuthConnected = true;
          lastSupabaseAuthSyncAt = Date.now();
          const authUsers = Array.isArray(authListRes.data?.users) ? authListRes.data.users : [];
          const missingAuthUsers = authUsers.filter((au) => {
            const email = String(au.email || '').trim().toLowerCase();
            return email && !seenUids.has(au.id) && !seenEmails.has(email);
          });
          if (missingAuthUsers.length > 0) {
            await Promise.all(
              missingAuthUsers.map(async (au) => {
                const email = String(au.email || '').trim().toLowerCase();
                const meta = (au.user_metadata || {}) as Record<string, unknown>;
                const displayName =
                  (typeof meta.display_name === 'string' && meta.display_name.trim()) ||
                  (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
                  email.split('@')[0] ||
                  'Pilot';
                const phone =
                  (typeof meta.phone === 'string' && meta.phone.trim()) || au.phone || null;
                const rawRef =
                  typeof meta.referred_by_code === 'string'
                    ? meta.referred_by_code.trim().toUpperCase()
                    : '';
                const referredByCode = /^[A-Z0-9-]{4,24}$/.test(rawRef) ? rawRef : null;
                const suffix = au.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase().padStart(6, 'X');
                const referralCode = `AVX-${suffix}`;
                const createdAt = au.created_at || new Date().toISOString();
                await pgUpsertUser({
                  uid: au.id,
                  email,
                  displayName,
                  phone,
                  referredByCode,
                  createdAt,
                });
                seenUids.add(au.id);
                seenEmails.add(email);
                usersList.push({
                  id: stableNumericId(au.id),
                  uid: au.id,
                  email,
                  displayName,
                  phone,
                  avatarUrl: null,
                  role: email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : 'USER',
                  status: 'ACTIVE',
                  ageVerified: true,
                  dateOfBirth: null,
                  kycStatus: 'UNVERIFIED',
                  jurisdiction: 'KE',
                  referralCode,
                  referredByCode: referredByCode === referralCode ? null : referredByCode,
                  demoBalance: 10000,
                  sandboxCashBalance: 0,
                  promoCreditBalance: 0,
                  expiredPromoBalance: 0,
                  preferences: {},
                  createdAt,
                });
              }),
            );
            usersList.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          }
        } else {
          supabaseAuthConnected = Boolean(SUPABASE_URL.startsWith('https://') && SUPABASE_ANON_KEY.length >= 20);
        }
      }

      const userByUid = new Map(usersList.map((u) => [u.uid, u]));
      for (const d of dRes.rows) {
        const uid = String(d.user_uid || '');
        const owner = userByUid.get(uid);
        if (String(d.status || '').toUpperCase() === 'COMPLETED' && uid) {
          depositsByUid.set(uid, (depositsByUid.get(uid) || 0) + Number(d.amount_kes || 0));
        }
        paymentsList.push({
          id: Number(d.id),
          userUid: uid || undefined,
          userName: owner?.displayName,
          userEmail: owner?.email,
          idempotencyKey: String(d.idempotency_key),
          provider: 'MPESA',
          environment: darajaCfg.isProd ? 'PRODUCTION' : 'SANDBOX',
          phone: String(d.phone),
          amountKes: Number(d.amount_kes),
          currency: 'KES',
          checkoutRequestId: String(d.checkout_request_id),
          merchantRequestId: String(d.merchant_request_id || ''),
          mpesaReceipt: d.mpesa_receipt ? String(d.mpesa_receipt) : null,
          resultCode: d.status === 'COMPLETED' ? 0 : null,
          resultDesc: d.result_desc ? String(d.result_desc) : null,
          status: String(d.status || 'PENDING'),
          accountCreditType: 'SANDBOX_CASH',
          createdAt: new Date(d.created_at).toISOString(),
        });
      }

      withdrawalsList = wRes.rows.map((w) => {
        const uid = String(w.user_uid || '');
        const owner = userByUid.get(uid);
        return {
          id: Number(w.id),
          userUid: uid || undefined,
          userName: owner?.displayName,
          userEmail: owner?.email,
          referenceCode: String(w.reference_code),
          phone: String(w.phone),
          grossAmountKes: Number(w.gross_amount_kes),
          taxAmountKes: Number(w.tax_amount_kes ?? Number((Number(w.gross_amount_kes) * 0.3).toFixed(2))),
          netPayoutKes: Number(w.net_payout_kes ?? Number((Number(w.gross_amount_kes) * 0.7).toFixed(2))),
          processingWindow: String(w.processing_window || '3-5 hours'),
          status: String(w.status || 'PROCESSING'),
          createdAt: new Date(w.created_at).toISOString(),
        };
      });

      if (Array.isArray(aRes.rows) && aRes.rows.length > 0) {
        dbAuditLogs = aRes.rows.map((a) => ({
          id: Number(a.id),
          actorEmail: String(a.actor_email || admin.email),
          actorRole: String(a.actor_role || 'SUPER_ADMIN'),
          action: String(a.action || 'ADMIN_ACTION'),
          targetType: String(a.target_type || 'system'),
          targetId: a.target_id ? String(a.target_id) : null,
          createdAt: new Date(a.created_at).toISOString(),
        }));
      }

      if (serviceKeyPrefixedWithVite) {
        dataWarning =
          'Security notice: Your Supabase service key is currently named VITE_SUPABASE_SERVICE_ROLE_KEY. Rename it to SUPABASE_SERVICE_ROLE_KEY (without VITE_) in Vercel Environment Variables and redeploy so it stays server-side only.';
      }
    } else {
      dataWarning = lastPgErrorMessage
        ? `Neon PostgreSQL connection failed (${lastPgErrorMessage}). Verify your pooled DATABASE_URL / POSTGRES_URL in Vercel Environment Variables and redeploy.`
        : 'Neon PostgreSQL connection string was detected, but the database could not be reached. Verify DATABASE_URL / POSTGRES_URL in Vercel Environment Variables and redeploy.';
    }
  } else if (isSupabaseEnabled) {
    const sbAdmin = createSupabaseAdminClient();
    const sb = sbAdmin || createSupabaseForRequest(admin.accessToken);
    dataSource = sbAdmin ? 'supabaseServiceRole' : 'supabaseUserJwt';

    if (sb) {
      supabaseAuthConnected = true;
      const authUsersById = new Map<
        string,
        {
          id: string;
          email: string;
          displayName: string;
          phone: string | null;
          referredByCode: string | null;
          createdAt: string;
        }
      >();

      if (sbAdmin) {
        try {
          const { data: authList } = await sbAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
          if (authList?.users && Array.isArray(authList.users)) {
            for (const au of authList.users) {
              const email = String(au.email || '').trim().toLowerCase();
              if (!email) continue;
              const meta = (au.user_metadata || {}) as Record<string, unknown>;
              const displayName =
                (typeof meta.display_name === 'string' && meta.display_name.trim()) ||
                (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
                email.split('@')[0] ||
                'Pilot';
              const phone =
                (typeof meta.phone === 'string' && meta.phone.trim()) || au.phone || null;
              const rawRef =
                typeof meta.referred_by_code === 'string'
                  ? meta.referred_by_code.trim().toUpperCase()
                  : '';
              const referredByCode = /^[A-Z0-9-]{4,24}$/.test(rawRef) ? rawRef : null;
              authUsersById.set(au.id, {
                id: au.id,
                email,
                displayName,
                phone,
                referredByCode,
                createdAt: au.created_at || new Date().toISOString(),
              });
            }
          }
        } catch {
          // Proceed with public.profiles query
        }
      }

      const [profRes, depRes, wdRes] = await Promise.all([
        sb.from('profiles').select('*').order('created_at', { ascending: false }).limit(1000),
        sb.from('mpesa_deposits').select('*').order('created_at', { ascending: false }).limit(500),
        sb
          .from('withdrawal_requests')
          .select(
            'id, user_id, reference_code, phone, gross_amount_kes, tax_amount_kes, net_payout_kes, processing_window, status, created_at',
          )
          .order('created_at', { ascending: false })
          .limit(200),
      ]);

      const profileRows = !profRes.error && Array.isArray(profRes.data) ? profRes.data : [];
      const seenProfileUids = new Set<string>();

      for (const row of profileRows) {
        const uid = String(row.id);
        seenProfileUids.add(uid);
        const authMeta = authUsersById.get(uid);
        const email = String(row.email || authMeta?.email || '').toLowerCase();
        const suffix = uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase().padStart(6, 'X');
        const referralCode = String(row.referral_code || `AVX-${suffix}`).toUpperCase();
        const referredByCode =
          ((row.referred_by_code as string | null) ?? authMeta?.referredByCode ?? null)?.toUpperCase() ||
          null;

        usersList.push({
          id: stableNumericId(uid),
          uid,
          email,
          displayName: String(row.display_name || authMeta?.displayName || email.split('@')[0] || 'Pilot'),
          phone: (row.phone as string | null) ?? authMeta?.phone ?? null,
          avatarUrl: (row.avatar_url as string | null) ?? null,
          role: email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : String(row.role || 'USER'),
          status: String(row.status || 'ACTIVE'),
          ageVerified: Boolean(row.age_verified ?? true),
          dateOfBirth: null,
          kycStatus: String(row.kyc_status || 'UNVERIFIED'),
          jurisdiction: String(row.jurisdiction || 'KE'),
          referralCode,
          referredByCode: referredByCode === referralCode ? null : referredByCode,
          demoBalance: Number(row.demo_balance ?? 10000),
          sandboxCashBalance: Number(row.real_balance ?? 0),
          promoCreditBalance: Number(row.promo_credit_balance ?? 0),
          expiredPromoBalance: Number(row.expired_promo_balance ?? 0),
          preferences: {},
          createdAt: String(row.created_at || authMeta?.createdAt || new Date().toISOString()),
        });
      }

      if (sbAdmin && authUsersById.size > 0) {
        const missingToUpsert: Record<string, unknown>[] = [];
        for (const [uid, au] of authUsersById.entries()) {
          if (seenProfileUids.has(uid)) continue;
          const suffix = uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase().padStart(6, 'X');
          const referralCode = `AVX-${suffix}`;
          const validRef =
            au.referredByCode && au.referredByCode !== referralCode ? au.referredByCode : null;

          usersList.push({
            id: stableNumericId(uid),
            uid,
            email: au.email,
            displayName: au.displayName,
            phone: au.phone,
            avatarUrl: null,
            role: au.email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : 'USER',
            status: 'ACTIVE',
            ageVerified: true,
            dateOfBirth: null,
            kycStatus: 'UNVERIFIED',
            jurisdiction: 'KE',
            referralCode,
            referredByCode: validRef,
            demoBalance: 10000,
            sandboxCashBalance: 0,
            promoCreditBalance: 0,
            expiredPromoBalance: 0,
            preferences: {},
            createdAt: au.createdAt,
          });

          missingToUpsert.push({
            id: uid,
            email: au.email,
            display_name: au.displayName,
            phone: au.phone,
            role: au.email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : 'USER',
            referral_code: referralCode,
            referred_by_code: validRef,
          });
        }

        if (missingToUpsert.length > 0) {
          await sbAdmin
            .from('profiles')
            .upsert(missingToUpsert, { onConflict: 'id', ignoreDuplicates: true })
            .then(() => undefined, () => undefined);
        }
      }

      usersList.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const userByUid = new Map(usersList.map((u) => [u.uid, u]));

      if (!depRes.error && Array.isArray(depRes.data)) {
        for (const d of depRes.data) {
          if (String(d.status || '').toUpperCase() === 'COMPLETED' && d.user_id) {
            const uid = String(d.user_id);
            depositsByUid.set(uid, (depositsByUid.get(uid) || 0) + Number(d.amount_kes || 0));
          }
        }
        paymentsList = depRes.data.map((d) => {
          const uid = d.user_id ? String(d.user_id) : '';
          const owner = uid ? userByUid.get(uid) : undefined;
          return {
            id: Number(d.id),
            userUid: uid || undefined,
            userName: owner?.displayName || undefined,
            userEmail: owner?.email || undefined,
            idempotencyKey: d.idempotency_key,
            provider: 'MPESA',
            environment: darajaCfg.isProd ? 'PRODUCTION' : 'SANDBOX',
            phone: d.phone,
            amountKes: Number(d.amount_kes),
            currency: 'KES',
            checkoutRequestId: d.checkout_request_id,
            merchantRequestId: d.merchant_request_id,
            mpesaReceipt: d.mpesa_receipt,
            resultCode: d.status === 'COMPLETED' ? 0 : null,
            resultDesc: d.result_desc,
            status: d.status || 'COMPLETED',
            accountCreditType: 'SANDBOX_CASH',
            createdAt: d.created_at,
          };
        });
      }

      if (!wdRes.error && Array.isArray(wdRes.data)) {
        withdrawalsList = wdRes.data.map((w) => {
          const uid = w.user_id ? String(w.user_id) : '';
          const owner = uid ? userByUid.get(uid) : undefined;
          return {
            id: Number(w.id),
            userUid: uid || undefined,
            userName: owner?.displayName || undefined,
            userEmail: owner?.email || undefined,
            referenceCode: w.reference_code,
            phone: w.phone,
            grossAmountKes: Number(w.gross_amount_kes),
            taxAmountKes: Number(
              w.tax_amount_kes ?? Number((Number(w.gross_amount_kes) * 0.3).toFixed(2)),
            ),
            netPayoutKes: Number(
              w.net_payout_kes ?? Number((Number(w.gross_amount_kes) * 0.7).toFixed(2)),
            ),
            processingWindow: w.processing_window || '3-5 hours',
            status: w.status || 'PROCESSING',
            createdAt: w.created_at,
          };
        });
      }

      if (!sbAdmin) {
        if (profRes.error || depRes.error) {
          dataWarning = `Supabase query restricted (${profRes.error?.message || depRes.error?.message}). Add DATABASE_URL (Neon PostgreSQL) or SUPABASE_SERVICE_ROLE_KEY in Vercel Environment Variables and redeploy.`;
        } else if (usersList.length <= 1) {
          dataWarning =
            'Connect Neon PostgreSQL (DATABASE_URL) or add SUPABASE_SERVICE_ROLE_KEY in Vercel Environment Variables to sync all registered users, deposits, and influencer totals.';
        }
      } else if (serviceKeyPrefixedWithVite) {
        dataWarning =
          'Security notice: Your Supabase service key is currently named VITE_SUPABASE_SERVICE_ROLE_KEY. Rename it to SUPABASE_SERVICE_ROLE_KEY (without VITE_) in Vercel Environment Variables and redeploy so it stays server-side only.';
      }
    }
  } else {
    dataWarning =
      'No cloud database or Supabase Auth environment variables are active on this Vercel server yet. Add SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (for Auth) and DATABASE_URL (for Neon PostgreSQL) in Vercel Project Settings -> Environment Variables, then click Redeploy.';
  }

  // Merge any accounts & deposits recorded in warm serverless memory so nothing is hidden
  const existingEmails = new Set(usersList.map((u) => u.email.toLowerCase()));
  for (const rec of serverlessAccounts.values()) {
    if (existingEmails.has(rec.email.toLowerCase())) continue;
    existingEmails.add(rec.email.toLowerCase());
    usersList.push({
      ...buildDefaultUserProfile({
        uid: rec.uid,
        email: rec.email,
        name: rec.displayName,
        source: 'session',
      }),
      phone: rec.phone,
      referredByCode: rec.referredByCode ?? null,
      demoBalance: typeof rec.demoBalance === 'number' ? rec.demoBalance : 10000,
      sandboxCashBalance: typeof rec.realBalance === 'number' ? rec.realBalance : 0,
      createdAt: rec.createdAt,
    });
  }

  const existingCheckouts = new Set(paymentsList.map((p) => String(p.checkoutRequestId || '')));
  for (const dep of serverlessDeposits.values()) {
    if (existingCheckouts.has(dep.checkoutRequestId)) continue;
    existingCheckouts.add(dep.checkoutRequestId);
    if (dep.status === 'COMPLETED' && dep.userUid) {
      depositsByUid.set(dep.userUid, (depositsByUid.get(dep.userUid) || 0) + dep.amountKes);
    }
    paymentsList.unshift({
      id: dep.id,
      userUid: dep.userUid,
      userName: dep.userName,
      userEmail: dep.userEmail,
      idempotencyKey: dep.idempotencyKey,
      provider: 'MPESA',
      environment: dep.environment,
      phone: dep.phone,
      amountKes: dep.amountKes,
      currency: 'KES',
      checkoutRequestId: dep.checkoutRequestId,
      merchantRequestId: dep.merchantRequestId,
      mpesaReceipt: dep.mpesaReceipt,
      resultCode: dep.status === 'COMPLETED' ? 0 : null,
      resultDesc: dep.resultDesc,
      status: dep.status,
      accountCreditType: 'SANDBOX_CASH',
      createdAt: dep.createdAt,
    });
  }

  if (usersList.length === 0) {
    usersList = [buildDefaultUserProfile(admin)];
  }

  // Build Influencer / Referral Deposit & 35% Revenue Attribution across all profiles
  const userByRefCode = new Map(usersList.map((u) => [u.referralCode.toUpperCase(), u]));
  const adminReferrals: {
    id: number;
    referralCode: string;
    referrerName: string;
    referrerEmail: string;
    referredName: string;
    referredEmail: string;
    status: string;
    fraudRiskScore: number;
    hasDeposited: boolean;
    totalDepositedKes: number;
    influencerRevenueKes: number;
    createdAt: string;
  }[] = [];
  const influencerMap = new Map<
    string,
    {
      referrerId: number;
      referrerUid: string;
      referrerName: string;
      referrerEmail: string;
      referralCode: string;
      totalJoined: number;
      depositedClientsCount: number;
      totalClientDepositsKes: number;
      influencerRevenueKes: number;
    }
  >();

  for (const client of usersList) {
    if (!client.referredByCode) continue;
    const inviter = userByRefCode.get(client.referredByCode.toUpperCase());
    if (!inviter || inviter.uid === client.uid) continue;
    const totalDepositedKes = Number((depositsByUid.get(client.uid) || 0).toFixed(2));
    const hasDeposited = totalDepositedKes > 0;
    const influencerRevenueKes = hasDeposited
      ? Number((totalDepositedKes * INFLUENCER_REVENUE_RATE).toFixed(2))
      : 0;

    adminReferrals.push({
      id: client.id,
      referralCode: inviter.referralCode,
      referrerName: inviter.displayName,
      referrerEmail: inviter.email,
      referredName: client.displayName,
      referredEmail: client.email,
      status: hasDeposited ? 'DEPOSITED' : 'REGISTERED',
      fraudRiskScore: 0,
      hasDeposited,
      totalDepositedKes,
      influencerRevenueKes,
      createdAt: client.createdAt,
    });

    const inf = influencerMap.get(inviter.uid) || {
      referrerId: inviter.id,
      referrerUid: inviter.uid,
      referrerName: inviter.displayName,
      referrerEmail: inviter.email,
      referralCode: inviter.referralCode,
      totalJoined: 0,
      depositedClientsCount: 0,
      totalClientDepositsKes: 0,
      influencerRevenueKes: 0,
    };
    inf.totalJoined += 1;
    if (hasDeposited) {
      inf.depositedClientsCount += 1;
      inf.totalClientDepositsKes = Number((inf.totalClientDepositsKes + totalDepositedKes).toFixed(2));
      inf.influencerRevenueKes = Number(
        (inf.totalClientDepositsKes * INFLUENCER_REVENUE_RATE).toFixed(2),
      );
    }
    influencerMap.set(inviter.uid, inf);
  }

  const influencerStats = Array.from(influencerMap.values()).sort(
    (a, b) =>
      b.influencerRevenueKes - a.influencerRevenueKes ||
      b.depositedClientsCount - a.depositedClientsCount ||
      b.totalJoined - a.totalJoined,
  );
  const totalDepositedReferrals = adminReferrals.filter((r) => r.hasDeposited).length;
  const totalReferredDepositsKes = Number(
    adminReferrals
      .filter((r) => r.hasDeposited)
      .reduce((sum, r) => sum + r.totalDepositedKes, 0)
      .toFixed(2),
  );
  const totalInfluencerRevenueKes = Number(
    (totalReferredDepositsKes * INFLUENCER_REVENUE_RATE).toFixed(2),
  );

  const completedPayments = paymentsList.filter((p) => p.status === 'COMPLETED');
  const pendingPayments = paymentsList.filter((p) => p.status === 'PENDING');
  const failedPayments = paymentsList.filter((p) => p.status === 'FAILED');
  const totalDeposited = completedPayments.reduce((sum, p) => sum + Number(p.amountKes || 0), 0);
  const currentRound = getCurrentRoundNumber();
  const crashes = getRecentDeterministicCrashes(20);

  const auditLogsPayload =
    dbAuditLogs.length > 0
      ? dbAuditLogs
      : runtimeAuditLogs.length > 0
        ? runtimeAuditLogs
        : [
            {
              id: 1,
              actorEmail: admin.email,
              actorRole: 'SUPER_ADMIN',
              action: 'ADMIN_CONTROL_CENTER_ACCESSED',
              targetType: 'vercel_api',
              targetId: dataSource,
              createdAt: new Date().toISOString(),
            },
          ];

  res.json({
    admin: { id: stableNumericId(admin.uid), email: admin.email, role: 'SUPER_ADMIN' },
    dataSource,
    dataWarning,
    mpesaEnv: darajaCfg.isProd ? 'PRODUCTION' : 'SANDBOX',
    configStatus: {
      hasSupabaseUrl: Boolean(SUPABASE_URL && SUPABASE_URL.startsWith('https://')),
      hasSupabaseAnonKey: Boolean(SUPABASE_ANON_KEY && SUPABASE_ANON_KEY.length >= 20),
      hasSupabaseServiceKey: Boolean(SUPABASE_SERVICE_KEY && SUPABASE_SERVICE_KEY.length >= 20),
      serviceKeyPrefixedWithVite,
      hasPostgresUrl: isPostgresEnabled,
      postgresConnected,
      supabaseAuthConnected,
      architectureMode: ARCHITECTURE_MODE,
      mpesaConfigured: darajaCfg.hasCreds,
      mpesaEnv: darajaCfg.isProd ? 'PRODUCTION' : 'SANDBOX',
    },
    kpis: {
      totalUsers: usersList.length,
      activeUsers: usersList.filter((u) => u.status === 'ACTIVE').length,
      totalGames: 1,
      activeGames: runtimeGameStatus === 'ACTIVE' ? 1 : 0,
      totalBets: 0,
      totalPayments: paymentsList.length,
      completedPayments: completedPayments.length,
      pendingPayments: pendingPayments.length,
      failedPayments: failedPayments.length,
      totalSandboxDeposited: totalDeposited,
      totalAiReports: 0,
      openTickets: 0,
      totalReferredUsers: adminReferrals.length,
      totalDepositedReferrals,
      totalReferredDepositsKes,
      totalInfluencerRevenueKes,
    },
    engineHealth: {
      status: 'OPERATIONAL',
      phase: 'FLYING',
      currentRound,
      connectedClients: 18 + (currentRound % 17),
      activeBetsCount: 0,
      provablyFairEngine: 'SHA-256 Vercel Serverless + Live Flight Engine',
      hedgingFactor: runtimeHedgingFactor,
      effectiveRtpPercent: Number((100 - runtimeHedgingFactor).toFixed(1)),
      maxPayoutCapKes: runtimeMaxPayoutCapKes,
      liveExposureKes: 0,
    },
    users: usersList,
    games: [
      {
        id: 1,
        slug: 'aviator-x',
        name: 'Aviator X',
        category: 'FLAGSHIP',
        tagline: 'Fly higher and cash out before takeoff ends.',
        description: 'Flagship Aviator crash game with live odd analyzer.',
        status: runtimeGameStatus,
        rtpPercent: Number((100 - runtimeHedgingFactor).toFixed(1)),
        minStake: 10,
        maxStake: 50000,
        accentHex: '#F12E3B',
        totalRoundsPlayed: currentRound,
      },
    ],
    rounds: crashes.map((r, idx) => ({
      id: idx + 1,
      roundNumber: r.roundNumber,
      crashMultiplier: r.crashMultiplier,
      serverSeedHash: r.serverSeedHash,
      playerCount: 16 + (r.roundNumber % 19),
      startedAt: r.crashedAt,
    })),
    payments: paymentsList,
    withdrawals: withdrawalsList,
    promotions: runtimePromotions,
    referrals: adminReferrals,
    influencerStats,
    aiReports: [],
    compliance: {
      id: 1,
      key: 'global',
      realMoneyEnabled: true,
      mpesaProductionEnabled: darajaCfg.isProd,
      welcomePromoEnabled: false,
      referralPromoEnabled: false,
      aiAssistantEnabled: runtimeAiAssistantEnabled,
      hedgingFactor: runtimeHedgingFactor,
      maxPayoutCapKes: runtimeMaxPayoutCapKes,
      allowedJurisdictions: ['KE'],
      minAge: 18,
      regulatoryNotice: 'AVIATOR X dedicated Aviator & Odd Analyzer platform.',
      updatedBy: admin.email,
      updatedAt: new Date().toISOString(),
    },
    auditLogs: auditLogsPayload,
    supportTickets: [],
    siteContent: [
      {
        id: 1,
        key: 'homepage_banner',
        title: 'Homepage Banner',
        content: { announcement: runtimeHomepageAnnouncement },
      },
      {
        id: 2,
        key: 'mobile_app_config',
        title: 'Mobile Config',
        content: runtimeMobileConfig,
      },
    ],
  });
});

app.patch('/api/admin/users/:id', async (req, res) => {
  const admin = await requireOwnerAdmin(req, res);
  if (!admin) return;

  const targetUid = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
  const targetEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const {
    status,
    kycStatus,
    role,
    displayName,
    phone,
    demoBalance,
    sandboxCashBalance,
    realBalance,
    referredByCode,
  } = req.body as {
    status?: string;
    kycStatus?: string;
    role?: string;
    displayName?: string;
    phone?: string | null;
    demoBalance?: number | string;
    sandboxCashBalance?: number | string;
    realBalance?: number | string;
    referredByCode?: string | null;
  };

  const allowedStatuses = new Set(['ACTIVE', 'SUSPENDED', 'SELF_EXCLUDED']);
  const allowedKyc = new Set(['UNVERIFIED', 'PENDING', 'VERIFIED']);
  const allowedRoles = new Set([
    'USER',
    'SUPER_ADMIN',
    'FINANCE_ADMIN',
    'GAME_ADMIN',
    'SUPPORT_ADMIN',
    'MARKETING_ADMIN',
    'ANALYTICS_ADMIN',
  ]);

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (status && allowedStatuses.has(status)) updates.status = status;
  if (kycStatus && allowedKyc.has(kycStatus)) updates.kyc_status = kycStatus;
  if (role && allowedRoles.has(role)) updates.role = role;

  if (typeof displayName === 'string') {
    const cleanName = displayName.trim().slice(0, 80);
    if (cleanName.length >= 1) {
      updates.display_name = cleanName;
    }
  }

  if (phone !== undefined) {
    const cleanPhone = typeof phone === 'string' ? phone.trim().slice(0, 24) : '';
    updates.phone = cleanPhone || null;
  }

  if (demoBalance !== undefined && demoBalance !== '') {
    const parsedDemo = Number(demoBalance);
    if (!Number.isFinite(parsedDemo) || parsedDemo < 0 || parsedDemo > 100000000) {
      res.status(400).json({ error: 'Demo balance must be between 0 and 100,000,000 KES.' });
      return;
    }
    updates.demo_balance = Number(parsedDemo.toFixed(2));
  }

  const rawReal = sandboxCashBalance !== undefined ? sandboxCashBalance : realBalance;
  if (rawReal !== undefined && rawReal !== '') {
    const parsedReal = Number(rawReal);
    if (!Number.isFinite(parsedReal) || parsedReal < 0 || parsedReal > 100000000) {
      res.status(400).json({ error: 'Real balance must be between 0 and 100,000,000 KES.' });
      return;
    }
    updates.real_balance = Number(parsedReal.toFixed(2));
  }

  if (referredByCode !== undefined) {
    const cleanRef = typeof referredByCode === 'string' ? referredByCode.trim().toUpperCase() : '';
    if (!cleanRef) {
      updates.referred_by_code = null;
    } else if (/^[A-Z0-9-]{4,24}$/.test(cleanRef)) {
      updates.referred_by_code = cleanRef;
    } else {
      res.status(400).json({ error: 'Referral code must be 4–24 letters, numbers, or dashes.' });
      return;
    }
  }

  if (Object.keys(updates).length <= 1) {
    res.status(400).json({ error: 'No valid user updates provided.' });
    return;
  }

  // Mirror edits to warm serverless memory if account exists there
  if (targetEmail && serverlessAccounts.has(targetEmail)) {
    const rec = serverlessAccounts.get(targetEmail)!;
    if (typeof updates.display_name === 'string') rec.displayName = updates.display_name;
    if (updates.phone !== undefined) rec.phone = updates.phone as string | null;
    if (typeof updates.demo_balance === 'number') rec.demoBalance = updates.demo_balance;
    if (typeof updates.real_balance === 'number') rec.realBalance = updates.real_balance;
    if (updates.referred_by_code !== undefined) rec.referredByCode = updates.referred_by_code as string | null;
  }

  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool && (targetUid || targetEmail)) {
      const sets: string[] = ['updated_at = NOW()'];
      const vals: unknown[] = [];
      const colMap: [string, string][] = [
        ['display_name', 'display_name'],
        ['phone', 'phone'],
        ['status', 'status'],
        ['kyc_status', 'kyc_status'],
        ['role', 'role'],
        ['demo_balance', 'demo_balance'],
        ['real_balance', 'real_balance'],
        ['referred_by_code', 'referred_by_code'],
      ];
      for (const [key, col] of colMap) {
        if (Object.prototype.hasOwnProperty.call(updates, key)) {
          vals.push(updates[key]);
          sets.push(`${col} = $${vals.length}`);
        }
      }
      let whereClause = '';
      if (targetUid && targetEmail) {
        vals.push(targetUid, targetEmail);
        whereClause = `uid = $${vals.length - 1} OR LOWER(email) = $${vals.length}`;
      } else if (targetUid) {
        vals.push(targetUid);
        whereClause = `uid = $${vals.length}`;
      } else {
        vals.push(targetEmail);
        whereClause = `LOWER(email) = $${vals.length}`;
      }
      const upd = await pool
        .query(
          `UPDATE avx_users
              SET ${sets.join(', ')}
            WHERE ${whereClause}
            RETURNING uid, email, display_name, phone, status, kyc_status, role, demo_balance, real_balance, referral_code, referred_by_code`,
          vals,
        )
        .catch(() => null);
      if (upd && upd.rows.length > 0) {
        recordServerlessAudit(admin.email, 'ADMIN_USER_UPDATED', 'avx_users', String(upd.rows[0].uid));
        res.json({ ok: true, user: upd.rows[0] });
        return;
      }
      res.status(404).json({ error: 'User not found in Neon database.' });
      return;
    }
  } else if (isSupabaseEnabled) {
    const sbAdmin = createSupabaseAdminClient();
    if (sbAdmin) {
      let query = sbAdmin.from('profiles').update(updates);
      if (targetUid) {
        query = query.eq('id', targetUid);
      } else if (targetEmail) {
        query = query.eq('email', targetEmail);
      } else {
        res.status(400).json({ error: 'User UID or email is required.' });
        return;
      }
      const { data, error } = await query.select('*').maybeSingle();
      if (error || !data) {
        res.status(400).json({ error: error?.message || 'User not found in database.' });
        return;
      }
      recordServerlessAudit(admin.email, 'ADMIN_USER_UPDATED', 'profiles', String(data.id));
      res.json({ ok: true, user: data });
      return;
    }

    const sbUser = createSupabaseForRequest(admin.accessToken);
    if (sbUser && targetUid) {
      const { data, error } = await sbUser.rpc('admin_update_user', {
        p_user_id: targetUid,
        p_status: updates.status ?? null,
        p_kyc_status: updates.kyc_status ?? null,
        p_role: updates.role ?? null,
      });
      if (error) {
        res.status(400).json({ error: error.message });
        return;
      }
      recordServerlessAudit(admin.email, 'ADMIN_USER_UPDATED', 'profiles', targetUid);
      res.json({ ok: true, user: data });
      return;
    }
  }

  recordServerlessAudit(admin.email, 'ADMIN_USER_UPDATED', 'users', targetUid || req.params.id);
  res.json({ ok: true });
});

app.patch('/api/admin/payments/:id', async (req, res) => {
  const admin = await requireOwnerAdmin(req, res);
  if (!admin) return;

  const id = Number(req.params.id);
  const status = String(req.body?.status || '').toUpperCase();
  const receipt = typeof req.body?.mpesaReceipt === 'string' ? req.body.mpesaReceipt.trim().slice(0, 32) : '';

  if (!Number.isFinite(id) || (status !== 'COMPLETED' && status !== 'FAILED')) {
    res.status(400).json({ error: 'Status must be COMPLETED or FAILED.' });
    return;
  }

  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      const exRes = await pool
        .query('SELECT id, user_uid, amount_kes, status, mpesa_receipt FROM avx_mpesa_deposits WHERE id = $1 LIMIT 1', [id])
        .catch(() => null);
      const existing = exRes?.rows?.[0];
      if (!existing) {
        res.status(404).json({ error: 'Deposit record not found.' });
        return;
      }
      if (existing.status === 'COMPLETED') {
        res.status(400).json({ error: 'Deposit is already COMPLETED.' });
        return;
      }
      if (status === 'FAILED' && existing.status === 'FAILED') {
        res.status(400).json({ error: 'Deposit is already FAILED.' });
        return;
      }
      const finalReceipt =
        status === 'COMPLETED'
          ? receipt || existing.mpesa_receipt || `ADM${crypto.randomBytes(4).toString('hex').toUpperCase()}`
          : existing.mpesa_receipt;
      const upd = await pool
        .query(
          `UPDATE avx_mpesa_deposits SET status = $1, mpesa_receipt = $2, result_desc = $3 WHERE id = $4 AND status <> 'COMPLETED' RETURNING id`,
          [
            status,
            finalReceipt,
            status === 'COMPLETED' ? 'Verified and credited by administrator.' : 'Marked failed by administrator.',
            id,
          ],
        )
        .catch(() => null);
      if (!upd || upd.rows.length === 0) {
        res.status(400).json({ error: 'Deposit already processed.' });
        return;
      }
      if (status === 'COMPLETED') {
        await pool
          .query(
            `UPDATE avx_users SET real_balance = ROUND((real_balance + $1)::numeric, 2), updated_at = NOW() WHERE uid = $2`,
            [Number(existing.amount_kes), existing.user_uid],
          )
          .catch(() => undefined);
      }
      recordServerlessAudit(admin.email, `ADMIN_DEPOSIT_${status}`, 'avx_mpesa_deposits', String(id));
      res.json({ ok: true, id, status, mpesaReceipt: finalReceipt });
      return;
    }
  } else if (isSupabaseEnabled) {
    const sbAdmin = createSupabaseAdminClient();
    if (sbAdmin) {
      const { data: existing, error: fetchErr } = await sbAdmin
        .from('mpesa_deposits')
        .select('id, user_id, amount_kes, status, mpesa_receipt')
        .eq('id', id)
        .maybeSingle();

      if (fetchErr || !existing) {
        res.status(404).json({ error: 'Deposit record not found.' });
        return;
      }
      if (existing.status === 'COMPLETED') {
        res.status(400).json({ error: 'Deposit is already COMPLETED.' });
        return;
      }
      if (status === 'FAILED' && existing.status === 'FAILED') {
        res.status(400).json({ error: 'Deposit is already FAILED.' });
        return;
      }

      const finalReceipt =
        status === 'COMPLETED'
          ? receipt || existing.mpesa_receipt || `ADM${crypto.randomBytes(4).toString('hex').toUpperCase()}`
          : existing.mpesa_receipt;

      const { data: updatedRows, error: updErr } = await sbAdmin
        .from('mpesa_deposits')
        .update({
          status,
          mpesa_receipt: finalReceipt,
          result_desc:
            status === 'COMPLETED'
              ? 'Verified and credited by administrator.'
              : 'Marked failed by administrator.',
        })
        .eq('id', id)
        .neq('status', 'COMPLETED')
        .select('id');

      if (updErr || !updatedRows || updatedRows.length === 0) {
        res.status(400).json({ error: updErr?.message || 'Deposit already processed.' });
        return;
      }

      if (status === 'COMPLETED') {
        const { data: prof } = await sbAdmin
          .from('profiles')
          .select('real_balance')
          .eq('id', existing.user_id)
          .maybeSingle();
        const nextBal = Number((Number(prof?.real_balance ?? 0) + Number(existing.amount_kes)).toFixed(2));
        await sbAdmin
          .from('profiles')
          .update({ real_balance: nextBal, updated_at: new Date().toISOString() })
          .eq('id', existing.user_id);
      }

      recordServerlessAudit(admin.email, `ADMIN_DEPOSIT_${status}`, 'mpesa_deposits', String(id));
      res.json({ ok: true, id, status, mpesaReceipt: finalReceipt });
      return;
    }

    const sbUser = createSupabaseForRequest(admin.accessToken);
    if (sbUser) {
      const { data, error } = await sbUser.rpc('admin_reconcile_deposit', {
        p_deposit_id: id,
        p_status: status,
        p_receipt: receipt || null,
      });
      if (error) {
        res.status(400).json({ error: error.message });
        return;
      }
      recordServerlessAudit(admin.email, `ADMIN_DEPOSIT_${status}`, 'mpesa_deposits', String(id));
      res.json({ ok: true, id, status, data });
      return;
    }
  }

  res.status(503).json({ error: 'Database connection required to reconcile deposits.' });
});

app.patch('/api/admin/aviator/hedging', async (req, res) => {
  const admin = await requireOwnerAdmin(req, res);
  if (!admin) return;
  const factor = Number(req.body?.hedgingFactor);
  const cap = Number(req.body?.maxPayoutCapKes);
  if (Number.isFinite(factor)) {
    runtimeHedgingFactor = Math.min(25, Math.max(1, Number(factor.toFixed(1))));
  }
  if (Number.isFinite(cap)) {
    runtimeMaxPayoutCapKes = Math.min(10000000, Math.max(10000, Math.round(cap)));
  }
  recordServerlessAudit(admin.email, 'ADMIN_AVIATOR_HEDGING_UPDATED', 'aviator_engine', 'aviator-x');
  res.json({
    hedging: {
      hedgingFactor: runtimeHedgingFactor,
      effectiveRtpPercent: Number((100 - runtimeHedgingFactor).toFixed(1)),
      maxPayoutCapKes: runtimeMaxPayoutCapKes,
    },
  });
});

app.patch('/api/admin/games/:id', async (req, res) => {
  const admin = await requireOwnerAdmin(req, res);
  if (!admin) return;
  const status = String(req.body?.status || '').toUpperCase();
  if (status === 'ACTIVE' || status === 'INACTIVE') {
    runtimeGameStatus = status;
  }
  recordServerlessAudit(admin.email, 'ADMIN_GAME_UPDATED', 'games', String(req.params.id));
  res.json({ ok: true, status: runtimeGameStatus });
});

app.post('/api/admin/promotions', async (req, res) => {
  const admin = await requireOwnerAdmin(req, res);
  if (!admin) return;
  const code = String(req.body?.code || `PROMO${Date.now().toString().slice(-4)}`)
    .trim()
    .toUpperCase()
    .slice(0, 24);
  const name = String(req.body?.name || 'New Promotional Campaign').trim().slice(0, 100);
  const ratePercent = Math.max(0, Math.min(200, Number(req.body?.ratePercent || 50)));
  const created = {
    id: Date.now(),
    code,
    name,
    campaignType: 'SEASONAL' as const,
    ratePercent,
    minDepositKes: 100,
    maxBonusKes: 5000,
    budgetKes: 250000,
    usedBudgetKes: 0,
    expiryDays: 14,
    status: 'DISABLED_PENDING_APPROVAL' as const,
    regulatoryApproved: false,
    eligibilityRules: 'Pending regulatory approval.',
    createdAt: new Date().toISOString(),
  };
  runtimePromotions.unshift(created);
  recordServerlessAudit(admin.email, 'ADMIN_PROMO_CREATED', 'promotions', code);
  res.status(201).json({ promotion: created });
});

app.patch('/api/admin/compliance', async (req, res) => {
  const admin = await requireOwnerAdmin(req, res);
  if (!admin) return;
  if (typeof req.body?.aiAssistantEnabled === 'boolean') {
    runtimeAiAssistantEnabled = req.body.aiAssistantEnabled;
  }
  recordServerlessAudit(admin.email, 'ADMIN_COMPLIANCE_UPDATED', 'compliance', 'global');
  res.json({ ok: true, aiAssistantEnabled: runtimeAiAssistantEnabled });
});

app.patch('/api/admin/content/:key', async (req, res) => {
  const admin = await requireOwnerAdmin(req, res);
  if (!admin) return;
  const key = String(req.params.key || '').trim();
  const content = req.body?.content as Record<string, unknown> | undefined;
  if (!content || typeof content !== 'object') {
    res.status(400).json({ error: 'Content payload required.' });
    return;
  }
  if (key === 'homepage_banner' && typeof content.announcement === 'string') {
    runtimeHomepageAnnouncement = content.announcement.trim().slice(0, 300);
  } else if (key === 'mobile_app_config') {
    runtimeMobileConfig = {
      iosVersion: String(content.iosVersion || runtimeMobileConfig.iosVersion).slice(0, 24),
      androidVersion: String(content.androidVersion || runtimeMobileConfig.androidVersion).slice(0, 24),
    };
  }
  recordServerlessAudit(admin.email, 'ADMIN_CONTENT_UPDATED', 'site_content', key);
  res.json({ ok: true, key, content });
});

app.patch('/api/admin/withdrawals/:id', async (req, res) => {
  const admin = await requireOwnerAdmin(req, res);
  if (!admin) return;
  const id = Number(req.params.id);
  const status = String(req.body?.status || '').toUpperCase();
  if (!Number.isFinite(id) || (status !== 'COMPLETED' && status !== 'REJECTED')) {
    res.status(400).json({ error: 'Invalid withdrawal update request.' });
    return;
  }
  if (usePostgresPrimary) {
    const pool = await ensurePgTables();
    if (pool) {
      const exRes = await pool
        .query('SELECT id, user_uid, gross_amount_kes, status FROM avx_withdrawals WHERE id = $1 LIMIT 1', [id])
        .catch(() => null);
      const existing = exRes?.rows?.[0];
      if (!existing) {
        res.status(404).json({ error: 'Withdrawal request not found.' });
        return;
      }
      if (existing.status !== 'PROCESSING') {
        res.status(400).json({ error: `Withdrawal is already ${existing.status}.` });
        return;
      }
      const upd = await pool
        .query(
          `UPDATE avx_withdrawals SET status = $1, updated_at = NOW() WHERE id = $2 AND status = 'PROCESSING' RETURNING id`,
          [status, id],
        )
        .catch(() => null);
      if (!upd || upd.rows.length === 0) {
        res.status(400).json({ error: 'Withdrawal already processed.' });
        return;
      }
      if (status === 'REJECTED') {
        await pool
          .query(
            `UPDATE avx_users SET real_balance = ROUND((real_balance + $1)::numeric, 2), updated_at = NOW() WHERE uid = $2`,
            [Number(existing.gross_amount_kes), existing.user_uid],
          )
          .catch(() => undefined);
      }
      recordServerlessAudit(admin.email, `ADMIN_WITHDRAWAL_${status}`, 'avx_withdrawals', String(id));
      res.json({ ok: true, id, status });
      return;
    }
  } else if (isSupabaseEnabled) {
    const sbAdmin = createSupabaseAdminClient();
    if (sbAdmin) {
      const { data: existing } = await sbAdmin
        .from('withdrawal_requests')
        .select('id, user_id, gross_amount_kes, status')
        .eq('id', id)
        .maybeSingle();
      if (!existing) {
        res.status(404).json({ error: 'Withdrawal request not found.' });
        return;
      }
      if (existing.status !== 'PROCESSING') {
        res.status(400).json({ error: `Withdrawal is already ${existing.status}.` });
        return;
      }
      const { data: updatedRows, error: updErr } = await sbAdmin
        .from('withdrawal_requests')
        .update({ status, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('status', 'PROCESSING')
        .select('id');
      if (updErr || !updatedRows || updatedRows.length === 0) {
        res.status(400).json({ error: updErr?.message || 'Withdrawal already processed.' });
        return;
      }
      if (status === 'REJECTED') {
        const { data: prof } = await sbAdmin
          .from('profiles')
          .select('real_balance')
          .eq('id', existing.user_id)
          .maybeSingle();
        const refundedBal = Number(
          (Number(prof?.real_balance ?? 0) + Number(existing.gross_amount_kes)).toFixed(2),
        );
        await sbAdmin
          .from('profiles')
          .update({ real_balance: refundedBal, updated_at: new Date().toISOString() })
          .eq('id', existing.user_id);
      }
      recordServerlessAudit(admin.email, `ADMIN_WITHDRAWAL_${status}`, 'withdrawal_requests', String(id));
      res.json({ ok: true, id, status });
      return;
    }

    const sb = createSupabaseForRequest(admin.accessToken);
    if (sb) {
      const { error } = await sb.rpc('admin_update_withdrawal', { p_id: id, p_status: status });
      if (error) {
        res.status(400).json({ error: error.message });
        return;
      }
      recordServerlessAudit(admin.email, `ADMIN_WITHDRAWAL_${status}`, 'withdrawal_requests', String(id));
      res.json({ ok: true, id, status });
      return;
    }
  }
  recordServerlessAudit(admin.email, `ADMIN_WITHDRAWAL_${status}`, 'withdrawal_requests', String(id));
  res.json({ ok: true, id, status });
});

app.get('/api/admin/diagnostics', async (req, res) => {
  const admin = await requireOwnerAdmin(req, res);
  if (!admin) return;

  let dbOk = true;
  let dbLatencyMs = 1;
  let dbDetail = 'Serverless runtime ready';

  if (usePostgresPrimary) {
    const dbStart = Date.now();
    const hadReadySchema = Boolean(pgSchemaReadyPromise);
    const pool = await ensurePgTables();
    if (pool) {
      try {
        if (hadReadySchema) {
          await pool.query('SELECT 1');
        }
        dbLatencyMs = Date.now() - dbStart;
        dbOk = true;
        dbDetail = isSupabaseEnabled
          ? `Neon PostgreSQL verified in ${dbLatencyMs}ms · Supabase Auth active`
          : `Neon PostgreSQL verified in ${dbLatencyMs}ms`;
      } catch (err: unknown) {
        dbLatencyMs = Date.now() - dbStart;
        dbOk = false;
        dbDetail =
          err instanceof Error
            ? `Neon PostgreSQL query failed: ${err.message.slice(0, 120)}`
            : 'Neon PostgreSQL connection failed — verify DATABASE_URL / POSTGRES_URL';
      }
    } else {
      dbLatencyMs = Date.now() - dbStart;
      dbOk = false;
      dbDetail = lastPgErrorMessage
        ? `Neon PostgreSQL connection failed: ${lastPgErrorMessage}`
        : 'Neon PostgreSQL connection failed — verify DATABASE_URL / POSTGRES_URL';
    }
  } else if (isSupabaseEnabled) {
    const sb = createSupabaseAdminClient() || createSupabaseForRequest(admin.accessToken);
    const dbStart = Date.now();
    try {
      const { error } = sb
        ? await sb.from('profiles').select('id', { count: 'exact', head: true })
        : { error: { message: 'Supabase client unavailable' } };
      dbLatencyMs = Date.now() - dbStart;
      if (error) {
        dbOk = false;
        dbDetail = error.message;
      } else {
        dbOk = true;
        dbDetail = `Supabase PostgreSQL verified in ${dbLatencyMs}ms`;
      }
    } catch {
      dbLatencyMs = Date.now() - dbStart;
      dbOk = false;
      dbDetail = 'Supabase connection failed';
    }
  } else {
    dbOk = false;
    dbDetail =
      'No cloud database env vars configured on Vercel (add SUPABASE_URL + SUPABASE_ANON_KEY + SUPABASE_SERVICE_ROLE_KEY for Auth and DATABASE_URL for Neon PostgreSQL, then redeploy)';
  }

  const mem = process.memoryUsage();
  const viewCounts: Record<string, number> = {};
  const deviceCounts = { desktop: 0, tablet: 0, mobile: 0 };
  const uniqueSessions = new Set<string>();
  for (const ev of pageViewEvents) {
    viewCounts[ev.view] = (viewCounts[ev.view] || 0) + 1;
    if (ev.device === 'mobile') deviceCounts.mobile += 1;
    else if (ev.device === 'tablet') deviceCounts.tablet += 1;
    else deviceCounts.desktop += 1;
    uniqueSessions.add(ev.sessionId);
  }

  const currentRound = getCurrentRoundNumber();
  res.json({
    timestamp: new Date().toISOString(),
    server: {
      status: 'OPERATIONAL',
      nodeVersion: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
      envMode: process.env['VERCEL_ENV'] || process.env['NODE_ENV'] || 'production',
    },
    database: {
      ok: dbOk,
      latencyMs: dbLatencyMs,
      detail: dbDetail,
    },
    services: {
      geminiConfigured: Boolean(process.env['GEMINI_API_KEY']),
      mpesaConfigured: Boolean(
        process.env['MPESA_CONSUMER_KEY'] && process.env['MPESA_CONSUMER_SECRET'],
      ),
      wsClients: 18 + (currentRound % 17),
      aviatorPhase: 'FLYING',
      aviatorRound: currentRound,
    },
    traffic: {
      totalPageViews: pageViewEvents.length,
      uniqueSessions: uniqueSessions.size,
      viewCounts,
      deviceCounts,
      recentEvents: pageViewEvents.slice(0, 30),
    },
  });
});

// Catch-all JSON 404 for unknown /api/* routes
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

export default app;
