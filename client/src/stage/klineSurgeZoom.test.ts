import { describe, expect, it } from 'vitest';
import {
  STOCK_CATALOG,
  containsForbiddenStageText,
  type Candle,
  type GameStateSnapshot,
  type StageEffectEvent,
} from '@livestock/shared';
import {
  SURGE_ZOOM_BADGE_DOWN,
  SURGE_ZOOM_BADGE_UP,
  SURGE_ZOOM_BAR_THRESHOLD,
  SURGE_ZOOM_BASE_TRANSLATE_Y,
  SURGE_ZOOM_COOLDOWN_MS,
  SURGE_ZOOM_DIR_FLIP_PCT,
  SURGE_ZOOM_HOLD_BREATH_AMP,
  SURGE_ZOOM_HOLD_MS,
  SURGE_ZOOM_IN_MS,
  SURGE_ZOOM_MAX_DIM_OPACITY,
  SURGE_ZOOM_MAX_TOTAL_MS,
  SURGE_ZOOM_MIN_VISIBLE_BARS,
  SURGE_ZOOM_OUT_MS,
  SURGE_ZOOM_TARGET_SCALE,
  SURGE_ZOOM_TRACK_CLAMP_Y,
  SURGE_ZOOM_WINDOW_MS,
  SURGE_ZOOM_WINDOW_THRESHOLD,
  createSurgeZoomController,
  dampenPinbarScaleForSurgeZoom,
  getSurgeZoomBadgeTitle,
  ingestSurgeZoomEffect,
  ingestSurgeZoomRecordBreak,
  ingestSurgeZoomSnapshot,
  setSurgeZoomIntroActive,
  stepSurgeZoom,
} from './klineSurgeZoom';

function makeCandle(index: number, open: number, close: number, high?: number, low?: number): Candle {
  const hi = high ?? Math.max(open, close) + 0.15;
  const lo = low ?? Math.min(open, close) - 0.15;
  return {
    index,
    timestamp: 1000 + index * 2000,
    open,
    high: hi,
    low: lo,
    close,
    volume: 420,
    buyVolume: close >= open ? 280 : 140,
    sellVolume: close >= open ? 140 : 280,
  };
}

function makeSnapshot(overrides: Partial<GameStateSnapshot> = {}): GameStateSnapshot {
  const price = overrides.currentPrice ?? 100;
  const activeCandle = overrides.activeCandle ?? makeCandle(12, 100, price);
  const candles =
    overrides.candles ??
    Array.from({ length: 12 }, (_, idx) => makeCandle(idx, 100, 100, 101.2, 98.8));

  return {
    serverTime: 10_000,
    roundId: 1,
    roundStartedAt: 1000,
    phase: 'MORNING_SESSION',
    phaseLabel: '红绿激战',
    phaseEndsAt: 70_000,
    phaseRemainingSec: 60,
    paused: false,
    requireFollowToTrade: false,
    stock: STOCK_CATALOG[0],
    prevClose: 100,
    currentPrice: price,
    changeAmount: price - 100,
    changePct: (price - 100) / 100,
    highPrice: Math.max(101.5, price),
    lowPrice: Math.min(98.5, price),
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
      name: '高能三角突破',
      category: 'BULLISH',
      stageLabel: '末端蓄势',
      taComment: '能量积蓄完毕，随时破局！',
      supportPrice: 98.5,
      resistancePrice: 101.6,
      necklinePrice: 101.5,
      trendDirection: 'UPTREND',
      progress: 0.7,
      signalJustTriggered: false,
    },
    orderFlow: {
      windowBuyPower: 520,
      windowSellPower: 480,
      windowNetPower: 40,
      buyRatioPct: 52,
      sellRatioPct: 48,
      activeBuyers: 12,
      activeSellers: 10,
      activeBuyScore: 12_000,
      activeSellScore: 10_000,
      buyOrderCount10s: 8,
      sellOrderCount10s: 6,
      autonomousWeight: 0.6,
      crowdWeight: 0.4,
      lastAutonomousDeltaPct: 0.001,
      lastCrowdDeltaPct: 0.001,
    },
    likeCannon: {
      bullLikes: 80,
      bearLikes: 70,
      targetLikes: 240,
      bullTriggerCount: 0,
      bearTriggerCount: 0,
    },
    hype: {
      current: 80,
      target: 240,
      totalLikesThisRound: 150,
      ralliesTriggered: 0,
    },
    sentiment: {
      bullCount: 12,
      bearCount: 10,
      cashCount: 20,
      rooftopCount: 1,
      bullNotional: 12_000,
      bearNotional: 10_000,
      bullPowerPct: 54,
    },
    traders: [],
    totalTraderCount: 43,
    leaderboard: [],
    tradeFeed: [],
    nextStockCandidates: [],
    settlement: null,
    roomStats: { onlineViewers: 66, totalLikes: 150, eventsPerSec: 2.4 },
    simulator: {
      enabled: true,
      intensity: 'LIVELY',
      targetBotCount: 20,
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
    ...overrides,
  };
}

function makeEffect(
  type: string,
  overrides: Partial<Omit<StageEffectEvent, 'type' | 'severity'>> & { severity?: string } = {}
): StageEffectEvent {
  return {
    id: `eff-${type}-${Math.random().toString(36).slice(2, 7)}`,
    type: type as StageEffectEvent['type'],
    timestamp: 10_000,
    title: '极速聚焦信号',
    ...(overrides as Partial<StageEffectEvent>),
  };
}

describe('klineSurgeZoom — Native Canvas Cinema Camera & Live Consistency State Machine', () => {
  it('uses symmetric subtle framing (TARGET_SCALE <= 1.1, NO chopped 1.72x) with all 4 corners inside 1080x1920', () => {
    expect(SURGE_ZOOM_TARGET_SCALE).toBeCloseTo(1.06, 4);
    expect(SURGE_ZOOM_TARGET_SCALE).toBeLessThanOrEqual(1.1);
    expect(SURGE_ZOOM_TARGET_SCALE + SURGE_ZOOM_HOLD_BREATH_AMP).toBeLessThanOrEqual(1.08);
    expect(SURGE_ZOOM_BASE_TRANSLATE_Y + SURGE_ZOOM_TRACK_CLAMP_Y).toBeLessThanOrEqual(65);
    expect(SURGE_ZOOM_MAX_DIM_OPACITY).toBeCloseTo(0.76, 4);
    expect(SURGE_ZOOM_MIN_VISIBLE_BARS).toBe(14);
    expect(SURGE_ZOOM_DIR_FLIP_PCT).toBeCloseTo(0.15, 4);

    // Chart box inside 1080x1920 at rest: x=46..1034 (w=988, cx=540, halfW=494), y=310..910 (h=600, cy=610, halfH=300)
    // With transformOrigin = '50% 50%' and max scale + translateY: ALL 4 corners remain cleanly inside viewport!
    const maxScale = SURGE_ZOOM_TARGET_SCALE + SURGE_ZOOM_HOLD_BREATH_AMP;
    const leftX = 540 - 494 * maxScale;
    const rightX = 540 + 494 * maxScale;
    const topY = 610 + (SURGE_ZOOM_BASE_TRANSLATE_Y - SURGE_ZOOM_TRACK_CLAMP_Y) - 300 * maxScale;
    const bottomY = 610 + (SURGE_ZOOM_BASE_TRANSLATE_Y + SURGE_ZOOM_TRACK_CLAMP_Y) + 300 * maxScale;

    expect(leftX).toBeGreaterThan(0);
    expect(rightX).toBeLessThan(1080);
    expect(topY).toBeGreaterThanOrEqual(330); // leaves clean room above for top-[276px] cinema pill!
    expect(bottomY).toBeLessThanOrEqual(1540);
  });

  it('triggers on single active bar explosive body move (>= 1.25%) UP and DOWN only with meaningful live change', () => {
    const ctrl = createSurgeZoomController();

    // Seed initial baseline tick at 100.0 (no trigger on cold seed)
    expect(ingestSurgeZoomSnapshot(ctrl, makeSnapshot({ currentPrice: 100 }), 1000)).toBe(false);

    // Sub-threshold move (+1.1% < 1.25%) must NOT trigger
    expect(
      ingestSurgeZoomSnapshot(
        ctrl,
        makeSnapshot({
          currentPrice: 101.1,
          activeCandle: makeCandle(12, 100, 101.1),
        }),
        1250
      )
    ).toBe(false);

    // Real jump to +1.3% (>= 1.25%) triggers cleanly!
    expect(
      ingestSurgeZoomSnapshot(
        ctrl,
        makeSnapshot({
          currentPrice: 101.3,
          activeCandle: makeCandle(12, 100, 101.3),
        }),
        1500
      )
    ).toBe(true);

    const state = stepSurgeZoom(ctrl, 1500 + SURGE_ZOOM_IN_MS);
    expect(state.active).toBe(true);
    expect(state.dir).toBe('UP');
    expect(state.isManual).toBe(false);
    expect(state.cameraZoom).toBe(1);
    expect(state.badgeTitle).toBe(SURGE_ZOOM_BADGE_UP);
    expect(state.badgeDelta).toBe('+1.3');
    expect(state.liveDeltaPct).toBeCloseTo(1.3, 2);

    // Separate controller: verify DOWN explosive single bar (-1.35% >= 1.25%)
    const ctrlDown = createSurgeZoomController();
    ingestSurgeZoomSnapshot(ctrlDown, makeSnapshot({ currentPrice: 100 }), 1000);
    expect(
      ingestSurgeZoomSnapshot(
        ctrlDown,
        makeSnapshot({
          currentPrice: 98.65,
          activeCandle: makeCandle(12, 100, 98.65),
        }),
        1300
      )
    ).toBe(true);

    const downState = stepSurgeZoom(ctrlDown, 1300 + SURGE_ZOOM_IN_MS);
    expect(downState.active).toBe(true);
    expect(downState.dir).toBe('DOWN');
    expect(downState.badgeTitle).toBe(SURGE_ZOOM_BADGE_DOWN);
    expect(downState.badgeDelta).toBe('-1.4');
    expect(downState.liveDeltaPct).toBeCloseTo(-1.35, 2);
    expect(SURGE_ZOOM_BAR_THRESHOLD).toBe(0.0125);
  });

  it('triggers on fast rolling 8-second window move (>= 2.0%) across multiple bars and expires stale > 8s history', () => {
    const ctrl = createSurgeZoomController();

    // Slow drift over 9s (+2.4% total, but 100.0 aged out past 8s window) should NOT trigger
    ingestSurgeZoomSnapshot(ctrl, makeSnapshot({ currentPrice: 100, activeCandle: makeCandle(10, 100, 100) }), 1000);
    ingestSurgeZoomSnapshot(ctrl, makeSnapshot({ currentPrice: 101.2, activeCandle: makeCandle(11, 100.6, 101.2) }), 5000);
    expect(
      ingestSurgeZoomSnapshot(
        ctrl,
        makeSnapshot({ currentPrice: 102.4, activeCandle: makeCandle(12, 101.8, 102.4) }),
        1000 + SURGE_ZOOM_WINDOW_MS + 500
      )
    ).toBe(false);

    // Fast multi-bar surge within 6s: 100 -> 100.7 -> 101.4 -> 102.1 (+2.1% >= 2.0%, each bar < 1.25%)
    const ctrlFast = createSurgeZoomController();
    ingestSurgeZoomSnapshot(ctrlFast, makeSnapshot({ currentPrice: 100, activeCandle: makeCandle(10, 100, 100) }), 2000);
    ingestSurgeZoomSnapshot(ctrlFast, makeSnapshot({ currentPrice: 100.7, activeCandle: makeCandle(11, 100.1, 100.7) }), 4000);
    ingestSurgeZoomSnapshot(ctrlFast, makeSnapshot({ currentPrice: 101.4, activeCandle: makeCandle(12, 100.8, 101.4) }), 6000);
    expect(
      ingestSurgeZoomSnapshot(
        ctrlFast,
        makeSnapshot({ currentPrice: 102.1, activeCandle: makeCandle(13, 101.5, 102.1) }),
        7800
      )
    ).toBe(true);

    const upWin = stepSurgeZoom(ctrlFast, 7800 + SURGE_ZOOM_IN_MS);
    expect(upWin.active).toBe(true);
    expect(upWin.dir).toBe('UP');
    expect(upWin.badgeDelta).toBe('+2.1');
    expect(upWin.liveDeltaPct).toBeCloseTo(2.1, 2);

    // Fast rolling 8s plunge DOWN (-2.1%)
    const ctrlPlunge = createSurgeZoomController();
    ingestSurgeZoomSnapshot(ctrlPlunge, makeSnapshot({ currentPrice: 100, activeCandle: makeCandle(10, 100, 100) }), 2000);
    ingestSurgeZoomSnapshot(ctrlPlunge, makeSnapshot({ currentPrice: 98.9, activeCandle: makeCandle(11, 99.6, 98.9) }), 4500);
    expect(
      ingestSurgeZoomSnapshot(
        ctrlPlunge,
        makeSnapshot({ currentPrice: 97.9, activeCandle: makeCandle(12, 98.6, 97.9) }),
        7000
      )
    ).toBe(true);
    expect(stepSurgeZoom(ctrlPlunge, 7100).dir).toBe('DOWN');
    expect(SURGE_ZOOM_WINDOW_THRESHOLD).toBe(0.02);
  });

  it('triggers on RECORD_BREAK, host BREAK_HIGH/BREAK_LOW spectacle cues, and high-drama stage effects', () => {
    // 1. Organic RECORD_BREAK (NEW_HIGH / NEW_LOW)
    const cRecHigh = createSurgeZoomController();
    ingestSurgeZoomSnapshot(cRecHigh, makeSnapshot({ currentPrice: 100 }), 1000);
    ingestSurgeZoomSnapshot(
      cRecHigh,
      makeSnapshot({ currentPrice: 100.9, activeCandle: makeCandle(12, 100, 100.9) }),
      1300
    );
    expect(ingestSurgeZoomRecordBreak(cRecHigh, 'NEW_HIGH', 1350)).toBe(true);
    const recHighState = stepSurgeZoom(cRecHigh, 1350 + SURGE_ZOOM_IN_MS);
    expect(recHighState.active).toBe(true);
    expect(recHighState.dir).toBe('UP');
    expect(recHighState.badgeDelta).toBe('+0.9');

    const cRecLow = createSurgeZoomController();
    ingestSurgeZoomSnapshot(cRecLow, makeSnapshot({ currentPrice: 100 }), 1000);
    ingestSurgeZoomSnapshot(
      cRecLow,
      makeSnapshot({ currentPrice: 99.1, activeCandle: makeCandle(12, 100, 99.1) }),
      1300
    );
    expect(ingestSurgeZoomRecordBreak(cRecLow, 'NEW_LOW', 1350)).toBe(true);
    const recLowState = stepSurgeZoom(cRecLow, 1350 + SURGE_ZOOM_IN_MS);
    expect(recLowState.active).toBe(true);
    expect(recLowState.dir).toBe('DOWN');
    expect(recLowState.badgeDelta).toBe('-0.9');

    // 2. Host director BREAK_HIGH followed shortly by BREAK_LOW (bypasses auto cooldown!)
    const cHost = createSurgeZoomController();
    ingestSurgeZoomSnapshot(cHost, makeSnapshot({ currentPrice: 100 }), 1000);
    expect(
      ingestSurgeZoomSnapshot(
        cHost,
        makeSnapshot({
          currentPrice: 101.8,
          activeCandle: makeCandle(12, 100.1, 101.8),
          tradeFeed: [
            {
              id: 'host-bh-1',
              timestamp: 2000,
              kind: 'EVENT',
              userId: 'host',
              nickname: '主播导播',
              message: '🔥 导播刷新最高能量！能量冲至 101.8',
              price: 101.8,
              highlight: true,
            },
          ],
        }),
        2000
      )
    ).toBe(true);
    const hostUp = stepSurgeZoom(cHost, 2000 + SURGE_ZOOM_IN_MS);
    expect(hostUp.dir).toBe('UP');
    expect(hostUp.isManual).toBe(true);
    expect(hostUp.badgeDelta).toBe('+1.8');

    // Wait for zoom completion (~5.5s later, still inside 18s auto cooldown), then fire BREAK_LOW
    expect(stepSurgeZoom(cHost, 7500).active).toBe(false);
    expect(
      ingestSurgeZoomSnapshot(
        cHost,
        makeSnapshot({
          currentPrice: 98.2,
          activeCandle: makeCandle(14, 100.2, 98.2),
          tradeFeed: [
            {
              id: 'host-bl-2',
              timestamp: 8000,
              kind: 'EVENT',
              userId: 'host',
              nickname: '主播导播',
              message: '❄️ 导播刷新最低谷值！能量落至 98.2',
              price: 98.2,
              highlight: true,
            },
          ],
        }),
        8000
      )
    ).toBe(true);
    const hostDown = stepSurgeZoom(cHost, 8000 + SURGE_ZOOM_IN_MS);
    expect(hostDown.active).toBe(true);
    expect(hostDown.dir).toBe('DOWN');
    expect(hostDown.badgeTitle).toBe(SURGE_ZOOM_BADGE_DOWN);
    expect(hostDown.badgeDelta).toBe('-3.6');

    // 3. LIMIT_UP_SEAL, LIMIT_DOWN_SEAL, LIQUIDATION_BURST, strong MARKET_EVENT
    const c1 = createSurgeZoomController();
    ingestSurgeZoomSnapshot(c1, makeSnapshot({ currentPrice: 110 }), 1000);
    expect(ingestSurgeZoomEffect(c1, makeEffect('LIMIT_UP_SEAL'), 1100)).toBe(true);
    expect(stepSurgeZoom(c1, 1200).dir).toBe('UP');

    const c2 = createSurgeZoomController();
    ingestSurgeZoomSnapshot(c2, makeSnapshot({ currentPrice: 90 }), 1000);
    expect(ingestSurgeZoomEffect(c2, makeEffect('LIMIT_DOWN_SEAL'), 1100)).toBe(true);
    expect(stepSurgeZoom(c2, 1200).dir).toBe('DOWN');

    const c3 = createSurgeZoomController();
    ingestSurgeZoomSnapshot(c3, makeSnapshot({ currentPrice: 96.2 }), 1000);
    expect(
      ingestSurgeZoomEffect(
        c3,
        makeEffect('LIQUIDATION_BURST', {
          side: 'SHORT',
          meta: { wipedSide: 'LONG', netMovePts: -3.4 },
        }),
        1100
      )
    ).toBe(true);
    const s3 = stepSurgeZoom(c3, 1200);
    expect(s3.dir).toBe('DOWN');
    expect(s3.badgeDelta).toBe('-3.8');

    const c4 = createSurgeZoomController();
    ingestSurgeZoomSnapshot(c4, makeSnapshot({ currentPrice: 100 }), 1000);
    expect(
      ingestSurgeZoomEffect(c4, makeEffect('MARKET_EVENT', { severity: 'HIGH', meta: { driftPct: 0.03 } }), 1100)
    ).toBe(false);
    expect(
      ingestSurgeZoomEffect(
        c4,
        makeEffect('MARKET_EVENT', { severity: 'EPIC', meta: { category: 'FREEZE', driftPct: 0 } }),
        1200
      )
    ).toBe(false);
    expect(
      ingestSurgeZoomEffect(
        c4,
        makeEffect('MARKET_EVENT', { severity: 'CRITICAL', meta: { category: 'BEAR', driftPct: -0.04 } }),
        1300
      )
    ).toBe(true);
    expect(stepSurgeZoom(c4, 1400).dir).toBe('DOWN');
  });

  it('dynamically flips dir & badgeDelta mid-zoom if the live candle reverses (100% live consistency, ZERO fake mismatched signs)', () => {
    const ctrl = createSurgeZoomController();
    ingestSurgeZoomSnapshot(ctrl, makeSnapshot({ currentPrice: 100, activeCandle: makeCandle(12, 100, 100) }), 1000);

    // Trigger real UP surge (+1.8% from anchor 100.0)
    expect(
      ingestSurgeZoomSnapshot(
        ctrl,
        makeSnapshot({ currentPrice: 101.8, activeCandle: makeCandle(12, 100, 101.8) }),
        1400
      )
    ).toBe(true);

    const peakUp = stepSurgeZoom(ctrl, 1400 + SURGE_ZOOM_IN_MS);
    expect(peakUp.active).toBe(true);
    expect(peakUp.dir).toBe('UP');
    expect(peakUp.badgeTitle).toBe(SURGE_ZOOM_BADGE_UP);
    expect(peakUp.badgeDelta).toBe('+1.8');
    expect(peakUp.liveDeltaPct).toBeCloseTo(1.8, 2);

    // Now the candle violently reverses below anchorPrice (100 -> 98.4, -1.6%) DURING HOLD!
    ingestSurgeZoomSnapshot(
      ctrl,
      makeSnapshot({ currentPrice: 98.4, activeCandle: makeCandle(12, 100, 98.4) }),
      1400 + SURGE_ZOOM_IN_MS + 350
    );

    const flipped = stepSurgeZoom(ctrl, 1400 + SURGE_ZOOM_IN_MS + 400);
    expect(flipped.active).toBe(true);
    expect(flipped.dir).toBe('DOWN');
    expect(flipped.badgeTitle).toBe(SURGE_ZOOM_BADGE_DOWN);
    expect(flipped.badgeDelta).toBe('-1.6');
    expect(flipped.liveDeltaPct).toBeCloseTo(-1.6, 2);
    expect(flipped.chargeVelocity).toBeLessThan(0);

    // And if it snaps back up above anchor (+2.2%), dir & delta immediately stay locked to UP!
    ingestSurgeZoomSnapshot(
      ctrl,
      makeSnapshot({ currentPrice: 102.2, activeCandle: makeCandle(12, 100, 102.2) }),
      1400 + SURGE_ZOOM_IN_MS + 700
    );
    const flippedBack = stepSurgeZoom(ctrl, 1400 + SURGE_ZOOM_IN_MS + 750);
    expect(flippedBack.dir).toBe('UP');
    expect(flippedBack.badgeTitle).toBe(SURGE_ZOOM_BADGE_UP);
    expect(flippedBack.badgeDelta).toBe('+2.2');
    expect(flippedBack.chargeVelocity).toBeGreaterThan(0);
  });

  it('tracks real-time chargeIntensity (0..1) and signed chargeVelocity (-1..+1), decaying cleanly when stalled', () => {
    const ctrl = createSurgeZoomController();
    ingestSurgeZoomSnapshot(ctrl, makeSnapshot({ currentPrice: 100 }), 1000);
    expect(
      ingestSurgeZoomSnapshot(
        ctrl,
        makeSnapshot({ currentPrice: 101.4, activeCandle: makeCandle(12, 100, 101.4) }),
        1500
      )
    ).toBe(true);

    const midCharge = stepSurgeZoom(ctrl, 1500 + SURGE_ZOOM_IN_MS);
    expect(midCharge.chargeIntensity).toBeGreaterThan(0.35);
    expect(midCharge.chargeIntensity).toBeLessThan(0.95);
    expect(midCharge.chargeVelocity).toBeGreaterThan(0);

    // Accelerate further to +3.6% -> chargeIntensity climbs strictly higher toward 1.0!
    ingestSurgeZoomSnapshot(
      ctrl,
      makeSnapshot({ currentPrice: 103.6, activeCandle: makeCandle(12, 100, 103.6) }),
      1500 + SURGE_ZOOM_IN_MS + 250
    );
    const highCharge = stepSurgeZoom(ctrl, 1500 + SURGE_ZOOM_IN_MS + 260);
    expect(highCharge.chargeIntensity).toBeGreaterThan(midCharge.chargeIntensity);
    expect(highCharge.chargeIntensity).toBeGreaterThanOrEqual(0.95);
    expect(highCharge.chargeVelocity).toBeGreaterThan(0.4);

    // Stall for 1.6s with no price ticks -> chargeVelocity decays smoothly toward 0 (anti-drone!)
    let stalled = highCharge;
    const stallStart = 1500 + SURGE_ZOOM_IN_MS + 260;
    for (let t = stallStart + 50; t <= stallStart + 1600; t += 50) {
      stalled = stepSurgeZoom(ctrl, t);
    }
    expect(Math.abs(stalled.chargeVelocity)).toBeLessThan(0.08);
  });

  it('enforces 18s cooldown between automatic zooms while manual SURGE_ZOOM bypasses cooldown cleanly', () => {
    const ctrl = createSurgeZoomController();
    ingestSurgeZoomSnapshot(ctrl, makeSnapshot({ currentPrice: 100 }), 1000);

    // First auto-trigger at t=2000
    expect(ingestSurgeZoomEffect(ctrl, makeEffect('LIMIT_UP_SEAL'), 2000)).toBe(true);

    // Let first zoom finish completely
    const finished = stepSurgeZoom(ctrl, 6500);
    expect(finished.active).toBe(false);
    expect(finished.phase).toBe('IDLE');
    expect(finished.cameraZoom).toBe(0);

    // Second auto-trigger at t=10_000 (only 8s < 18s cooldown) -> BLOCKED
    expect(ingestSurgeZoomEffect(ctrl, makeEffect('LIMIT_DOWN_SEAL'), 10_000)).toBe(false);
    expect(stepSurgeZoom(ctrl, 10_100).active).toBe(false);

    // Manual SURGE_ZOOM at t=11_000 -> BYPASSES cooldown!
    expect(
      ingestSurgeZoomEffect(
        ctrl,
        makeEffect('SURGE_ZOOM', { meta: { dir: 'DOWN', manualZoom: true, deltaPct: -2.4 } }),
        11_000
      )
    ).toBe(true);
    const manualRender = stepSurgeZoom(ctrl, 11_000 + SURGE_ZOOM_IN_MS);
    expect(manualRender.active).toBe(true);
    expect(manualRender.dir).toBe('DOWN');
    expect(manualRender.isManual).toBe(true);
    expect(manualRender.badgeTitle).toBe(SURGE_ZOOM_BADGE_DOWN);
    expect(manualRender.badgeDelta).toBe('-2.4');

    // Let manual zoom finish
    expect(stepSurgeZoom(ctrl, 16_000).active).toBe(false);

    // Auto-trigger at t=19_999 -> still blocked
    expect(ingestSurgeZoomEffect(ctrl, makeEffect('LIMIT_UP_SEAL'), 19_999)).toBe(false);

    // Auto-trigger at t=20_000 (exact 18_000ms cooldown elapsed) -> ALLOWED!
    expect(
      ingestSurgeZoomEffect(ctrl, makeEffect('LIMIT_UP_SEAL'), 2000 + SURGE_ZOOM_COOLDOWN_MS)
    ).toBe(true);
  });

  it('ramps cameraZoom smoothly 0 -> 1 -> 0 across ZOOM_IN -> HOLD -> ZOOM_OUT with hard <= 5.2s cap and exact IDLE restore', () => {
    const ctrl = createSurgeZoomController();
    ingestSurgeZoomSnapshot(ctrl, makeSnapshot({ currentPrice: 100 }), 1000);
    expect(
      ingestSurgeZoomEffect(ctrl, makeEffect('SURGE_ZOOM', { meta: { dir: 'UP', deltaPct: 3.4 } }), 2000)
    ).toBe(true);

    // Start of ZOOM_IN (t=2000)
    const sStart = stepSurgeZoom(ctrl, 2000, 0.5);
    expect(sStart.active).toBe(true);
    expect(sStart.phase).toBe('ZOOM_IN');
    expect(sStart.progress).toBeCloseTo(0, 5);
    expect(sStart.cameraZoom).toBeCloseTo(0, 5);
    expect(sStart.scale).toBeCloseTo(1, 5);
    expect(sStart.translateY).toBeCloseTo(0, 5);
    expect(sStart.dimOpacity).toBeCloseTo(0, 5);

    // Mid ZOOM_IN (t=2210 -> rawT=0.5, cubic ease-out = 0.875)
    const sMidIn = stepSurgeZoom(ctrl, 2000 + SURGE_ZOOM_IN_MS / 2, 0.5);
    expect(sMidIn.phase).toBe('ZOOM_IN');
    expect(sMidIn.progress).toBeCloseTo(0.875, 3);
    expect(sMidIn.cameraZoom).toBeCloseTo(0.875, 3);
    expect(sMidIn.scale).toBeCloseTo(1 + (SURGE_ZOOM_TARGET_SCALE - 1) * 0.875, 3);
    expect(sMidIn.translateY).toBeCloseTo(SURGE_ZOOM_BASE_TRANSLATE_Y * 0.875, 2);
    expect(sMidIn.dimOpacity).toBeCloseTo(SURGE_ZOOM_MAX_DIM_OPACITY * 0.875, 3);

    // Peak HOLD
    const sHold = stepSurgeZoom(ctrl, 2000 + SURGE_ZOOM_IN_MS + 740, 0.5);
    expect(sHold.phase).toBe('HOLD');
    expect(sHold.progress).toBe(1);
    expect(sHold.cameraZoom).toBe(1);
    expect(sHold.scale).toBeGreaterThanOrEqual(SURGE_ZOOM_TARGET_SCALE);
    expect(sHold.scale).toBeLessThanOrEqual(SURGE_ZOOM_TARGET_SCALE + SURGE_ZOOM_HOLD_BREATH_AMP + 0.0001);
    expect(sHold.translateY).toBeCloseTo(SURGE_ZOOM_BASE_TRANSLATE_Y, 2);
    expect(sHold.dimOpacity).toBeCloseTo(SURGE_ZOOM_MAX_DIM_OPACITY, 4);

    // Mid ZOOM_OUT -> cameraZoom smoothly returns to 0.5
    const sMidOut = stepSurgeZoom(
      ctrl,
      2000 + SURGE_ZOOM_IN_MS + SURGE_ZOOM_HOLD_MS + SURGE_ZOOM_OUT_MS / 2,
      0.5
    );
    expect(sMidOut.phase).toBe('ZOOM_OUT');
    expect(sMidOut.progress).toBeCloseTo(0.5, 3);
    expect(sMidOut.cameraZoom).toBeCloseTo(0.5, 3);

    // Exact completion back to IDLE
    const sEnd = stepSurgeZoom(
      ctrl,
      2000 + SURGE_ZOOM_IN_MS + SURGE_ZOOM_HOLD_MS + SURGE_ZOOM_OUT_MS,
      0.5
    );
    expect(sEnd.active).toBe(false);
    expect(sEnd.phase).toBe('IDLE');
    expect(sEnd.progress).toBe(0);
    expect(sEnd.cameraZoom).toBe(0);
    expect(sEnd.scale).toBe(1);
    expect(sEnd.translateY).toBe(0);
    expect(sEnd.dimOpacity).toBe(0);
    expect(sEnd.chargeIntensity).toBe(0);
    expect(sEnd.chargeVelocity).toBe(0);

    // Continuation hold extension hard-capped at <= 5.2s total
    const ctrlExt = createSurgeZoomController();
    ingestSurgeZoomSnapshot(ctrlExt, makeSnapshot({ currentPrice: 100 }), 1000);
    expect(
      ingestSurgeZoomSnapshot(
        ctrlExt,
        makeSnapshot({ currentPrice: 101.6, activeCandle: makeCandle(12, 100, 101.6) }),
        2000
      )
    ).toBe(true);
    for (let step = 1; step <= 12; step++) {
      const p = 101.6 + step * 0.8;
      const t = 2000 + step * 300;
      ingestSurgeZoomSnapshot(
        ctrlExt,
        makeSnapshot({ currentPrice: p, activeCandle: makeCandle(12, 100, p) }),
        t
      );
      stepSurgeZoom(ctrlExt, t, 0.3);
    }
    expect(stepSurgeZoom(ctrlExt, 2000 + 4100, 0.3).active).toBe(true);

    const cappedDone = stepSurgeZoom(ctrlExt, 2000 + SURGE_ZOOM_MAX_TOTAL_MS, 0.3);
    expect(cappedDone.active).toBe(false);
    expect(cappedDone.phase).toBe('IDLE');
    expect(cappedDone.cameraZoom).toBe(0);
    expect(cappedDone.scale).toBe(1);
    expect(cappedDone.translateY).toBe(0);
  });

  it('aborts immediately on SETTLEMENT, PRE_OPEN, roundId change, or introActive', () => {
    const blocked = createSurgeZoomController();
    ingestSurgeZoomSnapshot(blocked, makeSnapshot({ phase: 'PRE_OPEN', currentPrice: 100 }), 1000);
    expect(ingestSurgeZoomEffect(blocked, makeEffect('SURGE_ZOOM', { meta: { dir: 'UP' } }), 1100)).toBe(false);

    ingestSurgeZoomSnapshot(blocked, makeSnapshot({ phase: 'SETTLEMENT', currentPrice: 100 }), 2000);
    expect(ingestSurgeZoomEffect(blocked, makeEffect('SURGE_ZOOM', { meta: { dir: 'DOWN' } }), 2100)).toBe(false);

    ingestSurgeZoomSnapshot(blocked, makeSnapshot({ phase: 'MORNING_SESSION', paused: true, currentPrice: 100 }), 3000);
    expect(ingestSurgeZoomEffect(blocked, makeEffect('LIMIT_UP_SEAL'), 3100)).toBe(false);

    ingestSurgeZoomSnapshot(blocked, makeSnapshot({ phase: 'MORNING_SESSION', paused: false, currentPrice: 100 }), 4000);
    setSurgeZoomIntroActive(blocked, true);
    expect(ingestSurgeZoomEffect(blocked, makeEffect('SURGE_ZOOM', { meta: { dir: 'UP' } }), 4100)).toBe(false);

    // Abort mid-zoom on SETTLEMENT
    const cSettle = createSurgeZoomController();
    ingestSurgeZoomSnapshot(cSettle, makeSnapshot({ phase: 'MORNING_SESSION', currentPrice: 100 }), 1000);
    expect(ingestSurgeZoomEffect(cSettle, makeEffect('SURGE_ZOOM', { meta: { dir: 'UP' } }), 1200)).toBe(true);
    expect(stepSurgeZoom(cSettle, 1600).active).toBe(true);
    ingestSurgeZoomSnapshot(cSettle, makeSnapshot({ phase: 'SETTLEMENT', currentPrice: 104 }), 1700);
    const afterSettle = stepSurgeZoom(cSettle, 1750);
    expect(afterSettle.active).toBe(false);
    expect(afterSettle.cameraZoom).toBe(0);
    expect(afterSettle.scale).toBe(1);
    expect(afterSettle.translateY).toBe(0);

    // Abort mid-zoom on roundId change
    const cRound = createSurgeZoomController();
    ingestSurgeZoomSnapshot(cRound, makeSnapshot({ roundId: 4, currentPrice: 100 }), 1000);
    expect(ingestSurgeZoomEffect(cRound, makeEffect('LIMIT_DOWN_SEAL'), 1100)).toBe(true);
    expect(stepSurgeZoom(cRound, 1400).active).toBe(true);
    ingestSurgeZoomSnapshot(cRound, makeSnapshot({ roundId: 5, roundStartedAt: 9999, currentPrice: 100 }), 1500);
    const afterRound = stepSurgeZoom(cRound, 1550);
    expect(afterRound.active).toBe(false);
    expect(afterRound.cameraZoom).toBe(0);
    expect(afterRound.scale).toBe(1);

    // Abort mid-zoom on introActive
    const cIntro = createSurgeZoomController();
    ingestSurgeZoomSnapshot(cIntro, makeSnapshot({ phase: 'CLOSING_BELL', currentPrice: 100 }), 1000);
    expect(ingestSurgeZoomEffect(cIntro, makeEffect('SURGE_ZOOM', { meta: { dir: 'UP' } }), 1100)).toBe(true);
    expect(stepSurgeZoom(cIntro, 1400).active).toBe(true);
    setSurgeZoomIntroActive(cIntro, true);
    const afterIntro = stepSurgeZoom(cIntro, 1450);
    expect(afterIntro.active).toBe(false);
    expect(afterIntro.cameraZoom).toBe(0);
  });

  it('dampens internal PinBarBulletTime camera zoom toward 1.0 whenever cameraZoom > 0.05 so zooms never fight', () => {
    expect(dampenPinbarScaleForSurgeZoom(1.2, { active: false, progress: 0, cameraZoom: 0 })).toBeCloseTo(1.2, 5);
    expect(dampenPinbarScaleForSurgeZoom(1.2, { active: true, progress: 0.04, cameraZoom: 0.04 })).toBeCloseTo(1.2, 5);
    const mid = dampenPinbarScaleForSurgeZoom(1.2, { active: true, progress: 0, cameraZoom: 0.175 });
    expect(mid).toBeGreaterThan(1.0);
    expect(mid).toBeLessThan(1.2);
    expect(dampenPinbarScaleForSurgeZoom(1.2, { active: true, progress: 0, cameraZoom: 0.5 })).toBe(1);
    expect(dampenPinbarScaleForSurgeZoom(1.2, { active: true, progress: 1.0, cameraZoom: 1.0 })).toBe(1);
  });

  it('honors manual SURGE_ZOOM_DOWN on a green candle (and SURGE_ZOOM_UP on a red candle) on frame 1 without premature flip, while still flipping if price subsequently moves >= 0.15% opposite', () => {
    // 1. Candle is green (+0.45% above open=100.0): clicking SURGE_ZOOM_DOWN must NOT flip to UP on frame 1!
    const ctrlDown = createSurgeZoomController();
    ingestSurgeZoomSnapshot(
      ctrlDown,
      makeSnapshot({ currentPrice: 100.45, activeCandle: makeCandle(12, 100, 100.45) }),
      1000
    );
    expect(
      ingestSurgeZoomEffect(
        ctrlDown,
        makeEffect('SURGE_ZOOM', { meta: { dir: 'DOWN', manualZoom: true, deltaPct: -2.4 } }),
        1100
      )
    ).toBe(true);

    const frame1 = stepSurgeZoom(ctrlDown, 1116);
    expect(frame1.active).toBe(true);
    expect(frame1.dir).toBe('DOWN');
    expect(frame1.badgeTitle).toBe(SURGE_ZOOM_BADGE_DOWN);
    expect(frame1.badgeDelta).toBe('-2.4');

    // If price subsequently rallies >= +0.15% above click anchor (100.45 -> 100.70), live consistency flips to UP
    ingestSurgeZoomSnapshot(
      ctrlDown,
      makeSnapshot({ currentPrice: 100.7, activeCandle: makeCandle(12, 100, 100.7) }),
      1350
    );
    const flippedUp = stepSurgeZoom(ctrlDown, 1400);
    expect(flippedUp.dir).toBe('UP');
    expect(flippedUp.badgeTitle).toBe(SURGE_ZOOM_BADGE_UP);

    // 2. Symmetric: red candle (-0.45% below open=100.0): clicking SURGE_ZOOM_UP stays UP on frame 1
    const ctrlUp = createSurgeZoomController();
    ingestSurgeZoomSnapshot(
      ctrlUp,
      makeSnapshot({ currentPrice: 99.55, activeCandle: makeCandle(12, 100, 99.55) }),
      1000
    );
    expect(
      ingestSurgeZoomEffect(
        ctrlUp,
        makeEffect('SURGE_ZOOM', { meta: { dir: 'UP', manualZoom: true, deltaPct: 2.4 } }),
        1100
      )
    ).toBe(true);

    const upFrame1 = stepSurgeZoom(ctrlUp, 1116);
    expect(upFrame1.active).toBe(true);
    expect(upFrame1.dir).toBe('UP');
    expect(upFrame1.badgeTitle).toBe(SURGE_ZOOM_BADGE_UP);
    expect(upFrame1.badgeDelta).toBe('+2.4');
  });

  it('passes 100% Douyin Green-Label Compliance on all cinema pill titles and signed deltas', () => {
    expect(SURGE_ZOOM_BADGE_UP).toBe('🔥 买涨蓄能爆发');
    expect(SURGE_ZOOM_BADGE_DOWN).toBe('⚡ 买跌势能下探');
    const samples = [
      SURGE_ZOOM_BADGE_UP,
      SURGE_ZOOM_BADGE_DOWN,
      getSurgeZoomBadgeTitle('UP'),
      getSurgeZoomBadgeTitle('DOWN'),
      `${SURGE_ZOOM_BADGE_UP} +2.8`,
      `${SURGE_ZOOM_BADGE_DOWN} -2.8`,
    ];

    for (const text of samples) {
      expect(containsForbiddenStageText(text), `compliant copy: ${text}`).toBe(false);
    }
  });
});
