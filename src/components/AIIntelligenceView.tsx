import { useState, useEffect, useCallback } from 'react';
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
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { authFetch, extractErrorMessage, isStaticHost404, parseJsonSafe } from '../lib/firebase.ts';
import { computeLocalNextOddPrediction, localAviatorEngine } from '../lib/localAviatorEngine.ts';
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

const STARTER_PROMPTS = [
  'What safe cashout odd fits the last 15 Aviator rounds?',
  'Analyze the current streak of low crashes under 2.00x.',
  'How volatile have recent Aviator flights been?',
];

function getTierColor(m: number) {
  if (m >= 10) return 'text-[#C017B4]';
  if (m >= 2) return 'text-[#913EF8]';
  return 'text-[#34B4FF]';
}

export default function AIIntelligenceView({
  aviator,
  analytics,
  onRefreshAnalytics,
  onNavigateToAviator,
}: AIIntelligenceViewProps) {
  const [liveBaseline, setLiveBaseline] = useState<NextOddPrediction | null>(null);
  const [aiPrediction, setAiPrediction] = useState<NextOddPrediction | null>(null);
  const [predicting, setPredicting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [predictError, setPredictError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [messages, setMessages] = useState<QAItem[]>([
    {
      role: 'assistant',
      text: 'Welcome to the AVIATOR X Odd Analyzer. Click "Run AI Next-Odd Prediction" above for a live next-round odd estimate, or ask me about current streaks, volatility, and cashout strategies.',
    },
  ]);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const [reports, setReports] = useState<AIReportItem[]>([]);
  const [reportType, setReportType] = useState('MULTIPLIER_DISTRIBUTION');
  const [generatingReport, setGeneratingReport] = useState(false);

  const displayedPrediction = aiPrediction ?? liveBaseline;

  const fetchLiveSignal = useCallback(async () => {
    if (localAviatorEngine.isRunning()) {
      setLiveBaseline(computeLocalNextOddPrediction(aviator.recentCrashes));
      return;
    }
    try {
      const res = await fetch('/api/ai/predict');
      const { parsed: data, rawText } = await parseJsonSafe<{ prediction?: NextOddPrediction }>(res);
      if (isStaticHost404(res, rawText, data as Record<string, unknown> | null)) {
        setLiveBaseline(computeLocalNextOddPrediction(aviator.recentCrashes));
        return;
      }
      if (res.ok && data?.prediction) {
        setLiveBaseline(data.prediction);
      }
    } catch {
      if (aviator.recentCrashes.length > 0) {
        setLiveBaseline(computeLocalNextOddPrediction(aviator.recentCrashes));
      }
    }
  }, [aviator.recentCrashes]);

  // Refresh background statistical baseline without overwriting user's AI prediction
  useEffect(() => {
    void fetchLiveSignal();
  }, [aviator.roundNumber, fetchLiveSignal]);

  const loadReports = useCallback(async () => {
    try {
      const res = await fetch('/api/ai/reports');
      const { parsed: data } = await parseJsonSafe<{ reports?: AIReportItem[] }>(res);
      if (res.ok && data?.reports) {
        setReports(data.reports);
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
    setStatusNotice(null);
    try {
      setAiPrediction(null);
      await Promise.all([onRefreshAnalytics(), fetchLiveSignal(), loadReports()]);
      setStatusNotice(`Synced live Aviator telemetry through Round #${aviator.roundNumber}.`);
    } finally {
      setSyncing(false);
    }
  };

  const handleRunAiPredict = async () => {
    setPredicting(true);
    setPredictError(null);
    setStatusNotice(null);
    try {
      if (localAviatorEngine.isRunning()) {
        const localPred = computeLocalNextOddPrediction(aviator.recentCrashes, 'STATISTICAL');
        setAiPrediction(localPred);
        setStatusNotice(
          `Next-Odd Signal ready (${localPred.estimatedOdd.toFixed(2)}x · Safe Exit ${localPred.safeCashout.toFixed(2)}x).`,
        );
        return;
      }
      const res = await authFetch('/api/ai/predict', { method: 'POST' });
      const { parsed: data, rawText } = await parseJsonSafe<{
        prediction?: NextOddPrediction;
        error?: unknown;
      }>(res);
      if (isStaticHost404(res, rawText, data as Record<string, unknown> | null)) {
        const localPred = computeLocalNextOddPrediction(aviator.recentCrashes, 'STATISTICAL');
        setAiPrediction(localPred);
        setStatusNotice(
          `Next-Odd Signal ready (${localPred.estimatedOdd.toFixed(2)}x · Safe Exit ${localPred.safeCashout.toFixed(2)}x).`,
        );
        return;
      }
      if (!res.ok) {
        setPredictError(extractErrorMessage(data?.error, 'Could not run AI odd analysis.'));
        return;
      }
      if (data?.prediction) {
        setAiPrediction(data.prediction);
        setStatusNotice(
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
      const res = await authFetch('/api/ai/ask', {
        method: 'POST',
        body: JSON.stringify({ question: q }),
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
      const res = await authFetch('/api/ai/reports/generate', {
        method: 'POST',
        body: JSON.stringify({ reportType }),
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
              Live Flight Telemetry &amp; AI Signal Engine
            </div>
            <h1 className="font-display font-bold text-3xl text-white mt-1">
              Aviator Odd Analyzer
            </h1>
            <p className="text-sm text-[#9299A6] mt-1">
              Real-time next-odd estimation, safe cashout targets, streak volatility, and AI round analysis.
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

        {/* LIVE NEXT-ODD PREDICTOR CONSOLE */}
        <section className="rounded-2xl bg-gradient-to-br from-[#141929] via-[#111522] to-[#0B0E17] border border-[#F12E3B]/35 p-5 sm:p-6 space-y-5 shadow-[0_0_40px_rgba(241,46,59,0.12)]">
          {/* Live Recent Sequence Ribbon */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-white/10">
            <div className="flex items-center gap-2.5 text-xs">
              <Activity className="w-4 h-4 text-[#F12E3B]" />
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
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto">
              {aviator.recentCrashes.slice(0, 12).map((item) => (
                <span
                  key={`${item.roundNumber}-${item.crashedAt}`}
                  className={`px-2 py-0.5 rounded-full bg-[#080A10] border border-white/10 text-[11px] font-mono font-bold tabular-nums whitespace-nowrap shrink-0 ${getTierColor(
                    item.crashMultiplier,
                  )}`}
                >
                  {item.crashMultiplier.toFixed(2)}x
                </span>
              ))}
            </div>
          </div>

          {predictError && (
            <div className="p-3 rounded-lg bg-[#F12E3B]/15 border border-[#F12E3B]/40 text-xs text-white flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-[#F12E3B] shrink-0 mt-0.5" />
              <span>{predictError}</span>
            </div>
          )}

          {statusNotice && !predictError && (
            <div className="p-3 rounded-lg bg-[#28A909]/15 border border-[#28A909]/40 text-xs text-white flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#28A909] shrink-0 mt-0.5" />
              <span>{statusNotice}</span>
            </div>
          )}

          {/* Main Prediction Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Left: Big Next Odd Estimate */}
            <div className="lg:col-span-5 rounded-xl bg-[#080A10] border border-white/10 p-5 flex flex-col justify-between gap-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs text-[#9299A6]">
                    Target Round #{displayedPrediction ? displayedPrediction.roundTarget : aviator.roundNumber + 1}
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
                    : displayedPrediction?.signalLabel || 'Analyzing'}
                </span>
              </div>

              <div className="text-center py-2">
                <div className="font-display font-black italic text-6xl text-white tabular-nums drop-shadow-[0_0_24px_rgba(241,46,59,0.45)]">
                  {displayedPrediction ? `${displayedPrediction.estimatedOdd.toFixed(2)}x` : '—'}
                </div>
                <div className="text-xs text-[#C5CAD3] mt-2 font-mono tabular-nums">
                  Expected Band:{' '}
                  <span className="text-white font-bold">
                    {displayedPrediction?.oddRange || '—'}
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
                disabled={predicting}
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
                  <span className="text-[11px] text-[#9299A6]">
                    Based on live recent sequence
                  </span>
                </div>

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
                    'Syncing latest crash sequence to calculate volatility and target cashout thresholds...'}
                </p>
                <p className="text-[11px] text-[#9299A6] pt-1">
                  Statistical &amp; AI guidance only — each Aviator round is generated from an independent SHA-256 seed, so always play responsibly.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* KPI Metrics Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {[
            { label: 'Analyzed Rounds', value: analytics ? `${analytics.sampleSize}` : '—' },
            { label: 'Mean Odd', value: analytics ? `${analytics.mean.toFixed(2)}x` : '—' },
            { label: 'Median Odd', value: analytics ? `${analytics.median.toFixed(2)}x` : '—' },
            { label: 'Volatility (StdDev)', value: analytics ? `${analytics.stdDev.toFixed(2)}x` : '—' },
            { label: 'Highest Odd', value: analytics ? `${analytics.maxMultiplier.toFixed(2)}x` : '—', accent: true },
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
              <p className="text-xs text-[#9299A6]">Last 30 completed Aviator flights</p>
            </div>
            <div className="h-[250px] w-full min-w-0">
              <ResponsiveContainer width="100%" height={250} minWidth={0}>
                <AreaChart data={analytics?.trendSeries || []}>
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
              <p className="text-xs text-[#9299A6]">Distribution of completed rounds per odd range</p>
            </div>
            <div className="h-[250px] w-full min-w-0">
              <ResponsiveContainer width="100%" height={250} minWidth={0}>
                <BarChart data={analytics?.buckets || []}>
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
            <div className="px-5 py-4 border-b border-white/10">
              <h2 className="font-display font-bold text-lg text-white">Aviator AI Analyst</h2>
              <p className="text-xs text-[#9299A6]">
                Ask about live streaks, odd probabilities, or auto-cashout strategy
              </p>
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
