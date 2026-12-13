import { GlowSpriteAtlas } from './canvasPerfKit';

export type AmbientWorkerDirection = 'UP' | 'DOWN';

export interface AmbientPulseMessage {
  type: 'PULSE';
  beat: number;
  energy: number;
  theme: string;
  direction: AmbientWorkerDirection;
  paused: boolean;
}

export type StageAmbientWorkerMessage =
  | {
      type: 'INIT';
      canvas: OffscreenCanvas;
      width: number;
      height: number;
      dpr: number;
    }
  | {
      type: 'RESIZE';
      width: number;
      height: number;
      dpr: number;
    }
  | AmbientPulseMessage
  | {
      type: 'VISIBILITY';
      hidden: boolean;
    }
  | {
      type: 'DISPOSE';
    };

interface AmbientMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  phase: number;
  twinkleSpeed: number;
  colorSlot: 0 | 1 | 2;
}

interface AmbientBeatRing {
  active: boolean;
  progress: number;
  speed: number;
  maxRadius: number;
  color: string;
  strength: number;
}

interface ThemeColors {
  primary: string;
  secondary: string;
  accent: string;
}

interface AmbientWorkerScope {
  onmessage: ((event: MessageEvent<StageAmbientWorkerMessage>) => void) | null;
  requestAnimationFrame?: (cb: (time: number) => void) => number;
  cancelAnimationFrame?: (id: number) => void;
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
}

export const AMBIENT_MOTE_COUNT = 24;
const AMBIENT_RING_POOL_SIZE = 4;

const THEME_PALETTES: Readonly<Record<string, ThemeColors>> = {
  BULL_FEVER: { primary: '#FF5C6C', secondary: '#FFD166', accent: '#FF9F43' },
  BEAR_ALARM: { primary: '#00D084', secondary: '#38BDF8', accent: '#A855F7' },
  CHAOS_STORM: { primary: '#22D3EE', secondary: '#E879F9', accent: '#FFD166' },
  RESCUE_AURA: { primary: '#10B981', secondary: '#FFD166', accent: '#38BDF8' },
  FREEZE_ICE: { primary: '#38BDF8', secondary: '#BAE6FD', accent: '#818CF8' },
  JACKPOT_GOLD: { primary: '#FFD166', secondary: '#FB923C', accent: '#FEF08A' },
  NONE_UP: { primary: '#60A5FA', secondary: '#FF6B7B', accent: '#FFD166' },
  NONE_DOWN: { primary: '#38BDF8', secondary: '#34F5AE', accent: '#818CF8' },
};

function resolveThemeColors(theme: string, direction: AmbientWorkerDirection): ThemeColors {
  const named = THEME_PALETTES[theme];
  if (named) return named;
  return direction === 'DOWN' ? THEME_PALETTES.NONE_DOWN : THEME_PALETTES.NONE_UP;
}

function deterministicUnit(seed: number): number {
  const raw = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return raw - Math.floor(raw);
}

function createInitialMotes(width: number, height: number): AmbientMote[] {
  const motes: AmbientMote[] = new Array(AMBIENT_MOTE_COUNT);
  for (let i = 0; i < AMBIENT_MOTE_COUNT; i++) {
    const u1 = deterministicUnit(i + 1.13);
    const u2 = deterministicUnit(i + 7.41);
    const u3 = deterministicUnit(i + 19.73);
    const u4 = deterministicUnit(i + 31.17);
    motes[i] = {
      x: u1 * width,
      y: u2 * height,
      vx: (u3 - 0.5) * 14,
      vy: -(7 + u4 * 16),
      radius: 1.8 + (i % 4) * 0.85,
      phase: u1 * Math.PI * 2,
      twinkleSpeed: 0.9 + (i % 5) * 0.35,
      colorSlot: (i % 3) as 0 | 1 | 2,
    };
  }
  return motes;
}

function createRingPool(): AmbientBeatRing[] {
  const pool: AmbientBeatRing[] = new Array(AMBIENT_RING_POOL_SIZE);
  for (let i = 0; i < AMBIENT_RING_POOL_SIZE; i++) {
    pool[i] = {
      active: false,
      progress: 0,
      speed: 1.5,
      maxRadius: 420,
      color: '#FFD166',
      strength: 0,
    };
  }
  return pool;
}

export interface StageAmbientWorkerController {
  handleMessage: (msg: StageAmbientWorkerMessage) => void;
  isRunning: () => boolean;
  isHidden: () => boolean;
  isDisposed: () => boolean;
}

/**
 * Dedicated off-main-thread OffscreenCanvas renderer for subtle beat-synced cyber starfield
 * motes, corner shimmer halos, and crisp beat shockwave rings (zero GC, zero shadowBlur).
 */
export function createStageAmbientWorkerController(
  scope: AmbientWorkerScope
): StageAmbientWorkerController {
  const glowAtlas = new GlowSpriteAtlas({ maxEntries: 32, spriteSize: 64 });

  let canvas: OffscreenCanvas | null = null;
  let ctx: OffscreenCanvasRenderingContext2D | null = null;
  let width = 1080;
  let height = 1920;
  let dpr = 1;

  let hidden = false;
  let disposed = false;
  let running = false;
  let rafId = 0;
  let usingTimeoutFallback = false;
  let lastFrameAt: number | null = null;

  // Beat & atmosphere state synced from StageApp without React re-renders
  let targetBeat = 0;
  let smoothBeat = 0;
  let prevIncomingBeat = 0;
  let energy = 0;
  let theme = 'NONE';
  let direction: AmbientWorkerDirection = 'UP';
  let paused = false;
  let lastRingSpawnAt = -1000;
  let ringCursor = 0;

  let motes: AmbientMote[] = createInitialMotes(width, height);
  const rings: AmbientBeatRing[] = createRingPool();

  const applyCanvasSize = (nextW: number, nextH: number, nextDpr: number) => {
    const prevW = width;
    const prevH = height;
    width = Math.max(160, Math.round(nextW));
    height = Math.max(160, Math.round(nextH));
    dpr = Math.max(1, Math.min(2, Number.isFinite(nextDpr) ? nextDpr : 1));

    if (canvas) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    if (prevW > 0 && prevH > 0 && (prevW !== width || prevH !== height)) {
      const sx = width / prevW;
      const sy = height / prevH;
      for (let i = 0; i < motes.length; i++) {
        motes[i].x *= sx;
        motes[i].y *= sy;
      }
    }
  };

  const spawnBeatRing = (nowMs: number, strength: number, colors: ThemeColors) => {
    if (nowMs - lastRingSpawnAt < 220) return;
    lastRingSpawnAt = nowMs;
    const ring = rings[ringCursor % AMBIENT_RING_POOL_SIZE];
    ringCursor += 1;
    ring.active = true;
    ring.progress = 0;
    ring.speed = 1.25 + strength * 0.45;
    ring.maxRadius = Math.min(width, height) * 0.48;
    ring.color = strength > 0.65 ? colors.secondary : colors.primary;
    ring.strength = Math.min(1, Math.max(0.25, strength));
  };

  const stopLoop = () => {
    if (!running) return;
    running = false;
    lastFrameAt = null;
    if (usingTimeoutFallback) {
      scope.clearTimeout(rafId);
    } else if (typeof scope.cancelAnimationFrame === 'function') {
      scope.cancelAnimationFrame(rafId);
    }
    rafId = 0;
  };

  const scheduleNextFrame = () => {
    if (disposed || hidden || !ctx) {
      running = false;
      return;
    }
    running = true;
    if (typeof scope.requestAnimationFrame === 'function') {
      usingTimeoutFallback = false;
      rafId = scope.requestAnimationFrame(renderFrame);
    } else {
      usingTimeoutFallback = true;
      rafId = scope.setTimeout(() => renderFrame(performance.now()), 16) as unknown as number;
    }
  };

  const renderFrame = (nowMs: number) => {
    if (disposed || hidden || !ctx) {
      running = false;
      return;
    }

    const rawDt = lastFrameAt === null ? 1 / 60 : (nowMs - lastFrameAt) / 1000;
    lastFrameAt = nowMs;
    const dt = Math.max(0.001, Math.min(0.08, rawDt));

    // Crisp beat attack / smooth decay (zero wobble, strictly locked to incoming beat!)
    if (targetBeat > smoothBeat) {
      smoothBeat = targetBeat;
    } else {
      smoothBeat = Math.max(0, smoothBeat - dt * 3.6);
    }
    targetBeat = Math.max(0, targetBeat - dt * 2.8);

    const colors = resolveThemeColors(theme, direction);
    const motionScale = paused ? 0.15 : 1 + energy * 0.65 + smoothBeat * 0.45;
    const dirSign = direction === 'DOWN' ? -1 : 1;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // 1. Subtle beat-synced corner energy shimmer halos (via pre-rendered GlowSpriteAtlas)
    const cornerAlpha = 0.045 + energy * 0.09 + smoothBeat * 0.14;
    if (cornerAlpha > 0.01) {
      const cornerR = 175 + smoothBeat * 72 + energy * 38;
      glowAtlas.drawGlowOrb(ctx, 24, 150, cornerR, colors.primary, cornerAlpha);
      glowAtlas.drawGlowOrb(ctx, width - 24, 150, cornerR, colors.secondary, cornerAlpha * 0.9);
      glowAtlas.drawGlowOrb(ctx, 24, height - 380, cornerR * 0.92, colors.accent, cornerAlpha * 0.85);
      glowAtlas.drawGlowOrb(
        ctx,
        width - 24,
        height - 380,
        cornerR * 0.92,
        colors.primary,
        cornerAlpha * 0.85
      );
    }

    // 2. 24 Pre-allocated Zero-GC Drifting Cyber Starfield / Ambient Energy Motes
    const tSec = nowMs * 0.001;
    for (let i = 0; i < AMBIENT_MOTE_COUNT; i++) {
      const m = motes[i];
      m.x += m.vx * dt * motionScale;
      m.y += m.vy * dirSign * dt * motionScale;

      if (m.x < -24) m.x = width + 24;
      else if (m.x > width + 24) m.x = -24;

      if (m.y < -24) m.y = height + 24;
      else if (m.y > height + 24) m.y = -24;

      const twinkle = 0.45 + 0.55 * Math.sin(tSec * m.twinkleSpeed + m.phase);
      const col =
        m.colorSlot === 0
          ? colors.primary
          : m.colorSlot === 1
            ? colors.secondary
            : colors.accent;

      const haloAlpha = Math.min(0.68, (0.14 + energy * 0.18 + smoothBeat * 0.24) * twinkle);
      const haloR = m.radius * (4.4 + smoothBeat * 2.2);
      glowAtlas.drawGlowOrb(ctx, m.x, m.y, haloR, col, haloAlpha);

      ctx.globalAlpha = Math.min(0.85, (0.28 + energy * 0.22 + smoothBeat * 0.26) * twinkle);
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.radius * (0.65 + smoothBeat * 0.25), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 3. Beat-Locked Subtle Expanding Shockwave Rings (strictly centered behind cards, zero wobble)
    const cx = width * 0.5;
    const cy = height * 0.44;
    for (let i = 0; i < AMBIENT_RING_POOL_SIZE; i++) {
      const ring = rings[i];
      if (!ring.active) continue;
      ring.progress += dt * ring.speed;
      if (ring.progress >= 1) {
        ring.active = false;
        continue;
      }
      const p = ring.progress;
      const eased = 1 - Math.pow(1 - p, 2.2);
      const r = 42 + eased * ring.maxRadius;
      const alpha = (1 - p) * (1 - p) * (0.24 * ring.strength);
      if (alpha <= 0.005) continue;

      ctx.globalAlpha = alpha * 0.45;
      ctx.strokeStyle = ring.color;
      ctx.lineWidth = Math.max(1.5, 9 * (1 - p));
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.globalAlpha = alpha;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = Math.max(0.9, 2.2 * (1 - p));
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    scheduleNextFrame();
  };

  const handleMessage = (msg: StageAmbientWorkerMessage) => {
    if (disposed && msg.type !== 'DISPOSE') return;

    switch (msg.type) {
      case 'INIT': {
        canvas = msg.canvas;
        ctx = canvas.getContext('2d');
        motes = createInitialMotes(
          Math.max(160, Math.round(msg.width)),
          Math.max(160, Math.round(msg.height))
        );
        applyCanvasSize(msg.width, msg.height, msg.dpr);
        if (!hidden && ctx && !running) {
          scheduleNextFrame();
        }
        break;
      }
      case 'RESIZE': {
        applyCanvasSize(msg.width, msg.height, msg.dpr);
        break;
      }
      case 'PULSE': {
        const nextBeat = Number.isFinite(msg.beat) ? Math.max(0, Math.min(1, msg.beat)) : 0;
        const nextEnergy = Number.isFinite(msg.energy)
          ? Math.max(0, Math.min(1, msg.energy))
          : 0;
        theme = msg.theme || 'NONE';
        direction = msg.direction === 'DOWN' ? 'DOWN' : 'UP';
        paused = Boolean(msg.paused);
        energy = nextEnergy;

        if (nextBeat > targetBeat) {
          targetBeat = nextBeat;
        }
        const risingOnset = nextBeat >= 0.28 && nextBeat - prevIncomingBeat >= 0.09;
        const strongPeak = nextBeat >= 0.52;
        if (!paused && !hidden && (risingOnset || strongPeak)) {
          const colors = resolveThemeColors(theme, direction);
          spawnBeatRing(performance.now(), Math.max(nextBeat, nextEnergy * 0.7), colors);
        }
        prevIncomingBeat = nextBeat;
        break;
      }
      case 'VISIBILITY': {
        hidden = Boolean(msg.hidden);
        if (hidden) {
          stopLoop();
        } else if (!disposed && ctx && !running) {
          scheduleNextFrame();
        }
        break;
      }
      case 'DISPOSE': {
        disposed = true;
        stopLoop();
        glowAtlas.dispose();
        ctx = null;
        canvas = null;
        break;
      }
    }
  };

  return {
    handleMessage,
    isRunning: () => running,
    isHidden: () => hidden,
    isDisposed: () => disposed,
  };
}

// Auto-bootstrap ONLY when running inside a real dedicated Web Worker (no-op in Node/Vitest/Main thread)
const isWorkerRuntime =
  typeof window === 'undefined' &&
  typeof globalThis !== 'undefined' &&
  typeof (globalThis as { postMessage?: unknown }).postMessage === 'function';

if (isWorkerRuntime) {
  const workerScope = globalThis as unknown as AmbientWorkerScope;
  const controller = createStageAmbientWorkerController(workerScope);
  workerScope.onmessage = (event: MessageEvent<StageAmbientWorkerMessage>) => {
    if (event?.data) {
      controller.handleMessage(event.data);
    }
  };
}
