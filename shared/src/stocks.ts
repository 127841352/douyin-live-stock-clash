export type StockBoard = 'MAIN' | 'CHINEXT';

export interface StockDefinition {
  /** Safe meme arena index code (#01 ~ #12 — NEVER a 6-digit real-market code) */
  code: string;
  /** Absurd viral meme trend index name */
  name: string;
  /** Leading meme emoji for instant visual game identity */
  emoji: string;
  /** Fun meme track tag */
  sector: string;
  /** MAIN = standard band (0.10), CHINEXT = wild band (0.20) */
  board: StockBoard;
  /** Maximum band move from 100.0 base points (0.10 or 0.20) */
  limitPct: number;
  /** Uniform opening reference index points (100.0) */
  openPrice: number;
  /** Relative volatility multiplier */
  baseVolatility: number;
  /** Virtual order-pool depth scaled for 1,000-score economy & anti-instaseal pacing */
  liquidityDepth: number;
  /** High-energy meme tagline shown at opening */
  tagline: string;
  /** Accent color for badges */
  accentColor: string;
}

/**
 * 12 pure-arcade party & meme arena maps (#01~#12) — 100% fictional fun themes,
 * zero corporate/stock names, zero 6-digit codes, zero financial brands, zero forbidden words.
 */
export const STOCK_CATALOG: readonly StockDefinition[] = [
  {
    code: '#01',
    emoji: '🔥',
    name: '🔥 疯狂烤串摊',
    sector: '夜市烟火',
    board: 'CHINEXT',
    limitPct: 0.2,
    openPrice: 100.0,
    baseVolatility: 1.45,
    liquidityDepth: 18_000,
    tagline: '老板撒满孜然开烤！看好加辣扣1上冲，喊火太大扣2下压！',
    accentColor: '#FF4D4F',
  },
  {
    code: '#02',
    emoji: '🍜',
    name: '🍜 深夜泡面局',
    sector: '宵夜诱惑',
    board: 'MAIN',
    limitPct: 0.1,
    openPrice: 100.0,
    baseVolatility: 0.95,
    liquidityDepth: 24_000,
    tagline: '深夜一碗泡面配火腿肠！香气拉满扣1上冲，克制忍住扣2下压！',
    accentColor: '#F59E0B',
  },
  {
    code: '#03',
    emoji: '🐱',
    name: '🐱 哈基米乐园',
    sector: '萌宠魔性',
    board: 'CHINEXT',
    limitPct: 0.2,
    openPrice: 100.0,
    baseVolatility: 1.5,
    liquidityDepth: 17_500,
    tagline: '哈基米南北绿豆全员蹦迪！跟着魔性节拍扣1上冲或扣2下压！',
    accentColor: '#EC4899',
  },
  {
    code: '#04',
    emoji: '🍚',
    name: '🍚 拼好饭大食堂',
    sector: '干饭神教',
    board: 'CHINEXT',
    limitPct: 0.2,
    openPrice: 100.0,
    baseVolatility: 1.4,
    liquidityDepth: 19_000,
    tagline: '今天加鸡腿还是翻车？看好豪华加餐扣1上冲，吐槽清汤扣2下压！',
    accentColor: '#38BDF8',
  },
  {
    code: '#05',
    emoji: '🧋',
    name: '🧋 冰美式能量站',
    sector: '续命特饮',
    board: 'MAIN',
    limitPct: 0.1,
    openPrice: 100.0,
    baseVolatility: 1.05,
    liquidityDepth: 22_000,
    tagline: '早起一杯冰美式瞬间清醒！满血续航扣1上冲，犯困降温扣2下压！',
    accentColor: '#818CF8',
  },
  {
    code: '#06',
    emoji: '🍗',
    name: '🍗 疯狂星期四',
    sector: '爆笑文案',
    board: 'CHINEXT',
    limitPct: 0.2,
    openPrice: 100.0,
    baseVolatility: 1.6,
    liquidityDepth: 16_500,
    tagline: '文案看到最后都是疯狂星期四！热辣开冲扣1上冲，冷静吃瓜扣2下压！',
    accentColor: '#A855F7',
  },
  {
    code: '#07',
    emoji: '🚜',
    name: '🚜 挖掘机大乱斗',
    sector: '硬核整活',
    board: 'MAIN',
    limitPct: 0.1,
    openPrice: 100.0,
    baseVolatility: 1.0,
    liquidityDepth: 23_000,
    tagline: '一铲挖出超级大彩蛋，还是直接挖穿地板？红绿阵营现场对决！',
    accentColor: '#FB923C',
  },
  {
    code: '#08',
    emoji: '⚡',
    name: '⚡ 闪电五连鞭',
    sector: '功夫整活',
    board: 'CHINEXT',
    limitPct: 0.2,
    openPrice: 100.0,
    baseVolatility: 1.55,
    liquidityDepth: 17_000,
    tagline: '年轻人不讲武德！耗子尾汁红绿交锋，接化发极限逆袭反转！',
    accentColor: '#22C55E',
  },
  {
    code: '#09',
    emoji: '🦆',
    name: '🦆 嘎嘎鸭派对',
    sector: '欢乐整活',
    board: 'MAIN',
    limitPct: 0.1,
    openPrice: 100.0,
    baseVolatility: 1.1,
    liquidityDepth: 21_000,
    tagline: '嘎嘎鸭小队齐步狂欢！跟着鸭鸭冲顶扣1上冲，全力降温扣2下压！',
    accentColor: '#06B6D4',
  },
  {
    code: '#10',
    emoji: '🚀',
    name: '🚀 摸鱼太空站',
    sector: '星际乐园',
    board: 'CHINEXT',
    limitPct: 0.2,
    openPrice: 100.0,
    baseVolatility: 1.5,
    liquidityDepth: 18_500,
    tagline: '带上工位飞向宇宙摸鱼！火箭加速扣1上冲，引力拉回扣2下压！',
    accentColor: '#0EA5E9',
  },
  {
    code: '#11',
    emoji: '🎡',
    name: '🎡 夜市套圈王',
    sector: '街头竞技',
    board: 'MAIN',
    limitPct: 0.1,
    openPrice: 100.0,
    baseVolatility: 0.9,
    liquidityDepth: 25_000,
    tagline: '差一点就套中终极大鹅！信能套中扣1上冲，猜套偏扣2下压！',
    accentColor: '#D97706',
  },
  {
    code: '#12',
    emoji: '🎮',
    name: '🎮 排位连胜冲刺',
    sector: '电竞热潮',
    board: 'CHINEXT',
    limitPct: 0.2,
    openPrice: 100.0,
    baseVolatility: 1.35,
    liquidityDepth: 20_000,
    tagline: '晋级赛最后一把冲冲冲！看好连胜起飞扣1上冲，预测翻车扣2下压！',
    accentColor: '#F43F5E',
  },
] as const;

export function getStockByCode(code: string): StockDefinition | undefined {
  return STOCK_CATALOG.find((s) => s.code === code);
}

export type MarketEventKind =
  | 'BULL_NEWS'
  | 'BEAR_NEWS'
  | 'WHALE_PUMP'
  | 'WHALE_DUMP'
  | 'VOLATILITY_STORM'
  | 'POLICY_RESCUE'
  | 'RETAIL_RALLY'
  | 'CIRCUIT_BREAKER'
  | 'GIFT_CATALYST';

export interface MarketEventTemplate {
  id: string;
  kind: MarketEventKind;
  title: string;
  headline: string;
  /** Directional drift applied gently across durationSec (anti-instaseal tuned) */
  driftPct: number;
  /** Volatility multiplier while active */
  volatilityMult: number;
  /** Duration in seconds */
  durationSec: number;
  /** Whether this event rescues all players currently in Mountain Cooldown */
  reviveRooftop?: boolean;
  /** Whether trading pauses briefly (calm pause) */
  freezeMarketSec?: number;
  severity: 'INFO' | 'HIGH' | 'EXTREME';
}

/**
 * 16 audited pure-arcade party & daily-life random events —
 * zero real markets, zero macro/finance jargon, zero big units, zero profanity.
 * Preserves all 16 template IDs and numeric physics for Console drama presets & tests.
 */
export const MARKET_EVENT_TEMPLATES: readonly MarketEventTemplate[] = [
  // === UP CAMP SURGE (FLAME_SURGE) — 6 Events ===
  {
    id: 'viral_hype_wave',
    kind: 'BULL_NEWS',
    title: '奶茶续命加速',
    headline: '【能量补给】全员喝满冰奶茶，上冲火力瞬间爆发！',
    driftPct: 0.03,
    volatilityMult: 1.3,
    durationSec: 16,
    severity: 'EXTREME',
  },
  {
    id: 'short_squeeze_rally',
    kind: 'WHALE_PUMP',
    title: '上冲连击狂潮',
    headline: '【超级连击】上冲阵营连续暴击，能量直冲云霄！',
    driftPct: 0.032,
    volatilityMult: 1.35,
    durationSec: 16,
    severity: 'EXTREME',
  },
  {
    id: 'boss_support_surge',
    kind: 'WHALE_PUMP',
    title: '哈基米踩加速',
    headline: '【萌宠助攻】哈基米一脚踩满油门，上冲全速飙升！',
    driftPct: 0.032,
    volatilityMult: 1.32,
    durationSec: 15,
    severity: 'EXTREME',
  },
  {
    id: 'mood_warm_breeze',
    kind: 'BULL_NEWS',
    title: '全场热力烟花',
    headline: '【热力烟花】全场燃起霓虹烟花，上冲队士气拉满！',
    driftPct: 0.026,
    volatilityMult: 1.2,
    durationSec: 16,
    severity: 'HIGH',
  },
  {
    id: 'crowd_resonance_rally',
    kind: 'BULL_NEWS',
    title: '深V逆袭反攻',
    headline: '【逆袭时刻】谷底能量瞬间弹起，上冲强势绝地反击！',
    driftPct: 0.028,
    volatilityMult: 1.3,
    durationSec: 15,
    severity: 'HIGH',
  },
  {
    id: 'trending_top_one',
    kind: 'BULL_NEWS',
    title: '冲上热搜第一',
    headline: '【全网热搜】话题瞬间霸榜第一，上冲加速往前冲！',
    driftPct: 0.028,
    volatilityMult: 1.22,
    durationSec: 16,
    severity: 'HIGH',
  },

  // === DOWN CAMP SURGE (LIGHTNING_STRIKE) — 5 Events ===
  {
    id: 'sudden_roast_wave',
    kind: 'BEAR_NEWS',
    title: '突然下起暴雨',
    headline: '【气象突变】赛场突降倾盆大雨，下压阵营强势出击！',
    driftPct: -0.03,
    volatilityMult: 1.38,
    durationSec: 16,
    severity: 'EXTREME',
  },
  {
    id: 'heavy_bear_pressure',
    kind: 'WHALE_DUMP',
    title: '空调开到16度',
    headline: '【极寒降温】空调猛降十六度，下压寒潮瞬间席卷！',
    driftPct: -0.032,
    volatilityMult: 1.38,
    durationSec: 15,
    severity: 'EXTREME',
  },
  {
    id: 'hype_cooldown_fade',
    kind: 'BEAR_NEWS',
    title: '极地寒流突袭',
    headline: '【寒流突袭】赛场飘起极地冷风，下压势头遇冷速降！',
    driftPct: -0.026,
    volatilityMult: 1.28,
    durationSec: 16,
    severity: 'HIGH',
  },
  {
    id: 'plot_twist_drop',
    kind: 'BEAR_NEWS',
    title: '剧情惊天反转',
    headline: '【剧情反转】高台突然急转直下，下压闪电压制全场！',
    driftPct: -0.028,
    volatilityMult: 1.32,
    durationSec: 15,
    severity: 'HIGH',
  },
  {
    id: 'death_cross_alert',
    kind: 'BEAR_NEWS',
    title: '冰风暴来袭',
    headline: '【冰封风暴】双股寒流交汇下压，下压队顺势反击！',
    driftPct: -0.026,
    volatilityMult: 1.25,
    durationSec: 16,
    severity: 'HIGH',
  },

  // === CHAOS (CYBER_VORTEX) — 3 Events ===
  {
    id: 'whipsaw_pinbar',
    kind: 'VOLATILITY_STORM',
    title: '双向极速突刺',
    headline: '【极限突刺】红绿激烈拉扯震荡，专治各种不服！',
    driftPct: 0.0,
    volatilityMult: 1.75,
    durationSec: 16,
    severity: 'EXTREME',
  },
  {
    id: 'rollercoaster_washout',
    kind: 'VOLATILITY_STORM',
    title: '过山车大乱斗',
    headline: '【狂暴漩涡】能量波疯狂上下翻滚，坐稳别被甩飞！',
    driftPct: 0.0,
    volatilityMult: 1.68,
    durationSec: 18,
    severity: 'EXTREME',
  },
  {
    id: 'liquidity_tide',
    kind: 'VOLATILITY_STORM',
    title: '能量潮汐狂潮',
    headline: '【能量潮汐】红绿两队火力全开，波动瞬间拉满！',
    driftPct: 0.0,
    volatilityMult: 1.6,
    durationSec: 16,
    severity: 'HIGH',
  },

  // === RESCUE (METEOR_RESCUE) — 1 Event ===
  {
    id: 'warm_wind_rescue',
    kind: 'POLICY_RESCUE',
    title: '宵夜外卖免单',
    headline: '【全员免单】外卖小哥提前收工，全员满血返场！',
    driftPct: 0.028,
    volatilityMult: 1.25,
    durationSec: 16,
    reviveRooftop: true,
    severity: 'EXTREME',
  },

  // === FREEZE (FROST_FREEZE) — 1 Event ===
  {
    id: 'midgame_calm_pause',
    kind: 'CIRCUIT_BREAKER',
    title: '中场冷静蓄力',
    headline: '【中场冷静】赛场过热触发暂停，蓄力下一波对决！',
    driftPct: 0.0,
    volatilityMult: 1.6,
    durationSec: 12,
    freezeMarketSec: 5,
    severity: 'EXTREME',
  },
] as const;

export function getMarketEventTemplate(id: string): MarketEventTemplate | undefined {
  return MARKET_EVENT_TEMPLATES.find((e) => e.id === id);
}

/* ============================================================================
 * Technical-Analysis K-Line Pattern Catalog (60% Autonomous Pattern Engine)
 * ============================================================================ */

export type TechnicalPatternId =
  | 'W_BOTTOM'
  | 'M_TOP'
  | 'HEAD_SHOULDERS_BOTTOM'
  | 'HEAD_SHOULDERS_TOP'
  | 'ASCENDING_TRIANGLE'
  | 'DESCENDING_CHANNEL'
  | 'BOX_CONSOLIDATION'
  | 'SYMMETRICAL_TRIANGLE'
  | 'GOLDEN_NEEDLE'
  | 'UPPER_SHADOW_REJECT'
  | 'BULL_STAIRCASE'
  | 'DEEP_V_REVERSAL';

export type TechnicalPatternCategory = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type TechnicalTrendDirection = 'UPTREND' | 'DOWNTREND' | 'RANGE';

export interface TechnicalPatternWaypoint {
  /** Normalized progress within pattern (0..1) */
  progress: number;
  /** Target relative offset as fraction of stock.limitPct (bounded conservatively to prevent instaseal) */
  offsetLimitRatio: number;
  /** Relative candle volatility scale for this leg */
  volatilityScale: number;
  /** Stage label rendered cleanly on TA HUD */
  stageLabel: string;
}

export interface TechnicalPatternDefinition {
  id: TechnicalPatternId;
  name: string;
  category: TechnicalPatternCategory;
  trendDirection: TechnicalTrendDirection;
  /** Target pattern span in candlesticks (each candle = 3s) */
  durationCandles: number;
  /** Relative support price offset as fraction of stock.limitPct from anchor */
  supportOffsetRatio: number;
  /** Relative resistance price offset as fraction of stock.limitPct from anchor */
  resistanceOffsetRatio: number;
  /** Optional key neckline offset as fraction of stock.limitPct from anchor */
  necklineOffsetRatio?: number;
  /** Net directional bias (-1..+1) */
  bias: number;
  /** Compliant Chinese TA summary shown on stage HUD */
  taSummary: string;
  /** High-energy TA callout when pattern hits breakout/confirm stage */
  breakoutHint: string;
  /** Ordered textbook price-structure waypoints */
  waypoints: readonly TechnicalPatternWaypoint[];
}

export const TECHNICAL_PATTERN_CATALOG: readonly TechnicalPatternDefinition[] = [
  {
    id: 'W_BOTTOM',
    name: '双谷弹射冲锋',
    category: 'BULLISH',
    trendDirection: 'UPTREND',
    durationCandles: 16,
    supportOffsetRatio: -0.34,
    resistanceOffsetRatio: 0.36,
    necklineOffsetRatio: 0.02,
    bias: 0.72,
    taSummary: '两次探谷站稳防线，上冲阵营蓄力冲向中线关口！',
    breakoutHint: '🔥 双谷冲破中线！上冲队顺势加速打开空间！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: 0.0, volatilityScale: 0.9, stageLabel: '前波回落' },
      { progress: 0.22, offsetLimitRatio: -0.34, volatilityScale: 1.05, stageLabel: '左谷站稳防线' },
      { progress: 0.44, offsetLimitRatio: 0.02, volatilityScale: 0.95, stageLabel: '上探中线关口' },
      { progress: 0.64, offsetLimitRatio: -0.3, volatilityScale: 0.85, stageLabel: '右谷二次蓄力' },
      { progress: 0.82, offsetLimitRatio: 0.14, volatilityScale: 1.25, stageLabel: '强势冲破中线' },
      { progress: 1.0, offsetLimitRatio: 0.36, volatilityScale: 1.15, stageLabel: '上冲态势延续' },
    ],
  },
  {
    id: 'M_TOP',
    name: '双峰压制反转',
    category: 'BEARISH',
    trendDirection: 'DOWNTREND',
    durationCandles: 16,
    supportOffsetRatio: -0.36,
    resistanceOffsetRatio: 0.34,
    necklineOffsetRatio: -0.02,
    bias: -0.72,
    taSummary: '两次冲高受阻顶线防区，中线失守下压队反攻！',
    breakoutHint: '⚡ 双峰击穿中线！下压阵营顺势闪电反击！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: 0.0, volatilityScale: 0.9, stageLabel: '前波冲高' },
      { progress: 0.22, offsetLimitRatio: 0.34, volatilityScale: 1.05, stageLabel: '左峰触顶遇阻' },
      { progress: 0.44, offsetLimitRatio: -0.02, volatilityScale: 0.95, stageLabel: '回落中线关口' },
      { progress: 0.64, offsetLimitRatio: 0.3, volatilityScale: 0.85, stageLabel: '右峰冲刺乏力' },
      { progress: 0.82, offsetLimitRatio: -0.14, volatilityScale: 1.25, stageLabel: '失守中线回落' },
      { progress: 1.0, offsetLimitRatio: -0.36, volatilityScale: 1.15, stageLabel: '下压态势延续' },
    ],
  },
  {
    id: 'HEAD_SHOULDERS_BOTTOM',
    name: '三谷蓄力腾飞',
    category: 'BULLISH',
    trendDirection: 'UPTREND',
    durationCandles: 20,
    supportOffsetRatio: -0.44,
    resistanceOffsetRatio: 0.38,
    necklineOffsetRatio: 0.04,
    bias: 0.8,
    taSummary: '左谷深谷右谷抬高，三谷蓄能阵酝酿大逆袭！',
    breakoutHint: '🚀 三谷阵冲破中线！上冲阵营全线吹响反攻号角！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: 0.04, volatilityScale: 0.85, stageLabel: '下探减速' },
      { progress: 0.18, offsetLimitRatio: -0.24, volatilityScale: 0.95, stageLabel: '构成左谷底座' },
      { progress: 0.32, offsetLimitRatio: 0.02, volatilityScale: 0.85, stageLabel: '中线首次试探' },
      { progress: 0.5, offsetLimitRatio: -0.44, volatilityScale: 1.2, stageLabel: '深探核心谷底' },
      { progress: 0.66, offsetLimitRatio: 0.04, volatilityScale: 1.0, stageLabel: '重返中线关口' },
      { progress: 0.78, offsetLimitRatio: -0.2, volatilityScale: 0.8, stageLabel: '右谷蓄力抬升' },
      { progress: 0.9, offsetLimitRatio: 0.18, volatilityScale: 1.3, stageLabel: '冲破中线确认' },
      { progress: 1.0, offsetLimitRatio: 0.38, volatilityScale: 1.15, stageLabel: '上冲火箭展开' },
    ],
  },
  {
    id: 'HEAD_SHOULDERS_TOP',
    name: '三峰下压回落',
    category: 'BEARISH',
    trendDirection: 'DOWNTREND',
    durationCandles: 20,
    supportOffsetRatio: -0.38,
    resistanceOffsetRatio: 0.44,
    necklineOffsetRatio: -0.04,
    bias: -0.8,
    taSummary: '主峰冲高后右峰无力登顶，下压反击警报拉响！',
    breakoutHint: '⚡ 三峰阵失守中线！下压队顺势疾风压制！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: -0.04, volatilityScale: 0.85, stageLabel: '高位减速' },
      { progress: 0.18, offsetLimitRatio: 0.24, volatilityScale: 0.95, stageLabel: '形成左峰高点' },
      { progress: 0.32, offsetLimitRatio: -0.02, volatilityScale: 0.85, stageLabel: '回落中线关口' },
      { progress: 0.5, offsetLimitRatio: 0.44, volatilityScale: 1.2, stageLabel: '主峰冲刺见顶' },
      { progress: 0.66, offsetLimitRatio: -0.04, volatilityScale: 1.0, stageLabel: '退回中线关口' },
      { progress: 0.78, offsetLimitRatio: 0.2, volatilityScale: 0.8, stageLabel: '右峰冲高受阻' },
      { progress: 0.9, offsetLimitRatio: -0.18, volatilityScale: 1.3, stageLabel: '击穿中线失守' },
      { progress: 1.0, offsetLimitRatio: -0.38, volatilityScale: 1.15, stageLabel: '下压疾风下探' },
    ],
  },
  {
    id: 'ASCENDING_TRIANGLE',
    name: '火箭蓄力突围',
    category: 'BULLISH',
    trendDirection: 'UPTREND',
    durationCandles: 16,
    supportOffsetRatio: -0.26,
    resistanceOffsetRatio: 0.16,
    bias: 0.68,
    taSummary: '谷底步步抬高紧贴顶线，上冲阵营随时向上突围！',
    breakoutHint: '⚡ 能量三角强势上冲！上冲队全速发力！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: -0.26, volatilityScale: 1.0, stageLabel: '低谷起势' },
      { progress: 0.22, offsetLimitRatio: 0.16, volatilityScale: 0.95, stageLabel: '触碰顶线屏障' },
      { progress: 0.4, offsetLimitRatio: -0.12, volatilityScale: 0.85, stageLabel: '谷底显著抬高' },
      { progress: 0.58, offsetLimitRatio: 0.16, volatilityScale: 0.8, stageLabel: '二次冲击顶线' },
      { progress: 0.72, offsetLimitRatio: 0.0, volatilityScale: 0.7, stageLabel: '末端收紧蓄力' },
      { progress: 0.88, offsetLimitRatio: 0.28, volatilityScale: 1.25, stageLabel: '冲破顶线屏障' },
      { progress: 1.0, offsetLimitRatio: 0.42, volatilityScale: 1.15, stageLabel: '上冲延展加速' },
    ],
  },
  {
    id: 'DESCENDING_CHANNEL',
    name: '冰河滑梯速降',
    category: 'BEARISH',
    trendDirection: 'DOWNTREND',
    durationCandles: 18,
    supportOffsetRatio: -0.42,
    resistanceOffsetRatio: 0.18,
    bias: -0.65,
    taSummary: '峰顶谷底依次下移，沿着滑梯阶梯速降！',
    breakoutHint: '⚡ 滑梯通道加速下滑！考验下方防线！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: 0.18, volatilityScale: 0.9, stageLabel: '滑梯上沿受阻' },
      { progress: 0.24, offsetLimitRatio: -0.08, volatilityScale: 1.0, stageLabel: '首轮震荡下滑' },
      { progress: 0.42, offsetLimitRatio: 0.06, volatilityScale: 0.85, stageLabel: '反弹上沿遇阻' },
      { progress: 0.66, offsetLimitRatio: -0.24, volatilityScale: 1.05, stageLabel: '能量继续下移' },
      { progress: 0.8, offsetLimitRatio: -0.1, volatilityScale: 0.85, stageLabel: '弱势反弹受阻' },
      { progress: 1.0, offsetLimitRatio: -0.42, volatilityScale: 1.15, stageLabel: '逼近下方防线' },
    ],
  },
  {
    id: 'BOX_CONSOLIDATION',
    name: '能量蓄力盒',
    category: 'NEUTRAL',
    trendDirection: 'RANGE',
    durationCandles: 16,
    supportOffsetRatio: -0.2,
    resistanceOffsetRatio: 0.2,
    bias: 0.0,
    taSummary: '红绿两队在上下防线间高频拉锯，静待破局！',
    breakoutHint: '🔥 蓄力盒进入尾声！红绿决胜一触即发！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: 0.0, volatilityScale: 0.85, stageLabel: '进入蓄力盒' },
      { progress: 0.2, offsetLimitRatio: 0.2, volatilityScale: 0.9, stageLabel: '触及顶线边缘' },
      { progress: 0.42, offsetLimitRatio: -0.2, volatilityScale: 0.95, stageLabel: '下探防线边缘' },
      { progress: 0.64, offsetLimitRatio: 0.18, volatilityScale: 0.85, stageLabel: '再探顶线屏障' },
      { progress: 0.84, offsetLimitRatio: -0.16, volatilityScale: 0.85, stageLabel: '防线稳健承接' },
      { progress: 1.0, offsetLimitRatio: 0.04, volatilityScale: 1.05, stageLabel: '中轴蓄力待发' },
    ],
  },
  {
    id: 'SYMMETRICAL_TRIANGLE',
    name: '能量聚焦变招',
    category: 'NEUTRAL',
    trendDirection: 'RANGE',
    durationCandles: 16,
    supportOffsetRatio: -0.28,
    resistanceOffsetRatio: 0.28,
    bias: 0.05,
    taSummary: '波幅越收越窄能量极度压缩，爆发窗口随时开启！',
    breakoutHint: '⚡ 能量聚焦到达临界！观众合力决定方向！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: 0.28, volatilityScale: 1.1, stageLabel: '宽幅震荡起点' },
      { progress: 0.22, offsetLimitRatio: -0.26, volatilityScale: 1.0, stageLabel: '探明下方防线' },
      { progress: 0.44, offsetLimitRatio: 0.16, volatilityScale: 0.85, stageLabel: '峰顶逐步下压' },
      { progress: 0.62, offsetLimitRatio: -0.14, volatilityScale: 0.75, stageLabel: '谷底逐步抬高' },
      { progress: 0.8, offsetLimitRatio: 0.06, volatilityScale: 0.65, stageLabel: '极致聚焦蓄力' },
      { progress: 1.0, offsetLimitRatio: -0.02, volatilityScale: 1.35, stageLabel: '临界能量爆发' },
    ],
  },
  {
    id: 'GOLDEN_NEEDLE',
    name: '闪电突刺反弹',
    category: 'BULLISH',
    trendDirection: 'UPTREND',
    durationCandles: 14,
    supportOffsetRatio: -0.42,
    resistanceOffsetRatio: 0.3,
    necklineOffsetRatio: -0.08,
    bias: 0.7,
    taSummary: '急速下探划出长尾闪电突刺，上冲队瞬间反扑！',
    breakoutHint: '🌟 谷底闪电突刺反弹！上冲阵营极限逆袭！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: 0.02, volatilityScale: 0.9, stageLabel: '震荡下探' },
      { progress: 0.26, offsetLimitRatio: -0.18, volatilityScale: 1.1, stageLabel: '加速试探防线' },
      { progress: 0.42, offsetLimitRatio: -0.42, volatilityScale: 1.55, stageLabel: '谷底闪电突刺' },
      { progress: 0.58, offsetLimitRatio: -0.08, volatilityScale: 1.25, stageLabel: '极速弹回主体' },
      { progress: 0.78, offsetLimitRatio: 0.14, volatilityScale: 1.15, stageLabel: '上冲反扑走强' },
      { progress: 1.0, offsetLimitRatio: 0.3, volatilityScale: 1.05, stageLabel: '上冲态势企稳' },
    ],
  },
  {
    id: 'UPPER_SHADOW_REJECT',
    name: '高空突刺回落',
    category: 'BEARISH',
    trendDirection: 'DOWNTREND',
    durationCandles: 14,
    supportOffsetRatio: -0.32,
    resistanceOffsetRatio: 0.42,
    necklineOffsetRatio: 0.08,
    bias: -0.68,
    taSummary: '急速冲高遭遇高空寒流阻击，划出突刺快速回落！',
    breakoutHint: '⚡ 高空突刺遇阻回落！下压队顺势压制全场！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: -0.02, volatilityScale: 0.9, stageLabel: '震荡上冲' },
      { progress: 0.26, offsetLimitRatio: 0.2, volatilityScale: 1.1, stageLabel: '冲刺高空顶线' },
      { progress: 0.42, offsetLimitRatio: 0.42, volatilityScale: 1.55, stageLabel: '高空突刺遇阻' },
      { progress: 0.58, offsetLimitRatio: 0.08, volatilityScale: 1.25, stageLabel: '能量快速回落' },
      { progress: 0.78, offsetLimitRatio: -0.14, volatilityScale: 1.15, stageLabel: '下压反扑压制' },
      { progress: 1.0, offsetLimitRatio: -0.32, volatilityScale: 1.05, stageLabel: '下探防线关口' },
    ],
  },
  {
    id: 'BULL_STAIRCASE',
    name: '冲锋接力云梯',
    category: 'BULLISH',
    trendDirection: 'UPTREND',
    durationCandles: 18,
    supportOffsetRatio: -0.14,
    resistanceOffsetRatio: 0.46,
    bias: 0.78,
    taSummary: '上冲一步整固一步，上冲阵营阶梯接力稳步登高！',
    breakoutHint: '🔥 冲锋云梯步步登高！上冲全员顺势起飞！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: -0.12, volatilityScale: 0.8, stageLabel: '首级云梯起步' },
      { progress: 0.2, offsetLimitRatio: 0.06, volatilityScale: 1.0, stageLabel: '第一波上冲' },
      { progress: 0.36, offsetLimitRatio: 0.02, volatilityScale: 0.7, stageLabel: '高台蓄力整固' },
      { progress: 0.56, offsetLimitRatio: 0.24, volatilityScale: 1.05, stageLabel: '二波冲刺上行' },
      { progress: 0.72, offsetLimitRatio: 0.18, volatilityScale: 0.75, stageLabel: '空中整固确认' },
      { progress: 1.0, offsetLimitRatio: 0.46, volatilityScale: 1.15, stageLabel: '三连云梯冲顶' },
    ],
  },
  {
    id: 'DEEP_V_REVERSAL',
    name: '深V逆袭冲刺',
    category: 'BULLISH',
    trendDirection: 'UPTREND',
    durationCandles: 16,
    supportOffsetRatio: -0.46,
    resistanceOffsetRatio: 0.42,
    necklineOffsetRatio: 0.0,
    bias: 0.76,
    taSummary: '先落深谷蓄满弹性，随后连续上冲深V惊天逆转！',
    breakoutHint: '⚡ 深V逆袭引擎启动！收复失地强势反攻！',
    waypoints: [
      { progress: 0.0, offsetLimitRatio: 0.06, volatilityScale: 0.9, stageLabel: '高位松动回落' },
      { progress: 0.22, offsetLimitRatio: -0.22, volatilityScale: 1.15, stageLabel: '下压加速下探' },
      { progress: 0.44, offsetLimitRatio: -0.46, volatilityScale: 1.3, stageLabel: '坠入深谷底部' },
      { progress: 0.64, offsetLimitRatio: -0.12, volatilityScale: 1.25, stageLabel: '上冲猛烈反扑' },
      { progress: 0.82, offsetLimitRatio: 0.18, volatilityScale: 1.3, stageLabel: '深V收复失地' },
      { progress: 1.0, offsetLimitRatio: 0.42, volatilityScale: 1.2, stageLabel: '上冲逆袭冲锋' },
    ],
  },
] as const;

export function getTechnicalPattern(id: TechnicalPatternId): TechnicalPatternDefinition | undefined {
  return TECHNICAL_PATTERN_CATALOG.find((p) => p.id === id);
}
