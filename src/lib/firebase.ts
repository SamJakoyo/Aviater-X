import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  getSupabaseAccessToken,
  isSupabaseConfigured,
  refreshSupabaseAccessToken,
  supabaseLogin,
  supabaseRegister,
  supabaseResendConfirmation,
  supabaseResetPassword,
  supabaseSignInWithGoogle,
  supabaseSignOut,
} from './supabase.ts';
import {
  clearAccountSessionToken,
  getAccountSessionToken,
  getAccountWalletRecord,
  loadActiveUserSnapshot,
  rememberLoginProfile,
  saveAccountSessionToken,
  saveAccountWalletSnapshot,
  saveActiveUserSnapshot,
} from './accountPersistence.ts';
import type { PaymentTx, UserProfile, WithdrawalRecord } from '../types.ts';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
void setPersistence(auth, browserLocalPersistence).catch(() => undefined);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

const SESSION_TOKEN_STORAGE_KEY = 'avx_session_token_v1';

function readPersistedSessionToken(): string | null {
  try {
    const fromSession = sessionStorage.getItem(SESSION_TOKEN_STORAGE_KEY);
    if (fromSession && fromSession.trim()) return fromSession.trim();
    const fromLocal = localStorage.getItem(SESSION_TOKEN_STORAGE_KEY);
    if (fromLocal && fromLocal.trim()) return fromLocal.trim();
    const activeSnap = loadActiveUserSnapshot();
    if (activeSnap?.email) {
      const perAccountTok = getAccountSessionToken(activeSnap.email);
      if (perAccountTok) return perAccountTok;
    }
    return null;
  } catch {
    return null;
  }
}

// Persistent Bearer token for immediate authenticated calls across reloads alongside HttpOnly cookie
let memorySessionToken: string | null = readPersistedSessionToken();

const STATIC_ACCOUNTS_KEY = 'avx_static_accounts_v1';
const STATIC_SESSION_KEY = 'avx_static_session_v1';
const STATIC_WITHDRAWALS_KEY = 'avx_static_withdrawals_v1';
const STATIC_PAYMENTS_KEY = 'avx_static_payments_v1';

export const OWNER_ADMIN_EMAIL = 'samjakoyo26@gmail.com';

export function isOwnerAdmin(user: UserProfile | null | undefined): boolean {
  return Boolean(user && user.email.trim().toLowerCase() === OWNER_ADMIN_EMAIL);
}

interface StoredStaticAccount {
  passwordSalt: string;
  passwordHash: string;
  user: UserProfile;
}

export function setSessionToken(token: string | null, persist = true, accountEmail?: string) {
  memorySessionToken = token;
  try {
    if (token) {
      sessionStorage.setItem(SESSION_TOKEN_STORAGE_KEY, token);
      if (persist) {
        localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, token);
        if (accountEmail) {
          saveAccountSessionToken(accountEmail, token);
        }
      } else {
        localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
      }
    } else {
      sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
      localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getSessionToken(): string | null {
  if (memorySessionToken) return memorySessionToken;
  memorySessionToken = readPersistedSessionToken();
  return memorySessionToken;
}

export function clearSessionToken(accountEmail?: string) {
  memorySessionToken = null;
  try {
    sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    if (accountEmail) {
      clearAccountSessionToken(accountEmail);
    }
  } catch {
    // Ignore storage errors
  }
}

export async function parseJsonSafe<T = Record<string, unknown>>(
  res: Response,
): Promise<{ parsed: T | null; rawText: string }> {
  const rawText = await res.text();
  if (!rawText) return { parsed: null, rawText: '' };
  try {
    return { parsed: JSON.parse(rawText) as T, rawText };
  } catch {
    return { parsed: null, rawText };
  }
}

export function extractErrorMessage(errField: unknown, fallback: string): string {
  if (typeof errField === 'string' && errField.trim()) {
    return errField.trim();
  }
  if (errField && typeof errField === 'object') {
    const obj = errField as { message?: unknown; error?: unknown; code?: unknown };
    if (typeof obj.message === 'string' && obj.message.trim()) {
      return obj.message.trim();
    }
    if (typeof obj.error === 'string' && obj.error.trim()) {
      return obj.error.trim();
    }
    if (typeof obj.code === 'string' && obj.code.trim()) {
      return obj.code.trim();
    }
  }
  return fallback;
}

/**
 * Detects when the app is running on a static-only host (e.g. Vercel without Express server.ts)
 * where /api/* routes return a platform 404 instead of our Express API responses.
 */
export function isStaticHost404(
  res: Response,
  rawText: string,
  parsed: Record<string, unknown> | null,
): boolean {
  if (parsed && parsed.fallbackToClient === true) {
    return true;
  }
  if (parsed && parsed.error === 'API endpoint not found.') {
    return false;
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const trimmed = rawText.trimStart().toLowerCase();
  const isHtmlShell =
    !parsed &&
    (contentType.includes('text/html') ||
      trimmed.startsWith('<!doctype html') ||
      trimmed.startsWith('<html'));

  if (isHtmlShell || res.status === 405) {
    return true;
  }
  if (res.status !== 404) return false;
  const combined = `${rawText} ${extractErrorMessage(parsed?.error ?? parsed?.message, '')}`.toLowerCase();
  return (
    combined.includes('page could not be found') ||
    combined.includes('not_found') ||
    !parsed ||
    typeof parsed.error === 'object'
  );
}

async function hashPasswordClient(password: string, saltHex?: string): Promise<{ salt: string; hash: string }> {
  const saltBytes = saltHex
    ? new Uint8Array(saltHex.match(/.{1,2}/g)!.map((b) => parseInt(b, 16)))
    : crypto.getRandomValues(new Uint8Array(16));
  const salt = Array.from(saltBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
      'deriveBits',
    ]);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
      keyMaterial,
      256,
    );
    const hash = Array.from(new Uint8Array(bits))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return { salt, hash };
  }

  // Fallback for non-secure contexts
  let acc = 0;
  const combo = `${salt}:${password}`;
  for (let i = 0; i < combo.length; i++) {
    acc = (acc * 31 + combo.charCodeAt(i)) >>> 0;
  }
  return { salt, hash: acc.toString(16).padStart(8, '0') };
}

function readStaticAccounts(): Record<string, StoredStaticAccount> {
  try {
    const raw = localStorage.getItem(STATIC_ACCOUNTS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, StoredStaticAccount>) : {};
  } catch {
    return {};
  }
}

function writeStaticAccounts(accounts: Record<string, StoredStaticAccount>) {
  try {
    localStorage.setItem(STATIC_ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch {
    // Ignore storage quota errors
  }
}

function buildFallbackProfile(params: {
  uid: string;
  email: string;
  displayName?: string;
  phone?: string;
}): UserProfile {
  const email = params.email.trim().toLowerCase();
  const isInitialAdmin = email === 'samjakoyo26@gmail.com';
  const refSuffix = params.uid.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase().padStart(6, 'X');
  return {
    id: Math.floor(Date.now() % 1000000),
    uid: params.uid,
    email,
    displayName: params.displayName?.trim() || email.split('@')[0] || 'Pilot',
    phone: params.phone?.trim() || null,
    avatarUrl: null,
    role: isInitialAdmin ? 'SUPER_ADMIN' : 'USER',
    status: 'ACTIVE',
    ageVerified: true,
    dateOfBirth: null,
    kycStatus: 'UNVERIFIED',
    jurisdiction: 'KE',
    referralCode: `AVX-${refSuffix}`,
    referredByCode: null,
    demoBalance: 10000,
    sandboxCashBalance: 0,
    promoCreditBalance: 0,
    expiredPromoBalance: 0,
    preferences: {},
    createdAt: new Date().toISOString(),
  };
}

export function getFallbackSessionUser(): UserProfile | null {
  try {
    const activeEmail = localStorage.getItem(STATIC_SESSION_KEY);
    if (!activeEmail) return null;
    const accounts = readStaticAccounts();
    return accounts[activeEmail]?.user ?? null;
  } catch {
    return null;
  }
}

export function getFallbackWithdrawals(email?: string): WithdrawalRecord[] {
  try {
    const activeEmail = email?.toLowerCase() || localStorage.getItem(STATIC_SESSION_KEY);
    if (!activeEmail) return [];
    const raw = localStorage.getItem(`${STATIC_WITHDRAWALS_KEY}:${activeEmail}`);
    return raw ? (JSON.parse(raw) as WithdrawalRecord[]) : [];
  } catch {
    return [];
  }
}

export function getFallbackPayments(email?: string): PaymentTx[] {
  try {
    const activeEmail = email?.toLowerCase() || localStorage.getItem(STATIC_SESSION_KEY);
    if (!activeEmail) return [];
    const raw = localStorage.getItem(`${STATIC_PAYMENTS_KEY}:${activeEmail}`);
    return raw ? (JSON.parse(raw) as PaymentTx[]) : [];
  } catch {
    return [];
  }
}

export function recordFallbackDeposit(params: {
  email: string;
  phone: string;
  amountKes: number;
}): { user: UserProfile; receipt: string } | null {
  const key = params.email.trim().toLowerCase();
  const accounts = readStaticAccounts();
  const entry = accounts[key];
  const activeSnap = loadActiveUserSnapshot();
  const savedWallet = getAccountWalletRecord(key);
  const baseUser =
    entry?.user ||
    (activeSnap?.email?.toLowerCase() === key ? activeSnap : null) ||
    buildFallbackProfile({ uid: savedWallet?.uid || `usr_${key}`, email: key, phone: params.phone });

  const currentReal = savedWallet ? Math.max(baseUser.sandboxCashBalance, savedWallet.sandboxCashBalance) : baseUser.sandboxCashBalance;
  const currentDemo = savedWallet ? savedWallet.demoBalance : baseUser.demoBalance;
  const receipt = `MPX${Math.random().toString(36).slice(2, 9).toUpperCase()}`;
  const updatedUser: UserProfile = {
    ...baseUser,
    phone: params.phone || baseUser.phone,
    demoBalance: currentDemo,
    sandboxCashBalance: Number((currentReal + params.amountKes).toFixed(2)),
  };

  if (entry) {
    accounts[key] = { ...entry, user: updatedUser };
    writeStaticAccounts(accounts);
  }
  saveAccountWalletSnapshot(updatedUser, { dirty: true });
  if (activeSnap?.email?.toLowerCase() === key) {
    saveActiveUserSnapshot(updatedUser, { dirty: true });
  }

  const prevPayments = getFallbackPayments(key);
  const tx: PaymentTx = {
    id: Date.now(),
    idempotencyKey: `DEP-${Date.now()}`,
    provider: 'MPESA',
    environment: 'SANDBOX',
    phone: params.phone,
    amountKes: params.amountKes,
    currency: 'KES',
    checkoutRequestId: `CHK-${Date.now()}`,
    merchantRequestId: `MR-${Date.now()}`,
    mpesaReceipt: receipt,
    resultCode: 0,
    resultDesc: 'Deposit completed.',
    status: 'COMPLETED',
    accountCreditType: 'SANDBOX_CASH',
    createdAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(`${STATIC_PAYMENTS_KEY}:${key}`, JSON.stringify([tx, ...prevPayments].slice(0, 30)));
  } catch {
    // Ignore
  }
  return { user: updatedUser, receipt };
}

export function recordFallbackWithdrawal(params: {
  email: string;
  phone: string;
  amountKes: number;
}): { user: UserProfile; withdrawal: WithdrawalRecord } | { error: string } {
  const key = params.email.trim().toLowerCase();
  const accounts = readStaticAccounts();
  const entry = accounts[key];
  const activeSnap = loadActiveUserSnapshot();
  const savedWallet = getAccountWalletRecord(key);
  const baseUser =
    entry?.user || (activeSnap?.email?.toLowerCase() === key ? activeSnap : null);
  if (!baseUser) return { error: 'Please sign in again to withdraw.' };

  const currentReal = savedWallet ? savedWallet.sandboxCashBalance : baseUser.sandboxCashBalance;
  if (params.amountKes < 1500) {
    return { error: 'Minimum withdrawal is KSh 1,500.' };
  }
  if (params.amountKes > 500000) {
    return { error: 'Maximum single withdrawal is KSh 500,000.' };
  }
  if (currentReal < params.amountKes) {
    return { error: 'Insufficient Real balance for this withdrawal.' };
  }

  const updatedUser: UserProfile = {
    ...baseUser,
    sandboxCashBalance: Number((currentReal - params.amountKes).toFixed(2)),
  };
  if (entry) {
    accounts[key] = { ...entry, user: updatedUser };
    writeStaticAccounts(accounts);
  }
  saveAccountWalletSnapshot(updatedUser, { dirty: true });
  if (activeSnap?.email?.toLowerCase() === key) {
    saveActiveUserSnapshot(updatedUser, { dirty: true });
  }

  const taxAmountKes = Number((params.amountKes * 0.3).toFixed(2));
  const netPayoutKes = Number((params.amountKes - taxAmountKes).toFixed(2));

  const withdrawal: WithdrawalRecord = {
    id: Date.now(),
    referenceCode: `WD-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    phone: params.phone,
    grossAmountKes: params.amountKes,
    taxAmountKes,
    netPayoutKes,
    processingWindow: '3-5 hours',
    status: 'PROCESSING',
    createdAt: new Date().toISOString(),
  };

  const prev = getFallbackWithdrawals(key);
  try {
    localStorage.setItem(`${STATIC_WITHDRAWALS_KEY}:${key}`, JSON.stringify([withdrawal, ...prev].slice(0, 30)));
  } catch {
    // Ignore
  }
  return { user: updatedUser, withdrawal };
}

export function getFallbackAdminRecords(): {
  users: UserProfile[];
  payments: PaymentTx[];
  withdrawals: WithdrawalRecord[];
} {
  const accounts = readStaticAccounts();
  const usersList: UserProfile[] = [];
  const allPayments: PaymentTx[] = [];
  const allWithdrawals: WithdrawalRecord[] = [];

  for (const [email, entry] of Object.entries(accounts)) {
    usersList.push(entry.user);
    allPayments.push(...getFallbackPayments(email));
    for (const w of getFallbackWithdrawals(email)) {
      const tax = typeof w.taxAmountKes === 'number' ? w.taxAmountKes : Number((w.grossAmountKes * 0.3).toFixed(2));
      const net = typeof w.netPayoutKes === 'number' ? w.netPayoutKes : Number((w.grossAmountKes - tax).toFixed(2));
      allWithdrawals.push({ ...w, taxAmountKes: tax, netPayoutKes: net });
    }
  }

  allPayments.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  allWithdrawals.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { users: usersList, payments: allPayments, withdrawals: allWithdrawals };
}

export function updateFallbackWithdrawalStatus(
  id: number,
  status: 'COMPLETED' | 'REJECTED',
): boolean {
  const accounts = readStaticAccounts();
  for (const [email, entry] of Object.entries(accounts)) {
    const list = getFallbackWithdrawals(email);
    const idx = list.findIndex((w) => w.id === id);
    if (idx !== -1 && list[idx].status === 'PROCESSING') {
      list[idx] = { ...list[idx], status };
      try {
        localStorage.setItem(`${STATIC_WITHDRAWALS_KEY}:${email}`, JSON.stringify(list));
      } catch {
        // Ignore
      }
      if (status === 'REJECTED') {
        const refunded: UserProfile = {
          ...entry.user,
          sandboxCashBalance: Number((entry.user.sandboxCashBalance + list[idx].grossAmountKes).toFixed(2)),
        };
        accounts[email] = { ...entry, user: refunded };
        writeStaticAccounts(accounts);
      }
      return true;
    }
  }
  return false;
}

async function fallbackRegisterStaticHost(params: {
  email: string;
  password: string;
  displayName?: string;
  phone?: string;
  referralCode?: string;
}): Promise<{ token: string; user: UserProfile }> {
  const email = params.email.trim().toLowerCase();
  const accounts = readStaticAccounts();
  if (accounts[email]) {
    throw new Error('An account with this email already exists. Please sign in.');
  }

  // Try creating Firebase credentials when available, but do NOT block registration if a
  // Google-only Firebase account already exists for this email without a password.
  let uid = `web_${Math.random().toString(36).slice(2, 14)}`;
  let token = `static_${uid}`;
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, params.password);
    if (params.displayName?.trim()) {
      await updateProfile(cred.user, { displayName: params.displayName.trim() });
    }
    uid = cred.user.uid;
    token = await cred.user.getIdToken();
  } catch (fbErr: unknown) {
    const code = (fbErr as { code?: string })?.code || '';
    if (code === 'auth/weak-password') {
      throw new Error('Password must be at least 6 characters.');
    }
    // For auth/email-already-in-use (e.g. Google-only account with no password),
    // auth/operation-not-allowed, or auth/unauthorized-domain, proceed with local PBKDF2 account.
  }

  const { salt, hash } = await hashPasswordClient(params.password);
  const profile = buildFallbackProfile({
    uid,
    email,
    displayName: params.displayName,
    phone: params.phone,
  });
  const cleanRef = (params.referralCode || '').trim().toUpperCase();
  if (/^[A-Z0-9-]{4,24}$/.test(cleanRef) && cleanRef !== profile.referralCode) {
    profile.referredByCode = cleanRef;
  }

  accounts[email] = { passwordSalt: salt, passwordHash: hash, user: profile };
  writeStaticAccounts(accounts);
  try {
    localStorage.setItem(STATIC_SESSION_KEY, email);
  } catch {
    // Ignore
  }

  setSessionToken(token);
  return { token, user: profile };
}

async function fallbackLoginStaticHost(params: {
  email: string;
  password: string;
}): Promise<{ token: string; user: UserProfile }> {
  const email = params.email.trim().toLowerCase();
  const accounts = readStaticAccounts();
  const stored = accounts[email];

  // 1. Check verified PBKDF2 local account first
  if (stored) {
    const { hash } = await hashPasswordClient(params.password, stored.passwordSalt);
    if (hash === stored.passwordHash) {
      const token = `static_${stored.user.uid}`;
      try {
        localStorage.setItem(STATIC_SESSION_KEY, email);
      } catch {
        // Ignore
      }
      setSessionToken(token);
      return { token, user: stored.user };
    }
    // Do not return yet: password may have been reset or updated in Firebase Auth on another device
  }

  // 2. Verify against Firebase Auth email/password (supports cross-device accounts & password resets)
  try {
    const cred = await signInWithEmailAndPassword(auth, email, params.password);
    const token = await cred.user.getIdToken();
    const profile = stored
      ? { ...stored.user, uid: cred.user.uid, email }
      : buildFallbackProfile({
          uid: cred.user.uid,
          email,
          displayName: cred.user.displayName || undefined,
        });
    const { salt, hash } = await hashPasswordClient(params.password);
    accounts[email] = { passwordSalt: salt, passwordHash: hash, user: profile };
    writeStaticAccounts(accounts);
    try {
      localStorage.setItem(STATIC_SESSION_KEY, email);
    } catch {
      // Ignore
    }
    setSessionToken(token);
    return { token, user: profile };
  } catch {
    throw new Error('Invalid email or password.');
  }
}

async function postAuthJson(
  endpoint: string,
  payload: Record<string, unknown>,
  fallbackError: string,
  onStaticHost404: () => Promise<{ token: string; user: UserProfile }>,
): Promise<{ token: string; user: UserProfile }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify(payload),
      });
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }
      return onStaticHost404();
    }

    const { parsed, rawText } = await parseJsonSafe<{
      token?: string;
      user?: UserProfile;
      error?: unknown;
      message?: unknown;
      needsPasswordSetup?: boolean;
    }>(res);

    // If deployed on a static-only host (e.g., Vercel without Express), seamlessly use Firebase/client fallback
    if (isStaticHost404(res, rawText, parsed)) {
      return onStaticHost404();
    }

    if (parsed) {
      if (!res.ok) {
        const err = new Error(
          extractErrorMessage(parsed.error ?? parsed.message, fallbackError),
        ) as Error & { needsPasswordSetup?: boolean };
        if (parsed.needsPasswordSetup) {
          err.needsPasswordSetup = true;
        }
        throw err;
      }
      if (!parsed.token || !parsed.user) {
        throw new Error(fallbackError);
      }
      setSessionToken(parsed.token);
      return { token: parsed.token, user: parsed.user };
    }

    if (attempt === 0 && [500, 502, 503, 504].includes(res.status)) {
      await new Promise((r) => setTimeout(r, 900));
      continue;
    }

    break;
  }

  throw new Error(
    'The server is waking up and could not complete your request yet. Please try again in a moment.',
  );
}

export const signInWithGoogle = () =>
  isSupabaseConfigured ? supabaseSignInWithGoogle() : signInWithPopup(auth, googleAuthProvider);

const PENDING_REF_KEY = 'avx_pending_ref';

export function getPendingReferralCode(): string | null {
  try {
    const raw = (localStorage.getItem(PENDING_REF_KEY) || '').trim().toUpperCase();
    return /^[A-Z0-9-]{4,24}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function setPendingReferralCode(code: string): void {
  const clean = code.trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,24}$/.test(clean)) return;
  try {
    localStorage.setItem(PENDING_REF_KEY, clean);
  } catch {
    // Ignore storage errors
  }
}

export function clearPendingReferralCode(): void {
  try {
    localStorage.removeItem(PENDING_REF_KEY);
  } catch {
    // Ignore storage errors
  }
}

export async function registerWithEmail(params: {
  email: string;
  password: string;
  displayName?: string;
  phone?: string;
  referralCode?: string;
}): Promise<{ token: string; user: UserProfile }> {
  const pendingRef = params.referralCode || getPendingReferralCode() || undefined;
  const normalized = {
    ...params,
    email: params.email.trim().toLowerCase(),
    ...(pendingRef ? { referralCode: pendingRef } : {}),
  };
  if (isSupabaseConfigured) {
    try {
      // Try server route first (auto-confirms email when SUPABASE_SERVICE_ROLE_KEY is set on Vercel)
      const serverResult = await postAuthJson(
        '/api/auth/register',
        normalized,
        'Registration failed. Please try again.',
        () => supabaseRegister(normalized),
      );
      setSessionToken(serverResult.token);
      if (pendingRef) clearPendingReferralCode();
      return serverResult;
    } catch {
      const result = await supabaseRegister(normalized);
      setSessionToken(result.token);
      if (pendingRef) clearPendingReferralCode();
      return result;
    }
  }
  const result = await postAuthJson(
    '/api/auth/register',
    normalized,
    'Registration failed. Please try again.',
    () => fallbackRegisterStaticHost(normalized),
  );
  if (pendingRef) clearPendingReferralCode();
  saveActiveUserSnapshot(result.user);
  return result;
}

export async function loginWithEmail(params: {
  email: string;
  password: string;
  rememberMe?: boolean;
}): Promise<{ token: string; user: UserProfile }> {
  const email = params.email.trim().toLowerCase();
  const persistSession = params.rememberMe !== false;

  const finalizeUser = (res: { token: string; user: UserProfile }) => {
    const savedWallet = getAccountWalletRecord(res.user.email || res.user.uid);
    const hydratedUser =
      savedWallet &&
      ((res.user.demoBalance === 10000 && res.user.sandboxCashBalance === 0) || savedWallet.dirty)
        ? {
            ...res.user,
            demoBalance: savedWallet.demoBalance,
            sandboxCashBalance: Math.max(res.user.sandboxCashBalance, savedWallet.sandboxCashBalance),
          }
        : res.user;
    setSessionToken(res.token, persistSession, hydratedUser.email);
    saveActiveUserSnapshot(hydratedUser, { persist: persistSession });
    if (!persistSession) {
      rememberLoginProfile(hydratedUser);
    }
    return { token: res.token, user: hydratedUser };
  };

  if (isSupabaseConfigured) {
    try {
      const result = await supabaseLogin({ email, password: params.password });
      // Best-effort sync HttpOnly server session cookie alongside Supabase Bearer JWT
      fetch('/api/auth/firebase-login', {
        method: 'POST',
        credentials: 'include',
        headers: {
          Authorization: `Bearer ${result.token}`,
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: '{}',
      }).catch(() => undefined);
      return finalizeUser(result);
    } catch (sbErr) {
      const msg = sbErr instanceof Error ? sbErr.message : '';
      // If Supabase specifically says email is unconfirmed, surface that immediately so user can resend confirmation
      if (msg.toLowerCase().includes('email not confirmed')) {
        throw sbErr;
      }
      // Otherwise try server /api/auth/login so the user gets a real server-verified session token
      try {
        const res = await postAuthJson(
          '/api/auth/login',
          { email, password: params.password },
          'Sign in failed. Please check your credentials.',
          () => fallbackLoginStaticHost({ email, password: params.password }),
        );
        return finalizeUser(res);
      } catch (srvErr) {
        if ((srvErr as { needsPasswordSetup?: boolean })?.needsPasswordSetup) {
          throw srvErr;
        }
        throw sbErr;
      }
    }
  }

  try {
    const res = await postAuthJson(
      '/api/auth/login',
      { email, password: params.password },
      'Sign in failed. Please check your credentials.',
      () => fallbackLoginStaticHost({ email, password: params.password }),
    );
    return finalizeUser(res);
  } catch (serverErr) {
    // If the user's account was created in Firebase Auth (e.g. from another deployment), verify via Firebase and sync session
    try {
      const cred = await signInWithEmailAndPassword(auth, email, params.password);
      const idToken = await cred.user.getIdToken();
      const syncRes = await fetch('/api/auth/firebase-login', {
        method: 'POST',
        credentials: 'include',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: '{}',
      });
      const { parsed, rawText } = await parseJsonSafe<{ token?: string; user?: UserProfile }>(syncRes);
      if (isStaticHost404(syncRes, rawText, parsed as Record<string, unknown> | null)) {
        const fallbackRes = await fallbackLoginStaticHost({ email, password: params.password });
        return finalizeUser(fallbackRes);
      }
      if (syncRes.ok && parsed?.token && parsed?.user) {
        const savedWallet = getAccountWalletRecord(parsed.user.email);
        const hydratedUser = savedWallet
          ? {
              ...parsed.user,
              demoBalance: parsed.user.demoBalance ?? savedWallet.demoBalance,
              sandboxCashBalance: parsed.user.sandboxCashBalance ?? savedWallet.sandboxCashBalance,
            }
          : parsed.user;
        return finalizeUser({ token: parsed.token, user: hydratedUser });
      }
    } catch {
      // Firebase Auth also rejected credentials; preserve the original clear server error
    }
    throw serverErr;
  }
}

export async function requestPasswordReset(email: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) {
    throw new Error('Enter your email address first.');
  }
  if (isSupabaseConfigured) {
    await supabaseResetPassword(normalized);
    return `Password reset link sent to ${normalized}. Check your inbox and spam folder.`;
  }
  try {
    await sendPasswordResetEmail(auth, normalized);
    return `Password reset link sent to ${normalized}. Check your inbox and spam folder.`;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/user-not-found') {
      throw new Error('No email/password account found for this address. Try Create Account instead.');
    }
    throw new Error('Unable to send a reset email right now. Please check your email address or contact support.');
  }
}

export async function resendConfirmationEmail(email: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) {
    throw new Error('Enter your email address first.');
  }
  if (isSupabaseConfigured) {
    await supabaseResendConfirmation(normalized);
    return `Confirmation email re-sent to ${normalized}. Open the link in your inbox, then sign in.`;
  }
  return 'Your account does not require email confirmation.';
}

export async function logOut(): Promise<void> {
  const activeSnap = loadActiveUserSnapshot();
  clearSessionToken(activeSnap?.email);
  saveActiveUserSnapshot(null);
  if (isSupabaseConfigured) {
    await supabaseSignOut();
  }
  try {
    localStorage.removeItem(STATIC_SESSION_KEY);
  } catch {
    // Ignore
  }
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
  } catch {
    // Ignore network error on logout cookie clear
  }
  try {
    await signOut(auth);
  } catch {
    // Ignore if user signed in via email/password only
  }
}

async function waitForFirebaseAuthBrief(): Promise<void> {
  try {
    await Promise.race([
      auth.authStateReady(),
      new Promise<void>((resolve) => setTimeout(resolve, 1000)),
    ]);
  } catch {
    // Never let Firebase iframe storage issues block API calls
  }
}

async function resolveBearerToken(forceRefresh = false): Promise<string | null> {
  if (isSupabaseConfigured) {
    const sbToken = forceRefresh
      ? await refreshSupabaseAccessToken()
      : await getSupabaseAccessToken();
    if (sbToken) {
      memorySessionToken = sbToken;
      return sbToken;
    }
  }

  if (!forceRefresh && memorySessionToken && !memorySessionToken.startsWith('static_')) {
    return memorySessionToken;
  }

  await waitForFirebaseAuthBrief();
  const fbUser = auth.currentUser;
  if (fbUser) {
    try {
      const idToken = await fbUser.getIdToken(forceRefresh);
      if (idToken) {
        memorySessionToken = idToken;
        return idToken;
      }
    } catch {
      // Fallback to HttpOnly session cookie if present
    }
  }

  return null;
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const buildRequestInit = (token: string | null): RequestInit => {
    const headers = new Headers(init.headers);
    headers.set('X-Requested-With', 'XMLHttpRequest');
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    if (typeof init.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return { ...init, credentials: 'include', headers };
  };

  const isGet = !init.method || init.method.toUpperCase() === 'GET';
  const fetchWithBriefRetry = async (token: string | null): Promise<Response> => {
    try {
      return await fetch(input, buildRequestInit(token));
    } catch (err) {
      if (!isGet) throw err;
      await new Promise((resolve) => setTimeout(resolve, 600));
      return fetch(input, buildRequestInit(token));
    }
  };

  const initialToken = await resolveBearerToken(false);
  const res = await fetchWithBriefRetry(initialToken);

  // If server returned 401, force-refresh Supabase/Firebase token once and retry
  if (res.status === 401) {
    const refreshedToken = await resolveBearerToken(true);
    if (refreshedToken && refreshedToken !== initialToken) {
      return fetchWithBriefRetry(refreshedToken);
    }
  }

  return res;
}
