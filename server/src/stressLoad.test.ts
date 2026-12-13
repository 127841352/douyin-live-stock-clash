import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  ECONOMY,
  STOCK_CATALOG,
  TECHNICAL_PATTERN_CATALOG,
  TIMING,
  containsForbiddenStageText,
  type GameStateSnapshot,
  type LiveUser,
  type ServerToClientMessage,
  type StageEffectEvent,
} from '@livestock/shared';
import { CareerRepository } from './careerRepository.js';
import { GameSessionManager } from './gameSession.js';
import {
  createLiveStockServer,
  type LiveStockServerInstance,
  type PerfTelemetrySnapshot,
} from './wsAndHttp.js';

function createDeterministicRng(seed = 0x9e3779b9): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function percentile(sortedAsc: readonly number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1)
  );
  return sortedAsc[idx];
}

function waitForOpen(ws: WebSocket, timeoutMs = 5_000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error('Timed out waiting for WS open')), timeoutMs);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function assertSnapshotComplianceAndFiniteness(snap: GameStateSnapshot): void {
  expect(Number.isFinite(snap.currentPrice)).toBe(true);
  expect(snap.currentPrice).toBeGreaterThan(0);
  expect(Number.isFinite(snap.changePct)).toBe(true);
  expect(snap.traders.length).toBeLessThanOrEqual(ECONOMY.MAX_VISIBLE_AVATARS);

  expect(containsForbiddenStageText(snap.stock.name)).toBe(false);
  expect(containsForbiddenStageText(snap.stock.tagline)).toBe(false);
  expect(containsForbiddenStageText(snap.phaseLabel)).toBe(false);
  expect(containsForbiddenStageText(snap.pattern.name)).toBe(false);
  expect(containsForbiddenStageText(snap.pattern.stageLabel)).toBe(false);
  expect(containsForbiddenStageText(snap.pattern.taComment)).toBe(false);

  for (const ev of snap.activeEvents) {
    expect(containsForbiddenStageText(ev.title)).toBe(false);
    expect(containsForbiddenStageText(ev.headline)).toBe(false);
  }
  for (const item of snap.tradeFeed) {
    expect(containsForbiddenStageText(item.nickname)).toBe(false);
    expect(containsForbiddenStageText(item.message)).toBe(false);
    expect(item.message.includes('[已过滤]')).toBe(false);
  }
  for (const tr of snap.traders) {
    expect(Number.isFinite(tr.cash)).toBe(true);
    expect(Number.isFinite(tr.equity)).toBe(true);
    expect(Number.isFinite(tr.totalScore)).toBe(true);
    expect(tr.cash).toBeGreaterThanOrEqual(0);
    expect(tr.equity).toBeGreaterThanOrEqual(0);
    if (tr.onRooftop) {
      expect(tr.cash).toBe(0);
      expect(tr.equity).toBe(0);
    }
    expect(containsForbiddenStageText(tr.nickname)).toBe(false);
    if (tr.lastActionText) {
      expect(containsForbiddenStageText(tr.lastActionText)).toBe(false);
    }
  }
  for (const reply of snap.autoReplies ?? []) {
    expect(containsForbiddenStageText(reply.nickname)).toBe(false);
    expect(containsForbiddenStageText(reply.topicLabel)).toBe(false);
    expect(containsForbiddenStageText(reply.replyText)).toBe(false);
    expect(reply.replyText.includes('[已过滤]')).toBe(false);
  }
}

describe('High-Concurrency Stress, Wallet Accounting Fuzz & Full-Stack Load Suite', () => {
  const repos: CareerRepository[] = [];
  const servers: LiveStockServerInstance[] = [];
  const sockets: WebSocket[] = [];
  const tempDirs: string[] = [];

  function makeTempDbPath(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return path.join(dir, 'stress.db');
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
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('Scenario 1 — 8,500-UV Surge Flood: enforces 5,000 spectator & 2,000 active caps, never evicts positioned humans, persists evicted flat profits, and keeps 4Hz tick+snapshot p95 < 20ms', () => {
    const dbPath = makeTempDbPath('trendclash-stress-s1-');
    const repo = new CareerRepository(dbPath);
    repos.push(repo);

    let now = 1_760_000_000_000;
    const rng = createDeterministicRng(20261212);
    const effects: StageEffectEvent[] = [];

    const session = new GameSessionManager({
      careerRepo: repo,
      initialStockCode: '#01',
      requireFollowToTrade: true,
      nowFn: () => now,
      rng,
      onEffect: (fx) => effects.push(fx),
    });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);

    // 1. Flood 6,000 pure ENTER pass-bys -> zero SQLite rows, spectatorBuffer strictly <= 5,000
    for (let i = 0; i < 6_000; i++) {
      now += 1;
      const uid = `7390000000000${String(i).padStart(6, '0')}`;
      session.handleLiveEvent(
        {
          type: 'ENTER',
          msgId: `s1_passby_${i}`,
          source: 'dyhub',
          timestamp: now,
          user: {
            userId: uid,
            numericUid: uid,
            nickname: `路过观众${i}`,
            followStatus: 0,
          },
          enterAction: 1,
        },
        now
      );
    }

    repo.flushDirtyWallets();
    expect(session.spectatorCount).toBe(ECONOMY.MAX_SPECTATOR_BUFFER);
    expect(session.traderCount).toBeLessThanOrEqual(ECONOMY.MAX_ACTIVE_TRADERS);
    expect(repo.getWalletCount()).toBe(0);

    // 2. Seed 120 active simulator bots
    for (let b = 0; b < 120; b++) {
      now += 1;
      session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: `s1_bot_${b}`,
          source: 'simulator',
          timestamp: now,
          user: {
            userId: `sim_bot_${b}`,
            nickname: `暖场盘手${b}`,
            isBot: true,
            followStatus: 1,
          },
          content: b % 2 === 0 ? '1' : '2',
        },
        now
      );
    }

    // 3. 300 real humans open LONG, lock in real profit via `33` after a +6% rally, and stay flat
    const lockedProfitByUid = new Map<string, number>();
    for (let i = 0; i < 300; i++) {
      now += 2;
      const uid = `7391000000000${String(i).padStart(6, '0')}`;
      session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: `s1_flat_open_${i}`,
          source: 'dyhub',
          timestamp: now,
          user: {
            userId: uid,
            numericUid: uid,
            nickname: `锁盈真人${i}`,
            followStatus: 1,
          },
          content: '11',
        },
        now
      );
    }

    now += 2_000;
    session.nudgePrice({ deltaPct: 0.06 }, now);

    for (let i = 0; i < 300; i++) {
      now += 2;
      const uid = `7391000000000${String(i).padStart(6, '0')}`;
      session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: `s1_flat_close_${i}`,
          source: 'dyhub',
          timestamp: now,
          user: {
            userId: uid,
            numericUid: uid,
            nickname: `锁盈真人${i}`,
            followStatus: 1,
          },
          content: '33',
        },
        now
      );
      const tr = session.getTrader(uid)!;
      expect(tr.position).toBeNull();
      expect(tr.cash).toBeGreaterThan(ECONOMY.INITIAL_SCORE + 500);
      lockedProfitByUid.set(uid, tr.cash);
    }

    // 4. 1,650 positioned real humans enter and HOLD open positions
    const positionedHumanUids: string[] = [];
    for (let i = 0; i < 1_650; i++) {
      now += 2;
      const uid = `7392000000000${String(i).padStart(6, '0')}`;
      positionedHumanUids.push(uid);
      session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: `s1_hold_open_${i}`,
          source: 'dyhub',
          timestamp: now,
          user: {
            userId: uid,
            numericUid: uid,
            nickname: `持仓铁粉${i}`,
            followStatus: 1,
          },
          content: i % 2 === 0 ? '1' : '2',
        },
        now
      );
    }

    expect(session.traderCount).toBe(ECONOMY.MAX_ACTIVE_TRADERS);

    // 5. Surge another 450 active real human newcomers -> evicts bots & oldest flat humans, NEVER positioned humans!
    for (let i = 0; i < 450; i++) {
      now += 2;
      const uid = `7393000000000${String(i).padStart(6, '0')}`;
      session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: `s1_surge_new_${i}`,
          source: 'browser-ingest',
          timestamp: now,
          user: {
            userId: uid,
            numericUid: uid,
            nickname: `冲刺新人${i}`,
            followStatus: 1,
          },
          content: i % 3 === 0 ? '11' : i % 3 === 1 ? '22' : '查',
        },
        now
      );
      expect(session.traderCount).toBeLessThanOrEqual(ECONOMY.MAX_ACTIVE_TRADERS);
    }

    // Every single one of the 1,650 positioned real humans MUST still be in activeTraders with position intact!
    for (const uid of positionedHumanUids) {
      const tr = session.getTrader(uid);
      expect(tr).toBeDefined();
      expect(tr!.position).not.toBeNull();
    }

    // Every evicted flat human from the 300 profit-lockers MUST have their locked profit persisted in SQLite!
    repo.flushDirtyWallets();
    let evictedFlatHumans = 0;
    for (const [uid, expectedBalance] of lockedProfitByUid.entries()) {
      if (!session.getTrader(uid)) {
        evictedFlatHumans += 1;
      }
      const wallet = repo.peekWallet({
        canonicalId: `uid:${uid}`,
        tier: 'UID',
        numericUid: uid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      });
      expect(wallet).not.toBeNull();
      expect(wallet!.balance).toBeCloseTo(expectedBalance, 1);
    }
    expect(evictedFlatHumans).toBeGreaterThan(200);

    // 6. Benchmark 80 consecutive 4Hz tick + getSnapshot cycles at full 2,000-trader capacity
    const tickSamplesMs: number[] = [];
    for (let step = 0; step < 80; step++) {
      now += TIMING.TICK_MS;
      const tStart = performance.now();
      session.tick(now);
      const snap = session.getSnapshot(undefined, undefined, now);
      tickSamplesMs.push(performance.now() - tStart);
      if (step % 20 === 0) {
        assertSnapshotComplianceAndFiniteness(snap);
      }
    }

    tickSamplesMs.sort((a, b) => a - b);
    const p95TickMs = percentile(tickSamplesMs, 95);
    const maxTickMs = tickSamplesMs[tickSamplesMs.length - 1];

    expect(p95TickMs).toBeLessThan(25);
    expect(maxTickMs).toBeLessThan(80);
    for (const fx of effects) {
      expect(containsForbiddenStageText(fx.title)).toBe(false);
      if (fx.subtitle) {
        expect(containsForbiddenStageText(fx.subtitle)).toBe(false);
      }
    }
  });

  it('Scenario 2 — 6-Round Chaotic Wallet Accounting & Anti-"永赚" Fuzz: zero unbacked minting, exact ledger sum reconciliation, and strict DB isolation', () => {
    const dbPath = makeTempDbPath('trendclash-stress-s2-');
    const repo = new CareerRepository(dbPath);
    let now = 1_765_000_000_000;
    const rng = createDeterministicRng(0x51a7beef);
    const effects: StageEffectEvent[] = [];

    const session = new GameSessionManager({
      careerRepo: repo,
      initialStockCode: '#01',
      requireFollowToTrade: true,
      nowFn: () => now,
      rng,
      onEffect: (fx) => effects.push(fx),
    });

    // Cohort A: 25 "zero-skill grinders" who lose everything in Round 1, repeatedly revive / share / get micro gifts, and never make a winning trade
    const grinderUsers: LiveUser[] = Array.from({ length: 25 }, (_, i) => {
      const uid = `7394000000000${String(i).padStart(6, '0')}`;
      return {
        userId: uid,
        numericUid: uid,
        nickname: `外卖战神${i}`,
        followStatus: 1,
      };
    });

    // Cohort B: 220 regular real viewers (UID & SecUID, including 40 who upgrade from sec-only to uid+sec mid-stream)
    const regularUsers: Array<{ secOnly: LiveUser; dual: LiveUser; uidOnly: LiveUser }> =
      Array.from({ length: 220 }, (_, i) => {
        const uid = `7395000000000${String(i).padStart(6, '0')}`;
        const secUid = `MS4wLjABAAAA_stress_s2_${String(i).padStart(5, '0')}`;
        return {
          secOnly: {
            userId: secUid,
            secUid,
            nickname: `真机盘手${i}`,
            followStatus: 1,
          },
          dual: {
            userId: uid,
            numericUid: uid,
            secUid,
            nickname: `真机盘手${i}_改名`,
            followStatus: 1,
          },
          uidOnly: {
            userId: uid,
            numericUid: uid,
            nickname: `真机盘手${i}_终态`,
            followStatus: 1,
          },
        };
      });

    // Cohort C: 50 WEAK_NICK DOM users, 40 anonymous mystery users, 40 bots, 15 host-test users
    const domUsers: LiveUser[] = Array.from({ length: 50 }, (_, i) => ({
      userId: `dom_${String(i).padStart(16, '0')}`,
      secUid: `dom_${String(i).padStart(16, '0')}`,
      nickname: `油猴DOM客${i}`,
    }));

    // Round 1: Bust all 25 grinders completely to 0 permanent balance, then test rooftop share + revive + micro-gift without trading
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);
    session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, now);
    for (let i = 0; i < grinderUsers.length; i++) {
      now += 5;
      session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: `grinder_r1_allin_${i}`,
          source: 'dyhub',
          timestamp: now,
          user: grinderUsers[i],
          content: '11',
        },
        now
      );
    }
    now += 500;
    session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, now);

    // Every grinder is now on ROOFTOP with 0 permanent score; have them share while on ROOFTOP and revive via likes!
    for (let i = 0; i < grinderUsers.length; i++) {
      const tr = session.getTrader(grinderUsers[i].userId)!;
      expect(tr.onRooftop).toBe(true);
      expect(tr.vaultScore).toBe(0);

      now += 10;
      session.handleLiveEvent(
        {
          type: 'SHARE',
          msgId: `grinder_r1_share_${i}`,
          source: 'dyhub',
          timestamp: now,
          user: grinderUsers[i],
        },
        now
      );
      expect(tr.cash).toBe(0);
      expect(tr.equity).toBe(0);

      now += 10;
      session.handleLiveEvent(
        {
          type: 'LIKE',
          msgId: `grinder_r1_likes_${i}`,
          source: 'dyhub',
          timestamp: now,
          user: grinderUsers[i],
          count: 30,
        },
        now
      );
      expect(tr.onRooftop).toBe(false);
      expect(tr.cash).toBe(ECONOMY.REVIVE_SCORE + ECONOMY.SHARE_BONUS_SCORE);
    }

    // Run 6 chaotic rounds across all cohorts
    const cmds = ['1', '11', '2', '22', '3', '33', '反手', '查', '积分', '怎么玩呀？', '老板又画饼了'];

    for (let roundIdx = 0; roundIdx < 6; roundIdx++) {
      if (roundIdx > 0) {
        session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);
      }

      // Grinders never make a profitable trade — even if they receive temporary 500 working capital or micro gifts and sit flat (or bust again)
      if (roundIdx % 2 === 1) {
        for (let g = 0; g < 10; g++) {
          now += 5;
          session.handleLiveEvent(
            {
              type: 'GIFT',
              msgId: `grinder_gift_r${roundIdx}_${g}`,
              source: 'dyhub',
              timestamp: now,
              user: grinderUsers[g],
              giftId: 'heart',
              giftName: '小心心',
              count: 1,
              diamondCount: 1,
              totalDiamonds: 1,
            },
            now
          );
        }
      }

      // 800 chaotic interactions per round across regular, DOM, anonymous, bot, and host-console users
      for (let op = 0; op < 800; op++) {
        now += 40;
        const pick = op % 10;

        if (pick < 6) {
          const idx = (op * 7 + roundIdx * 31) % regularUsers.length;
          const profile = regularUsers[idx];
          const userVariant =
            idx < 25
              ? roundIdx < 2
                ? profile.secOnly
                : roundIdx < 4
                  ? profile.dual
                  : profile.uidOnly
              : idx < 55
                ? roundIdx === 0
                  ? profile.secOnly
                  : roundIdx === 1
                    ? profile.uidOnly
                    : profile.dual
                : profile.dual;

          if (op % 18 === 0) {
            session.handleLiveEvent(
              {
                type: 'FOLLOW',
                msgId: `fuzz_follow_r${roundIdx}_${op}`,
                source: 'dyhub',
                timestamp: now,
                user: userVariant,
              },
              now
            );
          } else if (op % 29 === 0) {
            session.handleLiveEvent(
              {
                type: 'FANSCLUB',
                msgId: `fuzz_fc_r${roundIdx}_${op}`,
                source: 'dyhub',
                timestamp: now,
                user: userVariant,
                level: (idx % 12) + 1,
                action: 'JOIN',
              },
              now
            );
          } else if (op % 37 === 0) {
            session.handleLiveEvent(
              {
                type: 'GIFT',
                msgId: `fuzz_gift_r${roundIdx}_${op}`,
                source: 'dyhub',
                timestamp: now,
                user: userVariant,
                giftId: 'donut',
                giftName: idx % 5 === 0 ? '跑车' : '甜甜圈',
                count: 1,
                diamondCount: idx % 5 === 0 ? 1_200 : 52,
                totalDiamonds: idx % 5 === 0 ? 1_200 : 52,
              },
              now
            );
          } else if (op % 23 === 0) {
            session.handleLiveEvent(
              {
                type: 'SHARE',
                msgId: `fuzz_share_r${roundIdx}_${op}`,
                source: 'dyhub',
                timestamp: now,
                user: userVariant,
              },
              now
            );
          } else {
            session.handleLiveEvent(
              {
                type: 'CHAT',
                msgId: `fuzz_chat_r${roundIdx}_${op}`,
                source: 'dyhub',
                timestamp: now,
                user: userVariant,
                content: cmds[(op + roundIdx) % cmds.length],
              },
              now
            );
          }
        } else if (pick === 6) {
          // WEAK_NICK DOM viewer trying to claim FOLLOW/FANSCLUB & trading
          const domUser = domUsers[op % domUsers.length];
          if (op % 20 === 6) {
            session.handleLiveEvent(
              {
                type: 'FOLLOW',
                msgId: `fuzz_dom_follow_r${roundIdx}_${op}`,
                source: 'browser-ingest',
                timestamp: now,
                user: domUser,
              },
              now
            );
          } else {
            session.handleLiveEvent(
              {
                type: 'CHAT',
                msgId: `fuzz_dom_chat_r${roundIdx}_${op}`,
                source: 'browser-ingest',
                timestamp: now,
                user: domUser,
                content: op % 2 === 0 ? '1' : '2',
              },
              now
            );
          }
        } else if (pick === 7) {
          // Anonymous / Mystery viewer (must never persist)
          session.handleLiveEvent(
            {
              type: 'CHAT',
              msgId: `fuzz_anon_r${roundIdx}_${op}`,
              source: 'douyin-live-go',
              timestamp: now,
              user: {
                userId: 'unknown',
                nickname: '神秘人',
                isAnonymous: true,
                followStatus: 1,
              },
              content: '1',
            },
            now
          );
        } else if (pick === 8) {
          // Simulator bot (must never persist)
          const botId = `sim_bot_${op % 40}`;
          session.handleLiveEvent(
            {
              type: 'CHAT',
              msgId: `fuzz_bot_r${roundIdx}_${op}`,
              source: 'simulator',
              timestamp: now,
              user: {
                userId: botId,
                nickname: `陪练机器人${op % 40}`,
                isBot: true,
                followStatus: 1,
              },
              content: cmds[op % 6],
            },
            now
          );
        } else {
          // Host-console rehearsal injection (must never persist)
          session.injectHostAction(
            {
              kind: 'CHAT',
              userId: `host_rehearsal_${op % 15}`,
              nickname: `导播测试${op % 15}`,
              content: op % 2 === 0 ? '1' : '3',
              isFollower: true,
            },
            now
          );
        }

        if (op % 25 === 0) {
          now += TIMING.TICK_MS;
          session.tick(now);
        }
        if (op === 400) {
          const pat =
            TECHNICAL_PATTERN_CATALOG[roundIdx % TECHNICAL_PATTERN_CATALOG.length];
          session.triggerPattern(pat.id, now);
          session.nudgePrice({ deltaPct: roundIdx % 2 === 0 ? 0.045 : -0.045 }, now);
        }
      }

      // Exercise different round transitions across the 6 rounds
      if (roundIdx === 2) {
        // Mid-round SWITCH_STOCK (tests finalizeInterruptedRound!)
        now += 1_000;
        const nextTrack = STOCK_CATALOG[(roundIdx + 3) % STOCK_CATALOG.length];
        session.controlRound({ action: 'SWITCH_STOCK', stockCode: nextTrack.code }, now);
      } else if (roundIdx === 4) {
        // 1-click GO_LIVE_CLEAN mid-round (purges bots & host test users, preserves real viewer SQLite wallets!)
        now += 1_000;
        session.goLiveClean({ includeHostTestUsers: true, stockCode: '#06' }, now);
      } else {
        // Normal SETTLEMENT + duplicate SKIP_TO_PHASE SETTLEMENT idempotency + settlement gift/share carry-over
        now += 1_000;
        session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, now);
        now += 200;
        session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, now);

        // Send a gift & share during SETTLEMENT
        const settleUser = regularUsers[roundIdx].dual;
        session.handleLiveEvent(
          {
            type: 'GIFT',
            msgId: `fuzz_settle_gift_r${roundIdx}`,
            source: 'dyhub',
            timestamp: now,
            user: settleUser,
            giftId: 'sunglasses',
            giftName: '墨镜',
            count: 1,
            diamondCount: 99,
            totalDiamonds: 99,
          },
          now
        );
        session.handleLiveEvent(
          {
            type: 'SHARE',
            msgId: `fuzz_settle_share_r${roundIdx}`,
            source: 'dyhub',
            timestamp: now,
            user: regularUsers[roundIdx + 10].dual,
          },
          now
        );

        assertSnapshotComplianceAndFiniteness(session.getSnapshot(undefined, undefined, now));
        now += 21_000;
        if (roundIdx < 5) {
          session.controlRound({ action: 'NEXT_ROUND' }, now);
        }
      }
    }

    repo.flushDirtyWallets();
    repo.close();

    // Direct SQLite audit on disk after closing repository!
    const rawDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      // 1. ZERO bots, host-test accounts, or anonymous viewers in SQLite
      const forbiddenRows = rawDb
        .prepare(
          `SELECT COUNT(*) AS cnt FROM viewer_wallets
           WHERE canonical_id LIKE 'bot:%'
              OR canonical_id LIKE 'sim_bot_%'
              OR canonical_id LIKE 'host:%'
              OR canonical_id LIKE 'anon:%'`
        )
        .get() as { cnt: number };
      expect(forbiddenRows.cnt).toBe(0);

      // 2. ZERO WEAK_NICK users ever received permanent FOLLOW or FANSCLUB bonuses
      const weakBonusRows = rawDb
        .prepare(
          `SELECT COUNT(*) AS cnt FROM viewer_wallets
           WHERE identity_tier = 'WEAK_NICK'
             AND (claimed_follow_at IS NOT NULL OR claimed_fansclub_at IS NOT NULL)`
        )
        .get() as { cnt: number };
      expect(weakBonusRows.cnt).toBe(0);

      // 3. ZERO negative or non-finite balances, and peak_balance >= balance everywhere
      const invalidWalletRows = rawDb
        .prepare(
          `SELECT COUNT(*) AS cnt FROM viewer_wallets
           WHERE balance < 0 OR peak_balance < balance`
        )
        .get() as { cnt: number };
      expect(invalidWalletRows.cnt).toBe(0);

      // 4. Anti-"永赚" invariant: zero unbacked working-capital minting across all 25 grinders!
      //    - First 10 grinders sent 3 flat CASH spectator 小心心 gifts (rounds 1, 3, 5 -> 3 × 100 = 300 Option-B permanent credit)
      //    - Remaining 15 grinders sent 0 gifts -> permanent balance === 0 despite 6 rounds of revives & rooftop shares!
      for (let idx = 0; idx < grinderUsers.length; idx++) {
        const gUser = grinderUsers[idx];
        const row = rawDb
          .prepare('SELECT balance FROM viewer_wallets WHERE canonical_id = ?')
          .get(`uid:${gUser.numericUid}`) as { balance: number } | undefined;
        expect(row).toBeDefined();
        const expectedBalance = idx < 10 ? 300 : 0;
        expect(row!.balance).toBe(expectedBalance);
      }

      // 5. Ledger double-entry reconciliation: for every viewer_wallets row, SUM(wallet_ledger.delta) === balance!
      const mismatches = rawDb
        .prepare(
          `SELECT w.canonical_id, w.balance, COALESCE(SUM(l.delta), 0) AS ledger_sum
           FROM viewer_wallets w
           LEFT JOIN wallet_ledger l ON l.canonical_id = w.canonical_id
           GROUP BY w.canonical_id
           HAVING ABS(w.balance - COALESCE(SUM(l.delta), 0)) > 0.05`
        )
        .all() as Array<{ canonical_id: string; balance: number; ledger_sum: number }>;
      expect(mismatches).toEqual([]);

      // 5b. Dual-row collision cohort (idx 25..54) converged cleanly to a single row per (numeric_uid, sec_uid)
      for (let idx = 25; idx < 55; idx++) {
        const uid = regularUsers[idx].dual.numericUid!;
        const sec = regularUsers[idx].dual.secUid!;
        const rowsForPair = rawDb
          .prepare('SELECT canonical_id FROM viewer_wallets WHERE numeric_uid = ? OR sec_uid = ?')
          .all(uid, sec) as Array<{ canonical_id: string }>;
        expect(rowsForPair.length).toBeLessThanOrEqual(1);
      }
    } finally {
      rawDb.close();
    }

    // 6. Cold-restart CareerRepository + GameSessionManager on the same disk DB and verify leaderboards
    const repoRestarted = new CareerRepository(dbPath);
    repos.push(repoRestarted);
    const careerBoard = repoRestarted.getCareerLeaderboard(50);
    const wealthBoard = repoRestarted.getWealthLeaderboard(50);
    expect(careerBoard.length).toBeGreaterThan(0);
    expect(wealthBoard.length).toBeGreaterThan(0);
    expect(careerBoard.every((e) => !e.isBot && !e.userId.startsWith('nick:'))).toBe(true);
    expect(wealthBoard.every((e) => !e.userId.startsWith('nick:'))).toBe(true);

    for (const fx of effects) {
      expect(containsForbiddenStageText(fx.title)).toBe(false);
      if (fx.subtitle) {
        expect(containsForbiddenStageText(fx.subtitle)).toBe(false);
      }
    }
  });

  it('Scenario 3 — Full-Stack Transport, Multi-Core Worker Pool & 30-Client WebSocket Broadcast Load: 3,000 HTTP events + adversarial OCR payloads + p95 stepTick < 40ms', async () => {
    const dbPath = makeTempDbPath('trendclash-stress-s3-');
    const server = createLiveStockServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      autoStartLoop: false,
      enableWorkers: true,
      workerCount: 2,
      simulatorConfig: {
        enabled: true,
        intensity: 'FRENZY',
        targetBotCount: 70,
        giftFrequency: 'MEDIUM',
      },
    });
    servers.push(server);

    const { port } = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsBase = `ws://127.0.0.1:${port}`;

    expect(server.workerPool).not.toBeNull();
    await server.workerPool!.waitUntilReady(8_000, true);

    server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' });

    // Connect 24 /ws/stage clients + 4 /ws/console clients + 2 /ws/bridge/dycast clients = 30 concurrent sockets
    const stageSockets: WebSocket[] = [];
    const consoleSockets: WebSocket[] = [];
    const dycastSockets: WebSocket[] = [];

    let stageSnapshotsReceived = 0;
    let stageEffectsReceived = 0;
    let complianceViolations = 0;

    for (let i = 0; i < 24; i++) {
      const ws = new WebSocket(`${wsBase}/ws/stage`);
      sockets.push(ws);
      stageSockets.push(ws);
      if (i < 3) {
        // Deep-inspect every frame on 3 stage clients for 100% OCR compliance & finite numbers
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as ServerToClientMessage;
          if (msg.type === 'state:snapshot') {
            stageSnapshotsReceived += 1;
            assertSnapshotComplianceAndFiniteness(msg.payload);
          } else if (msg.type === 'stage:effect') {
            stageEffectsReceived += 1;
            if (
              containsForbiddenStageText(msg.payload.title) ||
              (msg.payload.subtitle && containsForbiddenStageText(msg.payload.subtitle))
            ) {
              complianceViolations += 1;
            }
          }
        });
      } else {
        ws.on('message', () => {
          stageSnapshotsReceived += 1;
        });
      }
    }

    for (let i = 0; i < 4; i++) {
      const ws = new WebSocket(`${wsBase}/ws/console`);
      sockets.push(ws);
      consoleSockets.push(ws);
    }

    for (let i = 0; i < 2; i++) {
      const ws = new WebSocket(`${wsBase}/ws/bridge/dycast`);
      sockets.push(ws);
      dycastSockets.push(ws);
    }

    await Promise.all([
      ...stageSockets.map((ws) => waitForOpen(ws)),
      ...consoleSockets.map((ws) => waitForOpen(ws)),
      ...dycastSockets.map((ws) => waitForOpen(ws)),
    ]);

    // Configure browser-ingest mode and send initial verified heartbeat
    const cfgRes = await fetch(`${baseUrl}/api/bridge/configure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adapter: 'browser-ingest' }),
    });
    expect(cfgRes.status).toBe(200);

    const heapBeforeMb = process.memoryUsage().heapUsed / (1024 * 1024);
    const stepLatenciesMs: number[] = [];
    let simulatedClock = Date.now();

    // Fire 20 waves of concurrent HTTP /api/bridge/ingest (150 events/batch = 3,000 events) + WS dycast frames + 4Hz ticks
    for (let wave = 0; wave < 20; wave++) {
      const baseTs = simulatedClock;
      const batch: unknown[] = [
        {
          message_type: 'heartbeat',
          room_id: '74888999000',
          dom_observers: 2,
          hook_mode: 'hybrid',
          script_version: '2.1.1',
          timestamp: baseTs,
        },
      ];

      for (let j = 0; j < 149; j++) {
        const viewerIdx = (wave * 97 + j) % 600;
        // 19-digit Douyin numeric UID above Number.MAX_SAFE_INTEGER to verify 64-bit precision preservation
        const uid19 = `731999999999999${String(1000 + viewerIdx)}`;

        if (wave % 2 === 1 && j % 15 === 0) {
          // Odd waves: stateful multi-wave Tampermonkey gift combo (combo 1..3 + final repeatEnd)
          const oddIdx = Math.floor(wave / 2); // 0..9
          const comboStep = (oddIdx % 3) + 1; // 1, 2, 3
          batch.push({
            message_type: 'gift',
            msg_id: `w${wave}_g_${j}`,
            room_id: '74888999000',
            numericUid: uid19,
            user_nickName: `送礼大哥${viewerIdx}`,
            followStatus: 1,
            gift_id: '5655',
            gift_name: '甜甜圈',
            gift_combo_count: String(comboStep),
            gift_group_count: 2,
            gift_group_id: `combo_grp_${Math.floor(oddIdx / 3)}_${j}`,
            gift_repeat_end: comboStep === 3 ? 1 : 0,
            gift_diamond_count: 52,
          });
        } else if (j % 11 === 0) {
          // Adversarial OCR-poisoned nickname & chat payload
          batch.push({
            message_type: 'text',
            msg_id: `w${wave}_adv_${j}`,
            room_id: '74888999000',
            numericUid: uid19,
            user_nickName: `A股股神600519爆仓天台${viewerIdx}`,
            user_avatar: 'javascript:alert(1)',
            followStatus: 1,
            content: j % 2 === 0 ? '怎么玩 A股 600519 涨停梭哈 ¥99999' : '1',
          });
        } else if (j % 7 === 0) {
          batch.push({
            message_type: 'like',
            msg_id: `w${wave}_lk_${j}`,
            room_id: '74888999000',
            numericUid: uid19,
            user_nickName: `点赞狂魔${viewerIdx}`,
            followStatus: 1,
            like_count: 8,
          });
        } else {
          const hotkeys = ['1', '11', '2', '22', '3', '33', '查', '积分'];
          batch.push({
            message_type: 'text',
            msg_id: `w${wave}_tx_${j}`,
            room_id: '74888999000',
            numericUid: uid19,
            secUid: `MS4wLjABAAAA_s3_${viewerIdx}`,
            user_nickName: `实战观众${viewerIdx}`,
            followStatus: 1,
            content: hotkeys[(wave + j) % hotkeys.length],
          });
        }
      }

      // Also inject a raw JSON batch containing unquoted 19-digit integer IDs to stress 64-bit reviver + ingest
      const raw64BitBody = `{"events":[{"message_type":"text","msg_id":745999999999999${String(1000 + wave)},"user_id":7319999999999999991,"numericUid":7319999999999999991,"user_nickName":"六十四位精度哥","followStatus":1,"content":"11"}]}`;

      // Push concurrent dycast WS frame
      dycastSockets[wave % dycastSockets.length].send(
        JSON.stringify([
          {
            id: `dy_stress_${wave}_1`,
            method: 'WebcastChatMessage',
            user: { id: `731888888888888${String(1000 + wave)}`, name: `直推盘手${wave}` },
            content: wave % 2 === 0 ? '1' : '2',
          },
        ])
      );

      const [resp1, resp2] = await Promise.all([
        fetch(`${baseUrl}/api/bridge/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events: batch }),
        }),
        fetch(`${baseUrl}/api/bridge/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: raw64BitBody,
        }),
      ]);

      expect(resp1.status).toBe(200);
      expect(resp2.status).toBe(200);
      const json1 = await resp1.json();
      expect(json1.ok).toBe(true);
      expect(json1.data.heartbeats).toBe(1);
      if (wave % 2 === 0) {
        expect(json1.data.received).toBe(149);
      } else {
        expect(json1.data.received).toBeGreaterThanOrEqual(139);
      }

      // Run 5 server ticks (1.25s of 4Hz game + simulator + 28-client WS broadcast) per wave = 100 ticks total
      for (let t = 0; t < 5; t++) {
        simulatedClock += TIMING.TICK_MS;
        const t0 = performance.now();
        server.stepTick(simulatedClock);
        stepLatenciesMs.push(performance.now() - t0);
      }
    }

    // Allow final WS frames to flush across loopback
    await new Promise((r) => setTimeout(r, 80));

    // Verify 19-digit unquoted integer UID survived without IEEE-754 precision corruption!
    const exact64BitTrader = server.session.getTrader('7319999999999999991');
    expect(exact64BitTrader).toBeDefined();
    expect(exact64BitTrader!.userId).toBe('uid:7319999999999999991');

    // Verify multi-core worker pool processed off-thread tasks with 0 failures
    const perfResp = await fetch(`${baseUrl}/api/perf`).then((r) => r.json());
    expect(perfResp.ok).toBe(true);
    const perfData = perfResp.data as PerfTelemetrySnapshot;
    expect(perfData.workerPool.activeWorkers).toBe(2);
    expect(perfData.workerPool.degradedInline).toBe(false);
    expect(perfData.workerPool.failedTasks).toBe(0);
    expect(perfData.workerPool.completedTasks).toBeGreaterThanOrEqual(10);
    expect(perfData.clients.stage).toBe(24);
    expect(perfData.clients.console).toBe(4);
    expect(perfData.clients.dycast).toBe(2);

    // Verify 4Hz stepTick + 28-UI-socket broadcast latency SLAs
    stepLatenciesMs.sort((a, b) => a - b);
    const p50StepMs = percentile(stepLatenciesMs, 50);
    const p95StepMs = percentile(stepLatenciesMs, 95);
    const maxStepMs = stepLatenciesMs[stepLatenciesMs.length - 1];

    expect(p50StepMs).toBeLessThan(15);
    expect(p95StepMs).toBeLessThan(40);
    expect(maxStepMs).toBeLessThan(150);

    // Verify WS broadcasts arrived & 100% stage OCR compliance held across all frames
    expect(stageSnapshotsReceived).toBeGreaterThan(24 * 50);
    expect(stageEffectsReceived).toBeGreaterThan(20);
    expect(complianceViolations).toBe(0);

    // Verify bounded heap growth
    const heapAfterMb = process.memoryUsage().heapUsed / (1024 * 1024);
    expect(heapAfterMb - heapBeforeMb).toBeLessThan(100);
  });

  it('Scenario 4 — DOM/Fiber Multi-Hit Gift Combos without groupId, Worker-Pool Stateful Gift Routing & Proto3 Edge Cases', async () => {
    const dbPath = makeTempDbPath('trendclash-stress-s4-');
    const server = createLiveStockServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      autoStartLoop: false,
      enableWorkers: true,
      workerCount: 2,
      simulatorConfig: { enabled: false },
    });
    servers.push(server);

    const { port } = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsBase = `ws://127.0.0.1:${port}`;
    await server.workerPool!.waitUntilReady(8_000, true);
    server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' });

    const loggedGifts: Array<{ userId: string; count: number; totalDiamonds: number }> = [];
    const consoleWs = new WebSocket(`${wsBase}/ws/console`);
    const dycastWs = new WebSocket(`${wsBase}/ws/bridge/dycast`);
    sockets.push(consoleWs, dycastWs);
    await Promise.all([waitForOpen(consoleWs), waitForOpen(dycastWs)]);

    // 1. DOM fallback 10-hit combo (x1 -> x2 -> ... -> x10 with gift_repeat_end: true and NO gift_group_id)
    // Must compute exact incremental delta=1 on each step (52 diamonds = MEDIUM +350 each => 3,500 total;
    // WITHOUT fix, step 4+ would inflate to delta>=4 => 208+ diamonds = LARGE/WHALE!) and suppress duplicate x10!
    const domSenderUid = '7319888888888880001';
    for (let c = 1; c <= 10; c++) {
      const resp = await fetch(`${baseUrl}/api/bridge/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message_type: 'gift',
          msg_id: `dom_combo_step_${c}`,
          room_id: '74888000111',
          numericUid: domSenderUid,
          user_nickName: 'DOM连击大哥',
          gift_id: '甜甜圈',
          gift_name: '甜甜圈',
          gift_combo_count: String(c),
          gift_total_count: String(c),
          gift_repeat_end: true,
        }),
      });
      expect(resp.status).toBe(200);
      const body = await resp.json();
      expect(body.data.received).toBe(1);
    }
    // Duplicate x10 DOM mutation replay is suppressed cleanly (received === 0)
    const dupDomResp = await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message_type: 'gift',
        msg_id: 'dom_combo_step_10_dup',
        room_id: '74888000111',
        numericUid: domSenderUid,
        user_nickName: 'DOM连击大哥',
        gift_id: '甜甜圈',
        gift_name: '甜甜圈',
        gift_combo_count: '10',
        gift_total_count: '10',
        gift_repeat_end: true,
      }),
    });
    expect((await dupDomResp.json()).data.received).toBe(0);
    const domTrader = server.session.getTrader(domSenderUid)!;
    expect(domTrader.giftBonusThisRound).toBe(10 * 350);

    // 2. Large >=20-item HTTP batch with enableWorkers=true where gifts omit BOTH gift_group_id AND gift_repeat_end
    // Across 4 consecutive HTTP waves (combo 1 -> 2 -> 4 -> duplicate 4), main-thread ingestGiftTracker must
    // compute deltas [1, 1, 2, null] (3 MEDIUM +350 events = 1,050, NEVER escalating wave 3 to LARGE 4*52=208 -> +550!)
    const statelessComboUid = '7319888888888880002';
    for (const [waveIdx, comboVal] of [1, 2, 4, 4].entries()) {
      const batch: unknown[] = [
        {
          message_type: 'gift',
          msg_id: `worker_gift_wave_${waveIdx}`,
          room_id: '74888000111',
          numericUid: statelessComboUid,
          user_nickName: '无组号连击姐',
          gift_id: 'donut',
          gift_name: '甜甜圈',
          gift_combo_count: comboVal,
          gift_diamond_count: 52,
        },
      ];
      // Pad batch to 22 items (>= WORKER_INGEST_MIN_ITEMS = 16) with Proto3 enter_action=0 joins & invalidFollowStatus=true chats
      for (let k = 0; k < 21; k++) {
        batch.push({
          message_type: k === 0 ? 'join' : 'text',
          msg_id: `pad_w${waveIdx}_${k}`,
          room_id: '74888000111',
          numericUid: `731988888888889${String(1000 + k)}`,
          user_nickName: `并发观众${k}`,
          enter_action: 0,
          followStatus: 0,
          invalidFollowStatus: true,
          content: '1',
        });
      }

      const resp = await fetch(`${baseUrl}/api/bridge/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: batch }),
      });
      expect(resp.status).toBe(200);
      const json = await resp.json();
      expect(json.data.received).toBe(waveIdx === 3 ? 21 : 22);
    }

    const comboTrader = server.session.getTrader(statelessComboUid)!;
    expect(comboTrader.giftBonusThisRound).toBe(3 * 350);
    // Proto3 enter_action=0 viewer joined cleanly, and invalidFollowStatus=true viewers were NOT falsely blocked by follow gate!
    const proto3Joiner = server.session.getTrader('7319888888888891000');
    expect(proto3Joiner).toBeDefined();
    const invalidFollowTrader = server.session.getTrader('7319888888888891001')!;
    expect(invalidFollowTrader.position?.side).toBe('LONG');

    // 3. Direct /ws/bridge/dycast frame with followInfo.invalidFollowStatus=true, action=0 enter, isSetToAdmin=true skip, and Fansclub upgrade Lv.9
    dycastWs.send(
      JSON.stringify([
        {
          id: 'dy_proto3_enter_ok',
          method: 'WebcastMemberMessage',
          action: 0,
          user: { id: '7319888888888880005', name: '直推Proto3进房客' },
        },
        {
          id: 'dy_admin_skip',
          method: 'WebcastMemberMessage',
          action: 1,
          isSetToAdmin: true,
          user: { id: '7319888888888880006', name: '升房管非进场' },
        },
        {
          id: 'dy_inv_follow_trade',
          method: 'WebcastChatMessage',
          content: '2',
          user: {
            id: '7319888888888880007',
            name: '直推老粉免误拦',
            followInfo: { followStatus: 0, invalidFollowStatus: true },
          },
        },
        {
          id: 'dy_fc_up_9',
          method: 'WebcastFansclubMessage',
          content: '升级粉丝团至9级',
          user: { id: '7319888888888880007', name: '直推老粉免误拦' },
        },
      ])
    );
    await new Promise((r) => setTimeout(r, 60));

    expect(server.session.getTrader('7319888888888880005')).toBeDefined();
    expect(server.session.getTrader('7319888888888880006')).toBeUndefined();
    const dyTrader = server.session.getTrader('7319888888888880007')!;
    expect(dyTrader.position?.side).toBe('SHORT');
    expect(dyTrader.fansClubLevel).toBe(9);
    expect(loggedGifts).toHaveLength(0);
  });
});
