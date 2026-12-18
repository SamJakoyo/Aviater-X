import crypto from 'crypto';
import { count, eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  complianceSettings,
  gameRounds,
  games,
  promotionalCampaigns,
  siteContent,
} from './schema.ts';

let seedPromise: Promise<void> | null = null;

function generateFairCrashPoint(seed: string): number {
  const hash = crypto.createHash('sha256').update(seed).digest('hex');
  const h = parseInt(hash.slice(0, 13), 16);
  const e = Math.pow(2, 52);
  if (h % 33 === 0) return 1.0;
  const raw = Math.floor((100 * e - h) / (e - h)) / 100;
  return Math.max(1.01, Math.min(120, Number(raw.toFixed(2))));
}

export async function ensureDatabaseSeeded(): Promise<void> {
  if (!seedPromise) {
    seedPromise = runSeed().catch((err) => {
      seedPromise = null;
      console.error('Database seed failed:', err);
      throw new Error('Failed to initialize platform catalog.', { cause: err });
    });
  }
  return seedPromise;
}

async function runSeed(): Promise<void> {
  // 1. Seed Games Catalog
  const existingGames = await db.select({ total: count() }).from(games);
  if ((existingGames[0]?.total ?? 0) === 0) {
    await db
      .insert(games)
      .values([
        {
          slug: 'aviator-x',
          name: 'AVIATOR X',
          category: 'FLAGSHIP',
          tagline: 'Flagship 3D Flight Crash Engine',
          description:
            'Server-authoritative 3D aviation multiplier flight with dual bet panels, live multiplayer board, provably fair hashes, and auto-cashout.',
          status: 'ACTIVE',
          rtpPercent: 75.0,
          minStake: 10,
          maxStake: 50000,
          accentHex: '#F12E3B',
          totalRoundsPlayed: 14820,
        },
        {
          slug: 'rocket-rush',
          name: 'Rocket Rush',
          category: 'CRASH',
          tagline: 'Orbital Booster Telemetry Crash',
          description:
            'High-thrust multi-stage orbital rocket ascent with stage-separation multiplier boosts and dynamic telemetry telemetry curves.',
          status: 'ACTIVE',
          rtpPercent: 96.8,
          minStake: 10,
          maxStake: 25000,
          accentHex: '#F97316',
          totalRoundsPlayed: 6420,
        },
        {
          slug: 'spacex-crash',
          name: 'SpaceX Crash',
          category: 'CRASH',
          tagline: 'Heavy-Lift Stratosphere Launch',
          description:
            'Precision vertical ascent toward low-Earth orbit with telemetry altitude readouts and instant ejection controls.',
          status: 'ACTIVE',
          rtpPercent: 97.0,
          minStake: 10,
          maxStake: 25000,
          accentHex: '#38BDF8',
          totalRoundsPlayed: 5190,
        },
        {
          slug: 'skyrocket',
          name: 'SkyRocket',
          category: 'CRASH',
          tagline: 'Supersonic Interceptor Climb',
          description:
            'Mach-speed interceptor jet cutting through high-altitude wind shear with steep late-stage acceleration.',
          status: 'ACTIVE',
          rtpPercent: 96.5,
          minStake: 10,
          maxStake: 20000,
          accentHex: '#EF4444',
          totalRoundsPlayed: 4830,
        },
        {
          slug: 'turbo-flight',
          name: 'Turbo Flight',
          category: 'CRASH',
          tagline: 'Rapid-Cycle Afterburner Rounds',
          description:
            'Fast 3-second countdowns engineered for high-tempo multiplier runs with crisp tactical flight HUD.',
          status: 'ACTIVE',
          rtpPercent: 96.9,
          minStake: 10,
          maxStake: 20000,
          accentHex: '#F59E0B',
          totalRoundsPlayed: 3910,
        },
        {
          slug: 'neon-crash',
          name: 'Neon Crash',
          category: 'CRASH',
          tagline: 'Vector Grid Hyper-Glide',
          description:
            'High-contrast vector synthwave horizon flight with clean geometric curve scaling and rhythmic audio feedback.',
          status: 'ACTIVE',
          rtpPercent: 97.1,
          minStake: 10,
          maxStake: 20000,
          accentHex: '#EC4899',
          totalRoundsPlayed: 4120,
        },
        {
          slug: 'galaxy-flight',
          name: 'Galaxy Flight',
          category: 'CRASH',
          tagline: 'Deep-Space Warp Multiplier',
          description:
            'Interstellar cruiser accelerating across starfields toward rare high-multiplier warp anomalies.',
          status: 'ACTIVE',
          rtpPercent: 97.0,
          minStake: 10,
          maxStake: 30000,
          accentHex: '#A855F7',
          totalRoundsPlayed: 4580,
        },
        {
          slug: 'aviator-slots',
          name: 'Jetline 5-Reel Slots',
          category: 'CASINO',
          tagline: 'Aviation Turbine Video Slots',
          description:
            '5-reel aviation symbol slot machine with wild turbines, cockpit scatters, and free-to-play spin multipliers.',
          status: 'ACTIVE',
          rtpPercent: 96.4,
          minStake: 10,
          maxStake: 10000,
          accentHex: '#F12E3B',
          totalRoundsPlayed: 8940,
        },
        {
          slug: 'obsidian-roulette',
          name: 'Obsidian Roulette',
          category: 'CASINO',
          tagline: 'Single-Zero European Wheel',
          description:
            'Precision-machined single-zero European roulette table with Red/Black, Even/Odd, Dozens, and Straight-Up bets.',
          status: 'ACTIVE',
          rtpPercent: 97.3,
          minStake: 20,
          maxStake: 25000,
          accentHex: '#10B981',
          totalRoundsPlayed: 7120,
        },
        {
          slug: 'flight-blackjack',
          name: 'Flight Deck Blackjack',
          category: 'CASINO',
          tagline: 'Classic 21 Dealer Stand-on-17',
          description:
            'Clean architectural blackjack table with Hit, Stand, and Double Down actions settled server-side.',
          status: 'ACTIVE',
          rtpPercent: 99.1,
          minStake: 50,
          maxStake: 25000,
          accentHex: '#EAB308',
          totalRoundsPlayed: 5640,
        },
        {
          slug: 'cyber-poker',
          name: 'Aviation Video Poker',
          category: 'CASINO',
          tagline: 'Jacks or Better 5-Card Draw',
          description:
            'Classic 5-card draw poker with card hold toggles, authentic hand evaluator, and instant paytable payouts.',
          status: 'ACTIVE',
          rtpPercent: 98.4,
          minStake: 20,
          maxStake: 15000,
          accentHex: '#3B82F6',
          totalRoundsPlayed: 3890,
        },
        {
          slug: 'sky-wheel',
          name: 'Wheel of Fortune',
          category: 'CASINO',
          tagline: '12-Sector Prize Multiplier Wheel',
          description:
            'Weighted physics prize wheel offering up to 25x single-spin multipliers with crisp mechanical click acoustics.',
          status: 'ACTIVE',
          rtpPercent: 96.2,
          minStake: 10,
          maxStake: 10000,
          accentHex: '#F12E3B',
          totalRoundsPlayed: 6210,
        },
        {
          slug: 'radar-mines',
          name: 'Radar Mines Arcade',
          category: 'CASINO',
          tagline: '5x5 Tactical Airspace Grid',
          description:
            'Clear safe airspace tiles to climb the payout ladder while avoiding hidden storm radar cells.',
          status: 'ACTIVE',
          rtpPercent: 97.0,
          minStake: 10,
          maxStake: 15000,
          accentHex: '#14B8A6',
          totalRoundsPlayed: 5340,
        },
      ])
      .onConflictDoNothing();
  }

  // 2. Seed Compliance Settings
  const existingCompliance = await db
    .select()
    .from(complianceSettings)
    .where(eq(complianceSettings.key, 'global'));
  if (existingCompliance.length === 0) {
    await db
      .insert(complianceSettings)
      .values({
        key: 'global',
        realMoneyEnabled: false,
        mpesaProductionEnabled: false,
        welcomePromoEnabled: false,
        referralPromoEnabled: false,
        aiAssistantEnabled: true,
        hedgingFactor: 25.0,
        maxPayoutCapKes: 500000,
        allowedJurisdictions: ['KE'],
        minAge: 18,
        updatedBy: 'system',
      })
      .onConflictDoNothing();
  }

  // 3. Seed Promotional Campaigns (strictly DISABLED_PENDING_APPROVAL by default)
  const existingPromos = await db.select({ total: count() }).from(promotionalCampaigns);
  if ((existingPromos[0]?.total ?? 0) === 0) {
    await db
      .insert(promotionalCampaigns)
      .values([
        {
          code: 'WELCOME50',
          name: 'Proposed 50% Welcome Promotional Credit',
          campaignType: 'WELCOME',
          ratePercent: 50,
          minDepositKes: 100,
          maxBonusKes: 5000,
          budgetKes: 1000000,
          usedBudgetKes: 0,
          expiryDays: 14,
          status: 'DISABLED_PENDING_APPROVAL',
          regulatoryApproved: false,
          eligibilityRules:
            'First qualifying deposit of KSh 100+. Non-withdrawable promotional credit. Disabled pending Kenyan Gambling Regulatory Authority & legal counsel approval.',
        },
        {
          code: 'REFERRAL100',
          name: 'Proposed 100% Mutual Referral Credit',
          campaignType: 'REFERRAL',
          ratePercent: 100,
          minDepositKes: 100,
          maxBonusKes: 2500,
          budgetKes: 750000,
          usedBudgetKes: 0,
          expiryDays: 14,
          status: 'DISABLED_PENDING_APPROVAL',
          regulatoryApproved: false,
          eligibilityRules:
            '100% credit for both verified referrer and invited user after qualifying first transaction. Disabled pending regulatory approval.',
        },
      ])
      .onConflictDoNothing();
  }

  // 4. Seed Site Content & Mobile App Config
  const existingContent = await db.select({ total: count() }).from(siteContent);
  if ((existingContent[0]?.total ?? 0) === 0) {
    await db
      .insert(siteContent)
      .values([
        {
          key: 'homepage_banner',
          title: 'Hero Announcement',
          content: {
            headline: 'AVIATOR X',
            tagline: 'BEYOND THE LIMITS.',
            subtitle:
              'Experience next-generation aviation gaming entertainment powered by intelligent analytics and immersive technology.',
            announcement:
              'Free-to-Play Demonstration & Safaricom Daraja Sandbox Active — Live production gaming awaits full regulatory authorization.',
          },
        },
        {
          key: 'mobile_app_config',
          title: 'Mobile Application Configuration',
          content: {
            iosVersion: '1.4.0-demo',
            androidVersion: '1.4.0-demo',
            minSupportedVersion: '1.2.0',
            pushNotificationsEnabled: true,
            demoModeOnly: true,
            appAnnouncement: 'AVIATOR X Mobile Demo builds (iOS & Android) sync seamlessly via your account.',
          },
        },
        {
          key: 'faqs',
          title: 'Frequently Asked Questions',
          content: {
            items: [
              {
                q: 'Is AVIATOR X currently operating in real-money mode?',
                a: 'No. AVIATOR X operates under a compliance-controlled architecture. Real-money wagering, live M-PESA production payouts, and deposit-linked promotions remain disabled until all Kenyan regulatory, legal, and Safaricom Go-Live approvals are secured. You can freely play with Demo Credits and test deposits in Safaricom Daraja Sandbox mode.',
              },
              {
                q: 'How does the M-PESA STK Push deposit work right now?',
                a: 'The deposit flow runs against our Safaricom Daraja Sandbox architecture: submitting your phone number and amount (KSh 100 minimum) creates a server-side pending transaction, sends a sandbox STK prompt, verifies the callback server-side with idempotency checks, and records a double-entry ledger credit to your segregated Sandbox KES balance.',
              },
              {
                q: 'Can the AI Intelligence Centre predict future Aviator crash points?',
                a: 'No. Every round uses an independent cryptographic server seed. The AI Intelligence Centre strictly analyzes historical round multipliers, volatility, and frequency distributions and never provides guaranteed future predictions.',
              },
              {
                q: 'Are Demo Credits, Sandbox Balances, and Promotional Credits kept separate?',
                a: 'Yes. Our double-entry accounting ledger strictly segregates Free Demo Credits, Sandbox KES balances, Promotional Credits, and Expired Promotional Credits so accounts are never mixed.',
              },
            ],
          },
        },
      ])
      .onConflictDoNothing();
  }

  // 5. Seed Historical Aviator Rounds for real statistical charts
  const existingRounds = await db.select({ total: count() }).from(gameRounds);
  if ((existingRounds[0]?.total ?? 0) === 0) {
    const now = Date.now();
    const batch = [];
    for (let i = 1; i <= 40; i++) {
      const serverSeed = crypto.randomBytes(24).toString('hex');
      const serverSeedHash = crypto.createHash('sha256').update(serverSeed).digest('hex');
      const crashMultiplier = generateFairCrashPoint(serverSeed);
      const startedAt = new Date(now - (41 - i) * 35000);
      const crashedAt = new Date(startedAt.getTime() + Math.min(25000, crashMultiplier * 2100));
      batch.push({
        roundNumber: 10000 + i,
        gameSlug: 'aviator-x',
        crashMultiplier,
        serverSeedHash,
        serverSeed,
        status: 'CRASHED',
        playerCount: 12 + (i % 19),
        totalStaked: Number((1800 + (i % 9) * 650).toFixed(2)),
        totalPayout: Number((1500 + (i % 7) * 580).toFixed(2)),
        startedAt,
        crashedAt,
      });
    }
    await db.insert(gameRounds).values(batch);
  }
}
