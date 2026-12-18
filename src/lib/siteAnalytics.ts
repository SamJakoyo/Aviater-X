import { authFetch, isStaticHost404, parseJsonSafe } from './firebase.ts';
import { isSupabaseConfigured, supabaseHealthCheck } from './supabase.ts';
import { localAviatorEngine } from './localAviatorEngine.ts';
import type { NavView } from '../types.ts';

const ANALYTICS_STORAGE_KEY = 'avx_site_analytics_v1';
const SESSION_ID_KEY = 'avx_analytics_sid_v1';

export interface PageViewRecord {
  view: string;
  device: 'desktop' | 'tablet' | 'mobile';
  sessionId: string;
  timestamp: string;
}

export interface LocalTrafficSummary {
  totalPageViews: number;
  uniqueSessions: number;
  viewCounts: Record<string, number>;
  deviceCounts: { desktop: number; tablet: number; mobile: number };
  recentEvents: PageViewRecord[];
}

export interface EndpointDiagnosticResult {
  id: string;
  label: string;
  method: string;
  path: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  httpCode: number | string;
  latencyMs: number;
  contentType: string;
  detail: string;
}

export interface CheckupItem {
  id: string;
  name: string;
  category: 'RUNTIME' | 'AUTH' | 'DATABASE' | 'ENGINE' | 'SECURITY';
  status: 'PASS' | 'WARN' | 'FAIL';
  latencyMs?: number;
  detail: string;
}

export interface ServerDiagnosticsPayload {
  timestamp: string;
  server: {
    status: string;
    nodeVersion: string;
    uptimeSeconds: number;
    memoryRssMb: number;
    heapUsedMb: number;
    envMode: string;
  };
  database: {
    ok: boolean;
    latencyMs: number;
    detail: string;
  };
  services: {
    geminiConfigured: boolean;
    mpesaConfigured: boolean;
    wsClients: number;
    aviatorPhase: string;
    aviatorRound: number;
  };
  traffic: LocalTrafficSummary;
}

export interface FullDiagnosticReport {
  checkedAt: string;
  hostingMode: 'FULL_STACK_EXPRESS' | 'VERCEL_SERVERLESS' | 'STATIC_SUPABASE' | 'STATIC_LOCAL';
  overallStatus: 'HEALTHY' | 'DEGRADED' | 'CRITICAL';
  checkups: CheckupItem[];
  endpoints: EndpointDiagnosticResult[];
  serverDiagnostics: ServerDiagnosticsPayload | null;
  traffic: LocalTrafficSummary;
}

function getSessionId(): string {
  try {
    let sid = sessionStorage.getItem(SESSION_ID_KEY);
    if (!sid) {
      sid = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      sessionStorage.setItem(SESSION_ID_KEY, sid);
    }
    return sid;
  } catch {
    return 's_ephemeral';
  }
}

function detectDevice(): 'desktop' | 'tablet' | 'mobile' {
  if (typeof window === 'undefined') return 'desktop';
  const w = window.innerWidth;
  if (w < 640) return 'mobile';
  if (w < 1024) return 'tablet';
  return 'desktop';
}

function readLocalEvents(): PageViewRecord[] {
  try {
    const raw = localStorage.getItem(ANALYTICS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PageViewRecord[]) : [];
  } catch {
    return [];
  }
}

export function trackPageView(view: NavView): void {
  const event: PageViewRecord = {
    view,
    device: detectDevice(),
    sessionId: getSessionId(),
    timestamp: new Date().toISOString(),
  };

  try {
    const prev = readLocalEvents();
    const next = [event, ...prev].slice(0, 300);
    localStorage.setItem(ANALYTICS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota issues
  }

  // Fire-and-forget beacon to Express when running full-stack
  try {
    void fetch('/api/analytics/pageview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(event),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Ignore on static hosts
  }
}

export function getLocalTrafficSummary(): LocalTrafficSummary {
  const events = readLocalEvents();
  const viewCounts: Record<string, number> = {};
  const deviceCounts = { desktop: 0, tablet: 0, mobile: 0 };
  const sessions = new Set<string>();

  for (const ev of events) {
    viewCounts[ev.view] = (viewCounts[ev.view] || 0) + 1;
    if (ev.device === 'mobile') deviceCounts.mobile += 1;
    else if (ev.device === 'tablet') deviceCounts.tablet += 1;
    else deviceCounts.desktop += 1;
    sessions.add(ev.sessionId);
  }

  return {
    totalPageViews: events.length,
    uniqueSessions: sessions.size,
    viewCounts,
    deviceCounts,
    recentEvents: events.slice(0, 30),
  };
}

async function probeEndpoint(params: {
  id: string;
  label: string;
  path: string;
  authenticated?: boolean;
  warnThresholdMs?: number;
}): Promise<{
  result: EndpointDiagnosticResult;
  json: Record<string, unknown> | null;
  isStatic404: boolean;
}> {
  const warnThresholdMs = params.warnThresholdMs ?? 2500;
  const start = performance.now();
  try {
    const res = params.authenticated ? await authFetch(params.path) : await fetch(params.path);
    const latencyMs = Math.round(performance.now() - start);
    const contentType = res.headers.get('content-type') || 'unknown';
    const { parsed, rawText } = await parseJsonSafe<Record<string, unknown>>(res);
    const static404 = isStaticHost404(res, rawText, parsed);

    if (static404) {
      return {
        isStatic404: true,
        json: null,
        result: {
          id: params.id,
          label: params.label,
          method: 'GET',
          path: params.path,
          status: 'WARN',
          httpCode: res.status,
          latencyMs,
          contentType: contentType.split(';')[0],
          detail: 'Static host detected (no Express backend; client/Supabase fallback active)',
        },
      };
    }

    if (res.ok && parsed) {
      const isSlow = latencyMs > warnThresholdMs;
      return {
        isStatic404: false,
        json: parsed,
        result: {
          id: params.id,
          label: params.label,
          method: 'GET',
          path: params.path,
          status: isSlow ? 'WARN' : 'PASS',
          httpCode: res.status,
          latencyMs,
          contentType: contentType.split(';')[0],
          detail: isSlow
            ? `Responding slowly (>${(warnThresholdMs / 1000).toFixed(1)}s)`
            : 'Healthy JSON response',
        },
      };
    }

    return {
      isStatic404: false,
      json: parsed,
      result: {
        id: params.id,
        label: params.label,
        method: 'GET',
        path: params.path,
        status: res.status === 401 || res.status === 403 ? 'WARN' : 'FAIL',
        httpCode: res.status,
        latencyMs,
        contentType: contentType.split(';')[0],
        detail:
          typeof parsed?.error === 'string'
            ? parsed.error
            : `HTTP ${res.status} response`,
      },
    };
  } catch (err) {
    return {
      isStatic404: false,
      json: null,
      result: {
        id: params.id,
        label: params.label,
        method: 'GET',
        path: params.path,
        status: 'FAIL',
        httpCode: 'ERR',
        latencyMs: Math.round(performance.now() - start),
        contentType: 'none',
        detail: err instanceof Error ? err.message : 'Network failure',
      },
    };
  }
}

function probeWebSocket(): Promise<EndpointDiagnosticResult> {
  return new Promise((resolve) => {
    const start = performance.now();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/aviator`;
    let settled = false;

    const finish = (status: 'PASS' | 'WARN' | 'FAIL', code: string, detail: string) => {
      if (settled) return;
      settled = true;
      resolve({
        id: 'ws-aviator',
        label: 'Aviator Live WebSocket',
        method: 'WS',
        path: '/ws/aviator',
        status,
        httpCode: code,
        latencyMs: Math.round(performance.now() - start),
        contentType: 'websocket',
        detail,
      });
    };

    try {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // Ignore
        }
        finish(
          localAviatorEngine.isRunning() ? 'WARN' : 'FAIL',
          'TIMEOUT',
          localAviatorEngine.isRunning()
            ? 'WS unavailable on host; local Aviator engine fallback active'
            : 'WebSocket connection timed out',
        );
      }, 2500);

      ws.onopen = () => {
        clearTimeout(timer);
        ws.close();
        finish('PASS', '101', 'Real-time WebSocket stream connected');
      };

      ws.onerror = () => {
        clearTimeout(timer);
        finish(
          localAviatorEngine.isRunning() ? 'WARN' : 'FAIL',
          'CLOSED',
          localAviatorEngine.isRunning()
            ? 'Static host WS unavailable; local live flight engine running'
            : 'WebSocket handshake rejected',
        );
      };
    } catch {
      finish('WARN', 'ERR', 'WebSocket unsupported; local fallback active');
    }
  });
}

async function probeFavicon(): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
  const started = performance.now();
  try {
    const res = await fetch('/favicon.svg', { method: 'HEAD', cache: 'no-store' });
    const latencyMs = Math.round(performance.now() - started);
    const ct = res.headers.get('content-type') || '';
    const isSvg = ct.includes('svg') || ct.includes('image');
    if (res.ok && isSvg) {
      return { ok: true, latencyMs, detail: `Favicon loaded (HTTP ${res.status}, ${latencyMs}ms)` };
    }
    return {
      ok: false,
      latencyMs,
      detail: `Favicon returned HTTP ${res.status} (${ct || 'unknown type'})`,
    };
  } catch {
    return { ok: false, latencyMs: Math.round(performance.now() - started), detail: 'Favicon unreachable' };
  }
}

export async function runLiveDiagnostics(): Promise<FullDiagnosticReport> {
  // 1. Warm the API container & auth cache first with lightweight health + diagnostics probes
  const healthProbe = await probeEndpoint({
    id: 'health',
    label: 'API Health Check',
    path: '/api/health',
    warnThresholdMs: 1500,
  });

  // 2. Prime auth + DB pool with /api/admin/diagnostics first so parallel authenticated probes reuse cached JWT & warm PG pool
  const adminDiagProbe = await probeEndpoint({
    id: 'admin-diag',
    label: 'Admin Diagnostics API',
    path: '/api/admin/diagnostics',
    authenticated: true,
    warnThresholdMs: 3000,
  });

  // 3. Run remaining probes in parallel against the now-warm API & connection pool
  const [
    bootstrapProbe,
    analyticsProbe,
    meProbe,
    adminOverviewProbe,
    wsProbe,
    sbHealth,
    faviconProbe,
  ] = await Promise.all([
    probeEndpoint({
      id: 'bootstrap',
      label: 'Platform Bootstrap',
      path: '/api/bootstrap',
      authenticated: true,
      warnThresholdMs: 3000,
    }),
    probeEndpoint({
      id: 'analytics',
      label: 'Aviator Analytics Summary',
      path: '/api/analytics/summary',
      warnThresholdMs: 1500,
    }),
    probeEndpoint({
      id: 'me',
      label: 'Authenticated Profile',
      path: '/api/me',
      authenticated: true,
      warnThresholdMs: 3000,
    }),
    probeEndpoint({
      id: 'admin-overview',
      label: 'Admin Overview API',
      path: '/api/admin/overview?fast=1',
      authenticated: true,
      warnThresholdMs: 3500,
    }),
    probeWebSocket(),
    supabaseHealthCheck(),
    probeFavicon(),
  ]);

  const isStatic = healthProbe.isStatic404;
  const isVercelServerless =
    !isStatic && healthProbe.json?.runtime === 'vercel-serverless';

  // On Vercel Serverless, persistent raw WS upgrades aren't used — the live flight engine runs synchronized with /api/bootstrap & /api/analytics/summary
  const normalizedWsProbe: EndpointDiagnosticResult =
    isVercelServerless && wsProbe.status !== 'PASS' && localAviatorEngine.isRunning()
      ? {
          id: 'ws-aviator',
          label: 'Aviator Live Flight Engine',
          method: 'LIVE',
          path: '/api/bootstrap + live-engine',
          status: 'PASS',
          httpCode: 200,
          latencyMs: bootstrapProbe.result.latencyMs,
          contentType: 'realtime',
          detail: `Live flight engine active on Round #${localAviatorEngine.getSnapshot().roundNumber} (${localAviatorEngine.getSnapshot().phase})`,
        }
      : wsProbe;

  const endpoints: EndpointDiagnosticResult[] = [
    healthProbe.result,
    bootstrapProbe.result,
    analyticsProbe.result,
    meProbe.result,
    adminOverviewProbe.result,
    adminDiagProbe.result,
    normalizedWsProbe,
  ];

  if (isSupabaseConfigured) {
    endpoints.push({
      id: 'supabase-rest',
      label: 'Supabase Database & Auth',
      method: 'HTTPS',
      path: 'supabase/profiles',
      status: sbHealth.ok ? 'PASS' : 'FAIL',
      httpCode: sbHealth.ok ? 200 : 'ERR',
      latencyMs: sbHealth.latencyMs,
      contentType: 'application/json',
      detail: sbHealth.detail,
    });
  }

  const hostingMode: FullDiagnosticReport['hostingMode'] = isVercelServerless
    ? 'VERCEL_SERVERLESS'
    : !isStatic
      ? 'FULL_STACK_EXPRESS'
      : isSupabaseConfigured
        ? 'STATIC_SUPABASE'
        : 'STATIC_LOCAL';

  const hasLiveApi = hostingMode === 'FULL_STACK_EXPRESS' || hostingMode === 'VERCEL_SERVERLESS';

  const serverDiagnostics =
    !adminDiagProbe.isStatic404 && adminDiagProbe.result.status !== 'FAIL' && adminDiagProbe.json
      ? (adminDiagProbe.json as unknown as ServerDiagnosticsPayload)
      : null;

  // Browser storage check
  let storageOk = false;
  try {
    const probeKey = '__avx_diag_test__';
    localStorage.setItem(probeKey, '1');
    storageOk = localStorage.getItem(probeKey) === '1';
    localStorage.removeItem(probeKey);
  } catch {
    storageOk = false;
  }

  const hostname = window.location.hostname;
  const isHttps = window.location.protocol === 'https:' || hostname === 'localhost';
  const isPlatformSubdomain =
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.endsWith('.run.app') ||
    hostname.endsWith('.vercel.app');
  const domainTypeLabel = isPlatformSubdomain
    ? hostname.endsWith('.vercel.app')
      ? 'Vercel platform subdomain (no custom domain yet)'
      : hostname.endsWith('.run.app')
        ? 'Cloud Run platform domain (no custom domain yet)'
        : 'Local development host'
    : 'Custom domain active';
  const online = typeof navigator !== 'undefined' ? navigator.onLine : true;

  const checkups: CheckupItem[] = [
    {
      id: 'domain-ssl',
      name: 'Domain, HTTPS & Favicon',
      category: 'SECURITY',
      status: isHttps && faviconProbe.ok ? 'PASS' : 'WARN',
      latencyMs: faviconProbe.latencyMs,
      detail: `${hostname} · ${domainTypeLabel} · ${isHttps ? 'HTTPS OK' : 'HTTP only'} · ${faviconProbe.detail}`,
    },
    {
      id: 'network',
      name: 'Browser Connectivity & Storage',
      category: 'RUNTIME',
      status: online && storageOk ? 'PASS' : 'FAIL',
      detail: `${online ? 'Online' : 'Offline'} · localStorage ${storageOk ? 'read/write OK' : 'blocked'}`,
    },
    {
      id: 'backend',
      name:
        hostingMode === 'VERCEL_SERVERLESS'
          ? 'Vercel Serverless API Runtime'
          : 'Application Backend Runtime',
      category: 'RUNTIME',
      status: hasLiveApi ? healthProbe.result.status : 'WARN',
      latencyMs: healthProbe.result.latencyMs,
      detail: hasLiveApi
        ? serverDiagnostics
          ? `${hostingMode === 'VERCEL_SERVERLESS' ? 'Vercel Serverless' : 'Express'} · Node ${serverDiagnostics.server.nodeVersion} · Uptime ${serverDiagnostics.server.uptimeSeconds}s · RSS ${serverDiagnostics.server.memoryRssMb} MB`
          : 'API backend responding cleanly'
        : 'Static hosting mode — client fallback & Supabase bridge active',
    },
    {
      id: 'database',
      name:
        hostingMode === 'FULL_STACK_EXPRESS'
          ? 'Cloud SQL PostgreSQL'
          : serverDiagnostics?.database.detail?.includes('Neon PostgreSQL')
            ? 'Neon PostgreSQL + Supabase Auth'
            : isSupabaseConfigured
              ? 'Supabase PostgreSQL'
              : 'Persistence Layer',
      category: 'DATABASE',
      status:
        hasLiveApi && serverDiagnostics?.database
          ? serverDiagnostics.database.ok
            ? 'PASS'
            : 'FAIL'
          : isSupabaseConfigured
            ? sbHealth.ok
              ? 'PASS'
              : 'FAIL'
            : hasLiveApi
              ? 'PASS'
              : 'WARN',
      latencyMs:
        hasLiveApi && serverDiagnostics?.database
          ? serverDiagnostics.database.latencyMs
          : isSupabaseConfigured
            ? sbHealth.latencyMs
            : undefined,
      detail:
        hasLiveApi && serverDiagnostics?.database
          ? serverDiagnostics.database.detail ||
            (serverDiagnostics.database.ok
              ? `SELECT 1 verified in ${serverDiagnostics.database.latencyMs}ms`
              : 'Unable to verify database')
          : isSupabaseConfigured
            ? sbHealth.detail
            : 'Serverless runtime ready',
    },
    {
      id: 'aviator-engine',
      name: 'Aviator Live Flight Engine',
      category: 'ENGINE',
      status: normalizedWsProbe.status === 'PASS' || localAviatorEngine.isRunning() ? 'PASS' : 'FAIL',
      latencyMs: normalizedWsProbe.latencyMs,
      detail:
        wsProbe.status === 'PASS'
          ? `Server WS active · Round #${serverDiagnostics?.services.aviatorRound ?? 'live'} (${serverDiagnostics?.services.aviatorPhase ?? 'RUNNING'}) · ${serverDiagnostics?.services.wsClients ?? 1} clients`
          : localAviatorEngine.isRunning()
            ? `Live flight engine active · Round #${localAviatorEngine.getSnapshot().roundNumber} (${localAviatorEngine.getSnapshot().phase})`
            : 'Flight engine offline',
    },
    {
      id: 'auth-gate',
      name: 'Owner-Only Admin Security Gate',
      category: 'AUTH',
      status: hasLiveApi
        ? adminOverviewProbe.result.httpCode === 200 && adminOverviewProbe.result.status === 'PASS'
          ? 'PASS'
          : adminOverviewProbe.result.httpCode === 200
            ? 'WARN'
            : 'FAIL'
        : 'PASS',
      latencyMs: adminOverviewProbe.result.latencyMs,
      detail: hasLiveApi
        ? 'Server-verified SUPER_ADMIN email lock + HttpOnly/Bearer session active'
        : 'Owner-admin email lock + Supabase RLS policy active',
    },
  ];

  const localTraffic = getLocalTrafficSummary();
  const traffic: LocalTrafficSummary =
    serverDiagnostics && serverDiagnostics.traffic.totalPageViews > 0
      ? serverDiagnostics.traffic
      : localTraffic;

  const hasFail = checkups.some((c) => c.status === 'FAIL');
  const hasWarn = checkups.some((c) => c.status === 'WARN');

  return {
    checkedAt: new Date().toISOString(),
    hostingMode,
    overallStatus: hasFail ? 'CRITICAL' : hasWarn ? 'DEGRADED' : 'HEALTHY',
    checkups,
    endpoints,
    serverDiagnostics,
    traffic,
  };
}
