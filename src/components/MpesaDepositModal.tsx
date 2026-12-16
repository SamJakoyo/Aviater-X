import { useState } from 'react';
import { X, Smartphone, ShieldAlert, CheckCircle2, XCircle, Loader2, RefreshCw } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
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
  customerMessage: string;
  sandboxConfirmSignature?: string;
  sandboxCancelSignature?: string;
}

const PRESET_AMOUNTS = [100, 250, 500, 1000, 2500, 5000];

export default function MpesaDepositModal({
  open,
  onClose,
  user,
  onSignIn,
  onBalanceUpdated,
}: MpesaDepositModalProps) {
  const [phone, setPhone] = useState(user?.phone || '0712345678');
  const [amount, setAmount] = useState('500');
  const [step, setStep] = useState<'form' | 'handset' | 'done' | 'failed'>('form');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingStk, setPendingStk] = useState<PendingStk | null>(null);
  const [sandboxPin, setSandboxPin] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const [demoLoading, setDemoLoading] = useState(false);

  if (!open) return null;

  const resetModal = () => {
    setStep('form');
    setError(null);
    setPendingStk(null);
    setSandboxPin('');
    setReceipt(null);
  };

  const handleInitiateStk = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount < 100) {
      setError('Minimum M-PESA deposit is KSh 100.');
      return;
    }

    setSubmitting(true);
    try {
      const idempotencyKey = `STK-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await authFetch('/api/payments/mpesa/stk-push', {
        method: 'POST',
        body: JSON.stringify({
          phone: phone.trim(),
          amountKes: numAmount,
          idempotencyKey,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Unable to initiate STK Push.');
        return;
      }

      setPendingStk({
        checkoutRequestId: data.transaction.checkoutRequestId,
        merchantRequestId: data.transaction.merchantRequestId,
        amountKes: data.transaction.amountKes,
        phone: data.transaction.phone,
        mode: data.mode,
        customerMessage: data.customerMessage,
        sandboxConfirmSignature: data.sandboxConfirmSignature,
        sandboxCancelSignature: data.sandboxCancelSignature,
      });
      setStep('handset');
    } catch {
      setError('Network error while connecting to M-PESA gateway.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSandboxHandsetDecision = async (approve: boolean) => {
    if (!pendingStk) return;
    if (approve && sandboxPin.trim().length < 4) {
      setError('Enter any 4-digit sandbox PIN to simulate private handset authorization.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      // Dispatch signed Daraja Sandbox callback to backend — backend verifies & reconciles ledger
      const res = await fetch('/api/payments/mpesa/callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Callback reconciliation failed.');
        return;
      }

      await onBalanceUpdated();
      if (approve) {
        setReceipt(data.transaction?.mpesaReceipt || 'VERIFIED');
        setStep('done');
      } else {
        setStep('failed');
      }
    } catch {
      setError('Failed to deliver sandbox callback to server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFreeDemoTopup = async () => {
    setDemoLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/me/demo-topup', { method: 'POST' });
      if (res.ok) {
        await onBalanceUpdated();
      }
    } finally {
      setDemoLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75">
      <div className="w-full max-w-lg bg-[#141720] border border-white/10 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div>
            <h2 className="font-display font-bold text-lg text-white">
              M-PESA STK Push Deposit
            </h2>
            <p className="text-xs text-[#9299A6] mt-0.5">
              Safaricom Daraja API · Currency KES · Minimum KSh 100
            </p>
          </div>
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
          {/* Transparent Compliance Notice */}
          <div className="p-3.5 rounded-lg bg-[#080A10] border border-white/10 text-xs text-[#C5CAD3] leading-relaxed flex gap-3">
            <ShieldAlert className="w-4 h-4 text-[#F12E3B] shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-white">Safaricom Daraja Sandbox Active.</span>{' '}
              Real-money production processing remains locked pending Kenyan Gambling Regulatory Authority and Safaricom Go-Live approvals. Deposits execute full server-side callback verification into your segregated Sandbox KES ledger.
            </div>
          </div>

          {!user ? (
            <div className="py-6 text-center space-y-4">
              <p className="text-sm text-[#C5CAD3]">
                Sign in with your account to initiate M-PESA STK Push deposits and sync your segregated wallet ledger.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onSignIn();
                }}
                className="px-5 py-2.5 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-sm font-semibold rounded-md cursor-pointer"
              >
                Sign In to Continue
              </button>
            </div>
          ) : (
            <>
              {/* Segregated Balances Overview */}
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="p-3 rounded-lg bg-[#080A10] border border-white/10">
                  <div className="text-xs text-[#9299A6]">Sandbox KES Balance</div>
                  <div className="font-mono font-bold text-white text-base tabular-nums mt-0.5">
                    KSh {user.sandboxCashBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#080A10] border border-white/10 flex items-center justify-between">
                  <div>
                    <div className="text-xs text-[#9299A6]">Free Demo Credits</div>
                    <div className="font-mono font-bold text-[#C5CAD3] text-base tabular-nums mt-0.5">
                      KSh {user.demoBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleFreeDemoTopup}
                    disabled={demoLoading}
                    title="Add +10,000 Free Demo Credits"
                    className="p-2 rounded-md bg-white/5 hover:bg-white/10 text-[#C5CAD3] hover:text-white cursor-pointer"
                  >
                    <RefreshCw className={`w-4 h-4 ${demoLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {error && (
                <div className="p-3 rounded-md bg-[#F12E3B]/15 border border-[#F12E3B]/40 text-xs text-white">
                  {error}
                </div>
              )}

              {step === 'form' && (
                <form onSubmit={handleInitiateStk} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-[#C5CAD3] mb-1.5">
                      Safaricom M-PESA Phone Number
                    </label>
                    <input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="0712345678 or 254712345678"
                      required
                      className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md text-sm text-white font-mono focus:outline-none focus:border-[#F12E3B]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#C5CAD3] mb-1.5">
                      Deposit Amount (KES)
                    </label>
                    <input
                      type="number"
                      min={100}
                      max={70000}
                      step={10}
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      required
                      className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md text-sm text-white font-mono tabular-nums focus:outline-none focus:border-[#F12E3B]"
                    />
                    <div className="grid grid-cols-6 gap-1.5 mt-2">
                      {PRESET_AMOUNTS.map((val) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setAmount(String(val))}
                          className={`py-1.5 text-xs font-mono tabular-nums rounded border transition-colors cursor-pointer ${
                            Number(amount) === val
                              ? 'bg-[#F12E3B]/20 border-[#F12E3B] text-white'
                              : 'bg-[#080A10] border-white/10 text-[#C5CAD3] hover:text-white'
                          }`}
                        >
                          {val}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3 bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-60 text-white text-sm font-semibold rounded-md transition-colors flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Requesting STK Push...</span>
                      </>
                    ) : (
                      <>
                        <Smartphone className="w-4 h-4" />
                        <span>Send M-PESA STK Push (KSh {Number(amount || 0).toLocaleString()})</span>
                      </>
                    )}
                  </button>
                </form>
              )}

              {step === 'handset' && pendingStk && (
                <div className="space-y-4">
                  <div className="p-4 rounded-lg bg-[#080A10] border border-[#16A34A]/40 space-y-3">
                    <div className="flex items-center justify-between text-xs text-[#9299A6]">
                      <span>SIM Toolkit · M-PESA Prompt</span>
                      <span className="font-mono">{pendingStk.phone}</span>
                    </div>
                    <p className="text-sm text-white leading-relaxed">
                      Do you want to pay{' '}
                      <span className="font-mono font-bold text-[#16A34A]">
                        KSh {pendingStk.amountKes.toLocaleString()}
                      </span>{' '}
                      to <span className="font-semibold">AVIATOR X (Paybill 174379)</span>? Enter your M-PESA PIN privately to authorize:
                    </p>
                    <div className="text-[11px] font-mono text-[#9299A6]">
                      CheckoutRequestID: {pendingStk.checkoutRequestId}
                    </div>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      value={sandboxPin}
                      onChange={(e) => setSandboxPin(e.target.value.replace(/\D/g, ''))}
                      placeholder="Enter 4-digit Sandbox PIN (e.g. 1234)"
                      className="w-full px-3.5 py-2.5 bg-[#141720] border border-white/15 rounded-md text-center text-base tracking-[0.4em] font-mono text-white focus:outline-none focus:border-[#16A34A]"
                    />
                    <div className="grid grid-cols-2 gap-2.5 pt-1">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleSandboxHandsetDecision(false)}
                        className="py-2.5 text-xs font-semibold text-[#C5CAD3] bg-white/5 hover:bg-white/10 rounded-md cursor-pointer"
                      >
                        Cancel Request
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleSandboxHandsetDecision(true)}
                        className="py-2.5 text-xs font-semibold text-white bg-[#16A34A] hover:bg-[#15803D] rounded-md cursor-pointer"
                      >
                        {submitting ? 'Verifying Callback...' : 'Authorize PIN'}
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-[#9299A6] text-center">
                    Your PIN is never stored or transmitted. Confirmation dispatches a server-verified Daraja callback for double-entry ledger settlement.
                  </p>
                </div>
              )}

              {step === 'done' && pendingStk && (
                <div className="py-4 text-center space-y-4">
                  <CheckCircle2 className="w-12 h-12 text-[#16A34A] mx-auto" />
                  <div>
                    <h3 className="font-display font-bold text-lg text-white">
                      Deposit Confirmed & Reconciled
                    </h3>
                    <p className="text-sm text-[#C5CAD3] mt-1">
                      KSh {pendingStk.amountKes.toLocaleString()} credited to your Sandbox KES balance.
                    </p>
                    <p className="text-xs font-mono text-[#9299A6] mt-2">
                      M-PESA Receipt: {receipt} · Ref: {pendingStk.checkoutRequestId}
                    </p>
                  </div>
                  <div className="flex items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={resetModal}
                      className="px-4 py-2 text-xs font-semibold text-[#C5CAD3] bg-white/5 hover:bg-white/10 rounded-md cursor-pointer"
                    >
                      New Deposit
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        resetModal();
                        onClose();
                      }}
                      className="px-5 py-2 text-xs font-semibold text-white bg-[#F12E3B] hover:bg-[#D9202D] rounded-md cursor-pointer"
                    >
                      Return to Flight Deck
                    </button>
                  </div>
                </div>
              )}

              {step === 'failed' && (
                <div className="py-4 text-center space-y-4">
                  <XCircle className="w-12 h-12 text-[#F12E3B] mx-auto" />
                  <div>
                    <h3 className="font-display font-bold text-lg text-white">
                      STK Request Cancelled
                    </h3>
                    <p className="text-sm text-[#C5CAD3] mt-1">
                      No funds were credited. The failed callback has been recorded in your payment ledger.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={resetModal}
                    className="px-5 py-2 text-xs font-semibold text-white bg-[#F12E3B] hover:bg-[#D9202D] rounded-md cursor-pointer"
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
