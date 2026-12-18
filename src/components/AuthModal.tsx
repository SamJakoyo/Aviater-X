import { useState, useEffect } from 'react';
import { X, Mail, Lock, User, Phone, Loader2, AlertCircle, CheckCircle2, Eye, EyeOff, FileText } from 'lucide-react';
import {
  loginWithEmail,
  registerWithEmail,
  requestPasswordReset,
  resendConfirmationEmail,
} from '../lib/firebase.ts';
import {
  getLastLoginEmail,
  getSavedLoginProfiles,
  removeSavedLoginProfile,
  type SavedLoginProfile,
} from '../lib/accountPersistence.ts';
import { WEBSITE_TERMS_SECTIONS } from '../lib/termsAndRules.ts';
import type { UserProfile } from '../types.ts';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (authenticatedUser?: UserProfile) => Promise<void>;
}

export default function AuthModal({ open, onClose, onAuthenticated }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [email, setEmail] = useState(() => getLastLoginEmail());
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [savedProfiles, setSavedProfiles] = useState<SavedLoginProfile[]>(() =>
    getSavedLoginProfiles(),
  );
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsPasswordSetup, setNeedsPasswordSetup] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [acceptedTerms, setAcceptedTerms] = useState(() => {
    try {
      return Boolean(localStorage.getItem('avx_terms_accepted_at'));
    } catch {
      return false;
    }
  });
  const [termsHighlight, setTermsHighlight] = useState(false);
  const [showTerms, setShowTerms] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSavedProfiles(getSavedLoginProfiles());
    const lastEmail = getLastLoginEmail();
    if (lastEmail && !email) {
      setEmail(lastEmail);
    }
  }, [open, email]);

  if (!open) return null;

  const needsEmailConfirmation = Boolean(
    error && error.toLowerCase().includes('email not confirmed'),
  );

  const handleActivateLegacyPassword = async () => {
    setError(null);
    setInfo(null);
    if (!acceptedTerms) {
      setTermsHighlight(true);
      setError('Please accept the Website Terms & Conditions and confirm you are 18+ to continue.');
      return;
    }
    setLoading(true);
    try {
      const result = await registerWithEmail({
        email: email.trim().toLowerCase(),
        password,
      });
      localStorage.setItem('avx_terms_accepted_at', new Date().toISOString());
      setNeedsPasswordSetup(false);
      await onAuthenticated(result.user);
      setPassword('');
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to activate password.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendConfirmation = async () => {
    setError(null);
    setInfo(null);
    setResending(true);
    try {
      const msg = await resendConfirmationEmail(email);
      setInfo(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resend confirmation email.');
    } finally {
      setResending(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setNeedsPasswordSetup(false);
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }

    if (mode === 'reset') {
      setLoading(true);
      try {
        const msg = await requestPasswordReset(trimmedEmail);
        setInfo(msg);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unable to send reset email.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    if (!acceptedTerms) {
      setTermsHighlight(true);
      setError('Please accept the Website Terms & Conditions and confirm you are 18+ to continue.');
      return;
    }

    setTermsHighlight(false);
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
              rememberMe,
            });
      localStorage.setItem('avx_terms_accepted_at', new Date().toISOString());
      setSavedProfiles(getSavedLoginProfiles());
      await onAuthenticated(result.user);
      setPassword('');
      onClose();
    } catch (err: unknown) {
      const typedErr = err as Error & { needsPasswordSetup?: boolean };
      if (typedErr?.needsPasswordSetup) {
        setNeedsPasswordSetup(true);
      }
      setError(err instanceof Error ? err.message : 'Authentication failed. Please try again.');
    } finally {
      setLoading(false);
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
              {mode === 'login'
                ? 'Sign in to your player account'
                : mode === 'register'
                  ? 'Create your player account'
                  : 'Reset your account password'}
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
                setInfo(null);
                setNeedsPasswordSetup(false);
              }}
              className={`py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                mode === 'login' || mode === 'reset'
                  ? 'bg-[#F12E3B] text-white'
                  : 'text-[#9299A6] hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
                setInfo(null);
                setNeedsPasswordSetup(false);
              }}
              className={`py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                mode === 'register' ? 'bg-[#F12E3B] text-white' : 'text-[#9299A6] hover:text-white'
              }`}
            >
              Create Account
            </button>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-[#F12E3B]/15 border border-[#F12E3B]/40 text-xs text-white space-y-2.5">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-[#F12E3B] shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              {needsPasswordSetup && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleActivateLegacyPassword}
                  className="w-full py-2 rounded-md bg-[#28A909] hover:brightness-110 text-white text-xs font-bold cursor-pointer"
                >
                  Activate Password &amp; Sign In
                </button>
              )}
              {needsEmailConfirmation && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    disabled={resending}
                    onClick={handleResendConfirmation}
                    className="text-xs font-semibold text-[#F12E3B] underline hover:text-white cursor-pointer"
                  >
                    {resending ? 'Sending...' : 'Resend confirmation email'}
                  </button>
                  <p className="text-[11px] text-[#C5CAD3]">
                    Tip: In Supabase Dashboard → Authentication → Providers → Email, turning off &ldquo;Confirm email&rdquo; enables instant sign-in.
                  </p>
                </div>
              )}
            </div>
          )}

          {info && (
            <div className="p-3 rounded-lg bg-[#16A34A]/15 border border-[#16A34A]/40 text-xs text-white flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#28A909] shrink-0 mt-0.5" />
              <span>{info}</span>
            </div>
          )}

          {mode === 'login' && savedProfiles.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-[#9299A6]">Saved Accounts on This Device</div>
              <div className="flex flex-wrap gap-1.5">
                {savedProfiles.map((prof) => {
                  const selected = email.trim().toLowerCase() === prof.email.toLowerCase();
                  return (
                    <div
                      key={prof.email}
                      className={`inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg border text-xs transition-colors ${
                        selected
                          ? 'bg-[#F12E3B]/15 border-[#F12E3B]/60 text-white'
                          : 'bg-[#080A10] border-white/10 text-[#C5CAD3] hover:border-white/25'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setEmail(prof.email);
                          setError(null);
                        }}
                        className="flex items-center gap-1.5 cursor-pointer"
                      >
                        <span className="w-4 h-4 rounded-full bg-[#F12E3B]/80 text-[10px] font-bold text-white flex items-center justify-center shrink-0">
                          {prof.displayName.charAt(0).toUpperCase()}
                        </span>
                        <span className="max-w-[160px] truncate">{prof.email}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSavedProfiles(removeSavedLoginProfile(prof.email))}
                        className="p-0.5 text-[#9299A6] hover:text-white cursor-pointer"
                        title={`Remove ${prof.email}`}
                        aria-label={`Remove saved account ${prof.email}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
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
                  name="email"
                  required
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full pl-9 pr-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-lg text-sm text-white focus:outline-none focus:border-[#F12E3B]"
                />
              </div>
            </div>

            {mode !== 'reset' && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-medium text-[#C5CAD3]">Password</label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => {
                        setMode('reset');
                        setError(null);
                        setInfo(null);
                      }}
                      className="text-[11px] text-[#9299A6] hover:text-white underline cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#9299A6] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    name="password"
                    required
                    minLength={6}
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    className="w-full pl-9 pr-10 py-2.5 bg-[#080A10] border border-white/15 rounded-lg text-sm text-white focus:outline-none focus:border-[#F12E3B]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#9299A6] hover:text-white cursor-pointer"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            {mode === 'login' && (
              <label className="flex items-center gap-2 text-xs text-[#C5CAD3] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="h-4 w-4 rounded border-white/25 bg-[#111522] accent-[#28A909] cursor-pointer"
                />
                <span>Keep me signed in and remember this account on this device</span>
              </label>
            )}

            {mode !== 'reset' && (
              <div
                className={`p-3 rounded-lg bg-[#080A10] border transition-colors ${
                  termsHighlight && !acceptedTerms
                    ? 'border-[#F12E3B]'
                    : 'border-white/10'
                }`}
              >
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={acceptedTerms}
                    onChange={(e) => {
                      setAcceptedTerms(e.target.checked);
                      if (e.target.checked) setTermsHighlight(false);
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-white/25 bg-[#111522] accent-[#F12E3B] cursor-pointer shrink-0"
                  />
                  <span className="text-xs text-[#C5CAD3] leading-relaxed">
                    I confirm I am 18+ and accept the{' '}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        setShowTerms(true);
                      }}
                      className="text-white font-semibold underline hover:text-[#F12E3B] cursor-pointer"
                    >
                      Website Terms &amp; Conditions
                    </button>{' '}
                    and Platform Rules &amp; Regulations.
                  </span>
                </label>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-lg bg-gradient-to-r from-[#F12E3B] to-[#C81928] hover:brightness-110 disabled:opacity-60 text-white text-sm font-bold transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {mode === 'login'
                  ? 'Sign In'
                  : mode === 'register'
                    ? 'Create Account'
                    : 'Send Password Reset Link'}
              </span>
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
                      setInfo(null);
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
                      setInfo(null);
                    }}
                    className="text-white underline hover:text-[#F12E3B] cursor-pointer"
                  >
                    Sign in instead
                  </button>
                </>
              )}
            </p>
          </form>
        </div>
      </div>

      {showTerms && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/85">
          <div className="w-full max-w-lg max-h-[82vh] bg-[#111522] border border-white/15 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-[#F12E3B]" />
                <h3 className="font-display font-bold text-base text-white">
                  Website Terms &amp; Conditions
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowTerms(false)}
                className="p-1.5 text-[#9299A6] hover:text-white rounded-lg cursor-pointer"
                aria-label="Close Terms and Conditions"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto space-y-4 text-xs sm:text-sm text-[#C5CAD3] leading-relaxed">
              {WEBSITE_TERMS_SECTIONS.map((sec) => (
                <div key={sec.heading} className="space-y-1">
                  <div className="font-semibold text-white">{sec.heading}</div>
                  <p className="text-[#9299A6]">{sec.body}</p>
                </div>
              ))}
            </div>
            <div className="px-6 py-4 border-t border-white/10 flex items-center justify-end gap-3 bg-[#0C101B]">
              <button
                type="button"
                onClick={() => setShowTerms(false)}
                className="px-4 py-2 rounded-lg border border-white/15 text-xs font-semibold text-[#C5CAD3] hover:text-white cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  setAcceptedTerms(true);
                  setTermsHighlight(false);
                  setShowTerms(false);
                }}
                className="px-5 py-2 rounded-lg bg-[#F12E3B] hover:brightness-110 text-xs font-bold text-white cursor-pointer"
              >
                Accept Terms &amp; Continue
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
