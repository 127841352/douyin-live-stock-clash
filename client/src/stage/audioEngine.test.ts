import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKET_EVENT_TEMPLATES } from '@livestock/shared';
import { resolveMacroEventFlavor } from './klineEventVfx';
import {
  AMBIENT_VOICE_SOFT_CAP,
  MASTER_COMPRESSOR_RATIO,
  MASTER_COMPRESSOR_THRESHOLD_DB,
  MASTER_DRY_GAIN,
  MASTER_GAIN_LEVEL,
  MASTER_HIGHPASS_HZ,
  MASTER_LOWPASS_HZ,
  MASTER_PRESENCE_CUT_DB,
  MASTER_PRESENCE_CUT_HZ,
  MASTER_PRESENCE_Q,
  MASTER_REVERB_SEND_GAIN,
  MAX_ACTIVE_VOICES,
  NORMAL_VOICE_SOFT_CAP,
  ROUND_INTRO_KLINE_TICK_COOLDOWN_MS,
  SETTLEMENT_SCORE_TICK_COOLDOWN_MS,
  SOUND_COOLDOWNS_MS,
  SURGE_CHARGE_ARP_DOWN_FREQS,
  SURGE_CHARGE_ARP_UP_FREQS,
  SURGE_CHARGE_MILESTONE_DOWN_FREQS,
  SURGE_CHARGE_MILESTONE_THRESHOLDS,
  SURGE_CHARGE_MILESTONE_UP_FREQS,
  SURGE_CHARGE_SMOOTHING_TAU_SEC,
  SURGE_CHARGE_STOP_FADE_SEC,
  StageAudioEngine,
  type SurgeChargeAudioParams,
} from './audioEngine';

interface MockAudioParam {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
}

function makeParam(initial = 0): MockAudioParam {
  return {
    value: initial,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
  };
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
  public gain = makeParam(1);
}

class MockBiquadFilterNode extends MockNode {
  public type: BiquadFilterType = 'lowpass';
  public frequency = makeParam(350);
  public Q = makeParam(1);
  public gain = makeParam(0);
}

class MockConvolverNode extends MockNode {
  public buffer: AudioBuffer | null = null;
  public normalize = true;
}

class MockStereoPannerNode extends MockNode {
  public pan = makeParam(0);
}

class MockCompressorNode extends MockNode {
  public threshold = makeParam(0);
  public knee = makeParam(0);
  public ratio = makeParam(1);
  public attack = makeParam(0);
  public release = makeParam(0);
}

class MockOscillatorNode extends MockNode {
  public type: OscillatorType = 'sine';
  public frequency = makeParam(440);
  public onended: (() => void) | null = null;
  public start = vi.fn();
  public stop = vi.fn();
  public triggerEnded() {
    this.onended?.();
  }
}

class MockBufferSourceNode extends MockNode {
  public buffer: AudioBuffer | null = null;
  public onended: (() => void) | null = null;
  public start = vi.fn();
  public stop = vi.fn();
  public triggerEnded() {
    this.onended?.();
  }
}

class MockAudioContext {
  public state: AudioContextState = 'running';
  public onstatechange: (() => void) | null = null;
  public currentTime = 0;
  public sampleRate = 48_000;
  public destination = new MockNode();

  public filters: MockBiquadFilterNode[] = [];
  public convolvers: MockConvolverNode[] = [];
  public panners: MockStereoPannerNode[] = [];
  public compressors: MockCompressorNode[] = [];
  public gains: MockGainNode[] = [];
  public oscillators: MockOscillatorNode[] = [];
  public bufferSources: MockBufferSourceNode[] = [];
  public createBufferCalls = 0;

  public createBiquadFilter = vi.fn(() => {
    const node = new MockBiquadFilterNode();
    this.filters.push(node);
    return node as unknown as BiquadFilterNode;
  });

  public createConvolver = vi.fn(() => {
    const node = new MockConvolverNode();
    this.convolvers.push(node);
    return node as unknown as ConvolverNode;
  });

  public createStereoPanner = vi.fn(() => {
    const node = new MockStereoPannerNode();
    this.panners.push(node);
    return node as unknown as StereoPannerNode;
  });

  public createDynamicsCompressor = vi.fn(() => {
    const node = new MockCompressorNode();
    this.compressors.push(node);
    return node as unknown as DynamicsCompressorNode;
  });

  public createGain = vi.fn(() => {
    const node = new MockGainNode();
    this.gains.push(node);
    return node as unknown as GainNode;
  });

  public createOscillator = vi.fn(() => {
    const node = new MockOscillatorNode();
    this.oscillators.push(node);
    return node as unknown as OscillatorNode;
  });

  public createBufferSource = vi.fn(() => {
    const node = new MockBufferSourceNode();
    this.bufferSources.push(node);
    return node as unknown as AudioBufferSourceNode;
  });

  public createBuffer = vi.fn((channels: number, length: number, sampleRate: number) => {
    this.createBufferCalls += 1;
    const channelBuffers = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (ch: number) => channelBuffers[ch] ?? channelBuffers[0],
    } as unknown as AudioBuffer;
  });

  public resume = vi.fn(async () => {
    this.state = 'running';
    this.onstatechange?.();
  });

  public suspendSync() {
    this.state = 'suspended';
    this.onstatechange?.();
  }

  public close = vi.fn(async () => {
    this.state = 'closed';
    this.onstatechange?.();
  });

  public finishAllVoices() {
    for (const osc of this.oscillators) osc.triggerEnded();
    for (const src of this.bufferSources) src.triggerEnded();
  }
}

describe('StageAudioEngine — Studio Master Bus, Musical Instruments & Broadcast Guardrails', () => {
  let latestCtx: MockAudioContext | null = null;
  let originalAudioContext: unknown;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    latestCtx = null;

    const scope = (typeof window !== 'undefined' ? window : globalThis) as Record<string, unknown>;
    originalAudioContext = scope.AudioContext;
    scope.AudioContext = class extends MockAudioContext {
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
    vi.useRealTimers();
  });

  it('builds the studio master bus with presence anti-harshness EQ, parallel stereo reverb, compressor, and masterGain, and disconnects all nodes on dispose', () => {
    const engine = new StageAudioEngine(true);
    expect(engine.unlock()).toBe(true);
    expect(latestCtx).not.toBeNull();
    const ctx = latestCtx!;

    const hp = ctx.filters[0];
    const presence = ctx.filters[1];
    const lp = ctx.filters[2];
    const dryGain = ctx.gains[0];
    const masterGain = ctx.gains[1];
    const reverbSend = ctx.gains[2];
    const wetGain = ctx.gains[3];
    const convolver = ctx.convolvers[0];
    const comp = ctx.compressors[0];

    expect(hp.type).toBe('highpass');
    expect(hp.frequency.value).toBe(MASTER_HIGHPASS_HZ);

    expect(presence.type).toBe('peaking');
    expect(presence.frequency.value).toBe(MASTER_PRESENCE_CUT_HZ);
    expect(presence.Q.value).toBeCloseTo(MASTER_PRESENCE_Q, 5);
    expect(presence.gain.value).toBeCloseTo(MASTER_PRESENCE_CUT_DB, 5);

    expect(lp.type).toBe('lowpass');
    expect(lp.frequency.value).toBe(MASTER_LOWPASS_HZ);

    expect(dryGain.gain.value).toBeCloseTo(MASTER_DRY_GAIN, 5);
    expect(reverbSend.gain.value).toBeCloseTo(MASTER_REVERB_SEND_GAIN, 5);
    expect(convolver.buffer).not.toBeNull();
    expect(convolver.buffer?.numberOfChannels).toBe(2);

    expect(comp.threshold.value).toBe(MASTER_COMPRESSOR_THRESHOLD_DB);
    expect(comp.ratio.value).toBe(MASTER_COMPRESSOR_RATIO);
    expect(masterGain.gain.value).toBeCloseTo(MASTER_GAIN_LEVEL, 5);

    // Verify exact signal routing topology
    expect(hp.connections).toContain(presence);
    expect(presence.connections).toContain(lp);
    expect(lp.connections).toContain(dryGain);
    expect(dryGain.connections).toContain(comp);
    expect(lp.connections).toContain(reverbSend);
    expect(reverbSend.connections).toContain(convolver);
    expect(convolver.connections).toContain(wetGain);
    expect(wetGain.connections).toContain(comp);
    expect(comp.connections).toContain(masterGain);
    expect(masterGain.connections).toContain(ctx.destination);

    // Dispose disconnects every master chain node cleanly
    engine.dispose();
    for (const node of [hp, presence, lp, dryGain, reverbSend, convolver, wetGain, comp, masterGain]) {
      expect(node.disconnected).toBe(true);
    }
  });

  it('gracefully falls back when createConvolver and createStereoPanner are unavailable', () => {
    const scope = (typeof window !== 'undefined' ? window : globalThis) as Record<string, unknown>;
    scope.AudioContext = class extends MockAudioContext {
      constructor() {
        super();
        // Simulate minimal WebAudio environment lacking convolver and stereo panner
        (this as unknown as Record<string, unknown>).createConvolver = undefined;
        (this as unknown as Record<string, unknown>).createStereoPanner = undefined;
        latestCtx = this;
      }
    };

    const engine = new StageAudioEngine(true);
    expect(engine.unlock()).toBe(true);
    const ctx = latestCtx!;
    expect(ctx.convolvers).toHaveLength(0);

    // Triggering stereo-panned sounds works cleanly without throwing
    expect(() => engine.playTrade('LONG', false)).not.toThrow();
    expect(() => engine.playGift('LARGE')).not.toThrow();
    expect(ctx.oscillators.length).toBeGreaterThan(0);

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();
  });

  it('uses tasteful stereo panning (Bull right, Bear left) and ZERO raw unfiltered sawtooth or square oscillators across the entire sound pack', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // Verify Bull vs Bear panning
    engine.playTrade('LONG', false);
    const bullPans = ctx.panners.map((p) => p.pan.value);
    expect(bullPans.length).toBeGreaterThan(0);
    expect(bullPans.every((p) => p > 0)).toBe(true);

    const panCountBeforeBear = ctx.panners.length;
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.trade + 20);
    engine.playTrade('SHORT', false);
    const bearPans = ctx.panners.slice(panCountBeforeBear).map((p) => p.pan.value);
    expect(bearPans.length).toBeGreaterThan(0);
    expect(bearPans.every((p) => p < 0)).toBe(true);

    // Exercise EVERY sound method, gift tier, and market event category
    const triggers: Array<() => void> = [
      () => engine.playEnter(),
      () => engine.playTrade('LONG', true),
      () => engine.playTrade('SHORT', true),
      () => engine.playLimitUp(),
      () => engine.playLimitDown(),
      () => engine.playBoardBroken(),
      () => engine.playFloorToCeiling(),
      () => engine.playLiquidation(),
      () => engine.playRevive(),
      () => engine.playRetailRally(),
      () => engine.playFollowJoin(),
      () => engine.playShieldBlock(),
      () => engine.playPatternAppear('BULLISH'),
      () => engine.playPatternOutcome('SUCCESS', 'BULLISH'),
      () => engine.playPatternOutcome('FAILED', 'BULLISH'),
      () => engine.playPatternBreakout('LONG'),
      () => engine.playPatternBreakout('SHORT'),
      () => engine.playNeedleStab('DOWN'),
      () => engine.playNeedleStab('UP'),
      () => engine.playNeedleSnapback('UP'),
      () => engine.playNeedleSnapback('DOWN'),
      () => engine.playCampCheer('LONG'),
      () => engine.playCampCheer('SHORT'),
      () => engine.playVolumeSignal('EXPAND_UP'),
      () => engine.playVolumeSignal('EXPAND_DOWN'),
      () => engine.playVolumeSignal('DRY_UP'),
      () => engine.playRoundBell(false),
      () => engine.playRoundBell(true),
      () => engine.playClosingTick(),
      () => engine.playAutoReply(),
      () => engine.playNewsAlert('EXTREME', 'BULL'),
      () => engine.playNewsAlert('EXTREME', 'BEAR'),
      () => engine.playNewsAlert('HIGH', 'CHAOS'),
      () => engine.playNewsAlert('HIGH', 'RESCUE'),
      () => engine.playNewsAlert('HIGH', 'FREEZE'),
      () => engine.playNewsAlert('EXTREME'),
      () => engine.playGift('MICRO'),
      () => engine.playGift('SMALL'),
      () => engine.playGift('MEDIUM'),
      () => engine.playGift('LARGE'),
      () => engine.playGift('WHALE'),
      () => engine.playGift('EPIC'),
      () => engine.playGift('LEGENDARY'),
      () => engine.playCloseTrade(true),
      () => engine.playCloseTrade(false),
      () => engine.playLevelBreakout('RES', 'UP'),
      () => engine.playLevelBreakout('SUP', 'DOWN'),
      () => engine.playLevelBreakout('NECK', 'UP'),
      () => engine.playLevelBreakout('NECK', 'DOWN'),
      () => engine.playSonicBoom(true),
      () => engine.playSonicBoom(false),
      () => engine.playCrossover('GOLDEN'),
      () => engine.playCrossover('DEATH'),
      () => engine.playRecordBreak('NEW_HIGH'),
      () => engine.playRecordBreak('NEW_LOW'),
      () => engine.playStreak('BULL', 3),
      () => engine.playStreak('BULL', 5),
      () => engine.playStreak('BEAR', 3),
      () => engine.playStreak('BEAR', 5),
      () => engine.playRetailRally('LONG'),
      () => engine.playRetailRally('SHORT'),
      () => engine.playRoundOpenMusic(),
      () => engine.playMiddayShiftMusic(),
      () => engine.playClosingSprintMusic(),
      () => engine.playSettlementMusic('BULL', 'FLOOR_TO_CEILING'),
      () => engine.playSettlementMusic('BEAR', 'LIMIT_DOWN_CLOSE'),
      () => engine.playSettlementMusic('DRAW'),
      () => engine.playSettlementCinemaCue('FANFARE_START'),
      () => engine.playSettlementCinemaCue('PODIUM_23_REVEAL'),
      () => engine.playSettlementCinemaCue('MVP_CROWN_BURST'),
      () => engine.playSettlementCinemaCue('WINNERS_WALL_SHIMMER'),
      () => engine.playSettlementCinemaCue('SCORE_TICK'),
      () => engine.playRoundIntroCue({ kind: 'BLACKOUT_IGNITE' }),
      () => engine.playRoundIntroCue({ kind: 'KLINE_TICK', index: 3, total: 20, progress: 0.35, isUp: true }),
      () => engine.playRoundIntroCue({ kind: 'KLINE_TICK', index: 12, total: 20, progress: 0.85, isUp: false }),
      () => engine.playRoundIntroCue({ kind: 'KLINE_LOCKED' }),
      () => engine.playRoundIntroCue({ kind: 'MODULE_UNLOCK', module: 'TOP_RULES', stepIndex: 0 }),
      () => engine.playRoundIntroCue({ kind: 'MODULE_UNLOCK', module: 'ARENA_FLOOR', stepIndex: 3 }),
      () => engine.playRoundIntroCue({ kind: 'ARENA_READY' }),
    ];

    for (const trigger of triggers) {
      ctx.finishAllVoices();
      vi.advanceTimersByTime(4000);
      trigger();
    }

    // ZERO square waves anywhere
    expect(ctx.oscillators.some((o) => o.type === 'square')).toBe(false);

    // Every single sawtooth oscillator MUST connect directly to its own lowpass BiquadFilterNode
    const sawtoothOscs = ctx.oscillators.filter((o) => o.type === 'sawtooth');
    expect(sawtoothOscs.length).toBeGreaterThan(0);
    for (const saw of sawtoothOscs) {
      expect(saw.connections).toHaveLength(1);
      const target = saw.connections[0];
      expect(target).toBeInstanceOf(MockBiquadFilterNode);
      expect((target as MockBiquadFilterNode).type).toBe('lowpass');
    }

    // Finishing all voices disconnects every oscillator, bufferSource, and stereo panner
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    expect(ctx.oscillators.every((o) => o.disconnected)).toBe(true);
    expect(ctx.bufferSources.every((s) => s.disconnected)).toBe(true);
    expect(ctx.panners.every((p) => p.disconnected)).toBe(true);

    engine.dispose();
  });

  it('throttles 20x mass TRADER_REVIVE burst into a single 4-note celesta chime (4 voices, not 80)', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    for (let i = 0; i < 20; i++) {
      engine.handleStageEffect({
        id: `rev-${i}`,
        type: 'TRADER_REVIVE',
        timestamp: Date.now(),
        title: '满血返场',
      });
    }

    // 4 FM celesta notes = 4 logical voices (carrier + modulator per note = 8 oscillators)
    expect(engine.getActiveVoiceCount()).toBe(4);
    expect(ctx.oscillators).toHaveLength(8);

    // Advance past revive cooldown and verify next revive plays
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.revive + 10);
    engine.playRevive();
    expect(ctx.oscillators).toHaveLength(16);
    expect(engine.getActiveVoiceCount()).toBe(4);

    engine.dispose();
  });

  it('applies de-cluttered per-sound cooldown throttling across ALL sound triggers including follow, bigOrder, shield, rally, news & gifts', () => {
    expect(SOUND_COOLDOWNS_MS.enter).toBeGreaterThanOrEqual(900);
    expect(SOUND_COOLDOWNS_MS.trade).toBeGreaterThanOrEqual(360);
    expect(SOUND_COOLDOWNS_MS.bigOrder).toBeGreaterThanOrEqual(480);
    expect(SOUND_COOLDOWNS_MS.liquidation).toBeGreaterThanOrEqual(550);
    expect(SOUND_COOLDOWNS_MS.followJoin).toBeGreaterThanOrEqual(420);
    expect(SOUND_COOLDOWNS_MS.gift).toBeGreaterThanOrEqual(300);
    expect(SOUND_COOLDOWNS_MS.autoReply).toBeGreaterThanOrEqual(3200);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    const assertBurstThrottled = (trigger: () => void, cooldownMs: number) => {
      ctx.finishAllVoices();
      const before = ctx.oscillators.length + ctx.bufferSources.length;
      for (let i = 0; i < 10; i++) {
        trigger();
      }
      const afterBurst = ctx.oscillators.length + ctx.bufferSources.length;
      const firstCallVoices = afterBurst - before;
      expect(firstCallVoices).toBeGreaterThan(0);

      // Immediately calling again within cooldown adds 0 voices
      trigger();
      expect(ctx.oscillators.length + ctx.bufferSources.length).toBe(afterBurst);

      // After cooldown expires, calling again adds voices cleanly
      ctx.finishAllVoices();
      vi.advanceTimersByTime(cooldownMs + 20);
      trigger();
      expect(ctx.oscillators.length + ctx.bufferSources.length).toBeGreaterThan(afterBurst);
    };

    assertBurstThrottled(() => engine.playEnter(), SOUND_COOLDOWNS_MS.enter);
    assertBurstThrottled(() => engine.playTrade('LONG', false), SOUND_COOLDOWNS_MS.trade);
    assertBurstThrottled(() => engine.playTrade('SHORT', true), SOUND_COOLDOWNS_MS.bigOrder);
    assertBurstThrottled(() => engine.playFollowJoin(), SOUND_COOLDOWNS_MS.followJoin);
    assertBurstThrottled(() => engine.playShieldBlock(), SOUND_COOLDOWNS_MS.shieldBlock);
    assertBurstThrottled(() => engine.playLiquidation(), SOUND_COOLDOWNS_MS.liquidation);
    assertBurstThrottled(() => engine.playNewsAlert('HIGH'), SOUND_COOLDOWNS_MS.newsAlert);
    assertBurstThrottled(() => engine.playRetailRally(), SOUND_COOLDOWNS_MS.retailRally);
    assertBurstThrottled(() => engine.playPatternAppear('BULLISH'), SOUND_COOLDOWNS_MS.patternAppear);
    assertBurstThrottled(() => engine.playPatternOutcome('SUCCESS', 'BULLISH'), SOUND_COOLDOWNS_MS.patternOutcome);
    assertBurstThrottled(() => engine.playPatternBreakout('LONG'), SOUND_COOLDOWNS_MS.patternBreakout);
    assertBurstThrottled(() => engine.playNeedleStab('DOWN'), SOUND_COOLDOWNS_MS.needleStab);
    assertBurstThrottled(() => engine.playNeedleSnapback('UP'), SOUND_COOLDOWNS_MS.needleSnapback);
    assertBurstThrottled(() => engine.playCampCheer('LONG'), SOUND_COOLDOWNS_MS.campCheer);
    assertBurstThrottled(() => engine.playVolumeSignal('EXPAND_UP'), SOUND_COOLDOWNS_MS.volumeSignal);
    assertBurstThrottled(() => engine.playGift('SMALL'), SOUND_COOLDOWNS_MS.gift);
    assertBurstThrottled(() => engine.playLimitUp(), SOUND_COOLDOWNS_MS.limitUp);
    assertBurstThrottled(() => engine.playLimitDown(), SOUND_COOLDOWNS_MS.limitDown);
    assertBurstThrottled(() => engine.playBoardBroken(), SOUND_COOLDOWNS_MS.boardBroken);
    assertBurstThrottled(() => engine.playFloorToCeiling(), SOUND_COOLDOWNS_MS.floorToCeiling);
    assertBurstThrottled(() => engine.playRoundBell(false), SOUND_COOLDOWNS_MS.roundBell);
    assertBurstThrottled(() => engine.playClosingTick(), SOUND_COOLDOWNS_MS.closingTick);
    assertBurstThrottled(() => engine.playAutoReply(), SOUND_COOLDOWNS_MS.autoReply);
    assertBurstThrottled(() => engine.playSurgeZoomIn('UP'), SOUND_COOLDOWNS_MS.surgeZoomIn);
    assertBurstThrottled(() => engine.playSurgeZoomOut(), SOUND_COOLDOWNS_MS.surgeZoomOut);
    assertBurstThrottled(() => engine.playCloseTrade(true), SOUND_COOLDOWNS_MS.closeWin);
    assertBurstThrottled(() => engine.playCloseTrade(false), SOUND_COOLDOWNS_MS.closeLoss);
    assertBurstThrottled(() => engine.playLevelBreakout('RES', 'UP'), SOUND_COOLDOWNS_MS.levelBreakout);
    assertBurstThrottled(() => engine.playSonicBoom(true), SOUND_COOLDOWNS_MS.sonicBoom);
    assertBurstThrottled(() => engine.playCrossover('GOLDEN'), SOUND_COOLDOWNS_MS.crossover);
    assertBurstThrottled(() => engine.playRecordBreak('NEW_HIGH'), SOUND_COOLDOWNS_MS.recordBreak);
    assertBurstThrottled(() => engine.playStreak('BULL', 3), SOUND_COOLDOWNS_MS.streak);
    assertBurstThrottled(() => engine.playRoundOpenMusic(), SOUND_COOLDOWNS_MS.roundOpenMusic);
    assertBurstThrottled(() => engine.playMiddayShiftMusic(), SOUND_COOLDOWNS_MS.middayShiftMusic);
    assertBurstThrottled(() => engine.playClosingSprintMusic(), SOUND_COOLDOWNS_MS.closingSprintMusic);
    assertBurstThrottled(() => engine.playSettlementMusic('BULL'), SOUND_COOLDOWNS_MS.settlementMusic);

    engine.dispose();
  });

  it('plays a sleek 2-note glass message pop on AUTO_REPLY stage effect with >= 3200ms cooldown', () => {
    expect(SOUND_COOLDOWNS_MS.autoReply).toBeGreaterThanOrEqual(3200);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    for (let i = 0; i < 6; i++) {
      engine.handleStageEffect({
        id: `ar-${i}`,
        type: 'AUTO_REPLY',
        timestamp: Date.now(),
        title: 'AI嘴替自动回复',
      });
    }

    // 2 FM glass bell notes = 2 active voices (4 sine oscillators)
    expect(engine.getActiveVoiceCount()).toBe(2);
    expect(ctx.oscillators).toHaveLength(4);
    expect(ctx.oscillators.every((o) => o.type === 'sine')).toBe(true);

    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.autoReply + 20);

    engine.handleStageEffect({
      id: 'ar-next',
      type: 'AUTO_REPLY',
      timestamp: Date.now(),
      title: 'AI嘴替自动回复',
    });
    expect(ctx.oscillators).toHaveLength(8);

    engine.dispose();
  });

  it('enforces global MAX_ACTIVE_VOICES = 36 with priority gating (drops ambient at >=10, normal at >=16, reserves top 20 slots for HIGH climaxes, pattern outcomes & macro events)', () => {
    expect(MAX_ACTIVE_VOICES).toBe(36);
    expect(AMBIENT_VOICE_SOFT_CAP).toBe(10);
    expect(NORMAL_VOICE_SOFT_CAP).toBe(16);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // Fill active voices to 10 (AMBIENT_VOICE_SOFT_CAP) without triggering onended
    engine.playLimitUp(); // 6 HIGH voices -> 6
    engine.playRevive(); // 4 NORMAL voices -> 10
    expect(engine.getActiveVoiceCount()).toBe(AMBIENT_VOICE_SOFT_CAP);

    // At 10 active voices, AMBIENT sounds (enter / small trade / closingTick) MUST be dropped
    const beforeAmbient = ctx.oscillators.length;
    engine.playEnter();
    engine.playTrade('LONG', false);
    engine.playClosingTick();
    expect(ctx.oscillators.length).toBe(beforeAmbient);
    expect(engine.getActiveVoiceCount()).toBe(AMBIENT_VOICE_SOFT_CAP);

    // Fill to NORMAL_VOICE_SOFT_CAP (16) and verify NORMAL sounds are dropped at >=16
    engine.playRoundBell(true); // 4 HIGH bell partials -> 10 + 4 = 14
    engine.playPatternBreakout('LONG'); // 2 HIGH voices -> 14 + 2 = 16
    expect(engine.getActiveVoiceCount()).toBe(NORMAL_VOICE_SOFT_CAP);
    const beforeNormal = ctx.oscillators.length;
    engine.playLiquidation(); // NORMAL -> dropped at 16
    engine.playShieldBlock(); // NORMAL -> dropped at 16
    expect(ctx.oscillators.length).toBe(beforeNormal);
    expect(engine.getActiveVoiceCount()).toBe(NORMAL_VOICE_SOFT_CAP);

    // Meanwhile HIGH-priority climax/pattern/bell sounds CAN use the reserved top 20 slots up to MAX_ACTIVE_VOICES (36)
    engine.playFloorToCeiling(); // 6 HIGH voices -> 16 + 6 = 22
    expect(engine.getActiveVoiceCount()).toBe(22);
    engine.playPatternOutcome('SUCCESS', 'BULLISH'); // 6 HIGH voices -> 22 + 6 = 28
    expect(engine.getActiveVoiceCount()).toBe(28);
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.roundBell + 20);
    engine.playRoundBell(false); // 4 HIGH bell partials -> 28 + 4 = 32
    expect(engine.getActiveVoiceCount()).toBe(32);
    engine.playPatternAppear('BULLISH'); // 4 HIGH voices -> 32 + 4 = 36
    expect(engine.getActiveVoiceCount()).toBe(MAX_ACTIVE_VOICES);

    // Even another HIGH-priority sound CANNOT exceed MAX_ACTIVE_VOICES (36)
    const beforeOverflow = ctx.oscillators.length + ctx.bufferSources.length;
    engine.playGift('LEGENDARY');
    engine.playNewsAlert('EXTREME', 'BULL');
    expect(ctx.oscillators.length + ctx.bufferSources.length).toBe(beforeOverflow);
    expect(engine.getActiveVoiceCount()).toBe(MAX_ACTIVE_VOICES);

    // Explicit onended releases voice slots AND disconnects every created node cleanly
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    expect(ctx.oscillators.every((osc) => osc.disconnected)).toBe(true);
    expect(ctx.bufferSources.every((src) => src.disconnected)).toBe(true);
    expect(ctx.panners.every((p) => p.disconnected)).toBe(true);

    engine.dispose();
  });

  it('reuses a single cached reverb IR buffer and single cached warm noise buffer across repeated sweeps (zero GC churn over 8h)', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1 buffer call so far: stereo reverb IR created once on unlock
    expect(ctx.createBufferCalls).toBe(1);

    for (let i = 0; i < 6; i++) {
      ctx.finishAllVoices();
      engine.playBoardBroken();
      vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.boardBroken + 10);
      ctx.finishAllVoices();
      engine.playLimitDown();
      vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.limitDown + 10);
    }

    expect(ctx.bufferSources.length).toBe(12);
    // Only 2 total createBuffer calls: 1 for cached stereo reverb IR + 1 for cached warm pink noise
    expect(ctx.createBufferCalls).toBe(2);
    const firstBuf = ctx.bufferSources[0].buffer;
    expect(firstBuf).not.toBeNull();
    expect(ctx.bufferSources.every((s) => s.buffer === firstBuf)).toBe(true);

    engine.dispose();
  });

  it('steps follow-join celesta pitch musically across bursts and allows higher-tier gift override within cooldown', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // Verify subtle pentatonic pitch step on spaced follow bursts
    const startIdx = ctx.oscillators.length;
    engine.playFollowJoin();
    const firstFreq = (ctx.oscillators[startIdx].frequency.setValueAtTime.mock.calls[0]?.[0] ?? 0) as number;

    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.followJoin + 30);
    const secondIdx = ctx.oscillators.length;
    engine.playFollowJoin();
    const secondFreq = (ctx.oscillators[secondIdx].frequency.setValueAtTime.mock.calls[0]?.[0] ?? 0) as number;

    expect(firstFreq).toBeGreaterThan(0);
    expect(secondFreq).toBeGreaterThan(firstFreq);

    // Higher gift tier overrides lower-tier gift cooldown cleanly
    ctx.finishAllVoices();
    engine.playGift('MICRO');
    const afterMicro = ctx.oscillators.length;
    engine.playGift('LEGENDARY');
    expect(ctx.oscillators.length).toBeGreaterThan(afterMicro);

    engine.dispose();
  });

  it('plays distinct non-fatiguing broadcast stingers for all 5 MARKET_EVENT categories while respecting cooldown & voice cap', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    const categories = ['BULL', 'BEAR', 'CHAOS', 'RESCUE', 'FREEZE'] as const;
    const signatures: Array<{ voiceCount: number; noiseCount: number; maxFreq: number }> = [];

    for (const cat of categories) {
      ctx.finishAllVoices();
      const oscBefore = ctx.oscillators.length;
      const noiseBefore = ctx.bufferSources.length;

      engine.handleStageEffect({
        id: `me-${cat}`,
        type: 'MARKET_EVENT',
        timestamp: Date.now(),
        title: `测试事件-${cat}`,
        severity: 'HIGH',
        meta: { category: cat, isRandom: true, candleIndex: 10 },
      });

      const addedOsc = ctx.oscillators.slice(oscBefore);
      const addedNoise = ctx.bufferSources.slice(noiseBefore);
      const activeVoices = engine.getActiveVoiceCount();
      expect(activeVoices).toBeGreaterThanOrEqual(4);
      expect(addedOsc.some((o) => o.type === 'square')).toBe(false);
      expect(activeVoices).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

      const maxFreq = Math.max(
        ...addedOsc.map((o) => (o.frequency.setValueAtTime.mock.calls[0]?.[0] ?? 0) as number)
      );
      signatures.push({ voiceCount: activeVoices, noiseCount: addedNoise.length, maxFreq });

      vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.newsAlert + 20);
    }

    // BEAR uses silky filtered air-whoosh; RESCUE plays 5-note harp major-9th; FREEZE reaches icy >= 2000Hz
    expect(signatures[1].noiseCount).toBe(1); // BEAR
    expect(signatures[3].voiceCount).toBe(5); // RESCUE
    expect(signatures[4].maxFreq).toBeGreaterThanOrEqual(2000); // FREEZE

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();
  });

  it('notifies unlock listeners via ctx.onstatechange & async unlock on first click and never burns cooldown while suspended', async () => {
    const scope = (typeof window !== 'undefined' ? window : globalThis) as Record<string, unknown>;
    const resumeCtrl: { resolve: (() => void) | null } = { resolve: null };
    scope.AudioContext = class extends MockAudioContext {
      constructor() {
        super();
        this.state = 'suspended';
        this.resume = vi.fn(
          () =>
            new Promise<void>((resolve) => {
              resumeCtrl.resolve = () => {
                this.state = 'running';
                this.onstatechange?.();
                resolve();
              };
            })
        );
        latestCtx = this;
      }
    };

    const engine = new StageAudioEngine(true);
    const transitions: boolean[] = [];
    const unsubscribe = engine.subscribeUnlock((u) => transitions.push(u));

    // Attempt to play sound while suspended: MUST drop cleanly WITHOUT consuming cooldown!
    engine.playRoundBell(false);
    expect(latestCtx).not.toBeNull();
    expect(latestCtx!.oscillators).toHaveLength(0);
    expect(engine.isUnlocked()).toBe(false);

    // Trigger async unlock (first click / OBS eager mount)
    let cbResult: boolean | null = null;
    expect(engine.unlock((ok) => { cbResult = ok; })).toBe(false);
    expect(latestCtx!.resume).toHaveBeenCalled();

    // Complete browser async resume -> fires onstatechange + unlock callback immediately
    resumeCtrl.resolve?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(engine.isUnlocked()).toBe(true);
    expect(cbResult).toBe(true);
    expect(transitions).toEqual([true]);

    // Immediately playing playRoundBell (0ms elapsed!) MUST play because prior suspended drop did NOT stamp cooldown
    engine.playRoundBell(false);
    expect(latestCtx!.oscillators).toHaveLength(4);

    // If OBS CEF later suspends AudioContext, onstatechange notifies listeners with false
    latestCtx!.suspendSync();
    expect(engine.isUnlocked()).toBe(false);
    expect(transitions).toEqual([true, false]);

    unsubscribe();
    engine.dispose();
  });

  it('plays multi-bar short music segments (>=1.4s duration, multi-note melodies) for climaxes, big gifts, round open, and settlement within voice cap', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    const musicCases: Array<{
      name: string;
      minDurationSec: number;
      minNoteEvents: number;
      play: () => void;
    }> = [
      { name: 'limitUp', minDurationSec: 1.5, minNoteEvents: 12, play: () => engine.playLimitUp() },
      { name: 'limitDown', minDurationSec: 1.4, minNoteEvents: 10, play: () => engine.playLimitDown() },
      { name: 'floorToCeiling', minDurationSec: 2.1, minNoteEvents: 16, play: () => engine.playFloorToCeiling() },
      { name: 'gift:LARGE', minDurationSec: 1.1, minNoteEvents: 10, play: () => engine.playGift('LARGE', 'SPORTS_CAR') },
      { name: 'gift:WHALE', minDurationSec: 1.6, minNoteEvents: 14, play: () => engine.playGift('WHALE', 'TIDAL_WAVE') },
      { name: 'gift:EPIC', minDurationSec: 2.0, minNoteEvents: 18, play: () => engine.playGift('EPIC', 'GOLDEN_METEOR') },
      { name: 'gift:LEGENDARY', minDurationSec: 2.6, minNoteEvents: 24, play: () => engine.playGift('LEGENDARY', 'GOLDEN_METEOR') },
      { name: 'roundOpenMusic', minDurationSec: 1.35, minNoteEvents: 12, play: () => engine.playRoundOpenMusic() },
      { name: 'middayShiftMusic', minDurationSec: 1.1, minNoteEvents: 10, play: () => engine.playMiddayShiftMusic() },
      { name: 'closingSprintMusic', minDurationSec: 1.35, minNoteEvents: 14, play: () => engine.playClosingSprintMusic() },
      { name: 'settlementMusic:BULL', minDurationSec: 2.4, minNoteEvents: 20, play: () => engine.playSettlementMusic('BULL', 'FLOOR_TO_CEILING') },
      { name: 'settlementMusic:BEAR', minDurationSec: 2.3, minNoteEvents: 16, play: () => engine.playSettlementMusic('BEAR', 'LIMIT_DOWN_CLOSE') },
    ];

    for (const mc of musicCases) {
      ctx.finishAllVoices();
      vi.advanceTimersByTime(4000);
      const oscStart = ctx.oscillators.length;

      mc.play();

      const active = engine.getActiveVoiceCount();
      expect(active, `${mc.name} active voices`).toBeGreaterThanOrEqual(3);
      expect(active, `${mc.name} within MAX_ACTIVE_VOICES`).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

      const addedOscs = ctx.oscillators.slice(oscStart);
      const maxStopSec = Math.max(
        0,
        ...addedOscs.map((o) => (o.stop.mock.calls[0]?.[0] ?? 0) as number)
      );
      const totalFreqSteps = addedOscs.reduce(
        (sum, o) => sum + o.frequency.setValueAtTime.mock.calls.length,
        0
      );

      expect(maxStopSec, `${mc.name} duration`).toBeGreaterThanOrEqual(mc.minDurationSec);
      expect(totalFreqSteps, `${mc.name} scheduled note steps`).toBeGreaterThanOrEqual(mc.minNoteEvents);
      expect(addedOscs.some((o) => o.type === 'square')).toBe(false);
    }

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();
  });

  it('plays distinct VFX cues for close trade, level breakout, sonic boom, crossover, record break, and escalating streaks', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // Close profit pans right; close loss pans left
    engine.playCloseTrade(true);
    expect(ctx.panners.slice(-2).every((p) => p.pan.value > 0)).toBe(true);
    ctx.finishAllVoices();
    engine.playCloseTrade(false);
    expect(ctx.panners.slice(-2).every((p) => p.pan.value < 0)).toBe(true);
    ctx.finishAllVoices();

    // Level breakout UP vs DOWN both use noise sweep + melodic/percussive cue
    const noiseBeforeBreak = ctx.bufferSources.length;
    engine.playLevelBreakout('RES', 'UP');
    expect(ctx.bufferSources.length).toBe(noiseBeforeBreak + 1);
    expect(engine.getActiveVoiceCount()).toBeGreaterThanOrEqual(3);
    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.levelBreakout + 20);
    engine.playLevelBreakout('SUP', 'DOWN');
    expect(ctx.bufferSources.length).toBe(noiseBeforeBreak + 2);
    ctx.finishAllVoices();

    // Streak count >= 5 adds extra boost voice compared to count === 3
    engine.playStreak('BULL', 3);
    const voicesAt3 = engine.getActiveVoiceCount();
    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.streak + 20);
    engine.playStreak('BULL', 5);
    const voicesAt5 = engine.getActiveVoiceCount();
    expect(voicesAt5).toBeGreaterThan(voicesAt3);
    ctx.finishAllVoices();

    // Sonic boom, crossover, record break all spawn voices and clean up to 0
    engine.playSonicBoom(true);
    expect(engine.getActiveVoiceCount()).toBeGreaterThanOrEqual(4);
    ctx.finishAllVoices();
    engine.playCrossover('GOLDEN');
    expect(engine.getActiveVoiceCount()).toBeGreaterThanOrEqual(2);
    ctx.finishAllVoices();
    engine.playRecordBreak('NEW_HIGH');
    expect(engine.getActiveVoiceCount()).toBeGreaterThanOrEqual(4);
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);

    engine.dispose();
  });

  it('smoothly fades out the previous music cue when a new short music segment takes over and offsets phase music after ROUND_BELL', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1. Overlapping music segments: playLimitUp() then playGift('LEGENDARY') fades out limitUp's music bus over 60ms
    const gainsBeforeLimit = ctx.gains.length;
    engine.playLimitUp();
    const limitMusicBus = ctx.gains[gainsBeforeLimit];
    expect(limitMusicBus).toBeDefined();
    expect(limitMusicBus.gain.linearRampToValueAtTime).not.toHaveBeenCalled();

    engine.playGift('LEGENDARY');
    expect(limitMusicBus.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.0001, expect.closeTo(0.06, 3));

    ctx.finishAllVoices();
    expect(limitMusicBus.disconnected).toBe(true);
    expect(engine.getActiveVoiceCount()).toBe(0);

    // 2. ROUND_BELL immediately followed by playRoundOpenMusic() / playSettlementMusic() applies clean pickup delay
    vi.advanceTimersByTime(4000);
    engine.playRoundBell(false);
    const oscBeforeOpen = ctx.oscillators.length;
    engine.playRoundOpenMusic();
    const openStartSec = (ctx.oscillators[oscBeforeOpen]?.start.mock.calls[0]?.[0] ?? 0) as number;
    expect(openStartSec).toBeCloseTo(0.24, 3);

    ctx.finishAllVoices();
    vi.advanceTimersByTime(4000);
    engine.playRoundBell(true);
    const oscBeforeSettle = ctx.oscillators.length;
    engine.playSettlementMusic('BULL');
    const settleStartSec = (ctx.oscillators[oscBeforeSettle]?.start.mock.calls[0]?.[0] ?? 0) as number;
    expect(settleStartSec).toBeCloseTo(0.32, 3);

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();
  });

  it('never starves HIGH or EXTREME MARKET_EVENT audio across all 5 categories when AMBIENT trades saturate AMBIENT_VOICE_SOFT_CAP, and smoothly crossfades rapid back-to-back clicks', () => {
    expect(SOUND_COOLDOWNS_MS.newsAlert).toBe(250);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    const fillAmbientTradesToCap = () => {
      while (engine.getActiveVoiceCount() < AMBIENT_VOICE_SOFT_CAP) {
        engine.playTrade('LONG', false); // 2 AMBIENT voices
        vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.trade + 10);
      }
      expect(engine.getActiveVoiceCount()).toBe(AMBIENT_VOICE_SOFT_CAP);
    };

    const macroCases: Array<{
      id: string;
      title: string;
      severity: 'HIGH' | 'EXTREME';
      category: 'BULL' | 'BEAR' | 'CHAOS' | 'RESCUE' | 'FREEZE';
    }> = [
      { id: 'rate-cut', title: '村长深夜降息', severity: 'HIGH', category: 'BULL' },
      { id: 'quant-scan', title: '量化扫盘拉升', severity: 'HIGH', category: 'BULL' },
      { id: 'black-swan', title: '突袭黑天鹅', severity: 'EXTREME', category: 'BEAR' },
      { id: 'rate-hike', title: '村长突袭加息', severity: 'HIGH', category: 'BEAR' },
      { id: 'trap-gate', title: '假突破诱多画门', severity: 'HIGH', category: 'BEAR' },
      { id: 'whipsaw', title: '多空双杀插针', severity: 'EXTREME', category: 'CHAOS' },
      { id: 'rescue', title: '暖风情绪修复', severity: 'HIGH', category: 'RESCUE' },
      { id: 'freeze', title: '中场冷静暂停', severity: 'HIGH', category: 'FREEZE' },
    ];

    for (const mc of macroCases) {
      ctx.finishAllVoices();
      fillAmbientTradesToCap();
      const voicesBefore = engine.getActiveVoiceCount();
      const oscBefore = ctx.oscillators.length;

      engine.handleStageEffect({
        id: `macro-${mc.id}`,
        type: 'MARKET_EVENT',
        timestamp: Date.now(),
        title: mc.title,
        severity: mc.severity,
        meta: { category: mc.category, templateId: mc.id },
      });

      const addedVoices = engine.getActiveVoiceCount() - voicesBefore;
      expect(addedVoices, `${mc.id} must not be starved at ambient cap`).toBeGreaterThanOrEqual(5);
      expect(engine.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

      const addedOscs = ctx.oscillators.slice(oscBefore);
      expect(addedOscs.some((o) => o.type === 'square')).toBe(false);
      const maxStopSec = Math.max(
        0,
        ...addedOscs.map((o) => (o.stop.mock.calls[0]?.[0] ?? 0) as number)
      );
      expect(maxStopSec, `${mc.id} punchy musical cue duration`).toBeGreaterThanOrEqual(1.45);

      vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.newsAlert + 20);
    }

    // Verify rapid back-to-back studio clicks crossfade smoothly over 60ms via withMusicCue
    ctx.finishAllVoices();
    fillAmbientTradesToCap();

    const gainsBeforeFirst = ctx.gains.length;
    engine.playNewsAlert('HIGH', 'BULL', 'RATE_CUT');
    const firstCueBus = ctx.gains[gainsBeforeFirst];
    expect(firstCueBus).toBeDefined();
    expect(firstCueBus.gain.linearRampToValueAtTime).not.toHaveBeenCalled();

    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.newsAlert + 10);
    const voicesBeforeSecond = engine.getActiveVoiceCount();
    engine.playNewsAlert('EXTREME', 'BEAR', 'BLACK_SWAN');
    expect(firstCueBus.gain.linearRampToValueAtTime).toHaveBeenCalledWith(
      0.0001,
      expect.closeTo(0.06, 3)
    );
    expect(engine.getActiveVoiceCount()).toBeGreaterThan(voicesBeforeSecond);
    expect(engine.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

    ctx.finishAllVoices();
    expect(firstCueBus.disconnected).toBe(true);
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();
  });

  it('delivers authentic Japanese Pachinko Fever master tuning, Kyuin pitch-whips, metallic ball cascades, and 145-BPM arcade drum grooves', () => {
    expect(MASTER_LOWPASS_HZ).toBe(13_500);
    expect(MASTER_GAIN_LEVEL).toBeCloseTo(0.46, 5);
    expect(MASTER_COMPRESSOR_THRESHOLD_DB).toBe(-10);
    expect(MASTER_COMPRESSOR_RATIO).toBe(8);
    expect(MASTER_DRY_GAIN).toBeCloseTo(0.85, 5);
    expect(MASTER_REVERB_SEND_GAIN).toBeCloseTo(0.18, 5);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1. playLimitUp fires iconic Kyuin pitch-whip (exponential frequency ramp to 3136Hz+) + drum groove + Super-Saw lead + ball cascade
    engine.playLimitUp();
    const hasKyuinPitchWhip = ctx.oscillators.some((osc) =>
      osc.frequency.exponentialRampToValueAtTime.mock.calls.some(([freq]) => (freq as number) >= 3000)
    );
    expect(hasKyuinPitchWhip).toBe(true);
    expect(ctx.bufferSources.length).toBeGreaterThanOrEqual(1); // 145-BPM Hi-Hat / Snare noise groove
    expect(engine.getActiveVoiceCount()).toBe(6);

    // 2. playGift('LEGENDARY') fires double Kyuin + stereo ball cascade + 145-BPM groove within voice cap
    ctx.finishAllVoices();
    const oscBeforeJackpot = ctx.oscillators.length;
    engine.playGift('LEGENDARY', 'GOLDEN_METEOR');
    const jackpotOscs = ctx.oscillators.slice(oscBeforeJackpot);
    const kyuinRamps = jackpotOscs.filter((osc) =>
      osc.frequency.exponentialRampToValueAtTime.mock.calls.some(([freq]) => (freq as number) >= 3000)
    );
    expect(kyuinRamps.length).toBeGreaterThanOrEqual(2);
    expect(engine.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();
  });

  it('drives real-time FeverPulseState across all 6 themes with 145-BPM kick oscillation, spotlight decay, and muted (?audio=0) visual sync', () => {
    // 1. Muted engine (?audio=0 preview) MUST still emit beat-synced visual atmosphere via handleStageEffect
    const mutedEngine = new StageAudioEngine(false);
    expect(mutedEngine.getFeverPulseState().active).toBe(false);
    expect(mutedEngine.getFeverPulseState().theme).toBe('NONE');

    const categoryThemeCases = [
      { category: 'BULL' as const, expectedTheme: 'BULL_FEVER' as const, expectedBpm: 145, expectedSpotlight: 0.85 },
      { category: 'BEAR' as const, expectedTheme: 'BEAR_ALARM' as const, expectedBpm: 140, expectedSpotlight: 0.88 },
      { category: 'CHAOS' as const, expectedTheme: 'CHAOS_STORM' as const, expectedBpm: 150, expectedSpotlight: 0.85 },
      { category: 'RESCUE' as const, expectedTheme: 'RESCUE_AURA' as const, expectedBpm: 145, expectedSpotlight: 0.85 },
      { category: 'FREEZE' as const, expectedTheme: 'FREEZE_ICE' as const, expectedBpm: 120, expectedSpotlight: 0.85 },
    ];

    for (const tc of categoryThemeCases) {
      mutedEngine.handleStageEffect({
        id: `muted-${tc.category}`,
        type: 'MARKET_EVENT',
        timestamp: Date.now(),
        title: `视觉氛围测试-${tc.category}`,
        severity: 'HIGH',
        meta: { category: tc.category },
      });
      // Advance 100ms past 80ms attack envelope so intensity = 1
      vi.advanceTimersByTime(100);
      const state = mutedEngine.getFeverPulseState();
      expect(state.active).toBe(true);
      expect(state.theme).toBe(tc.expectedTheme);
      expect(state.bpm).toBe(tc.expectedBpm);
      expect(state.intensity).toBeCloseTo(1, 2);
      expect(state.spotlight).toBeCloseTo(tc.expectedSpotlight, 2);
    }

    // 2. WHALE/EPIC/LEGENDARY gift & LIMIT_UP trigger JACKPOT_GOLD with 0.95 spotlight
    mutedEngine.handleStageEffect({
      id: 'muted-jackpot',
      type: 'GIFT_SPECTACLE',
      timestamp: Date.now(),
      title: '嘉年华推盘',
      giftTier: 'LEGENDARY',
    });
    const startMs = performance.now();
    // Exact kick hit at beat 1 (148 BPM -> period ~405.4ms)
    const beatPeriodMs = 60_000 / 148;
    const atBeat1 = mutedEngine.getFeverPulseState(startMs + beatPeriodMs);
    const midBeat1 = mutedEngine.getFeverPulseState(startMs + beatPeriodMs * 1.5);
    const atBeat2 = mutedEngine.getFeverPulseState(startMs + beatPeriodMs * 2);

    expect(atBeat1.active).toBe(true);
    expect(atBeat1.theme).toBe('JACKPOT_GOLD');
    expect(atBeat1.spotlight).toBeCloseTo(0.95, 2);
    expect(atBeat1.beat).toBeGreaterThan(0.85);
    expect(midBeat1.beat).toBeLessThan(0.2);
    expect(atBeat2.beat).toBeGreaterThan(0.85);

    // 3. Spotlight decays smoothly in release tail (last 32% of 3200ms) and resets to NONE after expiry
    const inRelease = mutedEngine.getFeverPulseState(startMs + 2800);
    expect(inRelease.active).toBe(true);
    expect(inRelease.spotlight).toBeLessThan(0.5);
    expect(inRelease.spotlight).toBeGreaterThan(0.05);

    const afterEnd = mutedEngine.getFeverPulseState(startMs + 3300);
    expect(afterEnd.active).toBe(false);
    expect(afterEnd.theme).toBe('NONE');
    expect(afterEnd.spotlight).toBe(0);

    // 4. Subtle crossover (0.45) does NOT override an active high-spotlight jackpot (0.95)
    mutedEngine.playLimitUp();
    mutedEngine.playCrossover('DEATH');
    expect(mutedEngine.getFeverPulseState(performance.now() + 100).theme).toBe('JACKPOT_GOLD');

    mutedEngine.dispose();
    expect(mutedEngine.getFeverPulseState().active).toBe(false);
  });

  it('attaches AnalyserNode between compressor and masterGain when supported, boosts live energy from RMS, and disconnects cleanly on dispose', () => {
    class MockAnalyserNode extends MockNode {
      public fftSize = 2048;
      public smoothingTimeConstant = 0.8;
      public sampleValue = 128;
      public getByteTimeDomainData = vi.fn((arr: Uint8Array) => {
        arr.fill(this.sampleValue);
      });
    }

    let createdAnalyser: MockAnalyserNode | null = null;
    const scope = (typeof window !== 'undefined' ? window : globalThis) as Record<string, unknown>;
    scope.AudioContext = class extends MockAudioContext {
      public createAnalyser = vi.fn(() => {
        const node = new MockAnalyserNode();
        createdAnalyser = node;
        return node as unknown as AnalyserNode;
      });
      constructor() {
        super();
        latestCtx = this;
      }
    };

    const engine = new StageAudioEngine(true);
    expect(engine.unlock()).toBe(true);
    const ctx = latestCtx!;
    const comp = ctx.compressors[0];
    const masterGain = ctx.gains[1];

    expect(createdAnalyser).not.toBeNull();
    const analyser = createdAnalyser!;
    expect(analyser.fftSize).toBe(64);
    expect(comp.connections).toContain(analyser);
    expect(analyser.connections).toContain(masterGain);

    // Silent waveform (128) -> 0 live RMS energy when idle
    analyser.sampleValue = 128;
    expect(engine.getFeverPulseState().energy).toBe(0);

    // Loud waveform (200 -> deviation 72/128) -> boosts live RMS energy cleanly without allocating
    analyser.sampleValue = 200;
    const liveIdle = engine.getFeverPulseState();
    expect(liveIdle.active).toBe(false);
    expect(liveIdle.energy).toBeGreaterThan(0.2);

    engine.dispose();
    expect(analyser.disconnected).toBe(true);
  });

  it('produces 16 distinct non-repetitive musical sound signatures across all 16 MARKET_EVENT_TEMPLATES with zero square waves and full cleanup', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    const flavors = new Set<string>();
    const soundSignatures = new Set<string>();

    for (const tpl of MARKET_EVENT_TEMPLATES) {
      ctx.finishAllVoices();
      const oscBefore = ctx.oscillators.length;
      const bufBefore = ctx.bufferSources.length;

      const flavor = resolveMacroEventFlavor(`${tpl.id} ${tpl.title} ${tpl.headline}`);
      expect(flavor, `${tpl.id} must resolve to a bespoke flavor`).not.toBe('DEFAULT');
      flavors.add(flavor);

      engine.handleStageEffect({
        id: `tpl-${tpl.id}`,
        type: 'MARKET_EVENT',
        timestamp: Date.now(),
        title: tpl.title,
        subtitle: tpl.headline,
        severity: tpl.severity,
        meta: { templateId: tpl.id },
      });

      expect(engine.getActiveVoiceCount(), `${tpl.id} active voices`).toBeGreaterThanOrEqual(5);
      expect(engine.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

      const addedOscs = ctx.oscillators.slice(oscBefore);
      const addedBufs = ctx.bufferSources.slice(bufBefore);
      expect(addedOscs.some((o) => o.type === 'square')).toBe(false);

      const maxStopSec = Math.max(
        0,
        ...addedOscs.map((o) => (o.stop.mock.calls[0]?.[0] ?? 0) as number)
      );
      expect(maxStopSec, `${tpl.id} duration`).toBeGreaterThanOrEqual(1.45);

      // Fingerprint each template's oscillator initial frequencies + types + noise buffer count
      const sig =
        addedOscs
          .map((o) => `${o.type}:${Math.round(o.frequency.value)}:${o.frequency.setValueAtTime.mock.calls.map((c) => Math.round(c[0] as number)).slice(0, 6).join(',')}`)
          .join('|') + `#buf:${addedBufs.length}`;
      soundSignatures.add(sig);

      vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.newsAlert + 20);
    }

    expect(flavors.size).toBe(MARKET_EVENT_TEMPLATES.length);
    expect(soundSignatures.size).toBe(MARKET_EVENT_TEMPLATES.length);

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();
  });

  it('plays distinct category-tuned radar lock-on audio for playPatternAppear without overriding active jackpot spotlight', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    const signatures = new Set<string>();
    for (const cat of ['BULLISH', 'BEARISH', 'NEUTRAL'] as const) {
      ctx.finishAllVoices();
      const oscBefore = ctx.oscillators.length;
      engine.playPatternAppear(cat);

      const addedOscs = ctx.oscillators.slice(oscBefore);
      expect(addedOscs.length).toBeGreaterThanOrEqual(3);
      expect(addedOscs.some((o) => o.type === 'square')).toBe(false);
      expect(engine.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

      const sig = addedOscs
        .map((o) =>
          o.frequency.setValueAtTime.mock.calls.map((c) => Math.round(c[0] as number)).join(',')
        )
        .join('|');
      signatures.add(sig);

      // Cooldown prevents double-triggering within SOUND_COOLDOWNS_MS.patternAppear
      const oscAfterFirst = ctx.oscillators.length;
      engine.playPatternAppear(cat);
      expect(ctx.oscillators.length).toBe(oscAfterFirst);

      vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.patternAppear + 20);
    }

    expect(signatures.size).toBe(3);

    // Must NOT override an active JACKPOT_GOLD limit-up atmosphere
    ctx.finishAllVoices();
    engine.playLimitUp();
    engine.playPatternAppear('BEARISH');
    expect(engine.getFeverPulseState(performance.now() + 100).theme).toBe('JACKPOT_GOLD');

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();
  });

  it('infers effective category from flavor when playNewsAlert is called without an explicit category', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    engine.playNewsAlert('EXTREME', undefined, 'BLACK_SWAN');
    expect(engine.getFeverPulseState(performance.now() + 50).theme).toBe('BEAR_ALARM');

    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.newsAlert + 20);
    engine.playNewsAlert('HIGH', undefined, 'LIQUIDITY_TIDE');
    expect(engine.getFeverPulseState(performance.now() + 50).theme).toBe('CHAOS_STORM');

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();
  });

  it('plays distinct 150-BPM CHAOS_STORM fanfare for LIQUIDATION_BURST across LONG/SHORT/BOTH within voice & cooldown caps', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    const signatures = new Set<string>();
    for (const side of ['LONG', 'SHORT', undefined] as const) {
      ctx.finishAllVoices();
      const oscBefore = ctx.oscillators.length;
      engine.handleStageEffect({
        id: `lb-${side ?? 'BOTH'}`,
        type: 'LIQUIDATION_BURST',
        timestamp: Date.now(),
        title: '⚡ 急跌风暴 · 5人黄袍发车！',
        side,
        severity: 'EXTREME',
      });

      expect(engine.getFeverPulseState(performance.now() + 80).theme).toBe('CHAOS_STORM');
      expect(engine.getFeverPulseState(performance.now() + 80).bpm).toBe(150);

      const addedOscs = ctx.oscillators.slice(oscBefore);
      expect(addedOscs.length).toBeGreaterThanOrEqual(8);
      expect(addedOscs.some((o) => o.type === 'square')).toBe(false);
      expect(engine.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

      const sig = addedOscs
        .map((o) =>
          o.frequency.setValueAtTime.mock.calls
            .map((c) => Math.round(c[0] as number))
            .slice(0, 6)
            .join(',')
        )
        .join('|');
      signatures.add(sig);

      // Cooldown prevents re-triggering within SOUND_COOLDOWNS_MS.liquidationBurst
      const oscAfterFirst = ctx.oscillators.length;
      engine.playLiquidationBurst(side);
      expect(ctx.oscillators.length).toBe(oscAfterFirst);

      vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.liquidationBurst + 30);
    }

    expect(signatures.size).toBe(3);

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();
  });

  it('plays distinct Pachinko celebration (Kyuin + KICK/SNARE + 4-note fanfare + 6-ball cascade) vs shatter-failure (highpass shatter + dive + siren + sub-thud) for playPatternOutcome with 300ms cooldown and Fever sync', () => {
    expect(SOUND_COOLDOWNS_MS.patternOutcome).toBe(300);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1. SUCCESS: Kyuin pitch-whip (>= 3000Hz) + triumphant brass/synth fanfare + 6-ball cascade + JACKPOT_GOLD (1800ms, spotlight 0.65)
    const oscBeforeSuccess = ctx.oscillators.length;
    const bufBeforeSuccess = ctx.bufferSources.length;
    engine.playPatternOutcome('SUCCESS', 'BULLISH');

    const successOscs = ctx.oscillators.slice(oscBeforeSuccess);
    const successBufs = ctx.bufferSources.slice(bufBeforeSuccess);
    expect(successOscs.length).toBeGreaterThanOrEqual(6);
    expect(successOscs.some((o) => o.type === 'square')).toBe(false);
    expect(engine.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

    const hasSuccessKyuin = successOscs.some((o) =>
      o.frequency.exponentialRampToValueAtTime.mock.calls.some(([freq]) => (freq as number) >= 3000)
    );
    expect(hasSuccessKyuin).toBe(true);

    // 6-ball cascade sets >= 6 distinct metallic clink frequencies on its stream oscillator
    const hasSixBallCascade = successOscs.some(
      (o) => o.frequency.setValueAtTime.mock.calls.length >= 6
    );
    expect(hasSixBallCascade).toBe(true);

    // Fever atmosphere synced to JACKPOT_GOLD with 0.65 spotlight
    vi.advanceTimersByTime(100);
    const successFever = engine.getFeverPulseState();
    expect(successFever.active).toBe(true);
    expect(successFever.theme).toBe('JACKPOT_GOLD');
    expect(successFever.spotlight).toBeCloseTo(0.65, 2);

    // Cooldown (500ms) prevents immediate double-trigger
    const oscAfterSuccess = ctx.oscillators.length;
    engine.playPatternOutcome('FAILED', 'BULLISH');
    expect(ctx.oscillators.length).toBe(oscAfterSuccess);

    // Advance past 500ms cooldown -> FAILED plays shatter crack + descending dive + deep sub-thud + BEAR_ALARM
    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.patternOutcome + 20);
    const oscBeforeFail = ctx.oscillators.length;
    const bufBeforeFail = ctx.bufferSources.length;
    const filtersBeforeFail = ctx.filters.length;

    engine.playPatternOutcome('FAILED', 'BULLISH');

    const failOscs = ctx.oscillators.slice(oscBeforeFail);
    const failBufs = ctx.bufferSources.slice(bufBeforeFail);
    const failFilters = ctx.filters.slice(filtersBeforeFail);
    expect(failOscs.length).toBeGreaterThanOrEqual(5);
    expect(failOscs.some((o) => o.type === 'square')).toBe(false);
    expect(failBufs.length).toBeGreaterThanOrEqual(1); // high-passed metallic shatter noise burst
    expect(failFilters.some((f) => f.type === 'highpass')).toBe(true);

    // Deep sub-thud descends to <= 40Hz
    const hasDeepSubThud = failOscs.some((o) =>
      o.frequency.exponentialRampToValueAtTime.mock.calls.some(([freq]) => (freq as number) <= 40)
    );
    expect(hasDeepSubThud).toBe(true);

    // Distinct acoustic signature from SUCCESS
    const successSig = `${successOscs.length}:${successBufs.length}:${hasSuccessKyuin}`;
    const failHasKyuin = failOscs.some((o) =>
      o.frequency.exponentialRampToValueAtTime.mock.calls.some(([freq]) => (freq as number) >= 3000)
    );
    const failSig = `${failOscs.length}:${failBufs.length}:${failHasKyuin}`;
    expect(failSig).not.toBe(successSig);

    // Fever atmosphere switched to BEAR_ALARM (1800ms, spotlight 0.65)
    vi.advanceTimersByTime(100);
    const failFever = engine.getFeverPulseState();
    expect(failFever.active).toBe(true);
    expect(failFever.theme).toBe('BEAR_ALARM');
    expect(failFever.spotlight).toBeCloseTo(0.65, 2);

    // Expires cleanly after 1800ms
    vi.advanceTimersByTime(1750);
    expect(engine.getFeverPulseState().active).toBe(false);

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    engine.dispose();

    // Muted engine (?audio=0) still emits JACKPOT_GOLD & BEAR_ALARM visual pulse at 0.65 spotlight
    const muted = new StageAudioEngine(false);
    muted.playPatternOutcome('SUCCESS', 'BULLISH');
    vi.advanceTimersByTime(100);
    expect(muted.getFeverPulseState().theme).toBe('JACKPOT_GOLD');
    expect(muted.getFeverPulseState().spotlight).toBeCloseTo(0.65, 2);
    muted.playPatternOutcome('FAILED', 'BEARISH');
    vi.advanceTimersByTime(100);
    expect(muted.getFeverPulseState().theme).toBe('BEAR_ALARM');
    expect(muted.getFeverPulseState().spotlight).toBeCloseTo(0.65, 2);
    muted.dispose();
  });

  it('never starves playPatternOutcome(SUCCESS/FAILED) or playPatternAppear even when 10 AMBIENT trades + LEVEL_BREAKOUT + PATTERN_BREAKOUT + SONIC_BOOM fire immediately beforehand (ZERO dropped voices)', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    const saturateBreakoutStorm = () => {
      // Saturate AMBIENT_VOICE_SOFT_CAP (10 voices) with 10 bot trade clicks
      for (let i = 0; i < 10; i++) {
        engine.playTrade(i % 2 === 0 ? 'LONG' : 'SHORT', false);
        vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.trade + 5);
      }
      expect(engine.getActiveVoiceCount()).toBe(AMBIENT_VOICE_SOFT_CAP);

      // Fire simultaneous breakout VFX chain in the same instant (no onended yet!)
      vi.advanceTimersByTime(2000);
      engine.playLevelBreakout('RES', 'UP'); // 4 NORMAL -> 14
      engine.playPatternBreakout('LONG'); // 2 HIGH -> 16
      engine.playSonicBoom(true); // 5 HIGH -> 21
      expect(engine.getActiveVoiceCount()).toBe(21);
    };

    // 1. playPatternOutcome('SUCCESS') MUST acquire all 6 HIGH voices (ZERO dropped!) and crossfade prior music cue
    saturateBreakoutStorm();
    const voicesBeforeSuccess = engine.getActiveVoiceCount();
    const gainsBeforeSuccess = ctx.gains.length;
    engine.playPatternOutcome('SUCCESS', 'BULLISH');
    const successAdded = engine.getActiveVoiceCount() - voicesBeforeSuccess;
    expect(successAdded).toBe(6);
    expect(engine.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);
    const successCueBus = ctx.gains[gainsBeforeSuccess];
    expect(successCueBus).toBeDefined();

    // 2. playPatternOutcome('FAILED') right after 300ms cooldown MUST acquire all 5 HIGH voices (ZERO dropped!) and crossfade SUCCESS cue over 60ms
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.patternOutcome + 10);
    const voicesBeforeFail = engine.getActiveVoiceCount();
    engine.playPatternOutcome('FAILED', 'BULLISH');
    const failAdded = engine.getActiveVoiceCount() - voicesBeforeFail;
    expect(failAdded).toBe(5);
    expect(engine.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);
    expect(successCueBus.gain.linearRampToValueAtTime).toHaveBeenCalledWith(
      0.0001,
      expect.closeTo(0.06, 3)
    );

    // 3. playPatternAppear('BULLISH') right on top of the whole storm MUST STILL acquire all 4 HIGH voices (ZERO dropped!)
    const voicesBeforeAppear = engine.getActiveVoiceCount();
    engine.playPatternAppear('BULLISH');
    const appearAdded = engine.getActiveVoiceCount() - voicesBeforeAppear;
    expect(appearAdded).toBe(4);
    expect(engine.getActiveVoiceCount()).toBe(36);
    expect(engine.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    expect(ctx.oscillators.every((o) => o.disconnected)).toBe(true);
    expect(ctx.bufferSources.every((s) => s.disconnected)).toBe(true);
    expect(ctx.panners.every((p) => p.disconnected)).toBe(true);
    engine.dispose();
  });

  it('plays distinct musical Pachinko cues for playNeedleStab, playNeedleSnapback, playCampCheer, and playVolumeSignal with cooldowns and zero leaks', () => {
    expect(SOUND_COOLDOWNS_MS.needleStab).toBe(700);
    expect(SOUND_COOLDOWNS_MS.needleSnapback).toBe(700);
    expect(SOUND_COOLDOWNS_MS.campCheer).toBe(1400);
    expect(SOUND_COOLDOWNS_MS.volumeSignal).toBe(4500);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1. playNeedleStab: DOWN (1680 -> 420Hz, pan < 0) vs UP (520 -> 2180Hz, pan > 0)
    const oscBeforeStabDown = ctx.oscillators.length;
    const panBeforeStabDown = ctx.panners.length;
    engine.playNeedleStab('DOWN');
    expect(engine.getActiveVoiceCount()).toBe(6);
    const stabDownOscs = ctx.oscillators.slice(oscBeforeStabDown);
    expect(
      stabDownOscs.some(
        (o) =>
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 1680) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 420)
      )
    ).toBe(true);
    expect(ctx.panners.slice(panBeforeStabDown).every((p) => p.pan.value < 0)).toBe(true);
    // Cooldown suppresses immediate repeat
    const oscAfterStabDown = ctx.oscillators.length;
    engine.playNeedleStab('UP');
    expect(ctx.oscillators.length).toBe(oscAfterStabDown);

    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.needleStab + 20);
    const oscBeforeStabUp = ctx.oscillators.length;
    const panBeforeStabUp = ctx.panners.length;
    engine.playNeedleStab('UP');
    expect(engine.getActiveVoiceCount()).toBe(6);
    const stabUpOscs = ctx.oscillators.slice(oscBeforeStabUp);
    expect(
      stabUpOscs.some(
        (o) =>
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 520) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 2180)
      )
    ).toBe(true);
    expect(ctx.panners.slice(panBeforeStabUp).every((p) => p.pan.value > 0)).toBe(true);

    // 2. playNeedleSnapback: UP (480 -> 1960Hz + E6 crystal bell) vs DOWN (1960 -> 480Hz)
    ctx.finishAllVoices();
    const oscBeforeSnapUp = ctx.oscillators.length;
    const panBeforeSnapUp = ctx.panners.length;
    engine.playNeedleSnapback('UP');
    expect(engine.getActiveVoiceCount()).toBe(5);
    const snapUpOscs = ctx.oscillators.slice(oscBeforeSnapUp);
    expect(
      snapUpOscs.some(
        (o) =>
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 480) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 1960)
      )
    ).toBe(true);
    expect(
      snapUpOscs.some((o) =>
        o.frequency.setValueAtTime.mock.calls.some(([f]) => Math.abs((f as number) - 1318.51) < 1)
      )
    ).toBe(true);
    expect(ctx.panners.slice(panBeforeSnapUp).every((p) => p.pan.value > 0)).toBe(true);

    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.needleSnapback + 20);
    const oscBeforeSnapDown = ctx.oscillators.length;
    const panBeforeSnapDown = ctx.panners.length;
    engine.playNeedleSnapback('DOWN');
    expect(engine.getActiveVoiceCount()).toBe(5);
    const snapDownOscs = ctx.oscillators.slice(oscBeforeSnapDown);
    expect(
      snapDownOscs.some(
        (o) =>
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 1960) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 480)
      )
    ).toBe(true);
    expect(ctx.panners.slice(panBeforeSnapDown).every((p) => p.pan.value < 0)).toBe(true);

    // 3. playCampCheer: LONG (pan > 0, ascending 4-ball ripple) vs SHORT (pan < 0, descending 4-ball ripple)
    ctx.finishAllVoices();
    const oscBeforeCheerLong = ctx.oscillators.length;
    const panBeforeCheerLong = ctx.panners.length;
    engine.playCampCheer('LONG');
    expect(engine.getActiveVoiceCount()).toBe(2);
    expect(ctx.panners.slice(panBeforeCheerLong).every((p) => p.pan.value > 0)).toBe(true);
    const cheerLongFreqs = ctx.oscillators[oscBeforeCheerLong].frequency.setValueAtTime.mock.calls.map(
      (c) => c[0] as number
    );
    expect(cheerLongFreqs[cheerLongFreqs.length - 1]).toBeGreaterThan(cheerLongFreqs[0]);

    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.campCheer + 20);
    const oscBeforeCheerShort = ctx.oscillators.length;
    const panBeforeCheerShort = ctx.panners.length;
    engine.playCampCheer('SHORT');
    expect(engine.getActiveVoiceCount()).toBe(2);
    expect(ctx.panners.slice(panBeforeCheerShort).every((p) => p.pan.value < 0)).toBe(true);
    const cheerShortFreqs = ctx.oscillators[oscBeforeCheerShort].frequency.setValueAtTime.mock.calls.map(
      (c) => c[0] as number
    );
    expect(cheerShortFreqs[cheerShortFreqs.length - 1]).toBeLessThan(cheerShortFreqs[0]);

    // 4. playVolumeSignal: 3 distinct radar pings across EXPAND_UP / EXPAND_DOWN / DRY_UP
    const volSigs = new Set<string>();
    for (const kind of ['EXPAND_UP', 'EXPAND_DOWN', 'DRY_UP'] as const) {
      ctx.finishAllVoices();
      const oscStart = ctx.oscillators.length;
      engine.playVolumeSignal(kind);
      expect(engine.getActiveVoiceCount()).toBe(2);
      const added = ctx.oscillators.slice(oscStart);
      expect(added.some((o) => o.type === 'square')).toBe(false);
      const sig = added
        .map((o) =>
          o.frequency.setValueAtTime.mock.calls.map((c) => Math.round(c[0] as number)).join(',')
        )
        .join('|');
      volSigs.add(sig);

      // Cooldown blocks immediate re-trigger
      const afterFirst = ctx.oscillators.length;
      engine.playVolumeSignal(kind);
      expect(ctx.oscillators.length).toBe(afterFirst);

      vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.volumeSignal + 20);
    }
    expect(volSigs.size).toBe(3);

    // Zero leaks across all new cues
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    expect(ctx.oscillators.every((o) => o.disconnected)).toBe(true);
    expect(ctx.bufferSources.every((s) => s.disconnected)).toBe(true);
    expect(ctx.panners.every((p) => p.disconnected)).toBe(true);
    engine.dispose();
  });

  it('layers bullet-time slow-mo bass dive, directional needle pierce, and multi-layered crystal glass shatter in playNeedleStab plus elastic reverse-whoosh & shard settle in playNeedleSnapback', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1. playNeedleStab('DOWN'): Slow-mo dive (160 -> 44Hz / ~420ms) + directional pierce (1680 -> 420Hz) + impact crack + 8 staggered crystal shards
    const oscBeforeDown = ctx.oscillators.length;
    const bufBeforeDown = ctx.bufferSources.length;
    const filterBeforeDown = ctx.filters.length;
    const panBeforeDown = ctx.panners.length;

    engine.playNeedleStab('DOWN');

    const downOscs = ctx.oscillators.slice(oscBeforeDown);
    const downBufs = ctx.bufferSources.slice(bufBeforeDown);
    const downFilters = ctx.filters.slice(filterBeforeDown);
    const downPans = ctx.panners.slice(panBeforeDown);

    // Zero raw sawtooth or square oscillators anywhere in needle stab
    expect(downOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);

    // Layer 1: Bullet-time slow-mo pitch-dive bass drop (~160Hz -> 44Hz over ~420ms) + warm lowpass-filtered triangle
    const slowMoSub = downOscs.find(
      (o) =>
        o.type === 'sine' &&
        o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 160) &&
        o.frequency.exponentialRampToValueAtTime.mock.calls.some(
          ([f, t]) => f === 44 && (t as number) >= 0.38
        )
    );
    expect(slowMoSub).toBeDefined();
    expect(downOscs.some((o) => o.type === 'triangle' && o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 320))).toBe(true);

    // Layer 2: Razor needle pierce descending sweep 1680 -> 420Hz
    expect(
      downOscs.some(
        (o) =>
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 1680) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 420)
      )
    ).toBe(true);

    // Layer 3A: Short crisp bandpass noise impact crack across 2400–6500Hz
    expect(downBufs.length).toBe(1);
    const crackFilter = downFilters.find(
      (f) =>
        f.type === 'bandpass' &&
        f.frequency.setValueAtTime.mock.calls.some(([hz]) => (hz as number) >= 2400 && (hz as number) <= 6500) &&
        f.frequency.exponentialRampToValueAtTime.mock.calls.some(([hz]) => (hz as number) >= 2400 && (hz as number) <= 6500)
    );
    expect(crackFilter).toBeDefined();

    // Layer 3B: 6–9 (8) staggered glittering crystal glass shard tinkles (high-Q resonant bandpass filters + micro-staggered offsets 25ms..340ms)
    const highQGlassFilters = downFilters.filter((f) => f.type === 'bandpass' && f.Q.value >= 7);
    expect(highQGlassFilters).toHaveLength(2);
    const shardOnsets: Array<{ hz: number; t: number }> = [];
    for (const f of highQGlassFilters) {
      // Skip initial baseTime constructor setValueAtTime at t=0; collect actual staggered shard onsets
      for (const [hz, t] of f.frequency.setValueAtTime.mock.calls.slice(1)) {
        shardOnsets.push({ hz: hz as number, t: t as number });
      }
    }
    expect(shardOnsets.length).toBeGreaterThanOrEqual(6);
    expect(shardOnsets.length).toBeLessThanOrEqual(9);
    expect(shardOnsets.every((s) => s.hz >= 2600 && s.hz <= 6400)).toBe(true);
    expect(shardOnsets.every((s) => s.t >= 0.025 && s.t <= 0.34)).toBe(true);
    // Delicate stereo spread while staying strictly within DOWN (< 0) hemisphere
    const uniqueDownPanVals = new Set(downPans.map((p) => Number(p.pan.value.toFixed(2))));
    expect(uniqueDownPanVals.size).toBeGreaterThanOrEqual(3);
    expect(downPans.every((p) => p.pan.value < 0)).toBe(true);

    // Cooldown suppresses rapid repeat within SOUND_COOLDOWNS_MS.needleStab
    const voicesAfterDown = engine.getActiveVoiceCount();
    engine.playNeedleStab('UP');
    expect(engine.getActiveVoiceCount()).toBe(voicesAfterDown);

    // 2. playNeedleStab('UP'): Ascending pierce (520 -> 2180Hz) + slow-mo dive + glass shatter panned strictly > 0
    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.needleStab + 20);
    const oscBeforeUp = ctx.oscillators.length;
    const bufBeforeUp = ctx.bufferSources.length;
    const panBeforeUp = ctx.panners.length;

    engine.playNeedleStab('UP');

    const upOscs = ctx.oscillators.slice(oscBeforeUp);
    const upBufs = ctx.bufferSources.slice(bufBeforeUp);
    const upPans = ctx.panners.slice(panBeforeUp);
    expect(upOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(upBufs.length).toBe(1);
    expect(
      upOscs.some(
        (o) =>
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 520) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 2180)
      )
    ).toBe(true);
    expect(upPans.every((p) => p.pan.value > 0)).toBe(true);
    // Single cached noise buffer reused across both calls (1 reverb IR + 1 noise buffer = 2 total)
    expect(ctx.createBufferCalls).toBe(2);

    // 3. playNeedleSnapback('UP'): Reverse-whoosh noise cue + ascending sweep (480 -> 1960Hz) + E6 bell + settling shard droplets
    ctx.finishAllVoices();
    const oscBeforeSnapUp = ctx.oscillators.length;
    const bufBeforeSnapUp = ctx.bufferSources.length;
    const filterBeforeSnapUp = ctx.filters.length;
    const panBeforeSnapUp = ctx.panners.length;

    engine.playNeedleSnapback('UP');

    const snapUpOscs = ctx.oscillators.slice(oscBeforeSnapUp);
    const snapUpBufs = ctx.bufferSources.slice(bufBeforeSnapUp);
    const snapUpFilters = ctx.filters.slice(filterBeforeSnapUp);
    const snapUpPans = ctx.panners.slice(panBeforeSnapUp);
    expect(snapUpOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(snapUpBufs.length).toBe(1); // reverse-whoosh elastic time-resume noise sweep
    expect(snapUpFilters.some((f) => f.type === 'bandpass' && f.Q.value >= 7)).toBe(true); // settling shard droplets
    expect(snapUpPans.every((p) => p.pan.value > 0)).toBe(true);

    // Complete cleanup & zero leaks
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    expect(ctx.oscillators.every((o) => o.disconnected)).toBe(true);
    expect(ctx.bufferSources.every((s) => s.disconnected)).toBe(true);
    expect(ctx.panners.every((p) => p.disconnected)).toBe(true);
    engine.dispose();
  });

  it('plays unmistakably distinct signatures for playRecordBreak(NEW_HIGH) vs playRecordBreak(NEW_LOW) across pitch trajectory, noise/spectral layers, stereo pan, and Fever theme', () => {
    expect(SOUND_COOLDOWNS_MS.recordBreak).toBe(2000);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1. NEW_HIGH (炽金破顶交响): Ascending major-9th arpeggio (C5->E5->G5->B5->D6->G6), golden shimmer, 0 noise bursts, pan >= 0
    const oscBeforeHigh = ctx.oscillators.length;
    const bufBeforeHigh = ctx.bufferSources.length;
    const panBeforeHigh = ctx.panners.length;

    engine.playRecordBreak('NEW_HIGH');

    const highVoices = engine.getActiveVoiceCount();
    expect(highVoices).toBeGreaterThanOrEqual(5);
    expect(highVoices).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

    const highOscs = ctx.oscillators.slice(oscBeforeHigh);
    const highBufs = ctx.bufferSources.slice(bufBeforeHigh);
    const highPans = ctx.panners.slice(panBeforeHigh);

    // Zero square waves; any sawtooth connects strictly to a lowpass BiquadFilterNode
    expect(highOscs.some((o) => o.type === 'square')).toBe(false);
    for (const saw of highOscs.filter((o) => o.type === 'sawtooth')) {
      expect(saw.connections).toHaveLength(1);
      expect(saw.connections[0]).toBeInstanceOf(MockBiquadFilterNode);
      expect((saw.connections[0] as MockBiquadFilterNode).type).toBe('lowpass');
    }

    // Pure musical zenith fanfare (no harsh crunch noise) + upward Kyuin pitch whip (>= 3000Hz)
    expect(highBufs.length).toBe(0);
    expect(
      highOscs.some((o) =>
        o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => (f as number) >= 3000)
      )
    ).toBe(true);

    // Ascending major-9th arpeggio (C5 523.25 -> E5 659.25 -> G5 783.99 -> B5 987.77 -> D6 1174.66 -> G6 1567.98)
    const highArpOsc = highOscs.find((o) => {
      const freqs = o.frequency.setValueAtTime.mock.calls.map(([f]) => Math.round(f as number));
      return (
        freqs.includes(523) &&
        freqs.includes(659) &&
        freqs.includes(784) &&
        freqs.includes(988) &&
        freqs.includes(1175) &&
        freqs.includes(1568)
      );
    });
    expect(highArpOsc).toBeDefined();
    const highArpSeq = highArpOsc!.frequency.setValueAtTime.mock.calls.slice(1).map(([f]) => f as number);
    expect(highArpSeq[highArpSeq.length - 1]).toBeGreaterThan(highArpSeq[0]);

    // Gentle right/center stereo image (all panners >= 0, specifically > 0)
    expect(highPans.length).toBeGreaterThanOrEqual(4);
    expect(highPans.every((p) => p.pan.value > 0)).toBe(true);

    vi.advanceTimersByTime(100);
    expect(engine.getFeverPulseState().theme).toBe('JACKPOT_GOLD');

    // Cooldown suppresses immediate NEW_LOW overlap
    const oscAfterHigh = ctx.oscillators.length;
    engine.playRecordBreak('NEW_LOW');
    expect(ctx.oscillators.length).toBe(oscAfterHigh);

    // 2. NEW_LOW (极寒冰裂深渊): Heavy sub floor-crack (115 -> 34Hz) + brittle ice-fracture noise + descending dark-crystal (F5->Db5->B4->G4->C4), pan <= 0
    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.recordBreak + 20);
    const oscBeforeLow = ctx.oscillators.length;
    const bufBeforeLow = ctx.bufferSources.length;
    const filterBeforeLow = ctx.filters.length;
    const panBeforeLow = ctx.panners.length;

    engine.playRecordBreak('NEW_LOW');

    const lowVoices = engine.getActiveVoiceCount();
    expect(lowVoices).toBeGreaterThanOrEqual(5);
    expect(lowVoices).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

    const lowOscs = ctx.oscillators.slice(oscBeforeLow);
    const lowBufs = ctx.bufferSources.slice(bufBeforeLow);
    const lowFilters = ctx.filters.slice(filterBeforeLow);
    const lowPans = ctx.panners.slice(panBeforeLow);

    // Zero square or sawtooth waves in glacial dark-crystal palette
    expect(lowOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);

    // Heavy deep sub-bass floor-crack (115Hz -> 34Hz)
    expect(
      lowOscs.some(
        (o) =>
          o.type === 'sine' &&
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 115) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 34)
      )
    ).toBe(true);

    // Brittle ice-fracture filtered noise crunch (bandpass + highpass noise layers vs NEW_HIGH's 0)
    expect(lowBufs.length).toBeGreaterThanOrEqual(2);
    expect(lowFilters.some((f) => f.type === 'bandpass')).toBe(true);
    expect(lowFilters.some((f) => f.type === 'highpass')).toBe(true);

    // Descending dark-crystal icicle cascade (F5 698.46 -> Db5 554.37 -> B4 493.88 -> G4 392.0 -> C4 261.63)
    const lowCascadeOsc = lowOscs.find((o) => {
      const freqs = o.frequency.setValueAtTime.mock.calls.map(([f]) => Math.round(f as number));
      return (
        freqs.includes(698) &&
        freqs.includes(554) &&
        freqs.includes(494) &&
        freqs.includes(392) &&
        freqs.includes(262)
      );
    });
    expect(lowCascadeOsc).toBeDefined();
    const lowCascadeSeq = lowCascadeOsc!.frequency.setValueAtTime.mock.calls.slice(1).map(([f]) => f as number);
    expect(lowCascadeSeq[lowCascadeSeq.length - 1]).toBeLessThan(lowCascadeSeq[0]);

    // Gentle left/center stereo image (all panners <= 0, specifically < 0) — full stereo contrast with NEW_HIGH
    expect(lowPans.length).toBeGreaterThanOrEqual(4);
    expect(lowPans.every((p) => p.pan.value < 0)).toBe(true);

    vi.advanceTimersByTime(100);
    expect(engine.getFeverPulseState().theme).toBe('FREEZE_ICE');

    // Complete zero-leak cleanup
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    expect(ctx.oscillators.every((o) => o.disconnected)).toBe(true);
    expect(ctx.bufferSources.every((s) => s.disconnected)).toBe(true);
    expect(ctx.panners.every((p) => p.disconnected)).toBe(true);
    engine.dispose();
  });

  it('plays all 5 choreographed Settlement Cinema SFX cues (FANFARE_START, PODIUM_23_REVEAL, MVP_CROWN_BURST, WINNERS_WALL_SHIMMER, SCORE_TICK) with 20ms odometer micro-cooldown and zero leaks', () => {
    expect(SETTLEMENT_SCORE_TICK_COOLDOWN_MS).toBe(20);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1. FANFARE_START: warm sub impact (125 -> 48Hz) + brassy triangle/sine victory swell through lowpass
    const oscBeforeFanfare = ctx.oscillators.length;
    const filterBeforeFanfare = ctx.filters.length;
    engine.playSettlementCinemaCue('FANFARE_START');
    const fanfareOscs = ctx.oscillators.slice(oscBeforeFanfare);
    const fanfareFilters = ctx.filters.slice(filterBeforeFanfare);
    expect(engine.getActiveVoiceCount()).toBe(3);
    expect(fanfareOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(
      fanfareOscs.some(
        (o) =>
          o.type === 'sine' &&
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 125) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 48)
      )
    ).toBe(true);
    expect(fanfareOscs.some((o) => o.type === 'triangle')).toBe(true);
    expect(fanfareFilters.some((f) => f.type === 'lowpass')).toBe(true);

    // 2. PODIUM_23_REVEAL: twin stereo rising silver/bronze chime bounce (E5 -> G5 -> B5)
    ctx.finishAllVoices();
    const oscBeforePodium = ctx.oscillators.length;
    const panBeforePodium = ctx.panners.length;
    engine.playSettlementCinemaCue('PODIUM_23_REVEAL');
    const podiumOscs = ctx.oscillators.slice(oscBeforePodium);
    const podiumPans = ctx.panners.slice(panBeforePodium);
    expect(engine.getActiveVoiceCount()).toBe(2);
    expect(podiumOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(podiumPans.some((p) => p.pan.value < 0)).toBe(true);
    expect(podiumPans.some((p) => p.pan.value > 0)).toBe(true);
    const egbOscs = podiumOscs.filter((o) => {
      const freqs = o.frequency.setValueAtTime.mock.calls.map(([f]) => Math.round(f as number));
      return freqs.includes(659) && freqs.includes(784) && freqs.includes(988);
    });
    expect(egbOscs.length).toBeGreaterThanOrEqual(2);

    // 3. MVP_CROWN_BURST: royal crown burst chord (C5+E5+G5+C6+E6) + coin/starburst sparkle cascade
    ctx.finishAllVoices();
    const oscBeforeMvp = ctx.oscillators.length;
    engine.playSettlementCinemaCue('MVP_CROWN_BURST');
    const mvpOscs = ctx.oscillators.slice(oscBeforeMvp);
    expect(engine.getActiveVoiceCount()).toBe(5);
    expect(mvpOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    const mvpInitFreqs = mvpOscs.flatMap((o) =>
      o.frequency.setValueAtTime.mock.calls.map(([f]) => Math.round(f as number))
    );
    for (const chordTone of [523, 659, 784, 1047, 1319]) {
      expect(mvpInitFreqs, `MVP chord tone ${chordTone}Hz`).toContain(chordTone);
    }
    expect(
      mvpOscs.some((o) =>
        o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => (f as number) >= 3000)
      )
    ).toBe(true);

    // 4. WINNERS_WALL_SHIMMER: glittering ascending harp + glockenspiel arpeggio
    ctx.finishAllVoices();
    const oscBeforeWall = ctx.oscillators.length;
    engine.playSettlementCinemaCue('WINNERS_WALL_SHIMMER');
    const wallOscs = ctx.oscillators.slice(oscBeforeWall);
    expect(engine.getActiveVoiceCount()).toBe(2);
    expect(wallOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    const harpOsc = wallOscs.find((o) => o.frequency.setValueAtTime.mock.calls.length >= 9);
    expect(harpOsc).toBeDefined();
    const harpSeq = harpOsc!.frequency.setValueAtTime.mock.calls.slice(1).map(([f]) => f as number);
    expect(harpSeq[harpSeq.length - 1]).toBeGreaterThan(harpSeq[0]);

    // 5. SCORE_TICK: crisp ~18ms odometer tick with 20ms micro-cooldown
    ctx.finishAllVoices();
    const oscBeforeTick = ctx.oscillators.length;
    engine.playSettlementCinemaCue('SCORE_TICK');
    expect(engine.getActiveVoiceCount()).toBe(1);
    const firstTickOscs = ctx.oscillators.slice(oscBeforeTick);
    expect(firstTickOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    const tickStopSec = Math.max(...firstTickOscs.map((o) => (o.stop.mock.calls[0]?.[0] ?? 0) as number));
    expect(tickStopSec).toBeLessThanOrEqual(0.03);

    // Immediate tick within 20ms micro-cooldown is suppressed
    const oscAfterFirstTick = ctx.oscillators.length;
    vi.advanceTimersByTime(10);
    engine.playSettlementCinemaCue('SCORE_TICK');
    expect(ctx.oscillators.length).toBe(oscAfterFirstTick);

    // After 20ms micro-cooldown expires, next tick plays cleanly
    vi.advanceTimersByTime(SETTLEMENT_SCORE_TICK_COOLDOWN_MS);
    engine.playSettlementCinemaCue('SCORE_TICK');
    expect(ctx.oscillators.length).toBeGreaterThan(oscAfterFirstTick);

    // Complete zero-leak cleanup
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    expect(ctx.oscillators.every((o) => o.disconnected)).toBe(true);
    expect(ctx.bufferSources.every((s) => s.disconnected)).toBe(true);
    expect(ctx.panners.every((p) => p.disconnected)).toBe(true);
    engine.dispose();
  });

  it('plays all 5 cinematic Round Intro Bootloader SFX cues (BLACKOUT_IGNITE, accelerating KLINE_TICK, KLINE_LOCKED, 5-step MODULE_UNLOCK + ARENA_FLOOR thump, ARENA_READY) with 14ms tick guard and zero leaks', () => {
    expect(ROUND_INTRO_KLINE_TICK_COOLDOWN_MS).toBe(14);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1. BLACKOUT_IGNITE: deep theater blackout bass drop (120 -> 38Hz) + laser scan hum + bandpass sweep
    const oscBeforeBlackout = ctx.oscillators.length;
    const bufBeforeBlackout = ctx.bufferSources.length;
    engine.playRoundIntroCue({ kind: 'BLACKOUT_IGNITE' });
    const blackoutOscs = ctx.oscillators.slice(oscBeforeBlackout);
    const blackoutBufs = ctx.bufferSources.slice(bufBeforeBlackout);
    expect(engine.getActiveVoiceCount()).toBe(3);
    expect(blackoutOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(blackoutBufs.length).toBe(1);
    expect(
      blackoutOscs.some(
        (o) =>
          o.type === 'sine' &&
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 120) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 38)
      )
    ).toBe(true);

    // 2. KLINE_TICK: pitch climbs smoothly from ~330Hz (progress=0) to ~1320Hz (progress=1), brighter on isUp, 14ms micro-guard
    ctx.finishAllVoices();
    const oscBeforeTick0 = ctx.oscillators.length;
    const panBeforeTick0 = ctx.panners.length;
    engine.playRoundIntroCue({ kind: 'KLINE_TICK', index: 0, total: 20, progress: 0, isUp: true });
    const tick0Carrier = ctx.oscillators[oscBeforeTick0];
    const tick0Freq = tick0Carrier.frequency.setValueAtTime.mock.calls[0]?.[0] as number;
    expect(tick0Freq).toBeCloseTo(330, 1);
    expect(tick0Carrier.type).toBe('triangle');
    expect(ctx.panners[panBeforeTick0].pan.value).toBeGreaterThan(0);

    // Within 14ms micro-guard -> suppressed
    const oscAfterTick0 = ctx.oscillators.length;
    vi.advanceTimersByTime(6);
    engine.playRoundIntroCue({ kind: 'KLINE_TICK', index: 1, total: 20, progress: 0.2, isUp: false });
    expect(ctx.oscillators.length).toBe(oscAfterTick0);

    // Advance past 14ms -> progress=0.5 (isUp: false, cooler sine, pan < 0)
    vi.advanceTimersByTime(ROUND_INTRO_KLINE_TICK_COOLDOWN_MS);
    const oscBeforeTickMid = ctx.oscillators.length;
    const panBeforeTickMid = ctx.panners.length;
    engine.playRoundIntroCue({ kind: 'KLINE_TICK', index: 10, total: 20, progress: 0.5, isUp: false });
    const tickMidCarrier = ctx.oscillators[oscBeforeTickMid];
    const tickMidFreq = tickMidCarrier.frequency.setValueAtTime.mock.calls[0]?.[0] as number;
    expect(tickMidFreq).toBeCloseTo(660, 1);
    expect(tickMidCarrier.type).toBe('sine');
    expect(ctx.panners[panBeforeTickMid].pan.value).toBeLessThan(0);

    // Advance past 14ms -> progress=1.0 reaches ~1320Hz
    vi.advanceTimersByTime(ROUND_INTRO_KLINE_TICK_COOLDOWN_MS + 2);
    const oscBeforeTickEnd = ctx.oscillators.length;
    engine.playRoundIntroCue({ kind: 'KLINE_TICK', index: 19, total: 20, progress: 1, isUp: true });
    const tickEndFreq = ctx.oscillators[oscBeforeTickEnd].frequency.setValueAtTime.mock.calls[0]?.[0] as number;
    expect(tickEndFreq).toBeCloseTo(1320, 1);
    expect(tickEndFreq).toBeGreaterThan(tickMidFreq);
    expect(tickMidFreq).toBeGreaterThan(tick0Freq);

    // 3. KLINE_LOCKED: golden lock-in boom + chord + crystal lock chime
    ctx.finishAllVoices();
    const oscBeforeLocked = ctx.oscillators.length;
    engine.playRoundIntroCue({ kind: 'KLINE_LOCKED' });
    const lockedOscs = ctx.oscillators.slice(oscBeforeLocked);
    expect(engine.getActiveVoiceCount()).toBe(4);
    expect(lockedOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(
      lockedOscs.some(
        (o) =>
          o.type === 'sine' &&
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 150) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 50)
      )
    ).toBe(true);

    // 4. MODULE_UNLOCK: 5 ascending futuristic chimes (C5 -> D5 -> E5 -> G5 -> B5) + extra low-mid gate thump on ARENA_FLOOR
    const moduleSteps: ReadonlyArray<{
      module: 'TOP_RULES' | 'HEADER_NEWS' | 'POWER_PODIUM' | 'ARENA_FLOOR' | 'BOTTOM_CMD';
      stepIndex: number;
      expectedHz: number;
      expectedVoices: number;
    }> = [
      { module: 'TOP_RULES', stepIndex: 0, expectedHz: 523.25, expectedVoices: 1 },
      { module: 'HEADER_NEWS', stepIndex: 1, expectedHz: 587.33, expectedVoices: 1 },
      { module: 'POWER_PODIUM', stepIndex: 2, expectedHz: 659.25, expectedVoices: 1 },
      { module: 'ARENA_FLOOR', stepIndex: 3, expectedHz: 783.99, expectedVoices: 2 },
      { module: 'BOTTOM_CMD', stepIndex: 4, expectedHz: 987.77, expectedVoices: 1 },
    ];

    const unlockedFreqs: number[] = [];
    for (const ms of moduleSteps) {
      ctx.finishAllVoices();
      const oscStart = ctx.oscillators.length;
      engine.playRoundIntroCue({ kind: 'MODULE_UNLOCK', module: ms.module, stepIndex: ms.stepIndex });
      expect(engine.getActiveVoiceCount(), `${ms.module} voice count`).toBe(ms.expectedVoices);
      const stepOscs = ctx.oscillators.slice(oscStart);
      expect(stepOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
      const chimeFreq = stepOscs[0].frequency.setValueAtTime.mock.calls[0]?.[0] as number;
      expect(chimeFreq).toBeCloseTo(ms.expectedHz, 1);
      unlockedFreqs.push(chimeFreq);

      if (ms.module === 'ARENA_FLOOR') {
        // Extra warm low-mid gate thump (165 -> 72Hz)
        expect(
          stepOscs.some(
            (o) =>
              o.type === 'sine' &&
              o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 165) &&
              o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 72)
          )
        ).toBe(true);
      }
      vi.advanceTimersByTime(155);
    }
    for (let i = 1; i < unlockedFreqs.length; i++) {
      expect(unlockedFreqs[i]).toBeGreaterThan(unlockedFreqs[i - 1]);
    }

    // 5. ARENA_READY: triumphant broadcast-live impact chord + sparkling upward flourish
    ctx.finishAllVoices();
    const oscBeforeReady = ctx.oscillators.length;
    engine.playRoundIntroCue({ kind: 'ARENA_READY' });
    const readyOscs = ctx.oscillators.slice(oscBeforeReady);
    expect(engine.getActiveVoiceCount()).toBe(4);
    expect(readyOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(
      readyOscs.some((o) =>
        o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => (f as number) >= 3000)
      )
    ).toBe(true);

    // Complete zero-leak cleanup
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    expect(ctx.oscillators.every((o) => o.disconnected)).toBe(true);
    expect(ctx.bufferSources.every((s) => s.disconnected)).toBe(true);
    expect(ctx.panners.every((p) => p.disconnected)).toBe(true);
    engine.dispose();
  });

  it('plays cinematic playSurgeZoomIn (UP & DOWN) and airy playSurgeZoomOut with zero square/sawtooth waves, cooldown protection, and full node cleanup', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1. playSurgeZoomIn('UP'): punchy kick (165 -> 60Hz, above 45Hz HPF) + rising bandpass swoosh (650 -> 4800Hz) + G-major chord + Kyuin sparkle
    const oscBeforeUp = ctx.oscillators.length;
    const bufBeforeUp = ctx.bufferSources.length;
    const filtBeforeUp = ctx.filters.length;
    engine.playSurgeZoomIn('UP');
    expect(engine.getActiveVoiceCount()).toBe(4);

    const upOscs = ctx.oscillators.slice(oscBeforeUp);
    const upBufs = ctx.bufferSources.slice(bufBeforeUp);
    const upFilters = ctx.filters.slice(filtBeforeUp);
    expect(upOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(upBufs.length).toBe(1);
    expect(
      upOscs.some(
        (o) =>
          o.type === 'sine' &&
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 165) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 60)
      )
    ).toBe(true);
    expect(
      upFilters.some(
        (f) =>
          f.type === 'bandpass' &&
          f.frequency.setValueAtTime.mock.calls.some(([hz]) => hz === 650) &&
          f.frequency.exponentialRampToValueAtTime.mock.calls.some(([hz]) => hz === 4800)
      )
    ).toBe(true);
    // Signature Pachinko Kyuin sparkle accent (980*0.96 -> 3136*0.96 -> 2637.02*0.96)
    expect(
      upOscs.some(
        (o) =>
          o.type === 'sine' &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(
            ([f]) => Math.abs((f as number) - 3136 * 0.96) < 1
          )
      )
    ).toBe(true);

    // Cooldown suppresses immediate double-trigger
    const oscAfterUp = ctx.oscillators.length;
    engine.playSurgeZoomIn('DOWN');
    expect(ctx.oscillators.length).toBe(oscAfterUp);

    // 2. After cooldown, playSurgeZoomIn('DOWN'): punchy audible kick (165 -> 58Hz > 45Hz HPF) + crisp dive swoosh (4800 -> 1150Hz) + clean harmonic electric dive sparkle (1975.53 -> 1318.51 -> 987.77Hz)
    ctx.finishAllVoices();
    vi.advanceTimersByTime(SOUND_COOLDOWNS_MS.surgeZoomIn + 20);
    const oscBeforeDown = ctx.oscillators.length;
    const filtBeforeDown = ctx.filters.length;
    engine.playSurgeZoomIn('DOWN');
    expect(engine.getActiveVoiceCount()).toBe(4);

    const downOscs = ctx.oscillators.slice(oscBeforeDown);
    const downFilters = ctx.filters.slice(filtBeforeDown);
    expect(downOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(
      downOscs.some(
        (o) =>
          o.type === 'sine' &&
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 165) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 58)
      )
    ).toBe(true);
    expect(
      downFilters.some(
        (f) =>
          f.type === 'bandpass' &&
          f.frequency.setValueAtTime.mock.calls.some(([hz]) => hz === 4800) &&
          f.frequency.exponentialRampToValueAtTime.mock.calls.some(([hz]) => hz === 1150)
      )
    ).toBe(true);
    expect(
      downOscs.some(
        (o) =>
          o.type === 'sine' &&
          o.frequency.setValueAtTime.mock.calls.some(([f]) => f === 1975.53) &&
          o.frequency.exponentialRampToValueAtTime.mock.calls.some(([f]) => f === 1318.51)
      )
    ).toBe(true);

    // 3. playSurgeZoomOut(): gentle crisp air-release swoosh (2400 -> 620Hz) + soft settling chime
    ctx.finishAllVoices();
    const oscBeforeOut = ctx.oscillators.length;
    const bufBeforeOut = ctx.bufferSources.length;
    const filtBeforeOut = ctx.filters.length;
    engine.playSurgeZoomOut();
    expect(engine.getActiveVoiceCount()).toBe(2);

    const outOscs = ctx.oscillators.slice(oscBeforeOut);
    const outBufs = ctx.bufferSources.slice(bufBeforeOut);
    const outFilters = ctx.filters.slice(filtBeforeOut);
    expect(outOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(outBufs.length).toBe(1);
    expect(
      outFilters.some(
        (f) =>
          f.type === 'bandpass' &&
          f.frequency.setValueAtTime.mock.calls.some(([hz]) => hz === 2400) &&
          f.frequency.exponentialRampToValueAtTime.mock.calls.some(([hz]) => hz === 620)
      )
    ).toBe(true);

    // Full zero-leak cleanup
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    expect(ctx.oscillators.every((o) => o.disconnected)).toBe(true);
    expect(ctx.bufferSources.every((s) => s.disconnected)).toBe(true);
    expect(ctx.panners.every((p) => p.disconnected)).toBe(true);
    engine.dispose();
  });

  it('starts continuous UP surge charge cleanly with ZERO square/sawtooth waves, zero per-frame allocation, strictly monotonic pitch/filter/LFO climb (0.2 -> 0.5 -> 0.9), and UP milestone chimes', () => {
    expect(SURGE_CHARGE_SMOOTHING_TAU_SEC).toBeCloseTo(0.055, 5);
    expect(SURGE_CHARGE_STOP_FADE_SEC).toBeCloseTo(0.24, 5);
    expect(SURGE_CHARGE_MILESTONE_THRESHOLDS).toEqual([1.5, 2.5, 3.5]);

    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // Below progress <= 0.04 does not allocate any nodes yet
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 0.03,
      dir: 'UP',
      intensity: 0.2,
      velocity: 0.4,
      deltaPct: 0.5,
    });
    expect(ctx.oscillators).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);

    const oscStart = ctx.oscillators.length;
    const bufStart = ctx.bufferSources.length;
    const filterStart = ctx.filters.length;
    const gainStart = ctx.gains.length;

    const intensities = [0.2, 0.5, 0.9] as const;
    for (const intensity of intensities) {
      const params: SurgeChargeAudioParams = {
        active: true,
        progress: 0.85,
        dir: 'UP',
        intensity,
        velocity: 0.5,
        deltaPct: 0.8,
      };
      engine.updateSurgeChargeAudio(params);
    }

    // Lazily created ONCE: 4 oscillators (triangle core, sine 1.5× fifth, sine 0.5× sub, sine LFO) + 1 looping noise source
    const chargeOscs = ctx.oscillators.slice(oscStart);
    const chargeBufs = ctx.bufferSources.slice(bufStart);
    const chargeFilters = ctx.filters.slice(filterStart);
    const chargeGains = ctx.gains.slice(gainStart);

    expect(chargeOscs).toHaveLength(4);
    expect(chargeBufs).toHaveLength(1);
    expect(chargeOscs.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);
    expect(chargeOscs[0].type).toBe('triangle');
    expect(chargeOscs[1].type).toBe('sine');
    expect(chargeOscs[2].type).toBe('sine');
    expect(chargeOscs[3].type).toBe('sine');
    expect(chargeFilters[0].type).toBe('lowpass');
    expect(chargeFilters[1].type).toBe('bandpass');
    // Cached reverb IR + single cached noise buffer only
    expect(ctx.createBufferCalls).toBe(2);

    const [coreOsc, harmOsc, subOsc, lfoOsc] = chargeOscs;
    const resonantFilter = chargeFilters[0];

    // 3 modulation steps (0.2 -> 0.5 -> 0.9) using 55ms setTargetAtTime smoothing
    const coreCalls = coreOsc.frequency.setTargetAtTime.mock.calls;
    const harmCalls = harmOsc.frequency.setTargetAtTime.mock.calls;
    const subCalls = subOsc.frequency.setTargetAtTime.mock.calls;
    const filterCalls = resonantFilter.frequency.setTargetAtTime.mock.calls;
    const lfoCalls = lfoOsc.frequency.setTargetAtTime.mock.calls;

    expect(coreCalls).toHaveLength(3);
    for (const [, , tau] of coreCalls) {
      expect(tau).toBeCloseTo(SURGE_CHARGE_SMOOTHING_TAU_SEC, 5);
    }

    const coreFreqs = coreCalls.map(([hz]) => hz as number);
    const harmFreqs = harmCalls.map(([hz]) => hz as number);
    const subFreqs = subCalls.map(([hz]) => hz as number);
    const filterCutoffs = filterCalls.map(([hz]) => hz as number);
    const lfoRates = lfoCalls.map(([hz]) => hz as number);

    // Strictly monotonic climb for UP surge across 0.2 -> 0.5 -> 0.9 (D4 293.66 -> G5 783.99 Hz)
    expect(coreFreqs[0]).toBeGreaterThanOrEqual(293.66);
    expect(coreFreqs[1]).toBeGreaterThan(coreFreqs[0]);
    expect(coreFreqs[2]).toBeGreaterThan(coreFreqs[1]);
    expect(coreFreqs[2]).toBeLessThanOrEqual(784);

    // Exact 1.5× heroic fifth harmonic and 0.5× sub-octave tracking (well above MASTER_HIGHPASS_HZ)
    for (let i = 0; i < 3; i++) {
      expect(harmFreqs[i]).toBeCloseTo(coreFreqs[i] * 1.5, 2);
      expect(subFreqs[i]).toBeCloseTo(coreFreqs[i] * 0.5, 2);
      expect(subFreqs[i]).toBeGreaterThan(MASTER_HIGHPASS_HZ * 2);
    }

    // Warm glossy resonant lowpass opens smoothly (1100 -> 3400 Hz) and silky musical LFO accelerates (3.8 -> 7.6 Hz, zero harsh buzz)
    expect(filterCutoffs[0]).toBeGreaterThanOrEqual(1100);
    expect(filterCutoffs[1]).toBeGreaterThan(filterCutoffs[0]);
    expect(filterCutoffs[2]).toBeGreaterThan(filterCutoffs[1]);
    expect(filterCutoffs[2]).toBeLessThanOrEqual(3400);

    expect(lfoRates[0]).toBeGreaterThanOrEqual(3.8);
    expect(lfoRates[1]).toBeGreaterThan(lfoRates[0]);
    expect(lfoRates[2]).toBeGreaterThan(lfoRates[1]);
    expect(lfoRates[2]).toBeLessThanOrEqual(7.6);

    // Peak UP surge (intensity=1, velocity=+1) reaches heroic G5 (783.99 Hz)
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'UP',
      intensity: 1.0,
      velocity: 1.0,
      deltaPct: 1.0,
    });
    expect(ctx.oscillators.length).toBe(4); // Still zero extra oscillators at t=0
    const peakCoreHz = coreOsc.frequency.setTargetAtTime.mock.calls.at(-1)?.[0] as number;
    expect(peakCoreHz).toBeCloseTo(783.99, 1);

    // Peak Surge Milestone Chimes: E6 (1318.51), G6 (1567.98), B6 (1975.53) at 1.5%, 2.5%, 3.5%
    const expectedUpMilestones = [
      { deltaPct: 1.6, hz: SURGE_CHARGE_MILESTONE_UP_FREQS[0] },
      { deltaPct: 2.6, hz: SURGE_CHARGE_MILESTONE_UP_FREQS[1] },
      { deltaPct: 3.6, hz: SURGE_CHARGE_MILESTONE_UP_FREQS[2] },
    ];
    for (const ms of expectedUpMilestones) {
      const beforeMs = ctx.oscillators.length;
      engine.updateSurgeChargeAudio({
        active: true,
        progress: 1.0,
        dir: 'UP',
        intensity: 0.9,
        velocity: 0.6,
        deltaPct: ms.deltaPct,
      });
      const added = ctx.oscillators.slice(beforeMs);
      expect(added).toHaveLength(2); // 1 pure-sine crystal bell (carrier + modulator)
      expect(added.every((o) => o.type === 'sine')).toBe(true);
      expect(added[0].frequency.setValueAtTime.mock.calls[0]?.[0]).toBeCloseTo(ms.hz, 1);

      // Repeating same milestone does NOT re-trigger duplicate chime
      const afterMs = ctx.oscillators.length;
      engine.updateSurgeChargeAudio({
        active: true,
        progress: 1.0,
        dir: 'UP',
        intensity: 0.9,
        velocity: 0.6,
        deltaPct: ms.deltaPct + 0.1,
      });
      expect(ctx.oscillators.length).toBe(afterMs);
    }

    // Supportive continuous bed gain stays warmly tucked under the sparkling Pachinko arpeggio (<= 0.175)
    const chargeMasterGain = chargeGains[chargeGains.length - 1];
    const maxMasterGain = Math.max(
      ...chargeMasterGain.gain.setTargetAtTime.mock.calls.map(([g]) => g as number)
    );
    expect(maxMasterGain).toBeGreaterThanOrEqual(0.12);
    expect(maxMasterGain).toBeLessThanOrEqual(0.175);

    engine.dispose();
  });

  it('drives exciting, equally audible DOWN plunge charge in crisp speaker range (440 -> 220 Hz, sub >= 110 Hz), power-fifth 1.5× overtone, opening lowpass (1150 -> 3600 Hz), equal-loudness gain parity, and escalating bright DOWN crystal milestones', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    for (const intensity of [0.2, 0.5, 0.9]) {
      engine.updateSurgeChargeAudio({
        active: true,
        progress: 0.9,
        dir: 'DOWN',
        intensity,
        velocity: -0.5,
        deltaPct: -0.8,
      });
    }

    // Zero square/sawtooth and zero per-frame oscillator reallocation at t=0
    expect(ctx.oscillators).toHaveLength(4);
    expect(ctx.oscillators.some((o) => o.type === 'square' || o.type === 'sawtooth')).toBe(false);

    const [coreOsc, harmOsc, subOsc, lfoOsc] = ctx.oscillators;
    // Master chain uses 3 filters (hp, presence, lp), so charge resonant lowpass is index 3
    const resonantFilter = ctx.filters[3];
    expect(resonantFilter.type).toBe('lowpass');

    const coreFreqs = coreOsc.frequency.setTargetAtTime.mock.calls.map(([hz]) => hz as number);
    const harmFreqs = harmOsc.frequency.setTargetAtTime.mock.calls.map(([hz]) => hz as number);
    const subFreqs = subOsc.frequency.setTargetAtTime.mock.calls.map(([hz]) => hz as number);
    const filterCutoffs = resonantFilter.frequency.setTargetAtTime.mock.calls.map(
      ([hz]) => hz as number
    );
    const lfoRates = lfoOsc.frequency.setTargetAtTime.mock.calls.map(([hz]) => hz as number);

    // Strictly monotonic high-voltage dive for DOWN plunge: f(0.2) > f(0.5) > f(0.9), ALWAYS >= 220 Hz (loud on phone/laptop speakers!)
    expect(coreFreqs).toHaveLength(3);
    expect(coreFreqs[0]).toBeLessThanOrEqual(440);
    expect(coreFreqs[1]).toBeLessThan(coreFreqs[0]);
    expect(coreFreqs[2]).toBeLessThan(coreFreqs[1]);
    expect(coreFreqs[2]).toBeGreaterThanOrEqual(220);

    // Clean electric power-fifth 1.5× overtone and 0.5× sub ALWAYS well above MASTER_HIGHPASS_HZ (45 Hz)
    for (let i = 0; i < 3; i++) {
      expect(harmFreqs[i]).toBeCloseTo(coreFreqs[i] * 1.5, 2);
      expect(subFreqs[i]).toBeCloseTo(Math.max(100, coreFreqs[i] * 0.5), 2);
      expect(subFreqs[i]).toBeGreaterThanOrEqual(110);
      expect(subFreqs[i]).toBeGreaterThan(MASTER_HIGHPASS_HZ * 2);
    }

    // Filter OPENS bright as dive intensifies (1150 -> 3600 Hz, NEVER muffled down to 380 Hz!)
    expect(filterCutoffs[0]).toBeGreaterThanOrEqual(1150);
    expect(filterCutoffs[1]).toBeGreaterThan(filterCutoffs[0]);
    expect(filterCutoffs[2]).toBeGreaterThan(filterCutoffs[1]);
    expect(filterCutoffs[2]).toBeLessThanOrEqual(3600);

    // Silky musical LFO accelerates (3.8 -> 7.6 Hz, zero harsh helicopter wobble)
    expect(lfoRates[0]).toBeGreaterThanOrEqual(3.8);
    expect(lfoRates[1]).toBeGreaterThan(lfoRates[0]);
    expect(lfoRates[2]).toBeGreaterThan(lfoRates[1]);
    expect(lfoRates[2]).toBeLessThanOrEqual(7.6);

    // Peak DOWN plunge (intensity=1, velocity=-1) lands squarely on audible A3 (220 Hz)
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'DOWN',
      intensity: 1.0,
      velocity: -1.0,
      deltaPct: -1.0,
    });
    expect(coreOsc.frequency.setTargetAtTime.mock.calls.at(-1)?.[0]).toBeCloseTo(220, 1);

    // Equal-loudness gain parity: DOWN masterGain at matching intensity is >= UP masterGain
    const chargeMasterGain = ctx.gains[ctx.gains.length - 1];
    const downPeakGain = chargeMasterGain.gain.setTargetAtTime.mock.calls.at(-1)?.[0] as number;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'UP',
      intensity: 1.0,
      velocity: 1.0,
      deltaPct: 1.0,
    });
    const upPeakGain = chargeMasterGain.gain.setTargetAtTime.mock.calls.at(-1)?.[0] as number;
    expect(downPeakGain).toBeGreaterThanOrEqual(upPeakGain);
    expect(downPeakGain).toBeLessThanOrEqual(0.195);

    // Counter-direction deltaPct (+2.0 while DOWN) must NOT fire a DOWN milestone
    const oscBeforeCounter = ctx.oscillators.length;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'DOWN',
      intensity: 0.8,
      velocity: -0.4,
      deltaPct: 2.0,
    });
    expect(ctx.oscillators.length).toBe(oscBeforeCounter);

    // DOWN milestones ESCALATE upward in voltage & excitement (B5 -> E6 -> G6, loud on all speakers!)
    expect(SURGE_CHARGE_MILESTONE_DOWN_FREQS[1]).toBeGreaterThan(SURGE_CHARGE_MILESTONE_DOWN_FREQS[0]);
    expect(SURGE_CHARGE_MILESTONE_DOWN_FREQS[2]).toBeGreaterThan(SURGE_CHARGE_MILESTONE_DOWN_FREQS[1]);

    // True DOWN milestone (-2.6%) fires escalating bright crystal bell (E6 = 1318.51 Hz)
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'DOWN',
      intensity: 0.8,
      velocity: -0.6,
      deltaPct: -2.6,
    });
    const downChimeOscs = ctx.oscillators.slice(oscBeforeCounter);
    expect(downChimeOscs).toHaveLength(2);
    expect(downChimeOscs.every((o) => o.type === 'sine')).toBe(true);
    expect(downChimeOscs[0].frequency.setValueAtTime.mock.calls[0]?.[0]).toBeCloseTo(
      SURGE_CHARGE_MILESTONE_DOWN_FREQS[1],
      1
    );

    engine.dispose();
  });

  it('triggers accelerating HIGH-priority Japanese Pachinko fever pulses + downbeat heartbeat kick on BOTH UP and DOWN (even when activeVoices >= AMBIENT_VOICE_SOFT_CAP!), pauses on pullback, and cleans up every voice', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    // 1. Start UP charge at t=0 -> initializes bed (4 oscs), schedules first fever pulse at t=0.075
    ctx.currentTime = 0;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 0.85,
      dir: 'UP',
      intensity: 0.25,
      velocity: 0.4,
      deltaPct: 0.5,
    });
    expect(ctx.oscillators).toHaveLength(4);

    // Advance to t=0.08 -> beat 0 fires singing 2-op pure-sine pulse + 1-osc arcade heartbeat kick (3 pure-sine oscs)
    ctx.currentTime = 0.08;
    const beforeUpPulse1 = ctx.oscillators.length;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 0.9,
      dir: 'UP',
      intensity: 0.25,
      velocity: 0.4,
      deltaPct: 0.6,
    });
    const upPulse1 = ctx.oscillators.slice(beforeUpPulse1);
    expect(upPulse1).toHaveLength(3); // 2-op pure-sine Pachinko pulse + 1-osc heartbeat sub-punch on downbeat
    expect(upPulse1.every((o) => o.type === 'sine')).toBe(true);
    const upPulse1Hz = upPulse1[0].frequency.setValueAtTime.mock.calls[0]?.[0] as number;
    expect(SURGE_CHARGE_ARP_UP_FREQS).toContain(upPulse1Hz);
    // Pure harmonic 2.0x FM shimmer (zero dissonant clang)
    expect(upPulse1[1].frequency.setValueAtTime.mock.calls[0]?.[0]).toBeCloseTo(upPulse1Hz * 2.0, 1);

    // At low intensity (0.25), interval is ~0.146s -> calling at t=0.16 does NOT fire yet
    ctx.currentTime = 0.16;
    const beforeLowWait = ctx.oscillators.length;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 0.9,
      dir: 'UP',
      intensity: 0.25,
      velocity: 0.4,
      deltaPct: 0.7,
    });
    expect(ctx.oscillators.length).toBe(beforeLowWait);

    // At high intensity (0.95), beat 1 fires at t=0.25 (2 pure-sine oscs) and next interval accelerates to ~80ms
    ctx.currentTime = 0.25;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'UP',
      intensity: 0.95,
      velocity: 0.8,
      deltaPct: 1.0,
    });
    expect(ctx.oscillators.length).toBe(beforeLowWait + 2);

    ctx.currentTime = 0.34; // +90ms later: beat 2 fires quickly because tempo accelerated!
    const beforeHighPulse = ctx.oscillators.length;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'UP',
      intensity: 0.95,
      velocity: 0.8,
      deltaPct: 1.1,
    });
    expect(ctx.oscillators.length).toBe(beforeHighPulse + 2);

    // Pullback against UP (velocity = -0.6 -> motionFactor < 0.5) suppresses excited arpeggio pulses
    ctx.currentTime = 0.65;
    const beforePullback = ctx.oscillators.length;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'UP',
      intensity: 0.85,
      velocity: -0.6,
      deltaPct: 0.8,
    });
    expect(ctx.oscillators.length).toBe(beforePullback);

    // 2. Busy-room voice-cap immunity: push activeVoices past AMBIENT_VOICE_SOFT_CAP (10+)
    //    via real simultaneous stage SFX, then flip to DOWN -> HIGH-priority DOWN diving riffs STILL fire cleanly!
    engine.playLimitDown();
    engine.playSonicBoom(false);
    engine.playLevelBreakout('SUP', 'DOWN');
    expect(engine.getActiveVoiceCount()).toBeGreaterThanOrEqual(AMBIENT_VOICE_SOFT_CAP);

    ctx.currentTime = 0.7;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'DOWN',
      intensity: 0.2,
      velocity: -0.5,
      deltaPct: -0.5,
    });
    // Collect a full 4-note DOWN diving phrase at low intensity (0.2) and verify downward dive contour!
    const lowDownNotes: number[] = [];
    let tCursor = 0.78;
    for (let s = 0; s < 4; s++) {
      const beforeStep = ctx.oscillators.length;
      ctx.currentTime = tCursor;
      engine.updateSurgeChargeAudio({
        active: true,
        progress: 1.0,
        dir: 'DOWN',
        intensity: 0.2,
        velocity: -0.5,
        deltaPct: -0.6,
      });
      const stepOscs = ctx.oscillators.slice(beforeStep);
      expect(stepOscs.length).toBeGreaterThanOrEqual(2);
      expect(stepOscs.every((o) => o.type === 'sine')).toBe(true);
      const hz = stepOscs[0].frequency.setValueAtTime.mock.calls[0]?.[0] as number;
      expect(SURGE_CHARGE_ARP_DOWN_FREQS).toContain(hz);
      lowDownNotes.push(hz);
      tCursor += 0.2;
    }
    // Every 4-note DOWN riff dives sharply downward (step 0 > step 1 > step 2 > step 3)
    expect(lowDownNotes[0]).toBeGreaterThan(lowDownNotes[1]);
    expect(lowDownNotes[1]).toBeGreaterThan(lowDownNotes[2]);
    expect(lowDownNotes[2]).toBeGreaterThan(lowDownNotes[3]);

    // Now escalate DOWN intensity to 0.9 -> register CLIMBS upward into blazing high-voltage band!
    const beforeHighDown = ctx.oscillators.length;
    ctx.currentTime = tCursor + 0.2;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'DOWN',
      intensity: 0.9,
      velocity: -0.8,
      deltaPct: -1.0,
    });
    const highDownOscs = ctx.oscillators.slice(beforeHighDown);
    expect(highDownOscs.length).toBeGreaterThanOrEqual(2);
    const highDownHz = highDownOscs[0].frequency.setValueAtTime.mock.calls[0]?.[0] as number;
    expect(highDownHz).toBeGreaterThan(lowDownNotes[0]); // Blazing G6 (1568 Hz) > low tier G5 (784 Hz)!

    // Complete all transient pulse voices + stop surge -> zero leaked voices or nodes
    engine.stopSurgeChargeAudio();
    vi.advanceTimersByTime(300);
    ctx.finishAllVoices();
    expect(engine.getActiveVoiceCount()).toBe(0);
    expect(ctx.oscillators.every((o) => o.disconnected)).toBe(true);

    engine.dispose();
  });

  it('attenuates charge gain cleanly when velocity stalls near 0 or pulls back against dir, and dips pitch on pullback', () => {
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    const gainStart = ctx.gains.length;

    // 1. UP Surge: Accelerating (+0.6) -> Stalled (0.0) -> Pulling back (-0.5)
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'UP',
      intensity: 0.75,
      velocity: 0.6,
      deltaPct: 1.0,
    });
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'UP',
      intensity: 0.75,
      velocity: 0.0,
      deltaPct: 1.0,
    });
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'UP',
      intensity: 0.75,
      velocity: -0.5,
      deltaPct: 0.8,
    });

    const coreOsc = ctx.oscillators[0];
    const chargeMasterGain = ctx.gains[ctx.gains.length - 1];
    expect(ctx.gains.length).toBeGreaterThan(gainStart);

    const upGainCalls = chargeMasterGain.gain.setTargetAtTime.mock.calls.map(([g]) => g as number);
    const upFreqCalls = coreOsc.frequency.setTargetAtTime.mock.calls.map(([hz]) => hz as number);
    expect(upGainCalls).toHaveLength(3);

    const [upActiveGain, upStallGain, upPullbackGain] = upGainCalls;
    const [upActiveFreq, , upPullbackFreq] = upFreqCalls;

    // Full expressive gain when accelerating, energetic ~0.66x when stalled, ~0.36x when pulling back
    expect(upActiveGain).toBeGreaterThanOrEqual(0.12);
    expect(upActiveGain).toBeLessThanOrEqual(0.175);
    expect(upStallGain / upActiveGain).toBeCloseTo(0.66, 1);
    expect(upPullbackGain / upActiveGain).toBeCloseTo(0.36, 1);
    expect(upPullbackGain).toBeLessThan(upStallGain);
    expect(upStallGain).toBeLessThan(upActiveGain);
    // Pitch gently dips when pulling back against UP
    expect(upPullbackFreq).toBeLessThan(upActiveFreq);

    // 2. DOWN Plunge: Accelerating (-0.6) -> Stalled (0.0) -> Pulling back (+0.5)
    const callOffset = chargeMasterGain.gain.setTargetAtTime.mock.calls.length;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'DOWN',
      intensity: 0.75,
      velocity: -0.6,
      deltaPct: -1.0,
    });
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'DOWN',
      intensity: 0.75,
      velocity: 0.0,
      deltaPct: -1.0,
    });
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'DOWN',
      intensity: 0.75,
      velocity: 0.5,
      deltaPct: -0.8,
    });

    const downGainCalls = chargeMasterGain.gain.setTargetAtTime.mock.calls
      .slice(callOffset)
      .map(([g]) => g as number);
    const downFreqCalls = coreOsc.frequency.setTargetAtTime.mock.calls
      .slice(callOffset)
      .map(([hz]) => hz as number);

    const [downActiveGain, downStallGain, downPullbackGain] = downGainCalls;
    const [downActiveFreq, , downPullbackFreq] = downFreqCalls;

    expect(downStallGain / downActiveGain).toBeCloseTo(0.66, 1);
    expect(downPullbackGain / downActiveGain).toBeCloseTo(0.36, 1);
    expect(downPullbackGain).toBeLessThan(downStallGain);
    expect(downStallGain).toBeLessThan(downActiveGain);
    // Bouncing upward against DOWN relaxes plunge pitch upward
    expect(downPullbackFreq).toBeGreaterThan(downActiveFreq);

    engine.dispose();
  });

  it('ramps down smoothly over 240ms and stops/disconnects 100% of active surge charge nodes with zero leaks on active:false, setMuted(true), stopAll(), and dispose()', () => {
    // Sub-case A: active: false ramps down over 240ms, stops all sources, disconnects 100% of nodes, and resets milestones
    const engine = new StageAudioEngine(true);
    engine.unlock();
    const ctx = latestCtx!;

    const oscStartA = ctx.oscillators.length;
    const bufStartA = ctx.bufferSources.length;
    const filtStartA = ctx.filters.length;
    const gainStartA = ctx.gains.length;
    const panStartA = ctx.panners.length;

    engine.updateSurgeChargeAudio({
      active: true,
      progress: 0.9,
      dir: 'UP',
      intensity: 0.7,
      velocity: 0.5,
      deltaPct: 1.6, // triggers 1.5% milestone
    });
    const chargeMasterGainA = ctx.gains[gainStartA + 6];
    const chargeOscsA = ctx.oscillators.slice(oscStartA, oscStartA + 4);
    const chargeBufsA = ctx.bufferSources.slice(bufStartA);
    const chargeFiltersA = ctx.filters.slice(filtStartA);
    const chargeGainsA = ctx.gains.slice(gainStartA, gainStartA + 7);
    const chargePannersA = ctx.panners.slice(panStartA, panStartA + 1);

    // Finish the milestone chime voice so we isolate the continuous charge voice cleanup
    for (const chimeOsc of ctx.oscillators.slice(oscStartA + 4)) {
      chimeOsc.triggerEnded();
    }
    expect(engine.getActiveVoiceCount()).toBe(1);

    // Turn active: false -> smooth 240ms ramp to 0.0001 + scheduled stop on every source
    engine.updateSurgeChargeAudio({
      active: false,
      progress: 0,
      dir: 'UP',
      intensity: 0,
      velocity: 0,
      deltaPct: 0,
    });

    expect(
      chargeMasterGainA.gain.exponentialRampToValueAtTime.mock.calls.some(
        ([val, when]) => val === 0.0001 && Math.abs((when as number) - SURGE_CHARGE_STOP_FADE_SEC) < 1e-4
      )
    ).toBe(true);
    for (const osc of chargeOscsA) {
      expect(osc.stop).toHaveBeenCalledTimes(1);
    }
    expect(chargeBufsA[0].stop).toHaveBeenCalledTimes(1);

    // Advance past 240ms fade + 30ms cleanup window -> 100% disconnected & activeVoices === 0
    vi.advanceTimersByTime(300);
    expect(engine.getActiveVoiceCount()).toBe(0);
    for (const node of [
      ...chargeOscsA,
      ...chargeBufsA,
      ...chargeFiltersA,
      ...chargeGainsA,
      ...chargePannersA,
    ]) {
      expect(node.disconnected).toBe(true);
    }

    // Sub-case B: New surge starts cleanly & milestone resets; setMuted(true) ramps down, stops & disconnects 100% of nodes
    const oscStartB = ctx.oscillators.length;
    const bufStartB = ctx.bufferSources.length;
    const filtStartB = ctx.filters.length;
    const gainStartB = ctx.gains.length;

    engine.updateSurgeChargeAudio({
      active: true,
      progress: 0.9,
      dir: 'UP',
      intensity: 0.6,
      velocity: 0.5,
      deltaPct: 1.6, // milestone MUST re-trigger because state was reset!
    });
    // 4 continuous charge oscillators + 2 milestone crystal bell oscillators = 6
    expect(ctx.oscillators.length - oscStartB).toBe(6);
    const chargeOscsB = ctx.oscillators.slice(oscStartB, oscStartB + 4);
    const chargeBufsB = ctx.bufferSources.slice(bufStartB);
    const chargeFiltersB = ctx.filters.slice(filtStartB);
    const chargeGainsB = ctx.gains.slice(gainStartB, gainStartB + 7);
    const chargeMasterGainB = ctx.gains[gainStartB + 6];

    for (const chimeOsc of ctx.oscillators.slice(oscStartB + 4)) {
      chimeOsc.triggerEnded();
    }

    engine.setMuted(true);
    expect(engine.isMuted()).toBe(true);
    expect(engine.isEnabled()).toBe(false);
    expect(
      chargeMasterGainB.gain.exponentialRampToValueAtTime.mock.calls.some(
        ([val, when]) => val === 0.0001 && Math.abs((when as number) - SURGE_CHARGE_STOP_FADE_SEC) < 1e-4
      )
    ).toBe(true);
    for (const osc of chargeOscsB) {
      expect(osc.stop).toHaveBeenCalledTimes(1);
    }
    expect(chargeBufsB[0].stop).toHaveBeenCalledTimes(1);

    // While muted, updateSurgeChargeAudio allocates ZERO new oscillators
    const oscCountWhileMuted = ctx.oscillators.length;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'UP',
      intensity: 0.9,
      velocity: 0.8,
      deltaPct: 3.0,
    });
    expect(ctx.oscillators.length).toBe(oscCountWhileMuted);

    vi.advanceTimersByTime(300);
    expect(engine.getActiveVoiceCount()).toBe(0);
    for (const node of [...chargeOscsB, ...chargeBufsB, ...chargeFiltersB, ...chargeGainsB]) {
      expect(node.disconnected).toBe(true);
    }

    // Sub-case C: Unmute -> start charge -> stopAll() ramps down & cleans up cleanly
    engine.setMuted(false);
    const oscStartC = ctx.oscillators.length;
    const bufStartC = ctx.bufferSources.length;
    engine.updateSurgeChargeAudio({
      active: true,
      progress: 0.8,
      dir: 'DOWN',
      intensity: 0.5,
      velocity: -0.4,
      deltaPct: -0.6,
    });
    const chargeOscsC = ctx.oscillators.slice(oscStartC);
    const chargeBufsC = ctx.bufferSources.slice(bufStartC);
    engine.stopAll();
    for (const osc of chargeOscsC) {
      expect(osc.stop).toHaveBeenCalledTimes(1);
    }
    expect(chargeBufsC[0].stop).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300);
    expect(chargeOscsC.every((o) => o.disconnected)).toBe(true);
    expect(chargeBufsC.every((b) => b.disconnected)).toBe(true);

    // Sub-case D: dispose() while surge charge is actively running immediately stops & disconnects 100% of nodes synchronously
    const oscStartD = ctx.oscillators.length;
    const bufStartD = ctx.bufferSources.length;
    const filtStartD = ctx.filters.length;
    const gainStartD = ctx.gains.length;
    const panStartD = ctx.panners.length;

    engine.updateSurgeChargeAudio({
      active: true,
      progress: 1.0,
      dir: 'UP',
      intensity: 0.8,
      velocity: 0.6,
      deltaPct: 0.9,
    });
    const chargeOscsD = ctx.oscillators.slice(oscStartD);
    const chargeBufsD = ctx.bufferSources.slice(bufStartD);
    const chargeFiltersD = ctx.filters.slice(filtStartD);
    const chargeGainsD = ctx.gains.slice(gainStartD);
    const chargePannersD = ctx.panners.slice(panStartD);

    engine.dispose();
    expect(engine.getActiveVoiceCount()).toBe(0);
    for (const osc of chargeOscsD) {
      expect(osc.stop).toHaveBeenCalledTimes(1);
      expect(osc.disconnected).toBe(true);
    }
    for (const buf of chargeBufsD) {
      expect(buf.stop).toHaveBeenCalledTimes(1);
      expect(buf.disconnected).toBe(true);
    }
    for (const node of [...chargeFiltersD, ...chargeGainsD, ...chargePannersD]) {
      expect(node.disconnected).toBe(true);
    }
  });
});
