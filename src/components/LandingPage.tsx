import { useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  BrainCircuit,
  ChevronDown,
  Gift,
  LayoutDashboard,
  Play,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import DashboardView from './DashboardView.tsx';
import type {
  AnalyticsSummary,
  AviatorSnapshot,
  ComplianceConfig,
  GameBetRecord,
  NavView,
  NotificationItem,
  UserProfile,
} from '../types.ts';

interface LandingPageProps {
  analytics: AnalyticsSummary | null;
  compliance: ComplianceConfig | null;
  faqs: { q: string; a: string }[];
  aviator: AviatorSnapshot;
  user: UserProfile | null;
  bets: GameBetRecord[];
  notifications: NotificationItem[];
  guestDemoBalance: number;
  onNavigate: (view: NavView) => void;
  onOpenDeposit: () => void;
  onOpenWithdraw: () => void;
  onSignIn: () => void;
}

const REFERENCE_ARTWORK = '/assets/aistudio/WhatsApp_Image_2026-12-16_at_2.10.23_PM_e6543c83.jpeg';
const HERO_IMG_AVIATOR = '/src/assets/images/aviator_flagship_banner_1797418520457.jpg';
const IMG_AI_RADAR = '/src/assets/images/ai_flight_radar_1797418513940.jpg';

export default function LandingPage({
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
  onOpenWithdraw,
  onSignIn,
}: LandingPageProps) {
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <div className="min-h-screen bg-[#070912] text-white overflow-x-hidden">
      {/* 1. HERO SECTION — HERO ARTWORK ONLY */}
      <section className="relative w-full overflow-hidden border-b border-white/10 bg-[#070912]">
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'radial-gradient(circle at 68% 36%, rgba(241, 46, 59, 0.28) 0%, rgba(36, 44, 92, 0.35) 38%, rgba(7, 9, 18, 0.98) 76%)',
          }}
        />

        {/* Exact Reference Aircraft, Neon Ring & Clouds Artwork */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden">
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
          <div className="absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-[#070912] via-[#070912]/80 to-transparent" />
          <div className="absolute inset-y-0 left-0 w-full lg:w-[58%] bg-gradient-to-r from-[#070912] via-[#070912]/85 to-transparent" />
        </div>

        {/* Hero Copy + Overlapping Aviator & Odd Analyzer Strip */}
        <div className="relative z-10 max-w-[1440px] mx-auto px-4 sm:px-6 pt-12 sm:pt-16 pb-10 sm:pb-12 flex flex-col justify-between min-h-[600px] lg:min-h-[640px]">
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
              Play real-time Aviator backed by the live Aviator Odd Analyzer to track streaks, volatility, and next-round odd estimates.
            </p>

            <div className="flex flex-wrap items-center gap-3.5 pt-2">
              <button
                type="button"
                onClick={() => onNavigate('aviator')}
                className="px-6 py-3 rounded-lg bg-gradient-to-r from-[#E51E2E] via-[#F12E3B] to-[#C81625] hover:brightness-110 text-white text-xs sm:text-sm font-bold tracking-wider uppercase shadow-[0_0_28px_rgba(241,46,59,0.5)] border border-[#FF6B75]/40 transition-all flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>PLAY AVIATOR</span>
                <Play className="w-3.5 h-3.5 fill-current" />
              </button>

              <button
                type="button"
                onClick={() => onNavigate('ai')}
                className="px-6 py-3 rounded-lg bg-[#111524]/85 hover:bg-[#1A2036] border border-white/25 text-white text-xs sm:text-sm font-bold tracking-wider uppercase transition-colors flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <BrainCircuit className="w-4 h-4 text-[#38BDF8]" />
                <span>AVIATOR ANALYZER</span>
              </button>
            </div>
          </motion.div>

          {/* BOTTOM HERO FEATURE CARDS — AVIATOR + ANALYZER + DASHBOARD + DEPOSIT */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-4 items-end pt-4">
            {/* Card 1: Aviator */}
            <button
              type="button"
              onClick={() => onNavigate('aviator')}
              className="lg:col-span-3 group relative h-[162px] rounded-xl overflow-hidden bg-[#140B12] border border-[#F12E3B]/55 shadow-[0_8px_28px_rgba(241,46,59,0.22)] text-center transition-transform hover:-translate-y-1 cursor-pointer"
            >
              <img
                src={HERO_IMG_AVIATOR}
                alt="Aviator Live Flight Arena"
                referrerPolicy="no-referrer"
                className="absolute inset-0 w-full h-full object-cover opacity-85 group-hover:scale-105 transition-transform duration-500"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#090A12] via-[#090A12]/35 to-transparent" />
              <div className="relative z-10 h-full p-4 flex flex-col justify-end">
                <div className="font-display font-bold text-lg text-white leading-tight">
                  Aviator
                </div>
                <div className="text-xs text-[#C5CAD3] mt-0.5">Fly Higher · Live Rounds</div>
              </div>
            </button>

            {/* Card 2: Aviator Odd Analyzer */}
            <button
              type="button"
              onClick={() => onNavigate('ai')}
              className="lg:col-span-3 group relative h-[162px] rounded-xl overflow-hidden bg-[#0A1828] border border-[#38BDF8]/55 shadow-[0_8px_28px_rgba(56,189,248,0.22)] text-center transition-transform hover:-translate-y-1 cursor-pointer"
            >
              <img
                src={IMG_AI_RADAR}
                alt="Aviator Odd Analyzer Predict Next Odd"
                referrerPolicy="no-referrer"
                className="absolute inset-0 w-full h-full object-cover opacity-85 group-hover:scale-105 transition-transform duration-500"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#090A12] via-[#090A12]/35 to-transparent" />
              <div className="relative z-10 h-full p-4 flex flex-col justify-end">
                <div className="font-display font-bold text-lg text-white leading-tight">
                  Aviator Analyzer
                </div>
                <div className="text-xs text-[#C5CAD3] mt-0.5">Predict Next Odd · AI Signals</div>
              </div>
            </button>

            {/* Card 3: Player Dashboard */}
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="lg:col-span-3 group relative h-[162px] rounded-xl overflow-hidden bg-gradient-to-br from-[#141A30] via-[#0E1324] to-[#090C18] border border-white/20 shadow-[0_8px_28px_rgba(0,0,0,0.45)] text-center transition-transform hover:-translate-y-1 cursor-pointer"
            >
              <div className="relative z-10 h-full p-4 flex flex-col items-center justify-center gap-2">
                <div className="w-12 h-12 rounded-xl bg-[#F12E3B]/15 border border-[#F12E3B]/40 flex items-center justify-center text-[#F12E3B]">
                  <LayoutDashboard className="w-6 h-6" />
                </div>
                <div className="font-display font-bold text-lg text-white leading-tight">
                  Player Dashboard
                </div>
                <div className="text-xs text-[#C5CAD3]">Live Stats · Win Rate · Telemetry</div>
              </div>
            </button>

            {/* Card 4: Elevated Deposit Card */}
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
                <div className="text-xs font-semibold text-white">Deposit via M-PESA</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. EMBEDDED PLAYER DASHBOARD SHOWCASE */}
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
              onOpenWithdraw={onOpenWithdraw}
              onSignIn={onSignIn}
            />
          </div>
        </div>
      </section>

      {/* 3. LIVE AVIATOR TELEMETRY STATS STRIP */}
      <section className="border-b border-white/10 bg-[#101422]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-8 grid grid-cols-2 lg:grid-cols-4 gap-6">
          <div>
            <div className="text-xs text-[#9299A6]">Analyzed Aviator Rounds</div>
            <div className="font-mono font-bold text-2xl sm:text-3xl text-white tabular-nums mt-1">
              {analytics ? analytics.sampleSize.toLocaleString() : '40'}
            </div>
            <div className="text-xs text-[#9299A6] mt-1">SHA-256 provably fair</div>
          </div>
          <div>
            <div className="text-xs text-[#9299A6]">Mean Crash Odd</div>
            <div className="font-mono font-bold text-2xl sm:text-3xl text-white tabular-nums mt-1">
              {analytics ? `${analytics.mean.toFixed(2)}x` : '2.48x'}
            </div>
            <div className="text-xs text-[#9299A6] mt-1">
              Median {analytics ? `${analytics.median.toFixed(2)}x` : '1.92x'}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#9299A6]">Peak Recorded Odd</div>
            <div className="font-mono font-bold text-2xl sm:text-3xl text-[#F12E3B] tabular-nums mt-1">
              {analytics ? `${analytics.maxMultiplier.toFixed(2)}x` : '42.80x'}
            </div>
            <div className="text-xs text-[#9299A6] mt-1">Historical sample peak</div>
          </div>
          <div>
            <div className="text-xs text-[#9299A6]">2.00x+ Hit Rate</div>
            <div className="font-mono font-bold text-2xl sm:text-3xl text-[#28A909] tabular-nums mt-1">
              {analytics ? `${(100 - analytics.under2xPct).toFixed(1)}%` : '52.0%'}
            </div>
            <div className="text-xs text-[#9299A6] mt-1">Live Aviator Analyzer</div>
          </div>
        </div>
      </section>

      {/* 4. COMPLIANCE & FAQ */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-6 py-16 grid grid-cols-1 lg:grid-cols-2 gap-10">
        <div className="space-y-6">
          <div className="space-y-2">
            <h2 className="font-display font-bold text-2xl sm:text-3xl text-white">
              Dedicated Aviator &amp; Odd Analyzer Platform
            </h2>
            <p className="text-sm text-[#9299A6] leading-relaxed">
              {compliance?.regulatoryNotice ||
                'Focused exclusively on real-time Aviator flights, live odd telemetry, and instant M-PESA deposits.'}
            </p>
          </div>

          <div className="space-y-3 text-sm text-[#C5CAD3]">
            <div className="p-4 rounded-xl bg-[#121626] border border-white/10 flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-[#F12E3B] shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-white">Provably Fair Flight Engine</div>
                <p className="text-xs text-[#9299A6] mt-1">
                  Every Aviator round commits a cryptographic SHA-256 hash before takeoff and archives outcomes in PostgreSQL for live odd analysis.
                </p>
              </div>
            </div>
            <div className="p-4 rounded-xl bg-[#121626] border border-white/10 flex items-start gap-3">
              <Smartphone className="w-5 h-5 text-[#C5CAD3] shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-white">Instant M-PESA STK Push</div>
                <p className="text-xs text-[#9299A6] mt-1">
                  Type any deposit amount in KES, confirm directly via M-PESA STK Push, and sync your balance across desktop and mobile.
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

      {/* 5. FOOTER */}
      <footer className="border-t border-white/10 bg-[#070912] pb-20 md:pb-10">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-1.5">
            <div className="font-display font-bold italic text-base tracking-tight text-white">
              AVIATOR <span className="text-[#F12E3B]">X</span> · BEYOND THE LIMITS.
            </div>
            <p className="text-xs text-[#9299A6] max-w-xl">
              18+ Responsible Gaming. Dedicated Aviator platform &amp; AI Odd Analyzer.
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
              Aviator Analyzer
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
