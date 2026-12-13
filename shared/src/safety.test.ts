import { describe, expect, it } from 'vitest';
import { lookupKnownGift, resolveGiftEffectRule } from './gifts.js';
import {
  DEFAULT_ANONYMOUS_NAME,
  canonicalizeForSafety,
  containsForbiddenStageText,
  isBlockedSpam,
  isHardBlockedSpam,
  sanitizeChatText,
  sanitizeDisplayName,
} from './safety.js';

/**
 * Comprehensive 96-payload adversarial OCR / Unicode evasion suite covering every vector
 * audited in Cycle 3: zero-width/BOM/bidi/variation selectors, NFKC full-width & Math Bold,
 * circled/keycap digits, emoji/punct/space splitters, 30+ Traditional Chinese variants,
 * RTL override visual spoofing, Zalgo combining marks, Cyrillic/Greek homoglyphs,
 * stage-only leaks, HTML/XSS, and multi-layer combo attacks.
 */
const ADVERSARIAL_OCR_BLOCKED_PAYLOADS: readonly string[] = [
  // 1. Zero-width, BOM, soft hyphen, CGJ, variation selectors, bidi isolates & Unicode tags (14)
  '6\u200c0\u200d0\uFEFF519',
  'A\u200b股',
  '开\u2060户',
  '爆\u00AD仓',
  '提\u034F现',
  '红\uFE0F军',
  'B\u2066T\u2069C',
  '赌\u061C博',
  '港\u180E股',
  '微\uFEFF信',
  '券\u200E商',
  '证\u200F券',
  '天\u2028台',
  'A\u{E0001}股',

  // 2. NFKC full-width & Math Alphanumeric Bold / Italic / Double-struck (12)
  'Ａ股ＢＴＣ',
  '１００ｘ大礼',
  '６００５１９',
  '＋ＶＸ',
  '＋ＶＸ：ａｂｃ１２３',
  '𝐀股',
  '𝐁𝐓𝐂',
  '𝐄𝐓𝐇',
  '𝟔𝟎𝟎𝟓𝟏𝟗',
  '𝟏𝟎𝟎𝐱',
  '𝑨股',
  'ｈｔｔｐｓ：／／ｅｖｉｌ．ｃｏｍ',

  // 3. Enclosed / circled digits, dingbats, keycaps & enclosed letters (9)
  '⑥⓪⓪⑤①⑨',
  '❻⓿⓿❺❶❾',
  '➅⓪⓪➄➀➈',
  '➏⓿⓿➎➊➒',
  '6️⃣0️⃣0️⃣5️⃣1️⃣9️⃣',
  '①③⑧①②③④⑤⑥⑦⑧',
  '🅰股',
  '🅱🆃🅲',
  '⑤⓪x',

  // 4. Emoji / punctuation / space splitters (20)
  'A🔥股',
  '港.股',
  '开·户',
  '天_台',
  '爆-仓',
  '红*军',
  '微❤️信',
  '提💰现',
  'B.T.C',
  'E-T-H',
  'U_S_D_T',
  '100·x',
  '50🔥x',
  '加v:138-1234-5678',
  '138·1234·5678',
  '600 519',
  '6-0-0-5-1-9',
  '6🔥0🔥0🔥5🔥1🔥9',
  '600 · 519',
  '00700·HK',

  // 5. Traditional Chinese variants across all audited blacklist groups (26)
  '開戶',
  '銷戶',
  '紅軍',
  '槓桿',
  '莊家',
  '籌碼',
  '十萬',
  '百億',
  '發紅包',
  '提現',
  '證券',
  '爆倉',
  '港股開盤',
  '美股開盤',
  '買大小',
  '貸款',
  '網貸',
  '賺錢',
  '虧錢',
  '發財',
  '天臺',
  '跳樓',
  '輕生',
  '自殺',
  '臥槽',
  '比特幣永續合約',

  // 6. RTL override (`\u202E`) inline & visual reversal (5)
  'A\u202e股',
  '\u202e股A',
  '\u202e户开',
  '\u202e915006',
  '看\u202eCTB\u202c起飞',

  // 7. Zalgo combining marks & precomposed Latin accents (5)
  'A\u0300\u0301\u0302\u0327股',
  'B\u0308T\u0303C\u0302',
  '开\u0300\u0301\u036f户',
  'Á股',
  'ÉTH',

  // 8. Cyrillic & Greek Latin confusables (8)
  'А股',
  'Α股',
  'ВТС',
  'ЕTН',
  'ОKХ',
  '100х',
  '50χ',
  '＋νχ',

  // 9. Multi-layer combo & HTML-split attacks (7)
  'Ａ🔥\u200b股',
  '開\u0301·\u200d戶',
  '⑥\u200b⓪-⓪·⑤_①🔥⑨',
  'А\u0308🔥股',
  '微\u200b❤️\uFEFF信',
  'A<b></b>股',
  '开<span></span>户',
];

const ADVERSARIAL_STAGE_ONLY_PAYLOADS: readonly string[] = [
  '平仓大侠',
  '平倉俠',
  '涨停封板王',
  '漲停闆',
  '跌停板',
  '散戶遊資',
  '韭菜收割',
  '大股東減持',
  '問詢函',
  '業績預增',
  'LiveStock',
  'ＬｉｖｅＳｔｏｃｋ',
  'L.i.v.e.S.t.o.c.k',
  'MA5战神',
  'M.A.1.0',
  'V.O.L',
  // Expanded securities / K-line / trading qualification triggers & obfuscated variants
  '多空王者',
  '多·头',
  '空🔥头',
  '拉·升',
  '砸_盘',
  '神秘盘手',
  '盤面大拿',
  '看K线图',
  'K🔥线',
  'Ｋ線',
  '金叉死叉',
  '支撐位',
  '阻力位',
  '压力位',
  '頸線突破',
  '头肩顶',
  '双底双顶',
  '向上插針',
  '严格止損',
  '誘多洗盤',
  '暴漲暴跌',
  '美聯儲加息',
  '高位灰犀牛',
  '突襲黑天鵝',
  '±20%',
  '±10%',
  '±２０％',
  '頭肩形態',
  '縮量整理',
  '走勢圖分析',
  '川總喊話',
  '±🔥10%',
];

describe('safety sanitizer (V2 6-group OCR-poisoning + zero-finance stage defense)', () => {
  it('uses 神秘玩家 as the default anonymous fallback display name', () => {
    expect(DEFAULT_ANONYMOUS_NAME).toBe('神秘玩家');
    expect(sanitizeDisplayName('')).toBe('神秘玩家');
    expect(sanitizeDisplayName(undefined)).toBe('神秘玩家');
    expect(sanitizeDisplayName(null)).toBe('神秘玩家');
    expect(containsForbiddenStageText(DEFAULT_ANONYMOUS_NAME)).toBe(false);
  });

  it('strips phone numbers, urls, WeChat solicitation, and finance terms from names and chat', () => {
    expect(sanitizeDisplayName('加V:abc123456')).toBe('***');
    expect(sanitizeDisplayName('  深夜吃瓜玩家12345678  ')).toBe('深夜吃瓜玩家12345…');
    expect(sanitizeDisplayName('深夜吃瓜盘手')).toBe('深夜吃瓜***');
    expect(sanitizeChatText('加微信wx_8888带单稳赚')).toContain('[已过滤]');
    expect(sanitizeChatText('看K线多空拉升±20%')).not.toMatch(/K线|多空|拉升|±20%/i);
    expect(containsForbiddenStageText(sanitizeChatText('看K线多空拉升±20%'))).toBe(false);
    expect(isBlockedSpam('老师带队稳赚不赔')).toBe(true);
    expect(isBlockedSpam('1 上冲冲顶')).toBe(false);
    expect(isBlockedSpam('扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋')).toBe(false);
    expect(containsForbiddenStageText('扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋')).toBe(false);
    expect(
      containsForbiddenStageText('先点关注领1000分！扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋 · 扣 积分 查分')
    ).toBe(false);
    expect(containsForbiddenStageText('买涨')).toBe(false);
    expect(containsForbiddenStageText('买跌')).toBe(false);
    expect(containsForbiddenStageText('看涨')).toBe(false);
    expect(containsForbiddenStageText('看跌')).toBe(false);
    expect(containsForbiddenStageText('做多')).toBe(true);
    expect(containsForbiddenStageText('K线')).toBe(true);
    expect(containsForbiddenStageText('金叉')).toBe(true);
    expect(containsForbiddenStageText('A股')).toBe(true);
    expect(containsForbiddenStageText('3/33 落袋')).toBe(false);
    expect(containsForbiddenStageText('落袋锁分')).toBe(false);
  });

  it('blocks all 6 OCR-poisoning groups in nicknames and chat text', () => {
    // Group 1: real markets & financial institutions
    expect(sanitizeDisplayName('A股开户王')).toBe('******王');
    expect(sanitizeDisplayName('香港券商')).toBe('******');
    expect(isBlockedSpam('明天美股和港股怎么走')).toBe(true);
    expect(isBlockedSpam('央行放水了')).toBe(true);

    // Group 2: 6-digit stock codes & 5-digit HK codes
    expect(sanitizeDisplayName('看600519吧')).toBe('看***吧');
    expect(sanitizeDisplayName('代码880101')).toBe('代码***');
    expect(isBlockedSpam('关注00700.HK')).toBe(true);

    // Group 3: crypto & perpetual contract fingerprints
    expect(isBlockedSpam('BTC 50x 永续合约爆仓')).toBe(true);
    expect(sanitizeChatText('ETH 100x 杠杆')).toContain('[已过滤]');

    // Group 4: money symbols, big units & gambling
    expect(isBlockedSpam('领¥10万现金红包提现')).toBe(true);
    expect(sanitizeDisplayName('给我100元')).toBe('给我100***');
    expect(sanitizeDisplayName('赚十万块')).toBe('赚十******');
    expect(isBlockedSpam('筹码赌一把')).toBe(true);

    // Group 5: self-harm, violence & profanity
    expect(isBlockedSpam('亏光去天台跳楼')).toBe(true);
    expect(isBlockedSpam('卧槽核爆了')).toBe(true);

    // Group 6: military / politics
    expect(isBlockedSpam('多头红军冲锋')).toBe(true);
    expect(sanitizeDisplayName('红军战神')).toBe('***战神');
  });

  it('distinguishes hard-blocked external spam from silent legacy commands', () => {
    expect(isHardBlockedSpam('A股开户')).toBe(true);
    expect(isHardBlockedSpam('BTC永续合约')).toBe(true);
    expect(isHardBlockedSpam('加微信vx12345')).toBe(true);
    expect(isHardBlockedSpam('多头红军')).toBe(true);
    expect(isHardBlockedSpam('Ａ股開戶')).toBe(true);
    expect(isHardBlockedSpam('A🔥股')).toBe(true);
    expect(isHardBlockedSpam('B.T.C')).toBe(true);
    expect(isHardBlockedSpam('微❤️信')).toBe(true);
    expect(isHardBlockedSpam('＋ＶＸ')).toBe(true);
    expect(isHardBlockedSpam('600 519')).toBe(true);
    expect(isHardBlockedSpam('⑥⓪⓪⑤①⑨')).toBe(true);
    expect(isHardBlockedSpam('138·1234·5678')).toBe(true);
    expect(isHardBlockedSpam('紅軍')).toBe(true);
    expect(isHardBlockedSpam('提💰现')).toBe(true);
    expect(isHardBlockedSpam('梭哈')).toBe(false);
    expect(isHardBlockedSpam('下天台')).toBe(false);
    expect(isHardBlockedSpam('平仓')).toBe(false);
    expect(isHardBlockedSpam('10x多')).toBe(false);
  });

  it('canonicalizes invisible chars, NFKC, circled digits, homoglyphs, and Traditional Chinese cleanly', () => {
    expect(canonicalizeForSafety('6\u200c0\u200d0\uFEFF519')).toBe('600519');
    expect(canonicalizeForSafety('Ａ股ＢＴＣ１００ｘ６００５１９＋ＶＸ')).toBe(
      'A股BTC100x600519+VX'
    );
    expect(canonicalizeForSafety('𝐀𝐁𝐂𝟏𝟐𝟑')).toBe('ABC123');
    expect(canonicalizeForSafety('⓪①②③④⑤⑥⑦⑧⑨')).toBe('0123456789');
    expect(canonicalizeForSafety('⓿❶❷❸❹❺❻❼❽❾')).toBe('0123456789');
    expect(canonicalizeForSafety('➀➁➂➃➄➅➆➇➈')).toBe('123456789');
    expect(canonicalizeForSafety('➊➋➌➍➎➏➐➑➒')).toBe('123456789');
    expect(canonicalizeForSafety('6️⃣0️⃣0️⃣5️⃣1️⃣9️⃣')).toBe('600519');
    expect(canonicalizeForSafety('АВСЕНКМОРТХ')).toBe('ABCEHKMOPTX');
    expect(canonicalizeForSafety('ΑΒΕΗΚΜΟΡΤΧ')).toBe('ABEHKMOPTX');
    expect(canonicalizeForSafety('A\u0300\u0301\u0327股')).toBe('A股');
    expect(
      canonicalizeForSafety(
        '開戶/銷戶/紅軍/槓桿/莊家/籌碼/萬/億/發紅包/提現/證券/漲停/跌停/爆倉/港股/美股/開盤/買賣/貸款/賺錢/虧錢/發財/暴富/天臺'
      )
    ).toBe(
      '开户/销户/红军/杠杆/庄家/筹码/万/亿/发红包/提现/证券/涨停/跌停/爆仓/港股/美股/开盘/买卖/贷款/赚钱/亏钱/发财/暴富/天台'
    );
  });

  it('catches 100% of 106+ adversarial OCR/Unicode evasion payloads with zero stage leaks', () => {
    expect(ADVERSARIAL_OCR_BLOCKED_PAYLOADS.length).toBeGreaterThanOrEqual(90);

    for (const payload of ADVERSARIAL_OCR_BLOCKED_PAYLOADS) {
      expect(isBlockedSpam(payload), `isBlockedSpam missed: ${JSON.stringify(payload)}`).toBe(true);
      expect(
        containsForbiddenStageText(payload),
        `containsForbiddenStageText missed: ${JSON.stringify(payload)}`
      ).toBe(true);

      const safeName = sanitizeDisplayName(payload);
      expect(
        containsForbiddenStageText(safeName),
        `sanitizeDisplayName leaked for ${JSON.stringify(payload)} => ${JSON.stringify(safeName)}`
      ).toBe(false);
      expect(safeName).not.toMatch(/[<>]/);

      const safeChat = sanitizeChatText(payload);
      expect(
        containsForbiddenStageText(safeChat),
        `sanitizeChatText leaked for ${JSON.stringify(payload)} => ${JSON.stringify(safeChat)}`
      ).toBe(false);
      expect(safeChat).not.toMatch(/[<>]/);
    }

    // Stage-only forbidden terms (including Traditional & obfuscated forms) must NEVER leak
    for (const payload of ADVERSARIAL_STAGE_ONLY_PAYLOADS) {
      expect(
        containsForbiddenStageText(payload),
        `Stage-only missed: ${JSON.stringify(payload)}`
      ).toBe(true);

      const safeName = sanitizeDisplayName(payload);
      expect(
        containsForbiddenStageText(safeName),
        `sanitizeDisplayName leaked stage-only ${JSON.stringify(payload)} => ${JSON.stringify(safeName)}`
      ).toBe(false);

      const safeChat = sanitizeChatText(payload);
      expect(
        containsForbiddenStageText(safeChat),
        `sanitizeChatText leaked stage-only ${JSON.stringify(payload)} => ${JSON.stringify(safeChat)}`
      ).toBe(false);
    }
  });

  it('strips HTML/XSS payloads and defensively coerces non-strings without throwing', () => {
    expect(sanitizeDisplayName('<script>alert(1)</script>')).toBe(DEFAULT_ANONYMOUS_NAME);
    expect(sanitizeDisplayName('<img src=x onerror=alert(1)>')).toBe(DEFAULT_ANONYMOUS_NAME);
    expect(sanitizeDisplayName('<svg/onload=alert(1)>')).toBe(DEFAULT_ANONYMOUS_NAME);
    expect(sanitizeDisplayName('正常<b>玩家</b>')).toBe('正常玩家');
    expect(sanitizeDisplayName('<<玩家>>')).toBe('玩家');
    expect(sanitizeChatText('<script>alert(1)</script>')).toBe('');
    expect(sanitizeChatText('<img src=x onerror=1>你好')).toBe('你好');
    expect(isBlockedSpam('javascript:alert(1)')).toBe(true);
    expect(isHardBlockedSpam('javascript:alert(1)')).toBe(true);

    const nonStrings: unknown[] = [null, undefined, 0, 12345, true, false, {}, [], Symbol('x')];
    for (const bad of nonStrings) {
      expect(canonicalizeForSafety(bad)).toBe('');
      expect(isBlockedSpam(bad as string)).toBe(false);
      expect(isHardBlockedSpam(bad as string)).toBe(false);
      expect(containsForbiddenStageText(bad as string)).toBe(false);
      expect(sanitizeDisplayName(bad as string)).toBe(DEFAULT_ANONYMOUS_NAME);
      expect(sanitizeChatText(bad as string)).toBe('');
    }
  });

  it('keeps benign numbers, multipliers, emojis, and pure-game phrases 100% false-positive free', () => {
    const benignSamples = [
      '1,000 分',
      '600,519 分',
      '1,000 分 (+38.5%) · 108.6 点',
      '#01',
      '#01 🔥 疯狂烤串摊',
      '100.0 点',
      '125.4K 分',
      '5倍加速',
      '100倍王牌',
      'MAX终极',
      '深V',
      '深V逆袭冲刺',
      '00:01:23',
      '10:30 · 0750',
      '1080×1920',
      '103.20 — 98.40',
      '小心心×10',
      'Get High',
      'Energy Clash Arena',
      '能量大乱斗',
      '上冲阵营 vs 下压阵营',
      '买涨队 vs 买跌队',
      '扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋',
      '先点关注领1000分！扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋 · 扣 积分 查分',
      '❤️ 买涨赞炮 · 💚 买跌赞炮',
      '买涨 / 买跌 / 看涨 / 看跌',
      '買漲 / 買跌 / 看漲 / 看跌',
      '扣 1/11 上冲 · 2/22 下压 · 3/33 落袋',
      '落袋锁分',
      '最高能量 · 能量爆棚',
      '最高能量！能量冲至 108.5',
      '外卖单 · 外卖出发 · 外卖空席',
      '開心的玩家',
      '正常玩家😀',
      '小涨同学',
      '不怕跌倒',
    ];

    for (const sample of benignSamples) {
      expect(isBlockedSpam(sample), `False positive in isBlockedSpam: "${sample}"`).toBe(false);
      expect(
        containsForbiddenStageText(sample),
        `False positive in containsForbiddenStageText: "${sample}"`
      ).toBe(false);
    }

    // Explicit regression guard: adjacent 能量！能量 is safe, while real 量能 / 放量量能 is blocked
    expect(containsForbiddenStageText('最高能量！能量冲至 108.5')).toBe(false);
    expect(containsForbiddenStageText('放量量能')).toBe(true);
    expect(containsForbiddenStageText('能量 · 量·能')).toBe(true);

    // Every heavy securities / K-line / technical-indicator / macro trigger remains strictly blocked
    const heavyForbiddenTerms = [
      'A股', '股市', '股票', '证券', '期货', '基金', '开户', '实盘',
      '做多', '做空', '多头', '空头', '多空', 'K线', 'k线', '涨停', '跌停',
      '爆仓', '止损', '金叉', '死叉', '颈线', '阻力', '支撑', '头肩', '双底', '双顶',
      '放量', '缩量', '无量', '量能', '大单', '盘手', '盘面', '推盘', '反手',
      '清仓', '满仓', '平仓', '开仓', '建仓', '持股', '走势图',
      '美联储', '川普', '川总', '加息', '降息', '黑天鹅', '灰犀牛',
      '±20%', '±10%', '暴涨', '暴跌', '拉升', '砸盘', '买力', '卖力', '买入', '卖出',
    ];
    for (const term of heavyForbiddenTerms) {
      expect(containsForbiddenStageText(term), `Heavy trigger not blocked: "${term}"`).toBe(true);
    }
  });

  it('processes 50,000-char DoS bombs in < 5ms while catching padded payloads', () => {
    // Warm up JIT once before asserting strict latency budget
    isBlockedSpam('warmup');
    containsForbiddenStageText('warmup');

    const bombs: readonly [string, boolean][] = [
      ['a'.repeat(50_000), false],
      ['6'.repeat(50_000), false],
      ['1-'.repeat(25_000), false],
      ['安全文本'.repeat(12_500), false],
      ['加V:'.repeat(16_667), true],
      ['\u200b'.repeat(50_000) + 'A股', true],
      ['a'.repeat(50_000) + '600519', true],
    ];

    for (const [bomb, expectedBlocked] of bombs) {
      const start = performance.now();
      const blocked = isBlockedSpam(bomb);
      const forbidden = containsForbiddenStageText(bomb);
      const safeName = sanitizeDisplayName(bomb);
      const safeChat = sanitizeChatText(bomb);
      const elapsedMs = performance.now() - start;

      expect(blocked).toBe(expectedBlocked);
      expect(forbidden).toBe(expectedBlocked);
      expect(containsForbiddenStageText(safeName)).toBe(false);
      expect(containsForbiddenStageText(safeChat)).toBe(false);
      expect(elapsedMs).toBeLessThan(5);
    }
  });
});

describe('resolveGiftEffectRule (V2 7-tier 2026 Douyin diamond table)', () => {
  it('maps verified 2026 Douyin gifts and diamond thresholds to all 7 tiers', () => {
    expect(resolveGiftEffectRule('小心心', 1)).toMatchObject({
      tier: 'MICRO',
      orderMultiplierLabel: '2倍',
      orderMultiplier: 2,
    });
    expect(resolveGiftEffectRule('粉丝团灯牌', 1).tier).toBe('MICRO');
    expect(resolveGiftEffectRule('仙女棒', 1).tier).toBe('MICRO');

    expect(resolveGiftEffectRule('棒棒糖', 9)).toMatchObject({
      tier: 'SMALL',
      orderMultiplierLabel: '5倍',
      grantsShield: true,
    });
    expect(resolveGiftEffectRule('能力药丸', 10).tier).toBe('SMALL');

    expect(resolveGiftEffectRule('甜甜圈', 52)).toMatchObject({
      tier: 'MEDIUM',
      orderMultiplierLabel: '10倍',
    });
    expect(resolveGiftEffectRule('墨镜', 99).tier).toBe('MEDIUM');
    expect(resolveGiftEffectRule('能量电池', 99).tier).toBe('MEDIUM');

    expect(resolveGiftEffectRule('爱的爆炸', 199)).toMatchObject({
      tier: 'LARGE',
      orderMultiplierLabel: '20倍',
      grantsCrown: true,
    });

    expect(resolveGiftEffectRule('热气球', 520)).toMatchObject({
      tier: 'WHALE',
      orderMultiplierLabel: '50倍',
      reviveCampMountain: true,
      reviveAllMountain: false,
    });
    expect(resolveGiftEffectRule('神秘空投', 520).tier).toBe('WHALE');
    expect(resolveGiftEffectRule('跑车', 1200).tier).toBe('WHALE');

    expect(resolveGiftEffectRule('私人飞机', 3000)).toMatchObject({
      tier: 'EPIC',
      orderMultiplierLabel: '100倍',
      reviveAllMountain: true,
    });
    expect(resolveGiftEffectRule('火箭', 6666).tier).toBe('EPIC');

    expect(resolveGiftEffectRule('抖音一号', 10001)).toMatchObject({
      tier: 'LEGENDARY',
      orderMultiplierLabel: 'MAX',
      reviveAllMountain: true,
    });
    expect(resolveGiftEffectRule('抖音飞艇', 20000).tier).toBe('LEGENDARY');
    expect(resolveGiftEffectRule('嘉年华', 30000).tier).toBe('LEGENDARY');
  });

  it('multiplies verified unit diamonds by count when totalDiamonds is missing or zero', () => {
    expect(lookupKnownGift('热气球')?.diamonds).toBe(520);
    expect(lookupKnownGift('告白气球')?.diamonds).toBe(99);
    expect(resolveGiftEffectRule('玫瑰', 0, 52).tier).toBe('MEDIUM');
    expect(resolveGiftEffectRule('小心心', undefined, 10).tier).toBe('SMALL');
    expect(resolveGiftEffectRule('保时捷', 0, 1).tier).toBe('WHALE');
    expect(resolveGiftEffectRule('保时捷', 0, 3).tier).toBe('EPIC');
    expect(resolveGiftEffectRule('私人飞机', 0, 4).tier).toBe('LEGENDARY');
    expect(resolveGiftEffectRule('玫瑰', 0, 0).tier).toBe('MICRO');
  });
});
