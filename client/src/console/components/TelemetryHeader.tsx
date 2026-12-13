import { memo, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Columns2,
  Compass,
  Cpu,
  ExternalLink,
  Flame,
  Mountain,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Rocket,
  SkipForward,
  Timer,
  User,
  Users,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import {
  APP_NAME_EN,
  APP_NAME_ZH,
  ECONOMY,
  PHASE_LABELS,
  TIMING,
  type BridgeStatusSummary,
  type GameStateSnapshot,
  type RoundPhase,
  type TechnicalPatternCategory,
} from '@livestock/shared';
import { formatCountdown } from '../format';
import { getBrowserIngestDiagnostics } from '../bridgeDiagnostics';
import { GO_LIVE_CLEAN_SUCCESS_TOAST } from '../useConsoleApi';
import {
  SOLO_TEST_MODE_LABEL,
  SOLO_TEST_VIEWER_NICKNAME,
} from './InteractivePlaygroundTab';
import type {
  ConsoleTabId,
  RealGiftCookieAlertState,
  ServerPerfTelemetry,
  WsConnectionState,
} from '../types';
import type { ClientWorkerPerfStats } from '../../net/workerSocketBridge';

export interface TelemetryHeaderProps {
  compact: boolean;
  wsState: WsConnectionState;
  snapshot: GameStateSnapshot | null;
  bridgeStatus: BridgeStatusSummary | null;
  giftCookieAlert: RealGiftCookieAlertState;
  busyKey: string | null;
  goLiveCleanAck?: boolean;
  soloModeBusy?: boolean;
  perfTelemetry?: ServerPerfTelemetry | null;
  clientWorkerStats?: ClientWorkerPerfStats | null;
  onPauseToggle: () => void;
  onNextRound: () => void;
  onGoLiveClean?: () => void;
  onStartSoloEmptyRoom?: () => void;
  onReconnectWs: () => void;
  onOpenBridgeTab: (tab: ConsoleTabId) => void;
}

const ADAPTER_SHORT_LABELS: Record<string, string> = {
  simulator: '内置模拟',
  dyhub: 'dyhub',
  'douyin-live-go': 'douyinLive',
  'douyin-barrage-grab': 'BarrageGrab',
  dycast: 'dycast',
  'browser-ingest': '油猴脚本',
};

const PATTERN_PILL_STYLE: Record<TechnicalPatternCategory, string> = {
  BULLISH: 'border-[#FF3B4E]/45 bg-[#FF3B4E]/15 text-[#FF6B7B]',
  BEARISH: 'border-[#00D084]/45 bg-[#00D084]/15 text-[#2EF0A5]',
  NEUTRAL: 'border-[#FFD166]/45 bg-[#FFD166]/15 text-[#FFD166]',
};

export const ACTIVE_TRADING_PHASES: readonly RoundPhase[] = [
  'MORNING_SESSION',
  'MIDDAY_EVENT',
  'CLOSING_BELL',
];

export interface RoundCountdownTelemetry {
  /** True during the 3 active trading phases (15:00 = 900s unified battle timer) */
  isActiveTrading: boolean;
  /** Displayed remaining seconds (unified 900s -> 0s during active phases; phaseRemainingSec otherwise) */
  remainingSec: number;
  /** Progress bar denominator in seconds (900s during active phases; phase duration otherwise) */
  totalSec: number;
  /** Remaining bar width percentage (0..100) */
  remainingPct: number;
  /** True during final 30s of CLOSING_BELL for urgent visual cue */
  isFinalSprint: boolean;
}

export function computeRoundCountdown(
  phase: RoundPhase | undefined,
  phaseRemainingSec: number | undefined
): RoundCountdownTelemetry {
  const safeRemaining = Math.max(
    0,
    phaseRemainingSec !== undefined && Number.isFinite(phaseRemainingSec)
      ? phaseRemainingSec
      : 0
  );
  if (!phase) {
    return {
      isActiveTrading: false,
      remainingSec: 0,
      totalSec: 1,
      remainingPct: 0,
      isFinalSprint: false,
    };
  }

  const activeIdx = ACTIVE_TRADING_PHASES.indexOf(phase);
  if (activeIdx !== -1) {
    const activeTotalSec = ACTIVE_TRADING_PHASES.reduce(
      (sum, p) => sum + (TIMING.PHASE_DURATIONS_SEC[p] ?? 0),
      0
    );
    let remainingAfterCurrentSec = 0;
    for (let i = activeIdx + 1; i < ACTIVE_TRADING_PHASES.length; i++) {
      remainingAfterCurrentSec += TIMING.PHASE_DURATIONS_SEC[ACTIVE_TRADING_PHASES[i]] ?? 0;
    }
    const currentPhaseMax = TIMING.PHASE_DURATIONS_SEC[phase] ?? safeRemaining;
    const clampedCurrentRem = Math.min(currentPhaseMax, safeRemaining);
    const totalRemainingSec = Math.min(
      activeTotalSec,
      clampedCurrentRem + remainingAfterCurrentSec
    );
    const remainingPct = Math.max(
      0,
      Math.min(100, (totalRemainingSec / Math.max(1, activeTotalSec)) * 100)
    );
    return {
      isActiveTrading: true,
      remainingSec: totalRemainingSec,
      totalSec: activeTotalSec,
      remainingPct,
      isFinalSprint: phase === 'CLOSING_BELL' && totalRemainingSec <= 30,
    };
  }

  const phaseTotalSec = Math.max(1, TIMING.PHASE_DURATIONS_SEC[phase] ?? 20);
  const clampedRem = Math.min(phaseTotalSec, safeRemaining);
  return {
    isActiveTrading: false,
    remainingSec: clampedRem,
    totalSec: phaseTotalSec,
    remainingPct: Math.max(0, Math.min(100, (clampedRem / phaseTotalSec) * 100)),
    isFinalSprint: false,
  };
}

export function shouldShowSimulatorWarning(
  bridgeStatus: BridgeStatusSummary | null,
  snapshot: GameStateSnapshot | null
): boolean {
  const activeBridge = bridgeStatus ?? snapshot?.bridge ?? null;
  const adapter = activeBridge?.adapter;
  return (
    Boolean(adapter && adapter !== 'simulator' && adapter !== 'none') &&
    snapshot?.simulator?.enabled === true
  );
}

export interface MultiCorePerfChipView {
  label: string;
  tooltip: string;
  tone: 'ok' | 'warn' | 'hot';
}

/**
 * Formats a compact, 100% green-label-compliant multi-core performance pill
 * combining server `/api/perf` telemetry with browser Web Worker offload stats.
 */
export function formatPerfTelemetryChip(
  perf: ServerPerfTelemetry | null | undefined,
  clientStats?: ClientWorkerPerfStats | null
): MultiCorePerfChipView | null {
  if (perf && typeof perf.cpuCores === 'number' && perf.cpuCores > 0) {
    const cores = Math.max(1, Math.round(perf.cpuCores));
    const serverWorkers = Math.max(
      0,
      Math.round(perf.workerPool?.activeWorkers ?? perf.workerPool?.workerCount ?? 0)
    );
    const clientWorkers = Math.max(0, clientStats?.activeWorkerSockets ?? 0);
    const rawLag =
      perf.tickMs && perf.tickMs.count > 0
        ? perf.tickMs.avg
        : perf.eventLoopLagMs?.mean ?? 0;
    const lagMs = Number.isFinite(rawLag) ? Math.max(0, rawLag) : 0;

    const workerPart =
      serverWorkers > 0
        ? `Worker×${serverWorkers}`
        : clientWorkers > 0
          ? `WS线程×${clientWorkers}`
          : null;

    const label = workerPart
      ? `⚡ ${cores}核 · ${workerPart} · 延迟 ${lagMs.toFixed(1)}ms`
      : `⚡ ${cores}核 · 延迟 ${lagMs.toFixed(1)}ms`;

    const tooltipParts: string[] = [`服务端 ${cores} 核并行调度`];
    if (perf.workerPool) {
      tooltipParts.push(
        `Worker 池 ${perf.workerPool.activeWorkers}/${perf.workerPool.workerCount} (已完成 ${perf.workerPool.completedTasks ?? 0})`
      );
    }
    if (perf.tickMs && perf.tickMs.count > 0) {
      tooltipParts.push(
        `Tick 均值 ${perf.tickMs.avg.toFixed(2)}ms / P95 ${perf.tickMs.p95.toFixed(2)}ms`
      );
    }
    if (perf.eventLoopLagMs) {
      tooltipParts.push(
        `事件循环 P95 ${perf.eventLoopLagMs.p95.toFixed(2)}ms`
      );
    }
    if (perf.memoryMb) {
      tooltipParts.push(`内存 RSS ${Math.round(perf.memoryMb.rss)}MB`);
    }
    if (clientStats?.workerModeActive) {
      tooltipParts.push(
        `浏览器 WS Worker×${clientStats.activeWorkerSockets} (已解析 ${clientStats.parsedCount} 帧 · 合并 ${clientStats.coalescedDropped} 帧 · 均值 ${clientStats.avgParseMs.toFixed(2)}ms)`
      );
    }

    return {
      label,
      tooltip: tooltipParts.join(' · '),
      tone: lagMs > 30 ? 'hot' : lagMs > 12 ? 'warn' : 'ok',
    };
  }

  if (clientStats?.workerModeActive && clientStats.activeWorkerSockets > 0) {
    const parseMs = Number.isFinite(clientStats.avgParseMs)
      ? Math.max(0, clientStats.avgParseMs)
      : 0;
    return {
      label: `⚡ Worker×${clientStats.activeWorkerSockets} · 解析 ${parseMs.toFixed(1)}ms`,
      tooltip: `浏览器 WS 独立线程运行中 · 已离主线程解析 ${clientStats.parsedCount} 帧 · 合并防抖 ${clientStats.coalescedDropped} 帧`,
      tone: 'ok',
    };
  }

  return null;
}

function TelemetryHeaderImpl({
  compact,
  wsState,
  snapshot,
  bridgeStatus,
  giftCookieAlert,
  busyKey,
  goLiveCleanAck = false,
  soloModeBusy = false,
  perfTelemetry = null,
  clientWorkerStats = null,
  onPauseToggle,
  onNextRound,
  onGoLiveClean,
  onStartSoloEmptyRoom,
  onReconnectWs,
  onOpenBridgeTab,
}: TelemetryHeaderProps) {
  const [diagClockNow, setDiagClockNow] = useState<number>(() => Date.now());
  const rawEnergyDelta = snapshot?.changeAmount ?? 0;
  const energyDelta = Math.abs(rawEnergyDelta) < 0.05 ? 0 : rawEnergyDelta;
  const priceColor =
    energyDelta > 0
      ? 'text-[#FF3B4E]'
      : energyDelta < 0
        ? 'text-[#00D084]'
        : 'text-slate-100';
  const priceBadgeBg =
    energyDelta > 0
      ? 'bg-[#FF3B4E]/15 text-[#FF6B7B] border-[#FF3B4E]/35'
      : energyDelta < 0
        ? 'bg-[#00D084]/15 text-[#2EF0A5] border-[#00D084]/40'
        : 'bg-slate-800 text-slate-300 border-slate-700';

  const roundCountdown = computeRoundCountdown(
    snapshot?.phase,
    snapshot?.phaseRemainingSec
  );

  // Real-time 60/40 order-flow ratio
  const buyRatioPct = Math.round(
    snapshot?.orderFlow?.buyRatioPct ?? snapshot?.sentiment.bullPowerPct ?? 50
  );
  const sellRatioPct = Math.max(0, 100 - buyRatioPct);
  const activeBuyers =
    snapshot?.orderFlow?.activeBuyers ?? snapshot?.sentiment.bullCount ?? 0;
  const activeSellers =
    snapshot?.orderFlow?.activeSellers ?? snapshot?.sentiment.bearCount ?? 0;

  // Dual like cannons
  const cannonTarget = Math.max(
    1,
    snapshot?.likeCannon?.targetLikes ?? ECONOMY.LIKE_CANNON_TARGET
  );
  const bullLikes = snapshot?.likeCannon?.bullLikes ?? 0;
  const bearLikes = snapshot?.likeCannon?.bearLikes ?? 0;
  const bullCannonPct = Math.min(100, (bullLikes / cannonTarget) * 100);
  const bearCannonPct = Math.min(100, (bearLikes / cannonTarget) * 100);

  const mountainCount = snapshot?.sentiment.rooftopCount ?? 0;

  const activeBridge = bridgeStatus ?? snapshot?.bridge ?? null;
  const bridgeAdapter = activeBridge?.adapter ?? 'simulator';
  const isSimulatorAdapter = bridgeAdapter === 'simulator';
  const showSimWarning = shouldShowSimulatorWarning(bridgeStatus, snapshot);
  const bridgeRateText = activeBridge
    ? `${activeBridge.eventsPerSec.toFixed(1)}/s`
    : '0.0/s';
  const bridgeState = activeBridge?.state ?? 'DISCONNECTED';
  const browserDiag = getBrowserIngestDiagnostics(activeBridge, diagClockNow);

  useEffect(() => {
    if (!browserDiag.isBrowserIngest || browserDiag.lastSignalAt === null) return;
    setDiagClockNow(Date.now());
    const id = window.setInterval(() => {
      setDiagClockNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [browserDiag.isBrowserIngest, browserDiag.lastSignalAt]);

  const bridgePillStyle = browserDiag.isBrowserIngest
    ? browserDiag.isVerifiedLive
      ? 'border-[#00D084]/45 bg-[#00D084]/12 text-[#00D084]'
      : browserDiag.isAwaitingHeartbeat
        ? 'border-amber-400/65 bg-amber-500/15 text-amber-200'
        : browserDiag.phase === 'ERROR'
          ? 'border-[#FF3B4E]/50 bg-[#FF3B4E]/10 text-[#FF3B4E]'
          : 'border-slate-700 bg-slate-800/70 text-slate-400'
    : bridgeState === 'CONNECTED'
      ? 'border-[#00D084]/40 bg-[#00D084]/10 text-[#00D084]'
      : bridgeState === 'CONNECTING'
        ? 'border-[#FFD166]/40 bg-[#FFD166]/10 text-[#FFD166]'
        : bridgeState === 'ERROR'
          ? 'border-[#FF3B4E]/50 bg-[#FF3B4E]/10 text-[#FF3B4E]'
          : 'border-slate-700 bg-slate-800/70 text-slate-400';

  const isGoLiveCleanBusy = busyKey === 'round:GO_LIVE_CLEAN:';

  const isFrozen =
    snapshot?.frozenUntil !== undefined && snapshot.frozenUntil > snapshot.serverTime;

  const livePattern = snapshot?.pattern;
  const perfChip = formatPerfTelemetryChip(perfTelemetry, clientWorkerStats);
  const perfChipStyle =
    perfChip?.tone === 'hot'
      ? 'border-[#FF3B4E]/45 bg-[#FF3B4E]/12 text-[#FF6B7B]'
      : perfChip?.tone === 'warn'
        ? 'border-[#FFD166]/45 bg-[#FFD166]/12 text-[#FFD166]'
        : 'border-[#38BDF8]/35 bg-[#38BDF8]/10 text-[#7DD3FC]';

  return (
    <header className="z-30 shrink-0 border-b border-slate-800/90 bg-[#0B1020]/95 backdrop-blur-md">
      {/* Row 1: Brand, Live Track Quote, TA Pattern Pill & Quick Controls */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 ${
          compact ? 'px-3 py-1.5' : 'px-4 py-2.5 lg:px-5'
        }`}
      >
        {/* Left: Brand & Live Track Quote */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {!compact && (
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#FF3B4E] to-[#FFD166] text-xs font-black text-[#0B1020] shadow-md shadow-[#FF3B4E]/20">
                斗
              </div>
              <div className="leading-tight">
                <div className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-slate-100">
                  <span>{APP_NAME_ZH}</span>
                  <span className="rounded bg-[#38BDF8]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#38BDF8]">
                    导播台
                  </span>
                </div>
                <div className="text-[10px] uppercase tracking-wider text-slate-500">
                  {APP_NAME_EN} · DIRECTOR
                </div>
              </div>
            </div>
          )}

          {/* WS Connection Pill */}
          <button
            type="button"
            onClick={onReconnectWs}
            title="点击重连导播 WebSocket (/ws/console)"
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
              wsState === 'OPEN'
                ? 'border-[#00D084]/35 bg-[#00D084]/10 text-[#00D084]'
                : 'border-[#FFD166]/45 bg-[#FFD166]/10 text-[#FFD166] hover:bg-[#FFD166]/20'
            }`}
          >
            {wsState === 'OPEN' ? (
              <Wifi className="h-3 w-3" />
            ) : (
              <WifiOff className="h-3 w-3 animate-pulse" />
            )}
            <span>
              {wsState === 'OPEN'
                ? '实时连线'
                : wsState === 'RECONNECTING'
                  ? '重连中'
                  : '连接中'}
            </span>
          </button>

          {/* Multi-Core & Web Worker Performance Telemetry Pill */}
          {perfChip && (
            <span
              title={perfChip.tooltip}
              data-testid="multicore-perf-pill"
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${perfChipStyle}`}
            >
              <Cpu className="h-3 w-3 shrink-0" />
              <span>{perfChip.label}</span>
            </span>
          )}

          {!compact && <div className="hidden h-5 w-px bg-slate-800 sm:block" />}

          {/* Live Track Price & Current TA Pattern Telemetry */}
          {snapshot ? (
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <div className="flex items-center gap-1.5">
                <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#38BDF8] tabular-nums">
                  {snapshot.stock.code}
                </span>
                <span className="text-sm font-bold text-white">
                  {snapshot.stock.name}
                </span>
                <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                  {snapshot.stock.board === 'CHINEXT' || snapshot.stock.limitPct >= 0.15
                    ? '⚡ 高能场'
                    : '🎮 标准场'}
                </span>
              </div>

              <div className="flex items-baseline gap-1.5 tabular-nums">
                <span
                  className={`${
                    compact ? 'text-base' : 'text-lg'
                  } font-black tracking-tight ${priceColor}`}
                >
                  {snapshot.currentPrice.toFixed(1)}
                  <span className="ml-0.5 text-[10px] font-semibold opacity-70">能量</span>
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[11px] font-bold ${priceBadgeBg}`}
                >
                  {energyDelta >= 0 ? '+' : ''}
                  {energyDelta.toFixed(1)}
                </span>
              </div>

              {/* Current TA Pattern Pill */}
              {livePattern && (
                <span
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${
                    PATTERN_PILL_STYLE[livePattern.category]
                  } ${livePattern.signalJustTriggered ? 'animate-pulse ring-1 ring-[#FFD166]/60' : ''}`}
                  title={`${livePattern.name} · ${livePattern.stageLabel} — ${livePattern.taComment}`}
                >
                  <Compass className="h-3 w-3 shrink-0" />
                  <span>📐 {livePattern.name}</span>
                  {!compact && (
                    <span className="text-[10px] font-medium opacity-80">
                      · {livePattern.stageLabel}
                    </span>
                  )}
                </span>
              )}

              {snapshot.limitStatus.state === 'LIMIT_UP' && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#FF3B4E]/60 bg-[#FF3B4E]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#FF3B4E] animate-pulse">
                  <Zap className="h-3 w-3" />
                  冲顶封顶 {Math.round(snapshot.limitStatus.sealStrength)}%
                </span>
              )}
              {snapshot.limitStatus.state === 'LIMIT_DOWN' && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#00D084]/60 bg-[#00D084]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#00D084] animate-pulse">
                  <Zap className="h-3 w-3" />
                  触底满格 {Math.round(snapshot.limitStatus.sealStrength)}%
                </span>
              )}
              {isFrozen && (
                <span className="rounded-md border border-[#FFD166]/60 bg-[#FFD166]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#FFD166]">
                  ❄️ 冷静期
                </span>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-xs text-slate-500">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              等待赛场快照...
            </div>
          )}
        </div>

        {/* Right: Quick Host Action Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {showSimWarning && (
            <button
              type="button"
              onClick={() => onOpenBridgeTab('playground')}
              title="当前已接入外部抖音数据源，但内置模拟观众仍处于开启状态。点击前往「互动测试 & 模拟观众」关闭，或直接点击右侧「正式开播清场」。"
              className="inline-flex items-center gap-1 rounded-full border border-amber-400/80 bg-amber-500/20 px-2.5 py-1 text-[11px] font-extrabold text-amber-200 shadow-sm shadow-amber-500/25 ring-1 ring-amber-400/45 transition hover:bg-amber-500/30 animate-pulse"
            >
              <span>⚠ 模拟观众开启中</span>
            </button>
          )}

          {/* Prominent 1-Click GO_LIVE_CLEAN Live-Ops Control */}
          <button
            type="button"
            disabled={!snapshot || isGoLiveCleanBusy}
            onClick={() => onGoLiveClean?.()}
            title="一键关闭模拟观众、清空 AI 模拟与排练测试角色并开启纯净第 1 局（完整保留真实观众永久积分）"
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/75 bg-gradient-to-r from-[#00D084]/25 via-emerald-500/20 to-[#38BDF8]/20 px-2.5 py-1 text-xs font-extrabold text-emerald-100 shadow-sm shadow-[#00D084]/25 ring-1 ring-[#00D084]/35 transition hover:brightness-115 active:scale-[0.98] disabled:opacity-50"
          >
            <Rocket className={`h-3.5 w-3.5 text-[#00D084] ${isGoLiveCleanBusy ? 'animate-bounce' : ''}`} />
            <span>{isGoLiveCleanBusy ? '清场开局中...' : '🚀 正式开播清场'}</span>
          </button>

          {/* 1-Click Empty-Room Solo Test Shortcut */}
          <button
            type="button"
            disabled={!snapshot || soloModeBusy || isGoLiveCleanBusy}
            onClick={() => onStartSoloEmptyRoom?.()}
            title={`一键清空假人，只保留1位测试观众「${SOLO_TEST_VIEWER_NICKNAME}」进场，并打开单人操控台`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/65 bg-[#38BDF8]/15 px-2.5 py-1 text-xs font-extrabold text-sky-100 shadow-sm shadow-[#38BDF8]/20 ring-1 ring-[#38BDF8]/30 transition hover:bg-[#38BDF8]/25 active:scale-[0.98] disabled:opacity-50"
          >
            <User className={`h-3.5 w-3.5 text-[#38BDF8] ${soloModeBusy ? 'animate-pulse' : ''}`} />
            <span>{soloModeBusy ? '进入单人空房...' : `👤 ${SOLO_TEST_MODE_LABEL}`}</span>
          </button>

          {goLiveCleanAck && (
            <span
              role="status"
              className="inline-flex items-center gap-1 rounded-full border border-[#00D084]/55 bg-[#00D084]/15 px-2 py-0.5 text-[10px] font-bold text-[#6EE7B7]"
            >
              <CheckCircle2 className="h-3 w-3 shrink-0 text-[#00D084]" />
              <span>{GO_LIVE_CLEAN_SUCCESS_TOAST}</span>
            </span>
          )}

          <button
            type="button"
            disabled={!snapshot || busyKey?.startsWith('round:')}
            onClick={onPauseToggle}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition disabled:opacity-50 ${
              snapshot?.paused
                ? 'border-[#00D084]/50 bg-[#00D084]/20 text-[#00D084] hover:bg-[#00D084]/30'
                : 'border-[#FFD166]/40 bg-[#FFD166]/10 text-[#FFD166] hover:bg-[#FFD166]/20'
            }`}
          >
            {snapshot?.paused ? (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>恢复</span>
              </>
            ) : (
              <>
                <Pause className="h-3.5 w-3.5" />
                <span>暂停</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={!snapshot || busyKey === 'round:NEXT_ROUND:'}
            onClick={onNextRound}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-2.5 py-1 text-xs font-semibold text-[#38BDF8] transition hover:bg-[#38BDF8]/20 disabled:opacity-50"
          >
            <SkipForward className="h-3.5 w-3.5" />
            <span>下一局</span>
          </button>

          {!compact && (
            <>
              <a
                href="/stage"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800"
                title="新标签页打开 9:16 抖音竖屏舞台 (/stage)"
              >
                <ExternalLink className="h-3.5 w-3.5 text-[#38BDF8]" />
                <span>竖屏舞台</span>
              </a>

              <a
                href="/studio"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800"
                title="打开双屏联动演播室 (/studio)"
              >
                <Columns2 className="h-3.5 w-3.5 text-[#FFD166]" />
                <span>分屏演播室</span>
              </a>
            </>
          )}
        </div>
      </div>

      {/* Row 2: Compact 2-row KPI Strip (compact mode) / 5-column KPI Strip (wide mode) */}
      <div
        className={`grid gap-1.5 border-t border-slate-800/70 bg-[#080C18]/70 ${
          compact
            ? 'grid-cols-6 px-3 py-1.5'
            : 'grid-cols-2 px-4 py-2 sm:grid-cols-3 lg:grid-cols-5 lg:px-5'
        }`}
      >
        {/* KPI 1: Unified 15:00 Active Round Countdown & Progress */}
        <div
          className={`flex flex-col justify-center rounded-lg border bg-[#0F1629]/80 px-2.5 py-1.5 ${
            roundCountdown.isFinalSprint && !snapshot?.paused
              ? 'border-[#FF3B4E]/60'
              : 'border-slate-800/80'
          } ${compact ? 'col-span-2' : ''}`}
          title={
            snapshot && roundCountdown.isActiveTrading
              ? `15:00 完整对战倒计时 (${formatCountdown(roundCountdown.remainingSec)} / ${formatCountdown(roundCountdown.totalSec)}) · 当前阶段「${PHASE_LABELS[snapshot.phase]}」剩余 ${formatCountdown(snapshot.phaseRemainingSec)}`
              : undefined
          }
        >
          <div className="flex items-center justify-between gap-1 text-[11px]">
            <span className="flex min-w-0 items-center gap-1 font-medium text-slate-300">
              <Timer
                className={`h-3 w-3 shrink-0 ${
                  roundCountdown.isFinalSprint && !snapshot?.paused
                    ? 'text-[#FF3B4E] animate-pulse'
                    : 'text-[#38BDF8]'
                }`}
              />
              <span className="truncate">
                #{snapshot?.roundId ?? '-'} {snapshot ? PHASE_LABELS[snapshot.phase] : '待机'}
              </span>
            </span>
            <span
              className={`shrink-0 font-mono font-bold tabular-nums ${
                snapshot?.paused
                  ? 'text-[#FFD166]'
                  : roundCountdown.isFinalSprint
                    ? 'text-[#FF3B4E] animate-pulse'
                    : 'text-[#FFD166]'
              }`}
            >
              {snapshot?.paused ? 'PAUSED' : formatCountdown(roundCountdown.remainingSec)}
            </span>
          </div>
          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                roundCountdown.isFinalSprint && !snapshot?.paused
                  ? 'bg-gradient-to-r from-[#FF3B4E] to-[#FF6B7B]'
                  : 'bg-gradient-to-r from-[#38BDF8] to-[#FFD166]'
              }`}
              style={{ width: `${roundCountdown.remainingPct}%` }}
            />
          </div>
          {!compact && snapshot && (
            <div className="mt-0.5 flex items-center justify-between font-mono text-[9px] text-slate-500 tabular-nums">
              <span>
                {roundCountdown.isActiveTrading
                  ? `整局 ${formatCountdown(roundCountdown.totalSec)}`
                  : `${PHASE_LABELS[snapshot.phase]} ${formatCountdown(roundCountdown.totalSec)}`}
              </span>
              {roundCountdown.isActiveTrading && (
                <span>阶段剩 {formatCountdown(snapshot.phaseRemainingSec)}</span>
              )}
            </div>
          )}
        </div>

        {/* KPI 2: Real-Time Team Power (上冲 XX% / 下压 YY%) */}
        <div
          className={`flex flex-col justify-center rounded-lg border border-slate-800/80 bg-[#0F1629]/80 px-2.5 py-1.5 ${
            compact ? 'col-span-2' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-1 text-[11px] tabular-nums">
            <span className="flex items-center gap-1 font-bold text-[#FF5C6C]">
              <Users className="h-3 w-3 shrink-0 text-[#38BDF8]" />
              <span>上冲 {buyRatioPct}%</span>
            </span>
            <span className="font-bold text-[#24E69B]">
              下压 {sellRatioPct}%
            </span>
          </div>
          <div className="mt-1 flex h-1 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-[#FF3B4E] transition-all duration-300"
              style={{ width: `${buyRatioPct}%` }}
            />
            <div
              className="h-full bg-[#00D084] transition-all duration-300"
              style={{ width: `${sellRatioPct}%` }}
            />
          </div>
          {!compact && (
            <div className="mt-0.5 flex items-center justify-between font-mono text-[9px] text-slate-500 tabular-nums">
              <span>上冲 {activeBuyers} 人</span>
              <span>下压 {activeSellers} 人</span>
            </div>
          )}
        </div>

        {/* KPI 3: Dual Up/Down Like Cannons */}
        <div
          className={`flex flex-col justify-center rounded-lg border border-slate-800/80 bg-[#0F1629]/80 px-2.5 py-1.5 ${
            compact ? 'col-span-2' : 'order-4'
          }`}
        >
          <div className="flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums">
            <span className="flex items-center gap-0.5 font-bold text-[#FF5C6C]">
              <Flame className="h-3 w-3 shrink-0" />
              上冲炮 {bullLikes}/{cannonTarget}
            </span>
            <span className="font-bold text-[#24E69B]">
              下压炮 {bearLikes}/{cannonTarget}
            </span>
          </div>
          <div className="mt-1 grid grid-cols-2 gap-1">
            <div className="h-1 overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#FF3B4E] to-[#FFD166] transition-all duration-300"
                style={{ width: `${bullCannonPct}%` }}
              />
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#00D084] to-[#2EF0A5] transition-all duration-300"
                style={{ width: `${bearCannonPct}%` }}
              />
            </div>
          </div>
        </div>

        {/* KPI 4: Mountain Cooldown Count (🏔️ 山顶人数) */}
        <div
          className={`flex items-center justify-between rounded-lg border border-slate-800/80 bg-[#0F1629]/80 px-2.5 py-1 ${
            compact ? 'col-span-2' : 'order-3 py-1.5'
          }`}
        >
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <Mountain
              className={`h-3.5 w-3.5 shrink-0 ${
                mountainCount > 0 ? 'text-[#FFD166]' : 'text-slate-500'
              }`}
            />
            <span className="truncate">🛵 送外卖人数</span>
          </div>
          <div className="flex items-baseline gap-1 tabular-nums">
            <span
              className={`font-mono text-sm font-bold ${
                mountainCount > 0 ? 'text-[#FFD166]' : 'text-slate-300'
              }`}
            >
              {mountainCount}
            </span>
            <span className="text-[10px] text-slate-500">人</span>
          </div>
        </div>

        {/* KPI 5: Bridge Status Pill */}
        <button
          type="button"
          onClick={() => onOpenBridgeTab('bridge')}
          className={`flex flex-col justify-center rounded-lg border px-2.5 py-1 text-left transition hover:brightness-110 ${
            compact ? 'col-span-4' : 'order-5 col-span-2 py-1.5 sm:col-span-1'
          } ${bridgePillStyle}`}
          title={
            browserDiag.isBrowserIngest
              ? browserDiag.isVerifiedLive
                ? `${browserDiag.badgeText} · 模式: ${browserDiag.hookMode} · 挂载容器: ${browserDiag.domObservers} · 累计 ${browserDiag.eventsReceived} 条`
                : `${browserDiag.badgeText} — ${browserDiag.guidanceText}`
              : isSimulatorAdapter
                ? '当前使用内置模拟观众；右侧速率仅统计外接抖音桥接流入事件（点击切换真机接入）'
                : '点击管理抖音真机接入配置'
          }
        >
          <div className="flex w-full items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Radio
                className={`h-3.5 w-3.5 shrink-0 ${
                  browserDiag.isAwaitingHeartbeat ? 'animate-pulse text-amber-300' : ''
                }`}
              />
              <span className="truncate text-[11px] font-semibold">
                {ADAPTER_SHORT_LABELS[bridgeAdapter] ?? bridgeAdapter}
              </span>
              {giftCookieAlert.shouldWarnMissingGiftCookie && (
                <span
                  className="inline-flex items-center gap-0.5 rounded bg-[#FFD166]/20 px-1 py-0.5 text-[9px] font-bold text-[#FFD166]"
                  title="检测到真机弹幕流入但暂无礼物，请检查 sessionid_ss Cookie"
                >
                  <AlertTriangle className="h-2.5 w-2.5" />
                  Cookie
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums">
              {!browserDiag.isAwaitingHeartbeat && (
                <span className={isSimulatorAdapter ? 'opacity-85' : ''}>
                  {isSimulatorAdapter ? `外接 ${bridgeRateText}` : bridgeRateText}
                </span>
              )}
              <span
                className={`rounded px-1 py-0.5 text-[9px] font-bold ${
                  browserDiag.isAwaitingHeartbeat
                    ? 'animate-pulse bg-amber-500/25 text-amber-100'
                    : browserDiag.isVerifiedLive
                      ? 'bg-[#00D084]/25 text-[#A7F3D0]'
                      : 'bg-black/25 uppercase'
                }`}
              >
                {browserDiag.isBrowserIngest
                  ? browserDiag.isVerifiedLive
                    ? '✓ 真机信号'
                    : browserDiag.isAwaitingHeartbeat
                      ? '⏳ 等待心跳'
                      : browserDiag.compactBadgeText
                  : isSimulatorAdapter
                    ? snapshot?.simulator.enabled
                      ? '模拟中'
                      : '待机'
                    : bridgeState === 'CONNECTED'
                      ? '在线'
                      : bridgeState === 'CONNECTING'
                        ? '连接中'
                        : bridgeState === 'ERROR'
                          ? '异常'
                          : '待机'}
              </span>
            </div>
          </div>

          {browserDiag.isBrowserIngest && browserDiag.isAwaitingHeartbeat && (
            <div className="mt-0.5 truncate text-[9px] font-semibold text-amber-200/95">
              {browserDiag.badgeText}
            </div>
          )}
          {browserDiag.isBrowserIngest && browserDiag.isVerifiedLive && (
            <div className="mt-0.5 flex items-center justify-between gap-1 truncate font-mono text-[9px] text-[#A7F3D0]/90 tabular-nums">
              <span className="truncate">{browserDiag.badgeText}</span>
              <span className="shrink-0">
                {browserDiag.hookMode} · 挂载容器: {browserDiag.domObservers}
                {browserDiag.secondsSinceSignal !== null
                  ? ` · ${browserDiag.secondsSinceSignal}s前`
                  : ''}
              </span>
            </div>
          )}
        </button>
      </div>
    </header>
  );
}

export const TelemetryHeader = memo(TelemetryHeaderImpl);
TelemetryHeader.displayName = 'TelemetryHeader';
