// ==UserScript==
// @name         能量大乱斗 · Energy Clash Arena — 抖音直播弹幕桥接器
// @namespace    https://livestock-arena.local/
// @version      2.3.0
// @description  通过 WS 二进制直抓 + React Fiber + MutationObserver 读取抖音直播间进场/弹幕/点赞/礼物/关注/分享，提取双ID/关注/粉丝灯牌/财富等级/组刷元数据，并使用 0ms 微任务直推 + GM_xmlhttpRequest 绕过 CSP 实时推送到本地 能量大乱斗 · Energy Clash Arena 服务器 (macOS & Windows Chrome 通用)
// @author       Energy Clash Arena
// @match        https://live.douyin.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const SCRIPT_VERSION = '2.3.0';
  const STORAGE_ENDPOINT_KEY = 'livestock_bridge_endpoint';
  const STORAGE_POS_KEY = 'livestock_bridge_pill_pos';
  const DEFAULT_ENDPOINT = 'http://127.0.0.1:3001/api/bridge/ingest';
  const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

  const BATCH_FLUSH_MS = 150;
  const MAX_BATCH_SIZE = 80;
  const MAX_QUEUE_SIZE = 600;
  const INITIAL_RETRY_BACKOFF_MS = 500;
  const MAX_RETRY_BACKOFF_MS = 8000;
  const SEEN_ID_LIMIT = 4000;
  const HEALTH_CHECK_MS = 6000;
  const HEARTBEAT_INTERVAL_MS = 10000;
  const INITIAL_HEARTBEAT_DELAY_MS = 1500;
  const OBSERVER_REATTACH_MS = 2000;
  const WORKER_TICK_MS = 5000;
  const MIN_WS_FRAME_BYTES = 24;
  const MAX_WS_FRAME_BYTES = 262144;
  const WS_TAP_SYMBOL = Symbol.for('livestock.bridge.wsTap');
  const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  const OBSERVER_TARGET_GROUPS = [
    {
      isBottom: false,
      selectors: [
        '.webcast-chatroom___items',
        '[class*="webcast-chatroom___items"]',
        '[data-e2e="chat-message-list"]',
        '.webcast-chatroom___list',
        '[class*="webcast-chatroom___list"]',
        '[class*="chatroom___items"]',
      ],
    },
    {
      isBottom: true,
      selectors: [
        '.webcast-chatroom___bottom-message',
        '[class*="webcast-chatroom___bottom-message"]',
        '[data-e2e="bottom-message"]',
        '[class*="bottom-message"]',
      ],
    },
  ];

  /**
   * Ensures the ingest endpoint strictly targets local loopback
   * (`http://127.0.0.1` or `http://localhost`), falling back to DEFAULT_ENDPOINT.
   */
  function sanitizeEndpointUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return DEFAULT_ENDPOINT;
    const trimmed = rawUrl.trim();
    if (!trimmed) return DEFAULT_ENDPOINT;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:') return DEFAULT_ENDPOINT;
      if (!ALLOWED_LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) {
        return DEFAULT_ENDPOINT;
      }
      return parsed.href;
    } catch {
      return DEFAULT_ENDPOINT;
    }
  }

  // Safe GM storage helpers (also works gracefully in sandbox/non-GM test envs)
  function loadStored(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const val = GM_getValue(key, fallback);
        return val === undefined || val === null ? fallback : val;
      }
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveStored(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
        return;
      }
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore storage quota errors
    }
  }

  const rawStoredEndpoint = loadStored(STORAGE_ENDPOINT_KEY, DEFAULT_ENDPOINT);
  let endpointUrl = sanitizeEndpointUrl(rawStoredEndpoint);
  if (typeof rawStoredEndpoint === 'string' && rawStoredEndpoint !== endpointUrl) {
    saveStored(STORAGE_ENDPOINT_KEY, endpointUrl);
  }

  let paused = false;
  let serverStatus = 'connecting'; // 'connecting' | 'online' | 'offline'
  let forwardedCount = 0;
  let wsFramesCaptured = 0;
  let fiberEventsCaptured = 0;
  let domEventsCaptured = 0;
  let lastRttMs = null;
  let lastErrorText = '';
  let inFlight = false;
  let microtaskFlushQueued = false;
  let heartbeatInFlight = false;
  let lastHeartbeatSentAt = 0;
  let retryBackoffMs = 0;
  let nextRetryAt = 0;
  let keepaliveWorker = null;
  let domReadyBooted = false;

  /** @type {Array<Record<string, unknown>>} */
  const outboundQueue = [];
  const seenMsgIds = new Set();
  /** @type {WeakMap<Element, string>} */
  const seenNodeSignature = new WeakMap();
  /** @type {WeakMap<object, string>} */
  const fiberObjMsgIds = new WeakMap();
  /** @type {Map<Element, { observer: MutationObserver, isBottom: boolean }>} */
  const activeObservers = new Map();
  const wrappedWebSocketCtors = new WeakSet();

  let anonSeq = 0;
  let fiberSyntheticSeq = 0;

  function getRoomIdFromUrl() {
    const pathname =
      typeof window !== 'undefined' && window && window.location && window.location.pathname
        ? window.location.pathname
        : '';
    const match = /\/(\d+)/.exec(pathname);
    return match ? match[1] : '';
  }

  function getHookMode() {
    if (wsFramesCaptured > 0 && fiberEventsCaptured > 0) return 'ws+fiber';
    if (wsFramesCaptured > 0 && domEventsCaptured > 0) return 'ws+dom';
    if (wsFramesCaptured > 0) return 'ws';
    if (fiberEventsCaptured > 0 && domEventsCaptured > 0) return 'hybrid';
    if (fiberEventsCaptured > 0) return 'fiber';
    if (domEventsCaptured > 0) return 'dom';
    if (activeObservers.size > 0) return 'hybrid';
    return 'none';
  }

  function isHookAttached() {
    return wsFramesCaptured > 0 || activeObservers.size > 0 || fiberEventsCaptured > 0;
  }

  function getPillVisualState() {
    if (paused) {
      return { state: 'paused', label: '已暂停' };
    }
    if (serverStatus === 'offline') {
      return { state: 'disconnected', label: '未连接' };
    }
    if (serverStatus === 'connecting') {
      return { state: 'connecting', label: '连接中' };
    }
    if (isHookAttached()) {
      const mode = getHookMode();
      const rttSuffix = lastRttMs !== null ? ` · ${lastRttMs}ms` : '';
      if (mode === 'ws+fiber') {
        return { state: 'connected', label: `⚡ WS+Fiber${rttSuffix}` };
      }
      if (mode === 'ws+dom') {
        return { state: 'connected', label: `⚡ WS+DOM${rttSuffix}` };
      }
      if (mode === 'ws') {
        return { state: 'connected', label: `⚡ 极速 WS${rttSuffix}` };
      }
      const modeLabel =
        mode === 'fiber' ? 'fiber' : mode === 'dom' ? 'dom' : 'fiber/dom';
      const prefix = lastRttMs !== null ? '⚡ ' : '';
      return {
        state: 'connected',
        label: `${prefix}已挂载 obs=${activeObservers.size} · ${modeLabel}${rttSuffix}`,
      };
    }
    return {
      state: 'warning',
      label: '服务在线 · 等待直播间弹幕挂载 obs=0',
    };
  }

  function strId(val) {
    if (val === undefined || val === null) return '';
    if (typeof val === 'string') return val.trim();
    if (typeof val === 'bigint') return val.toString();
    if (typeof val === 'number' && Number.isFinite(val)) return String(Math.trunc(val));
    return '';
  }

  function validId(val) {
    const s = strId(val);
    if (!s || /^0+$/.test(s) || s === '-1' || s.toLowerCase() === 'unknown') return '';
    return s;
  }

  function toNumericUid(val) {
    const s = validId(val);
    return /^[1-9]\d{0,23}$/.test(s) ? s : '';
  }

  function toOptNonNegInt(val) {
    if (val === undefined || val === null || val === '') return undefined;
    if (typeof val === 'boolean') return undefined;
    if (typeof val === 'string' && !val.trim()) return undefined;
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
  }

  function toOptPosInt(val) {
    const n = toOptNonNegInt(val);
    return n !== undefined && n > 0 ? n : undefined;
  }

  function normalizeFollowStatus(val, invalidFlag) {
    if (invalidFlag === true || invalidFlag === 1 || invalidFlag === 'true') return undefined;
    if (typeof val === 'number') {
      if (val === 0 || val === 1 || val === 2) return val;
      return undefined;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed === '0') return 0;
      if (trimmed === '1') return 1;
      if (trimmed === '2') return 2;
      return undefined;
    }
    return undefined;
  }

  function normalizeFansClubStatus(val) {
    if (typeof val === 'number') {
      if (val === 0 || val === 1 || val === 2) return val;
      return undefined;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed === '0') return 0;
      if (trimmed === '1') return 1;
      if (trimmed === '2') return 2;
      return undefined;
    }
    return undefined;
  }

  /**
   * Computes a deterministic 64-bit hex pseudo-UID (`dom_<16hex>`) from a normalized
   * nickname so viewers in DOM fallback (or Fiber nodes missing UID) keep stable
   * player identity across `1` -> `3` commands.
   */
  function makeDomPseudoUid(nickname) {
    const raw = typeof nickname === 'string' ? nickname : '';
    const nfkc = typeof raw.normalize === 'function' ? raw.normalize('NFKC') : raw;
    const normalized = nfkc.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!normalized || normalized === '神秘玩家') return '';

    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < normalized.length; i++) {
      const ch = normalized.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= ch + (i + 1) * 31;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
    const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
    return `dom_${p1}${p2}`;
  }

  function getOrCreateFiberMsgId(msgObj, method) {
    if (!msgObj || typeof msgObj !== 'object') {
      return `fiber-${method || 'msg'}-${Date.now()}-${++fiberSyntheticSeq}`;
    }
    let id = fiberObjMsgIds.get(msgObj);
    if (!id) {
      id = `fiber-${method || 'msg'}-${Date.now()}-${++fiberSyntheticSeq}`;
      fiberObjMsgIds.set(msgObj, id);
    }
    return id;
  }

  function extractFiberBadges(user) {
    const lists = [
      user.badge_image_list_v2,
      user.badgeImageListV2,
      user.badge_image_list,
      user.badgeImageList,
    ];
    const badges = [];
    const seen = new Set();
    for (const list of lists) {
      if (!Array.isArray(list) || list.length === 0) continue;
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const imageType = Number(item.image_type ?? item.imageType ?? -1);
        const content = item.content && typeof item.content === 'object' ? item.content : null;
        const alt = String(
          (content && (content.alternative_text || content.alternativeText || content.name)) || ''
        ).trim();
        const urlList = item.url_list || item.urlList || item.url_list_list || item.urlListList;
        const urls = Array.isArray(urlList) ? urlList.filter((u) => typeof u === 'string') : [];
        let label = alt;
        if (imageType === 59 && !label) {
          const isYearly = urls.some((u) => u.includes('subscribe_new_yearly') || u.includes('yearly'));
          label = isYearly ? 'V年' : 'V';
        }
        if (label && !seen.has(label)) {
          seen.add(label);
          badges.push(label);
        }
      }
      if (badges.length > 0) break;
    }
    return badges;
  }

  function rememberMsgId(id) {
    if (!id) return true;
    if (seenMsgIds.has(id)) return false;
    seenMsgIds.add(id);
    if (seenMsgIds.size > SEEN_ID_LIMIT) {
      const oldest = seenMsgIds.values().next().value;
      if (oldest !== undefined) seenMsgIds.delete(oldest);
    }
    return true;
  }

  function firstAvatarUrl(user) {
    if (!user || typeof user !== 'object') return '';
    const thumb = user.avatar_thumb || user.avatarThumb;
    if (thumb && typeof thumb === 'object') {
      const list = thumb.url_list || thumb.urlList || thumb.url_list_list || thumb.urlListList;
      if (Array.isArray(list) && typeof list[0] === 'string') {
        return list[0];
      }
    }
    return typeof user.avatar === 'string' ? user.avatar : '';
  }

  function extractUserFields(user, msgId) {
    const fallbackAnonId = `anon:${validId(msgId) || `${Date.now()}-${++anonSeq}`}`;
    if (!user || typeof user !== 'object') {
      return {
        user_id: fallbackAnonId,
        user_nickName: '神秘玩家',
        isAnonymous: true,
        user_is_anonymous: true,
      };
    }

    const numericUid = toNumericUid(user.id_str || user.idStr || user.id);
    const secUid = validId(user.sec_uid || user.secUid);
    const shortId = validId(user.short_id || user.shortId || user.display_id || user.displayId);
    // Douyin Protobuf User.mystery_man enum: 1 = normal public viewer, 2 = true mystery man (神秘人)
    const explicitAnonymous = Boolean(
      user.is_anonymous === true ||
        user.isAnonymous === true ||
        Number(user.mystery_man ?? user.mysteryMan ?? 0) === 2
    );

    const rawNick = String(user.nickname || user.nickName || user.nick_name || '').trim();
    const nickname = rawNick || '神秘玩家';
    const hasIdentity = Boolean(numericUid || secUid || shortId);

    // When Fiber UID is missing on a non-anonymous user with a real nickname,
    // use deterministic dom_<hash(nickname)> with isAnonymous=false so `1` -> `3` keeps identity!
    const pseudoUid = !explicitAnonymous && !hasIdentity ? makeDomPseudoUid(rawNick) : '';
    const isAnonymous = explicitAnonymous || (!hasIdentity && !pseudoUid);
    const userId = numericUid || secUid || shortId || pseudoUid || fallbackAnonId;

    const avatar = firstAvatarUrl(user);

    let gender = '';
    if (user.gender === 1 || user.gender === '1') gender = '男';
    else if (user.gender === 2 || user.gender === '2') gender = '女';

    const followInfo = user.follow_info || user.followInfo;
    const invalidFollow =
      followInfo && (followInfo.invalid_follow_status || followInfo.invalidFollowStatus);
    const followStatus = normalizeFollowStatus(
      followInfo && (followInfo.follow_status !== undefined || followInfo.followStatus !== undefined)
        ? (followInfo.follow_status ?? followInfo.followStatus)
        : (user.follow_status ?? user.followStatus),
      invalidFollow
    );

    const payGradeObj = user.pay_grade || user.payGrade;
    const payGrade = toOptNonNegInt(
      payGradeObj && payGradeObj.level !== undefined
        ? payGradeObj.level
        : (user.pay_level ?? user.payLevel ?? user.consume_diamond_level ?? user.level)
    );

    const fansClub = user.fans_club || user.fansClub;
    const fansData = fansClub && fansClub.data ? fansClub.data : fansClub;
    const fansName =
      fansData && (fansData.club_name || fansData.clubName || fansData.name)
        ? String(fansData.club_name || fansData.clubName || fansData.name).trim()
        : '';
    const fansClubLevel = toOptNonNegInt(fansData && fansData.level);
    const fansClubStatus = normalizeFansClubStatus(
      fansData && (fansData.user_fans_club_status ?? fansData.userFansClubStatus ?? fansData.status)
    );
    const fansClubAnchorId = validId(fansData && (fansData.anchor_id ?? fansData.anchorId));

    const badges = extractFiberBadges(user);

    return {
      user_id: userId,
      ...(numericUid ? { numericUid, user_numeric_uid: numericUid } : {}),
      ...(secUid ? { secUid, user_sec_uid: secUid } : {}),
      ...(shortId ? { shortId } : {}),
      user_nickName: nickname,
      ...(avatar ? { user_avatar: avatar } : {}),
      ...(gender ? { user_gender: gender } : {}),
      ...(followStatus !== undefined
        ? { followStatus, user_follow_status: followStatus }
        : {}),
      ...(payGrade !== undefined
        ? { payGrade, user_level_value: String(payGrade) }
        : {}),
      ...(fansName ? { user_fans_light_level_name: fansName } : {}),
      ...(fansClubLevel !== undefined
        ? { fansClubLevel, user_fans_light_level_value: String(fansClubLevel) }
        : {}),
      ...(fansClubStatus !== undefined
        ? { fansClubStatus, user_fans_light_status: fansClubStatus }
        : {}),
      ...(fansClubAnchorId
        ? { fansClubAnchorId, user_fans_anchor_id: fansClubAnchorId }
        : {}),
      ...(badges.length > 0 ? { user_badges: badges } : {}),
      ...(isAnonymous
        ? { isAnonymous: true, user_is_anonymous: true }
        : { isAnonymous: false, user_is_anonymous: false }),
    };
  }

  /**
   * Inspects React __reactProps$ / __reactFiber$ attached to a Douyin chat DOM node
   * to locate the raw Douyin Webcast message object.
   */
  function findMessageObjectFromNode(rootNode) {
    if (!(rootNode instanceof Element)) return null;

    const candidates = [rootNode];
    // Also inspect shallow descendants (up to 6 nodes) where Douyin mounts item props
    if (typeof rootNode.querySelectorAll === 'function') {
      const children = rootNode.querySelectorAll('*');
      for (let i = 0; i < Math.min(children.length, 6); i++) {
        candidates.push(children[i]);
      }
    }

    for (const el of candidates) {
      const keys = Object.keys(el);
      for (const key of keys) {
        if (key.startsWith('__reactProps$')) {
          const msg = extractMessageFromProps(el[key]);
          if (msg) return msg;
        }
        if (key.startsWith('__reactFiber$')) {
          let fiber = el[key];
          let hops = 0;
          while (fiber && hops < 6) {
            const msg = extractMessageFromProps(fiber.memoizedProps);
            if (msg) return msg;
            fiber = fiber.return;
            hops++;
          }
        }
      }
    }
    return null;
  }

  function extractMessageFromProps(props) {
    if (!props || typeof props !== 'object') return null;

    const direct = props.message || props.msg || props.data;
    if (isDouyinMessageObj(direct)) return direct;

    const childProps = props.children && props.children.props;
    if (childProps && typeof childProps === 'object') {
      const childMsg = childProps.message || childProps.msg || childProps.data;
      if (isDouyinMessageObj(childMsg)) return childMsg;
    }

    if (Array.isArray(props.children)) {
      for (const child of props.children) {
        if (child && child.props) {
          const arrMsg = child.props.message || child.props.msg;
          if (isDouyinMessageObj(arrMsg)) return arrMsg;
        }
      }
    }

    return null;
  }

  function isDouyinMessageObj(obj) {
    if (!obj || typeof obj !== 'object') return false;
    return Boolean(
      obj.method ||
        (obj.payload &&
          typeof obj.payload === 'object' &&
          (obj.payload.common || obj.payload.user || obj.payload.gift)) ||
        (obj.common &&
          typeof obj.common === 'object' &&
          (obj.common.method || obj.common.msg_id || obj.common.msgId))
    );
  }

  function convertFiberMessageToPayload(msgObj) {
    const payload = msgObj.payload && typeof msgObj.payload === 'object' ? msgObj.payload : msgObj;
    const common = payload.common && typeof payload.common === 'object' ? payload.common : {};
    const method = String(msgObj.method || payload.method || common.method || '');
    const rawMsgId = strId(common.msg_id || common.msgId || msgObj.msgId || payload.msgId);
    const msgId = rawMsgId || getOrCreateFiberMsgId(msgObj, method);
    const roomId = strId(common.room_id || common.roomId) || getRoomIdFromUrl();
    const userFields = extractUserFields(payload.user || msgObj.user, msgId);

    const base = {
      msg_id: msgId,
      ...(roomId ? { room_id: roomId } : {}),
      ...userFields,
      timestamp: Date.now(),
    };

    switch (method) {
      case 'WebcastChatMessage':
      case 'WebcastEmojiChatMessage': {
        const content = String(payload.content || '').trim();
        if (!content) return null;
        return { ...base, message_type: 'text', content };
      }

      case 'WebcastMemberMessage': {
        const isSetToAdmin = Boolean(
          payload.is_set_to_admin === true ||
            payload.isSetToAdmin === true ||
            payload.is_set_to_admin === 1
        );
        if (isSetToAdmin) return null;

        const rawAction = payload.action;
        let enterAction;
        if (rawAction !== undefined && rawAction !== null && rawAction !== '') {
          const actionInt = Math.trunc(Number(rawAction));
          if (Number.isFinite(actionInt) && actionInt !== 0 && actionInt !== 1) {
            return null;
          }
          if (actionInt === 1) {
            enterAction = 1;
          }
        }

        const enterTipType = toOptNonNegInt(
          payload.user_enter_tip_type ??
            payload.userEnterTipType ??
            payload.enter_type ??
            payload.enterType
        );
        const memberCount = toOptNonNegInt(payload.member_count ?? payload.memberCount);
        const isTopUser = Boolean(payload.is_top_user || payload.isTopUser);
        const hasVipEntrance = Boolean(
          payload.effect_config ||
            payload.effectConfig ||
            payload.enter_effect_config ||
            payload.enterEffectConfig ||
            isTopUser
        );

        return {
          ...base,
          message_type: 'join',
          ...(enterAction !== undefined
            ? { enterAction, enter_action: enterAction }
            : {}),
          ...(enterTipType !== undefined ? { enter_tip_type: enterTipType } : {}),
          ...(hasVipEntrance ? { has_vip_entrance: true } : {}),
          ...(isTopUser ? { is_top_user: true } : {}),
          ...(memberCount !== undefined ? { online_viewers: memberCount } : {}),
        };
      }

      case 'WebcastLikeMessage': {
        const count = Number(payload.count || 1);
        return {
          ...base,
          message_type: 'like',
          like_count: Number.isFinite(count) && count > 0 ? Math.floor(count) : 1,
        };
      }

      case 'WebcastGiftMessage': {
        const gift = payload.gift && typeof payload.gift === 'object' ? payload.gift : {};
        const giftName = String(gift.name || payload.giftName || '未知礼物').trim();
        const giftId = strId(gift.id || payload.gift_id || payload.giftId) || giftName;
        const diamondCount = Number(gift.diamond_count || gift.diamondCount || 0);
        const groupCount = toOptPosInt(payload.group_count ?? payload.groupCount);
        const comboCount =
          toOptPosInt(payload.repeat_count ?? payload.repeatCount) ??
          toOptPosInt(payload.combo_count ?? payload.comboCount) ??
          1;
        const totalCount =
          toOptPosInt(payload.total_count ?? payload.totalCount) ?? comboCount;
        const groupId = validId(payload.group_id || payload.groupId);
        const rawRepeatEnd =
          payload.repeat_end !== undefined ? payload.repeat_end : payload.repeatEnd;
        const explicitRepeatEnd =
          rawRepeatEnd === true ||
          rawRepeatEnd === 1 ||
          rawRepeatEnd === '1' ||
          rawRepeatEnd === 'true';
        // Single-shot gift (no explicit combo group_id and count <= 1) MUST set gift_repeat_end=true
        // so consecutive separate 1x sends are never dropped as a stale combo by server/bridge dedup,
        // while real multi-hit combos (group_id present or comboCount > 1) keep incremental delta tracking.
        const isSingleShotGift = !groupId && comboCount <= 1;
        const repeatEnd = explicitRepeatEnd || isSingleShotGift;
        const giftIcon = firstAvatarUrl({ avatar_thumb: gift.image || gift.icon });
        const giftType = toOptNonNegInt(gift.type);
        const fanTicketCount = toOptNonNegInt(
          payload.fan_ticket_count ?? payload.fanTicketCount
        );
        const effectiveUnits = comboCount * Math.max(1, groupCount || 1);

        return {
          ...base,
          event_id: msgId,
          message_type: 'gift',
          gift_id: giftId,
          gift_name: giftName,
          ...(diamondCount > 0 ? { gift_diamond_count: diamondCount } : {}),
          gift_combo_count: String(comboCount),
          gift_total_count: String(totalCount),
          ...(groupCount !== undefined
            ? { groupCount, gift_group_count: groupCount }
            : {}),
          ...(giftType !== undefined ? { gift_type: giftType } : {}),
          ...(fanTicketCount !== undefined
            ? { gift_fan_ticket_count: fanTicketCount }
            : {}),
          ...(groupId ? { gift_group_id: groupId } : {}),
          gift_repeat_end: repeatEnd,
          ...(giftIcon ? { gift_icon: giftIcon } : {}),
          message_describe: `${base.user_nickName} 送出了 ${giftName} x${effectiveUnits}`,
        };
      }

      case 'WebcastSocialMessage': {
        const action = Number(payload.action || 0);
        if (action === 1) return { ...base, message_type: 'follow' };
        if (action === 3) return { ...base, message_type: 'share' };
        return null;
      }

      case 'WebcastFansclubMessage': {
        const typeNum = Number(payload.type ?? payload.action ?? 2);
        const content = String(payload.content || '');
        const lvlMatch = /(\d+)级/.exec(content);
        return {
          ...base,
          message_type: 'fansclub',
          fansclub_action: typeNum === 1 ? 'UPGRADE' : 'JOIN',
          fansclub_level: lvlMatch ? Number(lvlMatch[1]) : 1,
        };
      }

      default:
        return null;
    }
  }

  /**
   * Graceful DOM text fallback if Douyin changes React Fiber internals on a chat node.
   * Rejects colons in system-action nicknames so regular chat cannot spoof gifts/follows.
   * Computes deterministic `dom_<hash(nickname)>` with `isAnonymous: false` for identity continuity.
   */
  function fallbackParseDomNode(el, isBottomContainer) {
    if (!el || typeof el.textContent !== 'string') return null;
    const text = el.textContent.replace(/\s+/g, ' ').trim();
    if (!text || text.length > 300) return null;

    const roomId = getRoomIdFromUrl();
    const stableHash = `dom-${roomId}-${text.slice(0, 64)}-${Math.floor(Date.now() / 1500)}`;

    function makeDomUser(nick) {
      const pseudoUid = makeDomPseudoUid(nick);
      if (pseudoUid) {
        return {
          user_id: pseudoUid,
          user_nickName: nick,
          isAnonymous: false,
          user_is_anonymous: false,
        };
      }
      return {
        user_id: `anon:${stableHash}`,
        user_nickName: '神秘玩家',
        isAnonymous: true,
        user_is_anonymous: true,
      };
    }

    // Pattern: "<nick> 送出了 <gift> x<count>" / "<nick> 送出 <gift> ×<count>" / "<nick> 送给主播 <gift>"
    const giftMatch =
      /^([^:：]{1,32}?)\s*送(?:出了|出|给主播)\s*(.+?)(?:\s*[xX×*]\s*(\d+))?$/.exec(
        text
      );
    if (giftMatch) {
      const nick = giftMatch[1].trim();
      const giftName = giftMatch[2].trim();
      const count = giftMatch[3] ? Math.max(1, Number(giftMatch[3]) || 1) : 1;
      if (nick && giftName) {
        return {
          msg_id: stableHash,
          event_id: stableHash,
          room_id: roomId,
          message_type: 'gift',
          ...makeDomUser(nick),
          gift_id: giftName,
          gift_name: giftName,
          gift_combo_count: String(count),
          gift_total_count: String(count),
          gift_repeat_end: count <= 1,
          message_describe: text,
          timestamp: Date.now(),
        };
      }
    }

    // Pattern: "<nick> 关注了主播" / "<nick> 关注了直播间"
    const followMatch = /^([^:：]{1,32}?)\s*关注了(?:主播|直播间)$/.exec(text);
    if (followMatch) {
      const nick = followMatch[1].trim();
      if (nick) {
        return {
          msg_id: stableHash,
          room_id: roomId,
          message_type: 'follow',
          ...makeDomUser(nick),
          timestamp: Date.now(),
        };
      }
    }

    // Pattern: "<nick> 分享了直播间"
    const shareMatch = /^([^:：]{1,32}?)\s*分享了直播间$/.exec(text);
    if (shareMatch) {
      const nick = shareMatch[1].trim();
      if (nick) {
        return {
          msg_id: stableHash,
          room_id: roomId,
          message_type: 'share',
          ...makeDomUser(nick),
          timestamp: Date.now(),
        };
      }
    }

    // Pattern: "<nickname> 来了"
    const joinMatch = /^([^:：]{1,32}?)\s*来了$/.exec(text);
    if (joinMatch && isBottomContainer) {
      const nick = joinMatch[1].trim();
      return {
        msg_id: stableHash,
        room_id: roomId,
        message_type: 'join',
        ...makeDomUser(nick),
        timestamp: Date.now(),
      };
    }

    // Pattern: "<nickname> 为主播点赞了(15)"
    const likeMatch = /^([^:：]{1,32}?)\s*为主播点赞(?:了)?(?:\(?(\d+)\)?)?/.exec(
      text
    );
    if (likeMatch) {
      const nick = likeMatch[1].trim();
      return {
        msg_id: stableHash,
        room_id: roomId,
        message_type: 'like',
        ...makeDomUser(nick),
        like_count: likeMatch[2] ? Number(likeMatch[2]) : 1,
        timestamp: Date.now(),
      };
    }

    // Pattern: "<nickname>：消息内容" or "<nickname>: 消息内容"
    const chatMatch = /^([^:：]{1,32})[:：]\s*(.+)$/.exec(text);
    if (chatMatch && !isBottomContainer) {
      const nick = chatMatch[1].trim();
      const content = chatMatch[2].trim();
      if (!content) return null;
      return {
        msg_id: stableHash,
        room_id: roomId,
        message_type: 'text',
        ...makeDomUser(nick),
        content,
        timestamp: Date.now(),
      };
    }

    return null;
  }

  function getEventDropPriority(evt) {
    const t = evt && typeof evt.message_type === 'string' ? evt.message_type : '';
    // Priority 0 (drop first under surge): passive enters / member / room stats
    if (t === 'join' || t === 'member' || t === 'enter' || t === 'room_stats') {
      return 0;
    }
    // Priority 1 (drop second): likes / shares
    if (t === 'like' || t === 'share') {
      return 1;
    }
    // Priority 2 (preserve longest): chat/text, gift, follow, fansclub
    return 2;
  }

  /**
   * Trims `outboundQueue` in-place to `MAX_QUEUE_SIZE`, dropping passive
   * `join`/`member`/`enter` events before `like`/`share`, and preserving
   * `text`/`chat`/`gift`/`follow`/`fansclub` whenever possible.
   */
  function trimOutboundQueue(preferTail) {
    if (outboundQueue.length <= MAX_QUEUE_SIZE) return;
    let toDrop = outboundQueue.length - MAX_QUEUE_SIZE;
    const dropIndices = new Set();
    const len = outboundQueue.length;

    for (let prio = 0; prio <= 2 && toDrop > 0; prio++) {
      if (preferTail) {
        for (let i = len - 1; i >= 0 && toDrop > 0; i--) {
          if (!dropIndices.has(i) && getEventDropPriority(outboundQueue[i]) === prio) {
            dropIndices.add(i);
            toDrop--;
          }
        }
      } else {
        for (let i = 0; i < len && toDrop > 0; i++) {
          if (!dropIndices.has(i) && getEventDropPriority(outboundQueue[i]) === prio) {
            dropIndices.add(i);
            toDrop--;
          }
        }
      }
    }

    let writeIdx = 0;
    for (let i = 0; i < len; i++) {
      if (!dropIndices.has(i)) {
        outboundQueue[writeIdx++] = outboundQueue[i];
      }
    }
    outboundQueue.length = writeIdx;
  }

  function scheduleMicrotaskFlush() {
    if (
      paused ||
      inFlight ||
      outboundQueue.length === 0 ||
      Date.now() < nextRetryAt ||
      microtaskFlushQueued
    ) {
      return;
    }
    microtaskFlushQueued = true;
    Promise.resolve().then(() => {
      microtaskFlushQueued = false;
      flushQueue();
    });
  }

  function enqueuePayload(payload) {
    outboundQueue.push(payload);
    if (outboundQueue.length > MAX_QUEUE_SIZE) {
      trimOutboundQueue(false);
    }
    scheduleMicrotaskFlush();
  }

  function processAddedElement(el, isBottomContainer) {
    if (paused || !(el instanceof Element)) return;

    let payload = null;
    let extractedVia = 'none';
    const fiberMsg = findMessageObjectFromNode(el);
    if (fiberMsg) {
      payload = convertFiberMessageToPayload(fiberMsg);
      const fiberMethod = String(
        fiberMsg.method ||
          (fiberMsg.payload && fiberMsg.payload.method) ||
          (fiberMsg.common && fiberMsg.common.method) ||
          (fiberMsg.payload && fiberMsg.payload.common && fiberMsg.payload.common.method) ||
          ''
      );
      if (!payload && fiberMethod) {
        // Intentionally ignored Fiber message (e.g. MemberMessage action=7 admin promotion or unfollow)
        return;
      }
      if (payload) {
        extractedVia = 'fiber';
      }
    }
    if (!payload) {
      payload = fallbackParseDomNode(el, isBottomContainer);
      if (payload) {
        extractedVia = 'dom';
      }
    }
    if (!payload) return;

    // Safe per-node signature dedup so reused bottom-message nodes fire on new text
    // while identical characterData / re-render mutations never double-fire.
    const nodeSig =
      extractedVia === 'fiber'
        ? `f:${payload.message_type}:${payload.msg_id || ''}:${payload.gift_combo_count || ''}:${payload.gift_repeat_end ? 1 : 0}`
        : `d:${typeof el.textContent === 'string' ? el.textContent.replace(/\s+/g, ' ').trim() : ''}`;
    if (seenNodeSignature.get(el) === nodeSig) return;
    seenNodeSignature.set(el, nodeSig);

    const dedupId = payload.msg_id
      ? payload.message_type === 'gift'
        ? `${payload.message_type}:${payload.msg_id}:${payload.gift_combo_count || 1}:${payload.gift_repeat_end ? 1 : 0}`
        : `${payload.message_type}:${payload.msg_id}`
      : '';
    if (dedupId && !rememberMsgId(dedupId)) return;

    const prevMode = getHookMode();
    const wasAttached = isHookAttached();
    if (extractedVia === 'fiber') {
      fiberEventsCaptured += 1;
    } else if (extractedVia === 'dom') {
      domEventsCaptured += 1;
    }
    if (getHookMode() !== prevMode || isHookAttached() !== wasAttached) {
      renderPill();
    }

    enqueuePayload(payload);
  }

  function requeueFailedBatch(batch) {
    if (!Array.isArray(batch) || batch.length === 0) return;
    outboundQueue.unshift(...batch);
    if (outboundQueue.length > MAX_QUEUE_SIZE) {
      trimOutboundQueue(true);
    }
  }

  function computeNextBackoffMs(currentMs) {
    if (!currentMs || currentMs < INITIAL_RETRY_BACKOFF_MS) {
      return INITIAL_RETRY_BACKOFF_MS;
    }
    return Math.min(MAX_RETRY_BACKOFF_MS, currentMs * 2);
  }

  function flushQueue() {
    if (paused || inFlight || outboundQueue.length === 0) return;
    if (Date.now() < nextRetryAt) return;

    if (typeof GM_xmlhttpRequest !== 'function') {
      serverStatus = 'offline';
      lastErrorText = 'GM_xmlhttpRequest unavailable';
      renderPill();
      return;
    }

    endpointUrl = sanitizeEndpointUrl(endpointUrl);
    const batch = outboundQueue.splice(0, MAX_BATCH_SIZE);
    const reqStartedAt = Date.now();
    inFlight = true;

    GM_xmlhttpRequest({
      method: 'POST',
      url: endpointUrl,
      headers: {
        'Content-Type': 'application/json',
      },
      data: JSON.stringify(batch),
      timeout: 4000,
      onload(res) {
        inFlight = false;
        if (res.status >= 200 && res.status < 300) {
          lastRttMs = Math.max(0, Date.now() - reqStartedAt);
          retryBackoffMs = 0;
          nextRetryAt = 0;
          forwardedCount += batch.length;
          serverStatus = 'online';
          lastErrorText = '';
          renderPill();
          if (outboundQueue.length > 0) {
            scheduleMicrotaskFlush();
          }
        } else {
          if (res.status >= 500 || res.status === 429) {
            requeueFailedBatch(batch);
          }
          retryBackoffMs = computeNextBackoffMs(retryBackoffMs);
          nextRetryAt = Date.now() + retryBackoffMs;
          serverStatus = 'offline';
          lastErrorText = `HTTP ${res.status}`;
          renderPill();
        }
      },
      onerror() {
        inFlight = false;
        requeueFailedBatch(batch);
        retryBackoffMs = computeNextBackoffMs(retryBackoffMs);
        nextRetryAt = Date.now() + retryBackoffMs;
        serverStatus = 'offline';
        lastErrorText = '无法连接本地服务器';
        renderPill();
      },
      ontimeout() {
        inFlight = false;
        requeueFailedBatch(batch);
        retryBackoffMs = computeNextBackoffMs(retryBackoffMs);
        nextRetryAt = Date.now() + retryBackoffMs;
        serverStatus = 'offline';
        lastErrorText = '请求超时';
        renderPill();
      },
    });
  }

  /* ==========================================================================
   * Non-Intrusive Read-Only Douyin WebSocket Tap (Installed at document-start)
   * ========================================================================== */

  function isArrayBufferLike(val) {
    if (!val || typeof val !== 'object') return false;
    if (typeof ArrayBuffer === 'function' && val instanceof ArrayBuffer) return true;
    return Object.prototype.toString.call(val) === '[object ArrayBuffer]';
  }

  function isArrayBufferViewLike(val) {
    if (!val || typeof val !== 'object') return false;
    if (typeof ArrayBuffer === 'function' && ArrayBuffer.isView(val)) return true;
    return (
      isArrayBufferLike(val.buffer) &&
      typeof val.byteOffset === 'number' &&
      typeof val.byteLength === 'number'
    );
  }

  function isBlobLike(val) {
    if (!val || typeof val !== 'object') return false;
    if (typeof Blob === 'function' && val instanceof Blob) return true;
    const tag = Object.prototype.toString.call(val);
    return tag === '[object Blob]' && (typeof val.arrayBuffer === 'function' || typeof FileReader === 'function');
  }

  function bytesToBase64(bytes) {
    const len = bytes.length;
    if (typeof btoa === 'function') {
      const CHUNK = 8192;
      let binary = '';
      for (let i = 0; i < len; i += CHUNK) {
        const end = i + CHUNK < len ? i + CHUNK : len;
        binary += String.fromCharCode.apply(null, bytes.subarray(i, end));
      }
      return btoa(binary);
    }
    let out = '';
    for (let i = 0; i < len; i += 3) {
      const b0 = bytes[i];
      const has1 = i + 1 < len;
      const has2 = i + 2 < len;
      const b1 = has1 ? bytes[i + 1] : 0;
      const b2 = has2 ? bytes[i + 2] : 0;
      const triple = (b0 << 16) | (b1 << 8) | b2;
      out += BASE64_CHARS[(triple >> 18) & 63];
      out += BASE64_CHARS[(triple >> 12) & 63];
      out += has1 ? BASE64_CHARS[(triple >> 6) & 63] : '=';
      out += has2 ? BASE64_CHARS[triple & 63] : '=';
    }
    return out;
  }

  function isDouyinWebcastWsUrl(rawUrl) {
    const urlStr =
      typeof rawUrl === 'string'
        ? rawUrl
        : rawUrl && typeof rawUrl.href === 'string'
          ? rawUrl.href
          : String(rawUrl || '');
    if (!urlStr) return false;
    try {
      const parsed = new URL(urlStr);
      const host = parsed.hostname.toLowerCase();
      if (
        host === '127.0.0.1' ||
        host === 'localhost' ||
        host === '::1' ||
        host === '[::1]' ||
        host === '0.0.0.0' ||
        host.endsWith('.local')
      ) {
        return false;
      }
    } catch {
      if (/(?:^|\/\/)(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(urlStr)) {
        return false;
      }
    }
    return /webcast|frontier|douyin\.com/i.test(urlStr);
  }

  function forwardWsFrameBytes(bytes) {
    if (paused || !bytes) return;
    const len = bytes.byteLength;
    if (len < MIN_WS_FRAME_BYTES || len > MAX_WS_FRAME_BYTES) return;

    const b64 = bytesToBase64(bytes);
    if (!b64) return;

    const prevMode = getHookMode();
    const wasAttached = isHookAttached();
    wsFramesCaptured += 1;
    if (getHookMode() !== prevMode || isHookAttached() !== wasAttached) {
      renderPill();
    }

    const roomId = getRoomIdFromUrl();
    enqueuePayload({
      message_type: 'raw_push_frame',
      payload_b64: b64,
      ...(roomId ? { room_id: roomId } : {}),
      timestamp: Date.now(),
    });
  }

  function onWsMessage(event) {
    if (paused || !event) return;
    try {
      const data = event.data;
      if (data === undefined || data === null || typeof data === 'string') return;
      if (isArrayBufferLike(data)) {
        if (data.byteLength < MIN_WS_FRAME_BYTES || data.byteLength > MAX_WS_FRAME_BYTES) return;
        forwardWsFrameBytes(new Uint8Array(data));
        return;
      }
      if (isArrayBufferViewLike(data)) {
        if (data.byteLength < MIN_WS_FRAME_BYTES || data.byteLength > MAX_WS_FRAME_BYTES) return;
        forwardWsFrameBytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        return;
      }
      if (isBlobLike(data)) {
        if (
          typeof data.size === 'number' &&
          (data.size < MIN_WS_FRAME_BYTES || data.size > MAX_WS_FRAME_BYTES)
        ) {
          return;
        }
        if (typeof data.arrayBuffer === 'function') {
          data
            .arrayBuffer()
            .then((buf) => {
              if (!paused && buf) {
                forwardWsFrameBytes(new Uint8Array(buf));
              }
            })
            .catch(() => {});
        } else if (typeof FileReader === 'function') {
          const reader = new FileReader();
          reader.onload = () => {
            if (!paused && reader.result && isArrayBufferLike(reader.result)) {
              forwardWsFrameBytes(new Uint8Array(reader.result));
            }
          };
          reader.readAsArrayBuffer(data);
        }
      }
    } catch {
      // Passive read-only tap must never disrupt Douyin's own WebSocket handlers
    }
  }

  function installWebSocketTap() {
    const targetWin =
      typeof unsafeWindow !== 'undefined' && unsafeWindow
        ? unsafeWindow
        : typeof window !== 'undefined'
          ? window
          : null;
    if (!targetWin || typeof targetWin.WebSocket !== 'function') {
      return false;
    }
    const NativeWebSocket = targetWin.WebSocket;
    if (wrappedWebSocketCtors.has(NativeWebSocket) || NativeWebSocket[WS_TAP_SYMBOL]) {
      return true;
    }
    if (typeof Proxy !== 'function' || typeof Reflect !== 'object') {
      return false;
    }
    try {
      const WrappedWebSocket = new Proxy(NativeWebSocket, {
        get(target, prop, receiver) {
          if (prop === WS_TAP_SYMBOL) return true;
          return Reflect.get(target, prop, receiver);
        },
        construct(target, args, newTarget) {
          const constructTarget = newTarget === WrappedWebSocket ? target : newTarget;
          const ws = Reflect.construct(target, args, constructTarget);
          try {
            if (
              args &&
              args.length > 0 &&
              isDouyinWebcastWsUrl(args[0]) &&
              ws &&
              typeof ws.addEventListener === 'function'
            ) {
              ws.addEventListener('message', onWsMessage);
            }
          } catch {
            // Never disrupt native WebSocket construction
          }
          return ws;
        },
      });
      wrappedWebSocketCtors.add(WrappedWebSocket);
      targetWin.WebSocket = WrappedWebSocket;
      return true;
    } catch {
      return false;
    }
  }

  /* ==========================================================================
   * CSP-Safe Non-Throttled Blob Web Worker Keepalive Clock
   * ========================================================================== */

  function startKeepaliveWorker() {
    if (keepaliveWorker) return true;
    if (
      typeof Worker !== 'function' ||
      typeof Blob !== 'function' ||
      typeof URL !== 'function' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      return false;
    }
    let blobUrl = '';
    try {
      const blob = new Blob([`setInterval(()=>postMessage(1),${WORKER_TICK_MS})`], {
        type: 'application/javascript',
      });
      blobUrl = URL.createObjectURL(blob);
      const w = new Worker(blobUrl);
      let urlRevoked = false;
      const revokeOnce = () => {
        if (!urlRevoked && blobUrl && typeof URL.revokeObjectURL === 'function') {
          urlRevoked = true;
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // Ignore revoke errors
          }
        }
      };
      w.onmessage = () => {
        revokeOnce();
        if (paused) return;
        const now = Date.now();
        if (outboundQueue.length > 0 && !inFlight && now >= nextRetryAt) {
          flushQueue();
        }
        if (now - lastHeartbeatSentAt >= HEARTBEAT_INTERVAL_MS - 500) {
          sendHeartbeat();
        }
      };
      w.onerror = (err) => {
        if (err && typeof err.preventDefault === 'function') {
          err.preventDefault();
        }
        revokeOnce();
        try {
          w.terminate();
        } catch {
          // Ignore terminate errors
        }
        if (keepaliveWorker === w) {
          keepaliveWorker = null;
        }
      };
      keepaliveWorker = w;
      return true;
    } catch {
      if (blobUrl && typeof URL.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // Ignore revoke errors
        }
      }
      return false;
    }
  }

  function buildHeartbeatPayload() {
    const roomId = getRoomIdFromUrl();
    return {
      events: [
        {
          message_type: 'heartbeat',
          ...(roomId ? { room_id: roomId } : {}),
          dom_observers: activeObservers.size,
          hook_mode: getHookMode(),
          script_version: SCRIPT_VERSION,
          timestamp: Date.now(),
        },
      ],
    };
  }

  function sendHeartbeat() {
    if (paused || heartbeatInFlight || typeof GM_xmlhttpRequest !== 'function') return;
    endpointUrl = sanitizeEndpointUrl(endpointUrl);
    heartbeatInFlight = true;
    lastHeartbeatSentAt = Date.now();

    GM_xmlhttpRequest({
      method: 'POST',
      url: endpointUrl,
      headers: {
        'Content-Type': 'application/json',
      },
      data: JSON.stringify(buildHeartbeatPayload()),
      timeout: 3000,
      onload(res) {
        heartbeatInFlight = false;
        if (!paused) {
          if (res.status >= 200 && res.status < 300) {
            serverStatus = 'online';
            lastErrorText = '';
            retryBackoffMs = 0;
            nextRetryAt = 0;
            if (outboundQueue.length > 0) {
              scheduleMicrotaskFlush();
            }
          } else {
            serverStatus = 'offline';
            lastErrorText = `HTTP ${res.status}`;
          }
          renderPill();
        }
      },
      onerror() {
        heartbeatInFlight = false;
        if (!paused) {
          serverStatus = 'offline';
          lastErrorText = '本地服务未启动';
          renderPill();
        }
      },
      ontimeout() {
        heartbeatInFlight = false;
        if (!paused) {
          serverStatus = 'offline';
          lastErrorText = '心跳超时';
          renderPill();
        }
      },
    });
  }

  function checkServerHealth() {
    if (paused || typeof GM_xmlhttpRequest !== 'function') return;
    endpointUrl = sanitizeEndpointUrl(endpointUrl);
    let healthUrl = 'http://127.0.0.1:3001/api/health';
    try {
      const u = new URL(endpointUrl);
      healthUrl = `${u.origin}/api/health`;
    } catch {
      // Keep default health URL
    }

    GM_xmlhttpRequest({
      method: 'GET',
      url: healthUrl,
      timeout: 2500,
      onload(res) {
        if (!paused) {
          if (res.status >= 200 && res.status < 300) {
            serverStatus = 'online';
            lastErrorText = '';
            retryBackoffMs = 0;
            nextRetryAt = 0;
            if (outboundQueue.length > 0) {
              scheduleMicrotaskFlush();
            }
          } else {
            serverStatus = 'offline';
            lastErrorText = `HTTP ${res.status}`;
          }
          renderPill();
        }
      },
      onerror() {
        if (!paused) {
          serverStatus = 'offline';
          lastErrorText = '本地服务未启动';
          renderPill();
        }
      },
      ontimeout() {
        if (!paused) {
          serverStatus = 'offline';
          lastErrorText = '健康检查超时';
          renderPill();
        }
      },
    });
  }

  function resolveMessageElement(startEl, container) {
    if (!(startEl instanceof Element)) return null;
    if (startEl === container) return container;

    let cur = startEl;
    while (cur && cur.parentElement && cur.parentElement !== container) {
      const cls = typeof cur.className === 'string' ? cur.className : '';
      if (
        cls.includes('chatroom___item') ||
        cls.includes('enter-message') ||
        cls.includes('bottom-message')
      ) {
        return cur;
      }
      if (findMessageObjectFromNode(cur)) {
        return cur;
      }
      const parent = cur.parentElement;
      if (
        parent &&
        typeof parent.textContent === 'string' &&
        parent.textContent.length > 300
      ) {
        return cur;
      }
      cur = parent;
    }
    return cur;
  }

  function hasObserverForGroup(isBottom, candidate) {
    for (const [existingEl, info] of activeObservers.entries()) {
      if (existingEl === candidate) return true;
      if (info.isBottom !== isBottom) continue;
      if (
        (typeof existingEl.contains === 'function' && existingEl.contains(candidate)) ||
        (typeof candidate.contains === 'function' && candidate.contains(existingEl))
      ) {
        return true;
      }
    }
    return false;
  }

  function attachObservers() {
    if (typeof document === 'undefined' || !document) return;
    if (!uiElements && document.body) {
      createFloatingPill();
    }
    const prevObserverCount = activeObservers.size;

    // Clean up detached containers (e.g. after Douyin SPA navigation)
    for (const [el, info] of activeObservers.entries()) {
      if (typeof document.contains === 'function' && !document.contains(el)) {
        info.observer.disconnect();
        activeObservers.delete(el);
      }
    }

    if (typeof document.querySelector === 'function' && typeof MutationObserver === 'function') {
      for (const group of OBSERVER_TARGET_GROUPS) {
        let matched = null;
        for (const selector of group.selectors) {
          const el = document.querySelector(selector);
          if (el instanceof Element) {
            matched = el;
            break;
          }
        }
        if (!matched || hasObserverForGroup(group.isBottom, matched)) continue;

        const container = matched;
        const isBottom = group.isBottom;
        const observer = new MutationObserver((mutations) => {
          for (const mutation of mutations) {
            if (mutation.type === 'childList') {
              for (const node of mutation.addedNodes) {
                if (node instanceof Element) {
                  processAddedElement(node, isBottom);
                } else if (
                  node &&
                  node.nodeType === 3 &&
                  mutation.target instanceof Element
                ) {
                  const msgEl = resolveMessageElement(mutation.target, container);
                  if (msgEl) processAddedElement(msgEl, isBottom);
                }
              }
            } else if (mutation.type === 'characterData') {
              const parentEl =
                mutation.target && mutation.target.parentElement
                  ? mutation.target.parentElement
                  : mutation.target && mutation.target.parentNode;
              if (parentEl instanceof Element) {
                const msgEl = resolveMessageElement(parentEl, container);
                if (msgEl) processAddedElement(msgEl, isBottom);
              }
            }
          }
        });

        observer.observe(container, {
          childList: true,
          subtree: true,
          characterData: true,
        });
        activeObservers.set(container, { observer, isBottom });
      }
    }

    if (activeObservers.size !== prevObserverCount) {
      renderPill();
      if (prevObserverCount === 0 && activeObservers.size > 0) {
        sendHeartbeat();
      }
    }
  }

  /* ==========================================================================
   * Non-Intrusive Draggable Floating Status Pill (Shadow DOM Isolated)
   * ========================================================================== */

  let uiElements = null;

  function createFloatingPill() {
    if (
      uiElements ||
      typeof document === 'undefined' ||
      !document ||
      !document.body ||
      typeof document.createElement !== 'function'
    ) {
      return;
    }

    const host = document.createElement('div');
    host.id = 'livestock-arena-bridge-pill';
    host.style.position = 'fixed';
    host.style.zIndex = '2147483647';

    const winW = (typeof window !== 'undefined' && window && window.innerWidth) || 1280;
    const winH = (typeof window !== 'undefined' && window && window.innerHeight) || 800;
    const savedPos = loadStored(STORAGE_POS_KEY, null);
    const startLeft =
      savedPos && typeof savedPos.left === 'number'
        ? Math.max(8, Math.min(winW - 220, savedPos.left))
        : 16;
    const startTop =
      savedPos && typeof savedPos.top === 'number'
        ? Math.max(8, Math.min(winH - 48, savedPos.top))
        : Math.max(16, winH - 64);

    host.style.left = `${startLeft}px`;
    host.style.top = `${startTop}px`;

    const shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;

    const style = document.createElement('style');
    style.textContent = `
      .ls-wrap {
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        user-select: none;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .ls-pill {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 6px 10px;
        border-radius: 999px;
        background: rgba(11, 17, 32, 0.90);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
        color: #f8fafc;
        font-size: 12px;
        line-height: 1;
        cursor: grab;
      }
      .ls-pill.warning {
        border-color: rgba(245, 158, 11, 0.65);
        color: #fde68a;
      }
      .ls-pill:active { cursor: grabbing; }
      .ls-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
        background: #94a3b8;
      }
      .ls-dot.connected { background: #00d084; box-shadow: 0 0 8px #00d084; }
      .ls-dot.warning { background: #f59e0b; box-shadow: 0 0 8px #f59e0b; }
      .ls-dot.paused { background: #f59e0b; box-shadow: 0 0 8px #f59e0b; }
      .ls-dot.disconnected { background: #ff3b4e; box-shadow: 0 0 8px #ff3b4e; }
      .ls-dot.connecting { background: #38bdf8; box-shadow: 0 0 8px #38bdf8; }
      .ls-title { font-weight: 600; letter-spacing: 0.2px; white-space: nowrap; }
      .ls-count {
        font-variant-numeric: tabular-nums;
        color: #94a3b8;
        padding: 2px 6px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
      }
      .ls-btn {
        border: none;
        outline: none;
        cursor: pointer;
        border-radius: 999px;
        padding: 3px 8px;
        font-size: 11px;
        font-weight: 600;
        color: #f8fafc;
        background: rgba(255, 59, 78, 0.22);
        transition: background 120ms ease;
      }
      .ls-btn:hover { background: rgba(255, 59, 78, 0.38); }
      .ls-btn.resume { background: rgba(0, 208, 132, 0.24); }
      .ls-btn.resume:hover { background: rgba(0, 208, 132, 0.4); }
      .ls-gear {
        border: none;
        background: transparent;
        color: #94a3b8;
        cursor: pointer;
        font-size: 13px;
        padding: 0 2px;
        line-height: 1;
      }
      .ls-gear:hover { color: #f8fafc; }
      .ls-config {
        display: none;
        flex-direction: column;
        gap: 6px;
        padding: 8px 10px;
        border-radius: 10px;
        background: rgba(11, 17, 32, 0.95);
        border: 1px solid rgba(255, 255, 255, 0.16);
        color: #cbd5e1;
        font-size: 11px;
        width: 280px;
      }
      .ls-config.open { display: flex; }
      .ls-input {
        width: 100%;
        box-sizing: border-box;
        padding: 5px 8px;
        border-radius: 6px;
        border: 1px solid rgba(255, 255, 255, 0.2);
        background: rgba(15, 23, 42, 0.9);
        color: #f8fafc;
        font-size: 11px;
      }
      .ls-row { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
    `;

    const wrap = document.createElement('div');
    wrap.className = 'ls-wrap';

    const pill = document.createElement('div');
    pill.className = 'ls-pill';
    pill.title = '拖动调整位置 — 能量大乱斗 · Energy Clash Arena 抖音弹幕桥接器';

    const dot = document.createElement('span');
    dot.className = 'ls-dot connecting';

    const label = document.createElement('span');
    label.className = 'ls-title';
    label.textContent = '能量桥接';

    const countEl = document.createElement('span');
    countEl.className = 'ls-count';
    countEl.textContent = '0';

    const toggleBtn = document.createElement('button');
    toggleBtn.className = 'ls-btn';
    toggleBtn.textContent = '暂停';

    const gearBtn = document.createElement('button');
    gearBtn.className = 'ls-gear';
    gearBtn.title = '设置推送地址';
    gearBtn.textContent = '⚙';

    pill.append(dot, label, countEl, toggleBtn, gearBtn);

    const configBox = document.createElement('div');
    configBox.className = 'ls-config';

    const configTitle = document.createElement('div');
    configTitle.textContent = '本地接收地址 (POST /api/bridge/ingest):';

    const input = document.createElement('input');
    input.className = 'ls-input';
    input.type = 'text';
    input.value = endpointUrl;

    const statusLine = document.createElement('div');
    statusLine.style.color = '#94a3b8';

    const saveRow = document.createElement('div');
    saveRow.className = 'ls-row';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'ls-btn resume';
    saveBtn.textContent = '保存并测试';

    saveRow.append(statusLine, saveBtn);
    configBox.append(configTitle, input, saveRow);
    wrap.append(configBox, pill);
    shadow.append(style, wrap);
    document.body.appendChild(host);

    // Pause / Resume button
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      paused = !paused;
      if (!paused) {
        serverStatus = 'connecting';
        retryBackoffMs = 0;
        nextRetryAt = 0;
        checkServerHealth();
        sendHeartbeat();
        if (outboundQueue.length > 0) {
          scheduleMicrotaskFlush();
        }
      }
      renderPill();
    });

    // Settings drawer toggle
    gearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      configBox.classList.toggle('open');
      input.value = endpointUrl;
    });

    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const rawInput = input.value.trim();
      const nextUrl = sanitizeEndpointUrl(rawInput);
      const fellBack =
        rawInput.length > 0 &&
        nextUrl === DEFAULT_ENDPOINT &&
        rawInput !== DEFAULT_ENDPOINT;
      endpointUrl = nextUrl;
      input.value = endpointUrl;
      saveStored(STORAGE_ENDPOINT_KEY, endpointUrl);
      retryBackoffMs = 0;
      nextRetryAt = 0;
      if (fellBack) {
        lastErrorText = '仅允许 http://127.0.0.1 或 http://localhost，已恢复默认地址';
      }
      configBox.classList.remove('open');
      checkServerHealth();
      sendHeartbeat();
      renderPill();
    });

    // Pointer-based drag logic
    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;

    pill.addEventListener('pointerdown', (e) => {
      if (e.target === toggleBtn || e.target === gearBtn) return;
      dragging = true;
      const rect = host.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      pill.setPointerCapture?.(e.pointerId);
    });

    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const maxLeft = Math.max(8, window.innerWidth - host.offsetWidth - 8);
      const maxTop = Math.max(8, window.innerHeight - host.offsetHeight - 8);
      const nextLeft = Math.max(8, Math.min(maxLeft, e.clientX - offsetX));
      const nextTop = Math.max(8, Math.min(maxTop, e.clientY - offsetY));
      host.style.left = `${nextLeft}px`;
      host.style.top = `${nextTop}px`;
    });

    window.addEventListener('pointerup', () => {
      if (!dragging) return;
      dragging = false;
      const rect = host.getBoundingClientRect();
      saveStored(STORAGE_POS_KEY, { left: Math.round(rect.left), top: Math.round(rect.top) });
    });

    uiElements = { pill, dot, label, countEl, toggleBtn, statusLine };
    renderPill();
  }

  function renderPill() {
    if (!uiElements) return;
    const { pill, dot, label, countEl, toggleBtn, statusLine } = uiElements;
    const visual = getPillVisualState();

    pill.className = visual.state === 'warning' ? 'ls-pill warning' : 'ls-pill';
    dot.className = `ls-dot ${visual.state}`;
    label.textContent = visual.label;
    countEl.textContent = String(forwardedCount);

    if (paused) {
      toggleBtn.textContent = '继续';
      toggleBtn.className = 'ls-btn resume';
    } else {
      toggleBtn.textContent = '暂停';
      toggleBtn.className = 'ls-btn';
    }

    const wsSummary = wsFramesCaptured > 0 ? ` ws=${wsFramesCaptured}` : '';
    const rttSummary = lastRttMs !== null ? ` rtt=${lastRttMs}ms` : '';
    const obsSummary = `obs=${activeObservers.size}${wsSummary} mode=${getHookMode()}${rttSummary}`;
    statusLine.textContent = lastErrorText
      ? `状态: ${lastErrorText} (${obsSummary})`
      : `能量桥接 v${SCRIPT_VERSION} · 房间: ${getRoomIdFromUrl() || '-'} · ${obsSummary}`;
  }

  function bootstrap() {
    installWebSocketTap();
    createFloatingPill();
    attachObservers();
    checkServerHealth();
    startKeepaliveWorker();

    if (typeof setTimeout === 'function') {
      setTimeout(sendHeartbeat, INITIAL_HEARTBEAT_DELAY_MS);
    }
    if (typeof setInterval === 'function') {
      setInterval(attachObservers, OBSERVER_REATTACH_MS);
      setInterval(flushQueue, BATCH_FLUSH_MS);
      setInterval(checkServerHealth, HEALTH_CHECK_MS);
      setInterval(() => {
        if (Date.now() - lastHeartbeatSentAt >= HEARTBEAT_INTERVAL_MS - 500) {
          sendHeartbeat();
        }
      }, HEARTBEAT_INTERVAL_MS);
    }
  }

  function onDomReady() {
    if (domReadyBooted) return;
    domReadyBooted = true;
    bootstrap();
  }

  // Install passive WebSocket tap immediately at document-start BEFORE Douyin opens webcast WS
  installWebSocketTap();

  const testHooks = {
    fallbackParseDomNode,
    convertFiberMessageToPayload,
    extractUserFields,
    makeDomPseudoUid,
    sanitizeEndpointUrl,
    enqueuePayload,
    trimOutboundQueue,
    requeueFailedBatch,
    flushQueue,
    scheduleMicrotaskFlush,
    checkServerHealth,
    buildHeartbeatPayload,
    sendHeartbeat,
    attachObservers,
    processAddedElement,
    installWebSocketTap,
    startKeepaliveWorker,
    bootstrap,
    getHookMode,
    isHookAttached,
    getPillVisualState,
    getEndpointUrl: () => endpointUrl,
    setEndpointUrl: (next) => {
      endpointUrl = sanitizeEndpointUrl(next);
      return endpointUrl;
    },
    getOutboundQueue: () => outboundQueue,
    getMaxBatchSize: () => MAX_BATCH_SIZE,
    getMaxQueueSize: () => MAX_QUEUE_SIZE,
    getForwardedCount: () => forwardedCount,
    getRetryBackoffMs: () => retryBackoffMs,
    getNextRetryAt: () => nextRetryAt,
    getActiveObserverCount: () => activeObservers.size,
    getWsFramesCaptured: () => wsFramesCaptured,
    getLastRttMs: () => lastRttMs,
    getScriptVersion: () => SCRIPT_VERSION,
  };

  try {
    if (typeof window !== 'undefined' && window) {
      window.__LIVESTOCK_BRIDGE_TEST_HOOKS__ = testHooks;
    }
  } catch {
    // Ignore read-only window in restricted test environments
  }

  // Optional non-browser unit-test registration hook (unused on live.douyin.com)
  if (
    typeof globalThis !== 'undefined' &&
    typeof globalThis.__LIVESTOCK_BRIDGE_TEST_REGISTER__ === 'function'
  ) {
    globalThis.__LIVESTOCK_BRIDGE_TEST_REGISTER__(testHooks);
    return;
  }

  if (typeof document !== 'undefined' && document && document.readyState === 'loading') {
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', onDomReady, { once: true });
    }
    if (
      typeof window !== 'undefined' &&
      window &&
      typeof window.addEventListener === 'function'
    ) {
      window.addEventListener('DOMContentLoaded', onDomReady, { once: true });
    }
  } else {
    onDomReady();
  }
})();
