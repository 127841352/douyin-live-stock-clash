import {
  ECONOMY,
  KNOWN_DOUYIN_GIFTS,
  type HostSimulatorUpdateRequest,
  type LiveEvent,
  type LiveUser,
  type RoundPhase,
  type SimulatorConfig,
  type SimulatorIntensity,
  type TraderState,
} from '@livestock/shared';
import type { GameSessionManager } from './gameSession.js';

export type BotArchetype =
  | 'MOMENTUM_CHASER'
  | 'CONTRARIAN_DIP_BUYER'
  | 'SHORT_BEAR_SNIPER'
  | 'LEVERAGE_DEGENERATE'
  | 'CALM_PROFIT_TAKER'
  | 'ROOFTOP_REVIVER';

/**
 * 104 unique 100% compliance-audited funny workplace/party/gamer nicknames.
 * Every single entry MUST pass `containsForbiddenStageText(nick) === false`
 * with ZERO financial/securities/stock/K-line terms.
 */
export const BOT_NICKNAME_POOL: readonly string[] = [
  '反画饼先锋',
  '改稿第八版',
  '工位摸鱼王',
  '发际线守卫',
  '早八受难人',
  '拼好饭盟主',
  '排位不投降',
  '相亲鉴饼师',
  '哈基米铲屎',
  '冰美式吨吨',
  '被窝钉子户',
  '前任吃瓜员',
  '周报文学家',
  '准点下班侠',
  '电音节奏师',
  '双谷冲锋侠',
  '闪电突刺侠',
  '深V逆袭王',
  '夜宵干饭王',
  '连击小能手',
  '上冲小仙女',
  '下压守护者',
  '格局打开哥',
  '稳健小能手',
  '黄袍外卖侠',
  '点赞小马达',
  '全糖奶茶控',
  '冰美式续命',
  '哈基米队长',
  '摸鱼含金量',
  '周末赖床王',
  '排位快乐风',
  '脆皮炸鸡控',
  '深夜吃瓜喵',
  '手机剩一电',
  '周一困成狗',
  '健身卡吃灰',
  '上冲先锋哥',
  '能量聚焦手',
  '中线突破喵',
  '阶梯冲锋手',
  '赛场拉锯王',
  '极寒突袭喵',
  '三谷腾飞手',
  '换队大师兄',
  '节奏老法师',
  '节奏大师姐',
  '顺风冲浪哥',
  '音浪跟随喵',
  '情绪冲浪手',
  '红方先锋官',
  '下压狙击喵',
  '冰封小能手',
  '冲锋小火箭',
  '暴走专业户',
  '躲避小机灵',
  '连胜不眨眼',
  '稳如老狗哥',
  '全火力冲锋',
  '满血返场王',
  '榜一预备军',
  '赛博街机手',
  '熬夜上分王',
  '夜猫游戏王',
  '能量雷达君',
  '防线铁盾哥',
  '顶线爆破手',
  '电音小诗人',
  '烈焰召唤师',
  '极寒冰霜喵',
  '早起喝美式',
  '夜宵小龙虾',
  '火锅上冲哥',
  '茶馆摸鱼客',
  '码农冲锋号',
  '打工人小周',
  '早茶干饭客',
  '肉夹馍上冲',
  '过早下压姐',
  '米粉节奏王',
  '热干面选手',
  '烧烤摊摊主',
  '奶茶加珍珠',
  '橘猫追激光',
  '柴犬冲锋王',
  '柯基短腿侠',
  '熊猫慢半拍',
  '狐狸战术师',
  '企鹅滑铁卢',
  '海豚冲浪手',
  '老鹰抓小鸡',
  '蜗牛冲刺手',
  '佛山无影手',
  '闪电手阿强',
  '淡定哥阿明',
  '果断姐小美',
  '快乐阿杰呀',
  '机智小丸子',
  '热情小太阳',
  '冷静冰激凌',
  '神秘蒙面侠',
  '星际冲锋手',
  '音浪节拍王',
  '电音小飞侠',
  '小心心批发',
  '棒棒糖战神',
  '墨镜酷盖哥',
  '跑车冲锋号',
];

/**
 * 100% compliant pure-game viewer chat comments emitted every ~6–8s in demo mode
 * so `/studio` immediately showcases the top-left AI auto-reply HUD.
 */
export const DEMO_VIEWER_COMMENTS: readonly string[] = [
  '这游戏怎么玩呀？',
  '老板画的大饼我一口不吃',
  '甲方又让改回第一版了',
  '上冲队冲呀！这波能量拉满！',
  '黄袍加身送外卖救命',
  '下压队压住！疾风反击来啦！',
  '工位带薪摸鱼看红绿对决太快乐了',
  '新来的看不懂求教教规则',
  '早八打工人全靠冰美式硬撑',
  '熬夜打游戏注意保卫发际线呀',
];

const ARCHETYPES: readonly BotArchetype[] = [
  'MOMENTUM_CHASER',
  'CONTRARIAN_DIP_BUYER',
  'SHORT_BEAR_SNIPER',
  'LEVERAGE_DEGENERATE',
  'CALM_PROFIT_TAKER',
  'ROOFTOP_REVIVER',
];

const INTENSITY_PRESETS: Record<
  SimulatorIntensity,
  { actionsPerTick: number; defaultTargetBots: number; likeChance: number }
> = {
  QUIET: { actionsPerTick: 0.3, defaultTargetBots: 25, likeChance: 0.08 },
  LIVELY: { actionsPerTick: 0.85, defaultTargetBots: 65, likeChance: 0.16 },
  FRENZY: { actionsPerTick: 1.65, defaultTargetBots: 120, likeChance: 0.28 },
  MEGA: { actionsPerTick: 2.8, defaultTargetBots: 200, likeChance: 0.4 },
};

const GIFT_TICK_CHANCE: Record<SimulatorConfig['giftFrequency'], number> = {
  OFF: 0,
  LOW: 0.018,
  MEDIUM: 0.045,
  HIGH: 0.095,
};

const ALLOWED_INTENSITIES = new Set<SimulatorIntensity>(['QUIET', 'LIVELY', 'FRENZY', 'MEGA']);
const ALLOWED_GIFT_FREQUENCIES = new Set<SimulatorConfig['giftFrequency']>([
  'OFF',
  'LOW',
  'MEDIUM',
  'HIGH',
]);

/** 100% compliant cheer messages (zero profanity/gambling/stock terms) */
const CHEER_MESSAGES = [
  '666',
  '起飞',
  '冲冲冲',
  '太刺激了',
  '绝了',
  '稳了',
  '冲顶',
  '深V',
  '逆转',
  '过山车',
] as const;

interface BotProfile {
  user: LiveUser;
  archetype: BotArchetype;
  /** True for a handful of demo spectator bots that test the follow-gate UX before clicking FOLLOW */
  pendingFollowDemo: boolean;
  triedBeforeFollow: boolean;
  followDemoAt: number;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export class CrowdSimulator {
  private readonly session: GameSessionManager;
  private readonly rng: () => number;
  private config: SimulatorConfig;
  private bots: BotProfile[] = [];
  private msgSeq = 0;
  private actionAccumulator = 0;
  private bootstrapped = false;
  private lastSeenPhase?: RoundPhase;
  private openingRushCursor = 0;
  private openingRushRemaining = 0;
  private demoCommentSeq = 0;
  private nextDemoCommentAt = 0;

  constructor(
    session: GameSessionManager,
    initialConfig?: Partial<SimulatorConfig>,
    rng: () => number = Math.random
  ) {
    this.session = session;
    this.rng = rng;
    this.config = {
      enabled: true,
      intensity: 'LIVELY',
      targetBotCount: 65,
      sentimentBias: 0.05,
      giftFrequency: 'LOW',
      leverageAppetite: 0.45,
    };
    if (initialConfig) {
      this.updateConfig(initialConfig);
    }
  }

  getConfig(): SimulatorConfig {
    return { ...this.config };
  }

  getBotCount(): number {
    return this.bots.length;
  }

  /**
   * Clears all internal bot profiles and scheduler cursors so toggling the simulator OFF
   * or entering live broadcast leaves zero stale bot state behind.
   */
  resetBots(): void {
    this.bots = [];
    this.actionAccumulator = 0;
    this.bootstrapped = false;
    this.lastSeenPhase = undefined;
    this.openingRushCursor = 0;
    this.openingRushRemaining = 0;
    this.demoCommentSeq = 0;
    this.nextDemoCommentAt = 0;
  }

  updateConfig(patch: HostSimulatorUpdateRequest): SimulatorConfig {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Simulator config payload must be an object');
    }

    if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') {
      throw new Error('enabled must be a boolean');
    }

    if (
      patch.intensity !== undefined &&
      (typeof patch.intensity !== 'string' || !ALLOWED_INTENSITIES.has(patch.intensity))
    ) {
      throw new Error(
        `Invalid simulator intensity: ${String(patch.intensity)} (allowed: QUIET, LIVELY, FRENZY, MEGA)`
      );
    }

    if (
      patch.giftFrequency !== undefined &&
      (typeof patch.giftFrequency !== 'string' ||
        !ALLOWED_GIFT_FREQUENCIES.has(patch.giftFrequency))
    ) {
      throw new Error(
        `Invalid simulator giftFrequency: ${String(patch.giftFrequency)} (allowed: OFF, LOW, MEDIUM, HIGH)`
      );
    }

    if (
      patch.targetBotCount !== undefined &&
      (typeof patch.targetBotCount !== 'number' || !Number.isFinite(patch.targetBotCount))
    ) {
      throw new Error('targetBotCount must be a finite number');
    }

    if (
      patch.sentimentBias !== undefined &&
      (typeof patch.sentimentBias !== 'number' || !Number.isFinite(patch.sentimentBias))
    ) {
      throw new Error('sentimentBias must be a finite number');
    }

    if (
      patch.leverageAppetite !== undefined &&
      (typeof patch.leverageAppetite !== 'number' || !Number.isFinite(patch.leverageAppetite))
    ) {
      throw new Error('leverageAppetite must be a finite number');
    }

    const nextIntensity = patch.intensity ?? this.config.intensity;
    const nextTargetBots =
      patch.targetBotCount !== undefined
        ? Math.round(clamp(patch.targetBotCount, 0, 250))
        : patch.intensity !== undefined
          ? INTENSITY_PRESETS[patch.intensity].defaultTargetBots
          : this.config.targetBotCount;

    this.config = {
      enabled: patch.enabled ?? this.config.enabled,
      intensity: nextIntensity,
      targetBotCount: nextTargetBots,
      sentimentBias:
        patch.sentimentBias !== undefined
          ? clamp(patch.sentimentBias, -1, 1)
          : this.config.sentimentBias,
      giftFrequency: patch.giftFrequency ?? this.config.giftFrequency,
      leverageAppetite:
        patch.leverageAppetite !== undefined
          ? clamp(patch.leverageAppetite, 0, 1)
          : this.config.leverageAppetite,
    };

    return this.getConfig();
  }

  /**
   * Instantly spawns 25 lively traders at startup (~72% immediately taking opening Bull/Bear
   * stances) plus a couple unfollowed spectator bots so both trading zones & follow-gate UX shine live.
   */
  bootstrap(now = Date.now(), initialCount = 25): void {
    if (this.bootstrapped || !this.config.enabled) return;
    this.bootstrapped = true;
    this.lastSeenPhase = this.session.currentPhase;

    const count = Math.min(initialCount, this.config.targetBotCount);
    const activeTarget = Math.round(count * 0.72);
    for (let i = 0; i < count; i++) {
      const bot = this.spawnOneBot(now, false);
      if (i < activeTarget && !bot.pendingFollowDemo) {
        this.emitOpeningTrade(bot, now + 1);
      }
    }

    // Emit an initial demo comment right after bootstrap so /studio immediately showcases AI auto-reply HUD
    this.emitDemoViewerComment(now + 2);
  }

  /**
   * Immediately aligns live simulated bots to `this.config.targetBotCount` (0..250):
   * - Excess bots are trimmed from both simulator pool and GameSession immediately.
   * - Deficit bots (up to 25 per call) are spawned immediately so custom small counts (1..10) show up at once.
   */
  syncBotsToTargetCount(now = Date.now()): { added: number; removed: number } {
    const target = Math.max(0, Math.round(this.config.targetBotCount));
    let removed = 0;
    let added = 0;

    if (this.bots.length > target) {
      const excess = this.bots.splice(target);
      removed = this.session.removeSimulatedBotsByIds(excess.map((b) => b.user.userId));
    }

    if (this.config.enabled && this.bots.length < target) {
      this.bootstrapped = true;
      this.lastSeenPhase = this.session.currentPhase;
      const toSpawn = Math.min(25, target - this.bots.length);
      const shouldOpen = this.session.currentPhase !== 'SETTLEMENT';
      const activeTarget = Math.round(toSpawn * 0.72);
      for (let i = 0; i < toSpawn; i++) {
        const bot = this.spawnOneBot(now, false);
        if (shouldOpen && i < activeTarget && !bot.pendingFollowDemo) {
          this.emitOpeningTrade(bot, now + 1);
        }
        added += 1;
      }
    }

    return { added, removed };
  }

  /**
   * Runs at 4Hz (250ms). Emits TA-aware LiveEvents reacting to the 12 TA patterns,
   * Mountain Cooldown like-reduction, Dual Like Cannons, follow-gate demos, and 7-tier gifts.
   */
  tick(now = Date.now()): void {
    if (!this.config.enabled || this.session.isPaused) return;

    if (!this.bootstrapped) {
      this.bootstrap(now);
      return;
    }

    // 0. Trim excess bots if targetBotCount was lowered below current pool size
    if (this.bots.length > this.config.targetBotCount) {
      const excess = this.bots.splice(Math.max(0, this.config.targetBotCount));
      this.session.removeSimulatedBotsByIds(excess.map((b) => b.user.userId));
    }

    const phase = this.session.currentPhase;
    if (phase !== this.lastSeenPhase) {
      this.lastSeenPhase = phase;
      if (phase === 'MORNING_SESSION' || phase === 'PRE_OPEN') {
        const activePool = Math.min(this.bots.length, this.config.targetBotCount);
        this.openingRushCursor = 0;
        this.openingRushRemaining = Math.round(activePool * 0.72);
      }
    }

    const preset = INTENSITY_PRESETS[this.config.intensity] ?? INTENSITY_PRESETS.LIVELY;

    // 1. Gradually populate bots up to targetBotCount
    if (this.bots.length < this.config.targetBotCount) {
      const spawnChance = this.bots.length < 30 ? 0.65 : 0.25;
      if (this.rng() < spawnChance) {
        const shouldOpenNow = phase !== 'SETTLEMENT' && this.rng() < 0.72;
        this.spawnOneBot(now, shouldOpenNow);
      }
    }

    if (this.bots.length === 0) return;

    // 1a. Drive unfollowed spectator demo bots: try `1` -> show follow-gate prompt -> click FOLLOW!
    if (phase !== 'SETTLEMENT') {
      for (const bot of this.bots) {
        if (!bot.pendingFollowDemo) continue;
        if (!bot.triedBeforeFollow && now >= bot.followDemoAt - 2_000) {
          bot.triedBeforeFollow = true;
          this.emitChat(bot, '1', now);
        } else if (now >= bot.followDemoAt) {
          bot.pendingFollowDemo = false;
          bot.user.followStatus = 1;
          this.dispatch(
            {
              type: 'FOLLOW',
              msgId: this.nextMsgId(now),
              source: 'simulator',
              timestamp: now,
              user: bot.user,
            },
            now
          );
          this.emitOpeningTrade(bot, now + 1);
        }
      }
    }

    // 1b. Spread opening-bell flat-bot deployment across ticks
    if (phase !== 'SETTLEMENT' && this.openingRushRemaining > 0) {
      const activePool = Math.min(this.bots.length, this.config.targetBotCount);
      let deployed = 0;
      while (
        deployed < 4 &&
        this.openingRushRemaining > 0 &&
        this.openingRushCursor < activePool
      ) {
        const bot = this.bots[this.openingRushCursor];
        this.openingRushCursor += 1;
        const trader = bot ? this.session.getTrader(bot.user.userId) : undefined;
        if (bot && !bot.pendingFollowDemo && trader && !trader.position && !trader.onRooftop) {
          this.emitOpeningTrade(bot, now);
          this.openingRushRemaining -= 1;
          deployed += 1;
        }
      }
      if (this.openingRushCursor >= activePool) {
        this.openingRushRemaining = 0;
      }
    }

    // 2. React to live TA patterns & market moves
    this.actionAccumulator += preset.actionsPerTick * (0.7 + this.rng() * 0.6);
    const maxActionsThisTick = Math.min(5, Math.floor(this.actionAccumulator));
    this.actionAccumulator -= maxActionsThisTick;

    for (let i = 0; i < maxActionsThisTick; i++) {
      const bot = this.pickRandomBot();
      if (!bot || bot.pendingFollowDemo) break;
      this.runBotBehavior(bot, now);
    }

    // 3. Dedicated Mountain Cooldown bot likes so `-2s/like` countdown visibly ticks down
    const activeBotsCount = Math.min(this.bots.length, this.config.targetBotCount);
    for (let attempt = 0; attempt < 2; attempt++) {
      const idx = Math.floor(this.rng() * activeBotsCount);
      const bot = this.bots[idx];
      if (!bot) continue;
      const trader = this.session.getTrader(bot.user.userId);
      if (trader?.onRooftop) {
        if (trader.cooldownUntil > 0 && now >= trader.cooldownUntil) {
          this.emitChat(bot, '返场', now);
        } else if (this.rng() < 0.6) {
          const likeBurst = 3 + Math.floor(this.rng() * 7);
          this.emitLike(bot, likeBurst, now);
        }
      }
    }

    // 4. Active camp like bursts feeding the Dual Bull/Bear Like Cannons
    if (phase !== 'SETTLEMENT' && this.rng() < preset.likeChance) {
      const bot = this.pickRandomBot();
      if (bot && !bot.pendingFollowDemo) {
        const count = 4 + Math.floor(this.rng() * 14);
        this.emitLike(bot, count, now);
      }
    }

    // 5. Occasional simulated gifts across tiers
    const giftChance = GIFT_TICK_CHANCE[this.config.giftFrequency] ?? 0;
    if (phase !== 'SETTLEMENT' && giftChance > 0 && this.rng() < giftChance) {
      const bot = this.pickRandomBot();
      if (bot && !bot.pendingFollowDemo) {
        this.emitSimulatedGift(bot, now);
      }
    }

    // 6. Rare organic follow / share events
    if (this.rng() < 0.015) {
      const bot = this.pickRandomBot();
      if (bot) {
        const isFollow = this.rng() < 0.65;
        this.dispatch(
          isFollow
            ? {
                type: 'FOLLOW',
                msgId: this.nextMsgId(now),
                source: 'simulator',
                timestamp: now,
                user: bot.user,
              }
            : {
                type: 'SHARE',
                msgId: this.nextMsgId(now),
                source: 'simulator',
                timestamp: now,
                user: bot.user,
              },
          now
        );
      }
    }

    // 7. Periodic realistic viewer chat comments (~every 6–8s) showcasing K-line top-left AI Auto-Reply HUD
    if (phase !== 'SETTLEMENT') {
      if (this.nextDemoCommentAt <= 0) {
        this.nextDemoCommentAt = now + 6_500;
      } else if (now >= this.nextDemoCommentAt) {
        this.emitDemoViewerComment(now);
      }
    }
  }

  private emitDemoViewerComment(now: number): void {
    const activePoolSize = Math.min(this.bots.length, this.config.targetBotCount);
    if (activePoolSize <= 0) return;

    let chosenBot: BotProfile | undefined;
    for (let offset = 0; offset < activePoolSize; offset++) {
      const candidate = this.bots[(this.demoCommentSeq + offset) % activePoolSize];
      if (candidate && !candidate.pendingFollowDemo) {
        chosenBot = candidate;
        break;
      }
    }
    if (!chosenBot) return;

    const comment =
      DEMO_VIEWER_COMMENTS[this.demoCommentSeq % DEMO_VIEWER_COMMENTS.length];
    this.demoCommentSeq += 1;
    // Deterministic 6.2s–7.8s cadence (zero interference with seeded market/bot RNG streams!)
    this.nextDemoCommentAt = now + 6_200 + ((this.demoCommentSeq * 530) % 1_600);
    this.emitChat(chosenBot, comment, now);
  }

  private spawnOneBot(now: number, autoOpenTrade = false): BotProfile {
    const idx = this.bots.length;
    const baseName = BOT_NICKNAME_POOL[idx % BOT_NICKNAME_POOL.length];
    const cycle = Math.floor(idx / BOT_NICKNAME_POOL.length);
    const nickname = cycle === 0 ? baseName : `${baseName.slice(0, 9)}${cycle + 1}`;
    const archetype = ARCHETYPES[idx % ARCHETYPES.length];

    // Designate ~8% of bots (idx 11, 23, 35...) to briefly showcase the unfollowed follow-gate UX
    const isFollowDemo = idx > 5 && idx % 12 === 11;
    const isFansclub = !isFollowDemo && this.rng() < 0.18;

    const bot: BotProfile = {
      user: {
        userId: `bot:sim_bot_${idx + 1}`,
        nickname,
        followStatus: isFollowDemo ? 0 : 1,
        fansClubLevel: isFansclub ? 1 + Math.floor(this.rng() * 8) : 0,
        fansClubStatus: isFansclub ? 1 : 0,
        payGrade: Math.floor(this.rng() * 35),
        isBot: true,
      },
      archetype,
      pendingFollowDemo: isFollowDemo,
      triedBeforeFollow: false,
      followDemoAt: now + 3_500 + Math.floor(this.rng() * 4_500),
    };

    this.bots.push(bot);

    this.dispatch(
      {
        type: 'ENTER',
        msgId: this.nextMsgId(now),
        source: 'simulator',
        timestamp: now,
        user: bot.user,
        enterAction: 1,
        currentViewerCount: Math.max(this.bots.length, this.session.traderCount + 1),
      },
      now
    );

    if (autoOpenTrade && !isFollowDemo) {
      this.emitOpeningTrade(bot, now + 1);
    }

    return bot;
  }

  private emitOpeningTrade(bot: BotProfile, now: number): void {
    const pattern = this.session.marketEngine.patternState;
    const taBoost =
      pattern.category === 'BULLISH' ? 0.14 : pattern.category === 'BEARISH' ? -0.14 : 0;

    const bullish =
      bot.archetype === 'SHORT_BEAR_SNIPER'
        ? this.rng() < 0.28 + this.config.sentimentBias * 0.25 + taBoost
        : this.rng() < 0.54 + this.config.sentimentBias * 0.25 + taBoost;

    const r = this.rng();
    const text = bullish
      ? r < 0.3
        ? '11'
        : r < 0.68
          ? '1'
          : '扣1'
      : r < 0.3
        ? '22'
        : r < 0.68
          ? '2'
          : '扣2';

    this.emitChat(bot, text, now);
  }

  private pickRandomBot(): BotProfile | undefined {
    const activePoolSize = Math.min(this.bots.length, this.config.targetBotCount);
    if (activePoolSize <= 0) return undefined;
    return this.bots[Math.floor(this.rng() * activePoolSize)];
  }

  private runBotBehavior(bot: BotProfile, now: number): void {
    const phase = this.session.currentPhase;
    const trader = this.session.getTrader(bot.user.userId);
    const market = this.session.marketEngine;

    // Settlement voting & clean cheering
    if (phase === 'SETTLEMENT') {
      if (this.rng() < 0.68) {
        const choice = 1 + Math.floor(this.rng() * 3);
        this.emitChat(bot, this.rng() < 0.5 ? `选${choice}` : `${choice}`, now);
      } else {
        const cheer = CHEER_MESSAGES[Math.floor(this.rng() * CHEER_MESSAGES.length)];
        this.emitChat(bot, cheer, now);
      }
      return;
    }

    if (!trader) return;

    if (trader.onRooftop) {
      if (trader.cooldownUntil > 0 && now >= trader.cooldownUntil) {
        this.emitChat(bot, '返场', now);
      } else {
        this.emitLike(bot, 4 + Math.floor(this.rng() * 8), now);
      }
      return;
    }

    // Live market + 12-pattern TA intelligence
    const changePct = market.changePct;
    const changeRatio = changePct / Math.max(0.05, market.stock.limitPct);
    const limitState = market.limitStatus.state;
    const pattern = market.patternState;
    const price = market.currentPrice;
    const candles = market.candles;
    const recentTrend =
      candles.length >= 2
        ? (price - candles[candles.length - 2].open) /
          Math.max(0.01, candles[candles.length - 2].open)
        : changePct;

    let activeEventDrift = 0;
    for (const ev of market.activeEvents) {
      activeEventDrift += ev.driftPct;
    }

    // Compute TA pattern reaction bias across all 12 standard TA patterns
    let taBias = 0;
    if (pattern.category === 'BULLISH') {
      if (pattern.signalJustTriggered || pattern.progress >= 0.58) {
        taBias = 0.45;
      } else if (
        (pattern.id === 'W_BOTTOM' ||
          pattern.id === 'GOLDEN_NEEDLE' ||
          pattern.id === 'DEEP_V_REVERSAL') &&
        pattern.progress < 0.36
      ) {
        taBias = -0.14; // Let trough form before dip-buyers pile in!
      } else {
        taBias = 0.2;
      }
    } else if (pattern.category === 'BEARISH') {
      if (pattern.signalJustTriggered || pattern.progress >= 0.58) {
        taBias = -0.45;
      } else if (
        (pattern.id === 'M_TOP' || pattern.id === 'UPPER_SHADOW_REJECT') &&
        pattern.progress < 0.36
      ) {
        taBias = 0.14;
      } else {
        taBias = -0.2;
      }
    } else {
      // BOX_CONSOLIDATION & SYMMETRICAL_TRIANGLE: bounce off support/resistance
      if (price <= pattern.supportPrice * 1.005) taBias = 0.32;
      else if (price >= pattern.resistancePrice * 0.995) taBias = -0.32;
    }

    const bias = clamp(
      this.config.sentimentBias * 0.45 + taBias * 0.55 + activeEventDrift * 4.5 + recentTrend * 5,
      -1,
      1
    );

    const pos = trader.position;

    switch (bot.archetype) {
      case 'CALM_PROFIT_TAKER': {
        if (pos) {
          if (pos.unrealizedRoi >= 0.14) {
            this.emitChat(bot, this.rng() < 0.5 ? '3' : '锁分', now);
            return;
          }
          if (pos.unrealizedRoi <= -0.1) {
            this.emitChat(bot, this.rng() < 0.5 ? '3' : '收', now);
            return;
          }
        }
        this.placeCleanDirectionalTrade(trader, bias >= 0 ? 'LONG' : 'SHORT', now);
        break;
      }

      case 'MOMENTUM_CHASER': {
        if (limitState === 'LIMIT_UP') {
          this.emitChat(bot, this.rng() < 0.5 ? '1' : '冲顶', now);
          return;
        }
        // Enthusiastically follow ASCENDING_TRIANGLE / BULL_STAIRCASE / DESCENDING_CHANNEL breakouts!
        if (
          pattern.signalJustTriggered &&
          (pattern.id === 'ASCENDING_TRIANGLE' ||
            pattern.id === 'BULL_STAIRCASE' ||
            pattern.id === 'W_BOTTOM' ||
            pattern.id === 'HEAD_SHOULDERS_BOTTOM')
        ) {
          this.emitChat(bot, this.rng() < 0.5 ? '1' : '11', now);
          return;
        }
        if (
          pattern.signalJustTriggered &&
          (pattern.id === 'DESCENDING_CHANNEL' ||
            pattern.id === 'M_TOP' ||
            pattern.id === 'HEAD_SHOULDERS_TOP')
        ) {
          this.emitChat(bot, this.rng() < 0.5 ? '2' : '22', now);
          return;
        }
        if (pos) {
          if (pos.side === 'LONG' && recentTrend < -0.012 && this.rng() < 0.55) {
            this.emitChat(bot, '2', now);
            return;
          }
          if (pos.side === 'SHORT' && recentTrend > 0.012 && this.rng() < 0.55) {
            this.emitChat(bot, '1', now);
            return;
          }
          if (pos.unrealizedRoi > 0.25 && this.rng() < 0.3) {
            this.emitChat(bot, '锁分', now);
            return;
          }
        }
        const goLong =
          recentTrend >= 0 ? this.rng() < 0.72 + bias * 0.2 : this.rng() < 0.35 + bias * 0.25;
        this.placeCleanDirectionalTrade(trader, goLong ? 'LONG' : 'SHORT', now);
        break;
      }

      case 'CONTRARIAN_DIP_BUYER': {
        // Loves GOLDEN_NEEDLE, DEEP_V_REVERSAL, W_BOTTOM troughs, and support touches!
        if (
          limitState === 'LIMIT_DOWN' ||
          ((pattern.id === 'GOLDEN_NEEDLE' ||
            pattern.id === 'DEEP_V_REVERSAL' ||
            pattern.id === 'W_BOTTOM') &&
            pattern.progress >= 0.38 &&
            pattern.progress <= 0.72) ||
          price <= pattern.supportPrice * 1.005
        ) {
          this.emitChat(bot, this.rng() < 0.6 ? '11' : '1', now);
          return;
        }
        if (pos && pos.side === 'LONG' && changeRatio > 0.55 && pos.unrealizedRoi > 0.14) {
          this.emitChat(bot, '3', now);
          return;
        }
        const goLong =
          changeRatio < -0.35
            ? true
            : changeRatio > 0.62
              ? false
              : this.rng() < 0.53 + bias * 0.22;
        this.placeCleanDirectionalTrade(trader, goLong ? 'LONG' : 'SHORT', now);
        break;
      }

      case 'SHORT_BEAR_SNIPER': {
        // Loves UPPER_SHADOW_REJECT, M_TOP, HEAD_SHOULDERS_TOP, and resistance rejections!
        if (
          limitState === 'LIMIT_UP' ||
          ((pattern.id === 'UPPER_SHADOW_REJECT' ||
            pattern.id === 'M_TOP' ||
            pattern.id === 'HEAD_SHOULDERS_TOP') &&
            pattern.progress >= 0.38) ||
          price >= pattern.resistancePrice * 0.995
        ) {
          this.emitChat(bot, this.rng() < 0.6 ? '22' : '2', now);
          return;
        }
        if (pos && pos.side === 'SHORT' && (changeRatio < -0.55 || pos.unrealizedRoi > 0.22)) {
          this.emitChat(bot, '3', now);
          return;
        }
        const goShort = changeRatio > 0.42 ? this.rng() < 0.72 : this.rng() < 0.56 - bias * 0.25;
        this.placeCleanDirectionalTrade(trader, goShort ? 'SHORT' : 'LONG', now);
        break;
      }

      case 'LEVERAGE_DEGENERATE': {
        if (pos && this.rng() < 0.22) {
          if (pos.unrealizedRoi > 0.32) {
            this.emitChat(bot, '锁分', now);
            return;
          }
          if (this.rng() < 0.4) {
            this.emitChat(bot, '掉头', now);
            return;
          }
        }
        const goLong = this.rng() < 0.52 + bias * 0.32;
        this.emitChat(bot, goLong ? '1' : '2', now);
        break;
      }

      case 'ROOFTOP_REVIVER': {
        if (pos && this.rng() < 0.35) {
          const cheer = CHEER_MESSAGES[Math.floor(this.rng() * CHEER_MESSAGES.length)];
          this.emitChat(bot, cheer, now);
          return;
        }
        if (this.rng() < 0.1) {
          this.emitChat(bot, '查', now);
          return;
        }
        if (pos && this.rng() < 0.22) {
          this.emitChat(bot, '3', now);
          return;
        }
        const goLong = this.rng() < 0.54 + bias * 0.26;
        this.placeCleanDirectionalTrade(trader, goLong ? 'LONG' : 'SHORT', now);
        break;
      }
    }
  }

  private placeCleanDirectionalTrade(
    trader: TraderState,
    side: 'LONG' | 'SHORT',
    now: number
  ): void {
    const bot = this.bots.find((b) => b.user.userId === trader.userId);
    if (!bot) return;

    if (
      trader.position &&
      trader.position.side === side &&
      (trader.cash < 50 || trader.position.margin >= ECONOMY.MAX_POSITION_MARGIN)
    ) {
      if (this.rng() < 0.35) {
        this.emitChat(bot, this.rng() < 0.5 ? '33' : '锁分', now);
      } else {
        const cheer = CHEER_MESSAGES[Math.floor(this.rng() * CHEER_MESSAGES.length)];
        this.emitChat(bot, cheer, now);
      }
      return;
    }

    const bullChoices = ['1', '11', '扣1', '扣11'] as const;
    const bearChoices = ['2', '22', '扣2', '扣22'] as const;
    const text =
      side === 'LONG'
        ? bullChoices[Math.floor(this.rng() * bullChoices.length)]
        : bearChoices[Math.floor(this.rng() * bearChoices.length)];

    this.emitChat(bot, text, now);
  }

  private emitSimulatedGift(bot: BotProfile, now: number): void {
    const r = this.rng();
    let pool = KNOWN_DOUYIN_GIFTS.filter((g) => g.tier === 'MICRO');
    let count = 1;

    if (r < 0.52) {
      pool = KNOWN_DOUYIN_GIFTS.filter((g) => g.tier === 'MICRO');
      count = this.rng() < 0.4 ? 5 : 1;
    } else if (r < 0.78) {
      pool = KNOWN_DOUYIN_GIFTS.filter((g) => g.tier === 'SMALL');
      count = 1;
    } else if (r < 0.91) {
      pool = KNOWN_DOUYIN_GIFTS.filter((g) => g.tier === 'MEDIUM');
      count = 1;
    } else if (r < 0.97) {
      pool = KNOWN_DOUYIN_GIFTS.filter((g) => g.tier === 'LARGE');
      count = 1;
    } else if (r < 0.992) {
      pool = KNOWN_DOUYIN_GIFTS.filter((g) => g.tier === 'WHALE');
      count = 1;
    } else {
      pool = KNOWN_DOUYIN_GIFTS.filter((g) => g.tier === 'EPIC' || g.tier === 'LEGENDARY');
      count = 1;
    }

    const gift = pool[Math.floor(this.rng() * pool.length)] ?? KNOWN_DOUYIN_GIFTS[0];
    this.dispatch(
      {
        type: 'GIFT',
        msgId: this.nextMsgId(now),
        source: 'simulator',
        timestamp: now,
        user: bot.user,
        giftId: `sim_gift_${gift.name}`,
        giftName: gift.name,
        count,
        diamondCount: gift.diamonds,
        totalDiamonds: gift.diamonds * count,
      },
      now
    );
  }

  private emitChat(bot: BotProfile, content: string, now: number): void {
    this.dispatch(
      {
        type: 'CHAT',
        msgId: this.nextMsgId(now),
        source: 'simulator',
        timestamp: now,
        user: bot.user,
        content,
      },
      now
    );
  }

  private emitLike(bot: BotProfile, count: number, now: number): void {
    this.dispatch(
      {
        type: 'LIKE',
        msgId: this.nextMsgId(now),
        source: 'simulator',
        timestamp: now,
        user: bot.user,
        count,
      },
      now
    );
  }

  private dispatch(event: LiveEvent, now: number): void {
    this.session.handleLiveEvent(event, now);
  }

  private nextMsgId(now: number): string {
    this.msgSeq += 1;
    return `sim_${now}_${this.msgSeq}`;
  }
}
