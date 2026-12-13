import {
  containsForbiddenStageText,
  sanitizeChatText,
  type Candle,
  type GiftTier,
  type OrderFlowTelemetry,
  type TechnicalPatternCategory,
  type TechnicalPatternOutcome,
  type TechnicalPatternState,
} from '@livestock/shared';
import { MIN_RIGHT_TAG_RESERVE, computeDtLerpAlpha } from './klineGeometry';

/* ============================================================================
 * Constants & Strict Object-Pool Caps (8-hour leak-free, 30/60/120fps smooth)
 * ============================================================================ */

export const MIN_STREAK_COUNT = 3;
export const GIANT_CANDLE_THRESHOLD_10PCT = 0.015;
export const GIANT_CANDLE_THRESHOLD_20PCT = 0.028;
export const GIANT_CANDLE_COOLDOWN_MS = 3000;
export const RECORD_BREAK_COOLDOWN_MS = 8000;
export const RECORD_WARMUP_MIN_CANDLES = 6;
export const FORCE_FIELD_PROXIMITY_PCT = 0.0038;
export const AMBIENT_STREAK_THRESHOLD_PCT = 56;

export const AMBIENT_STREAK_POOL_SIZE = 18;
export const MAX_SONIC_BOOMS = 3;
export const MAX_CROSSOVER_BURSTS = 4;
export const MAX_RECORD_BREAKS = 2;
export const MAX_GIFT_SPECTACLES = 3;
export const MAX_WIPEOUT_STORMS = 2;
export const MAX_FORCE_FIELD_SPARKS = 48;
export const MAX_EXTRAS_SPARKS = 80;
export const MAX_SEEN_CROSSOVER_KEYS = 48;
export const MAX_SEEN_GIANT_CANDLES = 32;

/* ============================================================================
 * Types
 * ============================================================================ */

export interface CandleStreakInfo {
  direction: 'BULL' | 'BEAR';
  count: number;
  startIdx: number;
  endIdx: number;
  peakHigh: number;
  troughLow: number;
  badgeText: string;
}

export type CrossoverKind = 'GOLDEN' | 'DEATH';

export interface TrendCrossoverPoint {
  kind: CrossoverKind;
  candleIndex: number;
  /** Fractional index within visible candles array for exact intersection X */
  visibleFloatIdx: number;
  price: number;
  key: string;
}

export interface CrossoverBurstEffect {
  key: string;
  kind: CrossoverKind;
  candleIndex: number;
  price: number;
  createdAt: number;
  durationMs: number;
}

export interface SonicBoomStreak {
  offsetX: number;
  startNy: number;
  speed: number;
  len: number;
  width: number;
  tone: number;
}

export interface SonicBoomEffect {
  id: string;
  candleIndex: number;
  midPrice: number;
  highPrice: number;
  lowPrice: number;
  isBull: boolean;
  bodyPct: number;
  createdAt: number;
  durationMs: number;
  streaks: SonicBoomStreak[];
}

export interface RecordBreakEffect {
  id: string;
  kind: 'NEW_HIGH' | 'NEW_LOW';
  price: number;
  label: string;
  createdAt: number;
  durationMs: number;
  seed?: number;
  anchorCandleIndex?: number;
}

export interface RecordBreakVisualSpec {
  kind: 'NEW_HIGH' | 'NEW_LOW';
  theme: 'SOLAR_ZENITH' | 'GLACIAL_ABYSS';
  motionDirection: 'UP' | 'DOWN';
  badgeText: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  coreColor: string;
  badgeFill: string;
  badgeBorder: string;
}

export type ForceFieldLevelKind = 'RESISTANCE' | 'SUPPORT' | 'NECKLINE';

export interface ForceFieldContact {
  kind: ForceFieldLevelKind;
  levelPrice: number;
  relDist: number;
  intensity: number;
  approachFrom: 'BELOW' | 'ABOVE';
}

export interface ExtraSparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  color: string;
  coreColor: string;
  alpha: number;
  decayPerSec: number;
  size: number;
  trailScale: number;
}

export interface AmbientEnergyStreak {
  nx: number;
  ny: number;
  speed: number;
  length: number;
  width: number;
  phase: number;
  tone: number;
}

export type GiftKlineTier =
  | 'MICRO'
  | 'SMALL'
  | 'MEDIUM'
  | 'LARGE'
  | 'WHALE'
  | 'EPIC'
  | 'LEGENDARY';

export interface GiftFireworkBurst {
  nx: number;
  ny: number;
  delayMs: number;
  durationMs: number;
  rayCount: number;
  maxRadius: number;
  paletteIndex: number;
}

export interface GiftKlineSpectacle {
  id: string;
  tier: GiftKlineTier;
  isBull: boolean;
  label: string;
  createdAt: number;
  durationMs: number;
  stampDurationMs: number;
  seed: number;
  fireworks: GiftFireworkBurst[];
  afterburnerAccum: number;
}

export type WipeoutStormSide = 'LONG' | 'SHORT' | 'BOTH';

export interface WipeoutScooterArc {
  startOffsetX: number;
  startOffsetY: number;
  ctrlOffsetX: number;
  ctrlOffsetY: number;
  delayFrac: number;
  flightFrac: number;
  size: number;
}

export interface WipeoutStormSpectacle {
  id: string;
  wipedSide: WipeoutStormSide;
  wipeoutCount: number;
  deliveryCount: number;
  wipedScore: number;
  swingPts: number;
  isMega: boolean;
  candleIndex?: number;
  label: string;
  subLabel: string;
  createdAt: number;
  durationMs: number;
  seed: number;
  scooters: WipeoutScooterArc[];
  sparkAccum: number;
}

export interface KlineExtrasState {
  // System 2: Giant Candle Sonic Boom
  sonicBooms: SonicBoomEffect[];
  lastSonicBoomAt: number;
  seenGiantCandles: Set<number>;
  lastObservedActiveIndex: number | null;
  lastObservedActiveCandle: Candle | null;

  // System 3: Golden / Death Cross Starburst
  crossoverBursts: CrossoverBurstEffect[];
  seenCrossovers: Map<string, number>;
  crossoversSeeded: boolean;

  // System 4: Session New-High / New-Low Record Break
  sessionHigh: number | null;
  sessionLow: number | null;
  recordTrackerWarmed: boolean;
  nextHighBreakAt: number;
  nextLowBreakAt: number;
  recordBreaks: RecordBreakEffect[];

  // System 5: Force-Field Deflection Sparks
  forceFieldSparks: ExtraSparkParticle[];
  forceFieldEmitAccum: number;

  // System 6: Orbiting Core Electrons & Ambient Directional Energy Flow
  electronPhase: number;
  ambientDirection: 'UP' | 'DOWN';
  ambientAlpha: number;
  ambientStreaks: AmbientEnergyStreak[];

  // System 7: Direct Gift-Tier K-Line Spectacles
  giftSpectacles: GiftKlineSpectacle[];

  // System 8: High-Volatility Mass-Wipeout K-Line Storm Spectacles
  wipeoutStorms: WipeoutStormSpectacle[];

  // Shared pooled extra sparks (crown fountains, sonic shards, epic afterburner)
  extraSparks: ExtraSparkParticle[];
}

export interface ExtrasFrameResult {
  microShake: number;
  flashColor?: string;
  flashAlpha?: number;
}

/* ============================================================================
 * Helpers & Deterministic Math
 * ============================================================================ */

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function seededUnit(seed: number, step: number): number {
  const x = Math.sin(seed * 12.9898 + step * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function getBearColors(isChroma: boolean): {
  main: string;
  bright: string;
  light: string;
  rgb: string;
  brightRgb: string;
  deepFill: string;
} {
  if (isChroma) {
    return {
      main: '#06B6D4',
      bright: '#22D3EE',
      light: '#67E8F9',
      rgb: '6, 182, 212',
      brightRgb: '34, 211, 238',
      deepFill: 'rgba(8, 51, 68, 0.96)',
    };
  }
  return {
    main: '#00D084',
    bright: '#34F5AE',
    light: '#A7F3D0',
    rgb: '0, 208, 132',
    brightRgb: '52, 245, 174',
    deepFill: 'rgba(6, 78, 59, 0.94)',
  };
}

function buildAmbientPool(): AmbientEnergyStreak[] {
  const pool: AmbientEnergyStreak[] = [];
  for (let i = 0; i < AMBIENT_STREAK_POOL_SIZE; i++) {
    pool.push({
      nx: 0.04 + ((i + 0.5) / AMBIENT_STREAK_POOL_SIZE) * 0.92 + (seededUnit(73, i) - 0.5) * 0.03,
      ny: seededUnit(191, i),
      speed: 0.22 + seededUnit(317, i) * 0.28,
      length: 26 + seededUnit(499, i) * 44,
      width: 1.15 + seededUnit(613, i) * 1.15,
      phase: seededUnit(829, i) * Math.PI * 2,
      tone: i % 3,
    });
  }
  return pool;
}

export function createKlineExtrasState(): KlineExtrasState {
  return {
    sonicBooms: [],
    lastSonicBoomAt: -GIANT_CANDLE_COOLDOWN_MS,
    seenGiantCandles: new Set<number>(),
    lastObservedActiveIndex: null,
    lastObservedActiveCandle: null,

    crossoverBursts: [],
    seenCrossovers: new Map<string, number>(),
    crossoversSeeded: false,

    sessionHigh: null,
    sessionLow: null,
    recordTrackerWarmed: false,
    nextHighBreakAt: 0,
    nextLowBreakAt: 0,
    recordBreaks: [],

    forceFieldSparks: [],
    forceFieldEmitAccum: 0,

    electronPhase: 0,
    ambientDirection: 'UP',
    ambientAlpha: 0,
    ambientStreaks: buildAmbientPool(),

    giftSpectacles: [],
    wipeoutStorms: [],
    extraSparks: [],
  };
}

export function resetKlineExtrasState(state: KlineExtrasState): void {
  state.sonicBooms.length = 0;
  state.lastSonicBoomAt = -GIANT_CANDLE_COOLDOWN_MS;
  state.seenGiantCandles.clear();
  state.lastObservedActiveIndex = null;
  state.lastObservedActiveCandle = null;

  state.crossoverBursts.length = 0;
  state.seenCrossovers.clear();
  state.crossoversSeeded = false;

  state.sessionHigh = null;
  state.sessionLow = null;
  state.recordTrackerWarmed = false;
  state.nextHighBreakAt = 0;
  state.nextLowBreakAt = 0;
  state.recordBreaks.length = 0;

  state.forceFieldSparks.length = 0;
  state.forceFieldEmitAccum = 0;

  state.ambientAlpha = 0;
  state.giftSpectacles.length = 0;
  state.wipeoutStorms.length = 0;
  state.extraSparks.length = 0;
}

function pushBoundedSpark(
  pool: ExtraSparkParticle[],
  maxCap: number,
  spark: ExtraSparkParticle
): void {
  if (pool.length >= maxCap) {
    pool.splice(0, pool.length - maxCap + 1);
  }
  pool.push(spark);
}

/* ============================================================================
 * 1. Consecutive Streak Detection (`上冲3+连击` / `下压3+连压`)
 * ============================================================================ */

export function formatStreakBadgeText(direction: 'BULL' | 'BEAR', count: number): string {
  const safeCount = Math.max(MIN_STREAK_COUNT, Math.floor(count));
  if (direction === 'BULL') {
    return safeCount >= 5 ? `🔥 上冲${safeCount}连击起飞!` : `🔥 上冲${safeCount}连击!`;
  }
  return safeCount >= 5 ? `⚡ 下压${safeCount}连压突袭!` : `⚡ 下压${safeCount}连压!`;
}

export function detectCandleStreak(visible: readonly Candle[]): CandleStreakInfo | null {
  const n = visible.length;
  if (n < MIN_STREAK_COUNT) return null;

  const eps = 1e-6;
  const last = visible[n - 1];
  const lastDelta = last.close - last.open;
  if (!Number.isFinite(lastDelta) || Math.abs(lastDelta) <= eps) {
    return null;
  }

  const direction: 'BULL' | 'BEAR' = lastDelta > 0 ? 'BULL' : 'BEAR';
  let startIdx = n - 1;
  let peakHigh = last.high;
  let troughLow = last.low;

  for (let i = n - 2; i >= 0; i--) {
    const c = visible[i];
    const d = c.close - c.open;
    const matches = direction === 'BULL' ? d > eps : d < -eps;
    if (!matches) break;
    startIdx = i;
    if (c.high > peakHigh) peakHigh = c.high;
    if (c.low < troughLow) troughLow = c.low;
  }

  const count = n - startIdx;
  if (count < MIN_STREAK_COUNT) return null;

  return {
    direction,
    count,
    startIdx,
    endIdx: n - 1,
    peakHigh,
    troughLow,
    badgeText: formatStreakBadgeText(direction, count),
  };
}

/* ============================================================================
 * 2. Giant Energy Wave Sonic Boom (`烈焰/极光破风波`)
 * ============================================================================ */

export function computeGiantCandleThresholdPct(limitPct: number): number {
  if (!Number.isFinite(limitPct)) return GIANT_CANDLE_THRESHOLD_10PCT;
  return limitPct > 0.12 ? GIANT_CANDLE_THRESHOLD_20PCT : GIANT_CANDLE_THRESHOLD_10PCT;
}

export function evaluateGiantCandle(
  candle: Candle,
  limitPct: number,
  referencePrice?: number
): { isGiant: boolean; isBull: boolean; bodyPct: number; thresholdPct: number } {
  const base =
    referencePrice !== undefined && Number.isFinite(referencePrice) && referencePrice > 0
      ? referencePrice
      : Math.max(0.01, Math.abs(candle.open));
  const bodyPct = Math.abs(candle.close - candle.open) / Math.max(0.01, base);
  const thresholdPct = computeGiantCandleThresholdPct(limitPct);
  return {
    isGiant: Number.isFinite(bodyPct) && bodyPct >= thresholdPct,
    isBull: candle.close >= candle.open,
    bodyPct,
    thresholdPct,
  };
}

export function createSonicBoomEffect(
  candle: Candle,
  bodyPct: number,
  now: number
): SonicBoomEffect {
  const isBull = candle.close >= candle.open;
  const seed = ((candle.index + 1) * 997 + Math.round(now)) & 0xfffff;
  const streaks: SonicBoomStreak[] = [];
  for (let i = 0; i < 12; i++) {
    const sideSign = i % 2 === 0 ? -1 : 1;
    streaks.push({
      offsetX: sideSign * (7 + seededUnit(seed, i * 3 + 1) * 28),
      startNy: seededUnit(seed, i * 3 + 2),
      speed: 1.15 + seededUnit(seed, i * 3 + 3) * 1.05,
      len: 26 + seededUnit(seed, i * 3 + 4) * 34,
      width: 1.4 + seededUnit(seed, i * 3 + 5) * 1.5,
      tone: i % 3,
    });
  }
  return {
    id: `boom-${candle.index}-${Math.round(now)}`,
    candleIndex: candle.index,
    midPrice: (candle.open + candle.close) * 0.5,
    highPrice: candle.high,
    lowPrice: candle.low,
    isBull,
    bodyPct,
    createdAt: now,
    durationMs: 1450,
    streaks,
  };
}

export function updateGiantCandleSonicBoom(
  state: KlineExtrasState,
  params: {
    activeCandle: Candle;
    closedCandle?: Candle | null;
    limitPct: number;
    prevClose: number;
    now: number;
    paused: boolean;
  }
): SonicBoomEffect | null {
  const { activeCandle, closedCandle, limitPct, prevClose, now, paused } = params;

  const candidates: Candle[] = [];
  if (
    state.lastObservedActiveIndex !== null &&
    activeCandle.index !== state.lastObservedActiveIndex
  ) {
    if (closedCandle) {
      candidates.push(closedCandle);
    } else if (state.lastObservedActiveCandle) {
      candidates.push(state.lastObservedActiveCandle);
    }
  }
  candidates.push(activeCandle);

  state.lastObservedActiveIndex = activeCandle.index;
  state.lastObservedActiveCandle = { ...activeCandle };

  if (paused) return null;

  for (const cand of candidates) {
    if (state.seenGiantCandles.has(cand.index)) continue;
    const evalRes = evaluateGiantCandle(cand, limitPct, prevClose);
    if (!evalRes.isGiant) continue;
    if (now - state.lastSonicBoomAt < GIANT_CANDLE_COOLDOWN_MS) continue;

    state.lastSonicBoomAt = now;
    state.seenGiantCandles.add(cand.index);
    while (state.seenGiantCandles.size > MAX_SEEN_GIANT_CANDLES) {
      const oldest = state.seenGiantCandles.values().next().value;
      if (oldest !== undefined) state.seenGiantCandles.delete(oldest);
      else break;
    }

    const boom = createSonicBoomEffect(cand, evalRes.bodyPct, now);
    state.sonicBooms.push(boom);
    if (state.sonicBooms.length > MAX_SONIC_BOOMS) {
      state.sonicBooms.splice(0, state.sonicBooms.length - MAX_SONIC_BOOMS);
    }
    return boom;
  }

  return null;
}

/* ============================================================================
 * 3. Live Trend Crossover Detection (`🔥 烈焰交汇!` / `⚡ 疾风交汇!`)
 * ============================================================================ */

export function detectTrendCrossovers(
  visible: readonly Candle[],
  fastValues: readonly number[],
  slowValues: readonly number[]
): TrendCrossoverPoint[] {
  const n = Math.min(visible.length, fastValues.length, slowValues.length);
  if (n < 2) return [];

  const eps = 1e-6;
  const result: TrendCrossoverPoint[] = [];

  let prevSign: -1 | 0 | 1 = 0;
  let lastValidIdx = -1;
  let lastValidDiff = 0;

  for (let i = 0; i < n; i++) {
    const f = fastValues[i];
    const s = slowValues[i];
    if (!Number.isFinite(f) || !Number.isFinite(s)) continue;

    const diff = f - s;
    const currSign: -1 | 0 | 1 = diff > eps ? 1 : diff < -eps ? -1 : 0;

    if (prevSign !== 0 && currSign !== 0 && currSign !== prevSign && lastValidIdx >= 0) {
      const kind: CrossoverKind = currSign === 1 ? 'GOLDEN' : 'DEATH';
      const denom = Math.abs(lastValidDiff) + Math.abs(diff);
      const t = denom > 1e-9 ? clamp(Math.abs(lastValidDiff) / denom, 0, 1) : 0.5;
      const visibleFloatIdx = lastValidIdx + (i - lastValidIdx) * t;
      const f0 = fastValues[lastValidIdx];
      const price = f0 + (f - f0) * t;
      const candleIndex = visible[i].index;

      result.push({
        kind,
        candleIndex,
        visibleFloatIdx,
        price,
        key: `${kind}:${candleIndex}`,
      });
    }

    if (currSign !== 0) {
      prevSign = currSign;
      lastValidIdx = i;
      lastValidDiff = diff;
    }
  }

  // Keep viewport crisp by capping displayed crossovers to the latest 4 visible
  return result.length > 4 ? result.slice(-4) : result;
}

export function updateCrossoverBursts(
  state: KlineExtrasState,
  crossovers: readonly TrendCrossoverPoint[],
  lastVisibleCandleIndex: number,
  now: number
): CrossoverBurstEffect | null {
  if (!state.crossoversSeeded) {
    // Seed existing historical crossovers silently on first frame of a round
    for (const c of crossovers) {
      state.seenCrossovers.set(c.key, now - 10_000);
    }
    state.crossoversSeeded = true;
    return null;
  }

  let newlyFired: CrossoverBurstEffect | null = null;
  for (const c of crossovers) {
    if (state.seenCrossovers.has(c.key)) continue;
    state.seenCrossovers.set(c.key, now);
    while (state.seenCrossovers.size > MAX_SEEN_CROSSOVER_KEYS) {
      const oldest = state.seenCrossovers.keys().next().value;
      if (oldest !== undefined) state.seenCrossovers.delete(oldest);
      else break;
    }

    // Only fire active starburst when crossover forms at the live leading edge
    if (c.candleIndex >= lastVisibleCandleIndex - 1) {
      const burst: CrossoverBurstEffect = {
        key: c.key,
        kind: c.kind,
        candleIndex: c.candleIndex,
        price: c.price,
        createdAt: now,
        durationMs: 2600,
      };
      state.crossoverBursts.push(burst);
      if (state.crossoverBursts.length > MAX_CROSSOVER_BURSTS) {
        state.crossoverBursts.splice(0, state.crossoverBursts.length - MAX_CROSSOVER_BURSTS);
      }
      newlyFired = burst;
    }
  }

  return newlyFired;
}

/* ============================================================================
 * 4. Session Peak / Valley Distinct Record Break (`👑 刷新最高点!` / `⚡ 刷新最低点!`)
 * ============================================================================ */

/**
 * Returns unmistakable, strictly chroma-safe theme descriptors differentiating
 * `NEW_HIGH` (炽金破顶 · solar flame-gold ascending zenith) from
 * `NEW_LOW` (极寒冰裂 · glacial emerald/cyan descending abyss).
 */
export function getRecordBreakVisualSpec(
  kind: 'NEW_HIGH' | 'NEW_LOW',
  isChroma: boolean
): RecordBreakVisualSpec {
  if (kind === 'NEW_HIGH') {
    return {
      kind: 'NEW_HIGH',
      theme: 'SOLAR_ZENITH',
      motionDirection: 'UP',
      badgeText: '👑 刷新最高点!',
      primaryColor: '#FFD166',
      secondaryColor: '#FF4D6D',
      accentColor: '#FF9F43',
      coreColor: '#FFFBEB',
      badgeFill: isChroma ? '#451a03' : 'rgba(110, 28, 12, 0.96)',
      badgeBorder: '#FFD166',
    };
  }
  const bear = getBearColors(isChroma);
  return {
    kind: 'NEW_LOW',
    theme: 'GLACIAL_ABYSS',
    motionDirection: 'DOWN',
    badgeText: '⚡ 刷新最低点!',
    primaryColor: isChroma ? '#22D3EE' : '#34F5AE',
    secondaryColor: isChroma ? '#38BDF8' : '#00D084',
    accentColor: bear.light,
    coreColor: isChroma ? '#E0F2FE' : '#ECFDF5',
    badgeFill: isChroma ? '#082f49' : 'rgba(6, 78, 59, 0.96)',
    badgeBorder: isChroma ? '#67E8F9' : '#2EF0A5',
  };
}

export function updateSessionRecordBreak(
  state: KlineExtrasState,
  params: {
    allCandles: readonly Candle[];
    currentPrice: number;
    highPrice?: number;
    lowPrice?: number;
    now: number;
    paused: boolean;
  }
): RecordBreakEffect | null {
  const { allCandles, currentPrice, highPrice, lowPrice, now, paused } = params;
  if (allCandles.length === 0 || !Number.isFinite(currentPrice)) return null;

  // During warmup (or first observation after mid-round F5), seed true full-round sessionHigh / sessionLow silently
  if (!state.recordTrackerWarmed || state.sessionHigh === null || state.sessionLow === null) {
    let hi = currentPrice;
    let lo = currentPrice;
    if (highPrice !== undefined && Number.isFinite(highPrice) && highPrice > hi) {
      hi = highPrice;
    }
    if (lowPrice !== undefined && Number.isFinite(lowPrice) && lowPrice < lo) {
      lo = lowPrice;
    }
    for (const c of allCandles) {
      if (Number.isFinite(c.high) && c.high > hi) hi = c.high;
      if (Number.isFinite(c.low) && c.low < lo) lo = c.low;
    }
    state.sessionHigh = state.sessionHigh === null ? hi : Math.max(state.sessionHigh, hi);
    state.sessionLow = state.sessionLow === null ? lo : Math.min(state.sessionLow, lo);
    if (allCandles.length >= RECORD_WARMUP_MIN_CANDLES) {
      state.recordTrackerWarmed = true;
    }
    return null;
  }

  const latest = allCandles[allCandles.length - 1];
  const candidateHigh = Math.max(currentPrice, latest.high);
  const candidateLow = Math.min(currentPrice, latest.low);
  const eps = 1e-4;

  let triggered: RecordBreakEffect | null = null;
  const seed = Math.floor((now * 13.7 + latest.index * 71) % 1_000_000) | 1;

  if (candidateHigh > state.sessionHigh + eps) {
    state.sessionHigh = candidateHigh;
    if (!paused && now >= state.nextHighBreakAt) {
      state.nextHighBreakAt = now + RECORD_BREAK_COOLDOWN_MS;
      triggered = {
        id: `rec-hi-${Math.round(now)}`,
        kind: 'NEW_HIGH',
        price: candidateHigh,
        label: '👑 刷新最高点!',
        createdAt: now,
        durationMs: 2800,
        seed,
        anchorCandleIndex: latest.index,
      };
    }
  } else if (candidateLow < state.sessionLow - eps) {
    state.sessionLow = candidateLow;
    if (!paused && now >= state.nextLowBreakAt) {
      state.nextLowBreakAt = now + RECORD_BREAK_COOLDOWN_MS;
      triggered = {
        id: `rec-lo-${Math.round(now)}`,
        kind: 'NEW_LOW',
        price: candidateLow,
        label: '⚡ 刷新最低点!',
        createdAt: now,
        durationMs: 2800,
        seed,
        anchorCandleIndex: latest.index,
      };
    }
  }

  if (triggered) {
    state.recordBreaks.push(triggered);
    if (state.recordBreaks.length > MAX_RECORD_BREAKS) {
      state.recordBreaks.splice(0, state.recordBreaks.length - MAX_RECORD_BREAKS);
    }
  }

  return triggered;
}

/* ============================================================================
 * 5. Force-Field Deflection Proximity on Support / Resistance / Neckline
 * ============================================================================ */

export function detectForceFieldContacts(params: {
  currentPrice: number;
  supportPrice?: number;
  resistancePrice?: number;
  necklinePrice?: number;
  thresholdPct?: number;
}): ForceFieldContact[] {
  const {
    currentPrice,
    supportPrice,
    resistancePrice,
    necklinePrice,
    thresholdPct = FORCE_FIELD_PROXIMITY_PCT,
  } = params;
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) return [];

  const levels: Array<{ kind: ForceFieldLevelKind; price: number | undefined }> = [
    { kind: 'RESISTANCE', price: resistancePrice },
    { kind: 'NECKLINE', price: necklinePrice },
    { kind: 'SUPPORT', price: supportPrice },
  ];

  const contacts: ForceFieldContact[] = [];
  for (const lv of levels) {
    if (lv.price === undefined || !Number.isFinite(lv.price) || lv.price <= 0) continue;
    const relDist = Math.abs(currentPrice - lv.price) / lv.price;
    if (relDist <= thresholdPct) {
      contacts.push({
        kind: lv.kind,
        levelPrice: lv.price,
        relDist,
        intensity: clamp(1 - relDist / Math.max(1e-6, thresholdPct), 0.12, 1),
        approachFrom: currentPrice <= lv.price ? 'BELOW' : 'ABOVE',
      });
    }
  }

  contacts.sort((a, b) => b.intensity - a.intensity);
  return contacts;
}

/* ============================================================================
 * 6. Orbiting Core Electrons & Ambient Directional Energy Flow Helpers
 * ============================================================================ */

export function computeElectronAngularSpeed(
  orderFlow: OrderFlowTelemetry | undefined,
  momentumVel: number
): number {
  const orders10s = (orderFlow?.buyOrderCount10s ?? 0) + (orderFlow?.sellOrderCount10s ?? 0);
  const power = (orderFlow?.windowBuyPower ?? 0) + (orderFlow?.windowSellPower ?? 0);
  const flowActivity = clamp(orders10s / 24, 0, 1) * 0.55 + clamp(power / 6000, 0, 1) * 0.45;
  const combined = clamp(flowActivity * 0.72 + clamp(momentumVel, 0, 1) * 0.48, 0, 1);
  return 2.3 + combined * 5.2;
}

export function computeAmbientFlowTarget(
  buyRatioPct: number,
  sellRatioPct: number
): { direction: 'UP' | 'DOWN' | 'NONE'; targetAlpha: number } {
  if (buyRatioPct >= AMBIENT_STREAK_THRESHOLD_PCT) {
    return {
      direction: 'UP',
      targetAlpha: clamp(0.14 + ((buyRatioPct - AMBIENT_STREAK_THRESHOLD_PCT) / 34) * 0.22, 0.14, 0.36),
    };
  }
  if (sellRatioPct >= AMBIENT_STREAK_THRESHOLD_PCT) {
    return {
      direction: 'DOWN',
      targetAlpha: clamp(0.14 + ((sellRatioPct - AMBIENT_STREAK_THRESHOLD_PCT) / 34) * 0.22, 0.14, 0.36),
    };
  }
  return { direction: 'NONE', targetAlpha: 0 };
}

/* ============================================================================
 * 7. Direct Gift-Tier K-Line Spectacles (ALL 7 Tiers: `MICRO` -> `LEGENDARY`)
 * ============================================================================ */

const GIFT_TIER_PRIORITY: Record<GiftKlineTier, number> = {
  MICRO: 1,
  SMALL: 2,
  MEDIUM: 3,
  LARGE: 4,
  WHALE: 5,
  EPIC: 6,
  LEGENDARY: 7,
};

export const GIFT_KLINE_DURATION_MS: Readonly<Record<GiftKlineTier, number>> = {
  MICRO: 1200,
  SMALL: 1600,
  MEDIUM: 2200,
  LARGE: 2700,
  WHALE: 3400,
  EPIC: 3800,
  LEGENDARY: 4800,
};

export const GIFT_STAMP_DURATION_MS: Readonly<Record<GiftKlineTier, number>> = {
  MICRO: 1600,
  SMALL: 1750,
  MEDIUM: 2000,
  LARGE: 2200,
  WHALE: 2400,
  EPIC: 2500,
  LEGENDARY: 2600,
};

export const MAX_GIFT_STAMP_CHARS = 12;

export function resolveGiftKlineTier(giftTier: GiftTier | undefined): GiftKlineTier | null {
  switch (giftTier) {
    case 'MICRO':
    case 'SMALL':
    case 'MEDIUM':
    case 'LARGE':
    case 'WHALE':
    case 'EPIC':
    case 'LEGENDARY':
      return giftTier;
    default:
      return null;
  }
}

function clampGiftStampChars(text: string, maxChars = MAX_GIFT_STAMP_CHARS): string {
  const chars = Array.from(text.trim());
  if (chars.length <= maxChars) return chars.join('');
  return chars.slice(0, maxChars).join('');
}

function pickGiftStampIcon(tier: GiftKlineTier, rawTitle?: string): string {
  if (rawTitle) {
    if (/嘉年华|抖音一号/.test(rawTitle)) return '👑';
    if (/飞艇/.test(rawTitle)) return '🛸';
    if (/火箭/.test(rawTitle)) return '🚀';
    if (/跑车|保时捷/.test(rawTitle)) return '🏎️';
    if (/热气球/.test(rawTitle)) return '🎈';
    if (/墨镜/.test(rawTitle)) return '🕶️';
    if (/棒棒糖/.test(rawTitle)) return '🍭';
    if (/啤酒/.test(rawTitle)) return '🍺';
    if (/玫瑰|鲜花/.test(rawTitle)) return '🌹';
    if (/小心心/.test(rawTitle)) return '❤️';
  }
  switch (tier) {
    case 'MICRO':
      return '🎁';
    case 'SMALL':
      return '🌹';
    case 'MEDIUM':
      return '⚡';
    case 'LARGE':
      return '🏎️';
    case 'WHALE':
      return '🚀';
    case 'EPIC':
      return '🛸';
    case 'LEGENDARY':
      return '👑';
  }
}

function getGiftTierMultiplierTag(tier: GiftKlineTier): string {
  switch (tier) {
    case 'MICRO':
      return '2倍';
    case 'SMALL':
      return '5倍';
    case 'MEDIUM':
      return '10倍';
    case 'LARGE':
      return '20倍';
    case 'WHALE':
      return '50倍';
    case 'EPIC':
      return '100倍';
    case 'LEGENDARY':
      return 'MAX';
  }
}

/**
 * Formats a short (<= 12 chars), 100% green-label-compliant kinetic execution stamp
 * displayed directly on the live moving candlestick head when a gift lands.
 */
export function formatGiftCandleStampLabel(
  tier: GiftKlineTier,
  isBull: boolean,
  customLabel?: string,
  rawTitle?: string
): string {
  const dirWord = isBull ? '上冲' : '下压';
  const multTag = getGiftTierMultiplierTag(tier);
  const icon = pickGiftStampIcon(tier, rawTitle);
  const fallback = clampGiftStampChars(`${icon} ${multTag}${dirWord}!`);

  if (customLabel) {
    const trimmed = customLabel.trim();
    if (trimmed && !containsForbiddenStageText(trimmed)) {
      const clamped = clampGiftStampChars(trimmed, MAX_GIFT_STAMP_CHARS);
      if (clamped && !containsForbiddenStageText(clamped) && !clamped.includes('[已过滤]')) {
        return clamped;
      }
    } else if (trimmed) {
      const cleaned = sanitizeChatText(trimmed, MAX_GIFT_STAMP_CHARS).trim();
      if (cleaned && !cleaned.includes('[已过滤]') && !containsForbiddenStageText(cleaned)) {
        const clamped = clampGiftStampChars(cleaned, MAX_GIFT_STAMP_CHARS);
        if (clamped && !containsForbiddenStageText(clamped)) {
          return clamped;
        }
      }
    }
  }

  return fallback;
}

export function pushGiftKlineSpectacle(
  state: KlineExtrasState,
  params: {
    id: string;
    giftTier?: GiftTier;
    isBull: boolean;
    now: number;
    label?: string;
    rawTitle?: string;
  }
): GiftKlineSpectacle | null {
  const tier = resolveGiftKlineTier(params.giftTier);
  if (!tier) return null;

  const seed = Math.floor((params.now * 17.3 + params.id.length * 131) % 1_000_000) | 1;
  const fireworks: GiftFireworkBurst[] = [];

  if (tier === 'EPIC') {
    // Dual staggered golden-prismatic firework bursts accompanying airship sweep
    const spots: ReadonlyArray<[number, number, number, number]> = [
      [0.28, 0.25, 260, 0],
      [0.66, 0.22, 1220, 2],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [nx, ny, delayMs, paletteIndex] = spots[i];
      fireworks.push({
        nx,
        ny,
        delayMs,
        durationMs: 1650,
        rayCount: 16,
        maxRadius: 52 + i * 10,
        paletteIndex,
      });
    }
  } else if (tier === 'LEGENDARY') {
    // 4 staggered golden-prismatic firework bursts blooming across upper K-line
    const spots: ReadonlyArray<[number, number, number, number]> = [
      [0.2, 0.24, 140, 0],
      [0.44, 0.17, 740, 1],
      [0.68, 0.25, 1380, 2],
      [0.34, 0.33, 2100, 3],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [nx, ny, delayMs, paletteIndex] = spots[i];
      fireworks.push({
        nx,
        ny,
        delayMs,
        durationMs: 1850,
        rayCount: i % 2 === 0 ? 18 : 14,
        maxRadius: 56 + (i % 2) * 18,
        paletteIndex,
      });
    }
  }

  const spectacle: GiftKlineSpectacle = {
    id: params.id,
    tier,
    isBull: params.isBull,
    label: formatGiftCandleStampLabel(tier, params.isBull, params.label, params.rawTitle),
    createdAt: params.now,
    durationMs: GIFT_KLINE_DURATION_MS[tier],
    stampDurationMs: GIFT_STAMP_DURATION_MS[tier],
    seed,
    fireworks,
    afterburnerAccum: 0,
  };

  // Prune expired first (respect both spectacle & candle-head stamp lifetimes)
  for (let i = state.giftSpectacles.length - 1; i >= 0; i--) {
    const g = state.giftSpectacles[i];
    if (params.now - g.createdAt >= Math.max(g.durationMs, g.stampDurationMs)) {
      state.giftSpectacles.splice(i, 1);
    }
  }

  if (state.giftSpectacles.length >= MAX_GIFT_SPECTACLES) {
    // Drop lowest priority (and oldest among lowest) so top-tier spectacles stay vivid
    let dropIdx = 0;
    for (let i = 1; i < state.giftSpectacles.length; i++) {
      const curPrio = GIFT_TIER_PRIORITY[state.giftSpectacles[i].tier];
      const dropPrio = GIFT_TIER_PRIORITY[state.giftSpectacles[dropIdx].tier];
      if (curPrio < dropPrio) {
        dropIdx = i;
      }
    }
    const incomingPrio = GIFT_TIER_PRIORITY[tier];
    const lowestPrio = GIFT_TIER_PRIORITY[state.giftSpectacles[dropIdx].tier];
    if (incomingPrio < lowestPrio) {
      // Never evict 3 active higher-tier spectacles for a smaller gift,
      // but still return the constructed spectacle metadata for caller inspection.
      return spectacle;
    }
    state.giftSpectacles.splice(dropIdx, 1);
  }

  state.giftSpectacles.push(spectacle);
  return spectacle;
}

/* ============================================================================
 * 8. High-Volatility Mass-Wipeout K-Line Grand Storm Spectacle
 * ============================================================================ */

export function formatWipeoutStormBadge(params: {
  wipedSide: WipeoutStormSide;
  wipeoutCount: number;
  deliveryCount?: number;
  swingPts: number;
}): { label: string; subLabel: string } {
  const count = Math.max(3, Math.round(Number.isFinite(params.wipeoutCount) ? params.wipeoutCount : 3));
  const delivery =
    params.deliveryCount !== undefined && Number.isFinite(params.deliveryCount)
      ? Math.max(0, Math.min(count, Math.round(params.deliveryCount)))
      : count;
  const swing =
    Number.isFinite(params.swingPts) && params.swingPts > 0
      ? params.swingPts.toFixed(1)
      : '5.0';

  const suffix =
    delivery >= count
      ? `${count}人黄袍发车!`
      : delivery > 0
        ? `${count}单清零·${delivery}人发车!`
        : `${count}单连环清零!`;
  const rawLabel =
    params.wipedSide === 'BOTH'
      ? `🌪️ 能量狂潮 · ${suffix}`
      : params.wipedSide === 'SHORT'
        ? `🔥 上冲狂飙 · ${suffix}`
        : `⚡ 下压猛攻 · ${suffix}`;
  const rawSubLabel = `瞬时能量摆幅 ${swing} 点 · 连环清零风暴!`;

  return {
    label: containsForbiddenStageText(rawLabel)
      ? delivery > 0
        ? `🛵 ${delivery}人黄袍发车!`
        : `⚡ ${count}单连环清零!`
      : rawLabel,
    subLabel: containsForbiddenStageText(rawSubLabel)
      ? '短线巨震触发连环清零风暴!'
      : rawSubLabel,
  };
}

export function pushWipeoutKlineStorm(
  state: KlineExtrasState,
  params: {
    id: string;
    wipedSide?: WipeoutStormSide;
    wipeoutCount?: number;
    deliveryCount?: number;
    wipedScore?: number;
    swingPts?: number;
    isMega?: boolean;
    candleIndex?: number;
    now: number;
  }
): WipeoutStormSpectacle {
  const wipedSide: WipeoutStormSide =
    params.wipedSide === 'SHORT' || params.wipedSide === 'BOTH' ? params.wipedSide : 'LONG';
  const wipeoutCount = Math.max(
    3,
    Math.round(Number.isFinite(params.wipeoutCount) ? Number(params.wipeoutCount) : 3)
  );
  const deliveryCount =
    params.deliveryCount !== undefined && Number.isFinite(params.deliveryCount)
      ? Math.max(0, Math.min(wipeoutCount, Math.round(Number(params.deliveryCount))))
      : wipeoutCount;
  const wipedScore = Math.max(
    500,
    Math.round(Number.isFinite(params.wipedScore) ? Number(params.wipedScore) : 1500)
  );
  const swingPts =
    Number.isFinite(params.swingPts) && Number(params.swingPts) > 0
      ? Number(params.swingPts)
      : 5.0;
  const isMega = Boolean(params.isMega) || wipeoutCount >= 8 || wipedScore >= 5000;
  const durationMs = isMega ? 4200 : 3400;
  const seed =
    Math.abs(Math.round(params.now)) +
    wipeoutCount * 97 +
    (params.id ? params.id.charCodeAt(0) * 31 : 17);

  const scooterCount = clamp(wipeoutCount, 4, 10);
  const scooters: WipeoutScooterArc[] = [];
  for (let i = 0; i < scooterCount; i++) {
    scooters.push({
      startOffsetX: (seededUnit(seed, i * 5 + 1) - 0.5) * 44,
      startOffsetY: (seededUnit(seed, i * 5 + 2) - 0.5) * 28,
      ctrlOffsetX: -30 + seededUnit(seed, i * 5 + 3) * 140,
      ctrlOffsetY: -(64 + seededUnit(seed, i * 5 + 4) * 110),
      delayFrac: i * 0.045,
      flightFrac: 0.48 + seededUnit(seed, i * 5 + 5) * 0.16,
      size: isMega ? 4.4 + (i % 3) * 0.8 : 3.8 + (i % 3) * 0.7,
    });
  }

  const copy = formatWipeoutStormBadge({
    wipedSide,
    wipeoutCount,
    deliveryCount: params.deliveryCount,
    swingPts,
  });
  const storm: WipeoutStormSpectacle = {
    id: params.id || `ws-${Math.round(params.now)}`,
    wipedSide,
    wipeoutCount,
    deliveryCount,
    wipedScore,
    swingPts,
    isMega,
    candleIndex:
      typeof params.candleIndex === 'number' && Number.isFinite(params.candleIndex)
        ? Math.round(params.candleIndex)
        : undefined,
    label: copy.label,
    subLabel: copy.subLabel,
    createdAt: params.now,
    durationMs,
    seed,
    scooters,
    sparkAccum: 0,
  };

  for (let i = state.wipeoutStorms.length - 1; i >= 0; i--) {
    if (params.now - state.wipeoutStorms[i].createdAt >= state.wipeoutStorms[i].durationMs) {
      state.wipeoutStorms.splice(i, 1);
    }
  }

  if (state.wipeoutStorms.length >= MAX_WIPEOUT_STORMS) {
    const nonMegaIdx = state.wipeoutStorms.findIndex((s) => !s.isMega);
    state.wipeoutStorms.splice(nonMegaIdx >= 0 ? nonMegaIdx : 0, 1);
  }

  state.wipeoutStorms.push(storm);
  return storm;
}

/* ============================================================================
 * Per-Frame State Update (dt-normalized, strictly bounded)
 * ============================================================================ */

export function stepKlineExtras(params: {
  state: KlineExtrasState;
  allCandles: readonly Candle[];
  visible: readonly Candle[];
  fastValues: readonly number[];
  slowValues: readonly number[];
  currentPrice: number;
  highPrice?: number;
  lowPrice?: number;
  prevClose: number;
  limitPct: number;
  supportPrice?: number;
  resistancePrice?: number;
  necklinePrice?: number;
  orderFlow?: OrderFlowTelemetry;
  buyRatioPct: number;
  sellRatioPct: number;
  momentumVel: number;
  latestCandleX: number;
  priceToY: (price: number) => number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  now: number;
  dt: number;
  paused: boolean;
  isChroma: boolean;
}): {
  streak: CandleStreakInfo | null;
  crossovers: TrendCrossoverPoint[];
  contacts: ForceFieldContact[];
  impact: ExtrasFrameResult;
  freshSonicBoom: SonicBoomEffect | null;
  freshCrossover: CrossoverBurstEffect | null;
  freshRecordBreak: RecordBreakEffect | null;
} {
  const {
    state,
    allCandles,
    visible,
    fastValues,
    slowValues,
    currentPrice,
    highPrice,
    lowPrice,
    prevClose,
    limitPct,
    supportPrice,
    resistancePrice,
    necklinePrice,
    orderFlow,
    buyRatioPct,
    sellRatioPct,
    momentumVel,
    latestCandleX,
    priceToY,
    padLeft,
    padTop,
    plotW,
    priceH,
    now,
    dt,
    paused,
    isChroma,
  } = params;

  const bear = getBearColors(isChroma);
  const impact: ExtrasFrameResult = { microShake: 0 };

  // Prune expired effects
  for (let i = state.sonicBooms.length - 1; i >= 0; i--) {
    if (now - state.sonicBooms[i].createdAt >= state.sonicBooms[i].durationMs) {
      state.sonicBooms.splice(i, 1);
    }
  }
  for (let i = state.crossoverBursts.length - 1; i >= 0; i--) {
    if (now - state.crossoverBursts[i].createdAt >= state.crossoverBursts[i].durationMs) {
      state.crossoverBursts.splice(i, 1);
    }
  }
  for (let i = state.recordBreaks.length - 1; i >= 0; i--) {
    if (now - state.recordBreaks[i].createdAt >= state.recordBreaks[i].durationMs) {
      state.recordBreaks.splice(i, 1);
    }
  }
  for (let i = state.giftSpectacles.length - 1; i >= 0; i--) {
    const g = state.giftSpectacles[i];
    if (now - g.createdAt >= Math.max(g.durationMs, g.stampDurationMs)) {
      state.giftSpectacles.splice(i, 1);
    }
  }
  for (let i = state.wipeoutStorms.length - 1; i >= 0; i--) {
    if (now - state.wipeoutStorms[i].createdAt >= state.wipeoutStorms[i].durationMs) {
      state.wipeoutStorms.splice(i, 1);
    }
  }

  // 1. Consecutive streak detection
  const streak = detectCandleStreak(visible);

  // 2. Giant candle sonic boom detection
  const activeCandle = visible[visible.length - 1];
  const prevCandle = visible.length >= 2 ? visible[visible.length - 2] : null;
  let freshSonicBoom: SonicBoomEffect | null = null;
  if (activeCandle) {
    const boom = updateGiantCandleSonicBoom(state, {
      activeCandle,
      closedCandle: prevCandle,
      limitPct,
      prevClose,
      now,
      paused,
    });
    if (boom) {
      freshSonicBoom = boom;
      impact.microShake = Math.max(impact.microShake, 4.6);
      impact.flashColor = boom.isBull ? '#FFD166' : bear.bright;
      impact.flashAlpha = Math.max(impact.flashAlpha ?? 0, 0.12);
    }
  }

  // 3. Golden Cross / Death Cross detection + burst
  const crossovers = detectTrendCrossovers(visible, fastValues, slowValues);
  const lastVisibleIdx = activeCandle ? activeCandle.index : 0;
  const freshCross = updateCrossoverBursts(state, crossovers, lastVisibleIdx, now);
  if (freshCross) {
    impact.microShake = Math.max(impact.microShake, 3.6);
    const crossY = clamp(priceToY(freshCross.price), padTop + 10, padTop + priceH - 10);
    const crossCol = freshCross.kind === 'GOLDEN' ? '#FFD166' : '#C084FC';
    const crossAlt = freshCross.kind === 'GOLDEN' ? '#FFF3B0' : bear.bright;
    for (let i = 0; i < 14; i++) {
      const ang = (i / 14) * Math.PI * 2 + seededUnit(i + 7, now) * 0.3;
      const spd = 75 + (i % 4) * 32;
      pushBoundedSpark(state.extraSparks, MAX_EXTRAS_SPARKS, {
        x: latestCandleX,
        y: crossY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        gravity: 30,
        color: i % 2 === 0 ? crossCol : crossAlt,
        coreColor: '#FFFFFF',
        alpha: 1,
        decayPerSec: 1.25,
        size: 2.1 + (i % 3) * 0.65,
        trailScale: 0.05,
      });
    }
  }

  // 4. Session New-High / New-Low record break
  const recBreak = updateSessionRecordBreak(state, {
    allCandles,
    currentPrice,
    highPrice,
    lowPrice,
    now,
    paused,
  });
  if (recBreak) {
    const isHigh = recBreak.kind === 'NEW_HIGH';
    impact.microShake = Math.max(impact.microShake, 5.4);
    impact.flashColor = isHigh ? '#FFD166' : isChroma ? '#22D3EE' : '#34F5AE';
    impact.flashAlpha = Math.max(impact.flashAlpha ?? 0, 0.18);
    const recY = clamp(priceToY(recBreak.price), padTop + 12, padTop + priceH - 12);
    const palette = isHigh
      ? ['#FFD166', '#FFF3B0', '#FF4D6D', '#FF9F43', '#FF6B81']
      : isChroma
        ? ['#67E8F9', '#22D3EE', '#E0F2FE', '#38BDF8', '#06B6D4']
        : ['#A7F3D0', '#34F5AE', '#ECFDF5', '#00D084', '#2EF0A5'];

    // Soaring golden/crimson firework fountain (NEW_HIGH) vs heavy plummeting frost shatter (NEW_LOW)
    for (let i = 0; i < 26; i++) {
      const spread = (seededUnit(Math.round(now) + 19, i) - 0.5) * (isHigh ? 1.65 : 1.5);
      const baseAngle = isHigh ? -Math.PI / 2 : Math.PI / 2;
      const ang = baseAngle + spread;
      const spd = (isHigh ? 130 : 115) + seededUnit(Math.round(now) + 53, i) * 185;
      pushBoundedSpark(state.extraSparks, MAX_EXTRAS_SPARKS, {
        x: latestCandleX + (seededUnit(31, i) - 0.5) * (isHigh ? 24 : 46),
        y: recY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        gravity: isHigh ? 210 : 280,
        color: palette[i % palette.length],
        coreColor: isHigh ? '#FFFBEB' : '#FFFFFF',
        alpha: 1,
        decayPerSec: 0.78 + (i % 3) * 0.18,
        size: 2.3 + (i % 3) * 0.75,
        trailScale: isHigh ? 0.055 : 0.042,
      });
    }
  }

  // Sustained ambient zenith embers (NEW_HIGH) or abyssal frost flakes (NEW_LOW) while active
  if (!paused && state.recordBreaks.length > 0) {
    for (const rb of state.recordBreaks) {
      const p = (now - rb.createdAt) / rb.durationMs;
      if (p <= 0.04 || p >= 0.62) continue;
      if (Math.random() > dt * 24) continue;
      const isHigh = rb.kind === 'NEW_HIGH';
      const recY = clamp(priceToY(rb.price), padTop + 14, padTop + priceH - 14);
      const rx = padLeft + (0.12 + Math.random() * 0.78) * plotW;
      pushBoundedSpark(state.extraSparks, MAX_EXTRAS_SPARKS, {
        x: isHigh ? latestCandleX + (Math.random() - 0.5) * 90 : rx,
        y: recY + (isHigh ? -4 : 4),
        vx: (Math.random() - 0.5) * 48,
        vy: isHigh ? -(85 + Math.random() * 115) : 70 + Math.random() * 120,
        gravity: isHigh ? 40 : 190,
        color: isHigh
          ? Math.random() > 0.4 ? '#FFD166' : '#FF6B81'
          : Math.random() > 0.4
            ? isChroma ? '#22D3EE' : '#34F5AE'
            : isChroma ? '#BAE6FD' : '#A7F3D0',
        coreColor: '#FFFFFF',
        alpha: 0.92,
        decayPerSec: 1.15,
        size: 2.0 + Math.random() * 1.1,
        trailScale: 0.045,
      });
    }
  }

  // 5. Force-Field contact detection & throttled deflection spark emission
  const contacts = detectForceFieldContacts({
    currentPrice,
    supportPrice,
    resistancePrice,
    necklinePrice,
  });

  if (!paused && contacts.length > 0) {
    const strongest = contacts[0];
    state.forceFieldEmitAccum += dt * (0.7 + strongest.intensity * 1.4);
    const emitStep = 0.068;
    let emittedBatches = 0;
    while (state.forceFieldEmitAccum >= emitStep && emittedBatches < 2) {
      state.forceFieldEmitAccum -= emitStep;
      emittedBatches++;

      for (let ci = 0; ci < Math.min(2, contacts.length); ci++) {
        const contact = contacts[ci];
        const levelY = priceToY(contact.levelPrice);
        if (levelY < padTop + 2 || levelY > padTop + priceH - 2) continue;

        const bounceSign = contact.approachFrom === 'BELOW' ? 1 : -1;
        const primary =
          contact.kind === 'RESISTANCE'
            ? '#FF9F43'
            : contact.kind === 'NECKLINE'
              ? '#C084FC'
              : isChroma
                ? '#06B6D4'
                : '#00D084';
        const secondary =
          contact.kind === 'RESISTANCE'
            ? '#FFD166'
            : contact.kind === 'NECKLINE'
              ? '#E879F9'
              : isChroma
                ? '#67E8F9'
                : '#34F5AE';

        for (let s = 0; s < 2; s++) {
          const sideDir = s === 0 ? -1 : 1;
          const vx = sideDir * (48 + Math.random() * 88) + (Math.random() - 0.5) * 24;
          const vy = bounceSign * (34 + Math.random() * 74);
          pushBoundedSpark(state.forceFieldSparks, MAX_FORCE_FIELD_SPARKS, {
            x: latestCandleX + (Math.random() - 0.5) * 16,
            y: levelY + bounceSign * 1.5,
            vx,
            vy,
            gravity: bounceSign * 95,
            color: s === 0 ? primary : secondary,
            coreColor: '#FFFFFF',
            alpha: 0.96,
            decayPerSec: 2.3 + Math.random() * 0.9,
            size: 1.6 + Math.random() * 1.25,
            trailScale: 0.038,
          });
        }
      }
    }
  } else {
    state.forceFieldEmitAccum = 0;
  }

  // 6. Advance orbiting electron phase & ambient directional matrix flow
  const electronOmega = computeElectronAngularSpeed(orderFlow, momentumVel);
  if (!paused) {
    state.electronPhase = (state.electronPhase + electronOmega * dt) % (Math.PI * 200);
  }

  const ambientTarget = computeAmbientFlowTarget(buyRatioPct, sellRatioPct);
  if (ambientTarget.direction !== 'NONE') {
    state.ambientDirection = ambientTarget.direction;
  }
  state.ambientAlpha += (ambientTarget.targetAlpha - state.ambientAlpha) * computeDtLerpAlpha(dt, 4.5);

  if (!paused && state.ambientAlpha > 0.008) {
    const dirSign = state.ambientDirection === 'UP' ? -1 : 1;
    const speedScale = 0.85 + momentumVel * 0.75;
    for (const st of state.ambientStreaks) {
      st.ny += dirSign * st.speed * speedScale * dt;
      if (dirSign < 0 && st.ny < -0.18) {
        st.ny = 1.15;
      } else if (dirSign > 0 && st.ny > 1.18) {
        st.ny = -0.15;
      }
    }
  }

  // 7. Spawn pooled trailing sparks for LARGE / WHALE / EPIC / LEGENDARY gift spectacles
  if (!paused) {
    for (const gs of state.giftSpectacles) {
      const elapsed = now - gs.createdAt;
      const p = elapsed / gs.durationMs;
      if (p < 0.04 || p > 0.84) continue;

      if (gs.tier === 'LARGE') {
        if (p > 0.72) continue;
        gs.afterburnerAccum += dt;
        while (gs.afterburnerAccum >= 0.036) {
          gs.afterburnerAccum -= 0.036;
          const headT = clamp(p / 0.72, 0, 1);
          const sx = padLeft - 20;
          const ex = padLeft + plotW + 24;
          const sy = gs.isBull ? padTop + priceH * 0.68 : padTop + priceH * 0.34;
          const ey = gs.isBull ? padTop + priceH * 0.44 : padTop + priceH * 0.58;
          const hx = sx + (ex - sx) * headT;
          const hy = sy + (ey - sy) * headT;
          pushBoundedSpark(state.extraSparks, MAX_EXTRAS_SPARKS, {
            x: hx - 12 + (Math.random() - 0.5) * 8,
            y: hy + (Math.random() - 0.5) * 10,
            vx: -(120 + Math.random() * 95),
            vy: (Math.random() - 0.5) * 70,
            gravity: 35,
            color: Math.random() > 0.45 ? '#FFD166' : gs.isBull ? '#FF3B4E' : bear.bright,
            coreColor: '#FFFBEB',
            alpha: 0.92,
            decayPerSec: 2.1 + Math.random() * 0.6,
            size: 1.8 + Math.random() * 1.2,
            trailScale: 0.04,
          });
        }
      } else if (gs.tier === 'WHALE') {
        if (p > 0.78) continue;
        gs.afterburnerAccum += dt;
        while (gs.afterburnerAccum >= 0.028) {
          gs.afterburnerAccum -= 0.028;
          const headT = clamp(p / 0.78, 0, 1);
          const rocketX = clamp(latestCandleX - 24, padLeft + plotW * 0.24, padLeft + plotW * 0.78);
          const sy = gs.isBull ? padTop + priceH + 14 : padTop - 14;
          const ey = gs.isBull ? padTop - 18 : padTop + priceH + 18;
          const hy = sy + (ey - sy) * headT;
          const exhaustDir = gs.isBull ? 1 : -1;
          pushBoundedSpark(state.extraSparks, MAX_EXTRAS_SPARKS, {
            x: rocketX + (Math.random() - 0.5) * 18,
            y: hy + exhaustDir * (14 + Math.random() * 14),
            vx: (Math.random() - 0.5) * 95,
            vy: exhaustDir * (110 + Math.random() * 120),
            gravity: exhaustDir * 45,
            color: Math.random() > 0.35 ? '#FFD166' : gs.isBull ? '#FF5C6C' : bear.bright,
            coreColor: '#FFFBEB',
            alpha: 0.96,
            decayPerSec: 1.7 + Math.random() * 0.7,
            size: 2.1 + Math.random() * 1.5,
            trailScale: 0.045,
          });
        }
      } else if (gs.tier === 'EPIC') {
        if (p > 0.8) continue;
        gs.afterburnerAccum += dt;
        while (gs.afterburnerAccum >= 0.032) {
          gs.afterburnerAccum -= 0.032;
          const headT = clamp(p / 0.8, 0, 1);
          const shipX = padLeft - 24 + (plotW + 48) * headT;
          const shipY = padTop + priceH * 0.2 + Math.sin(headT * Math.PI * 2) * 8;
          pushBoundedSpark(state.extraSparks, MAX_EXTRAS_SPARKS, {
            x: shipX - 18 + (Math.random() - 0.5) * 10,
            y: shipY + (Math.random() - 0.5) * 10,
            vx: -(45 + Math.random() * 60),
            vy: 25 + Math.random() * 55,
            gravity: 48,
            color: Math.random() > 0.35 ? '#FFD166' : gs.isBull ? '#FF7584' : bear.light,
            coreColor: '#FFFBEB',
            alpha: 0.92,
            decayPerSec: 1.5 + Math.random() * 0.6,
            size: 1.9 + Math.random() * 1.3,
            trailScale: 0.042,
          });
        }
      } else if (gs.tier === 'LEGENDARY') {
        gs.afterburnerAccum += dt;
        while (gs.afterburnerAccum >= 0.03) {
          gs.afterburnerAccum -= 0.03;
          const mx = padLeft + Math.random() * plotW;
          const my = padTop + Math.random() * priceH * 0.55;
          pushBoundedSpark(state.extraSparks, MAX_EXTRAS_SPARKS, {
            x: mx,
            y: my,
            vx: -70 - Math.random() * 80,
            vy: 85 + Math.random() * 90,
            gravity: 55,
            color: Math.random() > 0.32 ? '#FFD166' : Math.random() > 0.5 ? '#FF7584' : '#C084FC',
            coreColor: '#FFFFFF',
            alpha: 0.94,
            decayPerSec: 1.55 + Math.random() * 0.7,
            size: 2.0 + Math.random() * 1.5,
            trailScale: 0.048,
          });
        }
      }
    }

    // 8. High-volatility mass-wipeout storm sparks & sustained shockwave rumble
    for (const ws of state.wipeoutStorms) {
      const elapsed = now - ws.createdAt;
      const p = elapsed / ws.durationMs;
      if (p < 0 || p > 0.82) continue;
      if (p < 0.28) {
        impact.microShake = Math.max(impact.microShake, (ws.isMega ? 3.4 : 2.3) * (1 - p / 0.28));
      }
      ws.sparkAccum += dt;
      const stepInterval = ws.isMega ? 0.028 : 0.04;
      const tipYEst = clamp(priceToY(currentPrice), padTop + 14, padTop + priceH - 14);
      const sideCol =
        ws.wipedSide === 'SHORT'
          ? '#FF5C6C'
          : ws.wipedSide === 'BOTH'
            ? '#C084FC'
            : bear.bright;
      while (ws.sparkAccum >= stepInterval) {
        ws.sparkAccum -= stepInterval;
        const ang = -Math.PI * 0.85 + Math.random() * Math.PI * 0.9;
        const spd = 95 + Math.random() * (ws.isMega ? 185 : 140);
        pushBoundedSpark(state.extraSparks, MAX_EXTRAS_SPARKS, {
          x: latestCandleX + (Math.random() - 0.5) * 20,
          y: tipYEst + (Math.random() - 0.5) * 16,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          gravity: 110,
          color: Math.random() > 0.36 ? '#FFD166' : sideCol,
          coreColor: '#FFFFFF',
          alpha: 0.96,
          decayPerSec: 1.35 + Math.random() * 0.6,
          size: 2.1 + Math.random() * 1.4,
          trailScale: 0.048,
        });
      }
    }
  }

  // Advance pooled sparks (dt-normalized)
  const stepSparkPool = (pool: ExtraSparkParticle[]) => {
    for (let i = pool.length - 1; i >= 0; i--) {
      const sp = pool[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vy += sp.gravity * dt;
      sp.alpha -= sp.decayPerSec * dt;
      if (sp.alpha <= 0.01) {
        pool.splice(i, 1);
      }
    }
  };
  stepSparkPool(state.forceFieldSparks);
  stepSparkPool(state.extraSparks);

  return {
    streak,
    crossovers,
    contacts,
    impact,
    freshSonicBoom,
    freshCrossover: freshCross,
    freshRecordBreak: recBreak,
  };
}

/* ============================================================================
 * BACKDROP RENDER LAYER (Strictly BEHIND Candlesticks — 100% Crisp Candles!)
 * ============================================================================ */

export function drawKlineExtrasBackdrop(params: {
  ctx: CanvasRenderingContext2D;
  state: KlineExtrasState;
  streak: CandleStreakInfo | null;
  visible: readonly Candle[];
  firstVisibleIndex: number;
  stepX: number;
  bodyW: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  priceToY: (price: number) => number;
  now: number;
  isChroma: boolean;
}): void {
  const {
    ctx,
    state,
    streak,
    visible,
    firstVisibleIndex,
    stepX,
    bodyW,
    padLeft,
    padTop,
    plotW,
    priceH,
    priceToY,
    now,
    isChroma,
  } = params;

  const bear = getBearColors(isChroma);

  ctx.save();
  ctx.beginPath();
  ctx.rect(padLeft, padTop, plotW, priceH);
  ctx.clip();

  // --------------------------------------------------------------------------
  // System 6B: Subtle Ambient Directional Energy Matrix Streaks
  // --------------------------------------------------------------------------
  if (state.ambientAlpha > 0.008) {
    const isUp = state.ambientDirection === 'UP';
    for (const st of state.ambientStreaks) {
      const x = padLeft + st.nx * plotW;
      const yHead = padTop + st.ny * priceH;
      const yTail = isUp ? yHead + st.length : yHead - st.length;
      const twinkle = 0.6 + 0.4 * Math.sin(now / 320 + st.phase);
      const alpha = state.ambientAlpha * twinkle;

      const grad = ctx.createLinearGradient(x, yTail, x, yHead);
      if (isUp) {
        grad.addColorStop(0, 'rgba(255, 59, 78, 0)');
        grad.addColorStop(
          0.6,
          st.tone === 0 ? 'rgba(255, 209, 102, 0.72)' : 'rgba(255, 92, 108, 0.78)'
        );
        grad.addColorStop(1, 'rgba(255, 243, 176, 0.95)');
      } else {
        grad.addColorStop(0, `rgba(${bear.rgb}, 0)`);
        grad.addColorStop(
          0.6,
          st.tone === 0 ? 'rgba(56, 189, 248, 0.75)' : `rgba(${bear.brightRgb}, 0.78)`
        );
        grad.addColorStop(1, 'rgba(224, 242, 254, 0.95)');
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = grad;
      ctx.lineWidth = st.width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, yTail);
      ctx.lineTo(x, yHead);
      ctx.stroke();

      // Tiny luminous matrix node dot at leading edge
      ctx.fillStyle = isUp ? '#FFF3B0' : bear.light;
      ctx.beginPath();
      ctx.arc(x, yHead, st.width * 0.78, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // --------------------------------------------------------------------------
  // System 1A: Consecutive Streak Flame / Frost Aura Ribbon (BEHIND candles)
  // --------------------------------------------------------------------------
  if (streak && streak.endIdx < visible.length) {
    const isBull = streak.direction === 'BULL';
    const powerScale = clamp((streak.count - 2) / 4, 0.45, 1);
    const pulse = 0.72 + 0.28 * Math.sin(now / 180);
    const leftX = padLeft + (streak.startIdx + 0.5) * stepX - bodyW * 0.78;
    const rightX = padLeft + (streak.endIdx + 0.5) * stepX + bodyW * 0.78;

    // Glowing plasma / frost envelope ribbon tracing streak candle contour
    ctx.save();
    const topPts: Array<{ x: number; y: number }> = [];
    const botPts: Array<{ x: number; y: number }> = [];
    for (let i = streak.startIdx; i <= streak.endIdx; i++) {
      const c = visible[i];
      const cx = padLeft + (i + 0.5) * stepX;
      const yTop = clamp(priceToY(c.high) - 10, padTop + 2, padTop + priceH - 2);
      const yBot = clamp(priceToY(c.low) + 10, padTop + 2, padTop + priceH - 2);
      topPts.push({ x: cx, y: yTop });
      botPts.push({ x: cx, y: yBot });
    }

    if (topPts.length >= 2) {
      const ribbonGrad = ctx.createLinearGradient(leftX, 0, rightX, 0);
      if (isBull) {
        ribbonGrad.addColorStop(0, `rgba(255, 59, 78, ${0.06 + powerScale * 0.08})`);
        ribbonGrad.addColorStop(0.55, `rgba(255, 92, 108, ${0.14 + powerScale * 0.1})`);
        ribbonGrad.addColorStop(1, `rgba(255, 209, 102, ${0.22 + powerScale * 0.12})`);
      } else {
        ribbonGrad.addColorStop(0, `rgba(${bear.rgb}, ${0.06 + powerScale * 0.08})`);
        ribbonGrad.addColorStop(0.55, `rgba(56, 189, 248, ${0.14 + powerScale * 0.1})`);
        ribbonGrad.addColorStop(1, `rgba(${bear.brightRgb}, ${0.22 + powerScale * 0.12})`);
      }

      ctx.beginPath();
      ctx.moveTo(leftX, topPts[0].y);
      for (const p of topPts) ctx.lineTo(p.x, p.y);
      ctx.lineTo(rightX, topPts[topPts.length - 1].y);
      ctx.lineTo(rightX, botPts[botPts.length - 1].y);
      for (let i = botPts.length - 1; i >= 0; i--) ctx.lineTo(botPts[i].x, botPts[i].y);
      ctx.lineTo(leftX, botPts[0].y);
      ctx.closePath();
      ctx.fillStyle = ribbonGrad;
      ctx.fill();

      // Luminous top & bottom energy ribbon rails
      ctx.strokeStyle = isBull ? '#FFD166' : bear.light;
      ctx.globalAlpha = (0.34 + powerScale * 0.28) * pulse;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < topPts.length; i++) {
        if (i === 0) ctx.moveTo(topPts[i].x, topPts[i].y);
        else ctx.lineTo(topPts[i].x, topPts[i].y);
      }
      ctx.stroke();

      ctx.strokeStyle = isBull ? '#FF5C6C' : '#38BDF8';
      ctx.globalAlpha = (0.26 + powerScale * 0.22) * pulse;
      ctx.beginPath();
      for (let i = 0; i < botPts.length; i++) {
        if (i === 0) ctx.moveTo(botPts[i].x, botPts[i].y);
        else ctx.lineTo(botPts[i].x, botPts[i].y);
      }
      ctx.stroke();
    }

    // Rising ember flame wisps (BULL) or drifting frost crystal shards (BEAR)
    const spanW = Math.max(24, rightX - leftX);
    const wispCount = Math.min(14, 6 + streak.count * 2);
    const peakY = clamp(priceToY(streak.peakHigh), padTop + 10, padTop + priceH - 10);
    const troughY = clamp(priceToY(streak.troughLow), padTop + 10, padTop + priceH - 10);

    for (let w = 0; w < wispCount; w++) {
      const cycle = ((now / 1000) * (0.72 + (w % 4) * 0.18) + w * 0.21) % 1;
      const fracX = (w + 0.5) / wispCount;
      const wx = leftX + fracX * spanW + Math.sin(now / 260 + w * 1.7) * 5;
      const fade = Math.sin(cycle * Math.PI);

      if (isBull) {
        // Rising flame tongue wisps licking upward behind streak candles
        const wy = troughY - cycle * Math.max(54, troughY - peakY + 42);
        const wispH = 14 + (1 - cycle) * 16;
        const wispW = 3.2 + (1 - cycle) * 3.8;
        const fGrad = ctx.createLinearGradient(wx, wy + wispH, wx, wy - wispH * 0.4);
        fGrad.addColorStop(0, 'rgba(255, 59, 78, 0)');
        fGrad.addColorStop(0.5, w % 2 === 0 ? 'rgba(255, 92, 108, 0.75)' : 'rgba(255, 209, 102, 0.78)');
        fGrad.addColorStop(1, 'rgba(255, 243, 176, 0.95)');

        ctx.save();
        ctx.globalAlpha = fade * (0.45 + powerScale * 0.32);
        ctx.fillStyle = fGrad;
        ctx.beginPath();
        ctx.moveTo(wx, wy - wispH * 0.45);
        ctx.quadraticCurveTo(wx + wispW, wy + wispH * 0.35, wx, wy + wispH);
        ctx.quadraticCurveTo(wx - wispW, wy + wispH * 0.35, wx, wy - wispH * 0.45);
        ctx.fill();
        ctx.restore();
      } else {
        // Drifting crystalline diamond/hex frost shards behind bearish streak
        const wy = peakY - 10 + cycle * Math.max(58, troughY - peakY + 46);
        const sz = 3.2 + (w % 3) * 1.4;
        ctx.save();
        ctx.translate(wx, wy);
        ctx.rotate(now / 520 + w * 1.1);
        ctx.globalAlpha = fade * (0.5 + powerScale * 0.32);
        ctx.strokeStyle = w % 2 === 0 ? bear.light : '#E0F2FE';
        ctx.fillStyle = w % 2 === 0 ? `rgba(${bear.brightRgb}, 0.32)` : 'rgba(186, 230, 253, 0.28)';
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.moveTo(0, -sz);
        ctx.lineTo(sz * 0.68, 0);
        ctx.lineTo(0, sz);
        ctx.lineTo(-sz * 0.68, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // System 2A: Giant Candle Sonic Boom Vertical Spotlight Beam (BEHIND candles)
  // --------------------------------------------------------------------------
  for (const boom of state.sonicBooms) {
    const elapsed = now - boom.createdAt;
    const p = elapsed / boom.durationMs;
    if (p <= 0 || p >= 1) continue;

    const visIdx = boom.candleIndex - firstVisibleIndex;
    if (visIdx < -1 || visIdx > visible.length + 1) continue;
    const cx = padLeft + (visIdx + 0.5) * stepX;

    const alpha = p < 0.12 ? p / 0.12 : Math.pow(Math.max(0, 1 - (p - 0.12) / 0.88), 1.4);
    const beamHalfW = Math.max(bodyW * 1.35, 18) * (1.25 - p * 0.45);
    const mainRgb = boom.isBull ? '255, 59, 78' : bear.rgb;
    const accentRgb = boom.isBull ? '255, 209, 102' : bear.brightRgb;

    ctx.save();
    const hGrad = ctx.createLinearGradient(cx - beamHalfW, 0, cx + beamHalfW, 0);
    hGrad.addColorStop(0, `rgba(${mainRgb}, 0)`);
    hGrad.addColorStop(0.28, `rgba(${mainRgb}, ${0.24 * alpha})`);
    hGrad.addColorStop(0.5, `rgba(${accentRgb}, ${0.52 * alpha})`);
    hGrad.addColorStop(0.72, `rgba(${mainRgb}, ${0.24 * alpha})`);
    hGrad.addColorStop(1, `rgba(${mainRgb}, 0)`);
    ctx.fillStyle = hGrad;
    ctx.fillRect(cx - beamHalfW, padTop, beamHalfW * 2, priceH);

    // Bright piercing vertical inner laser filament
    const coreGrad = ctx.createLinearGradient(0, padTop, 0, padTop + priceH);
    coreGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    coreGrad.addColorStop(0.25, `rgba(255, 255, 255, ${0.72 * alpha})`);
    coreGrad.addColorStop(0.75, `rgba(255, 255, 255, ${0.72 * alpha})`);
    coreGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.strokeStyle = coreGrad;
    ctx.lineWidth = Math.max(1.5, 3.6 * alpha);
    ctx.beginPath();
    ctx.moveTo(cx, padTop);
    ctx.lineTo(cx, padTop + priceH);
    ctx.stroke();
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // System 4A Backdrop: Distinct NEW_HIGH Golden Sky-Pillar vs NEW_LOW Frozen Floor Chasm
  // --------------------------------------------------------------------------
  const latestRecX = padLeft + (Math.max(0, visible.length - 1) + 0.5) * stepX;
  for (const rb of state.recordBreaks) {
    const elapsed = now - rb.createdAt;
    const p = elapsed / rb.durationMs;
    if (p <= 0 || p >= 1) continue;

    const fadeIn = p < 0.08 ? p / 0.08 : 1;
    const fadeOut = p > 0.72 ? Math.max(0, (1 - p) / 0.28) : 1;
    const env = fadeIn * fadeOut;
    const levelY = clamp(priceToY(rb.price), padTop + 14, padTop + priceH - 14);
    const beamX =
      rb.anchorCandleIndex !== undefined && visible.length > 0
        ? clamp(
            padLeft + (rb.anchorCandleIndex - firstVisibleIndex + 0.5) * stepX,
            padLeft + 24,
            padLeft + plotW - 24
          )
        : clamp(latestRecX, padLeft + 24, padLeft + plotW - 24);

    ctx.save();
    if (rb.kind === 'NEW_HIGH') {
      // NEW_HIGH (炽金破顶·冲破云霄): Rising golden-crimson sky-pillar energy beam surging UPWARD
      const riseP = clamp(p / 0.24, 0, 1);
      const beamTopY = levelY - (levelY - padTop) * (1 - Math.pow(1 - riseP, 2.2));
      const pillarHalfW = Math.max(36, bodyW * 3.8) * (1.15 - p * 0.25);

      if (!isChroma) {
        // Ascending crimson-gold solar wash above the shattered ceiling line
        const skyH = Math.max(24, levelY - padTop);
        const skyGrad = ctx.createLinearGradient(0, levelY, 0, padTop);
        skyGrad.addColorStop(0, `rgba(255, 209, 102, ${0.24 * env})`);
        skyGrad.addColorStop(0.45, `rgba(255, 59, 78, ${0.14 * env})`);
        skyGrad.addColorStop(1, 'rgba(255, 209, 102, 0)');
        ctx.fillStyle = skyGrad;
        ctx.fillRect(padLeft, padTop, plotW, skyH);

        // Wide ascending golden sky-pillar gradient column
        const colGrad = ctx.createLinearGradient(beamX - pillarHalfW, 0, beamX + pillarHalfW, 0);
        colGrad.addColorStop(0, 'rgba(255, 59, 78, 0)');
        colGrad.addColorStop(0.24, `rgba(255, 59, 78, ${0.24 * env})`);
        colGrad.addColorStop(0.5, `rgba(255, 209, 102, ${0.56 * env})`);
        colGrad.addColorStop(0.76, `rgba(255, 59, 78, ${0.24 * env})`);
        colGrad.addColorStop(1, 'rgba(255, 59, 78, 0)');
        ctx.fillStyle = colGrad;
        ctx.fillRect(beamX - pillarHalfW, beamTopY, pillarHalfW * 2, Math.max(1, levelY - beamTopY));
      } else {
        // Chroma-safe crisp solid layered vertical golden-crimson energy strips (zero dark alpha bleed)
        ctx.globalAlpha = env * 0.42;
        ctx.fillStyle = '#FF3B4E';
        ctx.fillRect(beamX - 18, beamTopY, 36, Math.max(1, levelY - beamTopY));
        ctx.globalAlpha = env * 0.72;
        ctx.fillStyle = '#FFD166';
        ctx.fillRect(beamX - 8, beamTopY, 16, Math.max(1, levelY - beamTopY));
      }

      // Piercing white-gold inner ascension filament rising through the zenith ceiling
      ctx.globalAlpha = env * 0.92;
      ctx.strokeStyle = '#FFFBEB';
      ctx.lineWidth = Math.max(1.8, 4.0 * (1 - p * 0.45));
      ctx.beginPath();
      ctx.moveTo(beamX, levelY);
      ctx.lineTo(beamX, beamTopY);
      ctx.stroke();

      // Rising chevron ascension pulses climbing up the golden sky pillar
      for (let c = 0; c < 3; c++) {
        const cycle = (p * 2.4 + c * 0.33) % 1;
        const cy = levelY - cycle * Math.max(20, levelY - padTop);
        const chevW = 16 + (1 - cycle) * 14;
        ctx.globalAlpha = env * Math.sin(cycle * Math.PI) * 0.85;
        ctx.strokeStyle = c === 0 ? '#FFFBEB' : '#FFD166';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(beamX - chevW, cy + 9);
        ctx.lineTo(beamX, cy - 6);
        ctx.lineTo(beamX + chevW, cy + 9);
        ctx.stroke();
      }
    } else {
      // NEW_LOW (极寒冰裂·深渊碎底): Frozen floor ice-sheet cracking open & descending abyssal chasm
      const dropP = clamp(p / 0.24, 0, 1);
      const abyssBottomY = levelY + (padTop + priceH - levelY) * (1 - Math.pow(1 - dropP, 2.1));
      const chasmHalfW = Math.max(40, bodyW * 4.0) * (0.92 + p * 0.32);
      const iceShelfH = Math.max(22, padTop + priceH - levelY);

      if (!isChroma) {
        // Frozen floor sheet beneath the broken low level
        const iceGrad = ctx.createLinearGradient(0, levelY, 0, padTop + priceH);
        iceGrad.addColorStop(0, `rgba(56, 189, 248, ${0.28 * env})`);
        iceGrad.addColorStop(0.42, `rgba(${bear.rgb}, ${0.18 * env})`);
        iceGrad.addColorStop(1, 'rgba(6, 40, 56, 0.04)');
        ctx.fillStyle = iceGrad;
        ctx.fillRect(padLeft, levelY, plotW, iceShelfH);

        // Cold abyssal downward pressure column
        const chasmGrad = ctx.createLinearGradient(beamX - chasmHalfW, 0, beamX + chasmHalfW, 0);
        chasmGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
        chasmGrad.addColorStop(0.26, `rgba(${bear.rgb}, ${0.24 * env})`);
        chasmGrad.addColorStop(0.5, `rgba(186, 230, 253, ${0.46 * env})`);
        chasmGrad.addColorStop(0.74, `rgba(${bear.rgb}, ${0.24 * env})`);
        chasmGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = chasmGrad;
        ctx.fillRect(
          beamX - chasmHalfW,
          levelY,
          chasmHalfW * 2,
          Math.max(1, abyssBottomY - levelY)
        );
      } else {
        // Chroma-safe crisp crystalline blue/cyan abyss column (ZERO green!)
        ctx.globalAlpha = env * 0.42;
        ctx.fillStyle = '#06B6D4';
        ctx.fillRect(beamX - 18, levelY, 36, Math.max(1, abyssBottomY - levelY));
        ctx.globalAlpha = env * 0.72;
        ctx.fillStyle = '#38BDF8';
        ctx.fillRect(beamX - 7, levelY, 14, Math.max(1, abyssBottomY - levelY));
      }

      // Splitting crystalline floor ice-plate halves tilting downward away from beamX
      const splitGap = 6 + p * 28;
      const sinkY = p * 22;
      ctx.globalAlpha = env * (isChroma ? 0.85 : 0.46);
      ctx.fillStyle = isChroma ? '#0e7490' : '#0c4a6e';
      ctx.strokeStyle = isChroma ? '#67E8F9' : '#BAE6FD';
      ctx.lineWidth = 1.6;

      // Left broken ice slab tilting down-right into abyss
      ctx.beginPath();
      ctx.moveTo(padLeft, levelY);
      ctx.lineTo(Math.max(padLeft + 16, beamX - splitGap), levelY + sinkY * 0.7);
      ctx.lineTo(Math.max(padLeft + 8, beamX - splitGap - 22), levelY + 20 + sinkY);
      ctx.lineTo(padLeft, levelY + 14);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Right broken ice slab tilting down-left into abyss
      ctx.beginPath();
      ctx.moveTo(padLeft + plotW, levelY);
      ctx.lineTo(Math.min(padLeft + plotW - 16, beamX + splitGap), levelY + sinkY * 0.7);
      ctx.lineTo(Math.min(padLeft + plotW - 8, beamX + splitGap + 22), levelY + 20 + sinkY);
      ctx.lineTo(padLeft + plotW, levelY + 14);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // System 7A Backdrop: 7-Tier Escalating Gift Atmospheres (MEDIUM -> LEGENDARY)
  // --------------------------------------------------------------------------
  const latestX = padLeft + (Math.max(0, visible.length - 1) + 0.5) * stepX;
  const latestClose = visible.length > 0 ? visible[visible.length - 1].close : undefined;
  const latestY =
    latestClose !== undefined && Number.isFinite(latestClose)
      ? clamp(priceToY(latestClose), padTop + 14, padTop + priceH - 14)
      : padTop + priceH * 0.5;

  for (const gs of state.giftSpectacles) {
    const elapsed = now - gs.createdAt;
    const p = elapsed / gs.durationMs;
    if (p <= 0 || p >= 1) continue;
    const env = p < 0.09 ? p / 0.09 : p > 0.78 ? Math.max(0, (1 - p) / 0.22) : 1;
    const campRgb = gs.isBull ? '255, 59, 78' : bear.rgb;
    const campBrightRgb = gs.isBull ? '255, 92, 108' : bear.brightRgb;

    if (gs.tier === 'MEDIUM') {
      // Pulsing candle spotlight aura behind live candlestick
      const pulse = 0.75 + 0.25 * Math.sin(elapsed * 0.016);
      const colHalfW = Math.max(26, bodyW * 2.5) * (0.9 + 0.2 * pulse);
      ctx.save();
      const colGrad = ctx.createLinearGradient(latestX - colHalfW, 0, latestX + colHalfW, 0);
      colGrad.addColorStop(0, `rgba(${campRgb}, 0)`);
      colGrad.addColorStop(0.32, `rgba(${campRgb}, ${0.18 * env * pulse})`);
      colGrad.addColorStop(0.5, `rgba(255, 209, 102, ${0.3 * env * pulse})`);
      colGrad.addColorStop(0.68, `rgba(${campRgb}, ${0.18 * env * pulse})`);
      colGrad.addColorStop(1, `rgba(${campRgb}, 0)`);
      ctx.fillStyle = colGrad;
      ctx.fillRect(latestX - colHalfW, padTop, colHalfW * 2, priceH);
      ctx.restore();
    } else if (gs.tier === 'LARGE') {
      // Bold thrust aura behind live candle + horizontal drift lane energy wash
      const laneY = gs.isBull ? padTop + priceH * 0.54 : padTop + priceH * 0.46;
      const bandH = Math.max(42, priceH * 0.16);
      ctx.save();
      const laneGrad = ctx.createLinearGradient(0, laneY - bandH, 0, laneY + bandH);
      laneGrad.addColorStop(0, `rgba(${campRgb}, 0)`);
      laneGrad.addColorStop(0.5, `rgba(${campRgb}, ${0.18 * env})`);
      laneGrad.addColorStop(1, `rgba(${campRgb}, 0)`);
      ctx.fillStyle = laneGrad;
      ctx.fillRect(padLeft, laneY - bandH, plotW, bandH * 2);

      const auraR = Math.max(84, Math.min(plotW, priceH) * 0.42);
      const radGrad = ctx.createRadialGradient(latestX, latestY, 6, latestX, latestY, auraR);
      radGrad.addColorStop(0, `rgba(255, 209, 102, ${0.36 * env})`);
      radGrad.addColorStop(0.45, `rgba(${campBrightRgb}, ${0.2 * env})`);
      radGrad.addColorStop(1, `rgba(${campRgb}, 0)`);
      ctx.fillStyle = radGrad;
      ctx.fillRect(padLeft, padTop, plotW, priceH);
      ctx.restore();
    } else if (gs.tier === 'WHALE') {
      // Vertical blazing rocket-ignition plasma column + heat aura across plot
      const rocketX = clamp(latestX - 24, padLeft + plotW * 0.24, padLeft + plotW * 0.78);
      const colHalfW = Math.max(44, plotW * 0.12) * (1.15 - p * 0.3);
      ctx.save();
      const beamGrad = ctx.createLinearGradient(rocketX - colHalfW, 0, rocketX + colHalfW, 0);
      beamGrad.addColorStop(0, `rgba(${campRgb}, 0)`);
      beamGrad.addColorStop(0.28, `rgba(${campRgb}, ${0.24 * env})`);
      beamGrad.addColorStop(0.5, `rgba(255, 209, 102, ${0.44 * env})`);
      beamGrad.addColorStop(0.72, `rgba(${campRgb}, ${0.24 * env})`);
      beamGrad.addColorStop(1, `rgba(${campRgb}, 0)`);
      ctx.fillStyle = beamGrad;
      ctx.fillRect(rocketX - colHalfW, padTop, colHalfW * 2, priceH);

      const heatGrad = ctx.createLinearGradient(
        0,
        gs.isBull ? padTop + priceH : padTop,
        0,
        gs.isBull ? padTop : padTop + priceH
      );
      heatGrad.addColorStop(0, `rgba(255, 209, 102, ${0.22 * env})`);
      heatGrad.addColorStop(0.48, `rgba(${campBrightRgb}, ${0.12 * env})`);
      heatGrad.addColorStop(1, `rgba(${campRgb}, 0)`);
      ctx.fillStyle = heatGrad;
      ctx.fillRect(padLeft, padTop, plotW, priceH);
      ctx.restore();
    } else if (gs.tier === 'EPIC') {
      // Radiant golden chart shimmer + 3 sky-sweeping golden airship searchlight cones
      const headT = clamp(p / 0.8, 0, 1.04);
      const shipX = padLeft - 24 + (plotW + 48) * headT;
      const shipY = padTop + priceH * 0.2 + Math.sin(headT * Math.PI * 2) * 8;

      ctx.save();
      const shimmerGrad = ctx.createLinearGradient(padLeft, padTop, padLeft + plotW, padTop + priceH);
      shimmerGrad.addColorStop(0, `rgba(255, 209, 102, ${0.06 * env})`);
      shimmerGrad.addColorStop(0.5, `rgba(255, 209, 102, ${0.18 * env})`);
      shimmerGrad.addColorStop(1, `rgba(${campBrightRgb}, ${0.1 * env})`);
      ctx.fillStyle = shimmerGrad;
      ctx.fillRect(padLeft, padTop, plotW, priceH);

      // 3 angled sky-sweeping golden searchlight cones panning from the gliding airship
      const beamSpecs = [-0.55, 0, 0.55];
      for (let b = 0; b < beamSpecs.length; b++) {
        const sway = Math.sin(elapsed * 0.0042 + b * 2.1) * 0.28 + beamSpecs[b];
        const originX = shipX + (b - 1) * 14;
        const originY = shipY + 6;
        const reachY = padTop + priceH + 10;
        const spreadX = Math.tan(sway) * (reachY - originY);
        const halfCone = 36 + b * 6;

        const coneGrad = ctx.createLinearGradient(originX, originY, originX + spreadX, reachY);
        coneGrad.addColorStop(0, `rgba(255, 243, 176, ${0.34 * env})`);
        coneGrad.addColorStop(0.55, `rgba(255, 209, 102, ${0.16 * env})`);
        coneGrad.addColorStop(1, 'rgba(255, 209, 102, 0)');

        ctx.fillStyle = coneGrad;
        ctx.beginPath();
        ctx.moveTo(originX - 4, originY);
        ctx.lineTo(originX + 4, originY);
        ctx.lineTo(originX + spreadX + halfCone, reachY);
        ctx.lineTo(originX + spreadX - halfCone, reachY);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    } else if (gs.tier === 'LEGENDARY') {
      // Full-chart rotating golden jackpot light rays + prismatic aurora curtain (100% chroma-safe)
      const shift = elapsed * 0.0022;
      const originX = padLeft + plotW * 0.5;
      const originY = padTop + priceH * 0.14;
      const rayRadius = Math.hypot(plotW, priceH) * 0.95;

      ctx.save();
      ctx.globalAlpha = env;

      // 12 rotating full-chart golden jackpot light rays
      const rayCount = 12;
      for (let r = 0; r < rayCount; r++) {
        const baseAng = (r / rayCount) * Math.PI * 2 + elapsed * 0.00042;
        const halfSpread = 0.095;
        const rayGrad = ctx.createLinearGradient(
          originX,
          originY,
          originX + Math.cos(baseAng) * rayRadius,
          originY + Math.sin(baseAng) * rayRadius
        );
        const col = r % 3 === 0 ? '255, 209, 102' : r % 3 === 1 ? '255, 243, 176' : campBrightRgb;
        rayGrad.addColorStop(0, `rgba(${col}, 0.24)`);
        rayGrad.addColorStop(0.55, `rgba(${col}, 0.1)`);
        rayGrad.addColorStop(1, `rgba(${col}, 0)`);

        ctx.fillStyle = rayGrad;
        ctx.beginPath();
        ctx.moveTo(originX, originY);
        ctx.lineTo(
          originX + Math.cos(baseAng - halfSpread) * rayRadius,
          originY + Math.sin(baseAng - halfSpread) * rayRadius
        );
        ctx.lineTo(
          originX + Math.cos(baseAng + halfSpread) * rayRadius,
          originY + Math.sin(baseAng + halfSpread) * rayRadius
        );
        ctx.closePath();
        ctx.fill();
      }

      // Prismatic aurora curtain gracefully draping across upper K-line
      const bands: ReadonlyArray<{
        yFrac: number;
        c1: string;
        c2: string;
        c3: string;
        height: number;
        phase: number;
      }> = [
        {
          yFrac: 0.22,
          c1: 'rgba(255, 209, 102, 0.04)',
          c2: 'rgba(255, 209, 102, 0.24)',
          c3: 'rgba(251, 113, 133, 0.18)',
          height: 64,
          phase: 0,
        },
        {
          yFrac: 0.32,
          c1: 'rgba(56, 189, 248, 0.04)',
          c2: isChroma ? 'rgba(34, 211, 238, 0.22)' : 'rgba(56, 189, 248, 0.22)',
          c3: 'rgba(192, 132, 252, 0.2)',
          height: 58,
          phase: 1.9,
        },
      ];

      for (const b of bands) {
        const cy = padTop + priceH * b.yFrac;
        const g = ctx.createLinearGradient(padLeft, cy - b.height, padLeft + plotW, cy + b.height);
        g.addColorStop(0, b.c1);
        g.addColorStop(0.35, b.c2);
        g.addColorStop(0.7, b.c3);
        g.addColorStop(1, b.c1);

        ctx.beginPath();
        ctx.moveTo(padLeft, cy - b.height * 0.4 + Math.sin(shift + b.phase) * 14);
        ctx.bezierCurveTo(
          padLeft + plotW * 0.33,
          cy - b.height + Math.cos(shift * 1.15 + b.phase) * 18,
          padLeft + plotW * 0.67,
          cy + b.height * 0.2 + Math.sin(shift * 0.9 + b.phase) * 20,
          padLeft + plotW,
          cy - b.height * 0.35 + Math.cos(shift + b.phase) * 14
        );
        ctx.lineTo(padLeft + plotW, cy + b.height * 0.55 + Math.cos(shift + b.phase) * 14);
        ctx.bezierCurveTo(
          padLeft + plotW * 0.65,
          cy + b.height * 0.95 + Math.sin(shift * 0.9 + b.phase) * 18,
          padLeft + plotW * 0.35,
          cy + b.height * 0.05 + Math.cos(shift * 1.15 + b.phase) * 18,
          padLeft,
          cy + b.height * 0.6 + Math.sin(shift + b.phase) * 14
        );
        ctx.closePath();
        ctx.fillStyle = g;
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // --------------------------------------------------------------------------
  // System 8 Backdrop: High-Volatility Mass-Wipeout Storm Wash, Hazard Rails & Shock Pillar
  // --------------------------------------------------------------------------
  for (const ws of state.wipeoutStorms) {
    const elapsed = now - ws.createdAt;
    const p = clamp(elapsed / ws.durationMs, 0, 1);
    const fadeIn = p < 0.07 ? p / 0.07 : 1;
    const fadeOut = p > 0.72 ? Math.max(0, (1 - p) / 0.28) : 1;
    const env = fadeIn * fadeOut;
    if (env <= 0.01) continue;

    const accentRgb =
      ws.wipedSide === 'SHORT'
        ? '255, 59, 78'
        : ws.wipedSide === 'BOTH'
          ? '245, 158, 11'
          : bear.rgb;
    const candleSlot =
      ws.candleIndex !== undefined
        ? visible.length > 0
          ? clamp(ws.candleIndex - firstVisibleIndex, 0, visible.length - 1)
          : 0
        : Math.max(0, visible.length - 1);
    const pillarX = clamp(
      padLeft + candleSlot * stepX + stepX * 0.5,
      padLeft + 24,
      padLeft + plotW - 24
    );

    ctx.save();
    // 1. Pulsing storm radial energy wash across plot
    const pulse = 0.78 + 0.22 * Math.sin(elapsed * 0.014);
    const washR = Math.max(120, Math.hypot(plotW, priceH) * 0.72);
    const washGrad = ctx.createRadialGradient(
      pillarX,
      padTop + priceH * 0.46,
      10,
      pillarX,
      padTop + priceH * 0.46,
      washR
    );
    washGrad.addColorStop(0, `rgba(255, 209, 102, ${(ws.isMega ? 0.3 : 0.22) * env * pulse})`);
    washGrad.addColorStop(0.45, `rgba(${accentRgb}, ${(ws.isMega ? 0.22 : 0.16) * env * pulse})`);
    washGrad.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = washGrad;
    ctx.fillRect(padLeft, padTop, plotW, priceH);

    // 2. Vertical high-voltage shock pillar on triggering candle column
    const colHalfW = (ws.isMega ? 58 : 44) * (0.7 + 0.3 * pulse);
    const pillarGrad = ctx.createLinearGradient(pillarX - colHalfW, 0, pillarX + colHalfW, 0);
    pillarGrad.addColorStop(0, 'rgba(255, 209, 102, 0)');
    pillarGrad.addColorStop(0.28, `rgba(${accentRgb}, ${0.24 * env})`);
    pillarGrad.addColorStop(0.5, `rgba(255, 209, 102, ${(ws.isMega ? 0.46 : 0.36) * env})`);
    pillarGrad.addColorStop(0.72, `rgba(${accentRgb}, ${0.24 * env})`);
    pillarGrad.addColorStop(1, 'rgba(255, 209, 102, 0)');
    ctx.fillStyle = pillarGrad;
    ctx.fillRect(pillarX - colHalfW, padTop, colHalfW * 2, priceH);

    // 3. Top & bottom scrolling golden-amber hazard warning chevron rails (100% chroma-safe)
    const railH = ws.isMega ? 13 : 10;
    const stripePitch = 28;
    const scrollPx = (elapsed * 0.14) % stripePitch;
    for (const railTop of [padTop, padTop + priceH - railH]) {
      ctx.fillStyle = `rgba(15, 23, 42, ${0.76 * env})`;
      ctx.fillRect(padLeft, railTop, plotW, railH);

      ctx.fillStyle = `rgba(255, 209, 102, ${0.72 * env})`;
      for (let sx = padLeft - stripePitch + scrollPx; sx < padLeft + plotW + stripePitch; sx += stripePitch) {
        ctx.beginPath();
        ctx.moveTo(sx, railTop + railH);
        ctx.lineTo(sx + 10, railTop);
        ctx.lineTo(sx + 20, railTop);
        ctx.lineTo(sx + 10, railTop + railH);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }

  ctx.restore();
}

/* ============================================================================
 * FOREGROUND RENDER LAYER (Sharp Impact / Reticle / Spark FX Over Candles)
 * ============================================================================ */

export function drawKlineExtrasForeground(params: {
  ctx: CanvasRenderingContext2D;
  state: KlineExtrasState;
  streak: CandleStreakInfo | null;
  crossovers: readonly TrendCrossoverPoint[];
  contacts: readonly ForceFieldContact[];
  visible: readonly Candle[];
  firstVisibleIndex: number;
  stepX: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  rightTagReserve: number;
  tipX: number;
  tipY: number;
  isUpDay: boolean;
  priceToY: (price: number) => number;
  now: number;
  isChroma: boolean;
  topBannerOffset?: number;
}): void {
  const {
    ctx,
    state,
    streak,
    crossovers,
    contacts,
    visible,
    firstVisibleIndex,
    stepX,
    padLeft,
    padTop,
    plotW,
    priceH,
    rightTagReserve,
    tipX,
    tipY,
    isUpDay,
    priceToY,
    now,
    isChroma,
    topBannerOffset = 0,
  } = params;

  const bear = getBearColors(isChroma);
  const safeReserve = Math.max(MIN_RIGHT_TAG_RESERVE, rightTagReserve);
  const safeRightX = Math.max(padLeft + 100, padLeft + plotW - safeReserve - 8);

  ctx.save();
  ctx.beginPath();
  ctx.rect(padLeft, padTop, plotW, priceH);
  ctx.clip();

  // --------------------------------------------------------------------------
  // System 5: Force-Field Deflection Glowing Contact Arc on S / R / Neckline
  // --------------------------------------------------------------------------
  for (const contact of contacts) {
    const levelY = priceToY(contact.levelPrice);
    if (levelY < padTop + 4 || levelY > padTop + priceH - 4) continue;

    const primary =
      contact.kind === 'RESISTANCE'
        ? '#FF9F43'
        : contact.kind === 'NECKLINE'
          ? '#C084FC'
          : isChroma
            ? '#06B6D4'
            : '#00D084';
    const bright =
      contact.kind === 'RESISTANCE'
        ? '#FFF7ED'
        : contact.kind === 'NECKLINE'
          ? '#FAF5FF'
          : isChroma
            ? '#ECFEFF'
            : '#ECFDF5';

    const pulse = 0.65 + 0.35 * Math.sin(now / 85);
    const shieldHalfW = 24 + contact.intensity * 26;
    const curveDir = contact.approachFrom === 'BELOW' ? -1 : 1;
    const bulge = curveDir * (4.5 + contact.intensity * 6.5 * pulse);

    ctx.save();
    // Outer force-field barrier glow arc
    ctx.globalAlpha = (0.45 + contact.intensity * 0.45) * pulse;
    ctx.strokeStyle = primary;
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    if (!isChroma) {
      ctx.shadowColor = primary;
      ctx.shadowBlur = 14;
    }
    ctx.beginPath();
    ctx.moveTo(tipX - shieldHalfW, levelY);
    ctx.quadraticCurveTo(tipX, levelY + bulge, tipX + shieldHalfW, levelY);
    ctx.stroke();

    // Electric white-hot core arc filament
    ctx.globalAlpha = 0.92;
    ctx.strokeStyle = bright;
    ctx.lineWidth = 1.6;
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.moveTo(tipX - shieldHalfW * 0.72, levelY);
    ctx.quadraticCurveTo(tipX, levelY + bulge * 0.88, tipX + shieldHalfW * 0.72, levelY);
    ctx.stroke();

    // Deflection contact hotspot orb + crisp electric ticks
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(tipX, levelY + bulge * 0.45, 2.8 + contact.intensity * 1.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // System 6A: Dynamic 3 Orbiting Core Micro-Electrons Around Live Candle Tip
  // --------------------------------------------------------------------------
  {
    const orbits: ReadonlyArray<{
      tilt: number;
      rx: number;
      ry: number;
      phaseOffset: number;
      color: string;
    }> = [
      {
        tilt: -0.52,
        rx: 15.5,
        ry: 6.4,
        phaseOffset: 0,
        color: isUpDay ? '#FF5C6C' : bear.bright,
      },
      {
        tilt: 0.52,
        rx: 15.5,
        ry: 6.4,
        phaseOffset: (Math.PI * 2) / 3,
        color: '#FFD166',
      },
      {
        tilt: 0.04,
        rx: 13.5,
        ry: 9.8,
        phaseOffset: (Math.PI * 4) / 3,
        color: isUpDay ? '#FFF3B0' : isChroma ? '#67E8F9' : '#34F5AE',
      },
    ];

    for (const orb of orbits) {
      const ang = state.electronPhase + orb.phaseOffset;
      const cosT = Math.cos(orb.tilt);
      const sinT = Math.sin(orb.tilt);

      const evalOrb = (a: number) => {
        const lx = Math.cos(a) * orb.rx;
        const ly = Math.sin(a) * orb.ry;
        return {
          x: tipX + lx * cosT - ly * sinT,
          y: tipY + lx * sinT + ly * cosT,
        };
      };

      const head = evalOrb(ang);
      const tail = evalOrb(ang - 1.05);

      ctx.save();
      const trailGrad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      trailGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      trailGrad.addColorStop(1, orb.color);
      ctx.strokeStyle = trailGrad;
      ctx.lineWidth = 1.65;
      ctx.lineCap = 'round';
      ctx.beginPath();
      const segs = 7;
      for (let s = 0; s <= segs; s++) {
        const pt = evalOrb(ang - 1.05 + (1.05 * s) / segs);
        if (s === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();

      // Bright luminous electron core dot
      ctx.fillStyle = '#FFFFFF';
      if (!isChroma) {
        ctx.shadowColor = orb.color;
        ctx.shadowBlur = 9;
      }
      ctx.beginPath();
      ctx.arc(head.x, head.y, 2.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // --------------------------------------------------------------------------
  // System 3: Live Golden Cross & Death Cross Rotating 4-Point Neon Starburst
  // --------------------------------------------------------------------------
  for (const cross of crossovers) {
    const cx = padLeft + (cross.visibleFloatIdx + 0.5) * stepX;
    const cy = priceToY(cross.price);
    if (cx < padLeft + 6 || cx > padLeft + plotW - 6 || cy < padTop + 8 || cy > padTop + priceH - 8) {
      continue;
    }

    const isGolden = cross.kind === 'GOLDEN';
    const primary = isGolden ? '#FFD166' : '#C084FC';
    const secondary = isGolden ? '#FF5C6C' : isChroma ? '#22D3EE' : '#34F5AE';
    const bright = isGolden ? '#FFFBEB' : '#F5F3FF';

    const burst = state.crossoverBursts.find((b) => b.key === cross.key);
    const burstP = burst ? clamp((now - burst.createdAt) / burst.durationMs, 0, 1) : null;
    const isFresh = burstP !== null && burstP < 1;

    ctx.save();

    // Expanding crossfire shock rings when freshly triggered (plus gentle ambient ring when settled)
    if (isFresh && burstP !== null) {
      for (let r = 0; r < 3; r++) {
        const local = burstP - r * 0.14;
        if (local <= 0 || local >= 0.85) continue;
        const rp = local / 0.85;
        const radius = 8 + (1 - Math.pow(1 - rp, 2.2)) * (36 + r * 14);
        ctx.save();
        ctx.globalAlpha = (1 - rp) * 0.92;
        ctx.strokeStyle = r === 1 ? secondary : primary;
        ctx.lineWidth = Math.max(1.2, 3.0 * (1 - rp));
        ctx.setLineDash(r % 2 === 0 ? [] : [5, 4]);
        if (!isChroma) {
          ctx.shadowColor = primary;
          ctx.shadowBlur = 12;
        }
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    } else {
      const idleP = ((now / 1400) + cross.candleIndex * 0.27) % 1;
      ctx.save();
      ctx.globalAlpha = (1 - idleP) * 0.45;
      ctx.strokeStyle = primary;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(cx, cy, 7 + idleP * 16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Rotating 4-point neon starburst reticle anchored right on exact crossover (cx, cy)
    const rot = (now / 1000) * (isGolden ? 1.85 : -1.95);
    const outerArm = isFresh ? 15 + Math.sin((burstP ?? 0) * Math.PI) * 7 : 10.5;
    const innerArm = outerArm * 0.3;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    if (!isChroma) {
      ctx.shadowColor = primary;
      ctx.shadowBlur = isFresh ? 16 : 9;
    }
    ctx.fillStyle = primary;
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const r = k % 2 === 0 ? outerArm : innerArm;
      const a = (k * Math.PI) / 4;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();

    // Inner bright crosshair core
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(0, 0, outerArm * 0.68, 0, Math.PI * 2);
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(0, 0, 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Crisp phone-legible crossover tag (`🔥 烈焰交汇!` / `⚡ 疾风交汇!` when fresh, `🔥 烈焰汇` / `⚡ 疾风汇` settled)
    const tagText = isFresh
      ? isGolden
        ? '🔥 烈焰交汇!'
        : '⚡ 疾风交汇!'
      : isGolden
        ? '🔥 烈焰汇'
        : '⚡ 疾风汇';
    ctx.font = isFresh
      ? '900 19px "PingFang SC", sans-serif'
      : '900 17.5px "PingFang SC", sans-serif';
    const tw = Math.ceil(ctx.measureText(tagText).width) + 20;
    const th = isFresh ? 31 : 29;
    const tx = clamp(cx - tw / 2, padLeft + 6, Math.max(padLeft + 6, safeRightX - tw));
    const ty = isGolden
      ? clamp(cy - outerArm - th - 5, padTop + 6, padTop + priceH - th - 6)
      : clamp(cy + outerArm + 5, padTop + 6, padTop + priceH - th - 6);

    ctx.globalAlpha = isFresh ? 0.98 : 0.9;
    drawRoundedRectPath(ctx, tx, ty, tw, th, 8);
    ctx.fillStyle = isGolden ? 'rgba(69, 26, 3, 0.96)' : 'rgba(46, 16, 101, 0.96)';
    ctx.fill();
    ctx.strokeStyle = primary;
    ctx.lineWidth = isFresh ? 2.0 : 1.5;
    ctx.stroke();

    ctx.fillStyle = bright;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tagText, tx + tw / 2, ty + th / 2 + 0.5, tw - 8);
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // System 2B: Giant Candle Sonic Boom Horizontal Mach Rings + Speed-Streaks
  // --------------------------------------------------------------------------
  const hasActiveWipeoutStorm = state.wipeoutStorms.some(
    (ws) => now - ws.createdAt >= 0 && now - ws.createdAt < ws.durationMs
  );
  for (const boom of state.sonicBooms) {
    const elapsed = now - boom.createdAt;
    const p = elapsed / boom.durationMs;
    if (p <= 0 || p >= 1) continue;

    const visIdx = boom.candleIndex - firstVisibleIndex;
    if (visIdx < -1 || visIdx > visible.length + 1) continue;
    const cx = padLeft + (visIdx + 0.5) * stepX;
    const midY = clamp(priceToY(boom.midPrice), padTop + 18, padTop + priceH - 18);
    const primary = boom.isBull ? '#FFD166' : bear.bright;
    const secondary = boom.isBull ? '#FF3B4E' : '#38BDF8';

    // 3 expanding horizontal elliptical Mach shockwave rings
    for (let r = 0; r < 3; r++) {
      const local = p - r * 0.12;
      if (local <= 0 || local >= 0.82) continue;
      const rp = local / 0.82;
      const eased = 1 - Math.pow(1 - rp, 2.3);
      const rx = 12 + eased * (88 + r * 24);
      const ry = 4.5 + eased * (18 + r * 6);
      const ringAlpha = (1 - rp) * 0.92;

      ctx.save();
      ctx.globalAlpha = ringAlpha;
      ctx.strokeStyle = r === 1 ? secondary : primary;
      ctx.lineWidth = Math.max(1.2, 3.6 * (1 - rp));
      if (!isChroma) {
        ctx.shadowColor = primary;
        ctx.shadowBlur = 12;
      }
      ctx.beginPath();
      ctx.ellipse(cx, midY, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // High-velocity vertical speed-streaks piercing along candle direction
    const streakFade = p < 0.14 ? p / 0.14 : Math.max(0, 1 - (p - 0.14) / 0.86);
    const dirSign = boom.isBull ? -1 : 1;
    ctx.save();
    for (const sk of boom.streaks) {
      const sx = cx + sk.offsetX;
      const travel = p * sk.speed * priceH * 0.85;
      const syHead = midY + dirSign * (travel - (sk.startNy - 0.5) * 70);
      const syTail = syHead - dirSign * sk.len;

      const sGrad = ctx.createLinearGradient(sx, syTail, sx, syHead);
      sGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      sGrad.addColorStop(0.6, sk.tone === 0 ? primary : secondary);
      sGrad.addColorStop(1, '#FFFFFF');

      ctx.globalAlpha = streakFade * 0.86;
      ctx.strokeStyle = sGrad;
      ctx.lineWidth = sk.width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(sx, syTail);
      ctx.lineTo(sx, syHead);
      ctx.stroke();
    }

    // Crisp phone-legible Sonic Boom callout pill (yields cleanly during WipeoutStormSpectacle to avoid pill stacking)
    if (!hasActiveWipeoutStorm) {
      const boomLabel = boom.isBull ? '🔥 上冲爆发!' : '⚡ 下压突袭!';
      ctx.font = '900 18px "PingFang SC", sans-serif';
      const bw = Math.ceil(ctx.measureText(boomLabel).width) + 22;
      const bh = 31;
      const bx = clamp(cx - bw / 2, padLeft + 6, Math.max(padLeft + 6, safeRightX - bw));
      const anchorY = boom.isBull
        ? priceToY(boom.highPrice) - bh - 12 - p * 8
        : priceToY(boom.lowPrice) + 12 + p * 8;
      const by = clamp(anchorY, padTop + 6, padTop + priceH - bh - 6);

      ctx.globalAlpha = streakFade;
      drawRoundedRectPath(ctx, bx, by, bw, bh, 8);
      ctx.fillStyle = boom.isBull ? 'rgba(92, 16, 29, 0.96)' : bear.deepFill;
      ctx.fill();
      ctx.strokeStyle = primary;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(boomLabel, bx + bw / 2, by + bh / 2 + 0.5);
    }
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // System 1B: Consecutive Streak Floating Peak Badge (`🔥 上冲3连击!` / `⚡ 下压5连压突袭!`)
  // --------------------------------------------------------------------------
  if (!hasActiveWipeoutStorm && streak && streak.endIdx < visible.length) {
    const isBull = streak.direction === 'BULL';
    const midIdx = (streak.startIdx + streak.endIdx) * 0.5;
    const centerX = padLeft + (midIdx + 0.5) * stepX;
    const bob = Math.sin(now / 260) * 3;
    const peakY = priceToY(streak.peakHigh);

    ctx.save();
    ctx.font = '900 18.5px "PingFang SC", sans-serif';
    const badgeW = Math.ceil(ctx.measureText(streak.badgeText).width) + 24;
    const badgeH = 33;
    const bx = clamp(centerX - badgeW / 2, padLeft + 8, Math.max(padLeft + 8, safeRightX - badgeW));
    const by = clamp(peakY - badgeH - 12 + bob, padTop + 8, padTop + priceH - badgeH - 8);

    const pulse = 0.7 + 0.3 * Math.sin(now / 170);
    if (!isChroma) {
      ctx.shadowColor = isBull ? '#FF3B4E' : bear.main;
      ctx.shadowBlur = 12 + pulse * 6;
    }
    drawRoundedRectPath(ctx, bx, by, badgeW, badgeH, 15);
    ctx.fillStyle = isBull ? 'rgba(110, 16, 32, 0.96)' : bear.deepFill;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = isBull ? '#FFD166' : bear.light;
    ctx.lineWidth = 1.9;
    ctx.stroke();

    ctx.fillStyle = isBull ? '#FFF7ED' : '#ECFEFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(streak.badgeText, bx + badgeW / 2, by + badgeH / 2 + 0.5);
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // System 4: Distinct Session New-High (炽金破顶) vs New-Low (极寒冰裂) Record Break
  // --------------------------------------------------------------------------
  for (const rb of state.recordBreaks) {
    const elapsed = now - rb.createdAt;
    const p = elapsed / rb.durationMs;
    if (p <= 0 || p >= 1) continue;

    const levelY = clamp(priceToY(rb.price), padTop + 14, padTop + priceH - 14);
    const isHigh = rb.kind === 'NEW_HIGH';
    const spec = getRecordBreakVisualSpec(rb.kind, isChroma);
    const rbSeed = rb.seed ?? (Math.round(rb.createdAt) & 0xfffff);
    const fadeIn = p < 0.08 ? p / 0.08 : 1;
    const fadeOut = p > 0.72 ? Math.max(0, (1 - p) / 0.28) : 1;
    const env = fadeIn * fadeOut;
    const sweepP = Math.min(1, p / 0.2);
    const anchorX =
      rb.anchorCandleIndex !== undefined && visible.length > 0
        ? clamp(
            padLeft + (rb.anchorCandleIndex - firstVisibleIndex + 0.5) * stepX,
            padLeft + 24,
            safeRightX
          )
        : clamp(tipX, padLeft + 24, safeRightX);

    ctx.save();
    if (isHigh) {
      // === NEW_HIGH (炽金破顶·冲破云霄) ===
      // 1. Shattering golden-crimson ceiling laser line with breaking ceiling fragments
      if (!isChroma) {
        const bandH = 20 * (1 - p * 0.42);
        const grad = ctx.createLinearGradient(0, levelY - bandH, 0, levelY + bandH);
        grad.addColorStop(0, 'rgba(255, 59, 78, 0)');
        grad.addColorStop(0.45, `rgba(255, 209, 102, ${0.48 * env})`);
        grad.addColorStop(0.55, `rgba(255, 59, 78, ${0.34 * env})`);
        grad.addColorStop(1, 'rgba(255, 59, 78, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(padLeft, levelY - bandH, plotW * sweepP, bandH * 2);
      }

      // Left & right blazing ceiling rails splitting open slightly at breakout point
      const breachHalf = p > 0.12 ? Math.min(34, (p - 0.12) * 85) : 0;
      const sweepEndX = padLeft + plotW * sweepP;
      ctx.globalAlpha = env * 0.98;
      ctx.strokeStyle = spec.primaryColor;
      ctx.lineWidth = 3.4;
      if (!isChroma) {
        ctx.shadowColor = '#FFD166';
        ctx.shadowBlur = 18;
      }
      ctx.beginPath();
      if (breachHalf > 4 && anchorX - breachHalf > padLeft + 8) {
        ctx.moveTo(padLeft, levelY);
        ctx.lineTo(Math.min(sweepEndX, anchorX - breachHalf), levelY);
        if (sweepEndX > anchorX + breachHalf) {
          ctx.moveTo(anchorX + breachHalf, levelY);
          ctx.lineTo(sweepEndX, levelY);
        }
      } else {
        ctx.moveTo(padLeft, levelY);
        ctx.lineTo(sweepEndX, levelY);
      }
      ctx.stroke();

      ctx.strokeStyle = spec.coreColor;
      ctx.lineWidth = 1.5;
      ctx.shadowBlur = 0;
      ctx.stroke();

      // Gliding specular flash orb racing along the ceiling laser
      const glintX = padLeft + ((elapsed / 620) % 1) * plotW;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(glintX, levelY, 3.8 * env, 0, Math.PI * 2);
      ctx.fill();

      // 2. 3 Expanding supersonic zenith elliptical halo rings surging UPWARD from breach point
      for (let r = 0; r < 3; r++) {
        const local = (p - r * 0.11) / 0.62;
        if (local <= 0 || local >= 1) continue;
        const eased = 1 - Math.pow(1 - local, 2.3);
        const rx = 14 + eased * (118 + r * 30);
        const ry = 4.5 + eased * (22 + r * 6);
        const ringY = clamp(levelY - eased * (32 + r * 22), padTop + 8, padTop + priceH - 8);
        ctx.save();
        ctx.globalAlpha = (1 - local) * 0.94 * env;
        ctx.strokeStyle = r === 1 ? spec.secondaryColor : spec.primaryColor;
        ctx.lineWidth = Math.max(1.3, (4.0 - r * 0.6) * (1 - local * 0.6));
        if (!isChroma) {
          ctx.shadowColor = '#FFD166';
          ctx.shadowBlur = 14;
        }
        ctx.beginPath();
        ctx.ellipse(anchorX, ringY, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // 3. Dual soaring golden/crimson firework starburst blooms above the shattered ceiling
      const fwSpots: ReadonlyArray<{ ox: number; oy: number; delay: number; maxR: number }> = [
        { ox: -54, oy: -48, delay: 0.08, maxR: 46 },
        { ox: 46, oy: -64, delay: 0.22, maxR: 52 },
      ];
      for (let f = 0; f < fwSpots.length; f++) {
        const fw = fwSpots[f];
        const fl = (p - fw.delay) / 0.56;
        if (fl <= 0 || fl >= 1) continue;
        const bloom = 1 - Math.pow(1 - Math.min(1, fl * 1.4), 2.4);
        const fAlpha = (fl > 0.55 ? (1 - fl) / 0.45 : 1) * env;
        const fx = clamp(anchorX + fw.ox, padLeft + 26, safeRightX - 18);
        const fy = clamp(levelY + fw.oy - fl * 16, padTop + 20, padTop + priceH - 20);
        const rayCount = 12;
        ctx.save();
        for (let k = 0; k < rayCount; k++) {
          const ang = (k / rayCount) * Math.PI * 2 + f * 0.4;
          const rHead = bloom * fw.maxR * (k % 2 === 0 ? 1 : 0.7);
          const rTail = Math.max(0, rHead - fw.maxR * 0.42);
          ctx.globalAlpha = fAlpha * 0.92;
          ctx.strokeStyle = k % 3 === 0 ? '#FFFBEB' : k % 2 === 0 ? '#FFD166' : '#FF3B4E';
          ctx.lineWidth = k % 2 === 0 ? 2.4 : 1.6;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(fx + Math.cos(ang) * rTail, fy + Math.sin(ang) * rTail);
          ctx.lineTo(fx + Math.cos(ang) * rHead, fy + Math.sin(ang) * rHead);
          ctx.stroke();

          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(fx + Math.cos(ang) * rHead, fy + Math.sin(ang) * rHead, 1.8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // 4. Floating Golden Vector Crown + Starburst Emblem rising cleanly above breach point
      const crownLift = Math.sin(Math.min(1, p * 1.6) * Math.PI * 0.5) * 18 + Math.sin(now / 160) * 2.5;
      const crownX = anchorX;
      const crownY = clamp(levelY - 26 - crownLift, padTop + 22, padTop + priceH - 22);
      ctx.save();
      ctx.translate(crownX, crownY);
      ctx.globalAlpha = env;
      if (!isChroma) {
        ctx.shadowColor = '#FFD166';
        ctx.shadowBlur = 14;
      }
      ctx.fillStyle = '#FFD166';
      ctx.strokeStyle = '#FFFBEB';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-13, 6);
      ctx.lineTo(-15, -6);
      ctx.lineTo(-6, 0);
      ctx.lineTo(0, -11);
      ctx.lineTo(6, 0);
      ctx.lineTo(15, -6);
      ctx.lineTo(13, 6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else {
      // === NEW_LOW (极寒冰裂·深渊碎底) ===
      // 1. Frozen floor sheet cracking horizontally with jagged crystalline fracture line
      const col = spec.primaryColor;
      const glow = spec.secondaryColor;
      const segs = 24;
      const reachW = plotW * sweepP;

      ctx.globalAlpha = env * 0.96;
      ctx.strokeStyle = col;
      ctx.lineWidth = 3.4;
      ctx.lineJoin = 'round';
      if (!isChroma) {
        ctx.shadowColor = glow;
        ctx.shadowBlur = 16;
      }
      ctx.beginPath();
      for (let s = 0; s <= segs; s++) {
        const frac = s / segs;
        const fx = padLeft + frac * reachW;
        const jag =
          s === 0 || s === segs
            ? 0
            : (s % 2 === 0 ? 1 : -1) *
              (5.2 + Math.sin(s * 2.3 + rbSeed) * 3.8) *
              (1 - p * 0.35);
        if (s === 0) ctx.moveTo(fx, levelY + jag);
        else ctx.lineTo(fx, levelY + jag);
      }
      ctx.stroke();

      // Razor glacial-white core fracture
      ctx.strokeStyle = spec.coreColor;
      ctx.lineWidth = 1.4;
      ctx.shadowBlur = 0;
      ctx.stroke();

      // 2. 5 Branching jagged glacial lightning fissures spider-cracking DOWNWARD into abyss
      const fissureCount = 5;
      const fissureGrow = clamp(p / 0.28, 0, 1);
      ctx.save();
      for (let f = 0; f < fissureCount; f++) {
        const spreadFrac = (f / (fissureCount - 1) - 0.5) * 1.45;
        const ang = Math.PI * 0.5 + spreadFrac;
        const maxLen = (72 + seededUnit(rbSeed, f * 7 + 1) * 78) * fissureGrow;
        const steps = 4;

        ctx.globalAlpha = env * (f === 2 ? 0.96 : 0.82);
        ctx.strokeStyle = f % 2 === 0 ? glow : col;
        ctx.lineWidth = f === 2 ? 2.8 : 2.0;
        ctx.lineCap = 'round';
        if (!isChroma) {
          ctx.shadowColor = glow;
          ctx.shadowBlur = 10;
        }
        ctx.beginPath();
        let curX = anchorX + (f - 2) * 14;
        let curY = levelY;
        ctx.moveTo(curX, curY);
        for (let st = 1; st <= steps; st++) {
          const frac = st / steps;
          const jit = (seededUnit(rbSeed + f * 19, st) - 0.5) * 18;
          curX = anchorX + (f - 2) * 14 + Math.cos(ang) * maxLen * frac + jit;
          curY = clamp(levelY + Math.sin(ang) * maxLen * frac, padTop + 6, padTop + priceH - 4);
          ctx.lineTo(curX, curY);
        }
        ctx.stroke();

        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 0.95;
        ctx.stroke();
      }
      ctx.restore();

      // 3. 12 Descending abyssal frost shards splintering directly off the cracked floor & tumbling downward
      const shardCount = 12;
      ctx.save();
      for (let sh = 0; sh < shardCount; sh++) {
        const u1 = seededUnit(rbSeed + 101, sh * 5 + 1);
        const u2 = seededUnit(rbSeed + 101, sh * 5 + 2);
        const u3 = seededUnit(rbSeed + 101, sh * 5 + 3);
        const u4 = seededUnit(rbSeed + 101, sh * 5 + 4);
        const shX = clamp(
          anchorX + (u1 - 0.5) * Math.min(plotW * 0.72, 260) + (u2 - 0.5) * 58 * p,
          padLeft + 10,
          padLeft + plotW - 10
        );
        const fallDist = (28 + u3 * 135) * (p * p * 1.15 + p * 0.45);
        const shY = levelY + 4 + fallDist;
        if (shY > padTop + priceH - 4) continue;
        const rot = u4 * Math.PI * 2 + p * (u2 < 0.5 ? -5.5 : 5.5);
        const sz = 5.5 + (sh % 3) * 2.8;

        ctx.save();
        ctx.translate(shX, shY);
        ctx.rotate(rot);
        ctx.globalAlpha = env * (1 - p * 0.35);
        ctx.fillStyle = sh % 3 === 0 ? '#E0F2FE' : sh % 2 === 0 ? glow : col;
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(0, -sz);
        ctx.lineTo(sz * 0.65, -sz * 0.15);
        ctx.lineTo(sz * 0.25, sz);
        ctx.lineTo(-sz * 0.6, sz * 0.3);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();

      // 4. 3 Downward cold-pressure shockwave rings plunging below the shattered floor
      for (let r = 0; r < 3; r++) {
        const local = (p - r * 0.12) / 0.62;
        if (local <= 0 || local >= 1) continue;
        const eased = 1 - Math.pow(1 - local, 2.1);
        const rx = 14 + eased * (112 + r * 28);
        const ry = 4.5 + eased * (20 + r * 6);
        const ringY = clamp(levelY + eased * (30 + r * 22), padTop + 8, padTop + priceH - 8);
        ctx.save();
        ctx.globalAlpha = (1 - local) * 0.92 * env;
        ctx.strokeStyle = r === 1 ? col : glow;
        ctx.lineWidth = Math.max(1.3, (3.8 - r * 0.6) * (1 - local * 0.55));
        ctx.setLineDash(r === 2 ? [8, 5] : []);
        if (!isChroma) {
          ctx.shadowColor = glow;
          ctx.shadowBlur = 12;
        }
        ctx.beginPath();
        ctx.ellipse(anchorX, ringY, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 5. Crisp Phone-Legible Record Break Pill Badge (`👑 刷新最高点!` / `⚡ 刷新最低点!`)
    if (!hasActiveWipeoutStorm) {
      const popScale =
        p < 0.09 ? 1.26 - (p / 0.09) * 0.28 : p < 0.16 ? 0.98 + ((p - 0.09) / 0.07) * 0.02 : 1;
      ctx.font = '900 20px "PingFang SC", "Inter", sans-serif';
      const bw = Math.ceil(ctx.measureText(rb.label).width) + 30;
      const bh = 38;
      const bx = clamp(anchorX - bw * 0.55, padLeft + 10, Math.max(padLeft + 10, safeRightX - bw));
      const by = isHigh
        ? clamp(levelY - bh - 14, padTop + 8, padTop + priceH - bh - 8)
        : clamp(levelY + 14, padTop + 8, padTop + priceH - bh - 8);
      const bcx = bx + bw * 0.5;
      const bcy = by + bh * 0.5;

      ctx.save();
      ctx.globalAlpha = env;
      ctx.translate(bcx, bcy);
      ctx.scale(popScale, popScale);
      ctx.translate(-bcx, -bcy);

      if (!isChroma) {
        ctx.shadowColor = isHigh ? '#FFD166' : spec.secondaryColor;
        ctx.shadowBlur = 16;
      }
      drawRoundedRectPath(ctx, bx, by, bw, bh, 11);
      ctx.fillStyle = spec.badgeFill;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = spec.badgeBorder;
      ctx.lineWidth = 2.2;
      ctx.stroke();

      // Contrasting inner trim: golden-crimson inner rail for NEW_HIGH vs jagged frost cracks for NEW_LOW
      if (isHigh) {
        drawRoundedRectPath(ctx, bx + 3, by + 3, bw - 6, bh - 6, 8);
        ctx.strokeStyle = '#FF5C6C';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#E0F2FE';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(bx + bw - 22, by - 2);
        ctx.lineTo(bx + bw - 14, by + 9);
        ctx.lineTo(bx + bw - 19, by + 15);
        ctx.moveTo(bx + 18, by + bh + 2);
        ctx.lineTo(bx + 12, by + bh - 8);
        ctx.stroke();
      }

      ctx.fillStyle = isHigh ? '#FEF08A' : '#E0F2FE';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(rb.label, bcx, bcy + 0.5, bw - 16);
      ctx.restore();
    }
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // System 7A Foreground: Direct 7-Tier Gift K-Line Spectacles (`MICRO` -> `LEGENDARY`)
  // --------------------------------------------------------------------------
  const fireworkPalettes: ReadonlyArray<[string, string, string]> = [
    ['#FFD166', '#FFF3B0', '#FF5C6C'],
    ['#FFFBEB', '#FFD166', '#C084FC'],
    ['#FFD166', isChroma ? '#22D3EE' : '#34F5AE', '#FFF3B0'],
    ['#FB7185', '#FFD166', '#FFFBEB'],
  ];

  const drawGiftFireworks = (fireworks: readonly GiftFireworkBurst[], elapsed: number) => {
    for (const fw of fireworks) {
      const local = elapsed - fw.delayMs;
      if (local <= 0 || local >= fw.durationMs) continue;
      const fp = local / fw.durationMs;
      const bloom = 1 - Math.pow(1 - Math.min(1, fp * 1.45), 2.5);
      const fade = fp > 0.55 ? Math.max(0, (1 - fp) / 0.45) : 1;
      const fx = padLeft + fw.nx * plotW;
      const fy = padTop + fw.ny * priceH;
      const pal = fireworkPalettes[fw.paletteIndex % fireworkPalettes.length];

      ctx.save();
      if (fp < 0.45) {
        const rp = fp / 0.45;
        ctx.globalAlpha = (1 - rp) * 0.85;
        ctx.strokeStyle = pal[0];
        ctx.lineWidth = 2.4 * (1 - rp);
        ctx.beginPath();
        ctx.arc(fx, fy, 6 + rp * fw.maxRadius * 0.72, 0, Math.PI * 2);
        ctx.stroke();
      }

      for (let k = 0; k < fw.rayCount; k++) {
        const ang = (k / fw.rayCount) * Math.PI * 2 + fw.paletteIndex * 0.35;
        const rHead = bloom * fw.maxRadius * (k % 2 === 0 ? 1 : 0.74);
        const rTail = Math.max(0, rHead - fw.maxRadius * 0.34);
        const droop = fp * fp * 18;
        const hx = fx + Math.cos(ang) * rHead;
        const hy = fy + Math.sin(ang) * rHead + droop;
        const tx = fx + Math.cos(ang) * rTail;
        const ty = fy + Math.sin(ang) * rTail + droop * 0.55;

        const col = pal[k % pal.length];
        const g = ctx.createLinearGradient(tx, ty, hx, hy);
        g.addColorStop(0, 'rgba(255, 255, 255, 0)');
        g.addColorStop(1, col);

        const twinkle = 0.65 + 0.35 * Math.sin(now / 70 + k * 2.1);
        ctx.globalAlpha = fade * twinkle * 0.92;
        ctx.strokeStyle = g;
        ctx.lineWidth = k % 2 === 0 ? 2.3 : 1.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(hx, hy);
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(hx, hy, k % 2 === 0 ? 2.1 : 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  };

  for (const gs of state.giftSpectacles) {
    const elapsed = now - gs.createdAt;
    const p = elapsed / gs.durationMs;
    if (p <= 0 || p >= 1) continue;
    const env = p < 0.08 ? p / 0.08 : p > 0.78 ? Math.max(0, (1 - p) / 0.22) : 1;
    const campCol = gs.isBull ? '#FF3B4E' : bear.bright;
    const campLight = gs.isBull ? '#FF8A95' : bear.light;
    const dirSign = gs.isBull ? -1 : 1;

    if (gs.tier === 'MICRO') {
      // T1 MICRO (2倍, 1.2s): Crisp sparkling micro-ring burst + glowing directional micro-chevron at live candle tip
      const eased = 1 - Math.pow(1 - p, 2.2);
      const ringR = 8 + eased * 38;
      ctx.save();

      // Primary expanding micro-ring
      ctx.globalAlpha = (1 - p) * 0.92;
      ctx.strokeStyle = campCol;
      ctx.lineWidth = Math.max(1.2, 3.0 * (1 - p));
      if (!isChroma) {
        ctx.shadowColor = campCol;
        ctx.shadowBlur = 10;
      }
      ctx.beginPath();
      ctx.arc(tipX, tipY, ringR, 0, Math.PI * 2);
      ctx.stroke();

      // Crisp inner golden twinkle ring
      if (p < 0.72) {
        const ip = p / 0.72;
        ctx.globalAlpha = (1 - ip) * 0.85;
        ctx.strokeStyle = '#FFD166';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(tipX, tipY, 5 + ip * 22, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 6 sparkling radial micro-glints
      ctx.shadowBlur = 0;
      for (let k = 0; k < 6; k++) {
        const ang = (k / 6) * Math.PI * 2 + gs.seed * 0.1 + p * 0.8;
        const dist = 10 + eased * 34;
        const sx = tipX + Math.cos(ang) * dist;
        const sy = tipY + Math.sin(ang) * dist;
        ctx.globalAlpha = (1 - p) * 0.92;
        ctx.fillStyle = k % 2 === 0 ? '#FFFFFF' : '#FFD166';
        ctx.beginPath();
        ctx.arc(sx, sy, 2.0 * (1 - p * 0.45), 0, Math.PI * 2);
        ctx.fill();
      }

      // Upward / downward glowing micro-chevron lifting directly off live candle tip
      const chevY = tipY + dirSign * (13 + eased * 24);
      const chevW = 9;
      const chevH = 6.5;
      ctx.globalAlpha = env * 0.96;
      ctx.strokeStyle = '#FFFFFF';
      ctx.fillStyle = campCol;
      ctx.lineWidth = 1.6;
      if (!isChroma) {
        ctx.shadowColor = campCol;
        ctx.shadowBlur = 10;
      }
      ctx.beginPath();
      ctx.moveTo(tipX, chevY + dirSign * chevH);
      ctx.lineTo(tipX + chevW, chevY - dirSign * chevH * 0.65);
      ctx.lineTo(tipX, chevY - dirSign * chevH * 0.1);
      ctx.lineTo(tipX - chevW, chevY - dirSign * chevH * 0.65);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (gs.tier === 'SMALL') {
      // T2 SMALL (5倍, 1.6s): Bright directional neon laser-lance slicing into candle tip + double impact ripple
      const lanceP = clamp(p / 0.48, 0, 1);
      const lanceHead = 1 - Math.pow(1 - lanceP, 2.4);
      const lanceTail = Math.max(0, lanceHead - 0.58);
      const sx = clamp(tipX - plotW * 0.34, padLeft + 8, tipX - 48);
      const sy = clamp(tipY - dirSign * 110, padTop + 10, padTop + priceH - 10);
      const hx = sx + (tipX - sx) * lanceHead;
      const hy = sy + (tipY - sy) * lanceHead;
      const tx = sx + (tipX - sx) * lanceTail;
      const ty = sy + (tipY - sy) * lanceTail;

      ctx.save();
      if (p < 0.68) {
        const lanceAlpha = p < 0.42 ? 1 : Math.max(0, 1 - (p - 0.42) / 0.26);
        const lGrad = ctx.createLinearGradient(tx, ty, hx, hy);
        lGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
        lGrad.addColorStop(0.55, campCol);
        lGrad.addColorStop(0.88, '#FFD166');
        lGrad.addColorStop(1, '#FFFFFF');

        ctx.globalAlpha = lanceAlpha * 0.88;
        ctx.strokeStyle = lGrad;
        ctx.lineWidth = 6.5;
        ctx.lineCap = 'round';
        if (!isChroma) {
          ctx.shadowColor = campCol;
          ctx.shadowBlur = 14;
        }
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(hx, hy);
        ctx.stroke();

        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(tx + (hx - tx) * 0.35, ty + (hy - ty) * 0.35);
        ctx.lineTo(hx, hy);
        ctx.stroke();

        // Glowing lance tip orb
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(hx, hy, 4.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Double staggered impact ripples radiating out from live candle tip
      for (let r = 0; r < 2; r++) {
        const local = p - (0.18 + r * 0.16);
        if (local <= 0 || local >= 0.66) continue;
        const rp = local / 0.66;
        const eased = 1 - Math.pow(1 - rp, 2.2);
        const rad = 10 + eased * (56 + r * 26);
        ctx.globalAlpha = (1 - rp) * 0.92;
        ctx.strokeStyle = r === 0 ? campCol : '#FFD166';
        ctx.lineWidth = Math.max(1.3, 3.4 * (1 - rp));
        if (!isChroma) {
          ctx.shadowColor = r === 0 ? campCol : '#FFD166';
          ctx.shadowBlur = 12;
        }
        ctx.beginPath();
        ctx.arc(tipX, tipY, rad, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 8 crisp directional impact sparks around tip
      if (p > 0.16 && p < 0.78) {
        const sp = (p - 0.16) / 0.62;
        ctx.shadowBlur = 0;
        ctx.globalAlpha = (1 - sp) * 0.9;
        for (let k = 0; k < 8; k++) {
          const ang = (k / 8) * Math.PI * 2 + sp * 0.35;
          const r0 = 10 + sp * 18;
          const r1 = 22 + sp * 46;
          ctx.strokeStyle = k % 2 === 0 ? '#FFD166' : campLight;
          ctx.lineWidth = 1.9;
          ctx.beginPath();
          ctx.moveTo(tipX + Math.cos(ang) * r0, tipY + Math.sin(ang) * r0);
          ctx.lineTo(tipX + Math.cos(ang) * r1, tipY + Math.sin(ang) * r1);
          ctx.stroke();
        }
      }
      ctx.restore();
    } else if (gs.tier === 'MEDIUM') {
      // T3 MEDIUM (10倍, 2.2s): Twin plasma trail + pulsing candle spotlight ring + directional charge arrows
      const maxR = Math.min(plotW, priceH) * 0.34;
      const curR = maxR * Math.pow(1 - p, 1.35) + 8;
      const turns = 3.2;

      ctx.save();
      for (let strand = 0; strand < 2; strand++) {
        const strandCol = strand === 0 ? '#FFD166' : campCol;
        const baseOff = strand * Math.PI;
        ctx.globalAlpha = env * 0.92;
        ctx.strokeStyle = strandCol;
        ctx.lineWidth = 2.8;
        ctx.lineCap = 'round';
        if (!isChroma) {
          ctx.shadowColor = strandCol;
          ctx.shadowBlur = 12;
        }
        ctx.beginPath();
        const segs = 28;
        for (let s = 0; s <= segs; s++) {
          const frac = s / segs;
          const a = baseOff + p * 9.5 + frac * Math.PI * 2 * turns;
          const r = curR * (0.28 + frac * 0.72);
          const x = tipX + Math.cos(a) * r;
          const y = tipY + Math.sin(a) * r * 0.68;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        const headA = baseOff + p * 9.5;
        const hx = tipX + Math.cos(headA) * curR * 0.28;
        const hy = tipY + Math.sin(headA) * curR * 0.28 * 0.68;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(hx, hy, 3.8, 0, Math.PI * 2);
        ctx.fill();
      }

      // 3 stacked pulsing directional charge arrows streaming along the candle axis
      for (let a = 0; a < 3; a++) {
        const cycle = (p * 2.2 + a * 0.33) % 1;
        const ay = tipY + dirSign * (14 + cycle * 48);
        const arrowAlpha = env * Math.sin(cycle * Math.PI) * 0.95;
        ctx.globalAlpha = arrowAlpha;
        ctx.strokeStyle = a === 0 ? '#FFD166' : campLight;
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(tipX - 11, ay - dirSign * 6);
        ctx.lineTo(tipX, ay + dirSign * 5);
        ctx.lineTo(tipX + 11, ay - dirSign * 6);
        ctx.stroke();
      }
      ctx.restore();
    } else if (gs.tier === 'LARGE') {
      // T4 LARGE (20倍, 2.7s): High-speed neon drift-streak across chart + expanding gold shockwave rings + thrust rays
      const headT = clamp(p / 0.68, 0, 1.08);
      const tailT = Math.max(0, headT - 0.56);
      const sx = padLeft - 24;
      const ex = padLeft + plotW + 28;
      const sy = gs.isBull ? padTop + priceH * 0.68 : padTop + priceH * 0.34;
      const ey = gs.isBull ? padTop + priceH * 0.44 : padTop + priceH * 0.58;
      const hx = sx + (ex - sx) * headT;
      const hy = sy + (ey - sy) * headT;
      const tx = sx + (ex - sx) * tailT;
      const ty = sy + (ey - sy) * tailT;
      const driftAngle = Math.atan2(ey - sy, ex - sx);

      ctx.save();
      // Twin high-speed neon drift-streak tire/plasma ribbons across the chart
      for (const offset of [-7, 7]) {
        const dGrad = ctx.createLinearGradient(tx, ty + offset, hx, hy + offset);
        dGrad.addColorStop(0, 'rgba(255, 209, 102, 0)');
        dGrad.addColorStop(0.55, offset < 0 ? campCol : '#FFD166');
        dGrad.addColorStop(1, '#FFFFFF');
        ctx.globalAlpha = env * 0.88;
        ctx.strokeStyle = dGrad;
        ctx.lineWidth = offset < 0 ? 5.5 : 4.2;
        ctx.lineCap = 'round';
        if (!isChroma) {
          ctx.shadowColor = offset < 0 ? campCol : '#FFD166';
          ctx.shadowBlur = 14;
        }
        ctx.beginPath();
        ctx.moveTo(tx, ty + offset);
        ctx.lineTo(hx, hy + offset);
        ctx.stroke();
      }

      // Sleek speed-car glowing nose wedge + twin headlight flare beams
      if (headT <= 1.03) {
        ctx.save();
        ctx.translate(hx, hy);
        ctx.rotate(driftAngle);
        ctx.globalAlpha = env;
        const beamGrad = ctx.createLinearGradient(10, 0, 68, 0);
        beamGrad.addColorStop(0, 'rgba(255, 243, 176, 0.72)');
        beamGrad.addColorStop(1, 'rgba(255, 209, 102, 0)');
        ctx.fillStyle = beamGrad;
        ctx.beginPath();
        ctx.moveTo(10, -5);
        ctx.lineTo(68, -22);
        ctx.lineTo(68, 22);
        ctx.lineTo(10, 5);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#FFFFFF';
        if (!isChroma) {
          ctx.shadowColor = '#FFD166';
          ctx.shadowBlur = 16;
        }
        ctx.beginPath();
        ctx.moveTo(18, 0);
        ctx.lineTo(-10, -9);
        ctx.lineTo(-5, 0);
        ctx.lineTo(-10, 9);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Expanding gold shockwave rings + 10 radial thrust sunburst rays from live candle tip
      for (let r = 0; r < 3; r++) {
        const local = p - r * 0.14;
        if (local <= 0 || local >= 0.8) continue;
        const rp = local / 0.8;
        const eased = 1 - Math.pow(1 - rp, 2.3);
        const radius = 14 + eased * (112 + r * 26);
        ctx.globalAlpha = (1 - rp) * 0.92;
        ctx.strokeStyle = r === 1 ? campCol : '#FFD166';
        ctx.lineWidth = Math.max(1.4, 4.4 * (1 - rp));
        ctx.setLineDash(r === 2 ? [10, 6] : []);
        if (!isChroma) {
          ctx.shadowColor = r === 1 ? campCol : '#FFD166';
          ctx.shadowBlur = 16;
        }
        ctx.beginPath();
        ctx.arc(tipX, tipY, radius, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (p < 0.65) {
        const rayP = p / 0.65;
        ctx.setLineDash([]);
        ctx.shadowBlur = 0;
        ctx.globalAlpha = (1 - rayP) * 0.88;
        for (let k = 0; k < 10; k++) {
          const ang = (k / 10) * Math.PI * 2 + rayP * 0.55;
          const r0 = 12 + rayP * 24;
          const r1 = 40 + rayP * (k % 2 === 0 ? 105 : 74);
          ctx.strokeStyle = k % 2 === 0 ? '#FFD166' : campCol;
          ctx.lineWidth = k % 2 === 0 ? 2.8 : 1.9;
          ctx.beginPath();
          ctx.moveTo(tipX + Math.cos(ang) * r0, tipY + Math.sin(ang) * r0);
          ctx.lineTo(tipX + Math.cos(ang) * r1, tipY + Math.sin(ang) * r1);
          ctx.stroke();
        }
      }
      ctx.restore();
    } else if (gs.tier === 'WHALE') {
      // T5 WHALE (50倍, 3.4s): Vertical plasma rocket-ignition flame plume + shockwave rings + embers
      const headT = clamp(p / 0.76, 0, 1.08);
      const tailT = Math.max(0, headT - 0.58);
      const rocketX = clamp(tipX - 24, padLeft + plotW * 0.24, padLeft + plotW * 0.78);
      const sy = gs.isBull ? padTop + priceH + 14 : padTop - 14;
      const ey = gs.isBull ? padTop - 20 : padTop + priceH + 20;
      const hy = sy + (ey - sy) * headT;
      const ty = sy + (ey - sy) * tailT;

      ctx.save();
      // Multi-layer vertical plasma flame plume
      const plumeGrad = ctx.createLinearGradient(rocketX, ty, rocketX, hy);
      plumeGrad.addColorStop(0, 'rgba(255, 59, 78, 0)');
      plumeGrad.addColorStop(0.45, gs.isBull ? 'rgba(255, 59, 78, 0.82)' : `rgba(${bear.rgb}, 0.82)`);
      plumeGrad.addColorStop(0.84, 'rgba(255, 209, 102, 0.96)');
      plumeGrad.addColorStop(1, '#FFFFFF');

      ctx.globalAlpha = env * 0.82;
      ctx.strokeStyle = plumeGrad;
      ctx.lineWidth = 18;
      ctx.lineCap = 'round';
      if (!isChroma) {
        ctx.shadowColor = '#FFD166';
        ctx.shadowBlur = 20;
      }
      ctx.beginPath();
      ctx.moveTo(rocketX, ty);
      ctx.lineTo(rocketX, hy);
      ctx.stroke();

      // White-hot inner thruster filament
      ctx.globalAlpha = env;
      ctx.strokeStyle = '#FFFBEB';
      ctx.lineWidth = 4.6;
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.moveTo(rocketX, ty + (hy - ty) * 0.28);
      ctx.lineTo(rocketX, hy);
      ctx.stroke();

      // Sleek vertical rocket silhouette + Mach shock chevron
      if (headT <= 1.03) {
        const noseDir = gs.isBull ? -1 : 1;
        ctx.save();
        ctx.translate(rocketX, hy);
        ctx.fillStyle = '#FFFFFF';
        if (!isChroma) {
          ctx.shadowColor = '#FFD166';
          ctx.shadowBlur = 18;
        }
        ctx.beginPath();
        ctx.moveTo(0, noseDir * 18);
        ctx.lineTo(-9, -noseDir * 10);
        ctx.lineTo(0, -noseDir * 4);
        ctx.lineTo(9, -noseDir * 10);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = '#FFD166';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(-16, -noseDir * 4);
        ctx.lineTo(0, noseDir * 20);
        ctx.lineTo(16, -noseDir * 4);
        ctx.stroke();
        ctx.restore();
      }

      // 3 expanding horizontal elliptical rocket-ignition shockwave rings
      const launchY = gs.isBull ? padTop + priceH - 22 : padTop + 22;
      for (let r = 0; r < 3; r++) {
        const local = p - r * 0.14;
        if (local <= 0 || local >= 0.78) continue;
        const rp = local / 0.78;
        const eased = 1 - Math.pow(1 - rp, 2.2);
        const rx = 16 + eased * (126 + r * 32);
        const ry = 5 + eased * (22 + r * 7);
        const ringY = r === 1 ? tipY : launchY;
        const ringX = r === 1 ? tipX : rocketX;

        ctx.globalAlpha = (1 - rp) * 0.92;
        ctx.strokeStyle = r === 1 ? campCol : '#FFD166';
        ctx.lineWidth = Math.max(1.4, 3.8 * (1 - rp));
        if (!isChroma) {
          ctx.shadowColor = r === 1 ? campCol : '#FFD166';
          ctx.shadowBlur = 14;
        }
        ctx.beginPath();
        ctx.ellipse(ringX, ringY, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    } else if (gs.tier === 'EPIC') {
      // T6 EPIC (100倍, 3.8s): Gliding golden airship + sky-sweeping light-beams + dual firework bursts
      const headT = clamp(p / 0.8, 0, 1.06);
      const tailT = Math.max(0, headT - 0.52);
      const shipX = padLeft - 26 + (plotW + 52) * headT;
      const shipY = padTop + priceH * 0.2 + Math.sin(headT * Math.PI * 2) * 8;
      const tailX = padLeft - 26 + (plotW + 52) * tailT;

      ctx.save();
      // Twin golden airship plasma contrails
      for (const dy of [-5, 5]) {
        const cGrad = ctx.createLinearGradient(tailX, shipY + dy, shipX - 18, shipY + dy);
        cGrad.addColorStop(0, 'rgba(255, 209, 102, 0)');
        cGrad.addColorStop(0.55, dy < 0 ? 'rgba(255, 209, 102, 0.85)' : campCol);
        cGrad.addColorStop(1, '#FFFBEB');
        ctx.globalAlpha = env * 0.85;
        ctx.strokeStyle = cGrad;
        ctx.lineWidth = dy < 0 ? 4.4 : 3.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tailX, shipY + dy);
        ctx.lineTo(shipX - 18, shipY + dy);
        ctx.stroke();
      }

      // Luminous golden airship hull + gondola
      if (headT <= 1.04) {
        ctx.save();
        ctx.translate(shipX, shipY);
        ctx.globalAlpha = env;
        if (!isChroma) {
          ctx.shadowColor = '#FFD166';
          ctx.shadowBlur = 18;
        }
        const hullGrad = ctx.createLinearGradient(-22, -11, 22, 11);
        hullGrad.addColorStop(0, '#F59E0B');
        hullGrad.addColorStop(0.5, '#FEF08A');
        hullGrad.addColorStop(1, '#FFFFFF');
        ctx.fillStyle = hullGrad;
        ctx.beginPath();
        ctx.ellipse(0, 0, 24, 10.5, 0, 0, Math.PI * 2);
        ctx.fill();

        // Airship racing stripe & gondola
        ctx.shadowBlur = 0;
        ctx.strokeStyle = campCol;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(-20, 0);
        ctx.lineTo(20, 0);
        ctx.stroke();

        ctx.fillStyle = '#FFD166';
        ctx.fillRect(-7, 10, 14, 4.5);
        ctx.restore();
      }
      ctx.restore();

      // Dual staggered golden firework bursts
      drawGiftFireworks(gs.fireworks, elapsed);
    } else if (gs.tier === 'LEGENDARY') {
      // T7 LEGENDARY (MAX, 4.8s): Golden meteor shower + 4 staggered prismatic fireworks
      const meteorCount = 7;
      ctx.save();
      for (let m = 0; m < meteorCount; m++) {
        const delay = m * 0.085;
        const mLocal = (p - delay) / 0.44;
        if (mLocal <= 0 || mLocal >= 1) continue;
        const mp = clamp(mLocal, 0, 1);
        const startX = padLeft + plotW * (0.28 + seededUnit(gs.seed, m * 5 + 1) * 0.78);
        const startY = padTop - 16;
        const dx = -(plotW * (0.36 + seededUnit(gs.seed, m * 5 + 2) * 0.24));
        const dy = priceH * (0.78 + seededUnit(gs.seed, m * 5 + 3) * 0.28);
        const hx = startX + dx * mp;
        const hy = startY + dy * mp;
        const tFrac = Math.max(0, mp - 0.32);
        const tx = startX + dx * tFrac;
        const ty = startY + dy * tFrac;
        const mAlpha = mp < 0.12 ? mp / 0.12 : mp > 0.72 ? Math.max(0, (1 - mp) / 0.28) : 1;

        const mGrad = ctx.createLinearGradient(tx, ty, hx, hy);
        mGrad.addColorStop(0, 'rgba(255, 209, 102, 0)');
        mGrad.addColorStop(0.55, m % 2 === 0 ? '#FFD166' : campCol);
        mGrad.addColorStop(1, '#FFFFFF');

        ctx.globalAlpha = mAlpha * 0.92;
        ctx.strokeStyle = mGrad;
        ctx.lineWidth = m % 2 === 0 ? 4.2 : 3.0;
        ctx.lineCap = 'round';
        if (!isChroma) {
          ctx.shadowColor = '#FFD166';
          ctx.shadowBlur = 14;
        }
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(hx, hy);
        ctx.stroke();

        // Blazing meteor star head
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(hx, hy, m % 2 === 0 ? 4.0 : 3.0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 4 staggered prismatic firework bursts
      drawGiftFireworks(gs.fireworks, elapsed);
    }
  }

  // --------------------------------------------------------------------------
  // System 7B Foreground: Live Candle-Head Gift Execution Stamp (18px–20px font-black)
  // --------------------------------------------------------------------------
  const activeStamps = state.giftSpectacles
    .filter((gs) => {
      const elapsed = now - gs.createdAt;
      return elapsed > 0 && elapsed < gs.stampDurationMs && Boolean(gs.label);
    })
    .sort((a, b) => {
      const prioDiff = GIFT_TIER_PRIORITY[b.tier] - GIFT_TIER_PRIORITY[a.tier];
      return prioDiff !== 0 ? prioDiff : b.createdAt - a.createdAt;
    })
    .slice(0, 2);

  for (let slot = 0; slot < activeStamps.length; slot++) {
    const gs = activeStamps[slot];
    const elapsed = now - gs.createdAt;
    const sp = clamp(elapsed / gs.stampDurationMs, 0, 1);
    const fadeIn = sp < 0.09 ? sp / 0.09 : 1;
    const fadeOut = sp > 0.76 ? Math.max(0, (1 - sp) / 0.24) : 1;
    const alpha = fadeIn * fadeOut;
    if (alpha <= 0.02) continue;

    // Elastic kinetic slam-in pop scale
    const popScale =
      sp < 0.1
        ? 1.32 - (sp / 0.1) * 0.36
        : sp < 0.18
          ? 0.96 + ((sp - 0.1) / 0.08) * 0.04
          : 1;

    const isTop = gs.tier === 'WHALE' || gs.tier === 'EPIC' || gs.tier === 'LEGENDARY';
    const isLarge = gs.tier === 'LARGE';
    const fontPx = isTop ? 20 : isLarge ? 19 : 18;
    const bh = isTop ? 38 : isLarge ? 36 : 34;

    ctx.save();
    ctx.font = `900 ${fontPx}px "PingFang SC", "Inter", sans-serif`;
    const bw = Math.ceil(ctx.measureText(gs.label).width) + 26;
    const bx = clamp(tipX - bw * 0.52, padLeft + 8, Math.max(padLeft + 8, safeRightX - bw));

    const stackOffset = slot * (bh + 6);
    const drift = sp * 12;
    const rawY = gs.isBull
      ? tipY - bh - 18 - drift - stackOffset
      : tipY + 18 + drift + stackOffset;
    const by = clamp(rawY, padTop + 8, Math.max(padTop + 8, padTop + priceH - bh - 8));

    const borderCol = isTop || isLarge ? '#FFD166' : gs.isBull ? '#FF5C6C' : bear.bright;
    const fillCol = isTop
      ? 'rgba(92, 46, 6, 0.97)'
      : gs.isBull
        ? 'rgba(120, 16, 34, 0.96)'
        : bear.deepFill;
    const textCol = isTop || isLarge ? '#FEF08A' : '#FFFFFF';

    const cx = bx + bw * 0.5;
    const cy = by + bh * 0.5;
    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy);
    ctx.scale(popScale, popScale);
    ctx.translate(-cx, -cy);

    if (!isChroma) {
      ctx.shadowColor = isTop || isLarge ? '#FFD166' : gs.isBull ? '#FF3B4E' : bear.main;
      ctx.shadowBlur = isTop ? 18 : 12;
    }

    drawRoundedRectPath(ctx, bx, by, bw, bh, 10);
    ctx.fillStyle = fillCol;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = isTop ? 2.4 : 2.0;
    ctx.stroke();

    // Pointer triangle connecting primary stamp directly toward live candle tip
    if (slot === 0) {
      const ptrX = clamp(tipX, bx + 14, bx + bw - 14);
      const pointDown = by + bh <= tipY;
      const pyBase = pointDown ? by + bh : by;
      const pyTip = pointDown ? by + bh + 6 : by - 6;
      ctx.fillStyle = borderCol;
      ctx.beginPath();
      ctx.moveTo(ptrX - 5.5, pyBase);
      ctx.lineTo(ptrX + 5.5, pyBase);
      ctx.lineTo(ptrX, pyTip);
      ctx.closePath();
      ctx.fill();
    }

    ctx.fillStyle = textCol;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(gs.label, bx + bw / 2, by + bh / 2 + 0.5, bw - 12);
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // System 8 Foreground: Mass-Wipeout Shockwave Rings, Lightning Arcs, Delivery Comets & Storm Emblem
  // --------------------------------------------------------------------------
  for (const ws of state.wipeoutStorms) {
    const elapsed = now - ws.createdAt;
    const p = clamp(elapsed / ws.durationMs, 0, 1);
    const fadeIn = p < 0.07 ? p / 0.07 : 1;
    const fadeOut = p > 0.74 ? Math.max(0, (1 - p) / 0.26) : 1;
    const env = fadeIn * fadeOut;
    if (env <= 0.01) continue;

    const sideCol =
      ws.wipedSide === 'SHORT'
        ? '#FF3B4E'
        : ws.wipedSide === 'BOTH'
          ? '#F59E0B'
          : bear.bright;
    const anchorX =
      ws.candleIndex !== undefined && visible.length > 0
        ? clamp(
            padLeft + clamp(ws.candleIndex - firstVisibleIndex, 0, visible.length - 1) * stepX + stepX * 0.5,
            padLeft + 20,
            safeRightX
          )
        : clamp(tipX, padLeft + 20, safeRightX);
    const anchorY = clamp(tipY, padTop + 24, padTop + priceH - 24);

    // 1. 3 Staggered expanding concentric shockwave rings around live impact candle
    ctx.save();
    for (let r = 0; r < 3; r++) {
      const local = (p - r * 0.11) / 0.56;
      if (local <= 0 || local >= 1) continue;
      const eased = 1 - Math.pow(1 - local, 2.2);
      const rad = 14 + eased * ((ws.isMega ? 168 : 132) + r * 26);
      ctx.globalAlpha = (1 - local) * 0.92 * env;
      ctx.strokeStyle = r % 2 === 0 ? '#FFD166' : sideCol;
      ctx.lineWidth = Math.max(1.4, (ws.isMega ? 4.4 : 3.6) * (1 - local));
      if (!isChroma) {
        ctx.shadowColor = r % 2 === 0 ? '#FFD166' : sideCol;
        ctx.shadowBlur = 16;
      }
      ctx.beginPath();
      ctx.arc(anchorX, anchorY, rad, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // 2. Jagged high-voltage fracture lightning bolts radiating from impact core (first 58% of storm)
    if (p < 0.58) {
      const boltEnv = (1 - p / 0.58) * env;
      const boltCount = ws.isMega ? 6 : 4;
      const stepTick = Math.floor(elapsed / 70);
      ctx.save();
      for (let b = 0; b < boltCount; b++) {
        const baseAng = (b / boltCount) * Math.PI * 2 + seededUnit(ws.seed + stepTick, b) * 0.55;
        const reach = (ws.isMega ? 92 : 70) * (0.65 + seededUnit(ws.seed + 13, b) * 0.45);
        ctx.globalAlpha = boltEnv * 0.9;
        ctx.strokeStyle = b % 2 === 0 ? '#FEF08A' : sideCol;
        ctx.lineWidth = b % 2 === 0 ? 2.4 : 1.8;
        if (!isChroma) {
          ctx.shadowColor = '#FFD166';
          ctx.shadowBlur = 12;
        }
        ctx.beginPath();
        ctx.moveTo(anchorX, anchorY);
        const segs = 4;
        for (let s = 1; s <= segs; s++) {
          const frac = s / segs;
          const jitter =
            s < segs ? (seededUnit(ws.seed + stepTick * 7 + b * 11, s) - 0.5) * 18 : 0;
          const perpX = -Math.sin(baseAng) * jitter;
          const perpY = Math.cos(baseAng) * jitter;
          ctx.lineTo(
            anchorX + Math.cos(baseAng) * reach * frac + perpX,
            anchorY + Math.sin(baseAng) * reach * frac + perpY
          );
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. Parabolic golden delivery scooter/comet trajectories launching upward-right toward delivery zone
    const destX = clamp(safeRightX - 10, padLeft + plotW * 0.55, padLeft + plotW - 18);
    const destY = padTop + 18;
    ctx.save();
    for (let i = 0; i < ws.scooters.length; i++) {
      const sc = ws.scooters[i];
      const local = (p - sc.delayFrac) / sc.flightFrac;
      if (local <= 0 || local >= 1) continue;
      const tHead = clamp(local, 0, 1);
      const tTail = Math.max(0, tHead - 0.24);

      const sx = clamp(anchorX + sc.startOffsetX, padLeft + 12, safeRightX);
      const sy = clamp(anchorY + sc.startOffsetY, padTop + 16, padTop + priceH - 16);
      const cx = clamp((sx + destX) * 0.5 + sc.ctrlOffsetX * 0.45, padLeft + 12, padLeft + plotW - 12);
      const cy = clamp(Math.min(sy, destY) + sc.ctrlOffsetY * 0.35, padTop + 8, padTop + priceH - 16);

      const evalQuad = (t: number) => {
        const omt = 1 - t;
        return {
          x: omt * omt * sx + 2 * omt * t * cx + t * t * destX,
          y: omt * omt * sy + 2 * omt * t * cy + t * t * destY,
        };
      };

      const head = evalQuad(tHead);
      const tail = evalQuad(tTail);
      const arcAlpha = (tHead < 0.12 ? tHead / 0.12 : tHead > 0.8 ? (1 - tHead) / 0.2 : 1) * env;

      const trailGrad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      trailGrad.addColorStop(0, 'rgba(255, 209, 102, 0)');
      trailGrad.addColorStop(0.55, i % 2 === 0 ? '#FFD166' : sideCol);
      trailGrad.addColorStop(1, '#FFFFFF');

      ctx.globalAlpha = arcAlpha * 0.94;
      ctx.strokeStyle = trailGrad;
      ctx.lineWidth = sc.size * 0.82;
      ctx.lineCap = 'round';
      if (!isChroma) {
        ctx.shadowColor = '#FFD166';
        ctx.shadowBlur = 12;
      }
      ctx.beginPath();
      const arcSegs = 6;
      for (let s = 0; s <= arcSegs; s++) {
        const pt = evalQuad(tTail + ((tHead - tTail) * s) / arcSegs);
        if (s === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();

      // Golden delivery comet core + crisp star cross
      ctx.fillStyle = '#FEF08A';
      ctx.beginPath();
      ctx.arc(head.x, head.y, sc.size, 0, Math.PI * 2);
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(head.x, head.y, sc.size * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 4. Grand Upper-Plot Storm Emblem Banner (slam-in kinetic badge for latest active storm only; never double-stacked!)
    if (ws !== state.wipeoutStorms[state.wipeoutStorms.length - 1]) {
      continue;
    }
    const popScale =
      p < 0.09
        ? 1.28 - (p / 0.09) * 0.32
        : p < 0.16
          ? 0.96 + ((p - 0.09) / 0.07) * 0.04
          : 1;
    ctx.save();
    ctx.font = `900 ${ws.isMega ? 21 : 19}px "PingFang SC", "Inter", sans-serif`;
    const mainW = Math.ceil(ctx.measureText(ws.label).width);
    ctx.font = '900 15.5px "PingFang SC", "Inter", sans-serif';
    const subW = Math.ceil(ctx.measureText(ws.subLabel).width);
    const maxAvailW = Math.max(180, safeRightX - padLeft - 16);
    const bw = Math.min(maxAvailW, Math.max(mainW, subW) + 36);
    const bh = 58;
    const maxBannerX = Math.max(padLeft + 10, safeRightX - bw);
    const minBannerX = Math.min(maxBannerX, Math.max(padLeft + 10, 392));
    const bx = clamp(
      padLeft + (safeRightX - padLeft - bw) * 0.54,
      minBannerX,
      maxBannerX
    );
    const by = clamp(
      padTop + 18 + Math.max(0, topBannerOffset),
      padTop + 14,
      Math.max(padTop + 14, padTop + priceH - bh - 12)
    );
    const bcx = bx + bw * 0.5;
    const bcy = by + bh * 0.5;

    ctx.globalAlpha = env;
    ctx.translate(bcx, bcy);
    ctx.scale(popScale, popScale);
    ctx.translate(-bcx, -bcy);

    if (!isChroma) {
      ctx.shadowColor = '#F59E0B';
      ctx.shadowBlur = ws.isMega ? 22 : 16;
    }

    drawRoundedRectPath(ctx, bx, by, bw, bh, 12);
    ctx.fillStyle =
      ws.wipedSide === 'SHORT'
        ? 'rgba(92, 18, 32, 0.96)'
        : ws.wipedSide === 'BOTH'
          ? 'rgba(78, 38, 8, 0.97)'
          : isChroma
            ? 'rgba(8, 51, 68, 0.97)'
            : 'rgba(15, 23, 42, 0.96)';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#FFD166';
    ctx.lineWidth = ws.isMega ? 2.6 : 2.2;
    ctx.stroke();

    drawRoundedRectPath(ctx, bx + 3, by + 3, bw - 6, bh - 6, 9);
    ctx.strokeStyle = sideCol;
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FEF08A';
    ctx.font = `900 ${ws.isMega ? 21 : 19}px "PingFang SC", "Inter", sans-serif`;
    ctx.fillText(ws.label, bcx, by + 21, bw - 18);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '900 15.5px "PingFang SC", "Inter", sans-serif';
    ctx.fillText(ws.subLabel, bcx, by + 43, bw - 18);
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // Pooled Force-Field Bounce Sparks & Extra Crown / Afterburner Sparks
  // --------------------------------------------------------------------------
  const drawSparkPool = (pool: readonly ExtraSparkParticle[]) => {
    for (const sp of pool) {
      const tx = sp.x - sp.vx * sp.trailScale;
      const ty = sp.y - sp.vy * sp.trailScale;
      ctx.save();
      ctx.globalAlpha = clamp(sp.alpha, 0, 1);
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = sp.size * 0.85;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(sp.x, sp.y);
      ctx.stroke();

      ctx.fillStyle = sp.coreColor;
      if (!isChroma) {
        ctx.shadowColor = sp.color;
        ctx.shadowBlur = 7;
      }
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.size * 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  };

  drawSparkPool(state.forceFieldSparks);
  drawSparkPool(state.extraSparks);

  ctx.restore();
}

/* ============================================================================
 * 9. 3-Stage Technical Pattern Lifecycle VFX (Appear Stamp / Success / Failed Shatter)
 * ============================================================================ */

export const PATTERN_APPEAR_STAMP_DURATION_MS = 1800;
export const PATTERN_OUTCOME_DURATION_MS = 2600;
export const PATTERN_SUCCESS_SPARKLE_COUNT = 24;
export const PATTERN_FAIL_MIN_SHARDS = 14;
export const PATTERN_FAIL_MAX_SHARDS = 22;

export interface PatternLineSegmentInput {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PatternShatterShard {
  x: number;
  y: number;
  halfLen: number;
  angle: number;
  vx: number;
  vy: number;
  omega: number;
  gravity: number;
  color: string;
  coreColor: string;
  width: number;
  alpha: number;
}

export interface PatternOutcomeSparkle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  color: string;
  coreColor: string;
  size: number;
  alpha: number;
  decayPerSec: number;
  twinklePhase: number;
}

export interface PatternOutcomeVfxState {
  id: string;
  outcome: 'SUCCESS' | 'FAILED';
  patternName: string;
  category: TechnicalPatternCategory;
  reason: string;
  headline: string;
  createdAt: number;
  durationMs: number;
  outcomePrice?: number;
  outcomeCandleIndex?: number;
  seed: number;
  particlesInitialized: boolean;
  anchorX: number;
  anchorY: number;
  capturedSegments: PatternLineSegmentInput[];
  shards: PatternShatterShard[];
  sparkles: PatternOutcomeSparkle[];
  crackOriginX: number;
  crackOriginY: number;
  crackSpanW: number;
  crackSpanH: number;
}

export interface PatternOutcomeTrackerState {
  seeded: boolean;
  sig: string;
  outcome: TechnicalPatternOutcome | null;
}

function sanitizePatternStageCopy(
  raw: string | undefined,
  fallback: string,
  maxChars: number
): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  let safe = trimmed;
  if (containsForbiddenStageText(safe)) {
    const cleaned = sanitizeChatText(safe, maxChars).trim();
    if (!cleaned || cleaned.includes('[已过滤]') || containsForbiddenStageText(cleaned)) {
      return fallback;
    }
    safe = cleaned;
  }
  const chars = Array.from(safe);
  const clamped = chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('')}…` : safe;
  return containsForbiddenStageText(clamped) ? fallback : clamped;
}

/**
 * Formats the Stage 1 radar lock-on stamp (`📐 潜在结构 · <name>`) with strict compliance defense.
 */
export function formatPatternAppearStampLabel(patternName: string): string {
  const safeName = sanitizePatternStageCopy(patternName, '形态锁定', 12);
  return `📐 潜在结构 · ${safeName}`;
}

/**
 * Formats Stage 2A (`SUCCESS`) and Stage 2B (`FAILED`) kinetic badge headlines & reasons
 * with strict compliance guardrails.
 */
export function formatPatternOutcomeTexts(
  outcome: 'SUCCESS' | 'FAILED',
  patternName: string,
  category: TechnicalPatternCategory,
  rawReason?: string
): { patternName: string; headline: string; reason: string } {
  const safeName = sanitizePatternStageCopy(patternName, '关键形态', 12);
  const defaultReason =
    outcome === 'SUCCESS'
      ? category === 'BEARISH'
        ? '下压确认 · 形态完美兑现'
        : '强势上冲 · 形态完美兑现'
      : '反向反转 · 原形态结构失效';
  const safeReason = sanitizePatternStageCopy(rawReason, defaultReason, 22);
  const headline =
    outcome === 'SUCCESS'
      ? `✅ 形态兑现 · ${safeName}!`
      : `💥 形态反转 · ${safeName}失效!`;
  return {
    patternName: safeName,
    headline,
    reason: safeReason,
  };
}

/**
 * Detects clean `'PENDING' | undefined -> 'SUCCESS' | 'FAILED'` lifecycle transitions for the
 * SAME pattern signature (`id:startCandleIndex`) with zero F5 / mount false fires.
 */
export function resolvePatternOutcomeTransition(
  prev: PatternOutcomeTrackerState,
  pattern: Pick<TechnicalPatternState, 'id' | 'startCandleIndex' | 'outcome'> | null | undefined
): { next: PatternOutcomeTrackerState; firedOutcome: 'SUCCESS' | 'FAILED' | null } {
  if (!pattern) {
    return {
      next: { seeded: true, sig: '', outcome: null },
      firedOutcome: null,
    };
  }

  const sig = `${pattern.id}:${pattern.startCandleIndex ?? 0}`;
  const nextOutcome: TechnicalPatternOutcome = pattern.outcome ?? 'PENDING';

  // Initial mount / F5 refresh: silently seed current pattern & outcome without firing animations
  if (!prev.seeded) {
    return {
      next: { seeded: true, sig, outcome: nextOutcome },
      firedOutcome: null,
    };
  }

  // Brand-new pattern appeared: if a fast breakout already resolved it to SUCCESS/FAILED
  // within one 250ms snapshot interval, still fire the outcome VFX & audio cleanly!
  if (sig !== prev.sig) {
    return {
      next: { seeded: true, sig, outcome: nextOutcome },
      firedOutcome: nextOutcome === 'SUCCESS' || nextOutcome === 'FAILED' ? nextOutcome : null,
    };
  }

  // Same pattern transitioned from PENDING (or undefined/null) -> SUCCESS or FAILED
  const wasPending = prev.outcome === 'PENDING' || prev.outcome === null;
  if (wasPending && (nextOutcome === 'SUCCESS' || nextOutcome === 'FAILED')) {
    return {
      next: { seeded: true, sig, outcome: nextOutcome },
      firedOutcome: nextOutcome,
    };
  }

  return {
    next: { seeded: true, sig, outcome: nextOutcome },
    firedOutcome: null,
  };
}

/**
 * Subdivides active pattern geometry line segments into 14–22 tumbling broken neon-crimson/violet
 * shards that physically shatter and fall with gravity when a pattern fails.
 */
export function buildPatternShatterShards(
  segments: readonly PatternLineSegmentInput[],
  seed: number,
  fallbackBox: { x: number; y: number; w: number; h: number }
): PatternShatterShard[] {
  const usable = segments.filter(
    (s) =>
      Number.isFinite(s.x1) &&
      Number.isFinite(s.y1) &&
      Number.isFinite(s.x2) &&
      Number.isFinite(s.y2) &&
      Math.hypot(s.x2 - s.x1, s.y2 - s.y1) >= 8
  );

  const sourceSegments: PatternLineSegmentInput[] =
    usable.length > 0
      ? usable.slice(0, 8)
      : [
          {
            x1: fallbackBox.x + fallbackBox.w * 0.14,
            y1: fallbackBox.y + fallbackBox.h * 0.34,
            x2: fallbackBox.x + fallbackBox.w * 0.84,
            y2: fallbackBox.y + fallbackBox.h * 0.28,
          },
          {
            x1: fallbackBox.x + fallbackBox.w * 0.14,
            y1: fallbackBox.y + fallbackBox.h * 0.68,
            x2: fallbackBox.x + fallbackBox.w * 0.84,
            y2: fallbackBox.y + fallbackBox.h * 0.62,
          },
        ];

  const targetCount = 18; // Strictly inside [14, 22]
  const palette = ['#FF3B4E', '#C084FC', '#E879F9', '#FB7185', '#F43F5E'];
  const shards: PatternShatterShard[] = [];

  const lengths = sourceSegments.map((s) => Math.max(1, Math.hypot(s.x2 - s.x1, s.y2 - s.y1)));
  const totalLen = lengths.reduce((sum, v) => sum + v, 0);

  let remaining = targetCount;
  for (let sIdx = 0; sIdx < sourceSegments.length; sIdx++) {
    const seg = sourceSegments[sIdx];
    const segsLeft = sourceSegments.length - sIdx;
    const alloc =
      sIdx === sourceSegments.length - 1
        ? remaining
        : Math.max(2, Math.min(remaining - (segsLeft - 1) * 2, Math.round((lengths[sIdx] / totalLen) * targetCount)));
    remaining -= alloc;

    const dx = seg.x2 - seg.x1;
    const dy = seg.y2 - seg.y1;
    const segLen = Math.hypot(dx, dy) || 1;
    const baseAngle = Math.atan2(dy, dx);
    const pieceHalfLen = clamp((segLen / Math.max(1, alloc)) * 0.44, 7, 26);

    for (let k = 0; k < alloc; k++) {
      const idx = shards.length;
      const frac = (k + 0.5) / alloc;
      const px = seg.x1 + dx * frac;
      const py = seg.y1 + dy * frac;

      const u1 = seededUnit(seed, idx * 7 + 1);
      const u2 = seededUnit(seed, idx * 7 + 2);
      const u3 = seededUnit(seed, idx * 7 + 3);
      const u4 = seededUnit(seed, idx * 7 + 4);

      const outDir = frac < 0.5 ? -1 : 1;
      const vx = outDir * (38 + u1 * 125) + (u2 - 0.5) * 75;
      const vy = -(55 + u3 * 165) + (idx % 3 === 0 ? 45 : 0);
      const omega = (u4 < 0.5 ? -1 : 1) * (3.6 + u1 * 6.8);

      shards.push({
        x: px,
        y: py,
        halfLen: pieceHalfLen * (0.78 + u2 * 0.42),
        angle: baseAngle + (u3 - 0.5) * 0.14,
        vx,
        vy,
        omega,
        gravity: 480 + u4 * 260,
        color: palette[idx % palette.length],
        coreColor: idx % 3 === 0 ? '#FFFFFF' : '#FFE4E6',
        width: 2.3 + (idx % 3) * 0.45,
        alpha: 1,
      });
    }
  }

  return shards.slice(0, PATTERN_FAIL_MAX_SHARDS);
}

/**
 * Builds a directional burst of 24 radiant golden victory sparkles for pattern SUCCESS.
 */
export function buildPatternSuccessSparkles(
  anchorX: number,
  anchorY: number,
  category: TechnicalPatternCategory,
  seed: number,
  isChroma: boolean
): PatternOutcomeSparkle[] {
  const palette =
    category === 'BEARISH'
      ? isChroma
        ? ['#FFD166', '#FEF08A', '#22D3EE', '#FFFBEB']
        : ['#FFD166', '#FEF08A', '#34F5AE', '#FFFBEB']
      : category === 'BULLISH'
        ? ['#FFD166', '#FEF08A', '#FF4D6D', '#FFFBEB']
        : ['#FFD166', '#FEF08A', '#FF9F43', '#FFFBEB'];

  const baseAngle =
    category === 'BULLISH' ? -Math.PI * 0.5 : category === 'BEARISH' ? Math.PI * 0.5 : 0;
  const spreadSpan = category === 'NEUTRAL' ? Math.PI * 2 : Math.PI * 1.48;

  const sparkles: PatternOutcomeSparkle[] = [];
  for (let i = 0; i < PATTERN_SUCCESS_SPARKLE_COUNT; i++) {
    const u1 = seededUnit(seed, i * 5 + 1);
    const u2 = seededUnit(seed, i * 5 + 2);
    const u3 = seededUnit(seed, i * 5 + 3);
    const fanFrac = i / PATTERN_SUCCESS_SPARKLE_COUNT - 0.5;
    const angle =
      category === 'NEUTRAL'
        ? (i / PATTERN_SUCCESS_SPARKLE_COUNT) * Math.PI * 2 + (u1 - 0.5) * 0.18
        : baseAngle + fanFrac * spreadSpan + (u1 - 0.5) * 0.24;
    const speed = 95 + u2 * 215;

    sparkles.push({
      x: anchorX + (u1 - 0.5) * 10,
      y: anchorY + (u2 - 0.5) * 8,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      gravity: category === 'BEARISH' ? 140 : 195,
      color: palette[i % palette.length],
      coreColor: '#FFFFFF',
      size: 2.4 + u3 * 2.5,
      alpha: 1,
      decayPerSec: 0.44 + u1 * 0.24,
      twinklePhase: u3 * Math.PI * 2,
    });
  }

  return sparkles;
}

export function createPatternOutcomeVfx(params: {
  outcome: 'SUCCESS' | 'FAILED';
  patternName: string;
  category: TechnicalPatternCategory;
  reason?: string;
  now: number;
  outcomePrice?: number;
  outcomeCandleIndex?: number;
  capturedSegments?: readonly PatternLineSegmentInput[];
}): PatternOutcomeVfxState {
  const formatted = formatPatternOutcomeTexts(
    params.outcome,
    params.patternName,
    params.category,
    params.reason
  );
  const seed = Math.floor((params.now * 19.7 + formatted.patternName.length * 97) % 1_000_000) | 1;

  return {
    id: `pat-out-${params.outcome}-${Math.round(params.now)}`,
    outcome: params.outcome,
    patternName: formatted.patternName,
    category: params.category,
    reason: formatted.reason,
    headline: formatted.headline,
    createdAt: params.now,
    durationMs: PATTERN_OUTCOME_DURATION_MS,
    outcomePrice: params.outcomePrice,
    outcomeCandleIndex: params.outcomeCandleIndex,
    seed,
    particlesInitialized: false,
    anchorX: 0,
    anchorY: 0,
    capturedSegments: params.capturedSegments ? params.capturedSegments.map((s) => ({ ...s })) : [],
    shards: [],
    sparkles: [],
    crackOriginX: 0,
    crackOriginY: 0,
    crackSpanW: 0,
    crackSpanH: 0,
  };
}

/**
 * Renders the Stage 1 sleek `20px` font-black radar lock-on stamp (`📐 潜在结构 · <name>`)
 * for `1.8s` at upper-center (strictly clear of top-left pill, top-left HUD & right price tags).
 */
export function drawPatternAppearLockStamp(params: {
  ctx: CanvasRenderingContext2D;
  startedAt: number;
  patternName: string;
  category: TechnicalPatternCategory;
  now: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  rightTagReserve: number;
  isChroma: boolean;
}): boolean {
  const {
    ctx,
    startedAt,
    patternName,
    category,
    now,
    padLeft,
    padTop,
    plotW,
    priceH,
    rightTagReserve,
    isChroma,
  } = params;
  if (startedAt <= 0) return false;
  const elapsed = now - startedAt;
  if (elapsed < 0 || elapsed >= PATTERN_APPEAR_STAMP_DURATION_MS) return false;

  const p = clamp(elapsed / PATTERN_APPEAR_STAMP_DURATION_MS, 0, 1);
  const fadeIn = p < 0.12 ? p / 0.12 : 1;
  const fadeOut = p > 0.78 ? Math.max(0, (1 - p) / 0.22) : 1;
  const alpha = fadeIn * fadeOut;
  if (alpha <= 0.02) return false;

  const label = formatPatternAppearStampLabel(patternName);
  const bear = getBearColors(isChroma);
  const accent =
    category === 'BULLISH' ? '#FF5C6C' : category === 'BEARISH' ? bear.bright : '#FFD166';
  const fillBg = isChroma
    ? category === 'BULLISH'
      ? '#3b0b18'
      : category === 'BEARISH'
        ? '#083344'
        : '#362107'
    : category === 'BULLISH'
      ? 'rgba(76, 12, 30, 0.94)'
      : category === 'BEARISH'
        ? bear.deepFill
        : 'rgba(54, 34, 8, 0.94)';

  const popScale =
    p < 0.14
      ? 1.16 - (p / 0.14) * 0.19
      : p < 0.24
        ? 0.97 + ((p - 0.14) / 0.1) * 0.03
        : 1;

  const safeRightX = Math.max(padLeft + 160, padLeft + plotW - Math.max(MIN_RIGHT_TAG_RESERVE, rightTagReserve) - 10);
  const maxAvailW = Math.max(170, safeRightX - padLeft - 24);

  ctx.save();
  ctx.font = '900 20px "PingFang SC", "Inter", sans-serif';
  const textW = Math.ceil(ctx.measureText(label).width);
  const bw = Math.min(maxAvailW, textW + 40);
  const bh = 42;
  const bx = clamp(
    padLeft + (safeRightX - padLeft - bw) * 0.5,
    padLeft + 12,
    Math.max(padLeft + 12, safeRightX - bw)
  );
  // Placed cleanly below top-left radar pill & top-left HUD zone
  const by = clamp(padTop + Math.round(priceH * 0.25), padTop + 88, padTop + priceH - bh - 14);
  const cx = bx + bw * 0.5;
  const cy = by + bh * 0.5;

  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  ctx.scale(popScale, popScale);
  ctx.translate(-cx, -cy);

  if (!isChroma) {
    ctx.shadowColor = accent;
    ctx.shadowBlur = 16;
  }

  drawRoundedRectPath(ctx, bx, by, bw, bh, 11);
  ctx.fillStyle = fillBg;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2.0;
  ctx.stroke();

  // Holographic radar lock-on corner brackets converging onto stamp
  const bracketInset = (1 - Math.min(1, p / 0.28)) * 12;
  const bLen = 10;
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 2.0;
  ctx.lineCap = 'square';
  const lx = bx - 5 - bracketInset;
  const rx = bx + bw + 5 + bracketInset;
  const ty = by - 4 - bracketInset * 0.5;
  const botY = by + bh + 4 + bracketInset * 0.5;
  ctx.beginPath();
  // Top-left
  ctx.moveTo(lx, ty + bLen);
  ctx.lineTo(lx, ty);
  ctx.lineTo(lx + bLen, ty);
  // Top-right
  ctx.moveTo(rx - bLen, ty);
  ctx.lineTo(rx, ty);
  ctx.lineTo(rx, ty + bLen);
  // Bottom-left
  ctx.moveTo(lx, botY - bLen);
  ctx.lineTo(lx, botY);
  ctx.lineTo(lx + bLen, botY);
  // Bottom-right
  ctx.moveTo(rx - bLen, botY);
  ctx.lineTo(rx, botY);
  ctx.lineTo(rx, botY - bLen);
  ctx.stroke();

  // Sweeping radar sheen across stamp (dark/transparent only)
  if (!isChroma && p < 0.72) {
    ctx.save();
    drawRoundedRectPath(ctx, bx + 1, by + 1, bw - 2, bh - 2, 10);
    ctx.clip();
    const sheenX = bx - 32 + (bw + 64) * (p / 0.72);
    const sheenGrad = ctx.createLinearGradient(sheenX - 24, by, sheenX + 24, by + bh);
    sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    sheenGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.34)');
    sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sheenGrad;
    ctx.fillRect(sheenX - 24, by, 48, bh);
    ctx.restore();
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, cy + 0.5, bw - 22);
  ctx.restore();
  return true;
}

/**
 * Steps & renders Stage 2A (`SUCCESS` radiant gold verification wave + double shockwave +
 * 24 golden sparkles + 22px kinetic badge) and Stage 2B (`FAILED` 14-22 tumbling line shards +
 * diagonal crimson-violet crack flash + 22px cracked-border stamp) over `2.6s`.
 * Returns `true` while active, `false` once expired.
 */
export function stepAndDrawPatternOutcomeVfx(params: {
  ctx: CanvasRenderingContext2D;
  vfx: PatternOutcomeVfxState;
  liveSegments: readonly PatternLineSegmentInput[];
  firstVisibleIndex: number;
  visibleCount: number;
  stepX: number;
  tipX: number;
  tipY: number;
  priceToY: (price: number) => number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  rightTagReserve: number;
  now: number;
  dt: number;
  isChroma: boolean;
}): boolean {
  const {
    ctx,
    vfx,
    liveSegments,
    firstVisibleIndex,
    visibleCount,
    stepX,
    tipX,
    tipY,
    priceToY,
    padLeft,
    padTop,
    plotW,
    priceH,
    rightTagReserve,
    now,
    dt,
    isChroma,
  } = params;

  const elapsed = now - vfx.createdAt;
  if (elapsed < 0 || elapsed >= vfx.durationMs) return false;

  const p = clamp(elapsed / vfx.durationMs, 0, 1);
  const fadeIn = p < 0.08 ? p / 0.08 : 1;
  const fadeOut = p > 0.78 ? Math.max(0, (1 - p) / 0.22) : 1;
  const env = fadeIn * fadeOut;

  const safeRightX = Math.max(
    padLeft + 180,
    padLeft + plotW - Math.max(MIN_RIGHT_TAG_RESERVE, rightTagReserve) - 10
  );

  // Lazy-initialize anchor coordinates, 24 victory sparkles, or 14-22 line-shatter shards on first frame
  if (!vfx.particlesInitialized) {
    vfx.particlesInitialized = true;
    const rawAnchorX =
      vfx.outcomeCandleIndex !== undefined && visibleCount > 0
        ? padLeft + clamp(vfx.outcomeCandleIndex - firstVisibleIndex + 0.5, 0.5, Math.max(1, visibleCount - 0.5)) * stepX
        : tipX;
    const rawAnchorY =
      vfx.outcomePrice !== undefined && Number.isFinite(vfx.outcomePrice)
        ? priceToY(vfx.outcomePrice)
        : tipY;
    vfx.anchorX = clamp(rawAnchorX, padLeft + 20, safeRightX);
    vfx.anchorY = clamp(rawAnchorY, padTop + 20, padTop + priceH - 20);

    const segs = vfx.capturedSegments.length > 0 ? vfx.capturedSegments : liveSegments;
    if (segs.length > 0) {
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const s of segs) {
        minX = Math.min(minX, s.x1, s.x2);
        maxX = Math.max(maxX, s.x1, s.x2);
        minY = Math.min(minY, s.y1, s.y2);
        maxY = Math.max(maxY, s.y1, s.y2);
      }
      vfx.crackOriginX = clamp((minX + maxX) * 0.5, padLeft + 40, safeRightX - 40);
      vfx.crackOriginY = clamp((minY + maxY) * 0.5, padTop + 36, padTop + priceH - 36);
      vfx.crackSpanW = clamp(maxX - minX, 140, plotW * 0.72);
      vfx.crackSpanH = clamp(maxY - minY, 90, priceH * 0.62);
    } else {
      vfx.crackOriginX = vfx.anchorX;
      vfx.crackOriginY = vfx.anchorY;
      vfx.crackSpanW = plotW * 0.52;
      vfx.crackSpanH = priceH * 0.44;
    }

    if (vfx.outcome === 'SUCCESS') {
      vfx.sparkles = buildPatternSuccessSparkles(
        vfx.anchorX,
        vfx.anchorY,
        vfx.category,
        vfx.seed,
        isChroma
      );
    } else {
      vfx.shards = buildPatternShatterShards(segs, vfx.seed, {
        x: padLeft,
        y: padTop,
        w: plotW,
        h: priceH,
      });
    }
  }

  const bear = getBearColors(isChroma);

  ctx.save();
  ctx.beginPath();
  ctx.rect(padLeft, padTop, plotW, priceH);
  ctx.clip();

  if (vfx.outcome === 'SUCCESS') {
    // 1. Sweeping luminous golden verification wave across the plot (first 55% of duration)
    if (p < 0.62) {
      const waveP = clamp(p / 0.58, 0, 1);
      const waveX = padLeft - 48 + (plotW + 96) * (1 - Math.pow(1 - waveP, 2.2));
      const waveAlpha = Math.sin(waveP * Math.PI) * 0.85;
      const trailW = 68;
      if (!isChroma) {
        const wGrad = ctx.createLinearGradient(waveX - trailW, 0, waveX + 8, 0);
        wGrad.addColorStop(0, 'rgba(255, 209, 102, 0)');
        wGrad.addColorStop(0.68, 'rgba(255, 209, 102, 0.24)');
        wGrad.addColorStop(1, 'rgba(255, 251, 235, 0.62)');
        ctx.save();
        ctx.globalAlpha = waveAlpha;
        ctx.fillStyle = wGrad;
        ctx.fillRect(waveX - trailW, padTop, trailW + 8, priceH);
        ctx.restore();
      }
      ctx.save();
      ctx.globalAlpha = waveAlpha;
      ctx.strokeStyle = '#FFD166';
      ctx.lineWidth = 3.0;
      if (!isChroma) {
        ctx.shadowColor = '#FFD166';
        ctx.shadowBlur = 16;
      }
      ctx.beginPath();
      ctx.moveTo(waveX, padTop);
      ctx.lineTo(waveX, padTop + priceH);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Expanding double golden victory shockwave rings centered on breakout/live candle
    ctx.save();
    for (let r = 0; r < 2; r++) {
      const local = (p - r * 0.12) / 0.54;
      if (local <= 0 || local >= 1) continue;
      const eased = 1 - Math.pow(1 - local, 2.4);
      const rad = 10 + eased * (112 + r * 44);
      const ringCol =
        r === 0
          ? '#FFD166'
          : vfx.category === 'BEARISH'
            ? bear.bright
            : '#FF5C6C';
      ctx.globalAlpha = (1 - local) * 0.94 * env;
      ctx.strokeStyle = ringCol;
      ctx.lineWidth = Math.max(1.5, (4.2 - r * 0.8) * (1 - local * 0.65));
      if (!isChroma) {
        ctx.shadowColor = '#FFD166';
        ctx.shadowBlur = 16;
      }
      ctx.beginPath();
      ctx.arc(vfx.anchorX, vfx.anchorY, rad, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Crisp 4-point golden verification flare star at breakout anchor (first 42%)
    if (p < 0.42) {
      const sp = p / 0.42;
      const starR = 14 + Math.sin(sp * Math.PI) * 24;
      ctx.globalAlpha = Math.sin(sp * Math.PI) * 0.95;
      ctx.fillStyle = '#FFFBEB';
      if (!isChroma) {
        ctx.shadowColor = '#FFD166';
        ctx.shadowBlur = 14;
      }
      ctx.beginPath();
      ctx.moveTo(vfx.anchorX, vfx.anchorY - starR);
      ctx.lineTo(vfx.anchorX + starR * 0.24, vfx.anchorY - starR * 0.24);
      ctx.lineTo(vfx.anchorX + starR, vfx.anchorY);
      ctx.lineTo(vfx.anchorX + starR * 0.24, vfx.anchorY + starR * 0.24);
      ctx.lineTo(vfx.anchorX, vfx.anchorY + starR);
      ctx.lineTo(vfx.anchorX - starR * 0.24, vfx.anchorY + starR * 0.24);
      ctx.lineTo(vfx.anchorX - starR, vfx.anchorY);
      ctx.lineTo(vfx.anchorX - starR * 0.24, vfx.anchorY - starR * 0.24);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // 3. Step & render directional burst of 24 golden sparkles
    ctx.save();
    const drag = Math.pow(0.955, dt * 60);
    for (const sp of vfx.sparkles) {
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vx *= drag;
      sp.vy = sp.vy * drag + sp.gravity * dt;
      sp.alpha = Math.max(0, sp.alpha - sp.decayPerSec * dt);
      if (sp.alpha <= 0.02) continue;

      const twinkle = 0.65 + 0.35 * Math.sin(now / 65 + sp.twinklePhase);
      const a = sp.alpha * twinkle * env;
      const tailX = sp.x - sp.vx * 0.045;
      const tailY = sp.y - sp.vy * 0.045;

      ctx.globalAlpha = a * 0.85;
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = sp.size * 0.85;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(sp.x, sp.y);
      ctx.stroke();

      ctx.globalAlpha = a;
      ctx.fillStyle = sp.coreColor;
      if (!isChroma) {
        ctx.shadowColor = sp.color;
        ctx.shadowBlur = 9;
      }
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.size * 0.72, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  } else {
    // FAILED: 1. Crisp red-violet diagonal crack flash across the geometry zone (first 46%)
    if (p < 0.46) {
      const cp = p / 0.46;
      const crackAlpha =
        cp < 0.14
          ? cp / 0.14
          : cp < 0.32
            ? 0.55 + 0.45 * Math.sin(cp * 42)
            : Math.max(0, (1 - cp) / 0.68);
      const halfW = vfx.crackSpanW * 0.54;
      const halfH = vfx.crackSpanH * 0.58;
      const sx = vfx.crackOriginX + halfW;
      const sy = vfx.crackOriginY - halfH;
      const ex = vfx.crackOriginX - halfW;
      const ey = vfx.crackOriginY + halfH;

      const pts: Array<{ x: number; y: number }> = [];
      const segs = 7;
      for (let i = 0; i <= segs; i++) {
        const f = i / segs;
        const jit =
          i === 0 || i === segs
            ? 0
            : (seededUnit(vfx.seed + 31, i) - 0.5) * 34;
        pts.push({
          x: sx + (ex - sx) * f + jit,
          y: sy + (ey - sy) * f + jit * 0.55,
        });
      }

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Outer neon crimson-violet halo
      ctx.globalAlpha = crackAlpha * 0.85;
      ctx.strokeStyle = '#E11D48';
      ctx.lineWidth = 9.5 * (1 - cp * 0.45);
      if (!isChroma) {
        ctx.shadowColor = '#C084FC';
        ctx.shadowBlur = 18;
      }
      ctx.beginPath();
      pts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
      ctx.stroke();

      // Electric violet core crack
      ctx.strokeStyle = '#E879F9';
      ctx.lineWidth = 4.2 * (1 - cp * 0.35);
      ctx.stroke();

      // Razor white flash filament
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Secondary fracture forks
      const midPt = pts[3];
      ctx.strokeStyle = '#C084FC';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(midPt.x, midPt.y);
      ctx.lineTo(midPt.x - 42, midPt.y - 24);
      ctx.lineTo(midPt.x - 68, midPt.y - 10);
      ctx.moveTo(pts[4].x, pts[4].y);
      ctx.lineTo(pts[4].x + 38, pts[4].y + 28);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Expanding crimson-violet shatter shockwave ring around impact point
    if (p < 0.45) {
      const rp = p / 0.45;
      const eased = 1 - Math.pow(1 - rp, 2.2);
      ctx.save();
      ctx.globalAlpha = (1 - rp) * 0.9;
      ctx.strokeStyle = '#E879F9';
      ctx.lineWidth = Math.max(1.4, 3.6 * (1 - rp));
      if (!isChroma) {
        ctx.shadowColor = '#FF3B4E';
        ctx.shadowBlur = 14;
      }
      ctx.beginPath();
      ctx.arc(vfx.anchorX, vfx.anchorY, 12 + eased * 104, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3. DRAMATIC LINE SHATTER: Step & draw 14-22 tumbling broken neon-crimson/violet line shards
    ctx.save();
    for (const sh of vfx.shards) {
      sh.x += sh.vx * dt;
      sh.y += sh.vy * dt;
      sh.vy += sh.gravity * dt;
      sh.angle += sh.omega * dt;
      sh.alpha = Math.max(0, 1 - Math.max(0, (p - 0.32) / 0.68));
      if (sh.alpha <= 0.02) continue;

      const cosA = Math.cos(sh.angle);
      const sinA = Math.sin(sh.angle);
      const x1 = sh.x - cosA * sh.halfLen;
      const y1 = sh.y - sinA * sh.halfLen;
      const x2 = sh.x + cosA * sh.halfLen;
      const y2 = sh.y + sinA * sh.halfLen;

      ctx.globalAlpha = sh.alpha;
      ctx.strokeStyle = sh.color;
      ctx.lineWidth = sh.width;
      ctx.lineCap = 'round';
      if (!isChroma) {
        ctx.shadowColor = sh.color;
        ctx.shadowBlur = 10;
      }
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // White-hot fractured edge gleam along each tumbling broken line piece
      ctx.shadowBlur = 0;
      ctx.strokeStyle = sh.coreColor;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.restore(); // end plot clip for particles/waves

  // 4. Bold, phone-legible 22px font-black kinetic outcome badge near upper-mid chart
  //    (strictly clear of top-left radar pill, top-left HUD & right price tags!)
  if (env > 0.02) {
    const isSuccess = vfx.outcome === 'SUCCESS';
    const popScale =
      p < 0.09
        ? 1.3 - (p / 0.09) * 0.34
        : p < 0.16
          ? 0.96 + ((p - 0.09) / 0.07) * 0.04
          : 1;
    const failJitterX =
      !isSuccess && p < 0.14 ? Math.sin(elapsed * 0.14) * (1 - p / 0.14) * 6 : 0;

    const maxAvailW = Math.max(220, safeRightX - padLeft - 18);
    ctx.save();
    ctx.font = '900 22px "PingFang SC", "Inter", sans-serif';
    const mainW = Math.ceil(ctx.measureText(vfx.headline).width);
    ctx.font = '900 16px "PingFang SC", "Inter", sans-serif';
    const subW = Math.ceil(ctx.measureText(vfx.reason).width);
    const bw = Math.min(maxAvailW, Math.max(mainW, subW) + 46);
    const bh = 66;
    const bx =
      clamp(
        padLeft + (safeRightX - padLeft - bw) * 0.5,
        padLeft + 12,
        Math.max(padLeft + 12, safeRightX - bw)
      ) + failJitterX;
    // Upper-mid chart (~y=172px on 636px KLineCanvas): clear of top-left HUD (52..126) & right tags
    const by = clamp(padTop + Math.round(priceH * 0.26), padTop + 92, padTop + priceH - bh - 16);
    const bcx = bx + bw * 0.5;
    const bcy = by + bh * 0.5;

    ctx.globalAlpha = env;
    ctx.translate(bcx, bcy);
    ctx.scale(popScale, popScale);
    ctx.translate(-bcx, -bcy);

    const primaryBorder = isSuccess ? '#FFD166' : '#FF3B4E';
    const innerBorder = isSuccess
      ? vfx.category === 'BEARISH'
        ? bear.bright
        : '#FEF08A'
      : '#C084FC';
    const fillBg = isChroma
      ? isSuccess
        ? '#2d1a04'
        : '#22091d'
      : isSuccess
        ? 'rgba(72, 34, 6, 0.96)'
        : 'rgba(42, 10, 38, 0.96)';

    if (!isChroma) {
      ctx.shadowColor = isSuccess ? '#FFD166' : '#E11D48';
      ctx.shadowBlur = 22;
    }

    drawRoundedRectPath(ctx, bx, by, bw, bh, 13);
    ctx.fillStyle = fillBg;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = primaryBorder;
    ctx.lineWidth = 2.6;
    ctx.stroke();

    drawRoundedRectPath(ctx, bx + 3.5, by + 3.5, bw - 7, bh - 7, 10);
    ctx.strokeStyle = innerBorder;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    if (isSuccess && !isChroma && p < 0.78) {
      // Sweeping golden victory shimmer across badge
      ctx.save();
      drawRoundedRectPath(ctx, bx + 2, by + 2, bw - 4, bh - 4, 11);
      ctx.clip();
      const sheenX = bx - 40 + (bw + 80) * ((p * 1.45) % 1);
      const sheenGrad = ctx.createLinearGradient(sheenX - 28, by, sheenX + 28, by + bh);
      sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      sheenGrad.addColorStop(0.5, 'rgba(255, 243, 176, 0.36)');
      sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = sheenGrad;
      ctx.fillRect(sheenX - 28, by, 56, bh);
      ctx.restore();
    }

    if (!isSuccess) {
      // Cracked-border fracture notches slashing across top-right & bottom-left frame corners
      ctx.strokeStyle = '#E879F9';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bx + bw - 34, by - 4);
      ctx.lineTo(bx + bw - 22, by + 11);
      ctx.lineTo(bx + bw - 29, by + 18);
      ctx.lineTo(bx + bw - 14, by + 28);
      ctx.moveTo(bx + 26, by + bh + 4);
      ctx.lineTo(bx + 18, by + bh - 12);
      ctx.lineTo(bx + 27, by + bh - 18);
      ctx.lineTo(bx + 12, by + bh - 28);
      ctx.stroke();
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 22px "PingFang SC", "Inter", sans-serif';
    ctx.fillStyle = isSuccess ? '#FEF08A' : '#FFE4E6';
    ctx.fillText(vfx.headline, bcx, by + 24, bw - 24);

    ctx.font = '900 16px "PingFang SC", "Inter", sans-serif';
    ctx.fillStyle = isSuccess ? '#FFFFFF' : '#F5D0FE';
    ctx.fillText(vfx.reason, bcx, by + 49, bw - 24);
    ctx.restore();
  }

  return true;
}

/* ============================================================================
 * 10. Pin-Bar Bullet-Time Slow-Mo Camera Zoom & Radial Glass Shatter Engine
 * ============================================================================ */

export const PINBAR_ZOOM_COOLDOWN_MS = 4000;
export const PINBAR_ZOOM_IN_MS = 180;
export const PINBAR_ZOOM_HOLD_MS = 650;
export const PINBAR_ZOOM_RETURN_MS = 480;
export const PINBAR_ZOOM_TOTAL_MS =
  PINBAR_ZOOM_IN_MS + PINBAR_ZOOM_HOLD_MS + PINBAR_ZOOM_RETURN_MS;
export const PINBAR_ZOOM_PEAK_SCALE = 1.2;
export const PINBAR_SHATTER_DURATION_MS = 1650;
export const PINBAR_GLASS_MIN_SHARDS = 28;
export const PINBAR_GLASS_MAX_SHARDS = 36;
export const MAX_PINBAR_SHATTER_SHARDS = 36;

export type PinbarShatterPhase = 'IDLE' | 'ZOOM_IN' | 'HOLD' | 'RETURN';

export interface PinbarCrackPoint {
  dx: number;
  dy: number;
}

export interface PinbarCrackRay {
  angle: number;
  points: PinbarCrackPoint[];
  branch?: {
    fromIdx: number;
    endDx: number;
    endDy: number;
  };
  thickness: number;
}

export interface PinbarWebChord {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  ringIdx: number;
}

export interface PinbarGlassShard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  angle: number;
  omega: number;
  flipPhase: number;
  flipSpeed: number;
  verts: Array<{ x: number; y: number }>;
  fillColor: string;
  edgeColor: string;
  specularColor: string;
  alpha: number;
  decayPerSec: number;
}

export interface PinbarCameraTransform {
  scale: number;
  tx: number;
  ty: number;
  focusX: number;
  focusY: number;
}

export interface PinbarBulletTimeState {
  active: boolean;
  dir: 'UP' | 'DOWN';
  phase: PinbarShatterPhase;
  zoomStartedAt: number;
  lastZoomTriggeredAt: number;
  shatterStartedAt: number;
  snapRefreshedAt: number;
  zoomDurationMs: number;
  shatterDurationMs: number;
  anchorPrice: number;
  anchorCandleIndex: number;
  anchorX: number;
  anchorY: number;
  scale: number;
  bulletTimeIntensity: number;
  seed: number;
  crackRays: PinbarCrackRay[];
  crackWebChords: PinbarWebChord[];
  shards: PinbarGlassShard[];
}

export function createPinbarBulletTimeState(): PinbarBulletTimeState {
  return {
    active: false,
    dir: 'DOWN',
    phase: 'IDLE',
    zoomStartedAt: -PINBAR_ZOOM_TOTAL_MS - 1000,
    lastZoomTriggeredAt: -PINBAR_ZOOM_COOLDOWN_MS - 1000,
    shatterStartedAt: -PINBAR_SHATTER_DURATION_MS - 1000,
    snapRefreshedAt: -1000,
    zoomDurationMs: PINBAR_ZOOM_TOTAL_MS,
    shatterDurationMs: PINBAR_SHATTER_DURATION_MS,
    anchorPrice: 0,
    anchorCandleIndex: -1,
    anchorX: 0,
    anchorY: 0,
    scale: 1,
    bulletTimeIntensity: 0,
    seed: 1,
    crackRays: [],
    crackWebChords: [],
    shards: [],
  };
}

export function resetPinbarBulletTimeState(state: PinbarBulletTimeState): void {
  state.active = false;
  state.phase = 'IDLE';
  state.zoomStartedAt = -PINBAR_ZOOM_TOTAL_MS - 1000;
  state.lastZoomTriggeredAt = -PINBAR_ZOOM_COOLDOWN_MS - 1000;
  state.shatterStartedAt = -PINBAR_SHATTER_DURATION_MS - 1000;
  state.snapRefreshedAt = -1000;
  state.anchorPrice = 0;
  state.anchorCandleIndex = -1;
  state.anchorX = 0;
  state.anchorY = 0;
  state.scale = 1;
  state.bulletTimeIntensity = 0;
  state.crackRays.length = 0;
  state.crackWebChords.length = 0;
  state.shards.length = 0;
}

/**
 * Evaluates the 3-stage Bullet-Time Slow-Mo camera zoom envelope:
 * - 0..180ms (`ZOOM_IN`): fast focus-in `1.0 -> 1.20`
 * - 180..830ms (`HOLD`): dramatic bullet-time hold (~`1.20`) with peripheral focus intensity = 1
 * - 830..1310ms (`RETURN`): crisp elastic return back to `1.0` (strictly clamped `>= 1.0`)
 */
export function computePinbarZoomCurve(elapsedMs: number): {
  scale: number;
  phase: PinbarShatterPhase;
  bulletTimeIntensity: number;
  active: boolean;
} {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs >= PINBAR_ZOOM_TOTAL_MS) {
    return { scale: 1, phase: 'IDLE', bulletTimeIntensity: 0, active: false };
  }

  const peakDelta = PINBAR_ZOOM_PEAK_SCALE - 1;
  if (elapsedMs < PINBAR_ZOOM_IN_MS) {
    const t = clamp(elapsedMs / PINBAR_ZOOM_IN_MS, 0, 1);
    const eased = 1 - Math.pow(1 - t, 3);
    return {
      scale: 1 + peakDelta * eased,
      phase: 'ZOOM_IN',
      bulletTimeIntensity: eased,
      active: true,
    };
  }

  const holdElapsed = elapsedMs - PINBAR_ZOOM_IN_MS;
  if (holdElapsed < PINBAR_ZOOM_HOLD_MS) {
    const ht = clamp(holdElapsed / PINBAR_ZOOM_HOLD_MS, 0, 1);
    const breath = Math.sin(ht * Math.PI) * 0.014;
    return {
      scale: PINBAR_ZOOM_PEAK_SCALE + breath,
      phase: 'HOLD',
      bulletTimeIntensity: 1,
      active: true,
    };
  }

  const retElapsed = holdElapsed - PINBAR_ZOOM_HOLD_MS;
  const rt = clamp(retElapsed / PINBAR_ZOOM_RETURN_MS, 0, 1);
  // Crisp elastic settle strictly >= 1.0 so zoomed chart never reveals outer blank margin
  const baseDecay = Math.pow(1 - rt, 2.25);
  const elasticRipple = Math.sin(rt * Math.PI * 2) * 0.011 * (1 - rt);
  const scale = Math.max(1, 1 + peakDelta * baseDecay + Math.max(0, elasticRipple));
  return {
    scale,
    phase: 'RETURN',
    bulletTimeIntensity: Math.max(0, 1 - Math.pow(rt, 0.85)),
    active: true,
  };
}

/**
 * Computes a boundary-clamped camera zoom transform `(scale, tx, ty)` anchored around `(anchorX, anchorY)`
 * inside `(padLeft, padTop, plotW, priceH)` so the zoomed chart ALWAYS fills 100% of the plot rect.
 */
export function computePinbarCameraTransform(params: {
  scale: number;
  anchorX: number;
  anchorY: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
}): PinbarCameraTransform {
  const { padLeft, padTop, plotW, priceH } = params;
  const s = Number.isFinite(params.scale) ? clamp(params.scale, 1, 1.32) : 1;
  const ax = clamp(
    Number.isFinite(params.anchorX) ? params.anchorX : padLeft + plotW * 0.72,
    padLeft,
    padLeft + plotW
  );
  const ay = clamp(
    Number.isFinite(params.anchorY) ? params.anchorY : padTop + priceH * 0.5,
    padTop,
    padTop + priceH
  );

  if (s <= 1.0005) {
    return { scale: 1, tx: 0, ty: 0, focusX: ax, focusY: ay };
  }

  // Gently nudge extreme-edge wick tips slightly inward toward visual sweet spot while keeping 100% plot coverage
  const centerX = padLeft + plotW * 0.52;
  const centerY = padTop + priceH * 0.5;
  const desiredFocusX = ax + (centerX - ax) * 0.14;
  const desiredFocusY = ay + (centerY - ay) * 0.12;

  const rawTx = desiredFocusX - s * ax;
  const rawTy = desiredFocusY - s * ay;

  // Coverage bounds: s * padLeft + tx <= padLeft AND s * (padLeft + plotW) + tx >= padLeft + plotW
  const minTx = padLeft + plotW - s * (padLeft + plotW);
  const maxTx = padLeft - s * padLeft;
  const minTy = padTop + priceH - s * (padTop + priceH);
  const maxTy = padTop - s * padTop;

  const tx = clamp(rawTx, minTx, maxTx);
  const ty = clamp(rawTy, minTy, maxTy);

  return {
    scale: s,
    tx,
    ty,
    focusX: clamp(s * ax + tx, padLeft + 8, padLeft + plotW - 8),
    focusY: clamp(s * ay + ty, padTop + 8, padTop + priceH - 8),
  };
}

/**
 * Generates deterministic radial spiderweb glass crack rays + concentric cross-fracture chords
 * centered at `(0, 0)` relative to the wick impact tip.
 */
export function buildPinbarSpiderwebCracks(
  seed: number,
  maxReach = 210
): { rays: PinbarCrackRay[]; chords: PinbarWebChord[] } {
  const safeReach = clamp(Number.isFinite(maxReach) ? maxReach : 210, 90, 320);
  const rayCount = 11;
  const rays: PinbarCrackRay[] = [];
  const ringNodes: Array<Array<{ x: number; y: number }>> = [[], [], []];
  const ringFracs = [0.22, 0.48, 0.76];

  for (let i = 0; i < rayCount; i++) {
    const jitterAng = (seededUnit(seed, i * 11 + 1) - 0.5) * 0.28;
    const baseAngle = (i / rayCount) * Math.PI * 2 + jitterAng;
    const rayReach = safeReach * (0.58 + seededUnit(seed, i * 11 + 2) * 0.46);
    const segs = 4;
    const pts: PinbarCrackPoint[] = [{ dx: 0, dy: 0 }];

    for (let s = 1; s <= segs; s++) {
      const f = s / segs;
      const kink = (seededUnit(seed + i * 37, s * 5 + 3) - 0.5) * (0.22 + f * 0.14);
      const a = baseAngle + kink;
      const dist = rayReach * f;
      pts.push({
        dx: Math.cos(a) * dist,
        dy: Math.sin(a) * dist,
      });
    }

    // Record ring intersection nodes along the jagged ray for spiderweb cross-fractures
    for (let r = 0; r < ringFracs.length; r++) {
      const targetSeg = Math.min(segs, Math.max(1, Math.round(ringFracs[r] * segs)));
      const p0 = pts[targetSeg - 1];
      const p1 = pts[targetSeg];
      const blend = 0.6 + seededUnit(seed + r * 29, i) * 0.35;
      ringNodes[r].push({
        x: p0.dx + (p1.dx - p0.dx) * blend,
        y: p0.dy + (p1.dy - p0.dy) * blend,
      });
    }

    let branch: PinbarCrackRay['branch'];
    if (i % 2 === 0 && pts.length >= 3) {
      const fromIdx = 2;
      const bDir = i % 4 === 0 ? 1 : -1;
      const bAng = baseAngle + bDir * (0.45 + seededUnit(seed, i * 13 + 7) * 0.35);
      const bLen = rayReach * (0.28 + seededUnit(seed, i * 13 + 9) * 0.2);
      branch = {
        fromIdx,
        endDx: pts[fromIdx].dx + Math.cos(bAng) * bLen,
        endDy: pts[fromIdx].dy + Math.sin(bAng) * bLen,
      };
    }

    rays.push({
      angle: baseAngle,
      points: pts,
      branch,
      thickness: i % 3 === 0 ? 2.4 : 1.55,
    });
  }

  const chords: PinbarWebChord[] = [];
  for (let r = 0; r < ringNodes.length; r++) {
    const nodes = ringNodes[r];
    for (let i = 0; i < nodes.length; i++) {
      // Leave natural realistic glass gaps on outer web ring
      if (r === 2 && seededUnit(seed + 77, i * 3 + r) < 0.28) continue;
      const a = nodes[i];
      const b = nodes[(i + 1) % nodes.length];
      chords.push({
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        ringIdx: r,
      });
    }
  }

  return { rays, chords };
}

/**
 * Generates 28–36 tumbling prismatic glass shards exploding outward from `(originX, originY)`
 * with chroma-safe facets, specular edge glints, and downward gravity.
 */
export function buildPinbarGlassShards(
  originX: number,
  originY: number,
  dir: 'UP' | 'DOWN',
  seed: number,
  isChroma: boolean,
  requestedCount = 32
): PinbarGlassShard[] {
  const count = clamp(
    Math.round(requestedCount),
    PINBAR_GLASS_MIN_SHARDS,
    PINBAR_GLASS_MAX_SHARDS
  );
  const safeOriginX = Number.isFinite(originX) ? originX : 0;
  const safeOriginY = Number.isFinite(originY) ? originY : 0;

  // Strictly chroma-safe prismatic glass facets (pure Red-Gold & Cyber Electric Blue palette!)
  const fills =
    dir === 'UP'
      ? isChroma
        ? ['#E0F2FE', '#BAE6FD', '#FFD166', '#38BDF8', '#FF7584', '#F8FAFC']
        : ['rgba(240, 249, 255, 0.88)', 'rgba(186, 230, 253, 0.82)', 'rgba(255, 209, 102, 0.78)', 'rgba(255, 117, 132, 0.72)', 'rgba(56, 189, 248, 0.76)']
      : isChroma
        ? ['#E0F2FE', '#67E8F9', '#22D3EE', '#38BDF8', '#FFD166', '#F8FAFC']
        : ['rgba(224, 242, 254, 0.88)', 'rgba(103, 232, 249, 0.82)', 'rgba(56, 189, 248, 0.78)', 'rgba(255, 209, 102, 0.72)', 'rgba(192, 132, 252, 0.7)'];
  const edges = dir === 'UP' ? ['#FFFFFF', '#FEF08A', '#BAE6FD'] : ['#FFFFFF', '#67E8F9', '#BAE6FD'];

  const shards: PinbarGlassShard[] = [];
  for (let i = 0; i < count; i++) {
    const u1 = seededUnit(seed, i * 9 + 1);
    const u2 = seededUnit(seed, i * 9 + 2);
    const u3 = seededUnit(seed, i * 9 + 3);
    const u4 = seededUnit(seed, i * 9 + 4);
    const u5 = seededUnit(seed, i * 9 + 5);
    const u6 = seededUnit(seed, i * 9 + 6);

    const ang = (i / count) * Math.PI * 2 + (u1 - 0.5) * 0.26;
    const speed = 135 + u2 * 310;
    const sz = 6 + u3 * 12.5;
    const isQuad = i % 3 === 0;
    const verts: Array<{ x: number; y: number }> = isQuad
      ? [
          { x: -sz * 0.62, y: -sz * 0.34 },
          { x: sz * 0.72, y: -sz * 0.52 },
          { x: sz * 0.42, y: sz * 0.66 },
          { x: -sz * 0.48, y: sz * 0.42 },
        ]
      : [
          { x: 0, y: -sz * 0.92 },
          { x: sz * (0.52 + u4 * 0.35), y: sz * 0.54 },
          { x: -sz * (0.48 + u5 * 0.32), y: sz * 0.42 },
        ];

    shards.push({
      x: safeOriginX + Math.cos(ang) * (4 + u4 * 18),
      y: safeOriginY + Math.sin(ang) * (4 + u4 * 18),
      vx: Math.cos(ang) * speed,
      vy: Math.sin(ang) * speed + (dir === 'UP' ? -45 : 35),
      gravity: 420 + u5 * 240,
      angle: u6 * Math.PI * 2,
      omega: (u1 < 0.5 ? -1 : 1) * (4.5 + u3 * 9.5),
      flipPhase: u2 * Math.PI * 2,
      flipSpeed: 6.5 + u4 * 8.5,
      verts,
      fillColor: fills[i % fills.length],
      edgeColor: edges[i % edges.length],
      specularColor: '#FFFFFF',
      alpha: 1,
      decayPerSec: 0.46 + u6 * 0.24,
    });
  }

  return shards.slice(0, MAX_PINBAR_SHATTER_SHARDS);
}

/**
 * Fires Pin-Bar Bullet-Time Camera Zoom + Radial Spiderweb Glass Shatter on `NEEDLE_STAB`
 * (respecting `PINBAR_ZOOM_COOLDOWN_MS = 4000ms` so rapid spikes never cause motion sickness),
 * or subtly refreshes lens tension & emits recoil shards on `NEEDLE_SNAPBACK`.
 */
export function triggerPinbarBulletTimeShatter(
  state: PinbarBulletTimeState,
  params: {
    dir: 'UP' | 'DOWN';
    anchorX: number;
    anchorY: number;
    anchorPrice: number;
    anchorCandleIndex: number;
    now: number;
    isChroma: boolean;
    isSnapback?: boolean;
    maxReach?: number;
  }
): { zoomTriggered: boolean; shatterTriggered: boolean } {
  const {
    dir,
    anchorX,
    anchorY,
    anchorPrice,
    anchorCandleIndex,
    now,
    isChroma,
    isSnapback = false,
    maxReach = 215,
  } = params;

  const safeX = Number.isFinite(anchorX) ? anchorX : state.anchorX;
  const safeY = Number.isFinite(anchorY) ? anchorY : state.anchorY;
  const seed = Math.floor((now * 23.1 + Math.abs(safeX) * 7 + Math.abs(safeY) * 13) % 1_000_000) | 1;

  if (isSnapback) {
    state.snapRefreshedAt = now;
    // If already mid-shatter, inject 6 bright recoil shards while staying strictly <= MAX_PINBAR_SHATTER_SHARDS
    if (state.active) {
      const burst = buildPinbarGlassShards(safeX, safeY, dir, seed, isChroma, PINBAR_GLASS_MIN_SHARDS).slice(0, 6);
      for (const sh of burst) {
        if (state.shards.length >= MAX_PINBAR_SHATTER_SHARDS) {
          state.shards.shift();
        }
        state.shards.push(sh);
      }
      return { zoomTriggered: false, shatterTriggered: true };
    }
    return { zoomTriggered: false, shatterTriggered: false };
  }

  state.active = true;
  state.dir = dir;
  state.anchorX = safeX;
  state.anchorY = safeY;
  state.anchorPrice = Number.isFinite(anchorPrice) ? anchorPrice : state.anchorPrice;
  state.anchorCandleIndex = anchorCandleIndex;
  state.seed = seed;
  state.shatterStartedAt = now;

  const cracks = buildPinbarSpiderwebCracks(seed, maxReach);
  state.crackRays = cracks.rays;
  state.crackWebChords = cracks.chords;
  state.shards = buildPinbarGlassShards(safeX, safeY, dir, seed, isChroma, 32);

  let zoomTriggered = false;
  if (now - state.lastZoomTriggeredAt >= PINBAR_ZOOM_COOLDOWN_MS) {
    state.zoomStartedAt = now;
    state.lastZoomTriggeredAt = now;
    zoomTriggered = true;
  }

  return { zoomTriggered, shatterTriggered: true };
}

/**
 * Advances Bullet-Time Slow-Mo zoom curve & dt-normalized glass shard physics.
 * During `HOLD` (`bulletTimeIntensity > 0.5`), glass shards shift into dramatic 0.24x slow-motion!
 */
export function stepPinbarBulletTimeState(
  state: PinbarBulletTimeState,
  params: {
    now: number;
    dt: number;
    padLeft: number;
    padTop: number;
    plotW: number;
    priceH: number;
    liveAnchorX?: number;
    liveAnchorY?: number;
  }
): PinbarCameraTransform {
  const { now, dt, padLeft, padTop, plotW, priceH, liveAnchorX, liveAnchorY } = params;

  if (liveAnchorX !== undefined && Number.isFinite(liveAnchorX)) {
    state.anchorX = clamp(liveAnchorX, padLeft + 16, padLeft + plotW - 16);
  }
  if (liveAnchorY !== undefined && Number.isFinite(liveAnchorY)) {
    state.anchorY = clamp(liveAnchorY, padTop + 16, padTop + priceH - 16);
  }

  const zoomCurve = computePinbarZoomCurve(now - state.zoomStartedAt);
  const snapElapsed = now - state.snapRefreshedAt;
  const snapKick =
    snapElapsed >= 0 && snapElapsed < 240
      ? Math.sin((1 - snapElapsed / 240) * Math.PI) * (zoomCurve.active ? 0.024 : 0.045)
      : 0;

  state.scale = clamp(zoomCurve.scale + snapKick, 1, 1.26);
  state.phase = zoomCurve.phase;
  state.bulletTimeIntensity = zoomCurve.bulletTimeIntensity;

  const shatterElapsed = now - state.shatterStartedAt;
  const shatterAlive = shatterElapsed >= 0 && shatterElapsed < state.shatterDurationMs;

  if (state.shards.length > 0) {
    // True cinema bullet-time physics: rapid burst on impact -> slow-mo float during HOLD -> gravity snap on RETURN!
    const inSlowMoHold = state.phase === 'HOLD' && shatterElapsed > 130;
    const physDt = inSlowMoHold ? dt * 0.24 : dt;
    const airDrag = Math.pow(0.982, physDt * 60);

    for (let i = state.shards.length - 1; i >= 0; i--) {
      const sh = state.shards[i];
      sh.x += sh.vx * physDt;
      sh.y += sh.vy * physDt;
      sh.vx *= airDrag;
      sh.vy = sh.vy * airDrag + sh.gravity * physDt;
      sh.angle += sh.omega * physDt;
      sh.flipPhase += sh.flipSpeed * physDt;
      sh.alpha = Math.max(0, sh.alpha - sh.decayPerSec * (inSlowMoHold ? dt * 0.38 : dt));
      if (sh.alpha <= 0.02) {
        state.shards.splice(i, 1);
      }
    }
  }

  if (!zoomCurve.active && !shatterAlive && state.shards.length === 0 && snapKick <= 0.001) {
    state.active = false;
  }

  return computePinbarCameraTransform({
    scale: state.scale,
    anchorX: state.anchorX,
    anchorY: state.anchorY,
    padLeft,
    padTop,
    plotW,
    priceH,
  });
}

/**
 * Renders the Pin-Bar Bullet-Time focus vignette, pulsing target-lock crosshair ring,
 * radial spiderweb glass cracks, and 28–36 tumbling prismatic glass shards strictly clipped
 * inside `(padLeft, padTop, plotW, priceH)` and 100% chroma-safe!
 */
export function drawPinbarBulletTimeOverlay(params: {
  ctx: CanvasRenderingContext2D;
  state: PinbarBulletTimeState;
  camera: PinbarCameraTransform;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  now: number;
  isChroma: boolean;
}): boolean {
  const { ctx, state, camera, padLeft, padTop, plotW, priceH, now, isChroma } = params;
  if (!state.active) return false;

  const shatterElapsed = now - state.shatterStartedAt;
  const shatterP = clamp(shatterElapsed / state.shatterDurationMs, 0, 1);
  const shatterAlive = shatterElapsed >= 0 && shatterElapsed < state.shatterDurationMs;
  const bt = clamp(state.bulletTimeIntensity, 0, 1);
  if (!shatterAlive && bt <= 0.01 && state.shards.length === 0) return false;

  const tipX = clamp(camera.focusX, padLeft + 12, padLeft + plotW - 12);
  const tipY = clamp(camera.focusY, padTop + 12, padTop + priceH - 12);
  const isUp = state.dir === 'UP';
  const primary = isUp ? '#FFD166' : '#38BDF8';
  const secondary = isUp ? '#FF3B4E' : '#22D3EE';
  const snapFlash =
    now - state.snapRefreshedAt >= 0 && now - state.snapRefreshedAt < 260
      ? 1 - (now - state.snapRefreshedAt) / 260
      : 0;

  ctx.save();
  ctx.beginPath();
  ctx.rect(padLeft, padTop, plotW, priceH);
  ctx.clip();

  // 1. Peripheral Bullet-Time Focus Vignette (dark/transparent ONLY; crisp corner brackets in chroma!)
  if (bt > 0.02) {
    if (!isChroma) {
      const vigR = Math.max(plotW, priceH) * 0.78;
      const vigGrad = ctx.createRadialGradient(tipX, tipY, 56, tipX, tipY, vigR);
      vigGrad.addColorStop(0, 'rgba(4, 8, 18, 0)');
      vigGrad.addColorStop(0.42, `rgba(4, 8, 18, ${(0.22 * bt).toFixed(3)})`);
      vigGrad.addColorStop(1, `rgba(2, 6, 16, ${(0.62 * bt).toFixed(3)})`);
      ctx.fillStyle = vigGrad;
      ctx.fillRect(padLeft, padTop, plotW, priceH);
    }

    // Filmic 4-corner bullet-time focus viewfinder brackets
    const inset = 10 + (1 - bt) * 14;
    const arm = 24;
    ctx.save();
    ctx.globalAlpha = isChroma ? Math.min(1, bt * 0.96) : bt * 0.88;
    ctx.strokeStyle = primary;
    ctx.lineWidth = isChroma ? 3.0 : 2.6;
    ctx.lineCap = 'square';
    const xL = padLeft + inset;
    const xR = padLeft + plotW - inset;
    const yT = padTop + inset;
    const yB = padTop + priceH - inset;
    ctx.beginPath();
    ctx.moveTo(xL, yT + arm);
    ctx.lineTo(xL, yT);
    ctx.lineTo(xL + arm, yT);
    ctx.moveTo(xR - arm, yT);
    ctx.lineTo(xR, yT);
    ctx.lineTo(xR, yT + arm);
    ctx.moveTo(xL, yB - arm);
    ctx.lineTo(xL, yB);
    ctx.lineTo(xL + arm, yB);
    ctx.moveTo(xR - arm, yB);
    ctx.lineTo(xR, yB);
    ctx.lineTo(xR, yB - arm);
    ctx.stroke();

    // Compact SLOW-MO / 慢镜定格 indicator badge at bottom-left inside plot
    const smText = isUp ? '⚡ 慢镜放大 · 向上突刺!' : '⚡ 慢镜放大 · 向下突刺!';
    ctx.font = '900 16px "PingFang SC", sans-serif';
    const smW = Math.ceil(ctx.measureText(smText).width) + 22;
    const smH = 28;
    const smX = xL + 8;
    const smY = yB - smH - 6;
    drawRoundedRectPath(ctx, smX, smY, smW, smH, 6);
    ctx.fillStyle = isChroma ? '#0f172a' : 'rgba(8, 12, 24, 0.88)';
    ctx.fill();
    ctx.strokeStyle = primary;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = primary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(smText, smX + smW * 0.5, smY + smH * 0.5 + 0.5);
    ctx.restore();
  }

  // 2. Radial Spiderweb Glass Crack Fracture Lines anchored at exact wick impact tip (tipX, tipY)
  if (shatterAlive && state.crackRays.length > 0) {
    const grow = clamp(shatterElapsed / 115, 0, 1);
    const crackFade = shatterP > 0.62 ? Math.max(0, (1 - shatterP) / 0.38) : 1;
    const crackAlpha = crackFade * (0.94 + snapFlash * 0.06);

    ctx.save();
    ctx.translate(tipX, tipY);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Outer crystalline refraction halo (solid crisp prism stroke in chroma; luminous glow in dark)
    ctx.globalAlpha = crackAlpha * (isChroma ? 0.92 : 0.72);
    ctx.strokeStyle = isUp ? '#BAE6FD' : '#67E8F9';
    if (!isChroma) {
      ctx.shadowColor = primary;
      ctx.shadowBlur = 12 + snapFlash * 10;
    }

    for (const ray of state.crackRays) {
      ctx.lineWidth = ray.thickness + (isChroma ? 1.4 : 1.8);
      ctx.beginPath();
      const maxPt = ray.points.length - 1;
      for (let i = 0; i <= maxPt; i++) {
        const px = ray.points[i].dx * grow;
        const py = ray.points[i].dy * grow;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      if (ray.branch && grow > 0.45) {
        const bGrow = clamp((grow - 0.45) / 0.55, 0, 1);
        const orig = ray.points[ray.branch.fromIdx];
        ctx.moveTo(orig.dx * grow, orig.dy * grow);
        ctx.lineTo(
          orig.dx * grow + (ray.branch.endDx - orig.dx) * bGrow,
          orig.dy * grow + (ray.branch.endDy - orig.dy) * bGrow
        );
      }
      ctx.stroke();
    }

    // Concentric spiderweb cross-fracture rings connecting adjacent radial rays
    if (grow > 0.28) {
      const webGrow = clamp((grow - 0.28) / 0.72, 0, 1);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = isChroma ? '#E0F2FE' : 'rgba(224, 242, 254, 0.88)';
      ctx.shadowBlur = 0;
      ctx.beginPath();
      for (const ch of state.crackWebChords) {
        if (ch.ringIdx === 2 && webGrow < 0.65) continue;
        ctx.moveTo(ch.x1 * grow, ch.y1 * grow);
        ctx.lineTo(ch.x2 * grow, ch.y2 * grow);
      }
      ctx.stroke();
    }

    // Razor-sharp pure-white glass fracture core lines
    ctx.shadowBlur = 0;
    ctx.globalAlpha = crackAlpha;
    ctx.strokeStyle = '#FFFFFF';
    for (const ray of state.crackRays) {
      ctx.lineWidth = Math.max(1.0, ray.thickness * 0.62);
      ctx.beginPath();
      for (let i = 0; i < ray.points.length; i++) {
        const px = ray.points[i].dx * grow;
        const py = ray.points[i].dy * grow;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // White-hot crystalline shatter impact star right at the wick tip puncture center
    const coreR = (10 + Math.sin(Math.min(1, shatterP * 3.5) * Math.PI) * 14) * crackFade;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(2, coreR * 0.42), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 3. Pulsing Target-Lock Sniper Crosshair Ring around the wick tip during bullet-time hold
  if (bt > 0.04) {
    const pulse = 0.5 + 0.5 * Math.sin(now / 85);
    const lockR = 26 + (1 - bt) * 28 + pulse * 4;
    const rot = (now / 1000) * (isUp ? 2.1 : -2.1);

    ctx.save();
    ctx.translate(tipX, tipY);
    ctx.globalAlpha = bt * 0.95;

    // Outer segmented rotating ring
    ctx.save();
    ctx.rotate(rot);
    ctx.strokeStyle = primary;
    ctx.lineWidth = 2.4;
    ctx.setLineDash([14, 8]);
    if (!isChroma) {
      ctx.shadowColor = primary;
      ctx.shadowBlur = 12;
    }
    ctx.beginPath();
    ctx.arc(0, 0, lockR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Inner counter-rotating precision arc
    ctx.save();
    ctx.rotate(-rot * 1.4);
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([9, 10]);
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(8, lockR * 0.64), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // 4 crisp target-lock crosshair ticks
    ctx.setLineDash([]);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.0;
    const tIn = lockR * 0.52;
    const tOut = lockR + 9;
    ctx.beginPath();
    ctx.moveTo(-tOut, 0);
    ctx.lineTo(-tIn, 0);
    ctx.moveTo(tIn, 0);
    ctx.lineTo(tOut, 0);
    ctx.moveTo(0, -tOut);
    ctx.lineTo(0, -tIn);
    ctx.moveTo(0, tIn);
    ctx.lineTo(0, tOut);
    ctx.stroke();
    ctx.restore();
  }

  // 4. 28–36 Tumbling Prismatic Glass Shards with Specular Glint & Gravity (clipped inside plot rect)
  if (state.shards.length > 0) {
    ctx.save();
    for (const sh of state.shards) {
      if (sh.alpha <= 0.02) continue;
      // Map shard world pos through camera zoom transform so shards radiate seamlessly from zoomed tip
      const sx = camera.scale * sh.x + camera.tx;
      const sy = camera.scale * sh.y + camera.ty;
      if (sx < padLeft - 30 || sx > padLeft + plotW + 30 || sy < padTop - 30 || sy > padTop + priceH + 30) {
        continue;
      }

      const flipScaleY = Math.max(0.24, Math.abs(Math.cos(sh.flipPhase)));
      const glint = Math.pow(Math.max(0, Math.sin(sh.flipPhase * 2)), 4);

      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(sh.angle);
      ctx.scale(1, flipScaleY);
      ctx.globalAlpha = clamp(sh.alpha, 0, 1);

      ctx.beginPath();
      for (let v = 0; v < sh.verts.length; v++) {
        const pt = sh.verts[v];
        if (v === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();

      ctx.fillStyle = glint > 0.65 ? sh.specularColor : sh.fillColor;
      ctx.fill();
      ctx.strokeStyle = sh.edgeColor;
      ctx.lineWidth = isChroma ? 1.5 : 1.25;
      ctx.stroke();

      // Diagonal specular glass facet reflection streak
      if (sh.verts.length >= 3) {
        ctx.strokeStyle = sh.specularColor;
        ctx.globalAlpha = clamp(sh.alpha * (0.45 + glint * 0.55), 0, 1);
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.moveTo(sh.verts[0].x * 0.65, sh.verts[0].y * 0.65);
        ctx.lineTo(sh.verts[1].x * 0.55, sh.verts[1].y * 0.55);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  ctx.restore();
  return true;
}
