import { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  auth,
  authFetch,
  clearPendingReferralCode,
  getFallbackPayments,
  getFallbackSessionUser,
  getFallbackWithdrawals,
  getPendingReferralCode,
  getSessionToken,
  isOwnerAdmin,
  isStaticHost404,
  logOut,
  parseJsonSafe,
  setPendingReferralCode,
} from './lib/firebase.ts';
import {
  isSupabaseConfigured,
  onSupabaseAuthChange,
  supabaseLoadSessionData,
  supabaseSyncGameBalance,
} from './lib/supabase.ts';
import {
  getAccountWalletRecord,
  loadActiveUserSnapshot,
  loadActiveView,
  reconcileUserWithLocalWallet,
  saveAccountWalletSnapshot,
  saveActiveUserSnapshot,
  saveActiveView,
  subscribeCrossTabAccountSync,
} from './lib/accountPersistence.ts';
import { computeLocalAnalytics, localAviatorEngine } from './lib/localAviatorEngine.ts';
import { trackPageView } from './lib/siteAnalytics.ts';
import Navbar from './components/Navbar.tsx';
import LandingPage from './components/LandingPage.tsx';
const DashboardView = lazy(() => import('./components/DashboardView.tsx'));
const AviatorGameView = lazy(() => import('./components/AviatorGameView.tsx'));
const AIIntelligenceView = lazy(() => import('./components/AIIntelligenceView.tsx'));
const AccountAndCommunityViews = lazy(() => import('./components/AccountAndCommunityViews.tsx'));
const AdminControlCenter = lazy(() => import('./components/AdminControlCenter.tsx'));
const MpesaDepositModal = lazy(() => import('./components/MpesaDepositModal.tsx'));
const WithdrawalModal = lazy(() => import('./components/WithdrawalModal.tsx'));
const AuthModal = lazy(() => import('./components/AuthModal.tsx'));
import type {
  AnalyticsSummary,
  AviatorSnapshot,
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
  WithdrawalRecord,
} from './types.ts';

const INITIAL_AVIATOR: AviatorSnapshot = {
  phase: 'BETTING',
  roundNumber: 10041,
  multiplier: 1.0,
  countdownMs: 5000,
  serverSeedHash: 'initializing',
  connectedClients: 1,
  bets: [],
  recentCrashes: [],
  chatMessages: [],
};

export default function App() {
  const [activeView, setActiveView] = useState<NavView>(() => loadActiveView('home'));
  const [depositOpen, setDepositOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [user, setUser] = useState<UserProfile | null>(() => loadActiveUserSnapshot());
  const [compliance, setCompliance] = useState<ComplianceConfig | null>(null);
  const [promotions, setPromotions] = useState<PromoCampaign[]>([]);
  const [faqs, setFaqs] = useState<{ q: string; a: string }[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [aviator, setAviator] = useState<AviatorSnapshot>(INITIAL_AVIATOR);

  // Authenticated user records
  const [bets, setBets] = useState<GameBetRecord[]>([]);
  const [payments, setPayments] = useState<PaymentTx[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [referralsList, setReferralsList] = useState<ReferredClientItem[]>([]);
  const [referralSummary, setReferralSummary] = useState<ReferralSummary>({
    totalJoined: 0,
    depositedClientsCount: 0,
    totalClientDepositsKes: 0,
    influencerRevenueKes: 0,
  });

  // Local guest demo session balance
  const [guestId] = useState(() => {
    const saved = localStorage.getItem('avx_guest_id');
    if (saved) return saved;
    const id = `guest-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem('avx_guest_id', id);
    return id;
  });
  const [guestDemoBalance, setGuestDemoBalance] = useState<number>(() => {
    const raw = localStorage.getItem('avx_guest_demo_bal');
    const parsed = raw ? Number(raw) : 50000;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 50000;
  });

  const wsRef = useRef<WebSocket | null>(null);
  const userUidRef = useRef<string | null>(null);
  userUidRef.current = user?.uid ?? null;

  const handleGuestBalanceChange = useCallback((delta: number) => {
    setGuestDemoBalance((prev) => {
      const next = Math.max(0, Number((prev + delta).toFixed(2)));
      localStorage.setItem('avx_guest_demo_bal', String(next));
      return next;
    });
  }, []);

  const handleLocalBalanceChange = useCallback(
    (delta: number, accountType: 'DEMO' | 'SANDBOX_CASH', reason = 'AVIATOR_ROUND') => {
      if (!Number.isFinite(delta) || delta === 0) return;

      if (!userUidRef.current) {
        if (accountType === 'DEMO') {
          handleGuestBalanceChange(delta);
        }
        return;
      }

      setUser((prev) => {
        if (!prev) return prev;
        const nextUser: UserProfile =
          accountType === 'SANDBOX_CASH'
            ? {
                ...prev,
                sandboxCashBalance: Math.max(
                  0,
                  Number((prev.sandboxCashBalance + delta).toFixed(2)),
                ),
              }
            : {
                ...prev,
                demoBalance: Math.max(0, Number((prev.demoBalance + delta).toFixed(2))),
              };
        saveActiveUserSnapshot(nextUser, { dirty: true });
        return nextUser;
      });

      // Persist asynchronously to server database (Cloud SQL / Supabase / signed cookie)
      void authFetch('/api/wallet/sync-round', {
        method: 'POST',
        body: JSON.stringify({
          accountType,
          delta: Number(delta.toFixed(2)),
          reason,
        }),
      })
        .then(async (res) => {
          const { parsed, rawText } = await parseJsonSafe<{
            demoBalance?: number;
            sandboxCashBalance?: number;
          }>(res);
          if (isStaticHost404(res, rawText, parsed as Record<string, unknown> | null)) {
            if (isSupabaseConfigured) {
              await supabaseSyncGameBalance({ accountType, delta, reason });
            }
            return;
          }
          if (res.ok && parsed && typeof parsed.demoBalance === 'number') {
            setUser((prev) => {
              if (!prev) return prev;
              const synced: UserProfile = {
                ...prev,
                demoBalance: parsed.demoBalance ?? prev.demoBalance,
                sandboxCashBalance: parsed.sandboxCashBalance ?? prev.sandboxCashBalance,
              };
              saveActiveUserSnapshot(synced, { dirty: false, lastServerSyncAt: Date.now() });
              return synced;
            });
          } else if (isSupabaseConfigured) {
            await supabaseSyncGameBalance({ accountType, delta, reason });
          }
        })
        .catch(() => {
          if (isSupabaseConfigured) {
            void supabaseSyncGameBalance({ accountType, delta, reason });
          }
        });
    },
    [handleGuestBalanceChange],
  );

  const fetchAnalytics = useCallback(async () => {
    try {
      const res = await fetch('/api/analytics/summary');
      const { parsed, rawText } = await parseJsonSafe<AnalyticsSummary>(res);
      if (isStaticHost404(res, rawText, parsed as Record<string, unknown> | null)) {
        setAnalytics(computeLocalAnalytics(localAviatorEngine.getRecentCrashes()));
        return;
      }
      if (res.ok && parsed) {
        setAnalytics(parsed);
      }
    } catch {
      if (localAviatorEngine.isRunning()) {
        setAnalytics(computeLocalAnalytics(localAviatorEngine.getRecentCrashes()));
      }
    }
  }, []);

  const refreshUserAccount = useCallback(async () => {
    if (isSupabaseConfigured) {
      try {
        const sb = await supabaseLoadSessionData();
        if (!sb) {
          const fallbackUser = getFallbackSessionUser();
          if (fallbackUser) {
            const savedWallet = getAccountWalletRecord(fallbackUser.email);
            const hydrated = savedWallet
              ? {
                  ...fallbackUser,
                  demoBalance: savedWallet.demoBalance,
                  sandboxCashBalance: savedWallet.sandboxCashBalance,
                }
              : fallbackUser;
            setUser(hydrated);
            saveActiveUserSnapshot(hydrated);
            setPayments(getFallbackPayments(fallbackUser.email));
            setWithdrawals(getFallbackWithdrawals(fallbackUser.email));
          } else if (!getSessionToken()) {
            setUser(null);
            saveActiveUserSnapshot(null);
            setPayments([]);
            setWithdrawals([]);
            setReferralsList([]);
            setReferralSummary({
              totalJoined: 0,
              depositedClientsCount: 0,
              totalClientDepositsKes: 0,
              influencerRevenueKes: 0,
            });
          }
          return;
        }
        const reconciledSb = reconcileUserWithLocalWallet(sb.user, { authoritative: true });
        setUser(reconciledSb);
        saveActiveUserSnapshot(reconciledSb, { lastServerSyncAt: Date.now() });
        setPayments(sb.payments);
        setWithdrawals(sb.withdrawals);
        setReferralsList(sb.referrals);
        setReferralSummary(sb.referralSummary);

        // Also enrich from /api/me on Vercel/Express so service-role referral stats load even before RPC setup
        try {
          const meRes = await authFetch('/api/me');
          const { parsed: meData } = await parseJsonSafe<{
            referrals?: ReferredClientItem[];
            referralSummary?: ReferralSummary;
          }>(meRes);
          if (meRes.ok && meData?.referrals) {
            setReferralsList(meData.referrals);
            if (meData.referralSummary) setReferralSummary(meData.referralSummary);
          }
        } catch {
          // Keep Supabase session data
        }
        return;
      } catch {
        // Transient network/restart failure — preserve current session state
        return;
      }
    }

    try {
      const res = await authFetch('/api/me');
      if (res.status === 401) {
        if (!getSessionToken() && !auth.currentUser) {
          setUser(null);
          saveActiveUserSnapshot(null);
          setBets([]);
          setPayments([]);
          setWithdrawals([]);
          setLedger([]);
          setNotifications([]);
          setReferralsList([]);
          setReferralSummary({
            totalJoined: 0,
            depositedClientsCount: 0,
            totalClientDepositsKes: 0,
            influencerRevenueKes: 0,
          });
        }
        return;
      }
      const { parsed: data, rawText } = await parseJsonSafe<{
        user?: UserProfile;
        walletAuthoritative?: boolean;
        bets?: GameBetRecord[];
        payments?: PaymentTx[];
        withdrawals?: WithdrawalRecord[];
        ledger?: LedgerEntry[];
        notifications?: NotificationItem[];
        referrals?: ReferredClientItem[];
        referralSummary?: ReferralSummary;
      }>(res);

      if (isStaticHost404(res, rawText, data as Record<string, unknown> | null)) {
        const fallbackUser = getFallbackSessionUser();
        if (fallbackUser) {
          const hydrated = reconcileUserWithLocalWallet(fallbackUser, { authoritative: false });
          setUser(hydrated);
          saveActiveUserSnapshot(hydrated);
          setWithdrawals(getFallbackWithdrawals(fallbackUser.email));
          setPayments(getFallbackPayments(fallbackUser.email));
        }
        return;
      }

      if (!res.ok || !data?.user) return;
      const reconciledUser = reconcileUserWithLocalWallet(data.user, {
        authoritative: Boolean(data.walletAuthoritative),
      });
      setUser(reconciledUser);
      saveActiveUserSnapshot(reconciledUser, {
        lastServerSyncAt: data.walletAuthoritative ? Date.now() : undefined,
      });
      saveAccountWalletSnapshot(reconciledUser, {
        dirty: data.walletAuthoritative ? false : undefined,
        lastServerSyncAt: data.walletAuthoritative ? Date.now() : undefined,
      });
      setBets(data.bets || []);
      setPayments(data.payments || []);
      setWithdrawals(data.withdrawals || []);
      setLedger(data.ledger || []);
      setNotifications(data.notifications || []);
      const refs = data.referrals || [];
      setReferralsList(refs);
      if (data.referralSummary) {
        setReferralSummary(data.referralSummary);
      } else {
        const depClients = refs.filter((r) => r.hasDeposited);
        const totalDeps = depClients.reduce((s, r) => s + Number(r.totalDepositedKes || 0), 0);
        setReferralSummary({
          totalJoined: refs.length,
          depositedClientsCount: depClients.length,
          totalClientDepositsKes: Number(totalDeps.toFixed(2)),
          influencerRevenueKes: Number((totalDeps * 0.35).toFixed(2)),
        });
      }
    } catch {
      const fallbackUser = getFallbackSessionUser();
      if (fallbackUser) {
        const savedWallet = getAccountWalletRecord(fallbackUser.email);
        const hydrated = savedWallet
          ? {
              ...fallbackUser,
              demoBalance: savedWallet.demoBalance,
              sandboxCashBalance: savedWallet.sandboxCashBalance,
            }
          : fallbackUser;
        setUser(hydrated);
        saveActiveUserSnapshot(hydrated);
        setWithdrawals(getFallbackWithdrawals(fallbackUser.email));
        setPayments(getFallbackPayments(fallbackUser.email));
      }
      // Transient network/restart error — keep current state silently until next sync
    }
  }, []);

  const fetchBootstrap = useCallback(async () => {
    if (isSupabaseConfigured) {
      void refreshUserAccount();
    }
    try {
      const res = await authFetch('/api/bootstrap');
      const { parsed: data, rawText } = await parseJsonSafe<{
        compliance?: ComplianceConfig;
        promotions?: PromoCampaign[];
        content?: { faqs?: { items?: { q: string; a: string }[] } };
        aviator?: AviatorSnapshot;
        user?: UserProfile;
        walletAuthoritative?: boolean;
      }>(res);

      if (isStaticHost404(res, rawText, data as Record<string, unknown> | null)) {
        if (!isSupabaseConfigured) {
          const fallbackUser = getFallbackSessionUser();
          if (fallbackUser) {
            const hydrated = reconcileUserWithLocalWallet(fallbackUser, { authoritative: false });
            setUser(hydrated);
            saveActiveUserSnapshot(hydrated);
            setWithdrawals(getFallbackWithdrawals(fallbackUser.email));
            setPayments(getFallbackPayments(fallbackUser.email));
          }
        }
        return;
      }

      if (!res.ok || !data) return;
      if (data.compliance) setCompliance(data.compliance);
      if (data.promotions) setPromotions(data.promotions);
      if (data.content?.faqs?.items) setFaqs(data.content.faqs.items);
      if (data.aviator) setAviator(data.aviator);
      if (!isSupabaseConfigured && data.user) {
        const reconciled = reconcileUserWithLocalWallet(data.user, {
          authoritative: Boolean(data.walletAuthoritative),
        });
        setUser(reconciled);
        saveActiveUserSnapshot(reconciled);
        void refreshUserAccount();
      }
    } catch {
      if (!isSupabaseConfigured) {
        const fallbackUser = getFallbackSessionUser();
        if (fallbackUser) {
          setUser(fallbackUser);
          setWithdrawals(getFallbackWithdrawals(fallbackUser.email));
          setPayments(getFallbackPayments(fallbackUser.email));
        }
      }
      // Transient network/restart error — local flight engine fallback keeps UI active
    }
  }, [refreshUserAccount]);

  // Capture referral attribution code (?ref=AVX-XXXXXX) from incoming share links
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const ref = (params.get('ref') || '').trim().toUpperCase();
      if (/^[A-Z0-9-]{4,24}$/.test(ref)) {
        setPendingReferralCode(ref);
      }
    } catch {
      // Ignore malformed URL params
    }
  }, []);

  // Auto-link pending referral code once the user signs in (if not already linked)
  useEffect(() => {
    if (!user || user.referredByCode) return;
    const pending = getPendingReferralCode();
    if (!pending || pending === user.referralCode.toUpperCase()) {
      if (pending === user.referralCode.toUpperCase()) clearPendingReferralCode();
      return;
    }
    void authFetch('/api/referrals/apply', {
      method: 'POST',
      body: JSON.stringify({
        referralCode: pending,
        deviceFingerprint: navigator.userAgent.slice(0, 60),
      }),
    })
      .then((res) => {
        clearPendingReferralCode();
        if (res.ok) void refreshUserAccount();
      })
      .catch(() => undefined);
  }, [user?.uid, user?.referredByCode, user?.referralCode, refreshUserAccount]);

  // Persist active view across refreshes and track live page views
  useEffect(() => {
    saveActiveView(activeView);
    trackPageView(activeView);
  }, [activeView]);

  // Initial bootstrap + Auth subscription + Cross-tab localStorage wallet/session sync
  useEffect(() => {
    void fetchBootstrap();
    void fetchAnalytics();

    const unsubSupabase = isSupabaseConfigured
      ? onSupabaseAuthChange(() => {
          void refreshUserAccount();
        })
      : () => {};

    const unsubFirebase = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser && !isSupabaseConfigured) {
        void refreshUserAccount();
      }
    });

    const unsubCrossTab = subscribeCrossTabAccountSync((syncedUser) => {
      setUser(syncedUser);
    });

    return () => {
      unsubSupabase();
      unsubFirebase();
      unsubCrossTab();
    };
  }, [fetchBootstrap, fetchAnalytics, refreshUserAccount]);

  // Real-time WebSocket client for Aviator rounds, with automatic local flight engine fallback on static hosts
  useEffect(() => {
    let closed = false;
    let openedOnce = false;
    let failedAttempts = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const startLocalFallback = () => {
      if (closed || localAviatorEngine.isRunning()) return;
      localAviatorEngine.start({
        onSnapshot: (snap) => {
          if (!closed) setAviator(snap);
        },
        onCrash: (crashes) => {
          if (!closed) setAnalytics(computeLocalAnalytics(crashes));
        },
        onBalanceDelta: (delta, acctType) => {
          handleLocalBalanceChange(delta, acctType);
        },
      });
    };

    const connect = () => {
      if (closed) return;
      let ws: WebSocket;
      try {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${proto}//${window.location.host}/ws/aviator`);
      } catch {
        startLocalFallback();
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        openedOnce = true;
        failedAttempts = 0;
        if (localAviatorEngine.isRunning()) {
          localAviatorEngine.stop();
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'aviator:init') {
            setAviator(msg.payload);
          } else if (msg.type === 'aviator:phase') {
            setAviator((prev) => ({
              ...prev,
              phase: msg.payload.phase,
              roundNumber: msg.payload.roundNumber,
              countdownMs: msg.payload.countdownMs ?? 0,
              multiplier: msg.payload.multiplier ?? 1.0,
              serverSeedHash: msg.payload.serverSeedHash ?? prev.serverSeedHash,
              bets: msg.payload.bets ?? prev.bets,
            }));
          } else if (msg.type === 'aviator:tick') {
            setAviator((prev) => ({
              ...prev,
              phase: 'FLYING',
              multiplier: msg.payload.multiplier,
            }));
          } else if (msg.type === 'aviator:crash') {
            setAviator((prev) => ({
              ...prev,
              phase: 'CRASHED',
              multiplier: msg.payload.crashMultiplier,
              recentCrashes: msg.payload.recentCrashes ?? prev.recentCrashes,
              bets: msg.payload.bets ?? prev.bets,
            }));
            void fetchAnalytics();
            if (userUidRef.current) void refreshUserAccount();
          } else if (msg.type === 'aviator:bets') {
            setAviator((prev) => ({ ...prev, bets: msg.payload }));
          } else if (msg.type === 'aviator:presence') {
            setAviator((prev) => ({ ...prev, connectedClients: msg.payload.connectedClients }));
          } else if (msg.type === 'chat:message') {
            setAviator((prev) => ({
              ...prev,
              chatMessages: [...prev.chatMessages.slice(-29), msg.payload],
            }));
          } else if (msg.type === 'payment:updated') {
            if (userUidRef.current && msg.payload.uid === userUidRef.current) {
              void refreshUserAccount();
            }
          }
        } catch {
          // Ignore malformed WS message
        }
      };

      ws.onclose = () => {
        if (closed) return;
        if (!openedOnce) {
          failedAttempts += 1;
          // Static hosts (e.g. Vercel) do not support WebSockets — activate live local engine right away
          startLocalFallback();
          if (failedAttempts < 2) {
            reconnectTimer = setTimeout(connect, 4000);
          }
        } else {
          reconnectTimer = setTimeout(connect, 2200);
        }
      };
    };

    connect();
    // Safety net: if WebSocket has neither opened nor closed within 1.5s, start local engine so chart never stalls
    const bootGuard = setTimeout(() => {
      if (!openedOnce && !closed) {
        startLocalFallback();
      }
    }, 1500);

    return () => {
      closed = true;
      clearTimeout(bootGuard);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      localAviatorEngine.stop();
    };
  }, [fetchAnalytics, refreshUserAccount, handleLocalBalanceChange]);

  // Smooth local countdown interpolation during BETTING phase
  useEffect(() => {
    if (aviator.phase !== 'BETTING' || localAviatorEngine.isRunning()) return;
    const timer = setInterval(() => {
      setAviator((prev) =>
        prev.phase === 'BETTING'
          ? { ...prev, countdownMs: Math.max(0, prev.countdownMs - 100) }
          : prev,
      );
    }, 100);
    return () => clearInterval(timer);
  }, [aviator.phase, aviator.roundNumber]);

  const handleOpenSignIn = () => {
    setAuthModalOpen(true);
  };

  const handleSignOut = async () => {
    await logOut();
    setUser(null);
    setBets([]);
    setPayments([]);
    setWithdrawals([]);
    setLedger([]);
    setNotifications([]);
    setReferralsList([]);
    if (activeView === 'admin') setActiveView('home');
  };

  const handleNavigate = (view: NavView) => {
    if (view === 'admin' && !isOwnerAdmin(user)) {
      setActiveView('dashboard');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setActiveView(view);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSendChat = (text: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'chat:send',
          displayName: user?.displayName || 'Guest Pilot',
          text,
        }),
      );
    } else if (localAviatorEngine.isRunning()) {
      localAviatorEngine.sendChat(user?.displayName || 'Guest Pilot', text);
    }
  };

  return (
    <div className="min-h-screen bg-[#080A10] text-white">
      <Navbar
        activeView={activeView}
        onNavigate={handleNavigate}
        user={user}
        onSignIn={handleOpenSignIn}
        onOpenDeposit={() => setDepositOpen(true)}
      />

      {activeView === 'home' && (
        <LandingPage
          analytics={analytics}
          compliance={compliance}
          faqs={faqs}
          aviator={aviator}
          user={user}
          bets={bets}
          notifications={notifications}
          guestDemoBalance={guestDemoBalance}
          onNavigate={handleNavigate}
          onOpenDeposit={() => setDepositOpen(true)}
          onOpenWithdraw={() => setWithdrawOpen(true)}
          onSignIn={handleOpenSignIn}
        />
      )}

      <Suspense
        fallback={
          <div className="min-h-[60vh] flex items-center justify-center">
            <div className="w-7 h-7 rounded-full border-2 border-[#F12E3B] border-t-transparent animate-spin" />
          </div>
        }
      >
        {activeView === 'dashboard' && (
          <DashboardView
            user={user}
            aviator={aviator}
            bets={bets}
            notifications={notifications}
            analytics={analytics}
            guestDemoBalance={guestDemoBalance}
            onNavigate={handleNavigate}
            onOpenDeposit={() => setDepositOpen(true)}
            onOpenWithdraw={() => setWithdrawOpen(true)}
            onSignIn={handleOpenSignIn}
          />
        )}

        {activeView === 'aviator' && (
          <AviatorGameView
            aviator={aviator}
            user={user}
            guestDemoBalance={guestDemoBalance}
            onGuestBalanceChange={handleGuestBalanceChange}
            onLocalBalanceChange={handleLocalBalanceChange}
            onRefreshUser={refreshUserAccount}
            onOpenDeposit={() => setDepositOpen(true)}
            onOpenWithdraw={() => setWithdrawOpen(true)}
            onOpenAnalyzer={() => handleNavigate('ai')}
            onSendChat={handleSendChat}
            guestId={guestId}
          />
        )}

        {activeView === 'ai' && (
          <AIIntelligenceView
            aviator={aviator}
            analytics={analytics}
            onRefreshAnalytics={fetchAnalytics}
            onNavigateToAviator={() => handleNavigate('aviator')}
          />
        )}

        {(activeView === 'history' ||
          activeView === 'promotions' ||
          activeView === 'referrals' ||
          activeView === 'profile' ||
          activeView === 'support') && (
          <AccountAndCommunityViews
            view={activeView}
            user={user}
            bets={bets}
            payments={payments}
            ledger={ledger}
            notifications={notifications}
            referralsList={referralsList}
            referralSummary={referralSummary}
            promotions={promotions}
            compliance={compliance}
            onSignIn={handleOpenSignIn}
            onSignOut={handleSignOut}
            onOpenDeposit={() => setDepositOpen(true)}
            onOpenWithdraw={() => setWithdrawOpen(true)}
            onRefreshUser={refreshUserAccount}
          />
        )}

        {activeView === 'admin' && isOwnerAdmin(user) && (
          <AdminControlCenter user={user} onGlobalRefresh={fetchBootstrap} />
        )}

        {depositOpen && (
          <MpesaDepositModal
            open={depositOpen}
            onClose={() => setDepositOpen(false)}
            user={user}
            onSignIn={handleOpenSignIn}
            onBalanceUpdated={refreshUserAccount}
          />
        )}

        {withdrawOpen && (
          <WithdrawalModal
            open={withdrawOpen}
            onClose={() => setWithdrawOpen(false)}
            user={user}
            withdrawals={withdrawals}
            onSignIn={handleOpenSignIn}
            onBalanceUpdated={refreshUserAccount}
          />
        )}

        {authModalOpen && (
          <AuthModal
            open={authModalOpen}
            onClose={() => setAuthModalOpen(false)}
            onAuthenticated={async (authenticatedUser) => {
              if (authenticatedUser) {
                const hydrated = reconcileUserWithLocalWallet(authenticatedUser, {
                  authoritative: false,
                });
                setUser(hydrated);
                saveActiveUserSnapshot(hydrated);
              }
              if (activeView === 'home') {
                setActiveView('dashboard');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }
              await refreshUserAccount();
            }}
          />
        )}
      </Suspense>
    </div>
  );
}
