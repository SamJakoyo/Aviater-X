import { useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  ChevronDown,
  Gamepad2,
  Gift,
  LayoutDashboard,
  Play,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Box,
} from 'lucide-react';
import Aviator3DScene from './Aviator3DScene.tsx';
import DashboardView from './DashboardView.tsx';
import type {
  AnalyticsSummary,
  AviatorSnapshot,
  ComplianceConfig,
  GameBetRecord,
  GameCatalogItem,
  NavView,
  NotificationItem,
  UserProfile,
} from '../types.ts';

interface LandingPageProps {
  games: GameCatalogItem[];
  analytics: AnalyticsSummary | null;
  compliance: ComplianceConfig | null;
  faqs: { q: string; a: string }[];
  aviator: AviatorSnapshot;
  user: UserProfile | null;
  bets: GameBetRecord[];
  notifications: NotificationItem[];
  guestDemoBalance: number;
  onNavigate: (view: NavView, gameSlug?: string) => void;
  onOpenDeposit: () => void;
  onSignIn: () => void;
}

const REFERENCE_ARTWORK = '/assets/aistudio/WhatsApp_Image_2026-12-16_at_2.10.23_PM_e6543c83.jpeg';
const HERO_IMG_AVIATOR = '/src/assets/images/aviator_flagship_banner_1797418520457.jpg';
const IMG_CRASH_HANGAR = '/src/assets/images/crash_games_hangar_1797418511567.jpg';
const IMG_CASINO_VIP = '/src/assets/images/casino_lounge_vip_1797418513404.jpg';
const IMG_AI_RADAR = '/src/assets/images/ai_flight_radar_1797418513940.jpg';

export default function LandingPage({
  games,
  analytics,
  compliance,
  faqs,
  aviator,
  user,
  bets,
  notifications,
  guestDemoBalance,
  onNavigate,
  onOpenDeposit,
  onSignIn,
}: LandingPageProps) {
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [heroMode, setHeroMode] = useState<'artwork' | '3d'>('artwork');

  const crashGames = games.filter((g) => g.category === 'CRASH');
  const casinoGames = games.filter((g) => g.category === 'CASINO');

  return (
    <div className="min-h-screen bg-[#070912] text-white overflow-x-hidden">
      {/* 1. HERO SECTION — MATCHING THE EXACT REFERENCE COMPOSITION */}
      <section className="relative w-full overflow-hidden border-b border-white/10 bg-[#070912]">
        {/* Atmospheric midnight indigo & crimson glow base */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'radial-gradient(circle at 68% 36%, rgba(241, 46, 59, 0.28) 0%, rgba(36, 44, 92, 0.35) 38%, rgba(7, 9, 18, 0.98) 76%)',
          }}
        />

        {/* Hero Visual Layer: Exact Reference Aircraft & Neon Ring (default) or Interactive 3D Three.js Scene */}
        {heroMode === 'artwork' ? (
          <div className="absolute inset-0 pointer-events-none overflow-hidden">
            {/* Right-anchored high-res crop focused exclusively on the red propeller aircraft, crimson neon ring, and midnight clouds */}
            <div
              className="absolute top-0 right-0 w-full lg:w-[70%] h-[82%] overflow-hidden"
              style={{
                WebkitMaskImage:
                  'linear-gradient(to right, transparent 0%, rgba(0,0,0,0.45) 14%, black 34%, black 96%, transparent 100%), linear-gradient(to bottom, transparent 0%, black 8%, black 78%, transparent 100%)',
                WebkitMaskComposite: 'source-in',
                maskImage:
                  'linear-gradient(to right, transparent 0%, rgba(0,0,0,0.45) 14%, black 34%, black 96%, transparent 100%)',
              }}
            >
              <img
                src={REFERENCE_ARTWORK}
                alt="AVIATOR X red aircraft soaring through glowing crimson neon ring and dark storm clouds"
                referrerPolicy="no-referrer"
                className="w-[178%] max-w-none h-auto select-none opacity-95"
                style={{
                  transform: 'translate(-39%, -10.5%)',
                }}
              />
            </div>
            {/* Bottom cloud-to-obsidian merge gradient */}
            <div className="absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-[#070912] via-[#070912]/80 to-transparent" />
            {/* Left legibility scrim */}
            <div className="absolute inset-y-0 left-0 w-full lg:w-[58%] bg-gradient-to-r from-[#070912] via-[#070912]/85 to-transparent" />
          </div>
        ) : (
          <div className="absolute inset-0">
            <Aviator3DScene mode="hero" />
            <div className="absolute inset-0 bg-gradient-to-r from-[#070912]/95 via-[#070912]/65 to-transparent pointer-events-none" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#070912] via-transparent to-[#070912]/40 pointer-events-none" />
          </div>
        )}

        {/* Scene Switcher (top-right utility) */}
        <div className="relative z-20 max-w-[1440px] mx-auto px-4 sm:px-6 pt-4 flex justify-end">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-[#0D111C]/90 border border-white/10 text-[11px]">
            <button
              type="button"
              onClick={() => setHeroMode('artwork')}
              className={`px-2.5 py-1 rounded-md font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                heroMode === 'artwork'
                  ? 'bg-[#F12E3B] text-white'
                  : 'text-[#9299A6] hover:text-white'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              <span>Hero Artwork</span>
            </button>
            <button
              type="button"
              onClick={() => setHeroMode('3d')}
              className={`px-2.5 py-1 rounded-md font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                heroMode === '3d'
                  ? 'bg-[#F12E3B] text-white'
                  : 'text-[#9299A6] hover:text-white'
              }`}
            >
              <Box className="w-3 h-3" />
              <span>Interactive 3D</span>
            </button>
          </div>
        </div>

        {/* Hero Copy + Overlapping 5-Card Category & Bonus Strip */}
        <div className="relative z-10 max-w-[1440px] mx-auto px-4 sm:px-6 pt-8 sm:pt-12 pb-10 sm:pb-12 flex flex-col justify-between min-h-[600px] lg:min-h-[640px]">
          {/* Left Hero Typography Block */}
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            className="max-w-xl space-y-4 my-auto pb-8"
          >
            <div className="space-y-1">
              <h1
                className="font-display font-black italic tracking-tight leading-[0.95] select-none"
                style={{ fontSize: 'clamp(3rem, 6.2vw, 5rem)' }}
              >
                <span className="bg-gradient-to-b from-white via-[#E4E9F2] to-[#98A4BC] bg-clip-text text-transparent drop-shadow-[0_4px_20px_rgba(255,255,255,0.12)]">
                  AVIATOR
                </span>
                <span className="text-[#F12E3B] ml-1.5 drop-shadow-[0_0_24px_rgba(241,46,59,0.65)]">
                  X
                </span>
              </h1>
              <p
                className="font-display font-bold italic tracking-[0.06em] uppercase bg-gradient-to-b from-[#FFFFFF] to-[#A4B0C7] bg-clip-text text-transparent"
                style={{ fontSize: 'clamp(1.35rem, 2.6vw, 2.15rem)' }}
              >
                BEYOND THE LIMITS.
              </p>
            </div>

            <p className="text-sm sm:text-base text-[#C5CAD3] max-w-md leading-relaxed">
              Experience next-generation aviation gaming with AI-powered analytics and immersive games.
            </p>

            <div className="flex flex-wrap items-center gap-3.5 pt-2">
              <button
                type="button"
                onClick={() => onNavigate('aviator')}
                className="px-6 py-3 rounded-lg bg-gradient-to-r from-[#E51E2E] via-[#F12E3B] to-[#C81625] hover:brightness-110 text-white text-xs sm:text-sm font-bold tracking-wider uppercase shadow-[0_0_28px_rgba(241,46,59,0.5)] border border-[#FF6B75]/40 transition-all flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>EXPLORE AVIATOR</span>
                <Play className="w-3.5 h-3.5 fill-current" />
              </button>

              <button
                type="button"
                onClick={() => onNavigate('crash')}
                className="px-6 py-3 rounded-lg bg-[#111524]/85 hover:bg-[#1A2036] border border-white/25 text-white text-xs sm:text-sm font-bold tracking-wider uppercase transition-colors flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Gamepad2 className="w-4 h-4 text-[#C5CAD3]" />
                <span>DISCOVER GAMES</span>
              </button>
            </div>
          </motion.div>

          {/* BOTTOM HERO 5-CARD ROW — EXACT MATCH TO MOCKUP */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-4 items-end pt-4">
            {/* Card 1: Aviator */}
            <button
              type="button"
              onClick={() => onNavigate('aviator')}
              className="lg:col-span-2 group relative h-[156px] rounded-xl overflow-hidden bg-[#140B12] border border-[#F12E3B]/55 shadow-[0_8px_28px_rgba(241,46,59,0.22)] text-center transition-transform hover:-translate-y-1 cursor-pointer"
            >
              <img
                src={HERO_IMG_AVIATOR}
                alt="Aviator Fly Higher"
                referrerPolicy="no-referrer"
                className="absolute inset-0 w-full h-full object-cover opacity-85 group-hover:scale-105 transition-transform duration-500"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#090A12] via-[#090A12]/35 to-transparent" />
              <div className="relative z-10 h-full p-3.5 flex flex-col justify-end">
                <div className="font-display font-bold text-base text-white leading-tight">
                  Aviator
                </div>
                <div className="text-[11px] text-[#C5CAD3] mt-0.5">Fly Higher</div>
              </div>
            </button>

            {/* Card 2: Crash Games */}
            <button
              type="button"
              onClick={() => onNavigate('crash')}
              className="lg:col-span-2 group relative h-[156px] rounded-xl overflow-hidden bg-[#0E1228] border border-[#6366F1]/50 shadow-[0_8px_28px_rgba(99,102,241,0.2)] text-center transition-transform hover:-translate-y-1 cursor-pointer"
            >
              <img
                src={IMG_CRASH_HANGAR}
                alt="Crash Games Crash & Win"
                referrerPolicy="no-referrer"
                className="absolute inset-0 w-full h-full object-cover opacity-85 group-hover:scale-105 transition-transform duration-500"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#090A12] via-[#090A12]/35 to-transparent" />
              <div className="relative z-10 h-full p-3.5 flex flex-col justify-end">
                <div className="font-display font-bold text-base text-white leading-tight">
                  Crash Games
                </div>
                <div className="text-[11px] text-[#C5CAD3] mt-0.5">Crash &amp; Win</div>
              </div>
            </button>

            {/* Card 3: Casino */}
            <button
              type="button"
              onClick={() => onNavigate('casino')}
              className="lg:col-span-2 group relative h-[156px] rounded-xl overflow-hidden bg-[#1D140B] border border-[#F59E0B]/50 shadow-[0_8px_28px_rgba(245,158,11,0.18)] text-center transition-transform hover:-translate-y-1 cursor-pointer"
            >
              <img
                src={IMG_CASINO_VIP}
                alt="Casino Spin & Win"
                referrerPolicy="no-referrer"
                className="absolute inset-0 w-full h-full object-cover opacity-85 group-hover:scale-105 transition-transform duration-500"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#090A12] via-[#090A12]/35 to-transparent" />
              <div className="relative z-10 h-full p-3.5 flex flex-col justify-end">
                <div className="font-display font-bold text-base text-white leading-tight">
                  Casino
                </div>
                <div className="text-[11px] text-[#C5CAD3] mt-0.5">Spin &amp; Win</div>
              </div>
            </button>

            {/* Card 4: AI Intelligence */}
            <button
              type="button"
              onClick={() => onNavigate('ai')}
              className="lg:col-span-3 group relative h-[156px] rounded-xl overflow-hidden bg-[#0A1828] border border-[#38BDF8]/50 shadow-[0_8px_28px_rgba(56,189,248,0.18)] text-center transition-transform hover:-translate-y-1 cursor-pointer"
            >
              <img
                src={IMG_AI_RADAR}
                alt="AI Intelligence Analyze. Play. Win."
                referrerPolicy="no-referrer"
                className="absolute inset-0 w-full h-full object-cover opacity-85 group-hover:scale-105 transition-transform duration-500"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#090A12] via-[#090A12]/35 to-transparent" />
              <div className="relative z-10 h-full p-3.5 flex flex-col justify-end">
                <div className="font-display font-bold text-base text-white leading-tight">
                  AI Intelligence
                </div>
                <div className="text-[11px] text-[#C5CAD3] mt-0.5">Analyze. Play. Win.</div>
              </div>
            </button>

            {/* Card 5: Elevated First Deposit Bonus 50% Card */}
            <div
              onClick={onOpenDeposit}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onOpenDeposit();
              }}
              className="lg:col-span-3 relative rounded-2xl overflow-hidden p-4 bg-gradient-to-b from-[#1B1225] via-[#130D1B] to-[#0E0A14] border border-[#F59E0B]/45 shadow-[0_0_36px_rgba(241,46,59,0.25)] text-center flex flex-col items-center justify-center min-h-[196px] hover:border-[#F59E0B]/80 transition-all hover:-translate-y-1 cursor-pointer"
            >
              <div
                className="absolute -top-10 inset-x-0 h-28 pointer-events-none"
                style={{
                  background:
                    'radial-gradient(circle at 50% 40%, rgba(245,158,11,0.32), rgba(241,46,59,0.18), transparent 72%)',
                }}
              />
              <div className="relative z-10 flex flex-col items-center">
                <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-[#F12E3B] to-[#991B1B] border border-[#FBBF24]/60 shadow-[0_0_24px_rgba(245,158,11,0.45)] flex items-center justify-center mb-2">
                  <Gift className="w-6 h-6 text-[#FDE68A]" />
                </div>
                <div className="text-[11px] font-bold tracking-[0.14em] uppercase text-[#E2E6EE]">
                  FIRST DEPOSIT BONUS
                </div>
                <div className="font-display font-black text-4xl sm:text-5xl bg-gradient-to-b from-[#FEF08A] via-[#F59E0B] to-[#D97706] bg-clip-text text-transparent leading-none my-1 tabular-nums">
                  50%
                </div>
                <div className="text-xs font-semibold text-white">Start Big. Play Bigger.</div>
                <div className="text-[10px] text-[#9299A6] mt-1">
                  Daraja Sandbox preview · Pending license
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. EMBEDDED PLAYER DASHBOARD SHOWCASE — EXACT MATCH TO BOTTOM HALF OF MOCKUP */}
      <section className="relative py-12 sm:py-16 border-b border-white/10 bg-[#080B14]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <div className="text-xs font-semibold tracking-[0.16em] uppercase text-[#F12E3B]">
                Live Command Interface
              </div>
              <h2 className="font-display font-bold text-2xl sm:text-3xl text-white mt-1">
                Player Dashboard &amp; Live Aviator Telemetry
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="px-4 py-2 rounded-lg bg-[#141720] hover:bg-[#1E2335] border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LayoutDashboard className="w-4 h-4 text-[#F12E3B]" />
              <span>Open Full Dashboard</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="rounded-2xl overflow-hidden border border-[#F12E3B]/25 shadow-[0_24px_80px_rgba(0,0,0,0.65)] bg-[#0A0D18]">
            <DashboardView
              user={user}
              aviator={aviator}
              bets={bets}
              notifications={notifications}
              analytics={analytics}
              guestDemoBalance={guestDemoBalance}
              onNavigate={(v) => onNavigate(v)}
              onOpenDeposit={onOpenDeposit}
              onSignIn={onSignIn}
            />
          </div>
        </div>
      </section>

      {/* 3. LIVE TELEMETRY STATS STRIP */}
      <section className="border-b border-white/10 bg-[#101422]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-8 grid grid-cols-2 lg:grid-cols-4 gap-6">
          <div>
            <div className="text-xs text-[#9299A6]">Analyzed Flight Rounds</div>
            <div className="font-mono font-bold text-2xl sm:text-3xl text-white tabular-nums mt-1">
              {analytics ? analytics.sampleSize.toLocaleString() : '40'}
            </div>
            <div className="text-xs text-[#9299A6] mt-1">SHA-256 provably fair</div>
          </div>
          <div>
            <div className="text-xs text-[#9299A6]">Historical Mean Multiplier</div>
            <div className="font-mono font-bold text-2xl sm:text-3xl text-white tabular-nums mt-1">
              {analytics ? `${analytics.mean.toFixed(2)}x` : '2.48x'}
            </div>
            <div className="text-xs text-[#9299A6] mt-1">
              Median {analytics ? `${analytics.median.toFixed(2)}x` : '1.92x'}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#9299A6]">Peak Recorded Flight</div>
            <div className="font-mono font-bold text-2xl sm:text-3xl text-[#F12E3B] tabular-nums mt-1">
              {analytics ? `${analytics.maxMultiplier.toFixed(2)}x` : '42.80x'}
            </div>
            <div className="text-xs text-[#9299A6] mt-1">Historical sample peak</div>
          </div>
          <div>
            <div className="text-xs text-[#9299A6]">Platform Titles Active</div>
            <div className="font-mono font-bold text-2xl sm:text-3xl text-white tabular-nums mt-1">
              {games.filter((g) => g.status === 'ACTIVE').length}
            </div>
            <div className="text-xs text-[#9299A6] mt-1">Aviator · Crash · Casino</div>
          </div>
        </div>
      </section>

      {/* 4. CRASH SERIES & CASINO LOUNGE CATALOG */}
      <section className="border-b border-white/10 bg-[#0B0E18] py-14 sm:py-18">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 space-y-12">
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display font-bold text-2xl text-white">Crash Series</h2>
                <p className="text-xs text-[#9299A6] mt-1">
                  Six custom multiplier ascent titles ready for free-to-play &amp; sandbox sessions
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('crash')}
                className="text-xs font-semibold text-[#C5CAD3] hover:text-white cursor-pointer"
              >
                View All Crash →
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {crashGames.map((game) => (
                <button
                  key={game.slug}
                  type="button"
                  onClick={() => onNavigate('crash', game.slug)}
                  className="text-left p-5 rounded-xl bg-[#121626] hover:bg-[#191F35] border border-white/10 transition-colors flex flex-col justify-between gap-4 cursor-pointer"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-[#9299A6]">
                      <span>Crash Engine</span>
                      <span className="font-mono tabular-nums">{game.rtpPercent}% RTP</span>
                    </div>
                    <h3 className="font-display font-bold text-lg text-white">{game.name}</h3>
                    <p className="text-xs text-[#9299A6] leading-relaxed">{game.tagline}</p>
                  </div>
                  <div className="flex items-center justify-between text-xs pt-2 border-t border-white/5">
                    <span className="text-[#C5CAD3] font-mono tabular-nums">
                      {game.totalRoundsPlayed.toLocaleString()} rounds
                    </span>
                    <span className="font-semibold text-[#F12E3B]">Play Now →</span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch pt-2">
            <div className="lg:col-span-5 relative rounded-xl overflow-hidden border border-white/10 min-h-[260px]">
              <img
                src={IMG_CASINO_VIP}
                alt="AVIATOR X Casino Entertainment Lounge"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#080A10]/90 via-[#080A10]/30 to-transparent" />
              <div className="absolute bottom-6 left-6 right-6 space-y-2">
                <div className="text-xs text-[#C5CAD3]">Free-to-Play Demonstration Suite</div>
                <h3 className="font-display font-bold text-2xl text-white">
                  Casino Entertainment Lounge
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('casino')}
                  className="mt-2 px-4 py-2 bg-[#F12E3B] hover:bg-[#D9202D] text-white text-xs font-semibold rounded-md cursor-pointer"
                >
                  Enter Casino Lounge
                </button>
              </div>
            </div>

            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
              {casinoGames.map((game) => (
                <button
                  key={game.slug}
                  type="button"
                  onClick={() => onNavigate('casino', game.slug)}
                  className="text-left p-4 rounded-xl bg-[#121626] hover:bg-[#191F35] border border-white/10 transition-colors flex flex-col justify-between gap-2 cursor-pointer"
                >
                  <div>
                    <div className="flex items-center justify-between text-[11px] text-[#9299A6]">
                      <span>Casino Demo</span>
                      <span className="font-mono tabular-nums">{game.rtpPercent}% RTP</span>
                    </div>
                    <h4 className="font-display font-semibold text-base text-white mt-1">
                      {game.name}
                    </h4>
                    <p className="text-xs text-[#9299A6] mt-0.5 line-clamp-2">{game.tagline}</p>
                  </div>
                  <div className="text-xs font-semibold text-[#C5CAD3]">Open Table →</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 5. COMPLIANCE & FAQ */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-6 py-16 grid grid-cols-1 lg:grid-cols-2 gap-10">
        <div className="space-y-6">
          <div className="space-y-2">
            <h2 className="font-display font-bold text-2xl sm:text-3xl text-white">
              Compliance-First Operating Architecture
            </h2>
            <p className="text-sm text-[#9299A6] leading-relaxed">
              {compliance?.regulatoryNotice ||
                'Real-money gaming, live M-PESA settlements, and deposit-linked promotions remain disabled until all Kenyan regulatory, legal, and payment-provider approvals are obtained.'}
            </p>
          </div>

          <div className="space-y-3 text-sm text-[#C5CAD3]">
            <div className="p-4 rounded-xl bg-[#121626] border border-white/10 flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-[#F12E3B] shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-white">Segregated Double-Entry Accounting</div>
                <p className="text-xs text-[#9299A6] mt-1">
                  Free Demo Credits, Sandbox KES balances, Promotional Credits, and Expired Promotional Credits are strictly isolated in separate PostgreSQL ledger records.
                </p>
              </div>
            </div>
            <div className="p-4 rounded-xl bg-[#121626] border border-white/10 flex items-start gap-3">
              <Smartphone className="w-5 h-5 text-[#C5CAD3] shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-white">Cross-Platform Sync (Web · iOS · Android)</div>
                <p className="text-xs text-[#9299A6] mt-1">
                  Unified Firebase Auth identity, mobile bottom navigation deck, and real-time WebSocket state synchronization across desktop and mobile devices.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-4">
          <h2 className="font-display font-bold text-2xl sm:text-3xl text-white">
            Frequently Asked Questions
          </h2>
          <div className="divide-y divide-white/10 border-y border-white/10">
            {faqs.map((item, idx) => (
              <div key={idx} className="py-4">
                <button
                  type="button"
                  onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
                  className="w-full flex items-center justify-between gap-4 text-left text-sm font-semibold text-white cursor-pointer"
                >
                  <span>{item.q}</span>
                  <ChevronDown
                    className={`w-4 h-4 text-[#9299A6] shrink-0 transition-transform ${
                      openFaq === idx ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {openFaq === idx && (
                  <p className="text-xs sm:text-sm text-[#9299A6] leading-relaxed mt-3 pr-6">
                    {item.a}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 6. FOOTER */}
      <footer className="border-t border-white/10 bg-[#070912] pb-20 md:pb-10">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-1.5">
            <div className="font-display font-bold italic text-base tracking-tight text-white">
              AVIATOR <span className="text-[#F12E3B]">X</span> · BEYOND THE LIMITS.
            </div>
            <p className="text-xs text-[#9299A6] max-w-xl">
              18+ Responsible Gaming &amp; Compliance Architecture. Demonstration &amp; Safaricom Daraja Sandbox environment only — not a live licensed real-money wagering operation.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-6 text-xs text-[#9299A6]">
            <button type="button" onClick={() => onNavigate('dashboard')} className="hover:text-white cursor-pointer">
              Dashboard
            </button>
            <button type="button" onClick={() => onNavigate('aviator')} className="hover:text-white cursor-pointer">
              Aviator
            </button>
            <button type="button" onClick={() => onNavigate('ai')} className="hover:text-white cursor-pointer">
              AI Intelligence
            </button>
            <button type="button" onClick={() => onNavigate('promotions')} className="hover:text-white cursor-pointer">
              Promotions
            </button>
            <button type="button" onClick={() => onNavigate('referrals')} className="hover:text-white cursor-pointer">
              Referrals
            </button>
            <button type="button" onClick={() => onNavigate('support')} className="hover:text-white cursor-pointer">
              Support
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
