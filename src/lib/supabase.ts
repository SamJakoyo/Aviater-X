import { createClient, type SupabaseClient, type User as SupabaseAuthUser } from '@supabase/supabase-js';
import type { AdminRole, PaymentTx, UserProfile, WithdrawalRecord } from '../types.ts';

declare const __SUPABASE_PUBLIC_URL__: string;
declare const __SUPABASE_PUBLIC_ANON_KEY__: string;

const env = import.meta.env as Record<string, string | undefined>;
const rawUrl = (
  env.VITE_SUPABASE_URL ||
  env.NEXT_PUBLIC_SUPABASE_URL ||
  (typeof __SUPABASE_PUBLIC_URL__ !== 'undefined' ? __SUPABASE_PUBLIC_URL__ : '') ||
  ''
).trim();
const rawAnonKey = (
  env.VITE_SUPABASE_ANON_KEY ||
  env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  (typeof __SUPABASE_PUBLIC_ANON_KEY__ !== 'undefined' ? __SUPABASE_PUBLIC_ANON_KEY__ : '') ||
  ''
).trim();

function isValidHttpsUrl(val: string): boolean {
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const isSupabaseConfigured = Boolean(isValidHttpsUrl(rawUrl) && rawAnonKey.length >= 20);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(rawUrl, rawAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

interface ProfileRow {
  id: string;
  email: string;
  display_name: string;
  phone: string | null;
  avatar_url: string | null;
  role: string;
  status: string;
  age_verified: boolean;
  kyc_status: string;
  jurisdiction: string;
  referral_code: string;
  referred_by_code: string | null;
  demo_balance: number;
  real_balance: number;
  promo_credit_balance: number;
  expired_promo_balance: number;
  created_at: string;
}

interface DepositRow {
  id: number;
  idempotency_key: string;
  phone: string;
  amount_kes: number;
  checkout_request_id: string;
  merchant_request_id: string;
  mpesa_receipt: string | null;
  status: string;
  result_desc: string | null;
  created_at: string;
}

interface WithdrawalRow {
  id: number;
  reference_code: string;
  phone: string;
  gross_amount_kes: number;
  processing_window: string;
  status: string;
  created_at: string;
}

function mapProfileRow(row: ProfileRow): UserProfile {
  return {
    id: Math.abs(
      row.id.split('').reduce((acc, ch) => ((acc << 5) - acc + ch.charCodeAt(0)) | 0, 0),
    ),
    uid: row.id,
    email: row.email,
    displayName: row.display_name,
    phone: row.phone,
    avatarUrl: row.avatar_url,
    role: (row.role as AdminRole) || 'USER',
    status: (row.status as UserProfile['status']) || 'ACTIVE',
    ageVerified: Boolean(row.age_verified),
    dateOfBirth: null,
    kycStatus: (row.kyc_status as UserProfile['kycStatus']) || 'UNVERIFIED',
    jurisdiction: row.jurisdiction || 'KE',
    referralCode: row.referral_code,
    referredByCode: row.referred_by_code,
    demoBalance: Number(row.demo_balance ?? 10000),
    sandboxCashBalance: Number(row.real_balance ?? 0),
    promoCreditBalance: Number(row.promo_credit_balance ?? 0),
    expiredPromoBalance: Number(row.expired_promo_balance ?? 0),
    preferences: {},
    createdAt: row.created_at,
  };
}

function buildFallbackProfileFromAuthUser(authUser: SupabaseAuthUser): UserProfile {
  const email = (authUser.email || '').toLowerCase();
  const meta = (authUser.user_metadata || {}) as Record<string, unknown>;
  const displayName =
    (typeof meta.display_name === 'string' && meta.display_name.trim()) ||
    (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
    email.split('@')[0] ||
    'Pilot';
  const phone = typeof meta.phone === 'string' && meta.phone.trim() ? meta.phone.trim() : null;
  const suffix = authUser.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase().padStart(6, 'X');

  return {
    id: Math.abs(
      authUser.id.split('').reduce((acc, ch) => ((acc << 5) - acc + ch.charCodeAt(0)) | 0, 0),
    ),
    uid: authUser.id,
    email,
    displayName,
    phone,
    avatarUrl: typeof meta.avatar_url === 'string' ? meta.avatar_url : null,
    role: email === 'samjakoyo26@gmail.com' ? 'SUPER_ADMIN' : 'USER',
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
    createdAt: authUser.created_at || new Date().toISOString(),
  };
}

async function fetchProfileForAuthUser(authUser: SupabaseAuthUser): Promise<UserProfile> {
  if (!supabase) return buildFallbackProfileFromAuthUser(authUser);
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', authUser.id)
      .maybeSingle();

    if (!error && data) {
      return mapProfileRow(data as ProfileRow);
    }
  } catch {
    // Table may not be initialized yet via supabase/schema.sql
  }
  return buildFallbackProfileFromAuthUser(authUser);
}

export async function supabaseRegister(params: {
  email: string;
  password: string;
  displayName?: string;
  phone?: string;
}): Promise<{ token: string; user: UserProfile }> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const email = params.email.trim().toLowerCase();
  const { data, error } = await supabase.auth.signUp({
    email,
    password: params.password,
    options: {
      data: {
        display_name: params.displayName?.trim() || email.split('@')[0] || 'Pilot',
        phone: params.phone?.trim() || null,
      },
    },
  });

  if (error) {
    throw new Error(error.message || 'Unable to create account.');
  }

  if (!data.user) {
    throw new Error('Unable to create account. Please try again.');
  }

  if (!data.session) {
    throw new Error(
      'Account created! Please check your email inbox to confirm your address, then sign in.',
    );
  }

  const user = await fetchProfileForAuthUser(data.user);
  return { token: data.session.access_token, user };
}

export async function supabaseLogin(params: {
  email: string;
  password: string;
}): Promise<{ token: string; user: UserProfile }> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.auth.signInWithPassword({
    email: params.email.trim().toLowerCase(),
    password: params.password,
  });

  if (error || !data.user || !data.session) {
    const rawMsg = error?.message || 'Invalid email or password.';
    if (rawMsg.toLowerCase().includes('email not confirmed')) {
      throw new Error(
        'Email not confirmed. Please open the confirmation link in your inbox or resend it below.',
      );
    }
    throw new Error(rawMsg);
  }

  const user = await fetchProfileForAuthUser(data.user);
  return { token: data.session.access_token, user };
}

export async function supabaseResetPassword(email: string): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
    redirectTo: window.location.origin,
  });
  if (error) {
    throw new Error(error.message || 'Unable to send password reset email.');
  }
}

export async function supabaseResendConfirmation(email: string): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim().toLowerCase(),
  });
  if (error) {
    throw new Error(error.message || 'Unable to resend confirmation email.');
  }
}

export async function supabaseHealthCheck(): Promise<{
  ok: boolean;
  latencyMs: number;
  detail: string;
}> {
  if (!supabase) {
    return { ok: false, latencyMs: 0, detail: 'Not configured (using server/local auth)' };
  }
  const start = performance.now();
  try {
    const { error } = await supabase.from('profiles').select('id', { count: 'exact', head: true });
    const latencyMs = Math.round(performance.now() - start);
    if (error) {
      return { ok: false, latencyMs, detail: error.message };
    }
    return { ok: true, latencyMs, detail: 'Supabase Auth & PostgreSQL reachable' };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      detail: err instanceof Error ? err.message : 'Network error reaching Supabase',
    };
  }
}

export async function supabaseSignInWithGoogle(): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.origin,
    },
  });
  if (error) {
    throw new Error(error.message || 'Google sign-in failed.');
  }
}

export async function supabaseSignOut(): Promise<void> {
  if (!supabase) return;
  try {
    await supabase.auth.signOut();
  } catch {
    // Ignore sign-out errors
  }
}

export async function getSupabaseAccessToken(): Promise<string | null> {
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getSession();
    const session = data.session;
    if (!session) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (session.expires_at && session.expires_at - nowSec < 45) {
      const { data: refreshed } = await supabase.auth.refreshSession();
      return refreshed.session?.access_token ?? session.access_token ?? null;
    }
    return session.access_token ?? null;
  } catch {
    return null;
  }
}

export async function refreshSupabaseAccessToken(): Promise<string | null> {
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.refreshSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

export async function supabaseLoadSessionData(): Promise<{
  user: UserProfile;
  payments: PaymentTx[];
  withdrawals: WithdrawalRecord[];
} | null> {
  if (!supabase) return null;

  const { data: sessionRes } = await supabase.auth.getSession();
  const authUser = sessionRes.session?.user;
  if (!authUser) return null;

  const user = await fetchProfileForAuthUser(authUser);

  let payments: PaymentTx[] = [];
  let withdrawals: WithdrawalRecord[] = [];

  try {
    const [depRes, wdRes] = await Promise.all([
      supabase
        .from('mpesa_deposits')
        .select('*')
        .eq('user_id', authUser.id)
        .order('created_at', { ascending: false })
        .limit(30),
      supabase
        .from('withdrawal_requests')
        .select('id, reference_code, phone, gross_amount_kes, processing_window, status, created_at')
        .eq('user_id', authUser.id)
        .order('created_at', { ascending: false })
        .limit(20),
    ]);

    if (!depRes.error && Array.isArray(depRes.data)) {
      payments = (depRes.data as DepositRow[]).map((d) => ({
        id: Number(d.id),
        idempotencyKey: d.idempotency_key,
        provider: 'MPESA',
        environment: 'SANDBOX',
        phone: d.phone,
        amountKes: Number(d.amount_kes),
        currency: 'KES',
        checkoutRequestId: d.checkout_request_id,
        merchantRequestId: d.merchant_request_id,
        mpesaReceipt: d.mpesa_receipt,
        resultCode: d.status === 'COMPLETED' ? 0 : null,
        resultDesc: d.result_desc,
        status: (d.status as PaymentTx['status']) || 'COMPLETED',
        accountCreditType: 'SANDBOX_CASH',
        createdAt: d.created_at,
      }));
    }

    if (!wdRes.error && Array.isArray(wdRes.data)) {
      withdrawals = (wdRes.data as WithdrawalRow[]).map((w) => ({
        id: Number(w.id),
        referenceCode: w.reference_code,
        phone: w.phone,
        grossAmountKes: Number(w.gross_amount_kes),
        processingWindow: w.processing_window || '3-5 hours',
        status: (w.status as WithdrawalRecord['status']) || 'PROCESSING',
        createdAt: w.created_at,
      }));
    }
  } catch {
    // Tables may not be created yet; profile still loads cleanly
  }

  return { user, payments, withdrawals };
}

export async function supabaseRecordDeposit(params: {
  phone: string;
  amountKes: number;
  idempotencyKey: string;
}): Promise<{ receipt: string; balanceAfter: number }> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.rpc('record_mpesa_deposit', {
    p_phone: params.phone,
    p_amount_kes: params.amountKes,
    p_idempotency_key: params.idempotencyKey,
  });

  if (error) {
    throw new Error(
      error.message.includes('record_mpesa_deposit')
        ? 'Please run supabase/schema.sql in your Supabase SQL Editor to enable M-PESA deposits.'
        : error.message,
    );
  }

  const parsed = data as { receipt?: string; balanceAfter?: number } | null;
  return {
    receipt: parsed?.receipt || 'VERIFIED',
    balanceAfter: Number(parsed?.balanceAfter ?? 0),
  };
}

export async function supabaseRequestWithdrawal(params: {
  phone: string;
  amountKes: number;
}): Promise<WithdrawalRecord> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.rpc('request_real_withdrawal', {
    p_phone: params.phone,
    p_amount_kes: params.amountKes,
  });

  if (error) {
    throw new Error(
      error.message.includes('request_real_withdrawal')
        ? 'Please run supabase/schema.sql in your Supabase SQL Editor to enable withdrawals.'
        : error.message,
    );
  }

  const row = data as WithdrawalRecord;
  return {
    id: Number(row.id),
    referenceCode: row.referenceCode,
    phone: row.phone,
    grossAmountKes: Number(row.grossAmountKes),
    processingWindow: row.processingWindow || '3-5 hours',
    status: row.status || 'PROCESSING',
    createdAt: row.createdAt || new Date().toISOString(),
  };
}

export function onSupabaseAuthChange(callback: () => void): () => void {
  if (!supabase) return () => {};
  const { data } = supabase.auth.onAuthStateChange(() => {
    callback();
  });
  return () => {
    data.subscription.unsubscribe();
  };
}

export async function supabaseLoadAdminRecords(): Promise<{
  users: UserProfile[];
  payments: PaymentTx[];
  withdrawals: WithdrawalRecord[];
} | null> {
  if (!supabase) return null;
  try {
    const [profRes, depRes, wdRes] = await Promise.all([
      supabase.from('profiles').select('*').order('created_at', { ascending: false }).limit(100),
      supabase.from('mpesa_deposits').select('*').order('created_at', { ascending: false }).limit(60),
      supabase
        .from('withdrawal_requests')
        .select('id, reference_code, phone, gross_amount_kes, tax_amount_kes, net_payout_kes, processing_window, status, created_at')
        .order('created_at', { ascending: false })
        .limit(60),
    ]);

    const users =
      !profRes.error && Array.isArray(profRes.data)
        ? (profRes.data as ProfileRow[]).map(mapProfileRow)
        : [];
    const payments =
      !depRes.error && Array.isArray(depRes.data)
        ? (depRes.data as DepositRow[]).map((d) => ({
            id: Number(d.id),
            idempotencyKey: d.idempotency_key,
            provider: 'MPESA',
            environment: 'SANDBOX' as const,
            phone: d.phone,
            amountKes: Number(d.amount_kes),
            currency: 'KES',
            checkoutRequestId: d.checkout_request_id,
            merchantRequestId: d.merchant_request_id,
            mpesaReceipt: d.mpesa_receipt,
            resultCode: d.status === 'COMPLETED' ? 0 : null,
            resultDesc: d.result_desc,
            status: (d.status as PaymentTx['status']) || 'COMPLETED',
            accountCreditType: 'SANDBOX_CASH',
            createdAt: d.created_at,
          }))
        : [];
    const withdrawals =
      !wdRes.error && Array.isArray(wdRes.data)
        ? (
            wdRes.data as (WithdrawalRow & {
              tax_amount_kes?: number;
              net_payout_kes?: number;
            })[]
          ).map((w) => ({
            id: Number(w.id),
            referenceCode: w.reference_code,
            phone: w.phone,
            grossAmountKes: Number(w.gross_amount_kes),
            taxAmountKes: Number(w.tax_amount_kes ?? Number((Number(w.gross_amount_kes) * 0.3).toFixed(2))),
            netPayoutKes: Number(w.net_payout_kes ?? Number((Number(w.gross_amount_kes) * 0.7).toFixed(2))),
            processingWindow: w.processing_window || '3-5 hours',
            status: (w.status as WithdrawalRecord['status']) || 'PROCESSING',
            createdAt: w.created_at,
          }))
        : [];

    return { users, payments, withdrawals };
  } catch {
    return null;
  }
}

export async function supabaseAdminUpdateWithdrawal(
  id: number,
  status: 'COMPLETED' | 'REJECTED',
): Promise<boolean> {
  if (!supabase) return false;
  const { error } = await supabase.rpc('admin_update_withdrawal', {
    p_id: id,
    p_status: status,
  });
  return !error;
}

