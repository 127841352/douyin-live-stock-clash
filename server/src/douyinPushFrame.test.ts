import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  MAX_PUSH_FRAME_B64_LENGTH,
  decodeDouyinPushFrameBase64,
  decodeDouyinPushFrameBuffer,
} from './douyinPushFrame.js';
import {
  GiftComboTracker,
  extractBrowserIngestHeartbeats,
  isBridgeHookReady,
  parseHttpIngestBody,
} from './dycastIngress.js';

/* ============================================================================
 * Minimal Proto3 Wire Encoder Helpers for Real-Wire Synthetic Test Fixtures
 * ============================================================================ */

function encodeVarint(val: number | bigint): Buffer {
  let n = BigInt.asUintN(64, typeof val === 'bigint' ? val : BigInt(val));
  const out: number[] = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n !== 0n) byte |= 0x80;
    out.push(byte);
  } while (n !== 0n);
  return Buffer.from(out);
}

function fieldVarint(fieldNum: number, val: number | bigint): Buffer {
  return Buffer.concat([encodeVarint((BigInt(fieldNum) << 3n) | 0n), encodeVarint(val)]);
}

function fieldFixed64(fieldNum: number, val = 0n): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(val);
  return Buffer.concat([encodeVarint((BigInt(fieldNum) << 3n) | 1n), b]);
}

function fieldFixed32(fieldNum: number, val = 0): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(val >>> 0);
  return Buffer.concat([encodeVarint((BigInt(fieldNum) << 3n) | 5n), b]);
}

function fieldBytes(fieldNum: number, data: Buffer): Buffer {
  return Buffer.concat([
    encodeVarint((BigInt(fieldNum) << 3n) | 2n),
    encodeVarint(data.length),
    data,
  ]);
}

function fieldString(fieldNum: number, text: string): Buffer {
  return fieldBytes(fieldNum, Buffer.from(text, 'utf8'));
}

function fieldGroup(fieldNum: number, inner: Buffer): Buffer {
  return Buffer.concat([
    encodeVarint((BigInt(fieldNum) << 3n) | 3n),
    inner,
    encodeVarint((BigInt(fieldNum) << 3n) | 4n),
  ]);
}

function encodeCommon(opts: { method?: string; msgId?: bigint; roomId?: bigint }): Buffer {
  const parts: Buffer[] = [];
  if (opts.method) parts.push(fieldString(1, opts.method));
  if (opts.msgId !== undefined) parts.push(fieldVarint(2, opts.msgId));
  if (opts.roomId !== undefined) parts.push(fieldVarint(3, opts.roomId));
  return Buffer.concat(parts);
}

function encodeImage(opts: {
  urls?: string[];
  imageType?: number;
  contentName?: string;
  contentLevel?: number;
  alternativeText?: string;
}): Buffer {
  const parts: Buffer[] = [];
  for (const url of opts.urls ?? []) {
    parts.push(fieldString(1, url));
  }
  if (opts.imageType !== undefined) parts.push(fieldVarint(6, opts.imageType));
  if (opts.contentName || opts.contentLevel !== undefined || opts.alternativeText) {
    const contentParts: Buffer[] = [];
    if (opts.contentName) contentParts.push(fieldString(1, opts.contentName));
    if (opts.contentLevel !== undefined) contentParts.push(fieldVarint(3, opts.contentLevel));
    if (opts.alternativeText) contentParts.push(fieldString(4, opts.alternativeText));
    parts.push(fieldBytes(8, Buffer.concat(contentParts)));
  }
  return Buffer.concat(parts);
}

function encodeFansClub(opts: {
  clubName?: string;
  level?: number;
  status?: number;
  anchorId?: bigint;
}): Buffer {
  const dataParts: Buffer[] = [];
  if (opts.clubName) dataParts.push(fieldString(1, opts.clubName));
  if (opts.level !== undefined) dataParts.push(fieldVarint(2, opts.level));
  if (opts.status !== undefined) dataParts.push(fieldVarint(3, opts.status));
  if (opts.anchorId !== undefined) dataParts.push(fieldVarint(6, opts.anchorId));
  return fieldBytes(1, Buffer.concat(dataParts));
}

function encodeUser(opts: {
  id?: bigint;
  shortId?: bigint;
  nickName?: string;
  gender?: number;
  avatarUrls?: string[];
  followStatusF3?: number;
  followStatusF4?: number;
  invalidFollowStatus?: boolean;
  fansClubAtF24?: Parameters<typeof encodeFansClub>[0];
  fansClubAtF46?: Parameters<typeof encodeFansClub>[0];
  secUidAtF46?: string;
  secUidAtF1028?: string;
  idStrAtF1028?: string;
  payGradeLevel?: number;
  badges?: Array<Parameters<typeof encodeImage>[0]>;
  badgesV2?: Array<Parameters<typeof encodeImage>[0]>;
  mysteryMan?: number;
  isAnonymous?: boolean;
}): Buffer {
  const parts: Buffer[] = [];
  if (opts.id !== undefined) parts.push(fieldVarint(1, opts.id));
  if (opts.shortId !== undefined) parts.push(fieldVarint(2, opts.shortId));
  if (opts.nickName !== undefined) parts.push(fieldString(3, opts.nickName));
  if (opts.gender !== undefined) parts.push(fieldVarint(4, opts.gender));
  if (opts.avatarUrls) parts.push(fieldBytes(9, encodeImage({ urls: opts.avatarUrls })));
  for (const badge of opts.badges ?? []) {
    parts.push(fieldBytes(21, encodeImage(badge)));
  }
  if (
    opts.followStatusF3 !== undefined ||
    opts.followStatusF4 !== undefined ||
    opts.invalidFollowStatus !== undefined
  ) {
    const fi: Buffer[] = [];
    if (opts.followStatusF3 !== undefined) fi.push(fieldVarint(3, opts.followStatusF3));
    if (opts.followStatusF4 !== undefined) fi.push(fieldVarint(4, opts.followStatusF4));
    if (opts.invalidFollowStatus) fi.push(fieldVarint(8, 1));
    parts.push(fieldBytes(22, Buffer.concat(fi)));
  }
  if (opts.payGradeLevel !== undefined) {
    parts.push(fieldBytes(23, fieldVarint(6, opts.payGradeLevel)));
  }
  if (opts.fansClubAtF24) {
    parts.push(fieldBytes(24, encodeFansClub(opts.fansClubAtF24)));
  }
  if (opts.secUidAtF46) {
    parts.push(fieldString(46, opts.secUidAtF46));
  } else if (opts.fansClubAtF46) {
    parts.push(fieldBytes(46, encodeFansClub(opts.fansClubAtF46)));
  }
  for (const badge of opts.badgesV2 ?? []) {
    parts.push(fieldBytes(61, encodeImage(badge)));
  }
  if (opts.mysteryMan !== undefined) parts.push(fieldVarint(66, opts.mysteryMan));
  if (opts.isAnonymous) parts.push(fieldVarint(71, 1));
  if (opts.secUidAtF1028) {
    parts.push(fieldString(1028, opts.secUidAtF1028));
  } else if (opts.idStrAtF1028) {
    parts.push(fieldString(1028, opts.idStrAtF1028));
  }
  return Buffer.concat(parts);
}

function encodePushFrame(
  messages: Array<{ method: string; payload: Buffer; msgId?: bigint }>,
  opts?: { gzip?: boolean; omitGzipHeader?: boolean; payloadType?: string; logId?: bigint }
): Buffer {
  const responseBuf = Buffer.concat(
    messages.map((m) => {
      const msgParts = [fieldString(1, m.method), fieldBytes(2, m.payload)];
      if (m.msgId !== undefined) msgParts.push(fieldVarint(3, m.msgId));
      return fieldBytes(1, Buffer.concat(msgParts));
    })
  );

  const gzip = opts?.gzip ?? true;
  const payload = gzip ? zlib.gzipSync(responseBuf) : responseBuf;

  const frameParts: Buffer[] = [];
  if (opts?.logId !== undefined) frameParts.push(fieldVarint(2, opts.logId));
  if (gzip && !opts?.omitGzipHeader) {
    const hdr = Buffer.concat([fieldString(1, 'compress_type'), fieldString(2, 'gzip')]);
    frameParts.push(fieldBytes(5, hdr));
  }
  if (opts?.payloadType !== undefined) {
    frameParts.push(fieldString(7, opts.payloadType));
  } else {
    frameParts.push(fieldString(7, 'msg'));
  }
  frameParts.push(fieldBytes(8, payload));
  return Buffer.concat(frameParts);
}

describe('Zero-Dependency Douyin Proto3 + Gzip PushFrame Decoder', () => {
  it('decodes all 6 core Douyin Webcast messages from gzipped PushFrame with exact 19-digit BigInt UID/msgId preservation', () => {
    const now = 1_770_000_123_456;
    const roomId = 7459876543210123456n;
    const uid1 = 7451234567890123459n; // > 2^53-1 (Number loses precision: ...459 -> ...408!)
    const msgIdChat = 7519876543210987653n;
    const msgIdGift = 7519876543210987657n;
    const msgIdLike = 7519876543210987661n;
    const msgIdEnter = 7519876543210987663n;
    const msgIdAdminSkip = 7519876543210987665n;
    const msgIdFollow = 7519876543210987667n;
    const msgIdShare = 7519876543210987669n;
    const msgIdFansclub = 7519876543210987671n;

    // 1. WebcastChatMessage (spec f46 FansClub + f1028 secUid + f4 followStatus + unsafe/safe avatar + unknown fixed32/fixed64/group fields)
    const chatUser = encodeUser({
      id: uid1,
      shortId: 888999n,
      nickName: '极速弹幕战神',
      gender: 1,
      avatarUrls: ['javascript:alert(1)', 'https://p3.douyinpic.com/aweme/100x100/avatar1.jpeg'],
      followStatusF4: 1,
      fansClubAtF46: { clubName: '量化牛散团', level: 8, status: 1 },
      secUidAtF1028: 'MS4wLjABAAAA_spec_sec_uid_1',
      badges: [
        { imageType: 1, contentLevel: 24, alternativeText: '荣耀24' },
        { imageType: 59, urls: ['https://p3.douyinpic.com/subscribe_new_yearly.png'] },
      ],
    });
    const chatPayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ method: 'WebcastChatMessage', msgId: msgIdChat, roomId })),
      fieldBytes(2, chatUser),
      fieldString(3, '1'),
      // Extra wire types to prove ProtoReader skips fixed32 / fixed64 / group cleanly
      fieldFixed32(90, 0x12345678),
      fieldFixed64(91, 0x1122334455667788n),
      fieldGroup(92, fieldVarint(1, 42)),
    ]);

    // 2. WebcastGiftMessage (real 2026 Douyin User layout: f24 FansClub + f46 secUid + f3 followStatus)
    const giftUser = encodeUser({
      id: 7451234567890123461n,
      nickName: '连击火箭哥',
      followStatusF3: 2,
      fansClubAtF24: { clubName: '多头总舵', level: 12, status: 1, anchorId: 9900112233n },
      secUidAtF46: 'MS4wLjABAAAA_real_2026_sec_uid_2',
      idStrAtF1028: '7451234567890123461',
      payGradeLevel: 35,
    });
    const giftStruct = Buffer.concat([
      fieldBytes(1, encodeImage({ urls: ['https://p3.douyinpic.com/gift/donut.png'] })),
      fieldVarint(5, 5655n),
      fieldVarint(11, 1),
      fieldVarint(12, 52),
      fieldString(16, '甜甜圈'),
    ]);
    const giftPayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: msgIdGift, roomId })),
      fieldVarint(2, 5655n),
      fieldVarint(3, 520n),
      fieldVarint(5, 1), // combo/repeatCount = 1
      fieldBytes(7, giftUser),
      fieldVarint(9, 0), // repeatEnd = false
      fieldVarint(10, 10), // groupCount = 10 (spec f10 varint)
      fieldVarint(11, 900123456789012345n), // 64-bit groupId
      fieldBytes(15, giftStruct),
    ]);

    // 3. WebcastLikeMessage
    const likePayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: msgIdLike, roomId })),
      fieldVarint(2, 15),
      fieldVarint(3, 88888),
      fieldBytes(5, chatUser),
    ]);

    // 4a. WebcastMemberMessage (normal enter, action=1)
    const memberPayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: msgIdEnter, roomId })),
      fieldBytes(2, giftUser),
      fieldVarint(3, 1234),
      fieldVarint(6, 1), // isTopUser
      fieldVarint(10, 1), // action=1 normal enter
      fieldVarint(20, 6), // enterTipType=6 (via share)
    ]);

    // 4b. WebcastMemberMessage (action=7 admin promotion -> MUST BE FILTERED OUT!)
    const adminMemberPayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: msgIdAdminSkip, roomId })),
      fieldBytes(2, giftUser),
      fieldVarint(10, 7), // action=7 admin promotion
    ]);

    // 5a. WebcastSocialMessage (action=1 -> FOLLOW)
    const followPayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: msgIdFollow, roomId })),
      fieldBytes(2, chatUser),
      fieldVarint(3, 0),
      fieldVarint(4, 1),
    ]);

    // 5b. WebcastSocialMessage (action=3 -> SHARE)
    const sharePayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: msgIdShare, roomId })),
      fieldBytes(2, chatUser),
      fieldVarint(3, 1),
      fieldVarint(4, 3),
    ]);

    // 5c. WebcastSocialMessage (action=2 -> unfollow MUST BE IGNORED)
    const unfollowPayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: 7519876543210987699n, roomId })),
      fieldBytes(2, chatUser),
      fieldVarint(4, 2),
    ]);

    // 6. WebcastFansclubMessage (type=1 -> UPGRADE Lv.9)
    const fansclubPayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: msgIdFansclub, roomId })),
      fieldVarint(2, 1),
      fieldString(3, '极速弹幕战神 升级至 9 级粉丝团'),
      fieldBytes(4, chatUser),
    ]);

    const frame = encodePushFrame([
      { method: 'WebcastChatMessage', payload: chatPayload, msgId: msgIdChat },
      { method: 'WebcastGiftMessage', payload: giftPayload, msgId: msgIdGift },
      { method: 'WebcastLikeMessage', payload: likePayload, msgId: msgIdLike },
      { method: 'WebcastMemberMessage', payload: memberPayload, msgId: msgIdEnter },
      { method: 'WebcastMemberMessage', payload: adminMemberPayload, msgId: msgIdAdminSkip },
      { method: 'WebcastSocialMessage', payload: followPayload, msgId: msgIdFollow },
      { method: 'WebcastSocialMessage', payload: sharePayload, msgId: msgIdShare },
      { method: 'WebcastSocialMessage', payload: unfollowPayload, msgId: 7519876543210987699n },
      { method: 'WebcastFansclubMessage', payload: fansclubPayload, msgId: msgIdFansclub },
      { method: 'WebcastUnknownCustomMessage', payload: Buffer.from([0x08, 0x01]) },
    ]);

    const tracker = new GiftComboTracker();
    const events = decodeDouyinPushFrameBase64(frame.toString('base64'), now, tracker);

    expect(events).toHaveLength(7);

    // Verify CHAT + 19-digit BigInt precision + User extraction
    const chat = events[0];
    expect(chat.type).toBe('CHAT');
    if (chat.type === 'CHAT') {
      expect(chat.source).toBe('browser-ingest');
      expect(chat.msgId).toBe('7519876543210987653');
      expect(chat.roomId).toBe('7459876543210123456');
      expect(chat.content).toBe('1');
      expect(chat.user.userId).toBe('7451234567890123459');
      expect(chat.user.numericUid).toBe('7451234567890123459');
      expect(chat.user.secUid).toBe('MS4wLjABAAAA_spec_sec_uid_1');
      expect(chat.user.shortId).toBe('888999');
      expect(chat.user.nickname).toBe('极速弹幕战神');
      expect(chat.user.gender).toBe(1);
      expect(chat.user.avatarUrl).toBe('https://p3.douyinpic.com/aweme/100x100/avatar1.jpeg');
      expect(chat.user.followStatus).toBe(1);
      expect(chat.user.fansClubName).toBe('量化牛散团');
      expect(chat.user.fansClubLevel).toBe(8);
      expect(chat.user.fansClubStatus).toBe(1);
      expect(chat.user.payGrade).toBe(24);
      expect(chat.user.isRoomMember).toBe(true);
      expect(chat.user.badges).toContain('V年');
    }

    // Verify GIFT (bundle 10 * 1 = 10, real 2026 User f24 FansClub + f46 secUid + f3 followStatus)
    const gift = events[1];
    expect(gift.type).toBe('GIFT');
    if (gift.type === 'GIFT') {
      expect(gift.msgId).toBe('7519876543210987657');
      expect(gift.giftId).toBe('5655');
      expect(gift.giftName).toBe('甜甜圈');
      expect(gift.giftIcon).toBe('https://p3.douyinpic.com/gift/donut.png');
      expect(gift.count).toBe(10);
      expect(gift.groupCount).toBe(10);
      expect(gift.diamondCount).toBe(52);
      expect(gift.totalDiamonds).toBe(520);
      expect(gift.groupId).toBe('900123456789012345');
      expect(gift.combo).toBe(true);
      expect(gift.user.numericUid).toBe('7451234567890123461');
      expect(gift.user.secUid).toBe('MS4wLjABAAAA_real_2026_sec_uid_2');
      expect(gift.user.followStatus).toBe(2);
      expect(gift.user.fansClubLevel).toBe(12);
      expect(gift.user.fansClubStatus).toBe(1);
      expect(gift.user.fansClubAnchorId).toBe('9900112233');
      expect(gift.user.payGrade).toBe(35);
    }

    // Verify LIKE
    const like = events[2];
    expect(like.type).toBe('LIKE');
    if (like.type === 'LIKE') {
      expect(like.msgId).toBe('7519876543210987661');
      expect(like.count).toBe(15);
      expect(like.total).toBe(88888);
    }

    // Verify ENTER (and action=7 admin promotion was filtered!)
    const enter = events[3];
    expect(enter.type).toBe('ENTER');
    if (enter.type === 'ENTER') {
      expect(enter.msgId).toBe('7519876543210987663');
      expect(enter.enterAction).toBe(1);
      expect(enter.currentViewerCount).toBe(1234);
      expect(enter.enterTipType).toBe(6);
      expect(enter.hasVipEntranceEffect).toBe(true);
      expect(enter.isTopUser).toBe(true);
    }

    // Verify FOLLOW & SHARE (and action=2 unfollow was ignored!)
    expect(events[4].type).toBe('FOLLOW');
    expect(events[4].msgId).toBe('7519876543210987667');
    expect(events[5].type).toBe('SHARE');
    expect(events[5].msgId).toBe('7519876543210987669');

    // Verify FANSCLUB
    const fc = events[6];
    expect(fc.type).toBe('FANSCLUB');
    if (fc.type === 'FANSCLUB') {
      expect(fc.msgId).toBe('7519876543210987671');
      expect(fc.action).toBe('UPGRADE');
      expect(fc.level).toBe(9);
      expect(fc.user.fansClubLevel).toBe(9);
      expect(fc.user.fansClubStatus).toBe(1);
    }
  });

  it('tracks gift combo deltas accurately across PushFrames and shares GiftComboTracker seamlessly with Fiber fallback', () => {
    const tracker = new GiftComboTracker();
    const t0 = 1_770_000_000_000;
    const roomId = 123456789012n;
    const user = encodeUser({ id: 7318888888888880011n, nickName: '连击测试侠' });
    // Also test GiftStruct with f1 fallback name (when f16 is omitted)
    const giftStructF1 = Buffer.concat([
      fieldString(1, '小心心'),
      fieldVarint(5, 5655n),
      fieldVarint(12, 1),
    ]);

    const mkGiftFrame = (msgId: bigint, repeatCount: number, repeatEnd: boolean) => {
      const payload = Buffer.concat([
        fieldBytes(1, encodeCommon({ msgId, roomId })),
        fieldVarint(2, 5655n),
        fieldVarint(6, repeatCount),
        fieldBytes(7, user),
        fieldVarint(9, repeatEnd ? 1 : 0),
        fieldVarint(11, 888777666555n),
        fieldBytes(15, giftStructF1),
      ]);
      return encodePushFrame(
        [{ method: 'WebcastGiftMessage', payload, msgId }],
        { gzip: false } // Uncompressed PushFrame!
      );
    };

    // Step 1: combo=1 -> delta=1
    const e1 = decodeDouyinPushFrameBuffer(mkGiftFrame(7520001n, 1, false), t0, tracker);
    expect(e1).toHaveLength(1);
    expect(e1[0].type === 'GIFT' && e1[0].count).toBe(1);
    expect(e1[0].type === 'GIFT' && e1[0].giftName).toBe('小心心');

    // Step 2: combo=2 -> delta=1
    const e2 = decodeDouyinPushFrameBuffer(mkGiftFrame(7520002n, 2, false), t0 + 100, tracker);
    expect(e2).toHaveLength(1);
    expect(e2[0].type === 'GIFT' && e2[0].count).toBe(1);

    // Step 3: Late Fiber fallback arrives for combo=2 with same groupId -> suppressed by shared tracker!
    const fiberDup = parseHttpIngestBody(
      {
        message_type: 'gift',
        msg_id: '7520002',
        room_id: '123456789012',
        numericUid: '7318888888888880011',
        user_nickName: '连击测试侠',
        gift_id: '5655',
        gift_name: '小心心',
        gift_diamond_count: 1,
        gift_combo_count: 2,
        gift_group_id: '888777666555',
        gift_repeat_end: false,
      },
      tracker,
      t0 + 200
    );
    expect(fiberDup).toHaveLength(0);

    // Step 4: Packets 3 & 4 dropped, repeatEnd=1 arrives with count=5 -> catch-up delta=3!
    const e3 = decodeDouyinPushFrameBuffer(mkGiftFrame(7520005n, 5, true), t0 + 500, tracker);
    expect(e3).toHaveLength(1);
    expect(e3[0].type === 'GIFT' && e3[0].count).toBe(3);

    // Step 5: Delayed duplicate after repeatEnd tombstone -> suppressed (0)!
    const e4 = decodeDouyinPushFrameBuffer(mkGiftFrame(7520006n, 5, true), t0 + 800, tracker);
    expect(e4).toHaveLength(0);
  });

  it('auto-detects gzip magic bytes (0x1f 0x8b) without compress_type header, handles raw_push_frame via parseHttpIngestBody, and accepts ws hook modes', () => {
    const now = 1_770_000_200_000;
    const chatPayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: 7530000000000000001n })),
      fieldBytes(2, encodeUser({ id: 7310000000000000099n, nickName: '魔数检测侠', followStatusF3: 1 })),
      fieldString(3, '2'),
    ]);

    // Omit compress_type header entirely; decoder MUST auto-detect gzip magic bytes 0x1f 0x8b!
    const gzipNoHeaderFrame = encodePushFrame(
      [{ method: 'WebcastChatMessage', payload: chatPayload, msgId: 7530000000000000001n }],
      { gzip: true, omitGzipHeader: true }
    );

    const stats = { wsTapEvents: 0 };
    const events = parseHttpIngestBody(
      {
        events: [
          {
            message_type: 'raw_push_frame',
            payload_b64: gzipNoHeaderFrame.toString('base64'),
            room_id: '123456789012',
            timestamp: now,
          },
        ],
      },
      new GiftComboTracker(),
      now,
      stats
    );

    expect(events).toHaveLength(1);
    expect(stats.wsTapEvents).toBe(1);
    expect(events[0].type).toBe('CHAT');
    if (events[0].type === 'CHAT') {
      expect(events[0].content).toBe('2');
      expect(events[0].roomId).toBe('123456789012'); // fallback room_id applied!
      expect(events[0].user.numericUid).toBe('7310000000000000099');
    }

    // Verify ws / ws+fiber / ws+dom hook modes are recognized as hookReady
    for (const mode of ['ws', 'ws+fiber', 'ws+dom', 'hybrid', 'fiber']) {
      expect(isBridgeHookReady(mode, 0)).toBe(true);
    }
    expect(isBridgeHookReady('none', 0)).toBe(false);
    expect(isBridgeHookReady('dom', 1)).toBe(true);

    const hbs = extractBrowserIngestHeartbeats(
      { message_type: 'heartbeat', room_id: '123456789012', dom_observers: 0, hook_mode: 'ws+fiber' },
      now
    );
    expect(hbs).toHaveLength(1);
    expect(hbs[0].hookMode).toBe('ws+fiber');
  });

  it('enforces zip-bomb guard (> 1 MiB gunzip), base64 ceiling (> 350_000 chars), and survives malformed/corrupt frames without throwing', () => {
    // 1. Zip bomb: 2 MiB of zeros compresses to ~2 KiB gzip -> MUST be rejected cleanly!
    const bombPayload = zlib.gzipSync(Buffer.alloc(2 * 1024 * 1024, 0));
    expect(bombPayload.length).toBeLessThan(8_192);
    const bombFrame = Buffer.concat([
      fieldBytes(5, Buffer.concat([fieldString(1, 'compress_type'), fieldString(2, 'gzip')])),
      fieldString(7, 'msg'),
      fieldBytes(8, bombPayload),
    ]);
    expect(decodeDouyinPushFrameBuffer(bombFrame)).toEqual([]);
    expect(decodeDouyinPushFrameBase64(bombFrame.toString('base64'))).toEqual([]);

    // 2. Oversized base64 string (> 350_000 chars) -> rejected immediately!
    const hugeB64 = 'A'.repeat(MAX_PUSH_FRAME_B64_LENGTH + 1);
    expect(decodeDouyinPushFrameBase64(hugeB64)).toEqual([]);

    // 3. Heartbeat/ack PushFrame -> cleanly returns []
    const hbFrame = encodePushFrame([], { payloadType: 'hb', gzip: false });
    expect(decodeDouyinPushFrameBuffer(hbFrame)).toEqual([]);

    // 4. Corrupt gzip, truncated varints, random garbage, invalid wire types -> NEVER throws
    const corruptCases: Buffer[] = [
      Buffer.alloc(0),
      Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
      Buffer.from([0x42, 0x10, 0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef]),
      Buffer.from([0x06, 0x07, 0x0f, 0xff, 0x00, 0x01]),
      Buffer.from('not a protobuf frame at all', 'utf8'),
    ];
    for (const bad of corruptCases) {
      expect(() => decodeDouyinPushFrameBuffer(bad)).not.toThrow();
      expect(decodeDouyinPushFrameBuffer(bad)).toEqual([]);
    }

    // 5. Partial corruption isolation: 1 corrupt message + 1 valid message in same Response -> valid message still decodes!
    const validChat = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: 7540000000000000001n })),
      fieldBytes(2, encodeUser({ id: 7310000000000000777n, nickName: '幸存者' })),
      fieldString(3, '查'),
    ]);
    const mixedFrame = encodePushFrame([
      { method: 'WebcastChatMessage', payload: Buffer.from([0xff, 0xff, 0x12, 0x7f, 0x01]) },
      { method: 'WebcastChatMessage', payload: validChat, msgId: 7540000000000000001n },
    ]);
    const mixedEvents = decodeDouyinPushFrameBuffer(mixedFrame);
    expect(mixedEvents).toHaveLength(1);
    expect(mixedEvents[0].type === 'CHAT' && mixedEvents[0].content).toBe('查');
  });

  it('decodes WebcastRoomUserSeqMessage online audience sync into deduplicated isPresenceSync ENTER events while filtering hidden users', () => {
    const now = 1_770_000_000_000;
    const roomId = 123456789012n;
    const userA = encodeUser({ id: 7310000000000001001n, nickName: '老观众甲' });
    const userB = encodeUser({ id: 7310000000000001002n, nickName: '隐身观众乙' });
    const userC = encodeUser({ id: 7310000000000001003n, nickName: '前排观众丙' });

    const contributorA = Buffer.concat([fieldVarint(1, 50), fieldBytes(2, userA), fieldVarint(5, 0)]);
    const contributorHiddenB = Buffer.concat([
      fieldVarint(1, 30),
      fieldBytes(2, userB),
      fieldVarint(5, 1), // isHidden = true -> MUST BE FILTERED
    ]);
    const contributorDupA = Buffer.concat([fieldVarint(1, 50), fieldBytes(2, userA)]);
    const contributorC = Buffer.concat([fieldVarint(1, 10), fieldBytes(2, userC)]);

    const userSeqPayload = Buffer.concat([
      fieldBytes(1, encodeCommon({ msgId: 7550000000000000009n, roomId })),
      fieldBytes(2, contributorA),
      fieldBytes(2, contributorHiddenB),
      fieldVarint(3, 18), // total online viewers
      fieldBytes(5, contributorDupA),
      fieldBytes(5, contributorC),
    ]);

    const frame = encodePushFrame([
      {
        method: 'WebcastRoomUserSeqMessage',
        payload: userSeqPayload,
        msgId: 7550000000000000009n,
      },
    ]);

    const events = decodeDouyinPushFrameBuffer(frame, now, undefined, '123456789012');
    expect(events).toHaveLength(2);

    const first = events[0];
    const second = events[1];
    expect(first.type).toBe('ENTER');
    expect(second.type).toBe('ENTER');
    if (first.type === 'ENTER' && second.type === 'ENTER') {
      expect(first.isPresenceSync).toBe(true);
      expect(first.user.nickname).toBe('老观众甲');
      expect(first.currentViewerCount).toBe(18);
      expect(first.msgId).toBe('7550000000000000009:seq:7310000000000001001');

      expect(second.isPresenceSync).toBe(true);
      expect(second.user.nickname).toBe('前排观众丙');
      expect(second.currentViewerCount).toBe(18);
      expect(second.msgId).toBe('7550000000000000009:seq:7310000000000001003');
    }
  });
});
