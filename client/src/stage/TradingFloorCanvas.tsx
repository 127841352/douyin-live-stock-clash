import { useEffect, useRef } from 'react';
import {
  ECONOMY,
  containsForbiddenStageText,
  sanitizeChatText,
  type GameStateSnapshot,
  type PositionSide,
  type StageBgMode,
  type StageEffectEvent,
  type TraderState,
  type TraderZone,
} from '@livestock/shared';
import type { StageEffectListener } from '../net/useStageSocket';
import { IDLE_FEVER_PULSE, type FeverPulseState } from './audioEngine';
import {
  CachedTextMeasurer,
  GlowSpriteAtlas,
  computeAdaptiveCanvasDpr,
  isDocumentHidden,
} from './canvasPerfKit';
import { formatCompactScore, truncateName } from './formatters';

export interface TradingFloorCanvasProps {
  snapshot: GameStateSnapshot;
  obs: boolean;
  bg: StageBgMode;
  stageScale?: number;
  studioPreview?: boolean;
  hd?: 1 | 2;
  subscribeEffects: (listener: StageEffectListener) => () => void;
  onFloorVfxEvent?: (ev: { kind: 'CAMP_CHEER'; side: 'LONG' | 'SHORT' }) => void;
  getFeverPulse?: () => FeverPulseState;
  className?: string;
}

interface ActorRuntime {
  userId: string;
  isBot: boolean;
  x: number;
  y: number;
  tx: number;
  ty: number;
  zone: TraderZone;
  hopPhase: number;
  jumpBoost: number;
  zoneDashUntil: number;
  parachuteUntil: number;
  parachuteGold: boolean;
  rocketStartAt: number;
  rocketDuration: number;
  rocketFromX: number;
  rocketFromY: number;
  lastActionSeenAt: number;
  bubbleText?: string;
  bubbleUntil: number;
  bubbleColor: string;
  bubbleSpotlight?: boolean;
  highlightUntil: number;
  cheerStartAt: number;
  cheerUntil: number;
  shiverUntil: number;
}

interface OrderBeam {
  x: number;
  y: number;
  color: string;
  bright: string;
  createdAt: number;
  durationMs: number;
  width: number;
}

interface FloatingPopup {
  id?: string;
  x: number;
  y: number;
  zone?: TraderZone;
  text: string;
  color: string;
  large?: boolean;
  createdAt: number;
  durationMs: number;
}

interface ShockwaveRing {
  x: number;
  y: number;
  color: string;
  maxRadius: number;
  createdAt: number;
  durationMs: number;
}

interface SpectacleSweep {
  kind: 'SPORTS_CAR' | 'TIDAL_WAVE' | 'BULL_CHARGE' | 'LASER' | 'LIGHTNING';
  color: string;
  label?: string;
  createdAt: number;
  durationMs: number;
  seed: number;
}

interface CampLightSweep {
  camp: 'BULL' | 'BEAR' | 'BOTH';
  color: string;
  accent: string;
  createdAt: number;
  durationMs: number;
  seed: number;
  intensity: number;
}

export interface CampVfxActivation {
  bullFeverActive: boolean;
  bearFeverActive: boolean;
  bullLedActive: boolean;
  bearLedActive: boolean;
  bullRingActive: boolean;
  bearRingActive: boolean;
  bullSpeedMult: number;
  bearSpeedMult: number;
}

type ParticleKind = 'confetti' | 'spark' | 'meteor' | 'ember';

interface PooledParticle {
  active: boolean;
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  size: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
  rot: number;
  vRot: number;
}

export interface AvatarCacheEntry {
  status: 'loading' | 'loaded' | 'error';
  img: HTMLImageElement;
  failedAt?: number;
}

const MAX_PARTICLES = 360;
export const AVATAR_CACHE_LIMIT = 320;
export const AVATAR_ERROR_RETRY_TTL_MS = 60_000;
export const CAMP_AVATAR_CAP = 24;
export const CASH_AVATAR_CAP = 12;
export const ROOFTOP_AVATAR_CAP = 4;
export const RECENT_ACTION_WINDOW_MS = 8_000;
export const MAX_FLOOR_RINGS = 24;
export const MAX_FLOOR_SWEEPS = 6;
export const MAX_CAMP_SWEEPS = 8;
export const MAX_FLOOR_BEAMS = 48;
export const CAMP_AMBIENT_PARTICLE_COUNT = 18;
export const CAMP_LED_COUNT = 28;
export const ACTOR_BASE_LERP = 0.12;
export const ACTOR_REAL_VIEWER_ZONE_DASH_LERP = 0.25;
export const ACTOR_ZONE_DASH_DURATION_MS = 650;
const MAX_SIMULTANEOUS_POPUPS = 4;
/** Bold phone-readable camp header strip height (z.y + 4 .. z.y + 52) */
const ZONE_HEADER_H = 48;
const ZONE_HEADER_CENTER_OFFSET = 4 + ZONE_HEADER_H / 2;
const ZONE_BODY_TOP_OFFSET = 4 + ZONE_HEADER_H + 2;
/** Full-width 9:16 TradingFloorCanvas (0px dead right gutter — all 4 zones span full stage width) */
const VERTICAL_RIGHT_GUTTER = 0;

const FOLLOW_PROMPT_BUBBLE = '👆 点关注领 1,000 分上场！';

export function computeActorMoveLerp(params: {
  isBot: boolean;
  isParachute: boolean;
  zoneDashUntil: number;
  now: number;
}): { lerpX: number; lerpY: number; isZoneDash: boolean } {
  const { isBot, isParachute, zoneDashUntil, now } = params;
  if (isParachute) {
    return { lerpX: 0.085, lerpY: 0.07, isZoneDash: false };
  }
  const isZoneDash = !isBot && now < zoneDashUntil;
  if (isZoneDash) {
    return {
      lerpX: ACTOR_REAL_VIEWER_ZONE_DASH_LERP,
      lerpY: ACTOR_REAL_VIEWER_ZONE_DASH_LERP,
      isZoneDash: true,
    };
  }
  return {
    lerpX: ACTOR_BASE_LERP,
    lerpY: ACTOR_BASE_LERP,
    isZoneDash: false,
  };
}

export function computeActorBgmDanceMotion(params: {
  zone: TraderZone;
  isMountain: boolean;
  isRocket: boolean;
  isParachute: boolean;
  fever: FeverPulseState;
  now: number;
  hopPhase: number;
}): { bgmHop: number; bgmGrooveSway: number; bgmGrooveDx: number } {
  const { zone, isMountain, isRocket, isParachute, fever, now, hopPhase } = params;
  const isActiveCamp = zone === 'BULL' || zone === 'BEAR';
  if (
    !isActiveCamp ||
    isMountain ||
    isRocket ||
    isParachute ||
    !fever.active ||
    fever.beat <= 0.08 ||
    fever.intensity <= 0
  ) {
    return { bgmHop: 0, bgmGrooveSway: 0, bgmGrooveDx: 0 };
  }
  const bgmHop = fever.beat * 7.5 * fever.intensity;
  const bgmGrooveSway = Math.sin(now / 150 + hopPhase) * fever.beat * 0.14 * fever.intensity;
  const bgmGrooveDx = Math.cos(now / 150 + hopPhase) * fever.beat * 2.2 * fever.intensity;
  return { bgmHop, bgmGrooveSway, bgmGrooveDx };
}

export function resolveCampVfxActivation(params: {
  buyRatio: number;
  limitState: GameStateSnapshot['limitStatus']['state'];
  fever: FeverPulseState;
  hasBullSweep: boolean;
  hasBearSweep: boolean;
}): CampVfxActivation {
  const { buyRatio, limitState, fever, hasBullSweep, hasBearSweep } = params;
  const feverOn = fever.active && fever.intensity > 0.05;
  const theme = fever.theme;

  const isBothFever = feverOn && (theme === 'CHAOS_STORM' || theme === 'RESCUE_AURA');
  const bullFeverActive =
    feverOn && (theme === 'BULL_FEVER' || theme === 'JACKPOT_GOLD' || isBothFever);
  const bearFeverActive =
    feverOn && (theme === 'BEAR_ALARM' || theme === 'FREEZE_ICE' || isBothFever);

  const isLimitUp = limitState === 'LIMIT_UP';
  const isLimitDown = limitState === 'LIMIT_DOWN';

  const bullRingActive = bullFeverActive || isLimitUp;
  const bearRingActive = bearFeverActive || isLimitDown;

  const bullLedActive =
    bullRingActive || hasBullSweep || (feverOn && theme === 'NONE' && buyRatio >= 52);
  const bearLedActive =
    bearRingActive || hasBearSweep || (feverOn && theme === 'NONE' && buyRatio <= 48);

  const bullSpeedMult =
    (buyRatio > 55 ? 1.45 : 1.0) *
    (bullFeverActive || isLimitUp ? 1.38 + fever.beat * 0.42 : 1.0);
  const bearSpeedMult =
    (buyRatio < 45 ? 1.45 : 1.0) *
    (bearFeverActive || isLimitDown ? 1.38 + fever.beat * 0.42 : 1.0);

  return {
    bullFeverActive,
    bearFeverActive,
    bullLedActive,
    bearLedActive,
    bullRingActive,
    bearRingActive,
    bullSpeedMult,
    bearSpeedMult,
  };
}

export function pushBounded<T>(list: T[], item: T, maxCap: number): void {
  list.push(item);
  if (list.length > maxCap) {
    list.splice(0, list.length - maxCap);
  }
}

export function isQueryBubble(text: string | undefined): boolean {
  return Boolean(text && text.trimStart().startsWith('📊'));
}

export function buildFloorRoundKey(
  snap: Pick<GameStateSnapshot, 'roundId' | 'roundStartedAt' | 'stock' | 'candles'>
): string {
  const epoch = snap.roundStartedAt ?? snap.candles[0]?.timestamp ?? 0;
  return `${snap.roundId}:${snap.stock.code}:${epoch}`;
}

export function getOrLoadCachedAvatar(
  cache: Map<string, AvatarCacheEntry>,
  url: string | undefined,
  now: number,
  options?: {
    limit?: number;
    errorRetryTtlMs?: number;
    createImage?: () => HTMLImageElement;
    nowProvider?: () => number;
  }
): HTMLImageElement | null {
  if (!url) return null;
  const limit = options?.limit ?? AVATAR_CACHE_LIMIT;
  const retryTtl = options?.errorRetryTtlMs ?? AVATAR_ERROR_RETRY_TTL_MS;
  const nowFn = options?.nowProvider ?? (() => Date.now());
  const existing = cache.get(url);

  if (existing) {
    if (
      existing.status === 'error' &&
      existing.failedAt !== undefined &&
      now - existing.failedAt >= retryTtl
    ) {
      // Transient CDN error TTL expired — evict and retry load
      cache.delete(url);
    } else {
      // True LRU touch: move entry to most-recently-used tail
      cache.delete(url);
      cache.set(url, existing);
      return existing.status === 'loaded' ? existing.img : null;
    }
  }

  while (cache.size >= limit) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
    else break;
  }

  const img = options?.createImage ? options.createImage() : new Image();
  // Never set img.crossOrigin = 'anonymous' — Douyin avatar CDN omits ACAO headers
  img.referrerPolicy = 'no-referrer';
  const entry: AvatarCacheEntry = { status: 'loading', img };
  cache.set(url, entry);
  img.onload = () => {
    if (img.naturalWidth > 0) {
      entry.status = 'loaded';
      entry.failedAt = undefined;
    } else {
      entry.status = 'error';
      entry.failedAt = nowFn();
    }
  };
  img.onerror = () => {
    entry.status = 'error';
    entry.failedAt = nowFn();
  };
  img.src = url;
  return null;
}

export type ScoreClassTier = 0 | 1 | 2 | 3 | 4;

export interface ScoreClassSpec {
  tier: ScoreClassTier;
  id: 'ROOKIE' | 'STANDARD' | 'ELITE' | 'ARENA_ACE' | 'SOVEREIGN';
  scale: number;
}

export const SCORE_CLASS_TIERS: readonly ScoreClassSpec[] = [
  { tier: 0, id: 'ROOKIE', scale: 0.9 },
  { tier: 1, id: 'STANDARD', scale: 1.03 },
  { tier: 2, id: 'ELITE', scale: 1.13 },
  { tier: 3, id: 'ARENA_ACE', scale: 1.22 },
  { tier: 4, id: 'SOVEREIGN', scale: 1.3 },
] as const;

export function resolveScoreClassTier(
  trader: Pick<TraderState, 'equity' | 'wealthTier'>,
  rankNum?: number
): ScoreClassSpec {
  const score = Number.isFinite(trader.equity) ? trader.equity : 0;
  if (
    score >= 3000 ||
    (rankNum !== undefined && rankNum <= 3) ||
    trader.wealthTier === 'STOCK_GOD'
  ) {
    return SCORE_CLASS_TIERS[4];
  }
  if (score >= 2200 || trader.wealthTier === 'LIMIT_ACE') {
    return SCORE_CLASS_TIERS[3];
  }
  if (score >= 1450 || trader.wealthTier === 'HOT_MONEY') {
    return SCORE_CLASS_TIERS[2];
  }
  if (score < 900) {
    return SCORE_CLASS_TIERS[0];
  }
  return SCORE_CLASS_TIERS[1];
}

export type CharacterArchetypeId =
  | 'SHADES'
  | 'HEADPHONES'
  | 'CAP'
  | 'CAT_EAR'
  | 'GLASSES'
  | 'HEADBAND';

export interface CharacterArchetypeDef {
  index: 0 | 1 | 2 | 3 | 4 | 5;
  id: CharacterArchetypeId;
  label: string;
}

export const CHARACTER_ARCHETYPES: readonly CharacterArchetypeDef[] = [
  { index: 0, id: 'SHADES', label: '墨镜侠' },
  { index: 1, id: 'HEADPHONES', label: '耳机客' },
  { index: 2, id: 'CAP', label: '棒球帽' },
  { index: 3, id: 'CAT_EAR', label: '猫耳帽' },
  { index: 4, id: 'GLASSES', label: '眼镜派' },
  { index: 5, id: 'HEADBAND', label: '头带侠' },
] as const;

export function resolveCharacterArchetype(colorSeed: number): CharacterArchetypeDef {
  const safe = Number.isFinite(colorSeed) ? Math.abs(Math.floor(colorSeed)) : 0;
  return CHARACTER_ARCHETYPES[safe % CHARACTER_ARCHETYPES.length];
}

export type GiftDonorTier = 'NONE' | 'SUPPORTER' | 'VIP_DONOR';

export type GiftDonorProbe = Pick<
  TraderState,
  'roundBonusCapital' | 'isMarketMaker' | 'hasGiftShield'
> & {
  giftBonusThisRound?: number;
  reviveCountThisRound?: number;
  tableBuyIn?: number;
};

function computeEffectiveGiftBonus(trader: GiftDonorProbe): number {
  if (
    typeof trader.giftBonusThisRound === 'number' &&
    Number.isFinite(trader.giftBonusThisRound)
  ) {
    return Math.max(0, trader.giftBonusThisRound);
  }
  const rawBonus = Number.isFinite(trader.roundBonusCapital ?? 0)
    ? Math.max(0, trader.roundBonusCapital ?? 0)
    : 0;
  // Fallback for partial probes omitting giftBonusThisRound:
  // - Every ROOFTOP bust resets roundBonusCapital = 0, so at most ONE 500 revive advance can ever sit in roundBonusCapital
  //   (reduced by any vault draw above initial 1,000 table cap).
  const reviveCount = Math.max(0, trader.reviveCountThisRound ?? 0);
  const practiceAdvance =
    reviveCount === 0 &&
    trader.tableBuyIn !== undefined &&
    trader.tableBuyIn < ECONOMY.REVIVE_SCORE
      ? Math.max(0, ECONOMY.REVIVE_SCORE - trader.tableBuyIn)
      : 0;
  const vaultDrawnAboveCap =
    trader.tableBuyIn !== undefined
      ? Math.max(0, trader.tableBuyIn - ECONOMY.TABLE_BUY_IN_CAP)
      : 0;
  const reviveAdvance =
    reviveCount > 0 ? Math.max(0, ECONOMY.REVIVE_SCORE - vaultDrawnAboveCap) : 0;
  return Math.max(0, rawBonus - practiceAdvance - reviveAdvance);
}

export function computeGiftDonorScore(trader: GiftDonorProbe): number {
  const bonus = computeEffectiveGiftBonus(trader);
  return bonus + (trader.isMarketMaker ? 2000 : 0) + (trader.hasGiftShield ? 400 : 0);
}

export function isGiftDonorTrader(trader: GiftDonorProbe): boolean {
  return computeGiftDonorScore(trader) > 0;
}

export function resolveGiftDonorTier(trader: GiftDonorProbe): GiftDonorTier {
  const score = computeGiftDonorScore(trader);
  if (score <= 0) return 'NONE';
  if (trader.isMarketMaker || computeEffectiveGiftBonus(trader) >= 550) {
    return 'VIP_DONOR';
  }
  return 'SUPPORTER';
}

export function isForegroundVipTrader(
  trader: Pick<
    TraderState,
    'equity' | 'wealthTier' | 'roundBonusCapital' | 'isMarketMaker' | 'hasGiftShield'
  > & {
    giftBonusThisRound?: number;
    reviveCountThisRound?: number;
    tableBuyIn?: number;
  },
  rankNum?: number
): boolean {
  return (
    isGiftDonorTrader(trader) ||
    (rankNum !== undefined && rankNum <= 3) ||
    trader.equity >= 2000 ||
    trader.wealthTier === 'STOCK_GOD'
  );
}

export function computeVipSortPriority(params: {
  trader: Pick<
    TraderState,
    | 'userId'
    | 'equity'
    | 'wealthTier'
    | 'roundBonusCapital'
    | 'isMarketMaker'
    | 'hasGiftShield'
    | 'isBot'
    | 'lastActionAt'
    | 'lastActionKind'
  > & {
    giftBonusThisRound?: number;
    reviveCountThisRound?: number;
    tableBuyIn?: number;
  };
  isTop3?: boolean;
  isHighlighted?: boolean;
  serverTime?: number;
}): number {
  const { trader, isTop3 = false, isHighlighted = false, serverTime = 0 } = params;
  const giftScore = computeGiftDonorScore(trader);
  const equityClamped = Math.min(
    9_999_999,
    Math.max(0, Math.round(Number.isFinite(trader.equity) ? trader.equity : 0))
  );
  const scoreTier = resolveScoreClassTier(trader, isTop3 ? 1 : undefined).tier;

  // Band 1: Top Gift Donors (always Row 0, sorted desc by giftScore then equity)
  if (giftScore > 0) {
    return (
      4_000_000_000_000 +
      Math.min(999_999, Math.round(giftScore)) * 1_000_000 +
      Math.min(499_999, equityClamped) * 2 +
      (!trader.isBot ? 1 : 0)
    );
  }

  // Band 2: Highest Score / Equity Leaders (Top-3 first, higher score class, !isBot before bots of equal tier, equity desc)
  if (isTop3 || scoreTier >= 2) {
    return (
      3_000_000_000_000 +
      (isTop3 ? 500_000_000_000 : 0) +
      scoreTier * 50_000_000_000 +
      (!trader.isBot ? 10_000_000_000 : 0) +
      equityClamped * 1_000
    );
  }

  // Band 3: Recently active real viewers (!isBot && acted within 8s or highlighted)
  const ageMs =
    serverTime > 0 && trader.lastActionAt > 0
      ? Math.max(0, serverTime - trader.lastActionAt)
      : RECENT_ACTION_WINDOW_MS;
  const isRecentRealViewer =
    !trader.isBot &&
    (isHighlighted ||
      (trader.lastActionKind !== 'ENTER' &&
        trader.lastActionAt > 0 &&
        ageMs < RECENT_ACTION_WINDOW_MS));
  if (isRecentRealViewer) {
    const recencyBonus = Math.min(
      999,
      Math.max(0, Math.round((RECENT_ACTION_WINDOW_MS - ageMs) / 10))
    );
    return (
      2_000_000_000_000 +
      scoreTier * 50_000_000_000 +
      equityClamped * 1_000 +
      recencyBonus
    );
  }

  // Band 4: Standard & lower-score traders (higher score tier -> !isBot -> equity desc)
  return (
    1_000_000_000_000 +
    scoreTier * 50_000_000_000 +
    (!trader.isBot ? 10_000_000_000 : 0) +
    equityClamped * 1_000
  );
}

export function computeBubblePriority(params: {
  text: string;
  bubbleSpotlight?: boolean;
  isBot: boolean;
  isMarketMaker: boolean;
  isGiftDonor?: boolean;
  remainingMs: number;
}): number {
  return (
    (isQueryBubble(params.text) ? 4000 : 0) +
    (params.bubbleSpotlight ? 3200 : 0) +
    (!params.isBot ? 2000 : 0) +
    (params.isGiftDonor ? 900 : 0) +
    (params.isMarketMaker ? 600 : 0) +
    params.remainingMs / 100
  );
}

export function selectZoneVisibleTraders(params: {
  zone: TraderZone;
  traders: readonly TraderState[];
  top3Ids: ReadonlySet<string>;
  highlightedIds: ReadonlySet<string>;
  serverTime: number;
  cap: number;
}): TraderState[] {
  const { zone, traders, top3Ids, highlightedIds, serverTime, cap } = params;
  if (traders.length === 0 || cap <= 0) return [];

  const isRecentActor = (t: TraderState): boolean => {
    if (highlightedIds.has(t.userId)) return true;
    if (t.lastActionKind === 'ENTER') return false;
    return t.lastActionAt > 0 && serverTime - t.lastActionAt < RECENT_ACTION_WINDOW_MS;
  };

  if (zone === 'BULL' || zone === 'BEAR') {
    const compareDisplayVip = (a: TraderState, b: TraderState): number => {
      const aPrio = computeVipSortPriority({
        trader: a,
        isTop3: top3Ids.has(a.userId),
        isHighlighted: highlightedIds.has(a.userId),
        serverTime,
      });
      const bPrio = computeVipSortPriority({
        trader: b,
        isTop3: top3Ids.has(b.userId),
        isHighlighted: highlightedIds.has(b.userId),
        serverTime,
      });
      if (aPrio !== bPrio) return bPrio - aPrio;
      if (a.lastActionAt !== b.lastActionAt) return b.lastActionAt - a.lastActionAt;
      if (a.colorSeed !== b.colorSeed) return a.colorSeed - b.colorSeed;
      return a.userId.localeCompare(b.userId);
    };

    // Cap-survival sort ensures gift donors, Top-3, and live real viewers survive surge crowds
    const compareCapSurvival = (a: TraderState, b: TraderState): number => {
      const aDonor = computeGiftDonorScore(a);
      const bDonor = computeGiftDonorScore(b);
      if (aDonor > 0 !== bDonor > 0) return bDonor > 0 ? 1 : -1;
      if (aDonor > 0 && bDonor > 0) {
        if (aDonor !== bDonor) return bDonor - aDonor;
        if (a.equity !== b.equity) return b.equity - a.equity;
      }

      const aTop3 = top3Ids.has(a.userId) ? 1 : 0;
      const bTop3 = top3Ids.has(b.userId) ? 1 : 0;
      if (aTop3 !== bTop3) return bTop3 - aTop3;

      const aRecentHuman = !a.isBot && isRecentActor(a) ? 1 : 0;
      const bRecentHuman = !b.isBot && isRecentActor(b) ? 1 : 0;
      if (aRecentHuman !== bRecentHuman) return bRecentHuman - aRecentHuman;

      if (a.isBot !== b.isBot) return a.isBot ? 1 : -1;

      return compareDisplayVip(a, b);
    };

    const selected = [...traders].sort(compareCapSurvival).slice(0, cap);
    // Index 0 = TOP-MOST ROW (Row 0, Front & Center) descending to lower-score bottom rows!
    return selected.sort(compareDisplayVip);
  }

  const comparePriority = (a: TraderState, b: TraderState): number => {
    if (zone === 'CASH') {
      // Real humans ALWAYS outrank bots (including bot market makers) in CASH
      if (a.isBot !== b.isBot) return a.isBot ? 1 : -1;
      const aRecent = isRecentActor(a) ? 1 : 0;
      const bRecent = isRecentActor(b) ? 1 : 0;
      if (aRecent !== bRecent) return bRecent - aRecent;
      const aTop3 = top3Ids.has(a.userId) ? 1 : 0;
      const bTop3 = top3Ids.has(b.userId) ? 1 : 0;
      if (aTop3 !== bTop3) return bTop3 - aTop3;
      if (a.lastActionAt !== b.lastActionAt) return b.lastActionAt - a.lastActionAt;
      if (a.isMarketMaker !== b.isMarketMaker) return a.isMarketMaker ? -1 : 1;
      return a.colorSeed - b.colorSeed;
    }

    if (a.isBot !== b.isBot) return a.isBot ? 1 : -1;
    if (a.isMarketMaker !== b.isMarketMaker) return a.isMarketMaker ? -1 : 1;
    if (a.lastActionAt !== b.lastActionAt) return b.lastActionAt - a.lastActionAt;
    return a.colorSeed - b.colorSeed;
  };

  const selected = [...traders].sort(comparePriority).slice(0, cap);

  if (zone === 'ROOFTOP') {
    return selected.sort((a, b) => {
      if (a.isBot !== b.isBot) return a.isBot ? 1 : -1;
      return a.colorSeed - b.colorSeed;
    });
  }

  // CASH spectator zone: keep active & Top-3 actors prominent
  const front: TraderState[] = [];
  const back: TraderState[] = [];
  for (const t of selected) {
    if (isRecentActor(t) || top3Ids.has(t.userId)) {
      front.push(t);
    } else {
      back.push(t);
    }
  }

  back.sort((a, b) => {
    if (a.isBot !== b.isBot) return a.isBot ? -1 : 1;
    if (a.isMarketMaker !== b.isMarketMaker) return a.isMarketMaker ? 1 : -1;
    return a.colorSeed - b.colorSeed;
  });

  front.sort((a, b) => comparePriority(b, a));

  return [...back, ...front];
}

const HAIR_PALETTE = [
  '#1E293B',
  '#3B2F2F',
  '#7C2D12',
  '#1D4ED8',
  '#6D28D9',
  '#0F766E',
  '#B45309',
  '#BE185D',
];

const SKIN_PALETTE = ['#FDE2C8', '#FAD6B8', '#F6C8A4', '#FFE5CE'];

function seededFrac(seed: number, salt: number): number {
  const x = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number
) {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const ang = (i * Math.PI) / 4 - Math.PI / 2;
    const px = cx + Math.cos(ang) * r;
    const py = cy + Math.sin(ang) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function mapCenterOutColumn(colInRow: number, itemsInRow: number): number {
  if (itemsInRow <= 1) return 0;
  const center = Math.floor((itemsInRow - 1) / 2);
  if (colInRow === 0) return center;
  const step = Math.ceil(colInRow / 2);
  const candidate = colInRow % 2 === 1 ? center + step : center - step;
  return Math.max(0, Math.min(itemsInRow - 1, candidate));
}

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

function safeBubbleText(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (!containsForbiddenStageText(trimmed)) {
    return Array.from(trimmed).slice(0, 22).join('');
  }
  const cleaned = sanitizeChatText(trimmed, 22);
  if (!cleaned || containsForbiddenStageText(cleaned)) return fallback;
  return cleaned;
}

function getZoneRects(width: number, height: number) {
  const rightGutter = VERTICAL_RIGHT_GUTTER;
  const usableW = Math.max(360, width - rightGutter);
  const pad = 10;
  const topY = 12;
  const clashGap = 10;
  const rightGap = 8;
  const vGap = 8;

  // Symmetric Left (🔥 买涨阵营(↑) ~34%) + Middle (⚡ 买跌阵营(↓) ~34%) side-by-side, Right (~32%) stacked 🛵 送外卖中 + 👀 围观
  const colsAvailW = Math.max(300, usableW - pad * 2 - clashGap - rightGap);
  const bullW = Math.floor(colsAvailW * 0.34);
  const bearW = bullW;
  const rightX = pad + bullW + clashGap + bearW + rightGap;
  const rightW = Math.max(130, usableW - rightX - pad);

  const fullH = Math.max(120, height - topY - pad);
  const mountainH = Math.max(138, Math.min(162, Math.round(height * 0.36)));
  const cashY = topY + mountainH + vGap;

  return {
    usableW,
    rightGutter,
    bull: { x: pad, y: topY, w: bullW, h: fullH },
    bear: { x: pad + bullW + clashGap, y: topY, w: bearW, h: fullH },
    rooftop: { x: rightX, y: topY, w: rightW, h: mountainH },
    cash: {
      x: rightX,
      y: cashY,
      w: rightW,
      h: Math.max(100, height - cashY - pad),
    },
  };
}

function getRectForZone(
  zones: ReturnType<typeof getZoneRects>,
  zone: TraderZone
): { x: number; y: number; w: number; h: number } {
  if (zone === 'BULL') return zones.bull;
  if (zone === 'BEAR') return zones.bear;
  if (zone === 'ROOFTOP') return zones.rooftop;
  return zones.cash;
}

function getZoneForPoint(
  zones: ReturnType<typeof getZoneRects>,
  x: number,
  y: number
): TraderZone {
  if (x <= zones.bull.x + zones.bull.w + 5) return 'BULL';
  if (x <= zones.bear.x + zones.bear.w + 4) return 'BEAR';
  if (y <= zones.rooftop.y + zones.rooftop.h + 4) return 'ROOFTOP';
  return 'CASH';
}

function computeZoneGridMetrics(
  zone: TraderZone,
  totalInZone: number,
  rect: { x: number; y: number; w: number; h: number },
  hasOverflow = false
): {
  topPad: number;
  bottomPad: number;
  sidePad: number;
  innerW: number;
  innerH: number;
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
} {
  const topPad = zone === 'ROOFTOP' ? 80 : zone === 'CASH' ? 78 : 96;
  const bottomPad =
    zone === 'ROOFTOP'
      ? hasOverflow
        ? 50
        : 26
      : zone === 'CASH'
        ? 56
        : hasOverflow
          ? 54
          : 36;
  const sidePad = zone === 'ROOFTOP' ? 20 : zone === 'CASH' ? 22 : 24;
  const innerW = Math.max(36, rect.w - sidePad * 2);
  const innerH = Math.max(24, rect.h - topPad - bottomPad);

  const n = Math.max(1, totalInZone);
  const aspect = innerW / Math.max(1, innerH);
  const cols =
    zone === 'ROOFTOP'
      ? Math.max(1, Math.min(4, n))
      : zone === 'CASH'
        ? n <= 3
          ? n
          : n <= 6
            ? Math.ceil(n / 2)
            : 4
        : Math.max(2, Math.min(6, Math.ceil(Math.sqrt(n * aspect * 1.15))));
  const rows = Math.max(1, Math.ceil(n / cols));
  const cellW = innerW / Math.max(1, Math.min(cols, n));
  const cellH = innerH / Math.max(1, rows);

  return { topPad, bottomPad, sidePad, innerW, innerH, cols, rows, cellW, cellH };
}

/**
 * Deterministic staggered honeycomb grid layout inside each zone so 60–120 avatars
 * distribute evenly with zero header overlap or unreadable blob clumping.
 */
function computeStaggeredGridSlot(
  zone: TraderZone,
  slotIndex: number,
  totalInZone: number,
  colorSeed: number,
  width: number,
  height: number,
  hasOverflow = false
): { x: number; y: number } {
  const zones = getZoneRects(width, height);
  const rect = getRectForZone(zones, zone);
  const { topPad, bottomPad, sidePad, innerW, innerH, cols, rows, cellH } =
    computeZoneGridMetrics(zone, totalInZone, rect, hasOverflow);

  const n = Math.max(1, totalInZone);
  const row = Math.floor(slotIndex / cols);
  const rawCol = slotIndex % cols;
  const itemsInThisRow = row === rows - 1 ? n - row * cols : cols;
  const isCampZone = zone === 'BULL' || zone === 'BEAR';
  // For BULL & BEAR, place Index 0 FRONT & CENTER in Row 0 and fan outward symmetrically
  const col = isCampZone ? mapCenterOutColumn(rawCol, itemsInThisRow) : rawCol;
  const rowCellW = innerW / Math.max(1, itemsInThisRow);

  const staggerMag =
    rows > 1 && !(isCampZone && row === 0)
      ? Math.min(zone === 'CASH' ? 10 : 12, rowCellW * 0.18)
      : 0;
  const stagger = staggerMag > 0 ? (row % 2 === 1 ? staggerMag * 0.5 : -staggerMag * 0.5) : 0;
  const jxScale = isCampZone && row === 0 ? 0.35 : 1;
  const jx =
    (seededFrac(colorSeed, 1.37) - 0.5) *
    Math.min(zone === 'ROOFTOP' ? 4 : zone === 'CASH' ? 6 : 9, rowCellW * 0.16) *
    jxScale;
  const jy =
    (seededFrac(colorSeed, 2.91) - 0.5) *
    Math.min(zone === 'ROOFTOP' ? 2 : zone === 'CASH' ? 4 : 7, cellH * 0.13);

  const rawX = rect.x + sidePad + (col + 0.5) * rowCellW + stagger + jx;

  let rawY: number;
  if (isCampZone) {
    // Generous top-row VIP balcony clearance right below camp header strip so Row 0 VIPs are NEVER crowded!
    const y0 = rect.y + topPad + Math.min(14, innerH * 0.08);
    if (rows <= 1) {
      rawY = rect.y + topPad + Math.min(34, innerH * 0.24) + jy * 0.3;
    } else if (row === 0) {
      rawY = y0 + jy * 0.25;
    } else {
      const yLast = Math.max(
        y0 + 28,
        rect.y + rect.h - bottomPad - Math.min(12, innerH * 0.06)
      );
      const span = yLast - y0;
      const firstGapWeight = rows === 2 ? 0.56 : 1.18 / (rows - 1 + 0.18);
      const y1 = y0 + span * firstGapWeight;
      if (rows === 2) {
        rawY = y1 + jy;
      } else {
        const restT = (row - 1) / (rows - 2);
        rawY = y1 + restT * (yLast - y1) + jy;
      }
    }
  } else {
    rawY = rect.y + topPad + (row + 0.5) * cellH + jy;
  }

  return {
    x: Math.max(rect.x + 22, Math.min(rect.x + rect.w - 22, rawX)),
    y: Math.max(rect.y + topPad, Math.min(rect.y + rect.h - bottomPad, rawY)),
  };
}

export function normalizeBubbleKey(text: string): string {
  if (isQueryBubble(text)) {
    return text.trim();
  }
  return text.replace(/[\d.,+%]+/g, '#').trim();
}

export function TradingFloorCanvas({
  snapshot,
  obs,
  bg,
  stageScale,
  studioPreview = false,
  hd,
  subscribeEffects,
  onFloorVfxEvent,
  getFeverPulse,
  className = '',
}: TradingFloorCanvasProps) {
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

  const onFloorVfxEventRef = useRef(onFloorVfxEvent);
  onFloorVfxEventRef.current = onFloorVfxEvent;

  const getFeverPulseRef = useRef<(() => FeverPulseState) | undefined>(getFeverPulse);
  getFeverPulseRef.current = getFeverPulse;

  const sizeRef = useRef<{ w: number; h: number }>({ w: 1020, h: 520 });
  const actorsRef = useRef<Map<string, ActorRuntime>>(new Map());
  const visibleBullIdsRef = useRef<Set<string>>(new Set());
  const bullOverflowCountRef = useRef<number>(0);
  const visibleBearIdsRef = useRef<Set<string>>(new Set());
  const bearOverflowCountRef = useRef<number>(0);
  const visibleCashIdsRef = useRef<Set<string>>(new Set());
  const cashOverflowCountRef = useRef<number>(0);
  const visibleRooftopIdsRef = useRef<Set<string>>(new Set());
  const rooftopOverflowCountRef = useRef<number>(0);
  const lastSyncedSnapRef = useRef<GameStateSnapshot | null>(null);
  const lastSyncedSizeRef = useRef<string>('');
  const zoneCountsRef = useRef<Record<TraderZone, number>>({
    BULL: 0,
    BEAR: 0,
    CASH: 0,
    ROOFTOP: 0,
  });
  const avatarCacheRef = useRef<Map<string, AvatarCacheEntry>>(new Map());
  const beamsRef = useRef<OrderBeam[]>([]);
  const popupsRef = useRef<FloatingPopup[]>([]);
  const ringsRef = useRef<ShockwaveRing[]>([]);
  const sweepsRef = useRef<SpectacleSweep[]>([]);
  const campSweepsRef = useRef<CampLightSweep[]>([]);
  const clashBurstRef = useRef<{ at: number; durationMs: number; strength: number }>({
    at: -10_000,
    durationMs: 1,
    strength: 0,
  });
  const particleCursorRef = useRef<number>(0);

  // Coalescing trackers for mass mountain cooldowns, mass revives & mass follow bursts (zero popup pile-up!)
  const massCooldownRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });
  const massReviveRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });
  const massFollowRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });

  // Camp cheer wave tracker: fires synchronized camp wave whenever price jumps >= 0.35%
  const waveStateRef = useRef<{ roundKey: string; refPrice: number | null; lastWaveAt: number }>({
    roundKey: '',
    refPrice: null,
    lastWaveAt: 0,
  });

  // Pre-allocated object pool for zero-GC 8-hour stability
  const particlesRef = useRef<PooledParticle[] | null>(null);
  if (!particlesRef.current) {
    const pool: PooledParticle[] = [];
    for (let i = 0; i < MAX_PARTICLES; i++) {
      pool.push({
        active: false,
        kind: 'spark',
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        gravity: 0.1,
        size: 3,
        color: '#FFD166',
        alpha: 1,
        life: 0,
        maxLife: 1,
        rot: 0,
        vRot: 0,
      });
    }
    particlesRef.current = pool;
  }

  const spawnParticle = (
    kind: ParticleKind,
    x: number,
    y: number,
    vx: number,
    vy: number,
    color: string,
    size: number,
    maxLife: number,
    gravity = 0.08
  ) => {
    const pool = particlesRef.current;
    if (!pool) return;
    const idx = particleCursorRef.current % MAX_PARTICLES;
    particleCursorRef.current = idx + 1;
    const p = pool[idx];
    p.active = true;
    p.kind = kind;
    p.x = x;
    p.y = y;
    p.vx = vx;
    p.vy = vy;
    p.gravity = gravity;
    p.size = size;
    p.color = color;
    p.alpha = 1;
    p.life = 0;
    p.maxLife = maxLife;
    p.rot = Math.random() * Math.PI * 2;
    p.vRot = (Math.random() - 0.5) * 0.25;
  };

  const spawnConfettiBurst = (x: number, y: number, count: number, palette?: string[]) => {
    const colors = palette ?? ['#FF3B4E', '#FFD166', '#38BDF8', '#FFFFFF', '#FF6B7B'];
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 2.0 + Math.random() * 6.5;
      spawnParticle(
        'confetti',
        x,
        y,
        Math.cos(angle) * speed,
        Math.sin(angle) * speed - 3.2,
        colors[i % colors.length],
        4.5 + Math.random() * 4,
        45 + Math.random() * 40,
        0.13
      );
    }
  };

  const spawnGoldenMeteors = (count: number) => {
    const { w, h } = sizeRef.current;
    const usableW = Math.max(360, w - VERTICAL_RIGHT_GUTTER);
    for (let i = 0; i < count; i++) {
      const sx = Math.random() * (usableW * 1.1);
      const sy = -15 - Math.random() * (h * 0.3);
      spawnParticle(
        'meteor',
        sx,
        sy,
        -5.5 - Math.random() * 4.5,
        4.5 + Math.random() * 3.8,
        i % 3 === 0 ? '#FFF3B0' : '#FFD166',
        3.2 + Math.random() * 3,
        65 + Math.random() * 35,
        0.02
      );
    }
  };

  const upsertPopup = (popup: FloatingPopup) => {
    const now = popup.createdAt;
    const list = popupsRef.current;
    // Prune expired popups first
    for (let i = list.length - 1; i >= 0; i--) {
      if (now - list[i].createdAt >= list[i].durationMs) {
        list.splice(i, 1);
      }
    }
    if (popup.id) {
      const idx = list.findIndex((p) => p.id === popup.id);
      if (idx !== -1) {
        list[idx] = popup;
        return;
      }
    }
    list.push(popup);
    while (list.length > MAX_SIMULTANEOUS_POPUPS) {
      const nonLargeIdx = list.findIndex((p) => !p.large && !p.id?.startsWith('MASS_'));
      list.splice(nonLargeIdx !== -1 ? nonLargeIdx : 0, 1);
    }
  };

  const pushRing = (ring: ShockwaveRing) => {
    pushBounded(ringsRef.current, ring, MAX_FLOOR_RINGS);
  };

  const pushSweep = (sweep: SpectacleSweep) => {
    pushBounded(sweepsRef.current, sweep, MAX_FLOOR_SWEEPS);
  };

  const pushCampSweep = (sweep: CampLightSweep) => {
    pushBounded(campSweepsRef.current, sweep, MAX_CAMP_SWEEPS);
  };

  const triggerClashBurst = (now: number, strength: number, durationMs = 780) => {
    const cur = clashBurstRef.current;
    const elapsed = now - cur.at;
    const rem = elapsed < cur.durationMs ? cur.strength * (1 - elapsed / cur.durationMs) : 0;
    cur.at = now;
    cur.durationMs = Math.max(durationMs, 360);
    cur.strength = Math.min(1, Math.max(rem, strength));
  };

  const spawnCampEventBurst = (
    camp: 'BULL' | 'BEAR',
    rect: { x: number; y: number; w: number; h: number },
    isChroma: boolean,
    count: number
  ) => {
    const isBull = camp === 'BULL';
    const cx = rect.x + rect.w * 0.5;
    const cy = rect.y + 42 + (rect.h - 48) * 0.5;
    for (let i = 0; i < count; i++) {
      const px = rect.x + 12 + Math.random() * Math.max(16, rect.w - 24);
      const py = rect.y + 44 + Math.random() * Math.max(16, rect.h - 56);
      const dirX = (px - cx) * 0.018 + (Math.random() - 0.5) * 2.2;
      const dirY = isBull
        ? -(2.2 + Math.random() * 3.4)
        : 2.0 + Math.random() * 3.2;
      const col = isBull
        ? i % 3 === 0
          ? '#FFD166'
          : i % 2 === 0
            ? '#FF3B4E'
            : '#FF9F43'
        : isChroma
          ? i % 2 === 0
            ? '#22D3EE'
            : '#67E8F9'
          : i % 3 === 0
            ? '#38BDF8'
            : '#34F5AE';
      spawnParticle(
        isBull ? 'ember' : 'spark',
        px,
        py,
        dirX,
        dirY,
        col,
        2.4 + Math.random() * 2.1,
        26 + Math.random() * 22,
        isBull ? -0.025 : 0.045
      );
    }
    // Central energy flash ring inside the camp
    pushRing({
      x: cx,
      y: cy,
      color: isBull ? '#FFD166' : isChroma ? '#22D3EE' : '#34F5AE',
      maxRadius: Math.min(rect.w, rect.h) * 0.46,
      createdAt: performance.now(),
      durationMs: 620,
    });
  };

  const pushBeam = (beam: OrderBeam) => {
    pushBounded(beamsRef.current, beam, MAX_FLOOR_BEAMS);
  };

  const getCachedAvatar = (url?: string): HTMLImageElement | null =>
    getOrLoadCachedAvatar(avatarCacheRef.current, url, Date.now());

  // Subscribe to stage effects for dramatic floor spectacles
  useEffect(() => {
    return subscribeEffects((effect: StageEffectEvent) => {
      const now = performance.now();
      const { w, h } = sizeRef.current;
      const zones = getZoneRects(w, h);
      const actor = effect.userId ? actorsRef.current.get(effect.userId) : undefined;
      const ax = actor ? actor.x : zones.usableW * 0.5;
      const ay = actor ? actor.y : h * 0.55;

      switch (effect.type) {
        case 'TRADER_ENTER': {
          // If an unfollowed viewer tried to trade and triggered a spotlight prompt while follow-gate is enabled
          if (
            actor &&
            snapshotRef.current.requireFollowToTrade &&
            /点关注/.test(`${effect.title} ${effect.subtitle ?? ''}`)
          ) {
            actor.bubbleText = FOLLOW_PROMPT_BUBBLE;
            actor.bubbleUntil = now + 3800;
            actor.bubbleColor = '#FFD166';
            actor.bubbleSpotlight = true;
            actor.jumpBoost = 10;
            actor.highlightUntil = now + 3200;
            pushRing({
              x: ax,
              y: ay,
              color: '#FFD166',
              maxRadius: 56,
              createdAt: now,
              durationMs: 650,
            });
          }
          break;
        }
        case 'FOLLOW_JOIN': {
          spawnConfettiBurst(ax, ay - 12, 16, ['#FFD166', '#38BDF8', '#FF6B7B', '#FFFFFF']);
          pushRing({
            x: ax,
            y: ay,
            color: '#FFD166',
            maxRadius: 68,
            createdAt: now,
            durationMs: 700,
          });
          if (now - massFollowRef.current.lastAt < 1200) {
            massFollowRef.current.count += 1;
          } else {
            massFollowRef.current.count = 1;
          }
          massFollowRef.current.lastAt = now;
          const cnt = massFollowRef.current.count;
          upsertPopup({
            id: 'MASS_FOLLOW_POPUP',
            x: cnt > 1 ? zones.cash.x + zones.cash.w * 0.5 : ax,
            y: cnt > 1 ? zones.cash.y + zones.cash.h * 0.38 : Math.max(zones.cash.y + 52, ay - 30),
            zone: actor?.zone ?? 'CASH',
            text:
              cnt > 1
                ? `🎉 ${cnt}位选手关注助威！`
                : `🎉 感谢关注 · +200分关注奖！`,
            color: '#FEF08A',
            large: true,
            createdAt: now,
            durationMs: 1850,
          });
          break;
        }
        case 'BIG_ORDER': {
          const isBull: boolean = (effect.side as PositionSide | undefined) !== 'SHORT';
          const isChroma = bgRef.current === 'chroma';
          const color = isBull ? '#FF3B4E' : isChroma ? '#06B6D4' : '#00D084';
          const accent = isBull ? '#FFD166' : isChroma ? '#67E8F9' : '#6EE7B7';
          pushBeam({
            x: ax,
            y: ay - 16,
            color,
            bright: accent,
            createdAt: now,
            durationMs: 780,
            width: effect.isBot === false ? 9 : 7,
          });
          pushRing({
            x: ax,
            y: ay,
            color: effect.isBot === false ? '#38BDF8' : color,
            maxRadius: 78,
            createdAt: now,
            durationMs: 650,
          });
          pushCampSweep({
            camp: isBull ? 'BULL' : 'BEAR',
            color,
            accent,
            createdAt: now,
            durationMs: 740,
            seed: Math.random() * 100,
            intensity: effect.isBot === false ? 0.95 : 0.72,
          });
          spawnCampEventBurst(isBull ? 'BULL' : 'BEAR', isBull ? zones.bull : zones.bear, isChroma, 12);
          triggerClashBurst(now, effect.isBot === false ? 0.85 : 0.6, 820);
          for (let i = 0; i < 16; i++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = 1.6 + Math.random() * 4;
            spawnParticle(
              'spark',
              ax,
              ay - 8,
              Math.cos(ang) * spd,
              Math.sin(ang) * spd - 1.5,
              color,
              3,
              30,
              0.08
            );
          }
          break;
        }
        case 'LIQUIDATION_BURST': {
          const floorCx = (zones.bull.x + zones.bear.x + zones.bear.w) * 0.5;
          const floorCy = (zones.bull.y + zones.bull.h * 0.5);
          pushCampSweep({
            camp: 'BOTH',
            color: '#F59E0B',
            accent: '#FEF08A',
            createdAt: now,
            durationMs: 980,
            seed: Math.random() * 100,
            intensity: 0.96,
          });
          triggerClashBurst(now, 0.96, 1150);
          pushRing({
            x: floorCx,
            y: floorCy,
            color: '#FFD166',
            maxRadius: 142,
            createdAt: now,
            durationMs: 920,
          });
          pushRing({
            x: floorCx,
            y: floorCy,
            color: '#38BDF8',
            maxRadius: 96,
            createdAt: now + 80,
            durationMs: 820,
          });
          for (let i = 0; i < 26; i++) {
            const ang = (i / 26) * Math.PI * 2 + Math.random() * 0.25;
            const spd = 2.4 + Math.random() * 5.6;
            spawnParticle(
              'spark',
              floorCx,
              floorCy,
              Math.cos(ang) * spd,
              Math.sin(ang) * spd - 2.2,
              i % 2 === 0 ? '#FFD166' : '#38BDF8',
              3.8,
              38,
              0.11
            );
          }
          break;
        }
        case 'MOUNTAIN_COOLDOWN': {
          pushRing({
            x: ax,
            y: ay,
            color: '#7DD3FC',
            maxRadius: 85,
            createdAt: now,
            durationMs: 750,
          });
          for (let i = 0; i < 18; i++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = 2 + Math.random() * 5;
            spawnParticle(
              'spark',
              ax,
              ay,
              Math.cos(ang) * spd,
              Math.sin(ang) * spd - 2,
              i % 2 === 0 ? '#7DD3FC' : '#F59E0B',
              3.5,
              34,
              0.12
            );
          }
          break;
        }
        case 'GIFT_SHIELD_BLOCK': {
          pushRing({
            x: ax,
            y: ay,
            color: '#38BDF8',
            maxRadius: 68,
            createdAt: now,
            durationMs: 680,
          });
          for (let i = 0; i < 14; i++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = 1.5 + Math.random() * 3.5;
            spawnParticle(
              'spark',
              ax,
              ay - 10,
              Math.cos(ang) * spd,
              Math.sin(ang) * spd,
              '#38BDF8',
              3,
              28,
              0.04
            );
          }
          upsertPopup({
            x: ax,
            y: ay - 30,
            zone: actor?.zone ?? 'CASH',
            text: '🛡️ 护盾抵挡成功！',
            color: '#7DD3FC',
            createdAt: now,
            durationMs: 1650,
          });
          break;
        }
        case 'TRADER_REVIVE': {
          if (actor) {
            const revRect = getRectForZone(zones, actor.zone);
            actor.parachuteUntil = now + 1500;
            actor.parachuteGold = true;
            actor.y = Math.max(revRect.y + 44, actor.y - 75);
          }
          spawnConfettiBurst(ax, ay, 14, ['#FFD166', '#38BDF8', '#FFFFFF']);
          break;
        }
        case 'PATTERN_BREAKOUT': {
          const isBull = effect.side !== 'SHORT';
          pushSweep({
            kind: 'LIGHTNING',
            color: isBull ? '#FFD166' : '#38BDF8',
            createdAt: now,
            durationMs: 750,
            seed: Math.random() * 100,
          });
          triggerClashBurst(now, 0.8, 900);
          break;
        }
        case 'LIMIT_UP_SEAL':
        case 'FLOOR_TO_CEILING': {
          spawnConfettiBurst(zones.bull.x + zones.bull.w * 0.5, zones.bull.y + zones.bull.h * 0.36, 45);
          spawnConfettiBurst(zones.usableW * 0.5, h * 0.28, 45);
          pushSweep({
            kind: 'LIGHTNING',
            color: '#FFD166',
            createdAt: now,
            durationMs: 900,
            seed: Math.random() * 100,
          });
          pushCampSweep({
            camp: 'BULL',
            color: '#FF3B4E',
            accent: '#FFD166',
            createdAt: now,
            durationMs: 1100,
            seed: Math.random() * 100,
            intensity: 1,
          });
          triggerClashBurst(now, 1.0, 1100);
          break;
        }
        case 'LIMIT_DOWN_SEAL': {
          const isChroma = bgRef.current === 'chroma';
          spawnConfettiBurst(
            zones.bear.x + zones.bear.w * 0.5,
            zones.bear.y + zones.bear.h * 0.48,
            36,
            isChroma ? ['#06B6D4', '#38BDF8', '#A5F3FC'] : ['#00D084', '#38BDF8', '#A7F3D0']
          );
          pushSweep({
            kind: 'LIGHTNING',
            color: isChroma ? '#06B6D4' : '#00D084',
            createdAt: now,
            durationMs: 850,
            seed: Math.random() * 100,
          });
          pushCampSweep({
            camp: 'BEAR',
            color: isChroma ? '#06B6D4' : '#00D084',
            accent: isChroma ? '#67E8F9' : '#38BDF8',
            createdAt: now,
            durationMs: 1100,
            seed: Math.random() * 100,
            intensity: 1,
          });
          triggerClashBurst(now, 1.0, 1100);
          break;
        }
        case 'BOARD_BROKEN': {
          pushRing({
            x: zones.usableW * 0.5,
            y: h * 0.45,
            color: '#FFD166',
            maxRadius: Math.min(zones.usableW, h) * 0.5,
            createdAt: now,
            durationMs: 800,
          });
          pushSweep({
            kind: 'LIGHTNING',
            color: '#FF3B4E',
            createdAt: now,
            durationMs: 800,
            seed: Math.random() * 100,
          });
          triggerClashBurst(now, 0.95, 950);
          break;
        }
        case 'LIKE_CANNON_FIRE':
        case 'RETAIL_RALLY': {
          const isBull = effect.side !== 'SHORT';
          const isChroma = bgRef.current === 'chroma';
          const targetRect = isBull ? zones.bull : zones.bear;
          const color = isBull ? '#FF3B4E' : isChroma ? '#06B6D4' : '#00D084';
          const accent = isBull ? '#FFD166' : isChroma ? '#67E8F9' : '#38BDF8';
          spawnConfettiBurst(
            targetRect.x + targetRect.w * 0.5,
            targetRect.y + targetRect.h * 0.48,
            46,
            isBull
              ? ['#FF3B4E', '#FFD166', '#FF8A95', '#FFFFFF']
              : isChroma
                ? ['#06B6D4', '#38BDF8', '#67E8F9', '#FFFFFF']
                : ['#00D084', '#38BDF8', '#5EEAD4', '#FFFFFF']
          );
          pushSweep({
            kind: 'BULL_CHARGE',
            color,
            label: isBull ? '🔴 买涨赞炮齐射！' : isChroma ? '🔹 买跌赞炮齐射！' : '🟢 买跌赞炮齐射！',
            createdAt: now,
            durationMs: 1300,
            seed: Math.random() * 100,
          });
          pushCampSweep({
            camp: isBull ? 'BULL' : 'BEAR',
            color,
            accent,
            createdAt: now,
            durationMs: 1050,
            seed: Math.random() * 100,
            intensity: 1,
          });
          spawnCampEventBurst(isBull ? 'BULL' : 'BEAR', targetRect, isChroma, 18);
          triggerClashBurst(now, 0.95, 1050);
          break;
        }
        case 'MARKET_EVENT': {
          const isChroma = bgRef.current === 'chroma';
          const camp: 'BULL' | 'BEAR' | 'BOTH' =
            effect.side === 'LONG' ? 'BULL' : effect.side === 'SHORT' ? 'BEAR' : 'BOTH';
          const color =
            camp === 'BULL'
              ? '#FF3B4E'
              : camp === 'BEAR'
                ? isChroma
                  ? '#06B6D4'
                  : '#00D084'
                : '#FFD166';
          const accent =
            camp === 'BULL'
              ? '#FFD166'
              : camp === 'BEAR'
                ? isChroma
                  ? '#67E8F9'
                  : '#38BDF8'
                : '#38BDF8';
          pushCampSweep({
            camp,
            color,
            accent,
            createdAt: now,
            durationMs: 1150,
            seed: Math.random() * 100,
            intensity: 0.95,
          });
          if (camp === 'BULL' || camp === 'BOTH') {
            spawnCampEventBurst('BULL', zones.bull, isChroma, 14);
          }
          if (camp === 'BEAR' || camp === 'BOTH') {
            spawnCampEventBurst('BEAR', zones.bear, isChroma, 14);
          }
          triggerClashBurst(now, 0.9, 1050);
          break;
        }
        case 'GIFT_SPECTACLE': {
          const style = effect.vfxStyle;
          const isChroma = bgRef.current === 'chroma';
          const isNeutralGift = !effect.side;
          const giftCamp: 'BULL' | 'BEAR' | 'BOTH' =
            effect.side === 'LONG' ? 'BULL' : effect.side === 'SHORT' ? 'BEAR' : 'BOTH';
          const giftColor =
            giftCamp === 'BULL'
              ? '#FF3B4E'
              : giftCamp === 'BEAR'
                ? isChroma
                  ? '#06B6D4'
                  : '#00D084'
                : '#FFD166';
          const giftAccent =
            giftCamp === 'BULL'
              ? '#FFD166'
              : giftCamp === 'BEAR'
                ? isChroma
                  ? '#67E8F9'
                  : '#38BDF8'
                : '#FFFFFF';
          if (isNeutralGift) {
            // Neutral spectator gift celebrates right at the sender in CASH without misleading bull/bear camp sweeps
            const sx = actor ? actor.x : zones.cash.x + zones.cash.w * 0.5;
            const sy = actor ? actor.y : zones.cash.y + zones.cash.h * 0.5;
            pushRing({
              x: sx,
              y: sy,
              color: '#FFD166',
              maxRadius: 96,
              createdAt: now,
              durationMs: 780,
            });
            spawnConfettiBurst(sx, sy - 10, 26, ['#FFD166', '#FFF3B0', '#38BDF8', '#FFFFFF']);
          } else {
            pushCampSweep({
              camp: giftCamp,
              color: giftColor,
              accent: giftAccent,
              createdAt: now,
              durationMs: 1100,
              seed: Math.random() * 100,
              intensity: 1,
            });
            if (giftCamp === 'BULL') {
              spawnCampEventBurst('BULL', zones.bull, isChroma, 14);
            } else if (giftCamp === 'BEAR') {
              spawnCampEventBurst('BEAR', zones.bear, isChroma, 14);
            }
            triggerClashBurst(now, 0.95, 1050);
          }
          if (
            style === 'GOLDEN_METEOR' ||
            effect.giftTier === 'EPIC' ||
            effect.giftTier === 'LEGENDARY'
          ) {
            spawnGoldenMeteors(42);
            spawnConfettiBurst(zones.usableW * 0.5, h * 0.3, 55, [
              '#FFD166',
              '#FFF3B0',
              '#FF3B4E',
              '#FFFFFF',
            ]);
          } else if (style === 'TIDAL_WAVE' || effect.giftTier === 'WHALE') {
            pushSweep({
              kind: 'TIDAL_WAVE',
              color: isNeutralGift ? '#FFD166' : effect.side === 'SHORT' ? '#00D084' : '#38BDF8',
              label: isNeutralGift
                ? effect.nickname
                  ? `${truncateName(effect.nickname, 6)} 围观豪礼领永久积分`
                  : '围观豪礼领永久积分'
                : effect.nickname
                  ? `${truncateName(effect.nickname, 6)} 50倍巨浪助威`
                  : '50倍巨浪助威',
              createdAt: now,
              durationMs: 1550,
              seed: Math.random() * 100,
            });
            spawnConfettiBurst(zones.usableW * 0.5, h * 0.45, 42, [
              '#38BDF8',
              '#FFD166',
              '#FFFFFF',
            ]);
          } else if (style === 'SPORTS_CAR' || effect.giftTier === 'LARGE') {
            pushSweep({
              kind: 'SPORTS_CAR',
              color: '#FFD166',
              label: isNeutralGift
                ? effect.nickname
                  ? `${truncateName(effect.nickname, 6)} 围观豪礼领永久积分`
                  : '围观豪礼领永久积分'
                : effect.nickname
                  ? `${truncateName(effect.nickname, 6)} 20倍重磅助威`
                  : '20倍重磅助威',
              createdAt: now,
              durationMs: 1600,
              seed: Math.random() * 100,
            });
            spawnConfettiBurst(zones.usableW * 0.5, h * 0.65, 28, [
              '#FFD166',
              '#FF3B4E',
              '#38BDF8',
            ]);
          } else if (style === 'BULL_CHARGE' || effect.giftTier === 'MEDIUM') {
            pushSweep({
              kind: 'BULL_CHARGE',
              color: effect.side === 'SHORT' ? '#00D084' : '#FF3B4E',
              createdAt: now,
              durationMs: 1200,
              seed: Math.random() * 100,
            });
          } else if (style === 'LASER' || effect.giftTier === 'SMALL') {
            pushSweep({
              kind: 'LASER',
              color: '#38BDF8',
              createdAt: now,
              durationMs: 1100,
              seed: Math.random() * 100,
            });
          } else {
            spawnConfettiBurst(ax, ay - 10, 14, ['#FFD166', '#FF6B7B', '#38BDF8']);
          }
          break;
        }
      }
    });
  }, [subscribeEffects]);

  // Main 60fps Trading Floor Canvas Loop
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const glowAtlas = new GlowSpriteAtlas();
    const textMeasurer = new CachedTextMeasurer();

    let width = Math.max(320, container.clientWidth);
    let height = Math.max(220, container.clientHeight);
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
      const nextH = Math.max(220, container.clientHeight);
      const nextDpr = computeTargetDpr();
      if (!force && nextW === width && nextH === height && nextDpr === dpr) {
        return;
      }
      width = nextW;
      height = nextH;
      dpr = nextDpr;
      sizeRef.current = { w: width, h: height };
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

    const syncActors = (snap: GameStateSnapshot, now: number) => {
      const sizeKey = `${width}x${height}`;
      if (lastSyncedSnapRef.current === snap && lastSyncedSizeRef.current === sizeKey) {
        return;
      }
      lastSyncedSnapRef.current = snap;
      lastSyncedSizeRef.current = sizeKey;

      const actors = actorsRef.current;
      const presentIds = new Set<string>();
      const zones = getZoneRects(width, height);

      const top3Ids = new Set<string>(snap.leaderboard.slice(0, 3).map((e) => e.userId));
      const highlightedIds = new Set<string>();
      for (const [uid, actor] of actors.entries()) {
        if (now < actor.highlightUntil) {
          highlightedIds.add(uid);
        }
      }

      const byZone: Record<TraderZone, TraderState[]> = {
        BULL: [],
        BEAR: [],
        CASH: [],
        ROOFTOP: [],
      };
      for (const t of snap.traders) {
        byZone[t.zone].push(t);
      }

      // Cap BULL & BEAR rendered avatars at 24 (crisp 6x4 grid, zero surge overlap smear)
      const totalBullTraders = Math.max(snap.sentiment.bullCount, byZone.BULL.length);
      const shownBull = selectZoneVisibleTraders({
        zone: 'BULL',
        traders: byZone.BULL,
        top3Ids,
        highlightedIds,
        serverTime: snap.serverTime,
        cap: CAMP_AVATAR_CAP,
      });
      const bullOverflow = Math.max(0, totalBullTraders - shownBull.length);
      bullOverflowCountRef.current = bullOverflow;
      visibleBullIdsRef.current = new Set(shownBull.map((t) => t.userId));
      byZone.BULL = shownBull;

      const totalBearTraders = Math.max(snap.sentiment.bearCount, byZone.BEAR.length);
      const shownBear = selectZoneVisibleTraders({
        zone: 'BEAR',
        traders: byZone.BEAR,
        top3Ids,
        highlightedIds,
        serverTime: snap.serverTime,
        cap: CAMP_AVATAR_CAP,
      });
      const bearOverflow = Math.max(0, totalBearTraders - shownBear.length);
      bearOverflowCountRef.current = bearOverflow;
      visibleBearIdsRef.current = new Set(shownBear.map((t) => t.userId));
      byZone.BEAR = shownBear;

      // Cap rendered avatars inside bottom-right 9:16 👀 围观 zone (12 max in crisp 3x4 grid; humans ALWAYS outrank bot market makers)
      const totalCashTraders = Math.max(snap.sentiment.cashCount, byZone.CASH.length);
      const shownCash = selectZoneVisibleTraders({
        zone: 'CASH',
        traders: byZone.CASH,
        top3Ids,
        highlightedIds,
        serverTime: snap.serverTime,
        cap: CASH_AVATAR_CAP,
      });
      const cashOverflow = Math.max(0, totalCashTraders - shownCash.length);
      cashOverflowCountRef.current = cashOverflow;
      visibleCashIdsRef.current = new Set(shownCash.map((t) => t.userId));
      byZone.CASH = shownCash;

      // Cap rendered avatars on 9:16 🏔️ 山顶吹风 balcony (4 single row) so cooldown pills stay crisp
      const totalRooftopTraders = Math.max(snap.sentiment.rooftopCount, byZone.ROOFTOP.length);
      const shownRooftop = selectZoneVisibleTraders({
        zone: 'ROOFTOP',
        traders: byZone.ROOFTOP,
        top3Ids,
        highlightedIds,
        serverTime: snap.serverTime,
        cap: ROOFTOP_AVATAR_CAP,
      });
      const rooftopOverflow = Math.max(0, totalRooftopTraders - shownRooftop.length);
      rooftopOverflowCountRef.current = rooftopOverflow;
      visibleRooftopIdsRef.current = new Set(shownRooftop.map((t) => t.userId));
      byZone.ROOFTOP = shownRooftop;

      zoneCountsRef.current = {
        BULL: byZone.BULL.length,
        BEAR: byZone.BEAR.length,
        CASH: byZone.CASH.length,
        ROOFTOP: byZone.ROOFTOP.length,
      };

      const slotLookup = new Map<string, { x: number; y: number }>();
      for (const z of ['BULL', 'BEAR', 'CASH', 'ROOFTOP'] as const) {
        const list = byZone[z];
        const hasZoneOverflow =
          z === 'BULL'
            ? bullOverflow > 0
            : z === 'BEAR'
              ? bearOverflow > 0
              : z === 'CASH'
                ? cashOverflow > 0
                : rooftopOverflow > 0;
        for (let i = 0; i < list.length; i++) {
          const t = list[i];
          slotLookup.set(
            t.userId,
            computeStaggeredGridSlot(
              z,
              i,
              list.length,
              t.colorSeed,
              width,
              height,
              hasZoneOverflow
            )
          );
        }
      }

      for (const trader of snap.traders) {
        if (trader.zone === 'BULL' && !visibleBullIdsRef.current.has(trader.userId)) {
          continue;
        }
        if (trader.zone === 'BEAR' && !visibleBearIdsRef.current.has(trader.userId)) {
          continue;
        }
        if (trader.zone === 'CASH' && !visibleCashIdsRef.current.has(trader.userId)) {
          continue;
        }
        if (trader.zone === 'ROOFTOP' && !visibleRooftopIdsRef.current.has(trader.userId)) {
          continue;
        }
        presentIds.add(trader.userId);
        const target = slotLookup.get(trader.userId) ?? { x: zones.usableW * 0.5, y: height * 0.5 };
        let actor = actors.get(trader.userId);

        if (!actor) {
          const isRecentEnter = snap.serverTime - trader.joinedAt < 4500;
          const isRecentAction =
            trader.lastActionAt > 0 && snap.serverTime - trader.lastActionAt < 4500;
          const isQueryAction =
            trader.lastActionKind === 'QUERY' || isQueryBubble(trader.lastActionText);
          const isUnfollowedPrompt = !trader.isFollower && snap.requireFollowToTrade;
          const shouldShowInitBubble =
            !trader.isBot &&
            (isRecentEnter || (isRecentAction && Boolean(trader.lastActionText)));
          const initBubble = shouldShowInitBubble
            ? isQueryAction && trader.lastActionText
              ? safeBubbleText(trader.lastActionText, '📊 实时战绩')
              : isUnfollowedPrompt && !isQueryAction
                ? FOLLOW_PROMPT_BUBBLE
                : safeBubbleText(trader.lastActionText, '加入战场！')
            : undefined;
          const spawnRect = getRectForZone(zones, trader.zone);
          actor = {
            userId: trader.userId,
            isBot: trader.isBot,
            x: target.x,
            y: isRecentEnter
              ? Math.max(spawnRect.y + 68, target.y - 30)
              : target.y,
            tx: target.x,
            ty: target.y,
            zone: trader.zone,
            hopPhase: seededFrac(trader.colorSeed, 4.1) * Math.PI * 2,
            jumpBoost: isRecentAction ? 8 : 0,
            zoneDashUntil: 0,
            parachuteUntil: isRecentEnter ? now + 1450 : 0,
            parachuteGold: !trader.isBot,
            rocketStartAt: 0,
            rocketDuration: 0,
            rocketFromX: target.x,
            rocketFromY: target.y,
            lastActionSeenAt: trader.lastActionAt,
            bubbleText: initBubble,
            bubbleUntil: initBubble
              ? now + (isQueryAction || isUnfollowedPrompt ? 3800 : 2800)
              : 0,
            bubbleColor: isQueryAction
              ? '#38BDF8'
              : isUnfollowedPrompt
                ? '#FFD166'
                : '#38BDF8',
            bubbleSpotlight: !isQueryAction && isUnfollowedPrompt,
            highlightUntil: isRecentEnter || isRecentAction ? now + 2400 : 0,
            cheerStartAt: 0,
            cheerUntil: 0,
            shiverUntil: 0,
          };
          actors.set(trader.userId, actor);
          continue;
        }

        actor.isBot = trader.isBot;
        actor.tx = target.x;
        actor.ty = target.y;

        // Zone change detection
        if (actor.zone !== trader.zone) {
          const prevZone = actor.zone;
          actor.zone = trader.zone;

          if (trader.zone === 'ROOFTOP') {
            actor.zoneDashUntil = 0;
            actor.rocketStartAt = now;
            actor.rocketDuration = 880;
            actor.rocketFromX = actor.x;
            actor.rocketFromY = actor.y;
            pushRing({
              x: actor.x,
              y: actor.y,
              color: '#7DD3FC',
              maxRadius: 56,
              createdAt: now,
              durationMs: 550,
            });
          } else if (prevZone === 'ROOFTOP') {
            const landRect = getRectForZone(zones, trader.zone);
            actor.zoneDashUntil = 0;
            actor.parachuteUntil = now + 1350;
            actor.parachuteGold = true;
            actor.x = target.x;
            actor.y = Math.max(landRect.y + 68, target.y - 36);
          } else {
            actor.jumpBoost = Math.max(actor.jumpBoost, !trader.isBot ? 10 : 8);
            if (!trader.isBot) {
              // Real viewers cancel any lingering entrance parachute and dash briskly into the new camp
              actor.parachuteUntil = 0;
              actor.zoneDashUntil = now + ACTOR_ZONE_DASH_DURATION_MS;
            }
          }
        }

        // Action change detection (order beams, bubbles, crisp score popups)
        if (trader.lastActionAt > actor.lastActionSeenAt) {
          actor.lastActionSeenAt = trader.lastActionAt;
          actor.highlightUntil = now + 2200;
          actor.jumpBoost = 11;

          const kind = trader.lastActionKind;
          const isQuery = kind === 'QUERY' || isQueryBubble(trader.lastActionText);
          const isFollowRewardBubble =
            trader.isFollower &&
            trader.lastActionText !== undefined &&
            /关注领\+|关注上场|感谢关注/.test(trader.lastActionText);
          const isFollowGateBubble =
            !isQuery &&
            !isFollowRewardBubble &&
            snap.requireFollowToTrade &&
            ((!trader.isFollower && trader.zone === 'CASH') ||
              (trader.lastActionText ? /点关注/.test(trader.lastActionText) : false));

          if (isQuery && trader.lastActionText) {
            actor.bubbleText = safeBubbleText(trader.lastActionText, '📊 实时战绩');
            actor.bubbleUntil = now + 3800;
            actor.bubbleColor = '#38BDF8';
            actor.bubbleSpotlight = false;
          } else if (isFollowRewardBubble) {
            actor.bubbleText = '🎉 感谢关注 · +200分奖';
            actor.bubbleUntil = now + 3000;
            actor.bubbleColor = '#FFD166';
            actor.bubbleSpotlight = false;
          } else if (isFollowGateBubble) {
            actor.bubbleText = FOLLOW_PROMPT_BUBBLE;
            actor.bubbleUntil = now + 3800;
            actor.bubbleColor = '#FFD166';
            actor.bubbleSpotlight = true;
          } else if (trader.lastActionText) {
            actor.bubbleText = safeBubbleText(trader.lastActionText, '冲锋！');
            actor.bubbleUntil = now + 3000;
            actor.bubbleSpotlight = false;
            actor.bubbleColor =
              !trader.isBot
                ? '#38BDF8'
                : kind === 'BUY' || kind === 'CLOSE_WIN'
                  ? '#FF3B4E'
                  : kind === 'SHORT'
                    ? bgRef.current === 'chroma'
                      ? '#06B6D4'
                      : '#00D084'
                    : kind === 'LIQUIDATED'
                      ? '#7DD3FC'
                      : kind === 'GIFT' || kind === 'REVIVE'
                        ? '#FFD166'
                        : '#38BDF8';
          }

          if (kind === 'BUY' || kind === 'SHORT') {
            const isBull = kind === 'BUY';
            const isChroma = bgRef.current === 'chroma';
            triggerClashBurst(now, !trader.isBot ? 0.55 : 0.28, 560);
            pushBeam({
              x: actor.x,
              y: actor.y - 14,
              color: isBull ? '#FF3B4E' : isChroma ? '#06B6D4' : '#00D084',
              bright: isBull ? '#FF8B97' : isChroma ? '#67E8F9' : '#6EE7B7',
              createdAt: now,
              durationMs: 560,
              width: !trader.isBot ? 6.5 : trader.isMarketMaker ? 5.5 : 3.6,
            });
            if (!trader.isBot || trader.isMarketMaker) {
              upsertPopup({
                x: actor.x,
                y: actor.y - 30,
                zone: trader.zone,
                text: isBull ? '全力买涨！' : '全力买跌！',
                color: isBull ? '#FF6B7B' : isChroma ? '#67E8F9' : '#34F5AE',
                createdAt: now,
                durationMs: 1450,
              });
            }
          } else if (kind === 'CLOSE_WIN' || kind === 'CLOSE_LOSS') {
            const delta = trader.lastPnlDelta ?? 0;
            if (Math.abs(delta) >= 15) {
              upsertPopup({
                x: actor.x,
                y: actor.y - 30,
                zone: trader.zone,
                text: formatCompactScore(delta, true),
                color: delta >= 0 ? '#FFD166' : bgRef.current === 'chroma' ? '#67E8F9' : '#6EE7B7',
                large: Math.abs(delta) >= 200,
                createdAt: now,
                durationMs: 1650,
              });
              if (delta >= 150) {
                spawnConfettiBurst(actor.x, actor.y - 16, 10, ['#FFD166', '#FF3B4E', '#FFFFFF']);
              }
            }
          } else if (kind === 'LIQUIDATED') {
            if (now - massCooldownRef.current.lastAt < 1100) {
              massCooldownRef.current.count += 1;
            } else {
              massCooldownRef.current.count = 1;
            }
            massCooldownRef.current.lastAt = now;
            const cnt = massCooldownRef.current.count;
            upsertPopup({
              id: 'MASS_MOUNTAIN_POPUP',
              x: zones.rooftop.x + zones.rooftop.w * 0.5,
              y: zones.rooftop.y + zones.rooftop.h * 0.56,
              zone: 'ROOFTOP',
              text:
                cnt > 1
                  ? `🛵 ${cnt}人组团翻车黄袍加身送外卖！`
                  : `🛵 ${truncateName(trader.nickname, 5)} 翻车黄袍加身送外卖！`,
              color: '#BAE6FD',
              large: cnt > 1,
              createdAt: now,
              durationMs: 1900,
            });
          } else if (kind === 'REVIVE') {
            if (now - massReviveRef.current.lastAt < 1100) {
              massReviveRef.current.count += 1;
            } else {
              massReviveRef.current.count = 1;
            }
            massReviveRef.current.lastAt = now;
            const cnt = massReviveRef.current.count;
            upsertPopup({
              id: 'MASS_REVIVE_POPUP',
              x: zones.cash.x + zones.cash.w * 0.5,
              y: zones.cash.y + zones.cash.h * 0.42,
              zone: 'CASH',
              text:
                cnt > 1
                  ? `🪂 全员 ${cnt}人满血空降返场！`
                  : `🪂 ${truncateName(trader.nickname, 5)} 满血空降返场！`,
              color: '#FFD166',
              large: cnt > 1,
              createdAt: now,
              durationMs: 1850,
            });
          }
        }
      }

      for (const uid of actors.keys()) {
        if (!presentIds.has(uid)) {
          actors.delete(uid);
        }
      }

      if (beamsRef.current.length > 48) {
        beamsRef.current.splice(0, beamsRef.current.length - 48);
      }

      // Synchronized Camp Cheer Wave whenever live price jumps >= 0.35% in either direction
      const roundKey = buildFloorRoundKey(snap);
      const ws = waveStateRef.current;
      if (ws.roundKey !== roundKey || ws.refPrice === null) {
        ws.roundKey = roundKey;
        ws.refPrice = snap.currentPrice;
        ws.lastWaveAt = now;
      } else if (!snap.paused && snap.phase !== 'SETTLEMENT') {
        const pctJump = (snap.currentPrice - ws.refPrice) / Math.max(0.01, ws.refPrice);
        if (Math.abs(pctJump) >= 0.0035 && now - ws.lastWaveAt >= 2100) {
          ws.refPrice = snap.currentPrice;
          ws.lastWaveAt = now;
          const bullWins = pctJump > 0;
          const winZone: TraderZone = bullWins ? 'BULL' : 'BEAR';
          const loseZone: TraderZone = bullWins ? 'BEAR' : 'BULL';
          const winRect = bullWins ? zones.bull : zones.bear;
          const isChroma = bgRef.current === 'chroma';
          const cheerPalette = bullWins
            ? ['#FFD166', '#FF3B4E', '#FF8A95', '#FFFFFF']
            : isChroma
              ? ['#67E8F9', '#06B6D4', '#38BDF8', '#FFFFFF']
              : ['#34F5AE', '#00D084', '#FFD166', '#FFFFFF'];

          let confettiBudget = 44;
          let cheeredCount = 0;
          for (const actor of actors.values()) {
            if (actor.zone === winZone) {
              cheeredCount += 1;
              const fracX = Math.max(
                0,
                Math.min(1, (actor.x - winRect.x) / Math.max(1, winRect.w))
              );
              const waveDelay = Math.round(fracX * 320);
              actor.cheerStartAt = now + waveDelay;
              actor.cheerUntil = now + waveDelay + 1450;
              actor.jumpBoost = Math.max(actor.jumpBoost, 13.5);
              if (confettiBudget > 0) {
                spawnConfettiBurst(actor.x, actor.y - 16, 3, cheerPalette);
                confettiBudget -= 3;
              }
            } else if (actor.zone === loseZone) {
              actor.shiverUntil = now + 1300;
            }
          }
          if (cheeredCount > 0) {
            onFloorVfxEventRef.current?.({
              kind: 'CAMP_CHEER',
              side: bullWins ? 'LONG' : 'SHORT',
            });
          }
        } else if (now - ws.lastWaveAt > 7500) {
          ws.refPrice += (snap.currentPrice - ws.refPrice) * 0.08;
        }
      }
    };

    const drawArenaFloor = (snap: GameStateSnapshot, now: number) => {
      const zones = getZoneRects(width, height);
      const isChroma = bg === 'chroma';
      const isTransparent = bg === 'transparent';
      const bearRgb = isChroma ? '6, 182, 212' : '0, 208, 132';
      const bearBright = isChroma ? '#22D3EE' : '#34F5AE';
      const buyRatio = snap.orderFlow?.buyRatioPct ?? snap.sentiment.bullPowerPct ?? 50;
      const fever = getFeverPulseRef.current?.() ?? IDLE_FEVER_PULSE;
      const feverBeat = fever.active ? fever.beat : 0;
      const feverIntensity = fever.active ? fever.intensity : 0;

      // Prune expired camp-wide diagonal light sweeps & detect active camp sweeps
      let hasBullSweep = false;
      let hasBearSweep = false;
      const campSweeps = campSweepsRef.current;
      for (let i = campSweeps.length - 1; i >= 0; i--) {
        const sw = campSweeps[i];
        if (now - sw.createdAt >= sw.durationMs) {
          campSweeps.splice(i, 1);
          continue;
        }
        if (sw.camp === 'BULL' || sw.camp === 'BOTH') hasBullSweep = true;
        if (sw.camp === 'BEAR' || sw.camp === 'BOTH') hasBearSweep = true;
      }

      const campVfx = resolveCampVfxActivation({
        buyRatio,
        limitState: snap.limitStatus.state,
        fever,
        hasBullSweep,
        hasBearSweep,
      });

      const bullPulse = 0.09 + (buyRatio / 100) * 0.14 + (campVfx.bullFeverActive ? feverBeat * 0.05 : 0);
      const bearPulse = 0.09 + ((100 - buyRatio) / 100) * 0.14 + (campVfx.bearFeverActive ? feverBeat * 0.05 : 0);

      // Base surface — strictly leave Douyin right-rail gutter 100% alpha=0 (transparent) OR pure #00FF00 (chroma)!
      if (isTransparent) {
        drawRoundedRect(ctx, 0.5, 0.5, zones.usableW - 1, height - 1, 12);
        ctx.fillStyle = 'rgba(8, 12, 24, 0.80)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.lineWidth = 1;
        ctx.stroke();
      } else if (isChroma) {
        // Pure #00FF00 across entire canvas including right-rail gutter (zero dark box or border!)
        ctx.fillStyle = '#00FF00';
        ctx.fillRect(0, 0, width, height);
        // Active floor panel strictly inside 0..zones.usableW with crisp 1.5px solid rim
        drawRoundedRect(ctx, 1, 1, zones.usableW - 2, height - 2, 12);
        ctx.fillStyle = '#0D1426';
        ctx.fill();
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        const floorGrad = ctx.createLinearGradient(0, 0, 0, height);
        floorGrad.addColorStop(0, '#0B1224');
        floorGrad.addColorStop(1, '#070B16');
        ctx.fillStyle = floorGrad;
        ctx.fillRect(0, 0, width, height);
      }

      // Subtle perspective cyber floor grid strictly inside active floor
      ctx.save();
      ctx.beginPath();
      drawRoundedRect(ctx, 2, 2, zones.usableW - 4, height - 4, 10);
      ctx.clip();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.055)';
      ctx.lineWidth = 1;
      for (let y = 32; y < height; y += 36) {
        ctx.beginPath();
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(zones.usableW, y + 0.5);
        ctx.stroke();
      }
      for (let x = 48; x < zones.usableW; x += 56) {
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 10);
        ctx.lineTo(x + 0.5, height);
        ctx.stroke();
      }
      ctx.restore();

      const drawZoneHeaderStrip = (
        z: { x: number; y: number; w: number; h: number },
        borderCol: string
      ) => {
        drawRoundedRect(ctx, z.x + 5, z.y + 4, z.w - 10, ZONE_HEADER_H, 10);
        ctx.fillStyle = isChroma ? '#0B1222' : 'rgba(8, 12, 24, 0.88)';
        ctx.fill();
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      };

      // Helper: Zero-GC Beat-Synced Pachinko LED Chase Lights around a camp rounded rect perimeter
      const drawPachinkoLedBorder = (
        z: { x: number; y: number; w: number; h: number },
        primaryColor: string,
        accentColor: string,
        beat: number
      ) => {
        const inset = 2.5;
        const rx = z.x + inset;
        const ry = z.y + inset;
        const rw = Math.max(20, z.w - inset * 2);
        const rh = Math.max(20, z.h - inset * 2);
        const perim = 2 * (rw + rh);
        const chaseHead1 = (now * 0.022) % CAMP_LED_COUNT;
        const chaseHead2 = (chaseHead1 + CAMP_LED_COUNT * 0.5) % CAMP_LED_COUNT;

        ctx.save();
        for (let i = 0; i < CAMP_LED_COUNT; i++) {
          const dist = (i / CAMP_LED_COUNT) * perim;
          let lx: number;
          let ly: number;
          if (dist < rw) {
            lx = rx + dist;
            ly = ry;
          } else if (dist < rw + rh) {
            lx = rx + rw;
            ly = ry + (dist - rw);
          } else if (dist < 2 * rw + rh) {
            lx = rx + rw - (dist - rw - rh);
            ly = ry + rh;
          } else {
            lx = rx;
            ly = ry + rh - (dist - 2 * rw - rh);
          }

          let d1 = Math.abs(i - chaseHead1);
          if (d1 > CAMP_LED_COUNT * 0.5) d1 = CAMP_LED_COUNT - d1;
          let d2 = Math.abs(i - chaseHead2);
          if (d2 > CAMP_LED_COUNT * 0.5) d2 = CAMP_LED_COUNT - d2;
          const dMin = d1 < d2 ? d1 : d2;

          const glow = Math.max(0.2, Math.exp(-dMin * 0.52));
          const rad = 1.8 + glow * (1.7 + beat * 1.1);
          const col = dMin < 1.3 ? '#FFFFFF' : i % 2 === 0 ? primaryColor : accentColor;
          const ledAlpha = Math.min(1, 0.35 + glow * (0.55 + beat * 0.35));

          if (!isChroma) {
            const haloCol = dMin < 1.3 ? accentColor : col;
            const haloRadius = rad * (dMin < 1.8 ? 4.2 + beat * 1.4 : 3.0);
            ctx.globalAlpha = 1;
            glowAtlas.drawGlowOrb(ctx, lx, ly, haloRadius, haloCol, ledAlpha * 0.82);
          }
          ctx.globalAlpha = ledAlpha;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(lx, ly, rad, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      };

      // Helper: Zero-GC Ambient Energy Field + Beat-Synced Floor Shockwave Rings + Camp Diagonal Light Sweeps
      // Strictly clipped inside z.x+2 .. z.y+ZONE_BODY_TOP_OFFSET .. (drawn cleanly BEHIND all 24 avatars!)
      const drawCampInteriorVfx = (
        camp: 'BULL' | 'BEAR',
        z: { x: number; y: number; w: number; h: number },
        energy: number,
        speedMult: number,
        ringActive: boolean
      ) => {
        const isBull = camp === 'BULL';
        const bodyTop = z.y + ZONE_BODY_TOP_OFFSET;
        const bodyH = Math.max(20, z.h - ZONE_BODY_TOP_OFFSET - 2);
        const bodyBottom = bodyTop + bodyH;

        ctx.save();
        ctx.beginPath();
        drawRoundedRect(ctx, z.x + 2, bodyTop, z.w - 4, bodyH, 10);
        ctx.clip();

        // 1. Directional Energy Field Heat-Aura / Plasma Pressure Glow (gated on !isChroma)
        if (!isChroma) {
          const glowH = bodyH * (0.3 + energy * 0.44);
          if (isBull) {
            const flameGrad = ctx.createLinearGradient(0, bodyBottom, 0, bodyBottom - glowH);
            flameGrad.addColorStop(0, `rgba(255, 59, 78, ${(0.12 + energy * 0.28).toFixed(3)})`);
            flameGrad.addColorStop(0.55, `rgba(255, 159, 67, ${(0.06 + energy * 0.16).toFixed(3)})`);
            flameGrad.addColorStop(1, 'rgba(255, 209, 102, 0)');
            ctx.fillStyle = flameGrad;
            ctx.fillRect(z.x + 2, bodyBottom - glowH, z.w - 4, glowH);
          } else {
            const plasmaGrad = ctx.createLinearGradient(0, bodyTop, 0, bodyTop + glowH);
            plasmaGrad.addColorStop(0, `rgba(${bearRgb}, ${(0.12 + energy * 0.26).toFixed(3)})`);
            plasmaGrad.addColorStop(0.55, `rgba(56, 189, 248, ${(0.06 + energy * 0.16).toFixed(3)})`);
            plasmaGrad.addColorStop(1, `rgba(${bearRgb}, 0)`);
            ctx.fillStyle = plasmaGrad;
            ctx.fillRect(z.x + 2, bodyTop, z.w - 4, glowH);
          }
        }

        // 2. Beat-Synced Concentric Expanding Floor Shockwave Rings
        if (ringActive) {
          const cx = z.x + z.w * 0.5;
          const cy = bodyTop + bodyH * 0.52;
          const maxRx = z.w * 0.58;
          const maxRy = bodyH * 0.52;
          const bpmRate = ((fever.bpm || 145) / 60_000) * 0.45;
          const ringColor = isBull
            ? fever.theme === 'JACKPOT_GOLD'
              ? '#FFD166'
              : '#FF5C6C'
            : bearBright;

          ctx.save();
          for (let ri = 0; ri < 3; ri++) {
            const rp = (now * bpmRate + ri / 3) % 1;
            const alpha = (1 - rp) * (0.24 + feverBeat * 0.34 + feverIntensity * 0.12);
            if (alpha <= 0.02) continue;
            const strokeCol = ri === 0 ? (isBull ? '#FFD166' : '#38BDF8') : ringColor;
            const baseLw = (1.6 + feverBeat * 1.4) * (1 - rp * 0.4);
            const rx = Math.max(10, rp * maxRx);
            const ry = Math.max(8, rp * maxRy);
            if (!isChroma) {
              ctx.globalAlpha = Math.min(0.28, alpha * 0.35);
              ctx.strokeStyle = strokeCol;
              ctx.lineWidth = baseLw * 3.2;
              ctx.beginPath();
              ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
              ctx.stroke();
            }
            ctx.globalAlpha = Math.min(0.85, alpha);
            ctx.strokeStyle = strokeCol;
            ctx.lineWidth = baseLw;
            ctx.beginPath();
            ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.restore();
        }

        // 3. 18 Deterministic Rising Embers (BULL) or Descending Neon Plasma Shards (BEAR) — ZERO GC!
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 0; i < CAMP_AMBIENT_PARTICLE_COUNT; i++) {
          if (isBull) {
            const xFrac = (i * 0.6180339887 + 0.07) % 1;
            const phaseOffset = (i * 0.3819660113 + 0.19) % 1;
            const spd = (0.00017 + (i % 5) * 0.000044) * speedMult;
            const prog = (now * spd + phaseOffset) % 1;
            const fade = Math.sin(prog * Math.PI);
            if (fade <= 0.04) continue;
            const driftX = Math.sin(now * 0.0024 + i * 1.95) * (5 + (i % 3) * 3);
            const ex = z.x + 10 + xFrac * Math.max(16, z.w - 20) + driftX;
            const ey = bodyBottom - 4 - prog * (bodyH - 8);
            const col = i % 3 === 0 ? '#FFD166' : i % 2 === 0 ? '#FF6B7B' : '#FF9F43';

            const particleAlpha = Math.min(0.92, fade * (0.34 + energy * 0.46));
            if (!isChroma) {
              ctx.globalAlpha = 1;
              glowAtlas.drawGlowOrb(
                ctx,
                ex,
                ey,
                6.5 + (i % 3) * 2.2,
                col,
                particleAlpha * 0.72
              );
            }
            ctx.globalAlpha = particleAlpha;
            if (i % 3 === 0) {
              // Short rising flame streak
              const len = 7 + (i % 4) * 3;
              ctx.strokeStyle = col;
              ctx.lineWidth = 1.9;
              ctx.beginPath();
              ctx.moveTo(ex, ey);
              ctx.lineTo(ex - driftX * 0.12, ey + len);
              ctx.stroke();
            } else {
              // Glowing rising ember dot
              ctx.fillStyle = col;
              ctx.beginPath();
              ctx.arc(ex, ey, 1.6 + (i % 3) * 0.75, 0, Math.PI * 2);
              ctx.fill();
            }
          } else {
            const xFrac = (i * 0.6180339887 + 0.31) % 1;
            const phaseOffset = (i * 0.7548776662 + 0.13) % 1;
            const spd = (0.0002 + (i % 5) * 0.000048) * speedMult;
            const prog = (now * spd + phaseOffset) % 1;
            const fade = Math.sin(prog * Math.PI);
            if (fade <= 0.04) continue;
            const swayX = Math.sin(now * 0.0031 + i * 2.25) * 3.5;
            const sx = z.x + 10 + xFrac * Math.max(16, z.w - 20) + swayX;
            const sy = bodyTop + 4 + prog * (bodyH - 8);
            const col =
              i % 3 === 0
                ? '#38BDF8'
                : i % 2 === 0
                  ? bearBright
                  : isChroma
                    ? '#A5F3FC'
                    : '#6EE7B7';

            const particleAlpha = Math.min(0.92, fade * (0.34 + energy * 0.46));
            if (!isChroma) {
              ctx.globalAlpha = 1;
              glowAtlas.drawGlowOrb(
                ctx,
                sx,
                sy,
                6.5 + (i % 3) * 2.2,
                col,
                particleAlpha * 0.72
              );
            }
            ctx.globalAlpha = particleAlpha;
            if (i % 3 === 0) {
              // Crisp jagged downward ice-lightning mini-bolt
              const len = 10 + (i % 4) * 3;
              const zig = (i % 2 === 0 ? 1 : -1) * 2.6;
              ctx.strokeStyle = col;
              ctx.lineWidth = 1.65;
              ctx.beginPath();
              ctx.moveTo(sx, sy - len * 0.5);
              ctx.lineTo(sx + zig, sy);
              ctx.lineTo(sx - zig * 0.5, sy + len * 0.5);
              ctx.stroke();
            } else {
              // Descending neon plasma shard diamond/streak
              const len = 6 + (i % 3) * 2.5;
              ctx.fillStyle = col;
              ctx.beginPath();
              ctx.moveTo(sx, sy - len * 0.6);
              ctx.lineTo(sx + 2.1, sy);
              ctx.lineTo(sx, sy + len * 0.6);
              ctx.lineTo(sx - 2.1, sy);
              ctx.closePath();
              ctx.fill();
            }
          }
        }
        ctx.restore();

        // 4. Camp-Wide Diagonal Event Light Sweeps & Wavefront Spark Streaks (BIG_ORDER / LIKE_CANNON / GIFT / MARKET_EVENT)
        for (let si = 0; si < campSweeps.length; si++) {
          const sw = campSweeps[si];
          if (sw.camp !== camp && sw.camp !== 'BOTH') continue;
          const p = (now - sw.createdAt) / sw.durationMs;
          if (p < 0 || p >= 1) continue;
          const env = Math.sin(p * Math.PI) * sw.intensity;
          const bandW = Math.max(46, z.w * 0.38);
          const diagSpan = z.w + bodyH + bandW * 2;
          const sweepOffset = -bandW + p * diagSpan;

          ctx.save();
          if (isBull) {
            // Diagonal sweep rising bottom-left -> top-right
            const x0 = z.x + sweepOffset - bodyH * 0.45;
            const y0 = bodyBottom;
            const x1 = x0 + bodyH * 0.45;
            const y1 = bodyTop;
            if (!isChroma) {
              const swGrad = ctx.createLinearGradient(x0 - bandW * 0.5, y0, x0 + bandW * 0.5, y0);
              swGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
              swGrad.addColorStop(0.42, sw.color);
              swGrad.addColorStop(0.55, '#FFFFFF');
              swGrad.addColorStop(0.7, sw.accent);
              swGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
              ctx.globalAlpha = Math.min(0.62, env * 0.56);
              ctx.fillStyle = swGrad;
            } else {
              ctx.globalAlpha = Math.min(0.45, env * 0.4);
              ctx.fillStyle = sw.accent;
            }
            ctx.beginPath();
            ctx.moveTo(x0 - bandW * 0.5, y0);
            ctx.lineTo(x0 + bandW * 0.5, y0);
            ctx.lineTo(x1 + bandW * 0.5, y1);
            ctx.lineTo(x1 - bandW * 0.5, y1);
            ctx.closePath();
            ctx.fill();

            // Crisp bright wavefront spark streaks
            ctx.globalAlpha = Math.min(0.95, env * 0.88);
            ctx.strokeStyle = '#FFFBEB';
            ctx.lineWidth = 2;
            for (let k = 0; k < 6; k++) {
              const frac = (k + 0.5) / 6;
              const kx = x0 + (x1 - x0) * frac + Math.sin(sw.seed + k * 3.1) * 14;
              const ky = y0 + (y1 - y0) * frac;
              ctx.beginPath();
              ctx.moveTo(kx, ky);
              ctx.lineTo(kx + 8, ky - 14);
              ctx.stroke();
            }
          } else {
            // Diagonal sweep descending top-left -> bottom-right
            const x0 = z.x + sweepOffset - bodyH * 0.45;
            const y0 = bodyTop;
            const x1 = x0 + bodyH * 0.45;
            const y1 = bodyBottom;
            if (!isChroma) {
              const swGrad = ctx.createLinearGradient(x0 - bandW * 0.5, y0, x0 + bandW * 0.5, y0);
              swGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
              swGrad.addColorStop(0.42, sw.color);
              swGrad.addColorStop(0.55, '#FFFFFF');
              swGrad.addColorStop(0.7, sw.accent);
              swGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
              ctx.globalAlpha = Math.min(0.62, env * 0.56);
              ctx.fillStyle = swGrad;
            } else {
              ctx.globalAlpha = Math.min(0.45, env * 0.4);
              ctx.fillStyle = sw.accent;
            }
            ctx.beginPath();
            ctx.moveTo(x0 - bandW * 0.5, y0);
            ctx.lineTo(x0 + bandW * 0.5, y0);
            ctx.lineTo(x1 + bandW * 0.5, y1);
            ctx.lineTo(x1 - bandW * 0.5, y1);
            ctx.closePath();
            ctx.fill();

            ctx.globalAlpha = Math.min(0.95, env * 0.88);
            ctx.strokeStyle = isChroma ? '#ECFEFF' : '#E0F2FE';
            ctx.lineWidth = 2;
            for (let k = 0; k < 6; k++) {
              const frac = (k + 0.5) / 6;
              const kx = x0 + (x1 - x0) * frac + Math.sin(sw.seed + k * 2.7) * 14;
              const ky = y0 + (y1 - y0) * frac;
              ctx.beginPath();
              ctx.moveTo(kx, ky);
              ctx.lineTo(kx + 8, ky + 14);
              ctx.stroke();
            }
          }
          ctx.restore();
        }

        ctx.restore();
      };

      // 1. BULL CAMP (Left — 🔥 买涨阵营(↑))
      {
        const z = zones.bull;
        const grad = ctx.createLinearGradient(z.x, z.y, z.x + z.w, z.y + z.h);
        grad.addColorStop(0, `rgba(255, 59, 78, ${bullPulse * 1.22})`);
        grad.addColorStop(1, `rgba(255, 59, 78, ${bullPulse * 0.38})`);
        drawRoundedRect(ctx, z.x, z.y, z.w, z.h, 14);
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.strokeStyle =
          snap.limitStatus.state === 'LIMIT_UP'
            ? '#FFD166'
            : 'rgba(255, 59, 78, 0.55)';
        ctx.lineWidth = snap.limitStatus.state === 'LIMIT_UP' ? 2.6 : 1.6;
        ctx.stroke();

        // Animated Waving Glow Rising Floor Arrows (▲▲)
        const arrowSpacing = 44;
        const risePx = ((now / 1000) * 42) % arrowSpacing;
        ctx.save();
        ctx.beginPath();
        drawRoundedRect(
          ctx,
          z.x + 2,
          z.y + ZONE_BODY_TOP_OFFSET,
          z.w - 4,
          Math.max(10, z.h - ZONE_BODY_TOP_OFFSET - 2),
          10
        );
        ctx.clip();
        const cols = [z.x + z.w * 0.3, z.x + z.w * 0.7];
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let ci = 0; ci < cols.length; ci++) {
          const cx = cols[ci];
          const colPhase = (risePx + ci * 22) % arrowSpacing;
          for (
            let cy = z.y + z.h + arrowSpacing - colPhase;
            cy >= z.y + ZONE_BODY_TOP_OFFSET - 8;
            cy -= arrowSpacing
          ) {
            const norm =
              (cy - (z.y + ZONE_BODY_TOP_OFFSET)) /
              Math.max(1, z.h - ZONE_BODY_TOP_OFFSET - 2);
            const fade = Math.sin(Math.max(0, Math.min(1, norm)) * Math.PI);
            if (fade <= 0.05) continue;
            const waveX = Math.sin(now / 380 + cy * 0.04 + ci) * 5;
            const arrowAlpha = fade * (0.18 + (buyRatio / 100) * 0.16);
            ctx.beginPath();
            ctx.moveTo(cx + waveX - 24, cy + 11);
            ctx.lineTo(cx + waveX, cy - 5);
            ctx.lineTo(cx + waveX + 24, cy + 11);
            if (!isChroma) {
              ctx.globalAlpha = arrowAlpha * 0.34;
              ctx.strokeStyle = '#FF3B4E';
              ctx.lineWidth = 7.2;
              ctx.stroke();
            }
            ctx.globalAlpha = arrowAlpha;
            ctx.strokeStyle = ci === 0 ? '#FF5C6C' : '#FFD166';
            ctx.lineWidth = 3;
            ctx.stroke();
          }
        }
        ctx.restore();

        // Dynamic Ambient Camp Energy Field (Rising Ember & Flame Heat-Aura + Expanding Floor Rings + Event Sweeps)
        const bullHeat = Math.min(
          1,
          (buyRatio / 100) * 0.85 + (campVfx.bullFeverActive ? feverIntensity * 0.35 + feverBeat * 0.25 : 0)
        );
        drawCampInteriorVfx('BULL', z, bullHeat, campVfx.bullSpeedMult, campVfx.bullRingActive);

        // Beat-Synced Pachinko LED Chase Border around BULL camp
        if (campVfx.bullLedActive) {
          drawPachinkoLedBorder(z, '#FF3B4E', '#FFD166', feverBeat);
        }

        drawZoneHeaderStrip(z, 'rgba(255, 77, 109, 0.58)');
        ctx.textBaseline = 'middle';
        ctx.font = '900 26px "PingFang SC", sans-serif';
        ctx.fillStyle = '#FF7A88';
        ctx.textAlign = 'left';
        ctx.fillText('🔥 买涨扣1', z.x + 12, z.y + ZONE_HEADER_CENTER_OFFSET, z.w - 92);
        ctx.font = '900 27px "Inter", "PingFang SC", sans-serif';
        ctx.fillStyle = '#FFF1F2';
        ctx.textAlign = 'right';
        ctx.fillText(
          `${snap.sentiment.bullCount}人`,
          z.x + z.w - 14,
          z.y + ZONE_HEADER_CENTER_OFFSET,
          84
        );

        // 0-viewer cold-start friendly CTA when BULL camp has 0 visible traders
        if (zoneCountsRef.current.BULL === 0) {
          const ctaText = snap.requireFollowToTrade
            ? '关注后发「1」买涨上车'
            : '直接发「1」买涨上车';
          const cx = z.x + z.w * 0.5;
          const cy = z.y + ZONE_BODY_TOP_OFFSET + (z.h - ZONE_BODY_TOP_OFFSET - 8) * 0.5;
          ctx.save();
          ctx.font = '900 21px "PingFang SC", sans-serif';
          const pw = Math.min(z.w - 14, textMeasurer.measure(ctx, ctaText) + 26);
          const ph = 50;
          drawRoundedRect(ctx, cx - pw / 2, cy - ph / 2, pw, ph, 14);
          ctx.fillStyle = isChroma ? '#450A15' : 'rgba(127, 29, 29, 0.82)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(255, 138, 149, 0.82)';
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.fillStyle = '#FFF1F2';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(ctaText, cx, cy + 0.5, pw - 16);
          ctx.restore();
        }

        // Bottom overflow pill when >24 traders crowd into BULL zone
        const bullOverflow = bullOverflowCountRef.current;
        if (bullOverflow > 0) {
          const pillText = `+${bullOverflow}人买涨`;
          const cx = z.x + z.w * 0.5;
          ctx.save();
          ctx.font = '900 16px "PingFang SC", sans-serif';
          const pw = Math.min(z.w - 14, textMeasurer.measure(ctx, pillText) + 24);
          const ph = 28;
          const px = cx - pw / 2;
          const py = z.y + z.h - ph - 6;
          drawRoundedRect(ctx, px, py, pw, ph, 14);
          ctx.fillStyle = isChroma ? '#5C101D' : 'rgba(127, 29, 29, 0.94)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(255, 209, 102, 0.82)';
          ctx.lineWidth = 1.3;
          ctx.stroke();
          ctx.fillStyle = '#FEF08A';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(pillText, cx, py + ph / 2 + 0.5, pw - 12);
          ctx.restore();
        }
      }

      // 2. BEAR CAMP (Middle — ⚡ 买跌阵营(↓), symmetric right next to 🔥 买涨阵营(↑)!)
      {
        const z = zones.bear;
        const grad = ctx.createLinearGradient(z.x + z.w, z.y, z.x, z.y + z.h);
        grad.addColorStop(0, `rgba(${bearRgb}, ${bearPulse * 1.22})`);
        grad.addColorStop(1, `rgba(${bearRgb}, ${bearPulse * 0.38})`);
        drawRoundedRect(ctx, z.x, z.y, z.w, z.h, 14);
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.strokeStyle =
          snap.limitStatus.state === 'LIMIT_DOWN'
            ? '#38BDF8'
            : `rgba(${bearRgb}, 0.55)`;
        ctx.lineWidth = snap.limitStatus.state === 'LIMIT_DOWN' ? 2.6 : 1.6;
        ctx.stroke();

        // Animated Pulsing Downward Glow Floor Arrows (▼▼)
        const arrowSpacing = 44;
        const fallPx = ((now / 1000) * 42) % arrowSpacing;
        ctx.save();
        ctx.beginPath();
        drawRoundedRect(
          ctx,
          z.x + 2,
          z.y + ZONE_BODY_TOP_OFFSET,
          z.w - 4,
          Math.max(10, z.h - ZONE_BODY_TOP_OFFSET - 2),
          10
        );
        ctx.clip();
        const cols = [z.x + z.w * 0.3, z.x + z.w * 0.7];
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let ci = 0; ci < cols.length; ci++) {
          const cx = cols[ci];
          const colPhase = (fallPx + ci * 22) % arrowSpacing;
          for (
            let cy = z.y + ZONE_BODY_TOP_OFFSET - 8 + colPhase;
            cy <= z.y + z.h + arrowSpacing;
            cy += arrowSpacing
          ) {
            const norm =
              (cy - (z.y + ZONE_BODY_TOP_OFFSET)) /
              Math.max(1, z.h - ZONE_BODY_TOP_OFFSET - 2);
            const fade = Math.sin(Math.max(0, Math.min(1, norm)) * Math.PI);
            if (fade <= 0.05) continue;
            const waveX = Math.sin(now / 380 + cy * 0.04 + ci) * 5;
            const arrowAlpha = fade * (0.18 + ((100 - buyRatio) / 100) * 0.16);
            ctx.beginPath();
            ctx.moveTo(cx + waveX - 24, cy - 11);
            ctx.lineTo(cx + waveX, cy + 5);
            ctx.lineTo(cx + waveX + 24, cy - 11);
            if (!isChroma) {
              ctx.globalAlpha = arrowAlpha * 0.34;
              ctx.strokeStyle = bearBright;
              ctx.lineWidth = 7.2;
              ctx.stroke();
            }
            ctx.globalAlpha = arrowAlpha;
            ctx.strokeStyle = ci === 0 ? bearBright : '#38BDF8';
            ctx.lineWidth = 3;
            ctx.stroke();
          }
        }
        ctx.restore();

        // Dynamic Ambient Camp Energy Field (Descending Plasma / Ice-Lightning Shards + Expanding Floor Rings + Event Sweeps)
        const bearChill = Math.min(
          1,
          ((100 - buyRatio) / 100) * 0.85 + (campVfx.bearFeverActive ? feverIntensity * 0.35 + feverBeat * 0.25 : 0)
        );
        drawCampInteriorVfx('BEAR', z, bearChill, campVfx.bearSpeedMult, campVfx.bearRingActive);

        // Beat-Synced Pachinko LED Chase Border around BEAR camp
        if (campVfx.bearLedActive) {
          drawPachinkoLedBorder(z, bearBright, '#38BDF8', feverBeat);
        }

        drawZoneHeaderStrip(z, `rgba(${bearRgb}, 0.58)`);
        ctx.textBaseline = 'middle';
        ctx.font = '900 26px "PingFang SC", sans-serif';
        ctx.fillStyle = bearBright;
        ctx.textAlign = 'left';
        ctx.fillText('⚡ 买跌扣2', z.x + 12, z.y + ZONE_HEADER_CENTER_OFFSET, z.w - 92);
        ctx.font = '900 27px "Inter", "PingFang SC", sans-serif';
        ctx.fillStyle = isChroma ? '#ECFEFF' : '#ECFDF5';
        ctx.textAlign = 'right';
        ctx.fillText(
          `${snap.sentiment.bearCount}人`,
          z.x + z.w - 14,
          z.y + ZONE_HEADER_CENTER_OFFSET,
          84
        );

        // 0-viewer cold-start friendly CTA when BEAR camp has 0 visible traders
        if (zoneCountsRef.current.BEAR === 0) {
          const ctaText = snap.requireFollowToTrade
            ? '关注后发「2」买跌上车'
            : '直接发「2」买跌上车';
          const cx = z.x + z.w * 0.5;
          const cy = z.y + ZONE_BODY_TOP_OFFSET + (z.h - ZONE_BODY_TOP_OFFSET - 8) * 0.5;
          ctx.save();
          ctx.font = '900 21px "PingFang SC", sans-serif';
          const pw = Math.min(z.w - 14, textMeasurer.measure(ctx, ctaText) + 26);
          const ph = 50;
          drawRoundedRect(ctx, cx - pw / 2, cy - ph / 2, pw, ph, 14);
          ctx.fillStyle = isChroma ? '#083344' : 'rgba(6, 78, 59, 0.82)';
          ctx.fill();
          ctx.strokeStyle = isChroma ? 'rgba(103, 232, 249, 0.85)' : 'rgba(94, 234, 212, 0.82)';
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.fillStyle = isChroma ? '#ECFEFF' : '#ECFDF5';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(ctaText, cx, cy + 0.5, pw - 16);
          ctx.restore();
        }

        // Bottom overflow pill when >24 traders crowd into BEAR zone
        const bearOverflow = bearOverflowCountRef.current;
        if (bearOverflow > 0) {
          const pillText = `+${bearOverflow}人买跌`;
          const cx = z.x + z.w * 0.5;
          ctx.save();
          ctx.font = '900 16px "PingFang SC", sans-serif';
          const pw = Math.min(z.w - 14, textMeasurer.measure(ctx, pillText) + 24);
          const ph = 28;
          const px = cx - pw / 2;
          const py = z.y + z.h - ph - 6;
          drawRoundedRect(ctx, px, py, pw, ph, 14);
          ctx.fillStyle = isChroma ? '#083344' : 'rgba(6, 78, 59, 0.94)';
          ctx.fill();
          ctx.strokeStyle = isChroma ? 'rgba(103, 232, 249, 0.85)' : 'rgba(94, 234, 212, 0.82)';
          ctx.lineWidth = 1.3;
          ctx.stroke();
          ctx.fillStyle = isChroma ? '#ECFEFF' : '#ECFDF5';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(pillText, cx, py + ph / 2 + 0.5, pw - 12);
          ctx.restore();
        }
      }

      // 2b. Live Electric Clash Seam Between BULL (Left) & BEAR (Middle)
      {
        const gapLeft = zones.bull.x + zones.bull.w;
        const gapRight = zones.bear.x;
        const clashX = (gapLeft + gapRight) * 0.5;
        const clashTop = zones.bull.y + 8;
        const clashBottom = zones.bull.y + zones.bull.h - 8;
        const clashH = Math.max(40, clashBottom - clashTop);
        const cb = clashBurstRef.current;
        const cbElapsed = now - cb.at;
        const clashBurst =
          cbElapsed >= 0 && cbElapsed < cb.durationMs
            ? cb.strength * (1 - cbElapsed / cb.durationMs)
            : 0;
        const clashBoost = Math.min(1, feverBeat * 0.65 + clashBurst * 0.85);
        const pulse = 0.68 + 0.32 * Math.sin(now / 170) + clashBoost * 0.35;

        ctx.save();
        // Dual-edge red-gold (left) <-> emerald/cyan (right) seam aura (strictly gated on !isChroma)
        if (!isChroma) {
          const edgeSpread = 6 + clashBoost * 6;
          const auraGrad = ctx.createLinearGradient(
            gapLeft - edgeSpread,
            0,
            gapRight + edgeSpread,
            0
          );
          auraGrad.addColorStop(0, 'rgba(255, 59, 78, 0)');
          auraGrad.addColorStop(0.28, `rgba(255, 59, 78, ${Math.min(0.65, 0.3 * pulse)})`);
          auraGrad.addColorStop(0.5, `rgba(255, 209, 102, ${Math.min(0.75, 0.44 * pulse)})`);
          auraGrad.addColorStop(0.72, `rgba(${bearRgb}, ${Math.min(0.65, 0.3 * pulse)})`);
          auraGrad.addColorStop(1, `rgba(${bearRgb}, 0)`);
          ctx.fillStyle = auraGrad;
          ctx.fillRect(
            gapLeft - edgeSpread,
            clashTop,
            gapRight - gapLeft + edgeSpread * 2,
            clashH
          );
        }

        // Base glowing energy rail along the seam
        const lineGrad = ctx.createLinearGradient(clashX, clashTop, clashX, clashBottom);
        lineGrad.addColorStop(0, 'rgba(255, 209, 102, 0)');
        lineGrad.addColorStop(0.1, `rgba(255, 209, 102, ${Math.min(1, 0.78 * pulse)})`);
        lineGrad.addColorStop(0.5, isChroma ? '#FFD166' : '#FFFBEB');
        lineGrad.addColorStop(0.9, `rgba(255, 209, 102, ${Math.min(1, 0.78 * pulse)})`);
        lineGrad.addColorStop(1, 'rgba(255, 209, 102, 0)');
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(clashX, clashTop);
        ctx.lineTo(clashX, clashBottom);
        if (!isChroma) {
          ctx.globalAlpha = 0.34;
          ctx.strokeStyle = '#FFD166';
          ctx.lineWidth = 7.5 + clashBoost * 4.5;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        ctx.strokeStyle = lineGrad;
        ctx.lineWidth = (isChroma ? 2.0 : 2.3) + clashBoost * 1.1;
        ctx.stroke();

        // Full-height animated jagged neon lightning arc crackling vertically along the seam (zero-GC)
        const arcSegs = 14;
        const amp = 2.8 + clashBoost * 3.2;
        const arcTick = Math.floor(now / 48);
        ctx.beginPath();
        for (let s = 0; s <= arcSegs; s++) {
          const t = s / arcSegs;
          const sy = clashTop + t * clashH;
          const env = Math.sin(t * Math.PI);
          const zig =
            s === 0 || s === arcSegs
              ? 0
              : Math.sin(arcTick * 2.13 + s * 3.77) * amp * env;
          if (s === 0) ctx.moveTo(clashX + zig, sy);
          else ctx.lineTo(clashX + zig, sy);
        }
        if (!isChroma) {
          ctx.globalAlpha = 0.28;
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 4.5 + clashBoost * 2.4;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        ctx.strokeStyle = isChroma ? '#FEF08A' : 'rgba(255, 251, 235, 0.95)';
        ctx.lineWidth = 1.45 + clashBoost * 0.9;
        ctx.stroke();

        // Pulsing glowing Clash Spark Core drifting vertically along the seam
        const coreY = clashTop + clashH * (0.2 + 0.6 * (0.5 + 0.5 * Math.sin(now / 740)));
        const coreR = 3.8 + Math.sin(now / 95) * 1.1 + clashBoost * 3.0;
        if (!isChroma) {
          // Left red-gold flare & right emerald/cyan flare flanking the core via GPU GlowSpriteAtlas
          glowAtlas.drawGlowOrb(ctx, clashX - 3, coreY, coreR * 3.6, '#FF5C6C', 0.78);
          glowAtlas.drawGlowOrb(ctx, clashX + 3, coreY, coreR * 3.6, bearBright, 0.78);
          glowAtlas.drawGlowOrb(
            ctx,
            clashX,
            coreY,
            coreR * (3.4 + clashBoost * 1.1),
            '#FFD166',
            0.88
          );
        }
        // White-hot core orb + deterministic mini radial spark ticks
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(clashX, coreY, coreR, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#FEF08A';
        ctx.lineWidth = 1.25;
        for (let sp = 0; sp < 6; sp++) {
          const ang = (now * 0.004 + (sp * Math.PI) / 3) % (Math.PI * 2);
          const r0 = coreR + 1.5;
          const r1 = coreR + 4.5 + clashBoost * 4.5;
          ctx.beginPath();
          ctx.moveTo(clashX + Math.cos(ang) * r0, coreY + Math.sin(ang) * r0);
          ctx.lineTo(clashX + Math.cos(ang) * r1, coreY + Math.sin(ang) * r1);
          ctx.stroke();
        }

        // Luminous spark beads gliding vertically along the clash seam
        for (let bi = 0; bi < 3; bi++) {
          const frac = (now * (0.00028 + bi * 0.00009) + bi * 0.37) % 1;
          const by = bi % 2 === 0 ? clashTop + frac * clashH : clashBottom - frac * clashH;
          const fade = Math.sin(frac * Math.PI);
          ctx.globalAlpha = Math.max(0.15, fade * (isChroma ? 0.95 : 0.88));
          ctx.fillStyle = bi === 0 ? '#FFFFFF' : bi === 1 ? '#FFD166' : '#FF8A95';
          ctx.beginPath();
          ctx.arc(clashX, by, bi === 0 ? 2.4 : 1.9, 0, Math.PI * 2);
          ctx.fill();
        }

        // Crisp glowing clash diamond pip aligned between 🔥 买涨阵营(↑) and ⚡ 买跌阵营(↓) headers
        const nodeY = zones.bull.y + ZONE_HEADER_CENTER_OFFSET;
        ctx.globalAlpha = 1;
        if (!isChroma) {
          glowAtlas.drawGlowOrb(ctx, clashX, nodeY, 13, '#FFD166', 0.82);
        }
        ctx.fillStyle = '#FFD166';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(clashX, nodeY - 5.5);
        ctx.lineTo(clashX + 4, nodeY);
        ctx.lineTo(clashX, nodeY + 5.5);
        ctx.lineTo(clashX - 4, nodeY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // 3. DELIVERY COOLDOWN ZONE (Top-Right — 🛵 送外卖中 · 黄袍加身)
      {
        const z = zones.rooftop;
        const hasDelivery = snap.sentiment.rooftopCount > 0;
        const deliveryGrad = ctx.createLinearGradient(z.x, z.y, z.x, z.y + z.h);
        deliveryGrad.addColorStop(
          0,
          hasDelivery ? 'rgba(66, 42, 8, 0.95)' : 'rgba(38, 28, 12, 0.88)'
        );
        deliveryGrad.addColorStop(1, 'rgba(18, 15, 10, 0.96)');
        drawRoundedRect(ctx, z.x, z.y, z.w, z.h, 12);
        ctx.fillStyle = deliveryGrad;
        ctx.fill();
        ctx.strokeStyle = hasDelivery
          ? 'rgba(250, 204, 21, 0.85)'
          : 'rgba(245, 158, 11, 0.45)';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Stylized Night-City Delivery Road + Golden Speed Streaks (黄袍加身外卖风)
        ctx.save();
        ctx.beginPath();
        drawRoundedRect(
          ctx,
          z.x + 2,
          z.y + ZONE_BODY_TOP_OFFSET,
          z.w - 4,
          Math.max(10, z.h - ZONE_BODY_TOP_OFFSET - 2),
          8
        );
        ctx.clip();

        // Subtle dark asphalt lane along bottom half
        const roadY = z.y + z.h * 0.65;
        ctx.fillStyle = 'rgba(28, 25, 23, 0.65)';
        ctx.fillRect(z.x, roadY, z.w, z.h - (roadY - z.y));

        // Animated scrolling golden road lane dashes
        const dashSpacing = 34;
        const dashW = 16;
        const dashOffset = (now * (hasDelivery ? 0.12 : 0.05)) % dashSpacing;
        ctx.fillStyle = hasDelivery ? 'rgba(250, 204, 21, 0.55)' : 'rgba(250, 204, 21, 0.28)';
        for (let dx = z.x + z.w + dashSpacing - dashOffset; dx >= z.x - dashW; dx -= dashSpacing) {
          ctx.fillRect(dx, roadY + (z.y + z.h - roadY) * 0.48, dashW, 3);
        }

        // Lively golden speed streaks rushing across 🛵 送外卖中
        const streakCount = hasDelivery ? 6 : 3;
        ctx.lineCap = 'round';
        for (let wIdx = 0; wIdx < streakCount; wIdx++) {
          const speed = 0.13 + wIdx * 0.025;
          const wx = z.x + z.w - (((now * speed + wIdx * 79) % (z.w + 90)) - 45);
          const wy =
            z.y +
            ZONE_BODY_TOP_OFFSET +
            4 +
            wIdx * ((z.h - ZONE_BODY_TOP_OFFSET - 8) / Math.max(1, streakCount));
          const gustLen = 30 + (wIdx % 2) * 18;
          const wGrad = ctx.createLinearGradient(wx - gustLen, wy, wx + gustLen, wy);
          wGrad.addColorStop(0, 'rgba(250, 204, 21, 0)');
          wGrad.addColorStop(0.45, hasDelivery ? 'rgba(250, 204, 21, 0.62)' : 'rgba(250, 204, 21, 0.3)');
          wGrad.addColorStop(1, 'rgba(254, 240, 138, 0)');
          ctx.strokeStyle = wGrad;
          ctx.lineWidth = hasDelivery ? 2.2 : 1.4;
          ctx.beginPath();
          ctx.moveTo(wx - gustLen, wy);
          ctx.lineTo(wx + gustLen, wy);
          ctx.stroke();
        }

        // Warm glowing amber city-light sparks
        const sparkCount = hasDelivery ? Math.min(26, 12 + snap.sentiment.rooftopCount * 3) : 8;
        for (let i = 0; i < sparkCount; i++) {
          const sx = z.x + z.w - ((i * 41 + now * (0.07 + (i % 3) * 0.018)) % z.w);
          const sy =
            z.y +
            ZONE_BODY_TOP_OFFSET +
            2 +
            ((i * 29 + Math.sin(now / 360 + i) * 6) %
              Math.max(20, z.h - ZONE_BODY_TOP_OFFSET - 4));
          const r = 1.4 + (i % 3) * 0.75;
          ctx.fillStyle =
            i % 2 === 0 ? 'rgba(254, 240, 138, 0.88)' : 'rgba(245, 158, 11, 0.72)';
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        // Bold Golden Delivery Header Strip (🛵 送外卖中 点赞加速 + N人)
        drawZoneHeaderStrip(z, hasDelivery ? 'rgba(250, 204, 21, 0.72)' : 'rgba(245, 158, 11, 0.48)');
        const blink = 0.84 + 0.16 * Math.sin(now / 260);
        ctx.save();
        const deliveryHeaderY = z.y + ZONE_HEADER_CENTER_OFFSET;
        ctx.textBaseline = 'middle';

        const deliveryCountLabel = `${snap.sentiment.rooftopCount}人`;
        ctx.font = '900 22px "Inter", "PingFang SC", sans-serif';
        const deliveryCountW = Math.min(72, textMeasurer.measure(ctx, deliveryCountLabel));
        ctx.fillStyle = '#FEF9C3';
        ctx.textAlign = 'right';
        ctx.fillText(deliveryCountLabel, z.x + z.w - 10, deliveryHeaderY, 72);

        const deliveryTitleLabel = '🛵 送外卖中';
        ctx.font = '900 23px "PingFang SC", sans-serif';
        const deliveryTitleW = Math.min(136, textMeasurer.measure(ctx, deliveryTitleLabel));
        ctx.fillStyle = hasDelivery
          ? `rgba(254, 240, 138, ${blink})`
          : '#FDE047';
        if (hasDelivery && !isChroma) {
          ctx.shadowColor = '#F59E0B';
          ctx.shadowBlur = 10;
        }
        ctx.textAlign = 'left';
        ctx.fillText(deliveryTitleLabel, z.x + 10, deliveryHeaderY, 136);

        const deliveryHintX = z.x + 10 + deliveryTitleW + 6;
        const deliveryHintMaxW = Math.max(
          54,
          z.x + z.w - 10 - deliveryCountW - 6 - deliveryHintX
        );
        ctx.shadowBlur = 0;
        ctx.font = '900 17px "PingFang SC", sans-serif';
        ctx.fillStyle = '#FED7AA';
        ctx.textAlign = 'left';
        ctx.fillText('点赞加速', deliveryHintX, deliveryHeaderY + 0.5, deliveryHintMaxW);
        ctx.restore();

        // Overflow pill when 🛵 送外卖中 holds more than displayed 1x4 cap
        const mtOverflow = rooftopOverflowCountRef.current;
        if (mtOverflow > 0) {
          const mtPill = `+${mtOverflow}人黄袍加身`;
          ctx.font = '900 16px "PingFang SC", sans-serif';
          const mpw = Math.min(z.w - 14, textMeasurer.measure(ctx, mtPill) + 22);
          const mph = 26;
          const mpx = z.x + z.w / 2 - mpw / 2;
          const mpy = z.y + z.h - mph - 4;
          drawRoundedRect(ctx, mpx, mpy, mpw, mph, 13);
          ctx.fillStyle = 'rgba(69, 26, 3, 0.94)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.8)';
          ctx.lineWidth = 1.1;
          ctx.stroke();
          ctx.fillStyle = '#FEF08A';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(mtPill, z.x + z.w / 2, mpy + mph / 2 + 0.5, mpw - 10);
        }
      }

      // 4. SPECTATOR SEAT (Bottom-Right — 👀 围观)
      {
        const z = zones.cash;
        drawRoundedRect(ctx, z.x, z.y, z.w, z.h, 14);
        ctx.fillStyle = isChroma ? '#101A30' : 'rgba(15, 23, 42, 0.54)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.34)';
        ctx.lineWidth = 1.35;
        ctx.stroke();

        const cx = z.x + z.w / 2;
        const cy = z.y + ZONE_BODY_TOP_OFFSET + (z.h - ZONE_BODY_TOP_OFFSET - 34) * 0.5;
        const r = Math.min(z.w * 0.3, (z.h - ZONE_BODY_TOP_OFFSET - 38) * 0.38);
        const radarPulse = 0.5 + 0.5 * Math.sin(now / 680);
        ctx.save();
        ctx.beginPath();
        drawRoundedRect(
          ctx,
          z.x + 2,
          z.y + ZONE_BODY_TOP_OFFSET,
          z.w - 4,
          Math.max(10, z.h - ZONE_BODY_TOP_OFFSET - 2),
          10
        );
        ctx.clip();
        ctx.strokeStyle = `rgba(56, 189, 248, ${0.14 + radarPulse * 0.12})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(16, r * (0.96 + radarPulse * 0.06)), 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([7, 6]);
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.28)';
        ctx.beginPath();
        ctx.arc(
          cx,
          cy,
          Math.max(10, r * 0.66),
          (now / 1300) % (Math.PI * 2),
          ((now / 1300) % (Math.PI * 2)) + Math.PI * 1.5
        );
        ctx.stroke();
        ctx.restore();

        drawZoneHeaderStrip(z, 'rgba(56, 189, 248, 0.52)');
        ctx.textBaseline = 'middle';
        const headerY = z.y + ZONE_HEADER_CENTER_OFFSET;
        const cashCountLabel = `${snap.sentiment.cashCount}人`;
        ctx.font = '900 22px "Inter", "PingFang SC", sans-serif';
        const cashCountW = Math.min(72, textMeasurer.measure(ctx, cashCountLabel));
        ctx.fillStyle = '#E0F2FE';
        ctx.textAlign = 'right';
        ctx.fillText(cashCountLabel, z.x + z.w - 10, headerY, 72);

        const cashTitleLabel = '👀 围观';
        ctx.font = '900 23px "PingFang SC", sans-serif';
        const cashTitleW = Math.min(94, textMeasurer.measure(ctx, cashTitleLabel));
        ctx.fillStyle = '#7DD3FC';
        ctx.textAlign = 'left';
        ctx.fillText(cashTitleLabel, z.x + 10, headerY, 94);

        const cashHintX = z.x + 10 + cashTitleW + 6;
        const cashHintMaxW = Math.max(54, z.x + z.w - 10 - cashCountW - 6 - cashHintX);
        ctx.font = '900 17px "PingFang SC", sans-serif';
        ctx.fillStyle = '#FEF08A';
        ctx.textAlign = 'left';
        ctx.fillText(
          snap.requireFollowToTrade ? '关注后发弹幕' : '发弹幕即开玩',
          cashHintX,
          headerY + 0.5,
          cashHintMaxW
        );

        const overflow = cashOverflowCountRef.current;
        const pillText = snap.requireFollowToTrade
          ? overflow > 0
            ? `+${overflow}人围观 · 点关注领1,000分上场`
            : '点关注领1,000分上场'
          : overflow > 0
            ? `+${overflow}人围观 · 发弹幕即送1,000分`
            : '首次发弹幕即送1,000分';
        ctx.font = '900 16px "PingFang SC", sans-serif';
        const pw = Math.min(z.w - 10, textMeasurer.measure(ctx, pillText) + 22);
        const ph = 28;
        const px = cx - pw / 2;
        const py = z.y + z.h - ph - 6;
        drawRoundedRect(ctx, px, py, pw, ph, 14);
        ctx.fillStyle = 'rgba(12, 74, 110, 0.94)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 209, 102, 0.7)';
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.fillStyle = '#FEF08A';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pillText, cx, py + ph / 2 + 0.5, pw - 10);
      }
    };

    const drawChibiTrader = (
      trader: TraderState,
      actor: ActorRuntime,
      rankNum: number | undefined,
      isDense: boolean,
      now: number,
      serverTime: number,
      zones: ReturnType<typeof getZoneRects>,
      fever: FeverPulseState
    ) => {
      const isRocket =
        actor.rocketStartAt > 0 && now - actor.rocketStartAt < actor.rocketDuration;
      const isParachute = now < actor.parachuteUntil;
      const isMountain = trader.onRooftop || trader.zone === 'ROOFTOP';
      const isCheering = !isMountain && now >= actor.cheerStartAt && now < actor.cheerUntil;
      const isShivering = !isMountain && now < actor.shiverUntil;

      const movingSpeed = Math.hypot(actor.tx - actor.x, actor.ty - actor.y);
      const isMoving = movingSpeed > 4 && !isRocket;
      // Lively rhythmic bouncy idle hops + joyous camp cheer leaps + BGM crowd beat dance + shiver tremor
      const bobAmp = isCheering ? 9.5 : isMoving ? 4.4 : 2.9;
      const bobPeriod = isCheering ? 82 : isMoving ? 90 : 205;
      const hopSin = Math.abs(Math.sin(now / bobPeriod + actor.hopPhase));
      const bob = hopSin * bobAmp;
      const { bgmHop, bgmGrooveSway, bgmGrooveDx } = computeActorBgmDanceMotion({
        zone: trader.zone,
        isMountain,
        isRocket,
        isParachute,
        fever,
        now,
        hopPhase: actor.hopPhase,
      });
      const shiverDx = isShivering ? Math.sin(now / 26 + actor.hopPhase * 3) * 2.6 : 0;
      const x = actor.x + shiverDx + bgmGrooveDx;
      const y = actor.y - bob - actor.jumpBoost - bgmHop;

      const scoreClass = resolveScoreClassTier(trader, rankNum);
      const scoreTier = scoreClass.tier;
      const archetype = resolveCharacterArchetype(trader.colorSeed);
      const giftScore = computeGiftDonorScore(trader);
      const isGiftDonor = giftScore > 0;
      const donorTier = resolveGiftDonorTier(trader);

      const isTop1 = rankNum === 1;
      const isTop3Rank = rankNum !== undefined && rankNum <= 3;
      const isRealViewer = !trader.isBot;
      const hasFansClub = trader.fansClubLit || trader.fansClubLevel > 0;
      const isSovereign = scoreTier === 4;
      const isArenaAce = scoreTier === 3;
      const isElite = scoreTier === 2;
      const isRookie = scoreTier === 0;
      const isCrownBoss = isSovereign || donorTier === 'VIP_DONOR' || isTop1;

      // Clear 5-tier scale hierarchy (0.90 -> 1.03 -> 1.13 -> 1.22 -> 1.30)
      const scale = isMountain
        ? 1.04
        : trader.zone === 'CASH'
          ? Math.min(1.16, scoreClass.scale)
          : scoreClass.scale;

      const swayTilt =
        isRocket || isParachute
          ? 0
          : Math.sin(now / (isCheering ? 130 : 320) + actor.hopPhase) *
              (isCheering ? 0.11 : 0.045) +
            bgmGrooveSway;

      ctx.save();
      ctx.translate(x, y);

      const isChroma = bg === 'chroma';
      const bearMain = isChroma ? '#06B6D4' : '#00D084';
      const bearBorder = isChroma ? '#67E8F9' : '#6EE7B7';

      // Spotlight cone restricted to Gift Donors, Sovereign/Top-3, or active highlight ONLY (gated on !isChroma)
      if (
        !isChroma &&
        (isGiftDonor || isSovereign || isTop3Rank || now < actor.highlightUntil) &&
        !isMountain
      ) {
        const zoneRect = getRectForZone(zones, trader.zone);
        const spotTopLocal = Math.max(-115, zoneRect.y + ZONE_BODY_TOP_OFFSET - 1 - y);
        if (spotTopLocal < -10) {
          const spotGrad = ctx.createLinearGradient(0, spotTopLocal, 0, 14);
          if (isRealViewer && !isGiftDonor && !isSovereign && !isTop3Rank) {
            spotGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
            spotGrad.addColorStop(0.55, 'rgba(56, 189, 248, 0.14)');
            spotGrad.addColorStop(1, 'rgba(255, 209, 102, 0.22)');
          } else {
            spotGrad.addColorStop(0, 'rgba(255, 209, 102, 0)');
            spotGrad.addColorStop(0.6, 'rgba(255, 209, 102, 0.16)');
            spotGrad.addColorStop(1, 'rgba(255, 209, 102, 0.3)');
          }
          ctx.fillStyle = spotGrad;
          ctx.beginPath();
          ctx.moveTo(-10, spotTopLocal);
          ctx.lineTo(10, spotTopLocal);
          ctx.lineTo(26 * scale, 12);
          ctx.lineTo(-26 * scale, 12);
          ctx.closePath();
          ctx.fill();
        }
      }

      // Parachute Canopy on arrival / return from Mountain
      if (isParachute) {
        const canopyColor = actor.parachuteGold
          ? '#FFD166'
          : trader.zone === 'BULL'
            ? '#FF3B4E'
            : '#38BDF8';
        ctx.save();
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.7)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(-15, -38);
        ctx.lineTo(-5, -15);
        ctx.moveTo(15, -38);
        ctx.lineTo(5, -15);
        ctx.moveTo(0, -40);
        ctx.lineTo(0, -16);
        ctx.stroke();

        ctx.fillStyle = canopyColor;
        ctx.beginPath();
        ctx.arc(0, -36, 18, Math.PI, 0);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.restore();
      }

      // Launch trail when knocked up to Mountain Cooldown
      if (isRocket) {
        ctx.save();
        ctx.fillStyle = '#38BDF8';
        ctx.beginPath();
        ctx.moveTo(-6, 10);
        ctx.lineTo(6, 10);
        ctx.lineTo(0, 28 + Math.random() * 9);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      ctx.scale(scale, scale);
      if (swayTilt !== 0) {
        ctx.rotate(swayTilt);
      }

      // Ground Shadow
      ctx.fillStyle = 'rgba(0, 0, 0, 0.48)';
      ctx.beginPath();
      ctx.ellipse(0, 12 + bob * 0.25, 12.5, 4.3, 0, 0, Math.PI * 2);
      ctx.fill();

      // Tier 4 Sovereign / VIP Donor Rotating Golden Holographic Dais under feet
      const showHoloDais =
        !isMountain &&
        (isSovereign ||
          donorTier === 'VIP_DONOR' ||
          ((trader.zone === 'BULL' || trader.zone === 'BEAR') && now < actor.highlightUntil));
      if (showHoloDais) {
        const useGoldDais = isSovereign || donorTier === 'VIP_DONOR' || isTop1;
        const holoPrimary = useGoldDais
          ? '#FFD166'
          : trader.zone === 'BULL'
            ? '#FF5C6C'
            : isChroma
              ? '#22D3EE'
              : '#34F5AE';
        const holoSecondary = useGoldDais
          ? '#FEF08A'
          : trader.zone === 'BULL'
            ? '#FFD166'
            : '#38BDF8';
        const holoFill = useGoldDais
          ? 'rgba(255, 209, 102, 0.18)'
          : trader.zone === 'BULL'
            ? 'rgba(255, 59, 78, 0.16)'
            : isChroma
              ? 'rgba(6, 182, 212, 0.16)'
              : 'rgba(0, 208, 132, 0.16)';
        const padY = 11.8;
        const rot = (now * 0.0024 + actor.hopPhase) % (Math.PI * 2);
        const pulse = 0.65 + 0.35 * Math.sin(now / 190 + actor.hopPhase);

        ctx.save();
        if (!isChroma) {
          ctx.fillStyle = holoFill;
          ctx.beginPath();
          ctx.ellipse(0, padY, 15.2, 5.2, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = holoSecondary;
        ctx.lineWidth = 1.25;
        ctx.globalAlpha = 0.68 + pulse * 0.25;
        ctx.beginPath();
        ctx.ellipse(0, padY, 13.4, 4.5, 0, 0, Math.PI * 2);
        ctx.stroke();

        const outerRx = 18.2;
        const outerRy = 6.2;
        const segBaseLw = useGoldDais ? 2.1 : 1.7;
        for (let seg = 0; seg < 3; seg++) {
          const aStart = rot + seg * ((Math.PI * 2) / 3);
          const aEnd = aStart + Math.PI * 0.42;
          ctx.beginPath();
          ctx.ellipse(0, padY, outerRx, outerRy, 0, aStart, aEnd);
          if (!isChroma) {
            ctx.globalAlpha = 0.28;
            ctx.strokeStyle = holoPrimary;
            ctx.lineWidth = segBaseLw * 2.8;
            ctx.stroke();
          }
          ctx.strokeStyle = holoPrimary;
          ctx.lineWidth = segBaseLw;
          ctx.globalAlpha = 0.82 + pulse * 0.18;
          ctx.stroke();

          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(
            Math.cos(aEnd) * outerRx,
            padY + Math.sin(aEnd) * outerRy,
            1.35,
            0,
            Math.PI * 2
          );
          ctx.fill();
        }
        ctx.restore();
      } else if (isArenaAce && !isMountain) {
        // Tier 3 Arena Ace: subtle radiant golden ground aura ring
        const pulse = 0.55 + 0.45 * Math.sin(now / 220 + actor.hopPhase);
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(0, 11.6, 15.8 + pulse * 1.4, 5.4 + pulse * 0.5, 0, 0, Math.PI * 2);
        if (!isChroma) {
          ctx.strokeStyle = '#FFD166';
          ctx.lineWidth = 4.2;
          ctx.globalAlpha = 0.22 + pulse * 0.12;
          ctx.stroke();
        }
        ctx.strokeStyle = '#FFD166';
        ctx.lineWidth = 1.65;
        ctx.globalAlpha = isChroma ? 0.9 : 0.62 + pulse * 0.28;
        ctx.stroke();
        ctx.restore();
      }

      // Subtle Live Viewer Cyan Ground Ring (coexists cleanly with score-tier dais/aura)
      if (isRealViewer && !isMountain) {
        const pulse = 0.55 + 0.45 * Math.sin(now / 190);
        ctx.save();
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = showHoloDais ? 1.5 : 1.9;
        ctx.globalAlpha = 0.72 + pulse * 0.24;
        ctx.beginPath();
        ctx.ellipse(
          0,
          11.6,
          showHoloDais ? 20.5 : 15.6 + pulse * 1.8,
          showHoloDais ? 7.0 : 5.5 + pulse * 0.7,
          0,
          0,
          Math.PI * 2
        );
        ctx.stroke();
        ctx.restore();
      } else if (!showHoloDais && !isArenaAce && (hasFansClub || isGiftDonor) && !isMountain) {
        ctx.save();
        ctx.strokeStyle = '#FFD166';
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = 0.68 + 0.25 * Math.sin(now / 200);
        ctx.beginPath();
        ctx.ellipse(0, 11.5, 14.8, 5.2, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Tier 3 Arena Ace: subtle radiant golden body aura ring
      if (isArenaAce && !isMountain) {
        const auraPulse = 0.5 + 0.5 * Math.sin(now / 260 + actor.hopPhase);
        ctx.save();
        if (!isChroma) {
          glowAtlas.drawGlowOrb(ctx, 0, -4.5, 22, '#FFD166', 0.16 + auraPulse * 0.12);
        }
        ctx.strokeStyle = isChroma
          ? '#F59E0B'
          : `rgba(255, 209, 102, ${(0.28 + auraPulse * 0.18).toFixed(3)})`;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(0, -4.5, 16.4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Tier 4 Top Score Sovereign: sleek clean flat-shaded cape silhouette behind shoulders
      if (isSovereign && !isMountain) {
        const wave = Math.sin(now / 145 + actor.hopPhase) * 2.2;
        const capeFill = isTop1 || donorTier === 'VIP_DONOR'
          ? '#B45309'
          : trader.zone === 'BEAR'
            ? isChroma
              ? '#0E7490'
              : '#065F46'
            : '#9F1239';
        ctx.save();
        ctx.fillStyle = capeFill;
        ctx.strokeStyle = '#FFD166';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(-7.5, -2.2);
        ctx.lineTo(7.5, -2.2);
        ctx.lineTo(12.2 + wave, 11.4);
        ctx.quadraticCurveTo(wave * 0.6, 13.0, -12.2 + wave, 11.4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        if (!isDense && Math.random() < 0.045) {
          spawnParticle(
            'ember',
            x + (Math.random() - 0.5) * 14,
            y + 4,
            (Math.random() - 0.5) * 0.35,
            -0.55 - Math.random() * 0.65,
            '#FFD166',
            2,
            22,
            -0.01
          );
        }
      }

      // Chibi Body / Jacket — 5-tier score class styling (clean flat-shaded, zero clutter)
      const bodyColor = isMountain
        ? '#475569'
        : isRookie
          ? '#2E3A4E'
          : trader.zone === 'BULL'
            ? isSovereign
              ? '#DC2626'
              : '#E6394D'
            : trader.zone === 'BEAR'
              ? bearMain
              : '#3B4A62';
      const bodyBorder = isMountain
        ? '#94A3B8'
        : isRookie
          ? trader.zone === 'BULL'
            ? '#9F4A56'
            : trader.zone === 'BEAR'
              ? isChroma
                ? '#2E7D8C'
                : '#2E7D63'
              : '#64748B'
          : isGiftDonor || isSovereign || isArenaAce || hasFansClub
            ? '#FFD166'
            : isElite
              ? '#FDE68A'
              : isRealViewer
                ? '#38BDF8'
                : trader.zone === 'BULL'
                  ? '#FF9AA4'
                  : trader.zone === 'BEAR'
                    ? bearBorder
                    : '#64748B';

      drawRoundedRect(ctx, -8.5, -2.5, 17, 13.5, 5.5);
      ctx.fillStyle = bodyColor;
      ctx.fill();
      ctx.strokeStyle = bodyBorder;
      ctx.lineWidth = isRookie
        ? 1.05
        : isSovereign || isArenaAce || isGiftDonor
          ? 1.9
          : isElite || isRealViewer || hasFansClub
            ? 1.65
            : 1.25;
      ctx.stroke();

      // Tier 1 Standard clean minimal center placket; Tier 2+ Silver-Gold V-trim + Diamond Chest Crest
      if (!isMountain && !isRookie) {
        if (scoreTier >= 2) {
          // Crisp silver-gold collar V-trim
          ctx.save();
          ctx.strokeStyle = scoreTier >= 3 ? '#FFD166' : '#FDE68A';
          ctx.lineWidth = scoreTier >= 3 ? 1.85 : 1.55;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(-5.4, -2.2);
          ctx.lineTo(0, 3.0);
          ctx.lineTo(5.4, -2.2);
          ctx.stroke();

          // Small glowing diamond chest crest
          if (!isChroma) {
            glowAtlas.drawGlowOrb(ctx, 0, 6.4, 7.5, '#FFD166', 0.65);
          }
          ctx.fillStyle = '#FEF08A';
          ctx.strokeStyle = '#D97706';
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.moveTo(0, 3.8);
          ctx.lineTo(2.7, 6.4);
          ctx.lineTo(0, 9.0);
          ctx.lineTo(-2.7, 6.4);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        } else {
          // Tier 1 Standard: neat subtle zip/shirt line
          ctx.strokeStyle = 'rgba(248, 250, 252, 0.35)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(0, -1.6);
          ctx.lineTo(0, 9.6);
          ctx.stroke();
        }

        // Archetype collar accents (GLASSES neat shirt collar / CAT_EAR minimal hoodie cords)
        if (archetype.id === 'GLASSES') {
          ctx.fillStyle = '#F8FAFC';
          ctx.beginPath();
          ctx.moveTo(-4.8, -2.4);
          ctx.lineTo(-0.7, -2.4);
          ctx.lineTo(-2.4, 1.4);
          ctx.closePath();
          ctx.moveTo(4.8, -2.4);
          ctx.lineTo(0.7, -2.4);
          ctx.lineTo(2.4, 1.4);
          ctx.closePath();
          ctx.fill();
        } else if (archetype.id === 'CAT_EAR' && scoreTier === 1) {
          ctx.fillStyle = '#F8FAFC';
          ctx.beginPath();
          ctx.arc(-2.6, 1.2, 1.0, 0, Math.PI * 2);
          ctx.arc(2.6, 1.2, 1.0, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Tier 3 Arena Ace & Tier 4 Sovereign: Golden Shoulder Epaulets
      if (!isMountain && scoreTier >= 3) {
        ctx.save();
        ctx.fillStyle = '#F59E0B';
        ctx.strokeStyle = '#FEF08A';
        ctx.lineWidth = 1.05;
        drawRoundedRect(ctx, -11.4, -3.1, 4.9, 3.4, 1.6);
        ctx.fill();
        ctx.stroke();
        drawRoundedRect(ctx, 6.5, -3.1, 4.9, 3.4, 1.6);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // Head / Avatar Circle
      const headY = -12;
      const headR = 10.6;
      const avatarImg = getCachedAvatar(trader.avatarUrl);
      const showArchetype = !isMountain && !isRookie;

      // Back-layer Archetype Framing (CAT_EAR ears & HEADPHONES band sit cleanly behind/around head rim)
      if (showArchetype && archetype.id === 'CAT_EAR') {
        const earOuter =
          trader.zone === 'BULL'
            ? '#B91C1C'
            : trader.zone === 'BEAR'
              ? isChroma
                ? '#0E7490'
                : '#047857'
              : '#334155';
        const earInner =
          scoreTier >= 3 ? '#FDE68A' : trader.zone === 'BULL' ? '#FDA4AF' : '#67E8F9';
        ctx.save();
        ctx.lineJoin = 'round';
        ctx.fillStyle = earOuter;
        ctx.strokeStyle = bodyBorder;
        ctx.lineWidth = 1.1;
        // Left ear
        ctx.beginPath();
        ctx.moveTo(-8.4, headY - 5.6);
        ctx.lineTo(-9.8, headY - 15.2);
        ctx.lineTo(-2.2, headY - 9.8);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Right ear
        ctx.beginPath();
        ctx.moveTo(8.4, headY - 5.6);
        ctx.lineTo(9.8, headY - 15.2);
        ctx.lineTo(2.2, headY - 9.8);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Soft inner triangles
        ctx.fillStyle = earInner;
        ctx.beginPath();
        ctx.moveTo(-7.2, headY - 7.1);
        ctx.lineTo(-8.4, headY - 12.8);
        ctx.lineTo(-3.9, headY - 9.6);
        ctx.closePath();
        ctx.moveTo(7.2, headY - 7.1);
        ctx.lineTo(8.4, headY - 12.8);
        ctx.lineTo(3.9, headY - 9.6);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else if (showArchetype && archetype.id === 'HEADPHONES') {
        const hpAccent =
          scoreTier >= 3
            ? '#FFD166'
            : trader.zone === 'BULL'
              ? '#FF6B7B'
              : isChroma
                ? '#22D3EE'
                : '#38BDF8';
        ctx.save();
        ctx.strokeStyle = '#1E293B';
        ctx.lineWidth = 3.0;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, headY, headR + 2.0, Math.PI * 1.07, Math.PI * 1.93);
        ctx.stroke();
        ctx.strokeStyle = hpAccent;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.arc(0, headY, headR + 2.0, Math.PI * 1.14, Math.PI * 1.86);
        ctx.stroke();
        ctx.restore();
      }

      if (avatarImg) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, headY, headR, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(avatarImg, -headR, headY - headR, headR * 2, headR * 2);
        ctx.restore();
      } else {
        const skin = SKIN_PALETTE[Math.abs(trader.colorSeed) % SKIN_PALETTE.length];
        const hair = HAIR_PALETTE[Math.abs(trader.colorSeed >> 3) % HAIR_PALETTE.length];

        ctx.fillStyle = skin;
        ctx.beginPath();
        ctx.arc(0, headY, headR, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = hair;
        ctx.beginPath();
        ctx.arc(0, headY - 1.5, headR, Math.PI * 1.05, Math.PI * 1.95);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#0F172A';
        if (isMountain) {
          ctx.strokeStyle = '#0F172A';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(-5, headY - 1);
          ctx.lineTo(-2.5, headY + 1.5);
          ctx.moveTo(-2.5, headY - 1);
          ctx.lineTo(-5, headY + 1.5);
          ctx.moveTo(2.5, headY - 1);
          ctx.lineTo(5, headY + 1.5);
          ctx.moveTo(5, headY - 1);
          ctx.lineTo(2.5, headY + 1.5);
          ctx.stroke();
        } else if (isCheering || trader.roundRoi > 0.08) {
          ctx.strokeStyle = '#0F172A';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(-3.6, headY + 0.8, 2.2, Math.PI * 1.15, Math.PI * 1.85);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(3.6, headY + 0.8, 2.2, Math.PI * 1.15, Math.PI * 1.85);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(-3.6, headY + 0.2, 1.6, 0, Math.PI * 2);
          ctx.arc(3.6, headY + 0.2, 1.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Celebratory Cheer Wave Arms + Sparkling Glow Aura when winning camp cheers!
      if (isCheering) {
        const armWave = Math.sin(now / 65 + actor.hopPhase) * 3.5;
        ctx.save();
        ctx.strokeStyle = trader.zone === 'BULL' ? '#FFD166' : bearBorder;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-8, -1);
        ctx.lineTo(-14.5, -10 + armWave);
        ctx.moveTo(8, -1);
        ctx.lineTo(14.5, -10 - armWave);
        ctx.stroke();

        ctx.strokeStyle =
          trader.zone === 'BULL'
            ? 'rgba(255, 209, 102, 0.8)'
            : `rgba(${isChroma ? '103, 232, 249' : '52, 245, 174'}, 0.8)`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, -6, 17 + hopSin * 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Comic Blue Sweat Drop when losing camp shivers!
      if (isShivering) {
        const dropSlide = ((now / 360 + actor.hopPhase) % 1) * 5.5;
        const dx = 9.5;
        const dy = headY - 6 + dropSlide;
        ctx.save();
        ctx.fillStyle = '#38BDF8';
        ctx.strokeStyle = '#E0F2FE';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(dx, dy - 4.2);
        ctx.quadraticCurveTo(dx + 3.2, dy + 0.5, dx, dy + 2.8);
        ctx.quadraticCurveTo(dx - 3.2, dy + 0.5, dx, dy - 4.2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // Head Ring Border (scales smoothly by 5-tier score class + real viewer / donor highlights)
      ctx.strokeStyle = isMountain
        ? '#94A3B8'
        : isGiftDonor || isSovereign || isArenaAce || hasFansClub
          ? '#FFD166'
          : isElite
            ? isRealViewer
              ? '#38BDF8'
              : '#FDE68A'
            : isRealViewer
              ? '#38BDF8'
              : isRookie
                ? '#64748B'
                : trader.zone === 'BULL'
                  ? '#FF3B4E'
                  : trader.zone === 'BEAR'
                    ? bearMain
                    : '#94A3B8';
      ctx.lineWidth = isRookie
        ? 1.1
        : isGiftDonor || isSovereign || isArenaAce || hasFansClub
          ? 2.3
          : isElite || isRealViewer
            ? 2.0
            : 1.5;
      ctx.beginPath();
      ctx.arc(0, headY, headR, 0, Math.PI * 2);
      ctx.stroke();

      // 6 Clean Minimalist Character Archetypes (face-safe for real Douyin avatars!)
      if (showArchetype) {
        if (archetype.id === 'SHADES') {
          ctx.save();
          const frameCol = scoreTier >= 2 ? '#FFD166' : '#CBD5E1';
          if (avatarImg) {
            // Perched neatly atop forehead rim so real Douyin avatar face stays 100% clear
            const sy = headY - headR - 1.6;
            ctx.fillStyle = '#0B1120';
            ctx.strokeStyle = frameCol;
            ctx.lineWidth = 0.9;
            drawRoundedRect(ctx, -6.2, sy, 5.4, 3.1, 1.0);
            ctx.fill();
            ctx.stroke();
            drawRoundedRect(ctx, 0.8, sy, 5.4, 3.1, 1.0);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = frameCol;
            ctx.fillRect(-0.9, sy + 1.0, 1.8, 0.9);
            ctx.strokeStyle = 'rgba(255,255,255,0.65)';
            ctx.lineWidth = 0.85;
            ctx.beginPath();
            ctx.moveTo(-5.0, sy + 2.4);
            ctx.lineTo(-3.1, sy + 0.6);
            ctx.moveTo(2.0, sy + 2.4);
            ctx.lineTo(3.9, sy + 0.6);
            ctx.stroke();
          } else {
            const sy = headY - 2.4;
            ctx.fillStyle = '#0B1120';
            ctx.strokeStyle = frameCol;
            ctx.lineWidth = 0.95;
            drawRoundedRect(ctx, -7.8, sy, 6.7, 4.1, 1.2);
            ctx.fill();
            ctx.stroke();
            drawRoundedRect(ctx, 1.1, sy, 6.7, 4.1, 1.2);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = frameCol;
            ctx.fillRect(-1.2, sy + 1.3, 2.4, 1.0);
            // Subtle crisp white specular slash across each dark lens
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.68)';
            ctx.lineWidth = 1.0;
            ctx.beginPath();
            ctx.moveTo(-6.3, sy + 3.3);
            ctx.lineTo(-4.1, sy + 0.8);
            ctx.moveTo(2.6, sy + 3.3);
            ctx.lineTo(4.8, sy + 0.8);
            ctx.stroke();
          }
          ctx.restore();
        } else if (archetype.id === 'HEADPHONES') {
          const hpAccent =
            scoreTier >= 3
              ? '#FFD166'
              : trader.zone === 'BULL'
                ? '#FF6B7B'
                : isChroma
                  ? '#22D3EE'
                  : '#38BDF8';
          ctx.save();
          ctx.fillStyle = '#0F172A';
          ctx.strokeStyle = hpAccent;
          ctx.lineWidth = 1.0;
          // Left & right sleek ear cups
          drawRoundedRect(ctx, -headR - 2.3, headY - 3.6, 3.5, 7.2, 1.6);
          ctx.fill();
          ctx.stroke();
          drawRoundedRect(ctx, headR - 1.2, headY - 3.6, 3.5, 7.2, 1.6);
          ctx.fill();
          ctx.stroke();
          // Crisp neon accent bar inside each cup
          ctx.fillStyle = hpAccent;
          ctx.fillRect(-headR - 1.0, headY - 1.8, 1.1, 3.6);
          ctx.fillRect(headR - 0.1, headY - 1.8, 1.1, 3.6);
          ctx.restore();
        } else if (archetype.id === 'CAP') {
          const capFill =
            scoreTier >= 3
              ? '#B45309'
              : trader.zone === 'BULL'
                ? '#B91C1C'
                : trader.zone === 'BEAR'
                  ? isChroma
                    ? '#0E7490'
                    : '#047857'
                  : '#334155';
          const capTrim = scoreTier >= 2 ? '#FDE68A' : '#E2E8F0';
          const brimY = avatarImg ? headY - headR * 0.72 : headY - headR * 0.46;
          ctx.save();
          // Clean flat-shaded cap dome
          ctx.fillStyle = capFill;
          ctx.strokeStyle = capTrim;
          ctx.lineWidth = 1.0;
          ctx.beginPath();
          ctx.arc(0, headY - 1.5, headR + 0.6, Math.PI * 1.12, Math.PI * 1.88);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          // Subtle visor brim sweeping right
          ctx.fillStyle = '#0F172A';
          ctx.beginPath();
          ctx.moveTo(-headR * 0.88, brimY);
          ctx.quadraticCurveTo(2.5, brimY - 2.2, headR + 3.4, brimY + 0.7);
          ctx.quadraticCurveTo(2.5, brimY + 2.0, -headR * 0.88, brimY + 1.4);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = capTrim;
          ctx.lineWidth = 0.85;
          ctx.stroke();
          // Tiny top cap button pip
          ctx.fillStyle = capTrim;
          ctx.beginPath();
          ctx.arc(0, headY - headR - 1.6, 1.35, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else if (archetype.id === 'GLASSES') {
          ctx.save();
          const frameCol = scoreTier >= 2 ? '#FDE68A' : '#E2E8F0';
          ctx.strokeStyle = frameCol;
          ctx.lineWidth = 1.25;
          if (avatarImg) {
            // Perched neatly atop head rim so real Douyin avatar face stays 100% clear
            const gy = headY - headR - 0.8;
            ctx.fillStyle = 'rgba(226, 232, 240, 0.22)';
            ctx.beginPath();
            ctx.arc(-3.2, gy, 2.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(3.2, gy, 2.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(-1.0, gy);
            ctx.lineTo(1.0, gy);
            ctx.stroke();
          } else {
            const gy = headY + 0.3;
            ctx.fillStyle = 'rgba(226, 232, 240, 0.16)';
            ctx.beginPath();
            ctx.arc(-3.9, gy, 3.05, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(3.9, gy, 3.05, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(-0.85, gy - 0.1);
            ctx.lineTo(0.85, gy - 0.1);
            ctx.stroke();
          }
          ctx.restore();
        } else if (archetype.id === 'HEADBAND') {
          const bandCol =
            scoreTier >= 3
              ? '#F59E0B'
              : trader.zone === 'BULL'
                ? '#DC2626'
                : trader.zone === 'BEAR'
                  ? isChroma
                    ? '#0284C7'
                    : '#059669'
                  : '#2563EB';
          const bandY = avatarImg ? headY - headR * 0.78 : headY - headR * 0.56;
          const tailWave = Math.sin(now / 195 + actor.hopPhase) * 1.8;
          ctx.save();
          // Trailing ribbon notches fluttering off right side
          ctx.fillStyle = bandCol;
          ctx.strokeStyle = '#FEF08A';
          ctx.lineWidth = 0.75;
          ctx.beginPath();
          ctx.moveTo(headR - 1.2, bandY + 0.2);
          ctx.lineTo(headR + 6.4, bandY - 2.2 + tailWave);
          ctx.lineTo(headR + 5.0, bandY + 0.8 + tailWave);
          ctx.lineTo(headR - 1.0, bandY + 2.0);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(headR - 1.2, bandY + 1.4);
          ctx.lineTo(headR + 5.6, bandY + 3.4 + tailWave * 0.8);
          ctx.lineTo(headR + 3.9, bandY + 4.8 + tailWave * 0.8);
          ctx.lineTo(headR - 1.2, bandY + 2.6);
          ctx.closePath();
          ctx.fill();

          // Sleek curved forehead band
          ctx.strokeStyle = bandCol;
          ctx.lineWidth = 2.7;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(-headR * 0.84, bandY + 1.1);
          ctx.quadraticCurveTo(0, bandY - 1.4, headR * 0.84, bandY + 1.1);
          ctx.stroke();

          // Minimal center diamond emblem on headband
          ctx.fillStyle = '#FEF08A';
          ctx.beginPath();
          ctx.moveTo(0, bandY - 1.9);
          ctx.lineTo(1.9, bandY - 0.1);
          ctx.lineTo(0, bandY + 1.7);
          ctx.lineTo(-1.9, bandY - 0.1);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }

      // Gift Donor Distinct Visual Treatment: Warm Glowing Golden Double-Star Halo Ring around avatar!
      if (isGiftDonor && !isMountain) {
        const starPulse = 0.65 + 0.35 * Math.sin(now / 260 + actor.hopPhase);
        ctx.save();
        if (!isChroma) {
          glowAtlas.drawGlowOrb(ctx, 0, headY, headR + 11, '#FFD166', 0.32 + starPulse * 0.14);
        }
        // Inner golden halo ring
        ctx.strokeStyle = '#FFD166';
        ctx.lineWidth = 1.65;
        ctx.beginPath();
        ctx.arc(0, headY, headR + 2.3, 0, Math.PI * 2);
        ctx.stroke();
        // Outer golden halo ring (crisp solid in chroma, warm glowing in dark/transparent)
        ctx.strokeStyle = isChroma ? '#F59E0B' : 'rgba(255, 209, 102, 0.82)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(0, headY, headR + 4.9, 0, Math.PI * 2);
        ctx.stroke();

        // Double twinkling 4-point gold stars anchored cleanly on opposite points of the outer halo
        const starAng1 = -Math.PI * 0.78 + Math.sin(now / 950 + actor.hopPhase) * 0.14;
        const starAng2 = starAng1 + Math.PI;
        const starR = headR + 4.9;
        for (const ang of [starAng1, starAng2]) {
          const sx = Math.cos(ang) * starR;
          const sy = headY + Math.sin(ang) * starR;
          if (!isChroma) {
            glowAtlas.drawGlowOrb(ctx, sx, sy, 6.2, '#FFD166', 0.72);
          }
          drawFourPointStar(ctx, sx, sy, 3.1 + starPulse * 0.8, 1.1);
          ctx.fillStyle = '#FFFBEB';
          ctx.fill();
          ctx.strokeStyle = '#F59E0B';
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
        ctx.restore();
      } else if (hasFansClub && !isMountain) {
        // Secondary outer golden halo frame for lit FansClub members (粉丝团金框)
        ctx.save();
        if (!isChroma) {
          glowAtlas.drawGlowOrb(ctx, 0, headY, headR + 8, '#FFD700', 0.24);
        }
        ctx.strokeStyle = isChroma ? '#FFD166' : 'rgba(255, 215, 0, 0.72)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(0, headY, headR + 2.6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Gift Shield Blue Protective Aura Ring (护盾蓝圈)
      if (trader.hasGiftShield && !isMountain) {
        const shieldPulse = 0.6 + 0.4 * Math.sin(now / 210 + actor.hopPhase);
        ctx.save();
        if (!isChroma) {
          glowAtlas.drawGlowOrb(ctx, 0, -6, 26, '#38BDF8', 0.22 + shieldPulse * 0.12);
        }
        ctx.strokeStyle = isChroma
          ? '#38BDF8'
          : `rgba(56, 189, 248, ${0.65 + shieldPulse * 0.3})`;
        ctx.fillStyle = 'rgba(56, 189, 248, 0.08)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(0, -6, 19.8, 0, Math.PI * 2);
        if (!isChroma) ctx.fill();
        ctx.stroke();

        // Compact blue shield crest pip at top-left
        ctx.fillStyle = '#0EA5E9';
        ctx.strokeStyle = '#E0F2FE';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(-14, -22);
        ctx.lineTo(-9, -20.5);
        ctx.lineTo(-9.5, -15.5);
        ctx.lineTo(-14, -13);
        ctx.lineTo(-18.5, -15.5);
        ctx.lineTo(-19, -20.5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // Headgear: Cozy Mountain Beanie when cooling down, Floating Crown for Tier 4 Sovereign, Green Sprout Leaf for Tier 0 Rookie
      if (isMountain) {
        ctx.fillStyle = '#38BDF8';
        ctx.strokeStyle = '#E0F2FE';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(0, headY - 4, headR * 0.92, Math.PI * 1.05, Math.PI * 1.95);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(0, headY - headR - 3.5, 2.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (isSovereign) {
        const crownY = headY - headR - 5.2 - Math.sin(now / 260 + actor.hopPhase) * 1.5;
        ctx.save();
        if (!isChroma) {
          glowAtlas.drawGlowOrb(ctx, 0, crownY - 4, 12, '#FFD166', 0.45);
        }
        ctx.fillStyle = '#FFD166';
        ctx.strokeStyle = '#B45309';
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.moveTo(-7.2, crownY);
        ctx.lineTo(-8.2, crownY - 6.8);
        ctx.lineTo(-3.2, crownY - 3.4);
        ctx.lineTo(0, crownY - 8.8);
        ctx.lineTo(3.2, crownY - 3.4);
        ctx.lineTo(8.2, crownY - 6.8);
        ctx.lineTo(7.2, crownY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Tiny royal jewel pip on crown
        ctx.fillStyle = trader.zone === 'BEAR' ? '#38BDF8' : '#FF3B4E';
        ctx.beginPath();
        ctx.arc(0, crownY - 2.6, 1.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (isRookie) {
        const sway = Math.sin(now / 240 + actor.hopPhase) * 1.8;
        const sproutCol = isChroma ? '#14B8A6' : '#4ADE80';
        ctx.save();
        ctx.strokeStyle = sproutCol;
        ctx.lineWidth = 1.65;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(0, headY - headR);
        ctx.quadraticCurveTo(sway * 0.5, headY - headR - 4.8, sway, headY - headR - 7.8);
        ctx.stroke();
        ctx.fillStyle = sproutCol;
        ctx.beginPath();
        ctx.ellipse(sway - 3.4, headY - headR - 7.8, 3.8, 2.1, -0.45, 0, Math.PI * 2);
        ctx.ellipse(sway + 3.4, headY - headR - 7.8, 3.8, 2.1, 0.45, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Crisp Floating Tier-Appropriate Donor Emblem top-right of avatar (👑 VIP Donor / 🎁 Supporter)
      if (isGiftDonor && !isMountain) {
        const embX = headR + 3.6;
        const embY = headY - headR + 1.2 + Math.sin(now / 320 + actor.hopPhase) * 0.9;
        const embR = 6.2;
        ctx.save();
        if (!isChroma) {
          glowAtlas.drawGlowOrb(ctx, embX, embY, embR * 2.1, '#FFD166', 0.52);
        }
        ctx.fillStyle = isChroma ? '#451A03' : 'rgba(69, 26, 3, 0.96)';
        ctx.strokeStyle = '#FFD166';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(embX, embY, embR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.font = '900 8.5px "Apple Color Emoji", "PingFang SC", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(donorTier === 'VIP_DONOR' ? '👑' : '🎁', embX, embY + 0.6);
        ctx.restore();
      }

      // Compact FansClub Gold Badge Pip (shifts cleanly below donor emblem when isGiftDonor so zero overlap!)
      if (hasFansClub && !isMountain) {
        const badgeText = trader.fansClubLevel > 0 ? `粉${trader.fansClubLevel}` : '★粉';
        ctx.font = '900 8px "PingFang SC", sans-serif';
        const bw = textMeasurer.measure(ctx, badgeText) + 6;
        const bx = isGiftDonor ? headR + 1.5 : 7;
        const by = isGiftDonor ? headY - 1.5 : -23.5;
        drawRoundedRect(ctx, bx, by, bw, 11.5, 4);
        ctx.fillStyle = '#F59E0B';
        ctx.fill();
        ctx.strokeStyle = '#FEF08A';
        ctx.lineWidth = 0.9;
        ctx.stroke();
        ctx.fillStyle = '#0B1020';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, bx + bw / 2, by + 6);
      }

      ctx.restore();

      // Live Per-Character Mountain Cooldown Countdown Pill (e.g. `❄️ 38s`, strictly below frosted header strip!)
      if (isMountain) {
        const targetEnd =
          trader.cooldownUntil && trader.cooldownUntil > 0
            ? trader.cooldownUntil
            : trader.reviveReadyAt ?? 0;
        const remSec = Math.max(0, Math.ceil((targetEnd - serverTime) / 1000));
        const cdLabel = remSec > 0 ? `❄️ ${remSec}s` : '✨ 返场';

        ctx.font = '900 15.5px "Inter", "PingFang SC", monospace';
        const cw = textMeasurer.measure(ctx, cdLabel) + 14;
        const ch = 23;
        const cx = Math.max(
          zones.rooftop.x + 4,
          Math.min(zones.rooftop.x + zones.rooftop.w - cw - 4, x - cw / 2)
        );
        const cy = Math.max(zones.rooftop.y + ZONE_BODY_TOP_OFFSET + 1, y - 24 * scale - ch);
        drawRoundedRect(ctx, cx, cy, cw, ch, 7);
        ctx.fillStyle = remSec > 0 ? 'rgba(8, 47, 73, 0.94)' : 'rgba(245, 158, 11, 0.94)';
        ctx.fill();
        ctx.strokeStyle = remSec > 0 ? '#7DD3FC' : '#FEF08A';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = remSec > 0 ? '#E0F2FE' : '#0B1020';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(cdLabel, cx + cw / 2, cy + ch / 2 + 0.5);
      }

      return {
        x,
        y,
        scale,
        scoreTier,
        isGiftDonor,
        giftScore,
        donorTier,
        isCrownBoss,
        isRealViewer,
        hasFansClub,
        isMountain,
      };
    };

    const render = (now: number) => {
      if (isDocumentHidden()) {
        rafId = window.requestAnimationFrame(render);
        return;
      }
      const snap = snapshotRef.current;
      const zones = getZoneRects(width, height);
      const fever = getFeverPulseRef.current?.() ?? IDLE_FEVER_PULSE;
      syncActors(snap, now);

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      drawArenaFloor(snap, now);

      // Clip ALL floor actors, beams, particles, bubbles & popups strictly inside active floor (0..zones.usableW)
      // so Douyin right-rail stays 100% alpha=0 in transparent mode and pure #00FF00 in chroma mode!
      ctx.save();
      ctx.beginPath();
      if (bg === 'transparent' || bg === 'chroma') {
        drawRoundedRect(ctx, 1, 1, zones.usableW - 2, height - 2, 11);
      } else {
        ctx.rect(0, 0, zones.usableW, height);
      }
      ctx.clip();

      // Update actor positions
      const actors = actorsRef.current;
      for (const actor of actors.values()) {
        if (actor.rocketStartAt > 0) {
          const t = (now - actor.rocketStartAt) / actor.rocketDuration;
          if (t >= 1) {
            actor.rocketStartAt = 0;
            actor.x = actor.tx;
            actor.y = actor.ty;
          } else {
            const ease = 1 - Math.pow(1 - t, 3);
            const arc = Math.sin(t * Math.PI) * 135;
            actor.x = actor.rocketFromX + (actor.tx - actor.rocketFromX) * ease;
            actor.y = actor.rocketFromY + (actor.ty - actor.rocketFromY) * ease - arc;
            if (Math.random() < 0.65) {
              spawnParticle(
                'spark',
                actor.x,
                actor.y + 8,
                (Math.random() - 0.5) * 1.5,
                1.5 + Math.random() * 1.5,
                Math.random() > 0.5 ? '#7DD3FC' : '#FFD166',
                2.5,
                22,
                0.04
              );
            }
          }
        } else {
          const isParachute = now < actor.parachuteUntil;
          const { lerpX, lerpY, isZoneDash } = computeActorMoveLerp({
            isBot: actor.isBot,
            isParachute,
            zoneDashUntil: actor.zoneDashUntil,
            now,
          });
          const dx = actor.tx - actor.x;
          const dy = actor.ty - actor.y;
          if (Math.abs(dx) < 0.35 && Math.abs(dy) < 0.35) {
            actor.x = actor.tx;
            actor.y = actor.ty;
            if (isZoneDash) {
              actor.zoneDashUntil = 0;
            }
          } else {
            actor.x += dx * lerpX;
            actor.y += dy * lerpY;
            if (isZoneDash && Math.hypot(actor.tx - actor.x, actor.ty - actor.y) < 1.5) {
              actor.zoneDashUntil = 0;
            }
          }
        }

        if (actor.jumpBoost > 0.1) {
          actor.jumpBoost *= 0.86;
        } else {
          actor.jumpBoost = 0;
        }
      }

      // Draw Angled Order Beams curving smoothly upward toward K-line comet launch lanes above Left Bull & Middle Bear
      const battleAxisX = (zones.bull.x + zones.bear.x + zones.bear.w) * 0.5;
      for (let i = beamsRef.current.length - 1; i >= 0; i--) {
        const b = beamsRef.current[i];
        const elapsed = now - b.createdAt;
        if (elapsed < 0) continue;
        if (elapsed >= b.durationMs) {
          beamsRef.current.splice(i, 1);
          continue;
        }
        const p = elapsed / b.durationMs;
        const alpha = (1 - p) * 0.84;
        const targetX = Math.max(
          24,
          Math.min(zones.usableW - 24, b.x + (battleAxisX - b.x) * 0.18)
        );
        const targetY = 2;
        const ctrlX = (b.x + targetX) * 0.5 + (battleAxisX - b.x) * 0.1;
        const ctrlY = b.y * 0.44;

        const tHead = Math.min(1, p * 2.1);
        const tTail = Math.max(0, tHead - 0.52);

        const evalBeam = (t: number) => {
          const mt = 1 - t;
          return {
            x: mt * mt * b.x + 2 * mt * t * ctrlX + t * t * targetX,
            y: mt * mt * b.y + 2 * mt * t * ctrlY + t * t * targetY,
          };
        };

        const tailPt = evalBeam(tTail);
        const headPt = evalBeam(tHead);

        // Brighter, Juicier Upward Order Launch Arc curving smoothly toward K-line portal above
        ctx.save();
        const grad = ctx.createLinearGradient(tailPt.x, tailPt.y, headPt.x, headPt.y);
        grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
        grad.addColorStop(0.4, b.color);
        grad.addColorStop(1, b.bright);

        ctx.lineCap = 'round';
        ctx.beginPath();
        const steps = 8;
        for (let s = 0; s <= steps; s++) {
          const pt = evalBeam(tTail + ((tHead - tTail) * s) / steps);
          if (s === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        if (bg !== 'chroma') {
          ctx.globalAlpha = Math.min(0.45, alpha * 0.42);
          ctx.strokeStyle = b.color;
          ctx.lineWidth = b.width * 3.1 * (1 - p * 0.35);
          ctx.stroke();
        }
        ctx.globalAlpha = Math.min(1, alpha * 1.12);
        ctx.strokeStyle = grad;
        ctx.lineWidth = b.width * 1.45 * (1 - p * 0.35);
        ctx.stroke();

        // Brilliant luminous white core filament
        ctx.globalAlpha = Math.min(1, alpha * 1.15);
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = Math.max(1.4, b.width * 0.45 * (1 - p * 0.35));
        ctx.stroke();

        // Glowing launch head orb riding up the arc (GPU GlowSpriteAtlas)
        const headR = Math.max(2.4, b.width * 0.55);
        if (bg !== 'chroma') {
          ctx.globalAlpha = 1;
          glowAtlas.drawGlowOrb(ctx, headPt.x, headPt.y, headR * 3.8, b.bright, Math.min(1, alpha * 0.95));
        }
        ctx.globalAlpha = Math.min(1, alpha * 1.15);
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(headPt.x, headPt.y, headR, 0, Math.PI * 2);
        ctx.fill();

        // Vivid top-edge portal launch ripple when beam hands off energy into K-Line above
        if (tHead >= 0.72) {
          const rp = Math.min(1, (p - 0.32) / 0.68);
          if (rp >= 0) {
            const ripAlpha = Math.max(0, (1 - rp) * 0.88);
            ctx.beginPath();
            ctx.ellipse(targetX, 3, 9 + rp * 32, 3 + rp * 7, 0, 0, Math.PI);
            if (bg !== 'chroma') {
              ctx.globalAlpha = ripAlpha * 0.35;
              ctx.strokeStyle = b.bright;
              ctx.lineWidth = 6.2;
              ctx.stroke();
            }
            ctx.globalAlpha = ripAlpha;
            ctx.strokeStyle = b.bright;
            ctx.lineWidth = 2.2;
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Draw Shockwave Rings
      for (let i = ringsRef.current.length - 1; i >= 0; i--) {
        const r = ringsRef.current[i];
        const elapsed = now - r.createdAt;
        if (elapsed < 0) continue;
        if (elapsed >= r.durationMs) {
          ringsRef.current.splice(i, 1);
          continue;
        }
        const p = elapsed / r.durationMs;
        const radius = Math.max(0.5, 10 + p * r.maxRadius);
        ctx.save();
        ctx.globalAlpha = (1 - p) * 0.85;
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 2.5 * (1 - p * 0.6);
        ctx.beginPath();
        ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Leaderboard rank lookup
      const rankMap = new Map<string, number>();
      for (const entry of snap.leaderboard) {
        rankMap.set(entry.userId, entry.rank);
      }

      // Precompute zone cell widths so compact VIP dot & collision rules apply uniformly across ALL zones
      const zoneCounts = zoneCountsRef.current;
      const zoneCellWidths: Record<TraderZone, number> = {
        BULL: computeZoneGridMetrics(
          'BULL',
          zoneCounts.BULL,
          zones.bull,
          bullOverflowCountRef.current > 0
        ).cellW,
        BEAR: computeZoneGridMetrics(
          'BEAR',
          zoneCounts.BEAR,
          zones.bear,
          bearOverflowCountRef.current > 0
        ).cellW,
        CASH: computeZoneGridMetrics(
          'CASH',
          zoneCounts.CASH,
          zones.cash,
          cashOverflowCountRef.current > 0
        ).cellW,
        ROOFTOP: computeZoneGridMetrics(
          'ROOFTOP',
          zoneCounts.ROOFTOP,
          zones.rooftop,
          rooftopOverflowCountRef.current > 0
        ).cellW,
      };

      // 2-Pass Z-Order: Regular lower-row actors draw first by y; Top-Row VIPs (Gift Donors / Top-3 / equity >= 2000)
      // draw in the dedicated VIP foreground pass AFTER regular actors so their crowns, badges & faces are NEVER occluded!
      const sortedTraders = snap.traders
        .filter((t) => actors.has(t.userId))
        .sort((a, b) => {
          const aRank = rankMap.get(a.userId);
          const bRank = rankMap.get(b.userId);
          const aVip = isForegroundVipTrader(a, aRank) ? 1 : 0;
          const bVip = isForegroundVipTrader(b, bRank) ? 1 : 0;
          if (aVip !== bVip) return aVip - bVip;
          if (aVip === 1) {
            const aPrio = computeVipSortPriority({
              trader: a,
              isTop3: aRank !== undefined && aRank <= 3,
              isHighlighted: now < (actors.get(a.userId)?.highlightUntil ?? 0),
              serverTime: snap.serverTime,
            });
            const bPrio = computeVipSortPriority({
              trader: b,
              isTop3: bRank !== undefined && bRank <= 3,
              isHighlighted: now < (actors.get(b.userId)?.highlightUntil ?? 0),
              serverTime: snap.serverTime,
            });
            if (aPrio !== bPrio) return aPrio - bPrio;
          }
          const ay = actors.get(a.userId)?.y ?? 0;
          const by = actors.get(b.userId)?.y ?? 0;
          if (Math.abs(ay - by) < 2 && a.isBot !== b.isBot) {
            return a.isBot ? -1 : 1;
          }
          return ay - by;
        });
      const isDense = sortedTraders.length > 44;

      interface NameplateCandidate {
        trader: TraderState;
        actor: ActorRuntime;
        rankNum: number | undefined;
        x: number;
        y: number;
        scale: number;
        scoreTier: ScoreClassTier;
        isGiftDonor: boolean;
        giftScore: number;
        donorTier: GiftDonorTier;
        isCrownBoss: boolean;
        isRealViewer: boolean;
        hasFansClub: boolean;
        isMountain: boolean;
        priority: number;
      }

      const plateCandidates: NameplateCandidate[] = [];

      for (const trader of sortedTraders) {
        const actor = actors.get(trader.userId);
        if (!actor) continue;
        const rankNum = rankMap.get(trader.userId);
        const drawn = drawChibiTrader(
          trader,
          actor,
          rankNum,
          isDense,
          now,
          snap.serverTime,
          zones,
          fever
        );
        // Mobile-clean nameplate filter: Gift Donors, Tier 3/4 High-Score Leaders, Top-3, Real Viewers, FansClub, Mountain, & recently active actors ONLY
        const showPlate =
          drawn.isGiftDonor ||
          drawn.scoreTier >= 3 ||
          drawn.isCrownBoss ||
          drawn.isRealViewer ||
          trader.isMarketMaker ||
          drawn.hasFansClub ||
          drawn.isMountain ||
          (rankNum !== undefined && rankNum <= 3) ||
          now < actor.highlightUntil;
        if (showPlate) {
          const prio =
            (drawn.isGiftDonor ? 7000 + Math.min(1500, Math.round(drawn.giftScore * 0.5)) : 0) +
            (drawn.scoreTier === 4 ? 5000 : drawn.scoreTier === 3 ? 2800 : 0) +
            (drawn.isRealViewer ? 3000 : 0) +
            (rankNum !== undefined && rankNum <= 3 ? 2200 - rankNum * 100 : 0) +
            (drawn.hasFansClub ? 1200 : 0) +
            (now < actor.highlightUntil ? 400 : 0) +
            (drawn.isMountain ? 300 : 0);
          plateCandidates.push({
            trader,
            actor,
            rankNum,
            ...drawn,
            priority: prio,
          });
        }
      }

      // Dedicated Priority-Ordered Nameplate Pass (bold 13-14px phone-readable pills, zero passive bot soup!):
      // - Clamped strictly inside each actor's OWN zone rect (zero cross-zone spillover!)
      // - Gift Donors & Top-Score VIPs ALWAYS claim their gold-bordered pills first!
      plateCandidates.sort((a, b) => b.priority - a.priority || a.x - b.x);
      const placedPlates: Array<{ x: number; y: number; w: number; h: number }> = [];
      const platesCollide = (ax: number, ay: number, aw: number, ah: number) =>
        placedPlates.some(
          (p) => ax < p.x + p.w + 5 && ax + aw + 5 > p.x && ay < p.y + p.h + 4 && ay + ah + 4 > p.y
        );

      for (const item of plateCandidates) {
        const {
          trader,
          actor,
          rankNum,
          x,
          y,
          scale,
          scoreTier,
          isGiftDonor,
          donorTier,
          isCrownBoss,
          isRealViewer,
          hasFansClub,
        } = item;
        const zoneRect = getRectForZone(zones, trader.zone);
        const zoneCount = zoneCounts[trader.zone] ?? 0;
        const zoneCellW = zoneCellWidths[trader.zone] ?? 80;
        const isTightZone = zoneCellW < 112 || zoneCount > 4;
        const isActiveHighlight = now < actor.highlightUntil;
        const isGoldAccentTier = isGiftDonor || scoreTier >= 3 || isCrownBoss || hasFansClub;

        let compactVipDot = (isRealViewer || isGiftDonor) && isTightZone;
        let maxChars = isTightZone ? (zoneCellW < 92 ? 3 : 4) : 5;

        const canTryFullLive =
          isRealViewer &&
          !isGiftDonor &&
          (!isTightZone || (isActiveHighlight && zoneCellW >= 104 && zoneCount <= 4));
        if (canTryFullLive) {
          compactVipDot = false;
        }

        const buildPlateGeometry = (useCompactDot: boolean, chars: number) => {
          const prefix = isGiftDonor
            ? useCompactDot
              ? ''
              : donorTier === 'VIP_DONOR'
                ? '👑 '
                : '🎁 '
            : isRealViewer
              ? useCompactDot
                ? ''
                : 'LIVE '
              : rankNum && rankNum <= 3 && !isTightZone
                ? `#${rankNum} `
                : '';
          const label = `${prefix}${truncateName(trader.nickname, chars)}`;
          const isTierBold =
            isGiftDonor ||
            scoreTier >= 3 ||
            isCrownBoss ||
            isRealViewer ||
            hasFansClub ||
            (rankNum !== undefined && rankNum <= 3);
          const font = isTierBold
            ? '900 17.5px "PingFang SC", sans-serif'
            : '900 17px "PingFang SC", sans-serif';
          ctx.font = font;
          const dotExtra = useCompactDot ? 11 : 0;
          const maxAllowedW = Math.max(40, zoneRect.w - 8);
          const tw = Math.min(maxAllowedW, textMeasurer.measure(ctx, label) + 14 + dotExtra);
          const ph = isTierBold ? 26 : 25;
          // Strictly clamp inside actor's OWN zone rect & strictly above bottom pill!
          const bottomPillReserve =
            trader.zone === 'CASH'
              ? 37
              : trader.zone === 'BULL' && bullOverflowCountRef.current > 0
                ? 38
                : trader.zone === 'BEAR' && bearOverflowCountRef.current > 0
                  ? 38
                  : trader.zone === 'ROOFTOP' && rooftopOverflowCountRef.current > 0
                    ? 32
                    : 0;
          const minPy = zoneRect.y + ZONE_BODY_TOP_OFFSET + 1;
          const maxPy = Math.max(minPy, zoneRect.y + zoneRect.h - ph - 3 - bottomPillReserve);
          const px = Math.max(
            zoneRect.x + 4,
            Math.min(zoneRect.x + zoneRect.w - tw - 4, x - tw / 2)
          );
          const py = Math.max(minPy, Math.min(maxPy, y + 13 * scale));
          return { label, font, dotExtra, tw, ph, px, py, minPy, maxPy };
        };

        let geom = buildPlateGeometry(compactVipDot, maxChars);

        // If any plate collides, downgrade cleanly to compact dot + 3 chars first
        if (platesCollide(geom.px, geom.py, geom.tw, geom.ph)) {
          if (isRealViewer || isGiftDonor) {
            compactVipDot = true;
          }
          if (maxChars > 3 || compactVipDot) {
            maxChars = Math.min(maxChars, 3);
            geom = buildPlateGeometry(compactVipDot, maxChars);
          }
        }

        // Apply horizontal + gentle vertical stagger nudges for VIPs; never draw overlapping double text!
        if (platesCollide(geom.px, geom.py, geom.tw, geom.ph)) {
          if (!isGiftDonor && !isRealViewer && !isCrownBoss && scoreTier < 3 && !(rankNum && rankNum <= 3)) {
            continue;
          }
          let nudged = false;
          const nudgeX = isGiftDonor || isCrownBoss ? [0, -10, 10, -20, 20, -28, 28] : [0, -10, 10, -18, 18];
          const nudgeY = [0, 14, -14, 24];
          outerNudge: for (const dy of nudgeY) {
            const candY = Math.max(geom.minPy, Math.min(geom.maxPy, geom.py + dy));
            for (const dx of nudgeX) {
              if (dx === 0 && dy === 0) continue;
              const candX = Math.max(
                zoneRect.x + 4,
                Math.min(zoneRect.x + zoneRect.w - geom.tw - 4, geom.px + dx)
              );
              if (!platesCollide(candX, candY, geom.tw, geom.ph)) {
                geom.px = candX;
                geom.py = candY;
                nudged = true;
                break outerNudge;
              }
            }
          }
          if (!nudged) {
            continue;
          }
        }

        placedPlates.push({ x: geom.px, y: geom.py, w: geom.tw, h: geom.ph });

        const isChromaMode = bg === 'chroma';
        ctx.font = geom.font;
        drawRoundedRect(ctx, geom.px, geom.py, geom.tw, geom.ph, 7.5);
        ctx.fillStyle = isGiftDonor
          ? isChromaMode
            ? '#451A03'
            : 'rgba(92, 42, 6, 0.96)'
          : isRealViewer
            ? isChromaMode
              ? '#083358'
              : 'rgba(8, 51, 88, 0.95)'
            : scoreTier === 4 || hasFansClub
              ? isChromaMode
                ? '#3B2506'
                : 'rgba(102, 60, 8, 0.93)'
              : scoreTier === 3
                ? isChromaMode
                  ? '#162036'
                  : 'rgba(20, 30, 54, 0.92)'
                : isChromaMode
                  ? '#0B1222'
                  : 'rgba(9, 13, 24, 0.84)';
        ctx.fill();
        if (isGoldAccentTier || isRealViewer) {
          ctx.strokeStyle = isGiftDonor || scoreTier >= 3 || hasFansClub ? '#FFD166' : '#38BDF8';
          ctx.lineWidth = isGiftDonor ? 1.5 : scoreTier >= 3 ? 1.3 : 1.15;
          ctx.stroke();
        }

        if (compactVipDot) {
          const dotColor = isGiftDonor ? '#FFD166' : '#38BDF8';
          const dotX = geom.px + 7.5;
          const dotY = geom.py + geom.ph / 2;
          if (!isChromaMode) {
            glowAtlas.drawGlowOrb(ctx, dotX, dotY, 7.5, dotColor, 0.78);
          }
          ctx.fillStyle = dotColor;
          ctx.beginPath();
          ctx.arc(dotX, dotY, 2.8, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.fillStyle =
          isGoldAccentTier || isRealViewer ? '#FEF08A' : '#F1F5F9';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          geom.label,
          geom.px + geom.dotExtra / 2 + geom.tw / 2,
          geom.py + geom.ph / 2 + 0.5,
          geom.tw - geom.dotExtra - 6
        );
      }

      // Draw Spectacle Sweeps clipped inside active usable floor!
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, zones.usableW, height);
      ctx.clip();
      for (let i = sweepsRef.current.length - 1; i >= 0; i--) {
        const s = sweepsRef.current[i];
        const elapsed = now - s.createdAt;
        if (elapsed < 0) continue;
        if (elapsed >= s.durationMs) {
          sweepsRef.current.splice(i, 1);
          continue;
        }
        const p = elapsed / s.durationMs;

        if (s.kind === 'SPORTS_CAR') {
          const carX = -160 + p * (zones.usableW + 320);
          const carY = height * 0.66;
          ctx.save();
          const trail = ctx.createLinearGradient(carX - 180, carY, carX + 40, carY);
          trail.addColorStop(0, 'rgba(255, 209, 102, 0)');
          trail.addColorStop(0.7, 'rgba(255, 59, 78, 0.55)');
          trail.addColorStop(1, 'rgba(255, 209, 102, 0.95)');
          ctx.fillStyle = trail;
          ctx.fillRect(carX - 180, carY - 12, 220, 24);

          ctx.fillStyle = '#FFD166';
          if (bg !== 'chroma') {
            ctx.shadowColor = '#FF3B4E';
            ctx.shadowBlur = 18;
          }
          ctx.beginPath();
          ctx.moveTo(carX - 42, carY + 8);
          ctx.lineTo(carX - 36, carY - 6);
          ctx.lineTo(carX - 14, carY - 16);
          ctx.lineTo(carX + 18, carY - 14);
          ctx.lineTo(carX + 44, carY - 2);
          ctx.lineTo(carX + 48, carY + 8);
          ctx.closePath();
          ctx.fill();

          if (s.label) {
            ctx.font = '900 17.5px "PingFang SC", sans-serif';
            ctx.fillStyle = '#FFFFFF';
            ctx.textAlign = 'center';
            ctx.fillText(`🏎️ ${s.label}`, carX, carY - 26);
          }
          ctx.restore();
        } else if (s.kind === 'TIDAL_WAVE') {
          const waveX = -140 + p * (zones.usableW + 280);
          ctx.save();
          ctx.globalAlpha = Math.sin(p * Math.PI) * 0.85;
          const waveGrad = ctx.createLinearGradient(waveX - 120, 0, waveX + 40, 0);
          waveGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
          waveGrad.addColorStop(0.65, s.color);
          waveGrad.addColorStop(1, 'rgba(255, 255, 255, 0.92)');
          ctx.fillStyle = waveGrad;
          ctx.fillRect(waveX - 120, 14, 160, height - 24);
          if (s.label) {
            ctx.font = '900 18px "PingFang SC", sans-serif';
            ctx.fillStyle = '#FEF08A';
            ctx.textAlign = 'center';
            ctx.fillText(`🌊 ${s.label}`, waveX, height * 0.42);
          }
          ctx.restore();
        } else if (s.kind === 'BULL_CHARGE') {
          const waveX = p * zones.usableW;
          ctx.save();
          ctx.globalAlpha = (1 - p) * 0.72;
          const grad = ctx.createLinearGradient(waveX - 90, 0, waveX + 30, 0);
          grad.addColorStop(0, 'rgba(255, 59, 78, 0)');
          grad.addColorStop(0.75, s.color);
          grad.addColorStop(1, 'rgba(255, 255, 255, 0.9)');
          ctx.fillStyle = grad;
          ctx.fillRect(waveX - 90, 14, 120, height - 24);
          ctx.restore();
        } else if (s.kind === 'LASER') {
          ctx.save();
          ctx.globalAlpha = Math.sin(p * Math.PI) * 0.65;
          ctx.strokeStyle = s.color;
          ctx.lineWidth = 3;
          if (bg !== 'chroma') {
            ctx.shadowColor = s.color;
            ctx.shadowBlur = 14;
          }
          const sweepX = zones.usableW * (0.1 + p * 0.8);
          ctx.beginPath();
          ctx.moveTo(zones.usableW * 0.15, 0);
          ctx.lineTo(sweepX, height);
          ctx.moveTo(zones.usableW * 0.85, 0);
          ctx.lineTo(zones.usableW - sweepX, height);
          ctx.stroke();
          ctx.restore();
        } else if (s.kind === 'LIGHTNING') {
          const alpha = (1 - p) * (Math.random() > 0.25 ? 0.95 : 0.35);
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.strokeStyle = s.color;
          ctx.lineWidth = 3;
          if (bg !== 'chroma') {
            ctx.shadowColor = s.color;
            ctx.shadowBlur = 18;
          }
          ctx.beginPath();
          let lx = zones.usableW * (0.25 + seededFrac(s.seed, 1) * 0.5);
          let ly = 0;
          ctx.moveTo(lx, ly);
          for (let step = 1; step <= 7; step++) {
            lx += (seededFrac(s.seed + step, 3.1) - 0.5) * 70;
            ly = (height * step) / 7;
            ctx.lineTo(lx, ly);
          }
          ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();

      // Render Object-Pooled Particles
      const pool = particlesRef.current;
      if (pool) {
        for (let i = 0; i < MAX_PARTICLES; i++) {
          const p = pool[i];
          if (!p.active) continue;
          p.life += 1;
          if (p.life >= p.maxLife) {
            p.active = false;
            continue;
          }
          p.x += p.vx;
          p.y += p.vy;
          p.vy += p.gravity;
          p.rot += p.vRot;
          const alpha = Math.max(0, 1 - p.life / p.maxLife);

          ctx.save();
          ctx.globalAlpha = alpha;
          if (p.kind === 'confetti') {
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.fillStyle = p.color;
            ctx.fillRect(-p.size / 2, -p.size * 0.32, p.size, p.size * 0.64);
          } else if (p.kind === 'meteor') {
            if (bg !== 'chroma') {
              glowAtlas.drawGlowOrb(ctx, p.x, p.y, Math.max(8, p.size * 3.6), '#FFD166', 0.82);
            }
            ctx.strokeStyle = p.color;
            ctx.lineWidth = p.size;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p.x - p.vx * 5.5, p.y - p.vy * 5.5);
            ctx.stroke();
          } else {
            if (bg !== 'chroma' && (p.kind === 'spark' || p.kind === 'ember')) {
              glowAtlas.drawGlowOrb(ctx, p.x, p.y, Math.max(5.5, p.size * 3.1), p.color, 0.72);
            }
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }

      // Speech Bubbles: Max 5, spatially separated, text-deduplicated (exempting 📊 query bubbles!), NEVER covers zone headers
      const candidateBubbles: Array<{
        trader: TraderState;
        actor: ActorRuntime;
        priority: number;
      }> = [];
      for (const trader of snap.traders) {
        const actor = actors.get(trader.userId);
        if (!actor || !actor.bubbleText || now >= actor.bubbleUntil) continue;
        const prio = computeBubblePriority({
          text: actor.bubbleText,
          bubbleSpotlight: actor.bubbleSpotlight,
          isBot: trader.isBot,
          isMarketMaker: trader.isMarketMaker,
          isGiftDonor: isGiftDonorTrader(trader),
          remainingMs: actor.bubbleUntil - now,
        });
        candidateBubbles.push({ trader, actor, priority: prio });
      }
      candidateBubbles.sort((a, b) => b.priority - a.priority);

      ctx.font = '900 17.5px "PingFang SC", sans-serif';
      const placedRects: Array<{ x: number; y: number; w: number; h: number }> = [];
      const seenNormalized = new Set<string>();
      const maxBubbles = 5;

      for (const { actor, trader } of candidateBubbles) {
        if (placedRects.length >= maxBubbles) break;
        const text = actor.bubbleText ?? '';
        const isQuery = isQueryBubble(text);
        const normKey = normalizeBubbleKey(text);
        if (!isQuery && seenNormalized.has(normKey)) continue;

        const zoneRect = getRectForZone(zones, trader.zone);
        const tw = Math.min(Math.min(306, zoneRect.w - 8), textMeasurer.measure(ctx, text) + 24);
        const bh = 34;
        const bx = Math.max(
          Math.max(10, zoneRect.x + 4),
          Math.min(Math.min(zones.usableW - tw - 10, zoneRect.x + zoneRect.w - tw - 4), actor.x - tw / 2)
        );

        // Clamp strictly below bold 48px zone header strip & strictly above own zone bottom/pill!
        const minBubbleY = zoneRect.y + ZONE_BODY_TOP_OFFSET + 2;
        const bottomBubbleReserve =
          trader.zone === 'CASH'
            ? 38
            : trader.zone === 'BULL' && bullOverflowCountRef.current > 0
              ? 38
              : trader.zone === 'BEAR' && bearOverflowCountRef.current > 0
                ? 38
                : trader.zone === 'ROOFTOP' && rooftopOverflowCountRef.current > 0
                  ? 32
                  : 6;
        const maxBubbleY = Math.max(minBubbleY, zoneRect.y + zoneRect.h - bh - bottomBubbleReserve);
        const preferredAboveY = actor.y - 56;
        let flippedBelow = false;
        let by = preferredAboveY;
        if (preferredAboveY < minBubbleY) {
          const belowCandidate = actor.y + 34;
          if (belowCandidate <= maxBubbleY) {
            by = Math.max(minBubbleY, belowCandidate);
            flippedBelow = true;
          } else {
            by = minBubbleY;
          }
        } else if (preferredAboveY > maxBubbleY) {
          by = maxBubbleY;
        }

        let overlaps = false;
        for (const prev of placedRects) {
          const overlapX = bx < prev.x + prev.w + 10 && bx + tw + 10 > prev.x;
          const overlapY = by < prev.y + prev.h + 8 && by + bh + 8 > prev.y;
          if (overlapX && overlapY) {
            overlaps = true;
            break;
          }
        }
        if (overlaps) continue;

        placedRects.push({ x: bx, y: by, w: tw, h: bh });
        if (!isQuery) {
          seenNormalized.add(normKey);
        }

        const rem = actor.bubbleUntil - now;
        const alpha = rem < 450 ? rem / 450 : 1;
        const isSpotlight = Boolean(actor.bubbleSpotlight);

        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
        if (isSpotlight && bg !== 'chroma') {
          ctx.shadowColor = '#FFD166';
          ctx.shadowBlur = 12;
        }
        drawRoundedRect(ctx, bx, by, tw, bh, 9);
        ctx.fillStyle = isSpotlight
          ? 'rgba(120, 53, 15, 0.96)'
          : !trader.isBot
            ? 'rgba(8, 47, 73, 0.94)'
            : 'rgba(8, 12, 24, 0.92)';
        ctx.fill();
        ctx.strokeStyle = isSpotlight ? '#FFD166' : actor.bubbleColor;
        ctx.lineWidth = isSpotlight || !trader.isBot ? 1.7 : 1.25;
        ctx.stroke();

        ctx.shadowBlur = 0;
        const ptrX = Math.max(bx + 10, Math.min(bx + tw - 10, actor.x));
        ctx.beginPath();
        if (flippedBelow) {
          ctx.moveTo(ptrX - 4.5, by);
          ctx.lineTo(ptrX + 4.5, by);
          ctx.lineTo(ptrX, by - 5.5);
        } else {
          ctx.moveTo(ptrX - 4.5, by + bh);
          ctx.lineTo(ptrX + 4.5, by + bh);
          ctx.lineTo(ptrX, by + bh + 5.5);
        }
        ctx.closePath();
        ctx.fillStyle = isSpotlight ? '#FFD166' : actor.bubbleColor;
        ctx.fill();

        ctx.fillStyle = isSpotlight || !trader.isBot ? '#FEF08A' : '#F8FAFC';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + tw / 2, by + bh / 2 + 0.5, tw - 14);
        ctx.restore();
      }

      // Floating Score & Event Popups: Max 4 simultaneous, spatial anti-overlap, clamped py >= zoneRect.y + 42!
      for (let i = popupsRef.current.length - 1; i >= 0; i--) {
        if (now - popupsRef.current[i].createdAt >= popupsRef.current[i].durationMs) {
          popupsRef.current.splice(i, 1);
        }
      }
      const activePopups = [...popupsRef.current].sort((a, b) => {
        const aPrio = (a.id?.startsWith('MASS_') ? 2 : 0) + (a.large ? 1 : 0);
        const bPrio = (b.id?.startsWith('MASS_') ? 2 : 0) + (b.large ? 1 : 0);
        if (aPrio !== bPrio) return bPrio - aPrio;
        return b.createdAt - a.createdAt;
      });
      const placedPopupBoxes: Array<{ x: number; y: number; w: number; h: number }> = [
        ...placedRects,
      ];

      for (const pop of activePopups) {
        if (placedPopupBoxes.length >= MAX_SIMULTANEOUS_POPUPS) break;
        const elapsed = now - pop.createdAt;
        const p = elapsed / pop.durationMs;
        const alpha = p > 0.68 ? (1 - p) / 0.32 : 1;

        const zKey = pop.zone ?? getZoneForPoint(zones, pop.x, pop.y);
        const zoneRect = getRectForZone(zones, zKey);
        const minPopY = zoneRect.y + ZONE_BODY_TOP_OFFSET + 8;
        const bottomPopReserve =
          zKey === 'CASH'
            ? 42
            : zKey === 'BULL' && bullOverflowCountRef.current > 0
              ? 42
              : zKey === 'BEAR' && bearOverflowCountRef.current > 0
                ? 42
                : zKey === 'ROOFTOP' && rooftopOverflowCountRef.current > 0
                  ? 36
                  : 14;
        const maxPopY = Math.max(minPopY, zoneRect.y + zoneRect.h - bottomPopReserve);

        ctx.font = pop.large
          ? '900 21px "Inter", "PingFang SC", sans-serif'
          : '900 18px "Inter", "PingFang SC", sans-serif';
        const tw = textMeasurer.measure(ctx, pop.text) + 14;
        const th = pop.large ? 29 : 25;
        const canClampInZone = tw <= zoneRect.w - 12;
        const minPopX = canClampInZone ? zoneRect.x + tw / 2 + 6 : tw / 2 + 10;
        const maxPopX = canClampInZone
          ? zoneRect.x + zoneRect.w - tw / 2 - 6
          : zones.usableW - tw / 2 - 10;
        const px = Math.max(minPopX, Math.min(maxPopX, pop.x));
        let py = Math.max(minPopY, Math.min(maxPopY, pop.y - p * 28));

        // Spatial anti-overlap: shift down cleanly if overlapping a higher-priority popup
        const collidesPop = (cy: number) =>
          placedPopupBoxes.some(
            (box) =>
              px - tw / 2 < box.x + box.w + 6 &&
              px + tw / 2 + 6 > box.x &&
              cy - th / 2 < box.y + box.h + 4 &&
              cy + th / 2 + 4 > box.y
          );
        let placed = !collidesPop(py);
        if (!placed) {
          for (const offset of [22, 44, -22]) {
            const candY = py + offset;
            if (candY >= minPopY && candY <= maxPopY && !collidesPop(candY)) {
              py = candY;
              placed = true;
              break;
            }
          }
        }
        if (!placed) continue;

        placedPopupBoxes.push({ x: px - tw / 2, y: py - th / 2, w: tw, h: th });

        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.strokeStyle = 'rgba(8, 12, 24, 0.96)';
        ctx.lineWidth = pop.large ? 4.4 : 3.5;
        ctx.strokeText(pop.text, px, py);
        ctx.fillStyle = pop.color;
        ctx.fillText(pop.text, px, py);
        ctx.restore();
      }

      // Restore active-floor clip + DPR transform
      ctx.restore();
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

  const wrapperCls =
    bg === 'transparent' || bg === 'chroma'
      ? 'relative h-full w-full overflow-hidden'
      : 'relative h-full w-full overflow-hidden rounded-xl border border-slate-700/50';

  return (
    <div ref={containerRef} className={`${wrapperCls} ${className}`}>
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
