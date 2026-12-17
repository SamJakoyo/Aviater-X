import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { UserProfile } from '../types.ts';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

// In-memory Bearer token for immediate authenticated calls alongside HttpOnly session cookie
let memorySessionToken: string | null = null;

export function setSessionToken(token: string | null) {
  memorySessionToken = token;
}

export function getSessionToken(): string | null {
  return memorySessionToken;
}

export function clearSessionToken() {
  memorySessionToken = null;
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

function extractErrorMessage(errField: unknown, fallback: string): string {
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

async function postAuthJson(
  endpoint: string,
  payload: Record<string, unknown>,
  fallbackError: string,
): Promise<{ token: string; user: UserProfile }> {
  let lastStatus = 0;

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
        await new Promise((r) => setTimeout(r, 900));
        continue;
      }
      throw new Error('Could not reach the server. Please check your connection and try again.');
    }

    lastStatus = res.status;
    const { parsed } = await parseJsonSafe<{
      token?: string;
      user?: UserProfile;
      error?: unknown;
      message?: unknown;
    }>(res);

    if (parsed) {
      if (!res.ok) {
        const extracted = extractErrorMessage(parsed.error ?? parsed.message, fallbackError);
        if (
          res.status === 404 &&
          (extracted.toLowerCase().includes('page could not be found') ||
            extracted.toLowerCase().includes('not_found'))
        ) {
          throw new Error(
            'Backend API not found on this host (404). Please open the live AI Studio / Cloud Run full-stack URL instead of a static-only deployment.',
          );
        }
        throw new Error(extracted);
      }
      if (!parsed.token || !parsed.user) {
        throw new Error(fallbackError);
      }
      setSessionToken(parsed.token);
      return { token: parsed.token, user: parsed.user };
    }

    // Non-JSON response (e.g., gateway wake-up, 404/502/503 proxy page) -> retry once
    if (attempt === 0 && [404, 500, 502, 503, 504].includes(res.status)) {
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }

    break;
  }

  if (lastStatus === 404) {
    throw new Error(
      'Backend API not found on this host (404). Please open the live AI Studio / Cloud Run full-stack URL instead of a static-only deployment.',
    );
  }
  throw new Error(
    'The server is waking up and could not complete your request yet. Please click again in a moment.',
  );
}

export const signInWithGoogle = () => signInWithPopup(auth, googleAuthProvider);

export async function registerWithEmail(params: {
  email: string;
  password: string;
  displayName?: string;
  phone?: string;
}): Promise<{ token: string; user: UserProfile }> {
  return postAuthJson('/api/auth/register', params, 'Registration failed. Please try again.');
}

export async function loginWithEmail(params: {
  email: string;
  password: string;
}): Promise<{ token: string; user: UserProfile }> {
  return postAuthJson('/api/auth/login', params, 'Sign in failed. Please check your credentials.');
}

export async function logOut(): Promise<void> {
  clearSessionToken();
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

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');

  if (memorySessionToken) {
    headers.set('Authorization', `Bearer ${memorySessionToken}`);
  } else {
    await waitForFirebaseAuthBrief();
    const user = auth.currentUser;
    if (user) {
      try {
        const token = await user.getIdToken();
        headers.set('Authorization', `Bearer ${token}`);
      } catch {
        // Fallback to HttpOnly session cookie if present
      }
    }
  }

  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, credentials: 'include', headers });
}
