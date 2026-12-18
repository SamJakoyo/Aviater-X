import { useState } from 'react';
import {
  Copy,
  Check,
  Share2,
  Bell,
  LogOut,
  RefreshCw,
  Download,
  Lock,
  Users,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type {
  ComplianceConfig,
  GameBetRecord,
  LedgerEntry,
  NavView,
  NotificationItem,
  PaymentTx,
  PromoCampaign,
  ReferralSummary,
  ReferredClientItem,
  UserProfile,
} from '../types.ts';

interface AccountViewsProps {
  view: Extract<NavView, 'history' | 'promotions' | 'referrals' | 'profile' | 'support'>;
  user: UserProfile | null;
  bets: GameBetRecord[];
  payments: PaymentTx[];
  ledger: LedgerEntry[];
  notifications: NotificationItem[];
  referralsList: ReferredClientItem[];
  referralSummary: ReferralSummary;
  promotions: PromoCampaign[];
  compliance: ComplianceConfig | null;
  onSignIn: () => void;
  onSignOut: () => void;
  onOpenDeposit: () => void;
  onOpenWithdraw: () => void;
  onRefreshUser: () => Promise<void>;
}

export default function AccountAndCommunityViews({
  view,
  user,
  bets,
  payments,
  ledger,
  notifications,
  referralsList,
  referralSummary,
  promotions,
  compliance,
  onSignIn,
  onSignOut,
  onOpenDeposit,
  onOpenWithdraw,
  onRefreshUser,
}: AccountViewsProps) {
  const [copied, setCopied] = useState(false);
  const [refInput, setRefInput] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Profile edit state
  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [dob, setDob] = useState(user?.dateOfBirth || '');

  // Support ticket state
  const [supEmail, setSupEmail] = useState(user?.email || '');
  const [supSubject, setSupSubject] = useState('');
  const [supCategory, setSupCategory] = useState('GENERAL');
  const [supMessage, setSupMessage] = useState('');

  const referralUrl = user
    ? `${window.location.origin}/?ref=${encodeURIComponent(user.referralCode)}`
    : '';

  const copyRefLink = () => {
    if (!referralUrl) return;
    navigator.clipboard?.writeText(referralUrl).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleApplyReferral = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    setErrMsg(null);
    const res = await authFetch('/api/referrals/apply', {
      method: 'POST',
      body: JSON.stringify({
        referralCode: refInput,
        deviceFingerprint: navigator.userAgent.slice(0, 60),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrMsg(data.error || 'Could not apply referral code.');
    } else {
      setStatusMsg(data.message);
      setRefInput('');
      await onRefreshUser();
    }
  };

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    setErrMsg(null);
    const res = await authFetch('/api/me', {
      method: 'PATCH',
      body: JSON.stringify({
        displayName: displayName || user?.displayName,
        phone: phone || undefined,
        dateOfBirth: dob || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrMsg(data.error || 'Profile update failed.');
    } else {
      setStatusMsg('Profile & verification details saved.');
      await onRefreshUser();
    }
  };

  const handleSelfExclude = async () => {
    setStatusMsg(null);
    setErrMsg(null);
    const res = await authFetch('/api/me', {
      method: 'PATCH',
      body: JSON.stringify({ selfExclude: true }),
    });
    if (res.ok) {
      setStatusMsg('Self-exclusion activated on your account. Contact Support to request a review.');
      await onRefreshUser();
    }
  };

  const handleDemoTopup = async () => {
    const res = await authFetch('/api/me/demo-topup', { method: 'POST' });
    if (res.ok) {
      setStatusMsg('Added +10,000 KES in Free-to-Play Demo Credits.');
      await onRefreshUser();
    }
  };

  const handleMarkNotificationsRead = async () => {
    await authFetch('/api/me/notifications/read', { method: 'POST' });
    await onRefreshUser();
  };

  const handleSupportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    setErrMsg(null);
    const res = await authFetch('/api/support', {
      method: 'POST',
      body: JSON.stringify({
        email: supEmail || user?.email,
        subject: supSubject,
        category: supCategory,
        message: supMessage,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrMsg(data.error || 'Unable to submit ticket.');
    } else {
      setStatusMsg(`Support ticket #${data.ticket.id} submitted. Our team will review it shortly.`);
      setSupSubject('');
      setSupMessage('');
    }
  };

  const exportLedgerCsv = () => {
    const header = 'Date,GroupID,AccountType,Direction,Amount,BalanceAfter,Reference,Description\n';
    const rows = ledger
      .map(
        (l) =>
          `"${l.createdAt}","${l.entryGroupId}","${l.accountType}","${l.direction}",${l.amount},${l.balanceAfter},"${l.referenceId}","${l.description.replace(/"/g, '""')}"`,
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'aviator-x-ledger.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#080A10] text-white pb-20 md:pb-12">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-8 space-y-6">
        {statusMsg && (
          <div className="p-3.5 rounded-lg bg-[#16A34A]/15 border border-[#16A34A]/40 text-xs text-white">
            {statusMsg}
          </div>
        )}
        {errMsg && (
          <div className="p-3.5 rounded-lg bg-[#F12E3B]/15 border border-[#F12E3B]/40 text-xs text-white">
            {errMsg}
          </div>
        )}

        {/* 1. GAME HISTORY & DOUBLE-ENTRY LEDGER */}
        {view === 'history' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <h1 className="font-display font-bold text-3xl text-white">
                  Game History & Accounting Ledger
                </h1>
                <p className="text-sm text-[#9299A6] mt-1">
                  Immutable double-entry ledger, settled rounds, and M-PESA transactions.
                </p>
              </div>
              {user && (
                <button
                  type="button"
                  onClick={exportLedgerCsv}
                  className="px-4 py-2 bg-[#141720] hover:bg-[#1A1F2C] border border-white/10 rounded-md text-xs font-semibold text-[#C5CAD3] flex items-center gap-2 self-start cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export Ledger CSV</span>
                </button>
              )}
            </div>

            {!user ? (
              <div className="p-10 rounded-xl bg-[#141720] border border-white/10 text-center space-y-4">
                <p className="text-sm text-[#C5CAD3]">
                  Sign in to access your persistent PostgreSQL game history, M-PESA receipts, and double-entry ledger.
                </p>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="px-5 py-2.5 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-sm font-semibold rounded-md cursor-pointer"
                >
                  Sign In with Google
                </button>
              </div>
            ) : (
              <div className="space-y-6">
                {/* Recent Game Bets */}
                <div className="rounded-xl bg-[#141720] border border-white/10 overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-white/10 font-display font-bold text-base">
                    Settled Game Rounds ({bets.length})
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-[#080A10] text-[#9299A6]">
                        <tr>
                          <th className="px-4 py-2.5">Game</th>
                          <th className="px-4 py-2.5">Account</th>
                          <th className="px-4 py-2.5 text-right">Stake</th>
                          <th className="px-4 py-2.5 text-right">Multiplier</th>
                          <th className="px-4 py-2.5 text-right">Payout</th>
                          <th className="px-4 py-2.5">Status</th>
                          <th className="px-4 py-2.5">Time</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 font-mono tabular-nums">
                        {bets.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="px-4 py-6 text-center font-sans text-[#9299A6]">
                              No settled bets yet. Launch Aviator, Crash, or Casino games to log history.
                            </td>
                          </tr>
                        ) : (
                          bets.map((b) => (
                            <tr key={b.id} className="hover:bg-white/[0.02]">
                              <td className="px-4 py-2.5 font-sans font-medium text-white">{b.gameSlug}</td>
                              <td className="px-4 py-2.5 font-sans text-[#9299A6]">{b.accountType}</td>
                              <td className="px-4 py-2.5 text-right">KSh {b.stake.toLocaleString()}</td>
                              <td className="px-4 py-2.5 text-right">
                                {b.cashoutMultiplier ? `${b.cashoutMultiplier.toFixed(2)}x` : '—'}
                              </td>
                              <td className="px-4 py-2.5 text-right text-white">
                                KSh {b.payout.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </td>
                              <td
                                className={`px-4 py-2.5 font-sans font-semibold ${
                                  b.status === 'CASHED_OUT' || b.status === 'WON'
                                    ? 'text-[#16A34A]'
                                    : b.status === 'LOST'
                                      ? 'text-[#F12E3B]'
                                      : 'text-amber-400'
                                }`}
                              >
                                {b.status}
                              </td>
                              <td className="px-4 py-2.5 text-[#9299A6]">
                                {new Date(b.createdAt).toLocaleString()}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* M-PESA Payment Transactions */}
                <div className="rounded-xl bg-[#141720] border border-white/10 overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between">
                    <span className="font-display font-bold text-base">
                      M-PESA Daraja Transactions ({payments.length})
                    </span>
                    <button
                      type="button"
                      onClick={onOpenDeposit}
                      className="text-xs font-semibold text-[#16A34A] hover:text-white cursor-pointer"
                    >
                      + New STK Push Deposit
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-[#080A10] text-[#9299A6]">
                        <tr>
                          <th className="px-4 py-2.5">CheckoutRequestID</th>
                          <th className="px-4 py-2.5">Environment</th>
                          <th className="px-4 py-2.5">Phone</th>
                          <th className="px-4 py-2.5 text-right">Amount</th>
                          <th className="px-4 py-2.5">Receipt</th>
                          <th className="px-4 py-2.5">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 font-mono tabular-nums">
                        {payments.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="px-4 py-6 text-center font-sans text-[#9299A6]">
                              No M-PESA transactions recorded yet.
                            </td>
                          </tr>
                        ) : (
                          payments.map((tx) => (
                            <tr key={tx.id}>
                              <td className="px-4 py-2.5 text-[#C5CAD3]">{tx.checkoutRequestId}</td>
                              <td className="px-4 py-2.5 font-sans text-[#9299A6]">{tx.environment}</td>
                              <td className="px-4 py-2.5">{tx.phone}</td>
                              <td className="px-4 py-2.5 text-right text-white">
                                KSh {tx.amountKes.toLocaleString()}
                              </td>
                              <td className="px-4 py-2.5 text-[#C5CAD3]">{tx.mpesaReceipt || '—'}</td>
                              <td
                                className={`px-4 py-2.5 font-sans font-semibold ${
                                  tx.status === 'COMPLETED'
                                    ? 'text-[#16A34A]'
                                    : tx.status === 'FAILED'
                                      ? 'text-[#F12E3B]'
                                      : 'text-amber-400'
                                }`}
                              >
                                {tx.status}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 2. PROMOTIONS (COMPLIANCE-GATED PROMOTIONAL CREDIT ENGINE) */}
        {view === 'promotions' && (
          <div className="space-y-6">
            <div>
              <h1 className="font-display font-bold text-3xl text-white">
                Promotional Credit Engine
              </h1>
              <p className="text-sm text-[#9299A6] mt-1">
                Configurable promotional offers with strictly segregated accounting and regulatory compliance locks.
              </p>
            </div>

            <div className="p-4 rounded-lg bg-[#141720] border border-[#F12E3B]/40 flex items-start gap-3 text-xs text-[#C5CAD3]">
              <Lock className="w-4 h-4 text-[#F12E3B] shrink-0 mt-0.5" />
              <p>
                <strong className="text-white">Regulatory Compliance Gate:</strong> Proposed deposit-linked welcome and referral campaigns remain disabled until Kenyan gambling counsel and the Gambling Regulatory Authority confirm that the exact offers and mechanics are permitted. Promotional credits cannot be withdrawn, transferred, or converted directly into cash.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {promotions.map((promo) => (
                <div
                  key={promo.id}
                  className="p-6 rounded-xl bg-[#141720] border border-white/10 space-y-4 flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs text-[#9299A6]">
                      <span>{promo.campaignType} CAMPAIGN · CODE {promo.code}</span>
                      <span className="font-semibold text-amber-400">
                        {promo.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <h2 className="font-display font-bold text-xl text-white">{promo.name}</h2>
                    <p className="text-xs text-[#C5CAD3] leading-relaxed">{promo.eligibilityRules}</p>
                  </div>

                  <div className="grid grid-cols-3 gap-3 pt-4 border-t border-white/10 text-xs font-mono tabular-nums">
                    <div>
                      <div className="font-sans text-[#9299A6]">Proposed Rate</div>
                      <div className="text-base font-bold text-white mt-0.5">{promo.ratePercent}%</div>
                    </div>
                    <div>
                      <div className="font-sans text-[#9299A6]">Min Deposit</div>
                      <div className="text-base font-bold text-white mt-0.5">
                        KSh {promo.minDepositKes.toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[#9299A6]">Expiry Window</div>
                      <div className="text-base font-bold text-white mt-0.5">{promo.expiryDays} days</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 3. REFERRAL DASHBOARD */}
        {view === 'referrals' && (
          <div className="space-y-6">
            <div>
              <h1 className="font-display font-bold text-3xl text-white">
                Referral Management Dashboard
              </h1>
              <p className="text-sm text-[#9299A6] mt-1">
                Share your link and track clients who join and deposit.
              </p>
            </div>

            {!user ? (
              <div className="p-10 rounded-xl bg-[#141720] border border-white/10 text-center space-y-4">
                <p className="text-sm text-[#C5CAD3]">Sign in to generate your unique AVIATOR X referral code and share links.</p>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="px-5 py-2.5 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-sm font-semibold rounded-md cursor-pointer"
                >
                  Sign In
                </button>
              </div>
            ) : (
              <div className="space-y-6">
                {/* Performance Summary Cards (Joined, Deposited Clients, Client Revenue) */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="p-5 rounded-xl bg-[#141720] border border-white/10 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-[#9299A6]">
                      <span>Joined via Your Link</span>
                      <Users className="w-4 h-4 text-[#9299A6]" />
                    </div>
                    <div className="font-mono font-bold text-3xl text-white tabular-nums">
                      {referralSummary.totalJoined.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-[#9299A6]">Total referred signups</div>
                  </div>

                  <div className="p-5 rounded-xl bg-[#141720] border border-white/10 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-[#9299A6]">
                      <span>Joined &amp; Deposited</span>
                      <UserCheck className="w-4 h-4 text-[#28A909]" />
                    </div>
                    <div className="font-mono font-bold text-3xl text-white tabular-nums">
                      {referralSummary.depositedClientsCount.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-[#9299A6]">Clients who have deposited</div>
                  </div>

                  <div className="p-5 rounded-xl bg-[#141720] border border-[#28A909]/35 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-[#9299A6]">
                      <span>Client Revenue</span>
                      <Wallet className="w-4 h-4 text-[#28A909]" />
                    </div>
                    <div className="font-mono font-bold text-3xl text-[#28A909] tabular-nums">
                      KSh{' '}
                      {referralSummary.influencerRevenueKes.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </div>
                    <div className="text-[11px] text-[#9299A6]">From deposited clients</div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <div className="lg:col-span-7 p-6 rounded-xl bg-[#141720] border border-white/10 space-y-5">
                    <div>
                      <div className="text-xs text-[#9299A6]">Your Unique Referral Code</div>
                      <div className="font-mono font-bold text-2xl text-white mt-1">
                        {user.referralCode}
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <input
                        type="text"
                        readOnly
                        value={referralUrl}
                        className="flex-1 px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md font-mono text-xs text-[#C5CAD3]"
                      />
                      <button
                        type="button"
                        onClick={copyRefLink}
                        className="px-4 py-2.5 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                        <span>{copied ? 'Copied' : 'Copy Link'}</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-2.5 pt-2">
                      {[
                        {
                          name: 'WhatsApp',
                          href: `https://wa.me/?text=${encodeURIComponent(`Join me on AVIATOR X: ${referralUrl}`)}`,
                        },
                        {
                          name: 'Telegram',
                          href: `https://t.me/share/url?url=${encodeURIComponent(referralUrl)}&text=${encodeURIComponent('Join AVIATOR X')}`,
                        },
                        {
                          name: 'Facebook',
                          href: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(referralUrl)}`,
                        },
                      ].map((net) => (
                        <a
                          key={net.name}
                          href={net.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-4 py-2 bg-[#080A10] hover:bg-white/10 border border-white/10 rounded-md text-xs font-medium text-[#C5CAD3] flex items-center gap-1.5"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>Share on {net.name}</span>
                        </a>
                      ))}
                    </div>
                  </div>

                  <div className="lg:col-span-5 p-6 rounded-xl bg-[#141720] border border-white/10 space-y-4">
                    <h2 className="font-display font-bold text-lg text-white">Have a Referral Code?</h2>
                    {user.referredByCode ? (
                      <div className="text-xs text-[#C5CAD3]">
                        Linked to inviter code:{' '}
                        <span className="font-mono font-bold text-white">{user.referredByCode}</span>
                      </div>
                    ) : (
                      <form onSubmit={handleApplyReferral} className="space-y-3">
                        <input
                          type="text"
                          value={refInput}
                          onChange={(e) => setRefInput(e.target.value)}
                          placeholder="Enter AVX-XXXXXX"
                          className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md font-mono text-sm text-white uppercase"
                        />
                        <button
                          type="submit"
                          className="w-full py-2.5 bg-white/10 hover:bg-white/15 text-white text-xs font-semibold rounded-md cursor-pointer"
                        >
                          Link Referral Code
                        </button>
                      </form>
                    )}

                    <div className="pt-4 border-t border-white/10 space-y-2">
                      <div className="flex items-center justify-between text-xs font-semibold text-white">
                        <span>Your Clients ({referralsList.length})</span>
                        <span className="text-[#28A909] font-mono">
                          {referralSummary.depositedClientsCount} Deposited
                        </span>
                      </div>
                      {referralsList.length === 0 ? (
                        <div className="text-xs text-[#9299A6]">No referred registrations yet.</div>
                      ) : (
                        <div className="max-h-60 overflow-y-auto divide-y divide-white/5">
                          {referralsList.map((r) => (
                            <div
                              key={r.id}
                              className="flex items-center justify-between gap-2 text-xs py-2"
                            >
                              <div className="min-w-0">
                                <div className="text-white font-medium truncate">{r.referredName}</div>
                                <div className="text-[11px] text-[#9299A6]">
                                  {r.hasDeposited ? 'Deposited' : 'Joined'}
                                </div>
                              </div>
                              <div className="text-right font-mono tabular-nums shrink-0">
                                {r.hasDeposited ? (
                                  <span className="text-[#28A909] font-semibold">
                                    +KSh{' '}
                                    {r.revenueEarnedKes.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}
                                  </span>
                                ) : (
                                  <span className="text-[#9299A6]">—</span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 4. USER PROFILE, SEGREGATED WALLETS, AGE VERIFICATION & NOTIFICATIONS */}
        {view === 'profile' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <h1 className="font-display font-bold text-3xl text-white">
                  Account, Wallets & Security
                </h1>
                <p className="text-sm text-[#9299A6] mt-1">
                  Segregated accounting balances, 18+ age verification, notifications, and responsible gaming controls.
                </p>
              </div>
              {user && (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="px-4 py-2 bg-[#141720] hover:bg-[#1A1F2C] border border-white/10 rounded-md text-xs font-semibold text-[#C5CAD3] flex items-center gap-2 self-start cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              )}
            </div>

            {!user ? (
              <div className="p-10 rounded-xl bg-[#141720] border border-white/10 text-center space-y-4">
                <p className="text-sm text-[#C5CAD3]">
                  Sign in to sync your cross-platform AVIATOR X profile, wallets, and M-PESA Real deposits.
                </p>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="px-6 py-3 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-sm font-semibold rounded-md cursor-pointer"
                >
                  Sign In
                </button>
              </div>
            ) : (
              <>
                {/* 4 Segregated Balance Records */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="p-5 rounded-xl bg-[#141720] border border-white/10 space-y-2">
                    <div className="text-xs text-[#9299A6]">Free Demo Credits</div>
                    <div className="font-mono font-bold text-2xl tabular-nums text-white">
                      KSh {user.demoBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </div>
                    <button
                      type="button"
                      onClick={handleDemoTopup}
                      className="text-xs font-semibold text-[#C5CAD3] hover:text-white flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Add +10,000 Demo</span>
                    </button>
                  </div>

                  <div className="p-5 rounded-xl bg-[#141720] border border-white/10 space-y-2">
                    <div className="text-xs text-[#9299A6]">Real KES Balance</div>
                    <div className="font-mono font-bold text-2xl tabular-nums text-[#16A34A]">
                      KSh {user.sandboxCashBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </div>
                    <div className="flex items-center gap-3 pt-0.5">
                      <button
                        type="button"
                        onClick={onOpenDeposit}
                        className="text-xs font-semibold text-[#16A34A] hover:text-white cursor-pointer"
                      >
                        + Deposit
                      </button>
                      <button
                        type="button"
                        onClick={onOpenWithdraw}
                        className="text-xs font-semibold text-[#F12E3B] hover:text-white cursor-pointer"
                      >
                        Withdraw
                      </button>
                    </div>
                  </div>

                  <div className="p-5 rounded-xl bg-[#141720] border border-white/10 space-y-2">
                    <div className="text-xs text-[#9299A6]">Promotional Credits</div>
                    <div className="font-mono font-bold text-2xl tabular-nums text-[#C5CAD3]">
                      KSh {user.promoCreditBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </div>
                    <div className="text-[11px] text-[#9299A6]">Non-withdrawable · Gated</div>
                  </div>

                  <div className="p-5 rounded-xl bg-[#141720] border border-white/10 space-y-2">
                    <div className="text-xs text-[#9299A6]">Expired Promo Credits</div>
                    <div className="font-mono font-bold text-2xl tabular-nums text-[#9299A6]">
                      KSh {user.expiredPromoBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </div>
                    <div className="text-[11px] text-[#9299A6]">Archived ledger balance</div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {/* Profile & 18+ Verification Form */}
                  <form
                    onSubmit={handleUpdateProfile}
                    className="lg:col-span-6 p-6 rounded-xl bg-[#141720] border border-white/10 space-y-4"
                  >
                    <div className="flex items-center justify-between">
                      <h2 className="font-display font-bold text-lg text-white">
                        Pilot Profile & Age Verification
                      </h2>
                      <span className="text-xs font-mono text-[#9299A6]">
                        Role: {user.role} · KYC: {user.kycStatus}
                      </span>
                    </div>

                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs text-[#9299A6] mb-1">Display Name</label>
                        <input
                          type="text"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder={user.displayName}
                          className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md text-sm text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#9299A6] mb-1">Safaricom M-PESA Phone</label>
                        <input
                          type="tel"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          placeholder="254712345678"
                          className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md text-sm font-mono text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#9299A6] mb-1">
                          Date of Birth (18+ Eligibility Check · {user.ageVerified ? 'Verified 18+' : 'Pending'})
                        </label>
                        <input
                          type="date"
                          value={dob}
                          onChange={(e) => setDob(e.target.value)}
                          className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md text-sm font-mono text-white"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2">
                      <button
                        type="submit"
                        className="px-5 py-2.5 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-xs font-semibold rounded-md cursor-pointer"
                      >
                        Save Profile & Verify Age
                      </button>
                      <button
                        type="button"
                        onClick={handleSelfExclude}
                        className="text-xs text-[#9299A6] hover:text-[#F12E3B] cursor-pointer"
                      >
                        Activate Self-Exclusion
                      </button>
                    </div>
                  </form>

                  {/* Notifications Panel */}
                  <div className="lg:col-span-6 p-6 rounded-xl bg-[#141720] border border-white/10 space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display font-bold text-lg text-white flex items-center gap-2">
                        <Bell className="w-4 h-4 text-[#F12E3B]" />
                        <span>Notifications ({notifications.filter((n) => !n.read).length} unread)</span>
                      </h2>
                      <button
                        type="button"
                        onClick={handleMarkNotificationsRead}
                        className="text-xs text-[#C5CAD3] hover:text-white cursor-pointer"
                      >
                        Mark all read
                      </button>
                    </div>
                    <div className="space-y-2.5 max-h-[280px] overflow-y-auto">
                      {notifications.length === 0 ? (
                        <div className="text-xs text-[#9299A6]">No notifications yet.</div>
                      ) : (
                        notifications.map((n) => (
                          <div
                            key={n.id}
                            className={`p-3.5 rounded-lg border text-xs space-y-1 ${
                              n.read
                                ? 'bg-[#080A10]/60 border-white/5 text-[#9299A6]'
                                : 'bg-[#080A10] border-white/15 text-white'
                            }`}
                          >
                            <div className="flex justify-between font-semibold">
                              <span>{n.title}</span>
                              <span className="font-mono text-[10px] text-[#9299A6]">{n.category}</span>
                            </div>
                            <p className="text-[#C5CAD3] leading-relaxed">{n.message}</p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* 5. SUPPORT & RESPONSIBLE GAMING */}
        {view === 'support' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-6 space-y-5">
              <div>
                <h1 className="font-display font-bold text-3xl text-white">
                  Support & Responsible Gaming
                </h1>
                <p className="text-sm text-[#9299A6] mt-1">
                  Compliance disclosures, jurisdiction controls, and direct ticket support.
                </p>
              </div>
              <div className="p-5 rounded-xl bg-[#141720] border border-white/10 space-y-3 text-xs text-[#C5CAD3] leading-relaxed">
                <div className="font-display font-bold text-base text-white">
                  Operating Architecture & Compliance Disclosure
                </div>
                <p>
                  {compliance?.regulatoryNotice ||
                    'AVIATOR X runs in Free-to-Play Demonstration and Safaricom Daraja Sandbox mode. Production real-money wagering, withdrawals, and deposit-linked promotions remain disabled until required licenses and approvals are obtained.'}
                </p>
                <p>
                  Allowed demo/sandbox jurisdictions: {(compliance?.allowedJurisdictions || ['KE']).join(', ')} · Minimum verification age: {compliance?.minAge || 18}+.
                </p>
              </div>
            </div>

            <form
              onSubmit={handleSupportSubmit}
              className="lg:col-span-6 p-6 rounded-xl bg-[#141720] border border-white/10 space-y-4"
            >
              <h2 className="font-display font-bold text-lg text-white">Submit a Support Ticket</h2>
              <div>
                <label className="block text-xs text-[#9299A6] mb-1">Your Email</label>
                <input
                  type="email"
                  required
                  value={supEmail}
                  onChange={(e) => setSupEmail(e.target.value)}
                  placeholder="pilot@example.com"
                  className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md text-sm text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[#9299A6] mb-1">Category</label>
                  <select
                    value={supCategory}
                    onChange={(e) => setSupCategory(e.target.value)}
                    className="w-full px-3 py-2.5 bg-[#080A10] border border-white/15 rounded-md text-sm text-white"
                  >
                    <option value="GENERAL">General Inquiry</option>
                    <option value="MPESA_SANDBOX">M-PESA Real Deposits</option>
                    <option value="COMPLIANCE">Compliance / Self-Exclusion</option>
                    <option value="TECHNICAL">Technical Issue</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-[#9299A6] mb-1">Subject</label>
                  <input
                    type="text"
                    required
                    value={supSubject}
                    onChange={(e) => setSupSubject(e.target.value)}
                    placeholder="Short summary"
                    className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md text-sm text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-[#9299A6] mb-1">Message</label>
                <textarea
                  rows={4}
                  required
                  value={supMessage}
                  onChange={(e) => setSupMessage(e.target.value)}
                  placeholder="Describe how our support team can help..."
                  className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md text-sm text-white"
                />
              </div>
              <button
                type="submit"
                className="px-6 py-2.5 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-sm font-semibold rounded-md cursor-pointer"
              >
                Send Ticket
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
