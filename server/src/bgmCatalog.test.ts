import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  containsForbiddenStageText,
  type BgmCatalogResponse,
  type ServerToClientMessage,
  type StageEffectEvent,
} from '@livestock/shared';
import {
  BGM_AUDIO_MIME_TYPES,
  BgmCatalog,
  BgmPathResolver,
  BgmTrackPicker,
  DEFAULT_BGM_CACHE_TTL_MS,
  encodeBgmUrl,
  inferBgmTrackMood,
  resolveDefaultBgmDir,
  resolveSafeBgmFile,
  scanBgmDirectory,
} from './bgmCatalog.js';
import { createLiveStockServer, type LiveStockServerInstance } from './wsAndHttp.js';

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) {
      resolve();
      return;
    }
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

function waitForMessage<T>(
  ws: WebSocket,
  predicate: (msg: T) => boolean,
  timeoutMs = 4000
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    const onMsg = (raw: Buffer | ArrayBuffer | Buffer[]) => {
      const text = Array.isArray(raw)
        ? Buffer.concat(raw).toString('utf8')
        : Buffer.isBuffer(raw)
          ? raw.toString('utf8')
          : Buffer.from(raw).toString('utf8');
      try {
        const parsed = JSON.parse(text) as T;
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off('message', onMsg);
          resolve(parsed);
        }
      } catch {
        // ignore non-json
      }
    };

    ws.on('message', onMsg);
  });
}

function sendRawTcpRequest(port: number, rawRequest: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = net.createConnection({ host: '127.0.0.1', port }, () => {
      client.write(rawRequest);
    });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      client.destroy();
      resolve(Buffer.concat(chunks).toString('utf8'));
    }, 1500);
    client.on('data', (chunk) => chunks.push(chunk));
    client.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    client.on('close', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    client.on('error', (err) => {
      clearTimeout(timer);
      if (chunks.length > 0) {
        resolve(Buffer.concat(chunks).toString('utf8'));
      } else {
        reject(err);
      }
    });
  });
}

function writeFileTree(rootDir: string, files: Record<string, string | Buffer>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(rootDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content);
  }
}

describe('BGM Catalog, Path Security, Anti-Repeat Picker & HTTP/WS Integration', () => {
  const tempDirs: string[] = [];
  const servers: LiveStockServerInstance[] = [];
  const sockets: WebSocket[] = [];
  const savedBgmEnv = process.env.BGM_DIR;

  function makeTempRoot(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-bgm-test-'));
    tempDirs.push(dir);
    return dir;
  }

  async function bootServer(bgmDir?: string) {
    const server = createLiveStockServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      autoStartLoop: false,
      simulatorConfig: { enabled: false },
      bgmDir,
    });
    servers.push(server);
    const { port } = await server.start();
    return {
      server,
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      wsBase: `ws://127.0.0.1:${port}`,
    };
  }

  afterEach(async () => {
    if (savedBgmEnv === undefined) {
      delete process.env.BGM_DIR;
    } else {
      process.env.BGM_DIR = savedBgmEnv;
    }

    for (const ws of sockets.splice(0)) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.terminate();
      }
    }
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scans Chinese filenames, mood subfolders/keywords, depth-2 limit, and ignores non-audio & dotfiles', () => {
    const root = makeTempRoot();
    const bgmDir = path.join(root, 'bgm');

    writeFileTree(bgmDir, {
      '霓虹节拍.mp3': Buffer.from('ID3-track-0'),
      '霓虹节拍(1).mp3': Buffer.from('ID3-track-1'),
      '霓虹节拍(2).mp3': Buffer.from('ID3-track-2'),
      'bull/rally_theme.WAV': Buffer.from('RIFF-bull-wav'),
      'bear/panic_drop.OGG': Buffer.from('OggS-bear-ogg'),
      '涨/冲锋.m4a': Buffer.from('ftyp-zh-bull'),
      '空/低沉.aac': Buffer.from('ADTS-zh-bear'),
      'bull/sub/nested_ok.flac': Buffer.from('fLaC-depth-2'),
      'bull/sub/too_deep/ignored.mp3': Buffer.from('ID3-depth-3-should-skip'),
      '起飞神曲.webm': Buffer.from('WEBM-keyword-bull'),
      '砸盘警报.mp3': Buffer.from('ID3-keyword-bear'),
      '.DS_Store': 'junk',
      '.hidden_track.mp3': Buffer.from('ID3-hidden'),
      '.secret/should_skip.mp3': Buffer.from('ID3-hidden-dir'),
      'readme.txt': 'not audio',
      'cover.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    });

    const result = scanBgmDirectory(bgmDir, { now: 1_700_000_000_000 });
    expect(result.directory).toBe(path.resolve(bgmDir));
    expect(result.scannedAt).toBe(1_700_000_000_000);

    const byFilename = new Map(result.tracks.map((t) => [t.filename, t]));
    expect(result.tracks).toHaveLength(10);

    // Generic Chinese filenames default to ANY mood with per-segment URL encoding
    const t1 = byFilename.get('霓虹节拍(1).mp3')!;
    expect(t1).toBeDefined();
    expect(t1.name).toBe('霓虹节拍(1)');
    expect(t1.mood).toBe('ANY');
    expect(t1.url).toBe('/bgm/%E9%9C%93%E8%99%B9%E8%8A%82%E6%8B%8D(1).mp3');
    expect(t1.sizeBytes).toBe(Buffer.from('ID3-track-1').length);

    expect(byFilename.get('霓虹节拍.mp3')?.mood).toBe('ANY');
    expect(byFilename.get('霓虹节拍(2).mp3')?.mood).toBe('ANY');

    // Subfolder mood inference
    expect(byFilename.get('bull/rally_theme.WAV')?.mood).toBe('BULL');
    expect(byFilename.get('bull/rally_theme.WAV')?.url).toBe('/bgm/bull/rally_theme.WAV');
    expect(byFilename.get('bear/panic_drop.OGG')?.mood).toBe('BEAR');
    expect(byFilename.get('涨/冲锋.m4a')?.mood).toBe('BULL');
    expect(byFilename.get('涨/冲锋.m4a')?.url).toBe(encodeBgmUrl(['涨', '冲锋.m4a']));
    expect(byFilename.get('空/低沉.aac')?.mood).toBe('BEAR');

    // Depth-2 allowed, depth-3 skipped
    expect(byFilename.get('bull/sub/nested_ok.flac')?.mood).toBe('BULL');
    expect(byFilename.has('bull/sub/too_deep/ignored.mp3')).toBe(false);

    // Keyword mood inference
    expect(byFilename.get('起飞神曲.webm')?.mood).toBe('BULL');
    expect(byFilename.get('砸盘警报.mp3')?.mood).toBe('BEAR');

    // Non-audio & dotfiles strictly excluded
    expect(byFilename.has('.DS_Store')).toBe(false);
    expect(byFilename.has('.hidden_track.mp3')).toBe(false);
    expect(byFilename.has('.secret/should_skip.mp3')).toBe(false);
    expect(byFilename.has('readme.txt')).toBe(false);
    expect(byFilename.has('cover.png')).toBe(false);

    // Direct helper checks
    expect(inferBgmTrackMood(['up', 'song.mp3'])).toBe('BULL');
    expect(inferBgmTrackMood(['down', 'song.mp3'])).toBe('BEAR');
    expect(inferBgmTrackMood(['多', 'song.mp3'])).toBe('BULL');
    expect(inferBgmTrackMood(['跌', 'song.mp3'])).toBe('BEAR');
    expect(inferBgmTrackMood(['surge_epic.mp3'])).toBe('BULL');
    expect(inferBgmTrackMood(['dump_mode.mp3'])).toBe('BEAR');
  });

  it('caches scans for 3_000ms and hot-discovers newly dropped MP3 files after TTL expiry', () => {
    const root = makeTempRoot();
    const bgmDir = path.join(root, 'bgm');
    writeFileTree(bgmDir, {
      '霓虹节拍.mp3': Buffer.from('ID3-initial'),
    });

    let fakeNow = 10_000;
    const catalog = new BgmCatalog({
      bgmDir,
      cacheTtlMs: DEFAULT_BGM_CACHE_TTL_MS,
      nowFn: () => fakeNow,
    });

    const first = catalog.getCatalog();
    expect(first.tracks.map((t) => t.filename)).toEqual(['霓虹节拍.mp3']);

    // Drop a new MP3 while still inside the 3_000ms cache window
    writeFileTree(bgmDir, {
      'bull/新热曲.mp3': Buffer.from('ID3-hot-dropped'),
    });

    fakeNow = 12_999; // 2,999ms later -> still cached
    const cached = catalog.getCatalog();
    expect(cached.tracks).toHaveLength(1);
    expect(cached.scannedAt).toBe(10_000);

    // Cache expires at +3,000ms -> automatically discovers new MP3 without restart!
    fakeNow = 13_000;
    const refreshed = catalog.getCatalog();
    expect(refreshed.scannedAt).toBe(13_000);
    expect(refreshed.tracks.map((t) => t.filename)).toEqual(['霓虹节拍.mp3', 'bull/新热曲.mp3']);
    expect(refreshed.tracks[1].mood).toBe('BULL');

    // Env var override vs explicit override check
    process.env.BGM_DIR = bgmDir;
    expect(resolveDefaultBgmDir()).toBe(path.resolve(bgmDir));
    expect(resolveDefaultBgmDir(root)).toBe(path.resolve(root));

    // Missing directory returns empty list gracefully
    const missing = scanBgmDirectory(path.join(root, 'does-not-exist'));
    expect(missing.tracks).toEqual([]);
  });

  it('strictly rejects path traversal, encoded dots, null bytes, absolute paths, prefix collisions, non-audio, and symlink escapes', () => {
    const root = makeTempRoot();
    const bgmDir = path.join(root, 'bgm');
    const siblingEvilDir = path.join(root, 'bgm-evil');

    writeFileTree(root, {
      'package.json': '{"secret":true}',
      'secret.mp3': Buffer.from('OUTSIDE-SECRET-MP3'),
      'bgm-evil/leak.mp3': Buffer.from('PREFIX-COLLISION-MP3'),
      'bgm/霓虹节拍(1).mp3': Buffer.from('VALID-ZH-MP3'),
      'bgm/bull/surge.mp3': Buffer.from('VALID-SUBFOLDER-MP3'),
      'bgm/notes.txt': 'not audio',
      'bgm/.hidden.mp3': Buffer.from('HIDDEN-MP3'),
    });

    // Create symlink escaping outside bgmDir AND internal symlink pointing to non-audio file
    fs.symlinkSync(path.join(root, 'secret.mp3'), path.join(bgmDir, 'escape_link.mp3'));
    fs.symlinkSync(path.join(bgmDir, 'notes.txt'), path.join(bgmDir, 'fake_audio_link.mp3'));
    fs.symlinkSync(siblingEvilDir, path.join(bgmDir, 'evil_dir_link'));

    const resolver = new BgmPathResolver(bgmDir);

    // Valid encoded & plain audio files resolve cleanly
    const validZh = resolver.resolve('%E9%9C%93%E8%99%B9%E8%8A%82%E6%8B%8D(1).mp3');
    expect(validZh).not.toBeNull();
    expect(validZh!.filename).toBe('霓虹节拍(1).mp3');
    expect(validZh!.contentType).toBe('audio/mpeg');

    const validSub = resolveSafeBgmFile(bgmDir, 'bull/surge.mp3');
    expect(validSub).not.toBeNull();
    expect(validSub!.relativePath).toBe('bull/surge.mp3');

    // All traversal / smuggling / escape payloads MUST return null
    const maliciousInputs = [
      '../package.json',
      '../secret.mp3',
      '../../etc/passwd',
      'bull/../../secret.mp3',
      '../bgm-evil/leak.mp3',
      '%2e%2e/secret.mp3',
      '%2e%2e/package.json',
      '%2e%2e%2fsecret.mp3',
      '%252e%252e/secret.mp3',
      '..%5csecret.mp3',
      '..\\secret.mp3',
      '霓虹节拍(1).mp3\0',
      '霓虹节拍(1).mp3\0.mp3',
      '霓虹节拍(1).mp3%00',
      '/etc/passwd',
      path.join(bgmDir, '霓虹节拍(1).mp3'),
      'C:\\Windows\\song.mp3',
      'notes.txt',
      '.hidden.mp3',
      'escape_link.mp3',
      'fake_audio_link.mp3',
      'evil_dir_link/leak.mp3',
      '%E0%A4%A.mp3', // malformed UTF-8 percent encoding
      '',
      '/',
      '//etc/passwd',
    ];

    for (const payload of maliciousInputs) {
      expect(resolveSafeBgmFile(bgmDir, payload), `Expected rejection for: ${payload}`).toBeNull();
    }

    // Symlink escapes must also be excluded from directory scan!
    const scanned = scanBgmDirectory(bgmDir);
    const scannedNames = scanned.tracks.map((t) => t.filename);
    expect(scannedNames).toEqual(['霓虹节拍(1).mp3', 'bull/surge.mp3']);
  });

  it('rotates tracks cleanly with anti-repeat shuffle bag and respects UP/DOWN moods', () => {
    const tracks = [
      { id: 'any1.mp3', name: 'any1', filename: 'any1.mp3', url: '/bgm/any1.mp3', sizeBytes: 10, mtimeMs: 1, mood: 'ANY' as const },
      { id: 'any2.mp3', name: 'any2', filename: 'any2.mp3', url: '/bgm/any2.mp3', sizeBytes: 10, mtimeMs: 1, mood: 'ANY' as const },
      { id: 'bull/up1.mp3', name: 'up1', filename: 'bull/up1.mp3', url: '/bgm/bull/up1.mp3', sizeBytes: 10, mtimeMs: 1, mood: 'BULL' as const },
      { id: 'bear/dn1.mp3', name: 'dn1', filename: 'bear/dn1.mp3', url: '/bgm/bear/dn1.mp3', sizeBytes: 10, mtimeMs: 1, mood: 'BEAR' as const },
    ];

    let seed = 42;
    const deterministicRng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };

    const picker = new BgmTrackPicker(deterministicRng);

    // 18 UP picks: NEVER picks BEAR track, NEVER repeats back-to-back, visits all 3 eligible tracks per cycle
    let prevId: string | null = null;
    const firstCycleUp = new Set<string>();
    for (let i = 0; i < 18; i++) {
      const picked = picker.pickNext(tracks, 'UP')!;
      expect(picked.mood).not.toBe('BEAR');
      expect(picked.id).not.toBe(prevId);
      if (i < 3) firstCycleUp.add(picked.id);
      prevId = picked.id;
    }
    expect(firstCycleUp.size).toBe(3);

    // DOWN picks: NEVER picks BULL track, NEVER repeats immediately after prevId
    const firstCycleDown = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const picked = picker.pickNext(tracks, 'DOWN')!;
      expect(picked.mood).not.toBe('BULL');
      expect(picked.id).not.toBe(prevId);
      if (i < 3) firstCycleDown.add(picked.id);
      prevId = picked.id;
    }
    expect(firstCycleDown.size).toBe(3);

    // Empty pool returns null cleanly
    expect(picker.pickNext([], 'UP')).toBeNull();
  });

  it('scans the repository /bgm directory cleanly (empty on fresh clone or populated locally) and ignores non-audio docs', () => {
    delete process.env.BGM_DIR;
    const defaultDir = resolveDefaultBgmDir();
    expect(path.basename(defaultDir)).toBe('bgm');

    const catalog = scanBgmDirectory(defaultDir);
    const validMimes = new Set(Object.values(BGM_AUDIO_MIME_TYPES));

    // README.md or any other non-audio docs must never be exposed as BGM tracks
    expect(catalog.tracks.some((t) => t.filename.toLowerCase().endsWith('.md'))).toBe(false);

    for (const track of catalog.tracks) {
      expect(['BULL', 'BEAR', 'ANY']).toContain(track.mood);
      expect(track.sizeBytes).toBeGreaterThan(0);
      expect(track.url.startsWith('/bgm/')).toBe(true);
      const resolved = resolveSafeBgmFile(defaultDir, track.url.slice('/bgm/'.length));
      expect(resolved).not.toBeNull();
      expect(validMimes.has(resolved!.contentType)).toBe(true);
    }

    // Deterministic fresh-clone verification: a bgm/ directory with only README.md returns 0 tracks cleanly
    const freshRoot = makeTempRoot();
    const freshBgmDir = path.join(freshRoot, 'bgm');
    writeFileTree(freshRoot, {
      'bgm/README.md': '# Local BGM directory\n',
    });
    const freshCatalog = scanBgmDirectory(freshBgmDir);
    expect(freshCatalog.tracks).toEqual([]);
    expect(resolveSafeBgmFile(freshBgmDir, 'README.md')).toBeNull();
  });

  it('serves live GET /api/bgm/list, GET /bgm/* (with Range & MIME headers), blocks traversal 404, and broadcasts POST /api/host/bgm over /ws/stage', async () => {
    const root = makeTempRoot();
    const bgmDir = path.join(root, 'bgm');
    const mp3Payload = Buffer.from('ID3-LIVE-BGM-STREAM-BYTES-0123456789');

    writeFileTree(root, {
      'outside_secret.mp3': Buffer.from('TOP-SECRET-OUTSIDE'),
      'bgm/霓虹节拍(1).mp3': mp3Payload,
      'bgm/bull/rally.wav': Buffer.from('RIFF-WAV-BYTES'),
      'bgm/bear/drop.ogg': Buffer.from('OggS-OGG-BYTES'),
      'bgm/track.m4a': Buffer.from('M4A-BYTES'),
      'bgm/track.aac': Buffer.from('AAC-BYTES'),
      'bgm/track.flac': Buffer.from('FLAC-BYTES'),
      'bgm/track.webm': Buffer.from('WEBM-BYTES'),
      'bgm/notes.txt': 'plain text should 404',
    });
    fs.symlinkSync(path.join(root, 'outside_secret.mp3'), path.join(bgmDir, 'symlink_escape.mp3'));

    const { baseUrl, wsBase, port } = await bootServer(bgmDir);

    // 1. GET /api/bgm/list
    const listResp = await fetch(`${baseUrl}/api/bgm/list`);
    expect(listResp.status).toBe(200);
    const listJson = (await listResp.json()) as { ok: boolean; data: BgmCatalogResponse };
    expect(listJson.ok).toBe(true);
    expect(listJson.data.tracks).toHaveLength(7);

    const zhTrack = listJson.data.tracks.find((t) => t.filename === '霓虹节拍(1).mp3')!;
    expect(zhTrack).toBeDefined();
    expect(zhTrack.url).toBe('/bgm/%E9%9C%93%E8%99%B9%E8%8A%82%E6%8B%8D(1).mp3');

    // 2. GET /bgm/<encoded Chinese file> full response + headers
    const audioResp = await fetch(`${baseUrl}${zhTrack.url}`);
    expect(audioResp.status).toBe(200);
    expect(audioResp.headers.get('content-type')).toBe('audio/mpeg');
    expect(audioResp.headers.get('accept-ranges')).toBe('bytes');
    expect(audioResp.headers.get('cache-control')).toBe('public, max-age=60');
    const bodyBuf = Buffer.from(await audioResp.arrayBuffer());
    expect(bodyBuf.equals(mp3Payload)).toBe(true);

    // 3. Range request (206 Partial Content) for HTML5 Audio / OBS CEF scrubbing
    const rangeResp = await fetch(`${baseUrl}${zhTrack.url}`, {
      headers: { Range: 'bytes=0-7' },
    });
    expect(rangeResp.status).toBe(206);
    expect(rangeResp.headers.get('accept-ranges')).toBe('bytes');
    expect(rangeResp.headers.get('content-range')).toBe(`bytes 0-7/${mp3Payload.length}`);
    const rangeBuf = Buffer.from(await rangeResp.arrayBuffer());
    expect(rangeBuf.equals(mp3Payload.subarray(0, 8))).toBe(true);

    // 4. Verify all 7 supported audio extensions return proper Content-Type
    const mimeExpectations: Array<[string, string]> = [
      ['/bgm/%E9%9C%93%E8%99%B9%E8%8A%82%E6%8B%8D(1).mp3', BGM_AUDIO_MIME_TYPES['.mp3']],
      ['/bgm/bull/rally.wav', BGM_AUDIO_MIME_TYPES['.wav']],
      ['/bgm/bear/drop.ogg', BGM_AUDIO_MIME_TYPES['.ogg']],
      ['/bgm/track.m4a', BGM_AUDIO_MIME_TYPES['.m4a']],
      ['/bgm/track.aac', BGM_AUDIO_MIME_TYPES['.aac']],
      ['/bgm/track.flac', BGM_AUDIO_MIME_TYPES['.flac']],
      ['/bgm/track.webm', BGM_AUDIO_MIME_TYPES['.webm']],
    ];
    for (const [urlPath, expectedMime] of mimeExpectations) {
      const resp = await fetch(`${baseUrl}${urlPath}`);
      expect(resp.status).toBe(200);
      expect(resp.headers.get('content-type')).toBe(expectedMime);
    }

    // 5. Security: unsafe & missing /bgm/* requests MUST return 404 and never leak outside files
    const blockedUrls = [
      '/bgm/%2e%2e/outside_secret.mp3',
      '/bgm/%2e%2e%2foutside_secret.mp3',
      '/bgm/%E9%9C%93%E8%99%B9%E8%8A%82%E6%8B%8D(1).mp3%00',
      '/bgm/notes.txt',
      '/bgm/missing.mp3',
      '/bgm/symlink_escape.mp3',
      '/bgm/%E0%A4%A.mp3',
    ];
    for (const badPath of blockedUrls) {
      const resp = await fetch(`${baseUrl}${badPath}`);
      expect(resp.status, `Expected 404 for ${badPath}`).toBe(404);
      const text = await resp.text();
      expect(text).not.toContain('TOP-SECRET-OUTSIDE');
      expect(text).not.toContain('plain text should 404');
    }

    // Raw TCP un-normalized `GET /bgm/../outside_secret.mp3` MUST also return 404
    const rawResp = await sendRawTcpRequest(
      port,
      'GET /bgm/../outside_secret.mp3 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'
    );
    expect(rawResp).toMatch(/^HTTP\/1\.1 404 /);
    expect(rawResp).not.toContain('TOP-SECRET-OUTSIDE');

    // 6. POST /api/host/bgm input validation + /ws/stage BGM_TRIGGER broadcast
    const badActionResp = await fetch(`${baseUrl}/api/host/bgm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'EXPLODE' }),
    });
    expect(badActionResp.status).toBe(400);

    const badTrackIdResp = await fetch(`${baseUrl}/api/host/bgm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'TRIGGER_UP', trackId: 12345 }),
    });
    expect(badTrackIdResp.status).toBe(400);

    const stageWs = new WebSocket(`${wsBase}/ws/stage`);
    sockets.push(stageWs);
    await waitForOpen(stageWs);

    // TRIGGER_UP
    const upEffectPromise = waitForMessage<ServerToClientMessage>(
      stageWs,
      (m) => m.type === 'stage:effect' && m.payload.type === 'BGM_TRIGGER'
    );
    const upResp = await fetch(`${baseUrl}/api/host/bgm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'TRIGGER_UP',
        trackId: zhTrack.id,
        reason: '导播上冲试播',
      }),
    });
    expect(upResp.status).toBe(200);
    const upJson = await upResp.json();
    expect(upJson).toEqual({
      ok: true,
      data: { action: 'TRIGGER_UP', tracksCount: 7 },
    });

    const upMsg = await upEffectPromise;
    expect(upMsg.type).toBe('stage:effect');
    const upFx = (upMsg as { type: 'stage:effect'; payload: StageEffectEvent }).payload;
    expect(upFx.type).toBe('BGM_TRIGGER');
    expect(upFx.side).toBe('LONG');
    expect(upFx.meta?.bgmAction).toBe('TRIGGER_UP');
    expect(upFx.meta?.trackId).toBe(zhTrack.id);
    expect(upFx.meta?.reason).toBe('导播上冲试播');
    expect(containsForbiddenStageText(upFx.title)).toBe(false);
    expect(containsForbiddenStageText(upFx.subtitle ?? '')).toBe(false);

    // TRIGGER_DOWN with forbidden reason -> reason is sanitized/guarded so zero forbidden text reaches stage!
    const downEffectPromise = waitForMessage<ServerToClientMessage>(
      stageWs,
      (m) =>
        m.type === 'stage:effect' &&
        m.payload.type === 'BGM_TRIGGER' &&
        m.payload.meta?.bgmAction === 'TRIGGER_DOWN'
    );
    const downResp = await fetch(`${baseUrl}/api/host/bgm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'TRIGGER_DOWN', reason: '导播空头砸盘试播' }),
    });
    expect(downResp.status).toBe(200);
    const downMsg = await downEffectPromise;
    const downFx = (downMsg as { type: 'stage:effect'; payload: StageEffectEvent }).payload;
    expect(downFx.side).toBe('SHORT');
    expect(downFx.meta?.bgmAction).toBe('TRIGGER_DOWN');
    expect(downFx.meta?.reason).toBeUndefined();
    expect(containsForbiddenStageText(downFx.title)).toBe(false);
    expect(containsForbiddenStageText(downFx.subtitle ?? '')).toBe(false);

    // STOP
    const stopEffectPromise = waitForMessage<ServerToClientMessage>(
      stageWs,
      (m) =>
        m.type === 'stage:effect' &&
        m.payload.type === 'BGM_TRIGGER' &&
        m.payload.meta?.bgmAction === 'STOP'
    );
    const stopResp = await fetch(`${baseUrl}/api/host/bgm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'STOP' }),
    });
    expect(stopResp.status).toBe(200);
    const stopMsg = await stopEffectPromise;
    const stopFx = (stopMsg as { type: 'stage:effect'; payload: StageEffectEvent }).payload;
    expect(stopFx.side).toBe('LONG');
    expect(stopFx.meta?.bgmAction).toBe('STOP');
    expect(containsForbiddenStageText(stopFx.title)).toBe(false);
    expect(containsForbiddenStageText(stopFx.subtitle ?? '')).toBe(false);
  });
});
