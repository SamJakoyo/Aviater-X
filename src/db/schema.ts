import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull(),
    passwordHash: text('password_hash'),
    displayName: text('display_name').notNull().default('Pilot'),
    phone: text('phone'),
    avatarUrl: text('avatar_url'),
    role: text('role').notNull().default('USER'), // USER | SUPER_ADMIN | FINANCE_ADMIN | GAME_ADMIN | SUPPORT_ADMIN | MARKETING_ADMIN | ANALYTICS_ADMIN
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | SUSPENDED | SELF_EXCLUDED
    ageVerified: boolean('age_verified').notNull().default(false),
    dateOfBirth: text('date_of_birth'),
    kycStatus: text('kyc_status').notNull().default('UNVERIFIED'), // UNVERIFIED | PENDING | VERIFIED
    jurisdiction: text('jurisdiction').notNull().default('KE'),
    referralCode: text('referral_code').notNull().unique(),
    referredByCode: text('referred_by_code'),
    demoBalance: doublePrecision('demo_balance').notNull().default(10000),
    sandboxCashBalance: doublePrecision('sandbox_cash_balance').notNull().default(0),
    promoCreditBalance: doublePrecision('promo_credit_balance').notNull().default(0),
    expiredPromoBalance: doublePrecision('expired_promo_balance').notNull().default(0),
    preferences: jsonb('preferences').$type<Record<string, unknown>>().default({}),
    lastLoginAt: timestamp('last_login_at').defaultNow(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('users_email_idx').on(table.email),
    index('users_referral_code_idx').on(table.referralCode),
  ],
);

export const games = pgTable(
  'games',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    category: text('category').notNull(), // FLAGSHIP | CRASH | CASINO
    tagline: text('tagline').notNull(),
    description: text('description').notNull(),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | INACTIVE
    rtpPercent: doublePrecision('rtp_percent').notNull().default(75.0),
    minStake: doublePrecision('min_stake').notNull().default(10),
    maxStake: doublePrecision('max_stake').notNull().default(50000),
    accentHex: text('accent_hex').notNull().default('#F12E3B'),
    config: jsonb('config').$type<Record<string, unknown>>().default({}),
    totalRoundsPlayed: integer('total_rounds_played').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('games_category_idx').on(table.category)],
);

export const gameRounds = pgTable(
  'game_rounds',
  {
    id: serial('id').primaryKey(),
    roundNumber: integer('round_number').notNull(),
    gameSlug: text('game_slug').notNull().default('aviator-x'),
    crashMultiplier: doublePrecision('crash_multiplier').notNull(),
    serverSeedHash: text('server_seed_hash').notNull(),
    serverSeed: text('server_seed').notNull(),
    status: text('status').notNull().default('CRASHED'), // BETTING | FLYING | CRASHED
    playerCount: integer('player_count').notNull().default(0),
    totalStaked: doublePrecision('total_staked').notNull().default(0),
    totalPayout: doublePrecision('total_payout').notNull().default(0),
    startedAt: timestamp('started_at').defaultNow().notNull(),
    crashedAt: timestamp('crashed_at'),
  },
  (table) => [
    index('game_rounds_slug_idx').on(table.gameSlug),
    index('game_rounds_started_idx').on(table.startedAt),
  ],
);

export const gameBets = pgTable(
  'game_bets',
  {
    id: serial('id').primaryKey(),
    roundId: integer('round_id').references(() => gameRounds.id),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    gameSlug: text('game_slug').notNull(),
    accountType: text('account_type').notNull().default('DEMO'), // DEMO | SANDBOX_CASH | PROMO
    stake: doublePrecision('stake').notNull(),
    cashoutMultiplier: doublePrecision('cashout_multiplier'),
    payout: doublePrecision('payout').notNull().default(0),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | CASHED_OUT | LOST | WON
    autoCashoutAt: doublePrecision('auto_cashout_at'),
    meta: jsonb('meta').$type<Record<string, unknown>>().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('game_bets_user_idx').on(table.userId),
    index('game_bets_game_idx').on(table.gameSlug),
  ],
);

export const paymentTransactions = pgTable(
  'payment_transactions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    provider: text('provider').notNull().default('MPESA_DARAJA'),
    environment: text('environment').notNull().default('SANDBOX'), // SANDBOX | PRODUCTION
    phone: text('phone').notNull(),
    amountKes: doublePrecision('amount_kes').notNull(),
    currency: text('currency').notNull().default('KES'),
    checkoutRequestId: text('checkout_request_id').notNull().unique(),
    merchantRequestId: text('merchant_request_id').notNull(),
    mpesaReceipt: text('mpesa_receipt'),
    resultCode: integer('result_code'),
    resultDesc: text('result_desc'),
    status: text('status').notNull().default('PENDING'), // PENDING | COMPLETED | FAILED | REVERSED
    accountCreditType: text('account_credit_type').notNull().default('SANDBOX_CASH'),
    rawCallback: jsonb('raw_callback').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('payment_tx_user_idx').on(table.userId),
    index('payment_tx_status_idx').on(table.status),
  ],
);

export const withdrawalRequests = pgTable(
  'withdrawal_requests',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    referenceCode: text('reference_code').notNull().unique(),
    phone: text('phone').notNull(),
    grossAmountKes: doublePrecision('gross_amount_kes').notNull(),
    taxAmountKes: doublePrecision('tax_amount_kes').notNull(),
    netPayoutKes: doublePrecision('net_payout_kes').notNull(),
    processingWindow: text('processing_window').notNull().default('3-5 hours'),
    status: text('status').notNull().default('PROCESSING'), // PROCESSING | COMPLETED | REJECTED
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('withdrawal_req_user_idx').on(table.userId),
    index('withdrawal_req_status_idx').on(table.status),
  ],
);

export const walletLedger = pgTable(
  'wallet_ledger',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id),
    entryGroupId: text('entry_group_id').notNull(),
    accountType: text('account_type').notNull(), // DEMO | SANDBOX_CASH | PROMO | EXPIRED_PROMO | HOUSE_SETTLEMENT
    direction: text('direction').notNull(), // DEBIT | CREDIT
    amount: doublePrecision('amount').notNull(),
    balanceAfter: doublePrecision('balance_after').notNull().default(0),
    referenceType: text('reference_type').notNull(), // MPESA_DEPOSIT | GAME_STAKE | GAME_PAYOUT | PROMO_CREDIT | DEMO_TOPUP | REVERSAL
    referenceId: text('reference_id').notNull(),
    description: text('description').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('wallet_ledger_user_idx').on(table.userId),
    index('wallet_ledger_group_idx').on(table.entryGroupId),
  ],
);

export const promotionalCampaigns = pgTable('promotional_campaigns', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  campaignType: text('campaign_type').notNull(), // WELCOME | REFERRAL | SEASONAL
  ratePercent: doublePrecision('rate_percent').notNull(),
  minDepositKes: doublePrecision('min_deposit_kes').notNull().default(100),
  maxBonusKes: doublePrecision('max_bonus_kes').notNull().default(5000),
  budgetKes: doublePrecision('budget_kes').notNull().default(500000),
  usedBudgetKes: doublePrecision('used_budget_kes').notNull().default(0),
  expiryDays: integer('expiry_days').notNull().default(14),
  status: text('status').notNull().default('DISABLED_PENDING_APPROVAL'), // DISABLED_PENDING_APPROVAL | SANDBOX_TEST | ACTIVE
  regulatoryApproved: boolean('regulatory_approved').notNull().default(false),
  eligibilityRules: text('eligibility_rules').notNull().default('18+ verified accounts; first qualifying deposit only.'),
  startsAt: timestamp('starts_at'),
  endsAt: timestamp('ends_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const referrals = pgTable(
  'referrals',
  {
    id: serial('id').primaryKey(),
    referrerUserId: integer('referrer_user_id')
      .references(() => users.id)
      .notNull(),
    referredUserId: integer('referred_user_id')
      .references(() => users.id)
      .notNull(),
    referralCode: text('referral_code').notNull(),
    status: text('status').notNull().default('REGISTERED'), // REGISTERED | QUALIFIED | REWARDED | FLAGGED
    fraudRiskScore: integer('fraud_risk_score').notNull().default(0),
    fraudFlags: jsonb('fraud_flags').$type<string[]>().default([]),
    ipAddress: text('ip_address'),
    deviceFingerprint: text('device_fingerprint'),
    qualifyingTxId: integer('qualifying_tx_id').references(() => paymentTransactions.id),
    rewardAmountKes: doublePrecision('reward_amount_kes').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('referrals_referrer_idx').on(table.referrerUserId)],
);

export const aiReports = pgTable(
  'ai_reports',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id),
    title: text('title').notNull(),
    reportType: text('report_type').notNull().default('MULTIPLIER_DISTRIBUTION'),
    summary: text('summary').notNull(),
    metrics: jsonb('metrics').$type<Record<string, unknown>>().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('ai_reports_user_idx').on(table.userId)],
);

export const complianceSettings = pgTable('compliance_settings', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  realMoneyEnabled: boolean('real_money_enabled').notNull().default(false),
  mpesaProductionEnabled: boolean('mpesa_production_enabled').notNull().default(false),
  welcomePromoEnabled: boolean('welcome_promo_enabled').notNull().default(false),
  referralPromoEnabled: boolean('referral_promo_enabled').notNull().default(false),
  aiAssistantEnabled: boolean('ai_assistant_enabled').notNull().default(true),
  hedgingFactor: doublePrecision('hedging_factor').notNull().default(25.0),
  maxPayoutCapKes: doublePrecision('max_payout_cap_kes').notNull().default(500000),
  allowedJurisdictions: jsonb('allowed_jurisdictions').$type<string[]>().default(['KE']),
  minAge: integer('min_age').notNull().default(18),
  regulatoryNotice: text('regulatory_notice')
    .notNull()
    .default(
      'Free-to-play & Daraja Sandbox mode active. Real-money wagering, live M-PESA production settlements, and deposit-linked promotions remain disabled until Kenyan Gambling Regulatory Authority & Safaricom Go-Live approvals are completed.',
    ),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id),
    actorEmail: text('actor_email').notNull(),
    actorRole: text('actor_role').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    details: jsonb('details').$type<Record<string, unknown>>().default({}),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('audit_logs_created_idx').on(table.createdAt)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    category: text('category').notNull().default('SYSTEM'), // SYSTEM | PAYMENT | GAME | PROMO | SECURITY
    read: boolean('read').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('notifications_user_idx').on(table.userId)],
);

export const supportTickets = pgTable(
  'support_tickets',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id),
    email: text('email').notNull(),
    subject: text('subject').notNull(),
    category: text('category').notNull().default('GENERAL'),
    message: text('message').notNull(),
    status: text('status').notNull().default('OPEN'), // OPEN | IN_PROGRESS | RESOLVED
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('support_tickets_status_idx').on(table.status)],
);

export const siteContent = pgTable('site_content', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  title: text('title').notNull(),
  content: jsonb('content').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  bets: many(gameBets),
  payments: many(paymentTransactions),
  ledgerEntries: many(walletLedger),
  notifications: many(notifications),
}));

export const gameBetsRelations = relations(gameBets, ({ one }) => ({
  user: one(users, {
    fields: [gameBets.userId],
    references: [users.id],
  }),
  round: one(gameRounds, {
    fields: [gameBets.roundId],
    references: [gameRounds.id],
  }),
}));
