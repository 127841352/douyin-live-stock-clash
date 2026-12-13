import type {
  BridgeStatusSummary,
  CareerLeaderboardEntry,
  ClientToServerMessage,
  GameStateSnapshot,
  ServerToClientMessage,
  WealthLeaderboardEntry,
} from '@livestock/shared';
import type {
  MainToWorkerCommand,
  WorkerSocketState,
  WorkerToMainEvent,
} from './wsStreamWorker';

export type { WorkerSocketState } from './wsStreamWorker';

export interface WorkerLike {
  postMessage: (message: MainToWorkerCommand) => void;
  terminate: () => void;
  onmessage: ((event: MessageEvent<WorkerToMainEvent> | { data: WorkerToMainEvent }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface ClientWorkerPerfStats {
  /** True when at least one active socket is running off-thread inside a Web Worker */
  workerModeActive: boolean;
  /** Number of currently active Web Worker sockets */
  activeWorkerSockets: number;
  /** Number of currently active main-thread fallback sockets */
  fallbackSockets: number;
  /** Number of active shared stream channels in the in-page hub */
  sharedChannels: number;
  /** Total subscriber handles attached across shared channels */
  sharedSubscribers: number;
  /** Cumulative JSON frames parsed off-thread in Web Workers */
  parsedCount: number;
  /** Cumulative redundant state:snapshot frames dropped by 16ms worker coalescing */
  coalescedDropped: number;
  /** Weighted average off-thread JSON.parse() latency in milliseconds */
  avgParseMs: number;
  /** Redundant cross-stream snapshot ticks skipped in /studio split view */
  dedupedSnapshots: number;
}

export interface FallbackSocketController {
  reconnect?: () => void;
  dispose: () => void;
}

export interface WorkerManagedSocketOptions {
  wsUrl: string;
  heartbeatMs?: number;
  livenessMs?: number;
  initialRequests?: ClientToServerMessage[];
  reconnectBaseMs?: number;
  reconnectFactor?: number;
  reconnectMaxMs?: number;
  coalesceWindowMs?: number;
  onStateChange: (state: WorkerSocketState) => void;
  onMessage: (msg: ServerToClientMessage) => void;
  /** Automatic main-thread fallback used when Worker is unavailable or fails to boot */
  createFallback: () => FallbackSocketController;
  /** Optional worker constructor override (primarily for deterministic unit tests) */
  workerFactory?: () => WorkerLike;
}

export interface WorkerManagedSocketController {
  send: (msg: ClientToServerMessage) => void;
  reconnect: () => void;
  dispose: () => void;
  isWorkerBacked: () => boolean;
}

interface SocketTelemetryRecord {
  parsedCount: number;
  coalescedDropped: number;
  avgParseMs: number;
}

interface SharedStreamSubscriber {
  onStateChange: (state: WorkerSocketState) => void;
  onMessage: (msg: ServerToClientMessage) => void;
}

interface SharedStreamChannel {
  wsUrl: string;
  state: WorkerSocketState;
  latestSnapshot: GameStateSnapshot | null;
  latestBridgeStatus: BridgeStatusSummary | null;
  latestCareerLeaderboard: CareerLeaderboardEntry[] | null;
  latestWealthLeaderboard: WealthLeaderboardEntry[] | null;
  subscribers: Set<SharedStreamSubscriber>;
  controller: WorkerManagedSocketController;
}

export interface SharedStreamSubscribeOptions {
  heartbeatMs?: number;
  livenessMs?: number;
  initialRequests?: ClientToServerMessage[];
  reconnectBaseMs?: number;
  reconnectFactor?: number;
  reconnectMaxMs?: number;
  coalesceWindowMs?: number;
  onStateChange: (state: WorkerSocketState) => void;
  onMessage: (msg: ServerToClientMessage) => void;
  createFallback: (callbacks: {
    onStateChange: (state: WorkerSocketState) => void;
    onMessage: (msg: ServerToClientMessage) => void;
  }) => FallbackSocketController;
  workerFactory?: () => WorkerLike;
}

export interface SharedStreamHandle {
  send: (msg: ClientToServerMessage) => void;
  reconnect: () => void;
  dispose: () => void;
  isWorkerBacked: () => boolean;
}

const activeTelemetry = new Map<number, SocketTelemetryRecord>();
let nextSocketTelemetryId = 1;
let activeWorkerSockets = 0;
let fallbackSockets = 0;
let archivedParsedCount = 0;
let archivedCoalescedDropped = 0;
let archivedTotalParseMs = 0;
let dedupedSnapshots = 0;

interface SharedSnapshotSubscriber {
  listener: (snapshot: GameStateSnapshot) => void;
  excludeWsUrl?: string;
}

const sharedChannels = new Map<string, SharedStreamChannel>();
const sharedSnapshotListeners = new Set<SharedSnapshotSubscriber>();
let latestSharedSnapshot: GameStateSnapshot | null = null;
let latestSharedSnapshotSource: string | null = null;

/**
 * Feature-detects dedicated ES module Web Worker availability in browser runtimes.
 * Returns false in Node/Vitest environments where `Worker` or `window` is undefined,
 * or when explicitly opted out via `globalThis.__DISABLE_WS_WORKER__ = true`.
 */
export function canUseWebWorker(): boolean {
  return (
    typeof Worker === 'function' &&
    typeof window !== 'undefined' &&
    !(globalThis as { __DISABLE_WS_WORKER__?: boolean }).__DISABLE_WS_WORKER__
  );
}

/**
 * Shallow structural equality check for `BridgeStatusSummary` so 4Hz snapshots do not
 * churn object references or re-render subscribers when bridge telemetry is unchanged.
 */
export function isSameBridgeStatus(
  a: BridgeStatusSummary | null,
  b: BridgeStatusSummary | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.state === b.state &&
    a.adapter === b.adapter &&
    a.endpoint === b.endpoint &&
    a.roomId === b.roomId &&
    a.connectedBridges === b.connectedBridges &&
    a.lastEventAt === b.lastEventAt &&
    a.eventsReceived === b.eventsReceived &&
    a.eventsPerSec === b.eventsPerSec &&
    a.lastError === b.lastError &&
    a.lastHeartbeatAt === b.lastHeartbeatAt &&
    a.domObservers === b.domObservers &&
    a.hookMode === b.hookMode &&
    a.verifiedLiveFrame === b.verifiedLiveFrame
  );
}

function isSameStockVoteCandidates(
  a: GameStateSnapshot['nextStockCandidates'],
  b: GameStateSnapshot['nextStockCandidates']
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].stock.code !== b[i].stock.code || a[i].votes !== b[i].votes) {
      return false;
    }
  }
  return true;
}

function isSameVisibleTradersActionState(
  a: GameStateSnapshot['traders'],
  b: GameStateSnapshot['traders']
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ta = a[i];
    const tb = b[i];
    if (
      ta.userId !== tb.userId ||
      ta.zone !== tb.zone ||
      ta.equity !== tb.equity ||
      ta.cooldownUntil !== tb.cooldownUntil ||
      ta.lastActionAt !== tb.lastActionAt ||
      ta.lastActionText !== tb.lastActionText
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Conservative tick-identity check used for `/studio` cross-stream snapshot deduplication.
 * Only returns true when two snapshots represent the exact same server broadcast tick.
 */
export function isSameSnapshotTick(
  a: GameStateSnapshot | null,
  b: GameStateSnapshot | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.serverTime === b.serverTime &&
    a.roundId === b.roundId &&
    a.phase === b.phase &&
    a.paused === b.paused &&
    a.currentPrice === b.currentPrice &&
    a.cooldownSeconds === b.cooldownSeconds &&
    a.totalTraderCount === b.totalTraderCount &&
    a.activeEvents.length === b.activeEvents.length &&
    a.tradeFeed.length === b.tradeFeed.length &&
    (a.tradeFeed[0]?.id ?? null) === (b.tradeFeed[0]?.id ?? null) &&
    a.sentiment.bullCount === b.sentiment.bullCount &&
    a.sentiment.bearCount === b.sentiment.bearCount &&
    a.sentiment.cashCount === b.sentiment.cashCount &&
    a.sentiment.rooftopCount === b.sentiment.rooftopCount &&
    a.pattern.id === b.pattern.id &&
    (a.pattern.outcome ?? null) === (b.pattern.outcome ?? null) &&
    a.likeCannon.bullLikes === b.likeCannon.bullLikes &&
    a.likeCannon.bearLikes === b.likeCannon.bearLikes &&
    a.roomStats.totalLikes === b.roomStats.totalLikes &&
    a.roomStats.onlineViewers === b.roomStats.onlineViewers &&
    (a.autoReplies?.[0]?.id ?? null) === (b.autoReplies?.[0]?.id ?? null) &&
    (a.settlement?.roundId ?? null) === (b.settlement?.roundId ?? null) &&
    a.simulator.enabled === b.simulator.enabled &&
    a.simulator.intensity === b.simulator.intensity &&
    a.simulator.targetBotCount === b.simulator.targetBotCount &&
    a.simulator.sentimentBias === b.simulator.sentimentBias &&
    a.simulator.giftFrequency === b.simulator.giftFrequency &&
    a.simulator.leverageAppetite === b.simulator.leverageAppetite &&
    a.requireFollowToTrade === b.requireFollowToTrade &&
    a.autoReplyEnabled === b.autoReplyEnabled &&
    isSameStockVoteCandidates(a.nextStockCandidates, b.nextStockCandidates) &&
    isSameVisibleTradersActionState(a.traders, b.traders) &&
    isSameBridgeStatus(a.bridge, b.bridge)
  );
}

export function recordDedupedSnapshot(): void {
  dedupedSnapshots += 1;
}

export function getLatestSharedSnapshot(): GameStateSnapshot | null {
  return latestSharedSnapshot;
}

export function publishSharedSnapshot(
  snapshot: GameStateSnapshot,
  sourceWsUrl?: string
): void {
  if (isSameSnapshotTick(latestSharedSnapshot, snapshot)) {
    return;
  }
  latestSharedSnapshot = snapshot;
  latestSharedSnapshotSource = sourceWsUrl ?? null;
  for (const sub of sharedSnapshotListeners) {
    if (sub.excludeWsUrl && sourceWsUrl && sub.excludeWsUrl === sourceWsUrl) {
      continue;
    }
    try {
      sub.listener(snapshot);
    } catch {
      // Keep other in-page snapshot subscribers isolated
    }
  }
}

export function subscribeSharedSnapshots(
  listener: (snapshot: GameStateSnapshot) => void,
  excludeWsUrl?: string
): () => void {
  const sub: SharedSnapshotSubscriber = { listener, excludeWsUrl };
  sharedSnapshotListeners.add(sub);
  if (
    latestSharedSnapshot &&
    (!excludeWsUrl || latestSharedSnapshotSource !== excludeWsUrl)
  ) {
    try {
      listener(latestSharedSnapshot);
    } catch {
      // Ignore initial replay errors
    }
  }
  return () => {
    sharedSnapshotListeners.delete(sub);
  };
}

export function getClientWorkerPerfStats(): ClientWorkerPerfStats {
  let parsedCount = archivedParsedCount;
  let coalescedDropped = archivedCoalescedDropped;
  let totalParseMs = archivedTotalParseMs;

  for (const rec of activeTelemetry.values()) {
    parsedCount += rec.parsedCount;
    coalescedDropped += rec.coalescedDropped;
    totalParseMs += rec.avgParseMs * rec.parsedCount;
  }

  let totalSubscribers = 0;
  for (const ch of sharedChannels.values()) {
    totalSubscribers += ch.subscribers.size;
  }

  return {
    workerModeActive: activeWorkerSockets > 0,
    activeWorkerSockets,
    fallbackSockets,
    sharedChannels: sharedChannels.size,
    sharedSubscribers: totalSubscribers,
    parsedCount,
    coalescedDropped,
    avgParseMs: parsedCount > 0 ? totalParseMs / parsedCount : 0,
    dedupedSnapshots,
  };
}

export function resetClientWorkerPerfStatsForTests(): void {
  for (const channel of sharedChannels.values()) {
    channel.controller.dispose();
  }
  sharedChannels.clear();
  sharedSnapshotListeners.clear();
  latestSharedSnapshot = null;
  latestSharedSnapshotSource = null;
  activeTelemetry.clear();
  activeWorkerSockets = 0;
  fallbackSockets = 0;
  archivedParsedCount = 0;
  archivedCoalescedDropped = 0;
  archivedTotalParseMs = 0;
  dedupedSnapshots = 0;
}

/**
 * Creates a WebSocket controller backed by `wsStreamWorker.ts` on a dedicated CPU core
 * when supported, automatically falling back to the main-thread socket factory when
 * `Worker` is unavailable or fails to initialize.
 */
export function createWorkerManagedSocket(
  options: WorkerManagedSocketOptions
): WorkerManagedSocketController {
  const telemetryId = nextSocketTelemetryId++;
  const telemetryRecord: SocketTelemetryRecord = {
    parsedCount: 0,
    coalescedDropped: 0,
    avgParseMs: 0,
  };

  let disposed = false;
  let usingWorker = false;
  let worker: WorkerLike | null = null;
  let fallbackController: FallbackSocketController | null = null;
  let everConnectedOrMessaged = false;

  const archiveWorkerTelemetry = () => {
    if (!activeTelemetry.has(telemetryId)) return;
    archivedParsedCount += telemetryRecord.parsedCount;
    archivedCoalescedDropped += telemetryRecord.coalescedDropped;
    archivedTotalParseMs += telemetryRecord.avgParseMs * telemetryRecord.parsedCount;
    activeTelemetry.delete(telemetryId);
  };

  const cleanupWorker = (sendDispose: boolean) => {
    if (!worker) return;
    const w = worker;
    worker = null;
    if (usingWorker) {
      usingWorker = false;
      activeWorkerSockets = Math.max(0, activeWorkerSockets - 1);
    }
    archiveWorkerTelemetry();
    w.onmessage = null;
    w.onerror = null;
    if (sendDispose) {
      try {
        w.postMessage({ type: 'DISPOSE' });
      } catch {
        // Ignore postMessage failure on terminating worker
      }
    }
    try {
      w.terminate();
    } catch {
      // Ignore terminate errors
    }
  };

  const activateFallback = () => {
    if (disposed || fallbackController) return;
    cleanupWorker(false);
    fallbackSockets += 1;
    fallbackController = options.createFallback();
  };

  const shouldTryWorker = Boolean(options.workerFactory) || canUseWebWorker();

  if (shouldTryWorker) {
    try {
      const instance: WorkerLike = options.workerFactory
        ? options.workerFactory()
        : (new Worker(new URL('./wsStreamWorker.ts', import.meta.url), {
            type: 'module',
          }) as unknown as WorkerLike);

      worker = instance;
      usingWorker = true;
      activeWorkerSockets += 1;
      activeTelemetry.set(telemetryId, telemetryRecord);

      instance.onmessage = (event) => {
        if (disposed || worker !== instance) return;
        const payload = event?.data;
        if (!payload || typeof payload !== 'object' || !('type' in payload)) return;

        switch (payload.type) {
          case 'STATE': {
            if (payload.state === 'connected') {
              everConnectedOrMessaged = true;
            }
            options.onStateChange(payload.state);
            break;
          }
          case 'MESSAGE': {
            everConnectedOrMessaged = true;
            options.onMessage(payload.msg);
            break;
          }
          case 'STATS': {
            telemetryRecord.parsedCount = payload.parsedCount;
            telemetryRecord.coalescedDropped = payload.coalescedDropped;
            telemetryRecord.avgParseMs = payload.avgParseMs;
            break;
          }
        }
      };

      instance.onerror = () => {
        if (disposed || worker !== instance) return;
        // If worker script fails to boot before ever connecting, degrade seamlessly to main thread
        if (!everConnectedOrMessaged) {
          activateFallback();
        }
      };

      instance.postMessage({
        type: 'CONNECT',
        wsUrl: options.wsUrl,
        heartbeatMs: options.heartbeatMs,
        livenessMs: options.livenessMs,
        initialRequests: options.initialRequests,
        reconnectBaseMs: options.reconnectBaseMs,
        reconnectFactor: options.reconnectFactor,
        reconnectMaxMs: options.reconnectMaxMs,
        coalesceWindowMs: options.coalesceWindowMs,
      });
    } catch {
      activateFallback();
    }
  } else {
    activateFallback();
  }

  return {
    send: (msg) => {
      if (disposed) return;
      if (usingWorker && worker) {
        try {
          worker.postMessage({ type: 'SEND', msg });
        } catch {
          // Ignore send failure
        }
      }
    },
    reconnect: () => {
      if (disposed) return;
      if (usingWorker && worker) {
        try {
          worker.postMessage({ type: 'RECONNECT' });
        } catch {
          // Ignore reconnect command error
        }
        return;
      }
      fallbackController?.reconnect?.();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (worker) {
        cleanupWorker(true);
      }
      if (fallbackController) {
        const fb = fallbackController;
        fallbackController = null;
        fallbackSockets = Math.max(0, fallbackSockets - 1);
        fb.dispose();
      }
    },
    isWorkerBacked: () => usingWorker,
  };
}

/**
 * In-page reference-counted pub/sub hub keyed by `wsUrl`.
 * Multiple subscribers on the same stream share ONE off-thread worker WebSocket and
 * replay the latest parsed snapshot/leaderboards immediately on subscribe.
 */
export function subscribeSharedStream(
  wsUrl: string,
  options: SharedStreamSubscribeOptions
): SharedStreamHandle {
  const subscriber: SharedStreamSubscriber = {
    onStateChange: options.onStateChange,
    onMessage: options.onMessage,
  };

  let channel = sharedChannels.get(wsUrl);
  let isNewChannel = false;

  if (!channel) {
    isNewChannel = true;
    const subscribers = new Set<SharedStreamSubscriber>([subscriber]);

    const handleStateChange = (state: WorkerSocketState) => {
      const current = sharedChannels.get(wsUrl);
      if (!current) return;
      current.state = state;
      for (const sub of current.subscribers) {
        try {
          sub.onStateChange(state);
        } catch {
          // Keep sibling subscribers resilient
        }
      }
    };

    const handleMessage = (msg: ServerToClientMessage) => {
      const current = sharedChannels.get(wsUrl);
      if (!current) return;

      switch (msg.type) {
        case 'state:snapshot':
          current.latestSnapshot = msg.payload;
          current.latestBridgeStatus = msg.payload.bridge;
          publishSharedSnapshot(msg.payload, wsUrl);
          break;
        case 'bridge:status':
          current.latestBridgeStatus = msg.payload;
          break;
        case 'career:leaderboard':
          current.latestCareerLeaderboard = msg.payload;
          break;
        case 'wealth:leaderboard':
          current.latestWealthLeaderboard = msg.payload;
          break;
        default:
          break;
      }

      for (const sub of current.subscribers) {
        try {
          sub.onMessage(msg);
        } catch {
          // Keep sibling subscribers resilient
        }
      }
    };

    const draftChannel: SharedStreamChannel = {
      wsUrl,
      state: 'connecting',
      latestSnapshot: null,
      latestBridgeStatus: null,
      latestCareerLeaderboard: null,
      latestWealthLeaderboard: null,
      subscribers,
      // Replaced immediately below
      controller: null as unknown as WorkerManagedSocketController,
    };

    sharedChannels.set(wsUrl, draftChannel);

    draftChannel.controller = createWorkerManagedSocket({
      wsUrl,
      heartbeatMs: options.heartbeatMs,
      livenessMs: options.livenessMs,
      initialRequests: options.initialRequests,
      reconnectBaseMs: options.reconnectBaseMs,
      reconnectFactor: options.reconnectFactor,
      reconnectMaxMs: options.reconnectMaxMs,
      coalesceWindowMs: options.coalesceWindowMs,
      onStateChange: handleStateChange,
      onMessage: handleMessage,
      createFallback: () =>
        options.createFallback({
          onStateChange: handleStateChange,
          onMessage: handleMessage,
        }),
      workerFactory: options.workerFactory,
    });

    channel = draftChannel;
  } else {
    channel.subscribers.add(subscriber);
    // Replay current connection state & cached payloads to late joiner
    try {
      subscriber.onStateChange(channel.state);
      if (channel.latestSnapshot) {
        subscriber.onMessage({ type: 'state:snapshot', payload: channel.latestSnapshot });
      }
      if (channel.latestBridgeStatus) {
        subscriber.onMessage({ type: 'bridge:status', payload: channel.latestBridgeStatus });
      }
      if (channel.latestCareerLeaderboard) {
        subscriber.onMessage({
          type: 'career:leaderboard',
          payload: channel.latestCareerLeaderboard,
        });
      }
      if (channel.latestWealthLeaderboard) {
        subscriber.onMessage({
          type: 'wealth:leaderboard',
          payload: channel.latestWealthLeaderboard,
        });
      }
    } catch {
      // Ignore replay subscriber error
    }
  }

  let unsubscribed = false;

  return {
    send: (msg) => {
      if (unsubscribed) return;
      channel?.controller.send(msg);
    },
    reconnect: () => {
      if (unsubscribed) return;
      channel?.controller.reconnect();
    },
    dispose: () => {
      if (unsubscribed) return;
      unsubscribed = true;
      const current = sharedChannels.get(wsUrl);
      if (!current) return;
      current.subscribers.delete(subscriber);
      if (current.subscribers.size === 0) {
        sharedChannels.delete(wsUrl);
        current.controller.dispose();
      }
    },
    isWorkerBacked: () =>
      !unsubscribed && (channel?.controller.isWorkerBacked() ?? (isNewChannel ? false : false)),
  };
}
