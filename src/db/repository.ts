import crypto from 'crypto';
import { desc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditLogs,
  notifications,
  users,
  walletLedger,
} from './schema.ts';

const INITIAL_ADMIN_EMAIL = 'samjakoyo26@gmail.com';

export function generateReferralCode(seed: string): string {
  const hash = crypto.createHash('sha256').update(seed + Date.now()).digest('hex');
  return `AVX-${hash.slice(0, 6).toUpperCase()}`;
}

export async function getOrCreateUser(params: {
  uid: string;
  email: string;
  displayName?: string | null;
  avatarUrl?: string | null;
}) {
  const normalizedEmail = params.email.trim().toLowerCase();
  try {
    const existingByUid = await db.select().from(users).where(eq(users.uid, params.uid));
    const existingByEmail =
      existingByUid.length === 0 && normalizedEmail
        ? await db.select().from(users).where(sql`lower(${users.email}) = ${normalizedEmail}`)
        : [];
    const existing = existingByUid.length > 0 ? existingByUid : existingByEmail;

    if (existing.length > 0) {
      // Prefer a row that already has a passwordHash or SUPER_ADMIN role if duplicates ever existed
      const u =
        existing.find((row) => row.role === 'SUPER_ADMIN' && row.passwordHash) ||
        existing.find((row) => Boolean(row.passwordHash)) ||
        existing[0];
      const shouldUpgradeAdmin =
        normalizedEmail === INITIAL_ADMIN_EMAIL.toLowerCase() && u.role === 'USER';
      const [updated] = await db
        .update(users)
        .set({
          email: normalizedEmail || u.email,
          displayName: params.displayName || u.displayName,
          avatarUrl: params.avatarUrl || u.avatarUrl,
          role: shouldUpgradeAdmin ? 'SUPER_ADMIN' : u.role,
          lastLoginAt: new Date(),
        })
        .where(eq(users.id, u.id))
        .returning();
      return updated;
    }

    const isInitialAdmin = normalizedEmail === INITIAL_ADMIN_EMAIL.toLowerCase();
    const referralCode = generateReferralCode(params.uid);
    const [created] = await db
      .insert(users)
      .values({
        uid: params.uid,
        email: normalizedEmail,
        displayName: params.displayName || normalizedEmail.split('@')[0] || 'Pilot',
        avatarUrl: params.avatarUrl || null,
        role: isInitialAdmin ? 'SUPER_ADMIN' : 'USER',
        referralCode,
        demoBalance: 10000,
        sandboxCashBalance: 0,
        promoCreditBalance: 0,
        expiredPromoBalance: 0,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email: normalizedEmail, lastLoginAt: new Date() },
      })
      .returning();

    // Seed initial demo credit ledger entry
    const entryGroupId = `INIT-${crypto.randomBytes(6).toString('hex')}`;
    await db.insert(walletLedger).values([
      {
        userId: created.id,
        entryGroupId,
        accountType: 'DEMO',
        direction: 'CREDIT',
        amount: 10000,
        balanceAfter: 10000,
        referenceType: 'DEMO_TOPUP',
        referenceId: entryGroupId,
        description: 'Initial Free-to-Play Demo Credit Allocation',
      },
      {
        userId: null,
        entryGroupId,
        accountType: 'HOUSE_SETTLEMENT',
        direction: 'DEBIT',
        amount: 10000,
        balanceAfter: 0,
        referenceType: 'DEMO_TOPUP',
        referenceId: entryGroupId,
        description: `Counter-entry for User #${created.id} demo allocation`,
      },
    ]);

    await db.insert(notifications).values({
      userId: created.id,
      title: 'Welcome to AVIATOR X',
      message:
        'Your account is ready with 10,000 KES in Free-to-Play Demo Credits. You can also test M-PESA STK Push deposits in Safaricom Daraja Sandbox mode.',
      category: 'SYSTEM',
    });

    return created;
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Unable to sync user account. Please try again.', { cause: error });
  }
}

export async function recordDoubleEntry(params: {
  userId: number;
  accountType: 'DEMO' | 'SANDBOX_CASH' | 'PROMO' | 'EXPIRED_PROMO';
  direction: 'CREDIT' | 'DEBIT';
  amount: number;
  referenceType: string;
  referenceId: string;
  description: string;
}) {
  const safeAmount = Number(Math.abs(params.amount).toFixed(2));
  if (safeAmount <= 0) return null;

  const delta = params.direction === 'CREDIT' ? safeAmount : -safeAmount;
  const entryGroupId = `LED-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  return await db.transaction(async (tx) => {
    let balanceAfter = 0;
    if (params.accountType === 'DEMO') {
      const [u] = await tx
        .update(users)
        .set({ demoBalance: sql`GREATEST(0, ${users.demoBalance} + ${delta})` })
        .where(eq(users.id, params.userId))
        .returning({ bal: users.demoBalance });
      balanceAfter = u?.bal ?? 0;
    } else if (params.accountType === 'SANDBOX_CASH') {
      const [u] = await tx
        .update(users)
        .set({ sandboxCashBalance: sql`GREATEST(0, ${users.sandboxCashBalance} + ${delta})` })
        .where(eq(users.id, params.userId))
        .returning({ bal: users.sandboxCashBalance });
      balanceAfter = u?.bal ?? 0;
    } else if (params.accountType === 'PROMO') {
      const [u] = await tx
        .update(users)
        .set({ promoCreditBalance: sql`GREATEST(0, ${users.promoCreditBalance} + ${delta})` })
        .where(eq(users.id, params.userId))
        .returning({ bal: users.promoCreditBalance });
      balanceAfter = u?.bal ?? 0;
    } else {
      const [u] = await tx
        .update(users)
        .set({ expiredPromoBalance: sql`GREATEST(0, ${users.expiredPromoBalance} + ${delta})` })
        .where(eq(users.id, params.userId))
        .returning({ bal: users.expiredPromoBalance });
      balanceAfter = u?.bal ?? 0;
    }

    const counterDirection = params.direction === 'CREDIT' ? 'DEBIT' : 'CREDIT';
    await tx.insert(walletLedger).values([
      {
        userId: params.userId,
        entryGroupId,
        accountType: params.accountType,
        direction: params.direction,
        amount: safeAmount,
        balanceAfter: Number(balanceAfter.toFixed(2)),
        referenceType: params.referenceType,
        referenceId: params.referenceId,
        description: params.description,
      },
      {
        userId: null,
        entryGroupId,
        accountType: 'HOUSE_SETTLEMENT',
        direction: counterDirection,
        amount: safeAmount,
        balanceAfter: 0,
        referenceType: params.referenceType,
        referenceId: params.referenceId,
        description: `Double-entry offset: ${params.description}`,
      },
    ]);

    return { entryGroupId, balanceAfter: Number(balanceAfter.toFixed(2)) };
  });
}

export async function logAudit(params: {
  actorUserId?: number | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId?: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
}) {
  try {
    await db.insert(auditLogs).values({
      actorUserId: params.actorUserId ?? null,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId ?? null,
      details: params.details ?? {},
      ipAddress: params.ipAddress ?? null,
    });
  } catch (error) {
    console.error('Failed to write immutable audit log:', error);
  }
}

export async function getRecentAuditLogs(limit = 40) {
  return db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(limit);
}
