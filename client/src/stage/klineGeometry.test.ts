import { describe, expect, it } from 'vitest';
import {
  MARKET_EVENT_TEMPLATES,
  containsForbiddenStageText,
  type Candle,
  type MarketEventCategory,
  type TechnicalPatternState,
} from '@livestock/shared';
import {
  CANDLE_BIRTH_DURATION_MS,
  FLOW_HEADER_HEIGHT,
  GHOST_KEYPOINT_ALPHA,
  IDLE_PATTERN_APPEAR,
  LIVE_PILL_AXIS_CLEARANCE_PX,
  MIN_RIGHT_TAG_RESERVE,
  NEUTRAL_CANDLE_MOTION,
  PATTERN_APPEAR_DURATION_MS,
  buildGeometryRenderPlan,
  clipSegmentToRect,
  computeAxisGridLabelAlpha,
  computeCalloutHorizontalBounds,
  computeCandleBodyRect,
  computeCandleRhythmMotion,
  computeDtLerpAlpha,
  computeFlowSubPanelLayout,
  computePatternAppearProgress,
  computeVolumeMaSeries,
  diagnoseVolumePriceRegime,
  formatEventBannerText,
  formatEventPinLabel,
  formatNetForceBadge,
  generateLightningBolt,
  getCandleVolumeBreakdown,
  getEventBadgeIcon,
  isMarketEventStageEffect,
  layoutCandleEventMarkers,
  layoutPatternKeypoints,
  mergeRightEdgeLevelTags,
  resolveEffectEventCategory,
  resolveMarketEventCategory,
  scaleLinearVolumeBar,
  scaleNonlinearFlowBar,
  type CandleEventMarker,
} from './klineGeometry';
import {
  inferEventCategory,
  resolveMacroEventFlavor,
  shortPinLabel,
} from './klineEventVfx';
import {
  CANNON_RIBBON_DURATION_MS,
  classifyOverlayEffectChannel,
} from './components/EventAndGiftBanners';
import { computeRoundCountdown } from './components/StockHeader';
import {
  buildStageQueryString,
  formatCountdown,
  parseStageUrlOptions,
} from './formatters';

function makePattern(overrides: Partial<TechnicalPatternState> = {}): TechnicalPatternState {
  return {
    id: 'ASCENDING_TRIANGLE',
    name: '上升三角冲锋',
    category: 'BULLISH',
    stageLabel: '末端缩窄蓄力',
    taComment: '能量低点步步抬高紧贴上沿，随时向上冲关！',
    supportPrice: 97.4,
    resistancePrice: 101.6,
    trendDirection: 'UPTREND',
    progress: 0.65,
    signalJustTriggered: false,
    startCandleIndex: 15,
    durationCandles: 16,
    ...overrides,
  };
}

describe('TA Pattern Geometry Overlays & Keypoints', () => {
  it('builds converging triangle polygon & splits formed vs projected rails cleanly', () => {
    const pattern = makePattern({
      id: 'ASCENDING_TRIANGLE',
      geometryLines: [
        { x1Index: 15, y1Price: 101.6, x2Index: 31, y2Price: 101.6, role: 'RESIST_TREND' },
        { x1Index: 15, y1Price: 97.4, x2Index: 31, y2Price: 101.2, role: 'SUPPORT_TREND' },
      ],
    });

    const priceToY = (p: number) => 44 + ((105 - p) / 10) * 290;
    const plan = buildGeometryRenderPlan({
      pattern,
      firstVisibleIndex: 0,
      stepX: 20,
      padLeft: 14,
      padTop: 44,
      plotW: 940,
      priceH: 290,
      latestCandleX: 14 + (24 + 0.5) * 20,
      priceToY,
    });

    expect(plan.polygons).toHaveLength(1);
    expect(plan.polygons[0].kind).toBe('TRIANGLE');
    expect(plan.lines).toHaveLength(2);
    for (const line of plan.lines) {
      expect(line.formedSegment).not.toBeNull();
      expect(line.projectedSegment).not.toBeNull();
      // Formed segment stops at live candle, projected segment continues from exact same point
      expect(line.formedSegment!.x2).toBeCloseTo(line.projectedSegment!.x1, 5);
      expect(line.formedSegment!.y2).toBeCloseTo(line.projectedSegment!.y1, 5);
    }
  });

  it('builds parallel sloping channel fill for DESCENDING_CHANNEL & preserves slope on clip', () => {
    const pattern = makePattern({
      id: 'DESCENDING_CHANNEL',
      category: 'BEARISH',
      geometryLines: [
        { x1Index: 10, y1Price: 102, x2Index: 45, y2Price: 96, role: 'CHANNEL_UPPER' },
        { x1Index: 10, y1Price: 99, x2Index: 45, y2Price: 93, role: 'CHANNEL_LOWER' },
      ],
    });

    const priceToY = (p: number) => 44 + ((105 - p) / 15) * 290;
    const plan = buildGeometryRenderPlan({
      pattern,
      firstVisibleIndex: 5,
      stepX: 28,
      padLeft: 14,
      padTop: 44,
      plotW: 800,
      priceH: 290,
      latestCandleX: 14 + 20 * 28,
      priceToY,
    });

    expect(plan.polygons).toHaveLength(1);
    expect(plan.polygons[0].kind).toBe('CHANNEL');

    // Verify exact slope preservation during Liang-Barsky clip
    const rawDx = 35 * 28;
    const rawDy = priceToY(96) - priceToY(102);
    const expectedSlope = rawDy / rawDx;
    const clipped = clipSegmentToRect(
      14 + 5.5 * 28,
      priceToY(102),
      14 + 40.5 * 28,
      priceToY(96),
      { x: 14, y: 44, w: 800, h: 290 }
    );
    expect(clipped).not.toBeNull();
    const clippedSlope = (clipped!.y2 - clipped!.y1) / (clipped!.x2 - clipped!.x1);
    expect(clippedSlope).toBeCloseTo(expectedSlope, 6);
  });

  it('places reached neon keypoints & 58% alpha ghost guides with zero overlap or clipping', () => {
    const pattern = makePattern({
      id: 'HEAD_SHOULDERS_BOTTOM',
      keypoints: [
        { candleIndex: 16, price: 97.6, label: '左翼', kind: 'TROUGH', reached: true },
        { candleIndex: 20, price: 95.6, label: '谷底', kind: 'TROUGH', reached: true },
        { candleIndex: 21, price: 95.7, label: '突刺!', kind: 'NEEDLE', reached: true },
        { candleIndex: 24, price: 97.8, label: '右翼', kind: 'TROUGH', reached: true },
        { candleIndex: 29, price: 101.8, label: '冲关!', kind: 'BREAKOUT', reached: false },
      ],
    });

    const padLeft = 14;
    const padTop = 44;
    const plotW = 940;
    const priceH = 290;
    const rightTagReserve = 104;
    const priceToY = (p: number) => padTop + ((105 - p) / 12) * priceH;

    const placed = layoutPatternKeypoints({
      pattern,
      firstVisibleIndex: 10,
      lastVisibleIndex: 25,
      stepX: 28,
      padLeft,
      padTop,
      plotW,
      priceH,
      rightTagReserve,
      priceToY,
      measureText: (txt) => txt.length * 10,
      sanitizeLabel: (raw) => raw,
      obstacles: [{ x: padLeft + 6, y: padTop + 2, w: 120, h: 19 }],
    });

    expect(placed).toHaveLength(5);

    const ghost = placed.find((p) => p.label === '冲关!');
    expect(ghost).toBeDefined();
    expect(ghost!.alpha).toBeCloseTo(GHOST_KEYPOINT_ALPHA, 5);

    const reached = placed.filter((p) => p.keypoint.reached);
    expect(reached.every((p) => p.alpha === 1)).toBe(true);

    // TROUGH keypoints use classic Emerald Green (#2EF0A5)
    const trough = placed.find((p) => p.keypoint.kind === 'TROUGH')!;
    expect(trough.accentColor).toBe('#2EF0A5');

    // Every placed micro-tag stays strictly inside plot & left of rightTagReserve, with zero overlap
    const boxes = placed.map((p) => p.tagBox).filter((b): b is NonNullable<typeof b> => b !== null);
    expect(boxes.length).toBe(5);
    for (const box of boxes) {
      expect(box.x).toBeGreaterThanOrEqual(padLeft);
      expect(box.x + box.w).toBeLessThanOrEqual(padLeft + plotW - rightTagReserve);
      expect(box.y).toBeGreaterThanOrEqual(padTop);
      expect(box.y + box.h).toBeLessThanOrEqual(padTop + priceH);
    }

    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const overlaps =
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlaps).toBe(false);
      }
    }
  });

  it('clamps off-screen upcoming BREAKOUT ghost inside plot while deferring far-future non-breakout swings', () => {
    const pattern = makePattern({
      id: 'ASCENDING_TRIANGLE',
      keypoints: [
        { candleIndex: 15, price: 97.4, label: '前低', kind: 'TROUGH', reached: true },
        { candleIndex: 27, price: 100.0, label: '蓄力', kind: 'TROUGH', reached: false },
        { candleIndex: 29, price: 102.8, label: '冲关!', kind: 'BREAKOUT', reached: false },
      ],
    });

    const padLeft = 14;
    const plotW = 942;
    const rightTagReserve = 96;
    const placed = layoutPatternKeypoints({
      pattern,
      firstVisibleIndex: 0,
      lastVisibleIndex: 15,
      stepX: 38.1,
      padLeft,
      padTop: 44,
      plotW,
      priceH: 290,
      rightTagReserve,
      priceToY: (p) => 44 + ((105 - p) / 10) * 290,
      measureText: (txt) => txt.length * 10,
      sanitizeLabel: (raw) => raw,
    });

    const labels = placed.map((p) => p.label);
    expect(labels).toContain('前低');
    expect(labels).toContain('冲关!');
    expect(labels).not.toContain('蓄力');

    const breakout = placed.find((p) => p.label === '冲关!')!;
    expect(breakout.clampedToRight).toBe(true);
    expect(breakout.alpha).toBeCloseTo(GHOST_KEYPOINT_ALPHA, 5);
    expect(breakout.tagBox).not.toBeNull();
    expect(breakout.tagBox!.x + breakout.tagBox!.w).toBeLessThanOrEqual(
      padLeft + plotW - rightTagReserve
    );
  });
});

describe('Pill Collision Elimination & Overlay Routing', () => {
  it('merges right-edge arcade boundary pills within 0.05 into a single combined pill', () => {
    const merged = mergeRightEdgeLevelTags([
      {
        price: 95.77,
        y: 120,
        shortName: '顶线',
        lineStroke: 'orange',
        lineDash: [7, 4],
        lineWidth: 1.5,
        pillStroke: 'orange',
        pillFill: 'brown',
        textColor: '#fff',
        priority: 4,
      },
      {
        price: 95.77,
        y: 120,
        shortName: '中线',
        lineStroke: 'purple',
        lineDash: [5, 3],
        lineWidth: 1.6,
        pillStroke: 'purple',
        pillFill: 'indigo',
        textColor: '#fff',
        priority: 5,
      },
      {
        price: 95.8,
        y: 119,
        shortName: '基准',
        lineStroke: 'gray',
        lineDash: [4, 4],
        lineWidth: 1.1,
        pillStroke: 'gray',
        pillFill: 'slate',
        textColor: '#fff',
        priority: 1,
      },
      {
        price: 91.2,
        y: 260,
        shortName: '防线',
        lineStroke: '#38BDF8',
        lineDash: [7, 4],
        lineWidth: 1.5,
        pillStroke: '#38BDF8',
        pillFill: '#082F49',
        textColor: '#fff',
        priority: 4,
      },
    ]);

    expect(merged).toHaveLength(2);
    expect(merged[0].label).toBe('中线/顶线/基准 95.77');
    expect(merged[1].label).toBe('防线 91.20');
    expect(containsForbiddenStageText(merged[0].label)).toBe(false);
    expect(containsForbiddenStageText(merged[1].label)).toBe(false);
  });

  it('merges midline + top line within 0.04 into 中线/顶线', () => {
    const merged = mergeRightEdgeLevelTags([
      {
        price: 95.77,
        y: 120,
        shortName: '中线',
        lineStroke: 'purple',
        lineDash: [5, 3],
        lineWidth: 1.6,
        pillStroke: 'purple',
        pillFill: 'indigo',
        textColor: '#fff',
        priority: 5,
      },
      {
        price: 95.8,
        y: 119,
        shortName: '顶线',
        lineStroke: 'orange',
        lineDash: [7, 4],
        lineWidth: 1.5,
        pillStroke: 'orange',
        pillFill: 'brown',
        textColor: '#fff',
        priority: 4,
      },
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0].label).toBe('中线/顶线 95.77');
    expect(containsForbiddenStageText(merged[0].label)).toBe(false);
  });

  it('keeps 3-lane floating callouts strictly left of rightTagReserve >= 96px on every frame', () => {
    const padLeft = 14;
    const plotW = 942;
    for (const progress of [0, 0.04, 0.12, 0.5, 0.95]) {
      const { bx, tw, rightBoundary } = computeCalloutHorizontalBounds({
        padLeft,
        plotW,
        textWidth: 210,
        rightTagReserve: 80, // enforces MIN_RIGHT_TAG_RESERVE (96)
        progress,
      });
      expect(rightBoundary).toBe(padLeft + plotW - MIN_RIGHT_TAG_RESERVE);
      expect(bx + tw).toBeLessThanOrEqual(padLeft + plotW - MIN_RIGHT_TAG_RESERVE);
      expect(bx).toBeGreaterThanOrEqual(padLeft + 10);
    }
  });

  it('reserves CenterSplash strictly for rare climaxes and routes LIKE_CANNON_FIRE to 1.4s kinetic ribbon', () => {
    expect(classifyOverlayEffectChannel('LIMIT_UP_SEAL')).toBe('CENTER_SPLASH');
    expect(classifyOverlayEffectChannel('LIMIT_DOWN_SEAL')).toBe('CENTER_SPLASH');
    expect(classifyOverlayEffectChannel('BOARD_BROKEN')).toBe('CENTER_SPLASH');
    expect(classifyOverlayEffectChannel('FLOOR_TO_CEILING')).toBe('CENTER_SPLASH');
    expect(classifyOverlayEffectChannel('LIQUIDATION_BURST')).toBe('CENTER_SPLASH');

    expect(classifyOverlayEffectChannel('LIKE_CANNON_FIRE')).toBe('CANNON_RIBBON');
    expect(classifyOverlayEffectChannel('RETAIL_RALLY')).toBe('CANNON_RIBBON');
    expect(classifyOverlayEffectChannel('GIFT_SPECTACLE')).toBe('GIFT_BANNER');
    expect(classifyOverlayEffectChannel('BIG_ORDER')).toBe('NONE');
    expect(CANNON_RIBBON_DURATION_MS).toBe(1400);
  });
});

describe('Bidirectional Flow Sub-Panel & Smooth 30/60/120fps Feel', () => {
  it('dedicates 16px top header strip so tallest buy bar never collides with flow header', () => {
    const flowTop = 350;
    const flowH = 86;
    const layout = computeFlowSubPanelLayout(flowTop, flowH);

    expect(layout.barPlotTop).toBe(flowTop + FLOW_HEADER_HEIGHT);
    expect(layout.barPlotTop).toBe(366);

    const maxBuyH = scaleNonlinearFlowBar(10000, 10000, layout.maxHalfBarH);
    const barTop = layout.flowMidY - maxBuyH;
    expect(barTop).toBeGreaterThanOrEqual(layout.barPlotTop);
  });

  it('uses nonlinear pow(val/maxFlow, 0.65) scaling so normal bars stay vivid after whale spikes', () => {
    const maxHalf = 30;
    const linearSmall = (0.1) * maxHalf; // 3px
    const nonlinearSmall = scaleNonlinearFlowBar(100, 1000, maxHalf);
    expect(nonlinearSmall).toBeCloseTo(Math.pow(0.1, 0.65) * maxHalf, 5);
    expect(nonlinearSmall).toBeGreaterThan(linearSmall * 2);
    expect(scaleNonlinearFlowBar(1000, 1000, maxHalf)).toBeCloseTo(maxHalf, 5);
    expect(scaleNonlinearFlowBar(0, 1000, maxHalf)).toBe(0);
  });

  it('formats compliant right-edge net-force badges', () => {
    const bull = formatNetForceBadge(68);
    expect(bull.text).toBe('上冲领先 +36%');
    expect(bull.direction).toBe('BULL');

    const bear = formatNetForceBadge(38);
    expect(bear.text).toBe('下压领先 -24%');
    expect(bear.direction).toBe('BEAR');

    const even = formatNetForceBadge(50);
    expect(even.text).toBe('红绿均衡 0%');
    expect(even.direction).toBe('NEUTRAL');

    for (const txt of [bull.text, bear.text, even.text]) {
      expect(containsForbiddenStageText(txt)).toBe(false);
    }
  });

  it('converges identically across 30fps, 60fps, and 120fps via dt-normalized 1 - exp(-dt * 18)', () => {
    const simulate = (fps: number, durationSec: number) => {
      const dt = 1 / fps;
      const steps = Math.round(durationSec * fps);
      let cur = 100;
      const target = 101;
      for (let i = 0; i < steps; i++) {
        cur += (target - cur) * computeDtLerpAlpha(dt, 18);
      }
      return cur;
    };

    const at30 = simulate(30, 0.25);
    const at60 = simulate(60, 0.25);
    const at120 = simulate(120, 0.25);

    expect(Math.abs(at30 - at60)).toBeLessThan(0.005);
    expect(Math.abs(at60 - at120)).toBeLessThan(0.005);
    expect(Math.abs(101 - at30)).toBeLessThan(0.015);
  });

  it('centers minimal Doji bodies vertically around yOpen (yOpen - 1.5)', () => {
    const doji = computeCandleBodyRect(200, 200, 3);
    expect(doji.bodyTop).toBe(198.5);
    expect(doji.bodyHeight).toBe(3);

    const tall = computeCandleBodyRect(200, 180, 3);
    expect(tall.bodyTop).toBe(180);
    expect(tall.bodyHeight).toBe(20);
  });

  it('suppresses right-axis grid numbers within ±16px of live price pill', () => {
    expect(computeAxisGridLabelAlpha(200, 200)).toBe(0);
    expect(computeAxisGridLabelAlpha(215.9, 200)).toBe(0);
    expect(computeAxisGridLabelAlpha(184.1, 200)).toBe(0);
    expect(computeAxisGridLabelAlpha(200 + LIVE_PILL_AXIS_CLEARANCE_PX, 200)).toBeGreaterThan(0);
    expect(computeAxisGridLabelAlpha(230, 200)).toBe(1);
  });
});

describe('Random K-Line Event Spectacles, Procedural Lightning & Candle Pins', () => {
  it('resolves all 5 event categories from meta.category, vfxStyle, kind, and keywords', () => {
    expect(resolveMarketEventCategory({ category: 'BULL' })).toBe('BULL');
    expect(resolveMarketEventCategory({ vfxStyle: 'LIGHTNING_STRIKE' })).toBe('BEAR');
    expect(resolveMarketEventCategory({ vfxStyle: 'CYBER_VORTEX' })).toBe('CHAOS');
    expect(resolveMarketEventCategory({ vfxStyle: 'METEOR_RESCUE' })).toBe('RESCUE');
    expect(resolveMarketEventCategory({ vfxStyle: 'FROST_FREEZE' })).toBe('FREEZE');
    expect(resolveMarketEventCategory({ kind: 'POLICY_RESCUE' })).toBe('RESCUE');
    expect(resolveMarketEventCategory({ kind: 'CIRCUIT_BREAKER' })).toBe('FREEZE');
    expect(resolveMarketEventCategory({ kind: 'VOLATILITY_STORM' })).toBe('CHAOS');
    expect(resolveMarketEventCategory({ title: '风向突变遇冷' })).toBe('BEAR');

    const marketEvt = {
      id: 'evt-1',
      type: 'MARKET_EVENT' as const,
      timestamp: Date.now(),
      title: '风向突变遇冷',
      meta: { category: 'BEAR' as const, vfxStyle: 'LIGHTNING_STRIKE' as const, candleIndex: 18 },
    };
    expect(isMarketEventStageEffect(marketEvt)).toBe(true);
    expect(resolveEffectEventCategory(marketEvt)).toBe('BEAR');
  });

  it('formats concise 100%-compliant event pin labels and upper-center banner headlines', () => {
    const pass = (raw: string, fb: string) => (containsForbiddenStageText(raw) ? fb : raw);
    const pins = [
      formatEventPinLabel('突发热搜第一', 'BULL', pass),
      formatEventPinLabel('风向突变遇冷', 'BEAR', pass),
      formatEventPinLabel('极限过山车大乱斗', 'CHAOS', pass),
      formatEventPinLabel('天降暖风全员返场', 'RESCUE', pass),
      formatEventPinLabel('中场波幅冷静期', 'FREEZE', pass),
    ];
    expect(pins).toEqual([
      '🔥 突发热搜',
      '⚡ 风向突变',
      '🎢 过山车',
      '🌈 天降暖风',
      '❄️ 冷静期',
    ]);
    for (const label of pins) {
      expect(containsForbiddenStageText(label)).toBe(false);
    }

    const banner = formatEventBannerText('📰 风向突变遇冷', 'BEAR', true, pass);
    expect(banner).toBe('⚡ 随机事件 · 风向突变遇冷');
    expect(containsForbiddenStageText(banner)).toBe(false);
  });

  it('maps ALL 16 arcade MARKET_EVENT_TEMPLATES to bespoke pins, categories, icons, and VFX flavors', () => {
    const pass = (raw: string, fb: string) => (containsForbiddenStageText(raw) ? fb : raw);
    expect(MARKET_EVENT_TEMPLATES).toHaveLength(16);

    const expectedById: Record<string, { category: MarketEventCategory; pin: string }> = {
      viral_hype_wave: { category: 'BULL', pin: '🧋 奶茶续命' },
      short_squeeze_rally: { category: 'BULL', pin: '🚀 连击狂潮' },
      boss_support_surge: { category: 'BULL', pin: '🐱 哈基米冲' },
      mood_warm_breeze: { category: 'BULL', pin: '🎆 热力烟花' },
      crowd_resonance_rally: { category: 'BULL', pin: '💎 深V逆袭' },
      trending_top_one: { category: 'BULL', pin: '🔥 热搜第一' },
      sudden_roast_wave: { category: 'BEAR', pin: '🌧️ 突降暴雨' },
      heavy_bear_pressure: { category: 'BEAR', pin: '🧊 空调16度' },
      hype_cooldown_fade: { category: 'BEAR', pin: '🌬️ 极地寒流' },
      plot_twist_drop: { category: 'BEAR', pin: '🎭 剧情反转' },
      death_cross_alert: { category: 'BEAR', pin: '❄️ 冰风暴' },
      whipsaw_pinbar: { category: 'CHAOS', pin: '⚡ 双向突刺' },
      rollercoaster_washout: { category: 'CHAOS', pin: '🎢 过山车' },
      liquidity_tide: { category: 'CHAOS', pin: '🌊 能量潮汐' },
      warm_wind_rescue: { category: 'RESCUE', pin: '🛵 外卖免单' },
      midgame_calm_pause: { category: 'FREEZE', pin: '⏱️ 冷静蓄力' },
    };

    const flavorsById = new Set<string>();
    const flavorsByText = new Set<string>();

    for (const tpl of MARKET_EVENT_TEMPLATES) {
      const expected = expectedById[tpl.id];
      expect(expected, `Missing expectation for template ${tpl.id}`).toBeDefined();

      // Category inference from kind AND from title+headline alone (without kind/category)
      expect(resolveMarketEventCategory({ kind: tpl.kind })).toBe(expected.category);
      expect(inferEventCategory({ title: tpl.title, subtitle: tpl.headline })).toBe(
        expected.category
      );

      // Bespoke crisp pin label & banner text
      const pin = shortPinLabel(tpl.title, expected.category, pass);
      expect(pin).toBe(expected.pin);
      expect(containsForbiddenStageText(pin)).toBe(false);

      const banner = formatEventBannerText(tpl.title, expected.category, true, pass);
      expect(banner.startsWith(getEventBadgeIcon(tpl.title, expected.category))).toBe(true);
      expect(containsForbiddenStageText(banner)).toBe(false);

      // All 16 templates resolve to 16 distinct non-DEFAULT VFX flavors (with or without templateId)
      const flavorWithId = resolveMacroEventFlavor(`${tpl.id} ${tpl.title} ${tpl.headline}`);
      const flavorByText = resolveMacroEventFlavor(`${tpl.title} ${tpl.headline}`);
      expect(flavorWithId).not.toBe('DEFAULT');
      expect(flavorByText).toBe(flavorWithId);
      flavorsById.add(flavorWithId);
      flavorsByText.add(flavorByText);
    }

    expect(flavorsById.size).toBe(16);
    expect(flavorsByText.size).toBe(16);

    // Bespoke arcade VFX flavor detection from compact pin labels
    expect(resolveMacroEventFlavor('🧋 奶茶续命')).toBe('RATE_CUT');
    expect(resolveMacroEventFlavor('🐱 哈基米冲')).toBe('QUANT_SCAN');
    expect(resolveMacroEventFlavor('🎆 热力烟花')).toBe('GOLDEN_CROSS');
    expect(resolveMacroEventFlavor('🌧️ 突降暴雨')).toBe('BLACK_SWAN');
    expect(resolveMacroEventFlavor('🧊 空调16度')).toBe('RATE_HIKE');
    expect(resolveMacroEventFlavor('🎭 剧情反转')).toBe('TRAP_GATE');
    expect(resolveMacroEventFlavor('⚡ 双向突刺')).toBe('WHIPSAW_PIN');
  });

  it('computes unified 15:00 active round countdown with final-30s urgent pulse and portrait-locked URL options', () => {
    // PRE_OPEN (00:15)
    const pre = computeRoundCountdown('PRE_OPEN', 15, false);
    expect(formatCountdown(pre.remainingSec)).toBe('00:15');
    expect(pre.totalSec).toBe(15);
    expect(pre.progressPct).toBe(100);
    expect(pre.isActiveBattle).toBe(false);
    expect(pre.isUrgent).toBe(false);

    // MORNING_SESSION start (360 + 360 + 180 = 900s = 15:00)
    const morning = computeRoundCountdown('MORNING_SESSION', 360, false);
    expect(formatCountdown(morning.remainingSec)).toBe('15:00');
    expect(morning.totalSec).toBe(900);
    expect(morning.progressPct).toBeCloseTo(100, 4);
    expect(morning.isActiveBattle).toBe(true);
    expect(morning.isUrgent).toBe(false);

    // MIDDAY_EVENT start (360 + 180 = 540s = 09:00)
    const midday = computeRoundCountdown('MIDDAY_EVENT', 360, false);
    expect(formatCountdown(midday.remainingSec)).toBe('09:00');
    expect(midday.progressPct).toBeCloseTo(60, 4);
    expect(midday.isUrgent).toBe(false);

    // CLOSING_BELL start (180s = 03:00) vs final 30s urgent pulse vs paused
    const closingStart = computeRoundCountdown('CLOSING_BELL', 180, false);
    expect(formatCountdown(closingStart.remainingSec)).toBe('03:00');
    expect(closingStart.progressPct).toBeCloseTo(20, 4);
    expect(closingStart.isUrgent).toBe(false);

    const closingUrgent = computeRoundCountdown('CLOSING_BELL', 30, false);
    expect(formatCountdown(closingUrgent.remainingSec)).toBe('00:30');
    expect(closingUrgent.isUrgent).toBe(true);

    const closingPaused = computeRoundCountdown('CLOSING_BELL', 18, true);
    expect(closingPaused.isUrgent).toBe(false);

    // SETTLEMENT (00:20)
    const settle = computeRoundCountdown('SETTLEMENT', 20, false);
    expect(formatCountdown(settle.remainingSec)).toBe('00:20');
    expect(settle.totalSec).toBe(20);
    expect(settle.isActiveBattle).toBe(false);
    expect(settle.isUrgent).toBe(false);

    // Portrait-only URL parsing gracefully ignores ?layout=landscape
    const parsed = parseStageUrlOptions('?layout=landscape&bg=chroma&obs=1');
    expect(parsed.layout).toBe('vertical');
    expect(parsed.bg).toBe('chroma');
    expect(parsed.obs).toBe(true);
    expect(buildStageQueryString(parsed)).toContain('layout=vertical');
  });

  it('generates deterministic branching lightning bolts locked from top edge onto candle tip', () => {
    const bolt = generateLightningBolt({
      startX: 520,
      startY: 44,
      endX: 540,
      endY: 220,
      segments: 10,
      jitterX: 28,
      seed: 4219,
    });
    expect(bolt.mainPath).toHaveLength(11);
    expect(bolt.mainPath[0]).toEqual({ x: 520, y: 44 });
    expect(bolt.mainPath[bolt.mainPath.length - 1]).toEqual({ x: 540, y: 220 });
    expect(bolt.branches.length).toBeGreaterThanOrEqual(2);
    expect(bolt.branches.every((b) => b.length >= 4)).toBe(true);

    // Identical seed produces deterministic lightning geometry
    const bolt2 = generateLightningBolt({
      startX: 520,
      startY: 44,
      endX: 540,
      endY: 220,
      segments: 10,
      jitterX: 28,
      seed: 4219,
    });
    expect(bolt2).toEqual(bolt);
  });

  it('anchors scrolling candle event marker pins with zero overlap and rightTagReserve clearance', () => {
    const markers: CandleEventMarker[] = [
      { id: 'm1', candleIndex: 20, price: 101.2, category: 'BULL', pinLabel: '🔥 突发热搜', createdAt: 1000 },
      { id: 'm2', candleIndex: 21, price: 99.8, category: 'BEAR', pinLabel: '⚡ 风向突变', createdAt: 2000 },
      { id: 'm3', candleIndex: 35, price: 100.5, category: 'RESCUE', pinLabel: '🌈 天降暖风', createdAt: 3000 },
    ];
    const padLeft = 14;
    const padTop = 44;
    const plotW = 940;
    const priceH = 290;
    const rightTagReserve = 104;

    const placed = layoutCandleEventMarkers({
      markers,
      firstVisibleIndex: 10,
      lastVisibleIndex: 36,
      stepX: 26,
      padLeft,
      padTop,
      plotW,
      priceH,
      rightTagReserve,
      priceToY: (p) => padTop + ((105 - p) / 10) * priceH,
      measureText: (txt) => txt.length * 10,
    });

    expect(placed).toHaveLength(3);
    for (const item of placed) {
      expect(item.pillBox.x).toBeGreaterThanOrEqual(padLeft + 6);
      expect(item.pillBox.x + item.pillBox.w).toBeLessThanOrEqual(padLeft + plotW - rightTagReserve);
      expect(item.pillBox.y).toBeGreaterThanOrEqual(padTop + 50);
      expect(item.pillBox.y + item.pillBox.h).toBeLessThanOrEqual(padTop + priceH - 50);
    }

    // Adjacent candle pins (candle 20 & candle 21) stagger cleanly without overlapping
    const a = placed[0].pillBox;
    const b = placed[1].pillBox;
    const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
    expect(overlaps).toBe(false);
  });

  it('computes bounded, beat-synced K-line candle motion with birth spring overshoot and paused freeze', () => {
    // 1. Paused or NaN timestamp -> strictly neutral motion
    expect(
      computeCandleRhythmMotion({
        indexFromLatest: 0,
        candleAgeMs: 80,
        nowMs: 1200,
        feverBeat: 1,
        feverIntensity: 1,
        momentumVel: 1,
        paused: true,
      })
    ).toEqual(NEUTRAL_CANDLE_MOTION);

    expect(
      computeCandleRhythmMotion({
        indexFromLatest: 0,
        candleAgeMs: 80,
        nowMs: Number.NaN,
        feverBeat: 1,
        feverIntensity: 1,
        momentumVel: 1,
        paused: false,
      })
    ).toEqual(NEUTRAL_CANDLE_MOTION);

    // 2. New candle birth spring: starts compact, overshoots > 1 mid-pop, settles to 1.0 after CANDLE_BIRTH_DURATION_MS
    const earlyBirth = computeCandleRhythmMotion({
      indexFromLatest: 0,
      candleAgeMs: 25,
      nowMs: 1000,
      feverBeat: 0,
      feverIntensity: 0,
      momentumVel: 0,
      paused: false,
    });
    const midBirth = computeCandleRhythmMotion({
      indexFromLatest: 0,
      candleAgeMs: 180,
      nowMs: 1180,
      feverBeat: 0,
      feverIntensity: 0,
      momentumVel: 0,
      paused: false,
    });
    const settled = computeCandleRhythmMotion({
      indexFromLatest: 0,
      candleAgeMs: CANDLE_BIRTH_DURATION_MS + 50,
      nowMs: 1500,
      feverBeat: 0,
      feverIntensity: 0,
      momentumVel: 0,
      paused: false,
    });
    expect(earlyBirth.scaleY).toBeLessThan(0.8);
    expect(earlyBirth.glowBoost).toBeGreaterThan(0.7);
    expect(midBirth.scaleY).toBeGreaterThan(1.0);
    expect(settled.scaleY).toBeCloseTo(1.0, 5);
    expect(settled.scaleW).toBeCloseTo(1.0, 5);

    // 3. Fever kick beat amplifies width breath, glowBoost, and rhythmic jitter compared to calm idle
    const calm = computeCandleRhythmMotion({
      indexFromLatest: 0,
      candleAgeMs: null,
      nowMs: 2500,
      feverBeat: 0,
      feverIntensity: 0,
      momentumVel: 0,
      paused: false,
    });
    const onBeat = computeCandleRhythmMotion({
      indexFromLatest: 0,
      candleAgeMs: null,
      nowMs: 2500,
      feverBeat: 1,
      feverIntensity: 1,
      feverBpm: 145,
      momentumVel: 0.6,
      paused: false,
    });
    expect(onBeat.scaleW).toBeGreaterThan(calm.scaleW);
    expect(onBeat.glowBoost).toBeGreaterThan(calm.glowBoost);

    // 4. Recency weighting + strict safety bounds across all candle slots
    const olderOnBeat = computeCandleRhythmMotion({
      indexFromLatest: 25,
      candleAgeMs: null,
      nowMs: 2500,
      feverBeat: 1,
      feverIntensity: 1,
      feverBpm: 145,
      momentumVel: 0.6,
      paused: false,
    });
    expect(onBeat.scaleW).toBeGreaterThan(olderOnBeat.scaleW);
    expect(Math.abs(onBeat.offsetX)).toBeLessThanOrEqual(2.2);
    expect(Math.abs(onBeat.offsetY)).toBeLessThanOrEqual(5.5);

    // 5. Zero phase discontinuity when feverIntensity crosses 0.05 or across the 60s modulo wrap
    const justBelowFever = computeCandleRhythmMotion({
      indexFromLatest: 0,
      candleAgeMs: null,
      nowMs: 50_600,
      feverBeat: 0.5,
      feverIntensity: 0.049,
      feverBpm: 145,
      momentumVel: 0.2,
      paused: false,
    });
    const justAboveFever = computeCandleRhythmMotion({
      indexFromLatest: 0,
      candleAgeMs: null,
      nowMs: 50_600,
      feverBeat: 0.5,
      feverIntensity: 0.051,
      feverBpm: 145,
      momentumVel: 0.2,
      paused: false,
    });
    expect(Math.abs(justAboveFever.offsetY - justBelowFever.offsetY)).toBeLessThan(0.05);
    expect(Math.abs(justAboveFever.offsetX - justBelowFever.offsetX)).toBeLessThan(0.05);

    const beforeWrap = computeCandleRhythmMotion({
      indexFromLatest: 2,
      candleAgeMs: null,
      nowMs: 59_999,
      feverBeat: 0,
      feverIntensity: 0,
      momentumVel: 0.3,
      paused: false,
    });
    const afterWrap = computeCandleRhythmMotion({
      indexFromLatest: 2,
      candleAgeMs: null,
      nowMs: 60_001,
      feverBeat: 0,
      feverIntensity: 0,
      momentumVel: 0.3,
      paused: false,
    });
    expect(Math.abs(afterWrap.offsetY - beforeWrap.offsetY)).toBeLessThan(0.05);
    expect(Math.abs(afterWrap.offsetX - beforeWrap.offsetX)).toBeLessThan(0.05);
  });

  it('computes progressive holographic sweep, badge pop, and reticle lock-on for potential TA structure appearances', () => {
    // Inactive before start, after expiration, or on invalid inputs
    expect(computePatternAppearProgress(0, 1000)).toEqual(IDLE_PATTERN_APPEAR);
    expect(computePatternAppearProgress(2000, 1999)).toEqual(IDLE_PATTERN_APPEAR);
    expect(computePatternAppearProgress(1000, 1000 + PATTERN_APPEAR_DURATION_MS)).toEqual(
      IDLE_PATTERN_APPEAR
    );

    const t1 = computePatternAppearProgress(1000, 1220, PATTERN_APPEAR_DURATION_MS);
    const t2 = computePatternAppearProgress(1000, 1550, PATTERN_APPEAR_DURATION_MS);
    const t3 = computePatternAppearProgress(1000, 2400, PATTERN_APPEAR_DURATION_MS);

    expect(t1.active).toBe(true);
    expect(t1.scanXRatio).toBeGreaterThan(0);
    expect(t1.scanXRatio).toBeLessThan(t2.scanXRatio);
    expect(t2.scanXRatio).toBeLessThanOrEqual(t3.scanXRatio);
    expect(t3.scanXRatio).toBeCloseTo(1, 4);
    expect(t1.badgeScale).toBeGreaterThan(1.0);
    expect(t1.lockRingAlpha).toBeGreaterThan(0);
    expect(t3.lockRingAlpha).toBe(0);
    expect(t3.glowAlpha).toBeGreaterThan(0);
    expect(t3.glowAlpha).toBeLessThan(t2.glowAlpha);
  });
});

function makeVolumeCandle(
  index: number,
  open: number,
  close: number,
  buyVolume: number,
  sellVolume: number,
  volumeOverride?: number
): Candle {
  return {
    index,
    timestamp: 1000 + index * 3000,
    open,
    high: Math.max(open, close) + 0.1,
    low: Math.min(open, close) - 0.1,
    close,
    volume: volumeOverride ?? buyVolume + sellVolume,
    buyVolume,
    sellVolume,
  };
}

describe('Rigorous Linear Volume Histogram, 10-Bar Volume MA & Volume-Price Regime Diagnosis', () => {
  it('extracts exact real buy/sell volumes and scales linear histogram bars faithfully', () => {
    const split = getCandleVolumeBreakdown(makeVolumeCandle(0, 100, 101, 180, 60, 999));
    expect(split).toEqual({ buyVolume: 180, sellVolume: 60, totalVolume: 240 });

    const fallback = getCandleVolumeBreakdown(makeVolumeCandle(1, 100, 101, 0, 0, 200));
    expect(fallback.totalVolume).toBe(200);
    expect(fallback.buyVolume).toBeCloseTo(130, 5);
    expect(fallback.sellVolume).toBeCloseTo(70, 5);

    const zero = getCandleVolumeBreakdown(makeVolumeCandle(2, 100, 100, 0, 0, 0));
    expect(zero).toEqual({ buyVolume: 0, sellVolume: 0, totalVolume: 0 });

    // Strict linear scaling: 2:1 volume produces exact 2:1 pixel height; 0 stays 0; tiny positive floors at 2px
    expect(scaleLinearVolumeBar(0, 1000, 60)).toBe(0);
    expect(scaleLinearVolumeBar(1, 1000, 60)).toBe(2);
    expect(scaleLinearVolumeBar(250, 1000, 60)).toBeCloseTo(15, 5);
    expect(scaleLinearVolumeBar(500, 1000, 60)).toBeCloseTo(30, 5);
    expect(scaleLinearVolumeBar(1000, 1000, 60)).toBeCloseTo(60, 5);
  });

  it('computes 10-bar volume MA with smooth expanding prefix from bar 0 and sliding window thereafter', () => {
    expect(computeVolumeMaSeries([])).toEqual([]);

    const candles = Array.from({ length: 12 }, (_, i) =>
      makeVolumeCandle(i, 100, 100.1, (i + 1) * 60, (i + 1) * 40)
    );
    // Total volumes are 100, 200, 300, ..., 1200
    const ma = computeVolumeMaSeries(candles, 10);
    expect(ma).toHaveLength(12);
    expect(ma[0]).toBeCloseTo(100, 5); // [100] / 1
    expect(ma[1]).toBeCloseTo(150, 5); // [100, 200] / 2
    expect(ma[4]).toBeCloseTo(300, 5); // [100..500] / 5
    expect(ma[9]).toBeCloseTo(550, 5); // [100..1000] / 10
    expect(ma[10]).toBeCloseTo(650, 5); // [200..1100] / 10
    expect(ma[11]).toBeCloseTo(750, 5); // [300..1200] / 10
  });

  it('diagnoses ALL 6 volume-price regimes accurately against trailing 10 completed bars', () => {
    // 10 completed baseline bars each with totalVolume = 100 (buy 50, sell 50)
    const baseline = Array.from({ length: 10 }, (_, i) =>
      makeVolumeCandle(i, 100, 100.05, 50, 50)
    );

    // 1. EXPAND_UP: volRatio >= 1.50 && pct >= 0.0012
    const expandUp = diagnoseVolumePriceRegime([
      ...baseline,
      makeVolumeCandle(10, 100, 100.4, 160, 50), // 210 / 100 = 2.1
    ]);
    expect(expandUp.kind).toBe('EXPAND_UP');
    expect(expandUp.label).toBe('🔥 爆量上冲');
    expect(expandUp.ratioText).toBe('2.1倍');
    expect(expandUp.tone).toBe('bull');
    expect(expandUp.buyPct).toBe(76);
    expect(expandUp.sellPct).toBe(24);
    expect(containsForbiddenStageText(expandUp.pillText)).toBe(false);

    // 2. DRY_UP: volRatio <= 0.65 && pct >= 0.0012
    const dryUp = diagnoseVolumePriceRegime([
      ...baseline,
      makeVolumeCandle(10, 100, 100.35, 30, 10), // 40 / 100 = 0.4
    ]);
    expect(dryUp.kind).toBe('DRY_UP');
    expect(dryUp.label).toBe('✨ 轻推上冲');
    expect(dryUp.ratioText).toBe('0.4倍');
    expect(dryUp.tone).toBe('warn');
    expect(containsForbiddenStageText(dryUp.pillText)).toBe(false);

    // 3. EXPAND_DOWN: volRatio >= 1.50 && pct <= -0.0012
    const expandDown = diagnoseVolumePriceRegime([
      ...baseline,
      makeVolumeCandle(10, 100, 99.5, 40, 160), // 200 / 100 = 2.0
    ]);
    expect(expandDown.kind).toBe('EXPAND_DOWN');
    expect(expandDown.label).toBe('⚡ 爆量下压');
    expect(expandDown.ratioText).toBe('2.0倍');
    expect(expandDown.tone).toBe('bear');
    expect(containsForbiddenStageText(expandDown.pillText)).toBe(false);

    // 4. SHRINK_PULLBACK: volRatio <= 0.65 && pct <= -0.0012
    const shrinkPullback = diagnoseVolumePriceRegime([
      ...baseline,
      makeVolumeCandle(10, 100, 99.7, 20, 30), // 50 / 100 = 0.5
    ]);
    expect(shrinkPullback.kind).toBe('SHRINK_PULLBACK');
    expect(shrinkPullback.label).toBe('🧊 轻压回弹');
    expect(shrinkPullback.ratioText).toBe('0.5倍');
    expect(shrinkPullback.tone).toBe('cool');
    expect(containsForbiddenStageText(shrinkPullback.pillText)).toBe(false);

    // 5. STALL_HIGH_VOL: volRatio >= 1.80 && |pct| < 0.0012
    const stallHighVol = diagnoseVolumePriceRegime([
      ...baseline,
      makeVolumeCandle(10, 100, 100.05, 110, 90), // 200 / 100 = 2.0, pct = 0.0005
    ]);
    expect(stallHighVol.kind).toBe('STALL_HIGH_VOL');
    expect(stallHighVol.label).toBe('💥 激战对撞');
    expect(stallHighVol.ratioText).toBe('2.0倍');
    expect(stallHighVol.tone).toBe('gold');
    expect(containsForbiddenStageText(stallHighVol.pillText)).toBe(false);

    // 6. BALANCED: normal ratio or flat small volume
    const balanced = diagnoseVolumePriceRegime([
      ...baseline,
      makeVolumeCandle(10, 100, 100.2, 55, 45), // 100 / 100 = 1.0
    ]);
    expect(balanced.kind).toBe('BALANCED');
    expect(balanced.label).toBe('⚡ 能量平稳');
    expect(balanced.ratioText).toBe('1.0倍');
    expect(balanced.tone).toBe('neutral');
    expect(containsForbiddenStageText(balanced.pillText)).toBe(false);
  });

  it('prevents early-bar false dry flashes while reacting immediately to live volume surges', () => {
    const nineNormal = Array.from({ length: 9 }, (_, i) =>
      makeVolumeCandle(i, 100, 100.02, 50, 50)
    );
    const strongClosed = makeVolumeCandle(9, 100, 100.5, 140, 40); // 180 -> EXPAND_UP vs 100 avg

    // Case A: brand-new live bar (15% elapsed) with tiny volume (12) rising +0.3%
    // MUST evaluate the just-closed bar instead of falsely flashing DRY_UP!
    const earlyFresh = diagnoseVolumePriceRegime(
      [...nineNormal, strongClosed, makeVolumeCandle(10, 100.5, 100.85, 8, 4)],
      0.15
    );
    expect(earlyFresh.evaluatedLive).toBe(false);
    expect(earlyFresh.kind).toBe('EXPAND_UP');
    expect(earlyFresh.ratioText).toBe('1.8倍');

    // Case B: brand-new live bar (20% elapsed) ALREADY surging >= 1.35× average (190 vs ~108 avg)
    // MUST immediately evaluate the live bar and flag EXPAND_DOWN!
    const earlySurge = diagnoseVolumePriceRegime(
      [...nineNormal, strongClosed, makeVolumeCandle(10, 100.5, 100.0, 30, 160)],
      0.2
    );
    expect(earlySurge.evaluatedLive).toBe(true);
    expect(earlySurge.kind).toBe('EXPAND_DOWN');

    // Case C: past halfway (70% elapsed) at healthy normal pace (70 / 0.70 = 100) stays BALANCED
    const baseline10 = Array.from({ length: 10 }, (_, i) =>
      makeVolumeCandle(i, 100, 100.02, 50, 50)
    );
    const midNormal = diagnoseVolumePriceRegime(
      [...baseline10, makeVolumeCandle(10, 100, 100.3, 45, 25)],
      0.7
    );
    expect(midNormal.evaluatedLive).toBe(true);
    expect(midNormal.kind).toBe('BALANCED');

    // Case D: past halfway (70% elapsed) with genuinely dry volume (28 / 0.70 = 40 = 0.4倍) flags DRY_UP
    const midDry = diagnoseVolumePriceRegime(
      [...baseline10, makeVolumeCandle(10, 100, 100.3, 20, 8)],
      0.7
    );
    expect(midDry.evaluatedLive).toBe(true);
    expect(midDry.kind).toBe('DRY_UP');
    expect(midDry.ratioText).toBe('0.4倍');
  });
});
