import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ACHIEVEMENT_BADGES,
  ECONOMY,
  formatShortViewerId,
  getRankTierForExp,
  type CareerLeaderboardEntry,
  type IdentityTier,
  type LiveEventSource,
  type LiveUser,
  type ResolvedIdentity,
  type WealthLeaderboardEntry,
} from '@livestock/shared';

export interface CareerProfile {
  userId: string;
  nickname: string;
  avatarUrl?: string;
  isBot: boolean;
  totalScore: number;
  careerExp: number;
  totalRounds: number;
  totalProfit: number;
  bestRoundRoi: number;
  championships: number;
  top3Count: number;
  liquidationCount: number;
  winStreak: number;
  badges: string[];
  updatedAt: number;
}

export interface WalletRecord {
  canonicalId: string;
  identityTier: 'UID' | 'SEC_UID' | 'WEAK_NICK';
  numericUid?: string;
  secUid?: string;
  nickname: string;
  avatarUrl?: string;
  balance: number;
  peakBalance: number;
  lifetimeTradingPnl: number;
  totalBailoutReceived: number;
  claimedFollowAt?: number;
  claimedFansclubAt?: number;
  fansClubLevel: number;
  lastShareDay?: string;
  dailyBailoutDate?: string;
  dailyBailoutCount: number;
  seasonId: number;
  careerExp: number;
  totalRounds: number;
  bestRoundRoi: number;
  championships: number;
  top3Count: number;
  liquidationCount: number;
  winStreak: number;
  badges: string[];
  firstSeenAt: number;
  lastActiveAt: number;
  updatedAt: number;
}

export type WalletLedgerEventType =
  | 'INITIAL_GRANT'
  | 'ROUND_SETTLEMENT'
  | 'FOLLOW_BONUS'
  | 'FANSCLUB_BONUS'
  | 'BAILOUT_REVIVE'
  | 'DAILY_RESCUE'
  | 'SEASON_RESET'
  | 'ADMIN_ADJUST';

export interface PendingLedgerEntry {
  idempotencyKey?: string;
  canonicalId: string;
  roundId?: number;
  eventType: WalletLedgerEventType;
  delta: number;
  balanceAfter: number;
  meta?: Record<string, unknown>;
  createdAt: number;
}

export interface PendingAliasEntry {
  aliasKey: string;
  canonicalId: string;
  source: string;
  createdAt: number;
}

export interface WalletAdjustParams {
  canonicalId: string;
  mode: 'SET' | 'DELTA';
  amount: number;
  reason?: string;
  now?: number;
}

export interface WalletAdjustResult {
  record: WalletRecord;
  previousBalance: number;
  delta: number;
}

export interface RoundHistoryRow {
  roundId: number;
  stockCode: string;
  stockName: string;
  openPrice: number;
  closePrice: number;
  changePct: number;
  totalVolume: number;
  totalTrades: number;
  winnerUserId?: string;
  winnerNickname?: string;
  winnerRoi?: number;
  finishedAt: number;
}

export interface RoundSettlementRecordInput {
  stockCode: string;
  stockName: string;
  openPrice: number;
  closePrice: number;
  changePct: number;
  totalVolume: number;
  totalTrades: number;
  winnerUserId?: string;
  winnerNickname?: string;
  winnerRoi?: number;
  finishedAt: number;
}

export interface ParticipantSettlementInput {
  userId: string;
  nickname: string;
  avatarUrl?: string;
  isBot?: boolean;
  isMaterialized?: boolean;
  identityTier?: IdentityTier;
  numericUid?: string;
  secUid?: string;
  tableBuyIn?: number;
  giftBonusCapital?: number;
  walletBalanceAfter?: number;
  roundPnl: number;
  roundRoi: number;
  rank: number;
  liquidations: number;
  revives?: number;
  tradedThisRound?: boolean;
  isMarketMaker: boolean;
  usedTenX: boolean;
  hitFloorToCeiling: boolean;
  hitCeilingToFloor: boolean;
}

interface RawWalletRow {
  canonical_id: string;
  identity_tier: 'UID' | 'SEC_UID' | 'WEAK_NICK';
  numeric_uid: string | null;
  sec_uid: string | null;
  nickname: string;
  avatar_url: string | null;
  balance: number;
  peak_balance: number;
  lifetime_trading_pnl: number;
  total_bailout_received: number;
  claimed_follow_at: number | null;
  claimed_fansclub_at: number | null;
  fansclub_level: number;
  last_share_day: string | null;
  daily_bailout_date: string | null;
  daily_bailout_count: number;
  season_id: number;
  career_exp: number;
  total_rounds: number;
  best_round_roi: number;
  championships: number;
  top3_count: number;
  liquidation_count: number;
  win_streak: number;
  badges_json: string;
  first_seen_at: number;
  last_active_at: number;
  updated_at: number;
}

interface RawRoundRow {
  round_id: number;
  stock_code: string;
  stock_name: string;
  open_price: number;
  close_price: number;
  change_pct: number;
  total_volume: number;
  total_trades: number;
  winner_user_id: string | null;
  winner_nickname: string | null;
  winner_roi: number | null;
  finished_at: number;
}

interface LegacyCareerRow {
  user_id: string;
  nickname: string;
  avatar_url: string | null;
  is_bot?: number;
  career_exp: number;
  total_rounds: number;
  total_profit: number;
  best_round_roi: number;
  championships: number;
  top3_count: number;
  liquidation_count: number;
  win_streak: number;
  badges_json: string;
  updated_at: number;
}

const NUMERIC_UID_RE = /^\d{6,24}$/;
const MAX_ALIAS_CACHE = 40_000;
const MAX_WALLET_BALANCE = 99_999_999;
const GENERIC_NICKNAMES = new Set([
  '',
  '神秘选手',
  '神秘玩家',
  '抖音观众',
  '直播间观众',
  '匿名观众',
  '游客',
  '未知观众',
]);

let ephemeralSeq = 0;

function round2(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function safeFiniteInt(n: number | undefined, fallback = 0): number {
  return typeof n === 'number' && Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function safeFiniteNum(n: number | undefined, fallback = 0): number {
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

function minDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

function maxStringDefined(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

function parseBadges(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    // ignore malformed JSON
  }
  return [];
}

function extractNumericUid(user: LiveUser): string | undefined {
  const candidates = [user.numericUid, user.userId];
  for (const raw of candidates) {
    if (!raw) continue;
    const cleaned = raw.trim().replace(/^uid:/i, '');
    if (NUMERIC_UID_RE.test(cleaned)) {
      return cleaned;
    }
  }
  return undefined;
}

function extractSecUid(user: LiveUser): string | undefined {
  if (user.secUid) {
    const cleaned = user.secUid.trim().replace(/^sec:/i, '');
    if (
      cleaned.length >= 8 &&
      !cleaned.startsWith('dom:') &&
      !cleaned.startsWith('dom_') &&
      !cleaned.startsWith('anon:') &&
      !cleaned.startsWith('anon_') &&
      !cleaned.startsWith('bot:') &&
      !cleaned.startsWith('sim_bot_') &&
      !cleaned.startsWith('host:') &&
      !cleaned.startsWith('host_') &&
      cleaned !== 'unknown'
    ) {
      return cleaned;
    }
  }

  if (user.userId) {
    const trimmed = user.userId.trim();
    if (trimmed.startsWith('sec:') && trimmed.length >= 12) {
      const rest = trimmed.slice(4);
      if (
        !rest.startsWith('dom:') &&
        !rest.startsWith('dom_') &&
        !rest.startsWith('anon:') &&
        !rest.startsWith('anon_')
      ) {
        return rest;
      }
    }
    if (trimmed.startsWith('MS4w') && trimmed.length >= 10) {
      return trimmed;
    }
  }
  return undefined;
}

function hashShort(input: string, len = 16): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, len);
}

/**
 * Resolves any cross-bridge `LiveUser` into a deterministic canonical identity with strict priority:
 * `uid:<64bit>` > `sec:<secUid>` > `nick:<sha256_16>`, with `anon:<msgId>` isolated, `bot:` physically
 * separated from persistence, and `host:` sandboxed from real viewer rankings.
 */
export function resolveCanonicalIdentity(
  user: LiveUser,
  source: LiveEventSource,
  msgId?: string,
  roomId?: string,
  aliasLookup?: (aliasKey: string) => string | undefined
): ResolvedIdentity {
  // 1. Simulator / AI bots — physically isolated in memory (0 SQLite writes)
  if (user.isBot || source === 'simulator' || user.userId.startsWith('bot:') || user.userId.startsWith('sim_bot_')) {
    const rawBot = user.userId.trim().replace(/^bot:/, '') || `bot_${++ephemeralSeq}`;
    return {
      canonicalId: `bot:${rawBot}`,
      tier: 'BOT',
      isBot: true,
      persistable: false,
      eligibleForLifetimeBonus: false,
    };
  }

  // 2. Anonymous / mystery-man viewers — strictly isolated per message (`anon:<msgId>`)
  if (user.isAnonymous) {
    const safeMsg = (msgId && msgId.trim()) || `ep_${++ephemeralSeq}`;
    return {
      canonicalId: `anon:${safeMsg}`,
      tier: 'EPHEMERAL',
      isBot: false,
      persistable: false,
      eligibleForLifetimeBonus: false,
    };
  }

  // 3. Host console test accounts — sandboxed from real viewer permanent database
  if (source === 'host-console' || user.userId.startsWith('host:')) {
    const rawHost =
      user.userId.trim().replace(/^host:/, '') ||
      hashShort(user.nickname || `host_${++ephemeralSeq}`, 12);
    return {
      canonicalId: `host:${rawHost}`,
      tier: 'HOST_TEST',
      isBot: false,
      persistable: false,
      eligibleForLifetimeBonus: false,
    };
  }

  const numericUid = extractNumericUid(user);
  const secUid = extractSecUid(user);

  // 4. Tier 1: 64-bit numeric Douyin UID (`uid:<64bit>`) — universal anchor across all 5 real bridges
  if (numericUid) {
    const uidKey = `uid:${numericUid}`;
    const existingByUidAlias = aliasLookup?.(uidKey);
    if (existingByUidAlias) {
      return {
        canonicalId: existingByUidAlias,
        tier: 'UID',
        numericUid,
        secUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      };
    }
    if (secUid) {
      const existingBySecAlias = aliasLookup?.(`sec:${secUid}`);
      if (existingBySecAlias) {
        return {
          canonicalId: existingBySecAlias,
          tier: 'UID',
          numericUid,
          secUid,
          isBot: false,
          persistable: true,
          eligibleForLifetimeBonus: true,
        };
      }
    }
    return {
      canonicalId: uidKey,
      tier: 'UID',
      numericUid,
      secUid,
      isBot: false,
      persistable: true,
      eligibleForLifetimeBonus: true,
    };
  }

  // 5. Tier 2: Encrypted `sec_uid` (`sec:<secUid>`) — checks alias table for previously merged UID
  if (secUid) {
    const secKey = `sec:${secUid}`;
    const aliased = aliasLookup?.(secKey);
    if (aliased) {
      return {
        canonicalId: aliased,
        tier: aliased.startsWith('uid:') ? 'UID' : 'SEC_UID',
        numericUid: aliased.startsWith('uid:') ? aliased.slice(4) : undefined,
        secUid,
        isBot: false,
        persistable: true,
        eligibleForLifetimeBonus: true,
      };
    }
    return {
      canonicalId: secKey,
      tier: 'SEC_UID',
      secUid,
      isBot: false,
      persistable: true,
      eligibleForLifetimeBonus: true,
    };
  }

  // 6. Tier 3: Weak nickname fallback (`nick:<sha256_16>`) for DOM-only capture
  const trimmedNick = (user.nickname ?? '').trim();
  if (trimmedNick && !GENERIC_NICKNAMES.has(trimmedNick)) {
    const scope = (roomId && roomId.trim()) || 'global';
    return {
      canonicalId: `nick:${hashShort(`${scope}:${trimmedNick.toLowerCase()}`, 16)}`,
      tier: 'WEAK_NICK',
      isBot: false,
      persistable: true,
      eligibleForLifetimeBonus: false,
    };
  }

  // 7. Tier 4: Unidentified ephemeral viewer — strictly isolated per message (`anon:<msgId>`)
  const safeMsg = (msgId && msgId.trim()) || `ep_${++ephemeralSeq}`;
  return {
    canonicalId: `anon:${safeMsg}`,
    tier: 'EPHEMERAL',
    isBot: false,
    persistable: false,
    eligibleForLifetimeBonus: false,
  };
}

function mapWalletRow(row: RawWalletRow): WalletRecord {
  return {
    canonicalId: row.canonical_id,
    identityTier: row.identity_tier,
    numericUid: row.numeric_uid ?? undefined,
    secUid: row.sec_uid ?? undefined,
    nickname: row.nickname,
    avatarUrl: row.avatar_url ?? undefined,
    balance: row.balance,
    peakBalance: row.peak_balance,
    lifetimeTradingPnl: row.lifetime_trading_pnl,
    totalBailoutReceived: row.total_bailout_received,
    claimedFollowAt: row.claimed_follow_at ?? undefined,
    claimedFansclubAt: row.claimed_fansclub_at ?? undefined,
    fansClubLevel: row.fansclub_level,
    lastShareDay: row.last_share_day ?? undefined,
    dailyBailoutDate: row.daily_bailout_date ?? undefined,
    dailyBailoutCount: row.daily_bailout_count,
    seasonId: row.season_id,
    careerExp: row.career_exp,
    totalRounds: row.total_rounds,
    bestRoundRoi: row.best_round_roi,
    championships: row.championships,
    top3Count: row.top3_count,
    liquidationCount: row.liquidation_count,
    winStreak: row.win_streak,
    badges: parseBadges(row.badges_json),
    firstSeenAt: row.first_seen_at,
    lastActiveAt: row.last_active_at,
    updatedAt: row.updated_at,
  };
}

function isNonPersistableCanonicalId(id: string): boolean {
  return (
    !id ||
    id.startsWith('bot:') ||
    id.startsWith('sim_bot_') ||
    id.startsWith('host:') ||
    id.startsWith('anon:')
  );
}

/**
 * High-concurrency SQLite WAL repository for permanent real-viewer score wallets, cross-bridge
 * identity alias merging (`viewer_wallets` + `identity_aliases` + `wallet_ledger`), batched WAL
 * flushes, physical bot exclusion, and career/wealth leaderboards.
 */
export class CareerRepository {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly isMemoryDb: boolean;
  private closed = false;
  private inTransaction = false;
  private mutationVersion = 0;

  /** Bounded hot LRU cache of real viewer wallets (max 20,000 entries) */
  private readonly walletCache = new Map<string, WalletRecord>();
  /** Bounded LRU cache for `alias_key -> canonical_id` (max 40,000 entries) */
  private readonly aliasCache = new Map<string, string>();
  /** Dirty wallet canonical IDs awaiting batched 5s WAL flush */
  private readonly dirtyWalletIds = new Set<string>();
  /** Queued idempotent ledger entries awaiting batched WAL flush */
  private pendingLedgers: PendingLedgerEntry[] = [];
  /** Queued identity aliases awaiting batched WAL flush */
  private pendingAliases: PendingAliasEntry[] = [];

  constructor(dbPath = path.resolve(process.cwd(), 'data/livestock.db')) {
    this.dbPath = dbPath;
    this.isMemoryDb = dbPath === ':memory:';
    if (!this.isMemoryDb) {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA cache_size = -16000;');
    this.db.exec('PRAGMA temp_store = MEMORY;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA wal_autocheckpoint = 1000;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS viewer_wallets (
        canonical_id           TEXT PRIMARY KEY,
        identity_tier          TEXT NOT NULL CHECK (identity_tier IN ('UID', 'SEC_UID', 'WEAK_NICK')),
        numeric_uid            TEXT,
        sec_uid                TEXT,
        nickname               TEXT NOT NULL,
        avatar_url             TEXT,
        balance                REAL    NOT NULL DEFAULT 1000 CHECK (balance >= 0),
        peak_balance           REAL    NOT NULL DEFAULT 1000,
        lifetime_trading_pnl   REAL    NOT NULL DEFAULT 0,
        total_bailout_received REAL    NOT NULL DEFAULT 0,
        claimed_follow_at      INTEGER,
        claimed_fansclub_at    INTEGER,
        fansclub_level         INTEGER NOT NULL DEFAULT 0,
        last_share_day         TEXT,
        daily_bailout_date     TEXT,
        daily_bailout_count    INTEGER NOT NULL DEFAULT 0,
        season_id              INTEGER NOT NULL DEFAULT 1,
        career_exp             INTEGER NOT NULL DEFAULT 0,
        total_rounds           INTEGER NOT NULL DEFAULT 0,
        best_round_roi         REAL    NOT NULL DEFAULT 0,
        championships          INTEGER NOT NULL DEFAULT 0,
        top3_count             INTEGER NOT NULL DEFAULT 0,
        liquidation_count      INTEGER NOT NULL DEFAULT 0,
        win_streak             INTEGER NOT NULL DEFAULT 0,
        badges_json            TEXT    NOT NULL DEFAULT '[]',
        first_seen_at          INTEGER NOT NULL,
        last_active_at         INTEGER NOT NULL,
        updated_at             INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_wallets_wealth_rank
        ON viewer_wallets (balance DESC, lifetime_trading_pnl DESC)
        WHERE identity_tier != 'WEAK_NICK';

      CREATE INDEX IF NOT EXISTS idx_wallets_career_rank
        ON viewer_wallets (career_exp DESC, lifetime_trading_pnl DESC, championships DESC)
        WHERE identity_tier != 'WEAK_NICK';

      CREATE UNIQUE INDEX IF NOT EXISTS idx_wallets_numeric_uid
        ON viewer_wallets (numeric_uid)
        WHERE numeric_uid IS NOT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_wallets_sec_uid
        ON viewer_wallets (sec_uid)
        WHERE sec_uid IS NOT NULL;

      CREATE TABLE IF NOT EXISTS identity_aliases (
        alias_key    TEXT PRIMARY KEY,
        canonical_id TEXT NOT NULL REFERENCES viewer_wallets(canonical_id) ON DELETE CASCADE,
        source       TEXT NOT NULL,
        created_at   INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_aliases_canonical
        ON identity_aliases (canonical_id);

      CREATE TABLE IF NOT EXISTS round_history (
        round_id        INTEGER PRIMARY KEY AUTOINCREMENT,
        stock_code      TEXT NOT NULL,
        stock_name      TEXT NOT NULL,
        open_price      REAL NOT NULL,
        close_price     REAL NOT NULL,
        change_pct      REAL NOT NULL,
        total_volume    REAL NOT NULL,
        total_trades    INTEGER NOT NULL,
        winner_user_id  TEXT,
        winner_nickname TEXT,
        winner_roi      REAL,
        finished_at     INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS wallet_ledger (
        ledger_id       INTEGER PRIMARY KEY AUTOINCREMENT,
        idempotency_key TEXT UNIQUE,
        canonical_id    TEXT    NOT NULL REFERENCES viewer_wallets(canonical_id) ON DELETE CASCADE,
        round_id        INTEGER,
        event_type      TEXT    NOT NULL CHECK (event_type IN (
                          'INITIAL_GRANT',
                          'ROUND_SETTLEMENT',
                          'FOLLOW_BONUS',
                          'FANSCLUB_BONUS',
                          'BAILOUT_REVIVE',
                          'DAILY_RESCUE',
                          'SEASON_RESET',
                          'ADMIN_ADJUST'
                        )),
        delta           REAL    NOT NULL,
        balance_after   REAL    NOT NULL CHECK (balance_after >= 0),
        meta_json       TEXT,
        created_at      INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ledger_user_time
        ON wallet_ledger (canonical_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS viewer_round_results (
        round_id             INTEGER NOT NULL REFERENCES round_history(round_id) ON DELETE CASCADE,
        canonical_id         TEXT    NOT NULL REFERENCES viewer_wallets(canonical_id) ON DELETE CASCADE,
        nickname             TEXT    NOT NULL,
        table_buy_in         REAL    NOT NULL,
        gift_bonus_capital   REAL    NOT NULL DEFAULT 0,
        round_trading_pnl    REAL    NOT NULL,
        round_roi            REAL    NOT NULL,
        rank                 INTEGER NOT NULL,
        liquidations         INTEGER NOT NULL DEFAULT 0,
        revives              INTEGER NOT NULL DEFAULT 0,
        used_ten_x           INTEGER NOT NULL DEFAULT 0,
        is_market_maker      INTEGER NOT NULL DEFAULT 0,
        wallet_balance_after REAL    NOT NULL,
        settled_at           INTEGER NOT NULL,
        PRIMARY KEY (round_id, canonical_id)
      );

      CREATE INDEX IF NOT EXISTS idx_round_results_user
        ON viewer_round_results (canonical_id, settled_at DESC);
    `);

    this.migrateLegacyCareerProfilesIfPresent();
  }

  /**
   * One-time safe migration from legacy V1 `career_profiles` table into `viewer_wallets`,
   * stripping all AI simulator bots (`is_bot = 1` / `sim_bot_*`).
   */
  private migrateLegacyCareerProfilesIfPresent(): void {
    const hasLegacy = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'career_profiles'")
      .get() as { name?: string } | undefined;
    if (!hasLegacy?.name) return;

    const existingWallets = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM viewer_wallets')
      .get() as { cnt: number };
    if (existingWallets.cnt > 0) return;

    const cols = this.db.prepare('PRAGMA table_info(career_profiles)').all() as Array<{
      name: string;
    }>;
    const hasIsBot = cols.some((c) => c.name === 'is_bot');

    const rows = this.db
      .prepare(
        hasIsBot
          ? "SELECT * FROM career_profiles WHERE COALESCE(is_bot, 0) = 0 AND user_id NOT LIKE 'sim_bot_%'"
          : "SELECT * FROM career_profiles WHERE user_id NOT LIKE 'sim_bot_%'"
      )
      .all() as unknown as LegacyCareerRow[];

    if (rows.length === 0) return;

    const insertStmt = this.db.prepare(`
      INSERT OR IGNORE INTO viewer_wallets (
        canonical_id, identity_tier, numeric_uid, sec_uid, nickname, avatar_url,
        balance, peak_balance, lifetime_trading_pnl, total_bailout_received,
        career_exp, total_rounds, best_round_roi, championships, top3_count,
        liquidation_count, win_streak, badges_json, first_seen_at, last_active_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of rows) {
        const isNum = NUMERIC_UID_RE.test(r.user_id);
        const canonicalId = isNum
          ? `uid:${r.user_id}`
          : r.user_id.startsWith('uid:') || r.user_id.startsWith('sec:')
            ? r.user_id
            : `sec:${r.user_id}`;
        const tier: 'UID' | 'SEC_UID' = canonicalId.startsWith('uid:') ? 'UID' : 'SEC_UID';
        const numericUid = tier === 'UID' ? canonicalId.slice(4) : null;
        const secUid = tier === 'SEC_UID' ? canonicalId.slice(4) : null;
        const ts = r.updated_at || Date.now();

        insertStmt.run(
          canonicalId,
          tier,
          numericUid,
          secUid,
          r.nickname,
          r.avatar_url ?? null,
          ECONOMY.INITIAL_SCORE,
          ECONOMY.INITIAL_SCORE,
          r.total_profit,
          r.career_exp,
          r.total_rounds,
          r.best_round_roi,
          r.championships,
          r.top3_count,
          r.liquidation_count,
          r.win_streak,
          r.badges_json,
          ts,
          ts,
          ts
        );
      }
      this.db.exec('COMMIT');
    } catch {
      this.db.exec('ROLLBACK');
    }
  }

  /**
   * Resolves a viewer's canonical identity using live alias lookups (`identity_aliases` + `viewer_wallets`).
   */
  resolveIdentity(
    user: LiveUser,
    source: LiveEventSource,
    msgId?: string,
    roomId?: string
  ): ResolvedIdentity {
    return resolveCanonicalIdentity(user, source, msgId, roomId, (aliasKey) =>
      this.lookupAliasCanonicalId(aliasKey)
    );
  }

  /**
   * Read-only wallet lookup for Lazy Materialization (0 SQLite writes on pure `ENTER`!).
   * Checks LRU hot cache first, then read-only indexed SELECTs across `canonical_id`,
   * `numeric_uid`, `sec_uid`, and `identity_aliases`.
   */
  peekWallet(identity: ResolvedIdentity): WalletRecord | null {
    if (!identity.persistable || identity.isBot || isNonPersistableCanonicalId(identity.canonicalId)) {
      return null;
    }

    const cached = this.getCachedWallet(identity.canonicalId);
    if (cached) return { ...cached, badges: [...cached.badges] };

    // 1. Direct primary key lookup
    let row = this.db
      .prepare('SELECT * FROM viewer_wallets WHERE canonical_id = ?')
      .get(identity.canonicalId) as unknown as RawWalletRow | undefined;

    // 2. Cross-bridge lookup by numeric_uid
    if (!row && identity.numericUid) {
      row = this.db
        .prepare('SELECT * FROM viewer_wallets WHERE numeric_uid = ?')
        .get(identity.numericUid) as unknown as RawWalletRow | undefined;
    }

    // 3. Cross-bridge lookup by sec_uid
    if (!row && identity.secUid) {
      row = this.db
        .prepare('SELECT * FROM viewer_wallets WHERE sec_uid = ?')
        .get(identity.secUid) as unknown as RawWalletRow | undefined;
    }

    // 4. Alias table fallback
    if (!row) {
      const aliasTarget =
        (identity.secUid ? this.lookupAliasCanonicalId(`sec:${identity.secUid}`) : undefined) ??
        (identity.numericUid ? this.lookupAliasCanonicalId(`uid:${identity.numericUid}`) : undefined);
      if (aliasTarget) {
        row = this.db
          .prepare('SELECT * FROM viewer_wallets WHERE canonical_id = ?')
          .get(aliasTarget) as unknown as RawWalletRow | undefined;
      }
    }

    if (!row) return null;

    const record = mapWalletRow(row);
    this.putCachedWallet(record);
    return { ...record, badges: [...record.badges] };
  }

  /**
   * Returns true if `canonicalId` itself already exists in RAM cache or `viewer_wallets`
   * (without falling back across `numeric_uid` / `sec_uid` / `identity_aliases`).
   */
  hasExactWallet(canonicalId: string): boolean {
    if (!canonicalId || isNonPersistableCanonicalId(canonicalId)) return false;
    if (this.walletCache.has(canonicalId)) return true;
    const row = this.db
      .prepare('SELECT 1 AS ok FROM viewer_wallets WHERE canonical_id = ?')
      .get(canonicalId) as { ok?: number } | undefined;
    return row?.ok === 1;
  }

  /**
   * Returns true if a separate pre-existing wallet row (with a different `canonical_id`) exists in
   * RAM cache or SQLite matching `identity.numericUid` or `identity.secUid`, indicating a pending
   * cross-bridge dual-row merge.
   */
  hasConflictingWalletRow(identity: ResolvedIdentity): boolean {
    if (!identity.persistable || identity.isBot || isNonPersistableCanonicalId(identity.canonicalId)) {
      return false;
    }
    if (!identity.numericUid && !identity.secUid) {
      return false;
    }

    for (const [cid, w] of this.walletCache.entries()) {
      if (cid === identity.canonicalId) continue;
      if (identity.numericUid && w.numericUid === identity.numericUid) return true;
      if (identity.secUid && w.secUid === identity.secUid) return true;
    }

    if (identity.numericUid) {
      const conflict = this.db
        .prepare('SELECT canonical_id FROM viewer_wallets WHERE numeric_uid = ? AND canonical_id != ?')
        .get(identity.numericUid, identity.canonicalId) as { canonical_id?: string } | undefined;
      if (conflict?.canonical_id) return true;
    }

    if (identity.secUid) {
      const conflict = this.db
        .prepare('SELECT canonical_id FROM viewer_wallets WHERE sec_uid = ? AND canonical_id != ?')
        .get(identity.secUid, identity.canonicalId) as { canonical_id?: string } | undefined;
      if (conflict?.canonical_id) return true;
    }

    return false;
  }

  /**
   * Stages a wallet mutation, optional ledger entry, and optional cross-bridge alias bindings in RAM
   * for the next batched 5s WAL flush (or synchronous round settlement). Physically ignores bots.
   */
  stageWalletMutation(
    wallet: WalletRecord,
    ledger?: PendingLedgerEntry,
    aliases?: readonly { aliasKey: string; source: string }[]
  ): void {
    if (isNonPersistableCanonicalId(wallet.canonicalId)) return;

    const safeBalance = Math.max(0, round2(wallet.balance));
    const safeNow = safeFiniteInt(wallet.updatedAt, Date.now());
    const normalized: WalletRecord = {
      ...wallet,
      nickname: typeof wallet.nickname === 'string' && wallet.nickname ? wallet.nickname : '抖音观众',
      balance: safeBalance,
      peakBalance: Math.max(round2(wallet.peakBalance), safeBalance),
      lifetimeTradingPnl: round2(wallet.lifetimeTradingPnl),
      totalBailoutReceived: round2(wallet.totalBailoutReceived),
      fansClubLevel: Math.max(0, safeFiniteInt(wallet.fansClubLevel, 0)),
      dailyBailoutCount: Math.max(0, safeFiniteInt(wallet.dailyBailoutCount, 0)),
      seasonId: Math.max(1, safeFiniteInt(wallet.seasonId, 1)),
      careerExp: Math.max(0, safeFiniteInt(wallet.careerExp, 0)),
      totalRounds: Math.max(0, safeFiniteInt(wallet.totalRounds, 0)),
      bestRoundRoi: safeFiniteNum(wallet.bestRoundRoi, 0),
      championships: Math.max(0, safeFiniteInt(wallet.championships, 0)),
      top3Count: Math.max(0, safeFiniteInt(wallet.top3Count, 0)),
      liquidationCount: Math.max(0, safeFiniteInt(wallet.liquidationCount, 0)),
      winStreak: Math.max(0, safeFiniteInt(wallet.winStreak, 0)),
      badges: Array.isArray(wallet.badges) ? [...wallet.badges] : [],
      firstSeenAt: safeFiniteInt(wallet.firstSeenAt, safeNow),
      lastActiveAt: safeFiniteInt(wallet.lastActiveAt, safeNow),
      updatedAt: safeNow,
    };

    this.putCachedWallet(normalized);
    this.dirtyWalletIds.add(normalized.canonicalId);
    this.mutationVersion += 1;

    if (normalized.numericUid) {
      this.putCachedAlias(`uid:${normalized.numericUid}`, normalized.canonicalId);
    }
    if (normalized.secUid) {
      this.putCachedAlias(`sec:${normalized.secUid}`, normalized.canonicalId);
    }

    if (aliases) {
      for (const a of aliases) {
        if (!a.aliasKey || a.aliasKey === normalized.canonicalId) continue;
        this.putCachedAlias(a.aliasKey, normalized.canonicalId);
        this.pendingAliases.push({
          aliasKey: a.aliasKey,
          canonicalId: normalized.canonicalId,
          source: a.source,
          createdAt: normalized.updatedAt,
        });
      }
    }

    if (ledger) {
      this.pendingLedgers.push(ledger);
    }
  }

  /**
   * Flushes all dirty wallets, pending identity aliases, and pending ledger rows in a single
   * atomic SQLite WAL transaction (`BEGIN IMMEDIATE ... COMMIT`). O(1) no-op when clean.
   * Per-row savepoints guarantee one bad row can never permanently poison `dirtyWalletIds`.
   */
  flushDirtyWallets(): number {
    if (
      this.closed ||
      (this.dirtyWalletIds.size === 0 &&
        this.pendingAliases.length === 0 &&
        this.pendingLedgers.length === 0)
    ) {
      return 0;
    }

    const idsToFlush = Array.from(this.dirtyWalletIds);
    const aliasesToFlush = this.pendingAliases.splice(0);
    const ledgersToFlush = this.pendingLedgers.splice(0);

    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const flushed = this.writeBatchInsideTx(idsToFlush, aliasesToFlush, ledgersToFlush);
      this.db.exec('COMMIT');
      for (const id of idsToFlush) {
        this.dirtyWalletIds.delete(id);
      }
      this.mutationVersion += 1;
      return flushed;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      // Re-queue failed entries only on transaction-level failure (e.g. SQLITE_BUSY)
      this.pendingAliases.unshift(...aliasesToFlush);
      this.pendingLedgers.unshift(...ledgersToFlush);
      throw err;
    } finally {
      this.inTransaction = false;
    }
  }

  /**
   * Compatible helper for direct profile creation/fetch (never persists AI bots to SQLite!).
   */
  getOrCreateProfile(
    userId: string,
    nickname: string,
    avatarUrl?: string,
    now = Date.now(),
    isBot = false
  ): CareerProfile {
    if (isBot || isNonPersistableCanonicalId(userId)) {
      return {
        userId,
        nickname,
        avatarUrl,
        isBot: true,
        totalScore: ECONOMY.INITIAL_SCORE,
        careerExp: 0,
        totalRounds: 0,
        totalProfit: 0,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 0,
        winStreak: 0,
        badges: [],
        updatedAt: now,
      };
    }

    const identity = this.resolveIdentity(
      {
        userId,
        numericUid: NUMERIC_UID_RE.test(userId) ? userId : undefined,
        secUid: !NUMERIC_UID_RE.test(userId) ? userId : undefined,
        nickname,
        avatarUrl,
        isBot: false,
      },
      'webhook'
    );

    const existing = this.peekWallet(identity);
    if (existing) {
      if (existing.nickname !== nickname || (avatarUrl && existing.avatarUrl !== avatarUrl)) {
        existing.nickname = nickname;
        if (avatarUrl) existing.avatarUrl = avatarUrl;
        existing.lastActiveAt = now;
        existing.updatedAt = now;
        this.stageWalletMutation(existing);
        this.flushDirtyWallets();
      }
      return this.walletToProfile(existing);
    }

    const fresh: WalletRecord = {
      canonicalId: identity.canonicalId,
      identityTier: identity.tier === 'UID' || identity.tier === 'SEC_UID' ? identity.tier : 'WEAK_NICK',
      numericUid: identity.numericUid,
      secUid: identity.secUid,
      nickname,
      avatarUrl,
      balance: ECONOMY.INITIAL_SCORE,
      peakBalance: ECONOMY.INITIAL_SCORE,
      lifetimeTradingPnl: 0,
      totalBailoutReceived: 0,
      fansClubLevel: 0,
      dailyBailoutCount: 0,
      seasonId: 1,
      careerExp: 0,
      totalRounds: 0,
      bestRoundRoi: 0,
      championships: 0,
      top3Count: 0,
      liquidationCount: 0,
      winStreak: 0,
      badges: [],
      firstSeenAt: now,
      lastActiveAt: now,
      updatedAt: now,
    };

    this.stageWalletMutation(fresh, {
      idempotencyKey: `init:${fresh.canonicalId}`,
      canonicalId: fresh.canonicalId,
      eventType: 'INITIAL_GRANT',
      delta: ECONOMY.INITIAL_SCORE,
      balanceAfter: ECONOMY.INITIAL_SCORE,
      createdAt: now,
    });
    this.flushDirtyWallets();
    return this.walletToProfile(fresh);
  }

  /**
   * Atomically persists round history + all materialized real viewers' settled wallets,
   * ledger rows, and round results in a single SQLite transaction (RPO = 0).
   * Physically excludes all AI bots and unmaterialized pure-ENTER spectators!
   */
  recordRoundSettlement(
    round: RoundSettlementRecordInput,
    participants: readonly ParticipantSettlementInput[]
  ): number {
    const insertRound = this.db.prepare(`
      INSERT INTO round_history (
        stock_code, stock_name, open_price, close_price, change_pct,
        total_volume, total_trades, winner_user_id, winner_nickname, winner_roi, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertResult = this.db.prepare(`
      INSERT OR REPLACE INTO viewer_round_results (
        round_id, canonical_id, nickname, table_buy_in, gift_bonus_capital,
        round_trading_pnl, round_roi, rank, liquidations, revives,
        used_ten_x, is_market_maker, wallet_balance_after, settled_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertLedger = this.prepareInsertLedger();
    const upsertWallet = this.prepareUpsertWallet();

    const idsToFlush = Array.from(this.dirtyWalletIds);
    const aliasesToFlush = this.pendingAliases.splice(0);
    const ledgersToFlush = this.pendingLedgers.splice(0);

    let insertedRoundId = 0;
    const updatedWallets: WalletRecord[] = [];
    const mergedRedirects = new Map<string, string>();

    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      // 1. Flush any pending mid-round wallet updates (follow/fansclub/bailout) first
      if (idsToFlush.length > 0 || aliasesToFlush.length > 0 || ledgersToFlush.length > 0) {
        this.writeBatchInsideTx(idsToFlush, aliasesToFlush, ledgersToFlush, mergedRedirects);
      }

      // 2. Insert round summary row
      const res = insertRound.run(
        round.stockCode,
        round.stockName,
        round.openPrice,
        round.closePrice,
        round.changePct,
        round.totalVolume,
        round.totalTrades,
        round.winnerUserId ?? null,
        round.winnerNickname ?? null,
        round.winnerRoi ?? null,
        round.finishedAt
      );
      insertedRoundId = Number(res.lastInsertRowid);

      // 3. Persist ONLY materialized real human viewers (bots & pure ENTER spectators physically excluded!)
      const settledCanonicalIds = new Set<string>();
      for (const p of participants) {
        if (p.isBot || p.isMaterialized === false) continue;

        let canonicalId = p.userId;
        let tier: 'UID' | 'SEC_UID' | 'WEAK_NICK';
        let numericUid = p.numericUid;
        let secUid = p.secUid;

        if (isNonPersistableCanonicalId(canonicalId)) {
          continue;
        }

        if (canonicalId.startsWith('uid:')) {
          tier = 'UID';
          numericUid = numericUid ?? canonicalId.slice(4);
        } else if (canonicalId.startsWith('sec:')) {
          tier = 'SEC_UID';
          secUid = secUid ?? canonicalId.slice(4);
        } else if (canonicalId.startsWith('nick:')) {
          tier = 'WEAK_NICK';
        } else if (NUMERIC_UID_RE.test(canonicalId)) {
          numericUid = canonicalId;
          canonicalId = `uid:${canonicalId}`;
          tier = 'UID';
        } else {
          secUid = secUid ?? canonicalId;
          canonicalId = `sec:${canonicalId}`;
          tier = 'SEC_UID';
        }

        // Honor any dual-row merge performed during the pre-settlement dirty flush
        canonicalId = mergedRedirects.get(canonicalId) ?? canonicalId;
        if (canonicalId.startsWith('uid:')) {
          tier = 'UID';
          numericUid = numericUid ?? canonicalId.slice(4);
        }
        if (settledCanonicalIds.has(canonicalId)) {
          continue;
        }
        settledCanonicalIds.add(canonicalId);

        const existing = this.peekWallet({
          canonicalId,
          tier,
          numericUid,
          secUid,
          isBot: false,
          persistable: true,
          eligibleForLifetimeBonus: tier !== 'WEAK_NICK',
        });

        const prevBalance = existing?.balance ?? ECONOMY.INITIAL_SCORE;
        const prevExp = existing?.careerExp ?? 0;
        const prevRounds = existing?.totalRounds ?? 0;
        const prevProfit = existing?.lifetimeTradingPnl ?? 0;
        const prevBestRoi = existing ? existing.bestRoundRoi : -Infinity;
        const prevChamps = existing?.championships ?? 0;
        const prevTop3 = existing?.top3Count ?? 0;
        const prevLiqs = existing?.liquidationCount ?? 0;
        const prevStreak = existing?.winStreak ?? 0;
        const badges = new Set<string>(existing?.badges ?? []);

        const traded = p.tradedThisRound ?? (p.roundPnl !== 0 || p.liquidations > 0);
        const eligibleForPodium = traded && p.roundPnl > 0;
        const isWin = eligibleForPodium;
        const nextStreak = isWin ? prevStreak + 1 : 0;
        const nextLiqs = prevLiqs + p.liquidations;

        let expGain = traded ? 35 : 10;
        if (traded && p.roundRoi > 0) {
          expGain += Math.min(400, Math.round(p.roundRoi * 300));
        }
        if (eligibleForPodium) {
          if (p.rank === 1) expGain += 250;
          else if (p.rank === 2) expGain += 150;
          else if (p.rank === 3) expGain += 100;
        }
        if (nextStreak > 1) {
          expGain += Math.min(120, nextStreak * 15);
        }

        if (eligibleForPodium && p.rank === 1) badges.add(ACHIEVEMENT_BADGES.CHAMPION.id);
        if (nextStreak >= 3) badges.add(ACHIEVEMENT_BADGES.WIN_STREAK_3.id);
        if (p.usedTenX) badges.add(ACHIEVEMENT_BADGES.LEVERAGE_MANIAC.id);
        if (nextLiqs >= 3) badges.add(ACHIEVEMENT_BADGES.ROOFTOP_VIP.id);
        if (p.isMarketMaker) badges.add(ACHIEVEMENT_BADGES.WHALE_MAKER.id);
        if (p.hitFloorToCeiling) badges.add(ACHIEVEMENT_BADGES.FLOOR_TO_CEILING.id);
        if (p.hitCeilingToFloor) badges.add(ACHIEVEMENT_BADGES.CEILING_TO_FLOOR.id);

        const nextBestRoi =
          !traded
            ? existing?.bestRoundRoi ?? 0
            : prevRounds === 0
              ? p.roundRoi
              : Math.max(prevBestRoi, p.roundRoi);
        const nextBalance =
          p.walletBalanceAfter !== undefined
            ? Math.max(0, round2(p.walletBalanceAfter))
            : Math.max(0, round2(prevBalance + p.roundPnl));
        const settlementDelta = round2(nextBalance - prevBalance);

        const nextWallet: WalletRecord = {
          canonicalId,
          identityTier:
            existing?.identityTier === 'UID' || tier === 'UID' || numericUid
              ? 'UID'
              : (existing?.identityTier ?? tier),
          numericUid: existing?.numericUid ?? numericUid,
          secUid: existing?.secUid ?? secUid,
          nickname: p.nickname,
          avatarUrl: p.avatarUrl ?? existing?.avatarUrl,
          balance: nextBalance,
          peakBalance: Math.max(existing?.peakBalance ?? ECONOMY.INITIAL_SCORE, nextBalance),
          lifetimeTradingPnl: round2(prevProfit + p.roundPnl),
          totalBailoutReceived: existing?.totalBailoutReceived ?? 0,
          claimedFollowAt: existing?.claimedFollowAt,
          claimedFansclubAt: existing?.claimedFansclubAt,
          fansClubLevel: existing?.fansClubLevel ?? 0,
          lastShareDay: existing?.lastShareDay,
          dailyBailoutDate: existing?.dailyBailoutDate,
          dailyBailoutCount: existing?.dailyBailoutCount ?? 0,
          seasonId: existing?.seasonId ?? 1,
          careerExp: prevExp + expGain,
          totalRounds: prevRounds + 1,
          bestRoundRoi: Math.round(nextBestRoi * 10000) / 10000,
          championships: prevChamps + (eligibleForPodium && p.rank === 1 ? 1 : 0),
          top3Count: prevTop3 + (eligibleForPodium && p.rank <= 3 ? 1 : 0),
          liquidationCount: nextLiqs,
          winStreak: nextStreak,
          badges: Array.from(badges),
          firstSeenAt: existing?.firstSeenAt ?? round.finishedAt,
          lastActiveAt: round.finishedAt,
          updatedAt: round.finishedAt,
        };

        this.db.exec('SAVEPOINT sp_settle_p');
        try {
          const mergedWallet = this.upsertWalletWithMerge(
            upsertWallet,
            nextWallet,
            mergedRedirects
          );
          const settledCanonicalId = mergedWallet.canonicalId;
          updatedWallets.push(mergedWallet);

          insertLedger.run(
            `settle:${insertedRoundId}:${settledCanonicalId}`,
            settledCanonicalId,
            insertedRoundId,
            'ROUND_SETTLEMENT',
            settlementDelta,
            mergedWallet.balance,
            JSON.stringify({
              tableBuyIn: p.tableBuyIn ?? ECONOMY.TABLE_BUY_IN_CAP,
              bonus: p.giftBonusCapital ?? 0,
              pnl: p.roundPnl,
              roi: p.roundRoi,
              rank: p.rank,
            }),
            round.finishedAt
          );

          insertResult.run(
            insertedRoundId,
            settledCanonicalId,
            p.nickname,
            p.tableBuyIn ?? ECONOMY.TABLE_BUY_IN_CAP,
            p.giftBonusCapital ?? 0,
            p.roundPnl,
            p.roundRoi,
            p.rank,
            p.liquidations,
            p.revives ?? 0,
            p.usedTenX ? 1 : 0,
            p.isMarketMaker ? 1 : 0,
            mergedWallet.balance,
            round.finishedAt
          );
          this.db.exec('RELEASE SAVEPOINT sp_settle_p');
        } catch (err) {
          try {
            this.db.exec('ROLLBACK TO SAVEPOINT sp_settle_p');
            this.db.exec('RELEASE SAVEPOINT sp_settle_p');
          } catch {
            // ignore
          }
          console.error('[CareerRepository] Isolated settlement error for', canonicalId, err);
        }
      }

      this.db.exec('COMMIT');

      for (const id of idsToFlush) {
        this.dirtyWalletIds.delete(id);
      }
      this.mutationVersion += 1;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      this.pendingAliases.unshift(...aliasesToFlush);
      this.pendingLedgers.unshift(...ledgersToFlush);
      throw err;
    } finally {
      this.inTransaction = false;
    }

    for (const w of updatedWallets) {
      this.putCachedWallet(w);
    }

    return insertedRoundId;
  }

  getCareerLeaderboard(limit = 20): CareerLeaderboardEntry[] {
    if (this.dirtyWalletIds.size > 0) {
      this.flushDirtyWallets();
    }
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 20;
    const rows = this.db
      .prepare(
        `SELECT * FROM viewer_wallets
         WHERE identity_tier != 'WEAK_NICK'
         ORDER BY career_exp DESC, lifetime_trading_pnl DESC, championships DESC
         LIMIT ?`
      )
      .all(safeLimit) as unknown as RawWalletRow[];

    return rows.map((row, index) => {
      const tier = getRankTierForExp(row.career_exp);
      return {
        rank: index + 1,
        userId: row.canonical_id,
        nickname: row.nickname,
        avatarUrl: row.avatar_url ?? undefined,
        totalScore: Math.round(row.balance),
        careerExp: row.career_exp,
        rankTierId: tier.id,
        rankTierName: tier.name,
        rankIcon: tier.icon,
        totalRounds: row.total_rounds,
        totalProfit: row.lifetime_trading_pnl,
        bestRoundRoi: row.best_round_roi,
        championships: row.championships,
        top3Count: row.top3_count,
        liquidationCount: row.liquidation_count,
        winStreak: row.win_streak,
        badges: parseBadges(row.badges_json),
        isBot: false,
      };
    });
  }

  getWealthLeaderboard(limit = 20): WealthLeaderboardEntry[] {
    if (this.dirtyWalletIds.size > 0) {
      this.flushDirtyWallets();
    }
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 20;
    const rows = this.db
      .prepare(
        `SELECT * FROM viewer_wallets
         WHERE identity_tier != 'WEAK_NICK'
         ORDER BY balance DESC, lifetime_trading_pnl DESC
         LIMIT ?`
      )
      .all(safeLimit) as unknown as RawWalletRow[];

    return rows.map((row, index) => {
      const tier = getRankTierForExp(row.career_exp);
      return {
        rank: index + 1,
        userId: row.canonical_id,
        nickname: row.nickname,
        avatarUrl: row.avatar_url ?? undefined,
        totalScore: Math.round(row.balance),
        lifetimeTradingPnl: row.lifetime_trading_pnl,
        rankIcon: tier.icon,
        rankTierName: tier.name,
        fansClubLevel: row.fansclub_level || undefined,
        championships: row.championships,
      };
    });
  }

  getRecentRounds(limit = 15): RoundHistoryRow[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 15;
    const rows = this.db
      .prepare('SELECT * FROM round_history ORDER BY round_id DESC LIMIT ?')
      .all(safeLimit) as unknown as RawRoundRow[];

    return rows.map((r) => ({
      roundId: r.round_id,
      stockCode: r.stock_code,
      stockName: r.stock_name,
      openPrice: r.open_price,
      closePrice: r.close_price,
      changePct: r.change_pct,
      totalVolume: r.total_volume,
      totalTrades: r.total_trades,
      winnerUserId: r.winner_user_id ?? undefined,
      winnerNickname: r.winner_nickname ?? undefined,
      winnerRoi: r.winner_roi ?? undefined,
      finishedAt: r.finished_at,
    }));
  }

  /**
   * Returns the highest persisted roundId across `round_history` and `wallet_ledger`
   * so mid-stream restarts NEVER collide on SQLite `UNIQUE(idempotency_key)` keys.
   */
  getLastRoundId(): number {
    const historyRow = this.db
      .prepare('SELECT COALESCE(MAX(round_id), 0) AS max_id FROM round_history')
      .get() as { max_id?: number } | undefined;
    const ledgerRow = this.db
      .prepare(
        'SELECT COALESCE(MAX(round_id), 0) AS max_id FROM wallet_ledger WHERE round_id IS NOT NULL'
      )
      .get() as { max_id?: number } | undefined;
    const maxHistory = Number.isFinite(historyRow?.max_id) ? Number(historyRow!.max_id) : 0;
    const maxLedger = Number.isFinite(ledgerRow?.max_id) ? Number(ledgerRow!.max_id) : 0;
    return Math.max(0, Math.floor(Math.max(maxHistory, maxLedger)));
  }

  getWalletCount(): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM viewer_wallets
         WHERE canonical_id NOT LIKE 'bot:%'
           AND canonical_id NOT LIKE 'sim_bot_%'`
      )
      .get() as {
      cnt: number;
    };
    return row.cnt;
  }

  /**
   * Lists persisted real-viewer wallets (physically excluding bots), flushing any dirty
   * in-memory wallet updates first so live edits always reflect up-to-date balances.
   */
  listWallets(options?: { query?: string; limit?: number }): WalletRecord[] {
    this.flushDirtyWallets();

    const rawLimit = options?.limit;
    const safeLimit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(200, Math.floor(rawLimit)))
        : 100;

    const trimmedQuery = typeof options?.query === 'string' ? options.query.trim() : '';
    if (!trimmedQuery) {
      const rows = this.db
        .prepare(
          `SELECT * FROM viewer_wallets
           WHERE canonical_id NOT LIKE 'bot:%'
             AND canonical_id NOT LIKE 'sim_bot_%'
           ORDER BY balance DESC, updated_at DESC
           LIMIT ?`
        )
        .all(safeLimit) as unknown as RawWalletRow[];
      return rows.map((row) => mapWalletRow(row));
    }

    const qLower = trimmedQuery.toLowerCase();
    const stripped = trimmedQuery.replace(/^(?:#|id:)/i, '').trim();
    const strippedLower = stripped.toLowerCase();
    const canMatchShortTag =
      strippedLower.length > 0 && strippedLower.length <= 4 && /^[a-z0-9]+$/.test(strippedLower);

    if (canMatchShortTag) {
      const stmt = this.db.prepare(
        `SELECT * FROM viewer_wallets
         WHERE canonical_id NOT LIKE 'bot:%'
           AND canonical_id NOT LIKE 'sim_bot_%'
         ORDER BY balance DESC, updated_at DESC`
      );
      const matched: WalletRecord[] = [];
      for (const raw of stmt.iterate() as IterableIterator<unknown>) {
        const row = raw as RawWalletRow;
        const shortTag = formatShortViewerId(row.canonical_id).toLowerCase();
        if (
          row.nickname.toLowerCase().includes(qLower) ||
          row.canonical_id.toLowerCase().includes(qLower) ||
          (row.numeric_uid !== null && row.numeric_uid.toLowerCase().includes(qLower)) ||
          (row.sec_uid !== null && row.sec_uid.toLowerCase().includes(qLower)) ||
          shortTag.includes(strippedLower) ||
          (strippedLower !== qLower &&
            (row.canonical_id.toLowerCase().includes(strippedLower) ||
              (row.numeric_uid !== null && row.numeric_uid.toLowerCase().includes(strippedLower)) ||
              (row.sec_uid !== null && row.sec_uid.toLowerCase().includes(strippedLower))))
        ) {
          matched.push(mapWalletRow(row));
          if (matched.length >= safeLimit) break;
        }
      }
      return matched;
    }

    const pattern = `%${escapeSqlLike(qLower)}%`;
    const altPattern =
      strippedLower && strippedLower !== qLower ? `%${escapeSqlLike(strippedLower)}%` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM viewer_wallets
         WHERE canonical_id NOT LIKE 'bot:%'
           AND canonical_id NOT LIKE 'sim_bot_%'
           AND (
             LOWER(nickname) LIKE ? ESCAPE '\\'
             OR LOWER(canonical_id) LIKE ? ESCAPE '\\'
             OR LOWER(COALESCE(numeric_uid, '')) LIKE ? ESCAPE '\\'
             OR LOWER(COALESCE(sec_uid, '')) LIKE ? ESCAPE '\\'
             OR (? != '' AND (
               LOWER(canonical_id) LIKE ? ESCAPE '\\'
               OR LOWER(COALESCE(numeric_uid, '')) LIKE ? ESCAPE '\\'
               OR LOWER(COALESCE(sec_uid, '')) LIKE ? ESCAPE '\\'
             ))
           )
         ORDER BY balance DESC, updated_at DESC
         LIMIT ?`
      )
      .all(
        pattern,
        pattern,
        pattern,
        pattern,
        altPattern,
        altPattern,
        altPattern,
        altPattern,
        safeLimit
      ) as unknown as RawWalletRow[];
    return rows.map((row) => mapWalletRow(row));
  }

  /**
   * Atomically adjusts a real viewer's permanent virtual score in `viewer_wallets`
   * (either `SET` absolute value or `DELTA` relative adjustment, clamped to `0..99_999_999`),
   * appends an audited `ADMIN_ADJUST` row to `wallet_ledger`, refreshes the hot LRU cache,
   * and increments `dataVersion`.
   */
  adjustWalletBalance(params: WalletAdjustParams): WalletAdjustResult {
    if (!params || typeof params !== 'object') {
      throw new Error('Invalid wallet adjust params');
    }
    const rawId = typeof params.canonicalId === 'string' ? params.canonicalId.trim() : '';
    if (params.mode !== 'SET' && params.mode !== 'DELTA') {
      throw new Error('Invalid wallet adjust mode');
    }
    if (typeof params.amount !== 'number' || !Number.isFinite(params.amount)) {
      throw new Error('Invalid wallet adjust amount');
    }
    if (!rawId || isNonPersistableCanonicalId(rawId)) {
      throw new Error('WALLET_NOT_FOUND');
    }

    const now =
      params.now !== undefined && Number.isFinite(params.now)
        ? Math.trunc(params.now)
        : Date.now();
    const cleanReason =
      typeof params.reason === 'string'
        ? params.reason.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 160) || undefined
        : undefined;

    this.flushDirtyWallets();

    let updatedRow: RawWalletRow;
    let previousBalance = 0;
    let delta = 0;

    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      let row = this.db
        .prepare('SELECT * FROM viewer_wallets WHERE canonical_id = ?')
        .get(rawId) as unknown as RawWalletRow | undefined;

      if (!row) {
        const aliasedId =
          this.lookupAliasCanonicalId(rawId) ??
          (NUMERIC_UID_RE.test(rawId) ? this.lookupAliasCanonicalId(`uid:${rawId}`) : undefined) ??
          (!rawId.includes(':') ? this.lookupAliasCanonicalId(`sec:${rawId}`) : undefined);
        if (aliasedId) {
          row = this.db
            .prepare('SELECT * FROM viewer_wallets WHERE canonical_id = ?')
            .get(aliasedId) as unknown as RawWalletRow | undefined;
        }
      }

      if (!row || isNonPersistableCanonicalId(row.canonical_id)) {
        throw new Error('WALLET_NOT_FOUND');
      }

      const resolvedId = row.canonical_id;
      previousBalance = round2(row.balance);
      const rawNext = params.mode === 'SET' ? params.amount : previousBalance + params.amount;
      const nextBalance =
        Math.round(Math.max(0, Math.min(MAX_WALLET_BALANCE, rawNext)) * 100) / 100;
      delta = Math.round((nextBalance - previousBalance) * 100) / 100;

      this.db
        .prepare(
          `UPDATE viewer_wallets
           SET balance = ?, peak_balance = MAX(peak_balance, ?), updated_at = ?
           WHERE canonical_id = ?`
        )
        .run(nextBalance, nextBalance, now, resolvedId);

      const metaJson = JSON.stringify({
        mode: params.mode,
        ...(cleanReason !== undefined ? { reason: cleanReason } : {}),
      });

      this.db
        .prepare(
          `INSERT INTO wallet_ledger (
             idempotency_key, canonical_id, round_id, event_type,
             delta, balance_after, meta_json, created_at
           ) VALUES (NULL, ?, NULL, 'ADMIN_ADJUST', ?, ?, ?, ?)`
        )
        .run(resolvedId, delta, nextBalance, metaJson, now);

      updatedRow = this.db
        .prepare('SELECT * FROM viewer_wallets WHERE canonical_id = ?')
        .get(resolvedId) as unknown as RawWalletRow;

      this.db.exec('COMMIT');
      this.mutationVersion += 1;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      this.inTransaction = false;
    }

    const record = mapWalletRow(updatedRow);
    this.putCachedWallet(record);
    this.dirtyWalletIds.delete(record.canonicalId);

    return {
      record: { ...record, badges: [...record.badges] },
      previousBalance,
      delta,
    };
  }

  getLedgerCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM wallet_ledger').get() as {
      cnt: number;
    };
    return row.cnt;
  }

  getAliasCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM identity_aliases').get() as {
      cnt: number;
    };
    return row.cnt;
  }

  getAliasCacheSize(): number {
    return this.aliasCache.size;
  }

  getDirtyWalletCount(): number {
    return this.dirtyWalletIds.size;
  }

  isFileBacked(): boolean {
    return !this.isMemoryDb;
  }

  get dataVersion(): number {
    return this.mutationVersion;
  }

  resetSeason(): void {
    this.dirtyWalletIds.clear();
    this.pendingAliases = [];
    this.pendingLedgers = [];
    this.walletCache.clear();
    this.aliasCache.clear();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM viewer_round_results;');
      this.db.exec('DELETE FROM wallet_ledger;');
      this.db.exec('DELETE FROM identity_aliases;');
      this.db.exec('DELETE FROM viewer_wallets;');
      this.db.exec('DELETE FROM round_history;');
      this.db.exec('COMMIT');
      this.mutationVersion += 1;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close(): void {
    if (!this.closed) {
      try {
        this.flushDirtyWallets();
        if (!this.isMemoryDb) {
          this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        }
      } catch {
        // best-effort flush during shutdown
      }
      this.closed = true;
      this.db.close();
    }
  }

  private getCachedAlias(aliasKey: string): string | undefined {
    const found = this.aliasCache.get(aliasKey);
    if (found === undefined) return undefined;
    // Touch LRU position
    this.aliasCache.delete(aliasKey);
    this.aliasCache.set(aliasKey, found);
    return found;
  }

  private putCachedAlias(aliasKey: string, canonicalId: string): void {
    if (this.aliasCache.has(aliasKey)) {
      this.aliasCache.delete(aliasKey);
    } else if (this.aliasCache.size >= MAX_ALIAS_CACHE) {
      const oldestKey = this.aliasCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.aliasCache.delete(oldestKey);
      }
    }
    this.aliasCache.set(aliasKey, canonicalId);
  }

  private lookupAliasCanonicalId(aliasKey: string): string | undefined {
    const cached = this.getCachedAlias(aliasKey);
    if (cached) return cached;

    const aliasRow = this.db
      .prepare('SELECT canonical_id FROM identity_aliases WHERE alias_key = ?')
      .get(aliasKey) as { canonical_id?: string } | undefined;
    if (aliasRow?.canonical_id) {
      this.putCachedAlias(aliasKey, aliasRow.canonical_id);
      return aliasRow.canonical_id;
    }

    if (aliasKey.startsWith('sec:')) {
      const secUid = aliasKey.slice(4);
      const walletRow = this.db
        .prepare('SELECT canonical_id FROM viewer_wallets WHERE sec_uid = ?')
        .get(secUid) as { canonical_id?: string } | undefined;
      if (walletRow?.canonical_id) {
        this.putCachedAlias(aliasKey, walletRow.canonical_id);
        return walletRow.canonical_id;
      }
    } else if (aliasKey.startsWith('uid:')) {
      const numUid = aliasKey.slice(4);
      const walletRow = this.db
        .prepare('SELECT canonical_id FROM viewer_wallets WHERE numeric_uid = ?')
        .get(numUid) as { canonical_id?: string } | undefined;
      if (walletRow?.canonical_id) {
        this.putCachedAlias(aliasKey, walletRow.canonical_id);
        return walletRow.canonical_id;
      }
    }

    return undefined;
  }

  private getCachedWallet(canonicalId: string): WalletRecord | undefined {
    const found = this.walletCache.get(canonicalId);
    if (!found) return undefined;
    // Touch LRU position
    this.walletCache.delete(canonicalId);
    this.walletCache.set(canonicalId, found);
    return found;
  }

  private putCachedWallet(record: WalletRecord): void {
    if (this.walletCache.has(record.canonicalId)) {
      this.walletCache.delete(record.canonicalId);
    } else if (this.walletCache.size >= ECONOMY.MAX_WALLET_CACHE) {
      const oldestKey = this.walletCache.keys().next().value;
      if (oldestKey !== undefined) {
        if (this.dirtyWalletIds.has(oldestKey)) {
          this.flushSingleWallet(oldestKey);
        }
        this.walletCache.delete(oldestKey);
      }
    }
    this.walletCache.set(record.canonicalId, record);
  }

  private flushSingleWallet(canonicalId: string): void {
    const w = this.walletCache.get(canonicalId);
    if (!w || this.closed || isNonPersistableCanonicalId(w.canonicalId)) {
      this.dirtyWalletIds.delete(canonicalId);
      return;
    }
    const upsert = this.prepareUpsertWallet();
    const useSavepoint = this.inTransaction;
    try {
      if (useSavepoint) {
        this.db.exec('SAVEPOINT sp_evict_wallet');
      } else {
        this.db.exec('BEGIN IMMEDIATE');
        this.inTransaction = true;
      }
      try {
        this.upsertWalletWithMerge(upsert, w, new Map<string, string>());
        if (useSavepoint) {
          this.db.exec('RELEASE SAVEPOINT sp_evict_wallet');
        } else {
          this.db.exec('COMMIT');
        }
      } catch (err) {
        try {
          if (useSavepoint) {
            this.db.exec('ROLLBACK TO SAVEPOINT sp_evict_wallet');
            this.db.exec('RELEASE SAVEPOINT sp_evict_wallet');
          } else {
            this.db.exec('ROLLBACK');
          }
        } catch {
          // ignore rollback error
        }
        console.error('[CareerRepository] Defensive drop on single-wallet flush:', canonicalId, err);
      } finally {
        if (!useSavepoint) {
          this.inTransaction = false;
        }
      }
    } finally {
      this.dirtyWalletIds.delete(canonicalId);
    }
  }

  /**
   * Atomically upserts a wallet inside an active transaction, resolving any cross-bridge
   * `numeric_uid` / `sec_uid` dual-row collision by merging the secondary row into the primary
   * (combining balance, exp, rounds, claims, badges; reassigning aliases/ledger/round_results;
   * and deleting the duplicate secondary row) so UNIQUE index collisions can NEVER poison flushes.
   */
  private upsertWalletWithMerge(
    upsertWallet: ReturnType<DatabaseSync['prepare']>,
    wallet: WalletRecord,
    mergedRedirects: Map<string, string>
  ): WalletRecord {
    const conflictingRows: RawWalletRow[] = [];

    if (wallet.numericUid) {
      const conflict = this.db
        .prepare('SELECT * FROM viewer_wallets WHERE numeric_uid = ? AND canonical_id != ?')
        .get(wallet.numericUid, wallet.canonicalId) as unknown as RawWalletRow | undefined;
      if (conflict) {
        conflictingRows.push(conflict);
      }
    }

    if (wallet.secUid) {
      const conflict = this.db
        .prepare('SELECT * FROM viewer_wallets WHERE sec_uid = ? AND canonical_id != ?')
        .get(wallet.secUid, wallet.canonicalId) as unknown as RawWalletRow | undefined;
      if (conflict && !conflictingRows.some((r) => r.canonical_id === conflict.canonical_id)) {
        conflictingRows.push(conflict);
      }
    }

    if (conflictingRows.length === 0) {
      this.runUpsertWallet(upsertWallet, wallet);
      return wallet;
    }

    let merged: WalletRecord = {
      ...wallet,
      badges: [...wallet.badges],
    };

    const clearUniqueStmt = this.db.prepare(
      'UPDATE viewer_wallets SET numeric_uid = NULL, sec_uid = NULL WHERE canonical_id = ?'
    );
    const reassignAliasesStmt = this.db.prepare(
      'UPDATE identity_aliases SET canonical_id = ? WHERE canonical_id = ?'
    );
    const deleteSelfAliasStmt = this.db.prepare(
      'DELETE FROM identity_aliases WHERE alias_key = canonical_id'
    );
    const insertMergeAliasStmt = this.db.prepare(
      `INSERT OR REPLACE INTO identity_aliases (alias_key, canonical_id, source, created_at)
       VALUES (?, ?, 'merge', ?)`
    );
    const reassignLedgerStmt = this.db.prepare(
      'UPDATE wallet_ledger SET canonical_id = ? WHERE canonical_id = ?'
    );
    const deleteDupRoundResultsStmt = this.db.prepare(
      `DELETE FROM viewer_round_results
       WHERE canonical_id = ?
         AND round_id IN (SELECT round_id FROM viewer_round_results WHERE canonical_id = ?)`
    );
    const reassignRoundResultsStmt = this.db.prepare(
      'UPDATE viewer_round_results SET canonical_id = ? WHERE canonical_id = ?'
    );
    const deleteSecondaryWalletStmt = this.db.prepare(
      'DELETE FROM viewer_wallets WHERE canonical_id = ?'
    );

    // 1. Combine secondary row state into primary and free secondary's unique index slots
    for (const secRow of conflictingRows) {
      const cachedSec = this.dirtyWalletIds.has(secRow.canonical_id)
        ? this.walletCache.get(secRow.canonical_id)
        : undefined;
      const sec = cachedSec ?? mapWalletRow(secRow);

      const combinedBalance = round2(Math.max(0, merged.balance) + Math.max(0, sec.balance));
      const combinedBadges = Array.from(new Set([...merged.badges, ...sec.badges]));

      let nextDailyDate = merged.dailyBailoutDate;
      let nextDailyCount = merged.dailyBailoutCount;
      if (merged.dailyBailoutDate && sec.dailyBailoutDate) {
        if (merged.dailyBailoutDate === sec.dailyBailoutDate) {
          nextDailyCount = merged.dailyBailoutCount + sec.dailyBailoutCount;
        } else if (sec.dailyBailoutDate > merged.dailyBailoutDate) {
          nextDailyDate = sec.dailyBailoutDate;
          nextDailyCount = sec.dailyBailoutCount;
        }
      } else if (sec.dailyBailoutDate) {
        nextDailyDate = sec.dailyBailoutDate;
        nextDailyCount = sec.dailyBailoutCount;
      }

      const nextBestRoi =
        merged.totalRounds === 0 && sec.totalRounds > 0
          ? sec.bestRoundRoi
          : sec.totalRounds === 0
            ? merged.bestRoundRoi
            : Math.max(merged.bestRoundRoi, sec.bestRoundRoi);

      const nextNumericUid = merged.numericUid ?? sec.numericUid;
      const nextSecUid = merged.secUid ?? sec.secUid;
      const nextTier: 'UID' | 'SEC_UID' | 'WEAK_NICK' =
        merged.identityTier === 'UID' || sec.identityTier === 'UID' || nextNumericUid
          ? 'UID'
          : merged.identityTier === 'SEC_UID' || sec.identityTier === 'SEC_UID' || nextSecUid
            ? 'SEC_UID'
            : 'WEAK_NICK';

      merged = {
        ...merged,
        identityTier: nextTier,
        numericUid: nextNumericUid,
        secUid: nextSecUid,
        avatarUrl: merged.avatarUrl ?? sec.avatarUrl,
        balance: combinedBalance,
        peakBalance: Math.max(merged.peakBalance, sec.peakBalance, combinedBalance),
        lifetimeTradingPnl: round2(merged.lifetimeTradingPnl + sec.lifetimeTradingPnl),
        totalBailoutReceived: round2(merged.totalBailoutReceived + sec.totalBailoutReceived),
        claimedFollowAt: minDefined(merged.claimedFollowAt, sec.claimedFollowAt),
        claimedFansclubAt: minDefined(merged.claimedFansclubAt, sec.claimedFansclubAt),
        fansClubLevel: Math.max(merged.fansClubLevel, sec.fansClubLevel),
        lastShareDay: maxStringDefined(merged.lastShareDay, sec.lastShareDay),
        dailyBailoutDate: nextDailyDate,
        dailyBailoutCount: nextDailyCount,
        careerExp: merged.careerExp + sec.careerExp,
        totalRounds: merged.totalRounds + sec.totalRounds,
        bestRoundRoi: nextBestRoi,
        championships: merged.championships + sec.championships,
        top3Count: merged.top3Count + sec.top3Count,
        liquidationCount: merged.liquidationCount + sec.liquidationCount,
        winStreak: Math.max(merged.winStreak, sec.winStreak),
        badges: combinedBadges,
        firstSeenAt: Math.min(merged.firstSeenAt, sec.firstSeenAt),
        lastActiveAt: Math.max(merged.lastActiveAt, sec.lastActiveAt),
        updatedAt: Math.max(merged.updatedAt, sec.updatedAt),
      };

      clearUniqueStmt.run(secRow.canonical_id);
    }

    // 2. Upsert primary row first so foreign-key targets exist before reassigning child rows
    this.runUpsertWallet(upsertWallet, merged);

    // 3. Reassign aliases, ledger, and round results from each secondary row, then delete secondary
    for (const secRow of conflictingRows) {
      const secId = secRow.canonical_id;
      reassignAliasesStmt.run(merged.canonicalId, secId);
      deleteSelfAliasStmt.run();
      if (secId !== merged.canonicalId) {
        insertMergeAliasStmt.run(secId, merged.canonicalId, merged.updatedAt);
      }
      reassignLedgerStmt.run(merged.canonicalId, secId);
      deleteDupRoundResultsStmt.run(secId, merged.canonicalId);
      reassignRoundResultsStmt.run(merged.canonicalId, secId);
      deleteSecondaryWalletStmt.run(secId);

      mergedRedirects.set(secId, merged.canonicalId);
      this.walletCache.delete(secId);
      this.dirtyWalletIds.delete(secId);
      this.putCachedAlias(secId, merged.canonicalId);
    }

    // Update hot cache in place without triggering nested flush during active tx
    this.walletCache.set(merged.canonicalId, merged);
    if (merged.numericUid) {
      this.putCachedAlias(`uid:${merged.numericUid}`, merged.canonicalId);
    }
    if (merged.secUid) {
      this.putCachedAlias(`sec:${merged.secUid}`, merged.canonicalId);
    }

    return merged;
  }

  private writeBatchInsideTx(
    idsToFlush: readonly string[],
    aliasesToFlush: readonly PendingAliasEntry[],
    ledgersToFlush: readonly PendingLedgerEntry[],
    mergedRedirects = new Map<string, string>()
  ): number {
    const upsertWallet = this.prepareUpsertWallet();
    const insertAlias = this.db.prepare(`
      INSERT OR REPLACE INTO identity_aliases (alias_key, canonical_id, source, created_at)
      VALUES (?, ?, ?, ?)
    `);
    const insertLedger = this.prepareInsertLedger();

    let count = 0;
    for (const id of idsToFlush) {
      if (mergedRedirects.has(id)) continue;
      const wallet = this.walletCache.get(id);
      if (!wallet || isNonPersistableCanonicalId(wallet.canonicalId)) continue;

      this.db.exec('SAVEPOINT sp_wallet');
      try {
        this.upsertWalletWithMerge(upsertWallet, wallet, mergedRedirects);
        this.db.exec('RELEASE SAVEPOINT sp_wallet');
        count += 1;
      } catch (err) {
        try {
          this.db.exec('ROLLBACK TO SAVEPOINT sp_wallet');
          this.db.exec('RELEASE SAVEPOINT sp_wallet');
        } catch {
          // ignore
        }
        console.error('[CareerRepository] Isolated wallet flush error for', id, err);
      }
    }

    for (const alias of aliasesToFlush) {
      const targetCanonicalId = mergedRedirects.get(alias.canonicalId) ?? alias.canonicalId;
      if (
        isNonPersistableCanonicalId(targetCanonicalId) ||
        !alias.aliasKey ||
        alias.aliasKey === targetCanonicalId
      ) {
        continue;
      }
      this.db.exec('SAVEPOINT sp_alias');
      try {
        insertAlias.run(alias.aliasKey, targetCanonicalId, alias.source, alias.createdAt);
        this.db.exec('RELEASE SAVEPOINT sp_alias');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK TO SAVEPOINT sp_alias');
          this.db.exec('RELEASE SAVEPOINT sp_alias');
        } catch {
          // ignore
        }
        console.error('[CareerRepository] Isolated alias flush error for', alias.aliasKey, err);
      }
    }

    for (const entry of ledgersToFlush) {
      const targetCanonicalId = mergedRedirects.get(entry.canonicalId) ?? entry.canonicalId;
      if (isNonPersistableCanonicalId(targetCanonicalId)) continue;
      this.db.exec('SAVEPOINT sp_ledger');
      try {
        insertLedger.run(
          entry.idempotencyKey ?? null,
          targetCanonicalId,
          entry.roundId ?? null,
          entry.eventType,
          round2(entry.delta),
          Math.max(0, round2(entry.balanceAfter)),
          entry.meta ? JSON.stringify(entry.meta) : null,
          entry.createdAt
        );
        this.db.exec('RELEASE SAVEPOINT sp_ledger');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK TO SAVEPOINT sp_ledger');
          this.db.exec('RELEASE SAVEPOINT sp_ledger');
        } catch {
          // ignore
        }
        console.error(
          '[CareerRepository] Isolated ledger flush error for',
          targetCanonicalId,
          err
        );
      }
    }

    return count;
  }

  private prepareUpsertWallet() {
    return this.db.prepare(`
      INSERT INTO viewer_wallets (
        canonical_id, identity_tier, numeric_uid, sec_uid, nickname, avatar_url,
        balance, peak_balance, lifetime_trading_pnl, total_bailout_received,
        claimed_follow_at, claimed_fansclub_at, fansclub_level,
        last_share_day, daily_bailout_date, daily_bailout_count,
        season_id, career_exp, total_rounds, best_round_roi, championships,
        top3_count, liquidation_count, win_streak, badges_json,
        first_seen_at, last_active_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_id) DO UPDATE SET
        identity_tier = CASE
          WHEN excluded.identity_tier = 'UID' OR viewer_wallets.identity_tier = 'UID' THEN 'UID'
          WHEN excluded.identity_tier = 'SEC_UID' OR viewer_wallets.identity_tier = 'SEC_UID' THEN 'SEC_UID'
          ELSE viewer_wallets.identity_tier
        END,
        numeric_uid = COALESCE(viewer_wallets.numeric_uid, excluded.numeric_uid),
        sec_uid = COALESCE(viewer_wallets.sec_uid, excluded.sec_uid),
        nickname = excluded.nickname,
        avatar_url = COALESCE(excluded.avatar_url, viewer_wallets.avatar_url),
        balance = excluded.balance,
        peak_balance = MAX(viewer_wallets.peak_balance, excluded.peak_balance),
        lifetime_trading_pnl = excluded.lifetime_trading_pnl,
        total_bailout_received = excluded.total_bailout_received,
        claimed_follow_at = COALESCE(viewer_wallets.claimed_follow_at, excluded.claimed_follow_at),
        claimed_fansclub_at = COALESCE(viewer_wallets.claimed_fansclub_at, excluded.claimed_fansclub_at),
        fansclub_level = MAX(viewer_wallets.fansclub_level, excluded.fansclub_level),
        last_share_day = COALESCE(excluded.last_share_day, viewer_wallets.last_share_day),
        daily_bailout_date = COALESCE(excluded.daily_bailout_date, viewer_wallets.daily_bailout_date),
        daily_bailout_count = excluded.daily_bailout_count,
        season_id = excluded.season_id,
        career_exp = excluded.career_exp,
        total_rounds = excluded.total_rounds,
        best_round_roi = excluded.best_round_roi,
        championships = excluded.championships,
        top3_count = excluded.top3_count,
        liquidation_count = excluded.liquidation_count,
        win_streak = excluded.win_streak,
        badges_json = excluded.badges_json,
        last_active_at = excluded.last_active_at,
        updated_at = excluded.updated_at
    `);
  }

  private runUpsertWallet(stmt: ReturnType<DatabaseSync['prepare']>, w: WalletRecord): void {
    const safeNow = safeFiniteInt(w.updatedAt, Date.now());
    stmt.run(
      w.canonicalId,
      w.identityTier,
      w.numericUid ?? null,
      w.secUid ?? null,
      typeof w.nickname === 'string' && w.nickname ? w.nickname : '抖音观众',
      w.avatarUrl ?? null,
      Math.max(0, round2(w.balance)),
      Math.max(0, round2(w.peakBalance)),
      round2(w.lifetimeTradingPnl),
      round2(w.totalBailoutReceived),
      w.claimedFollowAt !== undefined ? safeFiniteInt(w.claimedFollowAt) : null,
      w.claimedFansclubAt !== undefined ? safeFiniteInt(w.claimedFansclubAt) : null,
      Math.max(0, safeFiniteInt(w.fansClubLevel, 0)),
      w.lastShareDay ?? null,
      w.dailyBailoutDate ?? null,
      Math.max(0, safeFiniteInt(w.dailyBailoutCount, 0)),
      Math.max(1, safeFiniteInt(w.seasonId, 1)),
      Math.max(0, safeFiniteInt(w.careerExp, 0)),
      Math.max(0, safeFiniteInt(w.totalRounds, 0)),
      safeFiniteNum(w.bestRoundRoi, 0),
      Math.max(0, safeFiniteInt(w.championships, 0)),
      Math.max(0, safeFiniteInt(w.top3Count, 0)),
      Math.max(0, safeFiniteInt(w.liquidationCount, 0)),
      Math.max(0, safeFiniteInt(w.winStreak, 0)),
      JSON.stringify(Array.isArray(w.badges) ? w.badges : []),
      safeFiniteInt(w.firstSeenAt, safeNow),
      safeFiniteInt(w.lastActiveAt, safeNow),
      safeNow
    );
  }

  private prepareInsertLedger() {
    return this.db.prepare(`
      INSERT OR IGNORE INTO wallet_ledger (
        idempotency_key, canonical_id, round_id, event_type,
        delta, balance_after, meta_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
  }

  private walletToProfile(w: WalletRecord): CareerProfile {
    return {
      userId: w.canonicalId,
      nickname: w.nickname,
      avatarUrl: w.avatarUrl,
      isBot: false,
      totalScore: Math.round(w.balance),
      careerExp: w.careerExp,
      totalRounds: w.totalRounds,
      totalProfit: w.lifetimeTradingPnl,
      bestRoundRoi: w.bestRoundRoi,
      championships: w.championships,
      top3Count: w.top3Count,
      liquidationCount: w.liquidationCount,
      winStreak: w.winStreak,
      badges: [...w.badges],
      updatedAt: w.updatedAt,
    };
  }
}
