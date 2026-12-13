import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  BgmCatalogResponse,
  BgmTrackInfo,
  BgmTrackMood,
  BgmTriggerDirection,
} from '@livestock/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_BGM_CACHE_TTL_MS = 3_000;
export const DEFAULT_BGM_MAX_DEPTH = 2;

export const BGM_AUDIO_MIME_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
});

const BULL_SUBFOLDER_NAMES = new Set(['bull', 'up', '涨', '多']);
const BEAR_SUBFOLDER_NAMES = new Set(['bear', 'down', '跌', '空']);

const BULL_FILENAME_RE = /bull|surge|pump|暴涨|拉升|起飞|多头/i;
const BEAR_FILENAME_RE = /bear|crash|dump|暴跌|砸盘|跳水|空头/i;

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const ENCODED_DANGEROUS_RE = /%00|%2f|%5c/i;
const ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c|%00/i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;
const MAX_REL_PATH_LENGTH = 1024;

export interface ResolvedBgmFile {
  absolutePath: string;
  /** Normalized POSIX relative path inside bgmDir, e.g. 'bull/霓虹节拍.mp3' */
  relativePath: string;
  /** Basename of the audio file, e.g. '霓虹节拍.mp3' */
  filename: string;
  contentType: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface ResolveSafeBgmOptions {
  /** Maximum subfolder nesting depth allowed (default 2: bgm/, bgm/a/, bgm/a/b/) */
  maxDepth?: number;
  /** Verify the file exists on disk and resolve symlinks via realpathSync (default true) */
  checkExists?: boolean;
}

export interface BgmCatalogOptions {
  bgmDir?: string;
  cacheTtlMs?: number;
  maxDepth?: number;
  nowFn?: () => number;
}

export function resolveDefaultBgmDir(overrideDir?: string): string {
  if (typeof overrideDir === 'string' && overrideDir.trim().length > 0) {
    return path.resolve(overrideDir.trim());
  }
  const envDir = process.env.BGM_DIR;
  if (typeof envDir === 'string' && envDir.trim().length > 0) {
    return path.resolve(envDir.trim());
  }
  return path.resolve(__dirname, '../../bgm');
}

export function getAudioContentType(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  return BGM_AUDIO_MIME_TYPES[ext] ?? null;
}

export function isSupportedAudioExtension(filePath: string): boolean {
  return getAudioContentType(filePath) !== null;
}

export function encodeBgmUrl(segments: readonly string[]): string {
  return `/bgm/${segments.map((seg) => encodeURIComponent(seg)).join('/')}`;
}

export function inferBgmTrackMood(relativeSegments: readonly string[]): BgmTrackMood {
  const folderSegments = relativeSegments.slice(0, -1);
  for (const folder of folderSegments) {
    const normalized = folder.trim().toLowerCase();
    if (BULL_SUBFOLDER_NAMES.has(normalized)) return 'BULL';
    if (BEAR_SUBFOLDER_NAMES.has(normalized)) return 'BEAR';
  }

  const basename = relativeSegments[relativeSegments.length - 1] ?? '';
  if (BULL_FILENAME_RE.test(basename)) return 'BULL';
  if (BEAR_FILENAME_RE.test(basename)) return 'BEAR';
  return 'ANY';
}

function isStrictlyInsideDir(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  if (
    !rel ||
    rel === '.' ||
    rel === '..' ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    return false;
  }
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
  return targetPath.startsWith(rootPrefix);
}

/**
 * Pure, security-hardened path resolver for BGM audio files.
 * Strictly blocks `..`, encoded traversal (`%2e%2e`, `%252e`), null bytes (`\0`, `%00`),
 * absolute paths, backslashes, hidden dotfiles (`.*`), non-audio extensions,
 * prefix-collision escapes (`/bgm-evil`), and symlink escapes outside `bgmDir`.
 */
export function resolveSafeBgmFile(
  bgmDir: string,
  relPath: string,
  options: ResolveSafeBgmOptions = {}
): ResolvedBgmFile | null {
  if (typeof bgmDir !== 'string' || bgmDir.trim().length === 0) return null;
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > MAX_REL_PATH_LENGTH) {
    return null;
  }

  // Reject raw control chars, null bytes, backslashes, encoded separators/nulls, and absolute paths
  if (
    CONTROL_CHAR_RE.test(relPath) ||
    relPath.includes('\\') ||
    ENCODED_DANGEROUS_RE.test(relPath) ||
    relPath.startsWith('/') ||
    WINDOWS_DRIVE_RE.test(relPath) ||
    path.isAbsolute(relPath)
  ) {
    return null;
  }

  const maxDepth = options.maxDepth ?? DEFAULT_BGM_MAX_DEPTH;
  const rawSegments = relPath.split('/');
  if (rawSegments.length === 0 || rawSegments.length > maxDepth + 1) {
    return null;
  }

  const decodedSegments: string[] = [];
  for (const rawSeg of rawSegments) {
    if (!rawSeg) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSeg);
    } catch {
      return null;
    }

    if (
      !decoded ||
      CONTROL_CHAR_RE.test(decoded) ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.startsWith('.') ||
      WINDOWS_DRIVE_RE.test(decoded) ||
      ENCODED_TRAVERSAL_RE.test(decoded)
    ) {
      return null;
    }
    decodedSegments.push(decoded);
  }

  const filename = decodedSegments[decodedSegments.length - 1];
  const contentType = getAudioContentType(filename);
  if (!contentType) return null;

  const resolvedRoot = path.resolve(bgmDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...decodedSegments);
  if (!isStrictlyInsideDir(resolvedRoot, resolvedTarget)) {
    return null;
  }

  const checkExists = options.checkExists ?? true;
  if (!checkExists) {
    return {
      absolutePath: resolvedTarget,
      relativePath: decodedSegments.join('/'),
      filename,
      contentType,
      sizeBytes: 0,
      mtimeMs: 0,
    };
  }

  let realRoot: string;
  let realTarget: string;
  let stat: fs.Stats;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
    realTarget = fs.realpathSync(resolvedTarget);
    stat = fs.statSync(realTarget);
  } catch {
    return null;
  }

  if (!isStrictlyInsideDir(realRoot, realTarget)) {
    return null;
  }
  if (!stat.isFile()) {
    return null;
  }
  // Prevent an internal symlink like `bgm/fake.mp3 -> bgm/notes.txt` from serving non-audio data
  if (!isSupportedAudioExtension(realTarget)) {
    return null;
  }

  return {
    absolutePath: realTarget,
    relativePath: decodedSegments.join('/'),
    filename,
    contentType,
    sizeBytes: stat.size,
    mtimeMs: Math.round(stat.mtimeMs),
  };
}

export class BgmPathResolver {
  readonly bgmDir: string;
  private readonly maxDepth: number;

  constructor(bgmDir: string, maxDepth = DEFAULT_BGM_MAX_DEPTH) {
    this.bgmDir = path.resolve(bgmDir);
    this.maxDepth = maxDepth;
  }

  resolve(relPath: string, options?: ResolveSafeBgmOptions): ResolvedBgmFile | null {
    return resolveSafeBgmFile(this.bgmDir, relPath, {
      maxDepth: this.maxDepth,
      ...options,
    });
  }
}

export function scanBgmDirectory(
  bgmDir: string,
  options: { maxDepth?: number; now?: number } = {}
): BgmCatalogResponse {
  const resolvedRoot = path.resolve(bgmDir);
  const scannedAt = options.now ?? Date.now();
  const maxDepth = options.maxDepth ?? DEFAULT_BGM_MAX_DEPTH;

  let realRoot: string;
  let rootStat: fs.Stats;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
    rootStat = fs.statSync(realRoot);
  } catch {
    return { tracks: [], directory: resolvedRoot, scannedAt };
  }

  if (!rootStat.isDirectory()) {
    return { tracks: [], directory: resolvedRoot, scannedAt };
  }

  const tracks: BgmTrackInfo[] = [];
  const visitedDirs = new Set<string>([realRoot]);

  const walk = (currentDir: string, relSegments: string[], depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith('.')) {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      let realEntryPath: string;
      let stat: fs.Stats;
      try {
        realEntryPath = fs.realpathSync(fullPath);
        stat = fs.statSync(realEntryPath);
      } catch {
        continue;
      }

      if (!isStrictlyInsideDir(realRoot, realEntryPath)) {
        continue;
      }

      if (stat.isDirectory()) {
        if (depth < maxDepth && !visitedDirs.has(realEntryPath)) {
          visitedDirs.add(realEntryPath);
          walk(realEntryPath, [...relSegments, entry.name], depth + 1);
        }
        continue;
      }

      if (!stat.isFile()) continue;
      if (!isSupportedAudioExtension(entry.name) || !isSupportedAudioExtension(realEntryPath)) {
        continue;
      }

      const segments = [...relSegments, entry.name];
      const relPosix = segments.join('/');
      const ext = path.extname(entry.name);
      const displayName = entry.name.slice(0, entry.name.length - ext.length) || entry.name;

      tracks.push({
        id: relPosix,
        name: displayName,
        filename: relPosix,
        url: encodeBgmUrl(segments),
        sizeBytes: stat.size,
        mtimeMs: Math.round(stat.mtimeMs),
        mood: inferBgmTrackMood(segments),
      });
    }
  };

  walk(realRoot, [], 0);

  tracks.sort(
    (a, b) =>
      a.filename.localeCompare(b.filename, 'zh-CN', { numeric: true, sensitivity: 'base' }) ||
      a.filename.localeCompare(b.filename)
  );

  return {
    tracks,
    directory: resolvedRoot,
    scannedAt,
  };
}

export class BgmCatalog {
  readonly bgmDir: string;
  private readonly cacheTtlMs: number;
  private readonly maxDepth: number;
  private readonly nowFn: () => number;
  private readonly pathResolver: BgmPathResolver;
  private cached: BgmCatalogResponse | null = null;
  private cachedAt = 0;
  private inFlightRefresh: Promise<BgmCatalogResponse> | null = null;

  constructor(options: BgmCatalogOptions = {}) {
    this.bgmDir = resolveDefaultBgmDir(options.bgmDir);
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_BGM_CACHE_TTL_MS;
    this.maxDepth = options.maxDepth ?? DEFAULT_BGM_MAX_DEPTH;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.pathResolver = new BgmPathResolver(this.bgmDir, this.maxDepth);
  }

  getDirectory(): string {
    return this.bgmDir;
  }

  getMaxDepth(): number {
    return this.maxDepth;
  }

  invalidateCache(): void {
    this.cached = null;
    this.cachedAt = 0;
  }

  /**
   * Returns a safe clone of the currently cached catalog without performing disk I/O,
   * or `null` if no scan has completed yet.
   */
  getCachedCatalog(): BgmCatalogResponse | null {
    if (!this.cached) return null;
    return {
      directory: this.cached.directory,
      scannedAt: this.cached.scannedAt,
      tracks: this.cached.tracks.map((track) => ({ ...track })),
    };
  }

  /**
   * Applies a pre-scanned catalog produced asynchronously on a worker OS thread so periodic
   * BGM rescans never stall the main game-loop thread on disk `readdir`/`stat` I/O.
   */
  applyScannedCatalog(catalog: BgmCatalogResponse, now = this.nowFn()): BgmCatalogResponse {
    const stored: BgmCatalogResponse = {
      directory: catalog.directory,
      scannedAt: catalog.scannedAt,
      tracks: catalog.tracks.map((track) => ({ ...track })),
    };
    this.cached = stored;
    this.cachedAt = now;
    return {
      directory: stored.directory,
      scannedAt: stored.scannedAt,
      tracks: stored.tracks.map((track) => ({ ...track })),
    };
  }

  /**
   * Non-blocking catalog lookup using an off-thread worker scanner whenever the TTL cache
   * is empty or expired. Deduplicates concurrent in-flight scans cleanly.
   */
  async getCatalogAsync(
    scanner: (bgmDir: string, maxDepth: number, now: number) => Promise<BgmCatalogResponse>,
    now = this.nowFn()
  ): Promise<BgmCatalogResponse> {
    if (this.cached && now >= this.cachedAt && now - this.cachedAt < this.cacheTtlMs) {
      return {
        directory: this.cached.directory,
        scannedAt: this.cached.scannedAt,
        tracks: this.cached.tracks.map((track) => ({ ...track })),
      };
    }
    if (!this.inFlightRefresh) {
      this.inFlightRefresh = scanner(this.bgmDir, this.maxDepth, now)
        .then((fresh) => this.applyScannedCatalog(fresh, this.nowFn()))
        .finally(() => {
          this.inFlightRefresh = null;
        });
    }
    return this.inFlightRefresh;
  }

  getCatalog(now = this.nowFn()): BgmCatalogResponse {
    if (this.cached && now >= this.cachedAt && now - this.cachedAt < this.cacheTtlMs) {
      return {
        directory: this.cached.directory,
        scannedAt: this.cached.scannedAt,
        tracks: this.cached.tracks.map((track) => ({ ...track })),
      };
    }
    return this.refresh(now);
  }

  refresh(now = this.nowFn()): BgmCatalogResponse {
    const fresh = scanBgmDirectory(this.bgmDir, { maxDepth: this.maxDepth, now });
    this.cached = fresh;
    this.cachedAt = now;
    return {
      directory: fresh.directory,
      scannedAt: fresh.scannedAt,
      tracks: fresh.tracks.map((track) => ({ ...track })),
    };
  }

  getTrackById(trackId: string, now = this.nowFn()): BgmTrackInfo | undefined {
    const catalog = this.getCatalog(now);
    return catalog.tracks.find((t) => t.id === trackId || t.filename === trackId);
  }

  resolveFile(relPath: string): ResolvedBgmFile | null {
    return this.pathResolver.resolve(relPath);
  }
}

export function filterTracksForDirection(
  tracks: readonly BgmTrackInfo[],
  direction: BgmTriggerDirection
): BgmTrackInfo[] {
  const targetMood: BgmTrackMood = direction === 'UP' ? 'BULL' : 'BEAR';
  const eligible = tracks.filter((track) => track.mood === targetMood || track.mood === 'ANY');
  return eligible.length > 0 ? eligible : [...tracks];
}

/**
 * Scalable Fisher-Yates shuffle-bag anti-repeat BGM selector.
 * Guarantees every eligible track plays once per cycle, never repeats back-to-back
 * across cycle boundaries when >= 2 tracks exist, and seamlessly integrates newly
 * hot-dropped tracks on the next pick.
 */
export class BgmTrackPicker {
  private readonly rng: () => number;
  private readonly bags: Record<BgmTriggerDirection, string[]> = { UP: [], DOWN: [] };
  private readonly knownByDirection: Record<BgmTriggerDirection, Set<string>> = {
    UP: new Set(),
    DOWN: new Set(),
  };
  private lastPlayedId: string | null = null;

  constructor(rng: () => number = Math.random) {
    this.rng = rng;
  }

  reset(): void {
    this.bags.UP = [];
    this.bags.DOWN = [];
    this.knownByDirection.UP.clear();
    this.knownByDirection.DOWN.clear();
    this.lastPlayedId = null;
  }

  getLastPlayedId(): string | null {
    return this.lastPlayedId;
  }

  pickNext(tracks: readonly BgmTrackInfo[], direction: BgmTriggerDirection): BgmTrackInfo | null {
    const pool = filterTracksForDirection(tracks, direction);
    if (pool.length === 0) return null;
    if (pool.length === 1) {
      this.lastPlayedId = pool[0].id;
      return pool[0];
    }

    const poolMap = new Map<string, BgmTrackInfo>();
    for (const track of pool) {
      poolMap.set(track.id, track);
    }

    const bag = this.bags[direction];
    const known = this.knownByDirection[direction];

    // Prune tracks that were removed from disk
    for (let i = bag.length - 1; i >= 0; i--) {
      if (!poolMap.has(bag[i])) {
        bag.splice(i, 1);
      }
    }
    for (const id of Array.from(known)) {
      if (!poolMap.has(id)) {
        known.delete(id);
      }
    }

    // Seamlessly inject newly hot-dropped tracks into the active bag
    if (bag.length > 0) {
      for (const track of pool) {
        if (!known.has(track.id)) {
          known.add(track.id);
          const insertIdx = Math.floor(this.rng() * (bag.length + 1));
          bag.splice(insertIdx, 0, track.id);
        }
      }
    }

    // Refill with a fresh Fisher-Yates shuffle when bag is exhausted
    if (bag.length === 0) {
      const ids = pool.map((t) => t.id);
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        const tmp = ids[i];
        ids[i] = ids[j];
        ids[j] = tmp;
      }
      // Prevent back-to-back repeat across cycle boundaries (next pick is bag[bag.length - 1])
      if (this.lastPlayedId !== null && ids.length > 1 && ids[ids.length - 1] === this.lastPlayedId) {
        const swapIdx = Math.floor(this.rng() * (ids.length - 1));
        const tmp = ids[ids.length - 1];
        ids[ids.length - 1] = ids[swapIdx];
        ids[swapIdx] = tmp;
      }
      bag.push(...ids);
      known.clear();
      for (const id of ids) known.add(id);
    } else if (
      this.lastPlayedId !== null &&
      bag.length > 1 &&
      bag[bag.length - 1] === this.lastPlayedId
    ) {
      // Avoid repeating the immediately preceding track (e.g., when switching UP <-> DOWN)
      const swapIdx = bag.findIndex((id) => id !== this.lastPlayedId);
      if (swapIdx >= 0) {
        const tmp = bag[bag.length - 1];
        bag[bag.length - 1] = bag[swapIdx];
        bag[swapIdx] = tmp;
      }
    }

    const nextId = bag.pop()!;
    this.lastPlayedId = nextId;
    return poolMap.get(nextId) ?? pool[0];
  }
}
