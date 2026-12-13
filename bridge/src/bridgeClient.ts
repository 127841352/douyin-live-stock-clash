/**
 * Bridge Daemon Client (`@livestock/bridge` <-> `@livestock/server` `/ws/bridge`).
 *
 * - Maintains an auto-reconnecting WebSocket to `/ws/bridge`.
 * - Sends `bridge:hello` on connect with supported adapter capabilities.
 * - Accepts live remote reconfiguration via `bridge:configure` / `bridge:stop`
 *   from the Host Director Console as well as initial CLI config.
 * - Batches outbound `LiveEvent[]` every ~100ms over `bridge:events`.
 * - Emits `bridge:status` on state transitions and periodic heartbeats.
 */

import crypto from 'node:crypto';
import WebSocket, { type RawData } from 'ws';
import type {
  BridgeAdapterConfig,
  BridgeStatusSummary,
  BridgeToServerMessage,
  LiveEvent,
  ServerToBridgeMessage,
} from '@livestock/shared';
import {
  BRIDGE_WS_HANDSHAKE_TIMEOUT_MS,
  BRIDGE_WS_MAX_PAYLOAD_BYTES,
  computeBackoffMs,
  rawDataToString,
  validateWsUrl,
  type AdapterStatusEvent,
  type BridgeAdapter,
} from './adapters/baseAdapter.js';
import { DouyinBarrageGrabAdapter } from './adapters/barrageGrabAdapter.js';
import { DouyinLiveGoAdapter } from './adapters/douyinLiveGoAdapter.js';
import { DyhubAdapter } from './adapters/dyhubAdapter.js';
import { isRecord, safeJsonParse } from './parsers/common.js';

export const DEFAULT_SERVER_BRIDGE_WS = 'ws://127.0.0.1:3001/ws/bridge';
export const DEFAULT_SERVER_LIVENESS_TIMEOUT_MS = 45_000;
export const MAX_RECENT_EVENT_TIMESTAMPS = 20_000;
const EVENT_RATE_WINDOW_MS = 10_000;
const OVERFLOW_WARN_INTERVAL_MS = 5_000;
export const SUPPORTED_OUTBOUND_ADAPTERS = [
  'douyin-barrage-grab',
  'dyhub',
  'douyin-live-go',
] as const;

export interface BridgeDaemonClientOptions {
  serverWsUrl?: string;
  bridgeId?: string;
  initialConfig?: BridgeAdapterConfig;
  batchFlushMs?: number;
  maxBatchSize?: number;
  maxQueueSize?: number;
  statusHeartbeatMs?: number;
  serverPingMs?: number;
  serverLivenessTimeoutMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  logger?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export class BridgeDaemonClient {
  public readonly bridgeId: string;
  private readonly serverWsUrl: string;
  private readonly batchFlushMs: number;
  private readonly maxBatchSize: number;
  private readonly maxQueueSize: number;
  private readonly statusHeartbeatMs: number;
  private readonly serverPingMs: number;
  private readonly serverLivenessTimeoutMs: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly log: (level: 'info' | 'warn' | 'error', message: string) => void;

  private serverWs: WebSocket | null = null;
  private activeAdapter: BridgeAdapter | null = null;
  private activeConfig: BridgeAdapterConfig | null = null;
  private adapterStatus: AdapterStatusEvent = {
    state: 'DISCONNECTED',
    adapter: 'simulator',
  };

  private eventQueue: LiveEvent[] = [];
  private recentEventTimestamps: number[] = [];
  private recentEventHead = 0;
  private recentEventCount = 0;
  private lastOverflowWarnAt = -Infinity;
  private droppedSinceLastOverflowWarn = 0;
  private eventsReceived = 0;
  private lastEventAt?: number;
  private lastServerActivityAt = 0;
  private stopped = true;
  private serverReconnectAttempt = 0;

  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private livenessTimer: ReturnType<typeof setInterval> | null = null;
  private serverReconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options?: BridgeDaemonClientOptions) {
    this.serverWsUrl = options?.serverWsUrl?.trim() || DEFAULT_SERVER_BRIDGE_WS;
    this.bridgeId =
      options?.bridgeId || `bridge-${crypto.randomBytes(4).toString('hex')}`;
    this.batchFlushMs = options?.batchFlushMs ?? 100;
    this.maxBatchSize = options?.maxBatchSize ?? 50;
    this.maxQueueSize = options?.maxQueueSize ?? 2_000;
    this.statusHeartbeatMs = options?.statusHeartbeatMs ?? 5_000;
    this.serverPingMs = options?.serverPingMs ?? 15_000;
    this.serverLivenessTimeoutMs =
      options?.serverLivenessTimeoutMs ?? DEFAULT_SERVER_LIVENESS_TIMEOUT_MS;
    this.reconnectBaseMs = options?.reconnectBaseMs ?? 1_000;
    this.reconnectMaxMs = options?.reconnectMaxMs ?? 15_000;
    this.log =
      options?.logger ??
      ((level, msg) => {
        const prefix = `[livestock-bridge ${new Date().toISOString()}]`;
        if (level === 'error') console.error(`${prefix} ${msg}`);
        else if (level === 'warn') console.warn(`${prefix} ${msg}`);
        else console.log(`${prefix} ${msg}`);
      });

    if (options?.initialConfig) {
      this.activeConfig = { ...options.initialConfig };
    }
  }

  public start(): void {
    if (!this.stopped) return;
    this.stopped = false;

    this.startPeriodicLoops();
    this.connectToServer();

    if (this.activeConfig) {
      this.configureAdapter(this.activeConfig);
    }
  }

  public stop(): void {
    this.stopped = true;
    this.stopPeriodicLoops();

    if (this.serverReconnectTimer) {
      clearTimeout(this.serverReconnectTimer);
      this.serverReconnectTimer = null;
    }

    // Stop active adapter silently so a shutting-down bridge process never emits
    // a trailing DISCONNECTED frame that clobbers the server's active mode.
    this.stopAdapter();

    // Flush any remaining queued events before closing server WS if open
    this.flushEventQueue();

    const ws = this.serverWs;
    this.serverWs = null;
    if (ws) {
      try {
        ws.removeAllListeners();
        if (
          ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING
        ) {
          ws.close(1000, 'Bridge daemon stopped');
        }
      } catch {
        // Ignore shutdown close errors
      }
    }
  }

  public configureAdapter(config: BridgeAdapterConfig): void {
    this.stopAdapter();
    this.activeConfig = { ...config };

    const isOutboundAdapter =
      config.adapter === 'douyin-barrage-grab' ||
      config.adapter === 'dyhub' ||
      config.adapter === 'douyin-live-go';

    if (isOutboundAdapter) {
      const hasCustomWsUrl =
        config.wsUrl !== undefined &&
        (typeof config.wsUrl !== 'string' || config.wsUrl.trim().length > 0);
      if (hasCustomWsUrl) {
        const validation = validateWsUrl(config.wsUrl);
        if (!validation.ok) {
          const errMsg =
            validation.error || `Invalid wsUrl: ${String(config.wsUrl)}`;
          this.log('error', `Rejected wsUrl for ${config.adapter}: ${errMsg}`);
          this.adapterStatus = {
            state: 'ERROR',
            adapter: config.adapter,
            ...(config.roomId ? { roomId: config.roomId } : {}),
            lastError: errMsg,
          };
          this.sendStatusToServer();
          return;
        }
      }
    }

    let createdAdapter: BridgeAdapter | null = null;
    const callbacks = {
      onEvents: (events: LiveEvent[]) => {
        if (createdAdapter && this.activeAdapter !== createdAdapter) return;
        this.enqueueEvents(events);
      },
      onStatus: (status: AdapterStatusEvent) => {
        // Guard against stale callbacks from a stopped/replaced adapter
        if (!createdAdapter || this.activeAdapter !== createdAdapter) return;
        this.adapterStatus = status;
        this.sendStatusToServer();
      },
      onLog: (level: 'info' | 'warn' | 'error', msg: string) =>
        this.log(level, msg),
    };

    switch (config.adapter) {
      case 'douyin-barrage-grab':
        createdAdapter = new DouyinBarrageGrabAdapter({
          config,
          callbacks,
        });
        this.activeAdapter = createdAdapter;
        createdAdapter.start();
        break;

      case 'dyhub':
        createdAdapter = new DyhubAdapter({
          config,
          callbacks,
        });
        this.activeAdapter = createdAdapter;
        createdAdapter.start();
        break;

      case 'douyin-live-go':
        createdAdapter = new DouyinLiveGoAdapter({
          config,
          callbacks,
        });
        this.activeAdapter = createdAdapter;
        createdAdapter.start();
        break;

      case 'simulator':
      case 'dycast':
      case 'browser-ingest':
        // Server-side or inbound push modes do not need an outbound WS client here.
        // Stay in passive standby WITHOUT emitting a DISCONNECTED overwrite to server.
        this.log(
          'info',
          `Adapter set to "${config.adapter}" (handled directly by server; outbound bridge standby)`
        );
        this.adapterStatus = {
          state: 'DISCONNECTED',
          adapter: config.adapter,
          ...(config.roomId ? { roomId: config.roomId } : {}),
        };
        break;

      default:
        this.log('warn', `Unknown adapter requested: ${String(config.adapter)}`);
        this.adapterStatus = {
          state: 'ERROR',
          adapter: config.adapter,
          lastError: `Unsupported adapter: ${String(config.adapter)}`,
        };
        this.sendStatusToServer();
        break;
    }
  }

  public stopAdapter(): void {
    if (this.activeAdapter) {
      const adapter = this.activeAdapter;
      // Clear reference BEFORE stop() so synchronous DISCONNECTED callback does not
      // emit a trailing bridge:status overwrite to the server.
      this.activeAdapter = null;
      adapter.stop();
    }
    this.adapterStatus = {
      state: 'DISCONNECTED',
      adapter: this.activeConfig?.adapter ?? 'simulator',
    };
  }

  public isManagingOutboundAdapter(): boolean {
    return this.activeAdapter !== null;
  }

  public getLastServerActivityAt(): number {
    return this.lastServerActivityAt;
  }

  public getRecentEventWindowSize(): number {
    return this.recentEventCount;
  }

  public getStatusSummary(): Partial<BridgeStatusSummary> {
    const now = Date.now();
    this.pruneEventRateWindow(now);
    const eventsPerSec = Number((this.recentEventCount / 10).toFixed(2));
    return {
      state: this.adapterStatus.state,
      adapter: this.adapterStatus.adapter,
      ...(this.adapterStatus.endpoint
        ? { endpoint: this.adapterStatus.endpoint }
        : {}),
      ...(this.adapterStatus.roomId ? { roomId: this.adapterStatus.roomId } : {}),
      ...(this.lastEventAt !== undefined ? { lastEventAt: this.lastEventAt } : {}),
      eventsReceived: this.eventsReceived,
      eventsPerSec,
      ...(this.adapterStatus.lastError
        ? { lastError: this.adapterStatus.lastError }
        : {}),
    };
  }

  public enqueueEvents(events: LiveEvent[]): void {
    if (events.length === 0) return;
    const now = Date.now();
    this.lastEventAt = now;
    this.eventsReceived += events.length;
    this.pruneEventRateWindow(now);

    for (const evt of events) {
      this.eventQueue.push(evt);
      this.pushRecentEventTimestamp(now);
    }

    if (this.eventQueue.length > this.maxQueueSize) {
      const overflow = this.eventQueue.length - this.maxQueueSize;
      this.eventQueue.splice(0, overflow);
      this.droppedSinceLastOverflowWarn += overflow;

      if (now - this.lastOverflowWarnAt >= OVERFLOW_WARN_INTERVAL_MS) {
        const dropped = this.droppedSinceLastOverflowWarn;
        this.droppedSinceLastOverflowWarn = 0;
        this.lastOverflowWarnAt = now;
        this.log(
          'warn',
          `Outbound event queue overflow; dropped ${dropped} oldest events`
        );
      }
    }

    if (this.eventQueue.length >= this.maxBatchSize) {
      this.flushEventQueue();
    }
  }

  private flushEventQueue(): void {
    if (this.eventQueue.length === 0) return;
    if (!this.serverWs || this.serverWs.readyState !== WebSocket.OPEN) return;

    while (this.eventQueue.length > 0) {
      const batch = this.eventQueue.splice(0, this.maxBatchSize);
      this.sendToServer({
        type: 'bridge:events',
        events: batch,
      });
    }
  }

  private connectToServer(): void {
    if (this.stopped) return;

    const urlValidation = validateWsUrl(this.serverWsUrl);
    if (!urlValidation.ok) {
      this.log(
        'error',
        `Blocked server WS URL (${this.serverWsUrl}): ${urlValidation.error}`
      );
      return;
    }

    this.log('info', `Connecting to server bridge endpoint ${this.serverWsUrl}`);

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.serverWsUrl, {
        maxPayload: BRIDGE_WS_MAX_PAYLOAD_BYTES,
        handshakeTimeout: BRIDGE_WS_HANDSHAKE_TIMEOUT_MS,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log('error', `Invalid server WS URL (${this.serverWsUrl}): ${msg}`);
      this.scheduleServerReconnect();
      return;
    }

    this.serverWs = socket;

    socket.on('open', () => {
      if (this.serverWs !== socket || this.stopped) return;
      this.serverReconnectAttempt = 0;
      this.lastServerActivityAt = Date.now();
      this.log('info', `Connected to @livestock/server (${this.bridgeId})`);

      this.sendToServer({
        type: 'bridge:hello',
        bridgeId: this.bridgeId,
        adapter: this.adapterStatus.adapter,
        capabilities: [...SUPPORTED_OUTBOUND_ADAPTERS],
      });
      // Only report bridge:status when actively managing an outbound adapter;
      // in passive standby do not overwrite the server's active mode.
      if (this.activeAdapter !== null) {
        this.sendStatusToServer();
      }
      this.flushEventQueue();
    });

    socket.on('pong', () => {
      if (this.serverWs !== socket || this.stopped) return;
      this.lastServerActivityAt = Date.now();
    });

    socket.on('message', (data: RawData) => {
      if (this.serverWs !== socket || this.stopped) return;
      this.lastServerActivityAt = Date.now();
      this.handleServerMessage(rawDataToString(data));
    });

    socket.on('error', (err: Error) => {
      if (this.serverWs !== socket || this.stopped) return;
      this.log('error', `Server WS error: ${err.message}`);
    });

    socket.on('close', (code: number) => {
      if (this.serverWs !== socket) return;
      this.serverWs = null;
      this.lastServerActivityAt = 0;
      if (this.stopped) return;
      this.log('warn', `Disconnected from server WS (code=${code})`);
      this.scheduleServerReconnect();
    });
  }

  private handleServerMessage(rawText: string): void {
    const parsed = safeJsonParse<ServerToBridgeMessage>(rawText);
    if (!isRecord(parsed) || typeof parsed.type !== 'string') return;

    switch (parsed.type) {
      case 'bridge:configure': {
        if (isRecord(parsed.config) && typeof parsed.config.adapter === 'string') {
          this.log(
            'info',
            `Received remote bridge:configure -> adapter=${parsed.config.adapter}`
          );
          this.configureAdapter(parsed.config as BridgeAdapterConfig);
        }
        break;
      }

      case 'bridge:stop': {
        this.log('info', 'Received remote bridge:stop');
        this.stopAdapter();
        break;
      }

      case 'pong':
        break;

      default:
        break;
    }
  }

  private sendStatusToServer(): void {
    this.sendToServer({
      type: 'bridge:status',
      status: this.getStatusSummary(),
    });
  }

  private sendToServer(msg: BridgeToServerMessage): void {
    if (!this.serverWs || this.serverWs.readyState !== WebSocket.OPEN) return;
    try {
      this.serverWs.send(JSON.stringify(msg));
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.log('warn', `Failed to send ${msg.type} to server: ${errMsg}`);
    }
  }

  private scheduleServerReconnect(): void {
    if (this.stopped || this.serverReconnectTimer) return;
    const delayMs = computeBackoffMs(
      this.serverReconnectAttempt,
      this.reconnectBaseMs,
      this.reconnectMaxMs
    );
    this.serverReconnectAttempt += 1;
    this.log('info', `Reconnecting to server in ${delayMs}ms`);
    this.serverReconnectTimer = setTimeout(() => {
      this.serverReconnectTimer = null;
      if (!this.stopped) {
        this.connectToServer();
      }
    }, delayMs);
  }

  private checkServerLiveness(): void {
    const ws = this.serverWs;
    if (!ws || this.stopped || ws.readyState !== WebSocket.OPEN) return;
    if (this.serverLivenessTimeoutMs <= 0 || this.lastServerActivityAt <= 0) return;

    const silentMs = Date.now() - this.lastServerActivityAt;
    if (silentMs > this.serverLivenessTimeoutMs) {
      this.log(
        'warn',
        `Server WS silent for ${silentMs}ms (> ${this.serverLivenessTimeoutMs}ms); terminating dead socket to reconnect`
      );
      this.serverWs = null;
      this.lastServerActivityAt = 0;
      try {
        ws.removeAllListeners();
        ws.terminate();
      } catch {
        // Ignore terminate errors
      }
      this.scheduleServerReconnect();
    }
  }

  private startPeriodicLoops(): void {
    this.stopPeriodicLoops();
    this.flushTimer = setInterval(() => {
      this.flushEventQueue();
    }, this.batchFlushMs);

    this.statusTimer = setInterval(() => {
      // Only send periodic heartbeats while actively managing an outbound adapter.
      if (this.activeAdapter !== null) {
        this.sendStatusToServer();
      }
    }, this.statusHeartbeatMs);

    this.pingTimer = setInterval(() => {
      this.checkServerLiveness();
      this.sendToServer({ type: 'ping', ts: Date.now() });
    }, this.serverPingMs);

    if (this.serverLivenessTimeoutMs > 0) {
      const watchdogIntervalMs = Math.max(
        25,
        Math.min(5_000, Math.floor(this.serverLivenessTimeoutMs / 3))
      );
      this.livenessTimer = setInterval(() => {
        this.checkServerLiveness();
      }, watchdogIntervalMs);
    }
  }

  private stopPeriodicLoops(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.statusTimer) {
      clearInterval(this.statusTimer);
      this.statusTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.livenessTimer) {
      clearInterval(this.livenessTimer);
      this.livenessTimer = null;
    }
  }

  private pushRecentEventTimestamp(ts: number): void {
    const tail =
      (this.recentEventHead + this.recentEventCount) %
      MAX_RECENT_EVENT_TIMESTAMPS;
    if (this.recentEventTimestamps.length < MAX_RECENT_EVENT_TIMESTAMPS) {
      if (tail === this.recentEventTimestamps.length) {
        this.recentEventTimestamps.push(ts);
      } else {
        this.recentEventTimestamps[tail] = ts;
      }
      this.recentEventCount += 1;
      return;
    }

    this.recentEventTimestamps[tail] = ts;
    if (this.recentEventCount < MAX_RECENT_EVENT_TIMESTAMPS) {
      this.recentEventCount += 1;
    } else {
      // Ring buffer full: overwrite oldest entry in O(1).
      this.recentEventHead =
        (this.recentEventHead + 1) % MAX_RECENT_EVENT_TIMESTAMPS;
    }
  }

  private pruneEventRateWindow(now: number): void {
    const cutoff = now - EVENT_RATE_WINDOW_MS;
    while (
      this.recentEventCount > 0 &&
      this.recentEventTimestamps[this.recentEventHead] < cutoff
    ) {
      this.recentEventHead =
        (this.recentEventHead + 1) % MAX_RECENT_EVENT_TIMESTAMPS;
      this.recentEventCount -= 1;
    }
    if (this.recentEventCount === 0 && this.recentEventTimestamps.length > 0) {
      this.recentEventHead = 0;
      this.recentEventTimestamps.length = 0;
    }
  }
}
