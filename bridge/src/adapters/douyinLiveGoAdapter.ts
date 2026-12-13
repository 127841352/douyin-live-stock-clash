/**
 * WebSocket Client Adapter for `jwwsjlm/douyinLive` Go binary
 * (`ws://127.0.0.1:1088/ws/<roomId>`).
 *
 * Key verified protocol requirements:
 * - Optional `Authorization: Bearer <token>` handshake header.
 * - Sends text `"ping"` every 30s; server replies `"pong"`.
 * - On `ROOM_OFFLINE` / `ROOM_ENDED` / `ROOM_STATUS_UNKNOWN`, keeps the socket
 *   open and uses slow backoff (>=30s..120s) if disconnected, avoiding rapid
 *   reconnects that trigger Douyin CAPTCHA.
 * - Applies `GiftTracker` + `MsgDeduplicator`.
 */

import type WebSocket from 'ws';
import type { BridgeAdapterConfig } from '@livestock/shared';
import { GiftTracker, MsgDeduplicator } from '../dedup.js';
import { parseDouyinLiveGoFrame } from '../parsers/douyinLiveGoParser.js';
import {
  BaseWsAdapter,
  computeBackoffMs,
  type BridgeAdapterCallbacks,
} from './baseAdapter.js';

export const DEFAULT_DOUYIN_LIVE_GO_URL = 'ws://127.0.0.1:1088/ws';
export const DEFAULT_DOUYIN_LIVE_GO_HEARTBEAT_MS = 30_000;

export function buildDouyinLiveGoWsUrl(
  wsUrl?: string,
  roomId?: string
): string {
  const base = (wsUrl?.trim() || DEFAULT_DOUYIN_LIVE_GO_URL).replace(/\/+$/, '');
  const trimmedRoom = roomId?.trim();
  if (!trimmedRoom) return base;

  const encodedRoom = encodeURIComponent(trimmedRoom);
  if (base.endsWith(`/${encodedRoom}`) || base.endsWith(`/${trimmedRoom}`)) {
    return base;
  }
  return `${base}/${encodedRoom}`;
}

export interface DouyinLiveGoAdapterOptions {
  config: BridgeAdapterConfig;
  callbacks: BridgeAdapterCallbacks;
  heartbeatIntervalMs?: number;
  livenessTimeoutMs?: number;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  offlineBackoffBaseMs?: number;
  offlineBackoffMaxMs?: number;
}

const OFFLINE_CODES = new Set([
  'ROOM_OFFLINE',
  'ROOM_ENDED',
  'ROOM_NOT_FOUND',
  'ROOM_STATUS_UNKNOWN',
]);

export class DouyinLiveGoAdapter extends BaseWsAdapter {
  private readonly giftTracker = new GiftTracker();
  private readonly deduplicator = new MsgDeduplicator();
  private readonly offlineBackoffBaseMs: number;
  private readonly offlineBackoffMaxMs: number;
  private offlineBackoffActive = false;
  private lastSystemCode?: string;

  constructor(options: DouyinLiveGoAdapterOptions) {
    const endpoint = buildDouyinLiveGoWsUrl(
      options.config.wsUrl,
      options.config.roomId
    );
    const token = options.config.authToken?.trim();
    const headers: Record<string, string> | undefined = token
      ? {
          Authorization: token.toLowerCase().startsWith('bearer ')
            ? token
            : `Bearer ${token}`,
        }
      : undefined;

    super({
      adapter: 'douyin-live-go',
      endpoint,
      roomId: options.config.roomId,
      autoReconnect: options.config.autoReconnect ?? true,
      headers,
      heartbeatIntervalMs:
        options.heartbeatIntervalMs ?? DEFAULT_DOUYIN_LIVE_GO_HEARTBEAT_MS,
      livenessTimeoutMs: options.livenessTimeoutMs,
      baseReconnectMs: options.baseReconnectMs,
      maxReconnectMs: options.maxReconnectMs,
      callbacks: options.callbacks,
    });

    this.offlineBackoffBaseMs = options.offlineBackoffBaseMs ?? 30_000;
    this.offlineBackoffMaxMs = options.offlineBackoffMaxMs ?? 120_000;
  }

  public isOfflineBackoffActive(): boolean {
    return this.offlineBackoffActive;
  }

  public getLastSystemCode(): string | undefined {
    return this.lastSystemCode;
  }

  protected override sendHeartbeat(socket: WebSocket): void {
    socket.send('ping');
  }

  protected override getReconnectDelayMs(attempt: number): number {
    if (this.offlineBackoffActive) {
      return computeBackoffMs(
        attempt,
        this.offlineBackoffBaseMs,
        this.offlineBackoffMaxMs,
        0.1
      );
    }
    return super.getReconnectDelayMs(attempt);
  }

  protected handleRawMessage(rawText: string): void {
    const result = parseDouyinLiveGoFrame(rawText, {
      giftTracker: this.giftTracker,
      deduplicator: this.deduplicator,
      defaultRoomId: this.roomId,
    });

    if (result.isPong) {
      return;
    }

    if (result.systemStatus) {
      const { code } = result.systemStatus;
      this.lastSystemCode = code;

      if (code === 'ROOM_ONLINE') {
        this.offlineBackoffActive = false;
        this.reconnectAttempt = 0;
        this.log('info', `Room status: ${code}`);
        this.updateStatus('CONNECTED');
      } else if (OFFLINE_CODES.has(code)) {
        // Keep the existing WS open — do NOT close/rapid-reconnect (avoids Douyin CAPTCHA)!
        this.offlineBackoffActive = true;
        this.log(
          'warn',
          `Room status: ${code} — keeping WS open and enabling slow backoff`
        );
        this.updateStatus('CONNECTED', `Room status: ${code}`);
      }
    }

    if (result.event) {
      this.callbacks.onEvents([result.event]);
    }
  }
}
