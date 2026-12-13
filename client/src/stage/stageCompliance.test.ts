import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ANONYMOUS_NAME,
  MARKET_EVENT_TEMPLATES,
  STOCK_CATALOG,
  containsForbiddenStageText,
  type AutoReplyItem,
  type GameStateSnapshot,
  type TraderState,
} from '@livestock/shared';
import { SOUND_COOLDOWNS_MS, StageAudioEngine } from './audioEngine';
import {
  KLINE_GUIDE_GIFT_LINE,
  KLINE_GUIDE_LIKE_LINE,
  KLINE_HUD_IDLE_PROMPT,
  KLINE_HUD_REPLY_TTL_MS,
  KLINE_HUD_SAFE_REPLY_FALLBACK,
  KLINE_HUD_SCORE_TTL_MS,
  KLINE_HUD_TYPEWRITER_CHAR_MS,
  KLineGiftLikeGuideHud,
  KLineTopLeftHud,
  formatShortAutoReply,
  formatStandoutFeedLine,
  isAutoReplyFresh,
  pickStandoutTradeFeed,
  resolveActiveAutoReply,
  resolveClashPulseSummary,
  resolveHudViewerShortId,
  resolveIdleHudBody,
  sanitizeHudCopy,
  sanitizeHudNickname,
} from './components/KLineTopLeftHud';
import {
  EVENT_BANNER_CURSOR_TAIL_MS,
  EVENT_BANNER_TYPEWRITER_MS,
  computeBannerTypewriterState,
} from './klineEventVfx';
import {
  formatCompactScore,
  formatCountdown,
  formatPoints,
  formatPrice,
  formatSignedPct,
  truncateName,
} from './formatters';
import {
  CommentatorNewsDock,
  ENTER_WELCOME_THROTTLE_MS,
  GiftBannerCard,
  WELCOME_TOAST_TTL_MS,
  applyWelcomeToastEffect,
  buildLiveCommentary,
  formatDockEventHeadline,
  getCannonRibbonBottomClass,
  getGiftBannerTierRank,
  getGiftTierBadge,
  shouldReplaceGiftBanner,
  type WelcomeToastState,
} from './components/EventAndGiftBanners';
import { diagnoseVolumePriceRegime } from './klineGeometry';
import {
  ACTOR_BASE_LERP,
  ACTOR_REAL_VIEWER_ZONE_DASH_LERP,
  ACTOR_ZONE_DASH_DURATION_MS,
  AVATAR_ERROR_RETRY_TTL_MS,
  CAMP_AMBIENT_PARTICLE_COUNT,
  CAMP_AVATAR_CAP,
  CAMP_LED_COUNT,
  CASH_AVATAR_CAP,
  MAX_CAMP_SWEEPS,
  MAX_FLOOR_BEAMS,
  MAX_FLOOR_RINGS,
  MAX_FLOOR_SWEEPS,
  buildFloorRoundKey,
  computeActorMoveLerp,
  computeBubblePriority,
  getOrLoadCachedAvatar,
  isQueryBubble,
  normalizeBubbleKey,
  pushBounded,
  resolveCampVfxActivation,
  selectZoneVisibleTraders,
  type AvatarCacheEntry,
} from './TradingFloorCanvas';
import { IDLE_FEVER_PULSE } from './audioEngine';
import {
  NEEDLE_EXTEND_SHADOW_PCT,
  NEEDLE_SNAPBACK_RECOIL_PCT,
  buildKlineRoundKey,
  getTrendChipStyle,
  stepActiveNeedleWick,
} from './KLineCanvas';
import {
  PATTERN_APPEAR_STAMP_DURATION_MS,
  PATTERN_FAIL_MAX_SHARDS,
  PATTERN_FAIL_MIN_SHARDS,
  PATTERN_OUTCOME_DURATION_MS,
  PATTERN_SUCCESS_SPARKLE_COUNT,
  buildPatternShatterShards,
  buildPatternSuccessSparkles,
  createPatternOutcomeVfx,
  drawPatternAppearLockStamp,
  formatPatternAppearStampLabel,
  formatPatternOutcomeTexts,
  resolvePatternOutcomeTransition,
  stepAndDrawPatternOutcomeVfx,
} from './klineVfxExtras';
import {
  SURGE_ZOOM_BADGE_DOWN,
  SURGE_ZOOM_BADGE_UP,
  SURGE_ZOOM_HOLD_BREATH_AMP,
  SURGE_ZOOM_MIN_VISIBLE_BARS,
  SURGE_ZOOM_TARGET_SCALE,
} from './klineSurgeZoom';
import {
  SETTLEMENT_MUSIC_DELAY_MS,
  STAGE_BGM_PILL_DOWN_PREFIX,
  STAGE_BGM_PILL_UP_PREFIX,
  STAGE_BOTTOM_CMD_CLOSE,
  STAGE_BOTTOM_CMD_LONG,
  STAGE_BOTTOM_CMD_QUERY,
  STAGE_BOTTOM_CMD_SHORT,
  STAGE_BOTTOM_LIKE_CTA,
  STAGE_BOTTOM_RULES_NOTE,
  STAGE_BOTTOM_RULES_ROW2,
  STAGE_BOTTOM_RULES_ROW3,
  STAGE_ONBOARDING_STEPS,
  STAGE_STEP_ROTATE_MS,
  STAGE_TOP_GAME_RULES,
  STAGE_TOP_GAME_RULES_DETAIL,
  STAGE_TOP_GAME_TAG,
  StageBottomCommandCard,
  StageBottomStepGuide,
  StageTopGameRulesBar,
  getKLineIntroContainerStyle,
  isReplayIntroEffect,
  resolveSettlementFeverTheme,
} from './StageApp';
import { STAGE_HEADER_BRAND_LABEL, StockHeader } from './components/StockHeader';
import { PowerAndHypeBar } from './components/PowerAndHypeBar';
import { VerticalTop5Ribbon } from './components/LeaderboardPanel';
import {
  IDLE_ROUND_INTRO_VISIBILITY,
  ROUND_INTRO_STAGE_ORDER,
  computeRoundIntroTimeline,
} from './components/RoundIntroSequence';
import { SETTLEMENT_REVEAL_TIMING_MS } from './components/settlementCinema';
import {
  CHUUNI_CUTIN_MODES,
  CHUUNI_LIQUIDATION_BURST_CLEAR_MS,
  CHUUNI_SWORD_POST_MAJOR_QUIET_MS,
  ChuuniCutInView,
  applyChuuniCutInTrigger,
  createInitialChuuniThrottleState,
  resolveKLineVfxChuuniCutIn,
  resolveStageEffectChuuniCutIn,
  yieldChuuniForLiquidationBurst,
  type ChuuniCutInMode,
  type ChuuniCutInPayload,
} from './components/FullScreenChuuniOverlay';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_ROOT = path.resolve(__dirname, '../..');

const OWNED_STAGE_UI_FILES = [
  'index.html',
  'src/stage/StageApp.tsx',
  'src/stage/klineSurgeZoom.ts',
  'src/stage/components/StockHeader.tsx',
  'src/stage/components/PowerAndHypeBar.tsx',
  'src/stage/components/LeaderboardPanel.tsx',
  'src/stage/components/EventAndGiftBanners.tsx',
  'src/stage/components/FullScreenChuuniOverlay.tsx',
  'src/stage/components/KLineTopLeftHud.tsx',
  'src/stage/components/RoundIntroSequence.tsx',
  'src/stage/components/SettlementOverlay.tsx',
  'src/stage/components/settlementCinema.ts',
  'src/stage/components/StageToolbar.tsx',
  'src/stage/components/SafeZoneOverlay.tsx',
] as const;

const STAGE_FILES = [
  'index.html',
  'src/main.tsx',
  'src/index.css',
  'src/App.tsx',
  'src/net/useStageSocket.ts',
  'src/stage/formatters.ts',
  'src/stage/audioEngine.ts',
  'src/stage/audioEngine.test.ts',
  'src/stage/bgmRhythmEngine.ts',
  'src/stage/bgmRhythmEngine.test.ts',
  'src/stage/canvasPerfKit.ts',
  'src/stage/canvasPerfKit.test.ts',
  'src/stage/stageAmbientWorker.ts',
  'src/stage/OffscreenAmbientLayer.tsx',
  'src/stage/StageApp.tsx',
  'src/stage/klineGeometry.ts',
  'src/stage/klineGeometry.test.ts',
  'src/stage/klineEventVfx.ts',
  'src/stage/klineVfxExtras.ts',
  'src/stage/klineVfxExtras.test.ts',
  'src/stage/klineSurgeZoom.ts',
  'src/stage/klineSurgeZoom.test.ts',
  'src/stage/KLineCanvas.tsx',
  'src/stage/TradingFloorCanvas.tsx',
  'src/stage/components/StockHeader.tsx',
  'src/stage/components/PowerAndHypeBar.tsx',
  'src/stage/components/LeaderboardPanel.tsx',
  'src/stage/components/EventAndGiftBanners.tsx',
  'src/stage/components/FullScreenChuuniOverlay.tsx',
  'src/stage/components/KLineTopLeftHud.tsx',
  'src/stage/components/RoundIntroSequence.tsx',
  'src/stage/components/SettlementOverlay.tsx',
  'src/stage/components/settlementCinema.ts',
  'src/stage/components/StageToolbar.tsx',
  'src/stage/components/SafeZoneOverlay.tsx',
];

const STAGE_PROD_FILES = STAGE_FILES.filter((rel) => !rel.endsWith('.test.ts'));

const LEGACY_FORBIDDEN_STAGE_RE =
  /(?:A股|港股|香港|美股|涨停|跌停|炸板|地天板|天地板|开户|销户|证券|券商|股票|¥|元|万|亿|本金|资金|盈利|红包|多头红军|红军|绿军|天台|爆仓|平仓|杠杆|梭哈|庄家|散户|游资|私募|央行|韭菜|股神|筹码|狂刷|豪刷|1抖币|MA5|MA10|\bVOL\b|昨收|\b10x\b|\b5x\b|\b2x\b|🎰|主板|科创|交易员|卧槽|牛逼|核按钮|核爆|血战|暴力|空军|多军|股价|封板|收益率|启动金|现金|赌博|押注|下注|LiveStock)/g;

/**
 * Full P0 Douyin compliance guard covering EVERY forbidden securities, stock, K-line,
 * macro-finance, and trading term so zero finance/trading cues can ever leak onto Stage.
 * Everyday direction words (`买涨`, `买跌`, `看涨`, `看跌`) are allowed for plain onboarding copy.
 */
export const STAGE_FORBIDDEN_RE =
  /(?:A股|港股|香港|美股|涨停|跌停|炸板|地天板|天地板|开户|销户|证券|券商|股票|股市|¥|元|万|亿|本金|资金|盈利|红包|多头红军|红军|绿军|天台|爆仓|平仓|杠杆|梭哈|庄家|散户|游资|私募|央行|韭菜|股神|筹码|狂刷|豪刷|1抖币|MA5|MA10|\bVOL\b|昨收|\b10x\b|\b5x\b|\b2x\b|🎰|主板|科创|交易员|卧槽|牛逼|核按钮|核爆|血战|暴力|空军|多军|股价|封板|收益率|启动金|现金|赌博|押注|下注|LiveStock|多空|多头|空头|做多|做空|拉升|砸盘|买力|卖力|买单|卖单|买卖|量能|放量|缩量|无量|均量|金叉|死叉|支撑|阻力|压力|颈线|头肩顶|双底|双顶|插针|推盘|盘手|盘面|盘口|盘王|反手|止损|开盘|收盘|开仓|清仓|满仓|涨跌|暴涨|暴跌|上涨|下跌|行情|大单|K\s*线|k\s*线|宏观|加息|降息|灰犀牛|黑天鹅|流动性|抄底|洗盘|破位|回踩|持仓|波段|±20%|±10%|Trend Clash Arena)/g;

const FORBIDDEN_STAGE_RE = STAGE_FORBIDDEN_RE;

const CHROMA_FORBIDDEN_GREEN_RE =
  /#(?:00d084|34f5ae|24e69b|2ef0a5|1ef0a3|5ef2b6|5eead4|6ee7b7|047857|064e3b|065f46|10b981|34d399|a7f3d0)|emerald-/i;

describe('Stage formatters (V2 integer score economy)', () => {
  it('formats 3–4 digit scores cleanly with zero currency or big-money units', () => {
    expect(formatPoints(1000)).toBe('1,000 分');
    expect(formatPoints(240, true)).toBe('+240 分');
    expect(formatPoints(-180, true)).toBe('-180 分');
    expect(formatCompactScore(240, true)).toBe('+240分');
    expect(formatCompactScore(-180, true)).toBe('-180分');
    expect(formatPoints(125_400)).toBe('125.4K 分');

    for (const sample of [
      formatPoints(1000),
      formatPoints(240, true),
      formatPoints(125_400),
      formatCompactScore(15_800, true),
      formatPrice(104.25),
      formatSignedPct(0.24, 1),
      formatCountdown(45),
      truncateName(''),
    ]) {
      expect(containsForbiddenStageText(sample)).toBe(false);
    }
  });

  it('uses compliant default anonymous nickname', () => {
    expect(truncateName('')).toBe(DEFAULT_ANONYMOUS_NAME);
  });
});

describe('Stage Green-Label Compliance Guard', () => {
  it('contains ZERO P0 forbidden finance/K-line terms across all 13 owned Stage UI files, restores classic Emerald Green dark palette + chroma-safe cyan, and harmonizes macOS app title', () => {
    const violations: string[] = [];

    for (const relPath of OWNED_STAGE_UI_FILES) {
      const absPath = path.join(CLIENT_ROOT, relPath);
      const source = fs.readFileSync(absPath, 'utf8');
      const lines = source.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const cleanedLine = lines[i].replace(/@livestock\/shared/g, '');
        const match = cleanedLine.match(STAGE_FORBIDDEN_RE);
        if (match) {
          violations.push(`${relPath}:${i + 1} [${match.join(', ')}]`);
        }
      }
    }

    // Verify classic Emerald Green palette restored in dark mode CSS & StageApp while keeping chroma-safe cyan
    const cssSource = fs.readFileSync(path.join(CLIENT_ROOT, 'src/index.css'), 'utf8');
    expect(cssSource).toContain('--stage-bear: #00d084;');
    expect(cssSource).toContain('#06b6d4');

    const indexHtmlSource = fs.readFileSync(path.join(CLIENT_ROOT, 'index.html'), 'utf8');
    expect(indexHtmlSource).toContain('<title>能量大乱斗 · Energy Clash Arena</title>');

    // Verify macOS desktop stage window title is harmonized to 能量大乱斗舞台
    const swiftPath = path.resolve(CLIENT_ROOT, '../desktop/macos/TrendClashStage.swift');
    if (fs.existsSync(swiftPath)) {
      const swiftSrc = fs.readFileSync(swiftPath, 'utf8');
      expect(swiftSrc).toContain('能量大乱斗舞台');
      expect(swiftSrc).not.toContain('红蓝能量大乱斗舞台');
      expect(swiftSrc).not.toContain('多空大乱斗');
    }

    expect(violations).toEqual([]);
  });

  it('contains ZERO legacy forbidden terms across all Stage & shell files', () => {
    const violations: string[] = [];

    for (const relPath of STAGE_FILES) {
      const absPath = path.join(CLIENT_ROOT, relPath);
      const source = fs.readFileSync(absPath, 'utf8');
      const lines = source.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const cleanedLine = lines[i].replace(/@livestock\/shared/g, '');
        const match = cleanedLine.match(LEGACY_FORBIDDEN_STAGE_RE);
        if (match) {
          violations.push(`${relPath}:${i + 1} [${match.join(', ')}]`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('passes STAGE_FORBIDDEN_RE and containsForbiddenStageText on every rendered Chinese UI string literal and JSX text in Stage production files', () => {
    const violations: string[] = [];
    const literalRe = /(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
    const jsxTextRe = />([^<>{}]+)</g;

    for (const relPath of STAGE_PROD_FILES) {
      if (!relPath.endsWith('.ts') && !relPath.endsWith('.tsx') && !relPath.endsWith('.html')) {
        continue;
      }
      const absPath = path.join(CLIENT_ROOT, relPath);
      const rawSource = fs.readFileSync(absPath, 'utf8');
      // Strip JS/TS block and line comments before scanning string literals & JSX text
      const source = relPath.endsWith('.html')
        ? rawSource
        : rawSource
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/^\s*\/\/.*$/gm, '');
      let m: RegExpExecArray | null;
      while ((m = literalRe.exec(source)) !== null) {
        const str = m[2];
        if (!/[\u4e00-\u9fa5]|Trend Clash Arena|±\d+%/i.test(str)) continue;
        const p0Match = str.match(STAGE_FORBIDDEN_RE);
        if (containsForbiddenStageText(str) || p0Match) {
          violations.push(`${relPath} [literal]: "${str}"${p0Match ? ` [${p0Match.join(', ')}]` : ''}`);
        }
      }
      while ((m = jsxTextRe.exec(source)) !== null) {
        const str = m[1].trim();
        if (!str || !/[\u4e00-\u9fa5]|Trend Clash Arena|±\d+%/i.test(str)) continue;
        const p0Match = str.match(STAGE_FORBIDDEN_RE);
        if (containsForbiddenStageText(str) || p0Match) {
          violations.push(`${relPath} [jsx]: "${str}"${p0Match ? ` [${p0Match.join(', ')}]` : ''}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('produces 100% compliant, non-repetitive live commentary across all 6 thematic slots and variants', () => {
    const stock = STOCK_CATALOG[0];
    const baseSnapshot: GameStateSnapshot = {
      serverTime: 10_000,
      roundId: 4,
      phase: 'MORNING_SESSION',
      phaseLabel: '红绿激战',
      phaseEndsAt: 70_000,
      phaseRemainingSec: 60,
      paused: false,
      requireFollowToTrade: false,
      stock,
      prevClose: 100,
      currentPrice: 101.45,
      changeAmount: 1.45,
      changePct: 0.0145,
      highPrice: 103.2,
      lowPrice: 98.4,
      limitUpPrice: 120,
      limitDownPrice: 80,
      limitStatus: {
        state: 'NORMAL',
        sealStrength: 0,
        hitLimitUpThisRound: false,
        hitLimitDownThisRound: false,
        isFloorToCeiling: false,
        isCeilingToFloor: false,
      },
      candles: [],
      activeCandle: {
        index: 12,
        timestamp: 10_000,
        open: 100.5,
        high: 101.8,
        low: 100.2,
        close: 101.45,
        volume: 500,
        buyVolume: 320,
        sellVolume: 180,
      },
      activeEvents: [],
      pattern: {
        id: 'ASCENDING_TRIANGLE',
        name: '高能三角突破',
        category: 'BULLISH',
        stageLabel: '末端缩窄蓄势',
        taComment: '低点步步抬高紧贴上沿，随时向上破局！',
        supportPrice: 98.5,
        resistancePrice: 101.6,
        necklinePrice: 101.5,
        trendDirection: 'UPTREND',
        progress: 0.72,
        signalJustTriggered: false,
      },
      orderFlow: {
        windowBuyPower: 640,
        windowSellPower: 360,
        windowNetPower: 280,
        buyRatioPct: 64,
        sellRatioPct: 36,
        activeBuyers: 16,
        activeSellers: 9,
        activeBuyScore: 16_000,
        activeSellScore: 9_000,
        buyOrderCount10s: 12,
        sellOrderCount10s: 7,
        autonomousWeight: 0.6,
        crowdWeight: 0.4,
        lastAutonomousDeltaPct: 0.002,
        lastCrowdDeltaPct: 0.001,
      },
      likeCannon: {
        bullLikes: 120,
        bearLikes: 85,
        targetLikes: 240,
        bullTriggerCount: 1,
        bearTriggerCount: 0,
      },
      hype: {
        current: 120,
        target: 240,
        totalLikesThisRound: 420,
        ralliesTriggered: 1,
      },
      sentiment: {
        bullCount: 16,
        bearCount: 9,
        cashCount: 25,
        rooftopCount: 4,
        bullNotional: 16_000,
        bearNotional: 9_000,
        bullPowerPct: 64,
      },
      traders: [],
      totalTraderCount: 54,
      leaderboard: [
        {
          rank: 1,
          userId: 'u1',
          nickname: '高能冲锋哥',
          equity: 1840,
          roundPnl: 840,
          roundRoi: 0.84,
          rankIcon: '👑',
          rankTierName: '热梗大师',
          side: 'LONG',
          leverage: 1,
          isBot: false,
          isMarketMaker: false,
        },
        {
          rank: 2,
          userId: 'u2',
          nickname: '周末赖床王',
          equity: 1690,
          roundPnl: 690,
          roundRoi: 0.69,
          rankIcon: '🔥',
          rankTierName: '趋势先锋',
          side: 'SHORT',
          leverage: 1,
          isBot: false,
          isMarketMaker: false,
        },
      ],
      tradeFeed: [],
      nextStockCandidates: [],
      settlement: null,
      roomStats: { onlineViewers: 88, totalLikes: 420, eventsPerSec: 3.2 },
      simulator: {
        enabled: true,
        intensity: 'LIVELY',
        targetBotCount: 24,
        sentimentBias: 0,
        giftFrequency: 'MEDIUM',
        leverageAppetite: 0.3,
      },
      bridge: {
        state: 'DISCONNECTED',
        adapter: 'none',
        connectedBridges: 0,
        eventsReceived: 0,
        eventsPerSec: 0,
      },
    };

    const seenTexts = new Set<string>();
    const seenTags = new Set<string>();

    // Exercise 30 consecutive 5.5s ticks (6 slots × 5 variants) plus rooftop=0 and special states
    for (let step = 0; step < 30; step++) {
      const item = buildLiveCommentary({
        ...baseSnapshot,
        serverTime: step * 5500 + 100,
        sentiment: {
          ...baseSnapshot.sentiment,
          rooftopCount: step % 2 === 0 ? 4 : 0,
        },
      });
      expect(containsForbiddenStageText(item.tag)).toBe(false);
      expect(containsForbiddenStageText(item.text)).toBe(false);
      expect(item.tag.match(FORBIDDEN_STAGE_RE)).toBeNull();
      expect(item.text.match(FORBIDDEN_STAGE_RE)).toBeNull();
      seenTexts.add(item.text);
      seenTags.add(item.tag);
    }

    // Should generate high variety across 6 slots × variants (never stuck looping 1–2 strings)
    expect(seenTags.size).toBeGreaterThanOrEqual(6);
    expect(seenTexts.size).toBeGreaterThanOrEqual(20);

    // Every commentary headline must stay short & punchy (<= 24 code points) for 22px high-visibility dock
    for (const txt of seenTexts) {
      expect(Array.from(txt).length).toBeLessThanOrEqual(24);
    }

    // Verify special states (PRE_OPEN, LIMIT_UP, LIMIT_DOWN, CLOSING_BELL, Urgent Cannon, Deep-V, Breakout)
    const specialSnaps: GameStateSnapshot[] = [
      { ...baseSnapshot, phase: 'PRE_OPEN' },
      { ...baseSnapshot, limitStatus: { ...baseSnapshot.limitStatus, isFloorToCeiling: true } },
      { ...baseSnapshot, pattern: { ...baseSnapshot.pattern, signalJustTriggered: true } },
      { ...baseSnapshot, limitStatus: { ...baseSnapshot.limitStatus, state: 'LIMIT_UP', sealStrength: 88 } },
      { ...baseSnapshot, limitStatus: { ...baseSnapshot.limitStatus, state: 'LIMIT_DOWN', sealStrength: 74 } },
      { ...baseSnapshot, phase: 'CLOSING_BELL', phaseRemainingSec: 12 },
      { ...baseSnapshot, likeCannon: { ...baseSnapshot.likeCannon, bullLikes: 234, targetLikes: 240 } },
    ];
    for (const snap of specialSnaps) {
      const item = buildLiveCommentary(snap);
      expect(containsForbiddenStageText(item.tag)).toBe(false);
      expect(containsForbiddenStageText(item.text)).toBe(false);
      expect(item.text.match(FORBIDDEN_STAGE_RE)).toBeNull();
      expect(Array.from(item.text).length).toBeLessThanOrEqual(24);
    }

    // Verify Like Cannon cooldown displays clean cooldown copy and NEVER "差 1 赞 · 狂点赞！"
    const coolingSnap: GameStateSnapshot = {
      ...baseSnapshot,
      likeCannon: {
        ...baseSnapshot.likeCannon,
        bullLikes: 239,
        bearLikes: 40,
        targetLikes: 240,
        bullCoolingDown: true,
        bullCooldownMs: 12_000,
      },
    };
    const coolingComm = buildLiveCommentary(coolingSnap);
    expect(coolingComm.text).toContain('赞炮蓄能冷却中');
    expect(coolingComm.text).not.toContain('差 1 赞');
    expect(containsForbiddenStageText(coolingComm.text)).toBe(false);
    expect(coolingComm.text.match(STAGE_FORBIDDEN_RE)).toBeNull();
    expect(Array.from(coolingComm.text).length).toBeLessThanOrEqual(24);

    // Verify dock event headline condensation stays concise & compliant across ALL 16 event templates
    expect(MARKET_EVENT_TEMPLATES).toHaveLength(16);
    for (const tpl of MARKET_EVENT_TEMPLATES) {
      const condensed = formatDockEventHeadline({
        id: `ev-${tpl.id}`,
        templateId: tpl.id,
        kind: tpl.kind,
        title: tpl.title,
        headline: tpl.headline,
        driftPct: tpl.driftPct,
        volatilityMult: tpl.volatilityMult,
        startedAt: 1000,
        endsAt: 1000 + tpl.durationSec * 1000,
        severity: tpl.severity,
      });
      expect(containsForbiddenStageText(tpl.title)).toBe(false);
      expect(containsForbiddenStageText(condensed)).toBe(false);
      expect(tpl.title.match(FORBIDDEN_STAGE_RE)).toBeNull();
      expect(condensed.match(FORBIDDEN_STAGE_RE)).toBeNull();
      expect(Array.from(condensed).length).toBeLessThanOrEqual(20);
    }
  });

  it('renders StockHeader, PowerAndHypeBar, and VerticalTop5Ribbon with classic Red-vs-Emerald-Green dark styling, chroma-safe cyan, and ZERO stock %', () => {
    const stock = {
      ...STOCK_CATALOG[0],
      tagline: '全员集结冲刺！扣1上冲加速，扣2下压反击！',
    };
    const bearMoveSnapshot: GameStateSnapshot = {
      serverTime: 10_000,
      roundId: 4,
      phase: 'MORNING_SESSION',
      phaseLabel: '红绿激战',
      phaseEndsAt: 70_000,
      phaseRemainingSec: 60,
      paused: false,
      requireFollowToTrade: false,
      stock,
      prevClose: 100,
      currentPrice: 94.6,
      changeAmount: -5.4,
      changePct: -0.054,
      highPrice: 103.2,
      lowPrice: 94.1,
      limitUpPrice: 120,
      limitDownPrice: 80,
      limitStatus: {
        state: 'NORMAL',
        sealStrength: 0,
        hitLimitUpThisRound: false,
        hitLimitDownThisRound: false,
        isFloorToCeiling: false,
        isCeilingToFloor: false,
      },
      candles: [],
      activeCandle: {
        index: 12,
        timestamp: 10_000,
        open: 96.0,
        high: 96.4,
        low: 94.1,
        close: 94.6,
        volume: 500,
        buyVolume: 180,
        sellVolume: 320,
      },
      activeEvents: [],
      pattern: {
        id: 'ASCENDING_TRIANGLE',
        name: '高能三角突破',
        category: 'BULLISH',
        stageLabel: '末端缩窄蓄势',
        taComment: '能量积蓄完毕，随时破局！',
        supportPrice: 92.5,
        resistancePrice: 101.6,
        necklinePrice: 98.5,
        trendDirection: 'DOWNTREND',
        progress: 0.72,
        signalJustTriggered: false,
      },
      orderFlow: {
        windowBuyPower: 380,
        windowSellPower: 620,
        windowNetPower: -240,
        buyRatioPct: 38,
        sellRatioPct: 62,
        activeBuyers: 10,
        activeSellers: 16,
        activeBuyScore: 10_000,
        activeSellScore: 16_000,
        buyOrderCount10s: 7,
        sellOrderCount10s: 12,
        autonomousWeight: 0.6,
        crowdWeight: 0.4,
        lastAutonomousDeltaPct: -0.002,
        lastCrowdDeltaPct: -0.001,
      },
      likeCannon: {
        bullLikes: 120,
        bearLikes: 185,
        targetLikes: 240,
        bullTriggerCount: 1,
        bearTriggerCount: 1,
      },
      hype: {
        current: 185,
        target: 240,
        totalLikesThisRound: 520,
        ralliesTriggered: 2,
      },
      sentiment: {
        bullCount: 10,
        bearCount: 16,
        cashCount: 20,
        rooftopCount: 3,
        bullNotional: 10_000,
        bearNotional: 16_000,
        bullPowerPct: 38,
      },
      traders: [],
      totalTraderCount: 49,
      leaderboard: [
        {
          rank: 1,
          userId: 'u1',
          nickname: '高能冲锋哥',
          equity: 1840,
          roundPnl: 840,
          roundRoi: 0.84,
          rankIcon: '👑',
          rankTierName: '热梗大师',
          side: 'LONG',
          leverage: 1,
          isBot: false,
          isMarketMaker: false,
        },
        {
          rank: 2,
          userId: 'u2',
          nickname: '周末赖床王',
          equity: 760,
          roundPnl: -240,
          roundRoi: -0.24,
          rankIcon: '🔥',
          rankTierName: '趋势先锋',
          side: 'SHORT',
          leverage: 1,
          isBot: false,
          isMarketMaker: false,
        },
      ],
      tradeFeed: [],
      nextStockCandidates: [],
      settlement: null,
      roomStats: { onlineViewers: 88, totalLikes: 520, eventsPerSec: 3.2 },
      simulator: {
        enabled: true,
        intensity: 'LIVELY',
        targetBotCount: 24,
        sentimentBias: 0,
        giftFrequency: 'MEDIUM',
        leverageAppetite: 0.3,
      },
      bridge: {
        state: 'DISCONNECTED',
        adapter: 'none',
        connectedBridges: 0,
        eventsReceived: 0,
        eventsPerSec: 0,
      },
    };

    for (const bg of ['dark', 'transparent', 'chroma'] as const) {
      const headerHtml = renderToStaticMarkup(
        createElement(StockHeader, { snapshot: bearMoveSnapshot, bg })
      );
      expect(STAGE_HEADER_BRAND_LABEL).toBe('DeepSeek已接入');
      expect(headerHtml).toContain('DeepSeek已接入');
      expect(headerHtml).not.toContain(bearMoveSnapshot.stock.name);
      expect(headerHtml).toContain('能量');
      expect(headerHtml).toContain('94.6');
      expect(headerHtml).toContain('-5.4');
      expect(headerHtml).toContain('text-[34px]');
      expect(headerHtml).toContain('text-[44px]');
      expect(headerHtml).toContain('text-[28px]');
      expect(headerHtml).not.toContain('±20%');
      expect(headerHtml).not.toContain('±10%');
      expect(headerHtml).not.toContain('高能场');
      expect(headerHtml).not.toContain('标准场');
      if (bg === 'chroma') {
        expect(headerHtml).not.toContain('shadow-[');
        expect(headerHtml).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      } else {
        expect(headerHtml).toMatch(/#00d084|#2ef0a5|#34f5ae/i);
      }
      expect(headerHtml.replace(/<[^>]+>/g, ' ').match(STAGE_FORBIDDEN_RE)).toBeNull();

      const powerHtml = renderToStaticMarkup(
        createElement(PowerAndHypeBar, { snapshot: bearMoveSnapshot, bg })
      );
      expect(powerHtml).toContain('h-[54px]');
      expect(powerHtml).toContain('text-[20px]');
      expect(powerHtml).toContain('text-[19px]');
      expect(powerHtml).toContain('🔥 买涨 38%');
      expect(powerHtml).toContain('买跌 62% ⚡');
      expect(powerHtml).toContain('❤️ 买涨赞炮');
      expect(powerHtml).toContain('💚 买跌赞炮');
      if (bg === 'chroma') {
        expect(powerHtml).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      } else {
        expect(powerHtml).toMatch(/#00d084|#2ef0a5|#34f5ae/i);
      }
      expect(powerHtml.replace(/<[^>]+>/g, ' ').match(STAGE_FORBIDDEN_RE)).toBeNull();

      const coolingPowerHtml = renderToStaticMarkup(
        createElement(PowerAndHypeBar, {
          snapshot: {
            ...bearMoveSnapshot,
            likeCannon: {
              ...bearMoveSnapshot.likeCannon,
              bullCoolingDown: true,
              bearCoolingDown: true,
            },
          },
          bg,
        })
      );
      expect(coolingPowerHtml).toContain('⏳ 买涨赞炮冷却中');
      expect(coolingPowerHtml).toContain('⏳ 买跌赞炮冷却中');
      expect(coolingPowerHtml).toContain('text-[19px]');

      const boardHtml = renderToStaticMarkup(
        createElement(VerticalTop5Ribbon, {
          snapshot: bearMoveSnapshot,
          bg,
        })
      );
      expect(boardHtml).toContain('h-[50px]');
      expect(boardHtml).toContain('text-[19px]');
      expect(boardHtml).toContain('text-[20px]');
      expect(boardHtml).toContain('+840分');
      expect(boardHtml).toContain('-240分');
      expect(boardHtml).not.toContain('+84%');
      expect(boardHtml).not.toContain('-24%');
      if (bg === 'chroma') {
        expect(boardHtml).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      } else {
        expect(boardHtml).toMatch(/#00d084|#2ef0a5|#34f5ae/i);
      }
      expect(boardHtml.replace(/<[^>]+>/g, ' ').match(STAGE_FORBIDDEN_RE)).toBeNull();
    }
  });
});

function makeTestTrader(overrides: Partial<TraderState>): TraderState {
  return {
    userId: overrides.userId ?? 'u-default',
    nickname: overrides.nickname ?? '玩家',
    isBot: overrides.isBot ?? true,
    zone: overrides.zone ?? 'BULL',
    cash: 1000,
    equity: 1000,
    roundStartEquity: 1000,
    roundPnl: 0,
    roundRoi: 0,
    realizedPnl: 0,
    vaultScore: 0,
    totalScore: 1000,
    isFollower: true,
    fansClubLevel: 0,
    fansClubLit: false,
    payGrade: 0,
    hasGiftShield: false,
    cooldownUntil: 0,
    cooldownTotalMs: 0,
    leverage: 1,
    position: null,
    wealthTier: 'RETAIL',
    rankTierId: 'R1',
    rankTierName: '热梗新手',
    rankIcon: '🔥',
    careerExp: 0,
    championships: 0,
    winStreak: 0,
    isMarketMaker: false,
    onRooftop: false,
    reviveLikesProgress: 0,
    reviveLikesNeeded: 5,
    reviveCountThisRound: 0,
    liquidationCountThisRound: 0,
    lastActionAt: 1000,
    joinedAt: 1000,
    colorSeed: 1,
    ...overrides,
  };
}

describe('Launch-Night Stage P0/P1 Guardrails', () => {
  it('enforces gift banner tier priority so lower-tier gifts never overwrite active higher-tier banners', () => {
    expect(getGiftBannerTierRank('MICRO')).toBeLessThan(getGiftBannerTierRank('SMALL'));
    expect(getGiftBannerTierRank('SMALL')).toBeLessThan(getGiftBannerTierRank('MEDIUM'));
    expect(getGiftBannerTierRank('MEDIUM')).toBeLessThan(getGiftBannerTierRank('LARGE'));
    expect(getGiftBannerTierRank('LARGE')).toBeLessThan(getGiftBannerTierRank('WHALE'));
    expect(getGiftBannerTierRank('WHALE')).toBeLessThan(getGiftBannerTierRank('EPIC'));
    expect(getGiftBannerTierRank('EPIC')).toBeLessThan(getGiftBannerTierRank('LEGENDARY'));
    expect(getGiftBannerTierRank(undefined)).toBe(1);

    const activeLegendary = { tier: 'LEGENDARY' as const, expiresAt: 15_000 };
    expect(shouldReplaceGiftBanner(activeLegendary, 'MICRO', 10_000)).toBe(false);
    expect(shouldReplaceGiftBanner(activeLegendary, 'WHALE', 10_000)).toBe(false);
    expect(shouldReplaceGiftBanner(activeLegendary, 'EPIC', 10_000)).toBe(false);
    expect(shouldReplaceGiftBanner(activeLegendary, 'LEGENDARY', 10_000)).toBe(true);

    const activeWhale = { tier: 'WHALE' as const, expiresAt: 15_000 };
    expect(shouldReplaceGiftBanner(activeWhale, 'MICRO', 12_000)).toBe(false);
    expect(shouldReplaceGiftBanner(activeWhale, 'WHALE', 12_000)).toBe(true);
    expect(shouldReplaceGiftBanner(activeWhale, 'LEGENDARY', 12_000)).toBe(true);
    // Once expired, any tier can replace cleanly
    expect(shouldReplaceGiftBanner(activeWhale, 'MICRO', 15_000)).toBe(true);
    expect(shouldReplaceGiftBanner(null, 'MICRO', 10_000)).toBe(true);

    // Verify ALL 7 phone-legible gift banner tiers, directional multiplier badges, chroma safety & cannon clearance
    const expectedSpecs = [
      { tier: 'MICRO' as const, h: 'h-[40px]', title: 'text-[18px]', pill: 'text-[14px]', mult: '2倍', cannon: 'bottom-[152px]' },
      { tier: 'SMALL' as const, h: 'h-[40px]', title: 'text-[18px]', pill: 'text-[14px]', mult: '5倍', cannon: 'bottom-[152px]' },
      { tier: 'MEDIUM' as const, h: 'h-[44px]', title: 'text-[19px]', pill: 'text-[15px]', mult: '10倍', cannon: 'bottom-[156px]' },
      { tier: 'LARGE' as const, h: 'h-[48px]', title: 'text-[21px]', pill: 'text-[15px]', mult: '20倍', cannon: 'bottom-[160px]' },
      { tier: 'WHALE' as const, h: 'h-[54px]', title: 'text-[23px]', pill: 'text-[16px]', mult: '50倍', cannon: 'bottom-[166px]' },
      { tier: 'EPIC' as const, h: 'h-[54px]', title: 'text-[23px]', pill: 'text-[16px]', mult: '100倍', cannon: 'bottom-[166px]' },
      { tier: 'LEGENDARY' as const, h: 'h-[54px]', title: 'text-[23px]', pill: 'text-[16px]', mult: 'MAX', cannon: 'bottom-[166px]' },
    ];
    expect(getCannonRibbonBottomClass(null)).toBe('bottom-[104px]');

    for (const spec of expectedSpecs) {
      expect(getCannonRibbonBottomClass({ tier: spec.tier })).toBe(spec.cannon);
      for (const side of ['LONG', 'SHORT'] as const) {
        const badge = getGiftTierBadge(spec.tier, side);
        expect(badge).toContain(spec.mult);
        expect(badge).toContain(side === 'LONG' ? '▲' : '▼');
        expect(containsForbiddenStageText(badge)).toBe(false);
        expect(badge.match(FORBIDDEN_STAGE_RE)).toBeNull();

        const darkHtml = renderToStaticMarkup(
          createElement(GiftBannerCard, {
            giftBanner: {
              id: `gb-${spec.tier}-${side}`,
              tier: spec.tier,
              side,
              title: '铁粉老王 送出 超级好礼×1',
              subtitle: '强力助威支援',
              expiresAt: 20_000,
            },
            isChroma: false,
          })
        );
        expect(darkHtml).toContain(spec.h);
        expect(darkHtml).toContain(spec.title);
        expect(darkHtml).toContain(spec.pill);
        expect(darkHtml).toContain(badge);
        if (spec.tier === 'LARGE') {
          expect(darkHtml).toContain('anim-shimmer');
        }
        if (spec.tier === 'WHALE' || spec.tier === 'EPIC' || spec.tier === 'LEGENDARY') {
          expect(darkHtml).toContain('anim-shimmer-fast');
          expect(darkHtml).toContain('inset-[3px]');
        }

        const chromaHtml = renderToStaticMarkup(
          createElement(GiftBannerCard, {
            giftBanner: {
              id: `gb-chroma-${spec.tier}-${side}`,
              tier: spec.tier,
              side,
              title: '铁粉老王 送出 超级好礼×1',
              expiresAt: 20_000,
            },
            isChroma: true,
          })
        );
        expect(chromaHtml).toContain(spec.h);
        expect(chromaHtml).toContain(spec.title);
        expect(chromaHtml).not.toContain('anim-shimmer');
        expect(chromaHtml).not.toContain('backdrop-blur');
        expect(chromaHtml).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      }
    }
  });

  it('protects active FOLLOW welcome toasts from TRADER_ENTER and throttles ENTER bursts to 4s with 3s TTL', () => {
    let state: WelcomeToastState = { toast: null, lastEnterToastAt: Number.NEGATIVE_INFINITY };

    // First ENTER arrives at t=1000 -> accepted with 3000ms TTL
    state = applyWelcomeToastEffect(
      state,
      { id: 'e1', type: 'TRADER_ENTER', timestamp: 1000, nickname: '观众甲', title: '进房', isBot: false },
      1000
    );
    expect(state.toast?.kind).toBe('ENTER');
    expect(state.toast?.expiresAt).toBe(1000 + WELCOME_TOAST_TTL_MS);

    // Burst ENTER 500ms later is throttled (< 4000ms)
    const throttled = applyWelcomeToastEffect(
      state,
      { id: 'e2', type: 'TRADER_ENTER', timestamp: 1500, nickname: '观众乙', title: '进房', isBot: false },
      1500
    );
    expect(throttled.toast?.id).toBe('e1');

    // FOLLOW overrides ENTER cleanly with synced 3000ms TTL
    state = applyWelcomeToastEffect(
      state,
      { id: 'f1', type: 'FOLLOW_JOIN', timestamp: 2000, nickname: '关注王', title: '关注' },
      2000
    );
    expect(state.toast?.kind).toBe('FOLLOW');
    expect(state.toast?.expiresAt).toBe(2000 + WELCOME_TOAST_TTL_MS);

    // Passive ENTER arriving even after 4000ms throttle cannot overwrite an active FOLLOW toast
    const blockedByFollow = applyWelcomeToastEffect(
      state,
      { id: 'e3', type: 'TRADER_ENTER', timestamp: 4500, nickname: '观众丙', title: '进房', isBot: false },
      4500
    );
    expect(blockedByFollow.toast?.id).toBe('f1');
    expect(blockedByFollow.toast?.kind).toBe('FOLLOW');

    // After FOLLOW expires and throttle window passes, ENTER displays again
    const afterExpiry = applyWelcomeToastEffect(
      state,
      {
        id: 'e4',
        type: 'TRADER_ENTER',
        timestamp: 1000 + ENTER_WELCOME_THROTTLE_MS + 1500,
        nickname: '观众丁',
        title: '进房',
        isBot: false,
      },
      1000 + ENTER_WELCOME_THROTTLE_MS + 1500
    );
    expect(afterExpiry.toast?.id).toBe('e4');
    expect(afterExpiry.toast?.kind).toBe('ENTER');
  });

  it('loads Douyin avatars without crossOrigin, uses true LRU eviction, and retries failed CDN entries after 60s', () => {
    const cache = new Map<string, AvatarCacheEntry>();
    let clock = 10_000;
    const created: Array<{
      src: string;
      referrerPolicy: string;
      crossOrigin?: string | null;
      naturalWidth: number;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];

    const createImage = () => {
      const fake = {
        src: '',
        referrerPolicy: '',
        crossOrigin: undefined as string | null | undefined,
        naturalWidth: 64,
        onload: null as (() => void) | null,
        onerror: null as (() => void) | null,
      };
      created.push(fake);
      return fake as unknown as HTMLImageElement;
    };

    // Load 3 avatars into a 3-slot LRU cache
    getOrLoadCachedAvatar(cache, 'https://p3.douyinpic.com/vip.jpeg', clock, {
      limit: 3,
      createImage,
      nowProvider: () => clock,
    });
    expect(created[0].referrerPolicy).toBe('no-referrer');
    expect(created[0].crossOrigin).toBeUndefined();
    created[0].onload?.();

    getOrLoadCachedAvatar(cache, 'https://p3.douyinpic.com/a.jpeg', clock, {
      limit: 3,
      createImage,
      nowProvider: () => clock,
    });
    created[1].onload?.();

    getOrLoadCachedAvatar(cache, 'https://p3.douyinpic.com/b.jpeg', clock, {
      limit: 3,
      createImage,
      nowProvider: () => clock,
    });
    created[2].onload?.();

    // Touch VIP entry -> promotes it to MRU tail so 'a' becomes LRU victim
    expect(
      getOrLoadCachedAvatar(cache, 'https://p3.douyinpic.com/vip.jpeg', clock, {
        limit: 3,
        createImage,
        nowProvider: () => clock,
      })
    ).toBe(created[0]);

    // Insert 4th avatar -> MUST evict 'a' (coldest), NOT 'vip'
    getOrLoadCachedAvatar(cache, 'https://p3.douyinpic.com/c.jpeg', clock, {
      limit: 3,
      createImage,
      nowProvider: () => clock,
    });
    expect(cache.has('https://p3.douyinpic.com/vip.jpeg')).toBe(true);
    expect(cache.has('https://p3.douyinpic.com/a.jpeg')).toBe(false);

    // Simulate CDN error on 'c' -> suppressed during 60s TTL, retried once TTL expires
    created[3].onerror?.();
    const countBeforeRetry = created.length;
    clock += AVATAR_ERROR_RETRY_TTL_MS - 1000;
    expect(
      getOrLoadCachedAvatar(cache, 'https://p3.douyinpic.com/c.jpeg', clock, {
        limit: 3,
        createImage,
        nowProvider: () => clock,
      })
    ).toBeNull();
    expect(created.length).toBe(countBeforeRetry);

    clock += 1500;
    getOrLoadCachedAvatar(cache, 'https://p3.douyinpic.com/c.jpeg', clock, {
      limit: 3,
      createImage,
      nowProvider: () => clock,
    });
    expect(created.length).toBe(countBeforeRetry + 1);
  });

  it('caps BULL/BEAR at 24 with smart priority + front-row pinning, fixes CASH human priority, and prioritizes 📊 query bubbles', () => {
    const serverTime = 100_000;
    const bots = Array.from({ length: 40 }, (_, i) =>
      makeTestTrader({
        userId: `bot-${i}`,
        nickname: `人机${i}`,
        isBot: true,
        zone: 'BULL',
        lastActionAt: serverTime - 20_000 - i * 100,
        colorSeed: i + 10,
      })
    );
    const calmViewer = makeTestTrader({
      userId: 'real-calm',
      nickname: '老铁甲',
      isBot: false,
      zone: 'BULL',
      lastActionAt: serverTime - 15_000,
      colorSeed: 2,
    });
    const top1Viewer = makeTestTrader({
      userId: 'real-top1',
      nickname: '榜一大哥',
      isBot: false,
      zone: 'BULL',
      lastActionAt: serverTime - 18_000,
      colorSeed: 3,
    });
    const freshActor = makeTestTrader({
      userId: 'real-fresh',
      nickname: '刚扣1哥',
      isBot: false,
      zone: 'BULL',
      lastActionKind: 'BUY',
      lastActionAt: serverTime - 500,
      colorSeed: 1,
    });

    const visibleBull = selectZoneVisibleTraders({
      zone: 'BULL',
      traders: [...bots, calmViewer, top1Viewer, freshActor],
      top3Ids: new Set(['real-top1']),
      highlightedIds: new Set(),
      serverTime,
      cap: CAMP_AVATAR_CAP,
    });

    expect(visibleBull).toHaveLength(CAMP_AVATAR_CAP);
    expect(visibleBull.some((t) => t.userId === 'real-fresh')).toBe(true);
    expect(visibleBull.some((t) => t.userId === 'real-top1')).toBe(true);
    expect(visibleBull.some((t) => t.userId === 'real-calm')).toBe(true);
    // Top-Row VIP Elevation pins Top-3 & active humans to the top front-and-center slots (index 0, 1)
    expect(visibleBull[0].userId).toBe('real-top1');
    expect(visibleBull[1].userId).toBe('real-fresh');

    // In CASH, real humans ALWAYS outrank bot isMarketMaker even when filling 12-avatar cap
    const botMarketMakers = Array.from({ length: 14 }, (_, i) =>
      makeTestTrader({
        userId: `bot-mm-${i}`,
        zone: 'CASH',
        isBot: true,
        isMarketMaker: true,
        lastActionAt: serverTime - 500,
        colorSeed: i,
      })
    );
    const realCashHuman = makeTestTrader({
      userId: 'real-cash-human',
      zone: 'CASH',
      isBot: false,
      isMarketMaker: false,
      lastActionAt: serverTime - 50_000,
      colorSeed: 99,
    });
    const visibleCash = selectZoneVisibleTraders({
      zone: 'CASH',
      traders: [...botMarketMakers, realCashHuman],
      top3Ids: new Set(),
      highlightedIds: new Set(),
      serverTime,
      cap: CASH_AVATAR_CAP,
    });
    expect(visibleCash).toHaveLength(CASH_AVATAR_CAP);
    expect(visibleCash.some((t) => t.userId === 'real-cash-human')).toBe(true);

    // 📊 query bubbles are exempt from numeric dedup collapse and outrank generic bubbles by +4000
    const q1 = '📊 1,240分 +24% #3';
    const q2 = '📊 1,580分 +58% #1';
    expect(isQueryBubble(q1)).toBe(true);
    expect(normalizeBubbleKey(q1)).not.toBe(normalizeBubbleKey(q2));
    expect(
      computeBubblePriority({
        text: q1,
        isBot: false,
        isMarketMaker: false,
        remainingMs: 2000,
      })
    ).toBeGreaterThan(
      computeBubblePriority({
        text: '🔥 上冲冲锋！',
        bubbleSpotlight: true,
        isBot: false,
        isMarketMaker: true,
        remainingMs: 3000,
      })
    );

    // Bounded VFX caps strictly trim oldest entries
    const rings: number[] = [];
    for (let i = 0; i < MAX_FLOOR_RINGS + 10; i++) pushBounded(rings, i, MAX_FLOOR_RINGS);
    expect(rings).toHaveLength(MAX_FLOOR_RINGS);
    expect(rings[0]).toBe(10);

    const sweeps: number[] = [];
    for (let i = 0; i < MAX_FLOOR_SWEEPS + 5; i++) pushBounded(sweeps, i, MAX_FLOOR_SWEEPS);
    expect(sweeps).toHaveLength(MAX_FLOOR_SWEEPS);

    const beams: number[] = [];
    for (let i = 0; i < MAX_FLOOR_BEAMS + 12; i++) pushBounded(beams, i, MAX_FLOOR_BEAMS);
    expect(beams).toHaveLength(MAX_FLOOR_BEAMS);

    // Round keys distinguish server restarts back to Round #1 on the same track
    const stock = STOCK_CATALOG[0];
    const k1 = buildKlineRoundKey({ roundId: 1, roundStartedAt: 1_000_000, stock, candles: [] });
    const k2 = buildKlineRoundKey({ roundId: 1, roundStartedAt: 2_000_000, stock, candles: [] });
    expect(k1).not.toBe(k2);
    expect(buildFloorRoundKey({ roundId: 1, roundStartedAt: 1_000_000, stock, candles: [] })).toBe(k1);
    expect(buildFloorRoundKey({ roundId: 1, roundStartedAt: 2_000_000, stock, candles: [] })).toBe(k2);
  });
});

describe('KLineTopLeftHud — Smart Auto-Reply, Live Clash Pulse & Chroma Guardrails', () => {
  function makeHudSnapshot(overrides?: Partial<GameStateSnapshot>): GameStateSnapshot {
    const stock = STOCK_CATALOG[0];
    return {
      serverTime: 16_000,
      roundId: 2,
      roundStartedAt: 10_000,
      phase: 'MORNING_SESSION',
      phaseLabel: '红绿激战',
      phaseEndsAt: 376_000,
      phaseRemainingSec: 360,
      paused: false,
      requireFollowToTrade: true,
      autoReplyEnabled: true,
      autoReplies: [],
      stock,
      prevClose: 100,
      currentPrice: 102.4,
      changeAmount: 2.4,
      changePct: 0.024,
      highPrice: 103.5,
      lowPrice: 99.6,
      limitUpPrice: 120,
      limitDownPrice: 80,
      limitStatus: {
        state: 'NORMAL',
        sealStrength: 0,
        hitLimitUpThisRound: false,
        hitLimitDownThisRound: false,
        isFloorToCeiling: false,
        isCeilingToFloor: false,
      },
      candles: [],
      activeCandle: {
        index: 4,
        timestamp: 16_000,
        open: 101.8,
        high: 102.6,
        low: 101.5,
        close: 102.4,
        volume: 200,
        buyVolume: 130,
        sellVolume: 70,
      },
      activeEvents: [],
      pattern: {
        id: 'W_BOTTOM',
        name: '双谷反弹突破',
        category: 'BULLISH',
        stageLabel: '冲击中轴线',
        taComment: '两次探谷企稳不破前谷，上冲蓄势发力！',
        supportPrice: 96.8,
        resistancePrice: 104.2,
        necklinePrice: 100.4,
        trendDirection: 'UPTREND',
        progress: 0.48,
        signalJustTriggered: false,
      },
      orderFlow: {
        windowBuyPower: 680,
        windowSellPower: 320,
        windowNetPower: 360,
        buyRatioPct: 68,
        sellRatioPct: 32,
        activeBuyers: 14,
        activeSellers: 7,
        activeBuyScore: 14_000,
        activeSellScore: 7_000,
        buyOrderCount10s: 11,
        sellOrderCount10s: 4,
        autonomousWeight: 0.6,
        crowdWeight: 0.4,
        lastAutonomousDeltaPct: 0.002,
        lastCrowdDeltaPct: 0.001,
      },
      likeCannon: {
        bullLikes: 60,
        bearLikes: 30,
        targetLikes: 240,
        bullTriggerCount: 0,
        bearTriggerCount: 0,
      },
      hype: {
        current: 60,
        target: 240,
        totalLikesThisRound: 90,
        ralliesTriggered: 0,
      },
      sentiment: {
        bullCount: 14,
        bearCount: 7,
        cashCount: 5,
        rooftopCount: 1,
        bullNotional: 14_000,
        bearNotional: 7_000,
        bullPowerPct: 68,
      },
      traders: [],
      totalTraderCount: 27,
      leaderboard: [],
      tradeFeed: [],
      nextStockCandidates: [],
      settlement: null,
      roomStats: { onlineViewers: 48, totalLikes: 90, eventsPerSec: 2.4 },
      simulator: {
        enabled: true,
        intensity: 'LIVELY',
        targetBotCount: 25,
        sentimentBias: 0,
        giftFrequency: 'LOW',
        leverageAppetite: 0.3,
      },
      bridge: {
        state: 'DISCONNECTED',
        adapter: 'none',
        connectedBridges: 0,
        eventsReceived: 0,
        eventsPerSec: 0,
      },
      ...overrides,
    };
  }

  it('picks newest timestamp across AUTO_REPLY effect and snapshot.autoReplies[0] and resets on round change or GO_LIVE_CLEAN', () => {
    const snapBase = makeHudSnapshot();
    const olderSnapReply: AutoReplyItem = {
      id: 'ar-1',
      userId: 'u1',
      nickname: '反画饼先锋',
      topic: 'HOW_TO_PLAY',
      topicLabel: '提问玩法',
      replyText: '公屏扣1上冲，扣2下压，扣3落袋！',
      timestamp: 15_200,
      accent: 'cyan',
    };
    const newerEffectReply: AutoReplyItem = {
      id: 'ar-2',
      userId: 'u2',
      nickname: '改稿第八版',
      topic: 'ROAST_BOSS',
      topicLabel: '职场锐评',
      replyText: '看穿老板画饼直接扣2下压，信老板年底换车就扣1上冲！',
      timestamp: 15_900,
      accent: 'gold',
    };

    const roundKey = `2:10000:${snapBase.stock.code}`;

    // Effect newer than snapshot -> picks effect
    expect(
      resolveActiveAutoReply({
        snapshot: { ...snapBase, autoReplies: [olderSnapReply] },
        effectState: { roundKey, reply: newerEffectReply },
        prevSnapshotHadReplies: true,
      })?.id
    ).toBe('ar-2');

    // Snapshot newer than effect -> picks snapshot
    const evenNewerSnapReply: AutoReplyItem = {
      ...olderSnapReply,
      id: 'ar-3',
      timestamp: 16_500,
    };
    expect(
      resolveActiveAutoReply({
        snapshot: { ...snapBase, autoReplies: [evenNewerSnapReply] },
        effectState: { roundKey, reply: newerEffectReply },
        prevSnapshotHadReplies: true,
      })?.id
    ).toBe('ar-3');

    // Round change resets stale effect cleanly
    expect(
      resolveActiveAutoReply({
        snapshot: { ...snapBase, roundId: 3, roundStartedAt: 20_000, autoReplies: [] },
        effectState: { roundKey, reply: newerEffectReply },
        prevSnapshotHadReplies: false,
      })
    ).toBeNull();

    // GO_LIVE_CLEAN emptying snapshot.autoReplies from non-empty -> resets cleanly to idle null
    expect(
      resolveActiveAutoReply({
        snapshot: { ...snapBase, autoReplies: [] },
        effectState: { roundKey, reply: newerEffectReply },
        prevSnapshotHadReplies: true,
      })
    ).toBeNull();
  });

  it('renders non-overlapping top-left geometry, active reply, cold-start idle rotation, clash verdicts, and chroma-safe solid surface', () => {
    expect(STOCK_CATALOG).toHaveLength(12);
    for (const stock of STOCK_CATALOG) {
      const slot0 = resolveIdleHudBody({ stock, serverTime: 1_000 });
      const slot1 = resolveIdleHudBody({ stock, serverTime: 9_000 });
      expect(containsForbiddenStageText(slot0.text)).toBe(false);
      expect(containsForbiddenStageText(slot1.text)).toBe(false);
      expect(slot1.text).toBe(KLINE_HUD_IDLE_PROMPT);
    }

    // Clash pulse momentum verdicts
    expect(
      resolveClashPulseSummary(
        makeHudSnapshot({
          orderFlow: { ...makeHudSnapshot().orderFlow, buyOrderCount10s: 12, sellOrderCount10s: 4 },
        })
      ).verdict
    ).toBe('上冲压制');
    expect(
      resolveClashPulseSummary(
        makeHudSnapshot({
          orderFlow: {
            ...makeHudSnapshot().orderFlow,
            buyOrderCount10s: 3,
            sellOrderCount10s: 10,
            buyRatioPct: 30,
          },
        })
      ).verdict
    ).toBe('下压压制');
    expect(
      resolveClashPulseSummary(
        makeHudSnapshot({
          orderFlow: {
            ...makeHudSnapshot().orderFlow,
            buyOrderCount10s: 5,
            sellOrderCount10s: 5,
            buyRatioPct: 50,
          },
        })
      ).verdict
    ).toBe('势均力敌');

    // Idle cold-start state SSR -> renders NOTHING so top-left stays 100% open & clean!
    const idleHtml = renderToStaticMarkup(
      createElement(KLineTopLeftHud, {
        snapshot: makeHudSnapshot({ autoReplies: [], tradeFeed: [] }),
        bg: 'dark',
        subscribeEffects: () => () => {},
      })
    );
    expect(idleHtml).toBe('');

    // Stale reply (> 4200ms old) also hides cleanly
    const staleReply: AutoReplyItem = {
      id: 'ar-stale-1',
      userId: 'u-old',
      nickname: '老铁甲',
      topic: 'HOW_TO_PLAY',
      topicLabel: '提问玩法',
      replyText: '公屏扣1上冲，扣2下压，扣3落袋！',
      timestamp: 10_000,
      accent: 'cyan',
    };
    expect(isAutoReplyFresh(staleReply, 10_000 + KLINE_HUD_REPLY_TTL_MS)).toBe(true);
    expect(isAutoReplyFresh(staleReply, 10_000 + KLINE_HUD_REPLY_TTL_MS + 1)).toBe(false);
    const staleHtml = renderToStaticMarkup(
      createElement(KLineTopLeftHud, {
        snapshot: makeHudSnapshot({
          serverTime: 16_000,
          autoReplies: [staleReply],
        }),
        bg: 'dark',
        subscribeEffects: () => () => {},
      })
    );
    expect(staleHtml).toBe('');

    // Active fresh reply state + chroma mode (giant 21px pill, NO Module B, opaque #0b1222, zero backdrop-blur, Emerald Green dark / chroma-safe cyan)
    const activeReply: AutoReplyItem = {
      id: 'ar-live-1',
      userId: 'u-roast',
      nickname: '超级长名字的反画饼先锋打工人',
      topic: 'ROAST_BOSS',
      topicLabel: '职场锐评',
      replyText: '老板画的饼比锅还大，扣2直接下压冲锋！',
      timestamp: 16_000,
      accent: 'bear',
    };
    const darkReplyHtml = renderToStaticMarkup(
      createElement(KLineTopLeftHud, {
        snapshot: makeHudSnapshot({
          serverTime: 16_000,
          autoReplies: [activeReply],
        }),
        bg: 'dark',
        subscribeEffects: () => () => {},
      })
    );
    expect(darkReplyHtml).toMatch(/#00d084|#2ef0a5|#34f5ae/i);
    expect(darkReplyHtml).toContain('bg-[#061124]/95');
    const chromaHtml = renderToStaticMarkup(
      createElement(KLineTopLeftHud, {
        snapshot: makeHudSnapshot({
          serverTime: 16_000,
          autoReplies: [activeReply],
          tradeFeed: [
            {
              id: 'tf-1',
              timestamp: 16_000,
              userId: 'u-roast',
              nickname: '工位摸鱼王',
              kind: 'BUY',
              message: '🔥 @工位摸鱼王 站队上冲强势冲锋！',
              price: 102.4,
              highlight: true,
              isBot: false,
            },
          ],
        }),
        bg: 'chroma',
        subscribeEffects: () => () => {},
      })
    );
    expect(chromaHtml).toContain('right-[64px] bottom-[158px] z-[38] min-w-[360px] max-w-[520px]');
    expect(chromaHtml).toContain('border-[2.5px] px-5 py-3.5');
    expect(chromaHtml).toContain('text-[20px]');
    expect(chromaHtml).toContain('text-[28px]');
    expect(chromaHtml).toContain('bg-[#0b1222]');
    expect(chromaHtml).not.toContain('backdrop-blur');
    expect(chromaHtml).not.toContain('dock-headline-shadow');
    expect(chromaHtml).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
    expect(chromaHtml).toContain('@超级长名字的反画…');
    expect(chromaHtml).toContain('拆穿大饼！扣2买跌冲！');
    // Module B completely deleted
    expect(chromaHtml).not.toContain('10秒交锋');
    expect(chromaHtml).not.toContain('🔥 @工位摸鱼王 站队上冲强势冲锋！');

    // Verify KLineGiftLikeGuideHud uses enlarged, de-crowded low-bitrate-proof copy & safe margins
    expect(KLINE_GUIDE_GIFT_LINE).toBe('进队助威+护盾 · 围观直领积分');
    expect(KLINE_GUIDE_LIKE_LINE).toBe('充能赞炮齐射 · 外卖10赞返场');
    for (const guideBg of ['dark', 'chroma'] as const) {
      const guideHtml = renderToStaticMarkup(createElement(KLineGiftLikeGuideHud, { bg: guideBg }));
      expect(guideHtml).toContain('top-[3px] right-[18px] left-[316px]');
      expect(guideHtml).toContain('h-[52px]');
      expect(guideHtml).toContain('px-3.5');
      expect(guideHtml).toContain('text-[16px]');
      expect(guideHtml).toContain('text-[18px]');
      expect(guideHtml).toContain(KLINE_GUIDE_GIFT_LINE);
      expect(guideHtml).toContain(KLINE_GUIDE_LIKE_LINE);
      expect(containsForbiddenStageText(guideHtml)).toBe(false);
      expect(guideHtml.replace(/<[^>]+>/g, ' ').match(STAGE_FORBIDDEN_RE)).toBeNull();
      if (guideBg === 'chroma') {
        expect(guideHtml).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      }
    }

    // SCORE_CHECK reply renders crisp prominent viewer short ID pill (`ID:UIJB`), 🏆 查分结果 badge & giant 38px score (5.5s TTL, dark + chroma safe)
    expect(KLINE_HUD_SCORE_TTL_MS).toBe(5_500);
    expect(resolveHudViewerShortId('host:host_1xcuijb')).toBe('UIJB');
    expect(resolveHudViewerShortId('')).toBeNull();
    expect(resolveHudViewerShortId('   ')).toBeNull();
    expect(resolveHudViewerShortId(undefined)).toBeNull();
    expect(resolveHudViewerShortId(null)).toBeNull();

    const scoreCheckReply: AutoReplyItem = {
      id: 'ar-score-1',
      userId: 'host:host_1xcuijb',
      nickname: '测试员1号',
      topic: 'SCORE_CHECK',
      topicLabel: '战绩播报',
      replyText: '实时战绩 [ID:UIJB]：当前 1,240 分 (+24%) 排全场第 #3，高居前列，稳住榜首节奏！',
      timestamp: 16_000,
      accent: 'cyan',
    };
    // Verify 5.5s extended display window for SCORE_CHECK (visible at +5.0s, hidden at +5.501s)
    const scoreMidHtml = renderToStaticMarkup(
      createElement(KLineTopLeftHud, {
        snapshot: makeHudSnapshot({
          serverTime: 16_000 + 5_000,
          autoReplies: [scoreCheckReply],
        }),
        bg: 'dark',
        subscribeEffects: () => () => {},
      })
    );
    expect(scoreMidHtml).toContain('1,240分 #3！');
    const scoreExpiredHtml = renderToStaticMarkup(
      createElement(KLineTopLeftHud, {
        snapshot: makeHudSnapshot({
          serverTime: 16_000 + KLINE_HUD_SCORE_TTL_MS + 1,
          autoReplies: [scoreCheckReply],
        }),
        bg: 'dark',
        subscribeEffects: () => () => {},
      })
    );
    expect(scoreExpiredHtml).toBe('');

    for (const mode of ['dark', 'chroma'] as const) {
      const scoreHtml = renderToStaticMarkup(
        createElement(KLineTopLeftHud, {
          snapshot: makeHudSnapshot({
            serverTime: 16_000,
            autoReplies: [scoreCheckReply],
          }),
          bg: mode,
          subscribeEffects: () => () => {},
        })
      );
      expect(scoreHtml).toContain('right-[64px] bottom-[158px] z-[38] min-w-[360px] max-w-[520px]');
      expect(scoreHtml).toContain('border-[2.5px] px-5 py-3.5');
      expect(scoreHtml).toContain('text-[20px]');
      expect(scoreHtml).toContain('text-[17px]');
      expect(scoreHtml).toContain('text-[38px]');
      expect(scoreHtml).toContain('leading-[1.12]');
      expect(scoreHtml).toContain('tabular-nums');
      expect(scoreHtml).toContain('text-[#FFFBEB]');
      expect(scoreHtml).toContain('@测试员1号');
      expect(scoreHtml).toContain('data-testid="kline-hud-viewer-id"');
      expect(scoreHtml).toContain('ID:UIJB');
      expect(scoreHtml).toContain('data-testid="kline-hud-score-badge"');
      expect(scoreHtml).toContain('🏆 查分结果');
      expect(scoreHtml).toContain('1,240分 #3！');
      expect(containsForbiddenStageText(scoreHtml)).toBe(false);
      expect(scoreHtml.replace(/<[^>]+>/g, ' ').match(STAGE_FORBIDDEN_RE)).toBeNull();
      if (mode === 'dark') {
        expect(scoreHtml).toContain('bg-[#061124]/95');
        expect(scoreHtml).toContain('border-sky-400/55 bg-sky-500/20 text-sky-100');
      } else {
        expect(scoreHtml).toContain('bg-[#0b1222]');
        expect(scoreHtml).toContain('border-[#38bdf8] bg-[#0b2536] text-[#bae6fd]');
        expect(scoreHtml).not.toContain('shadow-[');
        expect(scoreHtml).not.toContain('backdrop-blur');
        expect(scoreHtml).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      }
    }

    // Verify StageApp relocated KLineTopLeftHud out of K-line into bottom-right safe area (gated by introVisibility & Settlement)
    const stageAppSrc = fs.readFileSync(path.join(CLIENT_ROOT, 'src/stage/StageApp.tsx'), 'utf8');
    const guideMountIdx = stageAppSrc.indexOf('<KLineGiftLikeGuideHud');
    const settlementMountIdx = stageAppSrc.indexOf('<SettlementOverlay');
    const replyHudMountIdx = stageAppSrc.indexOf('<KLineTopLeftHud');
    expect(guideMountIdx).toBeGreaterThan(-1);
    expect(settlementMountIdx).toBeGreaterThan(guideMountIdx);
    expect(replyHudMountIdx).toBeGreaterThan(settlementMountIdx);
    expect(stageAppSrc).toContain("!introVisibility.active && snapshot.phase !== 'SETTLEMENT'");

    // When autoReplyEnabled === false, HUD hides completely
    const disabledHtml = renderToStaticMarkup(
      createElement(KLineTopLeftHud, {
        snapshot: makeHudSnapshot({
          autoReplyEnabled: false,
          autoReplies: [activeReply],
        }),
        bg: 'dark',
        subscribeEffects: () => () => {},
      })
    );
    expect(disabledHtml).toBe('');

    // Ultra-short AutoReply formatter covers ALL 8 topics with zero forbidden words
    const topicSamples: Array<{ topic: AutoReplyItem['topic']; replyText: string; expected?: string }> = [
      { topic: 'HOW_TO_PLAY', replyText: '长文玩法说明', expected: '首发领1000分！1买涨·2买跌·3落袋' },
      { topic: 'ROAST_BOSS', replyText: '老板画大饼', expected: '拆穿大饼！扣2买跌冲！' },
      { topic: 'BULL_CALL', replyText: '买涨冲锋', expected: '买涨点火！扣1冲锋！' },
      { topic: 'BEAR_CALL', replyText: '买跌发力', expected: '买跌集合！扣2发力！' },
      { topic: 'MOUNTAIN_SOS', replyText: '黄袍救援', expected: '黄袍加身！点赞秒返场！' },
      { topic: 'SCORE_CHECK', replyText: '你当前积分 1,240 分，排名 #3！', expected: '1,240分 #3！' },
      { topic: 'SCORE_CHECK', replyText: '战绩 880分 冲锋中', expected: '战绩 880分！' },
      { topic: 'SCORE_CHECK', replyText: '战绩已发送至公屏', expected: '战绩已亮屏！' },
      { topic: 'GIFT_THANKS', replyText: '感谢送礼', expected: '感谢大佬强力助威！' },
      { topic: 'HYPE_BANTER', replyText: '全场氛围拉满', expected: '扣 1 买涨 · 扣 2 买跌！' },
    ];
    for (const sample of topicSamples) {
      const short = formatShortAutoReply(sample);
      if (sample.expected) {
        expect(short).toBe(sample.expected);
      }
      expect(containsForbiddenStageText(short)).toBe(false);
      expect(short.match(STAGE_FORBIDDEN_RE)).toBeNull();
    }

    // Canvas breaking event banner typewriter state reveals progressively over 520ms + 300ms cursor tail
    const bannerSample = '⚡ 趣味事件 · 奶茶续命狂欢';
    const t0 = computeBannerTypewriterState(bannerSample, 0);
    expect(t0.visibleCount).toBe(1);
    expect(t0.isTyping).toBe(true);
    expect(t0.showCursor).toBe(true);

    const tMid = computeBannerTypewriterState(bannerSample, EVENT_BANNER_TYPEWRITER_MS / 2);
    expect(tMid.visibleCount).toBeGreaterThan(1);
    expect(tMid.visibleCount).toBeLessThan(Array.from(bannerSample).length);
    expect(tMid.isTyping).toBe(true);

    const tDone = computeBannerTypewriterState(bannerSample, EVENT_BANNER_TYPEWRITER_MS);
    expect(tDone.visibleText).toBe(bannerSample);
    expect(tDone.isTyping).toBe(false);

    const tAfterTail = computeBannerTypewriterState(
      bannerSample,
      EVENT_BANNER_TYPEWRITER_MS + EVENT_BANNER_CURSOR_TAIL_MS + 10
    );
    expect(tAfterTail.visibleText).toBe(bannerSample);
    expect(tAfterTail.showCursor).toBe(false);

    // Compliance fallback defense on untrusted replyText / nickname / feed
    const badText = ['A', '股', '600519'].join('');
    const defended = sanitizeHudCopy(badText, KLINE_HUD_SAFE_REPLY_FALLBACK);
    expect(containsForbiddenStageText(defended)).toBe(false);
    expect(containsForbiddenStageText(sanitizeHudNickname(badText))).toBe(false);
    expect(
      containsForbiddenStageText(
        formatStandoutFeedLine(
          pickStandoutTradeFeed([
            {
              id: 'tf-bad',
              timestamp: 1000,
              userId: 'u1',
              nickname: 'test',
              kind: 'BUY',
              message: badText,
              price: 100,
            },
          ])
        )
      )
    ).toBe(false);

    // StageAudioEngine AUTO_REPLY cooldown guardrail & Fever Atmosphere muted sync
    expect(SOUND_COOLDOWNS_MS.autoReply).toBeGreaterThanOrEqual(2600);
    const silentEngine = new StageAudioEngine(false);
    expect(() =>
      silentEngine.handleStageEffect({
        id: 'ar-silent',
        type: 'AUTO_REPLY',
        timestamp: 16_000,
        title: 'AI嘴替自动回复',
        autoReply: activeReply,
      })
    ).not.toThrow();
    silentEngine.handleStageEffect({
      id: 'rally-silent',
      type: 'LIKE_CANNON_FIRE',
      timestamp: 16_100,
      title: '赞炮齐射',
      side: 'LONG',
    });
    const feverState = silentEngine.getFeverPulseState(performance.now() + 90);
    expect(feverState.active).toBe(true);
    expect(feverState.theme).toBe('BULL_FEVER');
    expect(feverState.spotlight).toBeCloseTo(0.75, 2);
    silentEngine.dispose();
  });

  it('activates camp VFX fields, Pachinko LED borders, and expanding floor rings accurately across fever themes & sweeps', () => {
    expect(CAMP_AMBIENT_PARTICLE_COUNT).toBe(18);
    expect(CAMP_LED_COUNT).toBeGreaterThanOrEqual(24);

    // Bounded camp sweep list strictly trims oldest entries
    const campSweeps: number[] = [];
    for (let i = 0; i < MAX_CAMP_SWEEPS + 6; i++) {
      pushBounded(campSweeps, i, MAX_CAMP_SWEEPS);
    }
    expect(campSweeps).toHaveLength(MAX_CAMP_SWEEPS);
    expect(campSweeps[0]).toBe(6);

    // Idle balanced state -> no LED/ring activation, 1.0x speed
    const idle = resolveCampVfxActivation({
      buyRatio: 50,
      limitState: 'NORMAL',
      fever: IDLE_FEVER_PULSE,
      hasBullSweep: false,
      hasBearSweep: false,
    });
    expect(idle.bullLedActive).toBe(false);
    expect(idle.bearLedActive).toBe(false);
    expect(idle.bullRingActive).toBe(false);
    expect(idle.bearRingActive).toBe(false);
    expect(idle.bullSpeedMult).toBe(1);
    expect(idle.bearSpeedMult).toBe(1);

    // BULL_FEVER + buyRatio > 55 -> BULL rings, LED chase, and elevated ember speed
    const bullFever = resolveCampVfxActivation({
      buyRatio: 64,
      limitState: 'NORMAL',
      fever: { ...IDLE_FEVER_PULSE, active: true, theme: 'BULL_FEVER', intensity: 0.9, beat: 0.8 },
      hasBullSweep: false,
      hasBearSweep: false,
    });
    expect(bullFever.bullRingActive).toBe(true);
    expect(bullFever.bullLedActive).toBe(true);
    expect(bullFever.bearRingActive).toBe(false);
    expect(bullFever.bullSpeedMult).toBeGreaterThan(2.0);
    expect(bullFever.bearSpeedMult).toBe(1);

    // BEAR_ALARM + buyRatio < 45 -> BEAR rings, LED chase, and elevated shard speed
    const bearAlarm = resolveCampVfxActivation({
      buyRatio: 34,
      limitState: 'NORMAL',
      fever: { ...IDLE_FEVER_PULSE, active: true, theme: 'BEAR_ALARM', intensity: 0.85, beat: 0.6 },
      hasBullSweep: false,
      hasBearSweep: false,
    });
    expect(bearAlarm.bearRingActive).toBe(true);
    expect(bearAlarm.bearLedActive).toBe(true);
    expect(bearAlarm.bullRingActive).toBe(false);
    expect(bearAlarm.bearSpeedMult).toBeGreaterThan(2.0);

    // CHAOS_STORM activates BOTH camps simultaneously
    const chaos = resolveCampVfxActivation({
      buyRatio: 50,
      limitState: 'NORMAL',
      fever: { ...IDLE_FEVER_PULSE, active: true, theme: 'CHAOS_STORM', intensity: 0.9, beat: 0.5 },
      hasBullSweep: false,
      hasBearSweep: false,
    });
    expect(chaos.bullRingActive).toBe(true);
    expect(chaos.bearRingActive).toBe(true);
    expect(chaos.bullLedActive).toBe(true);
    expect(chaos.bearLedActive).toBe(true);

    // Active camp event sweep activates that camp's LED border even when fever is idle
    const sweepOnly = resolveCampVfxActivation({
      buyRatio: 50,
      limitState: 'NORMAL',
      fever: IDLE_FEVER_PULSE,
      hasBullSweep: true,
      hasBearSweep: false,
    });
    expect(sweepOnly.bullLedActive).toBe(true);
    expect(sweepOnly.bearLedActive).toBe(false);
  });

  it('renders 66px enlarged CommentatorNewsDock badges and passes strict green-label compliance for all volume-price labels', () => {
    const snap = makeHudSnapshot({
      activeEvents: [],
    });
    const commHtml = renderToStaticMarkup(
      createElement(CommentatorNewsDock, {
        snapshot: snap,
        bg: 'dark',
        subscribeEffects: () => () => {},
      })
    );
    expect(commHtml).toContain('h-[66px]');
    expect(commHtml).toContain('text-[22px]');
    expect(commHtml).toContain('text-[25px]');
    expect(commHtml).toContain('h-5.5 w-5.5');

    const eventSnap = makeHudSnapshot({
      activeEvents: [
        {
          id: 'ev-test-1',
          templateId: 'viral_hype_wave',
          kind: 'BULL_NEWS',
          title: '奶茶续命Buff',
          headline: '全员能量满格，买涨全线加速！',
          driftPct: 0.02,
          volatilityMult: 1.2,
          startedAt: 10_000,
          endsAt: 25_000,
          severity: 'HIGH',
          category: 'BULL',
        },
      ],
    });
    const eventHtml = renderToStaticMarkup(
      createElement(CommentatorNewsDock, {
        snapshot: eventSnap,
        bg: 'dark',
        subscribeEffects: () => () => {},
      })
    );
    expect(eventHtml).toContain('h-[66px]');
    expect(eventHtml).toContain('text-[22px]');
    expect(eventHtml).toContain('text-[25px]');
    expect(eventHtml).toContain('text-[20px]');

    // Verify all 6 volume-price diagnoses emit distinct regimes cleanly
    const baseline = Array.from({ length: 10 }, (_, i) => ({
      index: i,
      timestamp: 1000 + i * 3000,
      open: 100,
      high: 100.2,
      low: 99.8,
      close: 100.02,
      volume: 100,
      buyVolume: 50,
      sellVolume: 50,
    }));
    const probeBars = [
      { open: 100, close: 100.5, buyVolume: 180, sellVolume: 40 }, // EXPAND_UP
      { open: 100, close: 100.5, buyVolume: 30, sellVolume: 10 }, // DRY_UP
      { open: 100, close: 99.5, buyVolume: 35, sellVolume: 175 }, // EXPAND_DOWN
      { open: 100, close: 99.5, buyVolume: 20, sellVolume: 30 }, // SHRINK_PULLBACK
      { open: 100, close: 100.02, buyVolume: 105, sellVolume: 105 }, // STALL_HIGH_VOL
      { open: 100, close: 100.2, buyVolume: 55, sellVolume: 45 }, // BALANCED
    ];
    const staticLabels = ['红 64%', '绿 36%'];
    for (const txt of staticLabels) {
      expect(containsForbiddenStageText(txt)).toBe(false);
      expect(txt.match(STAGE_FORBIDDEN_RE)).toBeNull();
    }
    const seenKinds = new Set<string>();
    for (const bar of probeBars) {
      const res = diagnoseVolumePriceRegime([
        ...baseline,
        {
          index: 10,
          timestamp: 31_000,
          open: bar.open,
          high: Math.max(bar.open, bar.close) + 0.1,
          low: Math.min(bar.open, bar.close) - 0.1,
          close: bar.close,
          volume: bar.buyVolume + bar.sellVolume,
          buyVolume: bar.buyVolume,
          sellVolume: bar.sellVolume,
        },
      ]);
      seenKinds.add(res.kind);
      expect(res.label.length).toBeGreaterThan(0);
      expect(res.ratioText.length).toBeGreaterThan(0);
    }
    expect(seenKinds.size).toBe(6);
  });
});

describe('Centered Game-Rules Top Bar, FullScreenChuuniOverlay (9+ Modes) & 60fps Pin-Bar Needle', () => {
  it('renders centered mobile-legible 2-row game tag + complete rules top bar with 100% compliant copy & chroma safety', () => {
    expect(STAGE_TOP_GAME_TAG).toBe('🎮 娱乐小游戏');
    expect(STAGE_TOP_GAME_RULES).toBe(
      '直接发弹幕玩！扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋 · 扣 积分 查分'
    );
    expect(STAGE_TOP_GAME_RULES_DETAIL).toBe(
      '单字投500分 · 双字投1000分 · 扣反方向换边 · 走反5点进外卖30秒(点10赞复活)'
    );
    expect(STAGE_BGM_PILL_UP_PREFIX).toBe('🎵 上冲狂飙燃曲中');
    expect(STAGE_BGM_PILL_DOWN_PREFIX).toBe('🎵 下压突袭燃曲中');

    const emojiRe = /\p{Extended_Pictographic}/u;
    for (const copy of [
      STAGE_TOP_GAME_TAG,
      STAGE_TOP_GAME_RULES,
      STAGE_TOP_GAME_RULES_DETAIL,
      STAGE_BGM_PILL_UP_PREFIX,
      STAGE_BGM_PILL_DOWN_PREFIX,
    ]) {
      expect(containsForbiddenStageText(copy)).toBe(false);
      expect(copy.match(STAGE_FORBIDDEN_RE)).toBeNull();
    }
    expect(emojiRe.test(STAGE_TOP_GAME_RULES_DETAIL)).toBe(false);
    expect(STAGE_TOP_GAME_RULES_DETAIL).toContain('单字投500分');
    expect(STAGE_TOP_GAME_RULES_DETAIL).toContain('扣反方向换边');
    expect(STAGE_TOP_GAME_RULES_DETAIL).toContain('走反5点进外卖30秒(点10赞复活)');

    for (const bg of ['dark', 'transparent', 'chroma'] as const) {
      const html = renderToStaticMarkup(
        createElement(StageTopGameRulesBar, {
          bg,
          connectionState: 'connected',
        })
      );
      expect(html).toContain('h-[160px]');
      expect(html).toContain('px-[52px] pb-1');
      expect(html).toContain('justify-center');
      expect(html).toContain('rounded-2xl');
      expect(html).toContain('text-[21px]');
      expect(html).toContain('text-[22px]');
      expect(html).toContain('text-[19.5px]');
      expect(html).toContain('text-[#FDE68A]');
      expect(html).toContain('border-t');
      expect(html).toContain('pt-1');
      expect(html).toContain(STAGE_TOP_GAME_TAG);
      expect(html).toContain(STAGE_TOP_GAME_RULES);
      expect(html).toContain(STAGE_TOP_GAME_RULES_DETAIL);
      expect(html).not.toContain('LIVE ARENA');
      expect(html).not.toContain('多空大乱斗');
      expect(html).not.toContain('Trend Clash Arena');
      expect(html).not.toContain('正在重连互动舞台');

      if (bg === 'chroma') {
        expect(html).toContain('bg-[#0d1426]');
        expect(html).toContain('border-amber-400/35');
        expect(html).not.toContain('border-white/10');
        expect(html).not.toContain('shadow-[');
        expect(html).not.toContain('backdrop-blur');
        expect(html).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      } else {
        expect(html).toContain('border-white/10');
      }
    }

    const reconnectingChromaHtml = renderToStaticMarkup(
      createElement(StageTopGameRulesBar, {
        bg: 'chroma',
        connectionState: 'reconnecting',
      })
    );
    expect(reconnectingChromaHtml).toContain('absolute right-[52px] bottom-2.5');
    expect(reconnectingChromaHtml).toContain('正在重连互动舞台');
    expect(reconnectingChromaHtml).toContain('bg-[#0d1426]');
    expect(reconnectingChromaHtml).toContain(STAGE_TOP_GAME_RULES_DETAIL);
    expect(reconnectingChromaHtml).not.toContain('shadow-[');
    expect(reconnectingChromaHtml).not.toContain('backdrop-blur');
    expect(reconnectingChromaHtml).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
  });

  it('renders full-width 3-row icon-free bottom command instruction card with unmistakable plain-text onboarding, Emerald Green Short pill (dark) & chroma-safe cyan', () => {
    const bottomCopy = [
      STAGE_BOTTOM_CMD_LONG,
      STAGE_BOTTOM_CMD_SHORT,
      STAGE_BOTTOM_CMD_CLOSE,
      STAGE_BOTTOM_CMD_QUERY,
      STAGE_BOTTOM_LIKE_CTA,
      STAGE_BOTTOM_RULES_ROW2,
      STAGE_BOTTOM_RULES_ROW3,
      STAGE_BOTTOM_RULES_NOTE,
    ];

    expect(STAGE_BOTTOM_CMD_LONG).toBe('1/11 买涨');
    expect(STAGE_BOTTOM_CMD_SHORT).toBe('2/22 买跌');
    expect(STAGE_BOTTOM_CMD_CLOSE).toBe('3/33 落袋收分');
    expect(STAGE_BOTTOM_CMD_QUERY).toBe('查/积分 查分');
    expect(STAGE_BOTTOM_LIKE_CTA).toBe('点赞 充能赞炮');
    expect(STAGE_BOTTOM_RULES_ROW2).toBe(
      '【怎么玩】首发送1000分→扣1/11买涨(500/1000)·2/22买跌·3/33落袋保分'
    );
    expect(STAGE_BOTTOM_RULES_ROW3).toBe(
      '扣反方向直接换边 · 走反5点进外卖冷却30秒（狂点10赞立刻复活领500分）'
    );
    expect(STAGE_BOTTOM_RULES_NOTE).toBe(`${STAGE_BOTTOM_RULES_ROW2}\n${STAGE_BOTTOM_RULES_ROW3}`);

    const emojiRe = /\p{Extended_Pictographic}/u;
    for (const text of bottomCopy) {
      expect(containsForbiddenStageText(text)).toBe(false);
      expect(text.match(STAGE_FORBIDDEN_RE)).toBeNull();
      expect(emojiRe.test(text)).toBe(false);
    }

    const expectedPhrases = [
      '1/11 买涨',
      '2/22 买跌',
      '3/33 落袋收分',
      '查/积分 查分',
      '点赞 充能赞炮',
      '【怎么玩】首发送1000分',
      '扣1/11买涨(500/1000)',
      '2/22买跌',
      '3/33落袋保分',
      '扣反方向直接换边',
      '走反5点进外卖冷却30秒',
      '狂点10赞立刻复活领500分',
    ];

    for (const bg of ['dark', 'transparent', 'chroma'] as const) {
      const html = renderToStaticMarkup(createElement(StageBottomCommandCard, { bg }));
      expect(html).not.toContain('pr-[82px]');
      expect(html).toContain('text-[27px]');
      expect(html).toContain('text-[26px]');
      expect(html).toContain('flex-auto');
      expect(html).toContain('w-full');
      expect(html).toContain('anim-cta-pulse relative inline-block');
      expect(html).not.toContain('text-[20px]');
      expect(html).not.toContain('text-[19px]');
      expect(html).not.toContain('text-[18.5px]');
      expect(html).toContain('text-amber-100');
      expect(html).toContain('text-slate-100');
      expect(html).toContain('border-t');
      expect(emojiRe.test(html)).toBe(false);
      expect(html).not.toContain('点赞充炮');

      for (const text of [
        STAGE_BOTTOM_CMD_LONG,
        STAGE_BOTTOM_CMD_SHORT,
        STAGE_BOTTOM_CMD_CLOSE,
        STAGE_BOTTOM_CMD_QUERY,
        STAGE_BOTTOM_LIKE_CTA,
        STAGE_BOTTOM_RULES_ROW2,
        STAGE_BOTTOM_RULES_ROW3,
      ]) {
        expect(html).toContain(text);
      }
      for (const phrase of expectedPhrases) {
        expect(html).toContain(phrase);
      }

      if (bg === 'dark') {
        expect(html).toContain('border-white/10');
        expect(html).toContain('anim-shimmer-fast');
        expect(html).toContain('shadow-[0_0_18px_rgba(255,59,78,0.65)]');
        expect(html).toContain('#00d084');
        expect(html).toContain('#34f5ae');
        expect(html).toContain('border-sky-400/80');
      } else if (bg === 'transparent') {
        expect(html).toContain('stage-glass-transparent');
        expect(html).toContain('border-white/10');
        expect(html).toContain('#00d084');
        expect(html).toContain('border-sky-400/80');
      } else {
        expect(html).toContain('stage-glass-chroma');
        expect(html).toContain('border-slate-600/60');
        expect(html).toContain('#06b6d4');
        expect(html).toContain('#67e8f9');
        expect(html).toContain('#0b2a3e');
        expect(html).toContain('#38bdf8');
        expect(html).not.toContain('border-white/10');
        expect(html).not.toContain('anim-shimmer');
        expect(html).not.toContain('backdrop-blur');
        expect(html).not.toContain('shadow-[');
        expect(html).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      }
    }
  });

  it('covers all 9+ FullScreenChuuniOverlay anime cut-in modes (including PATTERN_SUCCESS_CUTIN, PATTERN_FAILED_CUTIN & NEEDLE_GLASS_SHATTER) with zero forbidden copy, Cyber Blue Bear accents, strict priority throttling & chroma safety', () => {
    expect(CHUUNI_CUTIN_MODES).toHaveLength(9);

    const effectPayloads: ChuuniCutInPayload[] = [];
    const sampleEffects = [
      // 1. BULL_DOMAIN
      { id: 'c-bull-1', type: 'LIMIT_UP_SEAL' as const, timestamp: 1000, title: '顶线封锁', side: 'LONG' as const },
      {
        id: 'c-bull-2',
        type: 'MARKET_EVENT' as const,
        timestamp: 2000,
        title: '奶茶续命Buff',
        severity: 'EXTREME' as const,
        meta: { category: 'BULL' as const, templateId: 'viral_hype_wave' },
      },
      { id: 'c-bull-3', type: 'LIKE_CANNON_FIRE' as const, timestamp: 3000, title: '上冲赞炮', side: 'LONG' as const },
      // 2. BEAR_JUDGMENT
      { id: 'c-bear-1', type: 'LIMIT_DOWN_SEAL' as const, timestamp: 4000, title: '触底满格', side: 'SHORT' as const },
      {
        id: 'c-bear-2',
        type: 'MARKET_EVENT' as const,
        timestamp: 5000,
        title: '突发吐槽潮',
        severity: 'EXTREME' as const,
        meta: { category: 'BEAR' as const, templateId: 'sudden_roast_wave' },
      },
      { id: 'c-bear-3', type: 'LIKE_CANNON_FIRE' as const, timestamp: 6000, title: '下压赞炮', side: 'SHORT' as const },
      // 3. CHAOS_VORTEX
      { id: 'c-chaos-1', type: 'BOARD_BROKEN' as const, timestamp: 7000, title: '极限破封' },
      {
        id: 'c-chaos-2',
        type: 'MARKET_EVENT' as const,
        timestamp: 8000,
        title: '双向极速突刺',
        severity: 'EXTREME' as const,
        meta: { category: 'CHAOS' as const, templateId: 'whipsaw_pinbar' },
      },
      // 4. FREEZE_ZERO
      {
        id: 'c-freeze-1',
        type: 'MARKET_EVENT' as const,
        timestamp: 9000,
        title: '中场冷静暂停',
        severity: 'EXTREME' as const,
        meta: { category: 'FREEZE' as const, templateId: 'midgame_calm_pause' },
      },
      // 5. MIRACLE_RESCUE
      { id: 'c-rescue-1', type: 'FLOOR_TO_CEILING' as const, timestamp: 10000, title: '史诗深V' },
      {
        id: 'c-rescue-2',
        type: 'MARKET_EVENT' as const,
        timestamp: 11000,
        title: '暖风全员返场',
        severity: 'EXTREME' as const,
        meta: { category: 'RESCUE' as const, templateId: 'warm_wind_rescue' },
      },
      // 6. KING_DESCENT (LARGE / WHALE / EPIC / LEGENDARY)
      { id: 'c-king-lg', type: 'GIFT_SPECTACLE' as const, timestamp: 12000, title: '跑车', nickname: '超跑大哥', giftTier: 'LARGE' as const, side: 'LONG' as const },
      { id: 'c-king-wh', type: 'GIFT_SPECTACLE' as const, timestamp: 13000, title: '火箭', nickname: '火箭大佬', giftTier: 'WHALE' as const, side: 'SHORT' as const },
      { id: 'c-king-ep', type: 'GIFT_SPECTACLE' as const, timestamp: 14000, title: '飞艇', nickname: '飞艇战神', giftTier: 'EPIC' as const, side: 'LONG' as const },
      { id: 'c-king-le', type: 'GIFT_SPECTACLE' as const, timestamp: 15000, title: '嘉年华', nickname: '榜一传奇', giftTier: 'LEGENDARY' as const, side: 'LONG' as const },
    ];

    for (const eff of sampleEffects) {
      const payload = resolveStageEffectChuuniCutIn(eff);
      expect(payload).not.toBeNull();
      effectPayloads.push(payload!);
    }

    // Small gifts must NOT trigger full-screen cut-ins
    for (const smallTier of ['MICRO', 'SMALL', 'MEDIUM'] as const) {
      expect(
        resolveStageEffectChuuniCutIn({
          id: `small-${smallTier}`,
          type: 'GIFT_SPECTACLE',
          timestamp: 16000,
          title: '小心心',
          giftTier: smallTier,
          side: 'LONG',
        })
      ).toBeNull();
    }

    // 7. SWORD_SLASH_CROSS (all 4 variants) + NEEDLE_GLASS_SHATTER (stab + snapback)
    const swordPayloads = [
      resolveKLineVfxChuuniCutIn({ kind: 'CROSSOVER', crossKind: 'GOLDEN' }, 17000),
      resolveKLineVfxChuuniCutIn({ kind: 'CROSSOVER', crossKind: 'DEATH' }, 18000),
      resolveKLineVfxChuuniCutIn({ kind: 'RECORD_BREAK', recordKind: 'NEW_HIGH' }, 19000),
      resolveKLineVfxChuuniCutIn({ kind: 'RECORD_BREAK', recordKind: 'NEW_LOW' }, 20000),
    ].filter((p): p is ChuuniCutInPayload => p !== null);
    expect(swordPayloads).toHaveLength(4);
    expect(swordPayloads.map((p) => p.headline)).toEqual([
      '🔥 烈焰交汇觉醒!',
      '⚡ 疾风交汇降临!',
      '👑 刷新最高能量 · 冲破云霄！',
      '⚡ 刷新最低点 · 疾风裂变！',
    ]);

    const needlePayloads = [
      resolveKLineVfxChuuniCutIn({ kind: 'NEEDLE_STAB', dir: 'UP' }, 20_050),
      resolveKLineVfxChuuniCutIn({ kind: 'NEEDLE_STAB', dir: 'DOWN' }, 20_080),
      resolveKLineVfxChuuniCutIn({ kind: 'NEEDLE_SNAPBACK', dir: 'UP' }, 20_110),
      resolveKLineVfxChuuniCutIn({ kind: 'NEEDLE_SNAPBACK', dir: 'DOWN' }, 20_140),
    ].filter((p): p is ChuuniCutInPayload => p !== null);
    expect(needlePayloads).toHaveLength(4);
    expect(needlePayloads[0].headline).toBe('⚡ 向上突刺 · 玻璃震碎！');
    expect(needlePayloads[1].headline).toBe('⚡ 向下突刺 · 屏裂震击！');
    expect(needlePayloads[2].headline).toBe('⚡ 极速回弹 · 破镜反击！');

    // 8 & 9. PATTERN_SUCCESS_CUTIN & PATTERN_FAILED_CUTIN (1.7s, mid-tier priority above sword-slash, below limits/gifts)
    const patternSuccessPayload = resolveKLineVfxChuuniCutIn(
      {
        kind: 'PATTERN_OUTCOME',
        outcome: 'SUCCESS',
        patternName: '高能三角突破',
        category: 'BULLISH',
        reason: '强势突破中轴并站稳确认',
      },
      20_200
    );
    const patternFailedPayload = resolveKLineVfxChuuniCutIn(
      {
        kind: 'PATTERN_OUTCOME',
        outcome: 'FAILED',
        patternName: '双谷反弹突破',
        category: 'BULLISH',
        reason: '反向跌破防线结构失效',
      },
      20_400
    );
    expect(patternSuccessPayload).not.toBeNull();
    expect(patternSuccessPayload!.mode).toBe('PATTERN_SUCCESS_CUTIN');
    expect(patternSuccessPayload!.durationMs).toBe(1700);
    expect(patternSuccessPayload!.badge).toBe('✅ 预言命中');
    expect(patternSuccessPayload!.headline).toBe('能量兑现 · 高能三角突破!');
    expect(patternSuccessPayload!.subtitle).toBe('强势突破中轴并站稳确认');

    expect(patternFailedPayload).not.toBeNull();
    expect(patternFailedPayload!.mode).toBe('PATTERN_FAILED_CUTIN');
    expect(patternFailedPayload!.durationMs).toBe(1700);
    expect(patternFailedPayload!.badge).toBe('💥 剧本反转');
    expect(patternFailedPayload!.headline).toBe('走势击碎 · 双谷反弹突破反转!');
    expect(patternFailedPayload!.subtitle).toBe('反向跌破防线结构失效');

    const allPayloads = [
      ...effectPayloads,
      ...swordPayloads,
      ...needlePayloads,
      patternSuccessPayload!,
      patternFailedPayload!,
    ];
    const coveredModes = new Set<ChuuniCutInMode>(allPayloads.map((p) => p.mode));
    expect(coveredModes.size).toBe(10);
    for (const mode of CHUUNI_CUTIN_MODES) {
      expect(coveredModes.has(mode)).toBe(true);
    }

    // Audit EVERY mode & copy string for strict green-label compliance + dark & chroma rendering
    const seenRenderMode = new Set<ChuuniCutInMode>();
    for (const payload of allPayloads) {
      for (const field of [payload.badge, payload.headline, payload.subtitle, payload.nickname]) {
        if (!field) continue;
        expect(containsForbiddenStageText(field)).toBe(false);
        expect(field.match(STAGE_FORBIDDEN_RE)).toBeNull();
      }

      if (!seenRenderMode.has(payload.mode)) {
        seenRenderMode.add(payload.mode);
        const darkHtml = renderToStaticMarkup(
          createElement(ChuuniCutInView, { cutIn: payload, bg: 'dark' })
        );
        expect(darkHtml).toContain(`data-chuuni-mode="${payload.mode}"`);
        expect(darkHtml).toContain(payload.headline);
        if (payload.mode === 'BEAR_JUDGMENT') {
          expect(darkHtml).toContain('⚠ 警戒 · 警报 ⚠');
          expect(darkHtml).toMatch(/#00d084|#2ef0a5|#34f5ae/i);
        }

        const chromaHtml = renderToStaticMarkup(
          createElement(ChuuniCutInView, { cutIn: payload, bg: 'chroma' })
        );
        expect(chromaHtml).toContain(`data-chuuni-mode="${payload.mode}"`);
        expect(chromaHtml).not.toContain('backdrop-blur');
        expect(chromaHtml).not.toContain('box-shadow');
        expect(chromaHtml).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
      }
    }

    // Adversarial untrusted nickname & event title sanitization guard
    const badText = ['A', '股', '600519'].join('');
    const defendedKing = resolveStageEffectChuuniCutIn({
      id: 'c-bad-king',
      type: 'GIFT_SPECTACLE',
      timestamp: 21000,
      title: '嘉年华',
      nickname: badText,
      giftTier: 'LEGENDARY',
      side: 'LONG',
    });
    expect(defendedKing).not.toBeNull();
    expect(containsForbiddenStageText(defendedKing!.nickname ?? '')).toBe(false);
    expect(containsForbiddenStageText(defendedKing!.headline)).toBe(false);

    // Adversarial untrusted patternName & reason sanitization on PATTERN_OUTCOME cut-ins
    const defendedPatternOutcome = resolveKLineVfxChuuniCutIn(
      {
        kind: 'PATTERN_OUTCOME',
        outcome: 'FAILED',
        patternName: badText,
        category: 'BULLISH',
        reason: badText,
      },
      21_500
    );
    expect(defendedPatternOutcome).not.toBeNull();
    expect(containsForbiddenStageText(defendedPatternOutcome!.headline)).toBe(false);
    expect(containsForbiddenStageText(defendedPatternOutcome!.subtitle ?? '')).toBe(false);

    // Priority ranking & throttling: SWORD_SLASH_CROSS never preempts active major cut-in,
    // PATTERN_SUCCESS_CUTIN / PATTERN_FAILED_CUTIN preempt SWORD_SLASH_CROSS but NEVER override LEGENDARY or LIMIT_UP_SEAL!
    let throttle = createInitialChuuniThrottleState();
    const bullCutIn = resolveStageEffectChuuniCutIn(sampleEffects[1])!;
    const swordCutIn = swordPayloads[0];
    const legCutIn = resolveStageEffectChuuniCutIn(sampleEffects[14])!;
    const cannonCutIn = resolveStageEffectChuuniCutIn(sampleEffects[2])!;
    const limitUpCutIn = resolveStageEffectChuuniCutIn(sampleEffects[0])!;

    // PATTERN_SUCCESS_CUTIN preempts active SWORD_SLASH_CROSS
    const s0 = applyChuuniCutInTrigger(throttle, swordCutIn, 5_000);
    expect(s0.accepted).toBe(true);
    const s1 = applyChuuniCutInTrigger(s0.nextState, patternSuccessPayload!, 5_200);
    expect(s1.accepted).toBe(true);
    expect(s1.nextState.active?.mode).toBe('PATTERN_SUCCESS_CUTIN');

    // PATTERN_FAILED_CUTIN NEVER overrides active LIMIT_UP_SEAL or LEGENDARY gift
    const l0 = applyChuuniCutInTrigger(createInitialChuuniThrottleState(), limitUpCutIn, 8_000);
    expect(l0.accepted).toBe(true);
    expect(applyChuuniCutInTrigger(l0.nextState, patternFailedPayload!, 8_300).accepted).toBe(false);

    const r1 = applyChuuniCutInTrigger(throttle, bullCutIn, 10_000);
    expect(r1.accepted).toBe(true);
    throttle = r1.nextState;

    // SWORD_SLASH_CROSS blocked during active BULL_DOMAIN
    const r2 = applyChuuniCutInTrigger(throttle, swordCutIn, 10_500);
    expect(r2.accepted).toBe(false);

    // LEGENDARY gift preempts active BULL_DOMAIN
    const r3 = applyChuuniCutInTrigger(throttle, legCutIn, 10_600);
    expect(r3.accepted).toBe(true);
    expect(r3.nextState.active?.mode).toBe('KING_DESCENT');
    throttle = r3.nextState;

    // PATTERN_SUCCESS_CUTIN & lower-priority LIKE_CANNON cannot preempt active LEGENDARY
    expect(applyChuuniCutInTrigger(throttle, patternSuccessPayload!, 10_900).accepted).toBe(false);
    const r4 = applyChuuniCutInTrigger(throttle, cannonCutIn, 11_000);
    expect(r4.accepted).toBe(false);

    // SWORD_SLASH_CROSS respects post-major quiet period after LEGENDARY finishes
    const afterMajorEnd = throttle.active!.expiresAt + 100;
    expect(applyChuuniCutInTrigger(throttle, swordCutIn, afterMajorEnd).accepted).toBe(false);
    const afterQuiet = throttle.active!.expiresAt + CHUUNI_SWORD_POST_MAJOR_QUIET_MS + 50;
    expect(applyChuuniCutInTrigger(throttle, swordCutIn, afterQuiet).accepted).toBe(true);

    // LIQUIDATION_BURST clears non-KING_DESCENT cut-ins and suppresses BEAR_JUDGMENT / SWORD_SLASH_CROSS / PATTERN_FAILED_CUTIN
    // during WipeoutStormSpectacle (3.4s) so the K-line grand animation is never hidden behind an unrelated overlay!
    const limitDownCutIn = resolveStageEffectChuuniCutIn(sampleEffects[3])!;
    const preBurst = applyChuuniCutInTrigger(createInitialChuuniThrottleState(), limitDownCutIn, 30_000);
    expect(preBurst.accepted).toBe(true);
    expect(preBurst.nextState.active?.mode).toBe('BEAR_JUDGMENT');

    const yielded = yieldChuuniForLiquidationBurst(preBurst.nextState, 30_100);
    expect(yielded.active).toBeNull();
    expect(applyChuuniCutInTrigger(yielded, swordCutIn, 30_200).accepted).toBe(false);
    expect(applyChuuniCutInTrigger(yielded, patternFailedPayload!, 30_300).accepted).toBe(false);
    expect(applyChuuniCutInTrigger(yielded, limitDownCutIn, 31_000).accepted).toBe(false);
    // WHALE/EPIC/LEGENDARY KING_DESCENT (priority >= 90) still takes precedence if a Carnival arrives
    expect(applyChuuniCutInTrigger(yielded, legCutIn, 31_200).accepted).toBe(true);
    // Once WipeoutStormSpectacle window expires, normal cut-ins resume cleanly
    expect(
      applyChuuniCutInTrigger(
        yielded,
        limitUpCutIn,
        30_100 + CHUUNI_LIQUIDATION_BURST_CLEAR_MS + 50
      ).accepted
    ).toBe(true);
  });

  it('smoothly interpolates 60fps active pin-bar needle tips and flags >0.35% pierce & >=0.45% snap-back recoil', () => {
    expect(NEEDLE_EXTEND_SHADOW_PCT).toBeCloseTo(0.0035, 5);
    expect(NEEDLE_SNAPBACK_RECOIL_PCT).toBeCloseTo(0.0045, 5);

    // 1. Progressive downward stab: displayLow smoothly approaches targetLow (never teleports on frame 1)
    let curHigh = 100;
    let curLow = 100;
    let sawPierce = false;
    for (let f = 0; f < 10; f++) {
      const step = stepActiveNeedleWick({
        prevHigh: curHigh,
        prevLow: curLow,
        targetHigh: 100,
        targetLow: 98.4,
        open: 100,
        livePrice: 99.6,
        dt: 1 / 60,
        prevClose: 100,
      });
      if (f === 0) {
        expect(step.displayLow).toBeLessThan(99.6);
        expect(step.displayLow).toBeGreaterThan(98.5);
      }
      if (step.lowerPierceActive) {
        sawPierce = true;
      }
      curHigh = step.displayHigh;
      curLow = step.displayLow;
    }
    expect(sawPierce).toBe(true);

    // 2. Once settled at extreme low (98.4) and livePrice snaps back >= 0.45% (to 99.7), snap-back sparkle triggers
    const settledSnap = stepActiveNeedleWick({
      prevHigh: 100,
      prevLow: 98.4,
      targetHigh: 100,
      targetLow: 98.4,
      open: 100,
      livePrice: 99.7,
      dt: 1 / 60,
      prevClose: 100,
    });
    expect(settledSnap.lowerExtending).toBe(false);
    expect(settledSnap.lowerRecoilPct).toBeGreaterThanOrEqual(NEEDLE_SNAPBACK_RECOIL_PCT);
    expect(settledSnap.lowerSnapBackReady).toBe(true);

    // 3. Symmetric upward stab + snap-back recoil
    const upperPierce = stepActiveNeedleWick({
      prevHigh: 100.8,
      prevLow: 100,
      targetHigh: 101.8,
      targetLow: 100,
      open: 100,
      livePrice: 100.2,
      dt: 1 / 60,
      prevClose: 100,
    });
    expect(upperPierce.displayHigh).toBeGreaterThan(100.8);
    expect(upperPierce.displayHigh).toBeLessThan(101.8);
    expect(upperPierce.upperPierceActive).toBe(true);

    const upperSnap = stepActiveNeedleWick({
      prevHigh: 101.8,
      prevLow: 100,
      targetHigh: 101.8,
      targetLow: 100,
      open: 100,
      livePrice: 100.3,
      dt: 1 / 60,
      prevClose: 100,
    });
    expect(upperSnap.upperExtending).toBe(false);
    expect(upperSnap.upperRecoilPct).toBeGreaterThanOrEqual(NEEDLE_SNAPBACK_RECOIL_PCT);
    expect(upperSnap.upperSnapBackReady).toBe(true);
  });

  it('tracks 3-stage technical pattern lifecycle (APPEAR / SUCCESS / FAILED) with zero F5 false fires, 14-22 shatter shards, 24 victory sparkles & 100% compliant badges', () => {
    // 1. Zero F5 / mount false fires even when mounted directly on an already-resolved SUCCESS/FAILED pattern
    const mountedOnSuccess = resolvePatternOutcomeTransition(
      { seeded: false, sig: '', outcome: null },
      { id: 'W_BOTTOM', startCandleIndex: 10, outcome: 'SUCCESS' }
    );
    expect(mountedOnSuccess.firedOutcome).toBeNull();
    expect(mountedOnSuccess.next).toEqual({
      seeded: true,
      sig: 'W_BOTTOM:10',
      outcome: 'SUCCESS',
    });

    // Re-observing the same SUCCESS state does not double-fire
    const repeatSuccess = resolvePatternOutcomeTransition(mountedOnSuccess.next, {
      id: 'W_BOTTOM',
      startCandleIndex: 10,
      outcome: 'SUCCESS',
    });
    expect(repeatSuccess.firedOutcome).toBeNull();

    // Brand-new pattern resets tracker silently to PENDING
    const newPattern = resolvePatternOutcomeTransition(repeatSuccess.next, {
      id: 'ASCENDING_TRIANGLE',
      startCandleIndex: 25,
      outcome: 'PENDING',
    });
    expect(newPattern.firedOutcome).toBeNull();
    expect(newPattern.next.sig).toBe('ASCENDING_TRIANGLE:25');
    expect(newPattern.next.outcome).toBe('PENDING');

    // Same pattern transitioning PENDING -> SUCCESS fires cleanly!
    const firedSuccess = resolvePatternOutcomeTransition(newPattern.next, {
      id: 'ASCENDING_TRIANGLE',
      startCandleIndex: 25,
      outcome: 'SUCCESS',
    });
    expect(firedSuccess.firedOutcome).toBe('SUCCESS');

    // Another new pattern transitioning undefined -> FAILED fires cleanly!
    const newBear = resolvePatternOutcomeTransition(firedSuccess.next, {
      id: 'M_TOP',
      startCandleIndex: 42,
      outcome: undefined,
    });
    expect(newBear.firedOutcome).toBeNull();
    const firedFailed = resolvePatternOutcomeTransition(newBear.next, {
      id: 'M_TOP',
      startCandleIndex: 42,
      outcome: 'FAILED',
    });
    expect(firedFailed.firedOutcome).toBe('FAILED');

    // Fast breakout edge case: prev.seeded === true and a new sig arrives ALREADY resolved at SUCCESS/FAILED
    // (skipping an intermediate 250ms PENDING snapshot) MUST fire cleanly instead of being swallowed!
    const fastBreakoutSuccess = resolvePatternOutcomeTransition(firedFailed.next, {
      id: 'GOLDEN_NEEDLE',
      startCandleIndex: 58,
      outcome: 'SUCCESS',
    });
    expect(fastBreakoutSuccess.firedOutcome).toBe('SUCCESS');
    expect(fastBreakoutSuccess.next).toEqual({
      seeded: true,
      sig: 'GOLDEN_NEEDLE:58',
      outcome: 'SUCCESS',
    });

    // Re-observing the same fast-breakout sig does NOT double-fire
    const fastBreakoutRepeat = resolvePatternOutcomeTransition(fastBreakoutSuccess.next, {
      id: 'GOLDEN_NEEDLE',
      startCandleIndex: 58,
      outcome: 'SUCCESS',
    });
    expect(fastBreakoutRepeat.firedOutcome).toBeNull();

    // Fast-fail new sig when already seeded also fires cleanly
    const fastBreakoutFailed = resolvePatternOutcomeTransition(fastBreakoutRepeat.next, {
      id: 'HEAD_SHOULDERS_TOP',
      startCandleIndex: 70,
      outcome: 'FAILED',
    });
    expect(fastBreakoutFailed.firedOutcome).toBe('FAILED');

    // Initial F5 mount (prev.seeded === false) landing on FAILED still stays strictly silent
    const mountedOnFailed = resolvePatternOutcomeTransition(
      { seeded: false, sig: '', outcome: null },
      { id: 'HEAD_SHOULDERS_TOP', startCandleIndex: 70, outcome: 'FAILED' }
    );
    expect(mountedOnFailed.firedOutcome).toBeNull();

    // 2. All Stage 1 / Stage 2A / Stage 2B stamps, badges, and top-left radar chips are 100% green-label compliant
    //    (aligned with harmonize-canvas-dev #338 post-merge canvas strings)
    const appearStamp = formatPatternAppearStampLabel('高能三角突破');
    expect(appearStamp).toBe('📐 潜在结构 · 高能三角突破');
    expect(containsForbiddenStageText(appearStamp)).toBe(false);
    expect(appearStamp.match(STAGE_FORBIDDEN_RE)).toBeNull();

    const successTexts = formatPatternOutcomeTexts(
      'SUCCESS',
      '高能三角突破',
      'BULLISH',
      '强势突破中轴站稳确认'
    );
    expect(successTexts.headline).toBe('✅ 形态兑现 · 高能三角突破!');
    expect(successTexts.reason).toBe('强势突破中轴站稳确认');
    expect(containsForbiddenStageText(successTexts.headline)).toBe(false);
    expect(containsForbiddenStageText(successTexts.reason)).toBe(false);
    expect(successTexts.headline.match(STAGE_FORBIDDEN_RE)).toBeNull();

    const failedTexts = formatPatternOutcomeTexts(
      'FAILED',
      '双谷反弹突破',
      'BULLISH',
      '反向击穿前谷结构失效'
    );
    expect(failedTexts.headline).toBe('💥 形态反转 · 双谷反弹突破失效!');
    expect(failedTexts.reason).toBe('反向击穿前谷结构失效');
    expect(containsForbiddenStageText(failedTexts.headline)).toBe(false);
    expect(containsForbiddenStageText(failedTexts.reason)).toBe(false);
    expect(failedTexts.headline.match(STAGE_FORBIDDEN_RE)).toBeNull();

    // Adversarial sanitization guard on pattern name & reason
    const badInput = ['A', '股', '600519'].join('');
    expect(containsForbiddenStageText(formatPatternAppearStampLabel(badInput))).toBe(false);
    const safeBadOutcome = formatPatternOutcomeTexts('FAILED', badInput, 'BEARISH', badInput);
    expect(containsForbiddenStageText(safeBadOutcome.headline)).toBe(false);
    expect(containsForbiddenStageText(safeBadOutcome.reason)).toBe(false);

    // Top-left radar pill outcome chips (aligned with harmonize-canvas-dev #351: ✅ 兑现 / 💥 反转 / ▲ 上冲 / ▼ 下压 / ◆ 蓄力)
    const successChipDark = getTrendChipStyle({ trendDirection: 'UPTREND', outcome: 'SUCCESS' }, false);
    const successChipChroma = getTrendChipStyle({ trendDirection: 'UPTREND', outcome: 'SUCCESS' }, true);
    const failedChipDark = getTrendChipStyle({ trendDirection: 'DOWNTREND', outcome: 'FAILED' }, false);
    const failedChipChroma = getTrendChipStyle({ trendDirection: 'DOWNTREND', outcome: 'FAILED' }, true);
    const upChip = getTrendChipStyle({ trendDirection: 'UPTREND' }, false);
    const downChip = getTrendChipStyle({ trendDirection: 'DOWNTREND' }, false);
    const rangeChip = getTrendChipStyle({ trendDirection: 'RANGE' }, false);
    expect(successChipDark.label).toBe('✅ 兑现');
    expect(successChipChroma.label).toBe('✅ 兑现');
    expect(failedChipDark.label).toBe('💥 反转');
    expect(failedChipChroma.label).toBe('💥 反转');
    expect(upChip.label).toBe('▲ 上冲');
    expect(downChip.label).toBe('▼ 下压');
    expect(rangeChip.label).toBe('◆ 蓄力');
    for (const chip of [
      successChipDark,
      successChipChroma,
      failedChipDark,
      failedChipChroma,
      upChip,
      downChip,
      rangeChip,
    ]) {
      expect(containsForbiddenStageText(chip.label)).toBe(false);
      expect(chip.label.match(STAGE_FORBIDDEN_RE)).toBeNull();
    }
    expect(successChipChroma.bg).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
    expect(failedChipChroma.bg).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);

    // 3. Shatter shard count strictly within [14, 22] for both explicit geometryLines & fallback box
    const shardsFromGeom = buildPatternShatterShards(
      [
        { x1: 100, y1: 160, x2: 720, y2: 140 },
        { x1: 120, y1: 310, x2: 720, y2: 220 },
      ],
      1337,
      { x: 14, y: 50, w: 800, h: 460 }
    );
    expect(shardsFromGeom.length).toBeGreaterThanOrEqual(PATTERN_FAIL_MIN_SHARDS);
    expect(shardsFromGeom.length).toBeLessThanOrEqual(PATTERN_FAIL_MAX_SHARDS);
    for (const sh of shardsFromGeom) {
      expect(sh.color).not.toMatch(/#00d084|#34f5ae|#10b981/i);
      expect(sh.gravity).toBeGreaterThan(0);
    }

    const shardsFallback = buildPatternShatterShards([], 4242, { x: 14, y: 50, w: 800, h: 460 });
    expect(shardsFallback.length).toBeGreaterThanOrEqual(PATTERN_FAIL_MIN_SHARDS);
    expect(shardsFallback.length).toBeLessThanOrEqual(PATTERN_FAIL_MAX_SHARDS);

    // 4. Success victory burst produces exact 24 sparkles with chroma-safe palette
    const sparklesChroma = buildPatternSuccessSparkles(420, 210, 'BEARISH', 999, true);
    expect(sparklesChroma).toHaveLength(PATTERN_SUCCESS_SPARKLE_COUNT);
    expect(sparklesChroma.every((sp) => !/#00d084|#34f5ae|#10b981/i.test(sp.color))).toBe(true);

    // 5. Canvas2D smoke verification across Stage 1 (1.8s) + Stage 2A/2B (2.6s) in dark & chroma modes
    const noop = () => {};
    const mockGrad = { addColorStop: noop };
    const mockCtx = {
      save: noop,
      restore: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arcTo: noop,
      arc: noop,
      rect: noop,
      clip: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      translate: noop,
      scale: noop,
      fillText: noop,
      setLineDash: noop,
      measureText: (txt: string) => ({ width: txt.length * 14 }),
      createLinearGradient: () => mockGrad,
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      shadowColor: '',
      shadowBlur: 0,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;

    expect(
      drawPatternAppearLockStamp({
        ctx: mockCtx,
        startedAt: 1000,
        patternName: '上升三角突破',
        category: 'BULLISH',
        now: 1400,
        padLeft: 14,
        padTop: 50,
        plotW: 920,
        priceH: 476,
        rightTagReserve: 110,
        isChroma: false,
      })
    ).toBe(true);
    expect(
      drawPatternAppearLockStamp({
        ctx: mockCtx,
        startedAt: 1000,
        patternName: '上升三角突破',
        category: 'BULLISH',
        now: 1000 + PATTERN_APPEAR_STAMP_DURATION_MS + 10,
        padLeft: 14,
        padTop: 50,
        plotW: 920,
        priceH: 476,
        rightTagReserve: 110,
        isChroma: true,
      })
    ).toBe(false);

    for (const outcome of ['SUCCESS', 'FAILED'] as const) {
      for (const isChroma of [false, true]) {
        const vfx = createPatternOutcomeVfx({
          outcome,
          patternName: '高能三角突破',
          category: 'BULLISH',
          reason: outcome === 'SUCCESS' ? '强势突破确认' : '反向剧震失效',
          now: 2000,
          outcomePrice: 103.2,
          outcomeCandleIndex: 18,
          capturedSegments: [{ x1: 120, y1: 180, x2: 680, y2: 140 }],
        });
        expect(vfx.durationMs).toBe(PATTERN_OUTCOME_DURATION_MS);

        const aliveMid = stepAndDrawPatternOutcomeVfx({
          ctx: mockCtx,
          vfx,
          liveSegments: [],
          firstVisibleIndex: 1,
          visibleCount: 30,
          stepX: 20,
          tipX: 600,
          tipY: 200,
          priceToY: () => 200,
          padLeft: 14,
          padTop: 50,
          plotW: 920,
          priceH: 476,
          rightTagReserve: 110,
          now: 2600,
          dt: 1 / 60,
          isChroma,
        });
        expect(aliveMid).toBe(true);
        if (outcome === 'SUCCESS') {
          expect(vfx.sparkles).toHaveLength(PATTERN_SUCCESS_SPARKLE_COUNT);
        } else {
          expect(vfx.shards.length).toBeGreaterThanOrEqual(PATTERN_FAIL_MIN_SHARDS);
          expect(vfx.shards.length).toBeLessThanOrEqual(PATTERN_FAIL_MAX_SHARDS);
        }

        const aliveAfter = stepAndDrawPatternOutcomeVfx({
          ctx: mockCtx,
          vfx,
          liveSegments: [],
          firstVisibleIndex: 1,
          visibleCount: 30,
          stepX: 20,
          tipX: 600,
          tipY: 200,
          priceToY: () => 200,
          padLeft: 14,
          padTop: 50,
          plotW: 920,
          priceH: 476,
          rightTagReserve: 110,
          now: 2000 + PATTERN_OUTCOME_DURATION_MS + 20,
          dt: 1 / 60,
          isChroma,
        });
        expect(aliveAfter).toBe(false);
      }
    }
  });

  it('wires RoundIntroSequence, REPLAY_INTRO, K-line blackout isolation, and SettlementOverlay cinema cues cleanly in StageApp', () => {
    // 1. REPLAY_INTRO detection matches ONLY ROUND_BELL with meta.replayIntro === true
    expect(
      isReplayIntroEffect({
        id: 'replay-1',
        type: 'ROUND_BELL',
        timestamp: 1000,
        title: '🎬 新赛道启动演示',
        meta: { replayIntro: true },
      })
    ).toBe(true);
    expect(
      isReplayIntroEffect({
        id: 'bell-open',
        type: 'ROUND_BELL',
        timestamp: 1000,
        title: '第 2 局开启',
      })
    ).toBe(false);
    expect(
      isReplayIntroEffect({
        id: 'bell-false',
        type: 'ROUND_BELL',
        timestamp: 1000,
        title: '第 2 局开启',
        meta: { replayIntro: false },
      })
    ).toBe(false);
    expect(
      isReplayIntroEffect({
        id: 'other',
        type: 'NEWS_ALERT',
        timestamp: 1000,
        title: '快讯',
        meta: { replayIntro: true },
      })
    ).toBe(false);

    // 2. Live KLineCanvas stays hidden during BLACKOUT & KLINE_ZOOM_LOAD across all bg modes,
    //    hands off smoothly in MODULES_REVEAL, and emits {} at rest (IDLE)
    const blackoutVis = computeRoundIntroTimeline(120, 24).visibility;
    const klineZoomVis = computeRoundIntroTimeline(900, 24).visibility;
    const revealVis = computeRoundIntroTimeline(1950, 24).visibility;

    for (const bg of ['dark', 'transparent', 'chroma'] as const) {
      expect(getKLineIntroContainerStyle(IDLE_ROUND_INTRO_VISIBILITY, bg)).toEqual({});
      expect(getKLineIntroContainerStyle(blackoutVis, bg)).toEqual({
        opacity: 0,
        pointerEvents: 'none',
      });
      expect(getKLineIntroContainerStyle(klineZoomVis, bg)).toEqual({
        opacity: 0,
        pointerEvents: 'none',
      });
      const revealStyle = getKLineIntroContainerStyle(revealVis, bg);
      expect(revealStyle.opacity).toBe(1);
      expect(typeof revealStyle.transition).toBe('string');
      expect(revealStyle.transition).toContain('opacity');
    }

    // 3. Delayed settlement outro music clears FANFARE_START / PODIUM_23 / MVP_CROWN_BURST / WINNERS_WALL_SHIMMER
    expect(SETTLEMENT_MUSIC_DELAY_MS).toBeGreaterThanOrEqual(
      SETTLEMENT_REVEAL_TIMING_MS.winnersWallMs + 600
    );
    expect(resolveSettlementFeverTheme('BULL')).toBe('JACKPOT_GOLD');
    expect(resolveSettlementFeverTheme('DRAW')).toBe('JACKPOT_GOLD');
    expect(resolveSettlementFeverTheme('BEAR')).toBe('BEAR_ALARM');
    expect(resolveSettlementFeverTheme('BEAR', 'FLOOR_TO_CEILING')).toBe('JACKPOT_GOLD');
    expect(resolveSettlementFeverTheme('BULL', 'LIMIT_DOWN_CLOSE')).toBe('BEAR_ALARM');

    // 4. Verify StageApp wires all 5 reveal zones, RoundIntroSequence above stage & below SafeZoneOverlay,
    //    and full-width 988px lower panels + SettlementOverlay (zero right-rail dead gutter)
    const stageSource = fs.readFileSync(path.join(CLIENT_ROOT, 'src/stage/StageApp.tsx'), 'utf8');
    for (const zoneId of ROUND_INTRO_STAGE_ORDER) {
      expect(stageSource).toContain(`getModuleRevealStyle(introVisibility, '${zoneId}')`);
    }
    expect(stageSource).toContain('onIntroCue={handleRoundIntroCue}');
    expect(stageSource).toContain('onVisibilityChange={setIntroVisibility}');
    expect(stageSource).toContain('replayNonce={introReplayNonce}');
    expect(stageSource).toContain('onCinemaCue={handleSettlementCinemaCue}');
    expect(stageSource).toContain('px-[46px]');
    expect(stageSource).toContain('px-[52px]');
    expect(stageSource).toContain('h-[600px]');
    expect(stageSource).not.toContain('pr-[82px]');

    const floorSource = fs.readFileSync(
      path.join(CLIENT_ROOT, 'src/stage/TradingFloorCanvas.tsx'),
      'utf8'
    );
    expect(floorSource).toContain('const VERTICAL_RIGHT_GUTTER = 0;');

    const introSource = fs.readFileSync(
      path.join(CLIENT_ROOT, 'src/stage/components/RoundIntroSequence.tsx'),
      'utf8'
    );
    expect(introSource).toContain('px-[48px]');

    const settlementSource = fs.readFileSync(
      path.join(CLIENT_ROOT, 'src/stage/components/SettlementOverlay.tsx'),
      'utf8'
    );
    expect(settlementSource).toContain('pl-[46px] pr-[46px]');
    expect(settlementSource).toContain('max-w-[988px]');
    expect(settlementSource).not.toContain('pr-[124px]');

    const introIdx = stageSource.indexOf('<RoundIntroSequence');
    const safeZoneIdx = stageSource.indexOf('<SafeZoneOverlay');
    expect(introIdx).toBeGreaterThan(-1);
    expect(safeZoneIdx).toBeGreaterThan(introIdx);
  });

  it('tightens KLineTopLeftHud typewriter cadence (16ms/char) and real-viewer camp-switch dash lerp', () => {
    // 1. Score-query HUD types crisply (~150ms for ~10 chars) while preserving 4.2s read TTL
    expect(KLINE_HUD_TYPEWRITER_CHAR_MS).toBe(16);
    expect(KLINE_HUD_REPLY_TTL_MS).toBe(4_200);
    const sampleScoreLine = formatShortAutoReply({
      topic: 'SCORE_CHECK',
      replyText: '你当前积分 1,240 分，排名 #3！',
    });
    const typingDurationMs = Math.max(0, Array.from(sampleScoreLine).length - 1) * KLINE_HUD_TYPEWRITER_CHAR_MS;
    expect(typingDurationMs).toBeLessThanOrEqual(180);

    // 2. Real viewers dash roughly twice as fast during a zone jump while bots and idle shifts stay smooth
    expect(ACTOR_BASE_LERP).toBe(0.12);
    expect(ACTOR_REAL_VIEWER_ZONE_DASH_LERP).toBeGreaterThanOrEqual(ACTOR_BASE_LERP * 2);
    expect(ACTOR_REAL_VIEWER_ZONE_DASH_LERP).toBeLessThan(0.5);
    expect(ACTOR_ZONE_DASH_DURATION_MS).toBeGreaterThanOrEqual(400);

    const realViewerDash = computeActorMoveLerp({
      isBot: false,
      isParachute: false,
      zoneDashUntil: 1650,
      now: 1100,
    });
    expect(realViewerDash).toEqual({
      lerpX: ACTOR_REAL_VIEWER_ZONE_DASH_LERP,
      lerpY: ACTOR_REAL_VIEWER_ZONE_DASH_LERP,
      isZoneDash: true,
    });

    const realViewerSettled = computeActorMoveLerp({
      isBot: false,
      isParachute: false,
      zoneDashUntil: 1650,
      now: 1650,
    });
    expect(realViewerSettled).toEqual({
      lerpX: ACTOR_BASE_LERP,
      lerpY: ACTOR_BASE_LERP,
      isZoneDash: false,
    });

    const botDuringWindow = computeActorMoveLerp({
      isBot: true,
      isParachute: false,
      zoneDashUntil: 1650,
      now: 1100,
    });
    expect(botDuringWindow).toEqual({
      lerpX: ACTOR_BASE_LERP,
      lerpY: ACTOR_BASE_LERP,
      isZoneDash: false,
    });

    const parachuteDescent = computeActorMoveLerp({
      isBot: false,
      isParachute: true,
      zoneDashUntil: 1650,
      now: 1100,
    });
    expect(parachuteDescent).toEqual({
      lerpX: 0.085,
      lerpY: 0.07,
      isZoneDash: false,
    });

    // Monotonic, zero-overshoot convergence over 10 frames (~167ms at 60fps)
    let realX = 700;
    let botX = 700;
    const targetX = 180;
    for (let f = 0; f < 10; f++) {
      realX += (targetX - realX) * realViewerDash.lerpX;
      botX += (targetX - botX) * botDuringWindow.lerpX;
      expect(realX).toBeGreaterThanOrEqual(targetX);
      expect(botX).toBeGreaterThanOrEqual(targetX);
    }
    const realProgress = (700 - realX) / (700 - targetX);
    const botProgress = (700 - botX) / (700 - targetX);
    expect(realProgress).toBeGreaterThan(0.92);
    expect(realProgress).toBeGreaterThan(botProgress + 0.15);
  });

  it('uses symmetric centered cinema framing (<= 1.08x), native 14-bar canvas camera zoom, full overlay fade, continuous charge audio hook, and chroma-safe aura', () => {
    expect(SURGE_ZOOM_TARGET_SCALE).toBeLessThanOrEqual(1.08);
    expect(SURGE_ZOOM_TARGET_SCALE + SURGE_ZOOM_HOLD_BREATH_AMP).toBeLessThanOrEqual(1.08);
    expect(SURGE_ZOOM_MIN_VISIBLE_BARS).toBe(14);
    expect(containsForbiddenStageText(SURGE_ZOOM_BADGE_UP)).toBe(false);
    expect(containsForbiddenStageText(SURGE_ZOOM_BADGE_DOWN)).toBe(false);
    expect(SURGE_ZOOM_BADGE_UP.match(STAGE_FORBIDDEN_RE)).toBeNull();
    expect(SURGE_ZOOM_BADGE_DOWN.match(STAGE_FORBIDDEN_RE)).toBeNull();

    const stageSource = fs.readFileSync(path.join(CLIENT_ROOT, 'src/stage/StageApp.tsx'), 'utf8');
    expect(stageSource).toContain("transformOrigin = '50% 50%'");
    expect(stageSource).not.toContain("transformOrigin = '100% 50%'");
    expect(stageSource).toContain('updateSurgeChargeAudio');
    expect(stageSource).toContain('ingestSurgeZoomRecordBreak');
    expect(stageSource).toContain('data-testid="kline-surge-overlays-fade"');

    // Both KLineGiftLikeGuideHud and GiftAndSplashOverlay live inside klineHudFadeRef so both fade cleanly to 0
    const fadeIdx = stageSource.indexOf('data-testid="kline-surge-overlays-fade"');
    const guideIdx = stageSource.indexOf('<KLineGiftLikeGuideHud', fadeIdx);
    const giftOverlayIdx = stageSource.indexOf('<GiftAndSplashOverlay', fadeIdx);
    const fadeCloseIdx = stageSource.indexOf('</div>', giftOverlayIdx);
    expect(fadeIdx).toBeGreaterThan(-1);
    expect(guideIdx).toBeGreaterThan(fadeIdx);
    expect(giftOverlayIdx).toBeGreaterThan(guideIdx);
    expect(fadeCloseIdx).toBeGreaterThan(giftOverlayIdx);

    const klineSource = fs.readFileSync(path.join(CLIENT_ROOT, 'src/stage/KLineCanvas.tsx'), 'utf8');
    expect(klineSource).toContain('SURGE_ZOOM_MIN_VISIBLE_BARS');
    expect(klineSource).toContain('surgeZoom.cameraZoom');
    expect(klineSource).toContain('surgeZoom.chargeIntensity');

    const cssSource = fs.readFileSync(path.join(CLIENT_ROOT, 'src/index.css'), 'utf8');
    expect(cssSource).toContain('0 0 0 1.5px var(--surge-accent)');
    expect(cssSource).toContain('#22d3ee');
    expect(cssSource).toContain(
      ".kline-surge-zoom-frame[data-surge-active='true'][data-bg-mode='chroma']"
    );
  });

  it('renders 5-step rotating StageBottomStepGuide at top of footer band with 100% Douyin compliance, low-bitrate typography, 30px HUD clearance & chroma safety', () => {
    expect(STAGE_STEP_ROTATE_MS).toBe(4_000);
    expect(STAGE_ONBOARDING_STEPS).toEqual([
      {
        step: 1,
        tone: 'gold',
        badge: '第 1 步',
        text: '免关注直接玩！首次发弹幕自动送 1,000 虚拟积分上场！',
      },
      {
        step: 2,
        tone: 'bull',
        badge: '第 2 步',
        text: '公屏扣 1 买涨(投500分) · 扣 11 全买涨(投1000分)！',
      },
      {
        step: 3,
        tone: 'bear',
        badge: '第 3 步',
        text: '公屏扣 2 买跌(投500分) · 扣 22 全买跌(投1000分)！',
      },
      {
        step: 4,
        tone: 'sky',
        badge: '第 4 步',
        text: '扣 3/33 落袋保分 · 扣反方向换边 · 扣 积分 查战绩！',
      },
      {
        step: 5,
        tone: 'purple',
        badge: '第 5 步',
        text: '走反 5 点进外卖30秒，狂点 10 赞秒复活！点赞还能充赞炮！',
      },
    ]);

    for (const step of STAGE_ONBOARDING_STEPS) {
      expect(containsForbiddenStageText(step.badge)).toBe(false);
      expect(containsForbiddenStageText(step.text)).toBe(false);
      expect(step.badge.match(STAGE_FORBIDDEN_RE)).toBeNull();
      expect(step.text.match(STAGE_FORBIDDEN_RE)).toBeNull();
    }

    // Default render starts on Step 1 cleanly across dark, transparent & chroma modes
    for (const bg of ['dark', 'transparent', 'chroma'] as const) {
      const defaultHtml = renderToStaticMarkup(createElement(StageBottomStepGuide, { bg }));
      expect(defaultHtml).toContain('data-testid="stage-bottom-step-guide"');
      expect(defaultHtml).toContain('data-step="1"');
      expect(defaultHtml).toContain('第 1 步');
      expect(defaultHtml).toContain(STAGE_ONBOARDING_STEPS[0].text);

      for (let i = 0; i < STAGE_ONBOARDING_STEPS.length; i++) {
        const step = STAGE_ONBOARDING_STEPS[i];
        const html = renderToStaticMarkup(
          createElement(StageBottomStepGuide, { bg, stepIndex: i })
        );
        expect(html).toContain('data-testid="stage-bottom-step-guide"');
        expect(html).toContain(`data-step="${step.step}"`);
        expect(html).toContain(`data-tone="${step.tone}"`);
        expect(html).toContain('h-[74px]');
        expect(html).toContain('text-[19px]');
        expect(html).toContain('text-[23px]');
        expect(html).toContain('whitespace-nowrap');
        expect(html).toContain('anim-step-ticker-in');
        expect(html).toContain('anim-step-ticker-progress');
        expect(html).toContain(step.badge);
        expect(html).toContain(step.text);
        expect(html).toContain('w-7');
        for (let dotNum = 1; dotNum <= 5; dotNum++) {
          expect(html).toContain(`data-step-dot="${dotNum}"`);
        }

        const plainText = html.replace(/<[^>]+>/g, ' ');
        expect(containsForbiddenStageText(plainText)).toBe(false);
        expect(plainText.match(STAGE_FORBIDDEN_RE)).toBeNull();

        if (bg === 'chroma') {
          expect(html).toContain('bg-[#0b1222]');
          expect(html).not.toContain('backdrop-blur');
          expect(html).not.toContain('shadow-[');
          expect(html).not.toContain('dock-headline-shadow');
          expect(html).not.toMatch(CHROMA_FORBIDDEN_GREEN_RE);
          if (step.tone === 'bear') {
            expect(html).toContain('#06b6d4');
            expect(html).toContain('#22d3ee');
          }
        } else {
          expect(html).toContain('dock-headline-shadow');
          if (step.tone === 'bear') {
            expect(html).toContain('#00d084');
            expect(html).toContain('#34f5ae');
          }
        }
      }
    }

    // Verify StageApp footer placement (top of h-[380px] with px-[46px] pt-3, BOTTOM_CMD reveal, old dim watermark removed)
    const stageSource = fs.readFileSync(path.join(CLIENT_ROOT, 'src/stage/StageApp.tsx'), 'utf8');
    expect(stageSource).toContain('h-[380px] shrink-0 flex-col justify-start px-[46px] pt-3');
    expect(stageSource).toContain('<StageBottomStepGuide bg={options.bg} />');
    expect(stageSource).not.toContain('抖音公屏互动区');
    expect(stageSource).not.toContain('opacity-35');

    const footerIdx = stageSource.indexOf('h-[380px] shrink-0 flex-col justify-start px-[46px] pt-3');
    const bottomCmdRevealInFooterIdx = stageSource.indexOf(
      "getModuleRevealStyle(introVisibility, 'BOTTOM_CMD')",
      footerIdx
    );
    const stepGuideMountIdx = stageSource.indexOf('<StageBottomStepGuide', footerIdx);
    expect(footerIdx).toBeGreaterThan(-1);
    expect(bottomCmdRevealInFooterIdx).toBeGreaterThan(footerIdx);
    expect(stepGuideMountIdx).toBeGreaterThan(bottomCmdRevealInFooterIdx);

    const cssSource = fs.readFileSync(path.join(CLIENT_ROOT, 'src/index.css'), 'utf8');
    expect(cssSource).toContain('@keyframes stepTickerIn');
    expect(cssSource).toContain('.anim-step-ticker-in');
    expect(cssSource).toContain('@keyframes stepTickerProgress');
    expect(cssSource).toContain('.anim-step-ticker-progress');
  });
});
