import type {
  LeverageOption,
  RoundPhase,
  WealthVisualTier,
} from './constants.js';
import type { GiftTier, GiftVfxStyle } from './gifts.js';
import type {
  MarketEventKind,
  StockDefinition,
  TechnicalPatternCategory,
  TechnicalPatternId,
  TechnicalTrendDirection,
} from './stocks.js';

export type {
  TechnicalPatternCategory,
  TechnicalPatternId,
  TechnicalTrendDirection,
} from './stocks.js';

export type PositionSide = 'LONG' | 'SHORT';
export type TraderZone = 'BULL' | 'BEAR' | 'CASH' | 'ROOFTOP';

export type TraderActionKind =
  | 'ENTER'
  | 'BUY'
  | 'SHORT'
  | 'CLOSE_WIN'
  | 'CLOSE_LOSS'
  | 'LIQUIDATED'
  | 'REVIVE'
  | 'GIFT'
  | 'CHEER'
  | 'QUERY';

export type IdentityTier = 'UID' | 'SEC_UID' | 'WEAK_NICK' | 'BOT' | 'HOST_TEST' | 'EPHEMERAL';

export interface ResolvedIdentity {
  canonicalId: string;
  tier: IdentityTier;
  numericUid?: string;
  secUid?: string;
  isBot: boolean;
  /** True only for UID / SEC_UID / WEAK_NICK real viewers (never BOT / HOST_TEST / EPHEMERAL) */
  persistable: boolean;
  /** True only for strong UID / SEC_UID identities immune to nickname spoofing */
  eligibleForLifetimeBonus: boolean;
}

export interface Position {
  side: PositionSide;
  shares: number;
  entryPrice: number;
  margin: number;
  leverage: LeverageOption;
  notional: number;
  liquidationPrice: number;
  unrealizedPnl: number;
  unrealizedRoi: number;
  openedAt: number;
}

export interface TraderState {
  userId: string;
  nickname: string;
  avatarUrl?: string;
  isBot: boolean;
  zone: TraderZone;
  /** Active in-round table score available */
  cash: number;
  /** Active in-round table equity (cash + unrealized delta) */
  equity: number;
  roundStartEquity: number;
  roundPnl: number;
  roundRoi: number;
  realizedPnl: number;
  /** Permanent excess score safely locked above the per-round table cap */
  vaultScore: number;
  /** Total permanent score = vaultScore + active table equity */
  totalScore: number;
  /** Own score brought onto the current round's table (capped at 1,000 / 1,200) */
  tableBuyIn?: number;
  /** Temporary in-round gift/share boost score (never free-printed into permanent vault) */
  roundBonusCapital?: number;
  /** Cumulative actual gift bonus score received in the current round (excludes SHARE & working-capital advances) */
  giftBonusThisRound?: number;
  /** True once viewer has triggered an active interaction and materialized into persistence */
  isMaterialized?: boolean;
  /** Whether viewer is recognized as following the streamer */
  isFollower: boolean;
  /** Viewer's fansclub badge level (0 = not in fansclub) */
  fansClubLevel: number;
  /** True when fansclub badge is actively lit (fansClubStatus === 1) */
  fansClubLit: boolean;
  /** Viewer's Douyin honor/pay grade (0..75) */
  payGrade: number;
  /** One-hit mountain-cooldown protection granted by gift/follow */
  hasGiftShield: boolean;
  /** Epoch ms when Mountain Cooldown expires (0 when active on floor) */
  cooldownUntil: number;
  /** Total initial Mountain Cooldown duration in ms for progress visualization */
  cooldownTotalMs: number;
  leverage: LeverageOption;
  position: Position | null;
  wealthTier: WealthVisualTier;
  rankTierId: string;
  rankTierName: string;
  rankIcon: string;
  careerExp: number;
  championships: number;
  winStreak: number;
  isMarketMaker: boolean;
  onRooftop: boolean;
  rooftopSince?: number;
  reviveReadyAt?: number;
  reviveLikesProgress: number;
  reviveLikesNeeded: number;
  reviveCountThisRound: number;
  liquidationCountThisRound: number;
  lastActionText?: string;
  lastActionAt: number;
  lastActionKind?: TraderActionKind;
  lastPnlDelta?: number;
  joinedAt: number;
  /** Deterministic numeric seed for procedural chibi avatar styling */
  colorSeed: number;
}

export interface Candle {
  index: number;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  /** Clean fast trend curve (replaces stage MA5 terminology) */
  trendFast?: number;
  /** Clean slow trend curve (replaces stage MA10 terminology) */
  trendSlow?: number;
  /** @deprecated Internal compatibility alias — never render MA5 label on stage */
  ma5?: number;
  /** @deprecated Internal compatibility alias — never render MA10 label on stage */
  ma10?: number;
}

export type PatternGeometryLineRole =
  | 'SUPPORT_TREND'
  | 'RESIST_TREND'
  | 'NECKLINE'
  | 'CHANNEL_UPPER'
  | 'CHANNEL_LOWER';

export interface PatternGeometryLine {
  x1Index: number;
  y1Price: number;
  x2Index: number;
  y2Price: number;
  role: PatternGeometryLineRole;
}

export type PatternKeypointKind = 'TROUGH' | 'PEAK' | 'NEEDLE' | 'BREAKOUT';

export interface PatternKeypoint {
  candleIndex: number;
  price: number;
  label: string;
  kind: PatternKeypointKind;
  reached: boolean;
}

export type TechnicalPatternOutcome = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface TechnicalPatternState {
  id: TechnicalPatternId;
  name: string;
  category: TechnicalPatternCategory;
  stageLabel: string;
  taComment: string;
  supportPrice: number;
  resistancePrice: number;
  necklinePrice?: number;
  trendDirection: TechnicalTrendDirection;
  /** Normalized progress within current pattern (0..1) */
  progress: number;
  /** True during the breakout/confirmation pulse window */
  signalJustTriggered: boolean;
  /** Starting candle index of the active pattern window */
  startCandleIndex?: number;
  /** Target pattern span in candlesticks */
  durationCandles?: number;
  /** Optional live diagonal/channel/neckline geometry overlays for stage chart */
  geometryLines?: PatternGeometryLine[];
  /** Optional structural keypoints (troughs, peaks, needles, breakouts) for stage chart */
  keypoints?: PatternKeypoint[];
  /** Live lifecycle verdict for pattern breakout validation */
  outcome?: TechnicalPatternOutcome;
  /** Human-readable compliant explanation for pattern outcome */
  outcomeReason?: string;
  /** Index price at which the pattern outcome was decided */
  outcomePrice?: number;
  /** Candle index at which the pattern outcome was decided */
  outcomeCandleIndex?: number;
}

export interface OrderFlowTelemetry {
  /** Sliding-window real bullish push power */
  windowBuyPower: number;
  /** Sliding-window real bearish push power */
  windowSellPower: number;
  /** Signed net flow (windowBuyPower - windowSellPower) */
  windowNetPower: number;
  /** Bullish share of recent real order flow (0..100) */
  buyRatioPct: number;
  /** Bearish share of recent real order flow (0..100) */
  sellRatioPct: number;
  /** Active participants currently in Bull camp */
  activeBuyers: number;
  /** Active participants currently in Bear camp */
  activeSellers: number;
  /** Active score deployed in Bull camp */
  activeBuyScore: number;
  /** Active score deployed in Bear camp */
  activeSellScore: number;
  /** Bullish order actions in the trailing 10-second window */
  buyOrderCount10s: number;
  /** Bearish order actions in the trailing 10-second window */
  sellOrderCount10s: number;
  /** Autonomous TA pattern driver weight (0.60) */
  autonomousWeight: number;
  /** Real viewer bull/bear flow weight (0.40) */
  crowdWeight: number;
  /** Most recent tick's autonomous TA contribution in pct */
  lastAutonomousDeltaPct: number;
  /** Most recent tick's real crowd flow contribution in pct */
  lastCrowdDeltaPct: number;
}

export interface DualLikeCannonState {
  bullLikes: number;
  bearLikes: number;
  /** Dynamic per-camp like threshold (updatable per round / surge scale) */
  targetLikes: number;
  bullTriggerCount: number;
  bearTriggerCount: number;
  lastTriggerCamp?: 'BULL' | 'BEAR';
  lastTriggerAt?: number;
  /** True while Bull like cannon is locked in post-fire cooldown */
  bullCoolingDown?: boolean;
  /** True while Bear like cannon is locked in post-fire cooldown */
  bearCoolingDown?: boolean;
  /** Remaining Bull like cannon cooldown in milliseconds */
  bullCooldownMs?: number;
  /** Remaining Bear like cannon cooldown in milliseconds */
  bearCooldownMs?: number;
}

export type MarketEventCategory = 'BULL' | 'BEAR' | 'CHAOS' | 'RESCUE' | 'FREEZE';

export type MarketEventVfxStyle =
  | 'FLAME_SURGE'
  | 'LIGHTNING_STRIKE'
  | 'CYBER_VORTEX'
  | 'METEOR_RESCUE'
  | 'FROST_FREEZE';

export interface ActiveMarketEvent {
  id: string;
  templateId: string;
  kind: MarketEventKind;
  title: string;
  headline: string;
  driftPct: number;
  volatilityMult: number;
  startedAt: number;
  endsAt: number;
  severity: 'INFO' | 'HIGH' | 'EXTREME';
  triggeredBy?: string;
  vfxStyle?: GiftVfxStyle | MarketEventVfxStyle;
  category?: MarketEventCategory;
  isRandom?: boolean;
  candleIndex?: number;
}

export interface LimitBoardStatus {
  state: 'NORMAL' | 'LIMIT_UP' | 'LIMIT_DOWN';
  /** 0 to 100 ceiling/floor pressure strength */
  sealStrength: number;
  hitLimitUpThisRound: boolean;
  hitLimitDownThisRound: boolean;
  isFloorToCeiling: boolean;
  isCeilingToFloor: boolean;
}

export interface MarketStateSnapshot {
  stock: StockDefinition;
  prevClose: number;
  currentPrice: number;
  changeAmount: number;
  changePct: number;
  highPrice: number;
  lowPrice: number;
  limitUpPrice: number;
  limitDownPrice: number;
  limitStatus: LimitBoardStatus;
  candles: Candle[];
  activeCandle: Candle;
  activeEvents: ActiveMarketEvent[];
  /** Live Autonomous Technical-Analysis Pattern state (60% driver) */
  pattern: TechnicalPatternState;
  /** Live Real Bull/Bear Order Flow telemetry (40% driver) */
  orderFlow: OrderFlowTelemetry;
  /** Current fast trend curve point (replaces MA5 on stage) */
  trendFast?: number;
  /** Current slow trend curve point (replaces MA10 on stage) */
  trendSlow?: number;
}

export type TradeFeedKind =
  | 'ENTER'
  | 'BUY'
  | 'SHORT'
  | 'CLOSE'
  | 'LIQUIDATION'
  | 'REVIVE'
  | 'GIFT'
  | 'EVENT'
  | 'SYSTEM'
  | 'LIMIT_UP'
  | 'LIMIT_DOWN'
  | 'BOARD_BROKEN';

export interface TradeFeedItem {
  id: string;
  timestamp: number;
  userId: string;
  nickname: string;
  kind: TradeFeedKind;
  message: string;
  price: number;
  notional?: number;
  pnl?: number;
  highlight?: boolean;
  isBot?: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  nickname: string;
  avatarUrl?: string;
  equity: number;
  totalScore?: number;
  roundPnl: number;
  roundRoi: number;
  rankIcon: string;
  rankTierName: string;
  side: PositionSide | 'CASH' | 'ROOFTOP';
  leverage: LeverageOption;
  fansClubLevel?: number;
  isBot: boolean;
  isMarketMaker: boolean;
}

export interface CareerLeaderboardEntry {
  rank: number;
  userId: string;
  nickname: string;
  avatarUrl?: string;
  totalScore?: number;
  careerExp: number;
  rankTierId: string;
  rankTierName: string;
  rankIcon: string;
  totalRounds: number;
  totalProfit: number;
  bestRoundRoi: number;
  championships: number;
  top3Count: number;
  liquidationCount: number;
  winStreak: number;
  badges: string[];
  isBot?: boolean;
}

export interface WealthLeaderboardEntry {
  rank: number;
  userId: string;
  nickname: string;
  avatarUrl?: string;
  totalScore: number;
  lifetimeTradingPnl: number;
  rankIcon: string;
  rankTierName: string;
  fansClubLevel?: number;
  championships: number;
}

export interface StockVoteOption {
  index: number;
  stock: StockDefinition;
  votes: number;
}

export interface RoundSettlementSummary {
  roundId: number;
  stock: StockDefinition;
  openPrice: number;
  closePrice: number;
  changePct: number;
  highPrice: number;
  lowPrice: number;
  totalVolume: number;
  totalTrades: number;
  totalLiquidations: number;
  topTraders: LeaderboardEntry[];
  bestSniper?: {
    userId: string;
    nickname: string;
    tradeRoi: number;
    profit: number;
  };
  rooftopKing?: {
    userId: string;
    nickname: string;
    liquidations: number;
    loss: number;
  };
  bullCampPnl: number;
  bearCampPnl: number;
  winningCamp: 'BULL' | 'BEAR' | 'DRAW';
  specialAchievement?:
    | 'FLOOR_TO_CEILING'
    | 'CEILING_TO_FLOOR'
    | 'LIMIT_UP_CLOSE'
    | 'LIMIT_DOWN_CLOSE';
  nextStockCandidates: StockVoteOption[];
}

export interface CrowdHypeState {
  current: number;
  target: number;
  totalLikesThisRound: number;
  ralliesTriggered: number;
}

export interface MarketSentiment {
  bullCount: number;
  bearCount: number;
  cashCount: number;
  rooftopCount: number;
  bullNotional: number;
  bearNotional: number;
  /** 0..100 representing Bull camp dominance */
  bullPowerPct: number;
}

export type SimulatorIntensity = 'QUIET' | 'LIVELY' | 'FRENZY' | 'MEGA';

export interface SimulatorConfig {
  enabled: boolean;
  intensity: SimulatorIntensity;
  targetBotCount: number;
  /** -1 (strong bear) to +1 (strong bull) */
  sentimentBias: number;
  giftFrequency: 'OFF' | 'LOW' | 'MEDIUM' | 'HIGH';
  /** 0..1 tendency for bots to use higher active multipliers */
  leverageAppetite: number;
}

export type BridgeConnectionState =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'ERROR';

export type BridgeHookMode =
  | 'ws'
  | 'cdp-ws'
  | 'ws+fiber'
  | 'ws+dom'
  | 'hybrid'
  | 'fiber'
  | 'dom'
  | 'none';

export interface BridgeStatusSummary {
  state: BridgeConnectionState;
  adapter: string;
  endpoint?: string;
  roomId?: string;
  connectedBridges: number;
  lastEventAt?: number;
  eventsReceived: number;
  eventsPerSec: number;
  lastError?: string;
  /** Epoch ms of the most recent browser-ingest / Tampermonkey observer heartbeat */
  lastHeartbeatAt?: number;
  /** Active DOM/Fiber MutationObserver count reported by Chrome Tampermonkey */
  domObservers?: number;
  /** Active capture hook mode reported by browser-ingest or cdp-direct (e.g. 'ws' | 'cdp-ws' | 'ws+fiber' | 'ws+dom' | 'hybrid' | 'fiber' | 'dom' | 'none') */
  hookMode?: BridgeHookMode | (string & {});
  /** True once at least 1 real event or active observer heartbeat has arrived from Chrome */
  verifiedLiveFrame?: boolean;
  /** Total real Douyin events decoded directly from raw WebSocket PushFrame tap */
  wsTapEvents?: number;
  /** Most recent server-side ingest processing duration in milliseconds */
  lastIngestProcMs?: number;
  /** Most recent measured Douyin-server-to-local wire lag in milliseconds (clamped 0..30000 when valid) */
  lastDouyinWireLagMs?: number;
  /** Total video/audio media stream requests blocked by CDP Network.setBlockedURLs (0 Mbps mode) */
  blockedMediaCount?: number;
  /** Total raw binary Douyin WebSocket frames intercepted via Chrome CDP */
  wsRawFrames?: number;
  /** Active Chrome CDP collector display mode ('headless' zero-video silent or 'visible' for manual login/verification) */
  cdpMode?: 'headless' | 'visible';
  /** True when Douyin displays a verification/CAPTCHA or login gate requiring manual host action in visible mode */
  needsVerification?: boolean;
  /** Whether auto-start on server startup is enabled for the bound cdp-direct room */
  autoStart?: boolean;
}

export interface RoomStats {
  onlineViewers: number;
  totalLikes: number;
  eventsPerSec: number;
}

export type AutoReplyTopic =
  | 'HOW_TO_PLAY'
  | 'ROAST_BOSS'
  | 'BULL_CALL'
  | 'BEAR_CALL'
  | 'MOUNTAIN_SOS'
  | 'SCORE_CHECK'
  | 'GIFT_THANKS'
  | 'HYPE_BANTER';

export interface AutoReplyItem {
  id: string;
  userId: string;
  nickname: string;
  avatarUrl?: string;
  topic: AutoReplyTopic;
  /** Short compliant tag shown next to @nickname, e.g. '提问玩法' | '调侃大饼' | '战绩播报' */
  topicLabel: string;
  /** Witty, stock-aware, 100% green-label compliant AI reply text */
  replyText: string;
  timestamp: number;
  accent: 'bull' | 'bear' | 'gold' | 'cyan';
}

export interface GameStateSnapshot extends MarketStateSnapshot {
  serverTime: number;
  roundId: number;
  /** Epoch ms when the current round started (distinguishes Round #1 before vs after server restart) */
  roundStartedAt?: number;
  phase: RoundPhase;
  phaseLabel: string;
  phaseEndsAt: number;
  phaseRemainingSec: number;
  paused: boolean;
  frozenUntil?: number;
  /** Whether unfollowed viewers are prompted to follow before entering active play */
  requireFollowToTrade: boolean;
  /** Active host-configured mountain cooldown duration in seconds */
  cooldownSeconds?: number;
  /** Whether smart viewer comment auto-reply assistant is enabled */
  autoReplyEnabled?: boolean;
  /** Recent smart viewer comment auto-replies (newest first, max 4) */
  autoReplies?: AutoReplyItem[];
  /** Dual Bull/Bear like cannon gauges */
  likeCannon: DualLikeCannonState;
  /** Optional underdog camp indicator when one side drops below 30% */
  underdogCamp?: 'BULL' | 'BEAR' | null;
  hype: CrowdHypeState;
  sentiment: MarketSentiment;
  traders: TraderState[];
  totalTraderCount: number;
  leaderboard: LeaderboardEntry[];
  tradeFeed: TradeFeedItem[];
  nextStockCandidates: StockVoteOption[];
  settlement: RoundSettlementSummary | null;
  roomStats: RoomStats;
  simulator: SimulatorConfig;
  bridge: BridgeStatusSummary;
}

export type BgmTriggerDirection = 'UP' | 'DOWN';
export type BgmTrackMood = 'ANY' | 'BULL' | 'BEAR';
export type BgmHostAction = 'TRIGGER_UP' | 'TRIGGER_DOWN' | 'STOP';

export interface BgmTrackInfo {
  id: string;
  name: string;
  filename: string;
  /** URL path ready for fetch(), e.g. '/bgm/12%E6%9C%8811%E6%97%A5.mp3' */
  url: string;
  sizeBytes: number;
  mtimeMs: number;
  mood: BgmTrackMood;
}

export interface BgmCatalogResponse {
  tracks: BgmTrackInfo[];
  directory: string;
  scannedAt: number;
}

export interface HostBgmControlRequest {
  action: BgmHostAction;
  trackId?: string;
  reason?: string;
}

export type HostSpectacleAction =
  | 'NEEDLE_UP'
  | 'NEEDLE_DOWN'
  | 'BREAK_HIGH'
  | 'BREAK_LOW'
  | 'REPLAY_INTRO'
  | 'SURGE_ZOOM_UP'
  | 'SURGE_ZOOM_DOWN';

export type StageEffectType =
  | 'TRADER_ENTER'
  | 'BIG_ORDER'
  | 'LIQUIDATION_BURST'
  | 'MOUNTAIN_COOLDOWN'
  | 'TRADER_REVIVE'
  | 'GIFT_SPECTACLE'
  | 'GIFT_SHIELD_BLOCK'
  | 'FOLLOW_JOIN'
  | 'LIKE_CANNON_FIRE'
  | 'PATTERN_BREAKOUT'
  | 'LIMIT_UP_SEAL'
  | 'LIMIT_DOWN_SEAL'
  | 'BOARD_BROKEN'
  | 'FLOOR_TO_CEILING'
  | 'NEWS_ALERT'
  | 'MARKET_EVENT'
  | 'RETAIL_RALLY'
  | 'ROUND_BELL'
  | 'AUTO_REPLY'
  | 'BGM_TRIGGER'
  | 'SURGE_ZOOM';

export interface StageEffectMeta {
  eventId?: string;
  templateId?: string;
  category?: MarketEventCategory;
  vfxStyle?: MarketEventVfxStyle | GiftVfxStyle | string;
  driftPct?: number;
  durationSec?: number;
  isRandom?: boolean;
  candleIndex?: number;
  bgmAction?: BgmHostAction;
  trackId?: string;
  reason?: string;
  dir?: 'UP' | 'DOWN';
  manualZoom?: boolean;
  deltaPct?: number;
  [key: string]: unknown;
}

export interface StageEffectEvent {
  id: string;
  type: StageEffectType;
  timestamp: number;
  userId?: string;
  nickname?: string;
  title: string;
  subtitle?: string;
  side?: PositionSide;
  amount?: number;
  giftTier?: GiftTier;
  vfxStyle?: GiftVfxStyle;
  severity?: 'INFO' | 'HIGH' | 'EXTREME';
  isBot?: boolean;
  autoReply?: AutoReplyItem;
  meta?: StageEffectMeta;
}
