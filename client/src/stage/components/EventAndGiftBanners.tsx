import { useEffect, useMemo, useState } from 'react';
import {
  Compass,
  Crown,
  Flame,
  Gift,
  Mic,
  Sparkles,
  UserPlus,
  Zap,
} from 'lucide-react';
import {
  ECONOMY,
  containsForbiddenStageText,
  sanitizeChatText,
  type ActiveMarketEvent,
  type GameStateSnapshot,
  type GiftTier,
  type PositionSide,
  type StageBgMode,
  type StageEffectEvent,
} from '@livestock/shared';
import type { StageEffectListener } from '../../net/useStageSocket';
import { formatCompactScore, truncateName } from '../formatters';
import { getEventBadgeIcon, resolveActiveEventCategory } from '../klineGeometry';

export interface ActiveGiftBanner {
  id: string;
  tier: GiftTier;
  side?: PositionSide;
  title: string;
  subtitle?: string;
  expiresAt: number;
}

export const GIFT_BANNER_TIER_RANK: Readonly<Record<GiftTier, number>> = {
  MICRO: 1,
  SMALL: 2,
  MEDIUM: 3,
  LARGE: 4,
  WHALE: 5,
  EPIC: 6,
  LEGENDARY: 7,
};

export function getGiftBannerTierRank(tier: GiftTier | undefined): number {
  return (tier ? GIFT_BANNER_TIER_RANK[tier] : undefined) ?? 1;
}

export function shouldReplaceGiftBanner(
  current: Pick<ActiveGiftBanner, 'tier' | 'expiresAt'> | null,
  incomingTier: GiftTier | undefined,
  now: number
): boolean {
  if (!current || current.expiresAt <= now) return true;
  return getGiftBannerTierRank(incomingTier) >= getGiftBannerTierRank(current.tier);
}

interface CenterSplash {
  id: string;
  badge: string;
  title: string;
  subtitle?: string;
  theme: 'bull' | 'bear' | 'gold' | 'chaos';
  expiresAt: number;
}

interface CannonRibbon {
  id: string;
  badge: string;
  title: string;
  subtitle?: string;
  theme: 'bull' | 'bear';
  expiresAt: number;
}

export type StageOverlayChannel = 'GIFT_BANNER' | 'CENTER_SPLASH' | 'CANNON_RIBBON' | 'NONE';

export const CANNON_RIBBON_DURATION_MS = 1400;

/**
 * Classifies transient K-line stage effects into non-overlapping visual channels.
 * Giant dead-center `CENTER_SPLASH` is strictly reserved for rare climaxes so live candles stay clear.
 */
export function classifyOverlayEffectChannel(
  effectType: StageEffectEvent['type']
): StageOverlayChannel {
  switch (effectType) {
    case 'GIFT_SPECTACLE':
      return 'GIFT_BANNER';
    case 'LIMIT_UP_SEAL':
    case 'LIMIT_DOWN_SEAL':
    case 'BOARD_BROKEN':
    case 'FLOOR_TO_CEILING':
    case 'LIQUIDATION_BURST':
      return 'CENTER_SPLASH';
    case 'LIKE_CANNON_FIRE':
    case 'RETAIL_RALLY':
      return 'CANNON_RIBBON';
    default:
      return 'NONE';
  }
}

export interface WelcomeToast {
  id: string;
  nickname: string;
  kind: 'FOLLOW' | 'ENTER';
  expiresAt: number;
}

export const WELCOME_TOAST_TTL_MS = 3000;
export const ENTER_WELCOME_THROTTLE_MS = 4000;

export interface WelcomeToastState {
  toast: WelcomeToast | null;
  lastEnterToastAt: number;
}

export function applyWelcomeToastEffect(
  state: WelcomeToastState,
  effect: StageEffectEvent,
  now: number
): WelcomeToastState {
  const currentActive =
    state.toast && state.toast.expiresAt > now ? state.toast : null;

  if (effect.type === 'FOLLOW_JOIN' && effect.nickname) {
    return {
      toast: {
        id: effect.id,
        nickname: effect.nickname,
        kind: 'FOLLOW',
        expiresAt: now + WELCOME_TOAST_TTL_MS,
      },
      lastEnterToastAt: state.lastEnterToastAt,
    };
  }

  if (effect.type === 'TRADER_ENTER' && effect.isBot === false && effect.nickname) {
    // Never let a passive TRADER_ENTER toast overwrite an active FOLLOW_JOIN toast
    if (currentActive && currentActive.kind === 'FOLLOW') {
      return state;
    }
    // Throttle ENTER toasts to max 1 per 4000ms so visitor surges never strobe/hide TA commentary
    if (
      Number.isFinite(state.lastEnterToastAt) &&
      now - state.lastEnterToastAt < ENTER_WELCOME_THROTTLE_MS
    ) {
      return state;
    }
    return {
      toast: {
        id: effect.id,
        nickname: effect.nickname,
        kind: 'ENTER',
        expiresAt: now + WELCOME_TOAST_TTL_MS,
      },
      lastEnterToastAt: now,
    };
  }

  return state;
}

function safeCopy(text: string | undefined, fallback: string): string {
  if (!text) return fallback;
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  if (!containsForbiddenStageText(trimmed)) return trimmed;
  const cleaned = sanitizeChatText(trimmed, 42);
  if (!cleaned || containsForbiddenStageText(cleaned)) return fallback;
  return cleaned;
}

function getGiftDurationMs(tier: GiftTier): number {
  switch (tier) {
    case 'LEGENDARY':
      return 5800;
    case 'EPIC':
      return 5200;
    case 'WHALE':
      return 4800;
    case 'LARGE':
      return 4200;
    case 'MEDIUM':
      return 3400;
    case 'SMALL':
      return 2800;
    default:
      return 2300;
  }
}

export function getGiftTierBadge(tier: GiftTier, side?: PositionSide): string {
  if (!side) {
    switch (tier) {
      case 'LEGENDARY':
      case 'EPIC':
        return '👑 传奇积分豪礼';
      case 'WHALE':
      case 'LARGE':
        return '💎 VIP永久积分';
      default:
        return '🎁 永久积分礼';
    }
  }
  const isBear = side === 'SHORT';
  switch (tier) {
    case 'LEGENDARY':
      return isBear ? '▼ MAX终极买跌' : '▲ MAX终极买涨';
    case 'EPIC':
      return isBear ? '▼ 100倍王牌买跌' : '▲ 100倍王牌买涨';
    case 'WHALE':
      return isBear ? '▼ 50倍巨浪买跌' : '▲ 50倍巨浪买涨';
    case 'LARGE':
      return isBear ? '▼ 20倍重磅买跌' : '▲ 20倍重磅买涨';
    case 'MEDIUM':
      return isBear ? '▼ 10倍买跌猛攻' : '▲ 10倍买涨猛攻';
    case 'SMALL':
      return isBear ? '▼ 5倍买跌加速' : '▲ 5倍买涨加速';
    default:
      return isBear ? '▼ 2倍买跌助威' : '▲ 2倍买涨助威';
  }
}

export function getCannonRibbonBottomClass(
  giftBanner: Pick<ActiveGiftBanner, 'tier'> | null
): string {
  if (!giftBanner) return 'bottom-[104px]';
  switch (giftBanner.tier) {
    case 'WHALE':
    case 'EPIC':
    case 'LEGENDARY':
      return 'bottom-[166px]';
    case 'LARGE':
      return 'bottom-[160px]';
    case 'MEDIUM':
      return 'bottom-[156px]';
    default:
      return 'bottom-[152px]';
  }
}

/**
 * Prioritize high-impact breaking meme events over generic hype rallies so
 * host-triggered twists are never buried.
 */
function pickPriorityEvent(events: ActiveMarketEvent[]): ActiveMarketEvent | undefined {
  if (events.length === 0) return undefined;
  const severityWeight: Record<ActiveMarketEvent['severity'], number> = {
    EXTREME: 30,
    HIGH: 20,
    INFO: 10,
  };
  let best = events[0];
  let bestScore = -1;
  for (const ev of events) {
    const isGenericHype = ev.kind === 'RETAIL_RALLY';
    const kindBonus = isGenericHype ? 0 : ev.kind === 'GIFT_CATALYST' ? 8 : 16;
    const score = severityWeight[ev.severity] + kindBonus;
    if (score > bestScore || (score === bestScore && ev.startedAt >= best.startedAt)) {
      bestScore = score;
      best = ev;
    }
  }
  return best;
}

export interface LiveCommentaryItem {
  tag: string;
  text: string;
  accent: 'bull' | 'bear' | 'gold' | 'cyan';
  isTa?: boolean;
  slotKey: string;
}

/**
 * Condense verbose breaking event headlines into crisp 10–20 char broadcast dock copy,
 * stripping redundant leading 【...】 tags already shown in the left category pill.
 */
export function formatDockEventHeadline(ev: ActiveMarketEvent): string {
  const cleaned = safeCopy(ev.headline, '赛场风向突变 · 红绿激战！');
  const stripped = cleaned.replace(/^【[^】]{1,12}】\s*/, '').trim() || cleaned;
  const chars = Array.from(stripped);
  if (chars.length <= 20) return stripped;
  // Prefer stopping at first strong clause punctuation so copy stays punchy & unclipped
  const clauseMatch = stripped.match(/^([^！!。？?，,]{6,18}[！!？?])/);
  if (clauseMatch) {
    return clauseMatch[1];
  }
  return `${chars.slice(0, 18).join('')}…`;
}

/**
 * 8-Hour Esports Live Commentator weaving 6 rich thematic slots × 5 compliant shoutcaster variants.
 * Every headline is tuned to a razor-sharp 10–18 Chinese characters for 22px high-visibility dock legibility.
 */
export function buildLiveCommentary(snapshot: GameStateSnapshot): LiveCommentaryItem {
  const {
    stock,
    limitStatus,
    sentiment,
    orderFlow,
    likeCannon,
    pattern,
    phase,
    phaseRemainingSec,
    leaderboard,
    roundId,
    serverTime,
    currentPrice,
    highPrice,
    lowPrice,
  } = snapshot;

  const tick = Math.max(0, roundId * 13 + Math.floor(serverTime / 5500));
  const slot = tick % 6;
  const cycle = Math.floor(tick / 6);
  const pickVariant = <T,>(items: readonly T[], salt = 0): T =>
    items[Math.abs(cycle + roundId * 3 + salt) % items.length];

  const top1 = leaderboard[0];
  const top2 = leaderboard[1];

  const buyPct = Math.round(orderFlow?.buyRatioPct ?? sentiment.bullPowerPct ?? 50);
  const sellPct = Math.max(0, 100 - buyPct);
  const activeBuyers = orderFlow?.activeBuyers ?? sentiment.bullCount;
  const activeSellers = orderFlow?.activeSellers ?? sentiment.bearCount;
  const buyOrders10s = orderFlow?.buyOrderCount10s ?? 0;
  const sellOrders10s = orderFlow?.sellOrderCount10s ?? 0;

  const cannonTarget = Math.max(1, likeCannon?.targetLikes ?? ECONOMY.LIKE_CANNON_TARGET);
  const bullLikes = likeCannon?.bullLikes ?? 0;
  const bearLikes = likeCannon?.bearLikes ?? 0;
  const bullCooling = Boolean(
    likeCannon?.bullCoolingDown || (likeCannon?.bullCooldownMs ?? 0) > 0
  );
  const bearCooling = Boolean(
    likeCannon?.bearCoolingDown || (likeCannon?.bearCooldownMs ?? 0) > 0
  );
  const bullLeft = bullCooling ? 0 : Math.max(0, cannonTarget - bullLikes);
  const bearLeft = bearCooling ? 0 : Math.max(0, cannonTarget - bearLikes);
  const shortStock = truncateName(stock.name.replace(/^[\p{Extended_Pictographic}\s]+/u, ''), 7);
  const fmtEnergy = (v: number): string => (Number.isFinite(v) ? v.toFixed(1) : '0.0');

  if (phase === 'PRE_OPEN') {
    const preLines = [
      `🔔 ${shortStock} 开战在即 · 扣1买涨2买跌！`,
      `🔥 ${shortStock} 即将鸣锣 · 速选队！`,
      `⚡ 首发送1000分 · 扣1买涨 2买跌！`,
    ];
    return {
      tag: '开局预热',
      text: pickVariant(preLines, 1),
      accent: 'gold',
      slotKey: `pre-${roundId}-${tick % 3}`,
    };
  }

  if (limitStatus.isFloorToCeiling) {
    const deepVLines = [
      `⚡ 谷底直冲顶格 · 史诗深V！`,
      `🔥 极限深V大翻盘 · 全场沸腾！`,
      `👑 绝地深V反击 · 谁踩中节奏？`,
    ];
    return {
      tag: '深V逆转',
      text: pickVariant(deepVLines, 2),
      accent: 'gold',
      slotKey: `deepv-${roundId}-${tick % 3}`,
    };
  }

  // Immediate spotlight when an energy-wave breakout/signal triggers!
  if (pattern?.signalJustTriggered) {
    const safePatternName = safeCopy(pattern.name, '高能走势');
    const safeStage = safeCopy(pattern.stageLabel, '关键突破');
    return {
      tag: '波形突破',
      text: `📐 ${safePatternName} · ${safeStage}！`,
      accent:
        pattern.category === 'BULLISH'
          ? 'bull'
          : pattern.category === 'BEARISH'
            ? 'bear'
            : 'gold',
      isTa: true,
      slotKey: `sig-${roundId}-${pattern.id}-${pattern.stageLabel}`,
    };
  }

  if (limitStatus.state === 'LIMIT_UP') {
    const sealPct = Math.round(limitStatus.sealStrength);
    const upLines = [
      `🔥 能量冲顶 ${sealPct}% · 扣2买跌反攻！`,
      top1 && top1.roundPnl > 0
        ? `👑 @${truncateName(top1.nickname, 5)} ${formatCompactScore(top1.roundPnl, true)} · 稳锁巅峰！`
        : `🔥 ${activeBuyers}人守巅峰 · 扣2买跌反攻！`,
      `⚡ 顶格强度 ${sealPct}% · 买跌敢反扑？`,
    ];
    return {
      tag: '冲顶满格',
      text: pickVariant(upLines, 3),
      accent: 'bull',
      slotKey: `lu-${roundId}-${tick % 3}`,
    };
  }

  if (limitStatus.state === 'LIMIT_DOWN') {
    const sealPct = Math.round(limitStatus.sealStrength);
    const dnLines = [
      `⚡ 触底满格 ${sealPct}% · 扣1买涨破局！`,
      `🛵 送外卖 ${sentiment.rooftopCount} 人 · 点赞秒减CD！`,
      bullCooling
        ? `⏳ 买涨赞炮冷却中 · 稳住阵脚！`
        : `⚡ ${activeSellers}人买跌控场 · 差 ${bullLeft} 赞反扑！`,
    ];
    return {
      tag: '触底满格',
      text: pickVariant(dnLines, 4),
      accent: 'bear',
      slotKey: `ld-${roundId}-${tick % 3}`,
    };
  }

  if (phase === 'CLOSING_BELL' && phaseRemainingSec <= 25) {
    const sec = Math.ceil(phaseRemainingSec);
    const closeLines = [
      `⏱️ 最后 ${sec} 秒 · 红绿绝地反杀！`,
      top1
        ? `⏱️ 倒数 ${sec}s · @${truncateName(top1.nickname, 5)} 领跑！`
        : `⏱️ 倒数 ${sec}s · 扣3落袋为安！`,
      `⏱️ 决战 ${sec}s · 买涨${buyPct}% 对 买跌${sellPct}%！`,
    ];
    return {
      tag: '终极冲刺',
      text: pickVariant(closeLines, 5),
      accent: 'gold',
      slotKey: `close-${roundId}-${Math.floor(sec / 5)}`,
    };
  }

  // Urgent Like Cannon threshold alert (< 20 likes to fire, strictly gated off while cooling down!)
  const bullUrgent = !bullCooling && bullLeft > 0 && bullLeft <= 20;
  const bearUrgent = !bearCooling && bearLeft > 0 && bearLeft <= 20;
  if (bullUrgent || bearUrgent) {
    const bullCloser = bullUrgent && (!bearUrgent || bullLeft <= bearLeft);
    const urgentLines = bullCloser
      ? [
          `🔴 买涨赞炮差 ${bullLeft} 赞 · 狂点赞！`,
          `🔴 买涨充能见顶 · 补 ${bullLeft} 赞齐射！`,
          `🔴 差 ${bullLeft} 赞发炮 · 买涨狂飙！`,
        ]
      : [
          `💚 买跌赞炮差 ${bearLeft} 赞 · 狂点赞！`,
          `💚 买跌充能见顶 · 补 ${bearLeft} 赞压制！`,
          `💚 差 ${bearLeft} 赞发炮 · 买跌突袭！`,
        ];
    return {
      tag: '赞炮预警',
      text: pickVariant(urgentLines, 6),
      accent: bullCloser ? 'bull' : 'bear',
      slotKey: `cannon-${roundId}-${bullCloser ? 'b' : 's'}-${tick % 3}`,
    };
  }

  // Clean Like Cannon cooldown callout when a cannon is near full but locked in post-fire cooldown
  const bullNearFullCooling = bullCooling && cannonTarget - bullLikes <= 20;
  const bearNearFullCooling = bearCooling && cannonTarget - bearLikes <= 20;
  if (bullNearFullCooling || bearNearFullCooling) {
    const cdCamp =
      bullNearFullCooling && bearNearFullCooling
        ? '双边'
        : bullNearFullCooling
          ? '买涨'
          : '买跌';
    return {
      tag: '赞炮冷却',
      text: `⏳ ${cdCamp}赞炮蓄能冷却中！`,
      accent:
        bullNearFullCooling && !bearNearFullCooling
          ? 'bull'
          : bearNearFullCooling && !bullNearFullCooling
            ? 'bear'
            : 'cyan',
      slotKey: `cannon-cd-${roundId}-${cdCamp}`,
    };
  }

  // =========================================================================
  // 6 Rich Thematic Slots × 5 Punchy Headline Variants (10–18 chars)
  // =========================================================================

  // Slot 0: Energy-Wave Pattern Commentary
  if (slot === 0 && pattern) {
    const safePatternName = safeCopy(pattern.name, '高能走势');
    const safeStage = safeCopy(pattern.stageLabel, '蓄势待发');
    const variants = [
      `📐 ${safePatternName} · ${safeStage}！`,
      `📐 锁定 ${safePatternName} · 逼近转折！`,
      `🎯 ${safePatternName} 成型 · 紧盯关口！`,
      `📊 ${safeStage} · 方向一触即发！`,
      `🔥 ${safePatternName} 蓄力 · 扣1买涨 2买跌！`,
    ];
    return {
      tag: '波形雷达',
      text: pickVariant(variants, 0),
      accent:
        pattern.category === 'BULLISH'
          ? 'bull'
          : pattern.category === 'BEARISH'
            ? 'bear'
            : 'gold',
      isTa: true,
      slotKey: `s0-${roundId}-${tick}`,
    };
  }

  // Slot 1: Key-Level Proximity (中轴 / 上限 / 下限)
  if (slot === 1) {
    const baseP = Math.max(0.01, currentPrice);
    const res = pattern?.resistancePrice;
    const sup = pattern?.supportPrice;
    const neck = pattern?.necklinePrice;
    const distRes =
      res !== undefined && Number.isFinite(res) ? Math.abs(currentPrice - res) / baseP : 999;
    const distSup =
      sup !== undefined && Number.isFinite(sup) ? Math.abs(currentPrice - sup) / baseP : 999;
    const distNeck =
      neck !== undefined && Number.isFinite(neck) ? Math.abs(currentPrice - neck) / baseP : 999;

    if (neck !== undefined && distNeck <= distRes && distNeck <= distSup) {
      const lvl = fmtEnergy(neck);
      const variants = [
        `🎯 紧贴中轴 ${lvl} · 红绿对决！`,
        `⚡ 中轴 ${lvl} 关口 · 突破定方向！`,
        `🔥 锁死中轴 ${lvl} · 扣1或2表态！`,
        `📐 中轴 ${lvl} 拉锯 · 稳住即加速！`,
        `⚡ 中轴 ${lvl} 大考 · 盯紧下段波！`,
      ];
      return {
        tag: '决胜中轴',
        text: pickVariant(variants, 1),
        accent: 'gold',
        isTa: true,
        slotKey: `s1-neck-${roundId}-${tick}`,
      };
    }

    if (res !== undefined && distRes <= distSup) {
      const lvl = fmtEnergy(res);
      const variants = [
        `🔥 紧贴上限 ${lvl} · 买涨发力！`,
        `⚡ 能量上限 ${lvl} 眼前 · 一举打穿？`,
        `🎯 测试上限 ${lvl} · 冲破刷新巅峰！`,
        `🔥 逼近上限 ${lvl} · 扣1冲 2守！`,
        `⚡ 触及上限 ${lvl} · 强突还是折返？`,
      ];
      return {
        tag: '冲击上限',
        text: pickVariant(variants, 1),
        accent: 'bull',
        isTa: true,
        slotKey: `s1-res-${roundId}-${tick}`,
      };
    }

    if (sup !== undefined && Number.isFinite(sup)) {
      const lvl = fmtEnergy(sup);
      const variants = [
        `⚡ 贴近下限 ${lvl} · 买涨守阵！`,
        `⚡ 能量防线 ${lvl} · 守住即反攻！`,
        `🎯 逼近防线 ${lvl} · 扣1反击 2追！`,
        `⚡ 硬刚下限 ${lvl} · 顶住这波攻势！`,
        `⚡ 防线点 ${lvl} 承接 · 反击随时响！`,
      ];
      return {
        tag: '守卫下限',
        text: pickVariant(variants, 1),
        accent: 'bear',
        isTa: true,
        slotKey: `s1-sup-${roundId}-${tick}`,
      };
    }

    const rangeVariants = [
      `📊 ${fmtEnergy(lowPrice)}~${fmtEnergy(highPrice)} 寻找突破！`,
      `⚡ 当前能量 ${fmtEnergy(currentPrice)} 蓄势待发！`,
      `🎯 盯紧能量波 · 扣 1 买涨 / 2 买跌！`,
      `🔥 紧贴 ${fmtEnergy(currentPrice)} 点 · 抢占先机！`,
      `📐 快慢双波靠拢 · 决战临近！`,
    ];
    return {
      tag: '关键点位',
      text: pickVariant(rangeVariants, 1),
      accent: 'cyan',
      isTa: true,
      slotKey: `s1-rng-${roundId}-${tick}`,
    };
  }

  // Slot 2: #1 vs #2 Leaderboard Rivalry Gap / Hot Streak
  if (slot === 2) {
    if (top1 && top2) {
      const n1 = truncateName(top1.nickname, 5);
      const n2 = truncateName(top2.nickname, 5);
      const gapPts = Math.max(0, Math.round(top1.roundPnl - top2.roundPnl));
      const p1 = formatCompactScore(top1.roundPnl, true);
      const variants = [
        `👑 榜一 @${n1} · 领先${gapPts}分！`,
        `🔥 @${n1} 领跑 · @${n2} 紧追！`,
        `⚡ 榜首仅差 ${gapPts} 分 · 谁拿王座？`,
        `🏆 榜一狂揽 ${p1} · 谁来反超？`,
        `👑 @${n1} ${p1} 稳居第一！`,
      ];
      return {
        tag: '榜首之争',
        text: pickVariant(variants, 2),
        accent: 'gold',
        slotKey: `s2-riv-${roundId}-${tick}`,
      };
    }
    const soloVariants = [
      `🏆 榜首虚位以待 · 扣1买涨 2买跌！`,
      `👑 谁能一波连胜率先登顶第一？`,
      `🔥 王座空悬 · 扣 1 买涨 / 2 买跌！`,
      `⚡ 善用扣【3】落袋 · 稳冲积分王！`,
      `🏆 首发领 1,000 分 · 马上冲榜！`,
    ];
    return {
      tag: '冲榜速报',
      text: pickVariant(soloVariants, 2),
      accent: 'gold',
      slotKey: `s2-solo-${roundId}-${tick}`,
    };
  }

  // Slot 3: Real-Time Bull-vs-Bear Power & Like Cannon Tension
  if (slot === 3) {
    const cannonLine =
      bullCooling || bearCooling
        ? `⏳ ${bullCooling && bearCooling ? '双边' : bullCooling ? '买涨' : '买跌'}赞炮冷却中！`
        : `🔥 买涨炮差 ${bullLeft} · 买跌炮差 ${bearLeft}！`;
    const variants = [
      buyPct >= sellPct
        ? `⚡ 买涨 ${buyPct}% 占优 · 冲锋加速！`
        : `⚡ 买跌 ${sellPct}% 占优 · 压制加速！`,
      cannonLine,
      `⚔️ 10秒 买涨${buyOrders10s}波 vs 买跌${sellOrders10s}波！`,
      `🎯 买涨${activeBuyers}人 vs 买跌${activeSellers}人 · 扣1/2！`,
      `⚡ 买涨${buyPct}% 对 买跌${sellPct}% · 点赞发炮！`,
    ];
    return {
      tag: '阵营合力',
      text: pickVariant(variants, 3),
      accent: buyPct >= 58 ? 'bull' : sellPct >= 58 ? 'bear' : 'cyan',
      slotKey: `s3-flow-${roundId}-${tick}`,
    };
  }

  // Slot 4: Mountain Rescue Banter
  if (slot === 4) {
    if (sentiment.rooftopCount > 0) {
      const cnt = sentiment.rooftopCount;
      const variants = [
        `🛵 黄袍加身 ${cnt} 人送外卖 · 点赞速返场！`,
        `🛵 外卖中 ${cnt} 人 · 每赞立减 2s CD！`,
        `🛵 ${cnt} 位骑手待援 · 猛赞秒脱袍！`,
        `🛵 ${cnt} 人黄袍加身 · 送礼秒接回！`,
        `🛵 外卖站点 ${cnt} 人急需支援 · 狂点赞！`,
      ];
      return {
        tag: '黄袍速报',
        text: pickVariant(variants, 4),
        accent: 'cyan',
        slotKey: `s4-mt-${roundId}-${tick}`,
      };
    }
    const zeroVariants = [
      `🛵 外卖站点空席 · 下一波谁黄袍加身？`,
      `🛵 无人送外卖 · 扣【3】落袋别上头！`,
      `⚡ 全员零翻车 · 下段波见分晓！`,
      `🛵 黄袍闲置中 · 扣1/2带节奏！`,
      `🔥 全员满血在场 · 冲刺积分王！`,
    ];
    return {
      tag: '外卖实况',
      text: pickVariant(zeroVariants, 4),
      accent: 'cyan',
      slotKey: `s4-zero-${roundId}-${tick}`,
    };
  }

  // Slot 5: Meme-Track Flavor Quip
  const safeDeltaAmt = Number.isFinite(snapshot.changeAmount) ? snapshot.changeAmount : 0;
  const signedDelta = `${safeDeltaAmt >= 0 ? '+' : ''}${safeDeltaAmt.toFixed(1)}`;
  const memeVariants = [
    `🎬 ${shortStock} · 全员激战中！`,
    `🔥 ${shortStock} 能量变动 ${signedDelta} 点！`,
    `⚡ 首发送1000分 · 扣1买涨 2买跌！`,
    `🎯 ${snapshot.totalTraderCount}人同台 · 谁笑到终局？`,
    `🔥 ${stock.sector} 顶流对决 · 扣1/2选队！`,
  ];
  return {
    tag: '热梗赛道',
    text: pickVariant(memeVariants, 5),
    accent: snapshot.changePct >= 0 ? 'bull' : 'bear',
    slotKey: `s5-meme-${roundId}-${tick}`,
  };
}

const DOCK_TYPEWRITER_CHAR_MS = 26;
const DOCK_TYPEWRITER_MAX_MS = 650;
const DOCK_TYPEWRITER_CURSOR_TAIL_MS = 320;

function DockTypewriterHeadline({
  text,
  cursorColor,
  isChroma,
}: {
  text: string;
  cursorColor: string;
  isChroma: boolean;
}) {
  const chars = Array.from(text);
  const total = chars.length;
  const isBrowser = typeof window !== 'undefined';

  const [visibleCount, setVisibleCount] = useState<number>(() => (isBrowser ? 1 : total));
  const [showCursor, setShowCursor] = useState<boolean>(() => isBrowser);

  useEffect(() => {
    if (total <= 1) {
      setVisibleCount(total);
      setShowCursor(false);
      return;
    }
    setVisibleCount(1);
    setShowCursor(true);
    const stepMs = Math.max(
      16,
      Math.min(DOCK_TYPEWRITER_CHAR_MS, Math.floor(DOCK_TYPEWRITER_MAX_MS / total))
    );
    let current = 1;
    let tailTimer: number | undefined;
    const interval = window.setInterval(() => {
      current += 1;
      if (current >= total) {
        setVisibleCount(total);
        window.clearInterval(interval);
        tailTimer = window.setTimeout(() => {
          setShowCursor(false);
        }, DOCK_TYPEWRITER_CURSOR_TAIL_MS);
      } else {
        setVisibleCount(current);
      }
    }, stepMs);

    return () => {
      window.clearInterval(interval);
      if (tailTimer !== undefined) {
        window.clearTimeout(tailTimer);
      }
    };
  }, [text, total]);

  return (
    <>
      <span>{chars.slice(0, visibleCount).join('')}</span>
      {showCursor && (
        <span
          aria-hidden="true"
          className="ml-0.5 inline-block animate-pulse align-baseline font-black"
          style={{
            color: cursorColor,
            textShadow: isChroma ? undefined : `0 0 10px ${cursorColor}`,
          }}
        >
          ▌
        </span>
      )}
    </>
  );
}

/**
 * Dedicated 66px High-Visibility Broadcast Commentator, TA & Breaking Meme Dock.
 * Oversized 22px tag badges, 25px font-black headlines, and 20px countdown pills stay razor-sharp even on low-bitrate 480p mobile screens.
 */
export function CommentatorNewsDock({
  snapshot,
  bg,
  subscribeEffects,
}: {
  snapshot: GameStateSnapshot;
  bg: StageBgMode;
  subscribeEffects: (listener: StageEffectListener) => () => void;
}) {
  const [welcomeState, setWelcomeState] = useState<WelcomeToastState>({
    toast: null,
    lastEnterToastAt: Number.NEGATIVE_INFINITY,
  });
  const welcomeToast = welcomeState.toast;

  useEffect(() => {
    return subscribeEffects((effect: StageEffectEvent) => {
      if (effect.type !== 'FOLLOW_JOIN' && effect.type !== 'TRADER_ENTER') return;
      const now = Date.now();
      setWelcomeState((prev) => applyWelcomeToastEffect(prev, effect, now));
    });
  }, [subscribeEffects]);

  useEffect(() => {
    if (!welcomeToast) return;
    const delayMs = Math.max(0, welcomeToast.expiresAt - Date.now());
    const timer = window.setTimeout(() => {
      setWelcomeState((prev) =>
        prev.toast && prev.toast.id === welcomeToast.id && prev.toast.expiresAt <= Date.now()
          ? { ...prev, toast: null }
          : prev
      );
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [welcomeToast]);

  const activeEvent = useMemo(
    () => pickPriorityEvent(snapshot.activeEvents),
    [snapshot.activeEvents]
  );

  const isChroma = bg === 'chroma';
  const headlineShadowCls = isChroma ? '' : 'dock-headline-shadow';

  // 1. Priority: Active Breaking / Random Event (with crisp bottom countdown bar)
  if (activeEvent) {
    const totalMs = Math.max(1000, activeEvent.endsAt - activeEvent.startedAt);
    const remMs = Math.max(0, activeEvent.endsAt - snapshot.serverTime);
    const pct = Math.max(0, Math.min(100, (remMs / totalMs) * 100));
    const remSec = Math.ceil(remMs / 1000);
    const extraCount = snapshot.activeEvents.length - 1;

    const eventCategory = resolveActiveEventCategory(activeEvent);
    const eventIcon = getEventBadgeIcon(activeEvent.title, eventCategory);
    const isFreeze = eventCategory === 'FREEZE';
    const isRescue = eventCategory === 'RESCUE';
    const isChaos = eventCategory === 'CHAOS';
    const isBull = eventCategory === 'BULL';
    const isBear = eventCategory === 'BEAR';

    const eventSurfaceCls = isChroma
      ? isFreeze
        ? 'border-sky-400 bg-[#0d1426] shadow-none'
        : isRescue || isChaos
          ? 'border-amber-400 bg-[#0d1426] shadow-none'
          : isBull
            ? 'border-[#ff3b4e] bg-[#0d1426] shadow-none'
            : isBear
              ? 'border-[#06b6d4] bg-[#0d1426] shadow-none'
              : 'border-sky-400 bg-[#0d1426] shadow-none'
      : isFreeze
        ? 'border-sky-400/90 bg-gradient-to-r from-sky-950/95 via-[#0b1830]/95 to-sky-950/95 shadow-lg'
        : isRescue
          ? 'border-amber-300/90 bg-gradient-to-r from-amber-950/95 via-[#2a1506]/95 to-rose-950/92 shadow-lg'
          : isChaos
            ? 'border-amber-400/90 bg-gradient-to-r from-amber-950/94 via-[#1c1028]/94 to-amber-950/94 shadow-lg'
            : isBull
              ? 'border-[#ff3b4e]/90 bg-gradient-to-r from-[#5c101d]/95 via-[#240a14]/95 to-[#5c101d]/95 shadow-lg'
              : isBear
                ? 'border-[#00d084]/90 bg-gradient-to-r from-[#064e3b]/95 via-[#06221c]/95 to-[#064e3b]/95 shadow-lg'
                : 'border-sky-400/80 bg-slate-950/94 shadow-lg';

    const bearBarColor = isChroma ? '#06B6D4' : '#00D084';
    const progressColor = isFreeze
      ? '#38BDF8'
      : isRescue || isChaos
        ? '#F59E0B'
        : isBull
          ? '#FF3B4E'
          : bearBarColor;

    return (
      <div
        key={activeEvent.id}
        className={`relative flex h-[66px] shrink-0 items-center justify-between gap-3 overflow-hidden rounded-xl border px-4 pb-1 ${eventSurfaceCls}`}
      >
        {!isChroma && (
          <div className="anim-shimmer-fast pointer-events-none absolute inset-y-0 w-24 bg-gradient-to-r from-transparent via-white/15 to-transparent" />
        )}
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[22px] leading-none font-black tracking-wide ${
              isFreeze
                ? 'bg-sky-400 text-slate-950'
                : isRescue || isChaos
                  ? 'bg-amber-400 text-slate-950'
                  : isBull
                    ? 'bg-[#ff3b4e] text-white'
                    : isChroma
                      ? 'bg-[#06b6d4] text-slate-950'
                      : 'bg-[#00d084] text-slate-950'
            }`}
          >
            <span className="inline-flex h-5.5 w-5.5 shrink-0 items-center justify-center text-[22px] leading-none" aria-hidden="true">
              {eventIcon}
            </span>
            {safeCopy(activeEvent.title, '突发风向')}
          </span>
          <p
            className={`truncate text-[25px] leading-none font-black tracking-wide text-white ${headlineShadowCls}`}
          >
            <DockTypewriterHeadline
              key={`ev-${activeEvent.id}`}
              text={formatDockEventHeadline(activeEvent)}
              cursorColor={progressColor}
              isChroma={isChroma}
            />
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {extraCount > 0 && (
            <span className="num-tabular rounded-md bg-white/12 px-2.5 py-1 text-[18px] leading-none font-black text-amber-200">
              +{extraCount}
            </span>
          )}
          <span className="num-tabular rounded-md border border-white/15 bg-black/50 px-3 py-1.5 text-[20px] leading-none font-black text-white">
            {remSec}s
          </span>
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[4px] bg-white/10">
          <div
            className="h-full transition-all duration-200"
            style={{
              width: `${pct}%`,
              backgroundColor: progressColor,
            }}
          />
        </div>
      </div>
    );
  }

  // 2. Real Viewer Follow / Entry Welcome Spotlight
  if (welcomeToast) {
    const isFollow = welcomeToast.kind === 'FOLLOW';
    const toastSurfaceCls = isChroma
      ? isFollow
        ? 'border-amber-400 bg-[#0d1426] shadow-none'
        : 'border-sky-400 bg-[#0d1426] shadow-none'
      : isFollow
        ? 'border-amber-400/85 bg-gradient-to-r from-amber-950/95 via-rose-950/90 to-sky-950/90 shadow-[0_0_24px_rgba(255,209,102,0.34)]'
        : 'border-sky-400/80 bg-gradient-to-r from-sky-950/95 via-indigo-950/92 to-slate-950/90 shadow-[0_0_22px_rgba(56,189,248,0.3)]';

    return (
      <div
        key={welcomeToast.id}
        className={`flex h-[66px] shrink-0 items-center rounded-xl border px-4 ${
          isChroma ? '' : 'anim-welcome-toast '
        }${toastSurfaceCls}`}
      >
        <div
          className={`flex min-w-0 flex-1 items-center gap-3 ${
            isChroma ? 'anim-commentary-in' : ''
          }`}
        >
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[22px] leading-none font-black text-slate-950 ${
              isFollow
                ? 'bg-gradient-to-r from-[#ffd166] to-[#ff6b7b]'
                : 'bg-gradient-to-r from-sky-400 to-amber-300'
            }`}
          >
            <UserPlus className="h-5.5 w-5.5 shrink-0" />
            {isFollow ? (snapshot.requireFollowToTrade ? '关注入局' : '关注助威') : '新友进房'}
          </span>
          <p
            className={`min-w-0 flex-1 truncate text-[25px] leading-none font-black tracking-wide text-white ${headlineShadowCls}`}
          >
            <DockTypewriterHeadline
              key={`wl-${welcomeToast.id}`}
              text={
                isFollow
                  ? `🎉 欢迎 @${truncateName(welcomeToast.nickname, 6)} 关注助威 · +200分！`
                  : snapshot.requireFollowToTrade
                    ? `👀 欢迎 @${truncateName(welcomeToast.nickname, 6)} 进房 · 关注领 1,000分！`
                    : `👀 欢迎 @${truncateName(welcomeToast.nickname, 6)} 进房 · 首发送1,000分！`
              }
              cursorColor={isFollow ? '#ffd166' : '#38bdf8'}
              isChroma={isChroma}
            />
          </p>
        </div>
      </div>
    );
  }

  // 3. Reactive Live Technical-Analysis & Arena Commentator (6 Thematic Slots × 5 Punchy Variants)
  const comm = buildLiveCommentary(snapshot);
  const glassCls =
    bg === 'transparent'
      ? 'stage-glass-transparent'
      : isChroma
        ? 'stage-glass-chroma'
        : 'stage-glass';
  const badgeCls =
    comm.accent === 'bull'
      ? 'bg-[#ff3b4e]/25 text-[#ff7a88] border-[#ff3b4e]/60'
      : comm.accent === 'bear'
        ? isChroma
          ? 'bg-[#06b6d4]/25 text-[#67e8f9] border-[#06b6d4]/60'
          : 'bg-[#00d084]/25 text-[#34f5ae] border-[#00d084]/60'
        : comm.accent === 'gold'
          ? 'bg-amber-400/22 text-[#ffd166] border-amber-400/60'
          : 'bg-sky-500/22 text-sky-300 border-sky-400/55';

  return (
    <div
      className={`flex h-[66px] shrink-0 items-center rounded-xl px-4 ${glassCls}`}
    >
      <div
        key={comm.slotKey}
        className="anim-commentary-in flex min-w-0 flex-1 items-center gap-3"
      >
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-[22px] leading-none font-black tracking-wide ${badgeCls}`}
        >
          {comm.isTa ? <Compass className="h-5.5 w-5.5 shrink-0" /> : <Mic className="h-5.5 w-5.5 shrink-0" />}
          {comm.tag}
        </span>
        <p
          className={`min-w-0 flex-1 truncate text-[25px] leading-none font-black tracking-wide text-white ${headlineShadowCls}`}
        >
          <DockTypewriterHeadline
            key={comm.slotKey}
            text={comm.text}
            cursorColor={
              comm.accent === 'bull'
                ? '#ff7a88'
                : comm.accent === 'bear'
                  ? isChroma
                    ? '#67e8f9'
                    : '#34f5ae'
                  : comm.accent === 'gold'
                    ? '#ffd166'
                    : '#38bdf8'
            }
            isChroma={isChroma}
          />
        </p>
      </div>
    </div>
  );
}

export function GiftBannerCard({
  giftBanner,
  isChroma,
}: {
  giftBanner: ActiveGiftBanner;
  isChroma: boolean;
}) {
  const isNeutral = !giftBanner.side;
  const isBear = giftBanner.side === 'SHORT';
  const isTopTier =
    giftBanner.tier === 'WHALE' ||
    giftBanner.tier === 'EPIC' ||
    giftBanner.tier === 'LEGENDARY';
  const isLarge = giftBanner.tier === 'LARGE';
  const isMedium = giftBanner.tier === 'MEDIUM';
  const isSmall = giftBanner.tier === 'SMALL';
  const isBigGift = isTopTier || isLarge;

  const surfaceCls = isTopTier
    ? isChroma
      ? 'h-[54px] border-2 border-[#ffd166] bg-[#5c3605]'
      : 'h-[54px] border-2 border-[#ffd166] bg-gradient-to-r from-[#5c3605]/98 via-[#b45309]/96 to-[#5c3605]/98 shadow-[0_0_40px_rgba(255,209,102,0.78),0_0_0_2px_rgba(255,243,176,0.45),inset_0_0_0_1.5px_rgba(255,251,235,0.5)]'
    : isNeutral
      ? isChroma
        ? `${isLarge ? 'h-[48px]' : isMedium ? 'h-[44px]' : 'h-[40px]'} border-2 border-[#ffd166] bg-[#3f2606]`
        : `${isLarge ? 'h-[48px]' : isMedium ? 'h-[44px]' : 'h-[40px]'} border-[1.5px] border-[#ffd166]/90 bg-gradient-to-r from-slate-950/96 via-[#5c3605]/94 to-slate-950/96 shadow-[0_0_24px_rgba(255,209,102,0.45)]`
      : isLarge
      ? isChroma
        ? isBear
          ? 'h-[48px] border-2 border-amber-400 bg-[#0d3b4c]'
          : 'h-[48px] border-2 border-amber-400 bg-[#4c1022]'
        : isBear
          ? 'h-[48px] border-2 border-amber-400 bg-gradient-to-r from-[#083344]/96 via-[#92400e]/94 to-[#083344]/96 shadow-[0_0_28px_rgba(251,191,36,0.56),inset_0_0_0_1px_rgba(255,237,213,0.35)]'
          : 'h-[48px] border-2 border-amber-400 bg-gradient-to-r from-[#4c1022]/96 via-[#92400e]/95 to-[#4c1022]/96 shadow-[0_0_28px_rgba(251,191,36,0.56),inset_0_0_0_1px_rgba(255,237,213,0.35)]'
      : isMedium
        ? isChroma
          ? isBear
            ? 'h-[44px] border-2 border-cyan-400 bg-[#083344]'
            : 'h-[44px] border-2 border-rose-400 bg-[#3a0d1d]'
          : isBear
            ? 'h-[44px] border-2 border-cyan-400/95 bg-gradient-to-r from-[#071f2e]/96 via-[#0c4a6e]/95 to-[#071f2e]/96 shadow-[0_0_22px_rgba(34,211,238,0.5)]'
            : 'h-[44px] border-2 border-rose-400/95 bg-gradient-to-r from-[#2b0915]/96 via-[#6b1029]/95 to-[#2b0915]/96 shadow-[0_0_22px_rgba(255,59,78,0.5)]'
        : isChroma
          ? isBear
            ? 'h-[40px] border-2 border-cyan-400 bg-[#0b2536]'
            : 'h-[40px] border-2 border-[#ff5c6c] bg-[#2a0c16]'
          : isBear
            ? isSmall
              ? 'h-[40px] border-[1.5px] border-cyan-400/90 bg-gradient-to-r from-slate-950/96 via-[#083044]/95 to-slate-950/96 shadow-[0_0_16px_rgba(34,211,238,0.36)]'
              : 'h-[40px] border border-sky-400/80 bg-gradient-to-r from-slate-950/95 via-[#072638]/94 to-slate-950/95 shadow-lg'
            : isSmall
              ? 'h-[40px] border-[1.5px] border-[#ff5c6c]/90 bg-gradient-to-r from-slate-950/96 via-[#4b0e1e]/95 to-slate-950/96 shadow-[0_0_16px_rgba(255,59,78,0.36)]'
              : 'h-[40px] border border-[#ff5c6c]/80 bg-gradient-to-r from-slate-950/95 via-[#3b0c18]/94 to-slate-950/95 shadow-lg';

  const iconBoxCls = isTopTier
    ? isChroma
      ? 'h-9 w-9 bg-[#ffd166] text-slate-950'
      : 'h-9 w-9 bg-[#ffd166] text-slate-950 shadow-[0_0_14px_rgba(255,209,102,0.85)]'
    : isNeutral
      ? 'h-8 w-8 bg-[#ffd166] text-slate-950'
      : isLarge
      ? 'h-8 w-8 bg-[#ffd166] text-slate-950'
      : isMedium
        ? isBear
          ? 'h-8 w-8 bg-cyan-400/25 text-cyan-200'
          : 'h-8 w-8 bg-rose-500/30 text-rose-200'
        : isBear
          ? 'h-7 w-7 bg-cyan-400/25 text-cyan-200'
          : 'h-7 w-7 bg-[#ff3b4e]/28 text-[#ff8a95]';

  const titleCls = isTopTier
    ? isChroma
      ? 'text-[23px] leading-none text-[#fef08a]'
      : 'text-[23px] leading-none text-[#fef08a] drop-shadow-[0_2px_8px_rgba(0,0,0,0.85)]'
    : isLarge
      ? 'text-[21px] leading-none text-[#fef08a]'
      : isMedium
        ? 'text-[19px] leading-none text-white'
        : 'text-[18px] leading-none text-white';

  const subtitleCls = isTopTier
    ? 'text-[16px] font-extrabold text-amber-50'
    : isLarge
      ? 'text-[15.5px] font-bold text-amber-100/95'
      : isMedium
        ? 'text-[15px] font-bold text-slate-100/95'
        : 'text-[14.5px] font-bold text-slate-200/90';

  const pillCls = isTopTier
    ? 'rounded-lg bg-[#ffd166] px-3 py-1.5 text-[16px] leading-none font-black text-slate-950'
    : isNeutral
      ? 'rounded-lg bg-[#ffd166] px-2.5 py-1.5 text-[15px] leading-none font-black text-slate-950'
      : isLarge
      ? 'rounded-lg bg-[#ffd166] px-3 py-1.5 text-[15px] leading-none font-black text-slate-950'
      : isMedium
        ? isBear
          ? 'rounded-lg bg-[#22d3ee] px-2.5 py-1.5 text-[15px] leading-none font-black text-slate-950'
          : 'rounded-lg bg-[#ff3b4e] px-2.5 py-1.5 text-[15px] leading-none font-black text-white'
        : isBear
          ? 'rounded-md border border-cyan-300/75 bg-[#06b6d4] px-2.5 py-1 text-[14px] leading-none font-black text-slate-950'
          : 'rounded-md border border-[#ff7584]/75 bg-[#ff3b4e] px-2.5 py-1 text-[14px] leading-none font-black text-white';

  return (
    <div
      key={giftBanner.id}
      className={`anim-banner-in relative flex items-center overflow-hidden rounded-xl px-3.5 ${surfaceCls}`}
    >
      {isTopTier && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-[3px] rounded-[9px] border border-[#fef08a]/60"
        />
      )}
      {isBigGift && !isChroma && (
        <div
          className={`${
            isTopTier ? 'anim-shimmer-fast w-36' : 'anim-shimmer w-28'
          } pointer-events-none absolute inset-y-0 bg-gradient-to-r from-transparent via-amber-100/45 to-transparent`}
        />
      )}
      <div className="relative flex w-full items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className={`flex shrink-0 items-center justify-center rounded-lg ${iconBoxCls}`}>
            {isTopTier ? (
              <Crown className="h-5 w-5" />
            ) : isLarge ? (
              <Sparkles className="h-4.5 w-4.5" />
            ) : isMedium ? (
              isBear ? (
                <Zap className="h-4.5 w-4.5" />
              ) : (
                <Flame className="h-4.5 w-4.5" />
              )
            ) : isSmall ? (
              <Zap className="h-4 w-4" />
            ) : (
              <Gift className="h-4 w-4" />
            )}
          </div>
          <div className="flex min-w-0 items-baseline gap-2.5">
            <span className={`truncate font-black tracking-wide ${titleCls}`}>
              {giftBanner.title}
            </span>
            {giftBanner.subtitle && (
              <span className={`hidden truncate sm:inline ${subtitleCls}`}>
                {giftBanner.subtitle}
              </span>
            )}
          </div>
        </div>
        <span className={`shrink-0 tracking-wide ${pillCls}`}>
          {getGiftTierBadge(giftBanner.tier, giftBanner.side)}
        </span>
      </div>
    </div>
  );
}

/**
 * Lightweight Gift Spectacle Ribbon + Non-Colliding Like Cannon Kinetic Ribbon + Rare Climax Splashes
 * Positioned strictly ABOVE the KLineCanvas bidirectional flow sub-panel (`bottom-[104px]`)
 * and clear of KLineCanvas Lane 0..2 callouts (`top 58..148px`) — 100% green-label compliant!
 */
export function GiftAndSplashOverlay({
  subscribeEffects,
  bg = 'dark',
}: {
  subscribeEffects: (listener: StageEffectListener) => () => void;
  bg?: StageBgMode;
}) {
  const [giftBanner, setGiftBanner] = useState<ActiveGiftBanner | null>(null);
  const [cannonRibbon, setCannonRibbon] = useState<CannonRibbon | null>(null);
  const [splash, setSplash] = useState<CenterSplash | null>(null);

  useEffect(() => {
    return subscribeEffects((effect: StageEffectEvent) => {
      const now = Date.now();
      const channel = classifyOverlayEffectChannel(effect.type);
      if (channel === 'GIFT_BANNER') {
        const tier = effect.giftTier ?? 'MICRO';
        setGiftBanner((prev) => {
          if (!shouldReplaceGiftBanner(prev, tier, now)) return prev;
          return {
            id: effect.id,
            tier,
            side: effect.side,
            title: safeCopy(effect.title, '🔥 强力助威登场！'),
            subtitle: effect.subtitle ? safeCopy(effect.subtitle, '') : undefined,
            expiresAt: now + getGiftDurationMs(tier),
          };
        });
      } else if (effect.type === 'LIMIT_UP_SEAL') {
        setSplash((prev) => {
          if (prev && prev.expiresAt > now && prev.badge.includes('连环清零风暴')) {
            return prev;
          }
          return {
            id: effect.id,
            badge: 'CEILING MAXED · 冲顶满格',
            title: '冲顶满格!',
            subtitle: safeCopy(effect.subtitle, '买涨阵营合力强势冲顶满格!'),
            theme: 'bull',
            expiresAt: now + 2650,
          };
        });
      } else if (effect.type === 'LIMIT_DOWN_SEAL') {
        setSplash((prev) => {
          if (prev && prev.expiresAt > now && prev.badge.includes('连环清零风暴')) {
            return prev;
          }
          return {
            id: effect.id,
            badge: 'FLOOR MAXED · 触底满格',
            title: '触底满格!',
            subtitle: safeCopy(effect.subtitle, '买跌阵营重锤直逼底部防线!'),
            theme: 'bear',
            expiresAt: now + 2650,
          };
        });
      } else if (effect.type === 'BOARD_BROKEN') {
        setSplash((prev) => {
          if (prev && prev.expiresAt > now && prev.badge.includes('连环清零风暴')) {
            return prev;
          }
          return {
            id: effect.id,
            badge: 'SHIELD BROKEN · 破盾反转',
            title: '破盾反转!',
            subtitle: safeCopy(effect.subtitle, '顶底防线被击穿，红绿激战重启!'),
            theme: 'chaos',
            expiresAt: now + 2650,
          };
        });
      } else if (effect.type === 'FLOOR_TO_CEILING') {
        setSplash({
          id: effect.id,
          badge: 'LEGENDARY DEEP-V',
          title: '深V逆转!',
          subtitle: safeCopy(effect.subtitle, '绝地大翻盘，全场见证极限逆转!'),
          theme: 'gold',
          expiresAt: now + 2900,
        });
      } else if (effect.type === 'LIQUIDATION_BURST') {
        const rawCount = Number(effect.meta?.wipeoutCount);
        const count =
          Number.isFinite(rawCount) && rawCount >= 3 ? Math.round(rawCount) : 3;
        const rawDelivery = Number(effect.meta?.deliveryCount);
        const delivery =
          effect.meta?.deliveryCount !== undefined && Number.isFinite(rawDelivery)
            ? Math.max(0, Math.min(count, Math.round(rawDelivery)))
            : count;
        const wipedSide = effect.meta?.wipedSide;
        const splashTitle =
          delivery >= count
            ? `${count}人黄袍发车!`
            : delivery > 0
              ? `${count}人清零·${delivery}人发车!`
              : `${count}人连环清零!`;
        const splashBadge =
          delivery > 0 ? 'DELIVERY RUSH · 连环清零风暴' : 'WIPEOUT STORM · 连环清零风暴';
        setSplash((prev) => {
          if (prev && prev.expiresAt > now && prev.badge === 'LEGENDARY DEEP-V') {
            return prev;
          }
          return {
            id: effect.id,
            badge: splashBadge,
            title: splashTitle,
            subtitle: safeCopy(effect.subtitle, '能量剧震触发连环清零风暴!'),
            theme:
              wipedSide === 'SHORT'
                ? 'bull'
                : wipedSide === 'LONG'
                  ? 'bear'
                  : 'chaos',
            expiresAt: now + 2450,
          };
        });
      } else if (effect.type === 'LIKE_CANNON_FIRE') {
        const isBull = effect.side !== 'SHORT';
        // Concise deduped copy (avoids echoing CommentatorNewsDock headline verbatim)
        setCannonRibbon({
          id: effect.id,
          badge: '赞炮齐射',
          title: isBull ? '⚡ 买涨赞炮齐射!' : '⚡ 买跌赞炮齐射!',
          subtitle: isBull ? '烈焰冲锋波直冲能量屏!' : '疾风压制波直击能量屏!',
          theme: isBull ? 'bull' : 'bear',
          expiresAt: now + CANNON_RIBBON_DURATION_MS,
        });
      } else if (effect.type === 'RETAIL_RALLY') {
        const isBull = effect.side !== 'SHORT';
        setCannonRibbon({
          id: effect.id,
          badge: '全场共振',
          title: '全场共振!',
          subtitle: isBull ? '全员合力买涨狂飙!' : '全员合力买跌突袭!',
          theme: isBull ? 'bull' : 'bear',
          expiresAt: now + CANNON_RIBBON_DURATION_MS,
        });
      }
    });
  }, [subscribeEffects]);

  useEffect(() => {
    if (!giftBanner && !splash && !cannonRibbon) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setGiftBanner((prev) => (prev && prev.expiresAt > now ? prev : null));
      setCannonRibbon((prev) => (prev && prev.expiresAt > now ? prev : null));
      setSplash((prev) => (prev && prev.expiresAt > now ? prev : null));
    }, 150);
    return () => window.clearInterval(timer);
  }, [giftBanner, splash, cannonRibbon]);

  const isChroma = bg === 'chroma';
  const cannonBottomCls = getCannonRibbonBottomClass(giftBanner);

  return (
    <>
      {/* High-Impact Non-Colliding Kinetic Ribbon for Like Cannon — strictly above flow sub-panel & clear of 54px top-tier gift banner */}
      {cannonRibbon && (
        <div
          className={`pointer-events-none absolute inset-x-0 z-30 flex justify-center px-4 transition-all duration-150 ${cannonBottomCls}`}
        >
          <div
            key={cannonRibbon.id}
            className={`anim-banner-in relative inline-flex h-[44px] max-w-[88%] items-center gap-2.5 overflow-hidden rounded-full border-2 px-4 ${
              cannonRibbon.theme === 'bull'
                ? isChroma
                  ? 'border-[#ffd166] bg-[#7f1d1d]'
                  : 'border-[#ffd166] bg-gradient-to-r from-[#7f1d1d]/96 via-[#be123c]/96 to-[#7f1d1d]/96 shadow-[0_0_28px_rgba(255,59,78,0.68),inset_0_0_0_1.5px_rgba(255,243,176,0.45)] backdrop-blur-md'
                : isChroma
                  ? 'border-[#67e8f9] bg-[#0e4a63]'
                  : 'border-[#34f5ae] bg-gradient-to-r from-[#064e3b]/96 via-[#047857]/96 to-[#064e3b]/96 shadow-[0_0_28px_rgba(0,208,132,0.64),inset_0_0_0_1.5px_rgba(167,243,208,0.45)] backdrop-blur-md'
            }`}
          >
            {!isChroma && (
              <div className="anim-shimmer-fast pointer-events-none absolute inset-y-0 w-24 bg-gradient-to-r from-transparent via-white/40 to-transparent" />
            )}
            <span
              className={`relative inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[14px] leading-none font-black tracking-wide ${
                cannonRibbon.theme === 'bull'
                  ? 'bg-[#ffd166] text-slate-950'
                  : isChroma
                    ? 'bg-[#67e8f9] text-slate-950'
                    : 'bg-[#5eead4] text-slate-950'
              }`}
            >
              {cannonRibbon.theme === 'bull' ? (
                <Flame className="h-4 w-4" />
              ) : (
                <Zap className="h-4 w-4" />
              )}
              {cannonRibbon.badge}
            </span>
            <span className="relative shrink-0 text-[19px] leading-none font-black tracking-wide text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.8)]">
              {cannonRibbon.title}
            </span>
            {cannonRibbon.subtitle && (
              <span className="relative hidden truncate text-[15px] leading-none font-extrabold text-amber-100 sm:inline">
                {cannonRibbon.subtitle}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Celebratory 7-Tier Phone-Legible Gift Spectacle Ribbon positioned strictly ABOVE flow sub-panel */}
      {giftBanner && (
        <div className="pointer-events-none absolute inset-x-3 bottom-[104px] z-30">
          <GiftBannerCard giftBanner={giftBanner} isChroma={isChroma} />
        </div>
      )}

      {/* Slanted Arcade Stamp-Slam Center Splash */}
      {splash && (
        <div
          key={splash.id}
          className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center px-6"
        >
          <div
            className={`anim-stamp-slam relative flex flex-col items-center rounded-2xl border-[3px] px-9 py-4 text-center ${
              splash.theme === 'bull'
                ? isChroma
                  ? 'border-[#ffd166] bg-[#6b0d1f]'
                  : 'border-[#ffd166] bg-gradient-to-b from-[#a3152a]/95 to-[#4c0519]/95 shadow-[0_0_55px_rgba(255,59,78,0.72)] backdrop-blur-md'
                : splash.theme === 'bear'
                  ? isChroma
                    ? 'border-[#67e8f9] bg-[#083344]'
                    : 'border-[#34f5ae] bg-gradient-to-b from-[#065f46]/95 to-[#022c22]/95 shadow-[0_0_55px_rgba(0,208,132,0.65)] backdrop-blur-md'
                  : splash.theme === 'gold'
                    ? isChroma
                      ? 'border-[#ffd166] bg-[#5c3605]'
                      : 'border-[#ffd166] bg-gradient-to-b from-[#854d0e]/95 to-[#422006]/95 shadow-[0_0_65px_rgba(255,209,102,0.8)] backdrop-blur-md'
                    : isChroma
                      ? 'border-amber-400 bg-[#1e1028]'
                      : 'border-amber-400 bg-gradient-to-b from-slate-900/95 to-rose-950/95 shadow-[0_0_55px_rgba(245,158,11,0.68)] backdrop-blur-md'
            }`}
          >
            <div className="pointer-events-none absolute inset-1.5 rounded-xl border border-white/25" />
            <span className="mb-1 rounded-full bg-black/35 px-3 py-0.5 text-[14px] font-black tracking-[0.2em] text-amber-200 uppercase">
              {splash.badge}
            </span>
            <div className="text-[46px] leading-tight font-black tracking-tight text-white drop-shadow-[0_4px_14px_rgba(0,0,0,0.85)]">
              {splash.title}
            </div>
            {splash.subtitle && (
              <div className="mt-1 text-[18px] font-extrabold text-amber-100/95">
                {splash.subtitle}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
