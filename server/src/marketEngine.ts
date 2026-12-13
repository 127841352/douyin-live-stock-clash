import {
  ECONOMY,
  TIMING,
  type ActiveMarketEvent,
  type Candle,
  type GiftEffectRule,
  type GiftTier,
  type GiftVfxStyle,
  type HostPriceNudgeRequest,
  type LimitBoardStatus,
  type MarketEventCategory,
  type MarketEventTemplate,
  type MarketEventVfxStyle,
  type OrderFlowTelemetry,
  type RoundPhase,
  type StockDefinition,
  type TechnicalPatternId,
  type TechnicalPatternState,
} from '@livestock/shared';
import { PatternGenerator } from './patternGenerator.js';

export type GiftTierRule = GiftEffectRule;

export type MarketSignal =
  | { type: 'LIMIT_UP_SEAL'; price: number }
  | { type: 'LIMIT_DOWN_SEAL'; price: number }
  | { type: 'BOARD_BROKEN'; previousState: 'LIMIT_UP' | 'LIMIT_DOWN'; price: number }
  | { type: 'FLOOR_TO_CEILING'; price: number }
  | { type: 'CEILING_TO_FLOOR'; price: number }
  | { type: 'PATTERN_BREAKOUT'; pattern: TechnicalPatternState; price: number };

export interface MarketEngineOptions {
  /** Number of subtle opening candles pre-seeded around prevClose so t=0 chart is immediately rich (default 15). */
  preseedCandles?: number;
  /** Optional deterministic initial TA pattern (used in tests or Host Console presets). */
  initialPatternId?: TechnicalPatternId;
}

interface InternalMarketEvent extends ActiveMarketEvent {
  totalTicks: number;
}

interface ScheduledGiftFlow {
  side: 'BUY' | 'SELL';
  remainingTicks: number;
  totalTicks: number;
  elapsedTicks: number;
  totalFlowPower: number;
  totalDriftPct: number;
  weightSum: number;
}

const PHASE_VOL_MULT: Record<RoundPhase, number> = {
  PRE_OPEN: 0.45,
  MORNING_SESSION: 0.92,
  MIDDAY_EVENT: 0.96,
  CLOSING_BELL: 0.98,
  SETTLEMENT: 0,
};

const PHASE_FLOW_MULT: Record<RoundPhase, number> = {
  PRE_OPEN: 0.45,
  MORNING_SESSION: 1.0,
  MIDDAY_EVENT: 1.05,
  CLOSING_BELL: 1.08,
  SETTLEMENT: 0,
};

const DEFAULT_PRESEED_CANDLES = 15;
/** Exponential per-250ms-tick decay for real sliding order-flow power pool (half-life ~2.6s) */
const FLOW_DECAY_PER_TICK = 0.935;
/** Exact 10-second sliding order count window */
const ORDER_COUNT_WINDOW_MS = 10_000;
const MAX_SCHEDULED_GIFT_FLOWS = 24;

const EMA_FAST_ALPHA = 2 / (5 + 1);
const EMA_SLOW_ALPHA = 2 / (10 + 1);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * Calibrated base directional price-shift floor per gift tier (before `countBoost` & board `bandDriftScale`).
 * Ensures every single paid gift tier delivers a strictly monotonic, unmistakable K-line move
 * (from MICRO ~+0.3% up to LEGENDARY ~+4.5..5.5% on MAIN) while strictly preserving 0/42 anti-instaseal safety.
 */
const GIFT_TIER_BASE_DRIFT_PCT: Record<GiftTier, number> = {
  MICRO: 0.00362,
  SMALL: 0.0074,
  MEDIUM: 0.0148,
  LARGE: 0.021,
  WHALE: 0.0275,
  EPIC: 0.0348,
  LEGENDARY: 0.0435,
};

/**
 * Front-loaded VWAP order-execution curve for paid gift flows:
 * - Delivers immediate strong thrust right at tick 0–3 (~43% of total impulse & volume in first 25% of ticks)
 * - Tapers smoothly across the remaining candles (2.5s..20s) for authentic multi-candle continuation
 */
export function frontLoadedGiftWeight(tickIndex: number, totalTicks: number): number {
  const denom = Math.max(1, totalTicks);
  const u = clamp((tickIndex + 0.5) / denom, 0, 1);
  return 0.25 + 1.55 * Math.exp(-2.65 * u);
}

/**
 * V2 60/40 Dual-Driver Market Engine with 4-Zone Progressive Elastic Anti-Instaseal Damping:
 * - 60% Autonomous Technical-Analysis Pattern Generator (`PatternGenerator`)
 * - 40% Real-Time Bull vs Bear Order Flow (trades + paced gift flows)
 * - 4-zone soft-cap damping prevents crowd-wave & single-gift instaseal while allowing genuine sustained breakouts
 * - Maintains 5-candle EMA (`trendFast`) & 10-candle EMA (`trendSlow`) + real `OrderFlowTelemetry`
 */
export class MarketEngine {
  readonly stock: StockDefinition;
  readonly prevClose: number;
  readonly limitUpPrice: number;
  readonly limitDownPrice: number;

  currentPrice: number;
  intrinsicPrice: number;
  momentum = 0;
  highPrice: number;
  lowPrice: number;
  totalVolume = 0;
  frozenUntil?: number;

  limitStatus: LimitBoardStatus = {
    state: 'NORMAL',
    sealStrength: 0,
    hitLimitUpThisRound: false,
    hitLimitDownThisRound: false,
    isFloorToCeiling: false,
    isCeilingToFloor: false,
  };

  candles: Candle[] = [];
  activeCandle: Candle;

  private readonly patternGenerator: PatternGenerator;
  private activeEventsInternal: InternalMarketEvent[] = [];
  private scheduledGiftFlows: ScheduledGiftFlow[] = [];
  private ticksInActiveCandle = 0;

  // Real-time 10-second sliding order-flow pool (head-index O(1) amortized cursors)
  private windowBuyPower = 0;
  private windowSellPower = 0;
  private windowGiftPower = 0;
  private pendingBuyVolume = 0;
  private pendingSellVolume = 0;
  private buyOrderTimestamps: number[] = [];
  private buyOrderHead = 0;
  private sellOrderTimestamps: number[] = [];
  private sellOrderHead = 0;
  private giftOrderTimestamps: number[] = [];
  private giftOrderHead = 0;
  private manualPatternActive = false;
  private manualPatternStartCandleIndex = -1;

  // Active holder telemetry synced from GameSessionManager
  private activeBuyers = 0;
  private activeSellers = 0;
  private activeBuyScore = 0;
  private activeSellScore = 0;

  // Most recent tick driver contributions (percentage points, e.g. +0.08 means +0.08%)
  private lastAutonomousDeltaPct = 0;
  private lastCrowdDeltaPct = 0;

  private eventSeq = 0;
  private lastNow: number;
  private readonly rng: () => number;

  constructor(
    stock: StockDefinition,
    now = Date.now(),
    rng: () => number = Math.random,
    options: MarketEngineOptions = {}
  ) {
    this.stock = stock;
    this.rng = rng;
    this.lastNow = now;
    this.prevClose = round2(stock.openPrice);
    this.currentPrice = this.prevClose;
    this.intrinsicPrice = this.prevClose;
    this.highPrice = this.prevClose;
    this.lowPrice = this.prevClose;
    this.limitUpPrice = round2(this.prevClose * (1 + stock.limitPct));
    this.limitDownPrice = round2(Math.max(0.01, this.prevClose * (1 - stock.limitPct)));

    const preseedCount = Math.max(
      0,
      Math.min(24, options.preseedCandles ?? DEFAULT_PRESEED_CANDLES)
    );
    if (preseedCount > 0) {
      this.seedOpeningCandles(preseedCount, now);
    }

    this.activeCandle = {
      index: this.candles.length,
      timestamp: now,
      open: this.prevClose,
      high: this.prevClose,
      low: this.prevClose,
      close: this.prevClose,
      volume: 0,
      buyVolume: 0,
      sellVolume: 0,
    };

    this.patternGenerator = new PatternGenerator(
      this.prevClose,
      this.stock.limitPct,
      this.rng,
      options.initialPatternId,
      this.activeCandle.index
    );

    this.recomputeActiveCandleTrends();
  }

  get activeEvents(): ActiveMarketEvent[] {
    return this.activeEventsInternal.map(({ totalTicks: _unused, ...pub }) => ({ ...pub }));
  }

  get patternState(): TechnicalPatternState {
    return this.patternGenerator.state;
  }

  get trendFast(): number | undefined {
    return this.activeCandle.trendFast;
  }

  get trendSlow(): number | undefined {
    return this.activeCandle.trendSlow;
  }

  get changeAmount(): number {
    return round2(this.currentPrice - this.prevClose);
  }

  get changePct(): number {
    if (this.prevClose <= 0) return 0;
    return (this.currentPrice - this.prevClose) / this.prevClose;
  }

  isFrozen(now: number): boolean {
    return this.frozenUntil !== undefined && now < this.frozenUntil;
  }

  /**
   * Host Console 1-click switch to any of the 12 standard TA patterns.
   */
  triggerPattern(patternId: TechnicalPatternId): TechnicalPatternState {
    const state = this.patternGenerator.triggerPattern(
      patternId,
      this.currentPrice,
      this.stock.limitPct,
      this.activeCandle.index
    );
    this.manualPatternActive = true;
    this.manualPatternStartCandleIndex = state.startCandleIndex ?? this.activeCandle.index;
    return state;
  }

  /**
   * Sync real-time active Bull/Bear participant counts & deployed scores from GameSessionManager.
   */
  setActiveHoldersTelemetry(
    activeBuyers: number,
    activeSellers: number,
    activeBuyScore: number,
    activeSellScore: number
  ): void {
    this.activeBuyers = Math.max(0, Math.floor(activeBuyers));
    this.activeSellers = Math.max(0, Math.floor(activeSellers));
    this.activeBuyScore = Math.max(0, round2(activeBuyScore));
    this.activeSellScore = Math.max(0, round2(activeSellScore));
  }

  /**
   * Returns complete real-time OrderFlowTelemetry for Stage HUD & Host Director Console.
   */
  getOrderFlowTelemetry(now = this.lastNow): OrderFlowTelemetry {
    this.pruneOrderTimestamps(now);
    const totalPower = this.windowBuyPower + this.windowSellPower;
    const buyRatioPct =
      totalPower > 0.01 ? Math.round((this.windowBuyPower / totalPower) * 1000) / 10 : 50;
    const sellRatioPct =
      totalPower > 0.01 ? Math.round((100 - buyRatioPct) * 10) / 10 : 50;

    return {
      windowBuyPower: Math.round(this.windowBuyPower),
      windowSellPower: Math.round(this.windowSellPower),
      windowNetPower: Math.round(this.windowBuyPower - this.windowSellPower),
      buyRatioPct,
      sellRatioPct,
      activeBuyers: this.activeBuyers,
      activeSellers: this.activeSellers,
      activeBuyScore: this.activeBuyScore,
      activeSellScore: this.activeSellScore,
      buyOrderCount10s: this.buyOrderTimestamps.length - this.buyOrderHead,
      sellOrderCount10s: this.sellOrderTimestamps.length - this.sellOrderHead,
      autonomousWeight: ECONOMY.AUTONOMOUS_TREND_WEIGHT,
      crowdWeight: ECONOMY.CROWD_FLOW_WEIGHT,
      lastAutonomousDeltaPct: this.lastAutonomousDeltaPct,
      lastCrowdDeltaPct: this.lastCrowdDeltaPct,
    };
  }

  /**
   * Shift internal event & freeze timestamps forward when the host resumes from a pause.
   */
  shiftTime(deltaMs: number): void {
    if (deltaMs <= 0) return;
    this.lastNow += deltaMs;
    if (this.frozenUntil !== undefined) {
      this.frozenUntil += deltaMs;
    }
    for (const ev of this.activeEventsInternal) {
      ev.startedAt += deltaMs;
      ev.endsAt += deltaMs;
    }
    for (let i = this.buyOrderHead; i < this.buyOrderTimestamps.length; i++) {
      this.buyOrderTimestamps[i] += deltaMs;
    }
    for (let i = this.sellOrderHead; i < this.sellOrderTimestamps.length; i++) {
      this.sellOrderTimestamps[i] += deltaMs;
    }
    for (let i = this.giftOrderHead; i < this.giftOrderTimestamps.length; i++) {
      this.giftOrderTimestamps[i] += deltaMs;
    }
  }

  /**
   * Records real Bull ('BUY') or Bear ('SELL') order flow into the sliding 10-second pool.
   */
  recordOrderFlow(
    side: 'BUY' | 'SELL',
    power: number,
    isTradeOrder = true,
    now = this.lastNow
  ): void {
    if (!Number.isFinite(power) || power <= 0) return;
    const safePower = Math.max(0, power);
    this.lastNow = Math.max(this.lastNow, now);

    if (side === 'BUY') {
      this.windowBuyPower += safePower;
      this.pendingBuyVolume += safePower;
      if (isTradeOrder) {
        this.buyOrderTimestamps.push(now);
      }
    } else {
      this.windowSellPower += safePower;
      this.pendingSellVolume += safePower;
      if (isTradeOrder) {
        this.sellOrderTimestamps.push(now);
      }
    }
    this.pruneOrderTimestamps(this.lastNow);
  }

  /**
   * Clears live order-flow accumulators & scheduled gift pulses (e.g. when purging simulator bots
   * with zero remaining active real traders).
   */
  clearOrderFlow(): void {
    this.windowBuyPower = 0;
    this.windowSellPower = 0;
    this.windowGiftPower = 0;
    this.pendingBuyVolume = 0;
    this.pendingSellVolume = 0;
    this.buyOrderTimestamps = [];
    this.buyOrderHead = 0;
    this.sellOrderTimestamps = [];
    this.sellOrderHead = 0;
    this.giftOrderTimestamps = [];
    this.giftOrderHead = 0;
    this.scheduledGiftFlows = [];
    this.lastCrowdDeltaPct = 0;
  }

  /**
   * Computes real-time room activity profile so empty/low-headcount rooms drift with gentle micro-waves
   * instead of surging/crashing wildly on their own, while lively 15+ viewer rooms retain full 1.0x drama.
   */
  private computeActivityProfile(): {
    activeParticipants: number;
    recentOrders: number;
    liveWindowPower: number;
    hasGift: boolean;
    activityIndex: number;
    quietAutoScale: number;
    quietRandomEventScale: number;
  } {
    const activeParticipants = this.activeBuyers + this.activeSellers;
    const recentOrders =
      this.buyOrderTimestamps.length -
      this.buyOrderHead +
      (this.sellOrderTimestamps.length - this.sellOrderHead);
    const liveWindowPower = this.windowBuyPower + this.windowSellPower;
    const hasGift = this.scheduledGiftFlows.length > 0;

    // Exclude gift-injected flow power & gift order counts from autonomous scaling so paid gifts
    // never abruptly amplify opposing autonomous TA counter-trends in an empty room
    const giftOrders = this.giftOrderTimestamps.length - this.giftOrderHead;
    const organicRecentOrders = Math.max(0, recentOrders - giftOrders);
    const organicWindowPower = Math.max(0, liveWindowPower - this.windowGiftPower);
    const organicActivityIndex = clamp(
      (activeParticipants / 12) * 0.55 +
        (organicRecentOrders / 8) * 0.3 +
        (organicWindowPower / 12_000) * 0.15,
      0,
      1
    );

    let activityIndex = clamp(
      (activeParticipants / 12) * 0.55 +
        (recentOrders / 8) * 0.3 +
        (liveWindowPower / 12_000) * 0.15,
      0,
      1
    );
    if (hasGift) {
      activityIndex = Math.max(activityIndex, 0.7);
    }

    const quietAutoScale = 0.32 + 0.68 * organicActivityIndex;
    const quietRandomEventScale = 0.28 + 0.72 * activityIndex;

    return {
      activeParticipants,
      recentOrders,
      liveWindowPower,
      hasGift,
      activityIndex,
      quietAutoScale,
      quietRandomEventScale,
    };
  }

  /**
   * Computes dynamic room-activity flow depth so:
   * - Small 1–5 viewer rooms use lighter effective base depth so real orders visibly move the K-line ("还是看人买卖")
   * - Paid gift-dominated flow blends smoothly to `fullBaseDepth` so all 7 gift tiers stay 100% calibrated
   * - 18..2,000+ active visitor crowds use full `fullBaseDepth` + dynamic scaling to prevent instaseal
   */
  private computeFlowDepth(): {
    fullBaseDepth: number;
    baseDepth: number;
    dynamicFlowDepth: number;
  } {
    const fullBaseDepth = Math.max(4_000, this.stock.liquidityDepth * 1.15);
    const totalActiveScore = this.activeBuyScore + this.activeSellScore;
    const totalWindowPower = this.windowBuyPower + this.windowSellPower;
    const activeParticipants = this.activeBuyers + this.activeSellers;
    const recentOrders =
      this.buyOrderTimestamps.length -
      this.buyOrderHead +
      (this.sellOrderTimestamps.length - this.sellOrderHead);

    const roomHeadcount = Math.max(activeParticipants, recentOrders);
    const rawRoomDepthFactor = clamp(0.24 + (roomHeadcount / 18) * 0.76, 0.24, 1.0);
    const giftShare =
      totalWindowPower > 0.01 ? clamp(this.windowGiftPower / totalWindowPower, 0, 1) : 0;
    const roomDepthFactor = rawRoomDepthFactor + (1 - rawRoomDepthFactor) * giftShare;
    const baseDepth = Math.max(3_200, fullBaseDepth * roomDepthFactor);

    const dynamicFlowDepth = Math.max(
      baseDepth,
      baseDepth + totalActiveScore * 0.14 + totalWindowPower * 1.08 + activeParticipants * 110
    );
    return { fullBaseDepth, baseDepth, dynamicFlowDepth };
  }

  /**
   * Schedules a front-loaded VWAP gift execution over `rule.flowDurationMs` (2.5s–20s), connecting
   * paid gifts rigorously to BOTH real candle volume (`buyVolume`/`sellVolume` + 40% order-flow pool)
   * AND calibrated guaranteed price drift (`totalDriftPct`).
   * - Immediate tick 0–3 thrust (~43% of impulse/volume in the first 25% of ticks) so viewers NEVER
   *   experience "刷了礼物没有变化", followed by smooth multi-candle continuation.
   * - Strictly bounded by anti-instaseal caps so even a 嘉年华 MAX at +5% NEVER instaseals!
   * - Scales `totalFlowPower` dynamically with live room depth (`min(24, dynamicFlowDepth / baseDepth)`)
   *   so paid gifts stay clearly felt in 500–2,000 visitor crowds without instasealing in 10-viewer rooms.
   */
  scheduleGiftFlow(
    side: 'BUY' | 'SELL',
    rule: GiftEffectRule,
    count = 1,
    now = this.lastNow
  ): void {
    const safeCount = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
    const durationMs = clamp(rule.flowDurationMs, 2_500, 20_000);
    const totalTicks = Math.max(1, Math.round(durationMs / TIMING.TICK_MS));

    // Sublinear combo scaling + dynamic room-depth scaling anchored to fullBaseDepth (never instaseals in empty rooms!)
    const { fullBaseDepth, dynamicFlowDepth } = this.computeFlowDepth();
    const depthScale = Math.min(24, Math.max(1, dynamicFlowDepth / fullBaseDepth));
    const countBoost = 1 + Math.min(0.45, Math.log2(safeCount) * 0.16);

    // True-scale monotonic gift turnover volume matched to live 均量线 & 放量上涨 diagnostics
    const giftCandleVolBase = Math.round(
      1_250 * Math.pow(Math.max(1, rule.orderMultiplier), 0.76)
    );
    const totalFlowPower = Math.round(giftCandleVolBase * countBoost * depthScale);

    // Calibrated guaranteed directional shift scaled sublinearly by board limit band (0.85x MAIN, ~1.05x CHINEXT)
    const subBandScale = Math.sqrt(this.stock.limitPct / 0.1);
    const bandDriftScale = clamp(0.85 + (subBandScale - 1) * 0.48, 0.85, 1.15);
    const tierBaseDrift = Math.max(
      rule.maxPriceShiftPct * 0.88,
      GIFT_TIER_BASE_DRIFT_PCT[rule.tier] ?? 0.0023
    );
    const totalDriftPct = Math.min(0.044, tierBaseDrift * countBoost) * bandDriftScale;

    let weightSum = 0;
    for (let i = 0; i < totalTicks; i++) {
      weightSum += frontLoadedGiftWeight(i, totalTicks);
    }

    this.scheduledGiftFlows.push({
      side,
      remainingTicks: totalTicks,
      totalTicks,
      elapsedTicks: 0,
      totalFlowPower,
      totalDriftPct,
      weightSum: Math.max(1e-6, weightSum),
    });

    if (this.scheduledGiftFlows.length > MAX_SCHEDULED_GIFT_FLOWS) {
      this.scheduledGiftFlows.shift();
    }

    // Count the gift action in the 10s order telemetry
    this.lastNow = Math.max(this.lastNow, now);
    this.giftOrderTimestamps.push(now);
    if (side === 'BUY') {
      this.buyOrderTimestamps.push(now);
    } else {
      this.sellOrderTimestamps.push(now);
    }
    this.pruneOrderTimestamps(this.lastNow);
  }

  addEvent(
    template: MarketEventTemplate,
    now = Date.now(),
    triggeredBy?: string,
    vfxStyle?: GiftVfxStyle | MarketEventVfxStyle,
    extra?: {
      category?: MarketEventCategory;
      isRandom?: boolean;
      candleIndex?: number;
    }
  ): ActiveMarketEvent {
    const safeNow = Number.isFinite(now) ? now : this.lastNow;
    const safeDurationSec = Number.isFinite(template.durationSec)
      ? clamp(template.durationSec, 1, 120)
      : 15;
    const durationMs = Math.max(1000, Math.round(safeDurationSec * 1000));
    const totalTicks = Math.max(1, Math.round(durationMs / TIMING.TICK_MS));
    this.eventSeq += 1;

    // Conservative anti-instaseal event drift & volatility clamps with NaN/Infinity guards
    const safeDrift = Number.isFinite(template.driftPct)
      ? clamp(template.driftPct, -0.032, 0.032)
      : 0;
    const safeVolatilityMult = Number.isFinite(template.volatilityMult)
      ? clamp(template.volatilityMult, 0.5, 1.85)
      : 1.0;
    const safeCandleIndex =
      typeof extra?.candleIndex === 'number' && Number.isFinite(extra.candleIndex)
        ? Math.max(0, Math.floor(extra.candleIndex))
        : this.activeCandle.index;

    const internal: InternalMarketEvent = {
      id: `evt_${safeNow}_${this.eventSeq}`,
      templateId: template.id,
      kind: template.kind,
      title: template.title,
      headline: template.headline,
      driftPct: safeDrift,
      volatilityMult: safeVolatilityMult,
      startedAt: safeNow,
      endsAt: safeNow + durationMs,
      severity: template.severity,
      triggeredBy,
      vfxStyle,
      category: extra?.category,
      isRandom: extra?.isRandom,
      candleIndex: safeCandleIndex,
      totalTicks,
    };

    this.activeEventsInternal.push(internal);
    if (this.activeEventsInternal.length > 6) {
      this.activeEventsInternal.shift();
    }

    if (safeDrift !== 0) {
      const baseIntrinsic = Number.isFinite(this.intrinsicPrice)
        ? this.intrinsicPrice
        : this.prevClose;
      const intrinsicScale = extra?.isRandom === true ? this.computeActivityProfile().quietRandomEventScale : 1;
      const nextIntrinsic = round2(baseIntrinsic * (1 + safeDrift * 0.5 * intrinsicScale));
      this.intrinsicPrice = Number.isFinite(nextIntrinsic)
        ? clamp(nextIntrinsic, this.limitDownPrice, this.limitUpPrice)
        : this.prevClose;
    }

    if (
      typeof template.freezeMarketSec === 'number' &&
      Number.isFinite(template.freezeMarketSec) &&
      template.freezeMarketSec > 0
    ) {
      const safeFreezeSec = clamp(template.freezeMarketSec, 0, 120);
      const targetFreeze = safeNow + safeFreezeSec * 1000;
      this.frozenUntil =
        this.frozenUntil !== undefined ? Math.max(this.frozenUntil, targetFreeze) : targetFreeze;
    }

    const { totalTicks: _unused, ...pub } = internal;
    return pub;
  }

  nudgePrice(req: HostPriceNudgeRequest, now = Date.now()): MarketSignal[] {
    const signals: MarketSignal[] = [];
    this.lastNow = Math.max(this.lastNow, now);

    if (req.preset === 'SEAL_LIMIT_UP') {
      this.currentPrice = this.limitUpPrice;
      this.intrinsicPrice = this.limitUpPrice;
      this.momentum = 0.004;
      this.enterLimitUp(signals, 85);
    } else if (req.preset === 'SEAL_LIMIT_DOWN') {
      this.currentPrice = this.limitDownPrice;
      this.intrinsicPrice = this.limitDownPrice;
      this.momentum = -0.004;
      this.enterLimitDown(signals, 85);
    } else if (req.preset === 'BREAK_BOARD') {
      if (this.limitStatus.state === 'NORMAL') {
        return signals;
      }
      if (this.limitStatus.state === 'LIMIT_UP') {
        this.limitStatus.state = 'NORMAL';
        this.limitStatus.sealStrength = 0;
        this.currentPrice = round2(Math.max(this.limitDownPrice, this.limitUpPrice * 0.982));
        this.intrinsicPrice = this.currentPrice;
        this.momentum = -0.003;
        signals.push({
          type: 'BOARD_BROKEN',
          previousState: 'LIMIT_UP',
          price: this.currentPrice,
        });
      } else if (this.limitStatus.state === 'LIMIT_DOWN') {
        this.limitStatus.state = 'NORMAL';
        this.limitStatus.sealStrength = 0;
        this.currentPrice = round2(Math.min(this.limitUpPrice, this.limitDownPrice * 1.018));
        this.intrinsicPrice = this.currentPrice;
        this.momentum = 0.003;
        signals.push({
          type: 'BOARD_BROKEN',
          previousState: 'LIMIT_DOWN',
          price: this.currentPrice,
        });
      }
    } else if (typeof req.deltaPct === 'number' && Number.isFinite(req.deltaPct) && req.deltaPct !== 0) {
      const delta = clamp(req.deltaPct, -0.25, 0.25);

      if (this.limitStatus.state === 'LIMIT_UP' && delta < 0) {
        this.limitStatus.state = 'NORMAL';
        this.limitStatus.sealStrength = 0;
        signals.push({
          type: 'BOARD_BROKEN',
          previousState: 'LIMIT_UP',
          price: this.currentPrice,
        });
      } else if (this.limitStatus.state === 'LIMIT_DOWN' && delta > 0) {
        this.limitStatus.state = 'NORMAL';
        this.limitStatus.sealStrength = 0;
        signals.push({
          type: 'BOARD_BROKEN',
          previousState: 'LIMIT_DOWN',
          price: this.currentPrice,
        });
      }

      const rawNext = round2(this.currentPrice * (1 + delta));
      if (rawNext >= this.limitUpPrice) {
        this.currentPrice = this.limitUpPrice;
        this.intrinsicPrice = this.limitUpPrice;
        this.enterLimitUp(signals, 70);
      } else if (rawNext <= this.limitDownPrice) {
        this.currentPrice = this.limitDownPrice;
        this.intrinsicPrice = this.limitDownPrice;
        this.enterLimitDown(signals, 70);
      } else {
        this.currentPrice = Math.max(0.01, rawNext);
        this.intrinsicPrice = clamp(
          round2(this.intrinsicPrice * (1 + delta * 0.7)),
          this.limitDownPrice,
          this.limitUpPrice
        );
        this.momentum = clamp(this.momentum + delta * 0.15, -0.008, 0.008);
      }
    }

    this.highPrice = Math.max(this.highPrice, this.currentPrice);
    this.lowPrice = Math.min(this.lowPrice, this.currentPrice);
    this.activeCandle.high = Math.max(this.activeCandle.high, this.currentPrice);
    this.activeCandle.low = Math.min(this.activeCandle.low, this.currentPrice);
    this.activeCandle.close = this.currentPrice;
    this.recomputeActiveCandleTrends();

    if (this.frozenUntil !== undefined && now < this.frozenUntil) {
      this.frozenUntil = undefined;
    }

    return signals;
  }

  /**
   * Advances the 60/40 market simulation by one 250ms tick.
   */
  tick(now: number, phase: RoundPhase): MarketSignal[] {
    const signals: MarketSignal[] = [];
    const safeNow = Number.isFinite(now) ? now : this.lastNow;
    this.lastNow = Math.max(this.lastNow, safeNow);

    // Pre-tick finite state invariant recovery
    if (!Number.isFinite(this.currentPrice) || this.currentPrice <= 0) {
      this.currentPrice = this.prevClose;
    }
    if (!Number.isFinite(this.intrinsicPrice) || this.intrinsicPrice <= 0) {
      this.intrinsicPrice = this.currentPrice;
    }
    if (!Number.isFinite(this.momentum)) {
      this.momentum = 0;
    }
    if (!Number.isFinite(this.windowBuyPower) || this.windowBuyPower < 0) {
      this.windowBuyPower = 0;
    }
    if (!Number.isFinite(this.windowSellPower) || this.windowSellPower < 0) {
      this.windowSellPower = 0;
    }
    if (!Number.isFinite(this.windowGiftPower) || this.windowGiftPower < 0) {
      this.windowGiftPower = 0;
    }

    // Prune expired events & 10s order timestamps
    this.activeEventsInternal = this.activeEventsInternal.filter((ev) => ev.endsAt > safeNow);
    this.pruneOrderTimestamps(safeNow);

    if (this.frozenUntil !== undefined) {
      if (safeNow < this.frozenUntil) {
        this.pendingBuyVolume = 0;
        this.pendingSellVolume = 0;
        this.lastAutonomousDeltaPct = 0;
        this.lastCrowdDeltaPct = 0;
        return signals;
      }
      this.frozenUntil = undefined;
    }

    if (phase === 'SETTLEMENT') {
      this.pendingBuyVolume = 0;
      this.pendingSellVolume = 0;
      this.lastAutonomousDeltaPct = 0;
      this.lastCrowdDeltaPct = 0;
      return signals;
    }

    const phaseVolMult = PHASE_VOL_MULT[phase] ?? 1;
    const phaseFlowMult = PHASE_FLOW_MULT[phase] ?? 1;

    // 1. Release front-loaded VWAP gift flows (immediate thrust + smooth multi-candle tail — NEVER instaseals!)
    let giftDrift = 0;
    if (this.scheduledGiftFlows.length > 0) {
      const remaining: ScheduledGiftFlow[] = [];
      for (const gf of this.scheduledGiftFlows) {
        const w = frontLoadedGiftWeight(gf.elapsedTicks, gf.totalTicks) / gf.weightSum;
        const tickPower = gf.totalFlowPower * w;
        const tickDrift = gf.totalDriftPct * w;

        if (gf.side === 'BUY') {
          this.windowBuyPower += tickPower;
          this.pendingBuyVolume += tickPower;
          giftDrift += tickDrift;
        } else {
          this.windowSellPower += tickPower;
          this.pendingSellVolume += tickPower;
          giftDrift -= tickDrift;
        }
        this.windowGiftPower += tickPower;

        gf.elapsedTicks += 1;
        gf.remainingTicks -= 1;
        if (gf.remainingTicks > 0) {
          remaining.push(gf);
        }
      }
      this.scheduledGiftFlows = remaining;
    }

    const activity = this.computeActivityProfile();
    const effectiveAutoScale = this.manualPatternActive ? 1 : activity.quietAutoScale;

    // 2. 60% Driver — Autonomous TA Pattern Generator (gently moderated in quiet/empty rooms; 1.0x in lively rooms & manual host patterns)
    const patternTick = this.patternGenerator.tick(
      this.currentPrice,
      this.ticksInActiveCandle,
      this.activeCandle.index,
      effectiveAutoScale
    );
    if (
      this.manualPatternActive &&
      (this.patternGenerator.state.startCandleIndex ?? -1) !== this.manualPatternStartCandleIndex
    ) {
      this.manualPatternActive = false;
      this.manualPatternStartCandleIndex = -1;
    }
    const rawAutonomousReturn = patternTick.autonomousReturn * phaseVolMult;
    const autonomousReturn = rawAutonomousReturn * effectiveAutoScale;

    if (patternTick.breakoutTriggered) {
      signals.push({
        type: 'PATTERN_BREAKOUT',
        pattern: patternTick.state,
        price: this.currentPrice,
      });
    }

    // 3. 40% Driver — Real-Time Bull vs Bear Sliding Order Flow (responsive in 1–5 viewer rooms, anti-instaseal for 100..2,000+ viewers)
    const netPower = this.windowBuyPower - this.windowSellPower;
    const { dynamicFlowDepth } = this.computeFlowDepth();
    const subBandScale = Math.sqrt(this.stock.limitPct / 0.1);
    const crowdMaxTick = ECONOMY.MAX_ORDER_TICK_IMPACT * 1.18 * subBandScale;
    const crowdReturn = Math.tanh(netPower / dynamicFlowDepth) * crowdMaxTick * phaseFlowMult;

    // 4. Active market catalyst events (random events dampen gently in quiet rooms; manual Host events ALWAYS stay 1.0x!)
    let eventDrift = 0;
    let eventVolMult = 1;
    for (const ev of this.activeEventsInternal) {
      const durationMs = Math.max(1, ev.endsAt - ev.startedAt);
      const progress = clamp((safeNow - ev.startedAt) / durationMs, 0, 1);
      const weight = 1.4 - 0.8 * progress;
      const safeEvDrift = Number.isFinite(ev.driftPct) ? ev.driftPct : 0;
      const safeEvTicks = Number.isFinite(ev.totalTicks) && ev.totalTicks > 0 ? ev.totalTicks : 1;
      const evScale = ev.isRandom === true ? activity.quietRandomEventScale : 1;
      eventDrift += (safeEvDrift / safeEvTicks) * weight * 0.78 * evScale;
      if (Number.isFinite(ev.volatilityMult)) {
        const effEvVol =
          ev.isRandom === true
            ? 1 + (ev.volatilityMult - 1) * activity.quietRandomEventScale
            : ev.volatilityMult;
        if (effEvVol > eventVolMult) {
          eventVolMult = effEvVol;
        }
      }
    }
    eventVolMult = clamp(eventVolMult, 0.5, 1.85);

    // 5. Microstructure bounded Gaussian-like noise (zero when deterministic RNG () => 0.5 is used)
    const normalApprox = (this.rng() + this.rng() + this.rng() - 1.5) * 2;
    const tinyNoise =
      normalApprox *
      0.00022 *
      this.stock.baseVolatility *
      patternTick.volatilityScale *
      phaseVolMult *
      eventVolMult *
      effectiveAutoScale;

    // 6. 60/40 Dual-Driver Blend with Counter-Trend Liquidity Absorption during active gift execution
    const rawWeightedAuto = Number.isFinite(autonomousReturn)
      ? ECONOMY.AUTONOMOUS_TREND_WEIGHT * autonomousReturn
      : 0;
    const counterAbsorb =
      giftDrift !== 0 &&
      rawWeightedAuto !== 0 &&
      Math.sign(rawWeightedAuto) !== Math.sign(giftDrift)
        ? clamp(1 - Math.abs(giftDrift) * 1100, 0.2, 1.0)
        : 1.0;
    const weightedAuto = rawWeightedAuto * counterAbsorb;
    const weightedCrowd = Number.isFinite(crowdReturn)
      ? ECONOMY.CROWD_FLOW_WEIGHT * crowdReturn
      : 0;
    this.lastAutonomousDeltaPct = round4(weightedAuto * 100);
    this.lastCrowdDeltaPct = round4(weightedCrowd * 100);

    const rawReturnCandidate = weightedAuto + weightedCrowd + eventDrift + giftDrift + tinyNoise;
    const rawReturn = Number.isFinite(rawReturnCandidate) ? rawReturnCandidate : 0;

    // 7. 4-Zone Progressive Elastic Soft-Cap Damping (Anti-Instaseal & Moderate Swings!)
    let deltaR = rawReturn;
    if (this.limitStatus.state === 'NORMAL' && this.stock.limitPct > 0) {
      const changeRatio = this.changePct / this.stock.limitPct; // -1..+1
      const absRatio = Math.abs(changeRatio);
      const pushingCap =
        changeRatio !== 0 && rawReturn !== 0 && Math.sign(rawReturn) === Math.sign(changeRatio);

      if (absRatio >= 0.88) {
        // Zone 4 (88%..100%): heavy ceiling/floor cushion -> only extraordinary sustained waves seal
        if (pushingCap) {
          deltaR = rawReturn * 0.27;
        }
        const excess = clamp((absRatio - 0.88) / 0.12, 0, 1);
        deltaR -= Math.sign(changeRatio) * 0.00004 * subBandScale * excess;
      } else if (absRatio > 0.7) {
        // Zone 3 (70%..88%): strong elastic resistance + profit-taking pullback
        if (pushingCap) {
          deltaR = rawReturn * 0.37;
        }
        const excess = clamp((absRatio - 0.7) / 0.18, 0, 1);
        deltaR -= Math.sign(changeRatio) * 0.000038 * subBandScale * excess;
      } else if (absRatio > 0.45) {
        // Zone 2 (45%..70%): earlier-onset progressive cushion + gentle natural profit-taking
        if (pushingCap) {
          deltaR = rawReturn * 0.58;
        }
        const excess = clamp((absRatio - 0.45) / 0.25, 0, 1);
        deltaR -= Math.sign(changeRatio) * 0.000028 * subBandScale * excess;
      }
      // Zone 1 (|changeRatio| <= 0.45): 1.0x smooth free movement
    }

    const maxTickDelta =
      patternTick.intrabarPulseReturn !== 0 ? 0.0068 * subBandScale : 0.0055;
    deltaR = Number.isFinite(deltaR) ? clamp(deltaR, -maxTickDelta, maxTickDelta) : 0;
    this.momentum = clamp(this.momentum * 0.82 + deltaR * 0.25, -0.008, 0.008);

    // 8. Ceiling / Floor sealing & board-break state machine
    if (this.limitStatus.state === 'LIMIT_UP') {
      const sealPush = (weightedCrowd + eventDrift + giftDrift) * 1400;
      const naturalDecay = 0.9;
      const nextSeal = clamp(this.limitStatus.sealStrength + sealPush - naturalDecay, 0, 100);
      this.limitStatus.sealStrength = Math.round(nextSeal * 10) / 10;

      if (this.limitStatus.sealStrength <= 0) {
        this.limitStatus.state = 'NORMAL';
        this.limitStatus.sealStrength = 0;
        this.currentPrice = round2(Math.max(this.limitDownPrice, this.limitUpPrice * 0.985));
        this.momentum = -0.003;
        signals.push({
          type: 'BOARD_BROKEN',
          previousState: 'LIMIT_UP',
          price: this.currentPrice,
        });
      } else {
        this.currentPrice = this.limitUpPrice;
      }
    } else if (this.limitStatus.state === 'LIMIT_DOWN') {
      const sealPush = -(weightedCrowd + eventDrift + giftDrift) * 1400;
      const naturalDecay = 0.9;
      const nextSeal = clamp(this.limitStatus.sealStrength + sealPush - naturalDecay, 0, 100);
      this.limitStatus.sealStrength = Math.round(nextSeal * 10) / 10;

      if (this.limitStatus.sealStrength <= 0) {
        this.limitStatus.state = 'NORMAL';
        this.limitStatus.sealStrength = 0;
        this.currentPrice = round2(Math.min(this.limitUpPrice, this.limitDownPrice * 1.015));
        this.momentum = 0.003;
        signals.push({
          type: 'BOARD_BROKEN',
          previousState: 'LIMIT_DOWN',
          price: this.currentPrice,
        });
      } else {
        this.currentPrice = this.limitDownPrice;
      }
    } else {
      const nextPrice = round2(this.currentPrice * (1 + deltaR));
      if (!Number.isFinite(nextPrice) || nextPrice <= 0) {
        this.currentPrice = this.prevClose;
      } else if (nextPrice >= this.limitUpPrice) {
        this.currentPrice = this.limitUpPrice;
        this.enterLimitUp(signals, 56);
      } else if (nextPrice <= this.limitDownPrice) {
        this.currentPrice = this.limitDownPrice;
        this.enterLimitDown(signals, 56);
      } else {
        this.currentPrice = Math.max(0.01, nextPrice);
      }
    }

    // Enforce finite currentPrice & intrinsicPrice invariants
    if (!Number.isFinite(this.currentPrice) || this.currentPrice <= 0) {
      this.currentPrice = this.prevClose;
    } else {
      this.currentPrice = clamp(this.currentPrice, this.limitDownPrice, this.limitUpPrice);
    }

    const nextIntrinsic = round2(
      this.intrinsicPrice + (this.currentPrice - this.intrinsicPrice) * 0.008
    );
    this.intrinsicPrice = Number.isFinite(nextIntrinsic)
      ? clamp(nextIntrinsic, this.limitDownPrice, this.limitUpPrice)
      : this.currentPrice;

    // 9. Update active candle OHLC + authentic TA wick biases + volume
    let candleHigh = Math.max(this.activeCandle.high, this.currentPrice);
    let candleLow = Math.min(this.activeCandle.low, this.currentPrice);

    // Smooth progressive wick polishing across ticks 1..6 (never teleporting on tick 2)
    const wickScale =
      patternTick.intrabarPulseReturn !== 0
        ? effectiveAutoScale
        : Math.sqrt(effectiveAutoScale);
    if (
      this.limitStatus.state === 'NORMAL' &&
      this.ticksInActiveCandle >= 1 &&
      this.ticksInActiveCandle <= 6
    ) {
      if (patternTick.lowerWickBias > 0) {
        const bodyLow = Math.min(this.activeCandle.open, this.currentPrice);
        const sweptLow = round2(
          clamp(bodyLow * (1 - patternTick.lowerWickBias * wickScale), this.limitDownPrice, bodyLow)
        );
        candleLow = Math.min(candleLow, sweptLow);
      }
      if (patternTick.upperWickBias > 0) {
        const bodyHigh = Math.max(this.activeCandle.open, this.currentPrice);
        const pokedHigh = round2(
          clamp(
            bodyHigh * (1 + patternTick.upperWickBias * wickScale),
            bodyHigh,
            this.limitUpPrice
          )
        );
        candleHigh = Math.max(candleHigh, pokedHigh);
      }
    }

    this.activeCandle.high = candleHigh;
    this.activeCandle.low = candleLow;
    this.activeCandle.close = this.currentPrice;
    this.highPrice = Math.max(this.highPrice, candleHigh);
    this.lowPrice = Math.min(this.lowPrice, candleLow);

    // Rigorous real-time two-sided system autonomous turnover + player/bot order & gift flow accounting
    const baseTickVol = (this.stock.liquidityDepth * 0.16) / TIMING.CANDLE_TICKS;
    const safeAutoReturn = Number.isFinite(rawAutonomousReturn) ? rawAutonomousReturn : 0;
    const safeVolRegime = Number.isFinite(patternTick.volumeRegime)
      ? clamp(patternTick.volumeRegime, 0.22, 2.5)
      : 1.0;
    const displacementFactor = 0.72 + Math.min(1.4, Math.abs(safeAutoReturn) * 140);
    const eventVolFactor = Math.min(1.8, Math.max(0.7, eventVolMult));
    const phaseScale = phase === 'PRE_OPEN' ? 0.55 : 1.0;
    const systemTickVol =
      baseTickVol * safeVolRegime * displacementFactor * eventVolFactor * phaseScale;

    const dirDriver = weightedAuto + eventDrift;
    const sysBuyShare =
      dirDriver >= 0
        ? clamp(0.53 + Math.abs(dirDriver) * 140, 0.53, 0.84)
        : clamp(0.47 - Math.abs(dirDriver) * 140, 0.16, 0.47);
    const sysBuyVol = systemTickVol * sysBuyShare;
    const sysSellVol = systemTickVol - sysBuyVol;

    const buyVol = Math.round(sysBuyVol + this.pendingBuyVolume);
    const sellVol = Math.round(sysSellVol + this.pendingSellVolume);

    this.activeCandle.buyVolume += buyVol;
    this.activeCandle.sellVolume += sellVol;
    this.activeCandle.volume = this.activeCandle.buyVolume + this.activeCandle.sellVolume;
    this.totalVolume += buyVol + sellVol;

    this.pendingBuyVolume = 0;
    this.pendingSellVolume = 0;

    // Exponentially decay sliding order-flow power pool after applying this tick
    this.windowBuyPower *= FLOW_DECAY_PER_TICK;
    this.windowSellPower *= FLOW_DECAY_PER_TICK;
    this.windowGiftPower *= FLOW_DECAY_PER_TICK;
    if (this.windowBuyPower < 0.5) this.windowBuyPower = 0;
    if (this.windowSellPower < 0.5) this.windowSellPower = 0;
    if (this.windowGiftPower < 0.5) this.windowGiftPower = 0;

    this.recomputeActiveCandleTrends();

    // 10. Close 3-second candlestick bar every 12 ticks
    this.ticksInActiveCandle += 1;
    if (this.ticksInActiveCandle >= TIMING.CANDLE_TICKS) {
      this.candles.push({ ...this.activeCandle });
      if (this.candles.length > TIMING.MAX_CANDLES_VISIBLE) {
        this.candles.shift();
      }
      this.ticksInActiveCandle = 0;
      this.activeCandle = {
        index: this.activeCandle.index + 1,
        timestamp: safeNow,
        open: this.currentPrice,
        high: this.currentPrice,
        low: this.currentPrice,
        close: this.currentPrice,
        volume: 0,
        buyVolume: 0,
        sellVolume: 0,
      };
      this.recomputeActiveCandleTrends();
    }

    return signals;
  }

  /**
   * Generates vibrant opening candles around `prevClose` (22–32% of limitPct wave excursion)
   * with natural swing highs/lows, varied bodies/wicks, realistic bidirectional order flow,
   * and smooth handoff into `prevClose`, populating `trendFast` & `trendSlow` right at t=0.
   */
  private seedOpeningCandles(count: number, now: number): void {
    const candleMs = TIMING.CANDLE_TICKS * TIMING.TICK_MS;
    const waveSign = this.rng() < 0.5 ? -1 : 1;
    const volFactor = 0.95 + 0.07 * clamp(this.stock.baseVolatility / 1.6, 0.5, 1);
    const waveAmpPct = this.stock.limitPct * 0.24 * volFactor;
    const hardExcursionPct = this.stock.limitPct * 0.31;
    const minPrePrice = Math.max(this.limitDownPrice, round2(this.prevClose * (1 - hardExcursionPct)));
    const maxPrePrice = Math.min(this.limitUpPrice, round2(this.prevClose * (1 + hardExcursionPct)));

    let prev = round2(
      clamp(
        this.prevClose * (1 + (this.rng() - 0.5) * waveAmpPct * 0.35),
        minPrePrice,
        maxPrePrice
      )
    );
    let emaFast: number | undefined;
    let emaSlow: number | undefined;

    for (let i = 0; i < count; i++) {
      const isLast = i === count - 1;
      const u = i / Math.max(1, count - 1);
      const open = prev;

      // Natural two-swing wave (crest + trough) converging smoothly back to prevClose on the last bar
      const primaryWave = waveSign * Math.sin(u * Math.PI * 2) * (1 - 0.14 * u);
      const secondaryRipple = waveSign * Math.sin(u * Math.PI * 4.5) * 0.16 * (1 - u);
      const fadeEnd = isLast ? 0 : i === count - 2 ? 0.35 : 1;
      const jitter = (this.rng() - 0.5) * waveAmpPct * 0.34 * fadeEnd;

      const targetClose = isLast
        ? this.prevClose
        : clamp(
            round2(this.prevClose * (1 + (primaryWave + secondaryRipple) * waveAmpPct + jitter)),
            round2(this.prevClose * (1 - waveAmpPct * 1.08)),
            round2(this.prevClose * (1 + waveAmpPct * 1.08))
          );

      const upperWick = Math.max(
        0.02,
        this.prevClose * waveAmpPct * (0.09 + this.rng() * 0.18)
      );
      const lowerWick = Math.max(
        0.02,
        this.prevClose * waveAmpPct * (0.09 + this.rng() * 0.18)
      );
      const high = clamp(
        round2(Math.max(open, targetClose) + upperWick),
        minPrePrice,
        maxPrePrice
      );
      const low = clamp(
        round2(Math.min(open, targetClose) - lowerWick),
        minPrePrice,
        maxPrePrice
      );

      // Realistic pre-seed bidirectional order flow seamlessly matched to live system volume scale
      const baseVol = Math.round(this.stock.liquidityDepth * (0.12 + this.rng() * 0.14));
      const bodyRatio = clamp(
        Math.abs(targetClose - open) / Math.max(0.01, high - low),
        0,
        1
      );
      const buyShare =
        targetClose >= open ? 0.56 + bodyRatio * 0.18 : 0.44 - bodyRatio * 0.18;
      const buyVolume = Math.round(baseVol * buyShare);
      const sellVolume = Math.max(0, baseVol - buyVolume);

      emaFast =
        emaFast === undefined
          ? targetClose
          : emaFast + EMA_FAST_ALPHA * (targetClose - emaFast);
      emaSlow =
        emaSlow === undefined
          ? targetClose
          : emaSlow + EMA_SLOW_ALPHA * (targetClose - emaSlow);

      const trendFast = i >= 4 ? round2(emaFast) : undefined;
      const trendSlow = i >= 9 ? round2(emaSlow) : undefined;

      this.candles.push({
        index: i,
        timestamp: now - (count - i) * candleMs,
        open,
        high,
        low,
        close: targetClose,
        volume: buyVolume + sellVolume,
        buyVolume,
        sellVolume,
        trendFast,
        trendSlow,
        ma5: trendFast,
        ma10: trendSlow,
      });

      this.highPrice = Math.max(this.highPrice, high);
      this.lowPrice = Math.min(this.lowPrice, low);
      prev = targetClose;
    }
  }

  private enterLimitUp(signals: MarketSignal[], initialStrength: number): void {
    const wasNormalOrDown = this.limitStatus.state !== 'LIMIT_UP';
    const hadHitDown = this.limitStatus.hitLimitDownThisRound;
    this.limitStatus.state = 'LIMIT_UP';
    this.limitStatus.sealStrength = initialStrength;
    this.limitStatus.hitLimitUpThisRound = true;

    if (wasNormalOrDown) {
      signals.push({ type: 'LIMIT_UP_SEAL', price: this.currentPrice });
    }
    if (hadHitDown && !this.limitStatus.isFloorToCeiling) {
      this.limitStatus.isFloorToCeiling = true;
      signals.push({ type: 'FLOOR_TO_CEILING', price: this.currentPrice });
    }
  }

  private enterLimitDown(signals: MarketSignal[], initialStrength: number): void {
    const wasNormalOrUp = this.limitStatus.state !== 'LIMIT_DOWN';
    const hadHitUp = this.limitStatus.hitLimitUpThisRound;
    this.limitStatus.state = 'LIMIT_DOWN';
    this.limitStatus.sealStrength = initialStrength;
    this.limitStatus.hitLimitDownThisRound = true;

    if (wasNormalOrUp) {
      signals.push({ type: 'LIMIT_DOWN_SEAL', price: this.currentPrice });
    }
    if (hadHitUp && !this.limitStatus.isCeilingToFloor) {
      this.limitStatus.isCeilingToFloor = true;
      signals.push({ type: 'CEILING_TO_FLOOR', price: this.currentPrice });
    }
  }

  /**
   * Computes smooth 5-candle EMA (`trendFast`) and 10-candle EMA (`trendSlow`) on `activeCandle`.
   */
  private recomputeActiveCandleTrends(): void {
    const totalCount = this.candles.length + 1;

    // Compute EMA incrementally from the previous candle's EMA when available, else seed across history
    const prevCandle = this.candles.length > 0 ? this.candles[this.candles.length - 1] : undefined;

    if (totalCount >= 5) {
      if (prevCandle?.trendFast !== undefined) {
        const fast = prevCandle.trendFast + EMA_FAST_ALPHA * (this.activeCandle.close - prevCandle.trendFast);
        this.activeCandle.trendFast = round2(fast);
      } else {
        let ema = this.candles[0]?.close ?? this.activeCandle.close;
        for (let i = 1; i < this.candles.length; i++) {
          ema = ema + EMA_FAST_ALPHA * (this.candles[i].close - ema);
        }
        ema = ema + EMA_FAST_ALPHA * (this.activeCandle.close - ema);
        this.activeCandle.trendFast = round2(ema);
      }
      this.activeCandle.ma5 = this.activeCandle.trendFast;
    } else {
      this.activeCandle.trendFast = undefined;
      this.activeCandle.ma5 = undefined;
    }

    if (totalCount >= 10) {
      if (prevCandle?.trendSlow !== undefined) {
        const slow = prevCandle.trendSlow + EMA_SLOW_ALPHA * (this.activeCandle.close - prevCandle.trendSlow);
        this.activeCandle.trendSlow = round2(slow);
      } else {
        let ema = this.candles[0]?.close ?? this.activeCandle.close;
        for (let i = 1; i < this.candles.length; i++) {
          ema = ema + EMA_SLOW_ALPHA * (this.candles[i].close - ema);
        }
        ema = ema + EMA_SLOW_ALPHA * (this.activeCandle.close - ema);
        this.activeCandle.trendSlow = round2(ema);
      }
      this.activeCandle.ma10 = this.activeCandle.trendSlow;
    } else {
      this.activeCandle.trendSlow = undefined;
      this.activeCandle.ma10 = undefined;
    }
  }

  private pruneOrderTimestamps(now: number): void {
    const cutoff = now - ORDER_COUNT_WINDOW_MS;
    while (
      this.buyOrderHead < this.buyOrderTimestamps.length &&
      this.buyOrderTimestamps[this.buyOrderHead] < cutoff
    ) {
      this.buyOrderHead += 1;
    }
    if (
      this.buyOrderHead > 0 &&
      (this.buyOrderHead >= 512 || this.buyOrderHead * 2 >= this.buyOrderTimestamps.length)
    ) {
      this.buyOrderTimestamps = this.buyOrderTimestamps.slice(this.buyOrderHead);
      this.buyOrderHead = 0;
    }

    while (
      this.sellOrderHead < this.sellOrderTimestamps.length &&
      this.sellOrderTimestamps[this.sellOrderHead] < cutoff
    ) {
      this.sellOrderHead += 1;
    }
    if (
      this.sellOrderHead > 0 &&
      (this.sellOrderHead >= 512 || this.sellOrderHead * 2 >= this.sellOrderTimestamps.length)
    ) {
      this.sellOrderTimestamps = this.sellOrderTimestamps.slice(this.sellOrderHead);
      this.sellOrderHead = 0;
    }

    while (
      this.giftOrderHead < this.giftOrderTimestamps.length &&
      this.giftOrderTimestamps[this.giftOrderHead] < cutoff
    ) {
      this.giftOrderHead += 1;
    }
    if (
      this.giftOrderHead > 0 &&
      (this.giftOrderHead >= 512 || this.giftOrderHead * 2 >= this.giftOrderTimestamps.length)
    ) {
      this.giftOrderTimestamps = this.giftOrderTimestamps.slice(this.giftOrderHead);
      this.giftOrderHead = 0;
    }
  }
}
