import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  containsForbiddenStageText,
  sanitizeChatText,
  type Candle,
  type GameStateSnapshot,
  type RoundPhase,
  type StageBgMode,
  type StockDefinition,
} from '@livestock/shared';
import {
  GlowSpriteAtlas,
  computeAdaptiveCanvasDpr,
  isDocumentHidden,
} from '../canvasPerfKit';
import { formatPrice } from '../formatters';

/* ============================================================================
 * Public Types & Choreography Constants
 * ============================================================================ */

export type RoundIntroStageId =
  | 'TOP_RULES'
  | 'HEADER_NEWS'
  | 'POWER_PODIUM'
  | 'ARENA_FLOOR'
  | 'BOTTOM_CMD';

export const ROUND_INTRO_STAGE_ORDER: readonly RoundIntroStageId[] = [
  'TOP_RULES',
  'HEADER_NEWS',
  'POWER_PODIUM',
  'ARENA_FLOOR',
  'BOTTOM_CMD',
] as const;

export type RoundIntroPhase =
  | 'IDLE'
  | 'BLACKOUT'
  | 'KLINE_ZOOM_LOAD'
  | 'MODULES_REVEAL';

export type RoundIntroAudioCue =
  | { kind: 'BLACKOUT_IGNITE' }
  | { kind: 'KLINE_TICK'; index: number; total: number; progress: number; isUp: boolean }
  | { kind: 'KLINE_LOCKED' }
  | { kind: 'MODULE_UNLOCK'; module: RoundIntroStageId; stepIndex: number }
  | { kind: 'ARENA_READY' };

export interface RoundIntroVisibilityState {
  active: boolean;
  phase: RoundIntroPhase;
  backdropOpacity: number;
  revealedModules: Record<RoundIntroStageId, boolean>;
}

export const ROUND_INTRO_TIMING = {
  BLACKOUT_END_MS: 420,
  KLINE_START_MS: 420,
  KLINE_END_MS: 1880,
  KLINE_DRAW_MS: 1400,
  MODULE_START_MS: 1880,
  MODULE_STEP_MS: 155,
  READY_FLASH_START_MS: 2680,
  READY_FLASH_DURATION_MS: 420,
  TOTAL_DURATION_MS: 3100,
} as const;

export const ROUND_INTRO_FRESH_START_WINDOW_MS = 8_000;
export const MAX_KLINE_TICK_AUDIO_CUES = 20;
export const KLINE_INTRO_PEAK_SCALE = 1.16;

const STAGE_WIDTH = 1080;
const STAGE_HEIGHT = 1920;
const KLINE_BASE_WIDTH = 880;
const KLINE_BASE_HEIGHT = 536;
const KLINE_CENTER_X = STAGE_WIDTH / 2;
const KLINE_ZOOM_CENTER_Y = 820;
const KLINE_DOCK_CENTER_Y = 622; // Exact center of StageApp KLineCanvas (y=304..940)

/** Verified 100% green-label broadcast copy (ZERO forbidden terms). */
export const ROUND_INTRO_LABELS = {
  blackoutBadge: '新关卡启动 · 能量引擎点火',
  blackoutSubtitle: '全息赛场初始化 · 锁定本局主题地图',
  klineLoadingBadge: '⚡ 能量赛道 · 实景载入中',
  klineLoadingSub: '快慢能量线同步校准 · 火力极速蓄满',
  klineLockedBadge: '赛道锁定 · 全场战区依次上线',
  modulesRevealBanner: '各战区依次上线 · 红绿战场就绪',
  readyFlashHeadline: '⚡ 新关卡开启 · 扣 1/2 立即站队！',
  readyFlashSub: '上冲扣 1/11 · 下压扣 2/22 · 落袋扣 3/33',
  telemetryProgress: '载入进度',
  telemetryBand: '能量模式',
  telemetryTrendFast: '快线',
  telemetryTrendSlow: '慢线',
  statusStandby: '待命',
  statusOnline: '已上线',
  defaultTrackName: '神秘主题赛道',
  defaultSector: '全网热议',
  defaultTagline: '红绿阵营准备就绪 · 扣 1 上冲 / 扣 2 下压！',
} as const;

export const ROUND_INTRO_MODULE_LABELS: Readonly<Record<RoundIntroStageId, string>> = {
  TOP_RULES: '规则顶栏',
  HEADER_NEWS: '播报快讯',
  POWER_PODIUM: '红绿天梯',
  ARENA_FLOOR: '实时战场',
  BOTTOM_CMD: '指令面板',
};

const MODULE_SCAN_Y: Readonly<Record<RoundIntroStageId, number>> = {
  TOP_RULES: 110,
  HEADER_NEWS: 235,
  POWER_PODIUM: 990,
  ARENA_FLOOR: 1230,
  BOTTOM_CMD: 1470,
};

export const IDLE_ROUND_INTRO_VISIBILITY: RoundIntroVisibilityState = {
  active: false,
  phase: 'IDLE',
  backdropOpacity: 0,
  revealedModules: {
    TOP_RULES: true,
    HEADER_NEWS: true,
    POWER_PODIUM: true,
    ARENA_FLOOR: true,
    BOTTOM_CMD: true,
  },
};

export interface RoundIntroTimelineState {
  active: boolean;
  phase: RoundIntroPhase;
  elapsedMs: number;
  totalDurationMs: number;
  overallProgress: number;
  phaseProgress: number;
  backdropOpacity: number;
  scanlineProgress: number;
  crestOpacity: number;
  klineZoomScale: number;
  klineOverlayOpacity: number;
  klineDockProgress: number;
  revealedCandleCount: number;
  totalCandleCount: number;
  loadProgress: number;
  latestCandleSpring: number;
  lockShockwaveProgress: number;
  revealedModules: Record<RoundIntroStageId, boolean>;
  revealedModuleCount: number;
  readyFlashVisible: boolean;
  readyFlashOpacity: number;
  visibility: RoundIntroVisibilityState;
}

export interface RoundIntroTriggerSnapshot {
  roundId: number;
  phase: RoundPhase | string;
  serverTime: number;
  roundStartedAt?: number;
  stock: { code: string };
}

export interface RoundIntroTriggerTracker {
  roundId: number;
  stockCode: string;
  phase: RoundPhase | string;
  replayNonce: number;
}

export interface RoundIntroTriggerDecision {
  trigger: boolean;
  reason: 'NONE' | 'REPLAY' | 'ROUND_CHANGE' | 'STOCK_CHANGE' | 'FRESH_MOUNT';
  nextTracker: RoundIntroTriggerTracker;
}

export interface IntroTrackMeta {
  emoji: string;
  displayName: string;
  code: string;
  sector: string;
  bandLabel: string;
  accentColor: string;
  tagline: string;
}

export interface RoundIntroSequenceProps {
  snapshot: GameStateSnapshot | null;
  bg?: StageBgMode;
  obs?: boolean;
  stageScale?: number;
  studioPreview?: boolean;
  hd?: 1 | 2;
  /** Manual host preview nonce — increment to replay the cinematic launch on demand */
  replayNonce?: number;
  /** Invoked ONLY on discrete phase or revealedModules bitmask transitions */
  onVisibilityChange?: (state: RoundIntroVisibilityState) => void;
  /** Synchronized procedural audio cues for blackout, K-line ticks, lock-in & zone reveals */
  onIntroCue?: (cue: RoundIntroAudioCue) => void;
  /** Optional deterministic timeline position (ms) for SSR or visual snapshot tests */
  previewElapsedMs?: number;
}

/* ============================================================================
 * Pure Easing, Slow-to-Fast Curve, Timeline & Trigger Logic
 * ============================================================================ */

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function easeOutBack(t: number, overshoot = 1.45): number {
  const x = clamp01(t);
  const c3 = overshoot + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + overshoot * Math.pow(x - 1, 2);
}

function createModuleMap(value: boolean): Record<RoundIntroStageId, boolean> {
  return {
    TOP_RULES: value,
    HEADER_NEWS: value,
    POWER_PODIUM: value,
    ARENA_FLOOR: value,
    BOTTOM_CMD: value,
  };
}

/**
 * Generates strictly monotonic, strictly accelerating candle arrival timestamps across
 * `[0, durationMs]` using a geometric interval decay (`dt[i + 1] = dt[i] * r`, `r < 1`).
 * Opening candles land deliberately slow with heavy suspense (~180–250ms), accelerating
 * smoothly into rapid-fire bursts (~15–28ms) right up to 100% completion.
 */
export function computeSlowToFastCandleTimes(
  count: number,
  durationMs: number
): number[] {
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (safeCount === 0) return [];
  const safeDuration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  if (safeCount === 1 || safeDuration === 0) {
    return Array.from({ length: safeCount }, () => 0);
  }

  const intervals = safeCount - 1;
  const decaySpan = Math.min(2.65, 0.95 + 0.13 * intervals);
  const ratio = intervals === 1 ? 1 : Math.exp(-decaySpan / (intervals - 1));

  const weights: number[] = new Array<number>(intervals);
  let totalWeight = 0;
  let currentWeight = 1;
  for (let i = 0; i < intervals; i++) {
    weights[i] = currentWeight;
    totalWeight += currentWeight;
    currentWeight *= ratio;
  }

  const times: number[] = new Array<number>(safeCount);
  times[0] = 0;
  let elapsed = 0;
  for (let i = 0; i < intervals; i++) {
    elapsed += (weights[i] / totalWeight) * safeDuration;
    times[i + 1] = i === intervals - 1 ? safeDuration : elapsed;
  }
  return times;
}

/**
 * Selects ascending candle indices to emit `KLINE_TICK` audio cues, emitting every candle
 * up to `maxTicks` (default 20) or evenly sampling across the full range when longer.
 */
export function selectKlineTickAudioIndices(
  candleCount: number,
  maxTicks = MAX_KLINE_TICK_AUDIO_CUES
): number[] {
  const safeCount = Number.isFinite(candleCount) ? Math.max(0, Math.floor(candleCount)) : 0;
  const safeCap = Number.isFinite(maxTicks) ? Math.max(0, Math.floor(maxTicks)) : 0;
  if (safeCount === 0 || safeCap === 0) return [];
  if (safeCount <= safeCap) {
    return Array.from({ length: safeCount }, (_, idx) => idx);
  }
  if (safeCap === 1) return [0];

  const out: number[] = new Array<number>(safeCap);
  const span = safeCount - 1;
  const denom = safeCap - 1;
  for (let i = 0; i < safeCap; i++) {
    out[i] = Math.round((i * span) / denom);
  }
  return out;
}

export interface IntroAudioCueCursor {
  blackoutFired: boolean;
  lastTickCursor: number;
  klineLockedFired: boolean;
  revealedModuleCount: number;
  arenaReadyFired: boolean;
}

export function createIntroAudioCueCursor(): IntroAudioCueCursor {
  return {
    blackoutFired: false,
    lastTickCursor: -1,
    klineLockedFired: false,
    revealedModuleCount: 0,
    arenaReadyFired: false,
  };
}

/**
 * Pure, monotonic audio cue stepper shared by the 60fps animation loop and unit tests.
 * Guarantees each structural cue fires once in strict chronological order, and caps
 * `KLINE_TICK` bursts to at most 1 tick per frame so browser hitches never stack audio.
 */
export function stepIntroAudioCues(
  cursor: IntroAudioCueCursor,
  state: RoundIntroTimelineState,
  candles: readonly Candle[],
  tickAudioIndices: readonly number[]
): RoundIntroAudioCue[] {
  const cues: RoundIntroAudioCue[] = [];
  const elapsedMs = state.elapsedMs;

  if (!cursor.blackoutFired && state.active) {
    cursor.blackoutFired = true;
    cues.push({ kind: 'BLACKOUT_IGNITE' });
  }

  if (state.revealedCandleCount > 0 && tickAudioIndices.length > 0) {
    let newestCrossed = cursor.lastTickCursor;
    const maxRevealedIdx = state.revealedCandleCount - 1;
    while (
      newestCrossed + 1 < tickAudioIndices.length &&
      tickAudioIndices[newestCrossed + 1] <= maxRevealedIdx
    ) {
      newestCrossed += 1;
    }
    if (newestCrossed > cursor.lastTickCursor) {
      cursor.lastTickCursor = newestCrossed;
      const candleIdx = tickAudioIndices[newestCrossed];
      const candle = candles[candleIdx];
      const totalTicks = tickAudioIndices.length;
      cues.push({
        kind: 'KLINE_TICK',
        index: newestCrossed,
        total: totalTicks,
        progress: totalTicks <= 1 ? 1 : newestCrossed / (totalTicks - 1),
        isUp: candle ? candle.close >= candle.open : true,
      });
    }
  }

  if (!cursor.klineLockedFired && elapsedMs >= ROUND_INTRO_TIMING.KLINE_END_MS) {
    cursor.klineLockedFired = true;
    cues.push({ kind: 'KLINE_LOCKED' });
  }

  const targetModules =
    elapsedMs >= ROUND_INTRO_TIMING.TOTAL_DURATION_MS
      ? ROUND_INTRO_STAGE_ORDER.length
      : state.revealedModuleCount;
  if (targetModules > cursor.revealedModuleCount) {
    for (let step = cursor.revealedModuleCount; step < targetModules; step++) {
      const mod = ROUND_INTRO_STAGE_ORDER[step];
      if (mod) {
        cues.push({ kind: 'MODULE_UNLOCK', module: mod, stepIndex: step });
      }
    }
    cursor.revealedModuleCount = targetModules;
  }

  if (!cursor.arenaReadyFired && elapsedMs >= ROUND_INTRO_TIMING.READY_FLASH_START_MS) {
    cursor.arenaReadyFired = true;
    cues.push({ kind: 'ARENA_READY' });
  }

  return cues;
}

/**
 * Deterministic timeline evaluator for the 3.1s cinematic launch sequence:
 * - `0..420ms`: `BLACKOUT` (full-screen curtain, laser scanline, track crest)
 * - `420..1880ms`: `KLINE_ZOOM_LOAD` (enlarged 116% holographic K-line slow-to-fast draw)
 * - `1880..3100ms`: `MODULES_REVEAL` (lock-in shockwave, K-line dock, 5 sequential reveals, ready flash)
 * - `>= 3100ms` or `< 0`: `IDLE`
 */
export function computeRoundIntroTimeline(
  elapsedMs: number,
  candleCount: number
): RoundIntroTimelineState {
  const safeCount = Number.isFinite(candleCount) ? Math.max(0, Math.floor(candleCount)) : 0;
  const {
    BLACKOUT_END_MS,
    KLINE_START_MS,
    KLINE_END_MS,
    KLINE_DRAW_MS,
    MODULE_START_MS,
    MODULE_STEP_MS,
    READY_FLASH_START_MS,
    READY_FLASH_DURATION_MS,
    TOTAL_DURATION_MS,
  } = ROUND_INTRO_TIMING;

  if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs >= TOTAL_DURATION_MS) {
    const allOpen = createModuleMap(true);
    return {
      active: false,
      phase: 'IDLE',
      elapsedMs: Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0,
      totalDurationMs: TOTAL_DURATION_MS,
      overallProgress: elapsedMs >= TOTAL_DURATION_MS ? 1 : 0,
      phaseProgress: 1,
      backdropOpacity: 0,
      scanlineProgress: 1,
      crestOpacity: 0,
      klineZoomScale: 1,
      klineOverlayOpacity: 0,
      klineDockProgress: 1,
      revealedCandleCount: safeCount,
      totalCandleCount: safeCount,
      loadProgress: 1,
      latestCandleSpring: 1,
      lockShockwaveProgress: 1,
      revealedModules: allOpen,
      revealedModuleCount: ROUND_INTRO_STAGE_ORDER.length,
      readyFlashVisible: false,
      readyFlashOpacity: 0,
      visibility: {
        active: false,
        phase: 'IDLE',
        backdropOpacity: 0,
        revealedModules: allOpen,
      },
    };
  }

  const overallProgress = clamp01(elapsedMs / TOTAL_DURATION_MS);

  // Phase 1: BLACKOUT (0..420ms)
  if (elapsedMs < BLACKOUT_END_MS) {
    const phaseProgress = clamp01(elapsedMs / BLACKOUT_END_MS);
    const backdropOpacity = 0.96 * easeOutCubic(clamp01(elapsedMs / 175));
    const crestOpacity = easeOutCubic(clamp01((elapsedMs - 60) / 210));
    const revealedModules = createModuleMap(false);
    return {
      active: true,
      phase: 'BLACKOUT',
      elapsedMs,
      totalDurationMs: TOTAL_DURATION_MS,
      overallProgress,
      phaseProgress,
      backdropOpacity,
      scanlineProgress: easeInOutCubic(phaseProgress),
      crestOpacity,
      klineZoomScale: 1.0,
      klineOverlayOpacity: 0,
      klineDockProgress: 0,
      revealedCandleCount: 0,
      totalCandleCount: safeCount,
      loadProgress: 0,
      latestCandleSpring: 0,
      lockShockwaveProgress: 0,
      revealedModules,
      revealedModuleCount: 0,
      readyFlashVisible: false,
      readyFlashOpacity: 0,
      visibility: {
        active: true,
        phase: 'BLACKOUT',
        backdropOpacity,
        revealedModules,
      },
    };
  }

  // Phase 2: KLINE_ZOOM_LOAD (420..1880ms)
  if (elapsedMs < KLINE_END_MS) {
    const klineDuration = KLINE_END_MS - KLINE_START_MS;
    const localMs = elapsedMs - KLINE_START_MS;
    const phaseProgress = clamp01(localMs / klineDuration);
    const backdropOpacity = 0.96;

    const times = computeSlowToFastCandleTimes(safeCount, KLINE_DRAW_MS);
    let revealedCandleCount = 0;
    for (let i = 0; i < times.length; i++) {
      if (localMs >= times[i]) {
        revealedCandleCount = i + 1;
      } else {
        break;
      }
    }

    let loadProgress = 0;
    let latestCandleSpring = 1;
    if (safeCount <= 1) {
      loadProgress = clamp01(localMs / KLINE_DRAW_MS);
      latestCandleSpring = easeOutBack(clamp01(localMs / 160), 1.15);
    } else if (revealedCandleCount >= safeCount) {
      loadProgress = 1;
      const tailElapsed = localMs - times[safeCount - 1];
      latestCandleSpring = easeOutBack(clamp01(tailElapsed / 110), 1.05);
    } else if (revealedCandleCount > 0) {
      const prevIdx = revealedCandleCount - 1;
      const prevTime = times[prevIdx];
      const nextTime = times[revealedCandleCount];
      const span = Math.max(1, nextTime - prevTime);
      const frac = clamp01((localMs - prevTime) / span);
      loadProgress = clamp01((prevIdx + frac) / (safeCount - 1));
      latestCandleSpring = easeOutBack(clamp01((localMs - prevTime) / Math.min(155, Math.max(65, span))), 1.2);
    }

    // Smoothly expand to 116% peak zoom, gently swell on 100% charge-up right into lock-in
    const zoomInT = easeOutCubic(clamp01(localMs / 240));
    const chargeSwell = localMs > KLINE_DRAW_MS
      ? easeOutCubic(clamp01((localMs - KLINE_DRAW_MS) / (klineDuration - KLINE_DRAW_MS))) * 0.015
      : 0;
    const klineZoomScale = 1.04 + (KLINE_INTRO_PEAK_SCALE - 1.04) * zoomInT + chargeSwell;
    const klineOverlayOpacity = easeOutCubic(clamp01(localMs / 140));
    const revealedModules = createModuleMap(false);

    return {
      active: true,
      phase: 'KLINE_ZOOM_LOAD',
      elapsedMs,
      totalDurationMs: TOTAL_DURATION_MS,
      overallProgress,
      phaseProgress,
      backdropOpacity,
      scanlineProgress: loadProgress,
      crestOpacity: 1,
      klineZoomScale,
      klineOverlayOpacity,
      klineDockProgress: 0,
      revealedCandleCount,
      totalCandleCount: safeCount,
      loadProgress,
      latestCandleSpring,
      lockShockwaveProgress: 0,
      revealedModules,
      revealedModuleCount: 0,
      readyFlashVisible: false,
      readyFlashOpacity: 0,
      visibility: {
        active: true,
        phase: 'KLINE_ZOOM_LOAD',
        backdropOpacity,
        revealedModules,
      },
    };
  }

  // Phase 3: MODULES_REVEAL (1880..3100ms)
  const revealDuration = TOTAL_DURATION_MS - MODULE_START_MS;
  const localMs = elapsedMs - MODULE_START_MS;
  const phaseProgress = clamp01(localMs / revealDuration);

  // Black theater curtain dissolves cleanly as the 5 stage zones power on
  const backdropOpacity = 0.96 * (1 - easeOutCubic(clamp01(localMs / 620)));
  const klineDockProgress = easeOutCubic(clamp01(localMs / 360));
  const dockStartScale = KLINE_INTRO_PEAK_SCALE + 0.015;
  const klineZoomScale = dockStartScale + (1.0 - dockStartScale) * klineDockProgress;
  const klineOverlayOpacity = 1 - easeOutCubic(clamp01((localMs - 95) / 295));
  const lockShockwaveProgress = clamp01(localMs / 440);
  const crestOpacity = 1 - easeOutCubic(clamp01(localMs / 260));

  const revealedModules = createModuleMap(false);
  let revealedModuleCount = 0;
  for (let i = 0; i < ROUND_INTRO_STAGE_ORDER.length; i++) {
    const id = ROUND_INTRO_STAGE_ORDER[i];
    const unlockAt = MODULE_START_MS + i * MODULE_STEP_MS;
    if (elapsedMs >= unlockAt) {
      revealedModules[id] = true;
      revealedModuleCount += 1;
    }
  }

  const readyFlashVisible = elapsedMs >= READY_FLASH_START_MS && elapsedMs < TOTAL_DURATION_MS;
  let readyFlashOpacity = 0;
  if (readyFlashVisible) {
    const flashElapsed = elapsedMs - READY_FLASH_START_MS;
    const fadeIn = easeOutCubic(clamp01(flashElapsed / 80));
    const fadeOut = 1 - easeOutCubic(clamp01((flashElapsed - (READY_FLASH_DURATION_MS - 130)) / 130));
    readyFlashOpacity = clamp01(Math.min(fadeIn, fadeOut));
  }

  return {
    active: true,
    phase: 'MODULES_REVEAL',
    elapsedMs,
    totalDurationMs: TOTAL_DURATION_MS,
    overallProgress,
    phaseProgress,
    backdropOpacity,
    scanlineProgress: 1,
    crestOpacity,
    klineZoomScale,
    klineOverlayOpacity,
    klineDockProgress,
    revealedCandleCount: safeCount,
    totalCandleCount: safeCount,
    loadProgress: 1,
    latestCandleSpring: 1,
    lockShockwaveProgress,
    revealedModules,
    revealedModuleCount,
    readyFlashVisible,
    readyFlashOpacity,
    visibility: {
      active: true,
      phase: 'MODULES_REVEAL',
      backdropOpacity,
      revealedModules,
    },
  };
}

/**
 * Returns clean GPU-composited reveal styles for each of the 5 StageApp layout zones.
 * Emits an empty object `{}` when idle so stage typography & borders remain 100% vector-sharp at rest.
 */
export function getModuleRevealStyle(
  visibility: RoundIntroVisibilityState,
  id: RoundIntroStageId
): CSSProperties {
  if (!visibility.active) {
    return {};
  }

  const transition =
    'opacity 280ms cubic-bezier(0.16, 1, 0.3, 1), transform 320ms cubic-bezier(0.16, 1, 0.3, 1)';

  if (!visibility.revealedModules[id]) {
    return {
      opacity: 0,
      transform: 'translateY(18px) scale(0.97)',
      transition,
      pointerEvents: 'none',
    };
  }

  return {
    opacity: 1,
    transform: 'translateY(0) scale(1)',
    transition,
  };
}

/**
 * Compact discrete signature so `onVisibilityChange` fires ONLY when `active`, `phase`,
 * or the 5-bit `revealedModules` bitmask actually transitions (at most 8 times per intro).
 */
export function getVisibilitySignature(state: RoundIntroVisibilityState): string {
  const mask =
    (state.revealedModules.TOP_RULES ? 1 : 0) |
    (state.revealedModules.HEADER_NEWS ? 2 : 0) |
    (state.revealedModules.POWER_PODIUM ? 4 : 0) |
    (state.revealedModules.ARENA_FLOOR ? 8 : 0) |
    (state.revealedModules.BOTTOM_CMD ? 16 : 0);
  return `${state.active ? 1 : 0}:${state.phase}:${mask}`;
}

/**
 * Determines whether the cinematic round launch intro should start for the current snapshot:
 * - Always triggers on an explicit `replayNonce` bump (Host Console preview button).
 * - Triggers automatically whenever `roundId` or `stock.code` transitions to a new active round.
 * - On initial mount, triggers ONLY for a freshly started round (`PRE_OPEN`/`OPENING` or
 *   `roundStartedAt` within 8s of `serverTime`), never blocking mid-round viewer reconnects.
 */
export function shouldTriggerRoundIntro(
  snapshot: RoundIntroTriggerSnapshot | null,
  previous: RoundIntroTriggerTracker | null,
  replayNonce = 0
): RoundIntroTriggerDecision {
  const safeNonce = Number.isFinite(replayNonce) ? Math.floor(replayNonce) : 0;

  if (!snapshot) {
    return {
      trigger: false,
      reason: 'NONE',
      nextTracker: previous ?? {
        roundId: -1,
        stockCode: '',
        phase: '',
        replayNonce: safeNonce,
      },
    };
  }

  const nextTracker: RoundIntroTriggerTracker = {
    roundId: snapshot.roundId,
    stockCode: snapshot.stock.code,
    phase: snapshot.phase,
    replayNonce: safeNonce,
  };

  // Manual host replay button works anytime (even mid-round)
  if (
    (previous !== null && safeNonce > previous.replayNonce) ||
    (previous === null && safeNonce > 0)
  ) {
    return { trigger: true, reason: 'REPLAY', nextTracker };
  }

  // Never auto-launch over settlement podium
  if (snapshot.phase === 'SETTLEMENT') {
    return { trigger: false, reason: 'NONE', nextTracker };
  }

  if (previous === null) {
    const isOpeningPhase =
      snapshot.phase === 'PRE_OPEN' || snapshot.phase === 'OPENING';
    const hasFreshTimestamp =
      typeof snapshot.roundStartedAt === 'number' &&
      Number.isFinite(snapshot.roundStartedAt) &&
      Number.isFinite(snapshot.serverTime) &&
      snapshot.serverTime - snapshot.roundStartedAt >= -1_000 &&
      snapshot.serverTime - snapshot.roundStartedAt <= ROUND_INTRO_FRESH_START_WINDOW_MS;

    if (isOpeningPhase || hasFreshTimestamp) {
      return { trigger: true, reason: 'FRESH_MOUNT', nextTracker };
    }
    return { trigger: false, reason: 'NONE', nextTracker };
  }

  if (snapshot.roundId !== previous.roundId) {
    return { trigger: true, reason: 'ROUND_CHANGE', nextTracker };
  }

  if (snapshot.stock.code !== previous.stockCode) {
    return { trigger: true, reason: 'STOCK_CHANGE', nextTracker };
  }

  // Edge case: server restarted into the same roundId/stock right after settlement
  if (previous.phase === 'SETTLEMENT') {
    return { trigger: true, reason: 'ROUND_CHANGE', nextTracker };
  }

  return { trigger: false, reason: 'NONE', nextTracker };
}

/* ============================================================================
 * Snapshot Preparation & Compliance-Safe Metadata Formatting
 * ============================================================================ */

function sanitizeIntroField(raw: string | undefined, fallback: string, maxChars = 24): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return fallback;
  if (!containsForbiddenStageText(trimmed)) {
    const chars = Array.from(trimmed);
    return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('')}…` : trimmed;
  }
  const cleaned = sanitizeChatText(trimmed, maxChars);
  if (!cleaned || cleaned.includes('[已过滤]') || containsForbiddenStageText(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export function formatIntroTrackMeta(stock: StockDefinition): IntroTrackMeta {
  const emoji = (stock.emoji || '⚡').trim();
  const rawName = (stock.name || '').trim();
  const strippedName =
    emoji && rawName.startsWith(emoji) ? rawName.slice(emoji.length).trim() : rawName;
  const displayName = sanitizeIntroField(
    strippedName || rawName,
    ROUND_INTRO_LABELS.defaultTrackName,
    16
  );
  const code = sanitizeIntroField(stock.code, '#01', 10);
  const sector = sanitizeIntroField(stock.sector, ROUND_INTRO_LABELS.defaultSector, 10);
  const limitPctNum = Number.isFinite(stock.limitPct)
    ? Math.max(1, Math.round(Math.abs(stock.limitPct) * 100))
    : 10;
  const bandLabel =
    stock.board === 'CHINEXT' || limitPctNum >= 15 ? '高能场' : '标准场';
  const accentColor =
    typeof stock.accentColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(stock.accentColor.trim())
      ? stock.accentColor.trim()
      : '#FF3B4E';
  const tagline = sanitizeIntroField(stock.tagline, ROUND_INTRO_LABELS.defaultTagline, 34);

  return {
    emoji,
    displayName,
    code,
    sector,
    bandLabel,
    accentColor,
    tagline,
  };
}

/**
 * Extracts a bold, legible sequence of opening candles for the zoomed loader (default max 32).
 * If a mock or cold snapshot has 0 candles, synthesizes 16 smooth deterministic opening candles
 * centered around `prevClose` so the slow-to-fast chart animation always renders vividly.
 */
export function prepareIntroCandles(
  snapshot: Pick<GameStateSnapshot, 'candles' | 'activeCandle' | 'prevClose' | 'stock'>,
  maxCandles = 32
): Candle[] {
  const safeCap = Math.max(8, Math.floor(maxCandles));
  const combined: Candle[] = [];
  for (const c of snapshot.candles ?? []) {
    if (
      c &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close)
    ) {
      combined.push(c);
    }
  }
  const active = snapshot.activeCandle;
  if (
    active &&
    Number.isFinite(active.open) &&
    Number.isFinite(active.high) &&
    Number.isFinite(active.low) &&
    Number.isFinite(active.close)
  ) {
    const last = combined[combined.length - 1];
    if (!last || last.index !== active.index) {
      combined.push(active);
    } else {
      combined[combined.length - 1] = active;
    }
  }

  if (combined.length >= 4) {
    return combined.length > safeCap ? combined.slice(-safeCap) : combined;
  }

  // Deterministic energetic fallback wave around prevClose
  const base = Number.isFinite(snapshot.prevClose) && snapshot.prevClose > 0 ? snapshot.prevClose : 100;
  const amp = base * Math.min(0.035, Math.max(0.012, (snapshot.stock?.limitPct ?? 0.1) * 0.18));
  const count = 16;
  const synthetic: Candle[] = [];
  let cursor = base - amp * 0.35;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.58) * amp * 0.48 + Math.cos(i * 0.31) * amp * 0.25;
    const open = cursor;
    const close = Number((base + wave + (i / count) * amp * 0.45).toFixed(2));
    const wickUp = Math.abs(Math.sin(i * 1.7 + 0.4)) * amp * 0.36 + amp * 0.08;
    const wickDn = Math.abs(Math.cos(i * 1.3 + 0.9)) * amp * 0.34 + amp * 0.08;
    const high = Number((Math.max(open, close) + wickUp).toFixed(2));
    const low = Number((Math.min(open, close) - wickDn).toFixed(2));
    synthetic.push({
      index: i,
      timestamp: i * 3000,
      open,
      high,
      low,
      close,
      volume: 120 + Math.round(Math.abs(close - open) * 240 + (i % 4) * 35),
      buyVolume: close >= open ? 90 : 40,
      sellVolume: close >= open ? 40 : 90,
    });
    cursor = close;
  }
  return synthetic;
}

/* ============================================================================
 * High-Craft Canvas2D Holographic Renderer
 * ============================================================================ */

export interface IntroSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  radius: number;
  color: string;
}

export interface FrozenIntroPayload {
  roundId: number;
  track: IntroTrackMeta;
  prevClose: number;
  candles: Candle[];
  candleTimes: number[];
  fastTrend: number[];
  slowTrend: number[];
  tickAudioIndices: number[];
  minPrice: number;
  maxPrice: number;
  maxActivity: number;
}

function computeSmaSeries(candles: readonly Candle[], period: number): number[] {
  const out: number[] = new Array<number>(candles.length);
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += candles[i].close;
    if (i >= period) {
      sum -= candles[i - period].close;
    }
    const denom = Math.min(i + 1, period);
    out[i] = sum / denom;
  }
  return out;
}

export function buildFrozenIntroPayload(snapshot: GameStateSnapshot): FrozenIntroPayload {
  const candles = prepareIntroCandles(snapshot, 32);
  const candleTimes = computeSlowToFastCandleTimes(
    candles.length,
    ROUND_INTRO_TIMING.KLINE_DRAW_MS
  );
  const tickAudioIndices = selectKlineTickAudioIndices(
    candles.length,
    MAX_KLINE_TICK_AUDIO_CUES
  );
  const prevClose =
    Number.isFinite(snapshot.prevClose) && snapshot.prevClose > 0
      ? snapshot.prevClose
      : candles[0]?.open ?? 100;

  const fallbackFast = computeSmaSeries(candles, 3);
  const fallbackSlow = computeSmaSeries(candles, 6);
  const fastTrend = candles.map((c, idx) =>
    typeof c.trendFast === 'number' && Number.isFinite(c.trendFast)
      ? c.trendFast
      : fallbackFast[idx]
  );
  const slowTrend = candles.map((c, idx) =>
    typeof c.trendSlow === 'number' && Number.isFinite(c.trendSlow)
      ? c.trendSlow
      : fallbackSlow[idx]
  );

  let minPrice = prevClose;
  let maxPrice = prevClose;
  let maxActivity = 1;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (c.low < minPrice) minPrice = c.low;
    if (c.high > maxPrice) maxPrice = c.high;
    if (fastTrend[i] < minPrice) minPrice = fastTrend[i];
    if (fastTrend[i] > maxPrice) maxPrice = fastTrend[i];
    if (slowTrend[i] < minPrice) minPrice = slowTrend[i];
    if (slowTrend[i] > maxPrice) maxPrice = slowTrend[i];
    if (Number.isFinite(c.volume) && c.volume > maxActivity) {
      maxActivity = c.volume;
    }
  }
  const span = Math.max(0.8, maxPrice - minPrice);
  const pad = span * 0.16;

  return {
    roundId: snapshot.roundId,
    track: formatIntroTrackMeta(snapshot.stock),
    prevClose,
    candles,
    candleTimes,
    fastTrend,
    slowTrend,
    tickAudioIndices,
    minPrice: minPrice - pad,
    maxPrice: maxPrice + pad,
    maxActivity,
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function drawCornerReticles(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  arm: number,
  color: string,
  lineWidth: number
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'square';
  ctx.beginPath();
  // Top-left
  ctx.moveTo(x, y + arm);
  ctx.lineTo(x, y);
  ctx.lineTo(x + arm, y);
  // Top-right
  ctx.moveTo(x + w - arm, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + arm);
  // Bottom-right
  ctx.moveTo(x + w, y + h - arm);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w - arm, y + h);
  // Bottom-left
  ctx.moveTo(x + arm, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + h - arm);
  ctx.stroke();
  ctx.restore();
}

function spawnCandleSparks(
  sparks: IntroSpark[],
  x: number,
  y: number,
  color: string,
  count: number
): void {
  const MAX_SPARKS = 96;
  for (let i = 0; i < count; i++) {
    if (sparks.length >= MAX_SPARKS) {
      sparks.shift();
    }
    const angle = -Math.PI * 0.85 + Math.random() * Math.PI * 1.7;
    const speed = 70 + Math.random() * 190;
    sparks.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 35,
      life: 0,
      maxLife: 0.24 + Math.random() * 0.22,
      radius: 1.8 + Math.random() * 2.2,
      color,
    });
  }
}

function spawnLockBurstSparks(
  sparks: IntroSpark[],
  cx: number,
  cy: number,
  isChroma: boolean
): void {
  const MAX_SPARKS = 96;
  const palette = isChroma
    ? ['#FFD166', '#38BDF8', '#FF5C6C']
    : ['#FFD166', '#38BDF8', '#FFF3B0', '#FF5C6C'];
  for (let i = 0; i < 26; i++) {
    if (sparks.length >= MAX_SPARKS) {
      sparks.shift();
    }
    const angle = (i / 26) * Math.PI * 2 + (Math.random() - 0.5) * 0.14;
    const speed = 180 + Math.random() * 340;
    sparks.push({
      x: cx + Math.cos(angle) * 22,
      y: cy + Math.sin(angle) * 14,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 0,
      maxLife: 0.34 + Math.random() * 0.24,
      radius: 2.2 + Math.random() * 2.6,
      color: palette[i % palette.length],
    });
  }
}

export function drawRoundIntroFrame(
  ctx: CanvasRenderingContext2D,
  payload: FrozenIntroPayload,
  state: RoundIntroTimelineState,
  bg: StageBgMode,
  sparks: readonly IntroSpark[] = [],
  glowAtlas: GlowSpriteAtlas = new GlowSpriteAtlas({ maxEntries: 16 })
): void {
  const isChroma = bg === 'chroma';
  const bullColor = '#FF3B4E';
  const bullHi = '#FF8A96';
  const bearColor = isChroma ? '#06B6D4' : '#00D084';
  const bearHi = isChroma ? '#67E8F9' : '#5EEAD4';

  ctx.clearRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
  if (!state.active) return;

  // 1. Full-Screen Deep Obsidian Theater Curtain (disabled over green-screen in chroma mode!)
  if (!isChroma && state.backdropOpacity > 0.004) {
    ctx.save();
    ctx.fillStyle = `rgba(3, 6, 14, ${state.backdropOpacity.toFixed(3)})`;
    ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);

    // Subtle holographic center depth spotlight
    const spotAlpha = state.backdropOpacity * 0.22;
    const radial = ctx.createRadialGradient(
      STAGE_WIDTH * 0.5,
      KLINE_ZOOM_CENTER_Y,
      40,
      STAGE_WIDTH * 0.5,
      KLINE_ZOOM_CENTER_Y,
      700
    );
    radial.addColorStop(0, `rgba(56, 189, 248, ${spotAlpha.toFixed(3)})`);
    radial.addColorStop(0.52, `rgba(255, 209, 102, ${(spotAlpha * 0.45).toFixed(3)})`);
    radial.addColorStop(1, 'rgba(3, 6, 14, 0)');
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);

    // Holographic perspective grid lines
    const gridAlpha = state.backdropOpacity * 0.095;
    if (gridAlpha > 0.005) {
      ctx.strokeStyle = `rgba(56, 189, 248, ${gridAlpha.toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let gx = 60; gx < STAGE_WIDTH; gx += 60) {
        ctx.moveTo(gx, 140);
        ctx.lineTo(gx, 1560);
      }
      for (let gy = 140; gy <= 1560; gy += 60) {
        ctx.moveTo(28, gy);
        ctx.lineTo(STAGE_WIDTH - 28, gy);
      }
      ctx.stroke();
    }

    // Outer theater tactical corner reticles
    drawCornerReticles(
      ctx,
      34,
      152,
      STAGE_WIDTH - 68,
      1396,
      46,
      `rgba(255, 209, 102, ${(state.backdropOpacity * 0.65).toFixed(3)})`,
      3
    );
    ctx.restore();
  }

  // 2. Full-Screen Vertical Laser Scanline Sweep during BLACKOUT
  if (!isChroma && state.phase === 'BLACKOUT') {
    const scanY = 140 + state.scanlineProgress * 1410;
    ctx.save();
    const beamGrad = ctx.createLinearGradient(0, scanY - 70, 0, scanY + 26);
    beamGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
    beamGrad.addColorStop(0.76, 'rgba(56, 189, 248, 0.24)');
    beamGrad.addColorStop(0.95, 'rgba(255, 209, 102, 0.85)');
    beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = beamGrad;
    ctx.fillRect(28, scanY - 70, STAGE_WIDTH - 56, 96);

    ctx.fillStyle = '#E0F2FE';
    ctx.fillRect(34, scanY - 1.5, STAGE_WIDTH - 68, 3);
    ctx.restore();
  }

  // 3. Enlarged Zoomed Holographic K-Line Stage (420..2270ms)
  const shouldDrawKlineCard = isChroma
    ? state.klineOverlayOpacity >= 0.15
    : state.klineOverlayOpacity > 0.008;
  if (shouldDrawKlineCard) {
    const centerY =
      KLINE_ZOOM_CENTER_Y +
      (KLINE_DOCK_CENTER_Y - KLINE_ZOOM_CENTER_Y) * state.klineDockProgress;
    const scale = state.klineZoomScale;

    ctx.save();
    ctx.globalAlpha = isChroma ? 1 : clamp01(state.klineOverlayOpacity);
    ctx.translate(KLINE_CENTER_X, centerY);
    ctx.scale(scale, scale);

    const cardX = -KLINE_BASE_WIDTH / 2;
    const cardY = -KLINE_BASE_HEIGHT / 2;
    const cardW = KLINE_BASE_WIDTH;
    const cardH = KLINE_BASE_HEIGHT;

    // Outer ambient glow aura (strictly skipped in chroma mode!)
    if (!isChroma) {
      glowAtlas.drawGlowOrb(
        ctx,
        0,
        0,
        cardW * 0.56,
        state.phase === 'MODULES_REVEAL' ? '#FFD166' : '#38BDF8',
        0.22 * state.klineOverlayOpacity
      );
    }

    // Solid deep obsidian panel surface (100% opaque in chroma -> zero green bleed!)
    drawRoundedRectPath(ctx, cardX, cardY, cardW, cardH, 24);
    if (isChroma) {
      ctx.fillStyle = '#070B16';
    } else {
      const panelGrad = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
      panelGrad.addColorStop(0, '#0D1529');
      panelGrad.addColorStop(0.5, '#070C18');
      panelGrad.addColorStop(1, '#091020');
      ctx.fillStyle = panelGrad;
    }
    ctx.fill();

    // Clip interior chart visuals cleanly inside the card
    ctx.save();
    drawRoundedRectPath(ctx, cardX, cardY, cardW, cardH, 24);
    ctx.clip();

    // Top holographic neon accent bar
    const topRimGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY);
    topRimGrad.addColorStop(0, bullColor);
    topRimGrad.addColorStop(0.5, '#FFD166');
    topRimGrad.addColorStop(1, '#38BDF8');
    ctx.fillStyle = topRimGrad;
    ctx.fillRect(cardX, cardY, cardW, 4);

    // Header telemetry bar inside K-line card
    const headerH = 62;
    ctx.fillStyle = isChroma ? '#0C1428' : 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(cardX, cardY + 4, cardW, headerH);
    ctx.strokeStyle = isChroma ? '#1E293B' : 'rgba(148, 163, 184, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cardX, cardY + 4 + headerH);
    ctx.lineTo(cardX + cardW, cardY + 4 + headerH);
    ctx.stroke();

    // Pulsing status LED + phase badge text
    const isLocked = state.loadProgress >= 0.999 || state.phase === 'MODULES_REVEAL';
    ctx.fillStyle = isLocked ? '#FFD166' : '#38BDF8';
    ctx.beginPath();
    ctx.arc(cardX + 28, cardY + 35, 6.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = '900 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = isLocked ? '#FEF08A' : '#E0F2FE';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      isLocked ? ROUND_INTRO_LABELS.klineLockedBadge : ROUND_INTRO_LABELS.klineLoadingBadge,
      cardX + 44,
      cardY + 35
    );

    // Racing 0% -> 100% numeric telemetry + candle count
    const pctInt = Math.min(100, Math.max(0, Math.round(state.loadProgress * 100)));
    ctx.font = '900 25px "PingFang SC", "Inter", monospace';
    ctx.fillStyle = isLocked ? '#FFD166' : '#38BDF8';
    ctx.textAlign = 'right';
    ctx.fillText(`${String(pctInt).padStart(2, '0')}%`, cardX + cardW - 24, cardY + 34);

    ctx.font = '700 15px "PingFang SC", "Inter", monospace';
    ctx.fillStyle = '#94A3B8';
    ctx.fillText(
      `${ROUND_INTRO_LABELS.telemetryProgress} ${state.revealedCandleCount}/${state.totalCandleCount}`,
      cardX + cardW - 102,
      cardY + 35
    );

    // Compact trend-ribbon legend (gold fast curve + cyan slow curve, zero forbidden labels)
    ctx.font = '700 13px "PingFang SC", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#FFD166';
    ctx.fillRect(cardX + 28, cardY + headerH + 10, 14, 3);
    ctx.fillText(ROUND_INTRO_LABELS.telemetryTrendFast, cardX + 47, cardY + headerH + 12);
    ctx.fillStyle = '#38BDF8';
    ctx.fillRect(cardX + 92, cardY + headerH + 10, 14, 3);
    ctx.fillText(ROUND_INTRO_LABELS.telemetryTrendSlow, cardX + 111, cardY + headerH + 12);

    // Chart plot bounds
    const plotLeft = cardX + 26;
    const plotRight = cardX + cardW - 92;
    const plotTop = cardY + headerH + 24;
    const plotBottom = cardY + cardH - 56;
    const plotW = plotRight - plotLeft;
    const plotH = plotBottom - plotTop;
    const activityH = 58;
    const priceTop = plotTop;
    const priceBottom = plotBottom - activityH - 12;
    const priceH = Math.max(80, priceBottom - priceTop);

    const priceRange = Math.max(0.01, payload.maxPrice - payload.minPrice);
    const priceToY = (price: number): number =>
      priceTop + ((payload.maxPrice - price) / priceRange) * priceH;

    // Crisp horizontal price gridlines + right axis price labels
    const gridRows = 4;
    ctx.font = '700 13px "Inter", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let r = 0; r <= gridRows; r++) {
      const ratio = r / gridRows;
      const gy = priceTop + ratio * priceH;
      const gPrice = payload.maxPrice - ratio * priceRange;
      ctx.strokeStyle = isChroma ? '#18243E' : 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotLeft, gy);
      ctx.lineTo(plotRight, gy);
      ctx.stroke();

      ctx.fillStyle = '#64748B';
      ctx.fillText(formatPrice(gPrice), plotRight + 10, gy);
    }

    // Dashed opening baseline reference line
    const baseY = priceToY(payload.prevClose);
    ctx.save();
    ctx.setLineDash([7, 6]);
    ctx.strokeStyle = isChroma ? '#475569' : 'rgba(255, 209, 102, 0.42)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(plotLeft, baseY);
    ctx.lineTo(plotRight, baseY);
    ctx.stroke();
    ctx.restore();

    // Draw revealed candles + activity bars + fast/slow trend ribbons
    const total = Math.max(1, payload.candles.length);
    const stepX = plotW / total;
    const bodyW = Math.max(7, Math.min(26, stepX * 0.64));
    const localKlineMs =
      state.phase === 'KLINE_ZOOM_LOAD'
        ? state.elapsedMs - ROUND_INTRO_TIMING.KLINE_START_MS
        : ROUND_INTRO_TIMING.KLINE_DRAW_MS + 300;

    let latestX = plotLeft;
    let latestY = baseY;

    for (let i = 0; i < state.revealedCandleCount && i < payload.candles.length; i++) {
      const c = payload.candles[i];
      const arrivalMs = payload.candleTimes[i] ?? 0;
      const ageMs = Math.max(0, localKlineMs - arrivalMs);
      const springT = easeOutBack(clamp01(ageMs / 150), 1.25);
      const flashAlpha = Math.max(0, 1 - ageMs / 190);

      const cx = plotLeft + (i + 0.5) * stepX;
      const openY = priceToY(c.open);
      const closeY = priceToY(c.close);
      const highY = priceToY(c.high);
      const lowY = priceToY(c.low);
      const isUp = c.close >= c.open;

      // Interpolate from open price outward with spring pop-in
      const animCloseY = openY + (closeY - openY) * springT;
      const animHighY = openY + (highY - openY) * clamp01(ageMs / 110);
      const animLowY = openY + (lowY - openY) * clamp01(ageMs / 110);

      const mainColor = isUp ? bullColor : bearColor;
      const hiColor = isUp ? bullHi : bearHi;

      // Subtle vertical laser wick flash on emergence
      if (flashAlpha > 0.04) {
        ctx.save();
        ctx.strokeStyle = isChroma
          ? '#FFD166'
          : isUp
            ? `rgba(255, 209, 102, ${(flashAlpha * 0.75).toFixed(3)})`
            : `rgba(103, 232, 249, ${(flashAlpha * 0.75).toFixed(3)})`;
        ctx.lineWidth = isChroma ? 2 : 3.5;
        ctx.beginPath();
        ctx.moveTo(cx, animHighY - 14 * flashAlpha);
        ctx.lineTo(cx, animLowY + 14 * flashAlpha);
        ctx.stroke();
        ctx.restore();
      }

      // Classic Red-Green candlestick wick
      ctx.strokeStyle = hiColor;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(cx, animHighY);
      ctx.lineTo(cx, animLowY);
      ctx.stroke();

      // Classic Red-Green candlestick body
      const topY = Math.min(openY, animCloseY);
      const rawH = Math.abs(animCloseY - openY);
      const rectH = Math.max(3.5, rawH);

      ctx.fillStyle = mainColor;
      ctx.fillRect(cx - bodyW / 2, topY, bodyW, rectH);

      // Hot highlight top bevel & fresh emergence flash
      ctx.fillStyle = flashAlpha > 0.25 ? '#FEF08A' : hiColor;
      ctx.fillRect(cx - bodyW / 2, topY, bodyW, Math.min(3, rectH));

      // Bottom synchronized activity histogram bar
      const actRatio = clamp01((c.volume || 1) / payload.maxActivity);
      const barH = Math.max(4, actRatio * activityH * clamp01(ageMs / 140));
      ctx.fillStyle = isChroma
        ? isUp
          ? '#991B29'
          : '#0E5A75'
        : isUp
          ? 'rgba(255, 59, 78, 0.36)'
          : 'rgba(0, 208, 132, 0.34)';
      ctx.fillRect(cx - bodyW * 0.42, plotBottom - barH, bodyW * 0.84, barH);

      latestX = cx;
      latestY = animCloseY;
    }

    // Fast & Slow Trend Glow Ribbons tracing behind revealed candles
    const drawRibbon = (series: readonly number[], color: string, glowColor: string, width: number) => {
      const count = Math.min(state.revealedCandleCount, series.length);
      if (count < 2) return;
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const px = plotLeft + (i + 0.5) * stepX;
        const py = priceToY(series[i]);
        if (i === 0) {
          ctx.moveTo(px, py);
        } else {
          const prevX = plotLeft + (i - 0.5) * stepX;
          const prevY = priceToY(series[i - 1]);
          const midX = (prevX + px) * 0.5;
          const midY = (prevY + py) * 0.5;
          ctx.quadraticCurveTo(prevX, prevY, midX, midY);
          if (i === count - 1) {
            ctx.lineTo(px, py);
          }
        }
      }
      if (!isChroma) {
        ctx.strokeStyle = glowColor;
        ctx.lineWidth = width * 2.8;
        ctx.stroke();
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.restore();
    };

    drawRibbon(payload.slowTrend, '#38BDF8', 'rgba(56, 189, 248, 0.25)', 2.4);
    drawRibbon(payload.fastTrend, '#FFD166', 'rgba(255, 209, 102, 0.28)', 2.8);

    // Leading vertical laser scanner & tip flare while loading
    if (state.phase === 'KLINE_ZOOM_LOAD' && state.revealedCandleCount > 0) {
      ctx.save();
      ctx.strokeStyle = isChroma ? '#38BDF8' : 'rgba(56, 189, 248, 0.72)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(latestX, priceTop);
      ctx.lineTo(latestX, plotBottom);
      ctx.stroke();

      if (!isChroma) {
        glowAtlas.drawGlowOrb(ctx, latestX, latestY, 22, '#FFD166', 0.85);
      }
      ctx.fillStyle = '#FEF08A';
      ctx.beginPath();
      ctx.arc(latestX, latestY, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Bottom neon loading progress bar inside the K-line stage
    const barX = cardX + 26;
    const barY = cardY + cardH - 30;
    const barW = cardW - 52;
    const barH = 10;
    drawRoundedRectPath(ctx, barX, barY, barW, barH, 5);
    ctx.fillStyle = isChroma ? '#1E293B' : 'rgba(30, 41, 59, 0.9)';
    ctx.fill();

    const fillW = Math.max(8, barW * clamp01(state.loadProgress));
    drawRoundedRectPath(ctx, barX, barY, fillW, barH, 5);
    const barGrad = ctx.createLinearGradient(barX, barY, barX + barW, barY);
    barGrad.addColorStop(0, bullColor);
    barGrad.addColorStop(0.55, '#FFD166');
    barGrad.addColorStop(1, '#38BDF8');
    ctx.fillStyle = barGrad;
    ctx.fill();

    // Brief golden lock-in flash sheen across the card at 1880ms
    if (state.phase === 'MODULES_REVEAL' && state.lockShockwaveProgress < 0.45) {
      const sheenAlpha = (1 - state.lockShockwaveProgress / 0.45) * (isChroma ? 0.22 : 0.32);
      ctx.fillStyle = `rgba(255, 209, 102, ${sheenAlpha.toFixed(3)})`;
      ctx.fillRect(cardX, cardY, cardW, cardH);
    }

    ctx.restore(); // end interior card clip

    // Crisp holographic border + corner targeting brackets
    drawRoundedRectPath(ctx, cardX, cardY, cardW, cardH, 24);
    ctx.strokeStyle = isLocked
      ? '#FFD166'
      : isChroma
        ? '#38BDF8'
        : 'rgba(56, 189, 248, 0.72)';
    ctx.lineWidth = isLocked ? 3.2 : 2.2;
    ctx.stroke();

    drawCornerReticles(
      ctx,
      cardX - 8,
      cardY - 8,
      cardW + 16,
      cardH + 16,
      28,
      isLocked ? '#FFD166' : '#38BDF8',
      3.5
    );

    ctx.restore();
  }

  // 4. Golden Radial Lock-In Shockwave at 1880ms
  if (
    state.phase === 'MODULES_REVEAL' &&
    state.lockShockwaveProgress > 0 &&
    state.lockShockwaveProgress < 1
  ) {
    const p = easeOutCubic(state.lockShockwaveProgress);
    const fade = 1 - state.lockShockwaveProgress;
    const centerY =
      KLINE_ZOOM_CENTER_Y +
      (KLINE_DOCK_CENTER_Y - KLINE_ZOOM_CENTER_Y) * state.klineDockProgress;

    ctx.save();
    // Outer golden shockwave ring
    ctx.strokeStyle = isChroma
      ? '#FFD166'
      : `rgba(255, 209, 102, ${(fade * 0.92).toFixed(3)})`;
    ctx.lineWidth = Math.max(1.5, 7 * fade);
    ctx.beginPath();
    ctx.ellipse(
      KLINE_CENTER_X,
      centerY,
      120 + p * 540,
      80 + p * 360,
      0,
      0,
      Math.PI * 2
    );
    ctx.stroke();

    // Inner cyan harmonic ring
    if (!isChroma) {
      ctx.strokeStyle = `rgba(56, 189, 248, ${(fade * 0.65).toFixed(3)})`;
      ctx.lineWidth = Math.max(1, 4 * fade);
      ctx.beginPath();
      ctx.ellipse(
        KLINE_CENTER_X,
        centerY,
        80 + p * 420,
        52 + p * 270,
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke();
    }
    ctx.restore();
  }

  // 5. Sequential Zone Power-On Laser Sweeps (1880..2780ms)
  if (!isChroma && state.phase === 'MODULES_REVEAL') {
    for (let i = 0; i < ROUND_INTRO_STAGE_ORDER.length; i++) {
      const id = ROUND_INTRO_STAGE_ORDER[i];
      const unlockAt = ROUND_INTRO_TIMING.MODULE_START_MS + i * ROUND_INTRO_TIMING.MODULE_STEP_MS;
      const since = state.elapsedMs - unlockAt;
      if (since < 0 || since > 280) continue;
      const p = clamp01(since / 280);
      const fade = 1 - p;
      const sweepY = MODULE_SCAN_Y[id];
      const beamX = 24 + p * (STAGE_WIDTH - 48);

      ctx.save();
      const grad = ctx.createLinearGradient(24, sweepY, STAGE_WIDTH - 24, sweepY);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0)');
      grad.addColorStop(Math.max(0.05, p * 0.85), `rgba(56, 189, 248, ${(fade * 0.5).toFixed(3)})`);
      grad.addColorStop(Math.min(0.98, p), `rgba(255, 209, 102, ${(fade * 0.92).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(255, 209, 102, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(24, sweepY - 3, STAGE_WIDTH - 48, 6);

      glowAtlas.drawGlowOrb(ctx, beamX, sweepY, 26, '#FFD166', fade * 0.7);
      ctx.restore();
    }
  }

  // 6. Live Spark Particles (candle emergence + lock-in burst)
  if (sparks.length > 0) {
    ctx.save();
    for (let i = 0; i < sparks.length; i++) {
      const sp = sparks[i];
      const alpha = clamp01(1 - sp.life / sp.maxLife);
      if (alpha <= 0.02) continue;
      ctx.globalAlpha = isChroma ? (alpha > 0.35 ? 1 : 0) : alpha;
      ctx.fillStyle = sp.color;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.radius * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

/* ============================================================================
 * React Component (60fps Canvas2D + Crisp SSR-Safe Overlay HUD)
 * ============================================================================ */

interface ActiveIntroSession {
  key: number;
  startedAt: number;
  payload: FrozenIntroPayload;
}

function RoundIntroSequenceImpl({
  snapshot,
  bg = 'dark',
  obs = false,
  stageScale,
  studioPreview = false,
  hd,
  replayNonce = 0,
  onVisibilityChange,
  onIntroCue,
  previewElapsedMs,
}: RoundIntroSequenceProps) {
  const isChroma = bg === 'chroma';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const trackerRef = useRef<RoundIntroTriggerTracker | null>(null);
  const sessionKeyRef = useRef<number>(0);
  const lastVisibilitySigRef = useRef<string>(getVisibilitySignature(IDLE_ROUND_INTRO_VISIBILITY));

  const onVisibilityChangeRef = useRef(onVisibilityChange);
  onVisibilityChangeRef.current = onVisibilityChange;
  const onIntroCueRef = useRef(onIntroCue);
  onIntroCueRef.current = onIntroCue;

  const [activeSession, setActiveSession] = useState<ActiveIntroSession | null>(null);
  const [hudPhase, setHudPhase] = useState<RoundIntroPhase>('IDLE');
  const [hudRevealedCount, setHudRevealedCount] = useState<number>(0);
  const [hudReadyFlash, setHudReadyFlash] = useState<boolean>(false);

  const emitVisibilityIfChanged = useRef((next: RoundIntroVisibilityState) => {
    const sig = getVisibilitySignature(next);
    if (sig !== lastVisibilitySigRef.current) {
      lastVisibilitySigRef.current = sig;
      onVisibilityChangeRef.current?.(next);
    }
  });

  // Static preview mode (SSR / visual test harness)
  const previewPayload = useMemo(() => {
    if (typeof previewElapsedMs !== 'number' || !snapshot) return null;
    return buildFrozenIntroPayload(snapshot);
  }, [previewElapsedMs, snapshot]);

  const previewTimeline = useMemo(() => {
    if (typeof previewElapsedMs !== 'number' || !previewPayload) return null;
    return computeRoundIntroTimeline(previewElapsedMs, previewPayload.candles.length);
  }, [previewElapsedMs, previewPayload]);

  // Smart trigger detector: roundId/stock change, fresh mount, or manual host replayNonce
  useEffect(() => {
    if (typeof previewElapsedMs === 'number') return;
    if (!snapshot) return;

    const decision = shouldTriggerRoundIntro(snapshot, trackerRef.current, replayNonce);
    trackerRef.current = decision.nextTracker;

    if (!decision.trigger) return;

    const payload = buildFrozenIntroPayload(snapshot);
    sessionKeyRef.current += 1;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();

    setActiveSession({
      key: sessionKeyRef.current,
      startedAt: now,
      payload,
    });
    setHudPhase('BLACKOUT');
    setHudRevealedCount(0);
    setHudReadyFlash(false);

    const initialTimeline = computeRoundIntroTimeline(0, payload.candles.length);
    emitVisibilityIfChanged.current(initialTimeline.visibility);
  }, [snapshot, replayNonce, previewElapsedMs]);

  // Always restore IDLE visibility cleanly on unmount so StageApp is never stuck hidden
  useEffect(() => {
    return () => {
      emitVisibilityIfChanged.current(IDLE_ROUND_INTRO_VISIBILITY);
    };
  }, []);

  // 60fps Canvas2D animation & synchronized cue scheduler (ZERO 60Hz React state updates!)
  useEffect(() => {
    if (typeof previewElapsedMs === 'number') return;
    if (!activeSession) return;

    const { payload, startedAt } = activeSession;
    const sparks: IntroSpark[] = [];
    const glowAtlas = new GlowSpriteAtlas({ maxEntries: 16 });

    let rafId = 0;
    let lastFrameAt = startedAt;
    const cueCursor = createIntroAudioCueCursor();
    let lastSparkCandleCount = 0;
    let lastHudModuleCount = 0;
    let lastHudPhase: RoundIntroPhase = 'BLACKOUT';
    let lastHudReady = false;
    let finished = false;

    const emitCue = (cue: RoundIntroAudioCue) => {
      onIntroCueRef.current?.(cue);
    };

    const finishIntro = () => {
      if (finished) return;
      finished = true;
      emitVisibilityIfChanged.current(IDLE_ROUND_INTRO_VISIBILITY);
      setHudPhase('IDLE');
      setHudReadyFlash(false);
      setActiveSession((curr) => (curr && curr.key === activeSession.key ? null : curr));
    };

    // Safety watchdog so a hidden/throttled tab can NEVER leave the stage darkened
    const watchdogId = window.setTimeout(finishIntro, ROUND_INTRO_TIMING.TOTAL_DURATION_MS + 450);

    const resizeCanvasIfNeeded = (canvas: HTMLCanvasElement): CanvasRenderingContext2D | null => {
      const dpr = computeAdaptiveCanvasDpr({
        obs,
        devicePixelRatio: window.devicePixelRatio || 1,
        stageScale,
        studioPreview,
        hd,
      });
      const targetW = Math.round(STAGE_WIDTH * dpr);
      const targetH = Math.round(STAGE_HEIGHT * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return ctx;
    };

    const tick = () => {
      if (finished) return;

      const now = performance.now();
      const elapsedMs = Math.max(0, now - startedAt);
      const dtSec = Math.min(0.05, Math.max(0.001, (now - lastFrameAt) / 1000));
      lastFrameAt = now;

      const state = computeRoundIntroTimeline(elapsedMs, payload.candles.length);

      // 1. Fire structural & candle-tick audio cues in strict chronological order
      const prevLocked = cueCursor.klineLockedFired;
      const cues = stepIntroAudioCues(
        cueCursor,
        state,
        payload.candles,
        payload.tickAudioIndices
      );
      for (let i = 0; i < cues.length; i++) {
        emitCue(cues[i]);
      }

      // Spawn sparks on new candle emergence
      if (state.revealedCandleCount > lastSparkCandleCount && state.phase === 'KLINE_ZOOM_LOAD') {
        const newestIdx = Math.min(state.revealedCandleCount - 1, payload.candles.length - 1);
        const c = payload.candles[newestIdx];
        if (c) {
          const total = Math.max(1, payload.candles.length);
          const plotW = KLINE_BASE_WIDTH - 118;
          const relX = -KLINE_BASE_WIDTH / 2 + 26 + ((newestIdx + 0.5) / total) * plotW;
          const priceSpan = Math.max(0.01, payload.maxPrice - payload.minPrice);
          const relY =
            -KLINE_BASE_HEIGHT / 2 +
            86 +
            ((payload.maxPrice - c.close) / priceSpan) * (KLINE_BASE_HEIGHT - 212);
          const screenX = KLINE_CENTER_X + relX * state.klineZoomScale;
          const screenY = KLINE_ZOOM_CENTER_Y + relY * state.klineZoomScale;
          const isUp = c.close >= c.open;
          spawnCandleSparks(
            sparks,
            screenX,
            screenY,
            isUp ? '#FFD166' : isChroma ? '#67E8F9' : '#5EEAD4',
            3
          );
        }
        lastSparkCandleCount = state.revealedCandleCount;
      }

      if (!prevLocked && cueCursor.klineLockedFired) {
        spawnLockBurstSparks(sparks, KLINE_CENTER_X, KLINE_ZOOM_CENTER_Y, isChroma);
      }

      if (state.revealedModuleCount !== lastHudModuleCount) {
        lastHudModuleCount = state.revealedModuleCount;
        setHudRevealedCount(state.revealedModuleCount);
      }

      // 2. Emit discrete visibility transitions ONLY when active/phase/revealedModules changes
      emitVisibilityIfChanged.current(state.visibility);

      // Update lightweight discrete React HUD flags (at most 4 transitions across entire intro)
      if (state.phase !== lastHudPhase) {
        lastHudPhase = state.phase;
        setHudPhase(state.phase);
      }
      if (state.readyFlashVisible !== lastHudReady) {
        lastHudReady = state.readyFlashVisible;
        setHudReadyFlash(state.readyFlashVisible);
      }

      // 3. Advance bounded particle sparks
      for (let i = sparks.length - 1; i >= 0; i--) {
        const sp = sparks[i];
        sp.life += dtSec;
        if (sp.life >= sp.maxLife) {
          sparks.splice(i, 1);
          continue;
        }
        sp.x += sp.vx * dtSec;
        sp.y += sp.vy * dtSec;
        sp.vy += 180 * dtSec;
      }

      // 4. Paint Canvas2D frame (skip GPU paint if tab is hidden, still let timeline complete!)
      if (!isDocumentHidden() && canvasRef.current) {
        const ctx = resizeCanvasIfNeeded(canvasRef.current);
        if (ctx) {
          drawRoundIntroFrame(ctx, payload, state, bg, sparks, glowAtlas);
        }
      }

      if (!state.active) {
        finishIntro();
        return;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.clearTimeout(watchdogId);
      window.cancelAnimationFrame(rafId);
    };
  }, [activeSession, bg, obs, stageScale, studioPreview, hd, isChroma, previewElapsedMs]);

  const effectivePayload = previewPayload ?? activeSession?.payload ?? null;
  const effectivePhase: RoundIntroPhase = previewTimeline
    ? previewTimeline.phase
    : activeSession
      ? hudPhase
      : 'IDLE';
  const effectiveRevealedCount = previewTimeline
    ? previewTimeline.revealedModuleCount
    : hudRevealedCount;
  const effectiveReadyFlash = previewTimeline
    ? previewTimeline.readyFlashVisible
    : hudReadyFlash;
  const isActive = previewTimeline ? previewTimeline.active : Boolean(activeSession);

  if (!isActive || !effectivePayload) {
    return null;
  }

  const { track, roundId } = effectivePayload;
  const showCrestHero = effectivePhase === 'BLACKOUT';
  const showCrestHeader = effectivePhase === 'KLINE_ZOOM_LOAD';
  const showTacticalDock =
    effectivePhase === 'KLINE_ZOOM_LOAD' ||
    (effectivePhase === 'MODULES_REVEAL' && !effectiveReadyFlash);

  const crestCardCls = isChroma
    ? 'border-2 border-[#FFD166] bg-[#070B16]'
    : 'border border-amber-300/60 bg-[#070B16]/95 shadow-[0_0_52px_rgba(56,189,248,0.28),0_0_24px_rgba(255,209,102,0.22)]';

  const readyBannerCls = isChroma
    ? 'border-2 border-[#FFD166] bg-[#070B16]'
    : 'border-2 border-[#FFD166]/90 bg-gradient-to-r from-[#2c0d18]/96 via-[#141a30]/96 to-[#0b2333]/96 shadow-[0_0_46px_rgba(255,209,102,0.42)]';

  return (
    <div
      data-round-intro-phase={effectivePhase}
      data-round-intro-bg={bg}
      className="pointer-events-none absolute inset-0 z-[70] overflow-hidden select-none"
    >
      {/* Full-Stage 1080×1920 High-DPI Canvas2D Theater & Zoomed K-Line Loader */}
      <canvas
        ref={canvasRef}
        width={STAGE_WIDTH}
        height={STAGE_HEIGHT}
        className="pointer-events-none absolute inset-0 h-full w-full"
      />

      {/* Phase 1 & 2: Luxury Track Crest Card (Center Hero in BLACKOUT -> Elevated Banner in KLINE_ZOOM_LOAD) */}
      {(showCrestHero || showCrestHeader) && (
        <div
          className="absolute inset-x-0 flex justify-center px-[48px]"
          style={{
            top: showCrestHero ? 640 : 332,
            transition: 'top 340ms cubic-bezier(0.16, 1, 0.3, 1), transform 340ms cubic-bezier(0.16, 1, 0.3, 1)',
          }}
        >
          <div
            className={`relative flex w-full max-w-[890px] items-center gap-5 overflow-hidden rounded-3xl px-7 py-5 ${crestCardCls}`}
          >
            {/* Top Neon Accent Bar */}
            <div
              className="pointer-events-none absolute inset-x-0 top-0 h-[3px]"
              style={{
                background: isChroma
                  ? '#FFD166'
                  : `linear-gradient(90deg, ${track.accentColor}, #FFD166, #38BDF8)`,
              }}
            />

            {/* Faceted Track Crest Emblem */}
            <div
              className={`flex shrink-0 items-center justify-center rounded-2xl border-2 text-[50px] leading-none ${
                showCrestHero ? 'h-24 w-24' : 'h-16 w-16 text-[36px]'
              } ${
                isChroma
                  ? 'border-[#FFD166] bg-[#111B33]'
                  : 'border-amber-300/75 bg-gradient-to-br from-[#1b2747] via-[#111930] to-[#080d1b] shadow-[0_0_24px_rgba(255,209,102,0.3)]'
              }`}
            >
              <span aria-hidden="true">{track.emoji}</span>
            </div>

            {/* Track Identity, Code, Band & Round */}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center rounded-full px-3 py-0.5 text-[14px] font-black tracking-widest ${
                    isChroma
                      ? 'border border-[#38BDF8] bg-[#0B2338] text-[#BAE6FD]'
                      : 'border border-sky-400/60 bg-sky-500/20 text-sky-200'
                  }`}
                >
                  {ROUND_INTRO_LABELS.blackoutBadge}
                </span>
                <span
                  className={`num-tabular inline-flex items-center rounded-full px-2.5 py-0.5 text-[14px] font-black tracking-wider ${
                    isChroma
                      ? 'border border-[#FFD166] bg-[#2D1F08] text-[#FEF08A]'
                      : 'border border-amber-400/65 bg-amber-400/20 text-[#FEF08A]'
                  }`}
                >
                  第 {roundId} 局
                </span>
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-3">
                <h2
                  className={`truncate font-black tracking-tight text-white ${
                    showCrestHero ? 'text-[44px] leading-tight' : 'text-[34px] leading-tight'
                  }`}
                >
                  {track.displayName}
                </h2>
                <span className="num-tabular rounded-lg border border-slate-500/60 bg-slate-900 px-2.5 py-0.5 text-[18px] font-black text-slate-200">
                  {track.code}
                </span>
                <span
                  className={`num-tabular rounded-lg border px-2.5 py-0.5 text-[18px] font-black ${
                    isChroma
                      ? 'border-[#FFD166] bg-[#332208] text-[#FFD166]'
                      : 'border-amber-400/70 bg-amber-500/20 text-[#FFD166]'
                  }`}
                >
                  {track.bandLabel}
                </span>
                <span className="rounded-lg border border-cyan-400/50 bg-[#0b2336] px-2.5 py-0.5 text-[15px] font-bold text-cyan-200">
                  {track.sector}
                </span>
              </div>

              {showCrestHero && (
                <p className="mt-2 truncate text-[18px] font-bold tracking-wide text-slate-300">
                  {track.tagline}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Phase 2 & 3: Tactical 5-Zone Activation Strip (below zoomed K-line card) */}
      {showTacticalDock && (
        <div className="absolute inset-x-0 top-[1176px] flex justify-center px-[48px]">
          <div
            className={`flex w-full max-w-[880px] flex-col gap-2.5 rounded-2xl px-5 py-3.5 ${
              isChroma
                ? 'border-2 border-[#38BDF8] bg-[#070B16]'
                : 'border border-sky-400/40 bg-[#070B16]/90 shadow-[0_8px_32px_rgba(0,0,0,0.6)]'
            }`}
          >
            <div className="flex items-center justify-between text-[14px] font-black tracking-widest">
              <span className="text-sky-300">
                {effectivePhase === 'KLINE_ZOOM_LOAD'
                  ? ROUND_INTRO_LABELS.klineLoadingSub
                  : ROUND_INTRO_LABELS.modulesRevealBanner}
              </span>
              <span className="num-tabular text-[#FFD166]">
                {effectiveRevealedCount} / {ROUND_INTRO_STAGE_ORDER.length}{' '}
                {ROUND_INTRO_LABELS.statusOnline}
              </span>
            </div>

            <div className="grid grid-cols-5 gap-2.5">
              {ROUND_INTRO_STAGE_ORDER.map((stageId, idx) => {
                const unlocked = idx < effectiveRevealedCount;
                return (
                  <div
                    key={stageId}
                    className={`flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-[15px] font-black tracking-wide ${
                      unlocked
                        ? isChroma
                          ? 'border-[#FFD166] bg-[#2D1F08] text-[#FEF08A]'
                          : 'border-amber-300/80 bg-amber-400/20 text-[#FEF08A]'
                        : isChroma
                          ? 'border-slate-700 bg-[#0D1426] text-slate-400'
                          : 'border-slate-700/70 bg-slate-900/75 text-slate-400'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        unlocked ? 'bg-[#FFD166]' : 'bg-slate-600'
                      }`}
                    />
                    <span className="truncate">{ROUND_INTRO_MODULE_LABELS[stageId]}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Phase 3 Climax: 420ms Ready Flash Banner */}
      {effectiveReadyFlash && (
        <div className="absolute inset-x-0 top-[560px] flex justify-center px-[48px]">
          <div
            className={`flex flex-col items-center gap-2 rounded-3xl px-9 py-6 text-center ${
              isChroma ? '' : 'anim-banner-in'
            } ${readyBannerCls}`}
          >
            <div className="text-[36px] leading-tight font-black tracking-wide text-[#FEF08A]">
              {ROUND_INTRO_LABELS.readyFlashHeadline}
            </div>
            <div className="text-[19px] font-bold tracking-wider text-slate-100">
              {ROUND_INTRO_LABELS.readyFlashSub}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export const RoundIntroSequence = memo(RoundIntroSequenceImpl);
