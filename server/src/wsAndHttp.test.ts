import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  GameStateSnapshot,
  ServerToBridgeMessage,
  ServerToClientMessage,
} from '@livestock/shared';
import { GiftComboTracker, safeJsonParse } from './dycastIngress.js';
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

function waitForMessage<T>(
  ws: WebSocket,
  predicate: (msg: T) => boolean,
  timeoutMs = 4000
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WebSocket message'));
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
        // ignore non-json
      }
    };

    ws.on('message', onMsg);
  });
}

describe('HTTP REST API V2, WebSocket Streaming, Direct Dycast Ingress & GiftComboTracker', () => {
  const servers: LiveStockServerInstance[] = [];
  const sockets: WebSocket[] = [];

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
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsBase = `ws://127.0.0.1:${port}`;
    return { server, port, baseUrl, wsBase };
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
  });

  it('GiftComboTracker recovers dropped tail packets on repeatEnd, suppresses duplicates, and multiplies groupCount', () => {
    const tracker = new GiftComboTracker();
    const t0 = 1_700_000_000_000;

    // 1. Normal combo with dropped intermediate packets -> repeatEnd catches up exact delta!
    expect(tracker.computeDelta('r1:g1:grpA', 1, false, t0)).toBe(1);
    expect(tracker.computeDelta('r1:g1:grpA', 2, false, t0 + 100)).toBe(1);
    // Packets 3 & 4 dropped, final summary arrives with count=5, repeatEnd=true -> catchUpDelta = 3!
    expect(tracker.computeDelta('r1:g1:grpA', 5, true, t0 + 500)).toBe(3);

    // 2. Normal combo with NO drops -> final summary count=3 equals prev=3 -> suppressed (null)!
    expect(tracker.computeDelta('r1:g1:grpB', 1, false, t0)).toBe(1);
    expect(tracker.computeDelta('r1:g1:grpB', 3, false, t0 + 100)).toBe(2);
    expect(tracker.computeDelta('r1:g1:grpB', 3, true, t0 + 200)).toBeNull();

    // 3. Bundle groupCount multiplier (e.g., 10×小心心 bundle × 2 combo clicks = 20 total!)
    expect(tracker.computeDelta('r1:g1:grpC', 1, false, t0, 10)).toBe(10);
    expect(tracker.computeDelta('r1:g1:grpC', 2, false, t0 + 100, 10)).toBe(10);
    expect(tracker.computeDelta('r1:g1:grpC', 2, true, t0 + 200, 10)).toBeNull();

    // 4. 64-bit integer safeJsonParse preserves 19-digit Douyin snowflake IDs without precision loss
    const parsed = safeJsonParse<{ user: { id: string } }>(
      '{"user":{"id":7451234567890123459}}'
    );
    expect(parsed?.user.id).toBe('7451234567890123459');
  });

  it('serves all V2 REST endpoints (/api/patterns, /api/host/pattern, /api/host/rules, /api/leaderboard/wealth) & CORS ingest', async () => {
    const { baseUrl, server } = await bootServer(false);

    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    expect(health.ok).toBe(true);

    const stocks = await fetch(`${baseUrl}/api/stocks`).then((r) => r.json());
    expect(stocks.ok).toBe(true);
    expect(stocks.data).toHaveLength(12);
    expect(stocks.data[0].code).toBe('#01');

    const patterns = await fetch(`${baseUrl}/api/patterns`).then((r) => r.json());
    expect(patterns.ok).toBe(true);
    expect(patterns.data).toHaveLength(12);

    const templates = await fetch(`${baseUrl}/api/events/templates`).then((r) => r.json());
    expect(templates.ok).toBe(true);
    expect(templates.data).toHaveLength(16);

    const gifts = await fetch(`${baseUrl}/api/gifts`).then((r) => r.json());
    expect(gifts.ok).toBe(true);
    expect(gifts.data.length).toBeGreaterThanOrEqual(20);

    // Host pattern switch
    const patRes = await fetch(`${baseUrl}/api/host/pattern`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patternId: 'GOLDEN_NEEDLE' }),
    }).then((r) => r.json());
    expect(patRes.ok).toBe(true);
    expect(patRes.data.id).toBe('GOLDEN_NEEDLE');

    // Host rules toggle
    const rulesRes = await fetch(`${baseUrl}/api/host/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requireFollowToTrade: false, cooldownSeconds: 30 }),
    }).then((r) => r.json());
    expect(rulesRes.ok).toBe(true);
    expect(rulesRes.data.requireFollowToTrade).toBe(false);
    expect(rulesRes.data.cooldownSeconds).toBe(30);

    // Phase switch, event trigger, price nudge, host inject
    const roundRes = await fetch(`${baseUrl}/api/host/round`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }),
    }).then((r) => r.json());
    expect(roundRes.ok).toBe(true);
    expect(roundRes.data.phase).toBe('MORNING_SESSION');

    const evRes = await fetch(`${baseUrl}/api/host/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'boss_support_surge' }),
    }).then((r) => r.json());
    expect(evRes.ok).toBe(true);
    expect(evRes.data.templateId).toBe('boss_support_surge');

    const injectRes = await fetch(`${baseUrl}/api/host/inject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'CHAT',
        userId: 'u_host_test',
        nickname: '导播测试盘手',
        content: '1',
      }),
    }).then((r) => r.json());
    expect(injectRes.ok).toBe(true);
    expect(server.session.getTrader('u_host_test')?.zone).toBe('BULL');

    // POST /api/bridge/ingest: filters enterAction !== 1, preserves V2 fields, verifies CORS
    const ingestResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        {
          message_type: 'join',
          msg_id: 'dom_non_enter',
          user_id: '7451234567890123400',
          user_nickName: '房管变更事件',
          enterAction: 7, // MUST be filtered out!
        },
        {
          message_type: 'join',
          msg_id: 'dom_1',
          numericUid: '7451234567890123456',
          secUid: 'MS4wLjABAAAA_oilmonkey_1',
          user_nickName: '油猴盘手',
          followStatus: 1,
          fansClubLevel: 5,
          fansClubStatus: 1,
          payGrade: 18,
          enterAction: 1,
        },
        {
          message_type: 'text',
          msg_id: 'dom_2',
          numericUid: '7451234567890123456',
          user_nickName: '油猴盘手',
          content: '1',
        },
      ]),
    });
    expect(ingestResp.headers.get('access-control-allow-origin')).toBe('*');
    const ingestJson = await ingestResp.json();
    expect(ingestJson.ok).toBe(true);
    expect(ingestJson.data.received).toBe(2);
    expect(ingestJson.data.accepted).toBe(2);

    const domTrader = server.session.getTrader('7451234567890123456')!;
    expect(domTrader.zone).toBe('BULL');
    expect(domTrader.fansClubLit).toBe(true);
    expect(domTrader.fansClubLevel).toBe(5);
    expect(domTrader.payGrade).toBe(18);
    expect(server.session.getTrader('7451234567890123400')).toBeUndefined();

    // State snapshot contains V2 pattern, orderFlow, likeCannon, requireFollowToTrade
    const stateRes = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    const snap = stateRes.data as GameStateSnapshot;
    expect(snap.pattern.id).toBe('GOLDEN_NEEDLE');
    expect(snap.orderFlow.autonomousWeight).toBe(0.6);
    expect(snap.orderFlow.crowdWeight).toBe(0.4);
    expect(snap.orderFlow.activeBuyers).toBeGreaterThanOrEqual(2);
    expect(snap.requireFollowToTrade).toBe(false);
    expect(snap.cooldownSeconds).toBe(30);

    const wealthRes = await fetch(`${baseUrl}/api/leaderboard/wealth?limit=5`).then((r) => r.json());
    expect(wealthRes.ok).toBe(true);
  });

  it('serves douyin-livestock-bridge.user.js directly for Tampermonkey 1-click install and supports ?download=1', async () => {
    const { baseUrl } = await bootServer(false);

    const directResp = await fetch(`${baseUrl}/douyin-livestock-bridge.user.js`);
    expect(directResp.status).toBe(200);
    expect(directResp.headers.get('content-type')).toContain('text/javascript');
    expect(directResp.headers.get('cache-control')).toContain('no-store');
    expect(directResp.headers.get('content-disposition')).toBeNull();
    const body = await directResp.text();
    expect(body).toContain('==UserScript==');
    expect(body).toContain('http://127.0.0.1:3001/api/bridge/ingest');

    const apiNamedResp = await fetch(`${baseUrl}/api/bridge/douyin-livestock-bridge.user.js`);
    expect(apiNamedResp.status).toBe(200);
    expect(apiNamedResp.headers.get('content-type')).toContain('text/javascript');
    expect(apiNamedResp.headers.get('content-disposition')).toBeNull();

    const downloadResp = await fetch(`${baseUrl}/api/bridge/userscript?download=1`);
    expect(downloadResp.status).toBe(200);
    expect(downloadResp.headers.get('content-type')).toContain('text/javascript');
    expect(downloadResp.headers.get('content-disposition')).toBe(
      'attachment; filename="douyin-livestock-bridge.user.js"'
    );
  });

  it('streams V2 snapshots & effects to /ws/stage, logs to /ws/console, and relays /ws/bridge', async () => {
    const { baseUrl, wsBase, server } = await bootServer(false);
    server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' });

    const stageWs = new WebSocket(`${wsBase}/ws/stage`);
    const consoleWs = new WebSocket(`${wsBase}/ws/console`);
    const bridgeWs = new WebSocket(`${wsBase}/ws/bridge`);
    sockets.push(stageWs, consoleWs, bridgeWs);

    const initialStageSnap = waitForMessage<ServerToClientMessage>(
      stageWs,
      (m) => m.type === 'state:snapshot'
    );
    await Promise.all([waitForOpen(stageWs), waitForOpen(consoleWs), waitForOpen(bridgeWs)]);
    const snapMsg = await initialStageSnap;
    expect(snapMsg.type).toBe('state:snapshot');
    if (snapMsg.type === 'state:snapshot') {
      expect(snapMsg.payload.pattern).toBeDefined();
      expect(snapMsg.payload.orderFlow).toBeDefined();
      expect(snapMsg.payload.likeCannon).toBeDefined();
    }

    // Bridge configure relay
    bridgeWs.send(
      JSON.stringify({
        type: 'bridge:hello',
        bridgeId: 'b1',
        adapter: 'dyhub',
        capabilities: ['dyhub'],
      })
    );
    const bridgeCfgPromise = waitForMessage<ServerToBridgeMessage>(
      bridgeWs,
      (m) => m.type === 'bridge:configure'
    );
    await fetch(`${baseUrl}/api/bridge/configure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adapter: 'dyhub',
        wsUrl: 'ws://127.0.0.1:8757/ws',
        roomId: '708764876300',
      }),
    });
    const cfgFrame = await bridgeCfgPromise;
    expect(cfgFrame.type).toBe('bridge:configure');

    // Bridge forwards followed viewer `1` -> BIG_ORDER effect & console event log
    const consoleLogPromise = waitForMessage<ServerToClientMessage>(
      consoleWs,
      (m) => m.type === 'console:event_log' && m.payload.msgId === 'dyhub_evt_v2'
    );
    const stageEffectPromise = waitForMessage<ServerToClientMessage>(
      stageWs,
      (m) => m.type === 'stage:effect' && m.payload.type === 'BIG_ORDER'
    );

    bridgeWs.send(
      JSON.stringify({
        type: 'bridge:events',
        events: [
          {
            type: 'CHAT',
            msgId: 'dyhub_evt_v2',
            source: 'dyhub',
            timestamp: Date.now(),
            user: {
              userId: '7310000000000000888',
              numericUid: '7310000000000000888',
              nickname: '多头冲锋哥',
              followStatus: 1,
              isBot: false,
            },
            content: '1',
          },
        ],
      })
    );

    const [logFrame, fxFrame] = await Promise.all([consoleLogPromise, stageEffectPromise]);
    expect(logFrame.type).toBe('console:event_log');
    expect(fxFrame.type).toBe('stage:effect');
  });

  it('ingests raw skmcj/dycast frames with 64-bit UID preservation, follow unlock, and repeatEnd catch-up delta', async () => {
    const { wsBase, server } = await bootServer(false);
    server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' });

    const dycastWs = new WebSocket(`${wsBase}/ws/bridge/dycast`);
    sockets.push(dycastWs);
    await waitForOpen(dycastWs);

    dycastWs.send(
      JSON.stringify({
        roomNum: '516466932480',
        roomId: '7381234567890',
        nickname: '主播测试',
        title: '多空大乱斗直播间',
        status: 2,
      })
    );

    // Raw JSON with 19-digit numeric IDs + repeatEnd catch-up test
    dycastWs.send(
      JSON.stringify([
        {
          id: '7451234567890123401',
          method: 'WebcastSocialMessage',
          user: { id: '7311234567890123451', name: 'dycast盘手' },
          social: { action: 1 },
        },
        {
          id: '7451234567890123402',
          method: 'WebcastChatMessage',
          user: { id: '7311234567890123451', name: 'dycast盘手' },
          content: '1',
        },
        {
          id: '7451234567890123403',
          method: 'WebcastLikeMessage',
          user: { id: '7311234567890123451', name: 'dycast盘手' },
          content: '为主播点赞了(15)',
          room: { likeCount: '128450' },
        },
        // Gift combo: count=1 (repeatEnd=0) -> count=4 (repeatEnd=1, skipped 2..3!) -> total 2 gift events (delta=1 + catchUpDelta=3!)
        {
          id: '7451234567890123404',
          method: 'WebcastGiftMessage',
          user: { id: '7311234567890123452', name: '连击大哥' },
          gift: {
            id: '5655',
            name: '小心心',
            price: 1,
            count: '1',
            groupId: 'grp_combo_v2',
            repeatEnd: 0,
          },
        },
        {
          id: '7451234567890123405',
          method: 'WebcastGiftMessage',
          user: { id: '7311234567890123452', name: '连击大哥' },
          gift: {
            id: '5655',
            name: '小心心',
            price: 1,
            count: '4',
            groupId: 'grp_combo_v2',
            repeatEnd: 1,
          },
        },
      ])
    );

    await new Promise((r) => setTimeout(r, 80));

    const snap = server.session.getSnapshot(server.simulator.getConfig(), server.getBridgeStatus());
    expect(snap.bridge.adapter).toBe('dycast');
    expect(snap.bridge.state).toBe('CONNECTED');
    // 15 direct bull likes from u1 (unpositioned spectator 连击大哥's 2 MICRO gifts do NOT bias bull cannon!)
    expect(snap.hype.totalLikesThisRound).toBe(15);
    expect(snap.likeCannon.bullLikes).toBe(15);

    const u1 = server.session.getTrader('7311234567890123451')!;
    expect(u1.zone).toBe('BULL');
    expect(u1.isFollower).toBe(true);
    expect(u1.vaultScore).toBe(200);

    // Whale (in CASH spectator zone) got 2 Option B permanent gift credits (+100 + +100 = +200 permanent score!)
    const whale = server.session.getTrader('7311234567890123452')!;
    expect(whale.isFollower).toBe(true);
    expect(whale.totalScore).toBe(1_200);
    expect(whale.vaultScore).toBe(200);
  });

  it('serves GET /api/host/wallets and POST /api/host/wallets/adjust with 200/400/404 validation, leaderboard broadcasts, and live online trader sync', async () => {
    const { baseUrl, wsBase, server } = await bootServer(false);
    server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' });

    const now = Date.now();
    // 1. Seed an offline persisted viewer directly in CareerRepository
    const offlineCid = 'uid:7310000000000001001';
    server.careerRepo.stageWalletMutation({
      canonicalId: offlineCid,
      identityTier: 'UID',
      numericUid: '7310000000000001001',
      nickname: '离线元老',
      balance: 2_500,
      peakBalance: 2_500,
      lifetimeTradingPnl: 1_500,
      totalBailoutReceived: 0,
      fansClubLevel: 4,
      dailyBailoutCount: 0,
      seasonId: 1,
      careerExp: 500,
      totalRounds: 3,
      bestRoundRoi: 0.6,
      championships: 1,
      top3Count: 2,
      liquidationCount: 0,
      winStreak: 1,
      badges: [],
      firstSeenAt: now - 60_000,
      lastActiveAt: now - 30_000,
      updatedAt: now - 30_000,
    });
    server.careerRepo.flushDirtyWallets();

    // 2. Bring an online real viewer into the live round & open a 1-unit LONG position (margin=500, free cash=500)
    const onlineUid = '7310000000000002002';
    const onlineCid = `uid:${onlineUid}`;
    server.session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'wallet_admin_online_buy_1',
        source: 'dyhub',
        timestamp: now,
        user: {
          userId: onlineUid,
          numericUid: onlineUid,
          nickname: '在线上冲战神',
          followStatus: 1,
          isBot: false,
        },
        content: '1',
      },
      now
    );

    // Also bring a flat online viewer (via `查` query so materialized with 1,000 cash and no open position)
    const flatUid = '7310000000000003003';
    const flatCid = `uid:${flatUid}`;
    server.session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'wallet_admin_flat_query_1',
        source: 'dyhub',
        timestamp: now,
        user: {
          userId: flatUid,
          numericUid: flatUid,
          nickname: '围观待命选手',
          followStatus: 1,
          isBot: false,
        },
        content: '查',
      },
      now
    );

    // Warm leaderboard cache before adjusting so we verify cache invalidation!
    const preWealth = await fetch(`${baseUrl}/api/leaderboard/wealth?limit=10`).then((r) =>
      r.json()
    );
    expect(preWealth.ok).toBe(true);
    expect(preWealth.data[0].userId).toBe(offlineCid);
    expect(preWealth.data[0].totalScore).toBe(2_500);

    // 3. GET /api/host/wallets flushes dirty online wallets & enriches online presence
    const listAll = await fetch(`${baseUrl}/api/host/wallets`).then((r) => r.json());
    expect(listAll.ok).toBe(true);
    expect(listAll.data.totalCount).toBe(3);
    expect(listAll.data.wallets).toHaveLength(3);

    const offlineEntry = listAll.data.wallets.find(
      (w: { canonicalId: string }) => w.canonicalId === offlineCid
    );
    expect(offlineEntry).toMatchObject({
      canonicalId: offlineCid,
      numericUid: '7310000000000001001',
      nickname: '离线元老',
      balance: 2_500,
      isOnline: false,
    });
    expect(offlineEntry.liveZone).toBeUndefined();
    expect(offlineEntry.liveTotalScore).toBeUndefined();

    const onlineEntry = listAll.data.wallets.find(
      (w: { canonicalId: string }) => w.canonicalId === onlineCid
    );
    expect(onlineEntry).toMatchObject({
      canonicalId: onlineCid,
      numericUid: onlineUid,
      nickname: '在线上冲战神',
      balance: 1_000,
      isOnline: true,
      liveZone: 'BULL',
      liveTotalScore: 1_000,
    });

    // Search by nickname, 4-char tail, and limit clamp
    const byNick = await fetch(`${baseUrl}/api/host/wallets?q=${encodeURIComponent('战神')}`).then(
      (r) => r.json()
    );
    expect(byNick.ok).toBe(true);
    expect(byNick.data.wallets).toHaveLength(1);
    expect(byNick.data.wallets[0].canonicalId).toBe(onlineCid);
    expect(byNick.data.totalCount).toBe(3);

    const byTail = await fetch(`${baseUrl}/api/host/wallets?q=3003&limit=1`).then((r) => r.json());
    expect(byTail.ok).toBe(true);
    expect(byTail.data.wallets).toHaveLength(1);
    expect(byTail.data.wallets[0].canonicalId).toBe(flatCid);

    // 4. Strict HTTP 400 & 404 validation on POST /api/host/wallets/adjust
    const badArray = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([]),
    });
    expect(badArray.status).toBe(400);

    const badEmptyId = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canonicalId: '   ', mode: 'SET', amount: 100 }),
    });
    expect(badEmptyId.status).toBe(400);

    const badMode = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canonicalId: offlineCid, mode: 'MULTIPLY', amount: 2 }),
    });
    expect(badMode.status).toBe(400);

    const badAmount = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canonicalId: offlineCid, mode: 'DELTA', amount: '500' }),
    });
    expect(badAmount.status).toBe(400);

    const notFound = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canonicalId: 'uid:9999999999999999999', mode: 'SET', amount: 500 }),
    });
    expect(notFound.status).toBe(404);
    expect((await notFound.json()).ok).toBe(false);

    // 5. Connect WS console client to verify immediate leaderboard + snapshot broadcasts on adjust
    const consoleWs = new WebSocket(`${wsBase}/ws/console`);
    sockets.push(consoleWs);
    const initialWealth = waitForMessage<ServerToClientMessage>(
      consoleWs,
      (m) => m.type === 'wealth:leaderboard'
    );
    await waitForOpen(consoleWs);
    await initialWealth;

    const wealthUpdatePromise = waitForMessage<ServerToClientMessage>(
      consoleWs,
      (m) =>
        m.type === 'wealth:leaderboard' &&
        m.payload.some((entry) => entry.userId === offlineCid && entry.totalScore === 8_888)
    );
    const careerUpdatePromise = waitForMessage<ServerToClientMessage>(
      consoleWs,
      (m) =>
        m.type === 'career:leaderboard' &&
        m.payload.some((entry) => entry.userId === offlineCid && entry.totalScore === 8_888)
    );
    const snapUpdatePromise = waitForMessage<ServerToClientMessage>(
      consoleWs,
      (m) => m.type === 'state:snapshot'
    );

    const offlineAdjustResp = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        canonicalId: offlineCid,
        mode: 'SET',
        amount: 8_888,
        reason: '活动奖励',
      }),
    });
    expect(offlineAdjustResp.status).toBe(200);
    const offlineAdjustJson = await offlineAdjustResp.json();
    expect(offlineAdjustJson.ok).toBe(true);
    expect(offlineAdjustJson.data).toMatchObject({
      previousBalance: 2_500,
      delta: 6_388,
      syncedLiveTrader: false,
      wallet: {
        canonicalId: offlineCid,
        balance: 8_888,
        peakBalance: 8_888,
        isOnline: false,
      },
    });

    await Promise.all([wealthUpdatePromise, careerUpdatePromise, snapUpdatePromise]);

    // Verify HTTP /api/leaderboard/wealth cache was cleared immediately
    const postWealth = await fetch(`${baseUrl}/api/leaderboard/wealth?limit=10`).then((r) =>
      r.json()
    );
    expect(postWealth.data[0].userId).toBe(offlineCid);
    expect(postWealth.data[0].totalScore).toBe(8_888);

    // 6. Live online positioned trader sync: positive DELTA -> vaultScore, negative DELTA -> vaultScore then free cash without breaking open position margin!
    const posUpResp = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        canonicalId: onlineCid,
        mode: 'DELTA',
        amount: 1_500,
        reason: '在线补发',
      }),
    });
    expect(posUpResp.status).toBe(200);
    const posUpJson = await posUpResp.json();
    expect(posUpJson.data).toMatchObject({
      previousBalance: 1_000,
      delta: 1_500,
      syncedLiveTrader: true,
      wallet: {
        canonicalId: onlineCid,
        balance: 2_500,
        isOnline: true,
        liveZone: 'BULL',
        liveTotalScore: 2_500,
      },
    });

    const livePositioned = server.session.getTrader(onlineCid)!;
    expect(livePositioned.vaultScore).toBe(1_500);
    expect(livePositioned.cash).toBe(500);
    expect(livePositioned.position?.margin).toBe(500);
    expect(livePositioned.totalScore).toBe(2_500);
    expect(livePositioned.roundPnl).toBe(0);

    // Negative DELTA (-1,800): drains 1,500 vaultScore first, then 300 from free cash (500 -> 200), keeping margin=500 untouched
    const posDownResp = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        canonicalId: onlineCid,
        mode: 'DELTA',
        amount: -1_800,
        reason: '扣回误发',
      }),
    });
    expect(posDownResp.status).toBe(200);
    const posDownJson = await posDownResp.json();
    expect(posDownJson.data).toMatchObject({
      previousBalance: 2_500,
      delta: -1_800,
      syncedLiveTrader: true,
      wallet: {
        canonicalId: onlineCid,
        balance: 700,
        liveTotalScore: 700,
      },
    });
    expect(livePositioned.vaultScore).toBe(0);
    expect(livePositioned.cash).toBe(200);
    expect(livePositioned.tableBuyIn).toBe(700);
    expect(livePositioned.position?.margin).toBe(500);
    expect(livePositioned.totalScore).toBe(700);
    expect(livePositioned.roundPnl).toBe(0);

    // Negative SET 0 while holding margin=500 & free cash=200: drains free cash to 0, NEVER breaks open position margin!
    const posZeroResp = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        canonicalId: onlineCid,
        mode: 'SET',
        amount: 0,
        reason: '清零测试',
      }),
    });
    expect(posZeroResp.status).toBe(200);
    expect(livePositioned.vaultScore).toBe(0);
    expect(livePositioned.cash).toBe(0);
    expect(livePositioned.position?.margin).toBe(500);
    expect(livePositioned.tableBuyIn).toBe(500);

    // 7. Live online flat trader: SET 0 -> DELTA +1,400 -> settles cleanly at 1,400!
    const flatZeroResp = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canonicalId: flatCid, mode: 'SET', amount: 0 }),
    });
    expect(flatZeroResp.status).toBe(200);
    const flatTrader = server.session.getTrader(flatCid)!;
    expect(flatTrader.cash).toBe(0);
    expect(flatTrader.vaultScore).toBe(0);
    expect(flatTrader.tableBuyIn).toBe(0);
    expect(flatTrader.totalScore).toBe(0);

    const flatBoostResp = await fetch(`${baseUrl}/api/host/wallets/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canonicalId: flatCid, mode: 'DELTA', amount: 1_400 }),
    });
    expect(flatBoostResp.status).toBe(200);
    expect(flatTrader.cash).toBe(1_000);
    expect(flatTrader.tableBuyIn).toBe(1_000);
    expect(flatTrader.vaultScore).toBe(400);
    expect(flatTrader.totalScore).toBe(1_400);
    expect(flatTrader.roundPnl).toBe(0);

    // Settle the round and confirm the adjusted permanent balance persists intact!
    server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' });
    const afterSettle = await fetch(`${baseUrl}/api/host/wallets?q=${flatUid}`).then((r) =>
      r.json()
    );
    expect(afterSettle.data.wallets[0].balance).toBe(1_400);
  });

  it('delivers gzipped Proto3 raw_push_frame chat to /ws/stage in < 80ms without waiting for 250ms tick, deduplicates identical DOM/Fiber msg_id, and supports ws hook heartbeats', async () => {
    const { baseUrl, wsBase, server } = await bootServer(false);
    server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' });

    // Local Proto3 encoder helpers for synthetic gzipped Douyin PushFrame
    const encVarint = (val: number | bigint): Buffer => {
      let n = BigInt.asUintN(64, typeof val === 'bigint' ? val : BigInt(val));
      const out: number[] = [];
      do {
        let byte = Number(n & 0x7fn);
        n >>= 7n;
        if (n !== 0n) byte |= 0x80;
        out.push(byte);
      } while (n !== 0n);
      return Buffer.from(out);
    };
    const fVar = (num: number, val: number | bigint) =>
      Buffer.concat([encVarint((BigInt(num) << 3n) | 0n), encVarint(val)]);
    const fBytes = (num: number, buf: Buffer) =>
      Buffer.concat([encVarint((BigInt(num) << 3n) | 2n), encVarint(buf.length), buf]);
    const fStr = (num: number, str: string) => fBytes(num, Buffer.from(str, 'utf8'));

    // Connect /ws/stage and consume initial hydration snapshot (note: autoStartLoop=false -> NO 250ms tick loop!)
    const stageWs = new WebSocket(`${wsBase}/ws/stage`);
    sockets.push(stageWs);
    const initialSnap = waitForMessage<ServerToClientMessage>(
      stageWs,
      (m) => m.type === 'state:snapshot'
    );
    await waitForOpen(stageWs);
    await initialSnap;

    // 1. Verify /api/bridge/userscript.user.js alias returns 200 OK
    const aliasResp = await fetch(`${baseUrl}/api/bridge/userscript.user.js`);
    expect(aliasResp.status).toBe(200);
    expect(aliasResp.headers.get('content-type')).toContain('text/javascript');

    // 2. Verify ws+fiber heartbeat marks bridge CONNECTED even with dom_observers=0
    const hbResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message_type: 'heartbeat',
        room_id: '123456789012',
        dom_observers: 0,
        hook_mode: 'ws+fiber',
        script_version: '2.3.0',
      }),
    }).then((r) => r.json());
    expect(hbResp.ok).toBe(true);
    expect(server.getBridgeStatus().state).toBe('CONNECTED');
    expect(server.getBridgeStatus().hookMode).toBe('ws+fiber');
    expect(server.getBridgeStatus().verifiedLiveFrame).toBe(true);

    // 3. Build a real gzip-compressed Proto3 PushFrame with WebcastChatMessage ("1")
    const uidBig = 7458888888888881239n;
    const msgIdBig = 7551111111111112233n;
    const roomIdBig = 123456789012n;

    const userBuf = Buffer.concat([
      fVar(1, uidBig),
      fStr(3, '零延迟直抓侠'),
      fBytes(22, fVar(3, 1)), // followStatus = 1
      fStr(46, 'MS4wLjABAAAA_zero_latency_user'),
    ]);
    const chatBuf = Buffer.concat([
      fBytes(1, Buffer.concat([fStr(1, 'WebcastChatMessage'), fVar(2, msgIdBig), fVar(3, roomIdBig)])),
      fBytes(2, userBuf),
      fStr(3, '1'),
    ]);
    const responseBuf = fBytes(
      1,
      Buffer.concat([fStr(1, 'WebcastChatMessage'), fBytes(2, chatBuf), fVar(3, msgIdBig)])
    );
    const pushFrameBuf = Buffer.concat([
      fBytes(5, Buffer.concat([fStr(1, 'compress_type'), fStr(2, 'gzip')])),
      fStr(7, 'msg'),
      fBytes(8, zlib.gzipSync(responseBuf)),
    ]);

    // Wait for immediate state:snapshot showing the new BULL trader (WITHOUT any stepTick!)
    const tStart = performance.now();
    const immediateSnapPromise = waitForMessage<ServerToClientMessage>(
      stageWs,
      (m) =>
        m.type === 'state:snapshot' &&
        m.payload.traders.some((t) => t.nickname === '零延迟直抓侠' && t.zone === 'BULL'),
      1500
    );
    const effectPromise = waitForMessage<ServerToClientMessage>(
      stageWs,
      (m) => m.type === 'stage:effect' && m.payload.type === 'BIG_ORDER',
      1500
    );

    const pushResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            message_type: 'raw_push_frame',
            payload_b64: pushFrameBuf.toString('base64'),
            room_id: '123456789012',
            timestamp: Date.now(),
          },
        ],
      }),
    }).then((r) => r.json());

    const [snapFrame, fxFrame] = await Promise.all([immediateSnapPromise, effectPromise]);
    const latencyMs = performance.now() - tStart;

    expect(pushResp.ok).toBe(true);
    expect(pushResp.data.received).toBe(1);
    expect(pushResp.data.accepted).toBe(1);
    expect(pushResp.data.wsTapEvents).toBe(1);
    expect(latencyMs).toBeLessThan(80);
    expect(fxFrame.type).toBe('stage:effect');
    expect(snapFrame.type).toBe('state:snapshot');
    if (snapFrame.type === 'state:snapshot') {
      expect(snapFrame.payload.bridge.wsTapEvents).toBe(1);
      expect(typeof snapFrame.payload.bridge.lastIngestProcMs).toBe('number');
    }

    const traderAfterWs = server.session.getTrader(uidBig.toString())!;
    expect(traderAfterWs.zone).toBe('BULL');
    const marginAfterWs = traderAfterWs.position?.margin;
    expect(marginAfterWs).toBe(500);

    // 4. Duplicate DOM/Fiber JSON event with the EXACT same msg_id MUST be 100% deduplicated (accepted === 0, zero double-trade!)
    const dupResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            message_type: 'text',
            msg_id: msgIdBig.toString(),
            room_id: '123456789012',
            numericUid: uidBig.toString(),
            user_nickName: '零延迟直抓侠',
            followStatus: 1,
            content: '1',
          },
        ],
      }),
    }).then((r) => r.json());

    expect(dupResp.ok).toBe(true);
    expect(dupResp.data.received).toBe(1);
    expect(dupResp.data.accepted).toBe(0);
    // Trader margin MUST still be 500 (NOT doubled to 1,000!)
    expect(server.session.getTrader(uidBig.toString())?.position?.margin).toBe(500);

    // 5. Cross-source GIFT dedup: WS-tap WebcastGiftMessage followed by identical Fiber JSON gift -> zero double-credit!
    const giftUidBig = 7458888888888885555n;
    const giftMsgIdBig = 7551111111111115555n;
    const giftUserBuf = Buffer.concat([
      fVar(1, giftUidBig),
      fStr(3, '直抓送礼哥'),
      fBytes(22, fVar(3, 1)),
    ]);
    const giftStructBuf = Buffer.concat([
      fVar(5, 5655n),
      fVar(12, 52),
      fStr(16, '甜甜圈'),
    ]);
    const giftMsgBuf = Buffer.concat([
      fBytes(1, Buffer.concat([fStr(1, 'WebcastGiftMessage'), fVar(2, giftMsgIdBig), fVar(3, roomIdBig)])),
      fVar(2, 5655n),
      fVar(5, 1),
      fBytes(7, giftUserBuf),
      fVar(9, 1),
      fVar(11, 99123456789n),
      fBytes(15, giftStructBuf),
    ]);
    const giftPushFrameBuf = Buffer.concat([
      fBytes(5, Buffer.concat([fStr(1, 'compress_type'), fStr(2, 'gzip')])),
      fStr(7, 'msg'),
      fBytes(
        8,
        zlib.gzipSync(
          fBytes(
            1,
            Buffer.concat([
              fStr(1, 'WebcastGiftMessage'),
              fBytes(2, giftMsgBuf),
              fVar(3, giftMsgIdBig),
            ])
          )
        )
      ),
    ]);

    const giftWsResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            message_type: 'raw_push_frame',
            payload_b64: giftPushFrameBuf.toString('base64'),
            room_id: '123456789012',
          },
        ],
      }),
    }).then((r) => r.json());
    expect(giftWsResp.data.accepted).toBe(1);
    const bonusAfterWsGift = server.session.getTrader(giftUidBig.toString())?.giftBonusThisRound;
    expect(bonusAfterWsGift).toBeGreaterThan(0);

    // Delayed Fiber JSON gift with same msg_id + group_id -> suppressed (0)!
    const giftFiberDup = await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            message_type: 'gift',
            msg_id: giftMsgIdBig.toString(),
            room_id: '123456789012',
            numericUid: giftUidBig.toString(),
            user_nickName: '直抓送礼哥',
            gift_id: '5655',
            gift_name: '甜甜圈',
            gift_diamond_count: 52,
            gift_combo_count: 1,
            gift_group_id: '99123456789',
            gift_repeat_end: true,
          },
        ],
      }),
    }).then((r) => r.json());
    expect(giftFiberDup.data.accepted).toBe(0);

    // Also duplicate normalized LiveEvent GIFT with same msgId -> deduplicated by cross-source LRU!
    const giftNormDup = await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'GIFT',
        msgId: giftMsgIdBig.toString(),
        source: 'dyhub',
        roomId: '123456789012',
        timestamp: Date.now(),
        user: {
          userId: giftUidBig.toString(),
          numericUid: giftUidBig.toString(),
          nickname: '直抓送礼哥',
          followStatus: 1,
        },
        giftId: '5655',
        giftName: '甜甜圈',
        count: 1,
        groupCount: 1,
        diamondCount: 52,
        totalDiamonds: 52,
      }),
    }).then((r) => r.json());
    expect(giftNormDup.data.accepted).toBe(0);
    expect(server.session.getTrader(giftUidBig.toString())?.giftBonusThisRound).toBe(
      bonusAfterWsGift
    );

    // 6. Also verify trailing 30ms coalesce delivers final state on rapid burst within 30ms
    const burstSnapPromise = waitForMessage<ServerToClientMessage>(
      stageWs,
      (m) =>
        m.type === 'state:snapshot' &&
        m.payload.traders.some((t) => t.nickname === '连发尾部选手' && t.zone === 'BEAR'),
      1500
    );
    await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message_type: 'text',
        msg_id: '7551111111111112299',
        numericUid: '7458888888888889999',
        user_nickName: '连发尾部选手',
        followStatus: 1,
        content: '2',
      }),
    });
    const burstSnap = await burstSnapPromise;
    expect(burstSnap.type).toBe('state:snapshot');
  });

  it('supports GET /api/bridge/cdp/config, POST /api/bridge/connect (cdp-direct validation + 0ms WS broadcast + cross-source dedup), and POST /api/bridge/disconnect cleanup', async () => {
    const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-wshttp-cdp-'));
    let mockCdpClient: WebSocket | null = null;
    const mockCdpCommands: Array<{ id: number; method: string; params: Record<string, unknown> }> =
      [];
    let cleanupCalls = 0;

    const mockCdpWss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => mockCdpWss.once('listening', () => resolve()));
    const cdpAddr = mockCdpWss.address();
    if (!cdpAddr || typeof cdpAddr === 'string') {
      throw new Error('Failed to bind mock CDP server');
    }
    const mockCdpUrl = `ws://127.0.0.1:${cdpAddr.port}/devtools/page/test-1`;

    mockCdpWss.on('connection', (ws) => {
      mockCdpClient = ws;
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        mockCdpCommands.push({ id: msg.id, method: msg.method, params: msg.params ?? {} });
        if (msg.method === 'Runtime.evaluate') {
          ws.send(
            JSON.stringify({
              id: msg.id,
              result: {
                result: {
                  type: 'object',
                  value: {
                    href: 'https://live.douyin.com/123456789012',
                    title: 'Live Room',
                    bodyText: '欢迎',
                    hasVerifyOverlay: false,
                    hasLoginModal: false,
                  },
                },
              },
            })
          );
          return;
        }
        ws.send(JSON.stringify({ id: msg.id, result: {} }));
      });
    });

    try {
      const server = createLiveStockServer({
        port: 0,
        host: '127.0.0.1',
        dbPath: ':memory:',
        autoStartLoop: false,
        simulatorConfig: { enabled: false },
        dataDir: tmpDataDir,
        disableAutoStartCdp: true,
        cdpChromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        cdpConnectorFactory: async () => ({
          wsUrl: mockCdpUrl,
          cleanup: () => {
            cleanupCalls += 1;
          },
        }),
      });
      servers.push(server);
      const { port } = await server.start();
      const baseUrl = `http://127.0.0.1:${port}`;
      const wsBase = `ws://127.0.0.1:${port}`;
      server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' });

      // 1. GET /api/bridge/cdp/config returns default empty config + chrome availability
      const initialCfg = await fetch(`${baseUrl}/api/bridge/cdp/config`).then((r) => r.json());
      expect(initialCfg.ok).toBe(true);
      expect(initialCfg.data).toEqual({
        roomId: '',
        autoStart: false,
        chromeAvailable: true,
        chromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      });

      // 2. POST /api/bridge/connect rejects invalid roomId (URL injection / traversal / spaces) with 400
      for (const badRoomId of ['../etc/passwd', 'http://evil.com', '570387 118581', '']) {
        const badResp = await fetch(`${baseUrl}/api/bridge/connect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ adapter: 'cdp-direct', roomId: badRoomId, headless: true }),
        });
        expect(badResp.status).toBe(400);
        const badJson = await badResp.json();
        expect(badJson.ok).toBe(false);
      }

      // 3. Connect /ws/stage to observe 0ms immediate broadcast (autoStartLoop=false!)
      const stageWs = new WebSocket(`${wsBase}/ws/stage`);
      sockets.push(stageWs);
      const initialStageSnap = waitForMessage<ServerToClientMessage>(
        stageWs,
        (m) => m.type === 'state:snapshot'
      );
      await waitForOpen(stageWs);
      await initialStageSnap;

      // 4. POST /api/bridge/connect succeeds with valid roomId and persists config
      const connectResp = await fetch(`${baseUrl}/api/bridge/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          adapter: 'cdp-direct',
          roomId: '123456789012',
          headless: true,
          autoStart: true,
        }),
      });
      expect(connectResp.status).toBe(200);
      const connectJson = await connectResp.json();
      expect(connectJson.ok).toBe(true);
      expect(connectJson.data.adapter).toBe('cdp-direct');
      expect(connectJson.data.roomId).toBe('123456789012');
      expect(connectJson.data.cdpMode).toBe('headless');
      expect(connectJson.data.autoStart).toBe(true);
      expect(connectJson.data.hookMode).toBe('cdp-ws');

      // Persisted config now reflects saved roomId + autoStart
      const savedCfg = await fetch(`${baseUrl}/api/bridge/cdp/config`).then((r) => r.json());
      expect(savedCfg.ok).toBe(true);
      expect(savedCfg.data.roomId).toBe('123456789012');
      expect(savedCfg.data.autoStart).toBe(true);

      // Verify Network.setBlockedURLs preceded Page.navigate
      const methods = mockCdpCommands.map((c) => c.method);
      expect(methods.indexOf('Network.setBlockedURLs')).toBeGreaterThanOrEqual(0);
      expect(methods.indexOf('Page.navigate')).toBeGreaterThan(
        methods.indexOf('Network.setBlockedURLs')
      );
      expect(mockCdpClient).not.toBeNull();

      // 5. Simulate blocked FLV media request + real gzipped Proto3 WebcastChatMessage ("1")
      mockCdpClient!.send(
        JSON.stringify({
          method: 'Network.loadingFailed',
          params: { requestId: 'flv-req-1', blockedReason: 'inspector' },
        })
      );
      mockCdpClient!.send(
        JSON.stringify({
          method: 'Network.webSocketCreated',
          params: {
            requestId: 'douyin-ws-live',
            url: 'wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/?room_id=123456789012',
          },
        })
      );

      const encVarint = (val: number | bigint): Buffer => {
        let n = BigInt.asUintN(64, typeof val === 'bigint' ? val : BigInt(val));
        const out: number[] = [];
        do {
          let byte = Number(n & 0x7fn);
          n >>= 7n;
          if (n !== 0n) byte |= 0x80;
          out.push(byte);
        } while (n !== 0n);
        return Buffer.from(out);
      };
      const fVar = (num: number, val: number | bigint) =>
        Buffer.concat([encVarint((BigInt(num) << 3n) | 0n), encVarint(val)]);
      const fBytes = (num: number, buf: Buffer) =>
        Buffer.concat([encVarint((BigInt(num) << 3n) | 2n), encVarint(buf.length), buf]);
      const fStr = (num: number, str: string) => fBytes(num, Buffer.from(str, 'utf8'));

      const uidBig = 7457777777777771234n;
      const msgIdBig = 7557777777777771234n;
      const roomIdBig = 123456789012n;

      const userBuf = Buffer.concat([
        fVar(1, uidBig),
        fStr(3, '无视频极速牛散'),
        fBytes(22, fVar(3, 1)),
        fStr(46, 'MS4wLjABAAAA_cdp_ws_trader'),
      ]);
      const chatBuf = Buffer.concat([
        fBytes(
          1,
          Buffer.concat([fStr(1, 'WebcastChatMessage'), fVar(2, msgIdBig), fVar(3, roomIdBig)])
        ),
        fBytes(2, userBuf),
        fStr(3, '1'),
      ]);
      const responseBuf = fBytes(
        1,
        Buffer.concat([fStr(1, 'WebcastChatMessage'), fBytes(2, chatBuf), fVar(3, msgIdBig)])
      );
      const pushFrameBuf = Buffer.concat([
        fBytes(5, Buffer.concat([fStr(1, 'compress_type'), fStr(2, 'gzip')])),
        fStr(7, 'msg'),
        fBytes(8, zlib.gzipSync(responseBuf)),
      ]);

      const tStart = performance.now();
      const immediateSnapPromise = waitForMessage<ServerToClientMessage>(
        stageWs,
        (m) =>
          m.type === 'state:snapshot' &&
          m.payload.traders.some((t) => t.nickname === '无视频极速牛散' && t.zone === 'BULL'),
        1500
      );

      mockCdpClient!.send(
        JSON.stringify({
          method: 'Network.webSocketFrameReceived',
          params: {
            requestId: 'douyin-ws-live',
            response: { opcode: 2, payloadData: pushFrameBuf.toString('base64') },
          },
        })
      );

      const snapMsg = await immediateSnapPromise;
      const latencyMs = performance.now() - tStart;
      expect(latencyMs).toBeLessThan(80);
      expect(snapMsg.type).toBe('state:snapshot');

      const statusResp = await fetch(`${baseUrl}/api/bridge/status`).then((r) => r.json());
      expect(statusResp.ok).toBe(true);
      expect(statusResp.data.adapter).toBe('cdp-direct');
      expect(statusResp.data.state).toBe('CONNECTED');
      expect(statusResp.data.verifiedLiveFrame).toBe(true);
      expect(statusResp.data.blockedMediaCount).toBe(1);
      expect(statusResp.data.wsRawFrames).toBe(1);
      expect(statusResp.data.wsTapEvents).toBe(1);
      expect(statusResp.data.cdpMode).toBe('headless');
      expect(statusResp.data.needsVerification).toBe(false);
      expect(typeof statusResp.data.lastIngestProcMs).toBe('number');

      // Cross-source deduplication: identical msg_id arriving via HTTP browser-ingest is suppressed!
      const dupResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message_type: 'text',
          msg_id: msgIdBig.toString(),
          numericUid: uidBig.toString(),
          user_nickName: '无视频极速牛散',
          followStatus: 1,
          content: '1',
        }),
      }).then((r) => r.json());
      expect(dupResp.ok).toBe(true);
      expect(dupResp.data.accepted).toBe(0);
      expect(server.getBridgeStatus().adapter).toBe('cdp-direct');

      // 6. POST /api/bridge/disconnect stops collector cleanly and releases Chrome process handle
      const discResp = await fetch(`${baseUrl}/api/bridge/disconnect`, {
        method: 'POST',
      });
      expect(discResp.status).toBe(200);
      const discJson = await discResp.json();
      expect(discJson.ok).toBe(true);
      expect(discJson.data.state).toBe('DISCONNECTED');
      expect(cleanupCalls).toBe(1);

      // 7. Reconnect then switch to simulator -> stops CDP collector cleanly
      const reconnectResp = await fetch(`${baseUrl}/api/bridge/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          adapter: 'cdp-direct',
          roomId: '123456789012',
          headless: false,
          autoStart: true,
        }),
      });
      expect(reconnectResp.status).toBe(200);
      expect((await reconnectResp.json()).data.cdpMode).toBe('visible');

      const switchResp = await fetch(`${baseUrl}/api/bridge/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adapter: 'simulator' }),
      });
      expect(switchResp.status).toBe(200);
      expect(cleanupCalls).toBe(2);
      expect(server.getBridgeStatus().adapter).toBe('simulator');

      // 8. Auto-start on server boot when disableAutoStartCdp=false + server.close() cleanup
      const autoStartServer = createLiveStockServer({
        port: 0,
        host: '127.0.0.1',
        dbPath: ':memory:',
        autoStartLoop: false,
        simulatorConfig: { enabled: false },
        dataDir: tmpDataDir,
        disableAutoStartCdp: false,
        cdpChromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        cdpConnectorFactory: async () => ({
          wsUrl: mockCdpUrl,
          cleanup: () => {
            cleanupCalls += 1;
          },
        }),
      });
      servers.push(autoStartServer);
      await autoStartServer.start();

      // Wait briefly for async boot auto-start to launch collector
      const waitDeadline = Date.now() + 2000;
      while (
        Date.now() < waitDeadline &&
        autoStartServer.getBridgeStatus().adapter !== 'cdp-direct'
      ) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(autoStartServer.getBridgeStatus().adapter).toBe('cdp-direct');
      expect(autoStartServer.getBridgeStatus().roomId).toBe('123456789012');
      expect(autoStartServer.getBridgeStatus().autoStart).toBe(true);

      // Closing server MUST stop active CDP collector cleanly (cleanupCalls increments to 3)
      await autoStartServer.close();
      expect(cleanupCalls).toBe(3);
    } finally {
      for (const client of mockCdpWss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => mockCdpWss.close(() => resolve()));
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  });
});
