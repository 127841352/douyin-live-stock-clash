import { describe, expect, it } from 'vitest';
import {
  ECONOMY,
  GIFT_TIER_RULES,
  STOCK_CATALOG,
  TIMING,
  getMarketEventTemplate,
  resolveGiftEffectRule,
  type StockDefinition,
} from '@livestock/shared';
import { MarketEngine, frontLoadedGiftWeight } from './marketEngine.js';

const MAIN_STOCK: StockDefinition = STOCK_CATALOG.find((s) => s.board === 'MAIN')!;
const CHINEXT_STOCK: StockDefinition = STOCK_CATALOG.find((s) => s.board === 'CHINEXT')!;
const ZERO_NOISE_RNG = () => 0.5;

describe('MarketEngine V2 (60/40 Dual-Driver + Anti-Instaseal + Real OrderFlowTelemetry)', () => {
  it('blends 60% autonomous TA + 40% real order flow and exposes accurate OrderFlowTelemetry', () => {
    const t0 = 1_700_000_000_000;
    const engine = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
      preseedCandles: 0,
      initialPatternId: 'BOX_CONSOLIDATION',
    });

    engine.setActiveHoldersTelemetry(18, 7, 18_500, 6_800);
    engine.recordOrderFlow('BUY', 12_000, true, t0 + 100);
    engine.recordOrderFlow('BUY', 8_000, true, t0 + 150);
    engine.recordOrderFlow('SELL', 5_000, true, t0 + 200);

    engine.tick(t0 + 250, 'MORNING_SESSION');

    const flow = engine.getOrderFlowTelemetry(t0 + 250);
    expect(flow.autonomousWeight).toBe(ECONOMY.AUTONOMOUS_TREND_WEIGHT);
    expect(flow.crowdWeight).toBe(ECONOMY.CROWD_FLOW_WEIGHT);
    expect(flow.windowBuyPower).toBeGreaterThan(flow.windowSellPower);
    expect(flow.windowNetPower).toBeGreaterThan(0);
    expect(flow.buyRatioPct).toBeCloseTo(80, 0);
    expect(flow.sellRatioPct).toBeCloseTo(20, 0);
    expect(flow.buyOrderCount10s).toBe(2);
    expect(flow.sellOrderCount10s).toBe(1);
    expect(flow.activeBuyers).toBe(18);
    expect(flow.activeSellers).toBe(7);
    expect(flow.activeBuyScore).toBe(18_500);
    expect(flow.activeSellScore).toBe(6_800);
    expect(flow.lastCrowdDeltaPct).toBeGreaterThan(0);
    expect(engine.currentPrice).toBeGreaterThan(engine.prevClose);

    // 10s sliding window order counts expire cleanly after 11s
    const after11s = engine.getOrderFlowTelemetry(t0 + 11_500);
    expect(after11s.buyOrderCount10s).toBe(0);
    expect(after11s.sellOrderCount10s).toBe(0);
  });

  it('ANTI-INSTASEAL: a single 嘉年华 MAX from flat creates smooth multi-candle climb and NEVER seals +10%', () => {
    const t0 = 1_700_000_000_000;
    const engine = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
      preseedCandles: 0,
      initialPatternId: 'BOX_CONSOLIDATION',
    });

    const carnivalRule = resolveGiftEffectRule('嘉年华', 30_000, 1);
    expect(carnivalRule.tier).toBe('LEGENDARY');
    expect(carnivalRule.orderMultiplierLabel).toBe('MAX');

    engine.scheduleGiftFlow('BUY', carnivalRule, 1, t0);

    let now = t0;
    let peakChangePct = 0;
    let everSealed = false;
    // Run full 20s gift flow + 5s settle tail (100 ticks = 25s = ~8 candles)
    for (let i = 0; i < 100; i++) {
      now += TIMING.TICK_MS;
      const signals = engine.tick(now, 'MORNING_SESSION');
      if (signals.some((s) => s.type === 'LIMIT_UP_SEAL')) {
        everSealed = true;
      }
      if (engine.changePct > peakChangePct) {
        peakChangePct = engine.changePct;
      }
    }

    // Must produce an impressive multi-candle bullish push (~3%..7%) WITHOUT instasealing +10%!
    expect(everSealed).toBe(false);
    expect(engine.limitStatus.state).toBe('NORMAL');
    expect(engine.currentPrice).toBeLessThan(engine.limitUpPrice);
    expect(peakChangePct).toBeGreaterThan(0.025);
    expect(peakChangePct).toBeLessThan(0.085);
    expect(engine.candles.length).toBeGreaterThanOrEqual(6);
  });

  it('enforces 4-zone progressive elastic soft-cap damping (Zone 1 > Zone 2 > Zone 3 >= Zone 4)', () => {
    const t0 = 1_700_000_000_000;
    const measurePush = (startOffsetPct: number) => {
      const engine = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'BOX_CONSOLIDATION',
      });
      if (startOffsetPct !== 0) {
        engine.nudgePrice({ deltaPct: startOffsetPct }, t0);
      }
      const before = engine.currentPrice;
      engine.recordOrderFlow('BUY', MAIN_STOCK.liquidityDepth * 12, true, t0);
      engine.tick(t0 + 250, 'MORNING_SESSION');
      return (engine.currentPrice - before) / before;
    };

    const gainZone1 = measurePush(0.01); // 10% of limit -> Zone 1 (1.0x)
    const gainZone2 = measurePush(0.065); // 65% of limit -> Zone 2 (0.58x)
    const gainZone3 = measurePush(0.078); // 78% of limit -> Zone 3 (0.37x)
    const gainZone4 = measurePush(0.09); // 90% of limit -> Zone 4 (0.27x)

    expect(gainZone1).toBeGreaterThan(gainZone2);
    expect(gainZone2).toBeGreaterThan(gainZone3);
    expect(gainZone3).toBeGreaterThanOrEqual(gainZone4);
    expect(gainZone4).toBeLessThan(gainZone1 * 0.45);
  });

  it('still allows sustained overwhelming crowd flow to seal +10% ceiling and heavy selling to break it', () => {
    const t0 = 1_700_000_000_000;
    const engine = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
      preseedCandles: 0,
      initialPatternId: 'BULL_STAIRCASE',
    });

    expect(engine.limitUpPrice).toBeCloseTo(110.0, 2);
    expect(engine.limitDownPrice).toBeCloseTo(90.0, 2);

    let sealed = false;
    let now = t0;
    for (let i = 0; i < 180; i++) {
      now += TIMING.TICK_MS;
      engine.recordOrderFlow('BUY', MAIN_STOCK.liquidityDepth * 10, true, now);
      const signals = engine.tick(now, 'MORNING_SESSION');
      if (signals.some((s) => s.type === 'LIMIT_UP_SEAL')) {
        sealed = true;
        break;
      }
    }

    expect(sealed).toBe(true);
    expect(engine.limitStatus.state).toBe('LIMIT_UP');
    expect(engine.currentPrice).toBe(engine.limitUpPrice);

    // Hammer with heavy selling until sealStrength drains to 0 -> BOARD_BROKEN!
    let brokenSignal: { type: string; previousState?: string } | undefined;
    for (let i = 0; i < 80; i++) {
      now += TIMING.TICK_MS;
      engine.recordOrderFlow('SELL', MAIN_STOCK.liquidityDepth * 15, true, now);
      const signals = engine.tick(now, 'MORNING_SESSION');
      const found = signals.find((s) => s.type === 'BOARD_BROKEN');
      if (found) {
        brokenSignal = found;
        break;
      }
    }

    expect(brokenSignal).toBeDefined();
    expect(brokenSignal?.previousState).toBe('LIMIT_UP');
    expect(engine.limitStatus.state).toBe('NORMAL');
    expect(engine.currentPrice).toBeLessThan(engine.limitUpPrice);
  });

  it('detects ±20% CHINEXT FLOOR_TO_CEILING and CEILING_TO_FLOOR reversals via host nudge', () => {
    const t0 = 1_700_000_000_000;
    const engine = new MarketEngine(CHINEXT_STOCK, t0, ZERO_NOISE_RNG);

    expect(engine.limitUpPrice).toBeCloseTo(120.0, 2);
    expect(engine.limitDownPrice).toBeCloseTo(80.0, 2);

    const downSignals = engine.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, t0 + 250);
    expect(downSignals.some((s) => s.type === 'LIMIT_DOWN_SEAL')).toBe(true);

    const breakSignals = engine.nudgePrice({ preset: 'BREAK_BOARD' }, t0 + 500);
    expect(breakSignals).toContainEqual(
      expect.objectContaining({ type: 'BOARD_BROKEN', previousState: 'LIMIT_DOWN' })
    );

    const upSignals = engine.nudgePrice({ preset: 'SEAL_LIMIT_UP' }, t0 + 750);
    expect(upSignals.some((s) => s.type === 'FLOOR_TO_CEILING')).toBe(true);
    expect(engine.limitStatus.isFloorToCeiling).toBe(true);

    const crashSignals = engine.nudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, t0 + 1000);
    expect(crashSignals.some((s) => s.type === 'CEILING_TO_FLOOR')).toBe(true);
    expect(engine.limitStatus.isCeilingToFloor).toBe(true);
  });

  it('aggregates 12 ticks per 3s candle and computes smooth trendFast (5-EMA) & trendSlow (10-EMA)', () => {
    const t0 = 1_700_000_000_000;
    const engine = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
      preseedCandles: 0,
      initialPatternId: 'BULL_STAIRCASE',
    });

    let now = t0;
    for (let c = 0; c < 10; c++) {
      for (let t = 0; t < TIMING.CANDLE_TICKS; t++) {
        now += TIMING.TICK_MS;
        engine.recordOrderFlow('BUY', MAIN_STOCK.liquidityDepth * 0.25, true, now);
        engine.tick(now, 'MORNING_SESSION');
      }
    }

    expect(engine.candles).toHaveLength(10);
    expect(engine.candles[3].trendFast).toBeUndefined();
    expect(engine.candles[4].trendFast).toBeDefined();
    expect(engine.candles[8].trendSlow).toBeUndefined();
    expect(engine.candles[9].trendSlow).toBeDefined();
    expect(engine.trendFast).toBeDefined();
    expect(engine.trendSlow).toBeDefined();
    // In an uptrend, fast EMA stays above or near slow EMA
    expect(engine.trendFast!).toBeGreaterThanOrEqual(engine.trendSlow! - 0.05);
  });

  it('honors midgame_calm_pause freeze and resumes trading after expiry', () => {
    const t0 = 1_700_000_000_000;
    const engine = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG);
    const cbTemplate = getMarketEventTemplate('midgame_calm_pause')!;

    engine.addEvent(cbTemplate, t0, 'host');
    expect(engine.isFrozen(t0 + 1000)).toBe(true);

    const priceBefore = engine.currentPrice;
    engine.recordOrderFlow('BUY', MAIN_STOCK.liquidityDepth * 20, true, t0 + 1500);
    engine.tick(t0 + 2000, 'MIDDAY_EVENT');
    expect(engine.currentPrice).toBe(priceBefore);

    const afterFreeze = t0 + (cbTemplate.freezeMarketSec! + 1) * 1000;
    expect(engine.isFrozen(afterFreeze)).toBe(false);
    engine.recordOrderFlow('BUY', MAIN_STOCK.liquidityDepth * 10, true, afterFreeze);
    engine.tick(afterFreeze, 'MIDDAY_EVENT');
    expect(engine.currentPrice).toBeGreaterThan(priceBefore);
  });

  it('pre-seeds vibrant 15-bar opening candles (22–32% of limit band) with smooth prevClose handoff and realistic volume', () => {
    const t0 = 1_700_000_000_000;
    let seed = 42;
    const rng = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (const stock of [MAIN_STOCK, CHINEXT_STOCK]) {
      const engine = new MarketEngine(stock, t0, rng);
      expect(engine.candles).toHaveLength(15);
      expect(engine.candles[14].close).toBe(engine.prevClose);
      expect(engine.activeCandle.open).toBe(engine.prevClose);

      const maxH = Math.max(...engine.candles.map((c) => c.high));
      const minL = Math.min(...engine.candles.map((c) => c.low));
      const spanRatioOfBand = (maxH - minL) / engine.prevClose / (2 * stock.limitPct);
      expect(spanRatioOfBand).toBeGreaterThanOrEqual(0.22);
      expect(spanRatioOfBand).toBeLessThanOrEqual(0.32);

      const avgVol = engine.candles.reduce((acc, c) => acc + c.volume, 0) / engine.candles.length;
      expect(avgVol).toBeGreaterThanOrEqual(stock.liquidityDepth * 0.12);
      expect(engine.candles.every((c) => c.buyVolume > 0 && c.sellVolume > 0)).toBe(true);
    }
  });

  it('ANTI-INSTASEAL MATRIX: 0/42 single-gift instaseals across T1–T7 @ 0%/+5%/-5% on MAIN & CHINEXT', () => {
    const t0 = 1_700_000_000_000;
    let instaseals = 0;

    for (const stock of [MAIN_STOCK, CHINEXT_STOCK]) {
      for (const offset of [0, 0.05, -0.05]) {
        for (const rule of GIFT_TIER_RULES) {
          const engine = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
            preseedCandles: 0,
            initialPatternId: 'BOX_CONSOLIDATION',
          });
          if (offset !== 0) {
            engine.nudgePrice({ deltaPct: offset }, t0);
          }
          engine.scheduleGiftFlow('BUY', rule, 1, t0);
          let now = t0;
          const totalTicks = Math.ceil(rule.flowDurationMs / TIMING.TICK_MS) + 20;
          for (let i = 0; i < totalTicks; i++) {
            now += TIMING.TICK_MS;
            engine.tick(now, 'MORNING_SESSION');
            if (engine.limitStatus.state !== 'NORMAL') {
              instaseals += 1;
              break;
            }
          }
        }
      }
    }

    expect(instaseals).toBe(0);
  });

  it('15-MINUTE MARATHON STABILITY: scrolls ~300 candles within MAX_CANDLES_VISIBLE (72) and cycles varied TA patterns with zero drift/overflow', () => {
    const t0 = 1_700_000_000_000;
    let seed = 20260900;
    const rng = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const engine = new MarketEngine(CHINEXT_STOCK, t0, rng);
    const seenPatternIds = new Set<string>([engine.patternState.id]);
    let patternTransitions = 0;
    let lastPatternId = engine.patternState.id;

    // 900 seconds = exact 15:00 active battle = 3,600 ticks = 300 candles at 3s/candle
    const activeTicks = Math.round((900 * 1000) / TIMING.TICK_MS);
    let now = t0;
    for (let i = 0; i < activeTicks; i++) {
      now += TIMING.TICK_MS;
      const phase =
        i < 1440 ? 'MORNING_SESSION' : i < 2880 ? 'MIDDAY_EVENT' : 'CLOSING_BELL';
      engine.tick(now, phase);

      expect(Number.isFinite(engine.currentPrice)).toBe(true);
      expect(engine.currentPrice).toBeGreaterThanOrEqual(engine.limitDownPrice);
      expect(engine.currentPrice).toBeLessThanOrEqual(engine.limitUpPrice);
      expect(engine.candles.length).toBeLessThanOrEqual(TIMING.MAX_CANDLES_VISIBLE);

      const curId = engine.patternState.id;
      if (curId !== lastPatternId) {
        patternTransitions += 1;
        seenPatternIds.add(curId);
        lastPatternId = curId;
      }
    }

    // 15 pre-seeded + 300 live candles = 315 activeCandle index, cleanly capped to 72 visible bars
    expect(engine.activeCandle.index).toBe(315);
    expect(engine.candles).toHaveLength(TIMING.MAX_CANDLES_VISIBLE);
    expect(engine.candles[0].index).toBe(315 - TIMING.MAX_CANDLES_VISIBLE);
    expect(engine.candles[engine.candles.length - 1].index).toBe(314);
    expect(Number.isFinite(engine.trendFast)).toBe(true);
    expect(Number.isFinite(engine.trendSlow)).toBe(true);
    expect(engine.patternState.startCandleIndex).toBeGreaterThan(250);
    expect(patternTransitions).toBeGreaterThanOrEqual(14);
    expect(seenPatternIds.size).toBeGreaterThanOrEqual(7);
  });

  it('0-VIEWER 15-MIN AUTONOMOUS TA: calm gentle waves with ZERO limit pins & subdued 3s candle ranges on BOTH #01 (±20%) & #02 (±10%)', () => {
    const t0 = 1_700_000_000_000;
    const activeTicks = Math.round((900 * 1000) / TIMING.TICK_MS);

    for (const [stock, maxAvgRange, minSpan, maxSpan] of [
      [CHINEXT_STOCK, 0.0055, 0.025, 0.13],
      [MAIN_STOCK, 0.004, 0.018, 0.085],
    ] as const) {
      let seed = stock.code === '#01' ? 20261211 : 20261212;
      const rng = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };

      const engine = new MarketEngine(stock, t0, rng);
      let now = t0;
      let limitTicks = 0;
      let minPct = 0;
      let maxPct = 0;
      let lastCandleIdx = engine.activeCandle.index;
      const candleRanges: number[] = [];

      for (let i = 0; i < activeTicks; i++) {
        now += TIMING.TICK_MS;
        const phase = i < 1440 ? 'MORNING_SESSION' : i < 2880 ? 'MIDDAY_EVENT' : 'CLOSING_BELL';
        engine.tick(now, phase);
        if (engine.limitStatus.state !== 'NORMAL') limitTicks += 1;
        if (engine.changePct < minPct) minPct = engine.changePct;
        if (engine.changePct > maxPct) maxPct = engine.changePct;

        if (engine.activeCandle.index !== lastCandleIdx) {
          lastCandleIdx = engine.activeCandle.index;
          const closed = engine.candles[engine.candles.length - 1];
          if (closed) {
            candleRanges.push((closed.high - closed.low) / Math.max(0.01, closed.open));
          }
        }
      }

      const avgCandleRange =
        candleRanges.reduce((acc, v) => acc + v, 0) / Math.max(1, candleRanges.length);
      const totalSpan = maxPct - minPct;

      expect(limitTicks, `0-viewer ${stock.code} limit pins`).toBe(0);
      expect(totalSpan, `0-viewer ${stock.code} should stay alive (not flat)`).toBeGreaterThan(
        minSpan
      );
      expect(totalSpan, `0-viewer ${stock.code} should stay calm (no wild surge/crash)`).toBeLessThan(
        maxSpan
      );
      expect(avgCandleRange, `0-viewer ${stock.code} avg 3s candle range`).toBeLessThan(
        maxAvgRange
      );
    }
  });

  it('DIRECTIONAL CAUSALITY: 65/35 Bull flow clearly lifts price above 35/65 Bear flow without sealing on BOTH #01 & #02', () => {
    const t0 = 1_700_000_000_000;
    for (const stock of [CHINEXT_STOCK, MAIN_STOCK]) {
      const bullEng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'BOX_CONSOLIDATION',
      });
      const bearEng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'BOX_CONSOLIDATION',
      });

      bullEng.setActiveHoldersTelemetry(650, 350, 650_000, 350_000);
      bearEng.setActiveHoldersTelemetry(350, 650, 350_000, 650_000);

      let now = t0;
      for (let i = 0; i < 120; i++) {
        now += TIMING.TICK_MS;
        bullEng.recordOrderFlow('BUY', 6_500, true, now);
        bullEng.recordOrderFlow('SELL', 3_500, true, now);
        bearEng.recordOrderFlow('BUY', 3_500, true, now);
        bearEng.recordOrderFlow('SELL', 6_500, true, now);
        bullEng.tick(now, 'MORNING_SESSION');
        bearEng.tick(now, 'MORNING_SESSION');
      }

      expect(bullEng.limitStatus.state).toBe('NORMAL');
      expect(bearEng.limitStatus.state).toBe('NORMAL');
      expect(bullEng.currentPrice).toBeGreaterThan(bearEng.currentPrice + 0.5);
    }
  });

  it('0-VIEWER SYSTEM VOLUME VISIBILITY: live 3s candles generate realistic two-sided volume seamlessly matched to opening bars', () => {
    const t0 = 1_700_000_000_000;

    for (const stock of [MAIN_STOCK, CHINEXT_STOCK]) {
      let seed = stock.code === '#01' ? 7711 : 7722;
      const rng = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };

      const engine = new MarketEngine(stock, t0, rng);
      const seedCandles = [...engine.candles];
      const seedAvgVol =
        seedCandles.reduce((acc, c) => acc + c.volume, 0) / seedCandles.length;

      // Run 48 live candles (144s, cycling multiple TA stages) with ZERO player orders
      let now = t0;
      const liveCandles: typeof engine.candles = [];
      let lastIdx = engine.activeCandle.index;
      for (let i = 0; i < 48 * TIMING.CANDLE_TICKS; i++) {
        now += TIMING.TICK_MS;
        engine.tick(now, 'MORNING_SESSION');
        if (engine.activeCandle.index !== lastIdx) {
          lastIdx = engine.activeCandle.index;
          const closed = engine.candles[engine.candles.length - 1];
          if (closed) liveCandles.push(closed);
        }
      }

      expect(liveCandles).toHaveLength(48);
      const liveAvgVol =
        liveCandles.reduce((acc, c) => acc + c.volume, 0) / liveCandles.length;
      const sumLiveVol = liveCandles.reduce((acc, c) => acc + c.volume, 0);

      // Live system volume must be clearly visible & seamlessly scaled to opening bars (no 240x drop!)
      expect(liveAvgVol, `${stock.code} 0-viewer avgVol`).toBeGreaterThanOrEqual(
        stock.liquidityDepth * 0.08
      );
      expect(liveAvgVol / seedAvgVol, `${stock.code} live/seed continuity ratio`).toBeGreaterThan(
        0.5
      );
      expect(liveAvgVol / seedAvgVol, `${stock.code} live/seed continuity ratio`).toBeLessThan(
        1.8
      );

      // Every live candle must have authentic two-sided order-book turnover & exact buy+sell sum
      for (const c of liveCandles) {
        expect(c.buyVolume).toBeGreaterThan(0);
        expect(c.sellVolume).toBeGreaterThan(0);
        expect(c.volume).toBe(c.buyVolume + c.sellVolume);
      }
      expect(engine.totalVolume).toBe(sumLiveVol + engine.activeCandle.volume);

      // PRE_OPEN attenuates volume cleanly (~0.55x) vs MORNING_SESSION, and macro events amplify volume
      const preOpenEng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'W_BOTTOM',
      });
      const morningEng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'W_BOTTOM',
      });
      const eventEng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'W_BOTTOM',
      });
      const bullNews = getMarketEventTemplate('viral_hype_wave')!;
      eventEng.addEvent(bullNews, t0, 'host');

      let tNow = t0;
      for (let i = 0; i < 4 * TIMING.CANDLE_TICKS; i++) {
        tNow += TIMING.TICK_MS;
        preOpenEng.tick(tNow, 'PRE_OPEN');
        morningEng.tick(tNow, 'MORNING_SESSION');
        eventEng.tick(tNow, 'MORNING_SESSION');
      }
      expect(preOpenEng.totalVolume).toBeLessThan(morningEng.totalVolume * 0.65);
      expect(eventEng.totalVolume).toBeGreaterThan(morningEng.totalVolume * 1.15);
    }
  });

  it('AUTHENTIC PRICE-VOLUME CONTRAST: W_BOTTOM 放量突破 clearly exceeds M_TOP 无量上涨 & BOX_CONSOLIDATION 缩量整理 (>1.6x)', () => {
    const t0 = 1_700_000_000_000;

    for (const stock of [MAIN_STOCK, CHINEXT_STOCK]) {
      const runPatternCandles = (patternId: 'W_BOTTOM' | 'M_TOP' | 'BOX_CONSOLIDATION') => {
        const eng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
          preseedCandles: 0,
          initialPatternId: patternId,
        });
        let now = t0;
        const candles: typeof eng.candles = [];
        let lastIdx = eng.activeCandle.index;
        for (let i = 0; i < 16 * TIMING.CANDLE_TICKS; i++) {
          now += TIMING.TICK_MS;
          eng.tick(now, 'MORNING_SESSION');
          if (eng.activeCandle.index !== lastIdx) {
            lastIdx = eng.activeCandle.index;
            const closed = eng.candles[eng.candles.length - 1];
            if (closed) candles.push(closed);
          }
        }
        return candles;
      };

      const wBottom = runPatternCandles('W_BOTTOM');
      const mTop = runPatternCandles('M_TOP');
      const box = runPatternCandles('BOX_CONSOLIDATION');

      // W_BOTTOM breakout candles (progress ~0.75..0.88 -> candles 12..13)
      const wBreakoutAvg = (wBottom[12].volume + wBottom[13].volume) / 2;
      // W_BOTTOM right-bottom gentle pullback (progress ~0.56..0.69 -> candles 9..10)
      const wPullbackAvg = (wBottom[9].volume + wBottom[10].volume) / 2;
      // M_TOP right-top weak climb ("右顶冲高乏力", progress ~0.50..0.69 -> candles 8..10)
      const mWeakClimbAvg = (mTop[8].volume + mTop[9].volume + mTop[10].volume) / 3;
      // M_TOP left-top climax (progress ~0.12..0.25 -> candles 2..3)
      const mLeftTopAvg = (mTop[2].volume + mTop[3].volume) / 2;
      // BOX_CONSOLIDATION quiet compression (progress ~0.31..0.75 -> candles 5..11)
      const boxQuietSlice = box.slice(5, 12);
      const boxQuietAvg =
        boxQuietSlice.reduce((acc, c) => acc + c.volume, 0) / boxQuietSlice.length;

      // Confirm M_TOP right-top really climbs in price while volume shrinks (true 无量上涨!)
      expect(mTop[10].close).toBeGreaterThan(mTop[7].close);
      expect(mLeftTopAvg / mWeakClimbAvg).toBeGreaterThan(1.6);

      // Confirm W_BOTTOM breakout dwarfs both M_TOP weak climb and BOX quiet compression (> 1.6x)
      expect(wBreakoutAvg / mWeakClimbAvg, `${stock.code} 放量突破 vs 无量上涨`).toBeGreaterThan(
        1.6
      );
      expect(wBreakoutAvg / boxQuietAvg, `${stock.code} 放量突破 vs 缩量整理`).toBeGreaterThan(1.6);
      expect(wBreakoutAvg / wPullbackAvg, `${stock.code} 放量突破 vs 缩量回踩`).toBeGreaterThan(
        1.6
      );
    }
  });

  it('EXACT ADDITIVE ACCOUNTING: injecting BUY/SELL player power P adds +P to that exact candle without leaking', () => {
    const t0 = 1_700_000_000_000;

    for (const stock of [MAIN_STOCK, CHINEXT_STOCK]) {
      for (const { side, power, injectTick } of [
        { side: 'BUY' as const, power: 2_450, injectTick: TIMING.CANDLE_TICKS - 1 },
        { side: 'SELL' as const, power: 1_750, injectTick: 5 },
      ]) {
        const baseEng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
          preseedCandles: 0,
          initialPatternId: 'BOX_CONSOLIDATION',
        });
        const tradeEng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
          preseedCandles: 0,
          initialPatternId: 'BOX_CONSOLIDATION',
        });

        let now = t0;
        let tickDeltaBuy = 0;
        let tickDeltaSell = 0;
        let tickDeltaVol = 0;

        // Run 5 full candles:
        // - Candles 0 & 1: untouched baseline
        // - Candle 2 @ injectTick: inject exact order `power` on `side`
        // - Candles 3 & 4: untouched -> verify zero leaked volume!
        for (let c = 0; c < 5; c++) {
          for (let t = 0; t < TIMING.CANDLE_TICKS; t++) {
            now += TIMING.TICK_MS;
            const isInjectTick = c === 2 && t === injectTick;

            const baseBeforeBuy = baseEng.activeCandle.buyVolume;
            const baseBeforeSell = baseEng.activeCandle.sellVolume;
            const tradeBeforeBuy = tradeEng.activeCandle.buyVolume;
            const tradeBeforeSell = tradeEng.activeCandle.sellVolume;

            if (isInjectTick) {
              tradeEng.recordOrderFlow(side, power, true, now);
            }

            baseEng.tick(now, 'MORNING_SESSION');
            tradeEng.tick(now, 'MORNING_SESSION');

            if (isInjectTick) {
              const baseSnap =
                injectTick === TIMING.CANDLE_TICKS - 1 ? baseEng.candles[2] : baseEng.activeCandle;
              const tradeSnap =
                injectTick === TIMING.CANDLE_TICKS - 1
                  ? tradeEng.candles[2]
                  : tradeEng.activeCandle;

              tickDeltaBuy =
                tradeSnap.buyVolume - tradeBeforeBuy - (baseSnap.buyVolume - baseBeforeBuy);
              tickDeltaSell =
                tradeSnap.sellVolume - tradeBeforeSell - (baseSnap.sellVolume - baseBeforeSell);
              tickDeltaVol =
                tradeSnap.volume -
                (tradeBeforeBuy + tradeBeforeSell) -
                (baseSnap.volume - (baseBeforeBuy + baseBeforeSell));
            }
          }
        }

        // 1. Exact tick-level additive accounting (0 error on integer power, within rounding ±1)
        if (side === 'BUY') {
          expect(Math.abs(tickDeltaBuy - power)).toBeLessThanOrEqual(1);
          expect(Math.abs(tickDeltaSell)).toBeLessThanOrEqual(1);
        } else {
          expect(Math.abs(tickDeltaSell - power)).toBeLessThanOrEqual(1);
          expect(Math.abs(tickDeltaBuy)).toBeLessThanOrEqual(1);
        }
        expect(Math.abs(tickDeltaVol - power)).toBeLessThanOrEqual(1);

        // 2. Prior candles (0, 1) are completely identical
        expect(tradeEng.candles[0].volume).toBe(baseEng.candles[0].volume);
        expect(tradeEng.candles[1].volume).toBe(baseEng.candles[1].volume);

        // 3. Target candle (2) carries exact +P on the target side & total volume
        const candleTolerance = injectTick === TIMING.CANDLE_TICKS - 1 ? 1 : 20;
        if (side === 'BUY') {
          expect(
            Math.abs(tradeEng.candles[2].buyVolume - baseEng.candles[2].buyVolume - power)
          ).toBeLessThanOrEqual(candleTolerance);
        } else {
          expect(
            Math.abs(tradeEng.candles[2].sellVolume - baseEng.candles[2].sellVolume - power)
          ).toBeLessThanOrEqual(candleTolerance);
        }
        expect(
          Math.abs(tradeEng.candles[2].volume - baseEng.candles[2].volume - power)
        ).toBeLessThanOrEqual(candleTolerance);

        // 4. Subsequent unrelated candles (3, 4) have ZERO leaked player volume
        //    (only tiny secondary restoring-spring shift from the real price displacement, < 3% of power)
        expect(Math.abs(tradeEng.candles[3].volume - baseEng.candles[3].volume)).toBeLessThan(
          power * 0.03
        );
        expect(Math.abs(tradeEng.candles[4].volume - baseEng.candles[4].volume)).toBeLessThan(
          power * 0.03
        );
      }
    }
  });

  describe('7-Tier Rigorous Gift Causality & Monotonicity Suite', () => {
    it('frontLoadedGiftWeight delivers strong immediate tick 0–3 thrust (~42–50% in first 25% of ticks) and tapers smoothly', () => {
      for (const rule of GIFT_TIER_RULES) {
        const totalTicks = Math.max(1, Math.round(rule.flowDurationMs / TIMING.TICK_MS));
        const weights = Array.from({ length: totalTicks }, (_, i) =>
          frontLoadedGiftWeight(i, totalTicks)
        );
        const totalWeight = weights.reduce((a, b) => a + b, 0);
        const avgWeight = totalWeight / totalTicks;
        const first25Count = Math.max(1, Math.round(totalTicks * 0.25));
        const first25Share =
          weights.slice(0, first25Count).reduce((a, b) => a + b, 0) / totalWeight;

        // Immediate tick-0 thrust is >= 2.0x uniform average, smoothly tapering to final tick
        expect(weights[0] / avgWeight, `${rule.tier} tick0/avg`).toBeGreaterThanOrEqual(2.0);
        expect(first25Share, `${rule.tier} first-25% share`).toBeGreaterThanOrEqual(0.41);
        expect(first25Share, `${rule.tier} first-25% share`).toBeLessThanOrEqual(0.52);
        for (let i = 1; i < weights.length; i++) {
          expect(weights[i]).toBeLessThan(weights[i - 1]);
          expect(weights[i]).toBeGreaterThan(0);
        }
      }
    });

    it('delivers strictly positive & strictly monotonic price impulse (1s, first-candle, full-net) and real buyVolume across ALL 7 tiers on MAIN & CHINEXT', () => {
      const t0 = 1_700_000_000_000;
      const sumBuyVolume = (eng: MarketEngine) =>
        eng.candles.reduce((acc, c) => acc + c.buyVolume, 0) + eng.activeCandle.buyVolume;

      for (const stock of [MAIN_STOCK, CHINEXT_STOCK]) {
        const metrics: Array<{
          tier: string;
          t0DeltaPct: number;
          t1sDeltaPct: number;
          bar1DeltaPct: number;
          netDeltaPct: number;
          bar1AddedBuyVol: number;
          totalAddedBuyVol: number;
          volLiftRatio: number;
        }> = [];

        for (const rule of GIFT_TIER_RULES) {
          const base = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
            preseedCandles: 0,
            initialPatternId: 'BOX_CONSOLIDATION',
          });
          const gift = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
            preseedCandles: 0,
            initialPatternId: 'BOX_CONSOLIDATION',
          });

          gift.scheduleGiftFlow('BUY', rule, 1, t0);
          const totalTicks = Math.ceil(rule.flowDurationMs / TIMING.TICK_MS);
          let now = t0;
          let t0DeltaPct = 0;
          let t1sDeltaPct = 0;
          let bar1DeltaPct = 0;
          let bar1AddedBuyVol = 0;

          for (let i = 0; i < totalTicks + TIMING.CANDLE_TICKS; i++) {
            now += TIMING.TICK_MS;
            base.tick(now, 'MORNING_SESSION');
            gift.tick(now, 'MORNING_SESSION');

            const deltaPct = (gift.currentPrice - base.currentPrice) / base.prevClose;
            if (i === 0) t0DeltaPct = deltaPct;
            if (i === 3) t1sDeltaPct = deltaPct;
            if (i === Math.min(TIMING.CANDLE_TICKS - 1, totalTicks - 1)) {
              bar1DeltaPct = deltaPct;
              bar1AddedBuyVol = sumBuyVolume(gift) - sumBuyVolume(base);
            }
          }

          const netDeltaPct = (gift.currentPrice - base.currentPrice) / base.prevClose;
          const totalAddedBuyVol = sumBuyVolume(gift) - sumBuyVolume(base);
          const volLiftRatio = gift.totalVolume / Math.max(1, base.totalVolume);

          // Every single tier (even MICRO 2倍) must be immediately positive on tick 0, first candle, and net,
          // clearly visible in real candle volume, and NEVER seal the limit board!
          expect(gift.limitStatus.state, `${stock.code} ${rule.tier} no instaseal`).toBe('NORMAL');
          expect(t0DeltaPct, `${stock.code} ${rule.tier} tick-0 delta`).toBeGreaterThanOrEqual(
            0.0005
          );
          expect(bar1DeltaPct, `${stock.code} ${rule.tier} first-candle delta`).toBeGreaterThan(
            0.0025
          );
          expect(totalAddedBuyVol, `${stock.code} ${rule.tier} added buyVolume`).toBeGreaterThan(
            1_800
          );
          expect(volLiftRatio, `${stock.code} ${rule.tier} volume lift vs baseline`).toBeGreaterThan(
            1.4
          );

          metrics.push({
            tier: rule.tier,
            t0DeltaPct,
            t1sDeltaPct,
            bar1DeltaPct,
            netDeltaPct,
            bar1AddedBuyVol,
            totalAddedBuyVol,
            volLiftRatio,
          });
        }

        // Strict monotonicity across all 7 tiers: MICRO < SMALL < MEDIUM < LARGE < WHALE < EPIC < LEGENDARY
        expect(metrics).toHaveLength(7);
        for (let i = 1; i < metrics.length; i++) {
          const prev = metrics[i - 1];
          const cur = metrics[i];
          expect(
            cur.t0DeltaPct,
            `${stock.code} tick-0 ${cur.tier} >= ${prev.tier}`
          ).toBeGreaterThanOrEqual(prev.t0DeltaPct);
          expect(
            cur.t1sDeltaPct,
            `${stock.code} 1s ${cur.tier} > ${prev.tier}`
          ).toBeGreaterThan(prev.t1sDeltaPct);
          expect(
            cur.bar1DeltaPct,
            `${stock.code} first-candle ${cur.tier} > ${prev.tier}`
          ).toBeGreaterThan(prev.bar1DeltaPct);
          expect(
            cur.netDeltaPct,
            `${stock.code} net ${cur.tier} > ${prev.tier}`
          ).toBeGreaterThan(prev.netDeltaPct);
          expect(
            cur.bar1AddedBuyVol,
            `${stock.code} bar1 buyVol ${cur.tier} > ${prev.tier}`
          ).toBeGreaterThan(prev.bar1AddedBuyVol);
          expect(
            cur.totalAddedBuyVol,
            `${stock.code} total buyVol ${cur.tier} > ${prev.tier}`
          ).toBeGreaterThan(prev.totalAddedBuyVol);
        }

        // Verify MAIN calibrated bounds (never invisible at MICRO, never instasealing at LEGENDARY)
        if (stock.board === 'MAIN') {
          expect(metrics[0].netDeltaPct).toBeGreaterThanOrEqual(0.0026);
          expect(metrics[0].netDeltaPct).toBeLessThanOrEqual(0.004);
          expect(metrics[6].netDeltaPct).toBeGreaterThanOrEqual(0.04);
          expect(metrics[6].netDeltaPct).toBeLessThanOrEqual(0.06);
        }
      }
    });

    it('COUNTER-TREND GUARANTEE: SMALL (5倍) & MEDIUM (10倍) BUY gifts during bearish DESCENDING_CHANNEL & M_TOP down-legs arrest drop, lift price above baseline, and visibly boost buyVolume', () => {
      const t0 = 1_700_000_000_000;
      const sumBuyVolume = (eng: MarketEngine) =>
        eng.candles.reduce((acc, c) => acc + c.buyVolume, 0) + eng.activeCandle.buyVolume;

      const cases = [
        { patternId: 'DESCENDING_CHANNEL' as const, warmupTicks: 4 },
        { patternId: 'M_TOP' as const, warmupTicks: 148 }, // active neckline breakdown down-leg
      ];

      for (const { patternId, warmupTicks } of cases) {
        for (const tierName of ['SMALL', 'MEDIUM'] as const) {
          const rule = GIFT_TIER_RULES.find((r) => r.tier === tierName)!;
          const base = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
            preseedCandles: 0,
            initialPatternId: patternId,
          });
          const gift = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
            preseedCandles: 0,
            initialPatternId: patternId,
          });

          let now = t0;
          for (let i = 0; i < warmupTicks; i++) {
            now += TIMING.TICK_MS;
            base.tick(now, 'MORNING_SESSION');
            gift.tick(now, 'MORNING_SESSION');
          }

          const priceAtSend = gift.currentPrice;
          const baseBuyBefore = sumBuyVolume(base);
          const giftBuyBefore = sumBuyVolume(gift);

          gift.scheduleGiftFlow('BUY', rule, 1, now);
          const totalTicks = Math.ceil(rule.flowDurationMs / TIMING.TICK_MS);
          let t0AbsMove = 0;
          let bar1AbsMove = 0;
          let bar1LiftVsBase = 0;

          for (let i = 0; i < totalTicks; i++) {
            now += TIMING.TICK_MS;
            base.tick(now, 'MORNING_SESSION');
            gift.tick(now, 'MORNING_SESSION');

            if (i === 0) {
              t0AbsMove = (gift.currentPrice - priceAtSend) / priceAtSend;
            }
            if (i === Math.min(TIMING.CANDLE_TICKS - 1, totalTicks - 1)) {
              bar1AbsMove = (gift.currentPrice - priceAtSend) / priceAtSend;
              bar1LiftVsBase = (gift.currentPrice - base.currentPrice) / base.prevClose;
            }
          }

          const endLiftVsBase = (gift.currentPrice - base.currentPrice) / base.prevClose;
          const addedBuyVol =
            sumBuyVolume(gift) - giftBuyBefore - (sumBuyVolume(base) - baseBuyBefore);

          // Confirm the no-gift baseline actually dropped during this bearish window
          expect(base.currentPrice, `${patternId} ${tierName} baseline drops`).toBeLessThan(
            priceAtSend
          );
          // Even against the bearish down-leg, immediate tick 0 & first candle genuinely reverse upward!
          expect(t0AbsMove, `${patternId} ${tierName} immediate tick-0 reversal`).toBeGreaterThan(0);
          expect(bar1AbsMove, `${patternId} ${tierName} first-candle reversal`).toBeGreaterThan(0);
          expect(
            bar1LiftVsBase,
            `${patternId} ${tierName} first-candle lift vs baseline`
          ).toBeGreaterThan(tierName === 'MEDIUM' ? 0.009 : 0.006);
          expect(
            endLiftVsBase,
            `${patternId} ${tierName} end lift vs baseline`
          ).toBeGreaterThan(tierName === 'MEDIUM' ? 0.014 : 0.0075);
          expect(
            addedBuyVol,
            `${patternId} ${tierName} visible added buyVolume`
          ).toBeGreaterThan(tierName === 'MEDIUM' ? 6_500 : 3_800);
        }
      }
    });

    it('SYMMETRY & COMBO ANTI-INSTASEAL: SELL gifts push down symmetrically with real sellVolume, and a 10x 嘉年华 combo from +5% still never instaseals', () => {
      const t0 = 1_700_000_000_000;
      const sumSellVolume = (eng: MarketEngine) =>
        eng.candles.reduce((acc, c) => acc + c.sellVolume, 0) + eng.activeCandle.sellVolume;

      const mediumRule = GIFT_TIER_RULES.find((r) => r.tier === 'MEDIUM')!;
      const base = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'BOX_CONSOLIDATION',
      });
      const sellGift = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'BOX_CONSOLIDATION',
      });
      sellGift.scheduleGiftFlow('SELL', mediumRule, 1, t0);

      let now = t0;
      const totalTicks = Math.ceil(mediumRule.flowDurationMs / TIMING.TICK_MS);
      for (let i = 0; i < totalTicks; i++) {
        now += TIMING.TICK_MS;
        base.tick(now, 'MORNING_SESSION');
        sellGift.tick(now, 'MORNING_SESSION');
      }

      expect(sellGift.currentPrice).toBeLessThan(base.currentPrice - 0.9);
      expect(sumSellVolume(sellGift) - sumSellVolume(base)).toBeGreaterThan(6_500);

      // 10x LEGENDARY combo from +5% on MAIN must still NEVER instaseal +10%
      const legendRule = GIFT_TIER_RULES[GIFT_TIER_RULES.length - 1];
      const comboEng = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'BOX_CONSOLIDATION',
      });
      comboEng.nudgePrice({ deltaPct: 0.05 }, t0);
      comboEng.scheduleGiftFlow('BUY', legendRule, 10, t0);
      let comboNow = t0;
      for (let i = 0; i < 100; i++) {
        comboNow += TIMING.TICK_MS;
        comboEng.tick(comboNow, 'MORNING_SESSION');
        expect(comboEng.limitStatus.state).toBe('NORMAL');
      }
      expect(comboEng.currentPrice).toBeLessThan(comboEng.limitUpPrice);
    });
  });

  it('PROGRESSIVE NEEDLE & AMBIENT WICK ANIMATION: mid-candle triggered GOLDEN_NEEDLE & UPPER_SHADOW_REJECT stab & snap back smoothly with zero tick-2 teleport', () => {
    const t0 = 1_700_000_000_000;

    for (const patternId of ['GOLDEN_NEEDLE', 'UPPER_SHADOW_REJECT'] as const) {
      const isLower = patternId === 'GOLDEN_NEEDLE';
      const engine = new MarketEngine(CHINEXT_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'BOX_CONSOLIDATION',
      });
      let now = t0;

      // Trigger the needle pattern mid-candle (tick 7) to ensure candle-midpoint alignment stays coherent
      for (let i = 0; i < 7; i++) {
        now += TIMING.TICK_MS;
        engine.tick(now, 'MORNING_SESSION');
      }
      engine.triggerPattern(patternId);
      for (let i = 7; i < TIMING.CANDLE_TICKS; i++) {
        now += TIMING.TICK_MS;
        engine.tick(now, 'MORNING_SESSION');
      }

      let verifiedStrongNeedle = false;
      for (let c = 0; c < 9; c++) {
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

        const closed = engine.candles[engine.candles.length - 1];
        const bodyEdge = isLower
          ? Math.min(closed.open, closed.close)
          : Math.max(closed.open, closed.close);
        const wickRatio = isLower
          ? (bodyEdge - closed.low) / Math.max(0.01, bodyEdge)
          : (closed.high - bodyEdge) / Math.max(0.01, bodyEdge);

        if (wickRatio >= 0.03) {
          verifiedStrongNeedle = true;
          const totalExt = isLower ? openPrice - closed.low : closed.high - openPrice;
          const cumExt = tickExtremes.map((v) => (isLower ? openPrice - v : v - openPrice));
          const deltas = cumExt.map((v, i) => (i === 0 ? v : v - cumExt[i - 1]));

          expect(deltas.slice(0, 6).filter((d) => d > 0.01).length).toBeGreaterThanOrEqual(5);
          expect(Math.max(...deltas) / Math.max(1e-6, totalExt)).toBeLessThan(0.45);
          expect(deltas[2] / Math.max(1e-6, totalExt)).toBeLessThan(0.45);

          const midPrices = tickPrices.slice(1, 6);
          if (isLower) {
            const minMid = Math.min(...midPrices);
            expect(minMid).toBeLessThan(openPrice * (1 - 0.008));
            expect(closed.close).toBeGreaterThan(minMid * (1 + 0.006));
          } else {
            const maxMid = Math.max(...midPrices);
            expect(maxMid).toBeGreaterThan(openPrice * (1 + 0.008));
            expect(closed.close).toBeLessThan(maxMid * (1 - 0.006));
          }
        }
      }

      expect(verifiedStrongNeedle, `Mid-candle ${patternId} should emit a progressive needle`).toBe(
        true
      );
    }

    // Verify ambient support-trough wicks (W_BOTTOM) also grow smoothly across ticks 1..5
    const troughEng = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
      preseedCandles: 0,
      initialPatternId: 'W_BOTTOM',
    });
    let tNow = t0;
    for (let c = 0; c < 4; c++) {
      const openPrice = troughEng.activeCandle.open;
      const lows: number[] = [];
      for (let t = 0; t < TIMING.CANDLE_TICKS; t++) {
        tNow += TIMING.TICK_MS;
        troughEng.tick(tNow, 'MORNING_SESSION');
        const snap =
          t === TIMING.CANDLE_TICKS - 1
            ? troughEng.candles[troughEng.candles.length - 1]
            : troughEng.activeCandle;
        lows.push(snap.low);
      }
      if (c === 3) {
        const totalDrop = openPrice - lows[lows.length - 1];
        const deltas = lows.map((l, i) => (i === 0 ? openPrice - l : lows[i - 1] - l));
        expect(totalDrop).toBeGreaterThan(0.15);
        expect(deltas.slice(1, 6).filter((d) => d > 0).length).toBeGreaterThanOrEqual(4);
        expect(Math.max(...deltas) / Math.max(1e-6, totalDrop)).toBeLessThan(0.45);
      }
    }
  });

  describe('Pattern Lifecycle Integration (Real Crowd Flow / Gifts / Nudge Confirming or Breaking Patterns)', () => {
    it('W_BOTTOM confirms SUCCESS autonomously, and breaks to FAILED (支撑失守破位) under heavy SELL flow or bear nudge before rotating ~4s later', () => {
      const t0 = 1_700_000_000_000;

      // 1. Autonomous W_BOTTOM breakout -> SUCCESS ('放量突破颈线')
      const autoEng = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'W_BOTTOM',
      });
      let now = t0;
      let autoOutcome: MarketEngine['patternState'] | undefined;
      for (let i = 0; i < 16 * TIMING.CANDLE_TICKS; i++) {
        now += TIMING.TICK_MS;
        autoEng.tick(now, 'MORNING_SESSION');
        const st = autoEng.patternState;
        if (!autoOutcome && st.id === 'W_BOTTOM' && st.outcome !== 'PENDING') {
          autoOutcome = st;
        }
      }
      expect(autoOutcome?.outcome).toBe('SUCCESS');
      expect(autoOutcome?.outcomeReason).toBe('冲破中线确认');
      expect(autoOutcome?.outcomePrice).toBeGreaterThanOrEqual(autoOutcome!.necklinePrice!);

      // 2. Heavy SELL crowd flow slams W_BOTTOM below support -> FAILED ('防线失守打断') & rotates 16 ticks (4s) later
      const sellEng = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'W_BOTTOM',
      });
      now = t0;
      let failTick = -1;
      let rotateTick = -1;
      let failedSnap: MarketEngine['patternState'] | undefined;
      for (let i = 0; i < 160; i++) {
        now += TIMING.TICK_MS;
        if (i >= 10 && i <= 80) {
          sellEng.recordOrderFlow('SELL', MAIN_STOCK.liquidityDepth * 2.5, true, now);
        }
        sellEng.tick(now, 'MORNING_SESSION');
        const st = sellEng.patternState;
        if (failTick === -1 && st.id === 'W_BOTTOM' && st.outcome === 'FAILED') {
          failTick = i;
          failedSnap = st;
        }
        if (failTick !== -1 && st.id !== 'W_BOTTOM') {
          rotateTick = i;
          break;
        }
      }
      expect(failTick).toBeGreaterThanOrEqual(45);
      expect(failedSnap?.outcome).toBe('FAILED');
      expect(failedSnap?.outcomeReason).toBe('防线失守打断');
      expect(failedSnap?.outcomePrice).toBeLessThanOrEqual(failedSnap!.supportPrice);
      expect(rotateTick - failTick).toBe(16);
      expect(sellEng.patternState.id).not.toBe('W_BOTTOM');
      expect(sellEng.patternState.outcome).toBe('PENDING');

      // 3. Bear host nudge during W_BOTTOM -> immediate FAILED ('防线失守打断') & clean 4s rotation
      const nudgeEng = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'W_BOTTOM',
      });
      now = t0;
      let nudgeFailTick = -1;
      let nudgeRotateTick = -1;
      for (let i = 0; i < 120; i++) {
        now += TIMING.TICK_MS;
        if (i === 52) {
          nudgeEng.nudgePrice({ deltaPct: -0.05 }, now);
        }
        nudgeEng.tick(now, 'MORNING_SESSION');
        const st = nudgeEng.patternState;
        if (nudgeFailTick === -1 && st.id === 'W_BOTTOM' && st.outcome === 'FAILED') {
          nudgeFailTick = i;
          expect(st.outcomeReason).toBe('防线失守打断');
        }
        if (nudgeFailTick !== -1 && st.id !== 'W_BOTTOM') {
          nudgeRotateTick = i;
          break;
        }
      }
      expect(nudgeFailTick).toBe(52);
      expect(nudgeRotateTick - nudgeFailTick).toBe(16);
      expect(nudgeEng.patternState.outcome).toBe('PENDING');
    });

    it('M_TOP confirms SUCCESS autonomously, and shatters to FAILED (顶线冲破反转) when squeezed by a 嘉年华 gift or heavy BUY flow', () => {
      const t0 = 1_700_000_000_000;

      // 1. Autonomous M_TOP breakdown -> SUCCESS ('压穿中线确认')
      const autoEng = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'M_TOP',
      });
      let now = t0;
      let autoOutcome: MarketEngine['patternState'] | undefined;
      for (let i = 0; i < 16 * TIMING.CANDLE_TICKS; i++) {
        now += TIMING.TICK_MS;
        autoEng.tick(now, 'MORNING_SESSION');
        const st = autoEng.patternState;
        if (!autoOutcome && st.id === 'M_TOP' && st.outcome !== 'PENDING') {
          autoOutcome = st;
        }
      }
      expect(autoOutcome?.outcome).toBe('SUCCESS');
      expect(autoOutcome?.outcomeReason).toBe('压穿中线确认');
      expect(autoOutcome?.outcomePrice).toBeLessThanOrEqual(autoOutcome!.necklinePrice!);

      // 2. Single 嘉年华 gift squeezes M_TOP above resistance -> FAILED ('顶线冲破反转') & rotates ~4s later
      const carnivalRule = resolveGiftEffectRule('嘉年华', 30_000, 1);
      for (const stock of [MAIN_STOCK, CHINEXT_STOCK]) {
        const giftEng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
          preseedCandles: 0,
          initialPatternId: 'M_TOP',
        });
        now = t0;
        let failTick = -1;
        let rotateTick = -1;
        let failedSnap: MarketEngine['patternState'] | undefined;
        for (let i = 0; i < 180; i++) {
          now += TIMING.TICK_MS;
          if (i === 48) {
            giftEng.scheduleGiftFlow('BUY', carnivalRule, 1, now);
          }
          giftEng.tick(now, 'MORNING_SESSION');
          const st = giftEng.patternState;
          if (failTick === -1 && st.id === 'M_TOP' && st.outcome === 'FAILED') {
            failTick = i;
            failedSnap = st;
          }
          if (failTick !== -1 && st.id !== 'M_TOP') {
            rotateTick = i;
            break;
          }
        }
        expect(failTick, `M_TOP + 嘉年华 on ${stock.board} should fail`).toBeGreaterThanOrEqual(48);
        expect(failedSnap?.outcomeReason).toBe('顶线冲破反转');
        expect(failedSnap?.outcomePrice).toBeGreaterThanOrEqual(failedSnap!.resistancePrice);
        expect(rotateTick - failTick).toBe(16);
        expect(giftEng.patternState.outcome).toBe('PENDING');
      }

      // 3. Sustained heavy BUY crowd flow squeezes M_TOP -> FAILED ('顶线冲破反转')
      const buyEng = new MarketEngine(MAIN_STOCK, t0, ZERO_NOISE_RNG, {
        preseedCandles: 0,
        initialPatternId: 'M_TOP',
      });
      now = t0;
      let buyFailTick = -1;
      let buyRotateTick = -1;
      for (let i = 0; i < 160; i++) {
        now += TIMING.TICK_MS;
        if (i >= 10 && i <= 80) {
          buyEng.recordOrderFlow('BUY', MAIN_STOCK.liquidityDepth * 2.5, true, now);
        }
        buyEng.tick(now, 'MORNING_SESSION');
        const st = buyEng.patternState;
        if (buyFailTick === -1 && st.id === 'M_TOP' && st.outcome === 'FAILED') {
          buyFailTick = i;
          expect(st.outcomeReason).toBe('顶线冲破反转');
        }
        if (buyFailTick !== -1 && st.id !== 'M_TOP') {
          buyRotateTick = i;
          break;
        }
      }
      expect(buyFailTick).toBeGreaterThanOrEqual(45);
      expect(buyRotateTick - buyFailTick).toBe(16);
    });

    it('GOLDEN_NEEDLE live intra-candle lower-wick stab never false-fails itself in MarketEngine on MAIN & CHINEXT', () => {
      const t0 = 1_700_000_000_000;
      for (const stock of [MAIN_STOCK, CHINEXT_STOCK]) {
        const eng = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
          preseedCandles: 0,
          initialPatternId: 'GOLDEN_NEEDLE',
        });
        let now = t0;
        let sawFailed = false;
        let successSnap: MarketEngine['patternState'] | undefined;

        for (let i = 0; i < 14 * TIMING.CANDLE_TICKS; i++) {
          now += TIMING.TICK_MS;
          eng.tick(now, 'MORNING_SESSION');
          const st = eng.patternState;
          if (st.id === 'GOLDEN_NEEDLE') {
            if (st.outcome === 'FAILED') sawFailed = true;
            if (!successSnap && st.outcome === 'SUCCESS') successSnap = st;
          }
        }

        expect(sawFailed, `GOLDEN_NEEDLE on ${stock.board} must not false-fail`).toBe(false);
        expect(successSnap?.outcome).toBe('SUCCESS');
        expect(successSnap?.outcomeReason).toBe('冲破中线确认');
      }
    });
  });

  describe('Activity-Adaptive Quiet-Room Moderation & Small-Room Crowd Responsiveness', () => {
    it('QUIET VS ACTIVE CONTRAST: 0-viewer empty room has significantly smaller candle swings & total span than an active buying/selling crowd, and dampens random events while keeping manual Host events 1.0x', () => {
      const t0 = 1_700_000_000_000;
      const makeSeededRng = (init: number) => {
        let seed = init >>> 0;
        return () => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return seed / 4294967296;
        };
      };

      for (const stock of [CHINEXT_STOCK, MAIN_STOCK]) {
        const quietEng = new MarketEngine(stock, t0, makeSeededRng(20261211));
        const activeEng = new MarketEngine(stock, t0, makeSeededRng(20261211));
        const flowRng = makeSeededRng(99991);
        activeEng.setActiveHoldersTelemetry(14, 11, 14_000, 11_000);

        let now = t0;
        let minQ = 0;
        let maxQ = 0;
        let minA = 0;
        let maxA = 0;
        let lastQIdx = quietEng.activeCandle.index;
        let lastAIdx = activeEng.activeCandle.index;
        const qRanges: number[] = [];
        const aRanges: number[] = [];

        for (let i = 0; i < 3600; i++) {
          now += TIMING.TICK_MS;
          const phase = i < 1440 ? 'MORNING_SESSION' : i < 2880 ? 'MIDDAY_EVENT' : 'CLOSING_BELL';
          const regimeBull = Math.sin(i / 260) >= 0;
          if (i % 2 === 0) {
            activeEng.recordOrderFlow(flowRng() < (regimeBull ? 0.72 : 0.28) ? 'BUY' : 'SELL', 1_000, true, now);
          }

          quietEng.tick(now, phase);
          activeEng.tick(now, phase);

          if (quietEng.changePct < minQ) minQ = quietEng.changePct;
          if (quietEng.changePct > maxQ) maxQ = quietEng.changePct;
          if (activeEng.changePct < minA) minA = activeEng.changePct;
          if (activeEng.changePct > maxA) maxA = activeEng.changePct;

          if (quietEng.activeCandle.index !== lastQIdx) {
            lastQIdx = quietEng.activeCandle.index;
            const c = quietEng.candles[quietEng.candles.length - 1];
            if (c) qRanges.push((c.high - c.low) / Math.max(0.01, c.open));
          }
          if (activeEng.activeCandle.index !== lastAIdx) {
            lastAIdx = activeEng.activeCandle.index;
            const c = activeEng.candles[activeEng.candles.length - 1];
            if (c) aRanges.push((c.high - c.low) / Math.max(0.01, c.open));
          }
        }

        const avgQ = qRanges.reduce((a, b) => a + b, 0) / Math.max(1, qRanges.length);
        const avgA = aRanges.reduce((a, b) => a + b, 0) / Math.max(1, aRanges.length);
        const spanQ = maxQ - minQ;
        const spanA = maxA - minA;

        expect(avgQ, `${stock.code} quiet avgCandleRange << active`).toBeLessThan(avgA * 0.55);
        expect(spanQ, `${stock.code} quiet totalSpan < active`).toBeLessThan(spanA * 0.7);
        expect(spanQ, `${stock.code} quiet room still alive`).toBeGreaterThan(0.018);

        // Random events dampen in 0-viewer rooms, while Host manual events stay 1.0x full strength
        const bullEvent = getMarketEventTemplate('boss_support_surge')!;
        const randQuiet = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
          preseedCandles: 0,
          initialPatternId: 'BOX_CONSOLIDATION',
        });
        const hostManual = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
          preseedCandles: 0,
          initialPatternId: 'BOX_CONSOLIDATION',
        });
        randQuiet.addEvent(bullEvent, t0, '随机事件', undefined, { isRandom: true });
        hostManual.addEvent(bullEvent, t0, 'host', undefined, { isRandom: false });
        let evNow = t0;
        for (let i = 0; i < 60; i++) {
          evNow += TIMING.TICK_MS;
          randQuiet.tick(evNow, 'MORNING_SESSION');
          hostManual.tick(evNow, 'MORNING_SESSION');
        }
        expect(
          hostManual.currentPrice - hostManual.prevClose,
          `${stock.code} manual Host event stays much stronger than damped empty-room random event`
        ).toBeGreaterThan((randQuiet.currentPrice - randQuiet.prevClose) * 1.8);
      }
    });

    it('SOLO BUYER RESPONSIVENESS ("还是看人买卖"): 1 buyer sending 1,000 score in an empty room visibly lifts price above same-seed 0-viewer baseline without instasealing', () => {
      const t0 = 1_700_000_000_000;
      for (const stock of [CHINEXT_STOCK, MAIN_STOCK]) {
        const base = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
          preseedCandles: 0,
          initialPatternId: 'BOX_CONSOLIDATION',
        });
        const solo = new MarketEngine(stock, t0, ZERO_NOISE_RNG, {
          preseedCandles: 0,
          initialPatternId: 'BOX_CONSOLIDATION',
        });

        // 1 real human viewer sending `11` (1,000 score * 1.35 human weight = 1,350 power)
        solo.setActiveHoldersTelemetry(1, 0, 1_000, 0);
        solo.recordOrderFlow('BUY', 1_350, true, t0);

        let now = t0;
        for (let i = 0; i < 40; i++) {
          now += TIMING.TICK_MS;
          base.tick(now, 'MORNING_SESSION');
          solo.tick(now, 'MORNING_SESSION');
          expect(solo.limitStatus.state).toBe('NORMAL');
        }

        const liftPts = solo.currentPrice - base.currentPrice;
        expect(liftPts, `${stock.code} solo buyer lift above 0-viewer baseline`).toBeGreaterThan(
          stock.board === 'CHINEXT' ? 0.35 : 0.2
        );
        expect(solo.currentPrice).toBeLessThan(solo.limitUpPrice);
      }
    });
  });
});
