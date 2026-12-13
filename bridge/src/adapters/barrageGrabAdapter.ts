/**
 * WebSocket Client Adapter for `ape-byte/DouyinBarrageGrab` (default ws://127.0.0.1:8888).
 *
 * Parses double-JSON `BarrageMsgPack` frames and applies LRU message deduplication.
 * Trusts DouyinBarrageGrab's pre-computed incremental `GiftCount` (does not re-delta).
 */

import type { BridgeAdapterConfig } from '@livestock/shared';
import { MsgDeduplicator } from '../dedup.js';
import { parseBarrageGrabPack } from '../parsers/barrageGrabParser.js';
import { BaseWsAdapter, type BridgeAdapterCallbacks } from './baseAdapter.js';

export const DEFAULT_BARRAGE_GRAB_URL = 'ws://127.0.0.1:8888';

export interface BarrageGrabAdapterOptions {
  config: BridgeAdapterConfig;
  callbacks: BridgeAdapterCallbacks;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  livenessTimeoutMs?: number;
}

export class DouyinBarrageGrabAdapter extends BaseWsAdapter {
  private readonly deduplicator = new MsgDeduplicator();

  constructor(options: BarrageGrabAdapterOptions) {
    const endpoint =
      options.config.wsUrl?.trim() || DEFAULT_BARRAGE_GRAB_URL;
    super({
      adapter: 'douyin-barrage-grab',
      endpoint,
      roomId: options.config.roomId,
      autoReconnect: options.config.autoReconnect ?? true,
      baseReconnectMs: options.baseReconnectMs,
      maxReconnectMs: options.maxReconnectMs,
      livenessTimeoutMs: options.livenessTimeoutMs,
      callbacks: options.callbacks,
    });
  }

  protected handleRawMessage(rawText: string): void {
    const event = parseBarrageGrabPack(rawText, {
      defaultRoomId: this.roomId,
    });
    if (!event) return;

    if (this.deduplicator.isDuplicate('douyin-barrage-grab', event.msgId)) {
      return;
    }

    this.callbacks.onEvents([event]);
  }
}
