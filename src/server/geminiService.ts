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

const AI_SYSTEM_INSTRUCTION = `You are the AVIATOR X AI Intelligence Analyst.
Your role is to explain crash game mechanics, summarize historical round statistics, answer probability and volatility questions, and assist users with platform features (including demo mode, compliance controls, and Safaricom M-PESA sandbox flow).

CRITICAL COMPLIANCE RULES:
1. Always clearly distinguish historical statistical analysis from future outcomes.
2. NEVER claim to predict future crash points or guarantee winnings. Every round is generated from an independent cryptographic server seed.
3. Keep answers clear, quantitative, objective, and concise (under 220 words unless generating a structured report).`;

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
Include a clear disclaimer that historical variance does not predict future independent rounds.`,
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
            description: 'Well-structured plain text statistical report with key takeaways and independence disclaimer.',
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
