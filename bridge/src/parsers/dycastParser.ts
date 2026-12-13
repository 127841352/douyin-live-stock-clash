/**
 * Pure parser for `skmcj/dycast` (inbound WS relay frames).
 *
 * Verified against `src/core/type.ts`, `dycast.ts`, `IndexView.vue`:
 * - Frame 1 on WS open may be a single `DyLiveInfo` JSON object (NOT an array!).
 * - Subsequent frames are JSON ARRAYS `DyMessage[]` (1..N messages per frame).
 * - `WebcastLikeMessage` embeds incremental count inside `content` as `"为主播点赞了(15)"`
 *   -> extract via `/\((\d+)\)/`.
 * - Upstream `dycast` fills `user.id` with `secUid` (or numeric UID in patched builds);
 *   preserve both `numericUid` and `secUid`, and isolate anonymous/missing IDs as `anon:${msgId}`.
 * - `dycast` relays raw `msgs` BEFORE filtering `gift.repeatEnd` or deduplicating by `id`
 *   -> apply `MsgDeduplicator` (`${method}-${id}`) and `GiftTracker` (with catch-up & `groupCount`)!
 */

import type {
  DycastLiveInfo,
  DycastMessage,
  LiveEvent,
  LiveUser,
} from '@livestock/shared';
import { isTruthyRepeatEnd, type GiftTracker, type MsgDeduplicator } from '../dedup.js';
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

export interface DycastParseOptions {
  giftTracker?: GiftTracker;
  deduplicator?: MsgDeduplicator;
  defaultRoomId?: string;
  now?: number;
}

export interface DycastParseResult {
  liveInfo?: DycastLiveInfo;
  events: LiveEvent[];
}

const SOURCE = 'dycast' as const;
const DYCAST_LIKE_COUNT_RE = /\((\d+)\)/;

function isDycastLiveInfo(obj: Record<string, unknown>): boolean {
  if ('method' in obj && typeof obj.method === 'string') return false;
  return (
    'roomNum' in obj ||
    'roomId' in obj ||
    'uniqueId' in obj ||
    'status' in obj
  );
}

function parseDycastUser(rawUser: unknown, msgId: string): LiveUser {
  const u = isRecord(rawUser) ? rawUser : {};

  const numericUid =
    toNumericUid(u.numericUid ?? u.uid) ?? toNumericUid(u.id);
  const secUid =
    toSecUid(u.secUid ?? u.sec_uid) ??
    (!numericUid ? toSecUid(u.id) : undefined);
  const shortId =
    toValidId(u.shortId ?? u.short_id ?? u.displayId ?? u.display_id) ||
    undefined;

  const explicitAnonymous =
    isTruthyFlag(u.isAnonymous ?? u.is_anonymous) ||
    isMysteryManFlag(u.mysteryMan ?? u.mystery_man);
  const hasIdentity = Boolean(numericUid || secUid || shortId);
  const userId =
    numericUid || secUid || shortId || makeAnonymousUserId(msgId);
  const isAnonymous = explicitAnonymous || !hasIdentity;

  const rawNick = u.name ?? u.nickname ?? u.nickName;
  const nickname =
    typeof rawNick === 'string' && rawNick.trim().length > 0
      ? rawNick.trim()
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
  const payGrade = toOptionalNonNegInt(
    u.payGrade ?? u.payLevel ?? u.pay_level
  );

  const fansClub = isRecord(u.fansClub ?? u.fans_club)
    ? ((u.fansClub ?? u.fans_club) as Record<string, unknown>)
    : undefined;
  const fansData = isRecord(fansClub?.data)
    ? (fansClub.data as Record<string, unknown>)
    : fansClub;
  const rawClubName =
    fansData?.name ?? fansData?.clubName ?? fansData?.club_name;
  const fansClubName =
    typeof rawClubName === 'string' && rawClubName.trim().length > 0
      ? rawClubName.trim()
      : undefined;
  const fansClubLevel = toOptionalNonNegInt(
    fansData?.level ?? u.fansClubLevel
  );
  const fansClubStatus = normalizeFansClubStatus(
    fansData?.status ??
      fansData?.userFansClubStatus ??
      fansData?.user_fans_club_status ??
      u.fansClubStatus
  );
  const fansClubAnchorId =
    toValidId(fansData?.anchorId ?? fansData?.anchor_id ?? u.fansClubAnchorId) ||
    undefined;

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

function extractChatText(msg: DycastMessage & Record<string, unknown>): string {
  if (typeof msg.content === 'string' && msg.content.trim().length > 0) {
    return msg.content.trim();
  }
  const rtf = msg.rtfContent;
  if (Array.isArray(rtf)) {
    const joined = rtf
      .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim();
    if (joined) return joined;
  }
  return '';
}

function mapDycastStatus(
  status: unknown
): 'ONLINE' | 'OFFLINE' | 'ENDED' | 'UNKNOWN' {
  const n = Number(status);
  if (n === 2) return 'ONLINE';
  if (n === 4) return 'ENDED';
  if (n === 1 || n === 3) return 'OFFLINE';
  return 'UNKNOWN';
}

export function extractDycastLikeCount(content: unknown): number {
  if (typeof content !== 'string') return 1;
  const match = DYCAST_LIKE_COUNT_RE.exec(content);
  if (!match) return 1;
  return toPositiveInt(match[1], 1);
}

export function parseDycastFrame(
  raw: string | DycastLiveInfo | DycastMessage | DycastMessage[],
  options?: DycastParseOptions
): DycastParseResult {
  const now = options?.now ?? Date.now();
  const parsed = typeof raw === 'string' ? safeJsonParse<unknown>(raw) : raw;
  if (parsed === null || parsed === undefined) {
    return { events: [] };
  }

  // Case 1: Initial single DyLiveInfo object
  if (isRecord(parsed) && isDycastLiveInfo(parsed)) {
    const roomId = toIdString(parsed.roomId) || undefined;
    const roomNum = toIdString(parsed.roomNum) || undefined;
    const uniqueId = toIdString(parsed.uniqueId) || undefined;
    const nickname =
      typeof parsed.nickname === 'string' ? parsed.nickname : undefined;
    const title = typeof parsed.title === 'string' ? parsed.title : undefined;
    const statusNum =
      parsed.status !== undefined ? Number(parsed.status) : undefined;

    const liveInfo: DycastLiveInfo = {
      ...(roomNum !== undefined ? { roomNum } : {}),
      ...(roomId !== undefined ? { roomId } : {}),
      ...(uniqueId !== undefined ? { uniqueId } : {}),
      ...(nickname !== undefined ? { nickname } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(statusNum !== undefined && Number.isFinite(statusNum)
        ? { status: statusNum }
        : {}),
    };

    const events: LiveEvent[] = [];
    if (statusNum !== undefined && Number.isFinite(statusNum)) {
      events.push({
        type: 'LIVE_STATUS',
        msgId: makeSyntheticMsgId(
          'dycast-info',
          now,
          roomId || roomNum || 'room'
        ),
        source: SOURCE,
        roomId: roomId || roomNum || options?.defaultRoomId,
        timestamp: now,
        status: mapDycastStatus(statusNum),
        ...(title ? { title } : {}),
      });
    }

    return { liveInfo, events };
  }

  // Case 2: DyMessage[] array (or single DyMessage object)
  const items = Array.isArray(parsed) ? parsed : isRecord(parsed) ? [parsed] : [];
  const events: LiveEvent[] = [];

  for (const item of items) {
    if (!isRecord(item)) continue;
    const msg = item as DycastMessage & Record<string, unknown>;
    const method = typeof msg.method === 'string' ? msg.method : '';
    if (!method) continue;

    const rawId = toIdString(msg.id);
    const msgId = rawId || makeSyntheticMsgId('dycast', now, method);

    // Deduplicate using `${method}-${id}` when raw id is present
    if (rawId && options?.deduplicator) {
      const dedupKey = `${method}-${rawId}`;
      if (options.deduplicator.isDuplicate(SOURCE, dedupKey, now)) {
        continue;
      }
    }

    const roomId =
      toIdString(msg.social?.target) || options?.defaultRoomId || undefined;

    switch (method) {
      case 'WebcastChatMessage':
      case 'WebcastEmojiChatMessage': {
        const content = extractChatText(msg);
        if (!content) break;
        events.push({
          type: 'CHAT',
          msgId,
          source: SOURCE,
          roomId: options?.defaultRoomId,
          timestamp: now,
          user: parseDycastUser(msg.user, msgId),
          content,
        });
        break;
      }

      case 'WebcastMemberMessage': {
        const entryCheck = evaluateMemberEntryAction(
          msg.action ?? msg.enterAction,
          msg.isSetToAdmin ?? msg.is_set_to_admin
        );
        if (entryCheck.skip) break;

        const currentViewerCount = toOptionalNonNegInt(msg.room?.audienceCount);
        const enterTipType = toOptionalNonNegInt(
          msg.enterTipType ?? msg.userEnterTipType ?? msg.enter_tip_type
        );
        const isTopUser =
          typeof msg.isTopUser === 'boolean' ? msg.isTopUser : undefined;
        const hasVipEntranceEffect = Boolean(
          msg.effectConfig || msg.enterEffectConfig || isTopUser
        );

        events.push({
          type: 'ENTER',
          msgId,
          source: SOURCE,
          roomId: options?.defaultRoomId,
          timestamp: now,
          user: parseDycastUser(msg.user, msgId),
          ...(currentViewerCount !== undefined ? { currentViewerCount } : {}),
          ...(entryCheck.enterAction !== undefined
            ? { enterAction: entryCheck.enterAction }
            : {}),
          ...(enterTipType !== undefined ? { enterTipType } : {}),
          ...(hasVipEntranceEffect ? { hasVipEntranceEffect: true } : {}),
          ...(isTopUser !== undefined ? { isTopUser } : {}),
        });
        break;
      }

      case 'WebcastLikeMessage': {
        const count = extractDycastLikeCount(msg.content);
        const total = toOptionalNonNegInt(msg.room?.likeCount);
        events.push({
          type: 'LIKE',
          msgId,
          source: SOURCE,
          roomId: options?.defaultRoomId,
          timestamp: now,
          user: parseDycastUser(msg.user, msgId),
          count,
          ...(total !== undefined ? { total } : {}),
        });
        break;
      }

      case 'WebcastGiftMessage': {
        const gift = isRecord(msg.gift)
          ? (msg.gift as Record<string, unknown>)
          : null;
        if (!gift) break;

        const user = parseDycastUser(msg.user, msgId);
        const giftName =
          typeof gift.name === 'string' && gift.name.trim().length > 0
            ? gift.name.trim()
            : '未知礼物';
        const giftId = toIdString(gift.id) || giftName;
        const rawPrice = toNonNegInt(gift.price, 0);
        const diamondCount =
          rawPrice > 0 ? rawPrice : lookupGiftDiamonds(giftName);

        const rawCountVal =
          gift.repeatCount ?? gift.repeat_count ?? gift.count ?? gift.comboCount;
        const currentCount =
          rawCountVal !== undefined ? toNonNegInt(rawCountVal, 0) : 1;
        const rawGroupCount = toOptionalPositiveInt(
          gift.groupCount ?? gift.group_count ?? msg.groupCount ?? msg.group_count
        );
        const effectiveGroupCount = Math.max(1, rawGroupCount ?? 1);
        const groupId = toValidId(gift.groupId) || undefined;
        const repeatEnd = gift.repeatEnd as
          | boolean
          | number
          | string
          | undefined;

        const delta = options?.giftTracker
          ? options.giftTracker.computeDelta({
              roomId: options?.defaultRoomId,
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

        if (delta === null || delta <= 0) break;

        const giftIcon = normalizeUrl(gift.icon);
        const giftType = toOptionalNonNegInt(gift.type);
        const sendType = toOptionalNonNegInt(gift.sendType ?? msg.sendType);
        const fanTicketCount = toOptionalNonNegInt(
          gift.fanTicketCount ?? msg.fanTicketCount
        );

        events.push({
          type: 'GIFT',
          msgId,
          source: SOURCE,
          roomId: options?.defaultRoomId,
          timestamp: now,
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
          combo:
            typeof gift.combo === 'boolean'
              ? gift.combo
              : !isTruthyRepeatEnd(repeatEnd),
        });
        break;
      }

      case 'WebcastSocialMessage': {
        const action = Number(msg.social?.action);
        if (action === 1) {
          events.push({
            type: 'FOLLOW',
            msgId,
            source: SOURCE,
            roomId,
            timestamp: now,
            user: parseDycastUser(msg.user, msgId),
          });
        } else if (action === 3) {
          events.push({
            type: 'SHARE',
            msgId,
            source: SOURCE,
            roomId,
            timestamp: now,
            user: parseDycastUser(msg.user, msgId),
          });
        }
        break;
      }

      case 'WebcastFansclubMessage': {
        const content = typeof msg.content === 'string' ? msg.content : '';
        const action = content.includes('升级') ? 'UPGRADE' : 'JOIN';
        const lvlMatch = /(\d+)级/.exec(content);
        const level = lvlMatch ? toPositiveInt(lvlMatch[1], 1) : 1;
        events.push({
          type: 'FANSCLUB',
          msgId,
          source: SOURCE,
          roomId: options?.defaultRoomId,
          timestamp: now,
          user: parseDycastUser(msg.user, msgId),
          level,
          action,
        });
        break;
      }

      case 'WebcastRoomUserSeqMessage':
      case 'WebcastRoomStatsMessage': {
        const onlineViewers = toNonNegInt(msg.room?.audienceCount, 0);
        const totalViewers = toOptionalNonNegInt(msg.room?.totalUserCount);
        events.push({
          type: 'ROOM_STATS',
          msgId,
          source: SOURCE,
          roomId: options?.defaultRoomId,
          timestamp: now,
          onlineViewers,
          ...(totalViewers !== undefined ? { totalViewers } : {}),
        });
        break;
      }

      case 'WebcastControlMessage': {
        events.push({
          type: 'LIVE_STATUS',
          msgId,
          source: SOURCE,
          roomId: options?.defaultRoomId,
          timestamp: now,
          status: 'ENDED',
        });
        break;
      }

      default:
        break;
    }
  }

  return { events };
}
