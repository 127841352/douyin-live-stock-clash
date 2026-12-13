import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  containsForbiddenStageText,
  type BridgeToServerMessage,
  type LiveEvent,
} from '@livestock/shared';
import { GiftTracker } from './dedup.js';
import {
  DouyinBarrageGrabAdapter,
  DouyinLiveGoAdapter,
  DyhubAdapter,
  buildDouyinLiveGoWsUrl,
  buildDyhubWsUrl,
  validateWsUrl,
  type AdapterStatusEvent,
} from './adapters/index.js';
import {
  BridgeDaemonClient,
  MAX_RECENT_EVENT_TIMESTAMPS,
} from './bridgeClient.js';
import { parseCliArgs } from './cli.js';
import { parseBrowserIngest } from './parsers/browserIngestParser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');
const USERSCRIPT_PATH = path.resolve(
  __dirname,
  '../userscript/douyin-livestock-bridge.user.js'
);

interface StartedWsServer {
  wss: WebSocketServer;
  port: number;
  url: string;
  close: () => Promise<void>;
}

const serversToCleanup: StartedWsServer[] = [];

async function startWsServer(
  onConnection: (ws: WebSocket, req: IncomingMessage) => void
): Promise<StartedWsServer> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const addr = wss.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  wss.on('connection', onConnection);

  const handle: StartedWsServer = {
    wss,
    port,
    url: `ws://127.0.0.1:${port}`,
    close: async () => {
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
  serversToCleanup.push(handle);
  return handle;
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2_500,
  stepMs = 15
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

afterEach(async () => {
  while (serversToCleanup.length > 0) {
    const srv = serversToCleanup.pop();
    if (srv) await srv.close();
  }
});

describe('Adapter URL builders & CLI args', () => {
  it('builds dyhub WS URL with roomId and canonical types query params', () => {
    expect(buildDyhubWsUrl('ws://127.0.0.1:8757/ws', '516466932480')).toBe(
      'ws://127.0.0.1:8757/ws?roomId=516466932480&types=chat,gift,member,like,follow,room,roomStatus'
    );
  });

  it('builds douyinLiveGo WS URL appending roomId without duplicating', () => {
    expect(buildDouyinLiveGoWsUrl('ws://127.0.0.1:1088/ws', '516466932480')).toBe(
      'ws://127.0.0.1:1088/ws/516466932480'
    );
    expect(
      buildDouyinLiveGoWsUrl('ws://127.0.0.1:1088/ws/516466932480', '516466932480')
    ).toBe('ws://127.0.0.1:1088/ws/516466932480');
  });

  it('parses CLI flags cleanly', () => {
    const parsed = parseCliArgs([
      '--server',
      'ws://127.0.0.1:3099/ws/bridge',
      '--adapter',
      'dyhub',
      '--url=ws://127.0.0.1:8757/ws',
      '--room',
      '516466932480',
      '--token',
      'secret-123',
    ]);
    expect(parsed).toEqual({
      serverWsUrl: 'ws://127.0.0.1:3099/ws/bridge',
      adapter: 'dyhub',
      wsUrl: 'ws://127.0.0.1:8757/ws',
      roomId: '516466932480',
      authToken: 'secret-123',
      help: false,
    });
  });
});

describe('Live WS Adapters (ephemeral local WebSocketServers)', () => {
  it('DouyinBarrageGrabAdapter streams double-JSON frames and deduplicates repeat MsgId', async () => {
    const fixture = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'barrage-grab.json'), 'utf8')
    );

    const server = await startWsServer((ws) => {
      ws.send(JSON.stringify(fixture.chat));
      ws.send(JSON.stringify(fixture.chat)); // duplicate MsgId
      ws.send(JSON.stringify(fixture.gift));
    });

    const events: LiveEvent[] = [];
    const statuses: AdapterStatusEvent[] = [];
    const adapter = new DouyinBarrageGrabAdapter({
      config: {
        adapter: 'douyin-barrage-grab',
        wsUrl: server.url,
        autoReconnect: false,
      },
      callbacks: {
        onEvents: (evts) => events.push(...evts),
        onStatus: (st) => statuses.push(st),
      },
    });

    adapter.start();
    await waitFor(() => events.length >= 2);
    adapter.stop();

    expect(events).toHaveLength(2);
    expect(events[0].type).toBe('CHAT');
    expect(events[0].msgId).toBe('7451234567890123456');
    expect(events[1].type).toBe('GIFT');
    expect(statuses.some((s) => s.state === 'CONNECTED')).toBe(true);
  });

  it('DouyinBarrageGrabAdapter automatically reconnects after disconnect and resumes receiving events', async () => {
    const fixture = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'barrage-grab.json'), 'utf8')
    );

    let connectionCount = 0;
    const server = await startWsServer((ws) => {
      connectionCount += 1;
      if (connectionCount === 1) {
        ws.send(JSON.stringify(fixture.enter));
        setTimeout(() => ws.close(1011, 'simulated upstream drop'), 20);
      } else {
        ws.send(JSON.stringify(fixture.follow));
      }
    });

    const events: LiveEvent[] = [];
    const adapter = new DouyinBarrageGrabAdapter({
      config: {
        adapter: 'douyin-barrage-grab',
        wsUrl: server.url,
        autoReconnect: true,
      },
      baseReconnectMs: 50,
      maxReconnectMs: 100,
      callbacks: {
        onEvents: (evts) => events.push(...evts),
        onStatus: () => {},
      },
    });

    adapter.start();
    await waitFor(() => connectionCount >= 2 && events.length >= 2);
    adapter.stop();

    expect(connectionCount).toBeGreaterThanOrEqual(2);
    expect(events.map((e) => e.type)).toEqual(['ENTER', 'FOLLOW']);
  });

  it('DyhubAdapter passes roomId & types query params, tracks __connected/__error, and deduplicates gift repeatEnd', async () => {
    const fixture = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'dyhub.json'), 'utf8')
    );

    let capturedUrl = '';
    const server = await startWsServer((ws, req) => {
      capturedUrl = req.url ?? '';
      ws.send(JSON.stringify(fixture.controlHello));
      ws.send(JSON.stringify(fixture.controlConnecting));
      ws.send(JSON.stringify(fixture.controlConnected));
      ws.send(JSON.stringify(fixture.giftCombo1));
      ws.send(JSON.stringify(fixture.giftCombo2));
      ws.send(JSON.stringify(fixture.giftComboEnd));
    });

    const events: LiveEvent[] = [];
    const statuses: AdapterStatusEvent[] = [];
    const adapter = new DyhubAdapter({
      config: {
        adapter: 'dyhub',
        wsUrl: `${server.url}/ws`,
        roomId: '708764876300',
        autoReconnect: false,
      },
      callbacks: {
        onEvents: (evts) => events.push(...evts),
        onStatus: (st) => statuses.push(st),
      },
    });

    adapter.start();
    await waitFor(() => events.length >= 2);
    adapter.stop();

    expect(capturedUrl).toContain('roomId=708764876300');
    expect(capturedUrl).toContain(
      'types=chat,gift,member,like,follow,room,roomStatus'
    );
    expect(statuses.some((s) => s.state === 'CONNECTED')).toBe(true);
    // 2 + 3 = 5, repeatEnd suppressed
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: 'GIFT', count: 2 });
    expect(events[1]).toMatchObject({ type: 'GIFT', count: 3 });
  });

  it('DouyinLiveGoAdapter sends Bearer auth + ping heartbeat and activates slow backoff on ROOM_OFFLINE without closing WS', async () => {
    const fixture = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'douyin-live-go.json'), 'utf8')
    );

    let capturedAuth = '';
    let capturedPath = '';
    let receivedPing = false;

    const server = await startWsServer((ws, req) => {
      capturedAuth = String(req.headers.authorization ?? '');
      capturedPath = req.url ?? '';
      ws.on('message', (data) => {
        if (data.toString() === 'ping') {
          receivedPing = true;
          ws.send('pong');
        }
      });
      ws.send(JSON.stringify(fixture.systemOffline));
      ws.send(JSON.stringify(fixture.chat));
    });

    const events: LiveEvent[] = [];
    const adapter = new DouyinLiveGoAdapter({
      config: {
        adapter: 'douyin-live-go',
        wsUrl: `${server.url}/ws`,
        roomId: '516466932480',
        authToken: 'live-token-xyz',
        autoReconnect: false,
      },
      heartbeatIntervalMs: 40,
      callbacks: {
        onEvents: (evts) => events.push(...evts),
        onStatus: () => {},
      },
    });

    adapter.start();
    await waitFor(() => receivedPing && events.length >= 2);

    expect(capturedPath).toBe('/ws/516466932480');
    expect(capturedAuth).toBe('Bearer live-token-xyz');
    expect(adapter.isOfflineBackoffActive()).toBe(true);
    expect(adapter.getLastSystemCode()).toBe('ROOM_OFFLINE');
    expect(adapter.getStatus().state).toBe('CONNECTED');
    expect(events[0]).toMatchObject({ type: 'LIVE_STATUS', status: 'OFFLINE' });
    expect(events[1]).toMatchObject({ type: 'CHAT', content: '买多' });

    adapter.stop();
  });
});

describe('BridgeDaemonClient (/ws/bridge live reconfigure + 100ms batching)', () => {
  it('connects to server, handles bridge:configure -> batches bridge:events -> bridge:stop', async () => {
    const bgFixture = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'barrage-grab.json'), 'utf8')
    );

    // 1. Mock upstream DouyinBarrageGrab WS server
    let upstreamClosed = false;
    const upstream = await startWsServer((ws) => {
      ws.on('close', () => {
        upstreamClosed = true;
      });
      ws.send(JSON.stringify(bgFixture.enter));
      ws.send(JSON.stringify(bgFixture.chat));
      ws.send(JSON.stringify(bgFixture.like));
    });

    // 2. Mock @livestock/server /ws/bridge
    const receivedFromBridge: BridgeToServerMessage[] = [];
    let bridgeServerSocket: WebSocket | null = null;
    const mockServer = await startWsServer((ws) => {
      bridgeServerSocket = ws;
      ws.on('message', (data) => {
        receivedFromBridge.push(JSON.parse(data.toString()));
      });
    });

    const client = new BridgeDaemonClient({
      serverWsUrl: mockServer.url,
      bridgeId: 'bridge-test-1',
      batchFlushMs: 50,
      statusHeartbeatMs: 40,
      serverPingMs: 5_000,
      logger: () => {},
    });

    client.start();

    // Wait for bridge:hello
    await waitFor(() =>
      receivedFromBridge.some((m) => m.type === 'bridge:hello')
    );
    const hello = receivedFromBridge.find((m) => m.type === 'bridge:hello');
    expect(hello).toMatchObject({
      type: 'bridge:hello',
      bridgeId: 'bridge-test-1',
      capabilities: ['douyin-barrage-grab', 'dyhub', 'douyin-live-go'],
    });

    // Standby hygiene: wait >2 heartbeat ticks and verify ZERO DISCONNECTED bridge:status overwrites
    await new Promise((r) => setTimeout(r, 110));
    expect(
      receivedFromBridge.filter((m) => m.type === 'bridge:status')
    ).toHaveLength(0);

    // Remotely configure bridge from Host Console -> connect to mock BarrageGrab upstream
    bridgeServerSocket!.send(
      JSON.stringify({
        type: 'bridge:configure',
        config: {
          adapter: 'douyin-barrage-grab',
          wsUrl: upstream.url,
          autoReconnect: false,
        },
      })
    );

    // Wait for batched bridge:events arriving at server
    await waitFor(() => {
      const total = receivedFromBridge
        .filter((m) => m.type === 'bridge:events')
        .reduce((acc, m) => acc + m.events.length, 0);
      return total >= 3;
    });

    const allEvents = receivedFromBridge
      .filter((m) => m.type === 'bridge:events')
      .flatMap((m) => m.events);
    expect(allEvents.map((e) => e.type)).toEqual(['ENTER', 'CHAT', 'LIKE']);
    expect(client.isManagingOutboundAdapter()).toBe(true);
    expect(
      receivedFromBridge.some(
        (m) => m.type === 'bridge:status' && m.status.state === 'CONNECTED'
      )
    ).toBe(true);

    // Remotely stop adapter -> upstream closes AND no trailing/periodic DISCONNECTED overwrite is emitted
    bridgeServerSocket!.send(JSON.stringify({ type: 'bridge:stop' }));
    await waitFor(() => upstreamClosed && !client.isManagingOutboundAdapter());
    // Wait one event-loop turn for any pre-stop in-flight CONNECTED frame to drain, then assert
    // zero DISCONNECTED clobbers and zero periodic status frames while stopped (>2 heartbeat ticks)
    await new Promise((r) => setTimeout(r, 15));
    const statusCountAfterStop = receivedFromBridge.filter(
      (m) => m.type === 'bridge:status'
    ).length;
    await new Promise((r) => setTimeout(r, 110));

    expect(client.getStatusSummary().state).toBe('DISCONNECTED');
    expect(
      receivedFromBridge.filter(
        (m) => m.type === 'bridge:status' && m.status.state === 'DISCONNECTED'
      )
    ).toHaveLength(0);
    expect(
      receivedFromBridge.filter((m) => m.type === 'bridge:status')
    ).toHaveLength(statusCountAfterStop);

    // Switching to server-side simulator mode also emits zero DISCONNECTED bridge:status frames
    bridgeServerSocket!.send(
      JSON.stringify({
        type: 'bridge:configure',
        config: { adapter: 'simulator' },
      })
    );
    await new Promise((r) => setTimeout(r, 110));
    expect(
      receivedFromBridge.filter((m) => m.type === 'bridge:status')
    ).toHaveLength(statusCountAfterStop);

    client.stop();
  });

  it('does not emit a trailing DISCONNECTED bridge:status clobber when client.stop() shuts down an active adapter', async () => {
    const upstream = await startWsServer(() => {});
    const receivedFromBridge: BridgeToServerMessage[] = [];
    let bridgeServerSocket: WebSocket | null = null;
    const mockServer = await startWsServer((ws) => {
      bridgeServerSocket = ws;
      ws.on('message', (data) => {
        receivedFromBridge.push(JSON.parse(data.toString()));
      });
    });

    const client = new BridgeDaemonClient({
      serverWsUrl: mockServer.url,
      bridgeId: 'bridge-shutdown-test',
      batchFlushMs: 50,
      statusHeartbeatMs: 50,
      logger: () => {},
    });

    client.start();
    await waitFor(() =>
      receivedFromBridge.some((m) => m.type === 'bridge:hello')
    );

    bridgeServerSocket!.send(
      JSON.stringify({
        type: 'bridge:configure',
        config: {
          adapter: 'douyin-barrage-grab',
          wsUrl: upstream.url,
          autoReconnect: false,
        },
      })
    );

    await waitFor(() =>
      receivedFromBridge.some(
        (m) => m.type === 'bridge:status' && m.status.state === 'CONNECTED'
      )
    );

    client.stop();
    await new Promise((r) => setTimeout(r, 80));

    const disconnectedFrames = receivedFromBridge.filter(
      (m) => m.type === 'bridge:status' && m.status.state === 'DISCONNECTED'
    );
    expect(disconnectedFrames).toHaveLength(0);
  });

  it('validates wsUrl against SSRF in validateWsUrl, BridgeDaemonClient.configureAdapter, and BaseWsAdapter', async () => {
    const prevEnv = process.env.BRIDGE_ALLOW_REMOTE_WS;
    delete process.env.BRIDGE_ALLOW_REMOTE_WS;

    try {
      // Loopback ws/wss allowed
      expect(validateWsUrl('ws://127.0.0.1:8888').ok).toBe(true);
      expect(validateWsUrl('wss://localhost:8757/ws').ok).toBe(true);
      expect(validateWsUrl('ws://[::1]:1088/ws/123').ok).toBe(true);

      // Dangerous schemes & non-loopback hosts blocked by default
      for (const bad of [
        'http://127.0.0.1:8888',
        'https://127.0.0.1:8888',
        'http://169.254.169.254/latest/meta-data',
        'ws://169.254.169.254/ws',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'ws://evil.com:8888',
        'ws://127.0.0.1.evil.com:8888',
        'ws://127.0.0.1@evil.com:8888',
        'not-a-url',
        '',
      ]) {
        expect(validateWsUrl(bad).ok).toBe(false);
      }

      // Remote ws allowed ONLY when BRIDGE_ALLOW_REMOTE_WS=1 (still blocking http/file)
      process.env.BRIDGE_ALLOW_REMOTE_WS = '1';
      expect(validateWsUrl('ws://192.168.1.50:8888').ok).toBe(true);
      expect(validateWsUrl('http://192.168.1.50:8888').ok).toBe(false);
      expect(validateWsUrl('file:///etc/passwd').ok).toBe(false);
      delete process.env.BRIDGE_ALLOW_REMOTE_WS;

      // BridgeDaemonClient.configureAdapter rejects SSRF URLs and reports ERROR without spawning adapter
      const logs: Array<{ level: string; msg: string }> = [];
      const client = new BridgeDaemonClient({
        logger: (level, msg) => logs.push({ level, msg }),
      });

      client.configureAdapter({
        adapter: 'douyin-barrage-grab',
        wsUrl: 'http://169.254.169.254/latest/meta-data',
      });
      expect(client.isManagingOutboundAdapter()).toBe(false);
      expect(client.getStatusSummary().state).toBe('ERROR');
      expect(client.getStatusSummary().lastError).toMatch(/protocol/i);

      client.configureAdapter({
        adapter: 'dyhub',
        wsUrl: 'ws://evil.example.com:8757/ws',
      });
      expect(client.isManagingOutboundAdapter()).toBe(false);
      expect(client.getStatusSummary().state).toBe('ERROR');
      expect(client.getStatusSummary().lastError).toMatch(/Non-loopback/i);

      // BaseWsAdapter defense-in-depth rejects direct malicious wsUrl without opening a socket
      const adapterStatuses: AdapterStatusEvent[] = [];
      const badAdapter = new DouyinBarrageGrabAdapter({
        config: {
          adapter: 'douyin-barrage-grab',
          wsUrl: 'ws://169.254.169.254:8888',
          autoReconnect: true,
        },
        callbacks: {
          onEvents: () => {},
          onStatus: (st) => adapterStatuses.push(st),
          onLog: () => {},
        },
      });
      badAdapter.start();
      expect(adapterStatuses).toHaveLength(1);
      expect(adapterStatuses[0].state).toBe('ERROR');
      expect(adapterStatuses[0].lastError).toMatch(/Non-loopback/i);
      badAdapter.stop();
    } finally {
      if (prevEnv === undefined) {
        delete process.env.BRIDGE_ALLOW_REMOTE_WS;
      } else {
        process.env.BRIDGE_ALLOW_REMOTE_WS = prevEnv;
      }
    }
  });

  it('enforces maxPayload (256 KiB) on BaseWsAdapter so oversized upstream frames cannot bloat memory', async () => {
    const server = await startWsServer((ws) => {
      // Send a 300 KiB payload (> 256 KiB limit)
      ws.send('x'.repeat(300 * 1024));
    });

    const statuses: AdapterStatusEvent[] = [];
    const events: LiveEvent[] = [];
    const adapter = new DouyinBarrageGrabAdapter({
      config: {
        adapter: 'douyin-barrage-grab',
        wsUrl: server.url,
        autoReconnect: false,
      },
      callbacks: {
        onEvents: (evts) => events.push(...evts),
        onStatus: (st) => statuses.push(st),
        onLog: () => {},
      },
    });

    adapter.start();
    await waitFor(() => statuses.some((s) => s.state === 'ERROR'));
    adapter.stop();

    expect(events).toHaveLength(0);
    expect(
      statuses.some(
        (s) =>
          s.state === 'ERROR' &&
          typeof s.lastError === 'string' &&
          /max payload/i.test(s.lastError)
      )
    ).toBe(true);
  });

  it('terminates and auto-reconnects silent server socket via liveness watchdog, while pong keeps it alive', async () => {
    let connCount = 0;
    const server = await startWsServer((ws) => {
      connCount += 1;
      if (connCount >= 2) {
        // On second connection, respond to ping with pong so socket stays alive
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', ts: msg.ts }));
          }
        });
      }
      // First connection stays completely silent -> triggers watchdog reconnect
    });

    const client = new BridgeDaemonClient({
      serverWsUrl: server.url,
      bridgeId: 'bridge-liveness-test',
      serverPingMs: 40,
      serverLivenessTimeoutMs: 110,
      reconnectBaseMs: 30,
      reconnectMaxMs: 60,
      logger: () => {},
    });

    client.start();
    await waitFor(() => connCount >= 2 && client.getLastServerActivityAt() > 0, 2_500);
    const activityAfterReconnect = client.getLastServerActivityAt();
    expect(activityAfterReconnect).toBeGreaterThan(0);

    // Wait > 2x livenessTimeoutMs on healthy connection; pong replies must prevent any 3rd reconnect
    await new Promise((r) => setTimeout(r, 260));
    expect(connCount).toBe(2);
    expect(client.getLastServerActivityAt()).toBeGreaterThanOrEqual(
      activityAfterReconnect
    );

    client.stop();
  });

  it('tracks BaseWsAdapter pong/message liveness and auto-reconnects when upstream goes silent', async () => {
    let connCount = 0;
    const server = await startWsServer((ws) => {
      connCount += 1;
      if (connCount >= 2) {
        // Second connection answers ping with pong
        ws.on('message', (data) => {
          if (data.toString() === 'ping') {
            ws.send('pong');
          }
        });
      }
    });

    const adapter = new DouyinLiveGoAdapter({
      config: {
        adapter: 'douyin-live-go',
        wsUrl: `${server.url}/ws`,
        roomId: '516466932480',
        autoReconnect: true,
      },
      heartbeatIntervalMs: 35,
      livenessTimeoutMs: 110,
      baseReconnectMs: 30,
      maxReconnectMs: 60,
      callbacks: {
        onEvents: () => {},
        onStatus: () => {},
        onLog: () => {},
      },
    });

    adapter.start();
    await waitFor(() => connCount >= 2, 2_500);
    expect(adapter.getLastActivityAt()).toBeGreaterThan(0);

    // Healthy connection responding with pong stays connected without extra reconnects
    await new Promise((r) => setTimeout(r, 250));
    expect(connCount).toBe(2);

    adapter.stop();
  });

  it('bounds recentEventTimestamps to 20,000 in O(1) inside enqueueEvents and rate-limits queue overflow warnings', () => {
    const warns: string[] = [];
    const client = new BridgeDaemonClient({
      maxQueueSize: 50,
      maxBatchSize: 100,
      logger: (level, msg) => {
        if (level === 'warn') warns.push(msg);
      },
    });

    const makeChat = (i: number): LiveEvent => ({
      type: 'CHAT',
      msgId: `m-${i}`,
      source: 'dyhub',
      timestamp: Date.now(),
      user: { userId: `u-${i}`, nickname: `用户${i}` },
      content: '1',
    });

    // Enqueue 25,000 events WITHOUT ever calling getStatusSummary()
    const batch: LiveEvent[] = [];
    for (let i = 0; i < 25_000; i++) {
      batch.push(makeChat(i));
    }

    const start = performance.now();
    // Feed in chunks of 10 -> 2,500 calls causing ~2,495 consecutive queue overflows
    for (let i = 0; i < batch.length; i += 10) {
      client.enqueueEvents(batch.slice(i, i + 10));
    }
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(200);
    expect(client.getRecentEventWindowSize()).toBe(MAX_RECENT_EVENT_TIMESTAMPS);
    expect(
      (client as unknown as { recentEventTimestamps: number[] })
        .recentEventTimestamps.length
    ).toBeLessThanOrEqual(MAX_RECENT_EVENT_TIMESTAMPS);

    // Rate-limited overflow warning: 1 warn instead of ~2,495 lines!
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('Outbound event queue overflow');

    // Status summary reports bounded eventsPerSec cleanly
    const summary = client.getStatusSummary();
    expect(summary.eventsReceived).toBe(25_000);
    expect(summary.eventsPerSec).toBe(2_000);

    // Rate-limit window resets after 5s and reports accumulated dropped count
    const realNow = Date.now;
    try {
      const futureNow = realNow() + 5_500;
      Date.now = () => futureNow;
      client.enqueueEvents([makeChat(25_001)]);
      expect(warns).toHaveLength(2);
      expect(warns[1]).toContain('dropped');
    } finally {
      Date.now = realNow;
    }
  });

  it('enforces maxPayload (256 KiB) on BridgeDaemonClient server socket', async () => {
    const server = await startWsServer((ws) => {
      ws.send('y'.repeat(300 * 1024));
    });

    const errors: string[] = [];
    const client = new BridgeDaemonClient({
      serverWsUrl: server.url,
      bridgeId: 'bridge-maxpayload-test',
      reconnectBaseMs: 5_000,
      logger: (level, msg) => {
        if (level === 'error') errors.push(msg);
      },
    });

    client.start();
    await waitFor(() => errors.some((e) => /max payload/i.test(e)));
    client.stop();

    expect(errors.some((e) => /max payload/i.test(e))).toBe(true);
  });
});

describe('Tampermonkey userscript verification', () => {
  it('exists, contains required Tampermonkey metadata grants, and parses as valid JavaScript', () => {
    const source = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
    expect(source).toContain('// ==UserScript==');
    expect(source).toContain('@version      2.3.0');
    expect(source).toContain('能量大乱斗 · Energy Clash Arena');
    expect(source).toContain('能量桥接');
    expect(source).toContain('@match        https://live.douyin.com/*');
    expect(source).toContain('@grant        GM_xmlhttpRequest');
    expect(source).toContain('@grant        unsafeWindow');
    expect(source).toContain('@connect      127.0.0.1');
    expect(source).toContain('@connect      localhost');
    expect(source).toContain('@run-at       document-start');
    expect(source).toContain('http://127.0.0.1:3001/api/bridge/ingest');
    expect(source).toContain('scheduleMicrotaskFlush');
    expect(source).toContain('installWebSocketTap');
    expect(source).toContain('__reactProps$');
    expect(source).toContain('__reactFiber$');
    expect(source).toContain('MutationObserver');

    // Verify valid JS syntax using Node's vm.Script compiler
    expect(() => new vm.Script(source, { filename: 'douyin-livestock-bridge.user.js' })).not.toThrow();
  });

  it('fallbackParseDomNode parses gift, follow, share, join, like, chat lines and resists chat spoofing', () => {
    const source = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
    let hooks: {
      fallbackParseDomNode: (
        el: { textContent: string },
        isBottom: boolean
      ) => Record<string, unknown> | null;
    } | null = null;

    const sandbox: Record<string, unknown> = {
      window: {
        location: { pathname: '/516466932480' },
        localStorage: { getItem: () => null, setItem: () => {} },
        addEventListener: () => {},
        innerWidth: 1280,
        innerHeight: 800,
      },
      document: { readyState: 'complete', body: null },
      Element: class {},
      Set,
      WeakSet,
      WeakMap,
      Map,
      Date,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      JSON,
      URL,
      __LIVESTOCK_BRIDGE_TEST_REGISTER__: (registered: typeof hooks) => {
        hooks = registered;
      },
    };
    sandbox.globalThis = sandbox;

    vm.runInNewContext(source, sandbox, {
      filename: 'douyin-livestock-bridge.user.js',
    });

    expect(hooks).not.toBeNull();
    const parseDom = hooks!.fallbackParseDomNode;

    // 1. Gift DOM fallback variants
    const gift1 = parseDom({ textContent: '榜一大哥 送出了 跑车 x2' }, false);
    expect(gift1).toMatchObject({
      message_type: 'gift',
      room_id: '516466932480',
      user_nickName: '榜一大哥',
      gift_name: '跑车',
      gift_combo_count: '2',
      gift_total_count: '2',
    });

    const gift2 = parseDom({ textContent: '游资老王 送出了 小心心 × 10' }, false);
    expect(gift2).toMatchObject({
      message_type: 'gift',
      user_nickName: '游资老王',
      gift_name: '小心心',
      gift_combo_count: '10',
    });

    const gift3 = parseDom({ textContent: '大户 送给主播 嘉年华' }, false);
    expect(gift3).toMatchObject({
      message_type: 'gift',
      user_nickName: '大户',
      gift_name: '嘉年华',
      gift_combo_count: '1',
    });

    // 2. Follow & share DOM fallback variants
    const follow1 = parseDom({ textContent: '新粉丝 关注了主播' }, false);
    expect(follow1).toMatchObject({
      message_type: 'follow',
      user_nickName: '新粉丝',
    });

    const follow2 = parseDom({ textContent: '老股民 关注了直播间' }, true);
    expect(follow2).toMatchObject({
      message_type: 'follow',
      user_nickName: '老股民',
    });

    const share1 = parseDom({ textContent: '转发达人 分享了直播间' }, false);
    expect(share1).toMatchObject({
      message_type: 'share',
      user_nickName: '转发达人',
    });

    // 3. Join, like & chat fallbacks
    expect(parseDom({ textContent: '散户甲 来了' }, true)).toMatchObject({
      message_type: 'join',
      user_nickName: '散户甲',
    });
    expect(
      parseDom({ textContent: '点赞王 为主播点赞了(15)' }, true)
    ).toMatchObject({
      message_type: 'like',
      user_nickName: '点赞王',
      like_count: 15,
    });
    expect(parseDom({ textContent: '短线王：满仓做多' }, false)).toMatchObject({
      message_type: 'text',
      user_nickName: '短线王',
      content: '满仓做多',
    });

    // 4. Anti-spoof: regular chat messages containing gift/follow text must stay CHAT, never GIFT/FOLLOW
    const spoofGift = parseDom(
      { textContent: '骗子：送出了 嘉年华 x99' },
      false
    );
    expect(spoofGift).toMatchObject({
      message_type: 'text',
      user_nickName: '骗子',
      content: '送出了 嘉年华 x99',
    });

    const spoofFollow = parseDom({ textContent: '骗子：关注了主播' }, false);
    expect(spoofFollow).toMatchObject({
      message_type: 'text',
      user_nickName: '骗子',
      content: '关注了主播',
    });

    // 5. End-to-end compatibility with parseBrowserIngest (including 2026 diamond lookup fallback!)
    const normalized = parseBrowserIngest([gift1!, follow1!, share1!]);
    expect(normalized).toHaveLength(3);
    expect(normalized[0]).toMatchObject({
      type: 'GIFT',
      giftName: '跑车',
      count: 2,
      diamondCount: 1200, // 2026 KNOWN_DOUYIN_GIFTS fallback
      totalDiamonds: 2400,
    });
    expect(normalized[1]).toMatchObject({ type: 'FOLLOW' });
    expect(normalized[2]).toMatchObject({ type: 'SHARE' });
  });

  it('convertFiberMessageToPayload extracts V2 user/fan/badge/groupCount/enterAction fields, filters action=7, and isolates anonymous users', () => {
    const source = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
    let hooks: {
      convertFiberMessageToPayload: (
        msgObj: Record<string, unknown>
      ) => Record<string, unknown> | null;
      extractUserFields: (
        user: Record<string, unknown> | null,
        msgId?: string
      ) => Record<string, unknown>;
    } | null = null;

    const sandbox: Record<string, unknown> = {
      window: {
        location: { pathname: '/516466932480' },
        localStorage: { getItem: () => null, setItem: () => {} },
        addEventListener: () => {},
        innerWidth: 1280,
        innerHeight: 800,
      },
      document: { readyState: 'complete', body: null },
      Element: class {},
      Set,
      WeakSet,
      WeakMap,
      Map,
      Date,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      JSON,
      URL,
      __LIVESTOCK_BRIDGE_TEST_REGISTER__: (registered: typeof hooks) => {
        hooks = registered;
      },
    };
    sandbox.globalThis = sandbox;

    vm.runInNewContext(source, sandbox, {
      filename: 'douyin-livestock-bridge.user.js',
    });

    expect(hooks).not.toBeNull();
    const convertFiber = hooks!.convertFiberMessageToPayload;

    // 1. Rich Fiber WebcastMemberMessage (action=1) with dual-ID, followStatus, fansClubStatus, anchorId, payGrade & V年 badge
    const joinPayload = convertFiber({
      method: 'WebcastMemberMessage',
      common: { msg_id: '7451234567890123801', room_id: '7381234567890123456' },
      action: 1,
      user_enter_tip_type: 6,
      member_count: 888,
      effect_config: { type: 1 },
      user: {
        id_str: '101652211677',
        sec_uid: 'MS4wLjABAAAA_fiber77',
        nickname: '纤维大户',
        gender: 1,
        follow_info: { follow_status: 2, invalid_follow_status: false },
        pay_grade: { level: 38 },
        fans_club: {
          data: {
            club_name: '多空团',
            level: 11,
            user_fans_club_status: 1,
            anchor_id: '88888888',
          },
        },
        badge_image_list_v2: [
          {
            image_type: 59,
            url_list: ['https://p3.douyinpic.com/subscribe_new_yearly.png'],
          },
        ],
      },
    });

    expect(joinPayload).toMatchObject({
      message_type: 'join',
      msg_id: '7451234567890123801',
      user_id: '101652211677',
      numericUid: '101652211677',
      secUid: 'MS4wLjABAAAA_fiber77',
      followStatus: 2,
      payGrade: 38,
      fansClubLevel: 11,
      fansClubStatus: 1,
      fansClubAnchorId: '88888888',
      user_badges: ['V年'],
      enterAction: 1,
      enter_tip_type: 6,
      has_vip_entrance: true,
    });

    // 2. Non-entry MemberMessage (action=7 / is_set_to_admin) MUST be filtered out!
    expect(
      convertFiber({
        method: 'WebcastMemberMessage',
        common: { msg_id: '7451234567890123802' },
        action: 7,
        is_set_to_admin: true,
        user: { id_str: '101652211678', nickname: '新房管' },
      })
    ).toBeNull();

    // 3. Anonymous/mystery Fiber user gets isolated anon:<msgId> & isAnonymous=true
    const anonPayload = convertFiber({
      method: 'WebcastChatMessage',
      common: { msg_id: '7451234567890123803' },
      content: '1',
      user: { id: 0, nickname: '神秘人007', is_anonymous: true, mystery_man: 2 },
    });
    expect(anonPayload).toMatchObject({
      message_type: 'text',
      user_id: 'anon:7451234567890123803',
      isAnonymous: true,
      content: '1',
    });

    // 3b. Real Douyin viewer with mystery_man=1 (normal public user enum!) MUST keep isAnonymous=false & real userId,
    //     whereas mystery_man=2 (true mystery man) or is_anonymous=true MUST emit isAnonymous=true!
    const realPublicPayload = convertFiber({
      method: 'WebcastChatMessage',
      common: { msg_id: '7451234567890123810' },
      content: '1',
      user: {
        id_str: '3010900338422943',
        sec_uid: 'MS4wLjABAAAA_shusheng',
        nickname: '书生@',
        mystery_man: 1,
      },
    });
    expect(realPublicPayload).toMatchObject({
      message_type: 'text',
      user_id: '3010900338422943',
      numericUid: '3010900338422943',
      secUid: 'MS4wLjABAAAA_shusheng',
      user_nickName: '书生@',
      isAnonymous: false,
      user_is_anonymous: false,
    });

    const mysteryTwoOnly = convertFiber({
      method: 'WebcastChatMessage',
      common: { msg_id: '7451234567890123811' },
      content: '2',
      user: {
        id_str: '3010900338422943',
        sec_uid: 'MS4wLjABAAAA_shusheng',
        nickname: '神秘人009',
        mystery_man: 2,
      },
    });
    expect(mysteryTwoOnly).toMatchObject({
      message_type: 'text',
      isAnonymous: true,
      user_is_anonymous: true,
    });

    const explicitAnonWithMysteryOne = convertFiber({
      method: 'WebcastChatMessage',
      common: { msg_id: '7451234567890123812' },
      content: '2',
      user: {
        id_str: '3010900338422943',
        nickname: '神秘人010',
        mystery_man: 1,
        is_anonymous: true,
      },
    });
    expect(explicitAnonWithMysteryOne).toMatchObject({
      message_type: 'text',
      isAnonymous: true,
      user_is_anonymous: true,
    });

    // 4. Fiber WebcastGiftMessage extracts groupCount and round-trips cleanly through parseBrowserIngest
    const giftPayload = convertFiber({
      method: 'WebcastGiftMessage',
      common: { msg_id: '7451234567890123804' },
      user: { id_str: '101652211677', sec_uid: 'MS4wLjABAAAA_fiber77', nickname: '纤维大户' },
      gift: { id: '7001', name: '甜甜圈', type: 1 },
      repeat_count: 2,
      group_count: 10,
      group_id: '999888777',
      fan_ticket_count: 1040,
      repeat_end: 0,
    });
    expect(giftPayload).toMatchObject({
      message_type: 'gift',
      gift_name: '甜甜圈',
      groupCount: 10,
      gift_group_count: 10,
      gift_combo_count: '2',
      gift_type: 1,
      gift_fan_ticket_count: 1040,
    });

    // Round-trip through parseBrowserIngest
    const roundTripped = parseBrowserIngest([joinPayload!, anonPayload!, giftPayload!]);
    expect(roundTripped).toHaveLength(3);
    expect(roundTripped[0]).toMatchObject({
      type: 'ENTER',
      enterAction: 1,
      enterTipType: 6,
      hasVipEntranceEffect: true,
      user: {
        userId: '101652211677',
        numericUid: '101652211677',
        secUid: 'MS4wLjABAAAA_fiber77',
        followStatus: 2,
        payGrade: 38,
        fansClubLevel: 11,
        fansClubStatus: 1,
        fansClubAnchorId: '88888888',
        isRoomMember: true,
      },
    });
    expect(roundTripped[1]).toMatchObject({
      type: 'CHAT',
      user: { userId: 'anon:7451234567890123803', isAnonymous: true },
    });
    expect(roundTripped[2]).toMatchObject({
      type: 'GIFT',
      giftName: '甜甜圈',
      count: 20, // 2 * 10
      groupCount: 10,
      diamondCount: 52, // 2026 fallback
      totalDiamonds: 1040,
      giftType: 1,
      fanTicketCount: 1040,
    });
  });

  it('validates saved endpointUrl to local http://127.0.0.1 or http://localhost, re-queues with priority overflow & exponential backoff, and drains via 0ms microtask on 2xx', async () => {
    const source = fs.readFileSync(USERSCRIPT_PATH, 'utf8');

    type GmReqOptions = {
      method: string;
      url: string;
      data?: string;
      onload?: (res: { status: number }) => void;
      onerror?: () => void;
      ontimeout?: () => void;
    };

    interface ScheduledTimer {
      fn: () => void;
      delayMs: number;
    }

    interface UserscriptHooks {
      sanitizeEndpointUrl: (raw: unknown) => string;
      enqueuePayload: (payload: Record<string, unknown>) => void;
      trimOutboundQueue: (preferTail: boolean) => void;
      requeueFailedBatch: (batch: Array<Record<string, unknown>>) => void;
      flushQueue: () => void;
      checkServerHealth: () => void;
      buildHeartbeatPayload: () => { events: Array<Record<string, unknown>> };
      sendHeartbeat: () => void;
      attachObservers: () => void;
      processAddedElement: (el: unknown, isBottom: boolean) => void;
      makeDomPseudoUid: (nickname: string) => string;
      convertFiberMessageToPayload: (msgObj: Record<string, unknown>) => Record<string, unknown> | null;
      extractUserFields: (user: Record<string, unknown> | null, msgId?: string) => Record<string, unknown>;
      fallbackParseDomNode: (el: { textContent: string }, isBottom: boolean) => Record<string, unknown> | null;
      getHookMode: () => string;
      getPillVisualState: () => { state: string; label: string };
      getEndpointUrl: () => string;
      setEndpointUrl: (next: unknown) => string;
      getOutboundQueue: () => Array<Record<string, unknown>>;
      getMaxBatchSize: () => number;
      getMaxQueueSize: () => number;
      getForwardedCount: () => number;
      getRetryBackoffMs: () => number;
      getNextRetryAt: () => number;
      getActiveObserverCount: () => number;
      getWsFramesCaptured: () => number;
      getLastRttMs: () => number | null;
      getScriptVersion: () => string;
    }

    function loadUserscriptWithEnv(options: {
      storedEndpoint?: unknown;
      gmRequests?: GmReqOptions[];
      nowRef?: { value: number };
      timers?: ScheduledTimer[];
    }): { hooks: UserscriptHooks; savedStore: Record<string, unknown> } {
      let registered: UserscriptHooks | null = null;
      const savedStore: Record<string, unknown> = {};
      const FakeDate = class extends Date {
        static override now(): number {
          return options.nowRef ? options.nowRef.value : Date.now();
        }
      };
      const sandbox: Record<string, unknown> = {
        window: {
          location: { pathname: '/516466932480' },
          localStorage: { getItem: () => null, setItem: () => {} },
          addEventListener: () => {},
          innerWidth: 1280,
          innerHeight: 800,
        },
        document: { readyState: 'complete', body: null },
        Element: class {},
        GM_getValue: (key: string, fallback: unknown) =>
          key === 'livestock_bridge_endpoint' &&
          options.storedEndpoint !== undefined
            ? options.storedEndpoint
            : fallback,
        GM_setValue: (key: string, val: unknown) => {
          savedStore[key] = val;
        },
        GM_xmlhttpRequest: (req: GmReqOptions) => {
          options.gmRequests?.push(req);
        },
        setTimeout: (fn: () => void, delayMs: number) => {
          options.timers?.push({ fn, delayMs });
          return options.timers ? options.timers.length : 1;
        },
        clearTimeout: () => {},
        Set,
        WeakSet,
        WeakMap,
        Map,
        Date: FakeDate,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        JSON,
        URL,
        __LIVESTOCK_BRIDGE_TEST_REGISTER__: (h: UserscriptHooks) => {
          registered = h;
        },
      };
      sandbox.globalThis = sandbox;
      vm.runInNewContext(source, sandbox, {
        filename: 'douyin-livestock-bridge.user.js',
      });
      expect(registered).not.toBeNull();
      return { hooks: registered!, savedStore };
    }

    // 1. Saved malicious/remote endpoint falls back safely to default local endpoint
    const badLoad = loadUserscriptWithEnv({
      storedEndpoint: 'https://evil.example.com/steal',
    });
    expect(badLoad.hooks.getEndpointUrl()).toBe(
      'http://127.0.0.1:3001/api/bridge/ingest'
    );
    expect(badLoad.savedStore.livestock_bridge_endpoint).toBe(
      'http://127.0.0.1:3001/api/bridge/ingest'
    );
    expect(badLoad.hooks.getMaxBatchSize()).toBe(80);
    expect(badLoad.hooks.getMaxQueueSize()).toBe(600);

    // sanitizeEndpointUrl checks
    const sanitize = badLoad.hooks.sanitizeEndpointUrl;
    expect(sanitize('http://127.0.0.1:3002/api/bridge/ingest')).toBe(
      'http://127.0.0.1:3002/api/bridge/ingest'
    );
    expect(sanitize('http://localhost:3001/api/bridge/ingest')).toBe(
      'http://localhost:3001/api/bridge/ingest'
    );
    for (const unsafe of [
      'https://127.0.0.1:3001/api/bridge/ingest',
      'http://169.254.169.254/latest/meta-data',
      'http://192.168.1.50:3001/api/bridge/ingest',
      'http://127.0.0.1.evil.com/api/bridge/ingest',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'not a valid url',
      '',
    ]) {
      expect(sanitize(unsafe)).toBe('http://127.0.0.1:3001/api/bridge/ingest');
    }

    // 2. Valid localhost endpoint preserved on load
    const localhostLoad = loadUserscriptWithEnv({
      storedEndpoint: 'http://localhost:3099/api/bridge/ingest',
    });
    expect(localhostLoad.hooks.getEndpointUrl()).toBe(
      'http://localhost:3099/api/bridge/ingest'
    );

    // 3. Transient onerror & ontimeout re-queue failed batch to front with exponential backoff (500 -> 1000 -> 2000 -> 4000 -> 8000 cap)
    const requests: GmReqOptions[] = [];
    const timers: ScheduledTimer[] = [];
    const nowRef = { value: 1_000_000 };
    const retryEnv = loadUserscriptWithEnv({
      gmRequests: requests,
      nowRef,
      timers,
    });
    const queue = retryEnv.hooks.getOutboundQueue();
    const maxQueueSize = retryEnv.hooks.getMaxQueueSize();

    queue.push(
      { msg_id: 'gift-1', message_type: 'gift' },
      { msg_id: 'follow-2', message_type: 'follow' }
    );

    // Flush 1 -> transient onerror while a new event arrived in queue -> 500ms backoff
    retryEnv.hooks.flushQueue();
    expect(requests).toHaveLength(1);
    expect(queue).toHaveLength(0);
    queue.push({ msg_id: 'chat-3', message_type: 'text' });

    requests[0].onerror?.();
    expect(queue.map((e) => e.msg_id)).toEqual(['gift-1', 'follow-2', 'chat-3']);
    expect(retryEnv.hooks.getRetryBackoffMs()).toBe(500);

    // Retry storm guard: immediate flushQueue() inside backoff window MUST NOT fire!
    nowRef.value += 200;
    retryEnv.hooks.flushQueue();
    expect(requests).toHaveLength(1);

    // Advance past 500ms backoff -> Flush 2 -> ontimeout when queue is full (600 passive joins) -> 1000ms backoff
    nowRef.value += 300;
    retryEnv.hooks.flushQueue();
    expect(requests).toHaveLength(2);
    expect(queue).toHaveLength(0);

    for (let i = 0; i < maxQueueSize; i++) {
      queue.push({ msg_id: `fill-${i}`, message_type: 'join' });
    }
    requests[1].ontimeout?.();

    // Queue size strictly capped at 600, passive joins trimmed, failed high-priority batch sits at the front
    expect(queue).toHaveLength(maxQueueSize);
    expect(queue[0].msg_id).toBe('gift-1');
    expect(queue[1].msg_id).toBe('follow-2');
    expect(queue[2].msg_id).toBe('chat-3');
    expect(retryEnv.hooks.getRetryBackoffMs()).toBe(1000);

    // Verify full exponential backoff escalation: 1000 -> 2000 -> 4000 -> 8000 -> 8000 (capped)
    for (const expectedNext of [2000, 4000, 8000, 8000]) {
      const waitMs = retryEnv.hooks.getRetryBackoffMs();
      nowRef.value += waitMs - 1;
      const beforeCount = requests.length;
      retryEnv.hooks.flushQueue();
      expect(requests).toHaveLength(beforeCount); // still gated!
      nowRef.value += 1;
      retryEnv.hooks.flushQueue();
      expect(requests).toHaveLength(beforeCount + 1);
      requests[requests.length - 1].onerror?.();
      expect(retryEnv.hooks.getRetryBackoffMs()).toBe(expectedNext);
    }

    // Advance past 8000ms backoff -> 2xx onload resets backoff to 0 AND schedules 10ms drain for remaining queue!
    nowRef.value += 8000;
    retryEnv.hooks.flushQueue();
    const okReq = requests[requests.length - 1];
    const sentBatch = JSON.parse(okReq.data ?? '[]') as Array<{ msg_id: string }>;
    expect(sentBatch).toHaveLength(80); // MAX_BATCH_SIZE = 80
    expect(sentBatch[0].msg_id).toBe('gift-1');
    expect(sentBatch[1].msg_id).toBe('follow-2');
    expect(sentBatch[2].msg_id).toBe('chat-3');

    timers.length = 0;
    nowRef.value += 14;
    okReq.onload?.({ status: 200 });
    expect(retryEnv.hooks.getRetryBackoffMs()).toBe(0);
    expect(retryEnv.hooks.getForwardedCount()).toBe(80);
    expect(retryEnv.hooks.getLastRttMs()).toBe(14);
    // Remaining 520 events schedule a 0ms microtask drain (ZERO setTimeout throttling!)
    expect(timers).toHaveLength(0);
    const reqCountBeforeDrain = requests.length;
    await Promise.resolve();
    await Promise.resolve();
    expect(requests).toHaveLength(reqCountBeforeDrain + 1);

    // 4. Priority-aware overflow trimming drops passive join/member/enter BEFORE chat/gift/follow
    const prioEnv = loadUserscriptWithEnv({ gmRequests: [], nowRef: { value: 2_000_000 } });
    const pQueue = prioEnv.hooks.getOutboundQueue();
    for (let i = 0; i < 300; i++) {
      pQueue.push({ msg_id: `j-${i}`, message_type: i % 2 === 0 ? 'join' : 'member' });
    }
    for (let i = 0; i < 300; i++) {
      pQueue.push({
        msg_id: `hi-${i}`,
        message_type: i % 3 === 0 ? 'gift' : i % 3 === 1 ? 'follow' : 'text',
      });
    }
    // Overflow with 100 new high-priority chats -> drops 100 passive joins, keeps ALL 300 original hi + 100 new chats!
    for (let i = 0; i < 100; i++) {
      pQueue.push({ msg_id: `new-chat-${i}`, message_type: 'text' });
    }
    prioEnv.hooks.trimOutboundQueue(false);
    expect(pQueue).toHaveLength(600);
    expect(pQueue.filter((e) => e.message_type === 'join' || e.message_type === 'member')).toHaveLength(200);
    expect(pQueue.filter((e) => e.message_type === 'gift' || e.message_type === 'follow' || e.message_type === 'text')).toHaveLength(400);

    // When queue has 600 high-priority events, pushing a passive enter drops the passive enter instead of evicting a gift!
    pQueue.length = 0;
    for (let i = 0; i < 600; i++) {
      pQueue.push({ msg_id: `g-${i}`, message_type: 'gift' });
    }
    pQueue.push({ msg_id: 'passive-enter', message_type: 'enter' });
    prioEnv.hooks.trimOutboundQueue(false);
    expect(pQueue).toHaveLength(600);
    expect(pQueue.every((e) => e.message_type === 'gift')).toBe(true);
  });

  it('truthful pill status stays AMBER when server OK but obs=0, flips GREEN + sends 10s heartbeat on attach, and avoids forbidden words', () => {
    const source = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
    type GmReq = {
      method: string;
      url: string;
      data?: string;
      onload?: (res: { status: number }) => void;
      onerror?: () => void;
    };

    class MockElement {
      textContent = '';
      className = '';
      parentElement: MockElement | null = null;
      children: MockElement[] = [];
      constructor(public selectorKey = '') {}
      querySelectorAll() {
        return this.children;
      }
      contains(other: unknown) {
        return other === this || this.children.includes(other as MockElement);
      }
    }

    interface MockObserverRecord {
      target: MockElement;
      options: Record<string, unknown>;
      callback: (mutations: unknown[]) => void;
    }

    const observerRecords: MockObserverRecord[] = [];
    const gmRequests: GmReq[] = [];
    const selectorMap = new Map<string, MockElement>();
    const mountedElements = new Set<MockElement>();

    let hooks: {
      checkServerHealth: () => void;
      sendHeartbeat: () => void;
      buildHeartbeatPayload: () => { events: Array<Record<string, unknown>> };
      attachObservers: () => void;
      getPillVisualState: () => { state: string; label: string };
      getHookMode: () => string;
      getActiveObserverCount: () => number;
      getForwardedCount: () => number;
      getOutboundQueue: () => Array<Record<string, unknown>>;
    } | null = null;

    const sandbox: Record<string, unknown> = {
      window: {
        location: { pathname: '/516466932480' },
        localStorage: { getItem: () => null, setItem: () => {} },
        addEventListener: () => {},
        innerWidth: 1280,
        innerHeight: 800,
      },
      document: {
        readyState: 'complete',
        body: null,
        querySelector: (sel: string) => selectorMap.get(sel) ?? null,
        contains: (el: MockElement) => mountedElements.has(el),
      },
      Element: MockElement,
      MutationObserver: class {
        constructor(private readonly cb: (mutations: unknown[]) => void) {}
        observe(target: MockElement, options: Record<string, unknown>) {
          observerRecords.push({ target, options, callback: this.cb });
        }
        disconnect() {}
      },
      GM_xmlhttpRequest: (req: GmReq) => {
        gmRequests.push(req);
      },
      setTimeout: () => 1,
      clearTimeout: () => {},
      Set,
      WeakSet,
      WeakMap,
      Map,
      Date,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      JSON,
      URL,
      __LIVESTOCK_BRIDGE_TEST_REGISTER__: (h: typeof hooks) => {
        hooks = h;
      },
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(source, sandbox, {
      filename: 'douyin-livestock-bridge.user.js',
    });

    expect(hooks).not.toBeNull();

    // 1. Initial state before health check
    expect(hooks!.getPillVisualState()).toEqual({ state: 'connecting', label: '连接中' });

    // 2. /api/health returns 200, but activeObservers.size === 0 -> AMBER warning (NOT false green!)
    hooks!.checkServerHealth();
    expect(gmRequests).toHaveLength(1);
    expect(gmRequests[0].url).toBe('http://127.0.0.1:3001/api/health');
    gmRequests[0].onload?.({ status: 200 });

    const warnState = hooks!.getPillVisualState();
    expect(warnState.state).toBe('warning');
    expect(warnState.label).toBe('服务在线 · 等待直播间弹幕挂载 obs=0');
    expect(hooks!.getHookMode()).toBe('none');
    expect(containsForbiddenStageText(warnState.label)).toBe(false);

    // Heartbeat when obs=0 reports dom_observers: 0, hook_mode: 'none'
    const hb0 = hooks!.buildHeartbeatPayload();
    expect(hb0.events).toHaveLength(1);
    expect(hb0.events[0]).toMatchObject({
      message_type: 'heartbeat',
      room_id: '516466932480',
      dom_observers: 0,
      hook_mode: 'none',
      script_version: '2.3.0',
    });

    // 3. Fallback resilience selectors mount chat + bottom containers -> immediate heartbeat + GREEN pill!
    const chatEl = new MockElement('chat');
    const bottomEl = new MockElement('bottom');
    selectorMap.set('[data-e2e="chat-message-list"]', chatEl);
    selectorMap.set('[class*="webcast-chatroom___bottom-message"]', bottomEl);
    mountedElements.add(chatEl);
    mountedElements.add(bottomEl);

    hooks!.attachObservers();
    expect(hooks!.getActiveObserverCount()).toBe(2);
    // Both observers MUST include characterData: true for reused bottom-message nodes
    expect(observerRecords).toHaveLength(2);
    expect(observerRecords[0].options).toEqual({
      childList: true,
      subtree: true,
      characterData: true,
    });
    expect(observerRecords[1].options).toEqual({
      childList: true,
      subtree: true,
      characterData: true,
    });

    // Transition 0 -> 2 immediately triggered a heartbeat POST to /api/bridge/ingest
    expect(gmRequests).toHaveLength(2);
    expect(gmRequests[1].method).toBe('POST');
    expect(gmRequests[1].url).toBe('http://127.0.0.1:3001/api/bridge/ingest');
    const hbBody = JSON.parse(gmRequests[1].data ?? '{}') as {
      events: Array<Record<string, unknown>>;
    };
    expect(hbBody.events[0]).toMatchObject({
      message_type: 'heartbeat',
      dom_observers: 2,
      hook_mode: 'hybrid',
      script_version: '2.3.0',
    });
    gmRequests[1].onload?.({ status: 200 });
    // Heartbeat does NOT inflate audience forwardedCount
    expect(hooks!.getForwardedCount()).toBe(0);

    const attachedState = hooks!.getPillVisualState();
    expect(attachedState.state).toBe('connected');
    expect(attachedState.label).toBe('已挂载 obs=2 · fiber/dom');
    expect(containsForbiddenStageText(attachedState.label)).toBe(false);

    // 4. Reused bottom-message element mutating text via characterData captures new join without double-firing identical text
    const reusedNode = new MockElement('reused-enter');
    reusedNode.parentElement = bottomEl;
    reusedNode.textContent = '盘手甲 来了';
    const textNode = { nodeType: 3, parentElement: reusedNode };

    observerRecords[1].callback([{ type: 'characterData', target: textNode }]);
    expect(hooks!.getOutboundQueue()).toHaveLength(1);
    expect(hooks!.getOutboundQueue()[0]).toMatchObject({
      message_type: 'join',
      user_nickName: '盘手甲',
      isAnonymous: false,
    });
    expect(hooks!.getHookMode()).toBe('dom');
    expect(hooks!.getPillVisualState().label).toBe('已挂载 obs=2 · dom');

    // Duplicate characterData mutation with same text MUST NOT double-fire
    observerRecords[1].callback([{ type: 'characterData', target: textNode }]);
    expect(hooks!.getOutboundQueue()).toHaveLength(1);

    // Reused node updates to a new viewer -> MUST fire!
    reusedNode.textContent = '盘手乙 来了';
    observerRecords[1].callback([{ type: 'characterData', target: textNode }]);
    expect(hooks!.getOutboundQueue()).toHaveLength(2);
    expect(hooks!.getOutboundQueue()[1]).toMatchObject({
      message_type: 'join',
      user_nickName: '盘手乙',
      isAnonymous: false,
    });

    // Fiber event captured on chat container flips hookMode to 'hybrid' (both DOM + Fiber seen)
    const fiberEl = new MockElement('fiber-chat') as MockElement & Record<string, unknown>;
    fiberEl.__reactProps$test = {
      message: {
        method: 'WebcastChatMessage',
        common: { msg_id: 'fiber-msg-1' },
        content: '1',
        user: { id_str: '101652211677', nickname: '纤维选手' },
      },
    };
    observerRecords[0].callback([{ type: 'childList', addedNodes: [fiberEl], target: chatEl }]);
    expect(hooks!.getHookMode()).toBe('hybrid');
    expect(hooks!.getPillVisualState().label).toBe('已挂载 obs=2 · fiber/dom');
  });

  it('fixes single-shot Fiber 2nd-send gift drops while preserving multi-hit combos, and stabilizes missing-UID identity across 1 -> 3', () => {
    const source = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
    let hooks: {
      convertFiberMessageToPayload: (msgObj: Record<string, unknown>) => Record<string, unknown> | null;
      fallbackParseDomNode: (el: { textContent: string }, isBottom: boolean) => Record<string, unknown> | null;
      makeDomPseudoUid: (nickname: string) => string;
    } | null = null;

    const sandbox: Record<string, unknown> = {
      window: {
        location: { pathname: '/516466932480' },
        localStorage: { getItem: () => null, setItem: () => {} },
        addEventListener: () => {},
        innerWidth: 1280,
        innerHeight: 800,
      },
      document: { readyState: 'complete', body: null },
      Element: class {},
      Set,
      WeakSet,
      WeakMap,
      Map,
      Date,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      JSON,
      URL,
      __LIVESTOCK_BRIDGE_TEST_REGISTER__: (h: typeof hooks) => {
        hooks = h;
      },
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(source, sandbox, {
      filename: 'douyin-livestock-bridge.user.js',
    });
    expect(hooks).not.toBeNull();

    // 1. Three separate single-shot 1x 小心心 Fiber messages without group_id (even without msg_id and with repeat_end=0/undefined)
    const g1 = hooks!.convertFiberMessageToPayload({
      method: 'WebcastGiftMessage',
      user: { id_str: '101652211688', nickname: '连送达人' },
      gift: { id: '5655', name: '小心心', diamond_count: 1 },
      repeat_count: 1,
    });
    const g2 = hooks!.convertFiberMessageToPayload({
      method: 'WebcastGiftMessage',
      user: { id_str: '101652211688', nickname: '连送达人' },
      gift: { id: '5655', name: '小心心', diamond_count: 1 },
      repeat_count: 1,
      repeat_end: 0,
    });
    const g3 = hooks!.convertFiberMessageToPayload({
      method: 'WebcastGiftMessage',
      user: { id_str: '101652211688', nickname: '连送达人' },
      gift: { id: '5655', name: '小心心', diamond_count: 1 },
      repeat_count: 1,
    });

    expect(g1?.gift_repeat_end).toBe(true);
    expect(g2?.gift_repeat_end).toBe(true);
    expect(g3?.gift_repeat_end).toBe(true);
    expect(g1?.msg_id).toBeTruthy();
    expect(g1?.event_id).toBe(g1?.msg_id);
    expect(new Set([g1?.msg_id, g2?.msg_id, g3?.msg_id]).size).toBe(3);

    // Round-trip all 3 single-shot sends through parseBrowserIngest + GiftTracker -> ZERO drops!
    const giftTracker = new GiftTracker();
    const parsedSingleShots = parseBrowserIngest([g1!, g2!, g3!], {
      giftTracker,
      now: 10_000,
    });
    expect(parsedSingleShots).toHaveLength(3);
    expect(parsedSingleShots.map((e) => (e.type === 'GIFT' ? e.count : 0))).toEqual([1, 1, 1]);

    // 2. Real multi-hit combo WITH explicit group_id MUST still deduplicate deltas accurately (1 -> 2 -> 5 -> end 5 => 1, 1, 3)
    const c1 = hooks!.convertFiberMessageToPayload({
      method: 'WebcastGiftMessage',
      common: { msg_id: 'combo-1' },
      user: { id_str: '101652211688', nickname: '连送达人' },
      gift: { id: '5655', name: '小心心', diamond_count: 1 },
      group_id: '987654321',
      repeat_count: 1,
      repeat_end: 0,
    });
    const c2 = hooks!.convertFiberMessageToPayload({
      method: 'WebcastGiftMessage',
      common: { msg_id: 'combo-2' },
      user: { id_str: '101652211688', nickname: '连送达人' },
      gift: { id: '5655', name: '小心心', diamond_count: 1 },
      group_id: '987654321',
      repeat_count: 2,
      repeat_end: 0,
    });
    const c3 = hooks!.convertFiberMessageToPayload({
      method: 'WebcastGiftMessage',
      common: { msg_id: 'combo-3' },
      user: { id_str: '101652211688', nickname: '连送达人' },
      gift: { id: '5655', name: '小心心', diamond_count: 1 },
      group_id: '987654321',
      repeat_count: 5,
      repeat_end: 0,
    });
    const cEnd = hooks!.convertFiberMessageToPayload({
      method: 'WebcastGiftMessage',
      common: { msg_id: 'combo-4' },
      user: { id_str: '101652211688', nickname: '连送达人' },
      gift: { id: '5655', name: '小心心', diamond_count: 1 },
      group_id: '987654321',
      repeat_count: 5,
      repeat_end: 1,
    });

    expect(c1?.gift_repeat_end).toBe(false);
    expect(c2?.gift_repeat_end).toBe(false);
    expect(c3?.gift_repeat_end).toBe(false);
    expect(cEnd?.gift_repeat_end).toBe(true);

    const parsedCombo = parseBrowserIngest([c1!, c2!, c3!, cEnd!], {
      giftTracker,
      now: 11_000,
    });
    expect(parsedCombo).toHaveLength(3);
    expect(parsedCombo.map((e) => (e.type === 'GIFT' ? e.count : 0))).toEqual([1, 1, 3]);

    // 3. Deterministic dom_<hash> pseudo-UID across DOM fallback AND missing-UID Fiber messages (1 -> 3 identity continuity!)
    const domBuy = hooks!.fallbackParseDomNode({ textContent: '短线王：1' }, false);
    const domClose = hooks!.fallbackParseDomNode({ textContent: '短线王：3' }, false);
    const fiberMissingUid = hooks!.convertFiberMessageToPayload({
      method: 'WebcastChatMessage',
      common: { msg_id: 'no-uid-1' },
      content: '3',
      user: { nickname: '  短线王  ' },
    });

    expect(domBuy?.user_id).toMatch(/^dom_[0-9a-f]{16}$/);
    expect(domBuy?.isAnonymous).toBe(false);
    expect(domClose?.user_id).toBe(domBuy?.user_id);
    expect(domClose?.isAnonymous).toBe(false);
    expect(fiberMissingUid?.user_id).toBe(domBuy?.user_id);
    expect(fiberMissingUid?.isAnonymous).toBe(false);

    // Distinct nicknames map to distinct dom_<hash> IDs
    expect(hooks!.makeDomPseudoUid('多头甲')).not.toBe(hooks!.makeDomPseudoUid('空头乙'));
  });

  it('flushes single chat events via 0ms microtask (before any setInterval) and coalesces same-tick mutations with RTT pill tracking', async () => {
    const source = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
    type GmReq = {
      method: string;
      url: string;
      data?: string;
      onload?: (res: { status: number }) => void;
    };

    class MockElement {
      textContent = '';
      className = '';
      parentElement: MockElement | null = null;
      children: MockElement[] = [];
      querySelectorAll() {
        return this.children;
      }
      contains(other: unknown) {
        return other === this || this.children.includes(other as MockElement);
      }
    }

    const gmRequests: GmReq[] = [];
    const intervalCallbacks: Array<() => void> = [];
    const observerCallbacks: Array<(mutations: unknown[]) => void> = [];
    const chatContainer = new MockElement();
    const nowRef = { value: 5_000_000 };

    const FakeDate = class extends Date {
      static override now(): number {
        return nowRef.value;
      }
    };

    const windowObj: Record<string, unknown> = {
      location: { pathname: '/123456789012' },
      localStorage: { getItem: () => null, setItem: () => {} },
      addEventListener: () => {},
      innerWidth: 1280,
      innerHeight: 800,
    };

    const sandbox: Record<string, unknown> = {
      window: windowObj,
      document: {
        readyState: 'complete',
        body: null,
        querySelector: (sel: string) =>
          sel === '.webcast-chatroom___items' ? chatContainer : null,
        contains: (el: unknown) => el === chatContainer,
      },
      Element: MockElement,
      MutationObserver: class {
        constructor(private readonly cb: (mutations: unknown[]) => void) {}
        observe() {
          observerCallbacks.push(this.cb);
        }
        disconnect() {}
      },
      GM_xmlhttpRequest: (req: GmReq) => {
        gmRequests.push(req);
      },
      setInterval: (fn: () => void) => {
        intervalCallbacks.push(fn);
        return intervalCallbacks.length;
      },
      setTimeout: () => 1,
      clearTimeout: () => {},
      Set,
      WeakSet,
      WeakMap,
      Map,
      Date: FakeDate,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      JSON,
      URL,
      __LIVESTOCK_BRIDGE_TEST_REGISTER__: () => {},
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(source, sandbox, {
      filename: 'douyin-livestock-bridge.user.js',
    });

    const hooks = windowObj.__LIVESTOCK_BRIDGE_TEST_HOOKS__ as {
      enqueuePayload: (payload: Record<string, unknown>) => void;
      attachObservers: () => void;
      getLastRttMs: () => number | null;
      getPillVisualState: () => { state: string; label: string };
      getOutboundQueue: () => Array<Record<string, unknown>>;
    };
    expect(hooks).toBeDefined();

    // 1. Single chat event enqueued via enqueuePayload flushes in 0ms microtask (NO setInterval needed!)
    hooks.enqueuePayload({
      message_type: 'text',
      msg_id: 'micro-chat-1',
      user_id: '10001',
      user_nickName: '极速玩家',
      content: '1',
      timestamp: nowRef.value,
    });
    expect(gmRequests).toHaveLength(0); // Not yet flushed synchronously
    expect(intervalCallbacks).toHaveLength(0); // Zero setInterval fired

    await Promise.resolve();
    await Promise.resolve();
    expect(gmRequests).toHaveLength(1);
    expect(gmRequests[0].method).toBe('POST');
    const sent1 = JSON.parse(gmRequests[0].data ?? '[]') as Array<Record<string, unknown>>;
    expect(sent1).toHaveLength(1);
    expect(sent1[0]).toMatchObject({ msg_id: 'micro-chat-1', content: '1' });

    // 2. Completing onload records exact RTT ms and surfaces it in the pill label
    nowRef.value += 12;
    gmRequests[0].onload?.({ status: 200 });
    expect(hooks.getLastRttMs()).toBe(12);

    // 3. Multiple MutationObserver mutations in one synchronous tick coalesce into ONE 0ms microtask POST!
    hooks.attachObservers();
    // Drain the initial heartbeat sent on 0 -> 1 observer transition
    expect(gmRequests).toHaveLength(2);
    gmRequests[1].onload?.({ status: 200 });

    const el1 = new MockElement() as MockElement & Record<string, unknown>;
    el1.__reactProps$m = {
      message: {
        method: 'WebcastChatMessage',
        common: { msg_id: 'mut-chat-1' },
        content: '1',
        user: { id_str: '20001', nickname: '闪电甲' },
      },
    };
    const el2 = new MockElement() as MockElement & Record<string, unknown>;
    el2.__reactProps$m = {
      message: {
        method: 'WebcastChatMessage',
        common: { msg_id: 'mut-chat-2' },
        content: '2',
        user: { id_str: '20002', nickname: '闪电乙' },
      },
    };
    observerCallbacks[0]([
      { type: 'childList', addedNodes: [el1, el2], target: chatContainer },
    ]);
    expect(hooks.getOutboundQueue()).toHaveLength(2);
    expect(gmRequests).toHaveLength(2); // Still queued synchronously

    await Promise.resolve();
    await Promise.resolve();
    expect(gmRequests).toHaveLength(3); // Flushed BOTH mutations in ONE coalesced POST!
    const sent2 = JSON.parse(gmRequests[2].data ?? '[]') as Array<Record<string, unknown>>;
    expect(sent2).toHaveLength(2);
    expect(sent2.map((e) => e.msg_id)).toEqual(['mut-chat-1', 'mut-chat-2']);

    nowRef.value += 9;
    gmRequests[2].onload?.({ status: 200 });
    expect(hooks.getLastRttMs()).toBe(9);
    const visual = hooks.getPillVisualState();
    expect(visual.state).toBe('connected');
    expect(visual.label).toContain('9ms');
    expect(containsForbiddenStageText(visual.label)).toBe(false);
  });

  it('taps Douyin webcast WebSocket binary frames read-only at document-start, skips tiny/oversized/local sockets, and updates hook_mode', async () => {
    const source = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
    type GmReq = {
      method: string;
      url: string;
      data?: string;
      onload?: (res: { status: number }) => void;
    };

    class MockWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readonly listeners = new Map<string, Array<(evt: { data: unknown }) => void>>();
      onmessage: ((evt: { data: unknown }) => void) | null = null;
      constructor(
        public readonly url: string,
        public readonly protocols?: string | string[]
      ) {}
      addEventListener(type: string, fn: (evt: { data: unknown }) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      dispatchMessage(data: unknown) {
        const evt = { data };
        this.onmessage?.(evt);
        for (const fn of this.listeners.get('message') ?? []) {
          fn(evt);
        }
      }
    }

    const gmRequests: GmReq[] = [];
    const nowRef = { value: 6_000_000 };
    const FakeDate = class extends Date {
      static override now(): number {
        return nowRef.value;
      }
    };

    const unsafeWin: { WebSocket: typeof MockWebSocket } = {
      WebSocket: MockWebSocket,
    };
    const windowObj: Record<string, unknown> = {
      location: { pathname: '/516466932480' },
      localStorage: { getItem: () => null, setItem: () => {} },
      addEventListener: () => {},
      innerWidth: 1280,
      innerHeight: 800,
    };

    const sandbox: Record<string, unknown> = {
      window: windowObj,
      unsafeWindow: unsafeWin,
      document: { readyState: 'complete', body: null },
      Element: class {},
      GM_xmlhttpRequest: (req: GmReq) => {
        gmRequests.push(req);
      },
      btoa: (bin: string) => Buffer.from(bin, 'binary').toString('base64'),
      Set,
      WeakSet,
      WeakMap,
      Map,
      Date: FakeDate,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      JSON,
      URL,
      __LIVESTOCK_BRIDGE_TEST_REGISTER__: () => {},
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(source, sandbox, {
      filename: 'douyin-livestock-bridge.user.js',
    });

    const hooks = windowObj.__LIVESTOCK_BRIDGE_TEST_HOOKS__ as {
      getWsFramesCaptured: () => number;
      getLastRttMs: () => number | null;
      getHookMode: () => string;
      isHookAttached: () => boolean;
      getPillVisualState: () => { state: string; label: string };
      buildHeartbeatPayload: () => { events: Array<Record<string, unknown>> };
      processAddedElement: (el: unknown, isBottom: boolean) => void;
      installWebSocketTap: () => boolean;
    };

    // 1. Proxy preserves native statics, prototype, instanceof, and idempotent re-install
    const WrappedWS = unsafeWin.WebSocket;
    expect(WrappedWS).not.toBe(MockWebSocket);
    expect(WrappedWS.CONNECTING).toBe(0);
    expect(WrappedWS.OPEN).toBe(1);
    expect(WrappedWS.CLOSING).toBe(2);
    expect(WrappedWS.CLOSED).toBe(3);
    expect(WrappedWS.prototype).toBe(MockWebSocket.prototype);
    expect(hooks.installWebSocketTap()).toBe(true);
    expect(unsafeWin.WebSocket).toBe(WrappedWS); // Not double-wrapped!

    // 2. Localhost / 127.0.0.1 WebSockets are completely ignored (even if URL contains 'webcast')
    const localWs = new WrappedWS('ws://127.0.0.1:8757/webcast/im/push/v2/');
    expect(localWs).toBeInstanceOf(MockWebSocket);
    expect(localWs).toBeInstanceOf(WrappedWS);
    expect(localWs.listeners.get('message') ?? []).toHaveLength(0);
    localWs.dispatchMessage(new Uint8Array(64).fill(7).buffer);

    const localhostWs = new WrappedWS('ws://localhost:3001/ws/douyin.com');
    expect(localhostWs.listeners.get('message') ?? []).toHaveLength(0);
    localhostWs.dispatchMessage(new Uint8Array(64).fill(9).buffer);

    await Promise.resolve();
    await Promise.resolve();
    expect(gmRequests).toHaveLength(0);
    expect(hooks.getWsFramesCaptured()).toBe(0);

    // 3. Real Douyin webcast WS is tapped passively without disrupting Douyin's own handler
    const douyinWs = new WrappedWS(
      'wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/'
    );
    expect(douyinWs).toBeInstanceOf(MockWebSocket);
    expect(douyinWs).toBeInstanceOf(WrappedWS);

    const douyinOwnReceived: unknown[] = [];
    douyinWs.onmessage = (evt) => {
      douyinOwnReceived.push(evt.data);
    };

    // Tiny heartbeat (< 24 bytes), oversized (> 262144 bytes), and text frames MUST be skipped
    const tinyBuf = new Uint8Array(23).fill(1).buffer;
    const oversizedBuf = new Uint8Array(262145).fill(2).buffer;
    douyinWs.dispatchMessage(tinyBuf);
    douyinWs.dispatchMessage(oversizedBuf);
    douyinWs.dispatchMessage('{"ping":1}');
    expect(douyinOwnReceived).toHaveLength(3); // Douyin's handler still received every frame!
    expect(hooks.getWsFramesCaptured()).toBe(0);

    // Valid binary ArrayBuffer (>= 24 bytes) -> forwarded immediately via microtask!
    const validBytes = new Uint8Array(48);
    for (let i = 0; i < validBytes.length; i++) validBytes[i] = (i * 7 + 3) & 0xff;
    douyinWs.dispatchMessage(validBytes.buffer);

    expect(hooks.getWsFramesCaptured()).toBe(1);
    expect(hooks.getHookMode()).toBe('ws');
    expect(hooks.isHookAttached()).toBe(true);
    expect(hooks.buildHeartbeatPayload().events[0]).toMatchObject({
      message_type: 'heartbeat',
      hook_mode: 'ws',
      script_version: '2.3.0',
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(gmRequests).toHaveLength(1);
    const batch1 = JSON.parse(gmRequests[0].data ?? '[]') as Array<{
      message_type: string;
      payload_b64: string;
      room_id?: string;
      timestamp: number;
    }>;
    expect(batch1).toHaveLength(1);
    expect(batch1[0]).toMatchObject({
      message_type: 'raw_push_frame',
      room_id: '516466932480',
    });
    expect(Buffer.from(batch1[0].payload_b64, 'base64')).toEqual(
      Buffer.from(validBytes)
    );

    // Complete onload -> pill becomes connected with WS mode + RTT ms
    nowRef.value += 7;
    gmRequests[0].onload?.({ status: 200 });
    expect(hooks.getLastRttMs()).toBe(7);
    const wsPill = hooks.getPillVisualState();
    expect(wsPill.state).toBe('connected');
    expect(wsPill.label).toBe('⚡ 极速 WS · 7ms');
    expect(containsForbiddenStageText(wsPill.label)).toBe(false);

    // 4. Large 40 KiB ArrayBufferView (Uint8Array) encodes cleanly via chunked loop without stack overflow
    const largeBytes = new Uint8Array(40 * 1024);
    for (let i = 0; i < largeBytes.length; i++) largeBytes[i] = i & 0xff;
    douyinWs.dispatchMessage(largeBytes);
    await Promise.resolve();
    await Promise.resolve();
    expect(gmRequests).toHaveLength(2);
    const batch2 = JSON.parse(gmRequests[1].data ?? '[]') as Array<{
      payload_b64: string;
    }>;
    expect(Buffer.from(batch2[0].payload_b64, 'base64')).toEqual(
      Buffer.from(largeBytes)
    );
    gmRequests[1].onload?.({ status: 200 });

    // 5. Blob binary frame is also captured asynchronously via Blob.arrayBuffer()
    const blobBytes = new Uint8Array(32).fill(0xab);
    const mockBlob = {
      size: blobBytes.byteLength,
      [Symbol.toStringTag]: 'Blob',
      arrayBuffer: async () => blobBytes.buffer,
    };
    douyinWs.dispatchMessage(mockBlob);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(hooks.getWsFramesCaptured()).toBe(3);
    expect(gmRequests).toHaveLength(3);
    gmRequests[2].onload?.({ status: 200 });

    // 6. Adding DOM / Fiber events promotes hook_mode to 'ws+dom' then 'ws+fiber'
    const domEl = Object.assign(new (sandbox.Element as new () => Record<string, unknown>)(), {
      textContent: '短线客：1',
    });
    hooks.processAddedElement(domEl, false);
    expect(hooks.getHookMode()).toBe('ws+dom');
    expect(hooks.getPillVisualState().label).toContain('WS+DOM');
    expect(containsForbiddenStageText(hooks.getPillVisualState().label)).toBe(false);

    const fiberEl = Object.assign(new (sandbox.Element as new () => Record<string, unknown>)(), {
      __reactProps$ws: {
        message: {
          method: 'WebcastChatMessage',
          common: { msg_id: 'ws-fiber-1' },
          content: '2',
          user: { id_str: '998877', nickname: '纤维快手' },
        },
      },
    });
    hooks.processAddedElement(fiberEl, false);
    expect(hooks.getHookMode()).toBe('ws+fiber');
    expect(hooks.getPillVisualState().label).toContain('WS+Fiber');
    expect(containsForbiddenStageText(hooks.getPillVisualState().label)).toBe(false);
  });

  it('safely initializes at document-start when document.body is initially null and falls back gracefully if Blob Worker is blocked by CSP', async () => {
    const source = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
    type GmReq = {
      method: string;
      url: string;
      data?: string;
      onload?: (res: { status: number }) => void;
    };

    class MockWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readonly listeners = new Map<string, Array<(evt: { data: unknown }) => void>>();
      constructor(public readonly url: string) {}
      addEventListener(type: string, fn: (evt: { data: unknown }) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      dispatchMessage(data: unknown) {
        for (const fn of this.listeners.get('message') ?? []) {
          fn({ data });
        }
      }
    }

    interface MockDomNode {
      id: string;
      tag: string;
      className: string;
      title: string;
      textContent: string;
      type: string;
      value: string;
      style: Record<string, string>;
      children: MockDomNode[];
      classList: { toggle: () => void; remove: () => void };
      append: (...nodes: MockDomNode[]) => void;
      appendChild: (node: MockDomNode) => MockDomNode;
      addEventListener: () => void;
      attachShadow: () => MockDomNode;
    }

    const createMockNode = (tag: string): MockDomNode => {
      const node: MockDomNode = {
        id: '',
        tag,
        className: '',
        title: '',
        textContent: '',
        type: '',
        value: '',
        style: {},
        children: [],
        classList: { toggle: () => {}, remove: () => {} },
        append(...nodes: MockDomNode[]) {
          this.children.push(...nodes);
        },
        appendChild(child: MockDomNode) {
          this.children.push(child);
          return child;
        },
        addEventListener: () => {},
        attachShadow() {
          return createMockNode('#shadow-root');
        },
      };
      return node;
    };

    const docListeners = new Map<string, Array<() => void>>();
    const winListeners = new Map<string, Array<() => void>>();
    const gmRequests: GmReq[] = [];
    const intervals: Array<{ fn: () => void; ms: number }> = [];
    const createdWorkers: Array<{
      url: string;
      onmessage: (() => void) | null;
      onerror: ((err: unknown) => void) | null;
      terminated: boolean;
      terminate: () => void;
    }> = [];
    const nowRef = { value: 7_000_000 };
    const FakeDate = class extends Date {
      static override now(): number {
        return nowRef.value;
      }
    };

    const docObj: Record<string, unknown> = {
      readyState: 'loading',
      body: null as MockDomNode | null,
      addEventListener: (type: string, fn: () => void) => {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      createElement: (tag: string) => createMockNode(tag),
      querySelector: () => null,
      contains: () => false,
    };

    const windowObj: Record<string, unknown> = {
      location: { pathname: '/123456789012' },
      localStorage: { getItem: () => null, setItem: () => {} },
      addEventListener: (type: string, fn: () => void) => {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      innerWidth: 1280,
      innerHeight: 800,
    };

    const unsafeWin: { WebSocket: typeof MockWebSocket } = {
      WebSocket: MockWebSocket,
    };

    const MockURL = Object.assign(
      function MockUrlCtor(input: string) {
        return new URL(input);
      } as unknown as typeof URL,
      {
        createObjectURL: () => 'blob:https://live.douyin.com/keepalive-1',
        revokeObjectURL: () => {},
      }
    );

    const sandbox: Record<string, unknown> = {
      window: windowObj,
      unsafeWindow: unsafeWin,
      document: docObj,
      Element: class {},
      Blob: class {
        constructor(
          public readonly parts: unknown[],
          public readonly opts?: unknown
        ) {}
      },
      Worker: class {
        onmessage: (() => void) | null = null;
        onerror: ((err: unknown) => void) | null = null;
        terminated = false;
        constructor(public readonly url: string) {
          createdWorkers.push(this);
        }
        terminate() {
          this.terminated = true;
        }
      },
      GM_xmlhttpRequest: (req: GmReq) => {
        gmRequests.push(req);
      },
      btoa: (bin: string) => Buffer.from(bin, 'binary').toString('base64'),
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: (fn: () => void, ms: number) => {
        intervals.push({ fn, ms });
        return intervals.length;
      },
      Set,
      WeakSet,
      WeakMap,
      Map,
      Date: FakeDate,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      JSON,
      URL: MockURL,
    };
    sandbox.globalThis = sandbox;

    // 1. Run full script at document-start with document.body === null & readyState === 'loading' -> MUST NOT throw!
    expect(() =>
      vm.runInNewContext(source, sandbox, {
        filename: 'douyin-livestock-bridge.user.js',
      })
    ).not.toThrow();

    // WebSocket tap is ALREADY installed before DOMContentLoaded!
    expect(unsafeWin.WebSocket).not.toBe(MockWebSocket);
    // No timers or health checks started yet before DOMContentLoaded
    expect(intervals).toHaveLength(0);
    expect(createdWorkers).toHaveLength(0);

    // A WS frame arriving BEFORE DOMContentLoaded still captures & flushes in 0ms without crashing on null body!
    const earlyWs = new unsafeWin.WebSocket(
      'wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/'
    );
    earlyWs.dispatchMessage(new Uint8Array(36).fill(42).buffer);
    await Promise.resolve();
    await Promise.resolve();
    expect(gmRequests).toHaveLength(1);
    gmRequests[0].onload?.({ status: 200 });

    // 2. Populate document.body and fire DOMContentLoaded on BOTH document and window -> boots ONCE!
    const bodyNode = createMockNode('body');
    docObj.body = bodyNode;
    docObj.readyState = 'interactive';
    for (const fn of docListeners.get('DOMContentLoaded') ?? []) fn();
    for (const fn of winListeners.get('DOMContentLoaded') ?? []) fn();

    // Pill host appended exactly once to document.body, health check & keepalive worker started
    expect(bodyNode.children).toHaveLength(1);
    expect(bodyNode.children[0].id).toBe('livestock-arena-bridge-pill');
    expect(createdWorkers).toHaveLength(1);
    expect(intervals.length).toBeGreaterThanOrEqual(4);

    // 3. Worker tick triggers heartbeat after 10s (even with background-throttled setInterval!)
    const reqCountBeforeWorker = gmRequests.length;
    nowRef.value += 10_500;
    createdWorkers[0].onmessage?.();
    expect(gmRequests.length).toBe(reqCountBeforeWorker + 1);
    const hbSent = JSON.parse(gmRequests[gmRequests.length - 1].data ?? '{}') as {
      events: Array<Record<string, unknown>>;
    };
    expect(hbSent.events[0]).toMatchObject({
      message_type: 'heartbeat',
      hook_mode: 'ws',
      script_version: '2.3.0',
    });

    // 4. CSP-blocked Blob Worker (throws SecurityError) falls back silently without throwing!
    const cspSandbox: Record<string, unknown> = {
      ...sandbox,
      window: {
        location: { pathname: '/123456789012' },
        localStorage: { getItem: () => null, setItem: () => {} },
        addEventListener: () => {},
        innerWidth: 1280,
        innerHeight: 800,
      },
      unsafeWindow: { WebSocket: MockWebSocket },
      document: {
        readyState: 'complete',
        body: null,
        createElement: (tag: string) => createMockNode(tag),
        querySelector: () => null,
        contains: () => false,
      },
      Worker: class {
        constructor() {
          throw new Error('CSP blocked worker-src blob:');
        }
      },
    };
    cspSandbox.globalThis = cspSandbox;
    expect(() =>
      vm.runInNewContext(source, cspSandbox, {
        filename: 'douyin-livestock-bridge.user.js',
      })
    ).not.toThrow();
    const cspHooks = (cspSandbox.window as Record<string, unknown>)
      .__LIVESTOCK_BRIDGE_TEST_HOOKS__ as { startKeepaliveWorker: () => boolean };
    expect(cspHooks.startKeepaliveWorker()).toBe(false);
  });
});
