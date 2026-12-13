export const APP_NAME_ZH = '能量大乱斗';
export const APP_NAME_EN = 'Energy Clash Arena';

/** Mandatory permanent green-label compliance footer for Douyin livestream stage */
export const COMPLIANCE_DISCLAIMER =
  '纯虚拟娱乐互动小游戏 · 趣味能量波与虚拟积分 · 无任何现实价值 · 仅供娱乐';

export const PORTS = {
  SERVER: 3001,
  CLIENT: 5173,
} as const;

/** Classic arcade neon Red (上冲) vs Emerald Green (下压) palette */
export const COLORS = {
  UP_RED: '#FF4D6D',
  UP_RED_BRIGHT: '#FF6B81',
  UP_RED_GLOW: 'rgba(255, 77, 109, 0.35)',
  DOWN_GREEN: '#00D084',
  DOWN_GREEN_BRIGHT: '#2EF0A5',
  DOWN_GREEN_GLOW: 'rgba(0, 208, 132, 0.35)',
  GOLD: '#FFD700',
  GOLD_GLOW: 'rgba(255, 215, 0, 0.38)',
  PURPLE: '#A855F7',
  CYAN: '#38BDF8',
  AMBER: '#F59E0B',
  BG_DARK: '#090D16',
  SURFACE_DARK: '#111827',
  SURFACE_ELEVATED: '#1A2236',
  TEXT_PRIMARY: '#F8FAFC',
  TEXT_MUTED: '#94A3B8',
} as const;

export type RoundPhase =
  | 'PRE_OPEN'
  | 'MORNING_SESSION'
  | 'MIDDAY_EVENT'
  | 'CLOSING_BELL'
  | 'SETTLEMENT';

export const PHASE_LABELS: Record<RoundPhase, string> = {
  PRE_OPEN: '热身开局',
  MORNING_SESSION: '红绿激战',
  MIDDAY_EVENT: '中场狂欢',
  CLOSING_BELL: '终极冲刺',
  SETTLEMENT: '荣耀结算',
};

export const TIMING = {
  /** Market simulation tick interval (4 Hz) */
  TICK_MS: 250,
  /** Number of ticks per candlestick bar (12 * 250ms = 3s candles) */
  CANDLE_TICKS: 12,
  /** Maximum candlesticks retained in active round payload (chunky mobile bars across 15m rounds) */
  MAX_CANDLES_VISIBLE: 72,
  /** Stage WebSocket snapshot push interval */
  STAGE_BROADCAST_MS: 250,
  /** Per-viewer command rate limit */
  COMMAND_COOLDOWN_MS: 1200,
  /** Faster cooldown for fansclub / VIP viewers */
  FANSCLUB_COOLDOWN_MS: 800,
  /** Identical message dedup window per viewer */
  DUPLICATE_TEXT_COOLDOWN_MS: 3000,
  /** Like aggregation bucket window */
  LIKE_BATCH_WINDOW_MS: 250,
  /** Idle trader prune threshold when flat (20 min > 935s 15-min round so long-hold winners survive rollover) */
  TRADER_IDLE_PRUNE_SEC: 1200,
  /** Round phase durations in seconds (exact 15:00 active battle / 15m35s full loop) */
  PHASE_DURATIONS_SEC: {
    PRE_OPEN: 15,
    MORNING_SESSION: 360,
    MIDDAY_EVENT: 360,
    CLOSING_BELL: 180,
    SETTLEMENT: 20,
  } as Record<RoundPhase, number>,
} as const;

/** Internal engine multiplier options (never rendered with financial leverage jargon on stage) */
export const ALLOWED_LEVERAGES = [1, 2, 5, 10] as const;
export type LeverageOption = (typeof ALLOWED_LEVERAGES)[number];

/**
 * Clean 3–4 digit integer score economy (ZERO currency symbols or big-money units).
 * Combines Single Permanent Score Wallet + Table Buy-In Cap + 60/40 TA/Flow K-Line weights.
 */
export const ECONOMY = {
  /** Base opening index points for every round */
  SCORE_BASE_PRICE: 100.0,
  /** Starting permanent virtual score (clean 4-digit integer) */
  INITIAL_SCORE: 1_000,
  /** Alias for numeric math compatibility with existing round calculations */
  INITIAL_CASH: 1_000,
  /** Maximum personal score brought onto the active table per round (excess locks safely in vault) */
  TABLE_BUY_IN_CAP: 1_000,
  /** Higher table cap for lit fansclub members (uses own score, never free-printed) */
  FANSCLUB_TABLE_CAP: 1_200,
  /** One-time permanent bonus score for following the host */
  FOLLOW_BONUS_SCORE: 200,
  /** Alias for compatibility */
  FOLLOW_BONUS_CASH: 200,
  /** One-time permanent bonus score for joining fansclub */
  FANSCLUB_BONUS_SCORE: 300,
  /** Daily-capped in-round boost score for sharing the room */
  SHARE_BONUS_SCORE: 150,
  /** Alias for compatibility */
  SHARE_BONUS_CASH: 150,
  /** 1 standard order unit = 500 score (1.00 index point move = ±100 score) */
  UNIT_MARGIN: 500,
  /** Max units per player on active table (2 units = 1,000 score max active position) */
  MAX_POSITION_UNITS: 2,
  /** Max active position score deployed on table per player (extra winnings stay safely in pocket) */
  MAX_POSITION_MARGIN: 1_000,
  /** Fixed adverse K-line point move that zeroes out an active table position (shares = margin / 5) */
  WIPEOUT_POINT_MOVE: 5,
  /** Pocket score floor needed to stay in 围观席 on position wipeout (< 100 flies to 45s delivery cooldown) */
  WIPEOUT_POCKET_THRESHOLD: 100,
  /** Working capital score on return from delivery cooldown (drawn from vault, else temporary working capital) */
  REVIVE_SCORE: 500,
  /** Alias for compatibility */
  REVIVE_CASH: 500,
  /** Minimum working capital floor after repeated revives in a single round */
  MIN_REVIVE_SCORE: 500,
  /** Alias for compatibility */
  MIN_REVIVE_CASH: 500,
  /** Daily comeback top-up floor for returning players */
  DAILY_RESCUE_FLOOR: 600,
  /** Higher daily comeback floor for fansclub members */
  FANSCLUB_DAILY_RESCUE_FLOOR: 800,
  /** Default Mountain Cooldown duration in milliseconds (45s) */
  COOLDOWN_MS: 45_000,
  /** Cooldown reduction per viewer like in milliseconds (-2s per like) */
  LIKE_REDUCE_COOLDOWN_MS: 2_000,
  /** Seconds in mountain cooldown before free text/auto return */
  REVIVE_COOLDOWN_SEC: 45,
  /** Personal likes needed to instantly clear mountain cooldown */
  REVIVE_LIKES_REQUIRED: 10,
  /** Faster likes threshold for fansclub members */
  FANSCLUB_REVIVE_LIKES_REQUIRED: 5,
  /** Max free top-up revives allowed per round */
  MAX_REVIVES_PER_ROUND: 3,
  /** Max daily free top-up revives (persisted in SQLite) */
  MAX_DAILY_BAILOUTS: 10,
  /** Zero trade friction for crystal-clear integer point-spread calculation */
  TRADE_FEE_RATE: 0,
  /** Simplified unit entry fraction when picking Bull (1) or Bear (2) */
  DEFAULT_ORDER_PCT: 1.0,
  /** Standard exciting score response multiplier for active camp participants (~±40 pts per 1% move) */
  DEFAULT_ACTIVE_MULTIPLIER: 4,
  /** Exact 0 remaining margin wipeout (5.00 adverse points => remainingMargin <= 0) */
  LIQUIDATION_MAINTENANCE_MARGIN: 0,
  /** Remaining score threshold below which player enters Mountain Cooldown */
  ROOFTOP_SCORE_THRESHOLD: 60,
  /** Sliding window (ms) for short-term high-volatility mass-wipeout K-line grand spectacle */
  WIPEOUT_BURST_WINDOW_MS: 8_000,
  /** Minimum 8s index point swing on standard MAIN tracks to qualify as high short-term volatility */
  WIPEOUT_BURST_MIN_SWING_MAIN_PTS: 1.8,
  /** Minimum 8s index point swing on wild CHINEXT tracks to qualify as high short-term volatility */
  WIPEOUT_BURST_MIN_SWING_CHINEXT_PTS: 2.8,
  /** Minimum wiped positions within WIPEOUT_BURST_WINDOW_MS to trigger K-line grand animation */
  WIPEOUT_BURST_MIN_COUNT: 3,
  /** Minimum total wiped table score within WIPEOUT_BURST_WINDOW_MS to trigger K-line grand animation */
  WIPEOUT_BURST_MIN_SCORE: 1_500,
  /** Cooldown (ms) between consecutive LIQUIDATION_BURST K-line grand animations */
  WIPEOUT_BURST_COOLDOWN_MS: 18_000,
  /** Per-camp likes needed to fire Dual Bull/Bear Like Cannon */
  LIKE_CANNON_TARGET: 240,
  /** Per-camp minimum cooldown between Dual Like Cannon triggers (20s) */
  LIKE_CANNON_COOLDOWN_MS: 20_000,
  /** Maximum likes counted per viewer within a rolling 5s window */
  LIKE_PER_USER_WINDOW_CAP: 30,
  /** Alias for legacy hype meter consumers */
  HYPE_METER_TARGET: 240,
  /** 60% Autonomous Technical-Analysis Pattern engine weight */
  AUTONOMOUS_TREND_WEIGHT: 0.6,
  /** 40% Real Bull/Bear viewer order & gift flow weight */
  CROWD_FLOW_WEIGHT: 0.4,
  /** Bounded active trader pool cap for 50k+ UV rooms */
  MAX_ACTIVE_TRADERS: 2_000,
  /** Bounded lightweight spectator buffer cap for pass-by viewers */
  MAX_SPECTATOR_BUFFER: 5_000,
  /** Hot wallet LRU cache cap */
  MAX_WALLET_CACHE: 20_000,
  /** Background SQLite WAL batch flush cadence */
  WALLET_FLUSH_INTERVAL_MS: 5_000,
  /** Max simultaneous avatars serialized & rendered on stage */
  MAX_VISIBLE_AVATARS: 120,
  /** Max recent feed items retained in snapshot */
  MAX_TRADE_FEED: 24,
  /** Max recent chat bubbles retained */
  MAX_CHAT_FEED: 30,
  /** Conservative anti-instaseal per-tick order impact cap (0.30% max base per 250ms tick) */
  MAX_ORDER_TICK_IMPACT: 0.003,
} as const;

export interface RankTier {
  id: string;
  name: string;
  minExp: number;
  color: string;
  icon: string;
  auraLevel: number;
}

export const RANK_TIERS: readonly RankTier[] = [
  { id: 'sprout', name: '萌新玩家', minExp: 0, color: '#86EFAC', icon: '🌱', auraLevel: 0 },
  { id: 'melon_rookie', name: '围观新星', minExp: 300, color: '#CBD5E1', icon: '👀', auraLevel: 1 },
  { id: 'charger', name: '能量新秀', minExp: 1000, color: '#38BDF8', icon: '⚡', auraLevel: 2 },
  { id: 'dip_veteran', name: '红绿达人', minExp: 2500, color: '#FACC15', icon: '🕶️', auraLevel: 3 },
  { id: 'rhythm_master', name: '节奏高手', minExp: 5500, color: '#FB7185', icon: '🔥', auraLevel: 4 },
  { id: 'arena_boss', name: '竞技大师', minExp: 10000, color: '#818CF8', icon: '💎', auraLevel: 5 },
  { id: 'legend_king', name: '巅峰王者', minExp: 20000, color: '#F59E0B', icon: '🏆', auraLevel: 6 },
  { id: 'arena_god', name: '全服战神', minExp: 40000, color: '#FFD700', icon: '👑', auraLevel: 7 },
] as const;

export type WealthVisualTier =
  | 'ROOFTOP'
  | 'SPROUT'
  | 'RETAIL'
  | 'HOT_MONEY'
  | 'LIMIT_ACE'
  | 'STOCK_GOD';

export interface WealthTierDef {
  tier: WealthVisualTier;
  label: string;
  minEquity: number;
  badge: string;
  color: string;
}

export const WEALTH_TIERS: readonly WealthTierDef[] = [
  { tier: 'ROOFTOP', label: '黄袍加身', minEquity: -Infinity, badge: '🛵', color: '#F59E0B' },
  { tier: 'SPROUT', label: '萌新玩家', minEquity: 1, badge: '🌱', color: '#4ADE80' },
  { tier: 'RETAIL', label: '能量新秀', minEquity: 1_200, badge: '⚡', color: '#E2E8F0' },
  { tier: 'HOT_MONEY', label: '红绿达人', minEquity: 1_600, badge: '🕶️', color: '#FACC15' },
  { tier: 'LIMIT_ACE', label: '竞技大师', minEquity: 2_200, badge: '🔥', color: '#FF4D6D' },
  { tier: 'STOCK_GOD', label: '巅峰王者', minEquity: 3_000, badge: '👑', color: '#FFD700' },
] as const;

export function getRankTierForExp(exp: number): RankTier {
  let current = RANK_TIERS[0];
  for (const tier of RANK_TIERS) {
    if (exp >= tier.minExp) current = tier;
  }
  return current;
}

export function getWealthTierForEquity(equity: number, onRooftop: boolean): WealthTierDef {
  if (onRooftop || equity <= 0) return WEALTH_TIERS[0];
  let current = WEALTH_TIERS[1];
  for (let i = 1; i < WEALTH_TIERS.length; i++) {
    if (equity >= WEALTH_TIERS[i].minEquity) current = WEALTH_TIERS[i];
  }
  return current;
}

export const ACHIEVEMENT_BADGES = {
  FLOOR_TO_CEILING: { id: 'FLOOR_TO_CEILING', name: '深V逆转见证者', icon: '⚡' },
  CEILING_TO_FLOOR: { id: 'CEILING_TO_FLOOR', name: '过山车幸存者', icon: '🌪️' },
  LEVERAGE_MANIAC: { id: 'LEVERAGE_MANIAC', name: '全火力冲锋王', icon: '🔥' },
  ROOFTOP_VIP: { id: 'ROOFTOP_VIP', name: '黄袍加身常客', icon: '🛵' },
  WIN_STREAK_3: { id: 'WIN_STREAK_3', name: '三连胜王者', icon: '🏆' },
  CHAMPION: { id: 'CHAMPION', name: '本场积分总冠军', icon: '👑' },
  WHALE_MAKER: { id: 'WHALE_MAKER', name: '全服领航王', icon: '🌊' },
} as const;
