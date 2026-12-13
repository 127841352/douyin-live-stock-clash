/**
 * Pure parser for `ape-byte/DouyinBarrageGrab` (ws://127.0.0.1:8888).
 *
 * Verified against `BarrageMessages.cs` & `WsBarrageServer.cs`:
 * - Outer `BarrageMsgPack` has `{ Type, ProcessName, Data }` where `Data` is a JSON string (double-encoded!).
 * - `User` uses `Nickname` (fallback `NickName`), `HeadImgUrl` (fallback `AvatarUrl`),
 *   `FollowStatus` (`-1` when unavailable), `PayLevel`, `FansClub`, `ShortId`/`DisplayId`, `Id`, `SecUid`.
 * - Note: outer `Data.IsAnonymous` is room-level anonymity, NOT user anonymity (only `User.IsAnonymous` marks user).
 * - `LikeMsg` uses `Total` (fallback `TotalCount`).
 * - `GiftMsg` ALREADY computes incremental `GiftCount` delta and drops duplicate `repeatEnd==1`
 *   in `WsBarrageServer.cs` — ALWAYS trust `GiftCount` (NOT `RepeatCount`), drop if `GiftCount <= 0`,
 *   and multiply by `Math.max(1, GroupCount)` when `GroupCount` is provided.
 * - 64-bit integer IDs (`MsgId`, `User.Id`, `GroupId`, `AnchorId`) are preserved verbatim via `safeJsonParse`.
 */

import type {
  BarrageGrabPack,
  BarrageGrabUser,
  LiveEvent,
  LiveUser,
} from '@livestock/shared';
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

export interface BarrageGrabParseOptions {
  now?: number;
  defaultRoomId?: string;
}

const SOURCE = 'douyin-barrage-grab' as const;

function parseBarrageGrabUser(rawUser: unknown, msgId: string): LiveUser {
  const u = (isRecord(rawUser) ? rawUser : {}) as BarrageGrabUser &
    Record<string, unknown>;

  const numericUid = toNumericUid(u.Id);
  const secUid = toSecUid(u.SecUid);
  const shortId = toValidId(u.ShortId) || toValidId(u.DisplayId) || undefined;
  const fallbackRawId = !numericUid ? toValidId(u.Id) : '';

  const explicitAnonymous =
    isTruthyFlag(u.IsAnonymous) ||
    isMysteryManFlag(u.MysteryMan ?? u.mysteryMan ?? u.mystery_man);
  const hasIdentity = Boolean(numericUid || secUid || shortId || fallbackRawId);
  const userId =
    numericUid ||
    secUid ||
    shortId ||
    fallbackRawId ||
    makeAnonymousUserId(msgId);
  const isAnonymous = explicitAnonymous || !hasIdentity;

  const nicknameRaw = u.Nickname ?? u.NickName;
  const nickname =
    typeof nicknameRaw === 'string' && nicknameRaw.trim().length > 0
      ? nicknameRaw.trim()
      : ANONYMOUS_FALLBACK_NICKNAME;

  const avatarUrl = normalizeUrl(u.HeadImgUrl ?? u.AvatarUrl);
  const gender = normalizeGender(u.Gender);
  const followStatus = normalizeFollowStatus(
    u.FollowStatus ?? u.followStatus,
    u.InvalidFollowStatus ?? u.invalidFollowStatus
  );
  const payGrade = toOptionalNonNegInt(u.PayLevel ?? u.Level);

  const fansClub = isRecord(u.FansClub)
    ? (u.FansClub as Record<string, unknown>)
    : undefined;
  const fansClubName =
    typeof fansClub?.ClubName === 'string' && fansClub.ClubName.trim().length > 0
      ? fansClub.ClubName.trim()
      : undefined;
  const fansClubLevel = toOptionalNonNegInt(fansClub?.Level);
  const fansClubStatus = normalizeFansClubStatus(
    fansClub?.Status ?? fansClub?.UserFansClubStatus
  );
  const fansClubAnchorId = toValidId(fansClub?.AnchorId) || undefined;

  const badgeInfo = analyzeBadgeLabels(u.Badges ?? u.badges);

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
  if (typeof u.IsAdmin === 'boolean') {
    user.isAdmin = u.IsAdmin || badgeInfo.isAdmin;
  } else if (badgeInfo.isAdmin) {
    user.isAdmin = true;
  }
  if (typeof u.IsAnchor === 'boolean') user.isAnchor = u.IsAnchor;

  return user;
}

export function parseBarrageGrabPack(
  raw: string | BarrageGrabPack,
  options?: BarrageGrabParseOptions
): LiveEvent | null {
  const now = options?.now ?? Date.now();
  const pack = typeof raw === 'string' ? safeJsonParse<BarrageGrabPack>(raw) : raw;
  if (!isRecord(pack)) return null;

  const packType = Number(pack.Type);
  if (!Number.isFinite(packType) || packType <= 0) return null;

  let data: Record<string, unknown> | null = null;
  if (typeof pack.Data === 'string') {
    const parsedData = safeJsonParse<unknown>(pack.Data);
    if (isRecord(parsedData)) {
      data = parsedData;
    }
  } else if (isRecord(pack.Data)) {
    data = pack.Data;
  }

  if (!data) return null;

  const roomId =
    toIdString(data.RoomId) ||
    toIdString(data.WebRoomId) ||
    options?.defaultRoomId ||
    undefined;

  const msgId =
    toIdString(data.MsgId) || makeSyntheticMsgId('bg', now, String(packType));

  switch (packType) {
    // 1 = 弹幕消息 (WebcastChatMessage)
    case 1: {
      const content =
        typeof data.Content === 'string' ? data.Content.trim() : '';
      if (!content) return null;
      return {
        type: 'CHAT',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: now,
        user: parseBarrageGrabUser(data.User, msgId),
        content,
      };
    }

    // 2 = 点赞消息 (LikeMsg: Count + Total)
    case 2: {
      const count = toPositiveInt(data.Count, 1);
      const total = toOptionalNonNegInt(data.Total ?? data.TotalCount);
      return {
        type: 'LIKE',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: now,
        user: parseBarrageGrabUser(data.User, msgId),
        count,
        ...(total !== undefined ? { total } : {}),
      };
    }

    // 3 = 进直播间 (MemberMessage)
    case 3: {
      const entryCheck = evaluateMemberEntryAction(
        data.Action ?? data.EnterAction,
        data.IsSetToAdmin
      );
      if (entryCheck.skip) return null;

      const currentViewerCount = toOptionalNonNegInt(data.CurrentCount);
      const enterTipType = toOptionalNonNegInt(
        data.EnterTipType ?? data.UserEnterTipType
      );
      const isTopUser =
        typeof data.IsTopUser === 'boolean' ? data.IsTopUser : undefined;
      const hasVipEntranceEffect = Boolean(
        data.EffectConfig || data.EnterEffectConfig || isTopUser
      );

      return {
        type: 'ENTER',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: now,
        user: parseBarrageGrabUser(data.User, msgId),
        ...(currentViewerCount !== undefined ? { currentViewerCount } : {}),
        ...(entryCheck.enterAction !== undefined
          ? { enterAction: entryCheck.enterAction }
          : {}),
        ...(enterTipType !== undefined ? { enterTipType } : {}),
        ...(hasVipEntranceEffect ? { hasVipEntranceEffect: true } : {}),
        ...(isTopUser !== undefined ? { isTopUser } : {}),
      };
    }

    // 4 = 关注消息 (Follow)
    case 4: {
      return {
        type: 'FOLLOW',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: now,
        user: parseBarrageGrabUser(data.User, msgId),
      };
    }

    // 5 = 礼物消息 (GiftMsg: trust incremental GiftCount delta * max(1, GroupCount)!)
    case 5: {
      const rawCount = toNonNegInt(data.GiftCount, 0);
      if (rawCount <= 0) return null;

      const rawGroupCount = toOptionalPositiveInt(data.GroupCount);
      const effectiveGroupCount = Math.max(1, rawGroupCount ?? 1);
      const count = rawCount * effectiveGroupCount;

      const giftName =
        typeof data.GiftName === 'string' && data.GiftName.trim().length > 0
          ? data.GiftName.trim()
          : '未知礼物';
      const giftId = toIdString(data.GiftId) || giftName;
      const rawDiamond = toNonNegInt(data.DiamondCount, 0);
      const diamondCount =
        rawDiamond > 0 ? rawDiamond : lookupGiftDiamonds(giftName);
      const giftIcon = normalizeUrl(data.ImgUrl);
      const groupId = toValidId(data.GroupId) || undefined;
      const combo = typeof data.Combo === 'boolean' ? data.Combo : undefined;
      const giftType = toOptionalNonNegInt(data.GiftType);
      const sendType = toOptionalNonNegInt(data.SendType);
      const fanTicketCount = toOptionalNonNegInt(data.FanTicketCount);

      return {
        type: 'GIFT',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: now,
        user: parseBarrageGrabUser(data.User, msgId),
        giftId,
        giftName,
        ...(giftIcon !== undefined ? { giftIcon } : {}),
        count,
        ...(rawGroupCount !== undefined ? { groupCount: rawGroupCount } : {}),
        diamondCount,
        totalDiamonds: count * diamondCount,
        ...(giftType !== undefined ? { giftType } : {}),
        ...(sendType !== undefined ? { sendType } : {}),
        ...(fanTicketCount !== undefined ? { fanTicketCount } : {}),
        ...(groupId !== undefined ? { groupId } : {}),
        ...(combo !== undefined ? { combo } : {}),
      };
    }

    // 6 = 直播间统计 (UserSeqMsg)
    case 6: {
      const onlineViewers = toNonNegInt(data.OnlineUserCount, 0);
      const totalViewers = toOptionalNonNegInt(data.TotalUserCount);
      return {
        type: 'ROOM_STATS',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: now,
        onlineViewers,
        ...(totalViewers !== undefined ? { totalViewers } : {}),
      };
    }

    // 7 = 粉丝团消息 (FansclubMsg: Type 1=升级, 2=加入)
    case 7: {
      const level = toPositiveInt(data.Level, 1);
      const action = Number(data.Type ?? data.Action) === 1 ? 'UPGRADE' : 'JOIN';
      return {
        type: 'FANSCLUB',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: now,
        user: parseBarrageGrabUser(data.User, msgId),
        level,
        action,
      };
    }

    // 8 = 直播间分享 (ShareMessage)
    case 8: {
      return {
        type: 'SHARE',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: now,
        user: parseBarrageGrabUser(data.User, msgId),
      };
    }

    // 9 = 下播, 102 = 直播伴侣下播
    case 9:
    case 102: {
      const title =
        typeof data.RoomTitle === 'string' && data.RoomTitle.trim()
          ? data.RoomTitle.trim()
          : undefined;
      return {
        type: 'LIVE_STATUS',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: now,
        status: 'ENDED',
        ...(title !== undefined ? { title } : {}),
      };
    }

    // 101 = 直播伴侣开播
    case 101: {
      const title =
        typeof data.RoomTitle === 'string' && data.RoomTitle.trim()
          ? data.RoomTitle.trim()
          : undefined;
      return {
        type: 'LIVE_STATUS',
        msgId,
        source: SOURCE,
        roomId,
        timestamp: now,
        status: 'ONLINE',
        ...(title !== undefined ? { title } : {}),
      };
    }

    default:
      return null;
  }
}
