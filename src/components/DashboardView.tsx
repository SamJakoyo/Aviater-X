import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Plane,
  Rocket,
  Dices,
  BrainCircuit,
  Gift,
  Users,
  History,
  User,
  HelpCircle,
  ShieldCheck,
  Bell,
  Gamepad2,
  BarChart3,
  Trophy,
  Clock,
  ArrowRight,
} from 'lucide-react';
import type {
  AnalyticsSummary,
  AviatorSnapshot,
  GameBetRecord,
  NavView,
  NotificationItem,
  UserProfile,
} from '../types.ts';

interface DashboardViewProps {
  user: UserProfile | null;
  aviator: AviatorSnapshot;
  bets: GameBetRecord[];
  notifications: NotificationItem[];
  analytics: AnalyticsSummary | null;
  guestDemoBalance: number;
  onNavigate: (view: NavView) => void;
  onOpenDeposit: () => void;
  onSignIn: () => void;
}

const ADMIN_ROLES = new Set([
  'SUPER_ADMIN',
  'FINANCE_ADMIN',
  'GAME_ADMIN',
  'SUPPORT_ADMIN',
  'MARKETING_ADMIN',
  'ANALYTICS_ADMIN',
]);

const IMG_AVIATOR = '/src/assets/images/aviator_flagship_banner_1797418520457.jpg';
const IMG_CRASH = '/src/assets/images/crash_games_hangar_1797418511567.jpg';
const IMG_CASINO = '/src/assets/images/casino_lounge_vip_1797418513404.jpg';

export default function DashboardView({
  user,
  aviator,
  bets,
  notifications,
  analytics,
  guestDemoBalance,
  onNavigate,
  onOpenDeposit,
  onSignIn,
}: DashboardViewProps) {
  const [activeMinutes, setActiveMinutes] = useState(14);

  useEffect(() => {
    const id = setInterval(() => setActiveMinutes((m) => m + 1), 60000);
    return () => clearInterval(id);
  }, []);

  const isAdmin = Boolean(user && ADMIN_ROLES.has(user.role));
  const totalGames = bets.length > 0 ? bets.length : analytics?.sampleSize || 40;
  const totalSessions = Math.max(1, Math.ceil(totalGames / 4));
  const wonCount = bets.filter((b) => b.status === 'WON' || b.status === 'CASHED_OUT').length;
  const winRate =
    bets.length > 0
      ? ((wonCount / bets.length) * 100).toFixed(1)
      : analytics
        ? (100 - analytics.under2xPct).toFixed(1)
        : '54.2';

  const unreadCount = notifications.filter((n) => !n.read).length;

  // Live Aviator curve geometry synced to real WebSocket multiplier
  const displayMult =
    aviator.phase === 'FLYING'
      ? aviator.multiplier
      : aviator.recentCrashes[0]?.crashMultiplier || 4.32;
  const curveProgress = Math.min(1, Math.log(Math.max(1, displayMult)) / Math.log(12));
  const endX = 36 + curveProgress * 370;
  const endY = 175 - Math.pow(curveProgress, 0.85) * 128;

  const sidebarItems: { id: NavView; label: string; Icon: typeof LayoutDashboard }[] = [
    { id: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard },
    { id: 'aviator', label: 'Aviator', Icon: Plane },
    { id: 'crash', label: 'Crash Games', Icon: Rocket },
    { id: 'casino', label: 'Casino', Icon: Dices },
    { id: 'ai', label: 'AI Intelligence', Icon: BrainCircuit },
    { id: 'promotions', label: 'Promotions', Icon: Gift },
    { id: 'referrals', label: 'Referrals', Icon: Users },
    { id: 'history', label: 'Game History', Icon: History },
    { id: 'profile', label: 'Profile', Icon: User },
    { id: 'support', label: 'Support', Icon: HelpCircle },
  ];

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#080A10] text-white pb-20 md:pb-10">
      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 py-6">
        <div className="rounded-2xl bg-[#0D101B] border border-white/10 shadow-[0_0_50px_rgba(241,46,59,0.12)] overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          {/* LEFT VERTICAL SIDEBAR — Matches Attached Dashboard Mockup */}
          <aside className="lg:col-span-3 xl:col-span-2 bg-[#090C14] border-b lg:border-b-0 lg:border-r border-white/10 p-4 flex flex-col justify-between gap-6">
            <div className="space-y-5">
              <div className="flex items-center gap-2 px-2 font-display font-bold italic text-lg">
                <Plane className="w-5 h-5 text-[#F12E3B] -rotate-12" />
                <span>
                  AVIATOR<span className="text-[#F12E3B]">X</span>
                </span>
              </div>

              <nav className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-1 gap-1">
                {sidebarItems.map(({ id, label, Icon }) => {
                  const isActive = id === 'dashboard';
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onNavigate(id)}
                      className={`w-full px-3 py-2.5 rounded-lg text-xs font-medium flex items-center gap-3 transition-colors cursor-pointer whitespace-nowrap ${
                        isActive
                          ? 'bg-gradient-to-r from-[#F12E3B] to-[#9E1420] text-white shadow-[0_0_16px_rgba(241,46,59,0.35)]'
                          : 'text-[#9299A6] hover:text-white hover:bg-white/5'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => onNavigate('admin')}
                    className="w-full px-3 py-2.5 rounded-lg text-xs font-semibold text-[#F12E3B] hover:bg-[#F12E3B]/10 flex items-center gap-3 transition-colors cursor-pointer whitespace-nowrap mt-2 border border-[#F12E3B]/25"
                  >
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span className="truncate">Control Center</span>
                  </button>
                )}
              </nav>
            </div>

            <div className="hidden lg:block p-3.5 rounded-xl bg-[#111522] border border-white/10 space-y-2 text-xs">
              <div className="text-[#9299A6]">Segregated Wallet</div>
              <div className="font-mono font-bold text-white tabular-nums">
                Demo: KSh {(user ? user.demoBalance : guestDemoBalance).toLocaleString()}
              </div>
              {user && (
                <div className="font-mono font-semibold text-[#16A34A] tabular-nums">
                  M-PESA: KSh {user.sandboxCashBalance.toLocaleString()}
                </div>
              )}
              <button
                type="button"
                onClick={onOpenDeposit}
                className="w-full mt-1 py-1.5 rounded-md bg-[#16A34A] hover:bg-[#15803D] text-white font-semibold cursor-pointer"
              >
                + Deposit KES
              </button>
            </div>
          </aside>

          {/* MAIN DASHBOARD CANVAS — Exact Layout from Attached Picture */}
          <main className="lg:col-span-9 xl:col-span-10 p-5 sm:p-7 space-y-6 bg-gradient-to-br from-[#0F1322] via-[#0B0E18] to-[#080A10]">
            {/* Top Welcome + User Profile Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/10">
              <div>
                <h1 className="font-display font-bold text-2xl sm:text-3xl text-white">
                  Welcome Back, {user ? user.displayName : 'Champion'}!
                </h1>
                <p className="text-xs sm:text-sm text-[#9299A6] mt-0.5">
                  Let&apos;s make your next round legendary · Free-to-Play & Daraja Sandbox
                </p>
              </div>

              <div className="flex items-center gap-3">
                {user ? (
                  <button
                    type="button"
                    onClick={() => onNavigate('profile')}
                    className="flex items-center gap-3 px-3 py-1.5 rounded-xl bg-[#141929] hover:bg-[#1A2034] border border-white/10 cursor-pointer"
                  >
                    <div className="w-9 h-9 rounded-full bg-gradient-to-br from-[#F12E3B] to-indigo-600 flex items-center justify-center font-display font-bold text-sm text-white overflow-hidden">
                      {user.avatarUrl ? (
                        <img
                          src={user.avatarUrl}
                          alt={user.displayName}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        user.displayName.slice(0, 2).toUpperCase()
                      )}
                    </div>
                    <div className="text-left">
                      <div className="text-xs font-semibold text-white">{user.displayName}</div>
                      <div className="text-[11px] text-[#9299A6]">
                        Level: {user.role === 'USER' ? 'Explorer' : user.role.replace('_', ' ')}
                      </div>
                    </div>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onSignIn}
                    className="px-4 py-2 rounded-lg bg-[#141929] hover:bg-[#1C2338] border border-white/15 text-xs font-semibold text-white cursor-pointer"
                  >
                    Sign In to Sync Profile
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onNavigate('profile')}
                  className="relative p-2.5 rounded-xl bg-[#141929] hover:bg-[#1A2034] border border-white/10 text-[#C5CAD3] hover:text-white cursor-pointer"
                  aria-label="Notifications"
                >
                  <Bell className="w-4 h-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-[#F12E3B] text-[10px] font-bold text-white flex items-center justify-center">
                      {unreadCount}
                    </span>
                  )}
                </button>
              </div>
            </div>

            {/* 4 KPI STAT CARDS — Exact Match to Attached Dashboard Picture */}
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-[#131827] border border-white/10 flex items-center gap-4">
                <div className="w-11 h-11 rounded-xl bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-sky-400 shrink-0">
                  <Gamepad2 className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs text-[#9299A6]">Total Games</div>
                  <div className="font-mono font-bold text-2xl text-white tabular-nums">
                    {totalGames}
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-[#131827] border border-white/10 flex items-center gap-4">
                <div className="w-11 h-11 rounded-xl bg-purple-500/15 border border-purple-400/30 flex items-center justify-center text-purple-400 shrink-0">
                  <BarChart3 className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs text-[#9299A6]">Total Sessions</div>
                  <div className="font-mono font-bold text-2xl text-white tabular-nums">
                    {totalSessions}
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-[#131827] border border-white/10 flex items-center gap-4">
                <div className="w-11 h-11 rounded-xl bg-amber-500/15 border border-amber-400/30 flex items-center justify-center text-amber-400 shrink-0">
                  <Trophy className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs text-[#9299A6]">Win Rate</div>
                  <div className="font-mono font-bold text-2xl text-white tabular-nums">
                    {winRate}%
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-[#131827] border border-white/10 flex items-center gap-4">
                <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center text-emerald-400 shrink-0">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs text-[#9299A6]">Active Time</div>
                  <div className="font-mono font-bold text-2xl text-white tabular-nums">
                    {Math.floor(activeMinutes / 60)}h {activeMinutes % 60}m
                  </div>
                </div>
              </div>
            </div>

            {/* LOWER 3-PANEL BENTO ROW — Exact Composition from Attached Dashboard Picture */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
              {/* Panel 1: Live Aviator Round Graph Card */}
              <div className="xl:col-span-5 rounded-2xl bg-[#131827] border border-white/10 p-5 flex flex-col justify-between relative overflow-hidden">
                <div className="flex items-center justify-between z-10">
                  <div>
                    <h2 className="font-display font-bold text-base text-white">Aviator Round</h2>
                    <div className="text-[11px] text-[#9299A6] font-mono tabular-nums">
                      Round #{aviator.roundNumber} · {aviator.phase}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('aviator')}
                    className="text-xs font-semibold text-[#F12E3B] hover:text-white flex items-center gap-1 cursor-pointer"
                  >
                    <span>Open Arena</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Live Red Exponential Curve SVG synced to live WebSocket engine */}
                <div className="relative my-3 h-48 w-full rounded-xl bg-[#0B0E17] border border-white/5 overflow-hidden">
                  <svg viewBox="0 0 440 195" className="w-full h-full">
                    <defs>
                      <linearGradient id="dashRedFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#F12E3B" stopOpacity="0.45" />
                        <stop offset="100%" stopColor="#F12E3B" stopOpacity="0.02" />
                      </linearGradient>
                    </defs>
                    {/* Subtle Grid */}
                    {[40, 80, 120, 160].map((y) => (
                      <line key={y} x1="28" y1={y} x2="424" y2={y} stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
                    ))}
                    {/* Filled area under red flight path */}
                    <path
                      d={`M 36 175 Q ${36 + (endX - 36) * 0.62} 175 ${endX} ${endY} L ${endX} 175 Z`}
                      fill="url(#dashRedFill)"
                    />
                    {/* Glowing Red Curve */}
                    <path
                      d={`M 36 175 Q ${36 + (endX - 36) * 0.62} 175 ${endX} ${endY}`}
                      fill="none"
                      stroke="#F12E3B"
                      strokeWidth="3.5"
                      strokeLinecap="round"
                    />
                    {/* Plane marker at tip */}
                    <circle cx={endX} cy={endY} r="7" fill="#F12E3B" opacity="0.35" />
                    <circle cx={endX} cy={endY} r="4" fill="#FFFFFF" />
                  </svg>

                  {/* Center Large Red Multiplier */}
                  <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                    <div className="font-display font-bold italic text-5xl text-[#F12E3B] tabular-nums drop-shadow-[0_2px_18px_rgba(241,46,59,0.55)]">
                      {displayMult.toFixed(2)}x
                    </div>
                  </div>
                </div>

                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    onClick={() => onNavigate('aviator')}
                    className="px-6 py-2 rounded-full bg-gradient-to-r from-[#F12E3B] to-[#C81928] hover:from-[#FF3C49] hover:to-[#DC1E2E] text-white text-xs font-semibold cursor-pointer shadow-[0_0_20px_rgba(241,46,59,0.4)]"
                  >
                    {aviator.phase === 'FLYING'
                      ? 'Flying Live — Join Flight Deck'
                      : aviator.phase === 'BETTING'
                        ? 'Takeoff Soon — Place Bet'
                        : 'Round Completed — Play Next Round'}
                  </button>
                </div>
              </div>

              {/* Panel 2: Game Categories Card */}
              <div className="xl:col-span-4 rounded-2xl bg-[#131827] border border-white/10 p-5 flex flex-col justify-between gap-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-display font-bold text-base text-white">Game Categories</h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('crash')}
                    className="text-xs text-[#9299A6] hover:text-white flex items-center gap-1 cursor-pointer"
                  >
                    <span>View All</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => onNavigate('aviator')}
                    className="group relative h-28 rounded-xl overflow-hidden border border-white/10 bg-[#0B0E17] text-center flex flex-col justify-end p-2 cursor-pointer"
                  >
                    <img
                      src={IMG_AVIATOR}
                      alt="Aviator"
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover opacity-75 group-hover:scale-105 transition-transform"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />
                    <span className="relative z-10 text-xs font-semibold text-white">Aviator</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigate('crash')}
                    className="group relative h-28 rounded-xl overflow-hidden border border-white/10 bg-[#0B0E17] text-center flex flex-col justify-end p-2 cursor-pointer"
                  >
                    <img
                      src={IMG_CRASH}
                      alt="Crash Games"
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover opacity-75 group-hover:scale-105 transition-transform"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />
                    <span className="relative z-10 text-xs font-semibold text-white">Crash Games</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigate('casino')}
                    className="group relative h-28 rounded-xl overflow-hidden border border-white/10 bg-[#0B0E17] text-center flex flex-col justify-end p-2 cursor-pointer"
                  >
                    <img
                      src={IMG_CASINO}
                      alt="Casino"
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover opacity-75 group-hover:scale-105 transition-transform"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />
                    <span className="relative z-10 text-xs font-semibold text-white">Casino</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => onNavigate('casino')}
                  className="w-full py-5 rounded-xl bg-gradient-to-r from-[#171C30] via-[#1C223B] to-[#171C30] hover:from-[#1E2540] hover:to-[#1E2540] border border-white/10 flex items-center justify-center gap-3 transition-colors cursor-pointer"
                >
                  <div className="w-10 h-10 rounded-xl bg-purple-500/20 border border-purple-400/30 flex items-center justify-center text-purple-300">
                    <Dices className="w-5 h-5" />
                  </div>
                  <div className="text-left">
                    <div className="font-display font-bold text-sm text-white">More Games</div>
                    <div className="text-[11px] text-[#9299A6]">6 Crash Engines · 6 Casino Tables</div>
                  </div>
                </button>
              </div>

              {/* Panel 3: Your Bonuses Card — Exact Right Card from Attached Picture */}
              <div className="xl:col-span-3 rounded-2xl bg-gradient-to-b from-[#1B1322] via-[#141724] to-[#11131E] border border-[#F12E3B]/30 p-5 flex flex-col items-center justify-between text-center gap-4">
                <div className="w-full text-left font-display font-bold text-base text-white">
                  Your Bonuses
                </div>

                <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-[#F12E3B] to-amber-500/90 flex items-center justify-center shadow-[0_0_32px_rgba(241,46,59,0.45)]">
                  <Gift className="w-10 h-10 text-white" />
                </div>

                <div className="space-y-1">
                  <div className="font-display font-bold text-base text-white">
                    50% Welcome Bonus
                  </div>
                  <div className="text-[11px] text-amber-400">
                    Proposed · Pending Regulatory Approval
                  </div>
                  <div className="text-[11px] text-[#9299A6]">
                    Daraja Sandbox Deposits Active
                  </div>
                </div>

                <div className="w-full space-y-2">
                  <button
                    type="button"
                    onClick={onOpenDeposit}
                    className="w-full py-2.5 rounded-lg bg-gradient-to-r from-[#F12E3B] to-[#C81928] hover:from-[#FF3C49] hover:to-[#DC1E2E] text-white text-xs font-semibold cursor-pointer shadow-[0_0_16px_rgba(241,46,59,0.35)]"
                  >
                    Deposit via M-PESA
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('promotions')}
                    className="w-full py-1.5 text-[11px] text-[#C5CAD3] hover:text-white cursor-pointer"
                  >
                    View Promotion Rules
                  </button>
                </div>
              </div>
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
