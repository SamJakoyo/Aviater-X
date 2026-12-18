import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  ShieldCheck,
  Send,
  Users,
  HelpCircle,
  Clock,
  X,
  MessageSquare,
  Trophy,
  BrainCircuit,
  Sparkles,
} from 'lucide-react';
import { authFetch, extractErrorMessage, isStaticHost404, parseJsonSafe } from '../lib/firebase.ts';
import { soundEngine } from '../lib/audio.ts';
import { computeLocalNextOddPrediction, localAviatorEngine } from '../lib/localAviatorEngine.ts';
import type { AviatorSnapshot, NextOddPrediction, UserProfile } from '../types.ts';

interface AviatorGameViewProps {
  aviator: AviatorSnapshot;
  user: UserProfile | null;
  guestDemoBalance: number;
  onGuestBalanceChange: (delta: number) => void;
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
  autoBetEnabled: boolean;
  autoCashoutEnabled: boolean;
  autoCashoutAt: string;
  queuedNextRound: boolean;
  submitting: boolean;
}

const KES_PRESETS = [100, 200, 500, 1000];

/** Exact Spribe / Betika Aviator tier color helper */
function getSpribeTierColor(m: number) {
  if (m >= 10) return { text: 'text-[#C017B4]', hex: '#C017B4', glow: 'rgba(192, 23, 180, 0.34)' };
  if (m >= 2) return { text: 'text-[#913EF8]', hex: '#913EF8', glow: 'rgba(145, 62, 248, 0.34)' };
  return { text: 'text-[#34B4FF]', hex: '#34B4FF', glow: 'rgba(52, 180, 255, 0.30)' };
}

/** Authentic Betika / Spribe 2D Canvas Flight Stage */
function BetikaFlightCanvas({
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
    let startTime = performance.now();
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

    const drawPlane = (x: number, y: number, angle: number, propPhase: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);

      // Soft crimson aura under plane
      const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 46);
      glow.addColorStop(0, 'rgba(229, 5, 57, 0.45)');
      glow.addColorStop(1, 'rgba(229, 5, 57, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 46, 0, Math.PI * 2);
      ctx.fill();

      // Rear horizontal stabilizer & tail fin
      ctx.fillStyle = '#C8042E';
      ctx.beginPath();
      ctx.moveTo(-30, 0);
      ctx.lineTo(-42, -14);
      ctx.lineTo(-32, -14);
      ctx.lineTo(-20, -2);
      ctx.closePath();
      ctx.fill();

      // Main fuselage (classic Spribe red plane silhouette)
      const bodyGrad = ctx.createLinearGradient(-34, -8, 28, 10);
      bodyGrad.addColorStop(0, '#B00328');
      bodyGrad.addColorStop(0.55, '#E50539');
      bodyGrad.addColorStop(1, '#FF2A55');
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      ctx.moveTo(-32, 3);
      ctx.quadraticCurveTo(-10, -10, 24, -4);
      ctx.quadraticCurveTo(32, -1, 30, 5);
      ctx.quadraticCurveTo(10, 10, -32, 6);
      ctx.closePath();
      ctx.fill();

      // Upper cockpit canopy highlight
      ctx.fillStyle = '#202636';
      ctx.beginPath();
      ctx.moveTo(-6, -5);
      ctx.quadraticCurveTo(5, -13, 14, -5);
      ctx.closePath();
      ctx.fill();

      // Canopy glass reflection
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-2, -6);
      ctx.quadraticCurveTo(5, -10, 10, -6);
      ctx.stroke();

      // White aviation X accent stripe on fuselage
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(-17, -1);
      ctx.lineTo(-10, 5);
      ctx.moveTo(-10, -1);
      ctx.lineTo(-17, 5);
      ctx.stroke();

      // Main swept wing
      ctx.fillStyle = '#FF385F';
      ctx.beginPath();
      ctx.moveTo(-2, 2);
      ctx.lineTo(14, 15);
      ctx.lineTo(4, 16);
      ctx.lineTo(-12, 4);
      ctx.closePath();
      ctx.fill();

      // Landing gear strut
      ctx.strokeStyle = '#9299A6';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(12, 7);
      ctx.lineTo(15, 14);
      ctx.stroke();
      ctx.fillStyle = '#111318';
      ctx.beginPath();
      ctx.arc(15, 15, 2.5, 0, Math.PI * 2);
      ctx.fill();

      // Spinning propeller blur disc at nose
      const bladeH = 11 + Math.sin(propPhase * 28) * 5;
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(31, -bladeH);
      ctx.lineTo(31, bladeH);
      ctx.stroke();

      // Nose spinner cone
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(30, 0.5, 2.5, 0, Math.PI * 2);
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

      // 1. Matte dark background
      ctx.fillStyle = '#0E0F12';
      ctx.fillRect(0, 0, w, h);

      // 2. Signature Spribe rotating sunburst rays from bottom-left origin
      const originX = 36;
      const originY = h - 28;
      const rayCount = 24;
      const rot = elapsed * 0.08;
      ctx.save();
      ctx.translate(originX, originY);
      ctx.rotate(rot);
      const maxR = Math.hypot(w, h) * 1.2;
      for (let i = 0; i < rayCount; i++) {
        const a1 = (i / rayCount) * Math.PI * 2;
        const a2 = a1 + Math.PI / rayCount;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 255, 255, 0.022)' : 'rgba(0, 0, 0, 0)';
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, maxR, a1, a2);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // 3. Soft center tier aura behind multiplier when FLYING
      if (curPhase === 'FLYING') {
        const tier = getSpribeTierColor(curMult);
        const aura = ctx.createRadialGradient(w * 0.5, h * 0.48, 12, w * 0.5, h * 0.48, Math.min(w, h) * 0.46);
        aura.addColorStop(0, tier.glow);
        aura.addColorStop(1, 'rgba(14, 15, 18, 0)');
        ctx.fillStyle = aura;
        ctx.fillRect(0, 0, w, h);
      }

      // 4. Subtle dotted axes along left & bottom (Spribe layout)
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(originX, 14);
      ctx.lineTo(originX, originY);
      ctx.lineTo(w - 14, originY);
      ctx.stroke();

      const dotShift = curPhase === 'FLYING' ? (elapsed * 38) % 36 : 0;
      ctx.fillStyle = 'rgba(52, 180, 255, 0.55)';
      for (let y = originY - 24 + dotShift * 0.4; y > 20; y -= 36) {
        ctx.beginPath();
        ctx.arc(originX - 10, y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
      for (let x = originX + 32 - dotShift; x < w - 20; x += 48) {
        if (x > originX) {
          ctx.beginPath();
          ctx.arc(x, originY + 11, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 5. Flight trajectory curve & red propeller aircraft
      if (curPhase === 'FLYING') {
        // Progress climbs smoothly from 0 -> 1 asymptotically with multiplier
        const progress = Math.min(1, Math.log10(Math.max(1, curMult)) / 0.72 + 0.08);
        const hoverBobY = Math.sin(elapsed * 2.8) * 10 * Math.min(1, progress);
        const hoverBobX = Math.cos(elapsed * 2.1) * 8 * Math.min(1, progress);

        const endX = originX + (w - originX - 95) * (0.12 + progress * 0.78) + hoverBobX;
        const endY = originY - (originY - 62) * (0.08 + Math.pow(progress, 0.85) * 0.76) + hoverBobY;

        const ctrlX = originX + (endX - originX) * 0.58;
        const ctrlY = originY - (originY - endY) * 0.14;

        // Translucent crimson fill under curve
        const fillGrad = ctx.createLinearGradient(0, endY, 0, originY);
        fillGrad.addColorStop(0, 'rgba(229, 5, 57, 0.42)');
        fillGrad.addColorStop(1, 'rgba(229, 5, 57, 0.03)');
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

        // Tangent angle at end of quadratic bezier
        const dx = endX - ctrlX;
        const dy = endY - ctrlY;
        const angle = Math.atan2(dy, dx) * 0.55;
        drawPlane(endX + 4, endY - 6, angle, elapsed);
      } else if (curPhase === 'CRASHED') {
        // Plane zooms rapidly off-screen upper-right on crash
        flyAwayOffset += 16;
        const exitX = w * 0.76 + flyAwayOffset * 1.4;
        const exitY = h * 0.28 - flyAwayOffset * 0.75;
        if (exitX < w + 80 && exitY > -80) {
          drawPlane(exitX, exitY, -0.35, elapsed * 1.6);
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
  onRefreshUser,
  onOpenDeposit,
  onOpenWithdraw,
  onOpenAnalyzer,
  onSendChat,
  guestId,
}: AviatorGameViewProps) {
  const [accountType, setAccountType] = useState<'DEMO' | 'SANDBOX_CASH'>('DEMO');
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'all' | 'mine' | 'top' | 'chat'>('all');
  const [chatDraft, setChatDraft] = useState('');
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [winBanner, setWinBanner] = useState<{ mult: number; payout: number } | null>(null);
  const [showFairModal, setShowFairModal] = useState(false);
  const [showHowToPlay, setShowHowToPlay] = useState(false);
  const [showHistoryPopover, setShowHistoryPopover] = useState(false);
  const [showAnalyzerBar, setShowAnalyzerBar] = useState(true);
  const [liveSignal, setLiveSignal] = useState<NextOddPrediction | null>(null);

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
  const prevPhaseRef = useRef(aviator.phase);
  const autoTriggeredRoundRef = useRef<Record<1 | 2, number>>({ 1: 0, 2: 0 });

  const [slots, setSlots] = useState<Record<1 | 2, SlotControlState>>({
    1: {
      mode: 'BET',
      stake: 100,
      autoBetEnabled: false,
      autoCashoutEnabled: false,
      autoCashoutAt: '2.00',
      queuedNextRound: false,
      submitting: false,
    },
    2: {
      mode: 'BET',
      stake: 200,
      autoBetEnabled: false,
      autoCashoutEnabled: true,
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
    (slot: 1 | 2) => aviator.bets.find((b) => b.betId === `${activeIdentifier}:${slot}`),
    [aviator.bets, activeIdentifier],
  );

  const updateSlot = useCallback((slot: 1 | 2, patch: Partial<SlotControlState>) => {
    setSlots((prev) => ({ ...prev, [slot]: { ...prev[slot], ...patch } }));
  }, []);

  // Auto-switch back to DEMO if signed out
  useEffect(() => {
    if (!user && accountType === 'SANDBOX_CASH') {
      setAccountType('DEMO');
    }
  }, [user, accountType]);

  // Play Web Audio cues on phase transitions
  useEffect(() => {
    if (prevPhaseRef.current !== aviator.phase) {
      if (aviator.phase === 'FLYING') soundEngine.playTakeoff();
      if (aviator.phase === 'CRASHED') soundEngine.playCrash();
      prevPhaseRef.current = aviator.phase;
    }
  }, [aviator.phase]);

  const handlePlaceBet = useCallback(
    async (slot: 1 | 2) => {
      const cfg = slotsRef.current[slot];
      setNotice(null);

      // If round is currently flying or crashed, queue bet for the next round (exact Betika Aviator UX!)
      if (aviator.phase !== 'BETTING') {
        updateSlot(slot, { queuedNextRound: !cfg.queuedNextRound });
        soundEngine.playClick();
        return;
      }

      if (cfg.stake < 10 || cfg.stake > 50000) {
        setNotice({ type: 'err', text: 'Stake must be between 10 KES and 50,000 KES.' });
        return;
      }
      if (!user && cfg.stake > guestDemoBalance) {
        setNotice({
          type: 'err',
          text: 'Insufficient guest demo credits. Sign in for persistent wallet & M-PESA Real top-ups.',
        });
        return;
      }

      updateSlot(slot, { submitting: true, queuedNextRound: false });
      soundEngine.playClick();

      try {
        if (localAviatorEngine.isRunning()) {
          const placed = localAviatorEngine.placeBet({
            uid: user?.uid || guestId,
            displayName: user?.displayName || 'Guest Pilot',
            slot,
            stake: cfg.stake,
            accountType: user ? accountType : 'DEMO',
            autoCashoutAt: cfg.autoCashoutEnabled ? Number(cfg.autoCashoutAt) || null : null,
          });
          if (!placed.ok) {
            setNotice({ type: 'err', text: placed.error });
            return;
          }
          if (!user) {
            onGuestBalanceChange(-cfg.stake);
          }
          return;
        }

        const res = await authFetch('/api/aviator/bet', {
          method: 'POST',
          body: JSON.stringify({
            slot,
            stake: cfg.stake,
            accountType: user ? accountType : 'DEMO',
            autoCashoutAt: cfg.autoCashoutEnabled ? Number(cfg.autoCashoutAt) || null : null,
            guestId,
            guestName: 'Guest Pilot',
          }),
        });
        const { parsed: data, rawText } = await parseJsonSafe<{ error?: unknown }>(res);
        if (isStaticHost404(res, rawText, data as Record<string, unknown> | null)) {
          const placed = localAviatorEngine.placeBet({
            uid: user?.uid || guestId,
            displayName: user?.displayName || 'Guest Pilot',
            slot,
            stake: cfg.stake,
            accountType: user ? accountType : 'DEMO',
            autoCashoutAt: cfg.autoCashoutEnabled ? Number(cfg.autoCashoutAt) || null : null,
          });
          if (!placed.ok) {
            setNotice({ type: 'err', text: placed.error });
            return;
          }
          if (!user) onGuestBalanceChange(-cfg.stake);
          return;
        }
        if (!res.ok) {
          setNotice({ type: 'err', text: extractErrorMessage(data?.error, 'Could not place bet.') });
          return;
        }
        if (!user) {
          onGuestBalanceChange(-cfg.stake);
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
      user,
      guestDemoBalance,
      accountType,
      guestId,
      onGuestBalanceChange,
      onRefreshUser,
      updateSlot,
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
          uid: user?.uid || guestId,
          slot,
        });
        if (!result.ok) {
          setNotice({ type: 'err', text: result.error });
          return;
        }
        soundEngine.playCashout();
        if (!user && result.bet.payout) {
          onGuestBalanceChange(result.bet.payout);
        }
        setWinBanner({
          mult: result.bet.cashoutMultiplier || aviator.multiplier,
          payout: result.bet.payout,
        });
        setTimeout(() => setWinBanner(null), 4000);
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
        bet?: { cashoutMultiplier: number; payout: number };
        error?: unknown;
      }>(res);
      if (isStaticHost404(res, rawText, data as Record<string, unknown> | null)) {
        const result = localAviatorEngine.cashOut({
          uid: user?.uid || guestId,
          slot,
        });
        if (!result.ok) {
          setNotice({ type: 'err', text: result.error });
          return;
        }
        soundEngine.playCashout();
        if (!user && result.bet.payout) onGuestBalanceChange(result.bet.payout);
        setWinBanner({
          mult: result.bet.cashoutMultiplier || aviator.multiplier,
          payout: result.bet.payout,
        });
        setTimeout(() => setWinBanner(null), 4000);
        return;
      }
      if (!res.ok || !data?.bet) {
        setNotice({ type: 'err', text: extractErrorMessage(data?.error, 'Cashout window closed.') });
        return;
      }
      soundEngine.playCashout();
      if (!user && data.bet?.payout) {
        onGuestBalanceChange(data.bet.payout);
      } else {
        await onRefreshUser();
      }
      setWinBanner({
        mult: data.bet.cashoutMultiplier,
        payout: data.bet.payout,
      });
      setTimeout(() => setWinBanner(null), 4000);
    } catch {
      setNotice({ type: 'err', text: 'Network error during cashout.' });
    } finally {
      updateSlot(slot, { submitting: false });
    }
  };

  const toggleMute = () => {
    soundEngine.muted = !muted;
    setMuted(!muted);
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

  const totalRoundStaked = aviator.bets.reduce((sum, b) => sum + b.stake, 0);
  const myBets = aviator.bets.filter((b) => b.betId.startsWith(`${activeIdentifier}:`));
  const topBets = [...aviator.bets]
    .filter((b) => b.payout > 0 || b.stake > 0)
    .sort((a, b) => b.payout - a.payout || b.stake - a.stake);

  const displayedBets =
    sidebarTab === 'mine' ? myBets : sidebarTab === 'top' ? topBets : aviator.bets;

  return (
    <div
      ref={stageWrapRef}
      className="min-h-[calc(100vh-4rem)] bg-[#0E0F12] text-white pb-20 md:pb-6 select-none"
    >
      <div className="max-w-[1480px] mx-auto px-2 sm:px-4 pt-2.5 space-y-2">
        {/* 1. EXACT BETIKA KENYA / SPRIBE TOP GAME BAR */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#1B1C1D] border border-[#2C2D30]">
          {/* Left: Italic Crimson Aviator Brand + Amber How to Play Button */}
          <div className="flex items-center gap-3">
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

            <div className="hidden md:flex items-center p-0.5 rounded-full bg-[#111214] border border-[#2C2D30] text-[11px]">
              <button
                type="button"
                onClick={() => setAccountType('DEMO')}
                className={`px-2.5 py-0.5 rounded-full font-medium transition-colors cursor-pointer ${
                  accountType === 'DEMO' ? 'bg-[#2C2D30] text-white' : 'text-[#8E939D] hover:text-white'
                }`}
              >
                Demo
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!user) {
                    setNotice({
                      type: 'err',
                      text: 'Sign in and deposit via M-PESA to play with Real KES.',
                    });
                    return;
                  }
                  setAccountType('SANDBOX_CASH');
                }}
                className={`px-2.5 py-0.5 rounded-full font-medium transition-colors cursor-pointer ${
                  accountType === 'SANDBOX_CASH'
                    ? 'bg-[#28A909] text-white'
                    : 'text-[#8E939D] hover:text-white'
                }`}
              >
                Real
              </button>
            </div>
          </div>

          {/* Right: Emerald Green KES Balance + Deposit + View Switch + Utility Icons */}
          <div className="flex items-center gap-2 sm:gap-2.5">
            <div className="flex items-baseline gap-1 px-2.5 py-1 rounded-full bg-[#111214] border border-[#2C2D30]">
              <span className="font-mono font-bold text-sm sm:text-base text-[#28A909] tabular-nums">
                {activeBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </span>
              <span className="text-[11px] font-semibold text-[#8E939D]">KES</span>
            </div>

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
              <span className="hidden sm:inline">Odd Analyzer</span>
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

            <button
              type="button"
              onClick={toggleMute}
              className="p-1.5 rounded-full bg-[#111214] border border-[#2C2D30] text-[#8E939D] hover:text-white cursor-pointer"
              title={muted ? 'Unmute audio' : 'Mute audio'}
              aria-label="Toggle Sound"
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>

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

        {notice && (
          <div
            className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center justify-between border ${
              notice.type === 'ok'
                ? 'bg-[#123405]/70 border-[#427F00] text-white'
                : 'bg-[#E50539]/15 border-[#E50539]/50 text-white'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-white/70 hover:text-white ml-4 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* 2. MAIN BETIKA AVIATOR 2-COLUMN LAYOUT (Left Bets Sidebar + Right History/Stage/Dual Bet Panels) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-start">
          {/* LEFT SIDEBAR: Exact Betika All Bets / My Bets / Top / Chat */}
          <aside className="lg:col-span-4 xl:col-span-3 rounded-2xl bg-[#1B1C1D] border border-[#2C2D30] overflow-hidden flex flex-col h-[540px] lg:h-[672px] order-2 lg:order-1">
            {/* Segmented Pill Tabs */}
            <div className="p-2 bg-[#141516] border-b border-[#2C2D30]">
              <div className="grid grid-cols-4 gap-1 p-0.5 rounded-full bg-[#0E0F12]">
                {(
                  [
                    { id: 'all', label: 'All Bets' },
                    { id: 'mine', label: 'My Bets' },
                    { id: 'top', label: 'Top' },
                    { id: 'chat', label: 'Chat' },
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

            {/* Summary Header */}
            <div className="px-3 py-2 border-b border-[#2C2D30] flex items-center justify-between text-[11px]">
              <div>
                <div className="font-bold uppercase tracking-wider text-white">
                  {sidebarTab === 'all'
                    ? 'ALL BETS'
                    : sidebarTab === 'mine'
                      ? 'MY BETS'
                      : sidebarTab === 'top'
                        ? 'TOP WINS'
                        : 'LIVE CHAT'}
                </div>
                <div className="text-[#8E939D] font-mono tabular-nums mt-0.5">
                  {displayedBets.length} {sidebarTab === 'chat' ? 'active' : 'bets'}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[#8E939D] flex items-center justify-end gap-1">
                  <Users className="w-3 h-3 text-[#28A909]" />
                  <span>{aviator.connectedClients} online</span>
                </div>
                <div className="font-mono font-bold text-white tabular-nums mt-0.5">
                  {totalRoundStaked.toLocaleString(undefined, { minimumFractionDigits: 2 })} KES
                </div>
              </div>
            </div>

            {sidebarTab !== 'chat' ? (
              <div className="flex-1 overflow-y-auto px-2 py-1.5 space-y-1">
                <div className="grid grid-cols-12 px-2 py-1 text-[10px] font-semibold text-[#8E939D] sticky top-0 bg-[#1B1C1D]">
                  <span className="col-span-4">User</span>
                  <span className="col-span-3 text-right">Bet KES</span>
                  <span className="col-span-2 text-center">X</span>
                  <span className="col-span-3 text-right">Cash out</span>
                </div>

                {displayedBets.length === 0 ? (
                  <div className="py-12 px-4 text-center text-xs text-[#8E939D]">
                    {sidebarTab === 'mine'
                      ? 'Your bets for this round will appear here. Use Panel 1 or Panel 2 below to play.'
                      : sidebarTab === 'top'
                        ? 'Top cashed-out multipliers for Round #' + aviator.roundNumber + ' will appear here.'
                        : 'Waiting for players to place bets for Round #' + aviator.roundNumber + '...'}
                  </div>
                ) : (
                  displayedBets.map((bet) => {
                    const isWin = bet.status === 'CASHED_OUT';
                    const tier = bet.cashoutMultiplier
                      ? getSpribeTierColor(bet.cashoutMultiplier)
                      : null;
                    return (
                      <div
                        key={bet.betId}
                        className={`grid grid-cols-12 items-center px-2 py-1.5 rounded-lg text-[11px] font-mono tabular-nums border transition-colors ${
                          isWin
                            ? 'bg-[#123405]/65 border-[#427F00]/80'
                            : 'bg-[#141516] border-transparent'
                        }`}
                      >
                        <div className="col-span-4 flex items-center gap-1.5 min-w-0 font-sans">
                          <span className="w-5 h-5 rounded-full bg-[#2C2D30] text-[10px] font-bold text-[#C5CAD3] flex items-center justify-center shrink-0">
                            {bet.displayName.charAt(0).toUpperCase()}
                          </span>
                          <span className="text-[#C5CAD3] truncate">{bet.displayName}</span>
                        </div>
                        <span className="col-span-3 text-right text-white">
                          {bet.stake.toFixed(0)}
                        </span>
                        <div className="col-span-2 flex justify-center">
                          {bet.cashoutMultiplier && tier ? (
                            <span
                              className={`px-1.5 py-0.5 rounded-full bg-[#0E0F12]/80 text-[10px] font-bold ${tier.text}`}
                            >
                              {bet.cashoutMultiplier.toFixed(2)}x
                            </span>
                          ) : (
                            <span className="text-[#6B7280]">—</span>
                          )}
                        </div>
                        <span
                          className={`col-span-3 text-right font-bold ${
                            isWin ? 'text-white' : 'text-[#6B7280]'
                          }`}
                        >
                          {bet.payout > 0 ? bet.payout.toFixed(2) : ''}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              <div className="flex-1 flex flex-col min-h-0">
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
                  className="p-2 border-t border-[#2C2D30] flex gap-2 bg-[#141516]"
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

            {/* Provably Fair Footer Tag */}
            <div className="px-3 py-2 border-t border-[#2C2D30] bg-[#141516] flex items-center justify-between text-[10px] text-[#8E939D]">
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#28A909]" />
                <span>Provably Fair Game</span>
              </span>
              <span className="font-mono tabular-nums">Round #{aviator.roundNumber}</span>
            </div>
          </aside>

          {/* RIGHT MAIN COLUMN: Multiplier Ribbon + Flight Stage + Dual Bet Panels */}
          <div className="lg:col-span-8 xl:col-span-9 space-y-2.5 order-1 lg:order-2">
            {/* MULTIPLIER HISTORY BAR (Exact Spribe Blue / Purple / Pink Ribbon) */}
            <div className="relative flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-[#141516] border border-[#2C2D30]">
              <div className="flex-1 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {aviator.recentCrashes.slice(0, 26).map((item) => {
                  const tier = getSpribeTierColor(item.crashMultiplier);
                  return (
                    <span
                      key={`${item.roundNumber}-${item.crashedAt}`}
                      className={`px-2 py-0.5 rounded-full bg-[#1E2024] border border-white/5 text-[11px] font-mono font-bold tabular-nums whitespace-nowrap shrink-0 ${tier.text}`}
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
                className="px-2.5 py-1 rounded-full bg-[#24262B] hover:bg-[#32353C] border border-white/10 text-[#C5CAD3] text-[11px] flex items-center gap-1 shrink-0 cursor-pointer"
                title="Round History"
              >
                <Clock className="w-3.5 h-3.5" />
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
                  <div className="flex flex-wrap gap-1.5">
                    {aviator.recentCrashes.slice(0, 30).map((item) => {
                      const tier = getSpribeTierColor(item.crashMultiplier);
                      return (
                        <span
                          key={`pop-${item.roundNumber}-${item.crashedAt}`}
                          className={`px-2 py-0.5 rounded-full bg-[#111214] border border-white/5 text-[11px] font-mono font-bold tabular-nums ${tier.text}`}
                        >
                          {item.crashMultiplier.toFixed(2)}x
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* LIVE ODD ANALYZER SIGNAL STRIP */}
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

            {/* MAIN FLIGHT STAGE (Authentic Betika 2D Flight Canvas) */}
            <div className="relative h-[340px] sm:h-[420px] rounded-2xl overflow-hidden border border-[#2C2D30] bg-[#0E0F12]">
              <BetikaFlightCanvas
                phase={aviator.phase}
                multiplier={aviator.multiplier}
                countdownMs={aviator.countdownMs}
              />

              {/* Green Spribe Win Toast Notification on Cashout */}
              {winBanner && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-full bg-[#123405]/95 border border-[#56D936] shadow-[0_0_24px_rgba(40,169,9,0.5)] flex items-center gap-3 text-xs whitespace-nowrap">
                  <Trophy className="w-4 h-4 text-[#86EFAC]" />
                  <span className="text-[#D1FAE5]">
                    You have cashed out!{' '}
                    <strong className="font-mono text-white">{winBanner.mult.toFixed(2)}x</strong>
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-[#28A909] text-white font-mono font-bold tabular-nums">
                    Win {winBanner.payout.toFixed(2)} KES
                  </span>
                </div>
              )}

              {/* Subtle Top-Left Round Info */}
              <div className="absolute top-3 left-3.5 z-10 text-[11px] font-mono text-[#8E939D] tabular-nums pointer-events-none">
                #{aviator.roundNumber} · {accountType === 'SANDBOX_CASH' ? 'Real Mode' : 'Fun Mode'}
              </div>

              {/* Center Live Multiplier / Waiting Propeller / Flew Away Display */}
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center pointer-events-none px-4 text-center">
                {aviator.phase === 'BETTING' && (
                  <div className="space-y-3 flex flex-col items-center">
                    {/* Spinning red Spribe propeller icon */}
                    <svg
                      viewBox="0 0 64 64"
                      className="w-14 h-14 text-[#E50539] animate-spin"
                      style={{ animationDuration: '1.6s' }}
                    >
                      <circle cx="32" cy="32" r="6" fill="currentColor" />
                      <path
                        d="M32 6 C37 14 37 22 32 26 C27 22 27 14 32 6 Z M32 58 C27 50 27 42 32 38 C37 42 37 50 32 58 Z M6 32 C14 27 22 27 26 32 C22 37 14 37 6 32 Z M58 32 C50 37 42 37 38 32 C42 27 50 27 58 32 Z"
                        fill="currentColor"
                        opacity="0.9"
                      />
                    </svg>

                    <div className="font-display font-bold text-base sm:text-xl tracking-wider uppercase text-white">
                      WAITING FOR NEXT ROUND
                    </div>

                    <div className="w-52 h-1.5 bg-[#24262B] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#E50539] transition-all duration-100 rounded-full"
                        style={{
                          width: `${Math.max(0, Math.min(100, (aviator.countdownMs / 5000) * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {aviator.phase === 'FLYING' && (
                  <div
                    className="font-display font-black tracking-tight text-white tabular-nums drop-shadow-[0_4px_24px_rgba(0,0,0,0.85)]"
                    style={{ fontSize: 'clamp(3.6rem, 8vw, 5.75rem)' }}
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
            </div>

            {/* DUAL BETIKA / SPRIBE BET PANELS (SLOT 1 & SLOT 2) */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {([1, 2] as const).map((slotNum) => {
                const cfg = slots[slotNum];
                const myBet = getMyBetForSlot(slotNum);
                const canCashout =
                  aviator.phase === 'FLYING' && myBet && myBet.status === 'ACTIVE';
                const isBetLocked =
                  myBet && myBet.status === 'ACTIVE' && aviator.phase === 'BETTING';
                const liveWin = myBet ? myBet.stake * aviator.multiplier : 0;

                return (
                  <div
                    key={slotNum}
                    className="p-3.5 rounded-2xl bg-[#1B1C1D] border border-[#2C2D30] space-y-3"
                  >
                    {/* Top-Center Bet | Auto Switch */}
                    <div className="flex justify-center">
                      <div className="inline-grid grid-cols-2 p-0.5 rounded-full bg-[#111214] border border-[#2C2D30] w-48">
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
                    </div>

                    {/* Stake Stepper + Presets (Left) & Giant Bet/Cancel/Cashout Button (Right) */}
                    <div className="grid grid-cols-12 gap-2.5 items-stretch">
                      <div className="col-span-5 space-y-2">
                        {/* Rounded Pill Stake Stepper */}
                        <div className="flex items-center bg-[#0B0C0E] border border-[#323438] rounded-full px-1.5 py-1">
                          <button
                            type="button"
                            onClick={() =>
                              updateSlot(slotNum, { stake: Math.max(10, cfg.stake - 50) })
                            }
                            className="w-6 h-6 rounded-full border border-[#3E4148] text-sm font-bold text-[#C5CAD3] hover:text-white hover:border-white/40 flex items-center justify-center shrink-0 cursor-pointer"
                          >
                            −
                          </button>
                          <input
                            type="number"
                            min={10}
                            max={50000}
                            value={cfg.stake}
                            onChange={(e) =>
                              updateSlot(slotNum, {
                                stake: Math.max(10, Math.min(50000, Number(e.target.value) || 10)),
                              })
                            }
                            className="w-full text-center bg-transparent text-sm font-mono font-bold text-white tabular-nums focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateSlot(slotNum, { stake: Math.min(50000, cfg.stake + 50) })
                            }
                            className="w-6 h-6 rounded-full border border-[#3E4148] text-sm font-bold text-[#C5CAD3] hover:text-white hover:border-white/40 flex items-center justify-center shrink-0 cursor-pointer"
                          >
                            +
                          </button>
                        </div>

                        {/* 2x2 Quick KES Preset Buttons */}
                        <div className="grid grid-cols-2 gap-1.5">
                          {KES_PRESETS.map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => updateSlot(slotNum, { stake: preset })}
                              className="py-1 text-xs font-mono font-semibold tabular-nums bg-[#141516] hover:bg-[#26282C] border border-[#2C2D30] rounded-full text-[#C5CAD3] hover:text-white transition-colors cursor-pointer"
                            >
                              {preset.toLocaleString()}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Giant Tactile Betika / Spribe Action Button */}
                      <div className="col-span-7 flex">
                        {canCashout ? (
                          <button
                            type="button"
                            disabled={cfg.submitting}
                            onClick={() => handleCashOut(slotNum)}
                            className="w-full rounded-2xl bg-gradient-to-b from-[#E58A0A] to-[#C46B04] hover:brightness-110 border-2 border-[#FFB84D] shadow-[0_4px_20px_rgba(229,138,10,0.45)] text-white font-display font-bold transition-all flex flex-col items-center justify-center px-3 py-2 cursor-pointer"
                          >
                            <span className="text-xs uppercase tracking-wider">CASH OUT</span>
                            <span className="font-mono text-xl font-black tabular-nums leading-tight">
                              {liveWin.toFixed(2)} <span className="text-sm font-bold">KES</span>
                            </span>
                          </button>
                        ) : myBet?.status === 'CASHED_OUT' ? (
                          <div className="w-full rounded-2xl bg-[#123405] border-2 border-[#427F00] text-white flex flex-col items-center justify-center px-3 py-2">
                            <span className="text-[11px] font-bold text-[#86EFAC]">
                              WON @ {myBet.cashoutMultiplier?.toFixed(2)}x
                            </span>
                            <span className="font-mono font-black text-lg tabular-nums">
                              +{myBet.payout.toFixed(2)} KES
                            </span>
                          </div>
                        ) : isBetLocked ? (
                          <div className="w-full rounded-2xl bg-[#1E3B16] border-2 border-[#3C8A27] text-white flex flex-col items-center justify-center px-3 py-2">
                            <span className="text-xs font-bold uppercase tracking-wider text-[#A7F3D0]">
                              BET ACCEPTED
                            </span>
                            <span className="font-mono font-bold text-base tabular-nums">
                              {myBet.stake.toFixed(2)} KES
                            </span>
                          </div>
                        ) : cfg.queuedNextRound ? (
                          <button
                            type="button"
                            onClick={() => updateSlot(slotNum, { queuedNextRound: false })}
                            className="w-full rounded-2xl bg-gradient-to-b from-[#DC0621] to-[#AE0217] hover:brightness-110 border-2 border-[#FF5A6E] shadow-[0_4px_20px_rgba(220,6,33,0.4)] text-white font-display font-bold transition-all flex flex-col items-center justify-center px-3 py-2 cursor-pointer"
                          >
                            <span className="text-base uppercase tracking-wider leading-tight">
                              CANCEL
                            </span>
                            <span className="text-[11px] text-white/85 font-sans font-medium">
                              Waiting for next round
                            </span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={cfg.submitting}
                            onClick={() => handlePlaceBet(slotNum)}
                            className="w-full rounded-2xl bg-gradient-to-b from-[#2EB80C] to-[#228B08] hover:brightness-110 border-2 border-[#5EE53D] shadow-[0_4px_20px_rgba(40,169,9,0.4)] text-white font-display font-bold transition-all flex flex-col items-center justify-center px-3 py-2 cursor-pointer"
                          >
                            <span className="text-sm uppercase tracking-wider leading-tight">
                              BET
                            </span>
                            <span className="font-mono text-xl font-black tabular-nums leading-tight">
                              {cfg.stake.toFixed(2)} <span className="text-sm font-bold">KES</span>
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Auto Bet & Auto Cash Out Row (Exact Spribe Controls) */}
                    {cfg.mode === 'AUTO' && (
                      <div className="pt-2.5 border-t border-[#2C2D30] flex flex-wrap items-center justify-between gap-2 text-xs">
                        {/* Auto Bet Switch */}
                        <button
                          type="button"
                          onClick={() =>
                            updateSlot(slotNum, { autoBetEnabled: !cfg.autoBetEnabled })
                          }
                          className="flex items-center gap-2 text-[#C5CAD3] cursor-pointer"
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

                        {/* Auto Cash Out Switch + Multiplier Input */}
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              updateSlot(slotNum, {
                                autoCashoutEnabled: !cfg.autoCashoutEnabled,
                              })
                            }
                            className="flex items-center gap-2 text-[#C5CAD3] cursor-pointer"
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
                              min="1.1"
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

      {/* HOW TO PLAY MODAL (Exact Betika Aviator 3-Step Guide) */}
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
                    Place one or two bets simultaneously before takeoff, or queue for the next round while airborne.
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#111214] border border-[#2C2D30] space-y-1.5">
                  <div className="text-[#34B4FF] font-bold">02. WATCH</div>
                  <p>
                    Watch the red plane climb as the multiplier scales from 1.00x upward in real time.
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#111214] border border-[#2C2D30] space-y-1.5">
                  <div className="text-[#E69308] font-bold">03. CASH OUT</div>
                  <p>
                    Tap Cash Out before the plane flies away to lock in your stake multiplied by the current multiplier.
                  </p>
                </div>
              </div>
              <p className="text-[11px] text-[#8E939D] leading-relaxed">
                Every round crash point is cryptographically committed via SHA-256 on the server before takeoff. Demo credits and Real KES wallets are tracked on separate double-entry ledgers.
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
