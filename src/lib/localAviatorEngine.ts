import type {
  ActiveRoundBet,
  AnalyticsSummary,
  AviatorSnapshot,
  ChatMessage,
  NextOddPrediction,
  RecentCrashItem,
} from '../types.ts';

const HEDGING_STORAGE_KEY = 'avx_admin_hedging_v2';

function generateCrashMultiplier(hedgingFactorPct = 25.0): number {
  const edge = Math.max(0.01, Math.min(0.25, hedgingFactorPct / 100));
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const u = buf[0] / 4294967296;
  if (u < edge) return 1.0;
  const raw = (1 - edge) / (1 - u);
  return Math.max(1.0, Math.min(50.0, Number(raw.toFixed(2))));
}

function randomHex(len = 16): string {
  const bytes = new Uint8Array(Math.ceil(len / 2));
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, len);
}

function createInitialHistory(startRound: number): RecentCrashItem[] {
  const list: RecentCrashItem[] = [];
  const now = Date.now();
  for (let i = 0; i < 30; i++) {
    const rNum = startRound - 1 - i;
    list.push({
      roundNumber: rNum,
      crashMultiplier: generateCrashMultiplier(),
      serverSeedHash: randomHex(32),
      crashedAt: new Date(now - (i + 1) * 14000).toISOString(),
    });
  }
  return list;
}

export function computeLocalAnalytics(recentCrashes: RecentCrashItem[]): AnalyticsSummary {
  const crashes = recentCrashes.length > 0 ? recentCrashes : createInitialHistory(10041);
  const vals = crashes.map((r) => Number(r.crashMultiplier));
  const n = vals.length || 1;
  const sorted = [...vals].sort((a, b) => a - b);
  const sum = vals.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const median =
    vals.length % 2 === 1
      ? sorted[Math.floor(vals.length / 2)]
      : (sorted[vals.length / 2 - 1] + sorted[vals.length / 2]) / 2;
  const variance = vals.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / n;
  const stdDev = Math.sqrt(variance);

  const cUnder2 = vals.filter((v) => v < 2).length;
  const c2to5 = vals.filter((v) => v >= 2 && v < 5).length;
  const c5to10 = vals.filter((v) => v >= 5 && v < 10).length;
  const c10plus = vals.filter((v) => v >= 10).length;

  const buckets = [
    { label: '1.00x – 1.99x', count: cUnder2, pct: Number(((cUnder2 / n) * 100).toFixed(1)) },
    { label: '2.00x – 4.99x', count: c2to5, pct: Number(((c2to5 / n) * 100).toFixed(1)) },
    { label: '5.00x – 9.99x', count: c5to10, pct: Number(((c5to10 / n) * 100).toFixed(1)) },
    { label: '10.00x+', count: c10plus, pct: Number(((c10plus / n) * 100).toFixed(1)) },
  ];

  const chronological = [...crashes].reverse();
  const trendSeries = chronological.slice(-30).map((r, idx, arr) => {
    const windowSlice = arr.slice(Math.max(0, idx - 4), idx + 1);
    const rollingAvg =
      windowSlice.reduce((a, b) => a + b.crashMultiplier, 0) / windowSlice.length;
    return {
      round: r.roundNumber,
      multiplier: Number(r.crashMultiplier.toFixed(2)),
      rollingAvg: Number(rollingAvg.toFixed(2)),
    };
  });

  return {
    sampleSize: vals.length,
    mean: Number(mean.toFixed(2)),
    median: Number(median.toFixed(2)),
    maxMultiplier: Math.max(...vals),
    minMultiplier: Math.min(...vals),
    stdDev: Number(stdDev.toFixed(2)),
    under2xPct: Number(((cUnder2 / n) * 100).toFixed(1)),
    between2xAnd5xPct: Number(((c2to5 / n) * 100).toFixed(1)),
    between5xAnd10xPct: Number(((c5to10 / n) * 100).toFixed(1)),
    above10xPct: Number(((c10plus / n) * 100).toFixed(1)),
    buckets,
    trendSeries,
    recentRounds: crashes.slice(0, 30).map((r, idx) => ({
      id: idx + 1,
      roundNumber: r.roundNumber,
      crashMultiplier: r.crashMultiplier,
      serverSeedHash: r.serverSeedHash,
      playerCount: 16 + (r.roundNumber % 19),
      totalStaked: (16 + (r.roundNumber % 19)) * 250,
      totalPayout: Number(((16 + (r.roundNumber % 19)) * 250 * Math.min(r.crashMultiplier, 2.2) * 0.45).toFixed(2)),
      startedAt: r.crashedAt,
    })),
    popularGames: [
      {
        name: 'Aviator X',
        slug: 'aviator-x',
        category: 'FLAGSHIP',
        rounds: crashes[0]?.roundNumber ?? 10041,
        rtp: 75,
      },
    ],
  };
}

export function computeLocalNextOddPrediction(
  recentCrashes: RecentCrashItem[],
  source: 'AI' | 'STATISTICAL' = 'STATISTICAL',
): NextOddPrediction {
  const vals =
    recentCrashes.length > 0
      ? recentCrashes.map((r) => Number(r.crashMultiplier))
      : [1.45, 2.18, 1.12, 3.4, 1.88, 5.2, 1.32, 2.05];
  const last5 = vals.slice(0, 5);
  const last5Avg = Number((last5.reduce((a, b) => a + b, 0) / last5.length).toFixed(2));
  let lowStreakCount = 0;
  for (const v of vals) {
    if (v < 2.0) lowStreakCount++;
    else break;
  }

  const sorted = [...vals].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 1.85;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;

  let estimatedOdd = Number(((median * 0.55 + Math.min(mean, 4.2) * 0.45) + lowStreakCount * 0.14).toFixed(2));
  estimatedOdd = Math.max(1.25, Math.min(4.8, estimatedOdd));
  const safeCashout = Number(Math.max(1.2, Math.min(estimatedOdd * 0.72, 2.4)).toFixed(2));
  const lowBand = Number(Math.max(1.15, estimatedOdd * 0.75).toFixed(2));
  const highBand = Number((estimatedOdd * 1.35).toFixed(2));

  const under2Pct = (vals.filter((v) => v < 2).length / vals.length) * 100;
  const riskLevel: NextOddPrediction['riskLevel'] =
    under2Pct > 62 ? 'HIGH' : under2Pct > 48 ? 'MODERATE' : 'LOW';
  const confidenceScore = Math.max(
    52,
    Math.min(82, Math.round(68 - Math.abs(under2Pct - 52) * 0.45 + Math.min(lowStreakCount, 4) * 2.5)),
  );
  const roundTarget = (recentCrashes[0]?.roundNumber ?? 10040) + 1;

  const pctOver = (threshold: number) =>
    Math.round((vals.filter((v) => v >= threshold).length / vals.length) * 100);

  return {
    roundTarget,
    estimatedOdd,
    safeCashout,
    oddRange: `${lowBand.toFixed(2)}x – ${highBand.toFixed(2)}x`,
    confidenceScore,
    riskLevel,
    signalLabel:
      lowStreakCount >= 3
        ? 'REBOUND WATCH'
        : riskLevel === 'HIGH'
          ? 'CONSERVATIVE EXIT'
          : 'BALANCED MOMENTUM',
    reasoning: `Analyzed the last ${vals.length} live Aviator rounds (last 5 avg ${last5Avg.toFixed(2)}x, median ${median.toFixed(2)}x, current <2x streak: ${lowStreakCount}). Suggested safe exit at ${safeCashout.toFixed(2)}x with target zone around ${estimatedOdd.toFixed(2)}x.`,
    probabilities: {
      over1_5x: Math.max(45, Math.min(82, pctOver(1.5))),
      over2x: Math.max(30, Math.min(68, pctOver(2))),
      over3x: Math.max(18, Math.min(48, pctOver(3))),
      over5x: Math.max(8, Math.min(28, pctOver(5))),
      over10x: Math.max(3, Math.min(15, pctOver(10))),
    },
    generatedAt: new Date().toISOString(),
    source,
    feedLabel: 'AVIATOR X Live Feed',
  };
}

type SnapshotListener = (snapshot: AviatorSnapshot) => void;
type CrashListener = (recentCrashes: RecentCrashItem[]) => void;
type BalanceDeltaListener = (delta: number, accountType: 'DEMO' | 'SANDBOX_CASH') => void;
type AutoCashoutListener = (bet: ActiveRoundBet) => void;

const SIM_HANDLES = [
  'd***5', 'k***2', 'm***9', 'b***4', 'j***7', 's***1', 'a***8', 'n***3',
  'p***6', 'r***0', 't***5', 'w***2', 'e***9', 'c***4', 'o***7', 'v***1',
  'f***8', 'h***3', 'l***6', 'g***0', 'z***5', 'u***2', 'y***9', 'q***4',
];

const SIM_STAKES = [10, 20, 50, 100, 150, 200, 250, 500, 1000, 2000, 5000];

class LocalAviatorEngine {
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private phase: AviatorSnapshot['phase'] = 'BETTING';
  private roundNumber = 10041;
  private multiplier = 1.0;
  private crashPoint = 2.45;
  private countdownMs = 4500;
  private phaseStartedAt = Date.now();
  private serverSeedHash = randomHex(32);
  private bets: Map<string, ActiveRoundBet> = new Map();
  private previousBets: ActiveRoundBet[] = [];
  private previousCrashMultiplier = 1.74;
  private recentCrashes: RecentCrashItem[] = createInitialHistory(10041);
  private chatMessages: ChatMessage[] = [
    {
      id: 'sys-1',
      displayName: 'AVIATOR X Tower',
      text: 'Flight deck online. Place your bets before takeoff!',
      timestamp: new Date().toISOString(),
    },
  ];
  private onSnapshot: SnapshotListener | null = null;
  private onCrash: CrashListener | null = null;
  private onBalanceDelta: BalanceDeltaListener | null = null;
  private onAutoCashout: AutoCashoutListener | null = null;
  private hedgingFactor = 25.0;
  private maxPayoutCapKes = 500000;

  constructor() {
    try {
      const saved = localStorage.getItem(HEDGING_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { hedgingFactor?: number; maxPayoutCapKes?: number };
        if (typeof parsed.hedgingFactor === 'number') {
          this.hedgingFactor = Math.max(1.0, Math.min(25.0, parsed.hedgingFactor));
        }
        if (typeof parsed.maxPayoutCapKes === 'number') {
          this.maxPayoutCapKes = Math.max(10000, Math.min(10000000, parsed.maxPayoutCapKes));
        }
      }
    } catch {
      // Ignore storage errors
    }
    this.previousCrashMultiplier = this.recentCrashes[0]?.crashMultiplier ?? 1.74;
  }

  public getHedgingConfig() {
    return {
      hedgingFactor: this.hedgingFactor,
      effectiveRtpPercent: Number((100 - this.hedgingFactor).toFixed(1)),
      maxPayoutCapKes: this.maxPayoutCapKes,
    };
  }

  public setHedgingConfig(config: { hedgingFactor?: number; maxPayoutCapKes?: number }) {
    if (typeof config.hedgingFactor === 'number' && Number.isFinite(config.hedgingFactor)) {
      this.hedgingFactor = Number(Math.max(1.0, Math.min(25.0, config.hedgingFactor)).toFixed(1));
    }
    if (typeof config.maxPayoutCapKes === 'number' && Number.isFinite(config.maxPayoutCapKes)) {
      this.maxPayoutCapKes = Math.round(Math.max(10000, Math.min(10000000, config.maxPayoutCapKes)));
    }
    try {
      localStorage.setItem(
        HEDGING_STORAGE_KEY,
        JSON.stringify({
          hedgingFactor: this.hedgingFactor,
          maxPayoutCapKes: this.maxPayoutCapKes,
        }),
      );
    } catch {
      // Ignore storage errors
    }
    return this.getHedgingConfig();
  }

  public isRunning(): boolean {
    return this.running;
  }

  public start(handlers: {
    onSnapshot: SnapshotListener;
    onCrash: CrashListener;
    onBalanceDelta?: BalanceDeltaListener;
    onAutoCashout?: AutoCashoutListener;
  }) {
    this.onSnapshot = handlers.onSnapshot;
    this.onCrash = handlers.onCrash;
    this.onBalanceDelta = handlers.onBalanceDelta ?? null;
    this.onAutoCashout = handlers.onAutoCashout ?? null;
    if (this.running) {
      this.emitSnapshot();
      return;
    }
    this.running = true;
    this.beginBettingPhase();
    this.emitSnapshot();
    this.onCrash?.(this.recentCrashes);
    this.timer = setInterval(() => this.tick(), 60);
  }

  public stop() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public getPreviousRound(): { crashMultiplier: number; bets: ActiveRoundBet[] } {
    return {
      crashMultiplier: this.previousCrashMultiplier,
      bets: this.previousBets,
    };
  }

  public getSnapshot(): AviatorSnapshot {
    return {
      phase: this.phase,
      roundNumber: this.roundNumber,
      multiplier: this.multiplier,
      countdownMs: this.countdownMs,
      serverSeedHash: this.serverSeedHash,
      connectedClients: 128 + (this.roundNumber % 47),
      bets: Array.from(this.bets.values()),
      recentCrashes: this.recentCrashes,
      chatMessages: this.chatMessages,
    };
  }

  public getRecentCrashes(): RecentCrashItem[] {
    return this.recentCrashes;
  }

  public sendChat(displayName: string, text: string) {
    const clean = text.trim().slice(0, 180);
    if (!clean) return;
    this.chatMessages = [
      ...this.chatMessages.slice(-29),
      {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        displayName: displayName || 'Pilot',
        text: clean,
        timestamp: new Date().toISOString(),
      },
    ];
    this.emitSnapshot();
  }

  public placeBet(params: {
    uid: string;
    displayName: string;
    slot: 1 | 2;
    stake: number;
    accountType: 'DEMO' | 'SANDBOX_CASH';
    autoCashoutAt: number | null;
  }): { ok: true; bet: ActiveRoundBet } | { ok: false; error: string } {
    if (this.phase !== 'BETTING') {
      return { ok: false, error: 'Betting window closed. Your bet will queue for the next round.' };
    }
    const key = `${params.uid}:${params.slot}`;
    if (this.bets.has(key)) {
      return { ok: false, error: 'Bet already placed for this slot.' };
    }
    const bet: ActiveRoundBet = {
      betId: key,
      uid: params.uid,
      displayName: params.displayName,
      slot: params.slot,
      stake: Number(params.stake.toFixed(2)),
      accountType: params.accountType,
      autoCashoutAt:
        params.autoCashoutAt && params.autoCashoutAt >= 1.05
          ? Number(params.autoCashoutAt.toFixed(2))
          : null,
      status: 'ACTIVE',
      cashoutMultiplier: null,
      payout: 0,
    };
    this.bets.set(key, bet);
    this.emitSnapshot();
    return { ok: true, bet };
  }

  public cancelBet(params: {
    uid: string;
    slot: 1 | 2;
  }): { ok: true; refundedStake: number; accountType: 'DEMO' | 'SANDBOX_CASH' } | { ok: false; error: string } {
    if (this.phase !== 'BETTING') {
      return { ok: false, error: 'Cannot cancel bet after takeoff.' };
    }
    const key = `${params.uid}:${params.slot}`;
    const existing = this.bets.get(key);
    if (!existing || existing.status !== 'ACTIVE') {
      return { ok: false, error: 'No active bet to cancel.' };
    }
    this.bets.delete(key);
    this.emitSnapshot();
    return { ok: true, refundedStake: existing.stake, accountType: existing.accountType };
  }

  public cashOut(params: {
    uid: string;
    slot: 1 | 2;
  }): { ok: true; bet: ActiveRoundBet } | { ok: false; error: string } {
    if (this.phase !== 'FLYING') {
      return { ok: false, error: 'Cashout is only available while flying.' };
    }
    const key = `${params.uid}:${params.slot}`;
    const bet = this.bets.get(key);
    if (!bet || bet.status !== 'ACTIVE') {
      return { ok: false, error: 'No active bet found for this slot.' };
    }
    const payout = Math.min(
      this.maxPayoutCapKes,
      Number((bet.stake * this.multiplier).toFixed(2)),
    );
    bet.status = 'CASHED_OUT';
    bet.cashoutMultiplier = this.multiplier;
    bet.payout = payout;
    this.emitSnapshot();
    return { ok: true, bet };
  }

  private seedAmbientPlayers() {
    const count = 14 + (this.roundNumber % 9);
    for (let i = 0; i < count; i++) {
      const handle = SIM_HANDLES[(this.roundNumber + i * 3) % SIM_HANDLES.length];
      const stake = SIM_STAKES[(this.roundNumber * 5 + i * 7) % SIM_STAKES.length];
      const targetMult = Number(
        (1.18 + (((this.roundNumber * 13 + i * 19) % 42) / 10)).toFixed(2),
      );
      const simKey = `sim-${this.roundNumber}-${i}:1`;
      this.bets.set(simKey, {
        betId: simKey,
        uid: `sim-${i}`,
        displayName: handle,
        slot: 1,
        stake,
        accountType: 'DEMO',
        autoCashoutAt: targetMult,
        status: 'ACTIVE',
        cashoutMultiplier: null,
        payout: 0,
      });
    }
  }

  private beginBettingPhase() {
    if (this.bets.size > 0) {
      this.previousBets = Array.from(this.bets.values()).map((b) => ({ ...b }));
      this.previousCrashMultiplier = this.recentCrashes[0]?.crashMultiplier ?? this.crashPoint;
    }
    this.phase = 'BETTING';
    this.multiplier = 1.0;
    this.countdownMs = 5000;
    this.phaseStartedAt = Date.now();
    this.serverSeedHash = randomHex(32);
    this.crashPoint = generateCrashMultiplier(this.hedgingFactor);
    this.bets.clear();
    this.seedAmbientPlayers();
  }

  private tick() {
    const elapsed = Date.now() - this.phaseStartedAt;

    if (this.phase === 'BETTING') {
      this.countdownMs = Math.max(0, 5000 - elapsed);
      if (this.countdownMs <= 0) {
        this.phase = 'FLYING';
        this.multiplier = 1.0;
        this.phaseStartedAt = Date.now();
      }
      this.emitSnapshot();
      return;
    }

    if (this.phase === 'FLYING') {
      const sec = elapsed / 1000;
      const nextMult = Number(Math.exp(0.068 * sec).toFixed(2));

      // Process auto-cashouts before checking crash
      for (const bet of this.bets.values()) {
        if (
          bet.status === 'ACTIVE' &&
          bet.autoCashoutAt &&
          nextMult >= bet.autoCashoutAt &&
          bet.autoCashoutAt <= this.crashPoint
        ) {
          const payout = Math.min(
            this.maxPayoutCapKes,
            Number((bet.stake * bet.autoCashoutAt).toFixed(2)),
          );
          bet.status = 'CASHED_OUT';
          bet.cashoutMultiplier = bet.autoCashoutAt;
          bet.payout = payout;
          if (!bet.betId.startsWith('sim-')) {
            this.onBalanceDelta?.(payout, bet.accountType);
            this.onAutoCashout?.({ ...bet });
          }
        }
      }

      if (nextMult >= this.crashPoint) {
        this.phase = 'CRASHED';
        this.multiplier = this.crashPoint;
        this.phaseStartedAt = Date.now();
        for (const bet of this.bets.values()) {
          if (bet.status === 'ACTIVE') {
            bet.status = 'LOST';
          }
        }
        this.recentCrashes = [
          {
            roundNumber: this.roundNumber,
            crashMultiplier: this.crashPoint,
            serverSeedHash: this.serverSeedHash,
            crashedAt: new Date().toISOString(),
          },
          ...this.recentCrashes,
        ].slice(0, 40);
        this.emitSnapshot();
        this.onCrash?.(this.recentCrashes);
        return;
      }

      this.multiplier = nextMult;
      this.emitSnapshot();
      return;
    }

    if (this.phase === 'CRASHED' && elapsed >= 3200) {
      this.roundNumber += 1;
      this.beginBettingPhase();
      this.emitSnapshot();
    }
  }

  private emitSnapshot() {
    this.onSnapshot?.(this.getSnapshot());
  }
}

export const localAviatorEngine = new LocalAviatorEngine();
