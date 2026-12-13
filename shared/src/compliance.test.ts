import { describe, expect, it } from 'vitest';
import type { BrowserIngestHeartbeat, BrowserIngestPayload } from './bridge.js';
import { COMMAND_HELP_ITEMS } from './commands.js';
import {
  ACHIEVEMENT_BADGES,
  APP_NAME_EN,
  APP_NAME_ZH,
  COMPLIANCE_DISCLAIMER,
  ECONOMY,
  PHASE_LABELS,
  RANK_TIERS,
  TIMING,
  WEALTH_TIERS,
} from './constants.js';
import { GIFT_TIER_RULES, KNOWN_DOUYIN_GIFTS } from './gifts.js';
import {
  DEFAULT_ANONYMOUS_NAME,
  FORBIDDEN_STAGE_WORDS,
  MARKET_EVENT_TEMPLATES,
  STOCK_CATALOG,
  TECHNICAL_PATTERN_CATALOG,
  containsForbiddenStageText,
  type AutoReplyItem,
  type AutoReplyTopic,
  type BridgeStatusSummary,
  type DualLikeCannonState,
  type GameStateSnapshot,
  type HostControlAction,
  type HostRoundControlRequest,
  type HostRulesUpdateRequest,
  type HostSimulatorUpdateRequest,
  type StageEffectEvent,
  type StageEffectType,
  type TechnicalPatternOutcome,
  type TechnicalPatternState,
} from './index.js';

function assertCleanStageText(label: string, text: string): void {
  expect(
    containsForbiddenStageText(text),
    `Forbidden stage term leaked in ${label}: "${text}"`
  ).toBe(false);
}

describe('Compliance Guard — zero forbidden terms in all stage copy & catalogs', () => {
  it('detects all 6 OCR-poisoning categories and stage-only forbidden words', () => {
    const forbiddenSamples = [
      // Group 1: Real markets / brokers / financial institutions
      'A股大涨',
      '港股收盘',
      '香港板块',
      '美股开盘',
      '券商龙头',
      '开户送礼',
      '销户退场',
      '央行放水',
      '交易所问询',
      '私募基金',
      '拉萨天团',
      '东财游资',
      // Group 2: 6-digit A-share/880xxx & 5-digit HK stock codes
      '600519',
      '000001',
      '300750',
      '688981',
      '880101',
      '00700.HK',
      // Group 3: Crypto & perpetual contract fingerprints
      'BTC起飞',
      'ETH拉盘',
      'USDT入金',
      '永续合约',
      '爆仓了',
      '10倍杠杆',
      '50x',
      '100X',
      '保证金不足',
      // Group 4: Money symbols, big units, cashout, gambling
      '¥1000',
      '￥500',
      '100元',
      '50块',
      '10万',
      '百亿资金',
      '现金奖励',
      '虚拟本金',
      '发红包',
      '提现到账',
      '筹码归零',
      '赌一把',
      '梭哈冲',
      '🎰',
      // Group 5: Self-harm, violence & profanity
      '上天台',
      '跳楼大甩卖',
      '卧槽太刺激',
      '牛逼666',
      '核爆砸盘',
      '暴力拉升',
      '血战到底',
      // Group 6: Military / politics
      '多头红军',
      '八路军',
      // Stage-only forbidden terms (securities / trading / K-line / macro qualification triggers)
      '平仓离场',
      '涨停封板',
      '跌停按死',
      '地天板',
      '天地板',
      '一代股神',
      '首席庄家',
      '散户抱团',
      '狂刷礼物',
      '豪刷跑车',
      'MA5',
      'MA10',
      'VOL',
      'LiveStock Arena',
      '多空大乱斗',
      '多头强势',
      '空头反击',
      '做多做空',
      '强势拉升',
      '重锤砸盘',
      '实盘买力',
      '实时卖力',
      '大买单',
      '大卖单',
      '买卖合力',
      '买盘承接',
      '卖盘承压',
      '放量上涨',
      '缩量整理',
      '无量下跌',
      '量能放大',
      '均量线',
      '金叉共振',
      '死叉预警',
      '强支撑位',
      '高阻力位',
      '支撑有效',
      '阻力明显',
      '上沿压力位',
      '突破颈线',
      '头肩顶回落',
      '头肩形态',
      'W双底突破',
      'M双顶承压',
      '向上插针',
      '走势图解析',
      '主力推盘',
      '盘手',
      '神秘盘手',
      '盘面大拿',
      '盘口异动',
      '巅峰盘王',
      '反手翻空',
      '严格止损',
      '今日开盘',
      '尾盘收盘',
      '早盘午盘盘中',
      '实时涨跌',
      '涨跌幅榜',
      '暴涨暴跌',
      '大涨大跌',
      '领涨领跌',
      '涨幅收窄',
      '跌幅扩大',
      '火热行情',
      '20倍大单',
      '看K线图',
      '3分钟k线',
      '宏观数据',
      '突袭加息',
      '深夜降息',
      '高位灰犀牛',
      '突袭黑天鹅',
      '美联储决议',
      '川总动态',
      '流动性潮汐',
      '抄底老炮',
      '深度洗盘',
      '有效破位',
      '回踩确认',
      '假突破诱多',
      '深挖诱空',
      '当前持仓',
      '长期持股',
      '立即开仓',
      '低位补仓',
      '直接满仓',
      '果断买入',
      '一键卖出',
      '波段操作',
      '创业板指',
      '主板蓝筹',
      '热门股票',
      '±20%',
      '±10%',
    ];

    for (const sample of forbiddenSamples) {
      expect(
        containsForbiddenStageText(sample),
        `Expected forbidden sample to be caught: "${sample}"`
      ).toBe(true);
    }

    // Every single entry in exported FORBIDDEN_STAGE_WORDS must trigger containsForbiddenStageText
    for (const word of FORBIDDEN_STAGE_WORDS) {
      expect(
        containsForbiddenStageText(word),
        `FORBIDDEN_STAGE_WORDS entry was not caught: "${word}"`
      ).toBe(true);
    }
  });

  it('allows approved pure-game vocabulary (including 落袋) on stage with zero false positives', () => {
    const safeSamples = [
      '能量大乱斗',
      'Energy Clash Arena',
      '买涨',
      '买跌',
      '看涨',
      '看跌',
      '买涨队',
      '买跌队',
      '❤️ 买涨赞炮',
      '💚 买跌赞炮',
      '扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋',
      '先点关注领1000分！扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋 · 扣 积分 查分',
      '1 买涨 / 2 买跌 / 3 落袋',
      '上冲',
      '下压',
      '上冲阵营',
      '下压阵营',
      '上冲队',
      '下压队',
      '红绿激战',
      '落袋',
      '落袋锁分',
      '扣 1/11 上冲 · 2/22 下压 · 3/33 落袋 · 查/积分',
      '1 上冲 / 2 下压 / 3 落袋',
      '冲锋',
      '压制',
      '突刺',
      '⚡ 向上突刺 · 玻璃震碎！',
      '⚡ 向下突刺 · 冰屏裂变！',
      '锁定积分',
      '存分换队',
      '能量波',
      '最高能量',
      '最低谷值',
      '最高能量 · 能量爆棚',
      '护盾',
      '赞炮',
      '外卖',
      '🛵 送外卖中 · 点赞减CD',
      '🛵 外卖单 · 外卖出发 · 外卖空席',
      '积分',
      '送礼',
      '点赞',
      '娱乐互动小游戏',
      '纯虚拟积分',
      '【20倍狂潮】横扫能量赛场强势上冲！',
      '1,000 分 (+38.5%) · 108.6 点',
      '👑 榜首 @闪电小霸王（+840 分）领先第二名 @周末赖床王 150 分！王座争夺战白热化！',
      '紧贴中线 101.50 点！红绿两队正在中轴关口贴身对决，谁先发力谁拿主导权！',
      '本局能量区间 高 103.20 / 低 98.40，红绿两队正在寻找突破口！',
      '🔥 双赞炮蓄能播报：上冲队还差 120 赞，下压队还差 155 赞！猛点红心先发制人！',
      '🛵 送外卖区已有 4 位玩家黄袍加身！狂点屏幕每赞 -2s CD，火速脱袍返场！',
      '欢迎来到【🔥 疯狂烤串摊】能量大乱斗！点关注立领 1,000 虚拟积分，扣 1 上冲 / 2 下压马上参战！',
      '125.4K 分 · #01 · 5倍加速 · 深V',
      // Innocent viewer nicknames containing bare single char 涨 / 跌 must NOT false-positive
      '小涨同学',
      '不怕跌倒的小明',
    ];

    for (const sample of safeSamples) {
      assertCleanStageText('safeSample', sample);
    }
    expect(FORBIDDEN_STAGE_WORDS).not.toContain('落袋');
    expect(FORBIDDEN_STAGE_WORDS).not.toContain('买涨');
    expect(FORBIDDEN_STAGE_WORDS).not.toContain('买跌');
    expect(FORBIDDEN_STAGE_WORDS).not.toContain('看涨');
    expect(FORBIDDEN_STAGE_WORDS).not.toContain('看跌');
    expect(containsForbiddenStageText('扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋')).toBe(false);
    expect(containsForbiddenStageText('做多')).toBe(true);
    expect(containsForbiddenStageText('K线')).toBe(true);
    expect(containsForbiddenStageText('金叉')).toBe(true);
    expect(containsForbiddenStageText('A股')).toBe(true);
  });

  it('catches obfuscated Unicode, Traditional, homoglyph, and splitter variants on stage', () => {
    const obfuscatedSamples = [
      '6\u200c0\u200d0\uFEFF519',
      'Ａ股ＢＴＣ',
      '１００ｘ大礼',
      '＋ＶＸ',
      'A🔥股',
      '开·户',
      '天_台',
      '爆-仓',
      '红*军',
      '微❤️信',
      '提💰现',
      '600 519',
      '6-0-0-5-1-9',
      '138·1234·5678',
      '⑥⓪⓪⑤①⑨',
      '開戶送紅包',
      '漲停封板',
      '平倉離場',
      'А股',
      'Α股',
      'A\u0300\u0301\u0327股',
      '\u202e股A',
      'L.i.v.e.S.t.o.c.k',
      'K🔥线',
      'Ｋ線',
      '多·空',
      '支撐位',
      '頸線突破',
      '插針',
      '止損',
      '誘多',
      '± 20%',
      '±２０％',
      '±🔥10%',
      '能量 · 量·能',
    ];

    for (const sample of obfuscatedSamples) {
      expect(
        containsForbiddenStageText(sample),
        `Expected obfuscated stage term to be caught: ${JSON.stringify(sample)}`
      ).toBe(true);
    }
  });

  it('keeps APP_NAME, COMPLIANCE_DISCLAIMER, DEFAULT_ANONYMOUS_NAME, and PHASE_LABELS 100% clean', () => {
    expect(APP_NAME_ZH).toBe('能量大乱斗');
    expect(APP_NAME_EN).toBe('Energy Clash Arena');
    expect(COMPLIANCE_DISCLAIMER).toBe(
      '纯虚拟娱乐互动小游戏 · 趣味能量波与虚拟积分 · 无任何现实价值 · 仅供娱乐'
    );
    expect(DEFAULT_ANONYMOUS_NAME).toBe('神秘玩家');
    expect(PHASE_LABELS).toEqual({
      PRE_OPEN: '热身开局',
      MORNING_SESSION: '红绿激战',
      MIDDAY_EVENT: '中场狂欢',
      CLOSING_BELL: '终极冲刺',
      SETTLEMENT: '荣耀结算',
    });

    assertCleanStageText('APP_NAME_ZH', APP_NAME_ZH);
    assertCleanStageText('APP_NAME_EN', APP_NAME_EN);
    assertCleanStageText('COMPLIANCE_DISCLAIMER', COMPLIANCE_DISCLAIMER);
    assertCleanStageText('DEFAULT_ANONYMOUS_NAME', DEFAULT_ANONYMOUS_NAME);
    for (const [phase, label] of Object.entries(PHASE_LABELS)) {
      assertCleanStageText(`PHASE_LABELS.${phase}`, label);
    }
  });

  it('keeps STOCK_CATALOG (12 pure-arcade party maps #01~#12) 100% clean and calibration-stable', () => {
    expect(STOCK_CATALOG).toHaveLength(12);

    const expectedCalibration = [
      { code: '#01', emoji: '🔥', name: '🔥 疯狂烤串摊', sector: '夜市烟火', board: 'CHINEXT', limitPct: 0.2, baseVolatility: 1.45, liquidityDepth: 18_000, accentColor: '#FF4D4F' },
      { code: '#02', emoji: '🍜', name: '🍜 深夜泡面局', sector: '宵夜诱惑', board: 'MAIN', limitPct: 0.1, baseVolatility: 0.95, liquidityDepth: 24_000, accentColor: '#F59E0B' },
      { code: '#03', emoji: '🐱', name: '🐱 哈基米乐园', sector: '萌宠魔性', board: 'CHINEXT', limitPct: 0.2, baseVolatility: 1.5, liquidityDepth: 17_500, accentColor: '#EC4899' },
      { code: '#04', emoji: '🍚', name: '🍚 拼好饭大食堂', sector: '干饭神教', board: 'CHINEXT', limitPct: 0.2, baseVolatility: 1.4, liquidityDepth: 19_000, accentColor: '#38BDF8' },
      { code: '#05', emoji: '🧋', name: '🧋 冰美式能量站', sector: '续命特饮', board: 'MAIN', limitPct: 0.1, baseVolatility: 1.05, liquidityDepth: 22_000, accentColor: '#818CF8' },
      { code: '#06', emoji: '🍗', name: '🍗 疯狂星期四', sector: '爆笑文案', board: 'CHINEXT', limitPct: 0.2, baseVolatility: 1.6, liquidityDepth: 16_500, accentColor: '#A855F7' },
      { code: '#07', emoji: '🚜', name: '🚜 挖掘机大乱斗', sector: '硬核整活', board: 'MAIN', limitPct: 0.1, baseVolatility: 1.0, liquidityDepth: 23_000, accentColor: '#FB923C' },
      { code: '#08', emoji: '⚡', name: '⚡ 闪电五连鞭', sector: '功夫整活', board: 'CHINEXT', limitPct: 0.2, baseVolatility: 1.55, liquidityDepth: 17_000, accentColor: '#22C55E' },
      { code: '#09', emoji: '🦆', name: '🦆 嘎嘎鸭派对', sector: '欢乐整活', board: 'MAIN', limitPct: 0.1, baseVolatility: 1.1, liquidityDepth: 21_000, accentColor: '#06B6D4' },
      { code: '#10', emoji: '🚀', name: '🚀 摸鱼太空站', sector: '星际乐园', board: 'CHINEXT', limitPct: 0.2, baseVolatility: 1.5, liquidityDepth: 18_500, accentColor: '#0EA5E9' },
      { code: '#11', emoji: '🎡', name: '🎡 夜市套圈王', sector: '街头竞技', board: 'MAIN', limitPct: 0.1, baseVolatility: 0.9, liquidityDepth: 25_000, accentColor: '#D97706' },
      { code: '#12', emoji: '🎮', name: '🎮 排位连胜冲刺', sector: '电竞热潮', board: 'CHINEXT', limitPct: 0.2, baseVolatility: 1.35, liquidityDepth: 20_000, accentColor: '#F43F5E' },
    ] as const;

    const corporateBanRe = /(?:皮革厂|显卡|国际|集团|制药|公司|科技|重工)/;

    STOCK_CATALOG.forEach((stock, idx) => {
      const expected = expectedCalibration[idx];
      expect(stock.code).toBe(expected.code);
      expect(stock.emoji).toBe(expected.emoji);
      expect(stock.name).toBe(expected.name);
      expect(stock.sector).toBe(expected.sector);
      expect(stock.board).toBe(expected.board);
      expect(stock.limitPct).toBe(expected.limitPct);
      expect(stock.openPrice).toBe(ECONOMY.SCORE_BASE_PRICE);
      expect(stock.baseVolatility).toBe(expected.baseVolatility);
      expect(stock.liquidityDepth).toBe(expected.liquidityDepth);
      expect(stock.accentColor).toBe(expected.accentColor);
      expect(stock.name.startsWith(`${stock.emoji} `)).toBe(true);
      expect(stock.name).not.toMatch(corporateBanRe);
      expect(stock.sector).not.toMatch(corporateBanRe);
      expect(stock.tagline).not.toMatch(corporateBanRe);

      assertCleanStageText(`STOCK_CATALOG[${stock.code}].code`, stock.code);
      assertCleanStageText(`STOCK_CATALOG[${stock.code}].emoji`, stock.emoji);
      assertCleanStageText(`STOCK_CATALOG[${stock.code}].name`, stock.name);
      assertCleanStageText(`STOCK_CATALOG[${stock.code}].sector`, stock.sector);
      assertCleanStageText(`STOCK_CATALOG[${stock.code}].tagline`, stock.tagline);
    });
  });

  it('keeps MARKET_EVENT_TEMPLATES (16 pro-macro & meme events) 100% clean, concise, and preset-compatible', () => {
    expect(MARKET_EVENT_TEMPLATES).toHaveLength(16);
    const ids = new Set(MARKET_EVENT_TEMPLATES.map((ev) => ev.id));
    expect(ids.size).toBe(16);

    // Ensure all legacy Console preset & test template IDs remain intact
    for (const legacyId of [
      'trending_top_one',
      'viral_hype_wave',
      'boss_support_surge',
      'mood_warm_breeze',
      'crowd_resonance_rally',
      'sudden_roast_wave',
      'plot_twist_drop',
      'hype_cooldown_fade',
      'heavy_bear_pressure',
      'rollercoaster_washout',
      'warm_wind_rescue',
      'midgame_calm_pause',
    ]) {
      expect(ids.has(legacyId), `Missing legacy templateId: ${legacyId}`).toBe(true);
    }

    for (const ev of MARKET_EVENT_TEMPLATES) {
      assertCleanStageText(`MARKET_EVENT_TEMPLATES[${ev.id}].title`, ev.title);
      assertCleanStageText(`MARKET_EVENT_TEMPLATES[${ev.id}].headline`, ev.headline);
      expect(Array.from(ev.title).length, `Title too long for ${ev.id}`).toBeLessThanOrEqual(8);
      const strippedHeadline = ev.headline.replace(/^【[^】]{1,12}】\s*/, '').trim();
      expect(
        Array.from(strippedHeadline).length,
        `Dock headline too long for ${ev.id}: "${strippedHeadline}"`
      ).toBeLessThanOrEqual(18);
      // Anti-instaseal conservative event drift check
      expect(Math.abs(ev.driftPct)).toBeLessThanOrEqual(0.045);
    }
  });

  it('configures 15-minute active battle round timing and mobile-chunky MAX_CANDLES_VISIBLE', () => {
    expect(TIMING.PHASE_DURATIONS_SEC.PRE_OPEN).toBe(15);
    expect(TIMING.PHASE_DURATIONS_SEC.MORNING_SESSION).toBe(360);
    expect(TIMING.PHASE_DURATIONS_SEC.MIDDAY_EVENT).toBe(360);
    expect(TIMING.PHASE_DURATIONS_SEC.CLOSING_BELL).toBe(180);
    expect(TIMING.PHASE_DURATIONS_SEC.SETTLEMENT).toBe(20);

    const activeBattleSec =
      TIMING.PHASE_DURATIONS_SEC.MORNING_SESSION +
      TIMING.PHASE_DURATIONS_SEC.MIDDAY_EVENT +
      TIMING.PHASE_DURATIONS_SEC.CLOSING_BELL;
    expect(activeBattleSec).toBe(900);
    const fullLoopSec =
      TIMING.PHASE_DURATIONS_SEC.PRE_OPEN + activeBattleSec + TIMING.PHASE_DURATIONS_SEC.SETTLEMENT;
    expect(fullLoopSec).toBe(935);
    expect(TIMING.TRADER_IDLE_PRUNE_SEC).toBe(1200);
    expect(TIMING.TRADER_IDLE_PRUNE_SEC).toBeGreaterThan(fullLoopSec);
    expect(TIMING.MAX_CANDLES_VISIBLE).toBeGreaterThanOrEqual(64);
    expect(TIMING.MAX_CANDLES_VISIBLE).toBeLessThanOrEqual(72);
  });

  it('keeps GIFT_TIER_RULES (7 tiers) and KNOWN_DOUYIN_GIFTS 100% clean and calibrated', () => {
    expect(GIFT_TIER_RULES).toHaveLength(7);
    expect(GIFT_TIER_RULES.map((r) => r.orderMultiplierLabel)).toEqual([
      '2倍',
      '5倍',
      '10倍',
      '20倍',
      '50倍',
      '100倍',
      'MAX',
    ]);

    for (let i = 0; i < GIFT_TIER_RULES.length; i++) {
      const rule = GIFT_TIER_RULES[i];
      assertCleanStageText(`GIFT_TIER_RULES[${rule.tier}].label`, rule.label);
      assertCleanStageText(
        `GIFT_TIER_RULES[${rule.tier}].orderMultiplierLabel`,
        rule.orderMultiplierLabel
      );
      assertCleanStageText(
        `GIFT_TIER_RULES[${rule.tier}].bannerTemplate`,
        rule.bannerTemplate
      );

      for (const [camp, dir] of [
        ['买涨队', '买涨'],
        ['买跌队', '买跌'],
        ['上冲队', '上冲'],
        ['下压队', '下压'],
      ] as const) {
        const rendered = rule.bannerTemplate
          .replace('{user}', DEFAULT_ANONYMOUS_NAME)
          .replace('{gift}', '小心心')
          .replace('{count}', '1')
          .replace('{camp}', camp)
          .replace('{dir}', dir);
        assertCleanStageText(`GIFT_TIER_RULES[${rule.tier}].rendered(${camp})`, rendered);
      }

      // Anti-instaseal conservative pacing check
      expect(rule.flowDurationMs).toBeGreaterThanOrEqual(2_500);
      expect(rule.flowDurationMs).toBeLessThanOrEqual(20_000);
      expect(rule.maxPriceShiftPct).toBeGreaterThanOrEqual(0.001);
      expect(rule.maxPriceShiftPct).toBeLessThanOrEqual(0.042);
      expect(rule.priceDriftPct).toBe(rule.maxPriceShiftPct);
      expect(rule.senderBonusScore).toBeGreaterThanOrEqual(100);
      expect(rule.senderBonusScore).toBeLessThanOrEqual(1_500);

      if (i > 0) {
        const prev = GIFT_TIER_RULES[i - 1];
        expect(rule.minDiamonds).toBeGreaterThan(prev.minDiamonds);
        expect(rule.orderMultiplier).toBeGreaterThan(prev.orderMultiplier);
        expect(rule.flowDurationMs).toBeGreaterThan(prev.flowDurationMs);
        expect(rule.maxPriceShiftPct).toBeGreaterThan(prev.maxPriceShiftPct);
        expect(rule.senderBonusScore).toBeGreaterThan(prev.senderBonusScore);
      }
    }

    for (const gift of KNOWN_DOUYIN_GIFTS) {
      assertCleanStageText(`KNOWN_DOUYIN_GIFTS[${gift.name}]`, gift.name);
    }

    // Verify key 2026 real Douyin gift prices
    const byName = new Map(KNOWN_DOUYIN_GIFTS.map((g) => [g.name, g.diamonds]));
    expect(byName.get('粉丝团灯牌')).toBe(1);
    expect(byName.get('仙女棒')).toBe(1);
    expect(byName.get('能力药丸')).toBe(10);
    expect(byName.get('甜甜圈')).toBe(52);
    expect(byName.get('墨镜')).toBe(99);
    expect(byName.get('能量电池')).toBe(99);
    expect(byName.get('爱的爆炸')).toBe(199);
    expect(byName.get('热气球')).toBe(520);
    expect(byName.get('神秘空投')).toBe(520);
    expect(byName.get('跑车')).toBe(1200);
    expect(byName.get('保时捷')).toBe(1200);
    expect(byName.get('私人飞机')).toBe(3000);
    expect(byName.get('火箭')).toBe(6666);
    expect(byName.get('抖音一号')).toBe(10001);
    expect(byName.get('抖音飞艇')).toBe(20000);
    expect(byName.get('嘉年华')).toBe(30000);
  });

  it('keeps RANK_TIERS, WEALTH_TIERS, ACHIEVEMENT_BADGES, and COMMAND_HELP_ITEMS 100% clean', () => {
    expect(RANK_TIERS).toHaveLength(8);
    expect(RANK_TIERS[0].name).toBe('萌新玩家');
    expect(RANK_TIERS[7].name).toBe('全服战神');
    for (const tier of RANK_TIERS) {
      assertCleanStageText(`RANK_TIERS[${tier.id}].name`, tier.name);
      assertCleanStageText(`RANK_TIERS[${tier.id}].icon`, tier.icon);
    }

    expect(WEALTH_TIERS).toHaveLength(6);
    for (const wt of WEALTH_TIERS) {
      assertCleanStageText(`WEALTH_TIERS[${wt.tier}].label`, wt.label);
      assertCleanStageText(`WEALTH_TIERS[${wt.tier}].badge`, wt.badge);
    }

    for (const [key, badge] of Object.entries(ACHIEVEMENT_BADGES)) {
      assertCleanStageText(`ACHIEVEMENT_BADGES[${key}].name`, badge.name);
      assertCleanStageText(`ACHIEVEMENT_BADGES[${key}].icon`, badge.icon);
    }

    expect(COMMAND_HELP_ITEMS).toHaveLength(3);
    expect(COMMAND_HELP_ITEMS.map((c) => c.label)).toEqual([
      '1 买涨',
      '2 买跌',
      '3 落袋',
    ]);
    for (const item of COMMAND_HELP_ITEMS) {
      assertCleanStageText(`COMMAND_HELP_ITEMS[${item.cmd}].cmd`, item.cmd);
      assertCleanStageText(`COMMAND_HELP_ITEMS[${item.cmd}].label`, item.label);
      assertCleanStageText(`COMMAND_HELP_ITEMS[${item.cmd}].desc`, item.desc);
    }
  });

  it('keeps TECHNICAL_PATTERN_CATALOG (12 TA patterns) 100% clean and structurally valid', () => {
    expect(TECHNICAL_PATTERN_CATALOG).toHaveLength(12);
    for (const pattern of TECHNICAL_PATTERN_CATALOG) {
      assertCleanStageText(`TECHNICAL_PATTERN_CATALOG[${pattern.id}].name`, pattern.name);
      assertCleanStageText(
        `TECHNICAL_PATTERN_CATALOG[${pattern.id}].taSummary`,
        pattern.taSummary
      );
      assertCleanStageText(
        `TECHNICAL_PATTERN_CATALOG[${pattern.id}].breakoutHint`,
        pattern.breakoutHint
      );

      expect(pattern.waypoints.length).toBeGreaterThanOrEqual(5);
      expect(pattern.waypoints[0].progress).toBe(0);
      expect(pattern.waypoints[pattern.waypoints.length - 1].progress).toBe(1);
      expect(pattern.supportOffsetRatio).toBeLessThan(pattern.resistanceOffsetRatio);
      if (pattern.necklineOffsetRatio !== undefined) {
        expect(pattern.necklineOffsetRatio).not.toBe(pattern.supportOffsetRatio);
        expect(pattern.necklineOffsetRatio).not.toBe(pattern.resistanceOffsetRatio);
      }

      for (let i = 0; i < pattern.waypoints.length; i++) {
        const wp = pattern.waypoints[i];
        assertCleanStageText(
          `TECHNICAL_PATTERN_CATALOG[${pattern.id}].waypoints[${i}].stageLabel`,
          wp.stageLabel
        );
        // Anti-instaseal guardrail: autonomous waypoints never exceed 60% of limit band on their own
        expect(Math.abs(wp.offsetLimitRatio)).toBeLessThanOrEqual(0.6);
        if (i > 0) {
          expect(wp.progress).toBeGreaterThan(pattern.waypoints[i - 1].progress);
        }
      }
    }
  });

  it('enforces clean 3-4 digit integer score economy and 60/40 TA/flow weights', () => {
    expect(ECONOMY.INITIAL_SCORE).toBe(1_000);
    expect(ECONOMY.INITIAL_CASH).toBe(1_000);
    expect(ECONOMY.TABLE_BUY_IN_CAP).toBe(1_000);
    expect(ECONOMY.FANSCLUB_TABLE_CAP).toBe(1_200);
    expect(ECONOMY.COOLDOWN_MS).toBe(45_000);
    expect(ECONOMY.LIKE_REDUCE_COOLDOWN_MS).toBe(2_000);
    expect(ECONOMY.LIKE_CANNON_TARGET).toBe(240);
    expect(ECONOMY.LIKE_CANNON_COOLDOWN_MS).toBe(20_000);
    expect(ECONOMY.LIKE_PER_USER_WINDOW_CAP).toBe(30);
    expect(ECONOMY.HYPE_METER_TARGET).toBe(240);
    expect(ECONOMY.AUTONOMOUS_TREND_WEIGHT).toBe(0.6);
    expect(ECONOMY.CROWD_FLOW_WEIGHT).toBe(0.4);
    expect(ECONOMY.AUTONOMOUS_TREND_WEIGHT + ECONOMY.CROWD_FLOW_WEIGHT).toBeCloseTo(1.0);
  });

  it('supports backwards-compatible launch-night shared protocol and state contracts', () => {
    const action: HostControlAction = 'GO_LIVE_CLEAN';
    const roundReq: HostRoundControlRequest = {
      action,
      includeHostTestUsers: true,
    };
    const simPatch: HostSimulatorUpdateRequest = {
      enabled: false,
      clearBots: true,
      includeHostTestUsers: true,
    };
    const cannon: DualLikeCannonState = {
      bullLikes: 239,
      bearLikes: 40,
      targetLikes: 360,
      bullTriggerCount: 1,
      bearTriggerCount: 0,
      bullCoolingDown: true,
      bearCoolingDown: false,
      bullCooldownMs: 14_500,
      bearCooldownMs: 0,
    };
    cannon.targetLikes = 480;

    const bridgeStatus: BridgeStatusSummary = {
      state: 'CONNECTED',
      adapter: 'browser-ingest',
      connectedBridges: 1,
      eventsReceived: 12,
      eventsPerSec: 1.5,
      lastHeartbeatAt: 1_700_000_000_000,
      domObservers: 2,
      hookMode: 'hybrid',
      verifiedLiveFrame: true,
    };
    const heartbeat: BrowserIngestHeartbeat = {
      message_type: 'heartbeat',
      room_id: '123456',
      dom_observers: 2,
      hook_mode: 'hybrid',
    };
    const ingestPayload: BrowserIngestPayload = heartbeat;
    const roundStartedAtField: GameStateSnapshot['roundStartedAt'] = 1_700_000_000_000;

    expect(roundReq.action).toBe('GO_LIVE_CLEAN');
    expect(simPatch.clearBots).toBe(true);
    expect(simPatch.includeHostTestUsers).toBe(true);
    expect(cannon.targetLikes).toBe(480);
    expect(cannon.bullCoolingDown).toBe(true);
    expect(cannon.bullCooldownMs).toBe(14_500);
    expect(bridgeStatus.verifiedLiveFrame).toBe(true);
    expect(bridgeStatus.domObservers).toBe(2);
    expect(bridgeStatus.hookMode).toBe('hybrid');
    expect(ingestPayload.message_type).toBe('heartbeat');
    expect(roundStartedAtField).toBe(1_700_000_000_000);
  });

  it('supports smart viewer comment auto-reply shared types and protocol contracts', () => {
    const allTopics: readonly AutoReplyTopic[] = [
      'HOW_TO_PLAY',
      'ROAST_BOSS',
      'BULL_CALL',
      'BEAR_CALL',
      'MOUNTAIN_SOS',
      'SCORE_CHECK',
      'GIFT_THANKS',
      'HYPE_BANTER',
    ];
    expect(allTopics).toHaveLength(8);

    const replyItem: AutoReplyItem = {
      id: 'reply-1',
      userId: 'u_1001',
      nickname: '摸鱼小天才',
      avatarUrl: 'https://example.invalid/avatar.png',
      topic: 'ROAST_BOSS',
      topicLabel: '调侃整活',
      replyText: '看好加辣冲顶就扣 1 上冲，喊火太大降温就扣 2 下压，落袋扣 3！',
      timestamp: 1_700_000_001_000,
      accent: 'gold',
    };

    assertCleanStageText('AutoReplyItem.topicLabel', replyItem.topicLabel);
    assertCleanStageText('AutoReplyItem.replyText', replyItem.replyText);

    const effectType: StageEffectType = 'AUTO_REPLY';
    const effectEvent: StageEffectEvent = {
      id: 'fx-reply-1',
      type: effectType,
      timestamp: replyItem.timestamp,
      userId: replyItem.userId,
      nickname: replyItem.nickname,
      title: replyItem.topicLabel,
      subtitle: replyItem.replyText,
      autoReply: replyItem,
    };

    const snapshotReplies: GameStateSnapshot['autoReplies'] = [replyItem];
    const snapshotEnabled: GameStateSnapshot['autoReplyEnabled'] = true;
    const rulesReq: HostRulesUpdateRequest = {
      requireFollowToTrade: true,
      cooldownSeconds: 45,
      autoReplyEnabled: true,
    };

    expect(effectEvent.type).toBe('AUTO_REPLY');
    expect(effectEvent.autoReply?.topic).toBe('ROAST_BOSS');
    expect(snapshotReplies).toHaveLength(1);
    expect(snapshotEnabled).toBe(true);
    expect(rulesReq.autoReplyEnabled).toBe(true);
  });

  it('supports backwards-compatible TechnicalPatternOutcome lifecycle fields', () => {
    const outcomes: readonly TechnicalPatternOutcome[] = ['PENDING', 'SUCCESS', 'FAILED'];
    expect(outcomes).toEqual(['PENDING', 'SUCCESS', 'FAILED']);

    const legacyPattern: TechnicalPatternState = {
      id: 'W_BOTTOM',
      name: '双谷弹射冲锋',
      category: 'BULLISH',
      stageLabel: '左谷站稳防线',
      taComment: '两次探谷站稳防线，上冲阵营蓄力冲向中线关口！',
      supportPrice: 93.2,
      resistancePrice: 107.2,
      necklinePrice: 100.4,
      trendDirection: 'UPTREND',
      progress: 0.25,
      signalJustTriggered: false,
    };

    const resolvedPattern: TechnicalPatternState = {
      ...legacyPattern,
      progress: 0.85,
      signalJustTriggered: true,
      outcome: 'SUCCESS',
      outcomeReason: '强势冲破中线并站稳确认',
      outcomePrice: 102.8,
      outcomeCandleIndex: 14,
    };

    expect(legacyPattern.outcome).toBeUndefined();
    expect(resolvedPattern.outcome).toBe('SUCCESS');
    expect(resolvedPattern.outcomePrice).toBe(102.8);
    expect(resolvedPattern.outcomeCandleIndex).toBe(14);
    assertCleanStageText('TechnicalPatternState.outcomeReason', resolvedPattern.outcomeReason!);
  });
});
