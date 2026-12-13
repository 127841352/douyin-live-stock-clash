import type { ClientToServerMessage, ServerToClientMessage } from '@livestock/shared';

export type WorkerSocketState = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export type MainToWorkerCommand =
  | {
      type: 'CONNECT';
      wsUrl: string;
      heartbeatMs?: number;
      livenessMs?: number;
      initialRequests?: ClientToServerMessage[];
      reconnectBaseMs?: number;
      reconnectFactor?: number;
      reconnectMaxMs?: number;
      coalesceWindowMs?: number;
    }
  | { type: 'SEND'; msg: ClientToServerMessage }
  | { type: 'RECONNECT' }
  | { type: 'DISPOSE' };

export type WorkerToMainEvent =
  | { type: 'STATE'; state: WorkerSocketState }
  | { type: 'MESSAGE'; msg: ServerToClientMessage }
  | {
      type: 'STATS';
      parsedCount: number;
      coalescedDropped: number;
      avgParseMs: number;
    };

export interface WorkerSocketStats {
  parsedCount: number;
  coalescedDropped: number;
  avgParseMs: number;
}

export interface SnapshotCoalesceResult {
  messages: ServerToClientMessage[];
  droppedSnapshots: number;
}

export interface WorkerWebSocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
}

export interface WorkerSocketDriverDeps {
  createWebSocket?: (wsUrl: string) => WorkerWebSocketLike;
  now?: () => number;
  perfNow?: () => number;
}

const WS_READY_OPEN = 1;
const DEFAULT_HEARTBEAT_MS = 15_000;
const DEFAULT_LIVENESS_MS = 40_000;
const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_FACTOR = 1.65;
const DEFAULT_RECONNECT_MAX_MS = 6_000;
export const DEFAULT_SNAPSHOT_COALESCE_WINDOW_MS = 16;
const STATS_EMIT_INTERVAL_MS = 2_000;
const STATS_EMIT_EVERY_N_FRAMES = 10;

/**
 * Pure helper that coalesces redundant `state:snapshot` frames within a burst batch
 * down to only the latest snapshot while preserving exact arrival order for all
 * immediate-delivery frames (`stage:effect`, `console:event_log`, `bridge:status`,
 * `career:leaderboard`, `wealth:leaderboard`, `pong`).
 */
export function coalesceSnapshotFrames(
  frames: readonly ServerToClientMessage[]
): SnapshotCoalesceResult {
  let lastSnapshotIdx = -1;
  let totalSnapshots = 0;

  for (let i = 0; i < frames.length; i++) {
    if (frames[i].type === 'state:snapshot') {
      lastSnapshotIdx = i;
      totalSnapshots += 1;
    }
  }

  if (totalSnapshots <= 1) {
    return {
      messages: frames.slice(),
      droppedSnapshots: 0,
    };
  }

  const messages: ServerToClientMessage[] = [];
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (frame.type === 'state:snapshot' && i !== lastSnapshotIdx) {
      continue;
    }
    messages.push(frame);
  }

  return {
    messages,
    droppedSnapshots: totalSnapshots - 1,
  };
}

function detachAndCloseWorkerSocket(
  socket: WorkerWebSocketLike | null,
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
    // Ignore close errors on already-closed or half-open sockets
  }
}

function defaultPerfNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Off-thread WebSocket lifecycle, liveness watchdog, JSON parser, and 16ms
 * snapshot-coalescing state machine. Runs inside `wsStreamWorker.ts` on a
 * dedicated OS CPU thread and is directly unit-testable with fake timers.
 */
export class WorkerSocketDriver {
  private readonly postEvent: (ev: WorkerToMainEvent) => void;
  private readonly createWebSocket: (wsUrl: string) => WorkerWebSocketLike;
  private readonly now: () => number;
  private readonly perfNow: () => number;

  private wsUrl = '';
  private heartbeatMs = DEFAULT_HEARTBEAT_MS;
  private livenessMs = DEFAULT_LIVENESS_MS;
  private initialRequests: ClientToServerMessage[] = [];
  private reconnectBaseMs = DEFAULT_RECONNECT_BASE_MS;
  private reconnectFactor = DEFAULT_RECONNECT_FACTOR;
  private reconnectMaxMs = DEFAULT_RECONNECT_MAX_MS;
  private coalesceWindowMs = DEFAULT_SNAPSHOT_COALESCE_WINDOW_MS;

  private disposed = false;
  private ws: WorkerWebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private snapshotFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;

  private pendingSnapshot: Extract<ServerToClientMessage, { type: 'state:snapshot' }> | null =
    null;
  private lastSnapshotEmittedAt = Number.NEGATIVE_INFINITY;

  private parsedCount = 0;
  private coalescedDropped = 0;
  private totalParseMs = 0;
  private lastStatsEmittedAt = 0;
  private statsDirty = false;

  constructor(postEvent: (ev: WorkerToMainEvent) => void, deps?: WorkerSocketDriverDeps) {
    this.postEvent = postEvent;
    this.createWebSocket =
      deps?.createWebSocket ?? ((url) => new WebSocket(url) as unknown as WorkerWebSocketLike);
    this.now = deps?.now ?? (() => Date.now());
    this.perfNow = deps?.perfNow ?? defaultPerfNow;
  }

  handleCommand(cmd: MainToWorkerCommand): void {
    switch (cmd.type) {
      case 'CONNECT': {
        this.wsUrl = cmd.wsUrl;
        this.heartbeatMs = cmd.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
        this.livenessMs = cmd.livenessMs ?? DEFAULT_LIVENESS_MS;
        this.initialRequests = cmd.initialRequests ? cmd.initialRequests.slice() : [];
        this.reconnectBaseMs = cmd.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
        this.reconnectFactor = cmd.reconnectFactor ?? DEFAULT_RECONNECT_FACTOR;
        this.reconnectMaxMs = cmd.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
        this.coalesceWindowMs =
          cmd.coalesceWindowMs ?? DEFAULT_SNAPSHOT_COALESCE_WINDOW_MS;
        this.disposed = false;
        this.retryAttempt = 0;
        this.connect();
        break;
      }
      case 'SEND': {
        if (!this.disposed && this.ws) {
          this.sendFrame(this.ws, cmd.msg);
        }
        break;
      }
      case 'RECONNECT': {
        if (!this.disposed && this.wsUrl) {
          this.retryAttempt = 0;
          this.connect();
        }
        break;
      }
      case 'DISPOSE': {
        this.dispose();
        break;
      }
    }
  }

  getStats(): WorkerSocketStats {
    return {
      parsedCount: this.parsedCount,
      coalescedDropped: this.coalescedDropped,
      avgParseMs: this.parsedCount > 0 ? this.totalParseMs / this.parsedCount : 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    this.pendingSnapshot = null;
    const prev = this.ws;
    this.ws = null;
    detachAndCloseWorkerSocket(prev);
    if (this.statsDirty) {
      this.emitStats(true);
    }
    this.postEvent({ type: 'STATE', state: 'closed' });
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      globalThis.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.snapshotFlushTimer !== null) {
      globalThis.clearTimeout(this.snapshotFlushTimer);
      this.snapshotFlushTimer = null;
    }
  }

  private emitStats(force = false): void {
    const currentNow = this.now();
    if (
      !force &&
      this.parsedCount > 1 &&
      this.parsedCount % STATS_EMIT_EVERY_N_FRAMES !== 0 &&
      currentNow - this.lastStatsEmittedAt < STATS_EMIT_INTERVAL_MS
    ) {
      return;
    }
    this.lastStatsEmittedAt = currentNow;
    this.statsDirty = false;
    this.postEvent({
      type: 'STATS',
      parsedCount: this.parsedCount,
      coalescedDropped: this.coalescedDropped,
      avgParseMs: this.parsedCount > 0 ? this.totalParseMs / this.parsedCount : 0,
    });
  }

  private sendFrame(socket: WorkerWebSocketLike, msg: ClientToServerMessage): void {
    if (socket.readyState === WS_READY_OPEN) {
      try {
        socket.send(JSON.stringify(msg));
      } catch {
        // Ignore transient send errors; liveness watchdog or onclose handles recovery
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed) {
      this.postEvent({ type: 'STATE', state: 'closed' });
      return;
    }
    this.retryAttempt += 1;
    this.postEvent({ type: 'STATE', state: 'reconnecting' });
    const exponent = Math.min(this.retryAttempt - 1, 6);
    const delay = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * Math.pow(this.reconnectFactor, exponent)
    );
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private flushPendingSnapshot(): void {
    this.snapshotFlushTimer = null;
    if (this.disposed || !this.pendingSnapshot) {
      this.pendingSnapshot = null;
      return;
    }
    const latest = this.pendingSnapshot;
    this.pendingSnapshot = null;
    this.lastSnapshotEmittedAt = this.now();
    this.postEvent({ type: 'MESSAGE', msg: latest });
    this.emitStats(true);
  }

  private routeParsedMessage(msg: ServerToClientMessage): void {
    if (msg.type !== 'state:snapshot') {
      // Immediate pass-through for stage:effect, console:event_log, bridge:status, leaderboards, pong
      this.postEvent({ type: 'MESSAGE', msg });
      this.emitStats(false);
      return;
    }

    if (this.coalesceWindowMs <= 0) {
      this.lastSnapshotEmittedAt = this.now();
      this.postEvent({ type: 'MESSAGE', msg });
      this.emitStats(false);
      return;
    }

    const currentNow = this.now();
    const elapsed = currentNow - this.lastSnapshotEmittedAt;

    if (this.pendingSnapshot === null && elapsed >= this.coalesceWindowMs) {
      // Steady stream (e.g. 250ms cadence): deliver immediately with 0ms coalescing delay
      this.lastSnapshotEmittedAt = currentNow;
      this.postEvent({ type: 'MESSAGE', msg });
      this.emitStats(false);
      return;
    }

    // Burst catch-up within 16ms window: retain ONLY the latest snapshot
    if (this.pendingSnapshot !== null) {
      this.coalescedDropped += 1;
      this.statsDirty = true;
    }
    this.pendingSnapshot = msg;

    if (this.snapshotFlushTimer === null) {
      const remaining = Math.max(1, this.coalesceWindowMs - Math.max(0, elapsed));
      this.snapshotFlushTimer = globalThis.setTimeout(() => {
        this.flushPendingSnapshot();
      }, remaining);
    }
  }

  private connect(): void {
    if (this.disposed || !this.wsUrl) return;

    this.clearTimers();
    this.pendingSnapshot = null;

    if (this.ws) {
      const prev = this.ws;
      this.ws = null;
      detachAndCloseWorkerSocket(prev);
    }

    this.postEvent({
      type: 'STATE',
      state: this.retryAttempt > 0 ? 'reconnecting' : 'connecting',
    });

    let socket: WorkerWebSocketLike;
    try {
      socket = this.createWebSocket(this.wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    let lastServerActivityAt = this.now();
    let socketClosed = false;

    const handleSocketClose = () => {
      if (socketClosed || this.ws !== socket) return;
      socketClosed = true;
      this.ws = null;
      this.clearTimers();
      this.pendingSnapshot = null;
      this.scheduleReconnect();
    };

    socket.onopen = () => {
      if (this.disposed || this.ws !== socket) {
        detachAndCloseWorkerSocket(socket);
        return;
      }
      this.retryAttempt = 0;
      lastServerActivityAt = this.now();
      this.postEvent({ type: 'STATE', state: 'connected' });

      for (const req of this.initialRequests) {
        this.sendFrame(socket, req);
      }

      this.pingTimer = globalThis.setInterval(() => {
        if (this.disposed || this.ws !== socket) return;
        if (socket.readyState === WS_READY_OPEN) {
          if (this.now() - lastServerActivityAt > this.livenessMs) {
            detachAndCloseWorkerSocket(socket, 4000, 'Liveness watchdog timeout');
            handleSocketClose();
            return;
          }
          this.sendFrame(socket, { type: 'ping', ts: this.now() });
        }
      }, this.heartbeatMs);
    };

    socket.onmessage = (event) => {
      if (this.disposed || this.ws !== socket || typeof event.data !== 'string') return;
      const t0 = this.perfNow();
      let parsed: ServerToClientMessage;
      try {
        parsed = JSON.parse(event.data) as ServerToClientMessage;
      } catch {
        return;
      }
      const parseMs = Math.max(0, this.perfNow() - t0);
      lastServerActivityAt = this.now();
      this.parsedCount += 1;
      this.totalParseMs += parseMs;
      this.statsDirty = true;
      this.routeParsedMessage(parsed);
    };

    socket.onerror = () => {
      // onclose or liveness watchdog handles reconnect
    };

    socket.onclose = () => {
      handleSocketClose();
    };
  }
}

interface DedicatedWorkerScopeLike {
  postMessage: (message: WorkerToMainEvent) => void;
  onmessage: ((event: MessageEvent<MainToWorkerCommand>) => void) | null;
}

const isDedicatedWorkerRuntime =
  typeof self !== 'undefined' &&
  typeof (globalThis as { window?: unknown }).window === 'undefined' &&
  typeof (globalThis as { document?: unknown }).document === 'undefined' &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function';

if (isDedicatedWorkerRuntime) {
  const scope = self as unknown as DedicatedWorkerScopeLike;
  const driver = new WorkerSocketDriver((ev) => {
    scope.postMessage(ev);
  });
  scope.onmessage = (event: MessageEvent<MainToWorkerCommand>) => {
    const data = event?.data;
    if (data && typeof data === 'object' && 'type' in data) {
      driver.handleCommand(data);
    }
  };
}
