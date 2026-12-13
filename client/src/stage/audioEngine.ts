import type {
  BgmCatalogResponse,
  BgmTriggerDirection,
  GiftTier,
  GiftVfxStyle,
  MarketEventCategory,
  PositionSide,
  RoundSettlementSummary,
  StageEffectEvent,
  TechnicalPatternCategory,
} from '@livestock/shared';
import {
  BgmRhythmPlayer,
  IDLE_BGM_RHYTHM,
  type BgmAudioBusHandle,
  type BgmPlaybackLockState,
  type BgmRhythmState,
} from './bgmRhythmEngine';
import { resolveEffectEventCategory } from './klineGeometry';
import { resolveMacroEventFlavor, type MacroEventVfxFlavor } from './klineEventVfx';

type AudioContextConstructor = typeof AudioContext;

export type AudioSoundKey =
  | 'enter'
  | 'trade'
  | 'bigOrder'
  | 'closeWin'
  | 'closeLoss'
  | 'levelBreakout'
  | 'sonicBoom'
  | 'crossover'
  | 'recordBreak'
  | 'streak'
  | 'limitUp'
  | 'limitDown'
  | 'boardBroken'
  | 'floorToCeiling'
  | 'liquidation'
  | 'liquidationBurst'
  | 'revive'
  | 'newsAlert'
  | 'retailRally'
  | 'followJoin'
  | 'shieldBlock'
  | 'patternAppear'
  | 'patternOutcome'
  | 'patternBreakout'
  | 'needleStab'
  | 'needleSnapback'
  | 'campCheer'
  | 'volumeSignal'
  | 'gift'
  | 'roundBell'
  | 'roundOpenMusic'
  | 'middayShiftMusic'
  | 'closingSprintMusic'
  | 'settlementMusic'
  | 'closingTick'
  | 'autoReply'
  | 'surgeZoomIn'
  | 'surgeZoomOut';

export interface MusicalNoteStep {
  /** Note frequency in Hz */
  freq: number;
  /** Start offset in seconds from phrase start */
  offset: number;
  /** Note duration in seconds */
  duration: number;
  /** Optional velocity multiplier (0.1..1.5, default 1.0) */
  velocity?: number;
}

export type ArcadeDrumKind = 'KICK' | 'SNARE' | 'HIHAT';

interface ArcadeDrumStep {
  offset: number;
  kind: ArcadeDrumKind;
  velocity?: number;
}

export type VoicePriority = 'AMBIENT' | 'NORMAL' | 'HIGH';

export type SettlementCinemaAudioCue =
  | 'FANFARE_START'
  | 'PODIUM_23_REVEAL'
  | 'MVP_CROWN_BURST'
  | 'WINNERS_WALL_SHIMMER'
  | 'SCORE_TICK';

export type RoundIntroAudioModuleId =
  | 'TOP_RULES'
  | 'HEADER_NEWS'
  | 'POWER_PODIUM'
  | 'ARENA_FLOOR'
  | 'BOTTOM_CMD';

export type RoundIntroAudioCue =
  | { kind: 'BLACKOUT_IGNITE' }
  | { kind: 'KLINE_TICK'; index: number; total: number; progress: number; isUp: boolean }
  | { kind: 'KLINE_LOCKED' }
  | { kind: 'MODULE_UNLOCK'; module: RoundIntroAudioModuleId; stepIndex: number }
  | { kind: 'ARENA_READY' };

export const SETTLEMENT_SCORE_TICK_COOLDOWN_MS = 20;
export const ROUND_INTRO_KLINE_TICK_COOLDOWN_MS = 14;

export interface SurgeChargeAudioParams {
  active: boolean;
  progress: number;   // 0..1 zoom envelope
  dir: 'UP' | 'DOWN'; // real-time candle direction
  intensity: number;  // 0..1 normalized surge magnitude
  velocity: number;   // -1..+1 signed real-time rise/fall rate
  deltaPct: number;   // real-time signed % move from anchor
}

export const SURGE_CHARGE_SMOOTHING_TAU_SEC = 0.055;
export const SURGE_CHARGE_STOP_FADE_SEC = 0.24;
export const SURGE_CHARGE_MILESTONE_THRESHOLDS = [1.5, 2.5, 3.5] as const;
export const SURGE_CHARGE_MILESTONE_UP_FREQS = [1318.51, 1567.98, 1975.53] as const; // E6, G6, B6 escalating heroic major
export const SURGE_CHARGE_MILESTONE_DOWN_FREQS = [987.77, 1318.51, 1567.98] as const; // B5, E6, G6 escalating high-voltage minor
export const SURGE_CHARGE_ARP_UP_FREQS = [
  587.33, 659.25, 783.99, 880.0, 987.77, 1174.66, 1318.51, 1567.98,
] as const; // D5..G6 heroic G-major pentatonic Pachinko fever ladder
export const SURGE_CHARGE_ARP_DOWN_FREQS = [
  783.99, 659.25, 587.33, 493.88,
  987.77, 880.0, 783.99, 659.25,
  1318.51, 1174.66, 987.77, 783.99,
  1567.98, 1318.51, 1174.66, 987.77,
] as const; // 4×4 high-voltage E-minor diving Pachinko riffs (each 4-note phrase dives down while register climbs with intensity!)

export type FeverAtmosphereTheme =
  | 'NONE'
  | 'BULL_FEVER'
  | 'BEAR_ALARM'
  | 'CHAOS_STORM'
  | 'RESCUE_AURA'
  | 'FREEZE_ICE'
  | 'JACKPOT_GOLD';

export interface FeverPulseState {
  active: boolean;
  theme: FeverAtmosphereTheme;
  /** 0..1 overall cue intensity envelope (smooth fade in/out over cue duration) */
  intensity: number;
  /** 0..1 sharp 145-BPM kick-drum beat pulse synced to music cue start (plus optional AnalyserNode boost) */
  beat: number;
  /** 0..1 combined visual energy (beat + live audio RMS when running) */
  energy: number;
  /** 0..1 spotlight dimming strength (peaks on major events/jackpots to spotlight foreground VFX) */
  spotlight: number;
  bpm: number;
}

export const IDLE_FEVER_PULSE: Readonly<FeverPulseState> = Object.freeze({
  active: false,
  theme: 'NONE',
  intensity: 0,
  beat: 0,
  energy: 0,
  spotlight: 0,
  bpm: 145,
});

export const MAX_ACTIVE_VOICES = 36;
export const AMBIENT_VOICE_SOFT_CAP = 10;
export const NORMAL_VOICE_SOFT_CAP = 16;

export const MASTER_HIGHPASS_HZ = 45;
export const MASTER_PRESENCE_CUT_HZ = 2800;
export const MASTER_PRESENCE_CUT_DB = -1.5;
export const MASTER_PRESENCE_Q = 1.1;
export const MASTER_LOWPASS_HZ = 13_500;
export const MASTER_DRY_GAIN = 0.85;
export const MASTER_REVERB_SEND_GAIN = 0.18;
export const MASTER_REVERB_DURATION_SEC = 0.55;
export const MASTER_COMPRESSOR_THRESHOLD_DB = -10;
export const MASTER_COMPRESSOR_RATIO = 8;
export const MASTER_GAIN_LEVEL = 0.46;

export const SOUND_COOLDOWNS_MS: Readonly<Record<AudioSoundKey, number>> = {
  enter: 900,
  trade: 360,
  bigOrder: 480,
  closeWin: 450,
  closeLoss: 500,
  levelBreakout: 900,
  sonicBoom: 1200,
  crossover: 1400,
  recordBreak: 2000,
  streak: 1100,
  limitUp: 1200,
  limitDown: 1200,
  boardBroken: 900,
  floorToCeiling: 1500,
  liquidation: 550,
  liquidationBurst: 1200,
  revive: 420,
  newsAlert: 250,
  retailRally: 900,
  followJoin: 420,
  shieldBlock: 320,
  patternAppear: 350,
  patternOutcome: 300,
  patternBreakout: 800,
  needleStab: 700,
  needleSnapback: 700,
  campCheer: 1400,
  volumeSignal: 4500,
  gift: 300,
  roundBell: 800,
  roundOpenMusic: 3000,
  middayShiftMusic: 2500,
  closingSprintMusic: 2500,
  settlementMusic: 3000,
  closingTick: 650,
  autoReply: 3200,
  surgeZoomIn: 450,
  surgeZoomOut: 450,
};

interface MusicCueSession {
  gainNode: GainNode;
  remainingVoices: number;
  fadedOut: boolean;
}

interface SurgeChargeVoice {
  coreOsc: OscillatorNode;
  harmOsc: OscillatorNode;
  subOsc: OscillatorNode;
  lfoOsc: OscillatorNode;
  noiseSrc: AudioBufferSourceNode;
  coreGain: GainNode;
  harmGain: GainNode;
  subGain: GainNode;
  resonantFilter: BiquadFilterNode;
  shimmerFilter: BiquadFilterNode;
  shimmerGain: GainNode;
  lfoDepthGain: GainNode;
  pulseGain: GainNode;
  chargeMasterGain: GainNode;
  panner: StereoPannerNode | null;
  lastGainTarget: number;
  stopped: boolean;
  cleanedUp: boolean;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  cleanup: () => void;
}

interface SurgeChargeComputedTargets {
  dir: 'UP' | 'DOWN';
  progress: number;
  intensity: number;
  velocity: number;
  deltaPct: number;
  alignedVelocity: number;
  motionFactor: number;
  coreFreq: number;
  harmFreq: number;
  subFreq: number;
  resonantCutoff: number;
  resonantQ: number;
  shimmerCutoff: number;
  shimmerGain: number;
  lfoRate: number;
  lfoDepth: number;
  pulseBase: number;
  harmGain: number;
  subGain: number;
  masterGain: number;
  pan: number;
}

const GIFT_TIER_RANK: Readonly<Record<GiftTier, number>> = {
  MICRO: 0,
  SMALL: 1,
  MEDIUM: 2,
  LARGE: 3,
  WHALE: 4,
  EPIC: 5,
  LEGENDARY: 6,
};

/** Subtle pentatonic pitch steps for joyful musical follow-join bursts */
const FOLLOW_PITCH_STEPS = [1, 1.05946, 1.12246, 1.18921, 1.25992] as const;

/** Crisp mechanical score odometer tick frequencies (micro-cycled to prevent phasing) */
const SCORE_TICK_FREQS = [2080, 2240, 2400, 2280] as const;

/** Ascending futuristic module unlock ladder (C5 -> D5 -> E5 -> G5 -> B5) */
const ROUND_INTRO_MODULE_FREQS = [523.25, 587.33, 659.25, 783.99, 987.77] as const;
const ROUND_INTRO_MODULE_PANS = [-0.16, -0.08, 0.04, 0.12, 0.2] as const;

/** Authentic metallic exchange / parlor golden bell partial ratios */
const BELL_PARTIAL_RATIOS = [1.0, 2.0, 2.76, 4.07] as const;

/** Deterministic metallic steel-ball frequency palette (2400Hz - 4650Hz) for ジャラジャラ cascades */
const BALL_CLINK_FREQS = [
  2680, 3420, 2940, 4120, 3180, 3860, 2520, 4480, 3310, 3980, 2810, 4290,
] as const;

/** 145 BPM / 150 BPM arcade beat grids */
const BEAT_145 = 60 / 145;
const BEAT_150 = 60 / 150;

function getAudioContextCtor(): AudioContextConstructor | null {
  const scope = (typeof window !== 'undefined' ? window : globalThis) as unknown as {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function computeSurgeChargeTargets(params: SurgeChargeAudioParams): SurgeChargeComputedTargets {
  const dir: 'UP' | 'DOWN' = params.dir === 'DOWN' ? 'DOWN' : 'UP';
  const progress = clamp(finiteOr(params.progress, 0), 0, 1);
  const intensity = clamp(finiteOr(params.intensity, 0), 0, 1);
  const velocity = clamp(finiteOr(params.velocity, 0), -1, 1);
  const deltaPct = finiteOr(params.deltaPct, 0);
  const alignedVelocity = dir === 'UP' ? velocity : -velocity;

  // Live motion factor:
  // - Actively accelerating in dir: smooth rise to full 1.0x exciting energy
  // - Stalled / flat (|velocity| < 0.08, e.g. manual studio zoom preview): energetic ~0.66x
  // - Pulling back against dir: softens smoothly to ~0.36x & pauses arpeggio (never contradicts candle)
  let motionFactor: number;
  if (alignedVelocity >= 0.08) {
    const accelT = clamp((alignedVelocity - 0.08) / 0.42, 0, 1);
    motionFactor = 0.72 + 0.28 * (1 - (1 - accelT) * (1 - accelT));
  } else if (alignedVelocity <= -0.08) {
    const pullT = clamp((-alignedVelocity - 0.08) / 0.42, 0, 1);
    motionFactor = 0.46 - 0.1 * pullT;
  } else {
    motionFactor =
      alignedVelocity >= 0
        ? 0.66 + (alignedVelocity / 0.08) * 0.06
        : 0.66 + (alignedVelocity / 0.08) * 0.2;
  }

  const filterDrive = clamp(
    intensity * 0.88 + Math.max(0, alignedVelocity) * 0.12 - Math.max(0, -alignedVelocity) * 0.18,
    0,
    1
  );

  let coreFreq: number;
  let harmFreq: number;
  let resonantCutoff: number;
  let resonantQ: number;
  let shimmerCutoff: number;
  let shimmerGain: number;
  let lfoRate: number;
  let harmGain: number;
  let subGain: number;
  let pan: number;

  if (dir === 'UP') {
    // UP Surge warm harmonic aura tucked cleanly beneath sparkling Pachinko fever arpeggio
    const baseCore = 293.66 * Math.pow(698.46 / 293.66, intensity);
    const velPitchMult =
      alignedVelocity >= 0 ? Math.pow(783.99 / 698.46, alignedVelocity) : 1 + alignedVelocity * 0.1;
    coreFreq = clamp(baseCore * velPitchMult, 246.94, 783.99);
    harmFreq = coreFreq * 1.5; // Heroic power fifth (440 -> 1176 Hz)
    resonantCutoff = 1100 * Math.pow(3400 / 1100, filterDrive); // Warm glossy swell (no nasal buzz)
    resonantQ = 0.85 + intensity * 0.4;
    shimmerCutoff = 2600 + intensity * 2600; // Ultra-subtle glossy air lift (zero static hiss)
    shimmerGain = (0.008 + intensity * 0.014) * motionFactor;
    lfoRate = 3.8 + (7.6 - 3.8) * intensity; // Silky musical shimmer 3.8 -> 7.6 Hz
    harmGain = 0.36;
    subGain = 0.3;
    pan = 0.08;
  } else {
    // DOWN Plunge warm high-voltage aura in fully audible mid-high band (440 -> 246.94 -> 220 Hz)
    // Tucked smoothly under the escalating electric E-minor diving Pachinko riffs + heartbeat kick!
    const baseCore = 440.0 * Math.pow(246.94 / 440.0, intensity);
    const velPitchMult =
      alignedVelocity >= 0 ? Math.pow(220.0 / 246.94, alignedVelocity) : 1 + -alignedVelocity * 0.1;
    coreFreq = clamp(baseCore * velPitchMult, 220.0, 493.88);
    harmFreq = coreFreq * 1.5; // Clean electric arcade power fifth (660 -> 330 Hz)
    resonantCutoff = 1150 * Math.pow(3600 / 1150, filterDrive); // Opens bright as dive speed builds!
    resonantQ = 0.85 + intensity * 0.42;
    shimmerCutoff = 2200 + intensity * 2400; // Ultra-subtle glossy air rush (zero static hiss)
    shimmerGain = (0.009 + intensity * 0.015) * motionFactor;
    lfoRate = 3.8 + (7.6 - 3.8) * intensity; // Silky musical shimmer 3.8 -> 7.6 Hz
    harmGain = 0.42;
    subGain = 0.28;
    pan = -0.08;
  }

  // Sub-octave stays >= 110 Hz (far above MASTER_HIGHPASS_HZ = 45 Hz) for rich punch on all speakers
  const subFreq = Math.max(100, coreFreq * 0.5);
  // Subtle musical shimmer (4.5%..9.5%) — alive & glowing without harsh AM helicopter wobble
  const lfoDepth = (0.045 + intensity * 0.05) * (0.5 + 0.5 * motionFactor);
  const pulseBase = 1 - lfoDepth;

  // Warm supportive energy bed tucked cleanly under the heroic Pachinko rhythmic arpeggio & heartbeat
  const envScale = clamp((progress - 0.03) / 0.22, 0, 1);
  const baseLevel = (0.11 + intensity * 0.065) * (dir === 'DOWN' ? 1.08 : 1.0);
  const maxLevel = dir === 'DOWN' ? 0.19 : 0.175;
  const masterGain = clamp(baseLevel * envScale * motionFactor, 0.0001, maxLevel);

  return {
    dir,
    progress,
    intensity,
    velocity,
    deltaPct,
    alignedVelocity,
    motionFactor,
    coreFreq,
    harmFreq,
    subFreq,
    resonantCutoff,
    resonantQ,
    shimmerCutoff,
    shimmerGain,
    lfoRate,
    lfoDepth,
    pulseBase,
    harmGain,
    subGain,
    masterGain,
    pan,
  };
}

function safeDisconnect(nodes: ReadonlyArray<AudioNode | null | undefined>): void {
  for (const node of nodes) {
    if (!node) continue;
    try {
      node.disconnect();
    } catch {
      // Ignore already-disconnected nodes
    }
  }
}

function buildFeverDrumPattern(beats: number, beatSec = BEAT_145, includeSnare = true): ArcadeDrumStep[] {
  const steps: ArcadeDrumStep[] = [];
  for (let b = 0; b < beats; b++) {
    const t = b * beatSec;
    steps.push({ offset: t, kind: 'KICK', velocity: b === 0 ? 1.12 : 1.0 });
    steps.push({ offset: t + beatSec * 0.5, kind: 'HIHAT', velocity: 0.95 });
    if (includeSnare && b % 2 === 1) {
      steps.push({ offset: t, kind: 'SNARE', velocity: 1.05 });
    }
    if (b === beats - 1) {
      steps.push({ offset: t + beatSec * 0.75, kind: 'HIHAT', velocity: 0.85 });
    }
  }
  return steps;
}

/**
 * High-energy Japanese Pachinko / Pachislot (パチンコ / パチスロ) Arcade Fever procedural WebAudio synthesizer
 * for Trend Clash Arena (多空大乱斗).
 * - Bright, punchy arcade master bus:
 *   highpass (45Hz) -> mild presence polish (-1.5dB @ 2.8kHz) -> crisp lowpass (13.5kHz)
 *   -> parallel Dry (0.85) + tight glossy arcade plate reverb (0.18 send, 0.55s IR)
 *   -> punchy limiter/compressor (-10dB / 8:1) -> masterGain (0.46) -> destination
 * - Signature Japanese Pachinko synth primitives (zero raw unfiltered buzzers, zero square waves):
 *   1. Iconic `キュイン！(Kyuin!)` / P-Flash pitch-whip + FM bell sparkle
 *   2. Silver steel Pachinko ball clinks & stereo `ジャラジャラ！` cascades
 *   3. Punchy 145–150 BPM electronic arcade Kick / Snare / Hi-Hat drum engine
 *   4. Bright detuned Japanese Eurobeat / Anisong resonant-lowpass Hyper-Synth Brass Lead
 *   5. Pachislot Reel Spin (`ピロピロピロ…ガシャン！`) & EVA/Pachinko Warning Siren (`警報！`)
 * - Strict MAX_ACTIVE_VOICES = 36 polyphony cap, 60ms music-cue crossfade, OBS unlock, zero node leaks.
 */
export class StageAudioEngine {
  private ctx: AudioContext | null = null;
  private inputBus: BiquadFilterNode | null = null;
  private highpassFilter: BiquadFilterNode | null = null;
  private presenceFilter: BiquadFilterNode | null = null;
  private lowpassFilter: BiquadFilterNode | null = null;
  private dryGain: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private wetGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserData: Uint8Array<ArrayBuffer> | null = null;
  private masterGain: GainNode | null = null;
  private cachedNoiseBuffer: AudioBuffer | null = null;
  private cachedReverbBuffer: AudioBuffer | null = null;

  private enabled = true;
  private activeVoices = 0;
  private activeMusicCue: MusicCueSession | null = null;
  private currentMusicCue: MusicCueSession | null = null;
  private surgeChargeVoice: SurgeChargeVoice | null = null;
  private stoppingSurgeChargeVoices = new Set<SurgeChargeVoice>();
  private surgeChargeHighestMilestoneIdx = -1;
  private surgeChargeMilestoneDir: 'UP' | 'DOWN' | null = null;
  private surgeChargeNextPulseAt = -1;
  private surgeChargePulseStep = 0;
  private lastPlayedAt = new Map<AudioSoundKey, number>();
  private lastMicroCueAt = new Map<string, number>();
  private lastGiftTierRank = -1;
  private followStepIndex = 0;
  private lastFollowStepAt = 0;
  private scoreTickStepIndex = 0;
  private newsAlertVariantCursor = 0;

  private feverTheme: FeverAtmosphereTheme = 'NONE';
  private feverStartedAt = 0;
  private feverDurationMs = 0;
  private feverBpm = 145;
  private feverSpotlightPeak = 0;

  private unlockBound = false;
  private disposed = false;
  private gestureHandler: (() => void) | null = null;
  private unlockListeners = new Set<(unlocked: boolean) => void>();
  private lastNotifiedUnlocked = false;
  private readonly bgmPlayer: BgmRhythmPlayer;

  constructor(initialEnabled = true) {
    this.enabled = initialEnabled;
    this.bgmPlayer = new BgmRhythmPlayer({
      getAudioBus: () => this.getContextAndBus(),
    });
    this.bindGestureUnlock();
  }

  public subscribeUnlock(listener: (unlocked: boolean) => void): () => void {
    this.unlockListeners.add(listener);
    return () => {
      this.unlockListeners.delete(listener);
    };
  }

  private detachGestureUnlock(): void {
    if (typeof window !== 'undefined' && this.gestureHandler) {
      window.removeEventListener('pointerdown', this.gestureHandler);
      window.removeEventListener('keydown', this.gestureHandler);
      window.removeEventListener('touchstart', this.gestureHandler);
      this.gestureHandler = null;
    }
    this.unlockBound = false;
  }

  private notifyUnlockChange(): void {
    const unlocked = this.isUnlocked();
    if (unlocked) {
      this.detachGestureUnlock();
    } else if (!this.disposed) {
      this.bindGestureUnlock();
    }
    if (unlocked === this.lastNotifiedUnlocked) return;
    this.lastNotifiedUnlocked = unlocked;
    for (const listener of this.unlockListeners) {
      try {
        listener(unlocked);
      } catch {
        // Ignore listener errors
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.stopSurgeChargeAudio(true);
    this.bgmPlayer.dispose();
    this.detachGestureUnlock();
    this.unlockListeners.clear();
    this.lastNotifiedUnlocked = false;
    this.activeVoices = 0;
    this.lastPlayedAt.clear();
    this.lastMicroCueAt.clear();
    this.lastGiftTierRank = -1;
    this.scoreTickStepIndex = 0;
    this.cachedNoiseBuffer = null;
    this.cachedReverbBuffer = null;
    this.feverTheme = 'NONE';
    this.feverStartedAt = 0;
    this.feverDurationMs = 0;
    this.feverSpotlightPeak = 0;

    safeDisconnect([
      this.activeMusicCue?.gainNode,
      this.highpassFilter,
      this.presenceFilter,
      this.lowpassFilter,
      this.dryGain,
      this.reverbSend,
      this.reverbConvolver,
      this.wetGain,
      this.compressor,
      this.analyser,
      this.masterGain,
    ]);

    this.activeMusicCue = null;
    this.currentMusicCue = null;
    this.inputBus = null;
    this.highpassFilter = null;
    this.presenceFilter = null;
    this.lowpassFilter = null;
    this.dryGain = null;
    this.reverbSend = null;
    this.reverbConvolver = null;
    this.wetGain = null;
    this.compressor = null;
    this.analyser = null;
    this.analyserData = null;
    this.masterGain = null;

    if (this.ctx) {
      const ctxToClose = this.ctx;
      this.ctx = null;
      ctxToClose.onstatechange = null;
      if (ctxToClose.state !== 'closed') {
        void ctxToClose.close().catch(() => {});
      }
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public isMuted(): boolean {
    return !this.enabled;
  }

  public setMuted(muted: boolean): void {
    this.setEnabled(!muted);
  }

  public stopAll(): void {
    this.stopSurgeChargeAudio();
    this.bgmPlayer.stop();
    const prev = this.activeMusicCue;
    if (prev && !prev.fadedOut && this.ctx) {
      prev.fadedOut = true;
      const now = this.ctx.currentTime;
      try {
        if (typeof prev.gainNode.gain.cancelScheduledValues === 'function') {
          prev.gainNode.gain.cancelScheduledValues(now);
        }
        prev.gainNode.gain.setValueAtTime(Math.max(0.0001, prev.gainNode.gain.value || 1), now);
        prev.gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.06);
      } catch {
        // Ignore if context is closing
      }
    }
  }

  public isUnlocked(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  public getActiveVoiceCount(): number {
    return this.activeVoices;
  }

  public getContextAndBus(): BgmAudioBusHandle | null {
    if (!this.enabled || this.disposed) return null;
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.compressor) return null;
    return { ctx, destination: this.compressor };
  }

  public startBgmCatalogPolling(intervalMs?: number): void {
    if (this.disposed) return;
    this.bgmPlayer.startCatalogPolling(intervalMs);
  }

  public stopBgmCatalogPolling(): void {
    this.bgmPlayer.stopCatalogPolling();
  }

  public refreshBgmCatalog(): Promise<BgmCatalogResponse | null> {
    return this.bgmPlayer.refreshCatalog();
  }

  public async triggerBgm(
    direction: BgmTriggerDirection,
    reasonLabel = '',
    trackId?: string
  ): Promise<boolean> {
    if (!this.enabled || this.disposed) return false;
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await this.unlockAsync();
    }
    if (!this.enabled || this.disposed || this.ctx?.state !== 'running') {
      return false;
    }
    return this.bgmPlayer.trigger(direction, reasonLabel, trackId);
  }

  public stopBgm(fadeOutSec?: number): void {
    this.bgmPlayer.stop(fadeOutSec);
  }

  public getBgmRhythmState(nowMs = performance.now()): BgmRhythmState {
    if (this.disposed) return IDLE_BGM_RHYTHM;
    return this.bgmPlayer.sampleRhythmState(nowMs);
  }

  public getBgmPlaybackStatus(nowMs = performance.now()): BgmPlaybackLockState {
    return this.bgmPlayer.getPlaybackStatus(nowMs);
  }

  public getBgmPlayer(): BgmRhythmPlayer {
    return this.bgmPlayer;
  }

  public triggerFeverAtmosphere(
    theme: FeverAtmosphereTheme,
    durationMs: number,
    bpm = 145,
    spotlightPeak = 0.7
  ): void {
    if (this.disposed) return;
    if (theme === 'NONE' || durationMs <= 0) {
      this.feverTheme = 'NONE';
      this.feverStartedAt = 0;
      this.feverDurationMs = 0;
      this.feverSpotlightPeak = 0;
      return;
    }

    const now = performance.now();
    const clampedSpotlight = clamp(spotlightPeak, 0, 1);

    // Prevent subtle cues (e.g. crossover 0.45) from overriding an active high-intensity jackpot/climax
    if (this.feverTheme !== 'NONE' && this.feverDurationMs > 0) {
      const elapsed = now - this.feverStartedAt;
      const remaining = this.feverDurationMs - elapsed;
      if (remaining > 500 && clampedSpotlight < this.feverSpotlightPeak * 0.75) {
        return;
      }
    }

    this.feverTheme = theme;
    this.feverStartedAt = now;
    this.feverDurationMs = durationMs;
    this.feverBpm = Math.max(60, bpm);
    this.feverSpotlightPeak = clampedSpotlight;
  }

  public getFeverPulseState(nowMs = performance.now()): FeverPulseState {
    if (this.disposed) {
      return { ...IDLE_FEVER_PULSE };
    }

    let liveRms = 0;
    if (
      this.enabled &&
      this.ctx?.state === 'running' &&
      this.analyser &&
      this.analyserData &&
      typeof this.analyser.getByteTimeDomainData === 'function'
    ) {
      this.analyser.getByteTimeDomainData(this.analyserData);
      let sumSq = 0;
      const len = this.analyserData.length;
      for (let i = 0; i < len; i++) {
        const centered = (this.analyserData[i] - 128) / 128;
        sumSq += centered * centered;
      }
      liveRms = clamp(Math.sqrt(sumSq / Math.max(1, len)) * 3.2, 0, 1);
    }

    let baseState: FeverPulseState;
    if (this.feverTheme === 'NONE' || this.feverDurationMs <= 0) {
      baseState = {
        active: false,
        theme: 'NONE',
        intensity: 0,
        beat: 0,
        energy: liveRms * 0.4,
        spotlight: 0,
        bpm: 145,
      };
    } else {
      const elapsed = nowMs - this.feverStartedAt;
      if (elapsed < 0 || elapsed >= this.feverDurationMs) {
        this.feverTheme = 'NONE';
        this.feverDurationMs = 0;
        this.feverSpotlightPeak = 0;
        baseState = {
          active: false,
          theme: 'NONE',
          intensity: 0,
          beat: 0,
          energy: liveRms * 0.4,
          spotlight: 0,
          bpm: 145,
        };
      } else {
        const progress = elapsed / this.feverDurationMs;
        const attack = Math.min(1, elapsed / 80);
        const release = progress > 0.68 ? Math.max(0, (1 - progress) / 0.32) : 1;
        const intensity = clamp(attack * release, 0, 1);

        const beatPeriodMs = 60_000 / Math.max(60, this.feverBpm);
        const beatPhase = (elapsed % beatPeriodMs) / beatPeriodMs;
        const kickPulse = Math.exp(-beatPhase * 4.8);
        const beat = clamp(kickPulse * intensity + liveRms * 0.25 * intensity, 0, 1);
        const energy = clamp(beat * 0.72 + liveRms * 0.45 + intensity * 0.22, 0, 1);
        const spotlight = clamp(this.feverSpotlightPeak * intensity, 0, 1);

        baseState = {
          active: true,
          theme: this.feverTheme,
          intensity,
          beat,
          energy,
          spotlight,
          bpm: this.feverBpm,
        };
      }
    }

    // When a real MP3 BGM is actively playing, blend/drive FeverPulseState directly from live FFT kicks!
    if (this.bgmPlayer.isPlaying()) {
      const bgm = this.bgmPlayer.sampleRhythmState(nowMs);
      if (bgm.playing && bgm.intensity > 0.01) {
        const bgmTheme: FeverAtmosphereTheme =
          bgm.direction === 'UP' ? 'BULL_FEVER' : 'BEAR_ALARM';
        const bgmBeat = clamp(bgm.kickBeat * 0.95 + bgm.bass * 0.08, 0, 1);
        const bgmEnergy = clamp(bgm.energy * 0.92 + bgm.kickBeat * 0.24, 0, 1);
        const bgmSpotlight = clamp((0.18 + bgm.kickBeat * 0.34) * bgm.intensity, 0, 0.65);

        if (!baseState.active) {
          return {
            active: true,
            theme: bgmTheme,
            intensity: bgm.intensity,
            beat: bgmBeat,
            energy: Math.max(baseState.energy, bgmEnergy),
            spotlight: bgmSpotlight,
            bpm: 138,
          };
        }

        return {
          active: true,
          theme: baseState.spotlight >= 0.75 ? baseState.theme : bgmTheme,
          intensity: Math.max(baseState.intensity, bgm.intensity),
          beat: Math.max(baseState.beat * 0.45, bgmBeat),
          energy: Math.max(baseState.energy, bgmEnergy),
          spotlight: Math.max(baseState.spotlight, bgmSpotlight),
          bpm: baseState.bpm,
        };
      }
    }

    return baseState;
  }

  public setEnabled(next: boolean): void {
    this.enabled = next;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        next ? MASTER_GAIN_LEVEL : 0,
        this.ctx.currentTime,
        0.02
      );
    }
    if (next) {
      this.tryEnsureRunning();
    } else {
      this.stopSurgeChargeAudio();
      this.bgmPlayer.stop();
    }
  }

  public unlock(onResolved?: (unlocked: boolean) => void): boolean {
    const ctx = this.ensureContext();
    if (!ctx) {
      onResolved?.(false);
      return false;
    }
    if (ctx.state === 'running') {
      this.notifyUnlockChange();
      onResolved?.(true);
      return true;
    }
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          if (this.disposed || this.ctx !== ctx) return;
          this.notifyUnlockChange();
          onResolved?.(this.isUnlocked());
        })
        .catch(() => {
          onResolved?.(false);
        });
    } else {
      onResolved?.(false);
    }
    return false;
  }

  public async unlockAsync(): Promise<boolean> {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }
    if (this.disposed || this.ctx !== ctx) return false;
    this.notifyUnlockChange();
    return this.isUnlocked();
  }

  private bindGestureUnlock(): void {
    if (typeof window === 'undefined' || this.unlockBound || this.disposed) return;
    this.unlockBound = true;
    const onGesture = () => {
      if (!this.enabled || this.disposed) return;
      const ctx = this.ensureContext();
      if (!ctx) return;
      if (ctx.state === 'running') {
        this.notifyUnlockChange();
        return;
      }
      if (ctx.state === 'suspended') {
        void ctx
          .resume()
          .then(() => {
            if (this.disposed || this.ctx !== ctx) return;
            this.notifyUnlockChange();
          })
          .catch(() => {});
      }
    };
    this.gestureHandler = onGesture;
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
    window.addEventListener('touchstart', onGesture, { passive: true });
  }

  /**
   * Builds a tight, glossy ~0.55s stereo arcade plate impulse response with crisp early reflections
   * so metallic steel balls, `キュイン！` flashes, and hi-hats sparkle without muddiness.
   */
  private getReverbImpulseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.cachedReverbBuffer && this.cachedReverbBuffer.sampleRate === ctx.sampleRate) {
      return this.cachedReverbBuffer;
    }
    const sampleRate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(sampleRate * MASTER_REVERB_DURATION_SEC));
    const buffer = ctx.createBuffer(2, length, sampleRate);

    let seed = 0x51a7f3c9;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };

    const attackSamples = Math.max(1, Math.floor(sampleRate * 0.002));
    const earlyTaps: ReadonlyArray<ReadonlyArray<[number, number]>> = [
      [
        [7, 0.28],
        [15, 0.19],
        [27, 0.12],
        [39, 0.07],
      ],
      [
        [9, 0.26],
        [19, 0.17],
        [31, 0.11],
        [45, 0.06],
      ],
    ];

    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let lpState = 0;
      const decayTau = ch === 0 ? 0.145 : 0.158;

      for (let i = 0; i < length; i++) {
        const t = i / sampleRate;
        const white = nextRand();
        // Bright glossy plate damping (preserves metallic shimmer while staying tight)
        const dampCoeff = clamp(0.22 + (t / MASTER_REVERB_DURATION_SEC) * 0.44, 0.22, 0.66);
        lpState = dampCoeff * lpState + (1 - dampCoeff) * white;
        const fadeIn = i < attackSamples ? i / attackSamples : 1;
        const env = Math.exp(-t / decayTau) * fadeIn;
        data[i] = lpState * env * 0.46;
      }

      for (const [ms, amp] of earlyTaps[ch]) {
        const idx = Math.floor((ms / 1000) * sampleRate);
        if (idx > 0 && idx < length) {
          data[idx] += amp * (ch === 0 ? 1 : -1) * 0.52;
          if (idx + 1 < length) {
            data[idx + 1] += amp * 0.24;
          }
        }
      }
    }

    this.cachedReverbBuffer = buffer;
    return buffer;
  }

  private ensureContext(): AudioContext | null {
    if (this.disposed) return null;
    if (this.ctx) return this.ctx;
    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;
    try {
      const ctx = new Ctor();

      // Bright Punchy Arcade Master Chain:
      // highpass (45Hz) -> presence polish (-1.5dB @ 2800Hz) -> crisp lowpass (13500Hz)
      // -> parallel dryGain (0.85) + [reverbSend (0.18) -> convolver (0.55s) -> wetGain]
      // -> punchy compressor (-10dB / 8:1) -> masterGain (0.46) -> destination
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = MASTER_HIGHPASS_HZ;
      highpass.Q.value = 0.7;

      const presence = ctx.createBiquadFilter();
      presence.type = 'peaking';
      presence.frequency.value = MASTER_PRESENCE_CUT_HZ;
      presence.Q.value = MASTER_PRESENCE_Q;
      presence.gain.value = MASTER_PRESENCE_CUT_DB;

      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = MASTER_LOWPASS_HZ;
      lowpass.Q.value = 0.7;

      const dry = ctx.createGain();

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = MASTER_COMPRESSOR_THRESHOLD_DB;
      comp.knee.value = 12;
      comp.ratio.value = MASTER_COMPRESSOR_RATIO;
      comp.attack.value = 0.003;
      comp.release.value = 0.12;

      const gain = ctx.createGain();
      gain.gain.value = this.enabled ? MASTER_GAIN_LEVEL : 0;

      highpass.connect(presence);
      presence.connect(lowpass);

      let reverbSendNode: GainNode | null = null;
      let convolverNode: ConvolverNode | null = null;
      let wetGainNode: GainNode | null = null;

      if (typeof ctx.createConvolver === 'function') {
        dry.gain.value = MASTER_DRY_GAIN;
        reverbSendNode = ctx.createGain();
        reverbSendNode.gain.value = MASTER_REVERB_SEND_GAIN;

        convolverNode = ctx.createConvolver();
        convolverNode.buffer = this.getReverbImpulseBuffer(ctx);

        wetGainNode = ctx.createGain();
        wetGainNode.gain.value = 1.0;

        lowpass.connect(dry);
        dry.connect(comp);

        lowpass.connect(reverbSendNode);
        reverbSendNode.connect(convolverNode);
        convolverNode.connect(wetGainNode);
        wetGainNode.connect(comp);
      } else {
        dry.gain.value = 1.0;
        lowpass.connect(dry);
        dry.connect(comp);
      }

      let analyserNode: AnalyserNode | null = null;
      if (typeof ctx.createAnalyser === 'function') {
        analyserNode = ctx.createAnalyser();
        analyserNode.fftSize = 64;
        analyserNode.smoothingTimeConstant = 0.72;
        this.analyserData = new Uint8Array(analyserNode.fftSize);
        comp.connect(analyserNode);
        analyserNode.connect(gain);
      } else {
        comp.connect(gain);
      }
      gain.connect(ctx.destination);

      this.ctx = ctx;
      this.inputBus = highpass;
      this.highpassFilter = highpass;
      this.presenceFilter = presence;
      this.lowpassFilter = lowpass;
      this.dryGain = dry;
      this.reverbSend = reverbSendNode;
      this.reverbConvolver = convolverNode;
      this.wetGain = wetGainNode;
      this.compressor = comp;
      this.analyser = analyserNode;
      this.masterGain = gain;

      ctx.onstatechange = () => {
        if (this.ctx !== ctx || this.disposed) return;
        if (ctx.state !== 'running') {
          this.stopSurgeChargeAudio(ctx.state === 'closed');
        }
        this.notifyUnlockChange();
      };
      this.notifyUnlockChange();
      return ctx;
    } catch {
      return null;
    }
  }

  private tryEnsureRunning(): AudioContext | null {
    if (!this.enabled || this.disposed) return null;
    const ctx = this.ensureContext();
    if (!ctx) return null;
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          if (this.disposed || this.ctx !== ctx) return;
          this.notifyUnlockChange();
        })
        .catch(() => {});
      return null;
    }
    return ctx.state === 'running' ? ctx : null;
  }

  private canPlaySound(key: AudioSoundKey, overrideCooldown = false): boolean {
    if (!this.enabled || this.disposed) return false;
    // Check AudioContext is actively running BEFORE stamping cooldown so resuming drops never consume cooldown
    const ctx = this.tryEnsureRunning();
    if (!ctx || ctx.state !== 'running') return false;
    const now = performance.now();
    const cooldown = SOUND_COOLDOWNS_MS[key];
    const lastAt = this.lastPlayedAt.get(key);
    if (!overrideCooldown && lastAt !== undefined && now - lastAt < cooldown) {
      return false;
    }
    this.lastPlayedAt.set(key, now);
    return true;
  }

  private canPlayMicroCue(key: string, cooldownMs: number): boolean {
    if (!this.enabled || this.disposed) return false;
    // Check AudioContext is actively running BEFORE stamping micro-cooldown
    const ctx = this.tryEnsureRunning();
    if (!ctx || ctx.state !== 'running') return false;
    const now = performance.now();
    const lastAt = this.lastMicroCueAt.get(key);
    if (lastAt !== undefined && now - lastAt < cooldownMs) {
      return false;
    }
    this.lastMicroCueAt.set(key, now);
    return true;
  }

  private canAcquireVoice(priority: VoicePriority): boolean {
    const cap =
      priority === 'HIGH'
        ? MAX_ACTIVE_VOICES
        : priority === 'NORMAL'
          ? NORMAL_VOICE_SOFT_CAP
          : AMBIENT_VOICE_SOFT_CAP;
    return this.activeVoices < cap;
  }

  /**
   * Bright crisp arcade noise buffer (cached once per AudioContext, zero GC churn)
   * with rich high-frequency content for 8.5kHz+ hi-hats, snare cracks, and laser sweeps.
   */
  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.cachedNoiseBuffer && this.cachedNoiseBuffer.sampleRate === ctx.sampleRate) {
      return this.cachedNoiseBuffer;
    }
    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * 0.8));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let smoothed = 0;
    for (let i = 0; i < sampleCount; i++) {
      const white = Math.random() * 2 - 1;
      smoothed = 0.28 * smoothed + 0.72 * white;
      data[i] = clamp(smoothed * 1.25, -1, 1);
    }
    this.cachedNoiseBuffer = buffer;
    return buffer;
  }

  private getTargetBus(): AudioNode | null {
    return this.currentMusicCue?.gainNode ?? this.inputBus;
  }

  private attachVoiceToMusicCue(): MusicCueSession | null {
    const cue = this.currentMusicCue;
    if (cue) {
      cue.remainingVoices += 1;
    }
    return cue;
  }

  private releaseVoiceFromMusicCue(cue: MusicCueSession | null): void {
    if (!cue) return;
    cue.remainingVoices = Math.max(0, cue.remainingVoices - 1);
    if (cue.remainingVoices === 0) {
      safeDisconnect([cue.gainNode]);
      if (this.activeMusicCue === cue) {
        this.activeMusicCue = null;
      }
    }
  }

  /**
   * Dedicated music-channel slot: smoothly fades out any previous multi-second music cue over 60ms
   * before starting a new short music segment so two melodies/keys never clash.
   */
  private withMusicCue(priority: VoicePriority, fn: () => void): void {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return;
    if (!this.canAcquireVoice(priority)) return;

    const prev = this.activeMusicCue;
    if (prev && !prev.fadedOut) {
      prev.fadedOut = true;
      const now = ctx.currentTime;
      try {
        if (typeof prev.gainNode.gain.cancelScheduledValues === 'function') {
          prev.gainNode.gain.cancelScheduledValues(now);
        }
        prev.gainNode.gain.setValueAtTime(Math.max(0.0001, prev.gainNode.gain.value || 1), now);
        prev.gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.06);
      } catch {
        // Ignore if context is closing
      }
    }

    const cueGain = ctx.createGain();
    cueGain.gain.setValueAtTime(1, ctx.currentTime);
    cueGain.connect(this.inputBus);

    const session: MusicCueSession = {
      gainNode: cueGain,
      remainingVoices: 0,
      fadedOut: false,
    };
    this.activeMusicCue = session;
    this.currentMusicCue = session;
    try {
      fn();
    } finally {
      this.currentMusicCue = null;
      if (session.remainingVoices === 0) {
        safeDisconnect([session.gainNode]);
        if (this.activeMusicCue === session) {
          this.activeMusicCue = null;
        }
      }
    }
  }

  private getBellPickupDelaySec(delaySec: number): number {
    const lastBellAt = this.lastPlayedAt.get('roundBell');
    if (lastBellAt !== undefined && performance.now() - lastBellAt < 400) {
      return delaySec;
    }
    return 0;
  }

  private connectToBusWithPan(
    ctx: AudioContext,
    sourceNode: AudioNode,
    pan: number
  ): StereoPannerNode | null {
    const targetBus = this.getTargetBus();
    if (!targetBus) return null;
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      sourceNode.connect(panner);
      panner.connect(targetBus);
      return panner;
    }
    sourceNode.connect(targetBus);
    return null;
  }

  // =========================================================================
  // SIGNATURE JAPANESE PACHINKO / PACHISLOT SYNTH PRIMITIVES
  // =========================================================================

  /**
   * Iconic `キュイン！(Kyuin!)` / P-Flash
   * Ultra-crisp metallic pitch-whip (980Hz -> 3136Hz -> 2637Hz over 140ms)
   * + bright FM bell sparkle (ratio 3.5, 180ms shimmering tail) — 1 logical voice.
   */
  private playKyuinFlash(
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0,
    peakGain = 0.24,
    pitchMult = 1.0
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    const f0 = 980 * pitchMult;
    const fPeak = 3136 * pitchMult;
    const fSettle = 2637.02 * pitchMult;
    const totalDur = 0.34;

    const carrierOsc = ctx.createOscillator();
    carrierOsc.type = 'sine';
    carrierOsc.frequency.setValueAtTime(f0, now);
    carrierOsc.frequency.exponentialRampToValueAtTime(fPeak, now + 0.052);
    carrierOsc.frequency.exponentialRampToValueAtTime(fSettle, now + 0.14);

    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(f0 * 3.5, now);
    modOsc.frequency.exponentialRampToValueAtTime(fPeak * 3.5, now + 0.052);
    modOsc.frequency.exponentialRampToValueAtTime(fSettle * 3.5, now + 0.14);

    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(fPeak * 1.65, now);
    modGain.gain.exponentialRampToValueAtTime(fSettle * 0.45, now + 0.14);
    modGain.gain.exponentialRampToValueAtTime(0.01, now + 0.31);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.003);
    env.gain.linearRampToValueAtTime(peakGain * 0.92, now + 0.12);
    env.gain.exponentialRampToValueAtTime(0.0001, now + totalDur);

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
    carrierOsc.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([carrierOsc, modOsc, modGain, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    carrierOsc.onended = release;

    try {
      modOsc.start(now);
      carrierOsc.start(now);
      modOsc.stop(now + totalDur + 0.02);
      carrierOsc.stop(now + totalDur + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Expressive 2-Operator FM Metallic Pitch-Sweep / Elastic Spring Whip (1 logical voice).
   * Pure sine carrier + FM modulator sweeping smoothly through 2 or 3 frequency waypoints —
   * zero square waves, zero unfiltered sawtooth, full node cleanup on `onended`.
   */
  private playMetallicPitchWhip(
    freqStart: number,
    freqMid: number,
    sweepSec: number,
    totalDur: number,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0,
    modRatio = 2.76,
    modDepthRatio = 1.6,
    freqEnd?: number
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    const f0 = Math.max(60, freqStart);
    const fMid = Math.max(60, freqMid);
    const fEnd = freqEnd !== undefined ? Math.max(60, freqEnd) : fMid;
    const sweepDur = clamp(sweepSec, 0.03, Math.max(0.04, totalDur - 0.02));
    const dur = Math.max(sweepDur + 0.02, totalDur);

    const carrierOsc = ctx.createOscillator();
    carrierOsc.type = 'sine';
    carrierOsc.frequency.setValueAtTime(f0, now);
    carrierOsc.frequency.exponentialRampToValueAtTime(fMid, now + sweepDur);
    if (freqEnd !== undefined) {
      carrierOsc.frequency.exponentialRampToValueAtTime(fEnd, now + dur * 0.85);
    }

    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(f0 * modRatio, now);
    modOsc.frequency.exponentialRampToValueAtTime(fMid * modRatio, now + sweepDur);
    if (freqEnd !== undefined) {
      modOsc.frequency.exponentialRampToValueAtTime(fEnd * modRatio, now + dur * 0.85);
    }

    const modGain = ctx.createGain();
    const peakModHz = Math.max(20, Math.max(f0, fMid) * modDepthRatio);
    modGain.gain.setValueAtTime(peakModHz, now);
    modGain.gain.exponentialRampToValueAtTime(Math.max(10, peakModHz * 0.28), now + sweepDur);
    modGain.gain.exponentialRampToValueAtTime(0.01, now + dur * 0.92);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.003);
    env.gain.linearRampToValueAtTime(peakGain * 0.85, now + sweepDur);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
    carrierOsc.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([carrierOsc, modOsc, modGain, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    carrierOsc.onended = release;

    try {
      modOsc.start(now);
      carrierOsc.start(now);
      modOsc.stop(now + dur + 0.02);
      carrierOsc.stop(now + dur + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Single Metallic Steel Pachinko Ball Clink (`チリン！/ カチン！`)
   * Crisp 2100–4800Hz carrier + inharmonic 2.76x steel partial with snappy 18ms–55ms decay (1 logical voice).
   */
  private playPachinkoBallClink(
    freqBase = 3200,
    peakGain = 0.13,
    delay = 0,
    priority: VoicePriority = 'AMBIENT',
    pan = 0,
    decaySec = 0.055
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    const carrierFreq = clamp(freqBase, 600, 6200);
    const dur = clamp(decaySec, 0.025, 0.14);

    const carrierOsc = ctx.createOscillator();
    carrierOsc.type = 'sine';
    carrierOsc.frequency.setValueAtTime(carrierFreq, now);

    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(carrierFreq * 2.76, now);

    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(carrierFreq * 1.9, now);
    modGain.gain.exponentialRampToValueAtTime(0.01, now + Math.max(0.016, dur * 0.55));

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.0015);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
    carrierOsc.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([carrierOsc, modOsc, modGain, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    carrierOsc.onended = release;

    try {
      modOsc.start(now);
      carrierOsc.start(now);
      modOsc.stop(now + dur + 0.015);
      carrierOsc.stop(now + dur + 0.015);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Steel Pachinko Ball / Coin Shower (`ジャラジャラジャラ！`)
   * Renders rapid metallic steel-ball clinks in 1 voice (mono/panned) or 2 voices (wide stereo L/R ping-pong).
   */
  private playBallCascade(
    count: number,
    durationSec: number,
    peakGain = 0.14,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0,
    stereoDualVoice = false
  ): boolean {
    const clampedCount = Math.max(2, Math.min(16, Math.floor(count)));
    if (stereoDualVoice && clampedCount >= 4) {
      const leftHits: Array<{ offset: number; freq: number; vel: number }> = [];
      const rightHits: Array<{ offset: number; freq: number; vel: number }> = [];
      const stepSec = Math.max(0.028, durationSec / clampedCount);
      for (let i = 0; i < clampedCount; i++) {
        const jitter = ((i * 7) % 5) * 0.004;
        const offset = i * stepSec + jitter;
        const freq = BALL_CLINK_FREQS[i % BALL_CLINK_FREQS.length];
        const vel = 0.85 + ((i * 3) % 4) * 0.08;
        if (i % 2 === 0) {
          leftHits.push({ offset, freq, vel });
        } else {
          rightHits.push({ offset, freq, vel });
        }
      }
      const l = this.playBallStreamVoice(leftHits, peakGain, delay, priority, clamp(pan - 0.34, -0.9, 0.9));
      const r = this.playBallStreamVoice(rightHits, peakGain, delay, priority, clamp(pan + 0.34, -0.9, 0.9));
      return l || r;
    }

    const hits: Array<{ offset: number; freq: number; vel: number }> = [];
    const stepSec = Math.max(0.026, durationSec / clampedCount);
    for (let i = 0; i < clampedCount; i++) {
      const jitter = ((i * 7) % 5) * 0.003;
      hits.push({
        offset: i * stepSec + jitter,
        freq: BALL_CLINK_FREQS[i % BALL_CLINK_FREQS.length],
        vel: 0.86 + ((i * 3) % 4) * 0.07,
      });
    }
    return this.playBallStreamVoice(hits, peakGain, delay, priority, pan);
  }

  private playBallStreamVoice(
    hits: ReadonlyArray<{ offset: number; freq: number; vel: number }>,
    peakGain: number,
    delay: number,
    priority: VoicePriority,
    pan: number
  ): boolean {
    if (hits.length === 0) return false;
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const baseTime = ctx.currentTime + delay;
    const firstFreq = hits[0].freq;

    const carrierOsc = ctx.createOscillator();
    carrierOsc.type = 'sine';
    carrierOsc.frequency.setValueAtTime(firstFreq, baseTime);

    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(firstFreq * 2.76, baseTime);

    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(0.01, baseTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, baseTime);

    let endOffset = 0.06;
    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i];
      const next = hits[i + 1];
      const t = baseTime + Math.max(0, hit.offset);
      const maxDur = next ? Math.max(0.022, next.offset - hit.offset - 0.004) : 0.058;
      const dur = Math.min(0.052, maxDur);
      const hitPeak = Math.max(0.0005, peakGain * hit.vel);

      carrierOsc.frequency.setValueAtTime(hit.freq, t);
      modOsc.frequency.setValueAtTime(hit.freq * 2.76, t);

      modGain.gain.setValueAtTime(hit.freq * 1.9, t);
      modGain.gain.exponentialRampToValueAtTime(0.01, t + Math.max(0.014, dur * 0.55));

      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(hitPeak, t + 0.0015);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      endOffset = Math.max(endOffset, hit.offset + dur);
    }

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
    carrierOsc.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([carrierOsc, modOsc, modGain, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    carrierOsc.onended = release;

    try {
      modOsc.start(baseTime);
      carrierOsc.start(baseTime);
      modOsc.stop(baseTime + endOffset + 0.02);
      carrierOsc.stop(baseTime + endOffset + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Single Punchy Electronic Arcade Drum Hit (KICK / SNARE / HIHAT) — 1 logical voice.
   */
  private playArcadeDrumHit(
    kind: ArcadeDrumKind,
    peakGain = 0.3,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    if (kind === 'KICK') {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(155, now);
      osc.frequency.exponentialRampToValueAtTime(44, now + 0.075);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(peakGain, now + 0.003);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.115);

      osc.connect(env);
      const panner = this.connectToBusWithPan(ctx, env, pan);

      this.activeVoices += 1;
      const musicCue = this.attachVoiceToMusicCue();
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        this.activeVoices = Math.max(0, this.activeVoices - 1);
        safeDisconnect([osc, env, panner]);
        this.releaseVoiceFromMusicCue(musicCue);
      };
      osc.onended = release;

      try {
        osc.start(now);
        osc.stop(now + 0.13);
        return true;
      } catch {
        release();
        return false;
      }
    }

    if (kind === 'HIHAT') {
      const buffer = this.getNoiseBuffer(ctx);
      const src = ctx.createBufferSource();
      src.buffer = buffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.setValueAtTime(8600, now);
      filter.Q.value = 0.8;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(peakGain, now + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);

      src.connect(filter);
      filter.connect(env);
      const panner = this.connectToBusWithPan(ctx, env, pan);

      this.activeVoices += 1;
      const musicCue = this.attachVoiceToMusicCue();
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        this.activeVoices = Math.max(0, this.activeVoices - 1);
        safeDisconnect([src, filter, env, panner]);
        this.releaseVoiceFromMusicCue(musicCue);
      };
      src.onended = release;

      try {
        src.start(now, 0, Math.min(0.055, buffer.duration));
        src.stop(now + 0.05);
        return true;
      } catch {
        release();
        return false;
      }
    }

    // SNARE: snappy 200Hz sine body + high-passed bright noise crack (85ms, 1 logical voice)
    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = 'sine';
    bodyOsc.frequency.setValueAtTime(205, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(115, now + 0.055);

    const bodyEnv = ctx.createGain();
    bodyEnv.gain.setValueAtTime(0.0001, now);
    bodyEnv.gain.linearRampToValueAtTime(peakGain * 0.72, now + 0.002);
    bodyEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

    const buffer = this.getNoiseBuffer(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(2100, now);
    filter.Q.value = 0.7;

    const noiseEnv = ctx.createGain();
    noiseEnv.gain.setValueAtTime(0.0001, now);
    noiseEnv.gain.linearRampToValueAtTime(peakGain * 0.9, now + 0.002);
    noiseEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.088);

    const bus = ctx.createGain();
    bus.gain.setValueAtTime(1, now);

    bodyOsc.connect(bodyEnv);
    bodyEnv.connect(bus);
    src.connect(filter);
    filter.connect(noiseEnv);
    noiseEnv.connect(bus);
    const panner = this.connectToBusWithPan(ctx, bus, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([bodyOsc, bodyEnv, src, filter, noiseEnv, bus, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    src.onended = release;

    try {
      bodyOsc.start(now);
      src.start(now, 0, Math.min(0.11, buffer.duration));
      bodyOsc.stop(now + 0.09);
      src.stop(now + 0.105);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Multi-Bar 145–150 BPM Electronic Arcade Drum Groove (at most 2 logical voices:
   * 1 tonal Kick/Snare-body oscillator voice + 1 crisp Hi-Hat/Snare noise voice).
   */
  private playArcadeDrumGroove(
    steps: ReadonlyArray<ArcadeDrumStep>,
    peakGain = 0.3,
    delay = 0,
    priority: VoicePriority = 'HIGH'
  ): boolean {
    if (steps.length === 0) return false;
    const tonalSteps = steps.filter((s) => s.kind === 'KICK' || s.kind === 'SNARE');
    const noiseSteps = steps.filter((s) => s.kind === 'SNARE' || s.kind === 'HIHAT');

    let played = false;

    if (tonalSteps.length > 0) {
      const ctx = this.tryEnsureRunning();
      if (ctx && this.inputBus && this.canAcquireVoice(priority)) {
        const baseTime = ctx.currentTime + delay;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(150, baseTime);

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, baseTime);

        let endOffset = 0.12;
        for (const step of tonalSteps) {
          const t = baseTime + Math.max(0, step.offset);
          const vel = clamp(step.velocity ?? 1, 0.2, 1.4);
          if (step.kind === 'KICK') {
            osc.frequency.setValueAtTime(155, t);
            osc.frequency.exponentialRampToValueAtTime(44, t + 0.075);
            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(peakGain * vel, t + 0.003);
            env.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
            endOffset = Math.max(endOffset, step.offset + 0.12);
          } else {
            osc.frequency.setValueAtTime(205, t);
            osc.frequency.exponentialRampToValueAtTime(115, t + 0.055);
            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(peakGain * 0.65 * vel, t + 0.002);
            env.gain.exponentialRampToValueAtTime(0.0001, t + 0.075);
            endOffset = Math.max(endOffset, step.offset + 0.085);
          }
        }

        const targetBus = this.getTargetBus();
        if (targetBus) {
          osc.connect(env);
          env.connect(targetBus);

          this.activeVoices += 1;
          const musicCue = this.attachVoiceToMusicCue();
          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            this.activeVoices = Math.max(0, this.activeVoices - 1);
            safeDisconnect([osc, env]);
            this.releaseVoiceFromMusicCue(musicCue);
          };
          osc.onended = release;

          try {
            osc.start(baseTime);
            osc.stop(baseTime + endOffset + 0.025);
            played = true;
          } catch {
            release();
          }
        }
      }
    }

    if (noiseSteps.length > 0) {
      const ctx = this.tryEnsureRunning();
      if (ctx && this.inputBus && this.canAcquireVoice(priority)) {
        const baseTime = ctx.currentTime + delay;
        const buffer = this.getNoiseBuffer(ctx);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;

        const filter = ctx.createBiquadFilter();
        filter.type = 'highpass';
        filter.frequency.setValueAtTime(8500, baseTime);
        filter.Q.value = 0.8;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, baseTime);

        let endOffset = 0.06;
        for (const step of noiseSteps) {
          const t = baseTime + Math.max(0, step.offset);
          const vel = clamp(step.velocity ?? 1, 0.2, 1.4);
          if (step.kind === 'HIHAT') {
            filter.frequency.setValueAtTime(8800, t);
            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(peakGain * 0.44 * vel, t + 0.002);
            env.gain.exponentialRampToValueAtTime(0.0001, t + 0.036);
            endOffset = Math.max(endOffset, step.offset + 0.045);
          } else {
            filter.frequency.setValueAtTime(2200, t);
            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(peakGain * 0.72 * vel, t + 0.002);
            env.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
            endOffset = Math.max(endOffset, step.offset + 0.095);
          }
        }

        const targetBus = this.getTargetBus();
        if (targetBus) {
          src.connect(filter);
          filter.connect(env);
          env.connect(targetBus);

          this.activeVoices += 1;
          const musicCue = this.attachVoiceToMusicCue();
          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            this.activeVoices = Math.max(0, this.activeVoices - 1);
            safeDisconnect([src, filter, env]);
            this.releaseVoiceFromMusicCue(musicCue);
          };
          src.onended = release;

          try {
            src.start(baseTime);
            src.stop(baseTime + endOffset + 0.025);
            played = true;
          } catch {
            release();
          }
        }
      }
    }

    return played;
  }

  /**
   * Bright Japanese Arcade / Anisong Hyper-Synth Brass Lead (1 logical voice!)
   * Dual detuned sawtooth oscillators routed through a crisp resonant lowpass filter
   * (1400Hz -> cutoffHz -> 2400Hz, Q = 2.2) — electric, brassy, zero raw unfiltered buzz!
   */
  private playPachinkoSynthLead(
    steps: ReadonlyArray<MusicalNoteStep>,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0,
    cutoffHz = 5200
  ): boolean {
    if (steps.length === 0) return false;
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const baseTime = ctx.currentTime + delay;
    const firstFreq = Math.max(40, steps[0].freq);

    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(firstFreq * 0.996, baseTime);

    const oscB = ctx.createOscillator();
    oscB.type = 'sawtooth';
    oscB.frequency.setValueAtTime(firstFreq * 1.004, baseTime);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 2.2;
    filter.frequency.setValueAtTime(1400, baseTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, baseTime);

    let endOffset = 0.08;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const nextStep = steps[i + 1];
      const freq = Math.max(40, step.freq);
      const t = baseTime + Math.max(0, step.offset);
      const maxDur = nextStep
        ? Math.max(0.035, nextStep.offset - step.offset - 0.006)
        : Math.max(0.045, step.duration);
      const dur = Math.min(Math.max(0.035, step.duration), maxDur);
      const vel = clamp(step.velocity ?? 1, 0.1, 1.5);
      const notePeak = Math.max(0.0005, peakGain * vel);
      const fAttack = Math.min(0.045, dur * 0.25);

      oscA.frequency.setValueAtTime(freq * 0.996, t);
      oscB.frequency.setValueAtTime(freq * 1.004, t);

      filter.frequency.setValueAtTime(1400, t);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(1800, cutoffHz),
        t + Math.max(0.008, fAttack)
      );
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(900, Math.min(2400, cutoffHz * 0.55)),
        t + dur
      );

      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(notePeak, t + Math.min(0.012, dur * 0.16));
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      endOffset = Math.max(endOffset, step.offset + dur);
    }

    oscA.connect(filter);
    oscB.connect(filter);
    filter.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([oscA, oscB, filter, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    oscA.onended = release;

    try {
      oscA.start(baseTime);
      oscB.start(baseTime);
      oscA.stop(baseTime + endOffset + 0.03);
      oscB.stop(baseTime + endOffset + 0.03);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Pachislot Reel Spin (`ピロピロピロ…ガシャン！`) — 1 logical voice.
   * Rapid bright electronic cycling bleeps + heavy metallic reel-lock clunk at the end!
   */
  private playReelSpin(
    steps = 10,
    stepSec = 0.065,
    peakGain = 0.17,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const baseTime = ctx.currentTime + delay;
    const cycleFreqs = [659.25, 830.61, 987.77, 1318.51, 987.77, 1174.66];
    const totalSteps = Math.max(4, Math.min(20, Math.floor(steps)));

    const carrierOsc = ctx.createOscillator();
    carrierOsc.type = 'sine';
    carrierOsc.frequency.setValueAtTime(cycleFreqs[0], baseTime);

    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(cycleFreqs[0] * 2.5, baseTime);

    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(0.01, baseTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, baseTime);

    for (let i = 0; i < totalSteps; i++) {
      const t = baseTime + i * stepSec;
      const climb = 1 + (i / totalSteps) * 0.18;
      const freq = cycleFreqs[i % cycleFreqs.length] * climb;
      const dur = Math.max(0.028, stepSec * 0.82);

      carrierOsc.frequency.setValueAtTime(freq, t);
      modOsc.frequency.setValueAtTime(freq * 2.5, t);
      modGain.gain.setValueAtTime(freq * 1.4, t);
      modGain.gain.exponentialRampToValueAtTime(0.01, t + dur * 0.7);

      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(peakGain * 0.88, t + 0.003);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    }

    // Final metallic reel-lock clunk (`ガシャン！`)
    const lockT = baseTime + totalSteps * stepSec;
    carrierOsc.frequency.setValueAtTime(340, lockT);
    carrierOsc.frequency.exponentialRampToValueAtTime(110, lockT + 0.08);
    modOsc.frequency.setValueAtTime(2480, lockT);
    modGain.gain.setValueAtTime(1850, lockT);
    modGain.gain.exponentialRampToValueAtTime(0.01, lockT + 0.09);

    env.gain.setValueAtTime(0.0001, lockT);
    env.gain.linearRampToValueAtTime(peakGain * 1.25, lockT + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, lockT + 0.18);

    const endOffset = totalSteps * stepSec + 0.2;

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
    carrierOsc.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([carrierOsc, modOsc, modGain, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    carrierOsc.onended = release;

    try {
      modOsc.start(baseTime);
      carrierOsc.start(baseTime);
      modOsc.stop(baseTime + endOffset + 0.02);
      carrierOsc.stop(baseTime + endOffset + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Iconic EVA / Pachinko `警報！(Warning Siren!)` dual-tone alarm sweep (1 logical voice).
   */
  private playWarningSiren(
    cycles = 3,
    cycleSec = 0.44,
    peakGain = 0.19,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const baseTime = ctx.currentTime + delay;
    const count = Math.max(1, Math.min(6, Math.floor(cycles)));

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(880, baseTime);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 2.6;
    filter.frequency.setValueAtTime(2600, baseTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, baseTime);

    for (let i = 0; i < count; i++) {
      const t = baseTime + i * cycleSec;
      const mid = t + cycleSec * 0.45;
      const end = t + cycleSec * 0.92;

      osc.frequency.setValueAtTime(880, t); // A5
      osc.frequency.exponentialRampToValueAtTime(622.25, mid); // Eb5 tritone drop
      osc.frequency.exponentialRampToValueAtTime(523.25, end); // C5

      filter.frequency.setValueAtTime(3200, t);
      filter.frequency.exponentialRampToValueAtTime(1400, end);

      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(peakGain, t + 0.015);
      env.gain.linearRampToValueAtTime(peakGain * 0.85, mid);
      env.gain.exponentialRampToValueAtTime(0.0001, end);
    }

    const endOffset = count * cycleSec + 0.04;

    osc.connect(filter);
    filter.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([osc, filter, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    osc.onended = release;

    try {
      osc.start(baseTime);
      osc.stop(baseTime + endOffset + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  // =========================================================================
  // SUPPORTING MELODIC & PERCUSSIVE VOICES
  // =========================================================================

  /**
   * Crystalline 2-Operator FM Glass Bell / Arcade Chime (1 logical voice).
   */
  private playCrystalBell(
    freq: number,
    duration: number,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'NORMAL',
    pan = 0,
    modRatio = 2.0,
    modDepthRatio = 1.45,
    modDecay = 0.085
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    const carrierFreq = Math.max(80, freq);

    const carrierOsc = ctx.createOscillator();
    carrierOsc.type = 'sine';
    carrierOsc.frequency.setValueAtTime(carrierFreq, now);

    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(carrierFreq * modRatio, now);

    const modGain = ctx.createGain();
    const modIndexHz = Math.max(10, carrierFreq * modDepthRatio);
    const actualModDecay = Math.min(duration, Math.max(0.05, modDecay));
    modGain.gain.setValueAtTime(modIndexHz, now);
    modGain.gain.exponentialRampToValueAtTime(0.01, now + actualModDecay);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
    carrierOsc.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([carrierOsc, modOsc, modGain, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    carrierOsc.onended = release;

    try {
      modOsc.start(now);
      carrierOsc.start(now);
      modOsc.stop(now + actualModDecay + 0.02);
      carrierOsc.stop(now + duration + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Bright, musical Japanese Pachinko / Arcade FM Synth Lead Pulse (1 logical voice, 2 pure-sine oscs).
   * Unlike short glass-bell pings that collapse to silence in 15ms, this holds a glossy singing body
   * (42% sustain at 82% peak) before a silky release so accelerating fever arpeggios cut vividly
   * through live BGM on laptop and phone speakers with zero square/sawtooth harshness.
   */
  private playPachinkoChargePulse(
    freq: number,
    duration: number,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0,
    modRatio = 2.0,
    modDepthRatio = 1.05
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    const carrierFreq = Math.max(120, freq);
    const dur = Math.max(0.06, duration);
    const attackEnd = now + 0.003;
    const sustainEnd = now + Math.max(0.025, dur * 0.44);

    const carrierOsc = ctx.createOscillator();
    carrierOsc.type = 'sine';
    carrierOsc.frequency.setValueAtTime(carrierFreq, now);

    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(carrierFreq * modRatio, now);

    const modGain = ctx.createGain();
    const modIndexHz = Math.max(12, carrierFreq * modDepthRatio);
    modGain.gain.setValueAtTime(modIndexHz, now);
    modGain.gain.exponentialRampToValueAtTime(Math.max(8, modIndexHz * 0.32), sustainEnd);
    modGain.gain.exponentialRampToValueAtTime(0.01, now + dur);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, attackEnd);
    env.gain.linearRampToValueAtTime(peakGain * 0.82, sustainEnd);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
    carrierOsc.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([carrierOsc, modOsc, modGain, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    carrierOsc.onended = release;

    try {
      modOsc.start(now);
      carrierOsc.start(now);
      modOsc.stop(now + dur + 0.02);
      carrierOsc.stop(now + dur + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Tight Clean Sub-Bass Punch / Tape-Stop Power-Down Drop (1 logical voice).
   */
  private playSubPunch(
    freqStart: number,
    freqEnd: number,
    duration: number,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'NORMAL'
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(Math.max(30, freqStart), now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(30, freqEnd),
        now + Math.min(0.24, duration * 0.65)
      );
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.005);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    const targetBus = this.getTargetBus();
    if (!targetBus) return false;
    osc.connect(env);
    env.connect(targetBus);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([osc, env]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    osc.onended = release;

    try {
      osc.start(now);
      osc.stop(now + duration + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Single pure metallic partial for Golden Arcade Gong / Exchange Bell (1 logical voice).
   */
  private playBellPartial(
    freq: number,
    duration: number,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(Math.max(40, freq), now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.0025);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([osc, env, panner]);
    };
    osc.onended = release;

    try {
      osc.start(now);
      osc.stop(now + duration + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Crisp filtered laser / turbine / wind-shear / impact-crack / reverse-whoosh noise sweep
   * (1 logical voice, reuses single cached noise buffer).
   */
  private playNoiseSweep(
    duration: number,
    peakGain: number,
    freqStart: number,
    freqEnd: number,
    delay = 0,
    priority: VoicePriority = 'NORMAL',
    filterType: BiquadFilterType = 'bandpass',
    pan = 0,
    q?: number,
    reverseEnvelope = false
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    const buffer = this.getNoiseBuffer(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q ?? (filterType === 'bandpass' ? 1.4 : 0.7);
    filter.frequency.setValueAtTime(Math.max(80, freqStart), now);
    if (freqEnd !== freqStart) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(80, freqEnd), now + duration);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    if (reverseEnvelope) {
      const peakAt = Math.min(duration * 0.86, Math.max(0.01, duration - 0.012));
      env.gain.exponentialRampToValueAtTime(Math.max(0.0005, peakGain), now + peakAt);
      env.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    } else {
      const attack = Math.min(0.02, duration * 0.2);
      env.gain.linearRampToValueAtTime(peakGain, now + attack);
      env.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    }

    src.connect(filter);
    filter.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([src, filter, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    src.onended = release;

    try {
      src.start(now, 0, Math.min(duration + 0.02, buffer.duration));
      src.stop(now + duration + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Cinema-grade Bullet-Time Slow-Mo Pitch-Dive / Heavy Sub-Bass Floor-Crack (1 logical voice).
   * Pure sine sub-fundamental paired with a lowpass-swept 2nd-harmonic triangle layer so the
   * slow-motion bass warp / abyssal floor fracture feels weighty even on phone speakers.
   */
  private playSlowMoTimeWarp(
    freqStart: number,
    freqEnd: number,
    sweepSec: number,
    duration: number,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    const f0 = Math.max(24, freqStart);
    const f1 = Math.max(24, freqEnd);
    const dur = Math.max(0.08, duration);
    const sweepDur = clamp(sweepSec, 0.04, dur);

    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(f0, now);
    if (f1 !== f0) {
      subOsc.frequency.exponentialRampToValueAtTime(f1, now + sweepDur);
    }

    const warmOsc = ctx.createOscillator();
    warmOsc.type = 'triangle';
    warmOsc.frequency.setValueAtTime(f0 * 2, now);
    if (f1 !== f0) {
      warmOsc.frequency.exponentialRampToValueAtTime(f1 * 2, now + sweepDur);
    }

    const lpFilter = ctx.createBiquadFilter();
    lpFilter.type = 'lowpass';
    lpFilter.Q.value = 1.5;
    lpFilter.frequency.setValueAtTime(clamp(f0 * 6, 320, 1200), now);
    lpFilter.frequency.exponentialRampToValueAtTime(clamp(f1 * 3.2, 110, 420), now + sweepDur);

    const warmGain = ctx.createGain();
    warmGain.gain.setValueAtTime(0.38, now);
    warmGain.gain.exponentialRampToValueAtTime(0.08, now + dur);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.01);
    env.gain.linearRampToValueAtTime(peakGain * 0.86, now + sweepDur * 0.65);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    subOsc.connect(env);
    warmOsc.connect(lpFilter);
    lpFilter.connect(warmGain);
    warmGain.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([subOsc, warmOsc, lpFilter, warmGain, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    subOsc.onended = release;

    try {
      warmOsc.start(now);
      subOsc.start(now);
      warmOsc.stop(now + dur + 0.025);
      subOsc.stop(now + dur + 0.025);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * High-Q Resonant Crystal Glass Shard / Wind-Chime / Icicle Splinter Stream (1 logical voice).
   * Pairs a sine or triangle carrier with an inharmonic FM modulator through a tracking high-Q
   * bandpass resonator so staggered crystal shards sparkle with authentic glass shimmer.
   */
  private playCrystalShardStreamVoice(
    shards: ReadonlyArray<{ offset: number; freq: number; duration: number; vel?: number }>,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0,
    waveType: 'sine' | 'triangle' = 'triangle',
    modRatio = 3.17,
    modDepthRatio = 1.85,
    resonatorQ = 8.5
  ): boolean {
    if (shards.length === 0) return false;
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const baseTime = ctx.currentTime + delay;
    const firstFreq = clamp(shards[0].freq, 220, 8000);

    const carrierOsc = ctx.createOscillator();
    carrierOsc.type = waveType;
    carrierOsc.frequency.setValueAtTime(firstFreq, baseTime);

    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(firstFreq * modRatio, baseTime);

    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(0.01, baseTime);

    const resonator = ctx.createBiquadFilter();
    resonator.type = 'bandpass';
    resonator.Q.value = clamp(resonatorQ, 1.2, 16);
    resonator.frequency.setValueAtTime(firstFreq, baseTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, baseTime);

    let endOffset = 0.08;
    for (let i = 0; i < shards.length; i++) {
      const shard = shards[i];
      const next = shards[i + 1];
      const freq = clamp(shard.freq, 220, 8000);
      const t = baseTime + Math.max(0, shard.offset);
      const maxDur = next
        ? Math.max(0.026, next.offset - shard.offset - 0.004)
        : Math.max(0.045, shard.duration);
      const dur = Math.min(Math.max(0.026, shard.duration), maxDur);
      const vel = clamp(shard.vel ?? 1, 0.1, 1.5);
      const hitPeak = Math.max(0.0005, peakGain * vel);

      carrierOsc.frequency.setValueAtTime(freq, t);
      modOsc.frequency.setValueAtTime(freq * modRatio, t);
      resonator.frequency.setValueAtTime(freq, t);

      modGain.gain.setValueAtTime(Math.max(10, freq * modDepthRatio * vel), t);
      modGain.gain.exponentialRampToValueAtTime(0.01, t + Math.max(0.014, dur * 0.52));

      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(hitPeak, t + 0.0014);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      endOffset = Math.max(endOffset, shard.offset + dur);
    }

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
    carrierOsc.connect(resonator);
    resonator.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([carrierOsc, modOsc, modGain, resonator, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    carrierOsc.onended = release;

    try {
      modOsc.start(baseTime);
      carrierOsc.start(baseTime);
      modOsc.stop(baseTime + endOffset + 0.02);
      carrierOsc.stop(baseTime + endOffset + 0.02);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Lush Multi-Note Pure Triangle/Sine Harmonic Chord Burst / Victory Swell (1 logical voice).
   * Routes pure triangle & sine oscillators through a single blooming resonant lowpass filter —
   * zero sawtooth, zero square, full node cleanup on `onended`.
   */
  private playHarmonicChordBurst(
    freqs: ReadonlyArray<number>,
    duration: number,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0,
    cutoffPeakHz = 4600,
    attackSec = 0.012
  ): boolean {
    if (freqs.length === 0) return false;
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime + delay;
    const dur = Math.max(0.08, duration);
    const attack = clamp(attackSec, 0.004, dur * 0.45);
    const filterPeakAt = Math.min(dur * 0.72, Math.max(0.025, attack * 1.6));
    const sustainAt = Math.max(attack + 0.01, Math.min(dur * 0.65, attack + 0.18));

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 1.6;
    filter.frequency.setValueAtTime(Math.max(480, cutoffPeakHz * 0.22), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(1200, cutoffPeakHz), now + filterPeakAt);
    filter.frequency.exponentialRampToValueAtTime(Math.max(900, cutoffPeakHz * 0.48), now + dur);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + attack);
    env.gain.linearRampToValueAtTime(peakGain * 0.84, now + sustainAt);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    const oscs: OscillatorNode[] = [];
    const oscGains: GainNode[] = [];
    const perOscScale = 1 / Math.sqrt(freqs.length);

    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = i < 2 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(Math.max(60, freqs[i]), now);

      const g = ctx.createGain();
      g.gain.setValueAtTime(perOscScale, now);

      osc.connect(g);
      g.connect(filter);
      oscs.push(osc);
      oscGains.push(g);
    }

    filter.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([...oscs, ...oscGains, filter, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    oscs[0].onended = release;

    try {
      for (const osc of oscs) {
        osc.start(now);
        osc.stop(now + dur + 0.025);
      }
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Ultra-short crisp mechanical odometer / cyber-synth blip (1 logical voice).
   * Pure sine/triangle FM transient — zero sawtooth/square, full node cleanup on `onended`.
   */
  private playMicroSynthTick(
    freqStart: number,
    freqEnd: number,
    duration: number,
    peakGain: number,
    priority: VoicePriority = 'HIGH',
    pan = 0,
    waveType: 'sine' | 'triangle' = 'triangle',
    modRatio = 2.0,
    modDepthRatio = 1.25
  ): boolean {
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const now = ctx.currentTime;
    const f0 = clamp(freqStart, 80, 7200);
    const f1 = clamp(freqEnd, 80, 7200);
    const dur = clamp(duration, 0.012, 0.12);

    const carrierOsc = ctx.createOscillator();
    carrierOsc.type = waveType;
    carrierOsc.frequency.setValueAtTime(f0, now);
    if (f1 !== f0) {
      carrierOsc.frequency.exponentialRampToValueAtTime(f1, now + dur * 0.78);
    }

    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(f0 * modRatio, now);

    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(Math.max(10, f0 * modDepthRatio), now);
    modGain.gain.exponentialRampToValueAtTime(0.01, now + Math.max(0.006, dur * 0.48));

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.0012);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
    carrierOsc.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([carrierOsc, modOsc, modGain, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    carrierOsc.onended = release;

    try {
      modOsc.start(now);
      carrierOsc.start(now);
      modOsc.stop(now + dur + 0.008);
      carrierOsc.stop(now + dur + 0.008);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Single-Voice Bright 2-Operator FM Chiptune / Celesta Arpeggio Line (1 logical voice).
   */
  private playCelestaPhrase(
    steps: ReadonlyArray<MusicalNoteStep>,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    pan = 0,
    modRatio = 2.0,
    modDepthRatio = 1.65
  ): boolean {
    if (steps.length === 0) return false;
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const baseTime = ctx.currentTime + delay;
    const firstFreq = Math.max(80, steps[0].freq);

    const carrierOsc = ctx.createOscillator();
    carrierOsc.type = 'sine';
    carrierOsc.frequency.setValueAtTime(firstFreq, baseTime);

    const modOsc = ctx.createOscillator();
    modOsc.type = 'sine';
    modOsc.frequency.setValueAtTime(firstFreq * modRatio, baseTime);

    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(0.01, baseTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, baseTime);

    let endOffset = 0.08;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const nextStep = steps[i + 1];
      const freq = Math.max(80, step.freq);
      const t = baseTime + Math.max(0, step.offset);
      const maxDur = nextStep
        ? Math.max(0.025, nextStep.offset - step.offset - 0.005)
        : Math.max(0.04, step.duration);
      const dur = Math.min(Math.max(0.025, step.duration), maxDur);
      const vel = clamp(step.velocity ?? 1, 0.1, 1.5);
      const notePeak = Math.max(0.0005, peakGain * vel);
      const modDecay = Math.min(dur, 0.095);

      carrierOsc.frequency.setValueAtTime(freq, t);
      modOsc.frequency.setValueAtTime(freq * modRatio, t);

      modGain.gain.setValueAtTime(Math.max(10, freq * modDepthRatio * vel), t);
      modGain.gain.exponentialRampToValueAtTime(0.01, t + Math.max(0.016, modDecay));

      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(notePeak, t + Math.min(0.004, dur * 0.18));
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      endOffset = Math.max(endOffset, step.offset + dur);
    }

    modOsc.connect(modGain);
    modGain.connect(carrierOsc.frequency);
    carrierOsc.connect(env);
    const panner = this.connectToBusWithPan(ctx, env, pan);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([carrierOsc, modOsc, modGain, env, panner]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    carrierOsc.onended = release;

    try {
      modOsc.start(baseTime);
      carrierOsc.start(baseTime);
      modOsc.stop(baseTime + endOffset + 0.03);
      carrierOsc.stop(baseTime + endOffset + 0.03);
      return true;
    } catch {
      release();
      return false;
    }
  }

  /**
   * Single-Voice Pumping Eurobeat / Arcade Bassline (pure centered sine/triangle).
   */
  private playBassPhrase(
    steps: ReadonlyArray<MusicalNoteStep>,
    peakGain: number,
    delay = 0,
    priority: VoicePriority = 'HIGH',
    waveType: 'sine' | 'triangle' = 'triangle'
  ): boolean {
    if (steps.length === 0) return false;
    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) return false;
    if (!this.canAcquireVoice(priority)) return false;

    const baseTime = ctx.currentTime + delay;
    const firstFreq = Math.max(36, steps[0].freq);

    const osc = ctx.createOscillator();
    osc.type = waveType;
    osc.frequency.setValueAtTime(firstFreq, baseTime);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, baseTime);

    let endOffset = 0.08;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const nextStep = steps[i + 1];
      const freq = Math.max(36, step.freq);
      const t = baseTime + Math.max(0, step.offset);
      const maxDur = nextStep
        ? Math.max(0.035, nextStep.offset - step.offset - 0.005)
        : Math.max(0.045, step.duration);
      const dur = Math.min(Math.max(0.035, step.duration), maxDur);
      const vel = clamp(step.velocity ?? 1, 0.1, 1.5);
      const notePeak = Math.max(0.0005, peakGain * vel);

      osc.frequency.setValueAtTime(freq, t);
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(notePeak, t + Math.min(0.006, dur * 0.16));
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      endOffset = Math.max(endOffset, step.offset + dur);
    }

    const targetBus = this.getTargetBus();
    if (!targetBus) return false;
    osc.connect(env);
    env.connect(targetBus);

    this.activeVoices += 1;
    const musicCue = this.attachVoiceToMusicCue();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      safeDisconnect([osc, env]);
      this.releaseVoiceFromMusicCue(musicCue);
    };
    osc.onended = release;

    try {
      osc.start(baseTime);
      osc.stop(baseTime + endOffset + 0.03);
      return true;
    } catch {
      release();
      return false;
    }
  }

  // =========================================================================
  // PUBLIC JAPANESE PACHINKO / PACHISLOT SOUND CUES & SHORT MUSIC SEGMENTS
  // =========================================================================

  public playEnter(): void {
    if (!this.canPlaySound('enter')) return;
    // Quick crisp silver pachinko ball drop into tray (2800Hz, 0.11)
    this.playPachinkoBallClink(2800, 0.11, 0, 'AMBIENT', 0.08, 0.055);
  }

  public playTrade(side: PositionSide = 'LONG', isBig = false): void {
    const key: AudioSoundKey = isBig ? 'bigOrder' : 'trade';
    if (!this.canPlaySound(key)) return;
    if (isBig) {
      // Suppress an immediate trailing small trade pop on the same action
      this.lastPlayedAt.set('trade', performance.now());
    }

    const pan = side === 'LONG' ? 0.18 : -0.18;
    if (!isBig) {
      // Crisp pachinko ball shoot/clink — rhythmic, snappy, addictive (exact 2 AMBIENT voices)
      if (side === 'LONG') {
        this.playPachinkoBallClink(1318.51, 0.12, 0, 'AMBIENT', pan, 0.048); // E6 bright metallic ping
        this.playPachinkoBallClink(1760.0, 0.125, 0.036, 'AMBIENT', pan + 0.06, 0.055); // A6 rising ping
      } else {
        this.playPachinkoBallClink(987.77, 0.12, 0, 'AMBIENT', pan, 0.048); // B5 crisp metallic clack
        this.playPachinkoBallClink(739.99, 0.12, 0.036, 'AMBIENT', pan - 0.06, 0.055); // F#5 clack
      }
      return;
    }

    // Big order: punchy KICK + mini Kyuin flash + 3-ball metallic clink burst (ジャラッ!) + synth brass stab
    this.playArcadeDrumHit('KICK', 0.3, 0, 'NORMAL', 0);
    this.playKyuinFlash(0.01, 'NORMAL', pan, 0.2, side === 'LONG' ? 1.0 : 0.88);
    this.playBallCascade(3, 0.14, 0.14, 0.045, 'NORMAL', pan, false);
    this.playPachinkoSynthLead(
      side === 'LONG'
        ? [
            { freq: 523.25, offset: 0.02, duration: 0.12 }, // C5
            { freq: 783.99, offset: 0.12, duration: 0.22, velocity: 1.1 }, // G5
          ]
        : [
            { freq: 440.0, offset: 0.02, duration: 0.12 }, // A4
            { freq: 329.63, offset: 0.12, duration: 0.22, velocity: 1.05 }, // E4
          ],
      0.14,
      0,
      'NORMAL',
      pan,
      4600
    );
  }

  public playCloseTrade(isProfit = true): void {
    const key: AudioSoundKey = isProfit ? 'closeWin' : 'closeLoss';
    if (!this.canPlaySound(key)) return;
    if (isProfit) {
      // Joyful 4-ball coin payout cascade (ジャラジャラ!) + bright major chord ding (all panned right > 0)
      this.playBallCascade(4, 0.18, 0.13, 0, 'AMBIENT', 0.16, false);
      this.playCelestaPhrase(
        [
          { freq: 1046.5, offset: 0.02, duration: 0.1 }, // C6
          { freq: 1318.51, offset: 0.09, duration: 0.12 }, // E6
          { freq: 1567.98, offset: 0.17, duration: 0.24, velocity: 1.12 }, // G6
        ],
        0.12,
        0,
        'AMBIENT',
        0.22,
        2.0,
        1.5
      );
    } else {
      // Crisp metallic tray-return click + brief descending arcade tone (all panned left < 0)
      this.playPachinkoBallClink(1650, 0.1, 0, 'AMBIENT', -0.12, 0.04);
      this.playCelestaPhrase(
        [
          { freq: 587.33, offset: 0.03, duration: 0.09 }, // D5
          { freq: 440.0, offset: 0.11, duration: 0.15 }, // A4
        ],
        0.1,
        0,
        'AMBIENT',
        -0.2,
        2.5,
        1.2
      );
    }
  }

  public playLevelBreakout(
    level: 'RES' | 'SUP' | 'NECK' = 'RES',
    dir: 'UP' | 'DOWN' = 'UP'
  ): void {
    if (!this.canPlaySound('levelBreakout')) return;
    const isNeck = level === 'NECK';
    if (dir === 'UP') {
      // Sharp Kyuin flash + bright rising laser synth sweep + steel ball ping + arcade brass breakout
      this.playKyuinFlash(0, 'NORMAL', 0.18, 0.21, isNeck ? 1.08 : 1.0);
      this.playNoiseSweep(0.22, 0.11, 900, 6200, 0.01, 'NORMAL', 'bandpass', 0.12);
      this.playPachinkoSynthLead(
        isNeck
          ? [
              { freq: 659.25, offset: 0.02, duration: 0.11 }, // E5
              { freq: 987.77, offset: 0.11, duration: 0.12 }, // B5
              { freq: 1318.51, offset: 0.21, duration: 0.28, velocity: 1.12 }, // E6
            ]
          : [
              { freq: 783.99, offset: 0.02, duration: 0.11 }, // G5
              { freq: 1174.66, offset: 0.11, duration: 0.12 }, // D6
              { freq: 1567.98, offset: 0.21, duration: 0.28, velocity: 1.12 }, // G6
            ],
        0.14,
        0,
        'NORMAL',
        0.16,
        5200
      );
      this.playPachinkoBallClink(3680, 0.13, 0.14, 'NORMAL', 0.22, 0.06);
    } else {
      // Dramatic downward laser sweep + arcade warning drop + metallic lock
      this.playNoiseSweep(0.24, 0.12, 3400, 380, 0, 'NORMAL', 'bandpass', -0.14);
      this.playPachinkoSynthLead(
        [
          { freq: isNeck ? 493.88 : 440.0, offset: 0.02, duration: 0.12 },
          { freq: isNeck ? 349.23 : 311.13, offset: 0.13, duration: 0.26, velocity: 1.08 },
        ],
        0.14,
        0,
        'NORMAL',
        -0.18,
        2800
      );
      this.playPachinkoBallClink(1980, 0.12, 0.12, 'NORMAL', -0.22, 0.06);
    }
  }

  public playSonicBoom(isBull = true): void {
    if (!this.canPlaySound('sonicBoom')) return;
    if (isBull) {
      // Heavy arcade KICK + electric bass-impact + rising laser sweep + blazing synth hit + Kyuin flash
      this.playArcadeDrumHit('KICK', 0.34, 0, 'HIGH');
      this.playSubPunch(125, 46, 0.32, 0.26, 0.01, 'HIGH');
      this.playKyuinFlash(0.02, 'HIGH', 0.16, 0.22, 1.05);
      this.playNoiseSweep(0.3, 0.14, 700, 6400, 0.01, 'HIGH', 'bandpass', 0.14);
      this.playPachinkoSynthLead(
        [
          { freq: 523.25, offset: 0.03, duration: 0.12 }, // C5
          { freq: 783.99, offset: 0.13, duration: 0.14 }, // G5
          { freq: 1046.5, offset: 0.24, duration: 0.34, velocity: 1.15 }, // C6
        ],
        0.16,
        0,
        'HIGH',
        0.18,
        5400
      );
    } else {
      // Heavy arcade KICK + deep sub-drop + downward laser sweep + dramatic dark synth impact
      this.playArcadeDrumHit('KICK', 0.34, 0, 'HIGH');
      this.playSubPunch(140, 38, 0.38, 0.28, 0.01, 'HIGH');
      this.playNoiseSweep(0.32, 0.15, 3600, 320, 0.01, 'HIGH', 'bandpass', -0.14);
      this.playPachinkoSynthLead(
        [
          { freq: 349.23, offset: 0.03, duration: 0.14 }, // F4
          { freq: 261.63, offset: 0.15, duration: 0.36, velocity: 1.12 }, // C4
        ],
        0.16,
        0,
        'HIGH',
        -0.18,
        2400
      );
    }
  }

  public playCrossover(kind: 'GOLDEN' | 'DEATH' = 'GOLDEN'): void {
    this.triggerFeverAtmosphere(
      kind === 'GOLDEN' ? 'JACKPOT_GOLD' : 'BEAR_ALARM',
      1400,
      kind === 'GOLDEN' ? 145 : 140,
      0.45
    );
    if (!this.canPlaySound('crossover')) return;
    if (kind === 'GOLDEN') {
      // Iconic Kyuin flash + sparkling GOGO Chance chime!
      this.playKyuinFlash(0, 'NORMAL', 0.14, 0.23, 1.04);
      this.playCelestaPhrase(
        [
          { freq: 659.25, offset: 0.04, duration: 0.12 }, // E5
          { freq: 830.61, offset: 0.13, duration: 0.12 }, // G#5
          { freq: 987.77, offset: 0.22, duration: 0.14 }, // B5
          { freq: 1318.51, offset: 0.32, duration: 0.36, velocity: 1.15 }, // E6
        ],
        0.15,
        0,
        'NORMAL',
        0.18,
        2.0,
        1.65
      );
      this.playBallCascade(3, 0.18, 0.12, 0.14, 'NORMAL', 0.1, false);
    } else {
      // Sharp double Pachinko warning beep (A5 -> Eb5) + low punch
      this.playSubPunch(120, 44, 0.32, 0.24, 0, 'NORMAL');
      this.playWarningSiren(2, 0.24, 0.16, 0.01, 'NORMAL', -0.16);
      this.playCelestaPhrase(
        [
          { freq: 880.0, offset: 0.02, duration: 0.1 }, // A5
          { freq: 622.25, offset: 0.13, duration: 0.12 }, // Eb5
          { freq: 880.0, offset: 0.26, duration: 0.1 }, // A5
          { freq: 622.25, offset: 0.37, duration: 0.24, velocity: 1.08 }, // Eb5
        ],
        0.13,
        0,
        'NORMAL',
        -0.18,
        3.0,
        1.5
      );
    }
  }

  /**
   * Round Record Breakthrough (`破顶新高 · 炽金交响` vs `破底新低 · 极寒冰裂深渊`, `HIGH`):
   * - `NEW_HIGH`: warm ceiling-pop sub kick + upward Pachinko zenith Kyuin flash + ascending
   *   major-9th arpeggio (`C5 -> E5 -> G5 -> B5 -> D6 -> G6`) + golden wind-chime shimmer cascade (`pan >= 0`).
   * - `NEW_LOW`: heavy deep sub-bass floor-crack (`115Hz -> 34Hz`) + brittle ice-fracture filtered
   *   noise crunch + descending dark-crystal icicle cascade (`F5 -> Db5 -> B4 -> G4 -> C4`) with
   *   chilly metallic resonance & falling ice splinters (`pan <= 0`).
   */
  public playRecordBreak(kind: 'NEW_HIGH' | 'NEW_LOW' = 'NEW_HIGH'): void {
    this.triggerFeverAtmosphere(
      kind === 'NEW_HIGH' ? 'JACKPOT_GOLD' : 'FREEZE_ICE',
      1500,
      kind === 'NEW_HIGH' ? 145 : 124,
      0.52
    );
    if (!this.canPlaySound('recordBreak')) return;
    if (kind === 'NEW_HIGH') {
      // 1. Warm ceiling-pop sub kick (centered mono) + upward Pachinko zenith Kyuin flash
      this.playSubPunch(148, 52, 0.24, 0.3, 0, 'HIGH');
      this.playKyuinFlash(0, 'HIGH', 0.1, 0.22, 1.1);

      // 2. Bright ascending major-9th arpeggio (C5 -> E5 -> G5 -> B5 -> D6 -> G6) in filtered brass
      const major9Arp: MusicalNoteStep[] = [
        { freq: 523.25, offset: 0.03, duration: 0.11, velocity: 0.96 }, // C5
        { freq: 659.25, offset: 0.13, duration: 0.11, velocity: 1.0 }, // E5
        { freq: 783.99, offset: 0.23, duration: 0.11, velocity: 1.04 }, // G5
        { freq: 987.77, offset: 0.33, duration: 0.12, velocity: 1.08 }, // B5
        { freq: 1174.66, offset: 0.44, duration: 0.14, velocity: 1.14 }, // D6
        { freq: 1567.98, offset: 0.58, duration: 0.54, velocity: 1.22 }, // G6
      ];
      this.playPachinkoSynthLead(major9Arp, 0.15, 0, 'HIGH', 0.14, 5600);

      // 3. Crystalline celesta major-9th sparkle doubling for crisp mobile-speaker definition
      this.playCelestaPhrase(major9Arp, 0.14, 0.015, 'HIGH', 0.2, 2.0, 1.55);

      // 4. Glittering golden wind-chime shimmer cascade (gentle right-side bloom)
      this.playCrystalShardStreamVoice(
        [
          { offset: 0.26, freq: 2093.0, duration: 0.09, vel: 0.9 }, // C7
          { offset: 0.35, freq: 2637.02, duration: 0.09, vel: 0.98 }, // E7
          { offset: 0.44, freq: 3135.96, duration: 0.1, vel: 1.06 }, // G7
          { offset: 0.54, freq: 3951.07, duration: 0.11, vel: 1.12 }, // B7
          { offset: 0.65, freq: 4698.64, duration: 0.14, vel: 1.16 }, // D8
          { offset: 0.8, freq: 3520.0, duration: 0.22, vel: 0.88 }, // A7 sparkle tail
        ],
        0.16,
        0,
        'HIGH',
        0.28,
        'sine',
        2.0,
        1.25,
        3.5
      );

      // 5. Celebratory silver/gold Pachinko shimmer cascade
      this.playBallCascade(6, 0.48, 0.13, 0.2, 'HIGH', 0.16, false);
    } else {
      // 1. Heavy deep sub-bass floor-crack (115Hz -> 34Hz, centered mono weight)
      this.playSlowMoTimeWarp(115, 34, 0.42, 0.58, 0.34, 0, 'HIGH', 0);

      // 2. Brittle ice-fracture filtered noise crunch + highpass frost-spray crackle
      this.playNoiseSweep(0.14, 0.25, 5800, 1400, 0, 'HIGH', 'bandpass', -0.12, 2.4);
      this.playNoiseSweep(0.24, 0.16, 7400, 2600, 0.055, 'HIGH', 'highpass', -0.24, 1.2);

      // 3. Descending dark-crystal icicle cascade (F5 -> Db5 -> B4 -> G4 -> C4) with chilly metallic resonance
      this.playCelestaPhrase(
        [
          { freq: 698.46, offset: 0.04, duration: 0.13, velocity: 1.05 }, // F5
          { freq: 554.37, offset: 0.17, duration: 0.14, velocity: 1.02 }, // Db5
          { freq: 493.88, offset: 0.31, duration: 0.14, velocity: 1.0 }, // B4
          { freq: 392.0, offset: 0.45, duration: 0.16, velocity: 1.06 }, // G4
          { freq: 261.63, offset: 0.62, duration: 0.5, velocity: 1.18 }, // C4
        ],
        0.17,
        0,
        'HIGH',
        -0.18,
        3.41,
        2.05
      );

      // 4. Falling high-Q brittle icicle splinters (inharmonic 3.89x glacial sparkle)
      this.playCrystalShardStreamVoice(
        [
          { offset: 0.03, freq: 5480, duration: 0.055, vel: 1.08 },
          { offset: 0.095, freq: 4620, duration: 0.06, vel: 0.98 },
          { offset: 0.165, freq: 3890, duration: 0.068, vel: 0.9 },
          { offset: 0.245, freq: 3180, duration: 0.075, vel: 0.84 },
          { offset: 0.335, freq: 2540, duration: 0.09, vel: 0.76 },
          { offset: 0.44, freq: 1980, duration: 0.14, vel: 0.68 },
        ],
        0.17,
        0,
        'HIGH',
        -0.28,
        'triangle',
        3.89,
        2.15,
        9.5
      );

      // 5. Chilly abyssal metallic C4 floor-lock resonance
      this.playCrystalBell(261.63, 0.56, 0.16, 0.62, 'HIGH', -0.14, 3.73, 1.95, 0.18);
    }
  }

  public playStreak(direction: 'BULL' | 'BEAR' = 'BULL', count = 3): void {
    if (!this.canPlaySound('streak')) return;
    const tier = clamp(Math.floor(count) - 3, 0, 4);
    const pitchMult = Math.pow(1.059463, tier); // Semitone escalation for 3/4/5/6+ combo streak
    const isHotStreak = count >= 4;
    const isSuperStreak = count >= 5;

    if (direction === 'BULL') {
      // Rising combo arcade chime (scales up in pitch!) + Kyuin + metallic ball burst on 4+/5+
      this.playCelestaPhrase(
        [
          { freq: 783.99 * pitchMult, offset: 0, duration: 0.09 }, // G5
          { freq: 987.77 * pitchMult, offset: 0.075, duration: 0.09 }, // B5
          { freq: 1174.66 * pitchMult, offset: 0.15, duration: 0.12 }, // D6
          { freq: 1567.98 * pitchMult, offset: 0.24, duration: 0.24, velocity: 1.15 }, // G6
        ],
        0.14,
        0,
        'NORMAL',
        0.18,
        2.0,
        1.6
      );
      this.playPachinkoSynthLead(
        [
          { freq: 392.0 * pitchMult, offset: 0.02, duration: 0.1 },
          { freq: 587.33 * pitchMult, offset: 0.15, duration: 0.24, velocity: 1.1 },
        ],
        0.13,
        0,
        'NORMAL',
        0.1,
        4800
      );
      if (isHotStreak) {
        this.playKyuinFlash(0.04, 'NORMAL', 0.14, 0.2, pitchMult);
      }
      if (isSuperStreak) {
        this.playBallCascade(4, 0.22, 0.13, 0.08, 'NORMAL', 0.12, false);
      }
    } else {
      const bearMult = Math.pow(0.96, tier);
      this.playCelestaPhrase(
        [
          { freq: 987.77 * bearMult, offset: 0, duration: 0.09 },
          { freq: 783.99 * bearMult, offset: 0.08, duration: 0.09 },
          { freq: 622.25 * bearMult, offset: 0.16, duration: 0.24 },
        ],
        0.13,
        0,
        'NORMAL',
        -0.18,
        3.0,
        1.55
      );
      this.playPachinkoSynthLead(
        [
          { freq: 392.0 * bearMult, offset: 0.02, duration: 0.1 },
          { freq: 293.66 * bearMult, offset: 0.15, duration: 0.24 },
        ],
        0.13,
        0,
        'NORMAL',
        -0.12,
        2600
      );
      if (isHotStreak) {
        this.playSubPunch(115, 44, 0.28, 0.22, 0.02, 'NORMAL');
      }
      if (isSuperStreak) {
        this.playBallCascade(4, 0.22, 0.12, 0.08, 'NORMAL', -0.14, false);
      }
    }
  }

  public playLimitUp(): void {
    this.triggerFeverAtmosphere('JACKPOT_GOLD', 3000, 150, 0.95);
    if (!this.canPlaySound('limitUp')) return;
    // Ultimate `大当たり / 確変 FEVER` fanfare (~1.85s, exact 6 HIGH voices):
    // 1 Kyuin flash + 2-voice 145-BPM drum groove + 1 blazing Super-Saw brass lead + 1 16th-note celesta + 1 silver ball shower
    this.withMusicCue('HIGH', () => {
      this.playKyuinFlash(0, 'HIGH', 0, 0.26, 1.05);
      this.playArcadeDrumGroove(buildFeverDrumPattern(4, BEAT_145, true), 0.3, 0.06, 'HIGH');
      this.playPachinkoSynthLead(
        [
          { freq: 523.25, offset: 0.06, duration: 0.18 }, // C5
          { freq: 659.25, offset: 0.26, duration: 0.18 }, // E5
          { freq: 783.99, offset: 0.46, duration: 0.18 }, // G5
          { freq: 698.46, offset: 0.66, duration: 0.18 }, // F5
          { freq: 783.99, offset: 0.86, duration: 0.18 }, // G5
          { freq: 987.77, offset: 1.06, duration: 0.18 }, // B5
          { freq: 1046.5, offset: 1.26, duration: 0.56, velocity: 1.2 }, // C6
        ],
        0.17,
        0,
        'HIGH',
        -0.12,
        5600
      );
      this.playCelestaPhrase(
        [
          { freq: 1046.5, offset: 0.08, duration: 0.09 }, // C6
          { freq: 1318.51, offset: 0.18, duration: 0.09 }, // E6
          { freq: 1567.98, offset: 0.28, duration: 0.09 }, // G6
          { freq: 1318.51, offset: 0.38, duration: 0.09 }, // E6
          { freq: 1760.0, offset: 0.48, duration: 0.1 }, // A6
          { freq: 1567.98, offset: 0.6, duration: 0.1 }, // G6
          { freq: 1975.53, offset: 0.76, duration: 0.12 }, // B6
          { freq: 1567.98, offset: 0.92, duration: 0.12 }, // G6
          { freq: 1975.53, offset: 1.08, duration: 0.14 }, // B6
          { freq: 2093.0, offset: 1.26, duration: 0.56, velocity: 1.22 }, // C7
        ],
        0.145,
        0,
        'HIGH',
        0.18,
        2.0,
        1.7
      );
      this.playBallCascade(8, 0.9, 0.14, 0.24, 'HIGH', 0.1, false);
    });
  }

  public playLimitDown(): void {
    this.triggerFeverAtmosphere('BEAR_ALARM', 2600, 142, 0.88);
    if (!this.canPlaySound('limitDown')) return;
    // Dramatic Pachinko `激アツ警報 / 破盾爆裂` (~1.6s, 5 HIGH voices including 1 noise sweep)
    this.withMusicCue('HIGH', () => {
      this.playWarningSiren(3, 0.44, 0.19, 0, 'HIGH', -0.14);
      this.playBassPhrase(
        [
          { freq: 110.0, offset: 0, duration: 0.28 }, // A2
          { freq: 98.0, offset: 0.3, duration: 0.28 }, // G2
          { freq: 87.31, offset: 0.6, duration: 0.28 }, // F2
          { freq: 73.42, offset: 0.9, duration: 0.64, velocity: 1.15 }, // D2
        ],
        0.24,
        0,
        'HIGH',
        'sine'
      );
      this.playPachinkoSynthLead(
        [
          { freq: 440.0, offset: 0.02, duration: 0.24 }, // A4
          { freq: 392.0, offset: 0.3, duration: 0.24 }, // G4
          { freq: 349.23, offset: 0.6, duration: 0.24 }, // F4
          { freq: 293.66, offset: 0.9, duration: 0.64, velocity: 1.15 }, // D4
        ],
        0.16,
        0,
        'HIGH',
        -0.18,
        2600
      );
      this.playCelestaPhrase(
        [
          { freq: 880.0, offset: 0.06, duration: 0.18 }, // A5
          { freq: 622.25, offset: 0.34, duration: 0.18 }, // Eb5
          { freq: 587.33, offset: 0.64, duration: 0.2 }, // D5
          { freq: 440.0, offset: 0.94, duration: 0.56 }, // A4
        ],
        0.12,
        0,
        'HIGH',
        0.16,
        3.0,
        1.6
      );
      this.playNoiseSweep(0.38, 0.15, 2400, 320, 0.02, 'HIGH', 'bandpass', -0.15);
    });
  }

  public playBoardBroken(): void {
    this.triggerFeverAtmosphere('BEAR_ALARM', 2600, 142, 0.88);
    if (!this.canPlaySound('boardBroken')) return;
    // Dramatic Pachinko `破盾爆裂`: heavy sub-impact + metallic shatter + intense minor brass + 1 noise sweep
    this.playSubPunch(138, 42, 0.42, 0.3, 0, 'HIGH');
    this.playPachinkoSynthLead(
      [
        { freq: 349.23, offset: 0.01, duration: 0.16 }, // F4
        { freq: 261.63, offset: 0.16, duration: 0.26, velocity: 1.14 }, // C4
      ],
      0.16,
      0,
      'HIGH',
      -0.16,
      2800
    );
    this.playNoiseSweep(0.3, 0.18, 3200, 380, 0, 'HIGH', 'bandpass', -0.1);
    this.playBallCascade(4, 0.22, 0.15, 0.03, 'HIGH', 0.14, false);
  }

  public playFloorToCeiling(): void {
    this.triggerFeverAtmosphere('JACKPOT_GOLD', 3000, 150, 0.95);
    if (!this.canPlaySound('floorToCeiling')) return;
    // Ultimate `大当たり / 逆転確変 FEVER!` (~2.35s, exact 6 HIGH voices):
    // 1 Kyuin flash + 2-voice 145-BPM Fever drum groove + 1 blazing Super-Saw lead + 1 16th-note celesta + 1 10-ball silver shower
    this.withMusicCue('HIGH', () => {
      this.playKyuinFlash(0, 'HIGH', 0, 0.28, 1.08);
      this.playArcadeDrumGroove(buildFeverDrumPattern(5, BEAT_145, true), 0.32, 0.12, 'HIGH');
      this.playPachinkoSynthLead(
        [
          { freq: 440.0, offset: 0.04, duration: 0.16 }, // A4 pickup
          { freq: 493.88, offset: 0.22, duration: 0.16 }, // B4
          { freq: 523.25, offset: 0.4, duration: 0.22 }, // C5
          { freq: 659.25, offset: 0.64, duration: 0.22 }, // E5
          { freq: 783.99, offset: 0.88, duration: 0.22 }, // G5
          { freq: 880.0, offset: 1.12, duration: 0.22 }, // A5
          { freq: 987.77, offset: 1.36, duration: 0.22 }, // B5
          { freq: 1046.5, offset: 1.6, duration: 0.72, velocity: 1.24 }, // C6
        ],
        0.175,
        0,
        'HIGH',
        -0.14,
        5800
      );
      this.playCelestaPhrase(
        [
          { freq: 880.0, offset: 0.06, duration: 0.1 }, // A5
          { freq: 987.77, offset: 0.18, duration: 0.1 }, // B5
          { freq: 1046.5, offset: 0.3, duration: 0.1 }, // C6
          { freq: 1318.51, offset: 0.42, duration: 0.1 }, // E6
          { freq: 1567.98, offset: 0.56, duration: 0.1 }, // G6
          { freq: 1318.51, offset: 0.7, duration: 0.1 }, // E6
          { freq: 1567.98, offset: 0.84, duration: 0.1 }, // G6
          { freq: 1760.0, offset: 0.98, duration: 0.12 }, // A6
          { freq: 1975.53, offset: 1.14, duration: 0.14 }, // B6
          { freq: 1567.98, offset: 1.32, duration: 0.14 }, // G6
          { freq: 1975.53, offset: 1.48, duration: 0.12 }, // B6
          { freq: 2093.0, offset: 1.62, duration: 0.7, velocity: 1.24 }, // C7
        ],
        0.15,
        0,
        'HIGH',
        0.18,
        2.0,
        1.75
      );
      this.playBallCascade(10, 1.35, 0.15, 0.34, 'HIGH', 0.08, false);
    });
  }

  public playLiquidation(): void {
    if (!this.canPlaySound('liquidation')) return;
    // Expressive comedic Pachislot "ハズレ / Miss" descending synth trombone (G4 -> F#4 -> F4 -> E4) + muffled sub-thud
    this.playSubPunch(118, 44, 0.3, 0.25, 0, 'NORMAL');
    this.playPachinkoSynthLead(
      [
        { freq: 392.0, offset: 0.02, duration: 0.11 }, // G4
        { freq: 369.99, offset: 0.14, duration: 0.11 }, // F#4
        { freq: 349.23, offset: 0.26, duration: 0.11 }, // F4
        { freq: 329.63, offset: 0.38, duration: 0.28, velocity: 0.95 }, // E4 comedic wah-wah drop
      ],
      0.14,
      0,
      'NORMAL',
      -0.16,
      1950
    );
    this.playPachinkoBallClink(1540, 0.09, 0.04, 'NORMAL', -0.2, 0.045);
  }

  public playRevive(): void {
    if (!this.canPlaySound('revive')) return;
    // Classic Pachinko 復活 (Revival): sparkling rising harp-synth + Kyuin flash + 2 metallic ball sparkles
    // Exact 4 NORMAL voices (8 sine oscillators)
    this.playKyuinFlash(0, 'NORMAL', 0, 0.22, 1.0);
    this.playCelestaPhrase(
      [
        { freq: 587.33, offset: 0.04, duration: 0.12 }, // D5
        { freq: 739.99, offset: 0.12, duration: 0.12 }, // F#5
        { freq: 880.0, offset: 0.2, duration: 0.14 }, // A5
        { freq: 1174.66, offset: 0.28, duration: 0.34, velocity: 1.15 }, // D6
      ],
      0.14,
      0,
      'NORMAL',
      0.14,
      2.0,
      1.6
    );
    this.playPachinkoBallClink(3280, 0.12, 0.14, 'NORMAL', -0.18, 0.06);
    this.playPachinkoBallClink(3960, 0.12, 0.22, 'NORMAL', 0.18, 0.065);
  }

  public playNewsAlert(
    severity: 'INFO' | 'HIGH' | 'EXTREME' = 'HIGH',
    category?: MarketEventCategory,
    flavor: MacroEventVfxFlavor = 'DEFAULT'
  ): void {
    const effectiveCategory: MarketEventCategory | undefined =
      category ??
      (flavor === 'RATE_CUT' ||
      flavor === 'SHORT_SQUEEZE' ||
      flavor === 'QUANT_SCAN' ||
      flavor === 'GOLDEN_CROSS' ||
      flavor === 'GOLDEN_PIT' ||
      flavor === 'TRENDING_HOT'
        ? 'BULL'
        : flavor === 'BLACK_SWAN' ||
            flavor === 'RATE_HIKE' ||
            flavor === 'GRAY_RHINO' ||
            flavor === 'TRAP_GATE' ||
            flavor === 'DEATH_CROSS'
          ? 'BEAR'
          : flavor === 'WHIPSAW_PIN' || flavor === 'WASHOUT' || flavor === 'LIQUIDITY_TIDE'
            ? 'CHAOS'
            : flavor === 'WARM_RESCUE'
              ? 'RESCUE'
              : flavor === 'CALM_FREEZE'
                ? 'FREEZE'
                : undefined);

    if (effectiveCategory === 'BULL') {
      this.triggerFeverAtmosphere('BULL_FEVER', 2600, 145, 0.85);
    } else if (effectiveCategory === 'BEAR') {
      this.triggerFeverAtmosphere('BEAR_ALARM', 2600, 140, 0.88);
    } else if (effectiveCategory === 'CHAOS') {
      this.triggerFeverAtmosphere('CHAOS_STORM', 2600, 150, 0.85);
    } else if (effectiveCategory === 'RESCUE') {
      this.triggerFeverAtmosphere('RESCUE_AURA', 2600, 145, 0.85);
    } else if (effectiveCategory === 'FREEZE') {
      this.triggerFeverAtmosphere('FREEZE_ICE', 2600, 120, 0.85);
    } else {
      this.triggerFeverAtmosphere('BULL_FEVER', 2200, 145, 0.72);
    }
    if (!this.canPlaySound('newsAlert')) return;
    const priority: VoicePriority = 'HIGH';
    const boost = severity === 'EXTREME' ? 1.08 : 1.0;

    this.withMusicCue(priority, () => {
      // Resolve distinct flavor when DEFAULT is passed so even generic calls vary smoothly
      const variantIdx = this.newsAlertVariantCursor++;
      const effectiveFlavor: MacroEventVfxFlavor =
        flavor !== 'DEFAULT'
          ? flavor
          : effectiveCategory === 'BULL'
            ? (['RATE_CUT', 'SHORT_SQUEEZE', 'QUANT_SCAN', 'GOLDEN_CROSS', 'GOLDEN_PIT', 'TRENDING_HOT'] as const)[
                variantIdx % 6
              ]
            : effectiveCategory === 'BEAR'
              ? (['BLACK_SWAN', 'RATE_HIKE', 'GRAY_RHINO', 'TRAP_GATE', 'DEATH_CROSS'] as const)[
                  variantIdx % 5
                ]
              : effectiveCategory === 'CHAOS'
                ? (['WHIPSAW_PIN', 'WASHOUT', 'LIQUIDITY_TIDE'] as const)[variantIdx % 3]
                : effectiveCategory === 'RESCUE'
                  ? 'WARM_RESCUE'
                  : effectiveCategory === 'FREEZE'
                    ? 'CALM_FREEZE'
                    : 'DEFAULT';

      if (effectiveCategory === 'BULL') {
        switch (effectiveFlavor) {
          case 'RATE_CUT': {
            // 💧 村长深夜降息: Bubbly Liquidity Fountain — Kyuin flash + 145-BPM four-on-the-floor kick + radiant Cmaj9 fountain + ball shower (~1.8s)
            this.playKyuinFlash(0, priority, 0.08, Math.min(0.3, 0.25 * boost), 1.0);
            this.playArcadeDrumGroove(buildFeverDrumPattern(4, BEAT_145, false), 0.29, 0.06, priority);
            this.playBassPhrase(
              [
                { freq: 130.81, offset: 0.06, duration: 0.22 }, // C3
                { freq: 164.81, offset: 0.32, duration: 0.22 }, // E3
                { freq: 196.0, offset: 0.58, duration: 0.22 }, // G3
                { freq: 246.94, offset: 0.84, duration: 0.24 }, // B3
                { freq: 261.63, offset: 1.12, duration: 0.64, velocity: 1.15 }, // C4
              ],
              0.22,
              0,
              priority,
              'triangle'
            );
            this.playPachinkoSynthLead(
              [
                { freq: 523.25, offset: 0.06, duration: 0.18 }, // C5
                { freq: 659.25, offset: 0.26, duration: 0.18 }, // E5
                { freq: 783.99, offset: 0.46, duration: 0.18 }, // G5
                { freq: 987.77, offset: 0.66, duration: 0.2 }, // B5
                { freq: 1174.66, offset: 0.88, duration: 0.22 }, // D6
                { freq: 1046.5, offset: 1.14, duration: 0.64, velocity: 1.18 }, // C6
              ],
              0.17,
              0,
              priority,
              -0.14,
              5400
            );
            this.playCelestaPhrase(
              [
                { freq: 1046.5, offset: 0.08, duration: 0.09 }, // C6
                { freq: 1318.51, offset: 0.18, duration: 0.09 }, // E6
                { freq: 1567.98, offset: 0.28, duration: 0.1 }, // G6
                { freq: 1975.53, offset: 0.4, duration: 0.1 }, // B6
                { freq: 2349.32, offset: 0.54, duration: 0.12 }, // D7
                { freq: 1975.53, offset: 0.72, duration: 0.12 }, // B6
                { freq: 2093.0, offset: 0.9, duration: 0.14 }, // C7
                { freq: 2637.02, offset: 1.12, duration: 0.64, velocity: 1.2 }, // E7
              ],
              0.15,
              0,
              priority,
              0.18,
              2.0,
              1.7
            );
            this.playBallCascade(6, 0.78, 0.14, 0.22, priority, 0.06, false);
            return;
          }

          case 'SHORT_SQUEEZE': {
            // 🚀 多头逼空行情: Rocket Squeeze Ignition — rising thrust whoosh + accelerating snare roll + chromatic brass climb + high Kyuin climax (~1.8s)
            this.playNoiseSweep(0.46, 0.2, 420, 4800, 0, priority, 'bandpass', -0.1);
            this.playArcadeDrumGroove(
              [
                { offset: 0, kind: 'KICK', velocity: 1.1 },
                { offset: 0.2, kind: 'SNARE', velocity: 0.9 },
                { offset: 0.4, kind: 'KICK', velocity: 1.08 },
                { offset: 0.56, kind: 'SNARE', velocity: 0.95 },
                { offset: 0.7, kind: 'SNARE', velocity: 1.05 },
                { offset: 0.82, kind: 'KICK', velocity: 1.15 },
                { offset: 0.94, kind: 'SNARE', velocity: 1.18 },
                { offset: 1.12, kind: 'KICK', velocity: 1.2 },
                { offset: 1.32, kind: 'HIHAT', velocity: 1.0 },
              ],
              0.3,
              0.02,
              priority
            );
            this.playPachinkoSynthLead(
              [
                { freq: 392.0, offset: 0.04, duration: 0.14 }, // G4
                { freq: 440.0, offset: 0.2, duration: 0.14 }, // A4
                { freq: 493.88, offset: 0.36, duration: 0.14 }, // B4
                { freq: 587.33, offset: 0.52, duration: 0.15 }, // D5
                { freq: 659.25, offset: 0.69, duration: 0.16 }, // E5
                { freq: 783.99, offset: 0.88, duration: 0.2, velocity: 1.15 }, // G5
                { freq: 1046.5, offset: 1.12, duration: 0.66, velocity: 1.22 }, // C6 blastoff!
              ],
              0.18,
              0,
              priority,
              0.12,
              5800
            );
            this.playKyuinFlash(0.86, priority, -0.1, Math.min(0.3, 0.27 * boost), 1.18);
            this.playBassPhrase(
              [
                { freq: 146.83, offset: 0.04, duration: 0.22 }, // D3
                { freq: 164.81, offset: 0.3, duration: 0.22 }, // E3
                { freq: 196.0, offset: 0.58, duration: 0.26 }, // G3
                { freq: 261.63, offset: 0.9, duration: 0.2 }, // C4
                { freq: 130.81, offset: 1.12, duration: 0.64, velocity: 1.2 }, // C3 slam
              ],
              0.23,
              0,
              priority,
              'triangle'
            );
            this.playBallCascade(7, 0.72, 0.145, 0.98, priority, 0.12, true);
            return;
          }

          case 'QUANT_SCAN': {
            // 🤖 量化算法扫盘: Cyber Matrix Laser Arpeggiator — digital hi-hat pulse + rapid 16th-note FM laser arps + octave bass + crystalline data pings (~1.8s)
            this.playNoiseSweep(0.28, 0.16, 1200, 6200, 0, priority, 'bandpass', 0.16);
            this.playArcadeDrumGroove(
              [
                { offset: 0, kind: 'HIHAT', velocity: 1.0 },
                { offset: 0.12, kind: 'HIHAT', velocity: 0.85 },
                { offset: 0.24, kind: 'KICK', velocity: 1.05 },
                { offset: 0.36, kind: 'HIHAT', velocity: 0.95 },
                { offset: 0.48, kind: 'HIHAT', velocity: 0.85 },
                { offset: 0.6, kind: 'KICK', velocity: 1.08 },
                { offset: 0.72, kind: 'HIHAT', velocity: 1.0 },
                { offset: 0.84, kind: 'SNARE', velocity: 1.05 },
                { offset: 1.02, kind: 'KICK', velocity: 1.12 },
                { offset: 1.2, kind: 'HIHAT', velocity: 0.95 },
              ],
              0.27,
              0.02,
              priority
            );
            this.playBassPhrase(
              [
                { freq: 164.81, offset: 0.04, duration: 0.12 }, // E3
                { freq: 329.63, offset: 0.18, duration: 0.12 }, // E4
                { freq: 164.81, offset: 0.32, duration: 0.12 }, // E3
                { freq: 329.63, offset: 0.46, duration: 0.12 }, // E4
                { freq: 196.0, offset: 0.62, duration: 0.14 }, // G3
                { freq: 392.0, offset: 0.78, duration: 0.14 }, // G4
                { freq: 246.94, offset: 0.96, duration: 0.18 }, // B3
                { freq: 329.63, offset: 1.16, duration: 0.6, velocity: 1.15 }, // E4
              ],
              0.21,
              0,
              priority,
              'sine'
            );
            this.playCelestaPhrase(
              [
                { freq: 659.25, offset: 0.04, duration: 0.07 }, // E5
                { freq: 987.77, offset: 0.11, duration: 0.07 }, // B5
                { freq: 1318.51, offset: 0.18, duration: 0.07 }, // E6
                { freq: 1567.98, offset: 0.25, duration: 0.07 }, // G6
                { freq: 1318.51, offset: 0.32, duration: 0.07 }, // E6
                { freq: 1975.53, offset: 0.4, duration: 0.08 }, // B6
                { freq: 1567.98, offset: 0.49, duration: 0.08 }, // G6
                { freq: 2093.0, offset: 0.59, duration: 0.09 }, // C7
                { freq: 1975.53, offset: 0.7, duration: 0.09 }, // B6
                { freq: 2637.02, offset: 0.82, duration: 0.11 }, // E7
                { freq: 3135.96, offset: 0.96, duration: 0.13 }, // G7
                { freq: 2637.02, offset: 1.12, duration: 0.64, velocity: 1.2 }, // E7
              ],
              0.155,
              0,
              priority,
              0.2,
              3.0,
              1.8
            );
            this.playPachinkoSynthLead(
              [
                { freq: 659.25, offset: 0.08, duration: 0.24 }, // E5
                { freq: 783.99, offset: 0.38, duration: 0.24 }, // G5
                { freq: 987.77, offset: 0.68, duration: 0.28 }, // B5
                { freq: 1318.51, offset: 1.02, duration: 0.74, velocity: 1.16 }, // E6
              ],
              0.155,
              0,
              priority,
              -0.2,
              6200
            );
            this.playCrystalBell(2637.02, 0.55, 0.15, 0.94, priority, 0, 2.5, 1.85, 0.12);
            return;
          }

          case 'GOLDEN_CROSS': {
            // 📐 放量黄金交叉: Harmonic Convergence Golden Bell — dual stereo converging melodies meeting on C6 + resonant golden bell + triumphant chord (~1.8s)
            // Left channel rising toward C6
            this.playCelestaPhrase(
              [
                { freq: 523.25, offset: 0.02, duration: 0.14 }, // C5
                { freq: 659.25, offset: 0.18, duration: 0.14 }, // E5
                { freq: 783.99, offset: 0.34, duration: 0.14 }, // G5
                { freq: 987.77, offset: 0.5, duration: 0.16 }, // B5
                { freq: 1046.5, offset: 0.7, duration: 0.26, velocity: 1.2 }, // C6 CROSS!
                { freq: 1567.98, offset: 1.04, duration: 0.72, velocity: 1.18 }, // G6
              ],
              0.15,
              0,
              priority,
              -0.26,
              2.0,
              1.65
            );
            // Right channel descending toward C6
            this.playCelestaPhrase(
              [
                { freq: 2093.0, offset: 0.02, duration: 0.14 }, // C7
                { freq: 1760.0, offset: 0.18, duration: 0.14 }, // A6
                { freq: 1567.98, offset: 0.34, duration: 0.14 }, // G6
                { freq: 1318.51, offset: 0.5, duration: 0.16 }, // E6
                { freq: 1046.5, offset: 0.7, duration: 0.26, velocity: 1.2 }, // C6 CROSS!
                { freq: 2093.0, offset: 1.04, duration: 0.72, velocity: 1.2 }, // C7
              ],
              0.15,
              0,
              priority,
              0.26,
              2.0,
              1.65
            );
            // Golden bell shimmer right at the intersection (t = 0.70s)
            this.playCrystalBell(1046.5, 0.95, 0.21, 0.7, priority, 0, 2.76, 1.85, 0.15);
            this.playPachinkoSynthLead(
              [
                { freq: 523.25, offset: 0.7, duration: 0.28, velocity: 1.15 }, // C5
                { freq: 783.99, offset: 1.02, duration: 0.74, velocity: 1.2 }, // G5
              ],
              0.175,
              0,
              priority,
              0,
              5200
            );
            this.playBassPhrase(
              [
                { freq: 196.0, offset: 0.04, duration: 0.3 }, // G3
                { freq: 220.0, offset: 0.36, duration: 0.3 }, // A3
                { freq: 130.81, offset: 0.7, duration: 0.32, velocity: 1.15 }, // C3
                { freq: 261.63, offset: 1.04, duration: 0.72, velocity: 1.18 }, // C4
              ],
              0.22,
              0,
              priority,
              'triangle'
            );
            this.playArcadeDrumHit('KICK', 0.32, 0.7, priority);
            return;
          }

          case 'GOLDEN_PIT': {
            // ⛏️ 黄金坑深V反抽: Deep-V Slingshot Rebound — quick tension plunge (0..0.34s) -> slingshot Kyuin + booming kick + soaring V-rebound! (~1.8s)
            this.playSubPunch(196, 55, 0.32, 0.28, 0, priority);
            this.playPachinkoSynthLead(
              [
                // Plunge into the pit
                { freq: 587.33, offset: 0.02, duration: 0.12 }, // D5
                { freq: 440.0, offset: 0.16, duration: 0.14 }, // A4
                // Slingshot V-Reversal!
                { freq: 523.25, offset: 0.36, duration: 0.18, velocity: 1.12 }, // C5
                { freq: 659.25, offset: 0.56, duration: 0.18 }, // E5
                { freq: 783.99, offset: 0.76, duration: 0.2 }, // G5
                { freq: 1046.5, offset: 0.98, duration: 0.78, velocity: 1.22 }, // C6
              ],
              0.175,
              0,
              priority,
              -0.12,
              5500
            );
            this.playKyuinFlash(0.34, priority, 0.1, Math.min(0.3, 0.26 * boost), 1.08);
            this.playArcadeDrumGroove(
              [
                { offset: 0.34, kind: 'KICK', velocity: 1.18 },
                { offset: 0.56, kind: 'HIHAT', velocity: 0.95 },
                { offset: 0.76, kind: 'SNARE', velocity: 1.1 },
                { offset: 0.98, kind: 'KICK', velocity: 1.2 },
                { offset: 1.18, kind: 'HIHAT', velocity: 0.95 },
              ],
              0.3,
              0,
              priority
            );
            this.playCelestaPhrase(
              [
                { freq: 880.0, offset: 0.04, duration: 0.1 }, // A5 dip
                { freq: 659.25, offset: 0.16, duration: 0.12 }, // E5 bottom
                { freq: 1046.5, offset: 0.38, duration: 0.1 }, // C6 bounce
                { freq: 1318.51, offset: 0.5, duration: 0.1 }, // E6
                { freq: 1567.98, offset: 0.64, duration: 0.12 }, // G6
                { freq: 1975.53, offset: 0.8, duration: 0.14 }, // B6
                { freq: 2093.0, offset: 0.98, duration: 0.78, velocity: 1.22 }, // C7
              ],
              0.15,
              0,
              priority,
              0.18,
              2.0,
              1.68
            );
            this.playBallCascade(6, 0.76, 0.14, 0.56, priority, -0.06, false);
            return;
          }

          case 'TRENDING_HOT':
          default: {
            // 🔥 超级利好热搜: Breaking Viral Broadcast Chime + 150-BPM Eurobeat Hook (~1.8s)
            this.playCrystalBell(1567.98, 0.24, 0.16, 0, priority, -0.18, 2.0, 1.5, 0.08); // G6 news ding 1
            this.playCrystalBell(2093.0, 0.3, 0.17, 0.11, priority, 0.18, 2.0, 1.55, 0.09); // C7 news ding 2
            this.playArcadeDrumGroove(buildFeverDrumPattern(4, BEAT_150, true), 0.29, 0.18, priority);
            this.playBassPhrase(
              [
                { freq: 174.61, offset: 0.18, duration: 0.18 }, // F3
                { freq: 196.0, offset: 0.38, duration: 0.18 }, // G3
                { freq: 220.0, offset: 0.58, duration: 0.18 }, // A3
                { freq: 196.0, offset: 0.78, duration: 0.18 }, // G3
                { freq: 261.63, offset: 0.98, duration: 0.22 }, // C4
                { freq: 174.61, offset: 1.22, duration: 0.54, velocity: 1.15 }, // F3
              ],
              0.22,
              0,
              priority,
              'triangle'
            );
            this.playPachinkoSynthLead(
              [
                { freq: 698.46, offset: 0.18, duration: 0.16 }, // F5
                { freq: 880.0, offset: 0.36, duration: 0.16 }, // A5
                { freq: 783.99, offset: 0.54, duration: 0.16 }, // G5
                { freq: 1046.5, offset: 0.72, duration: 0.18 }, // C6
                { freq: 1174.66, offset: 0.94, duration: 0.2 }, // D6
                { freq: 1396.91, offset: 1.18, duration: 0.58, velocity: 1.2 }, // F6
              ],
              0.17,
              0,
              priority,
              -0.14,
              5600
            );
            this.playBallCascade(6, 0.74, 0.14, 0.48, priority, 0.08, false);
            return;
          }
        }
      }

      if (effectiveCategory === 'BEAR') {
        switch (effectiveFlavor) {
          case 'BLACK_SWAN': {
            // 🦢 突袭黑天鹅: Eerie Tritone Gong + EVA Warning Siren Shock + Heavy Sub Drop (~1.8s)
            this.playWarningSiren(3, 0.48, 0.2, 0, priority, -0.14);
            this.playSubPunch(152, 34, 0.62, 0.35, 0, priority);
            this.playPachinkoSynthLead(
              [
                { freq: 440.0, offset: 0.04, duration: 0.28 }, // A4
                { freq: 311.13, offset: 0.36, duration: 0.32, velocity: 1.16 }, // Eb4 eerie tritone!
                { freq: 329.63, offset: 0.72, duration: 0.28 }, // E4
                { freq: 220.0, offset: 1.04, duration: 0.72, velocity: 1.18 }, // A3
              ],
              0.17,
              0,
              priority,
              -0.18,
              2800
            );
            this.playCelestaPhrase(
              [
                { freq: 880.0, offset: 0.06, duration: 0.2 }, // A5
                { freq: 622.25, offset: 0.32, duration: 0.22 }, // Eb5 tritone
                { freq: 440.0, offset: 0.64, duration: 0.24 }, // A4
                { freq: 311.13, offset: 0.98, duration: 0.74, velocity: 1.14 }, // Eb4
              ],
              0.145,
              0,
              priority,
              0.18,
              3.0,
              1.65
            );
            this.playNoiseSweep(0.46, 0.22, 2400, 240, 0.02, priority, 'bandpass', -0.14);
            this.playPachinkoBallClink(1580, 0.15, 1.02, priority, 0, 0.1);
            return;
          }

          case 'RATE_HIKE': {
            // 🎩 村长突袭加息: Solemn Double Gavel Gong + Hawkish Martial March (~1.8s)
            this.playBellPartial(293.66, 0.62, 0.24, 0, priority, -0.16); // D4 gavel strike 1
            this.playBellPartial(293.66 * 2.76, 0.42, 0.12, 0.004, priority, 0.16);
            this.playBellPartial(220.0, 0.78, 0.25, 0.32, priority, 0.12); // A3 gavel strike 2
            this.playArcadeDrumGroove(
              [
                { offset: 0, kind: 'KICK', velocity: 1.16 },
                { offset: 0.32, kind: 'KICK', velocity: 1.2 },
                { offset: 0.64, kind: 'SNARE', velocity: 1.1 },
                { offset: 0.96, kind: 'KICK', velocity: 1.14 },
                { offset: 1.24, kind: 'SNARE', velocity: 1.12 },
              ],
              0.3,
              0,
              priority
            );
            this.playPachinkoSynthLead(
              [
                { freq: 440.0, offset: 0.02, duration: 0.22, velocity: 1.16 }, // A4
                { freq: 440.0, offset: 0.32, duration: 0.22, velocity: 1.18 }, // A4
                { freq: 392.0, offset: 0.64, duration: 0.28 }, // G4
                { freq: 349.23, offset: 0.96, duration: 0.24 }, // F4
                { freq: 293.66, offset: 1.24, duration: 0.54, velocity: 1.15 }, // D4
              ],
              0.175,
              0,
              priority,
              -0.14,
              2700
            );
            this.playBassPhrase(
              [
                { freq: 146.83, offset: 0.02, duration: 0.26 }, // D3
                { freq: 110.0, offset: 0.32, duration: 0.28 }, // A2
                { freq: 130.81, offset: 0.64, duration: 0.28 }, // C3
                { freq: 116.54, offset: 0.96, duration: 0.26 }, // Bb2
                { freq: 73.42, offset: 1.24, duration: 0.54, velocity: 1.18 }, // D2
              ],
              0.24,
              0,
              priority,
              'triangle'
            );
            return;
          }

          case 'GRAY_RHINO': {
            // 🦏 高位灰犀牛: Heavy Stomping Sub-Bass Stampede + Low Rumbling Brass Ostinato (~1.8s)
            this.playSubPunch(120, 38, 0.32, 0.34, 0, priority); // Stomp 1
            this.playSubPunch(115, 36, 0.32, 0.36, 0.36, priority); // Stomp 2
            this.playSubPunch(110, 32, 0.56, 0.38, 0.72, priority); // Stomp 3 impact!
            this.playPachinkoSynthLead(
              [
                { freq: 349.23, offset: 0.04, duration: 0.28 }, // F4
                { freq: 311.13, offset: 0.38, duration: 0.28 }, // Eb4
                { freq: 277.18, offset: 0.74, duration: 0.32, velocity: 1.18 }, // Db4
                { freq: 261.63, offset: 1.12, duration: 0.64, velocity: 1.15 }, // C4
              ],
              0.18,
              0,
              priority,
              -0.12,
              2400
            );
            this.playCelestaPhrase(
              [
                { freq: 698.46, offset: 0.08, duration: 0.14 }, // F5
                { freq: 622.25, offset: 0.42, duration: 0.14 }, // Eb5
                { freq: 554.37, offset: 0.78, duration: 0.18 }, // Db5
                { freq: 523.25, offset: 1.14, duration: 0.62 }, // C5
              ],
              0.135,
              0,
              priority,
              0.18,
              2.5,
              1.5
            );
            this.playNoiseSweep(0.55, 0.21, 950, 180, 0.66, priority, 'lowpass', 0);
            return;
          }

          case 'TRAP_GATE': {
            // 🪤 假突破诱多画门: Deceptive Bull Cheer (0..0.34s) -> Sudden Trapdoor Slam + Reel Lock Collapse! (~1.8s)
            this.playCelestaPhrase(
              [
                // Deceptive cheerful bull fake-out
                { freq: 1046.5, offset: 0.0, duration: 0.09 }, // C6
                { freq: 1318.51, offset: 0.09, duration: 0.09 }, // E6
                { freq: 1567.98, offset: 0.18, duration: 0.11, velocity: 1.12 }, // G6
                // Trapdoor drops!
                { freq: 622.25, offset: 0.42, duration: 0.18 }, // Eb5
                { freq: 466.16, offset: 0.68, duration: 0.2 }, // Bb4
                { freq: 392.0, offset: 0.96, duration: 0.76 }, // G4
              ],
              0.15,
              0,
              priority,
              0.16,
              2.5,
              1.6
            );
            this.playSubPunch(220, 34, 0.56, 0.36, 0.34, priority); // Trapdoor slam!
            this.playNoiseSweep(0.42, 0.24, 3400, 260, 0.34, priority, 'bandpass', -0.14);
            this.playPachinkoSynthLead(
              [
                { freq: 523.25, offset: 0.02, duration: 0.13 }, // C5 fake
                { freq: 659.25, offset: 0.16, duration: 0.14 }, // E5 fake
                { freq: 392.0, offset: 0.38, duration: 0.28, velocity: 1.2 }, // G4 SLAM
                { freq: 311.13, offset: 0.7, duration: 0.3 }, // Eb4
                { freq: 261.63, offset: 1.04, duration: 0.7, velocity: 1.16 }, // C4
              ],
              0.175,
              0,
              priority,
              -0.16,
              3100
            );
            this.playArcadeDrumHit('SNARE', 0.34, 0.36, priority);
            this.playPachinkoBallClink(1420, 0.16, 0.38, priority, 0, 0.11);
            return;
          }

          case 'DEATH_CROSS':
          default: {
            // 💀 死亡交叉预警: Stereo Diverging Chime Tear + Double-Kick Pulse + Minor Synth Warning (~1.8s)
            // Left channel tearing downward from A5
            this.playCelestaPhrase(
              [
                { freq: 880.0, offset: 0.02, duration: 0.14 }, // A5
                { freq: 783.99, offset: 0.2, duration: 0.14 }, // G5
                { freq: 659.25, offset: 0.38, duration: 0.16 }, // E5
                { freq: 587.33, offset: 0.58, duration: 0.18 }, // D5
                { freq: 440.0, offset: 0.82, duration: 0.9, velocity: 1.14 }, // A4
              ],
              0.145,
              0,
              priority,
              -0.28,
              3.0,
              1.65
            );
            // Right channel sharp minor clash
            this.playCelestaPhrase(
              [
                { freq: 880.0, offset: 0.02, duration: 0.14 }, // A5
                { freq: 932.33, offset: 0.2, duration: 0.14 }, // Bb5 tense semitone
                { freq: 783.99, offset: 0.38, duration: 0.16 }, // G5
                { freq: 659.25, offset: 0.58, duration: 0.18 }, // E5
                { freq: 523.25, offset: 0.82, duration: 0.9 }, // C5
              ],
              0.135,
              0,
              priority,
              0.28,
              3.0,
              1.65
            );
            this.playArcadeDrumGroove(
              [
                { offset: 0, kind: 'KICK', velocity: 1.1 },
                { offset: 0.2, kind: 'KICK', velocity: 1.05 },
                { offset: 0.44, kind: 'SNARE', velocity: 1.12 },
                { offset: 0.78, kind: 'KICK', velocity: 1.15 },
                { offset: 0.98, kind: 'KICK', velocity: 1.08 },
                { offset: 1.2, kind: 'SNARE', velocity: 1.14 },
              ],
              0.29,
              0,
              priority
            );
            this.playPachinkoSynthLead(
              [
                { freq: 440.0, offset: 0.04, duration: 0.26 }, // A4
                { freq: 349.23, offset: 0.36, duration: 0.28 }, // F4
                { freq: 329.63, offset: 0.7, duration: 0.28 }, // E4
                { freq: 293.66, offset: 1.02, duration: 0.72, velocity: 1.16 }, // D4
              ],
              0.17,
              0,
              priority,
              0,
              2900
            );
            this.playSubPunch(140, 42, 0.44, 0.3, 0.78, priority);
            return;
          }
        }
      }

      if (effectiveCategory === 'CHAOS') {
        switch (effectiveFlavor) {
          case 'WHIPSAW_PIN': {
            // 📌 多空双杀插针: Rapid Ping-Pong Up/Down Needle Zips + Snap Beat + Metallic Pin Clinks (~1.8s)
            this.playCelestaPhrase(
              [
                { freq: 2093.0, offset: 0.0, duration: 0.07 }, // High stab
                { freq: 587.33, offset: 0.1, duration: 0.07 }, // Low stab
                { freq: 2349.32, offset: 0.22, duration: 0.07 }, // High stab
                { freq: 523.25, offset: 0.32, duration: 0.07 }, // Low stab
                { freq: 1975.53, offset: 0.46, duration: 0.08 },
                { freq: 622.25, offset: 0.58, duration: 0.08 },
                { freq: 2637.02, offset: 0.72, duration: 0.1 },
                { freq: 466.16, offset: 0.86, duration: 0.12 },
                { freq: 1567.98, offset: 1.06, duration: 0.66, velocity: 1.15 },
              ],
              0.155,
              0,
              priority,
              0.24,
              3.0,
              1.75
            );
            this.playArcadeDrumGroove(
              [
                { offset: 0, kind: 'SNARE', velocity: 1.12 },
                { offset: 0.18, kind: 'KICK', velocity: 1.08 },
                { offset: 0.36, kind: 'SNARE', velocity: 1.15 },
                { offset: 0.54, kind: 'KICK', velocity: 1.08 },
                { offset: 0.72, kind: 'SNARE', velocity: 1.18 },
                { offset: 0.92, kind: 'KICK', velocity: 1.15 },
                { offset: 1.12, kind: 'SNARE', velocity: 1.2 },
                { offset: 1.34, kind: 'HIHAT', velocity: 0.95 },
              ],
              0.29,
              0,
              priority
            );
            this.playPachinkoSynthLead(
              [
                { freq: 880.0, offset: 0.02, duration: 0.12 }, // A5
                { freq: 415.3, offset: 0.18, duration: 0.12 }, // Ab4
                { freq: 987.77, offset: 0.36, duration: 0.14 }, // B5
                { freq: 392.0, offset: 0.54, duration: 0.14 }, // G4
                { freq: 830.61, offset: 0.76, duration: 0.18 }, // Ab5
                { freq: 622.25, offset: 1.04, duration: 0.7, velocity: 1.16 }, // Eb5
              ],
              0.165,
              0,
              priority,
              -0.24,
              5100
            );
            this.playPachinkoBallClink(3840, 0.15, 0.22, priority, -0.22, 0.055);
            this.playPachinkoBallClink(2680, 0.15, 0.58, priority, 0.22, 0.06);
            this.playSubPunch(150, 44, 0.36, 0.28, 1.06, priority);
            return;
          }

          case 'LIQUIDITY_TIDE': {
            // 🌊 流动性大潮汐: Dual Stereo Ocean-Wave Swells + Massive 8-Ball Silver Flood + Rolling Pentatonic Wave (~1.8s)
            this.playNoiseSweep(0.76, 0.22, 320, 3200, 0, priority, 'bandpass', -0.22); // Rising tide
            this.playNoiseSweep(0.84, 0.22, 3000, 380, 0.78, priority, 'bandpass', 0.22); // Crashing tide
            this.playBallCascade(8, 1.18, 0.15, 0.14, priority, 0, true);
            this.playCelestaPhrase(
              [
                { freq: 523.25, offset: 0.06, duration: 0.14 }, // C5
                { freq: 659.25, offset: 0.2, duration: 0.14 }, // E5
                { freq: 783.99, offset: 0.34, duration: 0.14 }, // G5
                { freq: 1046.5, offset: 0.48, duration: 0.16 }, // C6 crest
                { freq: 1318.51, offset: 0.66, duration: 0.18 }, // E6 peak
                { freq: 1046.5, offset: 0.86, duration: 0.16 }, // C6 ebb
                { freq: 783.99, offset: 1.04, duration: 0.16 }, // G5
                { freq: 1046.5, offset: 1.24, duration: 0.54, velocity: 1.15 }, // C6
              ],
              0.15,
              0,
              priority,
              0.18,
              2.0,
              1.65
            );
            this.playBassPhrase(
              [
                { freq: 130.81, offset: 0.04, duration: 0.36 }, // C3
                { freq: 174.61, offset: 0.44, duration: 0.36 }, // F3
                { freq: 196.0, offset: 0.84, duration: 0.36 }, // G3
                { freq: 130.81, offset: 1.24, duration: 0.54, velocity: 1.14 }, // C3
              ],
              0.23,
              0,
              priority,
              'sine'
            );
            this.playCrystalBell(1046.5, 0.78, 0.16, 0.68, priority, -0.15, 2.5, 1.7, 0.12);
            return;
          }

          case 'WASHOUT':
          default: {
            // 🌪️ 主力极限洗盘: Authentic Pachislot Reel Spin (`ピロピロピロ…ガシャン！`) + swirling stereo synth arps + punchy kick/snare lock (~1.8s)
            this.playReelSpin(14, 0.075, 0.2, 0, priority, 0);
            this.playArcadeDrumGroove(
              [
                { offset: 0, kind: 'KICK', velocity: 1.08 },
                { offset: 0.36, kind: 'HIHAT', velocity: 0.9 },
                { offset: 0.72, kind: 'KICK', velocity: 1.05 },
                { offset: 1.05, kind: 'SNARE', velocity: 1.2 }, // Reel lock punch!
                { offset: 1.32, kind: 'KICK', velocity: 1.12 },
                { offset: 1.54, kind: 'SNARE', velocity: 1.15 },
              ],
              0.28,
              0.02,
              priority
            );
            this.playPachinkoSynthLead(
              [
                { freq: 587.33, offset: 0.04, duration: 0.16 }, // D5
                { freq: 830.61, offset: 0.22, duration: 0.16 }, // Ab5
                { freq: 698.46, offset: 0.4, duration: 0.16 }, // F5
                { freq: 1046.5, offset: 0.6, duration: 0.18 }, // C6
                { freq: 622.25, offset: 0.84, duration: 0.18 }, // Eb5
                { freq: 880.0, offset: 1.08, duration: 0.66, velocity: 1.15 }, // A5
              ],
              0.16,
              0,
              priority,
              -0.22,
              4900
            );
            this.playCelestaPhrase(
              [
                { freq: 830.61, offset: 0.08, duration: 0.12 },
                { freq: 1174.66, offset: 0.26, duration: 0.12 },
                { freq: 932.33, offset: 0.46, duration: 0.14 },
                { freq: 1318.51, offset: 0.68, duration: 0.16 },
                { freq: 1567.98, offset: 0.92, duration: 0.16 },
                { freq: 1046.5, offset: 1.12, duration: 0.62, velocity: 1.15 },
              ],
              0.15,
              0,
              priority,
              0.22,
              2.5,
              1.65
            );
            this.playSubPunch(128, 44, 0.36, 0.26, 1.04, priority);
            return;
          }
        }
      }

      if (effectiveCategory === 'RESCUE') {
        // Iconic Pachinko 復活奇跡演出 (Miracle Revival!): quick dramatic drop -> explosive Kyuin flash -> radiant major-9th fanfare + 6-ball silver cascade (~1.8s, 5 HIGH voices)
        this.playKyuinFlash(0.22, priority, 0, 0.27, 1.06);
        this.playBassPhrase(
          [
            { freq: 98.0, offset: 0, duration: 0.18 }, // G2 quick tension drop
            { freq: 130.81, offset: 0.22, duration: 0.3 }, // C3 revival!
            { freq: 174.61, offset: 0.56, duration: 0.3 }, // F3
            { freq: 196.0, offset: 0.9, duration: 0.3 }, // G3
            { freq: 130.81, offset: 1.24, duration: 0.56, velocity: 1.16 }, // C3
          ],
          0.23,
          0,
          priority,
          'triangle'
        );
        this.playPachinkoSynthLead(
          [
            { freq: 392.0, offset: 0.02, duration: 0.16 }, // G4 tension
            { freq: 523.25, offset: 0.24, duration: 0.3 }, // C5
            { freq: 698.46, offset: 0.56, duration: 0.3 }, // F5
            { freq: 783.99, offset: 0.9, duration: 0.3 }, // G5
            { freq: 1174.66, offset: 1.24, duration: 0.56, velocity: 1.18 }, // D6 (radiant maj9!)
          ],
          0.17,
          0,
          priority,
          -0.16,
          5400
        );
        this.playCelestaPhrase(
          [
            { freq: 523.25, offset: 0.24, duration: 0.12 }, // C5
            { freq: 659.25, offset: 0.38, duration: 0.12 }, // E5
            { freq: 783.99, offset: 0.52, duration: 0.14 }, // G5
            { freq: 987.77, offset: 0.7, duration: 0.16 }, // B5
            { freq: 1174.66, offset: 0.9, duration: 0.18 }, // D6
            { freq: 1567.98, offset: 1.12, duration: 0.16 }, // G6
            { freq: 2093.0, offset: 1.28, duration: 0.52, velocity: 1.2 }, // C7
          ],
          0.15,
          0,
          priority,
          0.18,
          2.0,
          1.65
        );
        this.playBallCascade(6, 0.85, 0.145, 0.32, priority, 0.08, false);
        return;
      }

      if (effectiveCategory === 'FREEZE') {
        // Iconic Pachislot フリーズ (Freeze Blackout!): sudden electric tape-stop power-down + sparkling crystalline freeze chord (>= 2000Hz, ~1.7s)
        this.playSubPunch(240, 34, 0.65, 0.34, 0, priority);
        this.playNoiseSweep(0.58, 0.19, 4800, 360, 0.02, priority, 'bandpass', -0.1);
        this.playCrystalBell(1046.5, 0.95, 0.2, 0.1, priority, 0, 3.0, 1.75, 0.16); // C6 crystalline anchor
        this.playCelestaPhrase(
          [
            { freq: 1318.51, offset: 0.14, duration: 0.2 }, // E6
            { freq: 1760.0, offset: 0.4, duration: 0.22 }, // A6
            { freq: 2093.0, offset: 0.68, duration: 0.26 }, // C7
            { freq: 2637.02, offset: 1.0, duration: 0.68, velocity: 1.16 }, // E7
          ],
          0.16,
          0,
          priority,
          -0.24,
          3.0,
          1.8
        );
        this.playCelestaPhrase(
          [
            { freq: 1567.98, offset: 0.24, duration: 0.2 }, // G6
            { freq: 2093.0, offset: 0.52, duration: 0.24 }, // C7
            { freq: 2637.02, offset: 0.84, duration: 0.24 }, // E7
            { freq: 3135.96, offset: 1.14, duration: 0.54, velocity: 1.12 }, // G7
          ],
          0.16,
          0,
          priority,
          0.24,
          3.0,
          1.8
        );
        return;
      }

      // Default fallback: energetic Pachinko breaking-news alert + Kyuin + brass fanfare (~1.6s)
      this.playKyuinFlash(0, priority, 0, 0.24, 1.0);
      this.playArcadeDrumHit('KICK', 0.3, 0.02, priority);
      this.playPachinkoSynthLead(
        [
          { freq: 392.0, offset: 0.04, duration: 0.28 }, // G4
          { freq: 523.25, offset: 0.36, duration: 0.36 }, // C5
          { freq: 523.25, offset: 0.78, duration: 0.76, velocity: 1.15 }, // C5
        ],
        0.16,
        0,
        priority,
        -0.14,
        4800
      );
      this.playCelestaPhrase(
        [
          { freq: 783.99, offset: 0.04, duration: 0.14 }, // G5
          { freq: 1046.5, offset: 0.2, duration: 0.18 }, // C6
          { freq: 783.99, offset: 0.44, duration: 0.14 }, // G5
          { freq: 1046.5, offset: 0.6, duration: 0.18 }, // C6
          { freq: 1567.98, offset: 0.84, duration: 0.72, velocity: 1.18 }, // G6
        ],
        0.15,
        0,
        priority,
        0.14,
        2.0,
        1.6
      );
      this.playBallCascade(4, 0.5, 0.13, 0.26, priority, 0.1, false);
    });
  }

  public playRetailRally(side?: PositionSide): void {
    this.triggerFeverAtmosphere(side === 'SHORT' ? 'BEAR_ALARM' : 'BULL_FEVER', 2000, 148, 0.75);
    if (!this.canPlaySound('retailRally')) return;
    // 赞炮齐射: 145-BPM FEVER RUSH CHARGE (~1.5s, inside withMusicCue)
    const isBear = side === 'SHORT';
    this.withMusicCue('HIGH', () => {
      this.playArcadeDrumGroove(buildFeverDrumPattern(4, BEAT_145, true), 0.29, 0, 'HIGH');
      if (!isBear) {
        this.playPachinkoSynthLead(
          [
            { freq: 440.0, offset: 0.02, duration: 0.16 }, // A4
            { freq: 554.37, offset: 0.2, duration: 0.16 }, // C#5
            { freq: 659.25, offset: 0.38, duration: 0.16 }, // E5
            { freq: 880.0, offset: 0.58, duration: 0.18 }, // A5
            { freq: 1108.73, offset: 0.78, duration: 0.18 }, // C#6
            { freq: 1318.51, offset: 0.98, duration: 0.5, velocity: 1.18 }, // E6
          ],
          0.165,
          0,
          'HIGH',
          0.14,
          5400
        );
        this.playCelestaPhrase(
          [
            { freq: 880.0, offset: 0.04, duration: 0.08 },
            { freq: 1108.73, offset: 0.14, duration: 0.08 },
            { freq: 1318.51, offset: 0.24, duration: 0.08 },
            { freq: 1108.73, offset: 0.34, duration: 0.08 },
            { freq: 1318.51, offset: 0.44, duration: 0.08 },
            { freq: 1760.0, offset: 0.56, duration: 0.1 },
            { freq: 1318.51, offset: 0.7, duration: 0.1 },
            { freq: 1760.0, offset: 0.84, duration: 0.12 },
            { freq: 2217.46, offset: 0.98, duration: 0.5, velocity: 1.18 },
          ],
          0.145,
          0,
          'HIGH',
          -0.14,
          2.0,
          1.65
        );
        this.playBallCascade(6, 0.72, 0.14, 0.18, 'HIGH', 0.1, false);
      } else {
        this.playPachinkoSynthLead(
          [
            { freq: 659.25, offset: 0.02, duration: 0.16 }, // E5
            { freq: 587.33, offset: 0.2, duration: 0.16 }, // D5
            { freq: 493.88, offset: 0.38, duration: 0.16 }, // B4
            { freq: 392.0, offset: 0.58, duration: 0.18 }, // G4
            { freq: 329.63, offset: 0.8, duration: 0.66, velocity: 1.15 }, // E4
          ],
          0.165,
          0,
          'HIGH',
          -0.14,
          3400
        );
        this.playCelestaPhrase(
          [
            { freq: 987.77, offset: 0.04, duration: 0.09 },
            { freq: 783.99, offset: 0.16, duration: 0.09 },
            { freq: 659.25, offset: 0.28, duration: 0.1 },
            { freq: 783.99, offset: 0.42, duration: 0.1 },
            { freq: 659.25, offset: 0.58, duration: 0.12 },
            { freq: 493.88, offset: 0.78, duration: 0.66 },
          ],
          0.135,
          0,
          'HIGH',
          -0.2,
          3.0,
          1.55
        );
        this.playBallCascade(5, 0.68, 0.13, 0.18, 'HIGH', -0.1, false);
      }
    });
  }

  public playFollowJoin(): void {
    if (!this.canPlaySound('followJoin')) return;
    const now = performance.now();
    if (now - this.lastFollowStepAt < 2400) {
      this.followStepIndex = (this.followStepIndex + 1) % FOLLOW_PITCH_STEPS.length;
    } else {
      this.followStepIndex = 0;
    }
    this.lastFollowStepAt = now;
    const pitchMult = FOLLOW_PITCH_STEPS[this.followStepIndex];

    // Classic Japanese arcade "1-UP / COIN IN!" rising pentatonic sparkle (E6 -> G#6 -> B6 -> E7) + 2 steel ball clinks!
    this.playCelestaPhrase(
      [
        { freq: 1318.51 * pitchMult, offset: 0, duration: 0.09 }, // E6
        { freq: 1661.22 * pitchMult, offset: 0.065, duration: 0.09 }, // G#6
        { freq: 1975.53 * pitchMult, offset: 0.13, duration: 0.1 }, // B6
        { freq: 2637.02 * pitchMult, offset: 0.2, duration: 0.26, velocity: 1.15 }, // E7
      ],
      0.135,
      0,
      'NORMAL',
      0.12,
      2.0,
      1.6
    );
    this.playPachinkoBallClink(2920 * pitchMult, 0.11, 0.04, 'NORMAL', -0.16, 0.05);
    this.playPachinkoBallClink(3640 * pitchMult, 0.115, 0.11, 'NORMAL', 0.18, 0.055);
  }

  public playShieldBlock(): void {
    if (!this.canPlaySound('shieldBlock')) return;
    // Crisp metallic bumper rebound (`ピン！ガキン！`) + sparkling deflect chime
    this.playPachinkoBallClink(2480, 0.15, 0, 'NORMAL', -0.14, 0.045);
    this.playPachinkoBallClink(3760, 0.15, 0.048, 'NORMAL', 0.14, 0.06);
    this.playCrystalBell(1318.51, 0.26, 0.13, 0.035, 'NORMAL', 0.1, 3.0, 1.65, 0.08);
  }

  public playPatternAppear(category: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL'): void {
    const theme: FeverAtmosphereTheme =
      category === 'BULLISH'
        ? 'BULL_FEVER'
        : category === 'BEARISH'
          ? 'BEAR_ALARM'
          : 'CHAOS_STORM';
    // Gentle non-overriding spotlight (0.42) so active major macro/jackpot cues stay dominant
    this.triggerFeverAtmosphere(theme, 1500, 145, 0.42);
    if (!this.canPlaySound('patternAppear')) return;

    // Futuristic TA Blueprint Radar Lock-On (ALL HIGH priority so ambient trades never starve it!):
    // sweeping radar scan + category-tuned lock triad + crystal ping + metallic ball lock
    this.playNoiseSweep(
      0.24,
      0.17,
      category === 'BEARISH' ? 3200 : 900,
      category === 'BEARISH' ? 950 : 3800,
      0,
      'HIGH',
      'bandpass',
      category === 'BEARISH' ? -0.14 : 0.14
    );
    const lockNotes: MusicalNoteStep[] =
      category === 'BULLISH'
        ? [
            { freq: 783.99, offset: 0.04, duration: 0.08 }, // G5
            { freq: 1174.66, offset: 0.12, duration: 0.09 }, // D6
            { freq: 1567.98, offset: 0.21, duration: 0.11 }, // G6
            { freq: 2093.0, offset: 0.32, duration: 0.28, velocity: 1.15 }, // C7 lock!
          ]
        : category === 'BEARISH'
          ? [
              { freq: 1318.51, offset: 0.04, duration: 0.08 }, // E6
              { freq: 987.77, offset: 0.12, duration: 0.09 }, // B5
              { freq: 783.99, offset: 0.21, duration: 0.11 }, // G5
              { freq: 659.25, offset: 0.32, duration: 0.28, velocity: 1.12 }, // E5 lock!
            ]
          : [
              { freq: 880.0, offset: 0.04, duration: 0.08 }, // A5
              { freq: 1318.51, offset: 0.12, duration: 0.09 }, // E6
              { freq: 1046.5, offset: 0.21, duration: 0.11 }, // C6
              { freq: 1760.0, offset: 0.32, duration: 0.28, velocity: 1.14 }, // A6 lock!
            ];
    this.playCelestaPhrase(
      lockNotes,
      0.19,
      0,
      'HIGH',
      category === 'BEARISH' ? -0.16 : 0.16,
      2.5,
      1.65
    );
    this.playCrystalBell(
      category === 'BULLISH' ? 1567.98 : category === 'BEARISH' ? 880.0 : 1318.51,
      0.34,
      0.18,
      0.3,
      'HIGH',
      0,
      3.0,
      1.7,
      0.085
    );
    this.playPachinkoBallClink(
      category === 'BEARISH' ? 2480 : 3440,
      0.16,
      0.32,
      'HIGH',
      category === 'BEARISH' ? -0.18 : 0.18,
      0.055
    );
  }

  /**
   * Dedicated Japanese Pachinko cues for Technical Pattern lifecycle verdicts (wrapped in `withMusicCue('HIGH')`
   * so they cut cleanly through any prior music cue and NEVER get starved by concurrent trades/breakouts):
   * - `SUCCESS`: Iconic `キュイン！` flash + punchy KICK & SNARE + 4-note brass victory fanfare + sparkling celesta + 6-ball silver cascade + `JACKPOT_GOLD` Fever (1800ms, spotlight 0.65)
   * - `FAILED`: High-passed glass/shield shatter burst + clattering FM shards + descending glitch-synth dive + warning siren + deep sub-thud + `BEAR_ALARM` Fever (1800ms, spotlight 0.65)
   */
  public playPatternOutcome(
    outcome: 'SUCCESS' | 'FAILED',
    category: TechnicalPatternCategory = 'NEUTRAL'
  ): void {
    if (outcome === 'SUCCESS') {
      this.triggerFeverAtmosphere('JACKPOT_GOLD', 1800, 148, 0.65);
      if (!this.canPlaySound('patternOutcome')) return;

      const pan = category === 'BEARISH' ? -0.12 : 0.14;
      const pitchMult = category === 'BEARISH' ? 0.98 : 1.06;
      const brassFanfare: MusicalNoteStep[] =
        category === 'BEARISH'
          ? [
              { freq: 587.33, offset: 0.04, duration: 0.14 }, // D5
              { freq: 739.99, offset: 0.18, duration: 0.14 }, // F#5
              { freq: 880.0, offset: 0.32, duration: 0.16 }, // A5
              { freq: 1174.66, offset: 0.48, duration: 0.48, velocity: 1.18 }, // D6
            ]
          : category === 'NEUTRAL'
            ? [
                { freq: 493.88, offset: 0.04, duration: 0.14 }, // B4
                { freq: 659.25, offset: 0.18, duration: 0.14 }, // E5
                { freq: 783.99, offset: 0.32, duration: 0.16 }, // G5
                { freq: 987.77, offset: 0.48, duration: 0.48, velocity: 1.16 }, // B5
              ]
            : [
                { freq: 523.25, offset: 0.04, duration: 0.14 }, // C5
                { freq: 659.25, offset: 0.18, duration: 0.14 }, // E5
                { freq: 783.99, offset: 0.32, duration: 0.16 }, // G5
                { freq: 1046.5, offset: 0.48, duration: 0.48, velocity: 1.18 }, // C6
              ];

      this.withMusicCue('HIGH', () => {
        // 1. Iconic Pachinko `キュイン！` pitch-whip flash
        this.playKyuinFlash(0, 'HIGH', pan, 0.32, pitchMult);
        // 2. Crisp arcade KICK + SNARE punch locking the celebration hit
        this.playArcadeDrumHit('KICK', 0.34, 0.02, 'HIGH', 0);
        this.playArcadeDrumHit('SNARE', 0.22, 0.18, 'HIGH', 0);
        // 3. Punchy triumphant 4-note brass/synth victory fanfare
        this.playPachinkoSynthLead(brassFanfare, 0.24, 0, 'HIGH', pan, 5600);
        // 4. Sparkling victory celesta arpeggio crown
        this.playCelestaPhrase(
          [
            { freq: 1046.5, offset: 0.06, duration: 0.1 }, // C6
            { freq: 1318.51, offset: 0.16, duration: 0.1 }, // E6
            { freq: 1567.98, offset: 0.28, duration: 0.12 }, // G6
            { freq: 2093.0, offset: 0.48, duration: 0.44, velocity: 1.18 }, // C7
          ],
          0.19,
          0,
          'HIGH',
          -pan,
          2.0,
          1.65
        );
        // 5. 6-ball silver steel cascade (`ジャラジャラ！`)
        this.playBallCascade(6, 0.52, 0.2, 0.12, 'HIGH', pan, false);
      });
      return;
    }

    // FAILED: Shatter crack + clattering FM shards + descending glitch-synth dive + warning siren + deep sub-thud
    this.triggerFeverAtmosphere('BEAR_ALARM', 1800, 140, 0.65);
    if (!this.canPlaySound('patternOutcome')) return;

    const failDiveNotes: MusicalNoteStep[] =
      category === 'BEARISH'
        ? [
            { freq: 698.46, offset: 0.03, duration: 0.13 }, // F5
            { freq: 622.25, offset: 0.16, duration: 0.13 }, // Eb5
            { freq: 523.25, offset: 0.29, duration: 0.15 }, // C5
            { freq: 392.0, offset: 0.44, duration: 0.38, velocity: 1.14 }, // G4
          ]
        : [
            { freq: 739.99, offset: 0.03, duration: 0.13 }, // F#5
            { freq: 659.25, offset: 0.16, duration: 0.13 }, // E5
            { freq: 554.37, offset: 0.29, duration: 0.15 }, // C#5
            { freq: 415.3, offset: 0.44, duration: 0.38, velocity: 1.14 }, // Ab4
          ];

    this.withMusicCue('HIGH', () => {
      // 1. High-passed metallic glass/shield shatter noise burst
      this.playNoiseSweep(0.28, 0.28, 6200, 1800, 0, 'HIGH', 'highpass', -0.1);
      // 2. Clattering shattered glass shards (inharmonic 3.73x FM metallic scatter)
      this.playCelestaPhrase(
        [
          { freq: 4180, offset: 0.01, duration: 0.055, velocity: 1.15 },
          { freq: 3520, offset: 0.065, duration: 0.055, velocity: 1.05 },
          { freq: 2940, offset: 0.12, duration: 0.06, velocity: 0.98 },
          { freq: 3860, offset: 0.175, duration: 0.055, velocity: 0.92 },
          { freq: 2380, offset: 0.235, duration: 0.07, velocity: 0.85 },
          { freq: 1790, offset: 0.305, duration: 0.1, velocity: 0.78 },
        ],
        0.2,
        0,
        'HIGH',
        0.16,
        3.73,
        2.15
      );
      // 3. Descending glitch-synth trombone / warning dive (lowpass-filtered detuned sawtooth)
      this.playPachinkoSynthLead(failDiveNotes, 0.24, 0, 'HIGH', -0.16, 2600);
      // 4. Dramatic warning siren dive accent
      this.playWarningSiren(1, 0.36, 0.22, 0.06, 'HIGH', -0.18);
      // 5. Deep sub-thud impact
      this.playSubPunch(135, 36, 0.44, 0.36, 0.01, 'HIGH');
    });
  }

  public playPatternBreakout(side?: PositionSide): void {
    if (!this.canPlaySound('patternBreakout')) return;
    // Bright arcade confirmation arpeggio + metallic ping (HIGH priority so trades never drop it)
    const isShort = side === 'SHORT';
    this.playCelestaPhrase(
      isShort
        ? [
            { freq: 783.99, offset: 0, duration: 0.1 }, // G5
            { freq: 659.25, offset: 0.07, duration: 0.1 }, // E5
            { freq: 523.25, offset: 0.14, duration: 0.24, velocity: 1.1 }, // C5
          ]
        : [
            { freq: 1046.5, offset: 0, duration: 0.1 }, // C6
            { freq: 1318.51, offset: 0.07, duration: 0.1 }, // E6
            { freq: 1567.98, offset: 0.14, duration: 0.1 }, // G6
            { freq: 2093.0, offset: 0.21, duration: 0.26, velocity: 1.15 }, // C7
          ],
      0.2,
      0,
      'HIGH',
      isShort ? -0.16 : 0.16,
      2.0,
      1.6
    );
    this.playPachinkoBallClink(isShort ? 2400 : 3520, 0.18, 0.05, 'HIGH', isShort ? -0.2 : 0.2, 0.06);
  }

  /**
   * Pin-Bar Needle Stab (`插针刺破 · 子弹时间 + 针尖穿刺 + 多层玻璃碎裂`, `HIGH`):
   * - Layer 1 (Bullet-Time Slow-Mo Time-Warp): deep warm sine/triangle pitch-dive bass drop (`160Hz -> 44Hz` / 420ms)
   * - Layer 2 (Razor Needle Pierce): directional metallic sweep (`DOWN`: `1680 -> 420Hz`, pan `< 0`; `UP`: `520 -> 2180Hz`, pan `> 0`) + transient ping
   * - Layer 3 (Multi-Layered Crystal Glass Shatter): crisp 38ms impact crack (`6200 -> 2450Hz` bandpass noise)
   *   + 8 staggered high-Q resonant crystal glass shard tinkles (`2760–6240Hz`, offsets `26ms..322ms`, stereo spread)
   */
  public playNeedleStab(dir: 'UP' | 'DOWN' = 'DOWN'): void {
    if (!this.canPlaySound('needleStab')) return;
    const isUp = dir === 'UP';
    const pan = isUp ? 0.18 : -0.18;

    // Layer 1: Bullet-Time Slow-Mo Time-Warp (centered warm sine + LP triangle dive 160Hz -> 44Hz)
    this.playSlowMoTimeWarp(160, 44, 0.42, 0.48, 0.29, 0, 'HIGH', 0);

    // Layer 2: Razor Needle Pierce directional FM sweep + metallic needle-tip transient ping
    this.playMetallicPitchWhip(
      isUp ? 520 : 1680,
      isUp ? 2180 : 420,
      0.13,
      0.2,
      0.22,
      0,
      'HIGH',
      pan,
      2.76,
      1.65
    );
    this.playPachinkoBallClink(
      isUp ? 3760 : 2420,
      0.16,
      0.012,
      'HIGH',
      isUp ? 0.22 : -0.22,
      0.055
    );

    // Layer 3A: Crisp glass-fracture impact crack (bandpass noise burst across 2450–6200Hz, 38ms)
    this.playNoiseSweep(
      0.038,
      0.26,
      6200,
      2450,
      0.01,
      'HIGH',
      'bandpass',
      isUp ? 0.12 : -0.12,
      1.8
    );

    // Layer 3B: 8 staggered glittering crystal glass shard tinkles split across 2 interleaved
    // stereo-spread high-Q resonant voices (triangle 3.17x + sine 3.73x inharmonic glass partials)
    this.playCrystalShardStreamVoice(
      isUp
        ? [
            { offset: 0.026, freq: 3180, duration: 0.048, vel: 1.15 },
            { offset: 0.078, freq: 4860, duration: 0.072, vel: 1.02 },
            { offset: 0.156, freq: 5940, duration: 0.095, vel: 0.88 },
            { offset: 0.258, freq: 3620, duration: 0.115, vel: 0.72 },
          ]
        : [
            { offset: 0.026, freq: 5840, duration: 0.048, vel: 1.15 },
            { offset: 0.078, freq: 3420, duration: 0.072, vel: 1.02 },
            { offset: 0.156, freq: 4720, duration: 0.095, vel: 0.88 },
            { offset: 0.258, freq: 2760, duration: 0.115, vel: 0.72 },
          ],
      0.21,
      0,
      'HIGH',
      isUp ? 0.09 : -0.09,
      'triangle',
      3.17,
      1.92,
      9.0
    );
    this.playCrystalShardStreamVoice(
      isUp
        ? [
            { offset: 0.048, freq: 4120, duration: 0.06, vel: 1.1 },
            { offset: 0.114, freq: 6240, duration: 0.082, vel: 0.96 },
            { offset: 0.206, freq: 2890, duration: 0.105, vel: 0.82 },
            { offset: 0.322, freq: 5280, duration: 0.125, vel: 0.64 },
          ]
        : [
            { offset: 0.048, freq: 4380, duration: 0.06, vel: 1.1 },
            { offset: 0.114, freq: 6120, duration: 0.082, vel: 0.96 },
            { offset: 0.206, freq: 3080, duration: 0.105, vel: 0.82 },
            { offset: 0.322, freq: 5140, duration: 0.125, vel: 0.64 },
          ],
      0.19,
      0,
      'HIGH',
      isUp ? 0.34 : -0.34,
      'sine',
      3.73,
      2.05,
      8.0
    );
  }

  /**
   * Pin-Bar Needle Snap-Back (`针尖反抽弹回 · 弹性回卷 + 碎晶归位 + 清脆铃音`, `HIGH`):
   * - Quick reverse-whoosh / elastic time-resume cue exiting slow-mo
   * - `UP` (recoil up from lower needle): `480 -> 1960Hz` spring + bright `E6` crystal bell + ascending crystal settle
   * - `DOWN` (recoil down from upper needle): `1960 -> 480Hz` spring + `E5` glass-settle chime + cooling crystal dust
   */
  public playNeedleSnapback(dir: 'UP' | 'DOWN' = 'UP'): void {
    if (!this.canPlaySound('needleSnapback')) return;
    const isUp = dir === 'UP';
    const pan = isUp ? 0.18 : -0.18;

    // 1. Elastic time-resume reverse-whoosh (swells sharply into the snapback chime!)
    this.playNoiseSweep(
      0.105,
      0.18,
      isUp ? 420 : 620,
      isUp ? 3600 : 2600,
      0,
      'HIGH',
      'bandpass',
      isUp ? 0.1 : -0.1,
      1.6,
      true
    );

    // 2. Directional elastic spring whip-back
    this.playMetallicPitchWhip(
      isUp ? 480 : 1960,
      isUp ? 1960 : 480,
      0.095,
      0.22,
      0.23,
      0,
      'HIGH',
      pan,
      2.0,
      1.45,
      isUp ? 1318.51 : 659.25
    );

    // 3. Crisp metallic transient ping + bright E6 / glass-settle E5 bell
    this.playPachinkoBallClink(
      isUp ? 3960 : 2380,
      0.16,
      0.055,
      'HIGH',
      isUp ? 0.22 : -0.22,
      0.06
    );
    this.playCrystalBell(
      isUp ? 1318.51 : 659.25,
      0.28,
      0.17,
      0.075,
      'HIGH',
      isUp ? 0.14 : -0.14,
      2.5,
      1.55,
      0.085
    );

    // 4. Tiny shimmering shard-settle crystal droplets
    this.playCrystalShardStreamVoice(
      isUp
        ? [
            { offset: 0.095, freq: 3840, duration: 0.044, vel: 0.78 },
            { offset: 0.145, freq: 4680, duration: 0.054, vel: 0.6 },
            { offset: 0.205, freq: 5420, duration: 0.064, vel: 0.44 },
            { offset: 0.275, freq: 6160, duration: 0.085, vel: 0.3 },
          ]
        : [
            { offset: 0.095, freq: 5120, duration: 0.044, vel: 0.78 },
            { offset: 0.145, freq: 4340, duration: 0.054, vel: 0.6 },
            { offset: 0.205, freq: 3560, duration: 0.064, vel: 0.44 },
            { offset: 0.275, freq: 2880, duration: 0.085, vel: 0.3 },
          ],
      0.145,
      0,
      'HIGH',
      isUp ? 0.28 : -0.28,
      'sine',
      2.76,
      1.55,
      7.5
    );
  }

  /**
   * Choreographed Settlement Podium & Winners Celebration Cinema SFX (`HIGH`, zero raw sawtooth/square):
   * - `FANFARE_START`: grand celebratory Pachinko brassy triangle/sine victory swell + warm sub impact
   * - `PODIUM_23_REVEAL`: twin rising silver/bronze chime bounce (`E5 -> G5 -> B5`)
   * - `MVP_CROWN_BURST`: royal crown burst chord (`C5+E5+G5+C6+E6`) + shimmering coin/starburst sparkle cascade
   * - `WINNERS_WALL_SHIMMER`: glittering harp/glockenspiel arpeggio celebrating all winning viewers
   * - `SCORE_TICK`: crisp 18ms mechanical score odometer tick (20ms micro-cooldown)
   */
  public playSettlementCinemaCue(cue: SettlementCinemaAudioCue): void {
    switch (cue) {
      case 'FANFARE_START': {
        if (!this.canPlayMicroCue('settlement:FANFARE_START', 120)) return;
        // 1. Warm celebratory sub impact (centered)
        this.playSlowMoTimeWarp(125, 48, 0.24, 0.42, 0.3, 0, 'HIGH', 0);
        // 2. Grand Pachinko brassy triangle/sine victory swell (C5 + G5 + C6 + E6)
        this.playHarmonicChordBurst(
          [523.25, 783.99, 1046.5, 1318.51],
          0.56,
          0.22,
          0,
          'HIGH',
          0.08,
          4400,
          0.048
        );
        // 3. Golden C6 bell halo crowning the swell
        this.playCrystalBell(1046.5, 0.54, 0.14, 0.06, 'HIGH', -0.08, 2.0, 1.35, 0.14);
        break;
      }
      case 'PODIUM_23_REVEAL': {
        if (!this.canPlayMicroCue('settlement:PODIUM_23_REVEAL', 100)) return;
        const bounceNotes: MusicalNoteStep[] = [
          { freq: 659.25, offset: 0, duration: 0.095, velocity: 0.96 }, // E5
          { freq: 783.99, offset: 0.075, duration: 0.095, velocity: 1.06 }, // G5
          { freq: 987.77, offset: 0.15, duration: 0.24, velocity: 1.18 }, // B5
        ];
        // Twin stereo silver/bronze chime bounce (bronze left -> silver right)
        this.playCelestaPhrase(bounceNotes, 0.16, 0, 'HIGH', -0.15, 2.0, 1.45);
        this.playCelestaPhrase(bounceNotes, 0.15, 0.045, 'HIGH', 0.16, 2.76, 1.55);
        break;
      }
      case 'MVP_CROWN_BURST': {
        if (!this.canPlayMicroCue('settlement:MVP_CROWN_BURST', 120)) return;
        // 1. Royal crown impact sub kick
        this.playSubPunch(152, 50, 0.28, 0.3, 0, 'HIGH');
        // 2. Triumphant golden royal crown burst chord (C5 + E5 + G5 + C6 + E6)
        this.playHarmonicChordBurst(
          [523.25, 659.25, 783.99, 1046.5, 1318.51],
          0.68,
          0.24,
          0,
          'HIGH',
          0.06,
          6200,
          0.01
        );
        // 3. Golden Kyuin crown flash
        this.playKyuinFlash(0, 'HIGH', 0.12, 0.2, 1.06);
        // 4. Shimmering silver/gold coin cascade
        this.playBallCascade(8, 0.62, 0.145, 0.08, 'HIGH', -0.16, false);
        // 5. Starburst crystal sparkle cascade
        this.playCrystalShardStreamVoice(
          [
            { offset: 0.06, freq: 2093.0, duration: 0.075, vel: 1.0 }, // C7
            { offset: 0.14, freq: 2637.02, duration: 0.085, vel: 1.08 }, // E7
            { offset: 0.22, freq: 3135.96, duration: 0.095, vel: 1.14 }, // G7
            { offset: 0.31, freq: 4186.01, duration: 0.115, vel: 1.16 }, // C8
            { offset: 0.42, freq: 3135.96, duration: 0.12, vel: 0.92 }, // G7
            { offset: 0.54, freq: 2637.02, duration: 0.16, vel: 0.78 }, // E7
          ],
          0.165,
          0,
          'HIGH',
          0.22,
          'sine',
          2.0,
          1.3,
          3.8
        );
        break;
      }
      case 'WINNERS_WALL_SHIMMER': {
        if (!this.canPlayMicroCue('settlement:WINNERS_WALL_SHIMMER', 120)) return;
        // 1. Glittering ascending harp arpeggio
        this.playCelestaPhrase(
          [
            { freq: 523.25, offset: 0, duration: 0.08, velocity: 0.86 }, // C5
            { freq: 587.33, offset: 0.042, duration: 0.08, velocity: 0.9 }, // D5
            { freq: 659.25, offset: 0.084, duration: 0.085, velocity: 0.95 }, // E5
            { freq: 783.99, offset: 0.126, duration: 0.09, velocity: 1.0 }, // G5
            { freq: 880.0, offset: 0.168, duration: 0.09, velocity: 1.04 }, // A5
            { freq: 1046.5, offset: 0.21, duration: 0.1, velocity: 1.08 }, // C6
            { freq: 1174.66, offset: 0.252, duration: 0.11, velocity: 1.12 }, // D6
            { freq: 1318.51, offset: 0.294, duration: 0.13, velocity: 1.15 }, // E6
            { freq: 1567.98, offset: 0.34, duration: 0.28, velocity: 1.18 }, // G6
          ],
          0.155,
          0,
          'HIGH',
          -0.16,
          2.0,
          1.35
        );
        // 2. High glockenspiel shimmer cascade
        this.playCrystalShardStreamVoice(
          [
            { offset: 0.06, freq: 1567.98, duration: 0.075, vel: 0.88 }, // G6
            { offset: 0.13, freq: 1975.53, duration: 0.08, vel: 0.96 }, // B6
            { offset: 0.2, freq: 2349.32, duration: 0.085, vel: 1.04 }, // D7
            { offset: 0.28, freq: 3135.96, duration: 0.095, vel: 1.1 }, // G7
            { offset: 0.36, freq: 3951.07, duration: 0.11, vel: 1.06 }, // B7
            { offset: 0.46, freq: 3135.96, duration: 0.18, vel: 0.84 }, // G7
          ],
          0.145,
          0,
          'HIGH',
          0.2,
          'sine',
          2.76,
          1.2,
          4.2
        );
        break;
      }
      case 'SCORE_TICK': {
        if (!this.canPlayMicroCue('settlement:SCORE_TICK', SETTLEMENT_SCORE_TICK_COOLDOWN_MS)) return;
        const freq = SCORE_TICK_FREQS[this.scoreTickStepIndex % SCORE_TICK_FREQS.length];
        this.scoreTickStepIndex = (this.scoreTickStepIndex + 1) % SCORE_TICK_FREQS.length;
        this.playMicroSynthTick(freq, freq * 0.78, 0.018, 0.12, 'HIGH', 0.06, 'triangle', 2.76, 1.15);
        break;
      }
    }
  }

  /**
   * Cinematic New-Round / New-Track Launch Bootloader SFX (`HIGH`, zero raw sawtooth/square):
   * - `BLACKOUT_IGNITE`: deep theater blackout bass drop (`120 -> 38Hz`) + sleek laser scan hum
   * - `KLINE_TICK`: crisp cyber-synth blip rising with `progress` (`330 -> 1320Hz`, brighter on `isUp`), 14ms micro-guard
   * - `KLINE_LOCKED`: punchy golden lock-in harmonic boom + shimmering crystal lock chime
   * - `MODULE_UNLOCK`: ascending futuristic power-on chime (`stepIndex 0..4`: `C5 -> D5 -> E5 -> G5 -> B5`) + extra low-mid gate thump on `ARENA_FLOOR`
   * - `ARENA_READY`: triumphant broadcast-live impact chord + sparkling upward flourish
   */
  public playRoundIntroCue(cue: RoundIntroAudioCue): void {
    switch (cue.kind) {
      case 'BLACKOUT_IGNITE': {
        if (!this.canPlayMicroCue('intro:BLACKOUT_IGNITE', 120)) return;
        // 1. Deep theater blackout bass drop (120Hz -> 38Hz)
        this.playSlowMoTimeWarp(120, 38, 0.38, 0.52, 0.34, 0, 'HIGH', 0);
        // 2. Sleek high-tech laser scan hum
        this.playMetallicPitchWhip(220, 880, 0.28, 0.42, 0.14, 0.04, 'HIGH', 0.12, 2.0, 1.15, 660);
        // 3. Holographic scanline air sweep
        this.playNoiseSweep(0.32, 0.12, 900, 4800, 0.03, 'HIGH', 'bandpass', -0.12, 2.6);
        break;
      }
      case 'KLINE_TICK': {
        if (!this.canPlayMicroCue('intro:KLINE_TICK', ROUND_INTRO_KLINE_TICK_COOLDOWN_MS)) return;
        const p = clamp(cue.progress, 0, 1);
        const freq = 330 * Math.pow(4, p); // Smooth exponential climb: 330Hz (p=0) -> 1320Hz (p=1)
        const gain = 0.125 + p * 0.05;
        if (cue.isUp) {
          this.playMicroSynthTick(freq, freq * 1.06, 0.042, gain, 'HIGH', 0.1, 'triangle', 2.5, 1.5);
        } else {
          this.playMicroSynthTick(freq, freq * 0.94, 0.042, gain * 0.94, 'HIGH', -0.1, 'sine', 1.5, 0.9);
        }
        break;
      }
      case 'KLINE_LOCKED': {
        if (!this.canPlayMicroCue('intro:KLINE_LOCKED', 120)) return;
        // 1. Punchy golden lock-in harmonic boom
        this.playSlowMoTimeWarp(150, 50, 0.2, 0.34, 0.32, 0, 'HIGH', 0);
        // 2. Resonant golden lock-in chord (C5 + G5 + C6)
        this.playHarmonicChordBurst([523.25, 783.99, 1046.5], 0.38, 0.18, 0, 'HIGH', 0.08, 4800, 0.008);
        // 3. Shimmering crystal lock chime
        this.playCrystalBell(1046.5, 0.42, 0.19, 0.01, 'HIGH', -0.12, 2.5, 1.65, 0.11);
        // 4. Sparkling crystal lock overtone cascade
        this.playCrystalShardStreamVoice(
          [
            { offset: 0.02, freq: 2637.02, duration: 0.075, vel: 1.05 }, // E7
            { offset: 0.08, freq: 3135.96, duration: 0.095, vel: 1.0 }, // G7
            { offset: 0.15, freq: 4186.01, duration: 0.15, vel: 0.92 }, // C8
          ],
          0.15,
          0,
          'HIGH',
          0.18,
          'sine',
          2.0,
          1.3,
          4.5
        );
        break;
      }
      case 'MODULE_UNLOCK': {
        const idx = clamp(Math.floor(cue.stepIndex), 0, ROUND_INTRO_MODULE_FREQS.length - 1);
        if (!this.canPlayMicroCue(`intro:MODULE_UNLOCK:${idx}:${cue.module}`, 60)) return;
        const freq = ROUND_INTRO_MODULE_FREQS[idx];
        const pan = ROUND_INTRO_MODULE_PANS[idx];
        // Ascending futuristic power-on chime (C5 -> D5 -> E5 -> G5 -> B5)
        this.playCrystalBell(freq, 0.26, 0.17, 0, 'HIGH', pan, 2.0, 1.45, 0.085);
        // Extra warm low-mid arena gate thump when ARENA_FLOOR powers online
        if (cue.module === 'ARENA_FLOOR') {
          this.playSubPunch(165, 72, 0.18, 0.24, 0, 'HIGH');
        }
        break;
      }
      case 'ARENA_READY': {
        if (!this.canPlayMicroCue('intro:ARENA_READY', 120)) return;
        // 1. Broadcast-live impact sub kick
        this.playSubPunch(148, 48, 0.28, 0.3, 0, 'HIGH');
        // 2. Triumphant broadcast-live impact chord (C5 + E5 + G5 + B5 + C6)
        this.playHarmonicChordBurst(
          [523.25, 659.25, 783.99, 987.77, 1046.5],
          0.56,
          0.2,
          0.01,
          'HIGH',
          0.06,
          5400,
          0.01
        );
        // 3. Sparkling upward flourish arpeggio
        this.playCelestaPhrase(
          [
            { freq: 1046.5, offset: 0.03, duration: 0.085 }, // C6
            { freq: 1318.51, offset: 0.09, duration: 0.085 }, // E6
            { freq: 1567.98, offset: 0.15, duration: 0.095 }, // G6
            { freq: 1975.53, offset: 0.22, duration: 0.105 }, // B6
            { freq: 2093.0, offset: 0.3, duration: 0.36, velocity: 1.2 }, // C7
          ],
          0.16,
          0,
          'HIGH',
          0.16,
          2.0,
          1.55
        );
        // 4. Broadcast live Kyuin sparkle
        this.playKyuinFlash(0.02, 'HIGH', -0.1, 0.18, 1.05);
        break;
      }
    }
  }

  /**
   * Arena Camp Cheer Wave (`阵营欢呼浪潮`): joyful arcade crowd wave —
   * quick 4-ball ascending/descending silver ripple + bright major/minor chord sparkle (`NORMAL`).
   */
  public playCampCheer(side: PositionSide = 'LONG'): void {
    if (!this.canPlaySound('campCheer')) return;
    const isLong = side === 'LONG';
    const pan = isLong ? 0.18 : -0.18;
    this.playBallStreamVoice(
      isLong
        ? [
            { offset: 0, freq: 2680, vel: 0.88 },
            { offset: 0.048, freq: 3180, vel: 0.96 },
            { offset: 0.096, freq: 3860, vel: 1.04 },
            { offset: 0.144, freq: 4480, vel: 1.12 },
          ]
        : [
            { offset: 0, freq: 4290, vel: 0.88 },
            { offset: 0.048, freq: 3680, vel: 0.96 },
            { offset: 0.096, freq: 3080, vel: 1.04 },
            { offset: 0.144, freq: 2520, vel: 1.12 },
          ],
      0.145,
      0,
      'NORMAL',
      pan
    );
    this.playCelestaPhrase(
      isLong
        ? [
            { freq: 1046.5, offset: 0.02, duration: 0.09 }, // C6
            { freq: 1318.51, offset: 0.07, duration: 0.09 }, // E6
            { freq: 1567.98, offset: 0.12, duration: 0.11 }, // G6
            { freq: 2093.0, offset: 0.18, duration: 0.26, velocity: 1.14 }, // C7
          ]
        : [
            { freq: 783.99, offset: 0.02, duration: 0.09 }, // G5
            { freq: 932.33, offset: 0.07, duration: 0.09 }, // Bb5
            { freq: 1174.66, offset: 0.12, duration: 0.11 }, // D6
            { freq: 1567.98, offset: 0.18, duration: 0.26, velocity: 1.12 }, // G6
          ],
      0.15,
      0,
      'NORMAL',
      isLong ? 0.22 : -0.22,
      2.0,
      1.6
    );
  }

  /**
   * Volume-Price Regime Technical Radar Alert (`🔥 放量上涨` / `⚡ 放量下跌` / `⚠️ 无量上涨`, `NORMAL`):
   * - `EXPAND_UP`: bright rising power double-chime + crisp steel ping
   * - `EXPAND_DOWN`: deep double-pulse + crisp dark radar confirmation
   * - `DRY_UP`: subtle sonar double-pip
   */
  public playVolumeSignal(kind: 'EXPAND_UP' | 'EXPAND_DOWN' | 'DRY_UP' = 'EXPAND_UP'): void {
    if (!this.canPlaySound('volumeSignal')) return;
    if (kind === 'EXPAND_UP') {
      this.playCelestaPhrase(
        [
          { freq: 1046.5, offset: 0, duration: 0.1 }, // C6
          { freq: 1567.98, offset: 0.085, duration: 0.24, velocity: 1.15 }, // G6
        ],
        0.15,
        0,
        'NORMAL',
        0.16,
        2.0,
        1.6
      );
      this.playPachinkoBallClink(3560, 0.13, 0.085, 'NORMAL', 0.2, 0.055);
      return;
    }
    if (kind === 'EXPAND_DOWN') {
      this.playBassPhrase(
        [
          { freq: 220.0, offset: 0, duration: 0.11 }, // A3
          { freq: 146.83, offset: 0.11, duration: 0.22, velocity: 1.12 }, // D3
        ],
        0.2,
        0,
        'NORMAL',
        'triangle'
      );
      this.playCelestaPhrase(
        [
          { freq: 659.25, offset: 0, duration: 0.09 }, // E5
          { freq: 440.0, offset: 0.11, duration: 0.2, velocity: 1.05 }, // A4
        ],
        0.13,
        0,
        'NORMAL',
        -0.18,
        2.5,
        1.45
      );
      return;
    }
    // DRY_UP: subtle sonar double-pip
    this.playCrystalBell(1480.0, 0.14, 0.11, 0, 'NORMAL', -0.06, 2.0, 1.15, 0.055);
    this.playCrystalBell(1480.0, 0.18, 0.11, 0.14, 'NORMAL', 0.06, 2.0, 1.15, 0.06);
  }

  public playGift(tier: GiftTier = 'MICRO', vfxStyle?: GiftVfxStyle): void {
    if (tier === 'LARGE') {
      this.triggerFeverAtmosphere('BULL_FEVER', 2200, 145, 0.7);
    } else if (tier === 'WHALE' || tier === 'EPIC' || tier === 'LEGENDARY') {
      this.triggerFeverAtmosphere('JACKPOT_GOLD', 3200, 148, 0.95);
    }
    const rank = GIFT_TIER_RANK[tier] ?? 0;
    const allowUpgradeOverride = rank > this.lastGiftTierRank;
    if (!this.canPlaySound('gift', allowUpgradeOverride)) return;
    this.lastGiftTierRank = rank;

    const priority: VoicePriority = rank >= GIFT_TIER_RANK.MEDIUM ? 'HIGH' : 'NORMAL';
    switch (tier) {
      case 'MICRO':
        // 小心心: Crisp 2-ball metallic clink + sweet arcade coin ping!
        this.playBallCascade(2, 0.08, 0.12, 0, priority, 0.08, false);
        this.playCrystalBell(1318.51, 0.2, 0.125, 0.02, priority, 0.12, 2.5, 1.45, 0.07);
        break;
      case 'SMALL':
        // Sparkling 3-ball cascade + bright 2-note arcade chime
        this.playBallCascade(3, 0.14, 0.13, 0, priority, -0.06, false);
        this.playCelestaPhrase(
          [
            { freq: 1046.5, offset: 0.02, duration: 0.12 }, // C6
            { freq: 1567.98, offset: 0.1, duration: 0.24, velocity: 1.12 }, // G6
          ],
          0.135,
          0,
          priority,
          0.14,
          2.0,
          1.55
        );
        break;
      case 'MEDIUM': {
        // Classic arcade bonus fanfare + 4-ball shower
        this.playPachinkoSynthLead(
          [
            { freq: 523.25, offset: 0, duration: 0.12 }, // C5
            { freq: 659.25, offset: 0.11, duration: 0.12 }, // E5
            { freq: 783.99, offset: 0.22, duration: 0.28, velocity: 1.12 }, // G5
          ],
          0.145,
          0,
          priority,
          -0.12,
          5000
        );
        this.playCelestaPhrase(
          [
            { freq: 1046.5, offset: 0.02, duration: 0.1 }, // C6
            { freq: 1318.51, offset: 0.1, duration: 0.1 }, // E6
            { freq: 1567.98, offset: 0.18, duration: 0.12 }, // G6
            { freq: 1975.53, offset: 0.28, duration: 0.28, velocity: 1.15 }, // B6
          ],
          0.14,
          0,
          priority,
          0.16,
          2.0,
          1.6
        );
        this.playBallCascade(4, 0.28, 0.135, 0.06, priority, 0.06, false);
        break;
      }
      case 'LARGE': {
        // 跑车: Kyuin flash + 145-BPM synth-brass rush + 6-ball metallic cascade (~1.35s, withMusicCue)
        this.withMusicCue(priority, () => {
          this.playKyuinFlash(0, priority, 0, 0.24, 1.02);
          this.playBassPhrase(
            [
              { freq: 130.81, offset: 0.04, duration: 0.18 }, // C3
              { freq: 164.81, offset: 0.24, duration: 0.18 }, // E3
              { freq: 196.0, offset: 0.44, duration: 0.2 }, // G3
              { freq: 261.63, offset: 0.66, duration: 0.64, velocity: 1.12 }, // C4
            ],
            0.2,
            0,
            priority,
            'triangle'
          );
          this.playPachinkoSynthLead(
            [
              { freq: 523.25, offset: 0.04, duration: 0.18 }, // C5
              { freq: 659.25, offset: 0.24, duration: 0.18 }, // E5
              { freq: 783.99, offset: 0.44, duration: 0.2 }, // G5
              { freq: 1046.5, offset: 0.66, duration: 0.64, velocity: 1.16 }, // C6
            ],
            0.165,
            0,
            priority,
            -0.15,
            5400
          );
          this.playCelestaPhrase(
            [
              { freq: 1046.5, offset: 0.06, duration: 0.1 }, // C6
              { freq: 1318.51, offset: 0.18, duration: 0.1 }, // E6
              { freq: 1567.98, offset: 0.3, duration: 0.12 }, // G6
              { freq: 1975.53, offset: 0.46, duration: 0.14 }, // B6
              { freq: 2093.0, offset: 0.66, duration: 0.64, velocity: 1.18 }, // C7
            ],
            0.145,
            0,
            priority,
            0.18,
            2.0,
            1.65
          );
          this.playBallCascade(6, 0.72, 0.14, 0.14, priority, 0, false);
          if (vfxStyle === 'SPORTS_CAR') {
            this.playNoiseSweep(0.34, 0.12, 520, 4600, 0.04, priority, 'bandpass', 0.1);
          }
        });
        break;
      }
      case 'WHALE': {
        // 火箭 / 巨浪: Kyuin flash + 145-BPM drum groove + blazing arcade synth-brass + sparkling 16th-note arps + 8-ball silver cascade (~1.85s)
        this.withMusicCue(priority, () => {
          this.playKyuinFlash(0, priority, 0, 0.26, 1.04);
          this.playArcadeDrumGroove(buildFeverDrumPattern(4, BEAT_145, true), 0.3, 0.06, priority);
          this.playBassPhrase(
            [
              { freq: 130.81, offset: 0.06, duration: 0.24 }, // C3
              { freq: 174.61, offset: 0.34, duration: 0.24 }, // F3
              { freq: 196.0, offset: 0.62, duration: 0.24 }, // G3
              { freq: 220.0, offset: 0.9, duration: 0.24 }, // A3
              { freq: 130.81, offset: 1.18, duration: 0.64, velocity: 1.15 }, // C3
            ],
            0.21,
            0,
            priority,
            'triangle'
          );
          this.playPachinkoSynthLead(
            [
              { freq: 523.25, offset: 0.06, duration: 0.22 }, // C5
              { freq: 698.46, offset: 0.34, duration: 0.22 }, // F5
              { freq: 783.99, offset: 0.62, duration: 0.22 }, // G5
              { freq: 880.0, offset: 0.9, duration: 0.22 }, // A5
              { freq: 1046.5, offset: 1.18, duration: 0.64, velocity: 1.18 }, // C6
            ],
            0.17,
            0,
            priority,
            -0.16,
            5600
          );
          this.playCelestaPhrase(
            [
              { freq: 1046.5, offset: 0.08, duration: 0.1 },
              { freq: 1318.51, offset: 0.2, duration: 0.1 },
              { freq: 1567.98, offset: 0.34, duration: 0.1 },
              { freq: 1760.0, offset: 0.48, duration: 0.1 },
              { freq: 1975.53, offset: 0.64, duration: 0.12 },
              { freq: 1567.98, offset: 0.8, duration: 0.12 },
              { freq: 1975.53, offset: 0.96, duration: 0.14 },
              { freq: 2093.0, offset: 1.18, duration: 0.64, velocity: 1.2 },
            ],
            0.15,
            0,
            priority,
            0.18,
            2.0,
            1.7
          );
          this.playBallCascade(8, 1.05, 0.145, 0.18, priority, 0, true);
        });
        break;
      }
      case 'EPIC': {
        // Double Kyuin + 145-BPM Fever groove + blazing dual synth-brass + rapid 16th-note arps + 8-ball stereo cascade (~2.25s)
        this.withMusicCue(priority, () => {
          this.playKyuinFlash(0, priority, -0.14, 0.26, 1.0);
          this.playKyuinFlash(0.28, priority, 0.14, 0.26, 1.12);
          this.playArcadeDrumGroove(buildFeverDrumPattern(5, BEAT_145, true), 0.31, 0.08, priority);
          this.playBassPhrase(
            [
              { freq: 130.81, offset: 0.08, duration: 0.24 }, // C3
              { freq: 146.83, offset: 0.36, duration: 0.24 }, // D3
              { freq: 164.81, offset: 0.64, duration: 0.24 }, // E3
              { freq: 174.61, offset: 0.92, duration: 0.24 }, // F3
              { freq: 196.0, offset: 1.2, duration: 0.26 }, // G3
              { freq: 130.81, offset: 1.5, duration: 0.72, velocity: 1.18 }, // C3
            ],
            0.22,
            0,
            priority,
            'triangle'
          );
          this.playPachinkoSynthLead(
            [
              { freq: 523.25, offset: 0.08, duration: 0.22 }, // C5
              { freq: 659.25, offset: 0.36, duration: 0.22 }, // E5
              { freq: 698.46, offset: 0.64, duration: 0.22 }, // F5
              { freq: 783.99, offset: 0.92, duration: 0.22 }, // G5
              { freq: 880.0, offset: 1.2, duration: 0.24 }, // A5
              { freq: 1046.5, offset: 1.5, duration: 0.72, velocity: 1.2 }, // C6
            ],
            0.175,
            0,
            priority,
            -0.18,
            5700
          );
          this.playCelestaPhrase(
            [
              { freq: 1046.5, offset: 0.1, duration: 0.1 },
              { freq: 1318.51, offset: 0.22, duration: 0.1 },
              { freq: 1567.98, offset: 0.34, duration: 0.1 },
              { freq: 1318.51, offset: 0.48, duration: 0.1 },
              { freq: 1760.0, offset: 0.64, duration: 0.12 },
              { freq: 1567.98, offset: 0.8, duration: 0.12 },
              { freq: 1975.53, offset: 0.96, duration: 0.12 },
              { freq: 1567.98, offset: 1.14, duration: 0.12 },
              { freq: 1975.53, offset: 1.32, duration: 0.14 },
              { freq: 2093.0, offset: 1.52, duration: 0.7, velocity: 1.22 },
            ],
            0.15,
            0,
            priority,
            0.2,
            2.0,
            1.75
          );
          this.playBallCascade(8, 1.3, 0.15, 0.32, priority, 0, true);
        });
        break;
      }
      case 'LEGENDARY': {
        // 嘉年华: FULL PACHINKO `大当たり FEVER JACKPOT!` (~2.95s):
        // Double Kyuin -> 145-BPM Kick/Snare/HiHat groove + pumping bass + blazing dual Japanese synth-brass + rapid 16th-note chiptune arps + 10-ball stereo silver cascade!
        this.withMusicCue(priority, () => {
          this.playKyuinFlash(0, priority, -0.18, 0.28, 1.0);
          this.playKyuinFlash(0.32, priority, 0.18, 0.28, 1.14);
          this.playArcadeDrumGroove(buildFeverDrumPattern(7, BEAT_145, true), 0.32, 0.08, priority);
          this.playBassPhrase(
            [
              { freq: 130.81, offset: 0.08, duration: 0.28 }, // C3
              { freq: 196.0, offset: 0.4, duration: 0.28 }, // G3
              { freq: 220.0, offset: 0.72, duration: 0.28 }, // A3
              { freq: 174.61, offset: 1.04, duration: 0.28 }, // F3
              { freq: 196.0, offset: 1.36, duration: 0.28 }, // G3
              { freq: 164.81, offset: 1.68, duration: 0.28 }, // E3
              { freq: 196.0, offset: 2.0, duration: 0.24 }, // G3
              { freq: 130.81, offset: 2.26, duration: 0.68, velocity: 1.22 }, // C3
            ],
            0.23,
            0,
            priority,
            'triangle'
          );
          this.playPachinkoSynthLead(
            [
              { freq: 523.25, offset: 0.08, duration: 0.28 }, // C5
              { freq: 659.25, offset: 0.4, duration: 0.28 }, // E5
              { freq: 783.99, offset: 0.72, duration: 0.28 }, // G5
              { freq: 698.46, offset: 1.04, duration: 0.28 }, // F5
              { freq: 783.99, offset: 1.36, duration: 0.28 }, // G5
              { freq: 880.0, offset: 1.68, duration: 0.28 }, // A5
              { freq: 987.77, offset: 2.0, duration: 0.24 }, // B5
              { freq: 1046.5, offset: 2.26, duration: 0.68, velocity: 1.24 }, // C6
            ],
            0.18,
            0,
            priority,
            -0.2,
            5900
          );
          this.playPachinkoSynthLead(
            [
              { freq: 783.99, offset: 0.1, duration: 0.56 }, // G5 harmony
              { freq: 880.0, offset: 0.72, duration: 0.56 }, // A5
              { freq: 987.77, offset: 1.36, duration: 0.56 }, // B5
              { freq: 1318.51, offset: 2.26, duration: 0.68, velocity: 1.15 }, // E6
            ],
            0.135,
            0,
            priority,
            0.2,
            5600
          );
          this.playCelestaPhrase(
            [
              { freq: 1046.5, offset: 0.1, duration: 0.09 },
              { freq: 1318.51, offset: 0.21, duration: 0.09 },
              { freq: 1567.98, offset: 0.32, duration: 0.09 },
              { freq: 1318.51, offset: 0.44, duration: 0.09 },
              { freq: 1567.98, offset: 0.56, duration: 0.09 },
              { freq: 1760.0, offset: 0.72, duration: 0.11 },
              { freq: 1567.98, offset: 0.88, duration: 0.11 },
              { freq: 1760.0, offset: 1.04, duration: 0.11 },
              { freq: 1975.53, offset: 1.2, duration: 0.11 },
              { freq: 1567.98, offset: 1.36, duration: 0.11 },
              { freq: 1975.53, offset: 1.52, duration: 0.11 },
              { freq: 1760.0, offset: 1.68, duration: 0.12 },
              { freq: 1975.53, offset: 1.86, duration: 0.12 },
              { freq: 2093.0, offset: 2.04, duration: 0.16 },
              { freq: 2637.02, offset: 2.26, duration: 0.68, velocity: 1.25 },
            ],
            0.155,
            0,
            priority,
            0.14,
            2.0,
            1.78
          );
          this.playBallCascade(10, 1.85, 0.155, 0.36, priority, 0, true);
        });
        break;
      }
    }
  }

  /**
   * Crisp arcade "START / READY GO!" energetic upbeat opening jingle when a round enters TRADING.
   * Automatically offsets by 0.24s if an opening bell just rang so bell + chord never clash.
   */
  public playRoundOpenMusic(): void {
    this.triggerFeverAtmosphere('BULL_FEVER', 2200, 148, 0.65);
    if (!this.canPlaySound('roundOpenMusic')) return;
    const pickup = this.getBellPickupDelaySec(0.24);
    this.withMusicCue('HIGH', () => {
      this.playArcadeDrumGroove(buildFeverDrumPattern(4, BEAT_145, false), 0.28, pickup, 'HIGH');
      this.playBassPhrase(
        [
          { freq: 130.81, offset: 0, duration: 0.18 }, // C3
          { freq: 196.0, offset: 0.2, duration: 0.18 }, // G3
          { freq: 174.61, offset: 0.4, duration: 0.18 }, // F3
          { freq: 196.0, offset: 0.6, duration: 0.22 }, // G3
          { freq: 130.81, offset: 0.86, duration: 0.62, velocity: 1.14 }, // C3
        ],
        0.2,
        pickup,
        'HIGH',
        'triangle'
      );
      this.playPachinkoSynthLead(
        [
          { freq: 523.25, offset: 0.02, duration: 0.16 }, // C5
          { freq: 659.25, offset: 0.2, duration: 0.16 }, // E5
          { freq: 698.46, offset: 0.4, duration: 0.18 }, // F5
          { freq: 783.99, offset: 0.6, duration: 0.22 }, // G5
          { freq: 1046.5, offset: 0.86, duration: 0.62, velocity: 1.16 }, // C6
        ],
        0.165,
        pickup,
        'HIGH',
        -0.14,
        5400
      );
      this.playCelestaPhrase(
        [
          { freq: 1046.5, offset: 0.02, duration: 0.1 }, // C6
          { freq: 1318.51, offset: 0.16, duration: 0.1 }, // E6
          { freq: 1567.98, offset: 0.3, duration: 0.1 }, // G6
          { freq: 1760.0, offset: 0.46, duration: 0.12 }, // A6
          { freq: 1975.53, offset: 0.64, duration: 0.16 }, // B6
          { freq: 2093.0, offset: 0.86, duration: 0.62, velocity: 1.18 }, // C7
        ],
        0.145,
        pickup,
        'HIGH',
        0.16,
        2.0,
        1.65
      );
    });
  }

  /**
   * Pachinko "チャンスタイム！(Chance Time!)" upbeat slot-reel + rising brass transition for MIDDAY_EVENT.
   */
  public playMiddayShiftMusic(): void {
    if (!this.canPlaySound('middayShiftMusic')) return;
    const pickup = this.getBellPickupDelaySec(0.24);
    this.withMusicCue('HIGH', () => {
      this.playReelSpin(8, 0.068, 0.17, pickup, 'HIGH', 0);
      this.playBassPhrase(
        [
          { freq: 146.83, offset: 0, duration: 0.18 }, // D3
          { freq: 164.81, offset: 0.2, duration: 0.18 }, // E3
          { freq: 174.61, offset: 0.4, duration: 0.2 }, // F3
          { freq: 220.0, offset: 0.64, duration: 0.56, velocity: 1.14 }, // A3
        ],
        0.2,
        pickup,
        'HIGH',
        'triangle'
      );
      this.playPachinkoSynthLead(
        [
          { freq: 587.33, offset: 0.02, duration: 0.18 }, // D5
          { freq: 659.25, offset: 0.22, duration: 0.18 }, // E5
          { freq: 698.46, offset: 0.42, duration: 0.2 }, // F5
          { freq: 880.0, offset: 0.64, duration: 0.56, velocity: 1.16 }, // A5
        ],
        0.16,
        pickup,
        'HIGH',
        -0.14,
        5200
      );
      this.playCelestaPhrase(
        [
          { freq: 880.0, offset: 0.06, duration: 0.1 }, // A5
          { freq: 1174.66, offset: 0.2, duration: 0.1 }, // D6
          { freq: 1318.51, offset: 0.36, duration: 0.12 }, // E6
          { freq: 1567.98, offset: 0.52, duration: 0.12 }, // G6
          { freq: 1760.0, offset: 0.66, duration: 0.54, velocity: 1.16 }, // A6
        ],
        0.14,
        pickup,
        'HIGH',
        0.16,
        2.0,
        1.65
      );
    });
  }

  /**
   * High-adrenaline "ラストスパート！(Last Spurt Fever!)" 150-BPM driving synth + Kyuin flash for CLOSING_BELL.
   */
  public playClosingSprintMusic(): void {
    this.triggerFeverAtmosphere('JACKPOT_GOLD', 2200, 148, 0.65);
    if (!this.canPlaySound('closingSprintMusic')) return;
    const pickup = this.getBellPickupDelaySec(0.24);
    this.withMusicCue('HIGH', () => {
      this.playKyuinFlash(pickup, 'HIGH', 0, 0.25, 1.08);
      this.playArcadeDrumGroove(buildFeverDrumPattern(4, BEAT_150, true), 0.31, pickup + 0.04, 'HIGH');
      this.playBassPhrase(
        [
          { freq: 130.81, offset: 0.04, duration: 0.14 }, // C3
          { freq: 130.81, offset: 0.2, duration: 0.14 }, // C3
          { freq: 146.83, offset: 0.36, duration: 0.14 }, // D3
          { freq: 164.81, offset: 0.52, duration: 0.14 }, // E3
          { freq: 174.61, offset: 0.68, duration: 0.16 }, // F3
          { freq: 196.0, offset: 0.86, duration: 0.6, velocity: 1.18 }, // G3
        ],
        0.21,
        pickup,
        'HIGH',
        'triangle'
      );
      this.playPachinkoSynthLead(
        [
          { freq: 523.25, offset: 0.04, duration: 0.26 }, // C5
          { freq: 587.33, offset: 0.34, duration: 0.26 }, // D5
          { freq: 698.46, offset: 0.64, duration: 0.18 }, // F5
          { freq: 783.99, offset: 0.86, duration: 0.6, velocity: 1.18 }, // G5
        ],
        0.17,
        pickup,
        'HIGH',
        -0.16,
        5600
      );
      this.playCelestaPhrase(
        [
          { freq: 1046.5, offset: 0.06, duration: 0.1 }, // C6
          { freq: 1174.66, offset: 0.2, duration: 0.1 }, // D6
          { freq: 1318.51, offset: 0.34, duration: 0.1 }, // E6
          { freq: 1567.98, offset: 0.5, duration: 0.12 }, // G6
          { freq: 1760.0, offset: 0.66, duration: 0.14 }, // A6
          { freq: 1975.53, offset: 0.86, duration: 0.6, velocity: 1.2 }, // B6
        ],
        0.145,
        pickup,
        'HIGH',
        0.18,
        2.0,
        1.7
      );
    });
  }

  /**
   * Joyful Pachinko Jackpot Ending Theme (~2.65s) played when entering SETTLEMENT.
   * Automatically offsets by 0.32s if the closing gong just struck so gong + anthem never clash.
   */
  public playSettlementMusic(
    winningCamp: 'BULL' | 'BEAR' | 'DRAW' = 'BULL',
    specialAchievement?: RoundSettlementSummary['specialAchievement']
  ): void {
    const isEpicBullTheme =
      specialAchievement === 'FLOOR_TO_CEILING' || specialAchievement === 'LIMIT_UP_CLOSE';
    const isBearSettlement =
      !isEpicBullTheme &&
      (winningCamp === 'BEAR' ||
        specialAchievement === 'LIMIT_DOWN_CLOSE' ||
        specialAchievement === 'CEILING_TO_FLOOR');
    this.triggerFeverAtmosphere(
      isBearSettlement ? 'BEAR_ALARM' : 'JACKPOT_GOLD',
      2200,
      148,
      0.65
    );
    if (!this.canPlaySound('settlementMusic')) return;
    const pickup = this.getBellPickupDelaySec(0.32);
    const isEpicBull =
      specialAchievement === 'FLOOR_TO_CEILING' || specialAchievement === 'LIMIT_UP_CLOSE';
    const isBearTheme =
      winningCamp === 'BEAR' ||
      specialAchievement === 'LIMIT_DOWN_CLOSE' ||
      specialAchievement === 'CEILING_TO_FLOOR';

    this.withMusicCue('HIGH', () => {
      if (isBearTheme && !isEpicBull) {
        // Heroic dramatic A-minor Pachinko Victory Ending (~2.55s)
        this.playBassPhrase(
          [
            { freq: 110.0, offset: 0, duration: 0.32 }, // A2
            { freq: 130.81, offset: 0.34, duration: 0.28 }, // C3
            { freq: 174.61, offset: 0.64, duration: 0.36 }, // F3
            { freq: 196.0, offset: 1.02, duration: 0.36 }, // G3
            { freq: 164.81, offset: 1.4, duration: 0.28 }, // E3
            { freq: 110.0, offset: 1.7, duration: 0.82, velocity: 1.18 }, // A2
          ],
          0.22,
          pickup,
          'HIGH',
          'triangle'
        );
        this.playArcadeDrumGroove(buildFeverDrumPattern(6, BEAT_145, true), 0.29, pickup + 0.04, 'HIGH');
        this.playPachinkoSynthLead(
          [
            { freq: 440.0, offset: 0.02, duration: 0.56 }, // A4
            { freq: 698.46, offset: 0.64, duration: 0.34 }, // F5
            { freq: 783.99, offset: 1.02, duration: 0.62 }, // G5
            { freq: 880.0, offset: 1.7, duration: 0.82, velocity: 1.18 }, // A5
          ],
          0.17,
          pickup,
          'HIGH',
          -0.16,
          5000
        );
        this.playCelestaPhrase(
          [
            { freq: 880.0, offset: 0.04, duration: 0.14 }, // A5
            { freq: 987.77, offset: 0.22, duration: 0.14 }, // B5
            { freq: 1046.5, offset: 0.4, duration: 0.18 }, // C6
            { freq: 1174.66, offset: 0.64, duration: 0.2 }, // D6
            { freq: 1318.51, offset: 0.9, duration: 0.18 }, // E6
            { freq: 1567.98, offset: 1.14, duration: 0.24 }, // G6
            { freq: 1760.0, offset: 1.44, duration: 0.22 }, // A6
            { freq: 1760.0, offset: 1.72, duration: 0.8, velocity: 1.2 }, // A6
          ],
          0.15,
          pickup,
          'HIGH',
          0.18,
          2.0,
          1.68
        );
        this.playBallCascade(8, 1.4, 0.14, pickup + 0.35, 'HIGH', 0, false);
        return;
      }

      // Joyful Pachinko Jackpot Ending Theme in C-major (~2.68s)
      this.playKyuinFlash(pickup, 'HIGH', 0, 0.26, 1.04);
      this.playArcadeDrumGroove(buildFeverDrumPattern(6, BEAT_145, true), 0.3, pickup + 0.06, 'HIGH');
      this.playBassPhrase(
        [
          { freq: 130.81, offset: 0.04, duration: 0.28 }, // C3
          { freq: 196.0, offset: 0.34, duration: 0.28 }, // G3
          { freq: 174.61, offset: 0.64, duration: 0.34 }, // F3
          { freq: 196.0, offset: 1.02, duration: 0.34 }, // G3
          { freq: 220.0, offset: 1.38, duration: 0.28 }, // A3
          { freq: 196.0, offset: 1.68, duration: 0.24 }, // G3
          { freq: 130.81, offset: 1.94, duration: 0.72, velocity: 1.2 }, // C3
        ],
        0.22,
        pickup,
        'HIGH',
        'triangle'
      );
      this.playPachinkoSynthLead(
        [
          { freq: 523.25, offset: 0.04, duration: 0.54 }, // C5
          { freq: 698.46, offset: 0.64, duration: 0.34 }, // F5
          { freq: 783.99, offset: 1.02, duration: 0.34 }, // G5
          { freq: 880.0, offset: 1.38, duration: 0.5 }, // A5
          { freq: 1046.5, offset: 1.94, duration: 0.72, velocity: 1.2 }, // C6
        ],
        0.175,
        pickup,
        'HIGH',
        -0.18,
        5600
      );
      this.playCelestaPhrase(
        [
          { freq: 1046.5, offset: 0.06, duration: 0.12 }, // C6
          { freq: 1318.51, offset: 0.2, duration: 0.12 }, // E6
          { freq: 1567.98, offset: 0.36, duration: 0.2 }, // G6
          { freq: 1760.0, offset: 0.64, duration: 0.14 }, // A6
          { freq: 1567.98, offset: 0.82, duration: 0.16 }, // G6
          { freq: 1975.53, offset: 1.02, duration: 0.16 }, // B6
          { freq: 1567.98, offset: 1.22, duration: 0.16 }, // G6
          { freq: 1760.0, offset: 1.44, duration: 0.2 }, // A6
          { freq: 1975.53, offset: 1.7, duration: 0.2 }, // B6
          { freq: 2093.0, offset: 1.96, duration: 0.7, velocity: isEpicBull ? 1.25 : 1.18 }, // C7
        ],
        0.155,
        pickup,
        'HIGH',
        0.2,
        2.0,
        1.72
      );
      this.playBallCascade(10, 1.65, 0.15, pickup + 0.28, 'HIGH', 0, true);
    });
  }

  public playRoundBell(isClosing = false): void {
    if (!this.canPlaySound('roundBell')) return;
    // Bright resonant golden arcade gong / bell (4 partials: 1.0x, 2.0x, 2.76x, 4.07x)
    const fundamental = isClosing ? 293.66 : 659.25; // D4 golden closing gong / E5 bright opening bell
    const durations = isClosing ? [1.3, 0.94, 0.62, 0.38] : [1.0, 0.72, 0.48, 0.28];
    const gains = isClosing ? [0.24, 0.15, 0.1, 0.06] : [0.21, 0.13, 0.085, 0.055];
    const pans = [0, 0.12, -0.12, 0.18];

    BELL_PARTIAL_RATIOS.forEach((ratio, idx) => {
      this.playBellPartial(
        fundamental * ratio,
        durations[idx],
        gains[idx],
        idx * 0.003,
        'HIGH',
        pans[idx]
      );
    });
  }

  public playClosingTick(): void {
    if (!this.canPlaySound('closingTick')) return;
    // Crisp high-energy Pachinko countdown `ピッ！` metallic tick
    this.playPachinkoBallClink(2349.32, 0.14, 0, 'AMBIENT', 0, 0.042);
  }

  public playAutoReply(): void {
    if (!this.canPlaySound('autoReply')) return;
    // Crisp Pachinko LCD pop-up chime (B5 -> E6 bright arcade UI ding, 2 voices / 4 sine oscillators)
    this.playCrystalBell(987.77, 0.16, 0.1, 0, 'AMBIENT', -0.1, 2.0, 1.25, 0.06);
    this.playCrystalBell(1318.51, 0.22, 0.1, 0.05, 'AMBIENT', 0.1, 2.0, 1.35, 0.068);
  }

  /**
   * High-energy Japanese Pachinko focus zoom-in cue (`UP` / `DOWN`), equally loud & thrilling
   * in both directions on laptop and phone speakers (G major Kyuin sparkle for UP, E minor
   * high-voltage electric dive whip for DOWN). Pure sine/triangle/filtered-noise only.
   */
  public playSurgeZoomIn(dir: 'UP' | 'DOWN' = 'UP'): void {
    if (!this.canPlaySound('surgeZoomIn')) return;
    const isUp = dir !== 'DOWN';
    // 1. Punchy arcade focus kick (stays cleanly above 45 Hz HPF so both UP and DOWN thump vividly)
    this.playSlowMoTimeWarp(
      isUp ? 165 : 165,
      isUp ? 60 : 58,
      isUp ? 0.22 : 0.24,
      isUp ? 0.32 : 0.34,
      isUp ? 0.24 : 0.25,
      0,
      'HIGH',
      0
    );
    // 2. Crisp directional bandpass air-rush whoosh (audible 650..4800 Hz sweet spot in both dirs)
    this.playNoiseSweep(
      isUp ? 0.26 : 0.28,
      isUp ? 0.115 : 0.125,
      isUp ? 650 : 4800,
      isUp ? 4800 : 1150,
      0.01,
      'HIGH',
      'bandpass',
      isUp ? 0.08 : -0.08,
      1.4,
      isUp
    );
    // 3. Radiant arcade harmonic power chord (bright G major for UP, bright E minor for DOWN)
    this.playHarmonicChordBurst(
      isUp ? [392.0, 493.88, 587.33, 783.99] : [329.63, 493.88, 659.25, 987.77],
      isUp ? 0.32 : 0.34,
      isUp ? 0.16 : 0.17,
      0.02,
      'HIGH',
      isUp ? 0.06 : -0.06,
      isUp ? 4800 : 4600,
      0.025
    );
    // 4. Signature Japanese Pachinko excitement accent (UP Kyuin flash / DOWN clean harmonic electric dive sparkle)
    if (isUp) {
      this.playKyuinFlash(0.025, 'HIGH', 0.1, 0.22, 0.96);
    } else {
      this.playMetallicPitchWhip(
        1975.53,
        1318.51,
        0.09,
        0.28,
        0.22,
        0.025,
        'HIGH',
        -0.1,
        2.0,
        0.95,
        987.77
      );
    }
  }

  /**
   * Gentle crisp air-release swoosh as full-screen focus zoom smoothly settles back to 1.0.
   * Zero square or unfiltered sawtooth waves, full node cleanup on ended.
   */
  public playSurgeZoomOut(): void {
    if (!this.canPlaySound('surgeZoomOut')) return;
    // 1. Crisp airy bandpass release swoosh
    this.playNoiseSweep(0.3, 0.09, 2400, 620, 0, 'NORMAL', 'bandpass', 0, 1.4, false);
    // 2. Soft warm settling shimmer chime (G5)
    this.playCrystalBell(783.99, 0.22, 0.075, 0.02, 'NORMAL', 0, 2.0, 0.9, 0.055);
  }

  private createSurgeChargeVoice(
    ctx: AudioContext,
    targets: SurgeChargeComputedTargets
  ): SurgeChargeVoice | null {
    if (!this.inputBus) return null;
    if (!this.canAcquireVoice('HIGH')) return null;

    const now = ctx.currentTime;

    // Pure triangle core + sine fifth/fourth harmonic + sine sub-octave (ZERO square/sawtooth)
    const coreOsc = ctx.createOscillator();
    coreOsc.type = 'triangle';
    coreOsc.frequency.value = targets.coreFreq;
    coreOsc.frequency.setValueAtTime(targets.coreFreq, now);

    const harmOsc = ctx.createOscillator();
    harmOsc.type = 'sine';
    harmOsc.frequency.value = targets.harmFreq;
    harmOsc.frequency.setValueAtTime(targets.harmFreq, now);

    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.value = targets.subFreq;
    subOsc.frequency.setValueAtTime(targets.subFreq, now);

    // Sinusoidal LFO tremolo for energy pulse modulation
    const lfoOsc = ctx.createOscillator();
    lfoOsc.type = 'sine';
    lfoOsc.frequency.value = targets.lfoRate;
    lfoOsc.frequency.setValueAtTime(targets.lfoRate, now);

    // Looping bandpass-filtered air/shimmer layer (reuses cached noise buffer, zero GC churn)
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = this.getNoiseBuffer(ctx);
    noiseSrc.loop = true;

    const coreGain = ctx.createGain();
    coreGain.gain.value = 0.38;
    coreGain.gain.setValueAtTime(0.38, now);

    const harmGain = ctx.createGain();
    harmGain.gain.value = targets.harmGain;
    harmGain.gain.setValueAtTime(targets.harmGain, now);

    const subGain = ctx.createGain();
    subGain.gain.value = targets.subGain;
    subGain.gain.setValueAtTime(targets.subGain, now);

    const resonantFilter = ctx.createBiquadFilter();
    resonantFilter.type = 'lowpass';
    resonantFilter.frequency.value = targets.resonantCutoff;
    resonantFilter.frequency.setValueAtTime(targets.resonantCutoff, now);
    resonantFilter.Q.value = targets.resonantQ;
    resonantFilter.Q.setValueAtTime(targets.resonantQ, now);

    const shimmerFilter = ctx.createBiquadFilter();
    shimmerFilter.type = 'bandpass';
    shimmerFilter.frequency.value = targets.shimmerCutoff;
    shimmerFilter.frequency.setValueAtTime(targets.shimmerCutoff, now);
    shimmerFilter.Q.value = 1.6;
    shimmerFilter.Q.setValueAtTime(1.6, now);

    const shimmerGain = ctx.createGain();
    shimmerGain.gain.value = targets.shimmerGain;
    shimmerGain.gain.setValueAtTime(targets.shimmerGain, now);

    const lfoDepthGain = ctx.createGain();
    lfoDepthGain.gain.value = targets.lfoDepth;
    lfoDepthGain.gain.setValueAtTime(targets.lfoDepth, now);

    const pulseGain = ctx.createGain();
    pulseGain.gain.value = targets.pulseBase;
    pulseGain.gain.setValueAtTime(targets.pulseBase, now);

    const chargeMasterGain = ctx.createGain();
    chargeMasterGain.gain.value = 0.0001;
    chargeMasterGain.gain.setValueAtTime(0.0001, now);

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = targets.pan;
      panner.pan.setValueAtTime(targets.pan, now);
    }

    // Signal graph:
    // [core + harm + sub] -> resonantFilter -> pulseGain -> chargeMasterGain -> [panner] -> inputBus
    // [noiseSrc -> shimmerFilter -> shimmerGain] -> pulseGain
    // [lfoOsc -> lfoDepthGain] -> pulseGain.gain
    coreOsc.connect(coreGain);
    coreGain.connect(resonantFilter);

    harmOsc.connect(harmGain);
    harmGain.connect(resonantFilter);

    subOsc.connect(subGain);
    subGain.connect(resonantFilter);

    resonantFilter.connect(pulseGain);

    noiseSrc.connect(shimmerFilter);
    shimmerFilter.connect(shimmerGain);
    shimmerGain.connect(pulseGain);

    lfoOsc.connect(lfoDepthGain);
    lfoDepthGain.connect(pulseGain.gain);

    pulseGain.connect(chargeMasterGain);
    if (panner) {
      chargeMasterGain.connect(panner);
      panner.connect(this.inputBus);
    } else {
      chargeMasterGain.connect(this.inputBus);
    }

    this.activeVoices += 1;

    const voice: SurgeChargeVoice = {
      coreOsc,
      harmOsc,
      subOsc,
      lfoOsc,
      noiseSrc,
      coreGain,
      harmGain,
      subGain,
      resonantFilter,
      shimmerFilter,
      shimmerGain,
      lfoDepthGain,
      pulseGain,
      chargeMasterGain,
      panner,
      lastGainTarget: 0.0001,
      stopped: false,
      cleanedUp: false,
      cleanupTimer: null,
      cleanup: () => {
        if (voice.cleanedUp) return;
        voice.cleanedUp = true;
        if (voice.cleanupTimer !== null) {
          clearTimeout(voice.cleanupTimer);
          voice.cleanupTimer = null;
        }
        if (this.surgeChargeVoice === voice) {
          this.surgeChargeVoice = null;
        }
        this.stoppingSurgeChargeVoices.delete(voice);
        this.activeVoices = Math.max(0, this.activeVoices - 1);
        safeDisconnect([
          voice.coreOsc,
          voice.harmOsc,
          voice.subOsc,
          voice.lfoOsc,
          voice.noiseSrc,
          voice.coreGain,
          voice.harmGain,
          voice.subGain,
          voice.resonantFilter,
          voice.shimmerFilter,
          voice.shimmerGain,
          voice.lfoDepthGain,
          voice.pulseGain,
          voice.chargeMasterGain,
          voice.panner,
        ]);
      },
    };

    coreOsc.onended = () => {
      voice.cleanup();
    };

    try {
      coreOsc.start(now);
      harmOsc.start(now);
      subOsc.start(now);
      lfoOsc.start(now);
      noiseSrc.start(now);
      return voice;
    } catch {
      voice.cleanup();
      return null;
    }
  }

  private teardownSurgeChargeVoiceImmediately(voice: SurgeChargeVoice): void {
    if (voice.cleanupTimer !== null) {
      clearTimeout(voice.cleanupTimer);
      voice.cleanupTimer = null;
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      const now = this.ctx.currentTime;
      try {
        if (typeof voice.chargeMasterGain.gain.cancelScheduledValues === 'function') {
          voice.chargeMasterGain.gain.cancelScheduledValues(now);
        }
        voice.chargeMasterGain.gain.setValueAtTime(0.0001, now);
      } catch {
        // Ignore if context is closing
      }
    }
    if (!voice.stopped) {
      voice.stopped = true;
      for (const src of [
        voice.coreOsc,
        voice.harmOsc,
        voice.subOsc,
        voice.lfoOsc,
        voice.noiseSrc,
      ]) {
        try {
          src.stop();
        } catch {
          // Ignore already-stopped source
        }
      }
    }
    voice.cleanup();
  }

  /**
   * Real-time 60fps continuous K-line energy-charging synth driven directly by live surge telemetry.
   * Reuses a single lazily-created node graph (zero per-frame oscillator allocation) and smoothly
   * tracks pitch, harmonic overtone, filter brightness, LFO pulse rate, velocity/stall gain, and
   * milestone charge-lock chimes with 55ms smoothing (`setTargetAtTime`).
   */
  public updateSurgeChargeAudio(params: SurgeChargeAudioParams): void {
    const progress = clamp(finiteOr(params.progress, 0), 0, 1);

    // Fast-path shutdown / idle check (zero AudioContext creation when idle or muted)
    if (this.disposed || !this.enabled || !params.active || progress <= 0.03) {
      if (this.surgeChargeVoice || this.surgeChargeHighestMilestoneIdx !== -1) {
        this.stopSurgeChargeAudio();
      }
      return;
    }

    // Hysteresis band (0.03 < progress <= 0.04): keep modulating if already active, wait to spin up if idle
    if (!this.surgeChargeVoice && progress <= 0.04) {
      return;
    }

    const ctx = this.tryEnsureRunning();
    if (!ctx || !this.inputBus) {
      if (this.surgeChargeVoice) {
        this.stopSurgeChargeAudio();
      }
      return;
    }

    const targets = computeSurgeChargeTargets(params);

    if (!this.surgeChargeVoice) {
      this.surgeChargeVoice = this.createSurgeChargeVoice(ctx, targets);
      if (!this.surgeChargeVoice) return;
    }

    const voice = this.surgeChargeVoice;
    const now = ctx.currentTime;
    const tau = SURGE_CHARGE_SMOOTHING_TAU_SEC;

    voice.coreOsc.frequency.setTargetAtTime(targets.coreFreq, now, tau);
    voice.harmOsc.frequency.setTargetAtTime(targets.harmFreq, now, tau);
    voice.subOsc.frequency.setTargetAtTime(targets.subFreq, now, tau);
    voice.harmGain.gain.setTargetAtTime(targets.harmGain, now, tau);
    voice.subGain.gain.setTargetAtTime(targets.subGain, now, tau);
    voice.resonantFilter.frequency.setTargetAtTime(targets.resonantCutoff, now, tau);
    voice.resonantFilter.Q.setTargetAtTime(targets.resonantQ, now, tau);
    voice.shimmerFilter.frequency.setTargetAtTime(targets.shimmerCutoff, now, tau);
    voice.shimmerGain.gain.setTargetAtTime(targets.shimmerGain, now, tau);
    voice.lfoOsc.frequency.setTargetAtTime(targets.lfoRate, now, tau);
    voice.lfoDepthGain.gain.setTargetAtTime(targets.lfoDepth, now, tau);
    voice.pulseGain.gain.setTargetAtTime(targets.pulseBase, now, tau);
    voice.chargeMasterGain.gain.setTargetAtTime(targets.masterGain, now, tau);
    voice.lastGainTarget = targets.masterGain;
    if (voice.panner) {
      voice.panner.pan.setTargetAtTime(targets.pan, now, tau);
    }

    // Peak Surge Milestone Chimes (1.5%, 2.5%, 3.5% in active candle direction) + accelerating Pachinko fever arpeggio & heartbeat
    if (this.surgeChargeMilestoneDir !== targets.dir) {
      this.surgeChargeMilestoneDir = targets.dir;
      this.surgeChargeHighestMilestoneIdx = -1;
      this.surgeChargePulseStep = 0;
      this.surgeChargeNextPulseAt = now + 0.075;
    }

    // Accelerating Japanese Pachinko fever crystal arpeggio + heartbeat kick (178ms -> 78ms, HIGH priority so busy surges never drop pulses!)
    if (targets.progress >= 0.14 && targets.motionFactor >= 0.5) {
      if (this.surgeChargeNextPulseAt < 0 || this.surgeChargeNextPulseAt > now + 0.5) {
        this.surgeChargeNextPulseAt = now + 0.075;
      } else if (now >= this.surgeChargeNextPulseAt) {
        const stepInGroup = this.surgeChargePulseStep % 4;
        let noteHz: number;
        if (targets.dir === 'UP') {
          const baseIdx = Math.min(4, Math.floor(targets.intensity * 4.5));
          noteHz =
            SURGE_CHARGE_ARP_UP_FREQS[
              Math.min(SURGE_CHARGE_ARP_UP_FREQS.length - 1, baseIdx + stepInGroup)
            ];
        } else {
          const tier = Math.min(3, Math.floor(targets.intensity * 3.8));
          noteHz = SURGE_CHARGE_ARP_DOWN_FREQS[tier * 4 + stepInGroup];
        }

        const isDownbeat = stepInGroup === 0;
        const isAccent = stepInGroup === 3;
        const pulseGain = clamp(
          (0.24 + targets.intensity * 0.14) *
            targets.motionFactor *
            (isAccent ? 1.18 : 1.0) *
            (targets.dir === 'DOWN' ? 1.04 : 1.0),
          0.16,
          0.38
        );
        const pulseDur = clamp(0.185 - targets.intensity * 0.055, 0.115, 0.19);
        const pulsePan =
          targets.dir === 'UP'
            ? stepInGroup % 2 === 0
              ? -0.16
              : 0.22
            : stepInGroup % 2 === 0
              ? 0.16
              : -0.22;

        // Singing pure-sine 2-op harmonic FM Pachinko fever pulse (cuts vividly through live BGM!)
        this.playPachinkoChargePulse(
          noteHz,
          pulseDur,
          pulseGain,
          0,
          'HIGH',
          pulsePan,
          2.0,
          targets.dir === 'UP' ? 0.95 : 1.08
        );

        // Tight accelerating arcade heartbeat kick on beat 0 of every 4-note phrase (THUMP-da-da-DING!)
        if (isDownbeat) {
          const kickGain = clamp((0.2 + targets.intensity * 0.1) * targets.motionFactor, 0.14, 0.3);
          this.playSubPunch(
            targets.dir === 'UP' ? 175 : 168,
            targets.dir === 'UP' ? 66 : 60,
            0.095,
            kickGain,
            0,
            'HIGH'
          );
        } else if (isAccent && targets.intensity >= 0.55) {
          // Subtle sparkling Pachinko parlor ball glint on high-intensity peak accents
          this.playPachinkoBallClink(
            targets.dir === 'UP' ? 3520 : 3136,
            clamp(0.085 + targets.intensity * 0.045, 0.075, 0.135),
            0,
            'HIGH',
            pulsePan,
            0.05
          );
        }

        const velAccel = 1 - Math.max(0, targets.alignedVelocity) * 0.14;
        const intervalSec = clamp((0.178 - targets.intensity * 0.092) * velAccel, 0.078, 0.185);
        this.surgeChargeNextPulseAt = now + intervalSec;
        this.surgeChargePulseStep += 1;
      }
    }

    const alignedDeltaPct = targets.dir === 'UP' ? targets.deltaPct : -targets.deltaPct;
    let reachedIdx = -1;
    for (let i = 0; i < SURGE_CHARGE_MILESTONE_THRESHOLDS.length; i++) {
      if (alignedDeltaPct >= SURGE_CHARGE_MILESTONE_THRESHOLDS[i]) {
        reachedIdx = i;
      }
    }

    if (reachedIdx > this.surgeChargeHighestMilestoneIdx) {
      this.surgeChargeHighestMilestoneIdx = reachedIdx;
      if (targets.dir === 'UP') {
        this.playCrystalBell(
          SURGE_CHARGE_MILESTONE_UP_FREQS[reachedIdx],
          0.26,
          0.19 + reachedIdx * 0.025,
          0,
          'HIGH',
          0.1,
          2.0,
          1.2,
          0.075
        );
      } else {
        this.playCrystalBell(
          SURGE_CHARGE_MILESTONE_DOWN_FREQS[reachedIdx],
          0.26,
          0.2 + reachedIdx * 0.025,
          0,
          'HIGH',
          -0.1,
          2.0,
          1.25,
          0.075
        );
      }
    }
  }

  /**
   * Smoothly ramps the continuous surge charge synth down to 0.0001 over 240ms, stops &
   * disconnects all oscillators/LFOs/filters cleanly, and resets milestone tracking.
   * Passing `immediate = true` (used by `dispose()`) stops and disconnects all nodes synchronously.
   */
  public stopSurgeChargeAudio(immediate = false): void {
    this.surgeChargeHighestMilestoneIdx = -1;
    this.surgeChargeMilestoneDir = null;
    this.surgeChargeNextPulseAt = -1;
    this.surgeChargePulseStep = 0;

    if (immediate) {
      const active = this.surgeChargeVoice;
      this.surgeChargeVoice = null;
      if (active) {
        this.teardownSurgeChargeVoiceImmediately(active);
      }
      for (const stoppingVoice of Array.from(this.stoppingSurgeChargeVoices)) {
        this.teardownSurgeChargeVoiceImmediately(stoppingVoice);
      }
      return;
    }

    const voice = this.surgeChargeVoice;
    if (!voice) return;
    this.surgeChargeVoice = null;

    if (!this.ctx || this.ctx.state === 'closed') {
      this.teardownSurgeChargeVoiceImmediately(voice);
      return;
    }

    this.stoppingSurgeChargeVoices.add(voice);
    const now = this.ctx.currentTime;
    const stopAt = now + SURGE_CHARGE_STOP_FADE_SEC + 0.02;

    try {
      if (typeof voice.chargeMasterGain.gain.cancelScheduledValues === 'function') {
        voice.chargeMasterGain.gain.cancelScheduledValues(now);
      }
      const startGain = Math.max(
        0.0005,
        voice.chargeMasterGain.gain.value > 0.0005
          ? voice.chargeMasterGain.gain.value
          : voice.lastGainTarget
      );
      voice.chargeMasterGain.gain.setValueAtTime(startGain, now);
      voice.chargeMasterGain.gain.exponentialRampToValueAtTime(
        0.0001,
        now + SURGE_CHARGE_STOP_FADE_SEC
      );
    } catch {
      // Ignore if context is closing
    }

    voice.stopped = true;
    for (const src of [
      voice.coreOsc,
      voice.harmOsc,
      voice.subOsc,
      voice.lfoOsc,
      voice.noiseSrc,
    ]) {
      try {
        src.stop(stopAt);
      } catch {
        // Ignore already-stopped source
      }
    }

    voice.cleanupTimer = setTimeout(() => {
      voice.cleanup();
    }, Math.ceil((SURGE_CHARGE_STOP_FADE_SEC + 0.03) * 1000));
  }

  /**
   * High-impact Pachinko storm alarm + Kyuin flash + 150-BPM drum punch + 8-ball stereo cascade
   * when short-window high volatility triggers a mass delivery wipeout spectacle.
   */
  public playLiquidationBurst(side?: PositionSide): void {
    this.triggerFeverAtmosphere('CHAOS_STORM', 3600, 150, 0.85);
    if (!this.canPlaySound('liquidationBurst')) return;

    this.withMusicCue('HIGH', () => {
      this.playKyuinFlash(0.06, 'HIGH', 0, 0.27, 1.06);
      this.playSubPunch(144, 42, 0.42, 0.28, 0.02, 'HIGH');
      this.playNoiseSweep(0.48, 0.16, 420, 4200, 0.04, 'HIGH', 'bandpass', 0);
      this.playArcadeDrumGroove(
        [
          { offset: 0, kind: 'KICK', velocity: 1.15 },
          { offset: 0.2, kind: 'SNARE', velocity: 1.18 },
          { offset: 0.4, kind: 'KICK', velocity: 1.12 },
          { offset: 0.6, kind: 'SNARE', velocity: 1.2 },
          { offset: 0.82, kind: 'KICK', velocity: 1.14 },
          { offset: 1.04, kind: 'SNARE', velocity: 1.22 },
        ],
        0.3,
        0.02,
        'HIGH'
      );

      const leadNotes: MusicalNoteStep[] =
        side === 'LONG'
          ? [
              { freq: 523.25, offset: 0.06, duration: 0.16 }, // C5
              { freq: 659.25, offset: 0.24, duration: 0.16 }, // E5
              { freq: 783.99, offset: 0.42, duration: 0.18 }, // G5
              { freq: 987.77, offset: 0.62, duration: 0.2 }, // B5
              { freq: 1174.66, offset: 0.86, duration: 0.72, velocity: 1.18 }, // D6
            ]
          : side === 'SHORT'
            ? [
                { freq: 987.77, offset: 0.06, duration: 0.16 }, // B5
                { freq: 880.0, offset: 0.24, duration: 0.16 }, // A5
                { freq: 783.99, offset: 0.42, duration: 0.18 }, // G5
                { freq: 659.25, offset: 0.62, duration: 0.2 }, // E5
                { freq: 587.33, offset: 0.86, duration: 0.72, velocity: 1.18 }, // D5
              ]
            : [
                { freq: 880.0, offset: 0.06, duration: 0.15 }, // A5
                { freq: 587.33, offset: 0.22, duration: 0.15 }, // D5
                { freq: 987.77, offset: 0.4, duration: 0.16 }, // B5
                { freq: 659.25, offset: 0.58, duration: 0.18 }, // E5
                { freq: 1046.5, offset: 0.84, duration: 0.74, velocity: 1.18 }, // C6
              ];

      this.playPachinkoSynthLead(leadNotes, 0.17, 0, 'HIGH', -0.18, 5300);
      this.playCelestaPhrase(
        [
          { freq: 1174.66, offset: 0.08, duration: 0.1 },
          { freq: 1567.98, offset: 0.22, duration: 0.1 },
          { freq: 1975.53, offset: 0.36, duration: 0.12 },
          { freq: 1567.98, offset: 0.52, duration: 0.12 },
          { freq: 2093.0, offset: 0.68, duration: 0.14 },
          { freq: 2349.32, offset: 0.86, duration: 0.72, velocity: 1.18 },
        ],
        0.15,
        0,
        'HIGH',
        0.18,
        2.2,
        1.68
      );
      this.playBallCascade(8, 1.15, 0.145, 0.16, 'HIGH', 0, true);
    });
  }

  public handleStageEffect(effect: StageEffectEvent): void {
    switch (effect.type) {
      case 'TRADER_ENTER':
        this.playEnter();
        break;
      case 'FOLLOW_JOIN':
        this.playFollowJoin();
        break;
      case 'BIG_ORDER':
        this.playTrade(effect.side ?? 'LONG', true);
        break;
      case 'LIQUIDATION_BURST':
        this.playLiquidationBurst(effect.side);
        break;
      case 'MOUNTAIN_COOLDOWN':
        this.playLiquidation();
        break;
      case 'GIFT_SHIELD_BLOCK':
        this.playShieldBlock();
        break;
      case 'TRADER_REVIVE':
        this.playRevive();
        break;
      case 'GIFT_SPECTACLE':
        this.playGift(effect.giftTier ?? 'MICRO', effect.vfxStyle);
        break;
      case 'PATTERN_BREAKOUT':
        this.playPatternBreakout(effect.side);
        break;
      case 'LIMIT_UP_SEAL':
        this.playLimitUp();
        break;
      case 'LIMIT_DOWN_SEAL':
        this.playLimitDown();
        break;
      case 'BOARD_BROKEN':
        this.playBoardBroken();
        break;
      case 'FLOOR_TO_CEILING':
        this.playFloorToCeiling();
        break;
      case 'MARKET_EVENT':
      case 'NEWS_ALERT': {
        const category = resolveEffectEventCategory(effect);
        const flavor = resolveMacroEventFlavor(`${effect.meta?.templateId ?? ''} ${effect.title} ${effect.subtitle ?? ''}`);
        this.playNewsAlert(effect.severity ?? 'HIGH', category, flavor);
        break;
      }
      case 'LIKE_CANNON_FIRE':
      case 'RETAIL_RALLY':
        this.playRetailRally(effect.side);
        break;
      case 'ROUND_BELL': {
        const isClosing = /结算|结束|终局/.test(effect.title);
        this.playRoundBell(isClosing);
        break;
      }
      case 'AUTO_REPLY':
        this.playAutoReply();
        break;
      case 'BGM_TRIGGER': {
        const action = effect.meta?.bgmAction;
        if (action === 'STOP') {
          this.stopBgm();
        } else if (action === 'TRIGGER_UP' || action === 'TRIGGER_DOWN') {
          const dir: BgmTriggerDirection = action === 'TRIGGER_DOWN' ? 'DOWN' : 'UP';
          const reason =
            (typeof effect.meta?.reason === 'string' && effect.meta.reason.trim()) ||
            effect.subtitle ||
            effect.title;
          void this.triggerBgm(dir, reason, effect.meta?.trackId);
        }
        break;
      }
    }
  }
}
