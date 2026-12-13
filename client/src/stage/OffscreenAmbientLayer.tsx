import { memo, useEffect, useRef, type MutableRefObject } from 'react';
import type { StageBgMode } from '@livestock/shared';
import { computeAdaptiveCanvasDpr, isDocumentHidden } from './canvasPerfKit';
import type {
  AmbientWorkerDirection,
  StageAmbientWorkerMessage,
} from './stageAmbientWorker';

export interface OffscreenAmbientPulse {
  beat: number;
  energy: number;
  theme: string;
  direction: AmbientWorkerDirection;
  paused: boolean;
}

export interface OffscreenAmbientLayerHandle {
  pushPulse: (pulse: OffscreenAmbientPulse) => void;
}

export interface OffscreenAmbientLayerProps {
  bg: StageBgMode;
  obs: boolean;
  width?: number;
  height?: number;
  stageScale?: number;
  studioPreview?: boolean;
  hd?: 1 | 2;
  controlRef?: MutableRefObject<OffscreenAmbientLayerHandle | null>;
}

const DEFAULT_STAGE_W = 1080;
const DEFAULT_STAGE_H = 1920;
const PULSE_THROTTLE_MS = 48; // ~20Hz steady sync; beat peaks flush immediately

let activeOffscreenAmbientWorkers = 0;

/**
 * Returns true while at least one dedicated OffscreenCanvas ambient worker is active.
 * Exposed for telemetry and automated testing.
 */
export function isOffscreenAmbientWorkerActive(): boolean {
  return activeOffscreenAmbientWorkers > 0;
}

/**
 * Feature-detects OffscreenCanvas + dedicated Web Worker support so headless/jsdom
 * or legacy browsers gracefully no-op with zero console noise.
 */
export function supportsOffscreenAmbientWorker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof Worker === 'function' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    'transferControlToOffscreen' in HTMLCanvasElement.prototype
  );
}

/**
 * Dedicated Multi-Core OffscreenCanvas Ambient Atmosphere Layer.
 * - Strictly renders `null` when `bg === 'chroma' || obs` (100% green-screen & OBS safe).
 * - Imperatively creates & transfers its canvas inside `useEffect` so React StrictMode
 *   double-mounts never hit `InvalidStateError` on repeated `transferControlToOffscreen()`.
 * - Receives beat/energy pulses via `controlRef.current.pushPulse(...)` with ZERO React re-renders.
 */
function OffscreenAmbientLayerImpl({
  bg,
  obs,
  width = DEFAULT_STAGE_W,
  height = DEFAULT_STAGE_H,
  stageScale,
  studioPreview = false,
  hd,
  controlRef,
}: OffscreenAmbientLayerProps) {
  const disabled = bg === 'chroma' || obs;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const latestSizeRef = useRef({ width, height, dpr: 1 });

  const targetDpr = computeAdaptiveCanvasDpr({
    obs,
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    stageScale,
    studioPreview,
    hd,
  });
  latestSizeRef.current = { width, height, dpr: targetDpr };

  useEffect(() => {
    if (disabled || !supportsOffscreenAmbientWorker()) {
      if (controlRef) {
        controlRef.current = null;
      }
      return;
    }

    const host = hostRef.current;
    if (!host) return;

    let worker: Worker | null = null;
    let canvasEl: HTMLCanvasElement | null = null;
    let countedActive = false;

    try {
      canvasEl = document.createElement('canvas');
      canvasEl.className = 'block h-full w-full';
      host.appendChild(canvasEl);

      const offscreen = canvasEl.transferControlToOffscreen();
      worker = new Worker(new URL('./stageAmbientWorker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = worker;
      activeOffscreenAmbientWorkers += 1;
      countedActive = true;

      const initMsg: StageAmbientWorkerMessage = {
        type: 'INIT',
        canvas: offscreen,
        width: latestSizeRef.current.width,
        height: latestSizeRef.current.height,
        dpr: latestSizeRef.current.dpr,
      };
      worker.postMessage(initMsg, [offscreen]);

      if (isDocumentHidden()) {
        worker.postMessage({ type: 'VISIBILITY', hidden: true } satisfies StageAmbientWorkerMessage);
      }

      let lastSentAt = 0;
      let lastBeat = 0;
      let lastTheme = 'NONE';
      let lastDirection: AmbientWorkerDirection = 'UP';
      let lastPaused = false;

      const handle: OffscreenAmbientLayerHandle = {
        pushPulse: (pulse) => {
          const w = workerRef.current;
          if (!w || isDocumentHidden()) return;
          const now = performance.now();
          const beatPeak = pulse.beat >= 0.32 && pulse.beat > lastBeat + 0.1;
          const stateChanged =
            pulse.theme !== lastTheme ||
            pulse.direction !== lastDirection ||
            pulse.paused !== lastPaused;
          if (!beatPeak && !stateChanged && now - lastSentAt < PULSE_THROTTLE_MS) {
            return;
          }
          lastSentAt = now;
          lastBeat = pulse.beat;
          lastTheme = pulse.theme;
          lastDirection = pulse.direction;
          lastPaused = pulse.paused;

          const msg: StageAmbientWorkerMessage = {
            type: 'PULSE',
            beat: pulse.beat,
            energy: pulse.energy,
            theme: pulse.theme,
            direction: pulse.direction,
            paused: pulse.paused,
          };
          w.postMessage(msg);
        },
      };

      if (controlRef) {
        controlRef.current = handle;
      }

      const handleVisibilityChange = () => {
        workerRef.current?.postMessage({
          type: 'VISIBILITY',
          hidden: isDocumentHidden(),
        } satisfies StageAmbientWorkerMessage);
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);

      return () => {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        if (controlRef && controlRef.current === handle) {
          controlRef.current = null;
        }
        if (workerRef.current === worker) {
          workerRef.current = null;
        }
        if (worker) {
          try {
            worker.postMessage({ type: 'DISPOSE' } satisfies StageAmbientWorkerMessage);
          } catch {
            // Worker may already be terminating
          }
          worker.terminate();
        }
        if (countedActive) {
          activeOffscreenAmbientWorkers = Math.max(0, activeOffscreenAmbientWorkers - 1);
          countedActive = false;
        }
        if (canvasEl && canvasEl.parentNode === host) {
          host.removeChild(canvasEl);
        }
      };
    } catch {
      // Clean fallback if browser blocks OffscreenCanvas/Worker transfer
      if (worker) {
        worker.terminate();
      }
      if (countedActive) {
        activeOffscreenAmbientWorkers = Math.max(0, activeOffscreenAmbientWorkers - 1);
      }
      if (canvasEl && canvasEl.parentNode === host) {
        host.removeChild(canvasEl);
      }
      if (controlRef) {
        controlRef.current = null;
      }
      return undefined;
    }
  }, [disabled, controlRef]);

  // Smoothly update worker backing buffer ONLY when dimensions or quantized DPR actually change
  useEffect(() => {
    const worker = workerRef.current;
    if (!worker || disabled) return;
    const resizeMsg: StageAmbientWorkerMessage = {
      type: 'RESIZE',
      width,
      height,
      dpr: targetDpr,
    };
    worker.postMessage(resizeMsg);
  }, [disabled, width, height, targetDpr]);

  if (disabled) {
    return null;
  }

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[2] overflow-hidden"
    />
  );
}

export const OffscreenAmbientLayer = memo(OffscreenAmbientLayerImpl);
