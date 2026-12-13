/**
 * WebSocket Client Adapter for `ymstar/dyhub` (macOS #1 recommended CDP bridge).
 *
 * Connects to `ws://127.0.0.1:8757/ws?roomId=<id>&types=chat,gift,member,like,follow,room,roomStatus`,
 * tracks `__hello`/`__connecting`/`__connected`/`__error` control frames,
 * and applies `GiftTracker` + `MsgDeduplicator`.
 */

import type { BridgeAdapterConfig } from '@livestock/shared';
import { GiftTracker, MsgDeduplicator } from '../dedup.js';
import { parseDyhubFrame } from '../parsers/dyhubParser.js';
import { BaseWsAdapter, type BridgeAdapterCallbacks } from './baseAdapter.js';

export const DEFAULT_DYHUB_URL = 'ws://127.0.0.1:8757/ws';
export const DEFAULT_DYHUB_TYPES =
  'chat,gift,member,like,follow,room,roomStatus';

export function buildDyhubWsUrl(wsUrl?: string, roomId?: string): string {
  const base = wsUrl?.trim() || DEFAULT_DYHUB_URL;
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    return base;
  }

  if (roomId && roomId.trim() && !parsed.searchParams.has('roomId')) {
    parsed.searchParams.set('roomId', roomId.trim());
  }
  if (!parsed.searchParams.has('types')) {
    parsed.searchParams.set('types', DEFAULT_DYHUB_TYPES);
  }

  // Keep commas readable for dyhub's types query parser
  return parsed.toString().replace(/%2C/gi, ',');
}

export interface DyhubAdapterOptions {
  config: BridgeAdapterConfig;
  callbacks: BridgeAdapterCallbacks;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  livenessTimeoutMs?: number;
}

export class DyhubAdapter extends BaseWsAdapter {
  private readonly giftTracker = new GiftTracker();
  private readonly deduplicator = new MsgDeduplicator();

  constructor(options: DyhubAdapterOptions) {
    const endpoint = buildDyhubWsUrl(
      options.config.wsUrl,
      options.config.roomId
    );
    super({
      adapter: 'dyhub',
      endpoint,
      roomId: options.config.roomId,
      autoReconnect: options.config.autoReconnect ?? true,
      baseReconnectMs: options.baseReconnectMs,
      maxReconnectMs: options.maxReconnectMs,
      livenessTimeoutMs: options.livenessTimeoutMs,
      callbacks: options.callbacks,
    });
  }

  protected override onSocketOpen(): void {
    // Wait for __connected if dyhub sends control handshake, but reset retry counter now
    // and mark CONNECTED immediately when no roomId handshake is pending.
    this.reconnectAttempt = 0;
    if (this.roomId) {
      this.updateStatus('CONNECTING');
    } else {
      this.updateStatus('CONNECTED');
    }
  }

  protected handleRawMessage(rawText: string): void {
    const result = parseDyhubFrame(rawText, {
      giftTracker: this.giftTracker,
      deduplicator: this.deduplicator,
      defaultRoomId: this.roomId,
    });

    if (result.control) {
      const ctrl = result.control;
      switch (ctrl.type) {
        case '__hello':
        case '__connecting':
          this.log('info', `Control frame ${ctrl.type} (room=${ctrl.roomId ?? this.roomId ?? '-'})`);
          this.updateStatus('CONNECTING');
          break;
        case '__connected':
          this.reconnectAttempt = 0;
          this.log('info', `Attached to Douyin room ${ctrl.roomId ?? this.roomId ?? '-'}`);
          this.updateStatus('CONNECTED');
          break;
        case '__error': {
          const errMsg = ctrl.error || 'dyhub reported collector error';
          this.log('error', `Control error: ${errMsg}`);
          this.updateStatus('ERROR', errMsg);
          break;
        }
        default:
          this.log('info', `Unhandled control frame: ${ctrl.type}`);
          break;
      }
      return;
    }

    if (result.event) {
      // If data events are flowing before __connected, ensure status reflects CONNECTED.
      if (this.getStatus().state !== 'CONNECTED') {
        this.reconnectAttempt = 0;
        this.updateStatus('CONNECTED');
      }
      this.callbacks.onEvents([result.event]);
    }
  }
}
