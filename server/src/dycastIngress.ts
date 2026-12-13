import {
  lookupKnownGift,
  type BrowserIngestHeartbeat,
  type BrowserIngestPayload,
  type DycastLiveInfo,
  type DycastMessage,
  type LiveEvent,
  type LiveEventSource,
  type LiveUser,
} from '@livestock/shared';
import { decodeDouyinPushFrameBase64 } from './douyinPushFrame.js';

interface GiftComboEntry {
  lastCount: number;
  updatedAt: number;
  completed: boolean;
}

export const MAX_INGEST_BATCH = 200;

const GIFT_COMBO_TTL_MS = 30_000;
const GIFT_COMBO_MAX_ENTRIES = 10_000;
const NUMERIC_UID_RE = /^\d{6,24}$/;
const MYSTERY_NICKNAME_RE = /^(?:神秘人|神秘选手|神秘玩家|匿名|匿名用户|抖音观众)(?:\d*)?$/;
const LARGE_INT_SOURCE_RE = /^-?\d{16,}$/;
const ID_KEY_HINT_RE =
  /(?:^|_)(?:id|msg_?id|room_?id|web_?room_?id|group_?id|gift_?id|user_?id|short_?id|unique_?id|numeric_?uid|sec_?uid)$/i;

const VALID_LIVE_EVENT_TYPES = new Set([
  'ENTER',
  'CHAT',
  'LIKE',
  'GIFT',
  'FOLLOW',
  'SHARE',
  'FANSCLUB',
  'ROOM_STATS',
  'LIVE_STATUS',
]);

const VALID_LIVE_EVENT_SOURCES = new Set<LiveEventSource>([
  'simulator',
  'douyin-barrage-grab',
  'dycast',
  'dyhub',
  'douyin-live-go',
  'browser-ingest',
  'host-console',
  'webhook',
]);

const VALID_LIVE_STATUSES = new Set(['ONLINE', 'OFFLINE', 'ENDED', 'UNKNOWN'] as const);

interface JsonReviverContext {
  source?: string;
}

type SourceAwareReviver = (
  key: string,
  value: unknown,
  context?: JsonReviverContext
) => unknown;

/**
 * Allows only valid `http://` or `https://` URLs (strips `javascript:`, `data:`, `file:`, etc.).
 */
export function sanitizeHttpUrl(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    return trimmed;
  } catch {
    return undefined;
  }
}

/**
 * JSON.parse reviver for Express HTTP bodies (`express.json({ reviver })`):
 * preserves 16+ digit integers (>= IEEE-754 unsafe threshold, e.g. 19-digit Douyin 64-bit UIDs,
 * msgIds, and groupIds) as exact decimal strings while leaving ordinary numbers untouched.
 */
export function safeLargeIntJsonReviver(
  _key: string,
  value: unknown,
  context?: JsonReviverContext
): unknown {
  if (typeof value === 'number' && context && typeof context.source === 'string') {
    if (LARGE_INT_SOURCE_RE.test(context.source)) {
      return context.source;
    }
  }
  return value;
}

/**
 * 64-bit integer-safe JSON.parse using ES2024 reviver `context.source`, preventing IEEE-754
 * precision loss on 19-digit Douyin UIDs / msgIds / groupIds.
 */
export function safeJsonParse<T = unknown>(raw: string): T | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const reviver: SourceAwareReviver = (key, value, context) => {
      if (typeof value === 'number' && context && typeof context.source === 'string') {
        const src = context.source;
        if (LARGE_INT_SOURCE_RE.test(src) || (ID_KEY_HINT_RE.test(key) && /^-?\d+$/.test(src))) {
          return src;
        }
      }
      return value;
    };
    return JSON.parse(
      trimmed,
      reviver as unknown as (this: unknown, key: string, value: unknown) => unknown
    ) as T;
  } catch {
    return null;
  }
}

/**
 * Builds a collision-free combo key, ignoring empty or placeholder `groupId === '0'`
 * and falling back to per-user key `u:<userFallbackId>` so distinct users never collide.
 */
export function buildGiftComboKey(
  scope: string,
  giftId: string,
  rawGroupId: unknown,
  userFallbackId: string
): { key: string; explicitGroupId?: string; hasExplicitGroup: boolean } {
  const normalizedGroupId = asStringId(rawGroupId, '');
  const explicitGroupId =
    normalizedGroupId && normalizedGroupId !== '0' ? normalizedGroupId : undefined;
  const hasExplicitGroup = Boolean(explicitGroupId);
  const groupPart = explicitGroupId ?? `u:${userFallbackId}`;
  return {
    key: `${scope}:${giftId}:${groupPart}`,
    explicitGroupId,
    hasExplicitGroup,
  };
}

/**
 * Bounded O(1)-amortized LRU gift combo delta tracker (`maxEntries = 10_000`, `ttl = 30s`):
 * - Explicit valid `groupId` (`!== '0'`):
 *   - Drops out-of-order `curr <= prev` (`return null`) without resetting or double-counting.
 *   - On `repeatEnd`, catches up any dropped tail packets (`curr - prev`) AND retains a 30s
 *     tombstone (`completed: true, lastCount: max(prev, curr)`) so late delayed packets return `null`.
 * - Fallback per-user key (`u:${userId}`, absent or `'0'` groupId):
 *   - Allows `curr < prev` reset so consecutive fresh combos from the same user are never dropped.
 * - Multiplies by `groupCount` bundle size (`currCount * max(1, groupCount)`).
 */
export class GiftComboTracker {
  private readonly entries = new Map<string, GiftComboEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options?: { ttlMs?: number; maxEntries?: number }) {
    this.ttlMs = options?.ttlMs ?? GIFT_COMBO_TTL_MS;
    this.maxEntries = options?.maxEntries ?? GIFT_COMBO_MAX_ENTRIES;
  }

  get size(): number {
    return this.entries.size;
  }

  computeDelta(
    key: string,
    currCount: number,
    repeatEnd: boolean,
    now = Date.now(),
    groupCount = 1,
    hasExplicitGroup?: boolean
  ): number | null {
    const safeGroup = Number.isFinite(groupCount) ? Math.max(1, Math.floor(groupCount)) : 1;
    const safeRawCount = Number.isFinite(currCount) ? Math.max(0, Math.floor(currCount)) : 0;
    const safeCurr = safeRawCount * safeGroup;
    if (safeCurr <= 0) return null;

    const safeNow = Number.isFinite(now) ? now : Date.now();
    this.pruneOldestExpired(safeNow, 4);

    let existing = this.entries.get(key);
    if (existing && safeNow - existing.updatedAt > this.ttlMs) {
      this.entries.delete(key);
      existing = undefined;
    }

    const isExplicit = hasExplicitGroup !== undefined ? hasExplicitGroup : !key.includes(':u:');

    if (isExplicit) {
      // Completed tombstone suppresses any late delayed / duplicate packets for 30s
      if (existing?.completed) {
        return null;
      }

      const prev = existing?.lastCount ?? 0;

      if (repeatEnd) {
        const finalCount = Math.max(prev, safeCurr);
        this.setEntry(key, { lastCount: finalCount, updatedAt: safeNow, completed: true });
        const catchUpDelta = safeCurr - prev;
        return catchUpDelta > 0 ? catchUpDelta : null;
      }

      // Drop out-of-order (curr < prev) or duplicate (curr === prev) without resetting
      if (safeCurr <= prev) {
        return null;
      }

      const delta = safeCurr - prev;
      this.setEntry(key, { lastCount: safeCurr, updatedAt: safeNow, completed: false });
      return delta;
    }

    // Fallback user key (no explicit groupId or groupId === '0'):
    // Retain completed state so consecutive DOM/Fiber combo packets (x1 -> x2 -> x3) compute
    // incremental deltas (safeCurr - prev) instead of quadratic 1 + 2 + ... + N inflation,
    // while consecutive 1x single-shot sends (completed && safeRawCount === 1) or fresh lower combos still emit.
    const prev = existing?.lastCount ?? 0;

    if (repeatEnd) {
      if (!existing) {
        this.setEntry(key, { lastCount: safeCurr, updatedAt: safeNow, completed: true });
        return safeCurr;
      }
      if (safeCurr > prev) {
        const delta = safeCurr - prev;
        this.setEntry(key, { lastCount: safeCurr, updatedAt: safeNow, completed: true });
        return delta;
      }
      if (safeCurr < prev) {
        // Fresh shorter single-shot/combo ended cleanly after an earlier higher combo
        this.setEntry(key, { lastCount: safeCurr, updatedAt: safeNow, completed: true });
        return safeCurr;
      }
      if (safeRawCount === 1 && (existing.completed || safeNow - existing.updatedAt > 2_000)) {
        this.setEntry(key, { lastCount: safeCurr, updatedAt: safeNow, completed: true });
        return safeCurr;
      }
      this.setEntry(key, { lastCount: prev, updatedAt: safeNow, completed: true });
      return null;
    }

    if (!existing) {
      this.setEntry(key, { lastCount: safeCurr, updatedAt: safeNow, completed: false });
      return safeCurr;
    }

    if (safeCurr > prev) {
      const delta = safeCurr - prev;
      this.setEntry(key, { lastCount: safeCurr, updatedAt: safeNow, completed: false });
      return delta;
    }

    if (safeCurr === prev) {
      // Without an explicit groupId, a fresh single-shot count=1 gift arriving after a completed
      // 1x send or >2s later is a NEW send!
      if (safeRawCount === 1 && (existing.completed || safeNow - existing.updatedAt > 2_000)) {
        this.setEntry(key, { lastCount: safeCurr, updatedAt: safeNow, completed: false });
        return safeCurr;
      }
      return null;
    }

    // safeCurr < prev without explicit groupId -> start of a new consecutive combo
    this.setEntry(key, { lastCount: safeCurr, updatedAt: safeNow, completed: false });
    return safeCurr;
  }

  private setEntry(key: string, entry: GiftComboEntry): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, entry);
  }

  /**
   * Amortized O(1) head prune: since LRU writes append to Map tail, oldest entries sit at head.
   */
  private pruneOldestExpired(now: number, maxChecks: number): void {
    let checked = 0;
    for (const [k, v] of this.entries) {
      if (now - v.updatedAt > this.ttlMs) {
        this.entries.delete(k);
        checked += 1;
        if (checked >= maxChecks) break;
      } else {
        break;
      }
    }
  }
}

export interface DycastParseResult {
  liveInfo?: DycastLiveInfo;
  events: LiveEvent[];
}

function asStringId(val: unknown, fallback = ''): string {
  if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  if (typeof val === 'bigint') return val.toString();
  if (typeof val === 'number' && Number.isFinite(val)) return String(Math.trunc(val));
  return fallback;
}

function asOptionalTrimmedString(val: unknown, maxLen = 512): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : undefined;
}

function asPositiveInt(val: unknown, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return Math.floor(val);
  if (typeof val === 'string') {
    const parsed = Number(val.trim().replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return fallback;
}

function asOptionalNonNegInt(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return Math.floor(val);
  if (typeof val === 'string') {
    const parsed = Number(val.trim().replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
  }
  return undefined;
}

function asOptionalTriState(val: unknown, invalidFlag?: unknown): 0 | 1 | 2 | undefined {
  if (isTruthyFlag(invalidFlag)) return undefined;
  const n = asOptionalNonNegInt(val);
  if (n === 0 || n === 1 || n === 2) return n;
  return undefined;
}

function evaluateEntryAction(
  rawAction: unknown,
  isSetToAdmin?: unknown
): { skip: boolean; enterAction: number } {
  if (isTruthyFlag(isSetToAdmin)) {
    return { skip: true, enterAction: 0 };
  }
  const n = asOptionalNonNegInt(rawAction);
  if (n === undefined || n === 0 || n === 1) {
    return { skip: false, enterAction: 1 };
  }
  return { skip: true, enterAction: n };
}

function parseGender(val: unknown): 0 | 1 | 2 | undefined {
  if (val === 1 || val === '1' || val === '男') return 1;
  if (val === 2 || val === '2' || val === '女') return 2;
  if (val === 0 || val === '0') return 0;
  return undefined;
}

function isTruthyFlag(val: unknown): boolean {
  if (val === true || val === 1) return true;
  if (typeof val === 'string') {
    const trimmed = val.trim().toLowerCase();
    return trimmed === '1' || trimmed === 'true';
  }
  return false;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function lookupKnownGiftDiamonds(giftName: string): number {
  const matched = lookupKnownGift(giftName);
  return matched ? matched.diamonds : 1;
}

/**
 * Direct inbound parser for `skmcj/dycast` WebSocket frames arriving at `/ws/bridge/dycast`.
 * Preserves V2 `LiveUser` / `LiveGiftEvent` / `LiveEnterEvent` fields, filters non-enter
 * MemberMessages (`enterAction !== 1`), enforces `MAX_INGEST_BATCH` cap, and uses tombstone-safe
 * `repeatEnd` catch-up delta deduplication.
 */
export class DycastSessionParser {
  roomId?: string;
  roomTitle?: string;

  private readonly giftTracker: GiftComboTracker;
  private seq = 0;

  constructor(giftTracker = new GiftComboTracker()) {
    this.giftTracker = giftTracker;
  }

  parseRawText(rawText: string, now = Date.now()): DycastParseResult {
    const parsed = safeJsonParse<unknown>(rawText);
    if (!parsed) {
      return { events: [] };
    }
    return this.parsePayload(parsed, now);
  }

  parsePayload(payload: unknown, now = Date.now()): DycastParseResult {
    if (!payload || typeof payload !== 'object') {
      return { events: [] };
    }

    // 1. Initial DyLiveInfo single object (no `method`, has `roomId` or `roomNum`)
    if (!Array.isArray(payload)) {
      const obj = payload as Record<string, unknown>;
      if (!('method' in obj) && ('roomId' in obj || 'roomNum' in obj || 'uniqueId' in obj)) {
        const info = obj as DycastLiveInfo;
        this.roomId = asStringId(info.roomId ?? info.roomNum, this.roomId ?? 'dycast');
        this.roomTitle =
          typeof info.title === 'string' ? info.title.slice(0, 200) : this.roomTitle;
        return { liveInfo: info, events: [] };
      }
      const ev = this.parseSingleMessage(obj as DycastMessage, now);
      return { events: ev ? [ev] : [] };
    }

    // 2. Subsequent frames: DyMessage[] array (strictly capped to MAX_INGEST_BATCH)
    const slice = payload.length > MAX_INGEST_BATCH ? payload.slice(0, MAX_INGEST_BATCH) : payload;
    const events: LiveEvent[] = [];
    for (const item of slice) {
      if (isPlainObject(item)) {
        const ev = this.parseSingleMessage(item as unknown as DycastMessage, now);
        if (ev) events.push(ev);
      }
    }
    return { events };
  }

  private parseSingleMessage(msg: DycastMessage, now: number): LiveEvent | null {
    if (!isPlainObject(msg)) return null;
    const method = typeof msg.method === 'string' ? msg.method : '';
    if (!method) return null;

    const rawRec = msg as unknown as Record<string, unknown>;
    const rawUser = isPlainObject(msg.user) ? (msg.user as Record<string, unknown>) : {};
    const rawRoom = isPlainObject(msg.room) ? (msg.room as Record<string, unknown>) : undefined;
    this.seq += 1;
    const rawId = asStringId(msg.id, `${now}_${this.seq}`);
    const msgId = `${method}-${rawId}`;
    const roomId = this.roomId;

    const makeUser = (): LiveUser => {
      const rawUserId = asStringId(rawUser.id, '');
      const numericUid =
        asStringId(rawUser.numericUid ?? rawUser.idStr, '') ||
        (NUMERIC_UID_RE.test(rawUserId) ? rawUserId : undefined);
      const secUid =
        asStringId(rawUser.secUid ?? rawUser.sec_uid, '') ||
        (rawUserId.startsWith('MS4w') ? rawUserId : undefined);

      const fansClubObj = isPlainObject(rawUser.fansClub ?? rawUser.fans_club)
        ? ((rawUser.fansClub ?? rawUser.fans_club) as Record<string, unknown>)
        : undefined;
      const fansData = isPlainObject(fansClubObj?.data)
        ? (fansClubObj.data as Record<string, unknown>)
        : fansClubObj;
      const fansClubLevel = asOptionalNonNegInt(
        rawUser.fansClubLevel ?? fansData?.level
      );
      const fansClubStatus = asOptionalTriState(
        rawUser.fansClubStatus ??
          fansData?.status ??
          fansData?.userFansClubStatus ??
          fansData?.user_fans_club_status
      );
      const followInfo = isPlainObject(rawUser.followInfo ?? rawUser.follow_info)
        ? ((rawUser.followInfo ?? rawUser.follow_info) as Record<string, unknown>)
        : undefined;
      const followStatus = asOptionalTriState(
        followInfo?.followStatus ??
          followInfo?.follow_status ??
          rawUser.followStatus ??
          rawUser.follow_status,
        followInfo?.invalidFollowStatus ?? followInfo?.invalid_follow_status
      );
      const payGrade = asOptionalNonNegInt(rawUser.payGrade ?? rawUser.payLevel ?? rawUser.pay_level);
      const isMysteryMan2 = Number(rawUser.mysteryMan ?? rawUser.mystery_man ?? 0) === 2;

      return {
        userId: numericUid ?? secUid ?? rawUserId,
        numericUid: numericUid || undefined,
        secUid: secUid || undefined,
        nickname: asStringId(rawUser.name ?? rawUser.nickname ?? rawUser.nickName, '') || '抖音观众',
        avatarUrl: sanitizeHttpUrl(rawUser.avatar),
        gender: parseGender(rawUser.gender),
        followStatus,
        payGrade,
        payLevel: payGrade,
        fansClubLevel,
        fansClubStatus,
        isAnonymous: isTruthyFlag(rawUser.isAnonymous ?? rawUser.is_anonymous) || isMysteryMan2,
        isBot: false,
      };
    };

    switch (method) {
      case 'WebcastMemberMessage': {
        const entryCheck = evaluateEntryAction(
          rawRec.action ?? rawRec.enterAction,
          rawRec.isSetToAdmin ?? rawRec.is_set_to_admin
        );
        if (entryCheck.skip) {
          return null;
        }
        return {
          type: 'ENTER',
          msgId,
          source: 'dycast',
          roomId,
          timestamp: now,
          user: makeUser(),
          enterAction: entryCheck.enterAction,
          enterTipType: asOptionalNonNegInt(rawRec.enterTipType ?? rawRec.userEnterTipType),
          currentViewerCount: rawRoom?.audienceCount
            ? asPositiveInt(rawRoom.audienceCount, 0) || undefined
            : undefined,
        };
      }

      case 'WebcastChatMessage':
      case 'WebcastEmojiChatMessage': {
        let content = asOptionalTrimmedString(msg.content, 512);
        if (!content && Array.isArray(rawRec.rtfContent)) {
          const joined = rawRec.rtfContent
            .map((part) => (isPlainObject(part) && typeof part.text === 'string' ? part.text : ''))
            .join('')
            .trim();
          content = joined ? joined.slice(0, 512) : undefined;
        }
        if (!content) return null;
        return {
          type: 'CHAT',
          msgId,
          source: 'dycast',
          roomId,
          timestamp: now,
          user: makeUser(),
          content,
        };
      }

      case 'WebcastLikeMessage': {
        const rawText = typeof msg.content === 'string' ? msg.content : '';
        const match = rawText.match(/\((\d+)\)/);
        const count = match ? asPositiveInt(match[1], 1) : 1;
        const total = rawRoom?.likeCount
          ? asPositiveInt(rawRoom.likeCount, 0) || undefined
          : undefined;
        return {
          type: 'LIKE',
          msgId,
          source: 'dycast',
          roomId,
          timestamp: now,
          user: makeUser(),
          count,
          total,
        };
      }

      case 'WebcastGiftMessage': {
        if (!isPlainObject(msg.gift)) return null;
        const rawGift = msg.gift as Record<string, unknown>;
        const user = makeUser();
        const giftName = asOptionalTrimmedString(rawGift.name, 64) ?? '礼物';
        const giftId = asStringId(rawGift.id, giftName);
        const userFallback = user.numericUid ?? user.secUid ?? (user.userId || msgId);
        const { key: trackerKey, explicitGroupId, hasExplicitGroup } = buildGiftComboKey(
          roomId ?? 'dycast',
          giftId,
          rawGift.groupId,
          userFallback
        );

        const rawCountVal =
          rawGift.repeatCount ?? rawGift.repeat_count ?? rawGift.count ?? rawGift.comboCount;
        const currCount =
          rawCountVal !== undefined ? (asOptionalNonNegInt(rawCountVal) ?? 0) : 1;
        if (currCount <= 0) return null;
        const groupCount = asPositiveInt(
          rawGift.groupCount ?? rawGift.group_count ?? rawRec.groupCount ?? rawRec.group_count,
          1
        );
        const repeatEnd = isTruthyFlag(rawGift.repeatEnd);
        const delta = this.giftTracker.computeDelta(
          trackerKey,
          currCount,
          repeatEnd,
          now,
          groupCount,
          hasExplicitGroup
        );
        if (delta === null || delta <= 0) {
          return null;
        }

        const rawDiamonds = Number(rawGift.price ?? 0);
        const diamondCount =
          Number.isFinite(rawDiamonds) && rawDiamonds > 0
            ? Math.floor(rawDiamonds)
            : lookupKnownGiftDiamonds(giftName);

        return {
          type: 'GIFT',
          msgId,
          source: 'dycast',
          roomId,
          timestamp: now,
          user,
          giftId,
          giftName,
          giftIcon: sanitizeHttpUrl(rawGift.icon),
          count: delta,
          groupCount,
          diamondCount,
          totalDiamonds: diamondCount * delta,
          giftType: asOptionalNonNegInt(rawGift.type),
          fanTicketCount: asOptionalNonNegInt(rawGift.fanTicketCount ?? rawRec.fanTicketCount),
          groupId: explicitGroupId,
          combo: !repeatEnd,
        };
      }

      case 'WebcastSocialMessage': {
        const rawSocial = isPlainObject(msg.social)
          ? (msg.social as Record<string, unknown>)
          : undefined;
        const action = Number(rawSocial?.action ?? 0);
        if (action === 1) {
          return {
            type: 'FOLLOW',
            msgId,
            source: 'dycast',
            roomId,
            timestamp: now,
            user: makeUser(),
          };
        }
        if (action === 3) {
          return {
            type: 'SHARE',
            msgId,
            source: 'dycast',
            roomId,
            timestamp: now,
            user: makeUser(),
          };
        }
        return null;
      }

      case 'WebcastFansclubMessage': {
        const fcText = typeof msg.content === 'string' ? msg.content : '';
        const action = fcText.includes('升级') ? 'UPGRADE' : 'JOIN';
        const lvlMatch = /(\d+)级/.exec(fcText);
        const level = lvlMatch ? asPositiveInt(lvlMatch[1], 1) : 1;
        const baseUser = makeUser();
        return {
          type: 'FANSCLUB',
          msgId,
          source: 'dycast',
          roomId,
          timestamp: now,
          user: {
            ...baseUser,
            fansClubLevel: baseUser.fansClubLevel ?? level,
            fansClubStatus: 1,
          },
          level,
          action,
        };
      }

      case 'WebcastRoomUserSeqMessage':
      case 'WebcastRoomStatsMessage': {
        const onlineViewers = asPositiveInt(rawRoom?.audienceCount, 0);
        if (onlineViewers <= 0) return null;
        return {
          type: 'ROOM_STATS',
          msgId,
          source: 'dycast',
          roomId,
          timestamp: now,
          onlineViewers,
          totalViewers: rawRoom?.totalUserCount
            ? asPositiveInt(rawRoom.totalUserCount, 0) || undefined
            : undefined,
        };
      }

      case 'WebcastControlMessage':
        return {
          type: 'LIVE_STATUS',
          msgId,
          source: 'dycast',
          roomId,
          timestamp: now,
          status: 'ENDED',
        };

      default:
        return null;
    }
  }
}

let ingestSeq = 0;

/**
 * Validates and normalizes an already-structured `LiveEvent` payload (from HTTP ingest or WS bridge).
 * Rejects malformed `user`, non-string `content`/`giftName`, or non-`http(s):` URLs cleanly.
 */
export function sanitizeNormalizedLiveEvent(item: unknown, now = Date.now()): LiveEvent | null {
  if (!isPlainObject(item)) return null;
  if (typeof item.type !== 'string' || !VALID_LIVE_EVENT_TYPES.has(item.type)) return null;

  ingestSeq += 1;
  const msgId = asStringId(item.msgId, `ingest_${now}_${ingestSeq}`);
  const source: LiveEventSource =
    typeof item.source === 'string' && VALID_LIVE_EVENT_SOURCES.has(item.source as LiveEventSource)
      ? (item.source as LiveEventSource)
      : 'webhook';
  const roomId = asOptionalTrimmedString(item.roomId, 64);
  const timestamp =
    typeof item.timestamp === 'number' && Number.isFinite(item.timestamp) && item.timestamp > 0
      ? item.timestamp
      : now;

  if (item.type === 'ROOM_STATS') {
    const onlineViewers = asPositiveInt(item.onlineViewers, 0);
    if (onlineViewers <= 0) return null;
    const totalViewers =
      item.totalViewers !== undefined
        ? asPositiveInt(item.totalViewers, 0) || undefined
        : undefined;
    return {
      type: 'ROOM_STATS',
      msgId,
      source,
      roomId,
      timestamp,
      onlineViewers,
      totalViewers,
    };
  }

  if (item.type === 'LIVE_STATUS') {
    if (
      typeof item.status !== 'string' ||
      !VALID_LIVE_STATUSES.has(item.status as 'ONLINE' | 'OFFLINE' | 'ENDED' | 'UNKNOWN')
    ) {
      return null;
    }
    return {
      type: 'LIVE_STATUS',
      msgId,
      source,
      roomId,
      timestamp,
      status: item.status as 'ONLINE' | 'OFFLINE' | 'ENDED' | 'UNKNOWN',
      title: asOptionalTrimmedString(item.title, 200),
    };
  }

  // All remaining event types require a valid `user` object with string identity/display fields
  if (!isPlainObject(item.user)) return null;
  const u = item.user;
  if (u.userId !== undefined && typeof u.userId !== 'string') return null;
  if (u.nickname !== undefined && typeof u.nickname !== 'string') return null;
  if (u.numericUid !== undefined && typeof u.numericUid !== 'string') return null;
  if (u.secUid !== undefined && typeof u.secUid !== 'string') return null;

  const rawUserId = typeof u.userId === 'string' ? u.userId.trim() : '';
  const numericUid =
    asOptionalTrimmedString(u.numericUid, 32) ||
    (NUMERIC_UID_RE.test(rawUserId) ? rawUserId : undefined);
  const secUid =
    asOptionalTrimmedString(u.secUid, 128) ||
    (rawUserId.startsWith('MS4w') ? rawUserId : undefined);
  const userId = rawUserId || numericUid || secUid || '';
  const nickname = asOptionalTrimmedString(u.nickname, 64) ?? '直播间观众';
  const payGrade = asOptionalNonNegInt(u.payGrade ?? u.payLevel);

  const user: LiveUser = {
    userId,
    numericUid,
    secUid,
    nickname,
    avatarUrl: sanitizeHttpUrl(u.avatarUrl),
    gender: parseGender(u.gender),
    followStatus: asOptionalTriState(u.followStatus),
    payGrade,
    payLevel: payGrade,
    fansClubName: asOptionalTrimmedString(u.fansClubName, 32),
    fansClubLevel: asOptionalNonNegInt(u.fansClubLevel),
    fansClubStatus: asOptionalTriState(u.fansClubStatus),
    fansClubAnchorId: asOptionalTrimmedString(u.fansClubAnchorId, 64),
    badges: Array.isArray(u.badges)
      ? u.badges.filter((b): b is string => typeof b === 'string').slice(0, 12)
      : undefined,
    isAnonymous: isTruthyFlag(u.isAnonymous),
    isBot: u.isBot === true,
  };

  switch (item.type) {
    case 'ENTER': {
      const enterAction = asOptionalNonNegInt(item.enterAction);
      if (enterAction !== undefined && enterAction !== 1) return null;
      return {
        type: 'ENTER',
        msgId,
        source,
        roomId,
        timestamp,
        user,
        enterAction: enterAction ?? 1,
        enterTipType: asOptionalNonNegInt(item.enterTipType),
        hasVipEntranceEffect:
          typeof item.hasVipEntranceEffect === 'boolean' ? item.hasVipEntranceEffect : undefined,
        currentViewerCount:
          item.currentViewerCount !== undefined
            ? asPositiveInt(item.currentViewerCount, 0) || undefined
            : undefined,
      };
    }

    case 'CHAT': {
      if (typeof item.content !== 'string') return null;
      const content = item.content.trim().slice(0, 512);
      if (!content) return null;
      return {
        type: 'CHAT',
        msgId,
        source,
        roomId,
        timestamp,
        user,
        content,
      };
    }

    case 'LIKE': {
      const count = asPositiveInt(item.count, 1);
      const total =
        item.total !== undefined ? asPositiveInt(item.total, 0) || undefined : undefined;
      return {
        type: 'LIKE',
        msgId,
        source,
        roomId,
        timestamp,
        user,
        count,
        total,
      };
    }

    case 'GIFT': {
      if (typeof item.giftName !== 'string') return null;
      const giftName = item.giftName.trim().slice(0, 64);
      if (!giftName) return null;
      const giftId = asStringId(item.giftId, giftName);
      const count = asPositiveInt(item.count, 1);
      const groupCount = asOptionalNonNegInt(item.groupCount);
      const rawDiamond = asOptionalNonNegInt(item.diamondCount);
      const diamondCount =
        rawDiamond !== undefined && rawDiamond > 0
          ? rawDiamond
          : lookupKnownGiftDiamonds(giftName);
      const rawTotal = asOptionalNonNegInt(item.totalDiamonds);
      const totalDiamonds =
        rawTotal !== undefined && rawTotal > 0 ? rawTotal : diamondCount * count;
      const rawGroupId = asStringId(item.groupId, '');
      const groupId = rawGroupId && rawGroupId !== '0' ? rawGroupId : undefined;
      return {
        type: 'GIFT',
        msgId,
        source,
        roomId,
        timestamp,
        user,
        giftId,
        giftName,
        giftIcon: sanitizeHttpUrl(item.giftIcon),
        count,
        groupCount: groupCount && groupCount > 0 ? groupCount : undefined,
        diamondCount,
        totalDiamonds,
        giftType: asOptionalNonNegInt(item.giftType),
        fanTicketCount: asOptionalNonNegInt(item.fanTicketCount),
        groupId,
        combo: typeof item.combo === 'boolean' ? item.combo : undefined,
      };
    }

    case 'FOLLOW':
      return {
        type: 'FOLLOW',
        msgId,
        source,
        roomId,
        timestamp,
        user,
      };

    case 'SHARE':
      return {
        type: 'SHARE',
        msgId,
        source,
        roomId,
        timestamp,
        user,
      };

    case 'FANSCLUB': {
      const level = asPositiveInt(item.level, 1);
      const action = item.action === 'UPGRADE' ? 'UPGRADE' : 'JOIN';
      return {
        type: 'FANSCLUB',
        msgId,
        source,
        roomId,
        timestamp,
        user,
        level,
        action,
      };
    }

    default:
      return null;
  }
}

export interface ParsedBrowserHeartbeat {
  roomId?: string;
  domObservers: number;
  hookMode: string;
  scriptVersion?: string;
  timestamp: number;
}

export interface ParseHttpIngestStats {
  wsTapEvents: number;
}

export const READY_BRIDGE_HOOK_MODES = new Set<string>([
  'ws',
  'ws+fiber',
  'ws+dom',
  'hybrid',
  'fiber',
]);

/**
 * Returns true when browser-ingest reports an active capture channel
 * (WS tap, React Fiber, Hybrid, or active DOM MutationObservers).
 */
export function isBridgeHookReady(hookMode: string | undefined, domObservers = 0): boolean {
  if (domObservers > 0) return true;
  if (!hookMode) return false;
  return READY_BRIDGE_HOOK_MODES.has(hookMode.trim().toLowerCase());
}

/**
 * Decodes a single `message_type === 'raw_push_frame'` browser-ingest item into canonical
 * `LiveEvent[]` via the zero-dependency Douyin Proto3 + Gzip PushFrame decoder.
 */
export function extractRawPushFrameEvents(
  item: Record<string, unknown>,
  giftTracker: GiftComboTracker,
  now = Date.now()
): LiveEvent[] {
  if (item.message_type !== 'raw_push_frame' || typeof item.payload_b64 !== 'string') {
    return [];
  }
  const fallbackRoomId = asOptionalTrimmedString(item.room_id, 64);
  return decodeDouyinPushFrameBase64(item.payload_b64, now, giftTracker, fallbackRoomId);
}

/**
 * Extracts `message_type === 'heartbeat'` diagnostic items from HTTP `POST /api/bridge/ingest`
 * payloads (single object, array, or `{ events: [...] }` envelope).
 */
export function extractBrowserIngestHeartbeats(
  body: unknown,
  now = Date.now()
): ParsedBrowserHeartbeat[] {
  const rawItems: unknown[] = Array.isArray(body)
    ? body
    : isPlainObject(body) && Array.isArray((body as { events?: unknown }).events)
      ? (body as { events: unknown[] }).events
      : isPlainObject(body)
        ? [body]
        : [];

  const items = rawItems.length > MAX_INGEST_BATCH ? rawItems.slice(0, MAX_INGEST_BATCH) : rawItems;
  const heartbeats: ParsedBrowserHeartbeat[] = [];

  for (const item of items) {
    if (!isPlainObject(item) || item.message_type !== 'heartbeat') continue;
    const raw = item as unknown as BrowserIngestHeartbeat;
    const domObservers = asOptionalNonNegInt(raw.dom_observers ?? raw.domObservers) ?? 0;
    const hookMode =
      asOptionalTrimmedString(raw.hook_mode ?? raw.hookMode, 32)?.toLowerCase() ?? 'none';
    const roomId = asOptionalTrimmedString(raw.room_id, 64);
    const scriptVersion = asOptionalTrimmedString(raw.script_version, 32);
    const ts =
      typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp) && raw.timestamp > 0
        ? raw.timestamp
        : now;
    heartbeats.push({
      roomId,
      domObservers,
      hookMode,
      scriptVersion,
      timestamp: ts,
    });
  }

  return heartbeats;
}

/**
 * Normalizes HTTP `POST /api/bridge/ingest` bodies accepting either already-normalized
 * `LiveEvent` objects or raw `BrowserIngestPayload` objects (single or array),
 * including zero-latency `message_type === 'raw_push_frame'` Douyin Proto3 WS frames.
 * Enforces `MAX_INGEST_BATCH` cap and defensive type checks on every field.
 */
export function parseHttpIngestBody(
  body: unknown,
  giftTracker: GiftComboTracker,
  now = Date.now(),
  stats?: ParseHttpIngestStats
): LiveEvent[] {
  const rawItems: unknown[] = Array.isArray(body)
    ? body
    : isPlainObject(body) && Array.isArray((body as { events?: unknown }).events)
      ? (body as { events: unknown[] }).events
      : isPlainObject(body)
        ? [body]
        : [];

  const items = rawItems.length > MAX_INGEST_BATCH ? rawItems.slice(0, MAX_INGEST_BATCH) : rawItems;
  const events: LiveEvent[] = [];

  for (const item of items) {
    if (!isPlainObject(item)) continue;

    // Case 1: Already a normalized LiveEvent (strictly validated)
    if (typeof item.type === 'string' && VALID_LIVE_EVENT_TYPES.has(item.type)) {
      const normalized = sanitizeNormalizedLiveEvent(item, now);
      if (normalized) {
        events.push(normalized);
      }
      continue;
    }

    // Case 2: Zero-latency raw Douyin WebSocket PushFrame binary payload (base64)
    if (item.message_type === 'raw_push_frame') {
      const decoded = extractRawPushFrameEvents(item, giftTracker, now);
      if (decoded.length > 0) {
        for (const ev of decoded) {
          events.push(ev);
        }
        if (stats) {
          stats.wsTapEvents += decoded.length;
        }
      }
      continue;
    }

    // Case 3: Raw BrowserIngestPayload (Tampermonkey / DOM Fiber)
    if (typeof item.message_type === 'string') {
      const converted = convertBrowserIngestPayload(
        item as unknown as BrowserIngestPayload,
        giftTracker,
        now
      );
      if (converted) events.push(converted);
    }
  }

  return events;
}

function convertBrowserIngestPayload(
  raw: BrowserIngestPayload,
  giftTracker: GiftComboTracker,
  now: number
): LiveEvent | null {
  ingestSeq += 1;
  const msgId = asStringId(raw.msg_id, `browser_${now}_${ingestSeq}`);
  const roomId = asStringId(raw.room_id, '') || undefined;

  if (raw.message_type === 'room_stats') {
    const onlineViewers = asPositiveInt(raw.online_viewers, 0);
    if (onlineViewers <= 0) return null;
    const totalViewers =
      raw.total_viewers !== undefined
        ? asPositiveInt(raw.total_viewers, 0) || undefined
        : undefined;
    return {
      type: 'ROOM_STATS',
      msgId,
      source: 'browser-ingest',
      roomId,
      timestamp: now,
      onlineViewers,
      totalViewers,
    };
  }

  const rawUserId = asStringId(raw.user_id, '');
  const numericUid =
    asStringId(raw.numericUid ?? raw.user_numeric_uid, '') ||
    (NUMERIC_UID_RE.test(rawUserId) ? rawUserId : undefined);
  const secUid =
    asStringId(raw.secUid ?? raw.user_sec_uid, '') ||
    (rawUserId.startsWith('MS4w') ? rawUserId : undefined);

  const rawNick = asOptionalTrimmedString(raw.user_nickName, 64);
  const hasVerifiedIdentity = Boolean(
    (numericUid && NUMERIC_UID_RE.test(numericUid) && !/^0+$/.test(numericUid)) ||
      (secUid && secUid.startsWith('MS4wLjAB') && secUid.length > 8)
  );
  const hasPublicNickname = Boolean(rawNick && !MYSTERY_NICKNAME_RE.test(rawNick));
  const rawAnonymous = isTruthyFlag(raw.isAnonymous ?? raw.user_is_anonymous);
  const rawRec = raw as unknown as Record<string, unknown>;
  const explicitMysteryMan =
    Number(rawRec.mysteryMan ?? rawRec.mystery_man ?? rawRec.user_mystery_man ?? 0) === 2;
  // Defense-in-depth for already-installed v2.1.0 Chrome userscripts where Douyin's
  // `mystery_man === 1` (normal public user) was misclassified as `isAnonymous: true`:
  // clear false-positive `isAnonymous` when payload carries a verified UID/secUid AND
  // a real non-mystery public nickname; otherwise preserve strict `anon:<msgId>` isolation.
  const isAnonymous =
    explicitMysteryMan ||
    (rawAnonymous && !(hasVerifiedIdentity && hasPublicNickname));

  const payGrade = asOptionalNonNegInt(raw.payGrade ?? raw.user_level_value);
  const fansClubLevel = asOptionalNonNegInt(raw.fansClubLevel ?? raw.user_fans_light_level_value);
  const fansClubStatus = asOptionalTriState(raw.fansClubStatus ?? raw.user_fans_light_status);
  const followStatus = asOptionalTriState(
    raw.followStatus ?? raw.user_follow_status,
    rawRec.invalidFollowStatus ?? rawRec.invalid_follow_status
  );

  const user: LiveUser = {
    userId: numericUid ?? secUid ?? rawUserId,
    numericUid: numericUid || undefined,
    secUid: secUid || undefined,
    nickname: rawNick ?? '直播间观众',
    avatarUrl: sanitizeHttpUrl(raw.user_avatar),
    gender: parseGender(raw.user_gender),
    followStatus,
    payGrade,
    payLevel: payGrade,
    fansClubName: asOptionalTrimmedString(raw.user_fans_light_level_name, 32),
    fansClubLevel,
    fansClubStatus,
    fansClubAnchorId: asOptionalTrimmedString(
      raw.fansClubAnchorId ?? raw.user_fans_anchor_id,
      64
    ),
    badges: Array.isArray(raw.user_badges)
      ? raw.user_badges.filter((b): b is string => typeof b === 'string').slice(0, 12)
      : undefined,
    isAnonymous,
    isBot: false,
  };

  switch (raw.message_type) {
    case 'join': {
      const entryCheck = evaluateEntryAction(
        raw.enterAction ?? raw.enter_action,
        rawRec.isSetToAdmin ?? rawRec.is_set_to_admin
      );
      if (entryCheck.skip) {
        return null;
      }
      const onlineViewers = asOptionalNonNegInt(raw.online_viewers ?? rawRec.member_count);
      return {
        type: 'ENTER',
        msgId,
        source: 'browser-ingest',
        roomId,
        timestamp: now,
        user,
        enterAction: entryCheck.enterAction,
        enterTipType: asOptionalNonNegInt(raw.enter_tip_type),
        hasVipEntranceEffect: Boolean(raw.has_vip_entrance || rawRec.is_top_user || rawRec.isTopUser),
        ...(onlineViewers !== undefined && onlineViewers > 0
          ? { currentViewerCount: onlineViewers }
          : {}),
      };
    }

    case 'text': {
      const content = asOptionalTrimmedString(raw.content, 512);
      if (!content) return null;
      return {
        type: 'CHAT',
        msgId,
        source: 'browser-ingest',
        roomId,
        timestamp: now,
        user,
        content,
      };
    }

    case 'like': {
      const descStr =
        typeof raw.message_describe === 'string'
          ? raw.message_describe
          : typeof raw.content === 'string'
            ? raw.content
            : '';
      const likeFromDesc = descStr.match(/(\d+)/);
      const count =
        raw.like_count !== undefined
          ? asPositiveInt(raw.like_count, 1)
          : likeFromDesc
            ? asPositiveInt(likeFromDesc[1], 1)
            : 1;
      return {
        type: 'LIKE',
        msgId,
        source: 'browser-ingest',
        roomId,
        timestamp: now,
        user,
        count,
      };
    }

    case 'gift': {
      const giftName = asOptionalTrimmedString(raw.gift_name, 64) ?? '礼物';
      const giftId = asStringId(raw.gift_id, giftName);
      const rawCount = asPositiveInt(raw.gift_combo_count ?? raw.gift_total_count, 1);
      const groupCount = asPositiveInt(raw.groupCount ?? raw.gift_group_count, 1);
      const repeatEnd = isTruthyFlag(raw.gift_repeat_end);
      const userFallback = user.numericUid ?? user.secUid ?? (user.userId || msgId);
      const { key, explicitGroupId, hasExplicitGroup } = buildGiftComboKey(
        roomId ?? 'browser',
        giftId,
        raw.gift_group_id,
        userFallback
      );

      const delta = giftTracker.computeDelta(
        key,
        rawCount,
        repeatEnd,
        now,
        groupCount,
        hasExplicitGroup
      );
      if (delta === null || delta <= 0) return null;
      const count = delta;

      const rawDiamonds = Number(raw.gift_diamond_count ?? 0);
      const diamondCount =
        Number.isFinite(rawDiamonds) && rawDiamonds > 0
          ? Math.floor(rawDiamonds)
          : lookupKnownGiftDiamonds(giftName);

      return {
        type: 'GIFT',
        msgId,
        source: 'browser-ingest',
        roomId,
        timestamp: now,
        user,
        giftId,
        giftName,
        giftIcon: sanitizeHttpUrl(raw.gift_icon),
        count,
        groupCount,
        diamondCount,
        totalDiamonds: diamondCount * count,
        giftType: asOptionalNonNegInt(raw.gift_type),
        fanTicketCount: asOptionalNonNegInt(raw.gift_fan_ticket_count),
        groupId: explicitGroupId,
        combo: !repeatEnd,
      };
    }

    case 'follow':
      return {
        type: 'FOLLOW',
        msgId,
        source: 'browser-ingest',
        roomId,
        timestamp: now,
        user,
      };

    case 'share':
      return {
        type: 'SHARE',
        msgId,
        source: 'browser-ingest',
        roomId,
        timestamp: now,
        user,
      };

    case 'fansclub': {
      const level = asPositiveInt(raw.fansclub_level ?? raw.user_fans_light_level_value, 1);
      const action = raw.fansclub_action === 'UPGRADE' ? 'UPGRADE' : 'JOIN';
      return {
        type: 'FANSCLUB',
        msgId,
        source: 'browser-ingest',
        roomId,
        timestamp: now,
        user: {
          ...user,
          fansClubLevel: user.fansClubLevel ?? level,
          fansClubStatus: 1,
        },
        level,
        action,
      };
    }

    default:
      return null;
  }
}
