import { useState, useEffect } from 'react';
import {
  LayoutDashboard,
  Users,
  Gamepad2,
  Plane,
  BrainCircuit,
  Globe,
  Smartphone,
  CreditCard,
  Gift,
  ShieldCheck,
  FileBarChart2,
  Download,
  RefreshCw,
  Lock,
  Sliders,
  Loader2,
  BarChart3,
  Activity,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Copy,
  Share2,
  Pencil,
  X,
} from 'lucide-react';
import {
  authFetch,
  extractErrorMessage,
  getFallbackAdminRecords,
  getSessionToken,
  isOwnerAdmin,
  isStaticHost404,
  parseJsonSafe,
  updateFallbackWithdrawalStatus,
} from '../lib/firebase.ts';
import {
  isSupabaseConfigured,
  supabaseAdminReconcileDeposit,
  supabaseAdminUpdateUser,
  supabaseAdminUpdateWithdrawal,
  supabaseLoadAdminRecords,
} from '../lib/supabase.ts';
import { localAviatorEngine } from '../lib/localAviatorEngine.ts';
import {
  getLocalTrafficSummary,
  runLiveDiagnostics,
  type FullDiagnosticReport,
} from '../lib/siteAnalytics.ts';
import type {
  AIReportItem,
  AdminInfluencerSummary,
  AdminReferralClientRecord,
  ComplianceConfig,
  GameCatalogItem,
  PaymentTx,
  PromoCampaign,
  UserProfile,
  WithdrawalRecord,
} from '../types.ts';

type AdminTab =
  | 'overview'
  | 'analytics'
  | 'diagnostics'
  | 'users'
  | 'referrals'
  | 'games'
  | 'aviator'
  | 'ai'
  | 'website'
  | 'mobile'
  | 'payments'
  | 'promotions'
  | 'security'
  | 'reports';

interface AdminOverviewData {
  admin: { id: number; email: string; role: string };
  dataSource?: string;
  dataWarning?: string | null;
  mpesaEnv?: 'PRODUCTION' | 'SANDBOX';
  configStatus?: {
    hasSupabaseUrl: boolean;
    hasSupabaseAnonKey: boolean;
    hasSupabaseServiceKey: boolean;
    serviceKeyPrefixedWithVite?: boolean;
    hasPostgresUrl: boolean;
    postgresConnected?: boolean;
    supabaseAuthConnected?: boolean;
    architectureMode?: string;
    mpesaConfigured: boolean;
    mpesaEnv: 'PRODUCTION' | 'SANDBOX';
  };
  kpis: {
    totalUsers: number;
    activeUsers: number;
    totalGames: number;
    activeGames: number;
    totalBets: number;
    totalPayments: number;
    completedPayments: number;
    pendingPayments?: number;
    failedPayments: number;
    totalSandboxDeposited: number;
    totalAiReports: number;
    openTickets: number;
    totalReferredUsers?: number;
    totalDepositedReferrals?: number;
    totalReferredDepositsKes?: number;
    totalInfluencerRevenueKes?: number;
  };
  engineHealth: {
    status: string;
    phase: string;
    currentRound: number;
    connectedClients: number;
    activeBetsCount: number;
    provablyFairEngine: string;
    hedgingFactor: number;
    effectiveRtpPercent: number;
    maxPayoutCapKes: number;
    liveExposureKes: number;
  };
  users: UserProfile[];
  games: GameCatalogItem[];
  rounds: {
    id: number;
    roundNumber: number;
    crashMultiplier: number;
    serverSeedHash: string;
    playerCount: number;
    startedAt: string;
  }[];
  payments: PaymentTx[];
  withdrawals?: WithdrawalRecord[];
  promotions: PromoCampaign[];
  referrals: AdminReferralClientRecord[];
  influencerStats?: AdminInfluencerSummary[];
  aiReports: AIReportItem[];
  compliance: ComplianceConfig | null;
  auditLogs: {
    id: number;
    actorEmail: string;
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string | null;
    createdAt: string;
  }[];
  supportTickets: {
    id: number;
    email: string;
    subject: string;
    category: string;
    status: string;
    createdAt: string;
  }[];
  siteContent: { id: number; key: string; title: string; content: Record<string, unknown> }[];
}

const ADMIN_TABS: { id: AdminTab; label: string; Icon: typeof LayoutDashboard }[] = [
  { id: 'overview', label: 'A. Overview', Icon: LayoutDashboard },
  { id: 'analytics', label: 'B. Website Analytics', Icon: BarChart3 },
  { id: 'diagnostics', label: 'C. Live Checkups & Endpoints', Icon: Activity },
  { id: 'users', label: 'D. Users', Icon: Users },
  { id: 'referrals', label: 'E. Referrals & Influencers', Icon: Share2 },
  { id: 'games', label: 'F. Games', Icon: Gamepad2 },
  { id: 'aviator', label: 'G. Aviator Engine', Icon: Plane },
  { id: 'ai', label: 'H. AI Management', Icon: BrainCircuit },
  { id: 'website', label: 'I. Website CMS', Icon: Globe },
  { id: 'mobile', label: 'J. Mobile Apps', Icon: Smartphone },
  { id: 'payments', label: 'K. M-PESA Payments', Icon: CreditCard },
  { id: 'promotions', label: 'L. Promotions', Icon: Gift },
  { id: 'security', label: 'M. Security & Audit', Icon: ShieldCheck },
  { id: 'reports', label: 'N. Reports Export', Icon: FileBarChart2 },
];

export default function AdminControlCenter({
  user,
  onGlobalRefresh,
}: {
  user: UserProfile | null;
  onGlobalRefresh: () => Promise<void>;
}) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [userFilter, setUserFilter] = useState<'ALL' | 'ACTIVE' | 'SUSPENDED' | 'DEPOSITED'>('ALL');
  const [influencerSearch, setInfluencerSearch] = useState('');
  const [depositedOnlyFilter, setDepositedOnlyFilter] = useState(false);
  const [showAllUsersCodes, setShowAllUsersCodes] = useState(false);
  const [paymentSearch, setPaymentSearch] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<'ALL' | 'COMPLETED' | 'PENDING' | 'FAILED'>('ALL');
  const [liveAutoSync, setLiveAutoSync] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [staticMode, setStaticMode] = useState(false);

  // Live Website Checkups, Endpoint Diagnostics & Analytics state
  const [diagnostics, setDiagnostics] = useState<FullDiagnosticReport | null>(null);
  const [runningDiag, setRunningDiag] = useState(false);
  const [autoCheck, setAutoCheck] = useState(false);

  // New promo form
  const [promoCode, setPromoCode] = useState('');
  const [promoName, setPromoName] = useState('');
  const [promoRate, setPromoRate] = useState('50');

  // Website & Mobile CMS draft
  const [announcementDraft, setAnnouncementDraft] = useState('');
  const [iosVersionDraft, setIosVersionDraft] = useState('1.4.0-demo');
  const [androidVersionDraft, setAndroidVersionDraft] = useState('1.4.0-demo');

  // Admin-only Aviator Hedging Factor draft
  const [hedgingFactorDraft, setHedgingFactorDraft] = useState<number>(25.0);
  const [maxPayoutCapDraft, setMaxPayoutCapDraft] = useState<string>('500000');
  const [savingHedging, setSavingHedging] = useState(false);

  // Edit User modal state
  const [editingUser, setEditingUser] = useState<UserProfile | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editStatus, setEditStatus] = useState('ACTIVE');
  const [editKycStatus, setEditKycStatus] = useState('VERIFIED');
  const [editRole, setEditRole] = useState('USER');
  const [editDemoBalance, setEditDemoBalance] = useState('10000');
  const [editRealBalance, setEditRealBalance] = useState('0');
  const [editReferredByCode, setEditReferredByCode] = useState('');
  const [savingUserEdit, setSavingUserEdit] = useState(false);
  const [editUserError, setEditUserError] = useState<string | null>(null);

  const buildFallbackOverview = async (): Promise<AdminOverviewData> => {
    const sbRecords = isSupabaseConfigured ? await supabaseLoadAdminRecords() : null;
    const localRecords = getFallbackAdminRecords();
    const usersList =
      sbRecords && sbRecords.users.length > 0
        ? sbRecords.users
        : localRecords.users.length > 0
          ? localRecords.users
          : user
            ? [user]
            : [];
    const paymentsList = sbRecords ? sbRecords.payments : localRecords.payments;
    const withdrawalsList = sbRecords ? sbRecords.withdrawals : localRecords.withdrawals;
    const referralsList = sbRecords?.referrals || [];
    const influencerStatsList = sbRecords?.influencerStats || [];
    const totalDepositedReferrals = referralsList.filter((r) => r.hasDeposited).length;
    const totalReferredDepositsKes = Number(
      referralsList
        .filter((r) => r.hasDeposited)
        .reduce((sum, r) => sum + Number(r.totalDepositedKes || 0), 0)
        .toFixed(2),
    );
    const totalInfluencerRevenueKes = Number((totalReferredDepositsKes * 0.35).toFixed(2));

    const snap = localAviatorEngine.getSnapshot();
    const hedging = localAviatorEngine.getHedgingConfig();
    const completedPayments = paymentsList.filter((p) => p.status === 'COMPLETED');
    const pendingPayments = paymentsList.filter((p) => p.status === 'PENDING');
    const failedPayments = paymentsList.filter((p) => p.status === 'FAILED');
    const totalDeposited = completedPayments.reduce((acc, p) => acc + Number(p.amountKes || 0), 0);

    return {
      admin: {
        id: user?.id || 1,
        email: user?.email || 'samjakoyo26@gmail.com',
        role: 'SUPER_ADMIN',
      },
      dataSource: isSupabaseConfigured ? 'supabaseClient' : 'localFallback',
      dataWarning: sbRecords?.warning || null,
      mpesaEnv: 'SANDBOX',
      kpis: {
        totalUsers: usersList.length,
        activeUsers: usersList.filter((u) => u.status === 'ACTIVE').length,
        totalGames: 1,
        activeGames: 1,
        totalBets: snap.bets.length,
        totalPayments: paymentsList.length,
        completedPayments: completedPayments.length,
        pendingPayments: pendingPayments.length,
        failedPayments: failedPayments.length,
        totalSandboxDeposited: totalDeposited,
        totalAiReports: 0,
        openTickets: 0,
        totalReferredUsers: referralsList.length,
        totalDepositedReferrals,
        totalReferredDepositsKes,
        totalInfluencerRevenueKes,
      },
      engineHealth: {
        status: 'OPERATIONAL',
        phase: snap.phase,
        currentRound: snap.roundNumber,
        connectedClients: snap.connectedClients,
        activeBetsCount: snap.bets.length,
        provablyFairEngine: 'SHA-256 Live Flight Engine',
        hedgingFactor: hedging.hedgingFactor,
        effectiveRtpPercent: hedging.effectiveRtpPercent,
        maxPayoutCapKes: hedging.maxPayoutCapKes,
        liveExposureKes: snap.bets.reduce((sum, b) => sum + b.stake * snap.multiplier, 0),
      },
      users: usersList,
      games: [
        {
          id: 1,
          slug: 'aviator-x',
          name: 'Aviator X',
          category: 'FLAGSHIP',
          tagline: 'Fly higher and cash out before takeoff ends.',
          description: 'Flagship Aviator crash game with live odd analyzer.',
          status: 'ACTIVE',
          rtpPercent: hedging.effectiveRtpPercent,
          minStake: 10,
          maxStake: 50000,
          accentHex: '#F12E3B',
          totalRoundsPlayed: snap.roundNumber,
        },
      ],
      rounds: snap.recentCrashes.slice(0, 20).map((r, idx) => ({
        id: idx + 1,
        roundNumber: r.roundNumber,
        crashMultiplier: r.crashMultiplier,
        serverSeedHash: r.serverSeedHash,
        playerCount: 16 + (r.roundNumber % 19),
        startedAt: r.crashedAt,
      })),
      payments: paymentsList,
      withdrawals: withdrawalsList,
      promotions: [],
      referrals: referralsList,
      influencerStats: influencerStatsList,
      aiReports: [],
      compliance: {
        id: 1,
        key: 'global',
        realMoneyEnabled: true,
        mpesaProductionEnabled: false,
        welcomePromoEnabled: false,
        referralPromoEnabled: false,
        aiAssistantEnabled: true,
        hedgingFactor: hedging.hedgingFactor,
        maxPayoutCapKes: hedging.maxPayoutCapKes,
        allowedJurisdictions: ['KE'],
        minAge: 18,
        regulatoryNotice: 'AVIATOR X dedicated Aviator & Odd Analyzer platform.',
        updatedBy: user?.email || 'samjakoyo26@gmail.com',
        updatedAt: new Date().toISOString(),
      },
      auditLogs: [
        {
          id: 1,
          actorEmail: user?.email || 'samjakoyo26@gmail.com',
          actorRole: 'SUPER_ADMIN',
          action: 'ADMIN_CONTROL_CENTER_ACCESSED',
          targetType: 'system',
          targetId: isSupabaseConfigured ? 'supabase' : 'web',
          createdAt: new Date().toISOString(),
        },
      ],
      supportTickets: [],
      siteContent: [
        {
          id: 1,
          key: 'homepage_banner',
          title: 'Homepage Banner',
          content: { announcement: 'AVIATOR X — BEYOND THE LIMITS.' },
        },
        {
          id: 2,
          key: 'mobile_app_config',
          title: 'Mobile Config',
          content: { iosVersion: iosVersionDraft, androidVersion: androidVersionDraft },
        },
      ],
    };
  };

  const fetchOverview = async (silent = false, forceSync = false) => {
    if (!isOwnerAdmin(user)) {
      setError('Administrator authorization required.');
      setLoading(false);
      return;
    }

    if (!silent) setLoading(true);
    setSyncing(true);
    setError(null);
    try {
      const res = await authFetch(forceSync ? '/api/admin/overview?sync=1' : '/api/admin/overview');
      const { parsed: json, rawText } = await parseJsonSafe<AdminOverviewData & { error?: unknown }>(res);
      const token = getSessionToken();
      const isLocalVerifiedOwnerSession =
        isOwnerAdmin(user) && (!token || token.startsWith('static_'));

      if (
        isStaticHost404(res, rawText, json as Record<string, unknown> | null) ||
        (res.status === 401 && isLocalVerifiedOwnerSession)
      ) {
        const fallback = await buildFallbackOverview();
        setStaticMode(true);
        setData(fallback);
        setLastSyncedAt(new Date().toLocaleTimeString());
        setHedgingFactorDraft(fallback.engineHealth.hedgingFactor);
        setMaxPayoutCapDraft(String(fallback.engineHealth.maxPayoutCapKes));
        return;
      }
      if (!res.ok || !json) {
        setError(extractErrorMessage(json?.error, 'Administrator authorization required.'));
        return;
      }
      setStaticMode(false);
      let resolvedOverview: AdminOverviewData = json;

      // If the serverless API has no DB env vars yet, merge client-side Supabase records when configured
      if (json.dataSource === 'serverlessMemory' && isSupabaseConfigured) {
        const sbClient = await supabaseLoadAdminRecords().catch(() => null);
        if (sbClient && (sbClient.users.length > 0 || sbClient.payments.length > 0)) {
          const completed = sbClient.payments.filter((p) => p.status === 'COMPLETED');
          const pending = sbClient.payments.filter((p) => p.status === 'PENDING');
          const failed = sbClient.payments.filter((p) => p.status === 'FAILED');
          const totalDep = completed.reduce((acc, p) => acc + Number(p.amountKes || 0), 0);
          const totalDepRefs = sbClient.referrals.filter((r) => r.hasDeposited).length;
          const totalRefDep = Number(
            sbClient.referrals
              .filter((r) => r.hasDeposited)
              .reduce((acc, r) => acc + Number(r.totalDepositedKes || 0), 0)
              .toFixed(2),
          );
          resolvedOverview = {
            ...json,
            dataSource: 'supabaseClient',
            users: sbClient.users.length > 0 ? sbClient.users : json.users,
            payments: sbClient.payments,
            withdrawals: sbClient.withdrawals,
            referrals: sbClient.referrals,
            influencerStats: sbClient.influencerStats,
            kpis: {
              ...json.kpis,
              totalUsers: sbClient.users.length || json.kpis.totalUsers,
              activeUsers: sbClient.users.filter((u) => u.status === 'ACTIVE').length || json.kpis.activeUsers,
              totalPayments: sbClient.payments.length,
              completedPayments: completed.length,
              pendingPayments: pending.length,
              failedPayments: failed.length,
              totalSandboxDeposited: totalDep,
              totalReferredUsers: sbClient.referrals.length,
              totalDepositedReferrals: totalDepRefs,
              totalReferredDepositsKes: totalRefDep,
              totalInfluencerRevenueKes: Number((totalRefDep * 0.35).toFixed(2)),
            },
          };
        }
      }

      setData(resolvedOverview);
      setLastSyncedAt(new Date().toLocaleTimeString());
      if (typeof json.engineHealth?.hedgingFactor === 'number') {
        setHedgingFactorDraft(json.engineHealth.hedgingFactor);
      }
      if (typeof json.engineHealth?.maxPayoutCapKes === 'number') {
        setMaxPayoutCapDraft(String(json.engineHealth.maxPayoutCapKes));
      }
      const banner = json.siteContent?.find((c: { key: string }) => c.key === 'homepage_banner');
      if (banner?.content?.announcement) setAnnouncementDraft(String(banner.content.announcement));
      const mob = json.siteContent?.find((c: { key: string }) => c.key === 'mobile_app_config');
      if (mob?.content?.iosVersion) setIosVersionDraft(String(mob.content.iosVersion));
      if (mob?.content?.androidVersion) setAndroidVersionDraft(String(mob.content.androidVersion));
    } catch {
      const fallback = await buildFallbackOverview();
      setStaticMode(true);
      setData(fallback);
      setLastSyncedAt(new Date().toLocaleTimeString());
      setHedgingFactorDraft(fallback.engineHealth.hedgingFactor);
      setMaxPayoutCapDraft(String(fallback.engineHealth.maxPayoutCapKes));
    } finally {
      setLoading(false);
      setSyncing(false);
    }
  };

  const runCheckup = async () => {
    if (!isOwnerAdmin(user)) return;
    setRunningDiag(true);
    try {
      const report = await runLiveDiagnostics();
      setDiagnostics(report);
    } finally {
      setRunningDiag(false);
    }
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      await fetchOverview();
      if (active) {
        await runCheckup();
      }
    })();
    return () => {
      active = false;
    };
  }, [user?.email, user?.uid]);

  useEffect(() => {
    if (!liveAutoSync || !isOwnerAdmin(user)) return;
    const id = setInterval(() => {
      void fetchOverview(true);
    }, 15000);
    return () => clearInterval(id);
  }, [liveAutoSync, user?.email, user?.uid]);

  useEffect(() => {
    if (!autoCheck) return;
    const id = setInterval(() => {
      void runCheckup();
    }, 30000);
    return () => clearInterval(id);
  }, [autoCheck, user?.email]);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 5000);
  };

  const updateUser = async (
    target: UserProfile,
    patch: Record<string, unknown>,
  ): Promise<{ ok: boolean; error?: string }> => {
    if (staticMode && isSupabaseConfigured) {
      const res = await supabaseAdminUpdateUser({
        uid: target.uid,
        displayName: typeof patch.displayName === 'string' ? patch.displayName : undefined,
        phone:
          patch.phone === null || typeof patch.phone === 'string'
            ? (patch.phone as string | null)
            : undefined,
        status: typeof patch.status === 'string' ? patch.status : undefined,
        kycStatus: typeof patch.kycStatus === 'string' ? patch.kycStatus : undefined,
        role: typeof patch.role === 'string' ? patch.role : undefined,
        demoBalance: typeof patch.demoBalance === 'number' ? patch.demoBalance : undefined,
        sandboxCashBalance:
          typeof patch.sandboxCashBalance === 'number' ? patch.sandboxCashBalance : undefined,
        referredByCode:
          patch.referredByCode === null || typeof patch.referredByCode === 'string'
            ? (patch.referredByCode as string | null)
            : undefined,
      });
      if (res.ok) {
        flash(`Updated ${target.email} successfully.`);
        await fetchOverview(true);
        await onGlobalRefresh();
        return { ok: true };
      }
      const errMsg = res.error || 'Could not update user.';
      flash(errMsg);
      return { ok: false, error: errMsg };
    }

    const res = await authFetch(`/api/admin/users/${target.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ ...patch, uid: target.uid, email: target.email }),
    });
    const { parsed } = await parseJsonSafe<{ error?: unknown }>(res);
    if (res.ok) {
      flash(`Updated ${target.email} & recorded audit log.`);
      await fetchOverview(true);
      await onGlobalRefresh();
      return { ok: true };
    }
    const errMsg = extractErrorMessage(parsed?.error, 'Could not update user.');
    flash(errMsg);
    return { ok: false, error: errMsg };
  };

  const openEditUser = (target: UserProfile) => {
    setEditingUser(target);
    setEditDisplayName(target.displayName || '');
    setEditPhone(target.phone || '');
    setEditStatus(target.status || 'ACTIVE');
    setEditKycStatus(target.kycStatus || 'UNVERIFIED');
    setEditRole(target.role || 'USER');
    setEditDemoBalance(String(Number(target.demoBalance ?? 0).toFixed(2)));
    setEditRealBalance(String(Number(target.sandboxCashBalance ?? 0).toFixed(2)));
    setEditReferredByCode(target.referredByCode || '');
    setEditUserError(null);
  };

  const saveUserEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setEditUserError(null);

    const parsedDemo = Number(editDemoBalance);
    const parsedReal = Number(editRealBalance);
    if (!editDisplayName.trim()) {
      setEditUserError('Display name cannot be empty.');
      return;
    }
    if (!Number.isFinite(parsedDemo) || parsedDemo < 0) {
      setEditUserError('Enter a valid non-negative Demo KES balance.');
      return;
    }
    if (!Number.isFinite(parsedReal) || parsedReal < 0) {
      setEditUserError('Enter a valid non-negative Real KES balance.');
      return;
    }

    const cleanRef = editReferredByCode.trim().toUpperCase();
    if (cleanRef && !/^[A-Z0-9-]{4,24}$/.test(cleanRef)) {
      setEditUserError('Referred By Code must be 4–24 letters, numbers, or dashes (or leave blank).');
      return;
    }
    if (cleanRef && cleanRef === editingUser.referralCode.toUpperCase()) {
      setEditUserError('A user cannot be referred by their own referral code.');
      return;
    }

    setSavingUserEdit(true);
    try {
      const result = await updateUser(editingUser, {
        displayName: editDisplayName.trim(),
        phone: editPhone.trim() || null,
        status: editStatus,
        kycStatus: editKycStatus,
        role: editRole,
        demoBalance: Number(parsedDemo.toFixed(2)),
        sandboxCashBalance: Number(parsedReal.toFixed(2)),
        referredByCode: cleanRef || null,
      });
      if (result.ok) {
        setEditingUser(null);
      } else {
        setEditUserError(result.error || 'Could not save account changes.');
      }
    } finally {
      setSavingUserEdit(false);
    }
  };

  const reconcileDeposit = async (payment: PaymentTx, status: 'COMPLETED' | 'FAILED') => {
    if (staticMode && isSupabaseConfigured) {
      const res = await supabaseAdminReconcileDeposit({ id: payment.id, status });
      if (res.ok) {
        flash(`Deposit #${payment.id} marked ${status}.`);
        await fetchOverview(true);
        await onGlobalRefresh();
      } else {
        flash(res.error || 'Could not update deposit status.');
      }
      return;
    }

    const res = await authFetch(`/api/admin/payments/${payment.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    const { parsed } = await parseJsonSafe<{ error?: unknown }>(res);
    if (res.ok) {
      flash(
        status === 'COMPLETED'
          ? `Deposit KSh ${payment.amountKes.toLocaleString()} verified & credited to user balance.`
          : `Deposit #${payment.id} marked FAILED.`,
      );
      await fetchOverview(true);
      await onGlobalRefresh();
    } else {
      flash(extractErrorMessage(parsed?.error, 'Could not update deposit.'));
    }
  };

  const toggleGameStatus = async (g: GameCatalogItem) => {
    const nextStatus = g.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    const res = await authFetch(`/api/admin/games/${g.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    const { parsed } = await parseJsonSafe<{ error?: unknown }>(res);
    if (res.ok) {
      flash(`${g.name} set to ${nextStatus}.`);
      await fetchOverview(true);
      await onGlobalRefresh();
    } else {
      flash(extractErrorMessage(parsed?.error, 'Could not update game status.'));
    }
  };

  const createPromo = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/admin/promotions', {
      method: 'POST',
      body: JSON.stringify({
        code: promoCode,
        name: promoName,
        campaignType: 'SEASONAL',
        ratePercent: Number(promoRate),
      }),
    });
    const { parsed } = await parseJsonSafe<{ error?: unknown }>(res);
    if (res.ok) {
      setPromoCode('');
      setPromoName('');
      flash('Campaign created in compliance-locked state (DISABLED_PENDING_APPROVAL).');
      await fetchOverview(true);
      await onGlobalRefresh();
    } else {
      flash(extractErrorMessage(parsed?.error, 'Could not create promotion campaign.'));
    }
  };

  const toggleAiModule = async () => {
    if (!data?.compliance) return;
    const res = await authFetch('/api/admin/compliance', {
      method: 'PATCH',
      body: JSON.stringify({ aiAssistantEnabled: !data.compliance.aiAssistantEnabled }),
    });
    const { parsed } = await parseJsonSafe<{ error?: unknown }>(res);
    if (res.ok) {
      flash('AI Assistant module setting updated.');
      await fetchOverview(true);
    } else {
      flash(extractErrorMessage(parsed?.error, 'Could not update AI module setting.'));
    }
  };

  const saveHedgingConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingHedging(true);
    try {
      if (staticMode) {
        const updated = localAviatorEngine.setHedgingConfig({
          hedgingFactor: Number(hedgingFactorDraft),
          maxPayoutCapKes: Number(maxPayoutCapDraft),
        });
        flash(
          `Aviator Hedging Factor updated to ${updated.hedgingFactor.toFixed(1)}% (Effective RTP ${updated.effectiveRtpPercent.toFixed(1)}%).`,
        );
        await fetchOverview();
        return;
      }
      const res = await authFetch('/api/admin/aviator/hedging', {
        method: 'PATCH',
        body: JSON.stringify({
          hedgingFactor: Number(hedgingFactorDraft),
          maxPayoutCapKes: Number(maxPayoutCapDraft),
        }),
      });
      const { parsed: json, rawText } = await parseJsonSafe<{
        hedging?: { hedgingFactor: number; effectiveRtpPercent: number };
        error?: unknown;
      }>(res);
      if (isStaticHost404(res, rawText, json as Record<string, unknown> | null)) {
        const updated = localAviatorEngine.setHedgingConfig({
          hedgingFactor: Number(hedgingFactorDraft),
          maxPayoutCapKes: Number(maxPayoutCapDraft),
        });
        flash(
          `Aviator Hedging Factor updated to ${updated.hedgingFactor.toFixed(1)}% (Effective RTP ${updated.effectiveRtpPercent.toFixed(1)}%).`,
        );
        await fetchOverview();
        return;
      }
      if (!res.ok || !json?.hedging) {
        flash(extractErrorMessage(json?.error, 'Could not save hedging configuration.'));
        return;
      }
      flash(
        `Aviator Hedging Factor updated to ${json.hedging.hedgingFactor.toFixed(1)}% (Effective RTP ${json.hedging.effectiveRtpPercent.toFixed(1)}%) & audit logged.`,
      );
      await fetchOverview();
      await onGlobalRefresh();
    } catch {
      flash('Network error saving hedging factor.');
    } finally {
      setSavingHedging(false);
    }
  };

  const updateWithdrawalStatus = async (id: number, status: 'COMPLETED' | 'REJECTED') => {
    if (staticMode) {
      const ok = isSupabaseConfigured
        ? await supabaseAdminUpdateWithdrawal(id, status)
        : updateFallbackWithdrawalStatus(id, status);
      if (ok) {
        flash(`Withdrawal marked ${status}.`);
        await fetchOverview();
        await onGlobalRefresh();
      } else {
        flash('Could not update withdrawal status.');
      }
      return;
    }

    const res = await authFetch(`/api/admin/withdrawals/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    const { parsed: json } = await parseJsonSafe<{ error?: unknown }>(res);
    if (res.ok) {
      flash(`Withdrawal marked ${status} & recorded in audit log.`);
      await fetchOverview();
    } else {
      flash(extractErrorMessage(json?.error, 'Could not update withdrawal.'));
    }
  };

  const saveBanner = async (e: React.FormEvent) => {
    e.preventDefault();
    const existing = data?.siteContent.find((c) => c.key === 'homepage_banner')?.content || {};
    const res = await authFetch('/api/admin/content/homepage_banner', {
      method: 'PATCH',
      body: JSON.stringify({ content: { ...existing, announcement: announcementDraft } }),
    });
    const { parsed } = await parseJsonSafe<{ error?: unknown }>(res);
    if (res.ok) {
      flash('Website banner updated & audited.');
      await fetchOverview(true);
      await onGlobalRefresh();
    } else {
      flash(extractErrorMessage(parsed?.error, 'Could not update website banner.'));
    }
  };

  const saveMobileConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const existing = data?.siteContent.find((c) => c.key === 'mobile_app_config')?.content || {};
    const res = await authFetch('/api/admin/content/mobile_app_config', {
      method: 'PATCH',
      body: JSON.stringify({
        content: { ...existing, iosVersion: iosVersionDraft, androidVersion: androidVersionDraft },
      }),
    });
    const { parsed } = await parseJsonSafe<{ error?: unknown }>(res);
    if (res.ok) {
      flash('Mobile app configuration saved & audited.');
      await fetchOverview(true);
    } else {
      flash(extractErrorMessage(parsed?.error, 'Could not save mobile configuration.'));
    }
  };

  const downloadCsv = (filename: string, headers: string[], rows: (string | number | null)[][]) => {
    const csv = [
      headers.join(','),
      ...rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="min-h-[calc(100vh-4rem)] bg-[#080A10] flex items-center justify-center text-sm text-[#9299A6]">
        Loading AVIATOR X Control Center...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-[calc(100vh-4rem)] bg-[#080A10] flex items-center justify-center p-6">
        <div className="max-w-md p-6 rounded-xl bg-[#141720] border border-white/10 text-center space-y-3">
          <Lock className="w-8 h-8 text-[#F12E3B] mx-auto" />
          <h1 className="font-display font-bold text-xl text-white">Control Center Restricted</h1>
          <p className="text-xs text-[#9299A6]">{error || 'Sign in with an authorized administrator account.'}</p>
        </div>
      </div>
    );
  }

  // Build per-user completed deposit totals for Users table
  const depositedByUserKey = new Map<string, number>();
  for (const p of data.payments) {
    if (p.status !== 'COMPLETED') continue;
    const key = p.userUid || p.userEmail?.toLowerCase() || '';
    if (key) {
      depositedByUserKey.set(key, (depositedByUserKey.get(key) || 0) + Number(p.amountKes || 0));
    }
  }

  const filteredUsers = data.users.filter((u) => {
    const q = userSearch.trim().toLowerCase();
    const matchesSearch =
      !q ||
      u.email.toLowerCase().includes(q) ||
      u.displayName.toLowerCase().includes(q) ||
      (u.phone || '').toLowerCase().includes(q) ||
      u.referralCode.toLowerCase().includes(q) ||
      (u.referredByCode || '').toLowerCase().includes(q);
    if (!matchesSearch) return false;
    if (userFilter === 'ACTIVE') return u.status === 'ACTIVE';
    if (userFilter === 'SUSPENDED') return u.status !== 'ACTIVE';
    if (userFilter === 'DEPOSITED') {
      const dep = depositedByUserKey.get(u.uid) || depositedByUserKey.get(u.email.toLowerCase()) || 0;
      return dep > 0 || u.sandboxCashBalance > 0;
    }
    return true;
  });

  const pendingPaymentsCount =
    data.kpis.pendingPayments ?? data.payments.filter((p) => p.status === 'PENDING').length;
  const processingWithdrawalsCount = (data.withdrawals || []).filter(
    (w) => w.status === 'PROCESSING',
  ).length;

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#080A10] text-white pb-20 md:pb-12">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Admin Sidebar */}
        <aside className="lg:col-span-3 space-y-4">
          <div className="p-4 rounded-xl bg-[#141720] border border-white/10 space-y-1">
            <div className="font-display font-bold text-base text-white">
              AVIATOR X CONTROL CENTER
            </div>
            <div className="text-xs text-[#9299A6] truncate">{data.admin.email}</div>
            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] font-mono text-[#F12E3B]">{data.admin.role}</span>
              <span className="text-[10px] font-mono text-[#28A909]">
                {data.kpis.totalUsers} users · {data.kpis.totalPayments} deposits
              </span>
            </div>
          </div>

          <nav className="rounded-xl bg-[#141720] border border-white/10 p-2 space-y-1">
            {ADMIN_TABS.map(({ id, label, Icon }) => {
              const badge =
                id === 'users'
                  ? data.users.length
                  : id === 'referrals'
                    ? (data.influencerStats || []).length
                    : id === 'payments'
                      ? data.payments.length
                      : null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`w-full px-3 py-2 rounded-lg text-left text-xs font-medium flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    tab === id
                      ? 'bg-[#F12E3B] text-white'
                      : 'text-[#C5CAD3] hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </span>
                  {badge !== null && (
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums ${
                        tab === id ? 'bg-black/25 text-white' : 'bg-white/5 text-[#9299A6]'
                      }`}
                    >
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Main Control Viewport */}
        <main className="lg:col-span-9 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="font-display font-bold text-2xl text-white">
                {ADMIN_TABS.find((t) => t.id === tab)?.label}
              </h1>
              {lastSyncedAt && (
                <div className="text-[11px] text-[#9299A6] mt-0.5">
                  Last synced at {lastSyncedAt}
                  {data.dataSource ? ` · Source: ${data.dataSource}` : ''}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLiveAutoSync((v) => !v)}
                className={`px-3 py-1.5 rounded-md border text-xs font-medium cursor-pointer ${
                  liveAutoSync
                    ? 'bg-[#28A909]/15 border-[#28A909]/40 text-[#28A909]'
                    : 'bg-[#141720] border-white/10 text-[#9299A6]'
                }`}
              >
                Live Sync (15s): {liveAutoSync ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                disabled={syncing}
                onClick={() => void fetchOverview(true, true)}
                className="px-3.5 py-1.5 bg-[#141720] hover:bg-[#1A1F2C] border border-white/10 rounded-md text-xs text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                <span>{syncing ? 'Syncing...' : 'Sync Now'}</span>
              </button>
            </div>
          </div>

          {data.configStatus && (
            <div
              className={`p-4 rounded-xl border text-xs space-y-3 ${
                data.dataWarning
                  ? 'bg-amber-500/10 border-amber-500/35 text-amber-100'
                  : 'bg-[#141720] border-[#28A909]/30 text-[#C5CAD3]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  {data.dataWarning ? (
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-[#28A909] shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-0.5">
                    <div className="font-semibold text-white">
                      {data.dataWarning
                        ? 'Database Sync Configuration Notice'
                        : 'Cloud Auth & Database Connected'}
                    </div>
                    <p
                      className={`leading-relaxed ${
                        data.dataWarning ? 'text-amber-200/90' : 'text-[#9299A6]'
                      }`}
                    >
                      {data.dataWarning ||
                        (data.configStatus.architectureMode === 'SUPABASE_AUTH_NEON_DB'
                          ? 'Supabase Authentication + Neon PostgreSQL primary database are synced and active.'
                          : data.configStatus.architectureMode === 'POSTGRES_ONLY'
                            ? 'Neon PostgreSQL primary database is connected and syncing all accounts and deposits.'
                            : 'Supabase cloud backend is connected and syncing all accounts and deposits.')}
                    </p>
                  </div>
                </div>
                {data.configStatus.architectureMode && (
                  <span className="px-2.5 py-1 rounded-md bg-white/5 border border-white/10 font-mono text-[10px] text-[#C5CAD3]">
                    {data.configStatus.architectureMode === 'SUPABASE_AUTH_NEON_DB'
                      ? 'SUPABASE AUTH + NEON DB'
                      : data.configStatus.architectureMode === 'POSTGRES_ONLY'
                        ? 'NEON POSTGRESQL'
                        : data.configStatus.architectureMode === 'SUPABASE_ONLY'
                          ? 'SUPABASE CLOUD'
                          : 'MEMORY MODE'}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                {[
                  { label: 'SUPABASE_URL', ok: data.configStatus.hasSupabaseUrl },
                  { label: 'SUPABASE_ANON_KEY', ok: data.configStatus.hasSupabaseAnonKey },
                  {
                    label: data.configStatus.serviceKeyPrefixedWithVite
                      ? 'SERVICE_KEY (REMOVE VITE_)'
                      : 'SERVICE_ROLE_KEY',
                    ok:
                      data.configStatus.hasSupabaseServiceKey &&
                      !data.configStatus.serviceKeyPrefixedWithVite,
                  },
                  {
                    label: data.configStatus.postgresConnected
                      ? 'NEON POSTGRES (LIVE)'
                      : 'NEON / DATABASE_URL',
                    ok: data.configStatus.hasPostgresUrl
                      ? data.configStatus.postgresConnected !== false
                      : false,
                  },
                  {
                    label: `M-PESA (${data.configStatus.mpesaEnv})`,
                    ok: data.configStatus.mpesaConfigured,
                  },
                ].map((item) => (
                  <div
                    key={item.label}
                    className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 text-[11px] font-mono ${
                      item.ok
                        ? 'bg-[#28A909]/15 border-[#28A909]/35 text-[#28A909]'
                        : 'bg-red-500/10 border-red-500/30 text-red-300'
                    }`}
                  >
                    {item.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="truncate">{item.label}</span>
                  </div>
                ))}
              </div>

              {data.dataWarning && (
                <div className="rounded-lg bg-black/30 border border-white/10 p-3 space-y-1.5 text-[11px] text-[#C5CAD3]">
                  <div className="font-semibold text-white">
                    Setup Checklist (Supabase Auth + Neon PostgreSQL on Vercel):
                  </div>
                  <div>
                    1. In <span className="text-white font-medium">Vercel → Settings → Environment Variables</span>, set{' '}
                    <span className="font-mono text-amber-200">SUPABASE_URL</span>,{' '}
                    <span className="font-mono text-amber-200">VITE_SUPABASE_URL</span>,{' '}
                    <span className="font-mono text-amber-200">SUPABASE_ANON_KEY</span>,{' '}
                    <span className="font-mono text-amber-200">VITE_SUPABASE_ANON_KEY</span>, and server-only{' '}
                    <span className="font-mono text-amber-200">SUPABASE_SERVICE_ROLE_KEY</span> (never prefix secrets with <span className="font-mono text-red-300">VITE_</span>).
                  </div>
                  <div>
                    2. Copy your pooled connection string from <span className="text-white font-medium">Neon Dashboard → Connect</span> and add it in Vercel as{' '}
                    <span className="font-mono text-amber-200">DATABASE_URL</span> (server-side only). Tables are auto-created on first request, or run{' '}
                    <span className="font-mono text-amber-200">neon/schema.sql</span> once in Neon SQL Editor.
                  </div>
                  <div>
                    3. Open <span className="text-white font-medium">Vercel → Deployments → Redeploy</span>, then click{' '}
                    <span className="text-white font-medium">Sync Now</span> above to turn every indicator green.
                  </div>
                </div>
              )}
            </div>
          )}

          {data.dataWarning && !data.configStatus && (
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-100 flex items-start gap-3">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold text-white">Database Sync Configuration Notice</div>
                <p className="leading-relaxed text-amber-200/90">{data.dataWarning}</p>
              </div>
            </div>
          )}

          {toast && (
            <div className="p-3 rounded-lg bg-[#16A34A]/15 border border-[#16A34A]/40 text-xs text-white">
              {toast}
            </div>
          )}

          {/* A. OVERVIEW */}
          {tab === 'overview' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {[
                  { label: 'Registered Users', val: data.kpis.totalUsers.toLocaleString(), accent: 'text-white' },
                  { label: 'Active Accounts', val: data.kpis.activeUsers.toLocaleString(), accent: 'text-white' },
                  {
                    label: 'Total KES Deposited',
                    val: `KSh ${data.kpis.totalSandboxDeposited.toLocaleString()}`,
                    accent: 'text-[#28A909]',
                  },
                  { label: 'Completed Deposits', val: data.kpis.completedPayments.toLocaleString(), accent: 'text-[#28A909]' },
                  { label: 'Pending STK Pushes', val: pendingPaymentsCount.toLocaleString(), accent: 'text-amber-400' },
                  { label: 'Failed STK Pushes', val: data.kpis.failedPayments.toLocaleString(), accent: 'text-[#F12E3B]' },
                  {
                    label: 'Deposited Referrals',
                    val: `${data.kpis.totalDepositedReferrals ?? data.referrals.filter((r) => r.hasDeposited).length} / ${data.kpis.totalReferredUsers ?? data.referrals.length}`,
                    accent: 'text-white',
                  },
                  {
                    label: 'Influencer Revenue (35%)',
                    val: `KSh ${(data.kpis.totalInfluencerRevenueKes ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                    accent: 'text-[#28A909]',
                  },
                ].map((m) => (
                  <div key={m.label} className="p-4 rounded-xl bg-[#141720] border border-white/10">
                    <div className="text-xs text-[#9299A6]">{m.label}</div>
                    <div className={`font-mono font-bold text-xl tabular-nums mt-1 ${m.accent}`}>
                      {m.val}
                    </div>
                  </div>
                ))}
              </div>

              {/* Quick Jump Monitoring Panels */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <button
                  type="button"
                  onClick={() => setTab('users')}
                  className="p-4 rounded-xl bg-[#141720] hover:bg-[#1A1F2C] border border-white/10 text-left space-y-1.5 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">Registered Users</span>
                    <Users className="w-4 h-4 text-[#F12E3B]" />
                  </div>
                  <div className="text-xs text-[#9299A6]">
                    View all {data.users.length} accounts, Demo &amp; Real balances, referral codes, and KYC status.
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setTab('referrals')}
                  className="p-4 rounded-xl bg-[#141720] hover:bg-[#1A1F2C] border border-white/10 text-left space-y-1.5 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">Influencers &amp; Referrals</span>
                    <Share2 className="w-4 h-4 text-[#28A909]" />
                  </div>
                  <div className="text-xs text-[#9299A6]">
                    Track {(data.influencerStats || []).length} active influencers, referred clients who deposited, and 35% payouts.
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setTab('payments')}
                  className="p-4 rounded-xl bg-[#141720] hover:bg-[#1A1F2C] border border-white/10 text-left space-y-1.5 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">M-PESA Deposits &amp; Withdrawals</span>
                    <CreditCard className="w-4 h-4 text-amber-400" />
                  </div>
                  <div className="text-xs text-[#9299A6]">
                    Monitor all {data.payments.length} STK Push deposits ({pendingPaymentsCount} pending) &amp; {processingWithdrawalsCount} pending withdrawals.
                  </div>
                </button>
              </div>

              <div className="p-5 rounded-xl bg-[#141720] border border-white/10 space-y-2 text-xs text-[#C5CAD3]">
                <div className="font-display font-bold text-base text-white">
                  Platform &amp; Settlement Status
                </div>
                <p>
                  M-PESA Daraja Mode: <strong className="text-white">{data.mpesaEnv || (data.compliance?.mpesaProductionEnabled ? 'PRODUCTION' : 'SANDBOX')}</strong> ·
                  Aviator Engine: <strong className="text-[#28A909]">{data.engineHealth.status}</strong> (Round #{data.engineHealth.currentRound}, {data.engineHealth.effectiveRtpPercent}% RTP) ·
                  AI Odd Analyzer: <strong className="text-white">{data.compliance?.aiAssistantEnabled ? 'ENABLED' : 'DISABLED'}</strong>
                </p>
              </div>
            </div>
          )}

          {/* B. WEBSITE ANALYTICS */}
          {tab === 'analytics' && (() => {
            const traffic = diagnostics?.traffic || getLocalTrafficSummary();
            const viewEntries = Object.entries(traffic.viewCounts).sort((a, b) => b[1] - a[1]);
            const maxViewCount = Math.max(1, ...viewEntries.map(([, c]) => c));
            const totalDevices = Math.max(
              1,
              traffic.deviceCounts.desktop + traffic.deviceCounts.tablet + traffic.deviceCounts.mobile,
            );
            const depositConversionPct =
              data.kpis.totalUsers > 0
                ? ((data.kpis.completedPayments / data.kpis.totalUsers) * 100).toFixed(1)
                : '0.0';
            const withdrawalList = data.withdrawals || [];
            const totalWithdrawnKes = withdrawalList
              .filter((w) => w.status !== 'REJECTED')
              .reduce((sum, w) => sum + Number(w.grossAmountKes || 0), 0);

            return (
              <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-[#9299A6]">
                    Live traffic telemetry, view engagement, device mix, and player conversion metrics.
                  </div>
                  <button
                    type="button"
                    disabled={runningDiag}
                    onClick={() => void runCheckup()}
                    className="px-3.5 py-1.5 rounded-lg bg-[#F12E3B] hover:brightness-110 disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    {runningDiag ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>Refresh Analytics</span>
                  </button>
                </div>

                {/* Analytics KPI Cards */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  {[
                    { label: 'Total Page Views', val: traffic.totalPageViews.toLocaleString() },
                    { label: 'Unique Sessions', val: traffic.uniqueSessions.toLocaleString() },
                    {
                      label: 'Avg Views / Session',
                      val:
                        traffic.uniqueSessions > 0
                          ? (traffic.totalPageViews / traffic.uniqueSessions).toFixed(1)
                          : '0.0',
                    },
                    { label: 'Active Accounts', val: `${data.kpis.activeUsers}/${data.kpis.totalUsers}` },
                    { label: 'Deposit Conversion', val: `${depositConversionPct}%` },
                    { label: 'Total Deposits', val: `KSh ${data.kpis.totalSandboxDeposited.toLocaleString()}` },
                    { label: 'Withdrawal Volume', val: `KSh ${totalWithdrawnKes.toLocaleString()}` },
                    { label: 'Live Connected Pilots', val: data.engineHealth.connectedClients },
                  ].map((card) => (
                    <div key={card.label} className="p-4 rounded-xl bg-[#141720] border border-white/10">
                      <div className="text-xs text-[#9299A6]">{card.label}</div>
                      <div className="font-mono font-bold text-xl tabular-nums text-white mt-1">
                        {card.val}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Page Popularity + Device Breakdown */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  <div className="lg:col-span-7 p-5 rounded-xl bg-[#141720] border border-white/10 space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display font-bold text-base text-white">
                        Traffic by Route / View
                      </h2>
                      <span className="text-[11px] font-mono text-[#9299A6]">
                        {viewEntries.length} active routes
                      </span>
                    </div>
                    {viewEntries.length === 0 ? (
                      <p className="text-xs text-[#9299A6]">
                        Page views will appear here automatically as visitors navigate the website.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {viewEntries.map(([viewName, count]) => {
                          const pct = Math.round((count / maxViewCount) * 100);
                          return (
                            <div key={viewName} className="space-y-1">
                              <div className="flex items-center justify-between text-xs">
                                <span className="font-mono text-white uppercase">{viewName}</span>
                                <span className="font-mono text-[#C5CAD3] tabular-nums">
                                  {count} views
                                </span>
                              </div>
                              <div className="h-2 rounded-full bg-[#080A10] overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-gradient-to-r from-[#F12E3B] to-[#FF6B75]"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="lg:col-span-5 p-5 rounded-xl bg-[#141720] border border-white/10 space-y-4">
                    <h2 className="font-display font-bold text-base text-white">Device Mix</h2>
                    <div className="space-y-3.5">
                      {(
                        [
                          { label: 'Desktop', count: traffic.deviceCounts.desktop, color: '#38BDF8' },
                          { label: 'Mobile', count: traffic.deviceCounts.mobile, color: '#28A909' },
                          { label: 'Tablet', count: traffic.deviceCounts.tablet, color: '#F59E0B' },
                        ] as const
                      ).map((d) => {
                        const pct = Math.round((d.count / totalDevices) * 100);
                        return (
                          <div key={d.label} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-[#C5CAD3]">{d.label}</span>
                              <span className="font-mono text-white tabular-nums">
                                {d.count} ({pct}%)
                              </span>
                            </div>
                            <div className="h-2 rounded-full bg-[#080A10] overflow-hidden">
                              <div
                                className="h-full rounded-full"
                                style={{ width: `${pct}%`, backgroundColor: d.color }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="pt-3 border-t border-white/10 text-xs text-[#9299A6] space-y-1">
                      <div>
                        Data Source:{' '}
                        <span className="text-white font-mono">
                          {diagnostics?.serverDiagnostics
                            ? 'Express Live Beacon'
                            : 'Client Session Tracker'}
                        </span>
                      </div>
                      <div>
                        Aviator Round Throughput:{' '}
                        <span className="text-white font-mono">
                          Round #{data.engineHealth.currentRound} ({data.engineHealth.phase})
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Recent Page Views Stream */}
                <div className="rounded-xl bg-[#141720] border border-white/10 overflow-x-auto">
                  <div className="px-4 py-3 border-b border-white/10 text-xs font-semibold text-white">
                    Recent Live Traffic Events ({traffic.recentEvents.length})
                  </div>
                  <table className="w-full text-xs text-left">
                    <thead className="bg-[#080A10] text-[#9299A6]">
                      <tr>
                        <th className="px-4 py-2">View</th>
                        <th className="px-4 py-2">Device</th>
                        <th className="px-4 py-2">Session</th>
                        <th className="px-4 py-2">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5 font-mono">
                      {traffic.recentEvents.slice(0, 15).map((ev, idx) => (
                        <tr key={`${ev.timestamp}-${idx}`}>
                          <td className="px-4 py-2 text-white uppercase">{ev.view}</td>
                          <td className="px-4 py-2 text-[#C5CAD3]">{ev.device}</td>
                          <td className="px-4 py-2 text-[#9299A6]">{ev.sessionId}</td>
                          <td className="px-4 py-2 text-[#9299A6]">
                            {new Date(ev.timestamp).toLocaleTimeString()}
                          </td>
                        </tr>
                      ))}
                      {traffic.recentEvents.length === 0 && (
                        <tr>
                          <td colSpan={4} className="px-4 py-6 text-center text-[#9299A6] font-sans">
                            No traffic events captured yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {/* C. LIVE WEBSITE CHECKUPS & ENDPOINT DIAGNOSTICS */}
          {tab === 'diagnostics' && (
            <div className="space-y-6">
              {/* Top Action Bar */}
              <div className="p-4 rounded-xl bg-[#141720] border border-white/10 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  {diagnostics?.overallStatus === 'HEALTHY' ? (
                    <CheckCircle2 className="w-6 h-6 text-[#28A909] shrink-0" />
                  ) : diagnostics?.overallStatus === 'CRITICAL' ? (
                    <XCircle className="w-6 h-6 text-[#F12E3B] shrink-0" />
                  ) : (
                    <AlertTriangle className="w-6 h-6 text-amber-400 shrink-0" />
                  )}
                  <div>
                    <div className="font-display font-bold text-base text-white flex items-center gap-2">
                      <span>
                        System Status: {diagnostics?.overallStatus || 'CHECKING...'}
                      </span>
                    </div>
                    <div className="text-xs text-[#9299A6]">
                      Hosting Mode:{' '}
                      <span className="font-mono text-white">
                        {diagnostics?.hostingMode || 'DETECTING'}
                      </span>
                      {diagnostics?.checkedAt && (
                        <> · Last checked {new Date(diagnostics.checkedAt).toLocaleTimeString()}</>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setAutoCheck((v) => !v)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                      autoCheck
                        ? 'bg-[#28A909]/20 border-[#28A909]/50 text-[#28A909]'
                        : 'bg-[#080A10] border-white/10 text-[#C5CAD3] hover:text-white'
                    }`}
                  >
                    Auto-Check (30s): {autoCheck ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!diagnostics) return;
                      void navigator.clipboard
                        .writeText(JSON.stringify(diagnostics, null, 2))
                        .then(() => flash('Diagnostics report copied to clipboard.'));
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#080A10] hover:bg-white/10 border border-white/10 text-xs font-semibold text-[#C5CAD3] flex items-center gap-1.5 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy JSON</span>
                  </button>
                  <button
                    type="button"
                    disabled={runningDiag}
                    onClick={() => void runCheckup()}
                    className="px-4 py-1.5 rounded-lg bg-[#F12E3B] hover:brightness-110 disabled:opacity-60 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    {runningDiag ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Activity className="w-3.5 h-3.5" />
                    )}
                    <span>{runningDiag ? 'Running Checkup...' : 'Run Full Checkup'}</span>
                  </button>
                </div>
              </div>

              {/* Server Runtime Strip (when full-stack Express is live) */}
              {diagnostics?.serverDiagnostics && (
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  {[
                    { label: 'Node Runtime', val: diagnostics.serverDiagnostics.server.nodeVersion },
                    {
                      label: 'Server Uptime',
                      val: `${Math.floor(diagnostics.serverDiagnostics.server.uptimeSeconds / 60)}m ${diagnostics.serverDiagnostics.server.uptimeSeconds % 60}s`,
                    },
                    {
                      label: 'Memory (RSS)',
                      val: `${diagnostics.serverDiagnostics.server.memoryRssMb} MB`,
                    },
                    {
                      label: 'DB Probe (SELECT 1)',
                      val: `${diagnostics.serverDiagnostics.database.latencyMs} ms`,
                    },
                    {
                      label: 'Gemini AI / M-PESA',
                      val: `${diagnostics.serverDiagnostics.services.geminiConfigured ? 'AI OK' : 'AI OFF'} · ${diagnostics.serverDiagnostics.services.mpesaConfigured ? 'Daraja OK' : 'Sandbox'}`,
                    },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="p-3.5 rounded-xl bg-[#141720] border border-white/10"
                    >
                      <div className="text-[11px] text-[#9299A6]">{item.label}</div>
                      <div className="font-mono font-bold text-sm text-white mt-1 tabular-nums">
                        {item.val}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Live Website Checkups Grid */}
              <div className="space-y-3">
                <h2 className="font-display font-bold text-base text-white">
                  Live Website Checkups
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {(diagnostics?.checkups || []).map((chk) => (
                    <div
                      key={chk.id}
                      className="p-4 rounded-xl bg-[#141720] border border-white/10 flex items-start justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] font-mono uppercase text-[#9299A6]">
                            {chk.category}
                          </span>
                          {typeof chk.latencyMs === 'number' && chk.latencyMs > 0 && (
                            <span className="text-[10px] font-mono text-[#38BDF8] tabular-nums">
                              {chk.latencyMs}ms
                            </span>
                          )}
                        </div>
                        <div className="text-sm font-semibold text-white">{chk.name}</div>
                        <p className="text-xs text-[#9299A6] leading-relaxed">{chk.detail}</p>
                      </div>
                      <span
                        className={`shrink-0 px-2 py-0.5 rounded font-mono text-[11px] font-bold ${
                          chk.status === 'PASS'
                            ? 'bg-[#28A909]/20 text-[#28A909]'
                            : chk.status === 'WARN'
                              ? 'bg-amber-500/20 text-amber-400'
                              : 'bg-[#F12E3B]/20 text-[#F12E3B]'
                        }`}
                      >
                        {chk.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Endpoint Diagnostics Table */}
              <div className="rounded-xl bg-[#141720] border border-white/10 overflow-x-auto">
                <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">
                    Live Endpoint Diagnostics ({diagnostics?.endpoints.length || 0} probes)
                  </span>
                  <span className="text-[11px] text-[#9299A6]">
                    Real HTTP &amp; WebSocket latency measurements from current origin
                  </span>
                </div>
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#080A10] text-[#9299A6]">
                    <tr>
                      <th className="px-4 py-2.5">Endpoint</th>
                      <th className="px-4 py-2.5">Method</th>
                      <th className="px-4 py-2.5">HTTP</th>
                      <th className="px-4 py-2.5">Latency</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Diagnostic Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {(diagnostics?.endpoints || []).map((ep) => (
                      <tr key={ep.id}>
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-white">{ep.label}</div>
                          <div className="font-mono text-[11px] text-[#9299A6]">{ep.path}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#C5CAD3]">{ep.method}</td>
                        <td className="px-4 py-2.5 font-mono text-white tabular-nums">
                          {ep.httpCode}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#38BDF8] tabular-nums">
                          {ep.latencyMs} ms
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`px-2 py-0.5 rounded font-mono text-[11px] font-bold ${
                              ep.status === 'PASS'
                                ? 'bg-[#28A909]/20 text-[#28A909]'
                                : ep.status === 'WARN'
                                  ? 'bg-amber-500/20 text-amber-400'
                                  : 'bg-[#F12E3B]/20 text-[#F12E3B]'
                            }`}
                          >
                            {ep.status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-[#C5CAD3]">{ep.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* E. REFERRALS & INFLUENCER REVENUE MONITORING */}
          {tab === 'referrals' && (() => {
            const activeInfluencers = data.influencerStats || [];
            const activeByUid = new Map(activeInfluencers.map((inf) => [inf.referrerUid, inf]));
            const allInfluencerRows: AdminInfluencerSummary[] = showAllUsersCodes
              ? data.users
                  .map(
                    (u) =>
                      activeByUid.get(u.uid) || {
                        referrerId: u.id,
                        referrerUid: u.uid,
                        referrerName: u.displayName,
                        referrerEmail: u.email,
                        referralCode: u.referralCode,
                        totalJoined: 0,
                        depositedClientsCount: 0,
                        totalClientDepositsKes: 0,
                        influencerRevenueKes: 0,
                      },
                  )
                  .sort(
                    (a, b) =>
                      b.influencerRevenueKes - a.influencerRevenueKes ||
                      b.depositedClientsCount - a.depositedClientsCount ||
                      b.totalJoined - a.totalJoined,
                  )
              : activeInfluencers;

            const allRefClients = data.referrals || [];
            const totalJoined = data.kpis.totalReferredUsers ?? allRefClients.length;
            const totalDepositedClients =
              data.kpis.totalDepositedReferrals ?? allRefClients.filter((r) => r.hasDeposited).length;
            const totalClientDeposits =
              data.kpis.totalReferredDepositsKes ??
              allRefClients.reduce((s, r) => s + (r.hasDeposited ? r.totalDepositedKes : 0), 0);
            const totalInfluencerRev =
              data.kpis.totalInfluencerRevenueKes ?? Number((totalClientDeposits * 0.35).toFixed(2));

            const q = influencerSearch.trim().toLowerCase();
            const filteredInfluencers = allInfluencerRows.filter(
              (inf) =>
                !q ||
                inf.referrerName.toLowerCase().includes(q) ||
                inf.referrerEmail.toLowerCase().includes(q) ||
                inf.referralCode.toLowerCase().includes(q),
            );
            const filteredClients = allRefClients.filter((c) => {
              if (depositedOnlyFilter && !c.hasDeposited) return false;
              if (!q) return true;
              return (
                c.referrerName.toLowerCase().includes(q) ||
                c.referrerEmail.toLowerCase().includes(q) ||
                c.referralCode.toLowerCase().includes(q) ||
                c.referredName.toLowerCase().includes(q) ||
                c.referredEmail.toLowerCase().includes(q)
              );
            });

            return (
              <div className="space-y-6">
                {/* Summary KPIs */}
                <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
                  {[
                    { label: 'Active Influencers', val: activeInfluencers.length.toLocaleString(), accent: 'text-white' },
                    { label: 'Joined via Links', val: totalJoined.toLocaleString(), accent: 'text-white' },
                    { label: 'Joined & Deposited', val: totalDepositedClients.toLocaleString(), accent: 'text-[#28A909]' },
                    {
                      label: 'Client Deposits',
                      val: `KSh ${totalClientDeposits.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                      accent: 'text-white',
                    },
                    {
                      label: 'Influencer Revenue (35%)',
                      val: `KSh ${totalInfluencerRev.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                      accent: 'text-[#28A909]',
                    },
                  ].map((item) => (
                    <div key={item.label} className="p-4 rounded-xl bg-[#141720] border border-white/10">
                      <div className="text-[11px] text-[#9299A6]">{item.label}</div>
                      <div className={`font-mono font-bold text-lg sm:text-xl tabular-nums mt-1 ${item.accent}`}>
                        {item.val}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Search + Filter Controls */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <input
                    type="text"
                    value={influencerSearch}
                    onChange={(e) => setInfluencerSearch(e.target.value)}
                    placeholder="Search by influencer, client email, or referral code..."
                    className="w-full max-w-md px-3.5 py-2 bg-[#141720] border border-white/15 rounded-md text-xs text-white"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAllUsersCodes((v) => !v)}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                        showAllUsersCodes
                          ? 'bg-[#38BDF8]/20 border border-[#38BDF8]/50 text-[#38BDF8]'
                          : 'bg-[#141720] border border-white/10 text-[#C5CAD3]'
                      }`}
                    >
                      {showAllUsersCodes
                        ? `All User Codes (${data.users.length})`
                        : `Active Influencers (${activeInfluencers.length})`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDepositedOnlyFilter(false)}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                        !depositedOnlyFilter
                          ? 'bg-[#F12E3B] text-white'
                          : 'bg-[#141720] border border-white/10 text-[#C5CAD3]'
                      }`}
                    >
                      All Clients ({allRefClients.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setDepositedOnlyFilter(true)}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                        depositedOnlyFilter
                          ? 'bg-[#28A909] text-white'
                          : 'bg-[#141720] border border-white/10 text-[#C5CAD3]'
                      }`}
                    >
                      Deposited Only ({totalDepositedClients})
                    </button>
                  </div>
                </div>

                {/* Influencer Summary Leaderboard Table */}
                <div className="rounded-xl bg-[#141720] border border-white/10 overflow-x-auto">
                  <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">
                      Influencer Performance &amp; Revenue (35% of Deposited Client Funds)
                    </span>
                    <span className="text-[11px] font-mono text-[#9299A6]">
                      {filteredInfluencers.length} {showAllUsersCodes ? 'accounts' : 'active influencers'}
                    </span>
                  </div>
                  <table className="w-full text-xs text-left">
                    <thead className="bg-[#080A10] text-[#9299A6]">
                      <tr>
                        <th className="px-4 py-2.5">Influencer</th>
                        <th className="px-4 py-2.5">Referral Code</th>
                        <th className="px-4 py-2.5 text-right">Joined</th>
                        <th className="px-4 py-2.5 text-right">Deposited Clients</th>
                        <th className="px-4 py-2.5 text-right">Client Deposits (KES)</th>
                        <th className="px-4 py-2.5 text-right">Influencer Revenue (35%)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {filteredInfluencers.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-6 text-center text-[#9299A6]">
                            No influencer referrals recorded yet. Click &ldquo;Active Influencers&rdquo; above to toggle and inspect all registered users&apos; referral codes.
                          </td>
                        </tr>
                      ) : (
                        filteredInfluencers.map((inf) => (
                          <tr key={inf.referrerUid} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-2.5">
                              <div className="font-semibold text-white">{inf.referrerName}</div>
                              <div className="text-[11px] text-[#9299A6]">{inf.referrerEmail}</div>
                            </td>
                            <td className="px-4 py-2.5 font-mono text-[#C5CAD3]">{inf.referralCode}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-white">
                              {inf.totalJoined}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-[#28A909]">
                              {inf.depositedClientsCount}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-white">
                              KSh {inf.totalClientDepositsKes.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums font-bold text-[#28A909]">
                              KSh {inf.influencerRevenueKes.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Detailed Per-Client Referral Deposit Attribution Table */}
                <div className="rounded-xl bg-[#141720] border border-white/10 overflow-x-auto">
                  <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">
                      Referred Clients &amp; Deposit Attribution ({filteredClients.length})
                    </span>
                    <span className="text-[11px] text-[#9299A6]">
                      Only clients with completed deposits generate revenue
                    </span>
                  </div>
                  <table className="w-full text-xs text-left">
                    <thead className="bg-[#080A10] text-[#9299A6]">
                      <tr>
                        <th className="px-4 py-2.5">Influencer</th>
                        <th className="px-4 py-2.5">Invited Client</th>
                        <th className="px-4 py-2.5">Deposit Status</th>
                        <th className="px-4 py-2.5 text-right">Client Deposited</th>
                        <th className="px-4 py-2.5 text-right">Influencer Revenue</th>
                        <th className="px-4 py-2.5">Joined</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {filteredClients.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-6 text-center text-[#9299A6]">
                            No referred clients match this filter yet.
                          </td>
                        </tr>
                      ) : (
                        filteredClients.map((rec) => (
                          <tr key={`${rec.referralCode}-${rec.id}`} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-2.5">
                              <div className="font-semibold text-white">{rec.referrerName}</div>
                              <div className="font-mono text-[11px] text-[#9299A6]">{rec.referralCode}</div>
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="text-white">{rec.referredName}</div>
                              <div className="text-[11px] text-[#9299A6]">{rec.referredEmail}</div>
                            </td>
                            <td className="px-4 py-2.5">
                              <span
                                className={`px-2 py-0.5 rounded font-mono text-[11px] font-bold ${
                                  rec.hasDeposited
                                    ? 'bg-[#28A909]/20 text-[#28A909]'
                                    : 'bg-white/5 text-[#9299A6]'
                                }`}
                              >
                                {rec.hasDeposited ? 'DEPOSITED' : 'NO DEPOSIT'}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-white">
                              KSh {rec.totalDepositedKes.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-[#28A909]">
                              {rec.hasDeposited
                                ? `KSh ${rec.influencerRevenueKes.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                                : '—'}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-[#9299A6]">
                              {new Date(rec.createdAt).toLocaleDateString()}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {/* D. USER MANAGEMENT */}
          {tab === 'users' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search by name, email, phone, or referral code..."
                  className="w-full max-w-md px-3.5 py-2 bg-[#141720] border border-white/15 rounded-md text-xs text-white"
                />
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { id: 'ALL', label: `All (${data.users.length})` },
                      { id: 'ACTIVE', label: 'Active' },
                      { id: 'DEPOSITED', label: 'With Real Balance / Deposits' },
                      { id: 'SUSPENDED', label: 'Suspended' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setUserFilter(f.id)}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                        userFilter === f.id
                          ? 'bg-[#F12E3B] text-white'
                          : 'bg-[#141720] border border-white/10 text-[#C5CAD3]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-xl bg-[#141720] border border-white/10 overflow-x-auto">
                <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between text-xs">
                  <span className="font-semibold text-white">
                    Registered Accounts ({filteredUsers.length} of {data.users.length})
                  </span>
                  <span className="text-[#9299A6]">Sorted newest first</span>
                </div>
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#080A10] text-[#9299A6]">
                    <tr>
                      <th className="px-4 py-2.5">User &amp; Contact</th>
                      <th className="px-4 py-2.5">Referral Info</th>
                      <th className="px-4 py-2.5">Status / KYC</th>
                      <th className="px-4 py-2.5 text-right">Demo KES</th>
                      <th className="px-4 py-2.5 text-right">Real KES</th>
                      <th className="px-4 py-2.5 text-right">Deposited</th>
                      <th className="px-4 py-2.5">Joined</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {filteredUsers.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-6 text-center text-[#9299A6]">
                          No registered users match this filter.
                        </td>
                      </tr>
                    ) : (
                      filteredUsers.map((u) => {
                        const userTotalDeposited =
                          depositedByUserKey.get(u.uid) ||
                          depositedByUserKey.get(u.email.toLowerCase()) ||
                          0;
                        return (
                          <tr key={`${u.uid}-${u.id}`} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-white flex items-center gap-1.5">
                                <span>{u.displayName}</span>
                                {u.role !== 'USER' && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#F12E3B]/20 text-[#F12E3B] font-mono text-[10px]">
                                    {u.role}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[#9299A6]">{u.email}</div>
                              {u.phone && (
                                <div className="text-[11px] font-mono text-[#C5CAD3]">{u.phone}</div>
                              )}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-[11px]">
                              <div className="text-white">{u.referralCode}</div>
                              {u.referredByCode ? (
                                <div className="text-[#28A909]">Via: {u.referredByCode}</div>
                              ) : (
                                <div className="text-[#9299A6]">Direct</div>
                              )}
                            </td>
                            <td className="px-4 py-2.5">
                              <div
                                className={`font-semibold ${
                                  u.status === 'ACTIVE' ? 'text-[#28A909]' : 'text-[#F12E3B]'
                                }`}
                              >
                                {u.status}
                              </div>
                              <div className="text-[11px] text-[#9299A6]">KYC: {u.kycStatus}</div>
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#C5CAD3]">
                              {u.demoBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-white">
                              {u.sandboxCashBalance.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                              })}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#28A909]">
                              KSh {userTotalDeposited.toLocaleString()}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-[11px] text-[#9299A6]">
                              {new Date(u.createdAt).toLocaleDateString()}
                            </td>
                            <td className="px-4 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => openEditUser(u)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#F12E3B]/15 hover:bg-[#F12E3B]/25 border border-[#F12E3B]/30 text-white text-xs font-medium cursor-pointer"
                              >
                                <Pencil className="w-3 h-3 text-[#F12E3B]" />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void updateUser(u, {
                                    status: u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE',
                                  })
                                }
                                className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 text-xs cursor-pointer"
                              >
                                {u.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
                              </button>
                              {u.kycStatus !== 'VERIFIED' && (
                                <button
                                  type="button"
                                  onClick={() => void updateUser(u, { kycStatus: 'VERIFIED' })}
                                  className="px-2.5 py-1 rounded bg-[#16A34A]/20 text-[#16A34A] hover:bg-[#16A34A]/30 text-xs cursor-pointer"
                                >
                                  Verify KYC
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* C. GAME MANAGEMENT */}
          {tab === 'games' && (
            <div className="rounded-xl bg-[#141720] border border-white/10 overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#080A10] text-[#9299A6]">
                  <tr>
                    <th className="px-4 py-2.5">Game</th>
                    <th className="px-4 py-2.5">Category</th>
                    <th className="px-4 py-2.5 text-right">RTP</th>
                    <th className="px-4 py-2.5 text-right">Rounds Played</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Toggle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {data.games.map((g) => (
                    <tr key={g.id}>
                      <td className="px-4 py-2.5 font-medium text-white">{g.name}</td>
                      <td className="px-4 py-2.5 text-[#9299A6]">{g.category}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{g.rtpPercent}%</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {g.totalRoundsPlayed.toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 font-semibold">
                        <span className={g.status === 'ACTIVE' ? 'text-[#16A34A]' : 'text-[#F12E3B]'}>
                          {g.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => void toggleGameStatus(g)}
                          className="px-3 py-1 rounded bg-white/5 hover:bg-white/10 text-xs cursor-pointer"
                        >
                          {g.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* D. AVIATOR MANAGEMENT */}
          {tab === 'aviator' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="p-4 rounded-xl bg-[#141720] border border-white/10">
                  <div className="text-xs text-[#9299A6]">Engine Status</div>
                  <div className="font-mono font-bold text-lg text-[#16A34A] mt-1">
                    {data.engineHealth.status}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-[#141720] border border-white/10">
                  <div className="text-xs text-[#9299A6]">Current Round</div>
                  <div className="font-mono font-bold text-lg text-white tabular-nums mt-1">
                    #{data.engineHealth.currentRound} · {data.engineHealth.phase}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-[#141720] border border-white/10">
                  <div className="text-xs text-[#9299A6]">Active Hedging Factor</div>
                  <div className="font-mono font-bold text-lg text-[#F12E3B] tabular-nums mt-1">
                    {data.engineHealth.hedgingFactor.toFixed(1)}%
                  </div>
                  <div className="text-[11px] text-[#9299A6] mt-0.5">
                    Effective RTP {data.engineHealth.effectiveRtpPercent.toFixed(1)}%
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-[#141720] border border-white/10">
                  <div className="text-xs text-[#9299A6]">Live Round Exposure</div>
                  <div className="font-mono font-bold text-lg text-white tabular-nums mt-1">
                    KSh {data.engineHealth.liveExposureKes.toLocaleString()}
                  </div>
                  <div className="text-[11px] text-[#9299A6] mt-0.5">
                    Cap KSh {data.engineHealth.maxPayoutCapKes.toLocaleString()}
                  </div>
                </div>
              </div>

              {/* ADMIN-ONLY AVIATOR HEDGING FACTOR CONTROL */}
              <form
                onSubmit={saveHedgingConfig}
                className="p-5 sm:p-6 rounded-xl bg-[#141720] border border-[#F12E3B]/35 space-y-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="p-2.5 rounded-lg bg-[#F12E3B]/15 text-[#F12E3B]">
                      <Sliders className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="font-display font-bold text-base text-white">
                          Aviator Risk Hedging Factor
                        </h2>
                        <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-[#F12E3B]/20 text-[#F12E3B] font-bold">
                          Admin Only
                        </span>
                      </div>
                      <p className="text-xs text-[#9299A6] mt-1">
                        Controls the server-authoritative Aviator house hedging margin (1.0% – 25.0%) and maximum live payout exposure cap. Applies immediately from the next flight and is never exposed to players.
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-[#9299A6]">Target Effective RTP</div>
                    <div className="font-mono font-bold text-xl text-[#16A34A] tabular-nums">
                      {(100 - hedgingFactorDraft).toFixed(1)}%
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-end">
                  <div className="md:col-span-7 space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <label className="font-semibold text-[#C5CAD3]">
                        Hedging Factor (%)
                      </label>
                      <span className="font-mono font-bold text-white tabular-nums">
                        {hedgingFactorDraft.toFixed(1)}% House Hedge
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={25}
                      step={0.5}
                      value={hedgingFactorDraft}
                      onChange={(e) => setHedgingFactorDraft(Number(e.target.value))}
                      className="w-full accent-[#F12E3B] cursor-pointer"
                    />
                    <div className="flex flex-wrap gap-2">
                      {[
                        { label: 'Low (2%)', val: 2.0 },
                        { label: 'Standard (3%)', val: 3.0 },
                        { label: 'Medium (7%)', val: 7.0 },
                        { label: 'High (12%)', val: 12.0 },
                        { label: '20% Hedge', val: 20.0 },
                        { label: 'Max Hedge (25%)', val: 25.0 },
                      ].map((preset) => (
                        <button
                          key={preset.val}
                          type="button"
                          onClick={() => setHedgingFactorDraft(preset.val)}
                          className={`px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors cursor-pointer ${
                            Math.abs(hedgingFactorDraft - preset.val) < 0.01
                              ? 'bg-[#F12E3B] border-[#F12E3B] text-white'
                              : 'bg-[#080A10] border-white/10 text-[#C5CAD3] hover:text-white'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="md:col-span-2">
                    <label className="block text-xs font-semibold text-[#C5CAD3] mb-1.5">
                      Exact %
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={25}
                      step={0.5}
                      value={hedgingFactorDraft}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) setHedgingFactorDraft(Math.max(1, Math.min(25, v)));
                      }}
                      className="w-full px-3 py-2 bg-[#080A10] border border-white/15 rounded-md font-mono text-sm text-white focus:outline-none focus:border-[#F12E3B]"
                    />
                  </div>

                  <div className="md:col-span-3">
                    <label className="block text-xs font-semibold text-[#C5CAD3] mb-1.5">
                      Max Round Exposure Cap (KSh)
                    </label>
                    <input
                      type="number"
                      min={10000}
                      max={10000000}
                      step={10000}
                      value={maxPayoutCapDraft}
                      onChange={(e) => setMaxPayoutCapDraft(e.target.value)}
                      className="w-full px-3 py-2 bg-[#080A10] border border-white/15 rounded-md font-mono text-sm text-white focus:outline-none focus:border-[#F12E3B]"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10">
                  <div className="text-[11px] text-[#9299A6]">
                    Restricted to <strong className="text-white">SUPER_ADMIN</strong> &amp; <strong className="text-white">GAME_ADMIN</strong> roles · Every change is written to the immutable audit trail.
                  </div>
                  <button
                    type="submit"
                    disabled={savingHedging}
                    className="px-5 py-2.5 bg-[#F12E3B] hover:bg-[#D9202D] disabled:opacity-60 text-white text-xs font-bold rounded-lg flex items-center gap-2 cursor-pointer"
                  >
                    {savingHedging && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Save Hedging Factor</span>
                  </button>
                </div>
              </form>

              <div className="rounded-xl bg-[#141720] border border-white/10 overflow-x-auto">
                <div className="px-4 py-3 border-b border-white/10 text-xs font-semibold text-white">
                  Recent Cryptographic Flight Rounds
                </div>
                <table className="w-full text-xs text-left font-mono tabular-nums">
                  <thead className="bg-[#080A10] text-[#9299A6] font-sans">
                    <tr>
                      <th className="px-4 py-2">Round</th>
                      <th className="px-4 py-2 text-right">Crash Point</th>
                      <th className="px-4 py-2">SHA-256 Seed Hash</th>
                      <th className="px-4 py-2">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {data.rounds.slice(0, 15).map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-2 text-white">#{r.roundNumber}</td>
                        <td className="px-4 py-2 text-right font-bold text-[#F12E3B]">
                          {r.crashMultiplier.toFixed(2)}x
                        </td>
                        <td className="px-4 py-2 text-[#9299A6] truncate max-w-[260px]">
                          {r.serverSeedHash}
                        </td>
                        <td className="px-4 py-2 text-[#9299A6]">
                          {new Date(r.startedAt).toLocaleTimeString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* E. AI MANAGEMENT */}
          {tab === 'ai' && (
            <div className="space-y-4">
              <div className="p-5 rounded-xl bg-[#141720] border border-white/10 flex items-center justify-between">
                <div>
                  <div className="font-semibold text-sm text-white">AI Gaming Assistant Module</div>
                  <div className="text-xs text-[#9299A6]">
                    Model: Gemini 4 Hydrogen · Historical statistical analysis only (zero predictions)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void toggleAiModule()}
                  className={`px-4 py-2 rounded-md text-xs font-semibold cursor-pointer ${
                    data.compliance?.aiAssistantEnabled
                      ? 'bg-[#16A34A] text-white'
                      : 'bg-white/10 text-[#C5CAD3]'
                  }`}
                >
                  {data.compliance?.aiAssistantEnabled ? 'Enabled (Click to Disable)' : 'Disabled (Click to Enable)'}
                </button>
              </div>
              <div className="rounded-xl bg-[#141720] border border-white/10 p-5 space-y-3">
                <div className="font-semibold text-sm text-white">
                  Archived AI Reports ({data.aiReports.length})
                </div>
                {data.aiReports.map((rep) => (
                  <div key={rep.id} className="p-3 rounded-lg bg-[#080A10] border border-white/10 text-xs">
                    <div className="font-semibold text-white">{rep.title}</div>
                    <div className="text-[#9299A6] mt-0.5">{rep.reportType} · {new Date(rep.createdAt).toLocaleString()}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* F. WEBSITE CMS */}
          {tab === 'website' && (
            <form onSubmit={saveBanner} className="p-6 rounded-xl bg-[#141720] border border-white/10 space-y-4">
              <h2 className="font-display font-bold text-base text-white">Homepage Announcement & Content</h2>
              <textarea
                rows={3}
                value={announcementDraft}
                onChange={(e) => setAnnouncementDraft(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md text-sm text-white"
              />
              <button
                type="submit"
                className="px-5 py-2 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-xs font-semibold rounded-md cursor-pointer"
              >
                Publish Content Update
              </button>
            </form>
          )}

          {/* G. MOBILE APP MANAGEMENT */}
          {tab === 'mobile' && (
            <form onSubmit={saveMobileConfig} className="p-6 rounded-xl bg-[#141720] border border-white/10 space-y-4">
              <h2 className="font-display font-bold text-base text-white">
                iOS & Android Demo Build Versions
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-[#9299A6] mb-1">iOS Build Version</label>
                  <input
                    type="text"
                    value={iosVersionDraft}
                    onChange={(e) => setIosVersionDraft(e.target.value)}
                    className="w-full px-3.5 py-2 bg-[#080A10] border border-white/15 rounded-md font-mono text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#9299A6] mb-1">Android Build Version</label>
                  <input
                    type="text"
                    value={androidVersionDraft}
                    onChange={(e) => setAndroidVersionDraft(e.target.value)}
                    className="w-full px-3.5 py-2 bg-[#080A10] border border-white/15 rounded-md font-mono text-sm text-white"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="px-5 py-2 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-xs font-semibold rounded-md cursor-pointer"
              >
                Save Mobile Configuration
              </button>
            </form>
          )}

          {/* K. PAYMENT MANAGEMENT */}
          {tab === 'payments' && (() => {
            const pq = paymentSearch.trim().toLowerCase();
            const filteredPayments = data.payments.filter((p) => {
              if (paymentStatusFilter !== 'ALL' && p.status !== paymentStatusFilter) return false;
              if (!pq) return true;
              return (
                (p.userEmail || '').toLowerCase().includes(pq) ||
                (p.userName || '').toLowerCase().includes(pq) ||
                (p.phone || '').toLowerCase().includes(pq) ||
                (p.mpesaReceipt || '').toLowerCase().includes(pq) ||
                (p.checkoutRequestId || '').toLowerCase().includes(pq)
              );
            });

            return (
              <div className="space-y-5">
                {/* Deposit KPI Summary Strip */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
                  <div className="p-4 rounded-xl bg-[#141720] border border-white/10">
                    <div className="text-[11px] text-[#9299A6]">Total Completed Volume</div>
                    <div className="font-mono font-bold text-lg text-[#28A909] tabular-nums mt-1">
                      KSh {data.kpis.totalSandboxDeposited.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-[#141720] border border-white/10">
                    <div className="text-[11px] text-[#9299A6]">Completed Deposits</div>
                    <div className="font-mono font-bold text-lg text-white tabular-nums mt-1">
                      {data.kpis.completedPayments}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-[#141720] border border-white/10">
                    <div className="text-[11px] text-[#9299A6]">Pending STK Pushes</div>
                    <div className="font-mono font-bold text-lg text-amber-400 tabular-nums mt-1">
                      {pendingPaymentsCount}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-[#141720] border border-white/10">
                    <div className="text-[11px] text-[#9299A6]">Failed / Cancelled</div>
                    <div className="font-mono font-bold text-lg text-[#F12E3B] tabular-nums mt-1">
                      {data.kpis.failedPayments}
                    </div>
                  </div>
                </div>

                <div className="p-3.5 rounded-lg bg-[#141720] border border-white/10 text-xs text-[#C5CAD3] flex flex-wrap items-center justify-between gap-2">
                  <div>
                    Daraja Environment:{' '}
                    <strong className="text-white">
                      {data.mpesaEnv || (data.compliance?.mpesaProductionEnabled ? 'PRODUCTION' : 'SANDBOX')}
                    </strong>{' '}
                    · Currency: <strong className="text-white">KES</strong> · Min Deposit:{' '}
                    <strong className="text-white">KSh 10</strong>
                  </div>
                  <span className="text-[11px] text-[#9299A6]">
                    Showing {filteredPayments.length} of {data.payments.length} deposits
                  </span>
                </div>

                {/* Search + Status Filter */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <input
                    type="text"
                    value={paymentSearch}
                    onChange={(e) => setPaymentSearch(e.target.value)}
                    placeholder="Search deposits by user email, phone, receipt, or CheckoutRequestID..."
                    className="w-full max-w-md px-3.5 py-2 bg-[#141720] border border-white/15 rounded-md text-xs text-white"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    {(['ALL', 'COMPLETED', 'PENDING', 'FAILED'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setPaymentStatusFilter(st)}
                        className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                          paymentStatusFilter === st
                            ? 'bg-[#F12E3B] text-white'
                            : 'bg-[#141720] border border-white/10 text-[#C5CAD3]'
                        }`}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl bg-[#141720] border border-white/10 overflow-x-auto">
                  <div className="px-4 py-3 border-b border-white/10 text-xs font-semibold text-white">
                    Incoming M-PESA STK Push Deposits ({filteredPayments.length})
                  </div>
                  <table className="w-full text-xs text-left font-mono tabular-nums">
                    <thead className="bg-[#080A10] text-[#9299A6] font-sans">
                      <tr>
                        <th className="px-4 py-2.5">Date / Time</th>
                        <th className="px-4 py-2.5">User</th>
                        <th className="px-4 py-2.5">Phone</th>
                        <th className="px-4 py-2.5 text-right">Amount</th>
                        <th className="px-4 py-2.5">Receipt &amp; Checkout ID</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {filteredPayments.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-4 py-6 text-center text-[#9299A6] font-sans">
                            No M-PESA deposits match this filter yet.
                          </td>
                        </tr>
                      ) : (
                        filteredPayments.map((p) => (
                          <tr key={p.id} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-2.5 text-[11px] text-[#9299A6] whitespace-nowrap">
                              {new Date(p.createdAt).toLocaleString()}
                            </td>
                            <td className="px-4 py-2.5 font-sans">
                              <div className="font-medium text-white">
                                {p.userName || 'Registered Pilot'}
                              </div>
                              <div className="text-[11px] text-[#9299A6]">
                                {p.userEmail || p.userUid || '—'}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 text-[#C5CAD3]">{p.phone}</td>
                            <td className="px-4 py-2.5 text-right font-bold text-white">
                              KSh {p.amountKes.toLocaleString()}
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="text-white">{p.mpesaReceipt || '—'}</div>
                              <div className="text-[10px] text-[#9299A6] truncate max-w-[190px]">
                                {p.checkoutRequestId}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 font-sans">
                              <span
                                className={`px-2 py-0.5 rounded font-mono text-[11px] font-bold ${
                                  p.status === 'COMPLETED'
                                    ? 'bg-[#28A909]/20 text-[#28A909]'
                                    : p.status === 'PENDING'
                                      ? 'bg-amber-500/20 text-amber-400'
                                      : 'bg-[#F12E3B]/20 text-[#F12E3B]'
                                }`}
                              >
                                {p.status}
                              </span>
                              {p.resultDesc && (
                                <div
                                  title={p.resultDesc}
                                  className="text-[10px] text-[#9299A6] mt-1 max-w-[230px] whitespace-normal break-words leading-snug"
                                >
                                  {p.resultDesc}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-right font-sans whitespace-nowrap space-x-1.5">
                              {p.status !== 'COMPLETED' ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void reconcileDeposit(p, 'COMPLETED')}
                                    className="px-2.5 py-1 rounded bg-[#16A34A]/20 text-[#16A34A] hover:bg-[#16A34A]/30 text-[11px] font-semibold cursor-pointer"
                                  >
                                    Credit
                                  </button>
                                  {p.status === 'PENDING' && (
                                    <button
                                      type="button"
                                      onClick={() => void reconcileDeposit(p, 'FAILED')}
                                      className="px-2.5 py-1 rounded bg-[#F12E3B]/20 text-[#F12E3B] hover:bg-[#F12E3B]/30 text-[11px] font-semibold cursor-pointer"
                                    >
                                      Fail
                                    </button>
                                  )}
                                </>
                              ) : (
                                <span className="text-[#9299A6]">—</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="rounded-xl bg-[#141720] border border-white/10 overflow-x-auto">
                  <div className="px-4 py-3 border-b border-white/10 text-xs font-semibold text-white">
                    Real Account Withdrawals (30% Withholding Breakdown · 3–5h Window)
                  </div>
                  <table className="w-full text-xs text-left font-mono tabular-nums">
                    <thead className="bg-[#080A10] text-[#9299A6] font-sans">
                      <tr>
                        <th className="px-4 py-2.5">Date / Ref</th>
                        <th className="px-4 py-2.5">User</th>
                        <th className="px-4 py-2.5">Phone</th>
                        <th className="px-4 py-2.5 text-right">Requested</th>
                        <th className="px-4 py-2.5 text-right">30% Withholding</th>
                        <th className="px-4 py-2.5 text-right">Net Payout</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {(data.withdrawals || []).length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-4 py-5 text-center text-[#9299A6] font-sans">
                            No withdrawal requests yet.
                          </td>
                        </tr>
                      ) : (
                        (data.withdrawals || []).map((w) => (
                          <tr key={w.id} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-2.5">
                              <div className="text-white">{w.referenceCode}</div>
                              <div className="text-[10px] text-[#9299A6]">
                                {new Date(w.createdAt).toLocaleString()}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 font-sans">
                              <div className="font-medium text-white">
                                {w.userName || 'Registered Pilot'}
                              </div>
                              <div className="text-[11px] text-[#9299A6]">
                                {w.userEmail || '—'}
                              </div>
                            </td>
                            <td className="px-4 py-2.5">{w.phone}</td>
                            <td className="px-4 py-2.5 text-right text-white">
                              KSh {w.grossAmountKes.toLocaleString()}
                            </td>
                            <td className="px-4 py-2.5 text-right text-[#F12E3B]">
                              KSh {(w.taxAmountKes ?? w.grossAmountKes * 0.3).toLocaleString()}
                            </td>
                            <td className="px-4 py-2.5 text-right text-[#16A34A] font-bold">
                              KSh {(w.netPayoutKes ?? w.grossAmountKes * 0.7).toLocaleString()}
                            </td>
                            <td className="px-4 py-2.5 font-sans font-semibold">{w.status}</td>
                            <td className="px-4 py-2.5 text-right space-x-1.5 font-sans whitespace-nowrap">
                              {w.status === 'PROCESSING' ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void updateWithdrawalStatus(w.id, 'COMPLETED')}
                                    className="px-2.5 py-1 rounded bg-[#16A34A]/20 text-[#16A34A] hover:bg-[#16A34A]/30 text-[11px] font-semibold cursor-pointer"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void updateWithdrawalStatus(w.id, 'REJECTED')}
                                    className="px-2.5 py-1 rounded bg-[#F12E3B]/20 text-[#F12E3B] hover:bg-[#F12E3B]/30 text-[11px] font-semibold cursor-pointer"
                                  >
                                    Reject
                                  </button>
                                </>
                              ) : (
                                <span className="text-[#9299A6]">—</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {/* I. PROMOTION MANAGEMENT */}
          {tab === 'promotions' && (
            <div className="space-y-5">
              <form
                onSubmit={createPromo}
                className="p-5 rounded-xl bg-[#141720] border border-white/10 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
              >
                <div>
                  <label className="block text-xs text-[#9299A6] mb-1">Code</label>
                  <input
                    required
                    value={promoCode}
                    onChange={(e) => setPromoCode(e.target.value)}
                    placeholder="SPRING50"
                    className="w-full px-3 py-2 bg-[#080A10] border border-white/15 rounded text-xs font-mono text-white uppercase"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs text-[#9299A6] mb-1">Campaign Name</label>
                  <input
                    required
                    value={promoName}
                    onChange={(e) => setPromoName(e.target.value)}
                    placeholder="Proposed Promotional Campaign"
                    className="w-full px-3 py-2 bg-[#080A10] border border-white/15 rounded text-xs text-white"
                  />
                </div>
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={promoRate}
                    onChange={(e) => setPromoRate(e.target.value)}
                    className="w-20 px-3 py-2 bg-[#080A10] border border-white/15 rounded text-xs font-mono text-white"
                  />
                  <button
                    type="submit"
                    className="flex-1 py-2 bg-[#F12E3B] text-white text-xs font-semibold rounded cursor-pointer"
                  >
                    Draft
                  </button>
                </div>
              </form>

              <div className="space-y-3">
                {data.promotions.map((pr) => (
                  <div
                    key={pr.id}
                    className="p-4 rounded-xl bg-[#141720] border border-white/10 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-white">
                        {pr.name} ({pr.code})
                      </div>
                      <div className="text-[#9299A6] mt-0.5">
                        Rate: {pr.ratePercent}% · Min KSh {pr.minDepositKes} · Cap KSh {pr.maxBonusKes.toLocaleString()}
                      </div>
                    </div>
                    <span className="font-mono text-amber-400">{pr.status}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* J. SECURITY & IMMUTABLE AUDIT LOGS */}
          {tab === 'security' && (
            <div className="rounded-xl bg-[#141720] border border-white/10 overflow-x-auto">
              <div className="px-4 py-3 border-b border-white/10 text-xs font-semibold text-white">
                Immutable Security Audit Trail ({data.auditLogs.length} events)
              </div>
              <table className="w-full text-xs text-left">
                <thead className="bg-[#080A10] text-[#9299A6]">
                  <tr>
                    <th className="px-4 py-2">Actor</th>
                    <th className="px-4 py-2">Role</th>
                    <th className="px-4 py-2">Action</th>
                    <th className="px-4 py-2">Target</th>
                    <th className="px-4 py-2">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 font-mono">
                  {data.auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-4 py-2 font-sans text-white">{log.actorEmail}</td>
                      <td className="px-4 py-2 text-[#9299A6]">{log.actorRole}</td>
                      <td className="px-4 py-2 text-[#F12E3B]">{log.action}</td>
                      <td className="px-4 py-2 text-[#C5CAD3]">
                        {log.targetType}#{log.targetId || '—'}
                      </td>
                      <td className="px-4 py-2 text-[#9299A6]">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* K. REPORTS EXPORT */}
          {tab === 'reports' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[
                {
                  title: 'User Directory Report (CSV)',
                  desc: 'All registered pilots, roles, KYC verification, and segregated balances.',
                  action: () =>
                    downloadCsv(
                      'aviator-x-users.csv',
                      ['ID', 'Email', 'Name', 'Role', 'Status', 'KYC', 'DemoBalance', 'RealKES'],
                      data.users.map((u) => [
                        u.id,
                        u.email,
                        u.displayName,
                        u.role,
                        u.status,
                        u.kycStatus,
                        u.demoBalance,
                        u.sandboxCashBalance,
                      ]),
                    ),
                },
                {
                  title: 'M-PESA Reconciliation Report (CSV)',
                  desc: 'All Daraja STK Push CheckoutRequestIDs, receipts, and settlement statuses.',
                  action: () =>
                    downloadCsv(
                      'aviator-x-mpesa-reconciliation.csv',
                      ['ID', 'CheckoutRequestID', 'Env', 'Phone', 'AmountKES', 'Receipt', 'Status'],
                      data.payments.map((p) => [
                        p.id,
                        p.checkoutRequestId,
                        p.environment,
                        p.phone,
                        p.amountKes,
                        p.mpesaReceipt,
                        p.status,
                      ]),
                    ),
                },
                {
                  title: 'Game Performance Report (CSV)',
                  desc: 'Catalog activity, theoretical RTP, and round counts across all 13 titles.',
                  action: () =>
                    downloadCsv(
                      'aviator-x-games.csv',
                      ['Slug', 'Name', 'Category', 'Status', 'RTP', 'RoundsPlayed'],
                      data.games.map((g) => [
                        g.slug,
                        g.name,
                        g.category,
                        g.status,
                        g.rtpPercent,
                        g.totalRoundsPlayed,
                      ]),
                    ),
                },
                {
                  title: 'Influencer & Referral Revenue Report (CSV)',
                  desc: 'Influencer referral counts, deposited clients, total client deposits, and 35% revenue totals.',
                  action: () =>
                    downloadCsv(
                      'aviator-x-influencer-revenue.csv',
                      [
                        'InfluencerName',
                        'InfluencerEmail',
                        'ReferralCode',
                        'TotalJoined',
                        'DepositedClients',
                        'TotalClientDepositsKES',
                        'InfluencerRevenue35PctKES',
                      ],
                      (data.influencerStats || []).map((inf) => [
                        inf.referrerName,
                        inf.referrerEmail,
                        inf.referralCode,
                        inf.totalJoined,
                        inf.depositedClientsCount,
                        inf.totalClientDepositsKes,
                        inf.influencerRevenueKes,
                      ]),
                    ),
                },
                {
                  title: 'Immutable Audit Trail (CSV)',
                  desc: 'Role-verified security & administration event log.',
                  action: () =>
                    downloadCsv(
                      'aviator-x-audit-logs.csv',
                      ['ID', 'Actor', 'Role', 'Action', 'Target', 'Timestamp'],
                      data.auditLogs.map((l) => [
                        l.id,
                        l.actorEmail,
                        l.actorRole,
                        l.action,
                        `${l.targetType}:${l.targetId || ''}`,
                        l.createdAt,
                      ]),
                    ),
                },
              ].map((rep) => (
                <div
                  key={rep.title}
                  className="p-5 rounded-xl bg-[#141720] border border-white/10 flex flex-col justify-between gap-4"
                >
                  <div>
                    <div className="font-display font-bold text-base text-white">{rep.title}</div>
                    <p className="text-xs text-[#9299A6] mt-1">{rep.desc}</p>
                  </div>
                  <button
                    type="button"
                    onClick={rep.action}
                    className="px-4 py-2 bg-white/5 hover:bg-white/10 text-white text-xs font-semibold rounded-md flex items-center gap-2 self-start cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download CSV</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </main>
      </div>

      {/* Edit Registered Account Modal */}
      {editingUser && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !savingUserEdit && setEditingUser(null)}
        >
          <div
            className="w-full max-w-xl rounded-2xl bg-[#141720] border border-white/15 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-display font-bold text-lg text-white truncate">
                  Edit Registered Account
                </h2>
                <div className="text-xs text-[#9299A6] truncate">
                  {editingUser.email} · Code:{' '}
                  <span className="font-mono text-white">{editingUser.referralCode}</span>
                </div>
              </div>
              <button
                type="button"
                disabled={savingUserEdit}
                onClick={() => setEditingUser(null)}
                className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-[#9299A6] hover:text-white cursor-pointer"
                aria-label="Close edit account modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={saveUserEdit} className="p-5 space-y-4 text-xs">
              {editUserError && (
                <div className="p-3 rounded-lg bg-red-500/15 border border-red-500/35 text-red-200">
                  {editUserError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <label className="space-y-1.5 block">
                  <span className="text-[#9299A6] font-medium">Display Name</span>
                  <input
                    type="text"
                    required
                    maxLength={80}
                    value={editDisplayName}
                    onChange={(e) => setEditDisplayName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#080A10] border border-white/10 text-white focus:outline-none focus:border-[#F12E3B]"
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-[#9299A6] font-medium">Phone Number</span>
                  <input
                    type="text"
                    maxLength={24}
                    placeholder="e.g. 0712345678"
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#080A10] border border-white/10 text-white font-mono focus:outline-none focus:border-[#F12E3B]"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <label className="space-y-1.5 block">
                  <span className="text-[#9299A6] font-medium">Account Status</span>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#080A10] border border-white/10 text-white focus:outline-none focus:border-[#F12E3B]"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="SUSPENDED">SUSPENDED</option>
                    <option value="SELF_EXCLUDED">SELF_EXCLUDED</option>
                  </select>
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-[#9299A6] font-medium">KYC Status</span>
                  <select
                    value={editKycStatus}
                    onChange={(e) => setEditKycStatus(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#080A10] border border-white/10 text-white focus:outline-none focus:border-[#F12E3B]"
                  >
                    <option value="VERIFIED">VERIFIED</option>
                    <option value="PENDING">PENDING</option>
                    <option value="UNVERIFIED">UNVERIFIED</option>
                  </select>
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-[#9299A6] font-medium">Role</span>
                  <select
                    value={editRole}
                    onChange={(e) => setEditRole(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#080A10] border border-white/10 text-white focus:outline-none focus:border-[#F12E3B]"
                  >
                    <option value="USER">USER</option>
                    <option value="SUPER_ADMIN">SUPER_ADMIN</option>
                    <option value="FINANCE_ADMIN">FINANCE_ADMIN</option>
                    <option value="GAME_ADMIN">GAME_ADMIN</option>
                    <option value="SUPPORT_ADMIN">SUPPORT_ADMIN</option>
                    <option value="MARKETING_ADMIN">MARKETING_ADMIN</option>
                    <option value="ANALYTICS_ADMIN">ANALYTICS_ADMIN</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1.5">
                  <label className="block space-y-1.5">
                    <span className="text-[#9299A6] font-medium">Demo Balance (KES)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="100000000"
                      value={editDemoBalance}
                      onChange={(e) => setEditDemoBalance(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-[#080A10] border border-white/10 text-white font-mono tabular-nums focus:outline-none focus:border-[#F12E3B]"
                    />
                  </label>
                  <div className="flex items-center gap-1.5">
                    {[10000, 50000].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setEditDemoBalance(String(amt.toFixed(2)))}
                        className="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-[10px] font-mono text-[#C5CAD3] cursor-pointer"
                      >
                        Set {amt.toLocaleString()}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block space-y-1.5">
                    <span className="text-[#28A909] font-medium">Real Balance (KES)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="100000000"
                      value={editRealBalance}
                      onChange={(e) => setEditRealBalance(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-[#080A10] border border-[#28A909]/35 text-white font-mono tabular-nums focus:outline-none focus:border-[#28A909]"
                    />
                  </label>
                  <div className="flex items-center gap-1.5">
                    {[100, 500, 1000].map((add) => (
                      <button
                        key={add}
                        type="button"
                        onClick={() =>
                          setEditRealBalance((prev) =>
                            String(Math.max(0, (Number(prev) || 0) + add).toFixed(2)),
                          )
                        }
                        className="px-2 py-0.5 rounded bg-[#28A909]/15 hover:bg-[#28A909]/25 text-[10px] font-mono text-[#28A909] cursor-pointer"
                      >
                        +{add}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setEditRealBalance('0.00')}
                      className="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-[10px] font-mono text-[#9299A6] cursor-pointer"
                    >
                      Zero
                    </button>
                  </div>
                </div>
              </div>

              <label className="space-y-1.5 block">
                <span className="text-[#9299A6] font-medium">
                  Referred By Code <span className="text-[#6B7280]">(optional — leave blank for Direct)</span>
                </span>
                <input
                  type="text"
                  maxLength={24}
                  placeholder="e.g. AVX-2B0569"
                  value={editReferredByCode}
                  onChange={(e) => setEditReferredByCode(e.target.value.toUpperCase())}
                  className="w-full px-3 py-2 rounded-lg bg-[#080A10] border border-white/10 text-white font-mono uppercase focus:outline-none focus:border-[#F12E3B]"
                />
              </label>

              <div className="pt-2 border-t border-white/10 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={savingUserEdit}
                  onClick={() => setEditingUser(null)}
                  className="px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-[#C5CAD3] font-medium cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingUserEdit}
                  className="px-4 py-2 rounded-lg bg-[#F12E3B] hover:bg-[#d82330] text-white font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {savingUserEdit && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{savingUserEdit ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
