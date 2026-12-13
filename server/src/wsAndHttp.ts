import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import {
  KNOWN_DOUYIN_GIFTS,
  PORTS,
  STOCK_CATALOG,
  TIMING,
  containsForbiddenStageText,
  type ApiResponse,
  type BgmHostAction,
  type BridgeAdapterConfig,
  type BridgeStatusSummary,
  type BridgeToServerMessage,
  type ClientToServerMessage,
  type GameStateSnapshot,
  type HostInjectActionRequest,
  type HostPatternTriggerRequest,
  type HostRoundControlRequest,
  type HostRulesUpdateRequest,
  type HostSimulatorUpdateRequest,
  type HostTriggerEventRequest,
  type LiveEvent,
  type ServerToBridgeMessage,
  type ServerToClientMessage,
  type SimulatorConfig,
  type StageEffectEvent,
} from '@livestock/shared';
import { BgmCatalog, resolveDefaultBgmDir } from './bgmCatalog.js';
import { CareerRepository } from './careerRepository.js';
import { CrowdSimulator } from './crowdSimulator.js';
import {
  DycastSessionParser,
  GiftComboTracker,
  MAX_INGEST_BATCH,
  extractBrowserIngestHeartbeats,
  isBridgeHookReady,
  parseHttpIngestBody,
  safeJsonParse,
  safeLargeIntJsonReviver,
  sanitizeNormalizedLiveEvent,
  type ParseHttpIngestStats,
  type ParsedBrowserHeartbeat,
} from './dycastIngress.js';
import {
  GameSessionManager,
  getHarmonizedMarketEventTemplates,
  isHostSpectacleAction,
  type HostNudgeOrSpectacleRequest,
} from './gameSession.js';
import { getHarmonizedPatternCatalog } from './patternGenerator.js';
import { MultiCoreWorkerPool, type WorkerPoolStats } from './workerPool.js';
import {
  ZeroVideoCdpCollector,
  discoverChromeBinary,
  loadCdpCollectorConfig,
  saveCdpCollectorConfig,
  validateDouyinRoomId,
  type CdpCollectorPersistedConfig,
  type CdpConnectorFactory,
} from './zeroVideoCdpCollector.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface PerfTelemetrySnapshot {
  cpuCores: number;
  uvThreadpoolSize: number;
  uptimeSec: number;
  memoryMb: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
  };
  eventLoopLagMs: {
    mean: number;
    p95: number;
    max: number;
  };
  tickMs: {
    avg: number;
    p95: number;
    max: number;
    count: number;
  };
  clients: {
    stage: number;
    console: number;
    bridge: number;
    dycast: number;
  };
  traders: number;
  workerPool: WorkerPoolStats;
}

export interface LiveStockServerOptions {
  port?: number;
  host?: string;
  dbPath?: string;
  initialStockCode?: string;
  simulatorConfig?: Partial<SimulatorConfig>;
  tickMs?: number;
  autoStartLoop?: boolean;
  clientDistDir?: string;
  userscriptPath?: string;
  bgmDir?: string;
  /** Enable persistent multi-core `worker_threads` pool (defaults to true in production, false under test/Vitest). */
  enableWorkers?: boolean;
  /** Explicit worker thread count override when `enableWorkers` is enabled. */
  workerCount?: number;
  /** Explicit data directory for cdp-collector-config.json and cdp-chrome-profile. */
  dataDir?: string;
  /** Prevent automatic cdp-direct collector startup on server boot (defaults to true under test/Vitest). */
  disableAutoStartCdp?: boolean;
  /** Injectable CDP connector factory for deterministic tests without spawning real Chrome. */
  cdpConnectorFactory?: CdpConnectorFactory;
  /** Optional explicit Chrome executable override for cdp-direct. */
  cdpChromePath?: string;
}

export interface LiveStockServerInstance {
  app: Express;
  httpServer: http.Server;
  careerRepo: CareerRepository;
  session: GameSessionManager;
  simulator: CrowdSimulator;
  bgmCatalog: BgmCatalog;
  workerPool: MultiCoreWorkerPool;
  getPort: () => number;
  getBridgeStatus: (now?: number) => BridgeStatusSummary;
  getPerfStats: () => PerfTelemetrySnapshot;
  stepTick: (now?: number) => void;
  start: () => Promise<{ port: number; host: string }>;
  close: () => Promise<void>;
}

const MAX_EVENT_LOG_BUFFER = 50;
const MAX_WS_PAYLOAD_BYTES = 256 * 1024; // 256 KiB
const MAX_UI_WS_CLIENTS = 64;
const MAX_BRIDGE_WS_CLIENTS = 8;
const MAX_WS_BUFFERED_BYTES = 1_048_576; // 1 MiB
const MAX_THROUGHPUT_SAMPLES = 20_000;
const MAX_SEEN_INGEST_MSG_IDS = 20_000;
const SEEN_INGEST_MSG_ID_TTL_MS = 60_000;
const IMMEDIATE_BROADCAST_COALESCE_MS = 30;
const WEBCAST_PREFIX_RE = /^Webcast[A-Za-z0-9]+-/;
const BROWSER_INGEST_HEARTBEAT_TIMEOUT_MS = 35_000;
const CONSOLE_LOG_MAX_PER_SEC = 10;
const CONSOLE_LOG_FLUSH_INTERVAL_MS = 100;
const CONSOLE_LOG_MAX_QUEUE = 10;
const LOW_PRIORITY_CONSOLE_EVENTS = new Set<LiveEvent['type']>(['ENTER', 'LIKE', 'ROOM_STATS']);
const SNAPSHOT_CACHE_TTL_MS = 120;
const LEADERBOARD_CACHE_TTL_MS = 5_000;
const MAX_LEADERBOARD_CACHE_ENTRIES = 32;
const WORKER_INGEST_MIN_ITEMS = 16;
const WORKER_INGEST_MIN_BYTES = 4_096;
const BGM_BACKGROUND_RESCAN_MS = 30_000;
const SQLITE_WAL_CHECKPOINT_MS = 60_000;
const TICK_DURATION_RING_SIZE = 120;

interface CachedSnapshotEntry {
  encoded: string;
  apiEncoded: string;
  snapshot: GameStateSnapshot;
  at: number;
  sessionVersion: number;
  bridgeVersion: number;
}

interface CachedLeaderboardEntry {
  encoded: string;
  apiEncoded: string;
  version: number;
  at: number;
}

function round2(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function round3(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

function normalizeLeaderboardLimit(rawLimit: unknown, fallback = 20): number {
  const n = typeof rawLimit === 'number' ? rawLimit : Number(rawLimit);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(1, Math.min(100, Math.floor(n)));
}

/**
 * Returns true if any item in a raw browser-ingest payload is a stateful `gift` combo
 * OR a zero-latency binary `raw_push_frame` that must share the main-thread
 * `ingestGiftTracker` across consecutive HTTP POST requests and avoid worker IPC latency.
 */
function hasStatefulBrowserGiftCombo(
  body: unknown,
  items: readonly unknown[] | null
): boolean {
  const list =
    items ??
    (body && typeof body === 'object' && !Array.isArray(body) ? [body] : null);
  if (!list || list.length === 0) return false;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (rec.message_type === 'gift' || rec.message_type === 'raw_push_frame') return true;
  }
  return false;
}

const SERVER_MANAGED_ADAPTERS = new Set(['simulator', 'dycast', 'browser-ingest', 'cdp-direct']);
const ALLOWED_BRIDGE_ADAPTERS = new Set<BridgeAdapterConfig['adapter']>([
  'simulator',
  'douyin-barrage-grab',
  'dycast',
  'dyhub',
  'douyin-live-go',
  'browser-ingest',
  'cdp-direct',
]);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const ALLOWED_HOST_BGM_ACTIONS = new Set<BgmHostAction>(['TRIGGER_UP', 'TRIGGER_DOWN', 'STOP']);
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

export function validateBridgeWsUrl(
  rawUrl: unknown
): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, error: 'wsUrl must be a non-empty string' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048 || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    return { ok: false, error: 'Invalid wsUrl characters or length' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid wsUrl format' };
  }

  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return { ok: false, error: 'wsUrl must use ws:// or wss:// protocol' };
  }

  const allowRemote = process.env.BRIDGE_ALLOW_REMOTE_WS === '1';
  const hostname = parsed.hostname.toLowerCase();
  if (!allowRemote && !LOOPBACK_HOSTS.has(hostname)) {
    return {
      ok: false,
      error:
        'wsUrl host must be loopback (127.0.0.1, localhost, ::1) unless BRIDGE_ALLOW_REMOTE_WS=1',
    };
  }

  return { ok: true, url: trimmed };
}

function safeWsSend(ws: WebSocket, encoded: string): boolean {
  if (ws.readyState !== WebSocket.OPEN) return false;
  if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) return false;
  try {
    ws.send(encoded);
    return true;
  } catch {
    return false;
  }
}

function sendJson(ws: WebSocket, msg: ServerToClientMessage | ServerToBridgeMessage): void {
  safeWsSend(ws, JSON.stringify(msg));
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function ok<T>(res: Response, data?: T, status = 200): void {
  const payload: ApiResponse<T> = data === undefined ? { ok: true } : { ok: true, data };
  res.status(status).json(payload);
}

function fail(res: Response, error: string, status = 400): void {
  const payload: ApiResponse = { ok: false, error };
  res.status(status).json(payload);
}

export function createLiveStockServer(
  options: LiveStockServerOptions = {}
): LiveStockServerInstance {
  const host = options.host ?? '0.0.0.0';
  const configuredPort = options.port ?? PORTS.SERVER;
  const tickMs = options.tickMs ?? TIMING.TICK_MS;
  const autoStartLoop = options.autoStartLoop ?? true;
  const enableWorkers =
    options.enableWorkers ?? (process.env.NODE_ENV !== 'test' && !process.env.VITEST);

  const careerRepo = new CareerRepository(options.dbPath);
  const bgmCatalog = new BgmCatalog({ bgmDir: resolveDefaultBgmDir(options.bgmDir) });
  const workerPool = new MultiCoreWorkerPool({
    workerCount: enableWorkers ? options.workerCount : 0,
  });
  const eventLoopMonitor = monitorEventLoopDelay({ resolution: 10 });
  let eventLoopMonitorEnabled = false;
  const tickDurationRing = new Float64Array(TICK_DURATION_RING_SIZE);
  let tickDurationWriteIdx = 0;
  let tickDurationCount = 0;
  let tickTotalCount = 0;

  let bgmEffectSeq = 0;
  let bridgeStateVersion = 0;
  let lastEncodedSnapshot: CachedSnapshotEntry | null = null;
  const careerLeaderboardCache = new Map<number, CachedLeaderboardEntry>();
  const wealthLeaderboardCache = new Map<number, CachedLeaderboardEntry>();

  function bumpBridgeStateVersion(): void {
    bridgeStateVersion += 1;
    lastEncodedSnapshot = null;
  }

  function invalidateSnapshotCache(): void {
    lastEncodedSnapshot = null;
  }

  function setBoundedCacheEntry(
    cache: Map<number, CachedLeaderboardEntry>,
    limit: number,
    entry: CachedLeaderboardEntry
  ): void {
    if (cache.size >= MAX_LEADERBOARD_CACHE_ENTRIES && !cache.has(limit)) {
      cache.clear();
    }
    cache.set(limit, entry);
  }

  function getCachedCareerLeaderboard(limit: number, now = Date.now()): CachedLeaderboardEntry {
    const safeLimit = normalizeLeaderboardLimit(limit, 20);
    const dataVersion = careerRepo.dataVersion;
    const existing = careerLeaderboardCache.get(safeLimit);
    if (
      existing &&
      existing.version === dataVersion &&
      now >= existing.at &&
      now - existing.at < LEADERBOARD_CACHE_TTL_MS
    ) {
      return existing;
    }
    const payload = careerRepo.getCareerLeaderboard(safeLimit);
    const entry: CachedLeaderboardEntry = {
      encoded: JSON.stringify({ type: 'career:leaderboard', payload }),
      apiEncoded: JSON.stringify({ ok: true, data: payload }),
      version: careerRepo.dataVersion,
      at: now,
    };
    setBoundedCacheEntry(careerLeaderboardCache, safeLimit, entry);
    return entry;
  }

  function getCachedWealthLeaderboard(limit: number, now = Date.now()): CachedLeaderboardEntry {
    const safeLimit = normalizeLeaderboardLimit(limit, 20);
    const dataVersion = careerRepo.dataVersion;
    const existing = wealthLeaderboardCache.get(safeLimit);
    if (
      existing &&
      existing.version === dataVersion &&
      now >= existing.at &&
      now - existing.at < LEADERBOARD_CACHE_TTL_MS
    ) {
      return existing;
    }
    const payload = careerRepo.getWealthLeaderboard(safeLimit);
    const entry: CachedLeaderboardEntry = {
      encoded: JSON.stringify({ type: 'wealth:leaderboard', payload }),
      apiEncoded: JSON.stringify({ ok: true, data: payload }),
      version: careerRepo.dataVersion,
      at: now,
    };
    setBoundedCacheEntry(wealthLeaderboardCache, safeLimit, entry);
    return entry;
  }

  function recordTickDuration(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    tickDurationRing[tickDurationWriteIdx] = durationMs;
    tickDurationWriteIdx = (tickDurationWriteIdx + 1) % TICK_DURATION_RING_SIZE;
    if (tickDurationCount < TICK_DURATION_RING_SIZE) {
      tickDurationCount += 1;
    }
    tickTotalCount += 1;
  }

  function computeTickLatencyStats(): { avg: number; p95: number; max: number; count: number } {
    const n = tickDurationCount;
    if (n === 0) {
      return { avg: 0, p95: 0, max: 0, count: tickTotalCount };
    }
    const samples = new Array<number>(n);
    let sum = 0;
    let maxVal = 0;
    for (let i = 0; i < n; i++) {
      const v = tickDurationRing[i];
      samples[i] = v;
      sum += v;
      if (v > maxVal) maxVal = v;
    }
    samples.sort((a, b) => a - b);
    const p95Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));
    return {
      avg: round3(sum / n),
      p95: round3(samples[p95Idx]),
      max: round3(maxVal),
      count: tickTotalCount,
    };
  }

  function getPerfStats(): PerfTelemetrySnapshot {
    const mem = process.memoryUsage();
    const rawMean = eventLoopMonitor.mean;
    const hasLoopSamples = eventLoopMonitorEnabled && Number.isFinite(rawMean);
    const rawP95 = hasLoopSamples ? eventLoopMonitor.percentile(95) : 0;
    const rawMax = hasLoopSamples ? eventLoopMonitor.max : 0;
    const uvEnv = Number(process.env.UV_THREADPOOL_SIZE);

    return {
      cpuCores: os.availableParallelism(),
      uvThreadpoolSize: Number.isFinite(uvEnv) && uvEnv > 0 ? uvEnv : 4,
      uptimeSec: round2(process.uptime()),
      memoryMb: {
        rss: round2(mem.rss / 1_048_576),
        heapUsed: round2(mem.heapUsed / 1_048_576),
        heapTotal: round2(mem.heapTotal / 1_048_576),
      },
      eventLoopLagMs: {
        mean: hasLoopSamples ? round3(Math.max(0, rawMean / 1_000_000)) : 0,
        p95: hasLoopSamples && Number.isFinite(rawP95) ? round3(Math.max(0, rawP95 / 1_000_000)) : 0,
        max: hasLoopSamples && Number.isFinite(rawMax) ? round3(Math.max(0, rawMax / 1_000_000)) : 0,
      },
      tickMs: computeTickLatencyStats(),
      clients: {
        stage: stageClients.size,
        console: consoleClients.size,
        bridge: bridgeClients.size,
        dycast: dycastClients.size,
      },
      traders: session.traderCount,
      workerPool: workerPool.getStats(),
    };
  }

  const stageClients = new Set<WebSocket>();
  const consoleClients = new Set<WebSocket>();
  const bridgeClients = new Set<WebSocket>();
  const dycastClients = new Set<WebSocket>();
  const recentEventLog: LiveEvent[] = [];
  const ingestGiftTracker = new GiftComboTracker();
  const seenIngestMsgIds = new Map<string, number>();

  function buildCrossSourceDedupKey(ev: LiveEvent): string | null {
    const rawId = typeof ev.msgId === 'string' ? ev.msgId.trim() : '';
    if (!rawId) return null;
    const canonicalId = rawId.replace(WEBCAST_PREFIX_RE, '');
    if (ev.type === 'GIFT') {
      return `${ev.type}:${canonicalId}:${ev.count}:${ev.groupCount ?? 1}`;
    }
    return `${ev.type}:${canonicalId}`;
  }

  function pruneExpiredSeenMsgIds(now: number, maxChecks = 8): void {
    let checked = 0;
    for (const [k, ts] of seenIngestMsgIds) {
      if (now - ts > SEEN_INGEST_MSG_ID_TTL_MS) {
        seenIngestMsgIds.delete(k);
        checked += 1;
        if (checked >= maxChecks) break;
      } else {
        break;
      }
    }
  }

  /**
   * Cross-source O(1) bounded LRU deduplicator (`MAX_SEEN_INGEST_MSG_IDS = 20_000`, `TTL = 60s`).
   * Guarantees 100% deduplication when WS-tap delivers an event at t=20ms and DOM/Fiber/Dycast
   * delivers the same `msgId` 2-3s later.
   */
  function claimIngestMsgId(ev: LiveEvent, now: number): boolean {
    const key = buildCrossSourceDedupKey(ev);
    if (!key) return true;

    pruneExpiredSeenMsgIds(now);

    const prevTs = seenIngestMsgIds.get(key);
    if (prevTs !== undefined) {
      if (now - prevTs <= SEEN_INGEST_MSG_ID_TTL_MS) {
        return false;
      }
      seenIngestMsgIds.delete(key);
    }

    while (seenIngestMsgIds.size >= MAX_SEEN_INGEST_MSG_IDS) {
      const oldestKey = seenIngestMsgIds.keys().next().value;
      if (oldestKey === undefined) break;
      seenIngestMsgIds.delete(oldestKey);
    }
    seenIngestMsgIds.set(key, now);
    return true;
  }

  const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  const cdpConfigPersistDir: string | null =
    options.dataDir ??
    (careerRepo.isFileBacked()
      ? path.dirname(careerRepo.dbPath)
      : isTestEnv
        ? null
        : path.resolve(process.cwd(), 'data'));
  const cdpProfileDataDir =
    cdpConfigPersistDir ?? path.join(os.tmpdir(), 'livestock-cdp-test');
  let persistedCdpConfig: CdpCollectorPersistedConfig = cdpConfigPersistDir
    ? loadCdpCollectorConfig(cdpConfigPersistDir)
    : { roomId: '', autoStart: false };
  let activeCdpCollector: ZeroVideoCdpCollector | null = null;
  let cdpLifecycleSeq = 0;
  let cdpStatusBroadcastTimer: NodeJS.Timeout | undefined;
  let lastCdpStatusBroadcastAt = 0;

  let activeBridgeConfig: BridgeAdapterConfig | null = { adapter: 'simulator' };
  let explicitlyConfigured = false;
  let bridgeEventTimestamps: number[] = [];
  let bridgeEventHead = 0;

  const bridgeStatus: BridgeStatusSummary = {
    state: 'CONNECTED',
    adapter: 'simulator',
    endpoint: 'built-in',
    connectedBridges: 0,
    eventsReceived: 0,
    eventsPerSec: 0,
  };

  function pruneBridgeThroughput(now: number): void {
    const cutoff = now - 5000;
    while (
      bridgeEventHead < bridgeEventTimestamps.length &&
      bridgeEventTimestamps[bridgeEventHead] < cutoff
    ) {
      bridgeEventHead += 1;
    }
    const activeCount = bridgeEventTimestamps.length - bridgeEventHead;
    if (activeCount > MAX_THROUGHPUT_SAMPLES) {
      bridgeEventHead = bridgeEventTimestamps.length - MAX_THROUGHPUT_SAMPLES;
    }
    if (
      bridgeEventHead > 0 &&
      (bridgeEventHead >= 1024 || bridgeEventHead * 2 >= bridgeEventTimestamps.length)
    ) {
      bridgeEventTimestamps = bridgeEventTimestamps.slice(bridgeEventHead);
      bridgeEventHead = 0;
    }
    const count = bridgeEventTimestamps.length - bridgeEventHead;
    bridgeStatus.eventsPerSec = Math.round((count / 5) * 100) / 100;
    const cdpConnectedCount =
      activeCdpCollector !== null &&
      bridgeStatus.adapter === 'cdp-direct' &&
      bridgeStatus.state === 'CONNECTED'
        ? 1
        : 0;
    bridgeStatus.connectedBridges = bridgeClients.size + dycastClients.size + cdpConnectedCount;
  }

  function recordBridgeEvents(count: number, now: number): void {
    if (count <= 0) return;
    bridgeStatus.eventsReceived += count;
    bridgeStatus.lastEventAt = now;
    const cappedAdd = Math.min(count, MAX_THROUGHPUT_SAMPLES);
    for (let i = 0; i < cappedAdd; i++) {
      bridgeEventTimestamps.push(now);
    }
    pruneBridgeThroughput(now);
    bumpBridgeStateVersion();
  }

  function getBridgeStatus(now = Date.now()): BridgeStatusSummary {
    pruneBridgeThroughput(now);
    if (bridgeStatus.adapter === 'browser-ingest' && bridgeStatus.state === 'CONNECTED') {
      const lastSignalAt = Math.max(
        bridgeStatus.lastHeartbeatAt ?? 0,
        bridgeStatus.lastEventAt ?? 0
      );
      if (lastSignalAt > 0 && now - lastSignalAt > BROWSER_INGEST_HEARTBEAT_TIMEOUT_MS) {
        bridgeStatus.state = 'CONNECTING';
        bridgeStatus.verifiedLiveFrame = false;
        bridgeStatus.lastError = '油猴心跳超时，请检查抖音直播间标签页';
      }
    }
    return { ...bridgeStatus };
  }

  function clearBrowserIngestDiagnostics(): void {
    bridgeStatus.lastHeartbeatAt = undefined;
    bridgeStatus.domObservers = undefined;
    bridgeStatus.hookMode = undefined;
    bridgeStatus.verifiedLiveFrame = undefined;
    bridgeStatus.wsTapEvents = undefined;
    bridgeStatus.lastIngestProcMs = undefined;
  }

  function clearCdpDiagnostics(): void {
    bridgeStatus.blockedMediaCount = undefined;
    bridgeStatus.wsRawFrames = undefined;
    bridgeStatus.cdpMode = undefined;
    bridgeStatus.needsVerification = undefined;
    bridgeStatus.autoStart = undefined;
    bridgeStatus.lastDouyinWireLagMs = undefined;
  }

  function scheduleCdpStatusBroadcast(now: number, immediate: boolean): void {
    if (immediate || now - lastCdpStatusBroadcastAt >= 200) {
      if (cdpStatusBroadcastTimer) {
        clearTimeout(cdpStatusBroadcastTimer);
        cdpStatusBroadcastTimer = undefined;
      }
      lastCdpStatusBroadcastAt = now;
      broadcastBridgeStatus(now);
      return;
    }
    if (!cdpStatusBroadcastTimer) {
      const delayMs = Math.max(10, 200 - (now - lastCdpStatusBroadcastAt));
      cdpStatusBroadcastTimer = setTimeout(() => {
        cdpStatusBroadcastTimer = undefined;
        const fireNow = Date.now();
        lastCdpStatusBroadcastAt = fireNow;
        broadcastBridgeStatus(fireNow);
      }, delayMs);
      cdpStatusBroadcastTimer.unref?.();
    }
  }

  async function stopActiveCdpCollector(): Promise<void> {
    cdpLifecycleSeq += 1;
    if (cdpStatusBroadcastTimer) {
      clearTimeout(cdpStatusBroadcastTimer);
      cdpStatusBroadcastTimer = undefined;
    }
    const existing = activeCdpCollector;
    activeCdpCollector = null;
    if (existing) {
      await existing.stop();
    }
  }

  async function startCdpDirectCollector(params: {
    roomId: string;
    headless: boolean;
    autoStart: boolean;
  }): Promise<void> {
    for (const ws of bridgeClients) {
      sendJson(ws, { type: 'bridge:stop' });
    }
    for (const ws of dycastClients) {
      ws.close(1000, 'Switched to cdp-direct');
    }
    await stopActiveCdpCollector();

    const gen = ++cdpLifecycleSeq;
    activeBridgeConfig = {
      adapter: 'cdp-direct',
      roomId: params.roomId,
      headless: params.headless,
      autoStart: params.autoStart,
    };
    explicitlyConfigured = true;

    clearBrowserIngestDiagnostics();
    bridgeStatus.adapter = 'cdp-direct';
    bridgeStatus.endpoint = `https://live.douyin.com/${params.roomId}`;
    bridgeStatus.roomId = params.roomId;
    bridgeStatus.state = 'CONNECTING';
    bridgeStatus.hookMode = 'cdp-ws';
    bridgeStatus.verifiedLiveFrame = false;
    bridgeStatus.wsTapEvents = 0;
    bridgeStatus.lastIngestProcMs = undefined;
    bridgeStatus.lastDouyinWireLagMs = undefined;
    bridgeStatus.blockedMediaCount = 0;
    bridgeStatus.wsRawFrames = 0;
    bridgeStatus.cdpMode = params.headless ? 'headless' : 'visible';
    bridgeStatus.needsVerification = false;
    bridgeStatus.autoStart = params.autoStart;
    bridgeStatus.lastError = undefined;

    const collector = new ZeroVideoCdpCollector({
      roomId: params.roomId,
      headless: params.headless,
      dataDir: cdpProfileDataDir,
      chromePath: options.cdpChromePath,
      giftTracker: ingestGiftTracker,
      connectorFactory: options.cdpConnectorFactory,
      callbacks: {
        onEvents: (events, procMs) => {
          if (gen !== cdpLifecycleSeq || activeCdpCollector !== collector) return;
          const now = Date.now();
          let uniqueEvents = 0;
          let accepted = 0;
          for (const ev of events) {
            if (!claimIngestMsgId(ev, now)) {
              continue;
            }
            uniqueEvents += 1;
            if (session.handleLiveEvent(ev, now)) {
              accepted += 1;
            }
          }
          bridgeStatus.lastIngestProcMs = round2(procMs);
          if (uniqueEvents > 0) {
            bridgeStatus.wsTapEvents = (bridgeStatus.wsTapEvents ?? 0) + uniqueEvents;
            recordBridgeEvents(uniqueEvents, now);
          }
          if (accepted > 0) {
            scheduleImmediateSnapshotBroadcast(now);
          }
          scheduleCdpStatusBroadcast(now, false);
        },
        onStatus: (status) => {
          if (gen !== cdpLifecycleSeq || activeCdpCollector !== collector) return;
          const importantChange =
            bridgeStatus.state !== status.state ||
            bridgeStatus.needsVerification !== status.needsVerification ||
            bridgeStatus.lastError !== status.lastError ||
            bridgeStatus.verifiedLiveFrame !== status.verifiedLiveFrame ||
            bridgeStatus.cdpMode !== status.cdpMode ||
            status.blockedMediaCount <= 3 ||
            status.wsRawFrames <= 3;

          bridgeStatus.state = status.state;
          bridgeStatus.roomId = status.roomId;
          bridgeStatus.cdpMode = status.cdpMode;
          bridgeStatus.blockedMediaCount = status.blockedMediaCount;
          bridgeStatus.wsRawFrames = status.wsRawFrames;
          bridgeStatus.verifiedLiveFrame = status.verifiedLiveFrame;
          bridgeStatus.needsVerification = status.needsVerification;
          bridgeStatus.hookMode = 'cdp-ws';
          bridgeStatus.lastError = status.lastError;
          if (status.lastProcMs !== undefined) {
            bridgeStatus.lastIngestProcMs = round2(status.lastProcMs);
          }
          if (status.lastDouyinWireLagMs !== undefined) {
            bridgeStatus.lastDouyinWireLagMs = Math.round(status.lastDouyinWireLagMs);
          }
          bumpBridgeStateVersion();
          scheduleCdpStatusBroadcast(Date.now(), importantChange);
        },
      },
    });

    activeCdpCollector = collector;
    broadcastBridgeStatus();

    try {
      await collector.start();
    } catch (err) {
      if (gen !== cdpLifecycleSeq) {
        await collector.stop();
        return;
      }
      activeCdpCollector = null;
      bridgeStatus.state = 'ERROR';
      bridgeStatus.verifiedLiveFrame = false;
      bridgeStatus.lastError =
        err instanceof Error ? err.message : '启动内置无视频直抓失败';
      broadcastBridgeStatus();
      throw err;
    }

    if (gen !== cdpLifecycleSeq) {
      await collector.stop();
    }
  }

  function broadcastEncodedToUi(encoded: string): void {
    if (stageClients.size === 0 && consoleClients.size === 0) return;
    for (const ws of stageClients) {
      safeWsSend(ws, encoded);
    }
    for (const ws of consoleClients) {
      safeWsSend(ws, encoded);
    }
  }

  function broadcastToUi(msg: ServerToClientMessage): void {
    if (stageClients.size === 0 && consoleClients.size === 0) return;
    broadcastEncodedToUi(JSON.stringify(msg));
  }

  function buildAndCacheSnapshot(now = Date.now()): CachedSnapshotEntry {
    const snapshot = session.getSnapshot(simulator.getConfig(), getBridgeStatus(now), now);
    const encoded = JSON.stringify({ type: 'state:snapshot', payload: snapshot });
    const apiEncoded = JSON.stringify({ ok: true, data: snapshot });
    const entry: CachedSnapshotEntry = {
      encoded,
      apiEncoded,
      snapshot,
      at: now,
      sessionVersion: session.stateVersion,
      bridgeVersion: bridgeStateVersion,
    };
    lastEncodedSnapshot = entry;
    return entry;
  }

  function getOrBuildCachedSnapshot(now = Date.now()): CachedSnapshotEntry {
    if (
      lastEncodedSnapshot &&
      now >= lastEncodedSnapshot.at &&
      now - lastEncodedSnapshot.at < SNAPSHOT_CACHE_TTL_MS &&
      lastEncodedSnapshot.sessionVersion === session.stateVersion &&
      lastEncodedSnapshot.bridgeVersion === bridgeStateVersion
    ) {
      return lastEncodedSnapshot;
    }
    return buildAndCacheSnapshot(now);
  }

  function broadcastToConsole(msg: ServerToClientMessage): void {
    if (consoleClients.size === 0) return;
    const encoded = JSON.stringify(msg);
    for (const ws of consoleClients) {
      safeWsSend(ws, encoded);
    }
  }

  function broadcastBridgeStatus(now = Date.now()): void {
    bumpBridgeStateVersion();
    broadcastToUi({ type: 'bridge:status', payload: getBridgeStatus(now) });
  }

  // Coalescing <= 10Hz console:event_log throttler (keeps exact wire format, prevents WS flood under surges)
  let consoleLogSentTimestamps: number[] = [];
  const pendingConsoleLogs: LiveEvent[] = [];
  let consoleLogTimer: NodeJS.Timeout | undefined;

  function pruneConsoleLogRate(now: number): void {
    const cutoff = now - 1000;
    while (consoleLogSentTimestamps.length > 0 && consoleLogSentTimestamps[0] <= cutoff) {
      consoleLogSentTimestamps.shift();
    }
  }

  function flushConsoleLogQueue(now = Date.now()): void {
    if (consoleClients.size === 0) {
      pendingConsoleLogs.length = 0;
      if (consoleLogTimer) {
        clearInterval(consoleLogTimer);
        consoleLogTimer = undefined;
      }
      return;
    }

    pruneConsoleLogRate(now);
    while (
      pendingConsoleLogs.length > 0 &&
      consoleLogSentTimestamps.length < CONSOLE_LOG_MAX_PER_SEC
    ) {
      const nextEv = pendingConsoleLogs.shift()!;
      broadcastToConsole({ type: 'console:event_log', payload: nextEv });
      consoleLogSentTimestamps.push(now);
    }

    if (pendingConsoleLogs.length === 0 && consoleLogTimer) {
      clearInterval(consoleLogTimer);
      consoleLogTimer = undefined;
    }
  }

  function emitConsoleEventLog(event: LiveEvent): void {
    recentEventLog.push(event);
    if (recentEventLog.length > MAX_EVENT_LOG_BUFFER) {
      recentEventLog.shift();
    }
    if (consoleClients.size === 0) return;

    const now = Date.now();
    pruneConsoleLogRate(now);

    if (
      pendingConsoleLogs.length === 0 &&
      consoleLogSentTimestamps.length < CONSOLE_LOG_MAX_PER_SEC
    ) {
      broadcastToConsole({ type: 'console:event_log', payload: event });
      consoleLogSentTimestamps.push(now);
      return;
    }

    if (LOW_PRIORITY_CONSOLE_EVENTS.has(event.type)) {
      // Coalesce rapid ENTER / LIKE / ROOM_STATS console logs so high-priority CHAT/GIFT never starve
      const existingLowIdx = pendingConsoleLogs.findIndex((e) =>
        LOW_PRIORITY_CONSOLE_EVENTS.has(e.type)
      );
      if (existingLowIdx >= 0) {
        pendingConsoleLogs[existingLowIdx] = event;
      } else if (pendingConsoleLogs.length < CONSOLE_LOG_MAX_QUEUE) {
        pendingConsoleLogs.push(event);
      }
    } else {
      if (pendingConsoleLogs.length >= CONSOLE_LOG_MAX_QUEUE) {
        const lowIdx = pendingConsoleLogs.findIndex((e) =>
          LOW_PRIORITY_CONSOLE_EVENTS.has(e.type)
        );
        if (lowIdx >= 0) {
          pendingConsoleLogs.splice(lowIdx, 1);
        } else {
          pendingConsoleLogs.shift();
        }
      }
      pendingConsoleLogs.push(event);
    }

    if (!consoleLogTimer) {
      consoleLogTimer = setInterval(
        () => flushConsoleLogQueue(Date.now()),
        CONSOLE_LOG_FLUSH_INTERVAL_MS
      );
      consoleLogTimer.unref?.();
    }
  }

  const session = new GameSessionManager({
    careerRepo,
    initialStockCode: options.initialStockCode,
    onEffect: (effect: StageEffectEvent) => {
      broadcastToUi({ type: 'stage:effect', payload: effect });
    },
    onEventLog: (event: LiveEvent) => {
      emitConsoleEventLog(event);
    },
    onCareerUpdated: (leaderboard) => {
      careerLeaderboardCache.clear();
      const encoded = JSON.stringify({ type: 'career:leaderboard', payload: leaderboard });
      const apiEncoded = JSON.stringify({ ok: true, data: leaderboard });
      careerLeaderboardCache.set(20, {
        encoded,
        apiEncoded,
        version: careerRepo.dataVersion,
        at: Date.now(),
      });
      broadcastEncodedToUi(encoded);
    },
    onWealthUpdated: (leaderboard) => {
      wealthLeaderboardCache.clear();
      const encoded = JSON.stringify({ type: 'wealth:leaderboard', payload: leaderboard });
      const apiEncoded = JSON.stringify({ ok: true, data: leaderboard });
      wealthLeaderboardCache.set(20, {
        encoded,
        apiEncoded,
        version: careerRepo.dataVersion,
        at: Date.now(),
      });
      broadcastEncodedToUi(encoded);
    },
  });

  const simulator = new CrowdSimulator(session, options.simulatorConfig);
  if (simulator.getConfig().enabled) {
    simulator.bootstrap(Date.now());
  }

  /* ==========================================================================
   * Express REST API & Optional Static SPA Hosting
   * ========================================================================== */
  const app = express();
  app.use(
    cors({
      origin: '*',
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    })
  );
  app.use(
    express.json({
      limit: '1mb',
      reviver: safeLargeIntJsonReviver as unknown as (key: string, value: unknown) => unknown,
    })
  );

  // Explicit CORS preflight & headers for local Chrome Tampermonkey GM_xmlhttpRequest / webhooks
  app.options('/api/bridge/ingest', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.sendStatus(204);
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    ok(res, {
      status: 'ok',
      roundId: session.currentRoundId,
      phase: session.currentPhase,
      traders: session.traderCount,
    });
  });

  app.get('/api/perf', (_req: Request, res: Response) => {
    ok(res, getPerfStats());
  });

  app.get('/api/state', (_req: Request, res: Response) => {
    const cached = getOrBuildCachedSnapshot(Date.now());
    res.status(200).type('application/json').send(cached.apiEncoded);
  });

  app.get('/api/stocks', (_req: Request, res: Response) => {
    ok(res, STOCK_CATALOG);
  });

  app.get('/api/events/templates', (_req: Request, res: Response) => {
    ok(res, getHarmonizedMarketEventTemplates());
  });

  app.get('/api/gifts', (_req: Request, res: Response) => {
    ok(res, KNOWN_DOUYIN_GIFTS);
  });

  app.get('/api/patterns', (_req: Request, res: Response) => {
    ok(res, getHarmonizedPatternCatalog());
  });

  app.get('/api/bgm/list', async (_req: Request, res: Response) => {
    try {
      if (workerPool.isActive()) {
        const catalog = await bgmCatalog.getCatalogAsync(async (bgmDir, maxDepth, now) => {
          try {
            const scanned = await workerPool.run('SCAN_BGM_DIR', { bgmDir, maxDepth, now });
            return {
              tracks: scanned.tracks,
              directory: scanned.directory,
              scannedAt: scanned.scannedAt,
            };
          } catch {
            return bgmCatalog.refresh(now);
          }
        });
        ok(res, catalog);
        return;
      }
      ok(res, bgmCatalog.getCatalog());
    } catch {
      ok(res, bgmCatalog.getCatalog());
    }
  });

  app.post('/api/host/bgm', (req: Request, res: Response) => {
    const rawBody = req.body as Record<string, unknown> | null | undefined;
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      fail(res, 'Request body must be a JSON object', 400);
      return;
    }

    const rawAction = rawBody.action;
    if (
      typeof rawAction !== 'string' ||
      !ALLOWED_HOST_BGM_ACTIONS.has(rawAction as BgmHostAction)
    ) {
      fail(res, 'action must be one of TRIGGER_UP, TRIGGER_DOWN, or STOP', 400);
      return;
    }
    const action = rawAction as BgmHostAction;

    let trackId: string | undefined;
    if (rawBody.trackId !== undefined) {
      if (
        typeof rawBody.trackId !== 'string' ||
        rawBody.trackId.length > 256 ||
        CONTROL_CHAR_RE.test(rawBody.trackId)
      ) {
        fail(res, 'trackId must be a valid string (<= 256 chars)', 400);
        return;
      }
      const trimmedTrackId = rawBody.trackId.trim();
      if (trimmedTrackId.length > 0) {
        trackId = trimmedTrackId;
      }
    }

    let reason: string | undefined;
    if (rawBody.reason !== undefined) {
      if (typeof rawBody.reason !== 'string' || rawBody.reason.length > 160) {
        fail(res, 'reason must be a string (<= 160 chars)', 400);
        return;
      }
      const cleanedReason = rawBody.reason.replace(/[\u0000-\u001F\u007F]/g, '').trim();
      if (cleanedReason.length > 0) {
        reason = cleanedReason;
      }
    }

    const now = Date.now();
    const catalog = bgmCatalog.getCatalog(now);
    const matchedTrack = trackId
      ? catalog.tracks.find((t) => t.id === trackId || t.filename === trackId)
      : undefined;

    const safeReason =
      reason && !containsForbiddenStageText(reason) ? reason : undefined;
    const safeTrackName =
      matchedTrack && !containsForbiddenStageText(matchedTrack.name)
        ? matchedTrack.name
        : undefined;

    let title: string;
    let subtitle: string;
    if (action === 'TRIGGER_UP') {
      title = '🎵 上冲狂飙战歌';
      subtitle =
        safeReason ?? (safeTrackName ? `红方上冲 · ${safeTrackName}` : '导播触发上冲高燃BGM');
    } else if (action === 'TRIGGER_DOWN') {
      title = '🎵 下压突袭战歌';
      subtitle =
        safeReason ?? (safeTrackName ? `绿方下压 · ${safeTrackName}` : '导播触发下压高燃BGM');
    } else {
      title = '🔇 战歌淡出停止';
      subtitle = safeReason ?? '导播手动停止BGM';
    }

    const effect: StageEffectEvent = {
      id: `bgm_${now}_${++bgmEffectSeq}`,
      type: 'BGM_TRIGGER',
      timestamp: now,
      title,
      subtitle,
      side: action === 'TRIGGER_DOWN' ? 'SHORT' : 'LONG',
      severity: action === 'STOP' ? 'INFO' : 'HIGH',
      meta: {
        bgmAction: action,
        ...(trackId !== undefined ? { trackId } : {}),
        ...(safeReason !== undefined ? { reason: safeReason } : {}),
      },
    };

    broadcastToUi({ type: 'stage:effect', payload: effect });
    ok(res, { action, tracksCount: catalog.tracks.length });
  });

  app.get('/api/leaderboard/career', (req: Request, res: Response) => {
    const limit = normalizeLeaderboardLimit(req.query.limit ?? 20, 20);
    const cached = getCachedCareerLeaderboard(limit, Date.now());
    res.status(200).type('application/json').send(cached.apiEncoded);
  });

  app.get('/api/leaderboard/wealth', (req: Request, res: Response) => {
    const limit = normalizeLeaderboardLimit(req.query.limit ?? 20, 20);
    const cached = getCachedWealthLeaderboard(limit, Date.now());
    res.status(200).type('application/json').send(cached.apiEncoded);
  });

  app.get('/api/rounds/history', (req: Request, res: Response) => {
    const rawLimit = Number(req.query.limit ?? 15);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 15;
    ok(res, careerRepo.getRecentRounds(limit));
  });

  app.post('/api/host/pattern', (req: Request, res: Response) => {
    try {
      const body = req.body as HostPatternTriggerRequest;
      if (!body || !body.patternId) {
        fail(res, 'patternId is required');
        return;
      }
      const nextPattern = session.triggerPattern(body.patternId);
      broadcastSnapshotNow();
      ok(res, nextPattern);
    } catch (err) {
      fail(res, err instanceof Error ? err.message : 'Failed to trigger technical pattern');
    }
  });

  app.post('/api/host/rules', (req: Request, res: Response) => {
    try {
      const rawBody = req.body as unknown;
      if (
        rawBody !== undefined &&
        (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody))
      ) {
        fail(res, 'Rules update payload must be a JSON object', 400);
        return;
      }
      const body = (rawBody ?? {}) as HostRulesUpdateRequest;
      if (
        body.requireFollowToTrade !== undefined &&
        typeof body.requireFollowToTrade !== 'boolean'
      ) {
        fail(res, 'requireFollowToTrade must be a boolean', 400);
        return;
      }
      if (
        body.cooldownSeconds !== undefined &&
        (typeof body.cooldownSeconds !== 'number' || !Number.isFinite(body.cooldownSeconds))
      ) {
        fail(res, 'cooldownSeconds must be a finite number', 400);
        return;
      }
      if (body.autoReplyEnabled !== undefined && typeof body.autoReplyEnabled !== 'boolean') {
        fail(res, 'autoReplyEnabled must be a boolean', 400);
        return;
      }
      const updated = session.updateRules(body);
      broadcastSnapshotNow();
      ok(res, updated);
    } catch (err) {
      fail(res, err instanceof Error ? err.message : 'Failed to update host rules');
    }
  });

  app.post('/api/host/event', (req: Request, res: Response) => {
    try {
      const body = req.body as HostTriggerEventRequest;
      const activeEvent = session.triggerHostEvent(body);
      broadcastSnapshotNow();
      ok(res, activeEvent);
    } catch (err) {
      fail(res, err instanceof Error ? err.message : 'Failed to trigger event');
    }
  });

  app.post('/api/host/nudge', (req: Request, res: Response) => {
    try {
      const body = req.body as HostNudgeOrSpectacleRequest;
      if (body && typeof body === 'object' && !Array.isArray(body) && body.action !== undefined) {
        if (!isHostSpectacleAction(body.action)) {
          fail(res, 'action must be one of NEEDLE_UP, NEEDLE_DOWN, BREAK_HIGH, BREAK_LOW, REPLAY_INTRO, SURGE_ZOOM_UP, or SURGE_ZOOM_DOWN', 400);
          return;
        }
        const result = session.triggerSpectacle(body.action);
        broadcastSnapshotNow();
        ok(res, result);
        return;
      }
      const signals = session.nudgePrice(body);
      broadcastSnapshotNow();
      ok(res, {
        currentPrice: session.marketEngine.currentPrice,
        changePct: session.marketEngine.changePct,
        limitStatus: session.marketEngine.limitStatus,
        signals,
      });
    } catch (err) {
      fail(res, err instanceof Error ? err.message : 'Failed to nudge price');
    }
  });

  app.post('/api/host/spectacle', (req: Request, res: Response) => {
    try {
      const rawBody = req.body as Record<string, unknown> | null | undefined;
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        fail(res, 'Request body must be a JSON object', 400);
        return;
      }
      if (!isHostSpectacleAction(rawBody.action)) {
        fail(res, 'action must be one of NEEDLE_UP, NEEDLE_DOWN, BREAK_HIGH, BREAK_LOW, REPLAY_INTRO, SURGE_ZOOM_UP, or SURGE_ZOOM_DOWN', 400);
        return;
      }
      const result = session.triggerSpectacle(rawBody.action);
      broadcastSnapshotNow();
      ok(res, result);
    } catch (err) {
      fail(res, err instanceof Error ? err.message : 'Failed to trigger host spectacle');
    }
  });

  const handleHostRoundControl = (req: Request, res: Response): void => {
    try {
      const body = req.body as HostRoundControlRequest;
      if (!body || !body.action) {
        fail(res, 'action is required');
        return;
      }

      if (body.action === 'GO_LIVE_CLEAN') {
        const now = Date.now();
        simulator.updateConfig({ enabled: false });
        simulator.resetBots();
        const includeHostTestUsers = body.includeHostTestUsers !== false;
        const result = session.goLiveClean(
          { includeHostTestUsers, stockCode: body.stockCode },
          now
        );
        bumpBridgeStateVersion();
        const entry = buildAndCacheSnapshot(now);
        broadcastEncodedToUi(entry.encoded);
        ok(res, {
          roundId: result.roundId,
          phase: session.currentPhase,
          paused: session.isPaused,
          stock: session.marketEngine.stock,
          purgedBots: result.purgedBots,
          purgedTestUsers: result.purgedTestUsers,
          snapshot: entry.snapshot,
        });
        return;
      }

      if (body.action === 'RESET_SEASON') {
        session.controlRound(body);
        simulator.resetBots();
        session.purgeSimulatedTraders({ includeHostTestUsers: false });
        if (simulator.getConfig().enabled) {
          simulator.bootstrap(Date.now());
        }
        broadcastSnapshotNow();
        ok(res, {
          roundId: session.currentRoundId,
          phase: session.currentPhase,
          paused: session.isPaused,
          stock: session.marketEngine.stock,
        });
        return;
      }

      session.controlRound(body);
      broadcastSnapshotNow();
      ok(res, {
        roundId: session.currentRoundId,
        phase: session.currentPhase,
        paused: session.isPaused,
        stock: session.marketEngine.stock,
      });
    } catch (err) {
      fail(res, err instanceof Error ? err.message : 'Failed to control round');
    }
  };

  app.post('/api/host/round', handleHostRoundControl);
  app.post('/api/host/control', handleHostRoundControl);

  app.post('/api/host/simulator', (req: Request, res: Response) => {
    try {
      const patch = (req.body ?? {}) as HostSimulatorUpdateRequest;
      if (patch.clearBots !== undefined && typeof patch.clearBots !== 'boolean') {
        fail(res, 'clearBots must be a boolean', 400);
        return;
      }
      if (
        patch.includeHostTestUsers !== undefined &&
        typeof patch.includeHostTestUsers !== 'boolean'
      ) {
        fail(res, 'includeHostTestUsers must be a boolean', 400);
        return;
      }

      const updated = simulator.updateConfig(patch);
      let purgedBots = 0;
      let purgedTestUsers = 0;

      if (!updated.enabled) {
        simulator.resetBots();
        if (patch.clearBots !== false) {
          const purged = session.purgeSimulatedTraders({
            includeHostTestUsers: Boolean(patch.includeHostTestUsers),
          });
          purgedBots = purged.purgedBots;
          purgedTestUsers = purged.purgedTestUsers;
        }
      } else if (patch.clearBots === true) {
        simulator.resetBots();
        const purged = session.purgeSimulatedTraders({
          includeHostTestUsers: Boolean(patch.includeHostTestUsers),
        });
        purgedBots = purged.purgedBots;
        purgedTestUsers = purged.purgedTestUsers;
        simulator.bootstrap(Date.now());
      } else {
        const syncRes = simulator.syncBotsToTargetCount(Date.now());
        purgedBots += syncRes.removed;
      }

      bumpBridgeStateVersion();
      broadcastSnapshotNow();
      ok(res, { ...updated, purgedBots, purgedTestUsers });
    } catch (err) {
      fail(res, err instanceof Error ? err.message : 'Failed to update simulator');
    }
  });

  app.post('/api/host/inject', (req: Request, res: Response) => {
    try {
      const body = req.body as HostInjectActionRequest;
      if (!body || !body.kind) {
        fail(res, 'kind is required');
        return;
      }
      const accepted = session.injectHostAction(body);
      if (accepted) {
        scheduleImmediateSnapshotBroadcast(Date.now());
      } else {
        broadcastSnapshotNow();
      }
      ok(res, { accepted });
    } catch (err) {
      fail(res, err instanceof Error ? err.message : 'Failed to inject action');
    }
  });

  app.get('/api/host/wallets', (req: Request, res: Response) => {
    const rawQ = typeof req.query.q === 'string' ? req.query.q : undefined;
    const query =
      rawQ !== undefined
        ? rawQ.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 128)
        : undefined;
    let limit: number | undefined;
    if (typeof req.query.limit === 'string' && req.query.limit.trim() !== '') {
      const parsed = Number(req.query.limit);
      if (Number.isFinite(parsed)) {
        limit = parsed;
      }
    }
    const wallets = session.listLocalWallets({ query, limit });
    const totalCount = careerRepo.getWalletCount();
    ok(res, { wallets, totalCount });
  });

  app.post('/api/host/wallets/adjust', (req: Request, res: Response) => {
    const rawBody = req.body as Record<string, unknown> | null | undefined;
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      fail(res, 'Request body must be a JSON object', 400);
      return;
    }

    if (
      typeof rawBody.canonicalId !== 'string' ||
      rawBody.canonicalId.length > 256 ||
      CONTROL_CHAR_RE.test(rawBody.canonicalId)
    ) {
      fail(res, 'canonicalId must be a valid non-empty string (<= 256 chars)', 400);
      return;
    }
    const canonicalId = rawBody.canonicalId.trim();
    if (!canonicalId) {
      fail(res, 'canonicalId must be a non-empty string', 400);
      return;
    }

    if (rawBody.mode !== 'SET' && rawBody.mode !== 'DELTA') {
      fail(res, 'mode must be SET or DELTA', 400);
      return;
    }
    const mode = rawBody.mode;

    if (typeof rawBody.amount !== 'number' || !Number.isFinite(rawBody.amount)) {
      fail(res, 'amount must be a finite number', 400);
      return;
    }
    const amount = rawBody.amount;

    let reason: string | undefined;
    if (rawBody.reason !== undefined) {
      if (typeof rawBody.reason !== 'string' || rawBody.reason.length > 160) {
        fail(res, 'reason must be a string (<= 160 chars)', 400);
        return;
      }
      const cleanedReason = rawBody.reason.replace(/[\u0000-\u001F\u007F]/g, '').trim();
      if (cleanedReason.length > 0) {
        reason = cleanedReason;
      }
    }

    try {
      const result = session.adjustViewerPermanentScore({
        canonicalId,
        mode,
        amount,
        reason,
      });
      // session.adjustViewerPermanentScore fires onCareerUpdated & onWealthUpdated which clear
      // leaderboard caches and broadcast fresh career:leaderboard + wealth:leaderboard frames.
      broadcastSnapshotNow();
      const wallet = session.enrichWalletRecord(result.record);
      ok(res, {
        wallet,
        previousBalance: result.previousBalance,
        delta: result.delta,
        syncedLiveTrader: result.syncedLiveTrader,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'WALLET_NOT_FOUND') {
        fail(res, 'Wallet not found', 404);
        return;
      }
      fail(res, err instanceof Error ? err.message : 'Failed to adjust wallet balance', 400);
    }
  });

  app.get('/api/bridge/status', (_req: Request, res: Response) => {
    ok(res, getBridgeStatus());
  });

  app.get('/api/bridge/cdp/config', (_req: Request, res: Response) => {
    if (cdpConfigPersistDir) {
      persistedCdpConfig = loadCdpCollectorConfig(cdpConfigPersistDir);
    }
    const chromePath = options.cdpChromePath ?? discoverChromeBinary();
    ok(res, {
      roomId: persistedCdpConfig.roomId,
      autoStart: persistedCdpConfig.autoStart,
      chromeAvailable: Boolean(chromePath),
      chromePath,
    });
  });

  const handleServeUserscript = (req: Request, res: Response): void => {
    const userscriptPath =
      options.userscriptPath ??
      path.resolve(__dirname, '../../bridge/userscript/douyin-livestock-bridge.user.js');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (!fs.existsSync(userscriptPath)) {
      fail(res, 'Userscript file not found', 404);
      return;
    }
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.download === '1') {
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="douyin-livestock-bridge.user.js"'
      );
    }
    res.sendFile(userscriptPath, { cacheControl: false });
  };

  app.get('/api/bridge/userscript', handleServeUserscript);
  app.get('/api/bridge/userscript.user.js', handleServeUserscript);
  app.get('/api/bridge/douyin-livestock-bridge.user.js', handleServeUserscript);
  app.get('/douyin-livestock-bridge.user.js', handleServeUserscript);

  const handleBridgeConfigure = async (req: Request, res: Response): Promise<void> => {
    try {
      const rawBody = req.body as Record<string, unknown> | null | undefined;
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        fail(res, 'Request body must be a JSON object', 400);
        return;
      }

      const rawAdapter = rawBody.adapter ?? rawBody.mode;
      if (
        typeof rawAdapter !== 'string' ||
        !ALLOWED_BRIDGE_ADAPTERS.has(rawAdapter as BridgeAdapterConfig['adapter'])
      ) {
        fail(
          res,
          `Unsupported bridge adapter: ${String(rawAdapter)} (allowed: simulator, douyin-barrage-grab, dycast, dyhub, douyin-live-go, browser-ingest, cdp-direct)`,
          400
        );
        return;
      }
      const adapter = rawAdapter as BridgeAdapterConfig['adapter'];

      if (rawBody.roomId !== undefined && typeof rawBody.roomId !== 'string') {
        fail(res, 'roomId must be a string', 400);
        return;
      }
      if (rawBody.authToken !== undefined && typeof rawBody.authToken !== 'string') {
        fail(res, 'authToken must be a string', 400);
        return;
      }
      if (rawBody.autoReconnect !== undefined && typeof rawBody.autoReconnect !== 'boolean') {
        fail(res, 'autoReconnect must be a boolean', 400);
        return;
      }
      if (rawBody.headless !== undefined && typeof rawBody.headless !== 'boolean') {
        fail(res, 'headless must be a boolean', 400);
        return;
      }
      if (rawBody.autoStart !== undefined && typeof rawBody.autoStart !== 'boolean') {
        fail(res, 'autoStart must be a boolean', 400);
        return;
      }

      if (adapter === 'cdp-direct') {
        const trimmedRoomId =
          typeof rawBody.roomId === 'string' ? rawBody.roomId.trim() : '';
        const roomCheck = validateDouyinRoomId(trimmedRoomId);
        if (!roomCheck.ok) {
          fail(res, roomCheck.error, 400);
          return;
        }

        const headless = rawBody.headless !== undefined ? rawBody.headless : true;
        const autoStart =
          rawBody.autoStart !== undefined ? rawBody.autoStart : persistedCdpConfig.autoStart;

        if (cdpConfigPersistDir) {
          persistedCdpConfig = saveCdpCollectorConfig(cdpConfigPersistDir, {
            roomId: roomCheck.roomId,
            autoStart,
          });
        } else {
          persistedCdpConfig = {
            roomId: roomCheck.roomId,
            autoStart,
            updatedAt: Date.now(),
          };
        }

        try {
          await startCdpDirectCollector({
            roomId: roomCheck.roomId,
            headless,
            autoStart,
          });
        } catch (err) {
          fail(
            res,
            err instanceof Error ? err.message : '启动内置无视频直抓失败',
            500
          );
          return;
        }

        broadcastBridgeStatus();
        broadcastSnapshotNow();
        ok(res, getBridgeStatus());
        return;
      }

      let validatedWsUrl: string | undefined;
      if (rawBody.wsUrl !== undefined) {
        if (typeof rawBody.wsUrl !== 'string') {
          fail(res, 'wsUrl must be a string', 400);
          return;
        }
        const trimmedUrl = rawBody.wsUrl.trim();
        if (trimmedUrl.length > 0 || !SERVER_MANAGED_ADAPTERS.has(adapter)) {
          const urlCheck = validateBridgeWsUrl(trimmedUrl);
          if (!urlCheck.ok) {
            fail(res, urlCheck.error, 400);
            return;
          }
          validatedWsUrl = urlCheck.url;
        }
      }

      await stopActiveCdpCollector();
      clearCdpDiagnostics();

      const config: BridgeAdapterConfig = {
        adapter,
        wsUrl: validatedWsUrl,
        roomId: typeof rawBody.roomId === 'string' ? rawBody.roomId.trim() || undefined : undefined,
        authToken: typeof rawBody.authToken === 'string' ? rawBody.authToken : undefined,
        autoReconnect: typeof rawBody.autoReconnect === 'boolean' ? rawBody.autoReconnect : undefined,
      };

      activeBridgeConfig = config;
      explicitlyConfigured = true;

      if (config.adapter === 'simulator') {
        for (const ws of bridgeClients) {
          sendJson(ws, { type: 'bridge:stop' });
        }
        simulator.updateConfig({ enabled: true });
        if (simulator.getBotCount() === 0) {
          simulator.bootstrap(Date.now());
        }
        clearBrowserIngestDiagnostics();
        bridgeStatus.adapter = 'simulator';
        bridgeStatus.state = 'CONNECTED';
        bridgeStatus.endpoint = 'built-in';
        bridgeStatus.roomId = undefined;
        bridgeStatus.lastError = undefined;
      } else if (config.adapter === 'dycast') {
        for (const ws of bridgeClients) {
          sendJson(ws, { type: 'bridge:stop' });
        }
        clearBrowserIngestDiagnostics();
        bridgeStatus.adapter = 'dycast';
        bridgeStatus.endpoint = '/ws/bridge/dycast';
        bridgeStatus.roomId = config.roomId;
        bridgeStatus.state = dycastClients.size > 0 ? 'CONNECTED' : 'CONNECTING';
        bridgeStatus.lastError = undefined;
      } else if (config.adapter === 'browser-ingest') {
        for (const ws of bridgeClients) {
          sendJson(ws, { type: 'bridge:stop' });
        }
        bridgeStatus.adapter = 'browser-ingest';
        bridgeStatus.endpoint = '/api/bridge/ingest';
        bridgeStatus.roomId = config.roomId;
        bridgeStatus.state = 'CONNECTING';
        bridgeStatus.verifiedLiveFrame = false;
        bridgeStatus.lastHeartbeatAt = undefined;
        bridgeStatus.domObservers = undefined;
        bridgeStatus.hookMode = undefined;
        bridgeStatus.wsTapEvents = 0;
        bridgeStatus.lastIngestProcMs = undefined;
        bridgeStatus.lastError = '等待 Chrome 油猴心跳或首条真机事件…';
      } else {
        clearBrowserIngestDiagnostics();
        bridgeStatus.adapter = config.adapter;
        bridgeStatus.endpoint = config.wsUrl;
        bridgeStatus.roomId = config.roomId;

        if (bridgeClients.size > 0) {
          bridgeStatus.state = 'CONNECTING';
          bridgeStatus.lastError = undefined;
          for (const ws of bridgeClients) {
            sendJson(ws, { type: 'bridge:configure', config });
          }
        } else {
          bridgeStatus.state = 'DISCONNECTED';
          bridgeStatus.lastError =
            '未检测到本地 @livestock/bridge 守护进程连接，请运行 npm run dev:bridge';
        }
      }

      broadcastBridgeStatus();
      broadcastSnapshotNow();
      ok(res, getBridgeStatus());
    } catch (err) {
      if (!res.headersSent) {
        fail(res, err instanceof Error ? err.message : 'Failed to configure bridge', 500);
      }
    }
  };

  app.post('/api/bridge/configure', (req, res) => {
    void handleBridgeConfigure(req, res);
  });
  app.post('/api/bridge/connect', (req, res) => {
    void handleBridgeConfigure(req, res);
  });

  const handleBridgeStop = async (_req: Request, res: Response): Promise<void> => {
    try {
      await stopActiveCdpCollector();
      activeBridgeConfig = null;
      explicitlyConfigured = true;
      for (const ws of bridgeClients) {
        sendJson(ws, { type: 'bridge:stop' });
      }
      for (const ws of dycastClients) {
        ws.close(1000, 'Stopped by host console');
      }
      clearBrowserIngestDiagnostics();
      clearCdpDiagnostics();
      bridgeStatus.verifiedLiveFrame = false;
      bridgeStatus.state = 'DISCONNECTED';
      bridgeStatus.lastError = undefined;
      broadcastBridgeStatus();
      broadcastSnapshotNow();
      ok(res, getBridgeStatus());
    } catch (err) {
      if (!res.headersSent) {
        fail(res, err instanceof Error ? err.message : 'Failed to stop bridge', 500);
      }
    }
  };

  app.post('/api/bridge/stop', (req, res) => {
    void handleBridgeStop(req, res);
  });
  app.post('/api/bridge/disconnect', (req, res) => {
    void handleBridgeStop(req, res);
  });

  app.post('/api/bridge/ingest', async (req: Request, res: Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    try {
      const ingestStart = performance.now();
      const body = req.body as unknown;
      const rawBatch = Array.isArray(body)
        ? body
        : body &&
            typeof body === 'object' &&
            Array.isArray((body as { events?: unknown }).events)
          ? (body as { events: unknown[] }).events
          : null;

      if (rawBatch && rawBatch.length > MAX_INGEST_BATCH) {
        fail(
          res,
          `Ingest batch size ${rawBatch.length} exceeds MAX_INGEST_BATCH (${MAX_INGEST_BATCH})`,
          400
        );
        return;
      }

      const now = Date.now();
      const rawContentLen = Number(req.headers['content-length'] ?? 0);
      const isLargeBurst =
        (rawBatch !== null && rawBatch.length >= WORKER_INGEST_MIN_ITEMS) ||
        (Number.isFinite(rawContentLen) && rawContentLen >= WORKER_INGEST_MIN_BYTES);

      let heartbeats: ParsedBrowserHeartbeat[];
      let events: LiveEvent[];
      const ingestStats: ParseHttpIngestStats = { wsTapEvents: 0 };

      if (
        workerPool.isActive() &&
        isLargeBurst &&
        !hasStatefulBrowserGiftCombo(body, rawBatch)
      ) {
        try {
          const parsed = await workerPool.run('PARSE_INGEST_BATCH', { body, now });
          if (!parsed.ok) {
            fail(res, parsed.error ?? 'Failed to ingest events', parsed.statusCode ?? 400);
            return;
          }
          heartbeats = parsed.heartbeats;
          events = parsed.events;
        } catch {
          // Graceful inline fallback if worker pool is busy/closing
          heartbeats = extractBrowserIngestHeartbeats(body, now);
          events = parseHttpIngestBody(body, ingestGiftTracker, now, ingestStats);
        }
      } else {
        heartbeats = extractBrowserIngestHeartbeats(body, now);
        events = parseHttpIngestBody(body, ingestGiftTracker, now, ingestStats);
      }

      let statusUpdated = false;
      if (heartbeats.length > 0) {
        const latestHb = heartbeats[heartbeats.length - 1];
        if (
          bridgeStatus.adapter === 'simulator' ||
          bridgeStatus.adapter === 'browser-ingest' ||
          bridgeStatus.state === 'DISCONNECTED'
        ) {
          activeBridgeConfig = {
            adapter: 'browser-ingest',
            roomId: latestHb.roomId ?? bridgeStatus.roomId,
          };
          explicitlyConfigured = true;
          bridgeStatus.adapter = 'browser-ingest';
          bridgeStatus.endpoint = '/api/bridge/ingest';
          if (latestHb.roomId) {
            bridgeStatus.roomId = latestHb.roomId;
          }
          bridgeStatus.lastHeartbeatAt = now;
          bridgeStatus.domObservers = latestHb.domObservers;
          bridgeStatus.hookMode = latestHb.hookMode;

          const hookReady = isBridgeHookReady(latestHb.hookMode, latestHb.domObservers);
          if (hookReady) {
            bridgeStatus.state = 'CONNECTED';
            bridgeStatus.verifiedLiveFrame = true;
            bridgeStatus.lastError = undefined;
          } else {
            const hasRecentRealEvent =
              bridgeStatus.lastEventAt !== undefined &&
              now - bridgeStatus.lastEventAt <= BROWSER_INGEST_HEARTBEAT_TIMEOUT_MS;
            if (!hasRecentRealEvent) {
              bridgeStatus.state = 'CONNECTING';
              bridgeStatus.verifiedLiveFrame = false;
              bridgeStatus.lastError =
                '油猴已响应但未挂载抖音直播间弹幕容器，请打开抖音直播间页面';
            }
          }
          statusUpdated = true;
        }
      }

      let uniqueEvents = 0;
      let accepted = 0;
      for (const ev of events) {
        if (!claimIngestMsgId(ev, now)) {
          continue;
        }
        uniqueEvents += 1;
        if (session.handleLiveEvent(ev, now)) {
          accepted += 1;
        }
      }

      const procMs = round2(performance.now() - ingestStart);
      bridgeStatus.lastIngestProcMs = procMs;

      if (ingestStats.wsTapEvents > 0) {
        bridgeStatus.wsTapEvents = (bridgeStatus.wsTapEvents ?? 0) + ingestStats.wsTapEvents;
        if (!bridgeStatus.hookMode || bridgeStatus.hookMode === 'none') {
          bridgeStatus.hookMode = 'ws';
        }
        statusUpdated = true;
      }

      if (events.length > 0) {
        if (uniqueEvents > 0) {
          recordBridgeEvents(uniqueEvents, now);
        }
        if (
          bridgeStatus.adapter === 'simulator' ||
          bridgeStatus.adapter === 'browser-ingest' ||
          bridgeStatus.state === 'DISCONNECTED'
        ) {
          activeBridgeConfig = { adapter: 'browser-ingest', roomId: bridgeStatus.roomId };
          explicitlyConfigured = true;
          bridgeStatus.adapter = 'browser-ingest';
          bridgeStatus.endpoint = '/api/bridge/ingest';
          bridgeStatus.state = 'CONNECTED';
          bridgeStatus.verifiedLiveFrame = true;
          bridgeStatus.lastError = undefined;
        }
        statusUpdated = true;
      }

      if (statusUpdated) {
        broadcastBridgeStatus(now);
      }

      if (accepted > 0) {
        scheduleImmediateSnapshotBroadcast(now);
      }

      ok(res, {
        received: events.length,
        accepted,
        heartbeats: heartbeats.length,
        wsTapEvents: ingestStats.wsTapEvents,
        procMs,
      });
    } catch (err) {
      fail(res, err instanceof Error ? err.message : 'Failed to ingest events', 400);
    }
  });

  // Return clean JSON 404 for unknown /api/* routes (never HTML)
  app.use('/api', (_req: Request, res: Response) => {
    fail(res, 'API endpoint not found', 404);
  });

  // Serve audio files safely from bgmDir with Range support and strict traversal protection
  app.use('/bgm', (req: Request, res: Response) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      fail(res, 'Method not allowed', 405);
      return;
    }

    const qIdx = req.url.indexOf('?');
    const rawPath = qIdx >= 0 ? req.url.slice(0, qIdx) : req.url;
    if (!rawPath.startsWith('/') || rawPath === '/') {
      fail(res, 'BGM track not found', 404);
      return;
    }

    const relPath = rawPath.slice(1);
    const resolved = bgmCatalog.resolveFile(relPath);
    if (!resolved) {
      fail(res, 'BGM track not found', 404);
      return;
    }

    res.setHeader('Content-Type', resolved.contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.sendFile(
      path.basename(resolved.absolutePath),
      {
        root: path.dirname(resolved.absolutePath),
        acceptRanges: true,
        cacheControl: false,
        dotfiles: 'deny',
      },
      (err) => {
        if (err && !res.headersSent) {
          fail(res, 'BGM track not found', 404);
        }
      }
    );
  });

  // Serve built client/dist static assets + SPA fallback for /stage, /console, /studio
  const clientDistDir =
    options.clientDistDir ??
    process.env.CLIENT_DIST_DIR ??
    path.resolve(__dirname, '../../client/dist');
  const clientIndexHtml = path.join(clientDistDir, 'index.html');

  if (fs.existsSync(clientIndexHtml)) {
    app.use(express.static(clientDistDir));
    app.get(['/', '/stage', '/console', '/studio'], (_req: Request, res: Response) => {
      res.sendFile(clientIndexHtml);
    });
  }

  // Centralized Express JSON error handler (ZERO HTML stack traces!)
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const errObj = err as { type?: string; status?: number; statusCode?: number; name?: string };
    if (
      errObj?.type === 'entity.too.large' ||
      errObj?.name === 'PayloadTooLargeError' ||
      errObj?.status === 413 ||
      errObj?.statusCode === 413
    ) {
      fail(res, 'Request payload too large', 413);
      return;
    }
    if (
      err instanceof SyntaxError ||
      errObj?.type === 'entity.parse.failed' ||
      errObj?.status === 400 ||
      errObj?.statusCode === 400
    ) {
      fail(res, 'Malformed JSON request body', 400);
      return;
    }
    fail(res, 'Internal server error', 500);
  });

  /* ==========================================================================
   * HTTP Server & Multi-Path WebSocket Upgrade Router
   * ========================================================================== */
  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });

  httpServer.on('upgrade', (req, socket, head) => {
    let parsedUrl: URL;
    try {
      const rawHost =
        typeof req.headers.host === 'string' && req.headers.host.trim()
          ? req.headers.host.trim()
          : 'localhost';
      parsedUrl = new URL(req.url ?? '/', `http://${rawHost}`);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const pathname = parsedUrl.pathname;
    const role = parsedUrl.searchParams.get('role');

    let target: 'stage' | 'console' | 'bridge' | 'dycast' | null = null;
    if (pathname === '/ws/stage' || (pathname === '/ws' && role === 'stage')) {
      target = 'stage';
    } else if (pathname === '/ws/console' || (pathname === '/ws' && role === 'console')) {
      target = 'console';
    } else if (pathname === '/ws/bridge' || (pathname === '/ws' && role === 'bridge')) {
      target = 'bridge';
    } else if (pathname === '/ws/bridge/dycast' || pathname === '/bridge/dycast') {
      target = 'dycast';
    }

    if (!target) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    // Enforce bounded concurrent WS client caps before upgrade
    if (
      (target === 'stage' || target === 'console') &&
      stageClients.size + consoleClients.size >= MAX_UI_WS_CLIENTS
    ) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (
      (target === 'bridge' || target === 'dycast') &&
      bridgeClients.size + dycastClients.size >= MAX_BRIDGE_WS_CLIENTS
    ) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      switch (target) {
        case 'stage':
          handleUiClient(ws, false);
          break;
        case 'console':
          handleUiClient(ws, true);
          break;
        case 'bridge':
          handleBridgeDaemonClient(ws);
          break;
        case 'dycast':
          handleDycastClient(ws);
          break;
      }
    });
  });

  function handleUiClient(ws: WebSocket, isConsole: boolean): void {
    const group = isConsole ? consoleClients : stageClients;
    group.add(ws);

    const now = Date.now();
    // Send immediate initial hydration using zero-copy cached serialized frames
    safeWsSend(ws, getOrBuildCachedSnapshot(now).encoded);
    safeWsSend(ws, getCachedCareerLeaderboard(20, now).encoded);
    safeWsSend(ws, getCachedWealthLeaderboard(20, now).encoded);
    sendJson(ws, {
      type: 'bridge:status',
      payload: getBridgeStatus(now),
    });

    if (isConsole) {
      for (const recentEv of recentEventLog.slice(-20)) {
        sendJson(ws, { type: 'console:event_log', payload: recentEv });
      }
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(rawDataToString(raw)) as ClientToServerMessage;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'ping') {
          sendJson(ws, { type: 'pong', ts: msg.ts });
        } else if (msg.type === 'request:snapshot') {
          safeWsSend(ws, getOrBuildCachedSnapshot(Date.now()).encoded);
        } else if (msg.type === 'request:career_leaderboard') {
          const safeLimit = normalizeLeaderboardLimit(msg.limit, 20);
          safeWsSend(ws, getCachedCareerLeaderboard(safeLimit, Date.now()).encoded);
        } else if (msg.type === 'request:wealth_leaderboard') {
          const safeLimit = normalizeLeaderboardLimit(msg.limit, 20);
          safeWsSend(ws, getCachedWealthLeaderboard(safeLimit, Date.now()).encoded);
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      group.delete(ws);
    });
    ws.on('error', () => {
      group.delete(ws);
    });
  }

  function handleBridgeDaemonClient(ws: WebSocket): void {
    bridgeClients.add(ws);
    bridgeStatus.connectedBridges = bridgeClients.size + dycastClients.size;
    broadcastBridgeStatus();

    const isServerManagedMode = (): boolean =>
      activeBridgeConfig !== null && SERVER_MANAGED_ADAPTERS.has(activeBridgeConfig.adapter);

    ws.on('message', (raw) => {
      const now = Date.now();
      try {
        const msg = safeJsonParse<BridgeToServerMessage>(rawDataToString(raw));
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'ping') {
          sendJson(ws, { type: 'pong', ts: msg.ts });
        } else if (msg.type === 'bridge:hello') {
          bridgeStatus.connectedBridges = bridgeClients.size + dycastClients.size;
          // Push pending host-console external config if one was already selected
          if (activeBridgeConfig && !SERVER_MANAGED_ADAPTERS.has(activeBridgeConfig.adapter)) {
            bridgeStatus.lastError = undefined;
            sendJson(ws, { type: 'bridge:configure', config: activeBridgeConfig });
          } else if (
            !explicitlyConfigured &&
            typeof msg.adapter === 'string' &&
            ALLOWED_BRIDGE_ADAPTERS.has(msg.adapter as BridgeAdapterConfig['adapter']) &&
            !SERVER_MANAGED_ADAPTERS.has(msg.adapter)
          ) {
            // Unconfigured boot + standalone CLI bridge launching directly with an external adapter
            activeBridgeConfig = { adapter: msg.adapter as BridgeAdapterConfig['adapter'] };
            bridgeStatus.adapter = msg.adapter;
            bridgeStatus.lastError = undefined;
          }
          broadcastBridgeStatus();
        } else if (msg.type === 'bridge:events' && Array.isArray(msg.events)) {
          const batch =
            msg.events.length > MAX_INGEST_BATCH
              ? msg.events.slice(0, MAX_INGEST_BATCH)
              : msg.events;
          let validCount = 0;
          let accepted = 0;
          for (const rawEv of batch) {
            const ev = sanitizeNormalizedLiveEvent(rawEv, now);
            if (!ev) continue;
            if (!claimIngestMsgId(ev, now)) continue;
            validCount += 1;
            if (session.handleLiveEvent(ev, now)) {
              accepted += 1;
            }
          }
          if (validCount > 0) {
            recordBridgeEvents(validCount, now);
          }
          if (!isServerManagedMode() && bridgeStatus.state !== 'CONNECTED') {
            bridgeStatus.state = 'CONNECTED';
            bridgeStatus.lastError = undefined;
            broadcastBridgeStatus();
          }
          if (accepted > 0) {
            scheduleImmediateSnapshotBroadcast(now);
          }
        } else if (msg.type === 'bridge:status' && msg.status) {
          // Guard against late/standby bridge:status frames clobbering server-side/inbound
          // modes (`simulator`, `dycast`, `browser-ingest`), stopped state, or a different adapter.
          if (!activeBridgeConfig || isServerManagedMode()) {
            return;
          }
          if (msg.status.adapter && msg.status.adapter !== activeBridgeConfig.adapter) {
            return;
          }

          if (msg.status.state) bridgeStatus.state = msg.status.state;
          if (msg.status.adapter) bridgeStatus.adapter = msg.status.adapter;
          if (msg.status.endpoint !== undefined) bridgeStatus.endpoint = msg.status.endpoint;
          if (msg.status.roomId !== undefined) bridgeStatus.roomId = msg.status.roomId;
          if (msg.status.lastError !== undefined) bridgeStatus.lastError = msg.status.lastError;
          bridgeStatus.connectedBridges = bridgeClients.size + dycastClients.size;
          broadcastBridgeStatus();
        }
      } catch {
        // Ignore malformed bridge frames
      }
    });

    const onDisconnect = () => {
      bridgeClients.delete(ws);
      bridgeStatus.connectedBridges = bridgeClients.size + dycastClients.size;
      if (
        bridgeClients.size === 0 &&
        dycastClients.size === 0 &&
        !isServerManagedMode() &&
        !SERVER_MANAGED_ADAPTERS.has(bridgeStatus.adapter)
      ) {
        bridgeStatus.state = 'DISCONNECTED';
      }
      broadcastBridgeStatus();
    };

    ws.on('close', onDisconnect);
    ws.on('error', onDisconnect);
  }

  function handleDycastClient(ws: WebSocket): void {
    void stopActiveCdpCollector();
    clearCdpDiagnostics();
    dycastClients.add(ws);
    const parser = new DycastSessionParser();

    activeBridgeConfig = { adapter: 'dycast' };
    explicitlyConfigured = true;
    bridgeStatus.adapter = 'dycast';
    bridgeStatus.endpoint = '/ws/bridge/dycast';
    bridgeStatus.state = 'CONNECTED';
    bridgeStatus.lastError = undefined;
    bridgeStatus.connectedBridges = bridgeClients.size + dycastClients.size;
    broadcastBridgeStatus();

    ws.on('message', (raw) => {
      try {
        const now = Date.now();
        const text = rawDataToString(raw);
        const { liveInfo, events } = parser.parseRawText(text, now);

        if (liveInfo) {
          bridgeStatus.roomId = parser.roomId ?? bridgeStatus.roomId;
          broadcastBridgeStatus();
        }

        if (events.length > 0) {
          let uniqueCount = 0;
          let accepted = 0;
          for (const ev of events) {
            if (!claimIngestMsgId(ev, now)) continue;
            uniqueCount += 1;
            if (session.handleLiveEvent(ev, now)) {
              accepted += 1;
            }
          }
          if (uniqueCount > 0) {
            recordBridgeEvents(uniqueCount, now);
          }
          if (accepted > 0) {
            scheduleImmediateSnapshotBroadcast(now);
          }
        }
      } catch {
        // Ignore malformed dycast frames without crashing server
      }
    });

    const onDisconnect = () => {
      dycastClients.delete(ws);
      bridgeStatus.connectedBridges = bridgeClients.size + dycastClients.size;
      if (dycastClients.size === 0 && bridgeStatus.adapter === 'dycast') {
        bridgeStatus.state = 'DISCONNECTED';
      }
      broadcastBridgeStatus();
    };

    ws.on('close', onDisconnect);
    ws.on('error', onDisconnect);
  }

  /* ==========================================================================
   * 4Hz Simulation, Snapshot Broadcast Loop & Off-Thread Maintenance Timers
   * ========================================================================== */
  let tickTimer: NodeJS.Timeout | undefined;
  let bgmScanTimer: NodeJS.Timeout | undefined;
  let walCheckpointTimer: NodeJS.Timeout | undefined;
  let trailingBroadcastTimer: NodeJS.Timeout | undefined;
  let lastImmediateBroadcastAt = 0;
  let bgmScanInFlight = false;
  let walCheckpointInFlight = false;
  let actualPort = configuredPort;

  function broadcastSnapshotNow(now = Date.now()): void {
    if (stageClients.size === 0 && consoleClients.size === 0) {
      invalidateSnapshotCache();
      return;
    }
    const entry = buildAndCacheSnapshot(now);
    broadcastEncodedToUi(entry.encoded);
  }

  /**
   * 0ms leading-edge immediate snapshot broadcaster with 30ms coalescing window (<= 33Hz).
   * Eliminates the 0-250ms tick wait when live viewer danmaku/gifts arrive!
   */
  function scheduleImmediateSnapshotBroadcast(now = Date.now()): void {
    invalidateSnapshotCache();
    if (stageClients.size === 0 && consoleClients.size === 0) {
      return;
    }

    const elapsed = now - lastImmediateBroadcastAt;
    if (elapsed >= IMMEDIATE_BROADCAST_COALESCE_MS || elapsed < 0) {
      if (trailingBroadcastTimer) {
        clearTimeout(trailingBroadcastTimer);
        trailingBroadcastTimer = undefined;
      }
      lastImmediateBroadcastAt = now;
      broadcastSnapshotNow(now);
      return;
    }

    if (!trailingBroadcastTimer) {
      const delayMs = Math.max(1, IMMEDIATE_BROADCAST_COALESCE_MS - elapsed);
      trailingBroadcastTimer = setTimeout(() => {
        trailingBroadcastTimer = undefined;
        const fireNow = Date.now();
        lastImmediateBroadcastAt = fireNow;
        invalidateSnapshotCache();
        broadcastSnapshotNow(fireNow);
      }, delayMs);
      trailingBroadcastTimer.unref?.();
    }
  }

  function stepTick(now = Date.now()): void {
    const start = performance.now();
    simulator.tick(now);
    session.tick(now);
    invalidateSnapshotCache();
    broadcastSnapshotNow(now);
    recordTickDuration(performance.now() - start);
  }

  function scheduleBackgroundWorkers(): void {
    if (!workerPool.isActive()) return;

    if (!bgmScanTimer) {
      const triggerBgmRescan = () => {
        if (bgmScanInFlight || !workerPool.isActive()) return;
        bgmScanInFlight = true;
        void workerPool
          .run('SCAN_BGM_DIR', {
            bgmDir: bgmCatalog.getDirectory(),
            maxDepth: bgmCatalog.getMaxDepth(),
            now: Date.now(),
          })
          .then((scanned) => {
            bgmCatalog.applyScannedCatalog({
              tracks: scanned.tracks,
              directory: scanned.directory,
              scannedAt: scanned.scannedAt,
            });
          })
          .catch(() => {
            // Non-fatal background BGM rescan failure
          })
          .finally(() => {
            bgmScanInFlight = false;
          });
      };

      // Warm catalog asynchronously off the main thread right on boot, then every 30s
      triggerBgmRescan();
      bgmScanTimer = setInterval(triggerBgmRescan, BGM_BACKGROUND_RESCAN_MS);
      bgmScanTimer.unref?.();
    }

    if (!walCheckpointTimer && careerRepo.isFileBacked()) {
      walCheckpointTimer = setInterval(() => {
        if (walCheckpointInFlight || !workerPool.isActive()) return;
        walCheckpointInFlight = true;
        void workerPool
          .run('SQLITE_WAL_CHECKPOINT', {
            dbPath: careerRepo.dbPath,
            mode: 'PASSIVE',
          })
          .catch(() => {
            // Non-fatal background WAL checkpoint failure
          })
          .finally(() => {
            walCheckpointInFlight = false;
          });
      }, SQLITE_WAL_CHECKPOINT_MS);
      walCheckpointTimer.unref?.();
    }
  }

  function start(): Promise<{ port: number; host: string }> {
    return new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(configuredPort, host, () => {
        httpServer.off('error', reject);
        const addr = httpServer.address();
        actualPort = typeof addr === 'object' && addr ? addr.port : configuredPort;

        if (!eventLoopMonitorEnabled) {
          eventLoopMonitor.enable();
          eventLoopMonitorEnabled = true;
        }

        if (autoStartLoop && !tickTimer) {
          tickTimer = setInterval(() => stepTick(Date.now()), tickMs);
        }

        scheduleBackgroundWorkers();

        const disableAutoStartCdp = options.disableAutoStartCdp ?? isTestEnv;
        if (!disableAutoStartCdp && persistedCdpConfig.autoStart && persistedCdpConfig.roomId) {
          const check = validateDouyinRoomId(persistedCdpConfig.roomId);
          if (check.ok) {
            void startCdpDirectCollector({
              roomId: check.roomId,
              headless: true,
              autoStart: true,
            }).catch(() => {
              // Non-fatal auto-start failure — server remains responsive
            });
          }
        }

        resolve({ port: actualPort, host });
      });
    });
  }

  async function close(): Promise<void> {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
    if (trailingBroadcastTimer) {
      clearTimeout(trailingBroadcastTimer);
      trailingBroadcastTimer = undefined;
    }
    seenIngestMsgIds.clear();
    if (consoleLogTimer) {
      clearInterval(consoleLogTimer);
      consoleLogTimer = undefined;
    }
    if (bgmScanTimer) {
      clearInterval(bgmScanTimer);
      bgmScanTimer = undefined;
    }
    if (walCheckpointTimer) {
      clearInterval(walCheckpointTimer);
      walCheckpointTimer = undefined;
    }
    if (eventLoopMonitorEnabled) {
      eventLoopMonitor.disable();
      eventLoopMonitorEnabled = false;
    }
    pendingConsoleLogs.length = 0;

    await stopActiveCdpCollector();

    for (const set of [stageClients, consoleClients, bridgeClients, dycastClients]) {
      for (const ws of set) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      set.clear();
    }

    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });

    if (httpServer.listening) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }

    await workerPool.close();
    careerRepo.close();
  }

  return {
    app,
    httpServer,
    careerRepo,
    session,
    simulator,
    bgmCatalog,
    workerPool,
    getPort: () => actualPort,
    getBridgeStatus,
    getPerfStats,
    stepTick,
    start,
    close,
  };
}
