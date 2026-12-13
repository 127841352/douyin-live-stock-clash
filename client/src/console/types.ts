import type { LiveEvent } from '@livestock/shared';

export type ConsoleTabId = 'market' | 'playground' | 'bridge' | 'obs';

export type WsConnectionState = 'CONNECTING' | 'OPEN' | 'RECONNECTING' | 'CLOSED';

export interface RoundHistoryRow {
  roundId: number;
  stockCode: string;
  stockName: string;
  openPrice: number;
  closePrice: number;
  changePct: number;
  totalVolume: number;
  totalTrades: number;
  winnerUserId?: string;
  winnerNickname?: string;
  winnerRoi?: number;
  finishedAt: number;
}

export interface ConsoleEventLogEntry {
  localId: string;
  receivedAt: number;
  event: LiveEvent;
}

export interface ConsoleToast {
  id: string;
  kind: 'success' | 'error' | 'info' | 'warning';
  title: string;
  detail?: string;
  createdAt: number;
}

export interface RealGiftCookieAlertState {
  /** Number of real (non-simulator, non-host-console) CHAT messages observed */
  realChatCount: number;
  /** Number of real GIFT messages observed */
  realGiftCount: number;
  /** Timestamp when first real CHAT arrived with 0 gifts */
  firstRealChatAt: number | null;
  /** Elapsed seconds since first real CHAT arrived without any gift */
  elapsedSecWithoutGift: number;
  /** True when real Douyin chat is flowing with 0 gifts, warranting a sessionid_ss reminder */
  shouldWarnMissingGiftCookie: boolean;
}

export interface ServerWorkerPoolTelemetry {
  cpuCores?: number;
  workerCount: number;
  activeWorkers: number;
  busyWorkers?: number;
  queuedTasks?: number;
  completedTasks?: number;
  failedTasks?: number;
  inlineFallbacks?: number;
  avgTaskMs?: number;
  p95TaskMs?: number;
}

export interface ServerPerfTelemetry {
  cpuCores: number;
  uvThreadpoolSize?: number;
  uptimeSec?: number;
  memoryMb?: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
  };
  eventLoopLagMs?: {
    mean: number;
    p95: number;
    max: number;
  };
  tickMs?: {
    avg: number;
    p95: number;
    max: number;
    count: number;
  };
  clients?: {
    stage: number;
    console: number;
    bridge: number;
    dycast: number;
  };
  traders?: number;
  workerPool?: ServerWorkerPoolTelemetry;
}
