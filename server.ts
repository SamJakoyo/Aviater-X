import 'dotenv/config';
import crypto from 'crypto';
import http from 'http';
import path from 'path';
import express from 'express';
import { and, count, desc, eq, gte, inArray, sql } from 'drizzle-orm';

const INFLUENCER_REVENUE_RATE = 0.35;

import { db } from './src/db/index.ts';
import {
  aiReports,
  auditLogs,
  complianceSettings,
  gameBets,
  gameRounds,
  games,
  notifications,
  paymentTransactions,
  promotionalCampaigns,
  referrals,
  siteContent,
  supportTickets,
  users,
  walletLedger,
  withdrawalRequests,
} from './src/db/schema.ts';
import { ensureDatabaseSeeded } from './src/db/seed.ts';
import { generateReferralCode, getOrCreateUser, logAudit, recordDoubleEntry } from './src/db/repository.ts';
import {
  clearSessionCookie,
  hashPassword,
  optionalAuth,
  requireAuth,
  sanitizeUser,
  setSessionCookie,
  signSessionToken,
  verifyPassword,
  type AuthRequest,
} from './src/middleware/auth.ts';
import { aviatorEngine } from './src/server/aviatorEngine.ts';
import {
  checkMpesaTransactionStatus,
  createMpesaStkPush,
  processMpesaCallback,
  verifySandboxCallbackSignature,
} from './src/server/mpesaService.ts';
import {
  askAviatorAssistant,
  computeStatisticalOddSignal,
  generateStatisticalReport,
  predictNextAviatorOdd,
  type HistoricalStatsSnapshot,
} from './src/server/geminiService.ts';

const PORT = Number(process.env['PORT'] || 3000);
const ADMIN_ROLES = new Set([
  'SUPER_ADMIN',
  'FINANCE_ADMIN',
  'GAME_ADMIN',
  'SUPPORT_ADMIN',
  'MARKETING_ADMIN',
  'ANALYTICS_ADMIN',
]);

async function computeHistoricalAnalytics(): Promise<{
  snapshot: HistoricalStatsSnapshot;
  buckets: { label: string; count: number; pct: number }[];
  trendSeries: { round: number; multiplier: number; rollingAvg: number }[];
  recentRounds: typeof gameRounds.$inferSelect[];
  popularGames: { name: string; slug: string; category: string; rounds: number; rtp: number }[];
}> {
  const rounds = await db
    .select()
    .from(gameRounds)
    .where(eq(gameRounds.gameSlug, 'aviator-x'))
    .orderBy(desc(gameRounds.roundNumber))
    .limit(80);

  const allGames = await db.select().from(games).orderBy(desc(games.totalRoundsPlayed));
  const vals = rounds.map((r) => Number(r.crashMultiplier));
  const n = vals.length || 1;
  const sorted = [...vals].sort((a, b) => a - b);
  const sum = vals.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const median =
    vals.length === 0
      ? 1.5
      : vals.length % 2 === 1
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

  const chronological = [...rounds].reverse();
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
    snapshot: {
      sampleSize: vals.length,
      mean: Number(mean.toFixed(2)),
      median: Number(median.toFixed(2)),
      maxMultiplier: vals.length ? Math.max(...vals) : 1.0,
      minMultiplier: vals.length ? Math.min(...vals) : 1.0,
      stdDev: Number(stdDev.toFixed(2)),
      under2xPct: Number(((cUnder2 / n) * 100).toFixed(1)),
      between2xAnd5xPct: Number(((c2to5 / n) * 100).toFixed(1)),
      between5xAnd10xPct: Number(((c5to10 / n) * 100).toFixed(1)),
      above10xPct: Number(((c10plus / n) * 100).toFixed(1)),
      recentMultipliers: vals.slice(0, 20),
    },
    buckets,
    trendSeries,
    recentRounds: rounds.slice(0, 40),
    popularGames: allGames.slice(0, 8).map((g) => ({
      name: g.name,
      slug: g.slug,
      category: g.category,
      rounds: g.totalRoundsPlayed,
      rtp: g.rtpPercent,
    })),
  };
}

const OWNER_ADMIN_EMAIL = 'samjakoyo26@gmail.com';

async function resolveAdminUser(req: AuthRequest, allowedRoles?: string[]) {
  if (!req.user) return null;
  const userRow = await getOrCreateUser({
    uid: req.user.uid,
    email: req.user.email ?? '',
    displayName: req.user.name,
    avatarUrl: req.user.picture,
  });
  if (userRow.email.trim().toLowerCase() !== OWNER_ADMIN_EMAIL) return null;
  const effectiveUser =
    userRow.role === 'SUPER_ADMIN' ? userRow : { ...userRow, role: 'SUPER_ADMIN' as const };
  if (!ADMIN_ROLES.has(effectiveUser.role)) return null;
  if (
    allowedRoles &&
    effectiveUser.role !== 'SUPER_ADMIN' &&
    !allowedRoles.includes(effectiveUser.role)
  ) {
    return null;
  }
  return effectiveUser;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // =========================================================================
  // HEALTH & BOOTSTRAP
  // =========================================================================
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'aviator-x',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/bootstrap', optionalAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      await aviatorEngine.loadHistoryFromDb();

      const [catalog, complianceRows, contentRows, promos] = await Promise.all([
        db.select().from(games).orderBy(games.id),
        db.select().from(complianceSettings).where(eq(complianceSettings.key, 'global')),
        db.select().from(siteContent),
        db.select().from(promotionalCampaigns).orderBy(promotionalCampaigns.id),
      ]);

      let currentUser = null;
      if (req.user) {
        currentUser = await getOrCreateUser({
          uid: req.user.uid,
          email: req.user.email ?? '',
          displayName: req.user.name,
          avatarUrl: req.user.picture,
        });
      }

      const contentMap: Record<string, unknown> = {};
      for (const row of contentRows) {
        contentMap[row.key] = row.content;
      }

      const publicCompliance = complianceRows[0]
        ? (() => {
            const { hedgingFactor: _hf, maxPayoutCapKes: _cap, ...rest } = complianceRows[0];
            void _hf;
            void _cap;
            return rest;
          })()
        : null;

      res.json({
        user: sanitizeUser(currentUser),
        walletAuthoritative: true,
        games: catalog.filter((g) => g.slug === 'aviator-x'),
        compliance: publicCompliance,
        content: contentMap,
        promotions: promos,
        aviator: aviatorEngine.getSnapshot(),
      });
    } catch (error) {
      console.error('Bootstrap error:', error);
      res.status(500).json({ error: 'Unable to load platform state. Please retry.' });
    }
  });

  // =========================================================================
  // EMAIL & PASSWORD AUTHENTICATION (SERVER-VERIFIED SCRYPT + SIGNED BEARER)
  // =========================================================================
  app.post('/api/auth/register', async (req, res) => {
    try {
      await ensureDatabaseSeeded();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const displayName = String(req.body?.displayName || '').trim().slice(0, 48);
      const phone = String(req.body?.phone || '').trim().slice(0, 20) || null;

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: 'Enter a valid email address.' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
        return;
      }

      const existing = await db
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`);
      const hashed = hashPassword(password);

      if (existing.length > 0) {
        const withPassword = existing.find((row) => Boolean(row.passwordHash));
        if (withPassword) {
          res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
          return;
        }
        const u = existing[0];
        // Existing Google-created account setting a password for the first time
        const [updated] = await db
          .update(users)
          .set({
            email,
            passwordHash: hashed,
            displayName: displayName || u.displayName,
            phone: phone || u.phone,
            role: email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : u.role,
            lastLoginAt: new Date(),
          })
          .where(eq(users.id, u.id))
          .returning();

        const token = signSessionToken({
          uid: updated.uid,
          email: updated.email,
          name: updated.displayName,
          picture: updated.avatarUrl || undefined,
        });
        setSessionCookie(res, token);
        res.status(201).json({ token, user: sanitizeUser(updated) });
        return;
      }

      const rawRefCode = String(req.body?.referralCode || '').trim().toUpperCase();
      let appliedRefCode: string | null = null;
      let referrerRow: typeof users.$inferSelect | null = null;
      if (/^[A-Z0-9-]{4,24}$/.test(rawRefCode)) {
        const [foundReferrer] = await db.select().from(users).where(eq(users.referralCode, rawRefCode));
        if (foundReferrer) {
          appliedRefCode = rawRefCode;
          referrerRow = foundReferrer;
        }
      }

      const uid = `local_${crypto.randomBytes(12).toString('hex')}`;
      const isInitialAdmin = email === OWNER_ADMIN_EMAIL;
      const newRefCode = generateReferralCode(uid);
      const validRefCode = appliedRefCode && appliedRefCode !== newRefCode ? appliedRefCode : null;

      const [created] = await db
        .insert(users)
        .values({
          uid,
          email,
          passwordHash: hashed,
          displayName: displayName || email.split('@')[0] || 'Pilot',
          phone,
          role: isInitialAdmin ? 'SUPER_ADMIN' : 'USER',
          referralCode: newRefCode,
          referredByCode: validRefCode,
          demoBalance: 10000,
          sandboxCashBalance: 0,
          promoCreditBalance: 0,
          expiredPromoBalance: 0,
        })
        .returning();

      if (validRefCode && referrerRow) {
        const fraudFlags: string[] = [];
        let fraudRiskScore = 10;
        if (referrerRow.phone && created.phone && referrerRow.phone === created.phone) {
          fraudFlags.push('DUPLICATE_PHONE');
          fraudRiskScore += 65;
        }
        await db.insert(referrals).values({
          referrerUserId: referrerRow.id,
          referredUserId: created.id,
          referralCode: validRefCode,
          status: fraudRiskScore >= 50 ? 'FLAGGED' : 'REGISTERED',
          fraudRiskScore,
          fraudFlags,
          ipAddress: req.ip || 'unknown',
          deviceFingerprint: null,
        });
      }

      await db.insert(notifications).values({
        userId: created.id,
        title: 'Welcome to AVIATOR X',
        message: 'Your account is active. You can deposit via M-PESA and use the live Aviator Odd Analyzer.',
        category: 'SYSTEM',
      });

      const token = signSessionToken({
        uid: created.uid,
        email: created.email,
        name: created.displayName,
      });

      setSessionCookie(res, token);
      res.status(201).json({ token, user: sanitizeUser(created) });
    } catch (error) {
      console.error('POST /api/auth/register error:', error);
      res.status(500).json({ error: 'Unable to create account right now. Please try again.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      await ensureDatabaseSeeded();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');

      if (!email || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }

      const matches = await db
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`);

      if (matches.length === 0) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const withHashes = matches.filter((row) => Boolean(row.passwordHash));
      if (withHashes.length === 0) {
        res.status(401).json({
          error:
            'This existing account was created without a password. Click "Activate Password & Sign In" below to set your password now.',
          needsPasswordSetup: true,
        });
        return;
      }

      const verifiedRow = withHashes.find((row) => verifyPassword(password, row.passwordHash!));
      if (!verifiedRow) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      if (verifiedRow.status === 'SUSPENDED') {
        res.status(403).json({ error: 'This account is suspended. Contact support for assistance.' });
        return;
      }

      const [updated] = await db
        .update(users)
        .set({
          email,
          role: email === OWNER_ADMIN_EMAIL ? 'SUPER_ADMIN' : verifiedRow.role,
          lastLoginAt: new Date(),
        })
        .where(eq(users.id, verifiedRow.id))
        .returning();

      const token = signSessionToken({
        uid: updated.uid,
        email: updated.email,
        name: updated.displayName,
        picture: updated.avatarUrl || undefined,
      });

      setSessionCookie(res, token);
      res.json({ token, user: sanitizeUser(updated) });
    } catch (error) {
      console.error('POST /api/auth/login error:', error);
      res.status(500).json({ error: 'Unable to sign in right now. Please try again.' });
    }
  });

  // Exchange a verified Firebase ID token for a server session cookie + synced PostgreSQL profile
  app.post('/api/auth/firebase-login', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const synced = await getOrCreateUser({
        uid: req.user!.uid,
        email: req.user!.email ?? '',
        displayName: req.user!.name,
        avatarUrl: req.user!.picture,
      });
      if (synced.status === 'SUSPENDED') {
        res.status(403).json({ error: 'This account is suspended. Contact support for assistance.' });
        return;
      }
      const token = signSessionToken({
        uid: synced.uid,
        email: synced.email,
        name: synced.displayName,
        picture: synced.avatarUrl || undefined,
      });
      setSessionCookie(res, token);
      res.json({ token, user: sanitizeUser(synced) });
    } catch (error) {
      console.error('POST /api/auth/firebase-login error:', error);
      res.status(500).json({ error: 'Unable to sync verified account right now.' });
    }
  });

  app.post('/api/auth/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // =========================================================================
  // AUTHENTICATED USER PROFILE, WALLET & REFERRALS
  // =========================================================================
  app.get('/api/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const user = await getOrCreateUser({
        uid: req.user!.uid,
        email: req.user!.email ?? '',
        displayName: req.user!.name,
        avatarUrl: req.user!.picture,
      });

      const [userBets, userPayments, userWithdrawals, userLedger, userNotifs, userReferrals] = await Promise.all([
        db
          .select()
          .from(gameBets)
          .where(eq(gameBets.userId, user.id))
          .orderBy(desc(gameBets.createdAt))
          .limit(50),
        db
          .select()
          .from(paymentTransactions)
          .where(eq(paymentTransactions.userId, user.id))
          .orderBy(desc(paymentTransactions.createdAt))
          .limit(30),
        db
          .select({
            id: withdrawalRequests.id,
            referenceCode: withdrawalRequests.referenceCode,
            phone: withdrawalRequests.phone,
            grossAmountKes: withdrawalRequests.grossAmountKes,
            processingWindow: withdrawalRequests.processingWindow,
            status: withdrawalRequests.status,
            createdAt: withdrawalRequests.createdAt,
          })
          .from(withdrawalRequests)
          .where(eq(withdrawalRequests.userId, user.id))
          .orderBy(desc(withdrawalRequests.createdAt))
          .limit(20),
        db
          .select()
          .from(walletLedger)
          .where(eq(walletLedger.userId, user.id))
          .orderBy(desc(walletLedger.createdAt))
          .limit(40),
        db
          .select()
          .from(notifications)
          .where(eq(notifications.userId, user.id))
          .orderBy(desc(notifications.createdAt))
          .limit(20),
        db
          .select({
            id: referrals.id,
            referredUserId: referrals.referredUserId,
            status: referrals.status,
            fraudRiskScore: referrals.fraudRiskScore,
            rewardAmountKes: referrals.rewardAmountKes,
            createdAt: referrals.createdAt,
            referredEmail: users.email,
            referredName: users.displayName,
          })
          .from(referrals)
          .innerJoin(users, eq(referrals.referredUserId, users.id))
          .where(eq(referrals.referrerUserId, user.id))
          .orderBy(desc(referrals.createdAt)),
      ]);

      // Also include users linked via referredByCode directly in case a referrals row wasn't inserted
      const directReferredUsers = await db
        .select({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.referredByCode, user.referralCode));

      const mergedRefMap = new Map<
        number,
        {
          id: number;
          referredUserId: number;
          status: string;
          fraudRiskScore: number;
          rewardAmountKes: number;
          createdAt: Date;
          referredEmail: string;
          referredName: string;
        }
      >();
      for (const r of userReferrals) {
        mergedRefMap.set(r.referredUserId, r);
      }
      for (const du of directReferredUsers) {
        if (!mergedRefMap.has(du.id) && du.id !== user.id) {
          mergedRefMap.set(du.id, {
            id: du.id,
            referredUserId: du.id,
            status: 'REGISTERED',
            fraudRiskScore: 0,
            rewardAmountKes: 0,
            createdAt: du.createdAt,
            referredEmail: du.email,
            referredName: du.displayName,
          });
        }
      }

      const mergedRefs = Array.from(mergedRefMap.values());
      const referredIds = mergedRefs.map((r) => r.referredUserId);
      const depositSumByUserId = new Map<number, number>();
      if (referredIds.length > 0) {
        const depositRows = await db
          .select({
            userId: paymentTransactions.userId,
            totalKes: sql<number>`coalesce(sum(${paymentTransactions.amountKes}), 0)`,
          })
          .from(paymentTransactions)
          .where(
            and(
              inArray(paymentTransactions.userId, referredIds),
              eq(paymentTransactions.status, 'COMPLETED'),
            ),
          )
          .groupBy(paymentTransactions.userId);
        for (const row of depositRows) {
          depositSumByUserId.set(row.userId, Number(row.totalKes || 0));
        }
      }

      const enrichedReferrals = mergedRefs.map((r) => {
        const totalDepositedKes = Number((depositSumByUserId.get(r.referredUserId) || 0).toFixed(2));
        const hasDeposited = totalDepositedKes > 0;
        const revenueEarnedKes = hasDeposited
          ? Number((totalDepositedKes * INFLUENCER_REVENUE_RATE).toFixed(2))
          : 0;
        return {
          id: r.id,
          status: hasDeposited ? 'DEPOSITED' : r.status,
          fraudRiskScore: r.fraudRiskScore,
          rewardAmountKes: revenueEarnedKes,
          createdAt: r.createdAt,
          referredEmail: r.referredEmail,
          referredName: r.referredName,
          hasDeposited,
          totalDepositedKes,
          revenueEarnedKes,
        };
      });

      const depositedClients = enrichedReferrals.filter((r) => r.hasDeposited);
      const totalClientDepositsKes = Number(
        depositedClients.reduce((sum, r) => sum + r.totalDepositedKes, 0).toFixed(2),
      );
      const influencerRevenueKes = Number(
        (totalClientDepositsKes * INFLUENCER_REVENUE_RATE).toFixed(2),
      );

      res.json({
        user: sanitizeUser(user),
        walletAuthoritative: true,
        bets: userBets,
        payments: userPayments,
        withdrawals: userWithdrawals,
        ledger: userLedger,
        notifications: userNotifs,
        referrals: enrichedReferrals,
        referralSummary: {
          totalJoined: enrichedReferrals.length,
          depositedClientsCount: depositedClients.length,
          totalClientDepositsKes,
          influencerRevenueKes,
        },
      });
    } catch (error) {
      console.error('GET /api/me failed:', error);
      res.status(500).json({ error: 'Failed to load account profile.' });
    }
  });

  app.patch('/api/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = await getOrCreateUser({
        uid: req.user!.uid,
        email: req.user!.email ?? '',
      });

      const { displayName, phone, dateOfBirth, selfExclude, preferences } = req.body as {
        displayName?: string;
        phone?: string;
        dateOfBirth?: string;
        selfExclude?: boolean;
        preferences?: Record<string, unknown>;
      };

      const updates: Partial<typeof users.$inferInsert> = {};
      if (typeof displayName === 'string' && displayName.trim().length >= 2) {
        updates.displayName = displayName.trim().slice(0, 48);
      }
      if (typeof phone === 'string' && phone.trim().length > 0) {
        updates.phone = phone.trim().slice(0, 20);
      }
      if (typeof dateOfBirth === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
        const dob = new Date(dateOfBirth);
        const ageMs = Date.now() - dob.getTime();
        const ageYears = ageMs / (365.25 * 24 * 60 * 60 * 1000);
        if (ageYears < 18) {
          res.status(400).json({
            error: 'Age verification failed: users must be 18 years or older to verify eligibility.',
          });
          return;
        }
        updates.dateOfBirth = dateOfBirth;
        updates.ageVerified = true;
        updates.kycStatus = user.kycStatus === 'UNVERIFIED' ? 'PENDING' : user.kycStatus;
      }
      if (selfExclude === true) {
        updates.status = 'SELF_EXCLUDED';
      }
      if (preferences && typeof preferences === 'object') {
        updates.preferences = { ...(user.preferences || {}), ...preferences };
      }

      const [updated] = await db
        .update(users)
        .set(updates)
        .where(eq(users.id, user.id))
        .returning();

      if (selfExclude) {
        await logAudit({
          actorUserId: user.id,
          actorEmail: user.email,
          actorRole: user.role,
          action: 'USER_SELF_EXCLUDED',
          targetType: 'users',
          targetId: String(user.id),
        });
      }

      res.json({ user: sanitizeUser(updated) });
    } catch (error) {
      console.error('PATCH /api/me failed:', error);
      res.status(500).json({ error: 'Unable to update profile.' });
    }
  });

  app.post('/api/me/demo-topup', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = await getOrCreateUser({
        uid: req.user!.uid,
        email: req.user!.email ?? '',
      });
      const topup = await recordDoubleEntry({
        userId: user.id,
        accountType: 'DEMO',
        direction: 'CREDIT',
        amount: 10000,
        referenceType: 'DEMO_TOPUP',
        referenceId: `TOPUP-${Date.now()}`,
        description: 'Free-to-Play Demo Credits Replenishment (+10,000 KES Demo)',
      });
      res.json({ demoBalance: topup?.balanceAfter ?? user.demoBalance + 10000 });
    } catch (error) {
      console.error('Demo topup failed:', error);
      res.status(500).json({ error: 'Unable to top up demo credits.' });
    }
  });

  app.post('/api/wallet/sync-round', requireAuth, async (req: AuthRequest, res) => {
    try {
      const accountType =
        req.body?.accountType === 'SANDBOX_CASH' ? 'SANDBOX_CASH' : 'DEMO';
      const delta = Number(req.body?.delta);
      const reason = String(req.body?.reason || 'AVIATOR_ROUND').slice(0, 32);

      if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 500000) {
        res.status(400).json({ error: 'Invalid balance delta.' });
        return;
      }

      const user = await getOrCreateUser({
        uid: req.user!.uid,
        email: req.user!.email ?? '',
        displayName: req.user!.name,
      });

      const currentBal =
        accountType === 'SANDBOX_CASH' ? user.sandboxCashBalance : user.demoBalance;
      const clampedDelta =
        delta < 0 ? -Math.min(currentBal, Math.abs(delta)) : Number(delta.toFixed(2));

      if (clampedDelta !== 0) {
        await recordDoubleEntry({
          userId: user.id,
          accountType,
          direction: clampedDelta > 0 ? 'CREDIT' : 'DEBIT',
          amount: Math.abs(clampedDelta),
          referenceType: reason === 'REFILL' ? 'DEMO_TOPUP' : 'GAME_SETTLEMENT',
          referenceId: `SYNC-${Date.now()}`,
          description: `AVIATOR X ${accountType === 'SANDBOX_CASH' ? 'Real' : 'Demo'} ${reason}`,
        });
      }

      const [updated] = await db.select().from(users).where(eq(users.id, user.id));
      res.json({
        demoBalance: updated?.demoBalance ?? user.demoBalance,
        sandboxCashBalance: updated?.sandboxCashBalance ?? user.sandboxCashBalance,
      });
    } catch (error) {
      console.error('Wallet sync failed:', error);
      res.status(500).json({ error: 'Unable to save balance update.' });
    }
  });

  app.post('/api/me/notifications/read', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = await getOrCreateUser({ uid: req.user!.uid, email: req.user!.email ?? '' });
      await db.update(notifications).set({ read: true }).where(eq(notifications.userId, user.id));
      res.json({ ok: true });
    } catch (error) {
      console.error('Mark notifications read failed:', error);
      res.status(500).json({ error: 'Unable to update notifications.' });
    }
  });

  app.post('/api/referrals/apply', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = await getOrCreateUser({ uid: req.user!.uid, email: req.user!.email ?? '' });
      const code = String(req.body?.referralCode || '').trim().toUpperCase();
      if (!code) {
        res.status(400).json({ error: 'Referral code is required.' });
        return;
      }
      if (user.referredByCode) {
        res.status(400).json({ error: 'A referral code has already been linked to your account.' });
        return;
      }
      if (code === user.referralCode) {
        // Record self-referral fraud signal
        await logAudit({
          actorUserId: user.id,
          actorEmail: user.email,
          actorRole: user.role,
          action: 'SELF_REFERRAL_BLOCKED',
          targetType: 'referrals',
          details: { attemptedCode: code },
          ipAddress: req.ip,
        });
        res.status(400).json({ error: 'Self-referral is blocked by fraud prevention rules.' });
        return;
      }

      const [referrer] = await db.select().from(users).where(eq(users.referralCode, code));
      if (!referrer) {
        res.status(404).json({ error: 'Referral code not found.' });
        return;
      }

      const fraudFlags: string[] = [];
      let fraudRiskScore = 10;
      const deviceFingerprint = String(req.body?.deviceFingerprint || '').slice(0, 64);

      if (referrer.phone && user.phone && referrer.phone === user.phone) {
        fraudFlags.push('DUPLICATE_PHONE');
        fraudRiskScore += 65;
      }

      const [created] = await db
        .insert(referrals)
        .values({
          referrerUserId: referrer.id,
          referredUserId: user.id,
          referralCode: code,
          status: fraudRiskScore >= 50 ? 'FLAGGED' : 'REGISTERED',
          fraudRiskScore,
          fraudFlags,
          ipAddress: req.ip || 'unknown',
          deviceFingerprint: deviceFingerprint || null,
        })
        .returning();

      await db
        .update(users)
        .set({ referredByCode: code })
        .where(eq(users.id, user.id));

      res.json({
        referral: created,
        message: 'Referral code linked successfully.',
      });
    } catch (error) {
      console.error('Apply referral failed:', error);
      res.status(500).json({ error: 'Unable to apply referral code.' });
    }
  });

  // =========================================================================
  // REAL-TIME AVIATOR ENGINE ROUTES
  // =========================================================================
  app.post('/api/aviator/bet', optionalAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const slot = Number(req.body?.slot) === 2 ? 2 : 1;
      const stake = Number(req.body?.stake);
      const accountType =
        req.body?.accountType === 'SANDBOX_CASH' ? 'SANDBOX_CASH' : 'DEMO';
      const autoCashoutRaw = req.body?.autoCashoutAt;
      const autoCashoutAt =
        autoCashoutRaw !== null &&
        autoCashoutRaw !== undefined &&
        Number(autoCashoutRaw) >= 1.05
          ? Number(Number(autoCashoutRaw).toFixed(2))
          : null;

      let userId: number | undefined;
      let uid: string | undefined;
      let displayName = String(req.body?.guestName || 'Guest Pilot').slice(0, 28);

      if (req.user) {
        const user = await getOrCreateUser({
          uid: req.user.uid,
          email: req.user.email ?? '',
          displayName: req.user.name,
          avatarUrl: req.user.picture,
        });
        userId = user.id;
        uid = user.uid;
        displayName = user.displayName;
      } else if (accountType === 'SANDBOX_CASH') {
        res.status(401).json({ error: 'Sign in to wager with your Real KES balance.' });
        return;
      } else {
        uid = String(req.body?.guestId || 'guest-session');
      }

      const result = await aviatorEngine.placeBet({
        userId,
        uid,
        displayName,
        slot,
        stake,
        accountType,
        autoCashoutAt,
      });

      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }

      res.json({ bet: result.bet, balanceAfter: result.balanceAfter });
    } catch (error) {
      console.error('POST /api/aviator/bet error:', error);
      res.status(500).json({ error: 'Unable to place bet.' });
    }
  });

  app.post('/api/aviator/cashout', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const slot = Number(req.body?.slot) === 2 ? 2 : 1;
      let uid: string | undefined;
      let displayName = String(req.body?.guestName || 'Guest Pilot');

      if (req.user) {
        uid = req.user.uid;
        displayName = req.user.name || 'Pilot';
      } else {
        uid = String(req.body?.guestId || 'guest-session');
      }

      const result = await aviatorEngine.cashOut({ uid, displayName, slot });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json({ bet: result.bet, balanceAfter: result.balanceAfter });
    } catch (error) {
      console.error('POST /api/aviator/cashout error:', error);
      res.status(500).json({ error: 'Unable to process cashout.' });
    }
  });

  app.post('/api/aviator/cancel', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const slot = Number(req.body?.slot) === 2 ? 2 : 1;
      let uid: string | undefined;
      let displayName = String(req.body?.guestName || 'Guest Pilot');

      if (req.user) {
        uid = req.user.uid;
        displayName = req.user.name || 'Pilot';
      } else {
        uid = String(req.body?.guestId || 'guest-session');
      }

      const result = await aviatorEngine.cancelBet({ uid, displayName, slot });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json({ refundedStake: result.refundedStake, balanceAfter: result.balanceAfter });
    } catch (error) {
      console.error('POST /api/aviator/cancel error:', error);
      res.status(500).json({ error: 'Unable to cancel bet.' });
    }
  });

  // =========================================================================
  // CRASH GAMES & CASINO GAMES SERVER SETTLEMENT
  // =========================================================================
  app.post('/api/games/settle', optionalAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const gameSlug = String(req.body?.gameSlug || '').trim();
      const stake = Number(req.body?.stake);
      const payoutMultiplier = Number(req.body?.payoutMultiplier ?? 0);
      const accountType =
        req.body?.accountType === 'SANDBOX_CASH' ? 'SANDBOX_CASH' : 'DEMO';
      const meta = typeof req.body?.meta === 'object' && req.body.meta ? req.body.meta : {};

      if (!gameSlug || !Number.isFinite(stake) || stake < 10 || stake > 50000) {
        res.status(400).json({ error: 'Invalid game slug or stake (KSh 10 – 50,000).' });
        return;
      }

      const [gameRow] = await db.select().from(games).where(eq(games.slug, gameSlug));
      if (!gameRow || gameRow.status !== 'ACTIVE') {
        res.status(404).json({ error: 'Selected game is currently inactive.' });
        return;
      }

      const clampedMult = Math.max(0, Math.min(100, Number(payoutMultiplier.toFixed(2))));
      const payout = Number((stake * clampedMult).toFixed(2));
      const status = payout > 0 ? 'WON' : 'LOST';

      // Increment game round counter
      await db
        .update(games)
        .set({ totalRoundsPlayed: sql`${games.totalRoundsPlayed} + 1` })
        .where(eq(games.id, gameRow.id));

      if (!req.user) {
        res.json({
          settled: true,
          status,
          stake,
          payoutMultiplier: clampedMult,
          payout,
          guestMode: true,
        });
        return;
      }

      const user = await getOrCreateUser({ uid: req.user.uid, email: req.user.email ?? '' });
      if (user.status !== 'ACTIVE') {
        res.status(403).json({ error: `Account is currently ${user.status.toLowerCase()}.` });
        return;
      }
      const currentBal =
        accountType === 'SANDBOX_CASH' ? user.sandboxCashBalance : user.demoBalance;
      if (currentBal < stake) {
        res.status(400).json({ error: 'Insufficient balance for this stake.' });
        return;
      }

      const refId = `${gameSlug.toUpperCase()}-${Date.now()}`;
      let ledgerRes = await recordDoubleEntry({
        userId: user.id,
        accountType,
        direction: 'DEBIT',
        amount: stake,
        referenceType: 'GAME_STAKE',
        referenceId: refId,
        description: `${gameRow.name} Stake`,
      });

      if (payout > 0) {
        ledgerRes = await recordDoubleEntry({
          userId: user.id,
          accountType,
          direction: 'CREDIT',
          amount: payout,
          referenceType: 'GAME_PAYOUT',
          referenceId: refId,
          description: `${gameRow.name} Win (${clampedMult}x)`,
        });
      }

      await db.insert(gameBets).values({
        userId: user.id,
        gameSlug,
        accountType,
        stake,
        cashoutMultiplier: clampedMult > 0 ? clampedMult : null,
        payout,
        status,
        meta,
      });

      res.json({
        settled: true,
        status,
        stake,
        payoutMultiplier: clampedMult,
        payout,
        balanceAfter: ledgerRes?.balanceAfter,
        accountType,
      });
    } catch (error) {
      console.error('POST /api/games/settle failed:', error);
      res.status(500).json({ error: 'Unable to settle game round.' });
    }
  });

  // =========================================================================
  // M-PESA DARAJA STK PUSH & CALLBACK RECONCILIATION
  // =========================================================================
  app.post('/api/payments/mpesa/stk-push', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const user = await getOrCreateUser({
        uid: req.user!.uid,
        email: req.user!.email ?? '',
        displayName: req.user!.name,
      });

      const phone = String(req.body?.phone || '');
      const amountKes = Number(req.body?.amountKes);
      const idempotencyKey =
        String(req.body?.idempotencyKey || '').trim() ||
        `STK-${user.id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

      const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      const reqProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
      const originUrl = reqHost ? `${reqProto}://${reqHost}` : undefined;

      const result = await createMpesaStkPush({
        userId: user.id,
        uid: user.uid,
        email: user.email,
        phone,
        amountKes,
        idempotencyKey,
        originUrl,
      });

      res.status(201).json(result);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Unable to initiate M-PESA STK Push.';
      res.status(400).json({ error: msg });
    }
  });

  app.get('/api/payments/mpesa/status/:checkoutRequestId', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const user = await getOrCreateUser({
        uid: req.user!.uid,
        email: req.user!.email ?? '',
        displayName: req.user!.name,
      });
      const checkoutRequestId = String(req.params.checkoutRequestId || '').trim();
      if (!checkoutRequestId) {
        res.status(400).json({ error: 'CheckoutRequestID is required.' });
        return;
      }
      const status = await checkMpesaTransactionStatus({
        userId: user.id,
        checkoutRequestId,
      });
      res.json(status);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Unable to check payment status.';
      res.status(404).json({ error: msg });
    }
  });

  // Official Daraja Callback OR Signed Sandbox Callback endpoint
  app.post('/api/payments/mpesa/callback', async (req, res) => {
    try {
      // Case A: Official Safaricom Daraja STK Callback format
      if (req.body?.Body?.stkCallback?.CheckoutRequestID) {
        const expectedSecret = (process.env['MPESA_CALLBACK_SECRET'] || '').trim();
        if (expectedSecret) {
          const providedToken = String(req.query['token'] || req.headers['x-callback-token'] || '');
          const a = Buffer.from(providedToken);
          const b = Buffer.from(expectedSecret);
          if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
            res.status(403).json({ error: 'Invalid callback token.' });
            return;
          }
        }
        const cb = req.body.Body.stkCallback;
        const items: { Name: string; Value: unknown }[] = cb.CallbackMetadata?.Item || [];
        const receiptItem = items.find((i) => i.Name === 'MpesaReceiptNumber');
        const result = await processMpesaCallback({
          checkoutRequestId: String(cb.CheckoutRequestID),
          resultCode: Number(cb.ResultCode),
          resultDesc: String(cb.ResultDesc || ''),
          mpesaReceipt: receiptItem ? String(receiptItem.Value) : undefined,
          rawCallback: req.body,
        });
        res.json({ ResultCode: 0, ResultDesc: 'Accepted', ...result });
        return;
      }

      // Case B: Signed Sandbox Handset Callback (verified via HMAC signature issued by server)
      const { checkoutRequestId, resultCode, resultDesc, signature } = req.body as {
        checkoutRequestId?: string;
        resultCode?: number;
        resultDesc?: string;
        signature?: string;
      };

      if (!checkoutRequestId || typeof resultCode !== 'number' || !signature) {
        res.status(400).json({ error: 'Invalid callback payload.' });
        return;
      }

      if (!verifySandboxCallbackSignature(checkoutRequestId, resultCode, signature)) {
        res.status(403).json({ error: 'Invalid callback signature.' });
        return;
      }

      const result = await processMpesaCallback({
        checkoutRequestId,
        resultCode,
        resultDesc:
          resultDesc ||
          (resultCode === 0
            ? 'The service request is processed successfully.'
            : 'Request cancelled by user.'),
      });

      res.json(result);
    } catch (error: unknown) {
      console.error('M-PESA callback error:', error);
      const msg = error instanceof Error ? error.message : 'Callback reconciliation failed.';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/payments/withdraw', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const user = await getOrCreateUser({
        uid: req.user!.uid,
        email: req.user!.email ?? '',
        displayName: req.user!.name,
      });

      if (user.status !== 'ACTIVE') {
        res.status(403).json({ error: `Account is currently ${user.status.toLowerCase()}.` });
        return;
      }

      const rawPhone = String(req.body?.phone || '').replace(/[\s\-+]/g, '');
      let normalizedPhone = '';
      if (/^254[17]\d{8}$/.test(rawPhone)) normalizedPhone = rawPhone;
      else if (/^0[17]\d{8}$/.test(rawPhone)) normalizedPhone = `254${rawPhone.slice(1)}`;
      else if (/^[17]\d{8}$/.test(rawPhone)) normalizedPhone = `254${rawPhone}`;

      if (!normalizedPhone) {
        res.status(400).json({
          error: 'Enter a valid Kenyan M-PESA phone number (e.g. 0712345678 or 254712345678).',
        });
        return;
      }

      const amountKes = Number(req.body?.amountKes);
      if (!Number.isFinite(amountKes) || amountKes < 1500) {
        res.status(400).json({ error: 'Minimum withdrawal is KSh 1,500.' });
        return;
      }
      if (amountKes > 500000) {
        res.status(400).json({ error: 'Maximum single withdrawal is KSh 500,000.' });
        return;
      }

      const grossAmountKes = Number(amountKes.toFixed(2));
      const taxAmountKes = Number((grossAmountKes * 0.3).toFixed(2));
      const netPayoutKes = Number((grossAmountKes - taxAmountKes).toFixed(2));
      const referenceCode = `WD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const entryGroupId = `LED-WD-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

      const result = await db.transaction(async (tx) => {
        // Atomic conditional debit prevents concurrent double-spend race conditions
        const [debitedUser] = await tx
          .update(users)
          .set({
            sandboxCashBalance: sql`${users.sandboxCashBalance} - ${grossAmountKes}`,
          })
          .where(and(eq(users.id, user.id), gte(users.sandboxCashBalance, grossAmountKes)))
          .returning({ bal: users.sandboxCashBalance });

        if (!debitedUser) {
          return null;
        }

        const balanceAfter = Number(debitedUser.bal.toFixed(2));

        await tx.insert(walletLedger).values([
          {
            userId: user.id,
            entryGroupId,
            accountType: 'SANDBOX_CASH',
            direction: 'DEBIT',
            amount: grossAmountKes,
            balanceAfter,
            referenceType: 'WITHDRAWAL',
            referenceId: referenceCode,
            description: `M-PESA Withdrawal Request (${referenceCode})`,
          },
          {
            userId: null,
            entryGroupId,
            accountType: 'HOUSE_SETTLEMENT',
            direction: 'CREDIT',
            amount: grossAmountKes,
            balanceAfter: 0,
            referenceType: 'WITHDRAWAL',
            referenceId: referenceCode,
            description: `Withdrawal settlement hold (${referenceCode})`,
          },
        ]);

        const [created] = await tx
          .insert(withdrawalRequests)
          .values({
            userId: user.id,
            referenceCode,
            phone: normalizedPhone,
            grossAmountKes,
            taxAmountKes,
            netPayoutKes,
            processingWindow: '3-5 hours',
            status: 'PROCESSING',
          })
          .returning();

        await tx.insert(notifications).values({
          userId: user.id,
          title: 'Withdrawal Submitted',
          message: `Withdrawal ${referenceCode} for KSh ${grossAmountKes.toLocaleString()} to ${normalizedPhone} is processing (3–5 hours).`,
          category: 'PAYMENT',
        });

        return { created, balanceAfter };
      });

      if (!result) {
        res.status(400).json({ error: 'Insufficient Real balance for this withdrawal.' });
        return;
      }

      res.status(201).json({
        withdrawal: {
          id: result.created.id,
          referenceCode: result.created.referenceCode,
          phone: result.created.phone,
          grossAmountKes: result.created.grossAmountKes,
          processingWindow: result.created.processingWindow,
          status: result.created.status,
          createdAt: result.created.createdAt,
        },
        balanceAfter: result.balanceAfter,
      });
    } catch (error) {
      console.error('POST /api/payments/withdraw error:', error);
      res.status(500).json({ error: 'Unable to submit withdrawal request right now.' });
    }
  });

  app.get('/api/payments/history', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = await getOrCreateUser({ uid: req.user!.uid, email: req.user!.email ?? '' });
      const [transactions, ledger] = await Promise.all([
        db
          .select()
          .from(paymentTransactions)
          .where(eq(paymentTransactions.userId, user.id))
          .orderBy(desc(paymentTransactions.createdAt))
          .limit(30),
        db
          .select()
          .from(walletLedger)
          .where(eq(walletLedger.userId, user.id))
          .orderBy(desc(walletLedger.createdAt))
          .limit(40),
      ]);
      res.json({ transactions, ledger });
    } catch (error) {
      console.error('GET /api/payments/history error:', error);
      res.status(500).json({ error: 'Unable to fetch payment history.' });
    }
  });

  // =========================================================================
  // AI INTELLIGENCE CENTRE (HISTORICAL STATS + GEMINI INTERACTIONS API)
  // =========================================================================
  app.get('/api/analytics/summary', async (_req, res) => {
    try {
      await ensureDatabaseSeeded();
      const data = await computeHistoricalAnalytics();
      res.json({
        ...data.snapshot,
        buckets: data.buckets,
        trendSeries: data.trendSeries,
        recentRounds: data.recentRounds,
        popularGames: data.popularGames.filter((g) => g.slug === 'aviator-x'),
      });
    } catch (error) {
      console.error('GET /api/analytics/summary error:', error);
      res.status(500).json({ error: 'Unable to compute round telemetry.' });
    }
  });

  app.get('/api/ai/predict', async (_req, res) => {
    try {
      await ensureDatabaseSeeded();
      const analytics = await computeHistoricalAnalytics();
      const snap = aviatorEngine.getSnapshot();
      const liveRecent = snap.recentCrashes.map((r) => r.crashMultiplier);
      const mergedSnapshot: HistoricalStatsSnapshot = {
        ...analytics.snapshot,
        recentMultipliers: liveRecent.length > 0 ? liveRecent : analytics.snapshot.recentMultipliers,
      };
      const prediction = computeStatisticalOddSignal(mergedSnapshot, snap.roundNumber + 1);
      res.json({ prediction });
    } catch (error) {
      console.error('GET /api/ai/predict error:', error);
      res.status(500).json({ error: 'Unable to compute next-odd signal.' });
    }
  });

  app.post('/api/ai/predict', optionalAuth, async (_req, res) => {
    try {
      await ensureDatabaseSeeded();
      const analytics = await computeHistoricalAnalytics();
      const snap = aviatorEngine.getSnapshot();
      const liveRecent = snap.recentCrashes.map((r) => r.crashMultiplier);
      const mergedSnapshot: HistoricalStatsSnapshot = {
        ...analytics.snapshot,
        recentMultipliers: liveRecent.length > 0 ? liveRecent : analytics.snapshot.recentMultipliers,
      };
      const prediction = await predictNextAviatorOdd(mergedSnapshot, snap.roundNumber + 1);
      res.json({ prediction });
    } catch (error: unknown) {
      console.error('POST /api/ai/predict error:', error);
      const msg = error instanceof Error ? error.message : 'Unable to run AI odd analysis.';
      res.status(502).json({ error: msg });
    }
  });

  app.post('/api/ai/ask', optionalAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const question = String(req.body?.question || '').trim().slice(0, 600);
      if (!question) {
        res.status(400).json({ error: 'Please enter a question for the AI Analyst.' });
        return;
      }
      const [compliance] = await db
        .select()
        .from(complianceSettings)
        .where(eq(complianceSettings.key, 'global'));
      if (compliance && !compliance.aiAssistantEnabled) {
        res.status(403).json({ error: 'AI Gaming Assistant is currently disabled by administrators.' });
        return;
      }

      const analytics = await computeHistoricalAnalytics();
      const answer = await askAviatorAssistant(question, analytics.snapshot);
      res.json({ answer, analyzedRounds: analytics.snapshot.sampleSize });
    } catch (error: unknown) {
      console.error('POST /api/ai/ask error:', error);
      const msg = error instanceof Error ? error.message : 'AI Analyst request failed.';
      res.status(502).json({ error: msg });
    }
  });

  app.get('/api/ai/reports', async (_req, res) => {
    try {
      await ensureDatabaseSeeded();
      const rows = await db
        .select()
        .from(aiReports)
        .orderBy(desc(aiReports.createdAt))
        .limit(15);
      res.json({ reports: rows });
    } catch (error) {
      console.error('GET /api/ai/reports error:', error);
      res.status(500).json({ error: 'Unable to fetch AI reports.' });
    }
  });

  app.post('/api/ai/reports/generate', optionalAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const reportType = String(req.body?.reportType || 'MULTIPLIER_DISTRIBUTION').slice(0, 64);
      const analytics = await computeHistoricalAnalytics();
      const generated = await generateStatisticalReport(reportType, analytics.snapshot);

      let userId: number | null = null;
      if (req.user) {
        const u = await getOrCreateUser({ uid: req.user.uid, email: req.user.email ?? '' });
        userId = u.id;
      }

      const [saved] = await db
        .insert(aiReports)
        .values({
          userId,
          title: generated.title,
          reportType,
          summary: generated.summary,
          metrics: analytics.snapshot as unknown as Record<string, unknown>,
        })
        .returning();

      res.status(201).json({ report: saved });
    } catch (error: unknown) {
      console.error('POST /api/ai/reports/generate error:', error);
      const msg = error instanceof Error ? error.message : 'Failed to generate AI report.';
      res.status(502).json({ error: msg });
    }
  });

  // =========================================================================
  // SUPPORT TICKETS
  // =========================================================================
  app.post('/api/support', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const email = String(req.body?.email || req.user?.email || '').trim();
      const subject = String(req.body?.subject || '').trim().slice(0, 120);
      const category = String(req.body?.category || 'GENERAL').trim().slice(0, 40);
      const message = String(req.body?.message || '').trim().slice(0, 2000);

      if (!email || !subject || !message) {
        res.status(400).json({ error: 'Email, subject, and message are required.' });
        return;
      }

      let userId: number | null = null;
      if (req.user) {
        const u = await getOrCreateUser({ uid: req.user.uid, email: req.user.email ?? '' });
        userId = u.id;
      }

      const [ticket] = await db
        .insert(supportTickets)
        .values({ userId, email, subject, category, message })
        .returning();

      res.status(201).json({ ticket });
    } catch (error) {
      console.error('POST /api/support error:', error);
      res.status(500).json({ error: 'Unable to submit support ticket.' });
    }
  });

  // =========================================================================
  // AVIATOR X CONTROL CENTER (RBAC ADMIN ROUTES + IMMUTABLE AUDIT LOGS)
  // =========================================================================
  app.get('/api/admin/overview', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const admin = await resolveAdminUser(req);
      if (!admin) {
        res.status(403).json({ error: 'Administrator privileges required.' });
        return;
      }

      const [
        allUsers,
        allGames,
        recentRounds,
        allPayments,
        allWithdrawals,
        allPromos,
        allReferrals,
        allReports,
        complianceRows,
        recentAudits,
        allTickets,
        contentRows,
        totalBetsCount,
        completedDepositAggs,
      ] = await Promise.all([
        db.select().from(users).orderBy(desc(users.createdAt)).limit(1000),
        db.select().from(games).orderBy(games.id),
        db.select().from(gameRounds).orderBy(desc(gameRounds.roundNumber)).limit(30),
        db.select().from(paymentTransactions).orderBy(desc(paymentTransactions.createdAt)).limit(500),
        db.select().from(withdrawalRequests).orderBy(desc(withdrawalRequests.createdAt)).limit(200),
        db.select().from(promotionalCampaigns).orderBy(promotionalCampaigns.id),
        db.select().from(referrals).orderBy(desc(referrals.createdAt)).limit(1000),
        db.select().from(aiReports).orderBy(desc(aiReports.createdAt)).limit(20),
        db.select().from(complianceSettings).where(eq(complianceSettings.key, 'global')),
        db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(60),
        db.select().from(supportTickets).orderBy(desc(supportTickets.createdAt)).limit(40),
        db.select().from(siteContent),
        db.select({ total: count() }).from(gameBets),
        db
          .select({
            userId: paymentTransactions.userId,
            totalKes: sql<number>`coalesce(sum(${paymentTransactions.amountKes}), 0)`,
          })
          .from(paymentTransactions)
          .where(eq(paymentTransactions.status, 'COMPLETED'))
          .groupBy(paymentTransactions.userId),
      ]);

      const completedPayments = allPayments.filter((p) => p.status === 'COMPLETED');
      const totalSandboxDeposited = completedPayments.reduce((s, p) => s + p.amountKes, 0);

      // Build comprehensive Influencer / Referral Deposit & 35% Revenue Attribution
      const userById = new Map(allUsers.map((u) => [u.id, u]));
      const userByRefCode = new Map(allUsers.map((u) => [u.referralCode.toUpperCase(), u]));
      const completedDepositsByUserId = new Map<number, number>();
      for (const agg of completedDepositAggs) {
        completedDepositsByUserId.set(agg.userId, Number(agg.totalKes || 0));
      }

      const referralRecordByClientId = new Map<
        number,
        {
          id: number;
          referrerId: number;
          referralCode: string;
          referrerName: string;
          referrerEmail: string;
          referredName: string;
          referredEmail: string;
          status: string;
          fraudRiskScore: number;
          hasDeposited: boolean;
          totalDepositedKes: number;
          influencerRevenueKes: number;
          createdAt: string;
        }
      >();

      for (const ref of allReferrals) {
        const referrer = userById.get(ref.referrerUserId);
        const client = userById.get(ref.referredUserId);
        if (!referrer || !client || referrer.id === client.id) continue;
        const totalDepositedKes = Number((completedDepositsByUserId.get(client.id) || 0).toFixed(2));
        const hasDeposited = totalDepositedKes > 0;
        const influencerRevenueKes = hasDeposited
          ? Number((totalDepositedKes * INFLUENCER_REVENUE_RATE).toFixed(2))
          : 0;
        referralRecordByClientId.set(client.id, {
          id: ref.id,
          referrerId: referrer.id,
          referralCode: ref.referralCode,
          referrerName: referrer.displayName,
          referrerEmail: referrer.email,
          referredName: client.displayName,
          referredEmail: client.email,
          status: hasDeposited ? 'DEPOSITED' : ref.status,
          fraudRiskScore: ref.fraudRiskScore,
          hasDeposited,
          totalDepositedKes,
          influencerRevenueKes,
          createdAt: ref.createdAt.toISOString(),
        });
      }

      for (const u of allUsers) {
        if (!u.referredByCode || referralRecordByClientId.has(u.id)) continue;
        const referrer = userByRefCode.get(u.referredByCode.toUpperCase());
        if (!referrer || referrer.id === u.id) continue;
        const totalDepositedKes = Number((completedDepositsByUserId.get(u.id) || 0).toFixed(2));
        const hasDeposited = totalDepositedKes > 0;
        const influencerRevenueKes = hasDeposited
          ? Number((totalDepositedKes * INFLUENCER_REVENUE_RATE).toFixed(2))
          : 0;
        referralRecordByClientId.set(u.id, {
          id: u.id,
          referrerId: referrer.id,
          referralCode: referrer.referralCode,
          referrerName: referrer.displayName,
          referrerEmail: referrer.email,
          referredName: u.displayName,
          referredEmail: u.email,
          status: hasDeposited ? 'DEPOSITED' : 'REGISTERED',
          fraudRiskScore: 0,
          hasDeposited,
          totalDepositedKes,
          influencerRevenueKes,
          createdAt: u.createdAt.toISOString(),
        });
      }

      const enrichedAdminReferrals = Array.from(referralRecordByClientId.values()).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );

      const influencerMap = new Map<
        number,
        {
          referrerId: number;
          referrerUid: string;
          referrerName: string;
          referrerEmail: string;
          referralCode: string;
          totalJoined: number;
          depositedClientsCount: number;
          totalClientDepositsKes: number;
          influencerRevenueKes: number;
        }
      >();
      for (const rec of enrichedAdminReferrals) {
        const referrer = userById.get(rec.referrerId);
        if (!referrer) continue;
        const entry = influencerMap.get(referrer.id) || {
          referrerId: referrer.id,
          referrerUid: referrer.uid,
          referrerName: referrer.displayName,
          referrerEmail: referrer.email,
          referralCode: referrer.referralCode,
          totalJoined: 0,
          depositedClientsCount: 0,
          totalClientDepositsKes: 0,
          influencerRevenueKes: 0,
        };
        entry.totalJoined += 1;
        if (rec.hasDeposited) {
          entry.depositedClientsCount += 1;
          entry.totalClientDepositsKes = Number(
            (entry.totalClientDepositsKes + rec.totalDepositedKes).toFixed(2),
          );
          entry.influencerRevenueKes = Number(
            (entry.totalClientDepositsKes * INFLUENCER_REVENUE_RATE).toFixed(2),
          );
        }
        influencerMap.set(referrer.id, entry);
      }

      const influencerStats = Array.from(influencerMap.values()).sort(
        (a, b) =>
          b.influencerRevenueKes - a.influencerRevenueKes ||
          b.depositedClientsCount - a.depositedClientsCount ||
          b.totalJoined - a.totalJoined,
      );

      const totalDepositedReferrals = enrichedAdminReferrals.filter((r) => r.hasDeposited).length;
      const totalReferredDepositsKes = Number(
        enrichedAdminReferrals
          .filter((r) => r.hasDeposited)
          .reduce((s, r) => s + r.totalDepositedKes, 0)
          .toFixed(2),
      );
      const totalInfluencerRevenueKes = Number(
        (totalReferredDepositsKes * INFLUENCER_REVENUE_RATE).toFixed(2),
      );

      const pendingPayments = allPayments.filter((p) => p.status === 'PENDING');
      const enrichedPayments = allPayments.map((p) => {
        const owner = userById.get(p.userId);
        return {
          ...p,
          userUid: owner?.uid,
          userName: owner?.displayName,
          userEmail: owner?.email,
        };
      });
      const enrichedWithdrawals = allWithdrawals.map((w) => {
        const owner = userById.get(w.userId);
        return {
          ...w,
          userUid: owner?.uid,
          userName: owner?.displayName,
          userEmail: owner?.email,
        };
      });

      res.json({
        admin: { id: admin.id, email: admin.email, role: admin.role },
        dataSource: 'cloudSql',
        dataWarning: null,
        mpesaEnv: (process.env['MPESA_ENV'] || '').trim().toLowerCase() === 'production' ? 'PRODUCTION' : 'SANDBOX',
        kpis: {
          totalUsers: allUsers.length,
          activeUsers: allUsers.filter((u) => u.status === 'ACTIVE').length,
          totalGames: allGames.length,
          activeGames: allGames.filter((g) => g.status === 'ACTIVE').length,
          totalBets: totalBetsCount[0]?.total ?? 0,
          totalPayments: allPayments.length,
          completedPayments: completedPayments.length,
          pendingPayments: pendingPayments.length,
          failedPayments: allPayments.filter((p) => p.status === 'FAILED').length,
          totalSandboxDeposited,
          totalAiReports: allReports.length,
          openTickets: allTickets.filter((t) => t.status === 'OPEN').length,
          totalReferredUsers: enrichedAdminReferrals.length,
          totalDepositedReferrals,
          totalReferredDepositsKes,
          totalInfluencerRevenueKes,
        },
        engineHealth: aviatorEngine.getHealth(),
        users: allUsers.map((u) => sanitizeUser(u)),
        games: allGames.filter((g) => g.slug === 'aviator-x'),
        rounds: recentRounds,
        payments: enrichedPayments,
        withdrawals: enrichedWithdrawals,
        promotions: allPromos,
        referrals: enrichedAdminReferrals,
        influencerStats,
        aiReports: allReports,
        compliance: complianceRows[0] ?? null,
        auditLogs: recentAudits,
        supportTickets: allTickets,
        siteContent: contentRows,
      });
    } catch (error) {
      console.error('GET /api/admin/overview error:', error);
      res.status(500).json({ error: 'Unable to load Control Center data.' });
    }
  });

  app.patch('/api/admin/withdrawals/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const admin = await resolveAdminUser(req, ['FINANCE_ADMIN', 'SUPER_ADMIN']);
      if (!admin) {
        res.status(403).json({ error: 'Finance or Super Administrator permissions required.' });
        return;
      }
      const targetId = Number(req.params.id);
      const nextStatus = String(req.body?.status || '').toUpperCase();
      if (!Number.isFinite(targetId) || !['COMPLETED', 'REJECTED'].includes(nextStatus)) {
        res.status(400).json({ error: 'Status must be COMPLETED or REJECTED.' });
        return;
      }

      const [existing] = await db
        .select()
        .from(withdrawalRequests)
        .where(eq(withdrawalRequests.id, targetId));
      if (!existing) {
        res.status(404).json({ error: 'Withdrawal request not found.' });
        return;
      }
      if (existing.status !== 'PROCESSING') {
        res.status(400).json({ error: `Withdrawal is already ${existing.status}.` });
        return;
      }

      const [updated] = await db
        .update(withdrawalRequests)
        .set({ status: nextStatus, updatedAt: new Date() })
        .where(eq(withdrawalRequests.id, targetId))
        .returning();

      if (nextStatus === 'REJECTED') {
        await recordDoubleEntry({
          userId: existing.userId,
          accountType: 'SANDBOX_CASH',
          direction: 'CREDIT',
          amount: existing.grossAmountKes,
          referenceType: 'WITHDRAWAL_REFUND',
          referenceId: existing.referenceCode,
          description: `Refund for rejected withdrawal ${existing.referenceCode}`,
        });
      }

      await db.insert(notifications).values({
        userId: existing.userId,
        title: nextStatus === 'COMPLETED' ? 'Withdrawal Completed' : 'Withdrawal Reversed',
        message:
          nextStatus === 'COMPLETED'
            ? `Your withdrawal ${existing.referenceCode} has been processed to ${existing.phone}.`
            : `Withdrawal ${existing.referenceCode} was reversed and KSh ${existing.grossAmountKes.toLocaleString()} returned to your Real balance.`,
        category: 'PAYMENT',
      });

      await logAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: `ADMIN_WITHDRAWAL_${nextStatus}`,
        targetType: 'withdrawal_requests',
        targetId: String(targetId),
        details: {
          referenceCode: existing.referenceCode,
          grossAmountKes: existing.grossAmountKes,
          taxAmountKes: existing.taxAmountKes,
          netPayoutKes: existing.netPayoutKes,
        },
        ipAddress: req.ip,
      });

      res.json({ withdrawal: updated });
    } catch (error) {
      console.error('PATCH /api/admin/withdrawals/:id error:', error);
      res.status(500).json({ error: 'Unable to update withdrawal status.' });
    }
  });

  app.patch('/api/admin/payments/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const admin = await resolveAdminUser(req, ['FINANCE_ADMIN', 'SUPER_ADMIN']);
      if (!admin) {
        res.status(403).json({ error: 'Finance or Super Administrator permissions required.' });
        return;
      }
      const targetId = Number(req.params.id);
      const nextStatus = String(req.body?.status || '').toUpperCase();
      const customReceipt =
        typeof req.body?.mpesaReceipt === 'string' ? req.body.mpesaReceipt.trim().slice(0, 32) : '';

      if (!Number.isFinite(targetId) || !['COMPLETED', 'FAILED'].includes(nextStatus)) {
        res.status(400).json({ error: 'Status must be COMPLETED or FAILED.' });
        return;
      }

      const [existing] = await db
        .select()
        .from(paymentTransactions)
        .where(eq(paymentTransactions.id, targetId));
      if (!existing) {
        res.status(404).json({ error: 'Deposit transaction not found.' });
        return;
      }
      if (existing.status === 'COMPLETED') {
        res.status(400).json({ error: 'Deposit is already COMPLETED.' });
        return;
      }
      if (nextStatus === 'FAILED' && existing.status === 'FAILED') {
        res.status(400).json({ error: 'Deposit is already FAILED.' });
        return;
      }

      const receipt =
        nextStatus === 'COMPLETED'
          ? customReceipt || existing.mpesaReceipt || `ADM${crypto.randomBytes(4).toString('hex').toUpperCase()}`
          : existing.mpesaReceipt;

      const [updated] = await db
        .update(paymentTransactions)
        .set({
          status: nextStatus,
          mpesaReceipt: receipt,
          resultCode: nextStatus === 'COMPLETED' ? 0 : 1032,
          resultDesc:
            nextStatus === 'COMPLETED'
              ? 'Verified and credited by administrator.'
              : 'Marked failed by administrator.',
          updatedAt: new Date(),
        })
        .where(and(eq(paymentTransactions.id, targetId), eq(paymentTransactions.status, existing.status)))
        .returning();

      if (!updated) {
        res.status(409).json({ error: 'Deposit was already processed.' });
        return;
      }

      if (nextStatus === 'COMPLETED') {
        await recordDoubleEntry({
          userId: existing.userId,
          accountType: 'SANDBOX_CASH',
          direction: 'CREDIT',
          amount: existing.amountKes,
          referenceType: 'MPESA_DEPOSIT',
          referenceId: receipt || existing.checkoutRequestId,
          description: `M-PESA Deposit Verified (${receipt || existing.checkoutRequestId})`,
        });
        await db.insert(notifications).values({
          userId: existing.userId,
          title: 'M-PESA Deposit Credited',
          message: `Your deposit of KSh ${existing.amountKes.toLocaleString()} (Ref: ${receipt}) has been credited to your Real balance.`,
          category: 'PAYMENT',
        });
      }

      await logAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: `ADMIN_DEPOSIT_${nextStatus}`,
        targetType: 'payment_transactions',
        targetId: String(targetId),
        details: { amountKes: existing.amountKes, receipt, checkoutRequestId: existing.checkoutRequestId },
        ipAddress: req.ip,
      });

      res.json({ payment: updated });
    } catch (error) {
      console.error('PATCH /api/admin/payments/:id error:', error);
      res.status(500).json({ error: 'Unable to reconcile deposit.' });
    }
  });

  app.patch('/api/admin/users/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const admin = await resolveAdminUser(req, ['SUPPORT_ADMIN', 'SUPER_ADMIN']);
      if (!admin) {
        res.status(403).json({ error: 'Insufficient admin permissions.' });
        return;
      }
      const targetId = Number(req.params.id);
      const {
        status,
        kycStatus,
        role,
        uid,
        displayName,
        phone,
        demoBalance,
        sandboxCashBalance,
        realBalance,
        referredByCode,
      } = req.body as {
        status?: string;
        kycStatus?: string;
        role?: string;
        uid?: string;
        displayName?: string;
        phone?: string | null;
        demoBalance?: number | string;
        sandboxCashBalance?: number | string;
        realBalance?: number | string;
        referredByCode?: string | null;
      };
      const updates: Partial<typeof users.$inferInsert> = {};
      if (status && ['ACTIVE', 'SUSPENDED', 'SELF_EXCLUDED'].includes(status)) {
        updates.status = status;
      }
      if (kycStatus && ['UNVERIFIED', 'PENDING', 'VERIFIED'].includes(kycStatus)) {
        updates.kycStatus = kycStatus;
      }
      if (role && admin.role === 'SUPER_ADMIN' && (ADMIN_ROLES.has(role) || role === 'USER')) {
        updates.role = role;
      }
      if (typeof displayName === 'string' && displayName.trim().length >= 1) {
        updates.displayName = displayName.trim().slice(0, 80);
      }
      if (phone !== undefined) {
        const cleanPhone = typeof phone === 'string' ? phone.trim().slice(0, 24) : '';
        updates.phone = cleanPhone || null;
      }
      if (demoBalance !== undefined && demoBalance !== '') {
        const parsedDemo = Number(demoBalance);
        if (!Number.isFinite(parsedDemo) || parsedDemo < 0 || parsedDemo > 100000000) {
          res.status(400).json({ error: 'Demo balance must be between 0 and 100,000,000 KES.' });
          return;
        }
        updates.demoBalance = Number(parsedDemo.toFixed(2));
      }
      const rawReal = sandboxCashBalance !== undefined ? sandboxCashBalance : realBalance;
      if (rawReal !== undefined && rawReal !== '') {
        const parsedReal = Number(rawReal);
        if (!Number.isFinite(parsedReal) || parsedReal < 0 || parsedReal > 100000000) {
          res.status(400).json({ error: 'Real balance must be between 0 and 100,000,000 KES.' });
          return;
        }
        updates.sandboxCashBalance = Number(parsedReal.toFixed(2));
      }
      if (referredByCode !== undefined) {
        const cleanRef = typeof referredByCode === 'string' ? referredByCode.trim().toUpperCase() : '';
        if (!cleanRef) {
          updates.referredByCode = null;
        } else if (/^[A-Z0-9-]{4,24}$/.test(cleanRef)) {
          updates.referredByCode = cleanRef;
        } else {
          res.status(400).json({ error: 'Referral code must be 4–24 letters, numbers, or dashes.' });
          return;
        }
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: 'No valid updates provided.' });
        return;
      }

      const [updated] = await db
        .update(users)
        .set(updates)
        .where(Number.isFinite(targetId) ? eq(users.id, targetId) : eq(users.uid, String(uid || '')))
        .returning();

      if (!updated) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }

      await logAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: 'ADMIN_USER_UPDATED',
        targetType: 'users',
        targetId: String(updated.id),
        details: updates as Record<string, unknown>,
        ipAddress: req.ip,
      });

      res.json({ user: sanitizeUser(updated) });
    } catch (error) {
      console.error('PATCH /api/admin/users/:id error:', error);
      res.status(500).json({ error: 'Unable to update user.' });
    }
  });

  app.patch('/api/admin/games/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const admin = await resolveAdminUser(req, ['GAME_ADMIN', 'SUPER_ADMIN']);
      if (!admin) {
        res.status(403).json({ error: 'Game Administrator permissions required.' });
        return;
      }
      const targetId = Number(req.params.id);
      const { status, minStake, maxStake, name, tagline } = req.body as {
        status?: string;
        minStake?: number;
        maxStake?: number;
        name?: string;
        tagline?: string;
      };
      const updates: Partial<typeof games.$inferInsert> = {};
      if (status && ['ACTIVE', 'INACTIVE'].includes(status)) updates.status = status;
      if (typeof minStake === 'number' && minStake >= 1) updates.minStake = minStake;
      if (typeof maxStake === 'number' && maxStake >= 100) updates.maxStake = maxStake;
      if (typeof name === 'string' && name.trim()) updates.name = name.trim().slice(0, 64);
      if (typeof tagline === 'string' && tagline.trim()) updates.tagline = tagline.trim().slice(0, 120);

      const [updated] = await db
        .update(games)
        .set(updates)
        .where(eq(games.id, targetId))
        .returning();

      await logAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: 'ADMIN_GAME_UPDATED',
        targetType: 'games',
        targetId: String(targetId),
        details: updates as Record<string, unknown>,
        ipAddress: req.ip,
      });

      res.json({ game: updated });
    } catch (error) {
      console.error('PATCH /api/admin/games/:id error:', error);
      res.status(500).json({ error: 'Unable to update game.' });
    }
  });

  app.patch('/api/admin/aviator/hedging', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseSeeded();
      const admin = await resolveAdminUser(req, ['GAME_ADMIN', 'SUPER_ADMIN']);
      if (!admin) {
        res.status(403).json({
          error: 'Administrator privileges (GAME_ADMIN or SUPER_ADMIN) required to adjust the Aviator hedging factor.',
        });
        return;
      }

      const rawHedging = Number(req.body?.hedgingFactor);
      const rawMaxCap =
        req.body?.maxPayoutCapKes !== undefined ? Number(req.body.maxPayoutCapKes) : undefined;

      if (!Number.isFinite(rawHedging) || rawHedging < 1.0 || rawHedging > 25.0) {
        res.status(400).json({ error: 'Hedging factor must be a number between 1.0% and 25.0%.' });
        return;
      }
      if (
        rawMaxCap !== undefined &&
        (!Number.isFinite(rawMaxCap) || rawMaxCap < 10000 || rawMaxCap > 10000000)
      ) {
        res.status(400).json({
          error: 'Max round exposure cap must be between KSh 10,000 and KSh 10,000,000.',
        });
        return;
      }

      const hedgingFactor = Number(rawHedging.toFixed(2));
      const effectiveRtp = Number((100 - hedgingFactor).toFixed(2));
      const updates: Partial<typeof complianceSettings.$inferInsert> = {
        hedgingFactor,
        updatedBy: admin.email,
        updatedAt: new Date(),
      };
      if (rawMaxCap !== undefined) {
        updates.maxPayoutCapKes = Math.round(rawMaxCap);
      }

      const [updatedCompliance] = await db
        .update(complianceSettings)
        .set(updates)
        .where(eq(complianceSettings.key, 'global'))
        .returning();

      await db
        .update(games)
        .set({ rtpPercent: effectiveRtp })
        .where(eq(games.slug, 'aviator-x'));

      aviatorEngine.setHedgingConfig({
        hedgingFactor,
        maxPayoutCapKes: updates.maxPayoutCapKes,
      });

      await logAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: 'ADMIN_AVIATOR_HEDGING_UPDATED',
        targetType: 'aviator_engine',
        targetId: 'aviator-x',
        details: {
          hedgingFactor,
          effectiveRtpPercent: effectiveRtp,
          maxPayoutCapKes: aviatorEngine.getHedgingConfig().maxPayoutCapKes,
        },
        ipAddress: req.ip,
      });

      res.json({
        hedging: aviatorEngine.getHedgingConfig(),
        compliance: updatedCompliance,
      });
    } catch (error) {
      console.error('PATCH /api/admin/aviator/hedging error:', error);
      res.status(500).json({ error: 'Unable to update Aviator hedging factor.' });
    }
  });

  app.post('/api/admin/promotions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const admin = await resolveAdminUser(req, ['MARKETING_ADMIN', 'SUPER_ADMIN']);
      if (!admin) {
        res.status(403).json({ error: 'Marketing Administrator permissions required.' });
        return;
      }
      const { code, name, campaignType, ratePercent, minDepositKes, maxBonusKes, budgetKes, expiryDays, eligibilityRules } =
        req.body as Record<string, unknown>;

      // Compliance Rule: New deposit-linked promotions ALWAYS start DISABLED_PENDING_APPROVAL
      const [created] = await db
        .insert(promotionalCampaigns)
        .values({
          code: String(code || `PROMO${Date.now().toString().slice(-4)}`).toUpperCase().slice(0, 24),
          name: String(name || 'New Promotional Campaign').slice(0, 100),
          campaignType: ['WELCOME', 'REFERRAL', 'SEASONAL'].includes(String(campaignType))
            ? String(campaignType)
            : 'SEASONAL',
          ratePercent: Math.max(0, Math.min(200, Number(ratePercent || 50))),
          minDepositKes: Math.max(100, Number(minDepositKes || 100)),
          maxBonusKes: Math.max(100, Number(maxBonusKes || 5000)),
          budgetKes: Math.max(1000, Number(budgetKes || 250000)),
          expiryDays: Math.max(1, Number(expiryDays || 14)),
          status: 'DISABLED_PENDING_APPROVAL',
          regulatoryApproved: false,
          eligibilityRules: String(
            eligibilityRules || 'Pending Kenyan Gambling Regulatory Authority & legal counsel approval.',
          ).slice(0, 300),
        })
        .returning();

      await logAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: 'ADMIN_PROMO_CREATED',
        targetType: 'promotional_campaigns',
        targetId: String(created.id),
        details: { code: created.code, ratePercent: created.ratePercent, status: created.status },
        ipAddress: req.ip,
      });

      res.status(201).json({ promotion: created });
    } catch (error) {
      console.error('POST /api/admin/promotions error:', error);
      res.status(500).json({ error: 'Unable to create promotion campaign.' });
    }
  });

  app.patch('/api/admin/promotions/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const admin = await resolveAdminUser(req, ['MARKETING_ADMIN', 'SUPER_ADMIN']);
      if (!admin) {
        res.status(403).json({ error: 'Marketing Administrator permissions required.' });
        return;
      }
      const targetId = Number(req.params.id);
      const { ratePercent, minDepositKes, maxBonusKes, budgetKes, status } = req.body as {
        ratePercent?: number;
        minDepositKes?: number;
        maxBonusKes?: number;
        budgetKes?: number;
        status?: string;
      };

      const [existing] = await db
        .select()
        .from(promotionalCampaigns)
        .where(eq(promotionalCampaigns.id, targetId));
      if (!existing) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      // Enforce compliance: cannot activate production promotion without regulatory approval
      if (status === 'ACTIVE' && !existing.regulatoryApproved) {
        res.status(403).json({
          error:
            'Compliance lock: deposit-linked promotions cannot be activated until legal counsel and the Gambling Regulatory Authority confirm approval.',
        });
        return;
      }

      const updates: Partial<typeof promotionalCampaigns.$inferInsert> = {};
      if (typeof ratePercent === 'number') updates.ratePercent = Math.max(0, Math.min(200, ratePercent));
      if (typeof minDepositKes === 'number') updates.minDepositKes = Math.max(100, minDepositKes);
      if (typeof maxBonusKes === 'number') updates.maxBonusKes = Math.max(100, maxBonusKes);
      if (typeof budgetKes === 'number') updates.budgetKes = Math.max(1000, budgetKes);
      if (status && ['DISABLED_PENDING_APPROVAL', 'SANDBOX_TEST'].includes(status)) {
        updates.status = status;
      }

      const [updated] = await db
        .update(promotionalCampaigns)
        .set(updates)
        .where(eq(promotionalCampaigns.id, targetId))
        .returning();

      await logAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: 'ADMIN_PROMO_UPDATED',
        targetType: 'promotional_campaigns',
        targetId: String(targetId),
        details: updates as Record<string, unknown>,
        ipAddress: req.ip,
      });

      res.json({ promotion: updated });
    } catch (error) {
      console.error('PATCH /api/admin/promotions/:id error:', error);
      res.status(500).json({ error: 'Unable to update promotion.' });
    }
  });

  app.patch('/api/admin/compliance', requireAuth, async (req: AuthRequest, res) => {
    try {
      const admin = await resolveAdminUser(req, ['SUPER_ADMIN']);
      if (!admin) {
        res.status(403).json({ error: 'Super Administrator role required for compliance controls.' });
        return;
      }
      const { aiAssistantEnabled, allowedJurisdictions, minAge, regulatoryNotice } = req.body as {
        aiAssistantEnabled?: boolean;
        allowedJurisdictions?: string[];
        minAge?: number;
        regulatoryNotice?: string;
      };

      const updates: Partial<typeof complianceSettings.$inferInsert> = {
        updatedBy: admin.email,
        updatedAt: new Date(),
      };
      if (typeof aiAssistantEnabled === 'boolean') updates.aiAssistantEnabled = aiAssistantEnabled;
      if (Array.isArray(allowedJurisdictions)) {
        updates.allowedJurisdictions = allowedJurisdictions.map((c) => String(c).toUpperCase().slice(0, 4));
      }
      if (typeof minAge === 'number' && minAge >= 18 && minAge <= 25) updates.minAge = minAge;
      if (typeof regulatoryNotice === 'string' && regulatoryNotice.trim()) {
        updates.regulatoryNotice = regulatoryNotice.trim().slice(0, 600);
      }

      const [updated] = await db
        .update(complianceSettings)
        .set(updates)
        .where(eq(complianceSettings.key, 'global'))
        .returning();

      await logAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: 'ADMIN_COMPLIANCE_UPDATED',
        targetType: 'compliance_settings',
        targetId: 'global',
        details: updates as Record<string, unknown>,
        ipAddress: req.ip,
      });

      res.json({ compliance: updated });
    } catch (error) {
      console.error('PATCH /api/admin/compliance error:', error);
      res.status(500).json({ error: 'Unable to update compliance configuration.' });
    }
  });

  app.patch('/api/admin/content/:key', requireAuth, async (req: AuthRequest, res) => {
    try {
      const admin = await resolveAdminUser(req, ['MARKETING_ADMIN', 'SUPER_ADMIN']);
      if (!admin) {
        res.status(403).json({ error: 'Administrator permissions required.' });
        return;
      }
      const key = String(req.params.key);
      const { content } = req.body as { content?: Record<string, unknown> };
      if (!content || typeof content !== 'object') {
        res.status(400).json({ error: 'Content JSON payload required.' });
        return;
      }

      const [updated] = await db
        .update(siteContent)
        .set({ content, updatedAt: new Date() })
        .where(eq(siteContent.key, key))
        .returning();

      await logAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: 'ADMIN_CONTENT_UPDATED',
        targetType: 'site_content',
        targetId: key,
        details: { keys: Object.keys(content) },
        ipAddress: req.ip,
      });

      res.json({ siteContent: updated });
    } catch (error) {
      console.error('PATCH /api/admin/content/:key error:', error);
      res.status(500).json({ error: 'Unable to update website/mobile content.' });
    }
  });

  app.patch('/api/admin/support/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const admin = await resolveAdminUser(req, ['SUPPORT_ADMIN', 'SUPER_ADMIN']);
      if (!admin) {
        res.status(403).json({ error: 'Support Administrator permissions required.' });
        return;
      }
      const id = Number(req.params.id);
      const status = String(req.body?.status || 'RESOLVED');
      const [updated] = await db
        .update(supportTickets)
        .set({ status: ['OPEN', 'IN_PROGRESS', 'RESOLVED'].includes(status) ? status : 'RESOLVED' })
        .where(eq(supportTickets.id, id))
        .returning();

      await logAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: 'ADMIN_SUPPORT_TICKET_UPDATED',
        targetType: 'support_tickets',
        targetId: String(id),
        details: { status },
        ipAddress: req.ip,
      });

      res.json({ ticket: updated });
    } catch (error) {
      console.error('PATCH /api/admin/support/:id error:', error);
      res.status(500).json({ error: 'Unable to update support ticket.' });
    }
  });

  // =========================================================================
  // WEBSITE ANALYTICS BEACON & ADMIN LIVE DIAGNOSTICS
  // =========================================================================
  const ALLOWED_ANALYTICS_VIEWS = new Set([
    'home',
    'dashboard',
    'aviator',
    'ai',
    'history',
    'promotions',
    'referrals',
    'profile',
    'support',
    'admin',
  ]);
  const ALLOWED_DEVICES = new Set(['desktop', 'tablet', 'mobile']);
  const pageViewEvents: {
    view: string;
    device: string;
    sessionId: string;
    timestamp: string;
  }[] = [];

  app.post('/api/analytics/pageview', (req, res) => {
    const view = String(req.body?.view || '').trim().toLowerCase();
    const device = String(req.body?.device || 'desktop').trim().toLowerCase();
    const sessionId = String(req.body?.sessionId || '')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 32);

    if (!ALLOWED_ANALYTICS_VIEWS.has(view)) {
      res.status(400).json({ error: 'Invalid view.' });
      return;
    }

    pageViewEvents.unshift({
      view,
      device: ALLOWED_DEVICES.has(device) ? device : 'desktop',
      sessionId: sessionId || 'anon',
      timestamp: new Date().toISOString(),
    });
    if (pageViewEvents.length > 500) {
      pageViewEvents.length = 500;
    }
    res.status(200).json({ ok: true });
  });

  app.get('/api/admin/diagnostics', requireAuth, async (req: AuthRequest, res) => {
    try {
      const admin = await resolveAdminUser(req);
      if (!admin) {
        res.status(403).json({ error: 'Administrator authorization required.' });
        return;
      }

      let dbOk = false;
      let dbLatencyMs = 0;
      let dbDetail = 'Connected';
      const dbStart = Date.now();
      try {
        await db.execute(sql`SELECT 1`);
        dbLatencyMs = Date.now() - dbStart;
        dbOk = true;
      } catch {
        dbLatencyMs = Date.now() - dbStart;
        dbOk = false;
        dbDetail = 'Database probe failed';
      }

      const mem = process.memoryUsage();
      const viewCounts: Record<string, number> = {};
      const deviceCounts: Record<string, number> = { desktop: 0, tablet: 0, mobile: 0 };
      const uniqueSessions = new Set<string>();
      for (const ev of pageViewEvents) {
        viewCounts[ev.view] = (viewCounts[ev.view] || 0) + 1;
        deviceCounts[ev.device] = (deviceCounts[ev.device] || 0) + 1;
        uniqueSessions.add(ev.sessionId);
      }

      const snap = aviatorEngine.getSnapshot();
      res.json({
        timestamp: new Date().toISOString(),
        server: {
          status: 'OPERATIONAL',
          nodeVersion: process.version,
          uptimeSeconds: Math.round(process.uptime()),
          memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
          heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
          envMode: process.env['NODE_ENV'] || 'development',
        },
        database: {
          ok: dbOk,
          latencyMs: dbLatencyMs,
          detail: dbDetail,
        },
        services: {
          geminiConfigured: Boolean(process.env['GEMINI_API_KEY']),
          mpesaConfigured: Boolean(
            process.env['MPESA_CONSUMER_KEY'] && process.env['MPESA_CONSUMER_SECRET'],
          ),
          wsClients: snap.connectedClients,
          aviatorPhase: snap.phase,
          aviatorRound: snap.roundNumber,
        },
        traffic: {
          totalPageViews: pageViewEvents.length,
          uniqueSessions: uniqueSessions.size,
          viewCounts,
          deviceCounts,
          recentEvents: pageViewEvents.slice(0, 30),
        },
      });
    } catch (error) {
      console.error('GET /api/admin/diagnostics error:', error);
      res.status(500).json({ error: 'Unable to run server diagnostics.' });
    }
  });

  // Guarantee JSON responses for unknown /api/* paths and Express middleware errors
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      if (req.path.startsWith('/api/')) {
        const status =
          typeof (err as { status?: number })?.status === 'number'
            ? (err as { status: number }).status
            : 500;
        res.status(status).json({
          error:
            status === 400
              ? 'Invalid JSON request payload.'
              : 'Unexpected server error. Please try again.',
        });
        return;
      }
      next(err);
    },
  );

  // =========================================================================
  // VITE DEV MIDDLEWARE / PRODUCTION STATIC ASSETS
  // =========================================================================
  const server = http.createServer(app);
  aviatorEngine.attach(server);

  if (process.env['NODE_ENV'] !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`AVIATOR X server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
