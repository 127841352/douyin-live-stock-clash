/**
 * CLI entrypoint for `@livestock/bridge`.
 *
 * Examples:
 *   npm run dev:bridge
 *   npm run dev:bridge -- --adapter dyhub --room 516466932480
 *   npm run dev:bridge -- --adapter douyin-barrage-grab --url ws://127.0.0.1:8888
 *   npm run dev:bridge -- --adapter douyin-live-go --room 516466932480 --token my-key
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { BridgeAdapterConfig, BridgeAdapterType } from '@livestock/shared';
import {
  BridgeDaemonClient,
  DEFAULT_SERVER_BRIDGE_WS,
} from './bridgeClient.js';

export interface ParsedCliArgs {
  serverWsUrl: string;
  adapter?: BridgeAdapterType;
  wsUrl?: string;
  roomId?: string;
  authToken?: string;
  help: boolean;
}

const VALID_ADAPTERS = new Set<string>([
  'simulator',
  'douyin-barrage-grab',
  'dycast',
  'dyhub',
  'douyin-live-go',
  'browser-ingest',
]);

export function parseCliArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): ParsedCliArgs {
  const result: ParsedCliArgs = {
    serverWsUrl: env.LIVESTOCK_SERVER_WS || DEFAULT_SERVER_BRIDGE_WS,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];

    if (arg === '--help' || arg === '-h') {
      result.help = true;
      continue;
    }

    const readVal = (): string | undefined => {
      if (arg.includes('=')) {
        return arg.slice(arg.indexOf('=') + 1);
      }
      if (next !== undefined && !next.startsWith('-')) {
        i++;
        return next;
      }
      return undefined;
    };

    if (arg === '--server' || arg.startsWith('--server=')) {
      const val = readVal();
      if (val) result.serverWsUrl = val;
    } else if (arg === '--adapter' || arg.startsWith('--adapter=')) {
      const val = readVal();
      if (val && VALID_ADAPTERS.has(val)) {
        result.adapter = val as BridgeAdapterType;
      }
    } else if (arg === '--url' || arg.startsWith('--url=')) {
      const val = readVal();
      if (val) result.wsUrl = val;
    } else if (arg === '--room' || arg.startsWith('--room=')) {
      const val = readVal();
      if (val) result.roomId = val;
    } else if (arg === '--token' || arg.startsWith('--token=')) {
      const val = readVal();
      if (val) result.authToken = val;
    }
  }

  return result;
}

function printHelp(): void {
  console.log(`
@livestock/bridge — 能量大乱斗 · Energy Clash Arena Douyin Live Event Bridge

Usage:
  tsx src/cli.ts [options]

Options:
  --server <url>     Server /ws/bridge URL (default: ${DEFAULT_SERVER_BRIDGE_WS})
  --adapter <type>   Outbound adapter: douyin-barrage-grab | dyhub | douyin-live-go
                     (omit to run in standby and configure live from Host Console)
  --url <wsUrl>      Override upstream Douyin bridge WebSocket URL
  --room <roomId>    Douyin live roomId / web_rid (for dyhub / douyin-live-go)
  --token <token>    Optional Bearer token (for douyin-live-go)
  -h, --help         Show this help message

Examples:
  # Standby mode (configure dynamically from Host Console /console)
  npm run dev:bridge

  # macOS recommended: ymstar/dyhub (Chrome CDP)
  npm run dev:bridge -- --adapter dyhub --url ws://127.0.0.1:8757/ws --room 516466932480

  # macOS/Win native Go binary: jwwsjlm/douyinLive
  npm run dev:bridge -- --adapter douyin-live-go --url ws://127.0.0.1:1088/ws --room 516466932480

  # Windows standard: ape-byte/DouyinBarrageGrab
  npm run dev:bridge -- --adapter douyin-barrage-grab --url ws://127.0.0.1:8888
`);
}

function loadBridgeEnvFiles(): void {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
  if (typeof process.loadEnvFile !== 'function') return;
  const cliDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(process.cwd(), '.env'), path.resolve(cliDir, '../..', '.env')];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (fs.existsSync(candidate)) {
      process.loadEnvFile(candidate);
    }
  }
}

export function runCli(argv = process.argv.slice(2)): BridgeDaemonClient | null {
  loadBridgeEnvFiles();
  const args = parseCliArgs(argv);
  if (args.help) {
    printHelp();
    return null;
  }

  let initialConfig: BridgeAdapterConfig | undefined;
  if (args.adapter) {
    initialConfig = {
      adapter: args.adapter,
      ...(args.wsUrl ? { wsUrl: args.wsUrl } : {}),
      ...(args.roomId ? { roomId: args.roomId } : {}),
      ...(args.authToken ? { authToken: args.authToken } : {}),
      autoReconnect: true,
    };
  }

  const client = new BridgeDaemonClient({
    serverWsUrl: args.serverWsUrl,
    initialConfig,
  });

  const shutdown = (signal: string) => {
    console.log(`[livestock-bridge] Received ${signal}, shutting down...`);
    client.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  client.start();
  return client;
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  runCli();
}
