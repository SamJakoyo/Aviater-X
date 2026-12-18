import type { UserProfile } from '../types.ts';

const ACCOUNT_WALLETS_KEY = 'avx_account_wallets_v2';
const SAVED_PROFILES_KEY = 'avx_saved_login_profiles_v1';
const LAST_LOGIN_EMAIL_KEY = 'avx_last_login_email_v1';
const ACTIVE_USER_SNAPSHOT_KEY = 'avx_last_active_user_v1';

export interface AccountWalletRecord {
  uid: string;
  email: string;
  demoBalance: number;
  sandboxCashBalance: number;
  preferredMode: 'DEMO' | 'SANDBOX_CASH';
  slot1Stake?: number;
  slot2Stake?: number;
  updatedAt: number;
}

export interface SavedLoginProfile {
  email: string;
  displayName: string;
  phone: string | null;
  lastLoginAt: string;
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
  overrides?: Partial<Pick<AccountWalletRecord, 'preferredMode' | 'slot1Stake' | 'slot2Stake'>>,
): AccountWalletRecord {
  const map = readWalletMap();
  const key = normalizeEmail(user.email || user.uid);
  const existing = map[key];
  const next: AccountWalletRecord = {
    uid: user.uid,
    email: normalizeEmail(user.email),
    demoBalance: Math.max(0, Number(Number(user.demoBalance ?? existing?.demoBalance ?? 50000).toFixed(2))),
    sandboxCashBalance: Math.max(
      0,
      Number(Number(user.sandboxCashBalance ?? existing?.sandboxCashBalance ?? 0).toFixed(2)),
    ),
    preferredMode: overrides?.preferredMode ?? existing?.preferredMode ?? 'DEMO',
    slot1Stake: overrides?.slot1Stake ?? existing?.slot1Stake,
    slot2Stake: overrides?.slot2Stake ?? existing?.slot2Stake,
    updatedAt: Date.now(),
  };
  map[key] = next;
  writeWalletMap(map);
  return next;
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
    demoBalance: 50000,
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

export function saveActiveUserSnapshot(user: UserProfile | null): void {
  try {
    if (!user) {
      localStorage.removeItem(ACTIVE_USER_SNAPSHOT_KEY);
      return;
    }
    localStorage.setItem(ACTIVE_USER_SNAPSHOT_KEY, JSON.stringify(user));
    saveAccountWalletSnapshot(user);
    rememberLoginProfile(user);
  } catch {
    // Ignore storage errors
  }
}

export function loadActiveUserSnapshot(): UserProfile | null {
  try {
    const raw = localStorage.getItem(ACTIVE_USER_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserProfile;
    if (!parsed?.uid || !parsed?.email) return null;
    const wallet = getAccountWalletRecord(parsed.email);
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
