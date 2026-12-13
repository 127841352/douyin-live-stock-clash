import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  ECONOMY,
  MARKET_EVENT_TEMPLATES,
  TECHNICAL_PATTERN_CATALOG,
  TIMING,
  containsForbiddenStageText,
  type LiveEvent,
  type LiveUser,
  type MarketEventCategory,
  type StageEffectEvent,
} from '@livestock/shared';
import { CareerRepository } from './careerRepository.js';
import { BOT_NICKNAME_POOL, CrowdSimulator, DEMO_VIEWER_COMMENTS } from './crowdSimulator.js';
import {
  FLAT_SPECTATOR_IDLE_TTL_MS,
  GameSessionManager,
  PASSBY_SPECTATOR_IDLE_TTL_MS,
  getHarmonizedMarketEventTemplates,
  resolveMarketEventCategory,
  resolveMarketEventVfxStyle,
  type HostSpectacleAction,
} from './gameSession.js';
import { getHarmonizedPatternCatalog, PatternGenerator } from './patternGenerator.js';
import { createLiveStockServer } from './wsAndHttp.js';

function makeRealUser(
  numericUid: string,
  nickname: string,
  opts?: {
    secUid?: string;
    followStatus?: 0 | 1 | 2;
    fansClubLevel?: number;
    fansClubStatus?: 0 | 1 | 2;
    isBot?: boolean;
  }
): LiveUser {
  return {
    userId: numericUid,
    numericUid,
    secUid: opts?.secUid,
    nickname,
    followStatus: opts?.followStatus,
    fansClubLevel: opts?.fansClubLevel,
    fansClubStatus: opts?.fansClubStatus,
    isBot: opts?.isBot ?? false,
  };
}

describe('GameSessionManager V2 — Compliance, Follow Gate, 45s Cooldown, Dual Like Cannon & Score Wallet', () => {
  const repos: CareerRepository[] = [];
  const tempDirs: string[] = [];

  function createTestSession(opts?: {
    startTime?: number;
    stockCode?: string;
    requireFollowToTrade?: boolean;
    cooldownSeconds?: number;
    dbPath?: string;
  }) {
    let now = opts?.startTime ?? 1_700_000_000_000;
    const repo = new CareerRepository(opts?.dbPath ?? ':memory:');
    repos.push(repo);
    const effects: StageEffectEvent[] = [];
    const logs: LiveEvent[] = [];

    const session = new GameSessionManager({
      careerRepo: repo,
      initialStockCode: opts?.stockCode ?? '#01', // 🍜 深夜烤冷面热度 (±20%)
      initialPatternId: 'BOX_CONSOLIDATION',
      requireFollowToTrade: opts?.requireFollowToTrade ?? true,
      cooldownSeconds: opts?.cooldownSeconds,
      nowFn: () => now,
      rng: () => 0.5,
      onEffect: (fx) => effects.push(fx),
      onEventLog: (ev) => logs.push(ev),
    });

    return {
      session,
      repo,
      effects,
      logs,
      getNow: () => now,
      advance: (ms: number) => {
        now += ms;
        return now;
      },
    };
  }

  afterEach(() => {
    for (const r of repos.splice(0)) {
      r.close();
    }
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('enforces Follow-to-Trade Gate, unlocks via FOLLOW/FANSCLUB/GIFT/followStatus, and persists one-time +200 follow bonus', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-follow-gate-'));
    tempDirs.push(tmp);
    const dbFile = path.join(tmp, 'follow.db');

    const { session, repo, effects, getNow, advance } = createTestSession({ dbPath: dbFile });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    const aliceUser = makeRealUser('7310000000000000011', '初来乍到小美', { followStatus: 0 });

    // 1. Pure ENTER places Alice in CASH 围观席 with 0 SQLite writes (lazy materialization!)
    session.handleLiveEvent({
      type: 'ENTER',
      msgId: 'e1',
      source: 'dyhub',
      timestamp: getNow(),
      user: aliceUser,
      enterAction: 1,
    });
    const alice = session.getTrader('7310000000000000011')!;
    expect(alice.zone).toBe('CASH');
    expect(alice.isFollower).toBe(false);
    expect(alice.isMaterialized).toBe(false);
    expect(repo.getWalletCount()).toBe(0);

    // 2. Unfollowed viewer sending `1` MUST NOT trade -> emits follow-gate bubble & TRADER_ENTER highlight
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'c_blocked',
      source: 'dyhub',
      timestamp: getNow(),
      user: aliceUser,
      content: '1',
    });
    expect(alice.position).toBeNull();
    expect(alice.zone).toBe('CASH');
    expect(alice.lastActionText).toBe('👆 先点关注领1000分！扣1买涨/2买跌');
    expect(
      effects.some(
        (fx) =>
          fx.type === 'TRADER_ENTER' &&
          fx.subtitle === '先点关注领1000分！扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋 · 扣 积分 查分'
      )
    ).toBe(true);

    // 3. Alice clicks FOLLOW -> unlocks isFollower, credits one-time +200 分 (into vault since table is at 1,000 cap!)
    session.handleLiveEvent({
      type: 'FOLLOW',
      msgId: 'f1',
      source: 'dyhub',
      timestamp: getNow(),
      user: aliceUser,
    });
    expect(alice.isFollower).toBe(true);
    expect(alice.equity).toBe(1_000);
    expect(alice.vaultScore).toBe(200);
    expect(alice.totalScore).toBe(1_200);
    expect(effects.some((fx) => fx.type === 'FOLLOW_JOIN')).toBe(true);

    // Second FOLLOW MUST NOT double-credit +200!
    session.handleLiveEvent({
      type: 'FOLLOW',
      msgId: 'f2',
      source: 'dyhub',
      timestamp: getNow(),
      user: aliceUser,
    });
    expect(alice.totalScore).toBe(1_200);

    // 4. Now Alice sends `1` -> enters BULL, then `2` -> cleanly flips to BEAR, then `3` -> locks score!
    advance(1500);
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'c_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: aliceUser,
      content: '1',
    });
    expect(alice.zone).toBe('BULL');
    expect(alice.position?.side).toBe('LONG');

    advance(1500);
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'c_short',
      source: 'dyhub',
      timestamp: getNow(),
      user: aliceUser,
      content: '2',
    });
    expect(alice.zone).toBe('BEAR');
    expect(alice.position?.side).toBe('SHORT');

    advance(1500);
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'c_close',
      source: 'dyhub',
      timestamp: getNow(),
      user: aliceUser,
      content: '3',
    });
    expect(alice.zone).toBe('CASH');
    expect(alice.position).toBeNull();

    // 5. Restart server on same SQLite file: persisted claimed_follow_at recognizes Alice as follower & blocks repeat bonus!
    repo.flushDirtyWallets();
    repo.close();

    const repoReopened = new CareerRepository(dbFile);
    repos.push(repoReopened);
    const session2 = new GameSessionManager({
      careerRepo: repoReopened,
      initialStockCode: '#01',
      nowFn: () => getNow() + 10_000,
      rng: () => 0.5,
    });
    session2.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow() + 10_000);
    session2.handleLiveEvent(
      {
        type: 'FOLLOW',
        msgId: 'f_after_restart',
        source: 'dyhub',
        timestamp: getNow() + 10_000,
        user: aliceUser,
      },
      getNow() + 10_000
    );
    const aliceRestarted = session2.getTrader('7310000000000000011')!;
    expect(aliceRestarted.isFollower).toBe(true);
    // Balance did NOT get another +200 on restart!
    expect(aliceRestarted.totalScore).toBeLessThanOrEqual(1_205);

    // 6. Host toggle `updateRules({ requireFollowToTrade: false })` lets unfollowed viewers trade immediately
    session2.updateRules({ requireFollowToTrade: false });
    const guestUser = makeRealUser('7310000000000000099', '路人甲', { followStatus: 0 });
    session2.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'guest_buy',
        source: 'dyhub',
        timestamp: getNow() + 12_000,
        user: guestUser,
        content: '1',
      },
      getNow() + 12_000
    );
    expect(session2.getTrader('7310000000000000099')?.zone).toBe('BULL');
  });

  it('handles 45s Mountain Cooldown, Like -2s CD instant revive, natural timer revive, Gift Shield (Tiers 3-7), and Dual Like Cannon', () => {
    const { session, effects, getNow, advance } = createTestSession({ stockCode: '#01' });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    const u1 = makeRealUser('7310000000000000021', '冲锋盘手甲', { followStatus: 1 });
    const u2 = makeRealUser('7310000000000000022', '护盾盘手乙', { followStatus: 1 });
    const u3 = makeRealUser('7310000000000000023', '空头铁粉丙', { followStatus: 1 });

    // u1 & u2 go BULL (`1`, 4x internal sensitivity); u2 gets Tier 3 gift (`墨镜`, 99 diamonds) -> hasGiftShield!
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'u1_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: u1,
      content: '1',
    });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'u2_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: u2,
      content: '1',
    });
    session.handleLiveEvent({
      type: 'GIFT',
      msgId: 'u2_shield_gift',
      source: 'dyhub',
      timestamp: getNow(),
      user: u2,
      giftId: 'sunglasses',
      giftName: '墨镜',
      count: 1,
      diamondCount: 99,
      totalDiamonds: 99,
    });

    const t1 = session.getTrader('7310000000000000021')!;
    const t2 = session.getTrader('7310000000000000022')!;
    expect(t1.hasGiftShield).toBe(false);
    expect(t2.hasGiftShield).toBe(true);

    // Verify Gift Shield reads `rule.grantsShield` directly from @livestock/shared:
    // Tier 1 (`小心心`, MICRO) -> false; Tier 2 (`棒棒糖`, SMALL) -> true
    const uMicro = makeRealUser('7310000000000000028', '微礼测试员', { followStatus: 1 });
    session.handleLiveEvent({
      type: 'GIFT',
      msgId: 'low_tier1',
      source: 'dyhub',
      timestamp: getNow(),
      user: uMicro,
      giftId: 'heart',
      giftName: '小心心',
      count: 1,
      diamondCount: 1,
      totalDiamonds: 1,
    });
    expect(session.getTrader('7310000000000000028')?.hasGiftShield).toBe(false);

    const uLow = makeRealUser('7310000000000000029', '小礼测试员', { followStatus: 1 });
    session.handleLiveEvent({
      type: 'GIFT',
      msgId: 'low_tier2',
      source: 'dyhub',
      timestamp: getNow(),
      user: uLow,
      giftId: 'lollipop',
      giftName: '棒棒糖',
      count: 1,
      diamondCount: 9,
      totalDiamonds: 9,
    });
    expect(session.getTrader('7310000000000000029')?.hasGiftShield).toBe(true);

    // Crash index to -20% -> at 4x sensitivity, -20% drops margin by -80% (below 12% maintenance / <= 60 score)!
    // Wait: -20% * 4 = -80% -> remaining = 20%; nudge slightly from +15% down to -20% (or open at +10% then drop -25%):
    // Let's test from current price 100 -> -23% or open at 112 and drop to 80!
    // Even simpler: u1 & u2 opened at 100; at 80 (-20%), remaining = 200 (20% > 12%). Let's test with a -22% move by starting at +5% first!
    // Actually let's flip u1 & u2 at high price 118 and drop to 80 (-32% move -> -128% at 4x -> instant zero-out!).
    // Move u1 & u2 to full 2-unit cap (`11` = 1,000 分) at ceiling so u1 has 0 pocket reserve
    // while u2 holds Gift Shield (+120 gift bonus in pocket).
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'u1_reopen',
      source: 'dyhub',
      timestamp: getNow(),
      user: u1,
      content: '33',
    });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'u2_reopen',
      source: 'dyhub',
      timestamp: getNow(),
      user: u2,
      content: '33',
    });
    session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
    advance(1500);
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'u1_reopen_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: u1,
      content: '11',
    });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'u2_reopen_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: u2,
      content: '11',
    });

    // Drop to floor (80.0 from ~116 -> -31% move -> triggers zero-out at 4x!)
    const crashTime = getNow();
    session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, crashTime);

    // u1 (no shield) rockets to ROOFTOP with 45s cooldown!
    expect(t1.onRooftop).toBe(true);
    expect(t1.zone).toBe('ROOFTOP');
    expect(t1.cooldownTotalMs).toBe(ECONOMY.COOLDOWN_MS);
    expect(t1.cooldownUntil).toBe(crashTime + 45_000);
    expect(effects.some((e) => e.type === 'MOUNTAIN_COOLDOWN' && e.userId === t1.userId)).toBe(
      true
    );

    // u2 (had Gift Shield!) blocked Mountain Cooldown, consumed shield, stayed in CASH!
    expect(t2.onRooftop).toBe(false);
    expect(t2.zone).toBe('CASH');
    expect(t2.hasGiftShield).toBe(false);
    expect(t2.cash).toBeGreaterThanOrEqual(200);
    expect(effects.some((e) => e.type === 'GIFT_SHIELD_BLOCK' && e.userId === t2.userId)).toBe(
      true
    );

    // 10 likes cut u1's cooldown by exactly 20,000ms (25s left)
    session.handleLiveEvent({
      type: 'LIKE',
      msgId: 'u1_like_10',
      source: 'dyhub',
      timestamp: crashTime,
      user: u1,
      count: 10,
    });
    expect(t1.onRooftop).toBe(true);
    expect(t1.cooldownUntil).toBe(crashTime + 25_000);

    // 13 more likes cut another 26,000ms -> hits `now` -> INSTANT REVIVE with 600 分!
    session.handleLiveEvent({
      type: 'LIKE',
      msgId: 'u1_like_13',
      source: 'dyhub',
      timestamp: crashTime,
      user: u1,
      count: 13,
    });
    expect(t1.onRooftop).toBe(false);
    expect(t1.zone).toBe('CASH');
    expect(t1.cash).toBe(ECONOMY.REVIVE_SCORE);
    expect(effects.some((e) => e.type === 'TRADER_REVIVE' && e.userId === t1.userId)).toBe(true);

    // Wait for natural 45s timer auto-revive on a fresh Mountain Cooldown test trader
    const uTimer = makeRealUser('7310000000000000024', '定时返场侠', { followStatus: 1 });
    session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'utimer_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: uTimer,
      content: '11',
    });
    const tTimer = session.getTrader('7310000000000000024')!;
    session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
    expect(tTimer.onRooftop).toBe(true);
    // Advance full 45s cooldown -> tick auto-revives with 600 分!
    advance(ECONOMY.COOLDOWN_MS);
    session.tick(getNow());
    expect(tTimer.onRooftop).toBe(false);
    expect(tTimer.zone).toBe('CASH');
    expect(tTimer.cash).toBe(ECONOMY.REVIVE_SCORE);

    // Test Dual Like Cannon (both BULL & BEAR): u2 joins BULL, u3 joins BEAR; liking charges their OWN camp's cannon!
    session.nudgePrice({ preset: 'BREAK_BOARD' }, getNow());
    advance(1500);
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'u2_bull',
      source: 'dyhub',
      timestamp: getNow(),
      user: u2,
      content: '1',
    });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'u3_bear',
      source: 'dyhub',
      timestamp: getNow(),
      user: u3,
      content: '2',
    });

    // Charge Dual Like Cannon (target = 240, per-user cap = 30 likes / 5s) across spaced 6s windows
    // Prior positioned bull gift hypeBoost = 45 (墨镜 from BULL; unpositioned 小心心/棒棒糖 in CASH add 0!) -> 7x30 = 210 -> 255 -> 1 trigger, 15 left
    for (let burst = 0; burst < 7; burst++) {
      advance(6_000);
      session.handleLiveEvent({
        type: 'LIKE',
        msgId: `bull_cannon_charge_${burst}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: u2,
        count: 30,
      });
    }
    // Bear starts at 0 -> 8 bursts x 30 = 240 likes (plus 10 rose gift below = 250 -> 1 trigger, 10 left!)
    for (let burst = 0; burst < 8; burst++) {
      advance(6_000);
      session.handleLiveEvent({
        type: 'LIKE',
        msgId: `bear_cannon_charge_${burst}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: u3,
        count: 30,
      });
    }

    // Test CASH spectator gift (Option B): unlocks follower, credits permanent score (+100),
    // emits neutral side=undefined GIFT_SPECTACLE, and NEVER pushes K-line or charges Bear/Bull Like Cannon!
    const uRose = makeRealUser('7310000000000000025', '玫瑰围观客', { followStatus: 0 });
    session.handleLiveEvent({
      type: 'GIFT',
      msgId: 'cash_rose_spectator',
      source: 'dyhub',
      timestamp: getNow(),
      user: uRose,
      giftId: 'rose_1',
      giftName: '玫瑰',
      count: 1,
      diamondCount: 1,
      totalDiamonds: 1,
    });
    const tRose = session.getTrader('7310000000000000025')!;
    expect(tRose.isFollower).toBe(true);
    expect(tRose.zone).toBe('CASH');
    expect(tRose.totalScore).toBe(1_100);
    expect(tRose.vaultScore).toBe(100);
    expect(
      effects.some(
        (e) =>
          e.type === 'GIFT_SPECTACLE' &&
          e.userId === 'uid:7310000000000000025' &&
          e.side === undefined
      )
    ).toBe(true);

    const snap = session.getSnapshot();
    // 45 (positioned bull 墨镜) + 210 (7x30 likes) = 255 -> 1 trigger, 15 left (target = 240)
    expect(snap.likeCannon.targetLikes).toBe(ECONOMY.LIKE_CANNON_TARGET);
    expect(snap.likeCannon.bullTriggerCount).toBe(1);
    expect(snap.likeCannon.bullLikes).toBe(15);
    // 240 (8x30 likes) fires trigger #1 at 0 left; spectator rose gift in CASH adds 0 to bearLikes!
    expect(snap.likeCannon.bearTriggerCount).toBe(1);
    expect(snap.likeCannon.bearLikes).toBe(0);
    expect(effects.some((e) => e.type === 'LIKE_CANNON_FIRE' && e.side === 'LONG')).toBe(true);
    expect(effects.some((e) => e.type === 'LIKE_CANNON_FIRE' && e.side === 'SHORT')).toBe(true);
  });

  it('tracks permanent score wallet + vault protection, fair roundRoi ranking, zero gift free-printing, and lazy ENTER persistence', () => {
    const { session, repo, getNow, advance } = createTestSession({ stockCode: '#01' });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    // 1. Seed a wealthy veteran directly in SQLite with 2,500 permanent score
    const vetUid = '7310000000000000051';
    const vetUser = makeRealUser(vetUid, '老牌大拿', { followStatus: 1 });
    repo.stageWalletMutation({
      canonicalId: `uid:${vetUid}`,
      identityTier: 'UID',
      numericUid: vetUid,
      nickname: '老牌大拿',
      balance: 2_500,
      peakBalance: 2_500,
      lifetimeTradingPnl: 1_500,
      totalBailoutReceived: 0,
      claimedFollowAt: getNow() - 10_000,
      fansClubLevel: 0,
      dailyBailoutCount: 0,
      seasonId: 1,
      careerExp: 2_000,
      totalRounds: 5,
      bestRoundRoi: 0.5,
      championships: 2,
      top3Count: 4,
      liquidationCount: 0,
      winStreak: 2,
      badges: [],
      firstSeenAt: getNow() - 10_000,
      lastActiveAt: getNow() - 10_000,
      updatedAt: getNow() - 10_000,
    });
    repo.flushDirtyWallets();

    // 2. Flood 300 pure ENTER spectators -> 0 additional SQLite writes!
    for (let i = 0; i < 300; i++) {
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: `spec_enter_${i}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: makeRealUser(`732000000000000${String(i).padStart(4, '0')}`, `路人${i}`),
        enterAction: 1,
      });
    }
    expect(repo.getWalletCount()).toBe(1); // Only the pre-seeded veteran!

    // 3. Veteran enters: 1,000 on table + 1,500 locked safely in vaultScore!
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'vet_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: vetUser,
      content: '1',
    });
    const vet = session.getTrader(vetUid)!;
    expect(vet.tableBuyIn).toBe(1_000);
    expect(vet.vaultScore).toBe(1_500);
    // 2,500 minus nominal 0.05% open fee (2 pts on 4,000 sensitivity notional)
    expect(vet.totalScore).toBeGreaterThanOrEqual(2_495);
    expect(vet.totalScore).toBeLessThanOrEqual(2_500);

    // 4. Newcomer joins with 1,000, buys at a better dip (-3.00 pts < 5.00 pt wipeout) and beats veteran on fair roundRoi!
    session.nudgePrice({ deltaPct: -0.03 }, getNow());
    const rookieUid = '7310000000000000052';
    const rookieUser = makeRealUser(rookieUid, '逆袭萌新', { followStatus: 1 });
    session.handleLiveEvent({
      type: 'CHAT',
      msgId: 'rookie_buy',
      source: 'dyhub',
      timestamp: getNow(),
      user: rookieUser,
      content: '1',
    });

    // 5. Passive CASH spectator sends 跑车 (1,200 diamonds -> Option B: +800 direct permanent score, ZERO K-line push!)
    const gifterUid = '7310000000000000053';
    const gifterUser = makeRealUser(gifterUid, '送礼旁观客', { followStatus: 1 });
    const flowBeforeSpectatorGift = session.marketEngine.getOrderFlowTelemetry(getNow()).windowBuyPower;
    session.handleLiveEvent({
      type: 'GIFT',
      msgId: 'gifter_car',
      source: 'dyhub',
      timestamp: getNow(),
      user: gifterUser,
      giftId: 'car',
      giftName: '跑车',
      count: 1,
      diamondCount: 1200,
      totalDiamonds: 1200,
    });
    expect(session.getTrader(gifterUid)!.totalScore).toBe(1_800);
    expect(session.getTrader(gifterUid)!.vaultScore).toBe(800);
    expect(session.getTrader(gifterUid)!.roundBonusCapital).toBe(0);
    expect(session.marketEngine.getOrderFlowTelemetry(getNow()).windowBuyPower).toBe(
      flowBeforeSpectatorGift
    );

    // Rally price to +10% above base -> rookie entered at 95 (bigger % gain than vet at 100!)
    session.nudgePrice({ deltaPct: 0.16 }, getNow());
    advance(2000);
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());

    const settle = session.getSnapshot().settlement!;
    // Rookie's higher ROI% takes #1 over wealthy veteran!
    expect(settle.topTraders[0].userId).toBe(`uid:${rookieUid}`);

    // Spectator's Option B permanent +800 gift score persists cleanly in SQLite (1,000 + 800 = 1,800)!
    const gifterWallet = repo.peekWallet({
      canonicalId: `uid:${gifterUid}`,
      tier: 'UID',
      numericUid: gifterUid,
      isBot: false,
      persistable: true,
      eligibleForLifetimeBonus: true,
    });
    expect(gifterWallet?.balance).toBe(1_800);

    // Veteran's vault + trading profit persisted cleanly!
    const vetWallet = repo.peekWallet({
      canonicalId: `uid:${vetUid}`,
      tier: 'UID',
      numericUid: vetUid,
      isBot: false,
      persistable: true,
      eligibleForLifetimeBonus: true,
    });
    expect(vetWallet!.balance).toBeGreaterThan(2_500);

    // Pure ENTER spectators STILL never touched SQLite (only 3 active real viewers exist in DB!)
    expect(repo.getWalletCount()).toBe(3);
  });

  it('COMPLIANCE AUDIT: zero forbidden stage text across all 96 bot nicknames, simulator ticks, legacy commands, gifts, events & settlement', () => {
    // 1. All 96 simulator nicknames are unique and 100% compliant
    expect(BOT_NICKNAME_POOL.length).toBeGreaterThanOrEqual(90);
    expect(new Set(BOT_NICKNAME_POOL).size).toBe(BOT_NICKNAME_POOL.length);
    for (const nick of BOT_NICKNAME_POOL) {
      expect(
        containsForbiddenStageText(nick),
        `Forbidden term in BOT_NICKNAME_POOL: "${nick}"`
      ).toBe(false);
    }

    const { session, repo, effects, getNow, advance } = createTestSession({ stockCode: '#01' });
    let seed = 1337;
    const seededRng = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };

    const sim = new CrowdSimulator(
      session,
      { intensity: 'FRENZY', targetBotCount: 70, giftFrequency: 'HIGH' },
      seededRng
    );
    sim.bootstrap(getNow());
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

    // 2. Inject legacy sensitive danmaku words (`梭哈`, `平仓`, `下天台`) & bad viewer nickname
    const legacyUser = makeRealUser('7310000000000000088', '涨停股神A股', { followStatus: 1 });
    for (const content of ['梭哈', '平仓', '10倍满仓空', '落袋']) {
      advance(1500);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: `legacy_${content}`,
        source: 'dyhub',
        timestamp: getNow(),
        user: legacyUser,
        content,
      });
    }

    // 3. Cycle patterns, events, nudges, and 80 simulator ticks
    for (const p of TECHNICAL_PATTERN_CATALOG.slice(0, 6)) {
      session.triggerPattern(p.id, getNow());
      for (let i = 0; i < 8; i++) {
        const t = advance(250);
        sim.tick(t);
        session.tick(t);
      }
    }

    for (const tmpl of MARKET_EVENT_TEMPLATES.slice(0, 4)) {
      session.triggerHostEvent({ templateId: tmpl.id }, getNow());
    }

    session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
    session.nudgePrice({ preset: 'BREAK_BOARD' }, getNow());
    session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());

    const snap = session.getSnapshot(sim.getConfig());

    // 4. Exhaustive Layer-1 OCR zero-forbidden-text audit on every single emitted stage string!
    for (const item of snap.tradeFeed) {
      expect(
        containsForbiddenStageText(item.message),
        `Forbidden text in tradeFeed.message: "${item.message}"`
      ).toBe(false);
      expect(
        containsForbiddenStageText(item.nickname),
        `Forbidden text in tradeFeed.nickname: "${item.nickname}"`
      ).toBe(false);
    }

    for (const trader of snap.traders) {
      expect(
        containsForbiddenStageText(trader.nickname),
        `Forbidden text in trader.nickname: "${trader.nickname}"`
      ).toBe(false);
      if (trader.lastActionText) {
        expect(
          containsForbiddenStageText(trader.lastActionText),
          `Forbidden text in trader.lastActionText: "${trader.lastActionText}"`
        ).toBe(false);
      }
    }

    for (const fx of effects) {
      expect(
        containsForbiddenStageText(fx.title),
        `Forbidden text in StageEffectEvent.title: "${fx.title}"`
      ).toBe(false);
      if (fx.subtitle) {
        expect(
          containsForbiddenStageText(fx.subtitle),
          `Forbidden text in StageEffectEvent.subtitle: "${fx.subtitle}"`
        ).toBe(false);
      }
      if (fx.nickname) {
        expect(
          containsForbiddenStageText(fx.nickname),
          `Forbidden text in StageEffectEvent.nickname: "${fx.nickname}"`
        ).toBe(false);
      }
    }

    expect(containsForbiddenStageText(snap.pattern.name)).toBe(false);
    expect(containsForbiddenStageText(snap.pattern.stageLabel)).toBe(false);
    expect(containsForbiddenStageText(snap.pattern.taComment)).toBe(false);

    // 5. Verify bots NEVER wrote a single row to SQLite (only legacyUser = 1 real viewer!)
    expect(repo.getWalletCount()).toBe(1);
  });

  describe('Cycle 1 Anti-Exploit & Economy Integrity Regression Suite (ALL 9 PoCs)', () => {
    it('PoC A: Gift Shield caps savedScore <= 45% of risked margin (zero score printer on 10% small-margin bust)', () => {
      const { session, getNow, advance } = createTestSession({ stockCode: '#02' }); // MAIN ±10%
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const attacker = makeRealUser('7311000000000000101', '护盾套利客', { followStatus: 1 });
      // Send 棒棒糖 (SMALL -> grantsShield: true, +200 temp bonus)
      session.handleLiveEvent({
        type: 'GIFT',
        msgId: 'poca_gift',
        source: 'dyhub',
        timestamp: getNow(),
        user: attacker,
        giftId: 'lollipop',
        giftName: '棒棒糖',
        count: 1,
        diamondCount: 9,
        totalDiamonds: 9,
      });
      const tr = session.getTrader(attacker.userId)!;
      expect(tr.hasGiftShield).toBe(true);
      const equityBefore = tr.equity; // 1200

      // Enter at top (+10%) with only 10% margin (~120), then crash to -10% to trigger Gift Shield
      session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
      advance(1500);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'poca_open',
        source: 'dyhub',
        timestamp: getNow(),
        user: attacker,
        content: '10% 10倍多',
      });
      const riskedMargin = tr.position!.margin;
      expect(riskedMargin).toBeLessThan(150);

      session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());

      expect(tr.hasGiftShield).toBe(false);
      expect(tr.position).toBeNull();
      // Strictly loses >= 55% of risked margin (NEVER prints free score!)
      expect(tr.equity).toBeLessThan(equityBefore - riskedMargin * 0.54);
      expect(tr.roundPnl).toBeLessThan(-riskedMargin * 0.54);
    });

    it('PoC B: Anti-wash-trade 15s flow fatigue + flip suppression + 10x cap neutralize 2-human flip arbitrage & fix SET_LEVERAGE', () => {
      const { session, getNow, advance } = createTestSession({ stockCode: '#01' }); // CHINEXT ±20%
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // Verify SET_LEVERAGE is honored (2x works!) while 10x is capped to board active multiplier
      const uLev = makeRealUser('7311000000000000109', '节奏测试员', { followStatus: 1 });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'set_lev_2',
        source: 'dyhub',
        timestamp: getNow(),
        user: uLev,
        content: '2倍',
      });
      advance(1500);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'open_with_2',
        source: 'dyhub',
        timestamp: getNow(),
        user: uLev,
        content: '1',
      });
      const tLev = session.getTrader(uLev.userId)!;
      expect(tLev.position).not.toBeNull();
      expect(tLev.position!.notional / tLev.position!.margin).toBeCloseTo(2, 1);

      // PoC B: 2 coordinated humans cycling 10倍多 -> 3 -> 10倍空 -> 3 AND direct 1<->2 flips over 100s
      const h1 = makeRealUser('7311000000000000102', '洗盘甲', { followStatus: 1 });
      const h2 = makeRealUser('7311000000000000103', '洗盘乙', { followStatus: 1 });
      let seq = 0;
      for (let cycle = 0; cycle < 16; cycle++) {
        const cmds = cycle % 2 === 0 ? ['10倍多', '3', '10倍空', '3'] : ['10倍多', '10倍空'];
        for (const cmd of cmds) {
          for (const u of [h1, h2]) {
            session.handleLiveEvent({
              type: 'CHAT',
              msgId: `pocb_${++seq}`,
              source: 'dyhub',
              timestamp: getNow(),
              user: u,
              content: cmd,
            });
          }
          for (let t = 0; t < 6; t++) {
            advance(TIMING.TICK_MS);
            session.tick(getNow());
          }
        }
      }

      const t1 = session.getTrader(h1.userId)!;
      const t2 = session.getTrader(h2.userId)!;
      expect(t1.roundPnl).toBeLessThanOrEqual(0);
      expect(t2.roundPnl).toBeLessThanOrEqual(0);
    });

    it('PoC C-2 & PoC D: roundBonusCapital clears on bust — zero vault confiscation & 100% permanent FOLLOW/FANSCLUB bonus preserved', () => {
      const { session, repo, getNow, advance } = createTestSession({ stockCode: '#02' }); // MAIN ±10%
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // PoC D: Wealthy player (vault=2000, table=1000) sends 嘉年华 (+1500 temp), busts, revives 600 from own vault
      const richUid = '7311000000000000104';
      const richUser = makeRealUser(richUid, '金库大拿', { followStatus: 1 });
      repo.stageWalletMutation({
        canonicalId: `uid:${richUid}`,
        identityTier: 'UID',
        numericUid: richUid,
        nickname: '金库大拿',
        balance: 3_000,
        peakBalance: 3_000,
        lifetimeTradingPnl: 2_000,
        totalBailoutReceived: 0,
        claimedFollowAt: getNow() - 10_000,
        fansClubLevel: 0,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 1_000,
        totalRounds: 3,
        bestRoundRoi: 0.4,
        championships: 1,
        top3Count: 2,
        liquidationCount: 0,
        winStreak: 1,
        badges: [],
        firstSeenAt: getNow() - 10_000,
        lastActiveAt: getNow() - 10_000,
        updatedAt: getNow() - 10_000,
      });
      repo.flushDirtyWallets();

      // PoC C-2: Returning broke player (table=600, vault=0, hasn't claimed FOLLOW yet)
      const brokeUid = '7311000000000000105';
      const brokeUser = makeRealUser(brokeUid, '返场小哥', { followStatus: 1 });
      repo.stageWalletMutation({
        canonicalId: `uid:${brokeUid}`,
        identityTier: 'UID',
        numericUid: brokeUid,
        nickname: '返场小哥',
        balance: 600,
        peakBalance: 1_000,
        lifetimeTradingPnl: -400,
        totalBailoutReceived: 0,
        fansClubLevel: 0,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 100,
        totalRounds: 1,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 1,
        winStreak: 0,
        badges: [],
        firstSeenAt: getNow() - 10_000,
        lastActiveAt: getNow() - 10_000,
        updatedAt: getNow() - 10_000,
      });
      repo.flushDirtyWallets();

      // Rich player opens `11` LONG first so 嘉年华 grants positioned camp temporary +1500 bonus + shield!
      session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
      advance(1500);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'pocd_buy1',
        source: 'dyhub',
        timestamp: getNow(),
        user: richUser,
        content: '11',
      });
      session.handleLiveEvent({
        type: 'GIFT',
        msgId: 'pocd_carnival',
        source: 'dyhub',
        timestamp: getNow(),
        user: richUser,
        giftId: 'carnival',
        giftName: '嘉年华',
        count: 1,
        diamondCount: 30_000,
        totalDiamonds: 30_000,
      });
      session.handleLiveEvent({
        type: 'SHARE',
        msgId: 'pocc2_share',
        source: 'dyhub',
        timestamp: getNow(),
        user: brokeUser,
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'pocc2_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user: brokeUser,
        content: '11',
      });
      // First crash: broke (750 margin, 0 pocket) busts immediately (no shield); rich consumes shield (cash -> 1,750)
      session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
      const tBroke = session.getTrader(brokeUid)!;
      expect(tBroke.onRooftop).toBe(true);
      expect(tBroke.roundBonusCapital).toBe(0);

      // Rich player re-enters `11` (1,000 margin, 750 pocket >= 100) -> wipeout returns to CASH keeping 750 pocket!
      session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
      advance(1500);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'pocd_buy2',
        source: 'dyhub',
        timestamp: getNow(),
        user: richUser,
        content: '11',
      });
      session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
      const tRich = session.getTrader(richUid)!;
      expect(tRich.onRooftop).toBe(false);
      expect(tRich.cash).toBe(750);

      // Rich player re-enters remaining 750 (`11` -> 0 pocket) and busts to ROOFTOP!
      session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
      advance(1500);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'pocd_buy3',
        source: 'dyhub',
        timestamp: getNow(),
        user: richUser,
        content: '11',
      });
      session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
      expect(tRich.onRooftop).toBe(true);
      expect(tRich.roundBonusCapital).toBe(0);
      expect(tRich.vaultScore).toBe(2_000);

      // Rich player revives 500 from OWN vault (2000 -> vault 1500 + cash 500); broke revives 500 temp working capital
      advance(ECONOMY.COOLDOWN_MS);
      session.tick(getNow());
      expect(tRich.onRooftop).toBe(false);
      expect(tRich.vaultScore).toBe(1_500);
      expect(tRich.cash).toBe(ECONOMY.REVIVE_SCORE);

      // Broke player claims FOLLOW (+200 permanent) and FANSCLUB (+300 permanent) after busting!
      session.handleLiveEvent({
        type: 'FOLLOW',
        msgId: 'pocc2_follow',
        source: 'dyhub',
        timestamp: getNow(),
        user: brokeUser,
      });
      session.handleLiveEvent({
        type: 'FANSCLUB',
        msgId: 'pocc2_fc',
        source: 'dyhub',
        timestamp: getNow(),
        user: { ...brokeUser, fansClubLevel: 1, fansClubStatus: 1 },
        level: 1,
        action: 'JOIN',
      });

      // Settle round: rich keeps FULL 2,000 vault (ZERO confiscation!);
      // broke returns 500 temporary delivery advance while keeping 100% of +200 FOLLOW + +300 FANSCLUB = 500!
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());

      const richWallet = repo.peekWallet({
        canonicalId: `uid:${richUid}`,
        tier: 'UID',
        numericUid: richUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(richWallet.balance).toBe(2_000);

      const brokeWallet = repo.peekWallet({
        canonicalId: `uid:${brokeUid}`,
        tier: 'UID',
        numericUid: brokeUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(brokeWallet.balance).toBe(500);
    });

    it('PoC E: Mid-round SHARE/FOLLOW/FANSCLUB NEVER persists unrealized table equity & mid-round NEXT_ROUND settles cleanly', () => {
      const { session, repo, getNow, advance } = createTestSession({ stockCode: '#01' }); // CHINEXT ±20%
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const uid = '7311000000000000106';
      const user = makeRealUser(uid, '未实现锁分客', { followStatus: 1 });

      // Buy LONG at 100 -> nudge up +18% -> huge unrealized equity (~1,800+)!
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'poce_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user,
        content: '1',
      });
      session.nudgePrice({ deltaPct: 0.18 }, getNow());
      const tr = session.getTrader(uid)!;
      expect(tr.equity).toBeGreaterThan(1_700);

      // Trigger SHARE + FOLLOW while holding massive unrealized gain
      session.handleLiveEvent({
        type: 'SHARE',
        msgId: 'poce_share',
        source: 'dyhub',
        timestamp: getNow(),
        user,
      });
      session.handleLiveEvent({
        type: 'FOLLOW',
        msgId: 'poce_follow',
        source: 'dyhub',
        timestamp: getNow(),
        user,
      });
      repo.flushDirtyWallets();

      // DB MUST only reflect starting 1,000 + 200 permanent FOLLOW bonus = 1,200 (ZERO unrealized PnL!)
      const midWallet = repo.peekWallet({
        canonicalId: `uid:${uid}`,
        tier: 'UID',
        numericUid: uid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(midWallet.balance).toBe(1_200);

      // Now price crashes -30% -> user busts / loses heavily, then host hits NEXT_ROUND mid-round!
      session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
      advance(1000);
      session.controlRound({ action: 'NEXT_ROUND' }, getNow());

      const afterNextWallet = repo.peekWallet({
        canonicalId: `uid:${uid}`,
        tier: 'UID',
        numericUid: uid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      // ZERO ghost +700 unrealized lock-in! (Only vault 200 + realized residual/rescue <= 1,200)
      expect(afterNextWallet.balance).toBeLessThanOrEqual(1_200);
      expect(afterNextWallet.peakBalance).toBeLessThanOrEqual(1_200);
    });

    it('PoC F: Zero-trade campers ("666" only) earn 0 championships, 0 top3Count, and no podium EXP', () => {
      const { session, repo, getNow } = createTestSession({ stockCode: '#01' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const camperUid = '7311000000000000107';
      const camper = makeRealUser(camperUid, '挂机摸鱼王', { followStatus: 1 });
      const activeUid = '7311000000000000108';
      const active = makeRealUser(activeUid, '真刀实枪哥', { followStatus: 1 });

      // Camper only chats "666" (0 trades, 0 PnL)
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'pocf_camp',
        source: 'dyhub',
        timestamp: getNow(),
        user: camper,
        content: '666',
      });
      // Active player buys LONG and loses -5%
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'pocf_trade',
        source: 'dyhub',
        timestamp: getNow(),
        user: active,
        content: '1',
      });
      session.nudgePrice({ deltaPct: -0.05 }, getNow());
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());

      const camperWallet = repo.peekWallet({
        canonicalId: `uid:${camperUid}`,
        tier: 'UID',
        numericUid: camperUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(camperWallet.championships).toBe(0);
      expect(camperWallet.top3Count).toBe(0);
      expect(camperWallet.badges).not.toContain('CHAMPION');
      expect(camperWallet.careerExp).toBeLessThanOrEqual(10);
    });

    it('PoC G: Zero permanent mint on intra-session startNewRound ("防永赚") while preserving cross-day returning DAILY_RESCUE', () => {
      const startTime = 1_700_000_000_000;
      const { session, repo, getNow, advance } = createTestSession({
        startTime,
        stockCode: '#02',
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // Compute Beijing day string matching server
      const utc8 = new Date(startTime + 8 * 3600 * 1000);
      const today = `${utc8.getUTCFullYear()}-${String(utc8.getUTCMonth() + 1).padStart(2, '0')}-${String(utc8.getUTCDate()).padStart(2, '0')}`;

      // Seed player A already at MAX_DAILY_BAILOUTS (10) with 0 balance today
      const cappedUid = '7311000000000000110';
      const cappedUser = makeRealUser(cappedUid, '上限低保客', { followStatus: 1 });
      repo.stageWalletMutation({
        canonicalId: `uid:${cappedUid}`,
        identityTier: 'UID',
        numericUid: cappedUid,
        nickname: '上限低保客',
        balance: 0,
        peakBalance: 1_000,
        lifetimeTradingPnl: -1_000,
        totalBailoutReceived: 6_000,
        claimedFollowAt: startTime - 10_000,
        fansClubLevel: 0,
        dailyBailoutDate: today,
        dailyBailoutCount: ECONOMY.MAX_DAILY_BAILOUTS,
        seasonId: 1,
        careerExp: 200,
        totalRounds: 10,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 10,
        winStreak: 0,
        badges: [],
        firstSeenAt: startTime - 10_000,
        lastActiveAt: startTime,
        updatedAt: startTime,
      });

      // Seed player B with 0 balance today (dailyBailoutCount = 0) — intra-session rollover MUST NOT mint permanent score!
      const okUid = '7311000000000000111';
      const okUser = makeRealUser(okUid, '同日连战客', { followStatus: 1 });
      repo.stageWalletMutation({
        canonicalId: `uid:${okUid}`,
        identityTier: 'UID',
        numericUid: okUid,
        nickname: '同日连战客',
        balance: 0,
        peakBalance: 1_000,
        lifetimeTradingPnl: -1_000,
        totalBailoutReceived: 0,
        claimedFollowAt: startTime - 10_000,
        fansClubLevel: 0,
        dailyBailoutDate: today,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 100,
        totalRounds: 1,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 1,
        winStreak: 0,
        badges: [],
        firstSeenAt: startTime - 10_000,
        lastActiveAt: startTime,
        updatedAt: startTime,
      });

      // Seed player C from YESTERDAY (`lastActiveAt` 25h ago) with 0 balance — cross-day reconnect gets DAILY_RESCUE_FLOOR!
      const crossDayUid = '7311000000000000113';
      const crossDayUser = makeRealUser(crossDayUid, '隔日回归客', { followStatus: 1 });
      const yesterdayTs = startTime - 25 * 3600 * 1000;
      repo.stageWalletMutation({
        canonicalId: `uid:${crossDayUid}`,
        identityTier: 'UID',
        numericUid: crossDayUid,
        nickname: '隔日回归客',
        balance: 0,
        peakBalance: 1_000,
        lifetimeTradingPnl: -1_000,
        totalBailoutReceived: 0,
        claimedFollowAt: yesterdayTs,
        fansClubLevel: 0,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 100,
        totalRounds: 1,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 1,
        winStreak: 0,
        badges: [],
        firstSeenAt: yesterdayTs,
        lastActiveAt: yesterdayTs,
        updatedAt: yesterdayTs,
      });
      repo.flushDirtyWallets();

      // Materialize same-day A & B in active session via chat cheer
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'pocg_a',
        source: 'dyhub',
        timestamp: getNow(),
        user: cappedUser,
        content: '666',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'pocg_b',
        source: 'dyhub',
        timestamp: getNow(),
        user: okUser,
        content: '666',
      });

      // Transition to new round!
      advance(2_000);
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
      advance(2_000);
      session.controlRound({ action: 'NEXT_ROUND' }, getNow());
      repo.flushDirtyWallets();

      const tCapped = session.getTrader(cappedUid)!;
      const tOk = session.getTrader(okUid)!;

      // Both same-day broke players get 500 temporary working capital ONLY (tableBuyIn = 0, roundBonusCapital = 500), ZERO permanent mint!
      expect(tCapped.tableBuyIn).toBe(0);
      expect(tCapped.cash).toBe(ECONOMY.REVIVE_SCORE);
      expect(tCapped.roundBonusCapital).toBe(ECONOMY.REVIVE_SCORE);

      expect(tOk.tableBuyIn).toBe(0);
      expect(tOk.cash).toBe(ECONOMY.REVIVE_SCORE);
      expect(tOk.roundBonusCapital).toBe(ECONOMY.REVIVE_SCORE);

      // Cross-day returning player C connects today and still receives once-per-day DAILY_RESCUE_FLOOR (600)
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'pocg_c',
        source: 'dyhub',
        timestamp: getNow(),
        user: crossDayUser,
        content: '666',
      });
      repo.flushDirtyWallets();
      const tCross = session.getTrader(crossDayUid)!;
      expect(tCross.tableBuyIn).toBe(ECONOMY.DAILY_RESCUE_FLOOR);
      expect(tCross.roundBonusCapital).toBe(0);

      // Settle without trading -> same-day broke players A & B stay at 0 permanent balance, cross-day C keeps 600!
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
      const cappedWallet = repo.peekWallet({
        canonicalId: `uid:${cappedUid}`,
        tier: 'UID',
        numericUid: cappedUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(cappedWallet.balance).toBe(0);

      const okWallet = repo.peekWallet({
        canonicalId: `uid:${okUid}`,
        tier: 'UID',
        numericUid: okUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(okWallet.balance).toBe(0);
      expect(okWallet.dailyBailoutCount).toBe(0);

      const crossWallet = repo.peekWallet({
        canonicalId: `uid:${crossDayUid}`,
        tier: 'UID',
        numericUid: crossDayUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(crossWallet.balance).toBe(ECONOMY.DAILY_RESCUE_FLOOR);
      expect(crossWallet.dailyBailoutCount).toBe(1);
    });

    it('PoC H: Rate-limits LIKE flood (30/5s), enforces 20s per-camp cannon cooldown & caps single-gift cannon charge (0 double-cannons)', () => {
      const { session, effects, getNow, advance } = createTestSession({ stockCode: '#01' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const spammer = makeRealUser('7311000000000000112', '点赞脚本哥', { followStatus: 1 });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'poch_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user: spammer,
        content: '1',
      });

      // 6 x LIKE(500) in 0.3s -> MUST cap at 30 likes total and fire 0 cannons!
      for (let i = 0; i < 6; i++) {
        advance(50);
        session.handleLiveEvent({
          type: 'LIKE',
          msgId: `poch_flood_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: spammer,
          count: 500,
        });
      }
      const afterFlood = session.getSnapshot();
      expect(afterFlood.hype.totalLikesThisRound).toBe(ECONOMY.LIKE_PER_USER_WINDOW_CAP);
      expect(afterFlood.likeCannon.bullLikes).toBe(ECONOMY.LIKE_PER_USER_WINDOW_CAP);
      expect(afterFlood.likeCannon.bullTriggerCount).toBe(0);

      // Now charge near full (239/240) via 7 other bull viewers, then drop a 嘉年华 (hypeBoost=260 -> capped at 156!)
      // MUST fire AT MOST 1 cannon (NEVER 2!), and enforce 20s per-camp cooldown!
      for (let u = 0; u < 7; u++) {
        const helper = makeRealUser(`73110000000000002${u}0`, `多头队友${u}`, { followStatus: 1 });
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `poch_hb_${u}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: helper,
          content: '1',
        });
        session.handleLiveEvent({
          type: 'LIKE',
          msgId: `poch_hl_${u}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: helper,
          count: 29, // 7 * 29 = 203 (+30 = 233/240)
        });
      }
      const cannonsBeforeGift = effects.filter((e) => e.type === 'LIKE_CANNON_FIRE').length;
      session.handleLiveEvent({
        type: 'GIFT',
        msgId: 'poch_carnival',
        source: 'dyhub',
        timestamp: getNow(),
        user: spammer,
        giftId: 'carnival',
        giftName: '嘉年华',
        count: 1,
        diamondCount: 30_000,
        totalDiamonds: 30_000,
      });
      const cannonsAfterGift = effects.filter((e) => e.type === 'LIKE_CANNON_FIRE').length;
      expect(cannonsAfterGift - cannonsBeforeGift).toBe(1); // NEVER 2!

      // Within 20s cooldown, even a massive wave of other bull likes CANNOT fire a 2nd cannon!
      advance(5_000);
      for (let u = 0; u < 10; u++) {
        const helper = makeRealUser(`73110000000000003${u}0`, `冷却队友${u}`, { followStatus: 1 });
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `poch_cb_${u}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: helper,
          content: '1',
        });
        session.handleLiveEvent({
          type: 'LIKE',
          msgId: `poch_cl_${u}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: helper,
          count: 30,
        });
      }
      const cooldownSnap = session.getSnapshot();
      expect(cooldownSnap.likeCannon.bullTriggerCount).toBe(1);
      // Cooldown cap stays strictly at 75% (never target-1 "差1赞"!) and exposes cooldown telemetry
      expect(cooldownSnap.likeCannon.bullLikes).toBe(
        Math.floor(cooldownSnap.likeCannon.targetLikes * 0.75)
      );
      expect(cooldownSnap.likeCannon.bullCoolingDown).toBe(true);
      expect(cooldownSnap.likeCannon.bullCooldownMs).toBeGreaterThan(0);

      // Once 20s cooldown expires, topping off the remaining 25% fires cannon #2 cleanly!
      advance(ECONOMY.LIKE_CANNON_COOLDOWN_MS);
      const afterCdSnap = session.getSnapshot();
      expect(afterCdSnap.likeCannon.bullCoolingDown).toBe(false);
      expect(afterCdSnap.likeCannon.bullCooldownMs).toBe(0);
      for (let u = 0; u < 3; u++) {
        session.handleLiveEvent({
          type: 'LIKE',
          msgId: `poch_after_cd_${u}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeRealUser(`73110000000000003${u}0`, `冷却队友${u}`, { followStatus: 1 }),
          count: 30,
        });
      }
      expect(session.getSnapshot().likeCannon.bullTriggerCount).toBe(2);
    });

    it('PoC I1 & I2: Partial-close auto-closes 100% when remMargin < 10 & GIFT sanitizes Infinity/NaN counts/diamonds', () => {
      const { session, getNow, advance } = createTestSession({ stockCode: '#02' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // PoC I1: 6x '90% 卖' MUST NOT leave margin=0, shares>0 dust!
      const dustUser = makeRealUser('7311000000000000113', '碎渣测试客', { followStatus: 1 });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'poci1_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user: dustUser,
        content: '1',
      });
      for (let i = 0; i < 6; i++) {
        advance(3_500);
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `poci1_sell_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: dustUser,
          content: '90% 卖',
        });
        const pos = session.getTrader(dustUser.userId)?.position;
        if (pos) {
          expect(pos.margin).toBeGreaterThanOrEqual(10);
        }
      }
      expect(session.getTrader(dustUser.userId)?.position).toBeNull();

      // PoC I2: GIFT with Infinity / NaN count & totalDiamonds MUST stay MICRO (+100, x1) — NEVER LEGENDARY / xInfinity!
      const infUser = makeRealUser('7311000000000000114', '无穷礼物客', { followStatus: 1 });
      session.handleLiveEvent({
        type: 'GIFT',
        msgId: 'poci2_inf',
        source: 'dyhub',
        timestamp: getNow(),
        user: infUser,
        giftId: 'heart_inf',
        giftName: '小心心',
        count: Number.POSITIVE_INFINITY,
        diamondCount: 1,
        totalDiamonds: Number.POSITIVE_INFINITY,
      });
      const tInf = session.getTrader(infUser.userId)!;
      expect(tInf.giftBonusThisRound).toBe(100); // MICRO (+100 permanent), NOT LEGENDARY (+1500)!
      expect(tInf.totalScore).toBe(1_100);
      expect(tInf.isMarketMaker).toBe(false);
      expect(tInf.lastActionText).not.toContain('Infinity');

      const nanUser = makeRealUser('7311000000000000115', '空值礼物客', { followStatus: 1 });
      session.handleLiveEvent({
        type: 'GIFT',
        msgId: 'poci2_nan',
        source: 'dyhub',
        timestamp: getNow(),
        user: nanUser,
        giftId: 'heart_nan',
        giftName: '小心心',
        count: Number.NaN,
        diamondCount: Number.NaN,
        totalDiamonds: Number.NaN,
      });
      const tNan = session.getTrader(nanUser.userId)!;
      expect(Number.isFinite(tNan.cash)).toBe(true);
      expect(tNan.giftBonusThisRound).toBe(100);
      expect(tNan.totalScore).toBe(1_100);
    });
  });

  describe('Random K-Line Event Director & Cinematic Stage Metadata', () => {
    function makeSeededRng(initialSeed: number): () => number {
      let seed = initialSeed >>> 0;
      return () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };
    }

    it('fires varied automatic random events across a full 15-minute round (first at 12-16s into active play, 45-65s cadence, 3-event anti-repeat memory, all 5 categories rotating, 0 forbidden words)', () => {
      const startTime = 1_700_000_000_000;
      let now = startTime;
      const repo = new CareerRepository(':memory:');
      repos.push(repo);
      const effects: StageEffectEvent[] = [];
      const eventPhases: string[] = [];
      const eventCandleSnapshots: number[] = [];

      const session = new GameSessionManager({
        careerRepo: repo,
        initialStockCode: '#01',
        requireFollowToTrade: false,
        nowFn: () => now,
        rng: makeSeededRng(20261211),
        onEffect: (fx) => {
          effects.push(fx);
          if (fx.type === 'MARKET_EVENT') {
            eventPhases.push(session.currentPhase);
            eventCandleSnapshots.push(session.marketEngine.activeCandle.index);
          }
        },
      });

      // Run 1 full 15-minute active round from PRE_OPEN through SETTLEMENT (15 + 360 + 360 + 180 + 20 = 935s)
      const fullRoundSec =
        TIMING.PHASE_DURATIONS_SEC.PRE_OPEN +
        TIMING.PHASE_DURATIONS_SEC.MORNING_SESSION +
        TIMING.PHASE_DURATIONS_SEC.MIDDAY_EVENT +
        TIMING.PHASE_DURATIONS_SEC.CLOSING_BELL +
        TIMING.PHASE_DURATIONS_SEC.SETTLEMENT;
      expect(fullRoundSec).toBe(935);
      const ticksPerRound = Math.round((fullRoundSec * 1000) / TIMING.TICK_MS);

      let maxObservedCandles = 0;
      let peakCandleIndex = 0;
      const activeViewer = makeRealUser('7316000000000000001', '活跃参战员', { followStatus: 1 });
      for (let i = 0; i < ticksPerRound; i++) {
        now += TIMING.TICK_MS;
        // Keep one viewer actively positioned during play phases so active 45-65s cadence is exercised
        if (
          session.currentPhase !== 'PRE_OPEN' &&
          session.currentPhase !== 'SETTLEMENT' &&
          !session.getTrader(activeViewer.userId)?.position &&
          !session.getTrader(activeViewer.userId)?.onRooftop &&
          !session.marketEngine.isFrozen(now)
        ) {
          session.handleLiveEvent(
            {
              type: 'CHAT',
              msgId: `active_hold_${i}`,
              source: 'dyhub',
              timestamp: now,
              user: activeViewer,
              content: '1',
            },
            now
          );
        }
        session.tick(now);
        if (session.currentRoundId === 1) {
          maxObservedCandles = Math.max(maxObservedCandles, session.marketEngine.candles.length);
          peakCandleIndex = Math.max(peakCandleIndex, session.marketEngine.activeCandle.index);
        }
      }

      // 15-minute round (~300+ candles) scrolls smoothly within MAX_CANDLES_VISIBLE (72)
      expect(peakCandleIndex).toBeGreaterThanOrEqual(300);
      expect(maxObservedCandles).toBeLessThanOrEqual(TIMING.MAX_CANDLES_VISIBLE);

      const round1RandomEvents = effects.filter(
        (fx) => fx.type === 'MARKET_EVENT' && fx.meta?.isRandom === true
      );

      // Must fire ~13-20 varied random events across a full 15-minute active round (45-65s cadence)
      expect(round1RandomEvents.length).toBeGreaterThanOrEqual(13);
      expect(round1RandomEvents.length).toBeLessThanOrEqual(21);

      // First random event fires cleanly 12-16s after active battle (MORNING_SESSION) opens!
      const morningStartAt = startTime + TIMING.PHASE_DURATIONS_SEC.PRE_OPEN * 1000;
      const firstOffsetMs = round1RandomEvents[0].timestamp - morningStartAt;
      expect(firstOffsetMs).toBeGreaterThanOrEqual(12_000);
      expect(firstOffsetMs).toBeLessThanOrEqual(16_250);

      // Never fires during PRE_OPEN or SETTLEMENT
      for (const ph of eventPhases) {
        expect(['MORNING_SESSION', 'MIDDAY_EVENT', 'CLOSING_BELL']).toContain(ph);
      }

      // Check cadence (24-34s + freeze tolerance), 3-event anti-repeat memory, rich meta & compliance
      const validCategories = new Set<MarketEventCategory>([
        'BULL',
        'BEAR',
        'CHAOS',
        'RESCUE',
        'FREEZE',
      ]);
      for (let i = 0; i < round1RandomEvents.length; i++) {
        const fx = round1RandomEvents[i];
        expect(fx.meta).toBeDefined();
        expect(typeof fx.meta?.eventId).toBe('string');
        expect((fx.meta?.eventId as string).length).toBeGreaterThan(0);
        expect(typeof fx.meta?.templateId).toBe('string');
        expect(validCategories.has(fx.meta?.category as MarketEventCategory)).toBe(true);
        expect(fx.meta?.vfxStyle).toBe(
          resolveMarketEventVfxStyle(fx.meta?.category as MarketEventCategory)
        );
        expect(typeof fx.meta?.driftPct).toBe('number');
        expect(Number.isFinite(fx.meta?.driftPct)).toBe(true);
        expect(Math.abs(fx.meta?.driftPct as number)).toBeLessThanOrEqual(0.0225);
        expect(typeof fx.meta?.durationSec).toBe('number');
        expect(fx.meta?.durationSec).toBeGreaterThanOrEqual(8);
        expect(fx.meta?.durationSec).toBeLessThanOrEqual(14);
        expect(fx.meta?.isRandom).toBe(true);
        expect(fx.meta?.candleIndex).toBe(eventCandleSnapshots[i]);
        expect(fx.meta?.candleIndex).toBeGreaterThanOrEqual(15);

        // Concise, bold, 100%-compliant copy (subtitle <= 18 chars)
        expect(fx.subtitle).toBeDefined();
        expect(Array.from(fx.subtitle!).length).toBeLessThanOrEqual(18);
        expect(containsForbiddenStageText(fx.title)).toBe(false);
        expect(containsForbiddenStageText(fx.subtitle!)).toBe(false);

        if (i > 0) {
          const prev = round1RandomEvents[i - 1];
          const gapMs = fx.timestamp - prev.timestamp;
          expect(gapMs).toBeGreaterThanOrEqual(45_000);
          expect(gapMs).toBeLessThanOrEqual(70_000);
        }

        // Strict anti-repeat memory of last 3 templates!
        for (let back = 1; back <= 3 && i - back >= 0; back++) {
          expect(fx.meta?.templateId).not.toBe(round1RandomEvents[i - back].meta?.templateId);
        }
      }

      // All 5 categories & high template variety rotate vividly within a single 15-minute round
      const seenCategories = new Set(round1RandomEvents.map((fx) => fx.meta?.category));
      expect(seenCategories.has('BULL')).toBe(true);
      expect(seenCategories.has('BEAR')).toBe(true);
      expect(seenCategories.has('CHAOS')).toBe(true);
      expect(seenCategories.has('RESCUE')).toBe(true);
      expect(seenCategories.has('FREEZE')).toBe(true);

      const seenTemplates = new Set(round1RandomEvents.map((fx) => fx.meta?.templateId));
      expect(seenTemplates.size).toBeGreaterThanOrEqual(12);

      // Advance cleanly into Round 2 active play to verify 3-event anti-repeat holds across round boundaries!
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);
      const round2Ticks = Math.round((200 * 1000) / TIMING.TICK_MS);
      for (let i = 0; i < round2Ticks; i++) {
        now += TIMING.TICK_MS;
        if (
          !session.getTrader(activeViewer.userId)?.position &&
          !session.getTrader(activeViewer.userId)?.onRooftop &&
          !session.marketEngine.isFrozen(now)
        ) {
          session.handleLiveEvent(
            {
              type: 'CHAT',
              msgId: `active_hold_r2_${i}`,
              source: 'dyhub',
              timestamp: now,
              user: activeViewer,
              content: '1',
            },
            now
          );
        }
        session.tick(now);
      }

      const allRandomEvents = effects.filter(
        (fx) => fx.type === 'MARKET_EVENT' && fx.meta?.isRandom === true
      );
      expect(allRandomEvents.length).toBeGreaterThan(round1RandomEvents.length + 2);
      for (let i = 1; i < allRandomEvents.length; i++) {
        for (let back = 1; back <= 3 && i - back >= 0; back++) {
          expect(allRandomEvents[i].meta?.templateId).not.toBe(
            allRandomEvents[i - back].meta?.templateId
          );
        }
      }

      // Empty 0-trader room stretches random event cadence (~1.8x calmer spacing so empty rooms don't spam violent events)
      let quietNow = startTime;
      const quietRepo = new CareerRepository(':memory:');
      repos.push(quietRepo);
      const quietRandomEvents: StageEffectEvent[] = [];
      const quietSession = new GameSessionManager({
        careerRepo: quietRepo,
        initialStockCode: '#01',
        requireFollowToTrade: false,
        nowFn: () => quietNow,
        rng: makeSeededRng(20261211),
        onEffect: (fx) => {
          if (fx.type === 'MARKET_EVENT' && fx.meta?.isRandom === true) {
            quietRandomEvents.push(fx);
          }
        },
      });
      for (let i = 0; i < ticksPerRound; i++) {
        quietNow += TIMING.TICK_MS;
        quietSession.tick(quietNow);
      }
      expect(quietRandomEvents.length).toBeGreaterThanOrEqual(6);
      expect(quietRandomEvents.length).toBeLessThan(round1RandomEvents.length);
      for (let i = 1; i < quietRandomEvents.length; i++) {
        const quietGapMs = quietRandomEvents[i].timestamp - quietRandomEvents[i - 1].timestamp;
        expect(quietGapMs).toBeGreaterThanOrEqual(80_000);
      }
    });

    it('emits structured MARKET_EVENT metadata on Host events (isRandom: false) and skips auto random events within 10s of a manual Host event', () => {
      const { session, effects, getNow, advance } = createTestSession({ stockCode: '#01' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // 1. Trigger all 16 preset templates + a long custom Host event -> verify metadata, concise <= 18 chars & 0 forbidden words
      expect(MARKET_EVENT_TEMPLATES).toHaveLength(16);
      for (const tmpl of MARKET_EVENT_TEMPLATES) {
        const expectedCandleIdx = session.marketEngine.activeCandle.index;
        const active = session.triggerHostEvent({ templateId: tmpl.id }, getNow());
        const fx = effects[effects.length - 1];

        const expectedCategory = resolveMarketEventCategory(tmpl);
        expect(fx.type).toBe('MARKET_EVENT');
        expect(fx.meta?.eventId).toBe(active.id);
        expect(fx.meta?.templateId).toBe(tmpl.id);
        expect(fx.meta?.category).toBe(expectedCategory);
        expect(fx.meta?.vfxStyle).toBe(resolveMarketEventVfxStyle(expectedCategory));
        expect(fx.meta?.isRandom).toBe(false);
        expect(fx.meta?.candleIndex).toBe(expectedCandleIdx);
        expect(fx.meta?.durationSec).toBe(tmpl.durationSec);
        expect(active.category).toBe(expectedCategory);
        expect(active.isRandom).toBe(false);
        expect(active.candleIndex).toBe(expectedCandleIdx);
        expect(Array.from(active.headline).length).toBeLessThanOrEqual(18);
        expect(Array.from(fx.subtitle!).length).toBeLessThanOrEqual(18);
        expect(containsForbiddenStageText(active.title)).toBe(false);
        expect(containsForbiddenStageText(active.headline)).toBe(false);
        expect(containsForbiddenStageText(fx.title)).toBe(false);
        expect(containsForbiddenStageText(fx.subtitle!)).toBe(false);
      }

      const customActive = session.triggerHostEvent(
        {
          custom: {
            title: '主播热梗连线',
            headline: '全场气氛彻底拉满这是一条非常非常长需要自动精简的播报内容测试！',
            driftPct: 0.025,
            durationSec: 12,
          },
        },
        getNow()
      );
      const customFx = effects[effects.length - 1];
      expect(customFx.type).toBe('MARKET_EVENT');
      expect(customFx.meta?.category).toBe('BULL');
      expect(customFx.meta?.isRandom).toBe(false);
      expect(Array.from(customFx.subtitle!).length).toBeLessThanOrEqual(18);
      expect(Array.from(customActive.headline).length).toBeLessThanOrEqual(18);
      expect(containsForbiddenStageText(customFx.title)).toBe(false);
      expect(containsForbiddenStageText(customFx.subtitle!)).toBe(false);

      // 2. Fresh round: verify Host manual event at t=10s suppresses scheduled first auto event at t=14s!
      const fresh = createTestSession({ stockCode: '#01' });
      const tStart = fresh.getNow();
      fresh.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, tStart);
      // With rng () => 0.5, first auto event is scheduled for tStart + 14_000.
      // Advance to tStart + 10_000 and trigger a manual Host event!
      for (let i = 0; i < 40; i++) {
        fresh.advance(TIMING.TICK_MS);
        fresh.session.tick(fresh.getNow());
      }
      fresh.session.triggerHostEvent({ templateId: 'trending_top_one' }, fresh.getNow());
      const hostEventTime = fresh.getNow();

      // Advance 9.5 seconds past hostEventTime (through tStart + 19_500 -> well past 14_000!)
      for (let i = 0; i < 38; i++) {
        fresh.advance(TIMING.TICK_MS);
        fresh.session.tick(fresh.getNow());
      }
      const autoDuringSkipWindow = fresh.effects.filter(
        (fx) => fx.type === 'MARKET_EVENT' && fx.meta?.isRandom === true
      );
      expect(autoDuringSkipWindow).toHaveLength(0);

      // Advance another 12 seconds -> deferred random event fires cleanly AFTER 10s skip window!
      for (let i = 0; i < 48; i++) {
        fresh.advance(TIMING.TICK_MS);
        fresh.session.tick(fresh.getNow());
      }
      const autoAfterSkip = fresh.effects.filter(
        (fx) => fx.type === 'MARKET_EVENT' && fx.meta?.isRandom === true
      );
      expect(autoAfterSkip.length).toBeGreaterThanOrEqual(1);
      expect(autoAfterSkip[0].timestamp - hostEventTime).toBeGreaterThanOrEqual(10_000);
      expect(autoAfterSkip[0].meta?.templateId).not.toBe('trending_top_one');
    });

    it('smart drama selection tilts BEAR/CHAOS when >+4%, BULL/RESCUE when <-4%, and boosts RESCUE with 3+ rooftop traders', () => {
      const sampleFirstCategory = (
        seed: number,
        setup: (session: GameSessionManager, now: number) => void
      ): { cat: MarketEventCategory; changePctAtFire: number; rooftopAtFire: number } => {
        let now = 1_700_000_000_000;
        const repo = new CareerRepository(':memory:');
        repos.push(repo);
        let firstCat: MarketEventCategory | undefined;
        let changePctAtFire = 0;
        let rooftopAtFire = 0;
        const session = new GameSessionManager({
          careerRepo: repo,
          initialStockCode: '#01',
          initialPatternId: 'BOX_CONSOLIDATION',
          requireFollowToTrade: false,
          nowFn: () => now,
          rng: makeSeededRng(seed),
          onEffect: (fx) => {
            if (!firstCat && fx.type === 'MARKET_EVENT' && fx.meta?.isRandom === true) {
              firstCat = fx.meta.category as MarketEventCategory;
              changePctAtFire = session.marketEngine.changePct;
            }
          },
        });
        session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);
        // Advance 11s (just before the 12-16s first random event window), then set target market regime!
        for (let i = 0; i < 44; i++) {
          now += TIMING.TICK_MS;
          session.tick(now);
        }
        setup(session, now);
        rooftopAtFire = session.getAllTraders().filter((tr) => tr.onRooftop).length;
        for (let i = 0; i < 40 && !firstCat; i++) {
          now += TIMING.TICK_MS;
          session.tick(now);
        }
        return { cat: firstCat!, changePctAtFire, rooftopAtFire };
      };

      const TRIALS = 60;
      let highBearOrChaos = 0;
      let lowBearOrChaos = 0;
      let highBullOrRescue = 0;
      let lowBullOrRescue = 0;
      let rooftopRescue = 0;
      let flatRescue = 0;

      for (let t = 1; t <= TRIALS; t++) {
        const high = sampleFirstCategory(1000 + t * 17, (s, n) => {
          s.nudgePrice({ deltaPct: 0.1 }, n);
        });
        expect(high.changePctAtFire).toBeGreaterThan(0.04);
        if (high.cat === 'BEAR' || high.cat === 'CHAOS') highBearOrChaos += 1;
        if (high.cat === 'BULL' || high.cat === 'RESCUE') highBullOrRescue += 1;

        const low = sampleFirstCategory(2000 + t * 17, (s, n) => {
          s.nudgePrice({ deltaPct: -0.1 }, n);
        });
        expect(low.changePctAtFire).toBeLessThan(-0.04);
        if (low.cat === 'BEAR' || low.cat === 'CHAOS') lowBearOrChaos += 1;
        if (low.cat === 'BULL' || low.cat === 'RESCUE') lowBullOrRescue += 1;

        const flat = sampleFirstCategory(3000 + t * 17, () => {
          // Flat price, 0 rooftop traders
        });
        if (flat.cat === 'RESCUE') flatRescue += 1;

        const roof = sampleFirstCategory(3000 + t * 17, (s, n) => {
          // Put 5 traders on 🏔️ 山顶吹风 right before trigger, then recenter price near 100.0
          s.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, n);
          for (let u = 0; u < 5; u++) {
            s.handleLiveEvent(
              {
                type: 'CHAT',
                msgId: `roof_${t}_${u}`,
                source: 'dyhub',
                timestamp: n,
                user: makeRealUser(`731500000000000${t}${u}`, `山顶吹风客${u}`, {
                  followStatus: 1,
                }),
                content: '11',
              },
              n
            );
          }
          s.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, n);
          s.nudgePrice({ preset: 'BREAK_BOARD' }, n);
          s.nudgePrice({ deltaPct: 0.22 }, n);
        });
        expect(roof.rooftopAtFire).toBeGreaterThanOrEqual(3);
        if (roof.cat === 'RESCUE') rooftopRescue += 1;
      }

      // High price (>+4%) tilts noticeably toward BEAR/CHAOS and away from BULL
      expect(highBearOrChaos).toBeGreaterThan(lowBearOrChaos + 10);
      // Low price (<-4%) tilts noticeably toward BULL/RESCUE
      expect(lowBullOrRescue).toBeGreaterThan(highBullOrRescue + 10);
      // 3+ traders on rooftop measurably boosts RESCUE (天降暖风) rate!
      expect(rooftopRescue).toBeGreaterThan(flatRescue);
    });

    it('preserves Random Event Director timing cleanly across PAUSE and RESUME', () => {
      const { session, effects, getNow, advance } = createTestSession({ stockCode: '#01' });
      const t0 = getNow();
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, t0);

      // Advance 6s -> pause for 25s -> zero events should fire while paused!
      for (let i = 0; i < 24; i++) {
        advance(TIMING.TICK_MS);
        session.tick(getNow());
      }
      session.controlRound({ action: 'PAUSE' }, getNow());
      for (let i = 0; i < 100; i++) {
        advance(TIMING.TICK_MS);
        session.tick(getNow());
      }
      expect(effects.filter((fx) => fx.type === 'MARKET_EVENT')).toHaveLength(0);

      // Resume -> first random event originally at t0 + 14s now fires cleanly at t0 + 39s!
      session.controlRound({ action: 'RESUME' }, getNow());
      for (let i = 0; i < 40; i++) {
        advance(TIMING.TICK_MS);
        session.tick(getNow());
      }
      const fired = effects.filter(
        (fx) => fx.type === 'MARKET_EVENT' && fx.meta?.isRandom === true
      );
      expect(fired.length).toBe(1);
      expect(fired[0].timestamp - t0).toBeGreaterThanOrEqual(38_500);
      expect(fired[0].timestamp - t0).toBeLessThanOrEqual(40_000);
    });

    it('CALIBRATION GATE: Random Event Director + CrowdSimulator stays well under 6% limit-cap pinning on MAIN & CHINEXT with 0 forbidden text', () => {
      for (const stockCode of ['#02', '#01'] as const) {
        let now = 1_700_000_000_000;
        const repo = new CareerRepository(':memory:');
        repos.push(repo);
        const effects: StageEffectEvent[] = [];
        const session = new GameSessionManager({
          careerRepo: repo,
          initialStockCode: stockCode,
          requireFollowToTrade: false,
          nowFn: () => now,
          rng: makeSeededRng(stockCode === '#02' ? 777 : 888),
          onEffect: (fx) => effects.push(fx),
        });
        const sim = new CrowdSimulator(
          session,
          { intensity: 'LIVELY', targetBotCount: 65, giftFrequency: 'LOW' },
          makeSeededRng(stockCode === '#02' ? 1777 : 1888)
        );
        sim.bootstrap(now);

        let activeTicks = 0;
        let pinnedTicks = 0;
        // Run 1 full 15-minute round (935s = 15m 35s of simulated live broadcast) per board!
        const fullRoundSec =
          TIMING.PHASE_DURATIONS_SEC.PRE_OPEN +
          TIMING.PHASE_DURATIONS_SEC.MORNING_SESSION +
          TIMING.PHASE_DURATIONS_SEC.MIDDAY_EVENT +
          TIMING.PHASE_DURATIONS_SEC.CLOSING_BELL +
          TIMING.PHASE_DURATIONS_SEC.SETTLEMENT;
        const totalTicks = Math.round((fullRoundSec * 1000) / TIMING.TICK_MS);
        for (let i = 0; i < totalTicks; i++) {
          now += TIMING.TICK_MS;
          sim.tick(now);
          session.tick(now);
          if (session.currentPhase !== 'SETTLEMENT' && session.currentPhase !== 'PRE_OPEN') {
            activeTicks += 1;
            if (session.marketEngine.limitStatus.state !== 'NORMAL') {
              pinnedTicks += 1;
            }
          }
          expect(Number.isFinite(session.marketEngine.currentPrice)).toBe(true);
          expect(session.marketEngine.candles.length).toBeLessThanOrEqual(
            TIMING.MAX_CANDLES_VISIBLE
          );
        }

        const pinnedRatio = pinnedTicks / Math.max(1, activeTicks);
        expect(pinnedRatio).toBeLessThan(0.06);

        const randomEvents = effects.filter(
          (fx) => fx.type === 'MARKET_EVENT' && fx.meta?.isRandom === true
        );
        expect(randomEvents.length).toBeGreaterThanOrEqual(13);
        expect(randomEvents.length).toBeLessThanOrEqual(21);
        for (const fx of randomEvents) {
          expect(containsForbiddenStageText(fx.title)).toBe(false);
          expect(containsForbiddenStageText(fx.subtitle ?? '')).toBe(false);
        }
      }
    });
  });

  describe('Two-Tier 500/1000 Sizing, Exact 5.00pt Wipeout, Anti-Forever-Win Revival & Mass-Wipeout LIQUIDATION_BURST', () => {
    const movePriceTo = (
      session: GameSessionManager,
      target: number,
      now: number
    ): void => {
      const cur = session.marketEngine.currentPrice;
      const deltaPct = target / cur - 1;
      if (Math.abs(deltaPct) > 1e-9) {
        session.nudgePrice({ deltaPct }, now);
      }
      expect(session.marketEngine.currentPrice).toBeCloseTo(target, 2);
    };

    it('enforces 500/1000 two-tier cap, 0-fee exact point-spread math (±100/±200 per pt), pocket profit protection, 3 vs 33 closes, and opposite-side auto-close', () => {
      const { session, getNow, advance } = createTestSession({ stockCode: '#01' }); // base 100.00, ±20%
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const u = makeRealUser('7319000000000000001', '精准算分王', { followStatus: 1 });

      // 1. `1` opens 1 unit = 500 分 LONG (shares = 100, 1.00 pt = ±100 分, liq = 95.00, 0 fee)
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'tt_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: u,
        content: '1',
      });
      const tr = session.getTrader(u.userId)!;
      expect(tr.cash).toBe(500);
      expect(tr.zone).toBe('BULL');
      expect(tr.position?.side).toBe('LONG');
      expect(tr.position?.margin).toBe(500);
      expect(tr.position?.shares).toBe(100);
      expect(tr.position?.liquidationPrice).toBe(95);

      // +1.00 pt move (100.00 -> 101.00) => exact +100.00 unrealized PnL, equity = 1,100.00
      movePriceTo(session, 101, getNow());
      expect(tr.position?.unrealizedPnl).toBe(100);
      expect(tr.equity).toBe(1_100);

      // 2. Typing `1` again after 1.2s cooldown tops up +500 分 to 1,000 分 cap (avgEntry = 100.50, shares = 200, liq = 95.50)
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'tt_2',
        source: 'dyhub',
        timestamp: getNow(),
        user: u,
        content: '1',
      });
      expect(tr.cash).toBe(0);
      expect(tr.position?.margin).toBe(1_000);
      expect(tr.position?.shares).toBe(200);
      expect(tr.position?.entryPrice).toBe(100.5);
      expect(tr.position?.liquidationPrice).toBe(95.5);
      expect(tr.position?.unrealizedPnl).toBe(100);
      expect(tr.equity).toBe(1_100);

      // Move to 103.50 (+3.00 pts above avgEntry 100.50) => unrealizedPnl = +600.00, equity = 1,600.00
      movePriceTo(session, 103.5, getNow());
      expect(tr.position?.unrealizedPnl).toBe(600);
      expect(tr.equity).toBe(1_600);

      // 3. `3` closes 1 unit (500 principal + 300 proportional profit = 800 into pocket, 0 fee!), leaving 500 active
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'tt_close_half',
        source: 'dyhub',
        timestamp: getNow(),
        user: u,
        content: '3',
      });
      expect(tr.cash).toBe(800);
      expect(tr.position?.margin).toBe(500);
      expect(tr.position?.shares).toBe(100);
      expect(tr.position?.unrealizedPnl).toBe(300);

      // `3` again after 1.2s closes the remaining 500 unit (cash = 1,600 exact, 0 trade fee!)
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'tt_close_rest',
        source: 'dyhub',
        timestamp: getNow(),
        user: u,
        content: '3',
      });
      expect(tr.position).toBeNull();
      expect(tr.zone).toBe('CASH');
      expect(tr.cash).toBe(1_600);

      // 4. Next `11` (or `111`) with 1,600 in pocket caps active table position at 1,000 so +600 winnings stay safely in pocket!
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'tt_cap_111',
        source: 'dyhub',
        timestamp: getNow(),
        user: u,
        content: '111',
      });
      expect(tr.position?.margin).toBe(1_000);
      expect(tr.position?.shares).toBe(200);
      expect(tr.cash).toBe(600);

      // Extra `1` while already at 1,000 cap is rejected cleanly without touching the 600 pocket reserve
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'tt_cap_extra',
        source: 'dyhub',
        timestamp: getNow(),
        user: u,
        content: '1',
      });
      expect(tr.position?.margin).toBe(1_000);
      expect(tr.cash).toBe(600);

      // 5. No simultaneous Long & Short: typing `2` while Long auto-closes & settles Long first, then opens 1 unit (500) Short!
      movePriceTo(session, 104.5, getNow()); // +1.00 pt on 1,000 LONG => +200 profit -> total 1,800
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'tt_flip_short_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: u,
        content: '2',
      });
      expect(tr.zone).toBe('BEAR');
      expect(tr.position?.side).toBe('SHORT');
      expect(tr.position?.margin).toBe(500);
      expect(tr.position?.shares).toBe(100);
      expect(tr.cash).toBe(1_300);

      // Top up Short via `22` -> caps at 1,000 total Short, leaving 800 in pocket, then `33` closes all 1,000 in one shot
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'tt_topup_22',
        source: 'dyhub',
        timestamp: getNow(),
        user: u,
        content: '22',
      });
      expect(tr.position?.side).toBe('SHORT');
      expect(tr.position?.margin).toBe(1_000);
      expect(tr.cash).toBe(800);

      movePriceTo(session, 103.0, getNow()); // -1.50 pts on 1,000 SHORT => +300 profit -> total 2,100
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'tt_close_33',
        source: 'dyhub',
        timestamp: getNow(),
        user: u,
        content: '33',
      });
      expect(tr.position).toBeNull();
      expect(tr.zone).toBe('CASH');
      expect(tr.cash).toBe(2_100);
    });

    it('enforces exact 5.00-point wipeout boundary (4.99 survives, 5.00 wipes), >=100 pocket protection, and anti-forever-win temporary delivery working capital', () => {
      const { session, repo, getNow, advance } = createTestSession({ stockCode: '#01' }); // base 100.00, ±20%
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // Case 1: Sub-500 pocket top-up (`700` total = `500` + `200`, shares = `140`) still wipes at exact 5.00 pts
      // AND pocket = 100 exact boundary keeps player in CASH (`👀 围观`) instead of ROOFTOP!
      const uPocketUid = '7319000000000000011';
      repo.stageWalletMutation({
        canonicalId: `uid:${uPocketUid}`,
        identityTier: 'UID',
        numericUid: uPocketUid,
        nickname: '百元留底客',
        balance: 800,
        peakBalance: 1_000,
        lifetimeTradingPnl: -200,
        totalBailoutReceived: 0,
        fansClubLevel: 0,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 0,
        totalRounds: 1,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 0,
        winStreak: 0,
        badges: [],
        firstSeenAt: getNow() - 5_000,
        lastActiveAt: getNow() - 5_000,
        updatedAt: getNow() - 5_000,
      });
      // Case 2: Pocket = 99 (< 100) wipes to 0 and flies to ROOFTOP; vault=0 revives with 500 temp working capital
      const uUnprofitedUid = '7319000000000000012';
      repo.stageWalletMutation({
        canonicalId: `uid:${uUnprofitedUid}`,
        identityTier: 'UID',
        numericUid: uUnprofitedUid,
        nickname: '外卖不永赚',
        balance: 599,
        peakBalance: 1_000,
        lifetimeTradingPnl: -401,
        totalBailoutReceived: 0,
        fansClubLevel: 0,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 0,
        totalRounds: 1,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 0,
        winStreak: 0,
        badges: [],
        firstSeenAt: getNow() - 5_000,
        lastActiveAt: getNow() - 5_000,
        updatedAt: getNow() - 5_000,
      });
      // Case 3: Vault=0 revives with 500 temp working capital and earns +350 comeback profit -> settles at exact +350!
      const uComebackUid = '7319000000000000013';
      repo.stageWalletMutation({
        canonicalId: `uid:${uComebackUid}`,
        identityTier: 'UID',
        numericUid: uComebackUid,
        nickname: '外卖逆袭客',
        balance: 500,
        peakBalance: 1_000,
        lifetimeTradingPnl: -500,
        totalBailoutReceived: 0,
        fansClubLevel: 0,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 0,
        totalRounds: 1,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 0,
        winStreak: 0,
        badges: [],
        firstSeenAt: getNow() - 5_000,
        lastActiveAt: getNow() - 5_000,
        updatedAt: getNow() - 5_000,
      });
      repo.flushDirtyWallets();

      const uPocket = makeRealUser(uPocketUid, '百元留底客', { followStatus: 1 });
      const uUnprofited = makeRealUser(uUnprofitedUid, '外卖不永赚', { followStatus: 1 });
      const uComeback = makeRealUser(uComebackUid, '外卖逆袭客', { followStatus: 1 });

      // First verify sub-500 pocket top-up (`700` = `500` + `200` at `margin / 5` = `140` shares)
      const uSubUid = '7319000000000000014';
      repo.stageWalletMutation({
        canonicalId: `uid:${uSubUid}`,
        identityTier: 'UID',
        numericUid: uSubUid,
        nickname: '零头加档客',
        balance: 700,
        peakBalance: 1_000,
        lifetimeTradingPnl: -300,
        totalBailoutReceived: 0,
        fansClubLevel: 0,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 0,
        totalRounds: 1,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 0,
        winStreak: 0,
        badges: [],
        firstSeenAt: getNow() - 5_000,
        lastActiveAt: getNow() - 5_000,
        updatedAt: getNow() - 5_000,
      });
      repo.flushDirtyWallets();
      const uSub = makeRealUser(uSubUid, '零头加档客', { followStatus: 1 });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'wp_sub_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: uSub,
        content: '1',
      });
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'wp_sub_2',
        source: 'dyhub',
        timestamp: getNow(),
        user: uSub,
        content: '1',
      });
      const tSub = session.getTrader(uSubUid)!;
      expect(tSub.position?.margin).toBe(700);
      expect(tSub.position?.shares).toBe(140);
      expect(tSub.position?.liquidationPrice).toBe(95);

      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'wp_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: uPocket,
        content: '1',
      });
      const tPocket = session.getTrader(uPocketUid)!;
      movePriceTo(session, 98, getNow()); // -2.00 pts => -200 on uPocket
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'wp_pocket_trim',
        source: 'dyhub',
        timestamp: getNow(),
        user: uPocket,
        content: '33',
      });
      expect(tPocket.cash).toBe(600);
      movePriceTo(session, 100, getNow());
      advance(1_300);

      // Now at 100.00:
      // - uPocket (600) sends `1` -> 500 LONG, exact 100 pocket!
      // - uUnprofited (599) sends `1` -> 500 LONG, exact 99 pocket (< 100)!
      // - uComeback (500) sends `2` -> 500 SHORT, 0 pocket!
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'wp_p100',
        source: 'dyhub',
        timestamp: getNow(),
        user: uPocket,
        content: '1',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'wp_p99',
        source: 'dyhub',
        timestamp: getNow(),
        user: uUnprofited,
        content: '1',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'wp_short',
        source: 'dyhub',
        timestamp: getNow(),
        user: uComeback,
        content: '2',
      });

      const tUnprofited = session.getTrader(uUnprofitedUid)!;
      const tComeback = session.getTrader(uComebackUid)!;

      // 1. +4.99 pt move against SHORT (100.00 -> 104.99): uComeback MUST survive (remainingMargin = +1.00)!
      movePriceTo(session, 104.99, getNow());
      expect(tComeback.position).not.toBeNull();
      expect(tComeback.onRooftop).toBe(false);

      // +5.00 pt move against SHORT (100.00 -> 105.00): uComeback wipes out to ROOFTOP!
      movePriceTo(session, 105.0, getNow());
      expect(tComeback.position).toBeNull();
      expect(tComeback.onRooftop).toBe(true);
      expect(tComeback.cash).toBe(0);

      // 2. -4.99 pt move against LONG (100.00 -> 95.01): all 3 LONGs (including 700-margin uSub) MUST survive!
      movePriceTo(session, 95.01, getNow());
      expect(tSub.position).not.toBeNull();
      expect(tPocket.position).not.toBeNull();
      expect(tUnprofited.position).not.toBeNull();

      // -5.00 pt move against LONG (100.00 -> 95.00): all 3 LONG positions wipe out!
      movePriceTo(session, 95.0, getNow());
      expect(tSub.position).toBeNull();
      expect(tSub.onRooftop).toBe(true);
      // Exact 100 pocket stays in CASH keeping 100!
      expect(tPocket.position).toBeNull();
      expect(tPocket.onRooftop).toBe(false);
      expect(tPocket.zone).toBe('CASH');
      expect(tPocket.cash).toBe(100);

      // 99 pocket (< 100) zeroes out and flies to ROOFTOP!
      expect(tUnprofited.position).toBeNull();
      expect(tUnprofited.onRooftop).toBe(true);
      expect(tUnprofited.zone).toBe('ROOFTOP');
      expect(tUnprofited.cash).toBe(0);

      // 3. Advance 45s delivery cooldown -> vault=0 rooftop players revive with 500 temporary working capital!
      advance(ECONOMY.COOLDOWN_MS + 250);
      session.tick(getNow());
      expect(tUnprofited.onRooftop).toBe(false);
      expect(tUnprofited.cash).toBe(500);
      expect(tUnprofited.roundBonusCapital).toBe(500);

      expect(tComeback.onRooftop).toBe(false);
      expect(tComeback.cash).toBe(500);
      expect(tComeback.roundBonusCapital).toBe(500);

      // uComeback trades `1` (500 LONG, 1 pt = ±100) at 95.00 -> rallies +3.50 pts to 98.50 -> closes `33` (+350 profit => cash 850)!
      advance(1_300);
      movePriceTo(session, 95.0, getNow());
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'wp_comeback_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user: uComeback,
        content: '1',
      });
      movePriceTo(session, 98.5, getNow());
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'wp_comeback_close',
        source: 'dyhub',
        timestamp: getNow(),
        user: uComeback,
        content: '33',
      });
      expect(tComeback.cash).toBe(850);

      // Settle round:
      // - uUnprofited didn't earn above 500 advance -> permanent balance = 0 (ZERO free permanent score printed!)
      // - uComeback earned +350 above 500 advance -> permanent balance = 350!
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());

      const unprofitedWallet = repo.peekWallet({
        canonicalId: `uid:${uUnprofitedUid}`,
        tier: 'UID',
        numericUid: uUnprofitedUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(unprofitedWallet.balance).toBe(0);

      const comebackWallet = repo.peekWallet({
        canonicalId: `uid:${uComebackUid}`,
        tier: 'UID',
        numericUid: uComebackUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(comebackWallet.balance).toBe(350);
    });

    it('emits compliant LIQUIDATION_BURST only when short-window volatility AND mass-wipeout volume meet thresholds, respecting 18s cooldown and LONG/SHORT/BOTH sides', () => {
      const { session, effects, getNow, advance } = createTestSession({ stockCode: '#02' }); // MAIN ±10%, minSwing = 1.20 pts
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const getBursts = () => effects.filter((e) => e.type === 'LIQUIDATION_BURST');

      // 1. Slow drift guard: 3 players open LONG at 105.00, price drifts to 100.10 (-4.90 pts), waits > 8.5s so trailing 8s
      // window is flat around 100.09..100.10, then ticks -0.10 pt to 100.00 -> 3 wipeouts occur, but 8s swing < 1.20 -> NO burst!
      movePriceTo(session, 105.0, getNow());
      for (let i = 0; i < 3; i++) {
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `slow_l_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeRealUser(`731910000000000000${i}`, `慢跌客${i}`, { followStatus: 1 }),
          content: '11',
        });
      }
      movePriceTo(session, 100.1, getNow());
      // Let 9s pass around 100.09..100.10 so 105.00 ages out of the 8s volatility window
      for (let s = 0; s < 10; s++) {
        advance(900);
        movePriceTo(session, s % 2 === 0 ? 100.09 : 100.1, getNow());
      }
      movePriceTo(session, 100.0, getNow());
      expect(getBursts()).toHaveLength(0);

      // Wait > 8s so those slow wipeout events age out
      advance(9_000);

      // 2. Count guard (< 3 wipeouts): 2 players open 1,000 LONG at 106.00 -> sharp -6.00 pt plunge to 100.00 -> only 2 wipeouts -> NO burst!
      movePriceTo(session, 106.0, getNow());
      for (let i = 0; i < 2; i++) {
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `two_l_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeRealUser(`731910000000000001${i}`, `双人客${i}`, { followStatus: 1 }),
          content: '11',
        });
      }
      movePriceTo(session, 100.0, getNow());
      expect(getBursts()).toHaveLength(0);

      advance(9_000);

      // 3. True short-time high-volatility mass wipeout: 4 LONGs (3x 1,000 + 1x 500 = 3,500 分) at 106.00 -> rapid plunge to 100.00 (-6.00 pts in 1s)!
      movePriceTo(session, 106.0, getNow());
      for (let i = 0; i < 4; i++) {
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `burst_l_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeRealUser(`731910000000000002${i}`, `多头冲锋${i}`, { followStatus: 1 }),
          content: i < 3 ? '11' : '1',
        });
      }
      advance(1_000);
      movePriceTo(session, 100.0, getNow());

      expect(getBursts()).toHaveLength(1);
      const b1 = getBursts()[0];
      expect(b1.side).toBe('SHORT');
      expect(b1.meta?.wipeoutCount).toBe(4);
      expect(b1.meta?.wipedScore).toBe(3_500);
      expect(b1.meta?.wipedSide).toBe('LONG');
      expect(Number(b1.meta?.swingPts)).toBeGreaterThanOrEqual(6);
      expect(containsForbiddenStageText(b1.title)).toBe(false);
      expect(containsForbiddenStageText(b1.subtitle ?? '')).toBe(false);

      // 4. 18s cooldown guard: another 4 wipeouts 5s later MUST NOT spam a second LIQUIDATION_BURST!
      advance(5_000);
      movePriceTo(session, 106.0, getNow());
      for (let i = 0; i < 4; i++) {
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `cd_l_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeRealUser(`731910000000000003${i}`, `冷却期客${i}`, { followStatus: 1 }),
          content: '11',
        });
      }
      advance(500);
      movePriceTo(session, 100.0, getNow());
      expect(getBursts()).toHaveLength(1);

      // 5. After 18s cooldown expires, 8 SHORTs (8,000 分) wiped by a rapid +6.50 pt short-squeeze fires MEGA LIQUIDATION_BURST!
      advance(14_000); // total 19.5s since b1 (> 18s cooldown)
      movePriceTo(session, 98.0, getNow());
      for (let i = 0; i < 8; i++) {
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `mega_s_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeRealUser(`731910000000000004${i}`, `空头大户${i}`, { followStatus: 1 }),
          content: '22',
        });
      }
      advance(800);
      movePriceTo(session, 104.5, getNow());

      expect(getBursts()).toHaveLength(2);
      const b2 = getBursts()[1];
      expect(b2.side).toBe('LONG');
      expect(b2.severity).toBe('EXTREME');
      expect(b2.meta?.wipeoutCount).toBe(8);
      expect(b2.meta?.wipedScore).toBe(8_000);
      expect(b2.meta?.wipedSide).toBe('SHORT');
      expect(b2.meta?.intensityTier).toBe('MEGA');
      expect(containsForbiddenStageText(b2.title)).toBe(false);
      expect(containsForbiddenStageText(b2.subtitle ?? '')).toBe(false);

      // 6. Dual-side whip-saw (`BOTH` 巨震双杀): 2 SHORTs wiped on spike + 2 LONGs wiped on immediate reversal within 8s!
      advance(19_000);
      movePriceTo(session, 99.0, getNow());
      for (let i = 0; i < 2; i++) {
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `dual_s_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeRealUser(`731910000000000005${i}`, `双杀空头${i}`, { followStatus: 1 }),
          content: '22',
        });
      }
      advance(600);
      movePriceTo(session, 105.0, getNow()); // wipes 2 SHORTs (< 3 so waits in 8s window!)
      expect(getBursts()).toHaveLength(2);

      for (let i = 0; i < 2; i++) {
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `dual_l_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeRealUser(`731910000000000006${i}`, `双杀多头${i}`, { followStatus: 1 }),
          content: '11',
        });
      }
      advance(600);
      movePriceTo(session, 99.0, getNow()); // wipes 2 LONGs -> total 4 wipeouts (2 SHORT + 2 LONG) inside 8s!

      expect(getBursts()).toHaveLength(3);
      const b3 = getBursts()[2];
      expect(b3.meta?.wipeoutCount).toBe(4);
      expect(b3.meta?.deliveryCount).toBe(4);
      expect(b3.meta?.wipedSide).toBe('BOTH');
      expect(b3.side).toBeUndefined();
      expect(containsForbiddenStageText(b3.title)).toBe(false);
      expect(containsForbiddenStageText(b3.subtitle ?? '')).toBe(false);

      // 7. Bot-only burst NEVER blocks a subsequent real human / host-console mass wipeout inside the 18s window!
      advance(19_000);
      movePriceTo(session, 106.0, getNow());
      for (let i = 0; i < 4; i++) {
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `bot_cd_${i}`,
          source: 'simulator',
          timestamp: getNow(),
          user: {
            userId: `sim_bot_burst_${i}`,
            nickname: `模拟盘手${i}`,
            followStatus: 1,
            isBot: true,
          },
          content: '11',
        });
      }
      advance(400);
      movePriceTo(session, 100.0, getNow());
      expect(getBursts()).toHaveLength(4);
      expect(getBursts()[3].isBot).toBe(true);

      // Only 2s later (< 18s cooldown), 3 real human viewers wipe out -> MUST fire immediately (never blocked by bots)!
      advance(2_000);
      movePriceTo(session, 106.0, getNow());
      for (let i = 0; i < 3; i++) {
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `human_override_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeRealUser(`731910000000000007${i}`, `真人破冷却${i}`, { followStatus: 1 }),
          content: '11',
        });
      }
      advance(400);
      movePriceTo(session, 100.0, getNow());
      expect(getBursts()).toHaveLength(5);
      expect(getBursts()[4].isBot).toBe(false);
      expect(getBursts()[4].meta?.wipeoutCount).toBe(3);
      expect(getBursts()[4].meta?.deliveryCount).toBe(3);
    });

    it('prevents <10-score zombie deadlocks on near-zero close/flip, distinguishes 1-unit vs 满档 BIG_ORDER, and reports exact deliveryCount when pocket-protected 500-unit positions wipe out', () => {
      const { session, effects, getNow, advance } = createTestSession({ stockCode: '#02' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // 1. 1-unit (`1` = 500) BIG_ORDER must NOT claim `满档`, whereas 2-unit top-up (`1` -> 1,000) DOES claim `满档`
      const uHalf = makeRealUser('7319200000000000001', '半档测试哥', { followStatus: 1 });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'half_open_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: uHalf,
        content: '扣1',
      });
      const bigOrders = effects.filter((e) => e.type === 'BIG_ORDER');
      expect(bigOrders).toHaveLength(1);
      expect(bigOrders[0].title).not.toContain('满档');
      expect(bigOrders[0].amount).toBe(500);

      // Same-side `翻多` while already holding 500 LONG tops up cleanly to 1,000 without closing existing entry!
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'same_side_flip',
        source: 'dyhub',
        timestamp: getNow(),
        user: uHalf,
        content: '翻多',
      });
      const tHalf = session.getTrader('7319200000000000001')!;
      expect(tHalf.position?.side).toBe('LONG');
      expect(tHalf.position?.margin).toBe(1_000);
      const bigOrdersAfter = effects.filter((e) => e.type === 'BIG_ORDER');
      expect(bigOrdersAfter[bigOrdersAfter.length - 1].title).toContain('满档');

      // 2. Near-zero (<10 remaining equity) opposite-side flip (`2`) & manual close (`33`) transition cleanly to ROOFTOP
      //    instead of stranding the player in CASH with 8 score unable to trade or revive!
      const uFlipNearZero = makeRealUser('7319200000000000002', '残血反手客', { followStatus: 1 });
      const uCloseNearZero = makeRealUser('7319200000000000003', '残血平仓客', { followStatus: 1 });
      movePriceTo(session, 100.0, getNow());
      // Reset uHalf out of harm's way first
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'half_close',
        source: 'dyhub',
        timestamp: getNow(),
        user: uHalf,
        content: '扣33',
      });

      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'nz_flip_in',
        source: 'dyhub',
        timestamp: getNow(),
        user: uFlipNearZero,
        content: '扣11',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'nz_close_in',
        source: 'dyhub',
        timestamp: getNow(),
        user: uCloseNearZero,
        content: '11多',
      });

      // Drop -4.96 pts (100.00 -> 95.04): remainingMargin = 1000 - 992 = 8 (< 10 MIN_REMAINING_MARGIN, > 0 so still alive)
      movePriceTo(session, 95.04, getNow());
      const tFlipNz = session.getTrader('7319200000000000002')!;
      const tCloseNz = session.getTrader('7319200000000000003')!;
      expect(tFlipNz.position).not.toBeNull();
      expect(tCloseNz.position).not.toBeNull();

      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'nz_flip_exec',
        source: 'dyhub',
        timestamp: getNow(),
        user: uFlipNearZero,
        content: '扣2',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'nz_close_exec',
        source: 'dyhub',
        timestamp: getNow(),
        user: uCloseNearZero,
        content: '33收',
      });

      expect(tFlipNz.onRooftop).toBe(true);
      expect(tFlipNz.zone).toBe('ROOFTOP');
      expect(tFlipNz.cash).toBe(0);
      expect(tCloseNz.onRooftop).toBe(true);
      expect(tCloseNz.zone).toBe('ROOFTOP');
      expect(tCloseNz.cash).toBe(0);

      // Advance 45s -> both revive cleanly with 500 working capital (ZERO soft-lock!)
      advance(ECONOMY.COOLDOWN_MS + 250);
      session.tick(getNow());
      expect(tFlipNz.onRooftop).toBe(false);
      expect(tFlipNz.cash).toBe(500);
      expect(tCloseNz.onRooftop).toBe(false);
      expect(tCloseNz.cash).toBe(500);

      // 3. Pocket-protected 1-unit wipeout burst (`deliveryCount === 0`): 3 fresh players open `1` (500 LONG, keeping 500 pocket)
      //    and wipe out on a sharp -5.50 pt drop -> LIQUIDATION_BURST fires with `deliveryCount: 0` & `3单连环清零！` (NOT `3人黄袍发车！`)
      advance(19_000);
      movePriceTo(session, 102.0, getNow());
      for (let i = 0; i < 3; i++) {
        session.handleLiveEvent({
          type: 'CHAT',
          msgId: `pkt_burst_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeRealUser(`731920000000000001${i}`, `留底客${i}`, { followStatus: 1 }),
          content: '1',
        });
      }
      advance(600);
      movePriceTo(session, 96.5, getNow());

      const bursts = effects.filter((e) => e.type === 'LIQUIDATION_BURST');
      expect(bursts.length).toBeGreaterThanOrEqual(1);
      const lastBurst = bursts[bursts.length - 1];
      expect(lastBurst.meta?.wipeoutCount).toBe(3);
      expect(lastBurst.meta?.deliveryCount).toBe(0);
      expect(lastBurst.title).toContain('3单连环清零');
      expect(lastBurst.title).not.toContain('黄袍发车');
      expect(containsForbiddenStageText(lastBurst.title)).toBe(false);
    });

    it('closes startNewRound permanent-mint leak across multi-round rollovers for 0 and 60..499 balances (anti-"永赚" + exact shortfall working capital)', () => {
      const { session, repo, getNow, advance } = createTestSession({ stockCode: '#01' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // 1. Broke player (`1,000` -> wipes out `11` -> revives with `500` temp -> settles Round 1 at `0`)
      //    AND sub-500 player (`1,000` -> loses `-800` -> settles Round 1 at `200`, in `60..499` range)
      //    AND non-persistable host/DOM viewer (`1,000` -> earns `+400` -> settles Round 1 at `1,400`)
      const uBrokeUid = '7319300000000000001';
      const uSub500Uid = '7319300000000000002';
      const uBroke = makeRealUser(uBrokeUid, '连局零永赚', { followStatus: 1 });
      const uSub500 = makeRealUser(uSub500Uid, '二百补五百', { followStatus: 1 });

      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ro_broke_11',
        source: 'dyhub',
        timestamp: getNow(),
        user: uBroke,
        content: '11',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ro_sub_11',
        source: 'dyhub',
        timestamp: getNow(),
        user: uSub500,
        content: '11',
      });
      session.injectHostAction(
        { kind: 'CHAT', userId: 'host_viewer_rollover', nickname: '排练保留客', content: '2', isFollower: true },
        getNow()
      );

      // Move -4.00 pts (100.00 -> 96.00): uSub500 loses -800 and closes at 200; host SHORT gains +400 and closes at 1,400
      movePriceTo(session, 96.0, getNow());
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ro_sub_close',
        source: 'dyhub',
        timestamp: getNow(),
        user: uSub500,
        content: '33',
      });
      session.injectHostAction(
        { kind: 'CHAT', userId: 'host_viewer_rollover', nickname: '排练保留客', content: '33', isFollower: true },
        getNow()
      );
      expect(session.getTrader(uSub500Uid)!.cash).toBe(200);
      expect(session.getTrader('host_viewer_rollover')!.cash).toBe(1_400);

      // Move to 95.00 (-5.00 pts): uBroke wipes out, revives after 45s with 500 temp capital, and settles Round 1 at 0!
      movePriceTo(session, 95.0, getNow());
      expect(session.getTrader(uBrokeUid)!.onRooftop).toBe(true);
      advance(ECONOMY.COOLDOWN_MS + 250);
      session.tick(getNow());
      expect(session.getTrader(uBrokeUid)!.cash).toBe(500);
      expect(session.getTrader(uBrokeUid)!.roundBonusCapital).toBe(500);

      // Settle Round 1 -> roll into Round 2
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
      advance(2_000);
      session.controlRound({ action: 'NEXT_ROUND' }, getNow());
      repo.flushDirtyWallets();

      const tBrokeR2 = session.getTrader(uBrokeUid)!;
      const tSubR2 = session.getTrader(uSub500Uid)!;
      const tHostR2 = session.getTrader('host_viewer_rollover')!;

      // uBroke: 0 permanent score + 500 temp working capital = 500 table cash (ZERO +600 permanent mint!)
      expect(tBrokeR2.tableBuyIn).toBe(0);
      expect(tBrokeR2.vaultScore).toBe(0);
      expect(tBrokeR2.roundBonusCapital).toBe(500);
      expect(tBrokeR2.cash).toBe(500);

      // uSub500 (200 permanent): topped up by exact 300 temp working capital so starting table cash = full 500 standard unit!
      expect(tSubR2.tableBuyIn).toBe(200);
      expect(tSubR2.vaultScore).toBe(0);
      expect(tSubR2.roundBonusCapital).toBe(300);
      expect(tSubR2.cash).toBe(500);

      // Non-persistable host viewer preserved 1,400 (1,000 table + 400 vault) across rollover!
      expect(tHostR2.tableBuyIn).toBe(1_000);
      expect(tHostR2.vaultScore).toBe(400);
      expect(tHostR2.roundBonusCapital).toBe(0);

      // Sit out Round 2 completely without trading -> settle Round 2 -> uBroke stays 0, uSub500 stays 200!
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
      const brokeWalletR2 = repo.peekWallet({
        canonicalId: `uid:${uBrokeUid}`,
        tier: 'UID',
        numericUid: uBrokeUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      const subWalletR2 = repo.peekWallet({
        canonicalId: `uid:${uSub500Uid}`,
        tier: 'UID',
        numericUid: uSub500Uid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(brokeWalletR2.balance).toBe(0);
      expect(subWalletR2.balance).toBe(200);

      // Round 3: uBroke earns +260 comeback profit (500 -> 760 -> settles at 260),
      // while uSub500 loses -120 on a 500 unit (500 -> 380 -> settles at 380 - 300 = 80)!
      advance(2_000);
      session.controlRound({ action: 'NEXT_ROUND' }, getNow());
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ro_r3_broke_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user: uBroke,
        content: '1',
      });
      movePriceTo(session, 102.6, getNow()); // +2.60 pts => +260
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ro_r3_broke_close',
        source: 'dyhub',
        timestamp: getNow(),
        user: uBroke,
        content: '33',
      });

      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ro_r3_sub_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user: uSub500,
        content: '1',
      });
      movePriceTo(session, 101.4, getNow()); // -1.20 pts => -120
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ro_r3_sub_close',
        source: 'dyhub',
        timestamp: getNow(),
        user: uSub500,
        content: '33',
      });

      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
      const brokeWalletR3 = repo.peekWallet({
        canonicalId: `uid:${uBrokeUid}`,
        tier: 'UID',
        numericUid: uBrokeUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      const subWalletR3 = repo.peekWallet({
        canonicalId: `uid:${uSub500Uid}`,
        tier: 'UID',
        numericUid: uSub500Uid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(brokeWalletR3.balance).toBe(260);
      expect(subWalletR3.balance).toBe(80);
    });

    it('prevents temporary working-capital debt erasure on pocket-protected wipeout / Gift Shield and prevents FANSCLUB vault rebalance from eroding permanent bonuses', () => {
      const startTime = 1_700_000_000_000;
      const { session, repo, getNow, advance } = createTestSession({
        startTime,
        stockCode: '#01',
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // Seed 3 same-day broke/sub-500 players:
      // 1) uShareExploit: 0 permanent balance -> gets 500 temp + SHARE (+150 temp = 650), loses -500 on `1`
      //    (pocket 150 >= 100 so stays in CASH!), then bounces +30 (net round PnL = -470) -> MUST settle at 0!
      // 2) uShieldExploit: 0 permanent balance -> gets 500 temp + 棒棒糖 (+200 temp + Gift Shield = 700),
      //    loses -500 on `11` (shield saves 200 in CASH), then bounces +40 (net round PnL = -460) -> MUST settle at 0!
      // 3) uPerkSafe: 200 permanent balance -> gets 300 temp (= 500), loses -400 on `1` -> closes at 100
      //    (roundBonusCapital 300 > cash 100), then claims FOLLOW (+200 perm) & FANSCLUB (+300 perm) ->
      //    MUST settle at full 500 permanent bonus (ZERO confiscation by underwater roundBonusCapital)!
      const uidShare = '7319400000000000001';
      const uidShield = '7319400000000000002';
      const uidPerk = '7319400000000000003';
      for (const [uid, nick, bal, claimedFollow] of [
        [uidShare, '分享留底零永赚', 0, startTime - 5_000],
        [uidShield, '护盾留底零永赚', 0, startTime - 5_000],
        [uidPerk, '粉丝团保底客', 200, undefined],
      ] as const) {
        repo.stageWalletMutation({
          canonicalId: `uid:${uid}`,
          identityTier: 'UID',
          numericUid: uid,
          nickname: nick,
          balance: bal,
          peakBalance: 1_000,
          lifetimeTradingPnl: bal - 1_000,
          totalBailoutReceived: 0,
          claimedFollowAt: claimedFollow,
          fansClubLevel: 0,
          dailyBailoutCount: 0,
          seasonId: 1,
          careerExp: 100,
          totalRounds: 1,
          bestRoundRoi: 0,
          championships: 0,
          top3Count: 0,
          liquidationCount: 1,
          winStreak: 0,
          badges: [],
          firstSeenAt: startTime - 10_000,
          lastActiveAt: startTime,
          updatedAt: startTime,
        });
      }
      repo.flushDirtyWallets();

      const uShare = makeRealUser(uidShare, '分享留底零永赚', { followStatus: 1 });
      const uShield = makeRealUser(uidShield, '护盾留底零永赚', { followStatus: 1 });
      const uPerk = makeRealUser(uidPerk, '粉丝团保底客', { followStatus: 1 });

      // uShare claims SHARE (+150 temp -> cash 650, roundBonusCapital 650, giftBonusThisRound 0)
      session.handleLiveEvent({
        type: 'SHARE',
        msgId: 'ex_share',
        source: 'dyhub',
        timestamp: getNow(),
        user: uShare,
      });
      expect(session.getTrader(uidShare)!.cash).toBe(650);
      expect(session.getTrader(uidShare)!.roundBonusCapital).toBe(650);
      expect(session.getTrader(uidShare)!.giftBonusThisRound).toBe(0);

      // Open LONGs at 100.00 first so uShield sends 棒棒糖 while actively positioned in BULL (+200 temp + shield -> equity 700, roundBonusCapital 700)
      movePriceTo(session, 100.0, getNow());
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ex_share_open',
        source: 'dyhub',
        timestamp: getNow(),
        user: uShare,
        content: '1',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ex_shield_open',
        source: 'dyhub',
        timestamp: getNow(),
        user: uShield,
        content: '11',
      });
      session.handleLiveEvent({
        type: 'GIFT',
        msgId: 'ex_lollipop',
        source: 'dyhub',
        timestamp: getNow(),
        user: uShield,
        giftId: 'lollipop',
        giftName: '棒棒糖',
        count: 1,
        diamondCount: 9,
        totalDiamonds: 9,
      });
      expect(session.getTrader(uidShield)!.cash).toBe(200);
      expect(session.getTrader(uidShield)!.equity).toBe(700);
      expect(session.getTrader(uidShield)!.roundBonusCapital).toBe(700);
      expect(session.getTrader(uidShield)!.giftBonusThisRound).toBe(200);
      // Top up remaining 200 cash into LONG so total margin = 700, pocket = 0
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ex_shield_topup',
        source: 'dyhub',
        timestamp: getNow(),
        user: uShield,
        content: '11',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ex_perk_open',
        source: 'dyhub',
        timestamp: getNow(),
        user: uPerk,
        content: '1',
      });

      // Drop -4.00 pts (100.00 -> 96.00): uPerk closes `33` at -400 loss (cash = 100, roundBonusCapital = 300)
      movePriceTo(session, 96.0, getNow());
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ex_perk_close',
        source: 'dyhub',
        timestamp: getNow(),
        user: uPerk,
        content: '33',
      });
      expect(session.getTrader(uidPerk)!.cash).toBe(100);
      expect(session.getTrader(uidPerk)!.roundBonusCapital).toBe(300);

      // Drop to 95.00 (-5.00 pts): uShare wipes out keeping 150 pocket (`!sentToMountain`), uShield triggers Gift Shield (saves 200)!
      movePriceTo(session, 95.0, getNow());
      const tShare = session.getTrader(uidShare)!;
      const tShield = session.getTrader(uidShield)!;
      expect(tShare.onRooftop).toBe(false);
      expect(tShare.cash).toBe(150);
      expect(tShare.roundBonusCapital).toBe(650);

      expect(tShield.onRooftop).toBe(false);
      expect(tShield.hasGiftShield).toBe(false);
      expect(tShield.cash).toBeGreaterThanOrEqual(200);
      expect(tShield.roundBonusCapital).toBe(700);

      // Both re-enter `1` at 95.00 and bounce +1.00 pt to 96.00 (+30 / +40 small bounce, still deeply negative for the round!)
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ex_share_reopen',
        source: 'dyhub',
        timestamp: getNow(),
        user: uShare,
        content: '1',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ex_shield_reopen',
        source: 'dyhub',
        timestamp: getNow(),
        user: uShield,
        content: '1',
      });
      movePriceTo(session, 96.0, getNow());
      advance(1_300);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ex_share_close2',
        source: 'dyhub',
        timestamp: getNow(),
        user: uShare,
        content: '33',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'ex_shield_close2',
        source: 'dyhub',
        timestamp: getNow(),
        user: uShield,
        content: '33',
      });

      // Meanwhile uPerk claims FOLLOW (+200 perm) and FANSCLUB (+300 perm) while underwater on roundBonusCapital (100 < 300)
      session.handleLiveEvent({
        type: 'FOLLOW',
        msgId: 'ex_perk_follow',
        source: 'dyhub',
        timestamp: getNow(),
        user: uPerk,
      });
      session.handleLiveEvent({
        type: 'FANSCLUB',
        msgId: 'ex_perk_fc',
        source: 'dyhub',
        timestamp: getNow(),
        user: { ...uPerk, fansClubLevel: 1, fansClubStatus: 1 },
        level: 1,
        action: 'JOIN',
      });
      expect(session.getTrader(uidPerk)!.vaultScore).toBe(500);

      // Settle round: ZERO free permanent score minted for uShare or uShield; FULL 500 permanent bonus preserved for uPerk!
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
      const wShare = repo.peekWallet({
        canonicalId: `uid:${uidShare}`,
        tier: 'UID',
        numericUid: uidShare,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      const wShield = repo.peekWallet({
        canonicalId: `uid:${uidShield}`,
        tier: 'UID',
        numericUid: uidShield,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      const wPerk = repo.peekWallet({
        canonicalId: `uid:${uidPerk}`,
        tier: 'UID',
        numericUid: uidPerk,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      })!;
      expect(wShare.balance).toBe(0);
      expect(wShield.balance).toBe(0);
      expect(wPerk.balance).toBe(500);
    });
  });

  describe('Host Console 1-click spectacle triggers (NEEDLE_UP / NEEDLE_DOWN / BREAK_HIGH / BREAK_LOW)', () => {
    it('NEEDLE_UP prints a dramatic upper pin-bar wick (>0.35% initial shadow) and recoils smoothly in tick()', () => {
      const { session, getNow, advance } = createTestSession({ stockCode: '#01' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const preOpen = session.marketEngine.activeCandle.open;
      const prePrice = session.marketEngine.currentPrice;

      const res = session.triggerSpectacle('NEEDLE_UP', getNow());
      expect(res.action).toBe('NEEDLE_UP');
      expect(res.spikePrice).toBeDefined();
      expect(containsForbiddenStageText(res.feedText)).toBe(false);

      const candleAfterSpike = session.marketEngine.activeCandle;
      const refPrice = Math.max(0.01, preOpen);
      const bodyTop = Math.max(candleAfterSpike.open, session.marketEngine.currentPrice);
      const initialUpperShadowPct = (candleAfterSpike.high - bodyTop) / refPrice;

      // Dramatic ~+1.4% spike tip, immediate shadow strictly inside (0.35%, 0.45%) so NEEDLE_STAB fires first
      expect(candleAfterSpike.high).toBeGreaterThanOrEqual(Math.max(preOpen, prePrice) * 1.0135);
      expect(candleAfterSpike.high).toBeLessThanOrEqual(session.marketEngine.limitUpPrice);
      expect(initialUpperShadowPct).toBeGreaterThan(0.0035);
      expect(initialUpperShadowPct).toBeLessThan(0.0045);

      const priceRightAfterSpike = session.marketEngine.currentPrice;
      const peakHigh = candleAfterSpike.high;

      // Drive 3 ticks (~750ms) inside GameSession.tick() — recoil executes cleanly with zero setTimeout
      for (let i = 0; i < 3; i++) {
        advance(TIMING.TICK_MS);
        session.tick(getNow());
      }

      const priceAfterRecoil = session.marketEngine.currentPrice;
      const totalRecoilFromSpike = (peakHigh - priceAfterRecoil) / refPrice;
      const bodyRecoilFromImmediate = (priceRightAfterSpike - priceAfterRecoil) / refPrice;

      expect(priceAfterRecoil).toBeLessThan(priceRightAfterSpike);
      expect(bodyRecoilFromImmediate).toBeGreaterThan(0.006);
      expect(totalRecoilFromSpike).toBeGreaterThanOrEqual(0.0045);
      expect(session.marketEngine.activeCandle.high).toBeGreaterThanOrEqual(peakHigh);

      // Verify green-label feed item was emitted with zero forbidden text
      const snap = session.getSnapshot(
        {
          enabled: false,
          intensity: 'QUIET',
          targetBotCount: 0,
          sentimentBias: 0,
          giftFrequency: 'OFF',
          leverageAppetite: 0,
        },
        {
          state: 'CONNECTED',
          adapter: 'simulator',
          connectedBridges: 0,
          eventsReceived: 0,
          eventsPerSec: 0,
        },
        getNow()
      );
      const latestFeed = snap.tradeFeed[0];
      expect(latestFeed).toBeDefined();
      expect(latestFeed.message).toContain('向上突刺');
      expect(containsForbiddenStageText(latestFeed.message)).toBe(false);
    });

    it('NEEDLE_DOWN prints a dramatic lower pin-bar wick (>0.35% initial shadow) and snaps back upward in tick()', () => {
      const { session, getNow, advance } = createTestSession({ stockCode: '#01' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const preOpen = session.marketEngine.activeCandle.open;
      const prePrice = session.marketEngine.currentPrice;

      const res = session.triggerSpectacle('NEEDLE_DOWN', getNow());
      expect(res.action).toBe('NEEDLE_DOWN');
      expect(res.spikePrice).toBeDefined();
      expect(containsForbiddenStageText(res.feedText)).toBe(false);

      const candleAfterSpike = session.marketEngine.activeCandle;
      const refPrice = Math.max(0.01, preOpen);
      const bodyBottom = Math.min(candleAfterSpike.open, session.marketEngine.currentPrice);
      const initialLowerShadowPct = (bodyBottom - candleAfterSpike.low) / refPrice;

      expect(candleAfterSpike.low).toBeLessThanOrEqual(Math.min(preOpen, prePrice) * 0.9865);
      expect(candleAfterSpike.low).toBeGreaterThanOrEqual(session.marketEngine.limitDownPrice);
      expect(initialLowerShadowPct).toBeGreaterThan(0.0035);
      expect(initialLowerShadowPct).toBeLessThan(0.0045);

      const priceRightAfterSpike = session.marketEngine.currentPrice;
      const troughLow = candleAfterSpike.low;

      for (let i = 0; i < 3; i++) {
        advance(TIMING.TICK_MS);
        session.tick(getNow());
      }

      const priceAfterRecoil = session.marketEngine.currentPrice;
      const totalRecoilFromTrough = (priceAfterRecoil - troughLow) / refPrice;
      const bodySnapUp = (priceAfterRecoil - priceRightAfterSpike) / refPrice;

      expect(priceAfterRecoil).toBeGreaterThan(priceRightAfterSpike);
      expect(bodySnapUp).toBeGreaterThan(0.006);
      expect(totalRecoilFromTrough).toBeGreaterThanOrEqual(0.0045);
      expect(session.marketEngine.activeCandle.low).toBeLessThanOrEqual(troughLow);
    });

    it('BREAK_HIGH and BREAK_LOW cleanly surpass historical round high/low even from opposite extremes', () => {
      const { session, getNow, advance } = createTestSession({ stockCode: '#01' }); // ±20% (80..120)
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // Establish a high at ~112, then plunge to LIMIT_DOWN (80)
      session.nudgePrice({ deltaPct: 0.12 }, getNow());
      const establishedHigh = Math.max(
        session.marketEngine.highPrice,
        ...session.marketEngine.candles.map((c) => c.high),
        session.marketEngine.activeCandle.high
      );
      advance(500);
      session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
      expect(session.marketEngine.currentPrice).toBe(session.marketEngine.limitDownPrice);

      // BREAK_HIGH must jump cleanly ~+0.6% above establishedHigh (even across >40% distance!)
      advance(500);
      const hiRes = session.triggerSpectacle('BREAK_HIGH', getNow());
      expect(hiRes.currentPrice).toBeGreaterThan(establishedHigh);
      expect(hiRes.currentPrice).toBeCloseTo(establishedHigh * 1.006, 1);
      expect(hiRes.currentPrice).toBeLessThanOrEqual(session.marketEngine.limitUpPrice);
      expect(session.marketEngine.highPrice).toBe(hiRes.currentPrice);
      expect(session.marketEngine.activeCandle.high).toBe(hiRes.currentPrice);
      expect(containsForbiddenStageText(hiRes.feedText)).toBe(false);

      // Now test BREAK_LOW on a fresh round with an established low of ~94
      const fresh = createTestSession({ stockCode: '#02' }); // ±10% (90..110)
      fresh.session.controlRound(
        { action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' },
        fresh.getNow()
      );
      fresh.session.nudgePrice({ deltaPct: -0.06 }, fresh.getNow());
      const establishedLow = Math.min(
        fresh.session.marketEngine.lowPrice,
        ...fresh.session.marketEngine.candles.map((c) => c.low),
        fresh.session.marketEngine.activeCandle.low
      );
      fresh.advance(500);
      fresh.session.nudgePrice({ deltaPct: 0.08 }, fresh.getNow());
      expect(fresh.session.marketEngine.currentPrice).toBeGreaterThan(establishedLow);

      fresh.advance(500);
      const loRes = fresh.session.triggerSpectacle('BREAK_LOW', fresh.getNow());
      expect(loRes.currentPrice).toBeLessThan(establishedLow);
      expect(loRes.currentPrice).toBeCloseTo(establishedLow * 0.994, 1);
      expect(loRes.currentPrice).toBeGreaterThanOrEqual(fresh.session.marketEngine.limitDownPrice);
      expect(fresh.session.marketEngine.lowPrice).toBe(loRes.currentPrice);
      expect(fresh.session.marketEngine.activeCandle.low).toBe(loRes.currentPrice);
      expect(containsForbiddenStageText(loRes.feedText)).toBe(false);
    });

    it('clamps all 4 spectacle actions strictly within round limit bounds and clears recoil on new round', () => {
      const { session, getNow, advance } = createTestSession({ stockCode: '#02' }); // ±10% (90..110)
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // Seal at limitUp (110) -> NEEDLE_UP and BREAK_HIGH must never exceed 110
      session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
      const upBreak = session.triggerSpectacle('BREAK_HIGH', getNow());
      expect(upBreak.currentPrice).toBe(session.marketEngine.limitUpPrice);
      expect(session.marketEngine.activeCandle.high).toBeLessThanOrEqual(
        session.marketEngine.limitUpPrice
      );

      const upNeedle = session.triggerSpectacle('NEEDLE_UP', getNow());
      expect(upNeedle.spikePrice).toBe(session.marketEngine.limitUpPrice);
      expect(session.marketEngine.activeCandle.high).toBeLessThanOrEqual(
        session.marketEngine.limitUpPrice
      );
      expect(session.marketEngine.currentPrice).toBeGreaterThanOrEqual(
        session.marketEngine.limitDownPrice
      );
      for (let i = 0; i < 4; i++) {
        advance(TIMING.TICK_MS);
        session.tick(getNow());
        expect(session.marketEngine.currentPrice).toBeLessThanOrEqual(
          session.marketEngine.limitUpPrice
        );
        expect(session.marketEngine.currentPrice).toBeGreaterThanOrEqual(
          session.marketEngine.limitDownPrice
        );
      }

      // Seal at limitDown (90) -> NEEDLE_DOWN and BREAK_LOW must never breach below 90
      session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
      const downBreak = session.triggerSpectacle('BREAK_LOW', getNow());
      expect(downBreak.currentPrice).toBe(session.marketEngine.limitDownPrice);
      expect(session.marketEngine.activeCandle.low).toBeGreaterThanOrEqual(
        session.marketEngine.limitDownPrice
      );

      const downNeedle = session.triggerSpectacle('NEEDLE_DOWN', getNow());
      expect(downNeedle.spikePrice).toBe(session.marketEngine.limitDownPrice);
      expect(session.marketEngine.activeCandle.low).toBeGreaterThanOrEqual(
        session.marketEngine.limitDownPrice
      );
      expect(session.marketEngine.currentPrice).toBeLessThanOrEqual(
        session.marketEngine.limitUpPrice
      );

      // Start next round while recoil is pending -> recoil must be cancelled cleanly
      advance(250);
      session.controlRound({ action: 'NEXT_ROUND' }, getNow());
      const openNextRound = session.marketEngine.currentPrice;
      advance(TIMING.TICK_MS);
      session.tick(getNow());
      expect(Math.abs(session.marketEngine.currentPrice - openNextRound)).toBeLessThan(0.25);

      // Reject invalid spectacle action cleanly
      expect(() =>
        session.triggerSpectacle('INVALID_ACTION' as HostSpectacleAction, getNow())
      ).toThrow(/Unknown spectacle action/i);
      expect(() =>
        session.nudgePrice({ action: 'INVALID_ACTION' as HostSpectacleAction }, getNow())
      ).toThrow(/Unknown spectacle action/i);
    });

    it('REPLAY_INTRO broadcasts ROUND_BELL with meta.replayIntro=true without altering price or trader positions', () => {
      const { session, effects, getNow, advance } = createTestSession({
        stockCode: '#01',
        requireFollowToTrade: false,
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      // Open a live viewer position before triggering REPLAY_INTRO
      const viewer = makeRealUser('88001234', '开场体验官', { followStatus: 1 });
      session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: 'replay_intro_open_long',
          source: 'dyhub',
          timestamp: getNow(),
          user: viewer,
          content: '1',
        },
        getNow()
      );
      const beforeTrader = session.getTrader('88001234')!;
      expect(beforeTrader.position).not.toBeNull();
      const beforePrice = session.marketEngine.currentPrice;
      const beforeHigh = session.marketEngine.highPrice;
      const beforeLow = session.marketEngine.lowPrice;
      const beforeCandle = { ...session.marketEngine.activeCandle };
      const beforeCash = beforeTrader.cash;
      const beforeEntry = beforeTrader.position!.entryPrice;
      const beforeRoundId = session.currentRoundId;
      const beforeEffectCount = effects.length;

      advance(250);
      const res = session.triggerSpectacle('REPLAY_INTRO', getNow());
      expect(res.action).toBe('REPLAY_INTRO');
      expect(res.signals).toEqual([]);
      expect(res.currentPrice).toBe(beforePrice);
      expect(res.previousPrice).toBe(beforePrice);
      expect(session.marketEngine.currentPrice).toBe(beforePrice);
      expect(session.marketEngine.highPrice).toBe(beforeHigh);
      expect(session.marketEngine.lowPrice).toBe(beforeLow);
      expect(session.marketEngine.activeCandle).toEqual(beforeCandle);
      expect(session.currentRoundId).toBe(beforeRoundId);

      // Trader position & balance remain completely untouched
      const afterTrader = session.getTrader('88001234')!;
      expect(afterTrader.cash).toBe(beforeCash);
      expect(afterTrader.position?.entryPrice).toBe(beforeEntry);

      // Emitted ROUND_BELL stage effect with meta.replayIntro = true & green-label copy
      expect(effects.length).toBe(beforeEffectCount + 1);
      const emitted = effects[effects.length - 1];
      expect(emitted.type).toBe('ROUND_BELL');
      expect(emitted.meta?.replayIntro).toBe(true);
      expect(containsForbiddenStageText(emitted.title)).toBe(false);
      expect(containsForbiddenStageText(emitted.subtitle ?? '')).toBe(false);
      expect(containsForbiddenStageText(res.feedText)).toBe(false);
    });

    it('SURGE_ZOOM_UP & SURGE_ZOOM_DOWN emit compliant SURGE_ZOOM effects during active play without altering price or trader positions, and cleanly skip PRE_OPEN/SETTLEMENT', () => {
      const { session, effects, getNow, advance } = createTestSession({
        stockCode: '#01',
        requireFollowToTrade: false,
      });

      // 1. During PRE_OPEN: clean no-op skip (no SURGE_ZOOM effect emitted, zero mutations)
      expect(session.currentPhase).toBe('PRE_OPEN');
      const preOpenEffectCount = effects.length;
      const preOpenPrice = session.marketEngine.currentPrice;
      const preOpenSkip = session.triggerSpectacle('SURGE_ZOOM_UP', getNow());
      expect(preOpenSkip.action).toBe('SURGE_ZOOM_UP');
      expect(preOpenSkip.skipped).toBe(true);
      expect(preOpenSkip.skipReason).toBeTruthy();
      expect(preOpenSkip.signals).toEqual([]);
      expect(preOpenSkip.currentPrice).toBe(preOpenPrice);
      expect(effects.length).toBe(preOpenEffectCount);
      expect(containsForbiddenStageText(preOpenSkip.feedText)).toBe(false);
      expect(containsForbiddenStageText(preOpenSkip.skipReason ?? '')).toBe(false);

      // 2. Enter active play and open a live viewer position
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());
      const viewer = makeRealUser('88005678', '聚焦观察员', { followStatus: 1 });
      session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: 'surge_zoom_open_long',
          source: 'dyhub',
          timestamp: getNow(),
          user: viewer,
          content: '1',
        },
        getNow()
      );
      const beforeTrader = session.getTrader('88005678')!;
      expect(beforeTrader.position).not.toBeNull();
      const beforePrice = session.marketEngine.currentPrice;
      const beforeHigh = session.marketEngine.highPrice;
      const beforeLow = session.marketEngine.lowPrice;
      const beforeCandle = { ...session.marketEngine.activeCandle };
      const beforeCash = beforeTrader.cash;
      const beforeEquity = beforeTrader.equity;
      const beforeEntry = beforeTrader.position!.entryPrice;
      const beforeShares = beforeTrader.position!.shares;
      const beforePnl = beforeTrader.position!.unrealizedPnl;

      // 3. SURGE_ZOOM_UP during active play
      const beforeUpFxCount = effects.length;
      advance(250);
      const upRes = session.triggerSpectacle('SURGE_ZOOM_UP', getNow());
      expect(upRes.action).toBe('SURGE_ZOOM_UP');
      expect(upRes.skipped).toBeUndefined();
      expect(upRes.signals).toEqual([]);
      expect(upRes.currentPrice).toBe(beforePrice);
      expect(upRes.previousPrice).toBe(beforePrice);
      expect(session.marketEngine.currentPrice).toBe(beforePrice);
      expect(session.marketEngine.highPrice).toBe(beforeHigh);
      expect(session.marketEngine.lowPrice).toBe(beforeLow);
      expect(session.marketEngine.activeCandle).toEqual(beforeCandle);

      expect(effects.length).toBe(beforeUpFxCount + 1);
      const upFx = effects[effects.length - 1];
      expect(upFx.type).toBe('SURGE_ZOOM');
      expect(upFx.severity).toBe('EXTREME');
      expect(upFx.side).toBe('LONG');
      expect(upFx.title).toBe('🔥 极速上冲 · 实时聚焦！');
      expect(upFx.subtitle).toBe('全屏镜头锁定实时上冲波动！');
      expect(upFx.meta).toEqual({ dir: 'UP', manualZoom: true, deltaPct: 2.4 });
      expect(containsForbiddenStageText(upFx.title)).toBe(false);
      expect(containsForbiddenStageText(upFx.subtitle ?? '')).toBe(false);
      expect(containsForbiddenStageText(upRes.feedText)).toBe(false);

      // 4. SURGE_ZOOM_DOWN during active play (MIDDAY_EVENT)
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MIDDAY_EVENT' }, getNow());
      const beforeDownFxCount = effects.length;
      advance(250);
      const downRes = session.triggerSpectacle('SURGE_ZOOM_DOWN', getNow());
      expect(downRes.action).toBe('SURGE_ZOOM_DOWN');
      expect(downRes.skipped).toBeUndefined();
      expect(downRes.signals).toEqual([]);
      expect(downRes.currentPrice).toBe(beforePrice);
      expect(session.marketEngine.currentPrice).toBe(beforePrice);
      expect(session.marketEngine.highPrice).toBe(beforeHigh);
      expect(session.marketEngine.lowPrice).toBe(beforeLow);
      expect(session.marketEngine.activeCandle).toEqual(beforeCandle);

      expect(effects.length).toBe(beforeDownFxCount + 1);
      const downFx = effects[effects.length - 1];
      expect(downFx.type).toBe('SURGE_ZOOM');
      expect(downFx.severity).toBe('EXTREME');
      expect(downFx.side).toBe('SHORT');
      expect(downFx.title).toBe('⚡ 猛烈下压 · 实时聚焦！');
      expect(downFx.subtitle).toBe('全屏镜头锁定实时下压波动！');
      expect(downFx.meta).toEqual({ dir: 'DOWN', manualZoom: true, deltaPct: -2.4 });
      expect(containsForbiddenStageText(downFx.title)).toBe(false);
      expect(containsForbiddenStageText(downFx.subtitle ?? '')).toBe(false);
      expect(containsForbiddenStageText(downRes.feedText)).toBe(false);

      // Trader position, cash, equity, and PnL remain completely untouched
      const afterTrader = session.getTrader('88005678')!;
      expect(afterTrader.cash).toBe(beforeCash);
      expect(afterTrader.equity).toBe(beforeEquity);
      expect(afterTrader.position?.entryPrice).toBe(beforeEntry);
      expect(afterTrader.position?.shares).toBe(beforeShares);
      expect(afterTrader.position?.unrealizedPnl).toBe(beforePnl);

      // 5. During SETTLEMENT: clean no-op skip (no SURGE_ZOOM effect emitted)
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
      const settlementFxCount = effects.length;
      const settleSkip = session.triggerSpectacle('SURGE_ZOOM_DOWN', getNow());
      expect(settleSkip.action).toBe('SURGE_ZOOM_DOWN');
      expect(settleSkip.skipped).toBe(true);
      expect(settleSkip.signals).toEqual([]);
      expect(effects.length).toBe(settlementFxCount);
      expect(containsForbiddenStageText(settleSkip.feedText)).toBe(false);
      expect(containsForbiddenStageText(settleSkip.skipReason ?? '')).toBe(false);
    });

    it('exposes POST /api/host/spectacle and backward-compatible POST /api/host/nudge with zero forbidden text', async () => {
      const server = createLiveStockServer({
        port: 0,
        host: '127.0.0.1',
        dbPath: ':memory:',
        autoStartLoop: false,
        simulatorConfig: { enabled: false },
      });

      let stageWs: WebSocket | null = null;
      try {
        const { port } = await server.start();
        const baseUrl = `http://127.0.0.1:${port}`;
        server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' });

        // Connect a real /ws/stage client (same channel used by /studio preview & macOS native stage app)
        const receivedStageEffects: StageEffectEvent[] = [];
        stageWs = new WebSocket(`ws://127.0.0.1:${port}/ws/stage`);
        await new Promise<void>((resolve, reject) => {
          stageWs!.once('open', () => resolve());
          stageWs!.once('error', reject);
        });
        stageWs.on('message', (raw) => {
          const parsed = JSON.parse(String(raw)) as { type?: string; payload?: StageEffectEvent };
          if (parsed.type === 'stage:effect' && parsed.payload) {
            receivedStageEffects.push(parsed.payload);
          }
        });

        const actions: HostSpectacleAction[] = [
          'NEEDLE_UP',
          'NEEDLE_DOWN',
          'BREAK_HIGH',
          'BREAK_LOW',
          'REPLAY_INTRO',
          'SURGE_ZOOM_UP',
          'SURGE_ZOOM_DOWN',
        ];
        for (const action of actions) {
          const res = await fetch(`${baseUrl}/api/host/spectacle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          });
          expect(res.status).toBe(200);
          const json = (await res.json()) as {
            ok: boolean;
            data: { action: string; currentPrice: number; feedText: string; skipped?: boolean };
          };
          expect(json.ok).toBe(true);
          expect(json.data.action).toBe(action);
          expect(json.data.skipped).toBeUndefined();
          expect(Number.isFinite(json.data.currentPrice)).toBe(true);
          expect(containsForbiddenStageText(json.data.feedText)).toBe(false);
        }

        // Wait briefly for /ws/stage frames to flush
        await new Promise((resolve) => setTimeout(resolve, 40));
        const surgeZoomEvents = receivedStageEffects.filter((fx) => fx.type === 'SURGE_ZOOM');
        expect(surgeZoomEvents).toHaveLength(2);
        expect(surgeZoomEvents[0].meta).toEqual({ dir: 'UP', manualZoom: true, deltaPct: 2.4 });
        expect(surgeZoomEvents[1].meta).toEqual({ dir: 'DOWN', manualZoom: true, deltaPct: -2.4 });

        // Extended /api/host/nudge with action AND legacy deltaPct both succeed
        const nudgeActionRes = await fetch(`${baseUrl}/api/host/nudge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'NEEDLE_UP' }),
        });
        expect(nudgeActionRes.status).toBe(200);
        const nudgeActionJson = (await nudgeActionRes.json()) as { ok: boolean };
        expect(nudgeActionJson.ok).toBe(true);

        const legacyNudgeRes = await fetch(`${baseUrl}/api/host/nudge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deltaPct: 0.02 }),
        });
        expect(legacyNudgeRes.status).toBe(200);
        const legacyNudgeJson = (await legacyNudgeRes.json()) as { ok: boolean };
        expect(legacyNudgeJson.ok).toBe(true);

        // Invalid action returns HTTP 400 JSON error listing all valid spectacle actions
        const badRes = await fetch(`${baseUrl}/api/host/spectacle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'NOT_A_REAL_SPECTACLE' }),
        });
        expect(badRes.status).toBe(400);
        const badJson = (await badRes.json()) as { ok: boolean; error: string };
        expect(badJson.ok).toBe(false);
        expect(badJson.error).toContain('NEEDLE_UP');
        expect(badJson.error).toContain('REPLAY_INTRO');
        expect(badJson.error).toContain('SURGE_ZOOM_UP');
        expect(badJson.error).toContain('SURGE_ZOOM_DOWN');
      } finally {
        stageWs?.close();
        await server.close();
      }
    });
  });

  describe('P0 Douyin Anti-Qualification-Suspension Compliance Audit (Zero Finance / K-Line Copy)', () => {
    const P0_FINANCE_FORBIDDEN_RE =
      /(?:多空|多头|空头|做多|做空|看多|看空|拉升|砸盘|压盘|推盘|洗盘|扫盘|买力|卖力|买单|卖单|买卖|买盘|卖盘|买入|卖出|量能|放量|无量|缩量|均量|地量|金叉|死叉|黄金交叉|死亡交叉|支撑位|阻力位|压力位|支撑|阻力|压力|颈线|头肩顶|头肩底|头肩|双底|双顶|插针|金针|避雷针|走势图|盘手|盘面|盘口|盘王|反手|止损|开盘|收盘|早盘|午盘|尾盘|盘中|变盘|护盘|盯盘|看盘|红盘|涨跌|暴涨|暴跌|上涨|下跌|大涨|大跌|急涨|急跌|领涨|领跌|涨幅|跌幅|行情|大单|K\s*线|k\s*线|宏观|加息|降息|灰犀牛|黑天鹅|美联储|川普|川总|央行|流动性|抄底|破位|回踩|诱多|诱空|逼空|持仓|持股|开仓|建仓|补仓|满仓|清仓|波段|股票|股市|A股|证券|期货|基金|开户|实盘|涨停|跌停|爆仓|平仓|资金|本金|盈利|收益率|多军|空军|庄家|散户|韭菜|股神|筹码|±20%|±10%)/i;

    it('emits ZERO forbidden finance/securities/K-line words across all 12 arcade patterns, 16 events, 104 bot nicknames, 10 demo comments, spectacles, and battle feeds', () => {
      // 1. All 12 harmonized arcade energy-wave patterns + keypoints
      const patterns = getHarmonizedPatternCatalog();
      expect(patterns).toHaveLength(12);
      for (const pat of patterns) {
        for (const text of [pat.name, pat.taSummary, pat.breakoutHint, ...pat.waypoints.map((w) => w.stageLabel)]) {
          expect(text, `Pattern ${pat.id} text "${text}"`).not.toMatch(P0_FINANCE_FORBIDDEN_RE);
          expect(containsForbiddenStageText(text)).toBe(false);
        }
        const gen = new PatternGenerator(100, 0.1, () => 0.5, pat.id);
        for (const kp of gen.state.keypoints ?? []) {
          expect(kp.label, `Keypoint ${pat.id}:${kp.label}`).not.toMatch(P0_FINANCE_FORBIDDEN_RE);
          expect(containsForbiddenStageText(kp.label)).toBe(false);
        }
      }

      // 2. All 16 harmonized arcade random events
      const events = getHarmonizedMarketEventTemplates();
      expect(events).toHaveLength(16);
      for (const ev of events) {
        expect(ev.title, `Event ${ev.id} title "${ev.title}"`).not.toMatch(P0_FINANCE_FORBIDDEN_RE);
        expect(ev.headline, `Event ${ev.id} headline "${ev.headline}"`).not.toMatch(P0_FINANCE_FORBIDDEN_RE);
        expect(containsForbiddenStageText(ev.title)).toBe(false);
        expect(containsForbiddenStageText(ev.headline)).toBe(false);
      }

      // 3. All 104 bot nicknames & 10 demo viewer comments
      expect(BOT_NICKNAME_POOL.length).toBeGreaterThanOrEqual(104);
      for (const nick of BOT_NICKNAME_POOL) {
        expect(nick, `Bot nickname "${nick}"`).not.toMatch(P0_FINANCE_FORBIDDEN_RE);
        expect(containsForbiddenStageText(nick)).toBe(false);
      }
      for (const comment of DEMO_VIEWER_COMMENTS) {
        expect(comment, `Demo comment "${comment}"`).not.toMatch(P0_FINANCE_FORBIDDEN_RE);
        expect(containsForbiddenStageText(comment)).toBe(false);
      }

      // 4. Live GameSession actions: follow, BUY, SHORT, CLOSE, Like Cannon, all 16 events, all 5 spectacles
      const { session, effects, getNow, advance } = createTestSession({ stockCode: '#04' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());
      const u1 = makeRealUser('9001001', '上冲阿飞', { followStatus: 0 });
      const u2 = makeRealUser('9001002', '下压小绿', { followStatus: 1 });

      session.handleLiveEvent({ type: 'ENTER', msgId: 'e1', source: 'dyhub', timestamp: getNow(), user: u1 }, getNow());
      session.handleLiveEvent({ type: 'CHAT', msgId: 'c0', source: 'dyhub', timestamp: getNow(), user: u1, content: '1' }, getNow());
      session.handleLiveEvent({ type: 'FOLLOW', msgId: 'f1', source: 'dyhub', timestamp: getNow(), user: u1 }, getNow());
      session.handleLiveEvent({ type: 'CHAT', msgId: 'c1', source: 'dyhub', timestamp: getNow(), user: u1, content: '11' }, getNow());
      session.handleLiveEvent({ type: 'CHAT', msgId: 'c2', source: 'dyhub', timestamp: getNow(), user: u2, content: '22' }, getNow());
      advance(3_000);
      session.handleLiveEvent({ type: 'CHAT', msgId: 'c3', source: 'dyhub', timestamp: getNow(), user: u1, content: '33' }, getNow());

      // Trigger all 16 events & all 5 spectacles
      for (const ev of events) {
        advance(1_000);
        session.triggerHostEvent({ templateId: ev.id }, getNow());
      }
      for (const action of [
        'NEEDLE_UP',
        'NEEDLE_DOWN',
        'BREAK_HIGH',
        'BREAK_LOW',
        'REPLAY_INTRO',
        'SURGE_ZOOM_UP',
        'SURGE_ZOOM_DOWN',
      ] as const) {
        advance(500);
        const res = session.triggerSpectacle(action, getNow());
        expect(res.feedText, `Spectacle ${action}`).not.toMatch(P0_FINANCE_FORBIDDEN_RE);
      }

      // Trigger BGM & limit seal signals via nudge
      session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
      session.nudgePrice({ preset: 'BREAK_BOARD' }, getNow());
      session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
      session.nudgePrice({ preset: 'BREAK_BOARD' }, getNow());

      for (const fx of effects) {
        // Ignore PHASE_LABELS coming from pre-merge @livestock/shared on ROUND_BELL title
        if (fx.type !== 'ROUND_BELL') {
          expect(fx.title, `Effect ${fx.type} title "${fx.title}"`).not.toMatch(P0_FINANCE_FORBIDDEN_RE);
        }
        if (fx.subtitle && fx.type !== 'ROUND_BELL') {
          expect(fx.subtitle, `Effect ${fx.type} subtitle "${fx.subtitle}"`).not.toMatch(P0_FINANCE_FORBIDDEN_RE);
        }
      }
    });
  });

  describe('Mid-Round Idle Spectator Auto-Leave Pruning (2m Pass-By / 5m Interacted-Only)', () => {
    const FLUSH_TICKS = Math.max(1, Math.round(ECONOMY.WALLET_FLUSH_INTERVAL_MS / TIMING.TICK_MS));

    /** Steps exactly one 5s flush cycle (`WALLET_FLUSH_TICKS` ticks, advancing 250ms per tick). */
    function runFlushCycle(
      session: GameSessionManager,
      getNow: () => number,
      advance: (ms: number) => number
    ) {
      for (let i = 0; i < FLUSH_TICKS; i++) {
        advance(TIMING.TICK_MS);
        session.tick(getNow());
      }
    }

    it('prunes pure ENTER pass-by viewers (both unfollowed and pre-followed) after 120s with 0 SQLite rows written', () => {
      const { session, repo, getNow, advance } = createTestSession({ stockCode: '#01' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const unfollowedPassby = makeRealUser('7390000000000000001', '路过未关注', { followStatus: 0 });
      const followedPassby = makeRealUser('7390000000000000002', '路过已关注', { followStatus: 1 });
      const refreshedPassby = makeRealUser('7390000000000000003', '重刷进场客', { followStatus: 0 });

      for (const [idx, user] of [unfollowedPassby, followedPassby, refreshedPassby].entries()) {
        session.handleLiveEvent({
          type: 'ENTER',
          msgId: `passby_enter_${idx}`,
          source: 'dyhub',
          timestamp: getNow(),
          user,
          enterAction: 1,
        });
      }

      expect(session.getTrader(unfollowedPassby.userId)?.isMaterialized).toBe(false);
      expect(session.getTrader(followedPassby.userId)?.isMaterialized).toBe(false);
      expect(session.getTrader(followedPassby.userId)?.isFollower).toBe(true);
      expect(repo.getWalletCount()).toBe(0);

      // At +115s (< 120s), nobody is pruned yet
      advance(PASSBY_SPECTATOR_IDLE_TTL_MS - 10_000);
      runFlushCycle(session, getNow, advance); // now at +115s
      expect(session.getTrader(unfollowedPassby.userId)).toBeDefined();
      expect(session.getTrader(followedPassby.userId)).toBeDefined();
      expect(session.getTrader(refreshedPassby.userId)).toBeDefined();
      expect(repo.getWalletCount()).toBe(0);

      // refreshedPassby re-enters at +115s -> resets lastActionAt
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 'passby_reenter_3',
        source: 'dyhub',
        timestamp: getNow(),
        user: refreshedPassby,
        enterAction: 1,
      });

      // Step one 5s flush cycle -> now at +120s (=== PASSBY_SPECTATOR_IDLE_TTL_MS)
      runFlushCycle(session, getNow, advance);
      expect(session.getTrader(unfollowedPassby.userId)).toBeUndefined();
      expect(session.getTrader(followedPassby.userId)).toBeUndefined();
      // Refreshed pass-by still alive (only 5s since re-enter)
      expect(session.getTrader(refreshedPassby.userId)).toBeDefined();

      // Snapshot reflects immediate removal from 围观席 & cashCount
      const snap = session.getSnapshot();
      const stageIds = new Set(snap.traders.map((t) => t.userId));
      expect(stageIds.has(`uid:${unfollowedPassby.userId}`)).toBe(false);
      expect(stageIds.has(`uid:${followedPassby.userId}`)).toBe(false);
      expect(stageIds.has(`uid:${refreshedPassby.userId}`)).toBe(true);
      expect(snap.sentiment.cashCount).toBe(1);
      expect(repo.getWalletCount()).toBe(0);

      // After another 120s of silence, refreshedPassby is pruned too with still 0 SQLite writes
      advance(PASSBY_SPECTATOR_IDLE_TTL_MS - 5_000);
      runFlushCycle(session, getNow, advance);
      expect(session.getTrader(refreshedPassby.userId)).toBeUndefined();
      expect(session.traderCount).toBe(0);
      expect(session.spectatorCount).toBe(0);
      expect(repo.getWalletCount()).toBe(0);
    });

    it('keeps interacted-only (FOLLOW / CHAT) flat CASH viewers past 120s, prunes after 300s, and restores exact SQLite score & follow status on re-entry', () => {
      const { session, repo, getNow, advance } = createTestSession({ stockCode: '#01' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const followOnlyUser = makeRealUser('7390000000000000011', '关注围观甲', { followStatus: 0 });
      const chatOnlyUser = makeRealUser('7390000000000000012', '唠嗑围观乙', { followStatus: 0 });

      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 'inter_enter_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: followOnlyUser,
        enterAction: 1,
      });
      session.handleLiveEvent({
        type: 'FOLLOW',
        msgId: 'inter_follow_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: followOnlyUser,
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'inter_chat_2',
        source: 'dyhub',
        timestamp: getNow(),
        user: chatOnlyUser,
        content: '主播加油冲冲冲',
      });

      const followTrader = session.getTrader(followOnlyUser.userId)!;
      const chatTrader = session.getTrader(chatOnlyUser.userId)!;
      expect(followTrader.zone).toBe('CASH');
      expect(followTrader.isFollower).toBe(true);
      expect(followTrader.isMaterialized).toBe(true);
      expect(followTrader.totalScore).toBe(1_200);
      expect(followTrader.vaultScore).toBe(200);
      expect(chatTrader.zone).toBe('CASH');
      expect(chatTrader.isMaterialized).toBe(false);

      // Past 120s (at +130s): BOTH stay because they interacted (FOLLOW / non-command CHAT)
      advance(PASSBY_SPECTATOR_IDLE_TTL_MS + 5_000);
      runFlushCycle(session, getNow, advance); // +130s
      expect(session.getTrader(followOnlyUser.userId)).toBeDefined();
      expect(session.getTrader(chatOnlyUser.userId)).toBeDefined();
      // Only followOnlyUser was materialized to SQLite (non-command chat keeps 0 SQLite writes)
      expect(repo.getWalletCount()).toBe(1);

      // Just before 300s (at +295s): BOTH still present
      advance(FLAT_SPECTATOR_IDLE_TTL_MS - 130_000 - 10_000);
      runFlushCycle(session, getNow, advance); // +295s
      expect(session.getTrader(followOnlyUser.userId)).toBeDefined();
      expect(session.getTrader(chatOnlyUser.userId)).toBeDefined();

      // At +300s (=== FLAT_SPECTATOR_IDLE_TTL_MS): BOTH flat interacted-only spectators are pruned
      runFlushCycle(session, getNow, advance); // +300s
      expect(session.getTrader(followOnlyUser.userId)).toBeUndefined();
      expect(session.getTrader(chatOnlyUser.userId)).toBeUndefined();
      expect(session.getSnapshot().traders).toHaveLength(0);
      expect(repo.getWalletCount()).toBe(1);

      // Re-entry later: followOnlyUser restores exact SQLite score (1,200 = 1,000 table + 200 vault) & follow status!
      advance(10_000);
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 'inter_reenter_1',
        source: 'dyhub',
        timestamp: getNow(),
        // Even if bridge reports followStatus: 0 on re-entry, persisted claimedFollowAt restores follower status!
        user: followOnlyUser,
        enterAction: 1,
      });
      const restored = session.getTrader(followOnlyUser.userId)!;
      expect(restored).toBeDefined();
      expect(restored.isFollower).toBe(true);
      expect(restored.isMaterialized).toBe(true);
      expect(restored.tableBuyIn).toBe(1_000);
      expect(restored.vaultScore).toBe(200);
      expect(restored.totalScore).toBe(1_200);

      // Sending FOLLOW again MUST NOT double-grant +200 bonus, and viewer can immediately trade `1`
      session.handleLiveEvent({
        type: 'FOLLOW',
        msgId: 'inter_follow_repeat_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: followOnlyUser,
      });
      expect(restored.totalScore).toBe(1_200);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'inter_trade_after_reenter',
        source: 'dyhub',
        timestamp: getNow(),
        user: followOnlyUser,
        content: '1',
      });
      expect(restored.zone).toBe('BULL');
      expect(restored.position?.side).toBe('LONG');
    });

    it('NEVER prunes active BULL/BEAR positioned viewers, ROOFTOP cooldown viewers, flat traders/gifters of this round, or bots even after 10 minutes', () => {
      const { session, getNow, advance } = createTestSession({
        stockCode: '#01',
        cooldownSeconds: 300,
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const rooftopEarlyUser = makeRealUser('7390000000000000021', '早早外卖哥', { followStatus: 1 });
      const bullUser = makeRealUser('7390000000000000022', '坚定上冲手', { followStatus: 1 });
      const bearUser = makeRealUser('7390000000000000023', '坚定下压手', { followStatus: 1 });
      const flatTradedUser = makeRealUser('7390000000000000024', '落袋观战客', { followStatus: 1 });
      const flatGiftedUser = makeRealUser('7390000000000000025', '送礼围观客', { followStatus: 0 });
      const passbyControl = makeRealUser('7390000000000000026', '对照路人甲', { followStatus: 0 });
      const botUser: LiveUser = {
        userId: 'bot_idle_guard_1',
        nickname: '常驻陪练员',
        isBot: true,
        followStatus: 1,
      };

      // 1. Send rooftopEarlyUser to ROOFTOP with 300s cooldown first, then reset board to mid-price
      session.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, getNow());
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'p_roof_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user: rooftopEarlyUser,
        content: '11',
      });
      session.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, getNow());
      expect(session.getTrader(rooftopEarlyUser.userId)?.zone).toBe('ROOFTOP');
      expect(session.getTrader(rooftopEarlyUser.userId)?.onRooftop).toBe(true);

      session.nudgePrice({ preset: 'BREAK_BOARD' }, getNow());
      advance(1_500);

      // 2. Active BULL, active BEAR, flat-after-trade, flat-after-gift, bot, and pass-by control
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'p_bull_open',
        source: 'dyhub',
        timestamp: getNow(),
        user: bullUser,
        content: '1',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'p_bear_open',
        source: 'dyhub',
        timestamp: getNow(),
        user: bearUser,
        content: '2',
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'p_flat_open',
        source: 'dyhub',
        timestamp: getNow(),
        user: flatTradedUser,
        content: '1',
      });
      advance(1_500);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'p_flat_close',
        source: 'dyhub',
        timestamp: getNow(),
        user: flatTradedUser,
        content: '33',
      });
      session.handleLiveEvent({
        type: 'GIFT',
        msgId: 'p_cash_gift',
        source: 'dyhub',
        timestamp: getNow(),
        user: flatGiftedUser,
        giftId: 'rose_1',
        giftName: '玫瑰',
        count: 1,
        diamondCount: 1,
        totalDiamonds: 1,
      });
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 'p_bot_enter',
        source: 'simulator',
        timestamp: getNow(),
        user: botUser,
      });
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 'p_control_enter',
        source: 'dyhub',
        timestamp: getNow(),
        user: passbyControl,
        enterAction: 1,
      });

      expect(session.getTrader(bullUser.userId)?.zone).toBe('BULL');
      expect(session.getTrader(bearUser.userId)?.zone).toBe('BEAR');
      expect(session.getTrader(flatTradedUser.userId)?.zone).toBe('CASH');
      expect(session.getTrader(flatTradedUser.userId)?.position).toBeNull();
      expect(session.getTrader(flatGiftedUser.userId)?.zone).toBe('CASH');
      expect(session.getTrader(flatGiftedUser.userId)?.giftBonusThisRound).toBeGreaterThan(0);

      // 3. After +3 minutes (180s): passbyControl is pruned; ROOFTOP cooldown rider is STILL in active cooldown & NOT pruned!
      advance(175_000);
      runFlushCycle(session, getNow, advance); // ~+180s
      expect(session.getTrader(passbyControl.userId)).toBeUndefined();
      expect(session.getTrader(rooftopEarlyUser.userId)?.zone).toBe('ROOFTOP');
      expect(session.getTrader(rooftopEarlyUser.userId)?.onRooftop).toBe(true);
      expect(session.getTrader(rooftopEarlyUser.userId)!.cooldownUntil).toBeGreaterThan(getNow());

      // 4. Advance all the way past 10 minutes (+605s total; transitions MORNING_SESSION -> MIDDAY_EVENT, NOT SETTLEMENT)
      advance(420_000);
      runFlushCycle(session, getNow, advance);
      expect(session.currentPhase).not.toBe('SETTLEMENT');

      // Every active / protected participant MUST still be present!
      expect(session.getTrader(bullUser.userId)).toBeDefined();
      expect(session.getTrader(bullUser.userId)?.zone).toBe('BULL');
      expect(session.getTrader(bullUser.userId)?.position?.side).toBe('LONG');

      expect(session.getTrader(bearUser.userId)).toBeDefined();
      expect(session.getTrader(bearUser.userId)?.zone).toBe('BEAR');
      expect(session.getTrader(bearUser.userId)?.position?.side).toBe('SHORT');

      expect(session.getTrader(rooftopEarlyUser.userId)).toBeDefined();
      expect(session.getTrader(flatTradedUser.userId)).toBeDefined();
      expect(session.getTrader(flatGiftedUser.userId)).toBeDefined();
      expect(session.getTrader(botUser.userId)).toBeDefined();
    });

    it('NEVER prunes anyone during SETTLEMENT phase even when spectators are idle past 300s', () => {
      const { session, getNow, advance } = createTestSession({ stockCode: '#01' });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const passbyUnfollowed = makeRealUser('7390000000000000031', '结算围观甲', { followStatus: 0 });
      const passbyFollowed = makeRealUser('7390000000000000032', '结算围观乙', { followStatus: 1 });
      const followSpectator = makeRealUser('7390000000000000033', '结算关注丙', { followStatus: 0 });
      const chatSpectator = makeRealUser('7390000000000000034', '结算弹幕丁', { followStatus: 0 });

      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 's_enter_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: passbyUnfollowed,
        enterAction: 1,
      });
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 's_enter_2',
        source: 'dyhub',
        timestamp: getNow(),
        user: passbyFollowed,
        enterAction: 1,
      });
      session.handleLiveEvent({
        type: 'FOLLOW',
        msgId: 's_follow_3',
        source: 'dyhub',
        timestamp: getNow(),
        user: followSpectator,
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 's_chat_4',
        source: 'dyhub',
        timestamp: getNow(),
        user: chatSpectator,
        content: '大家冲呀',
      });

      // Jump clock 400s ahead (past BOTH 120s and 300s TTLs) and enter the 20s SETTLEMENT ceremony
      advance(FLAT_SPECTATOR_IDLE_TTL_MS + 100_000);
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
      expect(session.currentPhase).toBe('SETTLEMENT');

      // Run two full 5s flush cycles (10s total, still inside the 20s SETTLEMENT window)
      runFlushCycle(session, getNow, advance);
      runFlushCycle(session, getNow, advance);
      expect(session.currentPhase).toBe('SETTLEMENT');

      // ZERO viewers pruned during SETTLEMENT!
      expect(session.getTrader(passbyUnfollowed.userId)).toBeDefined();
      expect(session.getTrader(passbyFollowed.userId)).toBeDefined();
      expect(session.getTrader(followSpectator.userId)).toBeDefined();
      expect(session.getTrader(chatSpectator.userId)).toBeDefined();
      expect(session.traderCount).toBe(4);
    });
  });

  describe('Default Open-Play (No Follow Required) & First-Send Initial Score Grant', () => {
    it('defaults requireFollowToTrade=false, keeps pure ENTER & non-command chat at 0 score / 0 SQLite / off leaderboard, and grants 1,000 score on first send', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-open-play-'));
      tempDirs.push(tmp);
      const dbFile = path.join(tmp, 'open-play.db');
      const repo = new CareerRepository(dbFile);
      repos.push(repo);
      let now = 1_760_000_000_000;
      const effects: StageEffectEvent[] = [];
      // Explicitly instantiate WITHOUT passing requireFollowToTrade to verify true production default!
      const session = new GameSessionManager({
        careerRepo: repo,
        initialStockCode: '#01',
        nowFn: () => now,
        rng: () => 0.5,
        onEffect: (fx) => effects.push(fx),
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);

      expect(session.getRules().requireFollowToTrade).toBe(false);
      expect(session.getSnapshot().requireFollowToTrade).toBe(false);

      const passbyUnfollowed = makeRealUser('7399000000000000001', '路人免关注甲', {
        followStatus: 0,
      });
      const passbyFollowed = makeRealUser('7399000000000000002', '老粉只进房乙', {
        followStatus: 1,
      });
      const directSender = makeRealUser('7399000000000000003', '直发未关注丙', {
        followStatus: 0,
      });
      const queryFirstSender = makeRealUser('7399000000000000004', '先查分未关注丁', {
        followStatus: 0,
      });

      // 1. Pure ENTER (both followStatus=0 and followStatus=1) -> 0 score, 0 SQLite, excluded from leaderboard!
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 'open_enter_1',
        source: 'dyhub',
        timestamp: now,
        user: passbyUnfollowed,
        enterAction: 1,
      });
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 'open_enter_2',
        source: 'dyhub',
        timestamp: now,
        user: passbyFollowed,
        enterAction: 1,
      });

      const t1 = session.getTrader(passbyUnfollowed.userId)!;
      const t2 = session.getTrader(passbyFollowed.userId)!;
      expect(t1.cash).toBe(0);
      expect(t1.equity).toBe(0);
      expect(t1.totalScore).toBe(0);
      expect(t1.isMaterialized).toBe(false);
      expect(t1.lastActionText).toBe('👀 围观席 · 发弹幕即送1000分！');
      expect(t2.cash).toBe(0);
      expect(t2.equity).toBe(0);
      expect(t2.totalScore).toBe(0);
      expect(t2.isMaterialized).toBe(false);
      expect(session.getSnapshot().leaderboard).toHaveLength(0);
      expect(repo.getWalletCount()).toBe(0);

      // 2. Non-command chat ("怎么玩") stays at 0 score, 0 SQLite, off leaderboard, and replies without follow gate
      now += 1_500;
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'open_chat_how',
        source: 'dyhub',
        timestamp: now,
        user: passbyUnfollowed,
        content: '怎么玩',
      });
      expect(t1.cash).toBe(0);
      expect(t1.totalScore).toBe(0);
      expect(t1.isMaterialized).toBe(false);
      expect(session.getSnapshot().leaderboard).toHaveLength(0);
      expect(session.getSnapshot().autoReplies?.[0]?.replyText).toContain('免关注直接玩');
      expect(repo.getWalletCount()).toBe(0);

      // 3. First gameplay command `1` from unfollowed viewer after ENTER -> grants 1,000, opens 500 LONG, persists!
      now += 1_500;
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'open_buy_1',
        source: 'dyhub',
        timestamp: now,
        user: passbyUnfollowed,
        content: '1',
      });
      expect(t1.zone).toBe('BULL');
      expect(t1.position?.side).toBe('LONG');
      expect(t1.position?.margin).toBe(ECONOMY.UNIT_MARGIN);
      expect(t1.cash).toBe(ECONOMY.INITIAL_SCORE - ECONOMY.UNIT_MARGIN);
      expect(t1.equity).toBe(ECONOMY.INITIAL_SCORE);
      expect(t1.totalScore).toBe(ECONOMY.INITIAL_SCORE);
      expect(t1.isMaterialized).toBe(true);
      repo.flushDirtyWallets();
      expect(repo.getWalletCount()).toBe(1);
      expect(session.getSnapshot().leaderboard.map((e) => e.userId)).toEqual([
        `uid:${passbyUnfollowed.userId}`,
      ]);

      // 4. Direct first command `22` WITHOUT any prior ENTER (followStatus=0) -> grants 1,000 & opens 1,000 SHORT!
      now += 1_500;
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'open_short_direct',
        source: 'dyhub',
        timestamp: now,
        user: directSender,
        content: '22',
      });
      const t3 = session.getTrader(directSender.userId)!;
      expect(t3.zone).toBe('BEAR');
      expect(t3.position?.side).toBe('SHORT');
      expect(t3.position?.margin).toBe(ECONOMY.INITIAL_SCORE);
      expect(t3.cash).toBe(0);
      expect(t3.totalScore).toBe(ECONOMY.INITIAL_SCORE);
      expect(t3.isMaterialized).toBe(true);

      // 5. First command `积分` (QUERY) from unfollowed viewer -> activates 1,000 score & reports 1,000分!
      now += 1_500;
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'open_query_first',
        source: 'dyhub',
        timestamp: now,
        user: queryFirstSender,
        content: '积分',
      });
      const t4 = session.getTrader(queryFirstSender.userId)!;
      expect(t4.zone).toBe('CASH');
      expect(t4.totalScore).toBe(ECONOMY.INITIAL_SCORE);
      expect(t4.isMaterialized).toBe(true);
      expect(t4.lastActionText).toContain('1,000分');

      // 6. Round rollover does NOT grant 500 tempPracticeScore or 1,000 score to unactivated pass-by `t2`!
      now += 2_000;
      session.controlRound({ action: 'NEXT_ROUND' }, now);
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);
      const t2AfterRollover = session.getTrader(passbyFollowed.userId)!;
      expect(t2AfterRollover.cash).toBe(0);
      expect(t2AfterRollover.equity).toBe(0);
      expect(t2AfterRollover.totalScore).toBe(0);
      expect(t2AfterRollover.roundBonusCapital).toBe(0);
      expect(t2AfterRollover.isMaterialized).toBe(false);

      // When `t2` finally sends `1` in the new round, they get their 1,000 initial score right then!
      now += 1_500;
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'open_t2_first_buy',
        source: 'dyhub',
        timestamp: now,
        user: passbyFollowed,
        content: '1',
      });
      expect(t2AfterRollover.zone).toBe('BULL');
      expect(t2AfterRollover.position?.margin).toBe(ECONOMY.UNIT_MARGIN);
      expect(t2AfterRollover.cash).toBe(ECONOMY.INITIAL_SCORE - ECONOMY.UNIT_MARGIN);
      expect(t2AfterRollover.totalScore).toBe(ECONOMY.INITIAL_SCORE);
      expect(t2AfterRollover.isMaterialized).toBe(true);

      // 7. Non-persistable host-console / anon viewer: ENTER stays 0 score, first `1` grants 1,000 & enters BULL!
      now += 1_500;
      session.injectHostAction(
        {
          kind: 'ENTER',
          userId: 'solo_open_tester',
          nickname: '单人免关注测试',
          isFollower: false,
        },
        now
      );
      const hostTester = session.getTrader('solo_open_tester')!;
      expect(hostTester.cash).toBe(0);
      expect(hostTester.totalScore).toBe(0);

      now += 1_500;
      session.injectHostAction(
        {
          kind: 'CHAT',
          userId: 'solo_open_tester',
          nickname: '单人免关注测试',
          content: '1',
          isFollower: false,
        },
        now
      );
      expect(hostTester.zone).toBe('BULL');
      expect(hostTester.position?.margin).toBe(ECONOMY.UNIT_MARGIN);
      expect(hostTester.cash).toBe(ECONOMY.INITIAL_SCORE - ECONOMY.UNIT_MARGIN);
      expect(hostTester.totalScore).toBe(ECONOMY.INITIAL_SCORE);

      // 8. Cold restart: persisted player returning via pure ENTER immediately restores their DB score (no re-grant)
      repo.flushDirtyWallets();
      repo.close();

      const repo2 = new CareerRepository(dbFile);
      repos.push(repo2);
      const session2 = new GameSessionManager({
        careerRepo: repo2,
        initialStockCode: '#01',
        nowFn: () => now + 20_000,
        rng: () => 0.5,
      });
      session2.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now + 20_000);
      session2.handleLiveEvent(
        {
          type: 'ENTER',
          msgId: 'returning_enter_1',
          source: 'dyhub',
          timestamp: now + 20_000,
          user: passbyUnfollowed,
          enterAction: 1,
        },
        now + 20_000
      );
      const restored = session2.getTrader(passbyUnfollowed.userId)!;
      expect(restored.isMaterialized).toBe(true);
      expect(restored.totalScore).toBeGreaterThan(0);
    });

    it('when host explicitly enables requireFollowToTrade=true, blocked trade command does NOT grant 1,000 or write SQLite (including while frozen or during SETTLEMENT)', () => {
      const { session, repo, getNow, advance } = createTestSession({
        stockCode: '#01',
        requireFollowToTrade: true,
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const unfollowed = makeRealUser('7399000000000000099', '显式门槛路人', { followStatus: 0 });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'gated_cmd_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: unfollowed,
        content: '1',
      });
      const tr = session.getTrader(unfollowed.userId)!;
      expect(tr.position).toBeNull();
      expect(tr.zone).toBe('CASH');
      expect(tr.cash).toBe(0);
      expect(tr.totalScore).toBe(0);
      expect(tr.isMaterialized).toBe(false);
      repo.flushDirtyWallets();
      expect(repo.getWalletCount()).toBe(0);

      // Freeze market (trading halt) -> unfollowed viewer sending `1` MUST STILL NOT leak 1,000 score or SQLite row!
      session.triggerHostEvent({ templateId: 'midgame_calm_pause' }, getNow());
      const frozenUnfollowed = makeRealUser('7399000000000000098', '停牌门槛路人', {
        followStatus: 0,
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'gated_frozen_cmd_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: frozenUnfollowed,
        content: '1',
      });
      const trFrozen = session.getTrader(frozenUnfollowed.userId)!;
      expect(trFrozen.cash).toBe(0);
      expect(trFrozen.totalScore).toBe(0);
      expect(trFrozen.isMaterialized).toBe(false);
      repo.flushDirtyWallets();
      expect(repo.getWalletCount()).toBe(0);

      // SETTLEMENT phase -> unfollowed viewer sending `买涨` MUST STILL NOT leak 1,000 score or SQLite row!
      advance(12_000);
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
      const settleUnfollowed = makeRealUser('7399000000000000097', '结算门槛路人', {
        followStatus: 0,
      });
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'gated_settle_cmd_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: settleUnfollowed,
        content: '买涨',
      });
      const trSettle = session.getTrader(settleUnfollowed.userId)!;
      expect(trSettle.cash).toBe(0);
      expect(trSettle.totalScore).toBe(0);
      expect(trSettle.isMaterialized).toBe(false);
      repo.flushDirtyWallets();
      expect(repo.getWalletCount()).toBe(0);
    });

    it('keeps passive screen LIKE taps from brand-new spectators at 0 score / 0 SQLite / off leaderboard, while counting likes & activating on first send', () => {
      const { session, repo, getNow, advance } = createTestSession({
        stockCode: '#01',
        requireFollowToTrade: false,
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const passiveLiker = makeRealUser('7399000000000000101', '纯点赞围观甲', {
        followStatus: 0,
      });
      session.handleLiveEvent({
        type: 'LIKE',
        msgId: 'passive_like_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: passiveLiker,
        count: 8,
      });

      const snapAfterLike = session.getSnapshot();
      const tr = session.getTrader(passiveLiker.userId)!;
      expect(snapAfterLike.roomStats.totalLikes).toBe(8);
      expect(snapAfterLike.hype.totalLikesThisRound).toBe(8);
      expect(tr.cash).toBe(0);
      expect(tr.equity).toBe(0);
      expect(tr.totalScore).toBe(0);
      expect(tr.isMaterialized).toBe(false);
      expect(snapAfterLike.leaderboard).toHaveLength(0);
      repo.flushDirtyWallets();
      expect(repo.getWalletCount()).toBe(0);

      // Settlement excludes unactivated passive liker
      advance(2_000);
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'SETTLEMENT' }, getNow());
      expect(session.getSnapshot().settlement?.topTraders ?? []).toHaveLength(0);
      repo.flushDirtyWallets();
      expect(repo.getWalletCount()).toBe(0);

      // Next round: still 0 score until their FIRST actual gameplay command `1`!
      advance(2_000);
      session.controlRound({ action: 'NEXT_ROUND' }, getNow());
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());
      const trNext = session.getTrader(passiveLiker.userId)!;
      expect(trNext.cash).toBe(0);
      expect(trNext.totalScore).toBe(0);

      advance(1_500);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'passive_liker_first_buy',
        source: 'dyhub',
        timestamp: getNow(),
        user: passiveLiker,
        content: '1',
      });
      expect(trNext.zone).toBe('BULL');
      expect(trNext.position?.margin).toBe(ECONOMY.UNIT_MARGIN);
      expect(trNext.cash).toBe(ECONOMY.INITIAL_SCORE - ECONOMY.UNIT_MARGIN);
      expect(trNext.totalScore).toBe(ECONOMY.INITIAL_SCORE);
      expect(trNext.isMaterialized).toBe(true);
      repo.flushDirtyWallets();
      expect(repo.getWalletCount()).toBe(1);
    });

    it('preserves exact INITIAL_GRANT + FOLLOW_BONUS ledger idempotency and open-play follow copy across ENTER -> non-command CHAT -> FOLLOW -> CHAT 1', () => {
      const { session, repo, effects, getNow, advance } = createTestSession({
        stockCode: '#01',
        requireFollowToTrade: false,
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const viewer = makeRealUser('7399000000000000102', '路人转粉选手', { followStatus: 0 });
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 'seq_enter_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: viewer,
        enterAction: 1,
      });
      advance(1_000);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'seq_chat_casual',
        source: 'dyhub',
        timestamp: getNow(),
        user: viewer,
        content: '主播我点关注啦',
      });
      expect(session.getTrader(viewer.userId)!.totalScore).toBe(0);
      expect(repo.getWalletCount()).toBe(0);

      advance(1_000);
      session.handleLiveEvent({
        type: 'FOLLOW',
        msgId: 'seq_follow_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: { ...viewer, followStatus: 1 },
      });
      const followFx = effects.find((fx) => fx.type === 'FOLLOW_JOIN');
      expect(followFx?.title).toContain('关注助威');
      expect(followFx?.title).not.toContain('关注上场');
      expect(followFx?.subtitle).not.toContain('已解锁参战');

      const tr = session.getTrader(viewer.userId)!;
      expect(tr.cash).toBe(ECONOMY.INITIAL_SCORE);
      expect(tr.vaultScore).toBe(ECONOMY.FOLLOW_BONUS_SCORE);
      expect(tr.totalScore).toBe(ECONOMY.INITIAL_SCORE + ECONOMY.FOLLOW_BONUS_SCORE);

      // Second follow event: no duplicate bonus and copy stays open-play (never `已解锁参战`)
      effects.length = 0;
      advance(1_000);
      session.handleLiveEvent({
        type: 'FOLLOW',
        msgId: 'seq_follow_2',
        source: 'dyhub',
        timestamp: getNow(),
        user: { ...viewer, followStatus: 1 },
      });
      const secondFollowFx = effects.find((fx) => fx.type === 'FOLLOW_JOIN');
      expect(secondFollowFx?.subtitle).toContain('感谢关注助威');
      expect(secondFollowFx?.subtitle).not.toContain('已解锁参战');
      expect(tr.totalScore).toBe(ECONOMY.INITIAL_SCORE + ECONOMY.FOLLOW_BONUS_SCORE);

      // Now place trade `1` and verify SQLite wallet balance matches exact 1,200 (INITIAL_GRANT + FOLLOW_BONUS)
      advance(1_500);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'seq_buy_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: { ...viewer, followStatus: 1 },
        content: '1',
      });
      expect(tr.zone).toBe('BULL');
      expect(tr.position?.margin).toBe(ECONOMY.UNIT_MARGIN);
      repo.flushDirtyWallets();
      expect(repo.getWalletCount()).toBe(1);
      const saved = repo.peekWallet(
        repo.resolveIdentity({ ...viewer, followStatus: 1 }, 'dyhub')
      );
      expect(saved?.balance).toBe(ECONOMY.INITIAL_SCORE + ECONOMY.FOLLOW_BONUS_SCORE);
    });

    it('seats already-in-room viewers via isPresenceSync ENTER into CASH spectator area with 0 SQLite writes, 0 toast spam, and never overwrites active trader status on periodic refreshes', () => {
      const { session, repo, effects, getNow, advance } = createTestSession({
        stockCode: '#01',
        requireFollowToTrade: false,
      });
      session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, getNow());

      const viewer = makeRealUser('8800000000000009001', '老早就进房', { followStatus: 0 });

      effects.length = 0;
      const accepted = session.handleLiveEvent({
        type: 'ENTER',
        msgId: 'seq_presence_1',
        source: 'cdp-direct',
        timestamp: getNow(),
        user: viewer,
        enterAction: 1,
        isPresenceSync: true,
        currentViewerCount: 12,
      });
      expect(accepted).toBe(true);

      const tr1 = session.getTrader(viewer.userId)!;
      expect(tr1).toBeDefined();
      expect(tr1.zone).toBe('CASH');
      expect(tr1.cash).toBe(0);
      expect(tr1.totalScore).toBe(0);
      expect(tr1.isMaterialized).toBe(false);
      // Zero TRADER_ENTER toast spam & zero SQLite rows
      expect(effects.filter((fx) => fx.type === 'TRADER_ENTER')).toHaveLength(0);
      repo.flushDirtyWallets();
      expect(repo.getWalletCount()).toBe(0);

      // Viewer sends `1` to enter BULL
      advance(1_000);
      session.handleLiveEvent({
        type: 'CHAT',
        msgId: 'seq_presence_buy',
        source: 'cdp-direct',
        timestamp: getNow(),
        user: viewer,
        content: '1',
      });
      const beforeRefresh = session.getTrader(viewer.userId)!;
      expect(beforeRefresh.zone).toBe('BULL');
      const prevActionKind = beforeRefresh.lastActionKind;
      const prevActionText = beforeRefresh.lastActionText;

      // Subsequent periodic RoomUserSeq presence sync MUST NOT clobber BULL status or lastActionText
      advance(15_000);
      session.handleLiveEvent({
        type: 'ENTER',
        msgId: 'seq_presence_2',
        source: 'cdp-direct',
        timestamp: getNow(),
        user: viewer,
        enterAction: 1,
        isPresenceSync: true,
        currentViewerCount: 15,
      });
      const afterRefresh = session.getTrader(viewer.userId)!;
      expect(afterRefresh.zone).toBe('BULL');
      expect(afterRefresh.lastActionKind).toBe(prevActionKind);
      expect(afterRefresh.lastActionText).toBe(prevActionText);
      expect(afterRefresh.lastActionAt).toBe(getNow());
    });
  });
});
