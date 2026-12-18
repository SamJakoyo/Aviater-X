-- ============================================================================
-- AVIATOR X — Neon PostgreSQL Application Schema
-- ============================================================================
-- Architecture:
--   * Supabase Auth  -> Registration, login, JWT verification & sessions
--   * Neon Postgres  -> Primary application database (this file)
--   * Vercel API     -> Connects both via server-side environment variables
--
-- User ID Mapping:
--   Every user who signs up or logs in via Supabase Auth has their exact
--   Supabase Auth UUID (auth.users.id) stored in avx_users.uid.
--   Do NOT run supabase/schema.sql in Neon (it references Supabase's
--   auth.users table and auth.uid() helper, which do not exist in Neon).
--
-- Safe to run multiple times (fully idempotent).
-- Note: The Vercel API also auto-creates these tables on first connection,
--       so running this file in Neon SQL Editor pre-provisions & verifies them.
-- ============================================================================

-- 1. Application user profiles, Demo & Real balances, and referral mapping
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

-- 2. M-PESA STK Push deposits (linked to avx_users.uid)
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
CREATE INDEX IF NOT EXISTS idx_avx_deposits_created_at ON avx_mpesa_deposits (created_at DESC);

-- 3. Real-wallet M-PESA withdrawal requests (linked to avx_users.uid)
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
CREATE INDEX IF NOT EXISTS idx_avx_withdrawals_created_at ON avx_withdrawals (created_at DESC);

-- 4. Administrator audit trail
CREATE TABLE IF NOT EXISTS avx_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_email TEXT NOT NULL,
  actor_role TEXT NOT NULL DEFAULT 'SUPER_ADMIN',
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_avx_audit_logs_created_at ON avx_audit_logs (created_at DESC);
