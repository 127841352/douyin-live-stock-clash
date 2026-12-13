import type {
  ActiveMarketEvent,
  Candle,
  MarketEventCategory,
  MarketEventKind,
  PatternGeometryLineRole,
  PatternKeypoint,
  StageEffectEvent,
  TechnicalPatternState,
} from '@livestock/shared';
import { formatPrice } from './formatters';

export const MIN_RIGHT_TAG_RESERVE = 96;
export const RIGHT_TAG_MERGE_THRESHOLD = 0.05;
export const FLOW_HEADER_HEIGHT = 16;
export const LIVE_PILL_AXIS_CLEARANCE_PX = 16;
export const GHOST_KEYPOINT_ALPHA = 0.58;

export interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RightEdgeLevelTagInput {
  price: number;
  y: number;
  shortName: string;
  lineStroke: string;
  lineDash: number[];
  lineWidth: number;
  pillStroke: string;
  pillFill: string;
  textColor: string;
  priority: number;
}

export interface MergedRightEdgeLevelTag {
  price: number;
  y: number;
  label: string;
  shortNames: string[];
  lineStroke: string;
  lineDash: number[];
  lineWidth: number;
  pillStroke: string;
  pillFill: string;
  textColor: string;
  priority: number;
}

export interface GeometryPolygonQuad {
  kind: 'TRIANGLE' | 'CHANNEL';
  points: [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
  ];
}

export interface ProjectedGeometryLine {
  role: PatternGeometryLineRole;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Formed portion up to latest active candle (null if entirely in future) */
  formedSegment: { x1: number; y1: number; x2: number; y2: number } | null;
  /** Projected guide portion ahead of latest active candle (null if fully formed) */
  projectedSegment: { x1: number; y1: number; x2: number; y2: number } | null;
}

export interface GeometryRenderPlan {
  polygons: GeometryPolygonQuad[];
  lines: ProjectedGeometryLine[];
}

export interface PlacedKeypoint {
  keypoint: PatternKeypoint;
  label: string;
  pinX: number;
  pinY: number;
  tagBox: RectBox | null;
  alpha: number;
  clampedToRight: boolean;
  accentColor: string;
  fillColor: string;
  textColor: string;
  preferredAbove: boolean;
}

export interface FlowSubPanelLayout {
  headerCenterY: number;
  barPlotTop: number;
  barPlotH: number;
  flowMidY: number;
  maxHalfBarH: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function rectsOverlap(a: RectBox, b: RectBox, pad = 3): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  );
}

/**
 * Liang-Barsky analytical line-segment clipping against a plot rectangle.
 * Preserves exact diagonal line slopes without bending near viewport edges.
 */
export function clipSegmentToRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rect: RectBox
): { x1: number; y1: number; x2: number; y2: number } | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const xMin = rect.x;
  const xMax = rect.x + rect.w;
  const yMin = rect.y;
  const yMax = rect.y + rect.h;

  let t0 = 0;
  let t1 = 1;

  const p = [-dx, dx, -dy, dy];
  const q = [x1 - xMin, xMax - x1, y1 - yMin, yMax - y1];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) {
      if (q[i] < 0) return null;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }

  return {
    x1: x1 + t0 * dx,
    y1: y1 + t0 * dy,
    x2: x1 + t1 * dx,
    y2: y1 + t1 * dy,
  };
}

/**
 * Maps `pattern.geometryLines` onto visible candle coordinates, pairs triangle/channel rails
 * for translucent polygon fills, and splits rails into formed vs projected segments at the live candle.
 */
export function buildGeometryRenderPlan(params: {
  pattern: TechnicalPatternState;
  firstVisibleIndex: number;
  stepX: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  latestCandleX: number;
  priceToY: (price: number) => number;
}): GeometryRenderPlan {
  const {
    pattern,
    firstVisibleIndex,
    stepX,
    padLeft,
    padTop,
    plotW,
    priceH,
    latestCandleX,
    priceToY,
  } = params;

  const rawLines = pattern.geometryLines;
  if (!rawLines || rawLines.length === 0) {
    return { polygons: [], lines: [] };
  }

  const indexToX = (candleIndex: number) =>
    padLeft + (candleIndex - firstVisibleIndex + 0.5) * stepX;

  const plotRect: RectBox = { x: padLeft, y: padTop, w: plotW, h: priceH };
  const mappedByRole = new Map<
    PatternGeometryLineRole,
    { x1: number; y1: number; x2: number; y2: number }
  >();
  const lines: ProjectedGeometryLine[] = [];

  for (const raw of rawLines) {
    if (
      !Number.isFinite(raw.x1Index) ||
      !Number.isFinite(raw.y1Price) ||
      !Number.isFinite(raw.x2Index) ||
      !Number.isFinite(raw.y2Price)
    ) {
      continue;
    }

    // Normalize left-to-right ordering
    let x1Idx = raw.x1Index;
    let y1P = raw.y1Price;
    let x2Idx = raw.x2Index;
    let y2P = raw.y2Price;
    if (x1Idx > x2Idx) {
      [x1Idx, x2Idx] = [x2Idx, x1Idx];
      [y1P, y2P] = [y2P, y1P];
    }

    const rx1 = indexToX(x1Idx);
    const ry1 = priceToY(y1P);
    const rx2 = indexToX(x2Idx);
    const ry2 = priceToY(y2P);

    if (!mappedByRole.has(raw.role)) {
      mappedByRole.set(raw.role, { x1: rx1, y1: ry1, x2: rx2, y2: ry2 });
    }

    const clipped = clipSegmentToRect(rx1, ry1, rx2, ry2, plotRect);
    if (!clipped) continue;

    const dx = clipped.x2 - clipped.x1;
    const dy = clipped.y2 - clipped.y1;

    let formedSegment: ProjectedGeometryLine['formedSegment'] = null;
    let projectedSegment: ProjectedGeometryLine['projectedSegment'] = null;

    if (clipped.x2 <= latestCandleX + 2 || Math.abs(dx) < 1e-6) {
      formedSegment = clipped;
    } else if (clipped.x1 >= latestCandleX - 1) {
      projectedSegment = clipped;
    } else {
      const tSplit = clamp((latestCandleX - clipped.x1) / dx, 0, 1);
      const splitX = clipped.x1 + tSplit * dx;
      const splitY = clipped.y1 + tSplit * dy;
      formedSegment = {
        x1: clipped.x1,
        y1: clipped.y1,
        x2: splitX,
        y2: splitY,
      };
      projectedSegment = {
        x1: splitX,
        y1: splitY,
        x2: clipped.x2,
        y2: clipped.y2,
      };
    }

    lines.push({
      role: raw.role,
      x1: clipped.x1,
      y1: clipped.y1,
      x2: clipped.x2,
      y2: clipped.y2,
      formedSegment,
      projectedSegment,
    });
  }

  const polygons: GeometryPolygonQuad[] = [];

  const resistRail = mappedByRole.get('RESIST_TREND');
  const supportRail = mappedByRole.get('SUPPORT_TREND');
  if (
    resistRail &&
    supportRail &&
    (pattern.id === 'ASCENDING_TRIANGLE' ||
      pattern.id === 'SYMMETRICAL_TRIANGLE' ||
      Math.abs(resistRail.x2 - resistRail.x1) > 4)
  ) {
    polygons.push({
      kind: 'TRIANGLE',
      points: [
        { x: resistRail.x1, y: resistRail.y1 },
        { x: resistRail.x2, y: resistRail.y2 },
        { x: supportRail.x2, y: supportRail.y2 },
        { x: supportRail.x1, y: supportRail.y1 },
      ],
    });
  }

  const channelUpper = mappedByRole.get('CHANNEL_UPPER');
  const channelLower = mappedByRole.get('CHANNEL_LOWER');
  if (channelUpper && channelLower) {
    polygons.push({
      kind: 'CHANNEL',
      points: [
        { x: channelUpper.x1, y: channelUpper.y1 },
        { x: channelUpper.x2, y: channelUpper.y2 },
        { x: channelLower.x2, y: channelLower.y2 },
        { x: channelLower.x1, y: channelLower.y1 },
      ],
    });
  }

  return { polygons, lines };
}

function getKeypointVisualStyle(
  kp: PatternKeypoint,
  pattern: TechnicalPatternState
): {
  accentColor: string;
  fillColor: string;
  textColor: string;
  preferredAbove: boolean;
} {
  if (kp.kind === 'PEAK') {
    return {
      accentColor: '#FF6B81',
      fillColor: 'rgba(76, 5, 25, 0.9)',
      textColor: '#FFE4E6',
      preferredAbove: true,
    };
  }
  if (kp.kind === 'TROUGH') {
    return {
      accentColor: '#2EF0A5',
      fillColor: 'rgba(6, 78, 59, 0.92)',
      textColor: '#D1FAE5',
      preferredAbove: false,
    };
  }
  if (kp.kind === 'NEEDLE') {
    const mid =
      Number.isFinite(pattern.supportPrice) && Number.isFinite(pattern.resistancePrice)
        ? (pattern.supportPrice + pattern.resistancePrice) / 2
        : kp.price;
    return {
      accentColor: '#FFD166',
      fillColor: 'rgba(69, 26, 3, 0.92)',
      textColor: '#FEF08A',
      preferredAbove: kp.price > mid,
    };
  }
  // BREAKOUT
  return {
    accentColor: pattern.category === 'BEARISH' ? '#2EF0A5' : '#FFD166',
    fillColor:
      pattern.category === 'BEARISH'
        ? 'rgba(6, 78, 59, 0.92)'
        : 'rgba(88, 28, 135, 0.92)',
    textColor: '#FEF08A',
    preferredAbove: pattern.category !== 'BEARISH',
  };
}

function keypointPriority(kp: PatternKeypoint): number {
  const reachedBoost = kp.reached ? 100 : 0;
  const kindWeight =
    kp.kind === 'BREAKOUT'
      ? 40
      : kp.kind === 'NEEDLE'
        ? 30
        : kp.kind === 'PEAK' || kp.kind === 'TROUGH'
          ? 20
          : 10;
  return reachedBoost + kindWeight;
}

/**
 * Computes anti-overlap pin & micro-tag placements for `pattern.keypoints`, clamping strictly
 * inside the K-line plot (and clear of right-edge TA pills + extreme limit badges).
 */
export function layoutPatternKeypoints(params: {
  pattern: TechnicalPatternState;
  firstVisibleIndex: number;
  lastVisibleIndex: number;
  stepX: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  rightTagReserve: number;
  priceToY: (price: number) => number;
  measureText: (text: string) => number;
  sanitizeLabel: (raw: string, fallback: string) => string;
  obstacles?: RectBox[];
}): PlacedKeypoint[] {
  const {
    pattern,
    firstVisibleIndex,
    lastVisibleIndex,
    stepX,
    padLeft,
    padTop,
    plotW,
    priceH,
    rightTagReserve,
    priceToY,
    measureText,
    sanitizeLabel,
    obstacles = [],
  } = params;

  const keypoints = pattern.keypoints;
  if (!keypoints || keypoints.length === 0) return [];

  const effectiveReserve = Math.max(MIN_RIGHT_TAG_RESERVE, rightTagReserve);
  const tagMinX = padLeft + 6;
  const tagMaxX = Math.max(tagMinX + 64, padLeft + plotW - effectiveReserve - 4);
  const tagMinY = padTop + 4;
  const tagMaxY = padTop + priceH - 4;
  const maxFutureIndex = lastVisibleIndex + Math.max(24, pattern.durationCandles ?? 20);
  const tagH = 21;

  const occupied: RectBox[] = obstacles.map((o) => ({ ...o }));

  const indexed = keypoints
    .filter(
      (kp) =>
        Number.isFinite(kp.candleIndex) &&
        Number.isFinite(kp.price) &&
        kp.candleIndex >= firstVisibleIndex - 0.5 &&
        kp.candleIndex <= maxFutureIndex
    )
    .sort((a, b) => {
      const diff = keypointPriority(b) - keypointPriority(a);
      return diff !== 0 ? diff : a.candleIndex - b.candleIndex;
    });

  const placed: PlacedKeypoint[] = [];

  for (const kp of indexed) {
    const rawX = padLeft + (kp.candleIndex - firstVisibleIndex + 0.5) * stepX;
    const rawY = priceToY(kp.price);
    if (rawY < padTop - 20 || rawY > padTop + priceH + 20) continue;

    const pinY = clamp(rawY, padTop + 7, padTop + priceH - 7);
    let pinX: number;
    let clampedToRight = false;

    if (kp.reached) {
      pinX = clamp(rawX, padLeft + 8, Math.max(padLeft + 16, padLeft + plotW - 10));
    } else {
      const ghostMaxX = Math.max(padLeft + 20, tagMaxX - 6);
      if (rawX > ghostMaxX && kp.kind !== 'BREAKOUT') {
        continue;
      }
      clampedToRight = rawX > ghostMaxX;
      pinX = clamp(rawX, padLeft + 8, ghostMaxX);
    }

    const fallbackLabel =
      kp.kind === 'BREAKOUT'
        ? '冲关!'
        : kp.kind === 'NEEDLE'
          ? '突刺!'
          : kp.kind === 'PEAK'
            ? '高点'
            : '低点';
    const label = sanitizeLabel(kp.label, fallbackLabel);
    const style = getKeypointVisualStyle(kp, pattern);
    const tagW = Math.min(tagMaxX - tagMinX, Math.ceil(measureText(label)) + 12);

    const makeBox = (cx: number, y: number): RectBox => ({
      x: clamp(cx - tagW / 2, tagMinX, Math.max(tagMinX, tagMaxX - tagW)),
      y: clamp(y, tagMinY, Math.max(tagMinY, tagMaxY - tagH)),
      w: tagW,
      h: tagH,
    });

    const prefY = style.preferredAbove ? pinY - 9 - tagH : pinY + 9;
    const altY = style.preferredAbove ? pinY + 9 : pinY - 9 - tagH;
    const prefFarY = style.preferredAbove ? prefY - (tagH + 3) : prefY + (tagH + 3);
    const altFarY = style.preferredAbove ? altY + (tagH + 3) : altY - (tagH + 3);

    const candidates: RectBox[] = [
      makeBox(pinX, prefY),
      makeBox(pinX, altY),
      makeBox(pinX, prefFarY),
      makeBox(pinX, altFarY),
      makeBox(pinX - tagW * 0.72, prefY),
      makeBox(pinX + tagW * 0.72, prefY),
      makeBox(pinX - tagW * 0.72, altY),
      makeBox(pinX + tagW * 0.72, altY),
    ];

    let chosenBox: RectBox | null = null;
    for (const candidate of candidates) {
      if (!occupied.some((other) => rectsOverlap(candidate, other, 3))) {
        chosenBox = candidate;
        occupied.push(candidate);
        break;
      }
    }

    placed.push({
      keypoint: kp,
      label,
      pinX,
      pinY,
      tagBox: chosenBox,
      alpha: kp.reached ? 1 : GHOST_KEYPOINT_ALPHA,
      clampedToRight,
      accentColor: style.accentColor,
      fillColor: style.fillColor,
      textColor: style.textColor,
      preferredAbove: style.preferredAbove,
    });
  }

  // Draw unreached ghost guides underneath bright reached neon pins
  placed.sort((a, b) => Number(a.keypoint.reached) - Number(b.keypoint.reached));
  return placed;
}

/**
 * Merges right-edge arena barrier tags whose levels are within `threshold` (default `0.05`)
 * into a single combined pill (e.g., `⚡ 中线/🔥 顶线 95.77`) instead of stacking duplicate pills.
 */
export function mergeRightEdgeLevelTags(
  rawTags: RightEdgeLevelTagInput[],
  threshold = RIGHT_TAG_MERGE_THRESHOLD
): MergedRightEdgeLevelTag[] {
  const sorted = [...rawTags].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.shortName.localeCompare(b.shortName);
  });

  const clusters: MergedRightEdgeLevelTag[] = [];

  for (const tag of sorted) {
    const existing = clusters.find(
      (c) => Math.abs(c.price - tag.price) <= threshold + 1e-6
    );
    if (existing) {
      if (!existing.shortNames.includes(tag.shortName)) {
        existing.shortNames.push(tag.shortName);
        existing.label = `${existing.shortNames.join('/')} ${formatPrice(existing.price)}`;
      }
    } else {
      clusters.push({
        price: tag.price,
        y: tag.y,
        label: `${tag.shortName} ${formatPrice(tag.price)}`,
        shortNames: [tag.shortName],
        lineStroke: tag.lineStroke,
        lineDash: tag.lineDash,
        lineWidth: tag.lineWidth,
        pillStroke: tag.pillStroke,
        pillFill: tag.pillFill,
        textColor: tag.textColor,
        priority: tag.priority,
      });
    }
  }

  return clusters;
}

/**
 * Computes floating callout horizontal bounds strictly to the left of `rightTagReserve`
 * (minimum 96px inside plot) so callouts NEVER overlap right-edge TA level pills.
 */
export function computeCalloutHorizontalBounds(params: {
  padLeft: number;
  plotW: number;
  textWidth: number;
  rightTagReserve: number;
  progress: number;
}): { bx: number; tw: number; rightBoundary: number } {
  const { padLeft, plotW, textWidth, rightTagReserve, progress } = params;
  const effectiveReserve = Math.max(MIN_RIGHT_TAG_RESERVE, rightTagReserve);
  const rightBoundary = Math.max(padLeft + 96, padLeft + plotW - effectiveReserve);
  const maxAvailW = Math.max(84, rightBoundary - (padLeft + 10));
  const tw = Math.min(maxAvailW, Math.min(plotW * 0.68, textWidth + 28));
  const settledBx = Math.max(padLeft + 10, rightBoundary - tw);
  // Slide smoothly in from left so bx + tw never crosses rightBoundary on any frame
  const slideOffset =
    progress < 0.12 ? (1 - Math.pow(1 - progress / 0.12, 3)) * 14 - 14 : 0;
  const bx = Math.max(padLeft + 10, Math.min(rightBoundary - tw, settledBx + slideOffset));
  return { bx, tw, rightBoundary };
}

/**
 * Computes flow sub-panel geometry with a dedicated 16px top header strip (`barPlotTop = flowTop + 16`)
 * so upward red buy bars never collide with header labels or the right-edge net-force badge.
 */
export function computeFlowSubPanelLayout(
  flowTop: number,
  flowH: number
): FlowSubPanelLayout {
  const barPlotTop = flowTop + FLOW_HEADER_HEIGHT;
  const barPlotH = Math.max(20, flowH - FLOW_HEADER_HEIGHT);
  const flowMidY = barPlotTop + barPlotH * 0.5;
  const maxHalfBarH = Math.max(7, barPlotH * 0.5 - 2);
  return {
    headerCenterY: flowTop + 7,
    barPlotTop,
    barPlotH,
    flowMidY,
    maxHalfBarH,
  };
}

/**
 * Nonlinear `Math.pow(val / maxFlow, 0.65)` bar height scaling so normal bars stay vivid
 * even after a whale spike, while strictly bounded by `maxHalfBarH`.
 */
export function scaleNonlinearFlowBar(
  value: number,
  maxFlow: number,
  maxHalfBarH: number
): number {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(maxFlow) || maxFlow <= 0) {
    return 0;
  }
  const ratio = clamp(value / maxFlow, 0, 1);
  const scaled = Math.pow(ratio, 0.65) * maxHalfBarH;
  return Math.min(maxHalfBarH, Math.max(2.5, scaled));
}

export function formatNetForceBadge(buyPct: number): {
  text: string;
  netPct: number;
  direction: 'BULL' | 'BEAR' | 'NEUTRAL';
} {
  const clampedBuy = clamp(Math.round(buyPct), 0, 100);
  const sellPct = 100 - clampedBuy;
  const netPct = clampedBuy - sellPct;
  if (netPct > 0) {
    return { text: `上冲领先 +${netPct}%`, netPct, direction: 'BULL' };
  }
  if (netPct < 0) {
    return { text: `下压领先 ${netPct}%`, netPct, direction: 'BEAR' };
  }
  return { text: '红绿均衡 0%', netPct: 0, direction: 'NEUTRAL' };
}

export interface CandleVolumeBreakdown {
  buyVolume: number;
  sellVolume: number;
  totalVolume: number;
}

/**
 * Extracts exact real buy/sell/total volume from a single candlestick without artificial boosts.
 * Strictly sums `c.buyVolume + c.sellVolume`, falling back to `c.volume` only when split fields are absent.
 */
export function getCandleVolumeBreakdown(
  c: Pick<Candle, 'open' | 'close' | 'volume' | 'buyVolume' | 'sellVolume'>
): CandleVolumeBreakdown {
  const rawBuy = Number.isFinite(c.buyVolume) && c.buyVolume > 0 ? c.buyVolume : 0;
  const rawSell = Number.isFinite(c.sellVolume) && c.sellVolume > 0 ? c.sellVolume : 0;
  const splitSum = rawBuy + rawSell;
  if (splitSum > 0) {
    return {
      buyVolume: rawBuy,
      sellVolume: rawSell,
      totalVolume: splitSum,
    };
  }
  const fallbackTotal = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
  if (fallbackTotal <= 0) {
    return { buyVolume: 0, sellVolume: 0, totalVolume: 0 };
  }
  const isUp = c.close >= c.open;
  const buyVolume = fallbackTotal * (isUp ? 0.65 : 0.35);
  return {
    buyVolume,
    sellVolume: fallbackTotal - buyVolume,
    totalVolume: fallbackTotal,
  };
}

/**
 * Strict linear volume bar height scaling (`(totalVol / maxVol) * barMaxH`),
 * with a crisp 2px floor only when `totalVol > 0` so dry vs expansion bars remain 100% visually faithful.
 */
export function scaleLinearVolumeBar(
  totalVolume: number,
  maxVolume: number,
  barMaxH: number
): number {
  if (
    !Number.isFinite(totalVolume) ||
    totalVolume <= 0 ||
    !Number.isFinite(maxVolume) ||
    maxVolume <= 0 ||
    !Number.isFinite(barMaxH) ||
    barMaxH <= 0
  ) {
    return 0;
  }
  const rawH = (totalVolume / maxVolume) * barMaxH;
  return Math.min(barMaxH, Math.max(2, rawH));
}

/**
 * Computes a smooth rolling energy-heat moving baseline series (default 10-bar window),
 * using expanding prefix averages from bar 0 up to `period` so the reference line spans cleanly.
 */
export function computeVolumeMaSeries(
  candles: readonly Candle[],
  period = 10
): Array<number | undefined> {
  if (candles.length === 0) return [];
  const safePeriod = Math.max(1, Math.floor(Number.isFinite(period) ? period : 10));
  const totals = candles.map((c) => getCandleVolumeBreakdown(c).totalVolume);
  const result: Array<number | undefined> = new Array(candles.length);

  for (let i = 0; i < totals.length; i++) {
    const start = Math.max(0, i - safePeriod + 1);
    const count = i - start + 1;
    let sum = 0;
    for (let j = start; j <= i; j++) {
      sum += totals[j];
    }
    result[i] = sum / count;
  }
  return result;
}

export type VolumePriceRegimeKind =
  | 'EXPAND_UP'
  | 'DRY_UP'
  | 'EXPAND_DOWN'
  | 'SHRINK_PULLBACK'
  | 'STALL_HIGH_VOL'
  | 'BALANCED';

export type VolumePriceRegimeTone =
  | 'bull'
  | 'warn'
  | 'bear'
  | 'cool'
  | 'gold'
  | 'neutral';

export interface VolumePriceDiagnosis {
  kind: VolumePriceRegimeKind;
  label: string;
  /** Green-label compliant ratio string (e.g. `2.1倍`, `0.4倍`, `1.0倍`) */
  ratioText: string;
  volRatio: number;
  tone: VolumePriceRegimeTone;
  /** Full badge text rendered on stage (e.g. `🔥 爆量上冲 2.1倍`) */
  pillText: string;
  /** True when diagnosing the rightmost live bar; false when evaluating the just-closed bar */
  evaluatedLive: boolean;
  /** Real buy/sell breakdown of the evaluated bar */
  buyPct: number;
  sellPct: number;
  evalTotalVolume: number;
}

/**
 * Rigorously diagnoses real-time arcade energy state (`🔥 爆量上冲`, `✨ 轻推上冲`, `⚡ 爆量下压`,
 * `🧊 轻压回弹`, `💥 激战对撞`, `⚡ 能量平稳`) against the trailing up-to-10 completed bars' average energy.
 *
 * Anti-false-dry guard: during the first 55% of an in-progress 3s bar, evaluates the just-closed bar
 * unless the live bar has already exceeded 1.35× average energy.
 */
export function diagnoseVolumePriceRegime(
  visible: readonly Candle[],
  activeBarElapsedFrac?: number
): VolumePriceDiagnosis {
  if (visible.length === 0) {
    return {
      kind: 'BALANCED',
      label: '⚡ 能量平稳',
      ratioText: '1.0倍',
      volRatio: 1,
      tone: 'neutral',
      pillText: '⚡ 能量平稳 1.0倍',
      evaluatedLive: false,
      buyPct: 50,
      sellPct: 50,
      evalTotalVolume: 0,
    };
  }

  const liveCandle = visible[visible.length - 1];
  const liveBreakdown = getCandleVolumeBreakdown(liveCandle);

  if (visible.length === 1) {
    const buyPct =
      liveBreakdown.totalVolume > 0
        ? clamp(Math.round((liveBreakdown.buyVolume / liveBreakdown.totalVolume) * 100), 0, 100)
        : 50;
    return {
      kind: 'BALANCED',
      label: '⚡ 能量平稳',
      ratioText: '1.0倍',
      volRatio: 1,
      tone: 'neutral',
      pillText: '⚡ 能量平稳 1.0倍',
      evaluatedLive: true,
      buyPct,
      sellPct: 100 - buyPct,
      evalTotalVolume: liveBreakdown.totalVolume,
    };
  }

  // Baseline average volume strictly from trailing up-to-10 COMPLETED bars (excluding live bar)
  const completed = visible.slice(0, -1);
  const liveBaselineBars = completed.slice(-10);
  let liveBaselineSum = 0;
  for (const bar of liveBaselineBars) {
    liveBaselineSum += getCandleVolumeBreakdown(bar).totalVolume;
  }
  const liveAvgVol = liveBaselineSum / liveBaselineBars.length;

  const elapsedFrac =
    activeBarElapsedFrac === undefined || !Number.isFinite(activeBarElapsedFrac)
      ? 1
      : clamp(activeBarElapsedFrac, 0, 1);

  const liveAlreadyExpanding = liveAvgVol > 0 && liveBreakdown.totalVolume >= liveAvgVol * 1.35;
  const evaluatedLive = liveAlreadyExpanding || elapsedFrac >= 0.55;

  let evalCandle: Candle;
  let evalBreakdown: CandleVolumeBreakdown;
  let evalVol: number;
  let avgVol: number;

  if (evaluatedLive) {
    evalCandle = liveCandle;
    evalBreakdown = liveBreakdown;
    avgVol = liveAvgVol;
    if (liveAlreadyExpanding || elapsedFrac >= 0.95) {
      evalVol = liveBreakdown.totalVolume;
    } else {
      // Safe partial-bar pace projection for 0.55..0.95 elapsed: prevents false dry readings on
      // normal-pace bars while never over-projecting normal flow into a fake expansion spike.
      const projected = liveBreakdown.totalVolume / Math.max(0.55, elapsedFrac);
      evalVol = Math.min(Math.max(liveBreakdown.totalVolume, avgVol), projected);
    }
  } else {
    // Early in the new 3s bar: diagnose the just-closed bar against its own trailing 10-bar baseline
    // so candle rollover never flickers or flashes false dry volume.
    evalCandle = completed[completed.length - 1];
    evalBreakdown = getCandleVolumeBreakdown(evalCandle);
    evalVol = evalBreakdown.totalVolume;
    const priorBars = completed.length >= 2 ? completed.slice(0, -1).slice(-10) : completed;
    let priorSum = 0;
    for (const bar of priorBars) {
      priorSum += getCandleVolumeBreakdown(bar).totalVolume;
    }
    avgVol = priorSum / priorBars.length;
  }

  const buyPct =
    evalBreakdown.totalVolume > 0
      ? clamp(Math.round((evalBreakdown.buyVolume / evalBreakdown.totalVolume) * 100), 0, 100)
      : 50;
  const sellPct = 100 - buyPct;

  if (avgVol <= 0 && evalVol <= 0) {
    return {
      kind: 'BALANCED',
      label: '⚡ 能量平稳',
      ratioText: '1.0倍',
      volRatio: 1,
      tone: 'neutral',
      pillText: '⚡ 能量平稳 1.0倍',
      evaluatedLive,
      buyPct,
      sellPct,
      evalTotalVolume: evalBreakdown.totalVolume,
    };
  }

  const volRatio = evalVol / Math.max(1, avgVol);
  const pct = (evalCandle.close - evalCandle.open) / Math.max(0.01, evalCandle.open);
  const displayRatio = Math.min(99.9, Math.max(0, volRatio)).toFixed(1);
  const ratioText = `${displayRatio}倍`;

  let kind: VolumePriceRegimeKind = 'BALANCED';
  let label = '⚡ 能量平稳';
  let tone: VolumePriceRegimeTone = 'neutral';

  if (volRatio >= 1.5 && pct >= 0.0012) {
    kind = 'EXPAND_UP';
    label = '🔥 爆量上冲';
    tone = 'bull';
  } else if (volRatio <= 0.65 && pct >= 0.0012) {
    kind = 'DRY_UP';
    label = '✨ 轻推上冲';
    tone = 'warn';
  } else if (volRatio >= 1.5 && pct <= -0.0012) {
    kind = 'EXPAND_DOWN';
    label = '⚡ 爆量下压';
    tone = 'bear';
  } else if (volRatio <= 0.65 && pct <= -0.0012) {
    kind = 'SHRINK_PULLBACK';
    label = '🧊 轻压回弹';
    tone = 'cool';
  } else if (volRatio >= 1.8 && Math.abs(pct) < 0.0012) {
    kind = 'STALL_HIGH_VOL';
    label = '💥 激战对撞';
    tone = 'gold';
  }

  return {
    kind,
    label,
    ratioText,
    volRatio,
    tone,
    pillText: `${label} ${ratioText}`,
    evaluatedLive,
    buyPct,
    sellPct,
    evalTotalVolume: evalBreakdown.totalVolume,
  };
}

/**
 * Frame-rate-independent exponential smoothing factor (`1 - Math.exp(-dt * rate)`),
 * ensuring consistent feel across 30fps OBS, 60fps, and 120fps monitors.
 */
export function computeDtLerpAlpha(dtSeconds: number, rate = 18): number {
  const safeDt = clamp(Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60, 0.001, 0.1);
  return 1 - Math.exp(-safeDt * rate);
}

/**
 * Computes candle body vertical bounds, centering minimal Doji bodies around `yOpen` (`yOpen - 1.5`)
 * instead of hanging below `yOpen`.
 */
export function computeCandleBodyRect(
  yOpen: number,
  yClose: number,
  minBodyHeight = 3
): { bodyTop: number; bodyHeight: number } {
  const rawH = Math.abs(yClose - yOpen);
  if (rawH < minBodyHeight) {
    return {
      bodyTop: (yOpen + yClose) / 2 - minBodyHeight / 2,
      bodyHeight: minBodyHeight,
    };
  }
  return {
    bodyTop: Math.min(yOpen, yClose),
    bodyHeight: rawH,
  };
}

/**
 * Suppresses right-axis grid numbers within `±16px` of the live price pill center,
 * with a gentle fade-in right outside the clearance window.
 */
export function computeAxisGridLabelAlpha(
  gridY: number,
  livePillCenterY: number
): number {
  const dist = Math.abs(gridY - livePillCenterY);
  if (dist < LIVE_PILL_AXIS_CLEARANCE_PX) return 0;
  if (dist < LIVE_PILL_AXIS_CLEARANCE_PX + 6) {
    return 0.35 + ((dist - LIVE_PILL_AXIS_CLEARANCE_PX) / 6) * 0.65;
  }
  return 1;
}

/* ============================================================================
 * Random / Market Event Visual Category, Procedural Lightning & Candle Pins
 * ============================================================================ */

export interface LightningPoint {
  x: number;
  y: number;
}

export interface ProceduralLightningBolt {
  mainPath: LightningPoint[];
  branches: LightningPoint[][];
}

export interface CandleEventMarker {
  id: string;
  candleIndex: number;
  price: number;
  category: MarketEventCategory;
  pinLabel: string;
  createdAt: number;
}

export interface PlacedCandleEventMarker {
  marker: CandleEventMarker;
  beamX: number;
  anchorY: number;
  pillBox: RectBox;
}

const VALID_EVENT_CATEGORIES: ReadonlySet<string> = new Set([
  'BULL',
  'BEAR',
  'CHAOS',
  'RESCUE',
  'FREEZE',
]);

export function isMarketEventCategory(value: unknown): value is MarketEventCategory {
  return typeof value === 'string' && VALID_EVENT_CATEGORIES.has(value);
}

export function isMarketEventStageEffect(effect: StageEffectEvent): boolean {
  return effect.type === 'MARKET_EVENT' || effect.type === 'NEWS_ALERT';
}

export function resolveMarketEventCategory(input: {
  category?: unknown;
  vfxStyle?: unknown;
  kind?: MarketEventKind;
  driftPct?: number;
  side?: 'LONG' | 'SHORT';
  title?: string;
  subtitle?: string;
}): MarketEventCategory {
  if (isMarketEventCategory(input.category)) {
    return input.category;
  }

  if (typeof input.vfxStyle === 'string') {
    switch (input.vfxStyle) {
      case 'FLAME_SURGE':
        return 'BULL';
      case 'LIGHTNING_STRIKE':
        return 'BEAR';
      case 'CYBER_VORTEX':
        return 'CHAOS';
      case 'METEOR_RESCUE':
      case 'GOLDEN_METEOR':
        return 'RESCUE';
      case 'FROST_FREEZE':
        return 'FREEZE';
    }
  }

  if (input.kind) {
    switch (input.kind) {
      case 'POLICY_RESCUE':
        return 'RESCUE';
      case 'CIRCUIT_BREAKER':
        return 'FREEZE';
      case 'VOLATILITY_STORM':
        return 'CHAOS';
      case 'BEAR_NEWS':
      case 'WHALE_DUMP':
        return 'BEAR';
      case 'BULL_NEWS':
      case 'WHALE_PUMP':
      case 'RETAIL_RALLY':
        return 'BULL';
      default:
        break;
    }
  }

  const combined = `${input.title ?? ''} ${input.subtitle ?? ''}`;
  if (/冷静|暂停|冻结|补给暂停/.test(combined)) return 'FREEZE';
  if (/外卖免单|全员免单|暖风|情绪修复|返场|空降|满血|救援/.test(combined)) return 'RESCUE';
  if (/过山车|突刺|能量潮汐|大乱斗|狂暴漩涡|剧震|拉扯/.test(combined)) return 'CHAOS';
  if (/暴雨|大雨|空调|16度|十六度|极地寒流|寒流|剧情.*反转|冰风暴|冰封风暴|下压|绿方|蓝队|压制|遇冷|降温|吐槽|退潮|下探|逆风/.test(combined)) {
    return 'BEAR';
  }
  if (/奶茶|续命|连击狂潮|上冲|红方|红队|哈基米|热力烟花|深V逆袭|热搜|飙升|反攻|冲锋/.test(combined)) {
    return 'BULL';
  }
  if (/突袭/.test(combined)) return 'BEAR';

  if (typeof input.driftPct === 'number' && Number.isFinite(input.driftPct)) {
    if (input.driftPct < 0) return 'BEAR';
    if (input.driftPct > 0) return 'BULL';
  }

  if (input.side === 'SHORT') return 'BEAR';
  return 'BULL';
}

export function resolveEffectEventCategory(effect: StageEffectEvent): MarketEventCategory {
  return resolveMarketEventCategory({
    category: effect.meta?.category,
    vfxStyle: effect.meta?.vfxStyle ?? effect.vfxStyle,
    driftPct: effect.meta?.driftPct,
    side: effect.side,
    title: effect.title,
    subtitle: effect.subtitle,
  });
}

export function resolveActiveEventCategory(ev: ActiveMarketEvent): MarketEventCategory {
  return resolveMarketEventCategory({
    category: ev.category,
    vfxStyle: ev.vfxStyle,
    kind: ev.kind,
    driftPct: ev.driftPct,
    title: ev.title,
    subtitle: ev.headline,
  });
}

export function getEventCategoryIcon(category: MarketEventCategory): string {
  switch (category) {
    case 'BULL':
      return '🔥';
    case 'BEAR':
      return '⚡';
    case 'CHAOS':
      return '🌪️';
    case 'RESCUE':
      return '🌈';
    case 'FREEZE':
      return '❄️';
  }
}

interface CompactEventPinAlias {
  pattern: RegExp;
  label: string;
  icon?: string;
}

const COMPACT_EVENT_PIN_ALIASES: readonly CompactEventPinAlias[] = [
  // === 16 Pure-Arcade Party & Daily-Life Random Events (1-to-1 with MARKET_EVENT_TEMPLATES) ===
  // UP SURGE (6)
  { pattern: /奶茶|续命/, label: '奶茶续命', icon: '🧋' },
  { pattern: /连击狂潮|上冲连击|红方连击|红队连击/, label: '连击狂潮', icon: '🚀' },
  { pattern: /哈基米|萌宠助攻/, label: '哈基米冲', icon: '🐱' },
  { pattern: /热力烟花|霓虹烟花/, label: '热力烟花', icon: '🎆' },
  { pattern: /深V逆袭|绝地反击/, label: '深V逆袭', icon: '💎' },
  { pattern: /冲上热搜|全网热搜/, label: '热搜第一', icon: '🔥' },
  // DOWN SURGE (5)
  { pattern: /暴雨|大雨/, label: '突降暴雨', icon: '🌧️' },
  { pattern: /空调|16度|十六度/, label: '空调16度', icon: '🧊' },
  { pattern: /极地寒流|极地冷风/, label: '极地寒流', icon: '🌬️' },
  { pattern: /剧情.*反转/, label: '剧情反转', icon: '🎭' },
  { pattern: /冰风暴|冰封风暴/, label: '冰风暴', icon: '❄️' },
  // CHAOS (3)
  { pattern: /极速突刺|双向.*突刺|突刺/, label: '双向突刺', icon: '⚡' },
  { pattern: /过山车|狂暴漩涡/, label: '过山车', icon: '🎢' },
  { pattern: /能量潮汐|潮汐/, label: '能量潮汐', icon: '🌊' },
  // RESCUE (1)
  { pattern: /外卖免单|全员免单/, label: '外卖免单', icon: '🛵' },
  // FREEZE (1)
  { pattern: /冷静蓄力|冷静暂停|中场冷静/, label: '冷静蓄力', icon: '⏱️' },

  // === Clean Generic Arcade Title Fallbacks ===
  { pattern: /突发热搜/, label: '突发热搜' },
  { pattern: /全员种草/, label: '全员种草' },
  { pattern: /情绪升温/, label: '情绪升温' },
  { pattern: /情绪修复/, label: '情绪修复', icon: '🌈' },
  { pattern: /风向突变/, label: '风向突变' },
  { pattern: /吃瓜反转/, label: '吃瓜反转' },
  { pattern: /高位遇冷/, label: '高位遇冷' },
  { pattern: /下压突袭|蓝队突袭|重锤突袭/, label: '下压突袭' },
  { pattern: /天降暖风/, label: '天降暖风' },
  { pattern: /点赞共振|全场共振/, label: '全场共振' },
  { pattern: /冷静期|中场暂停/, label: '冷静期' },
];

function stripEventTitleDecorations(rawTitle: string): string {
  return rawTitle
    .replace(/^[\p{Extended_Pictographic}\s📰🔥⚡🌪️🌈❄️💥🚀🎯🧋🐱🎆💎🌧️🧊🌬️🎭🎢🌊🛵⏱️]+/u, '')
    .replace(/^【[^】]{1,10}】\s*/, '')
    .trim();
}

/**
 * Returns the bespoke arcade emoji for a specific event title (e.g., `🧋` for 奶茶续命,
 * `🌧️` for 突降暴雨, `🧊` for 空调16度, `⚡` for 双向突刺), falling back to category icon.
 */
export function getEventBadgeIcon(
  rawTitle: string,
  category: MarketEventCategory
): string {
  const stripped = stripEventTitleDecorations(rawTitle);
  for (const alias of COMPACT_EVENT_PIN_ALIASES) {
    if (alias.pattern.test(stripped)) {
      return alias.icon ?? getEventCategoryIcon(category);
    }
  }
  return getEventCategoryIcon(category);
}

/**
 * Formats an ultra-compact pure-game event pin label for all 16 arcade events
 * (e.g., `🧋 奶茶续命`, `🐱 哈基米冲`, `🌧️ 突降暴雨`, `🧊 空调16度`, `⚡ 双向突刺`).
 */
export function formatEventPinLabel(
  rawTitle: string,
  category: MarketEventCategory,
  sanitize: (raw: string, fallback: string) => string
): string {
  const fallbackIcon = getEventCategoryIcon(category);
  const stripped = stripEventTitleDecorations(rawTitle);

  for (const alias of COMPACT_EVENT_PIN_ALIASES) {
    if (alias.pattern.test(stripped)) {
      const icon = alias.icon ?? fallbackIcon;
      return sanitize(`${icon} ${alias.label}`, `${fallbackIcon} 突发事件`);
    }
  }

  const chars = Array.from(stripped);
  const compact = chars.length > 5 ? chars.slice(0, 4).join('') : stripped || '突发事件';
  return sanitize(`${fallbackIcon} ${compact}`, `${fallbackIcon} 突发事件`);
}

/**
 * Formats the upper-center cinematic Event Impact Banner headline
 * (e.g., `🧋 随机事件 · 奶茶续命加速`, `🌧️ 随机事件 · 突然下起暴雨`).
 */
export function formatEventBannerText(
  rawTitle: string,
  category: MarketEventCategory,
  isRandom: boolean,
  sanitize: (raw: string, fallback: string) => string
): string {
  const stripped = stripEventTitleDecorations(rawTitle);
  const icon = getEventBadgeIcon(stripped, category);
  const prefix = isRandom ? '随机事件' : '突发事件';
  const chars = Array.from(stripped || '赛场异动');
  const titlePart = chars.length > 10 ? chars.slice(0, 10).join('') : chars.join('');
  return sanitize(`${icon} ${prefix} · ${titlePart}`, `${icon} ${prefix} · 赛场异动`);
}

function deterministicHash01(seed: number, step: number): number {
  let x = (Math.imul(seed | 0, 374761393) + Math.imul(step | 0, 668265263)) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x = x ^ (x >>> 16);
  return (x >>> 0) / 4294967296;
}

/**
 * Generates a deterministic procedural jagged lightning bolt from `(startX, startY)` straight
 * onto `(endX, endY)` with 2–3 crackling diagonal sub-branches.
 */
export function generateLightningBolt(params: {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  segments?: number;
  jitterX?: number;
  seed: number;
}): ProceduralLightningBolt {
  const { startX, startY, endX, endY, seed } = params;
  const segments = Math.max(4, Math.min(16, Math.round(params.segments ?? 9)));
  const jitterX = Math.max(4, params.jitterX ?? 26);

  const mainPath: LightningPoint[] = [{ x: startX, y: startY }];
  const dx = endX - startX;
  const dy = endY - startY;

  for (let i = 1; i < segments; i++) {
    const t = i / segments;
    // Envelope keeps both endpoints pinned squarely while maximizing mid-air electric crackle
    const env = Math.sin(t * Math.PI);
    const randX = (deterministicHash01(seed, i * 17 + 3) - 0.5) * 2;
    const randY = (deterministicHash01(seed, i * 31 + 7) - 0.5) * 2;
    mainPath.push({
      x: startX + dx * t + randX * jitterX * env,
      y: startY + dy * t + randY * 5 * env,
    });
  }
  mainPath.push({ x: endX, y: endY });

  const branches: LightningPoint[][] = [];
  const branchCount = 2 + (Math.abs(seed) % 2);
  for (let b = 0; b < branchCount; b++) {
    const anchorIdx = clamp(
      Math.floor(((b + 1) / (branchCount + 1)) * (segments - 2)) + 1,
      1,
      segments - 2
    );
    const anchor = mainPath[anchorIdx];
    const dirSign = deterministicHash01(seed, 100 + b * 19) >= 0.5 ? 1 : -1;
    const branchLen = 30 + deterministicHash01(seed, 140 + b * 23) * 44;
    const branchPts: LightningPoint[] = [{ x: anchor.x, y: anchor.y }];
    let cx = anchor.x;
    let cy = anchor.y;
    for (let s = 1; s <= 3; s++) {
      const spreadX = dirSign * (branchLen / 3) * (0.65 + deterministicHash01(seed, 200 + b * 41 + s * 7) * 0.7);
      const stepY = (Math.max(24, Math.abs(dy)) / segments) * (0.55 + deterministicHash01(seed, 300 + b * 37 + s * 11) * 0.75);
      cx += spreadX;
      cy += stepY;
      branchPts.push({ x: cx, y: cy });
    }
    branches.push(branchPts);
  }

  return { mainPath, branches };
}

/**
 * Computes anti-overlap positions for permanent candle-anchored event marker pins
 * scrolling cleanly along with their exact target candles while staying clear of right-edge TA pills.
 */
export function layoutCandleEventMarkers(params: {
  markers: readonly CandleEventMarker[];
  firstVisibleIndex: number;
  lastVisibleIndex: number;
  stepX: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  rightTagReserve: number;
  priceToY: (price: number) => number;
  measureText: (text: string) => number;
  obstacles?: readonly RectBox[];
}): PlacedCandleEventMarker[] {
  const {
    markers,
    firstVisibleIndex,
    lastVisibleIndex,
    stepX,
    padLeft,
    padTop,
    plotW,
    priceH,
    rightTagReserve,
    priceToY,
    measureText,
    obstacles = [],
  } = params;

  if (markers.length === 0) return [];

  const effectiveReserve = Math.max(MIN_RIGHT_TAG_RESERVE, rightTagReserve);
  const minX = padLeft + 6;
  const maxX = Math.max(minX + 64, padLeft + plotW - effectiveReserve - 4);
  const pillH = 22;
  const bottomClearance = priceH >= 240 ? 52 : 36;
  const minPillY = padTop + 54;
  const basePillY = Math.max(minPillY, padTop + priceH - pillH - bottomClearance);
  const occupied: RectBox[] = obstacles.map((o) => ({ ...o }));

  // Process newest events first so the latest event always claims the cleanest slot
  const visibleMarkers = markers
    .filter((m) => m.candleIndex >= firstVisibleIndex && m.candleIndex <= lastVisibleIndex)
    .sort((a, b) => b.createdAt - a.createdAt);

  const placed: PlacedCandleEventMarker[] = [];

  for (const marker of visibleMarkers) {
    const beamX = padLeft + (marker.candleIndex - firstVisibleIndex + 0.5) * stepX;
    if (beamX < padLeft + 2 || beamX > padLeft + plotW - 2) continue;

    const anchorY = clamp(priceToY(marker.price), padTop + 8, padTop + priceH - 8);
    const pillW = Math.min(maxX - minX, Math.ceil(measureText(marker.pinLabel)) + 14);
    const pillX = clamp(beamX - pillW / 2, minX, Math.max(minX, maxX - pillW));

    let chosenBox: RectBox = { x: pillX, y: basePillY, w: pillW, h: pillH };
    let found = false;
    for (let row = 0; row < 4; row++) {
      const candidateY = Math.max(minPillY, basePillY - row * (pillH + 4));
      const candidate: RectBox = { x: pillX, y: candidateY, w: pillW, h: pillH };
      if (!occupied.some((other) => rectsOverlap(candidate, other, 3))) {
        chosenBox = candidate;
        found = true;
        break;
      }
    }

    if (!found) {
      // Shift horizontally slightly if stacked tightly on same candles
      const altX = clamp(pillX - pillW * 0.6, minX, Math.max(minX, maxX - pillW));
      chosenBox = { x: altX, y: Math.max(minPillY, basePillY - (pillH + 4)), w: pillW, h: pillH };
    }

    occupied.push(chosenBox);
    placed.push({
      marker,
      beamX,
      anchorY,
      pillBox: chosenBox,
    });
  }

  // Draw oldest first so newest sits crisply on top
  placed.sort((a, b) => a.marker.createdAt - b.marker.createdAt);
  return placed;
}

export interface CandleRhythmMotion {
  /** Subtle horizontal beat shiver in px */
  offsetX: number;
  /** Vertical rhythm wave / beat bounce in px */
  offsetY: number;
  /** Vertical body elastic scale (entrance spring + subtle beat bounce) */
  scaleY: number;
  /** Horizontal body width elastic scale (entrance pop + subtle beat breath) */
  scaleW: number;
  /** 0..1 extra rim/glow intensity on candle birth or beat strike */
  glowBoost: number;
}

export const NEUTRAL_CANDLE_MOTION: Readonly<CandleRhythmMotion> = Object.freeze({
  offsetX: 0,
  offsetY: 0,
  scaleY: 1,
  scaleW: 1,
  glowBoost: 0,
});

export const CANDLE_BIRTH_DURATION_MS = 380;

/**
 * Computes per-candle kinetic motion combining:
 * 1. Elastic spring-in pop when a new candlestick first appears (0..380ms)
 * 2. Continuous rhythm-synced traveling wave + beat-locked jitter/width-breath across the K-line
 *    (locks to Fever 140-150 BPM kick drum when active, falls back to subtle 120-BPM ambient groove).
 * Returns strictly neutral motion when `paused` is true.
 */
export function computeCandleRhythmMotion(params: {
  indexFromLatest: number;
  candleAgeMs: number | null;
  nowMs: number;
  feverBeat: number;
  feverIntensity: number;
  feverBpm?: number;
  momentumVel: number;
  paused: boolean;
}): CandleRhythmMotion {
  if (params.paused || !Number.isFinite(params.nowMs)) {
    return NEUTRAL_CANDLE_MOTION;
  }

  const idxFromLatest = Math.max(0, Math.floor(params.indexFromLatest));
  const beat = clamp(Number.isFinite(params.feverBeat) ? params.feverBeat : 0, 0, 1);
  const intensity = clamp(
    Number.isFinite(params.feverIntensity) ? params.feverIntensity : 0,
    0,
    1
  );
  const momentum = clamp(Number.isFinite(params.momentumVel) ? params.momentumVel : 0, 0, 1);

  // Recency envelope: newest 8 candles groove most visibly while historical bars ripple gently
  const recencyWeight = 0.32 + 0.68 * Math.exp(-idxFromLatest * 0.14);

  // 1. New candle entrance spring pop (easeOutBack overshoot settling cleanly to 1.0 by 380ms)
  let birthScaleY = 1;
  let birthScaleW = 1;
  let birthGlow = 0;
  let birthPopY = 0;
  if (
    params.candleAgeMs !== null &&
    Number.isFinite(params.candleAgeMs) &&
    params.candleAgeMs >= 0 &&
    params.candleAgeMs < CANDLE_BIRTH_DURATION_MS
  ) {
    const p = clamp(params.candleAgeMs / CANDLE_BIRTH_DURATION_MS, 0, 1);
    const c1 = 1.95;
    const c3 = c1 + 1;
    const easeBack = 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
    birthScaleY = clamp(0.18 + 0.82 * easeBack, 0.15, 1.16);
    birthScaleW = clamp(0.76 + 0.24 * easeBack, 0.72, 1.12);
    birthGlow = Math.pow(1 - p, 1.4);
    // Subtle vertical spring pop so even newly born flat doji candles (open === close) visibly pop into place
    birthPopY = (1 - easeBack) * 4.2;
  }

  // 2. Continuous phase-locked rhythm groove (fixed 120 BPM base = 2 Hz; 60s wrap = exact 120 cycles -> zero phase jump!)
  //    Fever BPM (140-150 BPM) kick synchronization is driven directly by `feverBeat` (already phase-locked in audioEngine)
  //    so changing `feverIntensity` across any threshold NEVER causes a frequency/phase teleport.
  const baseBeatFreqRad = 2 * Math.PI * 2; // 120 BPM = 2 beats/sec
  const tSec = ((params.nowMs % 60_000) + 60_000) % 60_000 / 1000;
  const wavePhase = tSec * baseBeatFreqRad * 0.5 - idxFromLatest * 0.48;
  const shiverPhase = tSec * baseBeatFreqRad * 2.0 + idxFromLatest * 1.37;
  // Crisp ambient 120-BPM quarter-note pulse (0..1) so candles stay gently alive even in calm play
  const ambientPulse = Math.pow(Math.max(0, Math.sin(tSec * Math.PI * 2 - idxFromLatest * 0.22)), 4);

  const feverPower = beat * intensity;
  // Ambient traveling wave + calm beat nod + momentum + Fever kick bounce
  const waveAmpY = (1.15 + momentum * 1.15 + feverPower * 2.65) * recencyWeight;
  const rawOffsetY =
    birthPopY +
    Math.sin(wavePhase) * waveAmpY -
    ambientPulse * 0.65 * recencyWeight -
    feverPower * 1.55 * recencyWeight * (idxFromLatest % 2 === 0 ? 1 : 0.65);

  // Rhythmic horizontal micro-jitter: gentle pulse during calm groove, crisp shiver on Fever kick beats / momentum bursts
  const jitterAmpX = (0.36 + ambientPulse * 0.28 + momentum * 0.48 + feverPower * 1.35) * recencyWeight;
  const rawOffsetX = Math.sin(shiverPhase) * jitterAmpX;

  // Elastic beat breath on body width & height
  const beatScaleW = 1 + (ambientPulse * 0.018 + feverPower * 0.085 + momentum * 0.025) * recencyWeight;
  const beatScaleY = 1 + (ambientPulse * 0.014 + feverPower * 0.055 + momentum * 0.015) * recencyWeight;
  const glowBoost = clamp(
    Math.max(birthGlow, ambientPulse * 0.16 * recencyWeight, feverPower * 0.85 * recencyWeight),
    0,
    1
  );

  return {
    offsetX: clamp(rawOffsetX, -2.2, 2.2),
    offsetY: clamp(rawOffsetY, -5.5, 5.5),
    scaleY: clamp(birthScaleY * beatScaleY, 0.15, 1.22),
    scaleW: clamp(birthScaleW * beatScaleW, 0.72, 1.2),
    glowBoost,
  };
}

export interface PatternAppearAnimState {
  active: boolean;
  /** 0..1 overall animation progress */
  progress: number;
  /** 0..1 left-to-right holographic blueprint scanner sweep progress */
  scanXRatio: number;
  /** Elastic badge scale pop (1.0 -> ~1.09 -> 1.0) */
  badgeScale: number;
  /** 0..1 keypoint target reticle lock-on ring alpha */
  lockRingAlpha: number;
  /** 0..1 ambient reveal glow alpha */
  glowAlpha: number;
}

export const IDLE_PATTERN_APPEAR: Readonly<PatternAppearAnimState> = Object.freeze({
  active: false,
  progress: 1,
  scanXRatio: 1,
  badgeScale: 1,
  lockRingAlpha: 0,
  glowAlpha: 0,
});

export const PATTERN_APPEAR_DURATION_MS = 2200;

/**
 * Computes progressive entrance animation parameters when a new potential TA structure appears.
 */
export function computePatternAppearProgress(
  startedAt: number,
  nowMs: number,
  durationMs = PATTERN_APPEAR_DURATION_MS
): PatternAppearAnimState {
  if (
    !Number.isFinite(startedAt) ||
    !Number.isFinite(nowMs) ||
    !Number.isFinite(durationMs) ||
    startedAt <= 0 ||
    durationMs <= 0
  ) {
    return IDLE_PATTERN_APPEAR;
  }
  const elapsed = nowMs - startedAt;
  if (elapsed < 0 || elapsed >= durationMs) {
    return IDLE_PATTERN_APPEAR;
  }

  const progress = clamp(elapsed / durationMs, 0, 1);
  // Left-to-right blueprint scan finishes in first 42% (~920ms) with smooth cubic ease-out
  const scanP = clamp(progress / 0.42, 0, 1);
  const scanXRatio = 1 - Math.pow(1 - scanP, 3);

  // Badge pop over first 26% (~570ms)
  const badgeP = clamp(progress / 0.26, 0, 1);
  const badgeScale = badgeP < 1 ? 1 + Math.sin(badgeP * Math.PI) * 0.095 : 1;

  // Keypoint reticle lock-on rings over first 56% (~1230ms)
  const lockP = clamp(progress / 0.56, 0, 1);
  const lockRingAlpha = lockP < 1 ? Math.sin(lockP * Math.PI) * 0.92 : 0;

  // Smooth fade-out aura across full duration
  const glowAlpha = progress < 0.15 ? progress / 0.15 : Math.pow(1 - (progress - 0.15) / 0.85, 1.35);

  return {
    active: true,
    progress,
    scanXRatio,
    badgeScale,
    lockRingAlpha: clamp(lockRingAlpha, 0, 1),
    glowAlpha: clamp(glowAlpha, 0, 1),
  };
}
