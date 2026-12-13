import type { BridgeStatusSummary } from '@livestock/shared';

export type BrowserIngestHealthPhase =
  | 'NOT_BROWSER_INGEST'
  | 'VERIFIED_LIVE'
  | 'AWAITING_HEARTBEAT'
  | 'ERROR'
  | 'DISCONNECTED';

export const BROWSER_INGEST_WAITING_BADGE = '⏳ 等待油猴心跳 / 尚未收到 Chrome 推送';
export const BROWSER_INGEST_VERIFIED_BADGE = '✓ 已收到油猴真机信号';
export const BROWSER_INGEST_GUIDANCE =
  '请在 Chrome 打开抖音直播间并刷新页面，确认右上角油猴胶囊变绿';

export const FOLLOW_GATE_REASSURANCE_NOTE =
  '仅拦截明确未关注观众 (followStatus=0)，使用 Chrome 油猴脚本或 dycast 接入时绝不误拦老粉丝';

export interface BrowserIngestDiagnostics {
  isBrowserIngest: boolean;
  phase: BrowserIngestHealthPhase;
  /** True ONLY when adapter === 'browser-ingest' && state === 'CONNECTED' && verifiedLiveFrame === true */
  isVerifiedLive: boolean;
  /** True when adapter === 'browser-ingest' && (state === 'CONNECTING' || (state === 'CONNECTED' && !verifiedLiveFrame)) */
  isAwaitingHeartbeat: boolean;
  badgeText: string;
  compactBadgeText: string;
  guidanceText: string;
  hookMode: string;
  domObservers: number;
  eventsReceived: number;
  lastHeartbeatAt: number | null;
  lastEventAt: number | null;
  lastSignalAt: number | null;
  secondsSinceHeartbeat: number | null;
  secondsSinceEvent: number | null;
  secondsSinceSignal: number | null;
}

export function isBridgeEffectivelyConnected(
  bridgeStatus: BridgeStatusSummary | null | undefined
): boolean {
  if (!bridgeStatus) return false;
  if (bridgeStatus.adapter === 'browser-ingest') {
    return bridgeStatus.state === 'CONNECTED' && bridgeStatus.verifiedLiveFrame === true;
  }
  return bridgeStatus.state === 'CONNECTED';
}

export function getBrowserIngestDiagnostics(
  bridgeStatus: BridgeStatusSummary | null | undefined,
  now = Date.now()
): BrowserIngestDiagnostics {
  if (!bridgeStatus || bridgeStatus.adapter !== 'browser-ingest') {
    return {
      isBrowserIngest: false,
      phase: 'NOT_BROWSER_INGEST',
      isVerifiedLive: false,
      isAwaitingHeartbeat: false,
      badgeText: '',
      compactBadgeText: '',
      guidanceText: '',
      hookMode: 'none',
      domObservers: 0,
      eventsReceived: 0,
      lastHeartbeatAt: null,
      lastEventAt: null,
      lastSignalAt: null,
      secondsSinceHeartbeat: null,
      secondsSinceEvent: null,
      secondsSinceSignal: null,
    };
  }

  const lastHeartbeatAt =
    typeof bridgeStatus.lastHeartbeatAt === 'number' &&
    Number.isFinite(bridgeStatus.lastHeartbeatAt) &&
    bridgeStatus.lastHeartbeatAt > 0
      ? bridgeStatus.lastHeartbeatAt
      : null;
  const lastEventAt =
    typeof bridgeStatus.lastEventAt === 'number' &&
    Number.isFinite(bridgeStatus.lastEventAt) &&
    bridgeStatus.lastEventAt > 0
      ? bridgeStatus.lastEventAt
      : null;
  const lastSignalAt =
    lastHeartbeatAt !== null || lastEventAt !== null
      ? Math.max(lastHeartbeatAt ?? 0, lastEventAt ?? 0)
      : null;

  const secondsSinceHeartbeat =
    lastHeartbeatAt !== null ? Math.max(0, Math.floor((now - lastHeartbeatAt) / 1000)) : null;
  const secondsSinceEvent =
    lastEventAt !== null ? Math.max(0, Math.floor((now - lastEventAt) / 1000)) : null;
  const secondsSinceSignal =
    lastSignalAt !== null ? Math.max(0, Math.floor((now - lastSignalAt) / 1000)) : null;

  const domObservers =
    typeof bridgeStatus.domObservers === 'number' && Number.isFinite(bridgeStatus.domObservers)
      ? Math.max(0, Math.round(bridgeStatus.domObservers))
      : 0;
  const hookMode =
    typeof bridgeStatus.hookMode === 'string' && bridgeStatus.hookMode.trim()
      ? bridgeStatus.hookMode.trim()
      : '未上报';
  const eventsReceived =
    typeof bridgeStatus.eventsReceived === 'number' && Number.isFinite(bridgeStatus.eventsReceived)
      ? Math.max(0, Math.round(bridgeStatus.eventsReceived))
      : 0;

  if (bridgeStatus.state === 'CONNECTED' && bridgeStatus.verifiedLiveFrame === true) {
    return {
      isBrowserIngest: true,
      phase: 'VERIFIED_LIVE',
      isVerifiedLive: true,
      isAwaitingHeartbeat: false,
      badgeText: BROWSER_INGEST_VERIFIED_BADGE,
      compactBadgeText: '✓ 油猴真机信号',
      guidanceText: '',
      hookMode,
      domObservers,
      eventsReceived,
      lastHeartbeatAt,
      lastEventAt,
      lastSignalAt,
      secondsSinceHeartbeat,
      secondsSinceEvent,
      secondsSinceSignal,
    };
  }

  if (bridgeStatus.state === 'ERROR') {
    return {
      isBrowserIngest: true,
      phase: 'ERROR',
      isVerifiedLive: false,
      isAwaitingHeartbeat: false,
      badgeText: '油猴接收异常',
      compactBadgeText: '异常',
      guidanceText: BROWSER_INGEST_GUIDANCE,
      hookMode,
      domObservers,
      eventsReceived,
      lastHeartbeatAt,
      lastEventAt,
      lastSignalAt,
      secondsSinceHeartbeat,
      secondsSinceEvent,
      secondsSinceSignal,
    };
  }

  if (bridgeStatus.state === 'DISCONNECTED') {
    return {
      isBrowserIngest: true,
      phase: 'DISCONNECTED',
      isVerifiedLive: false,
      isAwaitingHeartbeat: false,
      badgeText: '油猴接收已断开',
      compactBadgeText: '待机',
      guidanceText: BROWSER_INGEST_GUIDANCE,
      hookMode,
      domObservers,
      eventsReceived,
      lastHeartbeatAt,
      lastEventAt,
      lastSignalAt,
      secondsSinceHeartbeat,
      secondsSinceEvent,
      secondsSinceSignal,
    };
  }

  // CONNECTING or (CONNECTED without verifiedLiveFrame === true): NEVER show green!
  return {
    isBrowserIngest: true,
    phase: 'AWAITING_HEARTBEAT',
    isVerifiedLive: false,
    isAwaitingHeartbeat: true,
    badgeText: BROWSER_INGEST_WAITING_BADGE,
    compactBadgeText: '⏳ 等待油猴心跳',
    guidanceText: BROWSER_INGEST_GUIDANCE,
    hookMode,
    domObservers,
    eventsReceived,
    lastHeartbeatAt,
    lastEventAt,
    lastSignalAt,
    secondsSinceHeartbeat,
    secondsSinceEvent,
    secondsSinceSignal,
  };
}
