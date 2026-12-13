import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ApiResponse,
  BridgeStatusSummary,
  CareerLeaderboardEntry,
  ClientToServerMessage,
  GameStateSnapshot,
  ServerToClientMessage,
  StageEffectEvent,
  WealthLeaderboardEntry,
} from '@livestock/shared';
import {
  isSameBridgeStatus,
  isSameSnapshotTick,
  subscribeSharedStream,
} from './workerSocketBridge';

export type StageSocketState = 'connecting' | 'connected' | 'reconnecting';

export type StageEffectListener = (effect: StageEffectEvent) => void;

export interface UseStageSocketResult {
  snapshot: GameStateSnapshot | null;
  careerLeaderboard: CareerLeaderboardEntry[];
  wealthLeaderboard: WealthLeaderboardEntry[];
  bridgeStatus: BridgeStatusSummary | null;
  connectionState: StageSocketState;
  lastUpdatedAt: number;
  subscribeEffects: (listener: StageEffectListener) => () => void;
}

export const STAGE_WS_HEARTBEAT_INTERVAL_MS = 15_000;
export const STAGE_WS_LIVENESS_TIMEOUT_MS = 40_000;

export interface StageSocketController {
  dispose: () => void;
}

export interface StageSocketCallbacks {
  onStateChange: (state: StageSocketState) => void;
  onMessage: (msg: ServerToClientMessage) => void;
}

function buildStageWsUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/stage`;
}

function detachAndCloseSocket(
  socket: WebSocket | null,
  code?: number,
  reason?: string
): void {
  if (!socket) return;
  socket.onopen = null;
  socket.onmessage = null;
  socket.onerror = null;
  socket.onclose = null;
  try {
    if (code !== undefined) {
      socket.close(code, reason);
    } else {
      socket.close();
    }
  } catch {
    // Ignore close errors on already-closed or half-open sockets
  }
}

export function createStageSocketConnection(
  wsUrl: string,
  callbacks: StageSocketCallbacks
): StageSocketController {
  let disposed = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let retryAttempt = 0;

  const clearTimers = () => {
    if (reconnectTimer !== null) {
      globalThis.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer !== null) {
      globalThis.clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const sendFrame = (socket: WebSocket, msg: ClientToServerMessage) => {
    if (socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify(msg));
      } catch {
        // Ignore transient send errors; liveness watchdog or onclose handles recovery
      }
    }
  };

  const scheduleReconnect = () => {
    if (disposed) return;
    retryAttempt += 1;
    callbacks.onStateChange('reconnecting');
    const delay = Math.min(6000, 500 * Math.pow(1.65, Math.min(retryAttempt - 1, 6)));
    reconnectTimer = globalThis.setTimeout(() => {
      connect();
    }, delay);
  };

  const connect = () => {
    if (disposed) return;
    clearTimers();
    callbacks.onStateChange(retryAttempt === 0 ? 'connecting' : 'reconnecting');

    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      scheduleReconnect();
      return;
    }
    ws = socket;

    let lastServerActivityAt = Date.now();
    let socketClosed = false;

    const handleSocketClose = () => {
      if (socketClosed || disposed || ws !== socket) return;
      socketClosed = true;
      ws = null;
      clearTimers();
      scheduleReconnect();
    };

    socket.onopen = () => {
      if (disposed || ws !== socket) {
        detachAndCloseSocket(socket);
        return;
      }
      retryAttempt = 0;
      lastServerActivityAt = Date.now();
      callbacks.onStateChange('connected');
      sendFrame(socket, { type: 'request:snapshot' });
      sendFrame(socket, { type: 'request:career_leaderboard', limit: 20 });
      sendFrame(socket, { type: 'request:wealth_leaderboard', limit: 20 });

      pingTimer = globalThis.setInterval(() => {
        if (disposed || ws !== socket) return;
        if (socket.readyState === WebSocket.OPEN) {
          if (Date.now() - lastServerActivityAt > STAGE_WS_LIVENESS_TIMEOUT_MS) {
            detachAndCloseSocket(socket, 4000, 'Liveness watchdog timeout');
            handleSocketClose();
            return;
          }
          sendFrame(socket, { type: 'ping', ts: Date.now() });
        }
      }, STAGE_WS_HEARTBEAT_INTERVAL_MS);
    };

    socket.onmessage = (event) => {
      if (disposed || ws !== socket || typeof event.data !== 'string') return;
      let parsed: ServerToClientMessage;
      try {
        parsed = JSON.parse(event.data) as ServerToClientMessage;
      } catch {
        return;
      }
      lastServerActivityAt = Date.now();
      callbacks.onMessage(parsed);
    };

    socket.onerror = () => {
      // onclose or liveness watchdog will trigger backoff reconnect
    };

    socket.onclose = () => {
      handleSocketClose();
    };
  };

  connect();

  return {
    dispose: () => {
      disposed = true;
      clearTimers();
      const prev = ws;
      ws = null;
      detachAndCloseSocket(prev);
    },
  };
}

export function useStageSocket(): UseStageSocketResult {
  const [snapshot, setSnapshot] = useState<GameStateSnapshot | null>(null);
  const [careerLeaderboard, setCareerLeaderboard] = useState<CareerLeaderboardEntry[]>([]);
  const [wealthLeaderboard, setWealthLeaderboard] = useState<WealthLeaderboardEntry[]>([]);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatusSummary | null>(null);
  const [connectionState, setConnectionState] = useState<StageSocketState>('connecting');
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number>(0);

  const listenersRef = useRef<Set<StageEffectListener>>(new Set());
  const lastSnapshotRef = useRef<GameStateSnapshot | null>(null);

  const subscribeEffects = useCallback((listener: StageEffectListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  useEffect(() => {
    let disposed = false;

    // Fast HTTP bootstrap so Stage paints immediately even before WS handshake completes
    const bootstrap = async () => {
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        if (!res.ok || disposed) return;
        const json = (await res.json()) as ApiResponse<GameStateSnapshot>;
        if (json.ok && json.data && !disposed) {
          const bootstrapped = json.data;
          if (!lastSnapshotRef.current) {
            lastSnapshotRef.current = bootstrapped;
          }
          setSnapshot((prev) => prev ?? bootstrapped);
          setBridgeStatus((prev) => prev ?? bootstrapped.bridge ?? null);
          setLastUpdatedAt((prev) => (prev === 0 ? Date.now() : prev));
        }
      } catch {
        // Ignore bootstrap failures; WebSocket reconnect loop handles recovery
      }
    };
    void bootstrap();

    const wsUrl = buildStageWsUrl();
    const controller = subscribeSharedStream(wsUrl, {
      heartbeatMs: STAGE_WS_HEARTBEAT_INTERVAL_MS,
      livenessMs: STAGE_WS_LIVENESS_TIMEOUT_MS,
      reconnectBaseMs: 500,
      reconnectFactor: 1.65,
      reconnectMaxMs: 6000,
      initialRequests: [
        { type: 'request:snapshot' },
        { type: 'request:career_leaderboard', limit: 20 },
        { type: 'request:wealth_leaderboard', limit: 20 },
      ],
      createFallback: (fbCallbacks) =>
        createStageSocketConnection(wsUrl, {
          onStateChange: fbCallbacks.onStateChange,
          onMessage: fbCallbacks.onMessage,
        }),
      onStateChange: (state) => {
        if (disposed || state === 'closed') return;
        setConnectionState((prev) => (prev === state ? prev : state));
      },
      onMessage: (parsed) => {
        if (disposed) return;
        switch (parsed.type) {
          case 'state:snapshot': {
            const nextSnap = parsed.payload;
            if (isSameSnapshotTick(lastSnapshotRef.current, nextSnap)) {
              break;
            }
            lastSnapshotRef.current = nextSnap;
            setSnapshot(nextSnap);
            setBridgeStatus((prev) =>
              isSameBridgeStatus(prev, nextSnap.bridge) ? prev : nextSnap.bridge
            );
            setLastUpdatedAt(Date.now());
            break;
          }
          case 'stage:effect': {
            const effect = parsed.payload;
            for (const listener of listenersRef.current) {
              try {
                listener(effect);
              } catch {
                // Keep other VFX/audio subscribers resilient
              }
            }
            break;
          }
          case 'career:leaderboard': {
            setCareerLeaderboard(parsed.payload);
            break;
          }
          case 'wealth:leaderboard': {
            setWealthLeaderboard(parsed.payload);
            break;
          }
          case 'bridge:status': {
            setBridgeStatus((prev) =>
              isSameBridgeStatus(prev, parsed.payload) ? prev : parsed.payload
            );
            break;
          }
          case 'pong':
          case 'console:event_log':
            break;
        }
      },
    });

    return () => {
      disposed = true;
      controller.dispose();
    };
  }, []);

  return {
    snapshot,
    careerLeaderboard,
    wealthLeaderboard,
    bridgeStatus,
    connectionState,
    lastUpdatedAt,
    subscribeEffects,
  };
}
