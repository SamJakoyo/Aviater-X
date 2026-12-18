import type { NavView, UserProfile } from '../types.ts';

const ACCOUNT_WALLETS_KEY = 'avx_account_wallets_v2';
const SAVED_PROFILES_KEY = 'avx_saved_login_profiles_v1';
const LAST_LOGIN_EMAIL_KEY = 'avx_last_login_email_v1';
const ACTIVE_USER_SNAPSHOT_KEY = 'avx_last_active_user_v1';
const ACTIVE_SESSION_USER_KEY = 'avx_session_active_user_v1';
const ACCOUNT_TOKENS_KEY = 'avx_account_tokens_v1';
const ACTIVE_VIEW_KEY = 'avx_active_view_v1';

export interface AccountWalletRecord {
  uid: string;
  email: string;
  demoBalance: number;
  sandboxCashBalance: number;
  preferredMode: 'DEMO' | 'SANDBOX_CASH';
  slot1Stake?: number;
  slot2Stake?: number;
  updatedAt: number;
  lastServerSyncAt?: number;
  dirty?: boolean;
}

export interface SavedLoginProfile {
  email: string;
  displayName: string;
  phone: string | null;
  lastLoginAt: string;
}

interface StoredAccountTokenEntry {
  token: string;
  savedAt: number;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function readWalletMap(): Record<string, AccountWalletRecord> {
  try {
    const raw = localStorage.getItem(ACCOUNT_WALLETS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, AccountWalletRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeWalletMap(map: Record<string, AccountWalletRecord>): void {
  try {
    localStorage.setItem(ACCOUNT_WALLETS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function getAccountWalletRecord(emailOrUid: string): AccountWalletRecord | null {
  if (!emailOrUid) return null;
  const map = readWalletMap();
  const key = normalizeEmail(emailOrUid);
  if (map[key]) return map[key];
  const byUid = Object.values(map).find((r) => r.uid === emailOrUid);
  return byUid ?? null;
}

export function saveAccountWalletSnapshot(
  user: Pick<UserProfile, 'uid' | 'email' | 'demoBalance' | 'sandboxCashBalance'>,
  overrides?: Partial<
    Pick<
      AccountWalletRecord,
      'preferredMode' | 'slot1Stake' | 'slot2Stake' | 'dirty' | 'lastServerSyncAt'
    >
  >,
): AccountWalletRecord {
  const map = readWalletMap();
  const key = normalizeEmail(user.email || user.uid);
  const existing = map[key];
  const next: AccountWalletRecord = {
    uid: user.uid || existing?.uid || key,
    email: normalizeEmail(user.email || existing?.email || key),
    demoBalance: Math.max(0, Number(Number(user.demoBalance ?? existing?.demoBalance ?? 10000).toFixed(2))),
    sandboxCashBalance: Math.max(
      0,
      Number(Number(user.sandboxCashBalance ?? existing?.sandboxCashBalance ?? 0).toFixed(2)),
    ),
    preferredMode: overrides?.preferredMode ?? existing?.preferredMode ?? 'DEMO',
    slot1Stake: overrides?.slot1Stake ?? existing?.slot1Stake,
    slot2Stake: overrides?.slot2Stake ?? existing?.slot2Stake,
    updatedAt: Date.now(),
    lastServerSyncAt: overrides?.lastServerSyncAt ?? existing?.lastServerSyncAt,
    dirty: overrides?.dirty ?? existing?.dirty ?? false,
  };
  map[key] = next;
  writeWalletMap(map);
  return next;
}

/**
 * Reconciles a user profile returned from the server with that account's locally saved wallet.
 * - When `authoritative` is true (Supabase / PostgreSQL / Cloud SQL), trusts server balances
 *   unless a local bet/deposit mutation occurred within the last 4 seconds and is still syncing.
 * - When `authoritative` is false (ephemeral serverless memory / static fallback), preserves
 *   the account's saved demo & real balances from localStorage so page refreshes never wipe them.
 */
export function reconcileUserWithLocalWallet(
  serverUser: UserProfile,
  options: { authoritative?: boolean } = {},
): UserProfile {
  const existing = getAccountWalletRecord(serverUser.email || serverUser.uid);
  const now = Date.now();
  const hasVeryRecentLocalMutation = Boolean(
    existing?.dirty && existing.updatedAt && now - existing.updatedAt < 4500,
  );

  if (options.authoritative) {
    if (hasVeryRecentLocalMutation && existing) {
      return {
        ...serverUser,
        demoBalance: existing.demoBalance,
        sandboxCashBalance: existing.sandboxCashBalance,
      };
    }
    const merged: UserProfile = {
      ...serverUser,
      demoBalance: Math.max(0, Number(Number(serverUser.demoBalance ?? 10000).toFixed(2))),
      sandboxCashBalance: Math.max(0, Number(Number(serverUser.sandboxCashBalance ?? 0).toFixed(2))),
    };
    saveAccountWalletSnapshot(merged, { dirty: false, lastServerSyncAt: now });
    return merged;
  }

  // Non-authoritative (ephemeral serverless memory): never let cold-start defaults overwrite saved account funds
  if (existing) {
    const serverDemo = Number(serverUser.demoBalance ?? 10000);
    const serverReal = Number(serverUser.sandboxCashBalance ?? 0);
    const isLikelyDefaultServer = serverDemo === 10000 && serverReal === 0;
    const demoBalance =
      existing.dirty || isLikelyDefaultServer ? existing.demoBalance : serverDemo;
    const sandboxCashBalance =
      existing.dirty || (serverReal === 0 && existing.sandboxCashBalance > 0)
        ? existing.sandboxCashBalance
        : Math.max(serverReal, existing.sandboxCashBalance);

    const hydrated: UserProfile = {
      ...serverUser,
      demoBalance: Math.max(0, Number(demoBalance.toFixed(2))),
      sandboxCashBalance: Math.max(0, Number(sandboxCashBalance.toFixed(2))),
    };
    saveAccountWalletSnapshot(hydrated, { dirty: existing.dirty });
    return hydrated;
  }

  saveAccountWalletSnapshot(serverUser, { dirty: false });
  return serverUser;
}

export function updateAccountPreferences(
  emailOrUid: string,
  patch: Partial<Pick<AccountWalletRecord, 'preferredMode' | 'slot1Stake' | 'slot2Stake'>>,
): void {
  if (!emailOrUid) return;
  const map = readWalletMap();
  const key = normalizeEmail(emailOrUid);
  const existing = map[key] || {
    uid: emailOrUid,
    email: key,
    demoBalance: 10000,
    sandboxCashBalance: 0,
    preferredMode: 'DEMO' as const,
    updatedAt: Date.now(),
  };
  map[key] = {
    ...existing,
    ...patch,
    updatedAt: Date.now(),
  };
  writeWalletMap(map);
}

/**
 * Remember non-sensitive login identity (email, displayName, phone) for fast sign-in.
 * Passwords are NEVER stored in localStorage.
 */
export function rememberLoginProfile(user: Pick<UserProfile, 'email' | 'displayName' | 'phone'>): void {
  const email = normalizeEmail(user.email);
  if (!email) return;
  try {
    localStorage.setItem(LAST_LOGIN_EMAIL_KEY, email);
    const existing = getSavedLoginProfiles().filter((p) => normalizeEmail(p.email) !== email);
    const updated: SavedLoginProfile[] = [
      {
        email,
        displayName: user.displayName || email.split('@')[0] || 'Pilot',
        phone: user.phone ?? null,
        lastLoginAt: new Date().toISOString(),
      },
      ...existing,
    ].slice(0, 8);
    localStorage.setItem(SAVED_PROFILES_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
}

export function getSavedLoginProfiles(): SavedLoginProfile[] {
  try {
    const raw = localStorage.getItem(SAVED_PROFILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedLoginProfile[];
    return Array.isArray(parsed) ? parsed.filter((p) => Boolean(p?.email)) : [];
  } catch {
    return [];
  }
}

export function removeSavedLoginProfile(email: string): SavedLoginProfile[] {
  const target = normalizeEmail(email);
  const next = getSavedLoginProfiles().filter((p) => normalizeEmail(p.email) !== target);
  try {
    localStorage.setItem(SAVED_PROFILES_KEY, JSON.stringify(next));
    if (getLastLoginEmail() === target) {
      if (next[0]?.email) {
        localStorage.setItem(LAST_LOGIN_EMAIL_KEY, next[0].email);
      } else {
        localStorage.removeItem(LAST_LOGIN_EMAIL_KEY);
      }
    }
    const tokenMap = readAccountTokenMap();
    if (tokenMap[target]) {
      delete tokenMap[target];
      writeAccountTokenMap(tokenMap);
    }
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function getLastLoginEmail(): string {
  try {
    return (localStorage.getItem(LAST_LOGIN_EMAIL_KEY) || '').trim().toLowerCase();
  } catch {
    return '';
  }
}

function readAccountTokenMap(): Record<string, StoredAccountTokenEntry> {
  try {
    const raw = localStorage.getItem(ACCOUNT_TOKENS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, StoredAccountTokenEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAccountTokenMap(map: Record<string, StoredAccountTokenEntry>): void {
  try {
    localStorage.setItem(ACCOUNT_TOKENS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function saveAccountSessionToken(email: string, token: string): void {
  const key = normalizeEmail(email);
  if (!key || !token || token.startsWith('static_')) return;
  const map = readAccountTokenMap();
  map[key] = { token, savedAt: Date.now() };
  // Keep at most 8 remembered accounts
  const entries = Object.entries(map)
    .sort((a, b) => b[1].savedAt - a[1].savedAt)
    .slice(0, 8);
  writeAccountTokenMap(Object.fromEntries(entries));
}

export function getAccountSessionToken(email: string): string | null {
  const key = normalizeEmail(email);
  if (!key) return null;
  const entry = readAccountTokenMap()[key];
  if (!entry?.token) return null;
  // Drop tokens older than 7 days
  if (Date.now() - entry.savedAt > 7 * 24 * 60 * 60 * 1000) return null;
  return entry.token;
}

export function clearAccountSessionToken(email?: string): void {
  if (!email) return;
  const key = normalizeEmail(email);
  const map = readAccountTokenMap();
  if (map[key]) {
    delete map[key];
    writeAccountTokenMap(map);
  }
}

export function saveActiveUserSnapshot(
  user: UserProfile | null,
  options?: { persist?: boolean; dirty?: boolean; lastServerSyncAt?: number },
): void {
  const persist = options?.persist !== false;
  try {
    if (!user) {
      localStorage.removeItem(ACTIVE_USER_SNAPSHOT_KEY);
      sessionStorage.removeItem(ACTIVE_SESSION_USER_KEY);
      return;
    }
    const serialized = JSON.stringify(user);
    sessionStorage.setItem(ACTIVE_SESSION_USER_KEY, serialized);
    if (persist) {
      localStorage.setItem(ACTIVE_USER_SNAPSHOT_KEY, serialized);
    } else {
      localStorage.removeItem(ACTIVE_USER_SNAPSHOT_KEY);
    }
    saveAccountWalletSnapshot(user, {
      dirty: options?.dirty,
      lastServerSyncAt: options?.lastServerSyncAt,
    });
    rememberLoginProfile(user);
  } catch {
    // Ignore storage errors
  }
}

export function loadActiveUserSnapshot(): UserProfile | null {
  try {
    const raw =
      sessionStorage.getItem(ACTIVE_SESSION_USER_KEY) ||
      localStorage.getItem(ACTIVE_USER_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserProfile;
    if (!parsed?.uid || !parsed?.email) return null;
    const wallet = getAccountWalletRecord(parsed.email || parsed.uid);
    if (wallet) {
      return {
        ...parsed,
        demoBalance: wallet.demoBalance,
        sandboxCashBalance: wallet.sandboxCashBalance,
      };
    }
    return parsed;
  } catch {
    return null;
  }
}

const VALID_VIEWS: Set<NavView> = new Set([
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

export function saveActiveView(view: NavView): void {
  try {
    sessionStorage.setItem(ACTIVE_VIEW_KEY, view);
  } catch {
    // Ignore
  }
}

export function loadActiveView(defaultView: NavView = 'home'): NavView {
  try {
    const saved = sessionStorage.getItem(ACTIVE_VIEW_KEY) as NavView | null;
    return saved && VALID_VIEWS.has(saved) ? saved : defaultView;
  } catch {
    return defaultView;
  }
}

export function subscribeCrossTabAccountSync(
  onSync: (updatedUser: UserProfile | null) => void,
): () => void {
  const handleStorage = (ev: StorageEvent) => {
    if (
      ev.key === ACTIVE_USER_SNAPSHOT_KEY ||
      ev.key === ACCOUNT_WALLETS_KEY ||
      ev.key === 'avx_session_token_v1'
    ) {
      onSync(loadActiveUserSnapshot());
    }
  };
  window.addEventListener('storage', handleStorage);
  return () => window.removeEventListener('storage', handleStorage);
}

