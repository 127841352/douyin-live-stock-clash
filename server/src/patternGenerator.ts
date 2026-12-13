import {
  TECHNICAL_PATTERN_CATALOG,
  TIMING,
  getTechnicalPattern,
  type PatternGeometryLine,
  type PatternKeypoint,
  type TechnicalPatternDefinition,
  type TechnicalPatternId,
  type TechnicalPatternOutcome,
  type TechnicalPatternState,
} from '@livestock/shared';

export interface PatternTickOutput {
  /** Autonomous TA target return for this 250ms tick (before 60% blend weight) */
  autonomousReturn: number;
  /** Local volatility scale for this pattern leg */
  volatilityScale: number;
  /** Authentic textbook TA volume regime multiplier (0.22..2.5) for real-time price-volume fidelity */
  volumeRegime: number;
  /** Authentic upper-shadow excursion ratio (fraction of price, >= 0) */
  upperWickBias: number;
  /** Authentic lower-shadow excursion ratio (fraction of price, >= 0) */
  lowerWickBias: number;
  /** Intra-candle directional stab/snapback pulse return (non-zero during live needle candles) */
  intrabarPulseReturn: number;
  /** True on the single tick a pattern crosses into its breakout/confirmation window */
  breakoutTriggered: boolean;
  /** Live public pattern state for HUD & Stage */
  state: TechnicalPatternState;
}

interface VolumeRegimeWaypoint {
  progress: number;
  volumeRegime: number;
}

/**
 * Textbook price-volume ("量价关系") regime curves per TA pattern (0.22..2.5):
 * - Low-volume exhaustion / contraction / pullback legs (0.28..0.58): 无量上涨, 无量反抽, 缩量收敛, 缩量回踩
 * - Standard trend legs (0.78..1.18): smooth healthy trend turnover
 * - Reversal climaxes & breakout legs (1.45..2.35): 放量突破, 金针放量承接, 深V放量反抽
 */
const PATTERN_VOLUME_PROFILES: Record<TechnicalPatternId, readonly VolumeRegimeWaypoint[]> = {
  W_BOTTOM: [
    { progress: 0.0, volumeRegime: 0.88 },
    { progress: 0.22, volumeRegime: 1.22 }, // 左底恐慌承接
    { progress: 0.44, volumeRegime: 0.86 }, // 反抽颈线
    { progress: 0.54, volumeRegime: 0.53 }, // 进入右底缩量回踩
    { progress: 0.64, volumeRegime: 0.38 }, // 右底缩量二次确认
    { progress: 0.7, volumeRegime: 0.48 },
    { progress: 0.76, volumeRegime: 1.9 }, // 颈线放量突破
    { progress: 0.82, volumeRegime: 2.02 },
    { progress: 1.0, volumeRegime: 1.5 }, // 多头延续
  ],
  M_TOP: [
    { progress: 0.0, volumeRegime: 1.02 },
    { progress: 0.22, volumeRegime: 1.38 }, // 左顶放量滞涨
    { progress: 0.4, volumeRegime: 0.74 },
    { progress: 0.45, volumeRegime: 0.42 }, // 右顶无量上涨背离起点
    { progress: 0.56, volumeRegime: 0.34 }, // 无量冲高
    { progress: 0.64, volumeRegime: 0.3 }, // 右顶冲高乏力（极致无量）
    { progress: 0.72, volumeRegime: 0.42 },
    { progress: 0.76, volumeRegime: 1.88 }, // 放量跌破颈线
    { progress: 0.82, volumeRegime: 2.0 },
    { progress: 1.0, volumeRegime: 1.52 },
  ],
  HEAD_SHOULDERS_BOTTOM: [
    { progress: 0.0, volumeRegime: 0.53 }, // 下行减速缩量
    { progress: 0.09, volumeRegime: 0.55 },
    { progress: 0.18, volumeRegime: 1.12 }, // 左肩承接
    { progress: 0.25, volumeRegime: 0.54 },
    { progress: 0.32, volumeRegime: 0.46 }, // 颈线缩量测试
    { progress: 0.35, volumeRegime: 0.55 },
    { progress: 0.5, volumeRegime: 1.62 }, // 头部深探放量洗盘
    { progress: 0.66, volumeRegime: 1.08 }, // 重回颈线
    { progress: 0.72, volumeRegime: 0.52 }, // 右肩缩量回踩
    { progress: 0.78, volumeRegime: 0.38 }, // 右肩企稳低量
    { progress: 0.81, volumeRegime: 0.53 },
    { progress: 0.9, volumeRegime: 2.02 }, // 放量突破颈线确认
    { progress: 1.0, volumeRegime: 1.55 },
  ],
  HEAD_SHOULDERS_TOP: [
    { progress: 0.0, volumeRegime: 0.92 },
    { progress: 0.18, volumeRegime: 1.32 }, // 左肩高位换手
    { progress: 0.32, volumeRegime: 0.86 }, // 回踩颈线
    { progress: 0.5, volumeRegime: 1.56 }, // 头部冲高见顶放量
    { progress: 0.55, volumeRegime: 0.44 }, // 右肩无量反抽区间起点
    { progress: 0.66, volumeRegime: 0.38 }, // 缩量回落颈线
    { progress: 0.78, volumeRegime: 0.32 }, // 右肩无量反抽受阻
    { progress: 0.82, volumeRegime: 1.9 }, // 放量跌破颈线
    { progress: 0.9, volumeRegime: 2.0 },
    { progress: 1.0, volumeRegime: 1.52 },
  ],
  ASCENDING_TRIANGLE: [
    { progress: 0.0, volumeRegime: 1.08 },
    { progress: 0.22, volumeRegime: 1.04 },
    { progress: 0.4, volumeRegime: 0.68 },
    { progress: 0.58, volumeRegime: 0.52 },
    { progress: 0.72, volumeRegime: 0.36 }, // 末端缩量收敛蓄势
    { progress: 0.78, volumeRegime: 1.9 }, // 放量上破压力沿
    { progress: 0.88, volumeRegime: 2.02 },
    { progress: 1.0, volumeRegime: 1.52 },
  ],
  DESCENDING_CHANNEL: [
    { progress: 0.0, volumeRegime: 1.0 },
    { progress: 0.24, volumeRegime: 1.12 },
    { progress: 0.42, volumeRegime: 0.44 }, // 无量反抽上轨
    { progress: 0.66, volumeRegime: 1.16 },
    { progress: 0.72, volumeRegime: 1.88 },
    { progress: 0.81, volumeRegime: 0.54 }, // 弱势缩量反抽
    { progress: 1.0, volumeRegime: 1.54 }, // 放量回探下轨
  ],
  BOX_CONSOLIDATION: [
    { progress: 0.0, volumeRegime: 0.82 },
    { progress: 0.2, volumeRegime: 0.62 },
    { progress: 0.25, volumeRegime: 0.52 }, // 箱体缩量收敛区
    { progress: 0.42, volumeRegime: 0.45 },
    { progress: 0.64, volumeRegime: 0.38 },
    { progress: 0.78, volumeRegime: 0.35 }, // 极致缩量等待变盘
    { progress: 0.84, volumeRegime: 1.88 }, // 变盘放量启动
    { progress: 1.0, volumeRegime: 1.3 },
  ],
  SYMMETRICAL_TRIANGLE: [
    { progress: 0.0, volumeRegime: 1.08 },
    { progress: 0.22, volumeRegime: 0.62 },
    { progress: 0.25, volumeRegime: 0.52 }, // 收敛三角缩量压缩区
    { progress: 0.44, volumeRegime: 0.44 },
    { progress: 0.62, volumeRegime: 0.38 },
    { progress: 0.78, volumeRegime: 0.34 }, // 极致地量收敛
    { progress: 0.8, volumeRegime: 0.35 },
    { progress: 0.84, volumeRegime: 1.92 }, // 临界放量变盘
    { progress: 1.0, volumeRegime: 1.95 },
  ],
  GOLDEN_NEEDLE: [
    { progress: 0.0, volumeRegime: 0.82 },
    { progress: 0.26, volumeRegime: 1.24 },
    { progress: 0.3, volumeRegime: 1.56 }, // 下探放量扫盘
    { progress: 0.42, volumeRegime: 2.02 }, // 长下影金针放量承接
    { progress: 0.56, volumeRegime: 1.72 }, // 快速放量反包
    { progress: 0.78, volumeRegime: 1.54 },
    { progress: 1.0, volumeRegime: 1.12 },
  ],
  UPPER_SHADOW_REJECT: [
    { progress: 0.0, volumeRegime: 0.85 },
    { progress: 0.26, volumeRegime: 1.28 },
    { progress: 0.3, volumeRegime: 1.58 }, // 冲高巨量换手
    { progress: 0.42, volumeRegime: 2.04 }, // 长上影放量派发见顶
    { progress: 0.56, volumeRegime: 1.74 }, // 放量砸盘吐回涨幅
    { progress: 0.78, volumeRegime: 1.54 },
    { progress: 1.0, volumeRegime: 1.12 },
  ],
  BULL_STAIRCASE: [
    { progress: 0.0, volumeRegime: 0.52 }, // 起步低量蓄势
    { progress: 0.12, volumeRegime: 0.55 },
    { progress: 0.2, volumeRegime: 1.16 }, // 一波放量拉升
    { progress: 0.24, volumeRegime: 0.55 },
    { progress: 0.36, volumeRegime: 0.42 }, // 平台缩量整固
    { progress: 0.49, volumeRegime: 0.55 },
    { progress: 0.56, volumeRegime: 1.48 }, // 二波放量突破
    { progress: 0.625, volumeRegime: 0.55 },
    { progress: 0.72, volumeRegime: 0.42 }, // 高位缩量回踩确认
    { progress: 0.84, volumeRegime: 0.55 },
    { progress: 0.92, volumeRegime: 1.18 },
    { progress: 1.0, volumeRegime: 1.6 }, // 三浪冲刺放量
  ],
  DEEP_V_REVERSAL: [
    { progress: 0.0, volumeRegime: 0.88 },
    { progress: 0.22, volumeRegime: 1.52 }, // 诱空放量下砸
    { progress: 0.44, volumeRegime: 1.88 }, // 黄金坑恐慌放量见底
    { progress: 0.6, volumeRegime: 1.96 }, // 深V放量反抽启动
    { progress: 0.64, volumeRegime: 1.98 },
    { progress: 0.82, volumeRegime: 1.84 }, // 收复失地持续放量
    { progress: 1.0, volumeRegime: 1.62 },
  ],
};

const BREAKOUT_PROGRESS_THRESHOLD: Record<TechnicalPatternId, number> = {
  W_BOTTOM: 0.76,
  M_TOP: 0.76,
  HEAD_SHOULDERS_BOTTOM: 0.82,
  HEAD_SHOULDERS_TOP: 0.82,
  ASCENDING_TRIANGLE: 0.78,
  DESCENDING_CHANNEL: 0.72,
  BOX_CONSOLIDATION: 0.84,
  SYMMETRICAL_TRIANGLE: 0.84,
  GOLDEN_NEEDLE: 0.42,
  UPPER_SHADOW_REJECT: 0.42,
  BULL_STAIRCASE: 0.52,
  DEEP_V_REVERSAL: 0.6,
};

/** Keep `signalJustTriggered` lit for 4 seconds (16 ticks at 4Hz) so stage HUD pulses cleanly */
const SIGNAL_PULSE_TICKS = 16;
/** Keep failed patterns visible for 4 seconds (16 ticks at 4Hz) so shatter VFX plays cleanly before rotating */
const FAILED_LINGER_TICKS = 16;
/** Gentle energy-wave excursion moderation so autonomous structures live in a lively central band */
export const PATTERN_OFFSET_SCALE = 0.68;

interface ArcadePatternCopy {
  name: string;
  taSummary: string;
  breakoutHint: string;
  stageLabels: readonly string[];
}

/**
 * 100% pure Red (上冲队) vs Emerald Green (下压队) Arcade Energy-Wave copy for all 12 autonomous patterns.
 * Preserves every pattern ID, category, waypoint math, and physics while eliminating all
 * financial / technical-analysis / candlestick terminology.
 */
export const ARCADE_PATTERN_COPY: Readonly<Record<TechnicalPatternId, ArcadePatternCopy>> = {
  W_BOTTOM: {
    name: '双谷蓄力反弹',
    taSummary: '两次探谷守住防线，上冲队能量蓄力冲刺中线！',
    breakoutHint: '🔥 双谷能量冲破中线！上冲队全速冲锋势不可挡！',
    stageLabels: ['前波回落', '初谷蓄力', '试探中线', '二谷守住防线', '冲破中线加速', '上冲队连冲延续'],
  },
  M_TOP: {
    name: '双峰压制反转',
    taSummary: '两次冲峰遇阻顶线，下压队疾风压制反击来袭！',
    breakoutHint: '⚡ 双峰压制击穿中线！下压队全速下压主导全场！',
    stageLabels: ['前波冲高', '左峰遇阻', '回测中线防线', '右峰受压回落', '击穿中线加速', '下压队压制延续'],
  },
  HEAD_SHOULDERS_BOTTOM: {
    name: '三谷蓄力腾飞',
    taSummary: '三段能量谷逐步抬升，上冲队反攻大招蓄力待发！',
    breakoutHint: '🚀 三谷蓄力一飞冲天！上冲队吹响全线冲锋号角！',
    stageLabels: [
      '能量缓降',
      '初谷蓄能',
      '试探中线',
      '深谷极限蓄力',
      '重回中线',
      '三谷企稳抬升',
      '冲破中线确认',
      '上冲队腾飞冲刺',
    ],
  },
  HEAD_SHOULDERS_TOP: {
    name: '三峰冰封回落',
    taSummary: '三段冲峰后劲衰减，下压队强力能量全面反压！',
    breakoutHint: '⚡ 三峰疾风击穿中线！下压队攻势席卷全场！',
    stageLabels: [
      '高能减速',
      '初峰受阻',
      '回测中线',
      '高峰冲顶遇阻',
      '回落中线',
      '三峰反弹受压',
      '击穿中线确认',
      '下压队强力下压',
    ],
  },
  ASCENDING_TRIANGLE: {
    name: '冲锋接力阵',
    taSummary: '能量谷点步步抬高紧贴顶线，上冲队随时冲破天花板！',
    breakoutHint: '⚡ 冲锋接力冲破顶线！上冲队全员火力加速！',
    stageLabels: [
      '低谷起跳',
      '触及顶线',
      '谷点显著抬高',
      '二次冲击顶线',
      '末端聚能蓄势',
      '冲破顶线封锁',
      '上冲队加速冲刺',
    ],
  },
  DESCENDING_CHANNEL: {
    name: '冰河滑梯速降',
    taSummary: '能量峰谷沿极速滑梯逐级下移，下压队步步紧逼！',
    breakoutHint: '⚡ 冰河滑梯全速下压！下压队直逼下方防线！',
    stageLabels: ['高沿受压', '首轮滑行下压', '反弹遇阻高沿', '能量重心下移', '弱势回弹受压', '直逼下方防线'],
  },
  BOX_CONSOLIDATION: {
    name: '能量蓄力盒',
    taSummary: '红绿双方在能量区间高频对拉，等待强力一方破局！',
    breakoutHint: '🔥 能量蓄力盒即将满格！红绿决胜一触即发！',
    stageLabels: ['进入蓄力区间', '触及能量顶沿', '回测能量防线', '再探顶沿压制', '防线稳固承接', '中轴聚能待发'],
  },
  SYMMETRICAL_TRIANGLE: {
    name: '能量聚焦变招',
    taSummary: '波幅越收越紧能量高度浓缩，决胜瞬间即将引爆！',
    breakoutHint: '⚡ 能量聚焦临界爆发！红绿合力决定冲刺方向！',
    stageLabels: ['宽幅激战起点', '防线稳固守住', '高点逐步下压', '低点逐步抬升', '极限聚焦蓄能', '临界瞬间爆发'],
  },
  GOLDEN_NEEDLE: {
    name: '闪电突刺反弹',
    taSummary: '极速向下突刺瞬间触发强力弹簧反弹，上冲队绝地反击！',
    breakoutHint: '🌟 闪电突刺强势反弹！上冲队瞬间扭转全场局势！',
    stageLabels: ['能量小幅回落', '加速试探防线', '极速向下突刺', '弹簧瞬间回拉', '上冲队强势反击', '上冲队气势稳固'],
  },
  UPPER_SHADOW_REJECT: {
    name: '极寒突袭阵',
    taSummary: '极速向上突刺遭遇高墙弹回，下压队顺势反击下压！',
    breakoutHint: '⚡ 极寒突袭强力压回！下压队全线接管节奏！',
    stageLabels: ['能量小幅上冲', '冲刺高台顶线', '极速向上突刺', '高墙强力弹回', '下压队反击压制', '回测下方防线'],
  },
  BULL_STAIRCASE: {
    name: '火箭云梯连冲',
    taSummary: '冲锋一阶稳固一阶，火箭云梯助上冲队节节攀升！',
    breakoutHint: '🔥 火箭云梯三级跳！上冲队连冲直指最高能量！',
    stageLabels: ['一级云梯起步', '首波冲锋上扬', '平台蓄能稳固', '二阶突破加速', '高台蓄力确认', '三阶云梯冲刺'],
  },
  DEEP_V_REVERSAL: {
    name: '深V逆袭冲刺',
    taSummary: '先落深谷积攒超大弹力，随后上冲队连环爆发深V大逆袭！',
    breakoutHint: '⚡ 深V逆袭引擎全开！上冲队连追失地强势逆袭！',
    stageLabels: ['高点松动回落', '下压队连压下探', '落入蓄能深谷', '上冲队强势反冲', '深V收复阵地', '逆袭全力冲锋'],
  },
};

export function getHarmonizedPatternDefinition(
  def: TechnicalPatternDefinition
): TechnicalPatternDefinition {
  const copy = ARCADE_PATTERN_COPY[def.id];
  if (!copy) return def;
  return {
    ...def,
    name: copy.name,
    taSummary: copy.taSummary,
    breakoutHint: copy.breakoutHint,
    waypoints: def.waypoints.map((wp, idx) => ({
      ...wp,
      stageLabel: copy.stageLabels[idx] ?? copy.stageLabels[copy.stageLabels.length - 1] ?? '能量蓄力',
    })),
  };
}

export function getHarmonizedPatternCatalog(): readonly TechnicalPatternDefinition[] {
  return TECHNICAL_PATTERN_CATALOG.map((def) => getHarmonizedPatternDefinition(def));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function smoothBlend(t: number): number {
  const clamped = clamp(t, 0, 1);
  const smooth = clamped * clamped * (3 - 2 * clamped);
  return 0.55 * smooth + 0.45 * clamped;
}

/**
 * Multi-act Autonomous Technical-Analysis Pattern Generator (60% driver of V2 K-line engine).
 *
 * Sequences realistic textbook TA patterns from `TECHNICAL_PATTERN_CATALOG`, smoothly interpolates
 * waypoints into per-tick autonomous target returns, injects authentic candlestick shadow/wick
 * sweeps (e.g. `GOLDEN_NEEDLE` lower-wick sweep, `UPPER_SHADOW_REJECT` upper-wick poke), and
 * supports 1-click Host Console `triggerPattern()`.
 */
export class PatternGenerator {
  private readonly prevClose: number;
  private readonly limitPct: number;
  private readonly limitUpPrice: number;
  private readonly limitDownPrice: number;
  private readonly rng: () => number;

  private activeDef!: TechnicalPatternDefinition;
  private anchorPrice: number;
  private startCandleIndex = 0;
  private elapsedTicks = 0;
  private totalTicks = 192;
  private breakoutEmitted = false;
  private signalPulseRemaining = 0;
  private outcome: TechnicalPatternOutcome = 'PENDING';
  private outcomeReason?: string;
  private outcomePrice?: number;
  private outcomeCandleIndex?: number;
  private outcomeProgress?: number;
  private initialConfirmTarget?: number;
  private initialExpiryRef = 0;
  private recentPatternIds: TechnicalPatternId[] = [];
  private currentState!: TechnicalPatternState;

  constructor(
    prevClose: number,
    limitPct: number,
    rng: () => number = Math.random,
    initialPatternId?: TechnicalPatternId,
    initialCandleIndex = 0
  ) {
    this.prevClose = round2(prevClose);
    this.limitPct = Math.max(0.01, limitPct);
    this.limitUpPrice = round2(this.prevClose * (1 + this.limitPct));
    this.limitDownPrice = round2(Math.max(0.01, this.prevClose * (1 - this.limitPct)));
    this.rng = rng;
    this.anchorPrice = this.prevClose;

    const startId = initialPatternId ?? this.pickNextPatternId(this.prevClose);
    this.startPattern(startId, this.prevClose, this.limitPct, initialCandleIndex);
  }

  get state(): TechnicalPatternState {
    return this.clonePatternState(this.currentState);
  }

  get definition(): TechnicalPatternDefinition {
    return this.activeDef;
  }

  /**
   * Host Console 1-click switch to any of the 12 standard TA patterns.
   */
  triggerPattern(
    patternId: TechnicalPatternId,
    currentPrice: number,
    limitPct = this.limitPct,
    currentCandleIndex?: number
  ): TechnicalPatternState {
    const def = getTechnicalPattern(patternId);
    if (!def) {
      throw new Error(`Unknown technical pattern: ${String(patternId)}`);
    }
    const nextStartIndex =
      currentCandleIndex !== undefined
        ? currentCandleIndex
        : this.startCandleIndex + Math.floor(this.elapsedTicks / TIMING.CANDLE_TICKS);
    return this.startPattern(def.id, currentPrice, limitPct, nextStartIndex);
  }

  /**
   * Advances the active TA pattern by one 250ms tick and computes the autonomous target return,
   * volatility scaling, authentic candlestick wick biases, and breakout pulse state.
   */
  tick(
    currentPrice: number,
    ticksInActiveCandle: number,
    currentCandleIndex?: number,
    amplitudeScale = 1
  ): PatternTickOutput {
    const safePrice = Math.max(0.01, currentPrice);
    const safeAmpScale = clamp(amplitudeScale, 0.15, 1);
    const subBandScale = Math.sqrt(this.limitPct / 0.1);
    const prevProgress = clamp(this.elapsedTicks / Math.max(1, this.totalTicks), 0, 1);

    this.elapsedTicks += 1;
    const nextProgress = clamp(this.elapsedTicks / Math.max(1, this.totalTicks), 0, 1);

    const prevSample = this.sampleWaypoints(prevProgress);
    const nextSample = this.sampleWaypoints(nextProgress);

    const targetPrev = this.offsetToTargetPrice(prevSample.offsetRatio);
    const targetNext = this.offsetToTargetPrice(nextSample.offsetRatio);
    const scaledTargetNext =
      this.anchorPrice + (targetNext - this.anchorPrice) * safeAmpScale;

    // 1. Feed-forward slope along the textbook TA curve + restoring spring
    //    (sublinear subBandScale keeps ±20% CHINEXT smooth & readable without wild jumps)
    const slopeReturn = clamp(
      ((targetNext - targetPrev) / safePrice) * 1.65,
      -0.004 * subBandScale,
      0.004 * subBandScale
    );
    const changeRatio = (safePrice - this.prevClose) / Math.max(0.01, this.prevClose * this.limitPct);
    const rawPull = ((scaledTargetNext - safePrice) / safePrice) * 0.04;
    // 2. Intra-candle live needle motion so viewers see real wicks stab & snap back at 4Hz
    const { upperWickBias, lowerWickBias, intrabarPulseReturn } = this.computeWickDynamics(
      nextProgress,
      nextSample.offsetRatio,
      ticksInActiveCandle
    );

    // Let crowd flow & catalysts shift the pattern's anchor gradually inside a central ±48% band
    // so genuine Bull/Bear bias and gifts hold their ground without drifting into limit walls!
    // Never shift while price lies cleanly between `anchorPrice` and `targetNext` (e.g. quiet-room
    // `amplitudeScale < 1` damping or mid-wave pullbacks), and skip during intra-candle needle pulses.
    const envLow = Math.min(this.anchorPrice, targetNext);
    const envHigh = Math.max(this.anchorPrice, targetNext);
    const anchorGap =
      safePrice > envHigh ? safePrice - envHigh : safePrice < envLow ? safePrice - envLow : 0;
    const priceGapRatio = anchorGap / Math.max(0.01, this.prevClose * this.limitPct);
    const alignedWithBias =
      this.activeDef.bias === 0 || Math.sign(priceGapRatio) === Math.sign(this.activeDef.bias);
    if (
      intrabarPulseReturn === 0 &&
      anchorGap !== 0 &&
      ((Math.abs(priceGapRatio) > 0.08 && alignedWithBias) ||
        Math.abs(priceGapRatio) > 0.14 ||
        Math.abs(changeRatio) > 0.65)
    ) {
      const anchorShift = anchorGap * 0.032;
      const minAnchor = this.prevClose * (1 - this.limitPct * 0.48);
      const maxAnchor = this.prevClose * (1 + this.limitPct * 0.48);
      this.anchorPrice = round2(clamp(this.anchorPrice + anchorShift, minAnchor, maxAnchor));
    }
    const crowdBreakoutAligned =
      Math.abs(changeRatio) > 0.75 &&
      Math.sign(rawPull) === -Math.sign(changeRatio);
    const pullReturn = clamp(
      crowdBreakoutAligned ? 0 : rawPull,
      -0.00085 * subBandScale,
      0.00085 * subBandScale
    );

    const baseMaxAuto = 0.0062 * subBandScale;
    const maxAuto =
      intrabarPulseReturn !== 0
        ? Math.max(baseMaxAuto, baseMaxAuto + Math.abs(intrabarPulseReturn))
        : baseMaxAuto;
    const autonomousReturn = clamp(
      slopeReturn + pullReturn + intrabarPulseReturn,
      -maxAuto,
      maxAuto
    );

    // 3. Real-price pattern lifecycle evaluation (once per tick while PENDING)
    const levels = this.computePatternLevels();
    if (this.outcome === 'PENDING') {
      this.evaluateOutcome(
        safePrice,
        nextProgress,
        ticksInActiveCandle,
        intrabarPulseReturn,
        levels,
        currentCandleIndex
      );
    }

    // 4. Breakout / confirmation pulse detection + authentic TA volume regime
    const breakoutThreshold = BREAKOUT_PROGRESS_THRESHOLD[this.activeDef.id] ?? 0.78;
    let breakoutTriggered = false;
    if (this.outcome !== 'FAILED' && !this.breakoutEmitted && nextProgress >= breakoutThreshold) {
      this.breakoutEmitted = true;
      this.signalPulseRemaining = SIGNAL_PULSE_TICKS;
      breakoutTriggered = true;
    } else if (this.signalPulseRemaining > 0) {
      this.signalPulseRemaining -= 1;
    }

    const volumeRegime = this.computeVolumeRegime(
      nextProgress,
      nextSample.volatilityScale,
      ticksInActiveCandle,
      breakoutTriggered,
      this.signalPulseRemaining
    );

    const stageLabel =
      this.outcome === 'FAILED' && this.outcomeReason ? this.outcomeReason : nextSample.stageLabel;

    this.currentState = this.buildPatternState(
      nextProgress,
      stageLabel,
      this.breakoutEmitted && this.outcome !== 'FAILED',
      this.signalPulseRemaining > 0 && this.outcome !== 'FAILED',
      levels
    );
    const emittedState = this.clonePatternState(this.currentState);

    // 5. Seamlessly transition to the next complementary act once the pattern completes
    if (this.elapsedTicks >= this.totalTicks) {
      const nextId = this.pickNextPatternId(safePrice);
      const nextStartIndex =
        currentCandleIndex !== undefined
          ? currentCandleIndex
          : this.startCandleIndex + this.activeDef.durationCandles;
      this.startPattern(nextId, safePrice, this.limitPct, nextStartIndex);
    }

    return {
      autonomousReturn,
      volatilityScale: nextSample.volatilityScale,
      volumeRegime,
      upperWickBias,
      lowerWickBias,
      intrabarPulseReturn,
      breakoutTriggered,
      state: emittedState,
    };
  }

  private startPattern(
    patternId: TechnicalPatternId,
    currentPrice: number,
    limitPct: number,
    startCandleIndex: number
  ): TechnicalPatternState {
    const rawDef = getTechnicalPattern(patternId) ?? TECHNICAL_PATTERN_CATALOG[0];
    const def = getHarmonizedPatternDefinition(rawDef);
    this.activeDef = def;
    this.startCandleIndex = Math.max(0, Math.floor(startCandleIndex));
    this.elapsedTicks = 0;
    this.totalTicks = Math.max(TIMING.CANDLE_TICKS * 4, def.durationCandles * TIMING.CANDLE_TICKS);
    this.breakoutEmitted = false;
    this.signalPulseRemaining = 0;
    this.outcome = 'PENDING';
    this.outcomeReason = undefined;
    this.outcomePrice = undefined;
    this.outcomeCandleIndex = undefined;
    this.outcomeProgress = undefined;

    // Anchor smoothly near currentPrice so waypoint[0] begins cleanly without a sudden price jump,
    // while bounding anchor tightly inside ±42% so autonomous curves stay centered and never pin!
    const effBand = this.effectivePatternBand(limitPct);
    const startOffset = (def.waypoints[0]?.offsetLimitRatio ?? 0) * PATTERN_OFFSET_SCALE;
    const rawAnchor = currentPrice / Math.max(0.5, 1 + startOffset * effBand);
    const minAnchor = this.prevClose * (1 - effBand * 0.42);
    const maxAnchor = this.prevClose * (1 + effBand * 0.42);
    this.anchorPrice = round2(clamp(rawAnchor, minAnchor, maxAnchor));

    // Snapshot initial confirmation & expiry reference levels so downward/upward anchor drift
    // during a stalled pattern can never lower the goalpost into a false SUCCESS.
    const initLevels = this.computePatternLevels();
    const initSpan = Math.max(0.2, initLevels.resistancePrice - initLevels.supportPrice);
    if (def.category === 'BULLISH') {
      this.initialConfirmTarget =
        initLevels.necklinePrice !== undefined
          ? initLevels.necklinePrice
          : round2(initLevels.supportPrice + initSpan * 0.62);
      this.initialExpiryRef = initLevels.necklinePrice ?? this.anchorPrice;
    } else if (def.category === 'BEARISH') {
      this.initialConfirmTarget =
        initLevels.necklinePrice !== undefined
          ? initLevels.necklinePrice
          : round2(initLevels.resistancePrice - initSpan * 0.62);
      this.initialExpiryRef = initLevels.necklinePrice ?? this.anchorPrice;
    } else {
      this.initialConfirmTarget = undefined;
      this.initialExpiryRef = this.anchorPrice;
    }

    this.recentPatternIds.push(def.id);
    if (this.recentPatternIds.length > 3) {
      this.recentPatternIds.shift();
    }

    const initialStage = def.waypoints[0]?.stageLabel ?? '能量蓄力';
    this.currentState = this.buildPatternState(0, initialStage, false, false, initLevels);
    return this.clonePatternState(this.currentState);
  }

  private computePatternLevels(): {
    supportPrice: number;
    resistancePrice: number;
    necklinePrice?: number;
  } {
    const def = this.activeDef;
    const effBand = this.effectivePatternBand(this.limitPct);
    const rawSupport =
      this.anchorPrice * (1 + def.supportOffsetRatio * PATTERN_OFFSET_SCALE * effBand);
    const rawResistance =
      this.anchorPrice * (1 + def.resistanceOffsetRatio * PATTERN_OFFSET_SCALE * effBand);

    const supportPrice = round2(clamp(rawSupport, this.limitDownPrice, this.limitUpPrice));
    const resistancePrice = round2(
      clamp(Math.max(rawResistance, supportPrice + 0.1), this.limitDownPrice, this.limitUpPrice)
    );
    const necklinePrice =
      def.necklineOffsetRatio !== undefined
        ? round2(
            clamp(
              this.anchorPrice *
                (1 + def.necklineOffsetRatio * PATTERN_OFFSET_SCALE * effBand),
              this.limitDownPrice,
              this.limitUpPrice
            )
          )
        : undefined;

    return { supportPrice, resistancePrice, necklinePrice };
  }

  /**
   * Evaluates live index price against the active pattern's support/resistance/neckline levels
   * once per tick while `outcome === 'PENDING'`. Genuine crowd order flow, paid gifts, or events
   * can either confirm (`SUCCESS`) or structurally break (`FAILED`) the active TA structure.
   */
  private evaluateOutcome(
    safePrice: number,
    nextProgress: number,
    ticksInActiveCandle: number,
    intrabarPulseReturn: number,
    levels: { supportPrice: number; resistancePrice: number; necklinePrice?: number },
    currentCandleIndex?: number
  ): void {
    if (this.outcome !== 'PENDING') return;

    const def = this.activeDef;
    const { supportPrice, resistancePrice, necklinePrice } = levels;
    const span = Math.max(0.2, resistancePrice - supportPrice);

    let nextOutcome: TechnicalPatternOutcome = 'PENDING';
    let nextReason: string | undefined;

    if (def.category === 'BULLISH') {
      const successMinProgress =
        def.id === 'GOLDEN_NEEDLE' || def.id === 'DEEP_V_REVERSAL' ? 0.42 : 0.52;
      const liveConfirmTarget =
        necklinePrice !== undefined ? necklinePrice : supportPrice + span * 0.62;
      const confirmTarget =
        this.initialConfirmTarget !== undefined
          ? Math.max(liveConfirmTarget, this.initialConfirmTarget)
          : liveConfirmTarget;
      const expiryRef = Math.max(necklinePrice ?? this.anchorPrice, this.initialExpiryRef);
      const isNeedleStab =
        def.id === 'GOLDEN_NEEDLE' && (ticksInActiveCandle < 6 || intrabarPulseReturn !== 0);

      if (
        nextProgress >= successMinProgress &&
        safePrice >= confirmTarget &&
        safePrice > supportPrice + span * 0.25
      ) {
        nextOutcome = 'SUCCESS';
        nextReason = necklinePrice !== undefined ? '冲破中线确认' : '上冲突破确认';
      } else if (
        nextProgress >= 0.24 &&
        !isNeedleStab &&
        safePrice <= supportPrice - span * 0.1
      ) {
        nextOutcome = 'FAILED';
        nextReason = '防线失守打断';
      } else if (nextProgress >= 0.94 && safePrice < expiryRef) {
        nextOutcome = 'FAILED';
        nextReason = '冲峰乏力重来';
      }
    } else if (def.category === 'BEARISH') {
      const successMinProgress = def.id === 'UPPER_SHADOW_REJECT' ? 0.42 : 0.52;
      const liveConfirmTarget =
        necklinePrice !== undefined ? necklinePrice : resistancePrice - span * 0.62;
      const confirmTarget =
        this.initialConfirmTarget !== undefined
          ? Math.min(liveConfirmTarget, this.initialConfirmTarget)
          : liveConfirmTarget;
      const expiryRef = Math.min(necklinePrice ?? this.anchorPrice, this.initialExpiryRef);
      const isNeedleSpike =
        def.id === 'UPPER_SHADOW_REJECT' && (ticksInActiveCandle < 6 || intrabarPulseReturn !== 0);

      if (
        nextProgress >= successMinProgress &&
        safePrice <= confirmTarget &&
        safePrice < resistancePrice - span * 0.25
      ) {
        nextOutcome = 'SUCCESS';
        nextReason = necklinePrice !== undefined ? '压穿中线确认' : '下压突破确认';
      } else if (
        nextProgress >= 0.24 &&
        !isNeedleSpike &&
        safePrice >= resistancePrice + span * 0.1
      ) {
        nextOutcome = 'FAILED';
        nextReason = '顶线冲破反转';
      } else if (nextProgress >= 0.94 && safePrice > expiryRef) {
        nextOutcome = 'FAILED';
        nextReason = '下压受阻重来';
      }
    } else {
      // NEUTRAL: BOX_CONSOLIDATION, SYMMETRICAL_TRIANGLE
      if (nextProgress >= 0.55) {
        if (safePrice >= resistancePrice) {
          nextOutcome = 'SUCCESS';
          nextReason = '上冲破局冲锋';
        } else if (safePrice <= supportPrice) {
          nextOutcome = 'SUCCESS';
          nextReason = '下压破局压制';
        }
      }
      if (nextOutcome === 'PENDING' && nextProgress >= 0.94) {
        nextOutcome = 'FAILED';
        nextReason = '蓄力超时重开';
      }
    }

    if (nextOutcome !== 'PENDING') {
      this.outcome = nextOutcome;
      this.outcomeReason = nextReason;
      this.outcomePrice = round2(safePrice);
      this.outcomeCandleIndex =
        currentCandleIndex !== undefined
          ? Math.max(0, Math.floor(currentCandleIndex))
          : this.startCandleIndex +
            Math.floor(Math.max(0, this.elapsedTicks - 1) / TIMING.CANDLE_TICKS);
      this.outcomeProgress = nextProgress;

      if (nextOutcome === 'FAILED') {
        this.signalPulseRemaining = 0;
        this.elapsedTicks = Math.max(this.elapsedTicks, this.totalTicks - FAILED_LINGER_TICKS);
      }
    }
  }

  private buildPatternState(
    progress: number,
    stageLabel: string,
    pastBreakout: boolean,
    signalJustTriggered: boolean,
    precomputedLevels?: { supportPrice: number; resistancePrice: number; necklinePrice?: number }
  ): TechnicalPatternState {
    const def = this.activeDef;
    const { supportPrice, resistancePrice, necklinePrice } =
      precomputedLevels ?? this.computePatternLevels();

    const keypointProgress =
      this.outcome === 'FAILED' && this.outcomeProgress !== undefined
        ? this.outcomeProgress
        : progress;
    const { geometryLines, keypoints } = this.buildGeometryAndKeypoints(def, keypointProgress);

    return {
      id: def.id,
      name: def.name,
      category: def.category,
      stageLabel,
      taComment: pastBreakout ? def.breakoutHint : def.taSummary,
      supportPrice,
      resistancePrice,
      necklinePrice,
      trendDirection: def.trendDirection,
      progress: round4(progress),
      signalJustTriggered,
      startCandleIndex: this.startCandleIndex,
      durationCandles: def.durationCandles,
      geometryLines,
      keypoints,
      outcome: this.outcome,
      outcomeReason: this.outcomeReason,
      outcomePrice: this.outcomePrice,
      outcomeCandleIndex: this.outcomeCandleIndex,
    };
  }

  private clonePatternState(state: TechnicalPatternState): TechnicalPatternState {
    return {
      ...state,
      geometryLines: state.geometryLines?.map((line) => ({ ...line })),
      keypoints: state.keypoints?.map((kp) => ({ ...kp })),
    };
  }

  /**
   * Sublinear effective TA band (`0.10` on ±10% MAIN, `~0.1414` on ±20% CHINEXT) so ±20%
   * stocks form smooth, readable waves instead of 2x amplified whipsaws.
   */
  private effectivePatternBand(limitPct: number): number {
    const safeLimit = Math.max(0.01, limitPct);
    return Math.min(safeLimit, 0.1 * Math.sqrt(safeLimit / 0.1));
  }

  private priceAtOffset(offsetRatio: number): number {
    const effBand = this.effectivePatternBand(this.limitPct);
    return round2(
      clamp(
        this.anchorPrice * (1 + offsetRatio * PATTERN_OFFSET_SCALE * effBand),
        this.limitDownPrice,
        this.limitUpPrice
      )
    );
  }

  private buildGeometryAndKeypoints(
    def: TechnicalPatternDefinition,
    progress: number
  ): { geometryLines: PatternGeometryLine[]; keypoints: PatternKeypoint[] } {
    const start = this.startCandleIndex;
    const dur = def.durationCandles;
    const idxAt = (p: number) => Math.round(start + p * dur);
    const pAt = (offsetRatio: number) => this.priceAtOffset(offsetRatio);
    const line = (
      p1: number,
      o1: number,
      p2: number,
      o2: number,
      role: PatternGeometryLine['role']
    ): PatternGeometryLine => ({
      x1Index: idxAt(p1),
      y1Price: pAt(o1),
      x2Index: idxAt(p2),
      y2Price: pAt(o2),
      role,
    });
    const kp = (
      p: number,
      o: number,
      label: string,
      kind: PatternKeypoint['kind']
    ): PatternKeypoint => ({
      candleIndex: idxAt(p),
      price: pAt(o),
      label,
      kind,
      reached: progress >= p - 0.015,
    });

    switch (def.id) {
      case 'W_BOTTOM':
        return {
          geometryLines: [
            line(0.22, -0.34, 0.64, -0.3, 'SUPPORT_TREND'),
            line(0.14, 0.02, 0.96, 0.02, 'NECKLINE'),
          ],
          keypoints: [
            kp(0.22, -0.34, '左谷', 'TROUGH'),
            kp(0.64, -0.3, '右谷', 'TROUGH'),
            kp(0.82, 0.14, '突破!', 'BREAKOUT'),
          ],
        };

      case 'M_TOP':
        return {
          geometryLines: [
            line(0.22, 0.34, 0.64, 0.3, 'RESIST_TREND'),
            line(0.14, -0.02, 0.96, -0.02, 'NECKLINE'),
          ],
          keypoints: [
            kp(0.22, 0.34, '左峰', 'PEAK'),
            kp(0.64, 0.3, '右峰', 'PEAK'),
            kp(0.82, -0.14, '反压!', 'BREAKOUT'),
          ],
        };

      case 'HEAD_SHOULDERS_BOTTOM':
        return {
          geometryLines: [
            line(0.18, 0.02, 0.95, 0.04, 'NECKLINE'),
            line(0.18, -0.24, 0.78, -0.2, 'SUPPORT_TREND'),
          ],
          keypoints: [
            kp(0.18, -0.24, '初谷', 'TROUGH'),
            kp(0.5, -0.44, '深谷', 'TROUGH'),
            kp(0.78, -0.2, '三谷', 'TROUGH'),
            kp(0.9, 0.18, '腾飞!', 'BREAKOUT'),
          ],
        };

      case 'HEAD_SHOULDERS_TOP':
        return {
          geometryLines: [
            line(0.18, -0.02, 0.95, -0.04, 'NECKLINE'),
            line(0.18, 0.24, 0.78, 0.2, 'RESIST_TREND'),
          ],
          keypoints: [
            kp(0.18, 0.24, '初峰', 'PEAK'),
            kp(0.5, 0.44, '高峰', 'PEAK'),
            kp(0.78, 0.2, '三峰', 'PEAK'),
            kp(0.9, -0.18, '冰封!', 'BREAKOUT'),
          ],
        };

      case 'ASCENDING_TRIANGLE':
        return {
          geometryLines: [
            line(0.16, 0.16, 0.84, 0.16, 'RESIST_TREND'),
            line(0.0, -0.26, 0.8, 0.06, 'SUPPORT_TREND'),
          ],
          keypoints: [
            kp(0.0, -0.26, '起跳', 'TROUGH'),
            kp(0.4, -0.12, '抬升', 'TROUGH'),
            kp(0.72, 0.0, '聚能', 'TROUGH'),
            kp(0.88, 0.28, '破顶!', 'BREAKOUT'),
          ],
        };

      case 'DESCENDING_CHANNEL':
        return {
          geometryLines: [
            line(0.0, 0.18, 0.95, -0.16, 'CHANNEL_UPPER'),
            line(0.05, -0.04, 1.0, -0.42, 'CHANNEL_LOWER'),
          ],
          keypoints: [
            kp(0.0, 0.18, '高沿', 'PEAK'),
            kp(0.42, 0.06, '受阻', 'PEAK'),
            kp(0.66, -0.24, '速降', 'TROUGH'),
            kp(1.0, -0.42, '防线', 'BREAKOUT'),
          ],
        };

      case 'BOX_CONSOLIDATION':
        return {
          geometryLines: [
            line(0.04, 0.2, 0.96, 0.2, 'CHANNEL_UPPER'),
            line(0.04, -0.2, 0.96, -0.2, 'CHANNEL_LOWER'),
          ],
          keypoints: [
            kp(0.2, 0.2, '顶沿', 'PEAK'),
            kp(0.42, -0.2, '底沿', 'TROUGH'),
            kp(0.92, 0.04, '变招!', 'BREAKOUT'),
          ],
        };

      case 'SYMMETRICAL_TRIANGLE':
        return {
          geometryLines: [
            line(0.0, 0.28, 0.9, 0.03, 'RESIST_TREND'),
            line(0.18, -0.26, 0.9, -0.02, 'SUPPORT_TREND'),
          ],
          keypoints: [
            kp(0.0, 0.28, '前峰', 'PEAK'),
            kp(0.22, -0.26, '前谷', 'TROUGH'),
            kp(0.8, 0.06, '聚焦', 'PEAK'),
            kp(0.96, -0.02, '变招!', 'BREAKOUT'),
          ],
        };

      case 'GOLDEN_NEEDLE':
        return {
          geometryLines: [
            line(0.24, -0.42, 0.72, -0.42, 'SUPPORT_TREND'),
            line(0.32, -0.08, 0.96, -0.08, 'NECKLINE'),
          ],
          keypoints: [
            kp(0.42, -0.42, '突刺!', 'NEEDLE'),
            kp(0.78, 0.14, '反弹!', 'BREAKOUT'),
          ],
        };

      case 'UPPER_SHADOW_REJECT':
        return {
          geometryLines: [
            line(0.24, 0.42, 0.72, 0.42, 'RESIST_TREND'),
            line(0.32, 0.08, 0.96, 0.08, 'NECKLINE'),
          ],
          keypoints: [
            kp(0.42, 0.42, '尖刺!', 'NEEDLE'),
            kp(0.78, -0.14, '压回!', 'BREAKOUT'),
          ],
        };

      case 'BULL_STAIRCASE':
        return {
          geometryLines: [
            line(0.0, -0.12, 0.96, 0.32, 'CHANNEL_LOWER'),
            line(0.18, 0.08, 1.0, 0.48, 'CHANNEL_UPPER'),
          ],
          keypoints: [
            kp(0.36, 0.02, '二阶', 'TROUGH'),
            kp(0.72, 0.18, '稳固', 'TROUGH'),
            kp(0.95, 0.46, '冲刺!', 'BREAKOUT'),
          ],
        };

      case 'DEEP_V_REVERSAL':
        return {
          geometryLines: [
            line(0.04, 0.0, 0.96, 0.0, 'NECKLINE'),
            line(0.44, -0.46, 0.84, 0.2, 'SUPPORT_TREND'),
          ],
          keypoints: [
            kp(0.44, -0.46, '深谷', 'TROUGH'),
            kp(0.82, 0.18, '深V!', 'BREAKOUT'),
          ],
        };
    }
  }

  private offsetToTargetPrice(offsetLimitRatio: number): number {
    // Autonomous TA target uses moderated sublinear band inside ±78% of limitPct so sealing requires real surges!
    const effBand = this.effectivePatternBand(this.limitPct);
    const rawTarget =
      this.anchorPrice * (1 + offsetLimitRatio * PATTERN_OFFSET_SCALE * effBand);
    const softMin = this.prevClose * (1 - this.limitPct * 0.78);
    const softMax = this.prevClose * (1 + this.limitPct * 0.78);
    return clamp(rawTarget, softMin, softMax);
  }

  private sampleWaypoints(progress: number): {
    offsetRatio: number;
    volatilityScale: number;
    stageLabel: string;
  } {
    const wps = this.activeDef.waypoints;
    if (wps.length === 0) {
      return { offsetRatio: 0, volatilityScale: 1, stageLabel: '能量蓄力' };
    }
    if (progress <= wps[0].progress) {
      return {
        offsetRatio: wps[0].offsetLimitRatio,
        volatilityScale: wps[0].volatilityScale,
        stageLabel: wps[0].stageLabel,
      };
    }

    for (let i = 1; i < wps.length; i++) {
      const prev = wps[i - 1];
      const curr = wps[i];
      if (progress <= curr.progress) {
        const span = Math.max(1e-6, curr.progress - prev.progress);
        const rawT = clamp((progress - prev.progress) / span, 0, 1);
        const easedT = smoothBlend(rawT);
        return {
          offsetRatio: prev.offsetLimitRatio + (curr.offsetLimitRatio - prev.offsetLimitRatio) * easedT,
          volatilityScale:
            prev.volatilityScale + (curr.volatilityScale - prev.volatilityScale) * rawT,
          stageLabel: rawT < 0.35 ? prev.stageLabel : curr.stageLabel,
        };
      }
    }

    const last = wps[wps.length - 1];
    return {
      offsetRatio: last.offsetLimitRatio,
      volatilityScale: last.volatilityScale,
      stageLabel: last.stageLabel,
    };
  }

  /**
   * Computes smooth, deterministic textbook price-volume ("量价关系") regime multiplier (`0.22..2.5`)
   * for the current TA pattern stage, cleanly separating low-volume drift/contraction (`0.28..0.58`)
   * from high-energy reversals (`1.45..2.10`) and breakout expansion (`1.85..2.35`).
   */
  private computeVolumeRegime(
    progress: number,
    volatilityScale: number,
    ticksInActiveCandle: number,
    breakoutTriggered: boolean,
    signalPulseRemaining: number
  ): number {
    const profile = PATTERN_VOLUME_PROFILES[this.activeDef.id];
    let baseRegime = 1.0;

    if (profile && profile.length > 0) {
      if (progress <= profile[0].progress) {
        baseRegime = profile[0].volumeRegime;
      } else {
        let matched = false;
        for (let i = 1; i < profile.length; i++) {
          const prev = profile[i - 1];
          const curr = profile[i];
          if (progress <= curr.progress) {
            const span = Math.max(1e-6, curr.progress - prev.progress);
            const t = clamp((progress - prev.progress) / span, 0, 1);
            baseRegime = prev.volumeRegime + (curr.volumeRegime - prev.volumeRegime) * t;
            matched = true;
            break;
          }
        }
        if (!matched) {
          baseRegime = profile[profile.length - 1].volumeRegime;
        }
      }
    }

    let regime = baseRegime;
    const inBreakoutPulse = breakoutTriggered || signalPulseRemaining > 0;
    if (inBreakoutPulse) {
      const pulseFrac = breakoutTriggered
        ? 1
        : clamp(signalPulseRemaining / Math.max(1, SIGNAL_PULSE_TICKS), 0, 1);
      const pulseTarget = 1.89 + 0.4 * pulseFrac;
      regime = Math.max(regime, pulseTarget);
    } else if (volatilityScale >= 1.15) {
      const highVolFloor = clamp(1.5 + (volatilityScale - 1.15) * 1.25, 1.5, 2.04);
      regime = Math.max(regime, highVolFloor);
    }

    // Gentle deterministic intra-candle breathing (±2% smooth arc, zero erratic noise)
    const candlePhase = clamp(ticksInActiveCandle / Math.max(1, TIMING.CANDLE_TICKS), 0, 1);
    const intraCandleMod = 0.98 + 0.04 * Math.sin(candlePhase * Math.PI);
    const modulated = regime * intraCandleMod;

    if (inBreakoutPulse) {
      return round4(clamp(modulated, 1.85, 2.35));
    }
    return round4(clamp(modulated, 0.22, 2.5));
  }

  /**
   * Injects authentic, progressive intra-candle TA candlestick wick physics:
   * - `GOLDEN_NEEDLE`: 6-tick smooth accelerating downward stab (`ticks 0..5`) followed by
   *   6-tick forceful spring-back (`ticks 6..11`) so viewers watch the live candle plunge and
   *   snap back in real time rather than popping a static stick on tick 2
   * - `UPPER_SHADOW_REJECT`: symmetric 6-tick upward spike + 6-tick rapid rejection downward
   * - Support/resistance absorption wicks ramped smoothly across ticks `1..5`
   */
  private computeWickDynamics(
    progress: number,
    offsetRatio: number,
    ticksInActiveCandle: number
  ): { upperWickBias: number; lowerWickBias: number; intrabarPulseReturn: number } {
    const id = this.activeDef.id;
    const subBandScale = Math.sqrt(this.limitPct / 0.1); // 1.0 for ±10%, ~1.414 for ±20%
    const needleBandScale = Math.pow(this.limitPct / 0.1, 0.85); // 1.0 for ±10%, ~1.80 for ±20%
    const tickIndex = clamp(Math.floor(ticksInActiveCandle), 0, TIMING.CANDLE_TICKS - 1);
    let upperWickBias = 0;
    let lowerWickBias = 0;
    let intrabarPulseReturn = 0;

    // Evaluate needle intensity at the candle midpoint so all 12 ticks of a needle bar
    // share one coherent stab/snapback arc (never toggling abruptly mid-candle).
    const candleMidProgress = clamp(
      progress + (5.5 - tickIndex) / Math.max(1, this.totalTicks),
      0,
      1
    );

    // Smooth bell-shaped intra-candle velocity profiles:
    // - Stab (ticks 0..5, sum = 6.00): accelerates cleanly ticks 1..4, eases into the needle tip
    // - Snap-back (ticks 6..11, sum = 6.24): forceful rebound carving a crisp pin-bar shadow
    const stabWeights = [0.68, 1.05, 1.24, 1.24, 1.05, 0.74] as const;
    const snapWeights = [0.78, 1.12, 1.28, 1.24, 1.02, 0.8] as const;

    if (
      (id === 'GOLDEN_NEEDLE' || id === 'UPPER_SHADOW_REJECT') &&
      candleMidProgress >= 0.3 &&
      candleMidProgress <= 0.56
    ) {
      const intensity = 1.18 - Math.abs(candleMidProgress - 0.432) / 0.14;
      const safeIntensity = clamp(intensity, 0.32, 1);
      const stabRamp = tickIndex <= 5 ? (tickIndex + 1) / 6 : 1;
      const tipBias = 0.006 * subBandScale * safeIntensity * stabRamp;
      // Signed direction: -1 stabs down & snaps up (GOLDEN_NEEDLE); +1 spikes up & rejects down (UPPER_SHADOW_REJECT)
      const dir = id === 'GOLDEN_NEEDLE' ? -1 : 1;

      if (tickIndex <= 5) {
        const w = stabWeights[tickIndex] ?? 1;
        intrabarPulseReturn = dir * 0.0076 * needleBandScale * safeIntensity * w;
      } else {
        const w = snapWeights[tickIndex - 6] ?? 1;
        intrabarPulseReturn = -dir * 0.0078 * needleBandScale * safeIntensity * w;
      }

      if (id === 'GOLDEN_NEEDLE') {
        lowerWickBias = tipBias;
      } else {
        upperWickBias = tipBias;
      }
    } else {
      const ambientRamp = clamp(tickIndex / 5, 0, 1);
      // Support-absorption lower wicks near troughs
      if (
        this.activeDef.supportOffsetRatio < 0 &&
        offsetRatio <= this.activeDef.supportOffsetRatio * 0.72
      ) {
        lowerWickBias = 0.0022 * subBandScale * ambientRamp;
      }
      // Resistance-rejection upper wicks near ceilings
      if (
        this.activeDef.resistanceOffsetRatio > 0 &&
        offsetRatio >= this.activeDef.resistanceOffsetRatio * 0.72
      ) {
        upperWickBias = 0.0022 * subBandScale * ambientRamp;
      }
    }

    return { upperWickBias, lowerWickBias, intrabarPulseReturn };
  }

  private pickNextPatternId(currentPrice: number): TechnicalPatternId {
    const changeRatio =
      (currentPrice - this.prevClose) / Math.max(0.01, this.prevClose * this.limitPct);

    let candidates = TECHNICAL_PATTERN_CATALOG.filter(
      (p) => !this.recentPatternIds.includes(p.id)
    );
    if (candidates.length === 0) {
      candidates = [...TECHNICAL_PATTERN_CATALOG];
    }

    let preferred = candidates;
    if (changeRatio > 0.6) {
      // Elevated toward upper half: always rotate to pullback/consolidation so index stays central
      const pullback = candidates.filter((p) => p.category !== 'BULLISH');
      if (pullback.length > 0) preferred = pullback;
    } else if (changeRatio < -0.6) {
      // Depressed toward lower half: always rotate to rebound/consolidation so index stays central
      const rebound = candidates.filter((p) => p.category !== 'BEARISH');
      if (rebound.length > 0) preferred = rebound;
    } else if (changeRatio > 0.35) {
      // Moderately elevated: favor pullbacks/tops while still allowing natural continuation waves
      if (this.rng() < 0.65) {
        const pullback = candidates.filter((p) => p.category !== 'BULLISH');
        if (pullback.length > 0) preferred = pullback;
      }
    } else if (changeRatio < -0.35) {
      // Moderately depressed: favor rebounds/bottoms while still allowing natural continuation waves
      if (this.rng() < 0.65) {
        const rebound = candidates.filter((p) => p.category !== 'BEARISH');
        if (rebound.length > 0) preferred = rebound;
      }
    }

    const idx = Math.floor(this.rng() * preferred.length);
    return (preferred[idx] ?? TECHNICAL_PATTERN_CATALOG[0]).id;
  }
}
