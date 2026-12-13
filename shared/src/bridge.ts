/**
 * Unified Live Event & Douyin Bridge Adapter Contracts.
 * Supports built-in Chrome CDP capture, Tampermonkey userscript, dyhub, douyinLive Go,
 * DouyinBarrageGrab, and dycast wire schemas.
 *
 * CRITICAL RULES:
 * 1. All 64-bit IDs (userId, numericUid, msgId, roomId, groupId) MUST be strings to prevent JS float truncation.
 * 2. Both `numericUid` and `secUid` SHOULD be preserved when available so IdentityResolver merges cross-bridge wallets.
 * 3. Gift events emitted by adapters MUST represent incremental deltas (multiplying repeatCount * max(1, groupCount)
 *    and catching dropped tail packets on repeatEnd=1 without double-counting).
 * 4. Douyin avatars (*.douyinpic.com) must render with referrerPolicy="no-referrer".
 */

import type { BridgeHookMode } from './types.js';

export type BridgeAdapterType =
  | 'simulator'
  | 'douyin-barrage-grab'
  | 'dycast'
  | 'dyhub'
  | 'douyin-live-go'
  | 'browser-ingest'
  | 'cdp-direct';

export type LiveEventSource = BridgeAdapterType | 'host-console' | 'webhook';

export interface LiveUser {
  /** Primary string viewer ID (prefer numericUid when available, else secUid) */
  userId: string;
  /** 64-bit numeric Douyin UID as exact string (universal key across all 5 real bridges) */
  numericUid?: string;
  /** Encrypted Douyin sec_uid (MS4wLjABAAAA...) */
  secUid?: string;
  /** Douyin shortId / displayId if exposed */
  shortId?: string;
  nickname: string;
  avatarUrl?: string;
  gender?: 0 | 1 | 2;
  /** Follow relationship to streamer: 0=none, 1=following, 2=mutual */
  followStatus?: 0 | 1 | 2;
  /** Legacy alias for honor/pay grade */
  payLevel?: number;
  /** Douyin honor/pay grade level (0..75) */
  payGrade?: number;
  fansClubName?: string;
  fansClubLevel?: number;
  /** Fansclub badge status: 0=none, 1=lit/active, 2=grey/inactive */
  fansClubStatus?: 0 | 1 | 2;
  /** Anchor ID owning the fansclub badge (prevents cross-room badge spoofing) */
  fansClubAnchorId?: string;
  /** Decoded badge labels (e.g. "V", "V年", "房管勋章") */
  badges?: string[];
  /** True when viewer holds a paid monthly/yearly room membership (V / V年, image_type=59) */
  isRoomMember?: boolean;
  /** True when viewer enabled mystery-man / anonymous mode */
  isAnonymous?: boolean;
  isAdmin?: boolean;
  isAnchor?: boolean;
  isBot?: boolean;
}

interface LiveEventBase {
  /** Unique string message ID for LRU deduplication */
  msgId: string;
  source: LiveEventSource;
  roomId?: string;
  timestamp: number;
}

export interface LiveEnterEvent extends LiveEventBase {
  type: 'ENTER';
  user: LiveUser;
  currentViewerCount?: number;
  /** Raw MemberMessage action code (1 = normal enter; non-1 like admin-set should be ignored) */
  enterAction?: number;
  /** Enter tip source (e.g. 6 = entered via share link) */
  enterTipType?: number;
  /** True when upstream includes VIP/fansclub entrance effectConfig */
  hasVipEntranceEffect?: boolean;
  /** True when viewer is a top contributor in the live room */
  isTopUser?: boolean;
  /** True when synthesized from periodic online audience sync (e.g. WebcastRoomUserSeqMessage) */
  isPresenceSync?: boolean;
}

export interface LiveChatEvent extends LiveEventBase {
  type: 'CHAT';
  user: LiveUser;
  content: string;
}

export interface LiveLikeEvent extends LiveEventBase {
  type: 'LIKE';
  user: LiveUser;
  /** Incremental like count in this burst */
  count: number;
  /** Cumulative room like total if provided */
  total?: number;
}

export interface LiveGiftEvent extends LiveEventBase {
  type: 'GIFT';
  user: LiveUser;
  giftId: string;
  giftName: string;
  giftIcon?: string;
  /** Incremental gift count delta (already multiplied by groupCount & deduplicated against repeatEnd!) */
  count: number;
  /** Bundle size per combo click (e.g. 10 / 66 / 188; default 1) */
  groupCount?: number;
  /** Diamond (抖币) value per single gift unit */
  diamondCount: number;
  /** Total incremental diamonds = count * diamondCount */
  totalDiamonds: number;
  /** Upstream GiftStruct.type (1=combo, 2=fullscreen/lucky, 4=blindbox) */
  giftType?: number;
  /** Upstream send_type source code */
  sendType?: number;
  /** Real fan_ticket_count anchor for blindbox/discount valuation guard */
  fanTicketCount?: number;
  groupId?: string;
  combo?: boolean;
}

export interface LiveFollowEvent extends LiveEventBase {
  type: 'FOLLOW';
  user: LiveUser;
}

export interface LiveShareEvent extends LiveEventBase {
  type: 'SHARE';
  user: LiveUser;
}

export interface LiveFansclubEvent extends LiveEventBase {
  type: 'FANSCLUB';
  user: LiveUser;
  level: number;
  action: 'JOIN' | 'UPGRADE';
}

export interface LiveRoomStatsEvent extends LiveEventBase {
  type: 'ROOM_STATS';
  onlineViewers: number;
  totalViewers?: number;
}

export interface LiveStatusEvent extends LiveEventBase {
  type: 'LIVE_STATUS';
  status: 'ONLINE' | 'OFFLINE' | 'ENDED' | 'UNKNOWN';
  title?: string;
}

export type LiveEvent =
  | LiveEnterEvent
  | LiveChatEvent
  | LiveLikeEvent
  | LiveGiftEvent
  | LiveFollowEvent
  | LiveShareEvent
  | LiveFansclubEvent
  | LiveRoomStatsEvent
  | LiveStatusEvent;

export interface BridgeAdapterConfig {
  adapter: BridgeAdapterType;
  /** Outbound WS URL for barrage-grab (ws://127.0.0.1:8888), dyhub (ws://127.0.0.1:8757/ws), douyin-live-go (ws://127.0.0.1:1088/ws) */
  wsUrl?: string;
  /** Douyin web_rid / roomId for dyhub, douyin-live-go, or built-in cdp-direct */
  roomId?: string;
  /** Optional Bearer token for douyin-live-go or authenticated webhook */
  authToken?: string;
  /** Auto-reconnect when outbound WS disconnects */
  autoReconnect?: boolean;
  /** For cdp-direct: run Chrome headless (default true) or visible window (false) for 1-time user login/verification */
  headless?: boolean;
  /** For cdp-direct: automatically bind and start this room on server startup */
  autoStart?: boolean;
}

/* ============================================================================
 * Raw Upstream Wire Schemas (Reference Types for bridge-dev parsers & fixtures)
 * ============================================================================ */

/** 1. ape-byte/DouyinBarrageGrab (ws://127.0.0.1:8888, Windows) */
export interface BarrageGrabPack {
  /** 1=Chat, 2=Like, 3=Enter, 4=Follow, 5=Gift, 6=RoomStats, 7=Fansclub, 8=Share, 9=LiveEnd */
  Type: number;
  ProcessName?: string;
  /** Double-encoded JSON string! Must JSON.parse(pack.Data) */
  Data: string;
}

export interface BarrageGrabUser {
  Id?: number | string;
  ShortId?: number | string;
  DisplayId?: string;
  /** Verified C# field is `Nickname` (fallback `NickName`) */
  Nickname?: string;
  NickName?: string;
  HeadImgUrl?: string;
  AvatarUrl?: string;
  SecUid?: string;
  Gender?: number;
  FollowStatus?: number;
  Level?: number;
  PayLevel?: number;
  IsAdmin?: boolean;
  IsAnchor?: boolean;
  IsAnonymous?: boolean;
  FansClub?: { ClubName?: string; Level?: number; Status?: number; AnchorId?: string };
}

/** 2. skmcj/dycast (Inbound WS client -> sends initial DyLiveInfo object then DyMessage[]) */
export interface DycastLiveInfo {
  roomNum?: string;
  roomId?: string;
  uniqueId?: string;
  nickname?: string;
  title?: string;
  status?: number;
}

export interface DycastMessage {
  id?: string;
  method?: string;
  user?: {
    id?: string;
    numericUid?: string;
    idStr?: string;
    secUid?: string;
    sec_uid?: string;
    name?: string;
    nickname?: string;
    avatar?: string;
    gender?: number;
    followStatus?: number;
    followInfo?: { followStatus?: number; invalidFollowStatus?: boolean };
    payGrade?: number;
    payLevel?: number;
    fansClubLevel?: number;
    fansClubStatus?: number;
    fansClub?: { name?: string; clubName?: string; level?: number; status?: number; anchorId?: string };
    isAnonymous?: boolean;
    mysteryMan?: number;
  };
  content?: string;
  rtfContent?: Array<{ text?: string }>;
  action?: number | string;
  enterAction?: number | string;
  isSetToAdmin?: boolean;
  enterTipType?: number;
  groupCount?: number | string;
  fanTicketCount?: number | string;
  room?: {
    audienceCount?: string;
    likeCount?: string;
    totalUserCount?: string;
  };
  gift?: {
    id?: string;
    name?: string;
    price?: number;
    type?: number;
    desc?: string;
    icon?: string;
    count?: string | number;
    repeatCount?: string | number;
    comboCount?: string | number;
    groupCount?: string | number;
    fanTicketCount?: string | number;
    groupId?: string;
    repeatEnd?: number | boolean;
  };
  social?: {
    action?: number; // 1=Follow, 2=Unfollow, 3=Share
    target?: string;
  };
}

/** 3. ymstar/dyhub (ws://127.0.0.1:8757/ws?roomId=..., macOS #1) */
export interface DyhubEventFrame {
  id?: string;
  roomId?: string;
  platform?: string;
  /** Control frames start with `__` (__hello, __connecting, __connected, __error) */
  type: string;
  ts?: number;
  receivedAt?: number;
  error?: string;
  user?: {
    id?: string;
    nickname?: string;
    avatar?: string;
    secUid?: string;
    followStatus?: number;
    payLevel?: number;
    badges?: string[];
    isAnonymous?: boolean;
    fansClub?: { name?: string; level?: number; status?: number; anchorId?: string };
  };
  data?: Record<string, unknown>;
}

/** 4. jwwsjlm/douyinLive (ws://127.0.0.1:1088/ws/<roomId>, macOS Go binary) */
export interface DouyinLiveGoFrame {
  type?: string;
  event?: string;
  code?: string;
  method?: string;
  livename?: string;
  title?: string;
  common?: { msgId?: string; msg_id?: string; roomId?: string; room_id?: string };
  user?: {
    id?: string;
    idStr?: string;
    id_str?: string;
    shortId?: string;
    short_id?: string;
    displayId?: string;
    display_id?: string;
    nickName?: string;
    nickname?: string;
    secUid?: string;
    sec_uid?: string;
    gender?: number;
    followStatus?: number;
    follow_status?: number;
    followInfo?: { followStatus?: number; invalidFollowStatus?: boolean };
    follow_info?: { follow_status?: number; invalid_follow_status?: boolean };
    payGrade?: { level?: number; totalDiamondCount?: number };
    fansClub?: {
      data?: {
        clubName?: string;
        level?: number;
        userFansClubStatus?: number;
        anchorId?: string;
      };
    };
    badgeImageListV2?: unknown[];
    userAttr?: { isAdmin?: boolean };
    isAnonymous?: boolean;
    is_anonymous?: boolean;
    mysteryMan?: number;
    mystery_man?: number;
    avatarThumb?: { urlListList?: string[]; urlList?: string[] };
  };
  content?: string;
  count?: number | string;
  total?: number | string;
  memberCount?: number | string;
  action?: number | string;
  isSetToAdmin?: boolean;
  isTopUser?: boolean;
  enterType?: number;
  userEnterTipType?: number;
  effectConfig?: Record<string, unknown>;
  enterEffectConfig?: Record<string, unknown>;
  gift?: {
    id?: string;
    name?: string;
    type?: number;
    combo?: boolean;
    diamondCount?: number;
    icon?: { urlListList?: string[]; urlList?: string[] };
  };
  groupCount?: number | string;
  comboCount?: number | string;
  repeatCount?: number | string;
  sendType?: number | string;
  fanTicketCount?: number | string;
  groupId?: string;
  repeatEnd?: number | boolean;
}

/** 5. Browser DOM / Tampermonkey / jiansenc/tiktok_barrage_nodejs HTTP POST ingest */
export interface BrowserIngestHeartbeat {
  message_type: 'heartbeat';
  room_id?: string;
  dom_observers?: number;
  domObservers?: number;
  hook_mode?: BridgeHookMode | (string & {});
  hookMode?: BridgeHookMode | (string & {});
  script_version?: string;
  timestamp?: number;
}

export interface BrowserIngestPayload {
  message_type?:
    | 'text'
    | 'join'
    | 'like'
    | 'gift'
    | 'follow'
    | 'share'
    | 'fansclub'
    | 'room_stats'
    | 'heartbeat'
    | 'raw_push_frame';
  msg_id?: string;
  room_id?: string;
  /** Base64-encoded raw Douyin WebSocket PushFrame binary payload (for `message_type === 'raw_push_frame'`) */
  payload_b64?: string;
  user_id?: string;
  numericUid?: string;
  secUid?: string;
  user_numeric_uid?: string;
  user_sec_uid?: string;
  user_nickName?: string;
  user_avatar?: string;
  user_gender?: string;
  followStatus?: 0 | 1 | 2;
  user_follow_status?: number | string;
  invalidFollowStatus?: boolean | number | string;
  invalid_follow_status?: boolean | number | string;
  payGrade?: number;
  user_level_value?: string;
  fansClubLevel?: number;
  fansClubStatus?: 0 | 1 | 2;
  fansClubAnchorId?: string;
  user_fans_light_level_value?: string;
  user_fans_light_level_name?: string;
  user_fans_light_status?: number | string;
  user_fans_anchor_id?: string;
  user_badges?: string[];
  isAnonymous?: boolean;
  user_is_anonymous?: boolean | number;
  mysteryMan?: number;
  mystery_man?: number;
  user_mystery_man?: number;
  isSetToAdmin?: boolean | number;
  is_set_to_admin?: boolean | number;
  content?: string;
  like_count?: number | string;
  gift_id?: string;
  gift_name?: string;
  gift_icon?: string;
  gift_diamond_count?: number | string;
  gift_total_count?: number | string;
  gift_combo_count?: number | string;
  groupCount?: number;
  gift_group_count?: number | string;
  gift_type?: number | string;
  gift_fan_ticket_count?: number | string;
  gift_group_id?: string;
  gift_repeat_end?: boolean | number | string;
  enterAction?: number;
  enter_action?: number | string;
  enter_tip_type?: number | string;
  has_vip_entrance?: boolean;
  fansclub_level?: number | string;
  fansclub_action?: 'JOIN' | 'UPGRADE';
  online_viewers?: number | string;
  total_viewers?: number | string;
  message_describe?: string;
  /** Optional Tampermonkey / browser-ingest diagnostic heartbeat fields */
  dom_observers?: number;
  domObservers?: number;
  hook_mode?: BridgeHookMode | (string & {});
  hookMode?: BridgeHookMode | (string & {});
  script_version?: string;
  timestamp?: number;
}
