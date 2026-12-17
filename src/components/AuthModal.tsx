import { useState } from 'react';
import { X, Mail, Lock, User, Phone, Loader2, AlertCircle } from 'lucide-react';
import { loginWithEmail, registerWithEmail, signInWithGoogle } from '../lib/firebase.ts';
import type { UserProfile } from '../types.ts';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (authenticatedUser?: UserProfile) => Promise<void>;
}

export default function AuthModal({ open, onClose, onAuthenticated }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    setLoading(true);
    try {
      const result =
        mode === 'register'
          ? await registerWithEmail({
              email: trimmedEmail,
              password,
              displayName: displayName.trim() || undefined,
              phone: phone.trim() || undefined,
            })
          : await loginWithEmail({
              email: trimmedEmail,
              password,
            });
      await onAuthenticated(result.user);
      setPassword('');
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Authentication failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      await signInWithGoogle();
      await onAuthenticated();
      onClose();
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-blocked' || code === 'auth/popup-closed-by-user') {
        setError(
          'Google sign-in popup was blocked or closed. You can sign in right above with your email and password.',
        );
      } else if (code === 'auth/unauthorized-domain' || code === 'auth/operation-not-allowed') {
        setError(
          'Google popup sign-in is unavailable in this preview window. Please use Email & Password above to sign in immediately.',
        );
      } else {
        setError(
          'Could not complete Google sign-in here. Please use Email & Password above instead.',
        );
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
      <div className="w-full max-w-md bg-[#111522] border border-white/15 rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div>
            <h2 className="font-display font-bold italic text-xl text-white">
              AVIATOR<span className="text-[#F12E3B] ml-0.5">X</span>
            </h2>
            <p className="text-xs text-[#9299A6] mt-0.5">
              {mode === 'login' ? 'Sign in to your player account' : 'Create your player account'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-[#9299A6] hover:text-white rounded-lg cursor-pointer"
            aria-label="Close sign in dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Mode Switcher */}
          <div className="grid grid-cols-2 p-1 rounded-xl bg-[#080A10] border border-white/10">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                mode === 'login' ? 'bg-[#F12E3B] text-white' : 'text-[#9299A6] hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                mode === 'register' ? 'bg-[#F12E3B] text-white' : 'text-[#9299A6] hover:text-white'
              }`}
            >
              Create Account
            </button>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-[#F12E3B]/15 border border-[#F12E3B]/40 text-xs text-white flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-[#F12E3B] shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === 'register' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-[#C5CAD3] mb-1">
                    Full Name / Username
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-[#9299A6] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="e.g. Captain Sam"
                      className="w-full pl-9 pr-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-lg text-sm text-white focus:outline-none focus:border-[#F12E3B]"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#C5CAD3] mb-1">
                    M-PESA Phone (optional)
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-[#9299A6] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="0712345678"
                      className="w-full pl-9 pr-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-lg text-sm text-white font-mono focus:outline-none focus:border-[#F12E3B]"
                    />
                  </div>
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-medium text-[#C5CAD3] mb-1">Email Address</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#9299A6] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full pl-9 pr-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-lg text-sm text-white focus:outline-none focus:border-[#F12E3B]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#C5CAD3] mb-1">Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#9299A6] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full pl-9 pr-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-lg text-sm text-white focus:outline-none focus:border-[#F12E3B]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-lg bg-gradient-to-r from-[#F12E3B] to-[#C81928] hover:brightness-110 disabled:opacity-60 text-white text-sm font-bold transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{mode === 'login' ? 'Sign In' : 'Create Account'}</span>
            </button>
            <p className="text-center text-xs text-[#9299A6]">
              {mode === 'login' ? (
                <>
                  First time here?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('register');
                      setError(null);
                    }}
                    className="text-white underline hover:text-[#F12E3B] cursor-pointer"
                  >
                    Create an account
                  </button>
                </>
              ) : (
                <>
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setError(null);
                    }}
                    className="text-white underline hover:text-[#F12E3B] cursor-pointer"
                  >
                    Sign in instead
                  </button>
                </>
              )}
            </p>
          </form>

          <div className="flex items-center gap-3 text-[11px] text-[#9299A6]">
            <div className="flex-1 h-px bg-white/10" />
            <span>OR</span>
            <div className="flex-1 h-px bg-white/10" />
          </div>

          <button
            type="button"
            disabled={googleLoading}
            onClick={handleGoogle}
            className="w-full py-2.5 rounded-lg bg-[#080A10] hover:bg-white/5 border border-white/15 text-sm font-medium text-white transition-colors flex items-center justify-center gap-2.5 cursor-pointer"
          >
            {googleLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#EA4335"
                  d="M12 5.04c1.9 0 3.62.66 4.96 1.94l3.72-3.72C18.42 1.19 15.48 0 12 0 7.31 0 3.25 2.69 1.28 6.61l4.33 3.36C6.64 6.99 9.1 5.04 12 5.04z"
                />
                <path
                  fill="#4285F4"
                  d="M23.49 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.45c-.28 1.49-1.12 2.75-2.38 3.6l3.7 2.87c2.16-1.99 3.72-4.93 3.72-8.68z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.61 14.03a7.17 7.17 0 0 1 0-4.06L1.28 6.61a12 12 0 0 0 0 10.78l4.33-3.36z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.96-1.07 7.95-2.91l-3.7-2.87c-1.08.72-2.46 1.15-4.25 1.15-2.9 0-5.36-1.95-6.39-4.64l-4.33 3.36C3.25 21.31 7.31 24 12 24z"
                />
              </svg>
            )}
            <span>Continue with Google</span>
          </button>
        </div>
      </div>
    </div>
  );
}
