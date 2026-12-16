import { useState, useEffect, useRef, useCallback } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, authFetch, logOut, signInWithGoogle } from './lib/firebase.ts';
import Navbar from './components/Navbar.tsx';
import LandingPage from './components/LandingPage.tsx';
import DashboardView from './components/DashboardView.tsx';
import AviatorGameView from './components/AviatorGameView.tsx';
import CrashGamesHub from './components/CrashGamesHub.tsx';
import CasinoGamesHub from './components/CasinoGamesHub.tsx';
import AIIntelligenceView from './components/AIIntelligenceView.tsx';
import AccountAndCommunityViews from './components/AccountAndCommunityViews.tsx';
import AdminControlCenter from './components/AdminControlCenter.tsx';
import MpesaDepositModal from './components/MpesaDepositModal.tsx';
import type {
  AnalyticsSummary,
  AviatorSnapshot,
  ComplianceConfig,
  GameBetRecord,
  GameCatalogItem,
  LedgerEntry,
  NavView,
  NotificationItem,
  PaymentTx,
  PromoCampaign,
  UserProfile,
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
  const [activeView, setActiveView] = useState<NavView>('home');
  const [selectedGameSlug, setSelectedGameSlug] = useState<string | undefined>(undefined);
  const [depositOpen, setDepositOpen] = useState(false);

  const [user, setUser] = useState<UserProfile | null>(null);
  const [games, setGames] = useState<GameCatalogItem[]>([]);
  const [compliance, setCompliance] = useState<ComplianceConfig | null>(null);
  const [promotions, setPromotions] = useState<PromoCampaign[]>([]);
  const [faqs, setFaqs] = useState<{ q: string; a: string }[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [aviator, setAviator] = useState<AviatorSnapshot>(INITIAL_AVIATOR);

  // Authenticated user records
  const [bets, setBets] = useState<GameBetRecord[]>([]);
  const [payments, setPayments] = useState<PaymentTx[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [referralsList, setReferralsList] = useState<
    {
      id: number;
      status: string;
      fraudRiskScore: number;
      rewardAmountKes: number;
      createdAt: string;
      referredEmail: string;
      referredName: string;
    }[]
  >([]);

  // Local guest demo session balance (strictly demo only; signed-in accounts sync to Cloud SQL)
  const [guestId] = useState(() => {
    const saved = localStorage.getItem('avx_guest_id');
    if (saved) return saved;
    const id = `guest-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem('avx_guest_id', id);
    return id;
  });
  const [guestDemoBalance, setGuestDemoBalance] = useState<number>(() => {
    const raw = localStorage.getItem('avx_guest_demo_bal');
    const parsed = raw ? Number(raw) : 10000;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 10000;
  });

  const wsRef = useRef<WebSocket | null>(null);
  const userUidRef = useRef<string | null>(null);
  userUidRef.current = user?.uid ?? null;

  const handleGuestBalanceChange = (delta: number) => {
    setGuestDemoBalance((prev) => {
      const next = Math.max(0, Number((prev + delta).toFixed(2)));
      localStorage.setItem('avx_guest_demo_bal', String(next));
      return next;
    });
  };

  const fetchAnalytics = useCallback(async () => {
    try {
      const res = await fetch('/api/analytics/summary');
      if (res.ok) {
        setAnalytics(await res.json());
      }
    } catch {
      // Quiet retry on next interaction
    }
  }, []);

  const fetchBootstrap = useCallback(async () => {
    try {
      const res = await authFetch('/api/bootstrap');
      if (!res.ok) return;
      const data = await res.json();
      if (data.games) setGames(data.games);
      if (data.compliance) setCompliance(data.compliance);
      if (data.promotions) setPromotions(data.promotions);
      if (data.content?.faqs?.items) setFaqs(data.content.faqs.items);
      if (data.aviator) setAviator(data.aviator);
      if (data.user) setUser(data.user);
    } catch (err) {
      console.error('Bootstrap fetch failed:', err);
    }
  }, []);

  const refreshUserAccount = useCallback(async () => {
    if (!auth.currentUser) {
      setUser(null);
      setBets([]);
      setPayments([]);
      setLedger([]);
      setNotifications([]);
      setReferralsList([]);
      return;
    }
    try {
      const res = await authFetch('/api/me');
      if (!res.ok) return;
      const data = await res.json();
      setUser(data.user);
      setBets(data.bets || []);
      setPayments(data.payments || []);
      setLedger(data.ledger || []);
      setNotifications(data.notifications || []);
      setReferralsList(data.referrals || []);
    } catch (err) {
      console.error('Failed syncing /api/me:', err);
    }
  }, []);

  // Initial bootstrap + Firebase Auth subscription
  useEffect(() => {
    void fetchBootstrap();
    void fetchAnalytics();

    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser) {
        void refreshUserAccount();
      } else {
        setUser(null);
      }
    });
    return () => unsub();
  }, [fetchBootstrap, fetchAnalytics, refreshUserAccount]);

  // Real-time WebSocket client for server-authoritative Aviator rounds, live chat & payment reconciliation
  useEffect(() => {
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/aviator`);
      wsRef.current = ws;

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
        if (!closed) {
          reconnectTimer = setTimeout(connect, 2200);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [fetchAnalytics, refreshUserAccount]);

  // Smooth local countdown interpolation during BETTING phase
  useEffect(() => {
    if (aviator.phase !== 'BETTING') return;
    const timer = setInterval(() => {
      setAviator((prev) =>
        prev.phase === 'BETTING'
          ? { ...prev, countdownMs: Math.max(0, prev.countdownMs - 100) }
          : prev,
      );
    }, 100);
    return () => clearInterval(timer);
  }, [aviator.phase, aviator.roundNumber]);

  const handleSignIn = async () => {
    try {
      await signInWithGoogle();
      await refreshUserAccount();
    } catch (err) {
      console.error('Google sign-in cancelled or failed:', err);
    }
  };

  const handleSignOut = async () => {
    await logOut();
    setUser(null);
    if (activeView === 'admin') setActiveView('home');
  };

  const handleNavigate = (view: NavView, slug?: string) => {
    setActiveView(view);
    if (slug) setSelectedGameSlug(slug);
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
    }
  };

  return (
    <div className="min-h-screen bg-[#080A10] text-white">
      <Navbar
        activeView={activeView}
        onNavigate={(v) => handleNavigate(v)}
        user={user}
        onSignIn={handleSignIn}
        onOpenDeposit={() => setDepositOpen(true)}
      />

      {activeView === 'home' && (
        <LandingPage
          games={games}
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
          onSignIn={handleSignIn}
        />
      )}

      {activeView === 'dashboard' && (
        <DashboardView
          user={user}
          aviator={aviator}
          bets={bets}
          notifications={notifications}
          analytics={analytics}
          guestDemoBalance={guestDemoBalance}
          onNavigate={(v) => handleNavigate(v)}
          onOpenDeposit={() => setDepositOpen(true)}
          onSignIn={handleSignIn}
        />
      )}

      {activeView === 'aviator' && (
        <AviatorGameView
          aviator={aviator}
          user={user}
          guestDemoBalance={guestDemoBalance}
          onGuestBalanceChange={handleGuestBalanceChange}
          onRefreshUser={refreshUserAccount}
          onOpenDeposit={() => setDepositOpen(true)}
          onSendChat={handleSendChat}
          guestId={guestId}
        />
      )}

      {activeView === 'crash' && (
        <CrashGamesHub
          games={games}
          initialSlug={selectedGameSlug}
          user={user}
          guestDemoBalance={guestDemoBalance}
          onGuestBalanceChange={handleGuestBalanceChange}
          onRefreshUser={refreshUserAccount}
        />
      )}

      {activeView === 'casino' && (
        <CasinoGamesHub
          games={games}
          initialSlug={selectedGameSlug}
          user={user}
          guestDemoBalance={guestDemoBalance}
          onGuestBalanceChange={handleGuestBalanceChange}
          onRefreshUser={refreshUserAccount}
        />
      )}

      {activeView === 'ai' && (
        <AIIntelligenceView analytics={analytics} onRefreshAnalytics={fetchAnalytics} />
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
          promotions={promotions}
          compliance={compliance}
          onSignIn={handleSignIn}
          onSignOut={handleSignOut}
          onOpenDeposit={() => setDepositOpen(true)}
          onRefreshUser={refreshUserAccount}
        />
      )}

      {activeView === 'admin' && <AdminControlCenter onGlobalRefresh={fetchBootstrap} />}

      <MpesaDepositModal
        open={depositOpen}
        onClose={() => setDepositOpen(false)}
        user={user}
        onSignIn={handleSignIn}
        onBalanceUpdated={refreshUserAccount}
      />
    </div>
  );
}
