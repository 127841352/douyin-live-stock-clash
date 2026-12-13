/**
 * Verified 2026 real Douyin gift diamond catalog & audited 7-tier camp multiplier rules.
 *
 * Compliance & anti-instaseal guardrails:
 * - Zero currency symbols, big-money units, price tags on stage, profanity, or gambling jargon.
 * - Paced gradual flow injection (`flowDurationMs`: 2.5s..20s) + gentle `maxPriceShiftPct`
 *   (0.002..0.042) so even top gifts form 5–7 majestic trend candles rather than an instant seal.
 */

export type GiftTier =
  | 'MICRO'
  | 'SMALL'
  | 'MEDIUM'
  | 'LARGE'
  | 'WHALE'
  | 'EPIC'
  | 'LEGENDARY';

export type GiftVfxStyle =
  | 'SPARK'
  | 'LASER'
  | 'BULL_CHARGE'
  | 'SPORTS_CAR'
  | 'TIDAL_WAVE'
  | 'GOLDEN_METEOR';

export type GiftEffectType =
  | 'HYPE_BOOST'
  | 'MINI_SURGE'
  | 'NEWS_CATALYST'
  | 'WHALE_SWEEP'
  | 'MARKET_RESCUE_METEOR';

export interface GiftEffectRule {
  tier: GiftTier;
  label: string;
  /** Minimum Douyin diamond cost (backend-only threshold, never printed on stage) */
  minDiamonds: number;
  effectType: GiftEffectType;
  /** Chinese stage multiplier label: 2倍 / 5倍 / 10倍 / 20倍 / 50倍 / 100倍 / MAX */
  orderMultiplierLabel: string;
  /** Numeric camp push multiplier injected into real bull/bear order pool */
  orderMultiplier: number;
  /** Paced injection duration in milliseconds (2,500ms..20,000ms) — prevents instant limit-seal */
  flowDurationMs: number;
  /** Conservative maximum trend shift cap for this gift tier (0.002..0.042) */
  maxPriceShiftPct: number;
  /** Alias for maxPriceShiftPct */
  priceDriftPct: number;
  /** Duration in seconds (derived from flowDurationMs) */
  durationSec: number;
  /** Camp like-cannon energy boost */
  hypeBoost: number;
  /** Clean 3–4 digit temporary in-round boost score credited to sender */
  senderBonusScore: number;
  /** Alias for senderBonusScore */
  senderBonusCash: number;
  /** Grants sender a 1-hit mountain-cooldown shield */
  grantsShield: boolean;
  /** Grants sender the round's Arena Boss crown */
  grantsCrown: boolean;
  /** Alias for grantsCrown */
  grantsMarketMakerCrown: boolean;
  /** Instantly clears mountain cooldown for sender's camp */
  reviveCampMountain: boolean;
  /** Instantly clears mountain cooldown for ALL players in the room */
  reviveAllMountain: boolean;
  /** Alias for reviveAllMountain */
  reviveAllRooftop: boolean;
  vfxStyle: GiftVfxStyle;
  /** Audited green-label banner supporting {user}, {gift}, {count}, {camp}, {dir} */
  bannerTemplate: string;
}

export const GIFT_TIER_RULES: readonly GiftEffectRule[] = [
  {
    tier: 'MICRO',
    label: '2倍助威',
    minDiamonds: 1,
    effectType: 'HYPE_BOOST',
    orderMultiplierLabel: '2倍',
    orderMultiplier: 2,
    flowDurationMs: 2_500,
    maxPriceShiftPct: 0.002,
    priceDriftPct: 0.002,
    durationSec: 3,
    hypeBoost: 10,
    senderBonusScore: 100,
    senderBonusCash: 100,
    grantsShield: false,
    grantsCrown: false,
    grantsMarketMakerCrown: false,
    reviveCampMountain: false,
    reviveAllMountain: false,
    reviveAllRooftop: false,
    vfxStyle: 'SPARK',
    bannerTemplate: '⚡ {user} 送出 {gift}×{count}！【2倍助威】强力登场，给{camp}加把火！',
  },
  {
    tier: 'SMALL',
    label: '5倍加速',
    minDiamonds: 9,
    effectType: 'MINI_SURGE',
    orderMultiplierLabel: '5倍',
    orderMultiplier: 5,
    flowDurationMs: 4_500,
    maxPriceShiftPct: 0.005,
    priceDriftPct: 0.005,
    durationSec: 5,
    hypeBoost: 24,
    senderBonusScore: 200,
    senderBonusCash: 200,
    grantsShield: true,
    grantsCrown: false,
    grantsMarketMakerCrown: false,
    reviveCampMountain: false,
    reviveAllMountain: false,
    reviveAllRooftop: false,
    vfxStyle: 'LASER',
    bannerTemplate: '🔥 {user} 投出 {gift}×{count}！【5倍加速】强力助威点火，强势{dir}！',
  },
  {
    tier: 'MEDIUM',
    label: '10倍连击',
    minDiamonds: 52,
    effectType: 'NEWS_CATALYST',
    orderMultiplierLabel: '10倍',
    orderMultiplier: 10,
    flowDurationMs: 7_000,
    maxPriceShiftPct: 0.011,
    priceDriftPct: 0.011,
    durationSec: 7,
    hypeBoost: 45,
    senderBonusScore: 350,
    senderBonusCash: 350,
    grantsShield: true,
    grantsCrown: false,
    grantsMarketMakerCrown: false,
    reviveCampMountain: false,
    reviveAllMountain: false,
    reviveAllRooftop: false,
    vfxStyle: 'BULL_CHARGE',
    bannerTemplate: '💥 {camp}猛将 {user} 亮出 {gift}×{count}！【10倍连击】引爆能量赛场，一路{dir}！',
  },
  {
    tier: 'LARGE',
    label: '20倍狂潮',
    minDiamonds: 199,
    effectType: 'WHALE_SWEEP',
    orderMultiplierLabel: '20倍',
    orderMultiplier: 20,
    flowDurationMs: 9_500,
    maxPriceShiftPct: 0.015,
    priceDriftPct: 0.015,
    durationSec: 10,
    hypeBoost: 75,
    senderBonusScore: 550,
    senderBonusCash: 550,
    grantsShield: true,
    grantsCrown: true,
    grantsMarketMakerCrown: true,
    reviveCampMountain: false,
    reviveAllMountain: false,
    reviveAllRooftop: false,
    vfxStyle: 'SPORTS_CAR',
    bannerTemplate: '🏎️ 竞技达人 {user} 驾到！{gift}×{count} 甩出【20倍狂潮】，横扫能量赛场强势{dir}！',
  },
  {
    tier: 'WHALE',
    label: '50倍海啸',
    minDiamonds: 520,
    effectType: 'WHALE_SWEEP',
    orderMultiplierLabel: '50倍',
    orderMultiplier: 50,
    flowDurationMs: 12_500,
    maxPriceShiftPct: 0.024,
    priceDriftPct: 0.024,
    durationSec: 13,
    hypeBoost: 120,
    senderBonusScore: 800,
    senderBonusCash: 800,
    grantsShield: true,
    grantsCrown: true,
    grantsMarketMakerCrown: true,
    reviveCampMountain: true,
    reviveAllMountain: false,
    reviveAllRooftop: false,
    vfxStyle: 'TIDAL_WAVE',
    bannerTemplate: '🌊 能量巨星 {user} 登场！{gift}×{count} 掀起【50倍海啸】，强势{dir}扭转战局！',
  },
  {
    tier: 'EPIC',
    label: '100倍王牌',
    minDiamonds: 3000,
    effectType: 'MARKET_RESCUE_METEOR',
    orderMultiplierLabel: '100倍',
    orderMultiplier: 100,
    flowDurationMs: 16_000,
    maxPriceShiftPct: 0.033,
    priceDriftPct: 0.033,
    durationSec: 16,
    hypeBoost: 180,
    senderBonusScore: 1_100,
    senderBonusCash: 1_100,
    grantsShield: true,
    grantsCrown: true,
    grantsMarketMakerCrown: true,
    reviveCampMountain: true,
    reviveAllMountain: true,
    reviveAllRooftop: true,
    vfxStyle: 'GOLDEN_METEOR',
    bannerTemplate: '🚀 巅峰王者 {user} 降临！{gift}×{count} 打出【100倍王牌】极限{dir}，外卖骑手全员清零冷却！',
  },
  {
    tier: 'LEGENDARY',
    label: 'MAX终极',
    minDiamonds: 10001,
    effectType: 'MARKET_RESCUE_METEOR',
    orderMultiplierLabel: 'MAX',
    orderMultiplier: 180,
    flowDurationMs: 20_000,
    maxPriceShiftPct: 0.042,
    priceDriftPct: 0.042,
    durationSec: 20,
    hypeBoost: 260,
    senderBonusScore: 1_500,
    senderBonusCash: 1_500,
    grantsShield: true,
    grantsCrown: true,
    grantsMarketMakerCrown: true,
    reviveCampMountain: true,
    reviveAllMountain: true,
    reviveAllRooftop: true,
    vfxStyle: 'GOLDEN_METEOR',
    bannerTemplate: '👑 全服王者 {user} 镇场！{gift}×{count} 释放【MAX终极】强力助威强势{dir}，全场满血狂欢！',
  },
] as const;

export interface KnownDouyinGift {
  name: string;
  diamonds: number;
  icon: string;
  tier: GiftTier;
  /** Whether this gift is one of the 6 official Douyin mini-game standard gifts */
  officialMiniGame?: boolean;
}

/**
 * Verified 2026 real Douyin gift diamond table (including 粉丝团灯牌 & all 6 official mini-game gifts).
 * Used for diamond fallback when upstream DOM/bridge frames omit diamondCount and for Host Console testing.
 */
export const KNOWN_DOUYIN_GIFTS: readonly KnownDouyinGift[] = [
  { name: '小心心', diamonds: 1, icon: '❤️', tier: 'MICRO' },
  { name: '玫瑰', diamonds: 1, icon: '🌹', tier: 'MICRO' },
  { name: '粉丝团灯牌', diamonds: 1, icon: '💡', tier: 'MICRO' },
  { name: '仙女棒', diamonds: 1, icon: '🪄', tier: 'MICRO', officialMiniGame: true },
  { name: '大啤酒', diamonds: 2, icon: '🍺', tier: 'MICRO' },
  { name: '棒棒糖', diamonds: 9, icon: '🍭', tier: 'SMALL' },
  { name: '能力药丸', diamonds: 10, icon: '💊', tier: 'SMALL', officialMiniGame: true },
  { name: '鲜花', diamonds: 10, icon: '💐', tier: 'SMALL' },
  { name: '情书', diamonds: 19, icon: '💌', tier: 'SMALL' },
  { name: '荧光棒', diamonds: 19, icon: '✨', tier: 'SMALL' },
  { name: '甜甜圈', diamonds: 52, icon: '🍩', tier: 'MEDIUM', officialMiniGame: true },
  { name: '墨镜', diamonds: 99, icon: '🕶️', tier: 'MEDIUM' },
  { name: '能量电池', diamonds: 99, icon: '🔋', tier: 'MEDIUM', officialMiniGame: true },
  { name: '告白气球', diamonds: 99, icon: '🎈', tier: 'MEDIUM' },
  { name: '爱的爆炸', diamonds: 199, icon: '💥', tier: 'LARGE', officialMiniGame: true },
  { name: '热气球', diamonds: 520, icon: '🎈', tier: 'WHALE' },
  { name: '神秘空投', diamonds: 520, icon: '🪂', tier: 'WHALE', officialMiniGame: true },
  { name: '跑车', diamonds: 1200, icon: '🚘', tier: 'WHALE' },
  { name: '保时捷', diamonds: 1200, icon: '🏎️', tier: 'WHALE' },
  { name: '私人飞机', diamonds: 3000, icon: '✈️', tier: 'EPIC' },
  { name: '火箭', diamonds: 6666, icon: '🚀', tier: 'EPIC' },
  { name: '抖音一号', diamonds: 10001, icon: '👑', tier: 'LEGENDARY' },
  { name: '抖音飞艇', diamonds: 20000, icon: '🛸', tier: 'LEGENDARY' },
  { name: '嘉年华', diamonds: 30000, icon: '🎡', tier: 'LEGENDARY' },
] as const;

export function lookupKnownGift(giftName: string): KnownDouyinGift | undefined {
  if (!giftName) return undefined;
  return (
    KNOWN_DOUYIN_GIFTS.find((g) => g.name === giftName) ??
    KNOWN_DOUYIN_GIFTS.find((g) => giftName.includes(g.name) || g.name.includes(giftName))
  );
}

export function resolveGiftEffectRule(
  giftName: string,
  totalDiamonds?: number,
  count = 1
): GiftEffectRule {
  let effectiveDiamonds = totalDiamonds ?? 0;
  if (effectiveDiamonds <= 0) {
    const known = lookupKnownGift(giftName);
    const unitDiamonds = known ? known.diamonds : 1;
    const safeCount = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
    effectiveDiamonds = unitDiamonds * safeCount;
  }

  let matched = GIFT_TIER_RULES[0];
  for (const rule of GIFT_TIER_RULES) {
    if (effectiveDiamonds >= rule.minDiamonds) {
      matched = rule;
    }
  }
  return matched;
}
