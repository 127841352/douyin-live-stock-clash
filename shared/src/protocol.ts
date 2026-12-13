import type { BridgeAdapterConfig, LiveEvent } from './bridge.js';
import type { RoundPhase } from './constants.js';
import type {
  BridgeStatusSummary,
  CareerLeaderboardEntry,
  GameStateSnapshot,
  SimulatorConfig,
  StageEffectEvent,
  TechnicalPatternId,
  WealthLeaderboardEntry,
} from './types.js';

/* ============================================================================
 * WebSocket Endpoints:
 *   - Stage clients:    ws://<host>:3001/ws/stage   (or /ws?role=stage)
 *   - Console clients:  ws://<host>:3001/ws/console (or /ws?role=console)
 *   - Bridge daemon:    ws://<host>:3001/ws/bridge  (or /ws?role=bridge)
 *   - Direct dycast:    ws://<host>:3001/ws/bridge/dycast
 * ============================================================================ */

export type WsRole = 'stage' | 'console' | 'bridge';

/** Server -> Stage & Console WebSocket frames */
export type ServerToClientMessage =
  | { type: 'state:snapshot'; payload: GameStateSnapshot }
  | { type: 'stage:effect'; payload: StageEffectEvent }
  | { type: 'career:leaderboard'; payload: CareerLeaderboardEntry[] }
  | { type: 'wealth:leaderboard'; payload: WealthLeaderboardEntry[] }
  | { type: 'bridge:status'; payload: BridgeStatusSummary }
  | { type: 'console:event_log'; payload: LiveEvent }
  | { type: 'pong'; ts: number };

/** Client (Stage / Console) -> Server WebSocket frames */
export type ClientToServerMessage =
  | { type: 'ping'; ts: number }
  | { type: 'request:snapshot' }
  | { type: 'request:career_leaderboard'; limit?: number }
  | { type: 'request:wealth_leaderboard'; limit?: number };

/** Bridge Daemon <-> Server WebSocket frames (/ws/bridge) */
export type BridgeToServerMessage =
  | {
      type: 'bridge:hello';
      bridgeId: string;
      adapter: string;
      capabilities: string[];
    }
  | { type: 'bridge:events'; events: LiveEvent[] }
  | { type: 'bridge:status'; status: Partial<BridgeStatusSummary> }
  | { type: 'ping'; ts: number };

export type ServerToBridgeMessage =
  | { type: 'bridge:configure'; config: BridgeAdapterConfig }
  | { type: 'bridge:stop' }
  | { type: 'pong'; ts: number };

/* ============================================================================
 * Host Console & Bridge REST API Contracts (/api/*)
 * ============================================================================ */

export interface HostTriggerEventRequest {
  templateId?: string;
  custom?: {
    title: string;
    headline: string;
    driftPct: number;
    volatilityMult?: number;
    durationSec?: number;
    reviveRooftop?: boolean;
  };
}

export interface HostPatternTriggerRequest {
  patternId: TechnicalPatternId;
}

export interface HostRulesUpdateRequest {
  requireFollowToTrade?: boolean;
  cooldownSeconds?: number;
  autoReplyEnabled?: boolean;
}

export interface HostPriceNudgeRequest {
  /** e.g., +0.03 (+3%), -0.03 (-3%), or preset action */
  deltaPct?: number;
  preset?: 'SEAL_LIMIT_UP' | 'SEAL_LIMIT_DOWN' | 'BREAK_BOARD';
}

export type HostControlAction =
  | 'NEXT_ROUND'
  | 'SKIP_TO_PHASE'
  | 'PAUSE'
  | 'RESUME'
  | 'SWITCH_STOCK'
  | 'RESET_SEASON'
  | 'GO_LIVE_CLEAN';

export interface HostRoundControlRequest {
  action: HostControlAction;
  phase?: RoundPhase;
  stockCode?: string;
  /** Optional flag for GO_LIVE_CLEAN to also purge rehearsal host test users */
  includeHostTestUsers?: boolean;
}

export interface HostInjectActionRequest {
  kind: 'ENTER' | 'CHAT' | 'LIKE' | 'GIFT' | 'FOLLOW' | 'SHARE' | 'FANSCLUB';
  userId?: string;
  nickname: string;
  avatarUrl?: string;
  content?: string;
  likeCount?: number;
  giftName?: string;
  giftCount?: number;
  diamondCount?: number;
  isFollower?: boolean;
  fansClubLevel?: number;
  fansClubLit?: boolean;
  payGrade?: number;
}

export interface HostSimulatorUpdateRequest extends Partial<SimulatorConfig> {
  /** Immediately purge simulated bot traders from the live arena */
  clearBots?: boolean;
  /** When clearing bots, also purge rehearsal host test users */
  includeHostTestUsers?: boolean;
}

export interface ApiOkResponse<T = unknown> {
  ok: true;
  data?: T;
}

export interface ApiErrorResponse {
  ok: false;
  error: string;
}

export type ApiResponse<T = unknown> = ApiOkResponse<T> | ApiErrorResponse;

/** Stage URL Query Parameters contract (shared between StageApp & Console OBS URL builder) */
export type StageLayoutMode = 'vertical' | 'landscape';
export type StageBgMode = 'dark' | 'transparent' | 'chroma';

export interface StageUrlOptions {
  layout: StageLayoutMode;
  bg: StageBgMode;
  audio: boolean;
  safezone: boolean;
  obs: boolean;
  /** Optional explicit canvas DPR override: 2 = 2× supersampled ultra-sharp mode for M4/Retina native app & OBS */
  hd?: 1 | 2;
}
