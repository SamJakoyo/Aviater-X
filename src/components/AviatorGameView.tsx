import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Volume2,
  Volume1,
  VolumeX,
  SlidersHorizontal,
  Maximize2,
  Minimize2,
  ShieldCheck,
  Send,
  HelpCircle,
  MoreHorizontal,
  X,
  MessageSquare,
  Trophy,
  BrainCircuit,
  Sparkles,
  Minus,
  Plus,
  RotateCcw,
} from 'lucide-react';
import { authFetch, extractErrorMessage, isStaticHost404, parseJsonSafe } from '../lib/firebase.ts';
import { getAccountWalletRecord, updateAccountPreferences } from '../lib/accountPersistence.ts';
import { soundEngine } from '../lib/audio.ts';
import { computeLocalNextOddPrediction, localAviatorEngine } from '../lib/localAviatorEngine.ts';
import type { ActiveRoundBet, AviatorSnapshot, NextOddPrediction, UserProfile } from '../types.ts';

interface AviatorGameViewProps {
  aviator: AviatorSnapshot;
  user: UserProfile | null;
  guestDemoBalance: number;
  onGuestBalanceChange: (delta: number) => void;
  onLocalBalanceChange: (delta: number, accountType: 'DEMO' | 'SANDBOX_CASH', reason?: string) => void;
  onRefreshUser: () => Promise<void>;
  onOpenDeposit: () => void;
  onOpenWithdraw: () => void;
  onOpenAnalyzer: () => void;
  onSendChat: (text: string) => void;
  guestId: string;
}

interface SlotControlState {
  mode: 'BET' | 'AUTO';
  stake: number;
  stakeInput: string;
  autoBetEnabled: boolean;
  autoCashoutEnabled: boolean;
  autoCashoutAt: string;
  queuedNextRound: boolean;
  submitting: boolean;
}

interface TopRecord {
  id: string;
  handle: string;
  avatarBg: string;
  initials: string;
  date: string;
  betKes: number;
  resultMult: number;
  winKes: number;
  roundMax: number;
}

const KES_PRESETS = [100, 200, 500, 10000];

const AVATAR_PALETTE = [
  'bg-[#B91C1C]',
  'bg-[#1D4ED8]',
  'bg-[#047857]',
  'bg-[#7C3AED]',
  'bg-[#B45309]',
  'bg-[#0F766E]',
];

function getAvatarBg(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

function getTierColor(m: number) {
  if (m >= 10) return { text: 'text-[#C017B4]', hex: '#C017B4', glow: 'rgba(192, 23, 180, 0.36)' };
  if (m >= 2) return { text: 'text-[#913EF8]', hex: '#913EF8', glow: 'rgba(145, 62, 248, 0.34)' };
  return { text: 'text-[#34B4FF]', hex: '#34B4FF', glow: 'rgba(52, 180, 255, 0.34)' };
}

function formatDateShort(): string {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}.${mm}.${yy}`;
}

function buildTopRecords(
  recentCrashes: AviatorSnapshot['recentCrashes'],
  metric: 'x' | 'win' | 'rounds',
  period: 'day' | 'month' | 'year',
): TopRecord[] {
  const today = formatDateShort();
  const periodFactor = period === 'day' ? 1 : period === 'month' ? 2.4 : 5.2;
  const baseRows: TopRecord[] = [
    {
      id: 'top-1',
      handle: 'd***5',
      avatarBg: 'bg-[#334155]',
      initials: 'D5',
      date: today,
      betKes: Number((30.17 * (period === 'day' ? 1 : 1.8)).toFixed(2)),
      resultMult: Number((3612.3 * (period === 'year' ? 1.4 : 1)).toFixed(2)),
      winKes: Number((108995.59 * periodFactor).toFixed(2)),
      roundMax: Number((20032.16 * (period === 'year' ? 1.5 : 1)).toFixed(2)),
    },
    {
      id: 'top-2',
      handle: 'd***6',
      avatarBg: 'bg-[#9A3412]',
      initials: 'D6',
      date: today,
      betKes: Number((600.28 * (period === 'day' ? 1 : 1.5)).toFixed(2)),
      resultMult: Number((1500.0 * (period === 'month' ? 1.15 : 1)).toFixed(2)),
      winKes: Number((900424.51 * periodFactor).toFixed(2)),
      roundMax: Number((1567.34 * periodFactor).toFixed(2)),
    },
    {
      id: 'top-3',
      handle: 'k***6',
      avatarBg: 'bg-[#1E3A8A]',
      initials: 'K6',
      date: today,
      betKes: Number((208.91 * (period === 'day' ? 1 : 1.4)).toFixed(2)),
      resultMult: 1248.5,
      winKes: Number((260835.03 * periodFactor).toFixed(2)),
      roundMax: 20032.16,
    },
    {
      id: 'top-4',
      handle: 'm***2',
      avatarBg: 'bg-[#065F46]',
      initials: 'M2',
      date: today,
      betKes: 500.0,
      resultMult: 412.4,
      winKes: Number((206200.0 * periodFactor).toFixed(2)),
      roundMax: 618.92,
    },
    {
      id: 'top-5',
      handle: 'b***9',
      avatarBg: 'bg-[#581C87]',
      initials: 'B9',
      date: today,
      betKes: 1000.0,
      resultMult: 142.25,
      winKes: Number((142250.0 * periodFactor).toFixed(2)),
      roundMax: 189.4,
    },
  ];

  // Blend in highest live crash rounds from current session when metric === 'rounds'
  if (metric === 'rounds' && recentCrashes.length > 0) {
    const liveTop = [...recentCrashes]
      .sort((a, b) => b.crashMultiplier - a.crashMultiplier)
      .slice(0, 6)
      .map((item, idx) => ({
        id: `rnd-${item.roundNumber}`,
        handle: `Round #${item.roundNumber}`,
        avatarBg: AVATAR_PALETTE[idx % AVATAR_PALETTE.length],
        initials: 'RX',
        date: today,
        betKes: 100,
        resultMult: item.crashMultiplier,
        winKes: Number((100 * item.crashMultiplier).toFixed(2)),
        roundMax: item.crashMultiplier,
      }));
    return liveTop;
  }

  return [...baseRows].sort((a, b) =>
    metric === 'win' ? b.winKes - a.winKes : b.resultMult - a.resultMult,
  );
}

/** Authentic 2D Canvas Flight Stage matching the dark sunburst + crimson arc + red propeller plane */
function AviatorFlightCanvas({
  phase,
  multiplier,
  countdownMs,
}: {
  phase: 'BETTING' | 'FLYING' | 'CRASHED';
  multiplier: number;
  countdownMs: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({ phase, multiplier, countdownMs });
  stateRef.current = { phase, multiplier, countdownMs };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const startTime = performance.now();
    let flyAwayOffset = 0;
    let prevPhase = stateRef.current.phase;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(parent.clientWidth * dpr);
      canvas.height = Math.floor(parent.clientHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const drawPlane = (x: number, y: number, angle: number, propPhase: number, scale = 1) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.scale(scale, scale);

      // Soft crimson aura
      const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 48);
      glow.addColorStop(0, 'rgba(229, 5, 57, 0.42)');
      glow.addColorStop(1, 'rgba(229, 5, 57, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 48, 0, Math.PI * 2);
      ctx.fill();

      // Rear tail fin
      ctx.fillStyle = '#D00431';
      ctx.beginPath();
      ctx.moveTo(-34, 2);
      ctx.lineTo(-46, -15);
      ctx.lineTo(-35, -15);
      ctx.lineTo(-22, -2);
      ctx.closePath();
      ctx.fill();

      // Main fuselage (classic red Aviator plane)
      const bodyGrad = ctx.createLinearGradient(-36, -10, 32, 12);
      bodyGrad.addColorStop(0, '#B8042B');
      bodyGrad.addColorStop(0.55, '#E50539');
      bodyGrad.addColorStop(1, '#FF2655');
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      ctx.moveTo(-36, 4);
      ctx.quadraticCurveTo(-10, -11, 26, -5);
      ctx.quadraticCurveTo(36, -1, 33, 6);
      ctx.quadraticCurveTo(10, 12, -36, 8);
      ctx.closePath();
      ctx.fill();

      // Cockpit recess
      ctx.fillStyle = '#181C24';
      ctx.beginPath();
      ctx.moveTo(-7, -5);
      ctx.quadraticCurveTo(6, -15, 16, -5);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(-2, -7);
      ctx.quadraticCurveTo(6, -11, 12, -6);
      ctx.stroke();

      // Fuselage X mark
      ctx.strokeStyle = '#181C24';
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.moveTo(14, -1);
      ctx.lineTo(22, 6);
      ctx.moveTo(22, -1);
      ctx.lineTo(14, 6);
      ctx.stroke();

      // Main swept wing
      ctx.fillStyle = '#FF385F';
      ctx.beginPath();
      ctx.moveTo(-4, 2);
      ctx.lineTo(15, 17);
      ctx.lineTo(4, 18);
      ctx.lineTo(-14, 5);
      ctx.closePath();
      ctx.fill();

      // Landing gear
      ctx.strokeStyle = '#9299A6';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(12, 8);
      ctx.lineTo(16, 16);
      ctx.stroke();
      ctx.fillStyle = '#0B0C0E';
      ctx.beginPath();
      ctx.arc(16, 17, 2.8, 0, Math.PI * 2);
      ctx.fill();

      // Spinning propeller blur disc
      const bladeH = 13 + Math.sin(propPhase * 32) * 5;
      ctx.strokeStyle = 'rgba(255, 70, 105, 0.9)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(35, -bladeH);
      ctx.lineTo(35, bladeH);
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(34, 1, 2.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    };

    const render = (now: number) => {
      const elapsed = (now - startTime) / 1000;
      const { phase: curPhase, multiplier: curMult } = stateRef.current;

      if (curPhase !== prevPhase) {
        if (curPhase === 'CRASHED') flyAwayOffset = 0;
        prevPhase = curPhase;
      }

      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) {
        rafId = requestAnimationFrame(render);
        return;
      }

      // 1. Deep matte obsidian background
      ctx.fillStyle = '#08090B';
      ctx.fillRect(0, 0, w, h);

      // 2. Rotating sunburst rays from bottom-left origin
      const originX = 24;
      const originY = h - 18;
      const rayCount = 26;
      const rot = elapsed * 0.065;
      ctx.save();
      ctx.translate(originX, originY);
      ctx.rotate(rot);
      const maxR = Math.hypot(w, h) * 1.25;
      for (let i = 0; i < rayCount; i++) {
        const a1 = (i / rayCount) * Math.PI * 2;
        const a2 = a1 + Math.PI / rayCount;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 255, 255, 0.032)' : 'rgba(0, 0, 0, 0)';
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, maxR, a1, a2);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // 3. Soft center multiplier aura when FLYING
      if (curPhase === 'FLYING') {
        const tier = getTierColor(curMult);
        const aura = ctx.createRadialGradient(
          w * 0.52,
          h * 0.46,
          18,
          w * 0.52,
          h * 0.46,
          Math.min(w, h) * 0.55,
        );
        aura.addColorStop(0, tier.glow);
        aura.addColorStop(1, 'rgba(8, 9, 11, 0)');
        ctx.fillStyle = aura;
        ctx.fillRect(0, 0, w, h);
      }

      // 4. Parked plane at bottom-left during BETTING countdown (matching reference pic 3)
      if (curPhase === 'BETTING') {
        const idleBob = Math.sin(elapsed * 3.2) * 3;
        drawPlane(68, originY - 22 + idleBob, -0.08, elapsed * 1.4, 1.05);
      }

      // 5. Flight trajectory curve & red propeller aircraft during FLYING (matching reference pic 2)
      if (curPhase === 'FLYING') {
        const progress = Math.min(1, Math.log10(Math.max(1, curMult)) / 0.65 + 0.12);
        const hoverBobY = Math.sin(elapsed * 2.6) * 9 * Math.min(1, progress);
        const hoverBobX = Math.cos(elapsed * 2.0) * 6 * Math.min(1, progress);

        const endX = originX + (w - originX - 88) * (0.14 + progress * 0.78) + hoverBobX;
        const endY =
          originY - (originY - 56) * (0.1 + Math.pow(progress, 0.85) * 0.78) + hoverBobY;

        const ctrlX = originX + (endX - originX) * 0.56;
        const ctrlY = originY - (originY - endY) * 0.14;

        // Rich crimson fill under flight curve
        const fillGrad = ctx.createLinearGradient(0, endY, 0, originY);
        fillGrad.addColorStop(0, 'rgba(229, 5, 57, 0.56)');
        fillGrad.addColorStop(0.7, 'rgba(180, 4, 42, 0.30)');
        fillGrad.addColorStop(1, 'rgba(140, 2, 32, 0.08)');
        ctx.fillStyle = fillGrad;
        ctx.beginPath();
        ctx.moveTo(originX, originY);
        ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        ctx.lineTo(endX, originY);
        ctx.closePath();
        ctx.fill();

        // Crisp glowing red curve stroke
        ctx.save();
        ctx.strokeStyle = '#E50539';
        ctx.lineWidth = 4;
        ctx.shadowColor = '#FF1E4D';
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.moveTo(originX, originY);
        ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        ctx.stroke();
        ctx.restore();

        const dx = endX - ctrlX;
        const dy = endY - ctrlY;
        const angle = Math.atan2(dy, dx) * 0.52;
        drawPlane(endX + 10, endY - 8, angle, elapsed, 1.05);
      } else if (curPhase === 'CRASHED') {
        flyAwayOffset += 18;
        const exitX = w * 0.76 + flyAwayOffset * 1.45;
        const exitY = h * 0.28 - flyAwayOffset * 0.75;
        if (exitX < w + 90 && exitY > -90) {
          drawPlane(exitX, exitY, -0.35, elapsed * 1.8, 1.05);
        }
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className="w-full h-full block" />;
}

export default function AviatorGameView({
  aviator,
  user,
  guestDemoBalance,
  onGuestBalanceChange,
  onLocalBalanceChange,
  onRefreshUser,
  onOpenDeposit,
  onOpenWithdraw,
  onOpenAnalyzer,
  onSendChat,
  guestId,
}: AviatorGameViewProps) {
  const [accountType, setAccountType] = useState<'DEMO' | 'SANDBOX_CASH'>('DEMO');
  const [muted, setMuted] = useState(() => soundEngine.muted);
  const [audioVolume, setAudioVolume] = useState(() => Math.round(soundEngine.volume * 100));
  const [engineAudioEnabled, setEngineAudioEnabled] = useState(() => soundEngine.engineEnabled);
  const [showAudioMenu, setShowAudioMenu] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'all' | 'previous' | 'top' | 'chat'>('all');
  const [topMetric, setTopMetric] = useState<'x' | 'win' | 'rounds'>('x');
  const [topPeriod, setTopPeriod] = useState<'day' | 'month' | 'year'>('day');
  const [showSecondPanel, setShowSecondPanel] = useState(true);
  const [chatDraft, setChatDraft] = useState('');
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string; action?: 'deposit' | 'demo' } | null>(null);
  const [winBanner, setWinBanner] = useState<{ mult: number; payout: number } | null>(null);
  const [showFairModal, setShowFairModal] = useState(false);
  const [showHowToPlay, setShowHowToPlay] = useState(false);
  const [showHistoryPopover, setShowHistoryPopover] = useState(false);
  const [showAnalyzerBar, setShowAnalyzerBar] = useState(false);
  const [liveSignal, setLiveSignal] = useState<NextOddPrediction | null>(null);
  const [previousRoundCache, setPreviousRoundCache] = useState<{
    crashMultiplier: number;
    bets: ActiveRoundBet[];
  }>({ crashMultiplier: 1.74, bets: [] });

  useEffect(() => {
    let cancelled = false;
    if (localAviatorEngine.isRunning()) {
      setLiveSignal(computeLocalNextOddPrediction(aviator.recentCrashes));
      return () => {
        cancelled = true;
      };
    }
    fetch('/api/ai/predict')
      .then(async (r) => {
        const { parsed, rawText } = await parseJsonSafe<{ prediction?: NextOddPrediction }>(r);
        if (isStaticHost404(r, rawText, parsed as Record<string, unknown> | null)) {
          return { prediction: computeLocalNextOddPrediction(aviator.recentCrashes) };
        }
        return r.ok ? parsed : null;
      })
      .then((data) => {
        if (!cancelled && data?.prediction) setLiveSignal(data.prediction);
      })
      .catch(() => {
        if (!cancelled && aviator.recentCrashes.length > 0) {
          setLiveSignal(computeLocalNextOddPrediction(aviator.recentCrashes));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [aviator.roundNumber, aviator.recentCrashes]);

  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const audioMenuRef = useRef<HTMLDivElement | null>(null);
  const prevPhaseRef = useRef(aviator.phase);
  const lastBetsRef = useRef<ActiveRoundBet[]>([]);
  const autoTriggeredRoundRef = useRef<Record<1 | 2, number>>({ 1: 0, 2: 0 });
  const announcedWinIdsRef = useRef<Set<string>>(new Set());
  const lastTickMultRef = useRef<number>(1.0);
  const reachedMilestonesRef = useRef<Set<number>>(new Set());
  const lastCountdownSecRef = useRef<number | null>(null);
  const audioRoundRef = useRef<number>(aviator.roundNumber);

  const [slots, setSlots] = useState<Record<1 | 2, SlotControlState>>({
    1: {
      mode: 'BET',
      stake: 10,
      stakeInput: '10.00',
      autoBetEnabled: false,
      autoCashoutEnabled: false,
      autoCashoutAt: '2.00',
      queuedNextRound: false,
      submitting: false,
    },
    2: {
      mode: 'BET',
      stake: 10,
      stakeInput: '10.00',
      autoBetEnabled: false,
      autoCashoutEnabled: false,
      autoCashoutAt: '2.50',
      queuedNextRound: false,
      submitting: false,
    },
  });

  const slotsRef = useRef(slots);
  slotsRef.current = slots;

  const activeIdentifier = user ? user.uid : guestId;
  const activeBalance = user
    ? accountType === 'SANDBOX_CASH'
      ? user.sandboxCashBalance
      : user.demoBalance
    : guestDemoBalance;

  const getMyBetForSlot = useCallback(
    (slot: 1 | 2) =>
      aviator.bets.find(
        (b) =>
          b.betId === `${activeIdentifier}:${slot}` ||
          (b.uid === activeIdentifier && b.slot === slot),
      ),
    [aviator.bets, activeIdentifier],
  );

  const updateSlot = useCallback((slot: 1 | 2, patch: Partial<SlotControlState>) => {
    setSlots((prev) => ({ ...prev, [slot]: { ...prev[slot], ...patch } }));
  }, []);

  const setSlotStake = useCallback(
    (slot: 1 | 2, nextStake: number) => {
      const clamped = Math.max(10, Math.min(50000, Number(nextStake.toFixed(2))));
      updateSlot(slot, { stake: clamped, stakeInput: clamped.toFixed(2) });
      const prefKey = user?.email || guestId;
      updateAccountPreferences(prefKey, slot === 1 ? { slot1Stake: clamped } : { slot2Stake: clamped });
    },
    [updateSlot, user?.email, guestId],
  );

  // Restore saved play mode (Fun Mode vs Real) & slot stakes whenever the signed-in account changes
  useEffect(() => {
    if (!user) {
      setAccountType('DEMO');
      return;
    }
    const saved = getAccountWalletRecord(user.email);
    if (saved) {
      setAccountType(saved.preferredMode === 'SANDBOX_CASH' ? 'SANDBOX_CASH' : 'DEMO');
      if (typeof saved.slot1Stake === 'number' && saved.slot1Stake >= 10) {
        updateSlot(1, { stake: saved.slot1Stake, stakeInput: saved.slot1Stake.toFixed(2) });
      }
      if (typeof saved.slot2Stake === 'number' && saved.slot2Stake >= 10) {
        updateSlot(2, { stake: saved.slot2Stake, stakeInput: saved.slot2Stake.toFixed(2) });
      }
    }
  }, [user?.uid, user?.email, updateSlot]);

  const handleSwitchAccountType = useCallback(
    (nextMode: 'DEMO' | 'SANDBOX_CASH') => {
      if (nextMode === 'SANDBOX_CASH' && !user) {
        setNotice({
          type: 'err',
          text: 'Sign in and deposit via M-PESA to play with Real KES.',
          action: 'deposit',
        });
        return;
      }
      setAccountType(nextMode);
      if (user?.email) {
        updateAccountPreferences(user.email, { preferredMode: nextMode });
      }
    },
    [user],
  );

  // Stop continuous flight engine cleanly when leaving the Aviator game view
  useEffect(() => {
    return () => {
      soundEngine.stopFlightEngine(true);
    };
  }, []);

  // Close audio mixer popover when clicking outside
  useEffect(() => {
    if (!showAudioMenu) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (audioMenuRef.current && !audioMenuRef.current.contains(event.target as Node)) {
        setShowAudioMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [showAudioMenu]);

  // Track previous round bets for the "Previous" tab & play audio cues on phase change
  useEffect(() => {
    if (aviator.bets.length > 0) {
      lastBetsRef.current = aviator.bets;
    }
    if (prevPhaseRef.current !== aviator.phase) {
      if (aviator.phase === 'FLYING') {
        lastTickMultRef.current = 1.0;
        reachedMilestonesRef.current.clear();
        lastCountdownSecRef.current = null;
        soundEngine.playTakeoff();
      }
      if (aviator.phase === 'CRASHED') {
        soundEngine.playCrash(aviator.multiplier);
        setPreviousRoundCache({
          crashMultiplier: aviator.multiplier,
          bets: [...(aviator.bets.length > 0 ? aviator.bets : lastBetsRef.current)],
        });
      }
      if (aviator.phase === 'BETTING') {
        soundEngine.stopFlightEngine(false);
        lastCountdownSecRef.current = null;
        if (localAviatorEngine.isRunning()) {
          const prevLocal = localAviatorEngine.getPreviousRound();
          if (prevLocal.bets.length > 0) {
            setPreviousRoundCache(prevLocal);
          }
        }
      }
      prevPhaseRef.current = aviator.phase;
    }
  }, [aviator.phase, aviator.multiplier, aviator.bets]);

  // Drive flight engine pitch scaling, ascending multiplier clicks, tier milestone chimes, and takeoff countdown ticks
  useEffect(() => {
    if (audioRoundRef.current !== aviator.roundNumber) {
      audioRoundRef.current = aviator.roundNumber;
      lastTickMultRef.current = 1.0;
      reachedMilestonesRef.current.clear();
      lastCountdownSecRef.current = null;
    }

    if (aviator.phase === 'FLYING') {
      const m = aviator.multiplier;
      soundEngine.updateFlightEngine(m);

      const milestones = [2, 5, 10, 25, 50, 100];
      let hitMilestone = false;
      for (const target of milestones) {
        if (m >= target && !reachedMilestonesRef.current.has(target)) {
          reachedMilestonesRef.current.add(target);
          soundEngine.playMultiplierTick(m, true);
          lastTickMultRef.current = m;
          hitMilestone = true;
        }
      }

      if (!hitMilestone && m > 1.01) {
        const step = m < 2 ? 0.1 : m < 5 ? 0.25 : m < 10 ? 0.5 : 1.0;
        if (m - lastTickMultRef.current >= step) {
          lastTickMultRef.current = m;
          soundEngine.playMultiplierTick(m, false);
        }
      }
    } else if (aviator.phase === 'BETTING') {
      const ms = aviator.countdownMs;
      if (ms > 0 && ms <= 3000) {
        const sec = Math.ceil(ms / 1000);
        if (sec >= 1 && sec <= 3 && lastCountdownSecRef.current !== sec) {
          lastCountdownSecRef.current = sec;
          soundEngine.playCountdownTick(sec);
        }
      }
    }
  }, [aviator.phase, aviator.multiplier, aviator.countdownMs, aviator.roundNumber]);

  // Show cashout toast banner when Auto Cash Out fires on one of the player's bets
  useEffect(() => {
    ([1, 2] as const).forEach((slotNum) => {
      const b = getMyBetForSlot(slotNum);
      if (b && b.status === 'CASHED_OUT' && b.payout > 0) {
        const winKey = `${aviator.roundNumber}:${slotNum}`;
        if (!announcedWinIdsRef.current.has(winKey)) {
          announcedWinIdsRef.current.add(winKey);
          const winMult = b.cashoutMultiplier || aviator.multiplier;
          soundEngine.playCashout(winMult);
          setWinBanner({
            mult: winMult,
            payout: b.payout,
          });
          setTimeout(() => setWinBanner(null), 3800);
        }
      }
    });
  }, [aviator.bets, aviator.roundNumber, aviator.multiplier, getMyBetForSlot]);

  const handlePlaceBet = useCallback(
    async (slot: 1 | 2) => {
      const cfg = slotsRef.current[slot];
      setNotice(null);

      // Parse latest typed stake value cleanly
      const parsedStake = Number(cfg.stakeInput);
      const stake = Number.isFinite(parsedStake)
        ? Math.max(10, Math.min(50000, Number(parsedStake.toFixed(2))))
        : cfg.stake;
      if (stake !== cfg.stake || cfg.stakeInput !== stake.toFixed(2)) {
        updateSlot(slot, { stake, stakeInput: stake.toFixed(2) });
      }

      if (stake < 10 || stake > 50000) {
        setNotice({ type: 'err', text: 'Stake must be between 10.00 KES and 50,000.00 KES.' });
        return;
      }

      // Check balance before queuing or betting
      if (stake > activeBalance) {
        if (accountType === 'SANDBOX_CASH') {
          setNotice({
            type: 'err',
            text: `Insufficient Real KES balance (${activeBalance.toFixed(2)} KES). Deposit via M-PESA or switch to Fun Mode.`,
            action: 'deposit',
          });
        } else {
          setNotice({
            type: 'err',
            text: `Insufficient Fun Mode balance (${activeBalance.toFixed(2)} KES). Tap Refill Fun Mode to continue playing.`,
            action: 'demo',
          });
        }
        return;
      }

      // If round is currently flying or crashed, queue bet for the next round (exact Spribe UX)
      if (aviator.phase !== 'BETTING') {
        updateSlot(slot, { queuedNextRound: !cfg.queuedNextRound });
        soundEngine.playClick();
        return;
      }

      updateSlot(slot, { submitting: true, queuedNextRound: false });
      soundEngine.playBetPlaced();

      const resolvedAccount: 'DEMO' | 'SANDBOX_CASH' = user ? accountType : 'DEMO';
      const autoCashoutNum = cfg.autoCashoutEnabled
        ? Math.max(1.05, Number(cfg.autoCashoutAt) || 2.0)
        : null;

      try {
        if (localAviatorEngine.isRunning()) {
          const placed = localAviatorEngine.placeBet({
            uid: activeIdentifier,
            displayName: user?.displayName || 'You',
            slot,
            stake,
            accountType: resolvedAccount,
            autoCashoutAt: autoCashoutNum,
          });
          if (!placed.ok) {
            setNotice({ type: 'err', text: placed.error });
            return;
          }
          onLocalBalanceChange(-stake, resolvedAccount);
          return;
        }

        const res = await authFetch('/api/aviator/bet', {
          method: 'POST',
          body: JSON.stringify({
            slot,
            stake,
            accountType: resolvedAccount,
            autoCashoutAt: autoCashoutNum,
            guestId,
            guestName: 'Guest Pilot',
          }),
        });
        const { parsed: data, rawText } = await parseJsonSafe<{ error?: unknown }>(res);
        if (isStaticHost404(res, rawText, data as Record<string, unknown> | null)) {
          const placed = localAviatorEngine.placeBet({
            uid: activeIdentifier,
            displayName: user?.displayName || 'You',
            slot,
            stake,
            accountType: resolvedAccount,
            autoCashoutAt: autoCashoutNum,
          });
          if (!placed.ok) {
            setNotice({ type: 'err', text: placed.error });
            return;
          }
          onLocalBalanceChange(-stake, resolvedAccount);
          return;
        }
        if (!res.ok) {
          setNotice({ type: 'err', text: extractErrorMessage(data?.error, 'Could not place bet.') });
          return;
        }
        if (!user) {
          onGuestBalanceChange(-stake);
        } else {
          await onRefreshUser();
        }
      } catch {
        setNotice({ type: 'err', text: 'Network error placing bet.' });
      } finally {
        updateSlot(slot, { submitting: false });
      }
    },
    [
      aviator.phase,
      activeBalance,
      activeIdentifier,
      user,
      accountType,
      guestId,
      onGuestBalanceChange,
      onLocalBalanceChange,
      onRefreshUser,
      updateSlot,
    ],
  );

  const handleCancelBet = useCallback(
    async (slot: 1 | 2) => {
      const cfg = slotsRef.current[slot];
      setNotice(null);

      // If only queued for next round, simply unqueue
      if (cfg.queuedNextRound) {
        updateSlot(slot, { queuedNextRound: false });
        soundEngine.playClick();
        return;
      }

      const myBet = getMyBetForSlot(slot);
      if (!myBet || myBet.status !== 'ACTIVE' || aviator.phase !== 'BETTING') {
        return;
      }

      updateSlot(slot, { submitting: true });
      soundEngine.playClick();

      try {
        if (localAviatorEngine.isRunning()) {
          const cancelled = localAviatorEngine.cancelBet({
            uid: activeIdentifier,
            slot,
          });
          if (!cancelled.ok) {
            setNotice({ type: 'err', text: cancelled.error });
            return;
          }
          onLocalBalanceChange(cancelled.refundedStake, cancelled.accountType);
          return;
        }

        const res = await authFetch('/api/aviator/cancel', {
          method: 'POST',
          body: JSON.stringify({
            slot,
            guestId,
            guestName: 'Guest Pilot',
          }),
        });
        const { parsed: data, rawText } = await parseJsonSafe<{
          refundedStake?: number;
          error?: unknown;
        }>(res);
        if (isStaticHost404(res, rawText, data as Record<string, unknown> | null)) {
          const cancelled = localAviatorEngine.cancelBet({
            uid: activeIdentifier,
            slot,
          });
          if (cancelled.ok) {
            onLocalBalanceChange(cancelled.refundedStake, cancelled.accountType);
          }
          return;
        }
        if (!res.ok) {
          setNotice({ type: 'err', text: extractErrorMessage(data?.error, 'Could not cancel bet.') });
          return;
        }
        if (!user) {
          onGuestBalanceChange(data?.refundedStake ?? myBet.stake);
        } else {
          await onRefreshUser();
        }
      } catch {
        setNotice({ type: 'err', text: 'Network error cancelling bet.' });
      } finally {
        updateSlot(slot, { submitting: false });
      }
    },
    [
      aviator.phase,
      activeIdentifier,
      getMyBetForSlot,
      guestId,
      onGuestBalanceChange,
      onLocalBalanceChange,
      onRefreshUser,
      updateSlot,
      user,
    ],
  );

  // Execute queued next-round bets or Auto Bet automatically when BETTING window opens
  useEffect(() => {
    if (aviator.phase !== 'BETTING') return;
    ([1, 2] as const).forEach((slotNum) => {
      const cfg = slotsRef.current[slotNum];
      const existing = getMyBetForSlot(slotNum);
      if (
        !existing &&
        !cfg.submitting &&
        (cfg.queuedNextRound || cfg.autoBetEnabled) &&
        autoTriggeredRoundRef.current[slotNum] !== aviator.roundNumber
      ) {
        autoTriggeredRoundRef.current[slotNum] = aviator.roundNumber;
        void handlePlaceBet(slotNum);
      }
    });
  }, [aviator.phase, aviator.roundNumber, getMyBetForSlot, handlePlaceBet]);

  const handleCashOut = async (slot: 1 | 2) => {
    updateSlot(slot, { submitting: true });
    setNotice(null);
    try {
      if (localAviatorEngine.isRunning()) {
        const result = localAviatorEngine.cashOut({
          uid: activeIdentifier,
          slot,
        });
        if (!result.ok) {
          setNotice({ type: 'err', text: result.error });
          return;
        }
        announcedWinIdsRef.current.add(`${aviator.roundNumber}:${slot}`);
        const cashoutMult = result.bet.cashoutMultiplier || aviator.multiplier;
        soundEngine.playCashout(cashoutMult);
        if (result.bet.payout > 0) {
          onLocalBalanceChange(result.bet.payout, result.bet.accountType);
        }
        setWinBanner({
          mult: result.bet.cashoutMultiplier || aviator.multiplier,
          payout: result.bet.payout,
        });
        setTimeout(() => setWinBanner(null), 3800);
        return;
      }

      const res = await authFetch('/api/aviator/cashout', {
        method: 'POST',
        body: JSON.stringify({
          slot,
          guestId,
          guestName: 'Guest Pilot',
        }),
      });
      const { parsed: data, rawText } = await parseJsonSafe<{
        bet?: { cashoutMultiplier: number; payout: number; accountType?: 'DEMO' | 'SANDBOX_CASH' };
        error?: unknown;
      }>(res);
      if (isStaticHost404(res, rawText, data as Record<string, unknown> | null)) {
        const result = localAviatorEngine.cashOut({
          uid: activeIdentifier,
          slot,
        });
        if (!result.ok) {
          setNotice({ type: 'err', text: result.error });
          return;
        }
        announcedWinIdsRef.current.add(`${aviator.roundNumber}:${slot}`);
        const cashoutMult = result.bet.cashoutMultiplier || aviator.multiplier;
        soundEngine.playCashout(cashoutMult);
        if (result.bet.payout > 0) {
          onLocalBalanceChange(result.bet.payout, result.bet.accountType);
        }
        setWinBanner({
          mult: result.bet.cashoutMultiplier || aviator.multiplier,
          payout: result.bet.payout,
        });
        setTimeout(() => setWinBanner(null), 3800);
        return;
      }
      if (!res.ok || !data?.bet) {
        setNotice({ type: 'err', text: extractErrorMessage(data?.error, 'Cashout window closed.') });
        return;
      }
      announcedWinIdsRef.current.add(`${aviator.roundNumber}:${slot}`);
      soundEngine.playCashout(data.bet.cashoutMultiplier || aviator.multiplier);
      if (!user && data.bet?.payout) {
        onGuestBalanceChange(data.bet.payout);
      } else {
        await onRefreshUser();
      }
      setWinBanner({
        mult: data.bet.cashoutMultiplier,
        payout: data.bet.payout,
      });
      setTimeout(() => setWinBanner(null), 3800);
    } catch {
      setNotice({ type: 'err', text: 'Network error during cashout.' });
    } finally {
      updateSlot(slot, { submitting: false });
    }
  };

  const toggleMute = () => {
    const nextMuted = !muted;
    soundEngine.muted = nextMuted;
    setMuted(nextMuted);
    if (!nextMuted && engineAudioEnabled && aviator.phase === 'FLYING') {
      soundEngine.startFlightEngine();
      soundEngine.updateFlightEngine(aviator.multiplier);
    }
  };

  const handleVolumeChange = (nextPct: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextPct)));
    setAudioVolume(clamped);
    soundEngine.setVolume(clamped / 100);
    if (clamped === 0) {
      soundEngine.muted = true;
      setMuted(true);
    } else if (muted) {
      soundEngine.muted = false;
      setMuted(false);
      if (engineAudioEnabled && aviator.phase === 'FLYING') {
        soundEngine.startFlightEngine();
        soundEngine.updateFlightEngine(aviator.multiplier);
      }
    }
  };

  const handleToggleEngineAudio = () => {
    const next = !engineAudioEnabled;
    setEngineAudioEnabled(next);
    soundEngine.setEngineEnabled(next);
    if (next && !muted && aviator.phase === 'FLYING') {
      soundEngine.startFlightEngine();
      soundEngine.updateFlightEngine(aviator.multiplier);
    }
  };

  const toggleFullscreen = () => {
    const el = stageWrapRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().then(() => setFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen?.().then(() => setFullscreen(false)).catch(() => {});
    }
  };

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatDraft.trim();
    if (!text) return;
    onSendChat(text);
    setChatDraft('');
  };

  // Pin player's own bets at the very top of All Bets
  const sortedAllBets = useMemo(() => {
    return [...aviator.bets].sort((a, b) => {
      const aMine = a.uid === activeIdentifier ? 1 : 0;
      const bMine = b.uid === activeIdentifier ? 1 : 0;
      if (aMine !== bMine) return bMine - aMine;
      if (a.status === 'CASHED_OUT' && b.status !== 'CASHED_OUT') return -1;
      if (b.status === 'CASHED_OUT' && a.status !== 'CASHED_OUT') return 1;
      return b.payout - a.payout || b.stake - a.stake;
    });
  }, [aviator.bets, activeIdentifier]);

  const cashedOutCount = useMemo(
    () => aviator.bets.filter((b) => b.status === 'CASHED_OUT').length,
    [aviator.bets],
  );
  const totalWinKes = useMemo(
    () => aviator.bets.reduce((sum, b) => sum + (b.status === 'CASHED_OUT' ? b.payout : 0), 0),
    [aviator.bets],
  );
  const betProgressPct =
    aviator.bets.length > 0 ? Math.min(100, (cashedOutCount / aviator.bets.length) * 100) : 0;

  const topRecords = useMemo(
    () => buildTopRecords(aviator.recentCrashes, topMetric, topPeriod),
    [aviator.recentCrashes, topMetric, topPeriod],
  );

  const visibleSlots: (1 | 2)[] = showSecondPanel ? [1, 2] : [1];

  return (
    <div
      ref={stageWrapRef}
      className="min-h-[calc(100vh-4rem)] bg-[#0E0F12] text-white pb-20 md:pb-6 select-none"
    >
      <div className="max-w-[1480px] mx-auto px-2 sm:px-4 pt-2 space-y-2">
        {/* 1. COMPACT TOP GAME BAR (Brand + Mode + Live Green KES Balance + Controls) */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[#1B1C1D] border border-[#2C2D30]">
          <div className="flex items-center gap-2.5">
            <span className="font-display font-black italic text-xl tracking-tight text-[#E50539]">
              Aviator
            </span>

            <button
              type="button"
              onClick={() => setShowHowToPlay(true)}
              className="px-2.5 py-1 rounded-full bg-[#E69308] hover:bg-[#F5A31A] text-[#0E0F12] text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
            >
              <HelpCircle className="w-3.5 h-3.5" />
              <span>How to play?</span>
            </button>

            <div className="flex items-center p-0.5 rounded-full bg-[#111214] border border-[#2C2D30] text-[11px]">
              <button
                type="button"
                onClick={() => handleSwitchAccountType('DEMO')}
                className={`px-2.5 py-0.5 rounded-full font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  accountType === 'DEMO'
                    ? 'bg-[#D9820B] text-white'
                    : 'text-[#8E939D] hover:text-white'
                }`}
              >
                Fun Mode
              </button>
              <button
                type="button"
                onClick={() => handleSwitchAccountType('SANDBOX_CASH')}
                className={`px-2.5 py-0.5 rounded-full font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  accountType === 'SANDBOX_CASH'
                    ? 'bg-[#28A909] text-white'
                    : 'text-[#8E939D] hover:text-white'
                }`}
              >
                Real
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Vivid Green Balance matching Picture 3 */}
            <div className="flex items-baseline gap-1 px-2.5 py-1 rounded-lg bg-[#111214] border border-[#2C2D30]">
              <span className="font-mono font-bold text-sm sm:text-base text-[#28A909] tabular-nums">
                {activeBalance.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </span>
              <span className="text-[11px] font-semibold text-[#8E939D]">KES</span>
            </div>

            {accountType === 'DEMO' && activeBalance < 500 && (
              <button
                type="button"
                onClick={() => onLocalBalanceChange(50000 - activeBalance, 'DEMO')}
                className="px-2.5 py-1 rounded-full bg-[#D9820B] hover:bg-[#EE9414] text-white text-[11px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer"
                title="Reset Fun Mode credits to 50,000 KES"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Refill</span>
              </button>
            )}

            <button
              type="button"
              onClick={onOpenDeposit}
              className="px-3 py-1 rounded-full bg-[#28A909] hover:bg-[#31C20D] text-white text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
            >
              + Deposit
            </button>

            {accountType === 'SANDBOX_CASH' && (
              <button
                type="button"
                onClick={onOpenWithdraw}
                className="px-3 py-1 rounded-full bg-[#2C2D30] hover:bg-[#3A3C40] border border-white/15 text-white text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
              >
                Withdraw
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowAnalyzerBar((v) => !v)}
              className={`px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 border transition-colors whitespace-nowrap cursor-pointer ${
                showAnalyzerBar
                  ? 'bg-[#38BDF8]/15 border-[#38BDF8]/60 text-[#38BDF8]'
                  : 'bg-[#111214] border-[#2C2D30] text-[#C5CAD3] hover:text-white'
              }`}
              title="Toggle Live Next-Odd Analyzer"
            >
              <BrainCircuit className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Analyzer</span>
            </button>

            <button
              type="button"
              onClick={() => setShowFairModal((v) => !v)}
              className="p-1.5 rounded-full bg-[#111214] border border-[#2C2D30] text-[#28A909] hover:text-white cursor-pointer"
              title="Provably Fair SHA-256 Verification"
              aria-label="Provably Fair Verification"
            >
              <ShieldCheck className="w-4 h-4" />
            </button>

            <div ref={audioMenuRef} className="relative flex items-center">
              <div className="flex items-center rounded-full bg-[#111214] border border-[#2C2D30] overflow-hidden">
                <button
                  type="button"
                  onClick={toggleMute}
                  className={`p-1.5 cursor-pointer transition-colors ${
                    muted || audioVolume === 0
                      ? 'text-[#E50539] hover:text-white'
                      : 'text-[#28A909] hover:text-white'
                  }`}
                  title={muted ? 'Unmute audio' : 'Mute audio'}
                  aria-label="Toggle Sound"
                >
                  {muted || audioVolume === 0 ? (
                    <VolumeX className="w-4 h-4" />
                  ) : audioVolume < 50 ? (
                    <Volume1 className="w-4 h-4" />
                  ) : (
                    <Volume2 className="w-4 h-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setShowAudioMenu((v) => !v)}
                  className={`px-1.5 py-1.5 border-l border-[#2C2D30] cursor-pointer transition-colors ${
                    showAudioMenu ? 'text-white bg-[#23252A]' : 'text-[#8E939D] hover:text-white'
                  }`}
                  title="Audio Mixer & Sound Effects"
                  aria-label="Audio Settings"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                </button>
              </div>

              {showAudioMenu && (
                <div className="absolute right-0 top-full mt-2 w-64 rounded-xl bg-[#181A1F] border border-[#2C2D30] shadow-2xl p-3.5 z-50 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white tracking-wide uppercase">
                      Cockpit Audio
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAudioMenu(false)}
                      className="text-[#8E939D] hover:text-white cursor-pointer"
                      aria-label="Close Audio Settings"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[#9CA3AF]">Master Volume</span>
                      <span className="font-mono font-bold text-white tabular-nums">
                        {muted ? 'MUTED' : `${audioVolume}%`}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={muted ? 0 : audioVolume}
                      onChange={(e) => handleVolumeChange(Number(e.target.value))}
                      className="w-full accent-[#E50539] cursor-pointer h-1.5 rounded-lg bg-[#2C2D30]"
                    />
                  </div>

                  <div className="flex items-center justify-between pt-1 border-t border-[#2C2D30]">
                    <div>
                      <p className="text-xs font-semibold text-white">Flight Engine Hum</p>
                      <p className="text-[10px] text-[#8E939D]">Pitch rises with multiplier</p>
                    </div>
                    <button
                      type="button"
                      onClick={handleToggleEngineAudio}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors cursor-pointer ${
                        engineAudioEnabled
                          ? 'bg-[#28A909] text-white'
                          : 'bg-[#2C2D30] text-[#9CA3AF]'
                      }`}
                    >
                      {engineAudioEnabled ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  <div className="pt-2 border-t border-[#2C2D30] space-y-1.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-[#8E939D]">
                      Preview SFX
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          soundEngine.playTakeoff();
                          if (aviator.phase !== 'FLYING') {
                            setTimeout(() => soundEngine.stopFlightEngine(false), 750);
                          }
                        }}
                        className="px-2 py-1.5 rounded-lg bg-[#111214] hover:bg-[#23252A] border border-[#2C2D30] text-[11px] font-semibold text-[#D1D5DB] cursor-pointer"
                      >
                        Takeoff
                      </button>
                      <button
                        type="button"
                        onClick={() => soundEngine.playMultiplierTick(5.0, true)}
                        className="px-2 py-1.5 rounded-lg bg-[#111214] hover:bg-[#23252A] border border-[#2C2D30] text-[11px] font-semibold text-[#D1D5DB] cursor-pointer"
                      >
                        Milestone
                      </button>
                      <button
                        type="button"
                        onClick={() => soundEngine.playCashout(5.5)}
                        className="px-2 py-1.5 rounded-lg bg-[#111214] hover:bg-[#23252A] border border-[#2C2D30] text-[11px] font-semibold text-[#28A909] cursor-pointer"
                      >
                        Cash Out
                      </button>
                      <button
                        type="button"
                        onClick={() => soundEngine.playCrash(3.2)}
                        className="px-2 py-1.5 rounded-lg bg-[#111214] hover:bg-[#23252A] border border-[#2C2D30] text-[11px] font-semibold text-[#E50539] cursor-pointer"
                      >
                        Crash
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setSidebarTab(sidebarTab === 'chat' ? 'all' : 'chat')}
              className={`p-1.5 rounded-full bg-[#111214] border border-[#2C2D30] cursor-pointer ${
                sidebarTab === 'chat' ? 'text-[#E50539]' : 'text-[#8E939D] hover:text-white'
              }`}
              title="Toggle Live Chat"
              aria-label="Toggle Live Chat"
            >
              <MessageSquare className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              className="p-1.5 rounded-full bg-[#111214] border border-[#2C2D30] text-[#8E939D] hover:text-white cursor-pointer"
              title="Toggle Fullscreen"
              aria-label="Toggle Fullscreen"
            >
              {fullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Provably Fair Verification Bar */}
        {showFairModal && (
          <div className="p-3.5 rounded-xl bg-[#1B1C1D] border border-[#28A909]/40 text-xs text-[#C5CAD3] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="font-bold text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#28A909]" />
                <span>Provably Fair Game · Round #{aviator.roundNumber}</span>
              </div>
              <div className="font-mono text-[11px] text-[#8E939D] break-all">
                SHA-256 Server Seed Hash: {aviator.serverSeedHash}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowFairModal(false)}
              className="text-xs font-semibold text-[#E50539] hover:text-white self-start sm:self-center cursor-pointer"
            >
              Close
            </button>
          </div>
        )}

        {/* Inline Notice / Insufficient Funds Action Banner */}
        {notice && (
          <div
            className={`px-3.5 py-2 rounded-xl text-xs font-medium flex flex-wrap items-center justify-between gap-2 border ${
              notice.type === 'ok'
                ? 'bg-[#123405]/70 border-[#427F00] text-white'
                : 'bg-[#E50539]/15 border-[#E50539]/50 text-white'
            }`}
          >
            <span>{notice.text}</span>
            <div className="flex items-center gap-2">
              {notice.action === 'deposit' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setNotice(null);
                      onOpenDeposit();
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#28A909] hover:bg-[#31C20D] text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
                  >
                    Deposit M-PESA
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountType('DEMO');
                      setNotice(null);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#D9820B] hover:bg-[#EE9414] text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
                  >
                    Play Fun Mode
                  </button>
                </>
              )}
              {notice.action === 'demo' && (
                <button
                  type="button"
                  onClick={() => {
                    onLocalBalanceChange(50000 - activeBalance, 'DEMO');
                    setNotice(null);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-[#D9820B] hover:bg-[#EE9414] text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
                >
                  Refill 50,000 KES
                </button>
              )}
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-white/70 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* 2. MAIN 2-COLUMN LAYOUT MATCHING PICTURES 2 & 3 */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-start">
          {/* LEFT SIDEBAR: All Bets | Previous | Top (plus Chat toggle from top bar) */}
          <aside className="lg:col-span-4 xl:col-span-3 rounded-2xl bg-[#1B1C1D] border border-[#2C2D30] overflow-hidden flex flex-col h-[540px] lg:h-[676px] order-2 lg:order-1">
            {/* 3-Tab Segmented Switch matching Pictures 2 & 3 */}
            <div className="p-2 bg-[#141516] border-b border-[#242528]">
              <div className="grid grid-cols-3 gap-1 p-0.5 rounded-full bg-[#0E0F12]">
                {(
                  [
                    { id: 'all', label: 'All Bets' },
                    { id: 'previous', label: 'Previous' },
                    { id: 'top', label: 'Top' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSidebarTab(tab.id)}
                    className={`py-1.5 text-[11px] font-semibold rounded-full transition-colors cursor-pointer whitespace-nowrap ${
                      sidebarTab === tab.id
                        ? 'bg-[#2C2D30] text-white'
                        : 'text-[#8E939D] hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* ALL BETS VIEW (Picture 2) */}
            {sidebarTab === 'all' && (
              <>
                <div className="px-3 py-2.5 border-b border-[#242528] bg-[#161719] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {/* 3 Overlapping Player Avatars matching Picture 2 */}
                      <div className="flex -space-x-1.5">
                        {['D', 'K', 'M'].map((letter, idx) => (
                          <span
                            key={letter}
                            className={`w-6 h-6 rounded-full border-2 border-[#161719] text-[10px] font-bold text-white flex items-center justify-center ${AVATAR_PALETTE[idx]}`}
                          >
                            {letter}
                          </span>
                        ))}
                      </div>
                      <div className="text-[11px] font-mono tabular-nums">
                        <span className="text-white font-bold">
                          {cashedOutCount}/{aviator.bets.length}
                        </span>{' '}
                        <span className="text-[#8E939D]">Bets</span>
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="font-mono font-bold text-sm text-white tabular-nums leading-none">
                        {totalWinKes.toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </div>
                      <div className="text-[10px] text-[#8E939D] mt-0.5">Total win KES</div>
                    </div>
                  </div>

                  {/* Cashed-out green progress meter matching Picture 2 */}
                  <div className="w-full h-1 bg-[#24262B] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#28A909] transition-all duration-300 rounded-full"
                      style={{ width: `${betProgressPct}%` }}
                    />
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto px-2 py-1.5 space-y-1">
                  <div className="grid grid-cols-12 px-2 py-1 text-[10px] font-semibold text-[#8E939D] sticky top-0 bg-[#1B1C1D]">
                    <span className="col-span-4">Player</span>
                    <span className="col-span-3 text-right">Bet KES</span>
                    <span className="col-span-2 text-center">X</span>
                    <span className="col-span-3 text-right">Win KES</span>
                  </div>

                  {sortedAllBets.length === 0 ? (
                    <div className="py-12 px-4 text-center text-xs text-[#8E939D]">
                      Waiting for bets on Round #{aviator.roundNumber}...
                    </div>
                  ) : (
                    sortedAllBets.map((bet) => {
                      const isWin = bet.status === 'CASHED_OUT';
                      const isMine = bet.uid === activeIdentifier;
                      const tier = bet.cashoutMultiplier
                        ? getTierColor(bet.cashoutMultiplier)
                        : null;
                      return (
                        <div
                          key={bet.betId}
                          className={`grid grid-cols-12 items-center px-2 py-1.5 rounded-lg text-[11px] font-mono tabular-nums border transition-colors ${
                            isWin
                              ? 'bg-[#123405]/70 border-[#427F00]/80'
                              : isMine
                                ? 'bg-[#1E222B] border-[#38BDF8]/40'
                                : 'bg-[#141516] border-transparent'
                          }`}
                        >
                          <div className="col-span-4 flex items-center gap-1.5 min-w-0 font-sans">
                            <span
                              className={`w-5 h-5 rounded-full text-[9px] font-bold text-white flex items-center justify-center shrink-0 ${
                                isMine ? 'bg-[#E50539]' : getAvatarBg(bet.displayName)
                              }`}
                            >
                              {bet.displayName.charAt(0).toUpperCase()}
                            </span>
                            <span
                              className={`truncate ${isMine ? 'text-white font-semibold' : 'text-[#C5CAD3]'}`}
                            >
                              {isMine ? 'You' : bet.displayName}
                            </span>
                          </div>
                          <span className="col-span-3 text-right text-white">
                            {bet.stake.toFixed(2)}
                          </span>
                          <div className="col-span-2 flex justify-center">
                            {bet.cashoutMultiplier && tier ? (
                              <span className={`text-[10px] font-bold ${tier.text}`}>
                                {bet.cashoutMultiplier.toFixed(2)}x
                              </span>
                            ) : (
                              <span className="text-[#525866]">—</span>
                            )}
                          </div>
                          <span
                            className={`col-span-3 text-right font-bold ${
                              isWin ? 'text-white' : 'text-[#525866]'
                            }`}
                          >
                            {bet.payout > 0 ? bet.payout.toFixed(2) : ''}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {/* PREVIOUS ROUND VIEW */}
            {sidebarTab === 'previous' && (
              <>
                <div className="px-3 py-3 border-b border-[#242528] bg-[#161719] text-center space-y-1">
                  <div className="text-[11px] text-[#8E939D] font-medium">Round Result</div>
                  <div
                    className={`font-mono font-black text-xl tabular-nums ${
                      getTierColor(
                        previousRoundCache.crashMultiplier ||
                          aviator.recentCrashes[0]?.crashMultiplier ||
                          1.0,
                      ).text
                    }`}
                  >
                    {(
                      previousRoundCache.crashMultiplier ||
                      aviator.recentCrashes[0]?.crashMultiplier ||
                      1.0
                    ).toFixed(2)}
                    x
                  </div>
                </div>
                <div className="flex-1 overflow-y-auto px-2 py-1.5 space-y-1">
                  <div className="grid grid-cols-12 px-2 py-1 text-[10px] font-semibold text-[#8E939D] sticky top-0 bg-[#1B1C1D]">
                    <span className="col-span-4">Player</span>
                    <span className="col-span-3 text-right">Bet KES</span>
                    <span className="col-span-2 text-center">X</span>
                    <span className="col-span-3 text-right">Win KES</span>
                  </div>
                  {previousRoundCache.bets.length === 0 ? (
                    <div className="py-12 px-4 text-center text-xs text-[#8E939D]">
                      Previous round results will appear right after the current flight finishes.
                    </div>
                  ) : (
                    previousRoundCache.bets.map((bet) => {
                      const isWin = bet.status === 'CASHED_OUT';
                      const tier = bet.cashoutMultiplier
                        ? getTierColor(bet.cashoutMultiplier)
                        : null;
                      return (
                        <div
                          key={`prev-${bet.betId}`}
                          className={`grid grid-cols-12 items-center px-2 py-1.5 rounded-lg text-[11px] font-mono tabular-nums border ${
                            isWin
                              ? 'bg-[#123405]/65 border-[#427F00]/75'
                              : 'bg-[#141516] border-transparent'
                          }`}
                        >
                          <div className="col-span-4 flex items-center gap-1.5 min-w-0 font-sans">
                            <span
                              className={`w-5 h-5 rounded-full text-[9px] font-bold text-white flex items-center justify-center shrink-0 ${getAvatarBg(bet.displayName)}`}
                            >
                              {bet.displayName.charAt(0).toUpperCase()}
                            </span>
                            <span className="text-[#C5CAD3] truncate">
                              {bet.uid === activeIdentifier ? 'You' : bet.displayName}
                            </span>
                          </div>
                          <span className="col-span-3 text-right text-white">
                            {bet.stake.toFixed(2)}
                          </span>
                          <div className="col-span-2 flex justify-center">
                            {bet.cashoutMultiplier && tier ? (
                              <span className={`text-[10px] font-bold ${tier.text}`}>
                                {bet.cashoutMultiplier.toFixed(2)}x
                              </span>
                            ) : (
                              <span className="text-[#525866]">—</span>
                            )}
                          </div>
                          <span
                            className={`col-span-3 text-right font-bold ${
                              isWin ? 'text-white' : 'text-[#525866]'
                            }`}
                          >
                            {bet.payout > 0 ? bet.payout.toFixed(2) : ''}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {/* TOP WINS VIEW (Exact Match to Picture 3: X / Win / Rounds + Day / Month / Year + Cards) */}
            {sidebarTab === 'top' && (
              <div className="flex-1 flex flex-col min-h-0">
                <div className="px-2.5 pt-2.5 pb-2 space-y-2 border-b border-[#242528] bg-[#161719]">
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[#0E0F12]">
                    {(
                      [
                        { id: 'x', label: 'X' },
                        { id: 'win', label: 'Win' },
                        { id: 'rounds', label: 'Rounds' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setTopMetric(m.id)}
                        className={`py-1.5 text-[11px] font-semibold rounded-md transition-colors cursor-pointer ${
                          topMetric === m.id
                            ? 'bg-[#2C2D30] text-white'
                            : 'text-[#8E939D] hover:text-white'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[#0E0F12]">
                    {(
                      [
                        { id: 'day', label: 'Day' },
                        { id: 'month', label: 'Month' },
                        { id: 'year', label: 'Year' },
                      ] as const
                    ).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setTopPeriod(p.id)}
                        className={`py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer ${
                          topPeriod === p.id
                            ? 'bg-[#2C2D30] text-white'
                            : 'text-[#8E939D] hover:text-white'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-2 space-y-2">
                  {topRecords.map((rec) => {
                    const resTier = getTierColor(rec.resultMult);
                    const maxTier = getTierColor(rec.roundMax);
                    return (
                      <div
                        key={rec.id}
                        className="p-2.5 rounded-xl bg-[#111214] border border-[#24262B] space-y-2"
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-7 h-7 rounded-full text-[10px] font-bold text-white flex items-center justify-center ${rec.avatarBg}`}
                            >
                              {rec.initials}
                            </span>
                            <div>
                              <div className="text-xs font-semibold text-white leading-tight">
                                {rec.handle}
                              </div>
                              <div className="text-[10px] text-[#8E939D] font-mono tabular-nums">
                                {rec.date}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setShowFairModal(true)}
                            className="p-1.5 rounded-full bg-[#1C1E22] border border-[#2C2D30] text-[#8E939D] hover:text-[#28A909] cursor-pointer"
                            title="Verify Provably Fair Round"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums pt-1 border-t border-[#1F2126]">
                          <div className="flex items-center justify-between">
                            <span className="text-[#8E939D] font-sans">Bet KES</span>
                            <span className="text-white font-semibold">
                              {rec.betKes.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-[#8E939D] font-sans">Result</span>
                            <span className={`font-bold ${resTier.text}`}>
                              {rec.resultMult.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                              })}
                              x
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-[#8E939D] font-sans">Win KES</span>
                            <span className="text-white font-bold">
                              {rec.winKes.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-[#8E939D] font-sans">Round max.</span>
                            <span className={`font-bold ${maxTier.text}`}>
                              {rec.roundMax.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              x
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* LIVE CHAT VIEW */}
            {sidebarTab === 'chat' && (
              <div className="flex-1 flex flex-col min-h-0">
                <div className="px-3 py-2 border-b border-[#242528] bg-[#161719] flex items-center justify-between text-xs">
                  <span className="font-bold text-white">Live Flight Chat</span>
                  <button
                    type="button"
                    onClick={() => setSidebarTab('all')}
                    className="text-[11px] text-[#8E939D] hover:text-white cursor-pointer"
                  >
                    Back to Bets
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                  {aviator.chatMessages.map((msg) => (
                    <div key={msg.id} className="text-xs space-y-0.5">
                      <div className="flex items-center justify-between text-[10px] text-[#8E939D]">
                        <span className="font-bold text-[#C5CAD3]">{msg.displayName}</span>
                        <span>
                          {new Date(msg.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="text-[#E2E6EE] leading-relaxed">{msg.text}</p>
                    </div>
                  ))}
                </div>
                <form
                  onSubmit={handleChatSubmit}
                  className="p-2 border-t border-[#242528] flex gap-2 bg-[#141516]"
                >
                  <input
                    type="text"
                    value={chatDraft}
                    onChange={(e) => setChatDraft(e.target.value)}
                    placeholder="Say something..."
                    maxLength={160}
                    className="flex-1 px-3 py-1.5 text-xs bg-[#0E0F12] border border-[#2C2D30] rounded-full text-white focus:outline-none focus:border-[#E50539]"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 bg-[#E50539] hover:bg-[#FF1C4F] text-white rounded-full cursor-pointer"
                    aria-label="Send message"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </form>
              </div>
            )}

            {/* Provably Fair Footer */}
            <div className="px-3 py-2 border-t border-[#242528] bg-[#141516] flex items-center justify-between text-[10px] text-[#8E939D]">
              <button
                type="button"
                onClick={() => setShowFairModal(true)}
                className="flex items-center gap-1.5 hover:text-white cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#28A909]" />
                <span>Provably Fair Game</span>
              </button>
              <span className="font-mono tabular-nums text-[#C5CAD3]">AVIATOR X</span>
            </div>
          </aside>

          {/* RIGHT MAIN COLUMN: Clean History Strip + Stage (with FUN MODE bar) + Dual Bet Panels */}
          <div className="lg:col-span-8 xl:col-span-9 space-y-2.5 order-1 lg:order-2">
            {/* MULTIPLIER HISTORY RIBBON (Clean colored odds matching Pictures 2 & 3) */}
            <div className="relative flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-[#141516] border border-[#242528]">
              <div className="flex-1 flex items-center gap-2.5 overflow-x-auto no-scrollbar">
                {aviator.recentCrashes.slice(0, 26).map((item) => {
                  const tier = getTierColor(item.crashMultiplier);
                  return (
                    <span
                      key={`${item.roundNumber}-${item.crashedAt}`}
                      className={`text-xs font-mono font-bold tabular-nums whitespace-nowrap shrink-0 ${tier.text}`}
                      title={`Round #${item.roundNumber}`}
                    >
                      {item.crashMultiplier.toFixed(2)}x
                    </span>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setShowHistoryPopover((v) => !v)}
                className="px-2 py-0.5 rounded-full bg-[#24262B] hover:bg-[#32353C] border border-white/10 text-[#C5CAD3] flex items-center shrink-0 cursor-pointer"
                title="Round History"
                aria-label="Round History"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {showHistoryPopover && (
                <div className="absolute right-0 top-full mt-1.5 z-30 w-full max-w-md p-3 rounded-xl bg-[#1B1C1D] border border-[#383A40] shadow-2xl space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-bold text-white">
                    <span>ROUND HISTORY</span>
                    <button
                      type="button"
                      onClick={() => setShowHistoryPopover(false)}
                      className="text-[#8E939D] hover:text-white cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {aviator.recentCrashes.slice(0, 30).map((item) => {
                      const tier = getTierColor(item.crashMultiplier);
                      return (
                        <span
                          key={`pop-${item.roundNumber}-${item.crashedAt}`}
                          className={`px-2 py-0.5 rounded-md bg-[#111214] border border-white/5 text-[11px] font-mono font-bold tabular-nums ${tier.text}`}
                        >
                          {item.crashMultiplier.toFixed(2)}x
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* OPTIONAL LIVE ODD ANALYZER SIGNAL STRIP */}
            {showAnalyzerBar && liveSignal && (
              <div className="px-3.5 py-2 rounded-xl bg-[#141929] border border-[#38BDF8]/35 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="flex items-center gap-1.5 font-bold text-[#38BDF8]">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Next Odd Signal (#{liveSignal.roundTarget}):</span>
                  </span>
                  <span className="font-mono font-black text-sm text-white tabular-nums">
                    {liveSignal.estimatedOdd.toFixed(2)}x
                  </span>
                  <span className="text-[#9299A6] font-mono tabular-nums">
                    Band {liveSignal.oddRange}
                  </span>
                  <span className="text-[#28A909] font-mono font-bold tabular-nums">
                    Safe Exit {liveSignal.safeCashout.toFixed(2)}x
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      updateSlot(1, {
                        mode: 'AUTO',
                        autoCashoutEnabled: true,
                        autoCashoutAt: liveSignal.safeCashout.toFixed(2),
                      });
                      setNotice({
                        type: 'ok',
                        text: `Applied ${liveSignal.safeCashout.toFixed(2)}x safe exit to Panel 1 Auto Cash Out.`,
                      });
                    }}
                    className="px-2.5 py-1 rounded-full bg-[#28A909]/20 hover:bg-[#28A909]/35 border border-[#28A909]/50 text-[#86EFAC] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Apply {liveSignal.safeCashout.toFixed(2)}x Auto
                  </button>
                  <button
                    type="button"
                    onClick={onOpenAnalyzer}
                    className="px-2.5 py-1 rounded-full bg-[#38BDF8]/15 hover:bg-[#38BDF8]/25 border border-[#38BDF8]/40 text-[#38BDF8] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Full Analyzer →
                  </button>
                </div>
              </div>
            )}

            {/* MAIN FLIGHT STAGE (With Authentic Gold FUN MODE Top Strip & Bottom-Right Players Pill) */}
            <div className="rounded-2xl overflow-hidden border border-[#2C2D30] bg-[#08090B]">
              {/* Top Mode Banner Strip matching Pictures 2 & 3 */}
              <div
                className={`w-full py-1 text-center text-xs font-extrabold tracking-widest uppercase ${
                  accountType === 'DEMO'
                    ? 'bg-[#C98109] text-white'
                    : 'bg-[#1D7A07] text-white'
                }`}
              >
                {accountType === 'DEMO' ? 'FUN MODE' : 'REAL KES MODE'}
              </div>

              <div className="relative h-[330px] sm:h-[410px] bg-[#08090B]">
                <AviatorFlightCanvas
                  phase={aviator.phase}
                  multiplier={aviator.multiplier}
                  countdownMs={aviator.countdownMs}
                />

                {/* Green Cashout Win Toast */}
                {winBanner && (
                  <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-full bg-[#123405]/95 border border-[#56D936] shadow-[0_0_24px_rgba(40,169,9,0.5)] flex items-center gap-3 text-xs whitespace-nowrap">
                    <Trophy className="w-4 h-4 text-[#86EFAC]" />
                    <span className="text-[#D1FAE5]">
                      You have cashed out!{' '}
                      <strong className="font-mono text-white">
                        {winBanner.mult.toFixed(2)}x
                      </strong>
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-[#28A909] text-white font-mono font-bold tabular-nums">
                      Win {winBanner.payout.toFixed(2)} KES
                    </span>
                  </div>
                )}

                {/* Center Live Multiplier / Countdown Progress / Flew Away */}
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center pointer-events-none px-4 text-center">
                  {aviator.phase === 'BETTING' && (
                    <div className="space-y-3 flex flex-col items-center">
                      <div className="flex items-center gap-2.5">
                        <span className="font-display font-black italic text-3xl sm:text-4xl tracking-tight text-[#E50539]">
                          AVIATOR X
                        </span>
                      </div>

                      <div className="text-xs sm:text-sm font-bold tracking-widest uppercase text-white/90">
                        WAITING FOR NEXT ROUND
                      </div>

                      {/* Sleek Crimson Progress Bar matching Picture 3 */}
                      <div className="w-56 h-1.5 bg-[#2A2C32] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#E50539] transition-all duration-100 rounded-full"
                          style={{
                            width: `${Math.max(0, Math.min(100, (aviator.countdownMs / 5000) * 100))}%`,
                          }}
                        />
                      </div>

                      {/* Official Provably Fair Seal matching Picture 3 */}
                      <div className="mt-1 px-4 py-2 rounded-xl bg-[#101812]/90 border border-[#28A909]/45 flex flex-col items-center gap-1">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-[#86EFAC]">
                          <ShieldCheck className="w-4 h-4 text-[#28A909]" />
                          <span>Provably Fair · Official Engine</span>
                        </div>
                        <span className="text-[10px] font-mono text-[#8E939D] tabular-nums">
                          Round #{aviator.roundNumber} · Takeoff in{' '}
                          {(aviator.countdownMs / 1000).toFixed(1)}s
                        </span>
                      </div>
                    </div>
                  )}

                  {aviator.phase === 'FLYING' && (
                    <div
                      className="font-display font-black tracking-tight text-white tabular-nums drop-shadow-[0_4px_24px_rgba(0,0,0,0.85)]"
                      style={{ fontSize: 'clamp(3.75rem, 8.5vw, 5.75rem)' }}
                    >
                      {aviator.multiplier.toFixed(2)}x
                    </div>
                  )}

                  {aviator.phase === 'CRASHED' && (
                    <div className="space-y-1">
                      <div className="font-display font-bold text-xl sm:text-2xl tracking-wider uppercase text-white">
                        FLEW AWAY!
                      </div>
                      <div
                        className="font-display font-black text-[#E50539] tabular-nums drop-shadow-[0_0_24px_rgba(229,5,57,0.5)]"
                        style={{ fontSize: 'clamp(3.4rem, 7.5vw, 5.25rem)' }}
                      >
                        {aviator.multiplier.toFixed(2)}x
                      </div>
                    </div>
                  )}
                </div>

                {/* Bottom-Right Live Online Players Pill matching Pictures 2 & 3 */}
                <div className="absolute bottom-3 right-3 z-10 flex items-center gap-2 px-2.5 py-1 rounded-full bg-[#111214]/90 border border-[#2C2D30]">
                  <div className="flex -space-x-1.5">
                    {['A', 'J', 'S'].map((l, idx) => (
                      <span
                        key={l}
                        className={`w-5 h-5 rounded-full border border-[#111214] text-[9px] font-bold text-white flex items-center justify-center ${AVATAR_PALETTE[(idx + 2) % AVATAR_PALETTE.length]}`}
                      >
                        {l}
                      </span>
                    ))}
                  </div>
                  <span className="font-mono text-xs font-bold text-white tabular-nums">
                    {aviator.connectedClients}
                  </span>
                </div>
              </div>
            </div>

            {/* DUAL BET PANELS (SLOT 1 & SLOT 2) — FIXED & MATCHING PICTURES 1, 2 & 3 */}
            <div
              className={`grid grid-cols-1 ${
                showSecondPanel ? 'md:grid-cols-2' : 'md:grid-cols-1 max-w-xl mx-auto'
              } gap-2.5`}
            >
              {visibleSlots.map((slotNum) => {
                const cfg = slots[slotNum];
                const myBet = getMyBetForSlot(slotNum);
                const canCashout =
                  aviator.phase === 'FLYING' && myBet && myBet.status === 'ACTIVE';
                const canCancelActiveBet =
                  aviator.phase === 'BETTING' && myBet && myBet.status === 'ACTIVE';
                const controlsLocked = Boolean(canCashout || canCancelActiveBet);
                const liveWin = myBet ? myBet.stake * aviator.multiplier : 0;

                const stepAmount = cfg.stake >= 1000 ? 100 : cfg.stake >= 100 ? 10 : 5;

                return (
                  <div
                    key={slotNum}
                    className="relative p-3.5 rounded-2xl bg-[#1B1C1D] border border-[#2C2D30] space-y-3"
                  >
                    {/* Top-Center Bet | Auto Segmented Toggle + Panel 2 Collapse/Expand Icon */}
                    <div className="relative flex items-center justify-center">
                      <div className="inline-grid grid-cols-2 p-0.5 rounded-full bg-[#111214] border border-[#2C2D30] w-52">
                        <button
                          type="button"
                          onClick={() => updateSlot(slotNum, { mode: 'BET' })}
                          className={`py-1 text-xs font-semibold rounded-full transition-colors cursor-pointer ${
                            cfg.mode === 'BET'
                              ? 'bg-[#2C2D30] text-white'
                              : 'text-[#8E939D] hover:text-white'
                          }`}
                        >
                          Bet
                        </button>
                        <button
                          type="button"
                          onClick={() => updateSlot(slotNum, { mode: 'AUTO' })}
                          className={`py-1 text-xs font-semibold rounded-full transition-colors cursor-pointer ${
                            cfg.mode === 'AUTO'
                              ? 'bg-[#2C2D30] text-white'
                              : 'text-[#8E939D] hover:text-white'
                          }`}
                        >
                          Auto
                        </button>
                      </div>

                      {slotNum === 2 && (
                        <button
                          type="button"
                          onClick={() => setShowSecondPanel(false)}
                          className="absolute right-0 p-1 rounded-md bg-[#141516] border border-[#2C2D30] text-[#8E939D] hover:text-white cursor-pointer"
                          title="Hide second bet panel"
                          aria-label="Hide second bet panel"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                      )}

                      {slotNum === 1 && !showSecondPanel && (
                        <button
                          type="button"
                          onClick={() => setShowSecondPanel(true)}
                          className="absolute right-0 p-1 rounded-md bg-[#141516] border border-[#2C2D30] text-[#8E939D] hover:text-white cursor-pointer"
                          title="Add second bet panel"
                          aria-label="Add second bet panel"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Left: Stake Stepper + 2x2 Presets | Right: Giant Green Bet / Red Cancel / Orange Cash Out */}
                    <div className="grid grid-cols-12 gap-2.5 items-stretch">
                      <div className="col-span-5 space-y-2">
                        {/* Rounded Pill Stake Stepper matching Pictures 2 & 3 */}
                        <div
                          className={`flex items-center bg-[#0B0C0E] border border-[#323438] rounded-full px-1.5 py-1 ${
                            controlsLocked ? 'opacity-60' : ''
                          }`}
                        >
                          <button
                            type="button"
                            disabled={controlsLocked}
                            onClick={() => setSlotStake(slotNum, cfg.stake - stepAmount)}
                            className="w-6 h-6 rounded-full border border-[#3E4148] text-sm font-bold text-[#C5CAD3] hover:text-white hover:border-white/40 disabled:cursor-not-allowed flex items-center justify-center shrink-0 cursor-pointer"
                            aria-label="Decrease stake"
                          >
                            −
                          </button>
                          <input
                            type="text"
                            inputMode="decimal"
                            disabled={controlsLocked}
                            value={cfg.stakeInput}
                            onChange={(e) => {
                              const raw = e.target.value.replace(/[^0-9.]/g, '');
                              const num = Number(raw);
                              updateSlot(slotNum, {
                                stakeInput: raw,
                                stake:
                                  Number.isFinite(num) && num >= 10
                                    ? Math.min(50000, Number(num.toFixed(2)))
                                    : cfg.stake,
                              });
                            }}
                            onBlur={() => {
                              const num = Number(cfg.stakeInput);
                              setSlotStake(slotNum, Number.isFinite(num) ? num : 10);
                            }}
                            className="w-full text-center bg-transparent text-sm font-mono font-bold text-white tabular-nums focus:outline-none disabled:cursor-not-allowed"
                            aria-label={`Panel ${slotNum} stake in KES`}
                          />
                          <button
                            type="button"
                            disabled={controlsLocked}
                            onClick={() => setSlotStake(slotNum, cfg.stake + stepAmount)}
                            className="w-6 h-6 rounded-full border border-[#3E4148] text-sm font-bold text-[#C5CAD3] hover:text-white hover:border-white/40 disabled:cursor-not-allowed flex items-center justify-center shrink-0 cursor-pointer"
                            aria-label="Increase stake"
                          >
                            +
                          </button>
                        </div>

                        {/* Exact 2x2 Quick KES Presets from Pictures 2 & 3: 100, 200, 500, 10,000 */}
                        <div className="grid grid-cols-2 gap-1.5">
                          {KES_PRESETS.map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              disabled={controlsLocked}
                              onClick={() => setSlotStake(slotNum, preset)}
                              className={`py-1 text-xs font-mono font-semibold tabular-nums rounded-full border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                cfg.stake === preset
                                  ? 'bg-[#282B30] border-[#4A4E57] text-white'
                                  : 'bg-[#141516] hover:bg-[#26282C] border-[#2C2D30] text-[#C5CAD3] hover:text-white'
                              }`}
                            >
                              {preset.toLocaleString()}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Giant Tactile Action Button */}
                      <div className="col-span-7 flex">
                        {canCashout ? (
                          <button
                            type="button"
                            disabled={cfg.submitting}
                            onClick={() => handleCashOut(slotNum)}
                            className="w-full min-h-[82px] rounded-2xl bg-gradient-to-b from-[#DF8B14] to-[#C26E04] hover:brightness-110 active:scale-[0.99] border-2 border-[#FFB84D] shadow-[0_4px_20px_rgba(229,138,10,0.45)] text-white font-display font-bold transition-all flex flex-col items-center justify-center px-3 py-2 cursor-pointer"
                          >
                            <span className="text-base font-bold leading-tight">Cash Out</span>
                            <span className="font-mono text-xl font-black tabular-nums leading-tight mt-0.5">
                              {liveWin.toFixed(2)}{' '}
                              <span className="text-sm font-bold">KES</span>
                            </span>
                          </button>
                        ) : canCancelActiveBet ? (
                          <button
                            type="button"
                            disabled={cfg.submitting}
                            onClick={() => handleCancelBet(slotNum)}
                            className="w-full min-h-[82px] rounded-2xl bg-gradient-to-b from-[#DC0621] to-[#AE0217] hover:brightness-110 active:scale-[0.99] border-2 border-[#FF5A6E] shadow-[0_4px_20px_rgba(220,6,33,0.4)] text-white font-display font-bold transition-all flex flex-col items-center justify-center px-3 py-2 cursor-pointer"
                          >
                            <span className="text-lg font-bold uppercase tracking-wide leading-tight">
                              Cancel
                            </span>
                            <span className="text-[11px] text-white/85 font-mono tabular-nums mt-0.5">
                              Bet placed · {myBet.stake.toFixed(2)} KES
                            </span>
                          </button>
                        ) : cfg.queuedNextRound ? (
                          <button
                            type="button"
                            onClick={() => handleCancelBet(slotNum)}
                            className="w-full min-h-[82px] rounded-2xl bg-gradient-to-b from-[#DC0621] to-[#AE0217] hover:brightness-110 active:scale-[0.99] border-2 border-[#FF5A6E] shadow-[0_4px_20px_rgba(220,6,33,0.4)] text-white font-display font-bold transition-all flex flex-col items-center justify-center px-3 py-2 cursor-pointer"
                          >
                            <span className="text-lg font-bold uppercase tracking-wide leading-tight">
                              Cancel
                            </span>
                            <span className="text-[11px] text-white/85 font-sans font-medium mt-0.5">
                              Waiting for next round
                            </span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={cfg.submitting}
                            onClick={() => handlePlaceBet(slotNum)}
                            className="w-full min-h-[82px] rounded-2xl bg-gradient-to-b from-[#2EB80C] to-[#228B08] hover:brightness-110 active:scale-[0.99] border-2 border-[#5EE53D] shadow-[0_4px_20px_rgba(40,169,9,0.4)] text-white font-display font-bold transition-all flex flex-col items-center justify-center px-3 py-2 cursor-pointer"
                          >
                            <span className="text-base font-bold leading-tight">Bet</span>
                            <span className="font-mono text-xl font-black tabular-nums leading-tight mt-0.5">
                              {cfg.stake.toFixed(2)}{' '}
                              <span className="text-sm font-bold">KES</span>
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Auto Bet & Auto Cash Out Controls */}
                    {cfg.mode === 'AUTO' && (
                      <div className="pt-2.5 border-t border-[#2C2D30] flex flex-wrap items-center justify-between gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() =>
                            updateSlot(slotNum, { autoBetEnabled: !cfg.autoBetEnabled })
                          }
                          className="flex items-center gap-2 text-[#C5CAD3] hover:text-white cursor-pointer"
                        >
                          <span
                            className={`w-9 h-5 rounded-full p-0.5 transition-colors flex items-center ${
                              cfg.autoBetEnabled ? 'bg-[#28A909]' : 'bg-[#2C2D30]'
                            }`}
                          >
                            <span
                              className={`w-4 h-4 rounded-full bg-white transition-transform ${
                                cfg.autoBetEnabled ? 'translate-x-4' : 'translate-x-0'
                              }`}
                            />
                          </span>
                          <span className="font-medium">Auto Bet</span>
                        </button>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              updateSlot(slotNum, {
                                autoCashoutEnabled: !cfg.autoCashoutEnabled,
                              })
                            }
                            className="flex items-center gap-2 text-[#C5CAD3] hover:text-white cursor-pointer"
                          >
                            <span
                              className={`w-9 h-5 rounded-full p-0.5 transition-colors flex items-center ${
                                cfg.autoCashoutEnabled ? 'bg-[#28A909]' : 'bg-[#2C2D30]'
                              }`}
                            >
                              <span
                                className={`w-4 h-4 rounded-full bg-white transition-transform ${
                                  cfg.autoCashoutEnabled ? 'translate-x-4' : 'translate-x-0'
                                }`}
                              />
                            </span>
                            <span className="font-medium">Auto Cash Out</span>
                          </button>

                          <div className="flex items-center bg-[#0B0C0E] border border-[#323438] rounded-full px-2.5 py-0.5">
                            <input
                              type="number"
                              step="0.1"
                              min="1.05"
                              max="100"
                              value={cfg.autoCashoutAt}
                              onChange={(e) =>
                                updateSlot(slotNum, { autoCashoutAt: e.target.value })
                              }
                              className="w-12 text-right font-mono font-bold tabular-nums bg-transparent text-white focus:outline-none"
                            />
                            <span className="text-[#8E939D] font-mono ml-1">x</span>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* HOW TO PLAY MODAL */}
      {showHowToPlay && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-[#1B1C1D] border border-[#323438] overflow-hidden shadow-2xl">
            <div className="px-5 py-3.5 bg-[#E69308] text-[#0E0F12] flex items-center justify-between">
              <span className="font-display font-bold text-base">HOW TO PLAY AVIATOR</span>
              <button
                type="button"
                onClick={() => setShowHowToPlay(false)}
                className="p-1 rounded-full hover:bg-black/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs text-[#C5CAD3]">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-xl bg-[#111214] border border-[#2C2D30] space-y-1.5">
                  <div className="text-[#28A909] font-bold">01. BET</div>
                  <p>
                    Place one or two bets before takeoff, or tap Bet while airborne to queue for the next round.
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#111214] border border-[#2C2D30] space-y-1.5">
                  <div className="text-[#34B4FF] font-bold">02. WATCH</div>
                  <p>
                    Watch the red plane climb as the multiplier grows from 1.00x upward in real time.
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#111214] border border-[#2C2D30] space-y-1.5">
                  <div className="text-[#E69308] font-bold">03. CASH OUT</div>
                  <p>
                    Tap the orange Cash Out button before the plane flies away to lock in your winnings.
                  </p>
                </div>
              </div>
              <p className="text-[11px] text-[#8E939D] leading-relaxed">
                Every round crash point is cryptographically committed via SHA-256 before takeoff. Fun Mode and Real KES balances are tracked separately.
              </p>
              <button
                type="button"
                onClick={() => setShowHowToPlay(false)}
                className="w-full py-2.5 rounded-xl bg-[#28A909] hover:bg-[#31C20D] text-white font-bold text-xs cursor-pointer"
              >
                GOT IT — RETURN TO FLIGHT DECK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
