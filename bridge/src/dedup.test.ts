import { describe, expect, it } from 'vitest';
import { GiftTracker, MsgDeduplicator } from './dedup.js';

describe('GiftTracker', () => {
  it('computes exact incremental deltas across combo packets and suppresses duplicate repeatEnd', () => {
    let now = 1_000_000;
    const tracker = new GiftTracker({ ttlMs: 30_000, nowFn: () => now });

    // Combo progression: 1 -> 2 -> 5 -> repeatEnd(5)
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5269',
        groupId: 'grp1',
        currentCount: 1,
        repeatEnd: false,
      })
    ).toBe(1);

    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5269',
        groupId: 'grp1',
        currentCount: 2,
        repeatEnd: false,
      })
    ).toBe(1);

    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5269',
        groupId: 'grp1',
        currentCount: 5,
        repeatEnd: false,
      })
    ).toBe(3);

    // Duplicate non-end frame with same count is suppressed
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5269',
        groupId: 'grp1',
        currentCount: 5,
        repeatEnd: false,
      })
    ).toBeNull();

    // Final repeatEnd=true summary packet is suppressed and leaves a short-lived tombstone
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5269',
        groupId: 'grp1',
        currentCount: 5,
        repeatEnd: true,
      })
    ).toBeNull();

    // Tombstone stays alive for 30s TTL to block late delayed packets, then expires cleanly
    expect(tracker.size).toBe(1);
    now += 30_000;
    expect(tracker.prune(now)).toBe(1);
    expect(tracker.size).toBe(0);
  });

  it('emits catch-up delta on repeatEnd=true when intermediate combo packets were dropped, then keeps tombstone until TTL', () => {
    let now = 2_000_000;
    const tracker = new GiftTracker({ ttlMs: 30_000, nowFn: () => now });

    // Packets 1, 2, 3 arrive; packet 4 is dropped; repeatEnd arrives with count=5
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-loss',
        currentCount: 1,
        repeatEnd: false,
      })
    ).toBe(1);
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-loss',
        currentCount: 2,
        repeatEnd: false,
      })
    ).toBe(1);
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-loss',
        currentCount: 3,
        repeatEnd: false,
      })
    ).toBe(1);

    // repeatEnd(5) catches up the 2 dropped gifts (5 - 3 = 2) and records tombstone!
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-loss',
        currentCount: 5,
        repeatEnd: true,
      })
    ).toBe(2);

    // Late packet 4 arriving after repeatEnd(5) MUST be suppressed by tombstone
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-loss',
        currentCount: 4,
        repeatEnd: false,
      })
    ).toBeNull();

    expect(tracker.size).toBe(1);
    now += 30_000;
    expect(tracker.prune(now)).toBe(1);
    expect(tracker.size).toBe(0);
  });

  it('multiplies incremental deltas and repeatEnd catch-up by Math.max(1, groupCount)', () => {
    const tracker = new GiftTracker();

    // Bundle of 10: repeatCount 1 -> 2 -> [3 dropped] -> repeatEnd(4)
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-bundle',
        currentCount: 1,
        groupCount: 10,
        repeatEnd: false,
      })
    ).toBe(10);

    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-bundle',
        currentCount: 2,
        groupCount: 10,
        repeatEnd: false,
      })
    ).toBe(10);

    // Catch-up on repeatEnd even if trailing summary omits groupCount (inherits 10)
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-bundle',
        currentCount: 4,
        repeatEnd: true,
      })
    ).toBe(20);
    expect(tracker.size).toBe(1);

    // Single non-combo bundle with repeatEnd=1 and no prior key -> 1 * 66 = 66 (plus tombstone)
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-single-bundle',
        currentCount: 1,
        groupCount: 66,
        repeatEnd: 1,
      })
    ).toBe(66);
    expect(tracker.size).toBe(2);

    // Non-positive groupCount safely clamps to 1
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-clamp',
        currentCount: 3,
        groupCount: 0,
        repeatEnd: false,
      })
    ).toBe(3);
  });

  it('returns null and records tombstone on out-of-order lower repeatEnd', () => {
    const tracker = new GiftTracker();
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-ooo',
        currentCount: 5,
        repeatEnd: false,
      })
    ).toBe(5);
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-ooo',
        currentCount: 4,
        repeatEnd: true,
      })
    ).toBeNull();
    // Late packet 3 or 5 after completed repeatEnd is suppressed by tombstone
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-ooo',
        currentCount: 5,
        repeatEnd: false,
      })
    ).toBeNull();
    expect(tracker.size).toBe(1);
  });

  it('emits single non-combo gift when repeatEnd=1 arrives with no prior tracked combo and suppresses duplicate replay', () => {
    const tracker = new GiftTracker();
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '9999',
        groupId: 'single-1',
        currentCount: 1,
        repeatEnd: 1,
      })
    ).toBe(1);
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '9999',
        groupId: 'single-1',
        currentCount: 1,
        repeatEnd: 1,
      })
    ).toBeNull();
    expect(tracker.size).toBe(1);
  });

  it('handles out-of-order explicit groupId (5 -> 3 -> 6 repeatEnd => exact sum 6) and drops late 4 after repeatEnd(6)', () => {
    let now = 5_000_000;
    const tracker = new GiftTracker({ ttlMs: 30_000, nowFn: () => now });

    const d1 = tracker.computeDelta({
      roomId: 'room1',
      giftId: '5269',
      groupId: 'grp-chaos-1',
      userId: 'u1',
      currentCount: 5,
      repeatEnd: false,
    });
    const d2 = tracker.computeDelta({
      roomId: 'room1',
      giftId: '5269',
      groupId: 'grp-chaos-1',
      userId: 'u1',
      currentCount: 3, // out-of-order delayed packet -> MUST drop!
      repeatEnd: false,
    });
    const d3 = tracker.computeDelta({
      roomId: 'room1',
      giftId: '5269',
      groupId: 'grp-chaos-1',
      userId: 'u1',
      currentCount: 6, // repeatEnd catch-up: 6 - 5 = 1
      repeatEnd: true,
    });
    const lateAfterEnd = tracker.computeDelta({
      roomId: 'room1',
      giftId: '5269',
      groupId: 'grp-chaos-1',
      userId: 'u1',
      currentCount: 4, // late packet after repeatEnd(6) -> MUST return null!
      repeatEnd: false,
    });
    const dupEnd = tracker.computeDelta({
      roomId: 'room1',
      giftId: '5269',
      groupId: 'grp-chaos-1',
      userId: 'u1',
      currentCount: 6,
      repeatEnd: true,
    });

    expect(d1).toBe(5);
    expect(d2).toBeNull();
    expect(d3).toBe(1);
    expect((d1 ?? 0) + (d2 ?? 0) + (d3 ?? 0)).toBe(6);
    expect(lateAfterEnd).toBeNull();
    expect(dupEnd).toBeNull();

    // Still tombstoned at +29.9s
    now += 29_900;
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5269',
        groupId: 'grp-chaos-1',
        userId: 'u1',
        currentCount: 4,
        repeatEnd: false,
      })
    ).toBeNull();

    // Expires cleanly past 30s TTL
    now += 200;
    expect(tracker.prune(now)).toBe(1);
    expect(tracker.size).toBe(0);
  });

  it('ignores groupId="0" so different users never collide and allows fresh consecutive combo resets without valid groupId', () => {
    const tracker = new GiftTracker();

    // User A and User B both send giftId=5655 with groupId="0" -> ZERO cross-user collision
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: '0',
        userId: 'user-A',
        currentCount: 3,
        repeatEnd: false,
      })
    ).toBe(3);

    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: '0',
        userId: 'user-B',
        currentCount: 3,
        repeatEnd: false,
      })
    ).toBe(3);

    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: '0',
        userId: 'user-B',
        currentCount: 5,
        repeatEnd: true,
      })
    ).toBe(2);

    // User B immediately sends another single gift without valid groupId -> NOT blocked by tombstone
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: '0',
        userId: 'user-B',
        currentCount: 1,
        repeatEnd: true,
      })
    ).toBe(1);

    // User A starts a brand-new consecutive combo (3 -> 1 -> 4) -> resets cleanly on u:user-A
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: '0',
        userId: 'user-A',
        currentCount: 1,
        repeatEnd: false,
      })
    ).toBe(1);

    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: '0',
        userId: 'user-A',
        currentCount: 4,
        repeatEnd: false,
      })
    ).toBe(3);
  });

  it('enforces O(1) amortized LRU cap (maxEntries=10_000) and processes 5,000 unique keys in < 5ms', () => {
    const tracker = new GiftTracker({ maxEntries: 10_000 });
    const baseNow = 10_000_000;

    // Warm JIT minimally with 20 keys on a separate tracker
    const warm = new GiftTracker();
    for (let i = 0; i < 20; i++) {
      warm.computeDelta({
        roomId: 'r0',
        giftId: 'g0',
        groupId: `w-${i}`,
        currentCount: 1,
        now: baseNow,
      });
    }

    const start = performance.now();
    let total = 0;
    for (let i = 0; i < 5_000; i++) {
      const delta = tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: `grp-perf-${i}`,
        currentCount: 1,
        now: baseNow + i,
      });
      if (delta !== null) total += delta;
    }
    const elapsedMs = performance.now() - start;

    expect(total).toBe(5_000);
    expect(tracker.size).toBe(5_000);
    expect(elapsedMs).toBeLessThan(5);

    // Exceeding maxEntries (10,000 -> 12,000) evicts oldest entries in O(1) without stalling
    const overflowStart = performance.now();
    for (let i = 5_000; i < 12_000; i++) {
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: `grp-perf-${i}`,
        currentCount: 1,
        now: baseNow + i,
      });
    }
    const overflowMs = performance.now() - overflowStart;
    expect(tracker.size).toBe(10_000);
    expect(overflowMs).toBeLessThan(20);
  });

  it('resets safely on a new groupId or lower combo count', () => {
    const tracker = new GiftTracker();

    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'g-first',
        currentCount: 5,
        repeatEnd: false,
      })
    ).toBe(5);

    // New groupId starts fresh
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'g-second',
        currentCount: 2,
        repeatEnd: false,
      })
    ).toBe(2);

    // Lower combo on same key (e.g. missing groupId fallback or reset combo) resets cleanly
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        userId: 'u1',
        currentCount: 6,
        repeatEnd: false,
      })
    ).toBe(6);

    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        userId: 'u1',
        currentCount: 1,
        repeatEnd: false,
      })
    ).toBe(1);

    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        userId: 'u1',
        currentCount: 3,
        repeatEnd: false,
      })
    ).toBe(2);
  });

  it('expires entries after 30s TTL', () => {
    let now = 10_000;
    const tracker = new GiftTracker({ ttlMs: 30_000, nowFn: () => now });

    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-ttl',
        currentCount: 4,
        repeatEnd: false,
      })
    ).toBe(4);

    // Still active at +29.9s -> repeatEnd suppressed
    now += 29_900;
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-ttl',
        currentCount: 4,
        repeatEnd: false,
      })
    ).toBeNull();

    // Past 30s TTL -> treated as fresh entry
    now += 200;
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        groupId: 'grp-ttl',
        currentCount: 4,
        repeatEnd: false,
      })
    ).toBe(4);
  });

  it('allows separate 1x single-shot gifts without explicit groupId >2s apart while still deduplicating rapid <2s replays', () => {
    let now = 50_000;
    const tracker = new GiftTracker({ ttlMs: 30_000, nowFn: () => now });

    // 1st single-shot 1x gift without groupId
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        userId: 'u-heart',
        currentCount: 1,
        repeatEnd: false,
      })
    ).toBe(1);

    // Immediate duplicate within 2s is still suppressed
    now += 500;
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        userId: 'u-heart',
        currentCount: 1,
        repeatEnd: false,
      })
    ).toBeNull();

    // 2nd separate 1x gift 5s later is accepted
    now += 5_000;
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        userId: 'u-heart',
        currentCount: 1,
        repeatEnd: false,
      })
    ).toBe(1);

    // 3rd separate 1x gift 4s later is also accepted
    now += 4_000;
    expect(
      tracker.computeDelta({
        roomId: 'room1',
        giftId: '5655',
        userId: 'u-heart',
        currentCount: 1,
        repeatEnd: false,
      })
    ).toBe(1);
  });

  it('prevents quadratic O(N^2) / +1 gift inflation on DOM & Fiber combos without groupId even when repeatEnd is true', () => {
    let now = 80_000;
    const tracker = new GiftTracker({ ttlMs: 30_000, nowFn: () => now });

    // 1. DOM fallback combo: x1 -> x2 -> x3 -> x10 with repeatEnd=true on every packet => exact sum 10 (never 55!)
    let domSum = 0;
    for (const c of [1, 2, 3, 5, 10]) {
      now += 150;
      const d = tracker.computeDelta({
        roomId: 'room1',
        giftId: '小心心',
        userId: 'dom_a1b2c3d4e5f60718',
        currentCount: c,
        repeatEnd: true,
      });
      domSum += d ?? 0;
    }
    expect(domSum).toBe(10);

    // 2. Fiber combo without groupId where packet 1 had isSingleShotGift repeatEnd=true, then packet 2 has repeatEnd=false, packet 3 has repeatEnd=true
    const f1 = tracker.computeDelta({
      roomId: 'room1',
      giftId: '5655',
      userId: 'u-fiber-combo',
      currentCount: 1,
      repeatEnd: true,
      now: (now += 100),
    });
    const f2 = tracker.computeDelta({
      roomId: 'room1',
      giftId: '5655',
      userId: 'u-fiber-combo',
      currentCount: 2,
      repeatEnd: false,
      now: (now += 150),
    });
    const f3 = tracker.computeDelta({
      roomId: 'room1',
      giftId: '5655',
      userId: 'u-fiber-combo',
      currentCount: 3,
      repeatEnd: true,
      now: (now += 150),
    });
    expect([f1, f2, f3]).toEqual([1, 1, 1]);

    // 3. Two rapid separate single-shot 1x gifts with repeatEnd=true (<500ms apart) still BOTH emit 1
    const s1 = tracker.computeDelta({
      roomId: 'room1',
      giftId: '5655',
      userId: 'u-rapid-single',
      currentCount: 1,
      repeatEnd: true,
      now: (now += 100),
    });
    const s2 = tracker.computeDelta({
      roomId: 'room1',
      giftId: '5655',
      userId: 'u-rapid-single',
      currentCount: 1,
      repeatEnd: true,
      now: (now += 200),
    });
    expect([s1, s2]).toEqual([1, 1]);
  });
});

describe('MsgDeduplicator', () => {
  it('deduplicates by ${source}:${msgId} and isolates different sources', () => {
    const dedup = new MsgDeduplicator({ maxEntries: 5_000, ttlMs: 60_000 });

    expect(dedup.isDuplicate('dyhub', '7451234567890123456')).toBe(false);
    expect(dedup.isDuplicate('dyhub', '7451234567890123456')).toBe(true);
    // Different source with same msgId is NOT a duplicate
    expect(dedup.isDuplicate('dycast', '7451234567890123456')).toBe(false);
    expect(dedup.size).toBe(2);
  });

  it('evicts least-recently-used entries when exceeding 5,000-entry capacity', () => {
    const dedup = new MsgDeduplicator({ maxEntries: 5_000, ttlMs: 60_000 });

    for (let i = 0; i < 5_000; i++) {
      expect(dedup.isDuplicate('dyhub', `msg-${i}`)).toBe(false);
    }
    expect(dedup.size).toBe(5_000);

    // Touch msg-0 to refresh its LRU position so msg-1 becomes oldest
    expect(dedup.isDuplicate('dyhub', 'msg-0')).toBe(true);

    // Inserting msg-5000 should evict msg-1 (NOT msg-0)
    expect(dedup.isDuplicate('dyhub', 'msg-5000')).toBe(false);
    expect(dedup.size).toBe(5_000);

    expect(dedup.has('dyhub', 'msg-0')).toBe(true);
    expect(dedup.has('dyhub', 'msg-1')).toBe(false);
    expect(dedup.has('dyhub', 'msg-5000')).toBe(true);
  });

  it('expires entries after 60s TTL', () => {
    let now = 50_000;
    const dedup = new MsgDeduplicator({
      maxEntries: 100,
      ttlMs: 60_000,
      nowFn: () => now,
    });

    expect(dedup.isDuplicate('douyin-live-go', 'm1')).toBe(false);
    now += 59_999;
    expect(dedup.isDuplicate('douyin-live-go', 'm1')).toBe(true);

    now += 1;
    expect(dedup.isDuplicate('douyin-live-go', 'm1')).toBe(false);
  });
});
