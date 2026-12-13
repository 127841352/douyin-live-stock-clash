import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Cookie,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Loader2,
  Pause,
  Play,
  Plug,
  Radio,
  Rocket,
  RotateCcw,
  Terminal,
  Trash2,
  Unplug,
  UserCheck,
  X,
} from 'lucide-react';
import {
  PORTS,
  type BridgeStatusSummary,
  type HostRulesUpdateRequest,
  type LiveEvent,
  type LiveEventSource,
} from '@livestock/shared';
import { copyTextToClipboard, formatClockTime } from '../format';
import {
  FOLLOW_GATE_REASSURANCE_NOTE,
  getBrowserIngestDiagnostics,
} from '../bridgeDiagnostics';
import {
  GO_LIVE_CLEAN_SUCCESS_TOAST,
  fetchCdpConfig,
  type BridgeConnectRequest,
  type ConsoleBridgeAdapterType,
} from '../useConsoleApi';
import type { ConsoleEventLogEntry, RealGiftCookieAlertState } from '../types';

interface DouyinBridgeTabProps {
  compact: boolean;
  bridgeStatus: BridgeStatusSummary | null;
  eventLogs: ConsoleEventLogEntry[];
  giftCookieAlert: RealGiftCookieAlertState;
  requireFollowToTrade?: boolean;
  busyKey: string | null;
  goLiveCleanAck?: boolean;
  onConfigureBridge: (config: BridgeConnectRequest) => Promise<boolean>;
  onStopBridge: () => Promise<boolean>;
  onGoLiveClean?: (includeHostTestUsers?: boolean) => Promise<boolean>;
  onUpdateRules?: (req: HostRulesUpdateRequest, label?: string) => Promise<boolean>;
  onClearLogs: () => void;
  onResetGiftCookieAlert: () => void;
  onNotify: (kind: 'success' | 'error' | 'info' | 'warning', title: string, detail?: string) => void;
}

export const USERSCRIPT_TURBO_VERSION_LABEL =
  'v2.3.0 极速直连版（WS二进制直抓 + 0ms微任务推送）';

export const CDP_DIRECT_CARD_NAME = '内置无视频直抓';
export const CDP_DIRECT_CARD_BADGE = '推荐 · 0网速';
export const CDP_DIRECT_DESCRIPTION =
  '直接通过本机 Chrome CDP 屏蔽全部视频流（0 Mbps 不抢网速），自动绑定房间号后台毫秒直抓弹幕/礼物/点赞/进场，彻底解决暂停断连与油猴延迟。';
export const CDP_DIRECT_VISIBLE_HELPER_TEXT =
  '首次使用或抖音提示校验时点此在可见窗口完成一次登录/验证，完成后再切回无视频静默模式';
export const CDP_ROOM_ID_RE = /^[A-Za-z0-9_.-]{3,32}$/;

export function normalizeCdpRoomIdInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const urlMatch = trimmed.match(/live\.douyin\.com\/([A-Za-z0-9_.-]{3,32})/i);
  if (urlMatch?.[1]) {
    return urlMatch[1];
  }
  return trimmed;
}

export interface BridgeLatencyTelemetry {
  wsTapEvents: number;
  lastIngestProcMs: number | null;
}

export interface CdpDirectTelemetry {
  isCdpDirect: boolean;
  blockedMediaCount: number;
  wsRawFrames: number;
  cdpMode: 'headless' | 'visible' | null;
  needsVerification: boolean;
  autoStart: boolean;
  wsTapEvents: number;
  lastIngestProcMs: number | null;
}

export function extractBridgeLatencyTelemetry(
  bridge: BridgeStatusSummary | null | undefined
): BridgeLatencyTelemetry {
  if (!bridge) {
    return { wsTapEvents: 0, lastIngestProcMs: null };
  }
  const ext = bridge as { wsTapEvents?: number; lastIngestProcMs?: number };
  const wsTapEvents =
    typeof ext.wsTapEvents === 'number' &&
    Number.isFinite(ext.wsTapEvents) &&
    ext.wsTapEvents > 0
      ? Math.round(ext.wsTapEvents)
      : 0;
  let lastIngestProcMs: number | null = null;
  if (
    typeof ext.lastIngestProcMs === 'number' &&
    Number.isFinite(ext.lastIngestProcMs) &&
    ext.lastIngestProcMs >= 0
  ) {
    lastIngestProcMs =
      Number.isInteger(ext.lastIngestProcMs) || ext.lastIngestProcMs >= 10
        ? Math.round(ext.lastIngestProcMs)
        : Number(ext.lastIngestProcMs.toFixed(1));
  }
  return { wsTapEvents, lastIngestProcMs };
}

export function extractCdpTelemetry(
  bridge: BridgeStatusSummary | null | undefined
): CdpDirectTelemetry {
  const latency = extractBridgeLatencyTelemetry(bridge);
  if (!bridge) {
    return {
      isCdpDirect: false,
      blockedMediaCount: 0,
      wsRawFrames: 0,
      cdpMode: null,
      needsVerification: false,
      autoStart: false,
      wsTapEvents: 0,
      lastIngestProcMs: null,
    };
  }
  const ext = bridge as BridgeStatusSummary & {
    blockedMediaCount?: number;
    wsRawFrames?: number;
    cdpMode?: string;
    needsVerification?: boolean;
    autoStart?: boolean;
  };
  const blockedMediaCount =
    typeof ext.blockedMediaCount === 'number' &&
    Number.isFinite(ext.blockedMediaCount) &&
    ext.blockedMediaCount > 0
      ? Math.round(ext.blockedMediaCount)
      : 0;
  const wsRawFrames =
    typeof ext.wsRawFrames === 'number' &&
    Number.isFinite(ext.wsRawFrames) &&
    ext.wsRawFrames > 0
      ? Math.round(ext.wsRawFrames)
      : 0;
  const cdpMode: 'headless' | 'visible' | null =
    ext.cdpMode === 'headless' || ext.cdpMode === 'visible' ? ext.cdpMode : null;
  return {
    isCdpDirect: bridge.adapter === 'cdp-direct',
    blockedMediaCount,
    wsRawFrames,
    cdpMode,
    needsVerification: ext.needsVerification === true,
    autoStart: ext.autoStart === true,
    wsTapEvents: latency.wsTapEvents,
    lastIngestProcMs: latency.lastIngestProcMs,
  };
}

interface AdapterCardMeta {
  id: ConsoleBridgeAdapterType;
  name: string;
  tag: string;
  featured?: boolean;
  platform: string;
  summary: string;
  defaultWsUrl?: string;
  needsWsUrl: boolean;
  needsRoomId: boolean;
  needsAuthToken: boolean;
  needsBridgeDaemon: boolean;
  steps: readonly string[];
  tip: string;
}

const ADAPTER_CATALOG: readonly AdapterCardMeta[] = [
  {
    id: 'cdp-direct',
    name: CDP_DIRECT_CARD_NAME,
    tag: CDP_DIRECT_CARD_BADGE,
    featured: true,
    platform: 'macOS / Win 本机 Chrome',
    summary: CDP_DIRECT_DESCRIPTION,
    needsWsUrl: false,
    needsRoomId: true,
    needsAuthToken: false,
    needsBridgeDaemon: false,
    steps: [
      '输入抖音直播间号（网址 live.douyin.com/ 后的房间号，例如 123456789012），按需勾选「开机/重启自动绑定该房间」。',
      '首次使用建议先点「🪟 打开可见窗口登录/验证」，在可见窗口中完成一次抖音账号登录（完整收礼需保持登录态），登录信息自动保存在独立本地目录。',
      '点击「🚀 启动无视频自动直抓」，后台 Chrome 通过 CDP 屏蔽全部视频流（0 Mbps 不抢网速），直接捕获原始 WebSocket 帧实现毫秒级采集。',
      '如抖音提示校验，顶部会弹出醒目提示，点「🪟 打开可见窗口登录/验证」手动完成校验后再切回无视频静默模式即可。',
    ],
    tip: '主播开播首选方案：0 Mbps 零视频流量占用、后台静默永不因画面暂停断连，无需安装油猴插件或外部守护进程。',
  },
  {
    id: 'browser-ingest',
    name: 'Chrome 油猴脚本',
    tag: 'v2.3.0 极速直连',
    platform: 'macOS / Win Chrome',
    summary:
      'v2.3.0 极速直连版（WS二进制直抓 + 0ms微任务推送），旁路直抓原始直播帧并保留 Fiber/DOM 双保险，零签名风险稳收礼！',
    needsWsUrl: false,
    needsRoomId: false,
    needsAuthToken: false,
    needsBridgeDaemon: false,
    steps: [
      '在 Chrome 安装 Tampermonkey（篡改猴）扩展，并在扩展管理中开启「允许运行用户脚本 / 开发者模式」。',
      '点击顶部「一键唤起油猴安装」或「下载油猴脚本 (.user.js)」安装/升级至 v2.3.0 极速直连版（WS二进制直抓 + 0ms微任务推送）。',
      '使用已登录抖音账号的 Chrome 打开 https://live.douyin.com/<你的房间号>，页面角落会出现悬浮连接胶囊。',
      '脚本在页面启动阶段挂载只读 WS 直抓并配合 0ms 微任务直推至 http://127.0.0.1:3001/api/bridge/ingest，后台标签页也不降频！',
    ],
    tip: '推荐 macOS 零折腾备用方案！v2.3.0 直接抓取 WebSocket 二进制帧并在微任务 0ms 推送，网页已登录即可稳定采集弹幕与全部礼物。',
  },
  {
    id: 'dycast',
    name: 'skmcj/dycast',
    tag: 'WS 直推',
    platform: 'macOS / Win',
    summary: '反向推送直连本机服务器内置接收端点，无需启动额外桥接守护进程！',
    needsWsUrl: false,
    needsRoomId: false,
    needsAuthToken: false,
    needsBridgeDaemon: false,
    steps: [
      '复制下方「Dycast WS 接收端点」：ws://127.0.0.1:3001/ws/bridge/dycast。',
      '在浏览器打开 skmcj/dycast 界面，连接你的抖音房间后，将上述地址粘贴到「WS 转发地址」并开启推送。',
      '点击下方「启用 skmcj/dycast 接收模式」，服务器将自动解包数组消息、解析点赞并精确去重礼物连击！',
    ],
    tip: '零中间进程，最适合已有可视化 dycast 工具的主播一键转发。',
  },
  {
    id: 'simulator',
    name: '内置模拟',
    tag: '默认开箱',
    platform: '全平台',
    summary: '无需抖音账号与外部进程，内置高保真中文玩家实时红绿对战。',
    needsWsUrl: false,
    needsRoomId: false,
    needsAuthToken: false,
    needsBridgeDaemon: false,
    steps: [
      '点击「切换至内置模拟器」即可断开外部桥接并纯用内置模拟器运行。',
      '前往「互动测试 & 模拟观众」标签页，可随时调节人数(10~250)、红绿倾向与送礼频率。',
      '也可以在真实开播时同时开启低强度模拟器作为开场暖场。',
    ],
    tip: '最适合开播前彩排、调试 OBS 布局以及测试能量波走势与黄袍加身送外卖动画。',
  },
  {
    id: 'dyhub',
    name: 'ymstar/dyhub',
    tag: 'macOS 备用',
    platform: 'macOS / Win / Docker',
    summary: 'Chrome Headless + CDP 旁路抓包，免疫抖音前端 JS 签名变动。',
    defaultWsUrl: 'ws://127.0.0.1:8757/ws',
    needsWsUrl: true,
    needsRoomId: true,
    needsAuthToken: false,
    needsBridgeDaemon: true,
    steps: [
      '在本地启动 ymstar/dyhub 服务（默认监听 ws://127.0.0.1:8757/ws），收礼需配置含 sessionid_ss 的 DYHUB_COOKIE。',
      '确保本项目桥接进程已运行：终端执行 npm run dev:all（启动前后端与桥接守护进程）。',
      '在下方填入 WS 地址与抖音直播间 roomId (web_rid，即 live.douyin.com/ 后面的数字)，点击「连接」。',
    ],
    tip: '独立外部服务备用方案：CDP 监听原始 WSS 帧，几乎不受签名升级影响。',
  },
  {
    id: 'douyin-live-go',
    name: 'douyinLive Go',
    tag: '极低内存',
    platform: 'macOS / Win / Linux',
    summary: 'Go 原生单文件可执行程序，支持 Apple Silicon，零浏览器内存占用。',
    defaultWsUrl: 'ws://127.0.0.1:1088/ws',
    needsWsUrl: true,
    needsRoomId: true,
    needsAuthToken: true,
    needsBridgeDaemon: true,
    steps: [
      '下载并运行 jwwsjlm/douyinLive（arm64/amd64 二进制），确认服务监听在 1088 端口，收礼请配置 sessionid_ss Cookie。',
      '确保本项目桥接守护进程已启动（npm run dev:all）。',
      '填写 WS 基地址（ws://127.0.0.1:1088/ws）、抖音房间号 roomId 及可选 Bearer Token，点击「连接」。',
    ],
    tip: '适配器会自动每 30 秒发送 ping 心跳，并在房间下播时优雅退避避免触发验证。',
  },
  {
    id: 'douyin-barrage-grab',
    name: 'DouyinBarrageGrab',
    tag: 'Win 标配',
    platform: 'Windows 专属',
    summary: 'Windows 主播最常用方案，直勾抖音直播伴侣与 Chrome，天然带登录态收礼物。',
    defaultWsUrl: 'ws://127.0.0.1:8888',
    needsWsUrl: true,
    needsRoomId: false,
    needsAuthToken: false,
    needsBridgeDaemon: true,
    steps: [
      '在 Windows 启动 ape-byte/DouyinBarrageGrab，并打开抖音直播伴侣或已登录的 Chrome 直播间页面。',
      '确认 WssBarrageService 默认监听在 ws://127.0.0.1:8888。',
      '运行桥接守护进程（npm run dev:all），保持下方地址为 ws://127.0.0.1:8888 并点击「连接」。',
    ],
    tip: '完美解析双层 JSON Data、关注/粉丝团状态，以及增量连击礼物（无重复扣算）。',
  },
];

const EVENT_TYPE_FILTERS = [
  'ALL',
  'ENTER',
  'CHAT',
  'LIKE',
  'GIFT',
  'FOLLOW',
  'SHARE',
  'FANSCLUB',
  'ROOM_STATS',
] as const;

type EventTypeFilter = (typeof EVENT_TYPE_FILTERS)[number];

const EVENT_BADGE_STYLE: Record<LiveEvent['type'], string> = {
  ENTER: 'bg-[#38BDF8]/15 text-[#38BDF8] border-[#38BDF8]/35',
  CHAT: 'bg-slate-700/80 text-slate-100 border-slate-600',
  LIKE: 'bg-[#FF3B4E]/15 text-[#FF5C6C] border-[#FF3B4E]/35',
  GIFT: 'bg-[#FFD166]/20 text-[#FFD166] border-[#FFD166]/45',
  FOLLOW: 'bg-pink-500/15 text-pink-300 border-pink-400/35',
  SHARE: 'bg-[#00D084]/15 text-[#24E69B] border-[#00D084]/35',
  FANSCLUB: 'bg-purple-500/20 text-purple-300 border-purple-400/35',
  ROOM_STATS: 'bg-slate-800 text-slate-400 border-slate-700',
  LIVE_STATUS: 'bg-amber-500/15 text-amber-300 border-amber-400/35',
};

const SOURCE_BADGE_LABEL: Record<LiveEventSource | 'cdp-direct', { text: string; cls: string }> = {
  simulator: { text: 'SIM', cls: 'bg-slate-800 text-slate-400' },
  'host-console': { text: 'TEST', cls: 'bg-[#38BDF8]/15 text-[#38BDF8]' },
  'cdp-direct': { text: 'CDP', cls: 'bg-[#00D084]/20 text-[#6EE7B7]' },
  dyhub: { text: 'DYHUB', cls: 'bg-[#00D084]/15 text-[#00D084]' },
  'douyin-live-go': { text: 'DYGO', cls: 'bg-[#00D084]/15 text-[#00D084]' },
  'douyin-barrage-grab': { text: 'GRAB', cls: 'bg-[#00D084]/15 text-[#00D084]' },
  dycast: { text: 'DYCAST', cls: 'bg-[#00D084]/15 text-[#00D084]' },
  'browser-ingest': { text: 'CHROME', cls: 'bg-[#FFD166]/15 text-[#FFD166]' },
  webhook: { text: 'HOOK', cls: 'bg-purple-500/15 text-purple-300' },
};

function summarizeLiveEvent(event: LiveEvent): { user: string; detail: string } {
  switch (event.type) {
    case 'ENTER':
      return {
        user: event.user.nickname,
        detail:
          event.currentViewerCount !== undefined
            ? `进入直播间 (在线 ${event.currentViewerCount})`
            : '进入直播间',
      };
    case 'CHAT':
      return { user: event.user.nickname, detail: event.content };
    case 'LIKE':
      return {
        user: event.user.nickname,
        detail: `点赞 +${event.count}${event.total ? ` (总赞 ${event.total})` : ''}`,
      };
    case 'GIFT':
      return {
        user: event.user.nickname,
        detail: `送出 ${event.giftName} ×${event.count} (💎${event.totalDiamonds})`,
      };
    case 'FOLLOW':
      return { user: event.user.nickname, detail: '关注了主播' };
    case 'SHARE':
      return { user: event.user.nickname, detail: '分享了直播间' };
    case 'FANSCLUB':
      return {
        user: event.user.nickname,
        detail: `${event.action === 'JOIN' ? '加入' : '升级'}粉丝团 Lv.${event.level}`,
      };
    case 'ROOM_STATS':
      return {
        user: '直播间统计',
        detail: `在线 ${event.onlineViewers} 人${
          event.totalViewers ? ` · 累计 ${event.totalViewers}` : ''
        }`,
      };
    case 'LIVE_STATUS':
      return {
        user: '开播状态',
        detail: `${event.status}${event.title ? ` · ${event.title}` : ''}`,
      };
  }
}

export interface BridgeWsUrlValidation {
  valid: boolean;
  isLoopback: boolean;
  normalizedUrl: string;
  hostname?: string;
  error?: string;
  warning?: string;
}

const LOOPBACK_IPV4_RE = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === 'localhost' ||
    lower === '::1' ||
    lower === '[::1]' ||
    LOOPBACK_IPV4_RE.test(lower)
  );
}

export function validateBridgeWsUrl(rawUrl: string): BridgeWsUrlValidation {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      valid: false,
      isLoopback: false,
      normalizedUrl: '',
      error: '请输入上游 WebSocket 地址（必须以 ws:// 或 wss:// 开头）',
    };
  }
  if (!/^wss?:\/\//i.test(trimmed)) {
    return {
      valid: false,
      isLoopback: false,
      normalizedUrl: trimmed,
      error: '地址协议无效：必须以 ws:// 或 wss:// 开头（例如 ws://127.0.0.1:8757/ws）',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      isLoopback: false,
      normalizedUrl: trimmed,
      error: 'WebSocket 地址格式无效，请检查主机名与端口（例如 ws://127.0.0.1:8757/ws）',
    };
  }
  if ((parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') || !parsed.hostname) {
    return {
      valid: false,
      isLoopback: false,
      normalizedUrl: trimmed,
      error: 'WebSocket 地址缺少有效主机名，必须以 ws:// 或 wss:// 开头',
    };
  }

  const loopback = isLoopbackHostname(parsed.hostname);
  return {
    valid: true,
    isLoopback: loopback,
    normalizedUrl: trimmed,
    hostname: parsed.hostname,
    warning: loopback
      ? undefined
      : `检测到非本机回环地址 (${parsed.hostname})：服务端与桥接默认仅允许本机回环（127.0.0.1 / localhost / [::1]），连接远端主机需先设置 BRIDGE_ALLOW_REMOTE_WS=1。`,
  };
}

export interface EventLogStreamProps {
  eventLogs: ConsoleEventLogEntry[];
  onClearLogs: () => void;
}

function EventLogStreamImpl({ eventLogs, onClearLogs }: EventLogStreamProps) {
  const [typeFilter, setTypeFilter] = useState<EventTypeFilter>('ALL');
  const [sourceScope, setSourceScope] = useState<'ALL' | 'REAL' | 'SIM'>('ALL');
  const [streamPaused, setStreamPaused] = useState(false);
  const [frozenLogs, setFrozenLogs] = useState<ConsoleEventLogEntry[]>([]);
  const [pausedBaselineId, setPausedBaselineId] = useState<string | null>(null);

  const toggleStreamPause = () => {
    if (!streamPaused) {
      setFrozenLogs(eventLogs);
      setPausedBaselineId(eventLogs[0]?.localId ?? null);
      setStreamPaused(true);
    } else {
      setStreamPaused(false);
      setFrozenLogs([]);
      setPausedBaselineId(null);
    }
  };

  const bufferedCount = useMemo(() => {
    if (!streamPaused) return 0;
    if (!pausedBaselineId) return eventLogs.length;
    const idx = eventLogs.findIndex((item) => item.localId === pausedBaselineId);
    return idx === -1 ? eventLogs.length : idx;
  }, [streamPaused, pausedBaselineId, eventLogs]);

  const displayedLogs = useMemo(() => {
    const base = streamPaused ? frozenLogs : eventLogs;
    return base.filter(({ event }) => {
      if (typeFilter !== 'ALL' && event.type !== typeFilter) return false;
      if (sourceScope === 'REAL') {
        return event.source !== 'simulator' && event.source !== 'host-console';
      }
      if (sourceScope === 'SIM') {
        return event.source === 'simulator' || event.source === 'host-console';
      }
      return true;
    });
  }, [streamPaused, frozenLogs, eventLogs, typeFilter, sourceScope]);

  return (
    <section className="rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-[#00D084]" />
          <h3 className="text-sm font-bold text-slate-100">
            实时事件流监视器 (console:event_log)
          </h3>
          <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
            {displayedLogs.length} 条
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Source Scope */}
          <div className="flex rounded-lg border border-slate-800 bg-[#0B1020] p-0.5 text-[11px]">
            {(
              [
                ['ALL', '全部'],
                ['REAL', '仅真机'],
                ['SIM', '仅模拟'],
              ] as const
            ).map(([scope, label]) => (
              <button
                key={scope}
                type="button"
                onClick={() => setSourceScope(scope)}
                className={`rounded-md px-2 py-0.5 font-semibold transition ${
                  sourceScope === scope
                    ? 'bg-[#38BDF8]/20 text-[#38BDF8]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={toggleStreamPause}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
              streamPaused
                ? 'border-[#FFD166]/60 bg-[#FFD166]/15 text-[#FFD166]'
                : 'border-slate-700 bg-[#0B1020] text-slate-300 hover:border-slate-600'
            }`}
          >
            {streamPaused ? (
              <>
                <Play className="h-3 w-3 fill-current" />
                <span>
                  恢复实时{bufferedCount > 0 ? ` (+${bufferedCount})` : ''}
                </span>
              </>
            ) : (
              <>
                <Pause className="h-3 w-3" />
                <span>暂停滚动</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onClearLogs();
              setFrozenLogs([]);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0B1020] px-2 py-1 text-[11px] text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
            title="清空事件流"
          >
            <Trash2 className="h-3 w-3" />
            <span>清空</span>
          </button>
        </div>
      </div>

      {/* Event Type Filter Chips */}
      <div className="mb-2.5 flex flex-wrap gap-1">
        {EVENT_TYPE_FILTERS.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTypeFilter(t)}
            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold transition ${
              typeFilter === t
                ? 'border-[#38BDF8]/70 bg-[#38BDF8]/15 text-[#38BDF8]'
                : 'border-slate-800 bg-[#0B1020] text-slate-400 hover:text-slate-200'
            }`}
          >
            {t === 'ALL' ? '全部类型' : t}
          </button>
        ))}
      </div>

      {/* Rolling Stream Table */}
      <div className="h-72 overflow-y-auto rounded-lg border border-slate-800/90 bg-[#080C18] font-mono text-xs">
        {displayedLogs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center text-slate-500">
            <Radio className="h-5 w-5 opacity-50" />
            <div>暂无匹配的实时事件日志</div>
            <div className="text-[11px] text-slate-600">
              开启模拟器、手动注入或接入抖音真机后，事件将在此实时滚动
            </div>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/60">
            {displayedLogs.map((entry) => {
              const { event } = entry;
              const summary = summarizeLiveEvent(event);
              const srcBadge = SOURCE_BADGE_LABEL[event.source] ?? {
                text: event.source,
                cls: 'bg-slate-800 text-slate-300',
              };
              return (
                <div
                  key={entry.localId}
                  className="flex items-center gap-2 px-2.5 py-1.5 transition hover:bg-slate-900/70"
                  title={`msgId: ${event.msgId}`}
                >
                  <span className="shrink-0 text-[10px] text-slate-500 tabular-nums">
                    {formatClockTime(event.timestamp || entry.receivedAt)}
                  </span>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold ${srcBadge.cls}`}
                  >
                    {srcBadge.text}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-bold ${EVENT_BADGE_STYLE[event.type]}`}
                  >
                    {event.type}
                  </span>
                  <span className="max-w-[110px] shrink-0 truncate font-sans text-xs font-semibold text-slate-200">
                    {summary.user}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-sans text-xs text-slate-300">
                    {summary.detail}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

export const EventLogStream = memo(EventLogStreamImpl);
EventLogStream.displayName = 'EventLogStream';

function DouyinBridgeTabImpl({
  compact,
  bridgeStatus,
  eventLogs,
  giftCookieAlert,
  requireFollowToTrade = false,
  busyKey,
  goLiveCleanAck = false,
  onConfigureBridge,
  onStopBridge,
  onGoLiveClean,
  onUpdateRules,
  onClearLogs,
  onResetGiftCookieAlert,
  onNotify,
}: DouyinBridgeTabProps) {
  const [diagClockNow, setDiagClockNow] = useState<number>(() => Date.now());
  const [selectedAdapter, setSelectedAdapter] = useState<ConsoleBridgeAdapterType>(() => {
    const activeAdapter = bridgeStatus?.adapter;
    if (
      activeAdapter &&
      activeAdapter !== 'simulator' &&
      ADAPTER_CATALOG.some((a) => a.id === activeAdapter)
    ) {
      return activeAdapter as ConsoleBridgeAdapterType;
    }
    return 'cdp-direct';
  });
  const [wsUrlByAdapter, setWsUrlByAdapter] = useState<Record<string, string>>({
    dyhub: 'ws://127.0.0.1:8757/ws',
    'douyin-live-go': 'ws://127.0.0.1:1088/ws',
    'douyin-barrage-grab': 'ws://127.0.0.1:8888',
  });
  const [roomId, setRoomId] = useState(() => bridgeStatus?.roomId ?? '');
  const [autoStart, setAutoStart] = useState<boolean>(() => {
    const ext = bridgeStatus as (BridgeStatusSummary & { autoStart?: boolean }) | null;
    return Boolean(ext?.autoStart);
  });
  const [chromeAvailable, setChromeAvailable] = useState<boolean>(true);
  const [cdpLaunchMode, setCdpLaunchMode] = useState<'headless' | 'visible' | null>(null);
  const [authToken, setAuthToken] = useState('');
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [userscriptBusy, setUserscriptBusy] = useState<'download' | 'copy' | null>(null);
  const [cookieBannerDismissed, setCookieBannerDismissed] = useState(false);

  const userEditedRoomRef = useRef(false);
  const userEditedAutoStartRef = useRef(false);

  // Hydrate saved CDP collector config (roomId, autoStart, chromeAvailable) from /api/bridge/cdp/config
  useEffect(() => {
    let active = true;
    void fetchCdpConfig().then((cfg) => {
      if (!active) return;
      setChromeAvailable(cfg.chromeAvailable);
      if (cfg.roomId && !userEditedRoomRef.current) {
        setRoomId((prev) => (prev.trim() ? prev : cfg.roomId));
      }
      if (!userEditedAutoStartRef.current) {
        setAutoStart(cfg.autoStart);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Re-open cookie banner automatically if tracker resets and triggers again later
  useEffect(() => {
    if (!giftCookieAlert.shouldWarnMissingGiftCookie) {
      setCookieBannerDismissed(false);
    }
  }, [giftCookieAlert.shouldWarnMissingGiftCookie]);

  // Sync initial selection when bridgeStatus arrives
  const initializedRef = useRef(false);
  useEffect(() => {
    if (!initializedRef.current && bridgeStatus?.adapter) {
      const matched = ADAPTER_CATALOG.find((a) => a.id === bridgeStatus.adapter);
      if (matched) {
        if (matched.id !== 'simulator') {
          setSelectedAdapter(matched.id);
        }
        if (bridgeStatus.endpoint) {
          setWsUrlByAdapter((prev) => ({ ...prev, [matched.id]: bridgeStatus.endpoint! }));
        }
        if (bridgeStatus.roomId && !userEditedRoomRef.current) {
          setRoomId((prev) => (prev.trim() ? prev : bridgeStatus.roomId!));
        }
      }
      initializedRef.current = true;
    } else if (bridgeStatus?.roomId && !userEditedRoomRef.current) {
      setRoomId((prev) => (prev.trim() ? prev : bridgeStatus.roomId!));
    }
  }, [bridgeStatus]);

  const currentMeta = useMemo(
    () =>
      ADAPTER_CATALOG.find((a) => a.id === selectedAdapter) ?? ADAPTER_CATALOG[0],
    [selectedAdapter]
  );

  const currentWsUrl = wsUrlByAdapter[selectedAdapter] ?? currentMeta.defaultWsUrl ?? '';
  const wsUrlValidation = useMemo(
    () => (currentMeta.needsWsUrl ? validateBridgeWsUrl(currentWsUrl) : null),
    [currentMeta.needsWsUrl, currentWsUrl]
  );
  const wsUrlInvalid =
    currentMeta.needsWsUrl && wsUrlValidation !== null && !wsUrlValidation.valid;

  const dycastEndpoint = `ws://127.0.0.1:${PORTS.SERVER}/ws/bridge/dycast`;
  const httpIngestEndpoint = `http://127.0.0.1:${PORTS.SERVER}/api/bridge/ingest`;

  const handleCopy = async (id: string, value: string, label: string) => {
    const ok = await copyTextToClipboard(value);
    if (ok) {
      setCopiedId(id);
      onNotify('success', `已复制 ${label}`, value);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
    } else {
      onNotify('error', '复制失败', '请手动选中复制');
    }
  };

  const handleDownloadUserscript = async () => {
    setUserscriptBusy('download');
    try {
      const res = await fetch('/api/bridge/userscript');
      if (!res.ok) {
        onNotify('error', '下载油猴脚本失败', `服务器返回 HTTP ${res.status}`);
        return;
      }
      const code = await res.text();
      const blob = new Blob([code], { type: 'application/javascript;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'douyin-arena-bridge.user.js';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onNotify(
        'success',
        '已下载油猴采集脚本 (.user.js)',
        '可直接拖入或导入至 Tampermonkey 篡改猴'
      );
    } catch (err) {
      onNotify(
        'error',
        '下载油猴脚本失败',
        err instanceof Error ? err.message : '网络请求异常'
      );
    } finally {
      setUserscriptBusy(null);
    }
  };

  const handleCopyUserscript = async () => {
    setUserscriptBusy('copy');
    try {
      const res = await fetch('/api/bridge/userscript');
      if (!res.ok) {
        onNotify('error', '获取脚本代码失败', `服务器返回 HTTP ${res.status}`);
        return;
      }
      const code = await res.text();
      const ok = await copyTextToClipboard(code);
      if (ok) {
        setCopiedId('userscript-code');
        onNotify(
          'success',
          '已复制完整油猴脚本代码',
          '打开 Tampermonkey → 添加新脚本 → 全选粘贴保存即可'
        );
        window.setTimeout(
          () => setCopiedId((curr) => (curr === 'userscript-code' ? null : curr)),
          1800
        );
      } else {
        onNotify('error', '复制失败', '浏览器限制剪贴板，请改用「下载油猴脚本」');
      }
    } catch (err) {
      onNotify(
        'error',
        '获取脚本代码失败',
        err instanceof Error ? err.message : '网络请求异常'
      );
    } finally {
      setUserscriptBusy(null);
    }
  };

  const handleStartCdpDirect = async (headless: boolean, overrideRoomId?: string) => {
    const normalized = normalizeCdpRoomIdInput(
      overrideRoomId ?? (roomId.trim() || bridgeStatus?.roomId || '')
    );
    if (!normalized) {
      onNotify(
        'error',
        '请输入抖音直播间号',
        '例如：123456789012（网址 live.douyin.com/ 后的房间号）'
      );
      return;
    }
    if (!CDP_ROOM_ID_RE.test(normalized)) {
      onNotify(
        'error',
        '抖音直播间号格式无效',
        '仅支持 3~32 位字母、数字或 _ . -（例如 123456789012）'
      );
      return;
    }
    if (normalized !== roomId) {
      setRoomId(normalized);
    }
    setCdpLaunchMode(headless ? 'headless' : 'visible');
    try {
      await onConfigureBridge({
        adapter: 'cdp-direct',
        roomId: normalized,
        headless,
        autoStart,
      });
    } finally {
      setCdpLaunchMode(null);
    }
  };

  const handleSubmitBridge = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedAdapter === 'cdp-direct') {
      await handleStartCdpDirect(true);
      return;
    }
    if (currentMeta.needsWsUrl) {
      const check = validateBridgeWsUrl(currentWsUrl);
      if (!check.valid) {
        onNotify('error', 'WebSocket 地址无效', check.error);
        return;
      }
    }
    const config: BridgeConnectRequest = {
      adapter: selectedAdapter,
      autoReconnect,
    };
    if (currentMeta.needsWsUrl && currentWsUrl.trim()) {
      config.wsUrl = currentWsUrl.trim();
    }
    if (currentMeta.needsRoomId && roomId.trim()) {
      config.roomId = roomId.trim();
    }
    if (currentMeta.needsAuthToken && authToken.trim()) {
      config.authToken = authToken.trim();
    }
    await onConfigureBridge(config);
  };

  const bridgeState = bridgeStatus?.state ?? 'DISCONNECTED';
  const browserDiag = getBrowserIngestDiagnostics(bridgeStatus, diagClockNow);
  const latencyTelemetry = extractBridgeLatencyTelemetry(bridgeStatus);
  const cdpTelemetry = extractCdpTelemetry(bridgeStatus);
  const hasCdpTelemetryPills =
    cdpTelemetry.blockedMediaCount > 0 ||
    cdpTelemetry.wsRawFrames > 0 ||
    cdpTelemetry.cdpMode !== null;
  const isGoLiveCleanBusy = busyKey === 'round:GO_LIVE_CLEAN:';

  useEffect(() => {
    if (!browserDiag.isBrowserIngest || browserDiag.lastSignalAt === null) return;
    setDiagClockNow(Date.now());
    const id = window.setInterval(() => {
      setDiagClockNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [browserDiag.isBrowserIngest, browserDiag.lastSignalAt]);

  const topIconStyle = cdpTelemetry.needsVerification
    ? 'border-[#FF3B4E]/60 bg-[#FF3B4E]/15 text-[#FF5C6C]'
    : browserDiag.isBrowserIngest
      ? browserDiag.isVerifiedLive
        ? 'border-[#00D084]/45 bg-[#00D084]/15 text-[#00D084]'
        : browserDiag.isAwaitingHeartbeat
          ? 'border-amber-400/60 bg-amber-500/15 text-amber-300'
          : browserDiag.phase === 'ERROR'
            ? 'border-[#FF3B4E]/50 bg-[#FF3B4E]/15 text-[#FF3B4E]'
            : 'border-slate-700 bg-slate-900 text-slate-400'
      : bridgeState === 'CONNECTED'
        ? 'border-[#00D084]/45 bg-[#00D084]/15 text-[#00D084]'
        : bridgeState === 'ERROR'
          ? 'border-[#FF3B4E]/50 bg-[#FF3B4E]/15 text-[#FF3B4E]'
          : 'border-slate-700 bg-slate-900 text-slate-400';

  const topBadgeStyle = cdpTelemetry.needsVerification
    ? 'border-[#FF3B4E]/65 bg-[#FF3B4E]/18 text-[#FF8A96] animate-pulse'
    : browserDiag.isBrowserIngest
      ? browserDiag.isVerifiedLive
        ? 'border-[#00D084]/55 bg-[#00D084]/15 text-[#6EE7B7]'
        : browserDiag.isAwaitingHeartbeat
          ? 'border-amber-400/65 bg-amber-500/18 text-amber-200 animate-pulse'
          : browserDiag.phase === 'ERROR'
            ? 'border-[#FF3B4E]/50 bg-[#FF3B4E]/15 text-[#FF3B4E]'
            : 'border-slate-700 bg-slate-800 text-slate-400'
      : bridgeState === 'CONNECTED'
        ? 'border-[#00D084]/45 bg-[#00D084]/12 text-[#00D084]'
        : bridgeState === 'CONNECTING'
          ? 'border-[#FFD166]/45 bg-[#FFD166]/12 text-[#FFD166]'
          : bridgeState === 'ERROR'
            ? 'border-[#FF3B4E]/50 bg-[#FF3B4E]/15 text-[#FF3B4E]'
            : 'border-slate-700 bg-slate-800 text-slate-400';

  const topBadgeText = cdpTelemetry.needsVerification
    ? '⚠️ 需登录/验证'
    : browserDiag.isBrowserIngest
      ? browserDiag.badgeText
      : bridgeState;

  return (
    <div className="space-y-4">
      {/* 1. Active Bridge Telemetry Bar + Truthful Tampermonkey Diagnostics + Pre-Live Launch Bar */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`flex h-9 w-9 items-center justify-center rounded-xl border ${topIconStyle}`}
            >
              <Radio
                className={`h-4 w-4 ${
                  browserDiag.isAwaitingHeartbeat ? 'animate-pulse' : ''
                }`}
              />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-slate-100">抖音真机接入中心</h2>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${topBadgeStyle}`}
                >
                  {topBadgeText}
                </span>
                <span className="font-mono text-[11px] text-[#38BDF8]">
                  当前: {bridgeStatus?.adapter ?? 'simulator'}
                </span>
                {hasCdpTelemetryPills && (
                  <div
                    data-testid="cdp-direct-telemetry"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    {cdpTelemetry.cdpMode && (
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                          cdpTelemetry.cdpMode === 'headless'
                            ? 'border-[#38BDF8]/55 bg-[#38BDF8]/15 text-[#7DD3FC]'
                            : 'border-[#FFD166]/55 bg-[#FFD166]/15 text-[#FFD166]'
                        }`}
                      >
                        {cdpTelemetry.cdpMode === 'headless'
                          ? '👻 无头静默模式'
                          : '🪟 可见登录窗口'}
                      </span>
                    )}
                    {cdpTelemetry.blockedMediaCount > 0 && (
                      <span className="inline-flex items-center rounded-full border border-[#00D084]/55 bg-[#00D084]/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-[#6EE7B7] tabular-nums">
                        🛡️ 已屏蔽视频流 {cdpTelemetry.blockedMediaCount} 次 · 0 Mbps
                      </span>
                    )}
                    {cdpTelemetry.wsRawFrames > 0 && (
                      <span className="inline-flex items-center rounded-full border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-cyan-200 tabular-nums">
                        📡 WS 原帧 {cdpTelemetry.wsRawFrames}
                      </span>
                    )}
                  </div>
                )}
                {(browserDiag.isBrowserIngest || cdpTelemetry.isCdpDirect) &&
                  (latencyTelemetry.wsTapEvents > 0 ||
                    latencyTelemetry.lastIngestProcMs !== null) && (
                    <span
                      data-testid="bridge-latency-telemetry"
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#38BDF8]/55 bg-[#38BDF8]/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-[#7DD3FC] tabular-nums"
                    >
                      {latencyTelemetry.wsTapEvents > 0 && (
                        <span>⚡ WS直抓 {latencyTelemetry.wsTapEvents} 帧</span>
                      )}
                      {latencyTelemetry.wsTapEvents > 0 &&
                        latencyTelemetry.lastIngestProcMs !== null && (
                          <span className="text-slate-500">·</span>
                        )}
                      {latencyTelemetry.lastIngestProcMs !== null && (
                        <span className="text-[#6EE7B7]">
                          服务端耗时 {latencyTelemetry.lastIngestProcMs}ms
                        </span>
                      )}
                    </span>
                  )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                {cdpTelemetry.isCdpDirect ? (
                  <>
                    <span>房间: {bridgeStatus?.roomId || '未绑定'}</span>
                    <span>累计接收: {bridgeStatus?.eventsReceived ?? 0}</span>
                    <span>速率: {(bridgeStatus?.eventsPerSec ?? 0).toFixed(1)} ev/s</span>
                    {bridgeStatus?.lastEventAt && (
                      <span>最近事件: {formatClockTime(bridgeStatus.lastEventAt)}</span>
                    )}
                  </>
                ) : browserDiag.isBrowserIngest ? (
                  <>
                    <span>捕获模式: {browserDiag.hookMode}</span>
                    <span>挂载容器: {browserDiag.domObservers}</span>
                    <span>累计接收: {browserDiag.eventsReceived}</span>
                    <span>速率: {(bridgeStatus?.eventsPerSec ?? 0).toFixed(1)} ev/s</span>
                    {browserDiag.secondsSinceHeartbeat !== null && (
                      <span>心跳: {browserDiag.secondsSinceHeartbeat}s 前</span>
                    )}
                    {browserDiag.secondsSinceEvent !== null && (
                      <span>最近事件: {browserDiag.secondsSinceEvent}s 前</span>
                    )}
                  </>
                ) : (
                  <>
                    <span>在线桥接进程: {bridgeStatus?.connectedBridges ?? 0}</span>
                    <span>累计接收: {bridgeStatus?.eventsReceived ?? 0}</span>
                    <span>速率: {(bridgeStatus?.eventsPerSec ?? 0).toFixed(1)} ev/s</span>
                    {bridgeStatus?.lastEventAt && (
                      <span>最近事件: {formatClockTime(bridgeStatus.lastEventAt)}</span>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={busyKey === 'bridge:stop'}
            onClick={() => void onStopBridge()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#FF3B4E]/45 bg-[#FF3B4E]/12 px-3 py-1.5 text-xs font-bold text-[#FF5C6C] transition hover:bg-[#FF3B4E]/22 disabled:opacity-50"
          >
            <Unplug className="h-3.5 w-3.5" />
            <span>断开外部连接</span>
          </button>
        </div>

        {/* Prominent Manual Verification / Login Banner for Built-in Zero-Video CDP Collector */}
        {cdpTelemetry.needsVerification && (
          <div
            role="alert"
            data-testid="cdp-verification-banner"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FF3B4E]/65 bg-gradient-to-r from-[#FF3B4E]/16 via-amber-500/15 to-[#FF3B4E]/10 px-3.5 py-2.5 text-xs"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#FF3B4E]/20 text-[#FF6B7B]">
                <AlertTriangle className="h-4 w-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <div className="font-extrabold text-amber-200">
                  ⚠️ 抖音页面需要您本人登录或完成安全验证
                </div>
                <p className="text-[11px] leading-relaxed text-amber-100/90">
                  后台无头模式已自动暂停重连，请点击右侧{' '}
                  <strong className="text-white">「🪟 打开可见窗口登录/验证」</strong>{' '}
                  在可见浏览器中手动完成一次登录或校验，完成后再切回「🚀 启动无视频自动直抓」即可恢复 0 Mbps 静默直连。
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={busyKey === 'bridge:configure'}
              onClick={() => {
                setSelectedAdapter('cdp-direct');
                void handleStartCdpDirect(false, roomId || bridgeStatus?.roomId);
              }}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-300/70 bg-gradient-to-r from-amber-400 to-[#FFD166] px-3 py-1.5 text-xs font-extrabold text-[#161005] shadow-sm shadow-amber-500/25 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>🪟 打开可见窗口登录/验证</span>
            </button>
          </div>
        )}

        {/* Truthful Chrome Tampermonkey Live Signal Diagnostic Panel */}
        {browserDiag.isBrowserIngest && browserDiag.isAwaitingHeartbeat && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/55 bg-amber-500/12 px-3.5 py-2.5 text-xs text-amber-100">
            <div className="flex min-w-0 items-start gap-2">
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-amber-300" />
              <div className="min-w-0 space-y-0.5">
                <div className="font-extrabold text-amber-200">
                  {browserDiag.badgeText}
                </div>
                <p className="text-[11px] leading-relaxed text-amber-100/90">
                  {browserDiag.guidanceText}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-amber-200/90 tabular-nums">
              <span className="rounded bg-black/30 px-2 py-0.5">
                模式: {browserDiag.hookMode}
              </span>
              <span className="rounded bg-black/30 px-2 py-0.5">
                挂载容器: {browserDiag.domObservers}
              </span>
              {browserDiag.secondsSinceHeartbeat !== null && (
                <span className="rounded bg-black/30 px-2 py-0.5">
                  心跳 {browserDiag.secondsSinceHeartbeat}s 前
                </span>
              )}
            </div>
          </div>
        )}

        {browserDiag.isBrowserIngest && browserDiag.isVerifiedLive && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#00D084]/55 bg-[#00D084]/12 px-3.5 py-2.5 text-xs text-emerald-100">
            <div className="flex items-center gap-2 font-extrabold text-[#6EE7B7]">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#00D084]" />
              <span>{browserDiag.badgeText}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-emerald-100 tabular-nums">
              <span className="rounded border border-[#00D084]/40 bg-black/25 px-2 py-0.5 font-bold">
                {browserDiag.hookMode}
              </span>
              <span className="rounded border border-[#00D084]/40 bg-black/25 px-2 py-0.5">
                挂载容器: {browserDiag.domObservers}
              </span>
              <span className="rounded border border-[#00D084]/40 bg-black/25 px-2 py-0.5">
                累计事件: {browserDiag.eventsReceived}
              </span>
              {browserDiag.secondsSinceSignal !== null && (
                <span className="rounded border border-[#00D084]/40 bg-black/25 px-2 py-0.5">
                  最近信号 {browserDiag.secondsSinceSignal}s 前
                </span>
              )}
            </div>
          </div>
        )}

        {/* Above-the-Fold Pre-Live Launch Bar: Tampermonkey Bridge -> Green Heartbeat -> GO_LIVE_CLEAN */}
        <div className="space-y-2.5 rounded-xl border border-[#38BDF8]/40 bg-gradient-to-r from-[#38BDF8]/12 via-[#0F1B33]/90 to-[#00D084]/10 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-slate-100">
                <span>⚡ 开播直连流程：Chrome 油猴接入 → 核验绿灯心跳 → 正式开播清场</span>
                <span className="rounded border border-[#38BDF8]/45 bg-[#38BDF8]/18 px-1.5 py-0.5 text-[10px] font-bold text-[#7DD3FC]">
                  {USERSCRIPT_TURBO_VERSION_LABEL}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-400">
                安装或升级至 {USERSCRIPT_TURBO_VERSION_LABEL}，用已登录抖音账号的 Chrome 打开直播间，确认上方真机信号变绿后点击一键清场开播
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {!browserDiag.isBrowserIngest && (
                <button
                  type="button"
                  disabled={busyKey === 'bridge:configure'}
                  onClick={() => {
                    setSelectedAdapter('browser-ingest');
                    void onConfigureBridge({
                      adapter: 'browser-ingest',
                      autoReconnect: true,
                    });
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#FFD166]/60 bg-[#FFD166]/18 px-3 py-1.5 text-xs font-extrabold text-[#FFD166] transition hover:bg-[#FFD166]/28 active:scale-[0.98] disabled:opacity-50"
                >
                  <Plug className="h-3.5 w-3.5" />
                  <span>启用油猴接收</span>
                </button>
              )}
              <a
                href="/douyin-livestock-bridge.user.js"
                target="_blank"
                rel="noopener noreferrer"
                title="在已安装 Tampermonkey 的 Chrome 中打开即可直接弹出安装按钮"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-[#38BDF8] to-cyan-400 px-3 py-1.5 text-xs font-extrabold text-[#081020] shadow-sm shadow-[#38BDF8]/35 transition hover:brightness-110 active:scale-[0.98]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>一键唤起油猴安装</span>
              </a>
              <button
                type="button"
                disabled={userscriptBusy !== null}
                onClick={() => void handleDownloadUserscript()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#38BDF8]/55 bg-[#38BDF8]/15 px-3 py-1.5 text-xs font-bold text-[#7DD3FC] transition hover:bg-[#38BDF8]/25 active:scale-[0.98] disabled:opacity-50"
              >
                {userscriptBusy === 'download' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>下载油猴脚本 (.user.js)</span>
              </button>
              <button
                type="button"
                disabled={userscriptBusy !== null}
                onClick={() => void handleCopyUserscript()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#38BDF8]/55 bg-[#0B1020] px-3 py-1.5 text-xs font-bold text-[#38BDF8] transition hover:bg-[#38BDF8]/15 active:scale-[0.98] disabled:opacity-50"
              >
                {userscriptBusy === 'copy' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : copiedId === 'userscript-code' ? (
                  <Check className="h-3.5 w-3.5 text-[#00D084]" />
                ) : (
                  <FileCode2 className="h-3.5 w-3.5" />
                )}
                <span>
                  {copiedId === 'userscript-code' ? '已复制脚本代码' : '复制脚本代码'}
                </span>
              </button>
              <button
                type="button"
                disabled={isGoLiveCleanBusy}
                onClick={() => void onGoLiveClean?.(true)}
                title="一键关闭模拟观众、清空模拟与排练测试角色并开启纯净第 1 局（保留真观众永久积分）"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-400/80 bg-gradient-to-r from-[#00D084] to-emerald-500 px-3 py-1.5 text-xs font-extrabold text-[#061410] shadow-sm shadow-[#00D084]/30 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
              >
                <Rocket
                  className={`h-3.5 w-3.5 ${isGoLiveCleanBusy ? 'animate-bounce' : ''}`}
                />
                <span>{isGoLiveCleanBusy ? '清场开局中...' : '🚀 正式开播清场'}</span>
              </button>
            </div>
          </div>

          {goLiveCleanAck && (
            <div
              role="status"
              className="flex items-center gap-1.5 rounded-lg border border-[#00D084]/55 bg-[#00D084]/15 px-2.5 py-1.5 text-[11px] font-bold text-[#6EE7B7]"
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#00D084]" />
              <span>{GO_LIVE_CLEAN_SUCCESS_TOAST}</span>
            </div>
          )}

          {/* Follow-Gate (requireFollowToTrade) Reassurance & Quick Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/90 bg-[#0B1020]/75 px-3 py-2 text-[11px]">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <UserCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#00D084]" />
              <div className="min-w-0">
                <span className="font-bold text-slate-200">
                  关注门槛 ({requireFollowToTrade ? '已开启' : '已关闭'})：
                </span>
                <span className="text-[#A7F3D0]">{FOLLOW_GATE_REASSURANCE_NOTE}</span>
              </div>
            </div>
            {onUpdateRules && (
              <button
                type="button"
                role="switch"
                aria-checked={requireFollowToTrade}
                disabled={busyKey === 'rules:follow'}
                onClick={() =>
                  void onUpdateRules(
                    { requireFollowToTrade: !requireFollowToTrade },
                    !requireFollowToTrade
                      ? '已开启「关注后解锁弹幕互动」'
                      : '已关闭关注门槛（路人可直接进队）'
                  )
                }
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 transition disabled:opacity-50 ${
                  requireFollowToTrade
                    ? 'border-[#00D084]/70 bg-[#00D084]/25'
                    : 'border-slate-700 bg-slate-800'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 rounded-full transition-transform ${
                    requireFollowToTrade
                      ? 'translate-x-5 bg-[#00D084] shadow-sm shadow-[#00D084]/50'
                      : 'translate-x-0.5 bg-slate-400'
                  }`}
                />
              </button>
            )}
          </div>
        </div>

        {/* Dynamic sessionid_ss Cookie Reminder Banner (when real chat flows with 0 gifts) */}
        {giftCookieAlert.shouldWarnMissingGiftCookie && !cookieBannerDismissed && (
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[#FFD166]/60 bg-[#FFD166]/10 px-3.5 py-2.5 text-xs">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#FFD166]/20 text-[#FFD166]">
                <Cookie className="h-4 w-4" />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5 font-extrabold text-[#FFD166]">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>收礼 Cookie (sessionid_ss) 提醒</span>
                  <span className="rounded bg-black/30 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-200 tabular-nums">
                    已收真机弹幕 {giftCookieAlert.realChatCount} 条 · 持续{' '}
                    {giftCookieAlert.elapsedSecWithoutGift}s · 礼物 0
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed text-amber-100/90">
                  检测到真机弹幕正常流入但暂未收到礼物事件。抖音未登录/匿名态仅推送公屏文字，
                  <strong className="text-white">采集礼物必须携带登录态 sessionid_ss Cookie</strong>：
                  使用 <code className="rounded bg-black/30 px-1 font-mono">dyhub / douyinLive</code>{' '}
                  请补充含 <code className="rounded bg-black/30 px-1 font-mono">sessionid_ss</code>{' '}
                  的 Cookie 后重连；使用 <strong className="text-white">油猴脚本</strong> 请确认浏览器已登录抖音账号。
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={onResetGiftCookieAlert}
                className="inline-flex items-center gap-1 rounded-lg border border-[#FFD166]/45 bg-[#0B1020] px-2.5 py-1 text-[11px] font-semibold text-[#FFD166] transition hover:bg-[#FFD166]/15"
              >
                <RotateCcw className="h-3 w-3" />
                <span>重新检测</span>
              </button>
              <button
                type="button"
                onClick={() => setCookieBannerDismissed(true)}
                className="rounded-lg border border-slate-700 bg-[#0B1020] p-1 text-slate-400 transition hover:text-white"
                aria-label="暂时关闭 Cookie 提醒"
                title="暂时关闭提醒"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {bridgeStatus?.lastError && (
          <div className="flex items-start gap-2 rounded-lg border border-[#FF3B4E]/45 bg-[#FF3B4E]/10 px-3 py-2 text-xs text-[#FF8A96]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF3B4E]" />
            <span>桥接异常: {bridgeStatus.lastError}</span>
          </div>
        )}
      </section>

      {/* 2. Adapter Selector Cards (All 7) */}
      <section className="rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            选择接入协议适配器 (支持 macOS & Windows · 7 套全兼容)
          </h3>
        </div>

        <div
          className={`grid gap-2.5 ${
            compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3'
          }`}
        >
          {ADAPTER_CATALOG.map((adapter) => {
            const isSelected = selectedAdapter === adapter.id;
            const isConfiguredAdapter = bridgeStatus?.adapter === adapter.id;
            const isBrowserCard = adapter.id === 'browser-ingest';
            const isCdpCard = adapter.id === 'cdp-direct';
            const isNeedsVerify = isCdpCard && isConfiguredAdapter && cdpTelemetry.needsVerification;
            const isConnected = isBrowserCard
              ? isConfiguredAdapter && browserDiag.isVerifiedLive
              : isConfiguredAdapter && bridgeState === 'CONNECTED' && !isNeedsVerify;
            const isConnecting = isBrowserCard
              ? isConfiguredAdapter && browserDiag.isAwaitingHeartbeat
              : isConfiguredAdapter && bridgeState === 'CONNECTING';
            const isError = isConfiguredAdapter && bridgeState === 'ERROR' && !isNeedsVerify;
            const isStandbyConfigured =
              isConfiguredAdapter && bridgeState === 'DISCONNECTED' && !isNeedsVerify;
            return (
              <button
                key={adapter.id}
                type="button"
                data-testid={`adapter-card-${adapter.id}`}
                onClick={() => setSelectedAdapter(adapter.id)}
                className={`flex flex-col justify-between rounded-xl border p-3 text-left transition ${
                  adapter.featured
                    ? isSelected
                      ? 'border-[#00D084] bg-gradient-to-br from-[#00D084]/16 via-[#38BDF8]/10 to-[#0B1020] ring-1 ring-[#00D084]/50 shadow-md shadow-[#00D084]/15'
                      : 'border-[#00D084]/45 bg-gradient-to-br from-[#00D084]/8 to-[#0B1020]/90 hover:border-[#00D084]/75'
                    : isSelected
                      ? 'border-[#38BDF8] bg-[#38BDF8]/12 ring-1 ring-[#38BDF8]/40'
                      : 'border-slate-800 bg-[#0B1020]/85 hover:border-slate-700 hover:bg-slate-900/90'
                }`}
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-sm font-bold text-slate-100">
                      {adapter.name}
                    </span>
                    <div className="flex items-center gap-1">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          adapter.featured
                            ? 'border border-[#00D084]/55 bg-[#00D084]/20 text-[#6EE7B7]'
                            : 'bg-[#FFD166]/15 text-[#FFD166]'
                        }`}
                      >
                        {adapter.tag}
                      </span>
                      {isConnected && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-[#00D084]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#00D084]">
                          <CheckCircle2 className="h-2.5 w-2.5" />
                          {isBrowserCard ? '✓ 真机信号' : '运行中'}
                        </span>
                      )}
                      {isConnecting && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-200 animate-pulse">
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          {isBrowserCard ? '⏳ 等待心跳' : '连接中'}
                        </span>
                      )}
                      {isNeedsVerify && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-[#FF3B4E]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#FF6B7B]">
                          <AlertTriangle className="h-2.5 w-2.5" />
                          需登录/验证
                        </span>
                      )}
                      {isError && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-[#FF3B4E]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#FF5C6C]">
                          <AlertCircle className="h-2.5 w-2.5" />
                          连接异常
                        </span>
                      )}
                      {isStandbyConfigured && (
                        <span className="rounded bg-slate-700/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                          已配置
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                    {adapter.summary}
                  </p>
                </div>

                <div className="mt-2.5 flex items-center justify-between border-t border-slate-800/80 pt-2 text-[10px] text-slate-500">
                  <span>{adapter.platform}</span>
                  <span className="font-mono text-slate-400">{adapter.id}</span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Dynamic Config Form + Inbound Endpoints & Setup Guide */}
      <div className={`grid gap-4 ${compact ? 'grid-cols-1' : 'grid-cols-1 xl:grid-cols-12'}`}>
        {/* Config Form & Inbound Endpoints */}
        <section
          className={`space-y-4 rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25 ${
            compact ? '' : 'xl:col-span-6'
          }`}
        >
          <div className="flex items-center gap-2">
            <Plug className="h-4 w-4 text-[#38BDF8]" />
            <h3 className="text-sm font-bold text-slate-100">
              连接参数 · {currentMeta.name}
            </h3>
          </div>

          <form onSubmit={(e) => void handleSubmitBridge(e)} className="space-y-3">
            {currentMeta.needsBridgeDaemon && (bridgeStatus?.connectedBridges ?? 0) === 0 && (
              <div className="rounded-lg border border-[#FFD166]/35 bg-[#FFD166]/[0.07] px-3 py-2 text-[11px] text-[#FFD166]">
                提示：此模式需要本地桥接守护进程在线。请在终端运行{' '}
                <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-white">
                  npm run dev:all
                </code>{' '}
                后点击下方连接。
              </div>
            )}

            {currentMeta.needsWsUrl && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  上游 WebSocket 地址 (wsUrl)
                </label>
                <input
                  type="text"
                  aria-invalid={wsUrlInvalid}
                  value={currentWsUrl}
                  onChange={(e) =>
                    setWsUrlByAdapter((prev) => ({
                      ...prev,
                      [selectedAdapter]: e.target.value,
                    }))
                  }
                  placeholder={currentMeta.defaultWsUrl}
                  className={`w-full rounded-lg border bg-[#0B1020] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 outline-none transition ${
                    wsUrlInvalid
                      ? 'border-[#FF3B4E] focus:border-[#FF3B4E]'
                      : wsUrlValidation && !wsUrlValidation.isLoopback
                        ? 'border-amber-400/75 focus:border-amber-400'
                        : 'border-slate-700 focus:border-[#38BDF8]'
                  }`}
                />
                {wsUrlValidation?.error && (
                  <div
                    role="alert"
                    className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-[#FF3B4E]/50 bg-[#FF3B4E]/12 px-2.5 py-1.5 text-[11px] text-[#FF8A96]"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FF3B4E]" />
                    <span>{wsUrlValidation.error}</span>
                  </div>
                )}
                {wsUrlValidation?.warning && (
                  <div className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/12 px-2.5 py-1.5 text-[11px] text-amber-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                    <span>{wsUrlValidation.warning}</span>
                  </div>
                )}
              </div>
            )}

            {selectedAdapter === 'cdp-direct' && !chromeAvailable && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-400/50 bg-amber-500/12 px-3 py-2 text-[11px] text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                <span>
                  未检测到本机 Chrome 浏览器：请安装 Google Chrome 或设置{' '}
                  <code className="rounded bg-black/35 px-1 font-mono text-white">CHROME_PATH</code>
                  ，也可改用下方 Chrome 油猴脚本接入。
                </span>
              </div>
            )}

            {currentMeta.needsRoomId && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  抖音直播间号 (roomId / web_rid)
                </label>
                <input
                  type="text"
                  data-testid="cdp-room-id-input"
                  value={roomId}
                  onChange={(e) => {
                    userEditedRoomRef.current = true;
                    setRoomId(e.target.value);
                  }}
                  placeholder={
                    selectedAdapter === 'cdp-direct'
                      ? '例如：123456789012'
                      : '例如：516466932480（网址 live.douyin.com/ 后的数字）'
                  }
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1020] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-[#38BDF8]"
                />
              </div>
            )}

            {selectedAdapter === 'cdp-direct' && (
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0B1020]/70 px-3 py-2 text-xs text-slate-200">
                <span className="font-medium">开机/重启自动绑定该房间</span>
                <input
                  data-testid="cdp-autostart-checkbox"
                  type="checkbox"
                  checked={autoStart}
                  onChange={(e) => {
                    userEditedAutoStartRef.current = true;
                    setAutoStart(e.target.checked);
                  }}
                  className="h-4 w-4 accent-[#00D084]"
                />
              </label>
            )}

            {currentMeta.needsAuthToken && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  认证密钥 (authToken · 可选)
                </label>
                <input
                  type="password"
                  value={authToken}
                  onChange={(e) => setAuthToken(e.target.value)}
                  placeholder="如目标服务未开启鉴权可留空"
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1020] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-[#38BDF8]"
                />
              </div>
            )}

            {currentMeta.needsWsUrl && (
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-800 bg-[#0B1020]/70 px-3 py-2 text-xs text-slate-300">
                <span>断线自动指数退避重连 (autoReconnect)</span>
                <input
                  type="checkbox"
                  checked={autoReconnect}
                  onChange={(e) => setAutoReconnect(e.target.checked)}
                  className="h-4 w-4 accent-[#38BDF8]"
                />
              </label>
            )}

            {selectedAdapter === 'cdp-direct' ? (
              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    data-testid="cdp-start-headless-btn"
                    disabled={busyKey === 'bridge:configure'}
                    className="flex min-w-[175px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-[#00D084] to-emerald-500 px-3.5 py-2.5 text-xs font-extrabold text-[#061410] shadow-md shadow-[#00D084]/25 transition hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busyKey === 'bridge:configure' && cdpLaunchMode === 'headless' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    <span>🚀 启动无视频自动直抓</span>
                  </button>

                  <button
                    type="button"
                    data-testid="cdp-start-visible-btn"
                    disabled={busyKey === 'bridge:configure'}
                    onClick={() => void handleStartCdpDirect(false)}
                    className="flex min-w-[175px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#38BDF8]/60 bg-[#38BDF8]/15 px-3.5 py-2.5 text-xs font-extrabold text-[#7DD3FC] transition hover:bg-[#38BDF8]/25 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busyKey === 'bridge:configure' && cdpLaunchMode === 'visible' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    <span>🪟 打开可见窗口登录/验证</span>
                  </button>

                  <button
                    type="button"
                    data-testid="cdp-stop-btn"
                    disabled={busyKey === 'bridge:stop'}
                    onClick={() => void onStopBridge()}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#FF3B4E]/45 bg-[#FF3B4E]/10 px-3.5 py-2.5 text-xs font-bold text-[#FF6B7B] transition hover:bg-[#FF3B4E]/20 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span>⏹ 停止直抓</span>
                  </button>
                </div>

                <p className="rounded-lg border border-slate-800/90 bg-[#080C18]/80 px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-400">
                  {CDP_DIRECT_VISIBLE_HELPER_TEXT}
                </p>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="submit"
                  disabled={busyKey === 'bridge:configure' || wsUrlInvalid}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-[#00D084] to-emerald-500 px-4 py-2.5 text-xs font-extrabold text-[#061410] shadow-md shadow-[#00D084]/20 transition hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Plug className="h-3.5 w-3.5" />
                  <span>
                    {selectedAdapter === 'simulator'
                      ? '切换至内置模拟器'
                      : selectedAdapter === 'dycast' || selectedAdapter === 'browser-ingest'
                        ? `启用 ${currentMeta.name} 接收模式`
                        : `应用配置并连接 ${currentMeta.name}`}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={busyKey === 'bridge:stop'}
                  onClick={() => void onStopBridge()}
                  className="rounded-lg border border-slate-700 bg-[#0B1020] px-3.5 py-2.5 text-xs font-semibold text-slate-300 transition hover:border-[#FF3B4E]/50 hover:text-[#FF5C6C]"
                >
                  停止
                </button>
              </div>
            )}
          </form>

          {/* Copyable Inbound Endpoints */}
          <div className="space-y-2 border-t border-slate-800/90 pt-3">
            <div className="text-[11px] font-bold text-slate-300">
              本机直连接收端点 (一键复制)
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0B1020] px-2.5 py-2">
              <div className="min-w-0">
                <div className="text-[10px] text-slate-400">
                  skmcj/dycast 反向推送 WS 地址
                </div>
                <code className="block truncate font-mono text-xs text-[#38BDF8]">
                  {dycastEndpoint}
                </code>
              </div>
              <button
                type="button"
                onClick={() =>
                  void handleCopy('dycast', dycastEndpoint, 'dycast WS 推送端点')
                }
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-semibold text-slate-200 transition hover:border-[#38BDF8]"
              >
                {copiedId === 'dycast' ? (
                  <Check className="h-3.5 w-3.5 text-[#00D084]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>复制</span>
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0B1020] px-2.5 py-2">
              <div className="min-w-0">
                <div className="text-[10px] text-slate-400">
                  Chrome 油猴脚本 / Webhook HTTP Ingest 接口
                </div>
                <code className="block truncate font-mono text-xs text-[#FFD166]">
                  {httpIngestEndpoint}
                </code>
              </div>
              <button
                type="button"
                onClick={() =>
                  void handleCopy('ingest', httpIngestEndpoint, 'HTTP Ingest 接口')
                }
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-semibold text-slate-200 transition hover:border-[#FFD166]"
              >
                {copiedId === 'ingest' ? (
                  <Check className="h-3.5 w-3.5 text-[#00D084]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>复制</span>
              </button>
            </div>
          </div>
        </section>

        {/* Step-by-step Setup Guide per Adapter */}
        <section
          className={`flex flex-col justify-between rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25 ${
            compact ? '' : 'xl:col-span-6'
          }`}
        >
          <div>
            <div className="mb-3 flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-[#FFD166]" />
              <h3 className="text-sm font-bold text-slate-100">
                接入指引 · {currentMeta.name}
              </h3>
            </div>

            <ol className="space-y-2.5">
              {currentMeta.steps.map((step, i) => (
                <li
                  key={step}
                  className="flex items-start gap-2.5 rounded-lg border border-slate-800/80 bg-[#0B1020]/80 p-2.5 text-xs leading-relaxed text-slate-300"
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#38BDF8]/15 font-mono text-[11px] font-bold text-[#38BDF8]">
                    {i + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </div>

          <div className="mt-3 space-y-2">
            <div className="rounded-lg border border-slate-800 bg-[#080C18] px-3 py-2 text-[11px] text-slate-400">
              <strong className="text-[#FFD166]">实战建议：</strong> {currentMeta.tip}
            </div>
            <div className="rounded-lg border border-[#38BDF8]/25 bg-[#0B1020]/80 px-3 py-2 text-[10px] text-slate-400">
              <strong className="text-[#38BDF8]">收礼排查提示：</strong>{' '}
              如仅收到弹幕却收不到礼物，99% 是上游未携带登录态{' '}
              <code className="font-mono text-slate-200">sessionid_ss</code> Cookie（未登录游客态不推礼物帧）。
            </div>
          </div>
        </section>
      </div>

      {/* 4. Live Event Inspector Stream */}
      <EventLogStream eventLogs={eventLogs} onClearLogs={onClearLogs} />
    </div>
  );
}

export const DouyinBridgeTab = memo(DouyinBridgeTabImpl);
DouyinBridgeTab.displayName = 'DouyinBridgeTab';
