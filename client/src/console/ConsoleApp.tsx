import { useCallback, useRef, useState } from 'react';
import {
  Activity,
  Flame,
  Gamepad2,
  Radio,
  RefreshCw,
  Trophy,
  WifiOff,
} from 'lucide-react';
import { COMPLIANCE_DISCLAIMER, PORTS } from '@livestock/shared';
import { useConsoleApi } from './useConsoleApi';
import {
  getBrowserIngestDiagnostics,
  isBridgeEffectivelyConnected,
} from './bridgeDiagnostics';
import { TelemetryHeader } from './components/TelemetryHeader';
import { MarketDirectorTab } from './components/MarketDirectorTab';
import {
  InteractivePlaygroundTab,
  SOLO_TEST_MODE_LABEL,
  SOLO_TEST_VIEWER_NICKNAME,
  buildSoloTestInjectRequest,
} from './components/InteractivePlaygroundTab';
import { DouyinBridgeTab } from './components/DouyinBridgeTab';
import { ObsAndRankingsTab } from './components/ObsAndRankingsTab';
import { ToastOverlay } from './components/ToastOverlay';
import type { ConsoleTabId } from './types';

export interface ConsoleAppProps {
  /** True when embedded inside /studio side-by-side split view */
  compact?: boolean;
}

const TABS: readonly {
  id: ConsoleTabId;
  label: string;
  compactLabel: string;
  Icon: typeof Flame;
}[] = [
  { id: 'market', label: '赛场导播 & 能量控制', compactLabel: '赛场导播', Icon: Flame },
  { id: 'playground', label: '互动测试 & 模拟观众', compactLabel: '互动模拟', Icon: Gamepad2 },
  { id: 'bridge', label: '抖音真机接入', compactLabel: '抖音接入', Icon: Radio },
  { id: 'obs', label: 'OBS 推流 & 积分榜', compactLabel: 'OBS/积分', Icon: Trophy },
];

export function ConsoleApp({ compact = false }: ConsoleAppProps): JSX.Element {
  const [activeTab, setActiveTab] = useState<ConsoleTabId>('market');
  const [soloModeBusy, setSoloModeBusy] = useState(false);
  const [soloNicknameReq, setSoloNicknameReq] = useState<string | null>(null);
  const [soloNicknameSeq, setSoloNicknameSeq] = useState(0);
  const soloModeBusyRef = useRef(false);
  const api = useConsoleApi();

  const activeEventCount = api.snapshot?.activeEvents.length ?? 0;
  const simEnabled = api.snapshot?.simulator.enabled ?? false;
  const effectiveBridge = api.bridgeStatus ?? api.snapshot?.bridge ?? null;
  const bridgeConnected = isBridgeEffectivelyConnected(effectiveBridge);
  const browserIngestDiag = getBrowserIngestDiagnostics(effectiveBridge);
  const serverPort =
    (typeof window !== 'undefined' && window.location.port) || String(PORTS.SERVER);

  const isPaused = api.snapshot?.paused;
  const hasSnapshot = api.snapshot !== null;
  const { controlRound, goLiveClean, injectAction, pushToast, refreshBgmCatalog } = api;

  const handlePauseToggle = useCallback(() => {
    if (!hasSnapshot) return;
    void controlRound(
      { action: isPaused ? 'RESUME' : 'PAUSE' },
      isPaused ? '赛场已恢复运行' : '赛场已暂停'
    );
  }, [hasSnapshot, isPaused, controlRound]);

  const handleNextRound = useCallback(() => {
    void controlRound({ action: 'NEXT_ROUND' }, '已切换至下一回合');
  }, [controlRound]);

  const handleGoLiveClean = useCallback(() => {
    void goLiveClean(true);
  }, [goLiveClean]);

  const handleStartSoloEmptyRoom = useCallback(() => {
    if (soloModeBusyRef.current) return;
    soloModeBusyRef.current = true;
    setSoloModeBusy(true);
    setActiveTab('playground');
    setSoloNicknameReq(SOLO_TEST_VIEWER_NICKNAME);
    setSoloNicknameSeq((seq) => seq + 1);

    void (async () => {
      try {
        const cleaned = await goLiveClean(true);
        if (!cleaned) return;
        const entered = await injectAction(
          buildSoloTestInjectRequest(SOLO_TEST_VIEWER_NICKNAME, 'ENTER', {
            isFollower: false,
          }),
          `空直播间单人测试：${SOLO_TEST_VIEWER_NICKNAME} 进场`
        );
        if (entered) {
          pushToast(
            'info',
            `👤 ${SOLO_TEST_MODE_LABEL}已就绪`,
            `已清空模拟观众，仅「${SOLO_TEST_VIEWER_NICKNAME}」在围观席，可直接操控进场、关注与弹幕互动`
          );
        }
      } finally {
        soloModeBusyRef.current = false;
        setSoloModeBusy(false);
      }
    })();
  }, [goLiveClean, injectAction, pushToast]);

  const handleOpenBridgeTab = useCallback((tab: ConsoleTabId) => {
    setActiveTab(tab);
  }, []);

  const handleRefreshBgmCatalog = useCallback(
    () => refreshBgmCatalog(true),
    [refreshBgmCatalog]
  );

  return (
    <div className="flex h-full w-full min-h-0 flex-col overflow-hidden bg-[#0B1020] text-slate-100 antialiased selection:bg-[#38BDF8]/30 selection:text-white">
      {/* Top Telemetry & Quick Controls Strip */}
      <TelemetryHeader
        compact={compact}
        wsState={api.wsState}
        snapshot={api.snapshot}
        bridgeStatus={api.bridgeStatus}
        giftCookieAlert={api.giftCookieAlert}
        busyKey={api.busyKey}
        goLiveCleanAck={api.lastGoLiveCleanAt !== null}
        soloModeBusy={soloModeBusy}
        perfTelemetry={api.perfTelemetry}
        clientWorkerStats={api.clientWorkerStats}
        onPauseToggle={handlePauseToggle}
        onNextRound={handleNextRound}
        onGoLiveClean={handleGoLiveClean}
        onStartSoloEmptyRoom={handleStartSoloEmptyRoom}
        onReconnectWs={api.reconnectWs}
        onOpenBridgeTab={handleOpenBridgeTab}
      />

      {/* Primary Studio Navigation Tabs */}
      <nav
        className={`shrink-0 border-b border-slate-800/90 bg-[#0D1426]/95 ${
          compact ? 'px-2.5 pt-2' : 'px-4 pt-2.5 lg:px-5'
        }`}
        aria-label="导播中控功能区"
      >
        <div
          className={`flex items-center gap-1 overflow-x-auto ${
            compact ? '' : 'mx-auto max-w-[1440px]'
          }`}
        >
          {TABS.map(({ id, label, compactLabel, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`relative flex shrink-0 items-center gap-1.5 rounded-t-lg border-x border-t px-3 py-2 text-xs font-bold transition ${
                  active
                    ? 'border-slate-700/90 bg-[#0B1020] text-white'
                    : 'border-transparent bg-transparent text-slate-400 hover:bg-slate-800/40 hover:text-slate-200'
                }`}
              >
                <Icon
                  className={`h-3.5 w-3.5 ${
                    active ? 'text-[#38BDF8]' : 'text-slate-500'
                  }`}
                />
                <span>{compact ? compactLabel : label}</span>

                {/* Tab Live Status Pills */}
                {id === 'market' && activeEventCount > 0 && (
                  <span className="rounded-full bg-[#FF3B4E]/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#FF5C6C] tabular-nums">
                    {activeEventCount}
                  </span>
                )}
                {id === 'playground' && simEnabled && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-[#00D084] shadow-[0_0_6px_#00D084]"
                    title="模拟观众运行中"
                  />
                )}
                {id === 'bridge' && api.giftCookieAlert.shouldWarnMissingGiftCookie && (
                  <span
                    className="h-2 w-2 animate-pulse rounded-full bg-[#FFD166]"
                    title="检测到真机弹幕无礼物，请检查 sessionid_ss Cookie"
                  />
                )}
                {id === 'bridge' &&
                  !api.giftCookieAlert.shouldWarnMissingGiftCookie &&
                  browserIngestDiag.isAwaitingHeartbeat && (
                    <span
                      className="h-2 w-2 animate-pulse rounded-full bg-amber-400 shadow-[0_0_6px_#F59E0B]"
                      title={browserIngestDiag.badgeText}
                    />
                  )}
                {id === 'bridge' &&
                  bridgeConnected &&
                  !api.giftCookieAlert.shouldWarnMissingGiftCookie && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-[#00D084] shadow-[0_0_6px_#00D084]"
                      title={
                        browserIngestDiag.isVerifiedLive
                          ? browserIngestDiag.badgeText
                          : '桥接在线'
                      }
                    />
                  )}
                {id === 'obs' && api.careerLeaderboard.length > 0 && !compact && (
                  <span className="rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                    {api.careerLeaderboard.length}
                  </span>
                )}

                {active && (
                  <span className="absolute inset-x-0 -bottom-px h-0.5 bg-gradient-to-r from-[#38BDF8] via-[#FFD166] to-[#FF3B4E]" />
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Main Scrollable Content Area */}
      <main
        className={`min-h-0 flex-1 overflow-y-auto ${
          compact ? 'px-3 py-3' : 'px-4 py-4 lg:px-5'
        }`}
      >
        <div className={compact ? 'space-y-3' : 'mx-auto max-w-[1440px] space-y-4'}>
          {/* Disconnected Helper Banner */}
          {api.wsState !== 'OPEN' && !api.snapshot && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FFD166]/45 bg-[#FFD166]/10 px-3.5 py-2.5 text-xs text-[#FFD166]">
              <div className="flex items-center gap-2">
                <WifiOff className="h-4 w-4 shrink-0" />
                <span>
                  正在连接导播后端 (<code className="font-mono">/ws/console</code>) —— 请确认后端服务已在端口{' '}
                  <code className="font-mono">{serverPort}</code> 启动。
                </span>
              </div>
              <button
                type="button"
                onClick={api.reconnectWs}
                className="inline-flex items-center gap-1 rounded-lg border border-[#FFD166]/50 bg-[#0B1020] px-2.5 py-1 text-[11px] font-bold text-[#FFD166] hover:bg-[#FFD166]/15"
              >
                <RefreshCw className="h-3 w-3" />
                <span>立即重连</span>
              </button>
            </div>
          )}

          {/* Active Tab Panel */}
          {activeTab === 'market' && (
            <MarketDirectorTab
              compact={compact}
              snapshot={api.snapshot}
              stocks={api.stocks}
              eventTemplates={api.eventTemplates}
              patterns={api.patterns}
              bgmCatalog={api.bgmCatalog}
              busyKey={api.busyKey}
              onTriggerPattern={api.triggerPattern}
              onUpdateRules={api.updateRules}
              onTriggerEvent={api.triggerEvent}
              onNudgePrice={api.nudgePrice}
              onControlRound={api.controlRound}
              onRefreshBgmCatalog={handleRefreshBgmCatalog}
              onControlBgm={api.controlBgm}
            />
          )}

          {activeTab === 'playground' && (
            <InteractivePlaygroundTab
              compact={compact}
              snapshot={api.snapshot}
              gifts={api.gifts}
              busyKey={api.busyKey}
              goLiveCleanAck={api.lastGoLiveCleanAt !== null}
              requestedNickname={soloNicknameReq}
              requestedNicknameSeq={soloNicknameSeq}
              onInjectAction={api.injectAction}
              onUpdateSimulator={api.updateSimulator}
              onGoLiveClean={api.goLiveClean}
              onTriggerPattern={api.triggerPattern}
              onTriggerEvent={api.triggerEvent}
              onNudgePrice={api.nudgePrice}
              onControlRound={api.controlRound}
              onNotify={api.pushToast}
            />
          )}

          {activeTab === 'bridge' && (
            <DouyinBridgeTab
              compact={compact}
              bridgeStatus={effectiveBridge}
              eventLogs={api.eventLogs}
              giftCookieAlert={api.giftCookieAlert}
              requireFollowToTrade={api.snapshot?.requireFollowToTrade ?? false}
              busyKey={api.busyKey}
              goLiveCleanAck={api.lastGoLiveCleanAt !== null}
              onConfigureBridge={api.configureBridge}
              onStopBridge={api.stopBridge}
              onGoLiveClean={api.goLiveClean}
              onUpdateRules={api.updateRules}
              onClearLogs={api.clearEventLogs}
              onResetGiftCookieAlert={api.resetGiftCookieAlert}
              onNotify={api.pushToast}
            />
          )}

          {activeTab === 'obs' && (
            <ObsAndRankingsTab
              compact={compact}
              snapshot={api.snapshot}
              careerLeaderboard={api.careerLeaderboard}
              wealthLeaderboard={api.wealthLeaderboard}
              roundHistory={api.roundHistory}
              busyKey={api.busyKey}
              onRefreshRankings={api.refreshRankings}
              onControlRound={api.controlRound}
              onNotify={api.pushToast}
            />
          )}

          {/* Subtle Studio Footer */}
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-3 pb-2 text-[10px] text-slate-500">
            <span className="flex items-center gap-1.5">
              <Activity className="h-3 w-3 text-[#38BDF8]" />
              <span>{COMPLIANCE_DISCLAIMER}</span>
            </span>
            {api.lastSyncAt && (
              <span className="font-mono tabular-nums">
                WS /ws/console · LiveSync OK
              </span>
            )}
          </footer>
        </div>
      </main>

      {/* Instant Visual Feedback Toasts */}
      <ToastOverlay toasts={api.toasts} onDismiss={api.dismissToast} />
    </div>
  );
}

export default ConsoleApp;
