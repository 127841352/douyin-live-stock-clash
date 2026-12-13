/**
 * Shared pure utilities for Douyin wire protocol parsers (V2).
 *
 * CRITICAL: Preserves 64-bit snowflake IDs as strings during JSON.parse using
 * ES2024 JSON.parse reviver `context.source` so large numeric IDs like
 * `7451234567890123456` are never truncated by JS IEEE-754 floats.
 */

import { DEFAULT_ANONYMOUS_NAME, lookupKnownGift } from '@livestock/shared';

const LARGE_INT_SOURCE_RE = /^-?\d{16,}$/;
const ID_KEY_HINT_RE =
  /(?:^|_)(?:id|uid|msg_?id|room_?id|web_?room_?id|group_?id|gift_?id|user_?id|short_?id|unique_?id|sec_?uid|numeric_?uid|anchor_?id|fans_?anchor_?id)$/i;
const POSITIVE_NUMERIC_UID_RE = /^[1-9]\d{0,23}$/;

export const ANONYMOUS_FALLBACK_NICKNAME = DEFAULT_ANONYMOUS_NAME;

interface JsonReviverContext {
  source?: string;
}

type SourceAwareReviver = (
  key: string,
  value: unknown,
  context?: JsonReviverContext
) => unknown;

/**
 * Safely parses JSON while preserving 64-bit integer literals (>= 16 digits)
 * and known ID keys as exact strings so IEEE-754 float precision loss never happens.
 */
export function safeJsonParse<T = unknown>(raw: string): T | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const reviver: SourceAwareReviver = (key, value, context) => {
      if (typeof value === 'number' && context && typeof context.source === 'string') {
        const src = context.source;
        if (
          LARGE_INT_SOURCE_RE.test(src) ||
          (ID_KEY_HINT_RE.test(key) && /^-?\d+$/.test(src))
        ) {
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
 * Coerces any ID value (string, number, bigint) to a trimmed string without
 * ever converting strings into JS numbers.
 */
export function toIdString(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value).toString();
  }
  return '';
}

/**
 * Returns a non-empty, non-zero, non-'unknown' identity string.
 */
export function toValidId(value: unknown): string {
  const s = toIdString(value);
  if (!s) return '';
  if (/^0+$/.test(s) || s === '-1') return '';
  if (s.toLowerCase() === 'unknown') return '';
  return s;
}

/**
 * Extracts a valid positive 64-bit numeric Douyin UID string (rejects '0', non-digits, 'unknown').
 */
export function toNumericUid(value: unknown): string | undefined {
  const id = toValidId(value);
  return POSITIVE_NUMERIC_UID_RE.test(id) ? id : undefined;
}

/**
 * Extracts a valid non-empty Douyin sec_uid string.
 */
export function toSecUid(value: unknown): string | undefined {
  const id = toValidId(value);
  return id.length > 0 ? id : undefined;
}

/**
 * Builds an isolated per-message anonymous viewer ID (`anon:${msgId}`)
 * so anonymous/mystery viewers NEVER collide into a shared `'unknown'` wallet.
 */
export function makeAnonymousUserId(msgId: string): string {
  const clean = msgId.trim();
  return `anon:${clean || String(Date.now())}`;
}

export function toNonNegInt(value: unknown, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/,/g, '');
    if (!cleaned) return fallback;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
  }
  return fallback;
}

export function toPositiveInt(value: unknown, fallback = 1): number {
  const n = toNonNegInt(value, 0);
  return n > 0 ? n : fallback;
}

export function toOptionalNonNegInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/,/g, '');
    if (!cleaned) return undefined;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : undefined;
  }
  return undefined;
}

export function toOptionalPositiveInt(value: unknown): number | undefined {
  const n = toOptionalNonNegInt(value);
  return n !== undefined && n > 0 ? n : undefined;
}

export function isTruthyFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    return v === 'true' || v === '1';
  }
  return false;
}

/**
 * Evaluates Douyin Webcast Protobuf `User.mystery_man` (`mysteryMan`) enum:
 * `1` = normal public user, `2` = actual mystery man (`神秘人`).
 * Returns `true` ONLY when enum value equals `2`.
 */
export function isMysteryManFlag(value: unknown): boolean {
  return toNonNegInt(value, 0) === 2;
}

export function normalizeGender(value: unknown): 0 | 1 | 2 | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') {
    if (value === 1) return 1;
    if (value === 2) return 2;
    if (value === 0) return 0;
    return undefined;
  }
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === '1' || v === '男' || v === 'male' || v === 'm') return 1;
    if (v === '2' || v === '女' || v === 'female' || v === 'f') return 2;
    if (v === '0' || v === '未知' || v === 'unknown') return 0;
  }
  return undefined;
}

/**
 * Normalizes Douyin follow status (`0=none, 1=following, 2=mutual`).
 * Filters `-1` (missing in DouyinBarrageGrab), booleans, whitespace-only strings,
 * and returns `undefined` when `invalidFlag` is true so unknown follow status is
 * NEVER coerced to `0`.
 */
export function normalizeFollowStatus(
  value: unknown,
  invalidFlag?: unknown
): 0 | 1 | 2 | undefined {
  if (isTruthyFlag(invalidFlag)) return undefined;
  if (typeof value === 'number') {
    if (value === 0) return 0;
    if (value === 1) return 1;
    if (value === 2) return 2;
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '0') return 0;
    if (trimmed === '1') return 1;
    if (trimmed === '2') return 2;
    return undefined;
  }
  return undefined;
}

/**
 * Normalizes Douyin fansclub badge status (`0=none, 1=lit/active, 2=grey/inactive`).
 */
export function normalizeFansClubStatus(value: unknown): 0 | 1 | 2 | undefined {
  if (typeof value === 'number') {
    if (value === 0) return 0;
    if (value === 1) return 1;
    if (value === 2) return 2;
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '0') return 0;
    if (trimmed === '1') return 1;
    if (trimmed === '2') return 2;
    return undefined;
  }
  return undefined;
}

/**
 * Evaluates a `WebcastMemberMessage` action + `is_set_to_admin` flag.
 * Returns `{ skip: true }` for non-entry management packets (e.g. `action === 7` admin promotion
 * or `is_set_to_admin === true`), and `{ skip: false, enterAction }` for genuine entries.
 */
export function evaluateMemberEntryAction(
  rawAction: unknown,
  isSetToAdmin?: unknown
): { skip: boolean; enterAction?: number } {
  if (isTruthyFlag(isSetToAdmin)) {
    return { skip: true };
  }
  if (rawAction === undefined || rawAction === null || rawAction === '') {
    return { skip: false };
  }
  const n = Number(rawAction);
  if (!Number.isFinite(n)) {
    return { skip: false };
  }
  const actionInt = Math.trunc(n);
  if (actionInt === 1) {
    return { skip: false, enterAction: 1 };
  }
  if (actionInt === 0) {
    // Proto3 default 0 when unset — allow entry without setting non-1 enterAction.
    return { skip: false };
  }
  // Non-entry MemberMessage (e.g., action === 7 admin promotion, mute, kick, etc.)
  return { skip: true };
}

export interface ParsedBadgeInfo {
  badges: string[];
  isRoomMember: boolean;
  isAdmin: boolean;
}

/**
 * Analyzes an array of string badge labels (e.g. from `dyhub` `user.badges` or `browserIngest` `user_badges`).
 */
export function analyzeBadgeLabels(rawBadges: unknown): ParsedBadgeInfo {
  const badges: string[] = [];
  const seen = new Set<string>();
  let isRoomMember = false;
  let isAdmin = false;

  if (Array.isArray(rawBadges)) {
    for (const item of rawBadges) {
      if (typeof item !== 'string') continue;
      const label = item.trim();
      if (!label) continue;
      if (!seen.has(label)) {
        seen.add(label);
        badges.push(label);
      }
      if (label === 'V' || label === 'V年' || label.includes('会员')) {
        isRoomMember = true;
      }
      if (label.includes('房管') || label.includes('管理')) {
        isAdmin = true;
      }
    }
  }

  return { badges, isRoomMember, isAdmin };
}

/**
 * Decodes Douyin protobuf `badge_image_list_v2` (field #61) / `badge_image_list` entries.
 * Detects paid monthly/yearly room membership (`image_type === 59` -> "V" / "V年") and admin badges.
 */
export function extractBadgesFromImageList(rawList: unknown): ParsedBadgeInfo {
  const labels: string[] = [];
  let isRoomMember = false;
  let isAdmin = false;

  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (!isRecord(item)) continue;
      const imageType = Number(item.imageType ?? item.image_type ?? -1);
      const content = isRecord(item.content) ? item.content : undefined;
      const altText =
        typeof content?.alternativeText === 'string'
          ? content.alternativeText.trim()
          : typeof content?.alternative_text === 'string'
            ? content.alternative_text.trim()
            : typeof content?.name === 'string'
              ? content.name.trim()
              : '';

      const urls: string[] = [];
      for (const candidate of [
        item.urlListList,
        item.urlList,
        item.url_list_list,
        item.url_list,
      ]) {
        if (Array.isArray(candidate)) {
          for (const u of candidate) {
            if (typeof u === 'string') urls.push(u);
          }
        }
      }

      if (imageType === 59) {
        isRoomMember = true;
        const isYearly =
          altText === 'V年' ||
          urls.some((u) => u.includes('subscribe_new_yearly') || u.includes('yearly'));
        labels.push(altText || (isYearly ? 'V年' : 'V'));
      } else if (altText) {
        labels.push(altText);
      }

      if (altText.includes('房管') || altText.includes('管理')) {
        isAdmin = true;
      }
    }
  }

  const analyzed = analyzeBadgeLabels(labels);
  return {
    badges: analyzed.badges,
    isRoomMember: isRoomMember || analyzed.isRoomMember,
    isAdmin: isAdmin || analyzed.isAdmin,
  };
}

/**
 * Normalizes Unix timestamps that occasionally mix seconds (~1e9) and milliseconds (>= 1e12).
 */
export function normalizeTimestamp(rawTs: unknown, fallback: number): number {
  if (typeof rawTs === 'number' && Number.isFinite(rawTs) && rawTs > 0) {
    return rawTs >= 1_000_000_000 && rawTs < 1_000_000_000_000
      ? Math.trunc(rawTs * 1000)
      : Math.trunc(rawTs);
  }
  return fallback;
}

export function normalizeUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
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
 * Looks up verified 2026 Douyin gift diamond value via `@livestock/shared` `lookupKnownGift`.
 */
export function lookupGiftDiamonds(giftName: string): number {
  if (!giftName) return 1;
  const known = lookupKnownGift(giftName);
  return known ? known.diamonds : 1;
}

export { lookupKnownGift };

let syntheticSeq = 0;

export function makeSyntheticMsgId(
  prefix: string,
  now: number,
  salt?: string
): string {
  syntheticSeq = (syntheticSeq + 1) % 1_000_000;
  return salt
    ? `${prefix}-${now}-${syntheticSeq}-${salt}`
    : `${prefix}-${now}-${syntheticSeq}`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
