import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STOCK_CATALOG,
  TECHNICAL_PATTERN_CATALOG,
  containsForbiddenStageText,
  type BgmTrackInfo,
  type BgmTrackMood,
  type GameStateSnapshot,
} from '@livestock/shared';
import {
  BGM_ANALYSER_FFT_SIZE,
  BGM_ANALYSER_MAX_DECIBELS,
  BGM_ANALYSER_MIN_DECIBELS,
  BGM_ANALYSER_SMOOTHING,
  BGM_DEFAULT_GAIN,
  BGM_KICK_MIN_INTERVAL_MS,
  BGM_MAJOR_LIMIT_OVERRIDE_MIN_PLAYED_MS,
  BGM_MAX_DECODED_BUFFERS,
  BGM_POST_PLAY_COOLDOWN_MS,
  BGM_VELOCITY_WINDOW_MS,
  BgmBreakoutDetector,
  BgmRhythmPlayer,
  IDLE_PLAYBACK_LOCK,
  ScalableBgmSelector,
  hasActiveBgmTradingActivity,
} from './bgmRhythmEngine';
import { StageAudioEngine } from './audioEngine';
import {
  STAGE_BGM_PILL_DOWN_PREFIX,
  STAGE_BGM_PILL_UP_PREFIX,
  formatStageBgmPillLabel,
} from './StageApp';
import { computeActorBgmDanceMotion } from './TradingFloorCanvas';

function makeSeededRng(seed = 0x13579bdf): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeTrack(
  index: number,
  mood: BgmTrackMood = 'ANY',
  overrides?: Partial<BgmTrackInfo>
): BgmTrackInfo {
  const id = overrides?.id ?? `track_${index}`;
  const filename = overrides?.filename ?? `track_${index}.mp3`;
  return {
    id,
    name: overrides?.name ?? `曲目${index}`,
    filename,
    url: overrides?.url ?? `/bgm/${encodeURIComponent(filename)}`,
    sizeBytes: overrides?.sizeBytes ?? 120_000,
    mtimeMs: overrides?.mtimeMs ?? 1_700_000_000_000 + index * 1000,
    mood,
  };
}

function makeSnapshot(overrides?: {
  roundId?: number;
  roundStartedAt?: number;
  serverTime?: number;
  phase?: GameStateSnapshot['phase'];
  paused?: boolean;
  limitPct?: number;
  stockCode?: string;
  prevClose?: number;
  currentPrice?: number;
  limitState?: GameStateSnapshot['limitStatus']['state'];
  activeBuyers?: number;
  activeSellers?: number;
  buyOrderCount10s?: number;
  sellOrderCount10s?: number;
  windowBuyPower?: number;
  windowSellPower?: number;
  bullCount?: number;
  bearCount?: number;
  cashCount?: number;
}): GameStateSnapshot {
  const limitPct = overrides?.limitPct ?? 0.2;
  const baseStock =
    STOCK_CATALOG.find((s) => Math.abs(s.limitPct - limitPct) < 0.01) ?? STOCK_CATALOG[0];
  const prevClose = overrides?.prevClose ?? 100.0;
  const currentPrice = overrides?.currentPrice ?? 100.0;
  const changeAmount = currentPrice - prevClose;
  const changePct = changeAmount / prevClose;
  const activeBuyers = overrides?.activeBuyers ?? 4;
  const activeSellers = overrides?.activeSellers ?? 4;
  const buyOrderCount10s = overrides?.buyOrderCount10s ?? 2;
  const sellOrderCount10s = overrides?.sellOrderCount10s ?? 2;
  const windowBuyPower = overrides?.windowBuyPower ?? 100;
  const windowSellPower = overrides?.windowSellPower ?? 100;
  const bullCount = overrides?.bullCount ?? 4;
  const bearCount = overrides?.bearCount ?? 4;
  const cashCount = overrides?.cashCount ?? 2;

  return {
    serverTime: overrides?.serverTime ?? 100_000,
    roundId: overrides?.roundId ?? 1,
    roundStartedAt: overrides?.roundStartedAt ?? 90_000,
    phase: overrides?.phase ?? 'MORNING_SESSION',
    phaseLabel: '红绿激战',
    phaseEndsAt: 500_000,
    phaseRemainingSec: 300,
    paused: overrides?.paused ?? false,
    requireFollowToTrade: false,
    stock: {
      ...baseStock,
      code: overrides?.stockCode ?? baseStock.code,
      limitPct,
    },
    prevClose,
    currentPrice,
    changeAmount,
    changePct,
    highPrice: Math.max(prevClose, currentPrice),
    lowPrice: Math.min(prevClose, currentPrice),
    limitUpPrice: prevClose * (1 + limitPct),
    limitDownPrice: prevClose * (1 - limitPct),
    limitStatus: {
      state: overrides?.limitState ?? 'NORMAL',
      sealStrength: overrides?.limitState && overrides.limitState !== 'NORMAL' ? 100 : 0,
      hitLimitUpThisRound: overrides?.limitState === 'LIMIT_UP',
      hitLimitDownThisRound: overrides?.limitState === 'LIMIT_DOWN',
      isFloorToCeiling: false,
      isCeilingToFloor: false,
    },
    candles: [],
    activeCandle: {
      index: 1,
      timestamp: overrides?.serverTime ?? 100_000,
      open: prevClose,
      high: Math.max(prevClose, currentPrice),
      low: Math.min(prevClose, currentPrice),
      close: currentPrice,
      volume: 100,
      buyVolume: 50,
      sellVolume: 50,
    },
    activeEvents: [],
    pattern: {
      id: TECHNICAL_PATTERN_CATALOG[0].id,
      name: TECHNICAL_PATTERN_CATALOG[0].name,
      category: TECHNICAL_PATTERN_CATALOG[0].category,
      stageLabel: '构筑中',
      taComment: '蓄势震荡',
      supportPrice: 96,
      resistancePrice: 105,
      trendDirection: 'UPTREND',
      progress: 0.4,
      signalJustTriggered: false,
    },
    orderFlow: {
      windowBuyPower,
      windowSellPower,
      windowNetPower: windowBuyPower - windowSellPower,
      buyRatioPct: 50,
      sellRatioPct: 50,
      activeBuyers,
      activeSellers,
      activeBuyScore: activeBuyers * 500,
      activeSellScore: activeSellers * 500,
      buyOrderCount10s,
      sellOrderCount10s,
      autonomousWeight: 0.6,
      crowdWeight: 0.4,
      lastAutonomousDeltaPct: 0,
      lastCrowdDeltaPct: 0,
    },
    likeCannon: {
      bullLikes: 0,
      bearLikes: 0,
      targetLikes: 240,
      bullTriggerCount: 0,
      bearTriggerCount: 0,
    },
    hype: {
      current: 0,
      target: 240,
      totalLikesThisRound: 0,
      ralliesTriggered: 0,
    },
    sentiment: {
      bullCount,
      bearCount,
      cashCount,
      rooftopCount: 0,
      bullNotional: bullCount * 500,
      bearNotional: bearCount * 500,
      bullPowerPct: 50,
    },
    traders: [],
    totalTraderCount: 10,
    leaderboard: [],
    tradeFeed: [],
    nextStockCandidates: [],
    settlement: null,
    roomStats: { onlineViewers: 50, totalLikes: 100, eventsPerSec: 2 },
    simulator: {
      enabled: false,
      intensity: 'QUIET',
      targetBotCount: 0,
      sentimentBias: 0,
      giftFrequency: 'OFF',
      leverageAppetite: 0.2,
    },
    bridge: {
      state: 'DISCONNECTED',
      adapter: 'none',
      connectedBridges: 0,
      eventsReceived: 0,
      eventsPerSec: 0,
    },
  };
}

/* ============================================================================
 * Mock WebAudio for FFT + AudioBufferSource + LRU Cache Tests
 * ============================================================================ */

class MockAudioParam {
  public value: number;
  constructor(initial = 0) {
    this.value = initial;
  }
  public setValueAtTime = vi.fn((val: number) => {
    this.value = val;
  });
  public linearRampToValueAtTime = vi.fn((val: number) => {
    this.value = val;
  });
  public exponentialRampToValueAtTime = vi.fn((val: number) => {
    this.value = val;
  });
  public setTargetAtTime = vi.fn((val: number) => {
    this.value = val;
  });
  public cancelScheduledValues = vi.fn();
}

class MockNode {
  public connections: unknown[] = [];
  public disconnected = false;
  public connect = vi.fn((dest: unknown) => {
    this.connections.push(dest);
    return dest;
  });
  public disconnect = vi.fn(() => {
    this.disconnected = true;
  });
}

class MockGainNode extends MockNode {
  public gain = new MockAudioParam(1);
}

class MockAnalyserNode extends MockNode {
  public fftSize = 2048;
  public smoothingTimeConstant = 0.8;
  public minDecibels = -100;
  public maxDecibels = -30;
  public nextFreqBins: Uint8Array = new Uint8Array(128);
  public getByteFrequencyData = vi.fn((target: Uint8Array) => {
    const len = Math.min(target.length, this.nextFreqBins.length);
    for (let i = 0; i < len; i++) {
      target[i] = this.nextFreqBins[i];
    }
  });
  public getByteTimeDomainData = vi.fn((target: Uint8Array) => {
    target.fill(128);
  });
}

class MockBufferSourceNode extends MockNode {
  public buffer: AudioBuffer | null = null;
  public onended: (() => void) | null = null;
  public start = vi.fn();
  public stop = vi.fn();
  public triggerEnded(): void {
    this.onended?.();
  }
}

class MockBgmAudioContext {
  public state: AudioContextState = 'running';
  public onstatechange: (() => void) | null = null;
  public currentTime = 1.0;
  public sampleRate = 48_000;
  public destination = new MockNode();

  public gains: MockGainNode[] = [];
  public analysers: MockAnalyserNode[] = [];
  public bufferSources: MockBufferSourceNode[] = [];
  public decodeCalls = 0;

  public createGain = vi.fn(() => {
    const n = new MockGainNode();
    this.gains.push(n);
    return n as unknown as GainNode;
  });

  public createAnalyser = vi.fn(() => {
    const n = new MockAnalyserNode();
    this.analysers.push(n);
    return n as unknown as AnalyserNode;
  });

  public createBufferSource = vi.fn(() => {
    const n = new MockBufferSourceNode();
    this.bufferSources.push(n);
    return n as unknown as AudioBufferSourceNode;
  });

  public createBiquadFilter = vi.fn(() => {
    const n = new MockNode() as unknown as Record<string, unknown>;
    n.type = 'lowpass';
    n.frequency = new MockAudioParam(1000);
    n.Q = new MockAudioParam(1);
    n.gain = new MockAudioParam(0);
    return n as unknown as BiquadFilterNode;
  });

  public createDynamicsCompressor = vi.fn(() => {
    const n = new MockNode() as unknown as Record<string, unknown>;
    n.threshold = new MockAudioParam(0);
    n.knee = new MockAudioParam(0);
    n.ratio = new MockAudioParam(1);
    n.attack = new MockAudioParam(0);
    n.release = new MockAudioParam(0);
    return n as unknown as DynamicsCompressorNode;
  });

  public decodeAudioData = vi.fn(async (_buf: ArrayBuffer) => {
    this.decodeCalls += 1;
    return {
      duration: 18,
      length: 48_000 * 18,
      numberOfChannels: 2,
      sampleRate: 48_000,
    } as unknown as AudioBuffer;
  });

  public resume = vi.fn(async () => {
    this.state = 'running';
    this.onstatechange?.();
  });

  public close = vi.fn(async () => {
    this.state = 'closed';
  });
}

/* ============================================================================
 * 1. ScalableBgmSelector Tests
 * ============================================================================ */

describe('ScalableBgmSelector — Anti-Repeat Rotation, Mood Weighting & Hot-Drop Priority', () => {
  it('handles 0 and 1 track libraries gracefully', () => {
    const empty = new ScalableBgmSelector([], makeSeededRng(1));
    expect(empty.pickNext('UP')).toBeNull();

    const single = new ScalableBgmSelector([makeTrack(1, 'ANY')], makeSeededRng(2));
    expect(single.pickNext('UP')?.id).toBe('track_1');
    expect(single.pickNext('UP')?.id).toBe('track_1');
    expect(single.pickNext('DOWN')?.id).toBe('track_1');
  });

  it('guarantees zero back-to-back repeats and full fair rotation across 3 tracks', () => {
    const tracks = [makeTrack(1, 'ANY'), makeTrack(2, 'ANY'), makeTrack(3, 'ANY')];
    const selector = new ScalableBgmSelector(tracks, makeSeededRng(42));

    const picks: string[] = [];
    for (let i = 0; i < 30; i++) {
      const picked = selector.pickNext(i % 2 === 0 ? 'UP' : 'DOWN');
      expect(picked).not.toBeNull();
      picks.push(picked!.id);
    }

    // Zero back-to-back repeats across all 30 triggers
    for (let i = 1; i < picks.length; i++) {
      expect(picks[i]).not.toBe(picks[i - 1]);
    }

    // Fair distribution across all 3 tracks
    const counts = new Map<string, number>();
    for (const id of picks) counts.set(id, (counts.get(id) ?? 0) + 1);
    expect(counts.size).toBe(3);
    for (const cnt of counts.values()) {
      expect(cnt).toBeGreaterThanOrEqual(7);
      expect(cnt).toBeLessThanOrEqual(13);
    }
  });

  it('scales cleanly to 50 tracks with full cycle coverage, zero back-to-back repeats, and LRU spacing', () => {
    const tracks = Array.from({ length: 50 }, (_, i) => makeTrack(i + 1, 'ANY'));
    const selector = new ScalableBgmSelector(tracks, makeSeededRng(99));

    // First 50 picks must cover ALL 50 unique tracks exactly once (100% fair cycle)
    const cycle1: string[] = [];
    for (let i = 0; i < 50; i++) {
      const picked = selector.pickNext('UP');
      expect(picked).not.toBeNull();
      cycle1.push(picked!.id);
    }
    expect(new Set(cycle1).size).toBe(50);

    // Next 50 picks also cover all 50 tracks AND avoid repeating any of the last 22 played tracks right at the boundary
    const recentWindow = Math.floor(50 * 0.45); // 22
    const tailOfCycle1 = new Set(cycle1.slice(50 - recentWindow));
    const cycle2: string[] = [];
    for (let i = 0; i < 50; i++) {
      const picked = selector.pickNext('UP');
      expect(picked).not.toBeNull();
      cycle2.push(picked!.id);
    }
    expect(new Set(cycle2).size).toBe(50);
    expect(tailOfCycle1.has(cycle2[0])).toBe(false);

    // Verify ZERO repeats within the 22-track LRU window across the combined 100 picks
    const combined = [...cycle1, ...cycle2];
    for (let i = 1; i < combined.length; i++) {
      expect(combined[i]).not.toBe(combined[i - 1]);
      const windowStart = Math.max(0, i - recentWindow);
      const prevSlice = combined.slice(windowStart, i);
      expect(prevSlice).not.toContain(combined[i]);
    }
  });

  it('applies 2.5× mood weighting, strictly excludes opposite mood unless no compatible tracks exist', () => {
    const tracks: BgmTrackInfo[] = [
      ...Array.from({ length: 4 }, (_, i) => makeTrack(i + 1, 'BULL', { id: `bull_${i}` })),
      ...Array.from({ length: 4 }, (_, i) => makeTrack(i + 10, 'ANY', { id: `any_${i}` })),
      ...Array.from({ length: 4 }, (_, i) => makeTrack(i + 20, 'BEAR', { id: `bear_${i}` })),
    ];
    const selector = new ScalableBgmSelector(tracks, makeSeededRng(2026));

    let bullHitsOnUp = 0;
    let anyHitsOnUp = 0;
    let bearHitsOnUp = 0;
    let lastUpId: string | null = null;
    for (let i = 0; i < 400; i++) {
      const t = selector.pickNext('UP')!;
      expect(t.id).not.toBe(lastUpId);
      lastUpId = t.id;
      if (t.mood === 'BULL') bullHitsOnUp += 1;
      else if (t.mood === 'ANY') anyHitsOnUp += 1;
      else bearHitsOnUp += 1;
    }

    expect(bearHitsOnUp).toBe(0);
    // Expected ratio: 2.5 : 1 (allow sampling margin 1.9 .. 3.2)
    const upRatio = bullHitsOnUp / Math.max(1, anyHitsOnUp);
    expect(upRatio).toBeGreaterThan(1.9);
    expect(upRatio).toBeLessThan(3.2);

    // Opposite-only fallback: if ONLY BEAR tracks exist, UP still plays instead of returning null
    const bearOnly = new ScalableBgmSelector(
      [makeTrack(1, 'BEAR'), makeTrack(2, 'BEAR')],
      makeSeededRng(7)
    );
    const f1 = bearOnly.pickNext('UP');
    const f2 = bearOnly.pickNext('UP');
    expect(f1).not.toBeNull();
    expect(f2).not.toBeNull();
    expect(f2!.id).not.toBe(f1!.id);
  });

  it('bumps newly hot-dropped tracks to the front of the very next cycle', () => {
    const initial = [makeTrack(1, 'ANY'), makeTrack(2, 'ANY'), makeTrack(3, 'ANY')];
    const selector = new ScalableBgmSelector(initial, makeSeededRng(123));

    // Play one track from initial catalog
    const first = selector.pickNext('UP');
    expect(first).not.toBeNull();

    // Hot-drop a brand-new MP3 file into bgm/
    const freshTrack = makeTrack(99, 'ANY', { id: 'brand_new_mp3', filename: '新热曲.mp3' });
    const summary = selector.updateTracks([...initial, freshTrack]);
    expect(summary.added).toHaveLength(1);
    expect(summary.added[0].id).toBe('brand_new_mp3');

    // Very next pick MUST immediately play the newly dropped track!
    const nextPick = selector.pickNext('UP');
    expect(nextPick?.id).toBe('brand_new_mp3');
  });
});

/* ============================================================================
 * 2. BgmBreakoutDetector Tests
 * ============================================================================ */

describe('BgmBreakoutDetector — Dual-Condition Breakouts, Hysteresis, Velocity & Locks', () => {
  it('exports the calmer cooldown, override gate, and velocity window constants', () => {
    expect(BGM_POST_PLAY_COOLDOWN_MS).toBe(35_000);
    expect(BGM_MAJOR_LIMIT_OVERRIDE_MIN_PLAYED_MS).toBe(8_000);
    expect(BGM_VELOCITY_WINDOW_MS).toBe(10_000);
  });

  it('stays completely silent on flat, small, and ordinary moves that previously triggered (+4.2/-4.2 on wide-limit, +2.6/-2.6 on standard-limit, 3.5pts in 10s on wide-limit)', () => {
    const detector = new BgmBreakoutDetector();
    // Initial mount at 100.0
    expect(detector.evaluate(makeSnapshot({ serverTime: 1_000, currentPrice: 100.0 }))).toBeNull();

    const prices = [100.5, 101.2, 101.5, 100.8, 99.2, 98.6, 99.8, 101.4, 98.7, 100.0];
    prices.forEach((p, idx) => {
      const ev = detector.evaluate(
        makeSnapshot({ serverTime: 2_000 + idx * 1_000, currentPrice: p, limitPct: 0.2 })
      );
      expect(ev).toBeNull();
    });

    // Ordinary +4.2 on wide-limit (previously triggered +4 milestone) -> completely silent
    const wideUp42 = new BgmBreakoutDetector();
    expect(wideUp42.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 100.0, limitPct: 0.2 }))).toBeNull();
    expect(wideUp42.evaluate(makeSnapshot({ serverTime: 25_000, currentPrice: 104.2, limitPct: 0.2 }))).toBeNull();

    // Ordinary -4.2 on wide-limit (previously triggered -4 milestone) -> completely silent
    const wideDown42 = new BgmBreakoutDetector();
    expect(wideDown42.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 100.0, limitPct: 0.2 }))).toBeNull();
    expect(wideDown42.evaluate(makeSnapshot({ serverTime: 25_000, currentPrice: 95.8, limitPct: 0.2 }))).toBeNull();

    // Ordinary +2.6 on standard-limit (previously triggered +2.5 milestone) -> completely silent
    const stdUp26 = new BgmBreakoutDetector();
    expect(stdUp26.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 100.0, limitPct: 0.1 }))).toBeNull();
    expect(stdUp26.evaluate(makeSnapshot({ serverTime: 25_000, currentPrice: 102.6, limitPct: 0.1 }))).toBeNull();

    // Ordinary -2.6 on standard-limit (previously triggered -2.5 milestone) -> completely silent
    const stdDown26 = new BgmBreakoutDetector();
    expect(stdDown26.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 100.0, limitPct: 0.1 }))).toBeNull();
    expect(stdDown26.evaluate(makeSnapshot({ serverTime: 25_000, currentPrice: 97.4, limitPct: 0.1 }))).toBeNull();

    // 3.5 pts move in 10s on wide-limit (previously triggered >= 3.0 velocity) -> completely silent
    const wideVel35 = new BgmBreakoutDetector();
    expect(wideVel35.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 98.0, limitPct: 0.2 }))).toBeNull();
    expect(wideVel35.evaluate(makeSnapshot({ serverTime: 20_000, currentPrice: 101.5, limitPct: 0.2 }))).toBeNull();
    expect(wideVel35.evaluate(makeSnapshot({ serverTime: 29_000, currentPrice: 98.0, limitPct: 0.2 }))).toBeNull();
  });

  it('triggers accurately on wide-limit milestones ([8, 14, 20]) and standard-limit milestones ([4.5, 7.5, 10.0])', () => {
    // Wide-limit (高能场) arena
    const wide = new BgmBreakoutDetector();
    expect(wide.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 100.0, limitPct: 0.2 }))).toBeNull();

    // Slow climb across >10s steps (avoids 10s velocity so we isolate milestone behavior)
    expect(wide.evaluate(makeSnapshot({ serverTime: 25_000, currentPrice: 104.2, limitPct: 0.2 }))).toBeNull();
    expect(wide.evaluate(makeSnapshot({ serverTime: 40_000, currentPrice: 107.9, limitPct: 0.2 }))).toBeNull();
    const up8 = wide.evaluate(makeSnapshot({ serverTime: 55_000, currentPrice: 108.0, limitPct: 0.2 }));
    expect(up8).not.toBeNull();
    expect(up8!.direction).toBe('UP');
    expect(up8!.kind).toBe('MILESTONE');
    expect(up8!.thresholdPts).toBe(8);
    expect(up8!.isMajorLimit).toBe(false);
    expect(up8!.label).toBe('🔥 上冲狂飙 +8.0点');

    expect(wide.evaluate(makeSnapshot({ serverTime: 70_000, currentPrice: 112.5, limitPct: 0.2 }))).toBeNull();
    const up14 = wide.evaluate(makeSnapshot({ serverTime: 85_000, currentPrice: 114.1, limitPct: 0.2 }));
    expect(up14).not.toBeNull();
    expect(up14!.direction).toBe('UP');
    expect(up14!.kind).toBe('MILESTONE');
    expect(up14!.thresholdPts).toBe(14);
    expect(up14!.isMajorLimit).toBe(false);
    expect(up14!.label).toBe('🔥 上冲狂飙 +14.0点');

    expect(wide.evaluate(makeSnapshot({ serverTime: 100_000, currentPrice: 117.5, limitPct: 0.2 }))).toBeNull();
    const up20 = wide.evaluate(makeSnapshot({ serverTime: 115_000, currentPrice: 120.0, limitPct: 0.2 }));
    expect(up20).not.toBeNull();
    expect(up20!.direction).toBe('UP');
    expect(up20!.kind).toBe('MILESTONE');
    expect(up20!.thresholdPts).toBe(20);
    expect(up20!.isMajorLimit).toBe(true);
    expect(up20!.label).toBe('🔥 上冲狂飙 +20.0点');

    // Slow drift down to -8.0, -14.0, -20.0
    expect(wide.evaluate(makeSnapshot({ serverTime: 130_000, currentPrice: 110.0, limitPct: 0.2 }))).toBeNull();
    expect(wide.evaluate(makeSnapshot({ serverTime: 145_000, currentPrice: 100.0, limitPct: 0.2 }))).toBeNull();
    expect(wide.evaluate(makeSnapshot({ serverTime: 160_000, currentPrice: 95.8, limitPct: 0.2 }))).toBeNull();
    const down8 = wide.evaluate(makeSnapshot({ serverTime: 175_000, currentPrice: 92.0, limitPct: 0.2 }));
    expect(down8).not.toBeNull();
    expect(down8!.direction).toBe('DOWN');
    expect(down8!.kind).toBe('MILESTONE');
    expect(down8!.thresholdPts).toBe(8);
    expect(down8!.label).toBe('⚡ 下压突袭 -8.0点');

    const down14 = wide.evaluate(makeSnapshot({ serverTime: 190_000, currentPrice: 86.0, limitPct: 0.2 }));
    expect(down14).not.toBeNull();
    expect(down14!.direction).toBe('DOWN');
    expect(down14!.kind).toBe('MILESTONE');
    expect(down14!.thresholdPts).toBe(14);
    expect(down14!.label).toBe('⚡ 下压突袭 -14.0点');

    const down20 = wide.evaluate(makeSnapshot({ serverTime: 205_000, currentPrice: 80.0, limitPct: 0.2 }));
    expect(down20).not.toBeNull();
    expect(down20!.direction).toBe('DOWN');
    expect(down20!.kind).toBe('MILESTONE');
    expect(down20!.thresholdPts).toBe(20);
    expect(down20!.isMajorLimit).toBe(true);
    expect(down20!.label).toBe('⚡ 下压突袭 -20.0点');

    // Standard-limit (标准场) arena
    const std = new BgmBreakoutDetector();
    expect(std.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 100.0, limitPct: 0.1 }))).toBeNull();
    expect(std.evaluate(makeSnapshot({ serverTime: 25_000, currentPrice: 102.6, limitPct: 0.1 }))).toBeNull();
    const up45 = std.evaluate(makeSnapshot({ serverTime: 40_000, currentPrice: 104.5, limitPct: 0.1 }));
    expect(up45).not.toBeNull();
    expect(up45!.direction).toBe('UP');
    expect(up45!.kind).toBe('MILESTONE');
    expect(up45!.thresholdPts).toBe(4.5);
    expect(up45!.label).toBe('🔥 上冲狂飙 +4.5点');

    const up75 = std.evaluate(makeSnapshot({ serverTime: 55_000, currentPrice: 107.5, limitPct: 0.1 }));
    expect(up75).not.toBeNull();
    expect(up75!.direction).toBe('UP');
    expect(up75!.kind).toBe('MILESTONE');
    expect(up75!.thresholdPts).toBe(7.5);
    expect(up75!.label).toBe('🔥 上冲狂飙 +7.5点');

    const up10 = std.evaluate(makeSnapshot({ serverTime: 70_000, currentPrice: 110.0, limitPct: 0.1 }));
    expect(up10).not.toBeNull();
    expect(up10!.direction).toBe('UP');
    expect(up10!.kind).toBe('MILESTONE');
    expect(up10!.thresholdPts).toBe(10);
    expect(up10!.isMajorLimit).toBe(true);
    expect(up10!.label).toBe('🔥 上冲狂飙 +10.0点');

    expect(std.evaluate(makeSnapshot({ serverTime: 90_000, currentPrice: 97.4, limitPct: 0.1 }))).toBeNull();
    const down45 = std.evaluate(makeSnapshot({ serverTime: 110_000, currentPrice: 95.4, limitPct: 0.1 }));
    expect(down45).not.toBeNull();
    expect(down45!.direction).toBe('DOWN');
    expect(down45!.kind).toBe('MILESTONE');
    expect(down45!.thresholdPts).toBe(4.5);
    expect(down45!.label).toBe('⚡ 下压突袭 -4.5点');
  });

  it('prevents rapid re-triggering via widened hysteresis (2.8 pts on wide-limit, 1.6 pts on standard-limit) and re-arms only after deep pullback', () => {
    // Wide-limit hysteresis = 2.8 pts around +8.0 (re-arm threshold <= +5.2)
    const wide = new BgmBreakoutDetector();
    expect(wide.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 100.0, limitPct: 0.2 }))).toBeNull();
    expect(wide.evaluate(makeSnapshot({ serverTime: 25_000, currentPrice: 107.98, limitPct: 0.2 }))).toBeNull();

    // First crossing of +8.0 fires
    const first = wide.evaluate(makeSnapshot({ serverTime: 26_000, currentPrice: 108.02, limitPct: 0.2 }));
    expect(first?.kind).toBe('MILESTONE');
    expect(first?.thresholdPts).toBe(8);

    // Chop around +8.0 down to +5.3 (still above 8.0 - 2.8 = 5.2) MUST NOT re-trigger
    for (const [ts, price] of [
      [27_000, 107.99],
      [28_000, 108.05],
      [29_000, 106.5],
      [30_000, 108.1],
      [31_000, 105.3], // still above 8.0 - 2.8 = 5.2
      [32_000, 108.2],
    ] as const) {
      expect(wide.evaluate(makeSnapshot({ serverTime: ts, currentPrice: price, limitPct: 0.2 }))).toBeNull();
    }

    // Pull back past 2.8pt hysteresis (<= 105.2) then break +8.0 again slowly -> re-arms and fires!
    expect(wide.evaluate(makeSnapshot({ serverTime: 50_000, currentPrice: 105.1, limitPct: 0.2 }))).toBeNull();
    const rearmed = wide.evaluate(makeSnapshot({ serverTime: 65_000, currentPrice: 108.05, limitPct: 0.2 }));
    expect(rearmed).not.toBeNull();
    expect(rearmed!.kind).toBe('MILESTONE');
    expect(rearmed!.thresholdPts).toBe(8);

    // Standard-limit hysteresis = 1.6 pts around +4.5 (re-arm threshold <= +2.9)
    const std = new BgmBreakoutDetector();
    expect(std.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 100.0, limitPct: 0.1 }))).toBeNull();
    expect(std.evaluate(makeSnapshot({ serverTime: 25_000, currentPrice: 104.4, limitPct: 0.1 }))).toBeNull();
    const stdFirst = std.evaluate(makeSnapshot({ serverTime: 26_000, currentPrice: 104.6, limitPct: 0.1 }));
    expect(stdFirst?.thresholdPts).toBe(4.5);

    // Pullback to +3.0 (above 4.5 - 1.6 = 2.9) does NOT re-arm
    expect(std.evaluate(makeSnapshot({ serverTime: 40_000, currentPrice: 103.0, limitPct: 0.1 }))).toBeNull();
    expect(std.evaluate(makeSnapshot({ serverTime: 55_000, currentPrice: 104.6, limitPct: 0.1 }))).toBeNull();

    // Pullback to +2.8 (<= 2.9) re-arms +4.5 cleanly
    expect(std.evaluate(makeSnapshot({ serverTime: 70_000, currentPrice: 102.8, limitPct: 0.1 }))).toBeNull();
    const stdRearmed = std.evaluate(makeSnapshot({ serverTime: 85_000, currentPrice: 104.6, limitPct: 0.1 }));
    expect(stdRearmed?.kind).toBe('MILESTONE');
    expect(stdRearmed?.thresholdPts).toBe(4.5);
  });

  it('triggers on 10-second rapid surge/plunge velocity (>= 5.5 pts on wide-limit, >= 3.2 pts on standard-limit)', () => {
    // Wide-limit (高能场): 5.5 pts within 10s
    const wide = new BgmBreakoutDetector();
    // Mount silently at -4.0 (96.0)
    expect(
      wide.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 96.0, limitPct: 0.2 }))
    ).toBeNull();

    // Surge +5.6 pts in 9s (96.0 -> 101.6; does not cross ±8 milestone, purely velocity!)
    const surge = wide.evaluate(
      makeSnapshot({ serverTime: 19_000, currentPrice: 101.6, limitPct: 0.2 })
    );
    expect(surge).not.toBeNull();
    expect(surge!.direction).toBe('UP');
    expect(surge!.kind).toBe('VELOCITY');
    expect(surge!.thresholdPts).toBe(5.5);
    expect(surge!.deltaPts).toBeCloseTo(5.6, 4);
    expect(surge!.label).toBe('🚀 上冲加速 +5.6点');

    // Plunge -5.5 pts in 8s (101.6 -> 96.1) -> triggers DOWN velocity
    const plunge = wide.evaluate(
      makeSnapshot({ serverTime: 27_000, currentPrice: 96.1, limitPct: 0.2 })
    );
    expect(plunge).not.toBeNull();
    expect(plunge!.direction).toBe('DOWN');
    expect(plunge!.kind).toBe('VELOCITY');
    expect(plunge!.thresholdPts).toBe(5.5);
    expect(plunge!.label).toBe('⚡ 下压猛攻 -5.5点');

    // Moving +5.6 pts over 11s (> 10s window) stays silent
    const slowWide = new BgmBreakoutDetector();
    expect(
      slowWide.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 96.0, limitPct: 0.2 }))
    ).toBeNull();
    expect(
      slowWide.evaluate(makeSnapshot({ serverTime: 16_000, currentPrice: 98.8, limitPct: 0.2 }))
    ).toBeNull();
    expect(
      slowWide.evaluate(makeSnapshot({ serverTime: 21_000, currentPrice: 101.6, limitPct: 0.2 }))
    ).toBeNull();

    // Standard-limit (标准场): 3.2 pts within 10s
    const std = new BgmBreakoutDetector();
    expect(
      std.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 98.0, limitPct: 0.1 }))
    ).toBeNull();

    // 2.5 pts in 8s stays silent (below 3.2 pts)
    expect(
      std.evaluate(makeSnapshot({ serverTime: 18_000, currentPrice: 100.5, limitPct: 0.1 }))
    ).toBeNull();

    // Surge +3.3 pts from 98.0 -> 101.3 within 9s triggers UP velocity
    const stdSurge = std.evaluate(
      makeSnapshot({ serverTime: 19_000, currentPrice: 101.3, limitPct: 0.1 })
    );
    expect(stdSurge).not.toBeNull();
    expect(stdSurge!.direction).toBe('UP');
    expect(stdSurge!.kind).toBe('VELOCITY');
    expect(stdSurge!.thresholdPts).toBe(3.2);
    expect(stdSurge!.label).toBe('🚀 上冲加速 +3.3点');

    // Plunge -3.2 pts in 8s -> triggers DOWN velocity
    const stdPlunge = std.evaluate(
      makeSnapshot({ serverTime: 27_000, currentPrice: 98.1, limitPct: 0.1 })
    );
    expect(stdPlunge).not.toBeNull();
    expect(stdPlunge!.direction).toBe('DOWN');
    expect(stdPlunge!.kind).toBe('VELOCITY');
    expect(stdPlunge!.thresholdPts).toBe(3.2);
    expect(stdPlunge!.label).toBe('⚡ 下压猛攻 -3.2点');
  });

  it('silently seeds initial crossed milestones on F5 / first mount at +10.0 so page open never falsely blasts BGM', () => {
    const detector = new BgmBreakoutDetector();
    // First mount already at +10.0 (+8.0 already crossed!)
    expect(
      detector.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 110.0, limitPct: 0.2 }))
    ).toBeNull();

    // Small wobble at +10.5 still silent (+8.0 was seeded as already triggered)
    expect(
      detector.evaluate(makeSnapshot({ serverTime: 12_000, currentPrice: 110.5, limitPct: 0.2 }))
    ).toBeNull();

    // Crossing the NEXT milestone (+14.0) triggers cleanly
    const next = detector.evaluate(
      makeSnapshot({ serverTime: 26_000, currentPrice: 114.0, limitPct: 0.2 })
    );
    expect(next?.kind).toBe('MILESTONE');
    expect(next?.thresholdPts).toBe(14);
  });

  it('honors SETTLEMENT/paused silence, active playback lock, major limit override after >=8s, and 35s cooldown', () => {
    const detector = new BgmBreakoutDetector();
    detector.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 100.0, limitPct: 0.2 }));

    // Paused -> silent even at +8.5
    expect(
      detector.evaluate(
        makeSnapshot({ serverTime: 25_000, currentPrice: 108.5, paused: true, limitPct: 0.2 })
      )
    ).toBeNull();

    // SETTLEMENT -> silent
    expect(
      detector.evaluate(
        makeSnapshot({
          serverTime: 40_000,
          currentPrice: 114.5,
          phase: 'SETTLEMENT',
          limitPct: 0.2,
        })
      )
    ).toBeNull();

    // Active playback (< 8s played) blocks normal +8.0 crossing
    expect(
      detector.evaluate(
        makeSnapshot({ serverTime: 55_000, currentPrice: 108.2, limitPct: 0.2 }),
        { playing: true, playedMs: 6_000, msSinceEnded: 0 }
      )
    ).toBeNull();

    // Post-track cooldown (< 35_000ms, including 15_000ms and 34_000ms) blocks +14.0 crossing
    expect(
      detector.evaluate(
        makeSnapshot({ serverTime: 70_000, currentPrice: 114.2, limitPct: 0.2 }),
        { playing: false, playedMs: 0, msSinceEnded: BGM_POST_PLAY_COOLDOWN_MS - 1_000 }
      )
    ).toBeNull();

    // Active playback < 8s (e.g. 7_500ms) STILL blocks major LIMIT_UP (+20.0) override
    const limitGateDetector = new BgmBreakoutDetector();
    limitGateDetector.evaluate(makeSnapshot({ serverTime: 10_000, currentPrice: 100.0, limitPct: 0.2 }));
    expect(
      limitGateDetector.evaluate(
        makeSnapshot({
          serverTime: 25_000,
          currentPrice: 120.0,
          limitState: 'LIMIT_UP',
          limitPct: 0.2,
        }),
        { playing: true, playedMs: BGM_MAJOR_LIMIT_OVERRIDE_MIN_PLAYED_MS - 500, msSinceEnded: 0 }
      )
    ).toBeNull();

    // Active playback >= 8s ALLOWS major LIMIT_UP (+20.0) climax override!
    const limitOverride = detector.evaluate(
      makeSnapshot({
        serverTime: 85_000,
        currentPrice: 120.0,
        limitState: 'LIMIT_UP',
        limitPct: 0.2,
      }),
      { playing: true, playedMs: BGM_MAJOR_LIMIT_OVERRIDE_MIN_PLAYED_MS + 500, msSinceEnded: 0 }
    );
    expect(limitOverride).not.toBeNull();
    expect(limitOverride!.isMajorLimit).toBe(true);
    expect(limitOverride!.thresholdPts).toBe(20);

    // After 35s cooldown expires (>= 35_000ms) on a fresh round, milestones trigger normally again
    detector.evaluate(
      makeSnapshot({ roundId: 2, serverTime: 100_000, currentPrice: 100.0, limitPct: 0.2 }),
      IDLE_PLAYBACK_LOCK
    );
    const afterCooldown = detector.evaluate(
      makeSnapshot({ roundId: 2, serverTime: 115_000, currentPrice: 108.1, limitPct: 0.2 }),
      { playing: false, playedMs: 0, msSinceEnded: BGM_POST_PLAY_COOLDOWN_MS + 100 }
    );
    expect(afterCooldown).not.toBeNull();
    expect(afterCooldown!.thresholdPts).toBe(8);
  });

  it('stays completely silent when nobody is buying or selling (even with CASH spectators) and never retroactively blasts when trading resumes', () => {
    const idleOverrides = {
      activeBuyers: 0,
      activeSellers: 0,
      buyOrderCount10s: 0,
      sellOrderCount10s: 0,
      windowBuyPower: 0,
      windowSellPower: 0,
      bullCount: 0,
      bearCount: 0,
      cashCount: 5,
    };

    // Direct helper check: CASH-only spectators => false; any position/order/windowPower > 0.01 => true
    expect(hasActiveBgmTradingActivity(makeSnapshot(idleOverrides))).toBe(false);
    expect(
      hasActiveBgmTradingActivity(makeSnapshot({ ...idleOverrides, windowBuyPower: 0.01 }))
    ).toBe(false);
    expect(
      hasActiveBgmTradingActivity(makeSnapshot({ ...idleOverrides, activeBuyers: 1 }))
    ).toBe(true);
    expect(
      hasActiveBgmTradingActivity(makeSnapshot({ ...idleOverrides, bearCount: 1 }))
    ).toBe(true);
    expect(
      hasActiveBgmTradingActivity(makeSnapshot({ ...idleOverrides, sellOrderCount10s: 1 }))
    ).toBe(true);
    expect(
      hasActiveBgmTradingActivity(makeSnapshot({ ...idleOverrides, windowSellPower: 0.5 }))
    ).toBe(true);

    // 1. Silent across +8.5, -8.5, +20.0 (LIMIT_UP), and a rapid 6.5-pt 5s spike when nobody trades
    const detector = new BgmBreakoutDetector();
    expect(
      detector.evaluate(
        makeSnapshot({ ...idleOverrides, serverTime: 10_000, currentPrice: 100.0, limitPct: 0.2 })
      )
    ).toBeNull();
    expect(
      detector.evaluate(
        makeSnapshot({ ...idleOverrides, serverTime: 25_000, currentPrice: 108.5, limitPct: 0.2 })
      )
    ).toBeNull();
    expect(
      detector.evaluate(
        makeSnapshot({ ...idleOverrides, serverTime: 40_000, currentPrice: 91.5, limitPct: 0.2 })
      )
    ).toBeNull();
    expect(
      detector.evaluate(
        makeSnapshot({
          ...idleOverrides,
          serverTime: 55_000,
          currentPrice: 120.0,
          limitState: 'LIMIT_UP',
          limitPct: 0.2,
        })
      )
    ).toBeNull();

    // Rapid 6.5-pt 5s spike while idle -> still silent
    expect(
      detector.evaluate(
        makeSnapshot({ ...idleOverrides, serverTime: 70_000, currentPrice: 100.0, limitPct: 0.2 })
      )
    ).toBeNull();
    expect(
      detector.evaluate(
        makeSnapshot({ ...idleOverrides, serverTime: 75_000, currentPrice: 106.5, limitPct: 0.2 })
      )
    ).toBeNull();

    // Same-round silent drift to +9.0 (past +8.0 milestone) -> still silent, seeds +8.0
    expect(
      detector.evaluate(
        makeSnapshot({ ...idleOverrides, serverTime: 78_000, currentPrice: 109.0, limitPct: 0.2 })
      )
    ).toBeNull();

    // 2. Trader starts buying while price sits at +9.0 from the silent period (same round):
    // MUST NOT retroactively blast the stale +8.0 milestone!
    const activeBuyerOverrides = {
      activeBuyers: 1,
      activeSellers: 0,
      buyOrderCount10s: 1,
      sellOrderCount10s: 0,
      windowBuyPower: 500,
      windowSellPower: 0,
      bullCount: 1,
      bearCount: 0,
      cashCount: 4,
    };
    expect(
      detector.evaluate(
        makeSnapshot({
          ...activeBuyerOverrides,
          serverTime: 80_000,
          currentPrice: 109.0,
          limitPct: 0.2,
        })
      )
    ).toBeNull();

    // Then fires cleanly when a genuine active-trading milestone breakout (+14.2) occurs
    const activeMilestone = detector.evaluate(
      makeSnapshot({
        ...activeBuyerOverrides,
        serverTime: 96_000,
        currentPrice: 114.2,
        limitPct: 0.2,
      })
    );
    expect(activeMilestone).not.toBeNull();
    expect(activeMilestone!.direction).toBe('UP');
    expect(activeMilestone!.kind).toBe('MILESTONE');
    expect(activeMilestone!.thresholdPts).toBe(14);

    // Round-switch fast-path opening already past +8.0 while nobody trades -> silently seeded,
    // and later trader entry at +9.0 does NOT retroactively blast +8.0
    expect(
      detector.evaluate(
        makeSnapshot({
          ...idleOverrides,
          roundId: 2,
          serverTime: 110_000,
          currentPrice: 109.0,
          limitPct: 0.2,
        })
      )
    ).toBeNull();
    expect(
      detector.evaluate(
        makeSnapshot({
          ...activeBuyerOverrides,
          roundId: 2,
          serverTime: 112_000,
          currentPrice: 109.0,
          limitPct: 0.2,
        })
      )
    ).toBeNull();

    // And a fresh 5.8-pt 6s surge after trading resumes fires VELOCITY cleanly
    const velocityDetector = new BgmBreakoutDetector();
    expect(
      velocityDetector.evaluate(
        makeSnapshot({ ...idleOverrides, serverTime: 10_000, currentPrice: 100.0, limitPct: 0.2 })
      )
    ).toBeNull();
    // Silent drift to +1.5 (does not leave stale anchor at 100.0)
    expect(
      velocityDetector.evaluate(
        makeSnapshot({ ...idleOverrides, serverTime: 14_000, currentPrice: 101.5, limitPct: 0.2 })
      )
    ).toBeNull();
    // Trader enters at +1.5 -> silent
    expect(
      velocityDetector.evaluate(
        makeSnapshot({
          ...activeBuyerOverrides,
          serverTime: 16_000,
          currentPrice: 101.5,
          limitPct: 0.2,
        })
      )
    ).toBeNull();
    // Fresh +5.8-pt surge in 6s (101.5 -> 107.3, below +8.0 milestone) -> triggers UP velocity!
    const freshVelocity = velocityDetector.evaluate(
      makeSnapshot({
        ...activeBuyerOverrides,
        serverTime: 22_000,
        currentPrice: 107.3,
        limitPct: 0.2,
      })
    );
    expect(freshVelocity).not.toBeNull();
    expect(freshVelocity!.direction).toBe('UP');
    expect(freshVelocity!.kind).toBe('VELOCITY');
    expect(freshVelocity!.thresholdPts).toBe(5.5);
    expect(freshVelocity!.deltaPts).toBeCloseTo(5.8, 4);
  });
});

/* ============================================================================
 * 3. FFT Kick Detection, Bounded LRU Decode Cache & StageAudioEngine Sync Tests
 * ============================================================================ */

describe('BgmRhythmPlayer — Real-Time FFT Kick Detection, LRU Cache & StageAudioEngine Sync', () => {
  let latestCtx: MockBgmAudioContext | null = null;
  let originalAudioContext: unknown;

  beforeEach(() => {
    latestCtx = null;
    const scope = (typeof window !== 'undefined' ? window : globalThis) as Record<string, unknown>;
    originalAudioContext = scope.AudioContext;
    scope.AudioContext = class extends MockBgmAudioContext {
      constructor() {
        super();
        latestCtx = this;
      }
    };
  });

  afterEach(() => {
    const scope = (typeof window !== 'undefined' ? window : globalThis) as Record<string, unknown>;
    if (originalAudioContext === undefined) {
      delete scope.AudioContext;
    } else {
      scope.AudioContext = originalAudioContext;
    }
  });

  it('detects bass kick spikes on sampleRhythmState, flips kickSide cleanly, and decays smoothly to 0', () => {
    const analyser = new MockAnalyserNode();
    let fakeNow = 1_000;
    const player = new BgmRhythmPlayer({ nowProvider: () => fakeNow });
    player.attachAnalyser(analyser as unknown as AnalyserNode);

    // Prime baseline with quiet sub-bass frames (isPlaying = true via analyzeFrequencyFrame)
    const quietBins = new Uint8Array(128);
    quietBins[0] = 28;
    quietBins[1] = 26;
    quietBins[2] = 22;
    quietBins[5] = 40;

    for (let i = 0; i < 12; i++) {
      fakeNow += 16;
      const st = player.analyzeFrequencyFrame(quietBins, fakeNow, true);
      expect(st.kickBeat).toBeLessThan(0.1);
      expect(st.kickSide).toBe(1);
    }

    // Deliver punchy drum kick spike in sub-bass bins 0..2
    const kickBins = new Uint8Array(128);
    kickBins[0] = 235;
    kickBins[1] = 225;
    kickBins[2] = 190;
    kickBins[6] = 120;
    kickBins[18] = 150;

    fakeNow += 16;
    const hit1 = player.analyzeFrequencyFrame(kickBins, fakeNow, true);
    expect(hit1.kickBeat).toBe(1);
    expect(hit1.kickSide).toBe(-1);
    expect(hit1.bass).toBeGreaterThan(0.75);
    expect(hit1.energy).toBeGreaterThan(0.5);
    expect(hit1.bands).toHaveLength(8);
    for (const b of hit1.bands) {
      expect(Number.isFinite(b)).toBe(true);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(1);
    }

    // Immediate next frames decay smoothly via Math.exp(-dt * 9.5) and respect 310ms debounce
    fakeNow += 40;
    const midDecay = player.analyzeFrequencyFrame(quietBins, fakeNow, true);
    expect(midDecay.kickBeat).toBeGreaterThan(0.5);
    expect(midDecay.kickBeat).toBeLessThan(0.9);
    expect(midDecay.kickSide).toBe(-1);

    // Advance past 310ms kick debounce + let kick decay down
    for (let i = 0; i < 12; i++) {
      fakeNow += 30;
      player.analyzeFrequencyFrame(quietBins, fakeNow, true);
    }
    const afterDecay = player.analyzeFrequencyFrame(quietBins, fakeNow + 30, true);
    expect(afterDecay.kickBeat).toBeLessThan(0.08);

    // Second kick flips kickSide back from -1 -> +1
    fakeNow += BGM_KICK_MIN_INTERVAL_MS + 40;
    const hit2 = player.analyzeFrequencyFrame(kickBins, fakeNow, true);
    expect(hit2.kickBeat).toBe(1);
    expect(hit2.kickSide).toBe(1);

    // When playback stops, state decays cleanly to finite 0s
    for (let i = 0; i < 40; i++) {
      fakeNow += 30;
      player.analyzeFrequencyFrame(quietBins, fakeNow, false);
    }
    const idle = player.analyzeFrequencyFrame(quietBins, fakeNow + 30, false);
    expect(idle.playing).toBe(false);
    expect(idle.kickBeat).toBe(0);
    expect(idle.intensity).toBe(0);
    expect(idle.energy).toBe(0);
    expect(idle.groove).toBe(0);

    player.dispose();
  });

  it('keeps firing real kicks and smooth groove across a full 16-second loud saturated-bass track (0.78–0.92 bass floor)', () => {
    const player = new BgmRhythmPlayer();
    const bins = new Uint8Array(128);
    const dtMs = 1000 / 60;
    const totalFrames = 960; // 16 seconds @ 60fps
    const hitsPer2SecBucket = new Array<number>(8).fill(0);

    let prevSide = 1;
    let sideFlips = 0;
    let maxGroove = -Infinity;
    let minGroove = Infinity;
    let fakeNow = 10_000;

    for (let f = 0; f < totalFrames; f++) {
      const tSec = (f * dtMs) / 1000;
      // Compressed Douyin BGM: sustained high sub-bass bed (0.78..0.82) + kicks every ~0.40s
      // + offbeat snare/mid transients every ~0.80s (previously 100% locked out after ~1.7s!).
      const beatPhase400 = (tSec % 0.4) / 0.4;
      const snarePhase800 = ((tSec + 0.2) % 0.8) / 0.8;
      const isKickFrame = beatPhase400 < 0.08; // ~32ms punchy kick attack
      const isSnareFrame = snarePhase800 < 0.06;

      // Bass oscillates cleanly between 0.78 (199) and 0.91 (232)
      const bassLevel = isKickFrame ? 232 : 200;
      const midLevel = isSnareFrame ? 205 : 138;
      const highLevel = isSnareFrame ? 175 : 92;

      bins.fill(0);
      bins[0] = bassLevel;
      bins[1] = bassLevel - 4;
      bins[2] = bassLevel - 8;
      for (let k = 3; k <= 10; k++) bins[k] = midLevel;
      for (let k = 11; k <= 36; k++) bins[k] = highLevel;

      fakeNow += dtMs;
      const st = player.analyzeFrequencyFrame(bins, fakeNow, true);

      if (st.kickSide !== prevSide) {
        sideFlips += 1;
        prevSide = st.kickSide;
        const bucket = Math.min(7, Math.floor(tSec / 2));
        hitsPer2SecBucket[bucket] += 1;
      }
      if (st.groove > maxGroove) maxGroove = st.groove;
      if (st.groove < minGroove) minGroove = st.groove;
      expect(Number.isFinite(st.groove)).toBe(true);
      expect(st.groove).toBeGreaterThanOrEqual(-1);
      expect(st.groove).toBeLessThanOrEqual(1);
    }

    // MUST lock tightly to the real 150 BPM kick (2.5 hits/sec -> 32..44 hits in 16s, NOT 4Hz+ snare chatter!)
    for (let b = 0; b < 8; b++) {
      expect(hitsPer2SecBucket[b], `2s bucket #${b} (${b * 2}..${(b + 1) * 2}s) died`).toBeGreaterThanOrEqual(3);
    }
    const hitsPerSec = sideFlips / 16;
    expect(hitsPerSec).toBeGreaterThanOrEqual(1.5);
    expect(hitsPerSec).toBeLessThanOrEqual(2.8);
    expect(sideFlips).toBeGreaterThanOrEqual(32);
    expect(sideFlips).toBeLessThanOrEqual(45);
    expect(maxGroove).toBeGreaterThan(0.4);
    expect(minGroove).toBeLessThan(-0.4);

    // Stopping decays kickBeat, intensity, and groove cleanly back to exact 0
    bins.fill(0);
    for (let i = 0; i < 45; i++) {
      fakeNow += 30;
      player.analyzeFrequencyFrame(bins, fakeNow, false);
    }
    const stopped = player.analyzeFrequencyFrame(bins, fakeNow + 30, false);
    expect(stopped.playing).toBe(false);
    expect(stopped.kickBeat).toBe(0);
    expect(stopped.intensity).toBe(0);
    expect(stopped.groove).toBe(0);

    player.dispose();
  });

  it('keeps pulsing on an extreme flat brickwall wall-of-sound (10s) while keeping quiet baselines silent', () => {
    // 1. Flat 0dBFS brickwall chorus with ZERO transient dips
    const loudPlayer = new BgmRhythmPlayer();
    const flatLoudBins = new Uint8Array(128);
    flatLoudBins[0] = Math.round(0.88 * 255);
    flatLoudBins[1] = Math.round(0.88 * 255);
    flatLoudBins[2] = Math.round(0.88 * 255);
    for (let k = 3; k <= 10; k++) flatLoudBins[k] = Math.round(0.72 * 255);
    for (let k = 11; k <= 36; k++) flatLoudBins[k] = Math.round(0.6 * 255);

    const dtMs = 1000 / 60;
    const totalFrames = 600; // 10 seconds @ 60fps
    const loudHitsPer2Sec = new Array<number>(5).fill(0);
    let prevSide = 1;
    let peakKickAfter2s = 0;
    let fakeNow = 20_000;

    let totalLoudHits = 0;
    for (let f = 0; f < totalFrames; f++) {
      const tSec = (f * dtMs) / 1000;
      fakeNow += dtMs;
      const st = loudPlayer.analyzeFrequencyFrame(flatLoudBins, fakeNow, true);
      if (st.kickSide !== prevSide) {
        prevSide = st.kickSide;
        totalLoudHits += 1;
        const bucket = Math.min(4, Math.floor(tSec / 2));
        loudHitsPer2Sec[bucket] += 1;
      }
      if (tSec >= 2 && st.kickBeat > peakKickAfter2s) {
        peakKickAfter2s = st.kickBeat;
      }
    }

    // Conservative >=1150ms flat-drone fallback keeps pulsing across every 2s window in seconds 2..10
    // (never freezes dead, and stays slow enough that it never interferes with real 0.38–0.85s beats)
    for (let b = 1; b < 5; b++) {
      expect(loudHitsPer2Sec[b], `brickwall bucket ${b * 2}..${(b + 1) * 2}s froze`).toBeGreaterThanOrEqual(1);
    }
    expect(totalLoudHits).toBeGreaterThanOrEqual(7);
    expect(totalLoudHits).toBeLessThanOrEqual(11);
    expect(peakKickAfter2s).toBeGreaterThan(0.7);
    loudPlayer.dispose();

    // 2. Quiet baseline stays completely silent across all 10 seconds (< 0.1)
    const quietPlayer = new BgmRhythmPlayer();
    const quietBins = new Uint8Array(128);
    quietBins[0] = 28;
    quietBins[1] = 26;
    quietBins[2] = 22;
    quietBins[5] = 40;

    let quietNow = 30_000;
    for (let f = 0; f < totalFrames; f++) {
      quietNow += dtMs;
      const st = quietPlayer.analyzeFrequencyFrame(quietBins, quietNow, true);
      expect(st.kickBeat).toBeLessThan(0.1);
      expect(st.kickSide).toBe(1);
    }
    quietPlayer.dispose();
  });

  it('rejects rapid 8Hz vocal & hi-hat spikes in bins 10..40 over steady bass instead of false-triggering at 4Hz+', () => {
    const dtMs = 1000 / 60;
    const totalFrames = 600; // 10 seconds @ 60fps

    // Case A: Steady 0.65 bass bed + wild 8Hz vocal/hi-hat spikes (every 125ms) in bins 10..40
    // Must NEVER false-trigger at 3–4Hz+ on vocal chatter (at most conservative >=1150ms drone fallback)
    const steadyHighBassPlayer = new BgmRhythmPlayer();
    const binsA = new Uint8Array(128);
    let prevSideA = 1;
    let hitsA = 0;
    let fakeNowA = 40_000;

    for (let f = 0; f < totalFrames; f++) {
      const tSec = (f * dtMs) / 1000;
      const vocalSpike = ((tSec * 8) % 1) < 0.25; // 8Hz rapid vocal syllables / hi-hats
      binsA.fill(0);
      binsA[0] = Math.round(0.65 * 255);
      binsA[1] = Math.round(0.65 * 255);
      binsA[2] = Math.round(0.65 * 255);
      for (let k = 3; k <= 7; k++) binsA[k] = 96;
      for (let k = 10; k <= 40; k++) binsA[k] = vocalSpike ? 245 : 42;

      fakeNowA += dtMs;
      const st = steadyHighBassPlayer.analyzeFrequencyFrame(binsA, fakeNowA, true);
      if (st.kickSide !== prevSideA) {
        prevSideA = st.kickSide;
        hitsA += 1;
      }
      // Verify groove is strictly beat-locked (0 whenever kickBeat has decayed to 0)
      if (st.kickBeat === 0) {
        expect(st.groove).toBe(0);
      }
    }
    expect(hitsA / 10).toBeLessThan(1.1);
    steadyHighBassPlayer.dispose();

    // Case B: Moderate steady 0.50 bass bed + wild 8Hz vocal/hi-hat spikes in bins 10..40
    // Must produce ZERO false triggers across the entire 10 seconds!
    const moderateBassPlayer = new BgmRhythmPlayer();
    const binsB = new Uint8Array(128);
    let prevSideB = 1;
    let hitsB = 0;
    let fakeNowB = 60_000;

    for (let f = 0; f < totalFrames; f++) {
      const tSec = (f * dtMs) / 1000;
      const vocalSpike = ((tSec * 8) % 1) < 0.25;
      binsB.fill(0);
      binsB[0] = Math.round(0.5 * 255);
      binsB[1] = Math.round(0.5 * 255);
      binsB[2] = Math.round(0.5 * 255);
      for (let k = 3; k <= 7; k++) binsB[k] = 90;
      for (let k = 10; k <= 40; k++) binsB[k] = vocalSpike ? 250 : 35;

      fakeNowB += dtMs;
      const st = moderateBassPlayer.analyzeFrequencyFrame(binsB, fakeNowB, true);
      if (st.kickSide !== prevSideB) {
        prevSideB = st.kickSide;
        hitsB += 1;
      }
    }
    expect(hitsB).toBe(0);
    moderateBassPlayer.dispose();
  });

  it('guards sampleRhythmState against same-frame backward timestamps (rAF vs performance.now()) without double-stepping or zeroing flux', async () => {
    const track = makeTrack(1, 'ANY');
    const mockFetch = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(64),
    }));

    const engine = new StageAudioEngine(true);
    expect(engine.unlock()).toBe(true);
    const ctx = latestCtx!;

    const player = new BgmRhythmPlayer({
      getAudioBus: () => engine.getContextAndBus(),
      fetchFn: mockFetch as unknown as typeof fetch,
      nowProvider: () => 10_000,
    });
    player.setTracks([track]);

    const started = await player.trigger('UP', '🔥 上冲狂飙 +8.0点', track.id);
    expect(started).toBe(true);

    const analyser = ctx.analysers.find((a) => a.fftSize === BGM_ANALYSER_FFT_SIZE)!;
    expect(analyser).toBeDefined();

    // Frame 0 warmup at t = 10_000 (quiet)
    analyser.nextFreqBins = new Uint8Array(128);
    analyser.nextFreqBins[0] = 28;
    analyser.nextFreqBins[1] = 26;
    analyser.nextFreqBins[2] = 22;
    player.sampleRhythmState(10_000);
    expect(analyser.getByteFrequencyData).toHaveBeenCalledTimes(1);

    // Frame 1 at t = 10_016 (performance.now()) with strong kick spike
    analyser.nextFreqBins[0] = 240;
    analyser.nextFreqBins[1] = 230;
    analyser.nextFreqBins[2] = 200;
    const hit = player.sampleRhythmState(10_016);
    expect(analyser.getByteFrequencyData).toHaveBeenCalledTimes(2);
    expect(hit.kickBeat).toBe(1);
    expect(hit.kickSide).toBe(-1);

    // Immediately receive an earlier rAF vsync timestamp (t = 10_009, 7ms behind performance.now())
    // MUST return cached frame WITHOUT reading FFT twice or overwriting lastSampleAtMs backwards!
    const cachedBackward = player.sampleRhythmState(10_009);
    expect(analyser.getByteFrequencyData).toHaveBeenCalledTimes(2);
    expect(cachedBackward.kickBeat).toBe(1);
    expect(cachedBackward.kickSide).toBe(-1);

    // Subsequent call at t = 10_020 (4ms after 10_016, even though 11ms after 10_009)
    // proves lastSampleAtMs remained anchored at 10_016 and was NOT pulled back to 10_009!
    const stillCached = player.sampleRhythmState(10_020);
    expect(analyser.getByteFrequencyData).toHaveBeenCalledTimes(2);
    expect(stillCached.kickBeat).toBe(1);

    // Next real 60fps frame at t = 10_032 advances cleanly
    analyser.nextFreqBins[0] = 30;
    analyser.nextFreqBins[1] = 28;
    analyser.nextFreqBins[2] = 24;
    const nextFrame = player.sampleRhythmState(10_032);
    expect(analyser.getByteFrequencyData).toHaveBeenCalledTimes(3);
    expect(nextFrame.kickBeat).toBeLessThan(1);
    expect(nextFrame.kickBeat).toBeGreaterThan(0.7);

    player.dispose();
    engine.dispose();
  });

  it('connects bgmGain(0.56) -> bgmAnalyser(fftSize=256) -> compressor, enforces 16-buffer LRU cap, and drives StageAudioEngine FeverPulseState live from FFT', async () => {
    const tracks = Array.from({ length: 20 }, (_, i) => makeTrack(i + 1, 'ANY'));
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/bgm/list') {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            data: { tracks, directory: 'bgm', scannedAt: 123_456 },
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(64),
      } as unknown as Response;
    });

    const engine = new StageAudioEngine(true);
    expect(engine.unlock()).toBe(true);
    const ctx = latestCtx!;

    // Inject catalog & fetch through a dedicated player wired to engine.getContextAndBus()
    const bgmPlayer = engine.getBgmPlayer();
    bgmPlayer.setTracks(tracks);

    // Trigger 18 distinct tracks via a standalone player with mockFetch to verify 16-buffer LRU cap
    const cachePlayer = new BgmRhythmPlayer({
      getAudioBus: () => engine.getContextAndBus(),
      fetchFn: mockFetch as unknown as typeof fetch,
      rng: makeSeededRng(11),
    });
    const catalog = await cachePlayer.refreshCatalog();
    expect(catalog?.tracks).toHaveLength(20);

    for (let i = 0; i < 18; i++) {
      const played = await cachePlayer.trigger('UP', '🔥 上冲狂飙 +8.0点', tracks[i].id);
      expect(played).toBe(true);
    }
    expect(cachePlayer.getDecodedCacheSize()).toBe(BGM_MAX_DECODED_BUFFERS);

    // Check WebAudio chain parameters
    const bgmGain = ctx.gains.find((g) => Math.abs(g.gain.value - BGM_DEFAULT_GAIN) < 0.001);
    const bgmAnalyser = ctx.analysers.find((a) => a.fftSize === BGM_ANALYSER_FFT_SIZE);
    expect(bgmGain).toBeDefined();
    expect(bgmAnalyser).toBeDefined();
    expect(bgmAnalyser!.smoothingTimeConstant).toBeCloseTo(BGM_ANALYSER_SMOOTHING, 4);
    expect(bgmAnalyser!.minDecibels).toBe(BGM_ANALYSER_MIN_DECIBELS);
    expect(bgmAnalyser!.maxDecibels).toBe(BGM_ANALYSER_MAX_DECIBELS);
    expect(bgmGain!.connections).toContain(bgmAnalyser);

    // Test StageAudioEngine's integrated bgmPlayer driving FeverPulseState on live FFT spikes!
    const origFetch = globalThis.fetch;
    globalThis.fetch = mockFetch as unknown as typeof fetch;
    try {
      const started = await engine.triggerBgm('DOWN', '⚡ 下压突袭 -8.0点', tracks[0].id);
      expect(started).toBe(true);

      const engineAnalyser = ctx.analysers[ctx.analysers.length - 1];
      engineAnalyser.nextFreqBins = new Uint8Array(128);
      // Warmup frame
      engine.getBgmRhythmState(10_000);

      // Kick hit frame
      engineAnalyser.nextFreqBins[0] = 240;
      engineAnalyser.nextFreqBins[1] = 230;
      engineAnalyser.nextFreqBins[2] = 200;

      const fever = engine.getFeverPulseState(10_050);
      expect(fever.active).toBe(true);
      expect(fever.theme).toBe('BEAR_ALARM');
      expect(fever.beat).toBeGreaterThan(0.7);
      expect(fever.energy).toBeGreaterThan(0.4);

      // Verify TradingFloorCanvas crowd beat hop reacts to this live FeverPulseState
      const dance = computeActorBgmDanceMotion({
        zone: 'BULL',
        isMountain: false,
        isRocket: false,
        isParachute: false,
        fever,
        now: 10_050,
        hopPhase: 0.4,
      });
      expect(dance.bgmHop).toBeCloseTo(fever.beat * 7.5 * fever.intensity, 5);
      expect(dance.bgmHop).toBeGreaterThan(0);

      // Spectators (CASH) & mountain riders do not hop
      const cashDance = computeActorBgmDanceMotion({
        zone: 'CASH',
        isMountain: false,
        isRocket: false,
        isParachute: false,
        fever,
        now: 10_050,
        hopPhase: 0.4,
      });
      expect(cashDance.bgmHop).toBe(0);

      // Between drum hits (kick decayed to 0 even with sustained bass), fever.beat relaxes <= 0.08
      // so avatars stop wiggling between beats and only hop ON THE BEAT!
      engineAnalyser.nextFreqBins[0] = 190;
      engineAnalyser.nextFreqBins[1] = 185;
      engineAnalyser.nextFreqBins[2] = 180;
      let relaxTime = 10_050;
      for (let i = 0; i < 25; i++) {
        relaxTime += 30;
        engine.getBgmRhythmState(relaxTime);
      }
      const betweenBeatsFever = engine.getFeverPulseState(relaxTime + 30);
      expect(betweenBeatsFever.active).toBe(true);
      expect(betweenBeatsFever.beat).toBeLessThanOrEqual(0.08);
      const betweenDance = computeActorBgmDanceMotion({
        zone: 'BULL',
        isMountain: false,
        isRocket: false,
        isParachute: false,
        fever: betweenBeatsFever,
        now: relaxTime + 30,
        hopPhase: 0.4,
      });
      expect(betweenDance.bgmHop).toBe(0);

      // Stopping BGM records ended timestamp for 35s cooldown
      engine.stopBgm();
      const status = engine.getBgmPlaybackStatus();
      expect(status.playing).toBe(false);
      expect(status.msSinceEnded).toBeLessThan(1_000);
    } finally {
      globalThis.fetch = origFetch;
      cachePlayer.dispose();
      engine.dispose();
    }
  });
});

/* ============================================================================
 * 4. Green-Label Compliance Guard for ALL BGM UI Copy
 * ============================================================================ */

describe('BGM UI Labels — 100% Green-Label Compliance', () => {
  it('passes containsForbiddenStageText === false across all breakout labels, stage pill copy, and adversarial fallback', () => {
    const safeLabels = [
      '🔥 上冲狂飙 +8.0点',
      '🔥 上冲狂飙 +14.0点',
      '🔥 上冲狂飙 +20.0点',
      '🔥 上冲狂飙 +4.5点',
      '🔥 上冲狂飙 +7.5点',
      '⚡ 下压突袭 -8.0点',
      '⚡ 下压突袭 -4.5点',
      '🚀 上冲加速 +5.6点',
      '⚡ 下压猛攻 -5.6点',
      '🚀 上冲加速 +3.3点',
      '⚡ 下压猛攻 -3.3点',
      STAGE_BGM_PILL_UP_PREFIX,
      STAGE_BGM_PILL_DOWN_PREFIX,
      formatStageBgmPillLabel('UP', '🔥 上冲狂飙 +8.0点'),
      formatStageBgmPillLabel('DOWN', '⚡ 下压突袭 -8.0点'),
      formatStageBgmPillLabel('UP', '🚀 上冲加速 +5.6点'),
      formatStageBgmPillLabel('DOWN', '⚡ 下压猛攻 -5.6点'),
      formatStageBgmPillLabel('UP', '🔥 上冲燃曲测试'),
      formatStageBgmPillLabel('DOWN', '⚡ 下压燃曲测试'),
      // Host Console copy
      '🎵 上冲/下压高燃 BGM 律动引擎（bgm/ 目录）',
      '当前曲库: 3 首 · 拖入新 MP3 自动识别',
      '高能场: 突破 ±8/14/20点 或 10秒急变≥5.5点 · 35秒冷却',
      '标准场: 突破 ±4.5/7.5/10点 或 10秒急变≥3.2点 · 35秒冷却',
      '无人互动自动静默',
      '🔥 测试上冲高燃 BGM',
      '⚡ 测试下压高燃 BGM',
      '⏹ 停止 BGM',
      '刷新曲库',
    ];

    for (const label of safeLabels) {
      expect(containsForbiddenStageText(label), `forbidden term in: ${label}`).toBe(false);
    }

    expect(formatStageBgmPillLabel('UP', '🔥 上冲狂飙 +8.0点')).toBe('🎵 上冲狂飙燃曲中 · +8.0点');
    expect(formatStageBgmPillLabel('DOWN', '⚡ 下压突袭 -8.0点')).toBe('🎵 下压突袭燃曲中 · -8.0点');

    // Adversarial untrusted console reason MUST fall back safely to clean prefix
    const adversarialReason = String.fromCharCode(0x7ea2, 0x5305, 0x80a1, 0x7968, 0x36, 0x30, 0x30, 0x35, 0x31, 0x39);
    const sanitized = formatStageBgmPillLabel('UP', adversarialReason);
    expect(containsForbiddenStageText(sanitized)).toBe(false);
    expect(sanitized).toBe(STAGE_BGM_PILL_UP_PREFIX);
  });
});
