import { useState, useEffect, useCallback } from 'react';
import { X, Smartphone, CheckCircle2, XCircle, Loader2, RefreshCw, Clock } from 'lucide-react';
import {
  authFetch,
  extractErrorMessage,
  parseJsonSafe,
  recordFallbackDeposit,
} from '../lib/firebase.ts';
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { saveAccountWalletSnapshot, saveActiveUserSnapshot } from '../lib/accountPersistence.ts';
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
  statusToken?: string;
  customerMessage: string;
  startedAt: number;
}

const PIN_WINDOW_MS = 20 * 60 * 1000; // 20 minutes to enter M-PESA PIN
const QUICK_AMOUNTS = [100, 250, 500, 1000];

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function MpesaDepositModal({
  open,
  onClose,
  user,
  onSignIn,
  onBalanceUpdated,
}: MpesaDepositModalProps) {
  const [phone, setPhone] = useState(user?.phone || '');
  const [amount, setAmount] = useState('');
  const [step, setStep] = useState<'form' | 'polling' | 'done' | 'failed'>('form');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingStk, setPendingStk] = useState<PendingStk | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [promptHint, setPromptHint] = useState<string | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(PIN_WINDOW_MS);
  const [resending, setResending] = useState(false);
  const [failReason, setFailReason] = useState<string>('No amount was charged. You can try again anytime.');
  const [needsReauth, setNeedsReauth] = useState(false);

  useEffect(() => {
    if (user?.phone && !phone) {
      setPhone(user.phone);
    }
  }, [user?.phone, phone]);

  // Live 1-second countdown across the 20-minute M-PESA PIN window
  useEffect(() => {
    if (!open || step !== 'polling' || !pendingStk) return;
    const tick = () => {
      const left = Math.max(0, PIN_WINDOW_MS - (Date.now() - pendingStk.startedAt));
      setRemainingMs(left);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [open, step, pendingStk]);

  // Poll Safaricom Daraja STK Push status gracefully across the full 20-minute window.
  // Waits 10 seconds before the first query so the handset has time to display the PIN popup.
  useEffect(() => {
    if (!open || step !== 'polling' || !pendingStk) return;
    let active = true;
    let pollTimer: number | null = null;

    const scheduleNext = (delayMs: number) => {
      if (!active) return;
      pollTimer = window.setTimeout(() => {
        void pollOnce();
      }, delayMs);
    };

    const pollOnce = async () => {
      if (!active) return;
      const elapsed = Date.now() - pendingStk.startedAt;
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
          promptHint?: string;
          canResend?: boolean;
          remainingMs?: number;
        }>(res);
        if (!active) return;

        if (parsed?.status === 'COMPLETED') {
          if (user) {
            if (typeof parsed.sandboxCashBalance === 'number') {
              const updated = { ...user, sandboxCashBalance: parsed.sandboxCashBalance };
              saveAccountWalletSnapshot(updated, { dirty: false, lastServerSyncAt: Date.now() });
              saveActiveUserSnapshot(updated, { dirty: false, lastServerSyncAt: Date.now() });
            } else if (!isSupabaseConfigured) {
              recordFallbackDeposit({
                email: user.email,
                phone: pendingStk.phone,
                amountKes: pendingStk.amountKes,
              });
            }
          }
          await onBalanceUpdated();
          setReceipt(parsed.transaction?.mpesaReceipt || 'VERIFIED');
          setStep('done');
          return;
        }
        if (parsed?.status === 'FAILED') {
          setFailReason(parsed.resultDesc || 'M-PESA payment was not completed within the 20-minute window.');
          setStep('failed');
          return;
        }
        if (parsed?.promptHint) {
          setPromptHint(parsed.promptHint);
        }
        if (parsed?.resultDesc) {
          setStatusMessage(parsed.resultDesc);
        }
      } catch {
        // Keep polling gracefully on transient network blip
      }

      if (!active) return;
      if (elapsed >= PIN_WINDOW_MS) {
        setFailReason('M-PESA payment window (20 minutes) expired without PIN confirmation.');
        setStep('failed');
        return;
      }
      // Poll every 5s for the first 3 minutes, then every 10s for the remaining 17 minutes
      scheduleNext(elapsed < 3 * 60 * 1000 ? 5000 : 10000);
    };

    // Wait 10 seconds before the first query so Safaricom delivers the PIN prompt first
    scheduleNext(10000);

    return () => {
      active = false;
      if (pollTimer !== null) window.clearTimeout(pollTimer);
    };
  }, [open, step, pendingStk, onBalanceUpdated, user]);

  const sendStkPushRequest = useCallback(
    async (targetPhone: string, targetAmountKes: number, isResend = false) => {
      setError(null);
      setNeedsReauth(false);
      if (isResend) setResending(true);
      else setSubmitting(true);

      try {
        const idempotencyKey = `STK-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const res = await authFetch('/api/payments/mpesa/stk-push', {
          method: 'POST',
          body: JSON.stringify({
            phone: targetPhone.trim(),
            amountKes: targetAmountKes,
            idempotencyKey,
          }),
        });
        const { parsed: data } = await parseJsonSafe<{
          transaction?: {
            checkoutRequestId: string;
            merchantRequestId: string;
            amountKes: number;
            phone: string;
          };
          mode?: 'PRODUCTION' | 'SANDBOX';
          darajaSent?: boolean;
          statusToken?: string;
          customerMessage?: string;
          error?: unknown;
        }>(res);

        if (res.status === 401) {
          setNeedsReauth(true);
          setError('Your login session expired or needs to be refreshed before sending an M-PESA STK Push.');
          return;
        }

        if (!res.ok || !data?.transaction || !data?.darajaSent) {
          setError(
            extractErrorMessage(
              data?.error,
              'Unable to send Safaricom M-PESA STK Push. Check your server Daraja M-PESA credentials.',
            ),
          );
          return;
        }

        const nextPending: PendingStk = {
          checkoutRequestId: data.transaction.checkoutRequestId,
          merchantRequestId: data.transaction.merchantRequestId,
          amountKes: data.transaction.amountKes,
          phone: data.transaction.phone,
          mode: data.mode || 'PRODUCTION',
          statusToken: data.statusToken,
          startedAt: Date.now(),
          customerMessage:
            data.customerMessage ||
            'M-PESA STK Push sent to your phone. Enter your M-PESA PIN on your handset to complete.',
        };
        setPendingStk(nextPending);
        setRemainingMs(PIN_WINDOW_MS);
        setPromptHint(null);
        setStatusMessage(
          isResend
            ? 'Fresh M-PESA PIN prompt sent to your phone. Take your time to enter your PIN.'
            : nextPending.customerMessage,
        );
        setStep('polling');
      } catch {
        setError('Network error connecting to M-PESA.');
      } finally {
        setSubmitting(false);
        setResending(false);
      }
    },
    [],
  );

  if (!open) return null;

  const resetModal = () => {
    setStep('form');
    setError(null);
    setPendingStk(null);
    setReceipt(null);
    setStatusMessage('');
    setPromptHint(null);
    setRemainingMs(PIN_WINDOW_MS);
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
        if (user) {
          if (typeof parsed.sandboxCashBalance === 'number') {
            const updated = { ...user, sandboxCashBalance: parsed.sandboxCashBalance };
            saveAccountWalletSnapshot(updated, { dirty: false, lastServerSyncAt: Date.now() });
            saveActiveUserSnapshot(updated, { dirty: false, lastServerSyncAt: Date.now() });
          } else if (!isSupabaseConfigured) {
            recordFallbackDeposit({
              email: user.email,
              phone: pendingStk.phone,
              amountKes: pendingStk.amountKes,
            });
          }
        }
        await onBalanceUpdated();
        setReceipt(parsed.transaction?.mpesaReceipt || 'VERIFIED');
        setStep('done');
      } else if (parsed?.status === 'FAILED') {
        setFailReason(parsed.resultDesc || 'M-PESA payment was cancelled or declined.');
        setStep('failed');
      } else {
        if ((parsed as { promptHint?: string } | null)?.promptHint) {
          setPromptHint((parsed as { promptHint?: string }).promptHint || null);
        }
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
    setNeedsReauth(false);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 10) {
      setError('Enter an amount of at least KSh 10.');
      return;
    }
    if (parsedAmount > 70000) {
      setError('Maximum single M-PESA deposit is KSh 70,000.');
      return;
    }
    await sendStkPushRequest(phone, parsedAmount, false);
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
                <div className="p-3 rounded-lg bg-[#F12E3B]/15 border border-[#F12E3B]/40 text-xs text-white space-y-2.5 leading-relaxed">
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
                        <span>Sending M-PESA STK Push...</span>
                      </>
                    ) : (
                      <>
                        <Smartphone className="w-4 h-4" />
                        <span>
                          {parsedAmount >= 10
                            ? `Send STK Push (KSh ${parsedAmount.toLocaleString()})`
                            : 'Send M-PESA STK Push'}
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
                        Enter Your M-PESA PIN
                      </h3>
                      <p className="text-xs text-[#C5CAD3] mt-1 leading-relaxed">
                        An M-PESA STK Push for{' '}
                        <span className="font-mono font-bold text-[#28A909]">
                          KSh {pendingStk.amountKes.toLocaleString()}
                        </span>{' '}
                        was sent to{' '}
                        <span className="font-mono text-white">{pendingStk.phone}</span>. Enter
                        your M-PESA PIN on your handset to complete payment.
                      </p>
                    </div>

                    <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141720] border border-white/10 text-xs font-mono text-[#C5CAD3] tabular-nums">
                      <Clock className="w-3.5 h-3.5 text-[#28A909]" />
                      <span>Window remaining:</span>
                      <span className="text-white font-bold">{formatCountdown(remainingMs)}</span>
                    </div>

                    {promptHint && (
                      <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 leading-relaxed text-left">
                        <div className="font-semibold text-amber-300 mb-0.5">
                          Need another PIN popup on your phone?
                        </div>
                        <div>
                          Safaricom reported: <span className="font-mono">{promptHint}</span>. If
                          you already entered your PIN, stay on this screen while we confirm — or
                          tap <strong className="text-white">Resend Prompt</strong> below to trigger
                          a fresh PIN prompt.
                        </div>
                      </div>
                    )}

                    {statusMessage && (
                      <p className="text-[11px] text-[#9299A6] leading-relaxed">{statusMessage}</p>
                    )}

                    <div className="grid grid-cols-2 gap-2.5 pt-2">
                      <button
                        type="button"
                        disabled={resending || submitting}
                        onClick={() => void sendStkPushRequest(pendingStk.phone, pendingStk.amountKes, true)}
                        className="py-2.5 text-xs font-semibold text-white bg-white/10 hover:bg-white/15 disabled:opacity-60 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${resending ? 'animate-spin' : ''}`} />
                        <span>{resending ? 'Sending...' : 'Resend Prompt'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={submitting || resending}
                        onClick={handleManualStatusCheck}
                        className="py-2.5 text-xs font-bold text-white bg-[#28A909] hover:bg-[#31C20D] disabled:opacity-60 rounded-lg cursor-pointer"
                      >
                        {submitting ? 'Checking...' : 'Check Status Now'}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={resetModal}
                      className="w-full py-2 text-[11px] font-medium text-[#9299A6] hover:text-white cursor-pointer"
                    >
                      Cancel &amp; Change Amount
                    </button>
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
