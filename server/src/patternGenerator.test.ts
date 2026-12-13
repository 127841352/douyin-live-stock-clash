import { describe, expect, it } from 'vitest';
import {
  STOCK_CATALOG,
  TECHNICAL_PATTERN_CATALOG,
  TIMING,
  containsForbiddenStageText,
} from '@livestock/shared';
import { MarketEngine } from './marketEngine.js';
import {
  ARCADE_PATTERN_COPY,
  PATTERN_OFFSET_SCALE,
  PatternGenerator,
  getHarmonizedPatternCatalog,
} from './patternGenerator.js';

const ZERO_NOISE_RNG = () => 0.5;
const MAIN_STOCK = STOCK_CATALOG.find((s) => s.board === 'MAIN')!;
const CHINEXT_STOCK = STOCK_CATALOG.find((s) => s.board === 'CHINEXT')!;

describe('PatternGenerator — all 12 standard TA patterns & candlestick wick physics', () => {
  it('supports triggering and completing every single one of the 12 TA patterns with clean HUD text', () => {
    expect(TECHNICAL_PATTERN_CATALOG).toHaveLength(12);

    for (const def of TECHNICAL_PATTERN_CATALOG) {
      const gen = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, def.id);
      const initial = gen.state;

      expect(initial.id).toBe(def.id);
      expect(initial.name).toBe(ARCADE_PATTERN_COPY[def.id].name);
      expect(initial.category).toBe(def.category);
      expect(initial.supportPrice).toBeLessThan(initial.resistancePrice);
      expect(initial.startCandleIndex).toBe(0);
      expect(initial.durationCandles).toBe(def.durationCandles);
      expect(initial.geometryLines?.length).toBeGreaterThanOrEqual(2);
      expect(initial.keypoints?.length).toBeGreaterThanOrEqual(2);
      for (const kp of initial.keypoints ?? []) {
        expect(containsForbiddenStageText(kp.label)).toBe(false);
        expect(Number.isFinite(kp.price)).toBe(true);
      }
      expect(containsForbiddenStageText(initial.name)).toBe(false);
      expect(containsForbiddenStageText(initial.stageLabel)).toBe(false);
      expect(containsForbiddenStageText(initial.taComment)).toBe(false);

      let price = 100.0;
      let sawBreakout = false;
      let sawPulse = false;
      let sawReachedKeypoint = false;
      const totalTicks = def.durationCandles * TIMING.CANDLE_TICKS;

      for (let t = 0; t < totalTicks; t++) {
        const out = gen.tick(price, t % TIMING.CANDLE_TICKS);
        price = Math.max(90, Math.min(110, price * (1 + out.autonomousReturn * 0.6)));
        if (out.breakoutTriggered) sawBreakout = true;
        if (out.state.signalJustTriggered) sawPulse = true;
        if (out.state.keypoints?.some((kp) => kp.reached)) sawReachedKeypoint = true;
        expect(containsForbiddenStageText(out.state.stageLabel)).toBe(false);
        expect(containsForbiddenStageText(out.state.taComment)).toBe(false);
        if (out.state.outcomeReason) {
          expect(containsForbiddenStageText(out.state.outcomeReason)).toBe(false);
        }
      }

      expect(sawBreakout, `Pattern ${def.id} should fire breakoutTriggered`).toBe(true);
      expect(sawPulse, `Pattern ${def.id} should light signalJustTriggered`).toBe(true);
      expect(sawReachedKeypoint, `Pattern ${def.id} should mark reached keypoints`).toBe(true);
      // Should seamlessly transition to a new non-identical act after completion
      expect(gen.state.id).not.toBe(def.id);
    }
  });

  it('supports Host Console triggerPattern() mid-session and resets progress cleanly', () => {
    const gen = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'BOX_CONSOLIDATION');
    for (let i = 0; i < 40; i++) {
      gen.tick(100.5, i % TIMING.CANDLE_TICKS);
    }
    expect(gen.state.progress).toBeGreaterThan(0.1);

    const switched = gen.triggerPattern('W_BOTTOM', 101.2, 0.1);
    expect(switched.id).toBe('W_BOTTOM');
    expect(switched.progress).toBe(0);
    expect(switched.outcome).toBe('PENDING');
    expect(switched.outcomeReason).toBeUndefined();
    expect(switched.outcomePrice).toBeUndefined();
    expect(switched.outcomeCandleIndex).toBeUndefined();
    expect(switched.necklinePrice).toBeDefined();
    expect(switched.supportPrice).toBeLessThan(switched.resistancePrice);
  });

  it('injects dramatic needle wicks (>=2.2% on MAIN ±10%, >=4.2% on CHINEXT ±20%) on GOLDEN_NEEDLE & UPPER_SHADOW_REJECT', () => {
    const t0 = 1_700_000_000_000;

    for (const [stock, minWick] of [
      [MAIN_STOCK, 0.022],
      [CHINEXT_STOCK, 0.042],
    ] as const) {
      // 1. GOLDEN_NEEDLE -> dramatic lower shadow below candlestick body in an active room
      const needleEngine = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'GOLDEN_NEEDLE',
      });
      needleEngine.setActiveHoldersTelemetry(12, 8, 12_000, 8_000);
      let now = t0;
      let maxLowerWickRatio = 0;
      for (let i = 0; i < 14 * TIMING.CANDLE_TICKS; i++) {
        now += TIMING.TICK_MS;
        needleEngine.tick(now, 'MORNING_SESSION');
      }
      for (const c of needleEngine.candles) {
        const bodyLow = Math.min(c.open, c.close);
        const lowerWickRatio = (bodyLow - c.low) / Math.max(0.01, bodyLow);
        if (lowerWickRatio > maxLowerWickRatio) maxLowerWickRatio = lowerWickRatio;
      }
      expect(
        maxLowerWickRatio,
        `GOLDEN_NEEDLE lower wick on ${stock.board} should be >= ${minWick}`
      ).toBeGreaterThanOrEqual(minWick);

      // 2. UPPER_SHADOW_REJECT -> dramatic upper shadow above candlestick body in an active room
      const rejectEngine = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'UPPER_SHADOW_REJECT',
      });
      rejectEngine.setActiveHoldersTelemetry(12, 8, 12_000, 8_000);
      now = t0;
      let maxUpperWickRatio = 0;
      for (let i = 0; i < 14 * TIMING.CANDLE_TICKS; i++) {
        now += TIMING.TICK_MS;
        rejectEngine.tick(now, 'MORNING_SESSION');
      }
      for (const c of rejectEngine.candles) {
        const bodyHigh = Math.max(c.open, c.close);
        const upperWickRatio = (c.high - bodyHigh) / Math.max(0.01, bodyHigh);
        if (upperWickRatio > maxUpperWickRatio) maxUpperWickRatio = upperWickRatio;
      }
      expect(
        maxUpperWickRatio,
        `UPPER_SHADOW_REJECT upper wick on ${stock.board} should be >= ${minWick}`
      ).toBeGreaterThanOrEqual(minWick);
    }
  });

  it('animates GOLDEN_NEEDLE & UPPER_SHADOW_REJECT progressively across all 12 ticks (stab ticks 0..5, snap-back ticks 6..11, zero tick-2 teleport)', () => {
    const t0 = 1_700_000_000_000;

    for (const patternId of ['GOLDEN_NEEDLE', 'UPPER_SHADOW_REJECT'] as const) {
      const isLower = patternId === 'GOLDEN_NEEDLE';

      // 1. Direct PatternGenerator pulse & progressive tip bias verification on a climax needle candle
      const gen = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, patternId);
      let genPrice = 100.0;
      for (let c = 0; c < 6; c++) {
        const pulses: number[] = [];
        const biases: number[] = [];
        for (let t = 0; t < TIMING.CANDLE_TICKS; t++) {
          const out = gen.tick(genPrice, t);
          genPrice = Math.max(90, Math.min(110, genPrice * (1 + out.autonomousReturn * 0.6)));
          pulses.push(out.intrabarPulseReturn);
          biases.push(isLower ? out.lowerWickBias : out.upperWickBias);
        }
        if (c === 5) {
          for (let t = 0; t <= 5; t++) {
            expect(isLower ? pulses[t] < 0 : pulses[t] > 0).toBe(true);
            if (t > 0) {
              expect(biases[t]).toBeGreaterThan(biases[t - 1]);
            }
          }
          for (let t = 6; t <= 11; t++) {
            expect(isLower ? pulses[t] > 0 : pulses[t] < 0).toBe(true);
          }
        }
      }

      // 2. Full 12-tick MarketEngine trajectory check on BOTH MAIN (±10%) and CHINEXT (±20%)
      for (const [stock, minWick] of [
        [MAIN_STOCK, 0.022],
        [CHINEXT_STOCK, 0.042],
      ] as const) {
        const engine = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
          preseedCandles: 0,
          initialPatternId: patternId,
        });
        engine.setActiveHoldersTelemetry(12, 8, 12_000, 8_000);
        let now = t0;
        let climaxNeedleVerified = false;

        for (let c = 0; c < 10; c++) {
          const openPrice = engine.activeCandle.open;
          const tickPrices: number[] = [];
          const tickExtremes: number[] = [];

          for (let t = 0; t < TIMING.CANDLE_TICKS; t++) {
            now += TIMING.TICK_MS;
            engine.tick(now, 'MORNING_SESSION');
            const snap =
              t === TIMING.CANDLE_TICKS - 1
                ? engine.candles[engine.candles.length - 1]
                : engine.activeCandle;
            tickPrices.push(engine.currentPrice);
            tickExtremes.push(isLower ? snap.low : snap.high);
          }

          if (c === 5 || c === 6) {
            const closed = engine.candles[engine.candles.length - 1];
            const totalWickFromOpen = isLower ? openPrice - closed.low : closed.high - openPrice;
            const cumulativeExt = tickExtremes.map((v) =>
              isLower ? openPrice - v : v - openPrice
            );
            const perTickDeltas = cumulativeExt.map((v, i) =>
              i === 0 ? v : v - cumulativeExt[i - 1]
            );
            const extendingTicks = perTickDeltas.slice(0, 6).filter((d) => d > 0.01).length;
            const maxSingleTickShare =
              Math.max(...perTickDeltas) / Math.max(1e-6, totalWickFromOpen);
            const tick2Share = perTickDeltas[2] / Math.max(1e-6, totalWickFromOpen);

            const midPrices = tickPrices.slice(1, 6);
            const closePrice = closed.close;

            // Wick extends progressively across multiple stab ticks — NEVER teleporting on tick 2!
            expect(
              extendingTicks,
              `${patternId} ${stock.board} candle ${c} extending ticks`
            ).toBeGreaterThanOrEqual(5);
            expect(
              maxSingleTickShare,
              `${patternId} ${stock.board} candle ${c} max single-tick wick share`
            ).toBeLessThan(0.45);
            expect(
              tick2Share,
              `${patternId} ${stock.board} candle ${c} tick-2 share (no teleport)`
            ).toBeLessThan(0.45);

            if (isLower) {
              const minPriceMid = Math.min(...midPrices);
              expect(
                minPriceMid,
                `${patternId} ${stock.board} candle ${c} live dip ticks 1..5`
              ).toBeLessThan(openPrice * (1 - 0.008));
              expect(
                closePrice,
                `${patternId} ${stock.board} candle ${c} live snap-back ticks 6..11`
              ).toBeGreaterThan(minPriceMid * (1 + 0.006));
              const bodyLow = Math.min(closed.open, closed.close);
              const lowerWickRatio = (bodyLow - closed.low) / Math.max(0.01, bodyLow);
              if (lowerWickRatio >= minWick) climaxNeedleVerified = true;
            } else {
              const maxPriceMid = Math.max(...midPrices);
              expect(
                maxPriceMid,
                `${patternId} ${stock.board} candle ${c} live spike ticks 1..5`
              ).toBeGreaterThan(openPrice * (1 + 0.008));
              expect(
                closePrice,
                `${patternId} ${stock.board} candle ${c} live rejection ticks 6..11`
              ).toBeLessThan(maxPriceMid * (1 - 0.006));
              const bodyHigh = Math.max(closed.open, closed.close);
              const upperWickRatio = (closed.high - bodyHigh) / Math.max(0.01, bodyHigh);
              if (upperWickRatio >= minWick) climaxNeedleVerified = true;
            }
          }
        }

        expect(
          climaxNeedleVerified,
          `${patternId} on ${stock.board} should carve a climax shadow >= ${minWick}`
        ).toBe(true);
      }
    }
  });

  it('tracks active-room autonomous pattern amplitude >= 0.85 across all 12 patterns, dampens 0-viewer empty rooms gently, and aligns live geometryLines to pre-seeded candle index', () => {
    const t0 = 1_700_000_000_000;

    // Verify startCandleIndex aligns to 15 when 15 candles are pre-seeded
    const seeded = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
      preseedCandles: 15,
      initialPatternId: 'ASCENDING_TRIANGLE',
    });
    expect(seeded.patternState.startCandleIndex).toBe(15);
    expect(seeded.patternState.durationCandles).toBe(16);
    expect(seeded.patternState.geometryLines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'RESIST_TREND' }),
        expect.objectContaining({ role: 'SUPPORT_TREND' }),
      ])
    );
    for (const line of seeded.patternState.geometryLines ?? []) {
      expect(line.x1Index).toBeGreaterThanOrEqual(15);
      expect(line.x2Index).toBeGreaterThan(line.x1Index);
    }

    // Verify all 12 patterns achieve >= 0.85 fidelity in an active room, while 0-viewer rooms stay gently moderated
    for (const def of TECHNICAL_PATTERN_CATALOG) {
      const activeEng = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: def.id,
      });
      activeEng.setActiveHoldersTelemetry(14, 10, 14_000, 10_000);
      const quietEng = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: def.id,
      });
      const totalTicks = def.durationCandles * TIMING.CANDLE_TICKS;
      let now = t0;
      let minActive = Infinity;
      let maxActive = -Infinity;
      let minQuiet = Infinity;
      let maxQuiet = -Infinity;
      for (let t = 0; t < totalTicks; t++) {
        now += TIMING.TICK_MS;
        activeEng.tick(now, 'MORNING_SESSION');
        quietEng.tick(now, 'MORNING_SESSION');
        const activeRatio =
          (activeEng.currentPrice - activeEng.prevClose) /
          (activeEng.prevClose * MAIN_STOCK.limitPct);
        const quietRatio =
          (quietEng.currentPrice - quietEng.prevClose) / (quietEng.prevClose * MAIN_STOCK.limitPct);
        if (activeRatio < minActive) minActive = activeRatio;
        if (activeRatio > maxActive) maxActive = activeRatio;
        if (quietRatio < minQuiet) minQuiet = quietRatio;
        if (quietRatio > maxQuiet) maxQuiet = quietRatio;
      }
      const wpOffsets = def.waypoints.map((w) => w.offsetLimitRatio);
      const moderatedIdealSpan =
        (Math.max(...wpOffsets) - Math.min(...wpOffsets)) * PATTERN_OFFSET_SCALE;
      const activeSpan = maxActive - minActive;
      const quietSpan = maxQuiet - minQuiet;
      expect(
        activeSpan / Math.max(0.01, moderatedIdealSpan),
        `active-room moderated amplitude ratio for ${def.id}`
      ).toBeGreaterThanOrEqual(0.85);
      expect(
        quietSpan,
        `0-viewer quiet room should be calmer than active room for ${def.id}`
      ).toBeLessThan(activeSpan * 0.6);
      expect(
        quietSpan,
        `0-viewer quiet room should stay alive (non-flat) for ${def.id}`
      ).toBeGreaterThan(0.05);
    }
  });

  it('emits textbook TA volumeRegime (0.22..2.5): 放量突破 vs 无量上涨/缩量收敛 across all 12 patterns', () => {
    for (const def of TECHNICAL_PATTERN_CATALOG) {
      const gen = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, def.id);
      const totalTicks = def.durationCandles * TIMING.CANDLE_TICKS;
      let price = 100.0;
      let breakoutTicks = 0;
      let seenBreakout = false;

      const mTopRightTopRegimes: number[] = [];
      const hsTopRightShoulderRegimes: number[] = [];
      const quietBoxTriRegimes: number[] = [];
      const bottomPullbackRegimes: number[] = [];
      const staircasePauseRegimes: number[] = [];
      const highEnergyNonPulseRegimes: number[] = [];

      for (let t = 0; t < totalTicks; t++) {
        const out = gen.tick(price, t % TIMING.CANDLE_TICKS);
        price = Math.max(90, Math.min(110, price * (1 + out.autonomousReturn * 0.6)));
        const p = out.state.progress;
        const vr = out.volumeRegime;

        expect(Number.isFinite(vr)).toBe(true);
        expect(vr, `${def.id} @ ${p} bounds`).toBeGreaterThanOrEqual(0.22);
        expect(vr, `${def.id} @ ${p} bounds`).toBeLessThanOrEqual(2.5);

        if (out.breakoutTriggered) {
          seenBreakout = true;
        }

        const inPulse = out.breakoutTriggered || out.state.signalJustTriggered;
        if (inPulse) {
          breakoutTicks += 1;
          expect(vr, `${def.id} breakout pulse @ ${p}`).toBeGreaterThanOrEqual(1.85);
          expect(vr, `${def.id} breakout pulse @ ${p}`).toBeLessThanOrEqual(2.35);
        } else if (out.volatilityScale >= 1.15) {
          highEnergyNonPulseRegimes.push(vr);
          expect(vr, `${def.id} high-energy leg @ ${p}`).toBeGreaterThanOrEqual(1.45);
          expect(vr, `${def.id} high-energy leg @ ${p}`).toBeLessThanOrEqual(2.1);
        }

        if (def.id === 'M_TOP' && p >= 0.45 && p <= 0.72) {
          mTopRightTopRegimes.push(vr);
          expect(vr, `M_TOP 无量上涨 @ ${p}`).toBeGreaterThanOrEqual(0.28);
          expect(vr, `M_TOP 无量上涨 @ ${p}`).toBeLessThanOrEqual(0.44);
        }

        if (def.id === 'HEAD_SHOULDERS_TOP' && p >= 0.55 && p <= 0.78) {
          hsTopRightShoulderRegimes.push(vr);
          expect(vr, `HEAD_SHOULDERS_TOP 无量反抽 @ ${p}`).toBeGreaterThanOrEqual(0.3);
          expect(vr, `HEAD_SHOULDERS_TOP 无量反抽 @ ${p}`).toBeLessThanOrEqual(0.46);
        }

        if (
          (def.id === 'BOX_CONSOLIDATION' || def.id === 'SYMMETRICAL_TRIANGLE') &&
          p >= 0.25 &&
          p <= 0.78
        ) {
          quietBoxTriRegimes.push(vr);
          expect(vr, `${def.id} 缩量收敛 @ ${p}`).toBeGreaterThanOrEqual(0.32);
          expect(vr, `${def.id} 缩量收敛 @ ${p}`).toBeLessThanOrEqual(0.55);
        }

        if (
          (def.id === 'W_BOTTOM' || def.id === 'HEAD_SHOULDERS_BOTTOM') &&
          !seenBreakout &&
          out.volatilityScale <= 0.9
        ) {
          bottomPullbackRegimes.push(vr);
          expect(vr, `${def.id} 缩量回踩 @ ${p}`).toBeGreaterThanOrEqual(0.34);
          expect(vr, `${def.id} 缩量回踩 @ ${p}`).toBeLessThanOrEqual(0.58);
        }

        if (def.id === 'BULL_STAIRCASE' && out.volatilityScale <= 0.92) {
          staircasePauseRegimes.push(vr);
          expect(vr, `BULL_STAIRCASE 缩量整固 @ ${p}`).toBeGreaterThanOrEqual(0.38);
          expect(vr, `BULL_STAIRCASE 缩量整固 @ ${p}`).toBeLessThanOrEqual(0.58);
        }
      }

      expect(breakoutTicks, `${def.id} should emit breakout pulse volume`).toBeGreaterThan(0);
      if (def.id === 'M_TOP') expect(mTopRightTopRegimes.length).toBeGreaterThan(20);
      if (def.id === 'HEAD_SHOULDERS_TOP') expect(hsTopRightShoulderRegimes.length).toBeGreaterThan(20);
      if (def.id === 'BOX_CONSOLIDATION' || def.id === 'SYMMETRICAL_TRIANGLE') {
        expect(quietBoxTriRegimes.length).toBeGreaterThan(40);
      }
      if (def.id === 'W_BOTTOM' || def.id === 'HEAD_SHOULDERS_BOTTOM') {
        expect(bottomPullbackRegimes.length).toBeGreaterThan(15);
      }
      if (def.id === 'BULL_STAIRCASE') expect(staircasePauseRegimes.length).toBeGreaterThan(30);
      if (def.id === 'GOLDEN_NEEDLE' || def.id === 'UPPER_SHADOW_REJECT' || def.id === 'DEEP_V_REVERSAL') {
        expect(highEnergyNonPulseRegimes.length).toBeGreaterThan(15);
      }
    }
  });

  describe('3-stage real-price pattern lifecycle evaluation (PENDING -> SUCCESS | FAILED)', () => {
    it('confirms W_BOTTOM breakout above neckline as SUCCESS and locks outcome until rotation', () => {
      const gen = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'W_BOTTOM', 10);
      expect(gen.state.outcome).toBe('PENDING');
      expect(gen.state.outcomeReason).toBeUndefined();

      let price = 100.0;
      let successState: ReturnType<PatternGenerator['tick']>['state'] | undefined;
      const totalTicks = gen.definition.durationCandles * TIMING.CANDLE_TICKS;

      for (let t = 0; t < totalTicks; t++) {
        const candleIndex = 10 + Math.floor(t / TIMING.CANDLE_TICKS);
        const out = gen.tick(price, t % TIMING.CANDLE_TICKS, candleIndex);
        price = Math.max(90, Math.min(110, price * (1 + out.autonomousReturn * 0.6)));
        if (!successState && out.state.outcome === 'SUCCESS') {
          successState = out.state;
        }
        if (successState && out.state.id === 'W_BOTTOM') {
          expect(out.state.outcome).toBe('SUCCESS');
          expect(out.state.outcomeReason).toBe('冲破中线确认');
        }
      }

      expect(successState).toBeDefined();
      expect(successState?.outcome).toBe('SUCCESS');
      expect(successState?.outcomeReason).toBe('冲破中线确认');
      expect(successState?.outcomePrice).toBeGreaterThanOrEqual(successState!.necklinePrice!);
      expect(successState?.outcomeCandleIndex).toBeGreaterThanOrEqual(10);
      expect(containsForbiddenStageText(successState!.outcomeReason!)).toBe(false);
    });

    it('invalidates W_BOTTOM early when hammered below support, lingers 16 ticks (~4s), suppresses breakout, and rotates cleanly', () => {
      const gen = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'W_BOTTOM', 5);
      const totalTicks = gen.definition.durationCandles * TIMING.CANDLE_TICKS;
      const failTriggerTick = Math.ceil(totalTicks * 0.32); // early progress ~0.32

      let failedAtTick = -1;
      let rotatedAtTick = -1;
      let sawBreakoutWhileFailed = false;
      let failedState: ReturnType<PatternGenerator['tick']>['state'] | undefined;

      for (let t = 0; t < totalTicks; t++) {
        const candleIndex = 5 + Math.floor(t / TIMING.CANDLE_TICKS);
        // Before trigger tick stay near neutral; at trigger tick hammer well below support - 10% span
        const livePrice = t >= failTriggerTick ? 94.5 : 99.2;
        const out = gen.tick(livePrice, t % TIMING.CANDLE_TICKS, candleIndex);

        if (failedAtTick === -1 && out.state.outcome === 'FAILED') {
          failedAtTick = t;
          failedState = out.state;
        }
        if (failedAtTick !== -1 && out.state.id === 'W_BOTTOM') {
          expect(out.state.outcome).toBe('FAILED');
          expect(out.state.outcomeReason).toBe('防线失守打断');
          if (out.breakoutTriggered || out.state.signalJustTriggered) {
            sawBreakoutWhileFailed = true;
          }
          // Frozen keypoints never claim breakout was reached after early failure
          expect(out.state.keypoints?.some((kp) => kp.kind === 'BREAKOUT' && kp.reached)).toBe(
            false
          );
        }
        if (failedAtTick !== -1 && gen.state.id !== 'W_BOTTOM') {
          rotatedAtTick = t;
          break;
        }
      }

      expect(failedAtTick).toBe(failTriggerTick);
      expect(failedState?.outcomeReason).toBe('防线失守打断');
      expect(failedState?.outcomePrice).toBe(94.5);
      expect(failedState?.outcomeCandleIndex).toBe(5 + Math.floor(failTriggerTick / TIMING.CANDLE_TICKS));
      expect(containsForbiddenStageText(failedState!.outcomeReason!)).toBe(false);
      expect(sawBreakoutWhileFailed).toBe(false);
      // Lingers for exactly 16 ticks (4.0s) so shatter animation completes before rotating
      expect(rotatedAtTick - failedAtTick).toBe(16);
      expect(gen.state.id).not.toBe('W_BOTTOM');
      expect(gen.state.outcome).toBe('PENDING');
      expect(gen.state.outcomeReason).toBeUndefined();
    });

    it('confirms M_TOP breakdown as SUCCESS and invalidates M_TOP when squeezed above resistance (阻力反破逼空)', () => {
      // 1. Healthy M_TOP breakdown -> SUCCESS
      const okGen = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'M_TOP');
      let price = 100.0;
      let okOutcome: ReturnType<PatternGenerator['tick']>['state'] | undefined;
      for (let t = 0; t < okGen.definition.durationCandles * TIMING.CANDLE_TICKS; t++) {
        const out = okGen.tick(price, t % TIMING.CANDLE_TICKS);
        price = Math.max(90, Math.min(110, price * (1 + out.autonomousReturn * 0.6)));
        if (!okOutcome && out.state.outcome === 'SUCCESS') {
          okOutcome = out.state;
        }
      }
      expect(okOutcome?.outcome).toBe('SUCCESS');
      expect(okOutcome?.outcomeReason).toBe('压穿中线确认');
      expect(okOutcome?.outcomePrice).toBeLessThanOrEqual(okOutcome!.necklinePrice!);
      expect(containsForbiddenStageText(okOutcome!.outcomeReason!)).toBe(false);

      // 2. Squeezed M_TOP above resistance + 10% span -> FAILED ('顶线冲破反转') & rotates after 16 ticks
      const squeezeGen = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'M_TOP');
      const triggerTick = Math.ceil(squeezeGen.definition.durationCandles * TIMING.CANDLE_TICKS * 0.3);
      let failTick = -1;
      let rotateTick = -1;
      let failReason: string | undefined;

      for (let t = 0; t < 192; t++) {
        const livePrice = t >= triggerTick ? 105.5 : 100.5;
        const out = squeezeGen.tick(livePrice, t % TIMING.CANDLE_TICKS);
        if (failTick === -1 && out.state.outcome === 'FAILED') {
          failTick = t;
          failReason = out.state.outcomeReason;
        }
        if (failTick !== -1 && squeezeGen.state.id !== 'M_TOP') {
          rotateTick = t;
          break;
        }
      }

      expect(failTick).toBe(triggerTick);
      expect(failReason).toBe('顶线冲破反转');
      expect(containsForbiddenStageText(failReason!)).toBe(false);
      expect(rotateTick - failTick).toBe(16);
      expect(squeezeGen.state.outcome).toBe('PENDING');
    });

    it('protects GOLDEN_NEEDLE & UPPER_SHADOW_REJECT healthy intra-candle stabs from false-failing themselves', () => {
      // 1. Direct stab-tick guard: ticksInActiveCandle < 6 must NEVER false-fail GOLDEN_NEEDLE or UPPER_SHADOW_REJECT
      const needleGen = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'GOLDEN_NEEDLE');
      const totalNeedleTicks = needleGen.definition.durationCandles * TIMING.CANDLE_TICKS;
      const stabStart = Math.ceil(totalNeedleTicks * 0.25);
      for (let t = 0; t < stabStart; t++) {
        needleGen.tick(99.5, t % TIMING.CANDLE_TICKS);
      }
      for (let tickInCandle = 0; tickInCandle < 6; tickInCandle++) {
        const out = needleGen.tick(94.0, tickInCandle);
        expect(out.state.outcome, `GOLDEN_NEEDLE tick ${tickInCandle} must not false-fail`).toBe(
          'PENDING'
        );
      }

      const rejectGen = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'UPPER_SHADOW_REJECT');
      const totalRejectTicks = rejectGen.definition.durationCandles * TIMING.CANDLE_TICKS;
      const spikeStart = Math.ceil(totalRejectTicks * 0.25);
      for (let t = 0; t < spikeStart; t++) {
        rejectGen.tick(100.5, t % TIMING.CANDLE_TICKS);
      }
      for (let tickInCandle = 0; tickInCandle < 6; tickInCandle++) {
        const out = rejectGen.tick(106.0, tickInCandle);
        expect(
          out.state.outcome,
          `UPPER_SHADOW_REJECT tick ${tickInCandle} must not false-fail`
        ).toBe('PENDING');
      }

      // 2. Full MarketEngine run on BOTH MAIN (±10%) and CHINEXT (±20%): zero false-fails, confirms SUCCESS!
      const t0 = 1_700_000_000_000;
      for (const stock of [MAIN_STOCK, CHINEXT_STOCK]) {
        for (const patternId of ['GOLDEN_NEEDLE', 'UPPER_SHADOW_REJECT'] as const) {
          const eng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
            preseedCandles: 0,
            initialPatternId: patternId,
          });
          let now = t0;
          let sawFailed = false;
          let sawSuccess = false;
          for (let i = 0; i < 14 * TIMING.CANDLE_TICKS; i++) {
            now += TIMING.TICK_MS;
            eng.tick(now, 'MORNING_SESSION');
            if (eng.patternState.id === patternId) {
              if (eng.patternState.outcome === 'FAILED') sawFailed = true;
              if (eng.patternState.outcome === 'SUCCESS') sawSuccess = true;
            }
          }
          expect(sawFailed, `${patternId} on ${stock.board} must never false-fail`).toBe(false);
          expect(sawSuccess, `${patternId} on ${stock.board} should confirm SUCCESS`).toBe(true);
        }
      }
    });

    it('evaluates NEUTRAL breakouts/expiries, late BULLISH/BEARISH expiries, and non-neckline confirmations with 100% compliant reasons', () => {
      const observedReasons = new Set<string>();

      // 1. BOX_CONSOLIDATION upward breakout -> SUCCESS ('上冲破局冲锋')
      const boxUp = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'BOX_CONSOLIDATION');
      let boxUpState: ReturnType<PatternGenerator['tick']>['state'] | undefined;
      for (let t = 0; t < 192; t++) {
        const p = t >= 110 ? 103.5 : 100.0;
        const out = boxUp.tick(p, t % TIMING.CANDLE_TICKS);
        if (!boxUpState && out.state.outcome === 'SUCCESS') boxUpState = out.state;
      }
      expect(boxUpState?.outcomeReason).toBe('上冲破局冲锋');
      observedReasons.add(boxUpState!.outcomeReason!);

      // 2. SYMMETRICAL_TRIANGLE downward breakdown -> SUCCESS ('下压破局压制')
      const triDown = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'SYMMETRICAL_TRIANGLE');
      let triDownState: ReturnType<PatternGenerator['tick']>['state'] | undefined;
      for (let t = 0; t < 192; t++) {
        const p = t >= 110 ? 95.0 : 99.0;
        const out = triDown.tick(p, t % TIMING.CANDLE_TICKS);
        if (!triDownState && out.state.outcome === 'SUCCESS') triDownState = out.state;
      }
      expect(triDownState?.outcomeReason).toBe('下压破局压制');
      observedReasons.add(triDownState!.outcomeReason!);

      // 3. BOX_CONSOLIDATION trapped inside range until >= 0.94 -> FAILED ('蓄力超时重开')
      const boxFlat = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'BOX_CONSOLIDATION');
      let boxFlatState: ReturnType<PatternGenerator['tick']>['state'] | undefined;
      for (let t = 0; t < 192; t++) {
        const out = boxFlat.tick(100.0, t % TIMING.CANDLE_TICKS);
        if (!boxFlatState && out.state.outcome === 'FAILED') boxFlatState = out.state;
      }
      expect(boxFlatState?.outcomeReason).toBe('蓄力超时重开');
      observedReasons.add(boxFlatState!.outcomeReason!);

      // 4. Late expiry BULLISH (W_BOTTOM stalled below neckline until >= 0.94) -> FAILED ('冲峰乏力重来')
      const wStall = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'W_BOTTOM');
      let wStallState: ReturnType<PatternGenerator['tick']>['state'] | undefined;
      for (let t = 0; t < 192; t++) {
        const out = wStall.tick(99.2, t % TIMING.CANDLE_TICKS);
        if (!wStallState && out.state.outcome === 'FAILED') wStallState = out.state;
      }
      expect(wStallState?.outcomeReason).toBe('冲峰乏力重来');
      observedReasons.add(wStallState!.outcomeReason!);

      // 5. Late expiry BEARISH (M_TOP stalled above neckline until >= 0.94) -> FAILED ('下压受阻重来')
      const mStall = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'M_TOP');
      let mStallState: ReturnType<PatternGenerator['tick']>['state'] | undefined;
      for (let t = 0; t < 192; t++) {
        const out = mStall.tick(100.8, t % TIMING.CANDLE_TICKS);
        if (!mStallState && out.state.outcome === 'FAILED') mStallState = out.state;
      }
      expect(mStallState?.outcomeReason).toBe('下压受阻重来');
      observedReasons.add(mStallState!.outcomeReason!);

      // 6. Non-neckline BULLISH (ASCENDING_TRIANGLE -> '上冲突破确认') & BEARISH (DESCENDING_CHANNEL -> '下压突破确认')
      const ascTri = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'ASCENDING_TRIANGLE');
      let ascState: ReturnType<PatternGenerator['tick']>['state'] | undefined;
      for (let t = 0; t < 192; t++) {
        const out = ascTri.tick(t >= 105 ? 103.5 : 100.8, t % TIMING.CANDLE_TICKS);
        if (!ascState && out.state.outcome === 'SUCCESS') ascState = out.state;
      }
      expect(ascState?.outcomeReason).toBe('上冲突破确认');
      observedReasons.add(ascState!.outcomeReason!);

      const descChan = new PatternGenerator(100.0, 0.1, ZERO_NOISE_RNG, 'DESCENDING_CHANNEL');
      let descState: ReturnType<PatternGenerator['tick']>['state'] | undefined;
      for (let t = 0; t < 216; t++) {
        const out = descChan.tick(t >= 120 ? 96.5 : 99.0, t % TIMING.CANDLE_TICKS);
        if (!descState && out.state.outcome === 'SUCCESS') descState = out.state;
      }
      expect(descState?.outcomeReason).toBe('下压突破确认');
      observedReasons.add(descState!.outcomeReason!);

      // Verify all 11 outcomeReason strings + all 12 harmonized catalog entries pass strict compliance
      const allOutcomeReasons = [
        '冲破中线确认',
        '上冲突破确认',
        '防线失守打断',
        '冲峰乏力重来',
        '压穿中线确认',
        '下压突破确认',
        '顶线冲破反转',
        '下压受阻重来',
        '上冲破局冲锋',
        '下压破局压制',
        '蓄力超时重开',
      ];
      for (const reason of allOutcomeReasons) {
        expect(containsForbiddenStageText(reason), `Outcome reason "${reason}" must be compliant`).toBe(
          false
        );
      }
      expect(getHarmonizedPatternCatalog()).toHaveLength(12);
      expect(observedReasons.size).toBe(7);
    });
  });
});
