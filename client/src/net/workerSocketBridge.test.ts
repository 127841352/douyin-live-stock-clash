import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STOCK_CATALOG,
  containsForbiddenStageText,
  type BridgeStatusSummary,
  type GameStateSnapshot,
  type ServerToClientMessage,
} from '@livestock/shared';
import {
  DEFAULT_SNAPSHOT_COALESCE_WINDOW_MS,
  WorkerSocketDriver,
  coalesceSnapshotFrames,
  type MainToWorkerCommand,
  type WorkerToMainEvent,
  type WorkerWebSocketLike,
} from './wsStreamWorker';
import {
  canUseWebWorker,
  createWorkerManagedSocket,
  getClientWorkerPerfStats,
  isSameBridgeStatus,
  isSameSnapshotTick,
  publishSharedSnapshot,
  recordDedupedSnapshot,
  resetClientWorkerPerfStatsForTests,
  subscribeSharedSnapshots,
  subscribeSharedStream,
  type WorkerLike,
} from './workerSocketBridge';
import {
  TelemetryHeader,
  formatPerfTelemetryChip,
} from '../console/components/TelemetryHeader';
import { MarketDirectorTab } from '../console/components/MarketDirectorTab';
import { InteractivePlaygroundTab } from '../console/components/InteractivePlaygroundTab';
import { DouyinBridgeTab, EventLogStream } from '../console/components/DouyinBridgeTab';
import { ObsAndRankingsTab } from '../console/components/ObsAndRankingsTab';
import { ToastOverlay } from '../console/components/ToastOverlay';
import type { RealGiftCookieAlertState, ServerPerfTelemetry } from '../console/types';

function makeSnapshot(
  serverTime: number,
  currentPrice: number,
  overrides?: Partial<GameStateSnapshot>
): GameStateSnapshot {
  const stock = STOCK_CATALOG[0];
  return {
    serverTime,
    roundId: 1,
    phase: 'MORNING_SESSION',
    phaseLabel: '多空激战',
    phaseEndsAt: serverTime + 60_000,
    phaseRemainingSec: 60,
    paused: false,
    requireFollowToTrade: true,
    cooldownSeconds: 45,
    stock,
    prevClose: 100,
    currentPrice,
    changeAmount: currentPrice - 100,
    changePct: (currentPrice - 100) / 100,
    highPrice: Math.max(100, currentPrice),
    lowPrice: Math.min(100, currentPrice),
    limitUpPrice: 120,
    limitDownPrice: 80,
    limitStatus: {
      state: 'NORMAL',
      sealStrength: 0,
      hitLimitUpThisRound: false,
      hitLimitDownThisRound: false,
      isFloorToCeiling: false,
      isCeilingToFloor: false,
    },
    candles: [],
    activeCandle: {
      index: 1,
      timestamp: serverTime,
      open: 100,
      high: currentPrice,
      low: 100,
      close: currentPrice,
      volume: 100,
      buyVolume: 60,
      sellVolume: 40,
    },
    activeEvents: [],
    pattern: {
      id: 'ASCENDING_TRIANGLE',
      name: '上升三角突破',
      category: 'BULLISH',
      stageLabel: '蓄势阶段',
      taComment: '量价齐升蓄势中',
      supportPrice: 99,
      resistancePrice: 102,
      necklinePrice: 101.5,
      trendDirection: 'UPTREND',
      progress: 0.5,
      signalJustTriggered: false,
    },
    orderFlow: {
      windowBuyPower: 550,
      windowSellPower: 450,
      windowNetPower: 100,
      buyRatioPct: 55,
      sellRatioPct: 45,
      activeBuyers: 10,
      activeSellers: 8,
      activeBuyScore: 10_000,
      activeSellScore: 8_000,
      buyOrderCount10s: 4,
      sellOrderCount10s: 3,
      autonomousWeight: 0.6,
      crowdWeight: 0.4,
      lastAutonomousDeltaPct: 0.001,
      lastCrowdDeltaPct: 0.0005,
    },
    likeCannon: {
      bullLikes: 40,
      bearLikes: 30,
      targetLikes: 240,
      bullTriggerCount: 0,
      bearTriggerCount: 0,
    },
    hype: {
      current: 40,
      target: 240,
      totalLikesThisRound: 70,
      ralliesTriggered: 0,
    },
    sentiment: {
      bullCount: 10,
      bearCount: 8,
      cashCount: 4,
      rooftopCount: 0,
      bullNotional: 10_000,
      bearNotional: 8_000,
      bullPowerPct: 55,
    },
    traders: [],
    totalTraderCount: 22,
    leaderboard: [],
    tradeFeed: [],
    nextStockCandidates: [],
    settlement: null,
    roomStats: { onlineViewers: 30, totalLikes: 70, eventsPerSec: 1.0 },
    simulator: {
      enabled: true,
      intensity: 'LIVELY',
      targetBotCount: 24,
      sentimentBias: 0,
      giftFrequency: 'MEDIUM',
      leverageAppetite: 0.3,
    },
    bridge: {
      state: 'CONNECTED',
      adapter: 'simulator',
      connectedBridges: 0,
      eventsReceived: 0,
      eventsPerSec: 0,
    },
    ...overrides,
  };
}

class FakeWorkerSocket implements WorkerWebSocketLike {
  readonly url: string;
  readyState = 0;
  sent: string[] = [];
  closeCalls: Array<{ code?: number; reason?: string }> = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    this.readyState = 2;
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  emitJson(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  emitRaw(raw: string): void {
    this.onmessage?.({ data: raw });
  }

  emitClose(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

function createInMemoryWorkerPair() {
  const sockets: FakeWorkerSocket[] = [];
  let terminated = false;
  let fakePerfClock = 100;

  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (cmd: MainToWorkerCommand) => {
      if (terminated) return;
      driver.handleCommand(cmd);
    },
    terminate: () => {
      terminated = true;
    },
  };

  const driver = new WorkerSocketDriver(
    (ev: WorkerToMainEvent) => {
      if (terminated) return;
      worker.onmessage?.({ data: ev });
    },
    {
      createWebSocket: (url) => {
        const sock = new FakeWorkerSocket(url);
        sockets.push(sock);
        return sock;
      },
      perfNow: () => {
        fakePerfClock += 0.35;
        return fakePerfClock;
      },
    }
  );

  return {
    worker,
    sockets,
    driver,
    isTerminated: () => terminated,
  };
}

describe('coalesceSnapshotFrames pure burst coalescing', () => {
  it('keeps only the latest state:snapshot in a burst while preserving all non-snapshot frames in exact order', () => {
    const frames: ServerToClientMessage[] = [
      { type: 'state:snapshot', payload: makeSnapshot(1000, 100.1) },
      {
        type: 'stage:effect',
        payload: { id: 'fx-1', type: 'BIG_ORDER', timestamp: 1001, title: '大单入场' },
      },
      { type: 'state:snapshot', payload: makeSnapshot(1002, 100.2) },
      {
        type: 'console:event_log',
        payload: {
          type: 'CHAT',
          msgId: 'm1',
          timestamp: 1003,
          source: 'simulator',
          user: { userId: 'u1', nickname: '观察员' },
          content: '1',
        },
      },
      { type: 'state:snapshot', payload: makeSnapshot(1004, 100.3) },
      {
        type: 'bridge:status',
        payload: {
          state: 'CONNECTED',
          adapter: 'simulator',
          connectedBridges: 0,
          eventsReceived: 5,
          eventsPerSec: 1.2,
        },
      },
      { type: 'state:snapshot', payload: makeSnapshot(1006, 100.4) },
      { type: 'career:leaderboard', payload: [] },
      { type: 'wealth:leaderboard', payload: [] },
      { type: 'state:snapshot', payload: makeSnapshot(1008, 100.5) },
    ];

    const result = coalesceSnapshotFrames(frames);
    expect(result.droppedSnapshots).toBe(4);
    expect(result.messages.map((m) => m.type)).toEqual([
      'stage:effect',
      'console:event_log',
      'bridge:status',
      'career:leaderboard',
      'wealth:leaderboard',
      'state:snapshot',
    ]);
    const finalSnap = result.messages[result.messages.length - 1];
    expect(finalSnap.type).toBe('state:snapshot');
    if (finalSnap.type === 'state:snapshot') {
      expect(finalSnap.payload.currentPrice).toBe(100.5);
    }
  });

  it('passes single-snapshot batches through without dropping anything', () => {
    const frames: ServerToClientMessage[] = [
      { type: 'state:snapshot', payload: makeSnapshot(2000, 101.0) },
      { type: 'pong', ts: 2001 },
    ];
    const result = coalesceSnapshotFrames(frames);
    expect(result.droppedSnapshots).toBe(0);
    expect(result.messages).toHaveLength(2);
  });
});

describe('WorkerSocketDriver off-thread WebSocket, coalescing, and liveness watchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('delivers steady 4Hz snapshots immediately, coalesces 16ms bursts, and passes non-snapshot frames through with 0ms delay', () => {
    expect(DEFAULT_SNAPSHOT_COALESCE_WINDOW_MS).toBe(16);

    const events: WorkerToMainEvent[] = [];
    const sockets: FakeWorkerSocket[] = [];
    let perfClock = 10;

    const driver = new WorkerSocketDriver((ev) => events.push(ev), {
      createWebSocket: (url) => {
        const s = new FakeWorkerSocket(url);
        sockets.push(s);
        return s;
      },
      perfNow: () => {
        perfClock += 0.25;
        return perfClock;
      },
    });

    driver.handleCommand({
      type: 'CONNECT',
      wsUrl: 'ws://127.0.0.1:3001/ws/stage',
      heartbeatMs: 15_000,
      livenessMs: 40_000,
      initialRequests: [
        { type: 'request:snapshot' },
        { type: 'request:career_leaderboard', limit: 20 },
      ],
    });

    expect(sockets).toHaveLength(1);
    const ws = sockets[0];
    ws.emitOpen();

    expect(ws.sent).toHaveLength(2);
    expect(JSON.parse(ws.sent[0])).toEqual({ type: 'request:snapshot' });

    // Burst of 5 snapshots within 8ms + an immediate stage:effect in the middle
    ws.emitJson({ type: 'state:snapshot', payload: makeSnapshot(1000, 100.1) });
    vi.advanceTimersByTime(2);
    ws.emitJson({ type: 'state:snapshot', payload: makeSnapshot(1002, 100.2) });
    vi.advanceTimersByTime(2);
    ws.emitJson({
      type: 'stage:effect',
      payload: { id: 'fx-burst', type: 'BIG_ORDER', timestamp: 1004, title: '突击' },
    });
    vi.advanceTimersByTime(2);
    ws.emitJson({ type: 'state:snapshot', payload: makeSnapshot(1006, 100.3) });
    vi.advanceTimersByTime(2);
    ws.emitJson({ type: 'state:snapshot', payload: makeSnapshot(1008, 100.4) });
    ws.emitJson({ type: 'state:snapshot', payload: makeSnapshot(1009, 100.5) });

    // Before 16ms window finishes: frame #1 (leading-edge) and stage:effect are ALREADY delivered!
    const messagesBeforeFlush = events
      .filter((e): e is Extract<WorkerToMainEvent, { type: 'MESSAGE' }> => e.type === 'MESSAGE')
      .map((e) => e.msg);
    expect(messagesBeforeFlush).toHaveLength(2);
    expect(messagesBeforeFlush[0].type).toBe('state:snapshot');
    expect(messagesBeforeFlush[1].type).toBe('stage:effect');

    // Advance past 16ms coalescing window -> only the latest snapshot (100.5) flushes!
    vi.advanceTimersByTime(16);
    const snapshotsAfterFlush = events
      .filter((e): e is Extract<WorkerToMainEvent, { type: 'MESSAGE' }> => e.type === 'MESSAGE')
      .map((e) => e.msg)
      .filter((m): m is Extract<ServerToClientMessage, { type: 'state:snapshot' }> => m.type === 'state:snapshot');

    expect(snapshotsAfterFlush).toHaveLength(2);
    expect(snapshotsAfterFlush[0].payload.currentPrice).toBe(100.1);
    expect(snapshotsAfterFlush[1].payload.currentPrice).toBe(100.5);

    // Steady 250ms tick afterwards delivers immediately with 0ms delay
    vi.advanceTimersByTime(250);
    ws.emitJson({ type: 'state:snapshot', payload: makeSnapshot(1300, 101.2) });
    const latestMessages = events
      .filter((e): e is Extract<WorkerToMainEvent, { type: 'MESSAGE' }> => e.type === 'MESSAGE')
      .map((e) => e.msg);
    const lastMsg = latestMessages[latestMessages.length - 1];
    expect(lastMsg.type).toBe('state:snapshot');
    if (lastMsg.type === 'state:snapshot') {
      expect(lastMsg.payload.currentPrice).toBe(101.2);
    }

    // Malformed JSON is safely ignored without crashing
    ws.emitRaw('{not-valid-json');

    const stats = driver.getStats();
    expect(stats.parsedCount).toBe(7); // 6 snapshots + 1 stage:effect
    expect(stats.coalescedDropped).toBe(3); // 100.2, 100.3, 100.4 dropped while 100.5 won
    expect(stats.avgParseMs).toBeGreaterThan(0);

    driver.handleCommand({ type: 'DISPOSE' });
    expect(events[events.length - 1]).toEqual({ type: 'STATE', state: 'closed' });
  });

  it('enforces 15s ping and 40s liveness watchdog reconnect inside the worker', () => {
    const states: string[] = [];
    const sockets: FakeWorkerSocket[] = [];
    const driver = new WorkerSocketDriver(
      (ev) => {
        if (ev.type === 'STATE') states.push(ev.state);
      },
      {
        createWebSocket: (url) => {
          const s = new FakeWorkerSocket(url);
          sockets.push(s);
          return s;
        },
      }
    );

    driver.handleCommand({
      type: 'CONNECT',
      wsUrl: 'ws://127.0.0.1:3001/ws/console',
      heartbeatMs: 15_000,
      livenessMs: 40_000,
      reconnectBaseMs: 1_000,
      reconnectFactor: 1.5,
      reconnectMaxMs: 8_000,
    });

    const first = sockets[0];
    first.emitOpen();
    expect(states.at(-1)).toBe('connected');

    vi.advanceTimersByTime(15_000);
    expect(first.closeCalls).toHaveLength(0);
    expect(JSON.parse(first.sent.at(-1)!).type).toBe('ping');

    vi.advanceTimersByTime(30_000); // 45s total silence > 40s timeout
    expect(first.closeCalls).toHaveLength(1);
    expect(first.closeCalls[0].code).toBe(4000);
    expect(states.at(-1)).toBe('reconnecting');

    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);
    sockets[1].emitOpen();
    expect(states.at(-1)).toBe('connected');

    driver.handleCommand({ type: 'SEND', msg: { type: 'request:snapshot' } });
    expect(JSON.parse(sockets[1].sent.at(-1)!)).toEqual({ type: 'request:snapshot' });

    driver.handleCommand({ type: 'RECONNECT' });
    expect(sockets).toHaveLength(3);

    driver.handleCommand({ type: 'DISPOSE' });
    expect(states.at(-1)).toBe('closed');
  });
});

describe('workerSocketBridge, fallback safety, shared hub, and telemetry stats', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    resetClientWorkerPerfStatsForTests();
  });

  afterEach(() => {
    resetClientWorkerPerfStatsForTests();
    vi.useRealTimers();
    delete (globalThis as { __DISABLE_WS_WORKER__?: boolean }).__DISABLE_WS_WORKER__;
  });

  it('automatically falls back to main-thread socket when Worker is unavailable (Node/Vitest)', () => {
    expect(canUseWebWorker()).toBe(false);

    let fallbackCreated = 0;
    let fallbackReconnected = 0;
    let fallbackDisposed = 0;

    const controller = createWorkerManagedSocket({
      wsUrl: 'ws://127.0.0.1:3001/ws/stage',
      onStateChange: () => {},
      onMessage: () => {},
      createFallback: () => {
        fallbackCreated += 1;
        return {
          reconnect: () => {
            fallbackReconnected += 1;
          },
          dispose: () => {
            fallbackDisposed += 1;
          },
        };
      },
    });

    expect(controller.isWorkerBacked()).toBe(false);
    expect(fallbackCreated).toBe(1);
    expect(getClientWorkerPerfStats().workerModeActive).toBe(false);
    expect(getClientWorkerPerfStats().fallbackSockets).toBe(1);

    controller.reconnect();
    expect(fallbackReconnected).toBe(1);

    controller.dispose();
    expect(fallbackDisposed).toBe(1);
    expect(getClientWorkerPerfStats().fallbackSockets).toBe(0);
  });

  it('falls back immediately if worker construction throws or worker emits a boot error before connecting', () => {
    let fallbackCount = 0;

    // Case 1: synchronous constructor throw
    const c1 = createWorkerManagedSocket({
      wsUrl: 'ws://127.0.0.1:3001/ws/stage',
      onStateChange: () => {},
      onMessage: () => {},
      workerFactory: () => {
        throw new Error('CSP blocked Worker');
      },
      createFallback: () => {
        fallbackCount += 1;
        return { dispose: () => {} };
      },
    });
    expect(c1.isWorkerBacked()).toBe(false);
    expect(fallbackCount).toBe(1);
    c1.dispose();

    // Case 2: async worker.onerror before ever connecting
    let asyncWorkerRef: WorkerLike | null = null;
    let terminated = false;
    const c2 = createWorkerManagedSocket({
      wsUrl: 'ws://127.0.0.1:3001/ws/console',
      onStateChange: () => {},
      onMessage: () => {},
      workerFactory: () => {
        asyncWorkerRef = {
          onmessage: null,
          onerror: null,
          postMessage: () => {},
          terminate: () => {
            terminated = true;
          },
        };
        return asyncWorkerRef;
      },
      createFallback: () => {
        fallbackCount += 1;
        return { dispose: () => {} };
      },
    });
    expect(c2.isWorkerBacked()).toBe(true);
    asyncWorkerRef!.onerror?.(new Error('Module worker failed to load'));
    expect(terminated).toBe(true);
    expect(c2.isWorkerBacked()).toBe(false);
    expect(fallbackCount).toBe(2);
    c2.dispose();
  });

  it('routes worker messages, tracks live getClientWorkerPerfStats(), and shares one worker per wsUrl across subscribers', () => {
    const pair = createInMemoryWorkerPair();
    let factoryCalls = 0;

    const sub1Messages: ServerToClientMessage[] = [];
    const sub2Messages: ServerToClientMessage[] = [];
    const sub1States: string[] = [];
    const sub2States: string[] = [];

    const handle1 = subscribeSharedStream('ws://127.0.0.1:3001/ws/stage', {
      onStateChange: (s) => sub1States.push(s),
      onMessage: (m) => sub1Messages.push(m),
      createFallback: () => ({ dispose: () => {} }),
      workerFactory: () => {
        factoryCalls += 1;
        return pair.worker;
      },
    });

    expect(factoryCalls).toBe(1);
    expect(handle1.isWorkerBacked()).toBe(true);
    const ws = pair.sockets[0];
    ws.emitOpen();

    // Burst 4 snapshots within 6ms
    ws.emitJson({ type: 'state:snapshot', payload: makeSnapshot(1000, 100.2) });
    vi.advanceTimersByTime(2);
    ws.emitJson({ type: 'state:snapshot', payload: makeSnapshot(1002, 100.4) });
    vi.advanceTimersByTime(2);
    ws.emitJson({ type: 'state:snapshot', payload: makeSnapshot(1004, 100.6) });
    vi.advanceTimersByTime(2);
    ws.emitJson({ type: 'state:snapshot', payload: makeSnapshot(1006, 100.8) });
    vi.advanceTimersByTime(20);

    // Second subscriber joins the SAME wsUrl -> reuses existing worker & gets immediate snapshot replay!
    const handle2 = subscribeSharedStream('ws://127.0.0.1:3001/ws/stage', {
      onStateChange: (s) => sub2States.push(s),
      onMessage: (m) => sub2Messages.push(m),
      createFallback: () => ({ dispose: () => {} }),
      workerFactory: () => {
        factoryCalls += 1;
        return pair.worker;
      },
    });

    expect(factoryCalls).toBe(1);
    expect(sub2States).toEqual(['connected']);
    expect(sub2Messages.some((m) => m.type === 'state:snapshot')).toBe(true);

    const stats = getClientWorkerPerfStats();
    expect(stats.workerModeActive).toBe(true);
    expect(stats.activeWorkerSockets).toBe(1);
    expect(stats.sharedChannels).toBe(1);
    expect(stats.sharedSubscribers).toBe(2);
    expect(stats.parsedCount).toBe(4);
    expect(stats.coalescedDropped).toBe(2);
    expect(stats.avgParseMs).toBeGreaterThan(0);

    // Disposing first subscriber keeps worker alive for second subscriber
    handle1.dispose();
    expect(pair.isTerminated()).toBe(false);
    expect(getClientWorkerPerfStats().sharedSubscribers).toBe(1);

    // Disposing last subscriber cleanly terminates worker while archiving cumulative parse stats
    handle2.dispose();
    expect(pair.isTerminated()).toBe(true);
    const afterStats = getClientWorkerPerfStats();
    expect(afterStats.activeWorkerSockets).toBe(0);
    expect(afterStats.sharedChannels).toBe(0);
    expect(afterStats.parsedCount).toBe(4);
    expect(afterStats.coalescedDropped).toBe(2);
  });

  it('supports /studio cross-stream snapshot sharing, excludes self-echo, and checks structural equality', () => {
    const receivedFromStage: number[] = [];
    const unsub = subscribeSharedSnapshots(
      (snap) => receivedFromStage.push(snap.currentPrice),
      'ws://127.0.0.1:3001/ws/console'
    );

    const snap1 = makeSnapshot(5000, 102.5);
    const snap1Clone = makeSnapshot(5000, 102.5);
    const snap2 = makeSnapshot(5250, 103.0);

    // Published from /ws/console should NOT echo back to console listener
    publishSharedSnapshot(snap1, 'ws://127.0.0.1:3001/ws/console');
    expect(receivedFromStage).toEqual([]);

    // Published from /ws/stage delivers to console listener
    publishSharedSnapshot(snap2, 'ws://127.0.0.1:3001/ws/stage');
    expect(receivedFromStage).toEqual([103.0]);

    expect(isSameSnapshotTick(snap1, snap1Clone)).toBe(true);
    expect(isSameSnapshotTick(snap1, snap2)).toBe(false);

    // Same-millisecond mutations (camp switch, feed update, cooldown rule change, pattern switch, autoReply) MUST NOT be dropped
    expect(
      isSameSnapshotTick(
        snap1,
        makeSnapshot(5000, 102.5, {
          sentiment: { ...snap1.sentiment, bullCount: 11, cashCount: 3 },
        })
      )
    ).toBe(false);
    expect(
      isSameSnapshotTick(
        snap1,
        makeSnapshot(5000, 102.5, {
          tradeFeed: [
            {
              id: 'feed_5000_1',
              timestamp: 5000,
              userId: 'u1',
              nickname: '盘手',
              kind: 'BUY',
              message: '扣1拉升',
              price: 102.5,
            },
          ],
        })
      )
    ).toBe(false);
    expect(
      isSameSnapshotTick(snap1, makeSnapshot(5000, 102.5, { cooldownSeconds: 30 }))
    ).toBe(false);
    expect(
      isSameSnapshotTick(
        snap1,
        makeSnapshot(5000, 102.5, {
          pattern: { ...snap1.pattern, id: 'W_BOTTOM', name: 'W双底突破' },
        })
      )
    ).toBe(false);
    expect(
      isSameSnapshotTick(
        snap1,
        makeSnapshot(5000, 102.5, {
          autoReplies: [
            {
              id: 'reply_5000_1',
              userId: 'u1',
              nickname: '萌新',
              topic: 'HOW_TO_PLAY',
              topicLabel: '提问玩法',
              replyText: '扣1做多扣2做空',
              timestamp: 5000,
              accent: 'cyan',
            },
          ],
        })
      )
    ).toBe(false);

    const b1: BridgeStatusSummary = {
      state: 'CONNECTED',
      adapter: 'browser-ingest',
      connectedBridges: 0,
      eventsReceived: 12,
      eventsPerSec: 2.1,
      verifiedLiveFrame: true,
      hookMode: 'hybrid',
      domObservers: 2,
    };
    const b1Copy: BridgeStatusSummary = { ...b1 };
    const b2: BridgeStatusSummary = { ...b1, eventsReceived: 13 };
    expect(isSameBridgeStatus(b1, b1Copy)).toBe(true);
    expect(isSameBridgeStatus(b1, b2)).toBe(false);

    recordDedupedSnapshot();
    expect(getClientWorkerPerfStats().dedupedSnapshots).toBe(1);

    unsub();
  });
});

describe('Host Console multi-core telemetry pill & React.memo optimizations', () => {
  const EMPTY_COOKIE_ALERT: RealGiftCookieAlertState = {
    realChatCount: 0,
    realGiftCount: 0,
    firstRealChatAt: null,
    elapsedSecWithoutGift: 0,
    shouldWarnMissingGiftCookie: false,
  };

  it('formats a green-label-compliant multi-core status chip and renders cleanly in TelemetryHeader', () => {
    const perf: ServerPerfTelemetry = {
      cpuCores: 10,
      uvThreadpoolSize: 10,
      uptimeSec: 3600,
      memoryMb: { rss: 128, heapUsed: 46, heapTotal: 80 },
      eventLoopLagMs: { mean: 0.25, p95: 0.9, max: 2.4 },
      tickMs: { avg: 0.41, p95: 0.95, max: 1.8, count: 120 },
      workerPool: {
        cpuCores: 10,
        workerCount: 4,
        activeWorkers: 4,
        busyWorkers: 0,
        queuedTasks: 0,
        completedTasks: 42,
      },
    };

    const clientStats = {
      workerModeActive: true,
      activeWorkerSockets: 2,
      fallbackSockets: 0,
      sharedChannels: 2,
      sharedSubscribers: 2,
      parsedCount: 160,
      coalescedDropped: 3,
      avgParseMs: 0.18,
      dedupedSnapshots: 40,
    };

    const chip = formatPerfTelemetryChip(perf, clientStats);
    expect(chip).not.toBeNull();
    expect(chip!.label).toBe('⚡ 10核 · Worker×4 · 延迟 0.4ms');
    expect(chip!.tone).toBe('ok');
    expect(containsForbiddenStageText(chip!.label)).toBe(false);
    expect(containsForbiddenStageText(chip!.tooltip)).toBe(false);

    // Client-worker-only fallback when /api/perf is unavailable
    const clientOnlyChip = formatPerfTelemetryChip(null, clientStats);
    expect(clientOnlyChip).not.toBeNull();
    expect(clientOnlyChip!.label).toBe('⚡ Worker×2 · 解析 0.2ms');
    expect(containsForbiddenStageText(clientOnlyChip!.label)).toBe(false);
    expect(containsForbiddenStageText(clientOnlyChip!.tooltip)).toBe(false);

    // Null when neither server perf nor client worker is active
    expect(formatPerfTelemetryChip(null, null)).toBeNull();

    const html = renderToStaticMarkup(
      createElement(TelemetryHeader, {
        compact: false,
        wsState: 'OPEN',
        snapshot: makeSnapshot(10_000, 101.25),
        bridgeStatus: null,
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        perfTelemetry: perf,
        clientWorkerStats: clientStats,
        onPauseToggle: () => {},
        onNextRound: () => {},
        onReconnectWs: () => {},
        onOpenBridgeTab: () => {},
      })
    );
    expect(html).toContain('data-testid="multicore-perf-pill"');
    expect(html).toContain('⚡ 10核 · Worker×4 · 延迟 0.4ms');
  });

  it('memoizes major Console tab and stream components with React.memo', () => {
    const REACT_MEMO_TYPE = Symbol.for('react.memo');
    for (const Comp of [
      MarketDirectorTab,
      InteractivePlaygroundTab,
      DouyinBridgeTab,
      EventLogStream,
      ObsAndRankingsTab,
      TelemetryHeader,
      ToastOverlay,
    ]) {
      expect((Comp as unknown as { $$typeof?: symbol }).$$typeof).toBe(REACT_MEMO_TYPE);
    }
  });

  it('isSameSnapshotTick never drops same-millisecond QUERY bubbles, stock votes, rooftop cooldown cuts, or simulator param changes', () => {
    const base = makeSnapshot(55_000, 100.0);
    base.nextStockCandidates = [
      { index: 0, stock: base.stock, votes: 1 },
      { index: 1, stock: base.stock, votes: 0 },
    ];
    base.traders = [
      {
        userId: 'uid:1001',
        nickname: '查分观众',
        isBot: false,
        zone: 'CASH',
        cash: 1_000,
        equity: 1_000,
        roundStartEquity: 1_000,
        roundPnl: 0,
        roundRoi: 0,
        realizedPnl: 0,
        vaultScore: 0,
        totalScore: 1_000,
        isFollower: true,
        fansClubLevel: 0,
        fansClubLit: false,
        payGrade: 0,
        hasGiftShield: false,
        cooldownUntil: 0,
        cooldownTotalMs: 0,
        leverage: 1,
        position: null,
        wealthTier: 'SPROUT',
        rankTierId: 'sprout',
        rankTierName: '盘面萌芽',
        rankIcon: '🌱',
        careerExp: 0,
        championships: 0,
        winStreak: 0,
        isMarketMaker: false,
        onRooftop: false,
        reviveLikesProgress: 0,
        reviveLikesNeeded: 23,
        reviveCountThisRound: 0,
        liquidationCountThisRound: 0,
        lastActionText: '携 1,000 分 入场！',
        lastActionAt: 54_000,
        joinedAt: 54_000,
        colorSeed: 42,
      },
    ];

    const cloneIdentical: typeof base = JSON.parse(JSON.stringify(base));
    expect(isSameSnapshotTick(base, cloneIdentical)).toBe(true);

    // 1. Same-ms `查` query bubble update on visible trader
    const withQueryBubble: typeof base = JSON.parse(JSON.stringify(base));
    withQueryBubble.traders[0].lastActionText = '📊#1001 1,000分 #1';
    expect(isSameSnapshotTick(base, withQueryBubble)).toBe(false);

    // 2. Same-ms rooftop like cooldown reduction
    const withCooldownCut: typeof base = JSON.parse(JSON.stringify(base));
    withCooldownCut.traders[0].cooldownUntil = 80_000;
    expect(isSameSnapshotTick(base, withCooldownCut)).toBe(false);

    // 3. Same-ms next-round stock vote increment
    const withVote: typeof base = JSON.parse(JSON.stringify(base));
    withVote.nextStockCandidates[1].votes = 1;
    expect(isSameSnapshotTick(base, withVote)).toBe(false);

    // 4. Same-ms simulator intensity / targetBotCount adjustment while enabled remains true
    const withSimIntensity: typeof base = JSON.parse(JSON.stringify(base));
    withSimIntensity.simulator.intensity = 'FRENZY';
    expect(isSameSnapshotTick(base, withSimIntensity)).toBe(false);
  });
});
