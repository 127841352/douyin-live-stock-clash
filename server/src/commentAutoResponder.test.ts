import { afterEach, describe, expect, it } from 'vitest';
import {
  GIFT_TIER_RULES,
  STOCK_CATALOG,
  containsForbiddenStageText,
  formatShortViewerId,
  parseDanmakuCommand,
  type AutoReplyTopic,
  type LiveUser,
  type StageEffectEvent,
} from '@livestock/shared';
import { CareerRepository } from './careerRepository.js';
import {
  AUTO_REPLY_THROTTLE,
  CommentAutoResponder,
  MAX_AUTO_REPLIES,
  classifyViewerChatTopic,
  guardAutoReplyCopy,
  sanitizeAutoReplyNickname,
} from './commentAutoResponder.js';
import { BOT_NICKNAME_POOL, CrowdSimulator, DEMO_VIEWER_COMMENTS } from './crowdSimulator.js';
import { GameSessionManager } from './gameSession.js';
import { createLiveStockServer, type LiveStockServerInstance } from './wsAndHttp.js';

function makeViewer(
  uid: string,
  nickname: string,
  opts?: { followStatus?: 0 | 1 | 2; isBot?: boolean; avatarUrl?: string }
): LiveUser {
  return {
    userId: opts?.isBot ? `bot:${uid}` : uid,
    numericUid: opts?.isBot ? undefined : uid,
    nickname,
    avatarUrl: opts?.avatarUrl,
    followStatus: opts?.followStatus ?? 1,
    isBot: opts?.isBot ?? false,
  };
}

describe('CommentAutoResponder & GameSession Smart Auto-Reply Suite', () => {
  const repos: CareerRepository[] = [];
  const servers: LiveStockServerInstance[] = [];

  function createSessionHarness(stockCode = '#01', startTime = 1_700_000_000_000) {
    let now = startTime;
    const repo = new CareerRepository(':memory:');
    repos.push(repo);
    const effects: StageEffectEvent[] = [];

    const session = new GameSessionManager({
      careerRepo: repo,
      initialStockCode: stockCode,
      initialPatternId: 'BOX_CONSOLIDATION',
      requireFollowToTrade: true,
      nowFn: () => now,
      rng: () => 0.5,
      onEffect: (fx) => effects.push(fx),
    });
    session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, now);

    return {
      session,
      repo,
      effects,
      getNow: () => now,
      advance: (ms: number) => {
        now += ms;
        return now;
      },
    };
  }

  afterEach(async () => {
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const r of repos.splice(0)) {
      r.close();
    }
  });

  it('classifies non-command viewer comments accurately, populates snapshot.autoReplies (max 4, newest first), emits AUTO_REPLY effects, and never blocks or forces trades', () => {
    const { session, effects, getNow, advance } = createSessionHarness('#01');

    // Unfollowed newcomer asks "怎么玩" -> gets HOW_TO_PLAY reply, stays flat, and does NOT incur trade cooldown
    const newcomer = makeViewer('7320000000000000001', '萌新小丸子', { followStatus: 0 });
    const acceptedHow = session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'chat_how_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: newcomer,
        content: '这游戏怎么玩呀？',
      },
      getNow()
    );
    expect(acceptedHow).toBe(true);

    let snap = session.getSnapshot();
    expect(snap.autoReplyEnabled).toBe(true);
    expect(snap.autoReplies).toHaveLength(1);
    expect(snap.autoReplies?.[0].topic).toBe('HOW_TO_PLAY');
    expect(snap.autoReplies?.[0].topicLabel).toBe('提问玩法');
    expect(snap.autoReplies?.[0].accent).toBe('cyan');
    expect(snap.autoReplies?.[0].nickname).toBe('萌新小丸子');
    expect(snap.autoReplies?.[0].replyText).toBe(
      '免关注直接玩！首次发弹幕送1000分 · 扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋 · 扣 积分 查分'
    );
    expect(session.getTrader('7320000000000000001')?.position).toBeNull();

    const autoFx1 = effects.find((fx) => fx.type === 'AUTO_REPLY');
    expect(autoFx1).toBeDefined();
    expect(autoFx1?.title).toBe('@萌新小丸子 · 提问玩法');
    expect(autoFx1?.subtitle).toBe(snap.autoReplies?.[0].replyText);
    expect(autoFx1?.autoReply?.id).toBe(snap.autoReplies?.[0].id);

    // Followed viewer who just sent a non-command comment can IMMEDIATELY send `1` 50ms later (no trade cooldown charged!)
    advance(2_500);
    const worker = makeViewer('7320000000000000002', '反画饼先锋', { followStatus: 1 });
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'chat_roast_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: worker,
        content: '老板又画饼了',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].topic).toBe('ROAST_BOSS');
    expect(session.getSnapshot().autoReplies?.[0].topicLabel).toBe('职场锐评');
    expect(session.getSnapshot().autoReplies?.[0].accent).toBe('gold');

    advance(50);
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'trade_right_after_chat',
        source: 'dyhub',
        timestamp: getNow(),
        user: worker,
        content: '1',
      },
      getNow()
    );
    expect(session.getTrader('7320000000000000002')?.zone).toBe('BULL');

    // Mountain SOS ("山顶好冷" and "山顶风好大救命")
    advance(2_500);
    const climber = makeViewer('7320000000000000003', '早八受难人', { followStatus: 1 });
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'chat_sos_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: climber,
        content: '山顶好冷',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].topic).toBe('MOUNTAIN_SOS');
    expect(session.getSnapshot().autoReplies?.[0].topicLabel).toBe('黄袍求救');
    expect(session.getSnapshot().autoReplies?.[0].accent).toBe('cyan');

    // Bull call ("能涨吗") references live buyRatioPct%
    advance(2_500);
    const bullCaller = makeViewer('7320000000000000004', '工位摸鱼王', { followStatus: 1 });
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'chat_bull_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: bullCaller,
        content: '能涨吗',
      },
      getNow()
    );
    snap = session.getSnapshot();
    expect(snap.autoReplies?.[0].topic).toBe('BULL_CALL');
    expect(snap.autoReplies?.[0].topicLabel).toBe('买涨助威');
    expect(snap.autoReplies?.[0].accent).toBe('bull');
    expect(snap.autoReplies?.[0].replyText).toMatch(/\d+%/);
    expect(snap.autoReplies?.[0].replyText).toContain('买涨');

    // Bear call ("要跌了吗") references live sellRatioPct% and caps snapshot.autoReplies at MAX_AUTO_REPLIES (4)
    advance(2_500);
    const bearCaller = makeViewer('7320000000000000005', '改稿第八版', { followStatus: 1 });
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'chat_bear_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: bearCaller,
        content: '泡沫太大要跌了吧',
      },
      getNow()
    );
    snap = session.getSnapshot();
    expect(snap.autoReplies).toHaveLength(MAX_AUTO_REPLIES);
    expect(snap.autoReplies?.[0].topic).toBe('BEAR_CALL');
    expect(snap.autoReplies?.[0].topicLabel).toBe('买跌助威');
    expect(snap.autoReplies?.[0].accent).toBe('bear');
    expect(snap.autoReplies?.[0].replyText).toMatch(/\d+%/);
    expect(snap.autoReplies?.[0].replyText).toContain('买跌');

    // Pure bare commands ('1', '2', '3', '买涨', '买跌', '复活', '投1') do NOT classify as conversational chat topics
    for (const cmdText of ['1', '2', '3', '买涨', '买跌', '1买涨', '2买跌', '复活', '投1', '落袋', '返场']) {
      expect(classifyViewerChatTopic(cmdText, parseDanmakuCommand(cmdText))).toBeNull();
    }
  });

  it('generates SCORE_CHECK on `查`, GIFT_THANKS on non-MICRO / quiet-room MICRO gifts, and ambient standout banter ONLY after 5000ms quiet', () => {
    const { session, getNow, advance } = createSessionHarness('#02');
    const u1 = makeViewer('7320000000000000011', '发际线守卫', { followStatus: 1 });
    const u2 = makeViewer('7320000000000000012', '冰美式吨吨', { followStatus: 1 });

    // Cold room (>6s quiet): even a MICRO gift triggers GIFT_THANKS
    session.handleLiveEvent(
      {
        type: 'GIFT',
        msgId: 'g_micro_cold',
        source: 'dyhub',
        timestamp: getNow(),
        user: u1,
        giftId: 'heart',
        giftName: '小心心',
        count: 1,
        diamondCount: 1,
        totalDiamonds: 1,
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].topic).toBe('GIFT_THANKS');
    expect(session.getSnapshot().autoReplies?.[0].topicLabel).toBe('火力支援');
    expect(session.getSnapshot().autoReplies?.[0].replyText).toContain('小心心');

    // Active room (2s later < 6s): MICRO gift from u2 does NOT trigger GIFT_THANKS
    advance(2_000);
    const prevTopId = session.getSnapshot().autoReplies?.[0].id;
    session.handleLiveEvent(
      {
        type: 'GIFT',
        msgId: 'g_micro_active',
        source: 'dyhub',
        timestamp: getNow(),
        user: u2,
        giftId: 'rose',
        giftName: '玫瑰',
        count: 1,
        diamondCount: 1,
        totalDiamonds: 1,
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].id).toBe(prevTopId);

    // Non-MICRO gift (`甜甜圈`, 52 diamonds, MEDIUM) triggers GIFT_THANKS immediately (>400ms high-priority gap)
    session.handleLiveEvent(
      {
        type: 'GIFT',
        msgId: 'g_medium_active',
        source: 'dyhub',
        timestamp: getNow(),
        user: u2,
        giftId: 'donut',
        giftName: '甜甜圈',
        count: 1,
        diamondCount: 52,
        totalDiamonds: 52,
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].topic).toBe('GIFT_THANKS');
    expect(session.getSnapshot().autoReplies?.[0].replyText).toContain('甜甜圈');

    // `查` (QUERY) generates SCORE_CHECK (`战绩播报`) with visible 4-char short ID, score & rank
    advance(1_200);
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'q_score_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: u1,
        content: '查',
      },
      getNow()
    );
    const scoreReply = session.getSnapshot().autoReplies?.[0];
    expect(scoreReply?.topic).toBe('SCORE_CHECK');
    expect(scoreReply?.topicLabel).toBe('战绩播报');
    expect(scoreReply?.replyText).toContain('实时战绩');
    expect(scoreReply?.replyText).toContain(`[ID:${formatShortViewerId(u1.userId)}]`);
    expect(scoreReply?.replyText).toContain('#');
    expect(containsForbiddenStageText(scoreReply?.replyText ?? '')).toBe(false);

    // `积分` also generates SCORE_CHECK (`战绩播报`) with distinct 4-char ID for another viewer (after u2's 1.0s per-user gap)
    advance(1_500);
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'q_score_2_jifen',
        source: 'dyhub',
        timestamp: getNow(),
        user: u2,
        content: '积分',
      },
      getNow()
    );
    const jifenReply = session.getSnapshot().autoReplies?.[0];
    expect(jifenReply?.topic).toBe('SCORE_CHECK');
    expect(jifenReply?.replyText).toContain(`[ID:${formatShortViewerId(u2.userId)}]`);
    expect(containsForbiddenStageText(jifenReply?.replyText ?? '')).toBe(false);

    // Big `1` trade within < 5000ms of direct reply MUST NOT emit ambient trade banter
    advance(2_500);
    const beforeAmbientId = session.getSnapshot().autoReplies?.[0].id;
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'big_trade_too_soon',
        source: 'dyhub',
        timestamp: getNow(),
        user: u2,
        content: '1',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].id).toBe(beforeAmbientId);

    // After >= 5000ms of quiet, a big `2` entry DOES flip an ambient stock-specific roast card!
    advance(AUTO_REPLY_THROTTLE.AMBIENT_QUIET_MS + 200);
    const u3 = makeViewer('7320000000000000013', '拼好饭盟主', { followStatus: 1 });
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'big_trade_quiet',
        source: 'dyhub',
        timestamp: getNow(),
        user: u3,
        content: '2',
      },
      getNow()
    );
    const ambientReply = session.getSnapshot().autoReplies?.[0];
    expect(ambientReply?.id).not.toBe(beforeAmbientId);
    expect(ambientReply?.userId).toContain('7320000000000000013');
    expect(ambientReply?.topicLabel).toBe('买跌队');
    expect(ambientReply?.replyText).toContain(STOCK_CATALOG[1].name);
  });

  it('NEVER echoes raw malicious/forbidden viewer chat, nicknames, or gift names across ALL 12 stocks (#01..#12) and ALL 8 topics', () => {
    const responder = new CommentAutoResponder();
    let now = 1_700_000_000_000;

    const maliciousPayloads: ReadonlyArray<{ raw: string; expectedTopic?: AutoReplyTopic }> = [
      { raw: '怎么玩 A股 600519 稳赚加微信 13812345678 <script>alert(1)</script>', expectedTopic: 'HOW_TO_PLAY' },
      { raw: '老板画饼 爆仓 100x BTC 涨停封板 卧槽 ¥99999 十万块钱', expectedTopic: 'ROAST_BOSS' },
      { raw: '山顶好冷 上天台跳楼 亏钱回本 688981', expectedTopic: 'MOUNTAIN_SOS' },
      { raw: '能涨吗 梭哈买涨大A股神带单包赚', expectedTopic: 'BULL_CALL' },
      { raw: '要跌了 跌停炸板游资割韭菜平仓 00700.HK', expectedTopic: 'BEAR_CALL' },
      { raw: '今晚热闹 \u202e股A 開戶送紅包 L.i.v.e.S.t.o.c.k MA5 MA10 VOL', expectedTopic: 'HYPE_BANTER' },
    ];

    const maliciousNicknames = [
      'A股股神600519',
      '加微信13812345678',
      '涨停游资爆仓王',
      '<img src=x onerror=alert(1)>',
      '\u202e915006户开',
    ];

    expect(STOCK_CATALOG).toHaveLength(12);

    for (const stock of STOCK_CATALOG) {
      // Test multiple variants per topic & stock
      for (let v = 0; v < 4; v++) {
        for (let i = 0; i < maliciousPayloads.length; i++) {
          now += 10_000;
          const payload = maliciousPayloads[i];
          const badNick = maliciousNicknames[(i + v) % maliciousNicknames.length];
          const item = responder.respondToChat({
            userId: `u_${stock.code}_${v}_${i}`,
            nickname: badNick,
            avatarUrl: 'javascript:alert(1)',
            rawText: payload.raw,
            parsedCommand: null,
            stock,
            orderFlow: { buyRatioPct: 68, sellRatioPct: 32 },
            isBot: false,
            now,
          });

          expect(item).not.toBeNull();
          expect(item!.topic).toBe(payload.expectedTopic);
          expect(item!.avatarUrl).toBeUndefined();
          expect(containsForbiddenStageText(item!.nickname)).toBe(false);
          expect(containsForbiddenStageText(item!.topicLabel)).toBe(false);
          expect(containsForbiddenStageText(item!.replyText)).toBe(false);
          expect(item!.replyText).not.toContain('600519');
          expect(item!.replyText).not.toContain('13812345678');
          expect(item!.replyText).not.toContain('<script>');
          expect(item!.replyText).not.toContain('[已过滤]');
        }
      }

      // Test SCORE_CHECK (including tricky 6-digit score values like 600519!)
      now += 10_000;
      const scoreItem = responder.respondToScoreCheck({
        userId: `u_score_${stock.code}`,
        nickname: '平仓韭菜王600519',
        totalScore: 600_519,
        roundRoi: 0.42,
        rank: 1,
        isBot: false,
        now,
      });
      expect(scoreItem).not.toBeNull();
      expect(scoreItem!.replyText).toContain(`[ID:${formatShortViewerId(`u_score_${stock.code}`)}]`);
      expect(containsForbiddenStageText(scoreItem!.nickname)).toBe(false);
      expect(containsForbiddenStageText(scoreItem!.topicLabel)).toBe(false);
      expect(containsForbiddenStageText(scoreItem!.replyText)).toBe(false);

      // Test GIFT_THANKS across all 7 gift tiers + malicious gift name
      for (const rule of GIFT_TIER_RULES) {
        now += 10_000;
        const giftItem = responder.respondToGift({
          userId: `u_gift_${stock.code}_${rule.tier}`,
          nickname: '豪刷狂刷大哥',
          giftName: 'A股600519开户大红包',
          count: 2,
          tier: rule.tier,
          diamondValue: Math.max(10, rule.minDiamonds),
          orderMultiplierLabel: rule.orderMultiplierLabel,
          isBot: false,
          now,
        });
        expect(giftItem).not.toBeNull();
        expect(containsForbiddenStageText(giftItem!.nickname)).toBe(false);
        expect(containsForbiddenStageText(giftItem!.topicLabel)).toBe(false);
        expect(containsForbiddenStageText(giftItem!.replyText)).toBe(false);
        expect(giftItem!.replyText).toContain('神秘好礼');
      }

      // Test Ambient BIG_TRADE (LONG & SHORT) + MOUNTAIN_WIPE on every stock #01..#12
      for (const ambient of [
        { kind: 'BIG_TRADE' as const, side: 'LONG' as const },
        { kind: 'BIG_TRADE' as const, side: 'SHORT' as const },
        { kind: 'MOUNTAIN_WIPE' as const, side: undefined },
      ]) {
        now += 10_000;
        const ambItem = responder.respondToAmbientStandout({
          kind: ambient.kind,
          side: ambient.side,
          userId: `u_amb_${stock.code}_${ambient.kind}_${ambient.side ?? 'm'}`,
          nickname: '梭哈爆仓客',
          stock,
          isBot: false,
          now,
        });
        expect(ambItem).not.toBeNull();
        expect(containsForbiddenStageText(ambItem!.nickname)).toBe(false);
        expect(containsForbiddenStageText(ambItem!.topicLabel)).toBe(false);
        expect(containsForbiddenStageText(ambItem!.replyText)).toBe(false);
      }
    }

    // Verify guardAutoReplyCopy & sanitizeAutoReplyNickname fallback defenses directly
    expect(containsForbiddenStageText(guardAutoReplyCopy('今天A股600519涨停了'))).toBe(false);
    expect(containsForbiddenStageText(sanitizeAutoReplyNickname('开户加微信600519'))).toBe(false);
  });

  it('enforces anti-strobe surge throttling under 500-viewer bursts and lets human replies immediately preempt bots', () => {
    const { session, effects, getNow, advance } = createSessionHarness('#01');

    // 1. Bot emits a comment at t0 -> succeeds
    const bot1 = makeViewer('sim_bot_1', '工位摸鱼王', { isBot: true });
    const bot2 = makeViewer('sim_bot_2', '改稿第八版', { isBot: true });
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'bot_c1',
        source: 'simulator',
        timestamp: getNow(),
        user: bot1,
        content: '老板画的大饼我一口不吃',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies).toHaveLength(1);
    expect(session.getSnapshot().autoReplies?.[0].nickname).toBe('工位摸鱼王');

    // 2. Second bot comment 2,000ms later (< 15,000ms bot global gap) -> throttled!
    advance(2_000);
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'bot_c2_throttled',
        source: 'simulator',
        timestamp: getNow(),
        user: bot2,
        content: '甲方又让改回第一版了',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies).toHaveLength(1);

    // 3. Real human sends a comment just 150ms after bot attempt -> IMMEDIATELY PREEMPTS bot!
    advance(150);
    const human1 = makeViewer('7321000000000000001', '真实观众甲');
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'human_preempt_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: human1,
        content: '还能继续涨吗兄弟们',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].nickname).toBe('真实观众甲');
    expect(session.getSnapshot().autoReplies?.[0].topic).toBe('BULL_CALL');

    // 4. Bot tries to reply 7,000ms after human (< 8,000ms human protection & < 15,000ms bot gap) -> BLOCKED!
    expect(AUTO_REPLY_THROTTLE.BOT_HUMAN_PROTECT_MS).toBe(8_000);
    expect(AUTO_REPLY_THROTTLE.BOT_GLOBAL_MS).toBe(15_000);
    advance(7_000);
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'bot_blocked_by_human',
        source: 'simulator',
        timestamp: getNow(),
        user: bot2,
        content: '山顶风好大救命',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].nickname).toBe('真实观众甲');

    // Also verify human `积分查询` (SCORE_CHECK) stays protected from bots for the full 8s window
    advance(1_200);
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'human_score_check_protect',
        source: 'dyhub',
        timestamp: getNow(),
        user: human1,
        content: '积分查询',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].topic).toBe('SCORE_CHECK');
    expect(session.getSnapshot().autoReplies?.[0].nickname).toBe('真实观众甲');
    advance(7_500);
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'bot_blocked_during_score_check',
        source: 'simulator',
        timestamp: getNow(),
        user: bot1,
        content: '老板又画饼了',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].topic).toBe('SCORE_CHECK');
    expect(session.getSnapshot().autoReplies?.[0].nickname).toBe('真实观众甲');

    // 5. 500-viewer simultaneous chat surge over 2,000ms -> at most 1 standard reply fires (zero strobing!)
    advance(3_000);
    const beforeSurgeCount = effects.filter((fx) => fx.type === 'AUTO_REPLY').length;
    for (let i = 0; i < 500; i++) {
      advance(3); // 500 * 3ms = 1,500ms total (< 2,200ms standard human global gap)
      session.handleLiveEvent(
        {
          type: 'CHAT',
          msgId: `surge_chat_${i}`,
          source: 'dyhub',
          timestamp: getNow(),
          user: makeViewer(`7329000000000${String(i).padStart(6, '0')}`, `热心观众${i}`),
          content: '老板又在画大饼啦',
        },
        getNow()
      );
    }
    const surgeReplies =
      effects.filter((fx) => fx.type === 'AUTO_REPLY').length - beforeSurgeCount;
    expect(surgeReplies).toBe(1);

    // 6. High-priority newcomer `HOW_TO_PLAY` / `SCORE_CHECK` only needs >= 400ms global gap, while same user needs 1,000ms
    expect(AUTO_REPLY_THROTTLE.HIGH_PRIORITY_GLOBAL_MS).toBe(400);
    expect(AUTO_REPLY_THROTTLE.HIGH_PRIORITY_USER_MS).toBe(1_000);
    const newcomer = makeViewer('7321000000000000099', '刚进直播间');
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'hp_newcomer_1',
        source: 'dyhub',
        timestamp: getNow(),
        user: newcomer,
        content: '怎么玩',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].nickname).toBe('刚进直播间');
    expect(session.getSnapshot().autoReplies?.[0].topic).toBe('HOW_TO_PLAY');

    // Same newcomer asking a different how-to-play phrase 600ms later (< 1,000ms per-user gap) is throttled
    const newcomerReplyId = session.getSnapshot().autoReplies?.[0].id;
    advance(600);
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'hp_newcomer_repeat_too_fast',
        source: 'dyhub',
        timestamp: getNow(),
        user: newcomer,
        content: '新来的教教规则',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].id).toBe(newcomerReplyId);

    // Another real viewer sending `积分` right at +600ms (>= 400ms global gap) gets instant SCORE_CHECK!
    const quickChecker = makeViewer('7321000000000000100', '极速查分侠');
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'hp_quick_score_check',
        source: 'dyhub',
        timestamp: getNow(),
        user: quickChecker,
        content: '积分',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].nickname).toBe('极速查分侠');
    expect(session.getSnapshot().autoReplies?.[0].topic).toBe('SCORE_CHECK');

    // Once >= 1,000ms per-user gap & >= 400ms global gap elapse, newcomer's `查` succeeds instantaneously too!
    advance(450);
    session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'hp_newcomer_score_after_1s',
        source: 'dyhub',
        timestamp: getNow(),
        user: newcomer,
        content: '查',
      },
      getNow()
    );
    expect(session.getSnapshot().autoReplies?.[0].nickname).toBe('刚进直播间');
    expect(session.getSnapshot().autoReplies?.[0].topic).toBe('SCORE_CHECK');
  });

  it('showcases lively demo comments in CrowdSimulator, clears bot autoReplies on purge/GO_LIVE_CLEAN, and honors POST /api/host/rules autoReplyEnabled toggle', async () => {
    // Verify workplace/roast nicknames & demo comments are 100% compliant
    for (const expectedNick of [
      '反画饼先锋',
      '改稿第八版',
      '工位摸鱼王',
      '发际线守卫',
      '早八受难人',
    ]) {
      expect(BOT_NICKNAME_POOL).toContain(expectedNick);
    }
    for (const comment of DEMO_VIEWER_COMMENTS) {
      expect(containsForbiddenStageText(comment)).toBe(false);
    }

    const server = createLiveStockServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      autoStartLoop: false,
      simulatorConfig: { enabled: true, intensity: 'LIVELY', targetBotCount: 30 },
    });
    servers.push(server);
    const { port } = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    let t = Date.now();
    server.session.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, t);

    // Run 35 seconds of simulator ticks (respecting 15s BOT_GLOBAL_MS) -> simulator bots emit realistic demo comments & generate clean autoReplies
    for (let i = 0; i < 140; i++) {
      t += 250;
      server.stepTick(t);
    }
    const demoSnap = server.session.getSnapshot(server.simulator.getConfig());
    expect((demoSnap.autoReplies ?? []).length).toBeGreaterThanOrEqual(2);
    for (const item of demoSnap.autoReplies ?? []) {
      expect(containsForbiddenStageText(item.nickname)).toBe(false);
      expect(containsForbiddenStageText(item.topicLabel)).toBe(false);
      expect(containsForbiddenStageText(item.replyText)).toBe(false);
    }

    // Add a real human reply, then purgeSimulatedTraders({ includeHostTestUsers: false }) -> bot replies purged, human reply kept!
    t += 3_000;
    server.session.handleLiveEvent(
      {
        type: 'CHAT',
        msgId: 'real_human_before_purge',
        source: 'dyhub',
        timestamp: t,
        user: makeViewer('7322000000000000001', '真机铁粉小王'),
        content: '怎么玩呀',
      },
      t
    );
    server.session.purgeSimulatedTraders({ includeHostTestUsers: false });
    const afterBotPurge = server.session.getSnapshot().autoReplies ?? [];
    expect(afterBotPurge.length).toBe(1);
    expect(afterBotPurge[0].nickname).toBe('真机铁粉小王');

    // GO_LIVE_CLEAN wipes autoReplies completely to [] for a spotless broadcast start
    const cleanRes = await fetch(`${baseUrl}/api/host/round`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'GO_LIVE_CLEAN' }),
    }).then((r) => r.json());
    expect(cleanRes.ok).toBe(true);
    expect(cleanRes.data.snapshot.autoReplies).toEqual([]);
    expect(server.session.getSnapshot().autoReplies).toEqual([]);

    // POST /api/host/rules rejects non-boolean autoReplyEnabled with HTTP 400
    const badRulesResp = await fetch(`${baseUrl}/api/host/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoReplyEnabled: 'disabled' }),
    });
    expect(badRulesResp.status).toBe(400);
    expect((await badRulesResp.json()).ok).toBe(false);

    // POST /api/host/rules { autoReplyEnabled: false } disables new auto-replies
    const disableResp = await fetch(`${baseUrl}/api/host/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoReplyEnabled: false }),
    }).then((r) => r.json());
    expect(disableResp.ok).toBe(true);
    expect(disableResp.data.autoReplyEnabled).toBe(false);
    expect(server.session.getSnapshot().autoReplyEnabled).toBe(false);

    await fetch(`${baseUrl}/api/host/inject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'CHAT',
        nickname: '测试观众',
        content: '怎么玩呀？',
      }),
    });
    expect(server.session.getSnapshot().autoReplies).toEqual([]);

    // Re-enabling { autoReplyEnabled: true } immediately restores smart auto-replies
    const enableResp = await fetch(`${baseUrl}/api/host/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoReplyEnabled: true }),
    }).then((r) => r.json());
    expect(enableResp.ok).toBe(true);
    expect(enableResp.data.autoReplyEnabled).toBe(true);

    await fetch(`${baseUrl}/api/host/inject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'CHAT',
        nickname: '测试观众',
        content: '怎么玩呀？',
      }),
    });
    expect(server.session.getSnapshot().autoReplies).toHaveLength(1);
    expect(server.session.getSnapshot().autoReplies?.[0].topic).toBe('HOW_TO_PLAY');

    // Verify direct CrowdSimulator periodicity (~every 6-8s)
    const repo2 = new CareerRepository(':memory:');
    repos.push(repo2);
    let simNow = 1_700_000_000_000;
    const sess2 = new GameSessionManager({
      careerRepo: repo2,
      nowFn: () => simNow,
      rng: () => 0.5,
    });
    const sim2 = new CrowdSimulator(sess2, { enabled: true, targetBotCount: 20 }, () => 0.5);
    sim2.bootstrap(simNow);
    sess2.controlRound({ action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' }, simNow);
    for (let step = 0; step < 32; step++) {
      simNow += 250; // 8 seconds
      sim2.tick(simNow);
      sess2.tick(simNow);
    }
    expect((sess2.getSnapshot().autoReplies ?? []).length).toBeGreaterThanOrEqual(1);
  });

  it('keeps stock-specific HYPE_BANTER and ambient standout replies 100% aligned with STOCK_CATALOG (#01..#12) and safely falls back on custom stock definitions', () => {
    const responder = new CommentAutoResponder();
    let now = 1_750_000_000_000;

    for (const stock of STOCK_CATALOG) {
      for (let v = 0; v < 3; v++) {
        now += 10_000;
        const banter = responder.respondToChat({
          userId: `align_banter_${stock.code}_${v}`,
          nickname: '对齐校验员',
          rawText: '今晚这局气氛好热闹哈哈',
          parsedCommand: null,
          stock,
          isBot: false,
          now,
        });
        expect(banter).not.toBeNull();
        expect(banter!.topic).toBe('HYPE_BANTER');
        expect(banter!.replyText).toContain(`【${stock.name}】`);
        expect(containsForbiddenStageText(banter!.replyText)).toBe(false);
      }

      for (const kind of [
        { kind: 'BIG_TRADE' as const, side: 'LONG' as const },
        { kind: 'BIG_TRADE' as const, side: 'SHORT' as const },
        { kind: 'MOUNTAIN_WIPE' as const, side: undefined },
      ]) {
        now += 10_000;
        const ambient = responder.respondToAmbientStandout({
          kind: kind.kind,
          side: kind.side,
          userId: `align_amb_${stock.code}_${kind.kind}_${kind.side ?? 'M'}`,
          nickname: '对齐校验员',
          stock,
          isBot: false,
          now,
        });
        expect(ambient).not.toBeNull();
        expect(ambient!.replyText).toContain(`【${stock.name}】`);
        expect(containsForbiddenStageText(ambient!.replyText)).toBe(false);
        for (const other of STOCK_CATALOG) {
          if (other.code !== stock.code) {
            expect(ambient!.replyText).not.toContain(other.name);
          }
        }
      }
    }

    // Custom StockDefinition reusing code '#01' with a different name never emits '江南皮革厂'
    now += 10_000;
    const customStock = {
      ...STOCK_CATALOG[0],
      name: '🚀 星际煎饼摊',
    };
    const customBanter = responder.respondToChat({
      userId: 'custom_stock_u1',
      nickname: '测试员',
      rawText: '大家好热闹呀',
      parsedCommand: null,
      stock: customStock,
      isBot: false,
      now,
    });
    expect(customBanter?.replyText).toContain('【🚀 星际煎饼摊】');
    expect(customBanter?.replyText).not.toContain('江南皮革厂');
  });
});
