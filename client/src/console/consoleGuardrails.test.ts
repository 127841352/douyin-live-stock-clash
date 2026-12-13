import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KNOWN_DOUYIN_GIFTS,
  MARKET_EVENT_TEMPLATES,
  STOCK_CATALOG,
  TECHNICAL_PATTERN_CATALOG,
  TIMING,
  containsForbiddenStageText,
  formatShortViewerId,
  type BridgeStatusSummary,
  type CareerLeaderboardEntry,
  type GameStateSnapshot,
  type TraderState,
  type WealthLeaderboardEntry,
} from '@livestock/shared';
import {
  CUSTOM_EVENT_DRIFT_MAX_PCT,
  CUSTOM_EVENT_DRIFT_MIN_PCT,
  CUSTOM_EVENT_VOLATILITY_MAX,
  CUSTOM_EVENT_VOLATILITY_MIN,
  MarketDirectorTab,
  SPECTACLE_BUTTONS,
} from './components/MarketDirectorTab';
import {
  CDP_DIRECT_CARD_BADGE,
  CDP_DIRECT_CARD_NAME,
  CDP_DIRECT_DESCRIPTION,
  CDP_DIRECT_VISIBLE_HELPER_TEXT,
  CDP_ROOM_ID_RE,
  DouyinBridgeTab,
  USERSCRIPT_TURBO_VERSION_LABEL,
  extractBridgeLatencyTelemetry,
  extractCdpTelemetry,
  isLoopbackHostname,
  normalizeCdpRoomIdInput,
  validateBridgeWsUrl,
} from './components/DouyinBridgeTab';
import {
  AUTO_REPLY_COMMENT_PRESETS,
  InteractivePlaygroundTab,
  SOLO_TEST_MODE_LABEL,
  SOLO_TEST_VIEWER_NICKNAME,
  buildSoloTestInjectRequest,
} from './components/InteractivePlaygroundTab';
import {
  LeaderboardAvatarCell,
  ObsAndRankingsTab,
  PORTRAIT_OBS_CANVAS,
  WALLET_QUICK_CHIPS,
  WALLET_REASON_PLACEHOLDER,
  buildPortraitStageUrl,
  formatWalletLiveBadge,
  isEditableRealViewerId,
} from './components/ObsAndRankingsTab';
import {
  TelemetryHeader,
  computeRoundCountdown,
  shouldShowSimulatorWarning,
} from './components/TelemetryHeader';
import {
  BROWSER_INGEST_GUIDANCE,
  BROWSER_INGEST_VERIFIED_BADGE,
  BROWSER_INGEST_WAITING_BADGE,
  FOLLOW_GATE_REASSURANCE_NOTE,
  getBrowserIngestDiagnostics,
  isBridgeEffectivelyConnected,
} from './bridgeDiagnostics';
import {
  SAMPLE_VIEWER_NAMES,
  deriveConsoleUserId,
  formatCountdown as formatConsoleCountdown,
  generateRandomChineseNickname,
} from './format';
import { formatCountdown as formatStageCountdown } from '../stage/formatters';
import {
  STAGE_WS_HEARTBEAT_INTERVAL_MS,
  STAGE_WS_LIVENESS_TIMEOUT_MS,
  createStageSocketConnection,
  type StageSocketState,
} from '../net/useStageSocket';
import {
  BRIDGE_CDP_CONFIG_ENDPOINT,
  CONSOLE_WS_HEARTBEAT_INTERVAL_MS,
  CONSOLE_WS_LIVENESS_TIMEOUT_MS,
  DEFAULT_CDP_CONFIG,
  GO_LIVE_CLEAN_ENDPOINT,
  GO_LIVE_CLEAN_SUCCESS_TOAST,
  HOST_WALLETS_ENDPOINT,
  HOST_WALLET_ADJUST_ENDPOINT,
  HOST_WALLET_MAX_BALANCE,
  HOST_WALLET_REASON_MAX_LEN,
  adjustHostWalletApi,
  buildGoLiveCleanRequest,
  buildHostWalletAdjustPayload,
  buildHostWalletsUrl,
  clampWalletBalance,
  computeWalletBalancePreview,
  createConsoleSocketConnection,
  fetchCdpConfig,
  fetchHostWalletsApi,
  formatHostWalletAdjustSuccessToast,
  parseWalletAmountInput,
  type HostWalletEntry,
} from './useConsoleApi';
import type { RealGiftCookieAlertState, WsConnectionState } from './types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONSOLE_FORBIDDEN_RE =
  /(?:A股|港股|香港|美股|涨停|跌停|炸板|地天板|天地板|开户|销户|证券|券商|股票|股市|¥|元|万|亿|本金|资金|盈利|红包|多头红军|红军|绿军|天台|爆仓|平仓|杠杆|梭哈|庄家|散户|游资|私募|央行|韭菜|股神|筹码|狂刷|豪刷|1抖币|MA5|MA10|\bVOL\b|昨收|\b10x\b|\b5x\b|\b2x\b|🎰|主板|科创|交易员|卧槽|牛逼|核按钮|核爆|血战|暴力|空军|多军|股价|封板|收益率|启动金|现金|赌博|押注|下注|LiveStock|多空|多头|空头|做多|做空|看涨|看跌|拉升|砸盘|买力|卖力|买单|卖单|买卖|量能|放量|缩量|无量|均量|金叉|死叉|支撑|阻力|压力|颈线|头肩顶|双底|双顶|插针|推盘|盘手|盘面|盘口|盘王|反手|止损|开盘|收盘|开仓|清仓|满仓|涨跌|暴涨|暴跌|上涨|下跌|行情|大单|K\s*线|k\s*线|宏观|加息|降息|灰犀牛|黑天鹅|流动性|抄底|洗盘|破位|回踩|持仓|波段|±20%|±10%|Trend Clash Arena)/g;

const OWNED_CONSOLE_UI_FILES = [
  'ConsoleApp.tsx',
  'format.ts',
  'useConsoleApi.ts',
  'components/TelemetryHeader.tsx',
  'components/MarketDirectorTab.tsx',
  'components/InteractivePlaygroundTab.tsx',
  'components/DouyinBridgeTab.tsx',
  'components/ObsAndRankingsTab.tsx',
] as const;

function createMockSnapshot(overrides?: Partial<GameStateSnapshot>): GameStateSnapshot {
  const stock = STOCK_CATALOG[0];
  return {
    serverTime: 10_000,
    roundId: 1,
    phase: 'MORNING_SESSION',
    phaseLabel: '红绿激战',
    phaseEndsAt: 70_000,
    phaseRemainingSec: 60,
    paused: false,
    requireFollowToTrade: true,
    cooldownSeconds: 45,
    stock,
    prevClose: 100,
    currentPrice: 101.25,
    changeAmount: 1.25,
    changePct: 0.0125,
    highPrice: 102.5,
    lowPrice: 99.5,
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
      index: 1,
      timestamp: 10_000,
      open: 100,
      high: 101.5,
      low: 99.8,
      close: 101.25,
      volume: 120,
      buyVolume: 70,
      sellVolume: 50,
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
      windowBuyPower: 520,
      windowSellPower: 480,
      windowNetPower: 40,
      buyRatioPct: 52,
      sellRatioPct: 48,
      activeBuyers: 12,
      activeSellers: 10,
      activeBuyScore: 12_000,
      activeSellScore: 10_000,
      buyOrderCount10s: 5,
      sellOrderCount10s: 4,
      autonomousWeight: 0.6,
      crowdWeight: 0.4,
      lastAutonomousDeltaPct: 0.001,
      lastCrowdDeltaPct: 0.0005,
    },
    likeCannon: {
      bullLikes: 50,
      bearLikes: 40,
      targetLikes: 240,
      bullTriggerCount: 0,
      bearTriggerCount: 0,
    },
    hype: {
      current: 50,
      target: 240,
      totalLikesThisRound: 90,
      ralliesTriggered: 0,
    },
    sentiment: {
      bullCount: 12,
      bearCount: 10,
      cashCount: 5,
      rooftopCount: 2,
      bullNotional: 12_000,
      bearNotional: 10_000,
      bullPowerPct: 52,
    },
    traders: [],
    totalTraderCount: 27,
    leaderboard: [],
    tradeFeed: [],
    nextStockCandidates: [],
    settlement: null,
    roomStats: { onlineViewers: 40, totalLikes: 90, eventsPerSec: 1.5 },
    simulator: {
      enabled: true,
      intensity: 'LIVELY',
      targetBotCount: 24,
      sentimentBias: 0,
      giftFrequency: 'MEDIUM',
      leverageAppetite: 0.3,
    },
    bridge: {
      state: 'CONNECTED',
      adapter: 'simulator',
      connectedBridges: 0,
      eventsReceived: 0,
      eventsPerSec: 0,
    },
    ...overrides,
  };
}

const EMPTY_COOKIE_ALERT: RealGiftCookieAlertState = {
  realChatCount: 0,
  realGiftCount: 0,
  firstRealChatAt: null,
  elapsedSecWithoutGift: 0,
  shouldWarnMissingGiftCookie: false,
};

describe('MarketDirectorTab compliance & slider clamp alignment', () => {
  it('aligns custom event sliders exactly with server clamps (5.5% drift, 2.2x volatility)', () => {
    expect(CUSTOM_EVENT_DRIFT_MIN_PCT).toBe(0.5);
    expect(CUSTOM_EVENT_DRIFT_MAX_PCT).toBe(5.5);
    expect(CUSTOM_EVENT_VOLATILITY_MIN).toBe(1.0);
    expect(CUSTOM_EVENT_VOLATILITY_MAX).toBe(2.2);

    const html = renderToStaticMarkup(
      createElement(MarketDirectorTab, {
        compact: false,
        snapshot: createMockSnapshot(),
        stocks: STOCK_CATALOG,
        eventTemplates: MARKET_EVENT_TEMPLATES,
        patterns: TECHNICAL_PATTERN_CATALOG,
        busyKey: null,
        onTriggerPattern: async () => true,
        onUpdateRules: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onControlRound: async () => true,
      })
    );

    expect(html).toContain('max="5.5"');
    expect(html).toContain('max="2.2"');
    expect(html).not.toContain('max="8"');
    expect(html).not.toContain('max="2.5"');
    // Default title/headline are compliant, so alert banner must not render initially
    expect(html).not.toContain('合规拦截：检测到舞台敏感词');
  });

  it('renders all 16 pro-macro MARKET_EVENT_TEMPLATES with count badge 16 and 15:00 phase durations', () => {
    expect(MARKET_EVENT_TEMPLATES).toHaveLength(16);

    const html = renderToStaticMarkup(
      createElement(MarketDirectorTab, {
        compact: false,
        snapshot: createMockSnapshot({
          phase: 'MORNING_SESSION',
          phaseRemainingSec: TIMING.PHASE_DURATIONS_SEC.MORNING_SESSION,
        }),
        stocks: STOCK_CATALOG,
        eventTemplates: MARKET_EVENT_TEMPLATES,
        patterns: TECHNICAL_PATTERN_CATALOG,
        busyKey: null,
        onTriggerPattern: async () => true,
        onUpdateRules: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onControlRound: async () => true,
      })
    );

    expect(html).toContain('全部 (16)');
    expect(html).toContain('上冲加速 (6)');
    expect(html).toContain('下压推进 (5)');
    expect(html).toContain('风暴震荡 (3)');
    expect(html).toContain('全员回血 (1)');
    expect(html).toContain('冰封暂停 (1)');
    expect(html).toContain('>16<');

    for (const tpl of MARKET_EVENT_TEMPLATES) {
      expect(html, `missing event template: ${tpl.id}`).toContain(tpl.title);
    }

    // 15:00 active battle total + phase duration labels (00:15, 06:00, 03:00, 00:20)
    expect(html).toContain('对战总时长 15:00');
    expect(html).toContain('06:00');
    expect(html).toContain('03:00');
    expect(html).toContain('00:15');
    expect(html).toContain('00:20');
  });

  it('catches forbidden OCR and Unicode-obfuscated phrases via containsForbiddenStageText', () => {
    for (const bad of ['A股大涨', '600519', 'A🔥股', '開戶福利', '天台见', '涨停封板', '100x']) {
      expect(containsForbiddenStageText(bad)).toBe(true);
    }
    for (const good of ['导播突发热搜', '【导播特讯】全网话题瞬间爆火，红绿双方展开巅峰拉扯！']) {
      expect(containsForbiddenStageText(good)).toBe(false);
      expect(good.match(CONSOLE_FORBIDDEN_RE)).toBeNull();
    }
  });

  it('renders both 1-click SURGE_ZOOM_UP and SURGE_ZOOM_DOWN full-screen zoom spectacle buttons with 100% Douyin compliance', () => {
    const actions = SPECTACLE_BUTTONS.map((btn) => btn.action);
    expect(actions).toEqual([
      'NEEDLE_UP',
      'NEEDLE_DOWN',
      'BREAK_HIGH',
      'BREAK_LOW',
      'SURGE_ZOOM_UP',
      'SURGE_ZOOM_DOWN',
      'REPLAY_INTRO',
    ]);

    const upBtn = SPECTACLE_BUTTONS.find((btn) => btn.action === 'SURGE_ZOOM_UP');
    const downBtn = SPECTACLE_BUTTONS.find((btn) => btn.action === 'SURGE_ZOOM_DOWN');
    expect(upBtn?.label).toBe('🔍 上冲全屏特写');
    expect(downBtn?.label).toBe('🔍 下压全屏特写');

    for (const btn of SPECTACLE_BUTTONS) {
      expect(
        containsForbiddenStageText(btn.label),
        `forbidden term in spectacle button label: ${btn.label}`
      ).toBe(false);
      expect(
        containsForbiddenStageText(btn.hint),
        `forbidden term in spectacle button hint: ${btn.hint}`
      ).toBe(false);
      expect(btn.label.match(CONSOLE_FORBIDDEN_RE)).toBeNull();
      expect(btn.hint.match(CONSOLE_FORBIDDEN_RE)).toBeNull();
    }

    for (const compact of [false, true]) {
      const html = renderToStaticMarkup(
        createElement(MarketDirectorTab, {
          compact,
          snapshot: createMockSnapshot(),
          stocks: STOCK_CATALOG,
          eventTemplates: MARKET_EVENT_TEMPLATES,
          patterns: TECHNICAL_PATTERN_CATALOG,
          busyKey: null,
          onTriggerPattern: async () => true,
          onUpdateRules: async () => true,
          onTriggerEvent: async () => true,
          onNudgePrice: async () => true,
          onControlRound: async () => true,
        })
      );

      expect(html).toContain('🔍 上冲全屏特写');
      expect(html).toContain('🔍 下压全屏特写');
      expect(html).toContain('⚡ 向上突刺');
      expect(html).toContain('⚡ 向下突刺');
      expect(html).toContain('🔥 刷新最高能量');
      expect(html).toContain('⚡ 刷新最低谷值');
      expect(html).toContain('🎬 预览新局开场');
    }
  });

  it('contains ZERO P0 forbidden securities/K-line/finance terms across all 8 owned Studio Console source files', () => {
    const violations: string[] = [];
    for (const relPath of OWNED_CONSOLE_UI_FILES) {
      const absPath = path.join(__dirname, relPath);
      const source = fs.readFileSync(absPath, 'utf8');
      const lines = source.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const cleanedLine = lines[i].replace(/@livestock\/shared/g, '');
        const match = cleanedLine.match(CONSOLE_FORBIDDEN_RE);
        if (match) {
          violations.push(`${relPath}:${i + 1} [${match.join(', ')}]`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

describe('ObsAndRankingsTab portrait-only OBS URL Builder (9:16 抖音竖屏)', () => {
  it('locks OBS Browser Source to 9:16 1080×1920 60fps with zero landscape/16:9 options', () => {
    expect(PORTRAIT_OBS_CANVAS.width).toBe(1080);
    expect(PORTRAIT_OBS_CANVAS.height).toBe(1920);
    expect(PORTRAIT_OBS_CANVAS.fps).toBe(60);

    const url = buildPortraitStageUrl('http://127.0.0.1:3001', {
      bg: 'transparent',
      audio: true,
      safezone: false,
      obs: true,
    });
    expect(url).toBe(
      'http://127.0.0.1:3001/stage?layout=vertical&bg=transparent&audio=1&safezone=0&obs=1'
    );

    const html = renderToStaticMarkup(
      createElement(ObsAndRankingsTab, {
        compact: false,
        snapshot: createMockSnapshot(),
        careerLeaderboard: [],
        wealthLeaderboard: [],
        roundHistory: [],
        busyKey: null,
        onRefreshRankings: async () => {},
        onControlRound: async () => true,
        onNotify: () => {},
      })
    );

    expect(html).toContain('抖音竖屏专版 · 1080×1920');
    expect(html).toContain('1080 × 1920');
    expect(html).toContain('60 FPS');
    expect(html).toContain('layout=vertical');
    expect(html).not.toContain('横屏');
    expect(html).not.toContain('16:9');
    expect(html).not.toContain('landscape');
    expect(html).not.toContain('1920×1080');
  });
});

describe('DouyinBridgeTab wsUrl validation', () => {
  it('accepts loopback ws:// and wss:// URLs with no error or warning', () => {
    for (const url of [
      'ws://127.0.0.1:8757/ws',
      'ws://localhost:1088/ws',
      'wss://127.0.0.1:8888',
      'ws://[::1]:8888/ws',
      'ws://127.0.0.2:8757/ws',
      '  WS://127.0.0.1:8757/ws  ',
    ]) {
      const res = validateBridgeWsUrl(url);
      expect(res.valid, url).toBe(true);
      expect(res.isLoopback, url).toBe(true);
      expect(res.error, url).toBeUndefined();
      expect(res.warning, url).toBeUndefined();
    }
  });

  it('rejects empty, non-ws protocols, and malformed URLs before configureBridge', () => {
    for (const bad of [
      '',
      '   ',
      'http://127.0.0.1:8757/ws',
      'https://127.0.0.1:8757/ws',
      'file:///etc/passwd',
      'javascript:alert(1)',
      '127.0.0.1:8757/ws',
      'ws://',
      'wss://',
      'ws://127.0.0.1:notaport/ws',
    ]) {
      const res = validateBridgeWsUrl(bad);
      expect(res.valid, bad).toBe(false);
      expect(res.error, bad).toBeTruthy();
    }
  });

  it('flags non-loopback ws:// and wss:// URLs with an inline warning hint', () => {
    for (const remote of [
      'ws://192.168.1.50:8757/ws',
      'wss://bridge.example.com/ws',
      'ws://localhost.evil.com:8757/ws',
      'ws://127.0.0.1.evil.com:8757/ws',
    ]) {
      const res = validateBridgeWsUrl(remote);
      expect(res.valid, remote).toBe(true);
      expect(res.isLoopback, remote).toBe(false);
      expect(res.error, remote).toBeUndefined();
      expect(res.warning, remote).toContain('BRIDGE_ALLOW_REMOTE_WS=1');
    }

    expect(isLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('192.168.0.1')).toBe(false);
    expect(isLoopbackHostname('127.999.0.1')).toBe(false);
  });
});

describe('TelemetryHeader simulator-active warning pill', () => {
  it('shows warning pill when external bridge adapter is active AND simulator is enabled', () => {
    const snapshot = createMockSnapshot({
      simulator: {
        enabled: true,
        intensity: 'LIVELY',
        targetBotCount: 24,
        sentimentBias: 0,
        giftFrequency: 'MEDIUM',
        leverageAppetite: 0.3,
      },
    });
    const externalBridge: BridgeStatusSummary = {
      state: 'CONNECTED',
      adapter: 'browser-ingest',
      connectedBridges: 0,
      eventsReceived: 12,
      eventsPerSec: 1.2,
    };

    expect(shouldShowSimulatorWarning(externalBridge, snapshot)).toBe(true);

    for (const compact of [false, true]) {
      const html = renderToStaticMarkup(
        createElement(TelemetryHeader, {
          compact,
          wsState: 'OPEN',
          snapshot,
          bridgeStatus: externalBridge,
          giftCookieAlert: EMPTY_COOKIE_ALERT,
          busyKey: null,
          onPauseToggle: () => {},
          onNextRound: () => {},
          onReconnectWs: () => {},
          onOpenBridgeTab: () => {},
        })
      );
      expect(html).toContain('⚠ 模拟观众开启中');
    }
  });

  it('hides warning pill when adapter is simulator, none, or simulator is disabled', () => {
    const simEnabledSnapshot = createMockSnapshot({
      bridge: {
        state: 'CONNECTED',
        adapter: 'simulator',
        connectedBridges: 0,
        eventsReceived: 0,
        eventsPerSec: 0,
      },
    });
    const simDisabledSnapshot = createMockSnapshot({
      simulator: {
        enabled: false,
        intensity: 'QUIET',
        targetBotCount: 0,
        sentimentBias: 0,
        giftFrequency: 'LOW',
        leverageAppetite: 0.1,
      },
    });
    const externalBridge: BridgeStatusSummary = {
      state: 'CONNECTED',
      adapter: 'dyhub',
      connectedBridges: 1,
      eventsReceived: 100,
      eventsPerSec: 4.5,
    };
    const simBridge: BridgeStatusSummary = {
      state: 'CONNECTED',
      adapter: 'simulator',
      connectedBridges: 0,
      eventsReceived: 0,
      eventsPerSec: 0,
    };
    const noneBridge: BridgeStatusSummary = {
      state: 'DISCONNECTED',
      adapter: 'none',
      connectedBridges: 0,
      eventsReceived: 0,
      eventsPerSec: 0,
    };

    expect(shouldShowSimulatorWarning(simBridge, simEnabledSnapshot)).toBe(false);
    expect(shouldShowSimulatorWarning(noneBridge, simEnabledSnapshot)).toBe(false);
    expect(shouldShowSimulatorWarning(externalBridge, simDisabledSnapshot)).toBe(false);
    expect(shouldShowSimulatorWarning(externalBridge, null)).toBe(false);

    const html = renderToStaticMarkup(
      createElement(TelemetryHeader, {
        compact: false,
        wsState: 'OPEN',
        snapshot: simDisabledSnapshot,
        bridgeStatus: externalBridge,
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        onPauseToggle: () => {},
        onNextRound: () => {},
        onReconnectWs: () => {},
        onOpenBridgeTab: () => {},
      })
    );
    expect(html).not.toContain('⚠ 模拟观众开启中');
  });

  it('computes unified 15:00 (900s) active round countdown across trading phases and per-phase timers for PRE_OPEN/SETTLEMENT', () => {
    // Active trading total = 360 + 360 + 180 = 900s (15:00)
    const morningStart = computeRoundCountdown('MORNING_SESSION', 360);
    expect(morningStart.isActiveTrading).toBe(true);
    expect(morningStart.remainingSec).toBe(900);
    expect(morningStart.totalSec).toBe(900);
    expect(morningStart.remainingPct).toBeCloseTo(100, 3);
    expect(morningStart.isFinalSprint).toBe(false);

    const middayStart = computeRoundCountdown('MIDDAY_EVENT', 360);
    expect(middayStart.remainingSec).toBe(540);
    expect(middayStart.remainingPct).toBeCloseTo(60, 3);

    const closingStart = computeRoundCountdown('CLOSING_BELL', 180);
    expect(closingStart.remainingSec).toBe(180);
    expect(closingStart.remainingPct).toBeCloseTo(20, 3);
    expect(closingStart.isFinalSprint).toBe(false);

    const closingUrgent = computeRoundCountdown('CLOSING_BELL', 25);
    expect(closingUrgent.remainingSec).toBe(25);
    expect(closingUrgent.isFinalSprint).toBe(true);

    const preOpen = computeRoundCountdown('PRE_OPEN', 15);
    expect(preOpen.isActiveTrading).toBe(false);
    expect(preOpen.remainingSec).toBe(15);
    expect(preOpen.totalSec).toBe(TIMING.PHASE_DURATIONS_SEC.PRE_OPEN);

    const settlement = computeRoundCountdown('SETTLEMENT', 12);
    expect(settlement.isActiveTrading).toBe(false);
    expect(settlement.remainingSec).toBe(12);
    expect(settlement.totalSec).toBe(TIMING.PHASE_DURATIONS_SEC.SETTLEMENT);

    const html = renderToStaticMarkup(
      createElement(TelemetryHeader, {
        compact: false,
        wsState: 'OPEN',
        snapshot: createMockSnapshot({
          phase: 'MORNING_SESSION',
          phaseRemainingSec: 360,
        }),
        bridgeStatus: null,
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        onPauseToggle: () => {},
        onNextRound: () => {},
        onReconnectWs: () => {},
        onOpenBridgeTab: () => {},
      })
    );
    expect(html).toContain('15:00');
    expect(html).toContain('整局 15:00');
    expect(html).toContain('阶段剩 06:00');
  });
});

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  closeCalls: Array<{ code?: number; reason?: string }> = [];

  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  /** Simulates a half-open browser close where TCP FIN never arrives promptly */
  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    this.readyState = MockWebSocket.CLOSING;
  }

  triggerOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.({});
  }

  triggerMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  triggerClose(): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({});
  }
}

describe('6-hour unattended WS liveness watchdog (useStageSocket & useConsoleApi)', () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    MockWebSocket.instances = [];
    (globalThis as unknown as { WebSocket: typeof MockWebSocket }).WebSocket = MockWebSocket;
  });

  afterEach(() => {
    vi.useRealTimers();
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = originalWebSocket;
  });

  it('Stage socket forcibly closes a silent half-open socket after >40s and auto-reconnects', () => {
    expect(STAGE_WS_HEARTBEAT_INTERVAL_MS).toBe(15_000);
    expect(STAGE_WS_LIVENESS_TIMEOUT_MS).toBe(40_000);

    const states: StageSocketState[] = [];
    const controller = createStageSocketConnection('ws://127.0.0.1:3001/ws/stage', {
      onStateChange: (s) => states.push(s),
      onMessage: () => {},
    });

    expect(MockWebSocket.instances).toHaveLength(1);
    const first = MockWebSocket.instances[0];
    first.triggerOpen();
    expect(states.at(-1)).toBe('connected');

    // 15s and 30s heartbeats send ping and keep socket open
    vi.advanceTimersByTime(15_000);
    expect(first.closeCalls).toHaveLength(0);
    vi.advanceTimersByTime(15_000);
    expect(first.closeCalls).toHaveLength(0);

    // 45s (> 40_000ms without any server message): watchdog forcibly closes & schedules reconnect
    vi.advanceTimersByTime(15_000);
    expect(first.closeCalls).toHaveLength(1);
    expect(first.closeCalls[0].code).toBe(4000);
    expect(states.at(-1)).toBe('reconnecting');

    // Exponential backoff (500ms on 1st retry) opens a fresh socket
    vi.advanceTimersByTime(500);
    expect(MockWebSocket.instances).toHaveLength(2);
    const second = MockWebSocket.instances[1];
    second.triggerOpen();
    expect(states.at(-1)).toBe('connected');

    controller.dispose();
  });

  it('Stage socket stays healthy for 6 continuous hours when server replies with pong or state:snapshot', () => {
    const controller = createStageSocketConnection('ws://127.0.0.1:3001/ws/stage', {
      onStateChange: () => {},
      onMessage: () => {},
    });

    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();

    // 6 hours = 1,440 × 15s intervals; alternate pong and state:snapshot
    const snapshot = createMockSnapshot();
    for (let i = 0; i < 1440; i++) {
      vi.advanceTimersByTime(15_000);
      if (i % 2 === 0) {
        ws.triggerMessage({ type: 'pong', ts: Date.now() });
      } else {
        ws.triggerMessage({ type: 'state:snapshot', payload: snapshot });
      }
    }

    expect(MockWebSocket.instances).toHaveLength(1);
    expect(ws.closeCalls).toHaveLength(0);
    controller.dispose();
  });

  it('Console socket forcibly closes a silent half-open socket after >40s and auto-reconnects', () => {
    expect(CONSOLE_WS_HEARTBEAT_INTERVAL_MS).toBe(15_000);
    expect(CONSOLE_WS_LIVENESS_TIMEOUT_MS).toBe(40_000);

    const states: WsConnectionState[] = [];
    const controller = createConsoleSocketConnection('ws://127.0.0.1:3001/ws/console', {
      onStateChange: (s) => states.push(s),
      onMessage: () => {},
    });

    expect(MockWebSocket.instances).toHaveLength(1);
    const first = MockWebSocket.instances[0];
    first.triggerOpen();
    expect(states.at(-1)).toBe('OPEN');

    // Receiving a snapshot at 30s refreshes lastServerActivityAt, preventing a false trigger at 45s
    vi.advanceTimersByTime(30_000);
    first.triggerMessage({ type: 'state:snapshot', payload: createMockSnapshot() });
    vi.advanceTimersByTime(15_000); // 15s since snapshot
    expect(first.closeCalls).toHaveLength(0);

    // Silence for >40s after that snapshot (15s + 15s + 15s = 45s since snapshot)
    vi.advanceTimersByTime(30_000);
    expect(first.closeCalls).toHaveLength(1);
    expect(first.closeCalls[0].code).toBe(4000);
    expect(states.at(-1)).toBe('RECONNECTING');

    // Backoff (1000ms on first retry) opens a fresh socket
    vi.advanceTimersByTime(1_000);
    expect(MockWebSocket.instances).toHaveLength(2);
    const second = MockWebSocket.instances[1];
    second.triggerOpen();
    expect(states.at(-1)).toBe('OPEN');

    // Manual reconnect replaces socket cleanly
    controller.reconnect();
    expect(second.closeCalls).toHaveLength(1);
    expect(MockWebSocket.instances).toHaveLength(3);

    controller.dispose();
    expect(states.at(-1)).toBe('CLOSED');
    vi.advanceTimersByTime(60_000);
    expect(MockWebSocket.instances).toHaveLength(3);
  });
});

describe('Launch-Night P0/P1 Host Console live-ops upgrades', () => {
  it('aligns Console formatCountdown rounding (Math.ceil) 100% with Broadcast Stage formatters', () => {
    for (const sec of [-5, 0, 0.01, 0.49, 0.99, 1, 14.1, 14.9, 59.01, 60, 899.2, 900]) {
      expect(formatConsoleCountdown(sec), `sec=${sec}`).toBe(formatStageCountdown(sec));
    }
    expect(formatConsoleCountdown(undefined)).toBe('00:00');
    expect(formatConsoleCountdown(null)).toBe('00:00');
  });

  it('builds GO_LIVE_CLEAN payload targeting /api/host/control and surfaces 1-click button & ack badge across Header, Playground, and Bridge tabs', () => {
    expect(GO_LIVE_CLEAN_ENDPOINT).toBe('/api/host/control');
    expect(buildGoLiveCleanRequest()).toEqual({
      action: 'GO_LIVE_CLEAN',
      includeHostTestUsers: true,
    });
    expect(buildGoLiveCleanRequest(false)).toEqual({
      action: 'GO_LIVE_CLEAN',
      includeHostTestUsers: false,
    });

    const headerHtml = renderToStaticMarkup(
      createElement(TelemetryHeader, {
        compact: false,
        wsState: 'OPEN',
        snapshot: createMockSnapshot(),
        bridgeStatus: null,
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        goLiveCleanAck: true,
        onPauseToggle: () => {},
        onNextRound: () => {},
        onGoLiveClean: () => {},
        onReconnectWs: () => {},
        onOpenBridgeTab: () => {},
      })
    );
    expect(headerHtml).toContain('🚀 正式开播清场');
    expect(headerHtml).toContain(GO_LIVE_CLEAN_SUCCESS_TOAST);

    const playgroundOnHtml = renderToStaticMarkup(
      createElement(InteractivePlaygroundTab, {
        compact: false,
        snapshot: createMockSnapshot(),
        gifts: KNOWN_DOUYIN_GIFTS,
        busyKey: null,
        goLiveCleanAck: true,
        onInjectAction: async () => true,
        onUpdateSimulator: async () => true,
        onGoLiveClean: async () => true,
        onTriggerPattern: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onNotify: () => {},
      })
    );
    expect(playgroundOnHtml).toContain('🚀 正式开播清场');
    expect(playgroundOnHtml).toContain(GO_LIVE_CLEAN_SUCCESS_TOAST);
    expect(playgroundOnHtml).toContain('关闭右侧开关将自动清空场上全部 AI 模拟观众');

    const playgroundOffHtml = renderToStaticMarkup(
      createElement(InteractivePlaygroundTab, {
        compact: false,
        snapshot: createMockSnapshot({
          simulator: {
            enabled: false,
            intensity: 'QUIET',
            targetBotCount: 25,
            sentimentBias: 0,
            giftFrequency: 'LOW',
            leverageAppetite: 0.2,
          },
        }),
        gifts: KNOWN_DOUYIN_GIFTS,
        busyKey: null,
        onInjectAction: async () => true,
        onUpdateSimulator: async () => true,
        onGoLiveClean: async () => true,
        onTriggerPattern: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onNotify: () => {},
      })
    );
    expect(playgroundOffHtml).toContain('模拟引擎已关闭（场上 AI 模拟观众已自动清场）');

    const bridgeHtml = renderToStaticMarkup(
      createElement(DouyinBridgeTab, {
        compact: false,
        bridgeStatus: {
          state: 'CONNECTING',
          adapter: 'browser-ingest',
          connectedBridges: 0,
          eventsReceived: 0,
          eventsPerSec: 0,
          verifiedLiveFrame: false,
        },
        eventLogs: [],
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        requireFollowToTrade: true,
        busyKey: null,
        goLiveCleanAck: true,
        onConfigureBridge: async () => true,
        onStopBridge: async () => true,
        onGoLiveClean: async () => true,
        onUpdateRules: async () => true,
        onClearLogs: () => {},
        onResetGiftCookieAlert: () => {},
        onNotify: () => {},
      })
    );
    expect(bridgeHtml).toContain('🚀 正式开播清场');
    expect(bridgeHtml).toContain(GO_LIVE_CLEAN_SUCCESS_TOAST);
  });

  it('shows AMBER awaiting-heartbeat diagnostics (NEVER green 在线/运行中) for unverified browser-ingest and GREEN verified signal with live telemetry once verified', () => {
    const now = Date.now();
    const awaitingConnecting: BridgeStatusSummary = {
      state: 'CONNECTING',
      adapter: 'browser-ingest',
      connectedBridges: 0,
      eventsReceived: 0,
      eventsPerSec: 0,
      verifiedLiveFrame: false,
    };
    const awaitingUnverifiedConnected: BridgeStatusSummary = {
      state: 'CONNECTED',
      adapter: 'browser-ingest',
      connectedBridges: 0,
      eventsReceived: 0,
      eventsPerSec: 0,
      verifiedLiveFrame: false,
    };
    const verifiedLive: BridgeStatusSummary = {
      state: 'CONNECTED',
      adapter: 'browser-ingest',
      connectedBridges: 0,
      eventsReceived: 88,
      eventsPerSec: 4.2,
      verifiedLiveFrame: true,
      hookMode: 'hybrid',
      domObservers: 3,
      lastHeartbeatAt: now - 4_000,
      lastEventAt: now - 2_000,
    };

    for (const unverified of [awaitingConnecting, awaitingUnverifiedConnected]) {
      expect(isBridgeEffectivelyConnected(unverified)).toBe(false);
      const diag = getBrowserIngestDiagnostics(unverified, now);
      expect(diag.isAwaitingHeartbeat).toBe(true);
      expect(diag.isVerifiedLive).toBe(false);

      const bridgeHtml = renderToStaticMarkup(
        createElement(DouyinBridgeTab, {
          compact: false,
          bridgeStatus: unverified,
          eventLogs: [],
          giftCookieAlert: EMPTY_COOKIE_ALERT,
          busyKey: null,
          onConfigureBridge: async () => true,
          onStopBridge: async () => true,
          onClearLogs: () => {},
          onResetGiftCookieAlert: () => {},
          onNotify: () => {},
        })
      );
      expect(bridgeHtml).toContain(BROWSER_INGEST_WAITING_BADGE);
      expect(bridgeHtml).toContain(BROWSER_INGEST_GUIDANCE);
      expect(bridgeHtml).not.toContain(BROWSER_INGEST_VERIFIED_BADGE);
      expect(bridgeHtml).not.toContain('运行中');

      const headerHtml = renderToStaticMarkup(
        createElement(TelemetryHeader, {
          compact: false,
          wsState: 'OPEN',
          snapshot: createMockSnapshot({ bridge: unverified }),
          bridgeStatus: unverified,
          giftCookieAlert: EMPTY_COOKIE_ALERT,
          busyKey: null,
          onPauseToggle: () => {},
          onNextRound: () => {},
          onReconnectWs: () => {},
          onOpenBridgeTab: () => {},
        })
      );
      expect(headerHtml).toContain(BROWSER_INGEST_WAITING_BADGE);
      expect(headerHtml).not.toContain('>在线<');
      expect(headerHtml).not.toContain(BROWSER_INGEST_VERIFIED_BADGE);
    }

    expect(isBridgeEffectivelyConnected(verifiedLive)).toBe(true);
    const verifiedDiag = getBrowserIngestDiagnostics(verifiedLive, now);
    expect(verifiedDiag.isVerifiedLive).toBe(true);
    expect(verifiedDiag.hookMode).toBe('hybrid');
    expect(verifiedDiag.domObservers).toBe(3);
    expect(verifiedDiag.secondsSinceHeartbeat).toBe(4);
    expect(verifiedDiag.secondsSinceEvent).toBe(2);

    const verifiedBridgeHtml = renderToStaticMarkup(
      createElement(DouyinBridgeTab, {
        compact: false,
        bridgeStatus: verifiedLive,
        eventLogs: [],
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        onConfigureBridge: async () => true,
        onStopBridge: async () => true,
        onClearLogs: () => {},
        onResetGiftCookieAlert: () => {},
        onNotify: () => {},
      })
    );
    expect(verifiedBridgeHtml).toContain(BROWSER_INGEST_VERIFIED_BADGE);
    expect(verifiedBridgeHtml).toContain('hybrid');
    expect(verifiedBridgeHtml).toContain('挂载容器: 3');
    expect(verifiedBridgeHtml).toContain('累计事件: 88');
    expect(verifiedBridgeHtml).not.toContain(BROWSER_INGEST_WAITING_BADGE);

    const verifiedHeaderHtml = renderToStaticMarkup(
      createElement(TelemetryHeader, {
        compact: false,
        wsState: 'OPEN',
        snapshot: createMockSnapshot({ bridge: verifiedLive }),
        bridgeStatus: verifiedLive,
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        onPauseToggle: () => {},
        onNextRound: () => {},
        onReconnectWs: () => {},
        onOpenBridgeTab: () => {},
      })
    );
    expect(verifiedHeaderHtml).toContain(BROWSER_INGEST_VERIFIED_BADGE);
    expect(verifiedHeaderHtml).toContain('hybrid');
    expect(verifiedHeaderHtml).toContain('挂载容器: 3');
  });

  it('surfaces the followStatus=0 reassurance note on MarketDirectorTab, InteractivePlaygroundTab, and DouyinBridgeTab', () => {
    const marketHtml = renderToStaticMarkup(
      createElement(MarketDirectorTab, {
        compact: false,
        snapshot: createMockSnapshot(),
        stocks: STOCK_CATALOG,
        eventTemplates: MARKET_EVENT_TEMPLATES,
        patterns: TECHNICAL_PATTERN_CATALOG,
        busyKey: null,
        onTriggerPattern: async () => true,
        onUpdateRules: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onControlRound: async () => true,
      })
    );
    expect(marketHtml).toContain(FOLLOW_GATE_REASSURANCE_NOTE);

    const playgroundHtml = renderToStaticMarkup(
      createElement(InteractivePlaygroundTab, {
        compact: false,
        snapshot: createMockSnapshot(),
        gifts: KNOWN_DOUYIN_GIFTS,
        busyKey: null,
        onInjectAction: async () => true,
        onUpdateSimulator: async () => true,
        onTriggerPattern: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onNotify: () => {},
      })
    );
    expect(playgroundHtml).toContain(FOLLOW_GATE_REASSURANCE_NOTE);

    const bridgeHtml = renderToStaticMarkup(
      createElement(DouyinBridgeTab, {
        compact: false,
        bridgeStatus: null,
        eventLogs: [],
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        requireFollowToTrade: true,
        busyKey: null,
        onConfigureBridge: async () => true,
        onStopBridge: async () => true,
        onUpdateRules: async () => true,
        onClearLogs: () => {},
        onResetGiftCookieAlert: () => {},
        onNotify: () => {},
      })
    );
    expect(bridgeHtml).toContain(FOLLOW_GATE_REASSURANCE_NOTE);
  });

  it('dynamically tracks live likeCannon.targetLikes (>=240) on the cannon burst button', () => {
    const defaultHtml = renderToStaticMarkup(
      createElement(InteractivePlaygroundTab, {
        compact: false,
        snapshot: createMockSnapshot({
          likeCannon: {
            bullLikes: 30,
            bearLikes: 20,
            targetLikes: 240,
            bullTriggerCount: 0,
            bearTriggerCount: 0,
          },
        }),
        gifts: KNOWN_DOUYIN_GIFTS,
        busyKey: null,
        onInjectAction: async () => true,
        onUpdateSimulator: async () => true,
        onTriggerPattern: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onNotify: () => {},
      })
    );
    expect(defaultHtml).toContain('+240 充爆赞炮');
    expect(defaultHtml).not.toContain('+100 充赞炮');

    const surgeHtml = renderToStaticMarkup(
      createElement(InteractivePlaygroundTab, {
        compact: false,
        snapshot: createMockSnapshot({
          likeCannon: {
            bullLikes: 120,
            bearLikes: 90,
            targetLikes: 420,
            bullTriggerCount: 1,
            bearTriggerCount: 0,
          },
        }),
        gifts: KNOWN_DOUYIN_GIFTS,
        busyKey: null,
        onInjectAction: async () => true,
        onUpdateSimulator: async () => true,
        onTriggerPattern: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onNotify: () => {},
      })
    );
    expect(surgeHtml).toContain('+420 充爆赞炮');
  });

  it('renders SQLite leaderboard avatars with referrerPolicy="no-referrer", no crossOrigin, and clean initial-letter fallback on error', () => {
    const validHtml = renderToStaticMarkup(
      createElement(LeaderboardAvatarCell, {
        avatarUrl: 'https://p3-webcast.douyinpic.com/img/avatar.jpg',
        nickname: '深V逆转大师',
      })
    );
    expect(validHtml).toContain('<img');
    expect(validHtml).toContain('referrerPolicy="no-referrer"');
    expect(validHtml.toLowerCase()).not.toContain('crossorigin');

    const failedHtml = renderToStaticMarkup(
      createElement(LeaderboardAvatarCell, {
        avatarUrl: 'https://p3-webcast.douyinpic.com/img/expired.jpg',
        nickname: '深V逆转大师',
        failed: true,
      })
    );
    expect(failedHtml).not.toContain('<img');
    expect(failedHtml).toContain('bg-gradient-to-br');
    expect(failedHtml).toContain('>深<');

    const entry: CareerLeaderboardEntry = {
      rank: 1,
      userId: 'uid_999',
      nickname: '冲锋老炮阿强',
      avatarUrl: 'https://p3-webcast.douyinpic.com/img/avatar2.jpg',
      totalScore: 2500,
      careerExp: 480,
      rankTierId: 'gold',
      rankTierName: '趋势舵手',
      rankIcon: '🏆',
      totalRounds: 5,
      totalProfit: 1500,
      bestRoundRoi: 0.42,
      championships: 2,
      top3Count: 4,
      liquidationCount: 1,
      winStreak: 2,
      badges: [],
      isBot: false,
    };
    const tableHtml = renderToStaticMarkup(
      createElement(ObsAndRankingsTab, {
        compact: false,
        snapshot: createMockSnapshot(),
        careerLeaderboard: [entry],
        wealthLeaderboard: [],
        roundHistory: [],
        busyKey: null,
        onRefreshRankings: async () => {},
        onControlRound: async () => true,
        onNotify: () => {},
      })
    );
    expect(tableHtml).toContain('referrerPolicy="no-referrer"');
    expect(tableHtml.toLowerCase()).not.toContain('crossorigin');
  });

  it('contains ZERO forbidden compliance words across all new Host Console copy', () => {
    const newCopyStrings = [
      '🚀 正式开播清场',
      GO_LIVE_CLEAN_SUCCESS_TOAST,
      BROWSER_INGEST_WAITING_BADGE,
      BROWSER_INGEST_VERIFIED_BADGE,
      BROWSER_INGEST_GUIDANCE,
      FOLLOW_GATE_REASSURANCE_NOTE,
      '已关闭模拟观众并自动清空场上 AI 角色',
      '关闭右侧开关将自动清空场上全部 AI 模拟观众',
      '✓ 模拟引擎已关闭（场上 AI 模拟观众已自动清场）',
      '+240 充爆赞炮',
      '⚡ 开播直连流程：Chrome 油猴接入 → 核验绿灯心跳 → 正式开播清场',
      '停模拟 + 清空模拟与测试角色 + 开纯净新局（保留真观众永久积分）',
    ];
    for (const copy of newCopyStrings) {
      expect(containsForbiddenStageText(copy), `forbidden word hit in: ${copy}`).toBe(false);
    }
  });

  it('surfaces AI auto-reply rule switch in MarketDirectorTab, 4 comment presets in InteractivePlaygroundTab, and compliant workplace nicknames', () => {
    const marketOnHtml = renderToStaticMarkup(
      createElement(MarketDirectorTab, {
        compact: false,
        snapshot: createMockSnapshot({ autoReplyEnabled: true }),
        stocks: STOCK_CATALOG,
        eventTemplates: MARKET_EVENT_TEMPLATES,
        patterns: TECHNICAL_PATTERN_CATALOG,
        busyKey: null,
        onTriggerPattern: async () => true,
        onUpdateRules: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onControlRound: async () => true,
      })
    );
    expect(marketOnHtml).toContain('🤖 AI 评论自动回复（舞台左上角嘴替）');
    expect(marketOnHtml).toContain('aria-label="🤖 AI 评论自动回复（舞台左上角嘴替）" aria-checked="true"');

    const marketOffHtml = renderToStaticMarkup(
      createElement(MarketDirectorTab, {
        compact: false,
        snapshot: createMockSnapshot({ autoReplyEnabled: false }),
        stocks: STOCK_CATALOG,
        eventTemplates: MARKET_EVENT_TEMPLATES,
        patterns: TECHNICAL_PATTERN_CATALOG,
        busyKey: null,
        onTriggerPattern: async () => true,
        onUpdateRules: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onControlRound: async () => true,
      })
    );
    expect(marketOffHtml).toContain('aria-label="🤖 AI 评论自动回复（舞台左上角嘴替）" aria-checked="false"');

    const playgroundHtml = renderToStaticMarkup(
      createElement(InteractivePlaygroundTab, {
        compact: false,
        snapshot: createMockSnapshot(),
        gifts: KNOWN_DOUYIN_GIFTS,
        busyKey: null,
        onInjectAction: async () => true,
        onUpdateSimulator: async () => true,
        onTriggerPattern: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onNotify: () => {},
      })
    );
    expect(playgroundHtml).toContain('💬 模拟观众评论（测试舞台左上角 AI 自动回复）');
    expect(AUTO_REPLY_COMMENT_PRESETS).toHaveLength(4);
    for (const preset of AUTO_REPLY_COMMENT_PRESETS) {
      expect(playgroundHtml).toContain(preset.label);
      expect(containsForbiddenStageText(preset.label)).toBe(false);
      expect(containsForbiddenStageText(preset.text)).toBe(false);
      expect(preset.label.match(CONSOLE_FORBIDDEN_RE)).toBeNull();
      expect(preset.text.match(CONSOLE_FORBIDDEN_RE)).toBeNull();
    }
    expect(AUTO_REPLY_COMMENT_PRESETS.map((p) => p.label)).toEqual([
      '💬 问「怎么玩呀？」',
      '👔 吐槽「老板又在画大饼！」',
      '🔥 喊「上冲还能继续狂飙吗？」',
      '🛵 喊「黄袍加身送外卖救命」',
    ]);

    // Verify workplace/roast nicknames in SAMPLE_VIEWER_NAMES with 0 forbidden words
    for (const expectedName of [
      '反画饼先锋',
      '改稿第八版',
      '工位摸鱼王',
      '发际线守卫',
      '早八受难人',
    ]) {
      expect(SAMPLE_VIEWER_NAMES).toContain(expectedName);
    }
    for (const name of SAMPLE_VIEWER_NAMES) {
      expect(containsForbiddenStageText(name), `forbidden viewer name: ${name}`).toBe(false);
      expect(name.match(CONSOLE_FORBIDDEN_RE), `P0 forbidden viewer name: ${name}`).toBeNull();
    }
    for (let i = 0; i < 15; i++) {
      const nick = generateRandomChineseNickname();
      expect(containsForbiddenStageText(nick)).toBe(false);
      expect(nick.match(CONSOLE_FORBIDDEN_RE)).toBeNull();
    }
  });

  it('renders Host Console BGM rhythm engine strip with discovered tracks, auto-trigger rules, and 3 test/stop buttons', () => {
    const html = renderToStaticMarkup(
      createElement(MarketDirectorTab, {
        compact: false,
        snapshot: createMockSnapshot(),
        stocks: STOCK_CATALOG,
        eventTemplates: MARKET_EVENT_TEMPLATES,
        patterns: TECHNICAL_PATTERN_CATALOG,
        bgmCatalog: {
          tracks: [
            {
              id: 't1',
              name: '霓虹节拍',
              filename: '霓虹节拍.mp3',
              url: '/bgm/%E9%9C%93%E8%99%B9%E8%8A%82%E6%8B%8D.mp3',
              sizeBytes: 141111,
              mtimeMs: 1700000000000,
              mood: 'ANY',
            },
            {
              id: 't2',
              name: '霓虹节拍(1)',
              filename: '霓虹节拍(1).mp3',
              url: '/bgm/%E9%9C%93%E8%99%B9%E8%8A%82%E6%8B%8D(1).mp3',
              sizeBytes: 238286,
              mtimeMs: 1700000001000,
              mood: 'BULL',
            },
          ],
          directory: 'bgm',
          scannedAt: 1700000002000,
        },
        busyKey: null,
        onTriggerPattern: async () => true,
        onUpdateRules: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onControlRound: async () => true,
        onRefreshBgmCatalog: async () => null,
        onControlBgm: async () => true,
      })
    );

    expect(html).toContain('🎵 上冲/下压高燃 BGM 律动引擎（bgm/ 目录）');
    expect(html).toContain('当前曲库: 2 首 · 拖入新 MP3 自动识别');
    expect(html).toContain('刷新曲库');
    expect(html).toContain('霓虹节拍.mp3');
    expect(html).toContain('霓虹节拍(1).mp3');
    const wideThresholdBadge = '高能场: 突破 ±8/14/20点 或 10秒急变≥5.5点 · 35秒冷却';
    const standardThresholdBadge = '标准场: 突破 ±4.5/7.5/10点 或 10秒急变≥3.2点 · 35秒冷却';
    const idleSilenceBadge = '无人互动自动静默';
    expect(html).toContain(wideThresholdBadge);
    expect(html).toContain(standardThresholdBadge);
    expect(html).toContain(idleSilenceBadge);
    expect(containsForbiddenStageText(wideThresholdBadge)).toBe(false);
    expect(containsForbiddenStageText(standardThresholdBadge)).toBe(false);
    expect(containsForbiddenStageText(idleSilenceBadge)).toBe(false);
    expect(wideThresholdBadge.match(CONSOLE_FORBIDDEN_RE)).toBeNull();
    expect(standardThresholdBadge.match(CONSOLE_FORBIDDEN_RE)).toBeNull();
    expect(idleSilenceBadge.match(CONSOLE_FORBIDDEN_RE)).toBeNull();
    expect(html).toContain('🔥 测试上冲高燃 BGM');
    expect(html).toContain('⚡ 测试下压高燃 BGM');
    expect(html).toContain('⏹ 停止 BGM');
  });
});

function createMockTrader(overrides: Partial<TraderState> = {}): TraderState {
  return {
    userId: deriveConsoleUserId(SOLO_TEST_VIEWER_NICKNAME),
    nickname: SOLO_TEST_VIEWER_NICKNAME,
    isBot: false,
    zone: 'CASH',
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
    cooldownTotalMs: 45_000,
    leverage: 10,
    position: null,
    wealthTier: 'RETAIL',
    rankTierId: 'bronze',
    rankTierName: '赛场萌新',
    rankIcon: '🌱',
    careerExp: 0,
    championships: 0,
    winStreak: 0,
    isMarketMaker: false,
    onRooftop: false,
    reviveLikesProgress: 0,
    reviveLikesNeeded: 23,
    reviveCountThisRound: 0,
    liquidationCountThisRound: 0,
    lastActionAt: 10_000,
    joinedAt: 8_000,
    colorSeed: 1,
    ...overrides,
  };
}

describe('Solo Empty-Room Practical Test Deck (空直播间 · 单人实战测试台)', () => {
  it('derives stable host userId via deriveConsoleUserId in buildSoloTestInjectRequest', () => {
    expect(SOLO_TEST_VIEWER_NICKNAME).toBe('测试员1号');
    expect(SOLO_TEST_MODE_LABEL).toBe('空房单人测试');

    const expectedId = deriveConsoleUserId(SOLO_TEST_VIEWER_NICKNAME);
    expect(expectedId).toMatch(/^host_[0-9a-z]+$/);

    const enterReq = buildSoloTestInjectRequest(SOLO_TEST_VIEWER_NICKNAME, 'ENTER', {
      isFollower: false,
    });
    const followReq = buildSoloTestInjectRequest(`  ${SOLO_TEST_VIEWER_NICKNAME}  `, 'FOLLOW', {
      isFollower: true,
    });
    const blankFallbackReq = buildSoloTestInjectRequest('   ', 'CHAT', { content: '1' });
    const likeReq = buildSoloTestInjectRequest(SOLO_TEST_VIEWER_NICKNAME, 'LIKE', {
      likeCount: 20,
    });
    const giftReq = buildSoloTestInjectRequest(SOLO_TEST_VIEWER_NICKNAME, 'GIFT', {
      giftName: '保时捷',
      giftCount: 1,
      diamondCount: 1200,
    });

    expect(enterReq).toEqual({
      kind: 'ENTER',
      userId: expectedId,
      nickname: SOLO_TEST_VIEWER_NICKNAME,
      isFollower: false,
    });
    expect(followReq.userId).toBe(expectedId);
    expect(followReq.nickname).toBe(SOLO_TEST_VIEWER_NICKNAME);
    expect(followReq.isFollower).toBe(true);
    expect(blankFallbackReq).toEqual({
      kind: 'CHAT',
      userId: expectedId,
      nickname: SOLO_TEST_VIEWER_NICKNAME,
      content: '1',
    });
    expect(likeReq.userId).toBe(expectedId);
    expect(likeReq.likeCount).toBe(20);
    expect(giftReq.userId).toBe(expectedId);
    expect(giftReq.giftName).toBe('保时捷');
    expect(giftReq.diamondCount).toBe(1200);

    const customReq = buildSoloTestInjectRequest('工位摸鱼王', 'CHAT', { content: '11' });
    expect(customReq.userId).toBe(deriveConsoleUserId('工位摸鱼王'));
    expect(customReq.userId).not.toBe(expectedId);
  });

  it('renders the 空房单人测试 shortcut button next to 正式开播清场 in TelemetryHeader', () => {
    for (const compact of [false, true]) {
      const idleHtml = renderToStaticMarkup(
        createElement(TelemetryHeader, {
          compact,
          wsState: 'OPEN',
          snapshot: createMockSnapshot(),
          bridgeStatus: null,
          giftCookieAlert: EMPTY_COOKIE_ALERT,
          busyKey: null,
          soloModeBusy: false,
          onPauseToggle: () => {},
          onNextRound: () => {},
          onGoLiveClean: () => {},
          onStartSoloEmptyRoom: () => {},
          onReconnectWs: () => {},
          onOpenBridgeTab: () => {},
        })
      );
      expect(idleHtml).toContain('👤 空房单人测试');
      expect(idleHtml).toContain(
        '一键清空假人，只保留1位测试观众「测试员1号」进场，并打开单人操控台'
      );
      expect(idleHtml.indexOf('🚀 正式开播清场')).toBeLessThan(
        idleHtml.indexOf('👤 空房单人测试')
      );
    }

    const busyHtml = renderToStaticMarkup(
      createElement(TelemetryHeader, {
        compact: false,
        wsState: 'OPEN',
        snapshot: createMockSnapshot(),
        bridgeStatus: null,
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        soloModeBusy: true,
        onPauseToggle: () => {},
        onNextRound: () => {},
        onGoLiveClean: () => {},
        onStartSoloEmptyRoom: () => {},
        onReconnectWs: () => {},
        onOpenBridgeTab: () => {},
      })
    );
    expect(busyHtml).toContain('进入单人空房...');
  });

  it('renders top 空直播间 · 单人实战测试台 card with telemetry strip, 4 mode buttons, viewer status, and instant 1-person commands above 一键高潮演示剧本', () => {
    const soloUserId = deriveConsoleUserId(SOLO_TEST_VIEWER_NICKNAME);
    const soloSnapshot = createMockSnapshot({
      simulator: {
        enabled: false,
        intensity: 'QUIET',
        targetBotCount: 25,
        sentimentBias: 0,
        giftFrequency: 'LOW',
        leverageAppetite: 0.2,
      },
      sentiment: {
        bullCount: 1,
        bearCount: 0,
        cashCount: 0,
        rooftopCount: 0,
        bullNotional: 500,
        bearNotional: 0,
        bullPowerPct: 100,
      },
      traders: [
        createMockTrader({
          userId: `host:${soloUserId}`,
          nickname: SOLO_TEST_VIEWER_NICKNAME,
          zone: 'BULL',
          isFollower: true,
          cash: 500,
          equity: 1250,
          totalScore: 1250,
          roundPnl: 250,
          roundRoi: 0.25,
          position: {
            side: 'LONG',
            shares: 50,
            leverage: 10,
            margin: 500,
            notional: 5000,
            entryPrice: 100,
            liquidationPrice: 95,
            unrealizedPnl: 250,
            unrealizedRoi: 0.5,
            openedAt: 9_000,
          },
        }),
      ],
      totalTraderCount: 1,
    });

    const html = renderToStaticMarkup(
      createElement(InteractivePlaygroundTab, {
        compact: false,
        snapshot: soloSnapshot,
        gifts: KNOWN_DOUYIN_GIFTS,
        busyKey: null,
        requestedNickname: SOLO_TEST_VIEWER_NICKNAME,
        requestedNicknameSeq: 1,
        onInjectAction: async () => true,
        onUpdateSimulator: async () => true,
        onGoLiveClean: async () => true,
        onTriggerPattern: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onNotify: () => {},
      })
    );

    // Top card sits ABOVE 一键高潮演示剧本
    const soloIdx = html.indexOf('空直播间 · 单人实战测试台');
    const dramaIdx = html.indexOf('一键高潮演示剧本');
    expect(soloIdx).toBeGreaterThan(-1);
    expect(dramaIdx).toBeGreaterThan(soloIdx);

    // Live Empty-Room Telemetry Strip (emerald highlight when totalTraders <= 1 & simulator OFF)
    expect(html).toContain('全房总人数: 1 人');
    expect(html).toContain('模拟观众: 已关闭');
    expect(html).toContain('data-testid="solo-room-total-traders"');
    expect(html).toContain('border-[#00D084]/60');

    // Live single test viewer status pill (zone, follow, 本局积分, floating PnL)
    expect(html).toContain(SOLO_TEST_VIEWER_NICKNAME);
    expect(html).toContain('上冲阵营');
    expect(html).toContain('已关注');
    expect(html).toContain('本局积分 1,250 分');
    expect(html).toContain('上冲浮动 +250 分');

    // All 4 One-Click Room Mode Buttons
    for (const btnLabel of [
      '1人空房(未关注进场)',
      '1人空房(已关注直接上场)',
      '纯0人空房',
      '恢复模拟观众',
    ]) {
      expect(html, `missing solo room mode button: ${btnLabel}`).toContain(btnLabel);
    }

    // All instant 1-person command buttons & quick chat form
    for (const cmdLabel of [
      '进场',
      '点关注',
      '1 (500上冲)',
      '11 (1000上冲)',
      '2 (500下压)',
      '22 (1000下压)',
      '3 (落袋500)',
      '33 (全落袋)',
      '查积分',
      '点赞×20',
      '送小心心',
      '送保时捷',
      '输入测试弹幕，回车发送',
    ]) {
      expect(html, `missing solo instant control: ${cmdLabel}`).toContain(cmdLabel);
    }

    // 查积分 sits right next to 33 (全落袋), and CHAT command chips include both 查 (查分) and 积分 (查战绩)
    expect(html.indexOf('33 (全落袋)')).toBeLessThan(html.indexOf('查积分'));
    expect(html.indexOf('查积分')).toBeLessThan(html.indexOf('点赞×20'));
    expect(html).toContain('<span>查</span>');
    expect(html).toContain('查分');
    expect(html).toContain('<span>积分</span>');
    expect(html).toContain('查战绩');

    // Also verify rooftop cooldown pill & simulator-running telemetry when simulator is ON
    const rooftopSnapshot = createMockSnapshot({
      serverTime: 20_000,
      simulator: {
        enabled: true,
        intensity: 'LIVELY',
        targetBotCount: 25,
        sentimentBias: 0,
        giftFrequency: 'LOW',
        leverageAppetite: 0.2,
      },
      sentiment: {
        bullCount: 0,
        bearCount: 0,
        cashCount: 0,
        rooftopCount: 1,
        bullNotional: 0,
        bearNotional: 0,
        bullPowerPct: 50,
      },
      traders: [
        createMockTrader({
          userId: soloUserId,
          nickname: SOLO_TEST_VIEWER_NICKNAME,
          zone: 'ROOFTOP',
          isFollower: true,
          cash: 0,
          equity: 0,
          totalScore: 0,
          roundPnl: -1000,
          roundRoi: -1,
          onRooftop: true,
          cooldownUntil: 45_000,
          cooldownTotalMs: 45_000,
          reviveLikesProgress: 3,
          reviveLikesNeeded: 23,
          liquidationCountThisRound: 1,
          lastActionAt: 19_000,
        }),
      ],
    });
    const rooftopHtml = renderToStaticMarkup(
      createElement(InteractivePlaygroundTab, {
        compact: true,
        snapshot: rooftopSnapshot,
        gifts: KNOWN_DOUYIN_GIFTS,
        busyKey: null,
        onInjectAction: async () => true,
        onUpdateSimulator: async () => true,
        onGoLiveClean: async () => true,
        onTriggerPattern: async () => true,
        onTriggerEvent: async () => true,
        onNudgePrice: async () => true,
        onNotify: () => {},
      })
    );
    expect(rooftopHtml).toContain('模拟观众: 运行中');
    expect(rooftopHtml).toContain('🛵 冷却 25s');
  });

  it('contains ZERO forbidden Douyin compliance terms across all Solo Empty-Room UI copy & labels', () => {
    const soloCopyStrings = [
      SOLO_TEST_VIEWER_NICKNAME,
      SOLO_TEST_MODE_LABEL,
      `👤 ${SOLO_TEST_MODE_LABEL}`,
      '进入单人空房...',
      `一键清空假人，只保留1位测试观众「${SOLO_TEST_VIEWER_NICKNAME}」进场，并打开单人操控台`,
      '空直播间 · 单人实战测试台',
      '模仿 0→1 人冷启动空直播间，一键清场并单人操控进场、关注、进队与互动',
      '全房总人数: 1 人',
      '模拟观众: 已关闭',
      '模拟观众: 运行中',
      '当前测试角色:',
      '尚未进场 · 点击下方「1人空房」或「进场 / 点关注」立刻上场',
      '本局积分 1,250 分',
      '上冲浮动 +250 分',
      '下压浮动 -120 分',
      '🛵 冷却 25s',
      '1人空房(未关注进场)',
      '1人空房(已关注直接上场)',
      '纯0人空房',
      '恢复模拟观众',
      '清场假人 → 测试员1号 围观席',
      '清场假人 → 直接领分立刻开打',
      '清空全部假人与测试号 (0人)',
      '重新开启内置 AI 观众暖场',
      '进场',
      '点关注',
      '1 (500上冲)',
      '11 (1000上冲)',
      '2 (500下压)',
      '22 (1000下压)',
      '3 (落袋500)',
      '33 (全落袋)',
      '查积分',
      '查分',
      '查战绩',
      '点赞×20',
      '送小心心',
      '送保时捷',
      '输入测试弹幕，回车发送',
      `空直播间单人测试：${SOLO_TEST_VIEWER_NICKNAME} 进场`,
      `👤 ${SOLO_TEST_MODE_LABEL}已就绪`,
      `已清空模拟观众，仅「${SOLO_TEST_VIEWER_NICKNAME}」在围观席，可直接操控进场、关注与弹幕互动`,
      '纯0人空房已就绪',
      '已清空全部模拟观众与测试角色，当前直播间为 0 人状态',
    ];
    for (const copy of soloCopyStrings) {
      expect(
        containsForbiddenStageText(copy),
        `forbidden compliance term detected in solo test copy: ${copy}`
      ).toBe(false);
      expect(
        copy.match(CONSOLE_FORBIDDEN_RE),
        `P0 forbidden compliance term detected in solo test copy: ${copy}`
      ).toBeNull();
    }
  });
});

describe('Local Viewer Wallet Directory & Inline Score Editor (本地人物库 · 积分编辑)', () => {
  const sampleWallets: HostWalletEntry[] = [
    {
      canonicalId: 'uid:7318300000000999999',
      numericUid: '7318300000000999999',
      nickname: '深V逆转大师',
      avatarUrl: 'https://p3-webcast.douyinpic.com/img/w1.jpg',
      balance: 12500,
      peakBalance: 18000,
      lifetimeTradingPnl: 6200,
      totalRounds: 14,
      championships: 3,
      top3Count: 7,
      fansClubLevel: 6,
      updatedAt: 1_765_000_000_000,
      isOnline: true,
      liveZone: 'BULL',
      liveTotalScore: 13250,
    },
    {
      canonicalId: 'sec:MS4wLjABAAAA_bear8821',
      nickname: '冷静下压阿伟',
      balance: 4800,
      peakBalance: 5500,
      lifetimeTradingPnl: -350,
      totalRounds: 6,
      championships: 1,
      top3Count: 2,
      fansClubLevel: 0,
      updatedAt: 1_764_999_000_000,
      isOnline: true,
      liveZone: 'BEAR',
      liveTotalScore: 4800,
    },
    {
      canonicalId: 'uid:5520102030',
      nickname: '前排围观小陈',
      balance: 1000,
      peakBalance: 1000,
      lifetimeTradingPnl: 0,
      totalRounds: 1,
      championships: 0,
      top3Count: 0,
      fansClubLevel: 2,
      updatedAt: 1_764_998_000_000,
      isOnline: true,
      liveZone: 'CASH',
      liveTotalScore: 1000,
    },
    {
      canonicalId: 'uid:88441122',
      nickname: '黄袍外卖侠',
      balance: 0,
      peakBalance: 2300,
      lifetimeTradingPnl: -1000,
      totalRounds: 4,
      championships: 0,
      top3Count: 1,
      fansClubLevel: 0,
      updatedAt: 1_764_997_000_000,
      isOnline: true,
      liveZone: 'ROOFTOP',
      liveTotalScore: 0,
    },
    {
      canonicalId: 'uid:10293847',
      nickname: '夜班摸鱼王',
      balance: 3400,
      peakBalance: 4100,
      lifetimeTradingPnl: 1200,
      totalRounds: 8,
      championships: 1,
      top3Count: 3,
      fansClubLevel: 0,
      updatedAt: 1_764_990_000_000,
      isOnline: false,
    },
  ];

  it('parses and validates SET & DELTA wallet score inputs and clamps preview balances accurately', () => {
    // Valid SET inputs (commas, whitespace, zero reset, decimals)
    expect(parseWalletAmountInput('0', 'SET')).toEqual({ valid: true, value: 0 });
    expect(parseWalletAmountInput(' 5,000 ', 'SET')).toEqual({ valid: true, value: 5000 });
    expect(parseWalletAmountInput('1234.567', 'SET')).toEqual({ valid: true, value: 1234.57 });
    expect(parseWalletAmountInput(String(HOST_WALLET_MAX_BALANCE), 'SET')).toEqual({
      valid: true,
      value: HOST_WALLET_MAX_BALANCE,
    });

    // Invalid SET inputs
    for (const bad of ['', '   ', '-1', '-500', '100000000', 'abc', '100abc', 'Infinity', 'NaN']) {
      expect(parseWalletAmountInput(bad, 'SET').valid, `SET bad=${bad}`).toBe(false);
    }

    // Valid DELTA inputs
    expect(parseWalletAmountInput('+500', 'DELTA')).toEqual({ valid: true, value: 500 });
    expect(parseWalletAmountInput('1,000', 'DELTA')).toEqual({ valid: true, value: 1000 });
    expect(parseWalletAmountInput('-500', 'DELTA')).toEqual({ valid: true, value: -500 });
    expect(parseWalletAmountInput('-1,250.5', 'DELTA')).toEqual({ valid: true, value: -1250.5 });

    // Invalid DELTA inputs (including zero and out-of-range)
    for (const bad of ['', '   ', '0', '-0', '0.00', '100000000', '-100000000', '1e6', 'foo']) {
      expect(parseWalletAmountInput(bad, 'DELTA').valid, `DELTA bad=${bad}`).toBe(false);
    }

    // Balance clamping
    expect(clampWalletBalance(-500)).toBe(0);
    expect(clampWalletBalance(-0)).toBe(0);
    expect(clampWalletBalance(Number.NaN)).toBe(0);
    expect(clampWalletBalance(1234.564)).toBe(1234.56);
    expect(clampWalletBalance(HOST_WALLET_MAX_BALANCE + 999)).toBe(HOST_WALLET_MAX_BALANCE);

    // Balance preview calculations
    expect(computeWalletBalancePreview(1200, 'SET', 5000)).toEqual({
      previousBalance: 1200,
      nextBalance: 5000,
      delta: 3800,
      clampedLow: false,
      clampedHigh: false,
    });
    expect(computeWalletBalancePreview(1200, 'SET', 0)).toEqual({
      previousBalance: 1200,
      nextBalance: 0,
      delta: -1200,
      clampedLow: false,
      clampedHigh: false,
    });
    expect(computeWalletBalancePreview(800, 'DELTA', -1000)).toEqual({
      previousBalance: 800,
      nextBalance: 0,
      delta: -800,
      clampedLow: true,
      clampedHigh: false,
    });
    expect(computeWalletBalancePreview(HOST_WALLET_MAX_BALANCE - 200, 'DELTA', 1000)).toEqual({
      previousBalance: HOST_WALLET_MAX_BALANCE - 200,
      nextBalance: HOST_WALLET_MAX_BALANCE,
      delta: 200,
      clampedLow: false,
      clampedHigh: true,
    });
  });

  it('builds exact /api/host/wallets query URLs, /api/host/wallets/adjust payloads, and toast summaries', () => {
    expect(HOST_WALLETS_ENDPOINT).toBe('/api/host/wallets');
    expect(HOST_WALLET_ADJUST_ENDPOINT).toBe('/api/host/wallets/adjust');

    expect(buildHostWalletsUrl()).toBe('/api/host/wallets');
    expect(buildHostWalletsUrl('   ')).toBe('/api/host/wallets');
    expect(buildHostWalletsUrl(' 阿强 ', 50)).toBe('/api/host/wallets?q=%E9%98%BF%E5%BC%BA&limit=50');
    expect(buildHostWalletsUrl(undefined, 0)).toBe('/api/host/wallets?limit=1');
    expect(buildHostWalletsUrl(undefined, 999)).toBe('/api/host/wallets?limit=200');

    expect(
      buildHostWalletAdjustPayload({
        canonicalId: ' uid:7318300000000999999 ',
        mode: 'DELTA',
        amount: 1000,
        reason: '  活动奖励  ',
      })
    ).toEqual({
      canonicalId: 'uid:7318300000000999999',
      mode: 'DELTA',
      amount: 1000,
      reason: '活动奖励',
    });

    // Empty reason is omitted cleanly; overlong reason is truncated to HOST_WALLET_REASON_MAX_LEN
    expect(
      buildHostWalletAdjustPayload({
        canonicalId: 'uid:10293847',
        mode: 'SET',
        amount: -50,
        reason: '   ',
      })
    ).toEqual({
      canonicalId: 'uid:10293847',
      mode: 'SET',
      amount: 0,
    });

    const longReason = '奖'.repeat(HOST_WALLET_REASON_MAX_LEN + 25);
    const truncated = buildHostWalletAdjustPayload({
      canonicalId: 'uid:10293847',
      mode: 'SET',
      amount: 8888,
      reason: longReason,
    });
    expect(truncated?.reason).toHaveLength(HOST_WALLET_REASON_MAX_LEN);

    // Invalid payloads return null
    expect(
      buildHostWalletAdjustPayload({ canonicalId: '   ', mode: 'SET', amount: 1000 })
    ).toBeNull();
    expect(
      buildHostWalletAdjustPayload({ canonicalId: 'uid:1', mode: 'DELTA', amount: 0 })
    ).toBeNull();
    expect(
      buildHostWalletAdjustPayload({ canonicalId: 'uid:1', mode: 'SET', amount: Number.NaN })
    ).toBeNull();

    // Success toast formatting for online synced vs offline viewers
    const onlineToast = formatHostWalletAdjustSuccessToast({
      wallet: sampleWallets[0],
      previousBalance: 11500,
      delta: 1000,
      syncedLiveTrader: true,
    });
    expect(onlineToast.title).toContain('深V逆转大师');
    expect(onlineToast.detail).toContain('11,500 分 → 12,500 分');
    expect(onlineToast.detail).toContain('+1,000 分');
    expect(onlineToast.detail).toContain('已实时同步至舞台在场席位');

    const offlineToast = formatHostWalletAdjustSuccessToast({
      wallet: sampleWallets[4],
      previousBalance: 4400,
      delta: -1000,
      syncedLiveTrader: false,
    });
    expect(offlineToast.detail).toContain('4,400 分 → 3,400 分');
    expect(offlineToast.detail).toContain('-1,000 分');
    expect(offlineToast.detail).toContain('已写入本地库（离线生效）');
  });

  it('calls backend wallet APIs with exact contract and handles HTTP / network errors gracefully', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock;

    try {
      // 1. GET /api/host/wallets success
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: true, data: { wallets: [sampleWallets[0]], totalCount: 42 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      const listRes = await fetchHostWalletsApi('9999', 100);
      expect(listRes.ok).toBe(true);
      expect(listRes.data?.totalCount).toBe(42);
      expect(listRes.data?.wallets).toHaveLength(1);
      expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/host/wallets?q=9999&limit=100');

      // 2. POST /api/host/wallets/adjust success
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            data: {
              wallet: { ...sampleWallets[0], balance: 13500 },
              previousBalance: 12500,
              delta: 1000,
              syncedLiveTrader: true,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      const adjustRes = await adjustHostWalletApi({
        canonicalId: sampleWallets[0].canonicalId,
        mode: 'DELTA',
        amount: 1000,
        reason: '活动奖励',
      });
      expect(adjustRes.ok).toBe(true);
      expect(adjustRes.data?.wallet.balance).toBe(13500);
      expect(adjustRes.data?.syncedLiveTrader).toBe(true);
      expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/host/wallets/adjust');
      expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('POST');
      expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
        canonicalId: sampleWallets[0].canonicalId,
        mode: 'DELTA',
        amount: 1000,
        reason: '活动奖励',
      });

      // 3. HTTP 404 WALLET_NOT_FOUND handled cleanly without crashing
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'WALLET_NOT_FOUND' }), { status: 404 })
      );
      const notFoundRes = await adjustHostWalletApi({
        canonicalId: 'uid:missing',
        mode: 'SET',
        amount: 1000,
      });
      expect(notFoundRes.ok).toBe(false);
      expect(notFoundRes.error).toBe('WALLET_NOT_FOUND');

      // 4. Network error handled cleanly
      fetchMock.mockRejectedValueOnce(new Error('network offline'));
      const netErrRes = await fetchHostWalletsApi();
      expect(netErrRes.ok).toBe(false);
      expect(netErrRes.error).toBe('network offline');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('renders 本地人物库 · 积分管理与编辑 panel, inline editor, and quick ✏️ 改分 actions across compact & wide modes with zero compliance violations', () => {
    const careerEntries: CareerLeaderboardEntry[] = [
      {
        rank: 1,
        userId: 'uid:7318300000000999999',
        nickname: '深V逆转大师',
        avatarUrl: 'https://p3-webcast.douyinpic.com/img/w1.jpg',
        totalScore: 12500,
        careerExp: 920,
        rankTierId: 'diamond',
        rankTierName: '红绿宗师',
        rankIcon: '👑',
        totalRounds: 14,
        totalProfit: 6200,
        bestRoundRoi: 0.65,
        championships: 3,
        top3Count: 7,
        liquidationCount: 0,
        winStreak: 4,
        badges: [],
        isBot: false,
      },
      {
        rank: 2,
        userId: 'bot:sim_001',
        nickname: '模拟观众甲',
        totalScore: 3000,
        careerExp: 120,
        rankTierId: 'silver',
        rankTierName: '顺势新锐',
        rankIcon: '⚡',
        totalRounds: 3,
        totalProfit: 500,
        bestRoundRoi: 0.12,
        championships: 0,
        top3Count: 1,
        liquidationCount: 1,
        winStreak: 1,
        badges: [],
        isBot: true,
      },
    ];

    const wealthEntries: WealthLeaderboardEntry[] = [
      {
        rank: 1,
        userId: 'uid:7318300000000999999',
        nickname: '深V逆转大师',
        avatarUrl: 'https://p3-webcast.douyinpic.com/img/w1.jpg',
        totalScore: 12500,
        lifetimeTradingPnl: 6200,
        rankIcon: '👑',
        rankTierName: '红绿宗师',
        fansClubLevel: 6,
        championships: 3,
      },
    ];

    expect(isEditableRealViewerId('uid:7318300000000999999', false)).toBe(true);
    expect(isEditableRealViewerId('bot:sim_001', false)).toBe(false);
    expect(isEditableRealViewerId('sim_bot_42', false)).toBe(false);
    expect(isEditableRealViewerId('uid:1234', true)).toBe(false);

    for (const compact of [false, true]) {
      const html = renderToStaticMarkup(
        createElement(ObsAndRankingsTab, {
          compact,
          snapshot: createMockSnapshot(),
          careerLeaderboard: careerEntries,
          wealthLeaderboard: wealthEntries,
          roundHistory: [],
          busyKey: null,
          initialWallets: sampleWallets,
          initialWalletTotalCount: 28,
          initialEditingCanonicalId: sampleWallets[0].canonicalId,
          onRefreshRankings: async () => {},
          onControlRound: async () => true,
          onNotify: () => {},
        })
      );

      // Section header, search, refresh, total count badge
      expect(html).toContain('本地人物库 · 积分管理与编辑');
      expect(html).toContain('本地库共 28 位真实观众');
      expect(html).toContain('🔄 刷新');
      expect(html).toContain('搜索观众昵称 / 抖音 UID / 4位短ID...');

      // Row details: short ID, online zone badges, offline badge, score, rounds/wins, toggle button
      expect(html).toContain(`#${formatShortViewerId(sampleWallets[0].canonicalId)}`);
      expect(html).toContain('🟢 在场 · 上冲');
      expect(html).toContain('🟢 在场 · 下压');
      expect(html).toContain('🟢 在场 · 围观');
      expect(html).toContain('🟢 在场 · 冷却');
      expect(formatWalletLiveBadge(true, 'BEAR').toneClass).toContain('#00D084');
      expect(html).toContain('离线');
      expect(html).toContain('12,500 分');
      expect(html).toContain('14 局 · 👑 3 冠');
      expect(html).toContain('✏️ 改积分');

      // Expanded inline editor inside the selected row
      expect(html).toContain(`data-testid="wallet-inline-editor-${sampleWallets[0].canonicalId}"`);
      expect(html).toContain('直接设为 (SET)');
      expect(html).toContain('增减调整 (DELTA)');
      for (const chip of WALLET_QUICK_CHIPS) {
        expect(html, `missing chip ${chip.label}`).toContain(`>${chip.label}<`);
      }
      expect(html).toContain(WALLET_REASON_PLACEHOLDER);
      expect(html).toContain('✅ 保存积分');

      // Career permanent leaderboard has ✏️ 改分 for real viewer & 仅内存 for bot
      expect(html).toContain('✏️ 改分');
      expect(html).toContain('仅内存');
    }

    // Permanent Wealth Leaderboard view also renders ✏️ 改分
    const wealthHtml = renderToStaticMarkup(
      createElement(ObsAndRankingsTab, {
        compact: false,
        snapshot: createMockSnapshot(),
        careerLeaderboard: careerEntries,
        wealthLeaderboard: wealthEntries,
        roundHistory: [],
        busyKey: null,
        initialWallets: sampleWallets,
        initialWalletTotalCount: 28,
        initialLeaderboardView: 'WEALTH',
        onRefreshRankings: async () => {},
        onControlRound: async () => true,
        onNotify: () => {},
      })
    );
    expect(wealthHtml).toContain('永久总积分');
    expect(wealthHtml).toContain('生涯战绩分');
    expect(wealthHtml).toContain('✏️ 改分');

    // Compliance audit on all new UI copy, badges, chips, errors, and toasts
    const walletCopyStrings = [
      '本地人物库 · 积分管理与编辑',
      '本地库共 28 位真实观众',
      '搜索观众昵称 / 抖音 UID / 4位短ID...',
      '🔄 刷新',
      '✏️ 改积分',
      '✏️ 改分',
      '直接设为 (SET)',
      '增减调整 (DELTA)',
      WALLET_REASON_PLACEHOLDER,
      '✅ 保存积分',
      '生涯段位榜 (2)',
      '永久积分榜 (1)',
      '永久总积分',
      '生涯战绩分',
      '积分已更新 · 深V逆转大师',
      '11,500 分 → 12,500 分 (+1,000 分) · 已实时同步至舞台在场席位',
      '4,400 分 → 3,400 分 (-1,000 分) · 已写入本地库（离线生效）',
      '读取本地人物库失败',
      '积分修改失败',
      '请输入积分数值',
      '仅支持有效数字',
      '直接设定积分不能小于 0',
      '增减积分不能为 0',
      formatWalletLiveBadge(true, 'BULL').text,
      formatWalletLiveBadge(true, 'BEAR').text,
      formatWalletLiveBadge(true, 'CASH').text,
      formatWalletLiveBadge(true, 'ROOFTOP').text,
      formatWalletLiveBadge(false).text,
      ...WALLET_QUICK_CHIPS.map((c) => c.label),
    ];
    for (const copy of walletCopyStrings) {
      expect(
        containsForbiddenStageText(copy),
        `forbidden compliance term detected in wallet admin copy: ${copy}`
      ).toBe(false);
      expect(
        copy.match(CONSOLE_FORBIDDEN_RE),
        `P0 forbidden compliance term detected in wallet admin copy: ${copy}`
      ).toBeNull();
    }
  });

  it('surfaces v2.3.0 Turbo Userscript callout and live WS-tap + server ingest latency pills on DouyinBridgeTab with zero forbidden words', () => {
    expect(USERSCRIPT_TURBO_VERSION_LABEL).toBe(
      'v2.3.0 极速直连版（WS二进制直抓 + 0ms微任务推送）'
    );

    expect(extractBridgeLatencyTelemetry(null)).toEqual({
      wsTapEvents: 0,
      lastIngestProcMs: null,
    });

    const turboBridge = {
      state: 'CONNECTED',
      adapter: 'browser-ingest',
      connectedBridges: 0,
      eventsReceived: 240,
      eventsPerSec: 8.5,
      verifiedLiveFrame: true,
      hookMode: 'ws+fiber',
      domObservers: 2,
      lastHeartbeatAt: Date.now() - 2_000,
      lastEventAt: Date.now() - 500,
      wsTapEvents: 128,
      lastIngestProcMs: 2,
    } as BridgeStatusSummary;

    expect(extractBridgeLatencyTelemetry(turboBridge)).toEqual({
      wsTapEvents: 128,
      lastIngestProcMs: 2,
    });

    const turboHtml = renderToStaticMarkup(
      createElement(DouyinBridgeTab, {
        compact: false,
        bridgeStatus: turboBridge,
        eventLogs: [],
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        onConfigureBridge: async () => true,
        onStopBridge: async () => true,
        onClearLogs: () => {},
        onResetGiftCookieAlert: () => {},
        onNotify: () => {},
      })
    );
    expect(turboHtml).toContain('data-testid="bridge-latency-telemetry"');
    expect(turboHtml).toContain('⚡ WS直抓 128 帧');
    expect(turboHtml).toContain('服务端耗时 2ms');
    expect(turboHtml).toContain(USERSCRIPT_TURBO_VERSION_LABEL);

    // When wsTapEvents === 0 but lastIngestProcMs is available, omit WS帧 counter and keep proc ms
    const procOnlyBridge = {
      ...turboBridge,
      wsTapEvents: 0,
      lastIngestProcMs: 1.4,
    } as BridgeStatusSummary;
    const procOnlyHtml = renderToStaticMarkup(
      createElement(DouyinBridgeTab, {
        compact: false,
        bridgeStatus: procOnlyBridge,
        eventLogs: [],
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        onConfigureBridge: async () => true,
        onStopBridge: async () => true,
        onClearLogs: () => {},
        onResetGiftCookieAlert: () => {},
        onNotify: () => {},
      })
    );
    expect(procOnlyHtml).toContain('data-testid="bridge-latency-telemetry"');
    expect(procOnlyHtml).not.toContain('⚡ WS直抓');
    expect(procOnlyHtml).toContain('服务端耗时 1.4ms');

    // When adapter is simulator (not browser-ingest), hide the browser-ingest telemetry pill
    const simBridge = {
      ...turboBridge,
      adapter: 'simulator',
    } as BridgeStatusSummary;
    const simHtml = renderToStaticMarkup(
      createElement(DouyinBridgeTab, {
        compact: false,
        bridgeStatus: simBridge,
        eventLogs: [],
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        onConfigureBridge: async () => true,
        onStopBridge: async () => true,
        onClearLogs: () => {},
        onResetGiftCookieAlert: () => {},
        onNotify: () => {},
      })
    );
    expect(simHtml).not.toContain('data-testid="bridge-latency-telemetry"');

    // Compliance audit on all new telemetry & Turbo Userscript copy
    for (const copy of [
      USERSCRIPT_TURBO_VERSION_LABEL,
      '⚡ WS直抓 128 帧',
      '服务端耗时 2ms',
      'v2.3.0 极速直连',
    ]) {
      expect(containsForbiddenStageText(copy), `forbidden word in: ${copy}`).toBe(false);
      expect(copy.match(CONSOLE_FORBIDDEN_RE), `P0 forbidden word in: ${copy}`).toBeNull();
    }
  });
});

describe('Built-in Zero-Video Chrome CDP Collector (内置无视频直抓 cdp-direct)', () => {
  it('fetches /api/bridge/cdp/config cleanly and gracefully falls back when unavailable', async () => {
    expect(BRIDGE_CDP_CONFIG_ENDPOINT).toBe('/api/bridge/cdp/config');
    expect(DEFAULT_CDP_CONFIG).toEqual({
      roomId: '',
      autoStart: false,
      chromeAvailable: true,
    });

    const fetchMock = vi.fn<typeof fetch>();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock;

    try {
      // 1. Wrapped { ok: true, data } response
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            data: {
              roomId: ' 123456789012 ',
              autoStart: true,
              chromeAvailable: true,
              chromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      const okCfg = await fetchCdpConfig();
      expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/bridge/cdp/config');
      expect(okCfg).toEqual({
        roomId: '123456789012',
        autoStart: true,
        chromeAvailable: true,
        chromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      });

      // 2. HTTP 404 -> graceful default fallback
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'API endpoint not found' }), {
          status: 404,
        })
      );
      const notFoundCfg = await fetchCdpConfig();
      expect(notFoundCfg).toEqual(DEFAULT_CDP_CONFIG);

      // 3. Network error -> graceful default fallback without throwing
      fetchMock.mockRejectedValueOnce(new Error('offline'));
      const netErrCfg = await fetchCdpConfig();
      expect(netErrCfg).toEqual(DEFAULT_CDP_CONFIG);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('normalizes roomId inputs and safely extracts live CDP telemetry fields', () => {
    expect(normalizeCdpRoomIdInput(' 123456789012 ')).toBe('123456789012');
    expect(normalizeCdpRoomIdInput('https://live.douyin.com/123456789012?from=share')).toBe(
      '123456789012'
    );
    expect(CDP_ROOM_ID_RE.test(normalizeCdpRoomIdInput('123456789012'))).toBe(true);
    expect(CDP_ROOM_ID_RE.test(normalizeCdpRoomIdInput('../etc/passwd'))).toBe(false);
    expect(CDP_ROOM_ID_RE.test(normalizeCdpRoomIdInput('http://evil.com/123'))).toBe(false);

    expect(extractCdpTelemetry(null)).toEqual({
      isCdpDirect: false,
      blockedMediaCount: 0,
      wsRawFrames: 0,
      cdpMode: null,
      needsVerification: false,
      autoStart: false,
      wsTapEvents: 0,
      lastIngestProcMs: null,
    });

    const sampleBridge = {
      state: 'CONNECTED',
      adapter: 'cdp-direct',
      roomId: '123456789012',
      connectedBridges: 0,
      eventsReceived: 210,
      eventsPerSec: 6.4,
      blockedMediaCount: 42,
      wsRawFrames: 186,
      cdpMode: 'headless',
      needsVerification: false,
      autoStart: true,
      wsTapEvents: 95,
      lastIngestProcMs: 1.5,
    } as BridgeStatusSummary;

    expect(extractCdpTelemetry(sampleBridge)).toEqual({
      isCdpDirect: true,
      blockedMediaCount: 42,
      wsRawFrames: 186,
      cdpMode: 'headless',
      needsVerification: false,
      autoStart: true,
      wsTapEvents: 95,
      lastIngestProcMs: 1.5,
    });
  });

  it('renders #1 featured 内置无视频直抓 card, zero-video buttons, live telemetry pills, and verification callout with ZERO forbidden words', () => {
    const headlessBridge = {
      state: 'CONNECTED',
      adapter: 'cdp-direct',
      roomId: '123456789012',
      connectedBridges: 0,
      eventsReceived: 210,
      eventsPerSec: 6.4,
      blockedMediaCount: 42,
      wsRawFrames: 186,
      cdpMode: 'headless',
      needsVerification: false,
      autoStart: true,
      wsTapEvents: 95,
      lastIngestProcMs: 1.5,
    } as BridgeStatusSummary;

    for (const compact of [false, true]) {
      const html = renderToStaticMarkup(
        createElement(DouyinBridgeTab, {
          compact,
          bridgeStatus: headlessBridge,
          eventLogs: [],
          giftCookieAlert: EMPTY_COOKIE_ALERT,
          busyKey: null,
          onConfigureBridge: async () => true,
          onStopBridge: async () => true,
          onClearLogs: () => {},
          onResetGiftCookieAlert: () => {},
          onNotify: () => {},
        })
      );

      // #1 Featured adapter card appears ahead of browser-ingest & dycast
      const cdpIdx = html.indexOf('data-testid="adapter-card-cdp-direct"');
      const browserIdx = html.indexOf('data-testid="adapter-card-browser-ingest"');
      const dycastIdx = html.indexOf('data-testid="adapter-card-dycast"');
      expect(cdpIdx).toBeGreaterThan(-1);
      expect(browserIdx).toBeGreaterThan(cdpIdx);
      expect(dycastIdx).toBeGreaterThan(cdpIdx);

      expect(html).toContain(CDP_DIRECT_CARD_NAME);
      expect(html).toContain(CDP_DIRECT_CARD_BADGE);
      expect(html).toContain(CDP_DIRECT_DESCRIPTION);

      // Selected cdp-direct controls
      expect(html).toContain('placeholder="例如：123456789012"');
      expect(html).toContain('value="123456789012"');
      expect(html).toContain('开机/重启自动绑定该房间');
      expect(html).toContain('🚀 启动无视频自动直抓');
      expect(html).toContain('🪟 打开可见窗口登录/验证');
      expect(html).toContain(CDP_DIRECT_VISIBLE_HELPER_TEXT);
      expect(html).toContain('⏹ 停止直抓');

      // Live CDP + WS latency telemetry pills
      expect(html).toContain('data-testid="cdp-direct-telemetry"');
      expect(html).toContain('🛡️ 已屏蔽视频流 42 次 · 0 Mbps');
      expect(html).toContain('📡 WS 原帧 186');
      expect(html).toContain('👻 无头静默模式');
      expect(html).toContain('⚡ WS直抓 95 帧');
      expect(html).toContain('服务端耗时 1.5ms');
      expect(html).not.toContain('data-testid="cdp-verification-banner"');
    }

    // Visible mode + needsVerification banner
    const verifyBridge = {
      state: 'ERROR',
      adapter: 'cdp-direct',
      roomId: '123456789012',
      connectedBridges: 0,
      eventsReceived: 0,
      eventsPerSec: 0,
      blockedMediaCount: 0,
      wsRawFrames: 0,
      cdpMode: 'visible',
      needsVerification: true,
      lastError: '抖音页面需要您本人登录或完成一次验证，请点击「打开可见窗口登录/验证」完成后再切回无视频静默模式',
    } as BridgeStatusSummary;

    const verifyHtml = renderToStaticMarkup(
      createElement(DouyinBridgeTab, {
        compact: false,
        bridgeStatus: verifyBridge,
        eventLogs: [],
        giftCookieAlert: EMPTY_COOKIE_ALERT,
        busyKey: null,
        onConfigureBridge: async () => true,
        onStopBridge: async () => true,
        onClearLogs: () => {},
        onResetGiftCookieAlert: () => {},
        onNotify: () => {},
      })
    );
    expect(verifyHtml).toContain('🪟 可见登录窗口');
    expect(verifyHtml).not.toContain('🛡️ 已屏蔽视频流');
    expect(verifyHtml).not.toContain('📡 WS 原帧');
    expect(verifyHtml).toContain('data-testid="cdp-verification-banner"');
    expect(verifyHtml).toContain('⚠️ 抖音页面需要您本人登录或完成安全验证');
    expect(verifyHtml).toContain('🪟 打开可见窗口登录/验证');

    // Compliance audit across every single new cdp-direct string
    const cdpCopyStrings = [
      CDP_DIRECT_CARD_NAME,
      CDP_DIRECT_CARD_BADGE,
      CDP_DIRECT_DESCRIPTION,
      CDP_DIRECT_VISIBLE_HELPER_TEXT,
      '开机/重启自动绑定该房间',
      '🚀 启动无视频自动直抓',
      '🪟 打开可见窗口登录/验证',
      '⏹ 停止直抓',
      '🛡️ 已屏蔽视频流 42 次 · 0 Mbps',
      '📡 WS 原帧 186',
      '👻 无头静默模式',
      '🪟 可见登录窗口',
      '⚠️ 抖音页面需要您本人登录或完成安全验证',
      '已启动内置无视频自动直抓',
      '已打开可见窗口登录/验证',
      '已断开外部抖音连接',
    ];
    for (const copy of cdpCopyStrings) {
      expect(
        containsForbiddenStageText(copy),
        `forbidden compliance term in cdp-direct copy: ${copy}`
      ).toBe(false);
      expect(
        copy.match(CONSOLE_FORBIDDEN_RE),
        `P0 forbidden compliance term in cdp-direct copy: ${copy}`
      ).toBeNull();
    }
  });
});
