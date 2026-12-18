export interface PlatformRule {
  number: string;
  title: string;
  summary: string;
}

export interface TermsSection {
  heading: string;
  body: string;
}

export const PLATFORM_RULES: PlatformRule[] = [
  {
    number: '01',
    title: 'Eligibility & 18+ Age Limit',
    summary:
      'You must be at least 18 years old and legally permitted to participate in online gaming in your jurisdiction. Each player is limited to one personal, verified account.',
  },
  {
    number: '02',
    title: 'Flight Rounds & Cashout Settlement',
    summary:
      'All stakes must be placed before takeoff. Multipliers begin at 1.00x and climb until the aircraft flies away. You must cash out manually or via Auto Cashout before the crash point to win; uncashed stakes are forfeited.',
  },
  {
    number: '03',
    title: 'Provably Fair Verification',
    summary:
      'Every flight round commits a cryptographic SHA-256 server seed hash prior to takeoff so outcomes cannot be modified mid-flight and can be audited after each round.',
  },
  {
    number: '04',
    title: 'M-PESA Deposits & Withdrawals',
    summary:
      'Deposits are completed via Safaricom M-PESA STK Push using a Kenyan mobile number owned by the account holder. Withdrawals are paid to your verified M-PESA number after standard balance and security checks.',
  },
  {
    number: '05',
    title: 'Fair Play & Anti-Abuse Policy',
    summary:
      'Multiple accounts, automated betting scripts, collusion, bonus abuse, or exploiting technical errors is strictly prohibited and will result in account suspension and voided promotional balances.',
  },
  {
    number: '06',
    title: 'Connection & Responsible Gaming',
    summary:
      'Server timestamps govern all accepted bets and cashouts. Use Auto Cashout to protect against unstable internet connections, and never wager more than you can comfortably afford to lose.',
  },
];

export const WEBSITE_TERMS_SECTIONS: TermsSection[] = [
  {
    heading: '1. Acceptance of Terms',
    body: 'By signing in, creating an account, or using AVIATOR X, you confirm that you are at least 18 years old and agree to be bound by these Terms & Conditions and the Platform Rules & Regulations.',
  },
  {
    heading: '2. Account Security & Accuracy',
    body: 'You are responsible for keeping your login credentials and M-PESA PIN confidential. Accurate email and phone details must be maintained to process deposits, withdrawals, and account recovery.',
  },
  {
    heading: '3. Payments, Balances & Bonuses',
    body: 'All KES deposits are credited once confirmed by Safaricom M-PESA. Promotional bonuses are subject to campaign terms and cannot be abused across duplicate accounts.',
  },
  {
    heading: '4. Game Integrity & Disputes',
    body: 'All flight outcomes are determined by our provably fair SHA-256 engine and recorded on our servers. In the event of a display or network interruption, the server-side round record is final.',
  },
  {
    heading: '5. Responsible Gaming & Self-Exclusion',
    body: 'Gaming is intended for entertainment. You may request account limits or temporary self-exclusion at any time through Support. AVIATOR X reserves the right to restrict accounts showing signs of abuse or underage access.',
  },
];
