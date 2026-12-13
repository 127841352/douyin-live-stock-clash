import { useEffect, useRef } from 'react';
import {
  DEFAULT_ANONYMOUS_NAME,
  TIMING,
  containsForbiddenStageText,
  sanitizeChatText,
  type Candle,
  type GameStateSnapshot,
  type MarketEventCategory,
  type PatternGeometryLineRole,
  type StageBgMode,
  type StageEffectEvent,
  type TechnicalPatternCategory,
  type TechnicalPatternOutcome,
  type TechnicalPatternState,
} from '@livestock/shared';
import type { StageEffectListener } from '../net/useStageSocket';
import {
  IDLE_FEVER_PULSE,
  type FeverAtmosphereTheme,
  type FeverPulseState,
} from './audioEngine';
import {
  CachedTextMeasurer,
  GlowSpriteAtlas,
  computeAdaptiveCanvasDpr,
  isDocumentHidden,
} from './canvasPerfKit';
import { formatPrice, truncateName } from './formatters';
import {
  MIN_RIGHT_TAG_RESERVE,
  PATTERN_APPEAR_DURATION_MS,
  buildGeometryRenderPlan,
  computeAxisGridLabelAlpha,
  computeCalloutHorizontalBounds,
  computeCandleBodyRect,
  computeCandleRhythmMotion,
  computeDtLerpAlpha,
  computePatternAppearProgress,
  computeVolumeMaSeries,
  diagnoseVolumePriceRegime,
  formatEventBannerText,
  formatEventPinLabel,
  getCandleVolumeBreakdown,
  isMarketEventStageEffect,
  layoutPatternKeypoints,
  mergeRightEdgeLevelTags,
  resolveActiveEventCategory,
  resolveEffectEventCategory,
  scaleLinearVolumeBar,
  type CandleEventMarker,
  type RectBox,
  type RightEdgeLevelTagInput,
  type VolumePriceRegimeKind,
  type VolumePriceRegimeTone,
} from './klineGeometry';
import {
  createEventSpectacle,
  drawCandleEventMarkers,
  drawEventImpactBanner,
  drawEventSpectacleBackdrop,
  drawEventSpectacleForeground,
  getEventCategoryPalette,
  type EventSpectacle,
} from './klineEventVfx';
import {
  PATTERN_OUTCOME_DURATION_MS,
  computePinbarCameraTransform,
  createKlineExtrasState,
  createPatternOutcomeVfx,
  createPinbarBulletTimeState,
  drawKlineExtrasBackdrop,
  drawKlineExtrasForeground,
  drawPatternAppearLockStamp,
  drawPinbarBulletTimeOverlay,
  formatGiftCandleStampLabel,
  formatPatternOutcomeTexts,
  pushGiftKlineSpectacle,
  pushWipeoutKlineStorm,
  resetKlineExtrasState,
  resetPinbarBulletTimeState,
  resolvePatternOutcomeTransition,
  stepAndDrawPatternOutcomeVfx,
  stepKlineExtras,
  stepPinbarBulletTimeState,
  triggerPinbarBulletTimeShatter,
  type KlineExtrasState,
  type PatternLineSegmentInput,
  type PatternOutcomeTrackerState,
  type PatternOutcomeVfxState,
  type PinbarBulletTimeState,
  type WipeoutStormSide,
} from './klineVfxExtras';
import {
  IDLE_SURGE_ZOOM_RENDER,
  SURGE_ZOOM_MIN_VISIBLE_BARS,
  dampenPinbarScaleForSurgeZoom,
  type SurgeZoomRenderState,
} from './klineSurgeZoom';

export type KLineVfxAudioEvent =
  | { kind: 'LEVEL_BREAKOUT'; level: 'RES' | 'SUP' | 'NECK'; dir: 'UP' | 'DOWN' }
  | { kind: 'SONIC_BOOM'; isBull: boolean; bodyPct: number }
  | { kind: 'CROSSOVER'; crossKind: 'GOLDEN' | 'DEATH' }
  | { kind: 'RECORD_BREAK'; recordKind: 'NEW_HIGH' | 'NEW_LOW' }
  | { kind: 'STREAK'; direction: 'BULL' | 'BEAR'; count: number }
  | { kind: 'PATTERN_APPEAR'; category: TechnicalPatternCategory; patternName: string }
  | {
      kind: 'PATTERN_OUTCOME';
      outcome: 'SUCCESS' | 'FAILED';
      patternName: string;
      category: TechnicalPatternCategory;
      reason: string;
    }
  | { kind: 'NEEDLE_STAB'; dir: 'UP' | 'DOWN' }
  | { kind: 'NEEDLE_SNAPBACK'; dir: 'UP' | 'DOWN' }
  | { kind: 'VOLUME_SIGNAL'; signalKind: 'EXPAND_UP' | 'EXPAND_DOWN' | 'DRY_UP' };

export interface KLineCanvasProps {
  snapshot: GameStateSnapshot;
  obs: boolean;
  bg: StageBgMode;
  stageScale?: number;
  studioPreview?: boolean;
  hd?: 1 | 2;
  subscribeEffects: (listener: StageEffectListener) => () => void;
  onVfxEvent?: (event: KLineVfxAudioEvent) => void;
  getFeverPulse?: () => FeverPulseState;
  getSurgeZoomState?: () => SurgeZoomRenderState;
  className?: string;
}

const FEVER_THEME_RGB: Readonly<
  Record<FeverAtmosphereTheme, { primary: string; secondary: string; crest: string }>
> = {
  NONE: { primary: '255, 59, 78', secondary: '255, 209, 102', crest: '#FFD166' },
  BULL_FEVER: { primary: '255, 59, 78', secondary: '255, 209, 102', crest: '#FFD166' },
  BEAR_ALARM: { primary: '225, 29, 72', secondary: '168, 85, 247', crest: '#E879F9' },
  CHAOS_STORM: { primary: '34, 211, 238', secondary: '232, 121, 249', crest: '#67E8F9' },
  RESCUE_AURA: { primary: '16, 185, 129', secondary: '255, 209, 102', crest: '#FEF08A' },
  FREEZE_ICE: { primary: '56, 189, 248', secondary: '224, 242, 254', crest: '#E0F2FE' },
  JACKPOT_GOLD: { primary: '255, 209, 102', secondary: '251, 146, 60', crest: '#FFF3B0' },
};

interface FloatingCallout {
  id: string;
  dedupKey: string;
  lane: 0 | 1;
  text: string;
  color: string;
  bgColor: string;
  borderColor: string;
  isVip: boolean;
  createdAt: number;
  durationMs: number;
}

interface ChartSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  alpha: number;
  size: number;
}

interface EnergyComet {
  isBull: boolean;
  isSuper: boolean;
  color: string;
  bright: string;
  startXRatio: number;
  arcBend: number;
  createdAt: number;
  durationMs: number;
  impactFired: boolean;
}

interface CandleImpactRing {
  isBull: boolean;
  isSuper: boolean;
  color: string;
  createdAt: number;
  durationMs: number;
}

interface TrendEmber {
  t: number;
  speed: number;
  size: number;
  offset: number;
  phase: number;
}

interface BreakoutLaserSweep {
  id: string;
  levelPrice: number;
  label: string;
  isUp: boolean;
  primary: string;
  secondary: string;
  createdAt: number;
  durationMs: number;
}

const MAX_CALLOUT_LANES = 2;
const MAX_SEEN_FEED_IDS = 240;
const MAX_ENERGY_COMETS = 10;
const MAX_IMPACT_RINGS = 8;
const MAX_EVENT_SPECTACLES = 2;
const MAX_EVENT_MARKERS = 12;
const MAX_SEEN_EVENT_KEYS = 64;
const TREND_EMBER_COUNT = 22;
const LEVEL_BREAKOUT_COOLDOWN_MS = 4000;

function drawRoundedRect(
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

function stripLeadingNickname(text: string, nickname?: string): string {
  let clean = text.trim();
  if (!nickname) return clean;
  const escaped = nickname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  clean = clean.replace(new RegExp(`^@?${escaped}\\s*[:：]?\\s*`), '').trim();
  return clean || text.trim();
}

function safeStageText(text: string, fallback: string): string {
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  if (!containsForbiddenStageText(trimmed)) return trimmed;
  const sanitized = sanitizeChatText(trimmed, 24);
  if (!sanitized || containsForbiddenStageText(sanitized)) return fallback;
  return sanitized;
}

function formatGiftCalloutText(nickname: string, message: string): string {
  const shortNick = truncateName(nickname, 4);
  if (/嘉年华/.test(message)) {
    return `👑 ${shortNick} · 嘉年华!`;
  }
  if (/火箭/.test(message)) {
    return `🚀 ${shortNick} · 火箭!`;
  }
  if (/跑车/.test(message)) {
    return `🔥 ${shortNick} · 跑车!`;
  }
  const multNum = message.match(/(\d+倍|MAX)/);
  if (multNum) {
    return `🎁 ${shortNick} · ${safeStageText(multNum[1], '助威')}!`;
  }
  return `🎁 ${shortNick} · 强力助威!`;
}

export function getTrendChipStyle(
  pattern: Pick<TechnicalPatternState, 'trendDirection' | 'outcome'>,
  isChroma = false
): {
  label: string;
  bg: string;
  border: string;
  text: string;
} {
  if (pattern.outcome === 'SUCCESS') {
    return {
      label: '✅ 兑现',
      bg: isChroma ? '#713f12' : 'rgba(245, 158, 11, 0.34)',
      border: '#FFD166',
      text: '#FEF08A',
    };
  }
  if (pattern.outcome === 'FAILED') {
    return {
      label: '💥 反转',
      bg: isChroma ? '#4c0519' : 'rgba(225, 29, 72, 0.34)',
      border: '#E879F9',
      text: '#F5D0FE',
    };
  }
  if (pattern.trendDirection === 'UPTREND') {
    return {
      label: '▲ 上冲',
      bg: 'rgba(255, 77, 109, 0.28)',
      border: 'rgba(255, 107, 129, 0.82)',
      text: '#FF8A95',
    };
  }
  if (pattern.trendDirection === 'DOWNTREND') {
    return isChroma
      ? {
          label: '▼ 下压',
          bg: 'rgba(6, 182, 212, 0.28)',
          border: 'rgba(34, 211, 238, 0.82)',
          text: '#67E8F9',
        }
      : {
          label: '▼ 下压',
          bg: 'rgba(0, 208, 132, 0.25)',
          border: 'rgba(46, 240, 165, 0.8)',
          text: '#5EEAD4',
        };
  }
  return {
    label: '◆ 蓄力',
    bg: 'rgba(245, 158, 11, 0.25)',
    border: 'rgba(255, 209, 102, 0.78)',
    text: '#FFD166',
  };
}

function computeFallbackEma(candles: Candle[], period: number): number[] {
  const result: number[] = [];
  if (candles.length === 0) return result;
  const k = 2 / (period + 1);
  let prev = candles[0].close;
  for (let i = 0; i < candles.length; i++) {
    const val = i === 0 ? candles[i].close : candles[i].close * k + prev * (1 - k);
    result.push(val);
    prev = val;
  }
  return result;
}

export function buildKlineRoundKey(
  snap: Pick<GameStateSnapshot, 'roundId' | 'roundStartedAt' | 'stock' | 'candles'>
): string {
  const epoch = snap.roundStartedAt ?? snap.candles[0]?.timestamp ?? 0;
  return `${snap.roundId}:${snap.stock.code}:${epoch}`;
}

export const NEEDLE_EXTEND_SHADOW_PCT = 0.0035;
export const NEEDLE_SNAPBACK_RECOIL_PCT = 0.0045;

export interface ActiveNeedleWickStepResult {
  displayHigh: number;
  displayLow: number;
  upperShadowPct: number;
  lowerShadowPct: number;
  upperExtending: boolean;
  lowerExtending: boolean;
  upperPierceActive: boolean;
  lowerPierceActive: boolean;
  upperRecoilPct: number;
  lowerRecoilPct: number;
  upperSnapBackReady: boolean;
  lowerSnapBackReady: boolean;
}

/**
 * Smoothly interpolates active candle high/low wick tips at 60fps toward backend targets,
 * clamped cleanly around livePrice & open, and flags live needle-tip pierce (> 0.35%)
 * and snap-back recoil (>= 0.45%) windows for visual sparks & energy core rendering.
 */
export function stepActiveNeedleWick(params: {
  prevHigh: number;
  prevLow: number;
  targetHigh: number;
  targetLow: number;
  open: number;
  livePrice: number;
  dt: number;
  prevClose: number;
}): ActiveNeedleWickStepResult {
  const { prevHigh, prevLow, targetHigh, targetLow, open, livePrice, dt, prevClose } = params;
  const alpha = computeDtLerpAlpha(dt, 18);

  const highDiff = targetHigh - prevHigh;
  const rawHigh = Math.abs(highDiff) < 0.004 ? targetHigh : prevHigh + highDiff * alpha;
  const lowDiff = targetLow - prevLow;
  const rawLow = Math.abs(lowDiff) < 0.004 ? targetLow : prevLow + lowDiff * alpha;

  const displayHigh = Math.max(livePrice, open, rawHigh);
  const displayLow = Math.min(livePrice, open, rawLow);

  const refPrice = Math.max(0.01, open > 0 ? open : prevClose);
  const bodyTop = Math.max(open, livePrice);
  const bodyBottom = Math.min(open, livePrice);

  const upperShadowPct = Math.max(0, (displayHigh - bodyTop) / refPrice);
  const lowerShadowPct = Math.max(0, (bodyBottom - displayLow) / refPrice);

  const upperExtending =
    displayHigh - prevHigh > refPrice * 0.00015 || targetHigh - displayHigh > refPrice * 0.0004;
  const lowerExtending =
    prevLow - displayLow > refPrice * 0.00015 || displayLow - targetLow > refPrice * 0.0004;

  const upperPierceActive = upperShadowPct > NEEDLE_EXTEND_SHADOW_PCT && upperExtending;
  const lowerPierceActive = lowerShadowPct > NEEDLE_EXTEND_SHADOW_PCT && lowerExtending;

  const upperRecoilPct = Math.max(0, (displayHigh - livePrice) / refPrice);
  const lowerRecoilPct = Math.max(0, (livePrice - displayLow) / refPrice);

  const upperSnapBackReady =
    upperShadowPct > NEEDLE_EXTEND_SHADOW_PCT &&
    upperRecoilPct >= NEEDLE_SNAPBACK_RECOIL_PCT &&
    !upperExtending;
  const lowerSnapBackReady =
    lowerShadowPct > NEEDLE_EXTEND_SHADOW_PCT &&
    lowerRecoilPct >= NEEDLE_SNAPBACK_RECOIL_PCT &&
    !lowerExtending;

  return {
    displayHigh,
    displayLow,
    upperShadowPct,
    lowerShadowPct,
    upperExtending,
    lowerExtending,
    upperPierceActive,
    lowerPierceActive,
    upperRecoilPct,
    lowerRecoilPct,
    upperSnapBackReady,
    lowerSnapBackReady,
  };
}

/**
 * Resolves which pin-bar needle direction (`'UP' | 'DOWN' | null`) should fire `NEEDLE_STAB`
 * on the current frame. Suppresses passive opposite-side shadows while one wick is actively
 * extending (or after the active side already fired on this candle) so e.g. a red candle
 * (`open > prevPrice >= low`) spiking upward (`NEEDLE_UP`) ALWAYS fires `'UP'`, never `'DOWN'`.
 */
export function resolveActiveNeedleStabDirection(params: {
  needleState: ActiveNeedleWickStepResult;
  upperStabPlayed: boolean;
  lowerStabPlayed: boolean;
  paused: boolean;
}): 'UP' | 'DOWN' | null {
  const { needleState, upperStabPlayed, lowerStabPlayed, paused } = params;
  if (paused) return null;

  const upperPassiveAllowed =
    needleState.upperShadowPct > NEEDLE_EXTEND_SHADOW_PCT &&
    !needleState.lowerExtending &&
    !lowerStabPlayed &&
    needleState.upperShadowPct >= needleState.lowerShadowPct;
  const lowerPassiveAllowed =
    needleState.lowerShadowPct > NEEDLE_EXTEND_SHADOW_PCT &&
    !needleState.upperExtending &&
    !upperStabPlayed &&
    needleState.lowerShadowPct >= needleState.upperShadowPct;

  const upperReady = !upperStabPlayed && (needleState.upperPierceActive || upperPassiveAllowed);
  const lowerReady = !lowerStabPlayed && (needleState.lowerPierceActive || lowerPassiveAllowed);

  if (!upperReady && !lowerReady) return null;
  if (upperReady && !lowerReady) return 'UP';
  if (lowerReady && !upperReady) return 'DOWN';

  // Both sides ready on the same frame: prefer actively piercing side, then larger shadow
  if (needleState.upperPierceActive && !needleState.lowerPierceActive) return 'UP';
  if (needleState.lowerPierceActive && !needleState.upperPierceActive) return 'DOWN';
  return needleState.upperShadowPct >= needleState.lowerShadowPct ? 'UP' : 'DOWN';
}

export function KLineCanvas({
  snapshot,
  obs,
  bg,
  stageScale,
  studioPreview = false,
  hd,
  subscribeEffects,
  onVfxEvent,
  getFeverPulse,
  getSurgeZoomState,
  className = '',
}: KLineCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const snapshotRef = useRef<GameStateSnapshot>(snapshot);
  snapshotRef.current = snapshot;

  const bgRef = useRef<StageBgMode>(bg);
  bgRef.current = bg;

  const stageScaleRef = useRef<number | undefined>(stageScale);
  stageScaleRef.current = stageScale;

  const studioPreviewRef = useRef<boolean>(studioPreview);
  studioPreviewRef.current = studioPreview;

  const hdRef = useRef<1 | 2 | undefined>(hd);
  hdRef.current = hd;

  const syncDprRef = useRef<(() => void) | null>(null);

  // Quantized adaptive DPR resync when viewport scale or explicit hd override changes
  useEffect(() => {
    const timer = window.setTimeout(() => {
      syncDprRef.current?.();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [stageScale, studioPreview, obs, hd]);

  const onVfxEventRef = useRef(onVfxEvent);
  onVfxEventRef.current = onVfxEvent;

  const getFeverPulseRef = useRef(getFeverPulse);
  getFeverPulseRef.current = getFeverPulse;

  const getSurgeZoomStateRef = useRef(getSurgeZoomState);
  getSurgeZoomStateRef.current = getSurgeZoomState;

  const lastStreakSigRef = useRef<{ seeded: boolean; sig: string | null }>({
    seeded: false,
    sig: null,
  });
  const lastVolRegimeRef = useRef<{ seeded: boolean; kind: VolumePriceRegimeKind | null }>({
    seeded: false,
    kind: null,
  });

  const displayPriceRef = useRef<number>(snapshot.currentPrice);
  const displayActiveHighRef = useRef<number>(snapshot.activeCandle.high);
  const displayActiveLowRef = useRef<number>(snapshot.activeCandle.low);
  const activeCandleIndexRef = useRef<number>(snapshot.activeCandle.index);
  const needleVfxRef = useRef<{
    seeded: boolean;
    lastSparkAt: number;
    lowerStabSoundPlayed: boolean;
    upperStabSoundPlayed: boolean;
    lowerStabFiredAt: number;
    upperStabFiredAt: number;
    lowerSnapFlashed: boolean;
    upperSnapFlashed: boolean;
    lowerSnapAnchor: number;
    upperSnapAnchor: number;
    snapFlashUntil: number;
    snapFlashDurationMs: number;
    snapFlashSide: 'LOWER' | 'UPPER' | null;
    snapTipPrice: number;
  }>({
    seeded: false,
    lastSparkAt: 0,
    lowerStabSoundPlayed: false,
    upperStabSoundPlayed: false,
    lowerStabFiredAt: 0,
    upperStabFiredAt: 0,
    lowerSnapFlashed: false,
    upperSnapFlashed: false,
    lowerSnapAnchor: snapshot.activeCandle.low,
    upperSnapAnchor: snapshot.activeCandle.high,
    snapFlashUntil: 0,
    snapFlashDurationMs: 540,
    snapFlashSide: null,
    snapTipPrice: snapshot.currentPrice,
  });
  const pinbarBulletTimeRef = useRef<PinbarBulletTimeState | null>(null);
  if (!pinbarBulletTimeRef.current) {
    pinbarBulletTimeRef.current = createPinbarBulletTimeState();
  }
  const lastLiveTipRef = useRef<{
    x: number;
    yHigh: number;
    yLow: number;
    yClose: number;
    highPrice: number;
    lowPrice: number;
    candleIndex: number;
  }>({
    x: 0,
    yHigh: 0,
    yLow: 0,
    yClose: 0,
    highPrice: snapshot.activeCandle.high,
    lowPrice: snapshot.activeCandle.low,
    candleIndex: snapshot.activeCandle.index,
  });
  const camMinRef = useRef<number | null>(null);
  const camMaxRef = useRef<number | null>(null);
  const lastRoundKeyRef = useRef<string>(buildKlineRoundKey(snapshot));
  const calloutsRef = useRef<FloatingCallout[]>([]);
  const sparksRef = useRef<ChartSpark[]>([]);
  const cometsRef = useRef<EnergyComet[]>([]);
  const impactRingsRef = useRef<CandleImpactRing[]>([]);
  const seenFeedIdsRef = useRef<Set<string>>(new Set());
  const initializedFeedRef = useRef<boolean>(false);
  const shakeRef = useRef<number>(0);
  const flashRef = useRef<{ color: string; alpha: number }>({ color: '#FF3B4E', alpha: 0 });
  const lastHeadPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const cooldownBurstRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });
  const patternPulseUntilRef = useRef<number>(0);
  const patternAppearRef = useRef<{
    startedAt: number;
    durationMs: number;
    category: TechnicalPatternCategory;
    patternName: string;
  }>({
    startedAt: 0,
    durationMs: PATTERN_APPEAR_DURATION_MS,
    category: 'NEUTRAL',
    patternName: '',
  });
  const lastPatternSigRef = useRef<{ seeded: boolean; sig: string | null; progress: number }>({
    seeded: false,
    sig: null,
    progress: 0,
  });
  const lastPatternOutcomeRef = useRef<PatternOutcomeTrackerState>({
    seeded: false,
    sig: '',
    outcome: null,
  });
  const patternOutcomeVfxRef = useRef<PatternOutcomeVfxState | null>(null);
  const lastGeometrySegmentsRef = useRef<PatternLineSegmentInput[]>([]);
  const candleBirthMapRef = useRef<Map<number, number>>(new Map());
  const initializedCandlesRef = useRef<boolean>(false);
  const candleMotionOffsetXRef = useRef<number[]>([]);
  const candleMotionOffsetYRef = useRef<number[]>([]);
  const eventSpectaclesRef = useRef<EventSpectacle[]>([]);
  const eventMarkersRef = useRef<CandleEventMarker[]>([]);
  const seenEventKeysRef = useRef<Map<string, number>>(new Map());
  const initializedActiveEventsRef = useRef<boolean>(false);
  const sonarClockRef = useRef<number>(0);
  const momentumVelRef = useRef<number>(0);
  const prevPriceForBreakoutRef = useRef<number | null>(null);
  const breakoutCooldownsRef = useRef<Map<string, number>>(new Map());
  const breakoutLasersRef = useRef<BreakoutLaserSweep[]>([]);
  const lastAmbientCometAtRef = useRef<number>(0);
  const trendEmbersRef = useRef<TrendEmber[] | null>(null);
  if (!trendEmbersRef.current) {
    const embers: TrendEmber[] = [];
    for (let i = 0; i < TREND_EMBER_COUNT; i++) {
      embers.push({
        t: i / TREND_EMBER_COUNT,
        speed: 0.14 + (i % 5) * 0.032,
        size: 1.9 + (i % 3) * 0.85,
        offset: ((i % 5) - 2) * 1.4,
        phase: (i * 1.37) % (Math.PI * 2),
      });
    }
    trendEmbersRef.current = embers;
  }
  const vfxExtrasRef = useRef<KlineExtrasState | null>(null);
  if (!vfxExtrasRef.current) {
    vfxExtrasRef.current = createKlineExtrasState();
  }

  const emitHeadSparks = (color: string, count: number) => {
    const head = lastHeadPosRef.current;
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 1.6 + Math.random() * 4.8;
      sparksRef.current.push({
        x: head.x,
        y: head.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.9,
        color,
        alpha: 1,
        size: 2 + Math.random() * 2.8,
      });
    }
    if (sparksRef.current.length > 140) {
      sparksRef.current.splice(0, sparksRef.current.length - 140);
    }
  };

  const emitDirectionalSparks = (
    originX: number,
    originY: number,
    isBull: boolean,
    count: number,
    isChroma: boolean
  ) => {
    const palette = isBull
      ? ['#FFD166', '#FF3B4E', '#FFF3B0', '#FF7584']
      : isChroma
        ? ['#67E8F9', '#06B6D4', '#E0F2FE', '#38BDF8']
        : ['#34F5AE', '#00D084', '#38BDF8', '#A7F3D0'];
    const baseAngle = isBull ? -Math.PI / 2 : Math.PI / 2;
    for (let i = 0; i < count; i++) {
      const spread = (Math.random() - 0.5) * 1.65;
      const angle = baseAngle + spread;
      const speed = 2.0 + Math.random() * 4.4;
      sparksRef.current.push({
        x: originX + (Math.random() - 0.5) * 6,
        y: originY + (Math.random() - 0.5) * 4,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        color: palette[i % palette.length],
        alpha: 1,
        size: 2.1 + Math.random() * 2.4,
      });
    }
    if (sparksRef.current.length > 140) {
      sparksRef.current.splice(0, sparksRef.current.length - 140);
    }
  };

  const emitNeedlePierceSparks = (
    tipX: number,
    tipY: number,
    isLower: boolean,
    count: number,
    isSnapBurst = false
  ) => {
    const palette = isSnapBurst
      ? ['#FFFFFF', '#FFD166', '#22D3EE', '#FFF3B0', '#67E8F9']
      : ['#FFD166', '#22D3EE', '#FFF3B0', '#67E8F9'];
    // Pierce sprays dramatically off the penetrating needle tip; snap-back bursts radially & back toward the body
    const baseAngle = isSnapBurst
      ? isLower
        ? -Math.PI / 2
        : Math.PI / 2
      : isLower
        ? Math.PI / 2
        : -Math.PI / 2;
    const spreadSpan = isSnapBurst ? Math.PI * 1.55 : Math.PI * 1.18;
    for (let i = 0; i < count; i++) {
      const angle = baseAngle + (Math.random() - 0.5) * spreadSpan;
      const speed = (isSnapBurst ? 2.4 : 1.7) + Math.random() * (isSnapBurst ? 4.4 : 3.2);
      sparksRef.current.push({
        x: tipX + (Math.random() - 0.5) * 4,
        y: tipY + (Math.random() - 0.5) * 3,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        color: palette[i % palette.length],
        alpha: 1,
        size: (isSnapBurst ? 2.2 : 1.7) + Math.random() * 2.2,
      });
    }
    if (sparksRef.current.length > 140) {
      sparksRef.current.splice(0, sparksRef.current.length - 140);
    }
  };

  const pushCallout = (entry: Omit<FloatingCallout, 'lane'>) => {
    const list = calloutsRef.current;
    const now = entry.createdAt;

    for (let i = list.length - 1; i >= 0; i--) {
      if (now - list[i].createdAt >= list[i].durationMs) {
        list.splice(i, 1);
      }
    }

    const dupIdx = list.findIndex((c) => c.dedupKey === entry.dedupKey);
    if (dupIdx !== -1) {
      const prevLane = list[dupIdx].lane;
      list[dupIdx] = { ...entry, lane: prevLane };
      return;
    }

    const usedLanes = new Set<number>(list.map((c) => c.lane));
    let chosenLane: 0 | 1 = 0;
    if (!usedLanes.has(0)) {
      chosenLane = 0;
    } else if (!usedLanes.has(1)) {
      chosenLane = 1;
    } else {
      let oldestIdx = 0;
      for (let i = 1; i < list.length; i++) {
        if (list[i].createdAt < list[oldestIdx].createdAt) oldestIdx = i;
      }
      chosenLane = list[oldestIdx].lane;
      list.splice(oldestIdx, 1);
    }

    list.push({ ...entry, lane: chosenLane });
    if (list.length > MAX_CALLOUT_LANES) {
      list.splice(0, list.length - MAX_CALLOUT_LANES);
    }
  };

  const pushEnergyComet = (
    isBull: boolean,
    now: number,
    isSuper = false,
    bypassCoalesce = false,
    barrageSlot?: { index: number; total: number }
  ) => {
    const isChroma = bgRef.current === 'chroma';
    const bearMain = isChroma ? '#06B6D4' : '#00D084';
    const bearBright = isChroma ? '#67E8F9' : '#5EEAD4';

    // Coalesce burst super-comets on same side within 220ms into one energized golden super-comet
    // (bypassed for intentional multi-comet gift barrages so all volley trajectories render)
    if (isSuper && !bypassCoalesce) {
      const existing = cometsRef.current.find(
        (c) => c.isSuper && c.isBull === isBull && now - c.createdAt < 220
      );
      if (existing) {
        existing.createdAt = now;
        existing.impactFired = false;
        return;
      }
    }

    const spreadFrac =
      barrageSlot && barrageSlot.total > 1
        ? barrageSlot.index / (barrageSlot.total - 1)
        : Math.random();
    const startXRatio = barrageSlot
      ? 0.08 + spreadFrac * 0.62
      : isBull
        ? 0.08 + Math.random() * 0.24
        : 0.36 + Math.random() * 0.24;
    const arcBend = barrageSlot
      ? (spreadFrac - 0.5) * 96 + (isBull ? -22 : 22)
      : (isBull ? -1 : 1) * (34 + Math.random() * 44);
    const durationStagger = barrageSlot ? barrageSlot.index * 55 : 0;

    const comet: EnergyComet = {
      isBull,
      isSuper,
      color: isSuper ? '#FFD166' : isBull ? '#FF3B4E' : bearMain,
      bright: isSuper ? '#FFF3B0' : isBull ? '#FF8A95' : bearBright,
      startXRatio,
      arcBend,
      createdAt: now,
      durationMs: (isSuper ? 560 : 480) + durationStagger,
      impactFired: false,
    };

    if (cometsRef.current.length >= MAX_ENERGY_COMETS) {
      const dropIdx = cometsRef.current.findIndex((c) => !c.isSuper);
      cometsRef.current.splice(dropIdx !== -1 ? dropIdx : 0, 1);
    }
    cometsRef.current.push(comet);
  };

  const triggerEventSpectacle = (params: {
    eventId?: string;
    category: MarketEventCategory;
    rawTitle: string;
    templateId?: string;
    vfxStyle?: string;
    isRandom: boolean;
    candleIndex?: number;
    markerOnly?: boolean;
  }) => {
    const now = performance.now();
    const snap = snapshotRef.current;
    const isChroma = bgRef.current === 'chroma';
    const pinLabel = formatEventPinLabel(params.rawTitle, params.category, safeStageText);
    const bannerText = formatEventBannerText(
      params.rawTitle,
      params.category,
      params.isRandom,
      safeStageText
    );

    const seen = seenEventKeysRef.current;
    const idKey = params.eventId ? `id:${params.eventId}` : null;
    const semKey = `sem:${params.category}:${pinLabel}`;

    if (idKey && seen.has(idKey)) return;
    const prevSemAt = seen.get(semKey);
    if (prevSemAt !== undefined && now - prevSemAt < 3000) {
      if (idKey) seen.set(idKey, now);
      return;
    }

    if (idKey) seen.set(idKey, now);
    seen.set(semKey, now);
    while (seen.size > MAX_SEEN_EVENT_KEYS) {
      const oldest = seen.keys().next().value;
      if (oldest !== undefined) seen.delete(oldest);
      else break;
    }

    // Anchor permanent vertical event marker pin onto exact candle index
    const targetCandleIdx =
      typeof params.candleIndex === 'number' && Number.isFinite(params.candleIndex)
        ? Math.round(params.candleIndex)
        : snap.activeCandle.index;
    const matchedCandle =
      snap.activeCandle.index === targetCandleIdx
        ? snap.activeCandle
        : snap.candles.find((c) => c.index === targetCandleIdx);
    const anchorPrice = matchedCandle ? matchedCandle.close : snap.currentPrice;
    const markerId = params.eventId ?? `${params.category}-${targetCandleIdx}-${Math.round(now)}`;

    const existingMarkerIdx = eventMarkersRef.current.findIndex((m) => m.id === markerId);
    const marker: CandleEventMarker = {
      id: markerId,
      candleIndex: targetCandleIdx,
      price: anchorPrice,
      category: params.category,
      pinLabel,
      createdAt: params.markerOnly ? now - 7000 : now,
    };
    if (existingMarkerIdx !== -1) {
      eventMarkersRef.current[existingMarkerIdx] = marker;
    } else {
      eventMarkersRef.current.push(marker);
      if (eventMarkersRef.current.length > MAX_EVENT_MARKERS) {
        eventMarkersRef.current.splice(0, eventMarkersRef.current.length - MAX_EVENT_MARKERS);
      }
    }

    if (params.markerOnly) return;

    // Launch bespoke 60fps Canvas2D spectacle matched to category
    const spectacle = createEventSpectacle({
      id: markerId,
      eventKey: semKey,
      category: params.category,
      bannerText,
      now,
    });
    eventSpectaclesRef.current.push(spectacle);
    if (eventSpectaclesRef.current.length > MAX_EVENT_SPECTACLES) {
      eventSpectaclesRef.current.splice(0, eventSpectaclesRef.current.length - MAX_EVENT_SPECTACLES);
    }

    const pal = getEventCategoryPalette(params.category, isChroma);
    if (params.category === 'BULL') {
      shakeRef.current = Math.max(shakeRef.current, 5.5);
      flashRef.current = { color: '#FF3B4E', alpha: Math.max(flashRef.current.alpha, 0.18) };
      emitHeadSparks('#FFD166', 18);
      emitHeadSparks('#FF3B4E', 14);
      pushEnergyComet(true, now, true);
    } else if (params.category === 'BEAR') {
      emitHeadSparks(pal.primary, 18);
      emitHeadSparks('#A855F7', 12);
      pushEnergyComet(false, now, true);
    } else if (params.category === 'CHAOS') {
      shakeRef.current = Math.max(shakeRef.current, 6);
      flashRef.current = { color: '#F59E0B', alpha: Math.max(flashRef.current.alpha, 0.15) };
      emitHeadSparks('#FF3B4E', 14);
      emitHeadSparks(pal.secondary, 14);
    } else if (params.category === 'RESCUE') {
      flashRef.current = { color: '#FFD166', alpha: Math.max(flashRef.current.alpha, 0.17) };
      emitHeadSparks('#FFD166', 22);
      emitHeadSparks('#FFFBEB', 10);
    } else {
      flashRef.current = { color: '#38BDF8', alpha: Math.max(flashRef.current.alpha, 0.18) };
      emitHeadSparks('#BAE6FD', 18);
      emitHeadSparks('#38BDF8', 12);
    }

    // Server-triggered pin-bar / whipsaw events (`双向极速突刺` / `whipsaw_pinbar`) reliably ignite
    // the bullet-time zoom + radial spiderweb glass shatter & NEEDLE_STAB event immediately!
    const pinbarText = `${params.rawTitle} ${params.templateId ?? ''} ${params.vfxStyle ?? ''}`;
    if (/突刺|\u63d2\u9488|whipsaw_pinbar/i.test(pinbarText) && pinbarBulletTimeRef.current) {
      const c = snap.activeCandle;
      const bodyTop = Math.max(c.open, snap.currentPrice);
      const bodyBot = Math.min(c.open, snap.currentPrice);
      const upSpan = Math.max(0, c.high - bodyTop);
      const downSpan = Math.max(0, bodyBot - c.low);
      const dir: 'UP' | 'DOWN' =
        upSpan > downSpan ? 'UP' : downSpan > upSpan ? 'DOWN' : snap.currentPrice >= c.open ? 'UP' : 'DOWN';
      const tip = lastLiveTipRef.current;
      const head = lastHeadPosRef.current;
      const ax = tip.x > 0 ? tip.x : head.x;
      const ay = tip.x > 0 ? (dir === 'UP' ? tip.yHigh : tip.yLow) : head.y;
      const anchorPrice = dir === 'UP' ? c.high : c.low;

      triggerPinbarBulletTimeShatter(pinbarBulletTimeRef.current, {
        dir,
        anchorX: ax,
        anchorY: ay,
        anchorPrice,
        anchorCandleIndex: c.index,
        now,
        isChroma,
      });
      const nv = needleVfxRef.current;
      const recentlyFired =
        dir === 'UP'
          ? nv.upperStabSoundPlayed && now - nv.upperStabFiredAt < 1200
          : nv.lowerStabSoundPlayed && now - nv.lowerStabFiredAt < 1200;
      if (!recentlyFired) {
        if (dir === 'UP') {
          nv.upperStabSoundPlayed = true;
          nv.upperStabFiredAt = now;
        } else {
          nv.lowerStabSoundPlayed = true;
          nv.lowerStabFiredAt = now;
        }
        onVfxEventRef.current?.({ kind: 'NEEDLE_STAB', dir });
      }
    }
  };

  // Reset smooth interpolation & Y-axis camera when switching rounds, track, or server restart
  const firstCandleTimestamp = snapshot.candles[0]?.timestamp;
  useEffect(() => {
    const key = buildKlineRoundKey(snapshot);
    if (lastRoundKeyRef.current !== key) {
      lastRoundKeyRef.current = key;
      displayPriceRef.current = snapshot.currentPrice;
      displayActiveHighRef.current = snapshot.activeCandle.high;
      displayActiveLowRef.current = snapshot.activeCandle.low;
      activeCandleIndexRef.current = snapshot.activeCandle.index;
      needleVfxRef.current = {
        seeded: false,
        lastSparkAt: 0,
        lowerStabSoundPlayed: false,
        upperStabSoundPlayed: false,
        lowerStabFiredAt: 0,
        upperStabFiredAt: 0,
        lowerSnapFlashed: false,
        upperSnapFlashed: false,
        lowerSnapAnchor: snapshot.activeCandle.low,
        upperSnapAnchor: snapshot.activeCandle.high,
        snapFlashUntil: 0,
        snapFlashDurationMs: 540,
        snapFlashSide: null,
        snapTipPrice: snapshot.currentPrice,
      };
      if (pinbarBulletTimeRef.current) {
        resetPinbarBulletTimeState(pinbarBulletTimeRef.current);
      }
      camMinRef.current = null;
      camMaxRef.current = null;
      calloutsRef.current = [];
      cometsRef.current = [];
      impactRingsRef.current = [];
      eventSpectaclesRef.current = [];
      eventMarkersRef.current = [];
      seenEventKeysRef.current.clear();
      seenFeedIdsRef.current.clear();
      initializedActiveEventsRef.current = false;
      cooldownBurstRef.current = { count: 0, lastAt: 0 };
      patternPulseUntilRef.current = 0;
      patternAppearRef.current = {
        startedAt: 0,
        durationMs: PATTERN_APPEAR_DURATION_MS,
        category: 'NEUTRAL',
        patternName: '',
      };
      lastPatternSigRef.current = { seeded: true, sig: null, progress: 0 };
      lastPatternOutcomeRef.current = { seeded: true, sig: '', outcome: null };
      patternOutcomeVfxRef.current = null;
      lastGeometrySegmentsRef.current = [];
      candleBirthMapRef.current.clear();
      initializedCandlesRef.current = false;
      prevPriceForBreakoutRef.current = snapshot.currentPrice;
      breakoutCooldownsRef.current.clear();
      breakoutLasersRef.current = [];
      momentumVelRef.current = 0;
      lastStreakSigRef.current = { seeded: false, sig: null };
      lastVolRegimeRef.current = { seeded: false, kind: null };
      if (vfxExtrasRef.current) {
        resetKlineExtrasState(vfxExtrasRef.current);
      }
    }
  }, [
    snapshot.roundId,
    snapshot.roundStartedAt,
    snapshot.stock.code,
    snapshot.currentPrice,
    firstCandleTimestamp,
  ]);

  // Also launch Canvas2D spectacles & candle pins whenever newly appearing activeEvents arrive in snapshot
  useEffect(() => {
    const isInitial = !initializedActiveEventsRef.current;
    initializedActiveEventsRef.current = true;
    for (const ev of snapshot.activeEvents) {
      if (ev.kind === 'GIFT_CATALYST' || ev.templateId.startsWith('like_cannon')) continue;
      const ageMs = Math.max(0, snapshot.serverTime - ev.startedAt);
      const markerOnly = isInitial && ageMs > 2500;
      triggerEventSpectacle({
        eventId: ev.id,
        category: resolveActiveEventCategory(ev),
        rawTitle: ev.title,
        templateId: ev.templateId,
        vfxStyle: ev.vfxStyle,
        isRandom: ev.isRandom ?? !ev.triggeredBy,
        candleIndex: ev.candleIndex,
        markerOnly,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.activeEvents]);

  // Pulse TA radar briefly when backend signals a pattern trigger
  useEffect(() => {
    if (snapshot.pattern?.signalJustTriggered) {
      patternPulseUntilRef.current = Math.max(
        patternPulseUntilRef.current,
        performance.now() + 2600
      );
    }
  }, [snapshot.pattern?.signalJustTriggered, snapshot.pattern?.id, snapshot.pattern?.stageLabel]);

  // Trigger holographic entrance animation + sound effect whenever a new potential TA structure appears
  useEffect(() => {
    const pat = snapshot.pattern;
    const sig = pat ? `${pat.id}:${pat.startCandleIndex}` : null;
    const patProgress = pat?.progress ?? 0;
    if (!lastPatternSigRef.current.seeded) {
      lastPatternSigRef.current = { seeded: true, sig, progress: patProgress };
      return;
    }
    if (!pat || !sig) {
      lastPatternSigRef.current.sig = null;
      lastPatternSigRef.current.progress = 0;
      return;
    }
    const isSameSig = sig === lastPatternSigRef.current.sig;
    const isRetriggeredReset = isSameSig && patProgress + 0.08 < lastPatternSigRef.current.progress;
    if (isSameSig && !isRetriggeredReset) {
      lastPatternSigRef.current.progress = patProgress;
      return;
    }
    lastPatternSigRef.current.sig = sig;
    lastPatternSigRef.current.progress = patProgress;

    const now = performance.now();
    patternAppearRef.current = {
      startedAt: now,
      durationMs: PATTERN_APPEAR_DURATION_MS,
      category: pat.category,
      patternName: pat.name,
    };
    patternPulseUntilRef.current = Math.max(patternPulseUntilRef.current, now + 2400);

    const isChromaNow = bgRef.current === 'chroma';
    const accentColor =
      pat.category === 'BULLISH'
        ? '#FF5C6C'
        : pat.category === 'BEARISH'
          ? isChromaNow
            ? '#22D3EE'
            : '#34F5AE'
          : '#FFD166';

    shakeRef.current = Math.max(shakeRef.current, 2.4);
    flashRef.current = {
      color: accentColor,
      alpha: Math.max(flashRef.current.alpha, 0.14),
    };
    emitHeadSparks(accentColor, 14);
    onVfxEventRef.current?.({
      kind: 'PATTERN_APPEAR',
      category: pat.category,
      patternName: pat.name,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.pattern?.id, snapshot.pattern?.startCandleIndex, snapshot.pattern?.progress, snapshot.roundId]);

  // Detect clean pattern outcome transitions (PENDING | undefined -> SUCCESS | FAILED) with ZERO F5 false fires
  useEffect(() => {
    const pat = snapshot.pattern;
    const res = resolvePatternOutcomeTransition(lastPatternOutcomeRef.current, pat);
    lastPatternOutcomeRef.current = res.next;
    if (!pat || !res.firedOutcome) return;

    const now = performance.now();
    const outcome: Exclude<TechnicalPatternOutcome, 'PENDING'> = res.firedOutcome;
    const formatted = formatPatternOutcomeTexts(
      outcome,
      pat.name,
      pat.category,
      pat.outcomeReason
    );

    patternOutcomeVfxRef.current = createPatternOutcomeVfx({
      outcome,
      patternName: formatted.patternName,
      category: pat.category,
      reason: formatted.reason,
      now,
      outcomePrice: pat.outcomePrice,
      outcomeCandleIndex: pat.outcomeCandleIndex,
      capturedSegments: lastGeometrySegmentsRef.current,
    });

    patternPulseUntilRef.current = Math.max(
      patternPulseUntilRef.current,
      now + PATTERN_OUTCOME_DURATION_MS
    );

    if (outcome === 'SUCCESS') {
      shakeRef.current = Math.max(shakeRef.current, 4.5);
      flashRef.current = {
        color: '#FFD166',
        alpha: Math.max(flashRef.current.alpha, 0.18),
      };
    } else {
      shakeRef.current = Math.max(shakeRef.current, 6.5);
      flashRef.current = {
        color: '#E11D48',
        alpha: Math.max(flashRef.current.alpha, 0.22),
      };
    }

    onVfxEventRef.current?.({
      kind: 'PATTERN_OUTCOME',
      outcome,
      patternName: formatted.patternName,
      category: pat.category,
      reason: formatted.reason,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    snapshot.pattern?.id,
    snapshot.pattern?.startCandleIndex,
    snapshot.pattern?.outcome,
    snapshot.pattern?.outcomeReason,
    snapshot.pattern?.outcomePrice,
    snapshot.pattern?.outcomeCandleIndex,
    snapshot.roundId,
  ]);

  // Promote notable feed entries into strictly non-overlapping 3-lane compliant callouts
  useEffect(() => {
    const now = performance.now();
    const feed = snapshot.tradeFeed;
    const seen = seenFeedIdsRef.current;

    // On initial mount (e.g. mid-round OBS F5 refresh), silently seed existing feed IDs without bursting stale comets/callouts
    if (!initializedFeedRef.current) {
      initializedFeedRef.current = true;
      for (const item of feed) {
        if (item?.id) seen.add(item.id);
      }
      while (seen.size > MAX_SEEN_FEED_IDS) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
        else break;
      }
      return;
    }

    for (let i = Math.min(feed.length - 1, 5); i >= 0; i--) {
      const item = feed[i];
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      while (seen.size > MAX_SEEN_FEED_IDS) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
        else break;
      }

      if (
        item.userId === 'system' ||
        item.userId === 'market' ||
        item.kind === 'LIMIT_UP' ||
        item.kind === 'LIMIT_DOWN' ||
        item.kind === 'BOARD_BROKEN' ||
        item.kind === 'EVENT' ||
        item.kind === 'SYSTEM'
      ) {
        continue;
      }

      const isVip = item.isBot === false;
      const isBull = item.kind === 'BUY';
      const isBear = item.kind === 'SHORT';
      const isCooldown = item.kind === 'LIQUIDATION';
      const isGift = item.kind === 'GIFT';

      if (isBull || isBear) {
        if (isVip || (item.notional && item.notional >= 900)) {
          pushEnergyComet(isBull, now, false);
        }
      }

      if (
        isVip ||
        item.highlight ||
        isCooldown ||
        isGift ||
        (item.notional && item.notional >= 1200)
      ) {
        let text = '';
        let dedupKey = `${item.kind}:${item.userId}`;
        if (isGift) {
          text = formatGiftCalloutText(item.nickname, item.message);
          dedupKey = `GIFT:${item.userId}`;
        } else if (isCooldown) {
          const isDeliveryWipe = /黄袍|外卖/.test(item.message);
          if (isDeliveryWipe) {
            if (now - cooldownBurstRef.current.lastAt < 1800) {
              cooldownBurstRef.current.count += 1;
            } else {
              cooldownBurstRef.current.count = 1;
            }
            cooldownBurstRef.current.lastAt = now;
            const cnt = cooldownBurstRef.current.count;
            text =
              cnt > 1
                ? `🛵 连续${cnt}人黄袍加身!`
                : `🛵 ${truncateName(item.nickname, 4)} · 黄袍加身!`;
            dedupKey = 'MOUNTAIN_BURST';
          } else {
            text = `⚡ ${truncateName(item.nickname, 4)} · 护盾留底!`;
            dedupKey = `STOPOUT:${item.userId}`;
          }
        } else if (isBull) {
          text = `🔥 ${truncateName(item.nickname, 4)} · 买涨!`;
        } else if (isBear) {
          text = `⚡ ${truncateName(item.nickname, 4)} · 买跌!`;
        } else {
          continue;
        }

        const isChroma = bgRef.current === 'chroma';
        pushCallout({
          id: item.id,
          dedupKey,
          text: safeStageText(text, '🔥 红绿激烈交锋！'),
          color: isVip
            ? '#FEF08A'
            : isGift
              ? '#FFE599'
              : isCooldown
                ? '#BAE6FD'
                : isBull
                  ? '#FFE4E6'
                  : isChroma
                    ? '#CFFAFE'
                    : '#D1FAE5',
          bgColor: isVip
            ? 'rgba(12, 74, 110, 0.94)'
            : isGift
              ? 'rgba(120, 75, 10, 0.92)'
              : isCooldown
                ? 'rgba(30, 58, 138, 0.9)'
                : isBull
                  ? 'rgba(153, 27, 45, 0.9)'
                  : isChroma
                    ? 'rgba(8, 102, 128, 0.94)'
                    : 'rgba(6, 95, 70, 0.9)',
          borderColor: isVip
            ? '#38BDF8'
            : isGift
              ? '#FFD166'
              : isCooldown
                ? '#7DD3FC'
                : isBull
                  ? '#FF3B4E'
                  : isChroma
                    ? '#06B6D4'
                    : '#00D084',
          isVip,
          createdAt: now,
          durationMs: isVip ? 3400 : 2700,
        });
      }
    }
  }, [snapshot.tradeFeed]);

  // Direct stage effects -> instant candle sparks, arrival pulses, random event spectacles & callouts
  useEffect(() => {
    return subscribeEffects((effect: StageEffectEvent) => {
      const now = performance.now();
      const emitSparks = emitHeadSparks;

      if (isMarketEventStageEffect(effect)) {
        triggerEventSpectacle({
          eventId: effect.meta?.eventId ?? effect.id,
          category: resolveEffectEventCategory(effect),
          rawTitle: effect.title,
          templateId: effect.meta?.templateId,
          vfxStyle: effect.meta?.vfxStyle ?? effect.vfxStyle,
          isRandom: effect.meta?.isRandom ?? true,
          candleIndex: effect.meta?.candleIndex,
        });
        return;
      }

      switch (effect.type) {
        case 'BIG_ORDER': {
          const isBull = effect.side !== 'SHORT';
          const isVip = effect.isBot === false;
          const color = isBull ? '#FF3B4E' : bgRef.current === 'chroma' ? '#06B6D4' : '#00D084';
          emitSparks(color, 14);
          pushEnergyComet(isBull, now, true);
          const rawNick = effect.nickname ?? DEFAULT_ANONYMOUS_NAME;
          const cleanAction = safeStageText(
            stripLeadingNickname(effect.title, rawNick).slice(0, 6),
            isBull ? '买涨!' : '买跌!'
          );
          const shortVerb = /买涨|看涨|冲|红|升|攻/.test(cleanAction)
            ? '买涨!'
            : /买跌|看跌|压|绿|降|击/.test(cleanAction)
              ? '买跌!'
              : isBull
                ? '买涨!'
                : '买跌!';
          pushCallout({
            id: effect.id,
            dedupKey: `BIG:${effect.userId ?? rawNick}`,
            text: `${isBull ? '🔥' : '⚡'} ${truncateName(rawNick, 4)} · ${shortVerb}`,
            color: '#FFFFFF',
            bgColor: isVip
              ? 'rgba(12, 74, 110, 0.95)'
              : isBull
                ? 'rgba(185, 28, 52, 0.94)'
                : bgRef.current === 'chroma'
                  ? 'rgba(8, 102, 128, 0.96)'
                  : 'rgba(4, 120, 87, 0.94)',
            borderColor: isVip ? '#FFD166' : color,
            isVip,
            createdAt: now,
            durationMs: 3100,
          });
          break;
        }
        case 'PATTERN_BREAKOUT': {
          const isBull = effect.side !== 'SHORT';
          patternPulseUntilRef.current = now + 3200;
          flashRef.current = {
            color: isBull ? '#FFD166' : '#38BDF8',
            alpha: 0.24,
          };
          emitSparks(isBull ? '#FFD166' : '#38BDF8', 20);
          pushCallout({
            id: effect.id,
            dedupKey: 'PATTERN_SIGNAL',
            text: `📐 ${safeStageText(effect.title, '关键形态冲关！')}`,
            color: '#FEF08A',
            bgColor: 'rgba(88, 28, 135, 0.92)',
            borderColor: '#FFD166',
            isVip: true,
            createdAt: now,
            durationMs: 3400,
          });
          break;
        }
        case 'LIMIT_UP_SEAL':
        case 'FLOOR_TO_CEILING': {
          shakeRef.current = Math.max(shakeRef.current, 10);
          flashRef.current = { color: '#FF3B4E', alpha: 0.42 };
          emitSparks('#FFD166', 28);
          emitSparks('#FF3B4E', 18);
          pushEnergyComet(true, now, true);
          break;
        }
        case 'LIMIT_DOWN_SEAL': {
          const bearCol = bgRef.current === 'chroma' ? '#06B6D4' : '#00D084';
          shakeRef.current = Math.max(shakeRef.current, 9);
          flashRef.current = { color: bearCol, alpha: 0.38 };
          emitSparks(bearCol, 24);
          pushEnergyComet(false, now, true);
          break;
        }
        case 'BOARD_BROKEN': {
          shakeRef.current = Math.max(shakeRef.current, 12);
          flashRef.current = { color: '#FFD166', alpha: 0.45 };
          emitSparks('#FFD166', 28);
          break;
        }
        case 'LIQUIDATION_BURST': {
          const rawCount = Number(effect.meta?.wipeoutCount);
          const wipeoutCount =
            Number.isFinite(rawCount) && rawCount >= 3 ? Math.round(rawCount) : 3;
          const rawDelivery = Number(effect.meta?.deliveryCount);
          const deliveryCount =
            effect.meta?.deliveryCount !== undefined && Number.isFinite(rawDelivery)
              ? Math.max(0, Math.min(wipeoutCount, Math.round(rawDelivery)))
              : undefined;
          const rawScore = Number(effect.meta?.wipedScore ?? effect.amount);
          const wipedScore =
            Number.isFinite(rawScore) && rawScore > 0 ? Math.round(rawScore) : 1500;
          const rawSwing = Number(effect.meta?.swingPts);
          const swingPts =
            Number.isFinite(rawSwing) && rawSwing > 0 ? rawSwing : 5.0;
          const metaSide = effect.meta?.wipedSide;
          const wipedSide: WipeoutStormSide =
            metaSide === 'SHORT' || metaSide === 'BOTH'
              ? metaSide
              : effect.side === 'LONG'
                ? 'SHORT'
                : 'LONG';
          const isMega =
            effect.severity === 'EXTREME' ||
            effect.meta?.intensityTier === 'MEGA' ||
            wipeoutCount >= 8 ||
            wipedScore >= 5000;
          const snap = snapshotRef.current;
          const targetCandleIdx =
            typeof effect.meta?.candleIndex === 'number' &&
            Number.isFinite(effect.meta.candleIndex)
              ? Math.round(effect.meta.candleIndex)
              : snap.activeCandle.index;

          if (vfxExtrasRef.current) {
            pushWipeoutKlineStorm(vfxExtrasRef.current, {
              id: effect.id,
              wipedSide,
              wipeoutCount,
              deliveryCount,
              wipedScore,
              swingPts,
              isMega,
              candleIndex: targetCandleIdx,
              now,
            });
          }
          // Clear competing order/rooftop mini callout pills so WipeoutStormSpectacle owns the K-line plot cleanly
          calloutsRef.current.length = 0;

          // Pin a permanent round-scoped vertical marker onto the exact triggering candle
          const matchedCandle =
            snap.activeCandle.index === targetCandleIdx
              ? snap.activeCandle
              : snap.candles.find((c) => c.index === targetCandleIdx);
          const anchorPrice = matchedCandle ? matchedCandle.close : snap.currentPrice;
          const markerId = `wipe-${effect.id || targetCandleIdx}`;
          const markerCategory: MarketEventCategory =
            wipedSide === 'SHORT' ? 'BULL' : wipedSide === 'BOTH' ? 'CHAOS' : 'BEAR';
          const rawPin =
            deliveryCount === 0
              ? `⚡ ${wipeoutCount}单清零`
              : `🛵 ${wipeoutCount}人清零`;
          const marker: CandleEventMarker = {
            id: markerId,
            candleIndex: targetCandleIdx,
            price: anchorPrice,
            category: markerCategory,
            pinLabel: safeStageText(rawPin, '⚡ 连环清零'),
            createdAt: now,
          };
          const existingIdx = eventMarkersRef.current.findIndex((m) => m.id === markerId);
          if (existingIdx !== -1) {
            eventMarkersRef.current[existingIdx] = marker;
          } else {
            eventMarkersRef.current.push(marker);
            if (eventMarkersRef.current.length > MAX_EVENT_MARKERS) {
              eventMarkersRef.current.splice(
                0,
                eventMarkersRef.current.length - MAX_EVENT_MARKERS
              );
            }
          }

          const isChromaNow = bgRef.current === 'chroma';
          const sideSparkCol =
            wipedSide === 'SHORT'
              ? '#FF3B4E'
              : wipedSide === 'BOTH'
                ? '#C084FC'
                : isChromaNow
                  ? '#06B6D4'
                  : '#00D084';
          shakeRef.current = Math.max(shakeRef.current, isMega ? 13 : 9.5);
          flashRef.current = {
            color: '#F59E0B',
            alpha: Math.max(flashRef.current.alpha, isMega ? 0.38 : 0.3),
          };
          emitSparks('#FFD166', isMega ? 24 : 18);
          emitSparks(sideSparkCol, 16);
          pushEnergyComet(wipedSide === 'SHORT', now, true, true);
          break;
        }
        case 'MOUNTAIN_COOLDOWN': {
          shakeRef.current = Math.max(shakeRef.current, 6);
          emitSparks('#7DD3FC', 14);
          break;
        }
        case 'GIFT_SHIELD_BLOCK': {
          emitSparks('#38BDF8', 16);
          break;
        }
        case 'LIKE_CANNON_FIRE':
        case 'RETAIL_RALLY': {
          const isBull = effect.side !== 'SHORT';
          const bearCol = bgRef.current === 'chroma' ? '#06B6D4' : '#00D084';
          shakeRef.current = Math.max(shakeRef.current, 4.5);
          flashRef.current = { color: isBull ? '#FF3B4E' : bearCol, alpha: 0.16 };
          emitSparks(isBull ? '#FFD166' : bgRef.current === 'chroma' ? '#67E8F9' : '#5EEAD4', 20);
          pushEnergyComet(isBull, now, true);
          break;
        }
        case 'GIFT_SPECTACLE': {
          const tier = effect.giftTier ?? 'MICRO';
          const isChromaNow = bgRef.current === 'chroma';
          if (!effect.side) {
            // Neutral spectator gift -> celebratory golden sparkle flash with ZERO directional push stamp/comet
            flashRef.current = {
              color: '#FFD166',
              alpha: Math.max(
                flashRef.current.alpha,
                tier === 'LEGENDARY' || tier === 'EPIC' ? 0.14 : 0.08
              ),
            };
            emitSparks('#FFD166', tier === 'LEGENDARY' || tier === 'EPIC' ? 24 : 12);
            break;
          }
          const isBull = effect.side !== 'SHORT';
          const campColor = isBull ? '#FF3B4E' : isChromaNow ? '#22D3EE' : '#00D084';
          const stampLabel = formatGiftCandleStampLabel(tier, isBull, undefined, effect.title);

          if (vfxExtrasRef.current) {
            pushGiftKlineSpectacle(vfxExtrasRef.current, {
              id: effect.id,
              giftTier: tier,
              isBull,
              now,
              label: stampLabel,
              rawTitle: effect.title,
            });
          }

          if (tier === 'MICRO') {
            shakeRef.current = Math.max(shakeRef.current, 1.5);
            flashRef.current = {
              color: campColor,
              alpha: Math.max(flashRef.current.alpha, 0.07),
            };
            emitSparks(campColor, 8);
            pushEnergyComet(isBull, now, false, true);
          } else if (tier === 'SMALL') {
            shakeRef.current = Math.max(shakeRef.current, 2.5);
            flashRef.current = {
              color: isBull ? '#FF5C6C' : campColor,
              alpha: Math.max(flashRef.current.alpha, 0.11),
            };
            emitSparks('#FFD166', 6);
            emitSparks(campColor, 8);
            pushEnergyComet(isBull, now, true, true);
          } else if (tier === 'MEDIUM') {
            shakeRef.current = Math.max(shakeRef.current, 4.0);
            flashRef.current = {
              color: '#FFD166',
              alpha: Math.max(flashRef.current.alpha, 0.15),
            };
            emitSparks('#FFD166', 12);
            emitSparks(campColor, 8);
            pushEnergyComet(isBull, now, true, true, { index: 0, total: 2 });
            pushEnergyComet(isBull, now, false, true, { index: 1, total: 2 });
          } else {
            const tierImpact: Record<
              'LARGE' | 'WHALE' | 'EPIC' | 'LEGENDARY',
              { shake: number; flash: number; goldSparks: number; comets: number }
            > = {
              LARGE: { shake: 7.0, flash: 0.22, goldSparks: 20, comets: 3 },
              WHALE: { shake: 8.5, flash: 0.28, goldSparks: 26, comets: 4 },
              EPIC: { shake: 9.8, flash: 0.33, goldSparks: 30, comets: 5 },
              LEGENDARY: { shake: 11.0, flash: 0.38, goldSparks: 36, comets: 6 },
            };
            const cfg = tierImpact[tier];
            shakeRef.current = Math.max(shakeRef.current, cfg.shake);
            flashRef.current = {
              color: '#FFD166',
              alpha: Math.max(flashRef.current.alpha, cfg.flash),
            };
            emitSparks('#FFD166', cfg.goldSparks);
            emitSparks(campColor, 10);
            for (let c = 0; c < cfg.comets; c++) {
              pushEnergyComet(isBull, now, c % 2 === 0, true, { index: c, total: cfg.comets });
            }
          }
          break;
        }
      }
    });
  }, [subscribeEffects]);

  // 60fps Canvas2D Rendering Loop
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const glowAtlas = new GlowSpriteAtlas();
    const textMeasurer = new CachedTextMeasurer();

    let width = Math.max(320, container.clientWidth);
    let height = Math.max(200, container.clientHeight);
    const computeTargetDpr = () =>
      computeAdaptiveCanvasDpr({
        obs,
        devicePixelRatio: window.devicePixelRatio || 1,
        stageScale: stageScaleRef.current,
        studioPreview: studioPreviewRef.current,
        hd: hdRef.current,
      });
    let dpr = computeTargetDpr();

    const applyCanvasBackingSize = (force = false) => {
      const nextW = Math.max(320, container.clientWidth);
      const nextH = Math.max(200, container.clientHeight);
      const nextDpr = computeTargetDpr();
      if (!force && nextW === width && nextH === height && nextDpr === dpr) {
        return;
      }
      width = nextW;
      height = nextH;
      dpr = nextDpr;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };
    applyCanvasBackingSize(true);
    syncDprRef.current = () => applyCanvasBackingSize(false);

    const ro = new ResizeObserver(() => applyCanvasBackingSize(false));
    ro.observe(container);

    let rafId = 0;
    let lastFrameTime: number | null = null;

    const render = (now: number) => {
      if (isDocumentHidden()) {
        lastFrameTime = null;
        rafId = window.requestAnimationFrame(render);
        return;
      }
      const rawDt = lastFrameTime === null ? 1 / 60 : (now - lastFrameTime) / 1000;
      lastFrameTime = now;
      const dt = Math.max(0.001, Math.min(0.1, rawDt));
      const frameScale = dt * 60;

      const snap = snapshotRef.current;
      const pattern = snap.pattern;
      const orderFlow = snap.orderFlow;
      const fever = getFeverPulseRef.current?.() ?? IDLE_FEVER_PULSE;

      // Frame-rate-independent dt-normalized live index smoothing (30/60/120fps locked within 0.01)
      const priceDiff = snap.currentPrice - displayPriceRef.current;
      const absImpulse = Math.abs(priceDiff) / Math.max(1, snap.prevClose);
      momentumVelRef.current = Math.max(
        momentumVelRef.current * Math.pow(0.92, frameScale),
        Math.min(1, absImpulse * 160)
      );
      sonarClockRef.current = (sonarClockRef.current + dt * (0.76 + momentumVelRef.current * 1.15)) % 1;
      if (Math.abs(priceDiff) < 0.004) {
        displayPriceRef.current = snap.currentPrice;
      } else {
        displayPriceRef.current += priceDiff * computeDtLerpAlpha(dt, 18);
      }
      const livePrice = displayPriceRef.current;

      // Smooth 60fps active pin-bar needle high/low interpolation (resets cleanly on new candle index)
      if (snap.activeCandle.index !== activeCandleIndexRef.current) {
        activeCandleIndexRef.current = snap.activeCandle.index;
        const seedPrice = Math.min(
          Math.max(livePrice, snap.activeCandle.low),
          snap.activeCandle.high
        );
        displayActiveHighRef.current = Math.max(snap.activeCandle.open, seedPrice);
        displayActiveLowRef.current = Math.min(snap.activeCandle.open, seedPrice);
        needleVfxRef.current = {
          seeded: true,
          lastSparkAt: 0,
          lowerStabSoundPlayed: false,
          upperStabSoundPlayed: false,
          lowerStabFiredAt: 0,
          upperStabFiredAt: 0,
          lowerSnapFlashed: false,
          upperSnapFlashed: false,
          lowerSnapAnchor: displayActiveLowRef.current,
          upperSnapAnchor: displayActiveHighRef.current,
          snapFlashUntil: 0,
          snapFlashDurationMs: 540,
          snapFlashSide: null,
          snapTipPrice: seedPrice,
        };
      }

      const needleState = stepActiveNeedleWick({
        prevHigh: displayActiveHighRef.current,
        prevLow: displayActiveLowRef.current,
        targetHigh: snap.activeCandle.high,
        targetLow: snap.activeCandle.low,
        open: snap.activeCandle.open,
        livePrice,
        dt,
        prevClose: snap.prevClose,
      });
      displayActiveHighRef.current = needleState.displayHigh;
      displayActiveLowRef.current = needleState.displayLow;

      // On initial F5 / round mount, silently seed pre-existing wick shadows so stale candles never shatter glass
      if (!needleVfxRef.current.seeded) {
        needleVfxRef.current.seeded = true;
        if (needleState.lowerShadowPct > NEEDLE_EXTEND_SHADOW_PCT) {
          needleVfxRef.current.lowerStabSoundPlayed = true;
          needleVfxRef.current.lowerSnapFlashed = needleState.lowerSnapBackReady;
        }
        if (needleState.upperShadowPct > NEEDLE_EXTEND_SHADOW_PCT) {
          needleVfxRef.current.upperStabSoundPlayed = true;
          needleVfxRef.current.upperSnapFlashed = needleState.upperSnapBackReady;
        }
      }

      const needleRefPrice = Math.max(
        0.01,
        snap.activeCandle.open > 0 ? snap.activeCandle.open : snap.prevClose
      );
      if (
        needleVfxRef.current.lowerSnapFlashed &&
        snap.activeCandle.low < needleVfxRef.current.lowerSnapAnchor - needleRefPrice * 0.0018
      ) {
        needleVfxRef.current.lowerSnapFlashed = false;
        needleVfxRef.current.lowerStabSoundPlayed = false;
      }
      if (
        needleVfxRef.current.upperSnapFlashed &&
        snap.activeCandle.high > needleVfxRef.current.upperSnapAnchor + needleRefPrice * 0.0018
      ) {
        needleVfxRef.current.upperSnapFlashed = false;
        needleVfxRef.current.upperStabSoundPlayed = false;
      }

      // Combine historical candles + live active candle smoothly
      const baseCandles: Candle[] = snap.candles;
      const active: Candle = {
        ...snap.activeCandle,
        close: livePrice,
        high: needleState.displayHigh,
        low: needleState.displayLow,
      };
      const allCandles: Candle[] =
        baseCandles.length > 0 && baseCandles[baseCandles.length - 1].index === active.index
          ? [...baseCandles.slice(0, -1), active]
          : [...baseCandles, active];

      // Read 60fps Surge Cinema Camera Zoom state early so window count, Y-axis & X-axis zoom natively in Canvas2D!
      const surgeZoom = getSurgeZoomStateRef.current?.() ?? IDLE_SURGE_ZOOM_RENDER;
      const cameraZoom = surgeZoom.active ? Math.max(0, Math.min(1, surgeZoom.cameraZoom)) : 0;
      const surgeZoomActive =
        surgeZoom.active && Math.max(surgeZoom.progress, cameraZoom) > 0.05;

      // True Native In-Canvas Camera Zoom: smoothly glide from maxBars (40-50) down to 14 GIANT hero live candles
      // via continuous floating-point effectiveBars (ZERO discrete jumping, Retina DPR razor-sharpness!)
      const maxBars = width >= 960 ? 50 : 40;
      const restVisible = allCandles.slice(-maxBars);
      const restSlotCount = Math.max(20, restVisible.length);
      const targetZoomBars = Math.min(SURGE_ZOOM_MIN_VISIBLE_BARS, restSlotCount);
      const effectiveBars = restSlotCount + (targetZoomBars - restSlotCount) * cameraZoom;
      const isIntegerBars = Math.abs(effectiveBars - Math.round(effectiveBars)) < 0.001;
      const drawCount = Math.min(
        allCandles.length,
        cameraZoom > 0.001
          ? Math.max(1, isIntegerBars ? Math.round(effectiveBars) : Math.ceil(effectiveBars) + 1)
          : maxBars
      );
      const visible = allCandles.slice(-drawCount);

      // Compute viewport layout (giant K-line plot + crisp capped flow sub-panel + bold right price axis)
      const padLeft = 14;
      const padRight = 108;
      const padTop = 56;
      const padBottom = 10;
      const plotW = Math.max(120, width - padLeft - padRight);
      const totalPlotH = Math.max(120, height - padTop - padBottom);
      const flowH = Math.max(76, Math.min(98, Math.round(totalPlotH * 0.2)));
      const priceH = Math.max(120, totalPlotH - flowH - 10);
      const flowTop = padTop + priceH + 10;

      // Dynamic price min/max target: rest framing blends smoothly into tight zoomed focus over rightmost candles
      let minP = snap.prevClose * 0.986;
      let maxP = snap.prevClose * 1.014;
      for (const c of restVisible) {
        if (c.low < minP) minP = c.low;
        if (c.high > maxP) maxP = c.high;
      }

      if (pattern) {
        const bandSpan = Math.max(0.01, snap.limitUpPrice - snap.limitDownPrice);
        const includeSoftLevel = (level: number | undefined) => {
          if (level === undefined || !Number.isFinite(level)) return;
          if (level < snap.limitDownPrice || level > snap.limitUpPrice) return;
          if (minP - level < bandSpan * 0.32) {
            minP = Math.min(minP, level);
          }
          if (level - maxP < bandSpan * 0.32) {
            maxP = Math.max(maxP, level);
          }
        };

        includeSoftLevel(pattern.supportPrice);
        includeSoftLevel(pattern.resistancePrice);
        includeSoftLevel(pattern.necklinePrice);

        if (pattern.geometryLines) {
          for (const line of pattern.geometryLines) {
            includeSoftLevel(line.y1Price);
            includeSoftLevel(line.y2Price);
          }
        }
        if (pattern.keypoints) {
          for (const kp of pattern.keypoints) {
            includeSoftLevel(kp.price);
          }
        }
      }

      const spanRaw = Math.max(maxP - minP, snap.prevClose * 0.024);
      if (
        snap.limitStatus.state === 'LIMIT_UP' ||
        snap.limitUpPrice - maxP < spanRaw * 0.42
      ) {
        maxP = Math.max(maxP, snap.limitUpPrice);
      }
      if (
        snap.limitStatus.state === 'LIMIT_DOWN' ||
        minP - snap.limitDownPrice < spanRaw * 0.42
      ) {
        minP = Math.min(minP, snap.limitDownPrice);
      }

      const paddedSpan = Math.max(maxP - minP, snap.prevClose * 0.02);
      const restTargetMin = minP - paddedSpan * 0.13;
      const restTargetMax = maxP + paddedSpan * 0.15;

      let targetMin = restTargetMin;
      let targetMax = restTargetMax;
      if (cameraZoom > 0.001) {
        const yFocusCount = Math.max(1, Math.min(allCandles.length, Math.ceil(effectiveBars)));
        const yFocusSlice = allCandles.slice(-yFocusCount);
        let focusMin = Number.POSITIVE_INFINITY;
        let focusMax = Number.NEGATIVE_INFINITY;
        for (const c of yFocusSlice) {
          if (c.low < focusMin) focusMin = c.low;
          if (c.high > focusMax) focusMax = c.high;
        }
        if (!Number.isFinite(focusMin) || !Number.isFinite(focusMax)) {
          focusMin = snap.prevClose * 0.99;
          focusMax = snap.prevClose * 1.01;
        }
        if (snap.limitStatus.state === 'LIMIT_UP') {
          focusMax = Math.max(focusMax, snap.limitUpPrice);
        }
        if (snap.limitStatus.state === 'LIMIT_DOWN') {
          focusMin = Math.min(focusMin, snap.limitDownPrice);
        }
        const focusSpan = Math.max(focusMax - focusMin, snap.prevClose * 0.008);
        const zoomPadRatio = 0.14 + (0.09 - 0.14) * cameraZoom;
        const zoomTargetMin = focusMin - focusSpan * zoomPadRatio;
        const zoomTargetMax = focusMax + focusSpan * zoomPadRatio;

        targetMin = restTargetMin + (zoomTargetMin - restTargetMin) * cameraZoom;
        targetMax = restTargetMax + (zoomTargetMax - restTargetMax) * cameraZoom;
      }

      if (camMinRef.current === null || camMaxRef.current === null) {
        camMinRef.current = targetMin;
        camMaxRef.current = targetMax;
      } else {
        const camAlpha = computeDtLerpAlpha(dt, 9 + 5 * cameraZoom);
        camMinRef.current += (targetMin - camMinRef.current) * camAlpha;
        camMaxRef.current += (targetMax - camMaxRef.current) * camAlpha;
      }
      const yMin = camMinRef.current;
      const yMax = Math.max(yMin + 0.001, camMaxRef.current);

      const priceToY = (p: number) =>
        padTop + ((yMax - p) / Math.max(0.0001, yMax - yMin)) * priceH;

      // Rigorous real candle volume histogram scale + 10-bar volume MA (ZERO windowBuyPower inflation!)
      const allVolumeMa = computeVolumeMaSeries(allCandles, 10);
      const visibleVolumeMa = allVolumeMa.slice(-visible.length);
      const visibleVolumes = visible.map((c) => getCandleVolumeBreakdown(c));
      let maxVisibleVol = 1;
      for (let i = 0; i < visibleVolumes.length; i++) {
        if (visibleVolumes[i].totalVolume > maxVisibleVol) {
          maxVisibleVol = visibleVolumes[i].totalVolume;
        }
        const maVal = visibleVolumeMa[i];
        if (maVal !== undefined && maVal > maxVisibleVol) {
          maxVisibleVol = maVal;
        }
      }

      // Apply dt-normalized screen shake decay
      let shakeX = 0;
      let shakeY = 0;
      if (shakeRef.current > 0.15) {
        shakeX = (Math.random() - 0.5) * shakeRef.current;
        shakeY = (Math.random() - 0.5) * shakeRef.current;
        shakeRef.current *= Math.pow(0.86, frameScale);
      } else {
        shakeRef.current = 0;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const isChroma = bg === 'chroma';
      const bearRgb = isChroma ? '6, 182, 212' : '0, 208, 132';
      const bearMainHex = isChroma ? '#06B6D4' : '#00D084';
      const bearBrightHex = isChroma ? '#22D3EE' : '#34F5AE';
      const bearLightHex = isChroma ? '#67E8F9' : '#5EEAD4';

      // Backdrop surface
      if (bg === 'transparent') {
        ctx.fillStyle = 'rgba(8, 12, 24, 0.84)';
      } else if (isChroma) {
        ctx.fillStyle = '#0D1426';
      } else {
        const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
        bgGrad.addColorStop(0, '#0C1326');
        bgGrad.addColorStop(1, '#080D1B');
        ctx.fillStyle = bgGrad;
      }
      ctx.fillRect(0, 0, width, height);

      ctx.translate(shakeX, shakeY);

      // Precompute continuous zoomed candlestick X geometry & live price pill center
      const usableW = plotW * (0.89 + 0.02 * cameraZoom);
      const stepX = usableW / Math.max(1, effectiveBars);
      const maxBodyW = 18 + (42 - 18) * cameraZoom;
      const bodyRatio = 0.74 - 0.06 * cameraZoom;
      const bodyW = Math.max(7, Math.min(maxBodyW, stepX * bodyRatio));
      const firstVisibleIndex = visible[0]?.index ?? 0;
      const lastVisibleIndex = visible[visible.length - 1]?.index ?? firstVisibleIndex;
      const latestSlot = Math.min(Math.max(0, allCandles.length - 1), effectiveBars - 1) + 0.5;
      const latestCandleX = padLeft + latestSlot * stepX;
      const plotOriginX = latestCandleX - (Math.max(1, visible.length) - 0.5) * stepX;
      // Continuous virtual first index so index-based overlays align sub-pixel-exact with zoomed bars
      const virtualFirstIndex = lastVisibleIndex - (latestCandleX - padLeft) / stepX + 0.5;

      // Record exact live wick tip screen metrics for async event triggers (e.g. whipsaw_pinbar)
      const liveAxisY = priceToY(livePrice);
      const activeTipHighY = priceToY(needleState.displayHigh);
      const activeTipLowY = priceToY(needleState.displayLow);
      lastLiveTipRef.current = {
        x: latestCandleX,
        yHigh: activeTipHighY,
        yLow: activeTipLowY,
        yClose: liveAxisY,
        highPrice: needleState.displayHigh,
        lowPrice: needleState.displayLow,
        candleIndex: snap.activeCandle.index,
      };

      // Step Pin-Bar Bullet-Time Slow-Mo Camera Zoom & Glass Shard Physics
      const pinbarState = pinbarBulletTimeRef.current!;
      let liveZoomAnchorX: number | undefined;
      let liveZoomAnchorY: number | undefined;
      if (pinbarState.active) {
        if (pinbarState.anchorCandleIndex === snap.activeCandle.index) {
          liveZoomAnchorX = latestCandleX;
          liveZoomAnchorY = pinbarState.dir === 'UP' ? activeTipHighY : activeTipLowY;
        } else if (
          pinbarState.anchorCandleIndex >= firstVisibleIndex &&
          pinbarState.anchorCandleIndex <= lastVisibleIndex
        ) {
          liveZoomAnchorX =
            plotOriginX + (pinbarState.anchorCandleIndex - firstVisibleIndex + 0.5) * stepX;
          liveZoomAnchorY = priceToY(pinbarState.anchorPrice);
        } else if (pinbarState.anchorPrice > 0) {
          liveZoomAnchorY = priceToY(pinbarState.anchorPrice);
        }
      }

      let pinbarCamera = stepPinbarBulletTimeState(pinbarState, {
        now,
        dt,
        padLeft,
        padTop,
        plotW,
        priceH,
        liveAnchorX: liveZoomAnchorX,
        liveAnchorY: liveZoomAnchorY,
      });
      if (surgeZoomActive && pinbarCamera.scale > 1.0005) {
        pinbarCamera = computePinbarCameraTransform({
          scale: dampenPinbarScaleForSurgeZoom(pinbarCamera.scale, surgeZoom),
          anchorX: pinbarState.anchorX,
          anchorY: pinbarState.anchorY,
          padLeft,
          padTop,
          plotW,
          priceH,
        });
      }
      const isCameraZoomed = pinbarCamera.scale > 1.0005;
      const zoomY = (y: number) => pinbarCamera.scale * y + pinbarCamera.ty;

      const patternAppear = computePatternAppearProgress(
        patternAppearRef.current.startedAt,
        now,
        patternAppearRef.current.durationMs
      );
      const isPatternPulsing = Boolean(
        pattern &&
          (pattern.signalJustTriggered || patternAppear.active || now < patternPulseUntilRef.current)
      );
      const patternPulseGlow = isPatternPulsing ? 0.55 + 0.45 * Math.sin(now / 120) : 0;

      const pillH = 34;
      const zoomedLiveAxisY = zoomY(liveAxisY);
      const livePillY = Math.max(
        padTop,
        Math.min(padTop + priceH - pillH, zoomedLiveAxisY - pillH / 2)
      );
      const livePillCenterY = livePillY + pillH / 2;

      // =========================================================================
      // VOLUME SUB-PANEL (Un-Zoomed Grounded Histogram + 10-Bar Moving Baseline)
      // Rendered BEFORE entering the clipped Bullet-Time Price Plot camera group!
      // =========================================================================
      const vGridCount = 5;
      for (let i = 1; i < vGridCount; i++) {
        const vx = padLeft + (plotW * i) / vGridCount;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.055)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(vx) + 0.5, flowTop);
        ctx.lineTo(Math.round(vx) + 0.5, padTop + totalPlotH);
        ctx.stroke();
      }

      // Separator line between K-Line plot and Bidirectional Order Flow sub-panel
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, flowTop - 5.5);
      ctx.lineTo(padLeft + plotW + padRight - 6, flowTop - 5.5);
      ctx.stroke();

      const flowHeaderH = 30;
      const barPlotTop = flowTop + flowHeaderH;
      const barBottom = flowTop + flowH - 2;
      const barMaxH = Math.max(20, barBottom - barPlotTop);
      const headerMidY = flowTop + flowHeaderH * 0.5 - 0.5;
      const volumeToY = (vol: number) =>
        barBottom - Math.min(barMaxH, Math.max(0, (vol / maxVisibleVol) * barMaxH));

      ctx.fillStyle = 'rgba(15, 23, 42, 0.48)';
      ctx.fillRect(padLeft, flowTop - 2, width - padLeft - 6, barPlotTop - (flowTop - 2) - 1);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, Math.round(barPlotTop) - 0.5);
      ctx.lineTo(padLeft + plotW + padRight - 6, Math.round(barPlotTop) - 0.5);
      ctx.stroke();

      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      const midVolY = Math.round(barBottom - barMaxH * 0.5) + 0.5;
      ctx.moveTo(padLeft, midVolY);
      ctx.lineTo(padLeft + plotW, midVolY);
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, Math.round(barBottom) + 0.5);
      ctx.lineTo(padLeft + plotW, Math.round(barBottom) + 0.5);
      ctx.stroke();

      // Strict Linear Bottom-Aligned Stacked Volume Bars (clipped cleanly inside padLeft..padLeft+plotW during camera zoom!)
      ctx.save();
      ctx.beginPath();
      ctx.rect(padLeft, barPlotTop - 2, plotW, barBottom - barPlotTop + 4);
      ctx.clip();

      for (let i = 0; i < visible.length; i++) {
        const cx = plotOriginX + (i + 0.5) * stepX;
        const isLast = i === visible.length - 1;
        const volInfo = visibleVolumes[i];
        const totalBarH = scaleLinearVolumeBar(volInfo.totalVolume, maxVisibleVol, barMaxH);
        const barMaVal = visibleVolumeMa[i];
        const isExpansionBar =
          barMaVal !== undefined && barMaVal > 0 && volInfo.totalVolume >= barMaVal * 1.5;

        if (totalBarH > 0) {
          const barTop = barBottom - totalBarH;
          const buyFrac = volInfo.totalVolume > 0 ? volInfo.buyVolume / volInfo.totalVolume : 0;
          const buyH = totalBarH * buyFrac;
          const sellH = totalBarH - buyH;
          const barX = cx - bodyW / 2;

          ctx.save();
          if (buyH > 0.01) {
            ctx.fillStyle =
              isLast || isExpansionBar ? 'rgba(255, 92, 108, 0.94)' : 'rgba(255, 59, 78, 0.72)';
            ctx.fillRect(barX, barBottom - buyH, bodyW, buyH);
          }
          if (sellH > 0.01) {
            ctx.fillStyle =
              isLast || isExpansionBar
                ? isChroma
                  ? '#22D3EE'
                  : 'rgba(0, 208, 132, 0.94)'
                : isChroma
                  ? 'rgba(6, 182, 212, 0.76)'
                  : 'rgba(0, 208, 132, 0.72)';
            ctx.fillRect(barX, barTop, bodyW, sellH);
          }
          if (isExpansionBar) {
            if (!isChroma) {
              glowAtlas.drawGlowOrb(
                ctx,
                barX + bodyW * 0.5,
                barTop + 1,
                Math.max(5.5, bodyW * 0.95),
                '#FFD166',
                0.62
              );
            }
            ctx.fillStyle = '#FFD166';
            ctx.fillRect(barX, barTop, bodyW, Math.min(2.4, totalBarH));
          } else if (isLast) {
            ctx.fillStyle = 'rgba(248, 250, 252, 0.65)';
            ctx.fillRect(barX, barTop, bodyW, Math.min(1.5, totalBarH));
          }
          ctx.restore();
        }
      }

      // Crisp 10-Bar Golden Volume Moving Average Line (均值线) across the volume histogram
      let lastVolMaY: number | null = null;
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      let volMaStarted = false;
      for (let i = 0; i < visible.length; i++) {
        const maVal = visibleVolumeMa[i];
        if (maVal === undefined || !Number.isFinite(maVal)) continue;
        const x = plotOriginX + (i + 0.5) * stepX;
        const y = volumeToY(maVal);
        lastVolMaY = y;
        if (!volMaStarted) {
          ctx.moveTo(x, y);
          volMaStarted = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      if (!isChroma) {
        ctx.strokeStyle = 'rgba(255, 209, 102, 0.22)';
        ctx.lineWidth = 4.6;
        ctx.stroke();
      }
      ctx.strokeStyle = '#FFD166';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
      ctx.restore();

      if (lastVolMaY !== null) {
        const maLabelY = Math.max(barPlotTop + 10, Math.min(barBottom - 9, lastVolMaY));
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 209, 102, 0.45)';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(latestCandleX, lastVolMaY);
        ctx.lineTo(padLeft + plotW + 4, lastVolMaY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '900 16px "PingFang SC", sans-serif';
        ctx.fillStyle = '#FFD166';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('均值', padLeft + plotW + 8, maLabelY);
        ctx.restore();
      }

      // =========================================================================
      // PRICE PLOT CAMERA GROUP (Clipped to plot rect; Bullet-Time Zooms 1.0 -> 1.20!)
      // =========================================================================
      ctx.save();
      ctx.beginPath();
      ctx.rect(padLeft, padTop, plotW, priceH);
      ctx.clip();
      if (isCameraZoomed) {
        ctx.translate(pinbarCamera.tx, pinbarCamera.ty);
        ctx.scale(pinbarCamera.scale, pinbarCamera.scale);
      }

      // Living Ambient Cyber-Grid Aura: breathing radial spotlight & vertical beam behind active candle tracking buy/sell momentum
      const isUpDay = snap.currentPrice >= snap.prevClose;
      const liveBuyRatio = Math.max(
        0,
        Math.min(100, orderFlow?.buyRatioPct ?? snap.sentiment.bullPowerPct ?? 50)
      );
      const momentumDominance = Math.abs(liveBuyRatio - 50) / 50; // 0..1
      const bullDominant = liveBuyRatio >= 50;
      const auraBreath = 0.5 + 0.5 * Math.sin(now / 620);
      const auraIntensity =
        snap.limitStatus.state === 'LIMIT_UP' || snap.limitStatus.state === 'LIMIT_DOWN'
          ? 0.28 + auraBreath * 0.08
          : 0.13 + momentumDominance * 0.1 + auraBreath * 0.055;
      const auraRgb =
        snap.limitStatus.state === 'LIMIT_UP'
          ? '255, 59, 78'
          : snap.limitStatus.state === 'LIMIT_DOWN'
            ? bearRgb
            : bullDominant
              ? '255, 59, 78'
              : bearRgb;

      const auraRadius = Math.max(plotW * 0.42, priceH * 0.62) * (0.94 + auraBreath * 0.12);
      const washGrad = ctx.createRadialGradient(
        latestCandleX,
        liveAxisY,
        12,
        latestCandleX,
        liveAxisY,
        auraRadius
      );
      washGrad.addColorStop(0, `rgba(${auraRgb}, ${auraIntensity})`);
      washGrad.addColorStop(0.5, `rgba(${auraRgb}, ${auraIntensity * 0.35})`);
      washGrad.addColorStop(1, 'rgba(8, 12, 24, 0)');
      ctx.fillStyle = washGrad;
      ctx.fillRect(padLeft, padTop, plotW, priceH);

      // Subtle breathing vertical spotlight column right behind the active candle
      const colW = Math.max(36, bodyW * 3.4);
      const colGrad = ctx.createLinearGradient(0, padTop, 0, padTop + priceH);
      colGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      colGrad.addColorStop(0.5, `rgba(${auraRgb}, ${0.07 + auraBreath * 0.05})`);
      colGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = colGrad;
      ctx.fillRect(latestCandleX - colW / 2, padTop, colW, priceH);

      // Rhythmic 145-BPM Pachinko Fever Beat Radial Aura behind active K-line head
      if (fever.active && fever.intensity > 0.02 && !isChroma) {
        const themeRgb = FEVER_THEME_RGB[fever.theme];
        const beatRadius =
          Math.max(90, Math.min(plotW * 0.46, priceH * 0.68)) *
          (0.68 + fever.beat * 0.46) *
          (0.72 + fever.intensity * 0.28);
        const beatAlpha = (0.11 + fever.beat * 0.24) * fever.intensity;
        const feverGrad = ctx.createRadialGradient(
          latestCandleX,
          liveAxisY,
          8,
          latestCandleX,
          liveAxisY,
          beatRadius
        );
        feverGrad.addColorStop(0, `rgba(${themeRgb.secondary}, ${beatAlpha})`);
        feverGrad.addColorStop(0.42, `rgba(${themeRgb.primary}, ${beatAlpha * 0.62})`);
        feverGrad.addColorStop(1, 'rgba(8, 12, 24, 0)');
        ctx.fillStyle = feverGrad;
        ctx.fillRect(padLeft, padTop, plotW, priceH);
      }

      // Refined Directional Energy Charge Backdrop behind Hero Candles (100% synced with liveDir & chargeIntensity)
      if (surgeZoom.active && cameraZoom > 0.03) {
        const zFade = Math.min(1, (cameraZoom - 0.03) / 0.24);
        const chargeNorm = Math.max(0, Math.min(1, surgeZoom.chargeIntensity));
        const energyGain = zFade * (0.34 + 0.66 * chargeNorm);
        const isUpZoom = surgeZoom.dir === 'UP';
        const zPrimaryRgb = isUpZoom
          ? '255, 77, 109'
          : isChroma
            ? '34, 211, 238'
            : '0, 208, 132';
        const zAccentRgb = isUpZoom
          ? '255, 209, 102'
          : isChroma
            ? '103, 232, 249'
            : '52, 245, 174';
        const zPrimaryHex = isUpZoom ? '#FF4D6D' : isChroma ? '#22D3EE' : '#00D084';
        const zAccentHex = isUpZoom ? '#FFD166' : isChroma ? '#67E8F9' : '#34F5AE';
        const zCoreHex = isUpZoom ? '#FFF3B0' : isChroma ? '#E0F2FE' : '#D1FAE5';

        ctx.save();
        // 1. Subtle symmetric full-plot directional ambient wash (omitted in chroma)
        if (!isChroma) {
          const washDirGrad = ctx.createLinearGradient(
            0,
            isUpZoom ? padTop + priceH : padTop,
            0,
            isUpZoom ? padTop : padTop + priceH
          );
          washDirGrad.addColorStop(0, `rgba(${zPrimaryRgb}, ${(0.015 * energyGain).toFixed(3)})`);
          washDirGrad.addColorStop(0.55, `rgba(${zPrimaryRgb}, ${(0.075 * energyGain).toFixed(3)})`);
          washDirGrad.addColorStop(1, `rgba(${zAccentRgb}, ${(0.12 * energyGain).toFixed(3)})`);
          ctx.fillStyle = washDirGrad;
          ctx.fillRect(padLeft, padTop, plotW, priceH);

          // 2. Soft luminous vertical energy glow column centered directly behind the active hero candle
          const energyColW = Math.max(68, bodyW * (2.6 + chargeNorm * 1.4));
          const colHorizGrad = ctx.createLinearGradient(
            latestCandleX - energyColW * 0.5,
            0,
            latestCandleX + energyColW * 0.5,
            0
          );
          colHorizGrad.addColorStop(0, `rgba(${zPrimaryRgb}, 0)`);
          colHorizGrad.addColorStop(0.32, `rgba(${zPrimaryRgb}, ${(0.11 * energyGain).toFixed(3)})`);
          colHorizGrad.addColorStop(0.5, `rgba(${zAccentRgb}, ${(0.2 * energyGain).toFixed(3)})`);
          colHorizGrad.addColorStop(0.68, `rgba(${zPrimaryRgb}, ${(0.11 * energyGain).toFixed(3)})`);
          colHorizGrad.addColorStop(1, `rgba(${zPrimaryRgb}, 0)`);
          ctx.fillStyle = colHorizGrad;
          ctx.fillRect(latestCandleX - energyColW * 0.5, padTop, energyColW, priceH);
        }

        // 3. Soft rising (UP) crimson-gold or plunging (DOWN) emerald/cyan vertical energy aura particles
        const particleCount = 22;
        const speedBoost = 0.55 + chargeNorm * 0.95 + Math.abs(surgeZoom.chargeVelocity) * 0.45;
        const travelSpan = priceH + 140;
        ctx.lineCap = 'round';
        for (let i = 0; i < particleCount; i++) {
          const frac = (i + 0.5) / particleCount;
          // Concentrate ~half the energy particles softly around the active hero candle column
          const px =
            i % 2 === 0
              ? padLeft + 18 + frac * (plotW - 36)
              : Math.max(
                  padLeft + 18,
                  Math.min(
                    padLeft + plotW - 18,
                    latestCandleX + (((i * 37) % 100) / 100 - 0.5) * Math.max(140, bodyW * 5.2)
                  )
                );
          const speedPxPerMs = (0.18 + ((i * 7) % 5) * 0.055) * speedBoost;
          const tailLen = 24 + ((i * 11) % 6) * 8 + chargeNorm * 18;
          const rawPhase =
            (((now * speedPxPerMs + i * 83.7) % travelSpan) + travelSpan) % travelSpan;
          const yHead = isUpZoom ? padTop + priceH + 64 - rawPhase : padTop - 64 + rawPhase;
          const yTail = isUpZoom ? yHead + tailLen : yHead - tailLen;
          const isAccent = i % 3 === 0;
          const alpha = (isAccent ? 0.36 : 0.24) * energyGain;
          const orbR = (isAccent ? 2.4 : 1.7) + chargeNorm * 0.9;

          if (!isChroma) {
            const pGrad = ctx.createLinearGradient(px, yHead, px, yTail);
            pGrad.addColorStop(
              0,
              `rgba(${isAccent ? zAccentRgb : zPrimaryRgb}, ${alpha.toFixed(3)})`
            );
            pGrad.addColorStop(1, `rgba(${zPrimaryRgb}, 0)`);
            ctx.strokeStyle = pGrad;
            ctx.globalAlpha = 1;
            ctx.lineWidth = isAccent ? 2.2 : 1.4;
            ctx.beginPath();
            ctx.moveTo(px, yHead);
            ctx.lineTo(px, yTail);
            ctx.stroke();

            glowAtlas.drawGlowOrb(
              ctx,
              px,
              yHead,
              orbR * 3.8,
              isAccent ? zAccentHex : zPrimaryHex,
              alpha * 0.95
            );
          } else {
            ctx.globalAlpha = alpha * 0.85;
            ctx.strokeStyle = isAccent ? zAccentHex : zPrimaryHex;
            ctx.lineWidth = isAccent ? 2.0 : 1.3;
            ctx.beginPath();
            ctx.moveTo(px, yHead);
            ctx.lineTo(px, yTail);
            ctx.stroke();
          }

          ctx.globalAlpha = Math.min(0.95, alpha * 1.45);
          ctx.fillStyle = zCoreHex;
          ctx.beginPath();
          ctx.arc(px, yHead, orbR, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.restore();
      }

      // Detect Key-Level Barrier Crossings (顶线 / 中线 / 防线, 4s per-level cooldown)
      if (prevPriceForBreakoutRef.current !== null && pattern && !snap.paused) {
        const prevP = prevPriceForBreakoutRef.current;
        const currP = snap.currentPrice;
        const checkBreakout = (
          key: 'RES' | 'NECK' | 'SUP',
          level: number | undefined,
          dir: 'UP' | 'DOWN',
          label: string,
          primary: string,
          secondary: string
        ) => {
          if (level === undefined || !Number.isFinite(level)) return;
          const crossed =
            dir === 'UP' ? prevP < level && currP >= level : prevP > level && currP <= level;
          if (!crossed) return;
          const lastAt = breakoutCooldownsRef.current.get(key) ?? 0;
          if (now - lastAt < LEVEL_BREAKOUT_COOLDOWN_MS) return;
          breakoutCooldownsRef.current.set(key, now);
          breakoutLasersRef.current.push({
            id: `${key}-${Math.round(now)}`,
            levelPrice: level,
            label,
            isUp: dir === 'UP',
            primary,
            secondary,
            createdAt: now,
            durationMs: 1450,
          });
          if (breakoutLasersRef.current.length > 3) {
            breakoutLasersRef.current.splice(0, breakoutLasersRef.current.length - 3);
          }
          emitDirectionalSparks(latestCandleX, priceToY(level), dir === 'UP', 12, isChroma);
          shakeRef.current = Math.max(shakeRef.current, 3.2);
          onVfxEventRef.current?.({ kind: 'LEVEL_BREAKOUT', level: key, dir });
        };

        checkBreakout('RES', pattern.resistancePrice, 'UP', '✨ 冲破顶线!', '#FFD166', '#FF4D6D');
        checkBreakout('SUP', pattern.supportPrice, 'DOWN', '⚡ 压穿防线!', bearBrightHex, '#38BDF8');
        checkBreakout('NECK', pattern.necklinePrice, 'UP', '✨ 冲破中线!', '#FFD166', '#C084FC');
        checkBreakout('NECK', pattern.necklinePrice, 'DOWN', '⚡ 压破中线!', '#38BDF8', '#C084FC');
      }
      prevPriceForBreakoutRef.current = snap.currentPrice;

      // Ambient kinetic comet pulse during live trading so energy flow visibly pulses even between big orders
      const liveOrders10s = (orderFlow?.buyOrderCount10s ?? 0) + (orderFlow?.sellOrderCount10s ?? 0);
      if (
        !snap.paused &&
        snap.phase !== 'SETTLEMENT' &&
        liveOrders10s > 0 &&
        cometsRef.current.length === 0 &&
        now - lastAmbientCometAtRef.current > 1750
      ) {
        lastAmbientCometAtRef.current = now;
        pushEnergyComet(Math.random() * 100 < liveBuyRatio, now, false);
      }

      const geometryPlan = pattern
        ? buildGeometryRenderPlan({
            pattern,
            firstVisibleIndex: virtualFirstIndex,
            stepX,
            padLeft,
            padTop,
            plotW,
            priceH,
            latestCandleX,
            priceToY,
          })
        : { polygons: [], lines: [] };
      const hasGeometryPolygon = geometryPlan.polygons.length > 0;
      const hasGeometryNeckline = geometryPlan.lines.some((l) => l.role === 'NECKLINE');

      // Snapshot live geometry line segments so FAILED shatter always breaks exact rendered rails
      const liveGeometrySegments: PatternLineSegmentInput[] = geometryPlan.lines.map((l) => ({
        x1: l.x1,
        y1: l.y1,
        x2: l.x2,
        y2: l.y2,
      }));
      if (liveGeometrySegments.length === 0 && pattern) {
        const horizLeft = padLeft + plotW * 0.14;
        const horizRight = Math.max(horizLeft + 60, latestCandleX);
        if (
          Number.isFinite(pattern.resistancePrice) &&
          pattern.resistancePrice >= yMin &&
          pattern.resistancePrice <= yMax
        ) {
          const ry = priceToY(pattern.resistancePrice);
          liveGeometrySegments.push({ x1: horizLeft, y1: ry, x2: horizRight, y2: ry });
        }
        if (
          pattern.necklinePrice !== undefined &&
          Number.isFinite(pattern.necklinePrice) &&
          pattern.necklinePrice >= yMin &&
          pattern.necklinePrice <= yMax
        ) {
          const ny = priceToY(pattern.necklinePrice);
          liveGeometrySegments.push({ x1: horizLeft, y1: ny, x2: horizRight, y2: ny });
        }
        if (
          Number.isFinite(pattern.supportPrice) &&
          pattern.supportPrice >= yMin &&
          pattern.supportPrice <= yMax
        ) {
          const sy = priceToY(pattern.supportPrice);
          liveGeometrySegments.push({ x1: horizLeft, y1: sy, x2: horizRight, y2: sy });
        }
      }
      if (liveGeometrySegments.length > 0 && pattern?.outcome !== 'FAILED') {
        lastGeometrySegmentsRef.current = liveGeometrySegments;
      }

      const activeOutcomeVfx =
        patternOutcomeVfxRef.current &&
        now - patternOutcomeVfxRef.current.createdAt < patternOutcomeVfxRef.current.durationMs
          ? patternOutcomeVfxRef.current
          : null;
      if (patternOutcomeVfxRef.current && !activeOutcomeVfx) {
        patternOutcomeVfxRef.current = null;
      }
      const outcomeVfxProgress = activeOutcomeVfx
        ? Math.max(0, Math.min(1, (now - activeOutcomeVfx.createdAt) / activeOutcomeVfx.durationMs))
        : 0;
      const isPatternSuccessFlare =
        pattern?.outcome === 'SUCCESS' || activeOutcomeVfx?.outcome === 'SUCCESS';
      const isPatternFailedState =
        pattern?.outcome === 'FAILED' || activeOutcomeVfx?.outcome === 'FAILED';

      // Subtle TA Support–Resistance Corridor Wash (softened when dedicated diagonal polygon fill is active)
      if (
        pattern &&
        Number.isFinite(pattern.supportPrice) &&
        Number.isFinite(pattern.resistancePrice) &&
        pattern.resistancePrice > pattern.supportPrice
      ) {
        const resY = Math.max(padTop, Math.min(padTop + priceH, priceToY(pattern.resistancePrice)));
        const supY = Math.max(padTop, Math.min(padTop + priceH, priceToY(pattern.supportPrice)));
        if (supY > resY + 4) {
          const washAlpha = hasGeometryPolygon ? 0.018 : 0.035;
          ctx.fillStyle =
            pattern.category === 'BULLISH'
              ? `rgba(255, 59, 78, ${washAlpha})`
              : pattern.category === 'BEARISH'
                ? `rgba(${bearRgb}, ${washAlpha})`
                : `rgba(245, 158, 11, ${washAlpha})`;
          ctx.fillRect(padLeft, resY, plotW, supY - resY);
        }
      }

      // Prune completed random event spectacles before drawing backdrop layer
      for (let i = eventSpectaclesRef.current.length - 1; i >= 0; i--) {
        if (now - eventSpectaclesRef.current[i].createdAt >= eventSpectaclesRef.current[i].durationMs) {
          eventSpectaclesRef.current.splice(i, 1);
        }
      }

      // Layer 1 (BEHIND candlesticks): Cinematic Random Event Atmospheric Backdrops
      for (const spectacle of eventSpectaclesRef.current) {
        drawEventSpectacleBackdrop({
          ctx,
          spectacle,
          now,
          dt,
          padLeft,
          padTop,
          plotW,
          priceH,
          tipX: latestCandleX,
          tipY: liveAxisY,
          isChroma,
        });
      }

      // Precompute aligned Fast/Slow trend series once for both Crossover Starbursts & Trend Curves
      const fallbackFast = computeFallbackEma(visible, 5);
      const fallbackSlow = computeFallbackEma(visible, 10);
      const fastSeries: number[] = new Array(visible.length);
      const slowSeries: number[] = new Array(visible.length);
      for (let i = 0; i < visible.length; i++) {
        const c = visible[i];
        fastSeries[i] =
          c.trendFast ?? (i === visible.length - 1 ? snap.trendFast : undefined) ?? fallbackFast[i];
        slowSeries[i] =
          c.trendSlow ?? (i === visible.length - 1 ? snap.trendSlow : undefined) ?? fallbackSlow[i];
      }

      // Step the 7-system K-Line VFX Extras engine & render its Backdrop Layer strictly BEHIND candles
      const extrasState = vfxExtrasRef.current!;
      const extrasStep = stepKlineExtras({
        state: extrasState,
        allCandles,
        visible,
        fastValues: fastSeries,
        slowValues: slowSeries,
        currentPrice: snap.currentPrice,
        highPrice: snap.highPrice,
        lowPrice: snap.lowPrice,
        prevClose: snap.prevClose,
        limitPct: snap.stock.limitPct,
        supportPrice: pattern?.supportPrice,
        resistancePrice: pattern?.resistancePrice,
        necklinePrice: pattern?.necklinePrice,
        orderFlow,
        buyRatioPct: liveBuyRatio,
        sellRatioPct: Math.max(0, 100 - liveBuyRatio),
        momentumVel: momentumVelRef.current,
        latestCandleX,
        priceToY,
        padLeft,
        padTop,
        plotW,
        priceH,
        now,
        dt,
        paused: snap.paused,
        isChroma,
      });
      if (extrasStep.impact.microShake > 0) {
        shakeRef.current = Math.max(shakeRef.current, extrasStep.impact.microShake);
      }
      if (extrasStep.impact.flashColor && extrasStep.impact.flashAlpha) {
        flashRef.current = {
          color: extrasStep.impact.flashColor,
          alpha: Math.max(flashRef.current.alpha, extrasStep.impact.flashAlpha),
        };
      }

      // Trigger audio & cut-in cues for newly spawned K-line VFX extras
      // Emit RECORD_BREAK before CROSSOVER so session New-High / New-Low takes precedence on breakout ticks
      if (extrasStep.freshSonicBoom) {
        onVfxEventRef.current?.({
          kind: 'SONIC_BOOM',
          isBull: extrasStep.freshSonicBoom.isBull,
          bodyPct: extrasStep.freshSonicBoom.bodyPct,
        });
      }
      if (extrasStep.freshRecordBreak) {
        onVfxEventRef.current?.({
          kind: 'RECORD_BREAK',
          recordKind: extrasStep.freshRecordBreak.kind,
        });
      }
      if (extrasStep.freshCrossover) {
        onVfxEventRef.current?.({
          kind: 'CROSSOVER',
          crossKind: extrasStep.freshCrossover.kind,
        });
      }
      const streak = extrasStep.streak;
      const streakSig = streak
        ? `${streak.direction}:${streak.count}:${visible[streak.endIdx]?.index ?? streak.endIdx}`
        : null;
      if (!lastStreakSigRef.current.seeded) {
        lastStreakSigRef.current = { seeded: true, sig: streakSig };
      } else if (streak && streakSig !== lastStreakSigRef.current.sig) {
        lastStreakSigRef.current.sig = streakSig;
        if (!snap.paused) {
          onVfxEventRef.current?.({
            kind: 'STREAK',
            direction: streak.direction,
            count: streak.count,
          });
        }
      } else if (!streak) {
        lastStreakSigRef.current.sig = null;
      }

      drawKlineExtrasBackdrop({
        ctx,
        state: extrasState,
        streak: extrasStep.streak,
        visible,
        firstVisibleIndex: virtualFirstIndex,
        stepX,
        bodyW,
        padLeft,
        padTop,
        plotW,
        priceH,
        priceToY,
        now,
        isChroma,
      });

      // Horizontal Cyber Price Grid inside zoomed price plot (right-axis labels rendered post-clip)
      const gridLines = 5;
      for (let i = 0; i <= gridLines; i++) {
        const t = i / gridLines;
        const y = padTop + t * priceH;

        ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padLeft, Math.round(y) + 0.5);
        ctx.lineTo(padLeft + plotW, Math.round(y) + 0.5);
        ctx.stroke();
      }

      // Vertical subtle time grid lines inside price plot
      for (let i = 1; i < vGridCount; i++) {
        const x = padLeft + (plotW * i) / vGridCount;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.055)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, padTop);
        ctx.lineTo(Math.round(x) + 0.5, padTop + priceH);
        ctx.stroke();
      }

      // Subtle reference line at baseline (prevClose) — decluttered: NO right-edge `基准` pill!
      if (snap.prevClose >= yMin && snap.prevClose <= yMax) {
        const baseY = priceToY(snap.prevClose);
        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
        ctx.setLineDash([4, 5]);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(padLeft, baseY);
        ctx.lineTo(padLeft + plotW, baseY);
        ctx.stroke();
        ctx.restore();
      }

      // Collect & merge right-edge arena barrier dashed lines + pills (顶线 / 中线 / 防线 only!)
      const rawRightTags: RightEdgeLevelTagInput[] = [];

      // Pattern Top Line (顶线), Midline (中线), Guard Line (防线)
      if (pattern) {
        if (
          Number.isFinite(pattern.resistancePrice) &&
          pattern.resistancePrice >= yMin &&
          pattern.resistancePrice <= yMax
        ) {
          rawRightTags.push({
            price: pattern.resistancePrice,
            y: priceToY(pattern.resistancePrice),
            shortName: '顶线',
            lineStroke: hasGeometryPolygon
              ? 'rgba(251, 146, 60, 0.42)'
              : 'rgba(251, 146, 60, 0.78)',
            lineDash: [7, 4],
            lineWidth: hasGeometryPolygon ? 1.2 : 1.5,
            pillStroke: 'rgba(251, 146, 60, 0.85)',
            pillFill: 'rgba(124, 45, 18, 0.86)',
            textColor: '#FED7AA',
            priority: 4,
          });
        }

        if (
          pattern.necklinePrice !== undefined &&
          Number.isFinite(pattern.necklinePrice) &&
          pattern.necklinePrice >= yMin &&
          pattern.necklinePrice <= yMax
        ) {
          rawRightTags.push({
            price: pattern.necklinePrice,
            y: priceToY(pattern.necklinePrice),
            shortName: '中线',
            lineStroke: hasGeometryNeckline
              ? 'rgba(192, 132, 252, 0.42)'
              : 'rgba(192, 132, 252, 0.86)',
            lineDash: [5, 3],
            lineWidth: hasGeometryNeckline ? 1.2 : 1.6,
            pillStroke: 'rgba(216, 180, 254, 0.9)',
            pillFill: 'rgba(88, 28, 135, 0.88)',
            textColor: '#F3E8FF',
            priority: 5,
          });
        }

        if (
          Number.isFinite(pattern.supportPrice) &&
          pattern.supportPrice >= yMin &&
          pattern.supportPrice <= yMax
        ) {
          rawRightTags.push({
            price: pattern.supportPrice,
            y: priceToY(pattern.supportPrice),
            shortName: '防线',
            lineStroke: hasGeometryPolygon
              ? 'rgba(45, 212, 191, 0.42)'
              : 'rgba(45, 212, 191, 0.78)',
            lineDash: [7, 4],
            lineWidth: hasGeometryPolygon ? 1.2 : 1.5,
            pillStroke: 'rgba(45, 212, 191, 0.85)',
            pillFill: 'rgba(17, 94, 89, 0.86)',
            textColor: '#CCFBF1',
            priority: 4,
          });
        }
      }

      const mergedRightTags = mergeRightEdgeLevelTags(rawRightTags);
      for (const tag of mergedRightTags) {
        ctx.save();
        ctx.strokeStyle = tag.lineStroke;
        ctx.setLineDash(tag.lineDash);
        ctx.lineWidth = tag.lineWidth;
        ctx.beginPath();
        ctx.moveTo(padLeft, tag.y);
        ctx.lineTo(padLeft + plotW, tag.y);
        ctx.stroke();
        ctx.restore();
      }

      // Live TA Pattern Geometry Overlays: translucent triangle/channel fills + glowing diagonal rails
      // Progressive holographic left-to-right sweep reveal on APPEAR, radiant gold flare on SUCCESS, shatter dissolve on FAILED!
      if (pattern && (geometryPlan.polygons.length > 0 || geometryPlan.lines.length > 0)) {
        const revealW = patternAppear.active ? Math.max(8, plotW * patternAppear.scanXRatio) : plotW;
        const failedLineAlpha =
          activeOutcomeVfx?.outcome === 'FAILED'
            ? Math.max(0, 1 - outcomeVfxProgress * 4.5)
            : isPatternFailedState
              ? 0.24
              : 1;

        ctx.save();
        ctx.beginPath();
        ctx.rect(padLeft, padTop, revealW, priceH);
        ctx.clip();

        if (failedLineAlpha > 0.02) {
          ctx.globalAlpha = failedLineAlpha;
          for (const poly of geometryPlan.polygons) {
            const [p0, p1, p2, p3] = poly.points;
            const minPolyX = Math.min(p0.x, p1.x, p2.x, p3.x);
            const maxPolyX = Math.max(p0.x, p1.x, p2.x, p3.x);
            const grad =
              poly.kind === 'TRIANGLE'
                ? ctx.createLinearGradient(minPolyX, padTop, Math.max(minPolyX + 1, maxPolyX), padTop)
                : ctx.createLinearGradient(
                    (p0.x + p1.x) / 2,
                    Math.min(p0.y, p1.y),
                    (p2.x + p3.x) / 2,
                    Math.max(p2.y, p3.y)
                  );

            if (isPatternSuccessFlare) {
              const flareBoost = activeOutcomeVfx?.outcome === 'SUCCESS' ? 0.24 : 0.16;
              grad.addColorStop(0, `rgba(255, 209, 102, ${flareBoost})`);
              grad.addColorStop(
                1,
                pattern.category === 'BEARISH'
                  ? `rgba(${bearRgb}, ${flareBoost * 0.88})`
                  : `rgba(255, 59, 78, ${flareBoost * 0.88})`
              );
            } else if (isPatternFailedState) {
              grad.addColorStop(0, 'rgba(225, 29, 72, 0.1)');
              grad.addColorStop(1, 'rgba(168, 85, 247, 0.08)');
            } else if (poly.kind === 'TRIANGLE') {
              if (pattern.category === 'BULLISH') {
                grad.addColorStop(0, 'rgba(255, 92, 108, 0.06)');
                grad.addColorStop(1, 'rgba(255, 209, 102, 0.16)');
              } else if (pattern.category === 'BEARISH') {
                grad.addColorStop(0, `rgba(${bearRgb}, 0.06)`);
                grad.addColorStop(1, 'rgba(56, 189, 248, 0.15)');
              } else {
                grad.addColorStop(0, 'rgba(255, 209, 102, 0.06)');
                grad.addColorStop(1, 'rgba(56, 189, 248, 0.16)');
              }
            } else {
              if (pattern.category === 'BEARISH') {
                grad.addColorStop(0, `rgba(${bearRgb}, 0.11)`);
                grad.addColorStop(1, 'rgba(56, 189, 248, 0.04)');
              } else if (pattern.category === 'BULLISH') {
                grad.addColorStop(0, 'rgba(255, 59, 78, 0.11)');
                grad.addColorStop(1, 'rgba(255, 209, 102, 0.04)');
              } else {
                grad.addColorStop(0, 'rgba(245, 158, 11, 0.1)');
                grad.addColorStop(1, 'rgba(129, 140, 248, 0.04)');
              }
            }

            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.lineTo(p3.x, p3.y);
            ctx.closePath();
            ctx.fillStyle = grad;
            ctx.fill();

            // Sweeping luminous golden verification wave clipped cleanly inside polygon on SUCCESS
            if (activeOutcomeVfx?.outcome === 'SUCCESS' && outcomeVfxProgress < 0.75 && !isChroma) {
              const waveFrac = Math.min(1, outcomeVfxProgress / 0.7);
              const wx = minPolyX - 28 + (Math.max(40, maxPolyX - minPolyX) + 56) * waveFrac;
              ctx.save();
              ctx.clip();
              const sheenGrad = ctx.createLinearGradient(wx - 34, 0, wx + 34, 0);
              sheenGrad.addColorStop(0, 'rgba(255, 209, 102, 0)');
              sheenGrad.addColorStop(0.5, 'rgba(255, 243, 176, 0.45)');
              sheenGrad.addColorStop(1, 'rgba(255, 209, 102, 0)');
              ctx.fillStyle = sheenGrad;
              ctx.fillRect(wx - 34, padTop, 68, priceH);
              ctx.restore();
            }
          }

          const roleStyleMap: Record<
            PatternGeometryLineRole,
            { stroke: string; glow: string; dash: number[]; width: number }
          > = {
            RESIST_TREND: {
              stroke: '#FB923C',
              glow: 'rgba(251, 146, 60, 0.72)',
              dash: [],
              width: 2.1,
            },
            SUPPORT_TREND: {
              stroke: '#2DD4BF',
              glow: 'rgba(45, 212, 191, 0.72)',
              dash: [],
              width: 2.1,
            },
            CHANNEL_UPPER: {
              stroke: '#F59E0B',
              glow: 'rgba(245, 158, 11, 0.68)',
              dash: [],
              width: 2.0,
            },
            CHANNEL_LOWER: {
              stroke: bearBrightHex,
              glow: `rgba(${bearRgb}, 0.68)`,
              dash: [],
              width: 2.0,
            },
            NECKLINE: {
              stroke: '#C084FC',
              glow: 'rgba(192, 132, 252, 0.78)',
              dash: [7, 4],
              width: 2.0,
            },
          };

          for (const line of geometryPlan.lines) {
            const st = roleStyleMap[line.role];
            const effectiveStroke = isPatternSuccessFlare
              ? '#FFD166'
              : isPatternFailedState
                ? '#E11D48'
                : st.stroke;
            const effectiveDash = isPatternFailedState ? [5, 6] : st.dash;

            if (line.formedSegment) {
              ctx.save();
              const baseLw = isPatternSuccessFlare
                ? st.width + 1.15
                : isPatternPulsing
                  ? st.width + 0.4
                  : st.width;
              ctx.lineCap = 'round';
              ctx.setLineDash(effectiveDash);
              ctx.beginPath();
              ctx.moveTo(line.formedSegment.x1, line.formedSegment.y1);
              ctx.lineTo(line.formedSegment.x2, line.formedSegment.y2);
              if (!isChroma) {
                ctx.globalAlpha = failedLineAlpha * (isPatternSuccessFlare ? 0.34 : 0.24);
                ctx.strokeStyle = effectiveStroke;
                ctx.lineWidth = baseLw * (isPatternSuccessFlare ? 3.2 : 2.6);
                ctx.stroke();
              }
              ctx.globalAlpha = failedLineAlpha;
              ctx.strokeStyle = effectiveStroke;
              ctx.lineWidth = baseLw;
              ctx.stroke();

              // Clean glowing anchor node at start of formed rail
              ctx.setLineDash([]);
              if (!isChroma) {
                glowAtlas.drawGlowOrb(
                  ctx,
                  line.formedSegment.x1,
                  line.formedSegment.y1,
                  isPatternSuccessFlare ? 10 : 7,
                  effectiveStroke,
                  failedLineAlpha * 0.72
                );
              }
              ctx.fillStyle = isPatternSuccessFlare ? '#FEF08A' : effectiveStroke;
              ctx.beginPath();
              ctx.arc(
                line.formedSegment.x1,
                line.formedSegment.y1,
                isPatternSuccessFlare ? 3.5 : 2.8,
                0,
                Math.PI * 2
              );
              ctx.fill();
              ctx.restore();
            }

            if (line.projectedSegment) {
              ctx.save();
              const projAlpha = failedLineAlpha * (isPatternSuccessFlare ? 0.85 : 0.48);
              const projLw = isPatternSuccessFlare ? 2.2 : 1.5;
              ctx.strokeStyle = effectiveStroke;
              ctx.lineCap = 'round';
              ctx.setLineDash([5, 4]);
              ctx.beginPath();
              ctx.moveTo(line.projectedSegment.x1, line.projectedSegment.y1);
              ctx.lineTo(line.projectedSegment.x2, line.projectedSegment.y2);
              if (!isChroma) {
                ctx.globalAlpha = projAlpha * 0.28;
                ctx.lineWidth = projLw * 2.5;
                ctx.stroke();
              }
              ctx.globalAlpha = projAlpha;
              ctx.lineWidth = projLw;
              ctx.stroke();
              ctx.restore();
            }
          }
        }

        ctx.restore();
      }

      // Holographic vertical radar scanline sweeping across plot during potential structure reveal
      if (pattern && patternAppear.active && patternAppear.scanXRatio < 0.995) {
        const scanX = padLeft + plotW * patternAppear.scanXRatio;
        const scanColor =
          pattern.category === 'BULLISH'
            ? '#FF5C6C'
            : pattern.category === 'BEARISH'
              ? bearBrightHex
              : '#FFD166';
        const scanRgb =
          pattern.category === 'BULLISH'
            ? '255, 92, 108'
            : pattern.category === 'BEARISH'
              ? bearRgb
              : '255, 209, 102';
        ctx.save();
        ctx.beginPath();
        ctx.rect(padLeft, padTop, plotW, priceH);
        ctx.clip();
        const trailW = 46;
        const beamGrad = ctx.createLinearGradient(scanX - trailW, 0, scanX + 4, 0);
        beamGrad.addColorStop(0, `rgba(${scanRgb}, 0)`);
        beamGrad.addColorStop(0.78, `rgba(${scanRgb}, 0.24)`);
        beamGrad.addColorStop(1, `rgba(${scanRgb}, 0.55)`);
        ctx.fillStyle = beamGrad;
        ctx.fillRect(scanX - trailW, padTop, trailW + 4, priceH);

        ctx.strokeStyle = scanColor;
        ctx.lineWidth = 2.4;
        if (!isChroma) {
          ctx.shadowColor = scanColor;
          ctx.shadowBlur = 14;
        }
        ctx.beginPath();
        ctx.moveTo(scanX, padTop);
        ctx.lineTo(scanX, padTop + priceH);
        ctx.stroke();

        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }

      const limitBadgeObstacles: RectBox[] = [];

      // Extreme Upper Bound (满格顶线)
      if (snap.limitUpPrice >= yMin && snap.limitUpPrice <= yMax) {
        const upY = priceToY(snap.limitUpPrice);
        ctx.save();
        ctx.strokeStyle =
          snap.limitStatus.state === 'LIMIT_UP'
            ? '#FFD166'
            : 'rgba(255, 77, 109, 0.78)';
        ctx.setLineDash([8, 4]);
        ctx.lineWidth = snap.limitStatus.state === 'LIMIT_UP' ? 2.3 : 1.5;
        ctx.beginPath();
        ctx.moveTo(padLeft, upY);
        ctx.lineTo(padLeft + plotW, upY);
        ctx.stroke();
        ctx.restore();

        const tagText = `🔥 满格顶线 ${formatPrice(snap.limitUpPrice)}`;
        ctx.font = '900 15px "PingFang SC", monospace';
        const tw = textMeasurer.measure(ctx, tagText) + 16;
        const tagY = Math.max(padTop + 2, upY - 26);
        limitBadgeObstacles.push({ x: padLeft + 6, y: tagY, w: tw, h: 24 });
        drawRoundedRect(ctx, padLeft + 6, tagY, tw, 24, 6);
        ctx.fillStyle =
          snap.limitStatus.state === 'LIMIT_UP'
            ? 'rgba(255, 59, 78, 0.96)'
            : 'rgba(153, 27, 45, 0.76)';
        ctx.fill();
        ctx.strokeStyle = '#FF5C6C';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = '#FFF1F2';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(tagText, padLeft + 14, tagY + 12.5);
      }

      // Extreme Lower Bound (触底底线)
      if (snap.limitDownPrice >= yMin && snap.limitDownPrice <= yMax) {
        const dnY = priceToY(snap.limitDownPrice);
        ctx.save();
        ctx.strokeStyle =
          snap.limitStatus.state === 'LIMIT_DOWN'
            ? '#38BDF8'
            : `rgba(${bearRgb}, 0.78)`;
        ctx.setLineDash([8, 4]);
        ctx.lineWidth = snap.limitStatus.state === 'LIMIT_DOWN' ? 2.3 : 1.5;
        ctx.beginPath();
        ctx.moveTo(padLeft, dnY);
        ctx.lineTo(padLeft + plotW, dnY);
        ctx.stroke();
        ctx.restore();

        const tagText = `❄️ 触底底线 ${formatPrice(snap.limitDownPrice)}`;
        ctx.font = '900 15px "PingFang SC", monospace';
        const tw = textMeasurer.measure(ctx, tagText) + 16;
        const tagY = Math.min(padTop + priceH - 26, dnY + 4);
        limitBadgeObstacles.push({ x: padLeft + 6, y: tagY, w: tw, h: 24 });
        drawRoundedRect(ctx, padLeft + 6, tagY, tw, 24, 6);
        ctx.fillStyle =
          snap.limitStatus.state === 'LIMIT_DOWN'
            ? `rgba(${bearRgb}, 0.94)`
            : isChroma
              ? 'rgba(14, 116, 144, 0.84)'
              : 'rgba(6, 95, 70, 0.76)';
        ctx.fill();
        ctx.strokeStyle = isChroma ? '#22D3EE' : '#24E69B';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = isChroma ? '#ECFEFF' : '#ECFDF5';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(tagText, padLeft + 14, tagY + 12.5);
      }

      // Track newly appearing candlesticks for elastic entrance spring pop (seeded silently on initial mount)
      const birthMap = candleBirthMapRef.current;
      if (!initializedCandlesRef.current) {
        initializedCandlesRef.current = true;
        for (let i = 0; i < visible.length; i++) {
          birthMap.set(visible[i].index, -1);
        }
      } else {
        for (let i = 0; i < visible.length; i++) {
          const cIdx = visible[i].index;
          if (!birthMap.has(cIdx)) {
            birthMap.set(cIdx, now);
          }
        }
        if (birthMap.size > maxBars + 16) {
          for (const key of birthMap.keys()) {
            if (key < firstVisibleIndex - 4) {
              birthMap.delete(key);
            }
          }
        }
      }

      // Draw Bidirectional Real Order-Flow Bars + Kinetic Rhythm-Synced Candy-Popping Candlesticks
      let latestCenterX = plotOriginX + stepX * 0.5;
      let latestCloseY = priceToY(livePrice);
      const hasQuantScan = eventSpectaclesRef.current.some((s) => s.flavor === 'QUANT_SCAN');
      const quantScanColumns: Array<{ x: number; yHigh: number; yLow: number; bodyW: number }> = [];
      const candleMotionOffsetX = candleMotionOffsetXRef.current;
      const candleMotionOffsetY = candleMotionOffsetYRef.current;
      candleMotionOffsetX.length = visible.length;
      candleMotionOffsetY.length = visible.length;

      for (let i = 0; i < visible.length; i++) {
        const c = visible[i];
        const cx = plotOriginX + (i + 0.5) * stepX;
        const isUp = c.close >= c.open;
        const isLast = i === visible.length - 1;

        const birthAt = birthMap.get(c.index);
        const candleAgeMs = birthAt !== undefined && birthAt > 0 ? now - birthAt : null;
        const motion = computeCandleRhythmMotion({
          indexFromLatest: visible.length - 1 - i,
          candleAgeMs,
          nowMs: now,
          feverBeat: fever.active ? fever.beat : 0,
          feverIntensity: fever.active ? fever.intensity : 0,
          feverBpm: fever.bpm,
          momentumVel: momentumVelRef.current,
          paused: snap.paused,
        });
        candleMotionOffsetX[i] = motion.offsetX;
        candleMotionOffsetY[i] = motion.offsetY;
        const mx = cx + motion.offsetX;
        const myOff = motion.offsetY;

        const mainColor = isUp ? '#FF3B4E' : bearMainHex;
        const brightColor = isUp ? '#FF7584' : bearBrightHex;
        const topRimColor = isUp ? '#FF9AA4' : bearLightHex;
        const deepColor = isUp ? '#BE123C' : isChroma ? '#0E7490' : '#047857';

        // Candle Wick (with entrance spring + subtle rhythmic wave/jitter)
        const yHighBase = priceToY(c.high) + myOff;
        const yLowBase = priceToY(c.low) + myOff;
        const yOpenBase = priceToY(c.open) + myOff;
        const yCloseBase = priceToY(c.close) + myOff;

        const yHigh = yOpenBase + (yHighBase - yOpenBase) * motion.scaleY;
        const yLow = yOpenBase + (yLowBase - yOpenBase) * motion.scaleY;
        const yClose = yOpenBase + (yCloseBase - yOpenBase) * motion.scaleY;
        const animBodyW = bodyW * motion.scaleW;

        if (hasQuantScan) {
          quantScanColumns.push({ x: mx, yHigh, yLow, bodyW: animBodyW });
        }

        ctx.strokeStyle = topRimColor;
        ctx.lineWidth = (isLast ? 2.5 : 2.0) + cameraZoom * 0.85;
        ctx.beginPath();
        ctx.moveTo(Math.round(mx) + 0.5, yHigh);
        ctx.lineTo(Math.round(mx) + 0.5, yLow);
        ctx.stroke();

        // Rich 3-Stop Luminous Candy Candlestick Body + Neon Rim Glow + Beat Pulse
        const { bodyTop, bodyHeight } = computeCandleBodyRect(yOpenBase, yClose, 3.5);
        const isStrongBar = bodyHeight >= 18;

        // Live Glowing Energy Core along Active Extending Pin-Bar Needle Wick (> 0.35% shadow)
        if (isLast) {
          const wickX = Math.round(mx) + 0.5;
          const bodyBottomY = bodyTop + bodyHeight;
          const nv = needleVfxRef.current;

          const drawNeedleEnergyCore = (
            startY: number,
            tipY: number,
            isPiercing: boolean,
            isLower: boolean
          ) => {
            if (Math.abs(tipY - startY) < 4) return;
            const pulseGlow = 0.72 + 0.28 * Math.sin(now / 75);
            const coreAlpha = isPiercing ? 1 : 0.72 * pulseGlow;

            ctx.save();
            const wickGrad = ctx.createLinearGradient(wickX, startY, wickX, tipY);
            wickGrad.addColorStop(0, isLower ? '#FFD166' : '#22D3EE');
            wickGrad.addColorStop(0.55, '#FFF3B0');
            wickGrad.addColorStop(1, isLower ? '#22D3EE' : '#FFD166');

            // Outer gold/cyan plasma energy sheath (zero shadowBlur double-pass)
            const sheathColor = isLower ? '#22D3EE' : '#FFD166';
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(wickX, startY);
            ctx.lineTo(wickX, tipY);
            if (!isChroma) {
              ctx.globalAlpha = coreAlpha * 0.28;
              ctx.strokeStyle = sheathColor;
              ctx.lineWidth = isPiercing ? 11.5 : 8.5;
              ctx.stroke();
            }
            ctx.globalAlpha = coreAlpha * (isChroma ? 0.96 : 0.85);
            ctx.strokeStyle = isChroma ? '#FFD166' : wickGrad;
            ctx.lineWidth = isPiercing ? 5.2 : 3.8;
            ctx.stroke();

            // Razor-sharp white-hot core filament
            ctx.globalAlpha = coreAlpha;
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = isPiercing ? 2.0 : 1.4;
            ctx.beginPath();
            ctx.moveTo(wickX, startY);
            ctx.lineTo(wickX, tipY);
            ctx.stroke();

            // Needle-tip spearhead pierce orb (GPU GlowSpriteAtlas)
            const tipR = isPiercing ? 4.4 + pulseGlow * 1.4 : 3.0;
            if (!isChroma) {
              ctx.globalAlpha = 1;
              glowAtlas.drawGlowOrb(ctx, wickX, tipY, tipR * 3.5, '#FFD166', coreAlpha * 0.9);
            }
            ctx.globalAlpha = coreAlpha;
            ctx.fillStyle = '#FFFFFF';
            ctx.beginPath();
            ctx.arc(wickX, tipY, tipR, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          };

          if (needleState.lowerShadowPct > NEEDLE_EXTEND_SHADOW_PCT) {
            drawNeedleEnergyCore(bodyBottomY, yLow, needleState.lowerPierceActive, true);
          }
          if (needleState.upperShadowPct > NEEDLE_EXTEND_SHADOW_PCT) {
            drawNeedleEnergyCore(bodyTop, yHigh, needleState.upperPierceActive, false);
          }

          // Emit glowing gold/cyan needle-tip pierce sparks while actively extending (> 0.35%)
          if (!snap.paused && now - nv.lastSparkAt >= 55) {
            if (needleState.lowerPierceActive) {
              nv.lastSparkAt = now;
              emitNeedlePierceSparks(wickX, yLow, true, 4, false);
            } else if (needleState.upperPierceActive) {
              nv.lastSparkAt = now;
              emitNeedlePierceSparks(wickX, yHigh, false, 4, false);
            }
          }

          // Fire NEEDLE_STAB + Bullet-Time Slow-Mo Zoom + Radial Spiderweb Glass Shatter reliably
          // while prioritizing actively piercing side and suppressing passive opposite-side tails!
          const stabDir = resolveActiveNeedleStabDirection({
            needleState,
            upperStabPlayed: nv.upperStabSoundPlayed,
            lowerStabPlayed: nv.lowerStabSoundPlayed,
            paused: snap.paused,
          });

          if (stabDir === 'DOWN') {
            nv.lowerStabSoundPlayed = true;
            nv.lowerStabFiredAt = now;
            emitNeedlePierceSparks(wickX, yLow, true, 10, false);
            triggerPinbarBulletTimeShatter(pinbarState, {
              dir: 'DOWN',
              anchorX: wickX,
              anchorY: yLow,
              anchorPrice: needleState.displayLow,
              anchorCandleIndex: snap.activeCandle.index,
              now,
              isChroma,
            });
            pinbarCamera = computePinbarCameraTransform({
              scale: dampenPinbarScaleForSurgeZoom(pinbarState.scale, surgeZoom),
              anchorX: pinbarState.anchorX,
              anchorY: pinbarState.anchorY,
              padLeft,
              padTop,
              plotW,
              priceH,
            });
            shakeRef.current = Math.max(shakeRef.current, 6.2);
            flashRef.current = {
              color: '#BAE6FD',
              alpha: Math.max(flashRef.current.alpha, 0.2),
            };
            onVfxEventRef.current?.({ kind: 'NEEDLE_STAB', dir: 'DOWN' });
          } else if (stabDir === 'UP') {
            nv.upperStabSoundPlayed = true;
            nv.upperStabFiredAt = now;
            emitNeedlePierceSparks(wickX, yHigh, false, 10, false);
            triggerPinbarBulletTimeShatter(pinbarState, {
              dir: 'UP',
              anchorX: wickX,
              anchorY: yHigh,
              anchorPrice: needleState.displayHigh,
              anchorCandleIndex: snap.activeCandle.index,
              now,
              isChroma,
            });
            pinbarCamera = computePinbarCameraTransform({
              scale: dampenPinbarScaleForSurgeZoom(pinbarState.scale, surgeZoom),
              anchorX: pinbarState.anchorX,
              anchorY: pinbarState.anchorY,
              padLeft,
              padTop,
              plotW,
              priceH,
            });
            shakeRef.current = Math.max(shakeRef.current, 6.2);
            flashRef.current = {
              color: '#FEF08A',
              alpha: Math.max(flashRef.current.alpha, 0.2),
            };
            onVfxEventRef.current?.({ kind: 'NEEDLE_STAB', dir: 'UP' });
          }

          // Trigger dramatic needle snap-back sparkle burst + subtle lens tension kick when livePrice recoils >= 0.45% off a stabbed tip
          const lowerSnapBeatReady = nv.lowerStabFiredAt === 0 || now - nv.lowerStabFiredAt >= 180;
          const upperSnapBeatReady = nv.upperStabFiredAt === 0 || now - nv.upperStabFiredAt >= 180;
          if (
            !snap.paused &&
            nv.lowerStabSoundPlayed &&
            needleState.lowerSnapBackReady &&
            !nv.lowerSnapFlashed &&
            lowerSnapBeatReady
          ) {
            nv.lowerSnapFlashed = true;
            nv.lowerSnapAnchor = needleState.displayLow;
            nv.snapFlashUntil = now + nv.snapFlashDurationMs;
            nv.snapFlashSide = 'LOWER';
            nv.snapTipPrice = needleState.displayLow;
            emitNeedlePierceSparks(wickX, yLow, true, 12, true);
            triggerPinbarBulletTimeShatter(pinbarState, {
              dir: 'UP',
              anchorX: wickX,
              anchorY: yLow,
              anchorPrice: needleState.displayLow,
              anchorCandleIndex: snap.activeCandle.index,
              now,
              isChroma,
              isSnapback: true,
            });
            shakeRef.current = Math.max(shakeRef.current, 3.8);
            onVfxEventRef.current?.({ kind: 'NEEDLE_SNAPBACK', dir: 'UP' });
          } else if (
            !snap.paused &&
            nv.upperStabSoundPlayed &&
            needleState.upperSnapBackReady &&
            !nv.upperSnapFlashed &&
            upperSnapBeatReady
          ) {
            nv.upperSnapFlashed = true;
            nv.upperSnapAnchor = needleState.displayHigh;
            nv.snapFlashUntil = now + nv.snapFlashDurationMs;
            nv.snapFlashSide = 'UPPER';
            nv.snapTipPrice = needleState.displayHigh;
            emitNeedlePierceSparks(wickX, yHigh, false, 12, true);
            triggerPinbarBulletTimeShatter(pinbarState, {
              dir: 'DOWN',
              anchorX: wickX,
              anchorY: yHigh,
              anchorPrice: needleState.displayHigh,
              anchorCandleIndex: snap.activeCandle.index,
              now,
              isChroma,
              isSnapback: true,
            });
            shakeRef.current = Math.max(shakeRef.current, 3.8);
            onVfxEventRef.current?.({ kind: 'NEEDLE_SNAPBACK', dir: 'DOWN' });
          }
        }

        ctx.save();
        const candleRadius = Math.min(2.5 + cameraZoom * 2.0, bodyHeight / 2);
        if (isLast && !isChroma) {
          const glowR =
            Math.max(18, Math.min(48 + cameraZoom * 18, Math.max(animBodyW * 2.2, bodyHeight * 0.65))) +
            auraBreath * 6 +
            motion.glowBoost * 8;
          glowAtlas.drawGlowOrb(
            ctx,
            mx,
            bodyTop + bodyHeight * 0.5,
            glowR,
            mainColor,
            0.38 + auraBreath * 0.14 + motion.glowBoost * 0.16
          );
        } else if ((isStrongBar || motion.glowBoost > 0.25) && !isChroma) {
          ctx.globalAlpha = 0.2 + motion.glowBoost * 0.18;
          ctx.strokeStyle = mainColor;
          ctx.lineWidth = 4.5 + motion.glowBoost * 2.5;
          drawRoundedRect(
            ctx,
            mx - animBodyW / 2,
            bodyTop,
            animBodyW,
            bodyHeight,
            candleRadius
          );
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        const grad = ctx.createLinearGradient(0, bodyTop, 0, bodyTop + bodyHeight);
        grad.addColorStop(0, topRimColor);
        grad.addColorStop(0.32, brightColor);
        grad.addColorStop(0.75, mainColor);
        grad.addColorStop(1, deepColor);
        ctx.fillStyle = grad;
        drawRoundedRect(
          ctx,
          mx - animBodyW / 2,
          bodyTop,
          animBodyW,
          bodyHeight,
          candleRadius
        );
        ctx.fill();

        // Crisp neon edge rim highlight on every candle (extra bright white rim on active candle or beat/birth flash)
        ctx.strokeStyle = isLast || motion.glowBoost > 0.45 ? '#FFFFFF' : topRimColor;
        ctx.globalAlpha = isLast
          ? Math.min(0.95, 0.78 + motion.glowBoost * 0.17)
          : Math.min(0.88, 0.42 + motion.glowBoost * 0.42);
        ctx.lineWidth = isLast ? 1.35 + cameraZoom * 0.55 : 0.9 + motion.glowBoost * 0.45 + cameraZoom * 0.25;
        ctx.stroke();
        ctx.restore();

        // Render Crisp Needle Snap-Back Sparkle (4-point anime star glint + shock ring + recoil streak)
        if (isLast) {
          const nv = needleVfxRef.current;
          if (nv.snapFlashSide && now < nv.snapFlashUntil) {
            const p = Math.max(
              0,
              Math.min(1, 1 - (nv.snapFlashUntil - now) / nv.snapFlashDurationMs)
            );
            const alpha = p < 0.18 ? p / 0.18 : Math.max(0, (1 - p) / 0.82);
            const wickX = Math.round(mx) + 0.5;
            const tipY = nv.snapFlashSide === 'LOWER' ? yLow : yHigh;
            const starLen = (11 + Math.sin(Math.min(1, p * 1.8) * Math.PI) * 14) * (1 - p * 0.25);
            const ringR = 5 + p * 26;

            ctx.save();
            // Expanding golden-cyan snap shockwave ring + GPU glow orb at tip
            if (!isChroma) {
              glowAtlas.drawGlowOrb(ctx, wickX, tipY, starLen * 1.45, '#FFD166', alpha * 0.78);
            }
            ctx.globalAlpha = alpha * 0.9;
            ctx.strokeStyle = nv.snapFlashSide === 'LOWER' ? '#FFD166' : '#22D3EE';
            ctx.lineWidth = Math.max(1.2, 2.6 * (1 - p));
            ctx.beginPath();
            ctx.arc(wickX, tipY, ringR, 0, Math.PI * 2);
            ctx.stroke();

            // Recoil energy pulse shooting from extreme tip back toward live price close
            const recoilT = 1 - Math.pow(1 - p, 2.4);
            const recoilY = tipY + (yClose - tipY) * recoilT;
            const tailY = tipY + (yClose - tipY) * Math.max(0, recoilT - 0.38);
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 2.8 * (1 - p * 0.45);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(wickX, tailY);
            ctx.lineTo(wickX, recoilY);
            ctx.stroke();

            // Razor-sharp 4-point anime diamond sparkle star right at the extreme needle tip
            ctx.globalAlpha = alpha;
            ctx.fillStyle = '#FFFBEB';
            ctx.beginPath();
            ctx.moveTo(wickX, tipY - starLen);
            ctx.lineTo(wickX + starLen * 0.24, tipY - starLen * 0.24);
            ctx.lineTo(wickX + starLen, tipY);
            ctx.lineTo(wickX + starLen * 0.24, tipY + starLen * 0.24);
            ctx.lineTo(wickX, tipY + starLen);
            ctx.lineTo(wickX - starLen * 0.24, tipY + starLen * 0.24);
            ctx.lineTo(wickX - starLen, tipY);
            ctx.lineTo(wickX - starLen * 0.24, tipY - starLen * 0.24);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          }

          latestCenterX = mx;
          latestCloseY = yClose;
          lastHeadPosRef.current = { x: mx, y: yClose };
        }
      }

      // Draw Sleek Glowing Fast Trend Line (Gold) & Slow Trend Line (Cyan) + Record Fast Polyline for Flowing Embers
      const fastPts: Array<{ x: number; y: number }> = [];

      const drawTrendCurve = (
        kind: 'fast' | 'slow',
        color: string,
        glow: string
      ) => {
        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();

        const series = kind === 'fast' ? fastSeries : slowSeries;
        let started = false;
        for (let i = 0; i < visible.length; i++) {
          const val = series[i];
          if (val === undefined || !Number.isFinite(val)) continue;
          const x = plotOriginX + (i + 0.5) * stepX + (candleMotionOffsetX[i] ?? 0) * 0.65;
          const y = priceToY(val) + (candleMotionOffsetY[i] ?? 0) * 0.72;
          if (kind === 'fast') {
            fastPts.push({ x, y });
          }
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (!isChroma) {
          ctx.globalAlpha = kind === 'fast' ? 0.28 : 0.24;
          ctx.strokeStyle = glow;
          ctx.lineWidth = kind === 'fast' ? 7.2 : 5.6;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = kind === 'fast' ? 2.6 : 2.1;
        ctx.stroke();
        ctx.restore();
      };

      drawTrendCurve('fast', '#FFD166', 'rgba(255, 209, 102, 0.68)');
      drawTrendCurve('slow', '#38BDF8', 'rgba(56, 189, 248, 0.55)');

      // Flowing Trendline Energy Embers: 22 luminous sparks streaming continuously along the fast trendline
      const embers = trendEmbersRef.current;
      if (embers && fastPts.length >= 2) {
        const lastIdx = fastPts.length - 1;
        const lookBack = Math.max(0, lastIdx - 4);
        const fastTrendingUp = fastPts[lastIdx].y <= fastPts[lookBack].y;
        const emberCore = fastTrendingUp ? '#FFF3B0' : isChroma ? '#E0F2FE' : '#CCFBF1';
        const emberGlow = fastTrendingUp ? '#FF5C6C' : isChroma ? '#22D3EE' : '#34F5AE';
        const emberAlt = fastTrendingUp ? '#FFD166' : '#38BDF8';
        const speedBoost = 1 + momentumVelRef.current * 0.9;

        ctx.save();
        for (let eIdx = 0; eIdx < embers.length; eIdx++) {
          const em = embers[eIdx];
          if (!snap.paused) {
            em.t = (em.t + em.speed * speedBoost * dt) % 1;
          }
          const fPos = em.t * lastIdx;
          const i0 = Math.min(lastIdx - 1, Math.floor(fPos));
          const frac = fPos - i0;
          const p0 = fastPts[i0];
          const p1 = fastPts[i0 + 1];
          const px = p0.x + (p1.x - p0.x) * frac;
          const py = p0.y + (p1.y - p0.y) * frac + em.offset * Math.sin(now / 360 + em.phase);

          const dx = p1.x - p0.x;
          const dy = p1.y - p0.y;
          const segLen = Math.hypot(dx, dy) || 1;
          const tailLen = 9 + em.size * 3.5;
          const tx = px - (dx / segLen) * tailLen;
          const ty = py - (dy / segLen) * tailLen;

          const edgeFade = Math.sin(em.t * Math.PI);
          const twinkle = 0.65 + 0.35 * Math.sin(now / 140 + em.phase);
          const alpha = edgeFade * twinkle * 0.92;
          if (alpha <= 0.04) continue;

          const col = eIdx % 2 === 0 ? emberAlt : emberGlow;
          const tGrad = ctx.createLinearGradient(tx, ty, px, py);
          tGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
          tGrad.addColorStop(1, col);

          ctx.globalAlpha = alpha * 0.78;
          ctx.strokeStyle = tGrad;
          ctx.lineWidth = em.size * 0.9;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(px, py);
          ctx.stroke();

          if (!isChroma) {
            ctx.globalAlpha = 1;
            glowAtlas.drawGlowOrb(ctx, px, py, Math.max(5.2, em.size * 3.4), col, alpha * 0.85);
          }
          ctx.globalAlpha = alpha;
          ctx.fillStyle = emberCore;
          ctx.beginPath();
          ctx.arc(px, py, em.size * 0.78, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Render Merged Right-Edge Barrier Pills (顶线 / 中线 / 防线, bold 16px phone-legible) & compute reserve zone
      const placedTagYs: number[] = [];
      let maxRightTagOuterW = 0;
      ctx.font = '900 16px "PingFang SC", monospace';
      for (const tag of mergedRightTags) {
        let py = Math.max(padTop + 15, Math.min(padTop + priceH - 15, tag.y));
        const collides = (candidateY: number) =>
          placedTagYs.some((otherY) => Math.abs(otherY - candidateY) < 30);
        if (collides(py)) {
          if (!collides(py - 31) && py - 31 >= padTop + 15) py -= 31;
          else if (!collides(py + 31) && py + 31 <= padTop + priceH - 15) py += 31;
          else continue;
        }
        placedTagYs.push(py);
        const tw = textMeasurer.measure(ctx, tag.label) + 18;
        maxRightTagOuterW = Math.max(maxRightTagOuterW, tw + 6);
        const tx = padLeft + plotW - tw - 6;
        const ty = py - 14;
        drawRoundedRect(ctx, tx, ty, tw, 28, 7);
        ctx.fillStyle = tag.pillFill;
        ctx.fill();
        ctx.strokeStyle = tag.pillStroke;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = tag.textColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag.label, tx + tw / 2, ty + 14.5);
      }

      const rightTagReserve = Math.max(
        MIN_RIGHT_TAG_RESERVE,
        Math.ceil(maxRightTagOuterW) + 8
      );

      // Render Live TA Pattern Keypoints (glowing neon reached pins + clear mobile-readable ghost targets)
      const pulse = 0.5 + 0.5 * Math.sin(now / 190);
      if (pattern?.keypoints && pattern.keypoints.length > 0) {
        ctx.font = '900 13.5px "PingFang SC", sans-serif';
        const placedKeypoints = layoutPatternKeypoints({
          pattern,
          firstVisibleIndex: virtualFirstIndex,
          lastVisibleIndex,
          stepX,
          padLeft,
          padTop,
          plotW,
          priceH,
          rightTagReserve,
          priceToY,
          measureText: (txt) => textMeasurer.measure(ctx, txt),
          sanitizeLabel: (raw, fb) => safeStageText(raw, fb),
          obstacles: limitBadgeObstacles,
        });

        for (const item of placedKeypoints) {
          const isReached = item.keypoint.reached;
          const isSpecial =
            item.keypoint.kind === 'NEEDLE' || item.keypoint.kind === 'BREAKOUT';

          ctx.save();

          // Stem connector + micro-tag pill
          if (item.tagBox) {
            const box = item.tagBox;
            const boxCenterX = box.x + box.w / 2;
            const anchorY = box.y + box.h / 2 < item.pinY ? box.y + box.h : box.y;

            ctx.save();
            ctx.globalAlpha = isReached ? 1 : item.alpha;
            ctx.strokeStyle = item.accentColor;
            ctx.lineWidth = isReached ? 1.2 : 1.1;
            if (!isReached) ctx.setLineDash([2.5, 2.5]);
            ctx.beginPath();
            ctx.moveTo(item.pinX, item.pinY);
            ctx.lineTo(boxCenterX, anchorY);
            ctx.stroke();
            ctx.restore();

            ctx.save();
            if (isReached) {
              ctx.globalAlpha = 1;
              if (!isChroma) {
                ctx.shadowColor = item.accentColor;
                ctx.shadowBlur = isSpecial ? 10 : 6;
              }
            } else {
              ctx.globalAlpha = 0.78;
            }
            drawRoundedRect(ctx, box.x, box.y, box.w, box.h, 4);
            ctx.fillStyle = isReached ? item.fillColor : 'rgba(8, 12, 24, 0.92)';
            ctx.fill();

            ctx.shadowBlur = 0;
            ctx.globalAlpha = isReached ? 1 : 0.65;
            ctx.strokeStyle = item.accentColor;
            ctx.lineWidth = isReached ? 1.2 : 1.15;
            if (!isReached) ctx.setLineDash([3, 2]);
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.globalAlpha = isReached ? 1 : 0.8;
            ctx.font = '900 13.5px "PingFang SC", sans-serif';
            ctx.fillStyle = item.textColor;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(item.label, boxCenterX, box.y + box.h / 2 + 0.5, box.w - 6);
            ctx.restore();
          }

          // Pin marker on candle (neon GPU glow orb when reached, clear 0.65 dashed ghost ring when upcoming)
          if (isReached) {
            const haloR = isSpecial ? 6.5 + pulse * 3.5 : 6.2;
            if (!isChroma) {
              ctx.globalAlpha = 1;
              glowAtlas.drawGlowOrb(
                ctx,
                item.pinX,
                item.pinY,
                isSpecial ? haloR * 2.1 : haloR * 1.75,
                item.accentColor,
                0.78
              );
            } else {
              ctx.beginPath();
              ctx.arc(item.pinX, item.pinY, haloR, 0, Math.PI * 2);
              ctx.fillStyle = item.accentColor;
              ctx.globalAlpha = 0.28;
              ctx.fill();
            }

            ctx.globalAlpha = 1;
            ctx.fillStyle = item.accentColor;

            if (item.keypoint.kind === 'BREAKOUT') {
              ctx.beginPath();
              ctx.moveTo(item.pinX, item.pinY - 5);
              ctx.lineTo(item.pinX + 5, item.pinY);
              ctx.lineTo(item.pinX, item.pinY + 5);
              ctx.lineTo(item.pinX - 5, item.pinY);
              ctx.closePath();
              ctx.fill();
            } else {
              ctx.beginPath();
              ctx.arc(item.pinX, item.pinY, 3.8, 0, Math.PI * 2);
              ctx.fill();
            }

            ctx.fillStyle = '#FFFFFF';
            ctx.beginPath();
            ctx.arc(item.pinX, item.pinY, 1.5, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.globalAlpha = 0.65;
            ctx.strokeStyle = item.accentColor;
            ctx.lineWidth = 1.55;
            ctx.setLineDash([3, 2]);
            ctx.beginPath();
            ctx.arc(item.pinX, item.pinY, 5.4, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.fillStyle = item.accentColor;
            ctx.beginPath();
            ctx.arc(item.pinX, item.pinY, 2.0, 0, Math.PI * 2);
            ctx.fill();
          }

          // Contracting radar target reticle lock-on ring during potential structure reveal
          if (patternAppear.active && patternAppear.lockRingAlpha > 0.02) {
            const reticleR = 16 - Math.min(1, patternAppear.progress / 0.56) * 8;
            ctx.save();
            ctx.globalAlpha = patternAppear.lockRingAlpha;
            ctx.strokeStyle = item.accentColor;
            ctx.lineWidth = 1.6;
            if (!isChroma) {
              ctx.shadowColor = item.accentColor;
              ctx.shadowBlur = 10;
            }
            ctx.beginPath();
            ctx.arc(item.pinX, item.pinY, reticleR, 0, Math.PI * 2);
            ctx.stroke();
            // 4 crisp crosshair ticks
            const tickOut = reticleR + 4;
            const tickIn = Math.max(3, reticleR - 2);
            ctx.beginPath();
            ctx.moveTo(item.pinX - tickOut, item.pinY);
            ctx.lineTo(item.pinX - tickIn, item.pinY);
            ctx.moveTo(item.pinX + tickIn, item.pinY);
            ctx.lineTo(item.pinX + tickOut, item.pinY);
            ctx.moveTo(item.pinX, item.pinY - tickOut);
            ctx.lineTo(item.pinX, item.pinY - tickIn);
            ctx.moveTo(item.pinX, item.pinY + tickIn);
            ctx.lineTo(item.pinX, item.pinY + tickOut);
            ctx.stroke();
            ctx.restore();
          }

          ctx.restore();
        }
      }

      // Spotlight Focus Dimmer inside K-Line: softly dims background grid & older candles
      // right BEFORE active foreground event VFX, live candle tip & giant typewriter banner so key effects POP!
      const hasActiveSpectacle = eventSpectaclesRef.current.length > 0;
      const spotlightFactor = Math.max(
        hasActiveSpectacle ? 0.78 : 0,
        fever.active && fever.spotlight > 0.3 ? fever.spotlight : 0
      );
      if (spotlightFactor > 0.05 && !isChroma) {
        ctx.fillStyle = `rgba(4, 8, 18, ${(0.24 * spotlightFactor).toFixed(3)})`;
        ctx.fillRect(padLeft, padTop, plotW, priceH);
      }

      // Live Price Laser Line + Continuous Breathing Sonar & Heartbeat Glow on Active Candle Tip
      // Strictly synchronized with real-time surgeZoom.dir while cinema zoom is active (ZERO color mismatch!)
      const livePillIsUp = surgeZoomActive ? surgeZoom.dir === 'UP' : isUpDay;
      const liveColor = livePillIsUp ? '#FF3B4E' : bearMainHex;
      const liveBright = livePillIsUp ? '#FF7584' : bearBrightHex;

      ctx.save();
      const laserGrad = ctx.createLinearGradient(padLeft, 0, padLeft + plotW, 0);
      laserGrad.addColorStop(0, 'rgba(255, 255, 255, 0.08)');
      laserGrad.addColorStop(0.55, liveColor);
      laserGrad.addColorStop(1, liveBright);
      ctx.strokeStyle = laserGrad;
      ctx.setLineDash([6, 3]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(padLeft, latestCloseY);
      ctx.lineTo(padLeft + plotW, latestCloseY);
      ctx.stroke();
      ctx.restore();

      // Continuous Dual-Phase Breathing Neon Sonar Pulse Rings + Glowing Heartbeat Core Halo (GPU GlowSpriteAtlas)
      ctx.save();
      const sonarMaxR = 28 + momentumVelRef.current * 16;
      for (let sr = 0; sr < 2; sr++) {
        const sp = (sonarClockRef.current + sr * 0.5) % 1;
        const eased = 1 - Math.pow(1 - sp, 2);
        const radius = 6 + eased * sonarMaxR;
        const ringAlpha = (1 - sp) * (0.58 + momentumVelRef.current * 0.28);
        const strokeCol = sr === 0 ? liveBright : '#FFD166';
        const ringLw = Math.max(1.1, 2.6 * (1 - sp));
        ctx.beginPath();
        ctx.arc(latestCenterX, latestCloseY, radius, 0, Math.PI * 2);
        if (!isChroma) {
          ctx.globalAlpha = ringAlpha * 0.34;
          ctx.strokeStyle = liveColor;
          ctx.lineWidth = ringLw * 3.1;
          ctx.stroke();
        }
        ctx.globalAlpha = ringAlpha;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = ringLw;
        ctx.stroke();
      }

      // Soft breathing radial core halo + bright luminous live tip orb (zero shadowBlur)
      const haloR = 14 + pulse * 9 + momentumVelRef.current * 7;
      ctx.globalAlpha = 1;
      if (!isChroma) {
        glowAtlas.drawGlowOrb(
          ctx,
          latestCenterX,
          latestCloseY,
          haloR * 1.15,
          livePillIsUp ? '#FFD166' : bearBrightHex,
          0.62
        );
        glowAtlas.drawGlowOrb(
          ctx,
          latestCenterX,
          latestCloseY,
          15 + pulse * 4,
          liveColor,
          0.9
        );
      } else {
        ctx.fillStyle = livePillIsUp ? 'rgba(255, 209, 102, 0.42)' : `rgba(${bearRgb}, 0.42)`;
        ctx.beginPath();
        ctx.arc(latestCenterX, latestCloseY, haloR * 0.65, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(latestCenterX, latestCloseY, 4.4 + pulse * 0.8, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.restore();

      // Key-Level Breakout Laser Sweeps (full-width neon scanline + 8-ray starburst flare + badge!)
      for (let i = breakoutLasersRef.current.length - 1; i >= 0; i--) {
        const bl = breakoutLasersRef.current[i];
        const elapsed = now - bl.createdAt;
        if (elapsed >= bl.durationMs) {
          breakoutLasersRef.current.splice(i, 1);
          continue;
        }
        const bp = elapsed / bl.durationMs;
        const levelY = priceToY(bl.levelPrice);
        if (levelY < padTop || levelY > padTop + priceH) continue;

        const expandP = Math.min(1, bp / 0.24);
        const fadeOut = bp > 0.65 ? Math.max(0, (1 - bp) / 0.35) : 1;
        const leftReach = latestCandleX - (latestCandleX - padLeft) * expandP;
        const rightReach = latestCandleX + (padLeft + plotW - latestCandleX) * expandP;

        ctx.save();
        ctx.beginPath();
        ctx.rect(padLeft, padTop, plotW, priceH);
        ctx.clip();

        // Wide glowing horizontal energy ribbon
        const bandH = 20 * (1 - bp * 0.45);
        const ribbonGrad = ctx.createLinearGradient(0, levelY - bandH, 0, levelY + bandH);
        ribbonGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
        ribbonGrad.addColorStop(0.5, bl.secondary);
        ribbonGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.globalAlpha = fadeOut * 0.45;
        ctx.fillStyle = ribbonGrad;
        ctx.fillRect(leftReach, levelY - bandH, rightReach - leftReach, bandH * 2);

        // Crisp neon laser scanline + white hot core
        ctx.globalAlpha = fadeOut * 0.95;
        ctx.strokeStyle = bl.primary;
        ctx.lineWidth = 3.2;
        if (!isChroma) {
          ctx.shadowColor = bl.primary;
          ctx.shadowBlur = 14;
        }
        ctx.beginPath();
        ctx.moveTo(leftReach, levelY);
        ctx.lineTo(rightReach, levelY);
        ctx.stroke();

        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.4;
        ctx.shadowBlur = 0;
        ctx.stroke();

        // 8-ray starburst flare centered at breakout intersection (latestCandleX, levelY)
        const starR = 14 + Math.sin(Math.min(1, bp * 2.2) * Math.PI) * 32;
        ctx.globalAlpha = fadeOut * 0.92;
        ctx.strokeStyle = bl.primary;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        for (let r = 0; r < 8; r++) {
          const ang = (r * Math.PI) / 4 + bp * 0.8;
          const len = r % 2 === 0 ? starR : starR * 0.58;
          ctx.beginPath();
          ctx.moveTo(latestCandleX, levelY);
          ctx.lineTo(latestCandleX + Math.cos(ang) * len, levelY + Math.sin(ang) * len);
          ctx.stroke();
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(latestCandleX, levelY, 5 * fadeOut, 0, Math.PI * 2);
        ctx.fill();

        // Floating neon breakout label badge
        ctx.font = '900 16.5px "PingFang SC", sans-serif';
        const bw = textMeasurer.measure(ctx, bl.label) + 22;
        const bh = 30;
        const bx = Math.max(
          padLeft + 10,
          Math.min(padLeft + plotW - rightTagReserve - bw - 8, latestCandleX - bw / 2)
        );
        const by = bl.isUp
          ? Math.max(padTop + 10, levelY - bh - 10)
          : Math.min(padTop + priceH - bh - 10, levelY + 10);
        ctx.globalAlpha = fadeOut;
        drawRoundedRect(ctx, bx, by, bw, bh, 8);
        ctx.fillStyle = bl.isUp ? 'rgba(92, 16, 29, 0.95)' : 'rgba(8, 47, 73, 0.95)';
        ctx.fill();
        ctx.strokeStyle = bl.primary;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(bl.label, bx + bw / 2, by + bh / 2 + 0.5);
        ctx.restore();
      }

      // Juicier Converging Curved Plasma Energy Comets launching from bottom edge directly onto (latestCenterX, latestCloseY)
      for (let i = cometsRef.current.length - 1; i >= 0; i--) {
        const cm = cometsRef.current[i];
        const elapsed = now - cm.createdAt;
        if (elapsed >= cm.durationMs) {
          cometsRef.current.splice(i, 1);
          continue;
        }
        const p = elapsed / cm.durationMs;
        const tHead = 1 - Math.pow(1 - p, 2.2);
        const tailSpan = cm.isSuper ? 0.42 : 0.34;
        const tTail = Math.max(0, tHead - tailSpan);

        const sx = padLeft + cm.startXRatio * plotW;
        const sy = height - 2;
        const ex = latestCenterX;
        const ey = latestCloseY;
        const cpx = (sx + ex) * 0.5 + cm.arcBend;
        const cpy = Math.max(padTop + 14, sy - (sy - ey) * 0.44);

        const evalQ = (t: number) => {
          const mt = 1 - t;
          return {
            x: mt * mt * sx + 2 * mt * t * cpx + t * t * ex,
            y: mt * mt * sy + 2 * mt * t * cpy + t * t * ey,
          };
        };

        const headPt = evalQ(tHead);
        const tailPt = evalQ(tTail);
        const fadeOut = p > 0.8 ? Math.max(0, (1 - p) / 0.2) : 1;

        ctx.save();
        const cometGrad = ctx.createLinearGradient(tailPt.x, tailPt.y, headPt.x, headPt.y);
        cometGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
        cometGrad.addColorStop(0.5, cm.color);
        cometGrad.addColorStop(1, cm.bright);

        // Outer glowing plasma arc (zero shadowBlur double-pass)
        ctx.lineCap = 'round';
        ctx.beginPath();
        const segs = 9;
        for (let s = 0; s <= segs; s++) {
          const pt = evalQ(tTail + ((tHead - tTail) * s) / segs);
          if (s === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        if (!isChroma) {
          ctx.globalAlpha = fadeOut * (cm.isSuper ? 0.34 : 0.25);
          ctx.strokeStyle = cm.color;
          ctx.lineWidth = cm.isSuper ? 16 : 10.5;
          ctx.stroke();
        }
        ctx.globalAlpha = fadeOut * (cm.isSuper ? 0.65 : 0.48);
        ctx.strokeStyle = cometGrad;
        ctx.lineWidth = cm.isSuper ? 8.5 : 5.4;
        ctx.stroke();

        // Crisp inner core filament
        ctx.globalAlpha = fadeOut * 0.96;
        ctx.strokeStyle = cm.bright;
        ctx.lineWidth = cm.isSuper ? 3.0 : 2.0;
        ctx.stroke();

        // Sparkling luminous flecks along the plasma tail
        for (let f = 1; f <= 3; f++) {
          const ft = Math.max(tTail, tHead - f * 0.085);
          const fpt = evalQ(ft);
          const jitter = Math.sin(now / 70 + f * 2.1 + cm.startXRatio * 9) * 3.5;
          ctx.globalAlpha = fadeOut * (0.85 - f * 0.2);
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(fpt.x + jitter, fpt.y - jitter * 0.6, cm.isSuper ? 2.1 : 1.5, 0, Math.PI * 2);
          ctx.fill();
        }

        // Luminous comet head orb (GPU GlowSpriteAtlas)
        if (!isChroma) {
          ctx.globalAlpha = 1;
          glowAtlas.drawGlowOrb(
            ctx,
            headPt.x,
            headPt.y,
            cm.isSuper ? 18 : 12.5,
            cm.color,
            fadeOut * 0.92
          );
        }
        ctx.globalAlpha = fadeOut;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(headPt.x, headPt.y, cm.isSuper ? 4.6 : 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Trigger directional shock-ring + 8-spark directional shower right as comet strikes active candle tip!
        if (tHead >= 0.9 && !cm.impactFired) {
          cm.impactFired = true;
          emitDirectionalSparks(latestCenterX, latestCloseY, cm.isBull, cm.isSuper ? 12 : 8, isChroma);
          impactRingsRef.current.push({
            isBull: cm.isBull,
            isSuper: cm.isSuper,
            color: cm.isSuper ? '#FFD166' : cm.color,
            createdAt: now,
            durationMs: cm.isSuper ? 480 : 380,
          });
          if (impactRingsRef.current.length > MAX_IMPACT_RINGS) {
            impactRingsRef.current.splice(0, impactRingsRef.current.length - MAX_IMPACT_RINGS);
          }
        }
      }

      // Micro Directional ▲/▼ Impact Shock-Rings on Live Candle Tip
      for (let i = impactRingsRef.current.length - 1; i >= 0; i--) {
        const ring = impactRingsRef.current[i];
        const elapsed = now - ring.createdAt;
        if (elapsed < 0) continue;
        if (elapsed >= ring.durationMs) {
          impactRingsRef.current.splice(i, 1);
          continue;
        }
        const rp = elapsed / ring.durationMs;
        const alpha = Math.max(0, 1 - rp);
        const radius = Math.max(0.5, 5 + rp * (ring.isSuper ? 26 : 18));

        ctx.save();
        const impactLw = ring.isSuper ? 2.4 : 1.6;
        ctx.strokeStyle = ring.color;
        ctx.beginPath();
        ctx.arc(latestCenterX, latestCloseY, radius, 0, Math.PI * 2);
        if (!isChroma) {
          ctx.globalAlpha = alpha * 0.3;
          ctx.lineWidth = impactLw * 3.0;
          ctx.stroke();
        }
        ctx.globalAlpha = alpha * 0.9;
        ctx.lineWidth = impactLw;
        ctx.stroke();

        // Crisp micro directional ▲ / ▼ chevron next to live candle tip
        const chevOffset = (ring.isBull ? -1 : 1) * (10 + rp * 12);
        const cy = latestCloseY + chevOffset;
        const cw = ring.isSuper ? 5.5 : 4.2;
        const ch = ring.isSuper ? 4.5 : 3.5;
        ctx.fillStyle = ring.isSuper ? '#FEF08A' : ring.color;
        ctx.beginPath();
        if (ring.isBull) {
          ctx.moveTo(latestCenterX, cy - ch);
          ctx.lineTo(latestCenterX + cw, cy + ch * 0.6);
          ctx.lineTo(latestCenterX - cw, cy + ch * 0.6);
        } else {
          ctx.moveTo(latestCenterX, cy + ch);
          ctx.lineTo(latestCenterX + cw, cy - ch * 0.6);
          ctx.lineTo(latestCenterX - cw, cy - ch * 0.6);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Layer 3 (PERMANENT CANDLE EVENT MARKER PINS): glowing vertical event beams + compact pills scrolling with candles
      if (eventMarkersRef.current.length > 0) {
        drawCandleEventMarkers({
          ctx,
          markers: eventMarkersRef.current,
          now,
          firstVisibleIndex: virtualFirstIndex,
          lastVisibleIndex,
          stepX,
          padLeft,
          padTop,
          plotW,
          priceH,
          rightTagReserve,
          priceToY,
          obstacles: limitBadgeObstacles,
          isChroma,
        });
      }

      const hasUpcomingEventBanner = eventSpectaclesRef.current.some(
        (sp) => sp.bannerDurationMs > 0 && now - sp.createdAt < sp.bannerDurationMs
      );

      // Layer 4A (FOREGROUND K-LINE EXTRAS VFX): Force-field shield sparks, 3 orbiting core electrons,
      // Golden/Death cross starbursts, sonic boom Mach rings, streak badge, session record lasers & gift spectacles
      drawKlineExtrasForeground({
        ctx,
        state: extrasState,
        streak: extrasStep.streak,
        crossovers: extrasStep.crossovers,
        contacts: extrasStep.contacts,
        visible,
        firstVisibleIndex: virtualFirstIndex,
        stepX,
        padLeft,
        padTop,
        plotW,
        priceH,
        rightTagReserve,
        tipX: latestCenterX,
        tipY: latestCloseY,
        isUpDay: livePillIsUp,
        priceToY,
        now,
        isChroma,
        topBannerOffset: hasUpcomingEventBanner ? 48 : 0,
      });

      // Layer 4B (FOREGROUND CINEMATIC EVENT IMPACT VFX): fiery shockwaves, branching lightning bolts, vortex sparks, frost border
      for (const spectacle of eventSpectaclesRef.current) {
        const impact = drawEventSpectacleForeground({
          ctx,
          spectacle,
          now,
          dt,
          padLeft,
          padTop,
          plotW,
          priceH,
          tipX: latestCenterX,
          tipY: latestCloseY,
          isChroma,
          candleColumns: hasQuantScan ? quantScanColumns : undefined,
        });
        if (impact.microShake > 0) {
          shakeRef.current = Math.max(shakeRef.current, impact.microShake);
        }
        if (impact.flashColor && impact.flashAlpha) {
          flashRef.current = {
            color: impact.flashColor,
            alpha: Math.max(flashRef.current.alpha, impact.flashAlpha),
          };
        }
      }

      // Layer 4C (3-STAGE TECHNICAL PATTERN LIFECYCLE VFX):
      // Stage 2A (SUCCESS celebration wave, double shockwave, 24 golden sparkles, 22px badge)
      // Stage 2B (FAILED 14-22 tumbling line shards, red-violet crack flash, 22px cracked stamp)
      // Stage 1 (APPEAR sleek 20px radar lock-on stamp for 1.8s when no outcome VFX is showing)
      if (activeOutcomeVfx) {
        const stillAlive = stepAndDrawPatternOutcomeVfx({
          ctx,
          vfx: activeOutcomeVfx,
          liveSegments: liveGeometrySegments,
          firstVisibleIndex: virtualFirstIndex,
          visibleCount: visible.length,
          stepX,
          tipX: latestCenterX,
          tipY: latestCloseY,
          priceToY,
          padLeft,
          padTop,
          plotW,
          priceH,
          rightTagReserve,
          now,
          dt,
          isChroma,
        });
        if (!stillAlive) {
          patternOutcomeVfxRef.current = null;
        }
      } else if (pattern && patternAppearRef.current.startedAt > 0) {
        drawPatternAppearLockStamp({
          ctx,
          startedAt: patternAppearRef.current.startedAt,
          patternName: patternAppearRef.current.patternName || pattern.name,
          category: patternAppearRef.current.category,
          now,
          padLeft,
          padTop,
          plotW,
          priceH,
          rightTagReserve,
          isChroma,
        });
      }

      // Clean Pulsing Energy-Charge Ring around active live candle tip (radius & glow strictly track chargeIntensity 0..1)
      if (surgeZoom.active && cameraZoom > 0.03) {
        const zFade = Math.min(1, (cameraZoom - 0.03) / 0.24);
        const chargeNorm = Math.max(0, Math.min(1, surgeZoom.chargeIntensity));
        const chargeAlpha = zFade * (0.35 + 0.65 * chargeNorm);
        const isUpZoom = surgeZoom.dir === 'UP';
        const ringPrimary = isUpZoom ? '#FF4D6D' : isChroma ? '#22D3EE' : '#00D084';
        const ringAccent = isUpZoom ? '#FFD166' : isChroma ? '#67E8F9' : '#34F5AE';
        const ringPrimaryRgb = isUpZoom
          ? '255, 77, 109'
          : isChroma
            ? '34, 211, 238'
            : '0, 208, 132';
        const pulsePeriodMs = 260 - chargeNorm * 115;
        const ringPulse = 0.5 + 0.5 * Math.sin(now / pulsePeriodMs);
        const focusX = latestCenterX;
        const focusY = latestCloseY;

        ctx.save();
        // Soft radial energy-charge halo scaling smoothly with chargeIntensity (omitted in chroma)
        if (!isChroma) {
          const haloRadius = 38 + chargeNorm * 58 + ringPulse * (8 + chargeNorm * 12);
          const spotGrad = ctx.createRadialGradient(focusX, focusY, 4, focusX, focusY, haloRadius);
          spotGrad.addColorStop(
            0,
            `rgba(${ringPrimaryRgb}, ${(0.28 * chargeAlpha).toFixed(3)})`
          );
          spotGrad.addColorStop(
            0.46,
            `rgba(${ringPrimaryRgb}, ${(0.1 * chargeAlpha).toFixed(3)})`
          );
          spotGrad.addColorStop(1, 'rgba(8, 12, 24, 0)');
          ctx.fillStyle = spotGrad;
          ctx.beginPath();
          ctx.arc(focusX, focusY, haloRadius, 0, Math.PI * 2);
          ctx.fill();
        }

        // Core pulsing energy-charge ring
        const chargeRingR = 16 + chargeNorm * 18 + ringPulse * (3.5 + chargeNorm * 5.5);
        if (!isChroma) {
          ctx.globalAlpha = chargeAlpha * 0.28;
          ctx.strokeStyle = ringPrimary;
          ctx.lineWidth = 4.6 + chargeNorm * 2.2;
          ctx.beginPath();
          ctx.arc(focusX, focusY, chargeRingR, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = (0.58 + 0.36 * ringPulse) * chargeAlpha;
        ctx.strokeStyle = ringPrimary;
        ctx.lineWidth = 1.6 + chargeNorm * 1.1;
        ctx.beginPath();
        ctx.arc(focusX, focusY, chargeRingR, 0, Math.PI * 2);
        ctx.stroke();

        // Luminous real-time charge-progress sweep arc orbiting the core ring
        const sweepStart = (now / (isUpZoom ? 680 : -680)) - Math.PI / 2;
        const sweepSpan = Math.PI * (0.45 + 1.55 * chargeNorm);
        ctx.globalAlpha = (0.72 + 0.26 * ringPulse) * chargeAlpha;
        ctx.strokeStyle = ringAccent;
        ctx.lineWidth = 2.2 + chargeNorm * 0.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(focusX, focusY, chargeRingR + 5.5, sweepStart, sweepStart + sweepSpan);
        ctx.stroke();

        // Expanding soft energy ripple wave
        const waveCycleMs = Math.max(540, 1020 - chargeNorm * 380);
        const waveT = (now % waveCycleMs) / waveCycleMs;
        const waveR = chargeRingR + waveT * (20 + chargeNorm * 28);
        ctx.globalAlpha = (1 - waveT) * 0.44 * chargeAlpha;
        ctx.strokeStyle = ringAccent;
        ctx.lineWidth = Math.max(0.8, (1.8 + chargeNorm * 0.8) * (1 - waveT));
        ctx.beginPath();
        ctx.arc(focusX, focusY, waveR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Chart Sparks inside zoomed price plot so needle & breakout sparks burst seamlessly off zoomed tips
      for (let i = sparksRef.current.length - 1; i >= 0; i--) {
        const sp = sparksRef.current[i];
        sp.x += sp.vx * frameScale;
        sp.y += sp.vy * frameScale;
        sp.vy += 0.08 * frameScale;
        sp.alpha -= 0.025 * frameScale;
        if (sp.alpha <= 0) {
          sparksRef.current.splice(i, 1);
          continue;
        }
        const prevAlpha = ctx.globalAlpha;
        if (!isChroma) {
          ctx.globalAlpha = 1;
          glowAtlas.drawGlowOrb(
            ctx,
            sp.x,
            sp.y,
            Math.max(5, sp.size * 3.5),
            sp.color,
            sp.alpha * 0.85
          );
        }
        ctx.globalAlpha = sp.alpha;
        ctx.fillStyle = sp.color;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = prevAlpha;
      }

      // End Price Plot Bullet-Time Camera Transform & Plot Clip
      ctx.restore();

      // Layer 4D (PIN-BAR BULLET-TIME SLOW-MO VIGNETTE + RADIAL SPIDERWEB GLASS CRACK + 28–36 SHARDS)
      // Strictly clipped inside plot rect, anchored on exact zoomed wick tip, 100% chroma-safe!
      if (pinbarState.active) {
        drawPinbarBulletTimeOverlay({
          ctx,
          state: pinbarState,
          camera: pinbarCamera,
          padLeft,
          padTop,
          plotW,
          priceH,
          now,
          isChroma,
        });
      }

      // Right-Axis Price Grid Labels (synchronized with camera zoomY, suppressed near live price pill)
      ctx.font = '900 16.5px "Inter", "PingFang SC", monospace';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= gridLines; i++) {
        const t = i / gridLines;
        const rawY = padTop + t * priceH;
        const zy = zoomY(rawY);
        if (zy < padTop + 10 || zy > padTop + priceH - 10) continue;
        const priceVal = yMax - t * (yMax - yMin);
        const labelAlpha =
          Math.abs(zy - livePillCenterY) < 26 ? 0 : computeAxisGridLabelAlpha(zy, livePillCenterY);
        if (labelAlpha > 0) {
          ctx.save();
          ctx.globalAlpha = labelAlpha;
          ctx.fillStyle = '#CBD5E1';
          ctx.textAlign = 'left';
          ctx.fillText(formatPrice(priceVal), padLeft + plotW + 8, zy, padRight - 10);
          ctx.restore();
        }
      }

      // Bold 20px Phone-Readable Right-Axis Live Price Pill (locked to zoomed live price Y)
      const pillW = padRight - 8;
      const pillX = padLeft + plotW + 4;
      const pillY = livePillY;
      ctx.save();
      if (!isChroma) {
        ctx.shadowColor = liveColor;
        ctx.shadowBlur = 14;
      }
      drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 8);
      ctx.fillStyle = liveColor;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '900 20px "Inter", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // Display exact snap.currentPrice so right-axis pill matches StockHeader to the penny
      ctx.fillText(
        formatPrice(snap.currentPrice),
        pillX + pillW / 2,
        pillY + pillH / 2 + 0.5,
        pillW - 8
      );

      // Layer 5 (UPPER-CENTER CINEMATIC EVENT IMPACT BANNER, 2.8s): clear of top-left pattern radar & right-edge TA pills
      let hasActiveEventBanner = false;
      for (let i = eventSpectaclesRef.current.length - 1; i >= 0; i--) {
        const drawn = drawEventImpactBanner({
          ctx,
          spectacle: eventSpectaclesRef.current[i],
          now,
          padLeft,
          padTop,
          plotW,
          rightTagReserve,
          isChroma,
          beat: fever.active ? fever.beat : 0,
        });
        if (drawn) {
          hasActiveEventBanner = true;
          break;
        }
      }

      // Strictly Non-Overlapping 2-Lane Phone-Legible Order Callouts (20px font-black, bh=38, anchored left of rightTagReserve)
      ctx.font = '900 20px "PingFang SC", "Inter", sans-serif';
      const hasActiveStormBanner = extrasState.wipeoutStorms.some(
        (ws) => now >= ws.createdAt && now - ws.createdAt < ws.durationMs
      );
      const calloutBaseY =
        hasActiveEventBanner && hasActiveStormBanner
          ? padTop + 124
          : hasActiveStormBanner
            ? padTop + 76
            : hasActiveEventBanner
              ? padTop + 62
              : padTop + 14;
      for (let i = calloutsRef.current.length - 1; i >= 0; i--) {
        const c = calloutsRef.current[i];
        const elapsed = now - c.createdAt;
        if (elapsed >= c.durationMs) {
          calloutsRef.current.splice(i, 1);
          continue;
        }
        if (hasActiveStormBanner) {
          continue;
        }
        const p = elapsed / c.durationMs;
        const alpha = p < 0.1 ? p / 0.1 : p > 0.78 ? (1 - p) / 0.22 : 1;
        const { bx, tw } = computeCalloutHorizontalBounds({
          padLeft,
          plotW,
          textWidth: textMeasurer.measure(ctx, c.text),
          rightTagReserve,
          progress: p,
        });
        const bh = 38;
        const laneY = calloutBaseY + c.lane * 44;
        const by = Math.max(padTop + 8, Math.min(padTop + priceH - bh - 6, laneY));

        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
        if (c.isVip && !isChroma) {
          ctx.shadowColor = '#38BDF8';
          ctx.shadowBlur = 14;
        }
        drawRoundedRect(ctx, bx, by, tw, bh, 19);
        ctx.fillStyle = c.bgColor;
        ctx.fill();
        ctx.strokeStyle = c.borderColor;
        ctx.lineWidth = c.isVip ? 2.2 : 1.7;
        ctx.stroke();

        ctx.shadowBlur = 0;
        ctx.fillStyle = c.color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(c.text, bx + 14, by + bh / 2 + 0.5, tw - 28);
        ctx.restore();
      }

      // =========================================================================
      // TOP BAR (De-cluttered for phone): Bold 18.5px TA Pattern Radar Badge (clears x=316 guide HUD!)
      // =========================================================================
      const radarX = 36;
      const radarY = 5;
      const radarH = 46;

      if (pattern) {
        const isOutcomeSuccess = pattern.outcome === 'SUCCESS';
        const isOutcomeFailed = pattern.outcome === 'FAILED';
        const isPulsing =
          pattern.signalJustTriggered ||
          isOutcomeSuccess ||
          isOutcomeFailed ||
          now < patternPulseUntilRef.current;
        const pulseGlow = isPulsing ? 0.55 + 0.45 * Math.sin(now / 120) : 0;
        const radarText = `📐 ${pattern.name}`;
        const chip = getTrendChipStyle(pattern, isChroma);

        ctx.font = '900 18.5px "PingFang SC", sans-serif';
        const mainTextW = textMeasurer.measure(ctx, radarText);
        ctx.font = '900 15px "PingFang SC", sans-serif';
        const chipW = textMeasurer.measure(ctx, chip.label) + 18;
        const maxRadarW = Math.min(272, Math.max(220, width - radarX - 32));
        const totalRadarW = Math.min(maxRadarW, mainTextW + chipW + 34);

        ctx.save();
        if (patternAppear.active && patternAppear.badgeScale !== 1) {
          const anchorX = radarX + totalRadarW * 0.5;
          const anchorY = radarY + radarH * 0.5;
          ctx.translate(anchorX, anchorY);
          ctx.scale(patternAppear.badgeScale, patternAppear.badgeScale);
          ctx.translate(-anchorX, -anchorY);
        }
        if (isPulsing && !isChroma) {
          ctx.shadowColor = isOutcomeSuccess
            ? '#FFD166'
            : isOutcomeFailed
              ? '#E11D48'
              : pattern.category === 'BULLISH'
                ? '#FF3B4E'
                : pattern.category === 'BEARISH'
                  ? bearMainHex
                  : '#FFD166';
          ctx.shadowBlur = 14 + pulseGlow * 14;
        }

        drawRoundedRect(ctx, radarX, radarY, totalRadarW, radarH, 10);
        ctx.fillStyle = isOutcomeSuccess
          ? isChroma
            ? '#2d1a04'
            : 'rgba(66, 32, 6, 0.96)'
          : isOutcomeFailed
            ? isChroma
              ? '#24091e'
              : 'rgba(46, 10, 38, 0.96)'
            : isPulsing
              ? 'rgba(42, 24, 62, 0.96)'
              : 'rgba(15, 23, 42, 0.92)';
        ctx.fill();
        ctx.strokeStyle = isOutcomeSuccess
          ? '#FFD166'
          : isOutcomeFailed
            ? '#E879F9'
            : isPulsing
              ? '#FFD166'
              : pattern.category === 'BULLISH'
                ? 'rgba(255, 59, 78, 0.72)'
                : pattern.category === 'BEARISH'
                  ? `rgba(${bearRgb}, 0.72)`
                  : 'rgba(255, 209, 102, 0.65)';
        ctx.lineWidth = isPulsing ? 2.2 : 1.4;
        ctx.stroke();

        // Pattern Progress Underline Bar inside radar pill
        const progRatio = isOutcomeSuccess ? 1 : Math.max(0.06, Math.min(1, pattern.progress ?? 0));
        ctx.save();
        drawRoundedRect(ctx, radarX + 1, radarY + 1, totalRadarW - 2, radarH - 2, 9);
        ctx.clip();
        ctx.fillStyle = isOutcomeSuccess
          ? '#FFD166'
          : isOutcomeFailed
            ? '#E11D48'
            : pattern.category === 'BULLISH'
              ? '#FF3B4E'
              : pattern.category === 'BEARISH'
                ? bearMainHex
                : '#FFD166';
        ctx.fillRect(radarX + 1, radarY + radarH - 4, (totalRadarW - 2) * progRatio, 3);
        ctx.restore();

        // Bold 18.5px Radar Main Label
        ctx.shadowBlur = 0;
        ctx.font = '900 18.5px "PingFang SC", sans-serif';
        ctx.fillStyle = isPulsing ? '#FEF08A' : '#F8FAFC';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const availTextW = Math.max(96, totalRadarW - chipW - 26);
        ctx.fillText(radarText, radarX + 12, radarY + radarH / 2 - 1, availTextW);

        // Crisp 15px Trend Chip Pill on right end of radar badge
        const chipX = radarX + totalRadarW - chipW - 7;
        const chipY = radarY + 8;
        drawRoundedRect(ctx, chipX, chipY, chipW, 28, 7);
        ctx.fillStyle = chip.bg;
        ctx.fill();
        ctx.strokeStyle = chip.border;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.font = '900 15px "PingFang SC", sans-serif';
        ctx.fillStyle = chip.text;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(chip.label, chipX + chipW / 2, chipY + 14.5);

        // Sweeping diagonal sheen across the radar badge when a new potential structure locks on
        if (patternAppear.active && patternAppear.scanXRatio < 0.99 && !isChroma) {
          ctx.save();
          drawRoundedRect(ctx, radarX + 1, radarY + 1, totalRadarW - 2, radarH - 2, 9);
          ctx.clip();
          const sheenX = radarX - 36 + (totalRadarW + 72) * patternAppear.scanXRatio;
          const sheenGrad = ctx.createLinearGradient(sheenX - 24, radarY, sheenX + 24, radarY + radarH);
          sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
          sheenGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.42)');
          sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.fillStyle = sheenGrad;
          ctx.fillRect(sheenX - 24, radarY, 48, radarH);
          ctx.restore();
        }
        ctx.restore();
      }

      // Lower Energy-Bar Sub-Panel Crisp 17.5px Header Strip: 能量柱 · 红 XX% / 绿 XX% + — 均值 + Live Regime Diagnosis Pill
      const candleDurationMs = Math.max(1, TIMING.CANDLE_TICKS * TIMING.TICK_MS);
      const activeBarElapsedFrac = Math.max(
        0,
        Math.min(1, (snap.serverTime - snap.activeCandle.timestamp) / candleDurationMs)
      );
      const volRegime = diagnoseVolumePriceRegime(visible, activeBarElapsedFrac);
      if (!lastVolRegimeRef.current.seeded) {
        // Seed silently on initial F5 mount / round reset so stale regimes never false-fire audio
        lastVolRegimeRef.current = { seeded: true, kind: volRegime.kind };
      } else if (volRegime.kind !== lastVolRegimeRef.current.kind) {
        lastVolRegimeRef.current.kind = volRegime.kind;
        if (
          !snap.paused &&
          (volRegime.kind === 'EXPAND_UP' ||
            volRegime.kind === 'EXPAND_DOWN' ||
            volRegime.kind === 'DRY_UP')
        ) {
          onVfxEventRef.current?.({
            kind: 'VOLUME_SIGNAL',
            signalKind: volRegime.kind,
          });
        }
      }
      const buyPct =
        volRegime.evalTotalVolume > 0
          ? volRegime.buyPct
          : Math.max(
              0,
              Math.min(100, Math.round(orderFlow?.buyRatioPct ?? snap.sentiment.bullPowerPct ?? 50))
            );
      const sellPct = Math.max(0, 100 - buyPct);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = '900 17.5px "PingFang SC", sans-serif';
      ctx.fillStyle = '#E2E8F0';
      let headerX = Math.max(padLeft + 8, 22);
      ctx.fillText('能量柱 ·', headerX, headerMidY);
      headerX += Math.ceil(textMeasurer.measure(ctx, '能量柱 ·')) + 8;

      ctx.font = '900 17.5px "Inter", "PingFang SC", monospace';
      const buyLabel = `红 ${buyPct}%`;
      ctx.fillStyle = '#FF7584';
      ctx.fillText(buyLabel, headerX, headerMidY);
      headerX += Math.ceil(textMeasurer.measure(ctx, buyLabel)) + 6;

      ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
      ctx.fillText('/', headerX, headerMidY);
      headerX += Math.ceil(textMeasurer.measure(ctx, '/')) + 6;

      const sellLabel = `绿 ${sellPct}%`;
      ctx.fillStyle = bearBrightHex;
      ctx.fillText(sellLabel, headerX, headerMidY);
      headerX += Math.ceil(textMeasurer.measure(ctx, sellLabel)) + 12;

      // Crisp gold dash legend for 10-bar moving baseline (均值)
      ctx.save();
      ctx.strokeStyle = '#FFD166';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(headerX, headerMidY);
      ctx.lineTo(headerX + 14, headerMidY);
      ctx.stroke();
      ctx.restore();
      headerX += 19;

      ctx.font = '900 16px "PingFang SC", sans-serif';
      ctx.fillStyle = '#FFD166';
      ctx.fillText('均值', headerX, headerMidY);
      const leftHeaderEndX = headerX + Math.ceil(textMeasurer.measure(ctx, '均值')) + 10;

      // Right-Edge Bold 17.5px Live Energy-Flow Diagnosis Pill (e.g. 🔥 爆量上冲 2.1倍 / ✨ 轻推上冲 0.4倍)
      const regimePalette: Record<
        VolumePriceRegimeTone,
        { bg: string; border: string; text: string }
      > = {
        bull: {
          bg: isChroma ? 'rgba(127, 29, 29, 0.95)' : 'rgba(255, 59, 78, 0.26)',
          border: '#FF5C6C',
          text: '#FFE4E6',
        },
        warn: {
          bg: isChroma ? 'rgba(120, 53, 15, 0.95)' : 'rgba(245, 158, 11, 0.24)',
          border: '#FBBF24',
          text: '#FEF08A',
        },
        bear: {
          bg: isChroma ? 'rgba(8, 51, 68, 0.95)' : `rgba(${bearRgb}, 0.24)`,
          border: bearBrightHex,
          text: isChroma ? '#A5F3FC' : '#A7F3D0',
        },
        cool: {
          bg: isChroma ? 'rgba(12, 74, 110, 0.95)' : 'rgba(56, 189, 248, 0.22)',
          border: '#38BDF8',
          text: '#BAE6FD',
        },
        gold: {
          bg: isChroma ? 'rgba(113, 63, 18, 0.95)' : 'rgba(255, 209, 102, 0.24)',
          border: '#FFD166',
          text: '#FEF08A',
        },
        neutral: {
          bg: isChroma ? 'rgba(30, 41, 59, 0.95)' : 'rgba(148, 163, 184, 0.18)',
          border: 'rgba(148, 163, 184, 0.55)',
          text: '#E2E8F0',
        },
      };
      const rStyle = regimePalette[volRegime.tone];
      ctx.font = '900 17.5px "Inter", "PingFang SC", sans-serif';
      const diagText = volRegime.pillText;
      const diagW = Math.ceil(textMeasurer.measure(ctx, diagText)) + 22;
      const diagH = 26;
      const diagX = width - diagW - 20;
      const diagY = headerMidY - diagH / 2;
      if (diagX > leftHeaderEndX) {
        drawRoundedRect(ctx, diagX, diagY, diagW, diagH, 7);
        ctx.fillStyle = rStyle.bg;
        ctx.fill();
        ctx.strokeStyle = rStyle.border;
        ctx.lineWidth = 1.25;
        ctx.stroke();

        ctx.fillStyle = rStyle.text;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(diagText, diagX + diagW / 2, headerMidY + 0.5);
      }

      // Impact Flash Overlay (dt-normalized decay)
      if (flashRef.current.alpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = flashRef.current.alpha;
        ctx.fillStyle = flashRef.current.color;
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
        flashRef.current.alpha *= Math.pow(0.89, frameScale);
      }

      // Electric Ceiling / Floor Inner Border Pulse
      if (snap.limitStatus.state === 'LIMIT_UP') {
        const edgeAlpha = 0.55 + 0.45 * Math.sin(now / 150);
        ctx.save();
        ctx.strokeStyle = `rgba(255, 209, 102, ${edgeAlpha})`;
        ctx.lineWidth = 3;
        if (!isChroma) {
          ctx.shadowColor = '#FF3B4E';
          ctx.shadowBlur = 22;
        }
        ctx.strokeRect(1.5, 1.5, width - 3, height - 3);
        ctx.restore();
      } else if (snap.limitStatus.state === 'LIMIT_DOWN') {
        const edgeAlpha = 0.55 + 0.45 * Math.sin(now / 170);
        ctx.save();
        ctx.strokeStyle = `rgba(56, 189, 248, ${edgeAlpha})`;
        ctx.lineWidth = 3;
        if (!isChroma) {
          ctx.shadowColor = bearMainHex;
          ctx.shadowBlur = 22;
        }
        ctx.strokeRect(1.5, 1.5, width - 3, height - 3);
        ctx.restore();
      }

      // Midgame Calm Pause Frost Overlay
      if (snap.frozenUntil && snap.frozenUntil > snap.serverTime) {
        const rem = Math.max(1, Math.ceil((snap.frozenUntil - snap.serverTime) / 1000));
        ctx.save();
        ctx.fillStyle = 'rgba(14, 165, 233, 0.16)';
        ctx.fillRect(0, 0, width, height);
        drawRoundedRect(ctx, width / 2 - 156, height / 2 - 32, 312, 64, 14);
        ctx.fillStyle = 'rgba(8, 12, 24, 0.92)';
        ctx.fill();
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = '#E0F2FE';
        ctx.font = '900 20px "PingFang SC", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`❄️ 中场冷静蓄力 ${rem}s`, width / 2, height / 2 + 1);
        ctx.restore();
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      syncDprRef.current = null;
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      glowAtlas.dispose();
      textMeasurer.dispose();
    };
  }, [obs, bg]);

  const wrapperBorderCls =
    bg === 'chroma'
      ? 'border-[1.5px] border-[#334155]'
      : bg === 'transparent'
        ? 'border border-white/22'
        : 'border border-slate-700/50';

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full overflow-hidden rounded-xl ${wrapperBorderCls} ${className}`}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
