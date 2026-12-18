import { useState, useEffect } from 'react';
import { X, ArrowUpRight, Loader2, CheckCircle2, Clock } from 'lucide-react';
import {
  authFetch,
  extractErrorMessage,
  isStaticHost404,
  parseJsonSafe,
  recordFallbackWithdrawal,
} from '../lib/firebase.ts';
import { isSupabaseConfigured, supabaseRequestWithdrawal } from '../lib/supabase.ts';
import type { UserProfile, WithdrawalRecord } from '../types.ts';

interface WithdrawalModalProps {
  open: boolean;
  onClose: () => void;
  user: UserProfile | null;
  withdrawals: WithdrawalRecord[];
  onSignIn: () => void;
  onBalanceUpdated: () => Promise<void>;
}

const QUICK_WITHDRAW_AMOUNTS = [1500, 3000, 5000, 10000];
const MIN_WITHDRAWAL_KES = 1500;

export default function WithdrawalModal({
  open,
  onClose,
  user,
  withdrawals,
  onSignIn,
  onBalanceUpdated,
}: WithdrawalModalProps) {
  const [phone, setPhone] = useState(user?.phone || '');
  const [amount, setAmount] = useState('1500');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedRecord, setSubmittedRecord] = useState<WithdrawalRecord | null>(null);

  useEffect(() => {
    if (user?.phone && !phone) {
      setPhone(user.phone);
    }
  }, [user?.phone, phone]);

  if (!open) return null;

  const parsedAmount = Number(amount);

  const resetModal = () => {
    setError(null);
    setSubmittedRecord(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!phone.trim()) {
      setError('Enter your M-PESA phone number.');
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount < MIN_WITHDRAWAL_KES) {
      setError(`Minimum withdrawal is KSh ${MIN_WITHDRAWAL_KES.toLocaleString()}.`);
      return;
    }
    if (user && parsedAmount > user.sandboxCashBalance) {
      setError('Insufficient Real balance for this withdrawal.');
      return;
    }

    setSubmitting(true);
    try {
      if (isSupabaseConfigured) {
        const record = await supabaseRequestWithdrawal({
          phone: phone.trim(),
          amountKes: parsedAmount,
        });
        setSubmittedRecord(record);
        await onBalanceUpdated();
        return;
      }

      const res = await authFetch('/api/payments/withdraw', {
        method: 'POST',
        body: JSON.stringify({
          phone: phone.trim(),
          amountKes: parsedAmount,
        }),
      });
      const { parsed: data, rawText } = await parseJsonSafe<{
        withdrawal?: WithdrawalRecord;
        error?: unknown;
      }>(res);
      if (isStaticHost404(res, rawText, data as Record<string, unknown> | null) && user) {
        const result = recordFallbackWithdrawal({
          email: user.email,
          phone: phone.trim(),
          amountKes: parsedAmount,
        });
        if ('error' in result) {
          setError(result.error);
          return;
        }
        setSubmittedRecord(result.withdrawal);
        await onBalanceUpdated();
        return;
      }
      if (!res.ok || !data?.withdrawal) {
        setError(extractErrorMessage(data?.error, 'Could not submit withdrawal right now. Please try again.'));
        return;
      }
      setSubmittedRecord(data.withdrawal);
      await onBalanceUpdated();
    } catch (err: unknown) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Network error submitting withdrawal. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
      <div className="w-full max-w-md bg-[#141720] border border-white/10 rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 shrink-0">
          <h2 className="font-display font-bold text-lg text-white">Withdraw to M-PESA</h2>
          <button
            type="button"
            onClick={() => {
              resetModal();
              onClose();
            }}
            className="p-2 text-[#9299A6] hover:text-white rounded-lg cursor-pointer"
            aria-label="Close withdrawal dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5 overflow-y-auto">
          {!user ? (
            <div className="py-4 text-center space-y-4">
              <p className="text-sm text-[#C5CAD3]">
                Sign in to withdraw from your Real balance.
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
                <div className="p-3 rounded-lg bg-[#F12E3B]/15 border border-[#F12E3B]/40 text-xs text-white">
                  {error}
                </div>
              )}

              {submittedRecord ? (
                <div className="p-5 rounded-xl bg-[#080A10] border border-[#28A909]/40 text-center space-y-3">
                  <CheckCircle2 className="w-10 h-10 text-[#28A909] mx-auto" />
                  <h3 className="font-display font-bold text-base text-white">
                    Withdrawal Submitted
                  </h3>
                  <div className="text-xs text-[#C5CAD3] space-y-1 font-mono tabular-nums">
                    <div>
                      Reference: <span className="text-white font-bold">{submittedRecord.referenceCode}</span>
                    </div>
                    <div>
                      Phone: <span className="text-white">{submittedRecord.phone}</span>
                    </div>
                    <div>
                      Amount:{' '}
                      <span className="text-white font-bold">
                        KSh {submittedRecord.grossAmountKes.toLocaleString()}
                      </span>
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1.5 text-xs text-[#9299A6] pt-1">
                    <Clock className="w-3.5 h-3.5 text-amber-400" />
                    <span>Processing time: 3–5 hours</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      resetModal();
                      onClose();
                    }}
                    className="w-full py-2.5 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-sm font-bold rounded-lg cursor-pointer mt-2"
                  >
                    Done
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-4">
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
                      className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-lg text-sm text-white font-mono focus:outline-none focus:border-[#F12E3B]"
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
                      placeholder="Minimum 1,500"
                      required
                      className="w-full px-3.5 py-3 bg-[#080A10] border border-white/15 rounded-lg text-base text-white font-mono font-bold tabular-nums focus:outline-none focus:border-[#F12E3B]"
                    />
                    <div className="grid grid-cols-4 gap-2 mt-2.5">
                      {QUICK_WITHDRAW_AMOUNTS.map((val) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setAmount(String(val))}
                          className={`py-1.5 text-xs font-mono tabular-nums rounded-lg border transition-colors cursor-pointer ${
                            parsedAmount === val
                              ? 'bg-[#F12E3B]/20 border-[#F12E3B] text-white'
                              : 'bg-[#080A10] border-white/10 text-[#C5CAD3] hover:text-white'
                          }`}
                        >
                          {val.toLocaleString()}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-[#9299A6] px-1">
                    <span>Minimum: KSh 1,500</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3 text-amber-400" />
                      <span>Processing: 3–5 hours</span>
                    </span>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3 bg-gradient-to-r from-[#F12E3B] to-[#C81928] hover:brightness-110 disabled:opacity-60 text-white text-sm font-bold rounded-lg transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Submitting Withdrawal...</span>
                      </>
                    ) : (
                      <>
                        <ArrowUpRight className="w-4 h-4" />
                        <span>
                          Withdraw KSh{' '}
                          {Number.isFinite(parsedAmount) && parsedAmount > 0
                            ? parsedAmount.toLocaleString()
                            : '0'}
                        </span>
                      </>
                    )}
                  </button>
                </form>
              )}

              {withdrawals.length > 0 && (
                <div className="pt-2 border-t border-white/10 space-y-2">
                  <div className="text-xs font-semibold text-[#C5CAD3]">Recent Withdrawals</div>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                    {withdrawals.slice(0, 5).map((w) => (
                      <div
                        key={w.id}
                        className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#080A10] border border-white/10 text-xs"
                      >
                        <div>
                          <div className="font-mono font-bold text-white tabular-nums">
                            KSh {w.grossAmountKes.toLocaleString()}
                          </div>
                          <div className="text-[10px] text-[#9299A6] font-mono">
                            {w.referenceCode} · {w.processingWindow}
                          </div>
                        </div>
                        <span
                          className={`text-[11px] font-semibold ${
                            w.status === 'COMPLETED'
                              ? 'text-[#28A909]'
                              : w.status === 'REJECTED'
                                ? 'text-[#F12E3B]'
                                : 'text-amber-400'
                          }`}
                        >
                          {w.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
