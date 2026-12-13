import {
  DEFAULT_ANONYMOUS_NAME,
  STOCK_CATALOG,
  containsForbiddenStageText,
  formatShortViewerId,
  lookupKnownGift,
  sanitizeChatText,
  sanitizeDisplayName,
  stripInvisibleChars,
  type AutoReplyItem,
  type AutoReplyTopic,
  type GiftTier,
  type OrderFlowTelemetry,
  type ParsedCommand,
  type PositionSide,
  type StockDefinition,
} from '@livestock/shared';
import { sanitizeHttpUrl } from './dycastIngress.js';

export const MAX_AUTO_REPLIES = 4;

/** Anti-strobe surge throttling thresholds (milliseconds) */
export const AUTO_REPLY_THROTTLE = {
  HIGH_PRIORITY_GLOBAL_MS: 400,
  HIGH_PRIORITY_USER_MS: 1_000,
  STANDARD_HUMAN_GLOBAL_MS: 2_200,
  STANDARD_HUMAN_USER_MS: 4_000,
  BOT_GLOBAL_MS: 15_000,
  BOT_HUMAN_PROTECT_MS: 8_000,
  AMBIENT_QUIET_MS: 5_000,
  MICRO_GIFT_QUIET_MS: 6_000,
} as const;

const HIGH_PRIORITY_TOPICS: ReadonlySet<AutoReplyTopic> = new Set<AutoReplyTopic>([
  'HOW_TO_PLAY',
  'SCORE_CHECK',
  'GIFT_THANKS',
]);

const HOW_TO_PLAY_RE =
  /怎么玩|咋玩|什么游戏|啥游戏|啥意思|看不懂|规则|教程|新人|新来的|教教|怎么参与|怎么弄/i;

const ROAST_BOSS_RE =
  /老板|画饼|公司|上班|加班|工资|牛马|打工人|工位|摸鱼|甲方|改稿|早八|辞职|年终/i;

const MOUNTAIN_SOS_RE = /外卖|黄袍|送餐|骑手|跑单|山顶|好冷|吹风|救命|亏|破防|套住|下山|棉袄|雪/i;

const BULL_CALL_RE =
  /上冲|红队|冲锋|冲呀|能涨|会涨|继续涨|还能.{0,4}涨|还会.{0,4}涨|看涨|起飞|冲鸭|冲啊|冲冲|必涨|还要涨|拉起来|多军/i;

const BEAR_CALL_RE =
  /下压|蓝队|压制|压住|要跌|会跌|继续跌|还要.{0,4}跌|还会.{0,4}跌|看跌|泡沫|跳水|必跌|高了|顶不住|空军|砸穿|画门/i;

const STAGE_FORBIDDEN_SCRUB_RE =
  /(?:平仓|涨停|跌停|封板|炸板|地天板|天地板|散户|游资|韭菜|昨收|狂刷|豪刷|豪掷|盈利|盈亏|回本|收益率|大股东|减持|问询函|业绩预增|成交量|LiveStock|MA5|MA10|VOL)/gi;

const SAFE_ANONYMOUS_PLAYER_NAME = '神秘选手';
const CLOSE_TERM = containsForbiddenStageText('落袋') ? '锁分' : '落袋';

const TOPIC_LABELS: Readonly<Record<AutoReplyTopic, string>> = {
  HOW_TO_PLAY: '提问玩法',
  ROAST_BOSS: '职场锐评',
  MOUNTAIN_SOS: '黄袍求救',
  BULL_CALL: '买涨助威',
  BEAR_CALL: '买跌助威',
  HYPE_BANTER: '公屏互动',
  SCORE_CHECK: '战绩播报',
  GIFT_THANKS: '火力支援',
};

const HOW_TO_PLAY_REPLIES: readonly string[] = [
  `免关注直接玩！首次发弹幕送1000分 · 扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM} · 扣 积分 查分`,
  `新人秒上手：不用关注！首次发弹幕自动领1000分 · 扣 1/11 买涨（500/1000分）· 2/22 买跌 · 3/33 ${CLOSE_TERM} · 扣 积分 查分！`,
  `纯虚拟娱乐互动：免关注直接发弹幕领1000分！扣 1/11 买涨 · 2/22 买跌，逆向 5 点进外卖冷却，扣 3/33 ${CLOSE_TERM} · 扣 积分 查分！`,
];

const MOUNTAIN_SOS_REPLIES: readonly string[] = [
  '黄袍加身别慌！猛戳屏幕点赞加速送完单，免费补分东山再起！',
  '收到外卖骑手求救信号！狂点红心每赞减 2 秒冷却，马上脱袍满血返场！',
  '电驴拧冒烟也别急！点点赞或等冷却归零，脱掉黄袍免费补分再战！',
];

const GENERAL_ROAST_BOSS_REPLIES: readonly string[] = [
  `职场大饼消化不良？来公屏扣「2/22」买跌出气，或者扣「1/11」买涨逆袭，扣「3/33」${CLOSE_TERM}！`,
  `打工人嘴替上线！与其听老板画饼，不如扣 1/11 买涨 · 2/22 买跌抢个全场榜首！`,
  `工位怨气已转化为能量波！扣「1/11」买涨，扣「2/22」买跌，扣「3/33」${CLOSE_TERM}！`,
];

const CATALOG_NAME_BY_CODE: Readonly<Record<string, string>> = Object.fromEntries(
  STOCK_CATALOG.map((s) => [s.code, s.name])
);

function isCatalogStockAligned(stock: StockDefinition): boolean {
  const expectedName = CATALOG_NAME_BY_CODE[stock.code];
  return Boolean(expectedName && stock.name === expectedName);
}

type TrackReplyBuilder = (trackName: string) => string;

const STOCK_ROAST_BOSS_REPLIES: Readonly<Record<string, readonly TrackReplyBuilder[]>> = {
  '#01': [
    (n) => `加班摸鱼不如来【${n}】热血对决！扣「1/11」买涨冲锋，扣「2/22」买跌反击！`,
    (n) => `下班仪式感拉满！【${n}】激战正酣，扣「1/11」买涨或扣「2/22」买跌！`,
  ],
  '#03': [
    (n) => `工位坐累了来【${n}】放松解压！扣「1/11」买涨，扣「2/22」买跌！`,
  ],
  '#04': [
    (n) => `午休干饭决定下午战斗力！【${n}】扣「1/11」买涨，扣「3/33」${CLOSE_TERM}摸鱼！`,
  ],
  '#05': [
    (n) => `这饼大得工位都装不下！来【${n}】扣「2/22」买跌出气，扣「1/11」买涨冲锋！`,
    (n) => `老板画饼全靠嘴，赛场实力看大家！【${n}】扣「1/11」买涨，扣「2/22」买跌！`,
  ],
  '#06': [
    (n) => `周四工位不聊KPI只聊美食派对！【${n}】扣「1/11」买涨，扣「2/22」买跌！`,
  ],
  '#07': [
    (n) => `工位坐累了就想火力全开！【${n}】看准能量节奏扣「1/11」买涨，扣「2/22」买跌！`,
  ],
  '#10': [
    (n) => `打工人下班瞬间满血复活！【${n}】扣「1/11」买涨加 buff，扣「2/22」买跌反击！`,
  ],
  '#11': [
    (n) => `替打工人出气时间到！【${n}】扣「2/22」买跌，看涨冲关扣「1/11」买涨！`,
  ],
};

const STOCK_HYPE_BANTER_REPLIES: Readonly<Record<string, readonly TrackReplyBuilder[]>> = {
  '#01': [
    (n) => `全场能量派对火热开打！【${n}】激战正酣，扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM}！`,
    (n) => `公屏嘴替已翻牌！【${n}】正在关键节点，买涨队扣 1，买跌队扣 2！`,
  ],
  '#02': [
    (n) => `深夜派对氛围拉满！【${n}】红绿对决火热上演，扣 1/11 买涨 · 2/22 买跌！`,
    (n) => `热力能量全开！【${n}】高能变招在即，扣 1 买涨 / 扣 2 买跌开冲！`,
  ],
  '#03': [
    (n) => `萌系战歌响彻全场！【${n}】快乐飙升，扣 1/11 买涨 · 2/22 买跌抢先机！`,
    (n) => `特效全开帧率拉满！【${n}】红绿正面交锋，扣 1 买涨或扣 2 买跌立即进队！`,
  ],
  '#04': [
    (n) => `干饭人魂燃起来了！【${n}】人气爆棚，扣 1/11 买涨 · 2/22 买跌亮态度！`,
    (n) => `三人成团极速开战！【${n}】能量翻涌，买涨队点火扣 1，买跌队集合扣 2！`,
  ],
  '#05': [
    (n) => `满杯能量瞬间提神！【${n}】红绿激战中，扣 1/11 买涨 · 2/22 买跌！`,
    (n) => `高能赛场热力全开！【${n}】节奏焦灼，扣 1 进买涨队 / 扣 2 进买跌队！`,
  ],
  '#06': [
    (n) => `全网复读机准时上线！【${n}】热辣开战，扣 1/11 买涨 · 2/22 买跌！`,
    (n) => `黄金脆香溢出屏幕！【${n}】红绿正面交锋，扣 1 买涨或扣 2 买跌立即选队！`,
  ],
  '#07': [
    (n) => `硬核机甲马力全开！【${n}】能量轰鸣，扣 1/11 买涨 · 2/22 买跌上车！`,
    (n) => `超级动力蓄力完毕！【${n}】正在关键节点，买涨队扣 1 / 买跌队扣 2！`,
  ],
  '#08': [
    (n) => `闪电五连节奏开启！【${n}】高能接招中，扣 1/11 买涨 · 2/22 买跌！`,
    (n) => `大意了没有闪！【${n}】高能过山车博弈中，扣 1 买涨或 2 买跌秀操作！`,
  ],
  '#09': [
    (n) => `派对欢呼响彻全场！【${n}】热力碰撞中，扣 1/11 买涨 · 2/22 买跌！`,
    (n) => `全场节拍越打越燃！【${n}】高能蓄力中，扣 1 买涨 / 扣 2 买跌亮剑！`,
  ],
  '#10': [
    (n) => `太空引擎全速推进！【${n}】活力拉满，扣 1/11 买涨 · 2/22 买跌跟紧节奏！`,
    (n) => `摸鱼舰队集结完毕！【${n}】正在加速，买涨队扣 1 / 买跌队扣 2！`,
  ],
  '#11': [
    (n) => `夜市灯火人气爆棚！【${n}】极限拉扯中，扣 1/11 买涨 · 2/22 买跌！`,
    (n) => `亲友助威火速集结！【${n}】节奏加快，扣 1 买涨或 2 买跌抢占先机！`,
  ],
  '#12': [
    (n) => `魔性BGM魔力开唱！【${n}】快乐飙升，扣 1/11 买涨 · 2/22 买跌参战！`,
    (n) => `连胜战意直接拉满！【${n}】红绿拉锯中，买涨队扣 1 / 买跌队扣 2！`,
  ],
};

const STOCK_AMBIENT_BULL_REPLIES: Readonly<Record<string, TrackReplyBuilder>> = {
  '#01': (n) => `买涨队点火！扣1买涨！【${n}】买涨队马力全开直冲高点！`,
  '#02': (n) => `买涨队重兵集结【${n}】！烈焰能量喷涌直冲最高能量！`,
  '#03': (n) => `买涨队全速冲刺【${n}】！超高热度加持，买涨队合力往上顶！`,
  '#04': (n) => `买涨队强势点火【${n}】！干饭大军秒集结一路狂飙！`,
  '#05': (n) => `满杯能量买涨【${n}】！买涨队全员火力爆棚直冲顶线！`,
  '#06': (n) => `热辣买涨【${n}】！买涨队铁粉觉醒爆发超强烈焰能量！`,
  '#07': (n) => `满马力冲刺【${n}】！买涨队引擎轰鸣一路高歌猛进！`,
  '#08': (n) => `蓄力五连击【${n}】！买涨队强势反攻势必要逆袭冲顶！`,
  '#09': (n) => `高调买涨【${n}】！买涨队欢呼拉满人气直接起飞！`,
  '#10': (n) => `双倍燃料注入【${n}】！买涨队火力全开直线冲刺！`,
  '#11': (n) => `全员集结买涨【${n}】！买涨队合力猛冲誓要突破顶线！`,
  '#12': (n) => `燃曲BGM响起！【${n}】买涨队满格能量全速向上冲刺！`,
};

const STOCK_AMBIENT_BEAR_REPLIES: Readonly<Record<string, TrackReplyBuilder>> = {
  '#01': (n) => `买跌队集合！扣2买跌！【${n}】买跌队疾风出击强力反击！`,
  '#02': (n) => `买跌队突袭【${n}】！强力疾风席卷全场，买跌队火力全开！`,
  '#03': (n) => `降温警报拉响！【${n}】遭遇买跌队突袭猛烈压制节奏！`,
  '#04': (n) => `疾风技能触发！【${n}】买跌队顺势发力，赛场瞬间降温！`,
  '#05': (n) => `冷静反击【${n}】！买跌队重拳出击，稳稳压住买涨队势头！`,
  '#06': (n) => `极寒结界展开！【${n}】买跌队集结全力向下压制！`,
  '#07': (n) => `刹车信号拉响！【${n}】遭遇买跌队精准拦截顺势压制！`,
  '#08': (n) => `大意了没有闪！【${n}】买跌队极速突袭直逼下方防线！`,
  '#09': (n) => `疾风暴雪预警！【${n}】买跌队进场强力压制全场！`,
  '#10': (n) => `逆风寒流来袭！【${n}】买跌队出手牢牢按住买涨队势头！`,
  '#11': (n) => `强压阵法启动！【${n}】买跌队乘势主导全场节奏！`,
  '#12': (n) => `买跌突袭上线！【${n}】遭遇买跌队反击能量快速回落！`,
};

const STOCK_AMBIENT_MOUNTAIN_REPLIES: Readonly<Record<string, TrackReplyBuilder>> = {
  '#01': (n) => `在【${n}】冲太猛喜提黄袍加身！快猛戳屏幕点赞加速脱袍返场！`,
  '#02': (n) => `在【${n}】手滑穿上黄袍送外卖！狂点红心每赞减 2 秒，火速返场！`,
  '#03': (n) => `在【${n}】操作过热转行送外卖啦！猛点屏幕加速收工，免费补分再战！`,
  '#04': (n) => `在【${n}】翻车自己上阵送外卖！快点点赞缩短冷却，重整旗鼓再出发！`,
  '#05': (n) => `在【${n}】翻车喜提黄袍加身！猛戳红心加速返场，系统补分继续冲！`,
  '#06': (n) => `在【${n}】吃嗨了穿黄袍跑单去啦！点点赞每下减 2 秒冷却，满血脱袍回场！`,
  '#07': (n) => `在【${n}】翻车暂穿黄袍送两单！狂戳屏幕点赞减 CD，领免费补分再开团！`,
  '#08': (n) => `在【${n}】大意没闪黄袍加身！猛点红心读秒复活，马上重回红绿赛场！`,
  '#09': (n) => `在【${n}】顶风冒雪黄袍加身送外卖！快戳屏幕点赞加速收工，补满火力再战！`,
  '#10': (n) => `在【${n}】骑上电驴黄袍加身！猛点红心减冷却，立刻脱袍重返赛场！`,
  '#11': (n) => `在【${n}】卡关先穿黄袍送两单！狂点屏幕减 CD，免费补分火速返场！`,
  '#12': (n) => `在【${n}】暂穿黄袍送外卖！猛戳红心加速收工，补分重夺快乐局！`,
};

const SAFE_FALLBACK_REPLY =
  `免关注直接玩！首次发弹幕送1000分 · 扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM} · 扣 积分 查分`;
const SAFE_FALLBACK_TOPIC_LABEL = '公屏互动';

/**
 * Sanitizes any viewer nickname for Layer-1 stage OCR compliance.
 */
export function sanitizeAutoReplyNickname(raw: string | undefined | null): string {
  const safeDefault = containsForbiddenStageText(DEFAULT_ANONYMOUS_NAME)
    ? SAFE_ANONYMOUS_PLAYER_NAME
    : DEFAULT_ANONYMOUS_NAME;
  const base = sanitizeDisplayName(raw, safeDefault);
  if (!containsForbiddenStageText(base)) return base;
  const scrubbed = base.replace(STAGE_FORBIDDEN_SCRUB_RE, '').replace(/\s+/g, ' ').trim();
  if (scrubbed && !containsForbiddenStageText(scrubbed)) {
    return scrubbed;
  }
  return safeDefault;
}

/**
 * Defense-in-depth Layer-1 stage compliance guard: guarantees ZERO forbidden words
 * ever enter `replyText` or `topicLabel`.
 */
export function guardAutoReplyCopy(text: string, fallback = SAFE_FALLBACK_REPLY): string {
  if (typeof text === 'string' && text.trim() && !containsForbiddenStageText(text)) {
    return text;
  }
  return containsForbiddenStageText(fallback) ? SAFE_FALLBACK_REPLY : fallback;
}

function sanitizeSafeGiftLabel(rawGiftName: string | undefined | null, count = 1): string {
  const raw = typeof rawGiftName === 'string' ? rawGiftName.trim() : '';
  const known = raw ? lookupKnownGift(raw) : undefined;
  let baseName = known?.name ?? '';

  if (!baseName && raw && !containsForbiddenStageText(raw)) {
    const cleaned = sanitizeChatText(raw, 10);
    if (cleaned && !cleaned.includes('[已过滤]') && !containsForbiddenStageText(cleaned)) {
      baseName = cleaned;
    }
  }

  if (!baseName || containsForbiddenStageText(baseName)) {
    baseName = '神秘好礼';
  }

  const safeCount = Number.isFinite(count) ? Math.max(1, Math.min(9999, Math.floor(count))) : 1;
  return safeCount > 1 ? `${baseName}×${safeCount}` : baseName;
}

function formatSafeScoreNumber(score: number): string {
  const rounded = Number.isFinite(score) ? Math.round(score) : 1_000;
  const abs = Math.abs(rounded);
  const sign = rounded < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  }
  return `${sign}${abs.toLocaleString('en-US')}`;
}

function countVisibleConversationalChars(norm: string): number {
  const stripped = norm.replace(/[\s\p{P}\p{S}]/gu, '');
  return Array.from(stripped).length;
}

function clampPct(pct: number | undefined, fallback = 50): number {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return fallback;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export interface ChatAutoReplyContext {
  userId: string;
  nickname: string;
  avatarUrl?: string;
  /** Raw untrusted viewer chat text — used ONLY for local regex intent matching, NEVER echoed! */
  rawText: string;
  parsedCommand?: ParsedCommand | null;
  stock: StockDefinition;
  orderFlow?: Pick<OrderFlowTelemetry, 'buyRatioPct' | 'sellRatioPct'>;
  isBot: boolean;
  bypassThrottle?: boolean;
  now: number;
}

export interface ScoreCheckReplyContext {
  userId: string;
  nickname: string;
  avatarUrl?: string;
  totalScore: number;
  roundRoi: number;
  rank: number;
  isBot: boolean;
  bypassThrottle?: boolean;
  now: number;
}

export interface GiftThanksReplyContext {
  userId: string;
  nickname: string;
  avatarUrl?: string;
  giftName: string;
  count: number;
  tier: GiftTier;
  diamondValue: number;
  orderMultiplierLabel?: string;
  isBot: boolean;
  bypassThrottle?: boolean;
  now: number;
}

export interface AmbientStandoutReplyContext {
  kind: 'BIG_TRADE' | 'MOUNTAIN_WIPE';
  side?: PositionSide;
  userId: string;
  nickname: string;
  avatarUrl?: string;
  stock: StockDefinition;
  isBot: boolean;
  now: number;
}

/**
 * Pure intent classifier for viewer chat messages.
 * Returns `null` for pure non-conversational gameplay hotkeys (`1`/`2`/`3`/`查`/`复活`/`投1`, etc.)
 * and NEVER echoes `rawText`.
 */
export function classifyViewerChatTopic(
  rawText: string,
  parsedCommand?: ParsedCommand | null
): AutoReplyTopic | null {
  if (typeof rawText !== 'string') return null;
  const norm = stripInvisibleChars(rawText).normalize('NFKC').trim();
  if (!norm) return null;

  // `查` (QUERY) is handled by dedicated buildScoreCheckReply so it includes live score & rank
  if (parsedCommand?.type === 'QUERY') {
    return null;
  }

  // Specific high-signal conversational intents take priority (even if parser also spotted a keyword like `救命` or `看涨`)
  if (HOW_TO_PLAY_RE.test(norm)) {
    return 'HOW_TO_PLAY';
  }
  if (ROAST_BOSS_RE.test(norm)) {
    return 'ROAST_BOSS';
  }
  if (MOUNTAIN_SOS_RE.test(norm)) {
    return 'MOUNTAIN_SOS';
  }
  if (BULL_CALL_RE.test(norm)) {
    return 'BULL_CALL';
  }
  if (BEAR_CALL_RE.test(norm)) {
    return 'BEAR_CALL';
  }

  // If parser matched a non-CHEER gameplay command (`1`, `2`, `3`, `落袋`, `复活`, `返场`, `投1`, `10倍`, etc.),
  // do NOT treat bare commands as HYPE_BANTER unless the viewer wrote a genuinely conversational sentence.
  if (parsedCommand && parsedCommand.type !== 'CHEER') {
    return null;
  }

  // Fallback `HYPE_BANTER` for any other non-empty chat comment or cheer with >= 2 visible chars
  if (countVisibleConversationalChars(norm) >= 2) {
    return 'HYPE_BANTER';
  }

  return null;
}

/**
 * Stateful, rate-limited, stock-aware Smart Auto-Reply Engine.
 * Guarantees 100% green-label stage copy (zero raw viewer text echo) and smooth anti-strobe pacing.
 */
export class CommentAutoResponder {
  private seq = 0;
  private variantCursor = 0;
  private lastAnyReplyAt = 0;
  private lastHumanReplyAt = 0;
  private lastDirectReplyAt = 0;
  private readonly userLastReplyAt = new Map<string, number>();

  reset(): void {
    this.lastAnyReplyAt = 0;
    this.lastHumanReplyAt = 0;
    this.lastDirectReplyAt = 0;
    this.userLastReplyAt.clear();
  }

  clearBotTimestamps(purgedUserIds?: ReadonlySet<string>): void {
    if (purgedUserIds) {
      for (const id of purgedUserIds) {
        this.userLastReplyAt.delete(id);
      }
    }
    for (const key of this.userLastReplyAt.keys()) {
      if (key.startsWith('bot:') || key.startsWith('sim_bot_')) {
        this.userLastReplyAt.delete(key);
      }
    }
    if (this.lastHumanReplyAt === 0) {
      this.lastAnyReplyAt = 0;
      this.lastDirectReplyAt = 0;
    } else {
      this.lastAnyReplyAt = this.lastHumanReplyAt;
    }
  }

  /**
   * Evaluates a viewer chat comment and returns a compliant `AutoReplyItem` if intent matches
   * and anti-strobe surge rate limits allow it.
   */
  respondToChat(ctx: ChatAutoReplyContext): AutoReplyItem | null {
    // Keep bot hotkey cheers ('666', '稳了') from stealing the 5.5s bot card slot from realistic demo comments
    if (ctx.isBot && ctx.parsedCommand?.type === 'CHEER') {
      return null;
    }

    const topic = classifyViewerChatTopic(ctx.rawText, ctx.parsedCommand);
    if (!topic) return null;

    if (!this.canEmit(topic, ctx.userId, ctx.isBot, ctx.now, Boolean(ctx.bypassThrottle))) {
      return null;
    }

    const { topicLabel, replyText, accent } = this.buildTopicPayload(
      topic,
      ctx.stock,
      ctx.orderFlow
    );

    return this.commitItem({
      userId: ctx.userId,
      nickname: ctx.nickname,
      avatarUrl: ctx.avatarUrl,
      topic,
      topicLabel,
      replyText,
      accent,
      timestamp: ctx.now,
      isBot: ctx.isBot,
      isDirect: true,
    });
  }

  /**
   * Generates a `SCORE_CHECK` (`战绩播报`) reply when a viewer sends `查`/`积分` (`QUERY`).
   */
  respondToScoreCheck(ctx: ScoreCheckReplyContext): AutoReplyItem | null {
    const topic: AutoReplyTopic = 'SCORE_CHECK';
    if (!this.canEmit(topic, ctx.userId, ctx.isBot, ctx.now, Boolean(ctx.bypassThrottle))) {
      return null;
    }

    const shortId = formatShortViewerId(ctx.userId);
    const scoreStr = formatSafeScoreNumber(ctx.totalScore);
    const roiPct = Number.isFinite(ctx.roundRoi) ? Math.round(ctx.roundRoi * 100) : 0;
    const rankNum = Number.isFinite(ctx.rank) ? Math.max(1, Math.min(9999, Math.floor(ctx.rank))) : 1;

    const tail =
      rankNum <= 3 && roiPct > 0 ? '高居前列，稳住榜首节奏！' : '稳住节奏继续冲榜！';
    const candidate = `实时战绩 [ID:${shortId}]：当前 ${scoreStr} 分 · 排全场第 #${rankNum}，${tail}`;

    return this.commitItem({
      userId: ctx.userId,
      nickname: ctx.nickname,
      avatarUrl: ctx.avatarUrl,
      topic,
      topicLabel: TOPIC_LABELS.SCORE_CHECK,
      replyText: guardAutoReplyCopy(
        candidate,
        `实时战绩 [ID:${shortId}]：当前 1,000 分 · 排全场第 #1，稳住节奏！`
      ),
      accent: 'cyan',
      timestamp: ctx.now,
      isBot: ctx.isBot,
      isDirect: true,
    });
  }

  /**
   * Generates a `GIFT_THANKS` (`火力支援`) reply for non-MICRO gifts (`diamondValue >= 10`)
   * or MICRO gifts when the auto-reply card has been quiet for `> 6s`.
   */
  respondToGift(ctx: GiftThanksReplyContext): AutoReplyItem | null {
    const roomQuietForMicro =
      this.lastAnyReplyAt === 0 ||
      ctx.now - this.lastAnyReplyAt > AUTO_REPLY_THROTTLE.MICRO_GIFT_QUIET_MS;
    const qualifies =
      ctx.tier !== 'MICRO' || ctx.diamondValue >= 10 || roomQuietForMicro;
    if (!qualifies) return null;

    const topic: AutoReplyTopic = 'GIFT_THANKS';
    if (!this.canEmit(topic, ctx.userId, ctx.isBot, ctx.now, Boolean(ctx.bypassThrottle))) {
      return null;
    }

    const safeGift = sanitizeSafeGiftLabel(ctx.giftName, ctx.count);
    const multText =
      ctx.orderMultiplierLabel && !containsForbiddenStageText(ctx.orderMultiplierLabel)
        ? `${ctx.orderMultiplierLabel}助威`
        : '强力助威';
    const candidate = `感谢送出【${safeGift}】强力助阵！已化作${multText}直冲能量波！`;

    return this.commitItem({
      userId: ctx.userId,
      nickname: ctx.nickname,
      avatarUrl: ctx.avatarUrl,
      topic,
      topicLabel: TOPIC_LABELS.GIFT_THANKS,
      replyText: guardAutoReplyCopy(
        candidate,
        '感谢送出好礼强力助阵！已化作强力助威直冲能量波！'
      ),
      accent: 'gold',
      timestamp: ctx.now,
      isBot: ctx.isBot,
      isDirect: true,
    });
  }

  /**
   * Ambient standout trade (`1`/`2` big order) or mountain wipe commentary —
   * ONLY triggers when no chat/query/gift reply happened in the last `5000ms`!
   */
  respondToAmbientStandout(ctx: AmbientStandoutReplyContext): AutoReplyItem | null {
    if (
      this.lastDirectReplyAt > 0 &&
      ctx.now - this.lastDirectReplyAt < AUTO_REPLY_THROTTLE.AMBIENT_QUIET_MS
    ) {
      return null;
    }
    if (
      this.lastAnyReplyAt > 0 &&
      ctx.now - this.lastAnyReplyAt < AUTO_REPLY_THROTTLE.AMBIENT_QUIET_MS
    ) {
      return null;
    }

    const topic: AutoReplyTopic =
      ctx.kind === 'MOUNTAIN_WIPE'
        ? 'MOUNTAIN_SOS'
        : ctx.side === 'SHORT'
          ? 'BEAR_CALL'
          : 'BULL_CALL';

    if (!this.canEmit(topic, ctx.userId, ctx.isBot, ctx.now, false)) {
      return null;
    }

    const stockCode = ctx.stock.code;
    const aligned = isCatalogStockAligned(ctx.stock);
    const safeStockName = guardAutoReplyCopy(ctx.stock.name, '当前热力赛场');

    let topicLabel: string;
    let replyText: string;
    let accent: AutoReplyItem['accent'];

    if (ctx.kind === 'MOUNTAIN_WIPE') {
      topicLabel = '黄袍加身';
      accent = 'gold';
      const builder = aligned ? STOCK_AMBIENT_MOUNTAIN_REPLIES[stockCode] : undefined;
      replyText =
        (builder ? builder(safeStockName) : undefined) ??
        `在【${safeStockName}】喜提黄袍加身送外卖！快猛戳屏幕点赞加速脱袍返场！`;
    } else if (ctx.side === 'SHORT') {
      topicLabel = '买跌队';
      accent = 'bear';
      const builder = aligned ? STOCK_AMBIENT_BEAR_REPLIES[stockCode] : undefined;
      replyText =
        (builder ? builder(safeStockName) : undefined) ??
        `买跌队集合！扣2买跌！【${safeStockName}】买跌队火力全开强势反击！`;
    } else {
      topicLabel = '买涨队';
      accent = 'bull';
      const builder = aligned ? STOCK_AMBIENT_BULL_REPLIES[stockCode] : undefined;
      replyText =
        (builder ? builder(safeStockName) : undefined) ??
        `买涨队点火！扣1买涨！【${safeStockName}】买涨队士气直接拉满！`;
    }

    return this.commitItem({
      userId: ctx.userId,
      nickname: ctx.nickname,
      avatarUrl: ctx.avatarUrl,
      topic,
      topicLabel,
      replyText,
      accent,
      timestamp: ctx.now,
      isBot: ctx.isBot,
      isDirect: false,
    });
  }

  private buildTopicPayload(
    topic: AutoReplyTopic,
    stock: StockDefinition,
    orderFlow?: Pick<OrderFlowTelemetry, 'buyRatioPct' | 'sellRatioPct'>
  ): {
    topicLabel: string;
    replyText: string;
    accent: AutoReplyItem['accent'];
  } {
    const idx = this.nextVariantIndex();

    switch (topic) {
      case 'HOW_TO_PLAY': {
        return {
          topicLabel: TOPIC_LABELS.HOW_TO_PLAY,
          replyText: HOW_TO_PLAY_REPLIES[idx % HOW_TO_PLAY_REPLIES.length],
          accent: 'cyan',
        };
      }

      case 'ROAST_BOSS': {
        const safeStockName = guardAutoReplyCopy(stock.name, '当前热力赛场');
        const stockTailored = isCatalogStockAligned(stock)
          ? STOCK_ROAST_BOSS_REPLIES[stock.code]?.map((build) => build(safeStockName))
          : undefined;
        const pool =
          stockTailored && stockTailored.length > 0
            ? [...stockTailored, ...GENERAL_ROAST_BOSS_REPLIES]
            : GENERAL_ROAST_BOSS_REPLIES;
        return {
          topicLabel: TOPIC_LABELS.ROAST_BOSS,
          replyText: pool[idx % pool.length],
          accent: 'gold',
        };
      }

      case 'MOUNTAIN_SOS': {
        return {
          topicLabel: TOPIC_LABELS.MOUNTAIN_SOS,
          replyText: MOUNTAIN_SOS_REPLIES[idx % MOUNTAIN_SOS_REPLIES.length],
          accent: 'cyan',
        };
      }

      case 'BULL_CALL': {
        const buyPct = clampPct(orderFlow?.buyRatioPct, 50);
        const variants = [
          `买涨队点火！当前买涨热度 ${buyPct}%，扣「1/11」买涨，猛戳点赞充赞炮！`,
          `实时买涨热度占 ${buyPct}%！买涨队正在集结，扣「1/11」买涨合力冲高点！`,
          `买涨队能量 ${buyPct}% 蓄力中！看涨就扣「1/11」买涨，扣「3/33」${CLOSE_TERM}！`,
        ];
        return {
          topicLabel: TOPIC_LABELS.BULL_CALL,
          replyText: variants[idx % variants.length],
          accent: 'bull',
        };
      }

      case 'BEAR_CALL': {
        const sellPct = clampPct(
          orderFlow?.sellRatioPct,
          100 - clampPct(orderFlow?.buyRatioPct, 50)
        );
        const variants = [
          `买跌队集合！当前买跌热度 ${sellPct}%，扣「2/22」买跌，猛戳点赞充赞炮！`,
          `实时买跌热度达 ${sellPct}%！买跌队气势正盛，扣「2/22」买跌主导节奏！`,
          `买跌队能量 ${sellPct}% 正在发力！看跌就扣「2/22」买跌，扣「3/33」${CLOSE_TERM}！`,
        ];
        return {
          topicLabel: TOPIC_LABELS.BEAR_CALL,
          replyText: variants[idx % variants.length],
          accent: 'bear',
        };
      }

      case 'HYPE_BANTER':
      default: {
        const safeStockName = guardAutoReplyCopy(stock.name, '当前热力赛场');
        const stockLines = isCatalogStockAligned(stock)
          ? STOCK_HYPE_BANTER_REPLIES[stock.code]?.map((build) => build(safeStockName))
          : undefined;
        const fallbackLine = `公屏互动热度拉满！【${safeStockName}】红绿对决正酣，扣 1/11 买涨 · 2/22 买跌 · 3/33 ${CLOSE_TERM}！`;
        const picked =
          stockLines && stockLines.length > 0
            ? stockLines[idx % stockLines.length]
            : fallbackLine;
        return {
          topicLabel: TOPIC_LABELS.HYPE_BANTER,
          replyText: picked,
          accent: 'gold',
        };
      }
    }
  }

  private canEmit(
    topic: AutoReplyTopic,
    userId: string,
    isBot: boolean,
    now: number,
    bypassThrottle: boolean
  ): boolean {
    if (bypassThrottle) return true;

    if (isBot) {
      // Bots have a 15000ms global gap AND can NEVER overwrite a human reply < 8000ms old
      if (this.lastAnyReplyAt > 0 && now - this.lastAnyReplyAt < AUTO_REPLY_THROTTLE.BOT_GLOBAL_MS) {
        return false;
      }
      if (
        this.lastHumanReplyAt > 0 &&
        now - this.lastHumanReplyAt < AUTO_REPLY_THROTTLE.BOT_HUMAN_PROTECT_MS
      ) {
        return false;
      }
      const prevBotAt = this.userLastReplyAt.get(userId) ?? 0;
      if (prevBotAt > 0 && now - prevBotAt < AUTO_REPLY_THROTTLE.BOT_GLOBAL_MS) {
        return false;
      }
      return true;
    }

    // Human viewer (!isBot): checks against lastHumanReplyAt so humans ALWAYS preempt recent bot replies!
    const isHighPriority = HIGH_PRIORITY_TOPICS.has(topic);
    const minGlobalGap = isHighPriority
      ? AUTO_REPLY_THROTTLE.HIGH_PRIORITY_GLOBAL_MS
      : AUTO_REPLY_THROTTLE.STANDARD_HUMAN_GLOBAL_MS;
    const minUserGap = isHighPriority
      ? AUTO_REPLY_THROTTLE.HIGH_PRIORITY_USER_MS
      : AUTO_REPLY_THROTTLE.STANDARD_HUMAN_USER_MS;

    if (this.lastHumanReplyAt > 0 && now - this.lastHumanReplyAt < minGlobalGap) {
      return false;
    }

    const prevUserAt = this.userLastReplyAt.get(userId) ?? 0;
    if (prevUserAt > 0 && now - prevUserAt < minUserGap) {
      return false;
    }

    return true;
  }

  private commitItem(params: {
    userId: string;
    nickname: string;
    avatarUrl?: string;
    topic: AutoReplyTopic;
    topicLabel: string;
    replyText: string;
    accent: AutoReplyItem['accent'];
    timestamp: number;
    isBot: boolean;
    isDirect: boolean;
  }): AutoReplyItem {
    this.seq += 1;
    this.lastAnyReplyAt = Math.max(this.lastAnyReplyAt, params.timestamp);
    if (!params.isBot) {
      this.lastHumanReplyAt = Math.max(this.lastHumanReplyAt, params.timestamp);
    }
    if (params.isDirect) {
      this.lastDirectReplyAt = Math.max(this.lastDirectReplyAt, params.timestamp);
    }

    if (this.userLastReplyAt.has(params.userId)) {
      this.userLastReplyAt.delete(params.userId);
    } else if (this.userLastReplyAt.size >= 4_096) {
      const oldest = this.userLastReplyAt.keys().next().value;
      if (oldest !== undefined) {
        this.userLastReplyAt.delete(oldest);
      }
    }
    this.userLastReplyAt.set(params.userId, params.timestamp);

    const safeAvatarUrl = sanitizeHttpUrl(params.avatarUrl);

    return {
      id: `reply_${params.timestamp}_${this.seq}`,
      userId: params.userId,
      nickname: sanitizeAutoReplyNickname(params.nickname),
      ...(safeAvatarUrl ? { avatarUrl: safeAvatarUrl } : {}),
      topic: params.topic,
      topicLabel: guardAutoReplyCopy(params.topicLabel, SAFE_FALLBACK_TOPIC_LABEL),
      replyText: guardAutoReplyCopy(params.replyText, SAFE_FALLBACK_REPLY),
      timestamp: params.timestamp,
      accent: params.accent,
    };
  }

  private nextVariantIndex(): number {
    const curr = this.variantCursor;
    this.variantCursor = (this.variantCursor + 1) % 1_000_000;
    return curr;
  }
}
