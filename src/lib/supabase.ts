import { createClient, type SupabaseClient, type User as SupabaseAuthUser } from '@supabase/supabase-js';
import type {
  AdminInfluencerSummary,
  AdminReferralClientRecord,
  AdminRole,
  PaymentTx,
  ReferralSummary,
  ReferredClientItem,
  UserProfile,
  WithdrawalRecord,
} from '../types.ts';

const INFLUENCER_REVENUE_RATE = 0.35;

declare const __SUPABASE_PUBLIC_URL__: string;
declare const __SUPABASE_PUBLIC_ANON_KEY__: string;

const cleanClientEnv = (val?: string): string => {
  if (!val) return '';
  let s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
};

const extractClientSupabaseUrlFromJwt = (jwt: string): string => {
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[1]) return '';
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { ref?: unknown };
    const ref = typeof payload.ref === 'string' ? payload.ref.trim().toLowerCase() : '';
    if (/^[a-z0-9-]{8,40}$/.test(ref)) {
      return `https://${ref}.supabase.co`;
    }
  } catch {
    // Non-JWT publishable key
  }
  return '';
};

const normalizeClientSupabaseUrl = (raw: string): string => {
  const cleaned = cleanClientEnv(raw).replace(/\/+$/, '');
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
};

const env = import.meta.env as Record<string, string | undefined>;
const rawAnonKey = cleanClientEnv(
  env.VITE_SUPABASE_ANON_KEY ||
    env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    env.VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY ||
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY ||
    env.PUBLIC_SUPABASE_ANON_KEY ||
    (typeof __SUPABASE_PUBLIC_ANON_KEY__ !== 'undefined' ? __SUPABASE_PUBLIC_ANON_KEY__ : '') ||
    '',
);

const explicitClientUrl = normalizeClientSupabaseUrl(
  env.VITE_SUPABASE_URL ||
    env.NEXT_PUBLIC_SUPABASE_URL ||
    env.PUBLIC_SUPABASE_URL ||
    env.VITE_SUPABASE_PROJECT_URL ||
    env.NEXT_PUBLIC_SUPABASE_PROJECT_URL ||
    (typeof __SUPABASE_PUBLIC_URL__ !== 'undefined' ? __SUPABASE_PUBLIC_URL__ : '') ||
    '',
);

const rawUrl = explicitClientUrl.startsWith('https://')
  ? explicitClientUrl
  : extractClientSupabaseUrlFromJwt(rawAnonKey);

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
  user_id?: string;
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
  referralCode?: string;
}): Promise<{ token: string; user: UserProfile }> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const email = params.email.trim().toLowerCase();
  const cleanRef = (params.referralCode || '').trim().toUpperCase();
  const { data, error } = await supabase.auth.signUp({
    email,
    password: params.password,
    options: {
      data: {
        display_name: params.displayName?.trim() || email.split('@')[0] || 'Pilot',
        phone: params.phone?.trim() || null,
        referred_by_code: /^[A-Z0-9-]{4,24}$/.test(cleanRef) ? cleanRef : null,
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
  referrals: ReferredClientItem[];
  referralSummary: ReferralSummary;
} | null> {
  if (!supabase) return null;

  const { data: sessionRes } = await supabase.auth.getSession();
  const authUser = sessionRes.session?.user;
  if (!authUser) return null;

  const user = await fetchProfileForAuthUser(authUser);

  let payments: PaymentTx[] = [];
  let withdrawals: WithdrawalRecord[] = [];
  let referralsList: ReferredClientItem[] = [];

  try {
    const [depRes, wdRes, refRpcRes] = await Promise.all([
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
      supabase.rpc('get_my_referrals').then(
        (r) => r,
        () => ({ data: null, error: null }),
      ),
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

    if (Array.isArray(refRpcRes.data)) {
      referralsList = (refRpcRes.data as Record<string, unknown>[]).map((row, idx) => {
        const totalDepositedKes = Number(Number(row.total_deposited_kes ?? 0).toFixed(2));
        const hasDeposited = totalDepositedKes > 0;
        const revenueEarnedKes = hasDeposited
          ? Number((totalDepositedKes * INFLUENCER_REVENUE_RATE).toFixed(2))
          : 0;
        return {
          id: idx + 1,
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
  } catch {
    // Tables may not be created yet; profile still loads cleanly
  }

  const depositedClients = referralsList.filter((r) => r.hasDeposited);
  const totalClientDepositsKes = Number(
    depositedClients.reduce((sum, r) => sum + r.totalDepositedKes, 0).toFixed(2),
  );
  const influencerRevenueKes = Number((totalClientDepositsKes * INFLUENCER_REVENUE_RATE).toFixed(2));

  return {
    user,
    payments,
    withdrawals,
    referrals: referralsList,
    referralSummary: {
      totalJoined: referralsList.length,
      depositedClientsCount: depositedClients.length,
      totalClientDepositsKes,
      influencerRevenueKes,
    },
  };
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
  referrals: AdminReferralClientRecord[];
  influencerStats: AdminInfluencerSummary[];
  warning?: string | null;
} | null> {
  if (!supabase) return null;
  try {
    const [profRes, depRes, wdRes] = await Promise.all([
      supabase.from('profiles').select('*').order('created_at', { ascending: false }).limit(1000),
      supabase.from('mpesa_deposits').select('*').order('created_at', { ascending: false }).limit(500),
      supabase
        .from('withdrawal_requests')
        .select('id, user_id, reference_code, phone, gross_amount_kes, tax_amount_kes, net_payout_kes, processing_window, status, created_at')
        .order('created_at', { ascending: false })
        .limit(200),
    ]);

    const users =
      !profRes.error && Array.isArray(profRes.data)
        ? (profRes.data as ProfileRow[]).map(mapProfileRow)
        : [];
    const userByUid = new Map(users.map((u) => [u.uid, u]));
    const depositRows =
      !depRes.error && Array.isArray(depRes.data) ? (depRes.data as DepositRow[]) : [];
    const depositsByUid = new Map<string, number>();
    for (const d of depositRows) {
      if (String(d.status || '').toUpperCase() === 'COMPLETED' && d.user_id) {
        depositsByUid.set(d.user_id, (depositsByUid.get(d.user_id) || 0) + Number(d.amount_kes || 0));
      }
    }

    const payments: PaymentTx[] = depositRows.map((d) => {
      const owner = d.user_id ? userByUid.get(d.user_id) : undefined;
      return {
        id: Number(d.id),
        userUid: d.user_id || undefined,
        userName: owner?.displayName,
        userEmail: owner?.email,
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
      };
    });

    const withdrawals: WithdrawalRecord[] =
      !wdRes.error && Array.isArray(wdRes.data)
        ? (
            wdRes.data as (WithdrawalRow & {
              user_id?: string;
              tax_amount_kes?: number;
              net_payout_kes?: number;
            })[]
          ).map((w) => {
            const owner = w.user_id ? userByUid.get(w.user_id) : undefined;
            return {
              id: Number(w.id),
              userUid: w.user_id || undefined,
              userName: owner?.displayName,
              userEmail: owner?.email,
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
              status: (w.status as WithdrawalRecord['status']) || 'PROCESSING',
              createdAt: w.created_at,
            };
          })
        : [];

    const userByRefCode = new Map(users.map((u) => [u.referralCode.toUpperCase(), u]));
    const referrals: AdminReferralClientRecord[] = [];
    const influencerMap = new Map<string, AdminInfluencerSummary>();

    for (const client of users) {
      if (!client.referredByCode) continue;
      const inviter = userByRefCode.get(client.referredByCode.toUpperCase());
      if (!inviter || inviter.uid === client.uid) continue;
      const totalDepositedKes = Number((depositsByUid.get(client.uid) || 0).toFixed(2));
      const hasDeposited = totalDepositedKes > 0;
      const influencerRevenueKes = hasDeposited
        ? Number((totalDepositedKes * INFLUENCER_REVENUE_RATE).toFixed(2))
        : 0;

      referrals.push({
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
        inf.totalClientDepositsKes = Number(
          (inf.totalClientDepositsKes + totalDepositedKes).toFixed(2),
        );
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

    const warning =
      profRes.error || depRes.error
        ? `Supabase read warning: ${profRes.error?.message || depRes.error?.message}. Run supabase/schema.sql in Supabase SQL Editor and set SUPABASE_SERVICE_ROLE_KEY on Vercel.`
        : null;

    return { users, payments, withdrawals, referrals, influencerStats, warning };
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

export async function supabaseAdminUpdateUser(params: {
  uid: string;
  displayName?: string;
  phone?: string | null;
  status?: string;
  kycStatus?: string;
  role?: string;
  demoBalance?: number;
  sandboxCashBalance?: number;
  referredByCode?: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  if (!supabase) return { ok: false, error: 'Supabase not configured.' };
  const directPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (params.displayName !== undefined) directPatch.display_name = params.displayName;
  if (params.phone !== undefined) directPatch.phone = params.phone;
  if (params.status !== undefined) directPatch.status = params.status;
  if (params.kycStatus !== undefined) directPatch.kyc_status = params.kycStatus;
  if (params.role !== undefined) directPatch.role = params.role;
  if (params.demoBalance !== undefined) directPatch.demo_balance = params.demoBalance;
  if (params.sandboxCashBalance !== undefined) directPatch.real_balance = params.sandboxCashBalance;
  if (params.referredByCode !== undefined) directPatch.referred_by_code = params.referredByCode;

  const { error: directErr } = await supabase
    .from('profiles')
    .update(directPatch)
    .eq('id', params.uid);
  if (!directErr) return { ok: true };

  const { error } = await supabase.rpc('admin_update_user', {
    p_user_id: params.uid,
    p_status: params.status ?? null,
    p_kyc_status: params.kycStatus ?? null,
    p_role: params.role ?? null,
  });
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function supabaseAdminReconcileDeposit(params: {
  id: number;
  status: 'COMPLETED' | 'FAILED';
  receipt?: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!supabase) return { ok: false, error: 'Supabase not configured.' };
  const { error } = await supabase.rpc('admin_reconcile_deposit', {
    p_deposit_id: params.id,
    p_status: params.status,
    p_receipt: params.receipt ?? null,
  });
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function supabaseSyncGameBalance(params: {
  accountType: 'DEMO' | 'SANDBOX_CASH';
  delta: number;
  reason?: string;
}): Promise<{ demoBalance: number; sandboxCashBalance: number } | null> {
  if (!supabase) return null;
  try {
    const { data, error } = await supabase.rpc('sync_game_balance', {
      p_account_type: params.accountType,
      p_delta: Number(params.delta.toFixed(2)),
      p_reason: params.reason || 'AVIATOR_ROUND',
    });
    if (!error && data) {
      const parsed = data as { demoBalance?: number; sandboxCashBalance?: number };
      return {
        demoBalance: Number(parsed.demoBalance ?? 0),
        sandboxCashBalance: Number(parsed.sandboxCashBalance ?? 0),
      };
    }
  } catch {
    // RPC may not be installed yet; server /api/wallet/sync-round handles service-role updates
  }
  return null;
}

