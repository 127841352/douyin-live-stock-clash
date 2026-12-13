/**
 * Pure parser for Browser DOM / Tampermonkey React Fiber & `jiansenc/tiktok_barrage_nodejs`
 * HTTP POST payloads (`POST /api/bridge/ingest`).
 *
 * Accepts either a single `BrowserIngestPayload` or a batched `BrowserIngestPayload[]`.
 * Unlocks V2 dual-ID (`numericUid` + `secUid`), `followStatus`, `fansClubLevel`/`fansClubStatus`/
 * `fansClubAnchorId`, `payGrade`, `badges`/`isRoomMember`, `isAnonymous` (`anon:${msgId}` isolation),
 * `enterAction` non-entry filtering, and `GiftTracker` with `repeatEnd` catch-up & `groupCount`.
 */

import type {
  BrowserIngestPayload,
  LiveEvent,
  LiveUser,
} from '@livestock/shared';
import type { GiftTracker, MsgDeduplicator } from '../dedup.js';
import {
  ANONYMOUS_FALLBACK_NICKNAME,
  analyzeBadgeLabels,
  evaluateMemberEntryAction,
  isMysteryManFlag,
  isRecord,
  isTruthyFlag,
  lookupGiftDiamonds,
  makeAnonymousUserId,
  makeSyntheticMsgId,
  normalizeFansClubStatus,
  normalizeFollowStatus,
  normalizeGender,
  normalizeTimestamp,
  normalizeUrl,
  safeJsonParse,
  toIdString,
  toNonNegInt,
  toNumericUid,
  toOptionalNonNegInt,
  toOptionalPositiveInt,
  toPositiveInt,
  toSecUid,
  toValidId,
} from './common.js';

/** BrowserIngestPayload with optional local client timestamp */
export interface ExtendedBrowserIngestPayload extends BrowserIngestPayload {
  timestamp?: number;
}

export interface BrowserIngestParseOptions {
  giftTracker?: GiftTracker;
  deduplicator?: MsgDeduplicator;
  defaultRoomId?: string;
  now?: number;
}

const SOURCE = 'browser-ingest' as const;
const FALLBACK_COUNT_RE = /(\d+)/;

function parseBrowserUser(
  p: ExtendedBrowserIngestPayload & Record<string, unknown>,
  msgId: string
): LiveUser {
  const rawUserId = toValidId(p.user_id);
  const numericUid =
    toNumericUid(p.numericUid ?? p.user_numeric_uid) ??
    toNumericUid(rawUserId);
  const secUid =
    toSecUid(p.secUid ?? p.user_sec_uid) ??
    (rawUserId.startsWith('MS4w') ? rawUserId : undefined);
  const shortId = toValidId(p.shortId ?? p.user_short_id) || undefined;

  const explicitAnonymous =
    isTruthyFlag(p.isAnonymous ?? p.user_is_anonymous) ||
    isMysteryManFlag(p.mysteryMan ?? p.mystery_man ?? p.user_mystery_man);
  const hasIdentity = Boolean(numericUid || secUid || shortId || rawUserId);
  const userId =
    numericUid ||
    secUid ||
    shortId ||
    rawUserId ||
    makeAnonymousUserId(msgId);
  const isAnonymous = explicitAnonymous || !hasIdentity;

  const nickname =
    typeof p.user_nickName === 'string' && p.user_nickName.trim().length > 0
      ? p.user_nickName.trim()
      : ANONYMOUS_FALLBACK_NICKNAME;
  const avatarUrl = normalizeUrl(p.user_avatar);
  const gender = normalizeGender(p.user_gender);
  const followStatus = normalizeFollowStatus(
    p.followStatus ?? p.user_follow_status,
    p.invalidFollowStatus ?? p.invalid_follow_status
  );
  const payGrade = toOptionalNonNegInt(p.payGrade ?? p.user_level_value);

  const fansClubName =
    typeof p.user_fans_light_level_name === 'string' &&
    p.user_fans_light_level_name.trim().length > 0
      ? p.user_fans_light_level_name.trim()
      : undefined;
  const fansClubLevel = toOptionalNonNegInt(
    p.fansClubLevel ?? p.user_fans_light_level_value
  );
  const fansClubStatus = normalizeFansClubStatus(
    p.fansClubStatus ?? p.user_fans_light_status
  );
  const fansClubAnchorId =
    toValidId(p.fansClubAnchorId ?? p.user_fans_anchor_id) || undefined;

  const badgeInfo = analyzeBadgeLabels(p.user_badges ?? p.badges);

  const user: LiveUser = { userId, nickname };
  if (numericUid !== undefined) user.numericUid = numericUid;
  if (secUid !== undefined) user.secUid = secUid;
  if (shortId !== undefined) user.shortId = shortId;
  if (avatarUrl !== undefined) user.avatarUrl = avatarUrl;
  if (gender !== undefined) user.gender = gender;
  if (followStatus !== undefined) user.followStatus = followStatus;
  if (payGrade !== undefined) {
    user.payLevel = payGrade;
    user.payGrade = payGrade;
  }
  if (fansClubName !== undefined) user.fansClubName = fansClubName;
  if (fansClubLevel !== undefined) user.fansClubLevel = fansClubLevel;
  if (fansClubStatus !== undefined) user.fansClubStatus = fansClubStatus;
  if (fansClubAnchorId !== undefined) user.fansClubAnchorId = fansClubAnchorId;
  if (badgeInfo.badges.length > 0) user.badges = badgeInfo.badges;
  if (badgeInfo.isRoomMember || isTruthyFlag(p.isRoomMember ?? p.is_room_member)) {
    user.isRoomMember = true;
  }
  if (isAnonymous) user.isAnonymous = true;
  if (badgeInfo.isAdmin || isTruthyFlag(p.isAdmin ?? p.is_admin)) {
    user.isAdmin = true;
  }
  if (typeof p.isAnchor === 'boolean') user.isAnchor = p.isAnchor;

  return user;
}

function parseSingleBrowserPayload(
  rawItem: unknown,
  options?: BrowserIngestParseOptions
): LiveEvent | null {
  if (!isRecord(rawItem)) return null;
  const p = rawItem as ExtendedBrowserIngestPayload & Record<string, unknown>;
  const msgType = typeof p.message_type === 'string' ? p.message_type.trim() : '';
  if (!msgType) return null;

  const now = options?.now ?? Date.now();
  const ts = normalizeTimestamp(p.timestamp, now);
  const roomId = toIdString(p.room_id) || options?.defaultRoomId || undefined;
  const rawMsgId = toIdString(p.msg_id);
  const msgId = rawMsgId || makeSyntheticMsgId('bi', now, msgType);

  if (rawMsgId && options?.deduplicator) {
    if (options.deduplicator.isDuplicate(SOURCE, rawMsgId, now)) {
      return null;
    }
  }

  switch (msgType) {
    case 'text': {
      const content = typeof p.content === 'string' ? p.content.trim() : '';
      if (!content) return null;
      return {
        type: 'CHAT',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: ts,
        user: parseBrowserUser(p, msgId),
        content,
      };
    }

    case 'join': {
      const entryCheck = evaluateMemberEntryAction(
        p.enterAction ?? p.enter_action,
        p.isSetToAdmin ?? p.is_set_to_admin
      );
      if (entryCheck.skip) return null;

      const currentViewerCount = toOptionalNonNegInt(
        p.online_viewers ?? p.member_count
      );
      const enterTipType = toOptionalNonNegInt(p.enter_tip_type);
      const isTopUser =
        typeof p.is_top_user === 'boolean'
          ? p.is_top_user
          : typeof p.isTopUser === 'boolean'
            ? p.isTopUser
            : undefined;
      const hasVipEntranceEffect = Boolean(
        isTruthyFlag(p.has_vip_entrance) || isTopUser
      );

      return {
        type: 'ENTER',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: ts,
        user: parseBrowserUser(p, msgId),
        ...(currentViewerCount !== undefined ? { currentViewerCount } : {}),
        ...(entryCheck.enterAction !== undefined
          ? { enterAction: entryCheck.enterAction }
          : {}),
        ...(enterTipType !== undefined ? { enterTipType } : {}),
        ...(hasVipEntranceEffect ? { hasVipEntranceEffect: true } : {}),
        ...(isTopUser !== undefined ? { isTopUser } : {}),
      };
    }

    case 'like': {
      let count = toNonNegInt(p.like_count, 0);
      if (count <= 0) {
        const text =
          (typeof p.content === 'string' && p.content) ||
          (typeof p.message_describe === 'string' && p.message_describe) ||
          '';
        const match = FALLBACK_COUNT_RE.exec(text);
        count = match ? toPositiveInt(match[1], 1) : 1;
      }
      return {
        type: 'LIKE',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: ts,
        user: parseBrowserUser(p, msgId),
        count,
      };
    }

    case 'gift': {
      const user = parseBrowserUser(p, msgId);
      const giftName =
        typeof p.gift_name === 'string' && p.gift_name.trim().length > 0
          ? p.gift_name.trim()
          : '未知礼物';
      const giftId = toIdString(p.gift_id) || giftName;
      const giftIcon = normalizeUrl(p.gift_icon);
      const rawDiamond = toNonNegInt(p.gift_diamond_count, 0);
      const diamondCount =
        rawDiamond > 0 ? rawDiamond : lookupGiftDiamonds(giftName);

      const rawGroupCount = toOptionalPositiveInt(
        p.groupCount ?? p.gift_group_count
      );
      const effectiveGroupCount = Math.max(1, rawGroupCount ?? 1);
      const currentCount =
        toOptionalPositiveInt(p.gift_combo_count) ??
        toOptionalPositiveInt(p.gift_total_count) ??
        1;
      const groupId = toValidId(p.gift_group_id) || undefined;

      const delta = options?.giftTracker
        ? options.giftTracker.computeDelta({
            roomId,
            giftId,
            groupId,
            userId: user.userId,
            currentCount,
            groupCount: rawGroupCount,
            repeatEnd: p.gift_repeat_end,
            now,
          })
        : currentCount > 0
          ? currentCount * effectiveGroupCount
          : null;

      if (delta === null || delta <= 0) return null;

      const giftType = toOptionalNonNegInt(p.gift_type);
      const sendType = toOptionalNonNegInt(p.gift_send_type ?? p.send_type);
      const fanTicketCount = toOptionalNonNegInt(p.gift_fan_ticket_count);

      return {
        type: 'GIFT',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: ts,
        user,
        giftId,
        giftName,
        ...(giftIcon !== undefined ? { giftIcon } : {}),
        count: delta,
        ...(rawGroupCount !== undefined ? { groupCount: rawGroupCount } : {}),
        diamondCount,
        totalDiamonds: delta * diamondCount,
        ...(giftType !== undefined ? { giftType } : {}),
        ...(sendType !== undefined ? { sendType } : {}),
        ...(fanTicketCount !== undefined ? { fanTicketCount } : {}),
        ...(groupId !== undefined ? { groupId } : {}),
        combo: currentCount > 1 || Boolean(groupId),
      };
    }

    case 'follow': {
      return {
        type: 'FOLLOW',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: ts,
        user: parseBrowserUser(p, msgId),
      };
    }

    case 'share': {
      return {
        type: 'SHARE',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: ts,
        user: parseBrowserUser(p, msgId),
      };
    }

    case 'fansclub': {
      const user = parseBrowserUser(p, msgId);
      const level = toPositiveInt(
        p.fansclub_level ?? user.fansClubLevel,
        1
      );
      const rawAction =
        typeof p.fansclub_action === 'string'
          ? p.fansclub_action.trim().toUpperCase()
          : '';
      const action = rawAction === 'UPGRADE' ? 'UPGRADE' : 'JOIN';
      return {
        type: 'FANSCLUB',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: ts,
        user,
        level,
        action,
      };
    }

    case 'room_stats': {
      const onlineViewers = toNonNegInt(p.online_viewers, 0);
      const totalViewers = toOptionalNonNegInt(p.total_viewers);
      return {
        type: 'ROOM_STATS',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: ts,
        onlineViewers,
        ...(totalViewers !== undefined ? { totalViewers } : {}),
      };
    }

    case 'heartbeat':
      // Lightweight Chrome userscript liveness frame handled at HTTP ingest layer.
      return null;

    default:
      return null;
  }
}

export function parseBrowserIngest(
  raw:
    | string
    | BrowserIngestPayload
    | BrowserIngestPayload[]
    | ExtendedBrowserIngestPayload
    | ExtendedBrowserIngestPayload[]
    | { events?: Array<BrowserIngestPayload | ExtendedBrowserIngestPayload> },
  options?: BrowserIngestParseOptions
): LiveEvent[] {
  const parsed = typeof raw === 'string' ? safeJsonParse<unknown>(raw) : raw;
  if (parsed === null || parsed === undefined) return [];

  const items = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.events)
      ? parsed.events
      : [parsed];
  const events: LiveEvent[] = [];
  for (const item of items) {
    const evt = parseSingleBrowserPayload(item, options);
    if (evt) events.push(evt);
  }
  return events;
}
