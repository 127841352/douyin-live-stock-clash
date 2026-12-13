import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  STOCK_CATALOG,
  containsForbiddenStageText,
  type Candle,
  type GameStateSnapshot,
  type StageBgMode,
} from '@livestock/shared';
import {
  IDLE_ROUND_INTRO_VISIBILITY,
  KLINE_INTRO_PEAK_SCALE,
  MAX_KLINE_TICK_AUDIO_CUES,
  ROUND_INTRO_FRESH_START_WINDOW_MS,
  ROUND_INTRO_LABELS,
  ROUND_INTRO_MODULE_LABELS,
  ROUND_INTRO_STAGE_ORDER,
  ROUND_INTRO_TIMING,
  RoundIntroSequence,
  buildFrozenIntroPayload,
  computeRoundIntroTimeline,
  computeSlowToFastCandleTimes,
  createIntroAudioCueCursor,
  drawRoundIntroFrame,
  formatIntroTrackMeta,
  getModuleRevealStyle,
  getVisibilitySignature,
  prepareIntroCandles,
  selectKlineTickAudioIndices,
  shouldTriggerRoundIntro,
  stepIntroAudioCues,
  type IntroSpark,
  type RoundIntroAudioCue,
  type RoundIntroStageId,
  type RoundIntroTriggerTracker,
} from './RoundIntroSequence';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const STAGE_FORBIDDEN_RE =
  /(?:A股|港股|香港|美股|涨停|跌停|炸板|地天板|天地板|开户|销户|证券|券商|股票|股市|¥|元|万|亿|本金|资金|盈利|红包|多头红军|红军|绿军|天台|爆仓|平仓|杠杆|梭哈|庄家|散户|游资|私募|央行|韭菜|股神|筹码|狂刷|豪刷|1抖币|MA5|MA10|\bVOL\b|昨收|\b10x\b|\b5x\b|\b2x\b|🎰|主板|科创|交易员|卧槽|牛逼|核按钮|核爆|血战|暴力|空军|多军|股价|封板|收益率|启动金|现金|赌博|押注|下注|LiveStock|多空|多头|空头|做多|做空|看涨|看跌|拉升|砸盘|买力|卖力|买单|卖单|买卖|量能|放量|缩量|无量|均量|金叉|死叉|支撑|阻力|压力|颈线|头肩顶|双底|双顶|插针|推盘|盘手|盘面|盘口|盘王|反手|止损|开盘|收盘|开仓|清仓|满仓|涨跌|暴涨|暴跌|上涨|下跌|行情|大单|K\s*线|k\s*线|宏观|加息|降息|灰犀牛|黑天鹅|流动性|抄底|洗盘|破位|回踩|持仓|波段|±20%|±10%|Trend Clash Arena)/g;

const CHROMA_FORBIDDEN_GREEN_RE =
  /#(?:00d084|34f5ae|24e69b|2ef0a5|1ef0a3|5ef2b6|5eead4|6ee7b7|047857|064e3b|065f46|10b981|34d399|a7f3d0)|emerald-/i;

function buildSampleCandles(count: number, startPrice = 100): Candle[] {
  const out: Candle[] = [];
  let cursor = startPrice;
  for (let i = 0; i < count; i++) {
    const delta = i % 3 === 0 ? -0.45 : 0.62;
    const open = Number(cursor.toFixed(2));
    const close = Number((open + delta).toFixed(2));
    const high = Number((Math.max(open, close) + 0.35).toFixed(2));
    const low = Number((Math.min(open, close) - 0.3).toFixed(2));
    out.push({
      index: i,
      timestamp: 1_700_000_000_000 + i * 3_000,
      open,
      high,
      low,
      close,
      volume: 150 + i * 18,
      buyVolume: close >= open ? 110 : 40,
      sellVolume: close >= open ? 40 : 110,
    });
    cursor = close;
  }
  return out;
}

function buildMockSnapshot(
  overrides: Partial<GameStateSnapshot> = {}
): GameStateSnapshot {
  const baseStock = overrides.stock ?? STOCK_CATALOG[0];
  const stock = {
    ...baseStock,
    tagline: overrides.stock?.tagline ?? '全员集结冲刺！扣1上冲加速，扣2下压反击！',
  };
  const candles = overrides.candles ?? buildSampleCandles(16, 100);
  const fallbackActive: Candle = {
    index: 0,
    timestamp: 1_700_000_000_000,
    open: 100,
    high: 100.5,
    low: 99.6,
    close: 100.2,
    volume: 100,
    buyVolume: 60,
    sellVolume: 40,
  };
  const activeCandle = overrides.activeCandle ?? candles[candles.length - 1] ?? fallbackActive;
  const currentPrice = overrides.currentPrice ?? activeCandle.close;

  return {
    serverTime: 1_700_000_002_000,
    roundId: 7,
    roundStartedAt: 1_700_000_000_000,
    phase: 'PRE_OPEN',
    phaseLabel: '热身开局',
    phaseEndsAt: 1_700_000_015_000,
    phaseRemainingSec: 13,
    paused: false,
    requireFollowToTrade: false,
    stock,
    prevClose: 100,
    currentPrice,
    changeAmount: Number((currentPrice - 100).toFixed(2)),
    changePct: Number(((currentPrice - 100) / 100).toFixed(4)),
    highPrice: 104.5,
    lowPrice: 98.2,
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
    candles,
    activeCandle,
    activeEvents: [],
    pattern: {
      id: 'ASCENDING_TRIANGLE',
      name: '高能三角蓄势',
      category: 'BULLISH',
      stageLabel: '蓄力突破中',
      taComment: '低点稳步抬高，随时迎来方向选择！',
      supportPrice: 98.5,
      resistancePrice: 103.2,
      trendDirection: 'UPTREND',
      progress: 0.45,
      signalJustTriggered: false,
    },
    orderFlow: {
      windowBuyPower: 520,
      windowSellPower: 480,
      windowNetPower: 40,
      buyRatioPct: 52,
      sellRatioPct: 48,
      activeBuyers: 12,
      activeSellers: 11,
      activeBuyScore: 6000,
      activeSellScore: 5500,
      buyOrderCount10s: 5,
      sellOrderCount10s: 4,
      autonomousWeight: 0.6,
      crowdWeight: 0.4,
      lastAutonomousDeltaPct: 0.001,
      lastCrowdDeltaPct: 0.0005,
    },
    likeCannon: {
      bullLikes: 30,
      bearLikes: 20,
      targetLikes: 240,
      bullTriggerCount: 0,
      bearTriggerCount: 0,
    },
    hype: {
      current: 50,
      target: 240,
      totalLikesThisRound: 50,
      ralliesTriggered: 0,
    },
    sentiment: {
      bullCount: 12,
      bearCount: 11,
      cashCount: 5,
      rooftopCount: 0,
      bullNotional: 6000,
      bearNotional: 5500,
      bullPowerPct: 52,
    },
    traders: [],
    totalTraderCount: 28,
    leaderboard: [],
    tradeFeed: [],
    nextStockCandidates: [],
    settlement: null,
    roomStats: {
      onlineViewers: 420,
      totalLikes: 880,
      eventsPerSec: 3,
    },
    simulator: {
      enabled: true,
      intensity: 'LIVELY',
      targetBotCount: 65,
      sentimentBias: 0,
      giftFrequency: 'LOW',
      leverageAppetite: 0.5,
    },
    bridge: {
      state: 'DISCONNECTED',
      adapter: 'simulator',
      connectedBridges: 0,
      eventsReceived: 0,
      eventsPerSec: 0,
    },
    ...overrides,
  };
}

describe('computeSlowToFastCandleTimes', () => {
  it('is strictly monotonic AND strictly accelerating across typical candle counts', () => {
    for (const count of [6, 12, 16, 20, 32]) {
      const durationMs = ROUND_INTRO_TIMING.KLINE_DRAW_MS;
      const times = computeSlowToFastCandleTimes(count, durationMs);
      expect(times).toHaveLength(count);
      expect(times[0]).toBe(0);
      expect(times[count - 1]).toBe(durationMs);

      const intervals: number[] = [];
      for (let i = 1; i < times.length; i++) {
        const dt = times[i] - times[i - 1];
        expect(dt).toBeGreaterThan(0);
        intervals.push(dt);
      }

      // Every successive interval must be strictly shorter (slow start -> rapid-fire finish)
      for (let i = 1; i < intervals.length; i++) {
        expect(intervals[i]).toBeLessThan(intervals[i - 1]);
      }

      // Dramatic slow-to-fast ratio for 16+ candles
      if (count >= 16) {
        const firstDt = intervals[0];
        const lastDt = intervals[intervals.length - 1];
        expect(firstDt / lastDt).toBeGreaterThan(8);
        expect(firstDt).toBeGreaterThan(100);
        expect(lastDt).toBeLessThan(35);
      }
    }
  });

  it('handles edge cases (0, 1, 2, negative, non-finite) safely', () => {
    expect(computeSlowToFastCandleTimes(0, 1400)).toEqual([]);
    expect(computeSlowToFastCandleTimes(-5, 1400)).toEqual([]);
    expect(computeSlowToFastCandleTimes(Number.NaN, 1400)).toEqual([]);
    expect(computeSlowToFastCandleTimes(1, 1400)).toEqual([0]);
    expect(computeSlowToFastCandleTimes(2, 1400)).toEqual([0, 1400]);
    expect(computeSlowToFastCandleTimes(4, 0)).toEqual([0, 0, 0, 0]);
  });
});

describe('computeRoundIntroTimeline', () => {
  it('transitions cleanly through BLACKOUT -> KLINE_ZOOM_LOAD -> MODULES_REVEAL -> IDLE', () => {
    const count = 16;

    // Before start -> IDLE
    const pre = computeRoundIntroTimeline(-1, count);
    expect(pre.active).toBe(false);
    expect(pre.phase).toBe('IDLE');
    expect(pre.revealedModuleCount).toBe(5);

    // Phase 1: BLACKOUT (0..419ms)
    const b0 = computeRoundIntroTimeline(0, count);
    const bMid = computeRoundIntroTimeline(220, count);
    const bEnd = computeRoundIntroTimeline(419, count);
    expect(b0.active).toBe(true);
    expect(b0.phase).toBe('BLACKOUT');
    expect(bMid.phase).toBe('BLACKOUT');
    expect(bMid.backdropOpacity).toBeGreaterThan(0.9);
    expect(bEnd.phase).toBe('BLACKOUT');
    expect(bEnd.revealedCandleCount).toBe(0);
    expect(bEnd.revealedModuleCount).toBe(0);

    // Phase 2: KLINE_ZOOM_LOAD (420..1879ms)
    const kStart = computeRoundIntroTimeline(420, count);
    const kEarly = computeRoundIntroTimeline(700, count);
    const kLate = computeRoundIntroTimeline(1700, count);
    const kDone = computeRoundIntroTimeline(1850, count);
    expect(kStart.phase).toBe('KLINE_ZOOM_LOAD');
    expect(kStart.revealedCandleCount).toBe(1);
    expect(kEarly.revealedCandleCount).toBeGreaterThan(1);
    expect(kEarly.revealedCandleCount).toBeLessThan(count);
    expect(kEarly.klineZoomScale).toBeCloseTo(KLINE_INTRO_PEAK_SCALE, 2);
    expect(kLate.revealedCandleCount).toBeGreaterThan(kEarly.revealedCandleCount);
    expect(kLate.loadProgress).toBeGreaterThan(kEarly.loadProgress);
    expect(kDone.phase).toBe('KLINE_ZOOM_LOAD');
    expect(kDone.revealedCandleCount).toBe(count);
    expect(kDone.loadProgress).toBe(1);
    expect(kDone.revealedModuleCount).toBe(0);

    // Phase 3: MODULES_REVEAL (1880..3099ms) — exact 155ms sequential unlock order
    const unlockTimestamps: Array<[number, RoundIntroStageId[]]> = [
      [1880, ['TOP_RULES']],
      [2035, ['TOP_RULES', 'HEADER_NEWS']],
      [2190, ['TOP_RULES', 'HEADER_NEWS', 'POWER_PODIUM']],
      [2345, ['TOP_RULES', 'HEADER_NEWS', 'POWER_PODIUM', 'ARENA_FLOOR']],
      [2500, ['TOP_RULES', 'HEADER_NEWS', 'POWER_PODIUM', 'ARENA_FLOOR', 'BOTTOM_CMD']],
    ];

    for (const [ts, expectedUnlocked] of unlockTimestamps) {
      const s = computeRoundIntroTimeline(ts, count);
      expect(s.active).toBe(true);
      expect(s.phase).toBe('MODULES_REVEAL');
      expect(s.revealedModuleCount).toBe(expectedUnlocked.length);
      for (const id of ROUND_INTRO_STAGE_ORDER) {
        expect(s.revealedModules[id]).toBe(expectedUnlocked.includes(id));
      }
    }

    // Lock-in shockwave & zoom dock back to 1.0
    const midDock = computeRoundIntroTimeline(2060, count);
    expect(midDock.lockShockwaveProgress).toBeGreaterThan(0);
    expect(midDock.lockShockwaveProgress).toBeLessThan(1);
    expect(midDock.klineZoomScale).toBeLessThan(KLINE_INTRO_PEAK_SCALE);
    expect(midDock.klineZoomScale).toBeGreaterThan(1);
    expect(midDock.backdropOpacity).toBeLessThan(0.96);

    // Final 420ms ready flash (2680..3099ms)
    const beforeFlash = computeRoundIntroTimeline(2679, count);
    const atFlash = computeRoundIntroTimeline(2680, count);
    const midFlash = computeRoundIntroTimeline(2860, count);
    expect(beforeFlash.readyFlashVisible).toBe(false);
    expect(atFlash.readyFlashVisible).toBe(true);
    expect(midFlash.readyFlashVisible).toBe(true);
    expect(midFlash.readyFlashOpacity).toBeGreaterThan(0.9);
    expect(midFlash.backdropOpacity).toBe(0);

    // Completion at 3100ms -> IDLE
    const idle = computeRoundIntroTimeline(ROUND_INTRO_TIMING.TOTAL_DURATION_MS, count);
    expect(idle.active).toBe(false);
    expect(idle.phase).toBe('IDLE');
    expect(idle.backdropOpacity).toBe(0);
    expect(idle.readyFlashVisible).toBe(false);
    expect(idle.revealedModuleCount).toBe(5);
    for (const id of ROUND_INTRO_STAGE_ORDER) {
      expect(idle.revealedModules[id]).toBe(true);
    }
  });

  it('produces at most 8 discrete visibility signatures across the entire 3.1s timeline (zero 60Hz spam)', () => {
    const seen = new Set<string>();
    for (let ms = 0; ms <= 3200; ms += 16) {
      const state = computeRoundIntroTimeline(ms, 16);
      seen.add(getVisibilitySignature(state.visibility));
    }
    // 1 BLACKOUT + 1 KLINE_ZOOM_LOAD + 5 MODULES_REVEAL bitmasks + 1 IDLE = 8
    expect(seen.size).toBe(8);
  });
});

describe('shouldTriggerRoundIntro', () => {
  it('triggers on fresh initial mount (PRE_OPEN, OPENING, or roundStartedAt within 8s)', () => {
    const preOpen = shouldTriggerRoundIntro(
      {
        roundId: 1,
        phase: 'PRE_OPEN',
        serverTime: 50_000,
        roundStartedAt: 40_000,
        stock: { code: '#01' },
      },
      null,
      0
    );
    expect(preOpen.trigger).toBe(true);
    expect(preOpen.reason).toBe('FRESH_MOUNT');

    const openingAlias = shouldTriggerRoundIntro(
      {
        roundId: 1,
        phase: 'OPENING',
        serverTime: 50_000,
        roundStartedAt: 49_000,
        stock: { code: '#01' },
      },
      null,
      0
    );
    expect(openingAlias.trigger).toBe(true);
    expect(openingAlias.reason).toBe('FRESH_MOUNT');

    const freshMorning = shouldTriggerRoundIntro(
      {
        roundId: 2,
        phase: 'MORNING_SESSION',
        serverTime: 100_000,
        roundStartedAt: 100_000 - (ROUND_INTRO_FRESH_START_WINDOW_MS - 500),
        stock: { code: '#02' },
      },
      null,
      0
    );
    expect(freshMorning.trigger).toBe(true);
    expect(freshMorning.reason).toBe('FRESH_MOUNT');
  });

  it('skips mid-round viewer reconnects and settlement mounts', () => {
    const midRound = shouldTriggerRoundIntro(
      {
        roundId: 5,
        phase: 'MORNING_SESSION',
        serverTime: 600_000,
        roundStartedAt: 600_000 - 120_000,
        stock: { code: '#03' },
      },
      null,
      0
    );
    expect(midRound.trigger).toBe(false);
    expect(midRound.reason).toBe('NONE');

    const midRoundNoTimestamp = shouldTriggerRoundIntro(
      {
        roundId: 5,
        phase: 'MIDDAY_EVENT',
        serverTime: 600_000,
        stock: { code: '#03' },
      },
      null,
      0
    );
    expect(midRoundNoTimestamp.trigger).toBe(false);

    const settlementMount = shouldTriggerRoundIntro(
      {
        roundId: 5,
        phase: 'SETTLEMENT',
        serverTime: 600_000,
        roundStartedAt: 599_000,
        stock: { code: '#03' },
      },
      null,
      0
    );
    expect(settlementMount.trigger).toBe(false);
  });

  it('triggers on roundId change, stock.code change, and manual replayNonce bump', () => {
    const tracker: RoundIntroTriggerTracker = {
      roundId: 4,
      stockCode: '#01',
      phase: 'MORNING_SESSION',
      replayNonce: 0,
    };

    // Same round & stock -> no trigger
    const steady = shouldTriggerRoundIntro(
      {
        roundId: 4,
        phase: 'MIDDAY_EVENT',
        serverTime: 900_000,
        roundStartedAt: 100_000,
        stock: { code: '#01' },
      },
      tracker,
      0
    );
    expect(steady.trigger).toBe(false);

    // Next round (settlement -> new round or host clicks Next Round)
    const nextRound = shouldTriggerRoundIntro(
      {
        roundId: 5,
        phase: 'PRE_OPEN',
        serverTime: 920_000,
        roundStartedAt: 920_000,
        stock: { code: '#02' },
      },
      tracker,
      0
    );
    expect(nextRound.trigger).toBe(true);
    expect(nextRound.reason).toBe('ROUND_CHANGE');

    // Host switches track inside same roundId
    const stockSwap = shouldTriggerRoundIntro(
      {
        roundId: 4,
        phase: 'MORNING_SESSION',
        serverTime: 920_000,
        roundStartedAt: 100_000,
        stock: { code: '#08' },
      },
      tracker,
      0
    );
    expect(stockSwap.trigger).toBe(true);
    expect(stockSwap.reason).toBe('STOCK_CHANGE');

    // Manual Host Console 1-click replay mid-round
    const replay = shouldTriggerRoundIntro(
      {
        roundId: 4,
        phase: 'CLOSING_BELL',
        serverTime: 950_000,
        roundStartedAt: 100_000,
        stock: { code: '#01' },
      },
      tracker,
      1
    );
    expect(replay.trigger).toBe(true);
    expect(replay.reason).toBe('REPLAY');

    // Staying at replayNonce=1 does NOT re-trigger
    const afterReplay = shouldTriggerRoundIntro(
      {
        roundId: 4,
        phase: 'CLOSING_BELL',
        serverTime: 951_000,
        roundStartedAt: 100_000,
        stock: { code: '#01' },
      },
      replay.nextTracker,
      1
    );
    expect(afterReplay.trigger).toBe(false);
  });
});

describe('getModuleRevealStyle', () => {
  it('returns an empty object when idle for zero compositor overhead', () => {
    for (const id of ROUND_INTRO_STAGE_ORDER) {
      expect(getModuleRevealStyle(IDLE_ROUND_INTRO_VISIBILITY, id)).toEqual({});
    }
  });

  it('returns hidden pre-reveal transform and crisp unlocked reveal styles while active', () => {
    const midReveal = computeRoundIntroTimeline(2035, 16).visibility;

    // TOP_RULES and HEADER_NEWS are unlocked at 2035ms
    const topStyle = getModuleRevealStyle(midReveal, 'TOP_RULES');
    expect(topStyle.opacity).toBe(1);
    expect(topStyle.transform).toBe('translateY(0) scale(1)');
    expect(topStyle.transition).toContain('cubic-bezier(0.16, 1, 0.3, 1)');
    expect(topStyle.pointerEvents).toBeUndefined();

    // POWER_PODIUM, ARENA_FLOOR, BOTTOM_CMD are still hidden at 2035ms
    const floorStyle = getModuleRevealStyle(midReveal, 'ARENA_FLOOR');
    expect(floorStyle.opacity).toBe(0);
    expect(floorStyle.transform).toBe('translateY(18px) scale(0.97)');
    expect(floorStyle.pointerEvents).toBe('none');
    expect(floorStyle.transition).toContain('280ms');
  });
});

describe('Audio Cue Sampling & Chronological Dispatch', () => {
  it('samples every candle up to 20 and evenly caps at 20 when longer', () => {
    expect(selectKlineTickAudioIndices(16)).toEqual(
      Array.from({ length: 16 }, (_, i) => i)
    );
    expect(selectKlineTickAudioIndices(20)).toHaveLength(20);

    const sampled = selectKlineTickAudioIndices(72);
    expect(sampled).toHaveLength(MAX_KLINE_TICK_AUDIO_CUES);
    expect(sampled[0]).toBe(0);
    expect(sampled[sampled.length - 1]).toBe(71);
    for (let i = 1; i < sampled.length; i++) {
      expect(sampled[i]).toBeGreaterThan(sampled[i - 1]);
    }
  });

  it('dispatches BLACKOUT_IGNITE -> KLINE_TICKs -> KLINE_LOCKED -> 5 MODULE_UNLOCKs -> ARENA_READY in order', () => {
    const candles = buildSampleCandles(28, 100);
    const tickIndices = selectKlineTickAudioIndices(candles.length);
    const cursor = createIntroAudioCueCursor();
    const emitted: RoundIntroAudioCue[] = [];

    for (let ms = 0; ms <= 3150; ms += 16) {
      const state = computeRoundIntroTimeline(ms, candles.length);
      emitted.push(...stepIntroAudioCues(cursor, state, candles, tickIndices));
    }

    expect(emitted[0]).toEqual({ kind: 'BLACKOUT_IGNITE' });
    expect(emitted.filter((c) => c.kind === 'BLACKOUT_IGNITE')).toHaveLength(1);
    expect(emitted.filter((c) => c.kind === 'KLINE_LOCKED')).toHaveLength(1);
    expect(emitted.filter((c) => c.kind === 'ARENA_READY')).toHaveLength(1);

    const ticks = emitted.filter(
      (c): c is Extract<RoundIntroAudioCue, { kind: 'KLINE_TICK' }> => c.kind === 'KLINE_TICK'
    );
    expect(ticks.length).toBeGreaterThanOrEqual(15);
    expect(ticks.length).toBeLessThanOrEqual(MAX_KLINE_TICK_AUDIO_CUES);
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i].index).toBeGreaterThan(ticks[i - 1].index);
      expect(ticks[i].progress).toBeGreaterThan(ticks[i - 1].progress);
    }

    const moduleCues = emitted.filter(
      (c): c is Extract<RoundIntroAudioCue, { kind: 'MODULE_UNLOCK' }> =>
        c.kind === 'MODULE_UNLOCK'
    );
    expect(moduleCues.map((c) => c.module)).toEqual([...ROUND_INTRO_STAGE_ORDER]);
    expect(moduleCues.map((c) => c.stepIndex)).toEqual([0, 1, 2, 3, 4]);

    const lockedPos = emitted.findIndex((c) => c.kind === 'KLINE_LOCKED');
    const firstModPos = emitted.findIndex((c) => c.kind === 'MODULE_UNLOCK');
    const readyPos = emitted.findIndex((c) => c.kind === 'ARENA_READY');
    expect(lockedPos).toBeGreaterThan(0);
    expect(firstModPos).toBeGreaterThan(lockedPos);
    expect(readyPos).toBeGreaterThan(firstModPos);
  });
});

describe('Green-Label Compliance & SSR Render Safety', () => {
  it('passes STAGE_FORBIDDEN_RE, containsForbiddenStageText, and classic Red-Green / chroma-safe palette checks on all exported labels, track metadata, and source file', () => {
    for (const [key, value] of Object.entries(ROUND_INTRO_LABELS)) {
      expect(containsForbiddenStageText(value), `ROUND_INTRO_LABELS.${key}`).toBe(false);
      expect(value.match(STAGE_FORBIDDEN_RE), `ROUND_INTRO_LABELS.${key}`).toBeNull();
    }
    for (const [key, value] of Object.entries(ROUND_INTRO_MODULE_LABELS)) {
      expect(containsForbiddenStageText(value), `ROUND_INTRO_MODULE_LABELS.${key}`).toBe(false);
      expect(value.match(STAGE_FORBIDDEN_RE), `ROUND_INTRO_MODULE_LABELS.${key}`).toBeNull();
    }

    for (const stock of STOCK_CATALOG) {
      const meta = formatIntroTrackMeta(stock);
      expect(meta.displayName.length).toBeGreaterThan(0);
      expect(containsForbiddenStageText(meta.displayName)).toBe(false);
      expect(containsForbiddenStageText(meta.code)).toBe(false);
      expect(containsForbiddenStageText(meta.sector)).toBe(false);
      expect(containsForbiddenStageText(meta.bandLabel)).toBe(false);
      expect(meta.bandLabel.match(STAGE_FORBIDDEN_RE)).toBeNull();
      expect(['高能场', '标准场']).toContain(meta.bandLabel);
      expect(containsForbiddenStageText(meta.tagline)).toBe(false);
    }

    // Source-level compliance audit matching stageCompliance.test.ts
    const sourcePath = path.join(__dirname, 'RoundIntroSequence.tsx');
    const source = fs.readFileSync(sourcePath, 'utf8');
    // Classic Red-Green candlestick preview restored (with chroma-safe cyan fallback)
    expect(source).toContain('#00D084');
    expect(source).toContain('#06B6D4');
    const lines = source.split('\n');
    const lineViolations: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const cleaned = lines[i].replace(/@livestock\/shared/g, '');
      const matches = cleaned.match(STAGE_FORBIDDEN_RE);
      if (matches) {
        lineViolations.push(`line ${i + 1}: [${matches.join(', ')}]`);
      }
    }
    expect(lineViolations).toEqual([]);

    const literalRe = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
    let m: RegExpExecArray | null;
    while ((m = literalRe.exec(source)) !== null) {
      const str = m[2];
      if (!/[\u4e00-\u9fa5]|±\d+%/i.test(str)) continue;
      expect(containsForbiddenStageText(str), `literal "${str}"`).toBe(false);
      expect(str.match(STAGE_FORBIDDEN_RE), `literal P0 "${str}"`).toBeNull();
    }
  });

  it('synthesizes clean opening candles if a snapshot arrives empty', () => {
    const snap = buildMockSnapshot({ candles: [] });
    const prepared = prepareIntroCandles({
      candles: [],
      activeCandle: snap.activeCandle,
      prevClose: 100,
      stock: snap.stock,
    });
    expect(prepared.length).toBe(16);
    for (const c of prepared) {
      expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
      expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
    }
  });

  it('renders safely via SSR renderToStaticMarkup across dark, transparent, and chroma modes', () => {
    const snap = buildMockSnapshot();
    const modes: readonly StageBgMode[] = ['dark', 'transparent', 'chroma'];
    const previewPoints: Array<[number, string]> = [
      [200, 'BLACKOUT'],
      [1050, 'KLINE_ZOOM_LOAD'],
      [2200, 'MODULES_REVEAL'],
      [2850, 'MODULES_REVEAL'],
    ];

    for (const bg of modes) {
      // Idle default render produces empty markup
      const idleHtml = renderToStaticMarkup(
        createElement(RoundIntroSequence, { snapshot: snap, bg })
      );
      expect(idleHtml).toBe('');

      for (const [elapsedMs, expectedPhase] of previewPoints) {
        const html = renderToStaticMarkup(
          createElement(RoundIntroSequence, {
            snapshot: snap,
            bg,
            previewElapsedMs: elapsedMs,
          })
        );
        expect(html.length).toBeGreaterThan(100);
        expect(html).toContain(`data-round-intro-phase="${expectedPhase}"`);
        expect(html).toContain(`data-round-intro-bg="${bg}"`);
        expect(containsForbiddenStageText(html)).toBe(false);
        expect(html.replace(/<[^>]+>/g, ' ').match(STAGE_FORBIDDEN_RE)).toBeNull();

        if (elapsedMs === 2850) {
          expect(html).toContain(ROUND_INTRO_LABELS.readyFlashHeadline);
        }
        if (bg === 'chroma') {
          expect(html).toContain('bg-[#070B16]');
          expect(html).not.toContain('backdrop-blur');
          expect(html).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
        }
      }
    }
  });

  it('draws Canvas2D frames cleanly with finite coordinates, compliant canvas text, and chroma safety', () => {
    const snap = buildMockSnapshot();
    const payload = buildFrozenIntroPayload(snap);
    const sampleSparks: IntroSpark[] = [
      { x: 540, y: 820, vx: 90, vy: -120, life: 0.08, maxLife: 0.35, radius: 3, color: '#FFD166' },
    ];

    const createMockCtx = () => {
      const drawnTexts: string[] = [];
      const fullScreenFills: Array<{ style: unknown; w: number; h: number }> = [];
      let nonFiniteArgs = 0;
      let maxShadowBlur = 0;

      const checkNums = (...nums: number[]) => {
        for (const n of nums) {
          if (!Number.isFinite(n)) nonFiniteArgs += 1;
        }
      };

      const gradientStub = {
        addColorStop: (offset: number) => checkNums(offset),
      };

      const ctx = {
        fillStyle: '' as unknown,
        strokeStyle: '' as unknown,
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        globalAlpha: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        _shadowBlur: 0,
        get shadowBlur() {
          return this._shadowBlur;
        },
        set shadowBlur(v: number) {
          this._shadowBlur = v;
          if (v > maxShadowBlur) maxShadowBlur = v;
        },
        save: () => {},
        restore: () => {},
        clip: () => {},
        beginPath: () => {},
        closePath: () => {},
        setLineDash: () => {},
        translate: (x: number, y: number) => checkNums(x, y),
        scale: (x: number, y: number) => checkNums(x, y),
        clearRect: (x: number, y: number, w: number, h: number) => checkNums(x, y, w, h),
        fillRect: (x: number, y: number, w: number, h: number) => {
          checkNums(x, y, w, h);
          if (w >= 1000 && h >= 1800) {
            fullScreenFills.push({ style: ctx.fillStyle, w, h });
          }
        },
        moveTo: (x: number, y: number) => checkNums(x, y),
        lineTo: (x: number, y: number) => checkNums(x, y),
        arcTo: (x1: number, y1: number, x2: number, y2: number, r: number) =>
          checkNums(x1, y1, x2, y2, r),
        quadraticCurveTo: (cx: number, cy: number, x: number, y: number) =>
          checkNums(cx, cy, x, y),
        arc: (x: number, y: number, r: number, s: number, e: number) => checkNums(x, y, r, s, e),
        ellipse: (x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) =>
          checkNums(x, y, rx, ry, rot, s, e),
        fill: () => {},
        stroke: () => {},
        drawImage: (_img: unknown, x: number, y: number, w: number, h: number) =>
          checkNums(x, y, w, h),
        fillText: (text: string, x: number, y: number) => {
          checkNums(x, y);
          drawnTexts.push(text);
        },
        createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
          checkNums(x0, y0, x1, y1);
          return gradientStub;
        },
        createRadialGradient: (
          x0: number,
          y0: number,
          r0: number,
          x1: number,
          y1: number,
          r1: number
        ) => {
          checkNums(x0, y0, r0, x1, y1, r1);
          return gradientStub;
        },
      };

      return {
        ctx: ctx as unknown as CanvasRenderingContext2D,
        getStats: () => ({ drawnTexts, fullScreenFills, nonFiniteArgs, maxShadowBlur }),
      };
    };

    for (const bg of ['dark', 'transparent', 'chroma'] as const) {
      const mock = createMockCtx();
      for (const ms of [0, 200, 420, 950, 1650, 1850, 1920, 2100, 2400, 2850, 3100]) {
        const state = computeRoundIntroTimeline(ms, payload.candles.length);
        drawRoundIntroFrame(mock.ctx, payload, state, bg, sampleSparks);
      }
      const stats = mock.getStats();
      expect(stats.nonFiniteArgs).toBe(0);
      expect(stats.maxShadowBlur).toBe(0);
      expect(stats.drawnTexts.length).toBeGreaterThan(0);
      for (const txt of stats.drawnTexts) {
        expect(containsForbiddenStageText(txt), `canvas text "${txt}"`).toBe(false);
      }
      if (bg === 'chroma') {
        // Chroma mode must NEVER paint a full-screen dark scrim over #00FF00!
        expect(stats.fullScreenFills).toHaveLength(0);
      } else {
        expect(stats.fullScreenFills.length).toBeGreaterThan(0);
      }
    }
  });
});
