import { useState, useEffect, useRef } from 'react';
import { Rocket, Flame, Zap, Sparkles, Compass, Gauge, Wallet } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { soundEngine } from '../lib/audio.ts';
import type { GameCatalogItem, UserProfile } from '../types.ts';

interface CrashGamesHubProps {
  games: GameCatalogItem[];
  initialSlug?: string;
  user: UserProfile | null;
  guestDemoBalance: number;
  onGuestBalanceChange: (delta: number) => void;
  onRefreshUser: () => Promise<void>;
}

const CRASH_VISUALS: Record<
  string,
  { accent: string; bgGrad: string; craftLabel: string; speedFactor: number; Icon: typeof Rocket }
> = {
  'rocket-rush': {
    accent: '#F97316',
    bgGrad: 'from-orange-950/40 via-[#080A10] to-[#080A10]',
    craftLabel: 'Orbital Booster MK-IV',
    speedFactor: 0.085,
    Icon: Rocket,
  },
  'spacex-crash': {
    accent: '#38BDF8',
    bgGrad: 'from-sky-950/40 via-[#080A10] to-[#080A10]',
    craftLabel: 'Star-Lift Heavy Stage',
    speedFactor: 0.072,
    Icon: Compass,
  },
  skyrocket: {
    accent: '#EF4444',
    bgGrad: 'from-red-950/40 via-[#080A10] to-[#080A10]',
    craftLabel: 'Mach-4 Interceptor',
    speedFactor: 0.095,
    Icon: Flame,
  },
  'turbo-flight': {
    accent: '#F59E0B',
    bgGrad: 'from-amber-950/40 via-[#080A10] to-[#080A10]',
    craftLabel: 'Twin-Turbine Afterburner',
    speedFactor: 0.11,
    Icon: Gauge,
  },
  'neon-crash': {
    accent: '#EC4899',
    bgGrad: 'from-pink-950/40 via-[#080A10] to-[#080A10]',
    craftLabel: 'Vector Hyper-Glider',
    speedFactor: 0.08,
    Icon: Zap,
  },
  'galaxy-flight': {
    accent: '#A855F7',
    bgGrad: 'from-purple-950/40 via-[#080A10] to-[#080A10]',
    craftLabel: 'Warp Cruiser IX',
    speedFactor: 0.076,
    Icon: Sparkles,
  },
};

export default function CrashGamesHub({
  games,
  initialSlug,
  user,
  guestDemoBalance,
  onGuestBalanceChange,
  onRefreshUser,
}: CrashGamesHubProps) {
  const crashList = games.filter((g) => g.category === 'CRASH');
  const [selectedSlug, setSelectedSlug] = useState(
    initialSlug && CRASH_VISUALS[initialSlug] ? initialSlug : crashList[0]?.slug || 'rocket-rush',
  );
  const [accountType, setAccountType] = useState<'DEMO' | 'SANDBOX_CASH'>('DEMO');
  const [stake, setStake] = useState(100);
  const [autoCashout, setAutoCashout] = useState('2.50');
  const [status, setStatus] = useState<'IDLE' | 'RUNNING' | 'CASHED' | 'CRASHED'>('IDLE');
  const [multiplier, setMultiplier] = useState(1.0);
  const [history, setHistory] = useState<number[]>([2.41, 1.32, 6.84, 1.85, 3.12, 11.4, 1.09, 2.75]);
  const [message, setMessage] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loopRef = useRef<number>(0);
  const roundRef = useRef({ crashAt: 2.0, startedAt: 0, cashed: false, active: false });

  useEffect(() => {
    if (initialSlug && CRASH_VISUALS[initialSlug]) {
      setSelectedSlug(initialSlug);
    }
  }, [initialSlug]);

  const activeGame = crashList.find((g) => g.slug === selectedSlug) || crashList[0];
  const theme = CRASH_VISUALS[selectedSlug] || CRASH_VISUALS['rocket-rush'];
  const activeBalance = user
    ? accountType === 'SANDBOX_CASH'
      ? user.sandboxCashBalance
      : user.demoBalance
    : guestDemoBalance;

  const drawCurve = (mult: number, crashed: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle precision telemetry grid
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 0; y < h; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const progress = Math.min(1, Math.log(Math.max(1, mult)) / Math.log(12));
    const startX = 48;
    const startY = h - 42;
    const endX = startX + progress * (w - 120);
    const endY = startY - Math.pow(progress, 0.85) * (h - 95);

    // Shaded area beneath curve
    const grad = ctx.createLinearGradient(0, endY, 0, startY);
    grad.addColorStop(0, `${crashed ? '#F12E3B' : theme.accent}55`);
    grad.addColorStop(1, 'rgba(8,10,16,0)');

    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.quadraticCurveTo(startX + (endX - startX) * 0.62, startY, endX, endY);
    ctx.lineTo(endX, startY);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Glowing ascent line
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.quadraticCurveTo(startX + (endX - startX) * 0.62, startY, endX, endY);
    ctx.strokeStyle = crashed ? '#F12E3B' : theme.accent;
    ctx.lineWidth = 3;
    ctx.stroke();

    // Vehicle beacon head
    ctx.beginPath();
    ctx.arc(endX, endY, 7, 0, Math.PI * 2);
    ctx.fillStyle = crashed ? '#F12E3B' : '#FFFFFF';
    ctx.fill();
  };

  useEffect(() => {
    drawCurve(1.0, false);
    return () => cancelAnimationFrame(loopRef.current);
  }, [selectedSlug]);

  const settleRound = async (payoutMult: number) => {
    try {
      const res = await authFetch('/api/games/settle', {
        method: 'POST',
        body: JSON.stringify({
          gameSlug: selectedSlug,
          stake,
          payoutMultiplier: payoutMult,
          accountType: user ? accountType : 'DEMO',
        }),
      });
      if (res.ok) {
        if (!user) {
          onGuestBalanceChange(payoutMult > 0 ? stake * payoutMult - stake : -stake);
        } else {
          await onRefreshUser();
        }
      }
    } catch {
      // Handled quietly
    }
  };

  const handleLaunch = () => {
    if (status === 'RUNNING') return;
    if (stake < 10 || stake > activeBalance) {
      setMessage('Insufficient balance or invalid stake.');
      return;
    }

    setMessage(null);
    soundEngine.playTakeoff();

    // Fair crash curve sampling
    const r = Math.random();
    const crashAt = r < 0.04 ? 1.0 : Math.min(45, Math.max(1.05, Number((0.97 / (1 - r)).toFixed(2))));

    roundRef.current = { crashAt, startedAt: performance.now(), cashed: false, active: true };
    setStatus('RUNNING');
    setMultiplier(1.0);

    const targetAuto = Number(autoCashout) >= 1.1 ? Number(autoCashout) : null;

    const frame = (now: number) => {
      if (!roundRef.current.active) return;
      const secs = (now - roundRef.current.startedAt) / 1000;
      const cur = Number(Math.exp(theme.speedFactor * secs * 2.2).toFixed(2));

      if (targetAuto && cur >= targetAuto && targetAuto < roundRef.current.crashAt && !roundRef.current.cashed) {
        roundRef.current.cashed = true;
        roundRef.current.active = false;
        setMultiplier(targetAuto);
        drawCurve(targetAuto, false);
        setStatus('CASHED');
        soundEngine.playCashout();
        setHistory((h) => [roundRef.current.crashAt, ...h].slice(0, 14));
        setMessage(`Auto-ejected @ ${targetAuto.toFixed(2)}x — Won KSh ${(stake * targetAuto).toFixed(2)}!`);
        void settleRound(targetAuto);
        return;
      }

      if (cur >= roundRef.current.crashAt) {
        roundRef.current.active = false;
        setMultiplier(roundRef.current.crashAt);
        drawCurve(roundRef.current.crashAt, true);
        setStatus('CRASHED');
        soundEngine.playCrash();
        setHistory((h) => [roundRef.current.crashAt, ...h].slice(0, 14));
        setMessage(`Crashed @ ${roundRef.current.crashAt.toFixed(2)}x.`);
        void settleRound(0);
        return;
      }

      setMultiplier(cur);
      drawCurve(cur, false);
      loopRef.current = requestAnimationFrame(frame);
    };

    loopRef.current = requestAnimationFrame(frame);
  };

  const handleManualCashout = () => {
    if (!roundRef.current.active || roundRef.current.cashed) return;
    roundRef.current.cashed = true;
    roundRef.current.active = false;
    cancelAnimationFrame(loopRef.current);
    setStatus('CASHED');
    soundEngine.playCashout();
    setHistory((h) => [roundRef.current.crashAt, ...h].slice(0, 14));
    setMessage(`Ejected @ ${multiplier.toFixed(2)}x — Won KSh ${(stake * multiplier).toFixed(2)}!`);
    void settleRound(multiplier);
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#080A10] text-white pb-20 md:pb-12">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="font-display font-bold text-3xl text-white">Crash Games Hangar</h1>
            <p className="text-sm text-[#9299A6] mt-1">
              Six bespoke crash engines with distinct ascent physics, telemetry HUDs, and instant settlement.
            </p>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <div className="flex items-center gap-1 p-0.5 bg-[#141720] rounded-md border border-white/10">
              <button
                type="button"
                onClick={() => setAccountType('DEMO')}
                className={`px-2.5 py-1 text-xs rounded cursor-pointer ${
                  accountType === 'DEMO' ? 'bg-[#1F2535] text-white' : 'text-[#9299A6]'
                }`}
              >
                Demo
              </button>
              <button
                type="button"
                disabled={!user}
                onClick={() => setAccountType('SANDBOX_CASH')}
                className={`px-2.5 py-1 text-xs rounded cursor-pointer disabled:opacity-40 ${
                  accountType === 'SANDBOX_CASH' ? 'bg-[#16A34A] text-white' : 'text-[#9299A6]'
                }`}
              >
                Sandbox KES
              </button>
            </div>
            <div className="flex items-center gap-1.5 font-mono font-bold tabular-nums">
              <Wallet className="w-4 h-4 text-[#9299A6]" />
              <span>KSh {activeBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
            </div>
          </div>
        </div>

        {/* 6 Crash Game Selector Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {crashList.map((g) => {
            const v = CRASH_VISUALS[g.slug] || CRASH_VISUALS['rocket-rush'];
            const Icon = v.Icon;
            const active = g.slug === selectedSlug;
            return (
              <button
                key={g.slug}
                type="button"
                disabled={status === 'RUNNING'}
                onClick={() => {
                  setSelectedSlug(g.slug);
                  setStatus('IDLE');
                  setMultiplier(1.0);
                  setMessage(null);
                }}
                className={`p-3.5 rounded-lg border text-left transition-colors cursor-pointer disabled:opacity-50 ${
                  active
                    ? 'bg-[#1A1F2C] border-white/30 text-white'
                    : 'bg-[#141720] border-white/10 text-[#C5CAD3] hover:bg-[#1A1F2C]'
                }`}
              >
                <Icon className="w-4 h-4 mb-2" style={{ color: v.accent }} />
                <div className="font-display font-bold text-sm truncate">{g.name}</div>
                <div className="text-[11px] text-[#9299A6] font-mono tabular-nums mt-0.5">
                  {g.rtpPercent}% RTP
                </div>
              </button>
            );
          })}
        </div>

        {/* Active Crash Game Stage */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className={`lg:col-span-8 rounded-xl border border-white/10 bg-gradient-to-br ${theme.bgGrad} p-5 flex flex-col justify-between`}>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/10">
              <div>
                <h2 className="font-display font-bold text-xl text-white">
                  {activeGame?.name || 'Rocket Rush'}
                </h2>
                <div className="text-xs text-[#9299A6]">
                  {theme.craftLabel} · {activeGame?.tagline}
                </div>
              </div>
              <div className="flex items-center gap-2.5 text-xs font-mono tabular-nums overflow-x-auto">
                {history.slice(0, 8).map((val, i) => (
                  <span
                    key={i}
                    className={val >= 5 ? 'text-[#F12E3B] font-bold' : val >= 2 ? 'text-amber-400' : 'text-[#9299A6]'}
                  >
                    {val.toFixed(2)}x
                  </span>
                ))}
              </div>
            </div>

            <div className="relative my-4 h-[300px] w-full">
              <canvas
                ref={canvasRef}
                width={760}
                height={300}
                className="w-full h-full rounded-lg bg-[#080A10]/60 border border-white/5"
              />
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <div
                  className="font-mono font-bold text-5xl sm:text-6xl tabular-nums"
                  style={{ color: status === 'CRASHED' ? '#F12E3B' : status === 'CASHED' ? '#16A34A' : '#FFFFFF' }}
                >
                  {multiplier.toFixed(2)}x
                </div>
                <div className="text-xs uppercase tracking-widest text-[#C5CAD3] mt-2">
                  {status === 'IDLE' && 'Ready for Ignition'}
                  {status === 'RUNNING' && 'Ascent In Progress'}
                  {status === 'CASHED' && 'Safe Ejection Confirmed'}
                  {status === 'CRASHED' && 'Telemetry Signal Lost'}
                </div>
              </div>
            </div>

            {message && (
              <div className="px-4 py-2 rounded-md bg-[#080A10]/80 border border-white/10 text-xs text-white">
                {message}
              </div>
            )}
          </div>

          {/* Flight Controls Panel */}
          <div className="lg:col-span-4 rounded-xl bg-[#141720] border border-white/10 p-5 space-y-5">
            <h3 className="font-display font-bold text-lg text-white">Launch Controls</h3>

            <div className="space-y-2">
              <label className="text-xs text-[#C5CAD3]">Stake Amount (KES)</label>
              <input
                type="number"
                min={10}
                max={50000}
                value={stake}
                disabled={status === 'RUNNING'}
                onChange={(e) => setStake(Math.max(10, Number(e.target.value) || 10))}
                className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md font-mono text-sm text-white tabular-nums focus:outline-none focus:border-[#F12E3B]"
              />
              <div className="grid grid-cols-4 gap-1.5">
                {[50, 100, 500, 1000].map((v) => (
                  <button
                    key={v}
                    type="button"
                    disabled={status === 'RUNNING'}
                    onClick={() => setStake(v)}
                    className="py-1.5 text-xs font-mono tabular-nums bg-[#080A10] hover:bg-white/10 border border-white/10 rounded text-[#C5CAD3] cursor-pointer"
                  >
                    {v}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs text-[#C5CAD3]">Auto-Eject Multiplier (optional)</label>
              <input
                type="number"
                step="0.1"
                min="1.1"
                max="100"
                value={autoCashout}
                disabled={status === 'RUNNING'}
                onChange={(e) => setAutoCashout(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-md font-mono text-sm text-white tabular-nums focus:outline-none focus:border-[#F12E3B]"
              />
            </div>

            {status === 'RUNNING' ? (
              <button
                type="button"
                onClick={handleManualCashout}
                className="w-full py-4 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#080A10] font-display font-bold text-base cursor-pointer"
              >
                CASH OUT · KSh {(stake * multiplier).toFixed(2)}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleLaunch}
                className="w-full py-4 rounded-lg bg-[#F12E3B] hover:bg-[#D9202D] text-white font-display font-bold text-base cursor-pointer"
              >
                LAUNCH {activeGame?.name.toUpperCase()}
              </button>
            )}

            <div className="pt-3 border-t border-white/10 text-xs text-[#9299A6] leading-relaxed">
              {activeGame?.description}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
