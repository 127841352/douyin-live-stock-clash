import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  STOCK_CATALOG,
  containsForbiddenStageText,
  type GameStateSnapshot,
  type LeaderboardEntry,
  type RoundSettlementSummary,
  type StageBgMode,
} from '@livestock/shared';
import { SettlementOverlay } from './SettlementOverlay';
import {
  MAX_CELEBRATION_COINS,
  MAX_CELEBRATION_CONFETTI,
  MAX_CELEBRATION_NEEDLES,
  MAX_CELEBRATION_SHOCKWAVES,
  MAX_CELEBRATION_SPARKS,
  SETTLEMENT_CINEMA_COPY,
  SETTLEMENT_REVEAL_TIMING_MS,
  SETTLEMENT_SCORE_TICK_TIMES_MS,
  collectDueSettlementCues,
  computeOdometerProgress,
  computeSettlementRevealState,
  createSettlementCelebrationState,
  getRevealTransitionStyle,
  interpolateOdometerPoints,
  interpolateOdometerRoi,
  renderSettlementCelebration,
  resizeSettlementCelebration,
  resolveSettlementPalette,
  resolveWinnerHaulBadge,
  selectCelebratedWinners,
  stepSettlementCelebration,
  type SettlementCinemaCue,
} from './settlementCinema';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CHROMA_FORBIDDEN_GREEN_RE =
  /#(?:00d084|24e69b|34f5ae|2ef0a5|1ef0a3|5ef2b6|5eead4|10b981|6ee7b7|047857|064e3b|065f46|00ff00)|emerald-/i;

const STAGE_FORBIDDEN_RE =
  /(?:A股|港股|香港|美股|涨停|跌停|炸板|地天板|天地板|开户|销户|证券|券商|股票|股市|¥|元|万|亿|本金|资金|盈利|红包|多头红军|红军|绿军|天台|爆仓|平仓|杠杆|梭哈|庄家|散户|游资|私募|央行|韭菜|股神|筹码|狂刷|豪刷|1抖币|MA5|MA10|\bVOL\b|昨收|\b10x\b|\b5x\b|\b2x\b|🎰|主板|科创|交易员|卧槽|牛逼|核按钮|核爆|血战|暴力|空军|多军|股价|封板|收益率|启动金|现金|赌博|押注|下注|LiveStock|多空|多头|空头|做多|做空|拉升|砸盘|买力|卖力|买单|卖单|买卖|量能|放量|缩量|无量|均量|金叉|死叉|支撑|阻力|压力|颈线|头肩顶|双底|双顶|插针|推盘|盘手|盘面|盘口|盘王|反手|止损|开盘|收盘|开仓|清仓|满仓|涨跌|暴涨|暴跌|上涨|下跌|行情|大单|K\s*线|k\s*线|宏观|加息|降息|灰犀牛|黑天鹅|流动性|抄底|洗盘|破位|回踩|持仓|波段|±20%|±10%|Trend Clash Arena)/g;

function makeDeterministicRng(seed = 1337): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeEntry(overrides: Partial<LeaderboardEntry> & { rank: number }): LeaderboardEntry {
  return {
    userId: overrides.userId ?? `u-${overrides.rank}`,
    nickname: overrides.nickname ?? `先锋玩家${overrides.rank}`,
    avatarUrl: overrides.avatarUrl,
    equity: overrides.equity ?? 1000 + (overrides.roundPnl ?? 0),
    totalScore: overrides.totalScore ?? 1000 + (overrides.roundPnl ?? 0),
    roundPnl: overrides.roundPnl ?? 500,
    roundRoi: overrides.roundRoi ?? 0.5,
    rankIcon: overrides.rankIcon ?? '🔥',
    rankTierName: overrides.rankTierName ?? '热梗王者',
    side: overrides.side ?? 'CASH',
    leverage: overrides.leverage ?? 1,
    fansClubLevel: overrides.fansClubLevel,
    isBot: overrides.isBot ?? false,
    isMarketMaker: overrides.isMarketMaker ?? false,
    ...overrides,
  };
}

function makeSettlementSnapshot(
  settlementOverrides: Partial<RoundSettlementSummary> = {},
  snapshotOverrides: Partial<GameStateSnapshot> = {}
): GameStateSnapshot {
  const stock = STOCK_CATALOG[0];
  const candidates = STOCK_CATALOG.slice(1, 4).map((candidate, idx) => ({
    index: idx + 1,
    stock: candidate,
    votes: idx === 0 ? 42 : idx === 1 ? 28 : 15,
  }));

  const defaultTopTraders: LeaderboardEntry[] = [
    makeEntry({
      rank: 1,
      userId: 'uid:mvp1',
      nickname: '冲顶小天才',
      avatarUrl: 'https://p3.douyinpic.com/mvp1.jpeg',
      roundPnl: 2850,
      roundRoi: 2.85,
      totalScore: 3850,
      rankIcon: '👑',
      rankTierName: '热梗大师',
      fansClubLevel: 9,
      isBot: false,
    }),
    makeEntry({
      rank: 2,
      userId: 'uid:p2',
      nickname: '精准踩点王',
      avatarUrl: 'https://p3.douyinpic.com/p2.jpeg',
      roundPnl: 1420,
      roundRoi: 1.42,
      totalScore: 2420,
      rankIcon: '⚡',
      rankTierName: '趋势先锋',
      isBot: false,
    }),
    makeEntry({
      rank: 3,
      userId: 'bot:p3',
      nickname: '稳健老铁',
      roundPnl: 780,
      roundRoi: 0.78,
      totalScore: 1780,
      rankIcon: '🔥',
      rankTierName: '节奏达人',
      isBot: true,
    }),
    makeEntry({
      rank: 4,
      userId: 'uid:p4',
      nickname: '翻倍小能手',
      roundPnl: 520,
      roundRoi: 0.52,
      isBot: false,
    }),
    makeEntry({
      rank: 5,
      userId: 'uid:p5',
      nickname: '热梗冲锋队',
      roundPnl: 410,
      roundRoi: 0.41,
      isBot: false,
    }),
    makeEntry({
      rank: 6,
      userId: 'bot:p6',
      nickname: '顺势搭车侠',
      roundPnl: 310,
      roundRoi: 0.31,
      isBot: true,
    }),
    makeEntry({
      rank: 7,
      userId: 'uid:p7',
      nickname: '晚风收割机',
      roundPnl: 225,
      roundRoi: 0.225,
      isBot: false,
    }),
    makeEntry({
      rank: 8,
      userId: 'bot:p8',
      nickname: '冲分小跟班',
      roundPnl: 140,
      roundRoi: 0.14,
      isBot: true,
    }),
  ];

  const settlement: RoundSettlementSummary = {
    roundId: 12,
    stock,
    openPrice: 100,
    closePrice: 112.4,
    changePct: 0.124,
    highPrice: 114.2,
    lowPrice: 97.5,
    totalVolume: 8200,
    totalTrades: 340,
    totalLiquidations: 6,
    topTraders: defaultTopTraders,
    bestSniper: {
      userId: 'uid:mvp1',
      nickname: '冲顶小天才',
      tradeRoi: 0.64,
      profit: 1280,
    },
    rooftopKing: {
      userId: 'bot:r1',
      nickname: '逆势追风手',
      liquidations: 2,
      loss: 860,
    },
    bullCampPnl: 8420,
    bearCampPnl: -2140,
    winningCamp: 'BULL',
    specialAchievement: 'FLOOR_TO_CEILING',
    nextStockCandidates: candidates,
    ...settlementOverrides,
  };

  return {
    serverTime: 100_000,
    roundId: settlement.roundId,
    phase: 'SETTLEMENT',
    phaseLabel: '荣耀结算',
    phaseEndsAt: 120_000,
    phaseRemainingSec: 18,
    paused: false,
    requireFollowToTrade: false,
    stock,
    prevClose: 100,
    currentPrice: settlement.closePrice,
    changeAmount: settlement.closePrice - 100,
    changePct: settlement.changePct,
    highPrice: settlement.highPrice,
    lowPrice: settlement.lowPrice,
    limitUpPrice: 120,
    limitDownPrice: 80,
    limitStatus: {
      state: 'NORMAL',
      sealStrength: 0,
      hitLimitUpThisRound: false,
      hitLimitDownThisRound: false,
      isFloorToCeiling: settlement.specialAchievement === 'FLOOR_TO_CEILING',
      isCeilingToFloor: settlement.specialAchievement === 'CEILING_TO_FLOOR',
    },
    candles: [],
    activeCandle: {
      index: 30,
      timestamp: 100_000,
      open: 110,
      high: 113,
      low: 109,
      close: settlement.closePrice,
      volume: 600,
      buyVolume: 420,
      sellVolume: 180,
    },
    activeEvents: [],
    pattern: {
      id: 'ASCENDING_TRIANGLE',
      name: '高能三角突破',
      category: 'BULLISH',
      stageLabel: '突破收官',
      taComment: '强势收官！',
      supportPrice: 98,
      resistancePrice: 114,
      trendDirection: 'UPTREND',
      progress: 1,
      signalJustTriggered: false,
    },
    orderFlow: {
      windowBuyPower: 700,
      windowSellPower: 300,
      windowNetPower: 400,
      buyRatioPct: 70,
      sellRatioPct: 30,
      activeBuyers: 20,
      activeSellers: 8,
      activeBuyScore: 20_000,
      activeSellScore: 8_000,
      buyOrderCount10s: 14,
      sellOrderCount10s: 5,
      autonomousWeight: 0.6,
      crowdWeight: 0.4,
      lastAutonomousDeltaPct: 0.004,
      lastCrowdDeltaPct: 0.002,
    },
    likeCannon: {
      bullLikes: 180,
      bearLikes: 60,
      targetLikes: 240,
      bullTriggerCount: 2,
      bearTriggerCount: 0,
    },
    hype: {
      current: 180,
      target: 240,
      totalLikesThisRound: 620,
      ralliesTriggered: 2,
    },
    sentiment: {
      bullCount: 20,
      bearCount: 8,
      cashCount: 15,
      rooftopCount: 2,
      bullNotional: 20_000,
      bearNotional: 8_000,
      bullPowerPct: 71,
    },
    traders: [],
    totalTraderCount: 45,
    leaderboard: settlement.topTraders,
    tradeFeed: [],
    nextStockCandidates: candidates,
    settlement,
    roomStats: { onlineViewers: 120, totalLikes: 620, eventsPerSec: 4.1 },
    simulator: {
      enabled: true,
      intensity: 'LIVELY',
      targetBotCount: 24,
      sentimentBias: 0,
      giftFrequency: 'MEDIUM',
      leverageAppetite: 0.3,
    },
    bridge: {
      state: 'DISCONNECTED',
      adapter: 'none',
      connectedBridges: 0,
      eventsReceived: 0,
      eventsPerSec: 0,
    },
    ...snapshotOverrides,
  };
}

interface RecordedCanvasCall {
  op: string;
  fillStyle?: string;
  strokeStyle?: string;
  globalAlpha: number;
  shadowBlur: number;
}

function createRecordingCanvasContext() {
  const calls: RecordedCanvasCall[] = [];
  let fillStyle: string | CanvasGradient = '#000000';
  let strokeStyle: string | CanvasGradient = '#000000';
  let globalAlpha = 1;
  let shadowBlur = 0;
  let radialGradientCalls = 0;
  let linearGradientCalls = 0;
  const savedStack: Array<{
    fillStyle: string | CanvasGradient;
    strokeStyle: string | CanvasGradient;
    globalAlpha: number;
    shadowBlur: number;
  }> = [];

  const record = (op: string) => {
    calls.push({
      op,
      fillStyle: typeof fillStyle === 'string' ? fillStyle : '[gradient]',
      strokeStyle: typeof strokeStyle === 'string' ? strokeStyle : '[gradient]',
      globalAlpha,
      shadowBlur,
    });
  };

  const fakeGrad = () =>
    ({
      addColorStop: () => {},
    }) as unknown as CanvasGradient;

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(val: string | CanvasGradient) {
      fillStyle = val;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(val: string | CanvasGradient) {
      strokeStyle = val;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(val: number) {
      globalAlpha = val;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(val: number) {
      shadowBlur = val;
    },
    lineWidth: 1,
    lineCap: 'butt' as CanvasLineCap,
    save: () => {
      savedStack.push({ fillStyle, strokeStyle, globalAlpha, shadowBlur });
    },
    restore: () => {
      const prev = savedStack.pop();
      if (prev) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
        shadowBlur = prev.shadowBlur;
      }
    },
    clearRect: (_x: number, _y: number, _w: number, _h: number) => {},
    translate: (x: number, y: number) => {
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
    },
    rotate: (a: number) => {
      expect(Number.isFinite(a)).toBe(true);
    },
    scale: (sx: number, sy: number) => {
      expect(Number.isFinite(sx) && Number.isFinite(sy)).toBe(true);
    },
    beginPath: () => {},
    closePath: () => {},
    moveTo: (x: number, y: number) => {
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
    },
    lineTo: (x: number, y: number) => {
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
    },
    arc: (x: number, y: number, r: number, s: number, e: number) => {
      expect(
        Number.isFinite(x) &&
          Number.isFinite(y) &&
          Number.isFinite(r) &&
          r >= 0 &&
          Number.isFinite(s) &&
          Number.isFinite(e)
      ).toBe(true);
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      expect(
        Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)
      ).toBe(true);
      record('fillRect');
    },
    fill: () => {
      record('fill');
    },
    stroke: () => {
      record('stroke');
    },
    createLinearGradient: () => {
      linearGradientCalls += 1;
      return fakeGrad();
    },
    createRadialGradient: () => {
      radialGradientCalls += 1;
      return fakeGrad();
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    calls,
    getRadialGradientCalls: () => radialGradientCalls,
    getLinearGradientCalls: () => linearGradientCalls,
  };
}

describe('Settlement Cinema — Odometer, Reveal Timeline & Audio Cues', () => {
  it('computes strictly monotonic ease-out odometer progress and accurate interpolated values', () => {
    expect(computeOdometerProgress(0, 220, 740)).toBe(0);
    expect(computeOdometerProgress(220, 220, 740)).toBe(0);
    expect(computeOdometerProgress(960, 220, 740)).toBe(1);
    expect(computeOdometerProgress(1500, 220, 740)).toBe(1);

    // Non-finite & edge durations
    expect(computeOdometerProgress(Number.NaN, 0, 500)).toBe(0);
    expect(computeOdometerProgress(100, 100, 0)).toBe(1);
    expect(computeOdometerProgress(50, 100, 0)).toBe(0);

    // Strictly monotonic ease-out ramp
    let prev = -1;
    for (let step = 0; step <= 20; step++) {
      const t = 220 + (740 * step) / 20;
      const p = computeOdometerProgress(t, 220, 740);
      expect(p).toBeGreaterThanOrEqual(prev);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
      prev = p;
    }

    // Ease-out signature: midpoint passes > 75% so score launch feels punchy
    const mid = computeOdometerProgress(220 + 370, 220, 740);
    expect(mid).toBeGreaterThan(0.75);
    expect(mid).toBeLessThan(0.95);

    // Point & ROI interpolation
    expect(interpolateOdometerPoints(2850, 0)).toBe(0);
    expect(interpolateOdometerPoints(2850, 0.5)).toBe(1425);
    expect(interpolateOdometerPoints(2850, 1)).toBe(2850);
    expect(interpolateOdometerPoints(-420, 1)).toBe(-420);
    expect(interpolateOdometerPoints(Number.NaN, 0.8)).toBe(0);

    expect(interpolateOdometerRoi(2.85, 0)).toBe(0);
    expect(interpolateOdometerRoi(2.85, 0.5)).toBeCloseTo(1.425, 5);
    expect(interpolateOdometerRoi(2.85, 1)).toBe(2.85);
  });

  it('steps cleanly through all 5 choreographed reveal stages (0ms -> 220ms -> 520ms -> 860ms -> 1150ms -> complete)', () => {
    const s0 = computeSettlementRevealState(0);
    expect(s0.stage).toBe(0);
    expect(s0.headerVisible).toBe(true);
    expect(s0.podium23Visible).toBe(false);
    expect(s0.mvpVisible).toBe(false);
    expect(s0.winnersWallVisible).toBe(false);
    expect(s0.honorsVoteVisible).toBe(false);
    expect(s0.odometersComplete).toBe(false);

    const s1 = computeSettlementRevealState(SETTLEMENT_REVEAL_TIMING_MS.podium23Ms);
    expect(s1.stage).toBe(1);
    expect(s1.podium23Visible).toBe(true);
    expect(s1.mvpVisible).toBe(false);

    const s1Rolling = computeSettlementRevealState(360);
    expect(s1Rolling.podium23Odometer).toBeGreaterThan(0);
    expect(s1Rolling.mvpOdometer).toBe(0);

    const s2 = computeSettlementRevealState(SETTLEMENT_REVEAL_TIMING_MS.mvpMs);
    expect(s2.stage).toBe(2);
    expect(s2.mvpVisible).toBe(true);
    expect(s2.winnersWallVisible).toBe(false);

    const s3 = computeSettlementRevealState(SETTLEMENT_REVEAL_TIMING_MS.winnersWallMs);
    expect(s3.stage).toBe(3);
    expect(s3.winnersWallVisible).toBe(true);
    expect(s3.honorsVoteVisible).toBe(false);
    expect(s3.mvpOdometer).toBeGreaterThan(0.5);

    const s4 = computeSettlementRevealState(SETTLEMENT_REVEAL_TIMING_MS.honorsVoteMs);
    expect(s4.stage).toBe(4);
    expect(s4.honorsVoteVisible).toBe(true);
    expect(s4.odometersComplete).toBe(false);

    const done = computeSettlementRevealState(SETTLEMENT_REVEAL_TIMING_MS.completeMs);
    expect(done.stage).toBe(4);
    expect(done.podium23Odometer).toBe(1);
    expect(done.mvpOdometer).toBe(1);
    expect(done.winnersWallOdometer).toBe(1);
    expect(done.headerHaulOdometer).toBe(1);
    expect(done.odometersComplete).toBe(true);

    // Reveal transition style helpers
    expect(getRevealTransitionStyle(false, 'SPRING').opacity).toBe(0);
    expect(getRevealTransitionStyle(true, 'SPRING').opacity).toBe(1);
    expect(getRevealTransitionStyle(true, 'SLAM').transform).toBe(
      'translate3d(0, 0, 0) scale(1)'
    );
  });

  it('emits each SettlementCinemaCue once at its exact reveal beat plus rolling score ticks', () => {
    const fired: Array<{ ms: number; cue: SettlementCinemaCue }> = [];
    let prev = -1;
    for (let ms = 0; ms <= 1600; ms += 10) {
      const cues = collectDueSettlementCues(prev, ms, true);
      for (const cue of cues) {
        fired.push({ ms, cue });
      }
      prev = ms;
    }

    const stageCues = fired.filter((e) => e.cue !== 'SCORE_TICK');
    expect(stageCues).toEqual([
      { ms: 0, cue: 'FANFARE_START' },
      { ms: 220, cue: 'PODIUM_23_REVEAL' },
      { ms: 520, cue: 'MVP_CROWN_BURST' },
      { ms: 860, cue: 'WINNERS_WALL_SHIMMER' },
    ]);

    const tickCues = fired.filter((e) => e.cue === 'SCORE_TICK').map((e) => e.ms);
    expect(tickCues).toEqual([...SETTLEMENT_SCORE_TICK_TIMES_MS]);

    // When podium is empty, skip SCORE_TICK while preserving stage beats
    const noPodiumCues = collectDueSettlementCues(-1, 1500, false);
    expect(noPodiumCues).toEqual([
      'FANFARE_START',
      'PODIUM_23_REVEAL',
      'MVP_CROWN_BURST',
      'WINNERS_WALL_SHIMMER',
    ]);

    // Large single-frame jump caps SCORE_TICK to at most 1 (anti-stutter)
    const jumped = collectDueSettlementCues(-1, 1500, true);
    expect(jumped.filter((c) => c === 'SCORE_TICK')).toHaveLength(1);
    expect(collectDueSettlementCues(500, 500, true)).toEqual([]);
  });
});

describe('Settlement Cinema — Winners Showcase Wall Selection & Haul Badges', () => {
  it('extracts ranks #4..#8 positive performers when >= 4 positive winners exist', () => {
    const traders = Array.from({ length: 10 }, (_, idx) =>
      makeEntry({
        rank: idx + 1,
        roundPnl: 1000 - idx * 100,
        roundRoi: (1000 - idx * 100) / 1000,
      })
    );
    const sel = selectCelebratedWinners(traders);
    expect(sel.mode).toBe('EXTENDED');
    expect(sel.chips.map((c) => c.rank)).toEqual([4, 5, 6, 7, 8]);
    expect(sel.positiveCount).toBe(10);
    expect(sel.totalPositiveHaul).toBe(5500);
  });

  it('gracefully falls back to positive podium winners when fewer than 4 positive winners exist', () => {
    const traders = [
      makeEntry({ rank: 1, roundPnl: 920, roundRoi: 0.92 }),
      makeEntry({ rank: 2, roundPnl: 340, roundRoi: 0.34 }),
      makeEntry({ rank: 3, roundPnl: -120, roundRoi: -0.12 }),
      makeEntry({ rank: 4, roundPnl: -250, roundRoi: -0.25 }),
    ];
    const sel = selectCelebratedWinners(traders);
    expect(sel.mode).toBe('PODIUM_FALLBACK');
    expect(sel.chips.map((c) => c.rank)).toEqual([1, 2]);
    expect(sel.positiveCount).toBe(2);
    expect(sel.totalPositiveHaul).toBe(1260);
  });

  it('returns EMPTY mode cleanly when zero traders earned positive virtual scores', () => {
    const traders = [
      makeEntry({ rank: 1, roundPnl: 0, roundRoi: 0 }),
      makeEntry({ rank: 2, roundPnl: -180, roundRoi: -0.18 }),
    ];
    const sel = selectCelebratedWinners(traders);
    expect(sel.mode).toBe('EMPTY');
    expect(sel.chips).toEqual([]);
    expect(sel.positiveCount).toBe(0);
    expect(sel.totalPositiveHaul).toBe(0);
    expect(selectCelebratedWinners([]).mode).toBe('EMPTY');
  });

  it('resolves truthful celebratory green-label haul badges across score tiers', () => {
    expect(resolveWinnerHaulBadge({ roundPnl: 2200, roundRoi: 1.4 })).toMatchObject({
      label: SETTLEMENT_CINEMA_COPY.haulBadgeDouble,
      isPositive: true,
      isMega: true,
    });
    expect(resolveWinnerHaulBadge({ roundPnl: 800, roundRoi: 0.5 })).toMatchObject({
      label: SETTLEMENT_CINEMA_COPY.haulBadgeFull,
      isPositive: true,
    });
    expect(resolveWinnerHaulBadge({ roundPnl: 260, roundRoi: 0.2 })).toMatchObject({
      label: SETTLEMENT_CINEMA_COPY.haulBadgeSurge,
      isPositive: true,
    });
    expect(resolveWinnerHaulBadge({ roundPnl: 80, roundRoi: 0.08 })).toMatchObject({
      label: SETTLEMENT_CINEMA_COPY.haulBadgeHarvest,
      isPositive: true,
    });
    expect(resolveWinnerHaulBadge({ roundPnl: 0, roundRoi: 0 }).isPositive).toBe(false);
    expect(resolveWinnerHaulBadge({ roundPnl: -300, roundRoi: -0.3 })).toMatchObject({
      label: SETTLEMENT_CINEMA_COPY.haulBadgeGuard,
      isPositive: false,
    });
  });
});

describe('Settlement Cinema — Canvas2D Celebration Engine & Chroma Safety', () => {
  it('simulates beams, shockwaves, coins, confetti, and sparks cleanly within bounded pools', () => {
    const rng = makeDeterministicRng(2026);
    const state = createSettlementCelebrationState(932, 1080, 'BULL', false, rng);
    const rec = createRecordingCanvasContext();

    expect(state.mvpBurstFired).toBe(false);

    // Step across 0..4s (240 frames at 60fps), crossing the 520ms MVP burst and encore pulse
    for (let frame = 0; frame < 240; frame++) {
      const elapsedMs = (frame * 1000) / 60;
      stepSettlementCelebration(state, 1 / 60, elapsedMs, rng);
      if (frame % 15 === 0) {
        renderSettlementCelebration(rec.ctx, state);
      }

      expect(state.confetti.length).toBeLessThanOrEqual(MAX_CELEBRATION_CONFETTI);
      expect(state.coins.length).toBeLessThanOrEqual(MAX_CELEBRATION_COINS);
      expect(state.sparks.length).toBeLessThanOrEqual(MAX_CELEBRATION_SPARKS);
      expect(state.shockwaves.length).toBeLessThanOrEqual(MAX_CELEBRATION_SHOCKWAVES);
      expect(state.needles.length).toBeLessThanOrEqual(MAX_CELEBRATION_NEEDLES);
    }

    expect(state.mvpBurstFired).toBe(true);
    expect(rec.calls.length).toBeGreaterThan(200);
    expect(rec.getRadialGradientCalls()).toBeGreaterThan(0);

    resizeSettlementCelebration(state, 860, 1000);
    expect(state.anchorX).toBe(430);
    expect(state.anchorY).toBeCloseTo(310, 4);
  });

  it('restores classic Emerald Green BEAR palette in dark mode while enforcing strict zero-green chroma safety', () => {
    const bearDark = resolveSettlementPalette('BEAR', false);
    expect(bearDark.beamSecondary).toBe('#00D084');
    expect(bearDark.shockwaveSecondary).toBe('#00D084');
    expect(bearDark.confettiColors).toContain('#00D084');

    for (const camp of ['BULL', 'BEAR', 'DRAW'] as const) {
      const chromaPalette = resolveSettlementPalette(camp, true);
      const chromaColors = [
        chromaPalette.beamPrimary,
        chromaPalette.beamSecondary,
        chromaPalette.chromaBeamPrimary,
        chromaPalette.chromaBeamSecondary,
        chromaPalette.shockwavePrimary,
        chromaPalette.shockwaveSecondary,
        chromaPalette.shockwaveSpark,
        chromaPalette.coinFill,
        chromaPalette.coinRim,
        chromaPalette.coinHighlight,
        chromaPalette.coinGlyph,
        ...chromaPalette.confettiColors,
        ...chromaPalette.sparkColors,
      ];
      for (const hex of chromaColors) {
        expect(hex).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      }

      const rng = makeDeterministicRng(camp === 'BEAR' ? 99 : 42);
      const state = createSettlementCelebrationState(932, 1080, camp, true, rng);
      const rec = createRecordingCanvasContext();

      // Advance past MVP burst at 520ms so shockwaves, needles, coins, sparks, and confetti all render
      for (let frame = 0; frame < 60; frame++) {
        stepSettlementCelebration(state, 1 / 60, (frame * 1000) / 60, rng);
      }
      renderSettlementCelebration(rec.ctx, state);

      expect(state.mvpBurstFired).toBe(true);
      expect(rec.getRadialGradientCalls()).toBe(0);
      expect(rec.getLinearGradientCalls()).toBe(0);
      expect(rec.calls.length).toBeGreaterThan(50);

      for (const call of rec.calls) {
        expect(call.shadowBlur).toBe(0);
        expect(call.globalAlpha).toBe(1);
        if (call.fillStyle) {
          expect(call.fillStyle).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
        }
        if (call.strokeStyle) {
          expect(call.strokeStyle).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
        }
      }
    }
  });
});

describe('Settlement Cinema — Green-Label Compliance & SSR Rendering', () => {
  it('contains ZERO Douyin forbidden terms across all exported copy and source files', () => {
    for (const text of Object.values(SETTLEMENT_CINEMA_COPY)) {
      expect(containsForbiddenStageText(text)).toBe(false);
      expect(text.match(STAGE_FORBIDDEN_RE)).toBeNull();
    }

    for (const sample of [
      { roundPnl: 2850, roundRoi: 2.85 },
      { roundPnl: 900, roundRoi: 0.6 },
      { roundPnl: 250, roundRoi: 0.25 },
      { roundPnl: 60, roundRoi: 0.06 },
      { roundPnl: 0, roundRoi: 0 },
      { roundPnl: -350, roundRoi: -0.35 },
    ]) {
      const badge = resolveWinnerHaulBadge(sample);
      expect(containsForbiddenStageText(badge.label)).toBe(false);
      expect(containsForbiddenStageText(badge.haulVerb)).toBe(false);
      expect(badge.label.match(STAGE_FORBIDDEN_RE)).toBeNull();
      expect(badge.haulVerb.match(STAGE_FORBIDDEN_RE)).toBeNull();
    }

    const literalRe = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
    const jsxTextRe = />([^<>{}]+)</g;
    for (const fileName of ['settlementCinema.ts', 'SettlementOverlay.tsx']) {
      const source = fs.readFileSync(path.join(__dirname, fileName), 'utf8');
      let match: RegExpExecArray | null;
      while ((match = literalRe.exec(source)) !== null) {
        const str = match[2];
        if (!/[\u4e00-\u9fa5]|Trend Clash Arena|±\d+%/i.test(str)) continue;
        expect(containsForbiddenStageText(str), `${fileName} [literal]: ${str}`).toBe(false);
        expect(str.match(STAGE_FORBIDDEN_RE), `${fileName} [literal P0]: ${str}`).toBeNull();
      }
      while ((match = jsxTextRe.exec(source)) !== null) {
        const str = match[1].trim();
        if (!str || !/[\u4e00-\u9fa5]|Trend Clash Arena|±\d+%/i.test(str)) continue;
        expect(containsForbiddenStageText(str), `${fileName} [jsx]: ${str}`).toBe(false);
        expect(str.match(STAGE_FORBIDDEN_RE), `${fileName} [jsx P0]: ${str}`).toBeNull();
      }
      // Line-by-line check on every comment & identifier (ignoring @livestock/shared import)
      const lines = source.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const cleanedLine = lines[i].replace(/@livestock\/shared/g, '');
        expect(
          cleanedLine.match(STAGE_FORBIDDEN_RE),
          `${fileName}:${i + 1}: ${cleanedLine}`
        ).toBeNull();
        if (/[\u4e00-\u9fa5]/.test(cleanedLine)) {
          expect(
            containsForbiddenStageText(cleanedLine),
            `${fileName}:${i + 1}: ${cleanedLine}`
          ).toBe(false);
        }
      }
    }
  });

  it('returns empty markup outside SETTLEMENT phase and renders rich podium + winners wall across dark, transparent, and chroma modes', () => {
    const nonSettlement = makeSettlementSnapshot({}, { phase: 'MORNING_SESSION' });
    expect(
      renderToStaticMarkup(createElement(SettlementOverlay, { snapshot: nonSettlement }))
    ).toBe('');

    const snap = makeSettlementSnapshot();

    for (const bg of ['dark', 'transparent', 'chroma'] as StageBgMode[]) {
      const html = renderToStaticMarkup(
        createElement(SettlementOverlay, {
          snapshot: snap,
          bg,
          onCinemaCue: () => {},
        })
      );

      // Core full-width safe-zone, celebration canvas, MVP spotlight, odometer totals, and winners wall
      expect(html).toContain('pl-[46px] pr-[46px]');
      expect(html).toContain('max-w-[988px]');
      expect(html).not.toContain('pr-[124px]');
      expect(html).not.toContain('标准场');
      expect(html).not.toContain('高能场');
      expect(html).toContain('买涨大胜');
      expect(html).toContain('data-settlement-celebration-canvas="true"');
      expect(html).toContain(`data-settlement-bg="${bg}"`);
      expect(html).toContain('🏆 本局积分大丰收');
      expect(html).toContain('👑 本局积分王者');
      expect(html).toContain('✨ 真实观众 · LIVE');
      expect(html).toContain('冲顶小天才');
      expect(html).toContain('+2,850 分');
      expect(html).toContain('终局能量');
      expect(html).toContain('112.4');
      expect(html).toContain('+12.4');
      expect(html).not.toContain('+285.0%');
      expect(html).not.toContain('±20%');
      expect(html).not.toContain('±10%');
      expect(html).toContain('总分 3,850');
      expect(html).toContain('🎉 满载而归榜 · 本局大丰收赢家墙');
      expect(html).toContain('data-winners-mode="EXTENDED"');
      expect(html).toContain('翻倍小能手');
      expect(html).toContain('+520分');
      expect(html).toContain('冲分小跟班');
      expect(html).toContain('+140分');
      // Douyin avatar safety: referrerPolicy="no-referrer" and NEVER crossOrigin
      expect(html).toContain('referrerPolicy="no-referrer"');
      expect(html).not.toContain('crossOrigin');

      // Strip HTML tags and verify 100% rendered text passes strict Douyin compliance guard
      const plainText = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      expect(containsForbiddenStageText(plainText)).toBe(false);
      expect(plainText.match(STAGE_FORBIDDEN_RE)).toBeNull();

      if (bg === 'chroma') {
        expect(html).toContain('bg-transparent');
        expect(html).toContain('bg-[#0d1426]');
        expect(html).not.toContain('backdrop-blur');
        expect(html).not.toContain('anim-shimmer');
        expect(html).not.toContain('anim-podium-glow');
        expect(html).not.toContain('anim-cta-pulse');
        expect(html).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      } else if (bg === 'transparent') {
        expect(html).toContain('bg-transparent');
        expect(html).not.toContain('backdrop-blur');
      } else {
        expect(html).toContain('backdrop-blur-md');
        expect(html).toContain('anim-shimmer');
      }
    }
  });

  it('handles zero traders, fallback winners wall, BEAR victory in chroma, and missing avatar gracefully in SSR', () => {
    // 1. Zero traders warm-up state
    const emptySnap = makeSettlementSnapshot({
      topTraders: [],
      bestSniper: undefined,
      rooftopKing: undefined,
      bullCampPnl: 0,
      bearCampPnl: 0,
      winningCamp: 'DRAW',
      specialAchievement: undefined,
    });
    const emptyHtml = renderToStaticMarkup(
      createElement(SettlementOverlay, { snapshot: emptySnap, bg: 'dark' })
    );
    expect(emptyHtml).toContain(SETTLEMENT_CINEMA_COPY.emptyPodiumTitle);
    expect(emptyHtml).toContain('data-winners-mode="EMPTY"');
    expect(emptyHtml).toContain(SETTLEMENT_CINEMA_COPY.winnersWallEmptyCta);
    expect(
      containsForbiddenStageText(emptyHtml.replace(/<[^>]+>/g, ' '))
    ).toBe(false);

    // 2. BEAR victory + <4 positive winners fallback + chroma safety + avatar fallback initials
    const bearSnap = makeSettlementSnapshot({
      winningCamp: 'BEAR',
      changePct: -0.092,
      closePrice: 90.8,
      bullCampPnl: -1800,
      bearCampPnl: 3100,
      specialAchievement: 'CEILING_TO_FLOOR',
      rooftopKing: undefined,
      topTraders: [
        makeEntry({
          rank: 1,
          userId: 'uid:bear1',
          nickname: '下压猎手',
          avatarUrl: undefined,
          roundPnl: 1200,
          roundRoi: 1.2,
          isBot: false,
        }),
        makeEntry({
          rank: 2,
          userId: 'uid:bear2',
          nickname: '顺势大侠',
          avatarUrl: undefined,
          roundPnl: 480,
          roundRoi: 0.48,
          isBot: true,
        }),
        makeEntry({
          rank: 3,
          userId: 'bot:bear3',
          nickname: '逆风守卫',
          avatarUrl: undefined,
          roundPnl: -120,
          roundRoi: -0.12,
          isBot: true,
        }),
      ],
    });
    for (const mode of ['dark', 'chroma'] as const) {
      const bearHtml = renderToStaticMarkup(
        createElement(SettlementOverlay, { snapshot: bearSnap, bg: mode })
      );
      expect(bearHtml).toContain('data-winners-mode="PODIUM_FALLBACK"');
      expect(bearHtml).toContain('买跌大胜');
      expect(bearHtml).toContain('下压猎手');
      expect(bearHtml).toContain('终局能量');
      expect(bearHtml).toContain('90.8');
      expect(bearHtml).toContain('-9.2');
      if (mode === 'chroma') {
        expect(bearHtml).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      } else {
        expect(bearHtml).toMatch(/#00d084|#2ef0a5|#34f5ae/i);
      }
      const bearPlain = bearHtml.replace(/<[^>]+>/g, ' ');
      expect(containsForbiddenStageText(bearPlain)).toBe(false);
      expect(bearPlain.match(STAGE_FORBIDDEN_RE)).toBeNull();
    }
  });
});
