import {
  ALLOWED_LEVERAGES,
  DEFAULT_ANONYMOUS_NAME,
  ECONOMY,
  MARKET_EVENT_TEMPLATES,
  PHASE_LABELS,
  STOCK_CATALOG,
  TIMING,
  containsForbiddenStageText,
  formatShortViewerId,
  getMarketEventTemplate,
  getRankTierForExp,
  getStockByCode,
  getWealthTierForEquity,
  isBlockedSpam,
  isHardBlockedSpam,
  parseDanmakuCommand,
  resolveGiftEffectRule,
  sanitizeChatText,
  sanitizeDisplayName,
  type ActiveMarketEvent,
  type AutoReplyItem,
  type BridgeStatusSummary,
  type CareerLeaderboardEntry,
  type CrowdHypeState,
  type DualLikeCannonState,
  type GameStateSnapshot,
  type GiftEffectRule,
  type HostInjectActionRequest,
  type HostPriceNudgeRequest,
  type HostRoundControlRequest,
  type HostRulesUpdateRequest,
  type HostSpectacleAction,
  type HostTriggerEventRequest,
  type LeaderboardEntry,
  type LeverageOption,
  type LimitBoardStatus,
  type LiveEvent,
  type LiveEventSource,
  type LiveUser,
  type MarketEventCategory,
  type MarketEventTemplate,
  type MarketEventVfxStyle,
  type MarketSentiment,
  type PositionSide,
  type ResolvedIdentity,
  type RoomStats,
  type RoundPhase,
  type RoundSettlementSummary,
  type SimulatorConfig,
  type StageEffectEvent,
  type StockDefinition,
  type StockVoteOption,
  type TechnicalPatternId,
  type TechnicalPatternState,
  type TradeFeedItem,
  type TradeFeedKind,
  type TraderState,
  type TraderZone,
  type WealthLeaderboardEntry,
} from '@livestock/shared';
import {
  CareerRepository,
  type ParticipantSettlementInput,
  type WalletAdjustParams,
  type WalletAdjustResult,
  type WalletRecord,
} from './careerRepository.js';
import {
  CommentAutoResponder,
  MAX_AUTO_REPLIES,
} from './commentAutoResponder.js';
import { sanitizeHttpUrl } from './dycastIngress.js';
import { MarketEngine, type MarketSignal } from './marketEngine.js';

const PHASE_ORDER: readonly RoundPhase[] = [
  'PRE_OPEN',
  'MORNING_SESSION',
  'MIDDAY_EVENT',
  'CLOSING_BELL',
  'SETTLEMENT',
];

const RANDOM_EVENT_FIRST_MIN_MS = 12_000;
const RANDOM_EVENT_FIRST_MAX_MS = 16_000;
const RANDOM_EVENT_MIN_INTERVAL_MS = 45_000;
const RANDOM_EVENT_MAX_INTERVAL_MS = 65_000;
const RANDOM_EVENT_RECENT_MEMORY = 3;
const HOST_EVENT_SKIP_WINDOW_MS = 10_000;
const RANDOM_EVENT_CLOSING_GUARD_MS = 4_000;
const RANDOM_EVENT_MAX_SUBTITLE_CHARS = 18;

const ALL_MARKET_EVENT_CATEGORIES: readonly MarketEventCategory[] = [
  'BULL',
  'BEAR',
  'CHAOS',
  'RESCUE',
  'FREEZE',
];

const CATEGORY_ICONS: Readonly<Record<MarketEventCategory, string>> = {
  BULL: '🔥',
  BEAR: '⚡',
  CHAOS: '🌪️',
  RESCUE: '🌈',
  FREEZE: '❄️',
};

interface CuratedEventCopy {
  icon: string;
  shortTitle: string;
  conciseHeadline: string;
}

const CURATED_EVENT_COPY: Readonly<Record<string, CuratedEventCopy>> = {
  // BULL (FLAME_SURGE) — 6
  viral_hype_wave: {
    icon: '🧋',
    shortTitle: '奶茶续命Buff',
    conciseHeadline: '全糖奶茶续命启动，买涨队瞬间起飞！',
  },
  short_squeeze_rally: {
    icon: '🐱',
    shortTitle: '哈基米踩加速键',
    conciseHeadline: '哈基米一爪踩满油门，买涨队直线冲刺！',
  },
  boss_support_surge: {
    icon: '⚡',
    shortTitle: '超级能量道具',
    conciseHeadline: '天降双倍能量道具，买涨队火力爆棚！',
  },
  mood_warm_breeze: {
    icon: '🎉',
    shortTitle: '全场热力烟花秀',
    conciseHeadline: '漫天烟花点燃全场，买涨队节奏加速！',
  },
  crowd_resonance_rally: {
    icon: '🔥',
    shortTitle: '连胜火焰狂潮',
    conciseHeadline: '买涨队触发火焰连击，能量波瞬间冲高！',
  },
  trending_top_one: {
    icon: '🍕',
    shortTitle: '宵夜外卖大放送',
    conciseHeadline: '深夜加餐香气拉满，买涨队强势冲锋！',
  },
  // BEAR (LIGHTNING_STRIKE) — 5
  sudden_roast_wave: {
    icon: '🌧️',
    shortTitle: '突然下起大暴雨',
    conciseHeadline: '赛场突降倾盆大雨，买跌队强势反击！',
  },
  heavy_bear_pressure: {
    icon: '🧊',
    shortTitle: '空调开到16度',
    conciseHeadline: '场馆空调秒调16度，买跌队疾风反击！',
  },
  hype_cooldown_fade: {
    icon: '🍜',
    shortTitle: '深夜泡面诱惑',
    conciseHeadline: '买涨队分心吃泡面，买跌队趁机猛冲！',
  },
  plot_twist_drop: {
    icon: '💨',
    shortTitle: '逆风大阵风来袭',
    conciseHeadline: '前方吹来超强逆风，买涨队节奏受阻！',
  },
  death_cross_alert: {
    icon: '❄️',
    shortTitle: '极地寒流突袭',
    conciseHeadline: '极地寒流席卷赛场，买跌队全面压制！',
  },
  // CHAOS (CYBER_VORTEX) — 3
  whipsaw_pinbar: {
    icon: '🎮',
    shortTitle: '双向极速突刺',
    conciseHeadline: '神秘双向突刺陷阱触发，红绿极限拉锯！',
  },
  rollercoaster_washout: {
    icon: '🌪️',
    shortTitle: '能量漩涡大反转',
    conciseHeadline: '能量漩涡疯狂翻涌，抓稳节奏别被甩飞！',
  },
  liquidity_tide: {
    icon: '🎢',
    shortTitle: '热力过山车狂潮',
    conciseHeadline: '红绿双方火力全开，能量波幅瞬间拉满！',
  },
  // RESCUE (METEOR_RESCUE) — 1
  warm_wind_rescue: {
    icon: '🌈',
    shortTitle: '暖风全员返场',
    conciseHeadline: '暖风免跑单，全员脱黄袍满血返场！',
  },
  // FREEZE (FROST_FREEZE) — 1
  midgame_calm_pause: {
    icon: '⏱️',
    shortTitle: '中场补给暂停',
    conciseHeadline: '赛场热度爆表触发中场暂停，蓄力再战！',
  },
};

export function getHarmonizedMarketEventTemplates(): readonly MarketEventTemplate[] {
  return MARKET_EVENT_TEMPLATES.map((template) => {
    const curated = CURATED_EVENT_COPY[template.id];
    if (!curated) return template;
    return {
      ...template,
      title: curated.shortTitle,
      headline: curated.conciseHeadline,
    };
  });
}

export function resolveMarketEventCategory(
  template: Pick<MarketEventTemplate, 'kind' | 'driftPct' | 'reviveRooftop' | 'freezeMarketSec'>
): MarketEventCategory {
  if (template.reviveRooftop || template.kind === 'POLICY_RESCUE') {
    return 'RESCUE';
  }
  if (
    (typeof template.freezeMarketSec === 'number' &&
      Number.isFinite(template.freezeMarketSec) &&
      template.freezeMarketSec > 0) ||
    template.kind === 'CIRCUIT_BREAKER'
  ) {
    return 'FREEZE';
  }
  if (template.kind === 'VOLATILITY_STORM') {
    return 'CHAOS';
  }
  if (
    template.kind === 'BEAR_NEWS' ||
    template.kind === 'WHALE_DUMP' ||
    template.driftPct < -0.001
  ) {
    return 'BEAR';
  }
  if (
    template.kind === 'BULL_NEWS' ||
    template.kind === 'WHALE_PUMP' ||
    template.kind === 'RETAIL_RALLY' ||
    template.driftPct > 0.001
  ) {
    return 'BULL';
  }
  return 'CHAOS';
}

export function resolveMarketEventVfxStyle(category: MarketEventCategory): MarketEventVfxStyle {
  switch (category) {
    case 'BULL':
      return 'FLAME_SURGE';
    case 'BEAR':
      return 'LIGHTNING_STRIKE';
    case 'CHAOS':
      return 'CYBER_VORTEX';
    case 'RESCUE':
      return 'METEOR_RESCUE';
    case 'FREEZE':
      return 'FROST_FREEZE';
  }
}

function truncateUnicode(text: string, maxChars: number): string {
  const chars = Array.from(text.trim());
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

const MAX_DEDUP_ENTRIES = 20_000;
const MAX_NON_PERSISTABLE_FOLLOWED = 5_000;
const MAX_THROUGHPUT_SAMPLES = 20_000;
const QUERY_COOLDOWN_MS = 500;
const RECENT_INTERACTIVE_WINDOW_MS = 15_000;
const MAX_PENDING_NEXT_ROUND_GIFTS = 200;
const MAX_PENDING_NEXT_ROUND_SHARES = 200;
const STAGE_CASH_QUOTA = 14;
const STAGE_ROOFTOP_QUOTA = 6;
const HOST_TEST_USER_ID_RE = /^(?:host:|uid:|sec:)?(?:host_|host-sim-|sim_|test_)/i;
const VALID_HOST_INJECT_KINDS = new Set<HostInjectActionRequest['kind']>([
  'ENTER',
  'CHAT',
  'LIKE',
  'GIFT',
  'FOLLOW',
  'SHARE',
  'FANSCLUB',
]);
const VALID_NUDGE_PRESETS = new Set(['SEAL_LIMIT_UP', 'SEAL_LIMIT_DOWN', 'BREAK_BOARD'] as const);
export type { HostSpectacleAction };
export interface HostSpectacleRequest {
  action: HostSpectacleAction;
}
export interface HostSpectacleResult {
  action: HostSpectacleAction;
  currentPrice: number;
  previousPrice: number;
  spikePrice?: number;
  highPrice: number;
  lowPrice: number;
  changePct: number;
  limitStatus: LimitBoardStatus;
  signals: MarketSignal[];
  feedText: string;
  skipped?: boolean;
  skipReason?: string;
}
export type HostNudgeOrSpectacleRequest = HostPriceNudgeRequest & {
  action?: HostSpectacleAction;
};
const VALID_SPECTACLE_ACTIONS = new Set<HostSpectacleAction>([
  'NEEDLE_UP',
  'NEEDLE_DOWN',
  'BREAK_HIGH',
  'BREAK_LOW',
  'REPLAY_INTRO',
  'SURGE_ZOOM_UP',
  'SURGE_ZOOM_DOWN',
]);
export function isHostSpectacleAction(value: unknown): value is HostSpectacleAction {
  return typeof value === 'string' && VALID_SPECTACLE_ACTIONS.has(value as HostSpectacleAction);
}
const NEEDLE_SPIKE_PCT = 0.014;
const NEEDLE_REPEAT_MIN_EXTEND_PCT = 0.008;
/** Immediate shadow gap (> 0.35% NEEDLE_EXTEND_SHADOW_PCT, < 0.45% NEEDLE_SNAPBACK_RECOIL_PCT) */
const NEEDLE_INITIAL_SHADOW_PCT = 0.0042;
const NEEDLE_RECOIL_TOTAL_PCT = 0.009;
const NEEDLE_RECOIL_TICKS = 3;
const RECORD_BREAK_MARGIN_PCT = 0.006;

interface PendingNeedleRecoil {
  direction: 'UP' | 'DOWN';
  remainingTicks: number;
  totalTicks: number;
  deltaPctPerTick: number;
  candleIndex: number;
}
const SPECTATOR_TTL_MS = 60_000;
export const PASSBY_SPECTATOR_IDLE_TTL_MS = 120_000;
export const FLAT_SPECTATOR_IDLE_TTL_MS = 300_000;
const HUMAN_ORDER_FLOW_WEIGHT = 1.35;
const FLOW_FATIGUE_WINDOW_MS = 15_000;
const LIKE_RATE_WINDOW_MS = 5_000;
const MAIN_ACTIVE_MULTIPLIER = 9.2;
const CHINEXT_ACTIVE_MULTIPLIER = 4.6;
const MIN_REMAINING_MARGIN = 10;
const MAX_GIFT_COUNT = 9_999;
const MAX_GIFT_DIAMONDS = 500_000;
const WALLET_FLUSH_TICKS = Math.max(1, Math.round(ECONOMY.WALLET_FLUSH_INTERVAL_MS / TIMING.TICK_MS));
const LIKE_CANNON_DRIFT_PCT = 0.0075;
const LIKE_CANNON_DURATION_SEC = 6;

interface TraderInternalMeta {
  identity: ResolvedIdentity;
  source: LiveEventSource;
  isFansclub: boolean;
  /** True when follow status was explicitly confirmed (followStatus>=1, FOLLOW/GIFT/FANSCLUB, or DB claim) */
  confirmedFollower: boolean;
  /** True once initial 1,000 score has been granted (first command/follow/gift/etc. or existing wallet/bot) */
  scoreActivated: boolean;
  lastCommandAt: number;
  lastQueryAt: number;
  /** Epoch ms of most recent active trade/gift/query/social interaction (distinct from passive ENTER) */
  lastInteractiveAt: number;
  lastText: string;
  lastTextAt: number;
  usedTenXThisRound: boolean;
  tradedThisRound: boolean;
  sharedThisRound: boolean;
  pendingRooftopBonus: number;
  lastBustedSide?: PositionSide;
  /** Optional user-selected multiplier via SET_LEVERAGE (strictly capped by board active multiplier) */
  preferredLeverage?: number;
  /** Rolling 15s timestamps of order-flow emissions for anti-wash-trade fatigue */
  recentFlowTimestamps: number[];
  /** Rolling 5s sliding window of accepted likes for per-user rate limiting */
  likeWindowEvents: Array<{ at: number; count: number }>;
  /** Authoritative settled permanent balance persisted to SQLite (NEVER includes unrealized table PnL!) */
  settledPermanentBalance: number;
  /** Pure trading PnL (price change - fees) for clean accounting */
  pureTradingPnl: number;
  /** Cached wallet metadata for zero-SQL updates */
  claimedFollowAt?: number;
  claimedFansclubAt?: number;
  lastShareDay?: string;
  dailyBailoutDate?: string;
  dailyBailoutCount: number;
  totalBailoutReceived: number;
  lifetimeTradingPnl: number;
  peakBalance: number;
  badges: string[];
  firstSeenAt: number;
}

interface PendingNextRoundGift {
  userId: string;
  nickname: string;
  giftName: string;
  count: number;
  side?: PositionSide;
  neutralSpectator?: boolean;
  rule: GiftEffectRule;
  receivedAt: number;
}

interface PendingNextRoundShare {
  userId: string;
  nickname: string;
  bonus: number;
  receivedAt: number;
}

interface LiteSpectator {
  canonicalId: string;
  nickname: string;
  enteredAt: number;
  lastSeenAt: number;
}

export interface HostWalletEntry {
  canonicalId: string;
  numericUid?: string;
  nickname: string;
  avatarUrl?: string;
  balance: number;
  peakBalance: number;
  lifetimeTradingPnl: number;
  totalRounds: number;
  championships: number;
  top3Count: number;
  fansClubLevel: number;
  updatedAt: number;
  isOnline: boolean;
  liveZone?: TraderZone;
  liveTotalScore?: number;
}

export interface GameSessionOptions {
  careerRepo: CareerRepository;
  initialStockCode?: string;
  initialPatternId?: TechnicalPatternId;
  requireFollowToTrade?: boolean;
  cooldownSeconds?: number;
  autoReplyEnabled?: boolean;
  nowFn?: () => number;
  rng?: () => number;
  onEffect?: (effect: StageEffectEvent) => void;
  onEventLog?: (event: LiveEvent) => void;
  onCareerUpdated?: (leaderboard: CareerLeaderboardEntry[]) => void;
  onWealthUpdated?: (leaderboard: WealthLeaderboardEntry[]) => void;
}

const DEFAULT_SIMULATOR_CONFIG: SimulatorConfig = {
  enabled: true,
  intensity: 'LIVELY',
  targetBotCount: 65,
  sentimentBias: 0.05,
  giftFrequency: 'LOW',
  leverageAppetite: 0.45,
};

const DEFAULT_BRIDGE_STATUS: BridgeStatusSummary = {
  state: 'DISCONNECTED',
  adapter: 'simulator',
  connectedBridges: 0,
  eventsReceived: 0,
  eventsPerSec: 0,
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0);
}

/** Formats clean integer scores (`1,000 分`, `+240 分`, `-180 分`) with ZERO currency symbols or 万/亿. */
export function formatScore(amount: number, signed = false): string {
  const rounded = Math.round(amount);
  const absFormatted = Math.abs(rounded).toLocaleString('en-US');
  if (signed) {
    return rounded >= 0 ? `+${absFormatted} 分` : `-${absFormatted} 分`;
  }
  return rounded < 0 ? `-${absFormatted} 分` : `${absFormatted} 分`;
}

export function formatIndexPoints(price: number): string {
  return `${price.toFixed(1)} 点`;
}

function formatSignedPct(ratio: number): string {
  const pct = (ratio * 100).toFixed(1);
  return ratio >= 0 ? `+${pct}%` : `${pct}%`;
}

/** Formats compact `查`/`积分` (QUERY) bubble strictly within <= 18 chars, carrying short viewer ID & zero 6-digit OCR risk. */
function formatCompactQueryText(
  totalScore: number,
  _roundRoi: number,
  rankNum: number,
  userId: string
): string {
  const shortId = formatShortViewerId(userId);
  const rounded = Math.round(totalScore);
  const absVal = Math.abs(rounded);
  const sign = rounded < 0 ? '-' : '';
  const scoreStr =
    absVal >= 1_000_000
      ? `${sign}${(absVal / 1_000_000).toFixed(1)}M`
      : absVal >= 10_000
        ? `${sign}${(absVal / 1_000).toFixed(1)}K`
        : `${sign}${absVal.toLocaleString('en-US')}`;

  const candidates = [
    `📊#${shortId} ${scoreStr}分 #${rankNum}`,
    `📊#${shortId}:${scoreStr}分 #${rankNum}`,
    `📊#${shortId} ${scoreStr}分#${rankNum}`,
    `📊#${shortId}:${scoreStr}分#${rankNum}`,
    `📊#${shortId} ${scoreStr}分`,
    `📊#${shortId}:${scoreStr}分`,
    `📊#${shortId} #${rankNum}`,
  ];
  for (const cand of candidates) {
    if (Array.from(cand).length <= 18 && !containsForbiddenStageText(cand)) {
      return cand;
    }
  }
  return safeStageCopy(truncateUnicode(`📊#${shortId} ${scoreStr}分`, 18), `📊#${shortId}`);
}

function getBeijingDayString(now: number): string {
  const utc8 = new Date(now + 8 * 3600 * 1000);
  const y = utc8.getUTCFullYear();
  const m = String(utc8.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc8.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function snapEffectiveLeverage(notional: number, margin: number): LeverageOption {
  const ratio = margin > 0 ? notional / margin : 1;
  let closest: LeverageOption = ALLOWED_LEVERAGES[0];
  let bestDist = Math.abs(ratio - closest);
  for (const lev of ALLOWED_LEVERAGES) {
    const dist = Math.abs(ratio - lev);
    if (dist < bestDist) {
      bestDist = dist;
      closest = lev;
    }
  }
  return closest;
}

const SAFE_ANONYMOUS_PLAYER_NAME = '神秘选手';

/** Ensures viewer nicknames rendered on stage pass Layer-1 OCR compliance (`containsForbiddenStageText === false`). */
function sanitizeStageNickname(raw: string | undefined | null): string {
  const safeDefault = containsForbiddenStageText(DEFAULT_ANONYMOUS_NAME)
    ? SAFE_ANONYMOUS_PLAYER_NAME
    : DEFAULT_ANONYMOUS_NAME;
  const base = sanitizeDisplayName(raw, safeDefault);
  if (!containsForbiddenStageText(base)) return base;
  // Strip any stage-only forbidden words cleanly
  const scrubbed = base
    .replace(
      /(?:平仓|涨停|跌停|封板|炸板|地天板|天地板|散户|游资|韭菜|昨收|狂刷|豪刷|豪掷|盈利|盈亏|回本|收益率|大股东|减持|问询函|业绩预增|成交量|LiveStock|MA5|MA10|VOL)/gi,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (scrubbed && !containsForbiddenStageText(scrubbed)) {
    return scrubbed;
  }
  return safeDefault;
}

/** Defense-in-depth guard guaranteeing ZERO forbidden stage strings leave the server. */
function safeStageCopy(text: string, fallback: string): string {
  if (!containsForbiddenStageText(text)) return text;
  return containsForbiddenStageText(fallback) ? '红绿激战中！' : fallback;
}

const CLOSE_TERM = containsForbiddenStageText('落袋') ? '锁分' : '落袋';
const FOLLOW_GATE_ONBOARDING_HINT = `先点关注领1000分！扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM} · 扣 积分 查分`;
const OPEN_ONBOARDING_HINT = `免关注直接玩！首次发弹幕送1000分 · 扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM} · 扣 积分 查分`;
const FOLLOW_GATE_BUBBLE = '👆 先点关注领1000分！扣1买涨/2买跌';

function normalizeOrderFlowMargin(margin: number): number {
  if (!Number.isFinite(margin) || margin <= 0) return 0;
  const cap = ECONOMY.TABLE_BUY_IN_CAP;
  if (margin <= cap) return margin;
  return cap * (1 + Math.min(1.5, Math.log2(margin / cap) * 0.5));
}

interface PrioritizedAvatarEntry {
  trader: TraderState;
  tier: number;
  lastInter: number;
}

function compareTraderRank(a: TraderState, b: TraderState): number {
  if (b.roundRoi !== a.roundRoi) return b.roundRoi - a.roundRoi;
  if (b.roundPnl !== a.roundPnl) return b.roundPnl - a.roundPnl;
  return b.equity - a.equity;
}

function comparePriorityEntry(a: PrioritizedAvatarEntry, b: PrioritizedAvatarEntry): number {
  if (b.tier !== a.tier) return b.tier - a.tier;
  if (b.lastInter !== a.lastInter) return b.lastInter - a.lastInter;
  if (b.trader.lastActionAt !== a.trader.lastActionAt) {
    return b.trader.lastActionAt - a.trader.lastActionAt;
  }
  return b.trader.joinedAt - a.trader.joinedAt;
}

export class GameSessionManager {
  readonly careerRepo: CareerRepository;

  private readonly nowFn: () => number;
  private readonly rng: () => number;
  private readonly onEffect?: (effect: StageEffectEvent) => void;
  private readonly onEventLog?: (event: LiveEvent) => void;
  private readonly onCareerUpdated?: (leaderboard: CareerLeaderboardEntry[]) => void;
  private readonly onWealthUpdated?: (leaderboard: WealthLeaderboardEntry[]) => void;
  private readonly initialPatternId?: TechnicalPatternId;

  private roundId = 0;
  private hasStartedFirstRound = false;
  private stockCursor = 0; // Start on #01 🍜 深夜烤冷面热度
  private phase: RoundPhase = 'PRE_OPEN';
  private phaseEndsAt = 0;
  private paused = false;
  private pausedAt?: number;

  /** Host-configurable gameplay rules */
  private requireFollowToTrade: boolean;
  private cooldownMs: number;
  private autoReplyEnabled = true;
  private autoReplies: AutoReplyItem[] = [];
  private botAutoReplyIds = new Set<string>();
  private readonly autoResponder = new CommentAutoResponder();

  private market!: MarketEngine;
  /** Bounded active trader pool (Cap 2,000 — positioned real humans never evicted) */
  private traders = new Map<string, TraderState>();
  private traderMeta = new Map<string, TraderInternalMeta>();
  /** Lightweight spectator buffer for pure ENTER pass-bys (Cap 5,000 — 0 SQLite writes!) */
  private spectatorBuffer = new Map<string, LiteSpectator>();
  /** Raw ID -> canonicalId reverse map for convenient lookups */
  private rawIdToCanonical = new Map<string, string>();
  /** In-memory follow claim tracker for non-persistable host/bot test accounts */
  private nonPersistableFollowed = new Set<string>();

  private likeCannon: DualLikeCannonState = {
    bullLikes: 0,
    bearLikes: 0,
    targetLikes: ECONOMY.LIKE_CANNON_TARGET,
    bullTriggerCount: 0,
    bearTriggerCount: 0,
  };
  private lastBullCannonAt = 0;
  private lastBearCannonAt = 0;

  private hype: CrowdHypeState = {
    current: 0,
    target: ECONOMY.LIKE_CANNON_TARGET,
    totalLikesThisRound: 0,
    ralliesTriggered: 0,
  };

  private tradeFeed: TradeFeedItem[] = [];
  private pendingNextRoundGifts: PendingNextRoundGift[] = [];
  private pendingNextRoundShares: PendingNextRoundShare[] = [];
  private rankByUserId = new Map<string, number>();
  private lastEnterBroadcastAt = 0;
  private nextStockCandidates: StockVoteOption[] = [];
  private stockVotes = new Map<string, number>();
  private settlement: RoundSettlementSummary | null = null;

  private totalTrades = 0;
  private totalLiquidations = 0;
  private bullCampRealizedPnl = 0;
  private bearCampRealizedPnl = 0;
  private bestSniper?: {
    userId: string;
    nickname: string;
    tradeRoi: number;
    profit: number;
  };

  private roundStartedAt = 0;
  private nextRandomEventAt = 0;
  private lastHostEventAt = 0;
  private lastMarketEventTemplateId?: string;
  private recentMarketEventTemplateIds: string[] = [];
  private lastRandomCategory?: MarketEventCategory;
  private roundRandomEventsFired = 0;
  private roundCategoryCounts = new Map<MarketEventCategory, number>();
  private usedRandomTemplateIdsThisRound = new Set<string>();

  /** Sliding 8s volatility & mass-wipeout detector for LIQUIDATION_BURST K-line grand spectacle */
  private recentPriceSamples: Array<{ at: number; price: number }> = [];
  private lastWindowAnchorPrice: number = ECONOMY.SCORE_BASE_PRICE;
  private recentWipeoutEvents: Array<{
    at: number;
    side: PositionSide;
    margin: number;
    isBot: boolean;
    sentToMountain: boolean;
  }> = [];
  private lastLiquidationBurstAt = 0;
  private lastLiquidationBurstHadHumans = false;
  /** Tick-driven pin-bar needle recoil state (cleanly stepped in tick(), zero setTimeout leaks) */
  private pendingNeedleRecoil: PendingNeedleRecoil | null = null;

  private dedupLru = new Map<string, number>();
  private recentEventTimestamps: number[] = [];
  private recentEventHead = 0;
  private roomStats: RoomStats = {
    onlineViewers: 0,
    totalLikes: 0,
    eventsPerSec: 0,
  };

  private tickCounter = 0;
  private feedSeq = 0;
  private effectSeq = 0;
  private injectSeq = 0;
  private mutationVersion = 0;
  private rankDataVersion = 0;
  private cachedRankVersion = -1;
  private cachedRankedTraders: TraderState[] = [];

  constructor(options: GameSessionOptions) {
    this.careerRepo = options.careerRepo;
    this.nowFn = options.nowFn ?? Date.now;
    this.rng = options.rng ?? Math.random;
    this.onEffect = options.onEffect;
    this.onEventLog = options.onEventLog;
    this.onCareerUpdated = options.onCareerUpdated;
    this.onWealthUpdated = options.onWealthUpdated;
    this.initialPatternId = options.initialPatternId;
    this.requireFollowToTrade = options.requireFollowToTrade ?? false;
    this.cooldownMs =
      options.cooldownSeconds !== undefined
        ? Math.round(clamp(options.cooldownSeconds, 5, 300) * 1000)
        : ECONOMY.COOLDOWN_MS;
    this.autoReplyEnabled = options.autoReplyEnabled ?? true;
    // Seed roundId from persisted SQLite history/ledger so mid-stream restarts NEVER collide idempotency keys
    this.roundId = this.careerRepo.getLastRoundId();

    const initialStock =
      (options.initialStockCode ? getStockByCode(options.initialStockCode) : undefined) ??
      STOCK_CATALOG[this.stockCursor % STOCK_CATALOG.length];

    this.startNewRound(initialStock, this.nowFn());
  }

  get currentRoundId(): number {
    return this.roundId;
  }

  get currentPhase(): RoundPhase {
    return this.phase;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get marketEngine(): MarketEngine {
    return this.market;
  }

  get traderCount(): number {
    return this.traders.size;
  }

  get spectatorCount(): number {
    return this.spectatorBuffer.size;
  }

  get nonPersistableFollowedCount(): number {
    return this.nonPersistableFollowed.size;
  }

  get stateVersion(): number {
    return this.mutationVersion;
  }

  getRules(): {
    requireFollowToTrade: boolean;
    cooldownSeconds: number;
    autoReplyEnabled: boolean;
  } {
    return {
      requireFollowToTrade: this.requireFollowToTrade,
      cooldownSeconds: Math.round(this.cooldownMs / 1000),
      autoReplyEnabled: this.autoReplyEnabled,
    };
  }

  updateRules(req: HostRulesUpdateRequest): {
    requireFollowToTrade: boolean;
    cooldownSeconds: number;
    autoReplyEnabled: boolean;
  } {
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      throw new Error('Rules update payload must be an object');
    }
    if (req.requireFollowToTrade !== undefined) {
      if (typeof req.requireFollowToTrade !== 'boolean') {
        throw new Error('requireFollowToTrade must be a boolean');
      }
      this.requireFollowToTrade = req.requireFollowToTrade;
    }
    if (req.cooldownSeconds !== undefined) {
      if (typeof req.cooldownSeconds !== 'number' || !Number.isFinite(req.cooldownSeconds)) {
        throw new Error('cooldownSeconds must be a finite number');
      }
      this.cooldownMs = Math.round(clamp(req.cooldownSeconds, 5, 300) * 1000);
    }
    if (req.autoReplyEnabled !== undefined) {
      if (typeof req.autoReplyEnabled !== 'boolean') {
        throw new Error('autoReplyEnabled must be a boolean');
      }
      this.autoReplyEnabled = req.autoReplyEnabled;
    }
    this.mutationVersion += 1;
    return this.getRules();
  }

  triggerPattern(patternId: TechnicalPatternId, now = this.nowFn()): TechnicalPatternState {
    const next = this.market.triggerPattern(patternId);
    const title = safeStageCopy(`⚡ 能量波切换：${next.name}`, '⚡ 能量波已切换');
    const subtitle = safeStageCopy(next.taComment, '新能量波蓄力中！');

    this.pushFeed(
      'EVENT',
      'host',
      '赛场导播',
      safeStageCopy(`⚡ 导播切换能量波：【${next.name}】· ${next.taComment}`, '⚡ 能量波已切换'),
      this.market.currentPrice,
      now,
      { highlight: true }
    );
    this.emitEffect({
      type: 'PATTERN_BREAKOUT',
      timestamp: now,
      title,
      subtitle,
      side: next.category === 'BULLISH' ? 'LONG' : next.category === 'BEARISH' ? 'SHORT' : undefined,
      severity: 'INFO',
    });
    this.mutationVersion += 1;
    return next;
  }

  /**
   * Looks up a trader by canonicalId OR raw bridge/simulator userId.
   */
  getTrader(userId: string): TraderState | undefined {
    const direct = this.traders.get(userId);
    if (direct) return direct;
    const mapped = this.rawIdToCanonical.get(userId);
    if (mapped) return this.traders.get(mapped);
    return (
      this.traders.get(`uid:${userId}`) ??
      this.traders.get(`sec:${userId}`) ??
      this.traders.get(`bot:${userId}`) ??
      this.traders.get(`host:${userId}`)
    );
  }

  getAllTraders(): TraderState[] {
    return Array.from(this.traders.values());
  }

  /**
   * Enriches a persisted SQLite `WalletRecord` with live session presence (`isOnline`, `liveZone`, `liveTotalScore`).
   */
  enrichWalletRecord(record: WalletRecord): HostWalletEntry {
    const trader = this.traders.get(record.canonicalId);
    return {
      canonicalId: record.canonicalId,
      numericUid: record.numericUid,
      nickname: record.nickname,
      avatarUrl: record.avatarUrl ?? trader?.avatarUrl,
      balance: record.balance,
      peakBalance: record.peakBalance,
      lifetimeTradingPnl: record.lifetimeTradingPnl,
      totalRounds: record.totalRounds,
      championships: record.championships,
      top3Count: record.top3Count,
      fansClubLevel: record.fansClubLevel,
      updatedAt: record.updatedAt,
      isOnline: Boolean(trader),
      liveZone: trader ? trader.zone : undefined,
      liveTotalScore: trader ? trader.totalScore : undefined,
    };
  }

  /**
   * Lists persisted real-viewer wallets enriched with live session presence.
   */
  listLocalWallets(options?: { query?: string; limit?: number }): HostWalletEntry[] {
    return this.careerRepo.listWallets(options).map((record) => this.enrichWalletRecord(record));
  }

  /**
   * Atomically updates a viewer's permanent virtual score in SQLite (`viewer_wallets` + `ADMIN_ADJUST`
   * ledger audit row), reconciles their live active `TraderState` if currently online in this session,
   * and triggers immediate career + wealth leaderboard broadcast callbacks.
   */
  adjustViewerPermanentScore(
    params: WalletAdjustParams
  ): WalletAdjustResult & { syncedLiveTrader: boolean } {
    const result = this.careerRepo.adjustWalletBalance({
      ...params,
      now: params.now ?? this.nowFn(),
    });
    const trader = this.traders.get(result.record.canonicalId);
    let syncedLiveTrader = false;

    if (trader) {
      syncedLiveTrader = true;
      trader.isMaterialized = true;
      const meta = this.traderMeta.get(result.record.canonicalId);
      if (meta) {
        meta.scoreActivated = true;
        meta.settledPermanentBalance = result.record.balance;
        meta.peakBalance = Math.max(meta.peakBalance, result.record.balance);
      }

      if (result.delta > 0) {
        this.creditPermanentBonus(trader, result.delta);
      } else if (result.delta < 0) {
        let deductRemaining = round2(Math.abs(result.delta));
        const fromVault = round2(Math.min(Math.max(0, trader.vaultScore), deductRemaining));
        if (fromVault > 0) {
          trader.vaultScore = round2(Math.max(0, trader.vaultScore - fromVault));
          deductRemaining = round2(Math.max(0, deductRemaining - fromVault));
        }
        if (deductRemaining > 0 && trader.cash > 0) {
          const fromCash = round2(Math.min(Math.max(0, trader.cash), deductRemaining));
          if (fromCash > 0) {
            trader.cash = round2(Math.max(0, trader.cash - fromCash));
            const nonBonusTableCapital = round2(
              Math.max(
                0,
                trader.cash + (trader.position?.margin ?? 0) - (trader.roundBonusCapital ?? 0)
              )
            );
            const prevBuyIn = trader.tableBuyIn ?? nonBonusTableCapital;
            trader.tableBuyIn = round2(
              Math.max(0, Math.min(prevBuyIn - fromCash, nonBonusTableCapital))
            );
            trader.roundStartEquity = round2(Math.max(0, trader.roundStartEquity - fromCash));
          }
        }
      }

      this.refreshTraderValuation(trader);
      if (this.phase === 'SETTLEMENT') {
        trader.totalScore = result.record.balance;
      }
      this.rankDataVersion += 1;
      this.mutationVersion += 1;
      this.refreshRankCache();
    }

    this.onCareerUpdated?.(this.careerRepo.getCareerLeaderboard(20));
    this.onWealthUpdated?.(this.careerRepo.getWealthLeaderboard(20));

    return {
      ...result,
      syncedLiveTrader,
    };
  }

  /**
   * Starts a fresh round on the selected meme track, splitting each continuing player's permanent
   * score wallet into `tableBuyIn` (capped at 1,000 / 1,200 lit fansclub) + `vaultScore` with ZERO SQL loops.
   */
  startNewRound(stock: StockDefinition, now = this.nowFn()): void {
    this.roundId += 1;
    const isInitialBoot = !this.hasStartedFirstRound;
    this.hasStartedFirstRound = true;
    this.market = new MarketEngine(stock, now, this.rng, {
      initialPatternId: isInitialBoot ? this.initialPatternId : undefined,
    });
    this.phase = 'PRE_OPEN';
    this.phaseEndsAt = now + TIMING.PHASE_DURATIONS_SEC.PRE_OPEN * 1000;
    this.paused = false;
    this.pausedAt = undefined;
    this.lastEnterBroadcastAt = 0;

    this.likeCannon = {
      bullLikes: 0,
      bearLikes: 0,
      targetLikes: ECONOMY.LIKE_CANNON_TARGET,
      bullTriggerCount: 0,
      bearTriggerCount: 0,
    };
    this.lastBullCannonAt = 0;
    this.lastBearCannonAt = 0;

    this.hype = {
      current: 0,
      target: ECONOMY.LIKE_CANNON_TARGET,
      totalLikesThisRound: 0,
      ralliesTriggered: 0,
    };

    this.settlement = null;
    this.autoReplies = [];
    this.botAutoReplyIds.clear();
    this.autoResponder.reset();
    this.totalTrades = 0;
    this.totalLiquidations = 0;
    this.bullCampRealizedPnl = 0;
    this.bearCampRealizedPnl = 0;
    this.bestSniper = undefined;
    this.roundStartedAt = now;
    this.nextRandomEventAt = 0;
    this.lastHostEventAt = 0;
    this.roundRandomEventsFired = 0;
    this.roundCategoryCounts.clear();
    this.usedRandomTemplateIdsThisRound.clear();
    this.recentPriceSamples = [{ at: now, price: this.market.currentPrice }];
    this.lastWindowAnchorPrice = this.market.currentPrice;
    this.recentWipeoutEvents = [];
    this.lastLiquidationBurstAt = 0;
    this.lastLiquidationBurstHadHumans = false;
    this.pendingNeedleRecoil = null;
    this.stockVotes.clear();
    this.nextStockCandidates = this.buildStockCandidates(stock.code);

    const today = getBeijingDayString(now);
    const idleCutoff = now - TIMING.TRADER_IDLE_PRUNE_SEC * 1000;
    for (const [canonicalId, trader] of this.traders.entries()) {
      const meta = this.traderMeta.get(canonicalId);
      // Never prune real viewers who actively traded in the just-finished 15-min round!
      const tradedLastRound = Boolean(!trader.isBot && meta?.tradedThisRound);
      if (trader.lastActionAt < idleCutoff && !tradedLastRound) {
        this.traders.delete(canonicalId);
        this.traderMeta.delete(canonicalId);
        this.nonPersistableFollowed.delete(canonicalId);
        this.rankDataVersion += 1;
        continue;
      }

      const wallet = meta ? this.careerRepo.peekWallet(meta.identity) : null;

      if (meta && wallet) {
        meta.dailyBailoutDate = wallet.dailyBailoutDate;
        meta.dailyBailoutCount =
          wallet.dailyBailoutDate === today ? (wallet.dailyBailoutCount ?? 0) : 0;
        meta.totalBailoutReceived = wallet.totalBailoutReceived ?? meta.totalBailoutReceived;
      } else if (meta && meta.dailyBailoutDate !== today) {
        meta.dailyBailoutCount = 0;
      }

      // Determine starting permanent wallet balance
      let permanentBalance = wallet
        ? wallet.balance
        : trader.isBot
          ? ECONOMY.INITIAL_SCORE
          : meta
            ? Math.max(0, round2(meta.settledPermanentBalance))
            : Math.max(
                0,
                round2(trader.vaultScore + Math.max(0, trader.equity - (trader.roundBonusCapital ?? 0)))
              );

      // Intra-session round rollover anti-"永赚" rule:
      // - Bots top up to rescueFloor to keep simulated arena crowds active (bots never persist in SQLite).
      // - Real human viewers NEVER receive free permanent score on intra-session round rollovers;
      //   any shortfall below 1 standard unit (500 = ECONOMY.REVIVE_SCORE) is advanced purely as
      //   temporary working capital (`roundBonusCapital`), deducted back at settlement unless profited!
      const rescueFloor = trader.fansClubLit
        ? ECONOMY.FANSCLUB_DAILY_RESCUE_FLOOR
        : ECONOMY.DAILY_RESCUE_FLOOR;
      if (trader.isBot && permanentBalance < ECONOMY.REVIVE_SCORE) {
        permanentBalance = rescueFloor;
      }

      const maxBuyIn = trader.fansClubLit ? ECONOMY.FANSCLUB_TABLE_CAP : ECONOMY.TABLE_BUY_IN_CAP;
      const tableBuyIn = round2(Math.min(permanentBalance, maxBuyIn));
      const vaultScore = round2(Math.max(0, permanentBalance - tableBuyIn));
      const tempPracticeScore =
        !trader.isBot && (!meta || meta.scoreActivated) && tableBuyIn < ECONOMY.REVIVE_SCORE
          ? round2(ECONOMY.REVIVE_SCORE - tableBuyIn)
          : 0;
      const carryRooftopShareBonus =
        meta && meta.pendingRooftopBonus > 0 ? round2(meta.pendingRooftopBonus) : 0;
      const startingBonusCapital = round2(tempPracticeScore + carryRooftopShareBonus);
      const startingTableCash = round2(tableBuyIn + startingBonusCapital);

      const careerExp = wallet?.careerExp ?? trader.careerExp;
      const rankTier = getRankTierForExp(careerExp);

      trader.zone = 'CASH';
      trader.cash = startingTableCash;
      trader.equity = startingTableCash;
      trader.roundStartEquity = startingTableCash;
      trader.tableBuyIn = tableBuyIn;
      trader.roundBonusCapital = startingBonusCapital;
      trader.giftBonusThisRound = 0;
      trader.vaultScore = vaultScore;
      trader.totalScore = round2(startingTableCash + vaultScore);
      trader.roundPnl = 0;
      trader.roundRoi = 0;
      trader.realizedPnl = 0;
      trader.position = null;
      trader.hasGiftShield = false;
      trader.cooldownUntil = 0;
      trader.cooldownTotalMs = 0;
      trader.wealthTier = getWealthTierForEquity(startingTableCash, false).tier;
      trader.rankTierId = rankTier.id;
      trader.rankTierName = rankTier.name;
      trader.rankIcon = rankTier.icon;
      trader.careerExp = careerExp;
      trader.championships = wallet?.championships ?? trader.championships;
      trader.winStreak = wallet?.winStreak ?? trader.winStreak;
      trader.isMarketMaker = false;
      trader.onRooftop = false;
      trader.rooftopSince = undefined;
      trader.reviveReadyAt = undefined;
      trader.reviveLikesProgress = 0;
      trader.reviveLikesNeeded = Math.ceil(this.cooldownMs / ECONOMY.LIKE_REDUCE_COOLDOWN_MS);
      trader.reviveCountThisRound = 0;
      trader.liquidationCountThisRound = 0;
      trader.lastPnlDelta = undefined;

      if (meta) {
        meta.lastText = '';
        meta.lastTextAt = 0;
        meta.usedTenXThisRound = false;
        meta.tradedThisRound = false;
        meta.sharedThisRound = false;
        meta.pendingRooftopBonus = 0;
        meta.pureTradingPnl = 0;
        meta.lastBustedSide = undefined;
        meta.recentFlowTimestamps = [];
        meta.likeWindowEvents = [];
        meta.settledPermanentBalance = permanentBalance;
      }
    }

    // Prune nonPersistableFollowed entries that are no longer active in this session
    if (this.nonPersistableFollowed.size > 0) {
      for (const id of this.nonPersistableFollowed) {
        if (!this.traders.has(id)) {
          this.nonPersistableFollowed.delete(id);
        }
      }
    }

    // Apply any gifts received during the previous round's 20s SETTLEMENT window!
    if (this.pendingNextRoundGifts.length > 0) {
      const queuedGifts = this.pendingNextRoundGifts.splice(0);
      for (const item of queuedGifts) {
        const trader = this.traders.get(item.userId);
        const meta = trader ? this.traderMeta.get(trader.userId) : undefined;
        if (trader) {
          if (item.rule.grantsShield) {
            trader.hasGiftShield = true;
          }
          if (item.rule.grantsCrown) {
            trader.isMarketMaker = true;
          }
          const bonus = item.rule.senderBonusScore;
          if (item.neutralSpectator || !item.side) {
            // Option B spectator gift already permanently credited score on arrival;
            // carry over shield, crown, and donor status cleanly into the new round!
            trader.giftBonusThisRound = round2((trader.giftBonusThisRound ?? 0) + bonus);
            this.refreshTraderValuation(trader);
            trader.lastActionAt = now;
            trader.lastActionKind = 'GIFT';
            trader.lastActionText = safeStageCopy(
              `🎁 跨局护盾与金冠已生效！`,
              '🎁 好礼已生效！'
            );
            if (meta) {
              meta.lastInteractiveAt = now;
            }
            continue;
          }
          if (bonus > 0) {
            trader.cash = round2(trader.cash + bonus);
            trader.roundBonusCapital = round2((trader.roundBonusCapital ?? 0) + bonus);
            trader.giftBonusThisRound = round2((trader.giftBonusThisRound ?? 0) + bonus);
            trader.roundStartEquity = round2(trader.roundStartEquity + bonus);
          }
          this.refreshTraderValuation(trader);
          trader.lastActionAt = now;
          trader.lastActionKind = 'GIFT';
          trader.lastActionText = safeStageCopy(
            `🎁 跨局好礼生效 +${bonus} 分！`,
            '🎁 好礼已生效！'
          );
          if (meta) {
            meta.lastInteractiveAt = now;
          }
        }

        if (item.neutralSpectator || !item.side) {
          continue;
        }

        this.market.scheduleGiftFlow(
          item.side === 'LONG' ? 'BUY' : 'SELL',
          item.rule,
          item.count,
          now
        );

        if (item.rule.hypeBoost > 0) {
          const cappedHype = Math.min(
            item.rule.hypeBoost,
            Math.floor(this.likeCannon.targetLikes * 0.65)
          );
          this.chargeLikeCannon(
            item.side === 'LONG' ? 'BULL' : 'BEAR',
            cappedHype,
            now,
            item.nickname
          );
        }

        this.pushFeed(
          'GIFT',
          item.userId,
          item.nickname,
          safeStageCopy(
            `🎁 ${item.nickname} 结算期好礼【${item.giftName}×${item.count}】已自动继承至本局生效！`,
            `🎁 ${item.nickname} 跨局好礼已生效！`
          ),
          this.market.currentPrice,
          now,
          { notional: item.rule.orderMultiplier, highlight: true, isBot: trader?.isBot ?? false }
        );
      }
    }

    // Apply any daily share boosts received during the previous round's 20s SETTLEMENT window!
    if (this.pendingNextRoundShares.length > 0) {
      const queuedShares = this.pendingNextRoundShares.splice(0);
      for (const item of queuedShares) {
        const trader = this.traders.get(item.userId);
        const meta = trader ? this.traderMeta.get(trader.userId) : undefined;
        if (trader && item.bonus > 0) {
          trader.cash = round2(trader.cash + item.bonus);
          trader.roundBonusCapital = round2((trader.roundBonusCapital ?? 0) + item.bonus);
          trader.roundStartEquity = round2(trader.roundStartEquity + item.bonus);
          this.refreshTraderValuation(trader);
          trader.lastActionAt = now;
          trader.lastActionText = `📣 跨局分享助力 +${item.bonus} 分！`;
          if (meta) {
            meta.lastInteractiveAt = now;
          }
          this.pushFeed(
            'SYSTEM',
            item.userId,
            item.nickname,
            safeStageCopy(
              `📣 ${item.nickname} 结算期分享助力 +${item.bonus} 分已自动继承至本局生效！`,
              `📣 ${item.nickname} 分享助力已生效！`
            ),
            this.market.currentPrice,
            now,
            { highlight: !trader.isBot, isBot: trader.isBot }
          );
        }
      }
    }

    this.rankDataVersion += 1;
    this.mutationVersion += 1;
    this.syncHoldersTelemetryToMarket();
    this.refreshRankCache();

    this.pushFeed(
      'SYSTEM',
      'system',
      '赛场播报',
      safeStageCopy(
        `🔔 第 ${this.roundId} 局开局预热：${stock.name} (${stock.code}) · ${stock.tagline}`,
        `🔔 第 ${this.roundId} 局开局预热！`
      ),
      this.market.currentPrice,
      now,
      { highlight: true }
    );

    this.emitEffect({
      type: 'ROUND_BELL',
      timestamp: now,
      title: safeStageCopy(`第 ${this.roundId} 局 · ${stock.name}`, `第 ${this.roundId} 局开启`),
      subtitle: safeStageCopy(`${PHASE_LABELS.PRE_OPEN} · ${stock.tagline}`, PHASE_LABELS.PRE_OPEN),
      severity: 'INFO',
    });
  }

  /**
   * Unified ingestion pipeline for Simulator, Bridge WS, Dycast WS, HTTP Ingest, and Host Console.
   */
  handleLiveEvent(event: LiveEvent, now = this.nowFn()): boolean {
    if (!event || typeof event !== 'object') return false;

    const dedupKey = `${event.source}:${event.msgId || `${now}_${Math.random()}`}`;
    if (event.msgId && this.dedupLru.has(dedupKey)) {
      return false;
    }
    if (event.msgId) {
      this.rememberDedupKey(dedupKey, now);
    }

    // Filter non-enter MemberMessages (`enterAction !== 1` when present)
    if (event.type === 'ENTER' && event.enterAction !== undefined && event.enterAction !== 1) {
      return false;
    }

    // Validate & pre-filter CHAT spam/forbidden text BEFORE logging, spawning, or materializing any SQLite wallet!
    let preParsedChatCmd: ReturnType<typeof parseDanmakuCommand> | undefined;
    let preSanitizedChatBubble: string | undefined;
    if (event.type === 'CHAT') {
      if (typeof event.content !== 'string') {
        return false;
      }
      const rawTrimmed = event.content.trim();
      if (!rawTrimmed || isHardBlockedSpam(rawTrimmed)) {
        return false;
      }
      preParsedChatCmd = this.parseChatCommandForPhase(rawTrimmed);
      if (!preParsedChatCmd) {
        if (isBlockedSpam(rawTrimmed) || containsForbiddenStageText(rawTrimmed)) {
          return false;
        }
        const safeBubble = sanitizeChatText(rawTrimmed, 14);
        if (!safeBubble || containsForbiddenStageText(safeBubble)) {
          return false;
        }
        preSanitizedChatBubble = safeBubble;
      }
    }

    this.recordThroughput(now);
    this.mutationVersion += 1;
    this.onEventLog?.(event);

    if (event.type === 'ROOM_STATS') {
      this.roomStats.onlineViewers = Math.max(
        event.onlineViewers,
        this.traders.size,
        this.spectatorBuffer.size
      );
      return true;
    }

    if (event.type === 'LIVE_STATUS') {
      if (event.status === 'OFFLINE' || event.status === 'ENDED') {
        this.pushFeed(
          'SYSTEM',
          'system',
          '直播状态',
          `📡 检测到直播间状态变更为 ${event.status}`,
          this.market.currentPrice,
          now
        );
      }
      return true;
    }

    if (!event.user || typeof event.user !== 'object') {
      return false;
    }

    // Resolve unified canonical identity (`uid:` > `sec:` > `nick:`, `anon:<msgId>` isolated, `bot:` isolated)
    const identity = this.careerRepo.resolveIdentity(
      event.user,
      event.source,
      event.msgId,
      event.roomId
    );
    if (event.user.userId && event.user.userId !== identity.canonicalId) {
      this.rememberRawIdMapping(event.user.userId, identity.canonicalId);
    }
    if (event.user.numericUid) {
      this.rememberRawIdMapping(event.user.numericUid, identity.canonicalId);
    }
    if (event.user.secUid) {
      this.rememberRawIdMapping(event.user.secUid, identity.canonicalId);
    }

    // Pure ENTER: Lazy Materialization -> 0 SQLite writes!
    if (event.type === 'ENTER') {
      return this.handleEnterEvent(event, identity, now);
    }

    // Non-command viewer chat & passive screen LIKE taps stay spectator-lightweight (0 SQLite spam, 0 initial score)
    const isNonCommandChat = event.type === 'CHAT' && !preParsedChatCmd;
    const isPassiveLike = event.type === 'LIKE';
    const isFollowGatedTradeCmd =
      event.type === 'CHAT' &&
      Boolean(preParsedChatCmd) &&
      (preParsedChatCmd!.type === 'BUY' ||
        preParsedChatCmd!.type === 'SHORT' ||
        preParsedChatCmd!.type === 'CLOSE' ||
        preParsedChatCmd!.type === 'FLIP') &&
      this.requireFollowToTrade;
    const deferActivation = isNonCommandChat || isPassiveLike || isFollowGatedTradeCmd;
    const trader = this.ensureActiveTrader(
      event.user,
      identity,
      event.source,
      now,
      isNonCommandChat || isPassiveLike,
      deferActivation
    );
    if (!trader) {
      const safeNick = sanitizeStageNickname(event.user.nickname);
      if (!identity.isBot) {
        this.recordSpectator(identity.canonicalId, safeNick, now);
      }
      if (isPassiveLike && event.type === 'LIKE') {
        const rawCount =
          typeof event.count === 'number' && Number.isFinite(event.count)
            ? clamp(Math.floor(event.count), 1, 500)
            : 1;
        this.roomStats.totalLikes += rawCount;
        this.hype.totalLikesThisRound += rawCount;
        return true;
      }
      if (isNonCommandChat && event.type === 'CHAT') {
        this.maybeEmitChatAutoReplyForViewer(
          {
            userId: identity.canonicalId,
            nickname: safeNick,
            avatarUrl: sanitizeHttpUrl(event.user.avatarUrl),
            isBot: identity.isBot,
          },
          event.content.trim(),
          null,
          event.source === 'host-console',
          now
        );
        return true;
      }
      return false;
    }
    const willFollowGateBlock = isFollowGatedTradeCmd && !trader.isFollower;
    if (!isNonCommandChat && !isPassiveLike && !willFollowGateBlock) {
      this.activateInitialScoreIfNeeded(trader, now);
      this.materializeTrader(trader, now);
    }

    switch (event.type) {
      case 'FANSCLUB':
        return this.handleFansclubEvent(trader, event, now);

      case 'FOLLOW':
        return this.handleFollowEvent(trader, now);

      case 'SHARE':
        return this.handleShareEvent(trader, now);

      case 'LIKE':
        return this.handleLikeEvent(trader, event, now);

      case 'GIFT':
        this.handleGiftEvent(trader, event, now);
        return true;

      case 'CHAT':
        return this.handleChatEvent(trader, event, now, preParsedChatCmd, preSanitizedChatBubble);
    }
  }

  /**
   * Advances round FSM, scheduled events, natural Mountain Cooldown expiry, 60/40 market physics,
   * mark-to-market checks, holder telemetry sync, and 5-second batched WAL flush.
   */
  tick(now = this.nowFn()): void {
    if (this.paused) return;

    this.tickCounter += 1;
    this.mutationVersion += 1;
    this.pruneThroughput(now);

    // 1. Check phase transition
    if (now >= this.phaseEndsAt) {
      this.advancePhase(now);
    }

    // 2. Auto-revive any Mountain Cooldown player whose countdown hit 0
    if (this.phase !== 'SETTLEMENT') {
      for (const trader of this.traders.values()) {
        if (trader.onRooftop && trader.cooldownUntil > 0 && now >= trader.cooldownUntil) {
          this.reviveTrader(trader, now, 'TIMER');
        }
      }
    }

    // 3. Random K-Line Event Director (MORNING_SESSION, MIDDAY_EVENT, CLOSING_BELL)
    if (this.isActivePlayPhase() && this.nextRandomEventAt > 0 && now >= this.nextRandomEventAt) {
      const hostRecentlyTriggered =
        this.lastHostEventAt > 0 && now - this.lastHostEventAt < HOST_EVENT_SKIP_WINDOW_MS;
      const nearClosingSettlement =
        this.phase === 'CLOSING_BELL' && this.phaseEndsAt - now < RANDOM_EVENT_CLOSING_GUARD_MS;

      if (hostRecentlyTriggered) {
        // Respect recent Host manual event: skip colliding auto event & reschedule smoothly
        this.nextRandomEventAt =
          this.lastHostEventAt + 12_000 + Math.round(this.rng() * 8_000);
      } else if (this.market.isFrozen(now)) {
        // Defer cleanly until active freeze finishes
        this.nextRandomEventAt = Math.max(now + 2_000, (this.market.frozenUntil ?? now) + 1_500);
      } else if (nearClosingSettlement) {
        // Do not fire brand-new random event in final 4s right before settlement bell
        this.nextRandomEventAt = 0;
      } else {
        const selectedTemplate = this.pickSmartRandomEvent(now);
        if (selectedTemplate) {
          this.applyMarketEvent(selectedTemplate, now, '随机事件', { isRandom: true });
        }
        this.nextRandomEventAt = this.computeNextRandomEventAt(now);
      }
    }

    // 3.5. Drive tick-based pin-bar needle recoil cleanly (zero setTimeout leaks)
    if (
      this.pendingNeedleRecoil &&
      this.pendingNeedleRecoil.remainingTicks > 0 &&
      this.phase !== 'SETTLEMENT' &&
      !this.market.isFrozen(now)
    ) {
      const recoil = this.pendingNeedleRecoil;
      const recoilSignals = this.market.nudgePrice({ deltaPct: recoil.deltaPctPerTick }, now);
      if (recoilSignals.length > 0) {
        this.handleMarketSignals(recoilSignals, now);
      }
      recoil.remainingTicks -= 1;
      if (recoil.remainingTicks <= 0) {
        this.pendingNeedleRecoil = null;
      }
    }

    // 4. Advance 60/40 market engine
    const signals = this.market.tick(now, this.phase);
    this.handleMarketSignals(signals, now);

    // 5. Mark-to-market & Mountain Cooldown / Gift Shield checks
    this.updateAllTradersMarkToMarket(now);

    // 6. Refresh O(1) rank cache & sync real-time active bulls/bears telemetry to MarketEngine every tick
    this.refreshRankCache();
    this.syncHoldersTelemetryToMarket();

    // 7. Periodic 5s WAL batch flush + spectator buffer TTL cleanup + idle stage spectator pruning
    if (this.tickCounter % WALLET_FLUSH_TICKS === 0) {
      this.careerRepo.flushDirtyWallets();
      this.pruneSpectatorBuffer(now);
      this.pruneIdleStageSpectators(now);
    }
  }

  /**
   * Host Director: trigger preset or custom market catalyst event.
   */
  triggerHostEvent(req: HostTriggerEventRequest, now = this.nowFn()): ActiveMarketEvent {
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      throw new Error('Invalid event request payload');
    }

    let template: MarketEventTemplate | undefined;

    if (req.templateId !== undefined) {
      if (typeof req.templateId !== 'string' || !req.templateId.trim()) {
        throw new Error('templateId must be a non-empty string');
      }
      template = getMarketEventTemplate(req.templateId);
      if (!template) {
        throw new Error(`Unknown market event templateId: ${req.templateId}`);
      }
    } else if (req.custom !== undefined) {
      if (!req.custom || typeof req.custom !== 'object' || Array.isArray(req.custom)) {
        throw new Error('custom event payload must be an object');
      }
      if (req.custom.title !== undefined && typeof req.custom.title !== 'string') {
        throw new Error('custom.title must be a string');
      }
      if (req.custom.headline !== undefined && typeof req.custom.headline !== 'string') {
        throw new Error('custom.headline must be a string');
      }

      const rawTitle = (req.custom.title ?? '').trim();
      const rawHeadline = (req.custom.headline ?? '').trim();
      if (
        (rawTitle && containsForbiddenStageText(rawTitle)) ||
        (rawHeadline && containsForbiddenStageText(rawHeadline))
      ) {
        throw new Error('自定义快讯包含禁止上屏敏感词，已被合规拦截');
      }

      const cleanTitle = sanitizeChatText(rawTitle, 20);
      const cleanHeadline = sanitizeChatText(rawHeadline, 60);
      if (
        (cleanTitle && containsForbiddenStageText(cleanTitle)) ||
        (cleanHeadline && containsForbiddenStageText(cleanHeadline))
      ) {
        throw new Error('自定义快讯包含禁止上屏敏感词，已被合规拦截');
      }

      const title = cleanTitle || '主播重磅快讯';
      const headline = cleanHeadline || title;

      const driftPct =
        typeof req.custom.driftPct === 'number' && Number.isFinite(req.custom.driftPct)
          ? clamp(req.custom.driftPct, -0.032, 0.032)
          : 0;
      const volatilityMult =
        typeof req.custom.volatilityMult === 'number' && Number.isFinite(req.custom.volatilityMult)
          ? clamp(req.custom.volatilityMult, 1.0, 1.85)
          : 1.35;
      const durationSec =
        typeof req.custom.durationSec === 'number' && Number.isFinite(req.custom.durationSec)
          ? clamp(req.custom.durationSec, 5, 45)
          : 15;
      const reviveRooftop = req.custom.reviveRooftop === true;

      template = {
        id: `custom_${now}`,
        kind: reviveRooftop
          ? 'POLICY_RESCUE'
          : driftPct > 0.005
            ? 'BULL_NEWS'
            : driftPct < -0.005
              ? 'BEAR_NEWS'
              : 'VOLATILITY_STORM',
        title,
        headline,
        driftPct,
        volatilityMult,
        durationSec,
        reviveRooftop,
        severity: Math.abs(driftPct) >= 0.035 || reviveRooftop ? 'EXTREME' : 'HIGH',
      };
    } else {
      throw new Error('Either templateId or custom event payload is required');
    }

    this.lastHostEventAt = now;
    this.mutationVersion += 1;
    return this.applyMarketEvent(template, now, '主播导播', { isRandom: false });
  }

  /**
   * Moves `this.market.currentPrice` to an exact limit-clamped target price in bounded
   * `MarketEngine.nudgePrice` increments so limit-board signals, OHLC, and EMA trends stay consistent.
   */
  private applyTargetPrice(targetPrice: number, now: number): MarketSignal[] {
    const signals: MarketSignal[] = [];
    const clampedTarget = round2(
      clamp(targetPrice, this.market.limitDownPrice, this.market.limitUpPrice)
    );
    if (!Number.isFinite(clampedTarget) || clampedTarget <= 0) {
      return signals;
    }

    for (let step = 0; step < 6; step++) {
      const curr = this.market.currentPrice;
      if (!Number.isFinite(curr) || curr <= 0) break;
      const diff = clampedTarget - curr;
      if (Math.abs(diff) < 0.005) break;

      const stepDelta = clamp(diff / curr, -0.2, 0.2);
      if (stepDelta === 0) break;

      const stepSignals = this.market.nudgePrice({ deltaPct: stepDelta }, now);
      for (const sig of stepSignals) {
        signals.push(sig);
      }

      if (Math.abs(this.market.currentPrice - curr) < 1e-6) {
        break;
      }
    }

    if (Math.abs(this.market.currentPrice - clampedTarget) >= 0.005) {
      this.market.currentPrice = clampedTarget;
      this.market.highPrice = Math.max(this.market.highPrice, clampedTarget);
      this.market.lowPrice = Math.min(this.market.lowPrice, clampedTarget);
      this.market.activeCandle.high = Math.max(this.market.activeCandle.high, clampedTarget);
      this.market.activeCandle.low = Math.min(this.market.activeCandle.low, clampedTarget);
      this.market.activeCandle.close = clampedTarget;
    }

    return signals;
  }

  /**
   * Host Director: trigger a real physics-driven spectacle on cue:
   * - `NEEDLE_UP` / `NEEDLE_DOWN`: immediate sharp wick spike (~±1.4%, clamped) with >=0.42% shadow
   *   so KLineCanvas fires NEEDLE_STAB immediately, followed by ~0.9% tick-driven recoil over 3 ticks
   *   so KLineCanvas naturally fires NEEDLE_SNAPBACK.
   * - `BREAK_HIGH` / `BREAK_LOW`: pushes live price ~±0.6% past the round's historical high/low
   *   (clamped within limit bounds) so KLineCanvas naturally fires RECORD_BREAK('NEW_HIGH' | 'NEW_LOW').
   * - `REPLAY_INTRO`: broadcasts a `ROUND_BELL` `StageEffectEvent` with `meta: { replayIntro: true }`
   *   without altering prices, candles, or trader positions so connected stages replay the intro animation.
   * - `SURGE_ZOOM_UP` / `SURGE_ZOOM_DOWN`: pure visual camera cue broadcasting a `SURGE_ZOOM`
   *   `StageEffectEvent` during active play without altering prices, candles, or trader positions
   *   (returns a clean no-op skip during `PRE_OPEN` or `SETTLEMENT`).
   */
  triggerSpectacle(action: HostSpectacleAction, now = this.nowFn()): HostSpectacleResult {
    if (!isHostSpectacleAction(action)) {
      throw new Error(`Unknown spectacle action: ${String(action)}`);
    }

    const previousPrice = this.market.currentPrice;

    if (action === 'SURGE_ZOOM_UP' || action === 'SURGE_ZOOM_DOWN') {
      if (this.phase === 'PRE_OPEN' || this.phase === 'SETTLEMENT') {
        const skipReason = safeStageCopy(
          '当前处于准备或结算阶段，仅在对战进行中支持全屏聚焦特写',
          '当前阶段已跳过全屏特写'
        );
        const feedText = safeStageCopy(
          '🔍 当前处于准备或结算阶段，已跳过全屏特写镜头',
          '🔍 已跳过全屏特写镜头'
        );
        return {
          action,
          currentPrice: this.market.currentPrice,
          previousPrice,
          highPrice: this.market.highPrice,
          lowPrice: this.market.lowPrice,
          changePct: this.market.changePct,
          limitStatus: { ...this.market.limitStatus },
          signals: [],
          feedText,
          skipped: true,
          skipReason,
        };
      }

      const dir: 'UP' | 'DOWN' = action === 'SURGE_ZOOM_DOWN' ? 'DOWN' : 'UP';
      const deltaPct = dir === 'UP' ? 2.4 : -2.4;
      const title = safeStageCopy(
        dir === 'UP' ? '🔥 极速上冲 · 实时聚焦！' : '⚡ 猛烈下压 · 实时聚焦！',
        dir === 'UP' ? '🔥 极速上冲聚焦！' : '⚡ 猛烈下压聚焦！'
      );
      const subtitle = safeStageCopy(
        dir === 'UP' ? '全屏镜头锁定实时上冲波动！' : '全屏镜头锁定实时下压波动！',
        '全屏镜头锁定实时波动！'
      );
      const feedText = safeStageCopy(
        dir === 'UP'
          ? '🔍 导播触发上冲全屏特写 · 镜头锁定实时上冲波动'
          : '🔍 导播触发下压全屏特写 · 镜头锁定实时下压波动',
        '🔍 导播触发全屏特写镜头'
      );

      this.emitEffect({
        type: 'SURGE_ZOOM',
        timestamp: now,
        title,
        subtitle,
        side: dir === 'UP' ? 'LONG' : 'SHORT',
        severity: 'EXTREME',
        meta: {
          dir,
          manualZoom: true,
          deltaPct,
        },
      });

      this.mutationVersion += 1;
      this.pushFeed('EVENT', 'host', '主播导播', feedText, this.market.currentPrice, now, {
        highlight: true,
      });

      return {
        action,
        currentPrice: this.market.currentPrice,
        previousPrice,
        highPrice: this.market.highPrice,
        lowPrice: this.market.lowPrice,
        changePct: this.market.changePct,
        limitStatus: { ...this.market.limitStatus },
        signals: [],
        feedText,
      };
    }

    if (action === 'REPLAY_INTRO') {
      const title = safeStageCopy(
        `🎬 新关卡启动演示 · ${this.market.stock.name}`,
        '🎬 新关卡启动演示'
      );
      const subtitle = safeStageCopy(
        `${this.market.stock.code} · 能量引擎点火 · 五大分区依次点亮`,
        '能量引擎点火 · 五大分区依次点亮'
      );
      const feedText = safeStageCopy(
        `🎬 导播触发新局开场动画演示 · ${this.market.stock.name} (${this.market.stock.code})`,
        '🎬 导播触发新局开场动画演示'
      );

      this.emitEffect({
        type: 'ROUND_BELL',
        timestamp: now,
        title,
        subtitle,
        severity: 'INFO',
        meta: { replayIntro: true },
      });

      this.mutationVersion += 1;
      this.pushFeed('EVENT', 'host', '主播导播', feedText, this.market.currentPrice, now, {
        highlight: true,
      });

      return {
        action,
        currentPrice: this.market.currentPrice,
        previousPrice,
        highPrice: this.market.highPrice,
        lowPrice: this.market.lowPrice,
        changePct: this.market.changePct,
        limitStatus: { ...this.market.limitStatus },
        signals: [],
        feedText,
      };
    }

    const refPrice = Math.max(
      0.01,
      this.market.activeCandle.open > 0 ? this.market.activeCandle.open : this.market.prevClose
    );
    let signals: MarketSignal[] = [];
    let spikePrice: number | undefined;
    let feedText = '';

    if (action === 'NEEDLE_UP') {
      const bodyTop = Math.max(this.market.activeCandle.open, this.market.currentPrice);
      const rawSpikeHigh = Math.max(
        bodyTop * (1 + NEEDLE_SPIKE_PCT),
        this.market.activeCandle.high + refPrice * NEEDLE_REPEAT_MIN_EXTEND_PCT
      );
      const spikeHigh = round2(
        clamp(rawSpikeHigh, this.market.limitDownPrice, this.market.limitUpPrice)
      );
      const immediatePrice = round2(
        clamp(
          spikeHigh - refPrice * NEEDLE_INITIAL_SHADOW_PCT,
          this.market.limitDownPrice,
          this.market.limitUpPrice
        )
      );

      signals = this.applyTargetPrice(immediatePrice, now);
      this.market.activeCandle.high = Math.max(this.market.activeCandle.high, spikeHigh);
      this.market.highPrice = Math.max(this.market.highPrice, spikeHigh);
      spikePrice = spikeHigh;

      this.pendingNeedleRecoil = {
        direction: 'UP',
        remainingTicks: NEEDLE_RECOIL_TICKS,
        totalTicks: NEEDLE_RECOIL_TICKS,
        deltaPctPerTick: -(NEEDLE_RECOIL_TOTAL_PCT / NEEDLE_RECOIL_TICKS),
        candleIndex: this.market.activeCandle.index,
      };

      feedText = safeStageCopy(
        `⚡ 导播向上突刺！尖刺探至 ${formatIndexPoints(spikeHigh)} 随即回拉`,
        '⚡ 导播向上突刺回拉！'
      );
    } else if (action === 'NEEDLE_DOWN') {
      const bodyBottom = Math.min(this.market.activeCandle.open, this.market.currentPrice);
      const rawSpikeLow = Math.min(
        bodyBottom * (1 - NEEDLE_SPIKE_PCT),
        this.market.activeCandle.low - refPrice * NEEDLE_REPEAT_MIN_EXTEND_PCT
      );
      const spikeLow = round2(
        clamp(rawSpikeLow, this.market.limitDownPrice, this.market.limitUpPrice)
      );
      const immediatePrice = round2(
        clamp(
          spikeLow + refPrice * NEEDLE_INITIAL_SHADOW_PCT,
          this.market.limitDownPrice,
          this.market.limitUpPrice
        )
      );

      signals = this.applyTargetPrice(immediatePrice, now);
      this.market.activeCandle.low = Math.min(this.market.activeCandle.low, spikeLow);
      this.market.lowPrice = Math.min(this.market.lowPrice, spikeLow);
      spikePrice = spikeLow;

      this.pendingNeedleRecoil = {
        direction: 'DOWN',
        remainingTicks: NEEDLE_RECOIL_TICKS,
        totalTicks: NEEDLE_RECOIL_TICKS,
        deltaPctPerTick: NEEDLE_RECOIL_TOTAL_PCT / NEEDLE_RECOIL_TICKS,
        candleIndex: this.market.activeCandle.index,
      };

      feedText = safeStageCopy(
        `⚡ 导播向下突刺！尖刺探至 ${formatIndexPoints(spikeLow)} 急速回弹`,
        '⚡ 导播向下突刺回弹！'
      );
    } else if (action === 'BREAK_HIGH') {
      this.pendingNeedleRecoil = null;
      let roundHigh = Math.max(
        this.market.highPrice,
        this.market.currentPrice,
        this.market.activeCandle.high
      );
      for (const candle of this.market.candles) {
        if (Number.isFinite(candle.high) && candle.high > roundHigh) {
          roundHigh = candle.high;
        }
      }
      const rawTarget = Math.max(roundHigh * (1 + RECORD_BREAK_MARGIN_PCT), roundHigh + 0.05);
      const targetPrice = round2(
        clamp(rawTarget, this.market.limitDownPrice, this.market.limitUpPrice)
      );

      signals = this.applyTargetPrice(targetPrice, now);
      feedText = safeStageCopy(
        `🔥 导播刷新最高能量！能量冲至 ${formatIndexPoints(this.market.currentPrice)}`,
        '🔥 导播触发刷新最高能量！'
      );
    } else {
      this.pendingNeedleRecoil = null;
      let roundLow = Math.min(
        this.market.lowPrice,
        this.market.currentPrice,
        this.market.activeCandle.low
      );
      for (const candle of this.market.candles) {
        if (Number.isFinite(candle.low) && candle.low < roundLow) {
          roundLow = candle.low;
        }
      }
      const rawTarget = Math.min(roundLow * (1 - RECORD_BREAK_MARGIN_PCT), roundLow - 0.05);
      const targetPrice = round2(
        clamp(rawTarget, this.market.limitDownPrice, this.market.limitUpPrice)
      );

      signals = this.applyTargetPrice(targetPrice, now);
      feedText = safeStageCopy(
        `❄️ 导播刷新最低谷值！能量落至 ${formatIndexPoints(this.market.currentPrice)}`,
        '❄️ 导播触发刷新最低谷值！'
      );
    }

    if (this.market.frozenUntil !== undefined && now < this.market.frozenUntil) {
      this.market.frozenUntil = undefined;
    }

    this.handleMarketSignals(signals, now);
    this.updateAllTradersMarkToMarket(now);
    this.syncHoldersTelemetryToMarket();
    this.mutationVersion += 1;

    this.pushFeed('EVENT', 'host', '主播导播', feedText, this.market.currentPrice, now, {
      highlight: true,
    });

    return {
      action,
      currentPrice: this.market.currentPrice,
      previousPrice,
      spikePrice,
      highPrice: this.market.highPrice,
      lowPrice: this.market.lowPrice,
      changePct: this.market.changePct,
      limitStatus: { ...this.market.limitStatus },
      signals,
      feedText,
    };
  }

  /**
   * Host Director: manual price nudge, spectacle cue, test ceiling/floor seal, or break board.
   */
  nudgePrice(req: HostNudgeOrSpectacleRequest, now = this.nowFn()): MarketSignal[] {
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      throw new Error('Invalid price nudge request');
    }
    if (req.action !== undefined) {
      if (!isHostSpectacleAction(req.action)) {
        throw new Error(`Unknown spectacle action: ${String(req.action)}`);
      }
      return this.triggerSpectacle(req.action, now).signals;
    }
    if (req.preset !== undefined && isHostSpectacleAction(req.preset)) {
      return this.triggerSpectacle(req.preset, now).signals;
    }
    if (
      req.preset !== undefined &&
      (typeof req.preset !== 'string' || !VALID_NUDGE_PRESETS.has(req.preset))
    ) {
      throw new Error(`Unknown nudge preset: ${String(req.preset)}`);
    }
    if (
      req.deltaPct !== undefined &&
      (typeof req.deltaPct !== 'number' || !Number.isFinite(req.deltaPct))
    ) {
      throw new Error('deltaPct must be a finite number');
    }

    this.pendingNeedleRecoil = null;
    const signals = this.market.nudgePrice(req, now);

    if (req.preset === 'BREAK_BOARD' && signals.length === 0) {
      return signals;
    }

    this.handleMarketSignals(signals, now);
    this.updateAllTradersMarkToMarket(now);
    this.syncHoldersTelemetryToMarket();
    this.mutationVersion += 1;

    const label =
      req.preset === 'SEAL_LIMIT_UP'
        ? '导播冲顶测试'
        : req.preset === 'SEAL_LIMIT_DOWN'
          ? '导播触底测试'
          : req.preset === 'BREAK_BOARD'
            ? '导播破盾反转'
            : `导播微调能量 ${formatSignedPct(req.deltaPct ?? 0)}`;

    this.pushFeed(
      'EVENT',
      'host',
      '主播导播',
      safeStageCopy(
        `🎛️ ${label} · 当前能量 ${formatIndexPoints(this.market.currentPrice)}`,
        '🎛️ 导播能量微调'
      ),
      this.market.currentPrice,
      now
    );

    return signals;
  }

  /**
   * Host Director: control round lifecycle, phase jumping, pause/resume, track switch, season reset.
   */
  controlRound(req: HostRoundControlRequest, now = this.nowFn()): void {
    switch (req.action) {
      case 'PAUSE': {
        if (!this.paused) {
          this.paused = true;
          this.pausedAt = now;
        }
        break;
      }

      case 'RESUME': {
        if (this.paused) {
          const delta = this.pausedAt ? Math.max(0, now - this.pausedAt) : 0;
          this.phaseEndsAt += delta;
          this.roundStartedAt += delta;
          if (this.nextRandomEventAt > 0) {
            this.nextRandomEventAt += delta;
          }
          if (this.lastHostEventAt > 0) {
            this.lastHostEventAt += delta;
          }
          if (this.lastLiquidationBurstAt > 0) {
            this.lastLiquidationBurstAt += delta;
          }
          for (const sample of this.recentPriceSamples) {
            sample.at += delta;
          }
          for (const wipe of this.recentWipeoutEvents) {
            wipe.at += delta;
          }
          for (const trader of this.traders.values()) {
            if (trader.onRooftop && trader.cooldownUntil > 0) {
              trader.cooldownUntil += delta;
              trader.reviveReadyAt = trader.cooldownUntil;
            }
          }
          this.market.shiftTime(delta);
          this.paused = false;
          this.pausedAt = undefined;
        }
        break;
      }

      case 'NEXT_ROUND': {
        if (this.phase !== 'SETTLEMENT') {
          this.finalizeInterruptedRound(now);
        }
        const nextStock = this.pickWinningNextStock();
        this.startNewRound(nextStock, now);
        break;
      }

      case 'SKIP_TO_PHASE': {
        if (!req.phase || !PHASE_ORDER.includes(req.phase)) {
          throw new Error(`Invalid target phase: ${String(req.phase)}`);
        }
        if (this.phase === 'SETTLEMENT') {
          if (req.phase === 'SETTLEMENT') {
            this.phaseEndsAt = now + TIMING.PHASE_DURATIONS_SEC.SETTLEMENT * 1000;
            break;
          }
          const nextStock = this.pickWinningNextStock();
          this.startNewRound(nextStock, now);
          if (req.phase !== 'PRE_OPEN') {
            this.enterPhase(req.phase, now);
          }
          break;
        }
        this.enterPhase(req.phase, now);
        break;
      }

      case 'SWITCH_STOCK': {
        if (!req.stockCode) {
          throw new Error('stockCode is required for SWITCH_STOCK');
        }
        const targetStock = getStockByCode(req.stockCode);
        if (!targetStock) {
          throw new Error(`Unknown stock code: ${req.stockCode}`);
        }
        if (this.phase !== 'SETTLEMENT') {
          this.finalizeInterruptedRound(now);
        }
        this.startNewRound(targetStock, now);
        break;
      }

      case 'RESET_SEASON': {
        this.careerRepo.resetSeason();
        this.nonPersistableFollowed.clear();
        this.pendingNextRoundGifts = [];
        this.pendingNextRoundShares = [];
        const baseTier = getRankTierForExp(0);
        for (const trader of this.traders.values()) {
          trader.careerExp = 0;
          trader.championships = 0;
          trader.winStreak = 0;
          trader.vaultScore = 0;
          trader.totalScore = round2(trader.equity);
          trader.rankTierId = baseTier.id;
          trader.rankTierName = baseTier.name;
          trader.rankIcon = baseTier.icon;
          const meta = this.traderMeta.get(trader.userId);
          if (meta) {
            meta.settledPermanentBalance = round2(
              Math.max(0, trader.equity - (trader.roundBonusCapital ?? 0))
            );
            meta.dailyBailoutCount = 0;
            meta.dailyBailoutDate = undefined;
            meta.totalBailoutReceived = 0;
            meta.claimedFollowAt = undefined;
            meta.claimedFansclubAt = undefined;
            meta.lastShareDay = undefined;
            meta.pendingRooftopBonus = 0;
            meta.lifetimeTradingPnl = 0;
            meta.peakBalance = meta.settledPermanentBalance;
            meta.badges = [];
          }
        }
        this.onCareerUpdated?.([]);
        this.onWealthUpdated?.([]);
        this.pushFeed(
          'SYSTEM',
          'host',
          '主播导播',
          '🧹 新赛季已开启，生涯段位与积分榜已重置！',
          this.market.currentPrice,
          now,
          { highlight: true }
        );
        break;
      }

      case 'GO_LIVE_CLEAN': {
        this.goLiveClean(
          {
            includeHostTestUsers: req.includeHostTestUsers !== false,
            stockCode: req.stockCode,
          },
          now
        );
        break;
      }

      default:
        throw new Error(`Unknown round control action: ${String((req as { action?: unknown }).action)}`);
    }
    this.rankDataVersion += 1;
    this.mutationVersion += 1;
  }

  /**
   * Immediately purges all simulated bots (and optionally host/rehearsal test accounts) from the
   * live arena, clearing their open positions, active flow telemetry, votes, and stale feed entries
   * without ever touching persisted real viewer wallets in SQLite.
   */
  purgeSimulatedTraders(options?: {
    includeHostTestUsers?: boolean;
  }): { purgedBots: number; purgedTestUsers: number } {
    const includeHostTestUsers = Boolean(options?.includeHostTestUsers);
    const purgedIds = new Set<string>();
    let purgedBots = 0;
    let purgedTestUsers = 0;

    for (const [canonicalId, trader] of this.traders.entries()) {
      const meta = this.traderMeta.get(canonicalId);
      const isBot =
        trader.isBot ||
        meta?.identity.tier === 'BOT' ||
        canonicalId.startsWith('bot:') ||
        canonicalId.startsWith('sim_bot_');
      const isHostTest =
        !isBot &&
        includeHostTestUsers &&
        (meta?.identity.tier === 'HOST_TEST' ||
          meta?.source === 'host-console' ||
          canonicalId.startsWith('host:') ||
          HOST_TEST_USER_ID_RE.test(canonicalId));

      if (isBot) {
        purgedBots += 1;
        purgedIds.add(canonicalId);
      } else if (isHostTest) {
        purgedTestUsers += 1;
        purgedIds.add(canonicalId);
      }
    }

    if (purgedIds.size > 0) {
      for (const id of purgedIds) {
        this.traders.delete(id);
        this.traderMeta.delete(id);
        this.nonPersistableFollowed.delete(id);
        this.stockVotes.delete(id);
        this.spectatorBuffer.delete(id);
      }
      for (const [rawId, canonicalId] of this.rawIdToCanonical.entries()) {
        if (purgedIds.has(canonicalId)) {
          this.rawIdToCanonical.delete(rawId);
        }
      }
      if (this.pendingNextRoundGifts.length > 0) {
        this.pendingNextRoundGifts = this.pendingNextRoundGifts.filter(
          (g) => !purgedIds.has(g.userId)
        );
      }
      if (this.pendingNextRoundShares.length > 0) {
        this.pendingNextRoundShares = this.pendingNextRoundShares.filter(
          (s) => !purgedIds.has(s.userId)
        );
      }
      this.tradeFeed = this.tradeFeed.filter(
        (item) => !item.isBot && !purgedIds.has(item.userId)
      );
      this.recentWipeoutEvents = this.recentWipeoutEvents.filter((w) => !w.isBot);
      if (this.bestSniper && purgedIds.has(this.bestSniper.userId)) {
        this.bestSniper = undefined;
      }
      this.recomputeStockVotes();
    }

    if (this.autoReplies.length > 0) {
      this.autoReplies = this.autoReplies.filter((item) => {
        const isBotReply =
          this.botAutoReplyIds.has(item.id) ||
          purgedIds.has(item.userId) ||
          item.userId.startsWith('bot:') ||
          item.userId.startsWith('sim_bot_');
        const isPurgedHostTest =
          includeHostTestUsers &&
          (purgedIds.has(item.userId) ||
            item.userId.startsWith('host:') ||
            HOST_TEST_USER_ID_RE.test(item.userId));
        if (isBotReply || isPurgedHostTest) {
          this.botAutoReplyIds.delete(item.id);
          return false;
        }
        return true;
      });
    }
    this.autoResponder.clearBotTimestamps(purgedIds);

    if (includeHostTestUsers && this.spectatorBuffer.size > 0) {
      for (const id of this.spectatorBuffer.keys()) {
        if (id.startsWith('host:') || HOST_TEST_USER_ID_RE.test(id)) {
          this.spectatorBuffer.delete(id);
        }
      }
    }

    this.rankDataVersion += 1;
    this.mutationVersion += 1;
    this.syncHoldersTelemetryToMarket();
    this.refreshRankCache();

    // If zero active positioned traders remain after purging bots, clear residual bot order flow
    let remainingActivePositions = 0;
    for (const trader of this.traders.values()) {
      if (!trader.onRooftop && trader.position) {
        remainingActivePositions += 1;
      }
    }
    if (remainingActivePositions === 0 && (purgedBots > 0 || purgedTestUsers > 0)) {
      this.market.clearOrderFlow();
    }

    if (purgedBots > 0 || purgedTestUsers > 0) {
      this.roomStats.onlineViewers = Math.max(this.traders.size, this.spectatorBuffer.size);
    }

    return { purgedBots, purgedTestUsers };
  }

  /**
   * Trims specific simulated bot userIds (used when host lowers targetBotCount live, e.g. 65 -> 3 or 0).
   * Strictly ignores non-bot real viewers and host test accounts.
   */
  removeSimulatedBotsByIds(rawBotUserIds: readonly string[]): number {
    if (rawBotUserIds.length === 0) return 0;
    const removedCanonical = new Set<string>();
    for (const rawId of rawBotUserIds) {
      const canonical = this.rawIdToCanonical.get(rawId) ?? rawId;
      const trader = this.traders.get(canonical);
      const meta = this.traderMeta.get(canonical);
      const isBot =
        Boolean(trader?.isBot) ||
        meta?.identity.tier === 'BOT' ||
        canonical.startsWith('bot:') ||
        canonical.startsWith('sim_bot_');
      if (!isBot) continue;
      if (this.traders.delete(canonical)) {
        removedCanonical.add(canonical);
      }
      this.traderMeta.delete(canonical);
      this.nonPersistableFollowed.delete(canonical);
      this.stockVotes.delete(canonical);
      this.spectatorBuffer.delete(canonical);
      this.rawIdToCanonical.delete(rawId);
    }

    if (removedCanonical.size === 0) return 0;

    for (const [rawId, canonicalId] of this.rawIdToCanonical.entries()) {
      if (removedCanonical.has(canonicalId)) {
        this.rawIdToCanonical.delete(rawId);
      }
    }
    if (this.pendingNextRoundGifts.length > 0) {
      this.pendingNextRoundGifts = this.pendingNextRoundGifts.filter(
        (g) => !removedCanonical.has(g.userId)
      );
    }
    if (this.pendingNextRoundShares.length > 0) {
      this.pendingNextRoundShares = this.pendingNextRoundShares.filter(
        (s) => !removedCanonical.has(s.userId)
      );
    }
    this.recomputeStockVotes();
    this.rankDataVersion += 1;
    this.mutationVersion += 1;
    this.syncHoldersTelemetryToMarket();
    this.refreshRankCache();

    let remainingActivePositions = 0;
    for (const trader of this.traders.values()) {
      if (!trader.onRooftop && trader.position) {
        remainingActivePositions += 1;
      }
    }
    if (remainingActivePositions === 0) {
      this.market.clearOrderFlow();
    }
    this.roomStats.onlineViewers = Math.max(this.traders.size, this.spectatorBuffer.size);
    return removedCanonical.size;
  }

  /**
   * 1-click "正式开播清场": purges all simulated bots & rehearsal test users, clears stale
   * feeds/cannons/pending gifts, preserves real viewer SQLite scores, and opens a clean new round.
   */
  goLiveClean(
    options?: { includeHostTestUsers?: boolean; stockCode?: string },
    now = this.nowFn()
  ): { purgedBots: number; purgedTestUsers: number; roundId: number } {
    const { purgedBots, purgedTestUsers } = this.purgeSimulatedTraders({
      includeHostTestUsers: options?.includeHostTestUsers !== false,
    });

    if (this.phase !== 'SETTLEMENT') {
      this.finalizeInterruptedRound(now);
    }

    this.tradeFeed = [];
    this.autoReplies = [];
    this.botAutoReplyIds.clear();
    this.autoResponder.reset();
    this.pendingNextRoundGifts = [];
    this.pendingNextRoundShares = [];
    this.recentEventTimestamps = [];
    this.recentEventHead = 0;
    this.roomStats = {
      onlineViewers: Math.max(this.traders.size, this.spectatorBuffer.size),
      totalLikes: 0,
      eventsPerSec: 0,
    };

    const requestedStock = options?.stockCode ? getStockByCode(options.stockCode) : undefined;
    const targetStock = requestedStock ?? STOCK_CATALOG[0] ?? this.market.stock;
    this.stockCursor = Math.max(
      0,
      STOCK_CATALOG.findIndex((s) => s.code === targetStock.code)
    );
    this.startNewRound(targetStock, now);

    return { purgedBots, purgedTestUsers, roundId: this.roundId };
  }

  /**
   * Host Director: inject synthetic viewer action through the exact same LiveEvent pipeline.
   */
  injectHostAction(req: HostInjectActionRequest, now = this.nowFn()): boolean {
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      throw new Error('Invalid inject action payload');
    }
    if (typeof req.kind !== 'string' || !VALID_HOST_INJECT_KINDS.has(req.kind)) {
      throw new Error(`Invalid inject kind: ${String(req.kind)}`);
    }
    if (req.nickname !== undefined && typeof req.nickname !== 'string') {
      throw new Error('nickname must be a string');
    }
    if (req.userId !== undefined && typeof req.userId !== 'string') {
      throw new Error('userId must be a string');
    }
    if (req.content !== undefined && typeof req.content !== 'string') {
      throw new Error('content must be a string');
    }
    if (req.giftName !== undefined && typeof req.giftName !== 'string') {
      throw new Error('giftName must be a string');
    }
    if (req.avatarUrl !== undefined && typeof req.avatarUrl !== 'string') {
      throw new Error('avatarUrl must be a string');
    }

    let safeAvatarUrl: string | undefined;
    if (req.avatarUrl !== undefined && req.avatarUrl.trim() !== '') {
      safeAvatarUrl = sanitizeHttpUrl(req.avatarUrl);
      if (!safeAvatarUrl) {
        throw new Error('avatarUrl must be a valid http(s) URL');
      }
    }

    let safeFansClubLevel: number | undefined;
    if (req.fansClubLevel !== undefined) {
      if (typeof req.fansClubLevel !== 'number' || !Number.isFinite(req.fansClubLevel)) {
        throw new Error('fansClubLevel must be a finite number');
      }
      safeFansClubLevel = clamp(Math.floor(req.fansClubLevel), 0, 100);
    }

    let safePayGrade: number | undefined;
    if (req.payGrade !== undefined) {
      if (typeof req.payGrade !== 'number' || !Number.isFinite(req.payGrade)) {
        throw new Error('payGrade must be a finite number');
      }
      safePayGrade = clamp(Math.floor(req.payGrade), 0, 100);
    }

    if (
      req.likeCount !== undefined &&
      (typeof req.likeCount !== 'number' || !Number.isFinite(req.likeCount))
    ) {
      throw new Error('likeCount must be a finite number');
    }
    if (
      req.giftCount !== undefined &&
      (typeof req.giftCount !== 'number' || !Number.isFinite(req.giftCount))
    ) {
      throw new Error('giftCount must be a finite number');
    }
    if (
      req.diamondCount !== undefined &&
      (typeof req.diamondCount !== 'number' || !Number.isFinite(req.diamondCount))
    ) {
      throw new Error('diamondCount must be a finite number');
    }

    this.injectSeq += 1;
    const nickname = sanitizeStageNickname(req.nickname || '测试选手');
    const userId =
      req.userId && req.userId.trim()
        ? req.userId.trim()
        : `host_viewer_${hashString(nickname)}`;

    const existing = this.getTrader(userId);
    const followStatus: 0 | 1 | 2 | undefined =
      req.isFollower === false
        ? 0
        : req.isFollower === true
          ? 1
          : req.fansClubLit || (safeFansClubLevel ?? 0) >= 1
            ? 1
            : existing
              ? existing.isFollower
                ? 1
                : 0
              : req.kind === 'ENTER'
                ? 0
                : 1;

    const user: LiveUser = {
      userId,
      nickname,
      avatarUrl: safeAvatarUrl,
      followStatus,
      fansClubLevel: safeFansClubLevel,
      fansClubStatus: req.fansClubLit ? 1 : safeFansClubLevel ? 1 : 0,
      payGrade: safePayGrade,
      isBot: false,
    };

    const msgId = `host_${now}_${this.injectSeq}`;

    switch (req.kind) {
      case 'ENTER':
        return this.handleLiveEvent(
          { type: 'ENTER', msgId, source: 'host-console', timestamp: now, user, enterAction: 1 },
          now
        );

      case 'CHAT':
        return this.handleLiveEvent(
          {
            type: 'CHAT',
            msgId,
            source: 'host-console',
            timestamp: now,
            user,
            content: req.content ?? '1',
          },
          now
        );

      case 'LIKE': {
        const safeLikeCount =
          typeof req.likeCount === 'number' && Number.isFinite(req.likeCount)
            ? clamp(Math.floor(req.likeCount), 1, 500)
            : 10;
        return this.handleLiveEvent(
          {
            type: 'LIKE',
            msgId,
            source: 'host-console',
            timestamp: now,
            user,
            count: safeLikeCount,
          },
          now
        );
      }

      case 'GIFT': {
        const count =
          typeof req.giftCount === 'number' && Number.isFinite(req.giftCount)
            ? clamp(Math.floor(req.giftCount), 1, MAX_GIFT_COUNT)
            : 1;
        const giftName = req.giftName?.trim() || '小心心';
        const diamondCount =
          typeof req.diamondCount === 'number' && Number.isFinite(req.diamondCount)
            ? clamp(Math.floor(req.diamondCount), 0, MAX_GIFT_DIAMONDS)
            : 0;
        return this.handleLiveEvent(
          {
            type: 'GIFT',
            msgId,
            source: 'host-console',
            timestamp: now,
            user,
            giftId: `gift_${hashString(giftName)}`,
            giftName,
            count,
            diamondCount,
            totalDiamonds:
              diamondCount > 0 ? clamp(diamondCount * count, 0, MAX_GIFT_DIAMONDS) : 0,
          },
          now
        );
      }

      case 'FOLLOW':
        return this.handleLiveEvent(
          { type: 'FOLLOW', msgId, source: 'host-console', timestamp: now, user },
          now
        );

      case 'SHARE':
        return this.handleLiveEvent(
          { type: 'SHARE', msgId, source: 'host-console', timestamp: now, user },
          now
        );

      case 'FANSCLUB': {
        const level = Math.max(1, safeFansClubLevel ?? 1);
        return this.handleLiveEvent(
          {
            type: 'FANSCLUB',
            msgId,
            source: 'host-console',
            timestamp: now,
            user: { ...user, fansClubLevel: level, fansClubStatus: 1 },
            level,
            action: 'JOIN',
          },
          now
        );
      }
    }
  }

  /**
   * Builds the full authoritative 4Hz GameStateSnapshot with V2 TA pattern, real OrderFlowTelemetry,
   * Dual Like Cannon, follow-gate rules, and fair ROI% leaderboard.
   */
  getSnapshot(
    simulatorConfig: SimulatorConfig = DEFAULT_SIMULATOR_CONFIG,
    bridgeStatus: BridgeStatusSummary = DEFAULT_BRIDGE_STATUS,
    now = this.nowFn()
  ): GameStateSnapshot {
    const totalTraders = this.traders.size;
    const ranked =
      this.cachedRankVersion === this.rankDataVersion
        ? this.cachedRankedTraders
        : this.computeAndCacheRankedTraders();

    const topCount = Math.min(15, ranked.length);
    const leaderboard: LeaderboardEntry[] = new Array(topCount);
    const top15Ids = new Set<string>();
    for (let idx = 0; idx < topCount; idx++) {
      const t = ranked[idx];
      top15Ids.add(t.userId);
      leaderboard[idx] = {
        rank: idx + 1,
        userId: t.userId,
        nickname: t.nickname,
        avatarUrl: t.avatarUrl,
        equity: t.equity,
        totalScore: t.totalScore,
        roundPnl: t.roundPnl,
        roundRoi: t.roundRoi,
        rankIcon: t.rankIcon,
        rankTierName: t.rankTierName,
        side: t.onRooftop ? 'ROOFTOP' : (t.position?.side ?? 'CASH'),
        leverage: t.position?.leverage ?? t.leverage,
        fansClubLevel: t.fansClubLevel || undefined,
        isBot: t.isBot,
        isMarketMaker: t.isMarketMaker,
      };
    }

    const top1Id = topCount > 0 && leaderboard[0].roundPnl > 0 ? leaderboard[0].userId : undefined;

    // Single pass: aggregate sentiment + pre-compute priority sort keys once per trader (O(N) Map/Set lookups
    // instead of O(N log N) inside comparator) + bucket into zones in exact insertion order!
    let bullCount = 0;
    let bearCount = 0;
    let cashCount = 0;
    let rooftopCount = 0;
    let bullNotional = 0;
    let bearNotional = 0;
    let activeBuyScore = 0;
    let activeSellScore = 0;

    const bullBucket: PrioritizedAvatarEntry[] = [];
    const bearBucket: PrioritizedAvatarEntry[] = [];
    const cashBucket: PrioritizedAvatarEntry[] = [];
    const rooftopBucket: PrioritizedAvatarEntry[] = [];

    for (const t of this.traders.values()) {
      const pos = t.position;
      if (t.onRooftop) {
        rooftopCount += 1;
      } else if (pos !== null && pos.side === 'LONG') {
        bullCount += 1;
        bullNotional += pos.notional;
        activeBuyScore += t.equity;
      } else if (pos !== null && pos.side === 'SHORT') {
        bearCount += 1;
        bearNotional += pos.notional;
        activeSellScore += t.equity;
      } else {
        cashCount += 1;
      }

      const meta = this.traderMeta.get(t.userId);
      const lastInter = meta?.lastInteractiveAt ?? 0;
      let tier: number;
      if (!t.isBot) {
        const recentlyInteractive =
          lastInter > 0 && now - lastInter <= RECENT_INTERACTIVE_WINDOW_MS;
        if (recentlyInteractive || t.isMarketMaker || top15Ids.has(t.userId)) {
          tier = 5;
        } else if (!t.onRooftop && pos !== null) {
          tier = 4;
        } else if (t.onRooftop) {
          tier = 3;
        } else {
          tier = 2;
        }
      } else if (t.isMarketMaker || pos !== null || top15Ids.has(t.userId)) {
        tier = 1;
      } else {
        tier = 0;
      }

      const entry: PrioritizedAvatarEntry = { trader: t, tier, lastInter };
      if (t.onRooftop || t.zone === 'ROOFTOP') {
        rooftopBucket.push(entry);
      } else if (pos?.side === 'LONG' || t.zone === 'BULL') {
        bullBucket.push(entry);
      } else if (pos?.side === 'SHORT' || t.zone === 'BEAR') {
        bearBucket.push(entry);
      } else {
        cashBucket.push(entry);
      }
    }

    this.market.setActiveHoldersTelemetry(bullCount, bearCount, activeBuyScore, activeSellScore);

    const totalDirectionalNotional = bullNotional + bearNotional;
    const bullPowerPct =
      totalDirectionalNotional > 0
        ? Math.round((bullNotional / totalDirectionalNotional) * 100)
        : 50;

    const sentiment: MarketSentiment = {
      bullCount,
      bearCount,
      cashCount,
      rooftopCount,
      bullNotional: round2(bullNotional),
      bearNotional: round2(bearNotional),
      bullPowerPct,
    };

    const underdogCamp: 'BULL' | 'BEAR' | null =
      bullCount + bearCount >= 4
        ? bullPowerPct < 30
          ? 'BULL'
          : bullPowerPct > 70
            ? 'BEAR'
            : null
        : null;

    // Smart 120-avatar prioritization with strict per-zone quotas so passive ENTER bursts
    // can NEVER hijack active BULL/BEAR traders or recent `查` (QUERY) users out of snapshot.traders!
    if (bullBucket.length > 1) bullBucket.sort(comparePriorityEntry);
    if (bearBucket.length > 1) bearBucket.sort(comparePriorityEntry);
    if (cashBucket.length > 1) cashBucket.sort(comparePriorityEntry);
    if (rooftopBucket.length > 1) rooftopBucket.sort(comparePriorityEntry);

    const maxVisible = ECONOMY.MAX_VISIBLE_AVATARS;
    const cashBaseTake = Math.min(cashBucket.length, STAGE_CASH_QUOTA);
    const rooftopBaseTake = Math.min(rooftopBucket.length, STAGE_ROOFTOP_QUOTA);
    const directionalBudget = Math.max(0, maxVisible - cashBaseTake - rooftopBaseTake);

    const halfDir = Math.floor(directionalBudget / 2);
    let bullTake = Math.min(bullBucket.length, halfDir);
    let bearTake = Math.min(bearBucket.length, directionalBudget - bullTake);
    if (bullTake + bearTake < directionalBudget) {
      const extraBull = Math.min(
        bullBucket.length - bullTake,
        directionalBudget - bullTake - bearTake
      );
      bullTake += extraBull;
      const extraBear = Math.min(
        bearBucket.length - bearTake,
        directionalBudget - bullTake - bearTake
      );
      bearTake += extraBear;
    }

    const selected: PrioritizedAvatarEntry[] = [];
    for (let i = 0; i < bullTake; i++) selected.push(bullBucket[i]);
    for (let i = 0; i < bearTake; i++) selected.push(bearBucket[i]);
    for (let i = 0; i < rooftopBaseTake; i++) selected.push(rooftopBucket[i]);
    for (let i = 0; i < cashBaseTake; i++) selected.push(cashBucket[i]);

    // Fill any unused quota (e.g. quiet or pre-open room) with remaining traders
    if (selected.length < maxVisible) {
      const leftovers: PrioritizedAvatarEntry[] = [];
      for (let i = bullTake; i < bullBucket.length; i++) leftovers.push(bullBucket[i]);
      for (let i = bearTake; i < bearBucket.length; i++) leftovers.push(bearBucket[i]);
      for (let i = rooftopBaseTake; i < rooftopBucket.length; i++) leftovers.push(rooftopBucket[i]);
      for (let i = cashBaseTake; i < cashBucket.length; i++) leftovers.push(cashBucket[i]);
      if (leftovers.length > 1) leftovers.sort(comparePriorityEntry);
      const needed = maxVisible - selected.length;
      for (let i = 0; i < needed && i < leftovers.length; i++) {
        selected.push(leftovers[i]);
      }
    }

    if (selected.length > 1) selected.sort(comparePriorityEntry);

    const visibleTraders: TraderState[] = new Array(selected.length);
    for (let i = 0; i < selected.length; i++) {
      const t = selected[i].trader;
      visibleTraders[i] = {
        ...t,
        wealthTier:
          t.userId === top1Id && !t.onRooftop && t.equity > ECONOMY.INITIAL_SCORE
            ? 'STOCK_GOD'
            : t.wealthTier,
        position: t.position ? { ...t.position } : null,
      };
    }

    const effectiveNow = this.paused && this.pausedAt ? this.pausedAt : now;
    const phaseRemainingSec = Math.max(0, Math.ceil((this.phaseEndsAt - effectiveNow) / 1000));
    const bullCooldownMs =
      this.lastBullCannonAt > 0
        ? Math.max(0, ECONOMY.LIKE_CANNON_COOLDOWN_MS - (now - this.lastBullCannonAt))
        : 0;
    const bearCooldownMs =
      this.lastBearCannonAt > 0
        ? Math.max(0, ECONOMY.LIKE_CANNON_COOLDOWN_MS - (now - this.lastBearCannonAt))
        : 0;

    return {
      serverTime: now,
      roundId: this.roundId,
      roundStartedAt: this.roundStartedAt,
      phase: this.phase,
      phaseLabel: PHASE_LABELS[this.phase],
      phaseEndsAt: this.phaseEndsAt,
      phaseRemainingSec,
      paused: this.paused,
      frozenUntil: this.market.isFrozen(now) ? this.market.frozenUntil : undefined,
      requireFollowToTrade: this.requireFollowToTrade,
      cooldownSeconds: Math.round(this.cooldownMs / 1000),
      autoReplyEnabled: this.autoReplyEnabled,
      autoReplies: this.autoReplies.map((r) => ({ ...r })),
      likeCannon: {
        ...this.likeCannon,
        bullCoolingDown: bullCooldownMs > 0,
        bearCoolingDown: bearCooldownMs > 0,
        bullCooldownMs,
        bearCooldownMs,
      },
      underdogCamp,
      stock: this.market.stock,
      prevClose: this.market.prevClose,
      currentPrice: this.market.currentPrice,
      changeAmount: this.market.changeAmount,
      changePct: round4(this.market.changePct),
      highPrice: this.market.highPrice,
      lowPrice: this.market.lowPrice,
      limitUpPrice: this.market.limitUpPrice,
      limitDownPrice: this.market.limitDownPrice,
      limitStatus: { ...this.market.limitStatus },
      candles: this.market.candles.map((c) => ({ ...c })),
      activeCandle: { ...this.market.activeCandle },
      activeEvents: this.market.activeEvents,
      pattern: this.market.patternState,
      orderFlow: this.market.getOrderFlowTelemetry(now),
      trendFast: this.market.trendFast,
      trendSlow: this.market.trendSlow,
      hype: { ...this.hype },
      sentiment,
      traders: visibleTraders,
      totalTraderCount: totalTraders,
      leaderboard,
      tradeFeed: this.tradeFeed.map((f) => ({ ...f })),
      nextStockCandidates: this.nextStockCandidates.map((c) => ({ ...c })),
      settlement: this.settlement ? { ...this.settlement } : null,
      roomStats: {
        onlineViewers: Math.max(
          this.roomStats.onlineViewers,
          totalTraders,
          this.spectatorBuffer.size
        ),
        totalLikes: this.roomStats.totalLikes,
        eventsPerSec: round2(this.roomStats.eventsPerSec),
      },
      simulator: { ...simulatorConfig },
      bridge: { ...bridgeStatus },
    };
  }

  /* ==========================================================================
   * Lazy Materialization & Event Handlers
   * ========================================================================== */

  private handleEnterEvent(
    event: Extract<LiveEvent, { type: 'ENTER' }>,
    identity: ResolvedIdentity,
    now: number
  ): boolean {
    if (event.currentViewerCount && event.currentViewerCount > 0) {
      this.roomStats.onlineViewers = Math.max(event.currentViewerCount, this.traders.size);
    }

    const nickname = sanitizeStageNickname(event.user.nickname);

    // Record in bounded lightweight spectator buffer (cap 5,000, 0 SQLite writes!)
    if (!identity.isBot) {
      this.recordSpectator(identity.canonicalId, nickname, now);
    }

    const existing = this.traders.get(identity.canonicalId);
    if (existing) {
      // Returning within same round: preserve ALL existing positions, score, vault, cooldown!
      existing.nickname = nickname;
      const safeAvatar = sanitizeHttpUrl(event.user.avatarUrl);
      if (safeAvatar) existing.avatarUrl = safeAvatar;
      this.syncUserBadges(existing, event.user);
      this.mergeLearnedIdentity(existing, identity, event.source, now);
      const existingMeta = this.traderMeta.get(existing.userId);
      existing.lastActionAt = now;
      if (event.isPresenceSync) {
        return true;
      }
      existing.lastActionKind = 'ENTER';
      existing.lastActionText = existingMeta?.scoreActivated
        ? '🔄 重返赛场！'
        : this.requireFollowToTrade && !existing.isFollower
          ? '👀 围观席 · 先点关注领1000分！'
          : '👀 围观席 · 发弹幕即送1000分！';
      return true;
    }

    // Place in activeTraders ONLY if room available (or evict oldest unmaterialized/bot slot — NEVER materialized humans!)
    // Pure ENTER stays `isMaterialized = false` & `scoreActivated = false` -> ZERO SQLite writes & 0 initial score!
    const trader = this.ensureActiveTrader(event.user, identity, event.source, now, true);
    if (!trader) {
      this.roomStats.onlineViewers = Math.max(
        this.roomStats.onlineViewers,
        this.traders.size,
        this.spectatorBuffer.size
      );
      return true;
    }

    // Periodic RoomUserSeq presence sync seats already-in-room viewers quietly in 👀 围观 without toast flood
    if (event.isPresenceSync) {
      return true;
    }

    // Rate-limit TRADER_ENTER feed & stage effects during surges so 150 rapid enters never flush tradeFeed
    const enterThrottleMs = this.traders.size > 30 ? 2_000 : 1_000;
    if (this.lastEnterBroadcastAt === 0 || now - this.lastEnterBroadcastAt >= enterThrottleMs) {
      this.lastEnterBroadcastAt = now;
      const enterMeta = this.traderMeta.get(trader.userId);
      const isActivated = Boolean(enterMeta?.scoreActivated);
      const onboardingHint = this.getOnboardingHint();
      this.pushFeed(
        'ENTER',
        trader.userId,
        trader.nickname,
        safeStageCopy(
          isActivated
            ? `🚀 ${trader.rankIcon}${trader.nickname} 携 ${formatScore(trader.totalScore)} 进场参战！`
            : `👀 ${trader.nickname} 进场围观 · ${onboardingHint}`,
          `👀 ${trader.nickname} 进入直播间！`
        ),
        this.market.currentPrice,
        now,
        { highlight: !trader.isBot, isBot: trader.isBot }
      );

      this.emitEffect({
        type: 'TRADER_ENTER',
        timestamp: now,
        userId: trader.userId,
        nickname: trader.nickname,
        title: safeStageCopy(`${trader.nickname} 进场！`, '新选手进场！'),
        subtitle: safeStageCopy(
          isActivated
            ? `${trader.rankIcon} ${trader.rankTierName} · 积分 ${formatScore(trader.totalScore)}`
            : onboardingHint,
          '欢迎进入能量大乱斗！'
        ),
        severity: 'INFO',
        isBot: trader.isBot,
      });
    }

    return true;
  }

  private absorbSecondaryActiveTraders(
    primaryId: string,
    identity: ResolvedIdentity,
    now: number
  ): void {
    const candidateKeys: string[] = [];
    if (identity.secUid) candidateKeys.push(`sec:${identity.secUid}`);
    if (identity.numericUid) candidateKeys.push(`uid:${identity.numericUid}`);

    for (const secondaryKey of candidateKeys) {
      if (secondaryKey === primaryId) continue;
      const secTrader = this.traders.get(secondaryKey);
      if (!secTrader) continue;

      const secMeta = this.traderMeta.get(secondaryKey);
      if (secTrader.position) {
        this.executeCloseOrder(secTrader, 1, now, true, true, true, undefined, true);
      }

      if (secTrader.isMaterialized && secMeta && !secTrader.isBot && secMeta.identity.persistable) {
        this.materializeTrader(secTrader, now);
        const settledTable = Math.max(
          0,
          round2(secTrader.cash - (secTrader.roundBonusCapital ?? 0))
        );
        const settledPermanent = round2(secTrader.vaultScore + settledTable);
        const delta = round2(settledPermanent - secMeta.settledPermanentBalance);
        if (Math.abs(delta) >= 0.01 || secMeta.pureTradingPnl !== 0) {
          secMeta.settledPermanentBalance = settledPermanent;
          secMeta.lifetimeTradingPnl = round2(
            secMeta.lifetimeTradingPnl + secMeta.pureTradingPnl
          );
          secMeta.pureTradingPnl = 0;
          this.stageCurrentWallet(
            secTrader,
            secMeta,
            now,
            Math.abs(delta) >= 0.01
              ? {
                  idempotencyKey: `merge_settle:${this.roundId}:${secMeta.identity.canonicalId}:${now}`,
                  canonicalId: secMeta.identity.canonicalId,
                  roundId: this.roundId,
                  eventType: 'ROUND_SETTLEMENT',
                  delta,
                  balanceAfter: settledPermanent,
                  meta: { mergedInto: primaryId },
                  createdAt: now,
                }
              : undefined
          );
        }
      }

      const secVote = this.stockVotes.get(secondaryKey);
      if (secVote !== undefined && !this.stockVotes.has(primaryId)) {
        this.stockVotes.set(primaryId, secVote);
      }
      this.stockVotes.delete(secondaryKey);
      this.traders.delete(secondaryKey);
      this.traderMeta.delete(secondaryKey);
      this.nonPersistableFollowed.delete(secondaryKey);
      this.rankByUserId.delete(secondaryKey);
      this.spectatorBuffer.delete(secondaryKey);
      this.rememberRawIdMapping(secondaryKey, primaryId);

      for (const [rawId, mapped] of this.rawIdToCanonical.entries()) {
        if (mapped === secondaryKey) {
          this.rawIdToCanonical.set(rawId, primaryId);
        }
      }
      for (const g of this.pendingNextRoundGifts) {
        if (g.userId === secondaryKey) g.userId = primaryId;
      }
      for (const s of this.pendingNextRoundShares) {
        if (s.userId === secondaryKey) s.userId = primaryId;
      }
      if (this.bestSniper && this.bestSniper.userId === secondaryKey) {
        this.bestSniper.userId = primaryId;
      }
      this.rankDataVersion += 1;
    }
  }

  /**
   * Synchronously flushes and reconciles a pending cross-bridge dual-row SQLite wallet merge
   * (`sec:...` + `uid:...`) into the live active `TraderState` (`vaultScore`) and `meta.settledPermanentBalance`,
   * preventing mid-round `ROOFTOP` wipeouts, `GO_LIVE_CLEAN`, or `settleRound` from overwriting
   * the absorbed secondary wallet balance or diverging from `SUM(wallet_ledger.delta)`.
   */
  private reconcileConflictingWalletMerge(
    trader: TraderState,
    meta: TraderInternalMeta,
    now: number
  ): void {
    if (meta.identity.isBot || !meta.identity.persistable || !trader.isMaterialized) {
      return;
    }
    if (!this.careerRepo.hasConflictingWalletRow(meta.identity)) {
      return;
    }

    if (!this.careerRepo.hasExactWallet(meta.identity.canonicalId)) {
      const startBalance = Math.max(0, round2(meta.settledPermanentBalance));
      this.stageCurrentWallet(trader, meta, now, {
        idempotencyKey: `init:${meta.identity.canonicalId}`,
        canonicalId: meta.identity.canonicalId,
        eventType: 'INITIAL_GRANT',
        delta: startBalance,
        balanceAfter: startBalance,
        createdAt: now,
      });
    } else {
      this.stageCurrentWallet(trader, meta, now);
    }

    const prevPermanent = meta.settledPermanentBalance;
    this.careerRepo.flushDirtyWallets();

    const mergedWallet = this.careerRepo.peekWallet(meta.identity);
    if (!mergedWallet) return;

    const absorbed = round2(Math.max(0, mergedWallet.balance - prevPermanent));
    if (absorbed > 0) {
      trader.vaultScore = round2(trader.vaultScore + absorbed);
    }

    meta.settledPermanentBalance = mergedWallet.balance;
    meta.claimedFollowAt = mergedWallet.claimedFollowAt;
    meta.claimedFansclubAt = mergedWallet.claimedFansclubAt;
    meta.lastShareDay = mergedWallet.lastShareDay;
    meta.dailyBailoutDate = mergedWallet.dailyBailoutDate;
    meta.dailyBailoutCount = mergedWallet.dailyBailoutCount;
    meta.totalBailoutReceived = mergedWallet.totalBailoutReceived;
    meta.lifetimeTradingPnl = mergedWallet.lifetimeTradingPnl;
    meta.peakBalance = mergedWallet.peakBalance;
    meta.badges = [...mergedWallet.badges];
    meta.firstSeenAt = mergedWallet.firstSeenAt;

    if (mergedWallet.claimedFollowAt || mergedWallet.fansClubLevel >= 1) {
      trader.isFollower = true;
      meta.confirmedFollower = true;
    }
    if (mergedWallet.fansClubLevel > trader.fansClubLevel) {
      trader.fansClubLevel = mergedWallet.fansClubLevel;
      meta.isFansclub = true;
    }
    if (mergedWallet.careerExp > trader.careerExp) {
      trader.careerExp = mergedWallet.careerExp;
      const tier = getRankTierForExp(trader.careerExp);
      trader.rankTierId = tier.id;
      trader.rankTierName = tier.name;
      trader.rankIcon = tier.icon;
    }
    trader.championships = Math.max(trader.championships, mergedWallet.championships);
    trader.winStreak = Math.max(trader.winStreak, mergedWallet.winStreak);
    this.refreshTraderValuation(trader);
  }

  private mergeLearnedIdentity(
    trader: TraderState,
    identity: ResolvedIdentity,
    source: LiveEventSource,
    now: number
  ): void {
    const meta = this.traderMeta.get(trader.userId);
    if (!meta || meta.identity.isBot || !identity.persistable) return;

    let learnedAlias = false;
    let nextIdentity = meta.identity;

    if (identity.numericUid && !nextIdentity.numericUid) {
      nextIdentity = {
        ...nextIdentity,
        numericUid: identity.numericUid,
        tier: 'UID',
        eligibleForLifetimeBonus: true,
      };
      learnedAlias = true;
    }
    if (identity.secUid && !nextIdentity.secUid) {
      nextIdentity = {
        ...nextIdentity,
        secUid: identity.secUid,
      };
      learnedAlias = true;
    }

    if (learnedAlias) {
      meta.identity = nextIdentity;
      meta.source = source;
      if (nextIdentity.numericUid) {
        this.rememberRawIdMapping(nextIdentity.numericUid, trader.userId);
      }
      if (nextIdentity.secUid) {
        this.rememberRawIdMapping(nextIdentity.secUid, trader.userId);
      }
    }

    this.absorbSecondaryActiveTraders(trader.userId, meta.identity, now);

    if (trader.isMaterialized) {
      if (this.careerRepo.hasConflictingWalletRow(meta.identity)) {
        this.reconcileConflictingWalletMerge(trader, meta, now);
      } else if (learnedAlias) {
        this.stageCurrentWallet(trader, meta, now);
      }
    }
  }

  private ensureActiveTrader(
    user: LiveUser,
    identity: ResolvedIdentity,
    source: LiveEventSource,
    now: number,
    isPureEnter: boolean,
    deferScoreActivation = isPureEnter
  ): TraderState | null {
    const nickname = sanitizeStageNickname(user.nickname);
    const safeAvatarUrl = sanitizeHttpUrl(user.avatarUrl);
    const existing = this.traders.get(identity.canonicalId);
    if (existing) {
      existing.nickname = nickname;
      if (safeAvatarUrl) existing.avatarUrl = safeAvatarUrl;
      if (!identity.isBot) existing.isBot = false;
      this.syncUserBadges(existing, user);
      this.mergeLearnedIdentity(existing, identity, source, now);
      return existing;
    }

    // Settle and fold any pre-existing secondary active trader (`sec:` or `uid:`) before spawning primary
    this.absorbSecondaryActiveTraders(identity.canonicalId, identity, now);

    // Strictly enforce bounded activeTraders cap (2,000):
    // - Pure ENTER NEVER evicts materialized humans; if no bot/unmaterialized slot is free, keep in spectatorBuffer.
    // - Active interactions NEVER evict positioned real humans; if all 2,000 are positioned humans, drop overflow cleanly.
    if (this.traders.size >= ECONOMY.MAX_ACTIVE_TRADERS) {
      const freed = this.evictOneActiveTrader(!isPureEnter, now);
      if (!freed) {
        return null;
      }
    }

    // Read-only wallet lookup (0 SQLite writes!)
    const wallet = this.careerRepo.peekWallet(identity);
    const fansClubLevel = Math.max(user.fansClubLevel ?? 0, wallet?.fansClubLevel ?? 0);
    const fansClubLit = user.fansClubStatus === 1 || (user.fansClubStatus === undefined && fansClubLevel > 0);
    const payGrade = Math.max(0, user.payGrade ?? user.payLevel ?? 0);

    // Follow recognition: ONLY gate when bridge EXPLICITLY reports `followStatus === 0`
    // (and user has no lit fansclub / persisted follow claim). When `followStatus === undefined`
    // (skmcj/dycast, Tampermonkey DOM, BarrageGrab -1), allow pass-through without forging a bonus!
    const confirmedFollower = Boolean(
      (user.followStatus !== undefined && user.followStatus >= 1) ||
        fansClubLevel >= 1 ||
        fansClubLit ||
        wallet?.claimedFollowAt ||
        this.nonPersistableFollowed.has(identity.canonicalId)
    );
    const isFollower = identity.isBot
      ? user.followStatus !== 0
      : confirmedFollower || user.followStatus !== 0;

    const scoreActivated = Boolean(wallet) || identity.isBot || !deferScoreActivation;
    let permanentBalance = wallet
      ? wallet.balance
      : scoreActivated
        ? ECONOMY.INITIAL_SCORE
        : 0;
    let triggeredDailyRescue = false;
    const today = getBeijingDayString(now);

    // Daily comeback rescue floor for returning broke real players
    if (wallet && !identity.isBot) {
      const rescueFloor = fansClubLit
        ? ECONOMY.FANSCLUB_DAILY_RESCUE_FLOOR
        : ECONOMY.DAILY_RESCUE_FLOOR;
      const lastDay = getBeijingDayString(wallet.lastActiveAt);
      if (permanentBalance < rescueFloor && lastDay !== today) {
        permanentBalance = rescueFloor;
        triggeredDailyRescue = true;
      }
    }

    const maxBuyIn = fansClubLit ? ECONOMY.FANSCLUB_TABLE_CAP : ECONOMY.TABLE_BUY_IN_CAP;
    const tableBuyIn = round2(Math.min(permanentBalance, maxBuyIn));
    const vaultScore = round2(Math.max(0, permanentBalance - tableBuyIn));
    const tempPracticeScore =
      !identity.isBot && scoreActivated && tableBuyIn < ECONOMY.REVIVE_SCORE
        ? round2(ECONOMY.REVIVE_SCORE - tableBuyIn)
        : 0;
    const startingTableCash = round2(tableBuyIn + tempPracticeScore);
    const careerExp = wallet?.careerExp ?? 0;
    const rankTier = getRankTierForExp(careerExp);

    const trader: TraderState = {
      userId: identity.canonicalId,
      nickname,
      avatarUrl: safeAvatarUrl ?? wallet?.avatarUrl,
      isBot: identity.isBot,
      zone: 'CASH',
      cash: startingTableCash,
      equity: startingTableCash,
      roundStartEquity: startingTableCash,
      roundPnl: 0,
      roundRoi: 0,
      realizedPnl: 0,
      vaultScore,
      totalScore: round2(startingTableCash + vaultScore),
      tableBuyIn,
      roundBonusCapital: tempPracticeScore,
      giftBonusThisRound: 0,
      isMaterialized: Boolean(wallet) || (!deferScoreActivation && identity.persistable),
      isFollower,
      fansClubLevel,
      fansClubLit,
      payGrade,
      hasGiftShield: false,
      cooldownUntil: 0,
      cooldownTotalMs: 0,
      leverage: 1,
      position: null,
      wealthTier: getWealthTierForEquity(startingTableCash, false).tier,
      rankTierId: rankTier.id,
      rankTierName: rankTier.name,
      rankIcon: rankTier.icon,
      careerExp,
      championships: wallet?.championships ?? 0,
      winStreak: wallet?.winStreak ?? 0,
      isMarketMaker: false,
      onRooftop: false,
      reviveLikesProgress: 0,
      reviveLikesNeeded: Math.ceil(this.cooldownMs / ECONOMY.LIKE_REDUCE_COOLDOWN_MS),
      reviveCountThisRound: 0,
      liquidationCountThisRound: 0,
      lastActionText: scoreActivated
        ? `携 ${formatScore(startingTableCash + vaultScore)} 入场！`
        : this.requireFollowToTrade && !isFollower
          ? '👀 围观席 · 先点关注领1000分！'
          : '👀 围观席 · 发弹幕即送1000分！',
      lastActionAt: now,
      lastActionKind: 'ENTER',
      joinedAt: now,
      colorSeed: hashString(identity.canonicalId),
    };

    const meta: TraderInternalMeta = {
      identity,
      source,
      isFansclub: fansClubLit || fansClubLevel > 0,
      confirmedFollower,
      scoreActivated,
      lastCommandAt: 0,
      lastQueryAt: 0,
      lastInteractiveAt: isPureEnter ? 0 : now,
      lastText: '',
      lastTextAt: 0,
      usedTenXThisRound: false,
      tradedThisRound: false,
      sharedThisRound: false,
      pendingRooftopBonus: 0,
      recentFlowTimestamps: [],
      likeWindowEvents: [],
      settledPermanentBalance: permanentBalance,
      pureTradingPnl: 0,
      claimedFollowAt: wallet?.claimedFollowAt,
      claimedFansclubAt: wallet?.claimedFansclubAt,
      lastShareDay: wallet?.lastShareDay,
      dailyBailoutDate: triggeredDailyRescue ? today : wallet?.dailyBailoutDate,
      dailyBailoutCount: triggeredDailyRescue
        ? 1
        : wallet?.dailyBailoutDate === today
          ? (wallet.dailyBailoutCount ?? 0)
          : 0,
      totalBailoutReceived: triggeredDailyRescue && wallet
        ? round2((wallet.totalBailoutReceived ?? 0) + Math.max(0, permanentBalance - wallet.balance))
        : (wallet?.totalBailoutReceived ?? 0),
      lifetimeTradingPnl: wallet?.lifetimeTradingPnl ?? 0,
      peakBalance: wallet?.peakBalance ?? permanentBalance,
      badges: wallet ? [...wallet.badges] : [],
      firstSeenAt: wallet?.firstSeenAt ?? now,
    };

    this.traders.set(identity.canonicalId, trader);
    this.traderMeta.set(identity.canonicalId, meta);
    this.rankDataVersion += 1;
    this.mutationVersion += 1;
    this.roomStats.onlineViewers = Math.max(this.roomStats.onlineViewers, this.traders.size);

    // Stage daily comeback rescue or newly learned cross-bridge alias binding on persisted returning wallet
    if (triggeredDailyRescue && wallet && identity.persistable) {
      const delta = round2(permanentBalance - wallet.balance);
      this.stageCurrentWallet(trader, meta, now, {
        idempotencyKey: `daily_rescue:${identity.canonicalId}:${today}`,
        canonicalId: identity.canonicalId,
        eventType: 'DAILY_RESCUE',
        delta,
        balanceAfter: permanentBalance,
        createdAt: now,
      });
    } else if (
      wallet &&
      identity.persistable &&
      ((identity.numericUid && !wallet.numericUid) || (identity.secUid && !wallet.secUid))
    ) {
      this.stageCurrentWallet(trader, meta, now);
    }

    if (trader.isMaterialized && this.careerRepo.hasConflictingWalletRow(meta.identity)) {
      this.reconcileConflictingWalletMerge(trader, meta, now);
    }

    return trader;
  }

  private getOnboardingHint(): string {
    return this.requireFollowToTrade ? FOLLOW_GATE_ONBOARDING_HINT : OPEN_ONBOARDING_HINT;
  }

  /**
   * Grants the initial 1,000 virtual score on a brand-new viewer's FIRST active command/interaction
   * so pure ENTER pass-bys never allocate or calculate scores until they actually send.
   */
  private activateInitialScoreIfNeeded(trader: TraderState, _now: number): void {
    const meta = this.traderMeta.get(trader.userId);
    if (!meta || meta.scoreActivated) return;

    meta.scoreActivated = true;
    const grant = ECONOMY.INITIAL_SCORE;
    const maxBuyIn = trader.fansClubLit ? ECONOMY.FANSCLUB_TABLE_CAP : ECONOMY.TABLE_BUY_IN_CAP;
    const tableBuyIn = round2(Math.min(grant, maxBuyIn));
    const vaultScore = round2(Math.max(0, grant - tableBuyIn));

    trader.cash = tableBuyIn;
    trader.equity = tableBuyIn;
    trader.roundStartEquity = tableBuyIn;
    trader.tableBuyIn = tableBuyIn;
    trader.roundBonusCapital = 0;
    trader.vaultScore = vaultScore;
    trader.totalScore = round2(tableBuyIn + vaultScore);
    trader.roundPnl = 0;
    trader.roundRoi = 0;
    trader.wealthTier = getWealthTierForEquity(tableBuyIn, trader.onRooftop).tier;

    meta.settledPermanentBalance = grant;
    meta.peakBalance = Math.max(meta.peakBalance, grant);
    this.rankDataVersion += 1;
    this.mutationVersion += 1;
  }

  /**
   * Promotes an unmaterialized real viewer into persistent `viewer_wallets` (batched WAL).
   * Physically ignores bots, host tests, and anonymous ephemeral viewers.
   */
  private materializeTrader(trader: TraderState, now: number): void {
    const meta = this.traderMeta.get(trader.userId);
    if (!meta || meta.identity.isBot || !meta.identity.persistable) return;

    const alreadyPersistedExact = this.careerRepo.hasExactWallet(meta.identity.canonicalId);
    if (!trader.isMaterialized || !alreadyPersistedExact) {
      trader.isMaterialized = true;
      const startBalance = Math.max(0, round2(meta.settledPermanentBalance));
      this.stageCurrentWallet(
        trader,
        meta,
        now,
        alreadyPersistedExact
          ? undefined
          : {
              idempotencyKey: `init:${meta.identity.canonicalId}`,
              canonicalId: meta.identity.canonicalId,
              eventType: 'INITIAL_GRANT',
              delta: startBalance,
              balanceAfter: startBalance,
              createdAt: now,
            }
      );
    } else if (meta.identity.numericUid && meta.identity.secUid) {
      // Ensure cross-bridge alias binding is recorded even for returning players
      this.stageCurrentWallet(trader, meta, now);
    }

    if (this.careerRepo.hasConflictingWalletRow(meta.identity)) {
      this.reconcileConflictingWalletMerge(trader, meta, now);
    }
  }

  private stageCurrentWallet(
    trader: TraderState,
    meta: TraderInternalMeta,
    now: number,
    ledger?: {
      idempotencyKey?: string;
      canonicalId: string;
      roundId?: number;
      eventType:
        | 'INITIAL_GRANT'
        | 'ROUND_SETTLEMENT'
        | 'FOLLOW_BONUS'
        | 'FANSCLUB_BONUS'
        | 'BAILOUT_REVIVE'
        | 'DAILY_RESCUE'
        | 'SEASON_RESET'
        | 'ADMIN_ADJUST';
      delta: number;
      balanceAfter: number;
      meta?: Record<string, unknown>;
      createdAt: number;
    }
  ): void {
    if (meta.identity.isBot || !meta.identity.persistable) return;
    const tier =
      meta.identity.tier === 'UID' || meta.identity.tier === 'SEC_UID'
        ? meta.identity.tier
        : 'WEAK_NICK';

    // Persist ONLY authoritative settled permanent balance (+ permanent bonus deltas),
    // NEVER mid-round unrealized table equity!
    const permanentBalance = Math.max(0, round2(meta.settledPermanentBalance));
    meta.peakBalance = Math.max(meta.peakBalance, permanentBalance);
    const existingWallet = this.careerRepo.peekWallet(meta.identity);

    const record: WalletRecord = {
      canonicalId: meta.identity.canonicalId,
      identityTier: tier,
      numericUid: meta.identity.numericUid,
      secUid: meta.identity.secUid,
      nickname: trader.nickname,
      avatarUrl: trader.avatarUrl,
      balance: permanentBalance,
      peakBalance: Math.max(meta.peakBalance, permanentBalance),
      lifetimeTradingPnl: meta.lifetimeTradingPnl,
      totalBailoutReceived: meta.totalBailoutReceived,
      claimedFollowAt: meta.claimedFollowAt,
      claimedFansclubAt: meta.claimedFansclubAt,
      fansClubLevel: trader.fansClubLevel,
      lastShareDay: meta.lastShareDay,
      dailyBailoutDate: meta.dailyBailoutDate,
      dailyBailoutCount: meta.dailyBailoutCount,
      seasonId: 1,
      careerExp: trader.careerExp,
      totalRounds: existingWallet?.totalRounds ?? 0,
      bestRoundRoi: existingWallet?.bestRoundRoi ?? 0,
      championships: trader.championships,
      top3Count: existingWallet?.top3Count ?? 0,
      liquidationCount: existingWallet?.liquidationCount ?? 0,
      winStreak: trader.winStreak,
      badges: [...meta.badges],
      firstSeenAt: meta.firstSeenAt,
      lastActiveAt: now,
      updatedAt: now,
    };

    const aliases: { aliasKey: string; source: string }[] = [];
    if (meta.identity.numericUid) {
      aliases.push({ aliasKey: `uid:${meta.identity.numericUid}`, source: meta.source });
    }
    if (meta.identity.secUid) {
      aliases.push({ aliasKey: `sec:${meta.identity.secUid}`, source: meta.source });
    }

    this.careerRepo.stageWalletMutation(record, ledger, aliases);
  }

  private handleFollowEvent(trader: TraderState, now: number): boolean {
    const meta = this.traderMeta.get(trader.userId);
    trader.isFollower = true;
    trader.lastActionAt = now;
    if (meta) {
      meta.confirmedFollower = true;
      meta.lastInteractiveAt = now;
      // Clear prior follow-gate blocked command dedup so viewer can immediately send `1`/`2` after following
      meta.lastCommandAt = 0;
      meta.lastText = '';
      meta.lastTextAt = 0;
    }

    // Check one-time follow bonus idempotency (persisted for UID/SEC_UID, in-memory for host/bot)
    let bonusGranted = false;
    const bonus = ECONOMY.FOLLOW_BONUS_SCORE;

    if (meta && meta.identity.persistable) {
      if (meta.identity.eligibleForLifetimeBonus && !meta.claimedFollowAt) {
        meta.claimedFollowAt = now;
        this.creditPermanentBonus(trader, bonus);
        meta.settledPermanentBalance = round2(meta.settledPermanentBalance + bonus);
        bonusGranted = true;
        this.stageCurrentWallet(trader, meta, now, {
          idempotencyKey: `follow:${meta.identity.canonicalId}`,
          canonicalId: meta.identity.canonicalId,
          eventType: 'FOLLOW_BONUS',
          delta: bonus,
          balanceAfter: meta.settledPermanentBalance,
          createdAt: now,
        });
      } else {
        this.stageCurrentWallet(trader, meta, now);
      }
    } else if (!this.nonPersistableFollowed.has(trader.userId)) {
      this.rememberNonPersistableFollowed(trader.userId);
      this.creditPermanentBonus(trader, bonus);
      if (meta) {
        meta.settledPermanentBalance = round2(meta.settledPermanentBalance + bonus);
      }
      bonusGranted = true;
    }

    this.refreshTraderValuation(trader);
    trader.lastActionKind = 'ENTER';
    trader.lastActionText = bonusGranted
      ? `🎉 关注领+${bonus}分！扣1买涨/2买跌`
      : `🎉 已关注！扣1买涨/2买跌/3${CLOSE_TERM}`;

    this.pushFeed(
      'SYSTEM',
      trader.userId,
      trader.nickname,
      safeStageCopy(
        bonusGranted
          ? `🎉 欢迎 ${trader.nickname} 关注助威！获赠 +${bonus} 分 · 扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM} · 扣 积分 查分`
          : `🎉 欢迎 ${trader.nickname} 关注助威，积分已就位！扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM} · 扣 积分 查分`,
        `🎉 ${trader.nickname} 关注助威！`
      ),
      this.market.currentPrice,
      now,
      { highlight: true, isBot: trader.isBot }
    );

    this.emitEffect({
      type: 'FOLLOW_JOIN',
      timestamp: now,
      userId: trader.userId,
      nickname: trader.nickname,
      title: safeStageCopy(`🎉 ${trader.nickname} 关注助威！`, '🎉 选手关注助威！'),
      subtitle: safeStageCopy(
        bonusGranted
          ? `获赠 +${bonus} 分 · 扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM} · 扣 积分 查分`
          : this.requireFollowToTrade
            ? `已解锁参战 · 扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM} · 扣 积分 查分`
            : `感谢关注助威 · 扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM} · 扣 积分 查分`,
        `扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM}！`
      ),
      severity: 'INFO',
      isBot: trader.isBot,
    });

    return true;
  }

  private handleFansclubEvent(
    trader: TraderState,
    event: Extract<LiveEvent, { type: 'FANSCLUB' }>,
    now: number
  ): boolean {
    const meta = this.traderMeta.get(trader.userId);
    trader.isFollower = true;
    trader.fansClubLit = true;
    trader.fansClubLevel = Math.max(trader.fansClubLevel, event.level || 1);
    if (meta) {
      meta.isFansclub = true;
      meta.confirmedFollower = true;
      meta.lastInteractiveAt = now;
    }
    trader.lastActionAt = now;

    let bonusGranted = false;
    const bonus = ECONOMY.FANSCLUB_BONUS_SCORE;

    if (meta && meta.identity.persistable) {
      if (meta.identity.eligibleForLifetimeBonus && !meta.claimedFansclubAt) {
        meta.claimedFansclubAt = now;
        this.creditPermanentBonus(trader, bonus);
        meta.settledPermanentBalance = round2(meta.settledPermanentBalance + bonus);
        bonusGranted = true;
        this.stageCurrentWallet(trader, meta, now, {
          idempotencyKey: `fansclub:${meta.identity.canonicalId}`,
          canonicalId: meta.identity.canonicalId,
          eventType: 'FANSCLUB_BONUS',
          delta: bonus,
          balanceAfter: meta.settledPermanentBalance,
          createdAt: now,
        });
      } else {
        this.stageCurrentWallet(trader, meta, now);
      }
    }

    // Rebalance vault into expanded 1,200 table cap ONLY when flat and holding zero temporary working capital
    // (never pull permanent vault bonuses onto a table carrying temporary roundBonusCapital!)
    if (
      !trader.position &&
      !trader.onRooftop &&
      trader.vaultScore > 0 &&
      (trader.roundBonusCapital ?? 0) <= 0
    ) {
      const currentTable = trader.tableBuyIn ?? trader.cash;
      const room = Math.max(0, ECONOMY.FANSCLUB_TABLE_CAP - currentTable);
      const move = Math.min(trader.vaultScore, room);
      if (move > 0) {
        trader.vaultScore = round2(trader.vaultScore - move);
        trader.cash = round2(trader.cash + move);
        trader.tableBuyIn = round2(currentTable + move);
        trader.roundStartEquity = round2(trader.roundStartEquity + move);
      }
    }

    this.refreshTraderValuation(trader);
    trader.lastActionText = `💎 粉丝团Lv.${trader.fansClubLevel}！`;

    this.pushFeed(
      'SYSTEM',
      trader.userId,
      trader.nickname,
      safeStageCopy(
        bonusGranted
          ? `💎 ${trader.nickname} 点亮粉丝团灯牌 Lv.${trader.fansClubLevel}！获赠 +${bonus} 分，单局上限升至 1,200 分！`
          : `💎 ${trader.nickname} 激活粉丝团席位 Lv.${trader.fansClubLevel}，极速指令冷却解锁！`,
        `💎 ${trader.nickname} 激活粉丝团席位！`
      ),
      this.market.currentPrice,
      now,
      { highlight: true, isBot: trader.isBot }
    );

    return true;
  }

  private handleShareEvent(trader: TraderState, now: number): boolean {
    const meta = this.traderMeta.get(trader.userId);
    const today = getBeijingDayString(now);
    const alreadySharedToday = meta ? meta.sharedThisRound || meta.lastShareDay === today : false;
    const isSettlementPhase = this.phase === 'SETTLEMENT';

    if (!alreadySharedToday) {
      if (meta) {
        meta.sharedThisRound = true;
        meta.lastShareDay = today;
        meta.lastInteractiveAt = now;
      }
      const bonus = ECONOMY.SHARE_BONUS_SCORE;

      if (isSettlementPhase) {
        if (this.pendingNextRoundShares.length >= MAX_PENDING_NEXT_ROUND_SHARES) {
          this.pendingNextRoundShares.shift();
        }
        this.pendingNextRoundShares.push({
          userId: trader.userId,
          nickname: trader.nickname,
          bonus,
          receivedAt: now,
        });
        if (meta) {
          this.stageCurrentWallet(trader, meta, now);
        }
        trader.lastActionAt = now;
        trader.lastActionText = `📣 分享助力 +${bonus} 分（下局生效）！`;
        this.pushFeed(
          'SYSTEM',
          trader.userId,
          trader.nickname,
          safeStageCopy(
            `📣 ${trader.nickname} 结算期分享直播间，+${bonus} 分助力已预约下局开场生效！`,
            `📣 ${trader.nickname} 分享了直播间！`
          ),
          this.market.currentPrice,
          now,
          { highlight: !trader.isBot, isBot: trader.isBot }
        );
      } else if (trader.onRooftop) {
        // Keep `onRooftop => cash === 0 && equity === 0` invariant intact and credit the daily
        // share bonus ON TOP of `REVIVE_SCORE` when `reviveTrader` runs (never swallowed by shortfall)!
        if (meta) {
          meta.pendingRooftopBonus = round2((meta.pendingRooftopBonus ?? 0) + bonus);
          this.stageCurrentWallet(trader, meta, now);
        }
        trader.lastActionAt = now;
        trader.lastActionText = `📣 分享助力 +${bonus} 分（返场到账）！`;
        this.pushFeed(
          'SYSTEM',
          trader.userId,
          trader.nickname,
          safeStageCopy(
            `📣 ${trader.nickname} 分享直播间，+${bonus} 分助力将在脱袍返场时同步到账！`,
            `📣 ${trader.nickname} 分享了直播间！`
          ),
          this.market.currentPrice,
          now,
          { highlight: !trader.isBot, isBot: trader.isBot }
        );
      } else {
        trader.cash = round2(trader.cash + bonus);
        trader.roundBonusCapital = round2((trader.roundBonusCapital ?? 0) + bonus);
        trader.roundStartEquity = round2(trader.roundStartEquity + bonus);
        this.refreshTraderValuation(trader);
        if (meta) {
          this.stageCurrentWallet(trader, meta, now);
        }
        trader.lastActionAt = now;
        trader.lastActionText = `📣 分享助力 +${bonus} 分！`;
        this.pushFeed(
          'SYSTEM',
          trader.userId,
          trader.nickname,
          safeStageCopy(
            `📣 ${trader.nickname} 分享直播间，获本局助力 +${bonus} 分！`,
            `📣 ${trader.nickname} 分享了直播间！`
          ),
          this.market.currentPrice,
          now,
          { highlight: !trader.isBot, isBot: trader.isBot }
        );
      }
    }

    // Feed active camp cannon if in a camp during active play
    if (!isSettlementPhase) {
      if (trader.zone === 'BULL') {
        this.chargeLikeCannon('BULL', 10, now, trader.nickname);
      } else if (trader.zone === 'BEAR') {
        this.chargeLikeCannon('BEAR', 10, now, trader.nickname);
      }
    }
    return true;
  }

  private handleLikeEvent(
    trader: TraderState,
    event: Extract<LiveEvent, { type: 'LIKE' }>,
    now: number
  ): boolean {
    const rawCount =
      typeof event.count === 'number' && Number.isFinite(event.count)
        ? clamp(Math.floor(event.count), 1, 500)
        : 1;
    const meta = this.traderMeta.get(trader.userId);

    // Per-user rolling 5s like rate cap (30 likes / 5s) prevents LIKE flood & cannon farming
    let count = rawCount;
    if (meta && event.source !== 'host-console') {
      const cutoff = now - LIKE_RATE_WINDOW_MS;
      while (meta.likeWindowEvents.length > 0 && meta.likeWindowEvents[0].at < cutoff) {
        meta.likeWindowEvents.shift();
      }
      let usedInWindow = 0;
      for (const item of meta.likeWindowEvents) {
        usedInWindow += item.count;
      }
      const remaining = Math.max(0, ECONOMY.LIKE_PER_USER_WINDOW_CAP - usedInWindow);
      count = Math.min(rawCount, remaining);
      if (count <= 0) {
        return true;
      }
      meta.likeWindowEvents.push({ at: now, count });
    }

    this.roomStats.totalLikes += count;
    this.hype.totalLikesThisRound += count;
    trader.lastActionAt = now;

    // 1. Mountain Cooldown reduction (-2s per like -> instant revive at <= now!)
    if (trader.onRooftop) {
      const cutMs = count * ECONOMY.LIKE_REDUCE_COOLDOWN_MS;
      trader.reviveLikesProgress += count;
      trader.cooldownUntil = Math.max(now, (trader.cooldownUntil || now) - cutMs);
      trader.reviveReadyAt = trader.cooldownUntil;

      if (trader.cooldownUntil <= now) {
        this.reviveTrader(trader, now, 'LIKES');
      } else {
        const remainSec = Math.max(1, Math.ceil((trader.cooldownUntil - now) / 1000));
        trader.lastActionText = `❤️ 点赞减CD -${Math.round(cutMs / 1000)}s，剩${remainSec}s！`;
      }
      return true;
    }

    // 2. Active Bull / Bear camp traders charge their OWN camp's Dual Like Cannon!
    if (trader.zone === 'BULL') {
      this.chargeLikeCannon('BULL', count, now, trader.nickname);
    } else if (trader.zone === 'BEAR') {
      this.chargeLikeCannon('BEAR', count, now, trader.nickname);
    }

    return true;
  }

  private parseChatCommandForPhase(rawTrimmed: string): ReturnType<typeof parseDanmakuCommand> {
    let cmd = parseDanmakuCommand(rawTrimmed);

    // Seamless bare `1` / `2` / `3` / `A` / `B` / `C` voting during SETTLEMENT phase
    if (this.phase === 'SETTLEMENT' && this.nextStockCandidates.length > 0) {
      const normalizedBare = rawTrimmed.replace(
        /[１２３]/g,
        (ch) => ({ '１': '1', '２': '2', '３': '3' })[ch] ?? ch
      );
      const bareMatch = normalizedBare.match(/^([123aAbBcC])$/);
      if (bareMatch) {
        const voteMap: Record<string, number> = {
          '1': 0,
          A: 0,
          '2': 1,
          B: 1,
          '3': 2,
          C: 2,
        };
        cmd = {
          type: 'VOTE',
          voteIndex: voteMap[bareMatch[1].toUpperCase()] ?? 0,
          raw: rawTrimmed,
        };
      }
    }

    return cmd;
  }

  private handleChatEvent(
    trader: TraderState,
    event: Extract<LiveEvent, { type: 'CHAT' }>,
    now: number,
    preParsedCmd?: ReturnType<typeof parseDanmakuCommand>,
    preSanitizedBubble?: string
  ): boolean {
    const rawTrimmed = event.content.trim();
    if (!rawTrimmed) return false;

    const meta = this.traderMeta.get(trader.userId);
    const bypassCooldown = event.source === 'host-console';
    const cmd = preParsedCmd !== undefined ? preParsedCmd : this.parseChatCommandForPhase(rawTrimmed);

    if (!bypassCooldown && meta) {
      if (cmd?.type === 'QUERY') {
        // Exempt `查` (QUERY) from trade COMMAND_COOLDOWN_MS & duplicate text cooldown; use short 500ms query cooldown
        if (meta.lastQueryAt > 0 && now - meta.lastQueryAt < QUERY_COOLDOWN_MS) {
          return false;
        }
      } else if (!cmd) {
        // Non-command viewer comments NEVER check or charge trade COMMAND_COOLDOWN_MS; only dedup identical spam
        if (
          meta.lastText === rawTrimmed &&
          meta.lastTextAt > 0 &&
          now - meta.lastTextAt < TIMING.DUPLICATE_TEXT_COOLDOWN_MS
        ) {
          return false;
        }
      } else {
        const cooldown =
          meta.isFansclub || trader.isMarketMaker
            ? TIMING.FANSCLUB_COOLDOWN_MS
            : TIMING.COMMAND_COOLDOWN_MS;
        if (meta.lastCommandAt > 0 && now - meta.lastCommandAt < cooldown) {
          return false;
        }
        // Allow consecutive two-tier unit stepping (`1` -> `1` or `3` -> `3`) once COMMAND_COOLDOWN_MS passes
        const isUnitSteppingTrade =
          cmd.type === 'BUY' || cmd.type === 'SHORT' || cmd.type === 'CLOSE';
        if (
          !isUnitSteppingTrade &&
          meta.lastText === rawTrimmed &&
          meta.lastTextAt > 0 &&
          now - meta.lastTextAt < TIMING.DUPLICATE_TEXT_COOLDOWN_MS
        ) {
          return false;
        }
      }
    }

    // Non-command chat: NEVER echo sensitive/forbidden words onto stage!
    if (!cmd) {
      if (isBlockedSpam(rawTrimmed) || containsForbiddenStageText(rawTrimmed)) {
        return false;
      }
      const safeBubble = preSanitizedBubble ?? sanitizeChatText(rawTrimmed, 14);
      if (!safeBubble || containsForbiddenStageText(safeBubble)) {
        return false;
      }
      if (meta) {
        meta.lastText = rawTrimmed;
        meta.lastTextAt = now;
        meta.lastInteractiveAt = now;
      }
      if (!trader.isBot) {
        this.recordSpectator(trader.userId, trader.nickname, now);
      }
      trader.lastActionText = safeBubble;
      trader.lastActionAt = now;
      this.maybeEmitChatAutoReplyForViewer(trader, rawTrimmed, null, bypassCooldown, now);
      return true;
    }

    // Check Follow-to-Trade Gate BEFORE recording command cooldown/dedup so viewer can press `1`/`2` immediately after following
    if (
      (cmd.type === 'BUY' || cmd.type === 'SHORT' || cmd.type === 'CLOSE' || cmd.type === 'FLIP') &&
      this.phase !== 'SETTLEMENT' &&
      !this.market.isFrozen(now) &&
      this.requireFollowToTrade &&
      !trader.isFollower
    ) {
      trader.zone = 'CASH';
      trader.lastActionAt = now;
      trader.lastActionKind = 'ENTER';
      trader.lastActionText = FOLLOW_GATE_BUBBLE;
      this.emitEffect({
        type: 'TRADER_ENTER',
        timestamp: now,
        userId: trader.userId,
        nickname: trader.nickname,
        title: safeStageCopy(`👀 ${trader.nickname} 想进队竞技！`, '👀 欢迎进队竞技！'),
        subtitle: FOLLOW_GATE_ONBOARDING_HINT,
        severity: 'INFO',
        isBot: trader.isBot,
      });
      this.maybeEmitChatAutoReplyForViewer(trader, rawTrimmed, cmd, bypassCooldown, now);
      return true;
    }

    if (meta) {
      meta.lastInteractiveAt = now;
      if (cmd.type === 'QUERY') {
        meta.lastQueryAt = now;
      } else {
        meta.lastText = rawTrimmed;
        meta.lastTextAt = now;
        meta.lastCommandAt = now;
      }
    }
    trader.lastActionAt = now;

    switch (cmd.type) {
      case 'VOTE': {
        const idx = cmd.voteIndex ?? 0;
        if (idx >= 0 && idx < this.nextStockCandidates.length) {
          this.stockVotes.set(trader.userId, idx);
          this.recomputeStockVotes();
          const chosen = this.nextStockCandidates[idx];
          trader.lastActionKind = 'CHEER';
          trader.lastActionText = safeStageCopy(`🗳️ 投 ${chosen.stock.name}!`, '🗳️ 已投票！');
        }
        return true;
      }

      case 'QUERY': {
        const rankNum = this.getCachedRankForTrader(trader);
        trader.lastActionKind = 'QUERY';
        trader.lastActionText = formatCompactQueryText(
          trader.totalScore,
          trader.roundRoi,
          rankNum,
          trader.userId
        );
        this.maybeEmitScoreCheckAutoReply(trader, rankNum, bypassCooldown, now);
        return true;
      }

      case 'CHEER': {
        const cleanCheer =
          cmd.cheerText && !containsForbiddenStageText(cmd.cheerText) ? cmd.cheerText : '666！';
        trader.lastActionKind = 'CHEER';
        trader.lastActionText = cleanCheer;
        if (trader.zone === 'BULL') {
          this.chargeLikeCannon('BULL', 2, now, trader.nickname);
        } else if (trader.zone === 'BEAR') {
          this.chargeLikeCannon('BEAR', 2, now, trader.nickname);
        }
        this.maybeEmitChatAutoReplyForViewer(trader, rawTrimmed, cmd, bypassCooldown, now);
        return true;
      }

      case 'REVIVE': {
        this.maybeEmitChatAutoReplyForViewer(trader, rawTrimmed, cmd, bypassCooldown, now);
        if (!trader.onRooftop) {
          trader.lastActionText = '还在场内激战呢！';
          return true;
        }
        if (trader.cooldownUntil > now) {
          const remainSec = Math.max(1, Math.ceil((trader.cooldownUntil - now) / 1000));
          trader.lastActionText = `🛵 送外卖剩${remainSec}s，点赞可减CD！`;
          return true;
        }
        this.reviveTrader(trader, now, 'COMMAND');
        return true;
      }

      case 'SET_LEVERAGE': {
        // Honor valid conservative multipliers cleanly while capping above the uniform board active multiplier!
        const boardMult = this.getBoardActiveMultiplier();
        const cappedMult = clamp(cmd.leverage ?? boardMult, 1, boardMult);
        if (meta) {
          meta.preferredLeverage = cappedMult;
        }
        trader.leverage = snapEffectiveLeverage(cappedMult, 1);
        trader.lastActionText = '⚡ 冲锋节奏已切换！';
        return true;
      }

      case 'BUY':
      case 'SHORT':
      case 'CLOSE':
      case 'FLIP': {
        if (this.phase === 'SETTLEMENT') {
          trader.lastActionText = '本局已结算，扣【1/2/3】选下局！';
          return true;
        }
        if (this.market.isFrozen(now)) {
          trader.lastActionText = '❄️ 补给暂停中，稍后继续！';
          return true;
        }

        // Follow-to-Trade Gate: unfollowed viewers stay in 围观席 & get spotlight prompt!
        if (this.requireFollowToTrade && !trader.isFollower) {
          trader.zone = 'CASH';
          trader.lastActionKind = 'ENTER';
          trader.lastActionText = FOLLOW_GATE_BUBBLE;
          this.emitEffect({
            type: 'TRADER_ENTER',
            timestamp: now,
            userId: trader.userId,
            nickname: trader.nickname,
            title: safeStageCopy(`👀 ${trader.nickname} 想进队竞技！`, '👀 欢迎进队竞技！'),
            subtitle: FOLLOW_GATE_ONBOARDING_HINT,
            severity: 'INFO',
            isBot: trader.isBot,
          });
          return true;
        }

        if (trader.onRooftop) {
          const remainSec = Math.max(1, Math.ceil(Math.max(0, trader.cooldownUntil - now) / 1000));
          trader.lastActionText = `🛵 黄袍加身剩${remainSec}s，点赞减CD！`;
          return true;
        }

        if (cmd.type === 'BUY') {
          this.executeOpenOrder(
            trader,
            'LONG',
            cmd.ratio ?? ECONOMY.DEFAULT_ORDER_PCT,
            cmd.leverage,
            Boolean(cmd.allIn || cmd.units === 2),
            now,
            cmd.units
          );
        } else if (cmd.type === 'SHORT') {
          this.executeOpenOrder(
            trader,
            'SHORT',
            cmd.ratio ?? ECONOMY.DEFAULT_ORDER_PCT,
            cmd.leverage,
            Boolean(cmd.allIn || cmd.units === 2),
            now,
            cmd.units
          );
        } else if (cmd.type === 'CLOSE') {
          this.executeCloseOrder(
            trader,
            cmd.ratio ?? 1,
            now,
            false,
            false,
            Boolean(cmd.closeAll),
            cmd.units
          );
        } else if (cmd.type === 'FLIP') {
          this.executeFlipOrder(trader, cmd.targetSide, cmd.leverage, now);
        }
        this.maybeEmitChatAutoReplyForViewer(trader, rawTrimmed, cmd, bypassCooldown, now);
        return true;
      }
    }
  }

  private executeOpenOrder(
    trader: TraderState,
    side: PositionSide,
    ratio: number,
    explicitLeverage: LeverageOption | undefined,
    allIn: boolean,
    now: number,
    units?: 1 | 2
  ): void {
    const price = this.market.currentPrice;

    // Auto-close opposite position & settle into pocket first — forbid simultaneous Long & Short!
    if (trader.position && trader.position.side !== side) {
      this.executeCloseOrder(trader, 1, now, true, true, true);
      if (trader.onRooftop) {
        return;
      }
    }

    const meta = this.traderMeta.get(trader.userId);
    const existingMargin =
      trader.position && trader.position.side === side ? trader.position.margin : 0;
    const capRoom = round2(Math.max(0, ECONOMY.MAX_POSITION_MARGIN - existingMargin));

    if (capRoom < MIN_REMAINING_MARGIN) {
      trader.lastActionText =
        side === 'LONG' ? '🔴 已满 1,000 分上限！' : '🟢 已满 1,000 分上限！';
      return;
    }

    let requestedMargin: number;
    if (units === 2 || allIn) {
      requestedMargin = capRoom;
    } else if (units === 1) {
      requestedMargin = Math.min(ECONOMY.UNIT_MARGIN, capRoom);
    } else {
      const safeRatio = clamp(Number.isFinite(ratio) ? ratio : 1, 0.1, 1);
      const basePool = Math.min(trader.cash, capRoom);
      requestedMargin = Math.min(capRoom, basePool * safeRatio);
    }

    const margin = round2(Math.min(requestedMargin, capRoom, trader.cash));

    if (margin < MIN_REMAINING_MARGIN) {
      if (trader.position?.side === side) {
        trader.lastActionText =
          side === 'LONG' ? '🔴 可用余分不足加档！' : '🟢 可用余分不足加档！';
        return;
      }
      this.enterDepletedDeliveryCooldown(trader, now, side);
      return;
    }

    // Exact point-spread math (0 trade fee): shares = margin / 5 so 1.00 pt move = ±100 (500) / ±200 (1,000),
    // and 5.00 pts adverse move zeroes out remainingMargin cleanly!
    // Preserve optional explicit SET_LEVERAGE override (`meta.preferredLeverage`) if user explicitly dialed it down.
    const boardMult = this.getBoardActiveMultiplier();
    const customMult =
      meta?.preferredLeverage !== undefined
        ? clamp(meta.preferredLeverage, 1, boardMult)
        : undefined;
    const shares =
      customMult !== undefined
        ? (margin * customMult) / Math.max(0.01, price)
        : margin / ECONOMY.WIPEOUT_POINT_MOVE;
    const notional =
      customMult !== undefined ? round2(margin * customMult) : round2(shares * price);

    trader.cash = Math.max(0, round2(trader.cash - margin));

    if (meta) {
      meta.tradedThisRound = true;
      if ((explicitLeverage ?? 0) >= 10) meta.usedTenXThisRound = true;
    }

    if (trader.position && trader.position.side === side) {
      const prev = trader.position;
      const totalShares = prev.shares + shares;
      const totalMargin = round2(prev.margin + margin);
      const totalNotional = round2(prev.notional + notional);
      const avgEntry = (prev.entryPrice * prev.shares + price * shares) / totalShares;
      const liveUnrealized =
        side === 'LONG'
          ? (price - avgEntry) * totalShares
          : (avgEntry - price) * totalShares;
      const liqPrice = this.computeLiquidationPrice(side, avgEntry, totalMargin, totalShares);
      const snappedLev = snapEffectiveLeverage(totalNotional, totalMargin);
      trader.position = {
        side,
        shares: totalShares,
        entryPrice: round4(avgEntry),
        margin: totalMargin,
        leverage: snappedLev,
        notional: totalNotional,
        liquidationPrice: round2(liqPrice),
        unrealizedPnl: round2(liveUnrealized),
        unrealizedRoi: totalMargin > 0 ? round4(liveUnrealized / totalMargin) : 0,
        openedAt: prev.openedAt,
      };
    } else {
      const liqPrice = this.computeLiquidationPrice(side, price, margin, shares);
      const snappedLev = snapEffectiveLeverage(notional, margin);
      trader.position = {
        side,
        shares,
        entryPrice: round4(price),
        margin,
        leverage: snappedLev,
        notional,
        liquidationPrice: round2(liqPrice),
        unrealizedPnl: 0,
        unrealizedRoi: 0,
        openedAt: now,
      };
    }

    const totalActiveMargin = trader.position.margin;
    const isFullCapOrder = totalActiveMargin >= ECONOMY.MAX_POSITION_MARGIN - 0.5;

    trader.zone = side === 'LONG' ? 'BULL' : 'BEAR';
    trader.lastActionKind = side === 'LONG' ? 'BUY' : 'SHORT';
    trader.lastPnlDelta = undefined;

    const campVerb = side === 'LONG' ? '买涨' : '买跌';
    trader.lastActionText = safeStageCopy(
      isFullCapOrder
        ? `${side === 'LONG' ? '🔴' : '🟢'} 满档${campVerb} ${formatScore(totalActiveMargin)}！`
        : `${side === 'LONG' ? '🔴' : '🟢'} ${campVerb} ${formatScore(margin)}！`,
      `${campVerb}！`
    );

    this.totalTrades += 1;

    // Feed real-time Bull/Bear sliding order-flow pool with anti-wash-trade 15s flow fatigue
    // and sublinear cap so mid-round compounding over 15-minute rounds never hijacks the K-line
    const flowWeight = trader.isBot ? 1 : HUMAN_ORDER_FLOW_WEIGHT;
    const flowFatigue = this.consumeOrderFlowFatigue(meta, now);
    const flowPower = normalizeOrderFlowMargin(margin) * flowWeight * flowFatigue;
    this.market.recordOrderFlow(side === 'LONG' ? 'BUY' : 'SELL', flowPower, true, now);
    this.refreshTraderValuation(trader);
    this.syncHoldersTelemetryToMarket();

    const isBigOrder = !trader.isBot && margin >= ECONOMY.UNIT_MARGIN;
    this.pushFeed(
      side === 'LONG' ? 'BUY' : 'SHORT',
      trader.userId,
      trader.nickname,
      safeStageCopy(
        `${side === 'LONG' ? '🔥' : '⚡'} ${trader.nickname} ${isFullCapOrder ? '满档' : ''}${campVerb} ${formatScore(margin)} @ ${formatIndexPoints(price)}`,
        `${trader.nickname} ${campVerb}！`
      ),
      price,
      now,
      { notional: round2(margin), highlight: isBigOrder || !trader.isBot, isBot: trader.isBot }
    );

    if (isBigOrder) {
      this.emitEffect({
        type: 'BIG_ORDER',
        timestamp: now,
        userId: trader.userId,
        nickname: trader.nickname,
        title: safeStageCopy(
          `${trader.nickname} ${isFullCapOrder ? '满档' : ''}${campVerb}！`,
          `${trader.nickname} ${campVerb}！`
        ),
        subtitle: safeStageCopy(
          `投入 ${formatScore(totalActiveMargin)} · 现能量 ${formatIndexPoints(price)}`,
          `现能量 ${formatIndexPoints(price)}`
        ),
        side,
        amount: round2(totalActiveMargin),
        severity: totalActiveMargin >= 1_000 ? 'EXTREME' : 'HIGH',
        isBot: trader.isBot,
      });
    }

    if (margin >= ECONOMY.UNIT_MARGIN) {
      this.maybeEmitAmbientStandoutReply('BIG_TRADE', trader, now, side);
    }
  }

  private executeCloseOrder(
    trader: TraderState,
    ratio: number,
    now: number,
    silent = false,
    suppressFlow = false,
    forceCloseAll = false,
    closeUnits?: 1 | 2,
    isRoundFinalization = false
  ): number {
    const pos = trader.position;
    if (!pos) {
      if (!silent) trader.lastActionText = '围观待命 · 扣1买涨/2买跌！';
      return 0;
    }

    const price = this.market.currentPrice;
    let safeRatio: number;
    if (forceCloseAll || closeUnits === 2) {
      safeRatio = 1;
    } else if (closeUnits === 1) {
      safeRatio =
        pos.margin <= ECONOMY.UNIT_MARGIN + MIN_REMAINING_MARGIN
          ? 1
          : clamp(ECONOMY.UNIT_MARGIN / pos.margin, 0.1, 1);
    } else {
      safeRatio = Number.isFinite(ratio) ? clamp(ratio, 0.1, 1) : 1;
    }

    // Prevent margin=0, shares>0 dust: auto-promote partial close to 100% if remMargin < 10
    if (safeRatio < 1 && round2(pos.margin * (1 - safeRatio)) < MIN_REMAINING_MARGIN) {
      safeRatio = 1;
    }
    const closeShares = pos.shares * safeRatio;
    const closeMargin = round2(pos.margin * safeRatio);

    const meta = this.traderMeta.get(trader.userId);
    // 0 trade fee for all normal play (exact 1.00 pt = ±100 / ±200 math)!
    // Only neutralize micro-tick (<0.35 pt) rapid-churn wash-trade self-flow loops (>=5 bursts in 15s).
    let churnFriction = 0;
    if (meta && Math.abs(price - pos.entryPrice) < 0.35) {
      const cutoff = now - FLOW_FATIGUE_WINDOW_MS;
      while (meta.recentFlowTimestamps.length > 0 && meta.recentFlowTimestamps[0] < cutoff) {
        meta.recentFlowTimestamps.shift();
      }
      if (meta.recentFlowTimestamps.length >= 4) {
        churnFriction = closeMargin * 0.015;
      }
    }

    const rawPnl =
      pos.side === 'LONG'
        ? (price - pos.entryPrice) * closeShares
        : (pos.entryPrice - price) * closeShares;
    const netPnl = round2(rawPnl - churnFriction);
    const payout = Math.max(0, round2(closeMargin + netPnl));

    trader.cash = round2(trader.cash + payout);
    trader.realizedPnl = round2(trader.realizedPnl + netPnl);

    if (meta) {
      meta.pureTradingPnl = round2(meta.pureTradingPnl + netPnl);
    }

    if (pos.side === 'LONG') {
      this.bullCampRealizedPnl += netPnl;
    } else {
      this.bearCampRealizedPnl += netPnl;
    }

    const tradeRoi = closeMargin > 0 ? netPnl / closeMargin : 0;
    if (netPnl > 0 && (!this.bestSniper || tradeRoi > this.bestSniper.tradeRoi)) {
      this.bestSniper = {
        userId: trader.userId,
        nickname: trader.nickname,
        tradeRoi: round4(tradeRoi),
        profit: netPnl,
      };
    }

    // Closing LONG releases mild sell pressure; suppressed during instant auto-flips (`1<->2`) & settlement!
    if (!suppressFlow) {
      const flowWeight = trader.isBot ? 1 : HUMAN_ORDER_FLOW_WEIGHT;
      const flowFatigue = this.consumeOrderFlowFatigue(meta, now);
      const closeFlowPower = normalizeOrderFlowMargin(closeMargin) * flowWeight * 0.35 * flowFatigue;
      this.market.recordOrderFlow(pos.side === 'LONG' ? 'SELL' : 'BUY', closeFlowPower, true, now);
    }
    this.totalTrades += 1;

    if (safeRatio >= 0.999) {
      trader.position = null;
      trader.zone = 'CASH';
    } else {
      const rem = 1 - safeRatio;
      const remShares = pos.shares * rem;
      const remMargin = round2(pos.margin - closeMargin);
      const remNotional = round2(pos.notional * rem);
      const remUnrealized =
        pos.side === 'LONG'
          ? (price - pos.entryPrice) * remShares
          : (pos.entryPrice - price) * remShares;
      trader.position = {
        ...pos,
        shares: remShares,
        margin: remMargin,
        notional: remNotional,
        unrealizedPnl: round2(remUnrealized),
        unrealizedRoi: remMargin > 0 ? round4(remUnrealized / remMargin) : 0,
        liquidationPrice: round2(
          this.computeLiquidationPrice(pos.side, pos.entryPrice, remMargin, remShares)
        ),
      };
    }

    this.refreshTraderValuation(trader);
    this.syncHoldersTelemetryToMarket();

    // Prevent untradable <10-score zombie deadlock on manual close or auto-flip near zero remaining margin
    if (
      !isRoundFinalization &&
      this.phase !== 'SETTLEMENT' &&
      trader.position === null &&
      !trader.onRooftop &&
      trader.cash < MIN_REMAINING_MARGIN
    ) {
      this.enterDepletedDeliveryCooldown(trader, now, pos.side);
      return closeMargin;
    }

    if (!silent) {
      const isPartial = trader.position !== null;
      trader.lastActionKind = netPnl >= 0 ? 'CLOSE_WIN' : 'CLOSE_LOSS';
      trader.lastPnlDelta = netPnl;
      const closeActionLabel = isPartial ? `半档${CLOSE_TERM}` : `${CLOSE_TERM}锁分`;
      trader.lastActionText = safeStageCopy(
        netPnl >= 0
          ? `✨ ${closeActionLabel} ${formatScore(netPnl, true)}！`
          : `🛡️ ${isPartial ? '减档锁分' : '撤退锁分'} ${formatScore(netPnl, true)}`,
        `✨ ${CLOSE_TERM}锁分！`
      );

      this.pushFeed(
        'CLOSE',
        trader.userId,
        trader.nickname,
        safeStageCopy(
          `${netPnl >= 0 ? '✨' : '🛡️'} ${trader.nickname} ${closeActionLabel} ${formatScore(netPnl, true)}`,
          `${trader.nickname} ${CLOSE_TERM}锁分！`
        ),
        price,
        now,
        {
          notional: round2(closeMargin),
          pnl: netPnl,
          highlight: Math.abs(netPnl) >= 250 || !trader.isBot,
          isBot: trader.isBot,
        }
      );
    }

    return closeMargin;
  }

  private executeFlipOrder(
    trader: TraderState,
    explicitTarget: PositionSide | undefined,
    explicitLeverage: LeverageOption | undefined,
    now: number
  ): void {
    const prevSide = trader.position?.side;
    const prevUnits: 1 | 2 =
      trader.position && trader.position.margin > ECONOMY.UNIT_MARGIN + MIN_REMAINING_MARGIN
        ? 2
        : 1;
    const targetSide: PositionSide =
      explicitTarget ?? (prevSide === 'LONG' ? 'SHORT' : 'LONG');

    if (prevSide === targetSide) {
      this.executeOpenOrder(
        trader,
        targetSide,
        ECONOMY.DEFAULT_ORDER_PCT,
        explicitLeverage,
        false,
        now,
        1
      );
      return;
    }

    if (trader.position) {
      this.executeCloseOrder(trader, 1, now, true, true, true);
      if (trader.onRooftop) {
        return;
      }
    }

    this.executeOpenOrder(
      trader,
      targetSide,
      ECONOMY.DEFAULT_ORDER_PCT,
      explicitLeverage,
      prevUnits === 2,
      now,
      prevUnits
    );
  }

  /**
   * 7-Tier Gifts — Strict Camp Integrity + Option B Direct Permanent Score for Spectators:
   * - If sender holds an active camp stance (`BULL`/`LONG` or `BEAR`/`SHORT`), injects paced
   *   `scheduleGiftFlow` strictly for their own camp + charges their camp Like Cannon + grants shield/crown/bonus.
   * - If sender is unpositioned (`CASH` 围观区 or `ROOFTOP` 送外卖中), NEVER pushes K-line or charges either
   *   Like Cannon! Instead credits `senderBonusScore` DIRECTLY into permanent balance (`vaultScore`/`cash` + SQLite),
   *   clears sender cooldown, grants shield/crown/follower unlock, and emits a neutral Royal Gold `GIFT_SPECTACLE`.
   */
  private handleGiftEvent(
    trader: TraderState,
    event: Extract<LiveEvent, { type: 'GIFT' }>,
    now: number
  ): void {
    const rawCount =
      typeof event.count === 'number' && Number.isFinite(event.count)
        ? Math.floor(event.count)
        : 1;
    const count = clamp(rawCount, 1, MAX_GIFT_COUNT);

    const rawUnitDiamonds =
      typeof event.diamondCount === 'number' && Number.isFinite(event.diamondCount)
        ? Math.floor(event.diamondCount)
        : 0;
    const safeUnitDiamonds = clamp(rawUnitDiamonds, 0, MAX_GIFT_DIAMONDS);

    const rawTotalDiamonds =
      typeof event.totalDiamonds === 'number' && Number.isFinite(event.totalDiamonds)
        ? Math.floor(event.totalDiamonds)
        : 0;
    const totalDiamonds =
      rawTotalDiamonds > 0
        ? clamp(rawTotalDiamonds, 0, MAX_GIFT_DIAMONDS)
        : clamp(safeUnitDiamonds * count, 0, MAX_GIFT_DIAMONDS);

    const rule = resolveGiftEffectRule(event.giftName, totalDiamonds, count);
    const giftNameSafe = safeStageCopy(sanitizeChatText(event.giftName, 16) || '神秘好礼', '神秘好礼');
    const meta = this.traderMeta.get(trader.userId);

    // Sending ANY gift unlocks follower gate
    trader.isFollower = true;
    if (meta) {
      meta.confirmedFollower = true;
      meta.lastInteractiveAt = now;
    }

    // Strict camp detection: active BULL/BEAR position OR busted camp member on ROOFTOP rescuing teammates;
    // unpositioned spectators in CASH (围观区) are strictly neutral!
    const activeSide: PositionSide | undefined =
      trader.zone === 'BULL' || trader.position?.side === 'LONG'
        ? 'LONG'
        : trader.zone === 'BEAR' || trader.position?.side === 'SHORT'
          ? 'SHORT'
          : trader.position === null &&
              (trader.zone === 'ROOFTOP' || trader.onRooftop) &&
              meta?.lastBustedSide
            ? meta.lastBustedSide
            : undefined;
    const isNeutralSpectatorGift = !activeSide;
    const wasOnRooftop = trader.onRooftop;
    const bonus = rule.senderBonusScore;
    const isSettlementPhase = this.phase === 'SETTLEMENT';

    const severity: 'INFO' | 'HIGH' | 'EXTREME' =
      rule.tier === 'LEGENDARY' || rule.tier === 'EPIC' || rule.tier === 'WHALE'
        ? 'EXTREME'
        : rule.tier === 'LARGE' || rule.tier === 'MEDIUM'
          ? 'HIGH'
          : 'INFO';

    if (isNeutralSpectatorGift) {
      // Unpositioned CASH spectator gift -> Option B: direct permanent virtual score credit,
      // ZERO directional K-line push, ZERO bull/bear like-cannon bias!
      if (isSettlementPhase) {
        // Carry shield & crown into the next round while crediting permanent score immediately
        if (this.pendingNextRoundGifts.length >= MAX_PENDING_NEXT_ROUND_GIFTS) {
          this.pendingNextRoundGifts.shift();
        }
        this.pendingNextRoundGifts.push({
          userId: trader.userId,
          nickname: trader.nickname,
          giftName: giftNameSafe,
          count,
          side: undefined,
          neutralSpectator: true,
          rule,
          receivedAt: now,
        });
      } else {
        if (rule.reviveAllMountain) {
          this.reviveAllMountainTraders(now, `${trader.nickname} 送出 ${giftNameSafe}`);
        } else if (wasOnRooftop) {
          this.reviveTrader(trader, now, 'GIFT');
        }
      }

      if (rule.grantsShield) {
        trader.hasGiftShield = true;
      }
      if (rule.grantsCrown) {
        trader.isMarketMaker = true;
      }

      this.creditPermanentBonus(trader, bonus);
      trader.giftBonusThisRound = round2((trader.giftBonusThisRound ?? 0) + bonus);
      if (meta) {
        meta.settledPermanentBalance = round2(meta.settledPermanentBalance + bonus);
        if (meta.identity.persistable) {
          this.stageCurrentWallet(trader, meta, now, {
            idempotencyKey: `gift_perm:${event.msgId}`,
            canonicalId: meta.identity.canonicalId,
            roundId: this.roundId,
            eventType: 'ADMIN_ADJUST',
            delta: bonus,
            balanceAfter: meta.settledPermanentBalance,
            meta: { kind: 'SPECTATOR_GIFT_BONUS', giftName: giftNameSafe, count, tier: rule.tier },
            createdAt: now,
          });
        }
      }

      const shieldTag = rule.grantsShield ? ' + 护盾' : '';
      const banner = safeStageCopy(
        wasOnRooftop && !isSettlementPhase
          ? `🎁 ${trader.nickname} 送出 ${giftNameSafe}×${count}！秒离外卖区并永久入账 +${bonus} 分${shieldTag}，扣 1/11 买涨 · 2/22 买跌立即再战！`
          : `🎁 ${trader.nickname} 围观送出 ${giftNameSafe}×${count}！永久入账 +${bonus} 分${shieldTag}，扣 1/11 买涨 · 2/22 买跌随时进队！`,
        `🎁 ${trader.nickname} 送出 ${giftNameSafe}×${count}，永久入账 +${bonus} 分！`
      );

      this.refreshTraderValuation(trader);
      trader.lastActionAt = now;
      trader.lastActionKind = 'GIFT';
      trader.lastActionText = safeStageCopy(
        `🎁 永久积分 +${bonus} 分！`,
        '🎁 永久积分已入账！'
      );

      this.pushFeed('GIFT', trader.userId, trader.nickname, banner, this.market.currentPrice, now, {
        notional: bonus,
        highlight: true,
        isBot: trader.isBot,
      });

      this.emitEffect({
        type: 'GIFT_SPECTACLE',
        timestamp: now,
        userId: trader.userId,
        nickname: trader.nickname,
        title: safeStageCopy(
          `${trader.nickname} 送出 ${giftNameSafe}×${count}`,
          `${trader.nickname} 送出好礼！`
        ),
        subtitle: safeStageCopy(
          `围观直领永久 +${bonus} 分${rule.grantsShield ? ' · 获护盾' : ''} · 扣 1/11 买涨 · 2/22 买跌进队！`,
          `围观直领永久 +${bonus} 分！`
        ),
        side: undefined,
        amount: bonus,
        giftTier: rule.tier,
        vfxStyle: rule.vfxStyle,
        severity,
        isBot: trader.isBot,
      });

      const effectiveDiamondValue =
        totalDiamonds > 0 ? totalDiamonds : Math.max(1, rule.minDiamonds * count);
      this.maybeEmitGiftAutoReply(
        trader,
        giftNameSafe,
        count,
        rule.tier,
        effectiveDiamondValue,
        `+${bonus}分`,
        event.source === 'host-console',
        now
      );
      return;
    }

    const side: PositionSide = activeSide;
    const campLabel = side === 'LONG' ? '买涨队' : '买跌队';
    const dirLabel = side === 'LONG' ? '买涨' : '买跌';
    const campKey: 'BULL' | 'BEAR' = side === 'LONG' ? 'BULL' : 'BEAR';

    if (isSettlementPhase) {
      // Queue round-scoped perks (shield, crown, bonus capital, opening flow pulse, cannon charge)
      // so gifts sent during the 20s SETTLEMENT window are NEVER wasted when the next round opens!
      if (this.pendingNextRoundGifts.length >= MAX_PENDING_NEXT_ROUND_GIFTS) {
        this.pendingNextRoundGifts.shift();
      }
      this.pendingNextRoundGifts.push({
        userId: trader.userId,
        nickname: trader.nickname,
        giftName: giftNameSafe,
        count,
        side,
        rule,
        receivedAt: now,
      });

      if (rule.grantsShield) {
        trader.hasGiftShield = true;
      }
      if (rule.grantsCrown) {
        trader.isMarketMaker = true;
      }
    } else {
      // Clear Mountain Cooldown immediately (all / camp / sender)
      if (rule.reviveAllMountain) {
        this.reviveAllMountainTraders(now, `${trader.nickname} 送出 ${giftNameSafe}`);
      } else if (rule.reviveCampMountain) {
        if (trader.onRooftop) {
          this.reviveTrader(trader, now, 'GIFT');
        }
        this.reviveCampMountainTraders(side, now, `${trader.nickname} 送出 ${giftNameSafe}`);
      } else if (trader.onRooftop) {
        this.reviveTrader(trader, now, 'GIFT');
      }

      // Grant 1-hit Mountain Cooldown shield directly from `@livestock/shared` rule
      if (rule.grantsShield) {
        trader.hasGiftShield = true;
      }

      // Grant Arena Boss crown for Tiers 4-7
      if (rule.grantsCrown) {
        trader.isMarketMaker = true;
      }

      // Add clean temporary in-round boost score (`roundBonusCapital` — never free-printed into permanent vault!)
      trader.cash = round2(trader.cash + bonus);
      trader.roundBonusCapital = round2((trader.roundBonusCapital ?? 0) + bonus);
      trader.giftBonusThisRound = round2((trader.giftBonusThisRound ?? 0) + bonus);
      trader.roundStartEquity = round2(trader.roundStartEquity + bonus);

      // Paced linear/bell order-flow & gentle drift (NEVER instaseals!)
      this.market.scheduleGiftFlow(side === 'LONG' ? 'BUY' : 'SELL', rule, count, now);
    }

    const banner = safeStageCopy(
      isSettlementPhase
        ? `🎁 ${trader.nickname} 结算期送出 ${giftNameSafe}×${count}，${rule.orderMultiplierLabel} 助力已预约下局生效！`
        : rule.bannerTemplate
            .replace('{user}', trader.nickname)
            .replace('{gift}', giftNameSafe)
            .replace('{count}', String(count))
            .replace('{camp}', campLabel)
            .replace('{dir}', dirLabel),
      `🎁 ${trader.nickname} 送出 ${giftNameSafe}×${count}，助阵${campLabel}${dirLabel}！`
    );

    this.refreshTraderValuation(trader);
    trader.lastActionAt = now;
    trader.lastActionKind = 'GIFT';
    trader.lastActionText = safeStageCopy(
      isSettlementPhase
        ? `🎁 ${giftNameSafe}×${count} 下局生效！`
        : `🎁 ${giftNameSafe}×${count} · ${rule.orderMultiplierLabel}！`,
      '🎁 送出好礼！'
    );

    this.pushFeed('GIFT', trader.userId, trader.nickname, banner, this.market.currentPrice, now, {
      notional: rule.orderMultiplier,
      highlight: true,
      isBot: trader.isBot,
    });

    this.emitEffect({
      type: 'GIFT_SPECTACLE',
      timestamp: now,
      userId: trader.userId,
      nickname: trader.nickname,
      title: safeStageCopy(
        `${trader.nickname} 送出 ${giftNameSafe}×${count}`,
        `${trader.nickname} 送出好礼！`
      ),
      subtitle: safeStageCopy(
        isSettlementPhase
          ? `${rule.label} · 护盾与 +${bonus} 分已预约下局开场生效！`
          : `${rule.label} · ${campLabel}${dirLabel} · 助力 +${bonus} 分`,
        `${campLabel}${dirLabel} · 助力 +${bonus} 分`
      ),
      side,
      amount: bonus,
      giftTier: rule.tier,
      vfxStyle: rule.vfxStyle,
      severity,
      isBot: trader.isBot,
    });

    // Charge sender's camp Dual Like Cannon (strictly capped to <= 65% of targetLikes so zero double-cannon triggers!)
    if (!isSettlementPhase && rule.hypeBoost > 0) {
      const cappedHype = Math.min(
        rule.hypeBoost,
        Math.floor(this.likeCannon.targetLikes * 0.65)
      );
      this.chargeLikeCannon(campKey, cappedHype, now, trader.nickname);
    }

    const effectiveDiamondValue =
      totalDiamonds > 0 ? totalDiamonds : Math.max(1, rule.minDiamonds * count);
    this.maybeEmitGiftAutoReply(
      trader,
      giftNameSafe,
      count,
      rule.tier,
      effectiveDiamondValue,
      rule.orderMultiplierLabel,
      event.source === 'host-console',
      now
    );
  }

  /**
   * Charges the Dual Bull/Bear Like Cannon (`target = 240`, `20s` per-camp cooldown).
   * Reaching target fires at most 1 gentle ±0.75% paced boost & `LIKE_CANNON_FIRE` stage effect!
   */
  private chargeLikeCannon(
    camp: 'BULL' | 'BEAR',
    delta: number,
    now: number,
    contributorName: string
  ): void {
    if (!Number.isFinite(delta) || delta <= 0 || this.phase === 'SETTLEMENT') return;

    const target = this.likeCannon.targetLikes;
    const cooldownCap = Math.floor(target * 0.75);

    if (camp === 'BULL') {
      const inCooldown =
        this.lastBullCannonAt > 0 && now - this.lastBullCannonAt < ECONOMY.LIKE_CANNON_COOLDOWN_MS;
      if (inCooldown) {
        this.likeCannon.bullLikes = Math.min(cooldownCap, this.likeCannon.bullLikes + delta);
      } else {
        this.likeCannon.bullLikes += delta;
        if (this.likeCannon.bullLikes >= target) {
          this.likeCannon.bullLikes = Math.min(cooldownCap, this.likeCannon.bullLikes - target);
          this.likeCannon.bullTriggerCount += 1;
          this.likeCannon.lastTriggerCamp = 'BULL';
          this.likeCannon.lastTriggerAt = now;
          this.lastBullCannonAt = now;
          this.hype.ralliesTriggered += 1;
          this.fireLikeCannon('BULL', this.likeCannon.bullTriggerCount, now, contributorName);
        }
      }
    } else {
      const inCooldown =
        this.lastBearCannonAt > 0 && now - this.lastBearCannonAt < ECONOMY.LIKE_CANNON_COOLDOWN_MS;
      if (inCooldown) {
        this.likeCannon.bearLikes = Math.min(cooldownCap, this.likeCannon.bearLikes + delta);
      } else {
        this.likeCannon.bearLikes += delta;
        if (this.likeCannon.bearLikes >= target) {
          this.likeCannon.bearLikes = Math.min(cooldownCap, this.likeCannon.bearLikes - target);
          this.likeCannon.bearTriggerCount += 1;
          this.likeCannon.lastTriggerCamp = 'BEAR';
          this.likeCannon.lastTriggerAt = now;
          this.lastBearCannonAt = now;
          this.hype.ralliesTriggered += 1;
          this.fireLikeCannon('BEAR', this.likeCannon.bearTriggerCount, now, contributorName);
        }
      }
    }

    this.hype.current = Math.max(this.likeCannon.bullLikes, this.likeCannon.bearLikes);
  }

  private fireLikeCannon(
    camp: 'BULL' | 'BEAR',
    triggerCount: number,
    now: number,
    contributorName: string
  ): void {
    const isBull = camp === 'BULL';
    const side: PositionSide = isBull ? 'LONG' : 'SHORT';
    const targetLikes = this.likeCannon.targetLikes;

    // Gentle ±0.75% paced boost + modest sliding order-flow injection
    const cannonTemplate: MarketEventTemplate = {
      id: `like_cannon_${camp.toLowerCase()}_${now}`,
      kind: 'RETAIL_RALLY',
      title: isBull ? '买涨赞炮' : '买跌赞炮',
      headline: isBull
        ? `买涨队集满 ${targetLikes} 赞 · 全力买涨！`
        : `买跌队集满 ${targetLikes} 赞 · 全力买跌！`,
      driftPct: isBull ? LIKE_CANNON_DRIFT_PCT : -LIKE_CANNON_DRIFT_PCT,
      volatilityMult: 1.15,
      durationSec: LIKE_CANNON_DURATION_SEC,
      severity: 'HIGH',
    };

    this.market.addEvent(
      cannonTemplate,
      now,
      `${contributorName}等阵营合力`,
      isBull ? 'FLAME_SURGE' : 'LIGHTNING_STRIKE',
      {
        category: isBull ? 'BULL' : 'BEAR',
        isRandom: false,
        candleIndex: this.market.activeCandle.index,
      }
    );
    this.market.recordOrderFlow(isBull ? 'BUY' : 'SELL', 1_800, false, now);

    this.pushFeed(
      'EVENT',
      'crowd',
      isBull ? '买涨队' : '买跌队',
      safeStageCopy(cannonTemplate.headline, '🔥 赞炮发射！'),
      this.market.currentPrice,
      now,
      { highlight: true }
    );

    this.emitEffect({
      type: 'LIKE_CANNON_FIRE',
      timestamp: now,
      title: isBull ? '🔥 买涨赞炮发射！' : '🟢 买跌赞炮发射！',
      subtitle: safeStageCopy(
        `${isBull ? '买涨队' : '买跌队'}集满 ${targetLikes} 赞 · 火力${isBull ? '买涨' : '买跌'} (第${triggerCount}发)`,
        '赞炮满槽发射！'
      ),
      side,
      severity: 'HIGH',
    });
  }

  private reviveTrader(
    trader: TraderState,
    now: number,
    reason: 'LIKES' | 'TIMER' | 'COMMAND' | 'GIFT' | 'RESCUE'
  ): void {
    if (!trader.onRooftop) return;

    const meta = this.traderMeta.get(trader.userId);

    // Target comeback working capital: 1 standard unit = 500 score (1 pt move = ±100 score)
    const targetRevive = ECONOMY.REVIVE_SCORE;

    // 1. Always draw from player's own permanent vault FIRST if available!
    const drawnFromVault = round2(Math.min(trader.vaultScore, targetRevive));
    if (drawnFromVault > 0) {
      trader.vaultScore = round2(trader.vaultScore - drawnFromVault);
      trader.cash = round2(trader.cash + drawnFromVault);
      trader.tableBuyIn = round2((trader.tableBuyIn ?? 0) + drawnFromVault);
      trader.roundStartEquity = round2(trader.roundStartEquity + drawnFromVault);
    }

    // 2. Anti-"永赚": if vault is empty/insufficient, advance temporary delivery working capital
    // (`roundBonusCapital`), deducted back before persisting permanent wallet balance at settlement!
    const shortfall = Math.max(0, round2(targetRevive - trader.cash));
    let topUpGranted = 0;

    if (shortfall > 0) {
      trader.cash = round2(trader.cash + shortfall);
      trader.roundBonusCapital = round2((trader.roundBonusCapital ?? 0) + shortfall);
      trader.roundStartEquity = round2(trader.roundStartEquity + shortfall);
      topUpGranted = shortfall;
    }

    let pendingShareBonus = 0;
    if (meta && meta.pendingRooftopBonus > 0) {
      pendingShareBonus = round2(meta.pendingRooftopBonus);
      meta.pendingRooftopBonus = 0;
      trader.cash = round2(trader.cash + pendingShareBonus);
      trader.roundBonusCapital = round2((trader.roundBonusCapital ?? 0) + pendingShareBonus);
      trader.roundStartEquity = round2(trader.roundStartEquity + pendingShareBonus);
    }

    const grantScore = round2(drawnFromVault + topUpGranted + pendingShareBonus);
    const fromVault = drawnFromVault > 0 && topUpGranted === 0;

    if (meta) {
      // Allow immediate re-entry command after reviving from Mountain Cooldown
      meta.lastText = '';
      meta.lastTextAt = 0;
      meta.lastInteractiveAt = now;
    }

    trader.onRooftop = false;
    trader.rooftopSince = undefined;
    trader.cooldownUntil = 0;
    trader.cooldownTotalMs = 0;
    trader.reviveReadyAt = undefined;
    trader.reviveLikesProgress = 0;
    trader.reviveLikesNeeded = Math.ceil(this.cooldownMs / ECONOMY.LIKE_REDUCE_COOLDOWN_MS);
    trader.reviveCountThisRound += 1;
    trader.zone = 'CASH';
    trader.lastActionAt = now;
    trader.lastActionKind = 'REVIVE';
    trader.lastActionText = safeStageCopy(
      reason === 'LIKES'
        ? `❤️ 点赞满血返场 +${Math.round(grantScore)} 分！`
        : reason === 'GIFT'
          ? `🪂 送礼空降返场 +${Math.round(grantScore)} 分！`
          : reason === 'RESCUE'
            ? `🌬️ 天降暖风返场 +${Math.round(grantScore)} 分！`
            : `⚡ 冷却结束满血返场 +${Math.round(grantScore)} 分！`,
      '⚡ 满血返场！'
    );

    this.refreshTraderValuation(trader);

    this.pushFeed(
      'REVIVE',
      trader.userId,
      trader.nickname,
      safeStageCopy(
        fromVault
          ? `🛵 ${trader.nickname} 脱掉黄袍满血返场，从金库划转 ${formatScore(grantScore)} 重回赛场！`
          : `🛵 ${trader.nickname} 脱掉黄袍满血返场，带着 ${formatScore(grantScore)} 重返赛场！`,
        `🪂 ${trader.nickname} 满血返场！`
      ),
      this.market.currentPrice,
      now,
      { highlight: !trader.isBot, isBot: trader.isBot }
    );

    this.emitEffect({
      type: 'TRADER_REVIVE',
      timestamp: now,
      userId: trader.userId,
      nickname: trader.nickname,
      title: safeStageCopy(`${trader.nickname} 满血空降返场！`, '满血空降返场！'),
      subtitle: safeStageCopy(`重领 ${formatScore(grantScore)} 重返红绿对决！`, '重回赛场！'),
      amount: grantScore,
      severity: 'INFO',
      isBot: trader.isBot,
    });
  }

  private reviveCampMountainTraders(side: PositionSide, now: number, sourceTitle: string): number {
    let count = 0;
    for (const trader of this.traders.values()) {
      if (!trader.onRooftop) continue;
      const meta = this.traderMeta.get(trader.userId);
      if (!meta?.lastBustedSide || meta.lastBustedSide === side) {
        this.reviveTrader(trader, now, 'RESCUE');
        count += 1;
      }
    }
    if (count > 0) {
      const campName = side === 'LONG' ? '买涨队' : '买跌队';
      this.pushFeed(
        'REVIVE',
        'system',
        '返场播报',
        safeStageCopy(
          `🛵 【${sourceTitle}】清零${campName}外卖冷却，${count} 位黄袍队友满血返场！`,
          `🪂 ${count} 位队友满血返场！`
        ),
        this.market.currentPrice,
        now,
        { highlight: true }
      );
    }
    return count;
  }

  private reviveAllMountainTraders(now: number, sourceTitle: string): number {
    let count = 0;
    for (const trader of this.traders.values()) {
      if (trader.onRooftop) {
        this.reviveTrader(trader, now, 'RESCUE');
        count += 1;
      }
    }
    if (count > 0) {
      this.pushFeed(
        'REVIVE',
        'system',
        '返场播报',
        safeStageCopy(
          `🛵 【${sourceTitle}】瞬间清零外卖冷却，${count} 位选手全员脱袍满血返场！`,
          `🪂 ${count} 位选手满血返场！`
        ),
        this.market.currentPrice,
        now,
        { highlight: true }
      );
    }
    return count;
  }

  private applyMarketEvent(
    template: MarketEventTemplate,
    now: number,
    triggeredBy?: string,
    options?: { isRandom?: boolean }
  ): ActiveMarketEvent {
    const isRandom = options?.isRandom === true;
    const category = resolveMarketEventCategory(template);
    const vfxStyle = resolveMarketEventVfxStyle(category);
    const candleIndex = this.market.activeCandle.index;

    const curated = CURATED_EVENT_COPY[template.id];
    const icon = curated?.icon ?? CATEGORY_ICONS[category];
    const rawShortTitle = curated?.shortTitle ?? template.title;
    const safeShortTitle = safeStageCopy(truncateUnicode(rawShortTitle, 10), '随机事件');
    const effectTitle = safeStageCopy(`${icon} ${safeShortTitle}`, `${icon} 随机事件`);

    const strippedHeadline = template.headline.replace(/^【[^】]{1,12}】\s*/, '').trim();
    const rawConciseHeadline = curated?.conciseHeadline ?? (strippedHeadline || safeShortTitle);
    const conciseHeadline = safeStageCopy(
      truncateUnicode(rawConciseHeadline, RANDOM_EVENT_MAX_SUBTITLE_CHARS),
      '赛场随机事件触发！'
    );

    let effectiveTemplate: MarketEventTemplate = {
      ...template,
      title: safeShortTitle,
      headline: conciseHeadline,
    };

    if (isRandom) {
      // Gentle calibrated drift for automatic random events: vivid K-line excitement while preserving
      // 60/40 TA/flow balance & < 6% limit-cap pinning gate across both MAIN (±10%) & CHINEXT (±20%).
      const isMain = this.market.stock.board === 'MAIN';
      const driftScale = isMain ? 0.42 : 0.55;
      const maxAbsDrift = isMain ? 0.016 : 0.022;
      let scaledDrift = clamp(template.driftPct * driftScale, -maxAbsDrift, maxAbsDrift);

      const chg = this.market.changePct;
      if ((chg > 0.04 && scaledDrift > 0) || (chg < -0.04 && scaledDrift < 0)) {
        scaledDrift *= 0.5;
      }

      effectiveTemplate = {
        ...effectiveTemplate,
        driftPct: round4(scaledDrift),
        volatilityMult: clamp(template.volatilityMult, 1.0, 1.75),
        durationSec: clamp(Math.min(template.durationSec, 14), 8, 14),
        freezeMarketSec:
          typeof template.freezeMarketSec === 'number' && template.freezeMarketSec > 0
            ? Math.min(template.freezeMarketSec, 3)
            : template.freezeMarketSec,
      };
    }

    const active = this.market.addEvent(effectiveTemplate, now, triggeredBy, vfxStyle, {
      category,
      isRandom,
      candleIndex,
    });

    this.lastMarketEventTemplateId = template.id;
    if (getMarketEventTemplate(template.id)) {
      this.recentMarketEventTemplateIds = [
        ...this.recentMarketEventTemplateIds.filter((id) => id !== template.id),
        template.id,
      ].slice(-RANDOM_EVENT_RECENT_MEMORY);
    }
    if (isRandom) {
      this.lastRandomCategory = category;
      this.roundRandomEventsFired += 1;
      this.roundCategoryCounts.set(category, (this.roundCategoryCounts.get(category) ?? 0) + 1);
      this.usedRandomTemplateIdsThisRound.add(template.id);
      if (this.usedRandomTemplateIdsThisRound.size >= MARKET_EVENT_TEMPLATES.length) {
        this.usedRandomTemplateIdsThisRound.clear();
      }
    }

    if (effectiveTemplate.reviveRooftop) {
      this.reviveAllMountainTraders(now, safeShortTitle);
    }

    this.pushFeed(
      'EVENT',
      'market',
      safeShortTitle,
      safeStageCopy(`${icon} ${safeShortTitle} · ${conciseHeadline}`, conciseHeadline),
      this.market.currentPrice,
      now,
      { highlight: active.severity !== 'INFO' || isRandom }
    );

    const actualDurationSec = Math.max(1, Math.round((active.endsAt - active.startedAt) / 1000));
    this.emitEffect({
      type: 'MARKET_EVENT',
      timestamp: now,
      title: effectTitle,
      subtitle: conciseHeadline,
      side:
        category === 'BULL' || category === 'RESCUE'
          ? 'LONG'
          : category === 'BEAR'
            ? 'SHORT'
            : active.driftPct > 0
              ? 'LONG'
              : active.driftPct < 0
                ? 'SHORT'
                : undefined,
      severity: active.severity,
      meta: {
        eventId: active.id,
        templateId: active.templateId,
        category,
        vfxStyle,
        driftPct: active.driftPct,
        durationSec: actualDurationSec,
        isRandom,
        candleIndex,
      },
    });

    return active;
  }

  private handleMarketSignals(signals: readonly MarketSignal[], now: number): void {
    const stockName = this.market.stock.name;
    for (const sig of signals) {
      switch (sig.type) {
        case 'PATTERN_BREAKOUT': {
          const title = safeStageCopy(`⚡ ${sig.pattern.name} · 能量爆发！`, '⚡ 能量波爆发确认！');
          const subtitle = safeStageCopy(sig.pattern.taComment, '能量波节奏触发爆发！');
          this.pushFeed('EVENT', 'market', '能量雷达', subtitle, sig.price, now, {
            highlight: true,
          });
          this.emitEffect({
            type: 'PATTERN_BREAKOUT',
            timestamp: now,
            title,
            subtitle,
            side:
              sig.pattern.category === 'BULLISH'
                ? 'LONG'
                : sig.pattern.category === 'BEARISH'
                  ? 'SHORT'
                  : undefined,
            severity: 'HIGH',
          });
          break;
        }

        case 'LIMIT_UP_SEAL':
          this.pushFeed(
            'LIMIT_UP',
            'market',
            '冲顶满格',
            safeStageCopy(
              `🔥 ${stockName} 冲顶满格！当前能量 ${formatIndexPoints(sig.price)}！`,
              `🔥 ${stockName} 冲顶满格！`
            ),
            sig.price,
            now,
            { highlight: true }
          );
          this.emitEffect({
            type: 'LIMIT_UP_SEAL',
            timestamp: now,
            title: safeStageCopy(`🔥 冲顶满格！${formatIndexPoints(sig.price)}`, '🔥 冲顶满格！'),
            subtitle: safeStageCopy(`${stockName} 冲破顶线，买涨队士气爆棚！`, '买涨队冲顶满格！'),
            side: 'LONG',
            severity: 'EXTREME',
          });
          break;

        case 'LIMIT_DOWN_SEAL':
          this.pushFeed(
            'LIMIT_DOWN',
            'market',
            '触底冰封',
            safeStageCopy(
              `⚡ ${stockName} 触底冰封！当前能量 ${formatIndexPoints(sig.price)}！`,
              `⚡ ${stockName} 触底冰封！`
            ),
            sig.price,
            now,
            { highlight: true }
          );
          this.emitEffect({
            type: 'LIMIT_DOWN_SEAL',
            timestamp: now,
            title: safeStageCopy(`⚡ 触底冰封！${formatIndexPoints(sig.price)}`, '⚡ 触底冰封！'),
            subtitle: safeStageCopy(`${stockName} 触及谷底底线，买涨队速来集结反击！`, '买跌队压至谷底！'),
            side: 'SHORT',
            severity: 'EXTREME',
          });
          break;

        case 'BOARD_BROKEN': {
          const isUp = sig.previousState === 'LIMIT_UP';
          const title = isUp ? '💥 顶线松动回弹！' : '🔥 绝地反击破冰！';
          const msg = safeStageCopy(
            isUp
              ? `💥 顶线破盾！${stockName} 满格松动回落，现能量 ${formatIndexPoints(sig.price)}！`
              : `🔥 绝地反击！${stockName} 强势破冰反弹，现能量 ${formatIndexPoints(sig.price)}！`,
            title
          );
          this.pushFeed('BOARD_BROKEN', 'market', isUp ? '破防预警' : '反击快讯', msg, sig.price, now, {
            highlight: true,
          });
          this.emitEffect({
            type: 'BOARD_BROKEN',
            timestamp: now,
            title,
            subtitle: msg,
            side: isUp ? 'SHORT' : 'LONG',
            severity: 'HIGH',
          });
          break;
        }

        case 'FLOOR_TO_CEILING':
          this.pushFeed(
            'LIMIT_UP',
            'market',
            '名场面播报',
            safeStageCopy(
              `⚡ 传说名场面【深V大逆袭】！${stockName} 从谷底一路逆袭冲顶！`,
              '⚡ 传说深V大逆袭！'
            ),
            sig.price,
            now,
            { highlight: true }
          );
          this.emitEffect({
            type: 'FLOOR_TO_CEILING',
            timestamp: now,
            title: '⚡ 传说名场面 · 深V大逆袭！',
            subtitle: safeStageCopy(`${stockName} 从谷底绝地反击冲顶，全员见证奇迹！`, '深V大逆袭！'),
            side: 'LONG',
            severity: 'EXTREME',
          });
          break;

        case 'CEILING_TO_FLOOR':
          this.pushFeed(
            'LIMIT_DOWN',
            'market',
            '名场面播报',
            safeStageCopy(
              `🌪️ 惊天过山车！${stockName} 从顶线一路极速俯冲！`,
              '🌪️ 极限过山车反转！'
            ),
            sig.price,
            now,
            { highlight: true }
          );
          this.emitEffect({
            type: 'LIMIT_DOWN_SEAL',
            timestamp: now,
            title: '🌪️ 惊天逆转 · 极限过山车！',
            subtitle: safeStageCopy(`${stockName} 从顶线极速俯冲触底！`, '极限过山车反转！'),
            side: 'SHORT',
            severity: 'EXTREME',
          });
          break;
      }
    }
  }

  private recordPriceWindowSample(price: number, now: number): void {
    if (!Number.isFinite(price) || price <= 0) return;
    const cutoff = now - ECONOMY.WIPEOUT_BURST_WINDOW_MS;
    while (this.recentPriceSamples.length > 0 && this.recentPriceSamples[0].at < cutoff) {
      const expired = this.recentPriceSamples.shift();
      if (expired) {
        this.lastWindowAnchorPrice = expired.price;
      }
    }
    this.recentPriceSamples.push({ at: now, price });
    if (this.recentPriceSamples.length > 64) {
      const dropped = this.recentPriceSamples.shift();
      if (dropped) {
        this.lastWindowAnchorPrice = dropped.price;
      }
    }
  }

  private getShortWindowPriceSwing(now: number): { swingPts: number; netMovePts: number } {
    const cutoff = now - ECONOMY.WIPEOUT_BURST_WINDOW_MS;
    while (this.recentPriceSamples.length > 0 && this.recentPriceSamples[0].at < cutoff) {
      const expired = this.recentPriceSamples.shift();
      if (expired) {
        this.lastWindowAnchorPrice = expired.price;
      }
    }

    const currentPrice = this.market.currentPrice;
    const earliestPrice = Number.isFinite(this.lastWindowAnchorPrice)
      ? this.lastWindowAnchorPrice
      : this.recentPriceSamples[0]?.price ?? currentPrice;
    let windowLow = Math.min(earliestPrice, currentPrice);
    let windowHigh = Math.max(earliestPrice, currentPrice);

    for (const s of this.recentPriceSamples) {
      if (s.price < windowLow) windowLow = s.price;
      if (s.price > windowHigh) windowHigh = s.price;
    }

    // Include active candle high/low if formed inside the current 8s window
    const activeCandle = this.market.activeCandle;
    if (activeCandle && activeCandle.timestamp >= cutoff) {
      if (activeCandle.low < windowLow) windowLow = activeCandle.low;
      if (activeCandle.high > windowHigh) windowHigh = activeCandle.high;
    }

    return {
      swingPts: round2(Math.max(0, windowHigh - windowLow)),
      netMovePts: round2(currentPrice - earliestPrice),
    };
  }

  /**
   * Emits a grand K-line `LIQUIDATION_BURST` spectacle when short-term volatility is large
   * AND position wipeouts in the trailing 8s window reach the required count & score volume.
   */
  private maybeEmitLiquidationBurst(now: number): void {
    const cutoff = now - ECONOMY.WIPEOUT_BURST_WINDOW_MS;
    while (this.recentWipeoutEvents.length > 0 && this.recentWipeoutEvents[0].at < cutoff) {
      this.recentWipeoutEvents.shift();
    }

    if (this.recentWipeoutEvents.length < ECONOMY.WIPEOUT_BURST_MIN_COUNT) {
      return;
    }

    let wipedScore = 0;
    let longWipes = 0;
    let shortWipes = 0;
    let humanWipes = 0;
    let deliveryCount = 0;
    for (const ev of this.recentWipeoutEvents) {
      wipedScore += ev.margin;
      if (ev.side === 'LONG') longWipes += 1;
      else shortWipes += 1;
      if (!ev.isBot) humanWipes += 1;
      if (ev.sentToMountain) deliveryCount += 1;
    }
    wipedScore = round2(wipedScore);

    // Enforce 18s anti-spam cooldown, EXCEPT never let an earlier bot-only burst block a real human / host mass wipeout!
    const overridesBotCooldown = humanWipes >= ECONOMY.WIPEOUT_BURST_MIN_COUNT && !this.lastLiquidationBurstHadHumans;
    if (
      !overridesBotCooldown &&
      this.lastLiquidationBurstAt > 0 &&
      now - this.lastLiquidationBurstAt < ECONOMY.WIPEOUT_BURST_COOLDOWN_MS
    ) {
      return;
    }

    const { swingPts, netMovePts } = this.getShortWindowPriceSwing(now);
    const minSwingPts =
      this.market.stock.board === 'MAIN'
        ? ECONOMY.WIPEOUT_BURST_MIN_SWING_MAIN_PTS
        : ECONOMY.WIPEOUT_BURST_MIN_SWING_CHINEXT_PTS;
    if (swingPts < minSwingPts) {
      return;
    }

    let activeParticipants = 0;
    for (const t of this.traders.values()) {
      if (t.position !== null || t.onRooftop) activeParticipants += 1;
    }
    // Never suppress real human mass-wipeouts behind background simulator bot counts
    const adaptiveMinCount =
      humanWipes > 0
        ? ECONOMY.WIPEOUT_BURST_MIN_COUNT
        : Math.max(
            ECONOMY.WIPEOUT_BURST_MIN_COUNT,
            Math.min(12, Math.ceil(activeParticipants * 0.08))
          );

    const wipeoutCount = this.recentWipeoutEvents.length;
    if (wipeoutCount < adaptiveMinCount || wipedScore < ECONOMY.WIPEOUT_BURST_MIN_SCORE) {
      return;
    }

    this.lastLiquidationBurstAt = now;
    this.lastLiquidationBurstHadHumans = humanWipes > 0;
    this.recentWipeoutEvents = [];

    const isDualWipe =
      longWipes > 0 &&
      shortWipes > 0 &&
      Math.min(longWipes, shortWipes) / Math.max(1, wipeoutCount) >= 0.25;
    const wipedSide: 'LONG' | 'SHORT' | 'BOTH' = isDualWipe
      ? 'BOTH'
      : longWipes >= shortWipes
        ? 'LONG'
        : 'SHORT';
    const effectSide: PositionSide | undefined =
      wipedSide === 'LONG' ? 'SHORT' : wipedSide === 'SHORT' ? 'LONG' : undefined;
    const isMega = wipeoutCount >= 8 || wipedScore >= 5_000 || swingPts >= minSwingPts * 2.4;

    const actionHeadline =
      deliveryCount >= wipeoutCount
        ? `${wipeoutCount}人黄袍发车！`
        : deliveryCount > 0
          ? `${wipeoutCount}单清零·${deliveryCount}人发车！`
          : `${wipeoutCount}单连环清零！`;
    const rawTitle =
      wipedSide === 'BOTH'
        ? `🌪️ 能量巨震 · ${actionHeadline}`
        : wipedSide === 'LONG'
          ? `❄️ 极寒风暴 · ${actionHeadline}`
          : `🔥 烈焰风暴 · ${actionHeadline}`;
    const rawSubtitle =
      wipedSide === 'BOTH'
        ? `瞬间震荡 ${swingPts.toFixed(1)} 点 · ${formatScore(wipedScore)} 连环清零！`
        : wipedSide === 'LONG'
          ? `瞬间下压 ${swingPts.toFixed(1)} 点 · ${formatScore(wipedScore)} 连环清零！`
          : `瞬间猛冲 ${swingPts.toFixed(1)} 点 · ${formatScore(wipedScore)} 连环清零！`;

    const title = safeStageCopy(
      rawTitle,
      deliveryCount > 0 ? `🛵 ${deliveryCount}人连环黄袍发车！` : `⚡ ${wipeoutCount}单连环清零！`
    );
    const subtitle = safeStageCopy(rawSubtitle, '瞬间剧烈震荡触发连环清零风暴！');

    this.pushFeed(
      'LIQUIDATION',
      'market',
      '清零风暴',
      safeStageCopy(`${title} ${subtitle}`, title),
      this.market.currentPrice,
      now,
      { notional: wipedScore, pnl: -wipedScore, highlight: true, isBot: humanWipes === 0 }
    );

    this.emitEffect({
      type: 'LIQUIDATION_BURST',
      timestamp: now,
      title,
      subtitle,
      side: effectSide,
      amount: wipedScore,
      severity: isMega ? 'EXTREME' : 'HIGH',
      isBot: humanWipes === 0,
      meta: {
        wipeoutCount,
        deliveryCount,
        wipedScore: Math.round(wipedScore),
        swingPts,
        netMovePts,
        wipedSide,
        intensityTier: isMega ? 'MEGA' : 'HIGH',
        candleIndex: this.market.activeCandle.index,
      },
    });
  }

  private updateAllTradersMarkToMarket(now: number): void {
    const price = this.market.currentPrice;
    this.recordPriceWindowSample(price, now);

    for (const trader of this.traders.values()) {
      if (trader.position) {
        const pos = trader.position;
        const unrealizedPnl =
          pos.side === 'LONG'
            ? (price - pos.entryPrice) * pos.shares
            : (pos.entryPrice - price) * pos.shares;
        const unrealizedRoi = pos.margin > 0 ? unrealizedPnl / pos.margin : 0;

        pos.unrealizedPnl = round2(unrealizedPnl);
        pos.unrealizedRoi = round4(unrealizedRoi);

        const remainingMargin = pos.margin + unrealizedPnl;
        if (
          this.phase !== 'SETTLEMENT' &&
          round2(remainingMargin) <= round2(pos.margin * ECONOMY.LIQUIDATION_MAINTENANCE_MARGIN)
        ) {
          this.handleZeroOut(trader, now);
          continue;
        }
        this.refreshTraderValuation(trader);
      } else if (trader.equity !== trader.cash) {
        this.refreshTraderValuation(trader);
      }
    }

    if (this.phase !== 'SETTLEMENT') {
      this.maybeEmitLiquidationBurst(now);
    }
  }

  /**
   * Handles zeroing out:
   * - If `trader.hasGiftShield === true`, consumes the shield, closes safely, and blocks Mountain Cooldown!
   * - Otherwise rockets player to `ROOFTOP` (`🏔️ 山顶吹风`) for `cooldownMs` (default 45s) unless
   *   disciplined partial entry preserved reserve score >= `ROOFTOP_SCORE_THRESHOLD` (60 分).
   */
  private handleZeroOut(trader: TraderState, now: number): void {
    const pos = trader.position;
    if (!pos) return;

    const price = this.market.currentPrice;

    // 1. Gift Shield 1-hit protection! Cap savedScore <= 45% of risked margin (zero score printer!)
    // while ensuring low-cash all-in saves stay above ROOFTOP_SCORE_THRESHOLD + 20 (capped at pos.margin)
    // so Gift Shield NEVER drops someone into an instant 250ms re-liquidation loop!
    if (trader.hasGiftShield) {
      trader.hasGiftShield = false;
      const maxSave = pos.margin * 0.45;
      const baseSave = Math.min(maxSave, Math.max(pos.margin * 0.25, Math.min(200, maxSave)));
      const safeFloorTarget = ECONOMY.WIPEOUT_POCKET_THRESHOLD + 20;
      const savedScore = round2(
        trader.cash + baseSave < safeFloorTarget
          ? Math.min(pos.margin, Math.max(baseSave, safeFloorTarget - trader.cash))
          : baseSave
      );
      const lostAmount = round2(Math.max(0, pos.margin - savedScore));

      if (pos.side === 'LONG') {
        this.bullCampRealizedPnl -= lostAmount;
      } else {
        this.bearCampRealizedPnl -= lostAmount;
      }

      trader.position = null;
      trader.zone = 'CASH';
      trader.cash = round2(trader.cash + savedScore);
      // Keep full roundBonusCapital obligation intact while active on table so unbacked temporary
      // working/share/gift capital can NEVER be forgiven to mint permanent score on a small bounce!
      trader.realizedPnl = round2(trader.realizedPnl - lostAmount);
      trader.lastPnlDelta = -lostAmount;
      trader.lastActionAt = now;
      trader.lastActionKind = 'CLOSE_LOSS';
      trader.lastActionText = '🛡️ 护盾抵挡翻车！稳留赛场！';

      const meta = this.traderMeta.get(trader.userId);
      if (meta) {
        meta.pureTradingPnl = round2(meta.pureTradingPnl - lostAmount);
        // Allow immediate re-entry command after surviving via Gift Shield
        meta.lastText = '';
        meta.lastTextAt = 0;
      }

      this.refreshTraderValuation(trader);

      this.pushFeed(
        'SYSTEM',
        trader.userId,
        trader.nickname,
        safeStageCopy(
          `🛡️ ${trader.nickname} 触发礼物护盾，成功挡下归零翻车，保留 ${formatScore(trader.cash)} 继续战斗！`,
          `🛡️ ${trader.nickname} 触发礼物护盾！`
        ),
        price,
        now,
        { highlight: true, isBot: trader.isBot }
      );

      this.emitEffect({
        type: 'GIFT_SHIELD_BLOCK',
        timestamp: now,
        userId: trader.userId,
        nickname: trader.nickname,
        title: safeStageCopy(`🛡️ ${trader.nickname} 护盾挡下翻车！`, '🛡️ 护盾挡下翻车！'),
        subtitle: safeStageCopy(`保留 ${formatScore(trader.cash)}，免穿黄袍送外卖！`, '免穿黄袍！'),
        side: pos.side,
        amount: savedScore,
        severity: 'HIGH',
        isBot: trader.isBot,
      });
      return;
    }

    // 2. Normal zeroing out -> Mountain Cooldown (🏔️ 山顶吹风)
    if (pos.side === 'LONG') {
      this.bullCampRealizedPnl -= pos.margin;
      this.market.recordOrderFlow('SELL', normalizeOrderFlowMargin(pos.margin) * 0.35, false, now);
    } else {
      this.bearCampRealizedPnl -= pos.margin;
      this.market.recordOrderFlow('BUY', normalizeOrderFlowMargin(pos.margin) * 0.35, false, now);
    }

    trader.position = null;
    trader.liquidationCountThisRound += 1;
    trader.lastActionAt = now;
    trader.lastActionKind = 'LIQUIDATED';
    this.totalLiquidations += 1;

    const meta = this.traderMeta.get(trader.userId);
    if (meta) {
      meta.lastBustedSide = pos.side;
    }

    const sentToMountain = trader.cash < ECONOMY.WIPEOUT_POCKET_THRESHOLD;
    this.recentWipeoutEvents.push({
      at: now,
      side: pos.side,
      margin: pos.margin,
      isBot: trader.isBot,
      sentToMountain,
    });
    const lostTotal = sentToMountain ? round2(pos.margin + trader.cash) : round2(pos.margin);
    trader.realizedPnl = round2(trader.realizedPnl - lostTotal);
    trader.lastPnlDelta = -lostTotal;
    if (meta) {
      meta.pureTradingPnl = round2(meta.pureTradingPnl - lostTotal);
    }

    const cooldownSec = Math.round(this.cooldownMs / 1000);

    if (sentToMountain) {
      trader.cash = 0;
      trader.equity = 0;
      trader.roundBonusCapital = 0;
      trader.onRooftop = true;
      trader.zone = 'ROOFTOP';
      trader.rooftopSince = now;
      trader.cooldownTotalMs = this.cooldownMs;
      trader.cooldownUntil = now + this.cooldownMs;
      trader.reviveReadyAt = trader.cooldownUntil;
      trader.reviveLikesProgress = 0;
      trader.reviveLikesNeeded = Math.ceil(this.cooldownMs / ECONOMY.LIKE_REDUCE_COOLDOWN_MS);
      trader.lastActionText = `🛵 黄袍加身 ${cooldownSec}s · 点赞减CD！`;
      if (meta) {
        // Realized table wipe: permanent balance drops strictly to vaultScore (never leaves stale equity!)
        const prevSettled = meta.settledPermanentBalance;
        const nextSettled = round2(trader.vaultScore);
        const wipeDelta = round2(nextSettled - prevSettled);
        meta.settledPermanentBalance = nextSettled;
        if (meta.identity.persistable && trader.isMaterialized) {
          this.stageCurrentWallet(
            trader,
            meta,
            now,
            Math.abs(wipeDelta) >= 0.01
              ? {
                  idempotencyKey: `wipe_settle:${this.roundId}:${meta.identity.canonicalId}:${trader.liquidationCountThisRound}:${now}`,
                  canonicalId: meta.identity.canonicalId,
                  roundId: this.roundId,
                  eventType: 'ROUND_SETTLEMENT',
                  delta: wipeDelta,
                  balanceAfter: nextSettled,
                  meta: { midRoundWipeout: true },
                  createdAt: now,
                }
              : undefined
          );
        }
      }
    } else {
      if (meta) {
        // Allow immediate re-entry command after surviving partial stop-out
        meta.lastText = '';
        meta.lastTextAt = 0;
      }

      // Keep full roundBonusCapital obligation intact while active on table (only full ROOFTOP wipeout resets it)
      trader.onRooftop = false;
      trader.zone = 'CASH';
      trader.lastActionText = safeStageCopy(
        `⚡ 翻车留底 ${formatScore(trader.cash)}`,
        '⚡ 翻车留底！'
      );
    }

    this.refreshTraderValuation(trader);

    this.pushFeed(
      'LIQUIDATION',
      trader.userId,
      trader.nickname,
      safeStageCopy(
        sentToMountain
          ? `🛵 ${trader.nickname} ${pos.side === 'LONG' ? '买涨队' : '买跌队'}归零翻车，喜提【黄袍加身】送外卖 ${cooldownSec} 秒！`
          : `⚡ ${trader.nickname} 本单归零翻车 (-${formatScore(lostTotal)})，幸好留有备用 ${formatScore(trader.cash)}！`,
        `🛵 ${trader.nickname} 黄袍加身送外卖去啦！`
      ),
      price,
      now,
      { pnl: -lostTotal, highlight: true, isBot: trader.isBot }
    );

    this.emitEffect({
      type: 'MOUNTAIN_COOLDOWN',
      timestamp: now,
      userId: trader.userId,
      nickname: trader.nickname,
      title: safeStageCopy(
        sentToMountain
          ? `🛵 ${trader.nickname} 归零翻车黄袍加身！`
          : `⚡ ${trader.nickname} 本单小翻车！`,
        '🛵 归零翻车黄袍加身！'
      ),
      subtitle: safeStageCopy(
        sentToMountain
          ? `冷却 ${cooldownSec}s · 每赞 -2s 加速返场，投喂小礼立刻空降！`
          : `保留备用积分 ${formatScore(trader.cash)}`,
        `冷却 ${cooldownSec}s · 点赞减CD！`
      ),
      side: pos.side,
      amount: lostTotal,
      severity: 'HIGH',
      isBot: trader.isBot,
    });

    if (sentToMountain) {
      this.maybeEmitAmbientStandoutReply('MOUNTAIN_WIPE', trader, now);
    }
  }

  /**
   * Transitions a flat player whose table cash fell below `MIN_REMAINING_MARGIN` (< 10 score)
   * directly into delivery cooldown (`🛵 黄袍加身`), eliminating any untradable zombie deadlock.
   */
  private enterDepletedDeliveryCooldown(
    trader: TraderState,
    now: number,
    side?: PositionSide
  ): void {
    if (trader.onRooftop || trader.position !== null || this.phase === 'SETTLEMENT') return;

    const dust = round2(Math.max(0, trader.cash));
    const meta = this.traderMeta.get(trader.userId);
    if (dust > 0) {
      trader.realizedPnl = round2(trader.realizedPnl - dust);
      trader.lastPnlDelta = -dust;
      if (meta) {
        meta.pureTradingPnl = round2(meta.pureTradingPnl - dust);
      }
    }
    if (meta && side) {
      meta.lastBustedSide = side;
    }

    const cooldownSec = Math.round(this.cooldownMs / 1000);
    trader.cash = 0;
    trader.equity = 0;
    trader.roundBonusCapital = 0;
    trader.onRooftop = true;
    trader.zone = 'ROOFTOP';
    trader.rooftopSince = now;
    trader.cooldownTotalMs = this.cooldownMs;
    trader.cooldownUntil = now + this.cooldownMs;
    trader.reviveReadyAt = trader.cooldownUntil;
    trader.reviveLikesProgress = 0;
    trader.reviveLikesNeeded = Math.ceil(this.cooldownMs / ECONOMY.LIKE_REDUCE_COOLDOWN_MS);
    trader.lastActionAt = now;
    trader.lastActionKind = 'LIQUIDATED';
    trader.lastActionText = `🛵 黄袍加身 ${cooldownSec}s · 点赞减CD！`;

    if (meta) {
      const prevSettled = meta.settledPermanentBalance;
      const nextSettled = round2(trader.vaultScore);
      const wipeDelta = round2(nextSettled - prevSettled);
      meta.settledPermanentBalance = nextSettled;
      if (meta.identity.persistable && trader.isMaterialized) {
        this.stageCurrentWallet(
          trader,
          meta,
          now,
          Math.abs(wipeDelta) >= 0.01
            ? {
                idempotencyKey: `deplete_settle:${this.roundId}:${meta.identity.canonicalId}:${trader.liquidationCountThisRound}:${now}`,
                canonicalId: meta.identity.canonicalId,
                roundId: this.roundId,
                eventType: 'ROUND_SETTLEMENT',
                delta: wipeDelta,
                balanceAfter: nextSettled,
                meta: { midRoundDepleted: true },
                createdAt: now,
              }
            : undefined
        );
      }
    }

    this.refreshTraderValuation(trader);

    this.pushFeed(
      'LIQUIDATION',
      trader.userId,
      trader.nickname,
      safeStageCopy(
        `🛵 ${trader.nickname} 积分见底，喜提【黄袍加身】送外卖 ${cooldownSec} 秒！`,
        `🛵 ${trader.nickname} 黄袍加身送外卖去啦！`
      ),
      this.market.currentPrice,
      now,
      { pnl: dust > 0 ? -dust : undefined, highlight: !trader.isBot, isBot: trader.isBot }
    );

    this.emitEffect({
      type: 'MOUNTAIN_COOLDOWN',
      timestamp: now,
      userId: trader.userId,
      nickname: trader.nickname,
      title: safeStageCopy(`🛵 ${trader.nickname} 黄袍加身送外卖！`, '🛵 黄袍加身送外卖！'),
      subtitle: safeStageCopy(
        `冷却 ${cooldownSec}s · 每赞 -2s 加速返场，投喂小礼立刻空降！`,
        `冷却 ${cooldownSec}s · 点赞减CD！`
      ),
      side,
      amount: dust,
      severity: 'HIGH',
      isBot: trader.isBot,
    });
  }

  private creditPermanentBonus(trader: TraderState, bonus: number): void {
    // Route directly to vault when player is in delivery cooldown or holds temporary working capital
    // so permanent FOLLOW/FANSCLUB bonuses are NEVER eroded by temporary roundBonusCapital!
    if (trader.onRooftop || (trader.roundBonusCapital ?? 0) > 0) {
      trader.vaultScore = round2(trader.vaultScore + bonus);
      return;
    }

    const maxBuyIn = trader.fansClubLit ? ECONOMY.FANSCLUB_TABLE_CAP : ECONOMY.TABLE_BUY_IN_CAP;
    const currentTable = trader.tableBuyIn ?? trader.cash;
    const tableSpace = Math.max(0, round2(maxBuyIn - currentTable));
    const toTable = Math.min(bonus, tableSpace);
    const toVault = round2(bonus - toTable);

    if (toTable > 0) {
      trader.cash = round2(trader.cash + toTable);
      trader.tableBuyIn = round2(currentTable + toTable);
      trader.roundStartEquity = round2(trader.roundStartEquity + toTable);
    }
    if (toVault > 0) {
      trader.vaultScore = round2(trader.vaultScore + toVault);
    }
  }

  private getBoardActiveMultiplier(): number {
    return this.market.stock.board === 'MAIN' ? MAIN_ACTIVE_MULTIPLIER : CHINEXT_ACTIVE_MULTIPLIER;
  }

  /**
   * Anti-wash-trade rolling 15s per-user order-flow fatigue:
   * 1st order -> 1.0x, 2nd -> 0.45x, 3rd -> 0.20x, rapid spam -> 0.06x / 0.02x.
   */
  private consumeOrderFlowFatigue(meta: TraderInternalMeta | undefined, now: number): number {
    if (!meta) return 1;
    const cutoff = now - FLOW_FATIGUE_WINDOW_MS;
    while (meta.recentFlowTimestamps.length > 0 && meta.recentFlowTimestamps[0] < cutoff) {
      meta.recentFlowTimestamps.shift();
    }
    const recentCount = meta.recentFlowTimestamps.length;
    meta.recentFlowTimestamps.push(now);

    if (recentCount === 0) return 1.0;
    if (recentCount === 1) return 0.45;
    if (recentCount === 2) return 0.2;
    if (recentCount === 3) return 0.06;
    return 0.02;
  }

  /**
   * Settles open positions & persists realized balances when host triggers mid-round
   * `NEXT_ROUND` / `SWITCH_STOCK`, preventing ghost unrealized PnL lock-in or loss evasion.
   */
  private finalizeInterruptedRound(now: number): void {
    let touchedPersistable = false;
    for (const trader of this.traders.values()) {
      const meta = this.traderMeta.get(trader.userId);
      if (trader.position) {
        this.executeCloseOrder(trader, 1, now, true, true, false, undefined, true);
      }
      this.refreshTraderValuation(trader);
      if (meta && !trader.isBot) {
        const settledTable = Math.max(0, round2(trader.cash - (trader.roundBonusCapital ?? 0)));
        const settledPermanent = round2(trader.vaultScore + settledTable);
        if (trader.isMaterialized && meta.identity.persistable) {
          if (Math.abs(settledPermanent - meta.settledPermanentBalance) >= 0.01) {
            const delta = round2(settledPermanent - meta.settledPermanentBalance);
            meta.settledPermanentBalance = settledPermanent;
            meta.lifetimeTradingPnl = round2(meta.lifetimeTradingPnl + meta.pureTradingPnl);
            this.stageCurrentWallet(trader, meta, now, {
              idempotencyKey: `interrupted_settle:${this.roundId}:${meta.identity.canonicalId}`,
              canonicalId: meta.identity.canonicalId,
              roundId: this.roundId,
              eventType: 'ROUND_SETTLEMENT',
              delta,
              balanceAfter: settledPermanent,
              meta: { interrupted: true, pnl: meta.pureTradingPnl },
              createdAt: now,
            });
            touchedPersistable = true;
          }
        } else {
          meta.settledPermanentBalance = settledPermanent;
        }
      }
    }
    if (touchedPersistable) {
      this.careerRepo.flushDirtyWallets();
    }
  }

  private refreshTraderValuation(trader: TraderState): void {
    const posValue = trader.position
      ? Math.max(0, trader.position.margin + trader.position.unrealizedPnl)
      : 0;
    trader.equity = round2(trader.cash + posValue);
    trader.totalScore = round2(trader.equity + trader.vaultScore);
    trader.roundPnl = round2(trader.equity - trader.roundStartEquity);
    trader.roundRoi =
      trader.roundStartEquity > 0 ? round4(trader.roundPnl / trader.roundStartEquity) : 0;
    trader.wealthTier = getWealthTierForEquity(trader.equity, trader.onRooftop).tier;
    this.rankDataVersion += 1;
  }

  private computeLiquidationPrice(
    side: PositionSide,
    entryPrice: number,
    margin: number,
    shares: number
  ): number {
    if (shares <= 0) return entryPrice;
    const bufferPerShare = (margin * (1 - ECONOMY.LIQUIDATION_MAINTENANCE_MARGIN)) / shares;
    if (side === 'LONG') {
      return Math.max(0.01, entryPrice - bufferPerShare);
    }
    return entryPrice + bufferPerShare;
  }

  private advancePhase(now: number): void {
    const idx = PHASE_ORDER.indexOf(this.phase);
    if (idx < 0 || idx === PHASE_ORDER.length - 1) {
      const nextStock = this.pickWinningNextStock();
      this.startNewRound(nextStock, now);
      return;
    }
    this.enterPhase(PHASE_ORDER[idx + 1], now);
  }

  private enterPhase(nextPhase: RoundPhase, now: number): void {
    this.phase = nextPhase;
    this.phaseEndsAt = now + TIMING.PHASE_DURATIONS_SEC[nextPhase] * 1000;

    if (nextPhase === 'PRE_OPEN') {
      this.nextRandomEventAt = 0;
    } else if (nextPhase === 'MORNING_SESSION') {
      if (this.roundRandomEventsFired === 0 && this.nextRandomEventAt === 0) {
        const firstOffsetMs =
          RANDOM_EVENT_FIRST_MIN_MS +
          Math.round(this.rng() * (RANDOM_EVENT_FIRST_MAX_MS - RANDOM_EVENT_FIRST_MIN_MS));
        this.nextRandomEventAt = now + firstOffsetMs;
      }
      this.emitEffect({
        type: 'ROUND_BELL',
        timestamp: now,
        title: `🔔 ${PHASE_LABELS.MORNING_SESSION}`,
        subtitle: safeStageCopy(
          `${this.market.stock.name} 正式开打！扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM}！`,
          `正式开打！扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM}！`
        ),
        severity: 'INFO',
      });
    } else if (nextPhase === 'MIDDAY_EVENT') {
      if (this.nextRandomEventAt === 0) {
        this.nextRandomEventAt = now + 6_000 + Math.round(this.rng() * 4_000);
      }
      this.emitEffect({
        type: 'ROUND_BELL',
        timestamp: now,
        title: `⚡ ${PHASE_LABELS.MIDDAY_EVENT}`,
        subtitle: '中场狂欢波幅升级！趣味随机事件即将来袭！',
        severity: 'HIGH',
      });
    } else if (nextPhase === 'CLOSING_BELL') {
      if (this.nextRandomEventAt === 0) {
        this.nextRandomEventAt = now + 6_000 + Math.round(this.rng() * 4_000);
      }
      const closingSec = TIMING.PHASE_DURATIONS_SEC.CLOSING_BELL;
      const closingLabel =
        closingSec >= 60 && closingSec % 60 === 0
          ? `${closingSec / 60} 分钟`
          : `${closingSec} 秒`;
      this.emitEffect({
        type: 'ROUND_BELL',
        timestamp: now,
        title: `🔥 ${PHASE_LABELS.CLOSING_BELL}`,
        subtitle: `最后 ${closingLabel}冲刺！红绿终极决战开始！`,
        severity: 'HIGH',
      });
    } else if (nextPhase === 'SETTLEMENT') {
      this.nextRandomEventAt = 0;
      this.pendingNeedleRecoil = null;
      this.settleRound(now);
    }

    this.pushFeed(
      'SYSTEM',
      'system',
      '阶段播报',
      `⏱️ 进入【${PHASE_LABELS[nextPhase]}】阶段`,
      this.market.currentPrice,
      now,
      { highlight: nextPhase === 'CLOSING_BELL' || nextPhase === 'SETTLEMENT' }
    );
  }

  private settleRound(now: number): void {
    // 1. Auto-close all remaining open positions at closing points (suppress synthetic flow)
    // Refresh lastActionAt for active human traders so long-hold Round Champions survive rollover!
    for (const trader of this.traders.values()) {
      const meta = this.traderMeta.get(trader.userId);
      if (trader.position) {
        this.executeCloseOrder(trader, 1, now, true, true, false, undefined, true);
      }
      if (!trader.isBot && meta?.tradedThisRound) {
        trader.lastActionAt = Math.max(trader.lastActionAt, now);
      }
      this.refreshTraderValuation(trader);
    }

    const allTraders = Array.from(this.traders.values());
    // Rank fairly by roundRoi DESC, excluding unactivated pure-ENTER spectators who never sent a command
    const ranked = allTraders.filter((t) => {
      const meta = this.traderMeta.get(t.userId);
      return t.isBot || !meta || meta.scoreActivated;
    });
    if (ranked.length > 1) {
      ranked.sort(compareTraderRank);
    }
    this.rankDataVersion += 1;
    this.mutationVersion += 1;

    // Compute C1 settled permanent wallet balance (returning temporary roundBonusCapital so gifts never free-print!)
    const settledBalanceByUser = new Map<string, number>();
    for (const trader of allTraders) {
      const settledTable = Math.max(
        0,
        round2(trader.cash - (trader.roundBonusCapital ?? 0))
      );
      const settledPermanent = round2(trader.vaultScore + settledTable);
      settledBalanceByUser.set(trader.userId, settledPermanent);
      trader.totalScore = settledPermanent;
      const meta = this.traderMeta.get(trader.userId);
      if (meta && !trader.isBot) {
        meta.settledPermanentBalance = settledPermanent;
      }
    }

    const topTraders: LeaderboardEntry[] = ranked.slice(0, 10).map((t, idx) => ({
      rank: idx + 1,
      userId: t.userId,
      nickname: t.nickname,
      avatarUrl: t.avatarUrl,
      equity: t.equity,
      totalScore: settledBalanceByUser.get(t.userId) ?? t.totalScore,
      roundPnl: t.roundPnl,
      roundRoi: t.roundRoi,
      rankIcon: t.rankIcon,
      rankTierName: t.rankTierName,
      side: t.onRooftop ? 'ROOFTOP' : 'CASH',
      leverage: t.leverage,
      fansClubLevel: t.fansClubLevel || undefined,
      isBot: t.isBot,
      isMarketMaker: t.isMarketMaker,
    }));

    // Mountain Wind King: most zero-outs this round (tie-break: biggest drop) — O(N) zero-alloc scan
    let rooftopKing: RoundSettlementSummary['rooftopKing'];
    let bustedKing: TraderState | undefined;
    let worstTrader: TraderState | undefined;
    for (const t of allTraders) {
      if (t.liquidationCountThisRound > 0) {
        if (
          !bustedKing ||
          t.liquidationCountThisRound > bustedKing.liquidationCountThisRound ||
          (t.liquidationCountThisRound === bustedKing.liquidationCountThisRound &&
            t.roundPnl < bustedKing.roundPnl)
        ) {
          bustedKing = t;
        }
      }
      if (!worstTrader || t.roundPnl < worstTrader.roundPnl) {
        worstTrader = t;
      }
    }

    if (bustedKing) {
      rooftopKing = {
        userId: bustedKing.userId,
        nickname: bustedKing.nickname,
        liquidations: bustedKing.liquidationCountThisRound,
        loss: Math.abs(Math.min(0, bustedKing.roundPnl)),
      };
    } else if (worstTrader && worstTrader.roundPnl < 0) {
      rooftopKing = {
        userId: worstTrader.userId,
        nickname: worstTrader.nickname,
        liquidations: 0,
        loss: Math.abs(worstTrader.roundPnl),
      };
    }

    const bullCampPnl = round2(this.bullCampRealizedPnl);
    const bearCampPnl = round2(this.bearCampRealizedPnl);
    const winningCamp: 'BULL' | 'BEAR' | 'DRAW' =
      bullCampPnl > 0 && bullCampPnl > bearCampPnl + 1
        ? 'BULL'
        : bearCampPnl > 0 && bearCampPnl > bullCampPnl + 1
          ? 'BEAR'
          : 'DRAW';

    let specialAchievement: RoundSettlementSummary['specialAchievement'];
    if (this.market.limitStatus.isFloorToCeiling) {
      specialAchievement = 'FLOOR_TO_CEILING';
    } else if (this.market.limitStatus.isCeilingToFloor) {
      specialAchievement = 'CEILING_TO_FLOOR';
    } else if (this.market.limitStatus.state === 'LIMIT_UP') {
      specialAchievement = 'LIMIT_UP_CLOSE';
    } else if (this.market.limitStatus.state === 'LIMIT_DOWN') {
      specialAchievement = 'LIMIT_DOWN_CLOSE';
    }

    this.stockVotes.clear();
    this.nextStockCandidates = this.buildStockCandidates(this.market.stock.code);

    this.settlement = {
      roundId: this.roundId,
      stock: this.market.stock,
      openPrice: this.market.prevClose,
      closePrice: this.market.currentPrice,
      changePct: round4(this.market.changePct),
      highPrice: this.market.highPrice,
      lowPrice: this.market.lowPrice,
      totalVolume: Math.round(this.market.totalVolume),
      totalTrades: this.totalTrades,
      totalLiquidations: this.totalLiquidations,
      topTraders,
      bestSniper: this.bestSniper ? { ...this.bestSniper } : undefined,
      rooftopKing,
      bullCampPnl,
      bearCampPnl,
      winningCamp,
      specialAchievement,
      nextStockCandidates: this.nextStockCandidates.map((c) => ({ ...c })),
    };

    // Atomic SQLite settlement (bots & unmaterialized pure-ENTER spectators physically excluded!)
    const participants: ParticipantSettlementInput[] = ranked.map((t, idx) => {
      const meta = this.traderMeta.get(t.userId);
      return {
        userId: t.userId,
        nickname: t.nickname,
        avatarUrl: t.avatarUrl,
        isBot: t.isBot,
        isMaterialized: Boolean(t.isMaterialized),
        identityTier: meta?.identity.tier,
        numericUid: meta?.identity.numericUid,
        secUid: meta?.identity.secUid,
        tableBuyIn: t.tableBuyIn ?? ECONOMY.TABLE_BUY_IN_CAP,
        giftBonusCapital: t.roundBonusCapital ?? 0,
        walletBalanceAfter: settledBalanceByUser.get(t.userId) ?? t.totalScore,
        roundPnl: meta?.pureTradingPnl ?? t.roundPnl,
        roundRoi: t.roundRoi,
        rank: idx + 1,
        liquidations: t.liquidationCountThisRound,
        revives: t.reviveCountThisRound,
        tradedThisRound: Boolean(meta?.tradedThisRound),
        isMarketMaker: t.isMarketMaker,
        usedTenX: Boolean(meta?.usedTenXThisRound),
        hitFloorToCeiling: this.market.limitStatus.isFloorToCeiling,
        hitCeilingToFloor: this.market.limitStatus.isCeilingToFloor,
      };
    });

    const winner = topTraders.find((entry) => {
      const meta = this.traderMeta.get(entry.userId);
      return Boolean(meta?.tradedThisRound) && entry.roundPnl > 0;
    });
    this.careerRepo.recordRoundSettlement(
      {
        stockCode: this.market.stock.code,
        stockName: this.market.stock.name,
        openPrice: this.market.prevClose,
        closePrice: this.market.currentPrice,
        changePct: round4(this.market.changePct),
        totalVolume: Math.round(this.market.totalVolume),
        totalTrades: this.totalTrades,
        winnerUserId: winner?.userId,
        winnerNickname: winner?.nickname,
        winnerRoi: winner?.roundRoi,
        finishedAt: now,
      },
      participants
    );

    // Sync freshly settled stats from RAM LRU walletCache (zero N+1 SQL queries!)
    for (const trader of this.traders.values()) {
      const meta = this.traderMeta.get(trader.userId);
      if (!meta || trader.isBot || !trader.isMaterialized) continue;
      const wallet = this.careerRepo.peekWallet(meta.identity);
      if (!wallet) continue;

      const tier = getRankTierForExp(wallet.careerExp);
      trader.careerExp = wallet.careerExp;
      trader.championships = wallet.championships;
      trader.winStreak = wallet.winStreak;
      trader.rankTierId = tier.id;
      trader.rankTierName = tier.name;
      trader.rankIcon = tier.icon;
      trader.totalScore = wallet.balance;
      meta.settledPermanentBalance = wallet.balance;
      meta.lifetimeTradingPnl = wallet.lifetimeTradingPnl;
      meta.peakBalance = wallet.peakBalance;
      meta.badges = [...wallet.badges];
    }

    this.syncHoldersTelemetryToMarket();

    this.onCareerUpdated?.(this.careerRepo.getCareerLeaderboard(20));
    this.onWealthUpdated?.(this.careerRepo.getWealthLeaderboard(20));

    this.emitEffect({
      type: 'ROUND_BELL',
      timestamp: now,
      title: safeStageCopy(
        `🏆 本局荣耀结算！本场积分王：${winner?.nickname ?? '暂无'}`,
        '🏆 本局荣耀结算！'
      ),
      subtitle: safeStageCopy(
        `${this.market.stock.name} 终局能量 ${formatIndexPoints(this.market.currentPrice)} · 扣【选1/选2/选3】票选下局主题！`,
        '扣【选1/选2/选3】票选下局主题！'
      ),
      severity: 'EXTREME',
    });
  }

  /**
   * Fair ROI% ranking so newcomers with 1,000 score compete equally against wealthy veterans!
   */
  private rankTraders(traders: TraderState[]): TraderState[] {
    if (traders.length <= 1) return traders.slice();
    return traders.slice().sort(compareTraderRank);
  }

  private computeAndCacheRankedTraders(): TraderState[] {
    const ranked: TraderState[] = [];
    for (const trader of this.traders.values()) {
      const meta = this.traderMeta.get(trader.userId);
      if (!trader.isBot && meta && !meta.scoreActivated) continue;
      ranked.push(trader);
    }
    if (ranked.length > 1) {
      ranked.sort(compareTraderRank);
    }
    this.rankByUserId.clear();
    for (let i = 0; i < ranked.length; i++) {
      this.rankByUserId.set(ranked[i].userId, i + 1);
    }
    this.cachedRankedTraders = ranked;
    this.cachedRankVersion = this.rankDataVersion;
    return ranked;
  }

  private refreshRankCache(): void {
    this.computeAndCacheRankedTraders();
  }

  /**
   * O(1) cached rank lookup (refreshed every 250ms tick), with an allocation-free O(N) fallback
   * for newly joined mid-tick traders (NEVER runs O(N log N) sort per `查` query!).
   */
  private getCachedRankForTrader(trader: TraderState): number {
    const cached = this.rankByUserId.get(trader.userId);
    if (cached !== undefined) return cached;

    let ahead = 0;
    for (const other of this.traders.values()) {
      if (other.userId === trader.userId) continue;
      const otherMeta = this.traderMeta.get(other.userId);
      if (!other.isBot && otherMeta && !otherMeta.scoreActivated) continue;
      if (
        other.roundRoi > trader.roundRoi ||
        (other.roundRoi === trader.roundRoi && other.roundPnl > trader.roundPnl) ||
        (other.roundRoi === trader.roundRoi &&
          other.roundPnl === trader.roundPnl &&
          other.equity > trader.equity)
      ) {
        ahead += 1;
      }
    }
    const rankNum = ahead + 1;
    this.rankByUserId.set(trader.userId, rankNum);
    return rankNum;
  }

  private syncUserBadges(trader: TraderState, user: LiveUser): void {
    const meta = this.traderMeta.get(trader.userId);
    if ((user.fansClubLevel ?? 0) > trader.fansClubLevel) {
      trader.fansClubLevel = user.fansClubLevel ?? trader.fansClubLevel;
    }
    if (user.fansClubStatus === 1 || (user.fansClubLevel ?? 0) >= 1) {
      trader.fansClubLit = true;
      trader.isFollower = true;
      if (meta) {
        meta.isFansclub = true;
        meta.confirmedFollower = true;
      }
    }
    if (user.followStatus !== undefined && user.followStatus >= 1) {
      trader.isFollower = true;
      if (meta) meta.confirmedFollower = true;
    } else if (
      user.followStatus === 0 &&
      meta &&
      !meta.confirmedFollower &&
      !trader.fansClubLit &&
      trader.fansClubLevel < 1
    ) {
      trader.isFollower = false;
    }
    const nextPay = user.payGrade ?? user.payLevel ?? 0;
    if (nextPay > trader.payGrade) {
      trader.payGrade = nextPay;
    }
  }

  private syncHoldersTelemetryToMarket(): void {
    let activeBuyers = 0;
    let activeSellers = 0;
    let activeBuyScore = 0;
    let activeSellScore = 0;

    for (const t of this.traders.values()) {
      if (t.onRooftop || !t.position) continue;
      if (t.position.side === 'LONG') {
        activeBuyers += 1;
        activeBuyScore += t.equity;
      } else {
        activeSellers += 1;
        activeSellScore += t.equity;
      }
    }

    // Adaptive Like Cannon target scales smoothly with live room size (240 for <=20 active, ~2,640 at 500)
    const adaptiveTarget = Math.round(
      Math.max(ECONOMY.LIKE_CANNON_TARGET, 140 + (activeBuyers + activeSellers) * 5)
    );
    this.likeCannon.targetLikes = adaptiveTarget;
    this.hype.target = adaptiveTarget;

    this.market.setActiveHoldersTelemetry(
      activeBuyers,
      activeSellers,
      activeBuyScore,
      activeSellScore
    );
  }

  /**
   * Evicts a single lowest-priority flat entry when `activeTraders` hits `MAX_ACTIVE_TRADERS` (2,000).
   * - Pure ENTER (`allowEvictMaterializedHuman = false`): ONLY evicts unmaterialized spectators or bots.
   * - Active interactions (`allowEvictMaterializedHuman = true`): may evict flat materialized humans
   *   in bucket 3 ONLY AFTER flushing/staging their locked-in realized profits (`3` 落袋) to `careerRepo`!
   * - NEVER evicts any real human currently holding an open position!
   * Returns `true` if a slot was freed, `false` if no evictable candidate exists.
   */
  private evictOneActiveTrader(allowEvictMaterializedHuman: boolean, now: number): boolean {
    let bestId: string | undefined;
    let bestScore = Infinity;

    for (const [id, t] of this.traders.entries()) {
      // Never evict positioned real human viewers
      if (!t.isBot && t.position !== null) continue;
      // Pure ENTER must NEVER evict a materialized real human trader!
      if (!allowEvictMaterializedHuman && !t.isBot && t.isMaterialized) continue;

      const priorityBucket =
        !t.isMaterialized && !t.isBot && t.position === null
          ? 0
          : t.isBot && t.position === null
            ? 1
            : t.isBot
              ? 2
              : 3;
      const candidateScore = priorityBucket * 1e15 + t.lastActionAt;
      if (candidateScore < bestScore) {
        bestScore = candidateScore;
        bestId = id;
      }
    }

    if (!bestId) {
      return false;
    }

    const evicted = this.traders.get(bestId);
    const meta = this.traderMeta.get(bestId);
    if (
      evicted &&
      meta &&
      !evicted.isBot &&
      evicted.isMaterialized &&
      meta.identity.persistable &&
      evicted.position === null
    ) {
      // Persist locked-in realized profits (`3` 落袋) BEFORE evicting flat materialized human!
      const settledTable = Math.max(0, round2(evicted.cash - (evicted.roundBonusCapital ?? 0)));
      const settledPermanent = round2(evicted.vaultScore + settledTable);
      if (Math.abs(settledPermanent - meta.settledPermanentBalance) >= 0.01 || meta.pureTradingPnl !== 0) {
        const delta = round2(settledPermanent - meta.settledPermanentBalance);
        meta.settledPermanentBalance = settledPermanent;
        meta.lifetimeTradingPnl = round2(meta.lifetimeTradingPnl + meta.pureTradingPnl);
        meta.pureTradingPnl = 0;
        this.stageCurrentWallet(
          evicted,
          meta,
          now,
          delta !== 0
            ? {
                idempotencyKey: `evict_settle:${this.roundId}:${meta.identity.canonicalId}:${now}`,
                canonicalId: meta.identity.canonicalId,
                roundId: this.roundId,
                eventType: 'ROUND_SETTLEMENT',
                delta,
                balanceAfter: settledPermanent,
                meta: { evicted: true },
                createdAt: now,
              }
            : undefined
        );
      }
    }

    this.traders.delete(bestId);
    this.traderMeta.delete(bestId);
    this.nonPersistableFollowed.delete(bestId);
    this.rankByUserId.delete(bestId);
    this.rankDataVersion += 1;
    return true;
  }

  private rememberNonPersistableFollowed(userId: string): void {
    if (this.nonPersistableFollowed.has(userId)) {
      this.nonPersistableFollowed.delete(userId);
    } else if (this.nonPersistableFollowed.size >= MAX_NON_PERSISTABLE_FOLLOWED) {
      const oldest = this.nonPersistableFollowed.values().next().value;
      if (oldest !== undefined) {
        this.nonPersistableFollowed.delete(oldest);
      }
    }
    this.nonPersistableFollowed.add(userId);
  }

  private recordSpectator(canonicalId: string, nickname: string, now: number): void {
    if (this.spectatorBuffer.has(canonicalId)) {
      const prev = this.spectatorBuffer.get(canonicalId)!;
      this.spectatorBuffer.delete(canonicalId);
      this.spectatorBuffer.set(canonicalId, { ...prev, nickname, lastSeenAt: now });
      return;
    }

    if (this.spectatorBuffer.size >= ECONOMY.MAX_SPECTATOR_BUFFER) {
      const oldest = this.spectatorBuffer.keys().next().value;
      if (oldest !== undefined) {
        this.spectatorBuffer.delete(oldest);
      }
    }

    this.spectatorBuffer.set(canonicalId, {
      canonicalId,
      nickname,
      enteredAt: now,
      lastSeenAt: now,
    });
  }

  private pruneSpectatorBuffer(now: number): void {
    const cutoff = now - SPECTATOR_TTL_MS;
    for (const [id, spec] of this.spectatorBuffer.entries()) {
      if (spec.lastSeenAt < cutoff) {
        this.spectatorBuffer.delete(id);
      }
    }
  }

  /**
   * Mid-round idle spectator auto-leave pruning so pass-by viewers who swipe away
   * do not linger as ghosts in `👀 围观席`, while NEVER evicting active players,
   * bots, cooldown riders, or anyone who traded/gifted in the current round.
   * Caller flushes dirty SQLite wallets immediately prior so returning viewers
   * restore their exact permanent balance & follow status cleanly.
   */
  private pruneIdleStageSpectators(now: number): void {
    if (this.phase === 'SETTLEMENT') return;

    for (const [canonicalId, trader] of this.traders.entries()) {
      if (trader.isBot) continue;

      if (
        trader.zone !== 'CASH' ||
        trader.position !== null ||
        trader.onRooftop ||
        (trader.cooldownUntil > 0 && trader.cooldownUntil > now)
      ) {
        continue;
      }

      const meta = this.traderMeta.get(canonicalId);
      if (
        meta?.tradedThisRound ||
        (trader.giftBonusThisRound ?? 0) > 0 ||
        trader.hasGiftShield ||
        trader.isMarketMaker ||
        trader.realizedPnl !== 0
      ) {
        continue;
      }

      const lastInteractiveAt = meta?.lastInteractiveAt ?? 0;
      const lastSeenAt = Math.max(trader.lastActionAt, lastInteractiveAt);
      const isPurePassby = !trader.isMaterialized && lastInteractiveAt === 0;
      const ttlMs = isPurePassby ? PASSBY_SPECTATOR_IDLE_TTL_MS : FLAT_SPECTATOR_IDLE_TTL_MS;

      if (now - lastSeenAt >= ttlMs) {
        this.traders.delete(canonicalId);
        this.traderMeta.delete(canonicalId);
        this.nonPersistableFollowed.delete(canonicalId);
        this.rankByUserId.delete(canonicalId);
        this.rankDataVersion += 1;
      }
    }
  }

  private rememberRawIdMapping(rawId: string, canonicalId: string): void {
    if (this.rawIdToCanonical.size >= ECONOMY.MAX_WALLET_CACHE) {
      const oldest = this.rawIdToCanonical.keys().next().value;
      if (oldest !== undefined) {
        this.rawIdToCanonical.delete(oldest);
      }
    }
    this.rawIdToCanonical.set(rawId, canonicalId);
  }

  private buildStockCandidates(excludeCode: string): StockVoteOption[] {
    const pool = STOCK_CATALOG.filter((s) => s.code !== excludeCode);
    const chosen: StockDefinition[] = [];
    const copy = [...pool];

    for (let i = 0; i < 3 && copy.length > 0; i++) {
      const pickIdx = Math.floor(this.rng() * copy.length);
      chosen.push(copy.splice(pickIdx, 1)[0]);
    }

    return chosen.map((stock, index) => ({
      index,
      stock,
      votes: 0,
    }));
  }

  private recomputeStockVotes(): void {
    for (const candidate of this.nextStockCandidates) {
      candidate.votes = 0;
    }
    for (const idx of this.stockVotes.values()) {
      if (this.nextStockCandidates[idx]) {
        this.nextStockCandidates[idx].votes += 1;
      }
    }
    if (this.settlement) {
      this.settlement.nextStockCandidates = this.nextStockCandidates.map((c) => ({ ...c }));
    }
  }

  private pickWinningNextStock(): StockDefinition {
    if (this.nextStockCandidates.length > 0) {
      const sorted = [...this.nextStockCandidates].sort((a, b) => b.votes - a.votes);
      if (sorted[0].votes > 0) {
        return sorted[0].stock;
      }
    }

    this.stockCursor = (this.stockCursor + 1) % STOCK_CATALOG.length;
    const candidate = STOCK_CATALOG[this.stockCursor];
    if (candidate.code === this.market.stock.code) {
      this.stockCursor = (this.stockCursor + 1) % STOCK_CATALOG.length;
      return STOCK_CATALOG[this.stockCursor];
    }
    return candidate;
  }

  private isActivePlayPhase(): boolean {
    return (
      this.phase === 'MORNING_SESSION' ||
      this.phase === 'MIDDAY_EVENT' ||
      this.phase === 'CLOSING_BELL'
    );
  }

  private countActivePositionedTraders(): number {
    let count = 0;
    for (const trader of this.traders.values()) {
      if (!trader.onRooftop && trader.position) {
        count += 1;
      }
    }
    return count;
  }

  private computeNextRandomEventAt(now: number): number {
    const baseIntervalMs =
      RANDOM_EVENT_MIN_INTERVAL_MS +
      Math.round(this.rng() * (RANDOM_EVENT_MAX_INTERVAL_MS - RANDOM_EVENT_MIN_INTERVAL_MS));
    const activePositioned = this.countActivePositionedTraders();
    const quietCadenceMult = activePositioned === 0 ? 1.8 : 1;
    return now + Math.round(baseIntervalMs * quietCadenceMult);
  }

  private pickSmartRandomEvent(now: number): MarketEventTemplate | undefined {
    const changePct = this.market.changePct;
    const limitPct = Math.max(0.05, this.market.stock.limitPct);
    let rooftopCount = 0;
    for (const trader of this.traders.values()) {
      if (trader.onRooftop) rooftopCount += 1;
    }

    // Base category weights across all 5 K-line spectacle categories
    const weights: Record<MarketEventCategory, number> = {
      BULL: 30,
      BEAR: 30,
      CHAOS: 18,
      RESCUE: 12,
      FREEZE: 10,
    };

    // 1. Price-aware anti-runaway drama balancing
    if (changePct > 0.04) {
      weights.BEAR *= 1.85;
      weights.CHAOS *= 1.45;
      weights.BULL *= 0.45;
      if (changePct > limitPct * 0.65) {
        weights.BULL *= 0.3;
        weights.RESCUE *= 0.6;
        weights.BEAR *= 1.35;
      }
    } else if (changePct < -0.04) {
      weights.BULL *= 1.85;
      weights.RESCUE *= 1.55;
      weights.BEAR *= 0.45;
      if (changePct < -limitPct * 0.65) {
        weights.BEAR *= 0.3;
        weights.BULL *= 1.35;
      }
    }

    // 2. Mountain Cooldown rescue drama (3+ traders on 🏔️ 山顶吹风 -> boost 天降暖风)
    if (rooftopCount >= 3) {
      weights.RESCUE *= rooftopCount >= 6 ? 2.15 : 1.75;
    } else if (rooftopCount === 0 && this.roundRandomEventsFired === 0) {
      weights.RESCUE *= 0.65;
    }

    // 3. Avoid FREEZE right before the closing settlement bell
    if (this.phase === 'CLOSING_BELL' && this.phaseEndsAt - now < 15_000) {
      weights.FREEZE = 0;
    }

    // 4. Rotate all 5 categories & enforce anti-repeat memory of last 3 templates
    const isRecentTemplate = (id: string): boolean =>
      id === this.lastMarketEventTemplateId || this.recentMarketEventTemplateIds.includes(id);

    for (const cat of ALL_MARKET_EVENT_CATEGORIES) {
      const eligibleInCat = MARKET_EVENT_TEMPLATES.filter(
        (t) => resolveMarketEventCategory(t) === cat && !isRecentTemplate(t.id)
      );
      if (eligibleInCat.length === 0) {
        weights[cat] = 0;
        continue;
      }

      const usedCount = this.roundCategoryCounts.get(cat) ?? 0;
      if (this.roundRandomEventsFired > 0 && usedCount === 0) {
        weights[cat] *= 1.65;
      } else if (usedCount >= 2) {
        weights[cat] *= 0.4;
      }

      if (cat === this.lastRandomCategory) {
        weights[cat] *= 0.18;
      }
    }

    let totalWeight = 0;
    for (const cat of ALL_MARKET_EVENT_CATEGORIES) {
      totalWeight += Math.max(0, weights[cat]);
    }

    let chosenCategory: MarketEventCategory = 'CHAOS';
    if (totalWeight > 0) {
      let cursor = this.rng() * totalWeight;
      for (const cat of ALL_MARKET_EVENT_CATEGORIES) {
        const w = Math.max(0, weights[cat]);
        if (w <= 0) continue;
        cursor -= w;
        chosenCategory = cat;
        if (cursor <= 0) break;
      }
    }

    const catCandidates = MARKET_EVENT_TEMPLATES.filter(
      (t) => resolveMarketEventCategory(t) === chosenCategory && !isRecentTemplate(t.id)
    );
    const freshInRound = catCandidates.filter(
      (t) => !this.usedRandomTemplateIdsThisRound.has(t.id)
    );
    const pool =
      freshInRound.length > 0
        ? freshInRound
        : catCandidates.length > 0
          ? catCandidates
          : MARKET_EVENT_TEMPLATES.filter((t) => !isRecentTemplate(t.id));

    if (pool.length === 0) return MARKET_EVENT_TEMPLATES[0];
    const idx = Math.min(pool.length - 1, Math.floor(this.rng() * pool.length));
    return pool[idx];
  }

  private pushFeed(
    kind: TradeFeedKind,
    userId: string,
    nickname: string,
    message: string,
    price: number,
    timestamp: number,
    extra?: { notional?: number; pnl?: number; highlight?: boolean; isBot?: boolean }
  ): void {
    this.feedSeq += 1;
    const item: TradeFeedItem = {
      id: `feed_${timestamp}_${this.feedSeq}`,
      timestamp,
      userId,
      nickname: sanitizeStageNickname(nickname),
      kind,
      message: safeStageCopy(message, '红绿激战中！'),
      price: round2(price),
      notional: extra?.notional,
      pnl: extra?.pnl,
      highlight: extra?.highlight,
      isBot: extra?.isBot,
    };

    this.tradeFeed.unshift(item);
    if (this.tradeFeed.length > ECONOMY.MAX_TRADE_FEED) {
      this.tradeFeed.length = ECONOMY.MAX_TRADE_FEED;
    }
  }

  private emitEffect(effect: Omit<StageEffectEvent, 'id'>): void {
    this.effectSeq += 1;
    this.onEffect?.({
      ...effect,
      id: `fx_${effect.timestamp}_${this.effectSeq}`,
      title: safeStageCopy(effect.title, '赛场动态！'),
      subtitle: effect.subtitle ? safeStageCopy(effect.subtitle, '') : undefined,
      nickname: effect.nickname ? sanitizeStageNickname(effect.nickname) : undefined,
    });
  }

  private pushAutoReply(item: AutoReplyItem | null, isBot: boolean): void {
    if (!item || !this.autoReplyEnabled) return;

    this.autoReplies.unshift(item);
    if (isBot) {
      this.botAutoReplyIds.add(item.id);
    }
    while (this.autoReplies.length > MAX_AUTO_REPLIES) {
      const removed = this.autoReplies.pop();
      if (removed) {
        this.botAutoReplyIds.delete(removed.id);
      }
    }

    this.emitEffect({
      type: 'AUTO_REPLY',
      timestamp: item.timestamp,
      title: `@${item.nickname} · ${item.topicLabel}`,
      subtitle: item.replyText,
      userId: item.userId,
      nickname: item.nickname,
      severity: 'INFO',
      isBot,
      autoReply: item,
    });
  }

  private maybeEmitChatAutoReplyForViewer(
    viewer: Pick<TraderState, 'userId' | 'nickname' | 'avatarUrl' | 'isBot'>,
    rawText: string,
    parsedCommand: ReturnType<typeof parseDanmakuCommand>,
    bypassThrottle: boolean,
    now: number
  ): void {
    if (!this.autoReplyEnabled) return;
    const item = this.autoResponder.respondToChat({
      userId: viewer.userId,
      nickname: viewer.nickname,
      avatarUrl: viewer.avatarUrl,
      rawText,
      parsedCommand,
      stock: this.market.stock,
      orderFlow: this.market.getOrderFlowTelemetry(now),
      isBot: viewer.isBot,
      bypassThrottle,
      now,
    });
    this.pushAutoReply(item, viewer.isBot);
  }

  private maybeEmitScoreCheckAutoReply(
    trader: TraderState,
    rank: number,
    bypassThrottle: boolean,
    now: number
  ): void {
    if (!this.autoReplyEnabled) return;
    const item = this.autoResponder.respondToScoreCheck({
      userId: trader.userId,
      nickname: trader.nickname,
      avatarUrl: trader.avatarUrl,
      totalScore: trader.totalScore,
      roundRoi: trader.roundRoi,
      rank,
      isBot: trader.isBot,
      bypassThrottle,
      now,
    });
    this.pushAutoReply(item, trader.isBot);
  }

  private maybeEmitGiftAutoReply(
    trader: TraderState,
    giftName: string,
    count: number,
    tier: GiftEffectRule['tier'],
    diamondValue: number,
    orderMultiplierLabel: string,
    bypassThrottle: boolean,
    now: number
  ): void {
    if (!this.autoReplyEnabled) return;
    const item = this.autoResponder.respondToGift({
      userId: trader.userId,
      nickname: trader.nickname,
      avatarUrl: trader.avatarUrl,
      giftName,
      count,
      tier,
      diamondValue,
      orderMultiplierLabel,
      isBot: trader.isBot,
      bypassThrottle,
      now,
    });
    this.pushAutoReply(item, trader.isBot);
  }

  private maybeEmitAmbientStandoutReply(
    kind: 'BIG_TRADE' | 'MOUNTAIN_WIPE',
    trader: TraderState,
    now: number,
    side?: PositionSide
  ): void {
    if (!this.autoReplyEnabled) return;
    const item = this.autoResponder.respondToAmbientStandout({
      kind,
      side,
      userId: trader.userId,
      nickname: trader.nickname,
      avatarUrl: trader.avatarUrl,
      stock: this.market.stock,
      isBot: trader.isBot,
      now,
    });
    this.pushAutoReply(item, trader.isBot);
  }

  private rememberDedupKey(key: string, now: number): void {
    if (this.dedupLru.size >= MAX_DEDUP_ENTRIES) {
      const oldestKey = this.dedupLru.keys().next().value;
      if (oldestKey !== undefined) {
        this.dedupLru.delete(oldestKey);
      }
    }
    this.dedupLru.set(key, now);
  }

  private recordThroughput(now: number): void {
    this.recentEventTimestamps.push(now);
    this.pruneThroughput(now);
  }

  private pruneThroughput(now: number): void {
    const cutoff = now - 5000;
    while (
      this.recentEventHead < this.recentEventTimestamps.length &&
      this.recentEventTimestamps[this.recentEventHead] < cutoff
    ) {
      this.recentEventHead += 1;
    }
    const activeCount = this.recentEventTimestamps.length - this.recentEventHead;
    if (activeCount > MAX_THROUGHPUT_SAMPLES) {
      this.recentEventHead = this.recentEventTimestamps.length - MAX_THROUGHPUT_SAMPLES;
    }
    if (
      this.recentEventHead > 0 &&
      (this.recentEventHead >= 1024 ||
        this.recentEventHead * 2 >= this.recentEventTimestamps.length)
    ) {
      this.recentEventTimestamps = this.recentEventTimestamps.slice(this.recentEventHead);
      this.recentEventHead = 0;
    }
    this.roomStats.eventsPerSec = (this.recentEventTimestamps.length - this.recentEventHead) / 5;
  }
}
