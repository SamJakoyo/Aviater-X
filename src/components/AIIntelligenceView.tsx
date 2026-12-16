import { useState, useEffect } from 'react';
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
import { Send, FileText, Download, Loader2, ShieldAlert, RefreshCw } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type { AIReportItem, AnalyticsSummary } from '../types.ts';

interface AIIntelligenceViewProps {
  analytics: AnalyticsSummary | null;
  onRefreshAnalytics: () => Promise<void>;
}

interface QAItem {
  role: 'user' | 'assistant';
  text: string;
}

const STARTER_PROMPTS = [
  'Summarize volatility and distribution across recent Aviator rounds.',
  'Why is the median crash multiplier lower than the mean?',
  'Explain how provably fair SHA-256 round seeds prevent manipulation.',
];

export default function AIIntelligenceView({
  analytics,
  onRefreshAnalytics,
}: AIIntelligenceViewProps) {
  const [messages, setMessages] = useState<QAItem[]>([
    {
      role: 'assistant',
      text: 'Welcome to the AVIATOR X AI Intelligence Centre. Ask me about historical multiplier distributions, volatility, provably fair mechanics, or platform features. Note: historical statistics never predict future independent rounds.',
    },
  ]);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const [reports, setReports] = useState<AIReportItem[]>([]);
  const [reportType, setReportType] = useState('MULTIPLIER_DISTRIBUTION');
  const [generatingReport, setGeneratingReport] = useState(false);

  const loadReports = async () => {
    try {
      const res = await fetch('/api/ai/reports');
      if (res.ok) {
        const data = await res.json();
        setReports(data.reports || []);
      }
    } catch {
      // Quiet
    }
  };

  useEffect(() => {
    void loadReports();
  }, []);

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
      setAiError('Network error reaching AI Intelligence service.');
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
      `AVIATOR X — HISTORICAL STATISTICAL REPORT`,
      `Title: ${report.title}`,
      `Type: ${report.reportType}`,
      `Generated: ${new Date(report.createdAt).toLocaleString()}`,
      `------------------------------------------------------------`,
      report.summary,
      `------------------------------------------------------------`,
      `Metrics Snapshot:`,
      JSON.stringify(report.metrics, null, 2),
      ``,
      `DISCLAIMER: Historical statistics do not predict future independent rounds.`,
    ].join('\n');

    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aviator-x-report-${report.id}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#080A10] text-white pb-20 md:pb-12">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-8 space-y-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="font-display font-bold text-3xl text-white">
              AVIATOR X AI Intelligence Centre
            </h1>
            <p className="text-sm text-[#9299A6] mt-1">
              Historical round telemetry, frequency distributions, Gemini statistical assistant, and downloadable audit reports.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onRefreshAnalytics()}
            className="px-4 py-2 bg-[#141720] hover:bg-[#1A1F2C] border border-white/10 rounded-md text-xs font-semibold text-[#C5CAD3] flex items-center gap-2 self-start cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh Telemetry</span>
          </button>
        </div>

        {/* Compliance Clarity Strip */}
        <div className="p-4 rounded-lg bg-[#141720] border border-white/10 flex items-start gap-3 text-xs text-[#C5CAD3]">
          <ShieldAlert className="w-4 h-4 text-[#F12E3B] shrink-0 mt-0.5" />
          <p>
            <strong className="text-white">Historical Analysis Only:</strong> All charts, averages, medians, and AI summaries reflect past completed rounds stored in PostgreSQL. Because every round uses an independent SHA-256 cryptographic seed, past outcomes cannot predict or guarantee future multipliers.
          </p>
        </div>

        {/* KPI Metrics Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {[
            { label: 'Sample Size', value: analytics ? `${analytics.sampleSize} rounds` : '—' },
            { label: 'Historical Mean', value: analytics ? `${analytics.mean.toFixed(2)}x` : '—' },
            { label: 'Historical Median', value: analytics ? `${analytics.median.toFixed(2)}x` : '—' },
            { label: 'Volatility (StdDev)', value: analytics ? `${analytics.stdDev.toFixed(2)}x` : '—' },
            { label: 'Peak Multiplier', value: analytics ? `${analytics.maxMultiplier.toFixed(2)}x` : '—', accent: true },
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
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display font-bold text-lg text-white">
                  Historical Multiplier & Rolling Average
                </h2>
                <p className="text-xs text-[#9299A6]">Last 30 completed flights (capped scale for legibility)</p>
              </div>
            </div>
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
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
                    name="Crash Point"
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
                Frequency Distribution
              </h2>
              <p className="text-xs text-[#9299A6]">Percentage of historical rounds per multiplier band</p>
            </div>
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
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

        {/* AI Gaming Assistant + Statistical Report Generator */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* AI Assistant Chat */}
          <div className="lg:col-span-7 rounded-xl bg-[#141720] border border-white/10 flex flex-col h-[500px] overflow-hidden">
            <div className="px-5 py-4 border-b border-white/10">
              <h2 className="font-display font-bold text-lg text-white">AI Gaming Assistant</h2>
              <p className="text-xs text-[#9299A6]">
                Grounded on live PostgreSQL flight telemetry · Explains odds, distributions & platform mechanics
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
                  <span>Analyzing historical round telemetry...</span>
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
                placeholder="Ask a statistical or platform question..."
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

          {/* Downloadable Report Generator */}
          <div className="lg:col-span-5 rounded-xl bg-[#141720] border border-white/10 p-5 flex flex-col justify-between space-y-5">
            <div className="space-y-4">
              <div>
                <h2 className="font-display font-bold text-lg text-white">
                  Statistical Report Generator
                </h2>
                <p className="text-xs text-[#9299A6] mt-0.5">
                  Generate and archive structured historical telemetry reports to PostgreSQL
                </p>
              </div>

              <div className="flex gap-2">
                <select
                  value={reportType}
                  onChange={(e) => setReportType(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs bg-[#080A10] border border-white/15 rounded-md text-white focus:outline-none focus:border-[#F12E3B]"
                >
                  <option value="MULTIPLIER_DISTRIBUTION">Multiplier Distribution Report</option>
                  <option value="VOLATILITY_AUDIT">Historical Volatility Audit</option>
                  <option value="PLATFORM_ENGAGEMENT">Platform Engagement Summary</option>
                </select>
                <button
                  type="button"
                  disabled={generatingReport}
                  onClick={handleGenerateReport}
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

              <div className="space-y-3 max-h-[340px] overflow-y-auto pr-1">
                {reports.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[#9299A6] bg-[#080A10] rounded-lg border border-white/5">
                    No archived reports yet. Click Generate to build your first statistical briefing.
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
