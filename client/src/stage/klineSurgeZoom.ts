import type { GameStateSnapshot, RoundPhase, StageEffectEvent } from '@livestock/shared';

export type SurgeZoomDirection = 'UP' | 'DOWN';
export type SurgeZoomPhase = 'IDLE' | 'ZOOM_IN' | 'HOLD' | 'ZOOM_OUT';

export interface SurgeZoomRenderState {
  active: boolean;
  phase: SurgeZoomPhase;
  /** 0..1 eased visual progress (0 = rest, 1 = peak focus) */
  progress: number;
  /** 0..1 smooth eased in-canvas camera zoom envelope (44+ bars -> 14 hero candles) */
  cameraZoom: number;
  dir: SurgeZoomDirection;
  /** Subtle symmetric GPU punch-in scale on the centered chart frame (1.0 .. <= 1.072) */
  scale: number;
  /** Vertical centering offset in 1080x1920 stage pixels (0 at rest, up to +65px at peak) */
  translateY: number;
  /** Cinema backdrop dimming opacity (0 .. 0.76) */
  dimOpacity: number;
  /** 0..1 intensity for directional energy flow visuals */
  speedLineIntensity: number;
  /** 0..1 real-time surge energy charge intensity tracking |liveDeltaPct| & progress */
  chargeIntensity: number;
  /** -1..+1 signed real-time smoothed velocity of live price change */
  chargeVelocity: number;
  /** Real-time signed percent move from anchorPrice (e.g. +2.4 or -2.4) */
  liveDeltaPct: number;
  /** Compliant electric arcade headline for floating cinema pill */
  badgeTitle: string;
  /** Real-time signed delta display without forbidden symbols (e.g. "+2.8" / "-2.8") */
  badgeDelta: string;
  /** True when triggered manually by host spectacle cue */
  isManual: boolean;
}

export interface SurgeZoomPriceSample {
  ts: number;
  price: number;
}

export interface SurgeZoomControllerState {
  phase: SurgeZoomPhase;
  dir: SurgeZoomDirection;
  isManual: boolean;
  phaseStartedAt: number;
  zoomStartedAt: number;
  holdDurationMs: number;
  lastAutoTriggeredAt: number;
  /** Monotonic timestamp of the most recent step() call */
  lastStepAt: number;
  /** Current smoothed normalized vertical position (0 = top, 1 = bottom) */
  trackedNormY: number;
  /** Latest target normalized vertical position from live bar */
  targetNormY: number;
  /** Pre-surge anchor price captured on trigger for real liveDelta & direction checks */
  anchorPrice: number;
  /** Peak favorable price achieved during this focus window for hold extension */
  peakPrice: number;
  /** Latest known live price, active candle open, and round changeAmount */
  lastPrice: number | null;
  lastActiveCandleOpen: number | null;
  lastChangeAmount: number;
  fallbackDelta: number | null;
  /** Smoothed real-time signed velocity (-1..+1) from recent price change per second */
  smoothedVelocity: number;
  /** Timestamp of the most recent live price movement ingested from snapshot */
  lastPriceTickAt: number;
  /** Rolling 8-second price history for fast velocity move detection */
  priceHistory: SurgeZoomPriceSample[];
  /** Seeded host spectacle feed guard so page refresh never replays old cues */
  seededHostFeed: boolean;
  lastHostSpectacleFeedId: string | null;
  /** Round & lifecycle guards */
  roundKey: string | null;
  lastRoundId: number | null;
  lastPhase: RoundPhase | null;
  paused: boolean;
  introActive: boolean;
}

export const SURGE_ZOOM_COOLDOWN_MS = 18_000;
export const SURGE_ZOOM_IN_MS = 420;
export const SURGE_ZOOM_HOLD_MS = 2_650;
export const SURGE_ZOOM_MAX_HOLD_MS = 3_900;
export const SURGE_ZOOM_OUT_MS = 850;
export const SURGE_ZOOM_MAX_TOTAL_MS = 5_200;

export const SURGE_ZOOM_BAR_THRESHOLD = 0.0125;
export const SURGE_ZOOM_WINDOW_THRESHOLD = 0.02;
export const SURGE_ZOOM_WINDOW_MS = 8_000;

export const SURGE_ZOOM_TARGET_SCALE = 1.06;
export const SURGE_ZOOM_HOLD_BREATH_AMP = 0.012;
export const SURGE_ZOOM_BASE_TRANSLATE_Y = 58;
export const SURGE_ZOOM_TRACK_CLAMP_Y = 7;
export const SURGE_ZOOM_MAX_DIM_OPACITY = 0.76;

export const SURGE_ZOOM_MIN_VISIBLE_BARS = 14;
export const SURGE_ZOOM_DIR_FLIP_PCT = 0.15;

export const SURGE_ZOOM_BADGE_UP = '🔥 买涨蓄能爆发';
export const SURGE_ZOOM_BADGE_DOWN = '⚡ 买跌势能下探';

const MAX_PRICE_HISTORY_SAMPLES = 160;
const MIN_LIVE_TICK_DELTA = 0.005;
const HOLD_EXTEND_STEP_PCT = 0.0035;
const HOLD_EXTEND_CHUNK_MS = 420;
const VELOCITY_FULL_SCALE_PCT_PER_SEC = 1.4;
const VELOCITY_STALE_DELAY_SEC = 0.28;
const VELOCITY_DECAY_RATE = 3.2;
const MAX_EFFECTIVE_HOLD_MS = Math.min(
  SURGE_ZOOM_MAX_HOLD_MS,
  SURGE_ZOOM_MAX_TOTAL_MS - SURGE_ZOOM_IN_MS - SURGE_ZOOM_OUT_MS
);

export const IDLE_SURGE_ZOOM_RENDER: Readonly<SurgeZoomRenderState> = Object.freeze({
  active: false,
  phase: 'IDLE',
  progress: 0,
  cameraZoom: 0,
  dir: 'UP',
  scale: 1,
  translateY: 0,
  dimOpacity: 0,
  speedLineIntensity: 0,
  chargeIntensity: 0,
  chargeVelocity: 0,
  liveDeltaPct: 0,
  badgeTitle: SURGE_ZOOM_BADGE_UP,
  badgeDelta: '',
  isManual: false,
});

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/** Snappy cubic ease-out: 1 - (1 - t)^3 */
export function easeOutCubic(t: number): number {
  const c = clamp(t, 0, 1);
  const inv = 1 - c;
  return 1 - inv * inv * inv;
}

/** Silky cubic ease-in-out for smooth return to 1.0 */
export function easeInOutCubic(t: number): number {
  const c = clamp(t, 0, 1);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

export function getSurgeZoomBadgeTitle(dir: SurgeZoomDirection): string {
  return dir === 'DOWN' ? SURGE_ZOOM_BADGE_DOWN : SURGE_ZOOM_BADGE_UP;
}

export function isActivePlayPhase(phase: RoundPhase | null | undefined): boolean {
  return phase === 'MORNING_SESSION' || phase === 'MIDDAY_EVENT' || phase === 'CLOSING_BELL';
}

function buildRoundKey(
  snapshot: Pick<GameStateSnapshot, 'roundId' | 'roundStartedAt' | 'stock'>
): string {
  return `${snapshot.roundId}:${snapshot.roundStartedAt ?? 0}:${snapshot.stock.code}`;
}

/**
 * Estimates the active bar's normalized vertical position (0 = top of plot, 1 = bottom of plot)
 * using the trailing zoomed window range.
 */
export function computeLiveCandleNormY(
  snapshot: Pick<
    GameStateSnapshot,
    'candles' | 'activeCandle' | 'currentPrice' | 'prevClose' | 'limitUpPrice' | 'limitDownPrice' | 'limitStatus'
  >
): number {
  const history = snapshot.candles ?? [];
  const visibleHistory = history.slice(-14);
  const active = snapshot.activeCandle;

  let minP = Number.POSITIVE_INFINITY;
  let maxP = Number.NEGATIVE_INFINITY;

  const includeCandle = (high: number, low: number) => {
    if (Number.isFinite(low) && low < minP) minP = low;
    if (Number.isFinite(high) && high > maxP) maxP = high;
  };

  for (let i = 0; i < visibleHistory.length; i++) {
    includeCandle(visibleHistory[i].high, visibleHistory[i].low);
  }
  if (active) {
    includeCandle(active.high, active.low);
  }
  const price = Number.isFinite(snapshot.currentPrice)
    ? snapshot.currentPrice
    : active?.close ?? snapshot.prevClose;
  if (Number.isFinite(price)) {
    includeCandle(price, price);
  }

  if (!Number.isFinite(minP) || !Number.isFinite(maxP)) {
    return 0.5;
  }

  const refBase =
    Number.isFinite(snapshot.prevClose) && snapshot.prevClose > 0
      ? snapshot.prevClose
      : Math.max(1, price);
  const paddedSpan = Math.max(maxP - minP, refBase * 0.01);
  const yMin = minP - paddedSpan * 0.09;
  const yMax = maxP + paddedSpan * 0.09;

  return clamp((yMax - price) / Math.max(0.0001, yMax - yMin), 0, 1);
}

export function createSurgeZoomController(): SurgeZoomControllerState {
  return {
    phase: 'IDLE',
    dir: 'UP',
    isManual: false,
    phaseStartedAt: 0,
    zoomStartedAt: 0,
    holdDurationMs: SURGE_ZOOM_HOLD_MS,
    lastAutoTriggeredAt: Number.NEGATIVE_INFINITY,
    lastStepAt: 0,
    trackedNormY: 0.5,
    targetNormY: 0.5,
    anchorPrice: 0,
    peakPrice: 0,
    lastPrice: null,
    lastActiveCandleOpen: null,
    lastChangeAmount: 0,
    fallbackDelta: null,
    smoothedVelocity: 0,
    lastPriceTickAt: 0,
    priceHistory: [],
    seededHostFeed: false,
    lastHostSpectacleFeedId: null,
    roundKey: null,
    lastRoundId: null,
    lastPhase: null,
    paused: false,
    introActive: false,
  };
}

export function abortSurgeZoom(
  state: SurgeZoomControllerState,
  clearHistory = false
): void {
  state.phase = 'IDLE';
  state.isManual = false;
  state.phaseStartedAt = 0;
  state.zoomStartedAt = 0;
  state.holdDurationMs = SURGE_ZOOM_HOLD_MS;
  state.trackedNormY = 0.5;
  state.fallbackDelta = null;
  state.smoothedVelocity = 0;
  if (clearHistory) {
    state.priceHistory = [];
    state.lastPrice = null;
    state.lastActiveCandleOpen = null;
    state.anchorPrice = 0;
    state.peakPrice = 0;
    state.targetNormY = 0.5;
    state.lastPriceTickAt = 0;
    state.seededHostFeed = false;
    state.lastHostSpectacleFeedId = null;
  }
}

export function setSurgeZoomIntroActive(
  state: SurgeZoomControllerState,
  introActive: boolean
): void {
  state.introActive = introActive;
  if (introActive && state.phase !== 'IDLE') {
    abortSurgeZoom(state, false);
  }
}

function canTriggerZoomNow(
  state: SurgeZoomControllerState,
  nowMs: number,
  isManual: boolean
): boolean {
  if (state.introActive) return false;
  if (state.lastPhase !== null && !isActivePlayPhase(state.lastPhase)) return false;

  if (isManual) {
    // Manual host cue bypasses cooldown and can re-trigger cleanly during active play
    return true;
  }

  if (state.paused) return false;
  if (state.phase !== 'IDLE') return false;
  if (nowMs - state.lastAutoTriggeredAt < SURGE_ZOOM_COOLDOWN_MS) return false;
  return true;
}

function resolveSwingAnchorPrice(
  state: SurgeZoomControllerState,
  dir: SurgeZoomDirection,
  explicitAnchor?: number
): number {
  if (explicitAnchor !== undefined && Number.isFinite(explicitAnchor) && explicitAnchor > 0) {
    return explicitAnchor;
  }

  const currentPrice = state.lastPrice;
  const openPrice =
    state.lastActiveCandleOpen !== null &&
    Number.isFinite(state.lastActiveCandleOpen) &&
    state.lastActiveCandleOpen > 0
      ? state.lastActiveCandleOpen
      : null;

  if (currentPrice !== null && Number.isFinite(currentPrice) && currentPrice > 0) {
    // 1. Prefer live candle open ONLY when the active bar already shows real displacement IN `dir`
    //    (prevents manual SURGE_ZOOM_DOWN on a green bar from flipping to UP on frame 1).
    if (openPrice !== null) {
      const alignedDelta = dir === 'UP' ? currentPrice - openPrice : openPrice - currentPrice;
      const alignedOpenPct = (alignedDelta / Math.max(1, openPrice)) * 100;
      if (alignedOpenPct >= SURGE_ZOOM_DIR_FLIP_PCT) {
        return openPrice;
      }
    }

    // 2. Otherwise inspect recent 8-second swing extreme in the trigger direction
    let minIn8s = Number.POSITIVE_INFINITY;
    let maxIn8s = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < state.priceHistory.length; i++) {
      const p = state.priceHistory[i].price;
      if (p < minIn8s) minIn8s = p;
      if (p > maxIn8s) maxIn8s = p;
    }

    if (dir === 'UP' && Number.isFinite(minIn8s) && minIn8s > 0 && currentPrice > minIn8s) {
      const swingPct = ((currentPrice - minIn8s) / Math.max(1, minIn8s)) * 100;
      if (swingPct >= SURGE_ZOOM_DIR_FLIP_PCT) {
        return minIn8s;
      }
    } else if (
      dir === 'DOWN' &&
      Number.isFinite(maxIn8s) &&
      maxIn8s > 0 &&
      currentPrice < maxIn8s
    ) {
      const swingPct = ((maxIn8s - currentPrice) / Math.max(1, maxIn8s)) * 100;
      if (swingPct >= SURGE_ZOOM_DIR_FLIP_PCT) {
        return maxIn8s;
      }
    }

    // 3. If openPrice contradicts `dir` by >= flip threshold, anchor at currentPrice so manual
    //    SURGE_ZOOM_DOWN / SURGE_ZOOM_UP plays in the requested direction until live price
    //    subsequently moves >= 0.15% opposite after trigger.
    if (openPrice !== null) {
      const oppositeDelta = dir === 'UP' ? openPrice - currentPrice : currentPrice - openPrice;
      const oppositePct = (oppositeDelta / Math.max(1, openPrice)) * 100;
      if (oppositePct >= SURGE_ZOOM_DIR_FLIP_PCT) {
        return currentPrice;
      }
      return openPrice;
    }

    return currentPrice;
  }

  return openPrice ?? 0;
}

function startZoom(
  state: SurgeZoomControllerState,
  params: {
    dir: SurgeZoomDirection;
    nowMs: number;
    isManual: boolean;
    anchorPrice?: number;
    fallbackDelta?: number | null;
  }
): boolean {
  const { dir, nowMs, isManual, anchorPrice, fallbackDelta } = params;
  if (!canTriggerZoomNow(state, nowMs, isManual)) {
    return false;
  }

  const resolvedAnchor = resolveSwingAnchorPrice(state, dir, anchorPrice);
  const currentPrice = state.lastPrice ?? resolvedAnchor;

  state.phase = 'ZOOM_IN';
  state.dir = dir;
  state.isManual = isManual;
  state.phaseStartedAt = nowMs;
  state.zoomStartedAt = nowMs;
  state.holdDurationMs = SURGE_ZOOM_HOLD_MS;
  state.lastStepAt = nowMs;
  state.trackedNormY = state.targetNormY;
  state.anchorPrice = resolvedAnchor;
  state.peakPrice = currentPrice;
  state.fallbackDelta =
    fallbackDelta !== undefined && fallbackDelta !== null && Number.isFinite(fallbackDelta)
      ? fallbackDelta
      : null;

  if (!isManual) {
    state.lastAutoTriggeredAt = nowMs;
  }
  return true;
}

function maybeExtendHoldForContinuation(
  state: SurgeZoomControllerState,
  currentPrice: number
): void {
  if (state.phase !== 'ZOOM_IN' && state.phase !== 'HOLD') return;
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) return;

  const refBase = Math.max(0.01, state.anchorPrice > 0 ? state.anchorPrice : currentPrice);
  if (state.dir === 'UP') {
    const extraMovePct = (currentPrice - state.peakPrice) / refBase;
    if (extraMovePct >= HOLD_EXTEND_STEP_PCT) {
      state.peakPrice = currentPrice;
      state.holdDurationMs = Math.min(
        MAX_EFFECTIVE_HOLD_MS,
        state.holdDurationMs + HOLD_EXTEND_CHUNK_MS
      );
    }
  } else {
    const extraMovePct = (state.peakPrice - currentPrice) / refBase;
    if (extraMovePct >= HOLD_EXTEND_STEP_PCT) {
      state.peakPrice = currentPrice;
      state.holdDurationMs = Math.min(
        MAX_EFFECTIVE_HOLD_MS,
        state.holdDurationMs + HOLD_EXTEND_CHUNK_MS
      );
    }
  }
}

function updateLiveVelocityFromSnapshot(
  state: SurgeZoomControllerState,
  price: number,
  prevPrice: number | null,
  prevSampleTs: number | null,
  nowMs: number
): void {
  if (prevPrice === null || !Number.isFinite(prevPrice) || prevPrice <= 0) {
    state.smoothedVelocity = 0;
    state.lastPriceTickAt = nowMs;
    return;
  }

  const tickDelta = price - prevPrice;
  if (Math.abs(tickDelta) < MIN_LIVE_TICK_DELTA) {
    // Price flat on this snapshot: gently bleed velocity toward 0
    state.smoothedVelocity *= 0.65;
    if (Math.abs(state.smoothedVelocity) < 0.01) {
      state.smoothedVelocity = 0;
    }
    return;
  }

  // Prefer a ~0.4s..1.4s lookback sample for smooth sustained velocity, falling back to immediate tick
  let refPrice = prevPrice;
  let refTs = prevSampleTs ?? nowMs - 250;
  for (let i = state.priceHistory.length - 1; i >= 0; i--) {
    const sample = state.priceHistory[i];
    const ageMs = nowMs - sample.ts;
    if (ageMs >= 220 && ageMs <= 1400) {
      refPrice = sample.price;
      refTs = sample.ts;
      break;
    }
  }

  const dtWindowSec = Math.max(0.18, (nowMs - refTs) / 1000);
  const windowPctPerSec = ((price - refPrice) / Math.max(1, refPrice)) * 100 / dtWindowSec;
  const dtTickSec = Math.max(0.15, prevSampleTs !== null ? (nowMs - prevSampleTs) / 1000 : 0.25);
  const tickPctPerSec = (tickDelta / Math.max(1, prevPrice)) * 100 / dtTickSec;

  // Blend instantaneous impulse with short rolling velocity so reversals register immediately
  const combinedPctPerSec =
    windowPctPerSec * tickPctPerSec < 0
      ? tickPctPerSec
      : tickPctPerSec * 0.58 + windowPctPerSec * 0.42;

  const rawVelocity = clamp(combinedPctPerSec / VELOCITY_FULL_SCALE_PCT_PER_SEC, -1, 1);
  const blendAlpha = rawVelocity * state.smoothedVelocity < 0 ? 0.68 : 0.45;
  state.smoothedVelocity = clamp(
    state.smoothedVelocity + (rawVelocity - state.smoothedVelocity) * blendAlpha,
    -1,
    1
  );
  state.lastPriceTickAt = nowMs;
}

function detectHostBreakSpectacleDirection(
  state: SurgeZoomControllerState,
  snapshot: GameStateSnapshot
): SurgeZoomDirection | null {
  const feed = snapshot.tradeFeed;
  if (!Array.isArray(feed) || feed.length === 0) {
    if (!state.seededHostFeed) {
      state.seededHostFeed = true;
    }
    return null;
  }

  let newestHostBreak: { id: string; dir: SurgeZoomDirection } | null = null;
  const scanCount = Math.min(feed.length, 6);
  for (let i = 0; i < scanCount; i++) {
    const item = feed[i];
    if (!item || item.userId !== 'host' || item.kind !== 'EVENT') continue;
    if (/刷新最高能量/.test(item.message)) {
      newestHostBreak = { id: item.id, dir: 'UP' };
      break;
    }
    if (/刷新最低谷值/.test(item.message)) {
      newestHostBreak = { id: item.id, dir: 'DOWN' };
      break;
    }
  }

  if (!state.seededHostFeed) {
    state.seededHostFeed = true;
    state.lastHostSpectacleFeedId = newestHostBreak?.id ?? null;
    return null;
  }

  if (!newestHostBreak || newestHostBreak.id === state.lastHostSpectacleFeedId) {
    return null;
  }

  state.lastHostSpectacleFeedId = newestHostBreak.id;
  return newestHostBreak.dir;
}

/**
 * Ingests a live `GameStateSnapshot` to evaluate abort guards, update rolling 8s history & velocity,
 * detect host BREAK_HIGH/BREAK_LOW cues, extend active hold on continuation, and check auto thresholds.
 * Returns `true` if a new focus zoom just started on this snapshot.
 */
export function ingestSurgeZoomSnapshot(
  state: SurgeZoomControllerState,
  snapshot: GameStateSnapshot,
  nowMs: number
): boolean {
  const nextRoundKey = buildRoundKey(snapshot);
  const roundChanged =
    (state.lastRoundId !== null && state.lastRoundId !== snapshot.roundId) ||
    (state.roundKey !== null && state.roundKey !== nextRoundKey);

  state.lastRoundId = snapshot.roundId;
  state.roundKey = nextRoundKey;
  state.lastPhase = snapshot.phase;
  state.paused = Boolean(snapshot.paused);
  state.lastChangeAmount = Number.isFinite(snapshot.changeAmount) ? snapshot.changeAmount : 0;

  // Immediate hard abort & history reset on non-active phases or round switches
  if (roundChanged || !isActivePlayPhase(snapshot.phase)) {
    abortSurgeZoom(state, true);
    if (Number.isFinite(snapshot.currentPrice) && snapshot.currentPrice > 0) {
      state.lastPrice = snapshot.currentPrice;
    }
    if (
      snapshot.activeCandle &&
      Number.isFinite(snapshot.activeCandle.open) &&
      snapshot.activeCandle.open > 0
    ) {
      state.lastActiveCandleOpen = snapshot.activeCandle.open;
    }
    detectHostBreakSpectacleDirection(state, snapshot);
    return false;
  }

  if (state.introActive) {
    abortSurgeZoom(state, false);
    if (Number.isFinite(snapshot.currentPrice) && snapshot.currentPrice > 0) {
      state.lastPrice = snapshot.currentPrice;
    }
    if (
      snapshot.activeCandle &&
      Number.isFinite(snapshot.activeCandle.open) &&
      snapshot.activeCandle.open > 0
    ) {
      state.lastActiveCandleOpen = snapshot.activeCandle.open;
    }
    detectHostBreakSpectacleDirection(state, snapshot);
    return false;
  }

  const price = snapshot.currentPrice;
  if (!Number.isFinite(price) || price <= 0) {
    return false;
  }

  state.targetNormY = computeLiveCandleNormY(snapshot);
  const activeBar = snapshot.activeCandle;
  if (activeBar && Number.isFinite(activeBar.open) && activeBar.open > 0) {
    state.lastActiveCandleOpen = activeBar.open;
  }

  // Guard against clock rewind in tests or browser sleep
  const history = state.priceHistory;
  if (history.length > 0 && nowMs < history[history.length - 1].ts) {
    state.priceHistory = [];
  }

  // Prune samples older than 8 seconds
  const cutoff = nowMs - SURGE_ZOOM_WINDOW_MS;
  while (state.priceHistory.length > 0 && state.priceHistory[0].ts < cutoff) {
    state.priceHistory.shift();
  }

  const prevPrice = state.lastPrice;
  const prevSampleTs =
    state.priceHistory.length > 0
      ? state.priceHistory[state.priceHistory.length - 1].ts
      : null;
  const liveTickDelta = prevPrice !== null ? price - prevPrice : 0;
  const hasMeaningfulLiveChange =
    prevPrice !== null && Math.abs(liveTickDelta) >= MIN_LIVE_TICK_DELTA;

  // Find rolling 8s extremes BEFORE appending current price
  let minIn8s = Number.POSITIVE_INFINITY;
  let maxIn8s = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < state.priceHistory.length; i++) {
    const p = state.priceHistory[i].price;
    if (p < minIn8s) minIn8s = p;
    if (p > maxIn8s) maxIn8s = p;
  }

  // Update real-time smoothed velocity BEFORE pushing new price sample
  updateLiveVelocityFromSnapshot(state, price, prevPrice, prevSampleTs, nowMs);

  // Record current sample into rolling 8s window (deduplicate tight identical samples)
  const lastSample = state.priceHistory[state.priceHistory.length - 1];
  if (!lastSample || Math.abs(lastSample.price - price) >= 0.001 || nowMs - lastSample.ts >= 120) {
    state.priceHistory.push({ ts: nowMs, price });
    if (state.priceHistory.length > MAX_PRICE_HISTORY_SAMPLES) {
      state.priceHistory.splice(0, state.priceHistory.length - MAX_PRICE_HISTORY_SAMPLES);
    }
  }
  state.lastPrice = price;

  // Host director BREAK_HIGH / BREAK_LOW spectacle cue: immediate manual cinema focus!
  const hostBreakDir = detectHostBreakSpectacleDirection(state, snapshot);
  if (hostBreakDir) {
    const openCandidate =
      activeBar && Number.isFinite(activeBar.open) && activeBar.open > 0
        ? activeBar.open
        : price;
    let anchor = openCandidate;
    if (hostBreakDir === 'UP') {
      const candidates = [openCandidate, prevPrice, Number.isFinite(minIn8s) ? minIn8s : null].filter(
        (v): v is number => v !== null && Number.isFinite(v) && v > 0 && v < price
      );
      if (candidates.length > 0) {
        // Prefer pre-jump price / candle open; widen to 8s swing if immediate jump was narrow
        const immediateAnchor = Math.min(
          openCandidate < price ? openCandidate : price,
          prevPrice !== null && prevPrice < price ? prevPrice : price
        );
        const immPct = ((price - immediateAnchor) / Math.max(1, immediateAnchor)) * 100;
        anchor =
          immPct >= SURGE_ZOOM_DIR_FLIP_PCT ? immediateAnchor : Math.min(...candidates);
      }
    } else {
      const candidates = [openCandidate, prevPrice, Number.isFinite(maxIn8s) ? maxIn8s : null].filter(
        (v): v is number => v !== null && Number.isFinite(v) && v > 0 && v > price
      );
      if (candidates.length > 0) {
        const immediateAnchor = Math.max(
          openCandidate > price ? openCandidate : price,
          prevPrice !== null && prevPrice > price ? prevPrice : price
        );
        const immPct = ((immediateAnchor - price) / Math.max(1, immediateAnchor)) * 100;
        anchor =
          immPct >= SURGE_ZOOM_DIR_FLIP_PCT ? immediateAnchor : Math.max(...candidates);
      }
    }

    return startZoom(state, {
      dir: hostBreakDir,
      nowMs,
      isManual: true,
      anchorPrice: anchor,
    });
  }

  if (state.paused) {
    return false;
  }

  // If already focused, optionally extend HOLD when the move accelerates further in same direction
  if (state.phase === 'ZOOM_IN' || state.phase === 'HOLD') {
    maybeExtendHoldForContinuation(state, price);
    return false;
  }

  // Auto-trigger Check 1: Single active bar explosive body move (|close - open| / open >= 1.25%)
  if (
    activeBar &&
    Number.isFinite(activeBar.open) &&
    activeBar.open > 0 &&
    Number.isFinite(activeBar.close) &&
    hasMeaningfulLiveChange
  ) {
    const barDelta = activeBar.close - activeBar.open;
    const barMovePct = Math.abs(barDelta) / activeBar.open;
    const movingWithBar = barDelta * liveTickDelta > 0;
    if (barMovePct >= SURGE_ZOOM_BAR_THRESHOLD && movingWithBar) {
      const dir: SurgeZoomDirection = barDelta >= 0 ? 'UP' : 'DOWN';
      return startZoom(state, {
        dir,
        nowMs,
        isManual: false,
        anchorPrice: activeBar.open,
      });
    }
  }

  // Auto-trigger Check 2: Fast rolling 8-second window move (|price - minOrMaxInLast8s| / base >= 2.0%)
  if (hasMeaningfulLiveChange && Number.isFinite(minIn8s) && Number.isFinite(maxIn8s)) {
    const upPct = minIn8s > 0 ? (price - minIn8s) / minIn8s : 0;
    const downPct = maxIn8s > 0 ? (maxIn8s - price) / maxIn8s : 0;

    if (upPct >= SURGE_ZOOM_WINDOW_THRESHOLD && upPct >= downPct && liveTickDelta > 0) {
      return startZoom(state, {
        dir: 'UP',
        nowMs,
        isManual: false,
        anchorPrice: minIn8s,
      });
    }
    if (downPct >= SURGE_ZOOM_WINDOW_THRESHOLD && downPct > upPct && liveTickDelta < 0) {
      return startZoom(state, {
        dir: 'DOWN',
        nowMs,
        isManual: false,
        anchorPrice: maxIn8s,
      });
    }
  }

  return false;
}

/**
 * Engages cinema camera focus automatically when a session NEW_HIGH or NEW_LOW record breaks.
 * Obeys the standard automatic cooldown and anchors to the pre-break swing base.
 */
export function ingestSurgeZoomRecordBreak(
  state: SurgeZoomControllerState,
  recordKind: 'NEW_HIGH' | 'NEW_LOW',
  nowMs: number
): boolean {
  const dir: SurgeZoomDirection = recordKind === 'NEW_LOW' ? 'DOWN' : 'UP';
  return startZoom(state, {
    dir,
    nowMs,
    isManual: false,
  });
}

function resolveEffectDirection(
  effect: StageEffectEvent,
  fallbackChangeAmount: number
): SurgeZoomDirection {
  const metaDir = effect.meta?.dir;
  if (metaDir === 'DOWN') return 'DOWN';
  if (metaDir === 'UP') return 'UP';

  if (effect.type === 'LIMIT_UP_SEAL') return 'UP';
  if (effect.type === 'LIMIT_DOWN_SEAL') return 'DOWN';

  if (effect.type === 'LIQUIDATION_BURST') {
    const netMovePts = effect.meta?.netMovePts;
    if (
      typeof netMovePts === 'number' &&
      Number.isFinite(netMovePts) &&
      Math.abs(netMovePts) > 0.001
    ) {
      return netMovePts < 0 ? 'DOWN' : 'UP';
    }
    const wipedSide = effect.meta?.wipedSide;
    if (wipedSide === 'LONG') return 'DOWN';
    if (wipedSide === 'SHORT') return 'UP';
    if (effect.side === 'SHORT') return 'DOWN';
    if (effect.side === 'LONG') return 'UP';
  }

  const driftPct = effect.meta?.driftPct;
  if (typeof driftPct === 'number' && Number.isFinite(driftPct) && driftPct !== 0) {
    return driftPct < 0 ? 'DOWN' : 'UP';
  }

  const category = effect.meta?.category;
  if (category === 'BEAR') return 'DOWN';
  if (category === 'BULL' || category === 'RESCUE') return 'UP';

  if (effect.side === 'SHORT') return 'DOWN';
  if (effect.side === 'LONG') return 'UP';

  return fallbackChangeAmount < 0 ? 'DOWN' : 'UP';
}

function extractFallbackDelta(effect: StageEffectEvent, dir: SurgeZoomDirection): number | null {
  const metaDeltaPct = effect.meta?.deltaPct;
  if (typeof metaDeltaPct === 'number' && Number.isFinite(metaDeltaPct) && metaDeltaPct !== 0) {
    return dir === 'DOWN' ? -Math.abs(metaDeltaPct) : Math.abs(metaDeltaPct);
  }
  const netMovePts = effect.meta?.netMovePts;
  if (typeof netMovePts === 'number' && Number.isFinite(netMovePts) && Math.abs(netMovePts) >= 0.1) {
    return dir === 'DOWN' ? -Math.abs(netMovePts) : Math.abs(netMovePts);
  }
  return null;
}

/**
 * Evaluates a live `StageEffectEvent` for manual `SURGE_ZOOM` (bypasses cooldown) or
 * high-drama automatic triggers (`LIMIT_UP_SEAL`, `LIMIT_DOWN_SEAL`, `LIQUIDATION_BURST`,
 * or strong `MARKET_EVENT` with severity `EPIC`/`CRITICAL`/`EXTREME`).
 * Returns `true` if a focus zoom was triggered.
 */
export function ingestSurgeZoomEffect(
  state: SurgeZoomControllerState,
  effect: StageEffectEvent,
  nowMs: number
): boolean {
  const effectType = effect.type as string;

  // Manual Host Spectacle trigger: bypasses cooldown!
  if (effectType === 'SURGE_ZOOM') {
    const dir: SurgeZoomDirection = effect.meta?.dir === 'DOWN' ? 'DOWN' : 'UP';
    return startZoom(state, {
      dir,
      nowMs,
      isManual: true,
      fallbackDelta: extractFallbackDelta(effect, dir),
    });
  }

  // High-drama automatic stage effects
  if (effect.type === 'LIMIT_UP_SEAL') {
    return startZoom(state, {
      dir: 'UP',
      nowMs,
      isManual: false,
      fallbackDelta: extractFallbackDelta(effect, 'UP'),
    });
  }

  if (effect.type === 'LIMIT_DOWN_SEAL') {
    return startZoom(state, {
      dir: 'DOWN',
      nowMs,
      isManual: false,
      fallbackDelta: extractFallbackDelta(effect, 'DOWN'),
    });
  }

  if (effect.type === 'LIQUIDATION_BURST') {
    const dir = resolveEffectDirection(effect, state.lastChangeAmount);
    return startZoom(state, {
      dir,
      nowMs,
      isManual: false,
      fallbackDelta: extractFallbackDelta(effect, dir),
    });
  }

  if (effect.type === 'MARKET_EVENT') {
    const sev = effect.severity as string | undefined;
    const isHighDramaSeverity = sev === 'EPIC' || sev === 'CRITICAL' || sev === 'EXTREME';
    const isFreeze = effect.meta?.category === 'FREEZE';
    if (isHighDramaSeverity && !isFreeze) {
      const dir = resolveEffectDirection(effect, state.lastChangeAmount);
      return startZoom(state, {
        dir,
        nowMs,
        isManual: false,
        fallbackDelta: extractFallbackDelta(effect, dir),
      });
    }
  }

  return false;
}

function formatLiveBadgeDelta(params: {
  state: SurgeZoomControllerState;
  dir: SurgeZoomDirection;
  hasValidAnchor: boolean;
  liveDelta: number;
  liveDeltaPct: number;
}): string {
  const { state, dir, hasValidAnchor, liveDelta, liveDeltaPct } = params;
  const sign = dir === 'DOWN' ? -1 : 1;

  // 1. Whenever live displacement >= 0.15%, ALWAYS display the exact real live delta (zero fake signs!)
  if (hasValidAnchor && Math.abs(liveDeltaPct) >= SURGE_ZOOM_DIR_FLIP_PCT) {
    const absVal = Math.max(0.1, Math.abs(liveDelta));
    return `${liveDelta >= 0 ? '+' : '-'}${(absVal + 1e-9).toFixed(1)}`;
  }

  // 2. If liveDelta is momentarily near 0 (< 0.15%), only display aligned real move or manual cue fallback
  if (hasValidAnchor && liveDelta * sign >= 0.1) {
    return `${sign > 0 ? '+' : '-'}${Math.abs(liveDelta).toFixed(1)}`;
  }

  if (Number.isFinite(state.lastChangeAmount) && state.lastChangeAmount * sign >= 0.1) {
    return `${sign > 0 ? '+' : '-'}${Math.abs(state.lastChangeAmount).toFixed(1)}`;
  }

  if (state.fallbackDelta !== null && Math.abs(state.fallbackDelta) >= 0.1) {
    return `${sign > 0 ? '+' : '-'}${Math.abs(state.fallbackDelta).toFixed(1)}`;
  }

  return '';
}

/**
 * Smoothly dampens internal PinBarBulletTime camera zoom scale toward 1.0 whenever
 * native cinema camera zoom is active (`cameraZoom > 0.05` or `progress > 0.05`) so zooms never fight.
 */
export function dampenPinbarScaleForSurgeZoom(
  rawScale: number,
  surgeZoom: Pick<SurgeZoomRenderState, 'active' | 'progress'> & { cameraZoom?: number }
): number {
  if (!Number.isFinite(rawScale) || rawScale <= 1.0005) return 1;
  const zoomLevel = Math.max(surgeZoom.progress, surgeZoom.cameraZoom ?? 0);
  if (!surgeZoom.active || zoomLevel <= 0.05) return rawScale;
  const damp = clamp(1 - (zoomLevel - 0.05) / 0.25, 0, 1);
  return 1 + (rawScale - 1) * damp;
}

/**
 * Advances the 60fps cinema camera choreography to `nowMs` and returns the deterministic render state
 * for direct DOM ref mutation, native in-canvas camera zoom, and real-time continuous charge audio.
 * Guaranteed hard duration cap (<= 5.2s), exact return to `scale === 1, cameraZoom === 0, translateY === 0`,
 * and 100% live candle direction & delta consistency.
 */
export function stepSurgeZoom(
  state: SurgeZoomControllerState,
  nowMs: number,
  liveCandleNormYOverride?: number
): SurgeZoomRenderState {
  if (state.introActive || (state.lastPhase !== null && !isActivePlayPhase(state.lastPhase))) {
    if (state.phase !== 'IDLE') {
      abortSurgeZoom(state, false);
    }
    return IDLE_SURGE_ZOOM_RENDER;
  }

  if (state.phase === 'IDLE') {
    state.lastStepAt = nowMs;
    return IDLE_SURGE_ZOOM_RENDER;
  }

  const dtSec =
    state.lastStepAt > 0 && nowMs >= state.lastStepAt
      ? Math.min(0.1, (nowMs - state.lastStepAt) / 1000)
      : 0;
  state.lastStepAt = nowMs;

  if (liveCandleNormYOverride !== undefined && Number.isFinite(liveCandleNormYOverride)) {
    state.targetNormY = clamp(liveCandleNormYOverride, 0, 1);
  }

  // Smooth exponential vertical tracking so live bar stays centered cleanly
  if (dtSec > 0) {
    const trackAlpha = 1 - Math.exp(-7.5 * dtSec);
    state.trackedNormY += (state.targetNormY - state.trackedNormY) * trackAlpha;

    // Naturally bleed live velocity toward 0 whenever the candle pauses/stalls
    const staleSec =
      state.lastPriceTickAt > 0 && nowMs >= state.lastPriceTickAt
        ? (nowMs - state.lastPriceTickAt) / 1000
        : 0;
    if (staleSec > VELOCITY_STALE_DELAY_SEC && state.smoothedVelocity !== 0) {
      state.smoothedVelocity *= Math.exp(-VELOCITY_DECAY_RATE * dtSec);
      if (Math.abs(state.smoothedVelocity) < 0.008) {
        state.smoothedVelocity = 0;
      }
    }
  } else {
    state.trackedNormY = state.targetNormY;
  }

  const totalElapsed = Math.max(0, nowMs - state.zoomStartedAt);
  const clampedHoldMs = clamp(state.holdDurationMs, SURGE_ZOOM_HOLD_MS, MAX_EFFECTIVE_HOLD_MS);
  const zoomInEnd = SURGE_ZOOM_IN_MS;
  const holdEnd = zoomInEnd + clampedHoldMs;
  const totalEnd = Math.min(SURGE_ZOOM_MAX_TOTAL_MS, holdEnd + SURGE_ZOOM_OUT_MS);
  const effectiveZoomOutMs = Math.max(1, totalEnd - holdEnd);

  let easedProgress = 0;
  let breathBonus = 0;
  let speedLineIntensity = 0;

  if (totalElapsed < zoomInEnd) {
    if (state.phase !== 'ZOOM_IN') {
      state.phaseStartedAt = state.zoomStartedAt;
    }
    state.phase = 'ZOOM_IN';
    const rawT = totalElapsed / SURGE_ZOOM_IN_MS;
    easedProgress = easeOutCubic(rawT);
    speedLineIntensity = clamp(easedProgress * 1.08, 0, 1);
  } else if (totalElapsed < holdEnd) {
    if (state.phase !== 'HOLD') {
      state.phaseStartedAt = state.zoomStartedAt + zoomInEnd;
    }
    state.phase = 'HOLD';
    easedProgress = 1;
    const holdElapsed = totalElapsed - zoomInEnd;
    // Ultra-subtle cinema breathing during HOLD (+0.00..+0.012) with zero corner clipping
    const breathWave = 0.5 - 0.5 * Math.cos((holdElapsed / 740) * Math.PI);
    const holdFade =
      holdElapsed > clampedHoldMs - 260
        ? clamp((clampedHoldMs - holdElapsed) / 260, 0, 1)
        : 1;
    breathBonus = SURGE_ZOOM_HOLD_BREATH_AMP * breathWave * holdFade;
    speedLineIntensity = 0.82 + 0.18 * breathWave;
  } else if (totalElapsed < totalEnd) {
    if (state.phase !== 'ZOOM_OUT') {
      state.phaseStartedAt = state.zoomStartedAt + holdEnd;
    }
    state.phase = 'ZOOM_OUT';
    const outT = (totalElapsed - holdEnd) / effectiveZoomOutMs;
    easedProgress = 1 - easeInOutCubic(outT);
    speedLineIntensity = clamp(easedProgress * 0.85, 0, 1);
  } else {
    state.phase = 'IDLE';
    state.phaseStartedAt = nowMs;
    state.isManual = false;
    state.fallbackDelta = null;
    state.smoothedVelocity = 0;
    return IDLE_SURGE_ZOOM_RENDER;
  }

  // Real-time live delta & dynamic direction synchronization (NEVER display a mismatched sign!)
  const currentPrice = state.lastPrice;
  const hasValidAnchor =
    currentPrice !== null &&
    Number.isFinite(currentPrice) &&
    state.anchorPrice > 0 &&
    Number.isFinite(state.anchorPrice);

  const liveDelta = hasValidAnchor ? currentPrice - state.anchorPrice : 0;
  const liveDeltaPct = hasValidAnchor
    ? (liveDelta / Math.max(1, state.anchorPrice)) * 100
    : 0;

  if (hasValidAnchor && Math.abs(liveDeltaPct) >= SURGE_ZOOM_DIR_FLIP_PCT) {
    const liveDir: SurgeZoomDirection = liveDelta >= 0 ? 'UP' : 'DOWN';
    if (liveDir !== state.dir) {
      state.dir = liveDir;
      state.peakPrice = currentPrice;
    }
  }

  const absDeltaPct = Math.abs(liveDeltaPct);
  const magIntensity =
    absDeltaPct <= 0.3
      ? (absDeltaPct / 0.3) * 0.22
      : 0.22 + clamp((absDeltaPct - 0.3) / (3.5 - 0.3), 0, 1) * 0.78;
  const manualNearZeroFloor =
    state.isManual && absDeltaPct < SURGE_ZOOM_DIR_FLIP_PCT && state.fallbackDelta !== null
      ? clamp(Math.abs(state.fallbackDelta) / 4.5, 0.22, 0.55)
      : 0;
  const dirSign = state.dir === 'DOWN' ? -1 : 1;
  const alignedVelocityBoost =
    state.smoothedVelocity * dirSign > 0 ? Math.abs(state.smoothedVelocity) * 0.14 : 0;
  const chargeIntensity = clamp(
    (Math.max(magIntensity, manualNearZeroFloor) * (0.28 + 0.72 * easedProgress) +
      alignedVelocityBoost * easedProgress) *
      clamp(easedProgress * 1.4, 0, 1),
    0,
    1
  );

  const cameraZoom = easedProgress;
  const baseScale = 1 + (SURGE_ZOOM_TARGET_SCALE - 1) * easedProgress;
  const scale = baseScale + breathBonus;

  // Symmetric vertical centering: +58px base + clamped ±7px tracking => smoothly centered up to +65px
  const rawTrackOffset = clamp(
    (0.5 - state.trackedNormY) * (SURGE_ZOOM_TRACK_CLAMP_Y * 2),
    -SURGE_ZOOM_TRACK_CLAMP_Y,
    SURGE_ZOOM_TRACK_CLAMP_Y
  );
  const translateY = (SURGE_ZOOM_BASE_TRANSLATE_Y + rawTrackOffset) * easedProgress;
  const dimOpacity = SURGE_ZOOM_MAX_DIM_OPACITY * easedProgress;

  return {
    active: true,
    phase: state.phase,
    progress: easedProgress,
    cameraZoom,
    dir: state.dir,
    scale,
    translateY,
    dimOpacity,
    speedLineIntensity,
    chargeIntensity,
    chargeVelocity: clamp(state.smoothedVelocity, -1, 1),
    liveDeltaPct,
    badgeTitle: getSurgeZoomBadgeTitle(state.dir),
    badgeDelta: formatLiveBadgeDelta({
      state,
      dir: state.dir,
      hasValidAnchor,
      liveDelta,
      liveDeltaPct,
    }),
    isManual: state.isManual,
  };
}
