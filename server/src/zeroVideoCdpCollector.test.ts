import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import type { LiveEvent } from '@livestock/shared';
import {
  CDP_CHROME_DISK_CACHE_BYTES,
  CDP_CHROME_MAX_OLD_SPACE_MB,
  CDP_CHROME_MEDIA_CACHE_BYTES,
  CDP_FIRST_LOGIN_GUIDANCE,
  CDP_NETWORK_MAX_RESOURCE_BUFFER_BYTES,
  CDP_NETWORK_MAX_TOTAL_BUFFER_BYTES,
  CDP_OFFLINE_MESSAGE,
  CDP_VERIFICATION_GUIDANCE,
  SILENT_MODE_EXTRA_BLOCKED_URLS,
  ZERO_VIDEO_BLOCKED_URLS,
  ZeroVideoCdpCollector,
  buildChromeLaunchArgs,
  classifyPageInspection,
  discoverChromeBinary,
  loadCdpCollectorConfig,
  saveCdpCollectorConfig,
  validateDouyinRoomId,
  type PageInspectionResult,
  type ZeroVideoCdpStatus,
} from './zeroVideoCdpCollector.js';

/* ============================================================================
 * Minimal Proto3 Wire Helpers for Real Gzipped Douyin PushFrame Fixtures
 * ============================================================================ */

function encodeVarint(val: number | bigint): Buffer {
  let n = BigInt.asUintN(64, typeof val === 'bigint' ? val : BigInt(val));
  const out: number[] = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n !== 0n) byte |= 0x80;
    out.push(byte);
  } while (n !== 0n);
  return Buffer.from(out);
}

function fVar(num: number, val: number | bigint): Buffer {
  return Buffer.concat([encodeVarint((BigInt(num) << 3n) | 0n), encodeVarint(val)]);
}

function fBytes(num: number, buf: Buffer): Buffer {
  return Buffer.concat([encodeVarint((BigInt(num) << 3n) | 2n), encodeVarint(buf.length), buf]);
}

function fStr(num: number, text: string): Buffer {
  return fBytes(num, Buffer.from(text, 'utf8'));
}

function buildChatAndGiftPushFrameBase64(
  roomIdBig = 123456789012n,
  createTime?: number | bigint
): string {
  const chatUid = 7459111222333444551n;
  const chatMsgId = 7559111222333444551n;
  const giftUid = 7459111222333444559n;
  const giftMsgId = 7559111222333444559n;

  const chatCommonParts = [
    fStr(1, 'WebcastChatMessage'),
    fVar(2, chatMsgId),
    fVar(3, roomIdBig),
  ];
  if (createTime !== undefined) {
    chatCommonParts.push(fVar(4, createTime));
  }

  const chatUser = Buffer.concat([
    fVar(1, chatUid),
    fStr(3, '零视频直抓先锋'),
    fBytes(22, fVar(3, 1)),
    fStr(46, 'MS4wLjABAAAA_cdp_chat_user_1'),
  ]);
  const chatPayload = Buffer.concat([
    fBytes(1, Buffer.concat(chatCommonParts)),
    fBytes(2, chatUser),
    fStr(3, '1'),
  ]);

  const giftUser = Buffer.concat([
    fVar(1, giftUid),
    fStr(3, '火箭大户'),
    fBytes(22, fVar(3, 2)),
    fStr(46, 'MS4wLjABAAAA_cdp_gift_user_2'),
  ]);
  const giftStruct = Buffer.concat([
    fVar(5, 5655n),
    fVar(12, 52),
    fStr(16, '甜甜圈'),
  ]);
  const giftPayload = Buffer.concat([
    fBytes(
      1,
      Buffer.concat([fStr(1, 'WebcastGiftMessage'), fVar(2, giftMsgId), fVar(3, roomIdBig)])
    ),
    fVar(2, 5655n),
    fVar(5, 1),
    fBytes(7, giftUser),
    fVar(9, 1),
    fVar(11, 998877665544n),
    fBytes(15, giftStruct),
  ]);

  const responseBuf = Buffer.concat([
    fBytes(
      1,
      Buffer.concat([fStr(1, 'WebcastChatMessage'), fBytes(2, chatPayload), fVar(3, chatMsgId)])
    ),
    fBytes(
      1,
      Buffer.concat([fStr(1, 'WebcastGiftMessage'), fBytes(2, giftPayload), fVar(3, giftMsgId)])
    ),
  ]);

  const pushFrame = Buffer.concat([
    fBytes(5, Buffer.concat([fStr(1, 'compress_type'), fStr(2, 'gzip')])),
    fStr(7, 'msg'),
    fBytes(8, zlib.gzipSync(responseBuf)),
  ]);

  return pushFrame.toString('base64');
}

/* ============================================================================
 * In-Process Mock Chrome DevTools Protocol WebSocket Server
 * ============================================================================ */

interface RecordedCdpCommand {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

interface MockCdpServer {
  wsUrl: string;
  commands: RecordedCdpCommand[];
  getClient: () => WebSocket | null;
  sendEvent: (method: string, params: Record<string, unknown>) => void;
  setInspectionResult: (result: PageInspectionResult) => void;
  close: () => Promise<void>;
}

async function createMockCdpServer(
  initialInspection: PageInspectionResult = {
    href: 'https://live.douyin.com/123456789012',
    title: '测试直播间 - 抖音直播',
    bodyText: '欢迎来到直播间',
    hasVerifyOverlay: false,
    hasLoginModal: false,
  },
  options: {
    rejectMethods?: readonly string[];
  } = {}
): Promise<MockCdpServer> {
  const commands: RecordedCdpCommand[] = [];
  let activeClient: WebSocket | null = null;
  let inspectionResult: PageInspectionResult = initialInspection;
  const rejectSet = new Set(options.rejectMethods ?? []);

  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()));

  wss.on('connection', (ws) => {
    activeClient = ws;
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as RecordedCdpCommand;
      commands.push({
        id: msg.id,
        method: msg.method,
        params: msg.params ?? {},
      });

      if (rejectSet.has(msg.method)) {
        ws.send(
          JSON.stringify({
            id: msg.id,
            error: { code: -32601, message: `${msg.method} not supported` },
          })
        );
        return;
      }

      if (msg.method === 'Runtime.evaluate') {
        ws.send(
          JSON.stringify({
            id: msg.id,
            result: {
              result: {
                type: 'object',
                value: inspectionResult,
              },
            },
          })
        );
        return;
      }

      ws.send(JSON.stringify({ id: msg.id, result: {} }));
    });
    ws.on('close', () => {
      if (activeClient === ws) activeClient = null;
    });
  });

  const addr = wss.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Mock CDP server failed to bind ephemeral port');
  }

  return {
    wsUrl: `ws://127.0.0.1:${addr.port}/devtools/page/mock-page-1`,
    commands,
    getClient: () => activeClient,
    sendEvent: (method, params) => {
      if (!activeClient || activeClient.readyState !== 1) {
        throw new Error(`No connected CDP client to receive ${method}`);
      }
      activeClient.send(JSON.stringify({ method, params }));
    },
    setInspectionResult: (res) => {
      inspectionResult = res;
    },
    close: async () => {
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for condition');
}

describe('ZeroVideoCdpCollector', () => {
  const collectors: ZeroVideoCdpCollector[] = [];
  const mockServers: MockCdpServer[] = [];
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-cdp-test-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const c of collectors.splice(0)) {
      await c.stop();
    }
    for (const srv of mockServers.splice(0)) {
      await srv.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates Douyin roomIds strictly, accepting 123456789012 and rejecting URL/path/space injections', () => {
    const valid = validateDouyinRoomId('123456789012');
    expect(valid).toEqual({
      ok: true,
      roomId: '123456789012',
      url: 'https://live.douyin.com/123456789012',
    });

    expect(validateDouyinRoomId('room_A-1.test').ok).toBe(true);

    const invalidInputs: unknown[] = [
      '',
      '12',
      'a'.repeat(33),
      '../etc/passwd',
      '../123456789012',
      '..',
      'foo..bar',
      '.leadingdot',
      'trailingdot.',
      'http://evil.com/123456789012',
      'https://live.douyin.com/123456789012',
      '570387 118581',
      ' 123456789012',
      '123456789012?foo=bar',
      '123456789012#hash',
      '123456789012/other',
      '570387\n118581',
      null,
      undefined,
      123456789012,
    ];
    for (const bad of invalidInputs) {
      expect(validateDouyinRoomId(bad).ok).toBe(false);
    }
  });

  it('sends Network.enable -> Page.enable -> Network.setBlockedURLs BEFORE Page.navigate, decodes real gzipped PushFrame in < 20ms, and tracks blocked media', async () => {
    const mockCdp = await createMockCdpServer();
    mockServers.push(mockCdp);
    const dataDir = makeTempDir();

    const receivedEvents: LiveEvent[] = [];
    const procDurations: number[] = [];
    const statuses: ZeroVideoCdpStatus[] = [];
    let cleanupCalled = 0;

    const collector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: true,
      dataDir,
      inspectInitialDelayMs: 60_000,
      inspectIntervalMs: 60_000,
      connectorFactory: async () => ({
        wsUrl: mockCdp.wsUrl,
        cleanup: () => {
          cleanupCalled += 1;
        },
      }),
      callbacks: {
        onEvents: (events, procMs) => {
          receivedEvents.push(...events);
          procDurations.push(procMs);
        },
        onStatus: (status) => {
          statuses.push(status);
        },
      },
    });
    collectors.push(collector);

    await collector.start();

    // 1. Verify strict command ordering BEFORE Page.navigate (including anti-throttling & silent asset diet)
    const methods = mockCdp.commands.map((c) => c.method);
    const netEnableIdx = methods.indexOf('Network.enable');
    const pageEnableIdx = methods.indexOf('Page.enable');
    const focusEmulIdx = methods.indexOf('Emulation.setFocusEmulationEnabled');
    const lifecycleIdx = methods.indexOf('Page.setWebLifecycleState');
    const blockedIdx = methods.indexOf('Network.setBlockedURLs');
    const navIdx = methods.indexOf('Page.navigate');

    expect(netEnableIdx).toBeGreaterThanOrEqual(0);
    expect(pageEnableIdx).toBeGreaterThan(netEnableIdx);
    expect(focusEmulIdx).toBeGreaterThan(pageEnableIdx);
    expect(lifecycleIdx).toBeGreaterThan(pageEnableIdx);
    expect(blockedIdx).toBeGreaterThan(focusEmulIdx);
    expect(blockedIdx).toBeGreaterThan(lifecycleIdx);
    expect(navIdx).toBeGreaterThan(blockedIdx);
    expect(mockCdp.commands[focusEmulIdx].params).toEqual({ enabled: true });
    expect(mockCdp.commands[lifecycleIdx].params).toEqual({ state: 'active' });
    expect(methods).not.toContain('Browser.setWindowBounds');

    const blockedCmd = mockCdp.commands[blockedIdx];
    const blockedUrls = blockedCmd.params.urls as string[];
    expect(blockedUrls).toEqual([...ZERO_VIDEO_BLOCKED_URLS, ...SILENT_MODE_EXTRA_BLOCKED_URLS]);
    expect(blockedUrls).toContain('*pull-flv*');
    expect(blockedUrls).toContain('*.flv*');
    expect(blockedUrls).toContain('*.m3u8*');
    expect(blockedUrls).toContain('*.ts?*');
    expect(blockedUrls).toContain('*.m4s?*');
    expect(blockedUrls).toContain('*.mp4*');
    expect(blockedUrls).toContain('*.webp');
    expect(blockedUrls).toContain('*.svga');
    expect(blockedUrls).toContain('*://*.douyinpic.com/*');

    const navCmd = mockCdp.commands[navIdx];
    expect(navCmd.params.url).toBe('https://live.douyin.com/123456789012');

    // 2. Verify Network.loadingFailed (blockedReason === 'inspector') increments blockedMediaCount
    mockCdp.sendEvent('Network.loadingFailed', {
      requestId: 'flv-1',
      blockedReason: 'inspector',
      errorText: 'net::ERR_BLOCKED_BY_CLIENT',
    });
    mockCdp.sendEvent('Network.loadingFailed', {
      requestId: 'hls-2',
      blockedReason: 'inspector',
      errorText: 'net::ERR_BLOCKED_BY_CLIENT',
    });
    // Non-inspector error must NOT increment blockedMediaCount
    mockCdp.sendEvent('Network.loadingFailed', {
      requestId: 'other-3',
      blockedReason: 'other',
      errorText: 'net::ERR_ABORTED',
    });

    await waitUntil(() => collector.getStatus().blockedMediaCount === 2);
    expect(collector.getStatus().blockedMediaCount).toBe(2);

    // 3. Verify Network.webSocketCreated ignores loopback and tracks Douyin webcast WS
    mockCdp.sendEvent('Network.webSocketCreated', {
      requestId: 'local-ws',
      url: 'ws://127.0.0.1:3001/ws/stage',
    });
    mockCdp.sendEvent('Network.webSocketCreated', {
      requestId: 'douyin-ws-1',
      url: 'wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/?room_id=123456789012',
    });

    const frameB64 = buildChatAndGiftPushFrameBase64(123456789012n);

    // Loopback WS frame must be ignored
    mockCdp.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'local-ws',
      response: { opcode: 2, payloadData: frameB64 },
    });
    // Non-binary opcode:1 frame must be ignored
    mockCdp.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'douyin-ws-1',
      response: { opcode: 1, payloadData: '{"hello":"world","padding":"12345678901234567890"}' },
    });
    // Short < 28 char heartbeat frame must be ignored
    mockCdp.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'douyin-ws-1',
      response: { opcode: 2, payloadData: 'AAAA' },
    });

    // Real binary Douyin PushFrame (WebcastChatMessage "1" + WebcastGiftMessage)
    const t0 = performance.now();
    mockCdp.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'douyin-ws-1',
      response: { opcode: 2, payloadData: frameB64 },
    });

    await waitUntil(() => receivedEvents.length === 2);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(200);
    expect(procDurations[0]).toBeLessThan(20);
    expect(collector.getStatus().wsRawFrames).toBe(1);
    expect(collector.getStatus().wsTapEvents).toBe(2);
    expect(collector.getStatus().state).toBe('CONNECTED');
    expect(collector.getStatus().verifiedLiveFrame).toBe(true);
    expect(collector.getStatus().cdpMode).toBe('headless');

    const chatEv = receivedEvents.find((e) => e.type === 'CHAT');
    const giftEv = receivedEvents.find((e) => e.type === 'GIFT');
    expect(chatEv).toBeDefined();
    expect(giftEv).toBeDefined();
    if (chatEv?.type === 'CHAT') {
      expect(chatEv.content).toBe('1');
      expect(chatEv.user.nickname).toBe('零视频直抓先锋');
      expect(chatEv.user.numericUid).toBe('7459111222333444551');
      expect(chatEv.source).toBe('cdp-direct');
    }
    if (giftEv?.type === 'GIFT') {
      expect(giftEv.giftName).toBe('甜甜圈');
      expect(giftEv.diamondCount).toBe(52);
      expect(giftEv.count).toBe(1);
      expect(giftEv.source).toBe('cdp-direct');
    }

    // 4. Verify stop() cleanly closes WS and invokes process cleanup exactly once
    await collector.stop();
    await collector.stop(); // idempotent
    expect(cleanupCalled).toBe(1);
    expect(collector.getStatus().state).toBe('DISCONNECTED');
    expect(statuses.length).toBeGreaterThan(0);
  });

  it('detects verification/CAPTCHA challenge, sets needsVerification=true & state=ERROR, and IMMEDIATELY stops reconnecting', async () => {
    const mockCdp = await createMockCdpServer({
      href: 'https://live.douyin.com/123456789012',
      title: '验证码中间页 - 安全验证',
      bodyText: '请完成滑块安全验证以继续',
      hasVerifyOverlay: true,
      hasLoginModal: false,
    });
    mockServers.push(mockCdp);
    const dataDir = makeTempDir();

    const collector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: true,
      dataDir,
      inspectInitialDelayMs: 40,
      inspectIntervalMs: 60,
      transientReconnectDelaysMs: [30, 50],
      offlineReconnectDelaysMs: [30, 50],
      connectorFactory: async () => ({ wsUrl: mockCdp.wsUrl }),
      callbacks: {
        onEvents: () => {},
        onStatus: () => {},
      },
    });
    collectors.push(collector);

    await collector.start();

    await waitUntil(() => collector.getStatus().needsVerification === true);
    const st = collector.getStatus();
    expect(st.state).toBe('ERROR');
    expect(st.needsVerification).toBe(true);
    expect(st.verifiedLiveFrame).toBe(false);
    expect(st.lastError).toBe(CDP_VERIFICATION_GUIDANCE);

    // Even if a WS drop happens afterwards, MUST NOT reload or attempt reconnect/bypass!
    mockCdp.sendEvent('Network.webSocketCreated', {
      requestId: 'ws-drop',
      url: 'wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/',
    });
    mockCdp.sendEvent('Network.webSocketClosed', { requestId: 'ws-drop' });

    await new Promise((r) => setTimeout(r, 150));
    const reloadCmds = mockCdp.commands.filter((c) => c.method === 'Page.reload');
    expect(reloadCmds).toHaveLength(0);
    expect(collector.getStatus().state).toBe('ERROR');
    expect(collector.getStatus().needsVerification).toBe(true);
  });

  it('keeps state=CONNECTING with offline message and politely reloads when room is offline', async () => {
    const mockCdp = await createMockCdpServer({
      href: 'https://live.douyin.com/123456789012',
      title: '主播暂时不在 - 抖音直播',
      bodyText: '直播已结束，去看看其他直播吧',
      hasVerifyOverlay: false,
      hasLoginModal: false,
    });
    mockServers.push(mockCdp);
    const dataDir = makeTempDir();

    const collector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: true,
      dataDir,
      inspectInitialDelayMs: 30,
      inspectIntervalMs: 500,
      offlineReconnectDelaysMs: [60, 120],
      connectorFactory: async () => ({ wsUrl: mockCdp.wsUrl }),
      callbacks: {
        onEvents: () => {},
        onStatus: () => {},
      },
    });
    collectors.push(collector);

    await collector.start();

    await waitUntil(() => collector.getStatus().lastError === CDP_OFFLINE_MESSAGE);
    expect(collector.getStatus().state).toBe('CONNECTING');
    expect(collector.getStatus().needsVerification).toBe(false);

    // Wait for polite offline Page.reload
    await waitUntil(() => mockCdp.commands.some((c) => c.method === 'Page.reload'));
    expect(mockCdp.commands.filter((c) => c.method === 'Page.reload').length).toBeGreaterThanOrEqual(
      1
    );
  });

  it('persists and loads cdp-collector-config.json gracefully and discovers Chrome binary safely', () => {
    const dataDir = makeTempDir();

    // Defaults gracefully when file does not exist
    expect(loadCdpCollectorConfig(dataDir)).toEqual({ roomId: '', autoStart: false });

    // Save valid config
    const saved = saveCdpCollectorConfig(dataDir, { roomId: '123456789012', autoStart: true });
    expect(saved.roomId).toBe('123456789012');
    expect(saved.autoStart).toBe(true);

    const loaded = loadCdpCollectorConfig(dataDir);
    expect(loaded.roomId).toBe('123456789012');
    expect(loaded.autoStart).toBe(true);

    // Corrupt file falls back gracefully
    fs.writeFileSync(path.join(dataDir, 'cdp-collector-config.json'), '{bad json', 'utf8');
    expect(loadCdpCollectorConfig(dataDir)).toEqual({ roomId: '', autoStart: false });

    // Invalid roomId throws on save
    expect(() =>
      saveCdpCollectorConfig(dataDir, { roomId: 'http://evil.com', autoStart: true })
    ).toThrow();

    // Chrome discovery prioritizes CHROME_PATH and supports darwin/linux/win32
    expect(
      discoverChromeBinary({
        env: { CHROME_PATH: '/custom/chrome' },
        platform: 'darwin',
        checkFile: (p) => p === '/custom/chrome',
      })
    ).toBe('/custom/chrome');
    expect(
      discoverChromeBinary({
        env: {},
        platform: 'darwin',
        checkFile: (p) => p === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      })
    ).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    expect(
      discoverChromeBinary({
        env: {},
        platform: 'linux',
        checkFile: (p) => p === '/usr/bin/chromium',
      })
    ).toBe('/usr/bin/chromium');
    expect(
      discoverChromeBinary({
        env: {},
        platform: 'darwin',
        checkFile: () => false,
      })
    ).toBeNull();

    // Classifier avoids false positives when live frames are flowing
    expect(
      classifyPageInspection(
        {
          href: 'https://live.douyin.com/123456789012',
          title: '主播直播间',
          bodyText: '观众说：登录后发弹幕',
          hasVerifyOverlay: false,
          hasLoginModal: false,
        },
        false
      )
    ).toBe('OK');
    expect(
      classifyPageInspection(
        {
          href: 'https://rmc.bytedance.com/verifycenter/captcha',
          title: 'Douyin',
          bodyText: '',
        },
        true
      )
    ).toBe('VERIFICATION');
  });

  it('detects first-run anonymous login gate (需先登录，才能开始聊天) in headless mode after grace period, and NEVER in visible mode or once wsRawFrames > 0', async () => {
    const anonymousPage: PageInspectionResult = {
      href: 'https://live.douyin.com/123456789012',
      title: 'No1的抖音直播间 - 抖音直播',
      bodyText: '欢迎来到直播间 需先登录，才能开始聊天',
      hasVerifyOverlay: false,
      hasLoginModal: false,
    };

    // Pure classifier checks:
    // 1) Before 6s grace period -> OK (give WS time to connect)
    expect(
      classifyPageInspection(anonymousPage, false, {
        headless: true,
        wsRawFrames: 0,
        elapsedSinceLoadMs: 3_000,
        anonymousLoginGraceMs: 6_000,
      })
    ).toBe('OK');
    // 2) After 6s grace period in headless mode with 0 WS frames -> FIRST_LOGIN
    expect(
      classifyPageInspection(anonymousPage, false, {
        headless: true,
        wsRawFrames: 0,
        elapsedSinceLoadMs: 6_100,
        anonymousLoginGraceMs: 6_000,
      })
    ).toBe('FIRST_LOGIN');
    // 3) Visible mode (headless: false) while user is scanning QR -> NEVER triggers
    expect(
      classifyPageInspection(anonymousPage, false, {
        headless: false,
        wsRawFrames: 0,
        elapsedSinceLoadMs: 20_000,
        anonymousLoginGraceMs: 6_000,
      })
    ).toBe('OK');
    // 4) Once wsRawFrames > 0 -> NEVER triggers (even with 登录后即可 / 登录才能开始聊天 in DOM)
    expect(
      classifyPageInspection(
        { ...anonymousPage, bodyText: '登录后即可发弹幕 登录才能开始聊天' },
        true,
        {
          headless: true,
          wsRawFrames: 1,
          elapsedSinceLoadMs: 30_000,
          anonymousLoginGraceMs: 6_000,
        }
      )
    ).toBe('OK');

    // Full collector test in headless mode: triggers needsVerification=true, state=ERROR, stops retrying!
    const headlessMock = await createMockCdpServer(anonymousPage);
    mockServers.push(headlessMock);
    const headlessCollector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: true,
      dataDir: makeTempDir(),
      inspectInitialDelayMs: 15,
      anonymousLoginGraceMs: 60,
      inspectIntervalMs: 500,
      transientReconnectDelaysMs: [30, 50],
      connectorFactory: async () => ({ wsUrl: headlessMock.wsUrl }),
      callbacks: { onEvents: () => {}, onStatus: () => {} },
    });
    collectors.push(headlessCollector);

    await headlessCollector.start();
    headlessMock.sendEvent('Page.loadEventFired', {});

    // Right after load (<60ms grace), still CONNECTING (not prematurely errored)
    expect(headlessCollector.getStatus().needsVerification).toBe(false);

    // After grace period elapses with 0 WS frames -> FIRST_LOGIN triggers cleanly!
    await waitUntil(() => headlessCollector.getStatus().needsVerification === true, 1500);
    expect(headlessCollector.getStatus().state).toBe('ERROR');
    expect(headlessCollector.getStatus().lastError).toBe(CDP_FIRST_LOGIN_GUIDANCE);

    // Must stop retrying (0 Page.reload commands sent)
    await new Promise((r) => setTimeout(r, 120));
    expect(headlessMock.commands.filter((c) => c.method === 'Page.reload')).toHaveLength(0);

    // Visible mode collector: NEVER triggers needsVerification on 需先登录 while user scans QR!
    const visibleMock = await createMockCdpServer(anonymousPage);
    mockServers.push(visibleMock);
    const visibleCollector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: false,
      dataDir: makeTempDir(),
      inspectInitialDelayMs: 20,
      anonymousLoginGraceMs: 40,
      inspectIntervalMs: 60,
      connectorFactory: async () => ({ wsUrl: visibleMock.wsUrl }),
      callbacks: { onEvents: () => {}, onStatus: () => {} },
    });
    collectors.push(visibleCollector);

    await visibleCollector.start();
    visibleMock.sendEvent('Page.loadEventFired', {});
    await new Promise((r) => setTimeout(r, 140));
    expect(visibleCollector.getStatus().needsVerification).toBe(false);
    expect(visibleCollector.getStatus().state).toBe('CONNECTING');

    // Headless mode WITH live WS frame arriving before grace elapses -> stays CONNECTED, NEVER errors!
    const liveMock = await createMockCdpServer(anonymousPage);
    mockServers.push(liveMock);
    const liveCollector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: true,
      dataDir: makeTempDir(),
      inspectInitialDelayMs: 80,
      anonymousLoginGraceMs: 50,
      inspectIntervalMs: 80,
      connectorFactory: async () => ({ wsUrl: liveMock.wsUrl }),
      callbacks: { onEvents: () => {}, onStatus: () => {} },
    });
    collectors.push(liveCollector);

    await liveCollector.start();
    liveMock.sendEvent('Network.webSocketCreated', {
      requestId: 'ws-live-1',
      url: 'wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/',
    });
    liveMock.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'ws-live-1',
      response: { opcode: 2, payloadData: buildChatAndGiftPushFrameBase64(123456789012n) },
    });
    await waitUntil(() => liveCollector.getStatus().wsRawFrames === 1);
    liveMock.sendEvent('Page.loadEventFired', {});
    await new Promise((r) => setTimeout(r, 150));
    expect(liveCollector.getStatus().state).toBe('CONNECTED');
    expect(liveCollector.getStatus().needsVerification).toBe(false);
  });

  it('builds Chrome launch args avoiding --headless=new on macOS so Keychain cookies decrypt identically across silent and visible modes', () => {
    const profileDir = '/tmp/livestock-data/cdp-chrome-profile';

    // 1. macOS silent mode (headless: true) omits --headless=new and positions off-screen with throttling disabled
    const darwinSilent = buildChromeLaunchArgs({
      profileDir,
      headless: true,
      platform: 'darwin',
    });
    expect(darwinSilent).not.toContain('--headless=new');
    expect(darwinSilent).toContain(`--user-data-dir=${profileDir}`);
    expect(darwinSilent).toContain('--window-size=480,360');
    expect(darwinSilent).toContain('--window-position=-2400,-2400');
    expect(darwinSilent).toContain('--mute-audio');
    expect(darwinSilent).toContain('--disable-background-timer-throttling');
    expect(darwinSilent).toContain('--disable-renderer-backgrounding');
    expect(darwinSilent).toContain('--disable-backgrounding-occluded-windows');
    expect(darwinSilent).toContain(
      '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,ThrottleDisplayNoneAndVisibilityHiddenCrossOriginIframes'
    );
    expect(darwinSilent).toContain('--disable-ipc-flooding-protection');
    expect(darwinSilent).toContain('--disable-hang-monitor');
    expect(darwinSilent).toContain('--disable-extensions');
    expect(darwinSilent).toContain(`--disk-cache-size=${CDP_CHROME_DISK_CACHE_BYTES}`);
    expect(darwinSilent).toContain(`--media-cache-size=${CDP_CHROME_MEDIA_CACHE_BYTES}`);
    expect(darwinSilent).toContain(`--js-flags=--max-old-space-size=${CDP_CHROME_MAX_OLD_SPACE_MB}`);
    expect(darwinSilent[darwinSilent.length - 1]).toBe('about:blank');

    // 2. Linux silent mode (headless: true) keeps --headless=new
    const linuxSilent = buildChromeLaunchArgs({
      profileDir,
      headless: true,
      platform: 'linux',
    });
    expect(linuxSilent).toContain('--headless=new');
    expect(linuxSilent).not.toContain('--window-position=-2400,-2400');
    expect(linuxSilent).not.toContain('--window-size=1100,780');
    expect(linuxSilent[linuxSilent.length - 1]).toBe('about:blank');

    // 3. Windows silent mode (headless: true) also keeps --headless=new
    const winSilent = buildChromeLaunchArgs({
      profileDir,
      headless: true,
      platform: 'win32',
    });
    expect(winSilent).toContain('--headless=new');

    // 4. macOS visible login mode (headless: false) omits --headless=new and opens centered 1100x780 window
    const darwinVisible = buildChromeLaunchArgs({
      profileDir,
      headless: false,
      platform: 'darwin',
    });
    expect(darwinVisible).not.toContain('--headless=new');
    expect(darwinVisible).toContain('--window-size=1100,780');
    expect(darwinVisible).not.toContain('--window-position=-2400,-2400');
    expect(darwinVisible[darwinVisible.length - 1]).toBe('about:blank');
  });

  it('keeps silent windows active (no minimized App Nap), tolerates unsupported focus/lifecycle CDP commands, applies SILENT_MODE_EXTRA_BLOCKED_URLS only in silent mode, and reports clamped lastDouyinWireLagMs telemetry', async () => {
    // 1. Silent mode (headless: true): applies anti-throttling commands, never minimizes, and enables asset diet
    const silentMock = await createMockCdpServer();
    mockServers.push(silentMock);
    const silentEvents: LiveEvent[] = [];

    const silentCollector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: true,
      dataDir: makeTempDir(),
      inspectInitialDelayMs: 60_000,
      inspectIntervalMs: 60_000,
      connectorFactory: async () => ({ wsUrl: silentMock.wsUrl }),
      callbacks: {
        onEvents: (evs) => silentEvents.push(...evs),
        onStatus: () => {},
      },
    });
    collectors.push(silentCollector);
    await silentCollector.start();

    const silentMethods = silentMock.commands.map((c) => c.method);
    expect(silentMethods).toContain('Emulation.setFocusEmulationEnabled');
    expect(silentMethods).toContain('Page.setWebLifecycleState');
    expect(silentMethods).not.toContain('Browser.getWindowForTarget');
    expect(silentMethods).not.toContain('Browser.setWindowBounds');

    const silentBlockedCmd = silentMock.commands.find((c) => c.method === 'Network.setBlockedURLs');
    expect(silentBlockedCmd?.params.urls).toEqual([
      ...ZERO_VIDEO_BLOCKED_URLS,
      ...SILENT_MODE_EXTRA_BLOCKED_URLS,
    ]);
    // Ensure critical runtime assets are NEVER blocked
    for (const pattern of silentBlockedCmd?.params.urls as string[]) {
      expect(pattern).not.toMatch(/\.js\b|\.css\b|webcast\/im|passport/i);
    }

    // Wire-lag telemetry: ms createTime (240ms ago) -> accurate wire lag without skewing event.timestamp
    silentMock.sendEvent('Network.webSocketCreated', {
      requestId: 'douyin-ws-lag',
      url: 'wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/?room_id=123456789012',
    });
    const nowBeforeMsFrame = Date.now();
    const msFrameB64 = buildChatAndGiftPushFrameBase64(123456789012n, nowBeforeMsFrame - 240);
    silentMock.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'douyin-ws-lag',
      response: { opcode: 2, payloadData: msFrameB64 },
    });
    await waitUntil(() => silentCollector.getStatus().wsRawFrames === 1);
    const msLag = silentCollector.getStatus().lastDouyinWireLagMs;
    expect(msLag).toBeDefined();
    expect(msLag!).toBeGreaterThanOrEqual(200);
    expect(msLag!).toBeLessThanOrEqual(2_000);
    expect(silentEvents[0].timestamp).toBeGreaterThanOrEqual(nowBeforeMsFrame - 5);

    // Wire-lag telemetry: Unix-seconds createTime (2s ago) -> normalized to ms (~2000ms)
    const secCreateTime = Math.floor((Date.now() - 2_000) / 1000);
    const secFrameB64 = buildChatAndGiftPushFrameBase64(123456789012n, secCreateTime);
    silentMock.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'douyin-ws-lag',
      response: { opcode: 2, payloadData: secFrameB64 },
    });
    await waitUntil(() => silentCollector.getStatus().wsRawFrames === 2);
    const secLag = silentCollector.getStatus().lastDouyinWireLagMs;
    expect(secLag).toBeDefined();
    expect(secLag!).toBeGreaterThanOrEqual(1_000);
    expect(secLag!).toBeLessThanOrEqual(4_000);

    // Wire-lag telemetry: 45s old (within ±60s) clamps cleanly to 30000ms
    const clampedFrameB64 = buildChatAndGiftPushFrameBase64(123456789012n, Date.now() - 45_000);
    silentMock.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'douyin-ws-lag',
      response: { opcode: 2, payloadData: clampedFrameB64 },
    });
    await waitUntil(() => silentCollector.getStatus().wsRawFrames === 3);
    expect(silentCollector.getStatus().lastDouyinWireLagMs).toBe(30_000);

    // 2. Unsupported Emulation.setFocusEmulationEnabled & Page.setWebLifecycleState errors must be ignored cleanly
    const errMock = await createMockCdpServer(undefined, {
      rejectMethods: ['Emulation.setFocusEmulationEnabled', 'Page.setWebLifecycleState'],
    });
    mockServers.push(errMock);
    const resilientCollector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: true,
      dataDir: makeTempDir(),
      inspectInitialDelayMs: 60_000,
      inspectIntervalMs: 60_000,
      connectorFactory: async () => ({ wsUrl: errMock.wsUrl }),
      callbacks: { onEvents: () => {}, onStatus: () => {} },
    });
    collectors.push(resilientCollector);
    await expect(resilientCollector.start()).resolves.toBeUndefined();
    expect(resilientCollector.getStatus().state).toBe('CONNECTING');
    expect(errMock.commands.some((c) => c.method === 'Page.navigate')).toBe(true);

    // Skewed clock (> ±60s delta) MUST NOT pollute lastDouyinWireLagMs
    errMock.sendEvent('Network.webSocketCreated', {
      requestId: 'douyin-ws-skew',
      url: 'wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/?room_id=123456789012',
    });
    errMock.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'douyin-ws-skew',
      response: {
        opcode: 2,
        payloadData: buildChatAndGiftPushFrameBase64(123456789012n, Date.now() - 180_000),
      },
    });
    await waitUntil(() => resilientCollector.getStatus().wsRawFrames === 1);
    expect(resilientCollector.getStatus().lastDouyinWireLagMs).toBeUndefined();

    // 3. Visible QR-login mode (headless: false): OMITS SILENT_MODE_EXTRA_BLOCKED_URLS so QR images & UI render normally!
    const visMock = await createMockCdpServer();
    mockServers.push(visMock);
    const visibleCollector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: false,
      dataDir: makeTempDir(),
      inspectInitialDelayMs: 60_000,
      inspectIntervalMs: 60_000,
      connectorFactory: async () => ({ wsUrl: visMock.wsUrl }),
      callbacks: { onEvents: () => {}, onStatus: () => {} },
    });
    collectors.push(visibleCollector);
    await visibleCollector.start();
    const visBlockedCmd = visMock.commands.find((c) => c.method === 'Network.setBlockedURLs');
    expect(visBlockedCmd?.params.urls).toEqual([...ZERO_VIDEO_BLOCKED_URLS]);
    expect(visBlockedCmd?.params.urls).not.toContain('*.webp');
    expect(visBlockedCmd?.params.urls).not.toContain('*://*.douyinpic.com/*');
    expect(visMock.commands.some((c) => c.method === 'Browser.setWindowBounds')).toBe(false);
  });

  it('caps CDP Network.enable response buffers, keeps offline rooms on polite reload despite bare hb heartbeats, and recycles idle SPA pages to bound memory', async () => {
    // Build a realistic >= 28-char base64 bare Douyin `hb` PushFrame (field 7 payloadType="hb", field 8 payload=24 bytes)
    const hbFrameBuf = Buffer.concat([
      fVar(1, 1001n),
      fVar(2, 2002n),
      fStr(7, 'hb'),
      fBytes(8, Buffer.alloc(24, 0x01)),
    ]);
    const hbFrameB64 = hbFrameBuf.toString('base64');
    expect(hbFrameB64.length).toBeGreaterThanOrEqual(28);

    // 1. Offline room emitting bare 10s `hb` heartbeats MUST NOT falsely mark CONNECTED/verifiedLiveFrame
    const offlineMock = await createMockCdpServer({
      href: 'https://live.douyin.com/123456789012',
      title: '主播暂时不在 - 抖音直播',
      bodyText: '直播已结束，去看看其他直播吧',
      hasVerifyOverlay: false,
      hasLoginModal: false,
    });
    mockServers.push(offlineMock);

    const offlineCollector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: true,
      dataDir: makeTempDir(),
      inspectInitialDelayMs: 40,
      inspectIntervalMs: 80,
      offlineReconnectDelaysMs: [60, 120],
      connectorFactory: async () => ({ wsUrl: offlineMock.wsUrl }),
      callbacks: { onEvents: () => {}, onStatus: () => {} },
    });
    collectors.push(offlineCollector);
    await offlineCollector.start();

    // Verify Network.enable enforces strict response buffer caps
    const netEnableCmd = offlineMock.commands.find((c) => c.method === 'Network.enable');
    expect(netEnableCmd?.params).toEqual({
      maxTotalBufferSize: CDP_NETWORK_MAX_TOTAL_BUFFER_BYTES,
      maxResourceBufferSize: CDP_NETWORK_MAX_RESOURCE_BUFFER_BYTES,
    });

    offlineMock.sendEvent('Network.webSocketCreated', {
      requestId: 'offline-hb-ws',
      url: 'wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/',
    });
    offlineMock.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'offline-hb-ws',
      response: { opcode: 2, payloadData: hbFrameB64 },
    });

    await waitUntil(() => offlineCollector.getStatus().wsRawFrames === 1);
    expect(offlineCollector.getStatus().verifiedLiveFrame).toBe(false);
    expect(offlineCollector.getStatus().state).toBe('CONNECTING');

    await waitUntil(() => offlineCollector.getStatus().lastError === CDP_OFFLINE_MESSAGE);
    await waitUntil(() => offlineMock.commands.some((c) => c.method === 'Page.reload'));

    // 2. Idle connected room with 0 viewer events for idleRecycleMs triggers gentle Page.reload to reclaim SPA RAM
    const idleMock = await createMockCdpServer({
      href: 'https://live.douyin.com/123456789012',
      title: '能量大乱斗直播间 - 抖音直播',
      bodyText: '正在直播中',
      hasVerifyOverlay: false,
      hasLoginModal: false,
    });
    mockServers.push(idleMock);

    const idleCollector = new ZeroVideoCdpCollector({
      roomId: '123456789012',
      headless: true,
      dataDir: makeTempDir(),
      inspectInitialDelayMs: 60_000,
      inspectIntervalMs: 40,
      silenceTimeoutMs: 60_000,
      idleRecycleMs: 90,
      connectorFactory: async () => ({ wsUrl: idleMock.wsUrl }),
      callbacks: { onEvents: () => {}, onStatus: () => {} },
    });
    collectors.push(idleCollector);
    await idleCollector.start();

    idleMock.sendEvent('Network.webSocketCreated', {
      requestId: 'live-quiet-ws',
      url: 'wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/',
    });
    idleMock.sendEvent('Network.webSocketFrameReceived', {
      requestId: 'live-quiet-ws',
      response: { opcode: 2, payloadData: buildChatAndGiftPushFrameBase64(123456789012n) },
    });
    await waitUntil(() => idleCollector.getStatus().verifiedLiveFrame === true);

    // Wait past idleRecycleMs -> Page.reload is issued automatically to reclaim Chrome SPA memory
    await waitUntil(() => idleMock.commands.some((c) => c.method === 'Page.reload'));
    expect(idleMock.commands.filter((c) => c.method === 'Page.reload').length).toBeGreaterThanOrEqual(1);
  });
});
