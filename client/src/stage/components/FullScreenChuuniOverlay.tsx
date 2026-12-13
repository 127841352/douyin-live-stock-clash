import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  containsForbiddenStageText,
  sanitizeChatText,
  type GiftTier,
  type PositionSide,
  type StageBgMode,
  type StageEffectEvent,
} from '@livestock/shared';
import type { StageEffectListener } from '../../net/useStageSocket';
import type { KLineVfxAudioEvent } from '../KLineCanvas';
import { truncateName } from '../formatters';
import { isMarketEventStageEffect, resolveEffectEventCategory } from '../klineGeometry';

export type ChuuniCutInMode =
  | 'BULL_DOMAIN'
  | 'BEAR_JUDGMENT'
  | 'CHAOS_VORTEX'
  | 'FREEZE_ZERO'
  | 'MIRACLE_RESCUE'
  | 'KING_DESCENT'
  | 'SWORD_SLASH_CROSS'
  | 'PATTERN_SUCCESS_CUTIN'
  | 'PATTERN_FAILED_CUTIN'
  | 'NEEDLE_GLASS_SHATTER';

export const CHUUNI_CUTIN_MODES: readonly ChuuniCutInMode[] = [
  'BULL_DOMAIN',
  'BEAR_JUDGMENT',
  'CHAOS_VORTEX',
  'FREEZE_ZERO',
  'MIRACLE_RESCUE',
  'KING_DESCENT',
  'SWORD_SLASH_CROSS',
  'PATTERN_SUCCESS_CUTIN',
  'PATTERN_FAILED_CUTIN',
] as const;

export type ChuuniSwordVariant = 'GOLDEN_CROSS' | 'DEATH_CROSS' | 'NEW_HIGH' | 'NEW_LOW';
export type ChuuniNeedleVariant = 'STAB_UP' | 'STAB_DOWN' | 'SNAPBACK_UP' | 'SNAPBACK_DOWN';

export interface ChuuniCutInPayload {
  id: string;
  mode: ChuuniCutInMode;
  priority: number;
  durationMs: number;
  badge: string;
  headline: string;
  subtitle?: string;
  nickname?: string;
  side?: PositionSide;
  giftTier?: GiftTier;
  swordVariant?: ChuuniSwordVariant;
  needleVariant?: ChuuniNeedleVariant;
}

export interface ActiveChuuniCutIn extends ChuuniCutInPayload {
  startedAt: number;
  expiresAt: number;
}

export interface ChuuniThrottleState {
  active: ActiveChuuniCutIn | null;
  lastModeAt: Partial<Record<ChuuniCutInMode, number>>;
  lastMajorEndAt: number;
  liquidationBurstClearUntil?: number;
  lastSwordVariant?: ChuuniSwordVariant;
  lastNeedleVariant?: ChuuniNeedleVariant;
}

export const CHUUNI_MODE_COOLDOWN_MS: Readonly<Record<ChuuniCutInMode, number>> = {
  BULL_DOMAIN: 3200,
  BEAR_JUDGMENT: 3200,
  CHAOS_VORTEX: 3200,
  FREEZE_ZERO: 3600,
  MIRACLE_RESCUE: 3200,
  KING_DESCENT: 1800,
  SWORD_SLASH_CROSS: 5000,
  PATTERN_SUCCESS_CUTIN: 2400,
  PATTERN_FAILED_CUTIN: 2400,
  NEEDLE_GLASS_SHATTER: 3200,
};

export const CHUUNI_SWORD_POST_MAJOR_QUIET_MS = 2200;
export const CHUUNI_LIQUIDATION_BURST_CLEAR_MS = 3400;

export function createInitialChuuniThrottleState(): ChuuniThrottleState {
  return {
    active: null,
    lastModeAt: {},
    lastMajorEndAt: 0,
    liquidationBurstClearUntil: 0,
  };
}

/**
 * Yields the full-screen Chuuni overlay whenever a `LIQUIDATION_BURST` K-line grand spectacle fires,
 * ensuring `WipeoutStormSpectacle` and its center splash are never hidden behind an unrelated cut-in
 * (only WHALE/EPIC/LEGENDARY `KING_DESCENT` priority >= 90 may take precedence).
 */
export function yieldChuuniForLiquidationBurst(
  state: ChuuniThrottleState,
  now: number,
  clearMs = CHUUNI_LIQUIDATION_BURST_CLEAR_MS
): ChuuniThrottleState {
  const clearUntil = Math.max(state.liquidationBurstClearUntil ?? 0, now + Math.max(0, clearMs));
  const keepKing =
    state.active !== null &&
    state.active.expiresAt > now &&
    state.active.mode === 'KING_DESCENT' &&
    state.active.priority >= 90;
  return {
    ...state,
    active: keepKing ? state.active : null,
    lastMajorEndAt: Math.max(state.lastMajorEndAt, clearUntil),
    liquidationBurstClearUntil: clearUntil,
  };
}

function sanitizeChuuniText(raw: string | undefined, fallback: string, maxChars = 16): string {
  if (!raw) return fallback;
  const stripped = raw
    .replace(/^[\p{Extended_Pictographic}\s📰🔥⚡🌪️🌈❄️💥🚀🎯🦢🦏🎩💧📐🤖🪤💎📌🌊📉👑🌟⚔️]+/u, '')
    .replace(/^【[^】]{1,10}】\s*/, '')
    .trim();
  const base = stripped || raw.trim();
  if (!base) return fallback;
  let safe = base;
  if (containsForbiddenStageText(safe)) {
    const cleaned = sanitizeChatText(safe, maxChars);
    if (!cleaned || containsForbiddenStageText(cleaned)) {
      return fallback;
    }
    safe = cleaned;
  }
  const chars = Array.from(safe);
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('')}…` : safe;
}

function sanitizeChuuniNickname(raw: string | undefined): string {
  if (!raw) return '神秘大佬';
  const trimmed = raw.trim();
  if (!trimmed) return '神秘大佬';
  if (containsForbiddenStageText(trimmed)) {
    const cleaned = sanitizeChatText(trimmed, 8);
    if (!cleaned || containsForbiddenStageText(cleaned)) {
      return '神秘大佬';
    }
    return truncateName(cleaned, 8);
  }
  return truncateName(trimmed, 8);
}

const BULL_EXTREME_TITLE_RE =
  /viral_hype_wave|short_squeeze_rally|boss_support_surge|rate_cut_liquidity|quant_sweep_up/;
const BEAR_EXTREME_TITLE_RE =
  /sudden_roast_wave|heavy_bear_pressure|plot_twist_drop|black_swan_shock|rate_hike_chill/;

/**
 * Maps incoming backend `StageEffectEvent` notifications into one of the 6 major
 * full-screen chuunibyou cut-in modes, or `null` when the effect should stay lightweight.
 */
export function resolveStageEffectChuuniCutIn(
  effect: StageEffectEvent
): ChuuniCutInPayload | null {
  if (effect.type === 'LIMIT_UP_SEAL') {
    return {
      id: effect.id,
      mode: 'BULL_DOMAIN',
      priority: 85,
      durationMs: 2400,
      badge: '🔥 烈焰领域 · 上冲觉醒',
      headline: '🔥 烈焰领域 · 上冲觉醒!',
      subtitle: '顶格锁死 · 全场沸腾!',
      side: 'LONG',
    };
  }

  if (effect.type === 'LIMIT_DOWN_SEAL') {
    return {
      id: effect.id,
      mode: 'BEAR_JUDGMENT',
      priority: 85,
      durationMs: 2400,
      badge: '⚡ 疾风领域 · 下压降临',
      headline: '⚡ 疾风领域 · 下压降临!',
      subtitle: '触底锁线 · 下压控场!',
      side: 'SHORT',
    };
  }

  if (effect.type === 'BOARD_BROKEN') {
    return {
      id: effect.id,
      mode: 'CHAOS_VORTEX',
      priority: 82,
      durationMs: 2250,
      badge: '🌀 时空扭曲 · 极限破封',
      headline: '🌀 时空扭曲 · 红绿双杀!',
      subtitle: '极限破封 · 全场剧震!',
    };
  }

  if (effect.type === 'FLOOR_TO_CEILING') {
    return {
      id: effect.id,
      mode: 'MIRACLE_RESCUE',
      priority: 88,
      durationMs: 2550,
      badge: '🌟 奇迹逆转 · 圣光降临',
      headline: '🌟 圣光降临 · 全员复活!',
      subtitle: '谷底直冲顶格 · 史诗深V!',
      side: 'LONG',
    };
  }

  if (effect.type === 'LIKE_CANNON_FIRE') {
    const isBear = effect.side === 'SHORT';
    if (isBear) {
      return {
        id: effect.id,
        mode: 'BEAR_JUDGMENT',
        priority: 58,
        durationMs: 1850,
        badge: '⚡ 下压赞炮齐射',
        headline: '⚡ 疾风领域 · 下压齐射!',
        subtitle: '下压赞炮满格冲击!',
        side: 'SHORT',
      };
    }
    return {
      id: effect.id,
      mode: 'BULL_DOMAIN',
      priority: 58,
      durationMs: 1850,
      badge: '⚡ 上冲赞炮齐射',
      headline: '🔥 烈焰领域 · 上冲齐射!',
      subtitle: '上冲赞炮满格轰击!',
      side: 'LONG',
    };
  }

  if (effect.type === 'GIFT_SPECTACLE') {
    const tier = effect.giftTier;
    if (tier !== 'LARGE' && tier !== 'WHALE' && tier !== 'EPIC' && tier !== 'LEGENDARY') {
      return null;
    }
    const tierCfg: Record<
      'LARGE' | 'WHALE' | 'EPIC' | 'LEGENDARY',
      { priority: number; durationMs: number; badge: string; headline: string }
    > = {
      LARGE: {
        priority: 84,
        durationMs: 2050,
        badge: '🔥 王者助威 · 重磅降临',
        headline: '👑 王者助威 · 20倍 重磅加速!',
      },
      WHALE: {
        priority: 90,
        durationMs: 2250,
        badge: '🚀 王者助威 · 巨浪降临',
        headline: '👑 王者助威 · 50倍 巨浪加速!',
      },
      EPIC: {
        priority: 95,
        durationMs: 2450,
        badge: '✨ 王者助威 · 史诗降临',
        headline: '👑 王者助威 · 100倍 王牌加速!',
      },
      LEGENDARY: {
        priority: 100,
        durationMs: 2600,
        badge: '👑 王者助威 · 传奇降临',
        headline: '👑 王者助威 · MAX 终极加速!',
      },
    };
    const cfg = tierCfg[tier];
    const isNeutralSpectator = !effect.side;
    const side: PositionSide | undefined = effect.side;
    const nick = sanitizeChuuniNickname(effect.nickname);
    const bonusPts =
      typeof effect.amount === 'number' && Number.isFinite(effect.amount) && effect.amount > 0
        ? Math.round(effect.amount)
        : 0;
    return {
      id: effect.id,
      mode: 'KING_DESCENT',
      priority: cfg.priority,
      durationMs: cfg.durationMs,
      badge: isNeutralSpectator ? '👑 王者助威 · 围观豪礼' : cfg.badge,
      headline: isNeutralSpectator
        ? bonusPts > 0
          ? `👑 围观豪礼 · 永久 +${bonusPts} 积分!`
          : '👑 围观豪礼 · 永久积分满舱!'
        : cfg.headline,
      subtitle: isNeutralSpectator
        ? '✨ 积分与护盾已入账 · 扣 1 上冲 / 2 下压随时进队!'
        : side === 'SHORT'
          ? '▼ 下压王牌强力助威!'
          : '▲ 上冲王牌强力助威!',
      nickname: nick,
      side,
      giftTier: tier,
    };
  }

  if (isMarketEventStageEffect(effect)) {
    const category = resolveEffectEventCategory(effect);
    const titleCombined = `${effect.title} ${effect.meta?.templateId ?? ''}`;
    const isExtreme = effect.severity === 'EXTREME';
    const cleanSubtitle = sanitizeChuuniText(effect.title, '突发奇遇 · 全场剧震');

    if (category === 'FREEZE') {
      return {
        id: effect.id,
        mode: 'FREEZE_ZERO',
        priority: 80,
        durationMs: 2400,
        badge: '❄️ 绝对零度 · 领域冻结',
        headline: '❄️ 时间静止 · 绝对零度!',
        subtitle: cleanSubtitle,
      };
    }

    if (category === 'RESCUE') {
      return {
        id: effect.id,
        mode: 'MIRACLE_RESCUE',
        priority: 80,
        durationMs: 2400,
        badge: '🌟 奇迹逆转 · 圣光降临',
        headline: '🌟 圣光降临 · 全员复活!',
        subtitle: cleanSubtitle,
        side: 'LONG',
      };
    }

    if (category === 'CHAOS') {
      return {
        id: effect.id,
        mode: 'CHAOS_VORTEX',
        priority: isExtreme ? 78 : 66,
        durationMs: 2300,
        badge: '🌀 时空扭曲 · 狂风骤雨',
        headline: '🌀 时空扭曲 · 红绿双杀!',
        subtitle: cleanSubtitle,
      };
    }

    if (category === 'BEAR') {
      const strongBear = isExtreme || BEAR_EXTREME_TITLE_RE.test(titleCombined);
      if (!strongBear) return null;
      return {
        id: effect.id,
        mode: 'BEAR_JUDGMENT',
        priority: isExtreme ? 78 : 68,
        durationMs: isExtreme ? 2350 : 2050,
        badge: '⚡ 疾风领域 · 下压警报',
        headline: '⚡ 疾风领域 · 下压降临!',
        subtitle: cleanSubtitle,
        side: 'SHORT',
      };
    }

    if (category === 'BULL') {
      const strongBull = isExtreme || BULL_EXTREME_TITLE_RE.test(titleCombined);
      if (!strongBull) return null;
      return {
        id: effect.id,
        mode: 'BULL_DOMAIN',
        priority: isExtreme ? 78 : 68,
        durationMs: isExtreme ? 2350 : 2050,
        badge: '🔥 烈焰领域 · 上冲觉醒',
        headline: '🔥 烈焰领域 · 上冲觉醒!',
        subtitle: cleanSubtitle,
        side: 'LONG',
      };
    }
  }

  return null;
}

/**
 * Maps energy-wave VFX events (`CROSSOVER`, `RECORD_BREAK`, `PATTERN_OUTCOME`, `NEEDLE_*`) into
 * fast `SWORD_SLASH_CROSS` or mid-tier `PATTERN_SUCCESS_CUTIN` / `PATTERN_FAILED_CUTIN` cut-ins.
 */
export function resolveKLineVfxChuuniCutIn(
  event: KLineVfxAudioEvent,
  now: number
): ChuuniCutInPayload | null {
  if (event.kind === 'PATTERN_OUTCOME') {
    const cleanName = sanitizeChuuniText(event.patternName, '高能走势', 12);
    const defaultReason =
      event.outcome === 'SUCCESS' ? '能量强势突破 · 走势兑现' : '反向剧震 · 原走势结构失效';
    const cleanReason = sanitizeChuuniText(event.reason, defaultReason, 20);

    if (event.outcome === 'SUCCESS') {
      return {
        id: `pat-ok-${Math.round(now)}`,
        mode: 'PATTERN_SUCCESS_CUTIN',
        priority: 42,
        durationMs: 1700,
        badge: '✅ 预言命中',
        headline: `能量兑现 · ${cleanName}!`,
        subtitle: cleanReason,
        side: event.category === 'BEARISH' ? 'SHORT' : 'LONG',
      };
    }

    return {
      id: `pat-fail-${Math.round(now)}`,
      mode: 'PATTERN_FAILED_CUTIN',
      priority: 42,
      durationMs: 1700,
      badge: '💥 剧本反转',
      headline: `走势击碎 · ${cleanName}反转!`,
      subtitle: cleanReason,
      side: event.category === 'BULLISH' ? 'SHORT' : 'LONG',
    };
  }

  if (event.kind === 'CROSSOVER') {
    if (event.crossKind === 'GOLDEN') {
      return {
        id: `sword-gold-${Math.round(now)}`,
        mode: 'SWORD_SLASH_CROSS',
        priority: 25,
        durationMs: 1100,
        badge: '🔥 双线交汇',
        headline: '🔥 烈焰交汇觉醒!',
        subtitle: '快线上穿 · 上冲蓄势!',
        side: 'LONG',
        swordVariant: 'GOLDEN_CROSS',
      };
    }
    return {
      id: `sword-death-${Math.round(now)}`,
      mode: 'SWORD_SLASH_CROSS',
      priority: 25,
      durationMs: 1100,
      badge: '⚡ 双线交汇',
      headline: '⚡ 疾风交汇降临!',
      subtitle: '快线下穿 · 下压反攻!',
      side: 'SHORT',
      swordVariant: 'DEATH_CROSS',
    };
  }

  if (event.kind === 'NEEDLE_STAB') {
    if (event.dir === 'UP') {
      return {
        id: `needle-up-${Math.round(now)}`,
        mode: 'NEEDLE_GLASS_SHATTER',
        priority: 46,
        durationMs: 1600,
        badge: '⚡ 慢镜定格 · 破屏预警',
        headline: '⚡ 向上突刺 · 玻璃震碎！',
        subtitle: '能量尖峰穿顶 · 慢动作屏裂定格!',
        side: 'LONG',
        needleVariant: 'STAB_UP',
      };
    }
    return {
      id: `needle-down-${Math.round(now)}`,
      mode: 'NEEDLE_GLASS_SHATTER',
      priority: 46,
      durationMs: 1600,
      badge: '⚡ 慢镜定格 · 疾风屏裂',
      headline: '⚡ 向下突刺 · 屏裂震击！',
      subtitle: '下压尖刺探底 · 慢动作屏裂定格!',
      side: 'SHORT',
      needleVariant: 'STAB_DOWN',
    };
  }

  if (event.kind === 'NEEDLE_SNAPBACK') {
    const isUpRecoil = event.dir === 'UP';
    return {
      id: `needle-snap-${event.dir.toLowerCase()}-${Math.round(now)}`,
      mode: 'NEEDLE_GLASS_SHATTER',
      priority: 40,
      durationMs: 1350,
      badge: '⚡ 极速回弹 · 破镜反击',
      headline: '⚡ 极速回弹 · 破镜反击！',
      subtitle: isUpRecoil ? '深V极速回弹 · 能量瞬间反转!' : '冲高急速回落 · 下压强势反击!',
      side: isUpRecoil ? 'LONG' : 'SHORT',
      needleVariant: isUpRecoil ? 'SNAPBACK_UP' : 'SNAPBACK_DOWN',
    };
  }

  if (event.kind === 'RECORD_BREAK') {
    if (event.recordKind === 'NEW_HIGH') {
      return {
        id: `sword-hi-${Math.round(now)}`,
        mode: 'SWORD_SLASH_CROSS',
        priority: 52,
        durationMs: 1700,
        badge: '🔥 炽金破顶 · 冲破云霄',
        headline: '👑 刷新最高能量 · 冲破云霄！',
        subtitle: '🔥 突破本局最高能量 · 燃爆全场！',
        side: 'LONG',
        swordVariant: 'NEW_HIGH',
      };
    }
    return {
      id: `sword-lo-${Math.round(now)}`,
      mode: 'SWORD_SLASH_CROSS',
      priority: 52,
      durationMs: 1700,
      badge: '⚡ 疾风裂底 · 深渊探底',
      headline: '⚡ 刷新最低点 · 疾风裂变！',
      subtitle: '⚡ 探穿本局最低谷值 · 疾风席卷！',
      side: 'SHORT',
      swordVariant: 'NEW_LOW',
    };
  }

  return null;
}

/**
 * Priority-ranked, strictly throttled cut-in transition engine so lower-priority events
 * never interrupt top gifts/limits/macro cut-ins and burst triggers never strobe.
 */
export function applyChuuniCutInTrigger(
  state: ChuuniThrottleState,
  incoming: ChuuniCutInPayload,
  now: number
): { accepted: boolean; nextState: ChuuniThrottleState } {
  const active = state.active && state.active.expiresAt > now ? state.active : null;

  // Keep K-line stage unobstructed while WipeoutStormSpectacle grand animation is playing
  if (
    state.liquidationBurstClearUntil !== undefined &&
    now < state.liquidationBurstClearUntil &&
    !(incoming.mode === 'KING_DESCENT' && incoming.priority >= 90)
  ) {
    return { accepted: false, nextState: state };
  }

  const isRecordBreakCutIn =
    incoming.mode === 'SWORD_SLASH_CROSS' &&
    (incoming.swordVariant === 'NEW_HIGH' || incoming.swordVariant === 'NEW_LOW');
  const isLightweightSwordCross = incoming.mode === 'SWORD_SLASH_CROSS' && !isRecordBreakCutIn;

  // Lightweight sword slash (GOLDEN_CROSS / DEATH_CROSS) NEVER preempts any active cut-in
  // or fires right after a major spectacle; dedicated NEW_HIGH / NEW_LOW spectacles use priority ranking
  if (isLightweightSwordCross) {
    if (active) {
      return { accepted: false, nextState: state };
    }
    if (state.lastMajorEndAt > 0 && now - state.lastMajorEndAt < CHUUNI_SWORD_POST_MAJOR_QUIET_MS) {
      return { accepted: false, nextState: state };
    }
  }

  // Active preemption guard
  if (active) {
    if (incoming.priority < active.priority) {
      return { accepted: false, nextState: state };
    }
    if (incoming.priority === active.priority) {
      const minLockMs = incoming.mode === 'KING_DESCENT' ? 650 : 1100;
      if (now - active.startedAt < minLockMs) {
        return { accepted: false, nextState: state };
      }
    }
  }

  // Per-mode cooldown guard (strictly higher-priority KING_DESCENT overrides same-mode cooldown;
  // NEW_HIGH / NEW_LOW spectacles bypass shared SWORD_SLASH_CROSS cooldown when switching from
  // a different swordVariant such as GOLDEN_CROSS / DEATH_CROSS or the opposite NEW_HIGH <-> NEW_LOW;
  // opposite STAB_UP <-> STAB_DOWN spectacles may fire once prior cut-in finishes)
  const lastAt = state.lastModeAt[incoming.mode];
  const isKingUpgrade =
    incoming.mode === 'KING_DESCENT' && active !== null && incoming.priority > active.priority;
  const isDistinctRecordBreak =
    isRecordBreakCutIn &&
    state.lastSwordVariant !== undefined &&
    incoming.swordVariant !== state.lastSwordVariant;
  const isOppositeNeedleStab =
    !active &&
    incoming.mode === 'NEEDLE_GLASS_SHATTER' &&
    incoming.needleVariant !== undefined &&
    state.lastNeedleVariant !== undefined &&
    incoming.needleVariant !== state.lastNeedleVariant;
  if (
    !isKingUpgrade &&
    !isDistinctRecordBreak &&
    !isOppositeNeedleStab &&
    lastAt !== undefined &&
    now - lastAt < CHUUNI_MODE_COOLDOWN_MS[incoming.mode]
  ) {
    return { accepted: false, nextState: state };
  }

  const nextActive: ActiveChuuniCutIn = {
    ...incoming,
    startedAt: now,
    expiresAt: now + incoming.durationMs,
  };

  const advancesMajorQuiet =
    incoming.mode !== 'SWORD_SLASH_CROSS' && incoming.mode !== 'NEEDLE_GLASS_SHATTER';

  return {
    accepted: true,
    nextState: {
      active: nextActive,
      lastModeAt: {
        ...state.lastModeAt,
        [incoming.mode]: now,
      },
      lastMajorEndAt: advancesMajorQuiet
        ? Math.max(state.lastMajorEndAt, nextActive.expiresAt)
        : state.lastMajorEndAt,
      lastSwordVariant:
        incoming.mode === 'SWORD_SLASH_CROSS' ? incoming.swordVariant : state.lastSwordVariant,
      lastNeedleVariant:
        incoming.mode === 'NEEDLE_GLASS_SHATTER' ? incoming.needleVariant : state.lastNeedleVariant,
    },
  };
}

/** Precomputed manga speedline wedge geometry around the 1080×1920 perimeter (center kept clear!) */
const SPEEDLINE_WEDGES = Array.from({ length: 36 }, (_, idx) => {
  const angleDeg = idx * 10 + (idx % 3) * 1.4;
  const rad = (angleDeg * Math.PI) / 180;
  const spread = ((idx % 2 === 0 ? 1.55 : 0.95) * Math.PI) / 180;
  const innerR = idx % 3 === 0 ? 410 : 485;
  const outerR = 1220;
  const cx = 540;
  const cy = 760;
  const x1 = cx + Math.cos(rad) * innerR;
  const y1 = cy + Math.sin(rad) * innerR;
  const x2 = cx + Math.cos(rad - spread) * outerR;
  const y2 = cy + Math.sin(rad - spread) * outerR;
  const x3 = cx + Math.cos(rad + spread) * outerR;
  const y3 = cy + Math.sin(rad + spread) * outerR;
  return {
    key: idx,
    points: `${x1.toFixed(1)},${y1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)} ${x3.toFixed(1)},${y3.toFixed(1)}`,
    isGold: idx % 3 === 0,
  };
});

/** Precomputed diamond ice crystal positions for FREEZE_ZERO */
const ICE_SHARDS = [
  { id: 0, left: '7%', top: '14%', size: 28, delay: '0ms' },
  { id: 1, left: '84%', top: '18%', size: 34, delay: '80ms' },
  { id: 2, left: '16%', top: '34%', size: 22, delay: '140ms' },
  { id: 3, left: '76%', top: '42%', size: 26, delay: '60ms' },
  { id: 4, left: '10%', top: '58%', size: 30, delay: '180ms' },
  { id: 5, left: '88%', top: '62%', size: 24, delay: '110ms' },
  { id: 6, left: '28%', top: '22%', size: 20, delay: '220ms' },
  { id: 7, left: '66%', top: '26%', size: 24, delay: '160ms' },
  { id: 8, left: '22%', top: '72%', size: 28, delay: '90ms' },
  { id: 9, left: '72%', top: '74%', size: 32, delay: '200ms' },
] as const;

/** Precomputed golden heaven light-pillar columns for MIRACLE_RESCUE */
const HEAVEN_PILLARS = [
  { id: 0, left: '6%', width: '11%', opacity: 0.28 },
  { id: 1, left: '21%', width: '14%', opacity: 0.42 },
  { id: 2, left: '40%', width: '20%', opacity: 0.52 },
  { id: 3, left: '65%', width: '14%', opacity: 0.4 },
  { id: 4, left: '83%', width: '11%', opacity: 0.28 },
] as const;

const EVA_HAZARD_ROW = '⚠ 警戒 · 警报 ⚠  '.repeat(12);

/** Precomputed diagonal shatter shards along the screen-split crack for PATTERN_FAILED_CUTIN */
const SHATTER_SPLIT_SHARDS = [
  { id: 0, points: '830,360 905,315 885,405', fill: '#FF3B4E', dx: '26px', dy: '-18px', rot: '18deg' },
  { id: 1, points: '740,515 670,485 715,565', fill: '#C084FC', dx: '-34px', dy: '14px', rot: '-24deg' },
  { id: 2, points: '635,695 725,660 690,745', fill: '#E879F9', dx: '38px', dy: '-12px', rot: '22deg' },
  { id: 3, points: '525,855 445,830 495,915', fill: '#FF3B4E', dx: '-42px', dy: '20px', rot: '-28deg' },
  { id: 4, points: '445,1035 525,1010 490,1095', fill: '#C084FC', dx: '30px', dy: '24px', rot: '19deg' },
  { id: 5, points: '325,1215 245,1185 290,1275', fill: '#E879F9', dx: '-36px', dy: '28px', rot: '-22deg' },
  { id: 6, points: '255,1420 330,1390 295,1475', fill: '#FF3B4E', dx: '28px', dy: '32px', rot: '25deg' },
  { id: 7, points: '175,1575 110,1545 145,1635', fill: '#C084FC', dx: '-24px', dy: '30px', rot: '-18deg' },
] as const;

/** Precomputed flying reflective glass triangles for NEEDLE_GLASS_SHATTER */
const NEEDLE_GLASS_SHARDS = [
  { id: 0, points: '540,510 592,452 618,520', dx: '84px', dy: '-96px', rot: '42deg', tone: 0 },
  { id: 1, points: '525,530 455,468 486,548', dx: '-92px', dy: '-88px', rot: '-38deg', tone: 1 },
  { id: 2, points: '615,585 695,555 668,635', dx: '125px', dy: '-44px', rot: '54deg', tone: 2 },
  { id: 3, points: '465,610 382,575 415,655', dx: '-118px', dy: '-36px', rot: '-46deg', tone: 0 },
  { id: 4, points: '645,670 742,650 704,728', dx: '138px', dy: '48px', rot: '36deg', tone: 1 },
  { id: 5, points: '435,695 342,672 378,754', dx: '-132px', dy: '52px', rot: '-52deg', tone: 2 },
  { id: 6, points: '575,715 636,785 556,796', dx: '68px', dy: '115px', rot: '34deg', tone: 0 },
  { id: 7, points: '495,725 432,796 512,806', dx: '-76px', dy: '124px', rot: '-40deg', tone: 1 },
  { id: 8, points: '765,420 845,385 815,468', dx: '105px', dy: '-110px', rot: '62deg', tone: 2 },
  { id: 9, points: '295,435 215,395 250,482', dx: '-108px', dy: '-102px', rot: '-58deg', tone: 0 },
  { id: 10, points: '810,825 895,795 855,882', dx: '112px', dy: '98px', rot: '48deg', tone: 1 },
  { id: 11, points: '255,845 170,815 212,902', dx: '-115px', dy: '104px', rot: '-44deg', tone: 2 },
  { id: 12, points: '555,405 605,342 532,352', dx: '34px', dy: '-136px', rot: '28deg', tone: 0 },
  { id: 13, points: '528,835 582,895 504,905', dx: '-28px', dy: '144px', rot: '-32deg', tone: 1 },
] as const;

/** Precomputed upward zenith solar ray wedges for NEW_HIGH */
const ZENITH_UPWARD_RAYS = Array.from({ length: 14 }, (_, idx) => {
  const spreadDeg = -76 + (idx / 13) * 152;
  const rad = ((spreadDeg - 90) * Math.PI) / 180;
  const half = ((idx % 2 === 0 ? 3.2 : 1.9) * Math.PI) / 180;
  const ox = 540;
  const oy = 760;
  const rOut = 1040;
  const x2 = ox + Math.cos(rad - half) * rOut;
  const y2 = oy + Math.sin(rad - half) * rOut;
  const x3 = ox + Math.cos(rad + half) * rOut;
  const y3 = oy + Math.sin(rad + half) * rOut;
  return {
    key: idx,
    points: `${ox},${oy} ${x2.toFixed(1)},${y2.toFixed(1)} ${x3.toFixed(1)},${y3.toFixed(1)}`,
    isGold: idx % 2 === 0,
  };
});

/** Precomputed rising golden confetti / starburst gems for NEW_HIGH (negative dy = strictly soaring UP!) */
const NEW_HIGH_CONFETTI = [
  { id: 0, points: '165,780 184,744 203,780 184,816', dx: '-34px', dy: '-210px', rot: '45deg', col: '#FFD166' },
  { id: 1, points: '270,840 286,812 302,840 286,868', dx: '-18px', dy: '-185px', rot: '-35deg', col: '#FF5C6C' },
  { id: 2, points: '378,760 398,726 418,760 398,794', dx: '-24px', dy: '-235px', rot: '58deg', col: '#FFF3B0' },
  { id: 3, points: '485,825 502,796 519,825 502,854', dx: '12px', dy: '-245px', rot: '-42deg', col: '#FFD166' },
  { id: 4, points: '592,775 612,740 632,775 612,810', dx: '26px', dy: '-220px', rot: '52deg', col: '#FF3B4E' },
  { id: 5, points: '710,835 726,806 742,835 726,864', dx: '32px', dy: '-195px', rot: '-48deg', col: '#FEF08A' },
  { id: 6, points: '828,768 848,732 868,768 848,804', dx: '42px', dy: '-225px', rot: '40deg', col: '#FFD166' },
  { id: 7, points: '918,845 934,818 950,845 934,872', dx: '38px', dy: '-175px', rot: '-55deg', col: '#FF5C6C' },
  { id: 8, points: '235,515 251,488 267,515 251,542', dx: '-28px', dy: '-165px', rot: '36deg', col: '#FFF3B0' },
  { id: 9, points: '842,505 858,478 874,505 858,532', dx: '30px', dy: '-165px', rot: '-36deg', col: '#FFD166' },
] as const;

/** Precomputed falling glacial frost shards for NEW_LOW (positive dy = strictly plummeting DOWN!) */
const NEW_LOW_FROST_SHARDS = [
  { id: 0, points: '170,480 202,445 190,520', dx: '-28px', dy: '215px', rot: '-38deg', tone: 0 },
  { id: 1, points: '295,435 330,410 315,488', dx: '-18px', dy: '240px', rot: '32deg', tone: 1 },
  { id: 2, points: '428,490 462,462 448,540', dx: '-22px', dy: '225px', rot: '-46deg', tone: 2 },
  { id: 3, points: '548,455 585,430 568,512', dx: '16px', dy: '255px', rot: '42deg', tone: 0 },
  { id: 4, points: '665,495 702,468 684,548', dx: '24px', dy: '230px', rot: '-34deg', tone: 1 },
  { id: 5, points: '795,442 832,418 814,496', dx: '30px', dy: '210px', rot: '48deg', tone: 2 },
  { id: 6, points: '905,498 938,470 924,546', dx: '26px', dy: '195px', rot: '-40deg', tone: 0 },
  { id: 7, points: '340,780 376,754 358,832', dx: '-34px', dy: '190px', rot: '-52deg', tone: 1 },
  { id: 8, points: '532,810 568,784 552,864', dx: '12px', dy: '210px', rot: '36deg', tone: 2 },
  { id: 9, points: '740,785 776,758 758,836', dx: '36px', dy: '185px', rot: '44deg', tone: 0 },
] as const;

const ZENITH_GOLD_PILLARS = [
  { id: 0, left: '7%', width: '10%', opacity: 0.34, col: '#FF3B4E' },
  { id: 1, left: '22%', width: '13%', opacity: 0.48, col: '#FFD166' },
  { id: 2, left: '41%', width: '18%', opacity: 0.58, col: '#FEF08A' },
  { id: 3, left: '65%', width: '13%', opacity: 0.48, col: '#FFD166' },
  { id: 4, left: '83%', width: '10%', opacity: 0.34, col: '#FF3B4E' },
] as const;

export interface ChuuniCutInViewProps {
  cutIn: ChuuniCutInPayload;
  bg: StageBgMode;
}

/**
 * Pure presentation renderer for all 9 Full-Screen Anime / Chuunibyou Cut-In modes.
 * Exported separately so SSR/unit tests can render and audit every mode across dark & chroma themes.
 */
export function ChuuniCutInView({ cutIn, bg }: ChuuniCutInViewProps) {
  const isChroma = bg === 'chroma';
  const durStyle = {
    '--chuuni-dur': `${cutIn.durationMs}ms`,
  } as CSSProperties;

  if (cutIn.mode === 'NEEDLE_GLASS_SHATTER') {
    const nv = cutIn.needleVariant ?? 'STAB_DOWN';
    const isUpStab = nv === 'STAB_UP';
    const isSnap = nv === 'SNAPBACK_UP' || nv === 'SNAPBACK_DOWN';
    const primary = isUpStab ? '#FFD166' : isSnap ? '#FEF08A' : '#38BDF8';
    const secondary = isUpStab ? '#FF3B4E' : isSnap ? '#38BDF8' : '#22D3EE';
    const crackCy = isUpStab ? 545 : isSnap ? 620 : 695;
    const shardPalette: readonly [string, string, string] = isUpStab
      ? ['#F8FAFC', '#FFD166', '#BAE6FD']
      : isSnap
        ? ['#FFFFFF', '#FEF08A', '#67E8F9']
        : ['#F0F9FF', '#67E8F9', '#38BDF8'];

    return (
      <div
        data-chuuni-mode={cutIn.mode}
        data-chuuni-variant={nv}
        style={durStyle}
        className="anim-chuuni-overlay-fade pointer-events-none absolute inset-0 overflow-hidden"
      >
        {/* Bullet-Time Slow-Mo Focus Vignette (dark/transparent ONLY; zero alpha bleed in chroma!) */}
        {!isChroma && (
          <div
            className="absolute inset-0"
            style={{
              background: isUpStab
                ? 'radial-gradient(ellipse 64% 44% at 50% 34%, rgba(255,209,102,0.04) 24%, rgba(127,29,29,0.28) 72%, rgba(4,8,20,0.68) 100%)'
                : 'radial-gradient(ellipse 64% 44% at 50% 38%, rgba(56,189,248,0.04) 24%, rgba(12,74,110,0.3) 72%, rgba(4,8,20,0.68) 100%)',
            }}
          />
        )}

        {/* Bullet-Time 4-Corner Cinema Viewfinder Brackets (100% chroma-safe solid crisp strokes) */}
        <svg
          viewBox="0 0 1080 1920"
          className="anim-chuuni-frost absolute inset-0 h-full w-full"
          aria-hidden="true"
        >
          <g fill="none" stroke={primary} strokeWidth={isChroma ? 8 : 7} strokeLinecap="square">
            <polyline points="28,255 28,175 112,175" />
            <polyline points="968,175 1052,175 1052,255" />
            <polyline points="28,1440 28,1520 112,1520" />
            <polyline points="968,1520 1052,1520 1052,1440" />
          </g>
          <g fill="none" stroke={secondary} strokeWidth="3.5" strokeLinecap="square">
            <polyline points="42,240 42,189 96,189" />
            <polyline points="984,189 1038,189 1038,240" />
            <polyline points="42,1455 42,1506 96,1506" />
            <polyline points="984,1506 1038,1506 1038,1455" />
          </g>
        </svg>

        {/* Full-Screen Jagged Crystalline Edge Cracks + Radial Spiderweb + 14 Flying Glass Triangles */}
        <svg
          viewBox="0 0 1080 1920"
          className="anim-chuuni-lightning-flash absolute inset-0 h-full w-full"
          aria-hidden="true"
        >
          {/* Outer prismatic refraction glass fractures radiating from K-line impact epicenter */}
          <g
            fill="none"
            stroke={isChroma ? '#38BDF8' : '#BAE6FD'}
            strokeWidth={isChroma ? 7 : 9}
            strokeOpacity={isChroma ? 0.92 : 0.62}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points={`540,${crackCy} 435,${crackCy - 115} 310,${crackCy - 210} 135,${crackCy - 370} 18,175`} />
            <polyline points={`540,${crackCy} 668,${crackCy - 108} 795,${crackCy - 235} 945,${crackCy - 355} 1068,185`} />
            <polyline points={`540,${crackCy} 740,${crackCy - 24} 918,${crackCy + 35} 1072,${crackCy + 110}`} />
            <polyline points={`540,${crackCy} 335,${crackCy + 18} 152,${crackCy - 45} 12,${crackCy - 115}`} />
            <polyline points={`540,${crackCy} 655,${crackCy + 145} 805,${crackCy + 315} 970,${crackCy + 540} 1066,1510`} />
            <polyline points={`540,${crackCy} 420,${crackCy + 152} 265,${crackCy + 330} 105,${crackCy + 565} 18,1505`} />
            <polyline points={`540,${crackCy} 525,${crackCy - 195} 568,${crackCy - 365} 535,165`} />
            <polyline points={`540,${crackCy} 565,${crackCy + 215} 512,${crackCy + 455} 548,1495`} />
          </g>

          {/* Concentric crystalline spiderweb cross-fractures + screen edge cracks */}
          <g
            fill="none"
            stroke="#E0F2FE"
            strokeWidth="3"
            strokeOpacity={isChroma ? 0.95 : 0.78}
            strokeLinejoin="round"
          >
            <polygon
              points={`540,${crackCy - 130} 650,${crackCy - 72} 690,${crackCy + 20} 635,${crackCy + 118} 540,${crackCy + 148} 442,${crackCy + 112} 392,${crackCy + 15} 436,${crackCy - 78}`}
            />
            <polygon
              points={`540,${crackCy - 265} 755,${crackCy - 165} 855,${crackCy + 25} 762,${crackCy + 235} 540,${crackCy + 295} 325,${crackCy + 225} 232,${crackCy - 18} 332,${crackCy - 172}`}
            />
            {/* Edge fracture forks at top-left, top-right, bottom-left, bottom-right */}
            <polyline points="0,340 125,388 195,355 245,418" />
            <polyline points="1080,365 942,412 872,380 822,442" />
            <polyline points="0,1210 132,1162 215,1215 268,1170" />
            <polyline points="1080,1235 948,1185 864,1232 810,1190" />
          </g>

          {/* Razor-sharp pure-white primary glass fracture highlight cores */}
          <g
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="3.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points={`540,${crackCy} 435,${crackCy - 115} 310,${crackCy - 210} 135,${crackCy - 370} 18,175`} />
            <polyline points={`540,${crackCy} 668,${crackCy - 108} 795,${crackCy - 235} 945,${crackCy - 355} 1068,185`} />
            <polyline points={`540,${crackCy} 740,${crackCy - 24} 918,${crackCy + 35} 1072,${crackCy + 110}`} />
            <polyline points={`540,${crackCy} 335,${crackCy + 18} 152,${crackCy - 45} 12,${crackCy - 115}`} />
            <polyline points={`540,${crackCy} 655,${crackCy + 145} 805,${crackCy + 315} 970,${crackCy + 540} 1066,1510`} />
            <polyline points={`540,${crackCy} 420,${crackCy + 152} 265,${crackCy + 330} 105,${crackCy + 565} 18,1505`} />
          </g>

          {/* 14 Flying Reflective Glass Triangles bursting outward from shatter zone */}
          {NEEDLE_GLASS_SHARDS.map((sh) => (
            <polygon
              key={sh.id}
              points={sh.points}
              fill={shardPalette[sh.tone]}
              fillOpacity={isChroma ? 0.94 : 0.78}
              stroke="#FFFFFF"
              strokeWidth="2.4"
              className="anim-chuuni-shatter-split"
              style={
                {
                  '--shard-dx': sh.dx,
                  '--shard-dy': sh.dy,
                  '--shard-rot': sh.rot,
                } as CSSProperties
              }
            />
          ))}
        </svg>

        <ChuuniSlantedCutInBand
          badge={cutIn.badge}
          headline={cutIn.headline}
          subtitle={cutIn.subtitle}
          isChroma={isChroma}
          accentColor={primary}
          trimColor={secondary}
          solidBg={isUpStab ? '#2d0c16' : isSnap ? '#151936' : '#091d36'}
          gradBg={
            isUpStab
              ? 'linear-gradient(96deg, rgba(69,10,20,0.94) 0%, rgba(180,83,9,0.92) 50%, rgba(127,29,29,0.94) 100%)'
              : isSnap
                ? 'linear-gradient(96deg, rgba(23,37,84,0.94) 0%, rgba(14,116,144,0.92) 50%, rgba(120,53,15,0.94) 100%)'
                : 'linear-gradient(96deg, rgba(8,47,73,0.95) 0%, rgba(14,116,144,0.92) 50%, rgba(30,27,75,0.95) 100%)'
          }
          topClass="top-[29%]"
        />
      </div>
    );
  }

  if (cutIn.mode === 'SWORD_SLASH_CROSS') {
    // Dedicated Unmistakable NEW_HIGH (炽金破顶·冲破云霄): Blazing Gold/Crimson Upward Zenith Rays + Crown-Burst + Rising Pillars & Confetti
    if (cutIn.swordVariant === 'NEW_HIGH') {
      return (
        <div
          data-chuuni-mode={cutIn.mode}
          data-chuuni-variant="NEW_HIGH"
          style={durStyle}
          className="anim-chuuni-overlay-fade pointer-events-none absolute inset-0 overflow-hidden"
        >
          {!isChroma && (
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse 72% 52% at 50% 34%, rgba(255,209,102,0.08) 20%, rgba(245,158,11,0.3) 68%, rgba(153,27,45,0.52) 100%)',
              }}
            />
          )}

          {/* Rising Golden-Crimson Light Pillars surging skyward */}
          <div className="anim-chuuni-beams absolute inset-0">
            {ZENITH_GOLD_PILLARS.map((beam) => (
              <div
                key={beam.id}
                className="absolute inset-y-0"
                style={{
                  left: beam.left,
                  width: beam.width,
                  opacity: isChroma ? 0.82 : beam.opacity,
                  background: isChroma
                    ? beam.col
                    : `linear-gradient(0deg, rgba(255,59,78,0.12) 0%, rgba(255,209,102,0.56) 46%, rgba(255,251,235,0.92) 86%, rgba(255,251,235,0) 100%)`,
                }}
              />
            ))}
          </div>

          {/* Upward Solar Zenith Ray Fan + Rising Golden Confetti Sparks + Vector Crown-Burst Header */}
          <svg
            viewBox="0 0 1080 1920"
            className="absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <g className="anim-chuuni-speedlines" style={{ transformOrigin: '540px 760px' }}>
              {ZENITH_UPWARD_RAYS.map((ray) => (
                <polygon
                  key={ray.key}
                  points={ray.points}
                  fill={ray.isGold ? '#FFD166' : '#FF3B4E'}
                  fillOpacity={isChroma ? 0.84 : ray.isGold ? 0.34 : 0.28}
                />
              ))}
            </g>

            {/* Golden Crown-Burst Crest hovering majestically above the NEW_HIGH header */}
            <g className="anim-chuuni-text-slam" style={{ transformOrigin: '540px 485px' }}>
              <polygon
                points="448,518 432,438 494,474 540,408 586,474 648,438 632,518"
                fill="#FFD166"
                stroke="#FFFBEB"
                strokeWidth="6"
                strokeLinejoin="round"
              />
              <rect x="446" y="518" width="188" height="18" rx="6" fill="#FF3B4E" stroke="#FEF08A" strokeWidth="4" />
              <circle cx="540" cy="404" r="11" fill="#FFFBEB" />
              <circle cx="430" cy="434" r="9" fill="#FFFBEB" />
              <circle cx="650" cy="434" r="9" fill="#FFFBEB" />
            </g>

            {/* Rising Golden-Crimson Confetti & Starburst Gems soaring UPWARD */}
            {NEW_HIGH_CONFETTI.map((gem) => (
              <polygon
                key={gem.id}
                points={gem.points}
                fill={gem.col}
                fillOpacity={isChroma ? 0.96 : 0.9}
                stroke="#FFFFFF"
                strokeWidth="2"
                className="anim-chuuni-shatter-split"
                style={
                  {
                    '--shard-dx': gem.dx,
                    '--shard-dy': gem.dy,
                    '--shard-rot': gem.rot,
                  } as CSSProperties
                }
              />
            ))}
          </svg>

          {isChroma && <div className="absolute inset-3 border-[4px] border-[#ffd166]" />}

          <ChuuniSlantedCutInBand
            badge={cutIn.badge}
            headline={cutIn.headline}
            subtitle={cutIn.subtitle}
            isChroma={isChroma}
            accentColor="#FEF08A"
            trimColor="#FF3B4E"
            solidBg="#3b0d14"
            gradBg="linear-gradient(96deg, rgba(127,29,29,0.95) 0%, rgba(217,119,6,0.94) 50%, rgba(153,27,45,0.95) 100%)"
            topClass="top-[30%]"
          />
        </div>
      );
    }

    // Dedicated Unmistakable NEW_LOW (疾风裂底·深渊探底): Emerald-Green (Chroma-Safe Cyan) Abyssal Fracture Crack + Falling Shards
    if (cutIn.swordVariant === 'NEW_LOW') {
      const frostShardPalette: readonly [string, string, string] = isChroma
        ? ['#E0F2FE', '#67E8F9', '#06B6D4']
        : ['#D1FAE5', '#34D399', '#00D084'];
      const crackPrimary = isChroma ? '#06B6D4' : '#00D084';
      const crackGlow = isChroma ? '#38BDF8' : '#2EF0A5';

      return (
        <div
          data-chuuni-mode={cutIn.mode}
          data-chuuni-variant="NEW_LOW"
          style={durStyle}
          className="anim-chuuni-overlay-fade pointer-events-none absolute inset-0 overflow-hidden"
        >
          {!isChroma && (
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse 70% 52% at 50% 44%, rgba(6,78,59,0.06) 22%, rgba(5,150,105,0.34) 72%, rgba(4,47,46,0.62) 100%)',
              }}
            />
          )}

          {/* Perimeter Shard Frame */}
          <div className="anim-chuuni-frost absolute inset-0">
            <svg viewBox="0 0 1080 1920" className="absolute inset-0 h-full w-full" aria-hidden="true">
              <g
                fill={isChroma ? '#22D3EE' : '#6EE7B7'}
                fillOpacity={isChroma ? 0.9 : 0.42}
                stroke={isChroma ? '#E0F2FE' : '#D1FAE5'}
                strokeWidth="3"
              >
                {/* Sharp 4-corner glacial ice stalactite clusters */}
                <polygon points="0,0 280,0 165,88 108,186 58,242 0,320" />
                <polygon points="1080,0 800,0 915,88 972,186 1022,242 1080,320" />
                <polygon points="0,1920 295,1920 175,1815 112,1720 48,1648 0,1560" />
                <polygon points="1080,1920 785,1920 905,1815 968,1720 1032,1648 1080,1560" />
                {/* Side frost teeth */}
                <polygon points="0,560 72,620 28,675 94,740 0,805" />
                <polygon points="1080,560 1008,620 1052,675 986,740 1080,805" />
              </g>
              <rect
                x="10"
                y="10"
                width="1060"
                height="1900"
                fill="none"
                stroke={crackGlow}
                strokeWidth={isChroma ? 7 : 9}
                strokeOpacity={isChroma ? 1 : 0.78}
              />
            </svg>
          </div>

          {/* Jagged Abyssal Fracture Crack ripping DOWNWARD across the frozen floor + Falling Frost Shards */}
          <svg
            viewBox="0 0 1080 1920"
            className="anim-chuuni-lightning-flash absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            {/* Primary abyssal floor fracture chasm */}
            <polyline
              points="46,745 235,778 338,732 495,792 542,762 688,805 842,742 1038,782"
              fill="none"
              stroke={crackPrimary}
              strokeWidth={isChroma ? 14 : 20}
              strokeOpacity={isChroma ? 0.96 : 0.56}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="542,762 498,948 566,1045 478,1255 552,1395 492,1625 538,1810"
              fill="none"
              stroke={crackGlow}
              strokeWidth={isChroma ? 14 : 22}
              strokeOpacity={isChroma ? 0.96 : 0.62}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Branching abyssal ice cracks */}
            <polyline
              points="498,948 332,1028 210,1155"
              fill="none"
              stroke={crackPrimary}
              strokeWidth="7"
              strokeLinecap="round"
            />
            <polyline
              points="566,1045 745,1125 878,1245"
              fill="none"
              stroke={crackGlow}
              strokeWidth="7"
              strokeLinecap="round"
            />
            {/* Razor-white icy core fissure */}
            <polyline
              points="46,745 235,778 338,732 495,792 542,762 688,805 842,742 1038,782"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="542,762 498,948 566,1045 478,1255 552,1395 492,1625 538,1810"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="4.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Falling jagged frost crystal wedges plummeting DOWNWARD */}
            {NEW_LOW_FROST_SHARDS.map((sh) => (
              <polygon
                key={sh.id}
                points={sh.points}
                fill={frostShardPalette[sh.tone]}
                fillOpacity={isChroma ? 0.95 : 0.86}
                stroke="#FFFFFF"
                strokeWidth="2.2"
                className="anim-chuuni-shatter-split"
                style={
                  {
                    '--shard-dx': sh.dx,
                    '--shard-dy': sh.dy,
                    '--shard-rot': sh.rot,
                  } as CSSProperties
                }
              />
            ))}
          </svg>

          {/* Drifting diamond ice flakes */}
          {ICE_SHARDS.slice(0, 8).map((shard) => (
            <svg
              key={shard.id}
              viewBox="0 0 32 32"
              width={shard.size}
              height={shard.size}
              className="anim-chuuni-ice-drift absolute"
              style={{
                left: shard.left,
                top: shard.top,
                animationDelay: shard.delay,
              }}
              aria-hidden="true"
            >
              <polygon
                points="16,1 29,16 16,31 3,16"
                fill={isChroma ? '#22D3EE' : '#E0F2FE'}
                fillOpacity={isChroma ? 0.95 : 0.8}
                stroke="#FFFFFF"
                strokeWidth="2"
              />
            </svg>
          ))}

          <ChuuniSlantedCutInBand
            badge={cutIn.badge}
            headline={cutIn.headline}
            subtitle={cutIn.subtitle}
            isChroma={isChroma}
            accentColor={isChroma ? '#BAE6FD' : '#A7F3D0'}
            trimColor={crackGlow}
            solidBg="#062238"
            gradBg="linear-gradient(96deg, rgba(6,78,59,0.96) 0%, rgba(5,150,105,0.92) 50%, rgba(6,58,46,0.96) 100%)"
            topClass="top-[30%]"
          />
        </div>
      );
    }

    // GOLDEN_CROSS / DEATH_CROSS: Crisp diagonal anime sword-slash gleam across the K-line zone
    const isBullSlash = cutIn.swordVariant === 'GOLDEN_CROSS';
    const primary = isBullSlash ? '#FFD166' : isChroma ? '#22D3EE' : '#A855F7';
    const secondary = isBullSlash ? '#FF3B4E' : '#38BDF8';
    const bandBg = isChroma
      ? isBullSlash
        ? '#3b1019'
        : '#10203a'
      : isBullSlash
        ? 'linear-gradient(90deg, rgba(127, 29, 29, 0.92), rgba(180, 83, 9, 0.92), rgba(127, 29, 29, 0.92))'
        : 'linear-gradient(90deg, rgba(30, 27, 75, 0.92), rgba(12, 74, 110, 0.92), rgba(30, 27, 75, 0.92))';

    return (
      <div
        data-chuuni-mode={cutIn.mode}
        style={durStyle}
        className="anim-chuuni-overlay-fade pointer-events-none absolute inset-0 overflow-hidden"
      >
        {/* Lightweight diagonal anime sword-slash gleam across the K-line zone */}
        <div className="absolute inset-x-0 top-[290px] h-[640px] overflow-hidden">
          <div
            className="anim-chuuni-sword-gleam absolute top-[45%] -left-[18%] h-[16px] w-[136%]"
            style={{
              background: isChroma
                ? primary
                : `linear-gradient(90deg, transparent 0%, ${secondary} 25%, #FFFFFF 50%, ${primary} 75%, transparent 100%)`,
              boxShadow: isChroma ? undefined : `0 0 28px ${primary}, 0 0 56px ${secondary}`,
            }}
          />
          <div className="absolute inset-x-0 top-[34%] flex justify-center">
            <div
              className="anim-chuuni-text-slam inline-flex flex-col items-center gap-1 rounded-2xl border-2 px-8 py-3"
              style={{
                background: bandBg,
                borderColor: primary,
                boxShadow: isChroma ? undefined : `0 10px 32px rgba(0,0,0,0.6), 0 0 26px ${primary}`,
              }}
            >
              <span
                className="text-[16px] font-black tracking-[0.2em]"
                style={{ color: primary }}
              >
                {cutIn.badge}
              </span>
              <span className="text-[44px] leading-tight font-black tracking-wider text-white">
                {cutIn.headline}
              </span>
              {cutIn.subtitle && (
                <span className="text-[18px] font-bold tracking-wide text-slate-100">
                  {cutIn.subtitle}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-chuuni-mode={cutIn.mode}
      style={durStyle}
      className="anim-chuuni-overlay-fade pointer-events-none absolute inset-0 overflow-hidden"
    >
      {/* 1. BULL_DOMAIN — Crimson-gold anime manga speedlines + blazing domain rim */}
      {cutIn.mode === 'BULL_DOMAIN' && (
        <>
          {!isChroma && (
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse 68% 50% at 50% 42%, rgba(255,59,78,0.04) 24%, rgba(185,28,52,0.28) 72%, rgba(127,29,29,0.52) 100%)',
              }}
            />
          )}
          <svg
            viewBox="0 0 1080 1920"
            className="anim-chuuni-speedlines absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            {SPEEDLINE_WEDGES.map((w) => (
              <polygon
                key={w.key}
                points={w.points}
                fill={w.isGold ? '#FFD166' : '#FF3B4E'}
                fillOpacity={isChroma ? 0.85 : w.isGold ? 0.34 : 0.28}
              />
            ))}
          </svg>
          {isChroma && (
            <div className="absolute inset-3 border-[4px] border-[#ff3b4e]" />
          )}
          <ChuuniSlantedCutInBand
            badge={cutIn.badge}
            headline={cutIn.headline}
            subtitle={cutIn.subtitle}
            isChroma={isChroma}
            accentColor="#FFD166"
            trimColor="#FF3B4E"
            solidBg="#2d0914"
            gradBg="linear-gradient(96deg, rgba(69,10,20,0.92) 0%, rgba(185,28,52,0.88) 48%, rgba(120,53,15,0.92) 100%)"
            topClass="top-[32%]"
          />
        </>
      )}

      {/* 2. BEAR_JUDGMENT — Classic Emerald-Green (Chroma-Safe Cyan) diagonal lightning slash + EVA hazard caution stripes */}
      {cutIn.mode === 'BEAR_JUDGMENT' && (
        <>
          {!isChroma && (
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse 66% 48% at 50% 44%, rgba(6,44,34,0.06) 22%, rgba(5,150,105,0.3) 74%, rgba(6,54,40,0.58) 100%)',
              }}
            />
          )}
          {/* Diagonal screen-split emerald lightning crack */}
          <svg
            viewBox="0 0 1080 1920"
            className="anim-chuuni-lightning-flash absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <polyline
              points="1020,120 840,360 900,400 620,760 700,810 410,1180 485,1230 160,1660 70,1800"
              fill="none"
              stroke={isChroma ? '#06B6D4' : '#00D084'}
              strokeWidth={isChroma ? 16 : 24}
              strokeOpacity={isChroma ? 0.95 : 0.52}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="1020,120 840,360 900,400 620,760 700,810 410,1180 485,1230 160,1660 70,1800"
              fill="none"
              stroke={isChroma ? '#38BDF8' : '#2EF0A5'}
              strokeWidth="9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="1020,120 840,360 900,400 620,760 700,810 410,1180 485,1230 160,1660 70,1800"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Secondary crackling forks */}
            <polyline
              points="620,760 470,710 350,820"
              fill="none"
              stroke={isChroma ? '#67E8F9' : '#6EE7B7'}
              strokeWidth="4"
              strokeLinecap="round"
            />
            <polyline
              points="410,1180 560,1260 660,1390"
              fill="none"
              stroke="#38BDF8"
              strokeWidth="4"
              strokeLinecap="round"
            />
          </svg>

          {/* EVA-style Top & Bottom Hazard Warning Stripes inside 9:16 Safe Zone */}
          <div
            className={`absolute inset-x-0 top-[166px] overflow-hidden border-y-2 py-1.5 ${
              isChroma
                ? 'border-[#06b6d4] bg-[#06182c]/95'
                : 'border-[#00d084] bg-[#06241d]/95'
            }`}
          >
            <div
              className={`anim-chuuni-hazard-scroll whitespace-nowrap text-[17px] font-black tracking-[0.22em] ${
                isChroma ? 'text-[#bae6fd]' : 'text-[#a7f3d0]'
              }`}
            >
              {EVA_HAZARD_ROW}
            </div>
          </div>
          <div
            className={`absolute inset-x-0 bottom-[392px] overflow-hidden border-y-2 py-1.5 ${
              isChroma
                ? 'border-[#38bdf8] bg-[#071529]/95'
                : 'border-[#2ef0a5] bg-[#06221c]/95'
            }`}
          >
            <div
              className={`anim-chuuni-hazard-scroll whitespace-nowrap text-[17px] font-black tracking-[0.22em] ${
                isChroma ? 'text-[#e0f2fe]' : 'text-[#d1fae5]'
              }`}
            >
              {EVA_HAZARD_ROW}
            </div>
          </div>

          <ChuuniSlantedCutInBand
            badge={cutIn.badge}
            headline={cutIn.headline}
            subtitle={cutIn.subtitle}
            isChroma={isChroma}
            accentColor={isChroma ? '#BAE6FD' : '#A7F3D0'}
            trimColor={isChroma ? '#06B6D4' : '#00D084'}
            solidBg="#071a30"
            gradBg="linear-gradient(96deg, rgba(6,58,46,0.95) 0%, rgba(5,150,105,0.9) 50%, rgba(6,78,59,0.95) 100%)"
            topClass="top-[32%]"
          />
        </>
      )}

      {/* 3. CHAOS_VORTEX — Cyber RGB glitch-split frame + rotating holographic vortex rings */}
      {cutIn.mode === 'CHAOS_VORTEX' && (
        <>
          {/* Cyber RGB glitch-split perimeter rails */}
          <div className="anim-chuuni-glitch absolute inset-0">
            <div
              className="absolute inset-3 border-[4px]"
              style={{
                borderColor: '#22D3EE',
                transform: 'translate3d(-6px, -3px, 0)',
                opacity: isChroma ? 0.95 : 0.65,
              }}
            />
            <div
              className="absolute inset-3 border-[4px]"
              style={{
                borderColor: '#E879F9',
                transform: 'translate3d(6px, 3px, 0)',
                opacity: isChroma ? 0.95 : 0.65,
              }}
            />
            {!isChroma && (
              <>
                <div className="absolute inset-x-0 top-[24%] h-[3px] bg-cyan-400/55" />
                <div className="absolute inset-x-0 top-[56%] h-[3px] bg-fuchsia-400/55" />
                <div className="absolute inset-x-0 top-[74%] h-[2px] bg-amber-300/45" />
              </>
            )}
          </div>

          {/* Counter-rotating holographic vortex rings */}
          <svg
            viewBox="0 0 1080 1920"
            className="absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <g className="anim-chuuni-vortex-cw" style={{ transformOrigin: '540px 640px' }}>
              <circle
                cx="540"
                cy="640"
                r="340"
                fill="none"
                stroke="#22D3EE"
                strokeWidth="7"
                strokeDasharray="64 28 18 22"
                strokeOpacity={isChroma ? 0.95 : 0.55}
              />
              <circle
                cx="540"
                cy="640"
                r="455"
                fill="none"
                stroke="#FFD166"
                strokeWidth="4"
                strokeDasharray="34 42"
                strokeOpacity={isChroma ? 0.9 : 0.42}
              />
            </g>
            <g className="anim-chuuni-vortex-ccw" style={{ transformOrigin: '540px 640px' }}>
              <circle
                cx="540"
                cy="640"
                r="260"
                fill="none"
                stroke="#E879F9"
                strokeWidth="6"
                strokeDasharray="48 24 12 24"
                strokeOpacity={isChroma ? 0.95 : 0.58}
              />
              <circle
                cx="540"
                cy="640"
                r="395"
                fill="none"
                stroke="#FF3B4E"
                strokeWidth="4"
                strokeDasharray="24 36"
                strokeOpacity={isChroma ? 0.9 : 0.45}
              />
            </g>
          </svg>

          <ChuuniSlantedCutInBand
            badge={cutIn.badge}
            headline={cutIn.headline}
            subtitle={cutIn.subtitle}
            isChroma={isChroma}
            accentColor="#67E8F9"
            trimColor="#E879F9"
            solidBg="#170f2e"
            gradBg="linear-gradient(96deg, rgba(12,74,110,0.92) 0%, rgba(88,28,135,0.9) 50%, rgba(131,24,67,0.92) 100%)"
            topClass="top-[32%]"
          />
        </>
      )}

      {/* 4. FREEZE_ZERO — Crystalline frost frame creeping inward from all 4 edges + flying diamond ice shards */}
      {cutIn.mode === 'FREEZE_ZERO' && (
        <>
          <div className="anim-chuuni-frost absolute inset-0">
            {!isChroma && (
              <div
                className="absolute inset-0"
                style={{
                  background:
                    'radial-gradient(ellipse 68% 52% at 50% 45%, rgba(56,189,248,0.03) 30%, rgba(14,165,233,0.24) 76%, rgba(186,230,253,0.44) 100%)',
                }}
              />
            )}
            {/* 4-corner crystalline frost spikes */}
            <svg
              viewBox="0 0 1080 1920"
              className="absolute inset-0 h-full w-full"
              aria-hidden="true"
            >
              <g
                fill={isChroma ? '#38BDF8' : '#BAE6FD'}
                fillOpacity={isChroma ? 0.9 : 0.42}
                stroke="#E0F2FE"
                strokeWidth="2.5"
              >
                {/* Top-left frost crystals */}
                <polygon points="0,0 240,0 120,90 70,180 0,270" />
                <polygon points="0,0 160,0 85,130 0,190" />
                {/* Top-right frost crystals */}
                <polygon points="1080,0 840,0 960,90 1010,180 1080,270" />
                <polygon points="1080,0 920,0 995,130 1080,190" />
                {/* Bottom-left frost crystals */}
                <polygon points="0,1920 250,1920 130,1820 75,1730 0,1640" />
                {/* Bottom-right frost crystals */}
                <polygon points="1080,1920 830,1920 950,1820 1005,1730 1080,1640" />
              </g>
              <rect
                x="10"
                y="10"
                width="1060"
                height="1900"
                fill="none"
                stroke="#7DD3FC"
                strokeWidth={isChroma ? 6 : 8}
                strokeOpacity={isChroma ? 1 : 0.72}
              />
            </svg>
          </div>

          {/* Flying diamond ice shards */}
          {ICE_SHARDS.map((shard) => (
            <svg
              key={shard.id}
              viewBox="0 0 32 32"
              width={shard.size}
              height={shard.size}
              className="anim-chuuni-ice-drift absolute"
              style={{
                left: shard.left,
                top: shard.top,
                animationDelay: shard.delay,
              }}
              aria-hidden="true"
            >
              <polygon
                points="16,1 29,16 16,31 3,16"
                fill={isChroma ? '#38BDF8' : '#E0F2FE'}
                fillOpacity={isChroma ? 0.95 : 0.78}
                stroke="#FFFFFF"
                strokeWidth="2"
              />
            </svg>
          ))}

          <ChuuniSlantedCutInBand
            badge={cutIn.badge}
            headline={cutIn.headline}
            subtitle={cutIn.subtitle}
            isChroma={isChroma}
            accentColor="#BAE6FD"
            trimColor="#38BDF8"
            solidBg="#082036"
            gradBg="linear-gradient(96deg, rgba(8,47,73,0.94) 0%, rgba(3,105,161,0.88) 50%, rgba(12,74,110,0.94) 100%)"
            topClass="top-[32%]"
          />
        </>
      )}

      {/* 5. MIRACLE_RESCUE — Vertical golden heaven light-pillars descending top-to-bottom */}
      {cutIn.mode === 'MIRACLE_RESCUE' && (
        <>
          <div className="anim-chuuni-beams absolute inset-0">
            {HEAVEN_PILLARS.map((beam) => (
              <div
                key={beam.id}
                className="absolute inset-y-0"
                style={{
                  left: beam.left,
                  width: beam.width,
                  opacity: isChroma ? 0.85 : beam.opacity,
                  background: isChroma
                    ? '#FFD166'
                    : 'linear-gradient(180deg, rgba(255,251,235,0.92) 0%, rgba(255,209,102,0.58) 42%, rgba(251,146,60,0.2) 82%, rgba(255,251,235,0) 100%)',
                }}
              />
            ))}
          </div>

          <ChuuniSlantedCutInBand
            badge={cutIn.badge}
            headline={cutIn.headline}
            subtitle={cutIn.subtitle}
            isChroma={isChroma}
            accentColor="#FEF08A"
            trimColor="#FFD166"
            solidBg="#2d1c05"
            gradBg="linear-gradient(96deg, rgba(120,53,15,0.92) 0%, rgba(217,119,6,0.9) 50%, rgba(146,64,14,0.92) 100%)"
            topClass="top-[32%]"
          />
        </>
      )}

      {/* 6. KING_DESCENT — Iconic Pachinko Rainbow/Gold Cut-In Slash + @Nickname + Speedlines */}
      {cutIn.mode === 'KING_DESCENT' && (
        <>
          {!isChroma && (
            <div
              className="absolute inset-0"
              style={{
                background:
                  cutIn.giftTier === 'LEGENDARY' || cutIn.giftTier === 'EPIC'
                    ? 'radial-gradient(ellipse 70% 50% at 50% 36%, rgba(255,209,102,0.06) 24%, rgba(245,158,11,0.28) 72%, rgba(131,24,67,0.46) 100%)'
                    : 'radial-gradient(ellipse 70% 50% at 50% 36%, rgba(255,209,102,0.05) 26%, rgba(217,119,6,0.24) 76%, rgba(69,26,3,0.46) 100%)',
              }}
            />
          )}
          <svg
            viewBox="0 0 1080 1920"
            className="anim-chuuni-speedlines absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            {SPEEDLINE_WEDGES.map((w) => (
              <polygon
                key={w.key}
                points={w.points}
                fill={
                  cutIn.giftTier === 'LEGENDARY'
                    ? w.key % 4 === 0
                      ? '#FFD166'
                      : w.key % 4 === 1
                        ? '#FF5C6C'
                        : w.key % 4 === 2
                          ? '#38BDF8'
                          : '#E879F9'
                    : w.isGold
                      ? '#FFF3B0'
                      : '#F59E0B'
                }
                fillOpacity={isChroma ? 0.88 : 0.36}
              />
            ))}
          </svg>

          <ChuuniSlantedCutInBand
            badge={cutIn.badge}
            headline={cutIn.headline}
            subtitle={cutIn.subtitle}
            nickname={cutIn.nickname}
            isChroma={isChroma}
            isRainbow={cutIn.giftTier === 'LEGENDARY' || cutIn.giftTier === 'EPIC'}
            accentColor="#FFF3B0"
            trimColor="#FFD166"
            solidBg="#2b1904"
            gradBg={
              cutIn.giftTier === 'LEGENDARY'
                ? 'linear-gradient(96deg, rgba(136,19,55,0.94) 0%, rgba(217,119,6,0.94) 34%, rgba(161,98,7,0.94) 66%, rgba(88,28,135,0.94) 100%)'
                : 'linear-gradient(96deg, rgba(120,53,15,0.94) 0%, rgba(217,119,6,0.92) 48%, rgba(154,52,18,0.94) 100%)'
            }
            topClass="top-[27%]"
          />
        </>
      )}

      {/* 8. PATTERN_SUCCESS_CUTIN — Radiant golden-neon anime confirmation band + speedline burst (1.7s) */}
      {cutIn.mode === 'PATTERN_SUCCESS_CUTIN' && (
        <>
          {!isChroma && (
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse 68% 50% at 50% 40%, rgba(255,209,102,0.05) 22%, rgba(245,158,11,0.26) 72%, rgba(120,53,15,0.48) 100%)',
              }}
            />
          )}
          <svg
            viewBox="0 0 1080 1920"
            className="anim-chuuni-speedlines absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            {SPEEDLINE_WEDGES.map((w) => (
              <polygon
                key={w.key}
                points={w.points}
                fill={w.isGold ? '#FFF3B0' : w.key % 2 === 0 ? '#FFD166' : '#FF5C6C'}
                fillOpacity={isChroma ? 0.86 : w.isGold ? 0.38 : 0.28}
              />
            ))}
          </svg>
          {isChroma && (
            <div className="absolute inset-3 border-[4px] border-[#ffd166]" />
          )}
          <ChuuniSlantedCutInBand
            badge={cutIn.badge}
            headline={cutIn.headline}
            subtitle={cutIn.subtitle}
            isChroma={isChroma}
            accentColor="#FEF08A"
            trimColor="#FFD166"
            solidBg="#2d1a04"
            gradBg="linear-gradient(96deg, rgba(120,53,15,0.94) 0%, rgba(217,119,6,0.92) 48%, rgba(153,27,45,0.92) 100%)"
            topClass="top-[30%]"
          />
        </>
      )}

      {/* 9. PATTERN_FAILED_CUTIN — Dramatic crimson-violet shatter-crack diagonal split + glitch jitter frame (1.7s) */}
      {cutIn.mode === 'PATTERN_FAILED_CUTIN' && (
        <>
          {!isChroma && (
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse 66% 48% at 50% 42%, rgba(24,8,38,0.06) 22%, rgba(136,19,55,0.32) 72%, rgba(46,16,101,0.56) 100%)',
              }}
            />
          )}
          {/* Crimson-violet glitch jitter frame */}
          <div className="anim-chuuni-glitch absolute inset-0">
            <div
              className="absolute inset-3 border-[4px]"
              style={{
                borderColor: '#FF3B4E',
                transform: 'translate3d(-6px, -3px, 0)',
                opacity: isChroma ? 0.96 : 0.72,
              }}
            />
            <div
              className="absolute inset-3 border-[4px]"
              style={{
                borderColor: '#C084FC',
                transform: 'translate3d(6px, 3px, 0)',
                opacity: isChroma ? 0.96 : 0.72,
              }}
            />
          </div>

          {/* Diagonal crimson-violet shatter-crack split + flying shards */}
          <svg
            viewBox="0 0 1080 1920"
            className="anim-chuuni-lightning-flash absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <polyline
              points="995,130 815,395 875,435 585,805 660,855 365,1245 435,1295 125,1745"
              fill="none"
              stroke="#E11D48"
              strokeWidth={isChroma ? 16 : 24}
              strokeOpacity={isChroma ? 0.95 : 0.52}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="995,130 815,395 875,435 585,805 660,855 365,1245 435,1295 125,1745"
              fill="none"
              stroke="#C084FC"
              strokeWidth="9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="995,130 815,395 875,435 585,805 660,855 365,1245 435,1295 125,1745"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="585,805 420,745 290,855"
              fill="none"
              stroke="#FF3B4E"
              strokeWidth="4.5"
              strokeLinecap="round"
            />
            <polyline
              points="660,855 820,915 935,1035"
              fill="none"
              stroke="#E879F9"
              strokeWidth="4.5"
              strokeLinecap="round"
            />
            {SHATTER_SPLIT_SHARDS.map((sh) => (
              <polygon
                key={sh.id}
                points={sh.points}
                fill={sh.fill}
                fillOpacity={isChroma ? 0.92 : 0.8}
                stroke="#FFFFFF"
                strokeWidth="2"
                className="anim-chuuni-shatter-split"
                style={
                  {
                    '--shard-dx': sh.dx,
                    '--shard-dy': sh.dy,
                    '--shard-rot': sh.rot,
                  } as CSSProperties
                }
              />
            ))}
          </svg>

          <ChuuniSlantedCutInBand
            badge={cutIn.badge}
            headline={cutIn.headline}
            subtitle={cutIn.subtitle}
            isChroma={isChroma}
            accentColor="#F5D0FE"
            trimColor="#E11D48"
            solidBg="#1d0826"
            gradBg="linear-gradient(96deg, rgba(35,8,45,0.95) 0%, rgba(159,18,57,0.9) 50%, rgba(59,7,100,0.95) 100%)"
            topClass="top-[30%]"
          />
        </>
      )}
    </div>
  );
}

interface ChuuniSlantedCutInBandProps {
  badge: string;
  headline: string;
  subtitle?: string;
  nickname?: string;
  isChroma: boolean;
  isRainbow?: boolean;
  accentColor: string;
  trimColor: string;
  solidBg: string;
  gradBg: string;
  topClass: string;
}

function ChuuniSlantedCutInBand({
  badge,
  headline,
  subtitle,
  nickname,
  isChroma,
  isRainbow = false,
  accentColor,
  trimColor,
  solidBg,
  gradBg,
  topClass,
}: ChuuniSlantedCutInBandProps) {
  const railBg = isRainbow
    ? 'linear-gradient(90deg, #ff3b4e, #ffd166, #38bdf8, #e879f9, #ffd166, #ff3b4e)'
    : `linear-gradient(90deg, transparent 0%, ${trimColor} 14%, ${accentColor} 50%, ${trimColor} 86%, transparent 100%)`;

  return (
    <div className={`absolute -inset-x-10 ${topClass}`}>
      <div
        className="anim-chuuni-slash relative overflow-hidden py-5"
        style={{
          background: isChroma ? solidBg : gradBg,
          borderTop: `4px solid ${isChroma ? accentColor : 'transparent'}`,
          borderBottom: `4px solid ${isChroma ? accentColor : 'transparent'}`,
          boxShadow: isChroma
            ? undefined
            : `0 18px 48px rgba(0, 0, 0, 0.72), 0 0 38px ${trimColor}`,
        }}
      >
        {/* Top & bottom blazing anime trim rails */}
        {!isChroma && (
          <>
            <div className="absolute inset-x-0 top-0 h-[5px]" style={{ background: railBg }} />
            <div className="absolute inset-x-0 bottom-0 h-[5px]" style={{ background: railBg }} />
            <div className="anim-shimmer-fast pointer-events-none absolute inset-y-0 w-36 bg-gradient-to-r from-transparent via-white/30 to-transparent" />
          </>
        )}

        <div className="anim-chuuni-text-slam relative flex flex-col items-center justify-center gap-1.5 px-14 text-center">
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <span
              className="rounded-full border px-3.5 py-0.5 text-[17px] leading-tight font-black tracking-[0.16em]"
              style={{
                borderColor: accentColor,
                color: accentColor,
                backgroundColor: isChroma ? '#0b1222' : 'rgba(8, 12, 24, 0.65)',
              }}
            >
              {badge}
            </span>
            {nickname && (
              <span
                className="rounded-full border border-[#ffd166] px-4 py-0.5 text-[22px] leading-tight font-black tracking-wide text-[#fef08a]"
                style={{
                  backgroundColor: isChroma ? '#451a03' : 'rgba(69, 26, 3, 0.85)',
                }}
              >
                @{nickname}
              </span>
            )}
          </div>

          <div
            className="text-[52px] leading-[1.12] font-black tracking-wider text-white"
            style={
              isChroma
                ? undefined
                : {
                    textShadow: `0 4px 18px rgba(0,0,0,0.85), 0 0 22px ${trimColor}`,
                  }
            }
          >
            {headline}
          </div>

          {subtitle && (
            <div
              className="text-[22px] leading-tight font-black tracking-wide"
              style={{ color: accentColor }}
            >
              {subtitle}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export interface FullScreenChuuniOverlayProps {
  subscribeEffects: (listener: StageEffectListener) => () => void;
  subscribeKLineVfx?: (listener: (ev: KLineVfxAudioEvent) => void) => () => void;
  bg: StageBgMode;
}

/**
 * Full-screen 1080×1920 Anime / Chuunibyou Cut-In & Domain-Expansion overlay layer.
 * Mounts cleanly inside the fixed 9:16 stage wrapper (`pointer-events-none absolute inset-0 z-[52] overflow-hidden`).
 */
export function FullScreenChuuniOverlay({
  subscribeEffects,
  subscribeKLineVfx,
  bg,
}: FullScreenChuuniOverlayProps) {
  const [activeCutIn, setActiveCutIn] = useState<ActiveChuuniCutIn | null>(null);
  const throttleRef = useRef<ChuuniThrottleState>(createInitialChuuniThrottleState());

  const dispatchPayload = useMemo(
    () => (payload: ChuuniCutInPayload | null, now: number) => {
      if (!payload) return;
      const res = applyChuuniCutInTrigger(throttleRef.current, payload, now);
      if (res.accepted) {
        throttleRef.current = res.nextState;
        setActiveCutIn(res.nextState.active);
      }
    },
    []
  );

  // Subscribe to backend stage effects (macro events, limits, cannons, mega gifts)
  useEffect(() => {
    return subscribeEffects((effect) => {
      const now = Date.now();
      if (effect.type === 'LIQUIDATION_BURST') {
        throttleRef.current = yieldChuuniForLiquidationBurst(throttleRef.current, now);
        setActiveCutIn(throttleRef.current.active);
        return;
      }
      const payload = resolveStageEffectChuuniCutIn(effect);
      dispatchPayload(payload, now);
    });
  }, [subscribeEffects, dispatchPayload]);

  // Subscribe to K-line technical VFX events (golden/death cross, session high/low break)
  useEffect(() => {
    if (!subscribeKLineVfx) return;
    return subscribeKLineVfx((ev) => {
      const now = Date.now();
      const payload = resolveKLineVfxChuuniCutIn(ev, now);
      dispatchPayload(payload, now);
    });
  }, [subscribeKLineVfx, dispatchPayload]);

  // Auto-clear expired cut-in strictly on schedule
  useEffect(() => {
    if (!activeCutIn) return;
    const delayMs = Math.max(0, activeCutIn.expiresAt - Date.now());
    const timer = window.setTimeout(() => {
      setActiveCutIn((prev) => {
        if (prev && prev.id === activeCutIn.id) {
          throttleRef.current = {
            ...throttleRef.current,
            active: null,
          };
          return null;
        }
        return prev;
      });
    }, delayMs + 40);
    return () => window.clearTimeout(timer);
  }, [activeCutIn]);

  if (!activeCutIn) return null;

  return (
    <div className="pointer-events-none absolute inset-0 z-[52] overflow-hidden">
      <ChuuniCutInView key={activeCutIn.id} cutIn={activeCutIn} bg={bg} />
    </div>
  );
}
