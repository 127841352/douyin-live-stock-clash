/**
 * Shared resilient WebSocket client base for outbound Douyin bridge adapters.
 * Features exponential backoff reconnect, jitter, stale-socket guards,
 * optional text/JSON heartbeats, and typed status callbacks.
 */

import WebSocket, { type ClientOptions, type RawData } from 'ws';
import type {
  BridgeAdapterType,
  BridgeConnectionState,
  LiveEvent,
} from '@livestock/shared';

export interface AdapterStatusEvent {
  state: BridgeConnectionState;
  adapter: BridgeAdapterType;
  endpoint?: string;
  roomId?: string;
  lastError?: string;
}

export interface BridgeAdapterCallbacks {
  onEvents: (events: LiveEvent[]) => void;
  onStatus: (status: AdapterStatusEvent) => void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export interface BridgeAdapter {
  readonly type: BridgeAdapterType;
  start(): void;
  stop(): void;
  getStatus(): AdapterStatusEvent;
}

export const BRIDGE_WS_MAX_PAYLOAD_BYTES = 256 * 1024;
export const BRIDGE_WS_HANDSHAKE_TIMEOUT_MS = 10_000;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export interface WsUrlValidationResult {
  ok: boolean;
  url?: string;
  error?: string;
}

/**
 * Validates an outbound WebSocket endpoint against SSRF and protocol smuggling.
 * Requires `ws:` or `wss:` protocol and restricts to loopback hosts
 * (`127.0.0.1`, `localhost`, `::1`, `[::1]`) unless `BRIDGE_ALLOW_REMOTE_WS === '1'`.
 */
export function validateWsUrl(
  rawUrl: unknown,
  options?: { allowRemote?: boolean }
): WsUrlValidationResult {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return { ok: false, error: 'WebSocket URL must be a non-empty string' };
  }

  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `Invalid WebSocket URL: ${trimmed}` };
  }

  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return {
      ok: false,
      error: `Disallowed WebSocket protocol "${parsed.protocol}" (only ws: and wss: are allowed)`,
    };
  }

  const allowRemote =
    options?.allowRemote ?? process.env.BRIDGE_ALLOW_REMOTE_WS === '1';
  const hostname = parsed.hostname.toLowerCase();

  if (!allowRemote && !LOOPBACK_HOSTS.has(hostname)) {
    return {
      ok: false,
      error: `Non-loopback WebSocket host "${hostname}" is blocked (set BRIDGE_ALLOW_REMOTE_WS=1 to allow remote hosts)`,
    };
  }

  return { ok: true, url: trimmed };
}

export interface BaseWsAdapterOptions {
  adapter: BridgeAdapterType;
  endpoint: string;
  roomId?: string;
  autoReconnect?: boolean;
  headers?: Record<string, string>;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  heartbeatIntervalMs?: number;
  livenessTimeoutMs?: number;
  callbacks: BridgeAdapterCallbacks;
}

export function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

export function computeBackoffMs(
  attempt: number,
  baseMs: number,
  maxMs: number,
  jitterRatio = 0.15
): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt)));
  if (jitterRatio <= 0) return exp;
  const spread = exp * jitterRatio;
  const delta = (Math.random() * 2 - 1) * spread;
  return Math.max(100, Math.round(exp + delta));
}

export abstract class BaseWsAdapter implements BridgeAdapter {
  public readonly type: BridgeAdapterType;
  protected readonly endpoint: string;
  protected readonly roomId?: string;
  protected readonly autoReconnect: boolean;
  protected readonly headers?: Record<string, string>;
  protected readonly baseReconnectMs: number;
  protected readonly maxReconnectMs: number;
  protected readonly heartbeatIntervalMs?: number;
  protected readonly livenessTimeoutMs?: number;
  protected readonly callbacks: BridgeAdapterCallbacks;

  protected ws: WebSocket | null = null;
  protected stopped = true;
  protected reconnectAttempt = 0;
  protected lastActivityAt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private livenessTimer: ReturnType<typeof setInterval> | null = null;
  private status: AdapterStatusEvent;

  constructor(options: BaseWsAdapterOptions) {
    this.type = options.adapter;
    this.endpoint = options.endpoint;
    this.roomId = options.roomId;
    this.autoReconnect = options.autoReconnect ?? true;
    this.headers = options.headers;
    this.baseReconnectMs = options.baseReconnectMs ?? 1_000;
    this.maxReconnectMs = options.maxReconnectMs ?? 30_000;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs;
    this.livenessTimeoutMs =
      options.livenessTimeoutMs !== undefined
        ? options.livenessTimeoutMs
        : options.heartbeatIntervalMs && options.heartbeatIntervalMs > 0
          ? Math.max(options.heartbeatIntervalMs * 2 + 15_000, 45_000)
          : undefined;
    this.callbacks = options.callbacks;
    this.status = {
      state: 'DISCONNECTED',
      adapter: this.type,
      endpoint: this.endpoint,
      ...(this.roomId ? { roomId: this.roomId } : {}),
    };
  }

  public getLastActivityAt(): number {
    return this.lastActivityAt;
  }

  public start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.reconnectAttempt = 0;
    this.connect();
  }

  public stop(): void {
    this.stopped = true;
    this.clearTimers();
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      try {
        socket.removeAllListeners();
        if (
          socket.readyState === WebSocket.OPEN ||
          socket.readyState === WebSocket.CONNECTING
        ) {
          socket.close(1000, 'Bridge adapter stopped');
        }
      } catch {
        // Ignore close errors during shutdown.
      }
    }
    this.updateStatus('DISCONNECTED');
  }

  public getStatus(): AdapterStatusEvent {
    return { ...this.status };
  }

  protected updateStatus(
    state: BridgeConnectionState,
    lastError?: string
  ): void {
    this.status = {
      state,
      adapter: this.type,
      endpoint: this.endpoint,
      ...(this.roomId ? { roomId: this.roomId } : {}),
      ...(lastError ? { lastError } : {}),
    };
    this.callbacks.onStatus(this.getStatus());
  }

  protected log(level: 'info' | 'warn' | 'error', message: string): void {
    this.callbacks.onLog?.(level, `[${this.type}] ${message}`);
  }

  /** Subclasses implement protocol-specific message parsing & emission */
  protected abstract handleRawMessage(rawText: string): void;

  /** Override if an adapter waits for an application handshake (e.g. dyhub __connected) before marking CONNECTED */
  protected onSocketOpen(): void {
    this.reconnectAttempt = 0;
    this.updateStatus('CONNECTED');
  }

  /** Override to send periodic heartbeats (e.g. douyinLiveGo "ping") */
  protected sendHeartbeat(_socket: WebSocket): void {
    // No-op by default.
  }

  /** Override to customize backoff delay (e.g. slow backoff on ROOM_OFFLINE) */
  protected getReconnectDelayMs(attempt: number): number {
    return computeBackoffMs(attempt, this.baseReconnectMs, this.maxReconnectMs);
  }

  private connect(): void {
    if (this.stopped) return;
    this.clearTimers();

    const urlValidation = validateWsUrl(this.endpoint);
    if (!urlValidation.ok) {
      const msg =
        urlValidation.error || `Blocked WebSocket endpoint: ${this.endpoint}`;
      this.log('error', msg);
      this.updateStatus('ERROR', msg);
      return;
    }

    this.updateStatus('CONNECTING', this.status.lastError);

    const wsOptions: ClientOptions = {
      maxPayload: BRIDGE_WS_MAX_PAYLOAD_BYTES,
      handshakeTimeout: BRIDGE_WS_HANDSHAKE_TIMEOUT_MS,
    };
    if (this.headers && Object.keys(this.headers).length > 0) {
      wsOptions.headers = this.headers;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.endpoint, wsOptions);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log('error', `Failed to create WebSocket (${this.endpoint}): ${msg}`);
      this.updateStatus('ERROR', msg);
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.on('open', () => {
      if (this.ws !== socket || this.stopped) return;
      this.lastActivityAt = Date.now();
      this.log('info', `Connected to ${this.endpoint}`);
      this.startHeartbeat(socket);
      this.startLivenessWatchdog(socket);
      this.onSocketOpen();
    });

    socket.on('pong', () => {
      if (this.ws !== socket || this.stopped) return;
      this.lastActivityAt = Date.now();
    });

    socket.on('message', (data: RawData) => {
      if (this.ws !== socket || this.stopped) return;
      this.lastActivityAt = Date.now();
      try {
        const text = rawDataToString(data);
        this.handleRawMessage(text);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log('warn', `Failed to process frame: ${msg}`);
      }
    });

    socket.on('error', (err: Error) => {
      if (this.ws !== socket || this.stopped) return;
      const msg = err.message || 'WebSocket error';
      this.log('error', `WebSocket error: ${msg}`);
      this.updateStatus('ERROR', msg);
    });

    socket.on('close', (code: number, reasonBuf: Buffer) => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.stopHeartbeat();
      this.stopLivenessWatchdog();
      if (this.stopped) return;

      const reason = reasonBuf.toString('utf8');
      this.log(
        'warn',
        `Disconnected (code=${code}${reason ? `, reason=${reason}` : ''})`
      );
      this.updateStatus(
        this.status.state === 'ERROR' ? 'ERROR' : 'DISCONNECTED',
        this.status.lastError ||
          (code !== 1000 ? `Disconnected (code ${code})` : undefined)
      );
      this.scheduleReconnect();
    });
  }

  private startHeartbeat(socket: WebSocket): void {
    this.stopHeartbeat();
    if (!this.heartbeatIntervalMs || this.heartbeatIntervalMs <= 0) return;

    this.heartbeatTimer = setInterval(() => {
      if (this.ws !== socket || this.stopped) return;
      if (socket.readyState === WebSocket.OPEN) {
        try {
          this.sendHeartbeat(socket);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.log('warn', `Heartbeat send failed: ${msg}`);
        }
      }
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private startLivenessWatchdog(socket: WebSocket): void {
    this.stopLivenessWatchdog();
    if (!this.livenessTimeoutMs || this.livenessTimeoutMs <= 0) return;

    const checkIntervalMs = Math.max(
      25,
      Math.min(5_000, Math.floor(this.livenessTimeoutMs / 3))
    );

    this.livenessTimer = setInterval(() => {
      if (this.ws !== socket || this.stopped) return;
      if (socket.readyState !== WebSocket.OPEN) return;
      if (this.lastActivityAt <= 0) return;

      const silentMs = Date.now() - this.lastActivityAt;
      if (silentMs > this.livenessTimeoutMs!) {
        this.handleLivenessTimeout(socket, silentMs);
      }
    }, checkIntervalMs);
  }

  private stopLivenessWatchdog(): void {
    if (this.livenessTimer) {
      clearInterval(this.livenessTimer);
      this.livenessTimer = null;
    }
  }

  private handleLivenessTimeout(socket: WebSocket, silentMs: number): void {
    if (this.ws !== socket || this.stopped) return;
    const msg = `Upstream WS silent for ${silentMs}ms (> ${this.livenessTimeoutMs}ms); reconnecting`;
    this.log('warn', msg);
    this.ws = null;
    this.stopHeartbeat();
    this.stopLivenessWatchdog();
    try {
      socket.removeAllListeners();
      socket.terminate();
    } catch {
      // Ignore terminate errors
    }
    this.updateStatus('DISCONNECTED', msg);
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || !this.autoReconnect) return;
    if (this.reconnectTimer) return;

    const delayMs = this.getReconnectDelayMs(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.log('info', `Reconnecting in ${delayMs}ms (attempt #${this.reconnectAttempt})`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) {
        this.connect();
      }
    }, delayMs);
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    this.stopLivenessWatchdog();
  }
}
