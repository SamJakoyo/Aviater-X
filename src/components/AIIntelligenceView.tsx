import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import {
  Send,
  FileText,
  Download,
  Loader2,
  RefreshCw,
  Sparkles,
  Target,
  TrendingUp,
  Plane,
  Activity,
  Camera,
  Plus,
  Trash2,
  ExternalLink,
  ClipboardPaste,
  Undo2,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type {
  AIReportItem,
  AnalyticsSummary,
  AviatorSnapshot,
  NextOddPrediction,
} from '../types.ts';

interface AIIntelligenceViewProps {
  aviator: AviatorSnapshot;
  analytics: AnalyticsSummary | null;
  onRefreshAnalytics: () => Promise<void>;
  onNavigateToAviator: () => void;
}

interface QAItem {
  role: 'user' | 'assistant';
  text: string;
}

type FeedMode = 'betika' | 'builtin';

const BETIKA_STORAGE_KEY = 'avx_betika_live_odds_v1';

const STARTER_PROMPTS = [
  'What safe cashout odd fits the last 15 rounds?',
  'Analyze the current streak of low crashes under 2.00x.',
  'How volatile have these Aviator rounds been?',
];

function getTierColor(m: number) {
  if (m >= 10) return 'text-[#C017B4]';
  if (m >= 2) return 'text-[#913EF8]';
  return 'text-[#34B4FF]';
}

function parseOddsText(raw: string): number[] {
  const tokens = raw.match(/\d+(?:\.\d+)?/g) || [];
  return tokens
    .map((t) => Number(Number(t).toFixed(2)))
    .filter((n) => Number.isFinite(n) && n >= 1.0 && n <= 10000);
}

function computeClientBaseline(odds: number[], feedLabel: string): NextOddPrediction | null {
  if (odds.length < 2) return null;
  const n = odds.length;
  const sorted = [...odds].sort((a, b) => a - b);
  const mean = odds.reduce((a, b) => a + b, 0) / n;
  const median =
    n % 2 === 1 ? sorted[Math.floor(n / 2)] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const stdDev = Math.sqrt(odds.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / n);

  const over1_5x = Math.round((odds.filter((v) => v >= 1.5).length / n) * 100);
  const over2x = Math.round((odds.filter((v) => v >= 2).length / n) * 100);
  const over3x = Math.round((odds.filter((v) => v >= 3).length / n) * 100);
  const over5x = Math.round((odds.filter((v) => v >= 5).length / n) * 100);
  const over10x = Math.round((odds.filter((v) => v >= 10).length / n) * 100);

  let lowStreak = 0;
  for (const val of odds) {
    if (val < 1.8) lowStreak++;
    else break;
  }

  const last5 = odds.slice(0, 5);
  const last5Avg = last5.reduce((a, b) => a + b, 0) / (last5.length || 1);
  const baseMedian = Math.max(1.35, Math.min(3.5, median || 1.85));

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

  const volatilityHigh = stdDev > 4.5 || lowStreak >= 4;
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
    roundTarget: n + 1,
    estimatedOdd,
    safeCashout,
    oddRange: `${lowBand.toFixed(2)}x – ${highBand.toFixed(2)}x`,
    confidenceScore,
    riskLevel,
    signalLabel,
    reasoning: `Last ${last5.length} logged Betika rounds averaged ${last5Avg.toFixed(2)}x against a ${median.toFixed(2)}x median (${over2x}% reached 2.00x+). Click "Run AI Next-Odd Prediction" for full Gemini pattern analysis.`,
    probabilities: { over1_5x, over2x, over3x, over5x, over10x },
    generatedAt: new Date().toISOString(),
    source: 'STATISTICAL',
    feedLabel,
  };
}

function buildBetikaAnalyticsSummary(odds: number[]): AnalyticsSummary | null {
  if (odds.length === 0) return null;
  const n = odds.length;
  const sorted = [...odds].sort((a, b) => a - b);
  const mean = odds.reduce((a, b) => a + b, 0) / n;
  const median =
    n % 2 === 1 ? sorted[Math.floor(n / 2)] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const stdDev = Math.sqrt(odds.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / n);

  const cUnder2 = odds.filter((v) => v < 2).length;
  const c2to5 = odds.filter((v) => v >= 2 && v < 5).length;
  const c5to10 = odds.filter((v) => v >= 5 && v < 10).length;
  const c10plus = odds.filter((v) => v >= 10).length;

  const chronological = [...odds].reverse();
  const trendSeries = chronological.slice(-30).map((mult, idx, arr) => {
    const windowSlice = arr.slice(Math.max(0, idx - 4), idx + 1);
    const rollingAvg = windowSlice.reduce((a, b) => a + b, 0) / windowSlice.length;
    return {
      round: idx + 1,
      multiplier: Number(mult.toFixed(2)),
      rollingAvg: Number(rollingAvg.toFixed(2)),
    };
  });

  return {
    sampleSize: n,
    mean: Number(mean.toFixed(2)),
    median: Number(median.toFixed(2)),
    maxMultiplier: Number(Math.max(...odds).toFixed(2)),
    minMultiplier: Number(Math.min(...odds).toFixed(2)),
    stdDev: Number(stdDev.toFixed(2)),
    under2xPct: Number(((cUnder2 / n) * 100).toFixed(1)),
    between2xAnd5xPct: Number(((c2to5 / n) * 100).toFixed(1)),
    between5xAnd10xPct: Number(((c5to10 / n) * 100).toFixed(1)),
    above10xPct: Number(((c10plus / n) * 100).toFixed(1)),
    buckets: [
      { label: '1.00x – 1.99x', count: cUnder2, pct: Number(((cUnder2 / n) * 100).toFixed(1)) },
      { label: '2.00x – 4.99x', count: c2to5, pct: Number(((c2to5 / n) * 100).toFixed(1)) },
      { label: '5.00x – 9.99x', count: c5to10, pct: Number(((c5to10 / n) * 100).toFixed(1)) },
      { label: '10.00x+', count: c10plus, pct: Number(((c10plus / n) * 100).toFixed(1)) },
    ],
    trendSeries,
    recentRounds: [],
    popularGames: [],
  };
}

export default function AIIntelligenceView({
  aviator,
  analytics,
  onRefreshAnalytics,
  onNavigateToAviator,
}: AIIntelligenceViewProps) {
  const [feedMode, setFeedMode] = useState<FeedMode>('betika');
  const [betikaOdds, setBetikaOdds] = useState<number[]>(() => {
    try {
      const saved = localStorage.getItem(BETIKA_STORAGE_KEY);
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        return parsed
          .map((v) => Number(v))
          .filter((n) => Number.isFinite(n) && n >= 1.0 && n <= 10000)
          .slice(0, 60);
      }
    } catch {
      // Ignore storage read errors
    }
    return [];
  });

  const [singleOddInput, setSingleOddInput] = useState('');
  const [bulkPasteOpen, setBulkPasteOpen] = useState(false);
  const [bulkPasteText, setBulkPasteText] = useState('');
  const [scanningScreenshot, setScanningScreenshot] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const [builtinBaseline, setBuiltinBaseline] = useState<NextOddPrediction | null>(null);
  const [aiPrediction, setAiPrediction] = useState<NextOddPrediction | null>(null);
  const [predicting, setPredicting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [predictError, setPredictError] = useState<string | null>(null);

  const [messages, setMessages] = useState<QAItem[]>([
    {
      role: 'assistant',
      text: 'Welcome to the AVIATOR X Odd Analyzer. Sync real rounds from Betika Kenya Aviator (via 1-tap odd entry, paste, or AI screenshot scan) or switch to the AVIATOR X Live Feed, then click "Run AI Next-Odd Prediction".',
    },
  ]);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const [reports, setReports] = useState<AIReportItem[]>([]);
  const [reportType, setReportType] = useState('MULTIPLIER_DISTRIBUTION');
  const [generatingReport, setGeneratingReport] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(BETIKA_STORAGE_KEY, JSON.stringify(betikaOdds));
    } catch {
      // Ignore storage quota errors
    }
  }, [betikaOdds]);

  const activeFeedLabel =
    feedMode === 'betika' ? 'Betika Kenya Aviator' : 'AVIATOR X Live Feed';

  const betikaBaseline = useMemo(
    () => computeClientBaseline(betikaOdds, 'Betika Kenya Aviator'),
    [betikaOdds],
  );

  const activeAnalytics = useMemo(() => {
    if (feedMode === 'betika') {
      return buildBetikaAnalyticsSummary(betikaOdds);
    }
    return analytics;
  }, [feedMode, betikaOdds, analytics]);

  // Keep AI prediction locked in when user runs it; only fall back to baseline when no AI prediction is active
  const displayedPrediction: NextOddPrediction | null =
    aiPrediction ?? (feedMode === 'betika' ? betikaBaseline : builtinBaseline);

  const fetchBuiltinBaseline = useCallback(async () => {
    try {
      const res = await fetch('/api/ai/predict');
      if (res.ok) {
        const data = await res.json();
        if (data.prediction) {
          setBuiltinBaseline(data.prediction);
        }
      }
    } catch {
      // Quiet retry on next round
    }
  }, []);

  // Refresh built-in baseline on round ticks WITHOUT overwriting user's AI prediction
  useEffect(() => {
    void fetchBuiltinBaseline();
  }, [aviator.roundNumber, fetchBuiltinBaseline]);

  const loadReports = useCallback(async () => {
    try {
      const res = await fetch('/api/ai/reports');
      if (res.ok) {
        const data = await res.json();
        setReports(data.reports || []);
      }
    } catch {
      // Quiet
    }
  }, []);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const handleSyncRounds = async () => {
    setSyncing(true);
    setPredictError(null);
    setSyncNotice(null);
    try {
      await Promise.all([onRefreshAnalytics(), fetchBuiltinBaseline(), loadReports()]);
      if (feedMode === 'betika') {
        setSyncNotice(
          betikaOdds.length >= 2
            ? `Synced ${betikaOdds.length} Betika rounds.`
            : 'Enter at least 2 Betika odds or scan a screenshot to sync Betika stats.',
        );
      } else {
        setAiPrediction(null);
        setSyncNotice(`Synced live AVIATOR X round #${aviator.roundNumber}.`);
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleAddSingleOdd = (e: React.FormEvent) => {
    e.preventDefault();
    setPredictError(null);
    setSyncNotice(null);
    const parsed = parseOddsText(singleOddInput);
    if (parsed.length === 0) {
      setPredictError('Enter a valid odd multiplier (for example 1.42 or 3.85).');
      return;
    }
    setBetikaOdds((prev) => [...parsed, ...prev].slice(0, 60));
    setSingleOddInput('');
    setAiPrediction(null);
    setSyncNotice(`Logged ${parsed.map((v) => `${v.toFixed(2)}x`).join(', ')} from Betika.`);
  };

  const handleImportBulkPaste = () => {
    setPredictError(null);
    setSyncNotice(null);
    const parsed = parseOddsText(bulkPasteText);
    if (parsed.length < 2) {
      setPredictError('Paste at least 2 Betika odds separated by spaces or commas (e.g. 1.42, 3.18, 1.05, 8.64).');
      return;
    }
    setBetikaOdds(parsed.slice(0, 60));
    setBulkPasteText('');
    setBulkPasteOpen(false);
    setAiPrediction(null);
    setSyncNotice(`Loaded ${parsed.length} Betika rounds (newest first).`);
  };

  const handleUndoOdd = () => {
    setBetikaOdds((prev) => prev.slice(1));
    setAiPrediction(null);
  };

  const handleClearBetikaOdds = () => {
    setBetikaOdds([]);
    setAiPrediction(null);
    setSyncNotice(null);
    setPredictError(null);
  };

  const processScreenshotFile = useCallback(async (file: File) => {
    const allowed = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowed.includes(file.type)) {
      setPredictError('Please upload a PNG, JPEG, or WebP screenshot of Betika Aviator.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setPredictError('Screenshot must be smaller than 5 MB.');
      return;
    }

    setScanningScreenshot(true);
    setPredictError(null);
    setSyncNotice(null);

    try {
      const base64DataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read screenshot file.'));
        reader.readAsDataURL(file);
      });

      const res = await authFetch('/api/ai/extract-odds', {
        method: 'POST',
        body: JSON.stringify({
          imageBase64: base64DataUrl,
          mimeType: file.type,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPredictError(data.error || 'Could not extract odds from screenshot.');
        return;
      }

      if (Array.isArray(data.odds) && data.odds.length > 0) {
        setFeedMode('betika');
        setBetikaOdds(data.odds);
        if (data.prediction) {
          setAiPrediction(data.prediction);
        }
        setSyncNotice(
          `Scanned ${data.odds.length} live Betika odds from screenshot and generated AI next-odd prediction.`,
        );
      }
    } catch {
      setPredictError('Network error scanning screenshot. Please try again.');
    } finally {
      setScanningScreenshot(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, []);

  // Support Ctrl+V pasting a Betika Aviator screenshot directly onto the Analyzer page
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void processScreenshotFile(file);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [processScreenshotFile]);

  const handleRunAiPredict = async () => {
    setPredictError(null);
    setSyncNotice(null);

    if (feedMode === 'betika' && betikaOdds.length < 2) {
      setPredictError(
        'Log at least 2 recent Betika Aviator odds (or scan a Betika screenshot) first, or switch to the AVIATOR X Live Feed.',
      );
      return;
    }

    setPredicting(true);
    try {
      const body =
        feedMode === 'betika'
          ? { customOdds: betikaOdds, feedLabel: 'Betika Kenya Aviator' }
          : { feedLabel: 'AVIATOR X Live Feed' };

      const res = await authFetch('/api/ai/predict', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setPredictError(data.error || 'Could not run AI odd analysis.');
        return;
      }
      if (data.prediction) {
        setAiPrediction(data.prediction);
        setSyncNotice(
          `AI Next-Odd Prediction ready (${data.prediction.estimatedOdd.toFixed(2)}x · Safe Exit ${data.prediction.safeCashout.toFixed(2)}x).`,
        );
      }
    } catch {
      setPredictError('Network error running AI odd analysis. Please try again.');
    } finally {
      setPredicting(false);
    }
  };

  const handleAsk = async (promptText?: string) => {
    const q = (promptText ?? question).trim();
    if (!q || asking) return;
    setAiError(null);
    setMessages((prev) => [...prev, { role: 'user', text: q }]);
    if (!promptText) setQuestion('');
    setAsking(true);

    try {
      const payload: Record<string, unknown> = {
        question: q,
        feedLabel: activeFeedLabel,
      };
      if (feedMode === 'betika' && betikaOdds.length >= 2) {
        payload.customOdds = betikaOdds;
      }

      const res = await authFetch('/api/ai/ask', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setAiError(data.error || 'Unable to contact AI Analyst.');
        return;
      }
      setMessages((prev) => [...prev, { role: 'assistant', text: data.answer }]);
    } catch {
      setAiError('Network error reaching Aviator Analyzer.');
    } finally {
      setAsking(false);
    }
  };

  const handleGenerateReport = async () => {
    setGeneratingReport(true);
    setAiError(null);
    try {
      const payload: Record<string, unknown> = {
        reportType,
        feedLabel: activeFeedLabel,
      };
      if (feedMode === 'betika' && betikaOdds.length >= 2) {
        payload.customOdds = betikaOdds;
      }

      const res = await authFetch('/api/ai/reports/generate', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setAiError(data.error || 'Report generation failed.');
        return;
      }
      if (data.report) {
        setReports((prev) => [data.report, ...prev]);
      }
    } catch {
      setAiError('Network error generating report.');
    } finally {
      setGeneratingReport(false);
    }
  };

  const downloadReport = (report: AIReportItem) => {
    const content = [
      `AVIATOR X — ROUND ANALYZER REPORT`,
      `Title: ${report.title}`,
      `Type: ${report.reportType}`,
      `Generated: ${new Date(report.createdAt).toLocaleString()}`,
      `------------------------------------------------------------`,
      report.summary,
      `------------------------------------------------------------`,
      `Metrics Snapshot:`,
      JSON.stringify(report.metrics, null, 2),
      ``,
      `NOTE: Statistical estimates are probabilistic guidance based on historical telemetry; each round uses an independent cryptographic seed.`,
    ].join('\n');

    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aviator-x-analyzer-${report.id}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const probRows = displayedPrediction
    ? [
        { label: '1.50x+', value: displayedPrediction.probabilities.over1_5x, color: 'bg-[#34B4FF]' },
        { label: '2.00x+', value: displayedPrediction.probabilities.over2x, color: 'bg-[#28A909]' },
        { label: '3.00x+', value: displayedPrediction.probabilities.over3x, color: 'bg-[#913EF8]' },
        { label: '5.00x+', value: displayedPrediction.probabilities.over5x, color: 'bg-amber-400' },
        { label: '10.00x+', value: displayedPrediction.probabilities.over10x, color: 'bg-[#C017B4]' },
      ]
    : [];

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#080A10] text-white pb-20 md:pb-12">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-8 space-y-7">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <div className="text-xs font-semibold tracking-[0.18em] uppercase text-[#F12E3B]">
              Real-Time Betika Sync &amp; AI Signal Engine
            </div>
            <h1 className="font-display font-bold text-3xl text-white mt-1">
              Aviator Odd Analyzer
            </h1>
            <p className="text-sm text-[#9299A6] mt-1">
              Analyze live Betika Kenya Aviator odds or built-in flights for next-odd estimates, safe cashout targets, and streak volatility.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncRounds()}
              className="px-3.5 py-2 bg-[#141720] hover:bg-[#1A1F2C] disabled:opacity-60 border border-white/10 rounded-lg text-xs font-semibold text-[#C5CAD3] flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin text-[#F12E3B]' : ''}`} />
              <span>{syncing ? 'Syncing...' : 'Sync Rounds'}</span>
            </button>
            <button
              type="button"
              onClick={onNavigateToAviator}
              className="px-4 py-2 bg-[#F12E3B] hover:bg-[#D9202D] rounded-lg text-xs font-bold text-white flex items-center gap-2 cursor-pointer"
            >
              <Plane className="w-3.5 h-3.5" />
              <span>Open Aviator Arena</span>
            </button>
          </div>
        </div>

        {/* FEED SOURCE SWITCHER + BETIKA LIVE ODDS SYNC BAR */}
        <section className="rounded-2xl bg-[#111522] border border-white/10 p-4 sm:p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="inline-flex p-1 rounded-xl bg-[#080A10] border border-white/10 w-fit">
              <button
                type="button"
                onClick={() => {
                  setFeedMode('betika');
                  setAiPrediction(null);
                  setPredictError(null);
                  setSyncNotice(null);
                }}
                className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  feedMode === 'betika'
                    ? 'bg-[#28A909] text-white'
                    : 'text-[#9299A6] hover:text-white'
                }`}
              >
                Betika Kenya Aviator Odds
              </button>
              <button
                type="button"
                onClick={() => {
                  setFeedMode('builtin');
                  setAiPrediction(null);
                  setPredictError(null);
                  setSyncNotice(null);
                }}
                className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  feedMode === 'builtin'
                    ? 'bg-[#F12E3B] text-white'
                    : 'text-[#9299A6] hover:text-white'
                }`}
              >
                AVIATOR X Live Feed
              </button>
            </div>

            {feedMode === 'betika' && (
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href="https://www.betika.com/en-ke/aviator"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-2 rounded-lg bg-[#080A10] hover:bg-white/5 border border-white/15 text-xs font-semibold text-[#C5CAD3] flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-[#28A909]" />
                  <span>Open Betika Aviator</span>
                </a>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void processScreenshotFile(file);
                  }}
                />
                <button
                  type="button"
                  disabled={scanningScreenshot}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3.5 py-2 rounded-lg bg-[#F12E3B]/15 hover:bg-[#F12E3B]/25 border border-[#F12E3B]/40 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {scanningScreenshot ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F12E3B]" />
                      <span>Scanning Betika Odds...</span>
                    </>
                  ) : (
                    <>
                      <Camera className="w-3.5 h-3.5 text-[#F12E3B]" />
                      <span>Scan Betika Screenshot (AI Vision)</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setBulkPasteOpen((prev) => !prev)}
                  className="px-3 py-2 rounded-lg bg-[#080A10] hover:bg-white/5 border border-white/15 text-xs font-semibold text-[#C5CAD3] flex items-center gap-1.5 cursor-pointer"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  <span>Paste Odds</span>
                </button>
              </div>
            )}
          </div>

          {feedMode === 'betika' && (
            <div className="space-y-3 pt-1">
              <p className="text-xs text-[#9299A6] leading-relaxed">
                Betika protects its live Spribe Aviator stream behind an authenticated player session. Keep{' '}
                <span className="text-white font-medium">betika.com/en-ke/aviator</span> open and feed real odds instantly below — type each crash odd as it lands, paste a list, or upload / <span className="text-white font-mono">Ctrl+V</span> a Betika screenshot for automatic AI extraction.
              </p>

              <form onSubmit={handleAddSingleOdd} className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  inputMode="decimal"
                  value={singleOddInput}
                  onChange={(e) => setSingleOddInput(e.target.value)}
                  placeholder="Enter latest Betika odd (e.g. 2.45 or 1.18, 4.30)"
                  className="flex-1 min-w-[220px] px-3.5 py-2.5 bg-[#080A10] border border-white/15 rounded-lg text-sm font-mono text-white focus:outline-none focus:border-[#28A909]"
                />
                <button
                  type="submit"
                  className="px-4 py-2.5 rounded-lg bg-[#28A909] hover:bg-[#2EC20C] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Log Betika Odd</span>
                </button>
                {betikaOdds.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={handleUndoOdd}
                      className="px-3 py-2.5 rounded-lg bg-[#080A10] hover:bg-white/5 border border-white/15 text-xs font-semibold text-[#C5CAD3] flex items-center gap-1 cursor-pointer"
                      title="Remove latest odd"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      <span>Undo</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleClearBetikaOdds}
                      className="px-3 py-2.5 rounded-lg bg-[#080A10] hover:bg-[#F12E3B]/15 border border-white/15 text-xs font-semibold text-[#C5CAD3] hover:text-white flex items-center gap-1 cursor-pointer"
                      title="Clear all Betika odds"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Clear</span>
                    </button>
                  </>
                )}
              </form>

              {bulkPasteOpen && (
                <div className="p-3.5 rounded-xl bg-[#080A10] border border-white/15 space-y-2.5">
                  <label className="block text-xs font-semibold text-[#C5CAD3]">
                    Paste recent Betika crash odds (newest first, separated by commas or spaces)
                  </label>
                  <textarea
                    rows={2}
                    value={bulkPasteText}
                    onChange={(e) => setBulkPasteText(e.target.value)}
                    placeholder="Example: 1.42x, 3.18x, 1.05x, 8.64x, 2.11x, 1.33x"
                    className="w-full px-3 py-2 bg-[#141720] border border-white/10 rounded-lg text-xs font-mono text-white focus:outline-none focus:border-[#28A909]"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setBulkPasteOpen(false)}
                      className="px-3 py-1.5 rounded-lg text-xs text-[#9299A6] hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleImportBulkPaste}
                      className="px-3.5 py-1.5 rounded-lg bg-[#28A909] hover:bg-[#2EC20C] text-white text-xs font-bold cursor-pointer"
                    >
                      Import Betika Sequence
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* LIVE NEXT-ODD PREDICTOR CONSOLE */}
        <section className="rounded-2xl bg-gradient-to-br from-[#141929] via-[#111522] to-[#0B0E17] border border-[#F12E3B]/35 p-5 sm:p-6 space-y-5 shadow-[0_0_40px_rgba(241,46,59,0.12)]">
          {/* Active Odds Sequence Ribbon */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-white/10">
            <div className="flex items-center gap-2.5 text-xs">
              <Activity className="w-4 h-4 text-[#F12E3B]" />
              {feedMode === 'betika' ? (
                <>
                  <span className="font-semibold text-white">Betika Kenya Aviator</span>
                  <span className="text-[#9299A6] font-mono tabular-nums">
                    {betikaOdds.length} logged {betikaOdds.length === 1 ? 'round' : 'rounds'}
                  </span>
                </>
              ) : (
                <>
                  <span className="font-semibold text-white">
                    Live Round #{aviator.roundNumber}
                  </span>
                  <span className="text-[#9299A6] font-mono tabular-nums">
                    {aviator.phase === 'FLYING'
                      ? `Flying ${aviator.multiplier.toFixed(2)}x`
                      : aviator.phase === 'BETTING'
                        ? `Next takeoff in ${(aviator.countdownMs / 1000).toFixed(1)}s`
                        : `Crashed @ ${aviator.multiplier.toFixed(2)}x`}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto">
              {feedMode === 'betika' ? (
                betikaOdds.length === 0 ? (
                  <span className="text-xs text-[#9299A6]">
                    No Betika odds logged yet — add odds above or scan a Betika screenshot.
                  </span>
                ) : (
                  betikaOdds.slice(0, 14).map((mult, idx) => (
                    <span
                      key={`${idx}-${mult}`}
                      className={`px-2 py-0.5 rounded-full bg-[#080A10] border border-white/10 text-[11px] font-mono font-bold tabular-nums whitespace-nowrap shrink-0 ${getTierColor(
                        mult,
                      )}`}
                    >
                      {mult.toFixed(2)}x
                    </span>
                  ))
                )
              ) : (
                aviator.recentCrashes.slice(0, 12).map((item) => (
                  <span
                    key={`${item.roundNumber}-${item.crashedAt}`}
                    className={`px-2 py-0.5 rounded-full bg-[#080A10] border border-white/10 text-[11px] font-mono font-bold tabular-nums whitespace-nowrap shrink-0 ${getTierColor(
                      item.crashMultiplier,
                    )}`}
                  >
                    {item.crashMultiplier.toFixed(2)}x
                  </span>
                ))
              )}
            </div>
          </div>

          {predictError && (
            <div className="p-3 rounded-lg bg-[#F12E3B]/15 border border-[#F12E3B]/40 text-xs text-white flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-[#F12E3B] shrink-0 mt-0.5" />
              <span>{predictError}</span>
            </div>
          )}

          {syncNotice && !predictError && (
            <div className="p-3 rounded-lg bg-[#28A909]/15 border border-[#28A909]/40 text-xs text-white flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#28A909] shrink-0 mt-0.5" />
              <span>{syncNotice}</span>
            </div>
          )}

          {/* Main Prediction Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Left: Big Next Odd Estimate */}
            <div className="lg:col-span-5 rounded-xl bg-[#080A10] border border-white/10 p-5 flex flex-col justify-between gap-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs text-[#9299A6]">
                    {feedMode === 'betika'
                      ? `Betika Next Round (#${betikaOdds.length + 1})`
                      : `Target Round #${displayedPrediction ? displayedPrediction.roundTarget : aviator.roundNumber + 1}`}
                  </div>
                  <div className="font-display font-bold text-base text-white mt-0.5">
                    Estimated Next Odd
                  </div>
                </div>
                <span
                  className={`text-xs font-semibold ${
                    displayedPrediction?.source === 'AI' ? 'text-[#28A909]' : 'text-[#F12E3B]'
                  }`}
                >
                  {displayedPrediction?.source === 'AI'
                    ? `AI · ${displayedPrediction.signalLabel}`
                    : displayedPrediction?.signalLabel || 'Waiting for Odds'}
                </span>
              </div>

              <div className="text-center py-2">
                <div className="font-display font-black italic text-6xl text-white tabular-nums drop-shadow-[0_0_24px_rgba(241,46,59,0.45)]">
                  {displayedPrediction ? `${displayedPrediction.estimatedOdd.toFixed(2)}x` : '—'}
                </div>
                <div className="text-xs text-[#C5CAD3] mt-2 font-mono tabular-nums">
                  Expected Band:{' '}
                  <span className="text-white font-bold">
                    {displayedPrediction?.oddRange || 'Log 2+ odds'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="p-2.5 rounded-lg bg-[#141720] border border-white/10">
                  <div className="text-[11px] text-[#9299A6]">Safe Exit</div>
                  <div className="font-mono font-bold text-base text-[#28A909] tabular-nums mt-0.5">
                    {displayedPrediction ? `${displayedPrediction.safeCashout.toFixed(2)}x` : '—'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#141720] border border-white/10">
                  <div className="text-[11px] text-[#9299A6]">Confidence</div>
                  <div className="font-mono font-bold text-base text-white tabular-nums mt-0.5">
                    {displayedPrediction ? `${displayedPrediction.confidenceScore}%` : '—'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#141720] border border-white/10">
                  <div className="text-[11px] text-[#9299A6]">Risk Level</div>
                  <div
                    className={`font-display font-bold text-sm mt-1 ${
                      displayedPrediction?.riskLevel === 'LOW'
                        ? 'text-[#28A909]'
                        : displayedPrediction?.riskLevel === 'HIGH'
                          ? 'text-[#F12E3B]'
                          : 'text-amber-400'
                    }`}
                  >
                    {displayedPrediction?.riskLevel || '—'}
                  </div>
                </div>
              </div>

              <button
                type="button"
                disabled={predicting || scanningScreenshot}
                onClick={() => void handleRunAiPredict()}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-[#E51E2E] via-[#F12E3B] to-[#C81625] hover:brightness-110 disabled:opacity-60 text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-[0_0_24px_rgba(241,46,59,0.4)] cursor-pointer"
              >
                {predicting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Running AI Odd Prediction...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Run AI Next-Odd Prediction</span>
                  </>
                )}
              </button>
            </div>

            {/* Right: Probability Meters + AI Reasoning */}
            <div className="lg:col-span-7 flex flex-col justify-between gap-4">
              <div className="rounded-xl bg-[#080A10] border border-white/10 p-5 space-y-3.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-display font-bold text-sm text-white">
                    <Target className="w-4 h-4 text-[#F12E3B]" />
                    <span>Odd Threshold Hit-Rate Probabilities</span>
                  </div>
                  <span className="text-[11px] text-[#9299A6]">{activeFeedLabel}</span>
                </div>

                {probRows.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[#9299A6]">
                    Log at least 2 Betika odds above or scan a Betika Aviator screenshot to calculate hit-rate probabilities.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {probRows.map((row) => (
                      <div key={row.label} className="space-y-1">
                        <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                          <span className="text-[#C5CAD3] font-semibold">{row.label}</span>
                          <span className="text-white font-bold">{row.value}%</span>
                        </div>
                        <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${row.color} transition-all duration-500`}
                            style={{ width: `${Math.max(4, Math.min(100, row.value))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl bg-[#080A10] border border-white/10 p-5 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-bold text-white">
                    <TrendingUp className="w-4 h-4 text-[#28A909]" />
                    <span>
                      {displayedPrediction?.source === 'AI'
                        ? 'AI Pattern Breakdown'
                        : 'Live Statistical Breakdown'}
                    </span>
                  </div>
                  {displayedPrediction && (
                    <span className="text-[11px] font-mono text-[#9299A6]">
                      Updated {new Date(displayedPrediction.generatedAt).toLocaleTimeString()}
                    </span>
                  )}
                </div>
                <p className="text-xs sm:text-sm text-[#C5CAD3] leading-relaxed">
                  {displayedPrediction?.reasoning ||
                    'Log your latest Betika Aviator crash multipliers above (or scan a screenshot) to unlock live volatility analysis and AI next-odd estimates.'}
                </p>
                <p className="text-[11px] text-[#9299A6] pt-1">
                  Statistical &amp; AI guidance only — each Aviator round is generated from an independent cryptographic seed, so always play responsibly.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* KPI Metrics Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {[
            { label: 'Analyzed Rounds', value: activeAnalytics ? `${activeAnalytics.sampleSize}` : '0' },
            { label: 'Mean Odd', value: activeAnalytics ? `${activeAnalytics.mean.toFixed(2)}x` : '—' },
            { label: 'Median Odd', value: activeAnalytics ? `${activeAnalytics.median.toFixed(2)}x` : '—' },
            { label: 'Volatility (StdDev)', value: activeAnalytics ? `${activeAnalytics.stdDev.toFixed(2)}x` : '—' },
            {
              label: 'Highest Odd',
              value: activeAnalytics ? `${activeAnalytics.maxMultiplier.toFixed(2)}x` : '—',
              accent: true,
            },
          ].map((kpi) => (
            <div key={kpi.label} className="p-4 rounded-xl bg-[#141720] border border-white/10">
              <div className="text-xs text-[#9299A6]">{kpi.label}</div>
              <div
                className={`font-mono font-bold text-2xl tabular-nums mt-1 ${
                  kpi.accent ? 'text-[#F12E3B]' : 'text-white'
                }`}
              >
                {kpi.value}
              </div>
            </div>
          ))}
        </div>

        {/* Charts Row */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 p-5 rounded-xl bg-[#141720] border border-white/10 space-y-4">
            <div>
              <h2 className="font-display font-bold text-lg text-white">
                Crash Multiplier Trend &amp; Rolling Average
              </h2>
              <p className="text-xs text-[#9299A6]">
                {feedMode === 'betika'
                  ? `Showing ${activeAnalytics?.trendSeries.length ?? 0} logged Betika Aviator rounds`
                  : 'Last 30 completed AVIATOR X flights'}
              </p>
            </div>
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={activeAnalytics?.trendSeries || []}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="round" stroke="#9299A6" fontSize={11} />
                  <YAxis stroke="#9299A6" fontSize={11} unit="x" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#080A10',
                      borderColor: 'rgba(255,255,255,0.12)',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="multiplier"
                    stroke="#F12E3B"
                    fill="#F12E3B"
                    fillOpacity={0.18}
                    name="Crash Odd"
                  />
                  <Area
                    type="monotone"
                    dataKey="rollingAvg"
                    stroke="#C5CAD3"
                    fill="transparent"
                    strokeDasharray="4 4"
                    name="5-Round Rolling Avg"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-5 p-5 rounded-xl bg-[#141720] border border-white/10 space-y-4">
            <div>
              <h2 className="font-display font-bold text-lg text-white">
                Odd Band Frequency
              </h2>
              <p className="text-xs text-[#9299A6]">
                Distribution of rounds per odd range ({activeFeedLabel})
              </p>
            </div>
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={activeAnalytics?.buckets || []}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="label" stroke="#9299A6" fontSize={11} />
                  <YAxis stroke="#9299A6" fontSize={11} unit="%" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#080A10',
                      borderColor: 'rgba(255,255,255,0.12)',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="pct" fill="#F12E3B" radius={[4, 4, 0, 0]} name="Share (%)" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* AI Assistant + Report Generator */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 rounded-xl bg-[#141720] border border-white/10 flex flex-col h-[460px] overflow-hidden">
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display font-bold text-lg text-white">Aviator AI Analyst</h2>
                <p className="text-xs text-[#9299A6]">
                  Ask about live streaks, odd probabilities, or auto-cashout strategy
                </p>
              </div>
              <span className="text-[11px] font-semibold text-[#C5CAD3]">{activeFeedLabel}</span>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {messages.map((m, idx) => (
                <div
                  key={idx}
                  className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] px-4 py-3 rounded-lg text-sm leading-relaxed whitespace-pre-wrap ${
                      m.role === 'user'
                        ? 'bg-[#F12E3B] text-white'
                        : 'bg-[#080A10] border border-white/10 text-[#E2E6EE]'
                    }`}
                  >
                    {m.text}
                  </div>
                </div>
              ))}
              {asking && (
                <div className="flex items-center gap-2 text-xs text-[#9299A6]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#F12E3B]" />
                  <span>Analyzing Aviator round data...</span>
                </div>
              )}
              {aiError && (
                <div className="p-3 rounded-md bg-[#F12E3B]/15 border border-[#F12E3B]/40 text-xs text-white">
                  {aiError}
                </div>
              )}
            </div>

            <div className="px-5 py-2 border-t border-white/5 flex flex-wrap gap-2">
              {STARTER_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={asking}
                  onClick={() => void handleAsk(p)}
                  className="text-[11px] px-2.5 py-1 rounded bg-[#080A10] hover:bg-white/10 border border-white/10 text-[#C5CAD3] cursor-pointer"
                >
                  {p}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAsk();
              }}
              className="p-4 border-t border-white/10 bg-[#080A10] flex gap-2.5"
            >
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask about next odd range or streaks..."
                className="flex-1 px-3.5 py-2.5 text-sm bg-[#141720] border border-white/15 rounded-md text-white focus:outline-none focus:border-[#F12E3B]"
              />
              <button
                type="submit"
                disabled={asking}
                className="px-4 py-2.5 bg-[#F12E3B] hover:bg-[#D9202D] disabled:opacity-50 text-white text-sm font-semibold rounded-md flex items-center gap-1.5 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                <span>Ask</span>
              </button>
            </form>
          </div>

          <div className="lg:col-span-5 rounded-xl bg-[#141720] border border-white/10 p-5 flex flex-col justify-between space-y-5">
            <div className="space-y-4">
              <div>
                <h2 className="font-display font-bold text-lg text-white">
                  Odd Analysis Reports
                </h2>
                <p className="text-xs text-[#9299A6] mt-0.5">
                  Generate and download structured Aviator statistical briefings
                </p>
              </div>

              <div className="flex gap-2">
                <select
                  value={reportType}
                  onChange={(e) => setReportType(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs bg-[#080A10] border border-white/15 rounded-md text-white focus:outline-none focus:border-[#F12E3B]"
                >
                  <option value="MULTIPLIER_DISTRIBUTION">Odd Distribution Report</option>
                  <option value="VOLATILITY_AUDIT">Streak &amp; Volatility Audit</option>
                  <option value="CASHOUT_STRATEGY">Safe Cashout Analysis</option>
                </select>
                <button
                  type="button"
                  disabled={generatingReport}
                  onClick={() => void handleGenerateReport()}
                  className="px-4 py-2 bg-[#F12E3B] hover:bg-[#D9202D] disabled:opacity-50 text-white text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer flex items-center gap-1.5"
                >
                  {generatingReport ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FileText className="w-3.5 h-3.5" />
                  )}
                  <span>Generate</span>
                </button>
              </div>

              <div className="space-y-3 max-h-[300px] overflow-y-auto pr-1">
                {reports.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[#9299A6] bg-[#080A10] rounded-lg border border-white/5">
                    No reports yet. Click Generate to build an Aviator odd briefing.
                  </div>
                ) : (
                  reports.map((rep) => (
                    <div
                      key={rep.id}
                      className="p-4 rounded-lg bg-[#080A10] border border-white/10 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-semibold text-sm text-white">{rep.title}</div>
                          <div className="text-[11px] text-[#9299A6]">
                            {rep.reportType} · {new Date(rep.createdAt).toLocaleString()}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => downloadReport(rep)}
                          className="p-1.5 text-[#C5CAD3] hover:text-white bg-white/5 rounded cursor-pointer"
                          title="Download Report"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <p className="text-xs text-[#C5CAD3] leading-relaxed line-clamp-4">
                        {rep.summary}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
