/**
 * Deduplication and Gift Combo Delta Tracking for @livestock/bridge.
 *
 * - GiftTracker: normalizes raw cumulative combo/repeatCount packets into
 *   exact incremental deltas and suppresses duplicate repeatEnd summaries.
 * - MsgDeduplicator: 5,000-entry LRU Set with 60s TTL keyed by `${source}:${msgId}`.
 */

export interface GiftDeltaInput {
  roomId?: string;
  giftId: string;
  groupId?: string;
  userId?: string;
  /** Current cumulative combo/repeat count reported by Douyin */
  currentCount: number;
  /** Bundle size per combo click (e.g. 10 / 66 / 188; default 1) */
  groupCount?: number | string;
  /** True or 1 when Douyin flags the final summary packet of a combo */
  repeatEnd?: boolean | number | string;
  /** Optional timestamp override for deterministic testing */
  now?: number;
}

interface GiftTrackEntry {
  lastCount: number;
  groupCount: number;
  updatedAt: number;
  /** True after repeatEnd on an explicit groupId; suppresses late delayed packets until TTL expires. */
  completed?: boolean;
}

function isAllZeroChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) !== 48) return false;
  }
  return s.length > 0;
}

function isExplicitValidGroupId(rawGroup: string): boolean {
  if (rawGroup.length === 0 || rawGroup === '0' || rawGroup === '-1') return false;
  if (rawGroup.length === 7 && rawGroup.toLowerCase() === 'unknown') return false;
  return !isAllZeroChars(rawGroup);
}

function parseExplicitGroupCount(
  val: number | string | undefined
): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Math.floor(Number(val));
  return Number.isFinite(n) && n >= 1 ? n : undefined;
}

export class GiftTracker {
  private readonly entries = new Map<string, GiftTrackEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly nowFn: () => number;

  constructor(options?: {
    ttlMs?: number;
    maxEntries?: number;
    nowFn?: () => number;
  }) {
    this.ttlMs = options?.ttlMs ?? 30_000;
    this.maxEntries = options?.maxEntries ?? 10_000;
    this.nowFn = options?.nowFn ?? Date.now;
  }

  /**
   * Computes the exact incremental gift unit delta for a combo packet.
   *
   * Rules:
   * 1. Distinguishes explicit valid `groupId` (`groupId` non-empty and not all-zero like `'0'`)
   *    from per-user fallback `u:${userId}` (or `single`).
   * 2. Effective bundle multiplier is `Math.max(1, groupCount)` (inherits active combo's bundle size if omitted).
   * 3. With explicit valid `groupId`:
   *    - Completed tombstones (`completed: true`, TTL 30s) suppress all late/duplicate packets (`return null`).
   *    - On `repeatEnd`: emits catch-up `(currentCount - active.lastCount) * bundleSize` if `currentCount > active.lastCount`
   *      (or `currentCount * bundleSize` if no prior active entry), then records a tombstone
   *      `{ completed: true, lastCount: Math.max(prev, curr) }` so late out-of-order packets never replay.
   *    - On non-`repeatEnd`: `currentCount <= active.lastCount` (exact duplicate OR out-of-order lower packet)
   *      returns `null` instead of resetting & double-counting.
   * 4. Without explicit valid `groupId` (`u:${userId}` fallback, including `groupId === '0'`):
   *    - Never collides across different users on `'0'`.
   *    - On `repeatEnd`: emits any catch-up delta and deletes the entry so consecutive single gifts aren't blocked.
   *    - On non-`repeatEnd` with `currentCount < active.lastCount`: resets safely for a fresh consecutive combo.
   * 5. Strictly O(1) amortized LRU cap at `maxEntries` (default 10,000).
   */
  computeDelta(input: GiftDeltaInput): number | null {
    const curr = Math.floor(Number(input.currentCount));
    if (!Number.isFinite(curr) || curr <= 0) {
      return null;
    }

    const now = input.now ?? this.nowFn();
    const room = input.roomId && input.roomId.length > 0 ? input.roomId : 'default';
    const gift = input.giftId || 'unknown';
    const rawGroup =
      input.groupId !== undefined && input.groupId !== null
        ? typeof input.groupId === 'string'
          ? input.groupId.trim()
          : String(input.groupId)
        : '';
    const hasExplicitGroupId = isExplicitValidGroupId(rawGroup);
    const key = hasExplicitGroupId
      ? `${room}:${gift}:g:${rawGroup}`
      : input.userId
        ? `${room}:${gift}:u:${input.userId}`
        : `${room}:${gift}:single`;
    const isRepeatEnd = isTruthyRepeatEnd(input.repeatEnd);
    const explicitGroup = parseExplicitGroupCount(input.groupCount);

    const existing = this.entries.get(key);
    const active =
      existing !== undefined && now - existing.updatedAt < this.ttlMs
        ? existing
        : undefined;

    if (existing !== undefined && active === undefined) {
      this.entries.delete(key);
    }

    if (hasExplicitGroupId && active?.completed) {
      // Short-lived tombstone suppresses late delayed / duplicate packets after repeatEnd.
      return null;
    }

    const bundleSize = Math.max(1, explicitGroup ?? active?.groupCount ?? 1);

    if (isRepeatEnd) {
      if (hasExplicitGroupId) {
        if (active !== undefined) {
          // Catch up any dropped intermediate combo ticks before finalizing.
          const catchUpDelta =
            curr > active.lastCount ? (curr - active.lastCount) * bundleSize : null;
          this.setEntry(
            key,
            {
              lastCount: Math.max(active.lastCount, curr),
              groupCount: bundleSize,
              updatedAt: now,
              completed: true,
            },
            true
          );
          return catchUpDelta;
        }
        // Single non-combo gift (or missed earlier packets where repeatEnd arrived first).
        this.setEntry(
          key,
          {
            lastCount: curr,
            groupCount: bundleSize,
            updatedAt: now,
            completed: true,
          },
          false
        );
        return curr * bundleSize;
      }

      // Fallback u:${userId} / single key (no explicit groupId or groupId === '0'):
      // Retain completed state so consecutive DOM/Fiber combo packets (x1 -> x2 -> x3) compute
      // incremental deltas (curr - lastCount) instead of quadratic 1 + 2 + ... + N inflation,
      // while consecutive 1x single-shot sends (completed && curr === 1) or fresh lower combos still emit.
      if (active === undefined) {
        const freshBundle = Math.max(1, explicitGroup ?? 1);
        this.setEntry(
          key,
          {
            lastCount: curr,
            groupCount: freshBundle,
            updatedAt: now,
            completed: true,
          },
          false
        );
        return curr * freshBundle;
      }

      if (curr > active.lastCount) {
        const catchUpDelta = (curr - active.lastCount) * bundleSize;
        this.setEntry(
          key,
          {
            lastCount: curr,
            groupCount: bundleSize,
            updatedAt: now,
            completed: true,
          },
          true
        );
        return catchUpDelta;
      }

      if (curr < active.lastCount) {
        const freshBundle = Math.max(1, explicitGroup ?? 1);
        this.setEntry(
          key,
          {
            lastCount: curr,
            groupCount: freshBundle,
            updatedAt: now,
            completed: true,
          },
          true
        );
        return curr * freshBundle;
      }

      // curr === active.lastCount
      if (curr === 1 && (active.completed || now - active.updatedAt > 2_000)) {
        const freshBundle = Math.max(1, explicitGroup ?? 1);
        this.setEntry(
          key,
          {
            lastCount: curr,
            groupCount: freshBundle,
            updatedAt: now,
            completed: true,
          },
          true
        );
        return curr * freshBundle;
      }

      this.setEntry(
        key,
        {
          lastCount: active.lastCount,
          groupCount: bundleSize,
          updatedAt: now,
          completed: true,
        },
        true
      );
      return null;
    }

    if (active === undefined) {
      const freshBundle = Math.max(1, explicitGroup ?? 1);
      this.setEntry(
        key,
        {
          lastCount: curr,
          groupCount: freshBundle,
          updatedAt: now,
          completed: false,
        },
        false
      );
      return curr * freshBundle;
    }

    if (curr === active.lastCount) {
      // Without an explicit combo groupId, a repeated single-shot count=1 gift
      // arriving after a completed 1x send or > 2s after the previous send is a brand-new gift.
      if (
        !hasExplicitGroupId &&
        curr === 1 &&
        (active.completed || now - active.updatedAt > 2_000)
      ) {
        const freshBundle = Math.max(1, explicitGroup ?? 1);
        this.setEntry(
          key,
          {
            lastCount: curr,
            groupCount: freshBundle,
            updatedAt: now,
            completed: false,
          },
          true
        );
        return curr * freshBundle;
      }
      // Exact duplicate count is ignored.
      return null;
    }

    if (curr > active.lastCount) {
      const delta = (curr - active.lastCount) * bundleSize;
      this.setEntry(
        key,
        {
          lastCount: curr,
          groupCount: bundleSize,
          updatedAt: now,
          completed: false,
        },
        true
      );
      return delta;
    }

    // curr < active.lastCount
    if (hasExplicitGroupId) {
      // Out-of-order delayed packet within the same explicit groupId must be dropped.
      return null;
    }

    // Fallback u:${userId} key: safe reset for a fresh consecutive combo starting at a lower counter.
    const resetBundle = Math.max(1, explicitGroup ?? 1);
    this.setEntry(
      key,
      {
        lastCount: curr,
        groupCount: resetBundle,
        updatedAt: now,
        completed: false,
      },
      true
    );
    return curr * resetBundle;
  }

  prune(now = this.nowFn()): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (now - entry.updatedAt >= this.ttlMs) {
        this.entries.delete(key);
        removed++;
      }
    }
    return removed;
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  private setEntry(key: string, entry: GiftTrackEntry, hadExisting: boolean): void {
    // Re-insert so Map maintains O(1) LRU insertion order.
    if (hadExisting) {
      this.entries.delete(key);
    }
    this.entries.set(key, entry);

    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }
}

export function isTruthyRepeatEnd(val: boolean | number | string | undefined): boolean {
  if (val === true || val === 1) return true;
  if (typeof val === 'string') {
    const normalized = val.trim().toLowerCase();
    return normalized === '1' || normalized === 'true';
  }
  return false;
}

/**
 * 5,000-entry LRU deduplicator with 60s TTL keyed by `${source}:${msgId}`.
 * Uses ES Map insertion order for O(1) LRU eviction and touch-on-hit.
 */
export class MsgDeduplicator {
  private readonly cache = new Map<string, number>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly nowFn: () => number;

  constructor(options?: {
    maxEntries?: number;
    ttlMs?: number;
    nowFn?: () => number;
  }) {
    this.maxEntries = options?.maxEntries ?? 5_000;
    this.ttlMs = options?.ttlMs ?? 60_000;
    this.nowFn = options?.nowFn ?? Date.now;
  }

  /**
   * Returns `true` if `${source}:${msgId}` was already seen within TTL.
   * Otherwise records it and returns `false`.
   */
  isDuplicate(source: string, msgId: string, now = this.nowFn()): boolean {
    if (!msgId) {
      return false;
    }

    const key = `${source}:${msgId}`;
    const expiresAt = this.cache.get(key);

    if (expiresAt !== undefined) {
      if (now < expiresAt) {
        // Refresh LRU recency without extending TTL infinitely.
        this.cache.delete(key);
        this.cache.set(key, expiresAt);
        return true;
      }
      // Expired entry — remove and treat as unseen.
      this.cache.delete(key);
    }

    this.cache.set(key, now + this.ttlMs);

    while (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }

    return false;
  }

  has(source: string, msgId: string, now = this.nowFn()): boolean {
    if (!msgId) return false;
    const key = `${source}:${msgId}`;
    const expiresAt = this.cache.get(key);
    if (expiresAt === undefined) return false;
    if (now >= expiresAt) {
      this.cache.delete(key);
      return false;
    }
    return true;
  }

  prune(now = this.nowFn()): number {
    let removed = 0;
    for (const [key, expiresAt] of this.cache) {
      if (now >= expiresAt) {
        this.cache.delete(key);
        removed++;
      }
    }
    return removed;
  }

  clear(): void {
    this.cache.clear();
  }

  get size(): number {
    return this.cache.size;
  }
}
