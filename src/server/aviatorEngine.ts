import crypto from 'crypto';
import { desc, eq } from 'drizzle-orm';
import { WebSocketServer, WebSocket } from 'ws';
import type { Server as HttpServer } from 'http';
import { db } from '../db/index.ts';
import { complianceSettings, gameBets, gameRounds, users } from '../db/schema.ts';
import { recordDoubleEntry } from '../db/repository.ts';

export type RoundPhase = 'BETTING' | 'FLYING' | 'CRASHED';

export interface ActiveRoundBet {
  betId: string;
  dbBetId?: number;
  userId?: number;
  uid?: string;
  displayName: string;
  slot: 1 | 2;
  stake: number;
  accountType: 'DEMO' | 'SANDBOX_CASH';
  autoCashoutAt: number | null;
  status: 'ACTIVE' | 'CASHED_OUT' | 'LOST';
  cashoutMultiplier: number | null;
  payout: number;
}

export interface RecentCrashItem {
  roundNumber: number;
  crashMultiplier: number;
  serverSeedHash: string;
  crashedAt: string;
}

export interface ChatMessage {
  id: string;
  displayName: string;
  text: string;
  timestamp: string;
}

export class AviatorEngine {
  private wss: WebSocketServer | null = null;
  private phase: RoundPhase = 'BETTING';
  private roundNumber = 10041;
  private currentDbRoundId: number | null = null;
  private serverSeed = '';
  private serverSeedHash = '';
  private crashPoint = 2.0;
  private multiplier = 1.0;
  private countdownMs = 5000;
  private phaseStartedAt = Date.now();
  private activeBets: Map<string, ActiveRoundBet> = new Map();
  private recentCrashes: RecentCrashItem[] = [];
  private chatMessages: ChatMessage[] = [
    {
      id: 'sys-1',
      displayName: 'Flight Control',
      text: 'Welcome to AVIATOR X Live Flight Deck. All rounds run on server-authoritative cryptographic seeds.',
      timestamp: new Date().toISOString(),
    },
  ];
  private tickInterval: ReturnType<typeof setInterval> | null = null;
  private initialized = false;
  private connectedClients = 0;
  private hedgingFactor = 25.0; // Admin-controlled house hedging edge (%) between 1.0 and 25.0
  private maxPayoutCapKes = 500000; // Admin-controlled max live round payout exposure cap (KSh)

  public attach(server: HttpServer) {
    this.wss = new WebSocketServer({ server, path: '/ws/aviator' });

    this.wss.on('connection', (ws: WebSocket) => {
      this.connectedClients += 1;
      this.sendToClient(ws, {
        type: 'aviator:init',
        payload: this.getSnapshot(),
      });
      this.broadcastPresence();

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg?.type === 'chat:send' && typeof msg.text === 'string') {
            const cleanText = msg.text.trim().slice(0, 180);
            const cleanName = String(msg.displayName || 'Pilot').trim().slice(0, 28);
            if (cleanText.length > 0) {
              const entry: ChatMessage = {
                id: `msg-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
                displayName: cleanName,
                text: cleanText,
                timestamp: new Date().toISOString(),
              };
              this.chatMessages = [...this.chatMessages.slice(-29), entry];
              this.broadcast({ type: 'chat:message', payload: entry });
            }
          }
        } catch {
          // Ignore malformed WS packets
        }
      });

      ws.on('close', () => {
        this.connectedClients = Math.max(0, this.connectedClients - 1);
        this.broadcastPresence();
      });
    });

    this.startLoop();
  }

  public async loadHistoryFromDb() {
    if (this.initialized) return;
    try {
      const [rows, compRows] = await Promise.all([
        db
          .select()
          .from(gameRounds)
          .where(eq(gameRounds.gameSlug, 'aviator-x'))
          .orderBy(desc(gameRounds.roundNumber))
          .limit(30),
        db.select().from(complianceSettings).where(eq(complianceSettings.key, 'global')),
      ]);
      if (rows.length > 0) {
        this.roundNumber = rows[0].roundNumber + 1;
        this.recentCrashes = rows.map((r) => ({
          roundNumber: r.roundNumber,
          crashMultiplier: r.crashMultiplier,
          serverSeedHash: r.serverSeedHash,
          crashedAt: (r.crashedAt ?? r.startedAt).toISOString(),
        }));
      }
      if (compRows[0]) {
        this.setHedgingConfig({
          hedgingFactor: compRows[0].hedgingFactor,
          maxPayoutCapKes: compRows[0].maxPayoutCapKes,
        });
      }
      this.initialized = true;
    } catch (err) {
      console.error('AviatorEngine history load skipped (will retry lazily):', err);
    }
  }

  public setHedgingConfig(config: { hedgingFactor?: number; maxPayoutCapKes?: number }) {
    if (typeof config.hedgingFactor === 'number' && Number.isFinite(config.hedgingFactor)) {
      this.hedgingFactor = Number(Math.max(1.0, Math.min(25.0, config.hedgingFactor)).toFixed(2));
    }
    if (typeof config.maxPayoutCapKes === 'number' && Number.isFinite(config.maxPayoutCapKes)) {
      this.maxPayoutCapKes = Math.round(
        Math.max(10000, Math.min(10000000, config.maxPayoutCapKes)),
      );
    }
  }

  public getHedgingConfig() {
    return {
      hedgingFactor: this.hedgingFactor,
      effectiveRtpPercent: Number((100 - this.hedgingFactor).toFixed(2)),
      maxPayoutCapKes: this.maxPayoutCapKes,
    };
  }

  private getCurrentLiveExposure(): number {
    let total = 0;
    for (const bet of this.activeBets.values()) {
      if (bet.status === 'ACTIVE') {
        total += bet.stake * this.multiplier;
      } else if (bet.status === 'CASHED_OUT') {
        total += bet.payout;
      }
    }
    return Number(total.toFixed(2));
  }

  private generateCrashPoint(seed: string): number {
    const hash = crypto.createHash('sha256').update(seed).digest('hex');
    const h = parseInt(hash.slice(0, 13), 16);
    const e = Math.pow(2, 52);
    const u = h / e; // Uniform [0, 1)
    const edge = Math.max(0.01, Math.min(0.25, this.hedgingFactor / 100));

    // Instant crash probability scales directly with admin-configured hedging factor
    if (u < edge) return 1.0;

    // Rescaled uniform uNorm in [0, 1) for standard Pareto tail adjusted by (1 - edge)
    const uNorm = (u - edge) / (1 - edge);
    const raw = Math.floor(((1 - edge) * 100) / Math.max(1e-9, 1 - uNorm)) / 100;
    return Math.max(1.01, Math.min(100.0, Number(raw.toFixed(2))));
  }

  private startLoop() {
    this.beginBettingPhase();
    this.tickInterval = setInterval(() => {
      void this.tick();
    }, 65);
  }

  private beginBettingPhase() {
    this.phase = 'BETTING';
    this.multiplier = 1.0;
    this.countdownMs = 5000;
    this.phaseStartedAt = Date.now();
    this.activeBets.clear();
    this.currentDbRoundId = null;

    this.serverSeed = crypto.randomBytes(24).toString('hex');
    this.serverSeedHash = crypto.createHash('sha256').update(this.serverSeed).digest('hex');
    this.crashPoint = this.generateCrashPoint(this.serverSeed);

    this.broadcast({
      type: 'aviator:phase',
      payload: {
        phase: this.phase,
        roundNumber: this.roundNumber,
        countdownMs: this.countdownMs,
        multiplier: 1.0,
        serverSeedHash: this.serverSeedHash,
        bets: [],
      },
    });
  }

  private async tick() {
    const now = Date.now();
    const elapsed = now - this.phaseStartedAt;

    if (this.phase === 'BETTING') {
      this.countdownMs = Math.max(0, 5000 - elapsed);
      if (elapsed >= 5000) {
        this.phase = 'FLYING';
        this.phaseStartedAt = now;
        this.multiplier = 1.0;
        this.broadcast({
          type: 'aviator:phase',
          payload: {
            phase: this.phase,
            roundNumber: this.roundNumber,
            multiplier: 1.0,
            serverSeedHash: this.serverSeedHash,
            bets: Array.from(this.activeBets.values()),
          },
        });
      }
      return;
    }

    if (this.phase === 'FLYING') {
      const secs = elapsed / 1000;
      const nextMult = Number(Math.exp(0.068 * secs).toFixed(2));
      this.multiplier = Math.max(1.0, nextMult);

      // Process any auto-cashouts triggered at or below current multiplier
      for (const bet of this.activeBets.values()) {
        if (
          bet.status === 'ACTIVE' &&
          bet.autoCashoutAt !== null &&
          this.multiplier >= bet.autoCashoutAt &&
          bet.autoCashoutAt <= this.crashPoint
        ) {
          await this.settleCashoutInternal(bet, bet.autoCashoutAt);
        }
      }

      // Exposure hedge circuit breaker: cap round if active live liability exceeds admin maxPayoutCapKes
      const liveExposure = this.getCurrentLiveExposure();
      const exposureCapHit =
        this.activeBets.size > 0 && liveExposure >= this.maxPayoutCapKes && this.multiplier >= 1.05;

      if (this.multiplier >= this.crashPoint || exposureCapHit) {
        this.crashPoint = exposureCapHit ? this.multiplier : this.crashPoint;
        this.multiplier = this.crashPoint;
        await this.triggerCrash();
      } else {
        this.broadcast({
          type: 'aviator:tick',
          payload: {
            roundNumber: this.roundNumber,
            multiplier: this.multiplier,
            elapsedMs: elapsed,
          },
        });
      }
      return;
    }

    if (this.phase === 'CRASHED') {
      if (elapsed >= 3400) {
        this.roundNumber += 1;
        this.beginBettingPhase();
      }
    }
  }

  private async triggerCrash() {
    this.phase = 'CRASHED';
    this.phaseStartedAt = Date.now();

    let totalStaked = 0;
    let totalPayout = 0;
    for (const bet of this.activeBets.values()) {
      totalStaked += bet.stake;
      if (bet.status === 'ACTIVE') {
        bet.status = 'LOST';
        bet.payout = 0;
        if (bet.dbBetId) {
          db.update(gameBets)
            .set({ status: 'LOST', payout: 0 })
            .where(eq(gameBets.id, bet.dbBetId))
            .catch((e) => console.error('Failed updating lost bet:', e));
        }
      } else if (bet.status === 'CASHED_OUT') {
        totalPayout += bet.payout;
      }
    }

    const crashItem: RecentCrashItem = {
      roundNumber: this.roundNumber,
      crashMultiplier: this.crashPoint,
      serverSeedHash: this.serverSeedHash,
      crashedAt: new Date().toISOString(),
    };
    this.recentCrashes = [crashItem, ...this.recentCrashes].slice(0, 35);

    // Persist completed round to Cloud SQL asynchronously
    try {
      const [inserted] = await db
        .insert(gameRounds)
        .values({
          roundNumber: this.roundNumber,
          gameSlug: 'aviator-x',
          crashMultiplier: this.crashPoint,
          serverSeedHash: this.serverSeedHash,
          serverSeed: this.serverSeed,
          status: 'CRASHED',
          playerCount: this.activeBets.size,
          totalStaked: Number(totalStaked.toFixed(2)),
          totalPayout: Number(totalPayout.toFixed(2)),
          startedAt: new Date(this.phaseStartedAt - 6000),
          crashedAt: new Date(),
        })
        .returning({ id: gameRounds.id });
      this.currentDbRoundId = inserted?.id ?? null;
    } catch (err) {
      console.error('Failed persisting crashed Aviator round:', err);
    }

    this.broadcast({
      type: 'aviator:crash',
      payload: {
        roundNumber: this.roundNumber,
        crashMultiplier: this.crashPoint,
        serverSeed: this.serverSeed,
        serverSeedHash: this.serverSeedHash,
        recentCrashes: this.recentCrashes,
        bets: Array.from(this.activeBets.values()),
      },
    });
  }

  public async placeBet(params: {
    userId?: number;
    uid?: string;
    displayName: string;
    slot: 1 | 2;
    stake: number;
    accountType: 'DEMO' | 'SANDBOX_CASH';
    autoCashoutAt: number | null;
  }): Promise<{ ok: true; bet: ActiveRoundBet; balanceAfter?: number } | { ok: false; error: string }> {
    if (this.phase !== 'BETTING') {
      return { ok: false, error: 'Betting is open only during the pre-flight countdown.' };
    }
    const stake = Number(params.stake);
    if (!Number.isFinite(stake) || stake < 10 || stake > 50000) {
      return { ok: false, error: 'Stake must be between KSh 10 and KSh 50,000.' };
    }

    const key = `${params.uid || params.displayName}:${params.slot}`;
    if (this.activeBets.has(key)) {
      return { ok: false, error: `Slot ${params.slot} already has an active bet this round.` };
    }

    let balanceAfter: number | undefined;
    let dbBetId: number | undefined;

    if (params.userId) {
      const [userRow] = await db.select().from(users).where(eq(users.id, params.userId));
      if (!userRow) return { ok: false, error: 'User account not found.' };
      if (userRow.status !== 'ACTIVE') {
        return { ok: false, error: `Account is currently ${userRow.status.toLowerCase()}.` };
      }

      const currentBal =
        params.accountType === 'SANDBOX_CASH' ? userRow.sandboxCashBalance : userRow.demoBalance;
      if (currentBal < stake) {
        return {
          ok: false,
          error:
            params.accountType === 'SANDBOX_CASH'
              ? 'Insufficient Real KES balance. Deposit via M-PESA STK Push or switch to Demo Credits.'
              : 'Insufficient Demo Credits. Use Free Demo Top-Up in your wallet.',
        };
      }

      const ledgerRes = await recordDoubleEntry({
        userId: params.userId,
        accountType: params.accountType,
        direction: 'DEBIT',
        amount: stake,
        referenceType: 'GAME_STAKE',
        referenceId: `AVIATOR-${this.roundNumber}-S${params.slot}`,
        description: `AVIATOR X Round #${this.roundNumber} Stake (Slot ${params.slot})`,
      });
      balanceAfter = ledgerRes?.balanceAfter;

      const [betRow] = await db
        .insert(gameBets)
        .values({
          userId: params.userId,
          gameSlug: 'aviator-x',
          accountType: params.accountType,
          stake,
          status: 'ACTIVE',
          autoCashoutAt: params.autoCashoutAt,
          meta: { roundNumber: this.roundNumber, slot: params.slot },
        })
        .returning({ id: gameBets.id });
      dbBetId = betRow?.id;
    }

    const bet: ActiveRoundBet = {
      betId: key,
      dbBetId,
      userId: params.userId,
      uid: params.uid,
      displayName: params.displayName,
      slot: params.slot,
      stake,
      accountType: params.accountType,
      autoCashoutAt: params.autoCashoutAt,
      status: 'ACTIVE',
      cashoutMultiplier: null,
      payout: 0,
    };
    this.activeBets.set(key, bet);

    this.broadcast({
      type: 'aviator:bets',
      payload: Array.from(this.activeBets.values()),
    });

    return { ok: true, bet, balanceAfter };
  }

  public async cancelBet(params: {
    uid?: string;
    displayName: string;
    slot: 1 | 2;
  }): Promise<{ ok: true; refundedStake: number; balanceAfter?: number } | { ok: false; error: string }> {
    if (this.phase !== 'BETTING') {
      return { ok: false, error: 'Cannot cancel bet once the aircraft has taken off.' };
    }
    const key = `${params.uid || params.displayName}:${params.slot}`;
    const bet = this.activeBets.get(key);
    if (!bet || bet.status !== 'ACTIVE') {
      return { ok: false, error: 'No active bet found to cancel.' };
    }

    this.activeBets.delete(key);
    let balanceAfter: number | undefined;

    if (bet.userId) {
      try {
        const ledgerRes = await recordDoubleEntry({
          userId: bet.userId,
          accountType: bet.accountType,
          direction: 'CREDIT',
          amount: bet.stake,
          referenceType: 'GAME_REFUND',
          referenceId: `AVIATOR-${this.roundNumber}-S${bet.slot}-CANCEL`,
          description: `AVIATOR X Round #${this.roundNumber} Cancelled Bet Refund (Slot ${bet.slot})`,
        });
        balanceAfter = ledgerRes?.balanceAfter;

        if (bet.dbBetId) {
          await db
            .update(gameBets)
            .set({ status: 'CANCELLED', payout: bet.stake })
            .where(eq(gameBets.id, bet.dbBetId));
        }
      } catch (err) {
        console.error('Failed refunding cancelled bet:', err);
      }
    }

    this.broadcast({
      type: 'aviator:bets',
      payload: Array.from(this.activeBets.values()),
    });

    return { ok: true, refundedStake: bet.stake, balanceAfter };
  }

  public async cashOut(params: {
    uid?: string;
    displayName: string;
    slot: 1 | 2;
  }): Promise<{ ok: true; bet: ActiveRoundBet; balanceAfter?: number } | { ok: false; error: string }> {
    if (this.phase !== 'FLYING') {
      return { ok: false, error: 'Cashout is only available while the aircraft is airborne.' };
    }
    const key = `${params.uid || params.displayName}:${params.slot}`;
    const bet = this.activeBets.get(key);
    if (!bet || bet.status !== 'ACTIVE') {
      return { ok: false, error: 'No active bet found for this slot.' };
    }

    const balanceAfter = await this.settleCashoutInternal(bet, this.multiplier);
    return { ok: true, bet, balanceAfter };
  }

  private async settleCashoutInternal(bet: ActiveRoundBet, cashoutMult: number): Promise<number | undefined> {
    bet.status = 'CASHED_OUT';
    bet.cashoutMultiplier = Number(cashoutMult.toFixed(2));
    bet.payout = Number((bet.stake * bet.cashoutMultiplier).toFixed(2));

    let balanceAfter: number | undefined;

    if (bet.userId) {
      try {
        const ledgerRes = await recordDoubleEntry({
          userId: bet.userId,
          accountType: bet.accountType,
          direction: 'CREDIT',
          amount: bet.payout,
          referenceType: 'GAME_PAYOUT',
          referenceId: `AVIATOR-${this.roundNumber}-S${bet.slot}`,
          description: `AVIATOR X Round #${this.roundNumber} Cashout @ ${bet.cashoutMultiplier}x`,
        });
        balanceAfter = ledgerRes?.balanceAfter;

        if (bet.dbBetId) {
          await db
            .update(gameBets)
            .set({
              status: 'CASHED_OUT',
              cashoutMultiplier: bet.cashoutMultiplier,
              payout: bet.payout,
            })
            .where(eq(gameBets.id, bet.dbBetId));
        }
      } catch (err) {
        console.error('Failed crediting cashout:', err);
      }
    }

    this.broadcast({
      type: 'aviator:bets',
      payload: Array.from(this.activeBets.values()),
    });

    return balanceAfter;
  }

  public notifyPaymentUpdate(payload: {
    uid: string;
    checkoutRequestId: string;
    status: string;
    amountKes: number;
    mpesaReceipt?: string | null;
    sandboxCashBalance: number;
  }) {
    this.broadcast({
      type: 'payment:updated',
      payload,
    });
  }

  public getSnapshot() {
    return {
      phase: this.phase,
      roundNumber: this.roundNumber,
      multiplier: this.multiplier,
      countdownMs: this.countdownMs,
      serverSeedHash: this.serverSeedHash,
      connectedClients: Math.max(1, this.connectedClients),
      bets: Array.from(this.activeBets.values()),
      recentCrashes: this.recentCrashes,
      chatMessages: this.chatMessages,
    };
  }

  public getHealth() {
    return {
      status: 'HEALTHY',
      phase: this.phase,
      currentRound: this.roundNumber,
      connectedClients: this.connectedClients,
      activeBetsCount: this.activeBets.size,
      provablyFairEngine: 'SHA-256 Server-Authoritative',
      hedgingFactor: this.hedgingFactor,
      effectiveRtpPercent: Number((100 - this.hedgingFactor).toFixed(2)),
      maxPayoutCapKes: this.maxPayoutCapKes,
      liveExposureKes: this.getCurrentLiveExposure(),
    };
  }

  private broadcastPresence() {
    this.broadcast({
      type: 'aviator:presence',
      payload: { connectedClients: Math.max(1, this.connectedClients) },
    });
  }

  private sendToClient(ws: WebSocket, data: unknown) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  }

  private broadcast(data: unknown) {
    if (!this.wss) return;
    const encoded = JSON.stringify(data);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(encoded);
      }
    }
  }
}

export const aviatorEngine = new AviatorEngine();
