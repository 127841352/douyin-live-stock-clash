import crypto from 'node:crypto';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { isMainThread, parentPort, threadId } from 'node:worker_threads';
import type { BgmCatalogResponse, LiveEvent } from '@livestock/shared';
import { scanBgmDirectory } from '../bgmCatalog.js';
import {
  GiftComboTracker,
  MAX_INGEST_BATCH,
  extractBrowserIngestHeartbeats,
  parseHttpIngestBody,
  safeJsonParse,
  type ParsedBrowserHeartbeat,
} from '../dycastIngress.js';

export type WalCheckpointMode = 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE';

const ALLOWED_WAL_MODES = new Set<WalCheckpointMode>(['PASSIVE', 'FULL', 'RESTART', 'TRUNCATE']);

export interface ParseIngestBatchPayload {
  body?: unknown;
  rawJson?: string;
  now: number;
}

export interface ParseIngestBatchResult {
  ok: boolean;
  error?: string;
  statusCode?: number;
  events: LiveEvent[];
  heartbeats: ParsedBrowserHeartbeat[];
  rawCount: number;
  threadId: number;
}

export interface ScanBgmDirPayload {
  bgmDir: string;
  maxDepth?: number;
  now?: number;
}

export interface ScanBgmDirResult extends BgmCatalogResponse {
  threadId: number;
}

export interface SqliteWalCheckpointPayload {
  dbPath: string;
  mode?: WalCheckpointMode;
}

export interface SqliteWalCheckpointResult {
  skipped: boolean;
  mode: WalCheckpointMode;
  busy: number;
  log: number;
  checkpointed: number;
  durationMs: number;
  threadId: number;
}

export interface BenchHashPayload {
  items: string[];
  rounds?: number;
}

export interface BenchHashResult {
  hashes: string[];
  count: number;
  rounds: number;
  durationMs: number;
  threadId: number;
}

export interface StressSimPayload {
  traders: number;
  ticks: number;
  seed?: number;
}

export interface StressSimResult {
  checksum: number;
  processedOps: number;
  durationMs: number;
  threadId: number;
}

export interface WorkerTaskPayloads {
  PARSE_INGEST_BATCH: ParseIngestBatchPayload;
  SCAN_BGM_DIR: ScanBgmDirPayload;
  SQLITE_WAL_CHECKPOINT: SqliteWalCheckpointPayload;
  BENCH_HASH: BenchHashPayload;
  STRESS_SIM: StressSimPayload;
}

export interface WorkerTaskResults {
  PARSE_INGEST_BATCH: ParseIngestBatchResult;
  SCAN_BGM_DIR: ScanBgmDirResult;
  SQLITE_WAL_CHECKPOINT: SqliteWalCheckpointResult;
  BENCH_HASH: BenchHashResult;
  STRESS_SIM: StressSimResult;
}

export type WorkerTaskType = keyof WorkerTaskPayloads;

export interface WorkerRequestMessage<K extends WorkerTaskType = WorkerTaskType> {
  taskId: number;
  type: K;
  payload: WorkerTaskPayloads[K];
}

export type WorkerResponseMessage =
  | { kind: 'ready'; threadId: number }
  | {
      kind: 'result';
      taskId: number;
      threadId: number;
      durationMs: number;
      result: WorkerTaskResults[WorkerTaskType];
    }
  | {
      kind: 'error';
      taskId: number;
      threadId: number;
      durationMs: number;
      error: string;
    };

function round3(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

function runParseIngestBatch(payload: ParseIngestBatchPayload): ParseIngestBatchResult {
  let body: unknown = payload.body;
  if (typeof payload.rawJson === 'string') {
    const parsed = safeJsonParse<unknown>(payload.rawJson);
    if (parsed === null) {
      return {
        ok: false,
        error: 'Malformed JSON request body',
        statusCode: 400,
        events: [],
        heartbeats: [],
        rawCount: 0,
        threadId,
      };
    }
    body = parsed;
  }

  const rawBatch = Array.isArray(body)
    ? body
    : body &&
        typeof body === 'object' &&
        Array.isArray((body as { events?: unknown }).events)
      ? (body as { events: unknown[] }).events
      : null;

  if (rawBatch && rawBatch.length > MAX_INGEST_BATCH) {
    return {
      ok: false,
      error: `Ingest batch size ${rawBatch.length} exceeds MAX_INGEST_BATCH (${MAX_INGEST_BATCH})`,
      statusCode: 400,
      events: [],
      heartbeats: [],
      rawCount: rawBatch.length,
      threadId,
    };
  }

  const now = Number.isFinite(payload.now) && payload.now > 0 ? payload.now : Date.now();
  const heartbeats = extractBrowserIngestHeartbeats(body, now);
  const events = parseHttpIngestBody(body, new GiftComboTracker(), now);
  const rawCount = rawBatch ? rawBatch.length : body && typeof body === 'object' ? 1 : 0;

  return {
    ok: true,
    events,
    heartbeats,
    rawCount,
    threadId,
  };
}

function runScanBgmDir(payload: ScanBgmDirPayload): ScanBgmDirResult {
  const catalog = scanBgmDirectory(payload.bgmDir, {
    maxDepth: payload.maxDepth,
    now: payload.now,
  });
  return {
    ...catalog,
    threadId,
  };
}

async function runSqliteWalCheckpoint(
  payload: SqliteWalCheckpointPayload
): Promise<SqliteWalCheckpointResult> {
  const mode: WalCheckpointMode =
    payload.mode && ALLOWED_WAL_MODES.has(payload.mode) ? payload.mode : 'PASSIVE';

  if (!payload.dbPath || payload.dbPath === ':memory:' || !fs.existsSync(payload.dbPath)) {
    return {
      skipped: true,
      mode,
      busy: 0,
      log: 0,
      checkpointed: 0,
      durationMs: 0,
      threadId,
    };
  }

  const start = performance.now();
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(payload.dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 2000;');
    const row = db
      .prepare(`PRAGMA wal_checkpoint(${mode});`)
      .get() as { busy?: number; log?: number; checkpointed?: number } | undefined;
    return {
      skipped: false,
      mode,
      busy: Number(row?.busy ?? 0),
      log: Number(row?.log ?? 0),
      checkpointed: Number(row?.checkpointed ?? 0),
      durationMs: round3(performance.now() - start),
      threadId,
    };
  } finally {
    db.close();
  }
}

function runBenchHash(payload: BenchHashPayload): BenchHashResult {
  const start = performance.now();
  const items = Array.isArray(payload.items) ? payload.items : [];
  const rounds = Number.isFinite(payload.rounds)
    ? Math.max(1, Math.min(50_000, Math.floor(payload.rounds!)))
    : 1;

  const hashes: string[] = new Array(items.length);
  for (let i = 0; i < items.length; i++) {
    let digest = String(items[i]);
    for (let r = 0; r < rounds; r++) {
      digest = crypto.createHash('sha256').update(digest).digest('hex');
    }
    hashes[i] = digest;
  }

  return {
    hashes,
    count: hashes.length,
    rounds,
    durationMs: round3(performance.now() - start),
    threadId,
  };
}

function runStressSim(payload: StressSimPayload): StressSimResult {
  const start = performance.now();
  const traders = Math.max(1, Math.min(50_000, Math.floor(payload.traders || 100)));
  const ticks = Math.max(1, Math.min(5_000, Math.floor(payload.ticks || 10)));
  let state = (Math.floor(payload.seed ?? 1337) >>> 0) || 1337;
  let price = 100.0;
  let checksum = 0;

  for (let tick = 0; tick < ticks; tick++) {
    // Deterministic xorshift32 price walk
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const step = ((state >>> 0) / 0xffffffff - 0.5) * 0.02;
    price = Math.max(1, price * (1 + step));

    for (let i = 0; i < traders; i++) {
      const side = (i & 1) === 0 ? 1 : -1;
      const entry = 100 + ((i % 17) - 8) * 0.25;
      const shares = 10 + (i % 5);
      const pnl = side * (price - entry) * shares;
      checksum += pnl * 1e-6;
    }
  }

  return {
    checksum: round3(checksum),
    processedOps: traders * ticks,
    durationMs: round3(performance.now() - start),
    threadId,
  };
}

/**
 * Shared compute task dispatcher used both inside OS worker threads and for
 * seamless in-process inline fallback when workers are disabled or degraded.
 */
export async function executeComputeTask<K extends WorkerTaskType>(
  type: K,
  payload: WorkerTaskPayloads[K]
): Promise<WorkerTaskResults[K]> {
  switch (type) {
    case 'PARSE_INGEST_BATCH':
      return runParseIngestBatch(payload as ParseIngestBatchPayload) as WorkerTaskResults[K];
    case 'SCAN_BGM_DIR':
      return runScanBgmDir(payload as ScanBgmDirPayload) as WorkerTaskResults[K];
    case 'SQLITE_WAL_CHECKPOINT':
      return (await runSqliteWalCheckpoint(
        payload as SqliteWalCheckpointPayload
      )) as WorkerTaskResults[K];
    case 'BENCH_HASH':
      return runBenchHash(payload as BenchHashPayload) as WorkerTaskResults[K];
    case 'STRESS_SIM':
      return runStressSim(payload as StressSimPayload) as WorkerTaskResults[K];
    default:
      throw new Error(`Unsupported worker task type: ${String(type)}`);
  }
}

if (!isMainThread && parentPort) {
  const port = parentPort;

  port.on('message', (msg: WorkerRequestMessage) => {
    const start = performance.now();
    void executeComputeTask(msg.type, msg.payload)
      .then((result) => {
        const response: WorkerResponseMessage = {
          kind: 'result',
          taskId: msg.taskId,
          threadId,
          durationMs: round3(performance.now() - start),
          result,
        };
        port.postMessage(response);
      })
      .catch((err) => {
        const response: WorkerResponseMessage = {
          kind: 'error',
          taskId: msg.taskId,
          threadId,
          durationMs: round3(performance.now() - start),
          error: err instanceof Error ? err.message : String(err),
        };
        port.postMessage(response);
      });
  });

  const readyMsg: WorkerResponseMessage = { kind: 'ready', threadId };
  port.postMessage(readyMsg);
}
