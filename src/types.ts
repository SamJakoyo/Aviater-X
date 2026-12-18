export type NavView =
  | 'home'
  | 'dashboard'
  | 'aviator'
  | 'ai'
  | 'history'
  | 'promotions'
  | 'referrals'
  | 'profile'
  | 'support'
  | 'admin';

export type AdminRole =
  | 'USER'
  | 'SUPER_ADMIN'
  | 'FINANCE_ADMIN'
  | 'GAME_ADMIN'
  | 'SUPPORT_ADMIN'
  | 'MARKETING_ADMIN'
  | 'ANALYTICS_ADMIN';

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  phone: string | null;
  avatarUrl: string | null;
  role: AdminRole;
  status: 'ACTIVE' | 'SUSPENDED' | 'SELF_EXCLUDED';
  ageVerified: boolean;
  dateOfBirth: string | null;
  kycStatus: 'UNVERIFIED' | 'PENDING' | 'VERIFIED';
  jurisdiction: string;
  referralCode: string;
  referredByCode: string | null;
  demoBalance: number;
  sandboxCashBalance: number;
  promoCreditBalance: number;
  expiredPromoBalance: number;
  preferences: Record<string, unknown>;
  createdAt: string;
}

export interface GameCatalogItem {
  id: number;
  slug: string;
  name: string;
  category: 'FLAGSHIP' | 'CRASH' | 'CASINO';
  tagline: string;
  description: string;
  status: 'ACTIVE' | 'INACTIVE';
  rtpPercent: number;
  minStake: number;
  maxStake: number;
  accentHex: string;
  totalRoundsPlayed: number;
}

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

export interface AviatorSnapshot {
  phase: 'BETTING' | 'FLYING' | 'CRASHED';
  roundNumber: number;
  multiplier: number;
  countdownMs: number;
  serverSeedHash: string;
  connectedClients: number;
  bets: ActiveRoundBet[];
  recentCrashes: RecentCrashItem[];
  chatMessages: ChatMessage[];
}

export interface ComplianceConfig {
  id: number;
  key: string;
  realMoneyEnabled: boolean;
  mpesaProductionEnabled: boolean;
  welcomePromoEnabled: boolean;
  referralPromoEnabled: boolean;
  aiAssistantEnabled: boolean;
  hedgingFactor?: number;
  maxPayoutCapKes?: number;
  allowedJurisdictions: string[];
  minAge: number;
  regulatoryNotice: string;
  updatedBy: string | null;
  updatedAt: string;
}

export interface PaymentTx {
  id: number;
  userId?: number | string;
  userUid?: string;
  userName?: string;
  userEmail?: string;
  idempotencyKey: string;
  provider: string;
  environment: 'SANDBOX' | 'PRODUCTION';
  phone: string;
  amountKes: number;
  currency: string;
  checkoutRequestId: string;
  merchantRequestId: string;
  mpesaReceipt: string | null;
  resultCode: number | null;
  resultDesc: string | null;
  status: 'PENDING' | 'COMPLETED' | 'FAILED' | 'REVERSED';
  accountCreditType: string;
  createdAt: string;
}

export interface WithdrawalRecord {
  id: number;
  userId?: number | string;
  userUid?: string;
  userName?: string;
  userEmail?: string;
  referenceCode: string;
  phone: string;
  grossAmountKes: number;
  taxAmountKes?: number;
  netPayoutKes?: number;
  processingWindow: string;
  status: 'PROCESSING' | 'COMPLETED' | 'REJECTED';
  createdAt: string;
}

export interface LedgerEntry {
  id: number;
  entryGroupId: string;
  accountType: string;
  direction: 'CREDIT' | 'DEBIT';
  amount: number;
  balanceAfter: number;
  referenceType: string;
  referenceId: string;
  description: string;
  createdAt: string;
}

export interface PromoCampaign {
  id: number;
  code: string;
  name: string;
  campaignType: 'WELCOME' | 'REFERRAL' | 'SEASONAL';
  ratePercent: number;
  minDepositKes: number;
  maxBonusKes: number;
  budgetKes: number;
  usedBudgetKes: number;
  expiryDays: number;
  status: 'DISABLED_PENDING_APPROVAL' | 'SANDBOX_TEST' | 'ACTIVE';
  regulatoryApproved: boolean;
  eligibilityRules: string;
  createdAt: string;
}

export interface AnalyticsSummary {
  sampleSize: number;
  mean: number;
  median: number;
  maxMultiplier: number;
  minMultiplier: number;
  stdDev: number;
  under2xPct: number;
  between2xAnd5xPct: number;
  between5xAnd10xPct: number;
  above10xPct: number;
  buckets: { label: string; count: number; pct: number }[];
  trendSeries: { round: number; multiplier: number; rollingAvg: number }[];
  recentRounds: {
    id: number;
    roundNumber: number;
    crashMultiplier: number;
    serverSeedHash: string;
    playerCount: number;
    totalStaked: number;
    totalPayout: number;
    startedAt: string;
  }[];
  popularGames: { name: string; slug: string; category: string; rounds: number; rtp: number }[];
}

export interface AIReportItem {
  id: number;
  title: string;
  reportType: string;
  summary: string;
  metrics: Record<string, unknown>;
  createdAt: string;
}

export interface NotificationItem {
  id: number;
  title: string;
  message: string;
  category: string;
  read: boolean;
  createdAt: string;
}

export interface GameBetRecord {
  id: number;
  gameSlug: string;
  accountType: string;
  stake: number;
  cashoutMultiplier: number | null;
  payout: number;
  status: string;
  createdAt: string;
}

export interface NextOddPrediction {
  roundTarget: number;
  estimatedOdd: number;
  safeCashout: number;
  oddRange: string;
  confidenceScore: number;
  riskLevel: 'LOW' | 'MODERATE' | 'HIGH';
  signalLabel: string;
  reasoning: string;
  probabilities: {
    over1_5x: number;
    over2x: number;
    over3x: number;
    over5x: number;
    over10x: number;
  };
  generatedAt: string;
  source: 'AI' | 'STATISTICAL';
  feedLabel?: string;
}

export interface ReferredClientItem {
  id: number;
  status: string;
  fraudRiskScore: number;
  rewardAmountKes: number;
  createdAt: string;
  referredEmail: string;
  referredName: string;
  hasDeposited: boolean;
  totalDepositedKes: number;
  revenueEarnedKes: number;
}

export interface ReferralSummary {
  totalJoined: number;
  depositedClientsCount: number;
  totalClientDepositsKes: number;
  influencerRevenueKes: number;
}

export interface AdminInfluencerSummary {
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

export interface AdminReferralClientRecord {
  id: number;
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

