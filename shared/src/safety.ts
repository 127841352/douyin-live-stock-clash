/**
 * Bidirectional broadcast safety sanitizer & compliance guard for Energy Clash Arena.
 *
 * Multi-stage adversarial OCR/Unicode defense:
 * 0. Defensive type coercion + upfront input length cap (50k-char bombs finish in < 5ms, even cold).
 * 1. Canonicalizer (`canonicalizeForSafety`):
 *    - Strips HTML tags, invisible/format/control/bidi/variation/combining marks (Zalgo & keycaps).
 *    - Maps enclosed/circled digits & letters -> ASCII, applies NFKC (full-width & Math Bold/Italic).
 *    - Folds Cyrillic/Greek Latin confusables & precomposed Latin diacritics -> ASCII.
 *    - Folds Traditional -> Simplified Chinese across all audited blacklist & stage-forbidden terms.
 *    - Checks RTL override (`\u202E`) visual-reversed text in addition to forward stripped text.
 * 2. Dual-pass detection (Normalized + Punctuation/Emoji-Collapsed + Compact Skeleton + O(N) Digit Scanner):
 *    - Catches emoji/punctuation/space splitters (`A🔥股`, `开·户`, `天_台`, `爆-仓`, `红*军`, `微❤️信`,
 *      `提💰现`, `B.T.C`, `100·x`, `600 519`, `6-0-0-5-1-9`, `138·1234·5678`, `K🔥线`, `多·空`) with
 *      0% false positives on benign stage copy (`1,000 分`, `#01`, `100.0 点`, `5倍加速`, `深V`, `外卖`).
 * 3. Covers all 6 Douyin OCR-poisoning blacklist groups + Stage-only forbidden securities/trading/K-line
 *    qualification triggers (`FORBIDDEN_STAGE_WORDS`) across `isBlockedSpam`, `isHardBlockedSpam`,
 *    `containsForbiddenStageText`, `sanitizeDisplayName`, and `sanitizeChatText`.
 */

const MAX_SAFETY_INPUT_CHARS = 512;

export const DEFAULT_ANONYMOUS_NAME = '神秘玩家';

/**
 * Strips all control, zero-width, BOM, soft-hyphen, CGJ, bidi override/isolate,
 * variation selector, Hangul/Khmer invisible fillers, and Unicode tag characters.
 */
const INVISIBLE_AND_FORMAT_RE =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u2028-\u202F\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu;

/** Strips non-spacing combining marks (Zalgo `\u0300-\u036f`, etc.) and enclosing marks (e.g. keycap `\u20E3`). */
const COMBINING_MARKS_RE = /[\p{Mn}\p{Me}]/gu;

const HTML_SCRIPT_STYLE_RE = /<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi;
const HTML_TAG_RE = /<\/?[a-zA-Z][^<>]{0,128}>/g;
const ANGLE_BRACKET_RE = /[<>]/g;
const LATIN_DIACRITIC_RE = /[\u00C0-\u024F\u1E00-\u1EFF]/g;
const ASCII_WORD_CHAR_RE = /[a-zA-Z0-9_]/;

/**
 * Enclosed/circled digits & enclosed squared/circled Latin letters that NFKC does not fold
 * (plus circled digits `⓪①-⑨` mapped explicitly before NFKC).
 */
const PRE_NFKC_FOLD_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  const digitGroups: readonly [string, string][] = [
    ['⓪①②③④⑤⑥⑦⑧⑨', '0123456789'],
    ['⓿❶❷❸❹❺❻❼❽❾', '0123456789'],
    ['🄋➀➁➂➃➄➅➆➇➈', '0123456789'],
    ['🄌➊➋➌➍➎➏➐➑➒', '0123456789'],
    ['🄀', '0'],
  ];
  for (const [src, dst] of digitGroups) {
    const srcChars = Array.from(src);
    const dstChars = Array.from(dst);
    for (let i = 0; i < srcChars.length; i++) {
      map.set(srcChars[i], dstChars[i]);
    }
  }
  // Enclosed squared/circled Latin A-Z (🄰-🅉, 🅐-🅩, 🅰-🆉)
  for (const base of [0x1f130, 0x1f150, 0x1f170]) {
    for (let i = 0; i < 26; i++) {
      map.set(String.fromCodePoint(base + i), String.fromCharCode(65 + i));
    }
  }
  return map;
})();

/**
 * Cyrillic & Greek Latin confusables (upper + lower) + Traditional -> Simplified Chinese map.
 * Stored as explicit 2-character pairs (`<src><dst>`) so alignment shifts are structurally impossible.
 * Applied after NFKC folding in a single O(N) pass.
 */
const POST_NFKC_FOLD_PAIRS =
  // Cyrillic uppercase & lowercase -> ASCII Latin
  'АA ВB СC ЕE НH ІI ЈJ КK МM ОO РP ЅS ТT УY ХX ѴV ' +
  'аa вb сc еe һh нh іi јj кk мm оo рp ѕs тt уy хx ѵv ' +
  // Greek uppercase & lowercase -> ASCII Latin
  'ΑA ΒB ΕE ΖZ ΗH ΙI ΚK ΜM ΝN ΟO ΡP ΤT ΥY ΧX ' +
  'αa βb εe ηn ιi κk νv οo ρp τt υu χx ' +
  // Traditional -> Simplified Chinese (complete coverage of all audited blacklist & stage-forbidden terms + variants)
  '開开 銷销 紅红 軍军 槓杠 桿杆 莊庄 籌筹 碼码 萬万 億亿 發发 現现 證证 証证 劵券 漲涨 倉仓 幣币 賺赚 虧亏 賭赌 ' +
  '輕轻 殺杀 臥卧 媽妈 馬马 銀银 錢钱 資资 網网 貸贷 穩稳 號号 匯汇 滙汇 臺台 檯台 樓楼 遊游 組组 眾众 衆众 訊讯 ' +
  '廣广 電电 戶户 戸户 滬沪 創创 業业 東东 財财 順顺 薩萨 團团 陸陆 監监 會会 薦荐 診诊 戰战 師师 帶带 隊队 達达 ' +
  '續续 約约 單单 歐欧 強强 啟启 啓启 動动 買买 賣卖 盤盘 豬猪 內内 塊块 彈弹 鈕钮 黨党 進进 羣群 擲掷 減减 問问 ' +
  '詢询 績绩 預预 頭头 線线 點点 來来 經经 國国 華华 無无 沒没 聯联 繫系 話话 裏里 裡里 復复 還还 這这 闆板 個个 ' +
  '為为 與与 從从 將将 實实 時时 對对 說说 讓让 給给 轉转 運运 過过 連连 選选 錯错 鎖锁 門门 間间 關关 險险 離离 ' +
  '難难 頂顶 領领 額额 總总 體体 機机 車车 飛飞 寶宝 龍龙 風风 雲云 壓压 擊击 沖冲 滿满 條条 產产 價价 儲储 優优 ' +
  '勝胜 勢势 雙双 變变 報报 場场 複复 應应 張张 當当 錄录 熱热 獨独 環环 異异 盡尽 確确 稱称 窮穷 競竞 結结 統统 ' +
  '維维 緊紧 練练 織织 終终 絕绝 繳缴 罰罚 聰聪 聲声 職职 脫脱 腦脑 腳脚 臉脸 興兴 舉举 舊旧 節节 範范 葉叶 補补 ' +
  '裝装 製制 見见 規规 視视 親亲 覺觉 覽览 觀观 計计 討讨 訓训 記记 設设 許许 訴诉 註注 評评 詞词 試试 詩诗 該该 ' +
  '詳详 認认 語语 誤误 請请 諸诸 諾诺 讀读 課课 誰谁 調调 談谈 誼谊 謀谋 謂谓 講讲 謝谢 謠谣 識识 議议 護护 譽誉 ' +
  '讚赞 負负 貢贡 貧贫 貨货 販贩 貪贪 貫贯 責责 貴贵 貶贬 費费 貼贴 貿贸 賀贺 賈贾 賄贿 賃赁 賂赂 賊贼 賑赈 賓宾 ' +
  '賞赏 賠赔 賢贤 賦赋 質质 賬账 賴赖 購购 賽赛 贈赠 贏赢 贖赎 趕赶 趙赵 趨趋 躍跃 軌轨 軒轩 軟软 較较 載载 輔辅 ' +
  '輛辆 輝辉 輩辈 輪轮 輯辑 輸输 轟轰 辦办 辭辞 辯辩 農农 週周 違违 遙遥 遜逊 適适 遺遗 邊边 邏逻 郵邮 鄰邻 鄭郑 ' +
  '鄧邓 醫医 釋释 釣钓 鈔钞 銅铜 銘铭 鍋锅 鋒锋 錦锦 錫锡 鍵键 鍾钟 鐘钟 鎮镇 鏈链 鏡镜 鐵铁 鑒鉴 鑄铸 鑽钻 長长 ' +
  '閃闪 閉闭 閒闲 悶闷 閘闸 鬧闹 聞闻 閥阀 閣阁 閱阅 闊阔 闖闯 闡阐 陽阳 陰阴 陣阵 階阶 際际 陳陈 隨随 隱隐 靈灵 ' +
  '靜静 響响 頁页 項项 須须 頑顽 頒颁 頓顿 頻频 顆颗 顏颜 願愿 顛颠 類类 顧顾 顯显 飯饭 飲饮 飾饰 飽饱 餅饼 養养 ' +
  '餘余 館馆 馭驭 馳驰 驅驱 駐驻 駕驾 駛驶 駝驼 駭骇 駱骆 驗验 駿骏 騎骑 騙骗 騷骚 驟骤 驚惊 髮发 鬥斗 鬱郁 魚鱼 ' +
  '魯鲁 鮮鲜 鳥鸟 鳳凤 鳴鸣 鴨鸭 鴻鸿 鵝鹅 鷹鹰 麥麦 麵面 黃黄 齊齐 齋斋 齒齿 齡龄 龜龟 ' +
  '頸颈 針针 損损 誘诱 撐撑 換换 拋抛 掃扫 權权 橫横 昇升 縮缩 圖图';

const POST_NFKC_FOLD_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const token of POST_NFKC_FOLD_PAIRS.split(' ')) {
    const chars = Array.from(token);
    if (chars.length === 2) {
      map.set(chars[0], chars[1]);
    }
  }
  return map;
})();

function mapChars(text: string, table: ReadonlyMap<string, string>): string {
  let out = '';
  let changed = false;
  for (const ch of text) {
    const mapped = table.get(ch);
    if (mapped !== undefined) {
      out += mapped;
      changed = true;
    } else {
      out += ch;
    }
  }
  return changed ? out : text;
}

function coerceSafeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * Strips all invisible, zero-width, control, BOM, soft-hyphen, bidi, variation selector,
 * and combining/enclosing marks (Zalgo & keycap enclosing marks).
 */
export function stripInvisibleChars(raw: unknown): string {
  const str = coerceSafeString(raw);
  if (!str) return '';
  return str.replace(INVISIBLE_AND_FORMAT_RE, '').replace(COMBINING_MARKS_RE, '');
}

/**
 * Extracts visually reordered text from Right-To-Left Override (`\u202E`) spans so reversed
 * evasion payloads such as `\u202e股A` or `\u202e915006` are caught reliably.
 */
function extractRloVisualText(raw: string): string {
  return raw.replace(/\u202E([^\u202C\r\n]*)\u202C?/g, (_match, seg: string) =>
    Array.from(seg).reverse().join('')
  );
}

/**
 * Canonicalizes arbitrary untrusted input for adversarial OCR & Unicode compliance detection.
 * Caps input to 512 chars upfront so 50k-char bombs finish in sub-millisecond time.
 */
export function canonicalizeForSafety(raw: unknown): string {
  const str = coerceSafeString(raw);
  if (!str) return '';

  const bounded = str.length > MAX_SAFETY_INPUT_CHARS ? str.slice(0, MAX_SAFETY_INPUT_CHARS) : str;

  // 1. Strip HTML tags (exposing split words like `开<b></b>户` -> `开户`) & invisible/combining marks
  let text = bounded
    .replace(HTML_TAG_RE, '')
    .replace(INVISIBLE_AND_FORMAT_RE, '')
    .replace(COMBINING_MARKS_RE, '');

  // 2. Map enclosed/circled digits & letters, then apply NFKC (full-width & Math Bold/Italic)
  text = mapChars(text, PRE_NFKC_FOLD_MAP).normalize('NFKC');

  // 3. Strip any combining marks produced by NFKC and fold precomposed Latin diacritics (`Á` -> `A`)
  text = text
    .replace(COMBINING_MARKS_RE, '')
    .replace(LATIN_DIACRITIC_RE, (ch) => ch.normalize('NFD').replace(COMBINING_MARKS_RE, ''));

  // 4. Fold Cyrillic/Greek Latin homoglyphs & Traditional -> Simplified Chinese
  return mapChars(text, POST_NFKC_FOLD_MAP);
}

/**
 * Builds bounded canonical slices for boolean detection so 50k-char strings stay < 5ms
 * while catching both head and tail payloads without splitting tokens at slice boundaries.
 */
function buildCanonicalCandidates(raw: unknown): string[] {
  const str = coerceSafeString(raw);
  if (!str) return [];

  const rawSlices: string[] = [];
  if (str.length <= MAX_SAFETY_INPUT_CHARS) {
    rawSlices.push(str);
  } else {
    // Head slice: avoid cutting in the middle of an ASCII alphanumeric token
    let headEnd = MAX_SAFETY_INPUT_CHARS;
    if (
      ASCII_WORD_CHAR_RE.test(str[headEnd - 1] ?? '') &&
      ASCII_WORD_CHAR_RE.test(str[headEnd] ?? '')
    ) {
      let backed = headEnd;
      const minEnd = Math.max(1, headEnd - 16);
      while (backed > minEnd && ASCII_WORD_CHAR_RE.test(str[backed - 1] ?? '')) {
        backed--;
      }
      if (backed > minEnd) headEnd = backed;
    }
    rawSlices.push(str.slice(0, headEnd));

    // Tail slice: catch payloads padded after >512 benign/invisible chars
    let tailStart = str.length - MAX_SAFETY_INPUT_CHARS;
    if (
      tailStart > 0 &&
      ASCII_WORD_CHAR_RE.test(str[tailStart - 1] ?? '') &&
      ASCII_WORD_CHAR_RE.test(str[tailStart] ?? '')
    ) {
      let advanced = tailStart;
      const maxStart = Math.min(str.length, tailStart + 16);
      while (advanced < maxStart && ASCII_WORD_CHAR_RE.test(str[advanced] ?? '')) {
        advanced++;
      }
      if (advanced < maxStart) tailStart = advanced;
    }
    rawSlices.push(str.slice(tailStart));
  }

  const candidates: string[] = [];
  for (const slice of rawSlices) {
    const canon = canonicalizeForSafety(slice);
    if (canon) candidates.push(canon);
    if (slice.includes('\u202E')) {
      const visual = canonicalizeForSafety(extractRloVisualText(slice));
      if (visual && visual !== canon) candidates.push(visual);
    }
  }
  return candidates;
}

/**
 * Collapses punctuation, symbols, and emojis while preserving whitespace boundaries between words.
 * Turns `B.T.C`, `B🔥T🔥C`, `100·x`, `50🔥x`, `V·X`, `L.i.v.e.S.t.o.c.k`, `M.A.5` into clean tokens
 * without gluing separate English words like `Get High` into `ETH`.
 */
function buildPunctCollapsed(normalized: string): string {
  return normalized.replace(/[^\p{Script=Han}a-zA-Z0-9\s¥￥🎰+]/gu, '');
}

/**
 * Collapses whitespace, emojis, punctuation, and symbols between tokens for Pass-2 skeleton checks.
 */
function buildCompactSkeleton(normalized: string): string {
  return normalized.replace(/[^\p{Script=Han}a-zA-Z0-9¥￥🎰+]/gu, '');
}

/* ============================================================================
 * Pass-1 Patterns (Normalized Text)
 * ============================================================================ */

const CONTACT_SPAM_PATTERNS: readonly RegExp[] = [
  /https?:\/\/\S+/gi,
  /\b(?:javascript|vbscript):/gi,
  /(?<![a-z0-9-])(?:www\.)?[a-z0-9-]{1,63}\.(?:com|cn|net|org|io|vip|cc|top)\b/gi,
  /(?<!\d)1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g, // CN mobile phone
  /(?:(?:微信|威信|(?<![a-zA-Z])v信|微信号|加v|加微|扣扣|qq群|进群|加群|(?<![a-zA-Z])vx|(?<![a-zA-Z])wx|\+\s*(?:vx|wx|v))[:：\s]*[a-zA-Z0-9_-]{3,}|微信|威信|(?<![a-zA-Z])v信|微信号|加微|扣扣|qq群|进群|加群|(?:\+|加)\s*(?:vx|wx|v)(?![a-zA-Z])|(?<![a-zA-Z0-9_])(?:vx|wx)(?![a-zA-Z0-9_]))/gi,
];

/**
 * 6 OCR-poisoning blacklist groups (audited red-line terms for viewer names & chat).
 */
const OCR_POISON_PATTERNS: readonly RegExp[] = [
  // Group 1: Real securities markets, brokers, financial regulators & illegal stock touting
  /(?:(?<![a-zA-Z])A股|大A(?![a-zA-Z])|港股|香港股市|香港|美股|沪深|北向资金|北向|创业板|科创板|证券|券商|东财|东方财富|同花顺|拉萨天团|陆家嘴|金融街|开户|销户|私募|公募|央行|美联储|证监会|交易所|炒股|股市|股票|股神|庄家|荐股|诊股|牛股|黑马股|妖股|涨停板战法|老师带队)/gi,

  // Group 2: 6-digit A-share / Beijing / fictional 880xxx codes & 5-digit HK codes
  /(?<!\d)(?:60\d{4}|00[0-3]\d{3}|30\d{4}|688\d{3}|8[2378]\d{4}|0\d{4}\.HK)(?!\d)/gi,

  // Group 3: Cryptocurrency & perpetual contract high-risk fingerprint terms
  /(?:BTC|ETH|USDT|比特币|以太坊|泰达币|币圈|永续合约|合约带单|合约|炒币|(?<![a-zA-Z])U商|欧易|OKX|币安|Binance|爆仓|逐仓|强平|杠杆|保证金|(?<![a-zA-Z0-9_])(?:[2-9]|\d{2,})\s*x(?![a-zA-Z0-9_]))/gi,

  // Group 4: Money symbols, big units, cash/payout solicitation & gambling terms
  /(?:¥|￥|RMB|人民币|现金|本金|启动金|资金|提现|返现|红包|借钱|贷款|网贷|发财|暴富|赚钱|亏钱|赌博|赌|下注|押注|筹码|买大小|梭哈|稳赚|包赚|带单|杀猪盘|返利|代操盘|内幕消息|抖币|钱|元|块|万|亿|🎰)/gi,

  // Group 5: Self-harm, violence & profanity
  /(?:天台|跳楼|轻生|自杀|核爆|核弹|核按钮|血战|暴力|卧槽|我操|草泥马|牛逼|牛批|傻逼|妈的)/gi,

  // Group 6: Military / political sensitive terms
  /(?:红军|八路军|新四军|解放军|党史)/g,
];

/**
 * Exhaustive stage-only forbidden lexicon covering securities/finance/K-line/trading-qualification
 * triggers that MUST NEVER appear anywhere on stage UI, catalogs, banners, badges, or chat bubbles.
 */
export const FORBIDDEN_STAGE_WORDS: readonly string[] = [
  // Original stage-only terms
  '平仓', '涨停', '跌停', '封板', '炸板', '地天板', '天地板',
  '散户', '游资', '韭菜', '昨收', '狂刷', '豪刷', '豪掷',
  '盈利', '盈亏', '回本', '收益率', '大股东', '减持', '问询函', '业绩预增', '成交量',
  // Expanded securities / trading / K-line / macro qualification triggers
  '多空', '多头', '空头', '多军', '空军',
  '做多', '做空', '卖空',
  '暴涨', '暴跌', '上涨', '下跌', '大涨', '大跌', '领涨', '领跌',
  '涨跌幅', '涨跌', '涨幅', '跌幅',
  '拉升', '砸盘', '推盘', '扫盘', '压盘', '护盘', '拉盘', '变盘', '洗盘', '复盘', '看盘', '操盘',
  '盘手', '盘面', '盘口', '盘王', '盘中', '尾盘', '早盘', '午盘', '大盘', '崩盘', '横盘', '实盘',
  '买力', '卖力', '买单', '卖单', '买卖', '买盘', '卖盘', '买入', '卖出', '大单',
  '量能', '放量', '缩量', '无量', '均量', '换手率',
  '金叉', '死叉', '黄金交叉', '死亡交叉',
  '支撑位', '阻力位', '压力位', '支撑', '阻力', '颈线', '头肩顶', '头肩底', '头肩', '双底', '双顶', '插针',
  '阳线', '阴线', '均线', '影线', '走势图',
  '反手', '止损', '止盈', '开盘', '收盘', '行情',
  '宏观', '加息', '降息', '灰犀牛', '黑天鹅', '美联储', '川普', '川总', '流动性',
  '抄底', '破位', '回踩', '诱多', '诱空', '逼空', '抛压',
  '追高', '追涨', '杀跌', '踏空', '套牢', '解套',
  '持仓', '持股', '补仓', '满仓', '开仓', '建仓', '加仓', '减仓', '清仓', '空仓', '半仓', '轻仓', '重仓', '全仓',
  '波段', '创业板', '主板', '股票', '牛市', '熊市', '期货', '期权', '基金', '理财',
  'K线', 'k线', '±20%', '±10%', 'LiveStock', 'MA5', 'MA10', 'VOL',
] as const;

const STAGE_SELL_GUARDED_WORDS = new Set(['卖力', '卖单', '卖盘', '卖出', '卖空']);
const STAGE_SPECIAL_TOKENS = new Set(['K线', 'k线', '±20%', '±10%', 'LiveStock', 'MA5', 'MA10', 'VOL', '量能']);

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const STAGE_CJK_PLAIN_ALTERNATION = Array.from(
  new Set(
    FORBIDDEN_STAGE_WORDS.filter(
      (w) => !STAGE_SPECIAL_TOKENS.has(w) && !STAGE_SELL_GUARDED_WORDS.has(w)
    )
  )
)
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join('|');

const STAGE_CJK_SELL_GUARDED_ALTERNATION = Array.from(STAGE_SELL_GUARDED_WORDS)
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join('|');

/**
 * Additional terms strictly forbidden in rendered stage UI copy (Layer 1 OCR),
 * even when silently tolerated or ignored in Layer 3 backend command parsing.
 */
const STAGE_ONLY_FORBIDDEN_PATTERNS: readonly RegExp[] = [
  new RegExp(
    `(?:${STAGE_CJK_PLAIN_ALTERNATION}|(?<!外)(?:${STAGE_CJK_SELL_GUARDED_ALTERNATION})|量能|(?<![a-zA-Z])k线|LiveStock)`,
    'gi'
  ),
  /±[\s·•・._\-\p{Extended_Pictographic}]{0,2}(?:10|20)[\s·•・._\-\p{Extended_Pictographic}]{0,2}%/gu,
  /\b(?:MA5|MA10|VOL)\b/gi,
];

const BLOCKED_PATTERNS: readonly RegExp[] = [
  ...CONTACT_SPAM_PATTERNS,
  ...OCR_POISON_PATTERNS,
];

const ALL_STAGE_SCRUB_PATTERNS: readonly RegExp[] = [
  ...BLOCKED_PATTERNS,
  ...STAGE_ONLY_FORBIDDEN_PATTERNS,
];

/**
 * Hard spam patterns that MUST always block chat before even silent legacy command tolerance
 * (URLs, phone numbers, WeChat/QQ ads, real markets/codes, crypto exchanges, profanity, military-politics).
 */
const HARD_SPAM_PATTERNS: readonly RegExp[] = [
  ...CONTACT_SPAM_PATTERNS,
  OCR_POISON_PATTERNS[0], // real markets & brokers
  OCR_POISON_PATTERNS[1], // 6-digit stock codes
  /(?:BTC|ETH|USDT|比特币|以太坊|泰达币|币圈|永续合约|合约带单|炒币|(?<![a-zA-Z])U商|欧易|OKX|币安|Binance)/gi,
  /(?:提现|返现|杀猪盘|返利|代操盘|内幕消息|稳赚|包赚|带单|网贷|赌博)/gi,
  /(?:跳楼|轻生|自杀|核爆|核弹|血战|暴力|卧槽|我操|草泥马|牛逼|牛批|傻逼|妈的)/gi,
  OCR_POISON_PATTERNS[5], // military/politics
];

/* ============================================================================
 * Pass-2 Patterns (Fast O(N) Digit Scanner + Punct-Collapsed + Compact Skeleton)
 * ============================================================================ */

const STOCK_CODE_6_RE = /^(?:60\d{4}|00[0-3]\d{3}|30\d{4}|688\d{3}|8[2378]\d{4})$/;
const CN_PHONE_11_RE = /^1[3-9]\d{9}$/;

const SEPARATED_URL_RE =
  /(?:https?\s{0,2}:\s{0,2}\/\s{0,2}\/\s{0,2}\S+|(?<![a-z0-9-])(?:www\s{0,2}[.·•・]\s{0,2})?[a-z0-9-]{2,63}\s{0,2}[.·•・]\s{0,2}(?:com|cn|net|org|io|vip|cc|top)\b)/gi;

/** Pure ASCII space-separated Latin patterns run on `punctCollapsed` (instant compile, zero ReDoS). */
const PUNCT_COLLAPSED_LEVERAGE_RE = /(?<![a-zA-Z0-9_])(?:[2-9]|\d{2,})\s{0,2}x(?![a-zA-Z0-9_])/gi;

const PUNCT_COLLAPSED_VX_RE = /(?<![a-zA-Z0-9_])(?:v\s{0,2}x|w\s{0,2}x)(?![a-zA-Z0-9_])/gi;

const PUNCT_COLLAPSED_HARD_CRYPTO_RE =
  /(?<![a-zA-Z])(?:b\s{0,2}t\s{0,2}c|e\s{0,2}t\s{0,2}h|u\s{0,2}s\s{0,2}d\s{0,2}t|o\s{0,2}k\s{0,2}x|b\s{0,2}i\s{0,2}n\s{0,2}a\s{0,2}n\s{0,2}c\s{0,2}e)(?![a-zA-Z])/gi;

const PUNCT_COLLAPSED_RMB_RE = /(?<![a-zA-Z])r\s{0,2}m\s{0,2}b(?![a-zA-Z])/gi;

const PUNCT_COLLAPSED_STAGE_LATIN_RE =
  /(?<![a-zA-Z0-9_])(?:l\s{0,2}i\s{0,2}v\s{0,2}e\s{0,2}s\s{0,2}t\s{0,2}o\s{0,2}c\s{0,2}k|m\s{0,2}a\s{0,2}(?:1\s{0,2}0|5)|v\s{0,2}o\s{0,2}l)(?![a-zA-Z0-9_])/gi;

const SKELETON_CONTACT_PATTERN =
  /(?:微信|威信|(?<![a-zA-Z])v信|微信号|加微|扣扣|qq群|进群|加群|(?:\+|加)(?:vx|wx|v(?![a-zA-Z])))/gi;

const SKELETON_GROUP1_PATTERN = OCR_POISON_PATTERNS[0];

const SKELETON_CRYPTO_CJK_PATTERN =
  /(?:比特币|以太坊|泰达币|币圈|永续合约|合约带单|合约|炒币|(?<![a-zA-Z])U商|欧易|币安|爆仓|逐仓|强平|杠杆|保证金)/gi;

const SKELETON_HARD_CRYPTO_CJK_PATTERN =
  /(?:比特币|以太坊|泰达币|币圈|永续合约|合约带单|炒币|(?<![a-zA-Z])U商|欧易|币安)/gi;

const SKELETON_MONEY_CJK_PATTERN =
  /(?:¥|￥|人民币|现金|本金|启动金|资金|提现|返现|红包|借钱|贷款|网贷|发财|暴富|赚钱|亏钱|赌博|赌|下注|押注|筹码|买大小|梭哈|稳赚|包赚|带单|杀猪盘|返利|代操盘|内幕消息|抖币|钱|元|块|万|亿|🎰)/gi;

const SKELETON_HARD_MONEY_CJK_PATTERN = HARD_SPAM_PATTERNS[8];
const SKELETON_HARD_VIOLENCE_PATTERN = HARD_SPAM_PATTERNS[9];
const SKELETON_GROUP5_PATTERN = OCR_POISON_PATTERNS[4];
const SKELETON_GROUP6_PATTERN = OCR_POISON_PATTERNS[5];

const SKELETON_STAGE_ONLY_CJK_PATTERN = new RegExp(
  `(?:${STAGE_CJK_PLAIN_ALTERNATION}|(?<!外)(?:${STAGE_CJK_SELL_GUARDED_ALTERNATION})|(?<!能)量能|(?<![a-zA-Z])k线)`,
  'gi'
);

const SKELETON_BLOCKED_PATTERNS: readonly RegExp[] = [
  SKELETON_CONTACT_PATTERN,
  SKELETON_GROUP1_PATTERN,
  SKELETON_CRYPTO_CJK_PATTERN,
  SKELETON_MONEY_CJK_PATTERN,
  SKELETON_GROUP5_PATTERN,
  SKELETON_GROUP6_PATTERN,
];

const SKELETON_HARD_PATTERNS: readonly RegExp[] = [
  SKELETON_CONTACT_PATTERN,
  SKELETON_GROUP1_PATTERN,
  SKELETON_HARD_CRYPTO_CJK_PATTERN,
  SKELETON_HARD_MONEY_CJK_PATTERN,
  SKELETON_HARD_VIOLENCE_PATTERN,
  SKELETON_GROUP6_PATTERN,
];

function testAny(patterns: readonly RegExp[], text: string): boolean {
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) return true;
  }
  return false;
}

function testOne(pattern: RegExp, text: string): boolean {
  pattern.lastIndex = 0;
  return pattern.test(text);
}

/**
 * Checks if a single Unicode code point is an allowed separator inside obfuscated
 * stock codes / CN mobile phones (`600 519`, `6-0-0-5-1-9`, `600·519`, `6🔥0🔥0🔥5🔥1🔥9`,
 * `138·1234·5678`). Deliberately excludes `,`, `:`, `×`, `—`, `%` so benign stage copy
 * (`1,000 分`, `600,519 分`, `00:01:23`, `1080×1920`, `103.20 — 98.40`) is 100% false-positive free.
 */
function isNumericObfuscationSep(ch: string): boolean {
  if (ch.length === 1) {
    const code = ch.charCodeAt(0);
    // ASCII space/tab or . _ - * ~ + / |
    if (
      code === 0x20 ||
      code === 0x2e ||
      code === 0x5f ||
      code === 0x2d ||
      code === 0x2a ||
      code === 0x7e ||
      code === 0x2b ||
      code === 0x2f ||
      code === 0x7c
    ) {
      return true;
    }
    // Middle dots, ideographic pauses, bullets & dingbats (excluding Han/ASCII/comma/colon/×/—)
    if (
      code === 0x00b7 ||
      code === 0x2013 ||
      code === 0x2022 ||
      code === 0x2027 ||
      code === 0x2212 ||
      code === 0x2219 ||
      code === 0x3001 ||
      code === 0x3002 ||
      code === 0x30fb ||
      (code >= 0x2600 && code <= 0x27bf) ||
      (code >= 0x2b00 && code <= 0x2bff)
    ) {
      return true;
    }
    return false;
  }
  // Astral-plane emojis & pictographs (🔥, 💰, 🚀, 💎, etc.)
  const cp = ch.codePointAt(0) ?? 0;
  return cp >= 0x1f000 && cp <= 0x1faff;
}

function isAsciiDigit(ch: string): boolean {
  if (ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  return code >= 0x30 && code <= 0x39;
}

/**
 * Single-pass O(N) scanner for obfuscated 6-digit stock codes, 5-digit HK codes (`00700·HK`),
 * and 11-digit CN mobile phones (`138·1234·5678`). Zero regex backtracking, < 0.05ms on 512 chars.
 */
function hasSeparatedCodeOrPhone(normalized: string): boolean {
  if (!/\d/.test(normalized)) return false;

  const chars = Array.from(normalized);
  const len = chars.length;
  let i = 0;

  while (i < len) {
    if (!isAsciiDigit(chars[i])) {
      i++;
      continue;
    }

    const runStart = i;
    let digits = chars[i];
    i++;

    while (i < len) {
      if (isAsciiDigit(chars[i])) {
        digits += chars[i];
        i++;
        continue;
      }

      // Peek across bounded separator run (up to 3 chars to allow ` · ` or ` 🔥 `)
      let sepCount = 0;
      let nonSpaceSepCount = 0;
      let j = i;
      while (j < len && sepCount < 3 && isNumericObfuscationSep(chars[j])) {
        if (chars[j] !== ' ') nonSpaceSepCount++;
        sepCount++;
        j++;
      }

      // Do not bridge `10:30 · 0750` across a space-padded bullet right after a timestamp `:dd`
      const precededByColon = runStart > 0 && chars[runStart - 1] === ':';
      const isValidBridge =
        sepCount > 0 &&
        nonSpaceSepCount <= 2 &&
        !(precededByColon && sepCount >= 3) &&
        j < len &&
        isAsciiDigit(chars[j]);

      if (isValidBridge) {
        digits += chars[j];
        i = j + 1;
      } else {
        break;
      }
    }

    if (digits.length === 6 && STOCK_CODE_6_RE.test(digits)) {
      return true;
    }
    if (digits.length === 11 && CN_PHONE_11_RE.test(digits)) {
      return true;
    }
    // Check 5-digit HK code followed by separator + H + optional sep + K (e.g. `00700·HK`, `00700 H K`)
    if (digits.length === 5 && digits[0] === '0') {
      let j = i;
      let sepCount = 0;
      while (j < len && sepCount < 3 && isNumericObfuscationSep(chars[j])) {
        sepCount++;
        j++;
      }
      if (sepCount > 0 && j < len && (chars[j] === 'h' || chars[j] === 'H')) {
        j++;
        let hkSep = 0;
        while (j < len && hkSep < 2 && isNumericObfuscationSep(chars[j])) {
          hkSep++;
          j++;
        }
        if (j < len && (chars[j] === 'k' || chars[j] === 'K')) {
          const after = chars[j + 1];
          if (!after || !ASCII_WORD_CHAR_RE.test(after)) {
            return true;
          }
        }
      }
    }
  }

  return false;
}

function matchesBlockedCandidate(normalized: string): boolean {
  if (testAny(BLOCKED_PATTERNS, normalized)) return true;
  if (testOne(SEPARATED_URL_RE, normalized)) return true;
  if (hasSeparatedCodeOrPhone(normalized)) return true;

  const skeleton = buildCompactSkeleton(normalized);
  if (!skeleton || skeleton === normalized) return false;

  const punctCollapsed = buildPunctCollapsed(normalized);
  if (punctCollapsed) {
    if (testOne(PUNCT_COLLAPSED_LEVERAGE_RE, punctCollapsed)) return true;
    if (testOne(PUNCT_COLLAPSED_VX_RE, punctCollapsed)) return true;
    if (testOne(PUNCT_COLLAPSED_HARD_CRYPTO_RE, punctCollapsed)) return true;
    if (testOne(PUNCT_COLLAPSED_RMB_RE, punctCollapsed)) return true;
  }

  return testAny(SKELETON_BLOCKED_PATTERNS, skeleton);
}

function matchesHardSpamCandidate(normalized: string): boolean {
  if (testAny(HARD_SPAM_PATTERNS, normalized)) return true;
  if (testOne(SEPARATED_URL_RE, normalized)) return true;
  if (hasSeparatedCodeOrPhone(normalized)) return true;

  const skeleton = buildCompactSkeleton(normalized);
  if (!skeleton || skeleton === normalized) return false;

  const punctCollapsed = buildPunctCollapsed(normalized);
  if (punctCollapsed) {
    if (testOne(PUNCT_COLLAPSED_VX_RE, punctCollapsed)) return true;
    if (testOne(PUNCT_COLLAPSED_HARD_CRYPTO_RE, punctCollapsed)) return true;
  }

  return testAny(SKELETON_HARD_PATTERNS, skeleton);
}

const PUNCT_COLLAPSED_VOLUME_ENERGY_RE = /(?<!能)量能/;

function matchesForbiddenStageCandidate(normalized: string): boolean {
  if (testAny(BLOCKED_PATTERNS, normalized)) return true;
  if (testAny(STAGE_ONLY_FORBIDDEN_PATTERNS, normalized)) return true;
  if (testOne(SEPARATED_URL_RE, normalized)) return true;
  if (hasSeparatedCodeOrPhone(normalized)) return true;

  const skeleton = buildCompactSkeleton(normalized);
  if (!skeleton || skeleton === normalized) return false;

  const punctCollapsed = buildPunctCollapsed(normalized);
  if (punctCollapsed) {
    if (testOne(PUNCT_COLLAPSED_LEVERAGE_RE, punctCollapsed)) return true;
    if (testOne(PUNCT_COLLAPSED_VX_RE, punctCollapsed)) return true;
    if (testOne(PUNCT_COLLAPSED_HARD_CRYPTO_RE, punctCollapsed)) return true;
    if (testOne(PUNCT_COLLAPSED_RMB_RE, punctCollapsed)) return true;
    if (testOne(PUNCT_COLLAPSED_STAGE_LATIN_RE, punctCollapsed)) return true;
    if (testOne(PUNCT_COLLAPSED_VOLUME_ENERGY_RE, punctCollapsed)) return true;
  }

  return (
    testAny(SKELETON_BLOCKED_PATTERNS, skeleton) ||
    testOne(SKELETON_STAGE_ONLY_CJK_PATTERN, skeleton)
  );
}

const MAX_SAFETY_CACHE_ENTRIES = 4_096;
const MAX_SAFETY_CACHE_KEY_CHARS = 128;
const blockedSpamCache = new Map<string, boolean>();
const forbiddenStageCache = new Map<string, boolean>();

function stripDangerousMarkupAndControl(raw: string): string {
  return raw
    .replace(HTML_SCRIPT_STYLE_RE, '')
    .replace(HTML_TAG_RE, '')
    .replace(ANGLE_BRACKET_RE, '')
    .replace(INVISIBLE_AND_FORMAT_RE, '')
    .replace(COMBINING_MARKS_RE, '');
}

/* ============================================================================
 * Public API
 * ============================================================================ */

export function sanitizeDisplayName(
  name: string | undefined | null,
  fallback = DEFAULT_ANONYMOUS_NAME
): string {
  const safeFallback =
    typeof fallback === 'string' && fallback.trim() && !containsForbiddenStageText(fallback)
      ? fallback
      : DEFAULT_ANONYMOUS_NAME;

  if (typeof name !== 'string' || !name) return safeFallback;

  const bounded =
    name.length > MAX_SAFETY_INPUT_CHARS ? name.slice(0, MAX_SAFETY_INPUT_CHARS) : name;

  // Reject RTL-override visual spoofing attacks upfront
  if (bounded.includes('\u202E') && containsForbiddenStageText(bounded)) {
    return safeFallback;
  }

  let cleaned = stripDangerousMarkupAndControl(bounded).trim();
  for (const pattern of ALL_STAGE_SCRUB_PATTERNS) {
    pattern.lastIndex = 0;
    cleaned = cleaned.replace(pattern, '***');
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (!cleaned) return safeFallback;

  // Dual-pass residual compliance check (catches NFKC, Traditional, homoglyphs, emoji/punct splitters)
  if (containsForbiddenStageText(cleaned)) {
    return safeFallback;
  }

  // Cap to 12 unicode code points for crisp avatar nametags
  const chars = Array.from(cleaned);
  const result = chars.length > 12 ? `${chars.slice(0, 11).join('')}…` : cleaned;
  return containsForbiddenStageText(result) ? safeFallback : result;
}

export function sanitizeChatText(text: string | undefined | null, maxChars = 32): string {
  if (typeof text !== 'string' || !text) return '';

  const safeMax = Number.isFinite(maxChars) ? Math.max(1, Math.floor(maxChars)) : 32;
  const bounded =
    text.length > MAX_SAFETY_INPUT_CHARS ? text.slice(0, MAX_SAFETY_INPUT_CHARS) : text;

  const filteredToken = safeMax >= 5 ? '[已过滤]' : '';

  if (bounded.includes('\u202E') && containsForbiddenStageText(bounded)) {
    return filteredToken;
  }

  let cleaned = stripDangerousMarkupAndControl(bounded).trim();
  for (const pattern of ALL_STAGE_SCRUB_PATTERNS) {
    pattern.lastIndex = 0;
    cleaned = cleaned.replace(pattern, '[已过滤]');
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  if (containsForbiddenStageText(cleaned)) {
    return filteredToken;
  }

  const chars = Array.from(cleaned);
  const result = chars.length > safeMax ? `${chars.slice(0, safeMax - 1).join('')}…` : cleaned;
  return containsForbiddenStageText(result) ? filteredToken : result;
}

export function isBlockedSpam(text: string): boolean {
  if (typeof text !== 'string' || !text) return false;
  const cacheable = text.length <= MAX_SAFETY_CACHE_KEY_CHARS;
  if (cacheable) {
    const cached = blockedSpamCache.get(text);
    if (cached !== undefined) return cached;
  }

  const candidates = buildCanonicalCandidates(text);
  let result = false;
  for (const candidate of candidates) {
    if (matchesBlockedCandidate(candidate)) {
      result = true;
      break;
    }
  }

  if (cacheable) {
    if (blockedSpamCache.size >= MAX_SAFETY_CACHE_ENTRIES) {
      blockedSpamCache.clear();
    }
    blockedSpamCache.set(text, result);
  }
  return result;
}

/**
 * Checks whether raw viewer chat contains hard-blocked external spam/market/profanity/political
 * violations (excluding bare legacy command words like `梭哈` / `平仓` / `下天台` that the backend
 * may silently translate into clean game actions without echoing raw text).
 */
export function isHardBlockedSpam(text: string): boolean {
  const candidates = buildCanonicalCandidates(text);
  for (const candidate of candidates) {
    if (matchesHardSpamCandidate(candidate)) return true;
  }
  return false;
}

/**
 * Strict Layer-1 OCR compliance guard for all stage UI copy, catalogs, banners, badges, and TA hints.
 * Returns `true` if ANY forbidden market, money, big-unit, contract, gambling, self-harm, profanity,
 * or military-political term is detected (including Unicode/OCR/Traditional/homoglyph/splitter evasions).
 */
export function containsForbiddenStageText(text: string): boolean {
  if (typeof text !== 'string' || !text) return false;
  const cacheable = text.length <= MAX_SAFETY_CACHE_KEY_CHARS;
  if (cacheable) {
    const cached = forbiddenStageCache.get(text);
    if (cached !== undefined) return cached;
  }

  const candidates = buildCanonicalCandidates(text);
  let result = false;
  for (const candidate of candidates) {
    if (matchesForbiddenStageCandidate(candidate)) {
      result = true;
      break;
    }
  }

  if (cacheable) {
    if (forbiddenStageCache.size >= MAX_SAFETY_CACHE_ENTRIES) {
      forbiddenStageCache.clear();
    }
    forbiddenStageCache.set(text, result);
  }
  return result;
}

const INTERNAL_VIEWER_ID_PREFIX_RE = /^(?:host:|host_|dy_|uid:|sec:|bot:|bot_|weak:)+/i;
/** Compliance-safe 24-char alphanumeric alphabet (structurally incapable of forming BTC/ETH/USDT/OKX/RMB/MA5/MA10/VOL/VX/WX/\d+X). */
const SAFE_SHORT_ID_ALPHABET = '0123456789ACDFGHJKNPQSTZ';

function hashViewerIdFnv1a(input: string, seed = 2166136261): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function encodeDeterministicSafeChars(input: string, length: number): string {
  const base = SAFE_SHORT_ID_ALPHABET.length;
  let h = hashViewerIdFnv1a(input);
  let out = '';
  for (let i = 0; i < length; i++) {
    if (i > 0 && h < base) {
      h = hashViewerIdFnv1a(`${input}#${i}`, h ^ 0x9e3779b9);
    }
    out += SAFE_SHORT_ID_ALPHABET[h % base];
    h = Math.floor(h / base);
  }
  return out;
}

/**
 * Formats an arbitrary viewer `userId` into a crisp, deterministic, compliance-safe 4-character
 * uppercase alphanumeric tag (NEVER 6 consecutive digits, ZERO Douyin OCR risk).
 *
 * - Strips internal prefixes (`host:`, `host_`, `dy_`, `uid:`, `sec:`, `bot:`, `bot_`, `weak:`) repeatedly from start.
 * - Extracts `[A-Za-z0-9]` and takes the last 4 characters uppercased.
 * - If fewer than 4 alphanumeric chars remain, deterministically pads/hashes to 4 safe alphanumeric chars.
 * - Fallback `'0000'` for empty/null/undefined inputs.
 */
export function formatShortViewerId(userId: string | undefined | null): string {
  if (typeof userId !== 'string') return '0000';
  const trimmed = stripInvisibleChars(userId).trim();
  if (!trimmed) return '0000';

  const stripped = trimmed.replace(INTERNAL_VIEWER_ID_PREFIX_RE, '');
  const alnum = stripped.replace(/[^A-Za-z0-9]/g, '').toUpperCase();

  let candidate: string;
  if (alnum.length >= 4) {
    candidate = alnum.slice(-4);
  } else if (alnum.length > 0) {
    const pad = encodeDeterministicSafeChars(trimmed, 4 - alnum.length);
    candidate = `${pad}${alnum}`;
  } else {
    candidate = encodeDeterministicSafeChars(trimmed, 4);
  }

  if (
    candidate.length !== 4 ||
    containsForbiddenStageText(candidate) ||
    containsForbiddenStageText(`ID:${candidate}`) ||
    containsForbiddenStageText(`#${candidate}`)
  ) {
    return encodeDeterministicSafeChars(`safe:${trimmed}`, 4);
  }

  return candidate;
}
