import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  containsForbiddenStageText,
  type Candle,
  type OrderFlowTelemetry,
} from '@livestock/shared';
import {
  AMBIENT_STREAK_POOL_SIZE,
  FORCE_FIELD_PROXIMITY_PCT,
  GIANT_CANDLE_COOLDOWN_MS,
  GIFT_KLINE_DURATION_MS,
  GIFT_STAMP_DURATION_MS,
  MAX_CROSSOVER_BURSTS,
  MAX_EXTRAS_SPARKS,
  MAX_FORCE_FIELD_SPARKS,
  MAX_GIFT_SPECTACLES,
  MAX_GIFT_STAMP_CHARS,
  MAX_PINBAR_SHATTER_SHARDS,
  MAX_RECORD_BREAKS,
  MAX_SONIC_BOOMS,
  MAX_WIPEOUT_STORMS,
  PINBAR_GLASS_MAX_SHARDS,
  PINBAR_GLASS_MIN_SHARDS,
  PINBAR_SHATTER_DURATION_MS,
  PINBAR_ZOOM_COOLDOWN_MS,
  PINBAR_ZOOM_HOLD_MS,
  PINBAR_ZOOM_IN_MS,
  PINBAR_ZOOM_PEAK_SCALE,
  PINBAR_ZOOM_TOTAL_MS,
  RECORD_BREAK_COOLDOWN_MS,
  buildPinbarGlassShards,
  buildPinbarSpiderwebCracks,
  computeAmbientFlowTarget,
  computeElectronAngularSpeed,
  computeGiantCandleThresholdPct,
  computePinbarCameraTransform,
  computePinbarZoomCurve,
  createKlineExtrasState,
  createPinbarBulletTimeState,
  detectCandleStreak,
  detectForceFieldContacts,
  detectTrendCrossovers,
  drawKlineExtrasBackdrop,
  drawKlineExtrasForeground,
  drawPinbarBulletTimeOverlay,
  evaluateGiantCandle,
  formatGiftCandleStampLabel,
  formatStreakBadgeText,
  formatWipeoutStormBadge,
  getRecordBreakVisualSpec,
  pushGiftKlineSpectacle,
  pushWipeoutKlineStorm,
  resetKlineExtrasState,
  resetPinbarBulletTimeState,
  resolveGiftKlineTier,
  stepKlineExtras,
  stepPinbarBulletTimeState,
  triggerPinbarBulletTimeShatter,
  updateCrossoverBursts,
  updateGiantCandleSonicBoom,
  updateSessionRecordBreak,
} from './klineVfxExtras';
import {
  ChuuniCutInView,
  CHUUNI_SWORD_POST_MAJOR_QUIET_MS,
  applyChuuniCutInTrigger,
  createInitialChuuniThrottleState,
  resolveKLineVfxChuuniCutIn,
  resolveStageEffectChuuniCutIn,
} from './components/FullScreenChuuniOverlay';
import {
  NEEDLE_EXTEND_SHADOW_PCT,
  getTrendChipStyle,
  resolveActiveNeedleStabDirection,
  stepActiveNeedleWick,
} from './KLineCanvas';
import {
  createEventSpectacle,
  drawEventSpectacleBackdrop,
  drawEventSpectacleForeground,
} from './klineEventVfx';
import {
  computeGiftDonorScore,
  isGiftDonorTrader,
  resolveGiftDonorTier,
} from './TradingFloorCanvas';

function makeCandle(
  index: number,
  open: number,
  close: number,
  high = Math.max(open, close) + 0.3,
  low = Math.min(open, close) - 0.3
): Candle {
  return {
    index,
    timestamp: 10_000 + index * 1000,
    open,
    high,
    low,
    close,
    volume: 400,
    buyVolume: close >= open ? 260 : 140,
    sellVolume: close >= open ? 140 : 260,
  };
}

function makeOrderFlow(overrides: Partial<OrderFlowTelemetry> = {}): OrderFlowTelemetry {
  return {
    windowBuyPower: 1200,
    windowSellPower: 800,
    windowNetPower: 400,
    buyRatioPct: 60,
    sellRatioPct: 40,
    activeBuyers: 12,
    activeSellers: 8,
    activeBuyScore: 12_000,
    activeSellScore: 8_000,
    buyOrderCount10s: 8,
    sellOrderCount10s: 4,
    autonomousWeight: 0.6,
    crowdWeight: 0.4,
    lastAutonomousDeltaPct: 0.002,
    lastCrowdDeltaPct: 0.001,
    ...overrides,
  };
}

describe('K-Line VFX Extras Engine', () => {
  it('detects 3+ consecutive bullish and bearish streaks at right edge and formats compliant badges', () => {
    // Fewer than 3 -> null
    expect(
      detectCandleStreak([makeCandle(1, 100, 101), makeCandle(2, 101, 102)])
    ).toBeNull();

    // Flat candles never trigger false streaks
    expect(
      detectCandleStreak([
        makeCandle(1, 100, 100),
        makeCandle(2, 100, 100),
        makeCandle(3, 100, 100),
      ])
    ).toBeNull();

    // Active 3-bull streak after a bear candle
    const bull3 = detectCandleStreak([
      makeCandle(1, 102, 100),
      makeCandle(2, 100, 101, 101.4, 99.8),
      makeCandle(3, 101, 102.5, 103.0, 100.7),
      makeCandle(4, 102.5, 104, 104.6, 102.1),
    ]);
    expect(bull3).not.toBeNull();
    expect(bull3!.direction).toBe('BULL');
    expect(bull3!.count).toBe(3);
    expect(bull3!.startIdx).toBe(1);
    expect(bull3!.endIdx).toBe(3);
    expect(bull3!.peakHigh).toBe(104.6);
    expect(bull3!.badgeText).toBe('🔥 上冲3连击!');
    expect(containsForbiddenStageText(bull3!.badgeText)).toBe(false);

    // Active 5-bull streak escalates copy cleanly
    const bull5 = detectCandleStreak([
      makeCandle(1, 100, 101),
      makeCandle(2, 101, 102),
      makeCandle(3, 102, 103),
      makeCandle(4, 103, 104),
      makeCandle(5, 104, 105),
    ]);
    expect(bull5?.badgeText).toBe('🔥 上冲5连击起飞!');
    expect(containsForbiddenStageText(bull5!.badgeText)).toBe(false);

    // Active 3-bear and 5-bear streaks
    const bear3 = detectCandleStreak([
      makeCandle(1, 100, 102),
      makeCandle(2, 102, 101),
      makeCandle(3, 101, 100),
      makeCandle(4, 100, 98.5),
    ]);
    expect(bear3?.direction).toBe('BEAR');
    expect(bear3?.count).toBe(3);
    expect(bear3?.badgeText).toBe('⚡ 下压3连压!');
    expect(containsForbiddenStageText(bear3!.badgeText)).toBe(false);

    expect(formatStreakBadgeText('BEAR', 5)).toBe('⚡ 下压5连压突袭!');
    expect(containsForbiddenStageText(formatStreakBadgeText('BEAR', 5))).toBe(false);
  });

  it('detects Golden Cross and Death Cross at exact interpolated coordinates and fires fresh bursts', () => {
    const candles = [
      makeCandle(10, 100, 100.2),
      makeCandle(11, 100.2, 100.6),
      makeCandle(12, 100.6, 101.2),
      makeCandle(13, 101.2, 100.8),
      makeCandle(14, 100.8, 99.6),
    ];
    // Fast crosses ABOVE slow halfway between index 1 and 2, then BELOW between index 3 and 4
    const fast = [99.0, 99.5, 101.5, 101.2, 99.2];
    const slow = [100.0, 100.5, 100.5, 100.7, 100.2];

    const crosses = detectTrendCrossovers(candles, fast, slow);
    expect(crosses).toHaveLength(2);

    expect(crosses[0].kind).toBe('GOLDEN');
    expect(crosses[0].candleIndex).toBe(12);
    expect(crosses[0].visibleFloatIdx).toBeCloseTo(1.5, 4);
    expect(crosses[0].price).toBeCloseTo(100.5, 4);

    expect(crosses[1].kind).toBe('DEATH');
    expect(crosses[1].candleIndex).toBe(14);
    expect(crosses[1].visibleFloatIdx).toBeCloseTo(3.3333, 3);

    // State seeding ignores historical crossovers, then fires fresh burst on newly appearing crossover
    const state = createKlineExtrasState();
    expect(updateCrossoverBursts(state, [crosses[0]], 12, 1000)).toBeNull();
    expect(state.crossoverBursts).toHaveLength(0);

    const burst = updateCrossoverBursts(state, crosses, 14, 2500);
    expect(burst).not.toBeNull();
    expect(burst!.kind).toBe('DEATH');
    expect(state.crossoverBursts).toHaveLength(1);

    // Repeating same crossover key does not double-fire
    expect(updateCrossoverBursts(state, crosses, 14, 2600)).toBeNull();
  });

  it('detects force-field proximity within 0.38% across Support, Resistance, and Neckline', () => {
    const contacts = detectForceFieldContacts({
      currentPrice: 101.4,
      resistancePrice: 101.6, // ~0.197% away (within 0.38%)
      necklinePrice: 101.5, // ~0.098% away (closest!)
      supportPrice: 98.5, // ~2.9% away (far)
    });

    expect(contacts).toHaveLength(2);
    expect(contacts[0].kind).toBe('NECKLINE');
    expect(contacts[0].approachFrom).toBe('BELOW');
    expect(contacts[0].intensity).toBeGreaterThan(contacts[1].intensity);
    expect(contacts[1].kind).toBe('RESISTANCE');
    expect(contacts[1].relDist).toBeLessThanOrEqual(FORCE_FIELD_PROXIMITY_PCT);

    // Approaching support from above within threshold
    const supContacts = detectForceFieldContacts({
      currentPrice: 98.7,
      supportPrice: 98.5, // ~0.203% away
      resistancePrice: 105,
    });
    expect(supContacts).toHaveLength(1);
    expect(supContacts[0].kind).toBe('SUPPORT');
    expect(supContacts[0].approachFrom).toBe('ABOVE');

    // Out of range returns empty
    expect(
      detectForceFieldContacts({
        currentPrice: 100.0,
        supportPrice: 98.0,
        resistancePrice: 102.0,
        necklinePrice: 101.0,
      })
    ).toEqual([]);
  });

  it('enforces Giant Wave thresholds (standard 0.1 -> 1.5%, high-energy 0.2 -> 2.8%), 3s cooldown, and caps', () => {
    expect(computeGiantCandleThresholdPct(0.1)).toBe(0.015);
    expect(computeGiantCandleThresholdPct(0.2)).toBe(0.028);

    // 1.6% body triggers on standard arena (0.1) but NOT on high-energy arena (0.2)
    const bar16 = makeCandle(10, 100, 101.6);
    expect(evaluateGiantCandle(bar16, 0.1, 100).isGiant).toBe(true);
    expect(evaluateGiantCandle(bar16, 0.2, 100).isGiant).toBe(false);

    // 3.0% body triggers on high-energy arena (0.2)
    const bar30 = makeCandle(11, 100, 97.0);
    const eval30 = evaluateGiantCandle(bar30, 0.2, 100);
    expect(eval30.isGiant).toBe(true);
    expect(eval30.isBull).toBe(false);

    const state = createKlineExtrasState();
    const b1 = updateGiantCandleSonicBoom(state, {
      activeCandle: makeCandle(20, 100, 102.0),
      limitPct: 0.1,
      prevClose: 100,
      now: 1000,
      paused: false,
    });
    expect(b1).not.toBeNull();

    // Blocked inside 3s cooldown even on a new giant candle
    const bBlocked = updateGiantCandleSonicBoom(state, {
      activeCandle: makeCandle(21, 102, 104.2),
      limitPct: 0.1,
      prevClose: 100,
      now: 1000 + GIANT_CANDLE_COOLDOWN_MS - 500,
      paused: false,
    });
    expect(bBlocked).toBeNull();

    // Fires again once cooldown expires, and respects MAX_SONIC_BOOMS cap
    for (let k = 0; k < MAX_SONIC_BOOMS + 3; k++) {
      updateGiantCandleSonicBoom(state, {
        activeCandle: makeCandle(30 + k, 100, 102.5),
        limitPct: 0.1,
        prevClose: 100,
        now: 10_000 + k * (GIANT_CANDLE_COOLDOWN_MS + 200),
        paused: false,
      });
    }
    expect(state.sonicBooms.length).toBeLessThanOrEqual(MAX_SONIC_BOOMS);
  });

  it('tracks session New-High / New-Low after warmup with 8s cooldown and compliant labels', () => {
    const state = createKlineExtrasState();
    const warmupCandles = [
      makeCandle(1, 100, 100.5, 100.8, 99.6),
      makeCandle(2, 100.5, 101.0, 101.2, 100.2),
      makeCandle(3, 101.0, 100.4, 101.1, 99.8),
      makeCandle(4, 100.4, 100.9, 101.0, 99.9),
      makeCandle(5, 100.9, 100.7, 101.1, 100.1),
      makeCandle(6, 100.7, 101.0, 101.2, 100.3),
    ];

    // Warmup frame seeds high=101.2, low=99.6 without triggering
    expect(
      updateSessionRecordBreak(state, {
        allCandles: warmupCandles,
        currentPrice: 101.0,
        now: 5000,
        paused: false,
      })
    ).toBeNull();
    expect(state.recordTrackerWarmed).toBe(true);

    // New high triggers after warmup
    const hiCandles = [...warmupCandles, makeCandle(7, 101.0, 102.4, 102.4, 100.9)];
    const hiBreak = updateSessionRecordBreak(state, {
      allCandles: hiCandles,
      currentPrice: 102.4,
      now: 6000,
      paused: false,
    });
    expect(hiBreak).not.toBeNull();
    expect(hiBreak!.kind).toBe('NEW_HIGH');
    expect(hiBreak!.label).toBe('👑 刷新最高点!');
    expect(containsForbiddenStageText(hiBreak!.label)).toBe(false);

    // Another new high within 8s cooldown updates high but does NOT spam another laser
    const hiCandles2 = [...hiCandles, makeCandle(8, 102.4, 103.1, 103.1, 102.2)];
    expect(
      updateSessionRecordBreak(state, {
        allCandles: hiCandles2,
        currentPrice: 103.1,
        now: 6000 + RECORD_BREAK_COOLDOWN_MS - 1000,
        paused: false,
      })
    ).toBeNull();

    // New low triggers independently on downside break
    const loCandles = [...hiCandles2, makeCandle(9, 100.0, 98.4, 100.1, 98.4)];
    const loBreak = updateSessionRecordBreak(state, {
      allCandles: loCandles,
      currentPrice: 98.4,
      now: 7000,
      paused: false,
    });
    expect(loBreak).not.toBeNull();
    expect(loBreak!.kind).toBe('NEW_LOW');
    expect(loBreak!.label).toBe('⚡ 刷新最低点!');
    expect(containsForbiddenStageText(loBreak!.label)).toBe(false);
    expect(state.recordBreaks.length).toBeLessThanOrEqual(MAX_RECORD_BREAKS);
  });

  it('seeds full-round highPrice/lowPrice on mid-round F5 refresh so window highs never fire false record breaks', () => {
    const state = createKlineExtrasState();
    // Simulate mid-round F5 after candle 72 where the visible 72-bar slice sits in [99.0, 104.0],
    // while true full-round session high=108.5 and low=95.0 occurred earlier in the round
    const post72Candles = Array.from({ length: 8 }, (_, i) =>
      makeCandle(80 + i, 101 + i * 0.2, 101.2 + i * 0.2, 103.5, 99.5)
    );

    expect(
      updateSessionRecordBreak(state, {
        allCandles: post72Candles,
        currentPrice: 102.6,
        highPrice: 108.5,
        lowPrice: 95.0,
        now: 10_000,
        paused: false,
      })
    ).toBeNull();
    expect(state.recordTrackerWarmed).toBe(true);
    expect(state.sessionHigh).toBe(108.5);
    expect(state.sessionLow).toBe(95.0);

    // Rising to 105.0 (above visible window max 103.5, but BELOW true full-round high 108.5) MUST NOT fire false banner
    const mildHigh = [...post72Candles, makeCandle(88, 102.6, 105.0, 105.0, 102.5)];
    expect(
      updateSessionRecordBreak(state, {
        allCandles: mildHigh,
        currentPrice: 105.0,
        highPrice: 108.5,
        lowPrice: 95.0,
        now: 12_000,
        paused: false,
      })
    ).toBeNull();

    // Dipping to 97.5 (below visible window min 99.5, but ABOVE true full-round low 95.0) MUST NOT fire false banner
    const mildLow = [...mildHigh, makeCandle(89, 105.0, 97.5, 105.0, 97.5)];
    expect(
      updateSessionRecordBreak(state, {
        allCandles: mildLow,
        currentPrice: 97.5,
        highPrice: 108.5,
        lowPrice: 95.0,
        now: 14_000,
        paused: false,
      })
    ).toBeNull();

    // Genuinely breaking above 108.5 DOES trigger NEW_HIGH!
    const trueHigh = [...mildLow, makeCandle(90, 107.0, 109.2, 109.2, 106.8)];
    const breakRes = updateSessionRecordBreak(state, {
      allCandles: trueHigh,
      currentPrice: 109.2,
      highPrice: 109.2,
      lowPrice: 95.0,
      now: 16_000,
      paused: false,
    });
    expect(breakRes).not.toBeNull();
    expect(breakRes!.kind).toBe('NEW_HIGH');
    expect(state.sessionHigh).toBe(109.2);
  });

  it('scales orbiting electron speed with orderFlow and activates ambient directional streaks at >= 56%', () => {
    const calmSpeed = computeElectronAngularSpeed(
      makeOrderFlow({ buyOrderCount10s: 0, sellOrderCount10s: 0, windowBuyPower: 0, windowSellPower: 0 }),
      0
    );
    const activeSpeed = computeElectronAngularSpeed(
      makeOrderFlow({ buyOrderCount10s: 20, sellOrderCount10s: 10, windowBuyPower: 4500, windowSellPower: 2500 }),
      0.8
    );
    expect(activeSpeed).toBeGreaterThan(calmSpeed * 2);

    expect(computeAmbientFlowTarget(50, 50)).toEqual({ direction: 'NONE', targetAlpha: 0 });
    expect(computeAmbientFlowTarget(55, 45)).toEqual({ direction: 'NONE', targetAlpha: 0 });
    const upFlow = computeAmbientFlowTarget(64, 36);
    expect(upFlow.direction).toBe('UP');
    expect(upFlow.targetAlpha).toBeGreaterThan(0.14);
    const downFlow = computeAmbientFlowTarget(32, 68);
    expect(downFlow.direction).toBe('DOWN');
    expect(downFlow.targetAlpha).toBeGreaterThan(0.14);
  });

  it('supports ALL 7 gift tiers with escalating durations, compliant <=12-char candle stamps, and firework counts', () => {
    const allTiers = ['MICRO', 'SMALL', 'MEDIUM', 'LARGE', 'WHALE', 'EPIC', 'LEGENDARY'] as const;
    expect(resolveGiftKlineTier(undefined)).toBeNull();

    let prevDuration = 0;
    let prevStampDuration = 0;
    for (const tier of allTiers) {
      expect(resolveGiftKlineTier(tier)).toBe(tier);
      expect(GIFT_KLINE_DURATION_MS[tier]).toBeGreaterThan(prevDuration);
      expect(GIFT_STAMP_DURATION_MS[tier]).toBeGreaterThan(prevStampDuration);
      expect(GIFT_STAMP_DURATION_MS[tier]).toBeGreaterThanOrEqual(1600);
      expect(GIFT_STAMP_DURATION_MS[tier]).toBeLessThanOrEqual(2600);
      prevDuration = GIFT_KLINE_DURATION_MS[tier];
      prevStampDuration = GIFT_STAMP_DURATION_MS[tier];

      for (const isBull of [true, false]) {
        const freshState = createKlineExtrasState();
        const spec = pushGiftKlineSpectacle(freshState, {
          id: `g-${tier}-${isBull ? 'bull' : 'bear'}`,
          giftTier: tier,
          isBull,
          now: 1000,
        });
        expect(spec).not.toBeNull();
        expect(spec!.tier).toBe(tier);
        expect(spec!.durationMs).toBe(GIFT_KLINE_DURATION_MS[tier]);
        expect(spec!.stampDurationMs).toBe(GIFT_STAMP_DURATION_MS[tier]);
        expect(spec!.label.length).toBeGreaterThan(0);
        expect(Array.from(spec!.label).length).toBeLessThanOrEqual(MAX_GIFT_STAMP_CHARS);
        expect(containsForbiddenStageText(spec!.label)).toBe(false);
        expect(freshState.giftSpectacles).toHaveLength(1);
      }
    }

    // EPIC spawns 2 staggered fireworks, LEGENDARY spawns 4 staggered fireworks
    const fwState = createKlineExtrasState();
    const epicSpec = pushGiftKlineSpectacle(fwState, { id: 'ep', giftTier: 'EPIC', isBull: true, now: 1000 });
    const legSpec = pushGiftKlineSpectacle(fwState, { id: 'lg', giftTier: 'LEGENDARY', isBull: true, now: 1000 });
    expect(epicSpec!.fireworks).toHaveLength(2);
    expect(legSpec!.fireworks).toHaveLength(4);

    // Custom compliant label passes through clamped to <=12 chars; forbidden custom label falls back safely
    const customOk = formatGiftCandleStampLabel('MICRO', true, '🎁 2倍助威!');
    expect(customOk).toBe('🎁 2倍助威!');
    expect(containsForbiddenStageText(customOk)).toBe(false);

    const longCustom = formatGiftCandleStampLabel('LARGE', true, '🏎️ 超长礼物助威测试文本超限');
    expect(Array.from(longCustom).length).toBeLessThanOrEqual(MAX_GIFT_STAMP_CHARS);
    expect(containsForbiddenStageText(longCustom)).toBe(false);

    const forbiddenCustom = formatGiftCandleStampLabel('WHALE', false, ['A', '股', '冲', '锋'].join(''));
    expect(containsForbiddenStageText(forbiddenCustom)).toBe(false);
    expect(Array.from(forbiddenCustom).length).toBeLessThanOrEqual(MAX_GIFT_STAMP_CHARS);
    expect(forbiddenCustom).toContain('50倍');
    expect(forbiddenCustom).toContain('下压');
  });

  it('enforces strict object caps across gift spectacles, sparks, and multi-frame stress runs', () => {
    const state = createKlineExtrasState();
    expect(state.ambientStreaks).toHaveLength(AMBIENT_STREAK_POOL_SIZE);

    // MICRO & SMALL now produce live K-line spectacles (no longer dropped!)
    const micro = pushGiftKlineSpectacle(state, { id: 'g0', giftTier: 'MICRO', isBull: true, now: 1000 });
    const small = pushGiftKlineSpectacle(state, { id: 'g1', giftTier: 'SMALL', isBull: false, now: 1050 });
    expect(micro).not.toBeNull();
    expect(small).not.toBeNull();

    // LEGENDARY spawns 4 staggered fireworks and is preserved over lower-priority tiers when capped
    const leg = pushGiftKlineSpectacle(state, {
      id: 'g-leg',
      giftTier: 'LEGENDARY',
      isBull: true,
      now: 1100,
    });
    expect(leg).not.toBeNull();
    expect(leg!.fireworks).toHaveLength(4);

    pushGiftKlineSpectacle(state, { id: 'g-med', giftTier: 'MEDIUM', isBull: true, now: 1150 });
    pushGiftKlineSpectacle(state, { id: 'g-lrg', giftTier: 'LARGE', isBull: false, now: 1200 });
    pushGiftKlineSpectacle(state, { id: 'g-whl', giftTier: 'WHALE', isBull: true, now: 1300 });
    pushGiftKlineSpectacle(state, { id: 'g-epc', giftTier: 'EPIC', isBull: true, now: 1400 });
    // Lower-tier MICRO arriving while [LEGENDARY, WHALE, EPIC] are all active must NOT evict top tiers
    pushGiftKlineSpectacle(state, { id: 'g-late-micro', giftTier: 'MICRO', isBull: true, now: 1450 });

    expect(state.giftSpectacles.length).toBeLessThanOrEqual(MAX_GIFT_SPECTACLES);
    expect(state.giftSpectacles.some((g) => g.tier === 'LEGENDARY')).toBe(true);
    expect(state.giftSpectacles.some((g) => g.tier === 'EPIC')).toBe(true);
    expect(state.giftSpectacles.some((g) => g.tier === 'WHALE')).toBe(true);

    // Run 120 simulated stress frames pressing against resistance/neckline with active EPIC jet
    const visible = Array.from({ length: 10 }, (_, i) =>
      makeCandle(i + 1, 100 + i * 0.2, 100.3 + i * 0.2)
    );
    const fast = visible.map((c, i) => c.close + (i % 2 === 0 ? -0.3 : 0.3));
    const slow = visible.map((c) => c.close);

    for (let frame = 0; frame < 120; frame++) {
      const now = 1500 + frame * 16.67;
      stepKlineExtras({
        state,
        allCandles: visible,
        visible,
        fastValues: fast,
        slowValues: slow,
        currentPrice: 102.05,
        prevClose: 100,
        limitPct: 0.1,
        supportPrice: 99.0,
        resistancePrice: 102.1,
        necklinePrice: 102.08,
        orderFlow: makeOrderFlow({ buyRatioPct: 72, sellRatioPct: 28 }),
        buyRatioPct: 72,
        sellRatioPct: 28,
        momentumVel: 0.7,
        latestCandleX: 460,
        priceToY: (p) => 50 + ((105 - p) / 10) * 320,
        padLeft: 14,
        padTop: 50,
        plotW: 520,
        priceH: 320,
        now,
        dt: 1 / 60,
        paused: false,
        isChroma: true,
      });
      expect(state.forceFieldSparks.length).toBeLessThanOrEqual(MAX_FORCE_FIELD_SPARKS);
      expect(state.extraSparks.length).toBeLessThanOrEqual(MAX_EXTRAS_SPARKS);
      expect(state.crossoverBursts.length).toBeLessThanOrEqual(MAX_CROSSOVER_BURSTS);
      expect(state.sonicBooms.length).toBeLessThanOrEqual(MAX_SONIC_BOOMS);
      expect(state.recordBreaks.length).toBeLessThanOrEqual(MAX_RECORD_BREAKS);
      expect(state.giftSpectacles.length).toBeLessThanOrEqual(MAX_GIFT_SPECTACLES);
    }

    // Reset clears all round-scoped pools cleanly
    resetKlineExtrasState(state);
    expect(state.sonicBooms).toHaveLength(0);
    expect(state.crossoverBursts).toHaveLength(0);
    expect(state.recordBreaks).toHaveLength(0);
    expect(state.giftSpectacles).toHaveLength(0);
    expect(state.forceFieldSparks).toHaveLength(0);
    expect(state.extraSparks).toHaveLength(0);
    expect(state.ambientStreaks).toHaveLength(AMBIENT_STREAK_POOL_SIZE);
  });

  it('renders all 7 VFX systems and 6 amplified macro event flavors cleanly with finite coordinates in dark & chroma modes', () => {
    const usedColors: string[] = [];
    const assertFinite = (...nums: number[]) => {
      for (const n of nums) {
        expect(Number.isFinite(n)).toBe(true);
      }
    };

    const makeMockCtx = () => {
      const grad = {
        addColorStop: (offset: number, color: string) => {
          assertFinite(offset);
          usedColors.push(color);
        },
      };
      const ctx: Record<string, unknown> = {
        globalAlpha: 1,
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        shadowBlur: 0,
        shadowColor: '',
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        save: () => {},
        restore: () => {},
        beginPath: () => {},
        closePath: () => {},
        clip: () => {},
        fill: () => {},
        stroke: () => {},
        setLineDash: () => {},
        translate: (x: number, y: number) => assertFinite(x, y),
        rotate: (a: number) => assertFinite(a),
        scale: (x: number, y: number) => assertFinite(x, y),
        moveTo: (x: number, y: number) => assertFinite(x, y),
        lineTo: (x: number, y: number) => assertFinite(x, y),
        quadraticCurveTo: (a: number, b: number, c: number, d: number) => assertFinite(a, b, c, d),
        bezierCurveTo: (a: number, b: number, c: number, d: number, e: number, f: number) =>
          assertFinite(a, b, c, d, e, f),
        arcTo: (a: number, b: number, c: number, d: number, r: number) => {
          assertFinite(a, b, c, d, r);
          expect(r).toBeGreaterThanOrEqual(0);
        },
        arc: (x: number, y: number, r: number, s: number, e: number) => {
          assertFinite(x, y, r, s, e);
          expect(r).toBeGreaterThanOrEqual(0);
        },
        ellipse: (x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) => {
          assertFinite(x, y, rx, ry, rot, s, e);
          expect(rx).toBeGreaterThanOrEqual(0);
          expect(ry).toBeGreaterThanOrEqual(0);
        },
        rect: (x: number, y: number, w: number, h: number) => assertFinite(x, y, w, h),
        fillRect: (x: number, y: number, w: number, h: number) => assertFinite(x, y, w, h),
        strokeRect: (x: number, y: number, w: number, h: number) => assertFinite(x, y, w, h),
        fillText: (_txt: string, x: number, y: number) => assertFinite(x, y),
        measureText: (txt: string) => ({ width: txt.length * 9 }),
        createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
          assertFinite(x0, y0, x1, y1);
          return grad;
        },
        createRadialGradient: (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) => {
          assertFinite(x0, y0, r0, x1, y1, r1);
          expect(r0).toBeGreaterThanOrEqual(0);
          expect(r1).toBeGreaterThanOrEqual(0);
          return grad;
        },
      };
      let fillStyleVal: unknown = '#FFFFFF';
      let strokeStyleVal: unknown = '#FFFFFF';
      Object.defineProperty(ctx, 'fillStyle', {
        get: () => fillStyleVal,
        set: (v: unknown) => {
          fillStyleVal = v;
          if (typeof v === 'string') usedColors.push(v);
        },
      });
      Object.defineProperty(ctx, 'strokeStyle', {
        get: () => strokeStyleVal,
        set: (v: unknown) => {
          strokeStyleVal = v;
          if (typeof v === 'string') usedColors.push(v);
        },
      });
      return ctx as unknown as CanvasRenderingContext2D;
    };

    const visible = [
      makeCandle(1, 100, 99.6),
      makeCandle(2, 99.6, 99.2),
      makeCandle(3, 99.2, 98.7),
      makeCandle(4, 98.7, 99.5),
      makeCandle(5, 99.5, 100.4),
      makeCandle(6, 100.4, 102.2, 102.5, 100.3),
    ];
    const fast = [99.8, 99.3, 98.8, 99.1, 100.1, 101.6];
    const slow = [100.0, 99.7, 99.4, 99.3, 99.6, 100.2];
    const priceToY = (p: number) => 50 + ((105 - p) / 10) * 320;

    for (const isChroma of [false, true]) {
      usedColors.length = 0;
      const ctx = makeMockCtx();
      const state = createKlineExtrasState();
      // Warm up & trigger ALL 7 gift tiers across dark & chroma passes (exercising both animations & stamps)
      for (const tier of ['MICRO', 'SMALL', 'MEDIUM', 'LARGE', 'WHALE', 'EPIC', 'LEGENDARY'] as const) {
        pushGiftKlineSpectacle(state, { id: `g-${tier}`, giftTier: tier, isBull: !isChroma, now: 1000 });
        const step = stepKlineExtras({
          state,
          allCandles: visible,
          visible,
          fastValues: fast,
          slowValues: slow,
          currentPrice: 102.2,
          prevClose: 100,
          limitPct: 0.1,
          supportPrice: 102.0,
          resistancePrice: 102.35,
          necklinePrice: 102.25,
          orderFlow: makeOrderFlow({ buyRatioPct: isChroma ? 30 : 70, sellRatioPct: isChroma ? 70 : 30 }),
          buyRatioPct: isChroma ? 30 : 70,
          sellRatioPct: isChroma ? 70 : 30,
          momentumVel: 0.65,
          latestCandleX: 460,
          priceToY,
          padLeft: 14,
          padTop: 50,
          plotW: 520,
          priceH: 320,
          now: 1450,
          dt: 1 / 60,
          paused: false,
          isChroma,
        });
        drawKlineExtrasBackdrop({
          ctx,
          state,
          streak: step.streak,
          visible,
          firstVisibleIndex: 1,
          stepX: 20,
          bodyW: 12,
          padLeft: 14,
          padTop: 50,
          plotW: 520,
          priceH: 320,
          priceToY,
          now: 1450,
          isChroma,
        });
        drawKlineExtrasForeground({
          ctx,
          state,
          streak: step.streak,
          crossovers: step.crossovers,
          contacts: step.contacts,
          visible,
          firstVisibleIndex: 1,
          stepX: 20,
          padLeft: 14,
          padTop: 50,
          plotW: 520,
          priceH: 320,
          rightTagReserve: 104,
          tipX: 460,
          tipY: priceToY(102.2),
          isUpDay: !isChroma,
          priceToY,
          now: 1450,
          isChroma,
        });
      }

      // Exercise all 6 amplified arcade event flavors with pure-game titles & templateIds
      const flavors: ReadonlyArray<{ category: 'BULL' | 'BEAR' | 'CHAOS'; id: string; banner: string }> = [
        { category: 'BULL', id: 'boss_support_surge', banner: '⚡ 加速道具' },
        { category: 'BULL', id: 'viral_hype_wave', banner: '🧋 奶茶续命' },
        { category: 'BEAR', id: 'sudden_roast_wave', banner: '🌧️ 暴雨突袭' },
        { category: 'BEAR', id: 'heavy_bear_pressure', banner: '🧊 空调寒流' },
        { category: 'BEAR', id: 'plot_twist_drop', banner: '🎮 反转陷阱' },
        { category: 'CHAOS', id: 'whipsaw_pinbar', banner: '⚡ 双向突刺' },
      ];
      for (const fl of flavors) {
        const sp = createEventSpectacle({
          id: fl.id,
          eventKey: fl.id,
          category: fl.category,
          bannerText: fl.banner,
          now: 1000,
        });
        drawEventSpectacleBackdrop({
          ctx,
          spectacle: sp,
          now: 1500,
          dt: 1 / 60,
          padLeft: 14,
          padTop: 50,
          plotW: 520,
          priceH: 320,
          tipX: 460,
          tipY: 160,
          isChroma,
        });
        drawEventSpectacleForeground({
          ctx,
          spectacle: sp,
          now: 1500,
          dt: 1 / 60,
          padLeft: 14,
          padTop: 50,
          plotW: 520,
          priceH: 320,
          tipX: 460,
          tipY: 160,
          isChroma,
          candleColumns: [{ x: 220, yHigh: 120, yLow: 210, bodyW: 12 }],
        });
      }

      // Exercise high-volatility mass-wipeout K-line storm spectacles across LONG, SHORT, and BOTH
      for (const wipedSide of ['LONG', 'SHORT', 'BOTH'] as const) {
        pushWipeoutKlineStorm(state, {
          id: `ws-${wipedSide}`,
          wipedSide,
          wipeoutCount: wipedSide === 'BOTH' ? 9 : 4,
          wipedScore: wipedSide === 'BOTH' ? 6_500 : 2_500,
          swingPts: 5.8,
          isMega: wipedSide === 'BOTH',
          candleIndex: 6,
          now: 1200,
        });
        const wsStep = stepKlineExtras({
          state,
          allCandles: visible,
          visible,
          fastValues: fast,
          slowValues: slow,
          currentPrice: 102.2,
          prevClose: 100,
          limitPct: 0.1,
          orderFlow: makeOrderFlow(),
          buyRatioPct: 50,
          sellRatioPct: 50,
          momentumVel: 0.8,
          latestCandleX: 460,
          priceToY,
          padLeft: 14,
          padTop: 50,
          plotW: 520,
          priceH: 320,
          now: 1550,
          dt: 1 / 60,
          paused: false,
          isChroma,
        });
        drawKlineExtrasBackdrop({
          ctx,
          state,
          streak: wsStep.streak,
          visible,
          firstVisibleIndex: 1,
          stepX: 20,
          bodyW: 12,
          padLeft: 14,
          padTop: 50,
          plotW: 520,
          priceH: 320,
          priceToY,
          now: 1550,
          isChroma,
        });
        drawKlineExtrasForeground({
          ctx,
          state,
          streak: wsStep.streak,
          crossovers: wsStep.crossovers,
          contacts: wsStep.contacts,
          visible,
          firstVisibleIndex: 1,
          stepX: 20,
          padLeft: 14,
          padTop: 50,
          plotW: 520,
          priceH: 320,
          rightTagReserve: 104,
          tipX: 460,
          tipY: priceToY(102.2),
          isUpDay: !isChroma,
          priceToY,
          now: 1550,
          isChroma,
        });
      }

      if (isChroma) {
        // Zero green spill in chroma mode (must use cyan-teal #06B6D4 / #22D3EE instead of #00D084 / #34F5AE)
        const forbiddenChromaGreen = usedColors.filter((c) =>
          /#00D084|#34F5AE|#24E69B|#10b981|0,\s*208,\s*132|52,\s*245,\s*174/i.test(c)
        );
        expect(forbiddenChromaGreen).toEqual([]);
      }
    }
  });

  it('formats compliant mass-wipeout storm badges, bounds MAX_WIPEOUT_STORMS pool, and resets cleanly', () => {
    for (const side of ['LONG', 'SHORT', 'BOTH'] as const) {
      const copy = formatWipeoutStormBadge({
        wipedSide: side,
        wipeoutCount: 6,
        swingPts: 5.4,
      });
      expect(containsForbiddenStageText(copy.label)).toBe(false);
      expect(containsForbiddenStageText(copy.subLabel)).toBe(false);
      expect(copy.label).toContain('6人黄袍发车');

      const zeroDeliveryCopy = formatWipeoutStormBadge({
        wipedSide: side,
        wipeoutCount: 5,
        deliveryCount: 0,
        swingPts: 4.8,
      });
      expect(containsForbiddenStageText(zeroDeliveryCopy.label)).toBe(false);
      expect(zeroDeliveryCopy.label).toContain('5单连环清零');
      expect(zeroDeliveryCopy.label).not.toContain('黄袍发车');

      const mixedDeliveryCopy = formatWipeoutStormBadge({
        wipedSide: side,
        wipeoutCount: 5,
        deliveryCount: 2,
        swingPts: 4.8,
      });
      expect(containsForbiddenStageText(mixedDeliveryCopy.label)).toBe(false);
      expect(mixedDeliveryCopy.label).toContain('5单清零·2人发车');
    }

    // Revived zero-vault broke traders (roundBonusCapital = 500, reviveCountThisRound = 1) must NOT impersonate Gift Donors
    expect(
      isGiftDonorTrader({
        roundBonusCapital: 500,
        reviveCountThisRound: 1,
        tableBuyIn: 1_000,
        isMarketMaker: false,
        hasGiftShield: false,
      })
    ).toBe(false);
    expect(
      resolveGiftDonorTier({
        roundBonusCapital: 650, // 500 revive advance + 150 share boost
        reviveCountThisRound: 1,
        tableBuyIn: 1_000,
        isMarketMaker: false,
        hasGiftShield: false,
      })
    ).not.toBe('VIP_DONOR');
    // Genuine MICRO gift donor who revived via gift (500 revive + 100 gift = 600) still retains donor recognition
    expect(
      computeGiftDonorScore({
        roundBonusCapital: 600,
        reviveCountThisRound: 1,
        tableBuyIn: 1_000,
        isMarketMaker: false,
        hasGiftShield: false,
      })
    ).toBe(100);
    // Genuine LARGE/WHALE gift donor with 800 gift bonus & 0 revives remains VIP_DONOR
    expect(
      resolveGiftDonorTier({
        roundBonusCapital: 800,
        reviveCountThisRound: 0,
        tableBuyIn: 1_000,
        isMarketMaker: false,
        hasGiftShield: true,
      })
    ).toBe('VIP_DONOR');
    // Sub-500 round-start working capital top-up (e.g. tableBuyIn = 200, roundBonusCapital = 300) must NOT impersonate Gift Donors,
    // while +100 MICRO gift on top (roundBonusCapital = 400) IS recognized as SUPPORTER!
    expect(
      isGiftDonorTrader({
        roundBonusCapital: 300,
        reviveCountThisRound: 0,
        tableBuyIn: 200,
        isMarketMaker: false,
        hasGiftShield: false,
      })
    ).toBe(false);
    expect(
      resolveGiftDonorTier({
        roundBonusCapital: 400,
        reviveCountThisRound: 0,
        tableBuyIn: 200,
        isMarketMaker: false,
        hasGiftShield: false,
      })
    ).toBe('SUPPORTER');
    // Authoritative giftBonusThisRound prevents SHARE-only users (giftBonusThisRound = 0, roundBonusCapital = 150)
    // from impersonating Gift Donors, while preserving real donors across multi-revives & vault revives!
    expect(
      isGiftDonorTrader({
        giftBonusThisRound: 0,
        roundBonusCapital: 150,
        reviveCountThisRound: 0,
        tableBuyIn: 1_000,
        isMarketMaker: false,
        hasGiftShield: false,
      })
    ).toBe(false);
    expect(
      resolveGiftDonorTier({
        roundBonusCapital: 600, // active 500 2nd-revive advance + 100 MICRO gift
        reviveCountThisRound: 2,
        tableBuyIn: 1_000,
        isMarketMaker: false,
        hasGiftShield: false,
      })
    ).toBe('SUPPORTER');
    expect(
      resolveGiftDonorTier({
        roundBonusCapital: 120, // 玫瑰 gift after 500 own-vault revive (tableBuyIn = 1,500)
        reviveCountThisRound: 1,
        tableBuyIn: 1_500,
        isMarketMaker: false,
        hasGiftShield: false,
      })
    ).toBe('SUPPORTER');

    const state = createKlineExtrasState();
    const s1 = pushWipeoutKlineStorm(state, {
      id: 'ws-1',
      wipedSide: 'LONG',
      wipeoutCount: 9,
      wipedScore: 7_000,
      isMega: true,
      now: 1_000,
    });
    expect(s1.isMega).toBe(true);
    pushWipeoutKlineStorm(state, {
      id: 'ws-2',
      wipedSide: 'SHORT',
      wipeoutCount: 3,
      wipedScore: 1_500,
      isMega: false,
      now: 1_100,
    });
    pushWipeoutKlineStorm(state, {
      id: 'ws-3',
      wipedSide: 'BOTH',
      wipeoutCount: 5,
      wipedScore: 3_500,
      isMega: false,
      now: 1_200,
    });

    // Strictly bounded by MAX_WIPEOUT_STORMS (2) and preserves active MEGA storm over non-mega!
    expect(state.wipeoutStorms).toHaveLength(MAX_WIPEOUT_STORMS);
    expect(state.wipeoutStorms.some((s) => s.id === 'ws-1')).toBe(true);
    expect(state.wipeoutStorms.some((s) => s.id === 'ws-3')).toBe(true);

    resetKlineExtrasState(state);
    expect(state.wipeoutStorms).toHaveLength(0);
  });

  it('drives Pin-Bar Bullet-Time slow-mo zoom curve, 4s zoom cooldown, 28–36 bounded glass shards, and chroma-safe rendering', () => {
    // 1. 3-stage Bullet-Time camera zoom envelope (180ms in -> 650ms hold -> 480ms elastic return)
    const idleBefore = computePinbarZoomCurve(-10);
    expect(idleBefore.active).toBe(false);
    expect(idleBefore.scale).toBe(1);

    const zoomInMid = computePinbarZoomCurve(PINBAR_ZOOM_IN_MS * 0.5);
    expect(zoomInMid.active).toBe(true);
    expect(zoomInMid.phase).toBe('ZOOM_IN');
    expect(zoomInMid.scale).toBeGreaterThan(1.05);
    expect(zoomInMid.scale).toBeLessThan(PINBAR_ZOOM_PEAK_SCALE);

    const holdMid = computePinbarZoomCurve(PINBAR_ZOOM_IN_MS + PINBAR_ZOOM_HOLD_MS * 0.5);
    expect(holdMid.active).toBe(true);
    expect(holdMid.phase).toBe('HOLD');
    expect(holdMid.scale).toBeGreaterThanOrEqual(PINBAR_ZOOM_PEAK_SCALE);
    expect(holdMid.bulletTimeIntensity).toBe(1);

    const returnMid = computePinbarZoomCurve(PINBAR_ZOOM_IN_MS + PINBAR_ZOOM_HOLD_MS + 200);
    expect(returnMid.active).toBe(true);
    expect(returnMid.phase).toBe('RETURN');
    expect(returnMid.scale).toBeGreaterThanOrEqual(1);
    expect(returnMid.scale).toBeLessThan(PINBAR_ZOOM_PEAK_SCALE);

    const idleAfter = computePinbarZoomCurve(PINBAR_ZOOM_TOTAL_MS + 5);
    expect(idleAfter.active).toBe(false);
    expect(idleAfter.scale).toBe(1);

    // 2. Boundary-safe camera transform ALWAYS covers 100% of plot rect across edge anchors
    const plot = { padLeft: 14, padTop: 50, plotW: 920, priceH: 460 };
    for (const [ax, ay] of [
      [plot.padLeft + 10, plot.padTop + 10],
      [plot.padLeft + plot.plotW - 12, plot.padTop + plot.priceH - 12],
      [plot.padLeft + plot.plotW * 0.86, plot.padTop + plot.priceH * 0.2],
    ]) {
      const cam = computePinbarCameraTransform({ scale: 1.2, anchorX: ax, anchorY: ay, ...plot });
      expect(Number.isFinite(cam.tx)).toBe(true);
      expect(Number.isFinite(cam.ty)).toBe(true);
      expect(cam.scale * plot.padLeft + cam.tx).toBeLessThanOrEqual(plot.padLeft + 1e-6);
      expect(cam.scale * (plot.padLeft + plot.plotW) + cam.tx).toBeGreaterThanOrEqual(
        plot.padLeft + plot.plotW - 1e-6
      );
      expect(cam.scale * plot.padTop + cam.ty).toBeLessThanOrEqual(plot.padTop + 1e-6);
      expect(cam.scale * (plot.padTop + plot.priceH) + cam.ty).toBeGreaterThanOrEqual(
        plot.padTop + plot.priceH - 1e-6
      );
    }

    // 3. Spiderweb cracks & 28–36 bounded glass shard generator
    const cracks = buildPinbarSpiderwebCracks(2026, 210);
    expect(cracks.rays.length).toBeGreaterThanOrEqual(10);
    expect(cracks.chords.length).toBeGreaterThanOrEqual(16);

    const shards = buildPinbarGlassShards(480, 180, 'UP', 777, true, 32);
    expect(shards.length).toBeGreaterThanOrEqual(PINBAR_GLASS_MIN_SHARDS);
    expect(shards.length).toBeLessThanOrEqual(PINBAR_GLASS_MAX_SHARDS);
    expect(shards.every((s) => !/#00D084|#34F5AE|#10b981/i.test(s.fillColor))).toBe(true);

    // 4. Cooldown & snapback state machine
    const btState = createPinbarBulletTimeState();
    const first = triggerPinbarBulletTimeShatter(btState, {
      dir: 'UP',
      anchorX: 740,
      anchorY: 132,
      anchorPrice: 103.5,
      anchorCandleIndex: 18,
      now: 10_000,
      isChroma: false,
    });
    expect(first.zoomTriggered).toBe(true);
    expect(first.shatterTriggered).toBe(true);
    expect(btState.shards.length).toBeGreaterThanOrEqual(PINBAR_GLASS_MIN_SHARDS);
    expect(btState.shards.length).toBeLessThanOrEqual(MAX_PINBAR_SHATTER_SHARDS);

    // Inside 4s zoom cooldown -> shatter fires cleanly, zoom does NOT re-trigger
    const rapidSecond = triggerPinbarBulletTimeShatter(btState, {
      dir: 'DOWN',
      anchorX: 740,
      anchorY: 380,
      anchorPrice: 97.4,
      anchorCandleIndex: 18,
      now: 10_000 + PINBAR_ZOOM_COOLDOWN_MS - 1000,
      isChroma: true,
    });
    expect(rapidSecond.zoomTriggered).toBe(false);
    expect(rapidSecond.shatterTriggered).toBe(true);
    expect(btState.shards.length).toBeLessThanOrEqual(MAX_PINBAR_SHATTER_SHARDS);

    // Snapback injects recoil shards while strictly obeying MAX_PINBAR_SHATTER_SHARDS cap
    const snapRes = triggerPinbarBulletTimeShatter(btState, {
      dir: 'UP',
      anchorX: 740,
      anchorY: 380,
      anchorPrice: 97.4,
      anchorCandleIndex: 18,
      now: 10_000 + PINBAR_ZOOM_COOLDOWN_MS - 600,
      isChroma: true,
      isSnapback: true,
    });
    expect(snapRes.shatterTriggered).toBe(true);
    expect(btState.shards.length).toBeLessThanOrEqual(MAX_PINBAR_SHATTER_SHARDS);

    // After 4s cooldown expires -> zoom triggers cleanly again
    const afterCooldown = triggerPinbarBulletTimeShatter(btState, {
      dir: 'DOWN',
      anchorX: 740,
      anchorY: 360,
      anchorPrice: 97.2,
      anchorCandleIndex: 20,
      now: 10_000 + PINBAR_ZOOM_COOLDOWN_MS + 100,
      isChroma: false,
    });
    expect(afterCooldown.zoomTriggered).toBe(true);

    // 5. Canvas2D smoke verification across UP/DOWN & dark/chroma modes with finite coords & zero chroma green/shadowBlur
    const assertFinite = (...nums: number[]) => {
      for (const n of nums) expect(Number.isFinite(n)).toBe(true);
    };
    for (const isChroma of [false, true]) {
      for (const dir of ['UP', 'DOWN'] as const) {
        const usedColors: string[] = [];
        let maxShadowBlur = 0;
        const grad = {
          addColorStop: (o: number, c: string) => {
            assertFinite(o);
            usedColors.push(c);
          },
        };
        let fillStyleVal: unknown = '#FFFFFF';
        let strokeStyleVal: unknown = '#FFFFFF';
        let shadowBlurVal = 0;
        const mockCtx: Record<string, unknown> = {
          globalAlpha: 1,
          lineWidth: 1,
          lineCap: 'butt',
          lineJoin: 'miter',
          shadowColor: '',
          font: '',
          textAlign: 'left',
          textBaseline: 'alphabetic',
          save: () => {},
          restore: () => {},
          beginPath: () => {},
          closePath: () => {},
          clip: () => {},
          fill: () => {},
          stroke: () => {},
          setLineDash: () => {},
          translate: (x: number, y: number) => assertFinite(x, y),
          rotate: (a: number) => assertFinite(a),
          scale: (x: number, y: number) => assertFinite(x, y),
          moveTo: (x: number, y: number) => assertFinite(x, y),
          lineTo: (x: number, y: number) => assertFinite(x, y),
          arcTo: (a: number, b: number, c: number, d: number, r: number) => {
            assertFinite(a, b, c, d, r);
            expect(r).toBeGreaterThanOrEqual(0);
          },
          arc: (x: number, y: number, r: number, s: number, e: number) => {
            assertFinite(x, y, r, s, e);
            expect(r).toBeGreaterThanOrEqual(0);
          },
          rect: (x: number, y: number, w: number, h: number) => assertFinite(x, y, w, h),
          fillRect: (x: number, y: number, w: number, h: number) => assertFinite(x, y, w, h),
          fillText: (_txt: string, x: number, y: number) => assertFinite(x, y),
          measureText: (txt: string) => ({ width: txt.length * 10 }),
          createRadialGradient: (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) => {
            assertFinite(x0, y0, r0, x1, y1, r1);
            expect(r0).toBeGreaterThanOrEqual(0);
            expect(r1).toBeGreaterThanOrEqual(0);
            return grad;
          },
        };
        Object.defineProperty(mockCtx, 'fillStyle', {
          get: () => fillStyleVal,
          set: (v: unknown) => {
            fillStyleVal = v;
            if (typeof v === 'string') usedColors.push(v);
          },
        });
        Object.defineProperty(mockCtx, 'strokeStyle', {
          get: () => strokeStyleVal,
          set: (v: unknown) => {
            strokeStyleVal = v;
            if (typeof v === 'string') usedColors.push(v);
          },
        });
        Object.defineProperty(mockCtx, 'shadowBlur', {
          get: () => shadowBlurVal,
          set: (v: number) => {
            shadowBlurVal = v;
            if (v > maxShadowBlur) maxShadowBlur = v;
          },
        });

        const st = createPinbarBulletTimeState();
        triggerPinbarBulletTimeShatter(st, {
          dir,
          anchorX: 720,
          anchorY: dir === 'UP' ? 120 : 390,
          anchorPrice: dir === 'UP' ? 104 : 96,
          anchorCandleIndex: 12,
          now: 20_000,
          isChroma,
        });
        const cam = stepPinbarBulletTimeState(st, {
          now: 20_380,
          dt: 1 / 60,
          ...plot,
        });
        expect(st.phase).toBe('HOLD');
        expect(cam.scale).toBeGreaterThanOrEqual(PINBAR_ZOOM_PEAK_SCALE);
        const drawn = drawPinbarBulletTimeOverlay({
          ctx: mockCtx as unknown as CanvasRenderingContext2D,
          state: st,
          camera: cam,
          ...plot,
          now: 20_380,
          isChroma,
        });
        expect(drawn).toBe(true);

        if (isChroma) {
          expect(maxShadowBlur).toBe(0);
          const forbiddenChromaGreen = usedColors.filter((c) =>
            /#00D084|#34F5AE|#24E69B|#10b981|0,\s*208,\s*132|52,\s*245,\s*174/i.test(c)
          );
          expect(forbiddenChromaGreen).toEqual([]);
        }

        // Expires cleanly after full shatter duration
        stepPinbarBulletTimeState(st, {
          now: 20_000 + PINBAR_SHATTER_DURATION_MS + 2500,
          dt: 5,
          ...plot,
        });
        expect(st.active).toBe(false);
        expect(st.scale).toBe(1);
      }
    }

    resetPinbarBulletTimeState(btState);
    expect(btState.active).toBe(false);
    expect(btState.shards).toHaveLength(0);
    expect(btState.scale).toBe(1);
  });

  it('renders unmistakably distinct NEW_HIGH vs NEW_LOW canvas spectacles & FullScreenChuuniOverlay cut-ins (plus pin-bar glass shatter)', () => {
    // 1. Visual descriptor contrast between NEW_HIGH (SOLAR_ZENITH, UP) and NEW_LOW (GLACIAL_ABYSS, DOWN)
    for (const isChroma of [false, true]) {
      const hiSpec = getRecordBreakVisualSpec('NEW_HIGH', isChroma);
      const loSpec = getRecordBreakVisualSpec('NEW_LOW', isChroma);

      expect(hiSpec.theme).toBe('SOLAR_ZENITH');
      expect(loSpec.theme).toBe('GLACIAL_ABYSS');
      expect(hiSpec.motionDirection).toBe('UP');
      expect(loSpec.motionDirection).toBe('DOWN');
      expect(hiSpec.primaryColor).not.toBe(loSpec.primaryColor);
      expect(hiSpec.secondaryColor).not.toBe(loSpec.secondaryColor);
      expect(hiSpec.badgeText).toBe('👑 刷新最高点!');
      expect(loSpec.badgeText).toBe('⚡ 刷新最低点!');
      expect(containsForbiddenStageText(hiSpec.badgeText)).toBe(false);
      expect(containsForbiddenStageText(loSpec.badgeText)).toBe(false);

      if (isChroma) {
        for (const color of [
          hiSpec.primaryColor,
          hiSpec.secondaryColor,
          loSpec.primaryColor,
          loSpec.secondaryColor,
          loSpec.accentColor,
          loSpec.badgeFill,
          loSpec.badgeBorder,
        ]) {
          expect(color).not.toMatch(/#00D084|#34F5AE|#24E69B|#10b981/i);
        }
      } else {
        // Dark mode uses classic Emerald Green for NEW_LOW bear record break
        expect(loSpec.primaryColor).toBe('#34F5AE');
        expect(loSpec.secondaryColor).toBe('#00D084');
      }
    }

    // 2. Canvas2D smoke render for BOTH NEW_HIGH and NEW_LOW across dark & chroma with zero chroma green spill
    const visible = [
      makeCandle(1, 100, 100.4),
      makeCandle(2, 100.4, 100.9),
      makeCandle(3, 100.9, 100.5),
      makeCandle(4, 100.5, 101.0),
      makeCandle(5, 101.0, 100.8),
      makeCandle(6, 100.8, 101.2),
    ];
    const priceToY = (p: number) => 50 + ((105 - p) / 10) * 320;
    const noop = () => {};

    for (const isChroma of [false, true]) {
      for (const kind of ['NEW_HIGH', 'NEW_LOW'] as const) {
        const usedColors: string[] = [];
        const grad = { addColorStop: (_o: number, c: string) => usedColors.push(c) };
        let fillStyleVal: unknown = '#FFFFFF';
        let strokeStyleVal: unknown = '#FFFFFF';
        const ctx: Record<string, unknown> = {
          globalAlpha: 1,
          lineWidth: 1,
          lineCap: 'butt',
          lineJoin: 'miter',
          shadowBlur: 0,
          shadowColor: '',
          font: '',
          textAlign: 'left',
          textBaseline: 'alphabetic',
          save: noop,
          restore: noop,
          beginPath: noop,
          closePath: noop,
          clip: noop,
          fill: noop,
          stroke: noop,
          setLineDash: noop,
          translate: (x: number, y: number) => expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true),
          rotate: (a: number) => expect(Number.isFinite(a)).toBe(true),
          scale: (x: number, y: number) => expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true),
          moveTo: (x: number, y: number) => expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true),
          lineTo: (x: number, y: number) => expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true),
          arcTo: (_a: number, _b: number, _c: number, _d: number, r: number) => expect(r).toBeGreaterThanOrEqual(0),
          arc: (_x: number, _y: number, r: number) => expect(r).toBeGreaterThanOrEqual(0),
          ellipse: (_x: number, _y: number, rx: number, ry: number) => {
            expect(rx).toBeGreaterThanOrEqual(0);
            expect(ry).toBeGreaterThanOrEqual(0);
          },
          rect: noop,
          fillRect: noop,
          fillText: noop,
          measureText: (txt: string) => ({ width: txt.length * 10 }),
          createLinearGradient: () => grad,
          createRadialGradient: () => grad,
        };
        Object.defineProperty(ctx, 'fillStyle', {
          get: () => fillStyleVal,
          set: (v: unknown) => {
            fillStyleVal = v;
            if (typeof v === 'string') usedColors.push(v);
          },
        });
        Object.defineProperty(ctx, 'strokeStyle', {
          get: () => strokeStyleVal,
          set: (v: unknown) => {
            strokeStyleVal = v;
            if (typeof v === 'string') usedColors.push(v);
          },
        });

        const st = createKlineExtrasState();
        st.recordBreaks.push({
          id: `rb-${kind}`,
          kind,
          price: kind === 'NEW_HIGH' ? 103.8 : 96.4,
          label: kind === 'NEW_HIGH' ? '👑 刷新最高点!' : '⚡ 刷新最低点!',
          createdAt: 1000,
          durationMs: 2800,
          seed: 4242,
          anchorCandleIndex: 6,
        });

        drawKlineExtrasBackdrop({
          ctx: ctx as unknown as CanvasRenderingContext2D,
          state: st,
          streak: null,
          visible,
          firstVisibleIndex: 1,
          stepX: 20,
          bodyW: 12,
          padLeft: 14,
          padTop: 50,
          plotW: 520,
          priceH: 320,
          priceToY,
          now: 1650,
          isChroma,
        });
        drawKlineExtrasForeground({
          ctx: ctx as unknown as CanvasRenderingContext2D,
          state: st,
          streak: null,
          crossovers: [],
          contacts: [],
          visible,
          firstVisibleIndex: 1,
          stepX: 20,
          padLeft: 14,
          padTop: 50,
          plotW: 520,
          priceH: 320,
          rightTagReserve: 104,
          tipX: 460,
          tipY: priceToY(kind === 'NEW_HIGH' ? 103.8 : 96.4),
          isUpDay: kind === 'NEW_HIGH',
          priceToY,
          now: 1650,
          isChroma,
        });

        if (isChroma) {
          const badGreens = usedColors.filter((c) =>
            /#00D084|#34F5AE|#24E69B|#10b981|0,\s*208,\s*132|52,\s*245,\s*174/i.test(c)
          );
          expect(badGreens).toEqual([]);
        }
      }
    }

    // 3. FullScreenChuuniOverlay: NEEDLE_STAB, NEEDLE_SNAPBACK, NEW_HIGH vs NEW_LOW distinct & chroma-safe
    const needleUp = resolveKLineVfxChuuniCutIn({ kind: 'NEEDLE_STAB', dir: 'UP' }, 1000)!;
    const needleDown = resolveKLineVfxChuuniCutIn({ kind: 'NEEDLE_STAB', dir: 'DOWN' }, 2000)!;
    const needleSnap = resolveKLineVfxChuuniCutIn({ kind: 'NEEDLE_SNAPBACK', dir: 'UP' }, 3000)!;
    const recHigh = resolveKLineVfxChuuniCutIn({ kind: 'RECORD_BREAK', recordKind: 'NEW_HIGH' }, 4000)!;
    const recLow = resolveKLineVfxChuuniCutIn({ kind: 'RECORD_BREAK', recordKind: 'NEW_LOW' }, 5000)!;

    expect(needleUp.mode).toBe('NEEDLE_GLASS_SHATTER');
    expect(needleUp.headline).toContain('玻璃震碎');
    expect(needleDown.mode).toBe('NEEDLE_GLASS_SHATTER');
    expect(needleDown.headline).toContain('⚡');
    expect(needleDown.headline).not.toBe(needleUp.headline);
    expect(needleSnap.mode).toBe('NEEDLE_GLASS_SHATTER');
    expect(needleSnap.headline.length).toBeGreaterThan(4);

    expect(recHigh.mode).toBe('SWORD_SLASH_CROSS');
    expect(recHigh.swordVariant).toBe('NEW_HIGH');
    expect(recHigh.subtitle).toContain('最高');
    expect(recLow.mode).toBe('SWORD_SLASH_CROSS');
    expect(recLow.swordVariant).toBe('NEW_LOW');
    expect(recLow.subtitle).toContain('最低');

    for (const payload of [needleUp, needleDown, needleSnap, recHigh, recLow]) {
      for (const txt of [payload.badge, payload.headline, payload.subtitle]) {
        if (txt) expect(containsForbiddenStageText(txt)).toBe(false);
      }
      const darkHtml = renderToStaticMarkup(
        createElement(ChuuniCutInView, { cutIn: payload, bg: 'dark' })
      );
      expect(darkHtml).toContain(payload.headline);

      const chromaHtml = renderToStaticMarkup(
        createElement(ChuuniCutInView, { cutIn: payload, bg: 'chroma' })
      );
      expect(chromaHtml).toContain(payload.headline);
      expect(chromaHtml).not.toContain('backdrop-blur');
      expect(chromaHtml).not.toContain('box-shadow');
      expect(chromaHtml).not.toMatch(/#00d084|#34f5ae|#10b981/i);
    }

    const highHtml = renderToStaticMarkup(createElement(ChuuniCutInView, { cutIn: recHigh, bg: 'dark' }));
    const lowHtml = renderToStaticMarkup(createElement(ChuuniCutInView, { cutIn: recLow, bg: 'dark' }));
    expect(highHtml).toContain('data-chuuni-variant="NEW_HIGH"');
    expect(lowHtml).toContain('data-chuuni-variant="NEW_LOW"');
    expect(highHtml).toContain('anim-chuuni-beams');
    expect(lowHtml).toContain('anim-chuuni-frost');
    expect(lowHtml).toContain('anim-chuuni-ice-drift');

    // Opposite NEW_HIGH -> NEW_LOW fires immediately once previous cut-in expires (not blocked by 5s same-variant cooldown)
    let thr = createInitialChuuniThrottleState();
    const rHi = applyChuuniCutInTrigger(thr, recHigh, 10_000);
    expect(rHi.accepted).toBe(true);
    thr = rHi.nextState;
    const rLo = applyChuuniCutInTrigger(thr, recLow, 10_000 + recHigh.durationMs + 100);
    expect(rLo.accepted).toBe(true);
    expect(rLo.nextState.active?.swordVariant).toBe('NEW_LOW');
  });

  it('prioritizes active upward NEEDLE_UP over passive lower shadow on red candles and protects NEW_HIGH/NEW_LOW from CROSSOVER & NEEDLE_STAB hijacks', () => {
    // 1. Regression: red candle with small prior dip (open=100.5 > prevPrice=100.0 > low=99.9)
    //    spikes upward via NEEDLE_UP (targetHigh=101.9, targetPrice=101.48).
    //    Even though raising livePrice creates passive lowerShadowPct > 0.35% on Frame 1,
    //    UP MUST fire first and passive DOWN MUST NEVER misfire before or after UP settles!
    let dispHigh = 100.5;
    let dispLow = 99.9;
    let livePrice = 100.0;
    let upperStabPlayed = false;
    let lowerStabPlayed = false;
    const firedDirs: Array<'UP' | 'DOWN'> = [];

    for (let frame = 0; frame < 18; frame++) {
      livePrice += (101.48 - livePrice) * (1 - Math.exp(-18 / 60));
      const needleState = stepActiveNeedleWick({
        prevHigh: dispHigh,
        prevLow: dispLow,
        targetHigh: 101.9,
        targetLow: 99.9,
        open: 100.5,
        livePrice,
        dt: 1 / 60,
        prevClose: 100.0,
      });
      dispHigh = needleState.displayHigh;
      dispLow = needleState.displayLow;

      if (frame === 0) {
        // Confirm the exact bug trigger condition exists on Frame 1 (passive lower shadow > 0.35% while upper extends)
        expect(needleState.lowerShadowPct).toBeGreaterThan(NEEDLE_EXTEND_SHADOW_PCT);
        expect(needleState.upperExtending).toBe(true);
        expect(needleState.lowerExtending).toBe(false);
      }

      const dir = resolveActiveNeedleStabDirection({
        needleState,
        upperStabPlayed,
        lowerStabPlayed,
        paused: false,
      });
      if (dir === 'UP') {
        upperStabPlayed = true;
        firedDirs.push('UP');
      } else if (dir === 'DOWN') {
        lowerStabPlayed = true;
        firedDirs.push('DOWN');
      }
    }
    expect(firedDirs).toEqual(['UP']);

    // Even once displayHigh settles at 101.9 (upperExtending === false) while passive lower shadow remains,
    // passive DOWN still MUST NOT fire!
    const settledAfterUp = stepActiveNeedleWick({
      prevHigh: 101.9,
      prevLow: 99.9,
      targetHigh: 101.9,
      targetLow: 99.9,
      open: 100.5,
      livePrice: 100.9,
      dt: 1 / 60,
      prevClose: 100.0,
    });
    expect(settledAfterUp.lowerShadowPct).toBeGreaterThan(NEEDLE_EXTEND_SHADOW_PCT);
    expect(
      resolveActiveNeedleStabDirection({
        needleState: settledAfterUp,
        upperStabPlayed: true,
        lowerStabPlayed: false,
        paused: false,
      })
    ).toBeNull();

    // True whipsaw candle where lower wick ACTIVELY stabs downward after UP still fires DOWN cleanly!
    const whipsawDownFrame1 = stepActiveNeedleWick({
      prevHigh: 101.9,
      prevLow: 99.9,
      targetHigh: 101.9,
      targetLow: 98.4,
      open: 100.5,
      livePrice: 99.8,
      dt: 1 / 60,
      prevClose: 100.0,
    });
    const whipsawDown = stepActiveNeedleWick({
      prevHigh: whipsawDownFrame1.displayHigh,
      prevLow: whipsawDownFrame1.displayLow,
      targetHigh: 101.9,
      targetLow: 98.4,
      open: 100.5,
      livePrice: 99.8,
      dt: 1 / 60,
      prevClose: 100.0,
    });
    expect(whipsawDown.lowerPierceActive).toBe(true);
    expect(
      resolveActiveNeedleStabDirection({
        needleState: whipsawDown,
        upperStabPlayed: true,
        lowerStabPlayed: false,
        paused: false,
      })
    ).toBe('DOWN');

    // Symmetric green candle (open=99.5 < prevPrice=100.0 < high=100.1) spiking downward (NEEDLE_DOWN) fires DOWN!
    const greenDownStep = stepActiveNeedleWick({
      prevHigh: 100.1,
      prevLow: 99.5,
      targetHigh: 100.1,
      targetLow: 98.1,
      open: 99.5,
      livePrice: 99.62,
      dt: 1 / 60,
      prevClose: 100.0,
    });
    expect(greenDownStep.upperShadowPct).toBeGreaterThan(NEEDLE_EXTEND_SHADOW_PCT);
    expect(greenDownStep.lowerExtending).toBe(true);
    expect(
      resolveActiveNeedleStabDirection({
        needleState: greenDownStep,
        upperStabPlayed: false,
        lowerStabPlayed: false,
        paused: false,
      })
    ).toBe('DOWN');

    // 2. Regression: NEW_HIGH / NEW_LOW (priority 52) preempt active CROSSOVER (25) even inside 5s SWORD_SLASH_CROSS cooldown,
    //    bypass post-major quiet window (unlike GOLDEN_CROSS), resist immediate NEEDLE_STAB (46) hijack,
    //    and still yield to major BULL_DOMAIN / KING_DESCENT cut-ins!
    const goldenCross = resolveKLineVfxChuuniCutIn({ kind: 'CROSSOVER', crossKind: 'GOLDEN' }, 10_000)!;
    const recHigh = resolveKLineVfxChuuniCutIn({ kind: 'RECORD_BREAK', recordKind: 'NEW_HIGH' }, 10_050)!;
    const recLow = resolveKLineVfxChuuniCutIn({ kind: 'RECORD_BREAK', recordKind: 'NEW_LOW' }, 12_000)!;
    const needleDown = resolveKLineVfxChuuniCutIn({ kind: 'NEEDLE_STAB', dir: 'DOWN' }, 12_150)!;
    const needleUp = resolveKLineVfxChuuniCutIn({ kind: 'NEEDLE_STAB', dir: 'UP' }, 10_200)!;
    const bullMajor = resolveStageEffectChuuniCutIn({
      id: 'major-bull',
      type: 'LIMIT_UP_SEAL',
      timestamp: 15_000,
      title: '顶线封锁',
      side: 'LONG',
    })!;

    expect(recHigh.priority).toBe(52);
    expect(recLow.priority).toBe(52);
    expect(recHigh.priority).toBeGreaterThan(needleUp.priority);
    expect(recHigh.priority).toBeGreaterThan(goldenCross.priority);

    let thr = createInitialChuuniThrottleState();
    // Active GOLDEN_CROSS is immediately preempted by NEW_HIGH (zero cooldown drop!)
    const c1 = applyChuuniCutInTrigger(thr, goldenCross, 10_000);
    expect(c1.accepted).toBe(true);
    thr = c1.nextState;

    const c2 = applyChuuniCutInTrigger(thr, recHigh, 10_050);
    expect(c2.accepted).toBe(true);
    expect(c2.nextState.active?.swordVariant).toBe('NEW_HIGH');
    thr = c2.nextState;

    // 1-tick bounce NEEDLE_STAB (46) CANNOT hijack active NEW_HIGH (52)
    expect(applyChuuniCutInTrigger(thr, needleUp, 10_200).accepted).toBe(false);

    // After NEW_HIGH expires, NEW_LOW fires and resists 1-tick bounce NEEDLE_STAB('DOWN') hijack
    const c3 = applyChuuniCutInTrigger(thr, recLow, 12_000);
    expect(c3.accepted).toBe(true);
    expect(c3.nextState.active?.swordVariant).toBe('NEW_LOW');
    thr = c3.nextState;
    expect(applyChuuniCutInTrigger(thr, needleDown, 12_150).accepted).toBe(false);

    // Major LIMIT_UP_SEAL (85) still preempts NEW_LOW cleanly
    const c4 = applyChuuniCutInTrigger(thr, bullMajor, 12_300);
    expect(c4.accepted).toBe(true);
    expect(c4.nextState.active?.mode).toBe('BULL_DOMAIN');
    thr = c4.nextState;

    // Right after BULL_DOMAIN ends (inside CHUUNI_SWORD_POST_MAJOR_QUIET_MS),
    // lightweight GOLDEN_CROSS is still blocked, while dedicated NEW_HIGH still displays cleanly!
    const insideQuiet = thr.active!.expiresAt + Math.min(200, CHUUNI_SWORD_POST_MAJOR_QUIET_MS - 100);
    expect(applyChuuniCutInTrigger(thr, goldenCross, insideQuiet).accepted).toBe(false);
    const hiAfterMajor = applyChuuniCutInTrigger(
      thr,
      resolveKLineVfxChuuniCutIn({ kind: 'RECORD_BREAK', recordKind: 'NEW_HIGH' }, insideQuiet)!,
      insideQuiet
    );
    expect(hiAfterMajor.accepted).toBe(true);
    expect(hiAfterMajor.nextState.active?.swordVariant).toBe('NEW_HIGH');
  });

  it('enforces full-width audience floor (0px right gutter), 买涨/买跌 floor camp copy, and enlarged low-bitrate phone canvas typography', () => {
    const stageDir = path.dirname(fileURLToPath(import.meta.url));
    const floorSrc = fs.readFileSync(path.join(stageDir, 'TradingFloorCanvas.tsx'), 'utf8');
    const klineSrc = fs.readFileSync(path.join(stageDir, 'KLineCanvas.tsx'), 'utf8');
    const extrasSrc = fs.readFileSync(path.join(stageDir, 'klineVfxExtras.ts'), 'utf8');

    // 1. TradingFloorCanvas: 0px dead right gutter, removed 避让区, clear 买涨/买跌 copy, enlarged typography
    expect(floorSrc).toContain('const VERTICAL_RIGHT_GUTTER = 0;');
    expect(floorSrc).not.toContain('避让区');
    expect(floorSrc).toContain('🔥 买涨扣1');
    expect(floorSrc).toContain('⚡ 买跌扣2');
    expect(floorSrc).toContain('关注后发「1」买涨上车');
    expect(floorSrc).toContain('直接发「1」买涨上车');
    expect(floorSrc).toContain('关注后发「2」买跌上车');
    expect(floorSrc).toContain('直接发「2」买跌上车');
    expect(floorSrc).toContain('🛵 送外卖中');
    expect(floorSrc).toContain("'点赞加速'");
    expect(floorSrc).toContain('👀 围观');
    expect(floorSrc).toContain("'关注后发弹幕'");
    expect(floorSrc).toContain("'发弹幕即开玩'");
    expect(floorSrc).toContain("'首次发弹幕即送1,000分'");
    expect(floorSrc).toContain('!isFollowRewardBubble &&\n            snap.requireFollowToTrade &&');
    expect(floorSrc).toContain('`+${bullOverflow}人买涨`');
    expect(floorSrc).toContain('`+${bearOverflow}人买跌`');
    expect(floorSrc).toContain("ctx.font = '900 26px \"PingFang SC\", sans-serif';");
    expect(floorSrc).toContain("ctx.font = '900 27px \"Inter\", \"PingFang SC\", sans-serif';");
    expect(floorSrc).toContain("ctx.font = '900 21px \"PingFang SC\", sans-serif';");
    expect(floorSrc).toContain("'900 17px \"PingFang SC\", sans-serif'");
    expect(floorSrc).toContain("ctx.font = '900 17.5px \"PingFang SC\", sans-serif';");

    // 2. KLineCanvas: enlarged low-bitrate typography & non-overlapping top-left radar (< x=316)
    expect(klineSrc).toContain('const radarX = 36;');
    expect(klineSrc).toContain("ctx.font = '900 18.5px \"PingFang SC\", sans-serif';");
    expect(klineSrc).toContain("ctx.font = '900 15px \"PingFang SC\", sans-serif';");
    expect(klineSrc).toContain("ctx.font = '900 16.5px \"Inter\", \"PingFang SC\", monospace';");
    expect(klineSrc).toContain("ctx.font = '900 20px \"Inter\", monospace';");
    expect(klineSrc).toContain("ctx.font = '900 16px \"PingFang SC\", monospace';");
    expect(klineSrc).toContain("ctx.font = '900 17.5px \"PingFang SC\", sans-serif';");
    expect(klineSrc).toContain("ctx.font = '900 17.5px \"Inter\", \"PingFang SC\", sans-serif';");
    expect(klineSrc).toContain("ctx.font = '900 16px \"PingFang SC\", sans-serif';");

    // 3. klineVfxExtras: enlarged crossover & streak callouts
    expect(extrasSrc).toContain("'900 19px \"PingFang SC\", sans-serif'");
    expect(extrasSrc).toContain("'900 17.5px \"PingFang SC\", sans-serif'");
    expect(extrasSrc).toContain("ctx.font = '900 18.5px \"PingFang SC\", sans-serif';");

    // 4. getTrendChipStyle preserves chart direction labels & chroma-safe Cyan on DOWNTREND
    expect(getTrendChipStyle({ trendDirection: 'UPTREND' }, false).label).toBe('▲ 上冲');
    const downDark = getTrendChipStyle({ trendDirection: 'DOWNTREND' }, false);
    const downChroma = getTrendChipStyle({ trendDirection: 'DOWNTREND' }, true);
    expect(downDark.label).toBe('▼ 下压');
    expect(downChroma.label).toBe('▼ 下压');
    expect(downChroma.text).toBe('#67E8F9');
  });
});
