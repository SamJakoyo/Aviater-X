import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({
  apiKey: process.env['GEMINI_API_KEY'],
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

export interface HistoricalStatsSnapshot {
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
  recentMultipliers: number[];
}

export interface NextOddAnalysisResult {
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
}

const AI_SYSTEM_INSTRUCTION = `You are the AVIATOR X Round Analyzer & Odd Intelligence Assistant.
Your role is to analyze recent and historical Aviator crash multipliers, compute empirical probability bands, volatility streaks, and provide data-backed next-odd range estimates and safe cashout strategies.

IMPORTANT INTEGRITY RULES:
1. Ground every estimate in the actual recent crash sequence and historical distribution provided.
2. Always include a brief, clear note that each Aviator round is cryptographically independent so estimates are probabilistic guidance rather than guaranteed outcomes.
3. Keep answers clear, quantitative, objective, and concise (under 200 words).`;

export function computeStatisticalOddSignal(
  stats: HistoricalStatsSnapshot,
  nextRoundNumber: number,
): NextOddAnalysisResult {
  const recent = stats.recentMultipliers.length > 0 ? stats.recentMultipliers : [1.45, 2.1, 1.32, 3.8, 1.18];
  const n = recent.length;

  const over1_5x = Math.round((recent.filter((v) => v >= 1.5).length / n) * 100);
  const over2x = Math.round((recent.filter((v) => v >= 2).length / n) * 100);
  const over3x = Math.round((recent.filter((v) => v >= 3).length / n) * 100);
  const over5x = Math.round((recent.filter((v) => v >= 5).length / n) * 100);
  const over10x = Math.round((recent.filter((v) => v >= 10).length / n) * 100);

  // Measure immediate short-term cold streak (< 1.8x) vs hot streak (>= 3x)
  let lowStreak = 0;
  for (const val of recent) {
    if (val < 1.8) lowStreak++;
    else break;
  }

  const last5 = recent.slice(0, 5);
  const last5Avg = last5.reduce((a, b) => a + b, 0) / (last5.length || 1);
  const baseMedian = Math.max(1.35, Math.min(3.5, stats.median || 1.85));

  // Statistical target blends empirical median with recent volatility regime
  let estimatedOdd = Number((baseMedian * 0.65 + Math.min(last5Avg, 5) * 0.35).toFixed(2));
  if (lowStreak >= 3) {
    estimatedOdd = Number(Math.min(4.2, estimatedOdd + 0.45).toFixed(2));
  } else if (last5[0] >= 8) {
    estimatedOdd = Number(Math.max(1.45, estimatedOdd - 0.35).toFixed(2));
  }
  estimatedOdd = Math.max(1.35, Math.min(6.5, estimatedOdd));

  const safeCashout = Number(Math.max(1.25, Math.min(2.2, estimatedOdd * 0.72)).toFixed(2));
  const lowBand = Number(Math.max(1.15, safeCashout * 0.92).toFixed(2));
  const highBand = Number((estimatedOdd * 1.35).toFixed(2));

  const volatilityHigh = stats.stdDev > 4.5 || lowStreak >= 4;
  const riskLevel: 'LOW' | 'MODERATE' | 'HIGH' =
    over2x >= 55 && !volatilityHigh ? 'LOW' : volatilityHigh ? 'HIGH' : 'MODERATE';

  const confidenceScore = Math.max(52, Math.min(78, Math.round(54 + over1_5x * 0.24)));
  const signalLabel =
    lowStreak >= 3
      ? 'Rebound Window'
      : last5Avg >= 3.5
        ? 'High Momentum'
        : 'Steady Mid-Range';

  return {
    roundTarget: nextRoundNumber,
    estimatedOdd,
    safeCashout,
    oddRange: `${lowBand.toFixed(2)}x – ${highBand.toFixed(2)}x`,
    confidenceScore,
    riskLevel,
    signalLabel,
    reasoning: `Last 5 rounds averaged ${last5Avg.toFixed(2)}x against a ${stats.median.toFixed(2)}x historical median (${over2x}% reached 2.00x+). Conservative auto-cashout sits near ${safeCashout.toFixed(2)}x; remember each round uses an independent SHA-256 seed.`,
    probabilities: { over1_5x, over2x, over3x, over5x, over10x },
    generatedAt: new Date().toISOString(),
    source: 'STATISTICAL',
  };
}

export async function predictNextAviatorOdd(
  stats: HistoricalStatsSnapshot,
  nextRoundNumber: number,
): Promise<NextOddAnalysisResult> {
  const baseline = computeStatisticalOddSignal(stats, nextRoundNumber);
  if (!process.env['GEMINI_API_KEY']) {
    return baseline;
  }

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input: `Analyze the latest Aviator crash history to estimate the next odd profile for Round #${nextRoundNumber}:
Most recent 15 crashes (newest first): ${stats.recentMultipliers.slice(0, 15).map((m) => `${m.toFixed(2)}x`).join(', ')}
Historical Sample (${stats.sampleSize} rounds): Mean=${stats.mean.toFixed(2)}x, Median=${stats.median.toFixed(2)}x, StdDev=${stats.stdDev.toFixed(2)}x, <2x=${stats.under2xPct}%, 2x-5x=${stats.between2xAnd5xPct}%, 5x-10x=${stats.between5xAnd10xPct}%, 10x+=${stats.above10xPct}%.
Empirical baseline estimate: ${baseline.estimatedOdd.toFixed(2)}x (safe exit ${baseline.safeCashout.toFixed(2)}x).

Return a realistic, statistically grounded next-odd estimate, safe cashout target, odd range, risk level, signal label, and concise 2-sentence reasoning (mentioning that each round is independent).`,
      system_instruction: AI_SYSTEM_INSTRUCTION,
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            estimatedOdd: { type: 'number', description: 'Realistic estimated next odd between 1.30 and 8.00.' },
            safeCashout: { type: 'number', description: 'Conservative auto-cashout target between 1.20 and 2.50.' },
            oddRange: { type: 'string', description: 'Expected multiplier band e.g. "1.45x – 2.95x".' },
            confidenceScore: { type: 'number', description: 'Honest statistical confidence between 50 and 79.' },
            riskLevel: { type: 'string', enum: ['LOW', 'MODERATE', 'HIGH'] },
            signalLabel: { type: 'string', description: 'Short 2-3 word regime label e.g. "Rebound Window" or "Steady Climb".' },
            reasoning: { type: 'string', description: 'Concise 2-sentence analytical explanation grounded in the recent sequence.' },
          },
          required: [
            'estimatedOdd',
            'safeCashout',
            'oddRange',
            'confidenceScore',
            'riskLevel',
            'signalLabel',
            'reasoning',
          ],
        },
      },
      store: false,
    });

    const raw = interaction.output_text?.trim() || '{}';
    const parsed = JSON.parse(raw) as Partial<NextOddAnalysisResult>;

    const estimatedOdd = Math.max(
      1.25,
      Math.min(8.0, Number(parsed.estimatedOdd || baseline.estimatedOdd)),
    );
    const safeCashout = Math.max(
      1.15,
      Math.min(estimatedOdd, Number(parsed.safeCashout || baseline.safeCashout)),
    );

    return {
      roundTarget: nextRoundNumber,
      estimatedOdd: Number(estimatedOdd.toFixed(2)),
      safeCashout: Number(safeCashout.toFixed(2)),
      oddRange: parsed.oddRange || baseline.oddRange,
      confidenceScore: Math.max(50, Math.min(79, Math.round(Number(parsed.confidenceScore || baseline.confidenceScore)))),
      riskLevel:
        parsed.riskLevel === 'LOW' || parsed.riskLevel === 'HIGH' ? parsed.riskLevel : 'MODERATE',
      signalLabel: parsed.signalLabel || baseline.signalLabel,
      reasoning: parsed.reasoning || baseline.reasoning,
      probabilities: baseline.probabilities,
      generatedAt: new Date().toISOString(),
      source: 'AI',
    };
  } catch (err) {
    console.error('Gemini next-odd analysis fallback to statistical engine:', err);
    return baseline;
  }
}

export async function askAviatorAssistant(
  question: string,
  stats: HistoricalStatsSnapshot,
): Promise<string> {
  if (!process.env['GEMINI_API_KEY']) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const contextPrompt = `Historical AVIATOR X Telemetry (last ${stats.sampleSize} completed rounds):
- Mean multiplier: ${stats.mean.toFixed(2)}x
- Median multiplier: ${stats.median.toFixed(2)}x
- Standard deviation: ${stats.stdDev.toFixed(2)}x
- Range: ${stats.minMultiplier.toFixed(2)}x to ${stats.maxMultiplier.toFixed(2)}x
- Distribution: <2x (${stats.under2xPct.toFixed(1)}%), 2x–5x (${stats.between2xAnd5xPct.toFixed(1)}%), 5x–10x (${stats.between5xAnd10xPct.toFixed(1)}%), 10x+ (${stats.above10xPct.toFixed(1)}%)
- Most recent 12 multipliers: ${stats.recentMultipliers.slice(0, 12).map((m) => `${m.toFixed(2)}x`).join(', ')}

User question: ${question}`;

  const interaction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    input: contextPrompt,
    system_instruction: AI_SYSTEM_INSTRUCTION,
    generation_config: { thinking_level: 'low' },
    store: false,
  });

  return (
    interaction.output_text?.trim() ||
    'Unable to generate an analytical summary at this moment.'
  );
}

export async function generateStatisticalReport(
  reportType: string,
  stats: HistoricalStatsSnapshot,
): Promise<{ title: string; summary: string }> {
  if (!process.env['GEMINI_API_KEY']) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const interaction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    input: `Generate an executive statistical telemetry report of type "${reportType}" based strictly on the last ${stats.sampleSize} historical AVIATOR X rounds:
Mean: ${stats.mean.toFixed(2)}x | Median: ${stats.median.toFixed(2)}x | StdDev: ${stats.stdDev.toFixed(2)}x | Max: ${stats.maxMultiplier.toFixed(2)}x
Buckets: <2x=${stats.under2xPct.toFixed(1)}%, 2x-5x=${stats.between2xAnd5xPct.toFixed(1)}%, 5x-10x=${stats.between5xAnd10xPct.toFixed(1)}%, 10x+=${stats.above10xPct.toFixed(1)}%.
Include a clear note that each round is cryptographically independent.`,
    system_instruction: AI_SYSTEM_INSTRUCTION,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Concise professional report title.' },
          summary: {
            type: 'string',
            description: 'Well-structured plain text statistical report with key takeaways and independence note.',
          },
        },
        required: ['title', 'summary'],
      },
    },
    store: false,
  });

  const raw = interaction.output_text?.trim() || '{}';
  const parsed = JSON.parse(raw) as { title?: string; summary?: string };
  return {
    title: parsed.title || `AVIATOR X ${reportType} Report`,
    summary:
      parsed.summary ||
      'Historical telemetry report generated. Note: past rounds do not influence future independent outcomes.',
  };
}
