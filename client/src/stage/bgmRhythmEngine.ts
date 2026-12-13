import {
  ECONOMY,
  type BgmCatalogResponse,
  type BgmTrackInfo,
  type BgmTriggerDirection,
  type GameStateSnapshot,
} from '@livestock/shared';

export const BGM_CATALOG_POLL_INTERVAL_MS = 30_000;
export const BGM_POST_PLAY_COOLDOWN_MS = 35_000;
export const BGM_MAJOR_LIMIT_OVERRIDE_MIN_PLAYED_MS = 8_000;
export const BGM_VELOCITY_WINDOW_MS = 10_000;
export const BGM_MAX_DECODED_BUFFERS = 16;
export const BGM_DEFAULT_GAIN = 0.56;
export const BGM_FADE_IN_SEC = 0.06;
export const BGM_FADE_OUT_SEC = 0.12;
export const BGM_ANALYSER_FFT_SIZE = 256;
export const BGM_ANALYSER_SMOOTHING = 0.25;
export const BGM_ANALYSER_MIN_DECIBELS = -85;
export const BGM_ANALYSER_MAX_DECIBELS = -10;
export const BGM_KICK_MIN_INTERVAL_MS = 310;
export const BGM_KICK_DECAY_RATE = 9.5;
export const BGM_MOOD_MATCH_WEIGHT = 2.5;

const WIDE_LIMIT_MILESTONES = [8, 14, 20] as const;
const WIDE_LIMIT_HYSTERESIS_PTS = 2.8;
const WIDE_LIMIT_VELOCITY_PTS = 5.5;

const STANDARD_LIMIT_MILESTONES = [4.5, 7.5, 10.0] as const;
const STANDARD_LIMIT_HYSTERESIS_PTS = 1.6;
const STANDARD_LIMIT_VELOCITY_PTS = 3.2;

const BASS_HISTORY_LEN = 36;
const BASS_ONSET_BINS = 8;
const FLUX_HISTORY_LEN = 48;
const BEAT_INTERVAL_HISTORY_LEN = 8;
const DEFAULT_BEAT_PERIOD_MS = 460;
const SAMPLE_MIN_STEP_MS = 8;
const CLOCK_RESET_BACKWARD_THRESHOLD_MS = 5_000;

/** Log-spaced 8-band FFT bin ranges for fftSize=256 (128 frequency bins, ~187.5Hz/bin @ 48kHz) */
const EQUALIZER_BAND_RANGES: readonly (readonly [number, number])[] = [
  [0, 0],
  [1, 2],
  [3, 4],
  [5, 7],
  [8, 12],
  [13, 20],
  [21, 34],
  [35, 58],
] as const;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const r = rng();
    const safeR = Number.isFinite(r) ? Math.max(0, Math.min(0.999999999, r)) : 0;
    const j = Math.floor(safeR * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

/* ============================================================================
 * A. Scalable Anti-Repeat BGM Selector (3 -> 200+ Tracks)
 * ============================================================================ */

export interface BgmCatalogUpdateSummary {
  added: BgmTrackInfo[];
  removedIds: string[];
  total: number;
}

/**
 * Scalable anti-repeat BGM track selector:
 * - Fisher-Yates shuffled rotation bags + recent-play LRU window
 *   (`recentWindow = Math.min(tracks.length - 1, Math.max(1, Math.floor(tracks.length * 0.45)))`)
 * - Zero back-to-back repeats whenever `tracks.length >= 2`
 * - Fair full-library rotation from 3 to 200+ tracks
 * - 2.5× mood weighting (`BULL` on `UP`, `BEAR` on `DOWN`) vs `ANY`, strictly excluding
 *   opposite-only mood tracks unless no compatible tracks exist
 * - Automatically prioritizes newly hot-dropped files to the front of the next cycle
 */
export class ScalableBgmSelector {
  private readonly rng: () => number;
  private tracks: BgmTrackInfo[] = [];
  private trackById = new Map<string, BgmTrackInfo>();
  private knownIds = new Set<string>();
  private hasSeededCatalog = false;
  private priorityNewIds: string[] = [];

  private recentIds: string[] = [];
  private lastPlayedId: string | null = null;

  private bags: Record<
    BgmTriggerDirection,
    { matched: string[]; any: string[]; fallback: string[] }
  > = {
    UP: { matched: [], any: [], fallback: [] },
    DOWN: { matched: [], any: [], fallback: [] },
  };

  constructor(initialTracks: readonly BgmTrackInfo[] = [], rng: () => number = Math.random) {
    this.rng = rng;
    if (initialTracks.length > 0) {
      this.updateTracks(initialTracks);
    }
  }

  public getTracks(): readonly BgmTrackInfo[] {
    return this.tracks;
  }

  public getRecentHistory(): readonly string[] {
    return this.recentIds;
  }

  public reset(): void {
    this.recentIds = [];
    this.lastPlayedId = null;
    this.priorityNewIds = [];
    this.bags.UP = { matched: [], any: [], fallback: [] };
    this.bags.DOWN = { matched: [], any: [], fallback: [] };
  }

  public updateTracks(nextTracks: readonly BgmTrackInfo[]): BgmCatalogUpdateSummary {
    const deduped: BgmTrackInfo[] = [];
    const nextById = new Map<string, BgmTrackInfo>();

    for (const track of nextTracks) {
      if (!track || !track.id || nextById.has(track.id)) continue;
      nextById.set(track.id, track);
      deduped.push(track);
    }

    const removedIds: string[] = [];
    for (const oldId of this.trackById.keys()) {
      if (!nextById.has(oldId)) {
        removedIds.push(oldId);
        this.knownIds.delete(oldId);
      }
    }

    const added: BgmTrackInfo[] = [];
    for (const track of deduped) {
      if (!this.knownIds.has(track.id)) {
        this.knownIds.add(track.id);
        if (this.hasSeededCatalog) {
          added.push(track);
          if (!this.priorityNewIds.includes(track.id)) {
            this.priorityNewIds.push(track.id);
          }
        }
      }
    }

    if (deduped.length > 0) {
      this.hasSeededCatalog = true;
    }

    this.tracks = deduped;
    this.trackById = nextById;

    // Prune deleted tracks from active bags, priority queue, and recent window
    const isAlive = (id: string) => nextById.has(id);
    this.priorityNewIds = this.priorityNewIds.filter(isAlive);
    this.recentIds = this.recentIds.filter(isAlive);
    if (this.lastPlayedId && !nextById.has(this.lastPlayedId)) {
      this.lastPlayedId = null;
    }

    for (const dir of ['UP', 'DOWN'] as const) {
      this.bags[dir].matched = this.bags[dir].matched.filter(isAlive);
      this.bags[dir].any = this.bags[dir].any.filter(isAlive);
      this.bags[dir].fallback = this.bags[dir].fallback.filter(isAlive);
    }

    // If new tracks were added and bags already have items, ensure new tracks are also
    // represented in the live cycle (priorityNewIds bumps them to the very front).
    return { added, removedIds, total: deduped.length };
  }

  public pickNext(direction: BgmTriggerDirection, preferredTrackId?: string): BgmTrackInfo | null {
    if (this.tracks.length === 0) return null;

    if (preferredTrackId) {
      const explicit =
        this.trackById.get(preferredTrackId) ??
        this.tracks.find((t) => t.filename === preferredTrackId || t.name === preferredTrackId);
      if (explicit) {
        this.consumeTrackFromQueues(explicit.id);
        this.recordPlayed(explicit.id, this.tracks.length);
        return explicit;
      }
    }

    const targetMood = direction === 'UP' ? 'BULL' : 'BEAR';
    const matchedPool: BgmTrackInfo[] = [];
    const anyPool: BgmTrackInfo[] = [];

    for (const track of this.tracks) {
      if (track.mood === targetMood) {
        matchedPool.push(track);
      } else if (track.mood === 'ANY') {
        anyPool.push(track);
      }
    }

    const compatibleCount = matchedPool.length + anyPool.length;
    const usingFallback = compatibleCount === 0;
    const eligiblePool = usingFallback ? this.tracks : [...matchedPool, ...anyPool];
    const eligibleCount = eligiblePool.length;

    if (eligibleCount === 0) return null;
    if (eligibleCount === 1) {
      const only = eligiblePool[0];
      this.consumeTrackFromQueues(only.id);
      this.recordPlayed(only.id, eligibleCount);
      return only;
    }

    const eligibleIdSet = new Set(eligiblePool.map((t) => t.id));
    const recentWindow = this.computeRecentWindow(eligibleCount);
    const recentSet = this.buildRecentSet(recentWindow);

    // 1. Prioritize newly hot-dropped tracks right at the front of the next cycle
    if (this.priorityNewIds.length > 0) {
      // Prefer mood-matched newly dropped tracks over ANY newly dropped tracks
      let chosenIdx = -1;
      for (let i = 0; i < this.priorityNewIds.length; i++) {
        const candId = this.priorityNewIds[i];
        if (!eligibleIdSet.has(candId) || candId === this.lastPlayedId) continue;
        const track = this.trackById.get(candId);
        if (track && track.mood === targetMood) {
          chosenIdx = i;
          break;
        }
        if (chosenIdx === -1) {
          chosenIdx = i;
        }
      }
      if (chosenIdx >= 0) {
        const [pickedId] = this.priorityNewIds.splice(chosenIdx, 1);
        const picked = this.trackById.get(pickedId);
        if (picked) {
          this.consumeTrackFromQueues(picked.id);
          this.recordPlayed(picked.id, eligibleCount);
          return picked;
        }
      }
    }

    // 2. Fallback mode when ONLY opposite-mood tracks exist
    if (usingFallback) {
      const pickedId = this.drawFromSubBag(
        this.bags[direction].fallback,
        eligiblePool,
        recentSet,
        recentWindow
      );
      if (pickedId) {
        const picked = this.trackById.get(pickedId);
        if (picked) {
          this.recordPlayed(picked.id, eligibleCount);
          return picked;
        }
      }
      return null;
    }

    // 3. Standard compatible mode: 2.5× mood weighting + fair Fisher-Yates sub-bag rotation + LRU window
    const hasMatched = matchedPool.length > 0;
    const hasAny = anyPool.length > 0;

    let preferMatched = false;
    if (hasMatched && hasAny) {
      const matchedWeight = matchedPool.length * BGM_MOOD_MATCH_WEIGHT;
      const anyWeight = anyPool.length;
      const roll = this.rng();
      const safeRoll = Number.isFinite(roll) ? Math.max(0, Math.min(0.999999999, roll)) : 0;
      preferMatched = safeRoll < matchedWeight / (matchedWeight + anyWeight);
    } else {
      preferMatched = hasMatched;
    }

    const primaryBag = preferMatched ? this.bags[direction].matched : this.bags[direction].any;
    const primaryPool = preferMatched ? matchedPool : anyPool;
    const secondaryBag = preferMatched ? this.bags[direction].any : this.bags[direction].matched;
    const secondaryPool = preferMatched ? anyPool : matchedPool;

    // Enforce global LRU recentWindow when possible, relaxing only down to sub-pool's own
    // anti-repeat window (and always forbidding back-to-back lastPlayedId) so a small
    // mood-matched subset retains its 2.5× weight cleanly.
    const primarySubWindow =
      primaryPool.length > 1 ? this.computeRecentWindow(primaryPool.length) : 1;
    let pickedId = this.drawFromSubBag(
      primaryBag,
      primaryPool,
      recentSet,
      Math.min(recentWindow, primarySubWindow),
      true
    );

    if (!pickedId && secondaryPool.length > 0) {
      const secondarySubWindow =
        secondaryPool.length > 1 ? this.computeRecentWindow(secondaryPool.length) : 1;
      pickedId = this.drawFromSubBag(
        secondaryBag,
        secondaryPool,
        recentSet,
        Math.min(recentWindow, secondarySubWindow),
        true
      );
    }

    if (!pickedId) {
      // Final safety fallback: pick any eligible track != lastPlayedId
      const fallbackTrack =
        eligiblePool.find((t) => t.id !== this.lastPlayedId) ?? eligiblePool[0];
      pickedId = fallbackTrack.id;
    }

    const picked = this.trackById.get(pickedId) ?? eligiblePool[0];
    this.recordPlayed(picked.id, eligibleCount);
    return picked;
  }

  private computeRecentWindow(poolSize: number): number {
    if (poolSize <= 1) return 0;
    return Math.min(poolSize - 1, Math.max(1, Math.floor(poolSize * 0.45)));
  }

  private buildRecentSet(windowSize: number): Set<string> {
    if (windowSize <= 0 || this.recentIds.length === 0) return new Set();
    const start = Math.max(0, this.recentIds.length - windowSize);
    return new Set(this.recentIds.slice(start));
  }

  private drawFromSubBag(
    bag: string[],
    pool: readonly BgmTrackInfo[],
    globalRecentSet: ReadonlySet<string>,
    subRecentWindow: number,
    forbidLastPlayed = true
  ): string | null {
    if (pool.length === 0) return null;

    const refillBag = () => {
      const fresh = pool.map((t) => t.id);
      shuffleInPlace(fresh, this.rng);
      // Avoid placing a recently played track right at the front of the fresh cycle
      if (fresh.length > 1 && globalRecentSet.has(fresh[0])) {
        const swapIdx = fresh.findIndex((id) => !globalRecentSet.has(id));
        if (swapIdx > 0) {
          const tmp = fresh[0];
          fresh[0] = fresh[swapIdx];
          fresh[swapIdx] = tmp;
        } else if (fresh[0] === this.lastPlayedId) {
          const altIdx = fresh.findIndex((id) => id !== this.lastPlayedId);
          if (altIdx > 0) {
            const tmp = fresh[0];
            fresh[0] = fresh[altIdx];
            fresh[altIdx] = tmp;
          }
        }
      }
      bag.length = 0;
      bag.push(...fresh);
    };

    if (bag.length === 0) {
      refillBag();
    }

    // Pass 1: pick earliest track in bag NOT in global LRU recentSet (and != lastPlayedId)
    let idx = bag.findIndex(
      (id) => !globalRecentSet.has(id) && (!forbidLastPlayed || id !== this.lastPlayedId)
    );
    if (idx >= 0) {
      return bag.splice(idx, 1)[0];
    }

    // Pass 2: if all remaining entries in this bag are in globalRecentSet, check sub-pool window
    const subRecentSet = this.buildRecentSet(subRecentWindow);
    idx = bag.findIndex(
      (id) => !subRecentSet.has(id) && (!forbidLastPlayed || id !== this.lastPlayedId)
    );
    if (idx >= 0) {
      return bag.splice(idx, 1)[0];
    }

    // Pass 3: refill if bag had shrunk below full pool (so tracks already completed earlier can cycle)
    if (bag.length < pool.length) {
      const remainingSet = new Set(bag);
      const rest = pool.filter((t) => !remainingSet.has(t.id)).map((t) => t.id);
      shuffleInPlace(rest, this.rng);
      bag.push(...rest);

      idx = bag.findIndex(
        (id) => !globalRecentSet.has(id) && (!forbidLastPlayed || id !== this.lastPlayedId)
      );
      if (idx >= 0) {
        return bag.splice(idx, 1)[0];
      }
      idx = bag.findIndex(
        (id) => !subRecentSet.has(id) && (!forbidLastPlayed || id !== this.lastPlayedId)
      );
      if (idx >= 0) {
        return bag.splice(idx, 1)[0];
      }
    }

    // Pass 4: any track != lastPlayedId
    idx = bag.findIndex((id) => !forbidLastPlayed || id !== this.lastPlayedId);
    if (idx >= 0) {
      return bag.splice(idx, 1)[0];
    }

    return null;
  }

  private consumeTrackFromQueues(trackId: string): void {
    const pIdx = this.priorityNewIds.indexOf(trackId);
    if (pIdx >= 0) this.priorityNewIds.splice(pIdx, 1);

    for (const dir of ['UP', 'DOWN'] as const) {
      for (const list of [this.bags[dir].matched, this.bags[dir].any, this.bags[dir].fallback]) {
        const idx = list.indexOf(trackId);
        if (idx >= 0) list.splice(idx, 1);
      }
    }
  }

  private recordPlayed(trackId: string, maxHistoryRef: number): void {
    this.lastPlayedId = trackId;
    this.recentIds.push(trackId);
    const maxLen = Math.max(8, Math.min(256, maxHistoryRef));
    if (this.recentIds.length > maxLen) {
      this.recentIds.splice(0, this.recentIds.length - maxLen);
    }
  }
}

/* ============================================================================
 * B. Rigorous Dual-Condition Breakout Trigger Detector
 * ============================================================================ */

export interface BgmPlaybackLockState {
  playing: boolean;
  /** Elapsed milliseconds since the currently playing BGM started */
  playedMs: number;
  /** Elapsed milliseconds since the last BGM finished (Infinity if none ended yet) */
  msSinceEnded: number;
}

export interface BgmBreakoutEvent {
  direction: BgmTriggerDirection;
  kind: 'MILESTONE' | 'VELOCITY';
  deltaPts: number;
  thresholdPts: number;
  isMajorLimit: boolean;
  label: string;
}

interface PriceSamplePoint {
  ts: number;
  price: number;
}

export const IDLE_PLAYBACK_LOCK: Readonly<BgmPlaybackLockState> = Object.freeze({
  playing: false,
  playedMs: 0,
  msSinceEnded: Number.POSITIVE_INFINITY,
});

/**
 * Returns true only when at least one trader is actively positioned or has
 * placed buy/sell orders in the current flow window. Spectators sitting in CASH
 * do not count as active trading, so idle rooms stay completely silent.
 */
export function hasActiveBgmTradingActivity(snapshot: GameStateSnapshot): boolean {
  const activePositioned =
    (snapshot.orderFlow?.activeBuyers ?? 0) +
    (snapshot.orderFlow?.activeSellers ?? 0) +
    (snapshot.sentiment?.bullCount ?? 0) +
    (snapshot.sentiment?.bearCount ?? 0);
  const recentOrders10s =
    (snapshot.orderFlow?.buyOrderCount10s ?? 0) +
    (snapshot.orderFlow?.sellOrderCount10s ?? 0);
  const windowPower =
    (snapshot.orderFlow?.windowBuyPower ?? 0) +
    (snapshot.orderFlow?.windowSellPower ?? 0);
  return activePositioned > 0 || recentOrders10s > 0 || windowPower > 0.01;
}

/**
 * Dual-condition breakout trigger detector (红绿能量波突破触发机制):
 * 1. Milestone point breakouts with hysteresis re-arming:
 *    - 高能场 (limitPct >= 0.15): [8, 14, 20] pts, hysteresis 2.8 pts
 *    - 标准场 (limitPct < 0.15):  [4.5, 7.5, 10.0] pts, hysteresis 1.6 pts
 * 2. 10-second rapid surge / plunge velocity:
 *    - 高能场: >= 5.5 pts in 10s
 *    - 标准场: >= 3.2 pts in 10s
 * - Silently seeds initial crossed milestones on first mount / F5 (never blasts on reload)
 * - Strictly silent during SETTLEMENT, paused, or when nobody is actively participating
 * - Honors active playback lock (allowing major LIMIT_UP/LIMIT_DOWN override after >= 8s)
 *   and 35s post-BGM cooldown
 */
export class BgmBreakoutDetector {
  private roundKey: string | null = null;
  private triggeredUp = new Set<number>();
  private triggeredDown = new Set<number>();
  private priceHistory: PriceSamplePoint[] = [];

  public reset(): void {
    this.roundKey = null;
    this.triggeredUp.clear();
    this.triggeredDown.clear();
    this.priceHistory = [];
  }

  public evaluate(
    snapshot: GameStateSnapshot,
    playback: BgmPlaybackLockState = IDLE_PLAYBACK_LOCK
  ): BgmBreakoutEvent | null {
    const nextRoundKey = `${snapshot.roundId}:${snapshot.roundStartedAt ?? 0}:${snapshot.stock.code}`;
    const prevClose =
      Number.isFinite(snapshot.prevClose) && snapshot.prevClose > 0
        ? snapshot.prevClose
        : ECONOMY.SCORE_BASE_PRICE;
    const currentPrice = Number.isFinite(snapshot.currentPrice) ? snapshot.currentPrice : prevClose;
    const deltaPts = currentPrice - prevClose;
    const ts = Number.isFinite(snapshot.serverTime) ? snapshot.serverTime : Date.now();

    const isWideLimit = (snapshot.stock.limitPct ?? 0.1) >= 0.15;
    const milestones = isWideLimit ? WIDE_LIMIT_MILESTONES : STANDARD_LIMIT_MILESTONES;
    const hysteresis = isWideLimit ? WIDE_LIMIT_HYSTERESIS_PTS : STANDARD_LIMIT_HYSTERESIS_PTS;
    const velocityThreshold = isWideLimit ? WIDE_LIMIT_VELOCITY_PTS : STANDARD_LIMIT_VELOCITY_PTS;
    const limitMilestone = milestones[milestones.length - 1];

    // First mount / F5 reload: silently seed already-crossed milestones & initial price point
    if (this.roundKey === null) {
      this.roundKey = nextRoundKey;
      this.seedCrossedMilestones(deltaPts, milestones);
      this.priceHistory = [{ ts, price: currentPrice }];
      return null;
    }

    // Clean reset when round / stock changes
    if (this.roundKey !== nextRoundKey) {
      this.roundKey = nextRoundKey;
      this.triggeredUp.clear();
      this.triggeredDown.clear();
      this.priceHistory = [{ ts, price: currentPrice }];
      // If a brand-new round opens mid-move (e.g. jump straight to settlement) or with zero trading activity,
      // silently seed crossed milestones and do not auto-fire
      if (
        snapshot.paused ||
        snapshot.phase === 'SETTLEMENT' ||
        !hasActiveBgmTradingActivity(snapshot)
      ) {
        this.seedCrossedMilestones(deltaPts, milestones);
        return null;
      }
      // If new round opens cleanly near prevClose, continue evaluating normally
      if (Math.abs(deltaPts) < milestones[0]) {
        return null;
      }
    }

    // Strictly silent during SETTLEMENT or paused
    if (snapshot.paused || snapshot.phase === 'SETTLEMENT') {
      return null;
    }

    // Strictly silent when nobody is buying or selling (sync state so later entries never retroactively blast)
    if (!hasActiveBgmTradingActivity(snapshot)) {
      this.seedCrossedMilestones(deltaPts, milestones);
      this.priceHistory = [{ ts, price: currentPrice }];
      return null;
    }

    // 1. Re-arm milestones via hysteresis when price retreats far enough back
    for (const m of Array.from(this.triggeredUp)) {
      if (deltaPts <= m - hysteresis) {
        this.triggeredUp.delete(m);
      }
    }
    for (const m of Array.from(this.triggeredDown)) {
      if (-deltaPts <= m - hysteresis) {
        this.triggeredDown.delete(m);
      }
    }

    // 2. Check Condition 1: Milestone Point Breakout
    let milestoneCandidate: BgmBreakoutEvent | null = null;
    if (deltaPts > 0) {
      let highestNew: number | null = null;
      for (const m of milestones) {
        if (deltaPts >= m && !this.triggeredUp.has(m)) {
          this.triggeredUp.add(m);
          highestNew = m;
        }
      }
      if (highestNew !== null) {
        const isMajorLimit =
          highestNew >= limitMilestone || snapshot.limitStatus?.state === 'LIMIT_UP';
        milestoneCandidate = {
          direction: 'UP',
          kind: 'MILESTONE',
          deltaPts,
          thresholdPts: highestNew,
          isMajorLimit,
          label: `🔥 上冲狂飙 +${highestNew.toFixed(1)}点`,
        };
      }
    } else if (deltaPts < 0) {
      const absDelta = Math.abs(deltaPts);
      let highestNew: number | null = null;
      for (const m of milestones) {
        if (absDelta >= m && !this.triggeredDown.has(m)) {
          this.triggeredDown.add(m);
          highestNew = m;
        }
      }
      if (highestNew !== null) {
        const isMajorLimit =
          highestNew >= limitMilestone || snapshot.limitStatus?.state === 'LIMIT_DOWN';
        milestoneCandidate = {
          direction: 'DOWN',
          kind: 'MILESTONE',
          deltaPts,
          thresholdPts: highestNew,
          isMajorLimit,
          label: `⚡ 下压突袭 -${highestNew.toFixed(1)}点`,
        };
      }
    }

    // 3. Update 10-second sliding price history buffer & check Condition 2: Velocity
    while (
      this.priceHistory.length > 0 &&
      ts - this.priceHistory[0].ts > BGM_VELOCITY_WINDOW_MS
    ) {
      this.priceHistory.shift();
    }

    let velocityCandidate: BgmBreakoutEvent | null = null;
    if (this.priceHistory.length > 0) {
      const oldest = this.priceHistory[0];
      const diff = currentPrice - oldest.price;
      if (Math.abs(diff) >= velocityThreshold) {
        const direction: BgmTriggerDirection = diff > 0 ? 'UP' : 'DOWN';
        const formatted = Math.abs(diff).toFixed(1);
        velocityCandidate = {
          direction,
          kind: 'VELOCITY',
          deltaPts: diff,
          thresholdPts: velocityThreshold,
          isMajorLimit: false,
          label: direction === 'UP' ? `🚀 上冲加速 +${formatted}点` : `⚡ 下压猛攻 -${formatted}点`,
        };
      }
    }

    // Record current sample (avoid duplicate timestamp entries)
    const lastSample = this.priceHistory[this.priceHistory.length - 1];
    if (lastSample && lastSample.ts === ts) {
      lastSample.price = currentPrice;
    } else if (!lastSample || ts > lastSample.ts) {
      this.priceHistory.push({ ts, price: currentPrice });
    }

    const candidate = milestoneCandidate ?? velocityCandidate;
    if (!candidate) return null;

    // 4. Enforce strict active-playback lock & 35s post-BGM cooldown
    if (!this.canFireUnderLock(candidate, playback)) {
      return null;
    }

    // Reset sliding window anchor from the trigger point so the same stale point won't re-fire
    this.priceHistory = [{ ts, price: currentPrice }];
    return candidate;
  }

  private seedCrossedMilestones(deltaPts: number, milestones: readonly number[]): void {
    this.triggeredUp.clear();
    this.triggeredDown.clear();
    if (deltaPts > 0) {
      for (const m of milestones) {
        if (deltaPts >= m) this.triggeredUp.add(m);
      }
    } else if (deltaPts < 0) {
      const absDelta = Math.abs(deltaPts);
      for (const m of milestones) {
        if (absDelta >= m) this.triggeredDown.add(m);
      }
    }
  }

  private canFireUnderLock(
    candidate: BgmBreakoutEvent,
    playback: BgmPlaybackLockState
  ): boolean {
    if (playback.playing) {
      return (
        candidate.isMajorLimit &&
        playback.playedMs >= BGM_MAJOR_LIMIT_OVERRIDE_MIN_PLAYED_MS
      );
    }
    if (
      Number.isFinite(playback.msSinceEnded) &&
      playback.msSinceEnded < BGM_POST_PLAY_COOLDOWN_MS
    ) {
      return false;
    }
    return true;
  }
}

/* ============================================================================
 * C. Real-Time Multi-Band FFT Audio Player & Beat Detector
 * ============================================================================ */

export interface BgmRhythmState {
  playing: boolean;
  direction: BgmTriggerDirection;
  trackId: string | null;
  trackName: string;
  reasonLabel: string;
  /** 0..1 sharp bass-kick onset pulse detected live from real MP3 FFT */
  kickBeat: number;
  /** 0..1 continuous sub-bass energy (20–140 Hz) */
  bass: number;
  /** 0..1 mid-range groove energy (150–1200 Hz) */
  mid: number;
  /** 0..1 high-freq sparkle energy (2–10 kHz) */
  high: number;
  /** 0..1 overall visual energy */
  energy: number;
  /** 0..1 smooth fade-in / fade-out master envelope */
  intensity: number;
  /** 8 real-time normalized equalizer bands (0..1) */
  bands: readonly number[];
  /** Alternating +1 / -1 toggle flipped on each detected kick hit */
  kickSide: number;
  /** -1..+1 strictly beat-locked signed kick envelope (0 between beats, no free-running wobble) */
  groove: number;
}

const ZERO_BANDS: readonly number[] = Object.freeze([0, 0, 0, 0, 0, 0, 0, 0]);

export const IDLE_BGM_RHYTHM: Readonly<BgmRhythmState> = Object.freeze({
  playing: false,
  direction: 'UP',
  trackId: null,
  trackName: '',
  reasonLabel: '',
  kickBeat: 0,
  bass: 0,
  mid: 0,
  high: 0,
  energy: 0,
  intensity: 0,
  bands: ZERO_BANDS,
  kickSide: 1,
  groove: 0,
});

export interface BgmAudioBusHandle {
  ctx: AudioContext;
  destination: AudioNode;
}

export interface BgmRhythmPlayerOptions {
  /** Provides the shared WebAudio context & master destination bus (e.g. compressor) */
  getAudioBus?: () => BgmAudioBusHandle | null;
  /** Optional custom fetch implementation (defaults to globalThis.fetch) */
  fetchFn?: typeof fetch;
  /** Optional deterministic RNG for track selector */
  rng?: () => number;
  /** Optional custom clock in ms (defaults to performance.now) */
  nowProvider?: () => number;
}

interface ActiveTrackPlayback {
  source: AudioBufferSourceNode;
  fadeGain: GainNode;
  sessionId: number;
}

function safeDisconnectAudioNodes(nodes: ReadonlyArray<AudioNode | null | undefined>): void {
  for (const node of nodes) {
    if (!node) continue;
    try {
      node.disconnect();
    } catch {
      // Ignore already disconnected nodes
    }
  }
}

/**
 * Real-time MP3/audio BGM player with bounded 16-buffer LRU decode cache,
 * automatic 30s `/api/bgm/list` catalog polling, smooth crossfade,
 * and zero-GC 60fps spectral-flux FFT kick & 8-band equalizer analyzer.
 */
export class BgmRhythmPlayer {
  private readonly selector: ScalableBgmSelector;
  private readonly getAudioBus?: () => BgmAudioBusHandle | null;
  private readonly fetchFn?: typeof fetch;
  private readonly nowProvider: () => number;

  private boundCtx: AudioContext | null = null;
  private bgmGain: GainNode | null = null;
  private bgmAnalyser: AnalyserNode | null = null;

  private activePlayback: ActiveTrackPlayback | null = null;
  private sessionSeq = 0;
  private disposed = false;

  // Bounded LRU decoded AudioBuffer cache (max 16)
  private bufferCache = new Map<string, AudioBuffer>();
  private catalogPollTimer: ReturnType<typeof setInterval> | null = null;
  private lastCatalogScannedAt = 0;

  // Playback metadata & cooldown tracking
  private playing = false;
  private direction: BgmTriggerDirection = 'UP';
  private trackId: string | null = null;
  private trackName = '';
  private reasonLabel = '';
  private startedAtMs = 0;
  private lastEndedAtMs = -Infinity;

  // Pre-allocated ZERO-GC FFT analysis buffers
  private readonly freqBins = new Uint8Array(BGM_ANALYSER_FFT_SIZE / 2);
  private readonly bands: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  private readonly bassHistory = new Float32Array(BASS_HISTORY_LEN);
  private bassHistoryIdx = 0;
  private bassHistoryCount = 0;
  private bassHistorySum = 0;
  private prevBass = 0;

  private readonly prevSpectrumBins = new Float32Array(BASS_ONSET_BINS);
  private readonly fluxHistory = new Float32Array(FLUX_HISTORY_LEN);
  private fluxHistoryIdx = 0;
  private fluxHistoryCount = 0;
  private fluxHistorySum = 0;
  private prevOnset1 = 0;
  private prevOnset2 = 0;

  private readonly beatIntervals = new Float32Array(BEAT_INTERVAL_HISTORY_LEN);
  private readonly sortedBeatIntervals = new Float32Array(BEAT_INTERVAL_HISTORY_LEN);
  private beatIntervalCount = 0;
  private beatIntervalIdx = 0;
  private estimatedBeatPeriodMs = DEFAULT_BEAT_PERIOD_MS;
  private lastRealOnsetAtMs = -10_000;

  private kickBeat = 0;
  private bass = 0;
  private mid = 0;
  private high = 0;
  private energy = 0;
  private intensity = 0;
  private kickSide = 1;
  private groove = 0;
  private lastKickAtMs = -10_000;
  private lastSampleAtMs = -1;

  // Mutated in-place on sampleRhythmState() for strict zero per-frame allocations
  private readonly rhythmState: {
    playing: boolean;
    direction: BgmTriggerDirection;
    trackId: string | null;
    trackName: string;
    reasonLabel: string;
    kickBeat: number;
    bass: number;
    mid: number;
    high: number;
    energy: number;
    intensity: number;
    bands: readonly number[];
    kickSide: number;
    groove: number;
  };

  constructor(options: BgmRhythmPlayerOptions = {}) {
    this.selector = new ScalableBgmSelector([], options.rng);
    this.getAudioBus = options.getAudioBus;
    this.fetchFn = options.fetchFn;
    this.nowProvider = options.nowProvider ?? (() => performance.now());

    this.rhythmState = {
      playing: false,
      direction: 'UP',
      trackId: null,
      trackName: '',
      reasonLabel: '',
      kickBeat: 0,
      bass: 0,
      mid: 0,
      high: 0,
      energy: 0,
      intensity: 0,
      bands: this.bands,
      kickSide: 1,
      groove: 0,
    };
  }

  public getSelector(): ScalableBgmSelector {
    return this.selector;
  }

  public getDecodedCacheSize(): number {
    return this.bufferCache.size;
  }

  public getLastCatalogScannedAt(): number {
    return this.lastCatalogScannedAt;
  }

  public setTracks(tracks: readonly BgmTrackInfo[]): BgmCatalogUpdateSummary {
    return this.selector.updateTracks(tracks);
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public getPlaybackStatus(nowMs = this.nowProvider()): BgmPlaybackLockState {
    if (this.playing) {
      return {
        playing: true,
        playedMs: Math.max(0, nowMs - this.startedAtMs),
        msSinceEnded: 0,
      };
    }
    return {
      playing: false,
      playedMs: 0,
      msSinceEnded: Number.isFinite(this.lastEndedAtMs)
        ? Math.max(0, nowMs - this.lastEndedAtMs)
        : Number.POSITIVE_INFINITY,
    };
  }

  /**
   * Attaches a custom AnalyserNode (and optional playing state) — useful in unit tests
   * or external audio-chain wiring.
   */
  public attachAnalyser(analyser: AnalyserNode | null): void {
    this.bgmAnalyser = analyser;
  }

  /**
   * Starts periodic `/api/bgm/list` polling (default every 30s) and triggers an immediate scan.
   */
  public startCatalogPolling(intervalMs = BGM_CATALOG_POLL_INTERVAL_MS): void {
    if (this.disposed) return;
    this.stopCatalogPolling();
    void this.refreshCatalog();
    const safeInterval = Math.max(5_000, intervalMs);
    this.catalogPollTimer = globalThis.setInterval(() => {
      if (this.disposed) return;
      void this.refreshCatalog();
    }, safeInterval);
  }

  public stopCatalogPolling(): void {
    if (this.catalogPollTimer !== null) {
      globalThis.clearInterval(this.catalogPollTimer);
      this.catalogPollTimer = null;
    }
  }

  public async refreshCatalog(): Promise<BgmCatalogResponse | null> {
    if (this.disposed) return null;
    const doFetch = this.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    if (!doFetch) return null;

    try {
      const res = await doFetch('/api/bgm/list', { cache: 'no-store' });
      if (!res.ok) return null;
      const json = (await res.json()) as
        | { ok?: boolean; data?: BgmCatalogResponse }
        | BgmCatalogResponse;
      if (this.disposed) return null;

      const catalog: BgmCatalogResponse | null =
        json && typeof json === 'object' && 'data' in json && json.data
          ? json.data
          : json && typeof json === 'object' && 'tracks' in json
            ? (json as BgmCatalogResponse)
            : null;

      if (!catalog || !Array.isArray(catalog.tracks)) return null;
      this.selector.updateTracks(catalog.tracks);
      this.lastCatalogScannedAt = Number.isFinite(catalog.scannedAt)
        ? catalog.scannedAt
        : Date.now();
      return catalog;
    } catch {
      return null;
    }
  }

  private ensureAudioChain(bus: BgmAudioBusHandle): {
    ctx: AudioContext;
    bgmGain: GainNode;
    bgmAnalyser: AnalyserNode | null;
  } {
    if (this.boundCtx !== bus.ctx || !this.bgmGain) {
      safeDisconnectAudioNodes([this.bgmGain, this.bgmAnalyser]);
      this.bufferCache.clear();
      this.boundCtx = bus.ctx;

      const gain = bus.ctx.createGain();
      gain.gain.value = BGM_DEFAULT_GAIN;

      let analyser: AnalyserNode | null = null;
      if (typeof bus.ctx.createAnalyser === 'function') {
        analyser = bus.ctx.createAnalyser();
        analyser.fftSize = BGM_ANALYSER_FFT_SIZE;
        analyser.smoothingTimeConstant = BGM_ANALYSER_SMOOTHING;
        // Raise maxDecibels BEFORE minDecibels so WebAudio never throws IndexSizeError
        // and hot mastered MP3 sub-bass (-19 dB) never clips to 255/255.
        try {
          analyser.maxDecibels = BGM_ANALYSER_MAX_DECIBELS;
        } catch {
          // Ignore minimal mock analysers without writable maxDecibels
        }
        try {
          analyser.minDecibels = BGM_ANALYSER_MIN_DECIBELS;
        } catch {
          // Ignore minimal mock analysers without writable minDecibels
        }
        gain.connect(analyser);
        analyser.connect(bus.destination);
      } else {
        gain.connect(bus.destination);
      }

      this.bgmGain = gain;
      this.bgmAnalyser = analyser;
    }

    return {
      ctx: bus.ctx,
      bgmGain: this.bgmGain,
      bgmAnalyser: this.bgmAnalyser,
    };
  }

  private async decodeTrackBuffer(
    ctx: AudioContext,
    track: BgmTrackInfo
  ): Promise<AudioBuffer | null> {
    const cached = this.bufferCache.get(track.url);
    if (cached) {
      // True LRU touch
      this.bufferCache.delete(track.url);
      this.bufferCache.set(track.url, cached);
      return cached;
    }

    const doFetch = this.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    if (!doFetch || typeof ctx.decodeAudioData !== 'function') return null;

    try {
      const res = await doFetch(track.url);
      if (!res.ok) return null;
      const rawBuf = await res.arrayBuffer();
      if (this.disposed || this.boundCtx !== ctx) return null;

      const decoded = await ctx.decodeAudioData(rawBuf.slice(0));
      if (!decoded || this.disposed || this.boundCtx !== ctx) return null;

      while (this.bufferCache.size >= BGM_MAX_DECODED_BUFFERS) {
        const oldestUrl = this.bufferCache.keys().next().value;
        if (oldestUrl !== undefined) {
          this.bufferCache.delete(oldestUrl);
        } else {
          break;
        }
      }
      this.bufferCache.set(track.url, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  public async trigger(
    direction: BgmTriggerDirection,
    reasonLabel = '',
    preferredTrackId?: string
  ): Promise<boolean> {
    if (this.disposed) return false;

    const mySession = ++this.sessionSeq;

    // If catalog hasn't been loaded yet, try an immediate one-shot refresh
    if (this.selector.getTracks().length === 0) {
      await this.refreshCatalog();
      if (this.disposed || this.sessionSeq !== mySession) return false;
    }

    const track = this.selector.pickNext(direction, preferredTrackId);
    if (!track) return false;

    const bus = this.getAudioBus?.() ?? null;
    if (!bus || bus.ctx.state !== 'running') {
      return false;
    }

    const { ctx, bgmGain } = this.ensureAudioChain(bus);
    const audioBuffer = await this.decodeTrackBuffer(ctx, track);
    if (!audioBuffer || this.disposed || this.sessionSeq !== mySession) {
      return false;
    }

    // Re-verify context is still running after async fetch/decode
    if (ctx.state !== 'running') {
      return false;
    }

    // Smoothly fade out any previously active track over 120ms
    this.fadeOutActivePlayback(BGM_FADE_OUT_SEC, false);

    // Reset FFT onset baseline cleanly for the new song
    this.resetBeatHistory();

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;

    const fadeGain = ctx.createGain();
    const nowAudio = ctx.currentTime;
    fadeGain.gain.setValueAtTime(0.0001, nowAudio);
    fadeGain.gain.linearRampToValueAtTime(1.0, nowAudio + BGM_FADE_IN_SEC);

    source.connect(fadeGain);
    fadeGain.connect(bgmGain);

    const playback: ActiveTrackPlayback = {
      source,
      fadeGain,
      sessionId: mySession,
    };
    this.activePlayback = playback;

    this.playing = true;
    this.direction = direction;
    this.trackId = track.id;
    this.trackName = track.name;
    this.reasonLabel = reasonLabel;
    this.startedAtMs = this.nowProvider();
    this.syncStateMeta();

    source.onended = () => {
      safeDisconnectAudioNodes([source, fadeGain]);
      if (this.activePlayback?.sessionId === mySession) {
        this.activePlayback = null;
        if (this.playing) {
          this.playing = false;
          this.lastEndedAtMs = this.nowProvider();
          this.syncStateMeta();
        }
      }
    };

    try {
      source.start(nowAudio);
      return true;
    } catch {
      safeDisconnectAudioNodes([source, fadeGain]);
      if (this.activePlayback?.sessionId === mySession) {
        this.activePlayback = null;
        this.playing = false;
        this.syncStateMeta();
      }
      return false;
    }
  }

  public stop(fadeOutSec = BGM_FADE_OUT_SEC): void {
    if (this.disposed) return;
    this.sessionSeq += 1;
    const wasPlaying = this.playing;
    this.fadeOutActivePlayback(Math.max(0.01, fadeOutSec), true);
    this.playing = false;
    if (wasPlaying) {
      this.lastEndedAtMs = this.nowProvider();
    }
    this.syncStateMeta();
  }

  private fadeOutActivePlayback(fadeSec: number, clearCurrent: boolean): void {
    const active = this.activePlayback;
    if (!active) return;
    if (clearCurrent) {
      this.activePlayback = null;
    }

    const ctx = this.boundCtx;
    const { source, fadeGain } = active;
    source.onended = () => {
      safeDisconnectAudioNodes([source, fadeGain]);
    };

    if (ctx && ctx.state === 'running') {
      const t = ctx.currentTime;
      try {
        fadeGain.gain.cancelScheduledValues?.(t);
        fadeGain.gain.setValueAtTime(Math.max(0.0001, fadeGain.gain.value || 1), t);
        fadeGain.gain.linearRampToValueAtTime(0.0001, t + fadeSec);
        source.stop(t + fadeSec + 0.015);
      } catch {
        try {
          source.stop();
        } catch {
          // Ignore already stopped source
        }
        safeDisconnectAudioNodes([source, fadeGain]);
      }
    } else {
      try {
        source.stop();
      } catch {
        // Ignore already stopped source
      }
      safeDisconnectAudioNodes([source, fadeGain]);
    }
  }

  private resetBeatHistory(): void {
    this.bassHistory.fill(0);
    this.bassHistoryIdx = 0;
    this.bassHistoryCount = 0;
    this.bassHistorySum = 0;
    this.prevBass = 0;
    this.prevSpectrumBins.fill(0);
    this.fluxHistory.fill(0);
    this.fluxHistoryIdx = 0;
    this.fluxHistoryCount = 0;
    this.fluxHistorySum = 0;
    this.prevOnset1 = 0;
    this.prevOnset2 = 0;
    this.beatIntervals.fill(0);
    this.sortedBeatIntervals.fill(0);
    this.beatIntervalCount = 0;
    this.beatIntervalIdx = 0;
    this.estimatedBeatPeriodMs = DEFAULT_BEAT_PERIOD_MS;
    this.groove = 0;
    this.lastKickAtMs = -10_000;
    this.lastRealOnsetAtMs = -10_000;
    this.lastSampleAtMs = -1;
  }

  private recordBeatInterval(intervalMs: number): void {
    if (!Number.isFinite(intervalMs) || intervalMs < 220 || intervalMs > 750) {
      return;
    }
    this.beatIntervals[this.beatIntervalIdx] = intervalMs;
    this.beatIntervalIdx = (this.beatIntervalIdx + 1) % BEAT_INTERVAL_HISTORY_LEN;
    if (this.beatIntervalCount < BEAT_INTERVAL_HISTORY_LEN) {
      this.beatIntervalCount += 1;
    }

    // Zero-GC insertion sort over active intervals (<= 8 entries) for outlier-proof median tempo
    const n = this.beatIntervalCount;
    for (let i = 0; i < n; i++) {
      const val = this.beatIntervals[i];
      let j = i - 1;
      while (j >= 0 && this.sortedBeatIntervals[j] > val) {
        this.sortedBeatIntervals[j + 1] = this.sortedBeatIntervals[j];
        j -= 1;
      }
      this.sortedBeatIntervals[j + 1] = val;
    }
    const midIdx = n >> 1;
    const medianMs =
      n % 2 === 1
        ? this.sortedBeatIntervals[midIdx]
        : (this.sortedBeatIntervals[midIdx - 1] + this.sortedBeatIntervals[midIdx]) * 0.5;
    this.estimatedBeatPeriodMs = clamp(
      this.estimatedBeatPeriodMs * 0.35 + medianMs * 0.65,
      300,
      620
    );
  }

  private syncStateMeta(): void {
    this.rhythmState.playing = this.playing;
    this.rhythmState.direction = this.direction;
    this.rhythmState.trackId = this.trackId;
    this.rhythmState.trackName = this.trackName;
    this.rhythmState.reasonLabel = this.reasonLabel;
  }

  /**
   * Direct zero-allocation FFT frame processor (can be invoked by `sampleRhythmState`
   * from a live WebAudio `AnalyserNode`, or fed synthetic bins directly in unit tests).
   */
  public analyzeFrequencyFrame(
    bins: Uint8Array,
    nowMs: number,
    isPlaying = this.playing
  ): BgmRhythmState {
    const dtMs =
      this.lastSampleAtMs >= 0 && nowMs >= this.lastSampleAtMs
        ? Math.max(0, Math.min(200, nowMs - this.lastSampleAtMs))
        : 16.67;
    const dtSec = dtMs / 1000;
    this.lastSampleAtMs = nowMs;

    if (!isPlaying) {
      const decay = Math.exp(-dtSec * 8.5);
      this.intensity *= decay;
      if (this.intensity < 0.004) this.intensity = 0;
      this.kickBeat *= Math.exp(-dtSec * BGM_KICK_DECAY_RATE);
      if (this.kickBeat < 0.002) this.kickBeat = 0;
      this.bass = this.bass * decay < 0.002 ? 0 : this.bass * decay;
      this.mid = this.mid * decay < 0.002 ? 0 : this.mid * decay;
      this.high = this.high * decay < 0.002 ? 0 : this.high * decay;
      this.energy = this.energy * decay < 0.002 ? 0 : this.energy * decay;
      this.groove *= decay;
      if (Math.abs(this.groove) < 0.002) this.groove = 0;
      for (let i = 0; i < 8; i++) {
        this.bands[i] *= decay;
        if (this.bands[i] < 0.002) this.bands[i] = 0;
      }
      return this.writeRhythmSnapshot(false);
    }

    // Smooth ~150ms master intensity fade-in
    this.intensity = clamp(this.intensity + dtSec * 6.5, 0, 1);

    const len = bins.length;
    const b0 = len > 0 ? bins[0] : 0;
    const b1 = len > 1 ? bins[1] : 0;
    const b2 = len > 2 ? bins[2] : 0;

    // Sub-bass weighted heavily to bins 0..1 (~0–375 Hz), plus bin 2 punch
    const rawBass = clamp((b0 * 0.45 + b1 * 0.4 + b2 * 0.15) / 255, 0, 1);

    let midSum = 0;
    const midEnd = Math.min(len - 1, 10);
    let midCount = 0;
    for (let i = 3; i <= midEnd; i++) {
      midSum += bins[i];
      midCount += 1;
    }
    const rawMid = midCount > 0 ? clamp(midSum / (midCount * 255), 0, 1) : 0;

    let highSum = 0;
    const highEnd = Math.min(len - 1, 36);
    let highCount = 0;
    for (let i = 11; i <= highEnd; i++) {
      highSum += bins[i];
      highCount += 1;
    }
    const rawHigh = highCount > 0 ? clamp(highSum / (highCount * 255), 0, 1) : 0;

    const frameEnergy = clamp(rawBass * 0.45 + rawMid * 0.35 + rawHigh * 0.2, 0, 1);

    // Pure low-frequency drum/bass half-wave rectified onset flux over bins 0..7 ONLY
    // (ignores off-beat vocal syllables and hi-hat chatter in bins 8..47; strictly zero-GC)
    const bassOnsetBinCount = Math.min(len, BASS_ONSET_BINS);
    const hasPrevSpectrum = this.bassHistoryCount > 0;
    let weightedPositiveDiffSum = 0;
    let weightSum = 0;
    for (let k = 0; k < bassOnsetBinCount; k++) {
      const cur = bins[k] / 255;
      if (hasPrevSpectrum) {
        const diff = cur - this.prevSpectrumBins[k];
        const w = k <= 1 ? 4.0 : k === 2 ? 2.5 : k <= 4 ? 1.0 : 0.5;
        weightSum += w;
        if (diff > 0) {
          weightedPositiveDiffSum += diff * w;
        }
      }
      this.prevSpectrumBins[k] = cur;
    }
    const bassOnset =
      hasPrevSpectrum && weightSum > 0 ? weightedPositiveDiffSum / weightSum : 0;

    // 8 log-spaced equalizer bands with crisp fast-attack / smooth-release ballistics
    for (let b = 0; b < 8; b++) {
      const [lo, hi] = EQUALIZER_BAND_RANGES[b];
      let sum = 0;
      let cnt = 0;
      const clampedHi = Math.min(len - 1, hi);
      for (let k = lo; k <= clampedHi; k++) {
        sum += bins[k];
        cnt += 1;
      }
      const target = cnt > 0 ? clamp(sum / (cnt * 255), 0, 1) : 0;
      const prev = this.bands[b];
      this.bands[b] =
        target > prev ? prev + (target - prev) * 0.72 : prev + (target - prev) * 0.36;
    }

    // Rolling local bass baseline + 48-frame bass-onset mean/MAD adaptive statistics (zero-GC)
    const localBassAvg =
      this.bassHistoryCount > 0 ? this.bassHistorySum / this.bassHistoryCount : rawBass;
    const bassFlux = Math.max(0, rawBass - this.prevBass);

    const onsetMean =
      this.fluxHistoryCount > 0 ? this.fluxHistorySum / this.fluxHistoryCount : 0;
    let onsetMad = 0;
    if (this.fluxHistoryCount > 0) {
      let absDevSum = 0;
      for (let i = 0; i < this.fluxHistoryCount; i++) {
        absDevSum += Math.abs(this.fluxHistory[i] - onsetMean);
      }
      onsetMad = absDevSum / this.fluxHistoryCount;
    }

    const sinceKick =
      nowMs >= this.lastKickAtMs ? nowMs - this.lastKickAtMs : BGM_KICK_MIN_INTERVAL_MS;

    // 1. Instant zero-latency sharp bass drop / hard kick step
    const hitHardKickStep =
      rawBass > localBassAvg + Math.max(0.18, (1 - localBassAvg) * 0.35) &&
      bassFlux > 0.16 &&
      rawBass > 0.35;

    // 2. 1-frame local peak detection on pure low-frequency bass/kick onset flux (bins 0..7)
    const onsetThresh = Math.max(0.018, onsetMean + 1.55 * onsetMad);
    const isLocalPeak =
      this.bassHistoryCount >= 3 &&
      this.prevOnset1 >= this.prevOnset2 &&
      this.prevOnset1 > bassOnset &&
      this.prevOnset1 > onsetThresh &&
      rawBass > 0.16;

    // 3. Conservative flat-drone wall-of-sound fallback ONLY when silent for >= 1.15s
    const hitFlatDroneFallback =
      this.bassHistoryCount >= 24 &&
      rawBass >= 0.6 &&
      frameEnergy >= 0.4 &&
      sinceKick >= 1150;

    if (sinceKick >= BGM_KICK_MIN_INTERVAL_MS && hitHardKickStep) {
      this.kickBeat = 1.0;
      this.kickSide = -this.kickSide;
      this.recordBeatInterval(nowMs - this.lastRealOnsetAtMs);
      this.lastRealOnsetAtMs = nowMs;
      this.lastKickAtMs = nowMs;
    } else if (sinceKick >= BGM_KICK_MIN_INTERVAL_MS && isLocalPeak) {
      const peakStrength = clamp(
        0.48 +
          ((this.prevOnset1 - onsetMean) / Math.max(0.025, 3.2 * onsetMad + 0.02)) * 0.52,
        0.48,
        1.0
      );
      this.kickBeat = Math.max(this.kickBeat, peakStrength);
      this.kickSide = -this.kickSide;
      this.recordBeatInterval(nowMs - this.lastRealOnsetAtMs);
      this.lastRealOnsetAtMs = nowMs;
      this.lastKickAtMs = nowMs;
    } else if (sinceKick >= BGM_KICK_MIN_INTERVAL_MS && hitFlatDroneFallback) {
      const sustainedStrength = clamp(0.58 + frameEnergy * 0.25, 0.58, 0.82);
      this.kickBeat = Math.max(this.kickBeat, sustainedStrength);
      this.kickSide = -this.kickSide;
      this.lastKickAtMs = nowMs;
    } else {
      this.kickBeat *= Math.exp(-dtSec * BGM_KICK_DECAY_RATE);
      if (this.kickBeat < 0.002) this.kickBeat = 0;
    }

    // Strictly beat-locked signed kick envelope (ZERO independent free-running sine wobble!)
    this.groove = this.kickBeat > 0 ? this.kickSide * this.kickBeat : 0;

    // Push into ring buffers AFTER comparing against local baselines
    if (this.bassHistoryCount < BASS_HISTORY_LEN) {
      this.bassHistory[this.bassHistoryIdx] = rawBass;
      this.bassHistorySum += rawBass;
      this.bassHistoryCount += 1;
    } else {
      this.bassHistorySum -= this.bassHistory[this.bassHistoryIdx];
      this.bassHistory[this.bassHistoryIdx] = rawBass;
      this.bassHistorySum += rawBass;
      if (this.bassHistorySum < 0) this.bassHistorySum = 0;
    }
    this.bassHistoryIdx = (this.bassHistoryIdx + 1) % BASS_HISTORY_LEN;

    if (hasPrevSpectrum) {
      if (this.fluxHistoryCount < FLUX_HISTORY_LEN) {
        this.fluxHistory[this.fluxHistoryIdx] = bassOnset;
        this.fluxHistorySum += bassOnset;
        this.fluxHistoryCount += 1;
      } else {
        this.fluxHistorySum -= this.fluxHistory[this.fluxHistoryIdx];
        this.fluxHistory[this.fluxHistoryIdx] = bassOnset;
        this.fluxHistorySum += bassOnset;
        if (this.fluxHistorySum < 0) this.fluxHistorySum = 0;
      }
      this.fluxHistoryIdx = (this.fluxHistoryIdx + 1) % FLUX_HISTORY_LEN;
    }

    this.prevOnset2 = this.prevOnset1;
    this.prevOnset1 = bassOnset;
    this.prevBass = rawBass;

    this.bass = rawBass;
    this.mid = rawMid;
    this.high = rawHigh;
    this.energy = clamp(
      rawBass * 0.45 + rawMid * 0.25 + rawHigh * 0.15 + this.kickBeat * 0.35,
      0,
      1
    );

    return this.writeRhythmSnapshot(true);
  }

  /**
   * 60fps zero-GC real-time FFT beat sampler. Multiple reads within the same animation
   * frame (< 8ms apart, including slightly earlier rAF vsync timestamps vs performance.now())
   * share the exact synchronized sample without double-stepping the spectral-flux ring buffer.
   */
  public sampleRhythmState(nowMs = this.nowProvider()): BgmRhythmState {
    if (this.disposed) {
      return IDLE_BGM_RHYTHM;
    }

    if (this.lastSampleAtMs >= 0) {
      if (nowMs < this.lastSampleAtMs - CLOCK_RESET_BACKWARD_THRESHOLD_MS) {
        // Large backward jump (e.g. deterministic test clock reset): allow clean re-anchor
      } else if (nowMs - this.lastSampleAtMs < SAMPLE_MIN_STEP_MS) {
        return this.rhythmState;
      }
    }

    if (
      !this.playing &&
      this.intensity <= 0 &&
      this.kickBeat <= 0 &&
      Math.abs(this.groove) <= 0
    ) {
      this.lastSampleAtMs = nowMs;
      return this.writeRhythmSnapshot(false);
    }

    if (
      this.playing &&
      this.bgmAnalyser &&
      typeof this.bgmAnalyser.getByteFrequencyData === 'function'
    ) {
      this.bgmAnalyser.getByteFrequencyData(this.freqBins);
    } else {
      this.freqBins.fill(0);
    }

    return this.analyzeFrequencyFrame(this.freqBins, nowMs, this.playing);
  }

  private writeRhythmSnapshot(isPlaying: boolean): BgmRhythmState {
    this.rhythmState.playing = isPlaying;
    this.rhythmState.direction = this.direction;
    this.rhythmState.trackId = this.trackId;
    this.rhythmState.trackName = this.trackName;
    this.rhythmState.reasonLabel = this.reasonLabel;
    this.rhythmState.kickBeat = clamp(this.kickBeat, 0, 1);
    this.rhythmState.bass = clamp(this.bass, 0, 1);
    this.rhythmState.mid = clamp(this.mid, 0, 1);
    this.rhythmState.high = clamp(this.high, 0, 1);
    this.rhythmState.energy = clamp(this.energy, 0, 1);
    this.rhythmState.intensity = clamp(this.intensity, 0, 1);
    this.rhythmState.kickSide = this.kickSide >= 0 ? 1 : -1;
    this.rhythmState.groove = clamp(this.groove, -1, 1);
    return this.rhythmState;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopCatalogPolling();
    this.fadeOutActivePlayback(0.01, true);
    this.playing = false;
    this.intensity = 0;
    this.kickBeat = 0;
    this.bass = 0;
    this.mid = 0;
    this.high = 0;
    this.energy = 0;
    this.groove = 0;
    this.prevOnset1 = 0;
    this.prevOnset2 = 0;
    this.bands.fill(0);
    this.bufferCache.clear();
    safeDisconnectAudioNodes([this.bgmGain, this.bgmAnalyser]);
    this.bgmGain = null;
    this.bgmAnalyser = null;
    this.boundCtx = null;
    this.writeRhythmSnapshot(false);
  }
}
