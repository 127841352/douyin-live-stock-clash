import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { Worker, threadId as mainThreadId } from 'node:worker_threads';
import {
  executeComputeTask,
  type WorkerRequestMessage,
  type WorkerResponseMessage,
  type WorkerTaskPayloads,
  type WorkerTaskResults,
  type WorkerTaskType,
} from './workers/computeWorker.js';

export type {
  BenchHashPayload,
  BenchHashResult,
  ParseIngestBatchPayload,
  ParseIngestBatchResult,
  ScanBgmDirPayload,
  ScanBgmDirResult,
  SqliteWalCheckpointPayload,
  SqliteWalCheckpointResult,
  StressSimPayload,
  StressSimResult,
  WalCheckpointMode,
  WorkerTaskPayloads,
  WorkerTaskResults,
  WorkerTaskType,
} from './workers/computeWorker.js';

export interface MultiCoreWorkerPoolOptions {
  /**
   * Persistent OS worker thread count.
   * Defaults to `Math.min(4, Math.max(2, os.availableParallelism() - 2))`.
   * Pass `0` to disable spawning worker threads (runs inline if invoked).
   */
  workerCount?: number;
  /** Maximum pending tasks allowed in queue before backpressure rejection (default 256). */
  maxQueueSize?: number;
  /** Per-task timeout in milliseconds (default 5000). */
  taskTimeoutMs?: number;
  /** Optional explicit worker script URL override (mainly for testing). */
  workerScriptUrl?: URL;
  /** Optional explicit execArgv override when workerScriptUrl is provided. */
  workerExecArgv?: string[];
}

export interface WorkerPoolStats {
  cpuCores: number;
  workerCount: number;
  activeWorkers: number;
  busyWorkers: number;
  queuedTasks: number;
  completedTasks: number;
  failedTasks: number;
  inlineFallbacks: number;
  degradedInline: boolean;
  avgTaskMs: number;
  p95TaskMs: number;
  threadIds: number[];
}

export interface WorkerTaskExecutionMeta<K extends WorkerTaskType> {
  result: WorkerTaskResults[K];
  threadId: number;
  durationMs: number;
  inline: boolean;
}

interface PendingTask {
  taskId: number;
  type: WorkerTaskType;
  payload: WorkerTaskPayloads[WorkerTaskType];
  enqueuedAt: number;
  timeoutMs: number;
  timeoutTimer?: NodeJS.Timeout;
  settled: boolean;
  resolve: (value: WorkerTaskExecutionMeta<WorkerTaskType>) => void;
  reject: (reason: Error) => void;
}

interface WorkerSlot {
  worker: Worker;
  threadId: number;
  ready: boolean;
  busy: boolean;
  currentTask: PendingTask | null;
  intentionalTerminate: boolean;
}

type WorkerLaunchSpec =
  | { kind: 'file'; url: URL; execArgv: string[] }
  | { kind: 'eval'; code: string; execArgv: string[] };

const DEFAULT_MAX_QUEUE_SIZE = 256;
const DEFAULT_TASK_TIMEOUT_MS = 5_000;
const DURATION_RING_SIZE = 256;
const MAX_CONSECUTIVE_SPAWN_FAILURES = 4;
const MAX_RESPAWN_BACKOFF_MS = 5_000;
const BASE_RESPAWN_BACKOFF_MS = 150;

function round3(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

export function computeDefaultWorkerCount(cpuCores = os.availableParallelism()): number {
  return Math.min(4, Math.max(2, cpuCores - 2));
}

function tryResolveTsxEsmApiHref(): string | null {
  try {
    const req = createRequire(import.meta.url);
    const tsxPkgPath = req.resolve('tsx/package.json');
    const esmApiPath = path.join(path.dirname(tsxPkgPath), 'dist', 'esm', 'api', 'index.mjs');
    if (fs.existsSync(esmApiPath)) {
      return pathToFileURL(esmApiPath).href;
    }
  } catch {
    // tsx not installed in production-only environments
  }
  return null;
}

/**
 * Resolves the computeWorker script seamlessly across BOTH compiled `server/dist/` (`.js`)
 * and `vitest` / `tsx` (`src/*.ts`) environments.
 */
function resolveWorkerLaunchSpec(options: MultiCoreWorkerPoolOptions): WorkerLaunchSpec | null {
  if (options.workerScriptUrl) {
    return {
      kind: 'file',
      url: options.workerScriptUrl,
      execArgv: options.workerExecArgv ?? [],
    };
  }

  // 1. Compiled JS sibling (production `server/dist/workerPool.js` -> `./workers/computeWorker.js`)
  const siblingJs = new URL('./workers/computeWorker.js', import.meta.url);
  if (fs.existsSync(siblingJs)) {
    return { kind: 'file', url: siblingJs, execArgv: [] };
  }

  // 2. TypeScript sibling under `vitest` / `tsx` (`server/src/workerPool.ts` -> `./workers/computeWorker.ts`)
  const siblingTs = new URL('./workers/computeWorker.ts', import.meta.url);
  const distJs = new URL('../dist/workers/computeWorker.js', import.meta.url);

  if (fs.existsSync(siblingTs)) {
    const tsxApiHref = tryResolveTsxEsmApiHref();
    if (tsxApiHref) {
      return {
        kind: 'eval',
        code: `import { register } from ${JSON.stringify(tsxApiHref)}; register(); await import(${JSON.stringify(siblingTs.href)});`,
        execArgv: [],
      };
    }
    if (fs.existsSync(distJs)) {
      return { kind: 'file', url: distJs, execArgv: [] };
    }
    return { kind: 'file', url: siblingTs, execArgv: [] };
  }

  // 3. Compiled dist fallback if running from another source directory layout
  if (fs.existsSync(distJs)) {
    return { kind: 'file', url: distJs, execArgv: [] };
  }

  return null;
}

/**
 * Zero-leak, production-hardened persistent Node.js `worker_threads` pool.
 * - Auto-sizes to `clamp(cpuCores - 2, 2, 4)` OS threads (or `0` to disable in minimal tests).
 * - Bounded pending queue (`maxQueueSize = 256`), per-task timeout (`5000ms`), crash respawn with backoff.
 * - Idle workers are `.unref()`'d (and `.ref()`'d while busy) so they never hang `process.exit` / `vitest`.
 * - Gracefully degrades to inline in-process execution (`degradedInline = true`) if worker spawning fails.
 */
export class MultiCoreWorkerPool {
  readonly cpuCores: number;
  readonly targetWorkerCount: number;
  readonly maxQueueSize: number;
  readonly defaultTaskTimeoutMs: number;

  private readonly launchSpec: WorkerLaunchSpec | null;
  private readonly slots = new Set<WorkerSlot>();
  private readonly pendingQueue: PendingTask[] = [];
  private readonly respawnTimers = new Set<NodeJS.Timeout>();
  private readonly readyWaiters: Array<{ target: number; done: (ready: boolean) => void }> = [];

  private readonly durationRing = new Float64Array(DURATION_RING_SIZE);
  private durationWriteIdx = 0;
  private durationCount = 0;

  private nextTaskId = 1;
  private completedTasks = 0;
  private failedTasks = 0;
  private inlineFallbacks = 0;
  private consecutiveSpawnFailures = 0;
  private everHadReadyWorker = false;
  private degradedInline = false;
  private closed = false;

  constructor(options: MultiCoreWorkerPoolOptions = {}) {
    this.cpuCores = os.availableParallelism();
    const rawCount =
      options.workerCount !== undefined
        ? Math.floor(options.workerCount)
        : computeDefaultWorkerCount(this.cpuCores);
    this.targetWorkerCount = Number.isFinite(rawCount) ? Math.max(0, Math.min(16, rawCount)) : 0;
    this.maxQueueSize = Math.max(1, Math.floor(options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE));
    this.defaultTaskTimeoutMs = Math.max(
      50,
      Math.floor(options.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS)
    );

    if (this.targetWorkerCount === 0) {
      this.launchSpec = null;
      return;
    }

    this.launchSpec = resolveWorkerLaunchSpec(options);
    if (!this.launchSpec) {
      this.degradedInline = true;
      return;
    }

    for (let i = 0; i < this.targetWorkerCount; i++) {
      this.spawnWorker();
    }
  }

  /** Returns true when real OS worker threads are enabled and not degraded/closed. */
  isActive(): boolean {
    return !this.closed && this.targetWorkerCount > 0 && !this.degradedInline;
  }

  /**
   * Resolves once worker threads are ready (by default waits until all `targetWorkerCount`
   * workers finish startup; resolves immediately with `false` if disabled, closed, or degraded).
   */
  waitUntilReady(timeoutMs = 5_000, waitForAll = true): Promise<boolean> {
    if (this.closed || this.targetWorkerCount === 0 || this.degradedInline) {
      return Promise.resolve(false);
    }
    const target = waitForAll ? this.targetWorkerCount : 1;
    if (this.countReadyWorkers() >= target) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ready: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ready);
      };
      const entry = { target, done };
      const timer = setTimeout(() => {
        const idx = this.readyWaiters.indexOf(entry);
        if (idx >= 0) this.readyWaiters.splice(idx, 1);
        done(this.countReadyWorkers() > 0);
      }, timeoutMs);
      timer.unref?.();
      this.readyWaiters.push(entry);
    });
  }

  /** Executes a task on a worker thread (or inline if disabled/degraded) and returns its result. */
  async run<K extends WorkerTaskType>(
    type: K,
    payload: WorkerTaskPayloads[K],
    options?: { timeoutMs?: number }
  ): Promise<WorkerTaskResults[K]> {
    const meta = await this.runWithMeta(type, payload, options);
    return meta.result;
  }

  /** Executes a task and also returns execution telemetry (`threadId`, `durationMs`, `inline`). */
  runWithMeta<K extends WorkerTaskType>(
    type: K,
    payload: WorkerTaskPayloads[K],
    options?: { timeoutMs?: number }
  ): Promise<WorkerTaskExecutionMeta<K>> {
    if (this.closed) {
      this.failedTasks += 1;
      return Promise.reject(new Error('MultiCoreWorkerPool is closed'));
    }

    if (this.targetWorkerCount === 0 || this.degradedInline) {
      return this.executeInline(type, payload);
    }

    if (this.pendingQueue.length >= this.maxQueueSize) {
      this.failedTasks += 1;
      return Promise.reject(
        new Error(`Worker pool queue full (maxQueueSize=${this.maxQueueSize})`)
      );
    }

    const timeoutMs = Math.max(
      50,
      Math.floor(options?.timeoutMs ?? this.defaultTaskTimeoutMs)
    );

    return new Promise<WorkerTaskExecutionMeta<K>>((resolve, reject) => {
      const task: PendingTask = {
        taskId: this.nextTaskId++,
        type,
        payload,
        enqueuedAt: performance.now(),
        timeoutMs,
        settled: false,
        resolve: resolve as (value: WorkerTaskExecutionMeta<WorkerTaskType>) => void,
        reject,
      };

      task.timeoutTimer = setTimeout(() => {
        this.handleTaskTimeout(task);
      }, timeoutMs);
      task.timeoutTimer.unref?.();

      this.pendingQueue.push(task);
      this.refWorkersForPendingWork();
      this.dispatchNext();
    });
  }

  /**
   * Splits an input array into chunks and fans them out concurrently across OS worker threads
   * via `Promise.all`, returning each chunk's result and worker execution metadata.
   */
  async mapParallel<TItem, K extends WorkerTaskType>(
    items: readonly TItem[],
    taskType: K,
    buildPayload: (
      chunk: TItem[],
      chunkIndex: number,
      totalChunks: number
    ) => WorkerTaskPayloads[K],
    options?: { chunkCount?: number; timeoutMs?: number }
  ): Promise<Array<WorkerTaskExecutionMeta<K>>> {
    if (items.length === 0) return [];
    const desiredChunks =
      options?.chunkCount !== undefined
        ? Math.max(1, Math.floor(options.chunkCount))
        : Math.max(1, this.targetWorkerCount || 1);
    const chunkCount = Math.min(items.length, desiredChunks);
    const chunks: TItem[][] = [];
    const baseSize = Math.floor(items.length / chunkCount);
    let remainder = items.length % chunkCount;
    let offset = 0;

    for (let i = 0; i < chunkCount; i++) {
      const size = baseSize + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder -= 1;
      chunks.push(items.slice(offset, offset + size));
      offset += size;
    }

    return Promise.all(
      chunks.map((chunk, idx) =>
        this.runWithMeta(taskType, buildPayload(chunk, idx, chunks.length), {
          timeoutMs: options?.timeoutMs,
        })
      )
    );
  }

  getStats(): WorkerPoolStats {
    let activeWorkers = 0;
    let busyWorkers = 0;
    const threadIds: number[] = [];

    for (const slot of this.slots) {
      if (!slot.intentionalTerminate) {
        activeWorkers += 1;
        threadIds.push(slot.threadId);
        if (slot.busy) {
          busyWorkers += 1;
        }
      }
    }

    const { avgMs, p95Ms } = this.computeDurationMetrics();
    return {
      cpuCores: this.cpuCores,
      workerCount: this.targetWorkerCount,
      activeWorkers,
      busyWorkers,
      queuedTasks: this.pendingQueue.length,
      completedTasks: this.completedTasks,
      failedTasks: this.failedTasks,
      inlineFallbacks: this.inlineFallbacks,
      degradedInline: this.degradedInline,
      avgTaskMs: avgMs,
      p95TaskMs: p95Ms,
      threadIds,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;

    for (const timer of this.respawnTimers) {
      clearTimeout(timer);
    }
    this.respawnTimers.clear();
    this.notifyReadyWaiters(false);

    const closedErr = new Error('MultiCoreWorkerPool closed');
    while (this.pendingQueue.length > 0) {
      const task = this.pendingQueue.shift()!;
      if (task.timeoutTimer) clearTimeout(task.timeoutTimer);
      if (!task.settled) {
        task.settled = true;
        task.reject(closedErr);
      }
    }

    const terminations: Promise<number>[] = [];
    for (const slot of this.slots) {
      slot.intentionalTerminate = true;
      if (slot.currentTask) {
        const task = slot.currentTask;
        slot.currentTask = null;
        if (task.timeoutTimer) clearTimeout(task.timeoutTimer);
        if (!task.settled) {
          task.settled = true;
          task.reject(closedErr);
        }
      }
      terminations.push(slot.worker.terminate());
    }
    this.slots.clear();

    await Promise.allSettled(terminations);
  }

  private async executeInline<K extends WorkerTaskType>(
    type: K,
    payload: WorkerTaskPayloads[K]
  ): Promise<WorkerTaskExecutionMeta<K>> {
    const start = performance.now();
    this.inlineFallbacks += 1;
    try {
      const result = await executeComputeTask(type, payload);
      const durationMs = round3(performance.now() - start);
      this.recordDuration(durationMs);
      this.completedTasks += 1;
      return {
        result,
        threadId: mainThreadId,
        durationMs,
        inline: true,
      };
    } catch (err) {
      this.failedTasks += 1;
      throw err;
    }
  }

  private spawnWorker(): void {
    if (this.closed || this.degradedInline || !this.launchSpec) return;

    let worker: Worker;
    try {
      worker =
        this.launchSpec.kind === 'eval'
          ? new Worker(this.launchSpec.code, {
              eval: true,
              execArgv: this.launchSpec.execArgv,
            })
          : new Worker(this.launchSpec.url, {
              execArgv: this.launchSpec.execArgv,
            });
    } catch {
      this.handleSpawnFailure();
      return;
    }

    const slot: WorkerSlot = {
      worker,
      threadId: worker.threadId,
      ready: false,
      busy: false,
      currentTask: null,
      intentionalTerminate: false,
    };

    // Keep idle workers unref'd so they never hang process.exit or vitest
    if (this.pendingQueue.length === 0) {
      worker.unref();
    } else {
      worker.ref();
    }

    this.slots.add(slot);

    worker.on('message', (msg: WorkerResponseMessage) => {
      this.handleWorkerMessage(slot, msg);
    });

    worker.on('error', (err: Error) => {
      this.handleWorkerCrash(slot, err);
    });

    worker.on('exit', (code: number) => {
      if (slot.intentionalTerminate || this.closed) {
        this.slots.delete(slot);
        return;
      }
      this.handleWorkerCrash(slot, new Error(`Worker thread exited unexpectedly (code=${code})`));
    });
  }

  private handleWorkerMessage(slot: WorkerSlot, msg: WorkerResponseMessage): void {
    if (!msg || typeof msg !== 'object') return;

    if (msg.kind === 'ready') {
      slot.ready = true;
      slot.threadId = msg.threadId;
      this.everHadReadyWorker = true;
      this.consecutiveSpawnFailures = 0;
      this.notifyReadyWaiters(true);
      this.dispatchNext();
      if (!slot.busy && this.pendingQueue.length === 0) {
        slot.worker.unref();
      }
      return;
    }

    const task = slot.currentTask;
    if (!task || task.taskId !== msg.taskId) {
      return;
    }

    slot.currentTask = null;
    slot.busy = false;
    if (task.timeoutTimer) {
      clearTimeout(task.timeoutTimer);
      task.timeoutTimer = undefined;
    }

    if (!task.settled) {
      task.settled = true;
      const totalMs = round3(performance.now() - task.enqueuedAt);
      this.recordDuration(msg.durationMs || totalMs);
      if (msg.kind === 'result') {
        this.completedTasks += 1;
        task.resolve({
          result: msg.result,
          threadId: msg.threadId,
          durationMs: msg.durationMs,
          inline: false,
        });
      } else {
        this.failedTasks += 1;
        task.reject(new Error(msg.error || 'Worker task execution failed'));
      }
    }

    this.dispatchNext();
    if (!slot.busy && this.pendingQueue.length === 0) {
      slot.worker.unref();
    }
  }

  private handleWorkerCrash(slot: WorkerSlot, err: Error): void {
    if (!this.slots.has(slot)) return;
    this.slots.delete(slot);
    slot.intentionalTerminate = true;

    const failedTask = slot.currentTask;
    slot.currentTask = null;
    slot.busy = false;

    if (failedTask && !failedTask.settled) {
      if (failedTask.timeoutTimer) clearTimeout(failedTask.timeoutTimer);
      failedTask.settled = true;
      this.failedTasks += 1;
      failedTask.reject(err);
    }

    try {
      void slot.worker.terminate();
    } catch {
      // ignore termination error on already-exited worker
    }

    if (this.closed) return;

    if (!slot.ready && !this.everHadReadyWorker) {
      this.handleSpawnFailure();
      return;
    }

    this.consecutiveSpawnFailures += 1;
    if (this.consecutiveSpawnFailures >= MAX_CONSECUTIVE_SPAWN_FAILURES && this.slots.size === 0) {
      this.degradeToInline();
      return;
    }

    const backoffMs = Math.min(
      MAX_RESPAWN_BACKOFF_MS,
      BASE_RESPAWN_BACKOFF_MS * Math.pow(2, Math.min(5, this.consecutiveSpawnFailures - 1))
    );
    const timer = setTimeout(() => {
      this.respawnTimers.delete(timer);
      if (!this.closed && !this.degradedInline && this.slots.size < this.targetWorkerCount) {
        this.spawnWorker();
      }
    }, backoffMs);
    timer.unref?.();
    this.respawnTimers.add(timer);
  }

  private handleSpawnFailure(): void {
    this.consecutiveSpawnFailures += 1;
    if (
      this.slots.size === 0 &&
      (this.consecutiveSpawnFailures >= this.targetWorkerCount ||
        this.consecutiveSpawnFailures >= MAX_CONSECUTIVE_SPAWN_FAILURES)
    ) {
      this.degradeToInline();
    }
  }

  private degradeToInline(): void {
    if (this.degradedInline) return;
    this.degradedInline = true;
    this.notifyReadyWaiters(false);

    // Drain any waiting tasks inline so callers never hang or fail on worker startup errors
    while (this.pendingQueue.length > 0) {
      const task = this.pendingQueue.shift()!;
      if (task.timeoutTimer) {
        clearTimeout(task.timeoutTimer);
        task.timeoutTimer = undefined;
      }
      if (task.settled) continue;
      void this.executeInline(task.type, task.payload).then(
        (res) => {
          if (!task.settled) {
            task.settled = true;
            task.resolve(res);
          }
        },
        (err) => {
          if (!task.settled) {
            task.settled = true;
            task.reject(err instanceof Error ? err : new Error(String(err)));
          }
        }
      );
    }
  }

  private handleTaskTimeout(task: PendingTask): void {
    if (task.settled) return;
    task.settled = true;
    task.timeoutTimer = undefined;
    this.failedTasks += 1;

    // 1. Check if still sitting in pending queue
    const qIdx = this.pendingQueue.indexOf(task);
    if (qIdx >= 0) {
      this.pendingQueue.splice(qIdx, 1);
      task.reject(new Error(`Worker task ${task.type} timed out in queue after ${task.timeoutMs}ms`));
      return;
    }

    // 2. Otherwise it was executing on a wedged worker slot: terminate & replace that worker
    for (const slot of this.slots) {
      if (slot.currentTask === task) {
        slot.currentTask = null;
        slot.busy = false;
        slot.intentionalTerminate = true;
        this.slots.delete(slot);
        void slot.worker.terminate();
        if (!this.closed && !this.degradedInline) {
          this.spawnWorker();
        }
        break;
      }
    }

    task.reject(new Error(`Worker task ${task.type} timed out after ${task.timeoutMs}ms`));
  }

  private dispatchNext(): void {
    if (this.closed || this.degradedInline || this.pendingQueue.length === 0) return;

    for (const slot of this.slots) {
      if (this.pendingQueue.length === 0) break;
      if (!slot.ready || slot.busy || slot.intentionalTerminate) continue;

      const task = this.pendingQueue.shift()!;
      if (task.settled) continue;

      slot.busy = true;
      slot.currentTask = task;
      slot.worker.ref();

      const msg: WorkerRequestMessage = {
        taskId: task.taskId,
        type: task.type,
        payload: task.payload,
      };
      try {
        slot.worker.postMessage(msg);
      } catch (err) {
        slot.busy = false;
        slot.currentTask = null;
        if (task.timeoutTimer) clearTimeout(task.timeoutTimer);
        if (!task.settled) {
          task.settled = true;
          this.failedTasks += 1;
          task.reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    }
  }

  private refWorkersForPendingWork(): void {
    for (const slot of this.slots) {
      if (!slot.intentionalTerminate) {
        slot.worker.ref();
      }
    }
  }

  private countReadyWorkers(): number {
    let count = 0;
    for (const slot of this.slots) {
      if (slot.ready && !slot.intentionalTerminate) {
        count += 1;
      }
    }
    return count;
  }

  private notifyReadyWaiters(ready: boolean): void {
    if (!ready) {
      while (this.readyWaiters.length > 0) {
        this.readyWaiters.shift()!.done(false);
      }
      return;
    }
    const readyCount = this.countReadyWorkers();
    for (let i = this.readyWaiters.length - 1; i >= 0; i--) {
      if (readyCount >= this.readyWaiters[i].target) {
        const waiter = this.readyWaiters.splice(i, 1)[0];
        waiter.done(true);
      }
    }
  }

  private recordDuration(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    this.durationRing[this.durationWriteIdx] = durationMs;
    this.durationWriteIdx = (this.durationWriteIdx + 1) % DURATION_RING_SIZE;
    if (this.durationCount < DURATION_RING_SIZE) {
      this.durationCount += 1;
    }
  }

  private computeDurationMetrics(): { avgMs: number; p95Ms: number } {
    const n = this.durationCount;
    if (n === 0) return { avgMs: 0, p95Ms: 0 };

    const samples = new Array<number>(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const v = this.durationRing[i];
      samples[i] = v;
      sum += v;
    }
    samples.sort((a, b) => a - b);
    const p95Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));
    return {
      avgMs: round3(sum / n),
      p95Ms: round3(samples[p95Idx]),
    };
  }
}
