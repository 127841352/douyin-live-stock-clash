import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectEnvFiles } from './loadEnv.js';

// Load optional local `.env` BEFORE reading UV_THREADPOOL_SIZE or importing I/O modules.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
loadProjectEnvFiles(path.resolve(__dirname, '../..'));

// Auto-tune libuv threadpool BEFORE loading Express/WS/SQLite/fs server I/O modules
// so async fs, crypto, and DNS operations scale across all physical CPU cores (e.g. 10 on Apple M4).
const cpuCores = os.availableParallelism();
if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = String(Math.min(16, Math.max(4, cpuCores)));
}
const uvThreadpoolSize = Number(process.env.UV_THREADPOOL_SIZE);

const [{ APP_NAME_EN, APP_NAME_ZH, PORTS }, { createLiveStockServer }] = await Promise.all([
  import('@livestock/shared'),
  import('./wsAndHttp.js'),
]);

const port = Number(process.env.PORT ?? PORTS.SERVER);
const host = process.env.HOST ?? '0.0.0.0';
const dbPath = process.env.DB_PATH || undefined;

const server = createLiveStockServer({
  port: Number.isFinite(port) && port > 0 ? port : PORTS.SERVER,
  host,
  dbPath,
});

server
  .start()
  .then(async ({ port: boundPort }) => {
    await server.workerPool.waitUntilReady(1500);
    const poolStats = server.workerPool.getStats();
    console.log(`\n🚀 ${APP_NAME_ZH} (${APP_NAME_EN}) Server running on http://127.0.0.1:${boundPort}`);
    console.log(
      `   • Multi-Core Engine:  ${cpuCores} CPU cores | UV_THREADPOOL_SIZE=${uvThreadpoolSize} | worker_threads=${poolStats.activeWorkers}/${poolStats.workerCount}${poolStats.degradedInline ? ' (degraded-inline)' : ''}`
    );
    console.log(`   • Health API:         http://127.0.0.1:${boundPort}/api/health`);
    console.log(`   • Perf Telemetry API: http://127.0.0.1:${boundPort}/api/perf`);
    console.log(`   • Stage WS:           ws://127.0.0.1:${boundPort}/ws/stage`);
    console.log(`   • Console WS:         ws://127.0.0.1:${boundPort}/ws/console`);
    console.log(`   • Bridge Daemon WS:   ws://127.0.0.1:${boundPort}/ws/bridge`);
    console.log(`   • Direct dycast WS:   ws://127.0.0.1:${boundPort}/ws/bridge/dycast`);
    console.log(`   • HTTP Ingest:        http://127.0.0.1:${boundPort}/api/bridge/ingest\n`);
  })
  .catch((err) => {
    console.error('Failed to start LiveStock server:', err);
    process.exit(1);
  });

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}, shutting down LiveStock server cleanly...`);
  try {
    await server.close();
  } finally {
    process.exit(0);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
