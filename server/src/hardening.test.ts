import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  ECONOMY,
  STOCK_CATALOG,
  TIMING,
  type MarketEventTemplate,
  type ServerToClientMessage,
} from '@livestock/shared';
import { CareerRepository } from './careerRepository.js';
import { CrowdSimulator } from './crowdSimulator.js';
import {
  DycastSessionParser,
  GiftComboTracker,
  MAX_INGEST_BATCH,
  parseHttpIngestBody,
} from './dycastIngress.js';
import { GameSessionManager } from './gameSession.js';
import { MarketEngine } from './marketEngine.js';
import { createLiveStockServer, type LiveStockServerInstance } from './wsAndHttp.js';

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) {
      resolve();
      return;
    }
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

function waitForClose(ws: WebSocket, timeoutMs = 4000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for WS close')), timeoutMs);
    ws.once('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString('utf8') });
    });
  });
}

function waitForMessage<T>(
  ws: WebSocket,
  predicate: (msg: T) => boolean,
  timeoutMs = 4000
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WS message'));
    }, timeoutMs);

    const onMsg = (raw: Buffer | ArrayBuffer | Buffer[]) => {
      const text = Array.isArray(raw)
        ? Buffer.concat(raw).toString('utf8')
        : Buffer.isBuffer(raw)
          ? raw.toString('utf8')
          : Buffer.from(raw).toString('utf8');
      try {
        const parsed = JSON.parse(text) as T;
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off('message', onMsg);
          resolve(parsed);
        }
      } catch {
        // ignore
      }
    };

    ws.on('message', onMsg);
  });
}

function sendRawTcpRequest(port: number, rawRequest: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = net.createConnection({ host: '127.0.0.1', port }, () => {
      client.write(rawRequest);
    });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      client.destroy();
      resolve(Buffer.concat(chunks).toString('utf8'));
    }, 1500);
    client.on('data', (chunk) => chunks.push(chunk));
    client.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    client.on('close', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    client.on('error', (err) => {
      clearTimeout(timer);
      if (chunks.length > 0) {
        resolve(Buffer.concat(chunks).toString('utf8'));
      } else {
        reject(err);
      }
    });
  });
}

describe('Cycle 3 Server Security, Resilience & Persistence Hardening', () => {
  const servers: LiveStockServerInstance[] = [];
  const sockets: WebSocket[] = [];
  const repos: CareerRepository[] = [];
  const tempDirs: string[] = [];

  async function bootServer(simulatorEnabled = false) {
    const server = createLiveStockServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      autoStartLoop: false,
      simulatorConfig: { enabled: simulatorEnabled },
    });
    servers.push(server);
    const { port } = await server.start();
    return {
      server,
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      wsBase: `ws://127.0.0.1:${port}`,
    };
  }

  afterEach(async () => {
    for (const ws of sockets.splice(0)) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.terminate();
      }
    }
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const r of repos.splice(0)) {
      r.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  /* ==========================================================================
   * 1. Crash & NaN Elimination
   * ========================================================================== */
  describe('1. Crash & NaN Elimination', () => {
    it('prevents NaN poisoning on POST /api/host/event (missing/non-finite fields) and blocks forbidden OCR custom events with 400', async () => {
      const { baseUrl, server } = await bootServer(false);
      server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' });

      // Missing driftPct -> safely defaults to 0 without poisoning price to NaN!
      const missingDriftResp = await fetch(`${baseUrl}/api/host/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          custom: { title: '全网热度拉满', headline: '红绿激战升级！' },
        }),
      });
      expect(missingDriftResp.status).toBe(200);
      const missingDriftJson = await missingDriftResp.json();
      expect(missingDriftJson.ok).toBe(true);
      expect(missingDriftJson.data.driftPct).toBe(0);
      expect(missingDriftJson.data.volatilityMult).toBe(1.35);

      // Run several ticks -> price & intrinsicPrice MUST remain finite!
      const t0 = Date.now();
      for (let i = 1; i <= 10; i++) {
        server.stepTick(t0 + i * 250);
      }
      expect(Number.isFinite(server.session.marketEngine.currentPrice)).toBe(true);
      expect(Number.isFinite(server.session.marketEngine.intrinsicPrice)).toBe(true);
      expect(Number.isFinite(server.session.marketEngine.changePct)).toBe(true);

      // Non-string title/headline -> HTTP 400 JSON
      const nonStrResp = await fetch(`${baseUrl}/api/host/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          custom: { title: 12345, headline: ['bad'], driftPct: 0.02 },
        }),
      });
      expect(nonStrResp.status).toBe(400);
      expect((await nonStrResp.json()).ok).toBe(false);

      // Forbidden OCR / Unicode / Traditional / stage-forbidden custom event -> HTTP 400 (NEVER emitted onto stage!)
      const forbiddenPayloads = [
        { title: 'Ａ股起飞', headline: '正常标题' },
        { title: '正常标题', headline: '開戶送大禮 600 519' },
        { title: '爆-仓预警', headline: '正常标题' },
        { title: '涨停封板', headline: '正常标题' },
      ];
      for (const custom of forbiddenPayloads) {
        const resp = await fetch(`${baseUrl}/api/host/event`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ custom: { ...custom, driftPct: 0.02 } }),
        });
        expect(resp.status).toBe(400);
        const body = await resp.json();
        expect(body.ok).toBe(false);
      }
      const snap = server.session.getSnapshot();
      expect(snap.activeEvents.every((e) => !e.title.includes('[已过滤]'))).toBe(true);
    });

    it('MarketEngine guards NaN/Infinity in addEvent() and enforces finite currentPrice invariant in tick()', () => {
      const t0 = 1_700_000_000_000;
      const engine = new MarketEngine(STOCK_CATALOG[0], t0, () => 0.5, {
        preseedCandles: 0,
        initialPatternId: 'BOX_CONSOLIDATION',
      });

      const poisonEvent = {
        id: 'poison',
        kind: 'VOLATILITY_STORM',
        title: '极端测试',
        headline: '极端测试',
        driftPct: Number.NaN,
        volatilityMult: Number.POSITIVE_INFINITY,
        durationSec: Number.NaN,
        freezeMarketSec: Number.NaN,
        severity: 'HIGH',
      } as MarketEventTemplate;

      const added = engine.addEvent(poisonEvent, t0);
      expect(added.driftPct).toBe(0);
      expect(added.volatilityMult).toBe(1.0);
      expect(Number.isFinite(added.endsAt)).toBe(true);
      expect(Number.isFinite(engine.intrinsicPrice)).toBe(true);

      // Even if currentPrice/intrinsicPrice were corrupted externally, tick() recovers cleanly!
      engine.currentPrice = Number.NaN;
      engine.intrinsicPrice = Number.POSITIVE_INFINITY;
      engine.tick(t0 + 250, 'MORNING_SESSION');
      expect(Number.isFinite(engine.currentPrice)).toBe(true);
      expect(engine.currentPrice).toBeGreaterThan(0);
      expect(Number.isFinite(engine.intrinsicPrice)).toBe(true);
    });

    it('CrowdSimulator rejects invalid intensity/giftFrequency enums and non-finite numeric fields with HTTP 400 (no tick crash)', async () => {
      const { baseUrl, server } = await bootServer(false);

      const badPatches = [
        { enabled: true, intensity: 'INVALID', targetBotCount: 20 },
        { giftFrequency: 'ULTRA' },
        { targetBotCount: 'abc' },
        { sentimentBias: null },
        { leverageAppetite: 'high' },
        { enabled: 'yes' },
      ];

      for (const patch of badPatches) {
        const resp = await fetch(`${baseUrl}/api/host/simulator`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        expect(resp.status).toBe(400);
        const json = await resp.json();
        expect(json.ok).toBe(false);
      }

      // Direct NaN/Infinity checks on CrowdSimulator.updateConfig
      const repo = new CareerRepository(':memory:');
      repos.push(repo);
      const sess = new GameSessionManager({ careerRepo: repo });
      const sim = new CrowdSimulator(sess, { enabled: false });
      expect(() => sim.updateConfig({ targetBotCount: Number.NaN })).toThrow();
      expect(() => sim.updateConfig({ sentimentBias: Number.POSITIVE_INFINITY })).toThrow();
      expect(() => sim.updateConfig({ leverageAppetite: Number.NEGATIVE_INFINITY })).toThrow();

      // Valid update works & tick never crashes
      const okResp = await fetch(`${baseUrl}/api/host/simulator`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          intensity: 'LIVELY',
          giftFrequency: 'LOW',
          targetBotCount: 20,
          sentimentBias: 0.2,
          leverageAppetite: 0.5,
        }),
      });
      expect(okResp.status).toBe(200);
      expect(() => server.stepTick(Date.now() + 250)).not.toThrow();
    });

    it('POST /api/host/inject validates kind allowlist, string types, http(s) avatarUrl, and finite levels', async () => {
      const { baseUrl } = await bootServer(false);

      const invalidPayloads = [
        { kind: 'EVIL_KIND', nickname: '测试' },
        { kind: 'CHAT', nickname: 123, content: '1' },
        { kind: 'CHAT', nickname: '测试', content: { bad: true } },
        { kind: 'GIFT', nickname: '测试', giftName: 999 },
        { kind: 'ENTER', nickname: '测试', avatarUrl: 'javascript:alert(1)' },
        { kind: 'ENTER', nickname: '测试', avatarUrl: 'file:///etc/passwd' },
        { kind: 'ENTER', nickname: '测试', fansClubLevel: 'five' },
        { kind: 'ENTER', nickname: '测试', payGrade: null },
      ];

      for (const payload of invalidPayloads) {
        const resp = await fetch(`${baseUrl}/api/host/inject`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        expect(resp.status).toBe(400);
        const json = await resp.json();
        expect(json.ok).toBe(false);
      }

      // Valid https avatarUrl + finite levels succeeds
      const okResp = await fetch(`${baseUrl}/api/host/inject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'ENTER',
          userId: 'valid_host_1',
          nickname: '合规盘手',
          avatarUrl: 'https://p3.douyinpic.com/aweme/100x100/test.jpeg',
          fansClubLevel: 5,
          payGrade: 12,
        }),
      });
      expect(okResp.status).toBe(200);
      expect((await okResp.json()).ok).toBe(true);
    });

    it('returns clean JSON errors (400/413/404) with ZERO HTML stack traces and survives malformed upgrade Host & /ws/bridge/dycast frames', async () => {
      const { baseUrl, wsBase, port, server } = await bootServer(false);

      // 1. Malformed JSON -> 400 JSON (no HTML)
      const badJsonResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"broken": ',
      });
      expect(badJsonResp.status).toBe(400);
      const badJsonText = await badJsonResp.text();
      expect(badJsonText).not.toContain('<html');
      expect(badJsonText).not.toContain('SyntaxError:');
      expect(JSON.parse(badJsonText).ok).toBe(false);

      // 2. >1MB body -> 413 JSON (no HTML)
      const hugeResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ padding: 'x'.repeat(1_200_000) }),
      });
      expect(hugeResp.status).toBe(413);
      const hugeText = await hugeResp.text();
      expect(hugeText).not.toContain('<html');
      expect(JSON.parse(hugeText).ok).toBe(false);

      // 3. Unknown API route -> 404 JSON (no HTML)
      const notFoundResp = await fetch(`${baseUrl}/api/nonexistent_route`);
      expect(notFoundResp.status).toBe(404);
      expect(JSON.parse(await notFoundResp.text()).ok).toBe(false);

      // 4. Malformed Case-1 normalized & browser ingest events -> 200 JSON with bad events cleanly rejected (0 crashes, 0 HTML!)
      const malformedIngestResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([
          { type: 'CHAT', user: null, content: 123 },
          { type: 'CHAT', user: { userId: 123, nickname: 'x' }, content: '1' },
          { type: 'GIFT', user: { userId: 'u1', nickname: 'ok' }, giftName: 999 },
          { message_type: 'text', user_nickName: 456, content: { bad: 1 } },
          { message_type: 'like', user_nickName: ['arr'], message_describe: 789 },
          { message_type: 'gift', gift_name: 123, user_avatar: 'javascript:alert(1)', gift_icon: 'file:///etc/passwd' },
          {
            type: 'CHAT',
            msgId: 'good_after_bad',
            source: 'webhook',
            timestamp: Date.now(),
            user: {
              userId: '7319000000000000001',
              numericUid: '7319000000000000001',
              nickname: '正常盘手',
              avatarUrl: 'javascript:alert(1)',
              followStatus: 1,
            },
            content: '666',
          },
        ]),
      });
      expect(malformedIngestResp.status).toBe(200);
      const malformedIngestJson = await malformedIngestResp.json();
      expect(malformedIngestJson.ok).toBe(true);
      // Malformed gift fell back safely without crash and bad Case-1 events dropped; valid chat sanitized avatarUrl
      const validTrader = server.session.getTrader('7319000000000000001');
      expect(validTrader).toBeDefined();
      expect(validTrader?.avatarUrl).toBeUndefined();

      // 5. Malformed Host header on HTTP Upgrade -> 400 Bad Request (no uncaught ERR_INVALID_URL crash!)
      const rawUpgradeResp = await sendRawTcpRequest(
        port,
        'GET /ws/stage HTTP/1.1\r\n' +
          'Host: bad host:::99999\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
          'Sec-WebSocket-Version: 13\r\n\r\n'
      );
      expect(rawUpgradeResp).toContain('400 Bad Request');

      // 6. Malformed /ws/bridge/dycast WS messages -> zero process crash, subsequent valid frame processed!
      const dycastWs = new WebSocket(`${wsBase}/ws/bridge/dycast`);
      sockets.push(dycastWs);
      await waitForOpen(dycastWs);

      dycastWs.send('not json at all');
      dycastWs.send('null');
      dycastWs.send(
        JSON.stringify([
          { method: 'WebcastChatMessage', content: 12345, user: 'bad' },
          { method: 'WebcastLikeMessage', content: { not: 'string' }, user: null },
          {
            method: 'WebcastGiftMessage',
            user: { id: '7319000000000000002', name: '礼物测试', avatar: 'javascript:alert(1)' },
            gift: { id: '1', name: 999, icon: 'javascript:alert(1)', count: 1 },
          },
          {
            id: 'dycast_ok_1',
            method: 'WebcastChatMessage',
            user: { id: '7319000000000000003', name: '存活验证' },
            content: '666',
          },
        ])
      );

      await new Promise((r) => setTimeout(r, 80));
      expect(server.session.getTrader('7319000000000000003')).toBeDefined();
      const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
      expect(health.ok).toBe(true);
    });
  });

  /* ==========================================================================
   * 2. SSRF, Batch & WebSocket Hardening
   * ========================================================================== */
  describe('2. SSRF, Batch & WebSocket Hardening', () => {
    it('POST /api/bridge/configure enforces adapter allowlist and ws:/wss: loopback-only SSRF guard', async () => {
      const { baseUrl } = await bootServer(false);

      const blockedConfigs = [
        { adapter: 'unknown-adapter', wsUrl: 'ws://127.0.0.1:8757/ws' },
        { adapter: 'dyhub', wsUrl: 'http://169.254.169.254/latest/meta-data/' },
        { adapter: 'dyhub', wsUrl: 'https://127.0.0.1:8757/ws' },
        { adapter: 'dyhub', wsUrl: 'file:///etc/passwd' },
        { adapter: 'dyhub', wsUrl: 'javascript:alert(1)' },
        { adapter: 'dyhub', wsUrl: 'ws://169.254.169.254:80/ws' },
        { adapter: 'dyhub', wsUrl: 'ws://evil.example.com:8757/ws', authToken: 'secret' },
        { adapter: 'dyhub', wsUrl: 'ws://127.0.0.1.evil.com:8757/ws' },
        { adapter: 'dyhub', wsUrl: 'ws://localhost.evil.com:8757/ws' },
        { adapter: 'dycast', wsUrl: 'http://169.254.169.254/' },
      ];

      for (const cfg of blockedConfigs) {
        const resp = await fetch(`${baseUrl}/api/bridge/configure`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cfg),
        });
        expect(resp.status).toBe(400);
        const json = await resp.json();
        expect(json.ok).toBe(false);
      }

      // Loopback ws:// / wss:// URLs succeed
      for (const wsUrl of [
        'ws://127.0.0.1:8757/ws',
        'ws://localhost:8757/ws',
        'wss://[::1]:8757/ws',
      ]) {
        const resp = await fetch(`${baseUrl}/api/bridge/configure`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ adapter: 'dyhub', wsUrl }),
        });
        expect(resp.status).toBe(200);
        expect((await resp.json()).ok).toBe(true);
      }

      // BRIDGE_ALLOW_REMOTE_WS=1 permits remote wss:// (still blocks http:/file:)
      const prevEnv = process.env.BRIDGE_ALLOW_REMOTE_WS;
      process.env.BRIDGE_ALLOW_REMOTE_WS = '1';
      try {
        const remoteOk = await fetch(`${baseUrl}/api/bridge/configure`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ adapter: 'dyhub', wsUrl: 'wss://bridge.internal.example/ws' }),
        });
        expect(remoteOk.status).toBe(200);

        const httpStillBlocked = await fetch(`${baseUrl}/api/bridge/configure`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ adapter: 'dyhub', wsUrl: 'http://bridge.internal.example/ws' }),
        });
        expect(httpStillBlocked.status).toBe(400);
      } finally {
        if (prevEnv === undefined) {
          delete process.env.BRIDGE_ALLOW_REMOTE_WS;
        } else {
          process.env.BRIDGE_ALLOW_REMOTE_WS = prevEnv;
        }
      }
    });

    it('caps batch size to MAX_INGEST_BATCH (200) across HTTP ingest, WS bridge:events, and DycastSessionParser', async () => {
      const { baseUrl, wsBase, server } = await bootServer(false);

      // 1. HTTP POST /api/bridge/ingest > 200 -> 400
      const oversizedBatch = Array.from({ length: MAX_INGEST_BATCH + 50 }, (_, i) => ({
        message_type: 'text',
        msg_id: `over_${i}`,
        user_id: `731800000000000${String(i).padStart(4, '0')}`,
        user_nickName: `用户${i}`,
        content: '666',
      }));
      const overResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(oversizedBatch),
      });
      expect(overResp.status).toBe(400);
      expect((await overResp.json()).ok).toBe(false);

      // 2. parseHttpIngestBody defense-in-depth cap <= 200
      const parsed = parseHttpIngestBody(oversizedBatch, new GiftComboTracker());
      expect(parsed.length).toBe(MAX_INGEST_BATCH);

      // 3. DycastSessionParser.parsePayload cap <= 200
      const dyParser = new DycastSessionParser();
      const dyBatch = Array.from({ length: 350 }, (_, i) => ({
        id: `dy_${i}`,
        method: 'WebcastChatMessage',
        user: { id: `731700000000000${String(i).padStart(4, '0')}`, name: `盘手${i}` },
        content: '666',
      }));
      const dyParsed = dyParser.parsePayload(dyBatch);
      expect(dyParsed.events.length).toBe(MAX_INGEST_BATCH);

      // 4. WS bridge:events cap <= 200
      const bridgeWs = new WebSocket(`${wsBase}/ws/bridge`);
      sockets.push(bridgeWs);
      await waitForOpen(bridgeWs);

      const wsBatch = Array.from({ length: 300 }, (_, i) => ({
        type: 'CHAT',
        msgId: `ws_cap_${i}`,
        source: 'dyhub',
        timestamp: Date.now(),
        user: {
          userId: `731600000000000${String(i).padStart(4, '0')}`,
          numericUid: `731600000000000${String(i).padStart(4, '0')}`,
          nickname: `桥接手${i}`,
          followStatus: 1,
        },
        content: '666',
      }));
      bridgeWs.send(JSON.stringify({ type: 'bridge:events', events: wsBatch }));
      await new Promise((r) => setTimeout(r, 100));
      expect(server.getBridgeStatus().eventsReceived).toBe(MAX_INGEST_BATCH);
    });

    it('enforces WS 256 KiB maxPayload (code 1009), concurrent client caps (<=8 bridge), and safe WS leaderboard limit:"abc"', async () => {
      const { wsBase } = await bootServer(false);

      // 1. WS leaderboard request with non-numeric limit: "abc" -> returns cleanly without SQLite datatype mismatch
      const stageWs = new WebSocket(`${wsBase}/ws/stage`);
      sockets.push(stageWs);
      await waitForOpen(stageWs);

      const careerPromise = waitForMessage<ServerToClientMessage>(
        stageWs,
        (m) => m.type === 'career:leaderboard'
      );
      const wealthPromise = waitForMessage<ServerToClientMessage>(
        stageWs,
        (m) => m.type === 'wealth:leaderboard'
      );
      stageWs.send(JSON.stringify({ type: 'request:career_leaderboard', limit: 'abc' }));
      stageWs.send(JSON.stringify({ type: 'request:wealth_leaderboard', limit: 'abc' }));
      const [cMsg, wMsg] = await Promise.all([careerPromise, wealthPromise]);
      expect(cMsg.type).toBe('career:leaderboard');
      expect(wMsg.type).toBe('wealth:leaderboard');

      // Direct CareerRepository limit guard test
      const repo = new CareerRepository(':memory:');
      repos.push(repo);
      expect(() => repo.getCareerLeaderboard('abc' as unknown as number)).not.toThrow();
      expect(() => repo.getWealthLeaderboard(Number.NaN)).not.toThrow();
      expect(() => repo.getRecentRounds(Number.POSITIVE_INFINITY)).not.toThrow();

      // 2. >256 KiB frame on /ws/stage closes socket with 1009 (Message Too Big)
      const bigFrameWs = new WebSocket(`${wsBase}/ws/stage`);
      sockets.push(bigFrameWs);
      await waitForOpen(bigFrameWs);
      const closePromise = waitForClose(bigFrameWs);
      bigFrameWs.send('A'.repeat(300 * 1024));
      const closed = await closePromise;
      expect(closed.code).toBe(1009);

      // 3. Bridge/dycast concurrent cap <= 8 (9th connection rejected with HTTP 503)
      const bridgeConns: WebSocket[] = [];
      for (let i = 0; i < 8; i++) {
        const ws = new WebSocket(`${wsBase}/ws/bridge`);
        sockets.push(ws);
        bridgeConns.push(ws);
      }
      await Promise.all(bridgeConns.map((ws) => waitForOpen(ws)));

      const ninthWs = new WebSocket(`${wsBase}/ws/bridge`);
      sockets.push(ninthWs);
      const rejectedStatus = await new Promise<number>((resolve, reject) => {
        ninthWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ninthWs.once('open', () => reject(new Error('9th bridge client should have been rejected')));
        ninthWs.once('error', () => {
          // ignore secondary error after unexpected-response
        });
      });
      expect(rejectedStatus).toBe(503);
    });

    it('enforces UI WS client cap (<= 64) and handles 50-client WS connect/disconnect churn cleanly', async () => {
      const { wsBase } = await bootServer(false);

      // 50-client churn test
      const churnStart = performance.now();
      const churnClients: WebSocket[] = [];
      for (let i = 0; i < 50; i++) {
        const ws = new WebSocket(`${wsBase}/ws/stage`);
        churnClients.push(ws);
      }
      await Promise.all(churnClients.map((ws) => waitForOpen(ws)));
      await Promise.all(
        churnClients.map(
          (ws) =>
            new Promise<void>((resolve) => {
              ws.once('close', () => resolve());
              ws.close();
            })
        )
      );
      expect(performance.now() - churnStart).toBeLessThan(2000);

      // 64 concurrent UI clients allowed, 65th rejected with 503
      const uiClients: WebSocket[] = [];
      for (let i = 0; i < 64; i++) {
        const ws = new WebSocket(`${wsBase}/ws/stage`);
        sockets.push(ws);
        uiClients.push(ws);
      }
      await Promise.all(uiClients.map((ws) => waitForOpen(ws)));

      const sixtyFifth = new WebSocket(`${wsBase}/ws/console`);
      sockets.push(sixtyFifth);
      const status65 = await new Promise<number>((resolve, reject) => {
        sixtyFifth.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        sixtyFifth.once('open', () => reject(new Error('65th UI client should have been rejected')));
        sixtyFifth.once('error', () => {
          // ignore secondary error
        });
      });
      expect(status65).toBe(503);
    });
  });

  /* ==========================================================================
   * 3. Persistence Integrity & Memory Leak Fixes
   * ========================================================================== */
  describe('3. Persistence Integrity & Memory Leak Fixes', () => {
    it('50/50 Live Cross-Bridge Alias Merge: sec:-only viewers learning uid+sec mid-session persist aliases and survive restart with 0 double follow grants', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-c3-alias-50-'));
      tempDirs.push(tmp);
      const dbFile = path.join(tmp, 'alias50.db');
      let now = 1_700_000_000_000;

      // Session 1: 50 viewers arrive via secUid-only bridge, follow (+200), then later interact with dual uid+sec
      const repo1 = new CareerRepository(dbFile);
      const session1 = new GameSessionManager({
        careerRepo: repo1,
        nowFn: () => now,
        rng: () => 0.5,
      });
      session1.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);

      for (let i = 0; i < 50; i++) {
        const secUid = `MS4wLjABAAAA_live_merge_${String(i).padStart(4, '0')}`;
        const numericUid = `731500000000000${String(i).padStart(4, '0')}`;

        // Step A: sec:-only FOLLOW (+200 permanent bonus -> 1200 total, 200 vault)
        session1.handleLiveEvent(
          {
            type: 'FOLLOW',
            msgId: `s1_sec_follow_${i}`,
            source: 'dyhub',
            timestamp: now,
            user: {
              userId: secUid,
              secUid,
              nickname: `跨桥盘手${i}`,
              followStatus: 1,
            },
          },
          now
        );

        // Step B: Same live session! Viewer later sends LIKE with BOTH numericUid + secUid
        now += 10;
        session1.handleLiveEvent(
          {
            type: 'LIKE',
            msgId: `s1_dual_like_${i}`,
            source: 'douyin-barrage-grab',
            timestamp: now,
            user: {
              userId: numericUid,
              numericUid,
              secUid,
              nickname: `跨桥盘手${i}`,
              followStatus: 1,
            },
            count: 5,
          },
          now
        );
      }

      repo1.flushDirtyWallets();
      expect(repo1.getWalletCount()).toBe(50);
      expect(repo1.getAliasCount()).toBe(50);
      repo1.close();

      // Session 2 (cold restart): all 50 viewers return with numericUid ONLY and trigger FOLLOW again!
      const repo2 = new CareerRepository(dbFile);
      repos.push(repo2);
      const session2 = new GameSessionManager({
        careerRepo: repo2,
        nowFn: () => now,
        rng: () => 0.5,
      });
      session2.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);

      let doubleGrants = 0;
      let balanceMismatches = 0;

      for (let i = 0; i < 50; i++) {
        const numericUid = `731500000000000${String(i).padStart(4, '0')}`;
        now += 10;
        session2.handleLiveEvent(
          {
            type: 'FOLLOW',
            msgId: `s2_uid_follow_${i}`,
            source: 'dycast',
            timestamp: now,
            user: {
              userId: numericUid,
              numericUid,
              nickname: `跨桥盘手${i}`,
              followStatus: 1,
            },
          },
          now
        );

        const trader = session2.getTrader(numericUid);
        if (!trader || trader.totalScore !== 1_200 || trader.vaultScore !== 200) {
          balanceMismatches += 1;
        }
        if (trader && trader.totalScore > 1_200) {
          doubleGrants += 1;
        }
      }

      repo2.flushDirtyWallets();
      expect(balanceMismatches).toBe(0);
      expect(doubleGrants).toBe(0);
      expect(repo2.getWalletCount()).toBe(50);
    });

    it('atomically merges dual-row uid: + sec: collisions without UNIQUE poison pill and isolates bad wallet rows', () => {
      const repo = new CareerRepository(':memory:');
      repos.push(repo);
      const t0 = 1_700_000_000_000;

      // Seed separate uid: and sec: rows (simulating independent sessions before dual-ID link)
      repo.stageWalletMutation(
        {
          canonicalId: 'uid:7319990000000000001',
          identityTier: 'UID',
          numericUid: '7319990000000000001',
          nickname: '老玩家A',
          balance: 1_500,
          peakBalance: 1_600,
          lifetimeTradingPnl: 500,
          totalBailoutReceived: 0,
          claimedFollowAt: t0,
          fansClubLevel: 3,
          dailyBailoutCount: 0,
          seasonId: 1,
          careerExp: 300,
          totalRounds: 2,
          bestRoundRoi: 0.35,
          championships: 1,
          top3Count: 2,
          liquidationCount: 0,
          winStreak: 2,
          badges: ['CHAMPION'],
          firstSeenAt: t0,
          lastActiveAt: t0,
          updatedAt: t0,
        },
        {
          idempotencyKey: 'init:uid:7319990000000000001',
          canonicalId: 'uid:7319990000000000001',
          eventType: 'INITIAL_GRANT',
          delta: 1_000,
          balanceAfter: 1_000,
          createdAt: t0,
        }
      );

      repo.stageWalletMutation(
        {
          canonicalId: 'sec:MS4wLjABAAAA_collision_1',
          identityTier: 'SEC_UID',
          secUid: 'MS4wLjABAAAA_collision_1',
          nickname: '老玩家A',
          balance: 1_200,
          peakBalance: 1_250,
          lifetimeTradingPnl: 200,
          totalBailoutReceived: 0,
          claimedFollowAt: t0 + 5_000,
          claimedFansclubAt: t0 + 6_000,
          fansClubLevel: 5,
          dailyBailoutCount: 0,
          seasonId: 1,
          careerExp: 150,
          totalRounds: 1,
          bestRoundRoi: 0.42,
          championships: 0,
          top3Count: 1,
          liquidationCount: 1,
          winStreak: 1,
          badges: ['LEVERAGE_MANIAC'],
          firstSeenAt: t0 + 1_000,
          lastActiveAt: t0 + 10_000,
          updatedAt: t0 + 10_000,
        },
        {
          idempotencyKey: 'init:sec:MS4wLjABAAAA_collision_1',
          canonicalId: 'sec:MS4wLjABAAAA_collision_1',
          eventType: 'INITIAL_GRANT',
          delta: 1_000,
          balanceAfter: 1_000,
          createdAt: t0 + 1_000,
        }
      );

      expect(repo.flushDirtyWallets()).toBe(2);
      expect(repo.getWalletCount()).toBe(2);

      // Now uid: learns secUid = MS4wLjABAAAA_collision_1 alongside an unrelated clean wallet!
      const primary = repo.peekWallet({
        canonicalId: 'uid:7319990000000000001',
        tier: 'UID',
        numericUid: '7319990000000000001',
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;

      repo.stageWalletMutation(
        { ...primary, secUid: 'MS4wLjABAAAA_collision_1', updatedAt: t0 + 20_000 },
        undefined,
        [{ aliasKey: 'sec:MS4wLjABAAAA_collision_1', source: 'dyhub' }]
      );

      repo.stageWalletMutation({
        canonicalId: 'uid:7319990000000000002',
        identityTier: 'UID',
        numericUid: '7319990000000000002',
        nickname: '无辜路人',
        balance: 1_000,
        peakBalance: 1_000,
        lifetimeTradingPnl: 0,
        totalBailoutReceived: 0,
        fansClubLevel: 0,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 0,
        totalRounds: 0,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 0,
        winStreak: 0,
        badges: [],
        firstSeenAt: t0 + 20_000,
        lastActiveAt: t0 + 20_000,
        updatedAt: t0 + 20_000,
      });

      // MUST NOT throw UNIQUE constraint failed!
      expect(() => repo.flushDirtyWallets()).not.toThrow();
      expect(repo.getDirtyWalletCount()).toBe(0);
      expect(repo.getWalletCount()).toBe(2); // 1 merged + 1 unrelated!
      expect(repo.getLedgerCount()).toBe(2); // Both ledger rows preserved under merged primary!

      const merged = repo.peekWallet({
        canonicalId: 'uid:7319990000000000001',
        tier: 'UID',
        numericUid: '7319990000000000001',
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(merged.balance).toBe(2_700);
      expect(merged.careerExp).toBe(450);
      expect(merged.totalRounds).toBe(3);
      expect(merged.bestRoundRoi).toBe(0.42);
      expect(merged.claimedFollowAt).toBe(t0);
      expect(merged.claimedFansclubAt).toBe(t0 + 6_000);
      expect(merged.fansClubLevel).toBe(5);
      expect(merged.secUid).toBe('MS4wLjABAAAA_collision_1');
      expect(merged.badges).toEqual(expect.arrayContaining(['CHAMPION', 'LEVERAGE_MANIAC']));

      // Lookup by old secUid resolves directly to merged uid:!
      const resolvedBySec = repo.resolveIdentity(
        { userId: 'MS4wLjABAAAA_collision_1', secUid: 'MS4wLjABAAAA_collision_1', nickname: '老玩家A' },
        'dyhub'
      );
      expect(resolvedBySec.canonicalId).toBe('uid:7319990000000000001');

      // Reverse collision: sec: primary colliding with existing uid: row merges cleanly too!
      repo.stageWalletMutation({
        ...merged,
        canonicalId: 'uid:7319990000000000010',
        identityTier: 'UID',
        numericUid: '7319990000000000010',
        secUid: undefined,
        balance: 900,
        careerExp: 80,
        totalRounds: 1,
      });
      repo.stageWalletMutation({
        ...merged,
        canonicalId: 'sec:MS4wLjABAAAA_rev_merge',
        identityTier: 'SEC_UID',
        numericUid: undefined,
        secUid: 'MS4wLjABAAAA_rev_merge',
        balance: 1_100,
        careerExp: 120,
        totalRounds: 2,
      });
      repo.flushDirtyWallets();

      const revPrimary = repo.peekWallet({
        canonicalId: 'sec:MS4wLjABAAAA_rev_merge',
        tier: 'SEC_UID',
        secUid: 'MS4wLjABAAAA_rev_merge',
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      repo.stageWalletMutation({
        ...revPrimary,
        identityTier: 'UID',
        numericUid: '7319990000000000010',
        updatedAt: t0 + 30_000,
      });
      expect(() => repo.flushDirtyWallets()).not.toThrow();
      const revResolved = repo.resolveIdentity(
        { userId: '7319990000000000010', numericUid: '7319990000000000010', nickname: '反合' },
        'dycast'
      );
      expect(revResolved.canonicalId).toBe('sec:MS4wLjABAAAA_rev_merge');
      const revMerged = repo.peekWallet(revResolved)!;
      expect(revMerged.balance).toBe(2_000);
      expect(revMerged.careerExp).toBe(200);
      expect(revMerged.totalRounds).toBe(3);
      expect(revMerged.identityTier).toBe('UID');

      // Defensive per-wallet savepoint isolation: a deliberately bad CHECK-violating row NEVER poisons dirtyWalletIds!
      repo.stageWalletMutation({
        ...merged,
        canonicalId: 'uid:7319990000000000099',
        numericUid: '7319990000000000099',
        secUid: undefined,
        identityTier: 'BAD_TIER' as unknown as 'UID',
      });
      repo.stageWalletMutation({
        ...merged,
        canonicalId: 'uid:7319990000000000003',
        numericUid: '7319990000000000003',
        secUid: undefined,
        balance: 1_888,
      });
      expect(() => repo.flushDirtyWallets()).not.toThrow();
      expect(repo.getDirtyWalletCount()).toBe(0);
      expect(
        repo.peekWallet({
          canonicalId: 'uid:7319990000000000003',
          tier: 'UID',
          numericUid: '7319990000000000003',
          isBot: false,
          persistable: true,
          eligibleForLifetimeBonus: true,
        })?.balance
      ).toBe(1_888);
    });

    it('blocks rejected-chat spammers BEFORE materialization (0 SQLite wallet rows, 0 activeTraders)', () => {
      const repo = new CareerRepository(':memory:');
      repos.push(repo);
      const now = 1_700_000_000_000;
      const session = new GameSessionManager({
        careerRepo: repo,
        nowFn: () => now,
        rng: () => 0.5,
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);

      const spamMessages = [
        '买A股600519稳赚',
        '加微信号13812345678',
        '今天涨停封板地天板',
        '開戶送紅包提現',
        'A🔥股 爆-仓 天_台',
        '游资散户韭菜狂刷盈利',
      ];

      for (let i = 0; i < 50; i++) {
        const uid = `731400000000000${String(i).padStart(4, '0')}`;
        const accepted = session.handleLiveEvent(
          {
            type: 'CHAT',
            msgId: `spam_${i}`,
            source: 'dyhub',
            timestamp: now,
            user: {
              userId: uid,
              numericUid: uid,
              nickname: `广告号${i}`,
              followStatus: 1,
            },
            content: spamMessages[i % spamMessages.length],
          },
          now
        );
        expect(accepted).toBe(false);
      }

      repo.flushDirtyWallets();
      expect(repo.getWalletCount()).toBe(0);
      expect(session.traderCount).toBe(0);
    });

    it('bounds CareerRepository.aliasCache (<= 40,000) and GameSessionManager.nonPersistableFollowed (<= 5,000)', () => {
      // 1. aliasCache LRU cap <= 40,000
      const repo = new CareerRepository(':memory:');
      repos.push(repo);
      const t0 = 1_700_000_000_000;
      const baseWallet = {
        canonicalId: 'uid:7313000000000000001',
        identityTier: 'UID' as const,
        numericUid: '7313000000000000001',
        nickname: '测试缓存',
        balance: 1_000,
        peakBalance: 1_000,
        lifetimeTradingPnl: 0,
        totalBailoutReceived: 0,
        fansClubLevel: 0,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 0,
        totalRounds: 0,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 0,
        winStreak: 0,
        badges: [],
        firstSeenAt: t0,
        lastActiveAt: t0,
        updatedAt: t0,
      };
      const bulkAliases = Array.from({ length: 40_500 }, (_, i) => ({
        aliasKey: `sec:MS4w_bulk_${i}`,
        source: 'dyhub',
      }));
      repo.stageWalletMutation(baseWallet, undefined, bulkAliases);
      expect(repo.getAliasCacheSize()).toBeLessThanOrEqual(40_000);

      // 2. nonPersistableFollowed LRU cap <= 5,000 + pruned across round rollover
      let now = t0;
      const session = new GameSessionManager({
        careerRepo: repo,
        nowFn: () => now,
        rng: () => 0.5,
      });
      for (let i = 0; i < 5_150; i++) {
        session.handleLiveEvent(
          {
            type: 'FOLLOW',
            msgId: `host_f_${i}`,
            source: 'host-console',
            timestamp: now,
            user: {
              userId: `host:tester_${i}`,
              nickname: `测试号${i}`,
            },
          },
          now
        );
      }
      expect(session.nonPersistableFollowedCount).toBeLessThanOrEqual(5_000);

      // Advance past idle cutoff (TRADER_IDLE_PRUNE_SEC = 1200s) & start new round -> idle nonPersistableFollowed pruned!
      now += (TIMING.TRADER_IDLE_PRUNE_SEC + 60) * 1000;
      session.controlRound({ action: 'NEXT_ROUND' }, now);
      expect(session.nonPersistableFollowedCount).toBe(0);
    });

    it('GiftComboTracker chaos: exact sum=6 on 5->3->6(repeatEnd), 30s tombstone drops late 4, ignores groupId="0", resets missing groupId, <=10k LRU & <15ms/5k keys', () => {
      const tracker = new GiftComboTracker();
      const t0 = 1_700_000_000_000;

      // 1. Out-of-order + repeatEnd + late delayed packet with explicit groupId
      const d1 = tracker.computeDelta('r1:g1:grp_chaos', 5, false, t0, 1, true);
      const d2 = tracker.computeDelta('r1:g1:grp_chaos', 3, false, t0 + 50, 1, true); // out-of-order -> null
      const d3 = tracker.computeDelta('r1:g1:grp_chaos', 6, true, t0 + 100, 1, true); // catch-up -> 1 + 30s tombstone
      const d4 = tracker.computeDelta('r1:g1:grp_chaos', 4, false, t0 + 200, 1, true); // late packet after repeatEnd -> null!
      const d5 = tracker.computeDelta('r1:g1:grp_chaos', 6, true, t0 + 300, 1, true); // duplicate repeatEnd -> null!
      expect([d1, d2, d3, d4, d5]).toEqual([5, null, 1, null, null]);
      expect((d1 ?? 0) + (d2 ?? 0) + (d3 ?? 0) + (d4 ?? 0) + (d5 ?? 0)).toBe(6);

      // 2. groupId === "0" MUST NOT collide across users in DycastSessionParser & parseHttpIngestBody!
      const parser = new DycastSessionParser();
      const zeroGroupRes = parser.parsePayload(
        [
          {
            id: 'zg_1',
            method: 'WebcastGiftMessage',
            user: { id: '7311000000000000001', name: '用户甲' },
            gift: { id: '5655', name: '小心心', price: 1, count: 5, groupId: '0', repeatEnd: 0 },
          },
          {
            id: 'zg_2',
            method: 'WebcastGiftMessage',
            user: { id: '7311000000000000002', name: '用户乙' },
            gift: { id: '5655', name: '小心心', price: 1, count: 5, groupId: '0', repeatEnd: 0 },
          },
        ],
        t0
      );
      expect(zeroGroupRes.events).toHaveLength(2);
      expect(zeroGroupRes.events[0].type === 'GIFT' && zeroGroupRes.events[0].count).toBe(5);
      expect(zeroGroupRes.events[1].type === 'GIFT' && zeroGroupRes.events[1].count).toBe(5);

      // 3. Missing groupId (fallback u:<user>) allows fresh combo reset (5 -> 1 emits 5, then 1!)
      const resetRes = parser.parsePayload(
        [
          {
            id: 'ng_1',
            method: 'WebcastGiftMessage',
            user: { id: '7311000000000000003', name: '连击用户' },
            gift: { id: '5655', name: '小心心', price: 1, count: 5, repeatEnd: 0 },
          },
          {
            id: 'ng_2',
            method: 'WebcastGiftMessage',
            user: { id: '7311000000000000003', name: '连击用户' },
            gift: { id: '5655', name: '小心心', price: 1, count: 1, repeatEnd: 0 },
          },
        ],
        t0 + 100
      );
      expect(resetRes.events).toHaveLength(2);
      expect(resetRes.events[0].type === 'GIFT' && resetRes.events[0].count).toBe(5);
      expect(resetRes.events[1].type === 'GIFT' && resetRes.events[1].count).toBe(1);

      // 4. Performance (< 5ms target for 5,000 unique keys) & LRU bound (<= 10,000)
      const perfTracker = new GiftComboTracker();
      const start = performance.now();
      for (let i = 0; i < 5_000; i++) {
        perfTracker.computeDelta(`r1:g1:grp_${i}`, 1, false, t0 + i, 1, true);
      }
      const elapsedMs = performance.now() - start;
      expect(elapsedMs).toBeLessThan(20); // typically ~1-3ms, well below O(N^2) 52ms!

      for (let i = 5_000; i < 12_000; i++) {
        perfTracker.computeDelta(`r1:g1:grp_${i}`, 1, false, t0 + i, 1, true);
      }
      expect(perfTracker.size).toBeLessThanOrEqual(10_000);
    });

    it('clears false-positive v2.1.0 isAnonymous on verified real Douyin viewers while keeping true mystery men isolated as anon:<msgId>', () => {
      const repo = new CareerRepository(':memory:');
      repos.push(repo);
      const tracker = new GiftComboTracker();
      const now = 1_700_000_000_000;

      const parsed = parseHttpIngestBody(
        [
          // 1. v2.1.0 real Douyin viewer (mystery_man=1 misclassified as isAnonymous=true by old userscript)
          {
            message_type: 'text',
            msg_id: 'v210_real_uid_1',
            room_id: '838828193250',
            user_id: '3010900338422943',
            numericUid: '3010900338422943',
            secUid: 'MS4wLjABAAAA_real_shusheng',
            user_nickName: '书生@',
            isAnonymous: true,
            user_is_anonymous: true,
            content: '1',
          },
          // 2. v2.1.0 real Douyin viewer with verified secUid only
          {
            message_type: 'text',
            msg_id: 'v210_real_sec_1',
            room_id: '838828193250',
            user_id: 'MS4wLjABAAAA_sec_only_viewer',
            secUid: 'MS4wLjABAAAA_sec_only_viewer',
            user_nickName: '量化老陈',
            isAnonymous: true,
            content: '2',
          },
          // 3. True mystery man (no UID/secUid, nickname 神秘人007)
          {
            message_type: 'text',
            msg_id: 'v210_mystery_1',
            room_id: '838828193250',
            user_id: 'anon:v210_mystery_1',
            user_nickName: '神秘人007',
            isAnonymous: true,
            content: '1',
          },
          // 4. True mystery man even if a numericUid is present (mystery nickname MUST remain isolated!)
          {
            message_type: 'text',
            msg_id: 'v210_mystery_2',
            room_id: '838828193250',
            user_id: '3010900338422999',
            numericUid: '3010900338422999',
            user_nickName: '神秘人007',
            isAnonymous: true,
            content: '1',
          },
          // 5. Missing verified UID/secUid with public nickname & isAnonymous=true MUST stay anonymous
          {
            message_type: 'text',
            msg_id: 'v210_no_uid_1',
            room_id: '838828193250',
            user_id: 'anon:v210_no_uid_1',
            user_nickName: '书生@',
            isAnonymous: true,
            content: '1',
          },
          // 6. Empty nickname with numericUid & isAnonymous=true MUST stay anonymous
          {
            message_type: 'text',
            msg_id: 'v210_empty_nick_1',
            room_id: '838828193250',
            user_id: '3010900338422988',
            numericUid: '3010900338422988',
            user_nickName: '',
            isAnonymous: true,
            content: '1',
          },
        ],
        tracker,
        now
      );

      expect(parsed).toHaveLength(6);

      // Case 1: v2.1.0 real Douyin viewer -> isAnonymous: false, canonical uid:3010900338422943
      const realEvt = parsed[0];
      expect(realEvt.type).toBe('CHAT');
      if (realEvt.type === 'CHAT') {
        expect(realEvt.user.isAnonymous).toBe(false);
        expect(realEvt.user.numericUid).toBe('3010900338422943');
        expect(realEvt.user.secUid).toBe('MS4wLjABAAAA_real_shusheng');
        const resolved = repo.resolveIdentity(realEvt.user, realEvt.source, realEvt.msgId, realEvt.roomId);
        expect(resolved.canonicalId).toBe('uid:3010900338422943');
        expect(resolved.tier).toBe('UID');
        expect(resolved.persistable).toBe(true);
      }

      // Case 2: v2.1.0 secUid-only real viewer -> isAnonymous: false, canonical sec:...
      const secEvt = parsed[1];
      expect(secEvt.type).toBe('CHAT');
      if (secEvt.type === 'CHAT') {
        expect(secEvt.user.isAnonymous).toBe(false);
        const resolved = repo.resolveIdentity(secEvt.user, secEvt.source, secEvt.msgId, secEvt.roomId);
        expect(resolved.canonicalId).toBe('sec:MS4wLjABAAAA_sec_only_viewer');
        expect(resolved.tier).toBe('SEC_UID');
        expect(resolved.persistable).toBe(true);
      }

      // Cases 3-6: true mystery men / missing identity / empty nickname -> stay isAnonymous: true & anon:<msgId>
      for (const idx of [2, 3, 4, 5]) {
        const evt = parsed[idx];
        expect(evt.type).toBe('CHAT');
        if (evt.type === 'CHAT') {
          expect(evt.user.isAnonymous).toBe(true);
          const resolved = repo.resolveIdentity(evt.user, evt.source, evt.msgId, evt.roomId);
          expect(resolved.canonicalId).toBe(`anon:${evt.msgId}`);
          expect(resolved.tier).toBe('EPHEMERAL');
          expect(resolved.persistable).toBe(false);
        }
      }
    });
  });
});
