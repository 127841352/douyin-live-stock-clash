import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { threadId as mainThreadId } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { scanBgmDirectory } from './bgmCatalog.js';
import { CareerRepository } from './careerRepository.js';
import {
  GiftComboTracker,
  MAX_INGEST_BATCH,
  extractBrowserIngestHeartbeats,
  parseHttpIngestBody,
  safeJsonParse,
} from './dycastIngress.js';
import { MultiCoreWorkerPool, computeDefaultWorkerCount } from './workerPool.js';
import {
  createLiveStockServer,
  type LiveStockServerInstance,
  type PerfTelemetrySnapshot,
} from './wsAndHttp.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_BGM_DIR = path.resolve(__dirname, '../../bgm');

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

describe('MultiCoreWorkerPool, Off-Thread Compute, /api/perf & 1,000-Trader Tick Benchmark', () => {
  const pools: MultiCoreWorkerPool[] = [];
  const servers: LiveStockServerInstance[] = [];
  const sockets: WebSocket[] = [];
  const tempDirs: string[] = [];

  function trackPool(pool: MultiCoreWorkerPool): MultiCoreWorkerPool {
    pools.push(pool);
    return pool;
  }

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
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
    for (const pool of pools.splice(0)) {
      await pool.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('executes parallel CPU-bound work across >= 2 distinct non-main OS worker threads and shuts down cleanly', async () => {
    expect(computeDefaultWorkerCount(10)).toBe(4);
    expect(computeDefaultWorkerCount(4)).toBe(2);
    expect(computeDefaultWorkerCount(2)).toBe(2);

    const pool = trackPool(new MultiCoreWorkerPool({ workerCount: 3 }));
    const ready = await pool.waitUntilReady(8_000, true);
    expect(ready).toBe(true);

    const preStats = pool.getStats();
    expect(preStats.cpuCores).toBe(os.availableParallelism());
    expect(preStats.workerCount).toBe(3);
    expect(preStats.activeWorkers).toBe(3);
    expect(preStats.degradedInline).toBe(false);
    expect(new Set(preStats.threadIds).size).toBe(3);

    // Fan out 6 heavy SHA-256 chunks concurrently across 3 OS threads via mapParallel
    const inputs = Array.from({ length: 18 }, (_, i) => `livestock-mcore-item-${i}`);
    const results = await pool.mapParallel(
      inputs,
      'BENCH_HASH',
      (chunk) => ({ items: chunk, rounds: 1_500 }),
      { chunkCount: 6 }
    );

    expect(results).toHaveLength(6);
    const executedThreadIds = new Set(results.map((r) => r.threadId));
    expect(executedThreadIds.has(mainThreadId)).toBe(false);
    expect(executedThreadIds.size).toBeGreaterThanOrEqual(2);

    // Verify exact SHA-256 digest correctness against main-thread crypto
    let expectedFirst = inputs[0];
    for (let r = 0; r < 1_500; r++) {
      expectedFirst = crypto.createHash('sha256').update(expectedFirst).digest('hex');
    }
    expect(results[0].result.hashes[0]).toBe(expectedFirst);
    expect(results.every((r) => r.inline === false)).toBe(true);

    // Also verify STRESS_SIM runs cleanly off-thread
    const simMeta = await pool.runWithMeta('STRESS_SIM', { traders: 500, ticks: 20, seed: 42 });
    expect(simMeta.inline).toBe(false);
    expect(simMeta.threadId).not.toBe(mainThreadId);
    expect(simMeta.result.processedOps).toBe(10_000);

    const postStats = pool.getStats();
    expect(postStats.completedTasks).toBeGreaterThanOrEqual(7);
    expect(postStats.failedTasks).toBe(0);
    expect(postStats.avgTaskMs).toBeGreaterThanOrEqual(0);
    expect(postStats.p95TaskMs).toBeGreaterThanOrEqual(0);
    expect(postStats.busyWorkers).toBe(0);
    expect(postStats.queuedTasks).toBe(0);

    // Clean close leaves zero active workers / queued tasks
    await pool.close();
    const closedStats = pool.getStats();
    expect(closedStats.activeWorkers).toBe(0);
    expect(closedStats.busyWorkers).toBe(0);
    expect(closedStats.queuedTasks).toBe(0);
  });

  it('PARSE_INGEST_BATCH produces 100% identical sanitized LiveEvent & heartbeat output to inline parseHttpIngestBody', async () => {
    const pool = trackPool(new MultiCoreWorkerPool({ workerCount: 2 }));
    expect(await pool.waitUntilReady(8_000, true)).toBe(true);

    const fixedNow = 1_735_000_000_000;
    const rawBatch: unknown[] = [
      {
        message_type: 'heartbeat',
        room_id: '74500112233',
        dom_observers: 2,
        hook_mode: 'hybrid',
        script_version: '2.1.0',
        timestamp: fixedNow,
      },
      // Malformed / rejected events (must be dropped identically)
      { type: 'CHAT', user: null, content: 123 },
      { type: 'CHAT', user: { userId: 999, nickname: 'bad' }, content: '1' },
      {
        message_type: 'join',
        msg_id: 'non_enter_skip',
        user_id: '7310000000000000900',
        user_nickName: '房管变更',
        enterAction: 7,
      },
      // Valid browser-ingest events & normalized LiveEvents
      ...Array.from({ length: 24 }, (_, idx) => {
        if (idx % 3 === 0) {
          return {
            message_type: 'text',
            msg_id: `br_chat_${idx}`,
            room_id: '74500112233',
            numericUid: `731500000000000${String(idx).padStart(4, '0')}`,
            secUid: `MS4wLjABAAAA_worker_${idx}`,
            user_nickName: `  多核盘手${idx}  `,
            user_avatar: idx % 6 === 0 ? 'javascript:alert(1)' : 'https://example.com/avatar.png',
            followStatus: 1,
            fansClubLevel: 6,
            fansClubStatus: 1,
            payGrade: 12,
            content: idx % 2 === 0 ? '1' : '2',
          };
        }
        if (idx % 3 === 1) {
          return {
            type: 'CHAT',
            msgId: `norm_chat_${idx}`,
            source: 'dyhub',
            roomId: '74500112233',
            timestamp: fixedNow + idx,
            user: {
              userId: `731600000000000${String(idx).padStart(4, '0')}`,
              numericUid: `731600000000000${String(idx).padStart(4, '0')}`,
              nickname: `通道用户${idx}`,
              avatarUrl: 'file:///etc/passwd',
              followStatus: 1,
              fansClubLevel: 3,
              fansClubStatus: 1,
            },
            content: '冲啊 666',
          };
        }
        return {
          message_type: 'like',
          msg_id: `br_like_${idx}`,
          room_id: '74500112233',
          user_id: `731700000000000${String(idx).padStart(4, '0')}`,
          user_nickName: `点赞哥${idx}`,
          message_describe: '为主播点赞了(12)',
        };
      }),
    ];

    const expectedEvents = parseHttpIngestBody(rawBatch, new GiftComboTracker(), fixedNow);
    const expectedHeartbeats = extractBrowserIngestHeartbeats(rawBatch, fixedNow);

    const workerRes = await pool.runWithMeta('PARSE_INGEST_BATCH', {
      body: rawBatch,
      now: fixedNow,
    });
    expect(workerRes.inline).toBe(false);
    expect(workerRes.threadId).not.toBe(mainThreadId);
    expect(workerRes.result.ok).toBe(true);
    expect(workerRes.result.heartbeats).toEqual(expectedHeartbeats);
    expect(workerRes.result.events).toEqual(expectedEvents);

    // Also verify rawJson mode (with 64-bit integer safeJsonParse parity) + MAX_INGEST_BATCH guardrail off-thread
    const rawJsonStr = JSON.stringify({ events: rawBatch });
    const expectedFromSafeJson = parseHttpIngestBody(
      safeJsonParse(rawJsonStr),
      new GiftComboTracker(),
      fixedNow
    );
    const rawJsonRes = await pool.run('PARSE_INGEST_BATCH', {
      rawJson: rawJsonStr,
      now: fixedNow,
    });
    expect(rawJsonRes.ok).toBe(true);
    expect(rawJsonRes.events).toHaveLength(expectedFromSafeJson.length);
    // Normalize auto-generated msgId sequence suffix when comparing rawJson parity
    const stripAutoMsgId = (list: typeof expectedFromSafeJson) =>
      list.map((ev) => ({
        ...ev,
        msgId: ev.msgId.startsWith('ingest_') ? 'ingest_auto' : ev.msgId,
      }));
    expect(stripAutoMsgId(rawJsonRes.events)).toEqual(stripAutoMsgId(expectedFromSafeJson));

    const overBatch = Array.from({ length: MAX_INGEST_BATCH + 5 }, (_, i) => ({
      message_type: 'text',
      msg_id: `over_${i}`,
      user_id: `731800000000000${String(i).padStart(4, '0')}`,
      content: '666',
    }));
    const overRes = await pool.run('PARSE_INGEST_BATCH', { body: overBatch, now: fixedNow });
    expect(overRes.ok).toBe(false);
    expect(overRes.statusCode).toBe(400);
  });

  it('SCAN_BGM_DIR and SQLITE_WAL_CHECKPOINT execute cleanly off-thread on real files', async () => {
    const pool = trackPool(new MultiCoreWorkerPool({ workerCount: 2 }));
    expect(await pool.waitUntilReady(8_000, true)).toBe(true);

    // 1. Off-thread scan of temp BGM dir with mood subfolders
    const bgmDir = makeTempDir('livestock-mcore-bgm-');
    fs.mkdirSync(path.join(bgmDir, 'bull'), { recursive: true });
    fs.mkdirSync(path.join(bgmDir, 'bear'), { recursive: true });
    fs.writeFileSync(path.join(bgmDir, 'bull', 'rally.mp3'), Buffer.from('ID3-bull'));
    fs.writeFileSync(path.join(bgmDir, 'bear', 'crash.mp3'), Buffer.from('ID3-bear'));
    fs.writeFileSync(path.join(bgmDir, 'ignore.txt'), 'not audio');

    const fixedNow = 1_735_000_000_500;
    const inlineCatalog = scanBgmDirectory(bgmDir, { now: fixedNow });
    const workerCatalog = await pool.runWithMeta('SCAN_BGM_DIR', {
      bgmDir,
      now: fixedNow,
    });

    expect(workerCatalog.inline).toBe(false);
    expect(workerCatalog.threadId).not.toBe(mainThreadId);
    expect(workerCatalog.result.tracks).toEqual(inlineCatalog.tracks);
    expect(workerCatalog.result.tracks).toHaveLength(2);

    // Also scan the real repo /bgm directory if present
    if (fs.existsSync(REPO_BGM_DIR)) {
      const repoInline = scanBgmDirectory(REPO_BGM_DIR, { now: fixedNow });
      const repoWorker = await pool.run('SCAN_BGM_DIR', {
        bgmDir: REPO_BGM_DIR,
        now: fixedNow,
      });
      expect(repoWorker.tracks).toEqual(repoInline.tracks);
    }

    // 2. Off-thread SQLite WAL PASSIVE checkpoint against a real temp WAL database
    const dbDir = makeTempDir('livestock-mcore-db-');
    const dbPath = path.join(dbDir, 'test.db');
    const repo = new CareerRepository(dbPath);
    try {
      for (let i = 0; i < 5; i++) {
        repo.getOrCreateProfile(
          `731999900000000000${i}`,
          `WAL测试盘手${i}`,
          undefined,
          fixedNow + i,
          false
        );
      }
      repo.flushDirtyWallets();

      const walMeta = await pool.runWithMeta('SQLITE_WAL_CHECKPOINT', {
        dbPath,
        mode: 'PASSIVE',
      });
      expect(walMeta.inline).toBe(false);
      expect(walMeta.threadId).not.toBe(mainThreadId);
      expect(walMeta.result.skipped).toBe(false);
      expect(walMeta.result.mode).toBe('PASSIVE');
      expect(walMeta.result.busy).toBe(0);

      // `:memory:` DB is safely skipped without error
      const memRes = await pool.run('SQLITE_WAL_CHECKPOINT', { dbPath: ':memory:' });
      expect(memRes.skipped).toBe(true);
    } finally {
      repo.close();
    }
  });

  it('gracefully degrades to inline execution when worker spawn fails or workerCount=0', async () => {
    // 1. Disabled mode (`workerCount: 0`)
    const disabledPool = trackPool(new MultiCoreWorkerPool({ workerCount: 0 }));
    expect(disabledPool.isActive()).toBe(false);
    const disabledMeta = await disabledPool.runWithMeta('BENCH_HASH', {
      items: ['alpha'],
      rounds: 5,
    });
    expect(disabledMeta.inline).toBe(true);
    expect(disabledMeta.threadId).toBe(mainThreadId);
    expect(disabledPool.getStats().inlineFallbacks).toBe(1);

    // 2. Invalid worker URL -> automatic degradedInline fallback (never crashes!)
    const brokenPool = trackPool(
      new MultiCoreWorkerPool({
        workerCount: 2,
        workerScriptUrl: new URL('./workers/__nonexistent_worker__.js', import.meta.url),
      })
    );
    const ready = await brokenPool.waitUntilReady(3_000, false);
    expect(ready).toBe(false);
    expect(brokenPool.getStats().degradedInline).toBe(true);

    const fallbackMeta = await brokenPool.runWithMeta('BENCH_HASH', {
      items: ['beta'],
      rounds: 5,
    });
    expect(fallbackMeta.inline).toBe(true);
    expect(fallbackMeta.result.count).toBe(1);
    expect(brokenPool.getStats().inlineFallbacks).toBe(1);
  });

  it('wires MultiCoreWorkerPool into createLiveStockServer, offloads >=16 ingest bursts, caches snapshots, and serves GET /api/perf', async () => {
    const server = createLiveStockServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      autoStartLoop: false,
      enableWorkers: true,
      workerCount: 2,
      simulatorConfig: { enabled: false },
    });
    servers.push(server);
    const { port } = await server.start();
    expect(await server.workerPool.waitUntilReady(8_000, true)).toBe(true);
    const baseUrl = `http://127.0.0.1:${port}`;

    server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' });

    // Send a 24-event burst -> offloaded to OS worker thread!
    const burst = Array.from({ length: 24 }, (_, idx) => ({
      message_type: 'text',
      msg_id: `mcore_http_${idx}`,
      numericUid: `732100000000000${String(idx).padStart(4, '0')}`,
      user_nickName: `并发观众${idx}`,
      followStatus: 1,
      content: idx % 2 === 0 ? '1' : '2',
    }));

    const beforeCompleted = server.workerPool.getStats().completedTasks;
    const ingestResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(burst),
    });
    expect(ingestResp.status).toBe(200);
    const ingestJson = (await ingestResp.json()) as {
      ok: boolean;
      data: { received: number; accepted: number; heartbeats: number };
    };
    expect(ingestJson.ok).toBe(true);
    expect(ingestJson.data.received).toBe(24);
    expect(ingestJson.data.accepted).toBe(24);
    expect(server.workerPool.getStats().completedTasks).toBeGreaterThan(beforeCompleted);
    expect(server.session.traderCount).toBe(24);

    // Step a couple ticks + let event loop monitor record samples
    server.stepTick(Date.now());
    await new Promise((r) => setTimeout(r, 25));
    server.stepTick(Date.now());

    // Repeated GET /api/state within 120ms hits pre-serialized cache identically
    const state1Text = await fetch(`${baseUrl}/api/state`).then((r) => r.text());
    const state2Text = await fetch(`${baseUrl}/api/state`).then((r) => r.text());
    expect(state1Text).toBe(state2Text);

    // Verify GET /api/perf telemetry schema & values
    const perfResp = (await fetch(`${baseUrl}/api/perf`).then((r) => r.json())) as {
      ok: boolean;
      data: PerfTelemetrySnapshot;
    };
    expect(perfResp.ok).toBe(true);
    const perf = perfResp.data;
    expect(perf.cpuCores).toBe(os.availableParallelism());
    expect(perf.uvThreadpoolSize).toBeGreaterThanOrEqual(4);
    expect(perf.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(perf.memoryMb.rss).toBeGreaterThan(0);
    expect(perf.memoryMb.heapUsed).toBeGreaterThan(0);
    expect(perf.eventLoopLagMs.mean).toBeGreaterThanOrEqual(0);
    expect(perf.eventLoopLagMs.p95).toBeGreaterThanOrEqual(0);
    expect(perf.eventLoopLagMs.max).toBeGreaterThanOrEqual(0);
    expect(perf.tickMs.count).toBe(2);
    expect(perf.tickMs.avg).toBeGreaterThanOrEqual(0);
    expect(perf.tickMs.p95).toBeGreaterThanOrEqual(0);
    expect(perf.traders).toBe(24);
    expect(perf.workerPool.workerCount).toBe(2);
    expect(perf.workerPool.activeWorkers).toBe(2);
    expect(perf.workerPool.threadIds).toHaveLength(2);

    await server.close();
    expect(server.workerPool.getStats().activeWorkers).toBe(0);
  });

  it('BENCHMARK: 1,000-trader stepTick (tick + rank + 120-avatar snapshot + WS broadcast) stays ultra-fast', async () => {
    const server = createLiveStockServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      autoStartLoop: false,
      enableWorkers: false,
      simulatorConfig: { enabled: false },
    });
    servers.push(server);
    const { port } = await server.start();

    const stageWs = new WebSocket(`ws://127.0.0.1:${port}/ws/stage`);
    sockets.push(stageWs);
    await waitForOpen(stageWs);

    let t = Date.now();
    server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, t);

    // Seed 1,000 live traders: 400 LONG, 400 SHORT, 200 passive ENTER/CASH
    for (let i = 0; i < 1_000; i++) {
      const uid = `739900000000000${String(i).padStart(4, '0')}`;
      const user = {
        userId: uid,
        numericUid: uid,
        nickname: `压测股神${i}`,
        followStatus: 1 as const,
        fansClubLevel: i % 5 === 0 ? 5 : 0,
        fansClubStatus: (i % 5 === 0 ? 1 : 0) as 0 | 1,
        isBot: false,
      };
      if (i < 800) {
        server.session.handleLiveEvent(
          {
            type: 'CHAT',
            msgId: `bench_trade_${i}`,
            source: 'dyhub',
            timestamp: t,
            user,
            content: i % 2 === 0 ? '1' : '2',
          },
          t
        );
      } else {
        server.session.handleLiveEvent(
          {
            type: 'ENTER',
            msgId: `bench_enter_${i}`,
            source: 'dyhub',
            timestamp: t,
            user,
            enterAction: 1,
          },
          t
        );
      }
    }

    expect(server.session.traderCount).toBe(1_000);

    // 20 warm-up ticks for V8 TurboFan JIT + initial 800-wallet creation flush
    for (let i = 0; i < 20; i++) {
      t += 250;
      server.stepTick(t);
    }

    // Measure 80 consecutive 4Hz ticks with full 1,000-trader MTM + ranking + 120-avatar quota selection + JSON.stringify WS broadcast
    const measuredTicks = 80;
    const samples: number[] = new Array(measuredTicks);
    for (let i = 0; i < measuredTicks; i++) {
      t += 250;
      const start = performance.now();
      server.stepTick(t);
      samples[i] = performance.now() - start;
    }

    const sorted = samples.slice().sort((a, b) => a - b);
    const avgMs = samples.reduce((acc, v) => acc + v, 0) / samples.length;
    const p95Ms = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
    const maxMs = sorted[sorted.length - 1];

    console.info(
      `[BENCHMARK 1,000 traders × ${measuredTicks} ticks] avg=${avgMs.toFixed(3)}ms | p95=${p95Ms.toFixed(3)}ms | max=${maxMs.toFixed(3)}ms`
    );

    const perf = server.getPerfStats();
    expect(perf.traders).toBe(1_000);
    expect(perf.tickMs.count).toBe(20 + measuredTicks);
    expect(avgMs).toBeLessThan(25);
    expect(p95Ms).toBeLessThan(50);

    // Confirm 120-avatar priority selection & leaderboard remained intact
    const snap = server.session.getSnapshot(server.simulator.getConfig(), server.getBridgeStatus(t), t);
    expect(snap.totalTraderCount).toBe(1_000);
    expect(snap.traders.length).toBeLessThanOrEqual(120);
    expect(snap.leaderboard).toHaveLength(15);
  });
});
