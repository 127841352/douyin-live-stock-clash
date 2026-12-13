import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { WebSocket, type RawData } from 'ws';
import type { BridgeConnectionState, LiveEvent } from '@livestock/shared';
import {
  decodeDouyinPushFrameBase64,
  type DouyinPushFrameDecodeStats,
} from './douyinPushFrame.js';
import { GiftComboTracker } from './dycastIngress.js';

/**
 * URL patterns blocked at the Chrome DevTools Protocol (`Network.setBlockedURLs`) layer
 * BEFORE `Page.navigate` so video/audio streams consume 0 Mbps while JS/CSS/API/WebSockets
 * remain 100% functional.
 */
export const ZERO_VIDEO_BLOCKED_URLS: readonly string[] = [
  '*.flv*',
  '*.m3u8*',
  '*.ts?*',
  '*.m4s?*',
  '*.mp4*',
  '*pull-flv*',
  '*pull-hls*',
  '*pull-f3*',
  '*pull-l3*',
  '*pull-cmaf*',
  '*pull-rtmp*',
  '*.douyincdn.com/*.flv*',
  '*.douyincdn.com/*.m3u8*',
  '*.douyincdn.com/*.ts*',
  '*.douyincdn.com/*.m4s*',
];

/**
 * Additional heavy non-essential visual/audio asset URLs blocked ONLY in silent (`headless: true`)
 * mode to slash Chrome RAM & CPU without touching JS, CSS, JSON APIs, login endpoints, or WebSockets.
 * NEVER applied in `visible` QR-login mode so QR codes and verification UI render normally.
 */
export const SILENT_MODE_EXTRA_BLOCKED_URLS: readonly string[] = [
  '*.webp',
  '*.webp?*',
  '*.svga',
  '*.svga?*',
  '*.gif',
  '*.gif?*',
  '*.woff2',
  '*.woff2?*',
  '*.ttf',
  '*.ttf?*',
  '*.mp3',
  '*.mp3?*',
  '*://*.douyinpic.com/*',
  '*://p*-webcast.douyinpic.com/*',
];

export const CDP_COLLECTOR_CONFIG_FILENAME = 'cdp-collector-config.json';
export const CDP_CHROME_PROFILE_DIRNAME = 'cdp-chrome-profile';

export const CDP_VERIFICATION_GUIDANCE =
  '抖音页面需要您本人登录或完成一次验证，请点击「打开可见窗口登录/验证」完成后再切回无视频静默模式';

export const CDP_FIRST_LOGIN_GUIDANCE =
  '首次使用需要登录一次抖音账号，请点击「打开可见窗口登录/验证」扫码登录，完成后即可切回无视频静默直抓！';

export const CDP_OFFLINE_MESSAGE = '房间暂未开播，自动待命等待开播…';
export const CDP_NETWORK_MAX_TOTAL_BUFFER_BYTES = 1024 * 1024; // 1 MiB cap: collector never reads HTTP response bodies
export const CDP_NETWORK_MAX_RESOURCE_BUFFER_BYTES = 256 * 1024; // 256 KiB per-resource cap
export const CDP_CHROME_DISK_CACHE_BYTES = 32 * 1024 * 1024; // 32 MiB disk cache cap
export const CDP_CHROME_MEDIA_CACHE_BYTES = 1024 * 1024; // 1 MiB media cache cap
export const CDP_CHROME_MAX_OLD_SPACE_MB = 256; // 256 MiB V8 renderer heap ceiling
export const DEFAULT_IDLE_RECYCLE_MS = 30 * 60 * 1000; // 30 min idle recycle to reclaim Douyin SPA memory

const DOUYIN_ROOM_ID_RE = /^[A-Za-z0-9_.-]{3,32}$/;
const DOUYIN_WS_URL_RE = /webcast|frontier|douyin\.com/i;
const LOOPBACK_WS_URL_RE = /^wss?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i;
const DEVTOOLS_LISTENING_RE = /DevTools listening on (ws:\/\/[^\s]+)/i;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const VERIFICATION_URL_RE =
  /(?:verifycenter|verify\.snssdk\.com|rmc\.bytedance\.com|bdturing|captcha|verify\b|passport\.douyin\.com|\/login\b)/i;
const SUBFRAME_VERIFICATION_URL_RE = /(?:verifycenter|captcha|bdturing|verify\.snssdk\.com)/i;
const VERIFICATION_TITLE_RE =
  /(?:verify|captcha|bdturing|滑块|安全验证|人机验证|验证码)/i;
const VERIFICATION_BODY_RE =
  /(?:verifycenter|captcha|bdturing|滑块验证|拖动滑块|滑动拼图|安全验证|人机验证|验证码中间页|请完成.*验证)/i;
const LOGIN_GATE_BODY_RE = /(?:扫码登录以继续|请先登录以继续观看|登录后继续观看|验证码登录)/i;
const ANONYMOUS_LOGIN_PROMPT_RE = /(?:需先登录|登录后即可|登录才能开始聊天)/;
const OFFLINE_TEXT_RE = /(?:直播已结束|未开播|主播暂时不在|暂时离开|直播间已关闭|已下播)/;

const MIN_BINARY_FRAME_B64_LENGTH = 28;
const MAX_TRACKED_WS = 200;
const DEFAULT_INSPECT_INITIAL_DELAY_MS = 3_500;
const DEFAULT_ANONYMOUS_LOGIN_GRACE_MS = 6_000;
const DEFAULT_INSPECT_INTERVAL_MS = 10_000;
const DEFAULT_SILENCE_TIMEOUT_MS = 50_000;
const DEFAULT_TRANSIENT_RECONNECT_DELAYS_MS = [8_000, 20_000, 45_000];
const DEFAULT_OFFLINE_RECONNECT_DELAYS_MS = [30_000, 60_000, 90_000];
const DEFAULT_CDP_COMMAND_TIMEOUT_MS = 10_000;
const CHROME_LAUNCH_TIMEOUT_MS = 15_000;
const CHROME_TARGET_POLL_TIMEOUT_MS = 6_000;
const CHROME_SIGKILL_GRACE_MS = 2_000;

export interface ValidateDouyinRoomIdSuccess {
  ok: true;
  roomId: string;
  url: string;
}

export interface ValidateDouyinRoomIdFailure {
  ok: false;
  error: string;
}

export type ValidateDouyinRoomIdResult =
  | ValidateDouyinRoomIdSuccess
  | ValidateDouyinRoomIdFailure;

/**
 * Strictly validates a Douyin roomId (`web_rid`) against `/^[A-Za-z0-9_.-]{3,32}$/`
 * with zero path-traversal or URL-injection tolerance, and builds the exact
 * `https://live.douyin.com/<roomId>` target URL.
 */
export function validateDouyinRoomId(rawRoomId: unknown): ValidateDouyinRoomIdResult {
  if (typeof rawRoomId !== 'string' || rawRoomId.length === 0) {
    return { ok: false, error: '请输入有效的抖音房间号（3-32位字母/数字/._-）' };
  }
  if (!DOUYIN_ROOM_ID_RE.test(rawRoomId)) {
    return {
      ok: false,
      error: '抖音房间号格式不合法（仅允许 3-32 位字母、数字及 _ . -，禁止空格或 URL）',
    };
  }
  if (rawRoomId.includes('..') || rawRoomId.startsWith('.') || rawRoomId.endsWith('.')) {
    return { ok: false, error: '抖音房间号包含非法路径片段' };
  }

  const targetUrl = `https://live.douyin.com/${rawRoomId}`;
  try {
    const parsed = new URL(targetUrl);
    if (
      parsed.origin !== 'https://live.douyin.com' ||
      parsed.pathname !== `/${rawRoomId}` ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return { ok: false, error: '抖音房间号未能构造合法直播间地址' };
    }
  } catch {
    return { ok: false, error: '抖音房间号未能构造合法直播间地址' };
  }

  return { ok: true, roomId: rawRoomId, url: targetUrl };
}

function defaultCheckExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    if (platform !== 'win32') {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export interface DiscoverChromeOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  checkFile?: (candidatePath: string) => boolean;
}

/**
 * Auto-discovers an installed Chrome / Chromium / Edge / Brave binary across macOS, Linux, and Windows.
 * Checks `process.env.CHROME_PATH` first before probing standard OS install paths.
 */
export function discoverChromeBinary(options: DiscoverChromeOptions = {}): string | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const checkFile =
    options.checkFile ?? ((candidate: string) => defaultCheckExecutableFile(candidate, platform));

  const envPath = typeof env.CHROME_PATH === 'string' ? env.CHROME_PATH.trim() : '';
  if (envPath && checkFile(envPath)) {
    return envPath;
  }

  const candidates: string[] = [];
  if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
    );
  } else if (platform === 'win32') {
    const pf = env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA || '';
    candidates.push(
      path.win32.join(pf, 'Google\\Chrome\\Application\\chrome.exe'),
      path.win32.join(pf86, 'Google\\Chrome\\Application\\chrome.exe'),
      ...(localAppData
        ? [path.win32.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe')]
        : []),
      path.win32.join(pf, 'Chromium\\Application\\chrome.exe'),
      path.win32.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.win32.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.win32.join(pf, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/usr/bin/microsoft-edge',
      '/usr/bin/brave-browser'
    );
  }

  for (const candidate of candidates) {
    if (candidate && checkFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

export interface CdpCollectorPersistedConfig {
  roomId: string;
  autoStart: boolean;
  updatedAt?: number;
}

export function getCdpCollectorConfigPath(dataDir: string): string {
  return path.join(dataDir, CDP_COLLECTOR_CONFIG_FILENAME);
}

/**
 * Loads `<dataDir>/cdp-collector-config.json`, gracefully returning `{ roomId: '', autoStart: false }`
 * if the file does not exist, cannot be parsed, or contains an invalid roomId.
 */
export function loadCdpCollectorConfig(dataDir: string): CdpCollectorPersistedConfig {
  const filePath = getCdpCollectorConfigPath(dataDir);
  try {
    if (!fs.existsSync(filePath)) {
      return { roomId: '', autoStart: false };
    }
    const rawText = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(rawText) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { roomId: '', autoStart: false };
    }
    const rawRoomId = typeof parsed.roomId === 'string' ? parsed.roomId.trim() : '';
    const autoStart = parsed.autoStart === true;
    const updatedAt =
      typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
        ? parsed.updatedAt
        : undefined;

    if (!rawRoomId) {
      return { roomId: '', autoStart: false, ...(updatedAt !== undefined ? { updatedAt } : {}) };
    }
    const valid = validateDouyinRoomId(rawRoomId);
    if (!valid.ok) {
      return { roomId: '', autoStart: false };
    }
    return {
      roomId: valid.roomId,
      autoStart,
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    };
  } catch {
    return { roomId: '', autoStart: false };
  }
}

/**
 * Persists `{ roomId, autoStart }` to `<dataDir>/cdp-collector-config.json`.
 */
export function saveCdpCollectorConfig(
  dataDir: string,
  config: { roomId: string; autoStart: boolean }
): CdpCollectorPersistedConfig {
  const trimmedRoom = typeof config.roomId === 'string' ? config.roomId.trim() : '';
  let safeRoomId = '';
  if (trimmedRoom.length > 0) {
    const check = validateDouyinRoomId(trimmedRoom);
    if (!check.ok) {
      throw new Error(check.error);
    }
    safeRoomId = check.roomId;
  }

  const normalized: CdpCollectorPersistedConfig = {
    roomId: safeRoomId,
    autoStart: safeRoomId.length > 0 ? Boolean(config.autoStart) : false,
    updatedAt: Date.now(),
  };

  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = getCdpCollectorConfigPath(dataDir);
  const serialized = `${JSON.stringify(normalized, null, 2)}\n`;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;

  try {
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    fs.writeFileSync(filePath, serialized, 'utf8');
  }

  return normalized;
}

export interface PageInspectionResult {
  href?: string;
  title?: string;
  bodyText?: string;
  hasVerifyOverlay?: boolean;
  hasLoginModal?: boolean;
  hasOfflineMarker?: boolean;
}

export type PageInspectionVerdict = 'VERIFICATION' | 'FIRST_LOGIN' | 'OFFLINE' | 'OK';

export interface ClassifyPageInspectionOptions {
  headless?: boolean;
  wsRawFrames?: number;
  elapsedSinceLoadMs?: number;
  anonymousLoginGraceMs?: number;
}

/**
 * Pure read-only classifier inspecting page URL, title, and visible DOM markers
 * to detect Douyin verification/CAPTCHA challenges, first-run anonymous login gates,
 * or offline rooms. NEVER triggers clicks, solves, or bypasses.
 */
export function classifyPageInspection(
  info: PageInspectionResult | null | undefined,
  hasLiveFrames: boolean,
  options: ClassifyPageInspectionOptions = {}
): PageInspectionVerdict {
  if (!info || typeof info !== 'object') return 'OK';
  const href = typeof info.href === 'string' ? info.href : '';
  const title = typeof info.title === 'string' ? info.title : '';
  const bodyText = typeof info.bodyText === 'string' ? info.bodyText : '';

  if (
    info.hasVerifyOverlay === true ||
    VERIFICATION_URL_RE.test(href) ||
    VERIFICATION_TITLE_RE.test(title) ||
    VERIFICATION_BODY_RE.test(bodyText)
  ) {
    return 'VERIFICATION';
  }

  const headless = options.headless !== false;
  const wsRawFrames = options.wsRawFrames ?? (hasLiveFrames ? 1 : 0);

  if (
    headless &&
    wsRawFrames === 0 &&
    !hasLiveFrames &&
    ANONYMOUS_LOGIN_PROMPT_RE.test(bodyText)
  ) {
    const graceMs = options.anonymousLoginGraceMs ?? DEFAULT_ANONYMOUS_LOGIN_GRACE_MS;
    const elapsedMs = options.elapsedSinceLoadMs ?? graceMs;
    if (elapsedMs >= graceMs) {
      return 'FIRST_LOGIN';
    }
  }

  if (
    headless &&
    !hasLiveFrames &&
    (info.hasLoginModal === true || LOGIN_GATE_BODY_RE.test(bodyText))
  ) {
    return 'VERIFICATION';
  }

  if (
    !hasLiveFrames &&
    (info.hasOfflineMarker === true ||
      OFFLINE_TEXT_RE.test(title) ||
      OFFLINE_TEXT_RE.test(bodyText))
  ) {
    return 'OFFLINE';
  }

  return 'OK';
}

export function isDouyinWebcastWsUrl(url: string): boolean {
  if (typeof url !== 'string' || url.length === 0) return false;
  if (LOOPBACK_WS_URL_RE.test(url)) return false;
  return DOUYIN_WS_URL_RE.test(url);
}

export interface CdpConnectionHandle {
  wsUrl: string;
  cleanup?: () => Promise<void> | void;
}

export type CdpConnectorFactory = (params: {
  roomId: string;
  headless: boolean;
  dataDir: string;
  chromePath?: string;
  signal: AbortSignal;
}) => Promise<CdpConnectionHandle>;

interface DevToolsTargetEntry {
  id?: string;
  type?: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

function isLoopbackWsUrl(wsUrl: string): boolean {
  try {
    const parsed = new URL(wsUrl);
    if (parsed.protocol !== 'ws:') return false;
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function httpRequestJson<T>(
  url: string,
  method: 'GET' | 'PUT' = 'GET',
  timeoutMs = 2_500
): Promise<T> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error(`Invalid DevTools URL: ${url}`));
      return;
    }

    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if ((res.statusCode ?? 500) >= 400) {
            reject(new Error(`DevTools HTTP ${res.statusCode}: ${text.slice(0, 120)}`));
            return;
          }
          try {
            resolve(JSON.parse(text) as T);
          } catch (err) {
            reject(err instanceof Error ? err : new Error('Invalid JSON from DevTools'));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('DevTools HTTP request timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function terminateChromeProcess(
  child: ChildProcess,
  exitHook?: () => void
): Promise<void> {
  if (exitHook) {
    process.off('exit', exitHook);
  }
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearTimeout(hardTimer);
      child.off('exit', finish);
      child.off('close', finish);
      resolve();
    };

    child.once('exit', finish);
    child.once('close', finish);

    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process may have already exited
        }
      }
    }, CHROME_SIGKILL_GRACE_MS);
    killTimer.unref?.();

    const hardTimer = setTimeout(finish, CHROME_SIGKILL_GRACE_MS + 1_500);
    hardTimer.unref?.();

    try {
      child.kill('SIGTERM');
    } catch {
      finish();
    }
  });
}

export interface BuildChromeLaunchArgsParams {
  profileDir: string;
  headless: boolean;
  platform?: NodeJS.Platform;
}

/**
 * Builds Chrome launch arguments for the isolated CDP profile.
 *
 * On macOS (`darwin`), Chromium's `--headless=new` switches from the real macOS
 * Keychain (`Chrome Safe Storage`) to a mock keychain (`peanuts`), making Douyin
 * `sessionid`/`uid_tt` cookies saved during visible QR login undecryptable.
 * Running normal macOS Chrome off-screen (`--window-position=-2400,-2400`) keeps
 * the exact same Keychain & User-Agent while remaining muted and zero-video.
 */
export function buildChromeLaunchArgs(params: BuildChromeLaunchArgsParams): string[] {
  const platform = params.platform ?? process.platform;
  const args: string[] = [
    `--user-data-dir=${params.profileDir}`,
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,ThrottleDisplayNoneAndVisibilityHiddenCrossOriginIframes',
    '--disable-ipc-flooding-protection',
    '--disable-hang-monitor',
    '--disable-gpu-sandbox',
    '--disable-extensions',
    '--disable-session-crashed-bubble',
    '--hide-crash-restore-bubble',
    `--disk-cache-size=${CDP_CHROME_DISK_CACHE_BYTES}`,
    `--media-cache-size=${CDP_CHROME_MEDIA_CACHE_BYTES}`,
    `--js-flags=--max-old-space-size=${CDP_CHROME_MAX_OLD_SPACE_MB}`,
  ];

  if (params.headless) {
    if (platform === 'darwin') {
      args.push('--window-size=480,360', '--window-position=-2400,-2400');
    } else {
      args.push('--headless=new');
    }
  } else {
    args.push('--window-size=1100,780');
  }
  args.push('about:blank');

  return args;
}

/**
 * Default production CDP connector:
 * Discovers local Chrome, spawns an isolated profile under `<dataDir>/cdp-chrome-profile`,
 * parses `DevTools listening on ws://127.0.0.1:<port>/...` from stderr, and discovers the
 * Page target `webSocketDebuggerUrl` via `http://127.0.0.1:<port>/json/list`.
 */
export async function launchChromeAndDiscoverPageTarget(params: {
  roomId: string;
  headless: boolean;
  dataDir: string;
  chromePath?: string;
  signal: AbortSignal;
}): Promise<CdpConnectionHandle> {
  const chromeBinary = params.chromePath?.trim() || discoverChromeBinary();
  if (!chromeBinary) {
    throw new Error(
      '未检测到本机 Chrome/Chromium 浏览器，请先安装 Google Chrome 或设置 CHROME_PATH 环境变量'
    );
  }

  const profileDir = path.join(params.dataDir, CDP_CHROME_PROFILE_DIRNAME);
  fs.mkdirSync(profileDir, { recursive: true });

  const args = buildChromeLaunchArgs({
    profileDir,
    headless: params.headless,
  });

  const child = spawn(chromeBinary, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: params.headless,
  });

  const onNodeExit = () => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  };
  process.on('exit', onNodeExit);

  let cleanedUp = false;
  const cleanup = async (): Promise<void> => {
    if (cleanedUp) return;
    cleanedUp = true;
    await terminateChromeProcess(child, onNodeExit);
  };

  try {
    const devToolsBrowserWsUrl = await new Promise<string>((resolve, reject) => {
      if (params.signal.aborted) {
        reject(new Error('Chrome launch aborted'));
        return;
      }

      let stderrTail = '';
      let done = false;

      const finish = (err: Error | null, wsUrl?: string) => {
        if (done) return;
        done = true;
        clearTimeout(timeoutTimer);
        params.signal.removeEventListener('abort', onAbort);
        child.off('error', onError);
        child.off('exit', onEarlyExit);
        if (err) {
          reject(err);
        } else {
          resolve(wsUrl!);
        }
      };

      const onAbort = () => finish(new Error('Chrome launch aborted'));
      const onError = (err: Error) =>
        finish(new Error(`启动 Chrome 进程失败: ${err.message}`));
      const onEarlyExit = (code: number | null, sig: NodeJS.Signals | null) =>
        finish(
          new Error(
            `Chrome 在就绪前意外退出 (code=${String(code)}, signal=${String(sig)})${stderrTail ? `: ${stderrTail.slice(-240).trim()}` : ''}`
          )
        );

      const timeoutTimer = setTimeout(() => {
        finish(new Error('等待 Chrome DevTools 端口超时（15s）'));
      }, CHROME_LAUNCH_TIMEOUT_MS);
      timeoutTimer.unref?.();

      params.signal.addEventListener('abort', onAbort, { once: true });
      child.once('error', onError);
      child.once('exit', onEarlyExit);

      // Continuously drain stderr so the OS pipe buffer never fills up and stalls Chrome
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderrTail = (stderrTail + text).slice(-4096);
        if (!done) {
          const match = stderrTail.match(DEVTOOLS_LISTENING_RE);
          if (match && match[1]) {
            finish(null, match[1].trim());
          }
        }
      });
    });

    if (!isLoopbackWsUrl(devToolsBrowserWsUrl)) {
      throw new Error(`Refusing non-loopback DevTools endpoint: ${devToolsBrowserWsUrl}`);
    }

    const parsedDevTools = new URL(devToolsBrowserWsUrl);
    const httpBase = `http://${parsedDevTools.hostname}:${parsedDevTools.port}`;
    const pollDeadline = Date.now() + CHROME_TARGET_POLL_TIMEOUT_MS;

    let pageWsUrl: string | null = null;
    let triedCreatePage = false;

    while (Date.now() < pollDeadline) {
      if (params.signal.aborted) {
        throw new Error('Chrome launch aborted');
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error('Chrome exited before Page target became available');
      }

      try {
        const targets = await httpRequestJson<DevToolsTargetEntry[]>(`${httpBase}/json/list`);
        if (Array.isArray(targets)) {
          const pages = targets.filter(
            (t) =>
              t &&
              t.type === 'page' &&
              typeof t.webSocketDebuggerUrl === 'string' &&
              isLoopbackWsUrl(t.webSocketDebuggerUrl)
          );
          const preferred =
            pages.find((t) => t.url === 'about:blank') ??
            pages.find((t) => !t.url?.startsWith('chrome-extension://')) ??
            pages[0];
          if (preferred?.webSocketDebuggerUrl) {
            pageWsUrl = preferred.webSocketDebuggerUrl;
            break;
          }
        }

        if (!triedCreatePage && Date.now() > pollDeadline - CHROME_TARGET_POLL_TIMEOUT_MS + 1_000) {
          triedCreatePage = true;
          try {
            const created = await httpRequestJson<DevToolsTargetEntry>(
              `${httpBase}/json/new?about:blank`,
              'PUT'
            );
            if (created?.webSocketDebuggerUrl && isLoopbackWsUrl(created.webSocketDebuggerUrl)) {
              pageWsUrl = created.webSocketDebuggerUrl;
              break;
            }
          } catch {
            // Fall through to continued polling
          }
        }
      } catch {
        // DevTools HTTP endpoint may take a moment after stderr banner
      }

      await sleepAbortable(120, params.signal);
    }

    if (!pageWsUrl) {
      throw new Error('未能从 Chrome DevTools 获取 Page 目标 WebSocket 地址');
    }

    return { wsUrl: pageWsUrl, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export interface ZeroVideoCdpStatus {
  state: BridgeConnectionState;
  roomId: string;
  cdpMode: 'headless' | 'visible';
  blockedMediaCount: number;
  wsRawFrames: number;
  wsTapEvents: number;
  verifiedLiveFrame: boolean;
  needsVerification: boolean;
  lastWsFrameAt?: number;
  lastProcMs?: number;
  lastDouyinWireLagMs?: number;
  lastError?: string;
}

export interface ZeroVideoCdpCollectorCallbacks {
  onEvents: (events: LiveEvent[], procMs: number) => void;
  onStatus: (status: ZeroVideoCdpStatus) => void;
}

export interface ZeroVideoCdpCollectorOptions {
  roomId: string;
  headless?: boolean;
  dataDir: string;
  chromePath?: string;
  giftTracker?: GiftComboTracker;
  callbacks: ZeroVideoCdpCollectorCallbacks;
  connectorFactory?: CdpConnectorFactory;
  inspectInitialDelayMs?: number;
  anonymousLoginGraceMs?: number;
  inspectIntervalMs?: number;
  silenceTimeoutMs?: number;
  idleRecycleMs?: number;
  transientReconnectDelaysMs?: number[];
  offlineReconnectDelaysMs?: number[];
  cdpCommandTimeoutMs?: number;
}

interface PendingCdpCommand {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const READONLY_PAGE_INSPECTION_EXPRESSION = `(() => {
  const isVisible = (el) => {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const st = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 10 && r.height > 10;
  };
  const verifySelectors = [
    'iframe[src*="verify"]',
    'iframe[src*="captcha"]',
    'iframe[src*="bdturing"]',
    '#captcha_container',
    '.captcha_verify_container',
    '[class*="captcha-verify"]',
    '[class*="secsdk-captcha"]',
    '[id*="bdturing"]'
  ];
  let hasVerifyOverlay = false;
  for (const sel of verifySelectors) {
    const nodes = document.querySelectorAll(sel);
    for (let i = 0; i < nodes.length; i++) {
      if (isVisible(nodes[i])) {
        hasVerifyOverlay = true;
        break;
      }
    }
    if (hasVerifyOverlay) break;
  }
  const loginSelectors = [
    '[id*="login-full-panel"]',
    '[class*="web-login-modal"]',
    '[class*="login-modal-content"]'
  ];
  let hasLoginModal = false;
  for (const sel of loginSelectors) {
    const nodes = document.querySelectorAll(sel);
    for (let i = 0; i < nodes.length; i++) {
      const r = nodes[i].getBoundingClientRect ? nodes[i].getBoundingClientRect() : null;
      if (isVisible(nodes[i]) && r && r.width > 220 && r.height > 220) {
        hasLoginModal = true;
        break;
      }
    }
    if (hasLoginModal) break;
  }
  const title = typeof document.title === 'string' ? document.title.slice(0, 300) : '';
  const bodyText = document.body && typeof document.body.innerText === 'string'
    ? document.body.innerText.slice(0, 4000)
    : '';
  return {
    href: typeof location !== 'undefined' ? String(location.href || '') : '',
    title,
    bodyText,
    hasVerifyOverlay,
    hasLoginModal
  };
})()`;

function rawDataToUtf8(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

/**
 * Built-in Zero-Video, Zero-Bandwidth Chrome CDP Douyin Collector (`cdp-direct`).
 *
 * - Blocks all FLV/HLS/TS/M4S/MP4 media URLs BEFORE `Page.navigate` (0 Mbps video overhead).
 * - Captures raw binary Douyin Webcast `PushFrame` frames directly via `Network.webSocketFrameReceived`
 *   and decodes them immediately with `decodeDouyinPushFrameBase64`.
 * - Strictly anti-CAPTCHA compliant: read-only page inspection detects verification/login challenges,
 *   halts all reconnects immediately, and guides the host to complete verification manually in visible mode.
 */
export class ZeroVideoCdpCollector {
  readonly roomId: string;
  readonly targetUrl: string;
  readonly headless: boolean;
  readonly dataDir: string;

  private readonly chromePath?: string;
  private readonly giftTracker: GiftComboTracker;
  private readonly callbacks: ZeroVideoCdpCollectorCallbacks;
  private readonly connectorFactory: CdpConnectorFactory;
  private readonly inspectInitialDelayMs: number;
  private readonly anonymousLoginGraceMs: number;
  private readonly inspectIntervalMs: number;
  private readonly silenceTimeoutMs: number;
  private readonly idleRecycleMs: number;
  private readonly transientReconnectDelaysMs: readonly number[];
  private readonly offlineReconnectDelaysMs: readonly number[];
  private readonly cdpCommandTimeoutMs: number;

  private state: BridgeConnectionState = 'DISCONNECTED';
  private blockedMediaCount = 0;
  private wsRawFrames = 0;
  private wsTapEvents = 0;
  private verifiedLiveFrame = false;
  private needsVerification = false;
  private lastWsFrameAt: number | undefined;
  private lastLiveMessageAt: number | undefined;
  private lastLiveEventAt: number | undefined;
  private lastProcMs: number | undefined;
  private lastDouyinWireLagMs: number | undefined;
  private lastError: string | undefined;

  private startedAt = 0;
  private pageLoadedAt = 0;
  private running = false;
  private stopping = false;
  private stopPromise: Promise<void> | null = null;
  private reconnectAttempt = 0;
  private offlineAttempt = 0;
  private inspectInFlight = false;

  private nextCmdId = 1;
  private readonly pendingCommands = new Map<number, PendingCdpCommand>();
  private readonly trackedWebSockets = new Map<string, { url: string; createdAt: number }>();

  private cdpWs: WebSocket | null = null;
  private cleanupHandle: (() => Promise<void> | void) | null = null;
  private abortController: AbortController | null = null;

  private inspectInitialTimer: NodeJS.Timeout | undefined;
  private anonymousLoginCheckTimer: NodeJS.Timeout | undefined;
  private healthCheckTimer: NodeJS.Timeout | undefined;
  private reconnectTimer: NodeJS.Timeout | undefined;

  constructor(options: ZeroVideoCdpCollectorOptions) {
    const validated = validateDouyinRoomId(options.roomId);
    if (!validated.ok) {
      throw new Error(validated.error);
    }

    this.roomId = validated.roomId;
    this.targetUrl = validated.url;
    this.headless = options.headless !== false;
    this.dataDir = options.dataDir;
    this.chromePath = options.chromePath;
    this.giftTracker = options.giftTracker ?? new GiftComboTracker();
    this.callbacks = options.callbacks;
    this.connectorFactory = options.connectorFactory ?? launchChromeAndDiscoverPageTarget;

    this.inspectInitialDelayMs = options.inspectInitialDelayMs ?? DEFAULT_INSPECT_INITIAL_DELAY_MS;
    this.anonymousLoginGraceMs =
      options.anonymousLoginGraceMs ?? DEFAULT_ANONYMOUS_LOGIN_GRACE_MS;
    this.inspectIntervalMs = options.inspectIntervalMs ?? DEFAULT_INSPECT_INTERVAL_MS;
    this.silenceTimeoutMs = options.silenceTimeoutMs ?? DEFAULT_SILENCE_TIMEOUT_MS;
    this.idleRecycleMs = options.idleRecycleMs ?? DEFAULT_IDLE_RECYCLE_MS;
    this.transientReconnectDelaysMs =
      options.transientReconnectDelaysMs && options.transientReconnectDelaysMs.length > 0
        ? options.transientReconnectDelaysMs
        : DEFAULT_TRANSIENT_RECONNECT_DELAYS_MS;
    this.offlineReconnectDelaysMs =
      options.offlineReconnectDelaysMs && options.offlineReconnectDelaysMs.length > 0
        ? options.offlineReconnectDelaysMs
        : DEFAULT_OFFLINE_RECONNECT_DELAYS_MS;
    this.cdpCommandTimeoutMs = options.cdpCommandTimeoutMs ?? DEFAULT_CDP_COMMAND_TIMEOUT_MS;
  }

  public getStatus(): ZeroVideoCdpStatus {
    return {
      state: this.state,
      roomId: this.roomId,
      cdpMode: this.headless ? 'headless' : 'visible',
      blockedMediaCount: this.blockedMediaCount,
      wsRawFrames: this.wsRawFrames,
      wsTapEvents: this.wsTapEvents,
      verifiedLiveFrame: this.verifiedLiveFrame,
      needsVerification: this.needsVerification,
      lastWsFrameAt: this.lastWsFrameAt,
      lastProcMs: this.lastProcMs,
      lastDouyinWireLagMs: this.lastDouyinWireLagMs,
      lastError: this.lastError,
    };
  }

  private getBlockedUrls(): string[] {
    return [
      ...ZERO_VIDEO_BLOCKED_URLS,
      ...(this.headless ? SILENT_MODE_EXTRA_BLOCKED_URLS : []),
    ];
  }

  public async start(): Promise<void> {
    if (this.stopping) {
      throw new Error('Collector has already been stopped');
    }
    if (this.running) return;

    this.running = true;
    this.startedAt = Date.now();
    this.lastLiveMessageAt = undefined;
    this.lastLiveEventAt = undefined;
    this.state = 'CONNECTING';
    this.verifiedLiveFrame = false;
    this.needsVerification = false;
    this.lastError = undefined;
    this.emitStatus();

    try {
      await this.connectAndNavigate();
      this.startHealthTimers();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '启动内置无视频采集器失败';
      await this.cleanupConnection();
      this.running = false;
      if (!this.stopping) {
        this.state = 'ERROR';
        this.lastError = msg;
        this.emitStatus();
      }
      throw err;
    }
  }

  public async stop(): Promise<void> {
    if (this.stopPromise) {
      return this.stopPromise;
    }

    this.stopping = true;
    this.running = false;
    this.clearAllTimers();

    this.stopPromise = (async () => {
      this.abortController?.abort();
      await this.cleanupConnection();
      this.state = 'DISCONNECTED';
      this.verifiedLiveFrame = false;
      this.lastLiveMessageAt = undefined;
      this.lastLiveEventAt = undefined;
      this.emitStatus();
    })();

    return this.stopPromise;
  }

  private emitStatus(): void {
    try {
      this.callbacks.onStatus(this.getStatus());
    } catch {
      // Never let status listener crash collector loop
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private clearAllTimers(): void {
    if (this.inspectInitialTimer) {
      clearTimeout(this.inspectInitialTimer);
      this.inspectInitialTimer = undefined;
    }
    if (this.anonymousLoginCheckTimer) {
      clearTimeout(this.anonymousLoginCheckTimer);
      this.anonymousLoginCheckTimer = undefined;
    }
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = undefined;
    }
    this.clearReconnectTimer();
  }

  private rejectAllPendingCommands(reason: string): void {
    for (const [id, pending] of this.pendingCommands) {
      clearTimeout(pending.timer);
      pending.reject(new Error(`${pending.method} cancelled: ${reason}`));
      this.pendingCommands.delete(id);
    }
  }

  private async cleanupConnection(): Promise<void> {
    this.rejectAllPendingCommands('connection closed');
    this.trackedWebSockets.clear();

    const ws = this.cdpWs;
    this.cdpWs = null;
    if (ws) {
      ws.removeAllListeners();
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(1000, 'Collector stopped');
        } else if (ws.readyState === WebSocket.CONNECTING) {
          ws.terminate();
        }
      } catch {
        // ignore
      }
    }

    const cleanup = this.cleanupHandle;
    this.cleanupHandle = null;
    if (cleanup) {
      try {
        await cleanup();
      } catch {
        // ignore cleanup error
      }
    }
  }

  private async connectAndNavigate(): Promise<void> {
    this.abortController?.abort();
    const abortController = new AbortController();
    this.abortController = abortController;

    const handle = await this.connectorFactory({
      roomId: this.roomId,
      headless: this.headless,
      dataDir: this.dataDir,
      chromePath: this.chromePath,
      signal: abortController.signal,
    });

    if (this.stopping || abortController.signal.aborted) {
      await handle.cleanup?.();
      throw new Error('Collector stopped during launch');
    }

    if (!isLoopbackWsUrl(handle.wsUrl)) {
      await handle.cleanup?.();
      throw new Error(`Refusing non-loopback CDP WebSocket URL: ${handle.wsUrl}`);
    }

    this.cleanupHandle = handle.cleanup ?? null;

    const ws = new WebSocket(handle.wsUrl);
    this.cdpWs = ws;

    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        ws.terminate();
        reject(new Error('CDP WebSocket connect aborted'));
      };
      const timer = setTimeout(() => {
        abortController.signal.removeEventListener('abort', onAbort);
        ws.terminate();
        reject(new Error('CDP WebSocket connection timed out'));
      }, this.cdpCommandTimeoutMs);
      timer.unref?.();

      const onOpen = () => {
        clearTimeout(timer);
        abortController.signal.removeEventListener('abort', onAbort);
        ws.off('error', onError);
        resolve();
      };
      const onError = (err: Error) => {
        clearTimeout(timer);
        abortController.signal.removeEventListener('abort', onAbort);
        ws.off('open', onOpen);
        reject(err);
      };

      abortController.signal.addEventListener('abort', onAbort, { once: true });
      ws.once('open', onOpen);
      ws.once('error', onError);
    });

    if (this.stopping || abortController.signal.aborted) {
      await this.cleanupConnection();
      throw new Error('Collector stopped after CDP connect');
    }

    ws.on('message', (raw: RawData) => this.handleCdpRawMessage(raw));
    ws.on('close', () => {
      if (this.cdpWs === ws) {
        void this.handleCdpSocketClosed();
      }
    });
    ws.on('error', () => {
      // Close event handles teardown/reconnect cleanly
    });

    // Strict ordered CDP initialization BEFORE Page.navigate -> 0 Mbps video bandwidth!
    // Cap DevTools response body buffers so overnight runs never hoard dead HTTP responses in Chrome RAM.
    await this.sendCdpCommand('Network.enable', {
      maxTotalBufferSize: CDP_NETWORK_MAX_TOTAL_BUFFER_BYTES,
      maxResourceBufferSize: CDP_NETWORK_MAX_RESOURCE_BUFFER_BYTES,
    });
    await this.sendCdpCommand('Page.enable', {});
    // Keep silent off-screen macOS window in normal state (no minimize / App Nap coalescing)
    // and keep renderer lifecycle active for 0ms WebSocket CDP event delivery.
    try {
      await this.sendCdpCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    } catch {
      // Best-effort; safely ignore on mock or unsupported CDP servers
    }
    try {
      await this.sendCdpCommand('Page.setWebLifecycleState', { state: 'active' });
    } catch {
      // Best-effort; safely ignore on mock or unsupported CDP servers
    }
    await this.sendCdpCommand('Network.setBlockedURLs', {
      urls: this.getBlockedUrls(),
    });
    await this.sendCdpCommand('Page.navigate', { url: this.targetUrl });
  }

  private sendCdpCommand<T = unknown>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const ws = this.cdpWs;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP WebSocket not open for ${method}`));
    }

    const id = this.nextCmdId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, this.cdpCommandTimeoutMs);
      timer.unref?.();

      this.pendingCommands.set(id, {
        method,
        resolve: resolve as (val: unknown) => void,
        reject,
        timer,
      });

      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pendingCommands.delete(id);
        reject(err instanceof Error ? err : new Error(`Failed sending CDP command ${method}`));
      }
    });
  }

  private handleCdpRawMessage(raw: RawData): void {
    if (this.stopping) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawDataToUtf8(raw)) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;

    // 1. Response to a CDP command
    if (typeof parsed.id === 'number') {
      const pending = this.pendingCommands.get(parsed.id);
      if (!pending) return;
      this.pendingCommands.delete(parsed.id);
      clearTimeout(pending.timer);
      const errObj = parsed.error as { message?: string } | undefined;
      if (errObj && typeof errObj === 'object') {
        pending.reject(new Error(errObj.message || `CDP error in ${pending.method}`));
      } else {
        pending.resolve(parsed.result);
      }
      return;
    }

    // 2. CDP Protocol Event
    if (typeof parsed.method === 'string') {
      const eventParams =
        parsed.params && typeof parsed.params === 'object'
          ? (parsed.params as Record<string, unknown>)
          : {};
      this.handleCdpEvent(parsed.method, eventParams);
    }
  }

  private handleCdpEvent(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'Network.webSocketCreated': {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const url = typeof params.url === 'string' ? params.url : '';
        if (requestId && isDouyinWebcastWsUrl(url)) {
          if (this.trackedWebSockets.size >= MAX_TRACKED_WS) {
            const oldestKey = this.trackedWebSockets.keys().next().value;
            if (oldestKey !== undefined) {
              this.trackedWebSockets.delete(oldestKey);
            }
          }
          this.trackedWebSockets.set(requestId, { url, createdAt: Date.now() });
        }
        break;
      }

      case 'Network.webSocketClosed': {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        if (requestId && this.trackedWebSockets.delete(requestId)) {
          if (
            this.trackedWebSockets.size === 0 &&
            !this.stopping &&
            !this.needsVerification
          ) {
            void this.handleStreamDropOrSilence('ws_closed');
          }
        }
        break;
      }

      case 'Network.loadingFailed': {
        const blockedReason =
          typeof params.blockedReason === 'string' ? params.blockedReason.toLowerCase() : '';
        if (blockedReason === 'inspector') {
          this.blockedMediaCount += 1;
          this.emitStatus();
        }
        break;
      }

      case 'Network.webSocketFrameReceived': {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        if (!requestId || !this.trackedWebSockets.has(requestId)) return;

        const response = params.response as
          | { opcode?: number; payloadData?: unknown }
          | undefined;
        if (!response || response.opcode !== 2) return;
        if (
          typeof response.payloadData !== 'string' ||
          response.payloadData.length < MIN_BINARY_FRAME_B64_LENGTH
        ) {
          return;
        }

        const startPerf = performance.now();
        const now = Date.now();
        this.wsRawFrames += 1;
        this.lastWsFrameAt = now;

        const decodeStats: DouyinPushFrameDecodeStats = {};
        const decodedRaw = decodeDouyinPushFrameBase64(
          response.payloadData,
          now,
          this.giftTracker,
          this.roomId,
          decodeStats
        );
        const decoded: LiveEvent[] = decodedRaw.map((ev) => ({
          ...ev,
          source: 'cdp-direct',
        }));

        const procMs = Math.round((performance.now() - startPerf) * 100) / 100;
        this.lastProcMs = procMs;
        if (decodeStats.wireLagMs !== undefined) {
          this.lastDouyinWireLagMs = decodeStats.wireLagMs;
        }

        const isControlOnlyFrame =
          decodeStats.payloadType === 'hb' ||
          decodeStats.payloadType === 'ack' ||
          decodeStats.payloadType === 'close';
        const hasSubstantivePayload =
          decoded.length > 0 || (decodeStats.outerMessageCount ?? 0) > 0;

        if (hasSubstantivePayload) {
          this.lastLiveMessageAt = now;
        }
        const hasInteractiveEvent = decoded.some(
          (ev) => !(ev.type === 'ENTER' && ev.isPresenceSync)
        );
        if (hasInteractiveEvent) {
          this.lastLiveEventAt = now;
        }

        // Offline Douyin pages still emit bare 10s `hb` heartbeats over an idle WS.
        // Only promote to CONNECTED/verifiedLiveFrame once a non-control frame (or prior live message) arrives.
        if (!isControlOnlyFrame || this.lastLiveMessageAt !== undefined) {
          this.reconnectAttempt = 0;
          this.offlineAttempt = 0;
          this.clearReconnectTimer();
          if (this.anonymousLoginCheckTimer) {
            clearTimeout(this.anonymousLoginCheckTimer);
            this.anonymousLoginCheckTimer = undefined;
          }

          this.state = 'CONNECTED';
          this.verifiedLiveFrame = true;
          this.needsVerification = false;
          this.lastError = undefined;
        }

        if (decoded.length > 0) {
          this.wsTapEvents += decoded.length;
          try {
            this.callbacks.onEvents(decoded, procMs);
          } catch {
            // Isolate downstream errors from CDP capture loop
          }
        }

        this.emitStatus();
        break;
      }

      case 'Page.frameNavigated': {
        const frame = params.frame as { url?: unknown; parentId?: unknown } | undefined;
        const url = typeof frame?.url === 'string' ? frame.url : '';
        if (!url) return;
        const isSubframe = typeof frame?.parentId === 'string' && frame.parentId.length > 0;
        if (!isSubframe && VERIFICATION_URL_RE.test(url)) {
          this.enterVerificationRequired();
        } else if (isSubframe && SUBFRAME_VERIFICATION_URL_RE.test(url)) {
          this.enterVerificationRequired();
        }
        break;
      }

      case 'Page.navigatedWithinDocument': {
        const url = typeof params.url === 'string' ? params.url : '';
        if (url && VERIFICATION_URL_RE.test(url)) {
          this.enterVerificationRequired();
        }
        break;
      }

      case 'Page.loadEventFired':
      case 'Page.domContentEventFired': {
        if (this.pageLoadedAt === 0) {
          this.pageLoadedAt = Date.now();
        }
        if (!this.stopping && !this.needsVerification) {
          this.scheduleAnonymousLoginCheck();
          void this.runReadOnlyInspectionAndAct();
        }
        break;
      }

      default:
        break;
    }
  }

  private scheduleAnonymousLoginCheck(): void {
    if (!this.headless || this.wsRawFrames > 0 || this.stopping || this.needsVerification) {
      return;
    }
    if (this.anonymousLoginCheckTimer) {
      clearTimeout(this.anonymousLoginCheckTimer);
    }
    const anchor = this.pageLoadedAt > 0 ? this.pageLoadedAt : this.startedAt;
    const elapsed = anchor > 0 ? Date.now() - anchor : 0;
    const delayMs = Math.max(20, this.anonymousLoginGraceMs - elapsed + 50);
    this.anonymousLoginCheckTimer = setTimeout(() => {
      this.anonymousLoginCheckTimer = undefined;
      if (!this.stopping && !this.needsVerification && this.wsRawFrames === 0) {
        void this.runReadOnlyInspectionAndAct();
      }
    }, delayMs);
    this.anonymousLoginCheckTimer.unref?.();
  }

  private enterVerificationRequired(message: string = CDP_VERIFICATION_GUIDANCE): void {
    // STRICT ANTI-CAPTCHA COMPLIANCE: immediately stop all reconnect attempts and require user action!
    this.clearAllTimers();

    const alreadyFlagged =
      this.needsVerification &&
      this.state === 'ERROR' &&
      this.lastError === message;
    this.needsVerification = true;
    this.state = 'ERROR';
    this.verifiedLiveFrame = false;
    this.lastError = message;

    if (!alreadyFlagged) {
      this.emitStatus();
    }
  }

  private startHealthTimers(): void {
    if (this.inspectInitialTimer) {
      clearTimeout(this.inspectInitialTimer);
    }
    this.inspectInitialTimer = setTimeout(() => {
      this.inspectInitialTimer = undefined;
      if (!this.stopping && !this.needsVerification) {
        void this.runReadOnlyInspectionAndAct();
      }
    }, this.inspectInitialDelayMs);
    this.inspectInitialTimer.unref?.();

    this.scheduleAnonymousLoginCheck();

    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
    }
    this.healthCheckTimer = setInterval(() => {
      if (this.stopping || this.needsVerification) return;
      const now = Date.now();
      const silenceAnchor = this.lastWsFrameAt ?? this.startedAt;
      const idleEventAnchor = this.lastLiveEventAt ?? this.startedAt;
      if (silenceAnchor > 0 && now - silenceAnchor > this.silenceTimeoutMs) {
        void this.handleStreamDropOrSilence('silence');
      } else if (
        this.verifiedLiveFrame &&
        this.idleRecycleMs > 0 &&
        idleEventAnchor > 0 &&
        now - idleEventAnchor >= this.idleRecycleMs
      ) {
        void this.handleIdleMemoryRecycle();
      } else if (!this.verifiedLiveFrame) {
        void this.runReadOnlyInspectionAndAct();
      }
    }, this.inspectIntervalMs);
    this.healthCheckTimer.unref?.();
  }

  private async inspectPageReadOnly(isStreamActive: boolean): Promise<PageInspectionVerdict> {
    if (this.stopping || !this.cdpWs || this.cdpWs.readyState !== WebSocket.OPEN) {
      return 'OK';
    }
    if (this.inspectInFlight) return 'OK';
    this.inspectInFlight = true;

    try {
      const res = await this.sendCdpCommand<{
        result?: { value?: PageInspectionResult };
      }>('Runtime.evaluate', {
        expression: READONLY_PAGE_INSPECTION_EXPRESSION,
        returnByValue: true,
        awaitPromise: false,
      });

      const info = res?.result?.value;
      const loadAnchor = this.pageLoadedAt > 0 ? this.pageLoadedAt : this.startedAt;
      const elapsedSinceLoadMs = loadAnchor > 0 ? Math.max(0, Date.now() - loadAnchor) : 0;
      return classifyPageInspection(info, isStreamActive, {
        headless: this.headless,
        wsRawFrames: this.wsRawFrames,
        elapsedSinceLoadMs,
        anonymousLoginGraceMs: this.anonymousLoginGraceMs,
      });
    } catch {
      return 'OK';
    } finally {
      this.inspectInFlight = false;
    }
  }

  private async runReadOnlyInspectionAndAct(): Promise<void> {
    if (this.stopping || this.needsVerification) return;
    const isStreamActive = this.verifiedLiveFrame && this.trackedWebSockets.size > 0;
    const verdict = await this.inspectPageReadOnly(isStreamActive);
    if (this.stopping || this.needsVerification) return;

    if (verdict === 'VERIFICATION') {
      this.enterVerificationRequired(CDP_VERIFICATION_GUIDANCE);
      return;
    }

    if (verdict === 'FIRST_LOGIN') {
      this.enterVerificationRequired(CDP_FIRST_LOGIN_GUIDANCE);
      return;
    }

    if (verdict === 'OFFLINE' && !isStreamActive) {
      this.state = 'CONNECTING';
      this.lastError = CDP_OFFLINE_MESSAGE;
      this.emitStatus();
      this.schedulePageReload(true);
    }
  }

  private async handleStreamDropOrSilence(reason: 'ws_closed' | 'silence'): Promise<void> {
    if (this.stopping || this.needsVerification) return;
    const verdict = await this.inspectPageReadOnly(false);
    if (this.stopping || this.needsVerification) return;

    if (verdict === 'VERIFICATION') {
      this.enterVerificationRequired(CDP_VERIFICATION_GUIDANCE);
      return;
    }

    if (verdict === 'FIRST_LOGIN') {
      this.enterVerificationRequired(CDP_FIRST_LOGIN_GUIDANCE);
      return;
    }

    if (verdict === 'OFFLINE') {
      this.state = 'CONNECTING';
      this.verifiedLiveFrame = false;
      this.lastError = CDP_OFFLINE_MESSAGE;
      this.emitStatus();
      this.schedulePageReload(true);
      return;
    }

    // Transient WS disconnect or >50s silence on a live room -> gentle reload with backoff
    this.state = 'CONNECTING';
    this.verifiedLiveFrame = false;
    this.lastError =
      reason === 'ws_closed' ? '抖音弹幕流暂时中断，正在自动重连…' : '直播数据流静默，正在自动重连…';
    this.emitStatus();
    this.schedulePageReload(false);
  }

  private async handleIdleMemoryRecycle(): Promise<void> {
    if (this.stopping || this.needsVerification) return;
    const verdict = await this.inspectPageReadOnly(false);
    if (this.stopping || this.needsVerification) return;

    if (verdict === 'VERIFICATION') {
      this.enterVerificationRequired(CDP_VERIFICATION_GUIDANCE);
      return;
    }

    if (verdict === 'FIRST_LOGIN') {
      this.enterVerificationRequired(CDP_FIRST_LOGIN_GUIDANCE);
      return;
    }

    if (verdict === 'OFFLINE') {
      this.state = 'CONNECTING';
      this.verifiedLiveFrame = false;
      this.lastLiveMessageAt = undefined;
      this.lastLiveEventAt = undefined;
      this.lastError = CDP_OFFLINE_MESSAGE;
      this.emitStatus();
      this.schedulePageReload(true);
      return;
    }

    // Long quiet window with 0 decoded viewer events -> lightweight page reload to reclaim Douyin SPA RAM
    this.verifiedLiveFrame = false;
    this.lastLiveMessageAt = undefined;
    this.lastLiveEventAt = undefined;
    await this.reloadCurrentPage();
  }

  private schedulePageReload(isOffline: boolean): void {
    if (this.stopping || this.needsVerification) return;
    if (this.reconnectTimer) return;

    const delays = isOffline ? this.offlineReconnectDelaysMs : this.transientReconnectDelaysMs;
    const idx = isOffline
      ? Math.min(this.offlineAttempt, delays.length - 1)
      : Math.min(this.reconnectAttempt, delays.length - 1);
    const delayMs = delays[idx];
    if (isOffline) {
      this.offlineAttempt += 1;
    } else {
      this.reconnectAttempt += 1;
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.stopping || this.needsVerification) return;
      void this.reloadCurrentPage();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private async reloadCurrentPage(): Promise<void> {
    if (this.stopping || this.needsVerification) return;
    if (!this.cdpWs || this.cdpWs.readyState !== WebSocket.OPEN) {
      await this.reconnectFullProcess();
      return;
    }

    try {
      this.trackedWebSockets.clear();
      this.startedAt = Date.now();
      this.pageLoadedAt = 0;
      this.lastWsFrameAt = undefined;
      this.lastLiveMessageAt = undefined;
      this.lastLiveEventAt = undefined;
      await this.sendCdpCommand('Network.setBlockedURLs', {
        urls: this.getBlockedUrls(),
      });
      await this.sendCdpCommand('Page.reload', { ignoreCache: false });
    } catch {
      if (!this.stopping && !this.needsVerification) {
        this.schedulePageReload(false);
      }
    }
  }

  private async handleCdpSocketClosed(): Promise<void> {
    this.rejectAllPendingCommands('CDP WebSocket closed');
    this.cdpWs = null;
    this.trackedWebSockets.clear();

    if (this.stopping) return;

    // Never auto-relaunch if a verification challenge halted us
    if (this.needsVerification) {
      await this.cleanupConnection();
      return;
    }

    // If user manually closed a visible login window, stop cleanly without popping up a new window
    if (!this.headless) {
      this.clearAllTimers();
      await this.cleanupConnection();
      this.running = false;
      this.state = 'DISCONNECTED';
      this.verifiedLiveFrame = false;
      this.lastError = '可见 Chrome 登录窗口已关闭，如需继续请点击「启动无视频自动直抓」';
      this.emitStatus();
      return;
    }

    await this.cleanupConnection();
    this.state = 'CONNECTING';
    this.verifiedLiveFrame = false;
    this.lastError = '内置采集连接中断，正在自动拉起…';
    this.emitStatus();

    if (!this.reconnectTimer) {
      const idx = Math.min(this.reconnectAttempt, this.transientReconnectDelaysMs.length - 1);
      const delayMs = this.transientReconnectDelaysMs[idx];
      this.reconnectAttempt += 1;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = undefined;
        if (!this.stopping && !this.needsVerification) {
          void this.reconnectFullProcess();
        }
      }, delayMs);
      this.reconnectTimer.unref?.();
    }
  }

  private async reconnectFullProcess(): Promise<void> {
    if (this.stopping || this.needsVerification) return;
    try {
      await this.cleanupConnection();
      this.startedAt = Date.now();
      this.pageLoadedAt = 0;
      this.lastWsFrameAt = undefined;
      this.lastLiveMessageAt = undefined;
      this.lastLiveEventAt = undefined;
      await this.connectAndNavigate();
    } catch (err) {
      if (this.stopping || this.needsVerification) return;
      this.lastError = err instanceof Error ? err.message : '自动拉起内置采集进程失败';
      this.emitStatus();
      this.schedulePageReload(false);
    }
  }
}
