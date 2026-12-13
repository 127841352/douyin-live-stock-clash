import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { LiveEvent } from '@livestock/shared';
import { GiftTracker, MsgDeduplicator } from './dedup.js';
import {
  extractDycastLikeCount,
  isMysteryManFlag,
  lookupGiftDiamonds,
  normalizeUrl,
  parseBarrageGrabPack,
  parseBrowserIngest,
  parseDouyinLiveGoFrame,
  parseDycastFrame,
  parseDyhubFrame,
  safeJsonParse,
} from './parsers/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');

function readFixtureText(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

describe('safeJsonParse 64-bit ID preservation', () => {
  it('preserves 19-digit snowflake integers and AnchorId as exact strings without float truncation', () => {
    const raw =
      '{"MsgId":7451234567890123456,"User":{"Id":9007199254740993123,"FansClub":{"AnchorId":7451999888777666551}},"Count":15}';
    const parsed = safeJsonParse<{
      MsgId: string;
      User: { Id: string; FansClub: { AnchorId: string } };
      Count: number;
    }>(raw);

    expect(parsed).not.toBeNull();
    expect(parsed?.MsgId).toBe('7451234567890123456');
    expect(typeof parsed?.MsgId).toBe('string');
    expect(parsed?.User.Id).toBe('9007199254740993123');
    expect(typeof parsed?.User.Id).toBe('string');
    expect(parsed?.User.FansClub.AnchorId).toBe('7451999888777666551');
    expect(parsed?.Count).toBe(15);
  });
});

describe('2026 KNOWN_DOUYIN_GIFTS diamond fallback alignment', () => {
  it('resolves verified 2026 diamond prices including official mini-game gifts and fansclub light', () => {
    expect(lookupGiftDiamonds('小心心')).toBe(1);
    expect(lookupGiftDiamonds('粉丝团灯牌')).toBe(1);
    expect(lookupGiftDiamonds('仙女棒')).toBe(1);
    expect(lookupGiftDiamonds('棒棒糖')).toBe(9);
    expect(lookupGiftDiamonds('能力药丸')).toBe(10);
    expect(lookupGiftDiamonds('甜甜圈')).toBe(52);
    expect(lookupGiftDiamonds('墨镜')).toBe(99);
    expect(lookupGiftDiamonds('能量电池')).toBe(99);
    expect(lookupGiftDiamonds('爱的爆炸')).toBe(199);
    expect(lookupGiftDiamonds('热气球')).toBe(520);
    expect(lookupGiftDiamonds('神秘空投')).toBe(520);
    expect(lookupGiftDiamonds('跑车')).toBe(1200);
    expect(lookupGiftDiamonds('保时捷')).toBe(1200);
    expect(lookupGiftDiamonds('私人飞机')).toBe(3000);
    expect(lookupGiftDiamonds('火箭')).toBe(6666);
    expect(lookupGiftDiamonds('抖音一号')).toBe(10001);
    expect(lookupGiftDiamonds('抖音飞艇')).toBe(20000);
    expect(lookupGiftDiamonds('嘉年华')).toBe(30000);
  });
});

describe('1. DouyinBarrageGrab parser (ape-byte/DouyinBarrageGrab)', () => {
  const fixture = JSON.parse(readFixtureText('barrage-grab.json'));

  it('parses double-JSON envelope, preserves dual-ID (numericUid + secUid), followStatus, fansClubStatus/anchorId & payGrade', () => {
    const evt = parseBarrageGrabPack(JSON.stringify(fixture.chat), { now: 1000 });
    expect(evt).toMatchObject({
      type: 'CHAT',
      source: 'douyin-barrage-grab',
      msgId: '7451234567890123456',
      roomId: '7381234567890123456',
      content: '1 多头拉升',
      user: {
        userId: '101652211600',
        numericUid: '101652211600',
        secUid: 'MS4wLjABAAAA_trader88',
        shortId: '12345678',
        nickname: '华尔街之韭',
        avatarUrl: 'https://p3.douyinpic.com/aweme/100x100/trader88.jpeg',
        gender: 1,
        followStatus: 1,
        payLevel: 23,
        payGrade: 23,
        fansClubName: '多空团',
        fansClubLevel: 6,
        fansClubStatus: 1,
        fansClubAnchorId: '88888888',
      },
    });
    // Outer Data.IsAnonymous is room-level; regular identified user must NOT be marked anonymous
    expect(evt?.type === 'CHAT' && evt.user.isAnonymous).toBeUndefined();
  });

  it('supports defensive NickName & AvatarUrl fallbacks, filters FollowStatus=-1, and preserves 64-bit User.Id', () => {
    const evt = parseBarrageGrabPack(fixture.chatFallbackFields, { now: 1000 });
    expect(evt).toMatchObject({
      type: 'CHAT',
      msgId: '7451234567890123499',
      content: '1',
      user: {
        userId: '9007199254740993123',
        numericUid: '9007199254740993123',
        nickname: '旧字段盘手',
        avatarUrl: 'https://p3.douyinpic.com/aweme/100x100/legacy.jpeg',
        gender: 2,
      },
    });
    expect(evt?.type === 'CHAT' && evt.user.followStatus).toBeUndefined();
  });

  it('parses Like, Enter (with enterAction & EnterTipType), filters admin MemberMessage, and isolates anon:<msgId>', () => {
    expect(parseBarrageGrabPack(fixture.like)).toMatchObject({
      type: 'LIKE',
      msgId: '7451234567890123457',
      count: 15,
      total: 128450,
    });

    const enterEvt = parseBarrageGrabPack(fixture.enter);
    expect(enterEvt).toMatchObject({
      type: 'ENTER',
      msgId: '7451234567890123458',
      currentViewerCount: 342,
      enterAction: 1,
      enterTipType: 6,
      user: {
        userId: '101652211601',
        numericUid: '101652211601',
        nickname: '新来的盘手',
      },
    });
    expect(enterEvt?.type === 'ENTER' && enterEvt.user.followStatus).toBeUndefined();

    // MemberMessage action=7 / IsSetToAdmin=true MUST be ignored!
    expect(parseBarrageGrabPack(fixture.memberAdminAction)).toBeNull();

    // Anonymous / zero-ID viewers MUST get isolated anon:<msgId> IDs (never 'unknown')!
    const anon1 = parseBarrageGrabPack(fixture.anonymousChat1);
    const anon2 = parseBarrageGrabPack(fixture.anonymousChat2);
    expect(anon1).toMatchObject({
      type: 'CHAT',
      user: {
        userId: 'anon:7451234567890123491',
        isAnonymous: true,
        nickname: '神秘人A',
      },
    });
    expect(anon2).toMatchObject({
      type: 'CHAT',
      user: {
        userId: 'anon:7451234567890123492',
        isAnonymous: true,
        nickname: '神秘人B',
      },
    });
    expect(anon1?.type === 'CHAT' && anon2?.type === 'CHAT' && anon1.user.userId !== anon2.user.userId).toBe(true);

    expect(parseBarrageGrabPack(fixture.follow)).toMatchObject({
      type: 'FOLLOW',
      msgId: '7451234567890123459',
    });

    expect(parseBarrageGrabPack(fixture.share)).toMatchObject({
      type: 'SHARE',
      msgId: '7451234567890123463',
    });

    expect(parseBarrageGrabPack(fixture.fansclubJoin)).toMatchObject({
      type: 'FANSCLUB',
      msgId: '7451234567890123462',
      level: 1,
      action: 'JOIN',
    });

    expect(parseBarrageGrabPack(fixture.fansclubUpgrade)).toMatchObject({
      type: 'FANSCLUB',
      msgId: '7451234567890123469',
      level: 5,
      action: 'UPGRADE',
    });

    expect(parseBarrageGrabPack(fixture.roomStats)).toMatchObject({
      type: 'ROOM_STATS',
      msgId: '7451234567890123461',
      onlineViewers: 356,
      totalViewers: 18920,
    });

    expect(parseBarrageGrabPack(fixture.liveEnd)).toMatchObject({
      type: 'LIVE_STATUS',
      status: 'ENDED',
    });

    expect(parseBarrageGrabPack(fixture.companionOpen)).toMatchObject({
      type: 'LIVE_STATUS',
      status: 'ONLINE',
      title: '早盘开盘',
    });
  });

  it('trusts incremental GiftCount, applies groupCount & 2026 diamond fallback, and drops zero-delta packs', () => {
    const giftEvt = parseBarrageGrabPack(fixture.gift);
    expect(giftEvt).toMatchObject({
      type: 'GIFT',
      msgId: '7451234567890123460',
      giftId: '5269',
      giftName: '跑车',
      groupId: '7451999888777666555',
      count: 2, // incremental GiftCount, NOT RepeatCount=10!
      diamondCount: 1200,
      totalDiamonds: 2400,
      combo: true,
      user: {
        userId: '101652211602',
        numericUid: '101652211602',
        secUid: 'MS4wLjABAAAA_whale',
        payGrade: 42,
      },
    });

    // Bundle gift: GiftCount=2 * GroupCount=10 = 20 units; 墨镜 fallback = 99 diamonds -> 1980 total
    const bundleEvt = parseBarrageGrabPack(fixture.giftBundle);
    expect(bundleEvt).toMatchObject({
      type: 'GIFT',
      giftName: '墨镜',
      count: 20,
      groupCount: 10,
      diamondCount: 99,
      totalDiamonds: 1980,
    });

    expect(parseBarrageGrabPack(fixture.giftZeroDelta)).toBeNull();
  });
});

describe('2. dycast parser (skmcj/dycast)', () => {
  const fixture = JSON.parse(readFixtureText('dycast.json'));

  it('handles initial DyLiveInfo object separately from DyMessage[] arrays', () => {
    const res = parseDycastFrame(JSON.stringify(fixture.liveInfo), { now: 2000 });
    expect(res.liveInfo).toMatchObject({
      roomNum: '516466932480',
      roomId: '7381234567890123456',
      status: 2,
      title: '多空大乱斗 24H',
    });
    expect(res.events).toHaveLength(1);
    expect(res.events[0]).toMatchObject({
      type: 'LIVE_STATUS',
      status: 'ONLINE',
      roomId: '7381234567890123456',
    });
  });

  it('parses full DyMessage[] batch with Like /(d+)/ regex, GiftTracker repeatEnd suppression, and dedup', () => {
    const giftTracker = new GiftTracker();
    const deduplicator = new MsgDeduplicator();

    const res = parseDycastFrame(JSON.stringify(fixture.messagesBatch), {
      giftTracker,
      deduplicator,
      defaultRoomId: '7381234567890123456',
      now: 3000,
    });

    // 10 items in batch, 1 gift is repeatEnd=1 duplicate summary -> 9 events emitted
    expect(res.events).toHaveLength(9);

    const byType = (t: string) => res.events.filter((e) => e.type === t);

    expect(byType('CHAT')[0]).toMatchObject({
      msgId: '7451234567890123456',
      content: '1 拉升',
      user: {
        userId: 'MS4wLjABAAAA_shortking',
        secUid: 'MS4wLjABAAAA_shortking',
        nickname: '短线小王子',
      },
    });

    expect(byType('ENTER')[0]).toMatchObject({
      currentViewerCount: 342,
      enterAction: 1,
      user: { nickname: '盘手甲', gender: 2 },
    });

    expect(byType('LIKE')[0]).toMatchObject({
      count: 15,
      total: 128450,
    });
    expect(extractDycastLikeCount('为主播点赞了(42)')).toBe(42);
    expect(extractDycastLikeCount('为主播点赞')).toBe(1);

    // Gifts: count 3 (delta 3) -> count 10 (delta 7) -> repeatEnd=1 (suppressed!)
    const gifts = byType('GIFT');
    expect(gifts).toHaveLength(2);
    expect(gifts[0]).toMatchObject({ count: 3, diamondCount: 1, totalDiamonds: 3, giftType: 1 });
    expect(gifts[1]).toMatchObject({ count: 7, diamondCount: 1, totalDiamonds: 7, giftType: 1 });

    expect(byType('FOLLOW')).toHaveLength(1);
    expect(byType('SHARE')).toHaveLength(1);
    expect(byType('FANSCLUB')[0]).toMatchObject({ level: 8, action: 'UPGRADE' });
    expect(byType('ROOM_STATS')[0]).toMatchObject({
      onlineViewers: 356,
      totalViewers: 18920,
    });

    // Replaying exact same array is completely deduplicated
    const replay = parseDycastFrame(JSON.stringify(fixture.messagesBatch), {
      giftTracker,
      deduplicator,
      defaultRoomId: '7381234567890123456',
      now: 3100,
    });
    expect(replay.events).toHaveLength(0);
  });

  it('extracts dual-ID/fan metadata, filters action=7 MemberMessage, isolates anon:<msgId>, and catches up repeatEnd with groupCount', () => {
    const giftTracker = new GiftTracker();
    const res = parseDycastFrame(JSON.stringify(fixture.v2EdgeCasesBatch), {
      giftTracker,
      defaultRoomId: '7381234567890123456',
      now: 4000,
    });

    // 6 items: 1 dual-ID chat, 1 admin MemberMessage (dropped!), 2 anon chats, 2 bundle gifts (10 + catch-up 20) => 5 events
    expect(res.events).toHaveLength(5);

    expect(res.events[0]).toMatchObject({
      type: 'CHAT',
      user: {
        userId: '101652211699',
        numericUid: '101652211699',
        secUid: 'MS4wLjABAAAA_dycast_dual',
        followStatus: 2,
        payGrade: 18,
        payLevel: 18,
        fansClubName: '多空团',
        fansClubLevel: 4,
        fansClubStatus: 1,
        fansClubAnchorId: '88888888',
        badges: ['V'],
        isRoomMember: true,
      },
    });

    // Isolated anon IDs
    expect(res.events[1]).toMatchObject({
      type: 'CHAT',
      user: { userId: 'anon:7451234567890123703', isAnonymous: true },
    });
    expect(res.events[2]).toMatchObject({
      type: 'CHAT',
      user: { userId: 'anon:7451234567890123704', isAnonymous: true },
    });

    // Bundle + repeatEnd catch-up: count 1*10=10 -> repeatEnd(3) catches up (3-1)*10=20
    expect(res.events[3]).toMatchObject({
      type: 'GIFT',
      count: 10,
      groupCount: 10,
      totalDiamonds: 10,
    });
    expect(res.events[4]).toMatchObject({
      type: 'GIFT',
      count: 20,
      groupCount: 10,
      totalDiamonds: 20,
    });
    // Completed explicit groupId keeps a short-lived tombstone until TTL expires
    expect(giftTracker.size).toBe(1);
    expect(giftTracker.prune(4000 + 30_000)).toBe(1);
    expect(giftTracker.size).toBe(0);
  });
});

describe('3. dyhub parser (ymstar/dyhub)', () => {
  const fixture = JSON.parse(readFixtureText('dyhub.json'));

  it('recognizes __hello, __connecting, __connected, __error control frames without emitting LiveEvents', () => {
    for (const key of ['controlHello', 'controlConnecting', 'controlConnected', 'controlError']) {
      const res = parseDyhubFrame(JSON.stringify(fixture[key]));
      expect(res.event).toBeNull();
      expect(res.control?.type).toBe(fixture[key].type);
    }
    const errRes = parseDyhubFrame(fixture.controlError);
    expect(errRes.control?.error).toBe('CDP target closed unexpectedly');
  });

  it('parses all DanmakuEvent types with V2 fan/badge/dual-ID metadata, admin-member filtering, anon isolation, and bundle+catchup GiftTracker', () => {
    const giftTracker = new GiftTracker();
    const deduplicator = new MsgDeduplicator();
    const opts = { giftTracker, deduplicator };

    expect(parseDyhubFrame(fixture.chat, opts).event).toMatchObject({
      type: 'CHAT',
      source: 'dyhub',
      msgId: '7681626144000791846',
      roomId: '708764876300',
      content: '1 多头冲',
      user: {
        userId: '101652211600',
        numericUid: '101652211600',
        secUid: 'MS4wLjABAAAA_tx',
        nickname: '田💕心',
        followStatus: 2,
        payLevel: 23,
        payGrade: 23,
        fansClubName: '多空团',
        fansClubLevel: 12,
        fansClubStatus: 1,
        fansClubAnchorId: '88888888',
        badges: ['V年', '房管勋章'],
        isRoomMember: true,
        isAdmin: true,
      },
    });

    // Member with grey fansclub badge (status === 2) + enterAction: 1
    expect(parseDyhubFrame(fixture.member, opts).event).toMatchObject({
      type: 'ENTER',
      currentViewerCount: 342,
      enterAction: 1,
      user: {
        userId: '101652211601',
        numericUid: '101652211601',
        fansClubLevel: 5,
        fansClubStatus: 2,
        fansClubAnchorId: '88888888',
      },
    });

    // Member action=7 / isSetToAdmin=true MUST be ignored
    expect(parseDyhubFrame(fixture.memberAdminAction, opts).event).toBeNull();

    // Anonymous isolation
    expect(parseDyhubFrame(fixture.anonymousChat1, opts).event).toMatchObject({
      type: 'CHAT',
      user: { userId: 'anon:7681626144000791901', isAnonymous: true },
    });
    expect(parseDyhubFrame(fixture.anonymousChat2, opts).event).toMatchObject({
      type: 'CHAT',
      user: { userId: 'anon:7681626144000791902', isAnonymous: true },
    });

    expect(parseDyhubFrame(fixture.like, opts).event).toMatchObject({
      type: 'LIKE',
      count: 15,
      total: 128450,
    });

    // Gift combo: 2 -> 5 -> repeatEnd(5)
    expect(parseDyhubFrame(fixture.giftCombo1, opts).event).toMatchObject({
      type: 'GIFT',
      giftId: '5269',
      giftName: '跑车',
      groupId: '1788517960001',
      count: 2,
      groupCount: 1,
      diamondCount: 1200,
      totalDiamonds: 2400,
    });

    expect(parseDyhubFrame(fixture.giftCombo2, opts).event).toMatchObject({
      type: 'GIFT',
      count: 3, // delta 5 - 2
      groupCount: 1,
      totalDiamonds: 3600,
    });

    expect(parseDyhubFrame(fixture.giftComboEnd, opts).event).toBeNull();

    // Bundle gift with dropped intermediate packets recovered on repeatEnd=true:
    // repeatCount 1 * groupCount 10 = 10 -> repeatEnd(4) catches up (4-1)*10 = 30!
    expect(parseDyhubFrame(fixture.giftBundle1, opts).event).toMatchObject({
      type: 'GIFT',
      count: 10,
      groupCount: 10,
      totalDiamonds: 10,
      sendType: 2,
      fanTicketCount: 10,
    });
    expect(parseDyhubFrame(fixture.giftBundleEndCatchup, opts).event).toMatchObject({
      type: 'GIFT',
      count: 30,
      groupCount: 10,
      totalDiamonds: 30,
      fanTicketCount: 40,
    });
    // Both completed explicit groupIds retain tombstones until TTL
    expect(giftTracker.size).toBe(2);

    expect(parseDyhubFrame(fixture.follow, opts).event).toMatchObject({
      type: 'FOLLOW',
    });

    expect(parseDyhubFrame(fixture.shareViaFollow, opts).event).toMatchObject({
      type: 'SHARE',
    });

    expect(parseDyhubFrame(fixture.fansclub, opts).event).toMatchObject({
      type: 'FANSCLUB',
      level: 3,
      action: 'UPGRADE',
    });

    expect(parseDyhubFrame(fixture.roomStats, opts).event).toMatchObject({
      type: 'ROOM_STATS',
      onlineViewers: 356,
      totalViewers: 18920,
    });

    expect(parseDyhubFrame(fixture.roomStatusEnded, opts).event).toMatchObject({
      type: 'LIVE_STATUS',
      status: 'ENDED',
      title: '今日收市',
    });
  });
});

describe('4. douyinLiveGo parser (jwwsjlm/douyinLive)', () => {
  const fixture = JSON.parse(readFixtureText('douyin-live-go.json'));

  it('handles pong heartbeat and system live_status frames', () => {
    expect(parseDouyinLiveGoFrame('pong')).toEqual({ isPong: true, event: null });

    const online = parseDouyinLiveGoFrame(JSON.stringify(fixture.systemOnline));
    expect(online.systemStatus).toEqual({
      event: 'live_status',
      code: 'ROOM_ONLINE',
      status: 'ONLINE',
    });
    expect(online.event).toMatchObject({
      type: 'LIVE_STATUS',
      status: 'ONLINE',
      title: '多空大乱斗',
    });

    const offline = parseDouyinLiveGoFrame(fixture.systemOffline);
    expect(offline.systemStatus?.code).toBe('ROOM_OFFLINE');
    expect(offline.event).toMatchObject({ type: 'LIVE_STATUS', status: 'OFFLINE' });

    const ended = parseDouyinLiveGoFrame(fixture.systemEnded);
    expect(ended.systemStatus?.code).toBe('ROOM_ENDED');
    expect(ended.event).toMatchObject({ type: 'LIVE_STATUS', status: 'ENDED' });
  });

  it('parses all protobuf-JSON frames with V2 dual-ID, followInfo, fansClubStatus, badgeImageListV2, MemberMessage action filtering, anon isolation & bundle+catchup gifts', () => {
    const giftTracker = new GiftTracker();
    const deduplicator = new MsgDeduplicator();
    const opts = { giftTracker, deduplicator };

    expect(parseDouyinLiveGoFrame(fixture.chat, opts).event).toMatchObject({
      type: 'CHAT',
      source: 'douyin-live-go',
      msgId: '7451234567890123501',
      roomId: '7381234567890123456',
      content: '买多',
      user: {
        userId: '101652211600',
        numericUid: '101652211600',
        secUid: 'MS4wLjABAAAA_laowang_go',
        shortId: '99887766',
        nickname: '老王Go',
        avatarUrl: 'https://p3.douyinpic.com/aweme/100x100/lwgo.jpeg',
        followStatus: 1,
        payLevel: 32,
        payGrade: 32,
        fansClubName: '多空团',
        fansClubLevel: 9,
        fansClubStatus: 1,
        fansClubAnchorId: '88888888',
        badges: ['V年'],
        isRoomMember: true,
        isAdmin: true,
      },
    });

    // Member with action=1, VIP effect, top user, share tip type, and invalidFollowStatus=true
    const memberEvt = parseDouyinLiveGoFrame(fixture.member, opts).event;
    expect(memberEvt).toMatchObject({
      type: 'ENTER',
      currentViewerCount: 412,
      enterAction: 1,
      enterTipType: 6,
      isTopUser: true,
      hasVipEntranceEffect: true,
      user: {
        userId: '101652211610',
        numericUid: '101652211610',
        nickname: '量化小陈',
        avatarUrl: 'https://p3.douyinpic.com/aweme/100x100/chen.jpeg',
      },
    });
    expect(memberEvt?.type === 'ENTER' && memberEvt.user.followStatus).toBeUndefined();

    // MemberMessage action=7 / isSetToAdmin=true MUST be dropped!
    expect(parseDouyinLiveGoFrame(fixture.memberAdminAction, opts).event).toBeNull();

    // Anonymous / mysteryMan viewers MUST get isolated anon:<msgId> IDs
    expect(parseDouyinLiveGoFrame(fixture.anonymousChat1, opts).event).toMatchObject({
      type: 'CHAT',
      user: { userId: 'anon:7451234567890123591', isAnonymous: true },
    });
    expect(parseDouyinLiveGoFrame(fixture.anonymousChat2, opts).event).toMatchObject({
      type: 'CHAT',
      user: { userId: 'anon:7451234567890123592', isAnonymous: true },
    });

    expect(parseDouyinLiveGoFrame(fixture.like, opts).event).toMatchObject({
      type: 'LIKE',
      count: 20,
      total: 99000,
    });

    // Gift combo: 1 -> 4 -> repeatEnd(4)
    expect(parseDouyinLiveGoFrame(fixture.giftCombo1, opts).event).toMatchObject({
      type: 'GIFT',
      giftId: '2873',
      giftName: '棒棒糖',
      groupId: '7451999111222333444',
      count: 1,
      diamondCount: 9,
      totalDiamonds: 9,
      giftType: 1,
    });

    expect(parseDouyinLiveGoFrame(fixture.giftCombo2, opts).event).toMatchObject({
      type: 'GIFT',
      count: 3, // delta 4 - 1
      totalDiamonds: 27,
    });

    expect(parseDouyinLiveGoFrame(fixture.giftComboEnd, opts).event).toBeNull();

    // Bundle gift (甜甜圈 fallback = 52 diamonds) with packet-loss catch-up on repeatEnd=1:
    // repeatCount 1*10=10 (520 diamonds) -> repeatEnd(3) catches up (3-1)*10=20 (1040 diamonds)
    expect(parseDouyinLiveGoFrame(fixture.giftBundle1, opts).event).toMatchObject({
      type: 'GIFT',
      giftName: '甜甜圈',
      count: 10,
      groupCount: 10,
      diamondCount: 52,
      totalDiamonds: 520,
      giftType: 1,
      sendType: 2,
      fanTicketCount: 520,
    });
    expect(
      parseDouyinLiveGoFrame(fixture.giftBundleEndCatchup, opts).event
    ).toMatchObject({
      type: 'GIFT',
      giftName: '甜甜圈',
      count: 20,
      groupCount: 10,
      diamondCount: 52,
      totalDiamonds: 1040,
      fanTicketCount: 1560,
    });
    // Both completed explicit groupIds retain tombstones until TTL
    expect(giftTracker.size).toBe(2);

    expect(parseDouyinLiveGoFrame(fixture.follow, opts).event).toMatchObject({
      type: 'FOLLOW',
    });

    expect(parseDouyinLiveGoFrame(fixture.share, opts).event).toMatchObject({
      type: 'SHARE',
    });

    expect(parseDouyinLiveGoFrame(fixture.fansclub, opts).event).toMatchObject({
      type: 'FANSCLUB',
      action: 'JOIN',
      level: 1,
    });

    expect(parseDouyinLiveGoFrame(fixture.roomStats, opts).event).toMatchObject({
      type: 'ROOM_STATS',
      onlineViewers: 528,
      totalViewers: 24100,
    });
  });
});

describe('5. browserIngest parser (Tampermonkey / DOM Fiber)', () => {
  const rawFixture = readFixtureText('browser-ingest.json');

  it('parses full BrowserIngestPayload[] batch with V2 dual-ID/fan/enter metadata, diamond fallback & GiftTracker', () => {
    const giftTracker = new GiftTracker();
    const deduplicator = new MsgDeduplicator();

    const events = parseBrowserIngest(rawFixture, {
      giftTracker,
      deduplicator,
      now: 5000,
    });

    // 10 items in fixture, 1 gift repeatEnd=true suppressed -> 9 events
    expect(events).toHaveLength(9);

    expect(events[0]).toMatchObject({
      type: 'ENTER',
      source: 'browser-ingest',
      msgId: '7451234567890123601',
      roomId: '516466932480',
      enterAction: 1,
      enterTipType: 6,
      hasVipEntranceEffect: true,
      user: {
        userId: '101652211688',
        numericUid: '101652211688',
        secUid: 'MS4wLjABAAAA_zhang',
        nickname: '节奏小张',
        gender: 1,
        followStatus: 1,
        payLevel: 7,
        payGrade: 7,
        fansClubName: '多空团',
        fansClubLevel: 2,
        fansClubStatus: 1,
        fansClubAnchorId: '88888888',
        badges: ['V'],
        isRoomMember: true,
      },
    });

    expect(events[1]).toMatchObject({
      type: 'CHAT',
      content: '1 拉升',
      user: {
        userId: 'MS4wLjABAAAA_zhang',
        secUid: 'MS4wLjABAAAA_zhang',
      },
    });

    expect(events[2]).toMatchObject({
      type: 'LIKE',
      count: 18,
      user: { gender: 2 },
    });

    // Gift diamond fallback from KNOWN_DOUYIN_GIFTS ('棒棒糖' = 9 diamonds) + combo delta 1 -> 3 (delta 2)
    expect(events[3]).toMatchObject({
      type: 'GIFT',
      giftId: '685',
      giftName: '棒棒糖',
      giftIcon: 'https://p11-webcast.douyinpic.com/img/lollipop.png',
      groupId: '7451888000111222333',
      count: 1,
      diamondCount: 9,
      totalDiamonds: 9,
    });
    expect(events[4]).toMatchObject({
      type: 'GIFT',
      giftIcon: 'https://p11-webcast.douyinpic.com/img/lollipop.png',
      count: 2, // delta 3 - 1
      diamondCount: 9,
      totalDiamonds: 18,
    });

    expect(events[5]).toMatchObject({ type: 'FOLLOW' });
    expect(events[6]).toMatchObject({ type: 'SHARE' });
    expect(events[7]).toMatchObject({ type: 'FANSCLUB', level: 1, action: 'JOIN' });
    expect(events[8]).toMatchObject({
      type: 'ROOM_STATS',
      onlineViewers: 480,
      totalViewers: 15200,
    });
  });

  it('handles V2 browser-ingest edge cases: action=7 filter, anon:<msgId> isolation, groupCount & repeatEnd catch-up, and 2026 diamond fallback', () => {
    const giftTracker = new GiftTracker();
    const events = parseBrowserIngest(
      [
        // Non-entry join (action=7 admin promotion) MUST be dropped
        {
          message_type: 'join',
          msg_id: 'bi-admin-1',
          room_id: '516466932480',
          user_id: '101652211699',
          user_nickName: '新房管',
          enterAction: 7,
        },
        // Two anonymous / 'unknown' viewers MUST get distinct anon:<msgId> IDs
        {
          message_type: 'text',
          msg_id: 'bi-anon-1',
          room_id: '516466932480',
          user_id: 'unknown',
          user_nickName: '神秘人1',
          content: '1',
        },
        {
          message_type: 'text',
          msg_id: 'bi-anon-2',
          room_id: '516466932480',
          user_id: '',
          user_nickName: '神秘人2',
          isAnonymous: true,
          content: '2',
        },
        // Bundle gift + repeatEnd packet-loss catch-up (跑车 2026 fallback = 1200)
        {
          message_type: 'gift',
          msg_id: 'bi-ext-1',
          room_id: '516466932480',
          user_id: 'u-whale',
          user_nickName: '控场大拿',
          gift_id: '5269',
          gift_name: '跑车',
          gift_icon: 'https://p11-webcast.douyinpic.com/img/car.png',
          gift_combo_count: 1,
          groupCount: 5,
          gift_group_id: 'grp-ext-1',
          gift_repeat_end: 0,
        },
        {
          message_type: 'gift',
          msg_id: 'bi-ext-2',
          room_id: '516466932480',
          user_id: 'u-whale',
          user_nickName: '控场大拿',
          gift_id: '5269',
          gift_name: '跑车',
          gift_icon: 'https://p11-webcast.douyinpic.com/img/car.png',
          gift_combo_count: 3, // tick 2 dropped, caught up on repeatEnd='1' -> (3-1)*5 = 10
          groupCount: 5,
          gift_group_id: 'grp-ext-1',
          gift_repeat_end: '1',
        },
        {
          message_type: 'fansclub',
          msg_id: 'bi-ext-3',
          room_id: '516466932480',
          user_id: 'u-whale',
          user_nickName: '控场大拿',
          fansclub_level: 9,
          fansclub_action: 'UPGRADE',
        },
        {
          message_type: 'room_stats',
          msg_id: 'bi-ext-4',
          room_id: '516466932480',
          online_viewers: 1234,
          total_viewers: 56789,
        },
      ],
      { giftTracker, now: 9000 }
    );

    // 7 raw items minus 1 filtered admin join = 6 events
    expect(events).toHaveLength(6);

    expect(events[0]).toMatchObject({
      type: 'CHAT',
      user: { userId: 'anon:bi-anon-1', isAnonymous: true },
    });
    expect(events[1]).toMatchObject({
      type: 'CHAT',
      user: { userId: 'anon:bi-anon-2', isAnonymous: true },
    });
    expect(events[2]).toMatchObject({
      type: 'GIFT',
      giftIcon: 'https://p11-webcast.douyinpic.com/img/car.png',
      count: 5,
      groupCount: 5,
      diamondCount: 1200,
      totalDiamonds: 6000,
    });
    expect(events[3]).toMatchObject({
      type: 'GIFT',
      count: 10,
      groupCount: 5,
      diamondCount: 1200,
      totalDiamonds: 12000,
    });
    // Completed explicit groupId keeps a tombstone until TTL expires
    expect(giftTracker.size).toBe(1);
    expect(giftTracker.prune(9000 + 30_000)).toBe(1);
    expect(giftTracker.size).toBe(0);
    expect(events[4]).toMatchObject({
      type: 'FANSCLUB',
      level: 9,
      action: 'UPGRADE',
    });
    expect(events[5]).toMatchObject({
      type: 'ROOM_STATS',
      onlineViewers: 1234,
      totalViewers: 56789,
    });
  });
});

describe('normalizeUrl XSS & protocol hardening', () => {
  it('allows only http: and https: URLs and strips javascript:, data:, file:, vbscript:, and malformed URLs', () => {
    expect(normalizeUrl('https://p3.douyinpic.com/aweme/100x100/a.jpeg')).toBe(
      'https://p3.douyinpic.com/aweme/100x100/a.jpeg'
    );
    expect(normalizeUrl('  http://127.0.0.1:3001/icon.png  ')).toBe(
      'http://127.0.0.1:3001/icon.png'
    );

    // Dangerous schemes & malformed URLs MUST be stripped to undefined
    const dangerous = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(document.cookie)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml;base64,PHN2Zy8+',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
      'ftp://example.com/a.png',
      '//evil.com/avatar.png',
      '/local/relative.png',
      'https://example.com/a\n.png',
      '',
      '   ',
      null,
      123,
    ];
    for (const bad of dangerous) {
      expect(normalizeUrl(bad)).toBeUndefined();
    }
  });

  it('strips dangerous avatarUrl and giftIcon values inside parsers', () => {
    const events = parseBrowserIngest([
      {
        message_type: 'gift',
        msg_id: 'xss-gift-1',
        room_id: '516466932480',
        user_id: 'u-xss',
        user_nickName: '测试用户',
        user_avatar: 'javascript:alert(1)',
        gift_id: '5269',
        gift_name: '跑车',
        gift_icon: 'data:text/html,<script>alert(1)</script>',
        gift_combo_count: 1,
      },
      {
        message_type: 'text',
        msg_id: 'xss-chat-1',
        room_id: '516466932480',
        user_id: 'u-xss',
        user_nickName: '测试用户',
        user_avatar: 'file:///etc/passwd',
        content: '1',
      },
    ]);

    expect(events).toHaveLength(2);
    expect(events[0].type === 'GIFT' && events[0].user.avatarUrl).toBeUndefined();
    expect(events[0].type === 'GIFT' && events[0].giftIcon).toBeUndefined();
    expect(events[1].type === 'CHAT' && events[1].user.avatarUrl).toBeUndefined();
  });
});

describe('followStatus tri-state integrity across all 5 parsers', () => {
  const getFollowStatus = (ev: LiveEvent | null | undefined) =>
    ev && 'user' in ev ? ev.user.followStatus : 'missing_event';

  it('keeps unknown (-1, absent, whitespace, boolean, invalidFollowStatus) as undefined while preserving 0, 1, 2', () => {
    // 1. DouyinBarrageGrab
    const bgMake = (userPatch: Record<string, unknown>) =>
      parseBarrageGrabPack({
        Type: 1,
        Data: JSON.stringify({
          MsgId: '100',
          Content: '1',
          User: { Id: '1001', Nickname: '测试', ...userPatch },
        }),
      });
    expect(getFollowStatus(bgMake({ FollowStatus: -1 }))).toBeUndefined();
    expect(getFollowStatus(bgMake({}))).toBeUndefined();
    expect(getFollowStatus(bgMake({ FollowStatus: '   ' }))).toBeUndefined();
    expect(getFollowStatus(bgMake({ FollowStatus: false }))).toBeUndefined();
    expect(getFollowStatus(bgMake({ FollowStatus: 0, InvalidFollowStatus: true }))).toBeUndefined();
    expect(bgMake({ FollowStatus: 0 })).toMatchObject({ user: { followStatus: 0 } });
    expect(bgMake({ FollowStatus: 1 })).toMatchObject({ user: { followStatus: 1 } });
    expect(bgMake({ FollowStatus: 2 })).toMatchObject({ user: { followStatus: 2 } });

    // 2. skmcj/dycast
    const dycastMake = (userPatch: Record<string, unknown>) =>
      parseDycastFrame([
        {
          id: '200',
          method: 'WebcastChatMessage',
          content: '1',
          user: { id: 'MS4wLjABAAAA_dc', name: '测试', ...userPatch },
        },
      ]).events[0];
    expect(getFollowStatus(dycastMake({}))).toBeUndefined();
    expect(getFollowStatus(dycastMake({ followStatus: -1 }))).toBeUndefined();
    expect(getFollowStatus(dycastMake({ followInfo: { followStatus: 0, invalidFollowStatus: true } }))).toBeUndefined();
    expect(dycastMake({ followStatus: 0 })).toMatchObject({ user: { followStatus: 0 } });
    expect(dycastMake({ followStatus: 1 })).toMatchObject({ user: { followStatus: 1 } });
    expect(dycastMake({ followStatus: 2 })).toMatchObject({ user: { followStatus: 2 } });

    // 3. ymstar/dyhub
    const dyhubMake = (userPatch: Record<string, unknown>) =>
      parseDyhubFrame({
        id: '300',
        type: 'chat',
        user: { id: '1002', nickname: '测试', ...userPatch },
        data: { content: '1' },
      }).event;
    expect(getFollowStatus(dyhubMake({}))).toBeUndefined();
    expect(getFollowStatus(dyhubMake({ followStatus: -1 }))).toBeUndefined();
    expect(dyhubMake({ followStatus: 0 })).toMatchObject({ user: { followStatus: 0 } });
    expect(dyhubMake({ followStatus: 1 })).toMatchObject({ user: { followStatus: 1 } });
    expect(dyhubMake({ followStatus: 2 })).toMatchObject({ user: { followStatus: 2 } });

    // 4. jwwsjlm/douyinLive (Go)
    const goMake = (userPatch: Record<string, unknown>) =>
      parseDouyinLiveGoFrame({
        method: 'WebcastChatMessage',
        common: { msgId: '400' },
        content: '1',
        user: { id: '1003', nickName: '测试', ...userPatch },
      }).event;
    expect(getFollowStatus(goMake({}))).toBeUndefined();
    expect(getFollowStatus(goMake({ followStatus: -1 }))).toBeUndefined();
    expect(getFollowStatus(goMake({ followInfo: { followStatus: 0, invalidFollowStatus: true } }))).toBeUndefined();
    expect(goMake({ followInfo: { followStatus: 0 } })).toMatchObject({ user: { followStatus: 0 } });
    expect(goMake({ followInfo: { followStatus: 1 } })).toMatchObject({ user: { followStatus: 1 } });
    expect(goMake({ followInfo: { followStatus: 2 } })).toMatchObject({ user: { followStatus: 2 } });

    // 5. browserIngest (Tampermonkey) + heartbeat envelope handling
    const biMake = (patch: Record<string, unknown>) =>
      parseBrowserIngest({
        message_type: 'text',
        msg_id: '500',
        user_id: 'dom_1234',
        user_nickName: '测试',
        content: '1',
        ...patch,
      })[0];
    expect(getFollowStatus(biMake({}))).toBeUndefined();
    expect(getFollowStatus(biMake({ user_follow_status: -1 }))).toBeUndefined();
    expect(getFollowStatus(biMake({ user_follow_status: ' ' }))).toBeUndefined();
    expect(getFollowStatus(biMake({ followStatus: 0, invalidFollowStatus: true }))).toBeUndefined();
    expect(biMake({ followStatus: 0 })).toMatchObject({ user: { followStatus: 0 } });
    expect(biMake({ followStatus: 1 })).toMatchObject({ user: { followStatus: 1 } });
    expect(biMake({ followStatus: 2 })).toMatchObject({ user: { followStatus: 2 } });

    // Heartbeat envelopes return [] cleanly without interfering with regular events
    expect(
      parseBrowserIngest({
        events: [
          {
            message_type: 'heartbeat',
            dom_observers: 2,
            hook_mode: 'hybrid',
            script_version: '2.1.0',
            timestamp: 1_730_000_000_000,
          },
        ],
      })
    ).toEqual([]);
    const mixed = parseBrowserIngest({
      events: [
        { message_type: 'heartbeat', dom_observers: 2, hook_mode: 'fiber' },
        {
          message_type: 'text',
          msg_id: '501',
          user_id: 'dom_abcd',
          user_nickName: '测试',
          content: '1',
        },
      ],
    });
    expect(mixed).toHaveLength(1);
    expect(mixed[0].type).toBe('CHAT');
  });
});

describe('Douyin Protobuf mystery_man enum (1=normal public user, 2=mystery man) across all 5 parsers', () => {
  const REAL_UID = '3010900338422943';
  const REAL_SEC = 'MS4wLjABAAAA_real_shusheng_sec';
  const REAL_NICK = '书生@';

  it('isMysteryManFlag returns true ONLY for enum value 2 (never 0 or 1)', () => {
    expect(isMysteryManFlag(0)).toBe(false);
    expect(isMysteryManFlag(1)).toBe(false);
    expect(isMysteryManFlag('1')).toBe(false);
    expect(isMysteryManFlag(undefined)).toBe(false);
    expect(isMysteryManFlag(null)).toBe(false);
    expect(isMysteryManFlag(2)).toBe(true);
    expect(isMysteryManFlag('2')).toBe(true);
  });

  it('treats mystery_man=1 as normal public viewer (isAnonymous falsy, keeps userId) and mystery_man=2 / is_anonymous=true as anonymous across all 5 parsers', () => {
    // 1. douyinLiveGoParser (snake_case real Douyin Protobuf User fields)
    const goNormal = parseDouyinLiveGoFrame({
      method: 'WebcastChatMessage',
      common: { msg_id: 'mm-go-1' },
      content: '1',
      user: {
        id_str: REAL_UID,
        sec_uid: REAL_SEC,
        nickname: REAL_NICK,
        mystery_man: 1,
      },
    }).event;
    expect(goNormal).toMatchObject({
      type: 'CHAT',
      user: {
        userId: REAL_UID,
        numericUid: REAL_UID,
        secUid: REAL_SEC,
        nickname: REAL_NICK,
      },
    });
    expect(goNormal?.type === 'CHAT' && Boolean(goNormal.user.isAnonymous)).toBe(false);

    const goMystery2 = parseDouyinLiveGoFrame({
      method: 'WebcastChatMessage',
      common: { msg_id: 'mm-go-2' },
      content: '1',
      user: { id_str: REAL_UID, sec_uid: REAL_SEC, nickname: '神秘人007', mystery_man: 2 },
    }).event;
    expect(goMystery2?.type === 'CHAT' && goMystery2.user.isAnonymous).toBe(true);

    const goExplicitAnon = parseDouyinLiveGoFrame({
      method: 'WebcastChatMessage',
      common: { msg_id: 'mm-go-3' },
      content: '1',
      user: { id_str: REAL_UID, nickname: '神秘人008', mystery_man: 1, is_anonymous: true },
    }).event;
    expect(goExplicitAnon?.type === 'CHAT' && goExplicitAnon.user.isAnonymous).toBe(true);

    // 2. browserIngestParser
    const biNormal = parseBrowserIngest({
      message_type: 'text',
      msg_id: 'mm-bi-1',
      user_id: REAL_UID,
      numericUid: REAL_UID,
      secUid: REAL_SEC,
      user_nickName: REAL_NICK,
      user_mystery_man: 1,
      content: '1',
    })[0];
    expect(biNormal).toMatchObject({
      type: 'CHAT',
      user: { userId: REAL_UID, numericUid: REAL_UID, secUid: REAL_SEC, nickname: REAL_NICK },
    });
    expect(biNormal?.type === 'CHAT' && Boolean(biNormal.user.isAnonymous)).toBe(false);

    const biMystery2 = parseBrowserIngest({
      message_type: 'text',
      msg_id: 'mm-bi-2',
      user_id: REAL_UID,
      user_nickName: '神秘人007',
      user_mystery_man: 2,
      content: '1',
    })[0];
    expect(biMystery2?.type === 'CHAT' && biMystery2.user.isAnonymous).toBe(true);

    const biExplicitAnon = parseBrowserIngest({
      message_type: 'text',
      msg_id: 'mm-bi-3',
      user_id: REAL_UID,
      user_nickName: '神秘人008',
      user_mystery_man: 1,
      user_is_anonymous: true,
      content: '1',
    })[0];
    expect(biExplicitAnon?.type === 'CHAT' && biExplicitAnon.user.isAnonymous).toBe(true);

    // 3. barrageGrabParser
    const bgMake = (userPatch: Record<string, unknown>, msgId: string) =>
      parseBarrageGrabPack({
        Type: 1,
        Data: JSON.stringify({
          MsgId: msgId,
          Content: '1',
          User: { Id: REAL_UID, SecUid: REAL_SEC, Nickname: REAL_NICK, ...userPatch },
        }),
      });
    const bgNormal = bgMake({ MysteryMan: 1 }, 'mm-bg-1');
    expect(bgNormal).toMatchObject({
      type: 'CHAT',
      user: { userId: REAL_UID, numericUid: REAL_UID, secUid: REAL_SEC, nickname: REAL_NICK },
    });
    const isAnon = (ev: LiveEvent | null | undefined) =>
      ev && 'user' in ev ? Boolean(ev.user.isAnonymous) : false;

    expect(isAnon(bgNormal)).toBe(false);
    expect(isAnon(bgMake({ MysteryMan: 2 }, 'mm-bg-2'))).toBe(true);
    expect(isAnon(bgMake({ MysteryMan: 1, IsAnonymous: true }, 'mm-bg-3'))).toBe(true);

    // 4. dyhubParser
    const dyhubMake = (userPatch: Record<string, unknown>, id: string) =>
      parseDyhubFrame({
        id,
        type: 'chat',
        user: { id: REAL_UID, secUid: REAL_SEC, nickname: REAL_NICK, ...userPatch },
        data: { content: '1' },
      }).event;
    const dhNormal = dyhubMake({ mysteryMan: 1 }, 'mm-dh-1');
    expect(dhNormal).toMatchObject({
      type: 'CHAT',
      user: { userId: REAL_UID, numericUid: REAL_UID, secUid: REAL_SEC, nickname: REAL_NICK },
    });
    expect(isAnon(dhNormal)).toBe(false);
    expect(isAnon(dyhubMake({ mysteryMan: 2 }, 'mm-dh-2'))).toBe(true);
    expect(isAnon(dyhubMake({ mysteryMan: 1, isAnonymous: true }, 'mm-dh-3'))).toBe(true);

    // 5. dycastParser
    const dycastMake = (userPatch: Record<string, unknown>, id: string) =>
      parseDycastFrame([
        {
          id,
          method: 'WebcastChatMessage',
          content: '1',
          user: { id: REAL_UID, secUid: REAL_SEC, name: REAL_NICK, ...userPatch },
        },
      ]).events[0];
    const dcNormal = dycastMake({ mysteryMan: 1 }, 'mm-dc-1');
    expect(dcNormal).toMatchObject({
      type: 'CHAT',
      user: { userId: REAL_UID, numericUid: REAL_UID, secUid: REAL_SEC, nickname: REAL_NICK },
    });
    expect(isAnon(dcNormal)).toBe(false);
    expect(isAnon(dycastMake({ mysteryMan: 2 }, 'mm-dc-2'))).toBe(true);
    expect(isAnon(dycastMake({ mysteryMan: 1, isAnonymous: true }, 'mm-dc-3'))).toBe(true);
  });
});
