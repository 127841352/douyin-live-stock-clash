/**
 * Pure parser for `jwwsjlm/douyinLive` Go binary (ws://127.0.0.1:1088/ws/<roomId>).
 *
 * Verified against `docs/websocket-client.md` & `jwwsjlm/douyinlive-proto` (`new_douyin.proto`):
 * - Text `"pong"` heartbeat replies are recognized and ignored cleanly.
 * - System frames (`type === "system"` & `event === "live_status"`) carry `code`
 *   in `ROOM_ONLINE | ROOM_OFFLINE | ROOM_ENDED | ROOM_NOT_FOUND | ROOM_STATUS_UNKNOWN`.
 * - Business frames serialize full Douyin protobuf (camelCase or snake_case JSON):
 *   unlocks dual-ID (`numericUid` + `secUid`), `followInfo.followStatus` (respecting `invalidFollowStatus`),
 *   `fansClub.data.{clubName,level,userFansClubStatus,anchorId}`, `payGrade.level`,
 *   `badgeImageListV2` (field #61, room membership V/V年 `imageType=59` & admin badges),
 *   `isAnonymous`/`mysteryMan` (`anon:${msgId}` isolation), `MemberMessage` non-entry filtering
 *   (`action !== 1` / `isSetToAdmin`), and `GiftMessage` `groupCount` + `repeatEnd` catch-up via `GiftTracker`.
 */

import type {
  DouyinLiveGoFrame,
  LiveEvent,
  LiveUser,
} from '@livestock/shared';
import type { GiftTracker, MsgDeduplicator } from '../dedup.js';
import {
  ANONYMOUS_FALLBACK_NICKNAME,
  evaluateMemberEntryAction,
  extractBadgesFromImageList,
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

export interface DouyinLiveGoSystemStatus {
  event: string;
  code: string;
  status: 'ONLINE' | 'OFFLINE' | 'ENDED' | 'UNKNOWN';
}

export interface DouyinLiveGoParseResult {
  isPong?: boolean;
  systemStatus?: DouyinLiveGoSystemStatus;
  event: LiveEvent | null;
}

export interface DouyinLiveGoParseOptions {
  giftTracker?: GiftTracker;
  deduplicator?: MsgDeduplicator;
  defaultRoomId?: string;
  now?: number;
}

const SOURCE = 'douyin-live-go' as const;

function firstUrl(container: unknown): string | undefined {
  if (!isRecord(container)) return undefined;
  const lists = [
    container.urlListList,
    container.urlList,
    container.url_list_list,
    container.url_list,
  ];
  for (const list of lists) {
    if (Array.isArray(list)) {
      for (const item of list) {
        const url = normalizeUrl(item);
        if (url) return url;
      }
    }
  }
  return undefined;
}

function parseDouyinLiveGoUser(rawUser: unknown, msgId: string): LiveUser {
  const u = isRecord(rawUser) ? rawUser : {};

  const numericUid =
    toNumericUid(u.idStr ?? u.id_str) ?? toNumericUid(u.id);
  const secUid = toSecUid(u.secUid ?? u.sec_uid);
  const shortId =
    toValidId(u.shortId ?? u.short_id ?? u.displayId ?? u.display_id) ||
    undefined;
  const fallbackRawId = !numericUid
    ? toValidId(u.idStr ?? u.id_str ?? u.id)
    : '';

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

  const rawNick = u.nickName ?? u.nickname ?? u.nick_name;
  const nickname =
    typeof rawNick === 'string' && rawNick.trim().length > 0
      ? rawNick.trim()
      : ANONYMOUS_FALLBACK_NICKNAME;

  const avatarUrl =
    firstUrl(u.avatarThumb ?? u.avatar_thumb) ??
    normalizeUrl(u.avatar ?? u.avatarUrl);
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

  const payGradeObj = isRecord(u.payGrade ?? u.pay_grade)
    ? ((u.payGrade ?? u.pay_grade) as Record<string, unknown>)
    : undefined;
  const payGrade = toOptionalNonNegInt(
    payGradeObj?.level ??
      u.payLevel ??
      u.pay_level ??
      u.consumeDiamondLevel ??
      u.consume_diamond_level
  );

  const fansClub = isRecord(u.fansClub ?? u.fans_club)
    ? ((u.fansClub ?? u.fans_club) as Record<string, unknown>)
    : undefined;
  const fansData = isRecord(fansClub?.data)
    ? (fansClub.data as Record<string, unknown>)
    : fansClub;
  const rawClubName =
    fansData?.clubName ?? fansData?.club_name ?? fansData?.name;
  const fansClubName =
    typeof rawClubName === 'string' && rawClubName.trim().length > 0
      ? rawClubName.trim()
      : undefined;
  const fansClubLevel = toOptionalNonNegInt(fansData?.level);
  const fansClubStatus = normalizeFansClubStatus(
    fansData?.userFansClubStatus ??
      fansData?.user_fans_club_status ??
      fansData?.status
  );
  const fansClubAnchorId =
    toValidId(fansData?.anchorId ?? fansData?.anchor_id) || undefined;

  const badgeInfoV2 = extractBadgesFromImageList(
    u.badgeImageListV2 ?? u.badge_image_list_v2
  );
  const badgeInfoV1 =
    badgeInfoV2.badges.length > 0 || badgeInfoV2.isRoomMember
      ? badgeInfoV2
      : extractBadgesFromImageList(u.badgeImageList ?? u.badge_image_list);

  const userAttr = isRecord(u.userAttr ?? u.user_attr)
    ? ((u.userAttr ?? u.user_attr) as Record<string, unknown>)
    : undefined;
  const isAdmin =
    isTruthyFlag(userAttr?.isAdmin ?? userAttr?.is_admin) ||
    u.isAdmin === true ||
    badgeInfoV1.isAdmin;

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
  if (badgeInfoV1.badges.length > 0) user.badges = badgeInfoV1.badges;
  if (badgeInfoV1.isRoomMember) user.isRoomMember = true;
  if (isAnonymous) user.isAnonymous = true;
  if (isAdmin) user.isAdmin = true;
  if (typeof u.isAnchor === 'boolean') user.isAnchor = u.isAnchor;

  return user;
}

function mapSystemCode(
  code: string
): 'ONLINE' | 'OFFLINE' | 'ENDED' | 'UNKNOWN' {
  switch (code) {
    case 'ROOM_ONLINE':
      return 'ONLINE';
    case 'ROOM_OFFLINE':
    case 'ROOM_NOT_FOUND':
      return 'OFFLINE';
    case 'ROOM_ENDED':
      return 'ENDED';
    default:
      return 'UNKNOWN';
  }
}

export function parseDouyinLiveGoFrame(
  raw: string | DouyinLiveGoFrame,
  options?: DouyinLiveGoParseOptions
): DouyinLiveGoParseResult {
  const now = options?.now ?? Date.now();

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === 'pong' || trimmed === '"pong"') {
      return { isPong: true, event: null };
    }
  }

  const parsed = typeof raw === 'string' ? safeJsonParse<unknown>(raw) : raw;
  if (!isRecord(parsed)) return { event: null };

  const common = isRecord(parsed.common) ? parsed.common : undefined;
  const roomId =
    toIdString(common?.roomId ?? common?.room_id ?? parsed.roomId ?? parsed.room_id) ||
    options?.defaultRoomId ||
    undefined;

  // 1. System live status frames
  if (parsed.type === 'system') {
    const eventName =
      typeof parsed.event === 'string' ? parsed.event : 'live_status';
    const code =
      typeof parsed.code === 'string' ? parsed.code : 'ROOM_STATUS_UNKNOWN';
    const status = mapSystemCode(code);
    const title =
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim()
        : undefined;

    return {
      systemStatus: { event: eventName, code, status },
      event: {
        type: 'LIVE_STATUS',
        msgId: makeSyntheticMsgId('dlgo-sys', now, code),
        source: SOURCE,
        roomId,
        timestamp: now,
        status,
        ...(title !== undefined ? { title } : {}),
      },
    };
  }

  // 2. Business protobuf-JSON frames
  const method = typeof parsed.method === 'string' ? parsed.method : '';
  if (!method) return { event: null };

  const rawMsgId = toIdString(common?.msgId ?? common?.msg_id ?? parsed.msgId);
  const msgId = rawMsgId || makeSyntheticMsgId('dlgo', now, method);

  if (rawMsgId && options?.deduplicator) {
    if (options.deduplicator.isDuplicate(SOURCE, rawMsgId, now)) {
      return { event: null };
    }
  }

  switch (method) {
    case 'WebcastChatMessage':
    case 'WebcastEmojiChatMessage': {
      const content =
        typeof parsed.content === 'string' ? parsed.content.trim() : '';
      if (!content) return { event: null };
      return {
        event: {
          type: 'CHAT',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: now,
          user: parseDouyinLiveGoUser(parsed.user, msgId),
          content,
        },
      };
    }

    case 'WebcastMemberMessage': {
      const entryCheck = evaluateMemberEntryAction(
        parsed.action,
        parsed.isSetToAdmin ?? parsed.is_set_to_admin
      );
      if (entryCheck.skip) return { event: null };

      const currentViewerCount = toOptionalNonNegInt(
        parsed.memberCount ?? parsed.member_count
      );
      const enterTipType = toOptionalNonNegInt(
        parsed.userEnterTipType ??
          parsed.user_enter_tip_type ??
          parsed.enterType ??
          parsed.enter_type
      );
      const rawTopUser = parsed.isTopUser ?? parsed.is_top_user;
      const isTopUser =
        typeof rawTopUser === 'boolean' ? rawTopUser : undefined;
      const hasVipEntranceEffect = Boolean(
        parsed.effectConfig ||
          parsed.effect_config ||
          parsed.enterEffectConfig ||
          parsed.enter_effect_config ||
          isTopUser
      );

      return {
        event: {
          type: 'ENTER',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: now,
          user: parseDouyinLiveGoUser(parsed.user, msgId),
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

    case 'WebcastLikeMessage': {
      const count = toPositiveInt(parsed.count, 1);
      const total = toOptionalNonNegInt(parsed.total);
      return {
        event: {
          type: 'LIKE',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: now,
          user: parseDouyinLiveGoUser(parsed.user, msgId),
          count,
          ...(total !== undefined ? { total } : {}),
        },
      };
    }

    case 'WebcastGiftMessage': {
      const user = parseDouyinLiveGoUser(parsed.user, msgId);
      const giftObj = isRecord(parsed.gift) ? parsed.gift : {};
      const giftName =
        typeof giftObj.name === 'string' && giftObj.name.trim().length > 0
          ? giftObj.name.trim()
          : '未知礼物';
      const giftId =
        toIdString(giftObj.id ?? parsed.giftId ?? parsed.gift_id) || giftName;
      const giftIcon = firstUrl(giftObj.icon);
      const rawDiamond = toNonNegInt(
        giftObj.diamondCount ?? giftObj.diamond_count,
        0
      );
      const diamondCount =
        rawDiamond > 0 ? rawDiamond : lookupGiftDiamonds(giftName);

      const rawGroupCount = toOptionalPositiveInt(
        parsed.groupCount ?? parsed.group_count
      );
      const effectiveGroupCount = Math.max(1, rawGroupCount ?? 1);
      const currentCount =
        toOptionalPositiveInt(parsed.repeatCount ?? parsed.repeat_count) ??
        toOptionalPositiveInt(parsed.comboCount ?? parsed.combo_count) ??
        toOptionalPositiveInt(
          parsed.totalCount ?? parsed.total_count ?? parsed.count
        ) ??
        1;

      const groupId =
        toValidId(parsed.groupId ?? parsed.group_id) || undefined;
      const repeatEnd = (parsed.repeatEnd ?? parsed.repeat_end) as
        | boolean
        | number
        | string
        | undefined;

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

      const combo =
        typeof giftObj.combo === 'boolean'
          ? giftObj.combo
          : currentCount > 1 || Boolean(groupId);
      const giftType = toOptionalNonNegInt(giftObj.type);
      const sendType = toOptionalNonNegInt(parsed.sendType ?? parsed.send_type);
      const fanTicketCount = toOptionalNonNegInt(
        parsed.fanTicketCount ?? parsed.fan_ticket_count
      );

      return {
        event: {
          type: 'GIFT',
          msgId,
          source: SOURCE,
          roomId,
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
          combo,
        },
      };
    }

    case 'WebcastSocialMessage': {
      const action = Number(parsed.action);
      if (action === 1) {
        return {
          event: {
            type: 'FOLLOW',
            msgId,
            source: SOURCE,
            roomId,
            timestamp: now,
            user: parseDouyinLiveGoUser(parsed.user, msgId),
          },
        };
      }
      if (action === 3) {
        return {
          event: {
            type: 'SHARE',
            msgId,
            source: SOURCE,
            roomId,
            timestamp: now,
            user: parseDouyinLiveGoUser(parsed.user, msgId),
          },
        };
      }
      return { event: null };
    }

    case 'WebcastFansclubMessage': {
      const user = parseDouyinLiveGoUser(parsed.user, msgId);
      const rawType = Number(parsed.type ?? parsed.action ?? 2);
      const action = rawType === 1 ? 'UPGRADE' : 'JOIN';
      const content = typeof parsed.content === 'string' ? parsed.content : '';
      const lvlMatch = /(\d+)级/.exec(content);
      const level = toPositiveInt(
        parsed.level ?? (lvlMatch ? lvlMatch[1] : undefined) ?? user.fansClubLevel,
        1
      );
      return {
        event: {
          type: 'FANSCLUB',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: now,
          user,
          level,
          action,
        },
      };
    }

    case 'WebcastRoomUserSeqMessage':
    case 'WebcastRoomStatsMessage': {
      const onlineViewers = toNonNegInt(
        parsed.total ?? parsed.onlineUserCount ?? parsed.online_user_count,
        0
      );
      const totalViewers = toOptionalNonNegInt(
        parsed.totalPvForAnchor ??
          parsed.total_pv_for_anchor ??
          parsed.totalUser ??
          parsed.total_user
      );
      return {
        event: {
          type: 'ROOM_STATS',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: now,
          onlineViewers,
          ...(totalViewers !== undefined ? { totalViewers } : {}),
        },
      };
    }

    case 'WebcastControlMessage': {
      const title =
        typeof parsed.title === 'string' && parsed.title.trim()
          ? parsed.title.trim()
          : undefined;
      return {
        event: {
          type: 'LIVE_STATUS',
          msgId,
          source: SOURCE,
          roomId,
          timestamp: now,
          status: 'ENDED',
          ...(title !== undefined ? { title } : {}),
        },
      };
    }

    default:
      return { event: null };
  }
}
