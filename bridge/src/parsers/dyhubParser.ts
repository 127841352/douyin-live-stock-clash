/**
 * Pure parser for `ymstar/dyhub` (ws://127.0.0.1:8757/ws?roomId=...).
 *
 * Verified against `src/types/events.ts`, `normalizer.ts`, `wsServer.ts`:
 * - Control frames start with `__` (`__hello`, `__connecting`, `__connected`, `__error`).
 * - Unified `DanmakuEvent` business frames: `chat`, `member`, `like`, `gift`,
 *   `follow` (action 1=follow, 3=share), `share`, `fansclub`, `room`, `roomStatus`.
 * - Unlocks dual-ID (`numericUid` + `secUid`), `followStatus`, `fansClub.status` (1=lit / 2=grey),
 *   `fansClub.anchorId`, `payGrade`, `badges` (`V`/`V年` -> `isRoomMember`, `房管` -> `isAdmin`),
 *   and `isAnonymous` (`anon:${msgId}` isolation).
 * - Raw gift frames carry `repeatCount`/`comboCount`/`groupCount`/`groupId`/`repeatEnd`
 *   -> normalized via `GiftTracker` (with `repeatEnd` packet-loss catch-up & `groupCount` multiplication).
 */

import type { DyhubEventFrame, LiveEvent, LiveUser } from '@livestock/shared';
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

export type DyhubControlType =
  | '__hello'
  | '__connecting'
  | '__connected'
  | '__error';

export interface DyhubControlFrame {
  type: DyhubControlType | string;
  roomId?: string;
  error?: string;
  room?: Record<string, unknown>;
  types?: string[];
  ts?: number;
}

export interface DyhubParseResult {
  control?: DyhubControlFrame;
  event: LiveEvent | null;
}

export interface DyhubParseOptions {
  giftTracker?: GiftTracker;
  deduplicator?: MsgDeduplicator;
  defaultRoomId?: string;
  now?: number;
}

const SOURCE = 'dyhub' as const;

function parseDyhubUser(rawUser: unknown, msgId: string): LiveUser {
  const u = isRecord(rawUser) ? rawUser : {};

  const numericUid = toNumericUid(u.id);
  const secUid = toSecUid(u.secUid ?? u.sec_uid);
  const shortId =
    toValidId(u.shortId ?? u.short_id ?? u.displayId ?? u.display_id) ||
    undefined;
  const fallbackRawId = !numericUid ? toValidId(u.id) : '';

  const explicitAnonymous =
    isTruthyFlag(u.isAnonymous ?? u.is_anonymous) ||
    isMysteryManFlag(u.mysteryMan ?? u.mystery_man);
  const hasIdentity = Boolean(numericUid || secUid || shortId || fallbackRawId);
  const userId =
    numericUid ||
    secUid ||
    shortId ||
    fallbackRawId ||
    makeAnonymousUserId(msgId);
  const isAnonymous = explicitAnonymous || !hasIdentity;

  const nickname =
    typeof u.nickname === 'string' && u.nickname.trim().length > 0
      ? u.nickname.trim()
      : ANONYMOUS_FALLBACK_NICKNAME;
  const avatarUrl = normalizeUrl(u.avatar);
  const gender = normalizeGender(u.gender);
  const followInfo = isRecord(u.followInfo ?? u.follow_info)
    ? ((u.followInfo ?? u.follow_info) as Record<string, unknown>)
    : undefined;
  const followStatus = normalizeFollowStatus(
    followInfo?.followStatus ??
      followInfo?.follow_status ??
      u.followStatus ??
      u.follow_status,
    followInfo?.invalidFollowStatus ?? followInfo?.invalid_follow_status
  );
  const payGrade = toOptionalNonNegInt(u.payGrade ?? u.payLevel);

  const fansClub = isRecord(u.fansClub) ? u.fansClub : undefined;
  const fansClubName =
    typeof fansClub?.name === 'string' && fansClub.name.trim().length > 0
      ? fansClub.name.trim()
      : typeof fansClub?.clubName === 'string' &&
          fansClub.clubName.trim().length > 0
        ? fansClub.clubName.trim()
        : undefined;
  const fansClubLevel = toOptionalNonNegInt(fansClub?.level);
  const fansClubStatus = normalizeFansClubStatus(
    fansClub?.status ?? fansClub?.userFansClubStatus
  );
  const fansClubAnchorId =
    toValidId(fansClub?.anchorId ?? fansClub?.anchor_id) || undefined;

  const badgeInfo = analyzeBadgeLabels(u.badges);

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
  if (badgeInfo.isRoomMember) user.isRoomMember = true;
  if (isAnonymous) user.isAnonymous = true;
  if (badgeInfo.isAdmin || u.isAdmin === true) user.isAdmin = true;
  if (typeof u.isAnchor === 'boolean') user.isAnchor = u.isAnchor;

  return user;
}

function mapRoomStatus(
  rawStatus: unknown
): 'ONLINE' | 'OFFLINE' | 'ENDED' | 'UNKNOWN' {
  if (typeof rawStatus === 'number') {
    if (rawStatus === 2) return 'ONLINE';
    if (rawStatus === 4) return 'ENDED';
    if (rawStatus === 1 || rawStatus === 3) return 'OFFLINE';
    return 'UNKNOWN';
  }
  if (typeof rawStatus === 'string') {
    const s = rawStatus.trim().toLowerCase();
    if (s === 'online' || s === 'live' || s === 'living' || s === '2') {
      return 'ONLINE';
    }
    if (s === 'offline' || s === 'not_live') return 'OFFLINE';
    if (s === 'ended' || s === 'end' || s === 'closed' || s === '4') {
      return 'ENDED';
    }
  }
  return 'UNKNOWN';
}

export function parseDyhubFrame(
  raw: string | DyhubEventFrame,
  options?: DyhubParseOptions
): DyhubParseResult {
  const now = options?.now ?? Date.now();
  const parsed = typeof raw === 'string' ? safeJsonParse<unknown>(raw) : raw;
  if (!isRecord(parsed)) return { event: null };

  const frameType = typeof parsed.type === 'string' ? parsed.type : '';
  if (!frameType) return { event: null };

  const roomId = toIdString(parsed.roomId) || options?.defaultRoomId || undefined;

  // Control frames: __hello, __connecting, __connected, __error
  if (frameType.startsWith('__')) {
    const control: DyhubControlFrame = {
      type: frameType,
      ...(roomId !== undefined ? { roomId } : {}),
      ...(typeof parsed.error === 'string' ? { error: parsed.error } : {}),
      ...(isRecord(parsed.room) ? { room: parsed.room } : {}),
      ...(Array.isArray(parsed.types)
        ? { types: parsed.types.filter((t): t is string => typeof t === 'string') }
        : {}),
      ...(typeof parsed.ts === 'number' ? { ts: parsed.ts } : {}),
    };
    return { control, event: null };
  }

  const ts = normalizeTimestamp(parsed.ts, now);
  const rawId = toIdString(parsed.id);
  const msgId = rawId || makeSyntheticMsgId('dyhub', now, frameType);

  if (rawId && options?.deduplicator) {
    if (options.deduplicator.isDuplicate(SOURCE, rawId, now)) {
      return { event: null };
    }
  }

  const data = isRecord(parsed.data) ? parsed.data : {};

  switch (frameType) {
    case 'chat': {
      const content =
        typeof data.content === 'string' ? data.content.trim() : '';
      if (!content) return { event: null };
      return {
        event: {
          type: 'CHAT',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: ts,
          user: parseDyhubUser(parsed.user, msgId),
          content,
        },
      };
    }

    case 'member': {
      const entryCheck = evaluateMemberEntryAction(
        data.action ?? data.enterAction,
        data.isSetToAdmin ?? data.is_set_to_admin
      );
      if (entryCheck.skip) return { event: null };

      const currentViewerCount = toOptionalNonNegInt(
        data.memberCount ?? data.count
      );
      const enterTipType = toOptionalNonNegInt(
        data.enterTipType ?? data.userEnterTipType ?? data.enterType
      );
      const isTopUser =
        typeof data.isTopUser === 'boolean' ? data.isTopUser : undefined;
      const hasVipEntranceEffect = Boolean(
        data.effectConfig || data.enterEffectConfig || isTopUser
      );

      return {
        event: {
          type: 'ENTER',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: ts,
          user: parseDyhubUser(parsed.user, msgId),
          ...(currentViewerCount !== undefined ? { currentViewerCount } : {}),
          ...(entryCheck.enterAction !== undefined
            ? { enterAction: entryCheck.enterAction }
            : {}),
          ...(enterTipType !== undefined ? { enterTipType } : {}),
          ...(hasVipEntranceEffect ? { hasVipEntranceEffect: true } : {}),
          ...(isTopUser !== undefined ? { isTopUser } : {}),
        },
      };
    }

    case 'like': {
      const count = toPositiveInt(data.count, 1);
      const total = toOptionalNonNegInt(data.total);
      return {
        event: {
          type: 'LIKE',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: ts,
          user: parseDyhubUser(parsed.user, msgId),
          count,
          ...(total !== undefined ? { total } : {}),
        },
      };
    }

    case 'gift': {
      const user = parseDyhubUser(parsed.user, msgId);
      const giftName =
        typeof data.giftName === 'string' && data.giftName.trim().length > 0
          ? data.giftName.trim()
          : '未知礼物';
      const giftId = toIdString(data.giftId) || giftName;
      const giftIcon = normalizeUrl(data.giftIcon);
      const rawDiamond = toNonNegInt(data.diamondCount, 0);
      const diamondCount =
        rawDiamond > 0 ? rawDiamond : lookupGiftDiamonds(giftName);

      const rawGroupCount = toOptionalPositiveInt(
        data.groupCount ?? data.group_count
      );
      const effectiveGroupCount = Math.max(1, rawGroupCount ?? 1);
      const currentCount =
        toOptionalPositiveInt(data.repeatCount) ??
        toOptionalPositiveInt(data.comboCount) ??
        toOptionalPositiveInt(data.totalCount) ??
        1;

      const groupId = toValidId(data.groupId) || undefined;
      const repeatEnd = data.repeatEnd as boolean | number | string | undefined;

      const delta = options?.giftTracker
        ? options.giftTracker.computeDelta({
            roomId,
            giftId,
            groupId,
            userId: user.userId,
            currentCount,
            groupCount: rawGroupCount,
            repeatEnd,
            now,
          })
        : currentCount > 0
          ? currentCount * effectiveGroupCount
          : null;

      if (delta === null || delta <= 0) {
        return { event: null };
      }

      const combo = typeof data.combo === 'boolean' ? data.combo : undefined;
      const giftType = toOptionalNonNegInt(data.giftType ?? data.type);
      const sendType = toOptionalNonNegInt(data.sendType);
      const fanTicketCount = toOptionalNonNegInt(data.fanTicketCount);

      return {
        event: {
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
          ...(combo !== undefined ? { combo } : {}),
        },
      };
    }

    case 'follow': {
      const action = Number(data.action ?? 1);
      if (action === 3) {
        return {
          event: {
            type: 'SHARE',
            msgId,
            source: SOURCE,
            roomId,
            timestamp: ts,
            user: parseDyhubUser(parsed.user, msgId),
          },
        };
      }
      if (action === 2) {
        return { event: null }; // unfollow ignored
      }
      return {
        event: {
          type: 'FOLLOW',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: ts,
          user: parseDyhubUser(parsed.user, msgId),
        },
      };
    }

    case 'share': {
      return {
        event: {
          type: 'SHARE',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: ts,
          user: parseDyhubUser(parsed.user, msgId),
        },
      };
    }

    case 'fansclub': {
      const user = parseDyhubUser(parsed.user, msgId);
      const level = toPositiveInt(data.level ?? user.fansClubLevel, 1);
      const rawAction = data.action ?? data.type;
      const action =
        rawAction === 'upgrade' || rawAction === 'UPGRADE' || Number(rawAction) === 1
          ? 'UPGRADE'
          : 'JOIN';
      return {
        event: {
          type: 'FANSCLUB',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: ts,
          user,
          level,
          action,
        },
      };
    }

    case 'room': {
      const onlineViewers = toNonNegInt(
        data.total ?? data.onlineUserCount ?? data.audienceCount,
        0
      );
      const totalViewers = toOptionalNonNegInt(
        data.totalUser ?? data.totalUserCount
      );
      return {
        event: {
          type: 'ROOM_STATS',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: ts,
          onlineViewers,
          ...(totalViewers !== undefined ? { totalViewers } : {}),
        },
      };
    }

    case 'roomStatus': {
      const status = mapRoomStatus(data.status ?? data.state);
      const title =
        typeof data.title === 'string' && data.title.trim()
          ? data.title.trim()
          : undefined;
      return {
        event: {
          type: 'LIVE_STATUS',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: ts,
          status,
          ...(title !== undefined ? { title } : {}),
        },
      };
    }

    default:
      return { event: null };
  }
}
