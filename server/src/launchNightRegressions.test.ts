import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  ECONOMY,
  STOCK_CATALOG,
  TIMING,
  containsForbiddenStageText,
  formatShortViewerId,
  resolveGiftEffectRule,
  type LiveUser,
  type ServerToClientMessage,
  type StageEffectEvent,
} from '@livestock/shared';
import { CareerRepository } from './careerRepository.js';
import {
  GiftComboTracker,
  extractBrowserIngestHeartbeats,
  parseHttpIngestBody,
} from './dycastIngress.js';
import { GameSessionManager } from './gameSession.js';
import { MarketEngine } from './marketEngine.js';
import { createLiveStockServer, type LiveStockServerInstance } from './wsAndHttp.js';

function makeUser(
  numericUid: string,
  nickname: string,
  opts?: Partial<LiveUser>
): LiveUser {
  return {
    userId: numericUid,
    numericUid,
    nickname,
    isBot: false,
    ...opts,
  };
}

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

describe('Launch-Night P0/P1 Fixes & High-Visitor Surge Regression Suite', () => {
  const repos: CareerRepository[] = [];
  const tempDirs: string[] = [];
  const servers: LiveStockServerInstance[] = [];
  const sockets: WebSocket[] = [];

  function createSession(opts?: {
    startTime?: number;
    stockCode?: string;
    requireFollowToTrade?: boolean;
    dbPath?: string;
  }) {
    let now = opts?.startTime ?? 1_700_000_000_000;
    const repo = new CareerRepository(opts?.dbPath ?? ':memory:');
    repos.push(repo);
    const effects: StageEffectEvent[] = [];

    const session = new GameSessionManager({
      careerRepo: repo,
      initialStockCode: opts?.stockCode ?? '#01',
      initialPatternId: 'BOX_CONSOLIDATION',
      requireFollowToTrade: opts?.requireFollowToTrade ?? true,
      nowFn: () => now,
      rng: () => 0.5,
      onEffect: (fx) => effects.push(fx),
    });

    return {
      session,
      repo,
      effects,
      getNow: () => now,
      advance: (ms: number) => {
        now += ms;
        return now;
      },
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
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('P0 #1: Follow-gate allows followStatus===undefined pass-through (no fake bonus) while still gating explicit followStatus===0', () => {
    const { session, effects, getNow, advance } = createSession({ requireFollowToTrade: true });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    // Viewer from skmcj/dycast or Tampermonkey DOM (followStatus omitted -> undefined)
    const existingFollower = makeUser('7315000000000000001', '老粉油猴哥', {
      followStatus: undefined,
    });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'fg_undef_buy',
      source: 'browser-ingest',
      timestamp: getNow(),
      user: existingFollower,
      content: '1',
    });

    const tr = session.getTrader(existingFollower.userId)!;
    expect(tr.isFollower).toBe(true);
    expect(tr.zone).toBe('BULL');
    expect(tr.position?.side).toBe('LONG');
    // No fake follow bonus forged!
    expect(tr.vaultScore).toBe(0);
    expect(tr.roundStartEquity).toBe(ECONOMY.INITIAL_SCORE);
    expect(effects.some((fx) => fx.type === 'FOLLOW_JOIN')).toBe(false);

    // If they genuinely click FOLLOW later, they STILL receive their legitimate one-time +200 bonus!
    advance(2000);
    session.handleLiveEvent({
      type: 'FOLLOW',
      msgId: 'fg_real_follow',
      source: 'browser-ingest',
      timestamp: getNow(),
      user: existingFollower,
    });
    expect(tr.vaultScore).toBe(ECONOMY.FOLLOW_BONUS_SCORE);
    expect(effects.some((fx) => fx.type === 'FOLLOW_JOIN')).toBe(true);

    // Explicit followStatus === 0 (without fansClubLit / claimedFollowAt) MUST still be gated
    const unfollowed = makeUser('7315000000000000002', '纯路人未关注', { followStatus: 0 });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'fg_zero_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: unfollowed,
      content: '1',
    });
    const trZero = session.getTrader(unfollowed.userId)!;
    expect(trZero.isFollower).toBe(false);
    expect(trZero.zone).toBe('CASH');
    expect(trZero.position).toBeNull();
  });

  it('P0 #2: Revive draws partial vault first (zero soft-lock), small positions do not 250ms insta-wipe, and low-cash Gift Shield floors safely above rooftop threshold', () => {
    const { session, repo, getNow, advance } = createSession({ stockCode: '#02' }); // MAIN ±10%
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    // Pre-seed a returning player with 1,495 balance -> buyIn=1,000, vault=495 (< targetRevive=500)
    const uid = '7315000000000000010';
    repo.stageWalletMutation({
      canonicalId: `uid:${uid}`,
      identityTier: 'UID',
      numericUid: uid,
      nickname: '金库软锁测试',
      balance: 1_495,
      peakBalance: 1_495,
      lifetimeTradingPnl: 495,
      totalBailoutReceived: 0,
      fansClubLevel: 0,
      dailyBailoutCount: 0,
      seasonId: 1,
      careerExp: 100,
      totalRounds: 1,
      bestRoundRoi: 0.5,
      championships: 0,
      top3Count: 0,
      liquidationCount: 0,
      winStreak: 1,
      badges: [],
      firstSeenAt: getNow() - 60_000,
      lastActiveAt: getNow() - 10_000,
      updatedAt: getNow() - 10_000,
    });
    repo.flushDirtyWallets();

    const user = makeUser(uid, '金库软锁测试', { followStatus: 1 });
    session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'rev_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user,
      content: '11',
    });

    const trader = session.getTrader(uid)!;
    expect(trader.vaultScore).toBe(495);

    // Liquidate to Mountain
    session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
    expect(trader.onRooftop).toBe(true);
    expect(trader.zone).toBe('ROOFTOP');

    // Revive via timer -> MUST draw 495 from vault + 5 temp top-up -> cash === 500 (NEVER 5!)
    advance(ECONOMY.COOLDOWN_MS + 1000);
    session.tick(getNow());
    expect(trader.onRooftop).toBe(false);
    expect(trader.vaultScore).toBe(0);
    expect(trader.cash).toBe(ECONOMY.REVIVE_SCORE);

    // Player immediately enters `1` and survives ticks cleanly!
    advance(1500);
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'rev_reopen',
      source: 'dyhub',
      timestamp: getNow(),
      user,
      content: '1',
    });
    expect(trader.position).not.toBeNull();
    advance(250);
    session.tick(getNow());
    expect(trader.onRooftop).toBe(false);
    expect(trader.position).not.toBeNull();

    // Test low-cash Gift Shield save on small all-in margin (margin <= 133):
    const shieldUser = makeUser('7315000000000000011', '小额护盾侠', { followStatus: 1 });
    session.nudgePrice({ preset: 'BREAK_BOARD' }, getNow());
    session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'sh_open1',
      source: 'dyhub',
      timestamp: getNow(),
      user: shieldUser,
      content: '1',
    });
    const shTrader = session.getTrader(shieldUser.userId)!;
    // Simulate small remaining margin (100) with 0 cash and Gift Shield active
    shTrader.cash = 0;
    shTrader.position!.margin = 100;
    shTrader.position!.notional = 920;
    shTrader.position!.shares = 920 / shTrader.position!.entryPrice;
    shTrader.hasGiftShield = true;

    session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
    expect(shTrader.hasGiftShield).toBe(false);
    expect(shTrader.onRooftop).toBe(false);
    // Saved above ROOFTOP_SCORE_THRESHOLD + 20 (80)!
    expect(shTrader.cash).toBeGreaterThanOrEqual(ECONOMY.ROOFTOP_SCORE_THRESHOLD + 20);

    // Also verify fresh small position (50 margin, 0 cash) does NOT 250ms insta-wipe on flat tick!
    shTrader.cash = 50;
    advance(2000);
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'sh_small_reopen',
      source: 'dyhub',
      timestamp: getNow(),
      user: shieldUser,
      content: '1',
    });
    expect(shTrader.position).not.toBeNull();
    advance(250);
    session.tick(getNow());
    expect(shTrader.onRooftop).toBe(false);
    expect(shTrader.position).not.toBeNull();
  });

  it('P0 #3: 150-viewer ENTER burst NEVER hijacks active BULL/BEAR traders or recent `查` users out of snapshot.traders (120 pool)', () => {
    const { session, getNow, advance } = createSession();
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    // 100 real Bulls + 100 real Bears
    for (let i = 0; i < 100; i++) {
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: `bull_${i}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: makeUser(`7316000000000001${String(i).padStart(3, '0')}`, `多头真人${i}`, {
          followStatus: 1,
        }),
        content: '1',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: `bear_${i}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: makeUser(`7316000000000002${String(i).padStart(3, '0')}`, `空头真人${i}`, {
          followStatus: 1,
        }),
        content: '2',
      });
    }

    // 5 real users in CASH type `查` (QUERY)
    const queryIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const uid = `7316000000000003${String(i).padStart(3, '0')}`;
      queryIds.push(`uid:${uid}`);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: `qry_${i}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: makeUser(uid, `查分观众${i}`, { followStatus: 1 }),
        content: '查',
      });
    }

    // 150 fresh passive ENTERs arrive 1 second later
    advance(1000);
    for (let i = 0; i < 150; i++) {
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: `enter_flood_${i}`,
        source: 'dyhub',
        timestamp: getNow() + i,
        user: makeUser(`7316000000000004${String(i).padStart(3, '0')}`, `围观过客${i}`, {
          followStatus: 1,
        }),
        enterAction: 1,
      });
    }

    const snap = session.getSnapshot(undefined, undefined, getNow() + 200);
    expect(snap.traders).toHaveLength(ECONOMY.MAX_VISIBLE_AVATARS);

    const bulls = snap.traders.filter((t) => t.zone === 'BULL');
    const bears = snap.traders.filter((t) => t.zone === 'BEAR');
    const cash = snap.traders.filter((t) => t.zone === 'CASH');

    expect(cash.length).toBeLessThanOrEqual(14);
    expect(bulls.length).toBeGreaterThanOrEqual(45);
    expect(bears.length).toBeGreaterThanOrEqual(45);

    // All 5 `查` users remain visible in snapshot.traders despite 150 newer ENTERs!
    const visibleIds = new Set(snap.traders.map((t) => t.userId));
    for (const qId of queryIds) {
      expect(visibleIds.has(qId)).toBe(true);
    }
  });

  it('P0 #4: Dynamic flowDepth prevents 500-visitor 60/40 saturation while keeping paid gifts (跑车) clearly impactful', () => {
    const t0 = 1_700_000_000_000;
    const stock = STOCK_CATALOG.find((s) => s.board === 'MAIN')!;
    const zeroNoise = () => 0.5;

    // 500-visitor 60/40 split: 300 Bulls (300k score) vs 200 Bears (200k score)
    const engineNoGift = new MarketEngine(stock, t0, zeroNoise, {
      preseedCandles: 0,
      initialPatternId: 'BOX_CONSOLIDATION',
    });
    const engineWithGift = new MarketEngine(stock, t0, zeroNoise, {
      preseedCandles: 0,
      initialPatternId: 'BOX_CONSOLIDATION',
    });

    for (const eng of [engineNoGift, engineWithGift]) {
      eng.setActiveHoldersTelemetry(300, 200, 300_000, 200_000);
    }

    const sportsCar = resolveGiftEffectRule('跑车', 1_200, 1);
    let now = t0;
    let saturatedTicks = 0;

    // Run 80 ticks (20s) of 60/40 visitor flow; fire 跑车 on engineWithGift at tick 10
    for (let i = 0; i < 80; i++) {
      now += TIMING.TICK_MS;
      for (const eng of [engineNoGift, engineWithGift]) {
        // Balanced 60/40 per-tick flow from 500 visitors
        eng.recordOrderFlow('BUY', 15_000, true, now);
        eng.recordOrderFlow('SELL', 10_000, true, now);
      }
      if (i === 10) {
        engineWithGift.scheduleGiftFlow('BUY', sportsCar, 1, now);
      }
      engineNoGift.tick(now, 'MORNING_SESSION');
      engineWithGift.tick(now, 'MORNING_SESSION');

      // Check crowd delta isn't permanently saturated (max crowd tick on MAIN is 0.4 * MAX_ORDER_TICK_IMPACT * 1.18 * 100%)
      const maxMainCrowdPct = ECONOMY.CROWD_FLOW_WEIGHT * ECONOMY.MAX_ORDER_TICK_IMPACT * 1.18 * 100;
      const crowdPct = Math.abs(engineNoGift.getOrderFlowTelemetry(now).lastCrowdDeltaPct);
      if (crowdPct > maxMainCrowdPct * 0.9) {
        saturatedTicks += 1;
      }
    }

    // ZERO permanent saturation on 500-viewer 60/40 crowd!
    expect(saturatedTicks).toBe(0);
    expect(engineNoGift.limitStatus.state).toBe('NORMAL');
    // Paid 跑车 gift stays clearly felt above the 500-visitor baseline without instasealing!
    expect(engineWithGift.currentPrice).toBeGreaterThan(engineNoGift.currentPrice + 0.5);
    expect(engineWithGift.limitStatus.state).toBe('NORMAL');
  });

  it('P0 #5: 2,000 cap — pure ENTER never evicts materialized humans, flat human realized profits persist on eviction, and hard cap never overflows', () => {
    const { session, repo, getNow, advance } = createSession({ stockCode: '#01' });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    // 1. Seed 1,999 positioned humans + 1 flat materialized human who locked in real profit via `3` 落袋
    const profitUid = '7317000000000000001';
    const profitUser = makeUser(profitUid, '落袋锁盈王', { followStatus: 1 });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'p5_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: profitUser,
      content: '1',
    });
    session.nudgePrice({ deltaPct: 0.08 }, getNow()); // +8% -> big profit
    advance(2000);
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'p5_close',
      source: 'dyhub',
      timestamp: getNow(),
      user: profitUser,
      content: '3',
    });
    const profitTrader = session.getTrader(profitUid)!;
    const lockedCash = profitTrader.cash;
    expect(lockedCash).toBeGreaterThan(1_200);
    expect(profitTrader.position).toBeNull();

    // Fill remaining 1,999 slots with positioned real humans
    for (let i = 0; i < ECONOMY.MAX_ACTIVE_TRADERS - 1; i++) {
      const uid = `73170000000001${String(i).padStart(5, '0')}`;
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: `p5_pos_${i}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: makeUser(uid, `持仓真人${i}`, { followStatus: 1 }),
        content: i % 2 === 0 ? '1' : '2',
      });
    }
    expect(session.traderCount).toBe(ECONOMY.MAX_ACTIVE_TRADERS);

    // 2. 50 pure ENTER events MUST NOT evict the flat materialized human or grow traders > 2,000!
    advance(5000);
    for (let i = 0; i < 50; i++) {
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: `p5_enter_${i}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: makeUser(`73170000000002${String(i).padStart(5, '0')}`, `进场过客${i}`, {
          followStatus: 1,
        }),
        enterAction: 1,
      });
    }
    expect(session.traderCount).toBe(ECONOMY.MAX_ACTIVE_TRADERS);
    expect(session.getTrader(profitUid)).toBeDefined();
    expect(session.spectatorCount).toBeGreaterThanOrEqual(50);

    // 3. New active trader (`CHAT '1'`) evicts flat human `profitUid` -> locked-in profit MUST persist!
    const newcomer = makeUser('7317000000000999991', '新进场盘手', { followStatus: 1 });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'p5_newcomer_1',
      source: 'dyhub',
      timestamp: getNow(),
      user: newcomer,
      content: '1',
    });
    expect(session.traderCount).toBe(ECONOMY.MAX_ACTIVE_TRADERS);
    expect(session.getTrader(profitUid)).toBeUndefined();
    expect(session.getTrader(newcomer.userId)).toBeDefined();

    // Flush & verify locked-in profit was persisted to SQLite!
    repo.flushDirtyWallets();
    const persistedWallet = repo.peekWallet(
      repo.resolveIdentity(profitUser, 'dyhub', 'check')
    );
    expect(persistedWallet).not.toBeNull();
    expect(persistedWallet!.balance).toBeCloseTo(lockedCash, 1);

    // 4. Now ALL 2,000 slots are positioned real humans -> another active newcomer MUST NOT overflow cap!
    const overflowUser = makeUser('7317000000000999992', '超容溢出盘手', { followStatus: 1 });
    const accepted = session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'p5_overflow',
      source: 'dyhub',
      timestamp: getNow(),
      user: overflowUser,
      content: '1',
    });
    expect(accepted).toBe(false);
    expect(session.traderCount).toBe(ECONOMY.MAX_ACTIVE_TRADERS);
  });

  it('P0 #6: Long-hold Round Champion over full 15-min round survives rollover into Round 2 without idle pruning', () => {
    const { session, getNow, advance } = createSession({ stockCode: '#01' });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    const champ = makeUser('7318000000000000001', '十五分长拿冠军', { followStatus: 1 });
    // Enters once at t=0 and holds untouched for the full 15+ min round
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'champ_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: champ,
      content: '1',
    });
    session.nudgePrice({ deltaPct: 0.1 }, getNow());

    // Simulate > 15 min passing without further commands, then settle & start Round 2
    advance(920_000);
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
    advance(25_000);
    session.controlRound({ action: 'NEXT_ROUND' }, getNow());

    const champRound2 = session.getTrader(champ.userId);
    expect(champRound2).toBeDefined();
    expect(champRound2!.totalScore).toBeGreaterThan(1_300);
  });

  it('P0 #7 & #10 & P1 #12: Simulator OFF purges bots, GO_LIVE_CLEAN clears bots & host test users, browser-ingest heartbeat & 35s timeout are truthful, console logs throttled <= 10Hz', async () => {
    const server = createLiveStockServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      autoStartLoop: false,
      simulatorConfig: { enabled: true, targetBotCount: 30 },
    });
    servers.push(server);
    const { port } = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsBase = `ws://127.0.0.1:${port}`;

    expect(server.simulator.getBotCount()).toBeGreaterThan(0);
    expect(server.session.getAllTraders().some((t) => t.isBot)).toBe(true);

    // Add 1 real viewer (persisted) + 1 host rehearsal user
    server.session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'real_u1_buy',
      source: 'dyhub',
      timestamp: Date.now(),
      user: makeUser('7319000000000000001', '真实大佬', { followStatus: 1 }),
      content: '1',
    });
    await fetch(`${baseUrl}/api/host/inject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'CHAT',
        userId: 'host_guest_99',
        nickname: '彩排测试号',
        content: '2',
      }),
    });
    server.careerRepo.flushDirtyWallets();
    expect(server.careerRepo.getWalletCount()).toBe(1);

    // 1. Toggle Simulator OFF -> auto-purges all bots!
    const simOff = await fetch(`${baseUrl}/api/host/simulator`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    }).then((r) => r.json());
    expect(simOff.ok).toBe(true);
    expect(simOff.data.enabled).toBe(false);
    expect(simOff.data.purgedBots).toBeGreaterThan(0);
    expect(server.simulator.getBotCount()).toBe(0);
    expect(server.session.getAllTraders().filter((t) => t.isBot)).toHaveLength(0);
    // Real viewer preserved!
    expect(server.session.getTrader('7319000000000000001')).toBeDefined();

    // 2. Re-enable simulator then fire 1-click GO_LIVE_CLEAN on /api/host/control
    await fetch(`${baseUrl}/api/host/simulator`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(server.simulator.getBotCount()).toBeGreaterThan(0);

    const goLive = await fetch(`${baseUrl}/api/host/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'GO_LIVE_CLEAN', includeHostTestUsers: true }),
    }).then((r) => r.json());
    expect(goLive.ok).toBe(true);
    expect(goLive.data.purgedBots).toBeGreaterThan(0);
    expect(goLive.data.purgedTestUsers).toBeGreaterThanOrEqual(1);
    expect(goLive.data.snapshot).toBeDefined();
    expect(goLive.data.snapshot.roundStartedAt).toBeGreaterThan(0);
    expect(server.simulator.getConfig().enabled).toBe(false);
    expect(server.simulator.getBotCount()).toBe(0);
    expect(server.session.getAllTraders().filter((t) => t.isBot)).toHaveLength(0);
    expect(server.session.getTrader('host_guest_99')).toBeUndefined();
    // Real viewer SQLite wallet still intact!
    expect(server.careerRepo.getWalletCount()).toBe(1);

    // 3. Truthful browser-ingest connection status + heartbeat + 35s timeout
    const cfgRes = await fetch(`${baseUrl}/api/bridge/configure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adapter: 'browser-ingest' }),
    }).then((r) => r.json());
    expect(cfgRes.ok).toBe(true);
    expect(cfgRes.data.state).toBe('CONNECTING');
    expect(cfgRes.data.verifiedLiveFrame).toBe(false);
    expect(cfgRes.data.lastError).toContain('等待 Chrome 油猴心跳');

    // Heartbeat with dom_observers: 0, hook_mode: 'none' stays CONNECTING
    const hbEmpty = await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [{ message_type: 'heartbeat', dom_observers: 0, hook_mode: 'none' }],
      }),
    }).then((r) => r.json());
    expect(hbEmpty.ok).toBe(true);
    expect(hbEmpty.data.heartbeats).toBe(1);
    expect(hbEmpty.data.received).toBe(0);
    const stEmpty = server.getBridgeStatus();
    expect(stEmpty.state).toBe('CONNECTING');
    expect(stEmpty.verifiedLiveFrame).toBe(false);
    expect(stEmpty.domObservers).toBe(0);

    // Heartbeat with dom_observers: 2, hook_mode: 'hybrid' -> flips to CONNECTED + verifiedLiveFrame: true
    await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [
          { message_type: 'heartbeat', room_id: '738001', dom_observers: 2, hook_mode: 'hybrid' },
        ],
      }),
    });
    const stReady = server.getBridgeStatus();
    expect(stReady.state).toBe('CONNECTED');
    expect(stReady.verifiedLiveFrame).toBe(true);
    expect(stReady.domObservers).toBe(2);
    expect(stReady.hookMode).toBe('hybrid');
    expect(stReady.lastHeartbeatAt).toBeGreaterThan(0);

    // Heartbeat staleness timeout (> 35s) drops back to CONNECTING
    const stStale = server.getBridgeStatus((stReady.lastHeartbeatAt ?? Date.now()) + 36_000);
    expect(stStale.state).toBe('CONNECTING');
    expect(stStale.verifiedLiveFrame).toBe(false);
    expect(stStale.lastError).toContain('油猴心跳超时');

    // Real event via /api/bridge/ingest flips back to CONNECTED + verifiedLiveFrame: true
    await fetch(`${baseUrl}/api/bridge/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message_type: 'text',
        msg_id: 'live_msg_1',
        user_id: '7319000000000000009',
        user_nickName: '真机观众',
        content: '1',
      }),
    });
    const stLive = server.getBridgeStatus();
    expect(stLive.state).toBe('CONNECTED');
    expect(stLive.verifiedLiveFrame).toBe(true);
    expect(stLive.lastEventAt).toBeGreaterThan(0);

    // 4. Console WS event_log throttling <= 10Hz under 60-event burst
    const consoleWs = new WebSocket(`${wsBase}/ws/console`);
    sockets.push(consoleWs);
    await waitForOpen(consoleWs);
    await new Promise((r) => setTimeout(r, 40));

    let consoleLogFrames = 0;
    consoleWs.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as ServerToClientMessage;
      if (parsed.type === 'console:event_log') {
        consoleLogFrames += 1;
      }
    });

    const burstTs = Date.now();
    for (let i = 0; i < 60; i++) {
      server.session.handleLiveEvent(
        {
          type: 'ENTER',
          msgId: `console_burst_${i}`,
          source: 'browser-ingest',
          timestamp: burstTs,
          user: makeUser(`73190000000001${String(i).padStart(5, '0')}`, `涌入观众${i}`),
          enterAction: 1,
        },
        burstTs
      );
    }
    await new Promise((r) => setTimeout(r, 150));
    expect(consoleLogFrames).toBeLessThanOrEqual(10);
  });

  it('P0 #8: Busted Bear sending 跑车 from Mountain supports BEARS and revives Bear teammates (never enemy Bulls)', () => {
    const { session, effects, getNow, advance } = createSession({ stockCode: '#02' }); // MAIN ±10%
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    const bear1 = makeUser('7318100000000000001', '空军一号', { followStatus: 1 });
    const bear2 = makeUser('7318100000000000002', '空军二号', { followStatus: 1 });

    // Both enter full 2-unit SHORT (`22`) at floor (-10%), then surge to ceiling (+10%) -> both bust to ROOFTOP!
    session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'b1_short',
      source: 'dyhub',
      timestamp: getNow(),
      user: bear1,
      content: '22',
    });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'b2_short',
      source: 'dyhub',
      timestamp: getNow(),
      user: bear2,
      content: '22',
    });

    session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
    expect(session.getTrader(bear1.userId)!.onRooftop).toBe(true);
    expect(session.getTrader(bear2.userId)!.onRooftop).toBe(true);

    // bear1 sends 跑车 (normally Bull-default if never traded) -> MUST resolve to SHORT (BEAR)!
    advance(1000);
    session.handleLiveEvent({
      type: 'GIFT',
      msgId: 'bear_car_gift',
      source: 'dyhub',
      timestamp: getNow(),
      user: bear1,
      giftId: 'car',
      giftName: '跑车',
      count: 1,
      diamondCount: 1_200,
      totalDiamonds: 1_200,
    });

    const giftFx = effects.filter((e) => e.type === 'GIFT_SPECTACLE').pop();
    expect(giftFx?.side).toBe('SHORT');
    // Both Bear teammates revived from Mountain!
    expect(session.getTrader(bear1.userId)!.onRooftop).toBe(false);
    expect(session.getTrader(bear2.userId)!.onRooftop).toBe(false);
    // Bear Like Cannon charged (not Bull)!
    const snap = session.getSnapshot();
    expect(snap.likeCannon.bearLikes).toBeGreaterThan(0);
    expect(snap.likeCannon.bullLikes).toBe(0);
  });

  it('P0 #9: Gifts arriving during 20s SETTLEMENT carry shield, crown, bonus capital, and opening flow into the next round', () => {
    const { session, effects, getNow, advance } = createSession({ stockCode: '#01' });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());

    const whale = makeUser('7318200000000000001', '结算期大哥', { followStatus: 1 });
    session.handleLiveEvent({
      type: 'GIFT',
      msgId: 'settle_gift_car',
      source: 'dyhub',
      timestamp: getNow(),
      user: whale,
      giftId: 'car',
      giftName: '跑车',
      count: 1,
      diamondCount: 1_200,
      totalDiamonds: 1_200,
    });

    // Visual celebration fired immediately during SETTLEMENT
    const giftFx = effects.find((e) => e.type === 'GIFT_SPECTACLE');
    expect(giftFx).toBeDefined();
    expect(containsForbiddenStageText(giftFx!.title)).toBe(false);
    expect(containsForbiddenStageText(giftFx!.subtitle ?? '')).toBe(false);

    // Advance into Round 2 -> queued perks MUST automatically apply!
    advance(21_000);
    session.controlRound({ action: 'NEXT_ROUND' }, getNow());

    const traderR2 = session.getTrader(whale.userId)!;
    expect(traderR2.hasGiftShield).toBe(true);
    expect(traderR2.isMarketMaker).toBe(true);
    // Option B: unpositioned settlement spectator gift credits +800 permanently (totalScore >= 1,800) with ZERO directional market bias!
    expect(traderR2.totalScore).toBeGreaterThanOrEqual(1_800);
    expect(traderR2.vaultScore).toBeGreaterThanOrEqual(800);

    advance(250);
    session.tick(getNow());
    expect(session.marketEngine.getOrderFlowTelemetry(getNow()).windowBuyPower).toBe(0);
  });

  it('P1 #11, #12, #13: Adaptive Like Cannon target, ENTER effect throttling, and `查` cooldown exemption + compact <=18-char format', () => {
    const { session, effects, getNow, advance } = createSession({ stockCode: '#01' });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    // 1. 80 rapid ENTERs in 100ms -> throttled to at most 1 TRADER_ENTER effect & 1 ENTER feed item!
    for (let i = 0; i < 80; i++) {
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: `thr_enter_${i}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: makeUser(`73183000000001${String(i).padStart(5, '0')}`, `进场甲${i}`, {
          followStatus: 1,
        }),
        enterAction: 1,
      });
    }
    expect(effects.filter((e) => e.type === 'TRADER_ENTER')).toHaveLength(1);
    expect(session.getSnapshot().tradeFeed.filter((f) => f.kind === 'ENTER')).toHaveLength(1);

    // 2. 100 active positioned traders -> adaptive likeCannon targetLikes = 140 + 100 * 5 = 640!
    for (let i = 0; i < 100; i++) {
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: `ad_pos_${i}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: makeUser(`73183000000002${String(i).padStart(5, '0')}`, `参战乙${i}`, {
          followStatus: 1,
        }),
        content: i % 2 === 0 ? '1' : '2',
      });
    }
    expect(session.getSnapshot().likeCannon.targetLikes).toBe(640);

    // 3. `查` (QUERY) works immediately 100ms after `1` (exempt from trade cooldown!), compact <= 18 chars, 500ms own cooldown
    const qUser = makeUser('7318300000000999999', '极速查分侠', { followStatus: 1 });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'q_buy_1',
      source: 'dyhub',
      timestamp: getNow(),
      user: qUser,
      content: '1',
    });
    advance(100);
    const qAccepted = session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'q_immediate',
      source: 'dyhub',
      timestamp: getNow(),
      user: qUser,
      content: '查',
    });
    expect(qAccepted).toBe(true);

    const qTrader = session.getTrader(qUser.userId)!;
    expect(qTrader.lastActionKind).toBe('QUERY');
    expect(qTrader.lastActionText?.startsWith('📊')).toBe(true);
    expect(qTrader.lastActionText).toContain(`#${formatShortViewerId(qUser.userId)}`);
    expect(Array.from(qTrader.lastActionText ?? '').length).toBeLessThanOrEqual(18);
    expect(containsForbiddenStageText(qTrader.lastActionText ?? '')).toBe(false);

    // Within 500ms, 2nd `查` is rate-limited; after 550ms it succeeds!
    advance(200);
    expect(
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'q_too_fast',
        source: 'dyhub',
        timestamp: getNow(),
        user: qUser,
        content: '查',
      })
    ).toBe(false);

    advance(400);
    expect(
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'q_ok_again',
        source: 'dyhub',
        timestamp: getNow(),
        user: qUser,
        content: '查',
      })
    ).toBe(true);
  });

  it('P1 #14: Single-shot 1x gift without explicit groupId is NEVER dropped on 2nd/3rd send (>2s apart or with repeat_end)', () => {
    const tracker = new GiftComboTracker();
    const t0 = 1_700_000_000_000;

    // 1. Fiber sends gift_repeat_end: false without group_id, 5s & 9s apart -> ALL 3 MUST emit delta=1!
    const ev1 = parseHttpIngestBody(
      {
        message_type: 'gift',
        msg_id: 'ss_1',
        user_id: '7318400000000000001',
        user_nickName: '单发小心心哥',
        gift_id: '5655',
        gift_name: '小心心',
        gift_diamond_count: 1,
        gift_combo_count: 1,
        gift_repeat_end: false,
      },
      tracker,
      t0
    );
    const ev2 = parseHttpIngestBody(
      {
        message_type: 'gift',
        msg_id: 'ss_2',
        user_id: '7318400000000000001',
        user_nickName: '单发小心心哥',
        gift_id: '5655',
        gift_name: '小心心',
        gift_diamond_count: 1,
        gift_combo_count: 1,
        gift_repeat_end: false,
      },
      tracker,
      t0 + 5_000
    );
    const ev3 = parseHttpIngestBody(
      {
        message_type: 'gift',
        msg_id: 'ss_3',
        user_id: '7318400000000000001',
        user_nickName: '单发小心心哥',
        gift_id: '5655',
        gift_name: '小心心',
        gift_diamond_count: 1,
        gift_combo_count: 1,
        gift_repeat_end: false,
      },
      tracker,
      t0 + 9_000
    );

    expect(ev1).toHaveLength(1);
    expect(ev2).toHaveLength(1);
    expect(ev3).toHaveLength(1);
    expect(ev1[0].type === 'GIFT' && ev1[0].count).toBe(1);
    expect(ev2[0].type === 'GIFT' && ev2[0].count).toBe(1);
    expect(ev3[0].type === 'GIFT' && ev3[0].count).toBe(1);

    // 2. Rapid separate single-shot sends with gift_repeat_end: true (500ms apart) BOTH emit delta=1!
    const r1 = parseHttpIngestBody(
      {
        message_type: 'gift',
        msg_id: 're_1',
        user_id: '7318400000000000002',
        user_nickName: '连点单发姐',
        gift_id: '5655',
        gift_name: '小心心',
        gift_diamond_count: 1,
        gift_combo_count: 1,
        gift_repeat_end: true,
      },
      tracker,
      t0
    );
    const r2 = parseHttpIngestBody(
      {
        message_type: 'gift',
        msg_id: 're_2',
        user_id: '7318400000000000002',
        user_nickName: '连点单发姐',
        gift_id: '5655',
        gift_name: '小心心',
        gift_diamond_count: 1,
        gift_combo_count: 1,
        gift_repeat_end: true,
      },
      tracker,
      t0 + 500
    );
    expect(r1).toHaveLength(1);
    expect(r2).toHaveLength(1);

    // Heartbeat parser handles both single object and envelope
    const hbs = extractBrowserIngestHeartbeats(
      { message_type: 'heartbeat', dom_observers: 3, hook_mode: 'fiber', room_id: '999' },
      t0
    );
    expect(hbs).toHaveLength(1);
    expect(hbs[0]).toMatchObject({ domObservers: 3, hookMode: 'fiber', roomId: '999' });
  });

  it('P1 #15: Server restart seeds roundId from SQLite (zero wallet_ledger idempotency collisions) and populates snapshot.roundStartedAt', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-round-persist-'));
    tempDirs.push(tmp);
    const dbFile = path.join(tmp, 'restart.db');

    const { session: s1, repo: r1, getNow, advance } = createSession({
      dbPath: dbFile,
      stockCode: '#02',
    });
    expect(s1.currentRoundId).toBe(1);
    expect(s1.getSnapshot().roundStartedAt).toBe(getNow());

    // Settle Round 1 & Round 2
    const u = makeUser('7318500000000000001', '重启持久化测试', { followStatus: 1 });
    s1.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());
    s1.handleLiveEvent({
      type: 'CHAT',
      msgId: 'rst_1',
      source: 'dyhub',
      timestamp: getNow(),
      user: u,
      content: '1',
    });
    s1.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
    advance(25_000);
    s1.controlRound({ action: 'NEXT_ROUND' }, getNow());
    expect(s1.currentRoundId).toBe(2);
    s1.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
    r1.flushDirtyWallets();
    r1.close();

    // Reopen fresh session on same SQLite DB -> MUST resume at roundId = 3!
    const r2 = new CareerRepository(dbFile);
    repos.push(r2);
    expect(r2.getLastRoundId()).toBe(2);

    const restartTs = getNow() + 60_000;
    const s2 = new GameSessionManager({
      careerRepo: r2,
      initialStockCode: '#02',
      nowFn: () => restartTs,
      rng: () => 0.5,
    });
    expect(s2.currentRoundId).toBe(3);
    expect(s2.getSnapshot().roundStartedAt).toBe(restartTs);
  });

  it('VOLATILITY MODERATION BENCHMARKS #1 & #2: 100 and 500 real humans simultaneously typing `1` produce crisp moderate climbs with ZERO limit-up seals on #01 (±20%) & #02 (±10%)', () => {
    const runSimultaneousBuyBurst = (stockCode: '#01' | '#02', humanCount: number) => {
      const { session, getNow, advance } = createSession({
        stockCode,
        requireFollowToTrade: false,
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const burstTs = getNow();
      for (let i = 0; i < humanCount; i++) {
        const uid = `7391${stockCode === '#01' ? '01' : '02'}${String(humanCount).padStart(4, '0')}${String(i).padStart(6, '0')}`;
        session.handleLiveEvent(
          {
            type: 'CHAT',
            msgId: `burst_${stockCode}_${humanCount}_${i}`,
            source: 'dyhub',
            timestamp: burstTs,
            user: makeUser(uid, `多头真人${i}`, { followStatus: 1 }),
            content: '1',
          },
          burstTs
        );
      }

      let peakChangePct = 0;
      let everSealed = false;
      for (let t = 0; t < 120; t++) {
        advance(TIMING.TICK_MS);
        session.tick(getNow());
        const eng = session.marketEngine;
        if (eng.changePct > peakChangePct) peakChangePct = eng.changePct;
        if (eng.limitStatus.state !== 'NORMAL') everSealed = true;
      }

      return { peakChangePct, everSealed, finalState: session.marketEngine.limitStatus.state };
    };

    // Benchmark 1: 100 real humans simultaneously typing `1`
    const b100Chinext = runSimultaneousBuyBurst('#01', 100);
    const b100Main = runSimultaneousBuyBurst('#02', 100);
    expect(b100Chinext.everSealed).toBe(false);
    expect(b100Chinext.peakChangePct).toBeGreaterThan(0.004);
    expect(b100Chinext.peakChangePct).toBeLessThan(0.065);
    expect(b100Main.everSealed).toBe(false);
    expect(b100Main.peakChangePct).toBeGreaterThan(0.004);
    expect(b100Main.peakChangePct).toBeLessThan(0.045);

    // Benchmark 2: 500 real humans simultaneously typing `1`
    const b500Chinext = runSimultaneousBuyBurst('#01', 500);
    const b500Main = runSimultaneousBuyBurst('#02', 500);
    expect(b500Chinext.everSealed).toBe(false);
    expect(b500Chinext.peakChangePct).toBeGreaterThan(0.004);
    expect(b500Chinext.peakChangePct).toBeLessThan(0.075);
    expect(b500Main.everSealed).toBe(false);
    expect(b500Main.peakChangePct).toBeGreaterThan(0.004);
    expect(b500Main.peakChangePct).toBeLessThan(0.055);
  });

  it('VOLATILITY MODERATION BENCHMARKS #3 & #4: 1,000-viewer lively 15m stream & 0-viewer 15m round keep <2% limit-board time (0% on 0-viewer), readable 3s candles, and zero forbidden stage text on #01 & #02', () => {
    const makeSeededRng = (initial: number) => {
      let s = initial >>> 0;
      return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
      };
    };

    for (const [stockCode, maxAvgCandleRange, quietMaxAvgCandleRange, minAutonomousSpan] of [
      ['#01', 0.012, 0.006, 0.025],
      ['#02', 0.008, 0.004, 0.018],
    ] as const) {
      let quietAvgRange = 0;
      let quietTotalSpan = 0;

      // Benchmark 4: 0-viewer 15-minute autonomous TA + Random Event Director round
      {
        let now = 1_700_000_000_000;
        const repo = new CareerRepository(':memory:');
        repos.push(repo);
        const effects: StageEffectEvent[] = [];
        const session = new GameSessionManager({
          careerRepo: repo,
          initialStockCode: stockCode,
          requireFollowToTrade: false,
          nowFn: () => now,
          rng: makeSeededRng(stockCode === '#01' ? 101 : 202),
          onEffect: (fx) => effects.push(fx),
        });
        session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);

        let limitTicks = 0;
        let minPct = 0;
        let maxPct = 0;
        const candleRanges: number[] = [];
        let lastIdx = session.marketEngine.activeCandle.index;

        for (let t = 0; t < 3600; t++) {
          now += TIMING.TICK_MS;
          session.tick(now);
          const eng = session.marketEngine;
          if (eng.limitStatus.state !== 'NORMAL') limitTicks += 1;
          if (eng.changePct < minPct) minPct = eng.changePct;
          if (eng.changePct > maxPct) maxPct = eng.changePct;
          if (eng.activeCandle.index !== lastIdx) {
            lastIdx = eng.activeCandle.index;
            const closed = eng.candles[eng.candles.length - 1];
            if (closed) {
              candleRanges.push((closed.high - closed.low) / Math.max(0.01, closed.open));
            }
          }
        }

        const avgRange =
          candleRanges.reduce((a, b) => a + b, 0) / Math.max(1, candleRanges.length);
        quietAvgRange = avgRange;
        quietTotalSpan = maxPct - minPct;
        expect(limitTicks, `0-viewer 15m ${stockCode} limit pins`).toBe(0);
        expect(quietTotalSpan, `0-viewer 15m ${stockCode} wave span`).toBeGreaterThan(
          minAutonomousSpan
        );
        expect(avgRange, `0-viewer 15m ${stockCode} calm avg 3s candle range`).toBeLessThan(
          quietMaxAvgCandleRange
        );
        for (const fx of effects) {
          expect(containsForbiddenStageText(fx.title)).toBe(false);
          expect(containsForbiddenStageText(fx.subtitle ?? '')).toBe(false);
        }
      }

      // Benchmark 3: 1,000-viewer lively 15-minute stream (65/35 Bull bias + continuous orders + random events + Like Cannons)
      {
        let now = 1_700_000_000_000;
        const orderRng = makeSeededRng(stockCode === '#01' ? 303 : 404);
        const repo = new CareerRepository(':memory:');
        repos.push(repo);
        const effects: StageEffectEvent[] = [];
        const session = new GameSessionManager({
          careerRepo: repo,
          initialStockCode: stockCode,
          requireFollowToTrade: false,
          nowFn: () => now,
          rng: makeSeededRng(stockCode === '#01' ? 304 : 405),
          onEffect: (fx) => effects.push(fx),
        });
        session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);

        const users = Array.from({ length: 1_000 }, (_, i) =>
          makeUser(`7395${stockCode === '#01' ? '01' : '02'}${String(i).padStart(7, '0')}`, `直播盘手${i}`, {
            followStatus: 1,
          })
        );

        let seq = 0;
        let limitTicks = 0;
        let activeBuyersSum = 0;
        let activeSellersSum = 0;
        let activeBattleTicks = 0;
        const candleRanges: number[] = [];
        let lastIdx = session.marketEngine.activeCandle.index;

        for (let t = 0; t < 3600; t++) {
          now += TIMING.TICK_MS;
          const ordersPerTick = t < 160 ? 6 : 3;
          for (let k = 0; k < ordersPerTick; k++) {
            const u = users[Math.floor(orderRng() * users.length)];
            const tr = session.getTrader(u.userId);
            const wantBull = orderRng() < 0.65;
            const cmd = tr?.position && orderRng() < 0.3 ? '3' : wantBull ? '1' : '2';
            session.handleLiveEvent(
              {
                type: 'CHAT',
                msgId: `stream_${stockCode}_${++seq}`,
                source: 'dyhub',
                timestamp: now,
                user: u,
                content: cmd,
              },
              now
            );
          }
          if (t % 2 === 0) {
            const u = users[Math.floor(orderRng() * users.length)];
            session.handleLiveEvent(
              {
                type: 'LIKE',
                msgId: `like_${stockCode}_${++seq}`,
                source: 'dyhub',
                timestamp: now,
                user: u,
                count: 10,
              },
              now
            );
          }
          session.tick(now);
          const eng = session.marketEngine;
          if (session.currentPhase !== 'SETTLEMENT') {
            activeBattleTicks += 1;
            const flow = eng.getOrderFlowTelemetry(now);
            activeBuyersSum += flow.activeBuyers;
            activeSellersSum += flow.activeSellers;
            if (eng.limitStatus.state !== 'NORMAL') limitTicks += 1;
          }
          if (eng.activeCandle.index !== lastIdx) {
            lastIdx = eng.activeCandle.index;
            const closed = eng.candles[eng.candles.length - 1];
            if (closed) {
              candleRanges.push((closed.high - closed.low) / Math.max(0.01, closed.open));
            }
          }
        }

        const limitBoardRatio = limitTicks / Math.max(1, activeBattleTicks);
        const avgRange =
          candleRanges.reduce((a, b) => a + b, 0) / Math.max(1, candleRanges.length);

        expect(limitBoardRatio, `1000-viewer ${stockCode} limit-board ratio`).toBeLessThan(0.02);
        expect(avgRange, `1000-viewer ${stockCode} avg 3s candle range`).toBeLessThan(
          maxAvgCandleRange
        );
        // 0-viewer empty room MUST stay noticeably calmer than a lively 1,000-viewer battle!
        expect(quietAvgRange, `0-viewer ${stockCode} calmer than 1000-viewer avgBar`).toBeLessThan(
          avgRange * 0.65
        );
        expect(quietTotalSpan).toBeGreaterThan(0);
        // Dominant 65/35 Bull camp clearly reflected across active battle holder telemetry!
        expect(activeBuyersSum).toBeGreaterThan(activeSellersSum * 1.4);
        // Dual Like Cannons & random market events both fired smoothly during the 15-minute stream
        expect(effects.some((fx) => fx.type === 'LIKE_CANNON_FIRE')).toBe(true);
        expect(effects.some((fx) => fx.type === 'MARKET_EVENT' && fx.meta?.isRandom)).toBe(true);
        for (const fx of effects) {
          expect(containsForbiddenStageText(fx.title)).toBe(false);
          expect(containsForbiddenStageText(fx.subtitle ?? '')).toBe(false);
        }
      }
    }
  }, 15_000);

  it('SOLO ROOM REGRESSIONS: 1-viewer `11` visibly lifts K-line over same-seed 0-viewer baseline, and `积分`/`查` replies carry distinct 4-char IDs <= 18 chars with 0 forbidden OCR text', () => {
    const makeSeededRng = (init: number) => {
      let s = init >>> 0;
      return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
      };
    };

    // 1. Solo buyer sending `11` (BUY 1,000) in an empty room visibly lifts price above same-seed 0-viewer baseline without instasealing
    for (const stockCode of ['#01', '#02'] as const) {
      let nowBase = 1_700_000_000_000;
      let nowSolo = 1_700_000_000_000;
      const repoBase = new CareerRepository(':memory:');
      const repoSolo = new CareerRepository(':memory:');
      repos.push(repoBase, repoSolo);

      const baseSession = new GameSessionManager({
        careerRepo: repoBase,
        initialStockCode: stockCode,
        initialPatternId: 'BOX_CONSOLIDATION',
        requireFollowToTrade: false,
        nowFn: () => nowBase,
        rng: makeSeededRng(4242),
      });
      const soloSession = new GameSessionManager({
        careerRepo: repoSolo,
        initialStockCode: stockCode,
        initialPatternId: 'BOX_CONSOLIDATION',
        requireFollowToTrade: false,
        nowFn: () => nowSolo,
        rng: makeSeededRng(4242),
      });
      baseSession.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, nowBase);
      soloSession.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, nowSolo);

      const soloUser: LiveUser = {
        userId: 'host:host_1xcuijb',
        nickname: '测试主播',
        isBot: false,
        followStatus: 1,
      };
      const bought = soloSession.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: `solo_buy_11_${stockCode}`,
          source: 'dyhub',
          timestamp: nowSolo,
          user: soloUser,
          content: '11',
        },
        nowSolo
      );
      expect(bought).toBe(true);

      for (let i = 0; i < 40; i++) {
        nowBase += TIMING.TICK_MS;
        nowSolo += TIMING.TICK_MS;
        baseSession.tick(nowBase);
        soloSession.tick(nowSolo);
        expect(soloSession.marketEngine.limitStatus.state).toBe('NORMAL');
      }

      const lift = soloSession.marketEngine.currentPrice - baseSession.marketEngine.currentPrice;
      expect(lift, `${stockCode} solo 11 lift above 0-viewer baseline`).toBeGreaterThan(
        stockCode === '#01' ? 0.35 : 0.2
      );
      expect(soloSession.marketEngine.currentPrice).toBeLessThan(
        soloSession.marketEngine.limitUpPrice
      );
    }

    // 2. Query with ID: `积分`, `扣积分`, `我的积分`, `查`, `扣查` all produce QUERY bubble <= 18 chars with 4-char ID + SCORE_CHECK auto-reply
    const { session, getNow, advance } = createSession({ stockCode: '#01' });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    const viewers: Array<{ user: LiveUser; phrase: string; expectedShortId: string }> = [
      {
        user: {
          userId: 'host:host_1xcuijb',
          nickname: '主播测试号',
          isBot: false,
          followStatus: 1,
        },
        phrase: '积分',
        expectedShortId: 'UIJB',
      },
      {
        user: makeUser('7318300000000999999', '观众九九九', { followStatus: 1 }),
        phrase: '扣积分',
        expectedShortId: '9999',
      },
      {
        user: makeUser('7318300000000006005', '边界六零零五', { followStatus: 1 }),
        phrase: '我的积分',
        expectedShortId: '6005',
      },
      {
        user: makeUser('7318300000000881234', '查分小能手', { followStatus: 1 }),
        phrase: '扣查',
        expectedShortId: '1234',
      },
    ];

    for (let i = 0; i < viewers.length; i++) {
      advance(1_200);
      const { user, phrase, expectedShortId } = viewers[i];
      const accepted = session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: `q_id_reg_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user,
          content: phrase,
        },
        getNow()
      );
      expect(accepted, `QUERY "${phrase}" accepted`).toBe(true);

      const trader = session.getTrader(user.userId)!;
      expect(trader.lastActionKind).toBe('QUERY');
      expect(trader.lastActionText?.startsWith('📊')).toBe(true);
      expect(trader.lastActionText).toContain(`#${expectedShortId}`);
      expect(Array.from(trader.lastActionText ?? '').length).toBeLessThanOrEqual(18);
      expect(containsForbiddenStageText(trader.lastActionText ?? '')).toBe(false);

      const autoReply = session.getSnapshot().autoReplies?.[0];
      expect(autoReply?.topic).toBe('SCORE_CHECK');
      expect(autoReply?.replyText).toContain(`[ID:${expectedShortId}]`);
      expect(containsForbiddenStageText(autoReply?.replyText ?? '')).toBe(false);
    }

    // Edge case: 4-digit stock-code prefix ID (`6005`) + 2-digit score (`50`) must NEVER trigger 6-digit OCR risk (`600550`)
    const edgeTrader = session.getTrader('7318300000000006005')!;
    edgeTrader.totalScore = 50;
    advance(1_200);
    expect(
      session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: 'q_id_6005_edge',
          source: 'dyhub',
          timestamp: getNow(),
          user: viewers[2].user,
          content: '查',
        },
        getNow()
      )
    ).toBe(true);
    expect(edgeTrader.lastActionKind).toBe('QUERY');
    expect(edgeTrader.lastActionText?.startsWith('📊#6005')).toBe(true);
    expect(Array.from(edgeTrader.lastActionText ?? '').length).toBeLessThanOrEqual(18);
    expect(containsForbiddenStageText(edgeTrader.lastActionText ?? '')).toBe(false);
  });

  it('SKIP_TO_PHASE idempotently guards repeated SETTLEMENT jumps and cleanly opens a new round when jumping out of SETTLEMENT', () => {
    const { session, repo, getNow, advance } = createSession({ stockCode: '#01' });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    const champ = makeUser('7318400000000000001', '防双算冠军', { followStatus: 1 });
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'skip_guard_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user: champ,
        content: '11',
      },
      getNow()
    );
    session.nudgePrice({ deltaPct: 0.05 }, getNow()); // +5.0 pts * 200 = +1,000 profit -> 2,000 total

    advance(5_000);
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
    expect(repo.getRecentRounds(10)).toHaveLength(1);
    const walletAfterFirst = repo.peekWallet(repo.resolveIdentity(champ, 'dyhub'))!;
    expect(walletAfterFirst.totalRounds).toBe(1);
    expect(walletAfterFirst.championships).toBe(1);
    const firstBalance = walletAfterFirst.balance;
    const firstExp = walletAfterFirst.careerExp;
    const firstPnl = walletAfterFirst.lifetimeTradingPnl;
    expect(firstBalance).toBeCloseTo(2_000, 1);

    // Repeating SKIP_TO_PHASE -> SETTLEMENT while already in SETTLEMENT MUST NOT double-settle!
    advance(2_000);
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
    expect(repo.getRecentRounds(10)).toHaveLength(1);
    const walletAfterDup = repo.peekWallet(repo.resolveIdentity(champ, 'dyhub'))!;
    expect(walletAfterDup.totalRounds).toBe(1);
    expect(walletAfterDup.championships).toBe(1);
    expect(walletAfterDup.balance).toBe(firstBalance);
    expect(walletAfterDup.careerExp).toBe(firstExp);
    expect(walletAfterDup.lifetimeTradingPnl).toBe(firstPnl);

    // Jumping from SETTLEMENT directly to MORNING_SESSION MUST open Round 2 cleanly (settlement cleared, vault split)
    advance(2_000);
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());
    expect(session.currentRoundId).toBe(2);
    expect(session.currentPhase).toBe('MORNING_SESSION');
    expect(session.getSnapshot().settlement).toBeNull();

    const champR2 = session.getTrader(champ.userId)!;
    expect(champR2.cash).toBe(ECONOMY.TABLE_BUY_IN_CAP);
    expect(champR2.vaultScore).toBeCloseTo(1_000, 1);
    expect(champR2.roundPnl).toBe(0);

    // Settling Round 2 flat records 0 PnL for Round 2 (never double-counts Round 1 PnL!)
    advance(5_000);
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
    expect(repo.getRecentRounds(10)).toHaveLength(2);
    const walletR2 = repo.peekWallet(repo.resolveIdentity(champ, 'dyhub'))!;
    expect(walletR2.totalRounds).toBe(2);
    expect(walletR2.championships).toBe(1);
    expect(walletR2.lifetimeTradingPnl).toBe(firstPnl);
    expect(walletR2.balance).toBe(firstBalance);
  });

  it('SHARE bonus is preserved on ROOFTOP (not swallowed by revive shortfall) and carries over cleanly during SETTLEMENT', () => {
    const { session, repo, getNow, advance } = createSession({ stockCode: '#02' });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    // 1. Busted rider on ROOFTOP shares stream -> stays cash=0/equity=0 while on rooftop, then revives with 500 + 150 = 650!
    const rider = makeUser('7318400000000000011', '黄袍分享侠', { followStatus: 1 });
    session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'sh_roof_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user: rider,
        content: '11',
      },
      getNow()
    );
    session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
    const riderTrader = session.getTrader(rider.userId)!;
    expect(riderTrader.onRooftop).toBe(true);
    expect(riderTrader.cash).toBe(0);

    advance(1_000);
    session.handleLiveEvent(
      {
        type: 'SHARE',
        msgId: 'sh_on_rooftop',
        source: 'dyhub',
        timestamp: getNow(),
        user: rider,
      },
      getNow()
    );
    // Invariant: while still on ROOFTOP, cash and equity remain 0!
    expect(riderTrader.onRooftop).toBe(true);
    expect(riderTrader.cash).toBe(0);
    expect(riderTrader.equity).toBe(0);

    // Revive -> receives 500 working capital + 150 share boost = 650 (NOT swallowed to 500!)
    advance(ECONOMY.COOLDOWN_MS + 1_000);
    session.tick(getNow());
    expect(riderTrader.onRooftop).toBe(false);
    expect(riderTrader.cash).toBe(ECONOMY.REVIVE_SCORE + ECONOMY.SHARE_BONUS_SCORE);
    expect(riderTrader.roundBonusCapital).toBe(ECONOMY.REVIVE_SCORE + ECONOMY.SHARE_BONUS_SCORE);

    // 2. Viewer sharing during SETTLEMENT queues +150 into Round 2 (never wasted on dead settled table!)
    advance(2_000);
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());

    // Anti-"永赚" check on rider who didn't trade after reviving: permanent wallet stays 0 (no free permanent score minted)
    const riderWalletR1 = repo.peekWallet(repo.resolveIdentity(rider, 'dyhub'))!;
    expect(riderWalletR1.balance).toBe(0);

    const sharer = makeUser('7318400000000000012', '结算期分享哥', { followStatus: 1 });
    session.handleLiveEvent(
      {
        type: 'SHARE',
        msgId: 'sh_during_settlement',
        source: 'dyhub',
        timestamp: getNow(),
        user: sharer,
      },
      getNow()
    );

    advance(21_000);
    session.controlRound({ action: 'NEXT_ROUND' }, getNow());
    const sharerR2 = session.getTrader(sharer.userId)!;
    expect(sharerR2.cash).toBe(ECONOMY.INITIAL_SCORE + ECONOMY.SHARE_BONUS_SCORE);
    expect(sharerR2.roundBonusCapital).toBe(ECONOMY.SHARE_BONUS_SCORE);
  });

  it('prevents dom_<hex> pseudo-IDs in secUid from escalating WEAK_NICK viewers to Tier-2 SEC_UID', () => {
    const repo = new CareerRepository(':memory:');
    repos.push(repo);

    const resolved = repo.resolveIdentity(
      {
        userId: 'dom_a1b2c3d4e5f60718',
        secUid: 'dom_a1b2c3d4e5f60718',
        nickname: '纯DOM采集观众',
      },
      'browser-ingest',
      'msg_dom_sec_check',
      'room_99'
    );
    expect(resolved.tier).toBe('WEAK_NICK');
    expect(resolved.eligibleForLifetimeBonus).toBe(false);
    expect(resolved.canonicalId.startsWith('nick:')).toBe(true);
  });

  it('reconciles live dual-row sec: + uid: cross-bridge wallet merge into vaultScore before ROOFTOP wipeout & GO_LIVE_CLEAN with exact ledger balance', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-dual-merge-'));
    tempDirs.push(tmp);
    const dbFile = path.join(tmp, 'merge.db');
    const repo = new CareerRepository(dbFile);
    repos.push(repo);

    let now = 1_770_000_000_000;
    const session = new GameSessionManager({
      careerRepo: repo,
      initialStockCode: '#01',
      nowFn: () => now,
      rng: () => 0.42,
    });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);

    // 1. Day 1: Viewer A & Viewer B play via secUid-only bridge and lock in +1,500 profit (total 2,500 each in sec: row)
    const secA = 'MS4wLjABAAAA_dual_merge_A';
    const uidA = '7318400000000000901';
    const secB = 'MS4wLjABAAAA_dual_merge_B';
    const uidB = '7318400000000000902';

    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'dm_r1_a_buy',
        source: 'douyin-barrage-grab',
        timestamp: (now += 100),
        user: { userId: secA, secUid: secA, nickname: '跨桥老哥A', followStatus: 1 },
        content: '11',
      },
      now
    );
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'dm_r1_b_buy',
        source: 'douyin-barrage-grab',
        timestamp: (now += 100),
        user: { userId: secB, secUid: secB, nickname: '跨桥老哥B', followStatus: 1 },
        content: '11',
      },
      now
    );
    session.nudgePrice({ deltaPct: 0.075 }, (now += 1_000)); // +7.5 pts => +1,500 score on 1,000 full order => 2,500
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, (now += 1_000));
    session.controlRound({ action: 'NEXT_ROUND' }, (now += 25_000));

    // Prune both out of active RAM so Round 2 starts cleanly on a new session/day
    now += (TIMING.TRADER_IDLE_PRUNE_SEC + 60) * 1_000;
    session.controlRound({ action: 'NEXT_ROUND' }, now);
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, (now += 1_000));

    // 2. Day 2: Both A and B enter via uid-only frame FIRST (creating separate uid: rows in SQLite with 1,000)
    // AND B ALSO has its sec: identity active in the exact same round before linking!
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'dm_r3_a_uid_only',
        source: 'dyhub',
        timestamp: (now += 100),
        user: { userId: uidA, numericUid: uidA, nickname: '跨桥老哥A_UID', followStatus: 1 },
        content: '查',
      },
      now
    );
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'dm_r3_b_sec_active',
        source: 'douyin-barrage-grab',
        timestamp: (now += 100),
        user: { userId: secB, secUid: secB, nickname: '跨桥老哥B_SEC', followStatus: 1 },
        content: '1',
      },
      now
    );
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'dm_r3_b_uid_only',
        source: 'dyhub',
        timestamp: (now += 100),
        user: { userId: uidB, numericUid: uidB, nickname: '跨桥老哥B_UID', followStatus: 1 },
        content: '查',
      },
      now
    );
    repo.flushDirtyWallets();
    expect(repo.getWalletCount()).toBe(4); // 2 dual-row pairs in SQLite!

    // 3. Mid-round: Tampermonkey / dycast sends BOTH numericUid + secUid for A and B!
    session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, (now += 500));
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'dm_r3_a_dual_allin',
        source: 'browser-ingest',
        timestamp: (now += 100),
        user: {
          userId: uidA,
          numericUid: uidA,
          secUid: secA,
          nickname: '跨桥老哥A_合体',
          followStatus: 1,
        },
        content: '11',
      },
      now
    );
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'dm_r3_b_dual_trade',
        source: 'browser-ingest',
        timestamp: (now += 100),
        user: {
          userId: uidB,
          numericUid: uidB,
          secUid: secB,
          nickname: '跨桥老哥B_合体',
          followStatus: 1,
        },
        content: '2',
      },
      now
    );

    // Verify A absorbed Day-1 2,500 into vaultScore BEFORE wipeout!
    const traderA = session.getTrader(uidA)!;
    expect(traderA.vaultScore).toBeCloseTo(2_500, 1);

    // 4. Crash market to floor -> A wipes out to ROOFTOP (loses 1,000 table buy-in, MUST KEEP 2,500 vault!), B profits on SHORT, then GO_LIVE_CLEAN!
    session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, (now += 1_000));
    expect(traderA.onRooftop).toBe(true);
    expect(traderA.vaultScore).toBeCloseTo(2_500, 1);

    session.goLiveClean({ includeHostTestUsers: true, stockCode: '#03' }, (now += 1_000));
    repo.flushDirtyWallets();

    expect(repo.getWalletCount()).toBe(2); // Merged cleanly down to 2 canonical uid: rows!
    const walletA = repo.peekWallet(
      repo.resolveIdentity({ userId: uidA, numericUid: uidA, nickname: 'A' }, 'dyhub')
    )!;
    expect(walletA.balance).toBeCloseTo(2_500, 1);

    // Direct SQLite double-entry check: SUM(wallet_ledger.delta) === viewer_wallets.balance for both merged accounts!
    const rawDb = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const mismatches = rawDb
        .prepare(
          `SELECT w.canonical_id, w.balance, COALESCE(SUM(l.delta), 0) AS ledger_sum
           FROM viewer_wallets w
           LEFT JOIN wallet_ledger l ON l.canonical_id = w.canonical_id
           GROUP BY w.canonical_id
           HAVING ABS(w.balance - COALESCE(SUM(l.delta), 0)) > 0.02`
        )
        .all();
      expect(mismatches).toEqual([]);
    } finally {
      rawDb.close();
    }
  });
});
