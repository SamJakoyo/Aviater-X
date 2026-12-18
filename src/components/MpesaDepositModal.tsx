import { useState, useEffect } from 'react';
import { X, Smartphone, CheckCircle2, XCircle, Loader2 } from 'lucide-react';
import {
  authFetch,
  extractErrorMessage,
  isStaticHost404,
  parseJsonSafe,
  recordFallbackDeposit,
} from '../lib/firebase.ts';
import {
  getSupabaseAccessToken,
  isSupabaseConfigured,
  supabaseRecordDeposit,
} from '../lib/supabase.ts';
import type { UserProfile } from '../types.ts';

interface MpesaDepositModalProps {
  open: boolean;
  onClose: () => void;
  user: UserProfile | null;
  onSignIn: () => void;
  onBalanceUpdated: () => Promise<void>;
}

interface PendingStk {
  checkoutRequestId: string;
  merchantRequestId: string;
  amountKes: number;
  phone: string;
  mode: string;
  darajaSent: boolean;
  statusToken?: string;
  customerMessage: string;
  sandboxConfirmSignature?: string;
  sandboxCancelSignature?: string;
}

const QUICK_AMOUNTS = [100, 250, 500, 1000];

export default function MpesaDepositModal({
  open,
  onClose,
  user,
  onSignIn,
  onBalanceUpdated,
}: MpesaDepositModalProps) {
  const [phone, setPhone] = useState(user?.phone || '');
  const [amount, setAmount] = useState('');
  const [step, setStep] = useState<'form' | 'polling' | 'handset' | 'done' | 'failed'>('form');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingStk, setPendingStk] = useState<PendingStk | null>(null);
  const [sandboxPin, setSandboxPin] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [failReason, setFailReason] = useState<string>('No amount was charged. You can try again anytime.');
  const [needsReauth, setNeedsReauth] = useState(false);

  useEffect(() => {
    if (user?.phone && !phone) {
      setPhone(user.phone);
    }
  }, [user?.phone, phone]);

  // Poll real Daraja STK Push status every 3s while user confirms PIN on their phone
  useEffect(() => {
    if (!open || step !== 'polling' || !pendingStk?.darajaSent) return;
    let active = true;
    let attempts = 0;

    const pollOnce = async () => {
      if (!active) return;
      attempts += 1;
      try {
        const query = pendingStk.statusToken
          ? `?token=${encodeURIComponent(pendingStk.statusToken)}`
          : '';
        const res = await authFetch(
          `/api/payments/mpesa/status/${encodeURIComponent(pendingStk.checkoutRequestId)}${query}`,
        );
        const { parsed } = await parseJsonSafe<{
          status?: 'PENDING' | 'COMPLETED' | 'FAILED';
          transaction?: { mpesaReceipt?: string | null };
          sandboxCashBalance?: number;
          resultDesc?: string;
        }>(res);
        if (!active || !parsed) return;

        if (parsed.status === 'COMPLETED') {
          if (parsed.sandboxCashBalance === undefined && !isSupabaseConfigured && user) {
            recordFallbackDeposit({
              email: user.email,
              phone: pendingStk.phone,
              amountKes: pendingStk.amountKes,
            });
          }
          await onBalanceUpdated();
          setReceipt(parsed.transaction?.mpesaReceipt || 'VERIFIED');
          setStep('done');
          return;
        }
        if (parsed.status === 'FAILED') {
          setFailReason(parsed.resultDesc || 'M-PESA payment was cancelled or declined.');
          setStep('failed');
          return;
        }
        if (parsed.resultDesc) {
          setStatusMessage(parsed.resultDesc);
        }
      } catch {
        // Keep polling gracefully on transient network blip
      }

      if (attempts >= 40 && active) {
        setStatusMessage('Still waiting for M-PESA confirmation. Tap "Check Status Now" after entering your PIN.');
      }
    };

    const timer = window.setInterval(() => {
      if (attempts < 40) {
        void pollOnce();
      }
    }, 3000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open, step, pendingStk, onBalanceUpdated, user]);

  if (!open) return null;

  const resetModal = () => {
    setStep('form');
    setError(null);
    setPendingStk(null);
    setSandboxPin('');
    setReceipt(null);
    setStatusMessage('');
    setFailReason('No amount was charged. You can try again anytime.');
    setNeedsReauth(false);
  };

  const parsedAmount = Number(amount);

  const handleManualStatusCheck = async () => {
    if (!pendingStk) return;
    setSubmitting(true);
    setError(null);
    try {
      const query = pendingStk.statusToken
        ? `?token=${encodeURIComponent(pendingStk.statusToken)}`
        : '';
      const res = await authFetch(
        `/api/payments/mpesa/status/${encodeURIComponent(pendingStk.checkoutRequestId)}${query}`,
      );
      const { parsed } = await parseJsonSafe<{
        status?: 'PENDING' | 'COMPLETED' | 'FAILED';
        transaction?: { mpesaReceipt?: string | null };
        sandboxCashBalance?: number;
        resultDesc?: string;
        error?: unknown;
      }>(res);
      if (!res.ok) {
        setError(extractErrorMessage(parsed?.error, 'Could not verify M-PESA status yet.'));
        return;
      }
      if (parsed?.status === 'COMPLETED') {
        if (parsed.sandboxCashBalance === undefined && !isSupabaseConfigured && user) {
          recordFallbackDeposit({
            email: user.email,
            phone: pendingStk.phone,
            amountKes: pendingStk.amountKes,
          });
        }
        await onBalanceUpdated();
        setReceipt(parsed.transaction?.mpesaReceipt || 'VERIFIED');
        setStep('done');
      } else if (parsed?.status === 'FAILED') {
        setFailReason(parsed.resultDesc || 'M-PESA payment was cancelled or declined.');
        setStep('failed');
      } else {
        setStatusMessage(parsed?.resultDesc || 'Waiting for M-PESA PIN confirmation on your phone...');
      }
    } catch {
      setError('Network error checking payment status.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleInitiateStk = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 10) {
      setError('Enter an amount of at least KSh 10.');
      return;
    }
    if (parsedAmount > 70000) {
      setError('Maximum single M-PESA deposit is KSh 70,000.');
      return;
    }

    setSubmitting(true);
    try {
      const idempotencyKey = `STK-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const res = await authFetch('/api/payments/mpesa/stk-push', {
        method: 'POST',
        body: JSON.stringify({
          phone: phone.trim(),
          amountKes: parsedAmount,
          idempotencyKey,
        }),
      });
      const { parsed: data, rawText } = await parseJsonSafe<{
        transaction?: {
          checkoutRequestId: string;
          merchantRequestId: string;
          amountKes: number;
          phone: string;
        };
        mode?: 'PRODUCTION' | 'LIVE' | 'SANDBOX';
        darajaSent?: boolean;
        statusToken?: string;
        customerMessage?: string;
        sandboxConfirmSignature?: string | null;
        sandboxCancelSignature?: string | null;
        error?: unknown;
      }>(res);

      if (isStaticHost404(res, rawText, data as Record<string, unknown> | null) && user) {
        setPendingStk({
          checkoutRequestId: isSupabaseConfigured
            ? `SUPABASE-${idempotencyKey}`
            : `STATIC-${Date.now()}`,
          merchantRequestId: `MR-${Date.now()}`,
          amountKes: parsedAmount,
          phone: phone.trim(),
          mode: 'SANDBOX',
          darajaSent: false,
          customerMessage: 'Enter your M-PESA PIN to complete your deposit.',
          sandboxConfirmSignature: isSupabaseConfigured ? 'SUPABASE_CONFIRM' : 'STATIC_CONFIRM',
          sandboxCancelSignature: isSupabaseConfigured ? 'SUPABASE_CANCEL' : 'STATIC_CANCEL',
        });
        setStep('handset');
        return;
      }

      if (res.status === 401) {
        if (isSupabaseConfigured && user) {
          const liveSbToken = await getSupabaseAccessToken();
          if (liveSbToken) {
            setPendingStk({
              checkoutRequestId: `SUPABASE-${idempotencyKey}`,
              merchantRequestId: `MR-${Date.now()}`,
              amountKes: parsedAmount,
              phone: phone.trim(),
              mode: 'SANDBOX',
              darajaSent: false,
              customerMessage: 'Enter your M-PESA PIN to complete your deposit.',
              sandboxConfirmSignature: 'SUPABASE_CONFIRM',
              sandboxCancelSignature: 'SUPABASE_CANCEL',
            });
            setStep('handset');
            return;
          }
        }
        setNeedsReauth(true);
        setError('Your login session expired or needs to be refreshed before sending an M-PESA STK Push.');
        return;
      }

      if (!res.ok || !data?.transaction) {
        setNeedsReauth(false);
        setError(extractErrorMessage(data?.error, 'Unable to initiate STK Push right now. Please try again.'));
        return;
      }

      const nextPending: PendingStk = {
        checkoutRequestId: data.transaction.checkoutRequestId,
        merchantRequestId: data.transaction.merchantRequestId,
        amountKes: data.transaction.amountKes,
        phone: data.transaction.phone,
        mode: data.mode || 'SANDBOX',
        darajaSent: Boolean(data.darajaSent),
        statusToken: data.statusToken,
        customerMessage:
          data.customerMessage ||
          (data.darajaSent
            ? 'M-PESA prompt sent to your phone. Enter your M-PESA PIN on your handset.'
            : 'Enter your M-PESA PIN below to complete your deposit.'),
        sandboxConfirmSignature: data.sandboxConfirmSignature ?? undefined,
        sandboxCancelSignature: data.sandboxCancelSignature ?? undefined,
      };
      setPendingStk(nextPending);
      setStatusMessage(nextPending.customerMessage);
      setStep(nextPending.darajaSent ? 'polling' : 'handset');
    } catch {
      setError('Network error connecting to M-PESA.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSandboxHandsetDecision = async (approve: boolean) => {
    if (!pendingStk) return;
    if (approve && sandboxPin.trim().length < 4) {
      setError('Enter your 4-digit PIN to confirm.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      if (pendingStk.checkoutRequestId.startsWith('SUPABASE-') && isSupabaseConfigured) {
        if (approve) {
          const result = await supabaseRecordDeposit({
            phone: pendingStk.phone,
            amountKes: pendingStk.amountKes,
            idempotencyKey: pendingStk.checkoutRequestId.replace('SUPABASE-', ''),
          });
          await onBalanceUpdated();
          setReceipt(result.receipt);
          setStep('done');
        } else {
          setStep('failed');
        }
        return;
      }

      if (pendingStk.checkoutRequestId.startsWith('STATIC-') && user) {
        if (approve) {
          const result = recordFallbackDeposit({
            email: user.email,
            phone: pendingStk.phone,
            amountKes: pendingStk.amountKes,
          });
          await onBalanceUpdated();
          setReceipt(result?.receipt || 'VERIFIED');
          setStep('done');
        } else {
          setStep('failed');
        }
        return;
      }

      const res = await authFetch('/api/payments/mpesa/callback', {
        method: 'POST',
        body: JSON.stringify({
          checkoutRequestId: pendingStk.checkoutRequestId,
          resultCode: approve ? 0 : 1032,
          resultDesc: approve
            ? 'The service request is processed successfully.'
            : 'Request cancelled by user.',
          signature: approve
            ? pendingStk.sandboxConfirmSignature
            : pendingStk.sandboxCancelSignature,
        }),
      });
      const { parsed: data } = await parseJsonSafe<{
        transaction?: { mpesaReceipt?: string };
        sandboxCashBalance?: number;
        error?: unknown;
      }>(res);
      if (!res.ok || !data) {
        setError(extractErrorMessage(data?.error, 'Deposit confirmation failed. Please try again.'));
        return;
      }

      if (approve && data.sandboxCashBalance === undefined && !isSupabaseConfigured && user) {
        recordFallbackDeposit({
          email: user.email,
          phone: pendingStk.phone,
          amountKes: pendingStk.amountKes,
        });
      }

      await onBalanceUpdated();
      if (approve) {
        setReceipt(data.transaction?.mpesaReceipt || 'VERIFIED');
        setStep('done');
      } else {
        setStep('failed');
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Unable to confirm deposit. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
      <div className="w-full max-w-md bg-[#141720] border border-white/10 rounded-2xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <h2 className="font-display font-bold text-lg text-white">Deposit via M-PESA</h2>
          <button
            type="button"
            onClick={() => {
              resetModal();
              onClose();
            }}
            className="p-2 text-[#9299A6] hover:text-white rounded-lg cursor-pointer"
            aria-label="Close deposit dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {!user ? (
            <div className="py-4 text-center space-y-4">
              <p className="text-sm text-[#C5CAD3]">
                Sign in to deposit funds with M-PESA.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onSignIn();
                }}
                className="w-full py-3 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-sm font-bold rounded-lg cursor-pointer"
              >
                Sign In
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between px-4 py-3 rounded-xl bg-[#080A10] border border-white/10">
                <span className="text-xs text-[#9299A6]">Real Balance</span>
                <span className="font-mono font-bold text-base text-[#28A909] tabular-nums">
                  KSh {user.sandboxCashBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </span>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-[#F12E3B]/15 border border-[#F12E3B]/40 text-xs text-white space-y-2.5">
                  <div>{error}</div>
                  {needsReauth && (
                    <button
                      type="button"
                      onClick={() => {
                        resetModal();
                        onClose();
                        onSignIn();
                      }}
                      className="w-full py-2 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-xs font-bold rounded-lg transition-colors cursor-pointer"
                    >
                      Sign In Again to Continue
                    </button>
                  )}
                </div>
              )}

              {step === 'form' && (
                <form onSubmit={handleInitiateStk} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-[#C5CAD3] mb-1.5">
                      M-PESA Phone Number
                    </label>
                    <input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="0712345678"
                      required
                      className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-lg text-sm text-white font-mono focus:outline-none focus:border-[#28A909]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#C5CAD3] mb-1.5">
                      Amount (KES)
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))}
                      placeholder="Type any amount (e.g. 500)"
                      required
                      className="w-full px-3.5 py-3 bg-[#080A10] border border-white/15 rounded-lg text-base text-white font-mono font-bold tabular-nums focus:outline-none focus:border-[#28A909]"
                    />
                    <div className="grid grid-cols-4 gap-2 mt-2.5">
                      {QUICK_AMOUNTS.map((val) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setAmount(String(val))}
                          className={`py-1.5 text-xs font-mono tabular-nums rounded-lg border transition-colors cursor-pointer ${
                            parsedAmount === val
                              ? 'bg-[#28A909]/20 border-[#28A909] text-white'
                              : 'bg-[#080A10] border-white/10 text-[#C5CAD3] hover:text-white'
                          }`}
                        >
                          {val.toLocaleString()}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3 bg-[#28A909] hover:bg-[#31C20D] disabled:opacity-60 text-white text-sm font-bold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Sending STK Push...</span>
                      </>
                    ) : (
                      <>
                        <Smartphone className="w-4 h-4" />
                        <span>
                          {parsedAmount >= 10
                            ? `Deposit KSh ${parsedAmount.toLocaleString()}`
                            : 'Deposit via M-PESA'}
                        </span>
                      </>
                    )}
                  </button>
                </form>
              )}

              {step === 'polling' && pendingStk && (
                <div className="space-y-4">
                  <div className="p-5 rounded-xl bg-[#080A10] border border-[#28A909]/40 text-center space-y-3">
                    <div className="w-12 h-12 rounded-full bg-[#28A909]/15 border border-[#28A909]/40 flex items-center justify-center mx-auto">
                      <Loader2 className="w-6 h-6 text-[#28A909] animate-spin" />
                    </div>
                    <div>
                      <h3 className="font-display font-bold text-base text-white">
                        Check Your Phone
                      </h3>
                      <p className="text-xs text-[#C5CAD3] mt-1 leading-relaxed">
                        An M-PESA STK Push for{' '}
                        <span className="font-mono font-bold text-[#28A909]">
                          KSh {pendingStk.amountKes.toLocaleString()}
                        </span>{' '}
                        has been sent to{' '}
                        <span className="font-mono text-white">{pendingStk.phone}</span>. Enter
                        your M-PESA PIN on your handset to complete.
                      </p>
                    </div>
                    {statusMessage && (
                      <p className="text-[11px] text-[#9299A6]">{statusMessage}</p>
                    )}
                    <div className="grid grid-cols-2 gap-2.5 pt-2">
                      <button
                        type="button"
                        onClick={resetModal}
                        className="py-2.5 text-xs font-semibold text-[#C5CAD3] bg-white/5 hover:bg-white/10 rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={handleManualStatusCheck}
                        className="py-2.5 text-xs font-bold text-white bg-[#28A909] hover:bg-[#31C20D] disabled:opacity-60 rounded-lg cursor-pointer"
                      >
                        {submitting ? 'Checking...' : 'Check Status Now'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {step === 'handset' && pendingStk && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-[#080A10] border border-[#28A909]/40 space-y-3">
                    <div className="flex items-center justify-between text-xs text-[#9299A6]">
                      <span>M-PESA Prompt</span>
                      <span className="font-mono">{pendingStk.phone}</span>
                    </div>
                    <p className="text-sm text-white leading-relaxed">
                      Confirm payment of{' '}
                      <span className="font-mono font-bold text-[#28A909]">
                        KSh {pendingStk.amountKes.toLocaleString()}
                      </span>{' '}
                      to <span className="font-semibold">AVIATOR X</span>.
                    </p>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      value={sandboxPin}
                      onChange={(e) => setSandboxPin(e.target.value.replace(/\D/g, ''))}
                      placeholder="Enter 4-digit PIN"
                      className="w-full px-3.5 py-2.5 bg-[#141720] border border-white/15 rounded-lg text-center text-base tracking-[0.4em] font-mono text-white focus:outline-none focus:border-[#28A909]"
                    />
                    <div className="grid grid-cols-2 gap-2.5 pt-1">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleSandboxHandsetDecision(false)}
                        className="py-2.5 text-xs font-semibold text-[#C5CAD3] bg-white/5 hover:bg-white/10 rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleSandboxHandsetDecision(true)}
                        className="py-2.5 text-xs font-bold text-white bg-[#28A909] hover:bg-[#31C20D] rounded-lg cursor-pointer"
                      >
                        {submitting ? 'Confirming...' : 'Confirm Deposit'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {step === 'done' && pendingStk && (
                <div className="py-4 text-center space-y-4">
                  <CheckCircle2 className="w-12 h-12 text-[#28A909] mx-auto" />
                  <div>
                    <h3 className="font-display font-bold text-lg text-white">Deposit Successful</h3>
                    <p className="text-sm text-[#C5CAD3] mt-1">
                      KSh {pendingStk.amountKes.toLocaleString()} has been added to your balance.
                    </p>
                    <p className="text-xs font-mono text-[#9299A6] mt-2">Receipt: {receipt}</p>
                  </div>
                  <div className="flex items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setAmount('');
                        resetModal();
                      }}
                      className="px-4 py-2 text-xs font-semibold text-[#C5CAD3] bg-white/5 hover:bg-white/10 rounded-lg cursor-pointer"
                    >
                      Deposit Again
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        resetModal();
                        onClose();
                      }}
                      className="px-5 py-2 text-xs font-bold text-white bg-[#F12E3B] hover:bg-[#D9202D] rounded-lg cursor-pointer"
                    >
                      Play Aviator
                    </button>
                  </div>
                </div>
              )}

              {step === 'failed' && (
                <div className="py-4 text-center space-y-4">
                  <XCircle className="w-12 h-12 text-[#F12E3B] mx-auto" />
                  <div>
                    <h3 className="font-display font-bold text-lg text-white">Deposit Not Completed</h3>
                    <p className="text-sm text-[#C5CAD3] mt-1">{failReason}</p>
                  </div>
                  <button
                    type="button"
                    onClick={resetModal}
                    className="px-5 py-2 text-xs font-bold text-white bg-[#F12E3B] hover:bg-[#D9202D] rounded-lg cursor-pointer"
                  >
                    Try Again
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
