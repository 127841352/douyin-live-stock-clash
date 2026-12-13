import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KNOWN_DOUYIN_GIFTS,
  MARKET_EVENT_TEMPLATES,
  STOCK_CATALOG,
  TECHNICAL_PATTERN_CATALOG,
  type ApiResponse,
  type BgmCatalogResponse,
  type BridgeAdapterConfig,
  type BridgeAdapterType,
  type BridgeStatusSummary,
  type CareerLeaderboardEntry,
  type ClientToServerMessage,
  type GameStateSnapshot,
  type HostBgmControlRequest,
  type HostInjectActionRequest,
  type HostPatternTriggerRequest,
  type HostPriceNudgeRequest,
  type HostRoundControlRequest,
  type HostRulesUpdateRequest,
  type HostSimulatorUpdateRequest,
  type HostSpectacleAction,
  type HostTriggerEventRequest,
  type KnownDouyinGift,
  type MarketEventTemplate,
  type ServerToClientMessage,
  type StageEffectEvent,
  type StockDefinition,
  type TechnicalPatternDefinition,
  type WealthLeaderboardEntry,
} from '@livestock/shared';
import type {
  ConsoleEventLogEntry,
  ConsoleToast,
  RealGiftCookieAlertState,
  RoundHistoryRow,
  ServerPerfTelemetry,
  WsConnectionState,
} from './types';
import { formatPoints } from './format';
import {
  getClientWorkerPerfStats,
  isSameBridgeStatus,
  isSameSnapshotTick,
  recordDedupedSnapshot,
  subscribeSharedSnapshots,
  subscribeSharedStream,
  type ClientWorkerPerfStats,
  type WorkerSocketState,
} from '../net/workerSocketBridge';

const MAX_EVENT_LOG_ENTRIES = 160;
const MAX_STAGE_EFFECTS = 16;
const MAX_TOASTS = 4;
const TOAST_TTL_MS = 3400;
export const PERF_POLL_INTERVAL_MS = 5_000;
/** Show sessionid_ss Cookie reminder if real chat flows for >= 20s or >= 5 chats with 0 gifts */
const REAL_CHAT_NO_GIFT_WARN_SEC = 20;
const REAL_CHAT_NO_GIFT_WARN_COUNT = 5;

function mapWorkerStateToConsoleState(state: WorkerSocketState): WsConnectionState {
  switch (state) {
    case 'connected':
      return 'OPEN';
    case 'reconnecting':
      return 'RECONNECTING';
    case 'closed':
      return 'CLOSED';
    case 'connecting':
    default:
      return 'CONNECTING';
  }
}

function mapConsoleStateToWorkerState(state: WsConnectionState): WorkerSocketState {
  switch (state) {
    case 'OPEN':
      return 'connected';
    case 'RECONNECTING':
      return 'reconnecting';
    case 'CLOSED':
      return 'closed';
    case 'CONNECTING':
    default:
      return 'connecting';
  }
}

export const CONSOLE_WS_HEARTBEAT_INTERVAL_MS = 15_000;
export const CONSOLE_WS_LIVENESS_TIMEOUT_MS = 40_000;
export const GO_LIVE_CLEAN_ENDPOINT = '/api/host/control';
export const GO_LIVE_CLEAN_SUCCESS_TOAST = '已清场开新局，准备迎接真观众！';
export const BRIDGE_CDP_CONFIG_ENDPOINT = '/api/bridge/cdp/config';
export const BRIDGE_CONNECT_ENDPOINT = '/api/bridge/connect';
export const BRIDGE_DISCONNECT_ENDPOINT = '/api/bridge/disconnect';
export const HOST_WALLETS_ENDPOINT = '/api/host/wallets';
export const HOST_WALLET_ADJUST_ENDPOINT = '/api/host/wallets/adjust';
export const HOST_WALLET_MIN_BALANCE = 0;
export const HOST_WALLET_MAX_BALANCE = 99_999_999;
export const HOST_WALLET_DEFAULT_LIMIT = 100;
export const HOST_WALLET_MIN_LIMIT = 1;
export const HOST_WALLET_MAX_LIMIT = 200;
export const HOST_WALLET_REASON_MAX_LEN = 80;

export type ConsoleBridgeAdapterType = BridgeAdapterType | 'cdp-direct';

export type BridgeConnectRequest = Omit<BridgeAdapterConfig, 'adapter'> & {
  adapter: ConsoleBridgeAdapterType;
  headless?: boolean;
  autoStart?: boolean;
};

export interface CdpCollectorConfig {
  roomId: string;
  autoStart: boolean;
  chromeAvailable: boolean;
  chromePath?: string | null;
}

export const DEFAULT_CDP_CONFIG: CdpCollectorConfig = {
  roomId: '',
  autoStart: false,
  chromeAvailable: true,
};

interface ExtendedBridgeTelemetryFields {
  wsTapEvents?: number;
  lastIngestProcMs?: number;
  blockedMediaCount?: number;
  wsRawFrames?: number;
  cdpMode?: 'headless' | 'visible' | string;
  needsVerification?: boolean;
  autoStart?: boolean;
}

function isSameConsoleBridgeStatus(
  a: BridgeStatusSummary | null,
  b: BridgeStatusSummary | null
): boolean {
  if (!isSameBridgeStatus(a, b)) return false;
  if (!a || !b) return a === b;
  const ea = a as BridgeStatusSummary & ExtendedBridgeTelemetryFields;
  const eb = b as BridgeStatusSummary & ExtendedBridgeTelemetryFields;
  return (
    ea.wsTapEvents === eb.wsTapEvents &&
    ea.lastIngestProcMs === eb.lastIngestProcMs &&
    ea.blockedMediaCount === eb.blockedMediaCount &&
    ea.wsRawFrames === eb.wsRawFrames &&
    ea.cdpMode === eb.cdpMode &&
    ea.needsVerification === eb.needsVerification &&
    ea.autoStart === eb.autoStart
  );
}

export type HostWalletLiveZone = 'BULL' | 'BEAR' | 'CASH' | 'ROOFTOP';

export interface HostWalletEntry {
  canonicalId: string;
  numericUid?: string;
  nickname: string;
  avatarUrl?: string;
  balance: number;
  peakBalance: number;
  lifetimeTradingPnl: number;
  totalRounds: number;
  championships: number;
  top3Count: number;
  fansClubLevel: number;
  updatedAt: number;
  isOnline: boolean;
  liveZone?: HostWalletLiveZone;
  liveTotalScore?: number;
}

export interface HostWalletListResponse {
  wallets: HostWalletEntry[];
  totalCount: number;
}

export type HostWalletAdjustMode = 'SET' | 'DELTA';

export interface HostWalletAdjustRequest {
  canonicalId: string;
  mode: HostWalletAdjustMode;
  amount: number;
  reason?: string;
}

export interface HostWalletAdjustResponse {
  wallet: HostWalletEntry;
  previousBalance: number;
  delta: number;
  syncedLiveTrader: boolean;
}

export interface ParsedWalletAmount {
  valid: boolean;
  value: number | null;
  error?: string;
}

export interface WalletBalancePreview {
  previousBalance: number;
  nextBalance: number;
  delta: number;
  clampedLow: boolean;
  clampedHigh: boolean;
}

function roundWalletPoints(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function clampWalletBalance(value: number): number {
  if (!Number.isFinite(value)) return HOST_WALLET_MIN_BALANCE;
  return roundWalletPoints(
    Math.max(HOST_WALLET_MIN_BALANCE, Math.min(HOST_WALLET_MAX_BALANCE, value))
  );
}

export function parseWalletAmountInput(
  raw: string,
  mode: HostWalletAdjustMode
): ParsedWalletAmount {
  const cleaned = raw.trim().replace(/[,\s_]+/g, '');
  if (!cleaned) {
    return { valid: false, value: null, error: '请输入积分数值' };
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) {
    return { valid: false, value: null, error: '仅支持有效数字' };
  }
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) {
    return { valid: false, value: null, error: '数值超出有效范围' };
  }
  const rounded = roundWalletPoints(parsed);
  if (mode === 'SET') {
    if (rounded < HOST_WALLET_MIN_BALANCE) {
      return { valid: false, value: null, error: '直接设定积分不能小于 0' };
    }
    if (rounded > HOST_WALLET_MAX_BALANCE) {
      return {
        valid: false,
        value: null,
        error: `直接设定积分上限为 ${HOST_WALLET_MAX_BALANCE.toLocaleString('zh-CN')}`,
      };
    }
    return { valid: true, value: rounded };
  }
  if (rounded === 0) {
    return { valid: false, value: 0, error: '增减积分不能为 0' };
  }
  if (Math.abs(rounded) > HOST_WALLET_MAX_BALANCE) {
    return {
      valid: false,
      value: null,
      error: `单次增减幅度上限为 ±${HOST_WALLET_MAX_BALANCE.toLocaleString('zh-CN')}`,
    };
  }
  return { valid: true, value: rounded };
}

export function computeWalletBalancePreview(
  currentBalance: number,
  mode: HostWalletAdjustMode,
  amount: number
): WalletBalancePreview {
  const previousBalance = clampWalletBalance(currentBalance);
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const rawNext = mode === 'SET' ? safeAmount : previousBalance + safeAmount;
  const nextBalance = clampWalletBalance(rawNext);
  const delta = roundWalletPoints(nextBalance - previousBalance);
  return {
    previousBalance,
    nextBalance,
    delta,
    clampedLow: rawNext < HOST_WALLET_MIN_BALANCE,
    clampedHigh: rawNext > HOST_WALLET_MAX_BALANCE,
  };
}

export function buildHostWalletsUrl(query?: string, limit?: number): string {
  const params = new URLSearchParams();
  const trimmedQuery = typeof query === 'string' ? query.trim() : '';
  if (trimmedQuery) {
    params.set('q', trimmedQuery);
  }
  if (typeof limit === 'number' && Number.isFinite(limit)) {
    const clampedLimit = Math.max(
      HOST_WALLET_MIN_LIMIT,
      Math.min(HOST_WALLET_MAX_LIMIT, Math.round(limit))
    );
    params.set('limit', String(clampedLimit));
  }
  const qs = params.toString();
  return qs ? `${HOST_WALLETS_ENDPOINT}?${qs}` : HOST_WALLETS_ENDPOINT;
}

export function buildHostWalletAdjustPayload(input: {
  canonicalId: string;
  mode: HostWalletAdjustMode;
  amount: number;
  reason?: string;
}): HostWalletAdjustRequest | null {
  const canonicalId = typeof input.canonicalId === 'string' ? input.canonicalId.trim() : '';
  if (!canonicalId) return null;
  if (input.mode !== 'SET' && input.mode !== 'DELTA') return null;
  if (typeof input.amount !== 'number' || !Number.isFinite(input.amount)) return null;

  const rounded = roundWalletPoints(input.amount);
  let normalizedAmount: number;
  if (input.mode === 'SET') {
    normalizedAmount = clampWalletBalance(rounded);
  } else {
    normalizedAmount = roundWalletPoints(
      Math.max(-HOST_WALLET_MAX_BALANCE, Math.min(HOST_WALLET_MAX_BALANCE, rounded))
    );
    if (normalizedAmount === 0) return null;
  }

  const trimmedReason =
    typeof input.reason === 'string'
      ? input.reason.trim().slice(0, HOST_WALLET_REASON_MAX_LEN)
      : '';

  return trimmedReason
    ? {
        canonicalId,
        mode: input.mode,
        amount: normalizedAmount,
        reason: trimmedReason,
      }
    : {
        canonicalId,
        mode: input.mode,
        amount: normalizedAmount,
      };
}

export function formatHostWalletAdjustSuccessToast(res: HostWalletAdjustResponse): {
  title: string;
  detail: string;
} {
  const nickname = res.wallet.nickname?.trim() || res.wallet.canonicalId;
  const syncTag = res.syncedLiveTrader
    ? '已实时同步至舞台在场席位'
    : '已写入本地库（离线生效）';
  const deltaStr = formatPoints(res.delta, true);
  return {
    title: `积分已更新 · ${nickname}`,
    detail: `${formatPoints(res.previousBalance)} → ${formatPoints(res.wallet.balance)} (${deltaStr}) · ${syncTag}`,
  };
}

export interface GoLiveCleanResponseData {
  roundId?: number;
  purgedBots?: number;
  purgedTestUsers?: number;
  snapshot?: GameStateSnapshot;
}

export type { HostSpectacleAction };

export interface HostPriceNudgeOrSpectacleRequest extends HostPriceNudgeRequest {
  action?: HostSpectacleAction;
}

export interface HostSpectacleResponseData {
  action: HostSpectacleAction;
  currentPrice: number;
  previousPrice: number;
  spikePrice?: number;
  highPrice: number;
  lowPrice: number;
  changePct: number;
  feedText?: string;
  skipped?: boolean;
  skipReason?: string;
}

export function buildGoLiveCleanRequest(
  includeHostTestUsers = true
): HostRoundControlRequest {
  return {
    action: 'GO_LIVE_CLEAN',
    includeHostTestUsers,
  };
}

export interface ConsoleSocketController {
  reconnect: () => void;
  dispose: () => void;
}

export interface ConsoleSocketCallbacks {
  onStateChange: (state: WsConnectionState) => void;
  onMessage: (msg: ServerToClientMessage) => void;
}

function detachAndCloseConsoleSocket(
  socket: WebSocket | null,
  code?: number,
  reason?: string
): void {
  if (!socket) return;
  socket.onopen = null;
  socket.onmessage = null;
  socket.onerror = null;
  socket.onclose = null;
  try {
    if (code !== undefined) {
      socket.close(code, reason);
    } else {
      socket.close();
    }
  } catch {
    // ignore close errors on already-closed or half-open sockets
  }
}

export function createConsoleSocketConnection(
  wsUrl: string,
  callbacks: ConsoleSocketCallbacks
): ConsoleSocketController {
  let disposed = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let retryAttempt = 0;

  const clearTimers = () => {
    if (reconnectTimer !== null) {
      globalThis.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer !== null) {
      globalThis.clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const sendMsg = (socket: WebSocket, msg: ClientToServerMessage) => {
    if (socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify(msg));
      } catch {
        // ignore transient send errors; liveness watchdog or onclose handles recovery
      }
    }
  };

  const scheduleReconnect = () => {
    if (disposed) {
      callbacks.onStateChange('CLOSED');
      return;
    }
    callbacks.onStateChange('RECONNECTING');
    const delay = Math.min(8000, 1000 * Math.pow(1.5, retryAttempt));
    retryAttempt += 1;
    reconnectTimer = globalThis.setTimeout(connect, delay);
  };

  const connect = () => {
    if (disposed) return;

    clearTimers();
    if (ws) {
      const prev = ws;
      ws = null;
      detachAndCloseConsoleSocket(prev);
    }

    callbacks.onStateChange(retryAttempt > 0 ? 'RECONNECTING' : 'CONNECTING');

    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      scheduleReconnect();
      return;
    }
    ws = socket;

    let lastServerActivityAt = Date.now();
    let socketClosed = false;

    const handleSocketClose = () => {
      if (socketClosed || ws !== socket) return;
      socketClosed = true;
      ws = null;
      clearTimers();
      scheduleReconnect();
    };

    socket.onopen = () => {
      if (disposed || ws !== socket) {
        detachAndCloseConsoleSocket(socket);
        return;
      }
      retryAttempt = 0;
      lastServerActivityAt = Date.now();
      callbacks.onStateChange('OPEN');
      sendMsg(socket, { type: 'request:snapshot' });
      sendMsg(socket, { type: 'request:career_leaderboard', limit: 30 });
      sendMsg(socket, { type: 'request:wealth_leaderboard', limit: 30 });
      pingTimer = globalThis.setInterval(() => {
        if (disposed || ws !== socket) return;
        if (socket.readyState === WebSocket.OPEN) {
          if (Date.now() - lastServerActivityAt > CONSOLE_WS_LIVENESS_TIMEOUT_MS) {
            detachAndCloseConsoleSocket(socket, 4000, 'Liveness watchdog timeout');
            handleSocketClose();
            return;
          }
          sendMsg(socket, { type: 'ping', ts: Date.now() });
        }
      }, CONSOLE_WS_HEARTBEAT_INTERVAL_MS);
    };

    socket.onmessage = (evt) => {
      if (disposed || ws !== socket || typeof evt.data !== 'string') return;
      let msg: ServerToClientMessage;
      try {
        msg = JSON.parse(evt.data) as ServerToClientMessage;
      } catch {
        return;
      }
      lastServerActivityAt = Date.now();
      callbacks.onMessage(msg);
    };

    socket.onerror = () => {
      // onclose or liveness watchdog handles reconnect
    };

    socket.onclose = () => {
      handleSocketClose();
    };
  };

  connect();

  return {
    reconnect: () => {
      if (disposed) return;
      retryAttempt = 0;
      connect();
    },
    dispose: () => {
      disposed = true;
      clearTimers();
      const prev = ws;
      ws = null;
      detachAndCloseConsoleSocket(prev);
      callbacks.onStateChange('CLOSED');
    },
  };
}

function normalizeRoundHistoryRow(raw: Record<string, unknown>): RoundHistoryRow {
  return {
    roundId: Number(raw.roundId ?? raw.round_id ?? 0),
    stockCode: String(raw.stockCode ?? raw.stock_code ?? ''),
    stockName: String(raw.stockName ?? raw.stock_name ?? ''),
    openPrice: Number(raw.openPrice ?? raw.open_price ?? 0),
    closePrice: Number(raw.closePrice ?? raw.close_price ?? 0),
    changePct: Number(raw.changePct ?? raw.change_pct ?? 0),
    totalVolume: Number(raw.totalVolume ?? raw.total_volume ?? 0),
    totalTrades: Number(raw.totalTrades ?? raw.total_trades ?? 0),
    winnerUserId:
      raw.winnerUserId !== undefined || raw.winner_user_id !== undefined
        ? String(raw.winnerUserId ?? raw.winner_user_id ?? '')
        : undefined,
    winnerNickname:
      raw.winnerNickname !== undefined || raw.winner_nickname !== undefined
        ? String(raw.winnerNickname ?? raw.winner_nickname ?? '')
        : undefined,
    winnerRoi:
      raw.winnerRoi !== undefined || raw.winner_roi !== undefined
        ? Number(raw.winnerRoi ?? raw.winner_roi ?? 0)
        : undefined,
    finishedAt: Number(raw.finishedAt ?? raw.finished_at ?? Date.now()),
  };
}

async function apiRequest<T>(
  path: string,
  init?: RequestInit
): Promise<{ ok: boolean; data?: T; error?: string; status?: number }> {
  try {
    const res = await fetch(path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    let parsed: ApiResponse<T> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as ApiResponse<T>;
      } catch {
        return { ok: false, error: `无效响应 (HTTP ${res.status})`, status: res.status };
      }
    }
    if (!res.ok) {
      const msg =
        parsed && !parsed.ok ? parsed.error : `请求失败 (HTTP ${res.status})`;
      return { ok: false, error: msg, status: res.status };
    }
    if (parsed && 'ok' in parsed) {
      if (parsed.ok) return { ok: true, data: parsed.data, status: res.status };
      return { ok: false, error: parsed.error || '操作失败', status: res.status };
    }
    return { ok: true, data: parsed as unknown as T, status: res.status };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '网络连接失败',
    };
  }
}

export async function fetchCdpConfig(): Promise<CdpCollectorConfig> {
  const res = await apiRequest<Partial<CdpCollectorConfig>>(BRIDGE_CDP_CONFIG_ENDPOINT, {
    cache: 'no-store',
  });
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return { ...DEFAULT_CDP_CONFIG };
  }
  const roomId = typeof res.data.roomId === 'string' ? res.data.roomId.trim() : '';
  const autoStart = Boolean(res.data.autoStart);
  const chromeAvailable =
    typeof res.data.chromeAvailable === 'boolean' ? res.data.chromeAvailable : true;
  const chromePath =
    typeof res.data.chromePath === 'string' || res.data.chromePath === null
      ? res.data.chromePath
      : undefined;
  return chromePath !== undefined
    ? { roomId, autoStart, chromeAvailable, chromePath }
    : { roomId, autoStart, chromeAvailable };
}

export async function fetchHostWalletsApi(
  query?: string,
  limit?: number
): Promise<{ ok: boolean; data?: HostWalletListResponse; error?: string }> {
  const res = await apiRequest<HostWalletListResponse>(buildHostWalletsUrl(query, limit), {
    cache: 'no-store',
  });
  if (!res.ok) {
    return { ok: false, error: res.error || '读取本地人物库失败' };
  }
  if (!res.data || !Array.isArray(res.data.wallets)) {
    return { ok: false, error: '人物库响应格式异常' };
  }
  const totalCount =
    typeof res.data.totalCount === 'number' && Number.isFinite(res.data.totalCount)
      ? Math.max(0, Math.round(res.data.totalCount))
      : res.data.wallets.length;
  return {
    ok: true,
    data: {
      wallets: res.data.wallets,
      totalCount,
    },
  };
}

export async function adjustHostWalletApi(
  req: HostWalletAdjustRequest
): Promise<{ ok: boolean; data?: HostWalletAdjustResponse; error?: string }> {
  const payload = buildHostWalletAdjustPayload(req);
  if (!payload) {
    return { ok: false, error: '积分调整参数无效，请检查目标观众与数值' };
  }
  const res = await apiRequest<HostWalletAdjustResponse>(HOST_WALLET_ADJUST_ENDPOINT, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    return { ok: false, error: res.error || '积分修改失败' };
  }
  if (!res.data || !res.data.wallet || typeof res.data.wallet.balance !== 'number') {
    return { ok: false, error: '积分修改响应格式异常' };
  }
  return { ok: true, data: res.data };
}

export interface UseConsoleApiResult {
  wsState: WsConnectionState;
  snapshot: GameStateSnapshot | null;
  bridgeStatus: BridgeStatusSummary | null;
  careerLeaderboard: CareerLeaderboardEntry[];
  wealthLeaderboard: WealthLeaderboardEntry[];
  roundHistory: RoundHistoryRow[];
  eventLogs: ConsoleEventLogEntry[];
  recentEffects: StageEffectEvent[];
  stocks: readonly StockDefinition[];
  eventTemplates: readonly MarketEventTemplate[];
  patterns: readonly TechnicalPatternDefinition[];
  gifts: readonly KnownDouyinGift[];
  bgmCatalog: BgmCatalogResponse;
  giftCookieAlert: RealGiftCookieAlertState;
  toasts: ConsoleToast[];
  busyKey: string | null;
  lastSyncAt: number | null;
  lastGoLiveCleanAt: number | null;
  perfTelemetry: ServerPerfTelemetry | null;
  clientWorkerStats: ClientWorkerPerfStats;
  pushToast: (kind: ConsoleToast['kind'], title: string, detail?: string) => void;
  dismissToast: (id: string) => void;
  clearEventLogs: () => void;
  resetGiftCookieAlert: () => void;
  reconnectWs: () => void;
  refreshRankings: () => Promise<void>;
  fetchHostWallets: (query?: string, limit?: number) => Promise<HostWalletListResponse | null>;
  adjustHostWallet: (req: HostWalletAdjustRequest) => Promise<HostWalletAdjustResponse | null>;
  refreshBgmCatalog: (showToast?: boolean) => Promise<BgmCatalogResponse | null>;
  controlBgm: (req: HostBgmControlRequest, label?: string) => Promise<boolean>;
  fetchPatterns: () => Promise<readonly TechnicalPatternDefinition[]>;
  triggerPattern: (req: HostPatternTriggerRequest, label?: string) => Promise<boolean>;
  updateRules: (req: HostRulesUpdateRequest, label?: string) => Promise<boolean>;
  triggerEvent: (req: HostTriggerEventRequest, label?: string) => Promise<boolean>;
  nudgePrice: (req: HostPriceNudgeOrSpectacleRequest, label?: string) => Promise<boolean>;
  controlRound: (req: HostRoundControlRequest, label?: string) => Promise<boolean>;
  goLiveClean: (includeHostTestUsers?: boolean) => Promise<boolean>;
  updateSimulator: (req: HostSimulatorUpdateRequest, silent?: boolean) => Promise<boolean>;
  injectAction: (req: HostInjectActionRequest, label?: string) => Promise<boolean>;
  fetchCdpConfig: () => Promise<CdpCollectorConfig>;
  connectBridge: (config: BridgeConnectRequest) => Promise<boolean>;
  disconnectBridge: () => Promise<boolean>;
  configureBridge: (config: BridgeConnectRequest) => Promise<boolean>;
  stopBridge: () => Promise<boolean>;
}

export function useConsoleApi(): UseConsoleApiResult {
  const [wsState, setWsState] = useState<WsConnectionState>('CONNECTING');
  const [snapshot, setSnapshot] = useState<GameStateSnapshot | null>(null);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatusSummary | null>(null);
  const [careerLeaderboard, setCareerLeaderboard] = useState<CareerLeaderboardEntry[]>([]);
  const [wealthLeaderboard, setWealthLeaderboard] = useState<WealthLeaderboardEntry[]>([]);
  const [roundHistory, setRoundHistory] = useState<RoundHistoryRow[]>([]);
  const [eventLogs, setEventLogs] = useState<ConsoleEventLogEntry[]>([]);
  const [recentEffects, setRecentEffects] = useState<StageEffectEvent[]>([]);
  const [stocks, setStocks] = useState<readonly StockDefinition[]>(STOCK_CATALOG);
  const [eventTemplates, setEventTemplates] =
    useState<readonly MarketEventTemplate[]>(MARKET_EVENT_TEMPLATES);
  const [patterns, setPatterns] = useState<readonly TechnicalPatternDefinition[]>(
    TECHNICAL_PATTERN_CATALOG
  );
  const [gifts, setGifts] = useState<readonly KnownDouyinGift[]>(KNOWN_DOUYIN_GIFTS);
  const [bgmCatalog, setBgmCatalog] = useState<BgmCatalogResponse>({
    tracks: [],
    directory: 'bgm',
    scannedAt: 0,
  });
  const [toasts, setToasts] = useState<ConsoleToast[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [lastGoLiveCleanAt, setLastGoLiveCleanAt] = useState<number | null>(null);
  const [perfTelemetry, setPerfTelemetry] = useState<ServerPerfTelemetry | null>(null);
  const [clientWorkerStats, setClientWorkerStats] = useState<ClientWorkerPerfStats>(() =>
    getClientWorkerPerfStats()
  );
  const goLiveCleanTimerRef = useRef<number | null>(null);
  const lastSnapshotRef = useRef<GameStateSnapshot | null>(null);

  // Real-chat-seen-without-gift telemetry for Tab 3 sessionid_ss Cookie reminder
  const [realChatCount, setRealChatCount] = useState(0);
  const [realGiftCount, setRealGiftCount] = useState(0);
  const [firstRealChatAt, setFirstRealChatAt] = useState<number | null>(null);
  const [cookieClockNow, setCookieClockNow] = useState<number>(() => Date.now());

  const socketControllerRef = useRef<ConsoleSocketController | null>(null);
  const logSeqRef = useRef(0);
  const lastRoundIdRef = useRef<number | null>(null);
  const lastPhaseRef = useRef<string | null>(null);

  // Tick every second only while real Douyin chats have arrived and 0 real gifts have been observed
  useEffect(() => {
    if (firstRealChatAt === null || realGiftCount > 0) return;
    setCookieClockNow(Date.now());
    const id = window.setInterval(() => {
      setCookieClockNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [firstRealChatAt, realGiftCount]);

  const giftCookieAlert: RealGiftCookieAlertState = useMemo(() => {
    const elapsedSecWithoutGift =
      firstRealChatAt !== null && realGiftCount === 0
        ? Math.max(0, Math.floor((cookieClockNow - firstRealChatAt) / 1000))
        : 0;
    const shouldWarnMissingGiftCookie =
      realGiftCount === 0 &&
      realChatCount > 0 &&
      (elapsedSecWithoutGift >= REAL_CHAT_NO_GIFT_WARN_SEC ||
        realChatCount >= REAL_CHAT_NO_GIFT_WARN_COUNT);

    return {
      realChatCount,
      realGiftCount,
      firstRealChatAt,
      elapsedSecWithoutGift,
      shouldWarnMissingGiftCookie,
    };
  }, [realChatCount, realGiftCount, firstRealChatAt, cookieClockNow]);

  const resetGiftCookieAlert = useCallback(() => {
    setRealChatCount(0);
    setRealGiftCount(0);
    setFirstRealChatAt(null);
  }, []);

  useEffect(() => {
    return () => {
      if (goLiveCleanTimerRef.current !== null) {
        window.clearTimeout(goLiveCleanTimerRef.current);
      }
    };
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (kind: ConsoleToast['kind'], title: string, detail?: string) => {
      const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const entry: ConsoleToast = {
        id,
        kind,
        title,
        detail,
        createdAt: Date.now(),
      };
      setToasts((prev) => [entry, ...prev].slice(0, MAX_TOASTS));
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, TOAST_TTL_MS);
    },
    []
  );

  const fetchPatterns = useCallback(async (): Promise<readonly TechnicalPatternDefinition[]> => {
    const res = await apiRequest<TechnicalPatternDefinition[]>('/api/patterns');
    if (res.ok && Array.isArray(res.data) && res.data.length > 0) {
      setPatterns(res.data);
      return res.data;
    }
    return TECHNICAL_PATTERN_CATALOG;
  }, []);

  const refreshBgmCatalog = useCallback(
    async (showToast = false): Promise<BgmCatalogResponse | null> => {
      setBusyKey('bgm:refresh');
      const res = await apiRequest<BgmCatalogResponse>('/api/bgm/list');
      setBusyKey((curr) => (curr === 'bgm:refresh' ? null : curr));
      if (res.ok && res.data && Array.isArray(res.data.tracks)) {
        setBgmCatalog(res.data);
        if (showToast) {
          pushToast('success', `曲库已刷新 · 共 ${res.data.tracks.length} 首 BGM`);
        }
        return res.data;
      }
      if (showToast) {
        pushToast('error', '刷新 BGM 曲库失败', res.error);
      }
      return null;
    },
    [pushToast]
  );

  const fetchRankingsAndHistory = useCallback(async () => {
    const [careerRes, wealthRes, historyRes] = await Promise.all([
      apiRequest<CareerLeaderboardEntry[]>('/api/leaderboard/career?limit=30'),
      apiRequest<WealthLeaderboardEntry[]>('/api/leaderboard/wealth?limit=30'),
      apiRequest<Record<string, unknown>[]>('/api/rounds/history?limit=20'),
    ]);
    if (careerRes.ok && Array.isArray(careerRes.data)) {
      setCareerLeaderboard(careerRes.data);
    }
    if (wealthRes.ok && Array.isArray(wealthRes.data)) {
      setWealthLeaderboard(wealthRes.data);
    }
    if (historyRes.ok && Array.isArray(historyRes.data)) {
      setRoundHistory(historyRes.data.map(normalizeRoundHistoryRow));
    }
  }, []);

  // Initial REST hydration (state, catalogs, TA patterns, BGM catalog, rankings, bridge status)
  useEffect(() => {
    let active = true;
    const hydrate = async () => {
      const [stateRes, bridgeRes, stocksRes, tplRes, giftsRes, patternsRes, bgmRes] =
        await Promise.all([
          apiRequest<GameStateSnapshot>('/api/state'),
          apiRequest<BridgeStatusSummary>('/api/bridge/status'),
          apiRequest<StockDefinition[]>('/api/stocks'),
          apiRequest<MarketEventTemplate[]>('/api/events/templates'),
          apiRequest<KnownDouyinGift[]>('/api/gifts'),
          apiRequest<TechnicalPatternDefinition[]>('/api/patterns'),
          apiRequest<BgmCatalogResponse>('/api/bgm/list'),
        ]);
      if (!active) return;
      if (stateRes.ok && stateRes.data) {
        lastSnapshotRef.current = stateRes.data;
        setSnapshot(stateRes.data);
        setBridgeStatus((prev) =>
          isSameConsoleBridgeStatus(prev, stateRes.data!.bridge) ? prev : stateRes.data!.bridge
        );
        setLastSyncAt(Date.now());
      }
      if (bridgeRes.ok && bridgeRes.data) {
        setBridgeStatus((prev) =>
          isSameConsoleBridgeStatus(prev, bridgeRes.data!) ? prev : bridgeRes.data!
        );
      }
      if (stocksRes.ok && Array.isArray(stocksRes.data) && stocksRes.data.length > 0) {
        setStocks(stocksRes.data);
      }
      if (tplRes.ok && Array.isArray(tplRes.data) && tplRes.data.length > 0) {
        setEventTemplates(tplRes.data);
      }
      if (giftsRes.ok && Array.isArray(giftsRes.data) && giftsRes.data.length > 0) {
        setGifts(giftsRes.data);
      }
      if (
        patternsRes.ok &&
        Array.isArray(patternsRes.data) &&
        patternsRes.data.length > 0
      ) {
        setPatterns(patternsRes.data);
      }
      if (bgmRes.ok && bgmRes.data && Array.isArray(bgmRes.data.tracks)) {
        setBgmCatalog(bgmRes.data);
      }
      await fetchRankingsAndHistory();
    };
    void hydrate();
    return () => {
      active = false;
    };
  }, [fetchRankingsAndHistory]);

  // Refresh round history & career leaderboard whenever roundId changes or phase enters SETTLEMENT
  const currentRoundId = snapshot?.roundId ?? null;
  const currentPhase = snapshot?.phase ?? null;
  useEffect(() => {
    if (currentRoundId === null || currentPhase === null) return;
    const roundChanged =
      lastRoundIdRef.current !== null && lastRoundIdRef.current !== currentRoundId;
    const enteredSettlement =
      lastPhaseRef.current !== null &&
      lastPhaseRef.current !== 'SETTLEMENT' &&
      currentPhase === 'SETTLEMENT';
    if (roundChanged || enteredSettlement) {
      void fetchRankingsAndHistory();
    }
    lastRoundIdRef.current = currentRoundId;
    lastPhaseRef.current = currentPhase;
  }, [currentRoundId, currentPhase, fetchRankingsAndHistory]);

  // Lightweight 5s multi-core telemetry polling (GET /api/perf), gracefully ignoring 404/network errors
  useEffect(() => {
    let active = true;
    let inFlight = false;

    const pollPerf = async () => {
      if (!active) return;
      const nextClientStats = getClientWorkerPerfStats();
      setClientWorkerStats((prev) =>
        prev.workerModeActive === nextClientStats.workerModeActive &&
        prev.activeWorkerSockets === nextClientStats.activeWorkerSockets &&
        prev.fallbackSockets === nextClientStats.fallbackSockets &&
        prev.sharedChannels === nextClientStats.sharedChannels &&
        prev.sharedSubscribers === nextClientStats.sharedSubscribers &&
        prev.parsedCount === nextClientStats.parsedCount &&
        prev.coalescedDropped === nextClientStats.coalescedDropped &&
        prev.dedupedSnapshots === nextClientStats.dedupedSnapshots &&
        Math.abs(prev.avgParseMs - nextClientStats.avgParseMs) < 0.01
          ? prev
          : nextClientStats
      );
      if (inFlight) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      inFlight = true;
      try {
        const res = await fetch('/api/perf', { cache: 'no-store' });
        if (!active) return;
        if (!res.ok) return;
        const json = (await res.json()) as ApiResponse<ServerPerfTelemetry>;
        if (!active) return;
        if (
          json &&
          json.ok &&
          json.data &&
          typeof json.data === 'object' &&
          typeof json.data.cpuCores === 'number'
        ) {
          setPerfTelemetry(json.data);
        }
      } catch {
        // Gracefully ignore missing endpoint / transient network error
      } finally {
        inFlight = false;
      }
    };

    void pollPerf();
    const id = window.setInterval(() => {
      void pollPerf();
    }, PERF_POLL_INTERVAL_MS);

    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);

  // Worker-backed WebSocket connection to /ws/console with 40s liveness watchdog & /studio snapshot dedup
  useEffect(() => {
    let active = true;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/console`;

    const applySnapshot = (nextSnap: GameStateSnapshot, allowDedup: boolean) => {
      if (!active) return;
      if (allowDedup && isSameSnapshotTick(lastSnapshotRef.current, nextSnap)) {
        recordDedupedSnapshot();
        return;
      }
      lastSnapshotRef.current = nextSnap;
      setSnapshot(nextSnap);
      setBridgeStatus((prev) =>
        isSameConsoleBridgeStatus(prev, nextSnap.bridge) ? prev : nextSnap.bridge
      );
      setLastSyncAt(Date.now());
    };

    // In /studio split view, receive off-thread parsed snapshots already decoded by /ws/stage worker
    const unsubscribeSharedSnapshots = subscribeSharedSnapshots((sharedSnap) => {
      applySnapshot(sharedSnap, true);
    }, wsUrl);

    const controller = subscribeSharedStream(wsUrl, {
      heartbeatMs: CONSOLE_WS_HEARTBEAT_INTERVAL_MS,
      livenessMs: CONSOLE_WS_LIVENESS_TIMEOUT_MS,
      reconnectBaseMs: 1000,
      reconnectFactor: 1.5,
      reconnectMaxMs: 8000,
      initialRequests: [
        { type: 'request:snapshot' },
        { type: 'request:career_leaderboard', limit: 30 },
        { type: 'request:wealth_leaderboard', limit: 30 },
      ],
      createFallback: (fbCallbacks) =>
        createConsoleSocketConnection(wsUrl, {
          onStateChange: (consoleState) =>
            fbCallbacks.onStateChange(mapConsoleStateToWorkerState(consoleState)),
          onMessage: fbCallbacks.onMessage,
        }),
      onStateChange: (workerState) => {
        if (!active) return;
        const nextState = mapWorkerStateToConsoleState(workerState);
        setWsState((prev) => (prev === nextState ? prev : nextState));
      },
      onMessage: (msg) => {
        if (!active) return;
        switch (msg.type) {
          case 'state:snapshot':
            applySnapshot(msg.payload, true);
            break;
          case 'bridge:status':
            setBridgeStatus((prev) =>
              isSameConsoleBridgeStatus(prev, msg.payload) ? prev : msg.payload
            );
            break;
          case 'career:leaderboard':
            if (Array.isArray(msg.payload)) {
              setCareerLeaderboard(msg.payload);
            }
            break;
          case 'wealth:leaderboard':
            if (Array.isArray(msg.payload)) {
              setWealthLeaderboard(msg.payload);
            }
            break;
          case 'stage:effect':
            setRecentEffects((prev) => [msg.payload, ...prev].slice(0, MAX_STAGE_EFFECTS));
            break;
          case 'console:event_log': {
            const ev = msg.payload;
            const now = Date.now();
            logSeqRef.current += 1;
            const entry: ConsoleEventLogEntry = {
              localId: `ev_${logSeqRef.current}_${ev.msgId}`,
              receivedAt: now,
              event: ev,
            };
            setEventLogs((prev) => [entry, ...prev].slice(0, MAX_EVENT_LOG_ENTRIES));

            // Track real Douyin chat without gifts for sessionid_ss Cookie reminder
            const isRealSource =
              ev.source !== 'simulator' && ev.source !== 'host-console';
            if (isRealSource) {
              if (ev.type === 'CHAT') {
                setRealChatCount((c) => c + 1);
                setFirstRealChatAt((prev) => prev ?? now);
              } else if (ev.type === 'GIFT') {
                setRealGiftCount((c) => c + 1);
              }
            }
            break;
          }
          case 'pong':
            break;
        }
      },
    });
    socketControllerRef.current = controller;

    return () => {
      active = false;
      unsubscribeSharedSnapshots();
      socketControllerRef.current = null;
      controller.dispose();
    };
  }, []);

  const reconnectWs = useCallback(() => {
    socketControllerRef.current?.reconnect();
    pushToast('info', '正在重新连接导播频道');
  }, [pushToast]);

  const clearEventLogs = useCallback(() => {
    setEventLogs([]);
  }, []);

  const runAction = useCallback(
    async <T,>(
      key: string,
      path: string,
      body: unknown,
      successTitle: string | null,
      detail?: string
    ): Promise<{ ok: boolean; data?: T }> => {
      setBusyKey(key);
      const res = await apiRequest<T>(path, {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      });
      setBusyKey((curr) => (curr === key ? null : curr));
      if (res.ok) {
        if (successTitle) pushToast('success', successTitle, detail);
        return { ok: true, data: res.data };
      }
      pushToast('error', '指令执行失败', res.error);
      return { ok: false };
    },
    [pushToast]
  );

  const triggerPattern = useCallback(
    async (req: HostPatternTriggerRequest, label?: string): Promise<boolean> => {
      const key = `pattern:${req.patternId}`;
      const res = await runAction(
        key,
        '/api/host/pattern',
        req,
        `走势已切入 · ${label ?? req.patternId}`
      );
      return res.ok;
    },
    [runAction]
  );

  const updateRules = useCallback(
    async (req: HostRulesUpdateRequest, label?: string): Promise<boolean> => {
      const key = `rules:${
        req.requireFollowToTrade !== undefined
          ? 'follow'
          : req.autoReplyEnabled !== undefined
            ? 'autoReply'
            : 'cooldown'
      }`;
      const res = await runAction(
        key,
        '/api/host/rules',
        req,
        label ?? '直播间规则已更新'
      );
      return res.ok;
    },
    [runAction]
  );

  const triggerEvent = useCallback(
    async (req: HostTriggerEventRequest, label?: string): Promise<boolean> => {
      const key = `event:${req.templateId ?? 'custom'}`;
      const res = await runAction(
        key,
        '/api/host/event',
        req,
        `已触发事件 · ${label ?? req.custom?.title ?? req.templateId ?? '自定义热讯'}`
      );
      return res.ok;
    },
    [runAction]
  );

  const nudgePrice = useCallback(
    async (req: HostPriceNudgeOrSpectacleRequest, label?: string): Promise<boolean> => {
      if (req.action) {
        const key = `spectacle:${req.action}`;
        const res = await runAction<HostSpectacleResponseData>(
          key,
          '/api/host/spectacle',
          { action: req.action },
          null
        );
        if (res.ok) {
          const data = res.data;
          if (data?.skipped) {
            pushToast(
              'info',
              `${label ?? req.action}已跳过`,
              data.skipReason ?? '当前处于准备或结算阶段，仅在对战进行中支持全屏聚焦特写'
            );
            return false;
          }
          const title = `${label ?? req.action}已触发`;
          let detail: string | undefined;
          if (data) {
            if (req.action === 'NEEDLE_UP' && data.spikePrice !== undefined) {
              detail = `向上能量突刺 ${data.spikePrice.toFixed(1)} 点 → 即将平滑回弹`;
            } else if (req.action === 'NEEDLE_DOWN' && data.spikePrice !== undefined) {
              detail = `向下能量突刺 ${data.spikePrice.toFixed(1)} 点 → 即将急速回弹`;
            } else if (req.action === 'BREAK_HIGH') {
              detail = `能量冲破至 ${data.currentPrice.toFixed(1)} 点`;
            } else if (req.action === 'BREAK_LOW') {
              detail = `能量下探至 ${data.currentPrice.toFixed(1)} 点`;
            } else if (req.action === 'REPLAY_INTRO') {
              detail = '已向舞台广播新局开场动画（不影响当前积分与能量）';
            } else if (req.action === 'SURGE_ZOOM_UP') {
              detail = '已向舞台广播上冲全屏聚焦特写（不影响当前积分与能量）';
            } else if (req.action === 'SURGE_ZOOM_DOWN') {
              detail = '已向舞台广播下压全屏聚焦特写（不影响当前积分与能量）';
            }
          }
          pushToast('success', title, detail);
        }
        return res.ok;
      }

      const key = `nudge:${req.preset ?? req.deltaPct ?? 'delta'}`;
      const res = await runAction(
        key,
        '/api/host/nudge',
        req,
        `赛场推力生效 · ${label ?? req.preset ?? `${((req.deltaPct ?? 0) * 100).toFixed(1)}%`}`
      );
      return res.ok;
    },
    [runAction, pushToast]
  );

  const controlRound = useCallback(
    async (req: HostRoundControlRequest, label?: string): Promise<boolean> => {
      const key = `round:${req.action}:${req.phase ?? req.stockCode ?? ''}`;
      const res = await runAction(
        key,
        '/api/host/round',
        req,
        label ?? `回合指令已发送 (${req.action})`
      );
      if (
        res.ok &&
        (req.action === 'RESET_SEASON' ||
          req.action === 'NEXT_ROUND' ||
          req.action === 'GO_LIVE_CLEAN')
      ) {
        void fetchRankingsAndHistory();
      }
      return res.ok;
    },
    [runAction, fetchRankingsAndHistory]
  );

  const goLiveClean = useCallback(
    async (includeHostTestUsers = true): Promise<boolean> => {
      const key = 'round:GO_LIVE_CLEAN:';
      setBusyKey(key);
      const res = await apiRequest<GoLiveCleanResponseData>(
        GO_LIVE_CLEAN_ENDPOINT,
        {
          method: 'POST',
          body: JSON.stringify(buildGoLiveCleanRequest(includeHostTestUsers)),
        }
      );
      setBusyKey((curr) => (curr === key ? null : curr));

      if (!res.ok) {
        pushToast('error', '正式开播清场失败', res.error);
        return false;
      }

      const data = res.data;
      if (data?.snapshot) {
        lastSnapshotRef.current = data.snapshot;
        setSnapshot(data.snapshot);
        setBridgeStatus((prev) =>
          isSameConsoleBridgeStatus(prev, data.snapshot!.bridge) ? prev : data.snapshot!.bridge
        );
        setLastSyncAt(Date.now());
      }

      const purgedParts: string[] = [];
      if (typeof data?.purgedBots === 'number') {
        purgedParts.push(`清空模拟观众 ${data.purgedBots} 人`);
      }
      if (typeof data?.purgedTestUsers === 'number' && data.purgedTestUsers > 0) {
        purgedParts.push(`测试角色 ${data.purgedTestUsers} 人`);
      }
      const roundTag =
        typeof data?.roundId === 'number' ? `开启第 #${data.roundId} 局` : '已开启纯净新局';
      const detail =
        purgedParts.length > 0
          ? `${purgedParts.join('、')} · ${roundTag} · 真观众永久积分已保留`
          : '已关闭模拟观众、清场测试角色并开启纯净新局，真观众永久积分已保留';

      pushToast('success', GO_LIVE_CLEAN_SUCCESS_TOAST, detail);
      setLastGoLiveCleanAt(Date.now());
      if (goLiveCleanTimerRef.current !== null) {
        window.clearTimeout(goLiveCleanTimerRef.current);
      }
      goLiveCleanTimerRef.current = window.setTimeout(() => {
        setLastGoLiveCleanAt(null);
      }, 5000);
      void fetchRankingsAndHistory();
      return true;
    },
    [pushToast, fetchRankingsAndHistory]
  );

  const updateSimulator = useCallback(
    async (req: HostSimulatorUpdateRequest, silent = false): Promise<boolean> => {
      const autoClearingBots = req.enabled === false && req.clearBots !== false;
      const res = await runAction(
        'simulator',
        '/api/host/simulator',
        req,
        silent
          ? null
          : autoClearingBots
            ? '已关闭模拟观众并自动清空场上 AI 角色'
            : '模拟器参数已更新',
        !silent && autoClearingBots
          ? '真实观众席位与永久积分已保留'
          : undefined
      );
      return res.ok;
    },
    [runAction]
  );

  const injectAction = useCallback(
    async (req: HostInjectActionRequest, label?: string): Promise<boolean> => {
      const key = `inject:${req.kind}`;
      const res = await runAction(
        key,
        '/api/host/inject',
        req,
        label ?? `已注入 ${req.nickname} · ${req.kind}`
      );
      return res.ok;
    },
    [runAction]
  );

  const controlBgm = useCallback(
    async (req: HostBgmControlRequest, label?: string): Promise<boolean> => {
      const key = `bgm:${req.action}`;
      const defaultTitle =
        req.action === 'TRIGGER_UP'
          ? '已触发上冲高燃 BGM 律动'
          : req.action === 'TRIGGER_DOWN'
            ? '已触发下压高燃 BGM 律动'
            : '已停止舞台 BGM';
      const res = await runAction<{ action: string; tracksCount?: number }>(
        key,
        '/api/host/bgm',
        req,
        label ?? defaultTitle
      );
      return res.ok;
    },
    [runAction]
  );

  const connectBridge = useCallback(
    async (config: BridgeConnectRequest): Promise<boolean> => {
      const adapterName: string = config.adapter;
      const isCdpDirect = adapterName === 'cdp-direct';
      const successTitle = isCdpDirect
        ? config.headless === false
          ? '已打开可见窗口登录/验证'
          : '已启动内置无视频自动直抓'
        : `数据源已切换为 ${adapterName}`;
      const detail = isCdpDirect
        ? config.roomId
          ? `房间 ${config.roomId}${config.autoStart ? ' · 已开启自动绑定' : ''}`
          : undefined
        : config.wsUrl || config.roomId || undefined;

      const res = await runAction<BridgeStatusSummary>(
        'bridge:configure',
        BRIDGE_CONNECT_ENDPOINT,
        config,
        successTitle,
        detail
      );
      if (res.ok) {
        resetGiftCookieAlert();
        if (res.data && typeof res.data === 'object' && 'state' in res.data) {
          setBridgeStatus(res.data);
        }
      }
      return res.ok;
    },
    [runAction, resetGiftCookieAlert]
  );

  const disconnectBridge = useCallback(async (): Promise<boolean> => {
    const key = 'bridge:stop';
    setBusyKey(key);
    let res = await apiRequest<BridgeStatusSummary>(BRIDGE_DISCONNECT_ENDPOINT, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok && res.status === 404) {
      res = await apiRequest<BridgeStatusSummary>('/api/bridge/stop', {
        method: 'POST',
        body: JSON.stringify({}),
      });
    }
    setBusyKey((curr) => (curr === key ? null : curr));
    if (res.ok) {
      pushToast('success', '已断开外部抖音连接');
      resetGiftCookieAlert();
      if (res.data && typeof res.data === 'object' && 'state' in res.data) {
        setBridgeStatus(res.data);
      }
      return true;
    }
    pushToast('error', '指令执行失败', res.error);
    return false;
  }, [pushToast, resetGiftCookieAlert]);

  const fetchHostWallets = useCallback(
    async (query?: string, limit?: number): Promise<HostWalletListResponse | null> => {
      const res = await fetchHostWalletsApi(query, limit);
      if (res.ok && res.data) {
        return res.data;
      }
      pushToast('error', '读取本地人物库失败', res.error);
      return null;
    },
    [pushToast]
  );

  const adjustHostWallet = useCallback(
    async (req: HostWalletAdjustRequest): Promise<HostWalletAdjustResponse | null> => {
      const key = `wallet:adjust:${req.canonicalId}`;
      setBusyKey(key);
      const res = await adjustHostWalletApi(req);
      setBusyKey((curr) => (curr === key ? null : curr));
      if (res.ok && res.data) {
        const toast = formatHostWalletAdjustSuccessToast(res.data);
        pushToast('success', toast.title, toast.detail);
        void fetchRankingsAndHistory();
        return res.data;
      }
      pushToast('error', '积分修改失败', res.error);
      return null;
    },
    [pushToast, fetchRankingsAndHistory]
  );

  return {
    wsState,
    snapshot,
    bridgeStatus,
    careerLeaderboard,
    wealthLeaderboard,
    roundHistory,
    eventLogs,
    recentEffects,
    stocks,
    eventTemplates,
    patterns,
    gifts,
    bgmCatalog,
    giftCookieAlert,
    toasts,
    busyKey,
    lastSyncAt,
    lastGoLiveCleanAt,
    perfTelemetry,
    clientWorkerStats,
    pushToast,
    dismissToast,
    clearEventLogs,
    resetGiftCookieAlert,
    reconnectWs,
    refreshRankings: fetchRankingsAndHistory,
    fetchHostWallets,
    adjustHostWallet,
    refreshBgmCatalog,
    controlBgm,
    fetchPatterns,
    triggerPattern,
    updateRules,
    triggerEvent,
    nudgePrice,
    controlRound,
    goLiveClean,
    updateSimulator,
    injectAction,
    fetchCdpConfig,
    connectBridge,
    disconnectBridge,
    configureBridge: connectBridge,
    stopBridge: disconnectBridge,
  };
}
