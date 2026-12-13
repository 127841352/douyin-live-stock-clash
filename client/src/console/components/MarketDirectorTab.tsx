import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Bolt,
  Bot,
  Check,
  Clock,
  Compass,
  Flame,
  Gauge,
  Megaphone,
  Mountain,
  Music,
  Pause,
  Play,
  RefreshCw,
  Send,
  Settings2,
  ShieldAlert,
  SkipForward,
  Sparkles,
  Square,
  UserCheck,
  Zap,
} from 'lucide-react';
import {
  PHASE_LABELS,
  TIMING,
  containsForbiddenStageText,
  type BgmCatalogResponse,
  type GameStateSnapshot,
  type HostBgmControlRequest,
  type HostPatternTriggerRequest,
  type HostRoundControlRequest,
  type HostRulesUpdateRequest,
  type HostTriggerEventRequest,
  type MarketEventKind,
  type MarketEventTemplate,
  type RoundPhase,
  type StockDefinition,
  type TechnicalPatternCategory,
  type TechnicalPatternDefinition,
} from '@livestock/shared';
import { formatCountdown, formatPoints, formatPrice, formatSignedPct } from '../format';
import { FOLLOW_GATE_REASSURANCE_NOTE } from '../bridgeDiagnostics';
import type {
  HostPriceNudgeOrSpectacleRequest,
  HostSpectacleAction,
} from '../useConsoleApi';

interface MarketDirectorTabProps {
  compact: boolean;
  snapshot: GameStateSnapshot | null;
  stocks: readonly StockDefinition[];
  eventTemplates: readonly MarketEventTemplate[];
  patterns: readonly TechnicalPatternDefinition[];
  bgmCatalog?: BgmCatalogResponse;
  busyKey: string | null;
  onTriggerPattern: (req: HostPatternTriggerRequest, label?: string) => Promise<boolean>;
  onUpdateRules: (req: HostRulesUpdateRequest, label?: string) => Promise<boolean>;
  onTriggerEvent: (req: HostTriggerEventRequest, label?: string) => Promise<boolean>;
  onNudgePrice: (req: HostPriceNudgeOrSpectacleRequest, label?: string) => Promise<boolean>;
  onControlRound: (req: HostRoundControlRequest, label?: string) => Promise<boolean>;
  onRefreshBgmCatalog?: () => Promise<BgmCatalogResponse | null>;
  onControlBgm?: (req: HostBgmControlRequest, label?: string) => Promise<boolean>;
}

type EventCategory = 'ALL' | 'BULL' | 'BEAR' | 'CHAOS' | 'RESCUE' | 'FREEZE';
type PatternFilter = 'ALL' | TechnicalPatternCategory;

function classifyEventCategory(kind: MarketEventKind): Exclude<EventCategory, 'ALL'> {
  switch (kind) {
    case 'BULL_NEWS':
    case 'WHALE_PUMP':
    case 'RETAIL_RALLY':
    case 'GIFT_CATALYST':
      return 'BULL';
    case 'BEAR_NEWS':
    case 'WHALE_DUMP':
      return 'BEAR';
    case 'POLICY_RESCUE':
      return 'RESCUE';
    case 'CIRCUIT_BREAKER':
      return 'FREEZE';
    case 'VOLATILITY_STORM':
      return 'CHAOS';
  }
}

const CATEGORY_META: Record<
  Exclude<EventCategory, 'ALL'>,
  {
    label: string;
    border: string;
    badge: string;
    glow: string;
    accentText: string;
  }
> = {
  BULL: {
    label: '上冲加速',
    border: 'border-[#FF3B4E]/35 hover:border-[#FF3B4E]/80',
    badge: 'bg-[#FF3B4E]/15 text-[#FF3B4E] border-[#FF3B4E]/35',
    glow: 'hover:bg-[#FF3B4E]/[0.07]',
    accentText: 'text-[#FF3B4E]',
  },
  BEAR: {
    label: '下压推进',
    border: 'border-[#00D084]/35 hover:border-[#00D084]/80',
    badge: 'bg-[#00D084]/15 text-[#00D084] border-[#00D084]/35',
    glow: 'hover:bg-[#00D084]/[0.07]',
    accentText: 'text-[#00D084]',
  },
  CHAOS: {
    label: '风暴震荡',
    border: 'border-purple-500/35 hover:border-purple-400/80',
    badge: 'bg-purple-500/15 text-purple-300 border-purple-400/35',
    glow: 'hover:bg-purple-500/[0.08]',
    accentText: 'text-purple-300',
  },
  RESCUE: {
    label: '全员回血',
    border: 'border-[#FFD166]/45 hover:border-[#FFD166]/90',
    badge: 'bg-[#FFD166]/15 text-[#FFD166] border-[#FFD166]/40',
    glow: 'hover:bg-[#FFD166]/[0.08]',
    accentText: 'text-[#FFD166]',
  },
  FREEZE: {
    label: '冰封暂停',
    border: 'border-[#38BDF8]/40 hover:border-[#38BDF8]/85',
    badge: 'bg-[#38BDF8]/15 text-[#38BDF8] border-[#38BDF8]/40',
    glow: 'hover:bg-[#38BDF8]/[0.08]',
    accentText: 'text-[#38BDF8]',
  },
};

const PATTERN_CATEGORY_META: Record<
  TechnicalPatternCategory,
  {
    label: string;
    border: string;
    activeRing: string;
    badge: string;
    accentText: string;
  }
> = {
  BULLISH: {
    label: '上冲冲锋波',
    border: 'border-[#FF3B4E]/30 hover:border-[#FF3B4E]/75 hover:bg-[#FF3B4E]/[0.07]',
    activeRing: 'border-[#FF3B4E] bg-[#FF3B4E]/15 ring-1 ring-[#FF3B4E]/50',
    badge: 'border-[#FF3B4E]/40 bg-[#FF3B4E]/15 text-[#FF6B7B]',
    accentText: 'text-[#FF5C6C]',
  },
  BEARISH: {
    label: '下压突袭波',
    border: 'border-[#00D084]/30 hover:border-[#00D084]/75 hover:bg-[#00D084]/[0.07]',
    activeRing: 'border-[#00D084] bg-[#00D084]/15 ring-1 ring-[#00D084]/50',
    badge: 'border-[#00D084]/40 bg-[#00D084]/15 text-[#2EF0A5]',
    accentText: 'text-[#2EF0A5]',
  },
  NEUTRAL: {
    label: '双向蓄力波',
    border: 'border-[#FFD166]/35 hover:border-[#FFD166]/80 hover:bg-[#FFD166]/[0.07]',
    activeRing: 'border-[#FFD166] bg-[#FFD166]/15 ring-1 ring-[#FFD166]/50',
    badge: 'border-[#FFD166]/40 bg-[#FFD166]/15 text-[#FFD166]',
    accentText: 'text-[#FFD166]',
  },
};

const ROUND_PHASES: readonly RoundPhase[] = [
  'PRE_OPEN',
  'MORNING_SESSION',
  'MIDDAY_EVENT',
  'CLOSING_BELL',
  'SETTLEMENT',
];

const COOLDOWN_OPTIONS = [30, 45, 60] as const;

export const CUSTOM_EVENT_DRIFT_MIN_PCT = 0.5;
export const CUSTOM_EVENT_DRIFT_MAX_PCT = 5.5;
export const CUSTOM_EVENT_VOLATILITY_MIN = 1.0;
export const CUSTOM_EVENT_VOLATILITY_MAX = 2.2;

export const SPECTACLE_BUTTONS: readonly {
  action: HostSpectacleAction;
  label: string;
  hint: string;
  className: string;
}[] = [
  {
    action: 'NEEDLE_UP',
    label: '⚡ 向上突刺',
    hint: '触发向上能量尖刺并平滑回弹，展示慢动作放大与玻璃震碎特效',
    className:
      'border-[#FFD166]/60 bg-gradient-to-r from-[#FF3B4E]/22 via-[#F59E0B]/20 to-[#FFD166]/18 text-[#FFE699] shadow-sm shadow-[#F59E0B]/15 hover:brightness-110',
  },
  {
    action: 'NEEDLE_DOWN',
    label: '⚡ 向下突刺',
    hint: '触发向下能量尖刺并极速回弹，展示慢动作放大与碎屏裂变特效',
    className:
      'border-[#00D084]/65 bg-gradient-to-r from-[#059669]/28 via-[#00D084]/22 to-[#34D399]/18 text-[#D1FAE5] shadow-sm shadow-[#00D084]/20 hover:brightness-110',
  },
  {
    action: 'BREAK_HIGH',
    label: '🔥 刷新最高能量',
    hint: '推动能量突破本局最高纪录（限幅内），触发炽金破顶特效',
    className:
      'border-[#FF5C6C]/70 bg-gradient-to-r from-[#FF3B4E]/32 via-[#F59E0B]/25 to-[#FFD166]/22 text-[#FFF7ED] shadow-sm shadow-[#FF3B4E]/20 hover:brightness-110',
  },
  {
    action: 'BREAK_LOW',
    label: '⚡ 刷新最低谷值',
    hint: '推动能量突破本局最低谷值（限幅内），触发疾风裂变特效',
    className:
      'border-[#2EF0A5]/70 bg-gradient-to-r from-[#059669]/30 via-[#00D084]/24 to-[#2EF0A5]/22 text-[#D1FAE5] shadow-sm shadow-[#00D084]/20 hover:brightness-110',
  },
  {
    action: 'SURGE_ZOOM_UP',
    label: '🔍 上冲全屏特写',
    hint: '不改动当前能量与积分，触发全屏放大特写镜头聚焦实时上冲波动并在数秒后平滑回正',
    className:
      'border-[#FF4D6D]/75 bg-gradient-to-r from-[#FF3B4E]/35 via-[#F43F5E]/25 to-[#F59E0B]/22 text-[#FFF1F2] shadow-sm shadow-[#FF3B4E]/25 hover:brightness-110',
  },
  {
    action: 'SURGE_ZOOM_DOWN',
    label: '🔍 下压全屏特写',
    hint: '不改动当前能量与积分，触发全屏放大特写镜头聚焦实时下压波动并在数秒后平滑回正',
    className:
      'border-[#22D3EE]/70 bg-gradient-to-r from-[#059669]/32 via-[#00D084]/25 to-[#22D3EE]/22 text-[#ECFEFF] shadow-sm shadow-[#00D084]/25 hover:brightness-110',
  },
  {
    action: 'REPLAY_INTRO',
    label: '🎬 预览新局开场',
    hint: '不改动当前能量与积分，向舞台广播黑屏→能量波加速加载→分区依次入场开场动画',
    className:
      'border-violet-400/65 bg-gradient-to-r from-violet-500/28 via-indigo-500/22 to-[#38BDF8]/20 text-violet-100 shadow-sm shadow-violet-500/20 hover:brightness-110',
  },
] as const;

function MarketDirectorTabImpl({
  compact,
  snapshot,
  stocks,
  eventTemplates,
  patterns,
  bgmCatalog,
  busyKey,
  onTriggerPattern,
  onUpdateRules,
  onTriggerEvent,
  onNudgePrice,
  onControlRound,
  onRefreshBgmCatalog,
  onControlBgm,
}: MarketDirectorTabProps) {
  const [categoryFilter, setCategoryFilter] = useState<EventCategory>('ALL');
  const [patternFilter, setPatternFilter] = useState<PatternFilter>('ALL');
  const [spectacleStatus, setSpectacleStatus] = useState<{
    label: string;
    ok: boolean;
  } | null>(null);
  const spectacleStatusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (spectacleStatusTimerRef.current !== null) {
        window.clearTimeout(spectacleStatusTimerRef.current);
      }
    };
  }, []);

  const handleTriggerSpectacle = async (action: HostSpectacleAction, label: string) => {
    const ok = await onNudgePrice({ action }, label);
    setSpectacleStatus({ label, ok });
    if (spectacleStatusTimerRef.current !== null) {
      window.clearTimeout(spectacleStatusTimerRef.current);
    }
    spectacleStatusTimerRef.current = window.setTimeout(() => {
      setSpectacleStatus(null);
    }, 3200);
  };

  // Custom breaking meme-event composer state (100% compliant defaults)
  const [customTitle, setCustomTitle] = useState('导播突发热搜');
  const [customHeadline, setCustomHeadline] = useState(
    '【导播特讯】全网话题瞬间爆火，红绿双方展开巅峰拉扯！'
  );
  const [customDirection, setCustomDirection] = useState<'BULL' | 'NEUTRAL' | 'BEAR'>('BULL');
  const [customIntensityPct, setCustomIntensityPct] = useState(3);
  const [customVolatility, setCustomVolatility] = useState(1.4);
  const [customDurationSec, setCustomDurationSec] = useState(15);
  const [customReviveRooftop, setCustomReviveRooftop] = useState(false);

  const activeTemplateIds = useMemo(() => {
    return new Set((snapshot?.activeEvents ?? []).map((e) => e.templateId));
  }, [snapshot?.activeEvents]);

  const filteredTemplates = useMemo(() => {
    if (categoryFilter === 'ALL') return eventTemplates;
    return eventTemplates.filter(
      (tpl) => classifyEventCategory(tpl.kind) === categoryFilter
    );
  }, [categoryFilter, eventTemplates]);

  const eventCategoryCounts = useMemo(() => {
    const counts: Record<Exclude<EventCategory, 'ALL'>, number> = {
      BULL: 0,
      BEAR: 0,
      CHAOS: 0,
      RESCUE: 0,
      FREEZE: 0,
    };
    for (const tpl of eventTemplates) {
      counts[classifyEventCategory(tpl.kind)] += 1;
    }
    return counts;
  }, [eventTemplates]);

  const activeBattleDurationSec =
    (TIMING.PHASE_DURATIONS_SEC.MORNING_SESSION ?? 0) +
    (TIMING.PHASE_DURATIONS_SEC.MIDDAY_EVENT ?? 0) +
    (TIMING.PHASE_DURATIONS_SEC.CLOSING_BELL ?? 0);

  const filteredPatterns = useMemo(() => {
    if (patternFilter === 'ALL') return patterns;
    return patterns.filter((p) => p.category === patternFilter);
  }, [patternFilter, patterns]);

  const patternCounts = useMemo(() => {
    let bullish = 0;
    let bearish = 0;
    let neutral = 0;
    for (const p of patterns) {
      if (p.category === 'BULLISH') bullish += 1;
      else if (p.category === 'BEARISH') bearish += 1;
      else neutral += 1;
    }
    return { bullish, bearish, neutral };
  }, [patterns]);

  const customTitleForbidden = useMemo(
    () => containsForbiddenStageText(customTitle),
    [customTitle]
  );
  const customHeadlineForbidden = useMemo(
    () => containsForbiddenStageText(customHeadline),
    [customHeadline]
  );
  const hasForbiddenCustomText = customTitleForbidden || customHeadlineForbidden;

  const handleSubmitCustomEvent = async (e: FormEvent) => {
    e.preventDefault();
    const title = customTitle.trim();
    const headline = customHeadline.trim();
    if (!title || !headline || hasForbiddenCustomText) return;
    const sign = customDirection === 'BULL' ? 1 : customDirection === 'BEAR' ? -1 : 0;
    const clampedIntensityPct = Math.min(
      CUSTOM_EVENT_DRIFT_MAX_PCT,
      Math.max(CUSTOM_EVENT_DRIFT_MIN_PCT, customIntensityPct)
    );
    const driftPct = sign * (clampedIntensityPct / 100);
    const volatilityMult = Math.min(
      CUSTOM_EVENT_VOLATILITY_MAX,
      Math.max(CUSTOM_EVENT_VOLATILITY_MIN, customVolatility)
    );
    await onTriggerEvent(
      {
        custom: {
          title,
          headline,
          driftPct,
          volatilityMult,
          durationSec: customDurationSec,
          reviveRooftop: customReviveRooftop,
        },
      },
      title
    );
  };

  // Live 60/40 Engine & Order-Flow Telemetry
  const orderFlow = snapshot?.orderFlow;
  const patternState = snapshot?.pattern;
  const buyRatioPct = Math.round(
    orderFlow?.buyRatioPct ?? snapshot?.sentiment.bullPowerPct ?? 50
  );
  const sellRatioPct = Math.max(0, 100 - buyRatioPct);
  const windowBuyPower = orderFlow?.windowBuyPower ?? 0;
  const windowSellPower = orderFlow?.windowSellPower ?? 0;
  const windowNetPower = orderFlow?.windowNetPower ?? windowBuyPower - windowSellPower;
  const activeBuyers = orderFlow?.activeBuyers ?? snapshot?.sentiment.bullCount ?? 0;
  const activeSellers = orderFlow?.activeSellers ?? snapshot?.sentiment.bearCount ?? 0;
  const activeBuyScore = orderFlow?.activeBuyScore ?? 0;
  const activeSellScore = orderFlow?.activeSellScore ?? 0;
  const buyOrderCount10s = orderFlow?.buyOrderCount10s ?? 0;
  const sellOrderCount10s = orderFlow?.sellOrderCount10s ?? 0;
  const autoWeightPct = Math.round((orderFlow?.autonomousWeight ?? 0.6) * 100);
  const crowdWeightPct = Math.round((orderFlow?.crowdWeight ?? 0.4) * 100);
  const lastAutoDelta = orderFlow?.lastAutonomousDeltaPct ?? 0;
  const lastCrowdDelta = orderFlow?.lastCrowdDeltaPct ?? 0;

  const formatDeltaPctPoints = (pctPoints: number): string => {
    if (!Number.isFinite(pctPoints)) return '--';
    const rounded = Math.round(pctPoints * 100) / 100;
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    return `${normalized >= 0 ? '+' : ''}${normalized.toFixed(2)}%`;
  };

  const requireFollowToTrade = snapshot?.requireFollowToTrade ?? false;
  const autoReplyEnabled = snapshot?.autoReplyEnabled ?? true;
  const activeCooldownSec = snapshot?.cooldownSeconds ?? 45;

  return (
    <div className="space-y-4">
      {/* 1. Real-Time 60/40 Engine & Order-Flow Panel */}
      <section className="rounded-xl border border-[#38BDF8]/30 bg-gradient-to-br from-[#10192F]/95 via-[#0F172A]/95 to-[#13182E]/95 p-3.5 shadow-lg shadow-black/25">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gauge className="h-4 w-4 text-[#38BDF8]" />
            <h2 className="text-sm font-bold text-slate-100">
              实时 60/40 引擎与红绿战力遥测
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
            <span className="rounded-md border border-[#38BDF8]/40 bg-[#38BDF8]/12 px-2 py-0.5 font-bold text-[#38BDF8]">
              {autoWeightPct}% 自主波形 / {crowdWeightPct}% 观众合力
            </span>
            <span
              className={`rounded-md border border-slate-800 bg-[#0B1020] px-2 py-0.5 text-[10px] ${
                lastAutoDelta > 0
                  ? 'text-[#FF5C6C]'
                  : lastAutoDelta < 0
                    ? 'text-[#24E69B]'
                    : 'text-slate-400'
              }`}
              title="最近一帧自主能量波贡献"
            >
              波形 {formatDeltaPctPoints(lastAutoDelta)}
            </span>
            <span
              className={`rounded-md border border-slate-800 bg-[#0B1020] px-2 py-0.5 text-[10px] ${
                lastCrowdDelta > 0
                  ? 'text-[#FF5C6C]'
                  : lastCrowdDelta < 0
                    ? 'text-[#24E69B]'
                    : 'text-slate-400'
              }`}
              title="最近一帧观众合力贡献"
            >
              合力 {formatDeltaPctPoints(lastCrowdDelta)}
            </span>
          </div>
        </div>

        <div className={`grid gap-3 ${compact ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'}`}>
          {/* Left: Real Order-Flow Tug-of-War & 10s Counts */}
          <div
            className={`space-y-2.5 rounded-xl border border-slate-800/90 bg-[#0B1020]/85 p-3 ${
              compact ? '' : 'lg:col-span-7'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
              <div className="flex items-center gap-2">
                <span className="font-extrabold text-[#FF5C6C]">
                  🔥 上冲战力 {buyRatioPct}%
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  ({Math.round(windowBuyPower).toLocaleString('zh-CN')})
                </span>
              </div>
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  windowNetPower > 0
                    ? 'border-[#FF3B4E]/40 bg-[#FF3B4E]/12 text-[#FF5C6C]'
                    : windowNetPower < 0
                      ? 'border-[#00D084]/45 bg-[#00D084]/12 text-[#24E69B]'
                      : 'border-slate-700 bg-slate-800 text-slate-300'
                }`}
              >
                净差 {windowNetPower >= 0 ? '+' : ''}
                {Math.round(windowNetPower).toLocaleString('zh-CN')}
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-slate-400">
                  ({Math.round(windowSellPower).toLocaleString('zh-CN')})
                </span>
                <span className="font-extrabold text-[#24E69B]">
                  下压战力 {sellRatioPct}% ⚡
                </span>
              </div>
            </div>

            {/* Live Split Bar */}
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-900 ring-1 ring-slate-800">
              <div
                className="flex items-center justify-start bg-gradient-to-r from-[#FF3B4E] to-[#FF6B7B] transition-all duration-300"
                style={{ width: `${buyRatioPct}%` }}
              />
              <div
                className="flex items-center justify-end bg-gradient-to-l from-[#00D084] to-[#2EF0A5] transition-all duration-300"
                style={{ width: `${sellRatioPct}%` }}
              />
            </div>

            {/* Real Order-Flow Metrics Grid */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 tabular-nums">
              <div className="rounded-lg border border-slate-800/80 bg-[#10172A]/80 px-2.5 py-1.5">
                <div className="text-[10px] text-slate-500">上冲在场</div>
                <div className="mt-0.5 font-mono text-xs font-bold text-[#FF5C6C]">
                  {activeBuyers} 人
                </div>
                <div className="font-mono text-[10px] text-slate-400">
                  {formatPoints(activeBuyScore)}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800/80 bg-[#10172A]/80 px-2.5 py-1.5">
                <div className="text-[10px] text-slate-500">下压在场</div>
                <div className="mt-0.5 font-mono text-xs font-bold text-[#24E69B]">
                  {activeSellers} 人
                </div>
                <div className="font-mono text-[10px] text-slate-400">
                  {formatPoints(activeSellScore)}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800/80 bg-[#10172A]/80 px-2.5 py-1.5">
                <div className="text-[10px] text-slate-500">10秒上冲波次</div>
                <div className="mt-0.5 font-mono text-xs font-bold text-[#FF5C6C]">
                  {buyOrderCount10s} 波
                </div>
                <div className="text-[10px] text-slate-500">滑窗统计</div>
              </div>

              <div className="rounded-lg border border-slate-800/80 bg-[#10172A]/80 px-2.5 py-1.5">
                <div className="text-[10px] text-slate-500">10秒下压波次</div>
                <div className="mt-0.5 font-mono text-xs font-bold text-[#24E69B]">
                  {sellOrderCount10s} 波
                </div>
                <div className="text-[10px] text-slate-500">滑窗统计</div>
              </div>
            </div>
          </div>

          {/* Right: Live Wave Pattern & Key Energy Levels */}
          <div
            className={`flex flex-col justify-between rounded-xl border border-slate-800/90 bg-[#0B1020]/85 p-3 ${
              compact ? '' : 'lg:col-span-5'
            }`}
          >
            {patternState ? (
              <>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-extrabold text-white">
                        📐 {patternState.name}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                          PATTERN_CATEGORY_META[patternState.category].badge
                        }`}
                      >
                        {PATTERN_CATEGORY_META[patternState.category].label}
                      </span>
                    </div>
                    {patternState.signalJustTriggered ? (
                      <span className="rounded bg-[#FFD166]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#FFD166] animate-pulse">
                        ⚡ 能量突破
                      </span>
                    ) : (
                      <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                        进度 {Math.round(patternState.progress * 100)}%
                      </span>
                    )}
                  </div>

                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-300">
                    <span className="font-semibold text-[#38BDF8]">
                      当前阶段：{patternState.stageLabel}
                    </span>
                  </div>

                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#38BDF8] via-[#FFD166] to-[#FF3B4E] transition-all duration-300"
                      style={{
                        width: `${Math.min(100, Math.max(4, Math.round(patternState.progress * 100)))}%`,
                      }}
                    />
                  </div>

                  <p className="mt-2 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                    {patternState.taComment}
                  </p>
                </div>

                {/* Key Lower / Mid / Upper Energy Levels */}
                <div className="mt-2.5 grid grid-cols-3 gap-1.5 border-t border-slate-800/80 pt-2 font-mono text-[10px] tabular-nums">
                  <div className="rounded bg-[#00D084]/10 px-2 py-1 text-center">
                    <div className="text-[9px] text-slate-400">下限防线</div>
                    <div className="font-bold text-[#2EF0A5]">
                      {formatPrice(patternState.supportPrice)}
                    </div>
                  </div>
                  <div className="rounded bg-[#FFD166]/10 px-2 py-1 text-center">
                    <div className="text-[9px] text-slate-400">决胜中轴</div>
                    <div className="font-bold text-[#FFD166]">
                      {patternState.necklinePrice !== undefined
                        ? formatPrice(patternState.necklinePrice)
                        : '--'}
                    </div>
                  </div>
                  <div className="rounded bg-[#FF3B4E]/10 px-2 py-1 text-center">
                    <div className="text-[9px] text-slate-400">上限目标</div>
                    <div className="font-bold text-[#FF5C6C]">
                      {formatPrice(patternState.resistancePrice)}
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-slate-500">
                等待能量波引擎快照...
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 2. 12 Arcade Energy Wave Patterns 1-Click Switcher */}
      <section className="rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Compass className="h-4 w-4 text-[#FFD166]" />
            <h2 className="text-sm font-bold text-slate-100">
              12 种能量波趣味走势一键切换器 ({patterns.length})
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['ALL', `全部 (${patterns.length})`],
                ['BULLISH', `上冲波 (${patternCounts.bullish})`],
                ['BEARISH', `下压波 (${patternCounts.bearish})`],
                ['NEUTRAL', `双向蓄力 (${patternCounts.neutral})`],
              ] as const
            ).map(([cat, label]) => (
              <button
                key={cat}
                type="button"
                onClick={() => setPatternFilter(cat)}
                className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                  patternFilter === cat
                    ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#38BDF8]'
                    : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div
          className={`grid gap-2 ${
            compact
              ? 'grid-cols-2'
              : 'grid-cols-2 sm:grid-cols-3 xl:grid-cols-4'
          }`}
        >
          {filteredPatterns.map((pattern) => {
            const meta = PATTERN_CATEGORY_META[pattern.category];
            const isCurrent = patternState?.id === pattern.id;
            const isBusy = busyKey === `pattern:${pattern.id}`;
            return (
              <button
                key={pattern.id}
                type="button"
                disabled={isBusy}
                onClick={() =>
                  void onTriggerPattern({ patternId: pattern.id }, pattern.name)
                }
                className={`group flex flex-col justify-between rounded-xl border bg-[#0B1020]/85 p-2.5 text-left transition active:scale-[0.99] disabled:opacity-50 ${
                  isCurrent ? meta.activeRing : meta.border
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[9px] font-bold ${meta.badge}`}
                    >
                      {meta.label}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                      {pattern.durationCandles}段波
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-1">
                    <span className="truncate text-xs font-extrabold text-slate-100 group-hover:text-white">
                      📐 {pattern.name}
                    </span>
                    {isCurrent && (
                      <span className="shrink-0 rounded bg-[#FFD166]/20 px-1 py-0.5 text-[9px] font-bold text-[#FFD166]">
                        演绎中
                      </span>
                    )}
                  </div>
                  <p className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-slate-400">
                    {pattern.taSummary}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Room Rules Toggle Card + Gentle Price Nudge Toolbar */}
      <div className={`grid gap-4 ${compact ? 'grid-cols-1' : 'grid-cols-1 xl:grid-cols-12'}`}>
        {/* Room Rules Switch Card */}
        <section
          className={`rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25 ${
            compact ? '' : 'xl:col-span-5'
          }`}
        >
          <div className="mb-3 flex items-center gap-2">
            <Settings2 className="h-4 w-4 text-[#38BDF8]" />
            <h2 className="text-sm font-bold text-slate-100">直播间规则开关</h2>
          </div>

          <div className="space-y-3">
            {/* Follow-to-Trade Gate Switch */}
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
                  <UserCheck className="h-3.5 w-3.5 text-[#FF5C6C]" />
                  <span>关注后解锁弹幕互动</span>
                </div>
                <p className="mt-0.5 text-[10px] leading-relaxed text-slate-400">
                  开启后未关注观众发 1/2/3 将在舞台弹出「点关注领 1,000 分进队」引导气泡
                </p>
                <p className="mt-1 rounded-md border border-[#00D084]/30 bg-[#00D084]/10 px-2 py-1 text-[10px] font-medium leading-relaxed text-[#6EE7B7]">
                  ✓ {FOLLOW_GATE_REASSURANCE_NOTE}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={requireFollowToTrade}
                disabled={busyKey === 'rules:follow'}
                onClick={() =>
                  void onUpdateRules(
                    { requireFollowToTrade: !requireFollowToTrade },
                    !requireFollowToTrade
                      ? '已开启「关注后解锁弹幕互动」'
                      : '已关闭关注门槛（路人可直接进队）'
                  )
                }
                className={`relative inline-flex h-7 w-14 shrink-0 items-center rounded-full border p-0.5 transition disabled:opacity-50 ${
                  requireFollowToTrade
                    ? 'border-[#00D084]/70 bg-[#00D084]/25'
                    : 'border-slate-700 bg-slate-800'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full transition-transform ${
                    requireFollowToTrade
                      ? 'translate-x-7 bg-[#00D084] shadow-md shadow-[#00D084]/50'
                      : 'translate-x-0.5 bg-slate-400'
                  }`}
                />
              </button>
            </div>

            {/* Smart AI Auto-Reply HUD Switch */}
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
                  <Bot className="h-3.5 w-3.5 text-[#38BDF8]" />
                  <span>🤖 AI 评论自动回复（舞台左上角嘴替）</span>
                </div>
                <p className="mt-0.5 text-[10px] leading-relaxed text-slate-400">
                  开启后观众在公屏提问玩法、吐槽画饼或喊话助威时，舞台左上角嘴替卡片自动翻牌秒回
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="🤖 AI 评论自动回复（舞台左上角嘴替）"
                aria-checked={autoReplyEnabled}
                disabled={busyKey === 'rules:autoReply'}
                onClick={() =>
                  void onUpdateRules(
                    { autoReplyEnabled: !autoReplyEnabled },
                    !autoReplyEnabled
                      ? '已开启「AI 评论自动回复（舞台左上角嘴替）」'
                      : '已关闭「AI 评论自动回复」'
                  )
                }
                className={`relative inline-flex h-7 w-14 shrink-0 items-center rounded-full border p-0.5 transition disabled:opacity-50 ${
                  autoReplyEnabled
                    ? 'border-[#38BDF8]/70 bg-[#38BDF8]/25'
                    : 'border-slate-700 bg-slate-800'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full transition-transform ${
                    autoReplyEnabled
                      ? 'translate-x-7 bg-[#38BDF8] shadow-md shadow-[#38BDF8]/50'
                      : 'translate-x-0.5 bg-slate-400'
                  }`}
                />
              </button>
            </div>

            {/* Mountain Cooldown Duration */}
            <div className="rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-bold text-slate-200">
                  <Mountain className="h-3.5 w-3.5 text-[#FFD166]" />
                  <span>🛵 送外卖冷却时间</span>
                </span>
                <span className="font-mono text-[11px] font-bold text-[#FFD166] tabular-nums">
                  当前 {activeCooldownSec}秒 (点赞每赞 -2s)
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {COOLDOWN_OPTIONS.map((sec) => {
                  const active = activeCooldownSec === sec;
                  return (
                    <button
                      key={sec}
                      type="button"
                      disabled={busyKey === 'rules:cooldown'}
                      onClick={() =>
                        void onUpdateRules(
                          { cooldownSeconds: sec },
                          `送外卖冷却时间已设为 ${sec}秒`
                        )
                      }
                      className={`rounded-lg border py-1.5 text-xs font-bold transition disabled:opacity-50 ${
                        active
                          ? 'border-[#FFD166]/75 bg-[#FFD166]/18 text-[#FFD166]'
                          : 'border-slate-800 bg-[#10172A] text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      {sec}秒
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* Gentle Price Nudge Toolbar */}
        <section
          className={`flex flex-col justify-between rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25 ${
            compact ? '' : 'xl:col-span-7'
          }`}
        >
          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bolt className="h-4 w-4 text-[#FFD166]" />
                <h2 className="text-sm font-bold text-slate-100">赛场轻推与极限测试</h2>
              </div>
              {snapshot && (
                <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400 tabular-nums">
                  <span>
                    冲顶线{' '}
                    <strong className="text-[#FF3B4E]">
                      {formatPrice(snapshot.limitUpPrice)}
                    </strong>
                  </span>
                  <span className="text-slate-700">|</span>
                  <span>
                    触底线{' '}
                    <strong className="text-[#00D084]">
                      {formatPrice(snapshot.limitDownPrice)}
                    </strong>
                  </span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              <button
                type="button"
                disabled={busyKey === 'nudge:0.02'}
                onClick={() => void onNudgePrice({ deltaPct: 0.02 }, '+2% 上冲助推')}
                className="flex items-center justify-center gap-1.5 rounded-lg border border-[#FF3B4E]/45 bg-[#FF3B4E]/15 px-3 py-2.5 text-xs font-bold text-[#FF3B4E] transition hover:bg-[#FF3B4E]/25 active:scale-[0.98] disabled:opacity-50"
              >
                <Flame className="h-4 w-4" />
                <span>+2% 上冲助推</span>
              </button>

              <button
                type="button"
                disabled={busyKey === 'nudge:-0.02'}
                onClick={() => void onNudgePrice({ deltaPct: -0.02 }, '-2% 下压推进')}
                className="flex items-center justify-center gap-1.5 rounded-lg border border-[#00D084]/45 bg-[#00D084]/15 px-3 py-2.5 text-xs font-bold text-[#00D084] transition hover:bg-[#00D084]/25 active:scale-[0.98] disabled:opacity-50"
              >
                <Zap className="h-4 w-4" />
                <span>-2% 下压推进</span>
              </button>

              <button
                type="button"
                disabled={busyKey === 'nudge:SEAL_LIMIT_UP'}
                onClick={() =>
                  void onNudgePrice({ preset: 'SEAL_LIMIT_UP' }, '冲顶测试')
                }
                className="flex items-center justify-center gap-1.5 rounded-lg border border-[#FF3B4E]/70 bg-gradient-to-r from-[#FF3B4E]/30 to-[#F59E0B]/20 px-3 py-2.5 text-xs font-extrabold text-white shadow-sm shadow-[#FF3B4E]/20 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
              >
                <ArrowUpRight className="h-4 w-4 text-[#FFD166]" />
                <span>冲顶测试</span>
              </button>

              <button
                type="button"
                disabled={busyKey === 'nudge:SEAL_LIMIT_DOWN'}
                onClick={() =>
                  void onNudgePrice({ preset: 'SEAL_LIMIT_DOWN' }, '触底测试')
                }
                className="flex items-center justify-center gap-1.5 rounded-lg border border-[#00D084]/70 bg-gradient-to-r from-[#059669]/35 to-[#00D084]/22 px-3 py-2.5 text-xs font-extrabold text-white shadow-sm shadow-[#00D084]/20 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
              >
                <ArrowDownRight className="h-4 w-4 text-[#2EF0A5]" />
                <span>触底测试</span>
              </button>

              {(() => {
                const limitState = snapshot?.limitStatus.state ?? 'NORMAL';
                const sealStrength = Math.round(snapshot?.limitStatus.sealStrength ?? 0);
                const isLimitUp = limitState === 'LIMIT_UP';
                const isLimitDown = limitState === 'LIMIT_DOWN';
                const isSealed = isLimitUp || isLimitDown;
                const label = isLimitUp
                  ? `破盾反转 (${sealStrength}%)`
                  : isLimitDown
                    ? `破盾反转 (${sealStrength}%)`
                    : '破盾反转';
                const styleCls = isLimitUp
                  ? 'border-[#FF3B4E]/80 bg-gradient-to-r from-[#FF3B4E]/35 via-[#FFD166]/25 to-[#FF3B4E]/30 text-[#FFD166] shadow-md shadow-[#FF3B4E]/30 ring-1 ring-[#FFD166]/50 hover:brightness-110 animate-pulse'
                  : isLimitDown
                    ? 'border-[#00D084]/80 bg-gradient-to-r from-[#00D084]/35 via-[#FFD166]/25 to-[#059669]/30 text-[#FFD166] shadow-md shadow-[#00D084]/30 ring-1 ring-[#FFD166]/50 hover:brightness-110 animate-pulse'
                    : 'border-slate-800 bg-slate-900/70 text-slate-500 cursor-not-allowed';

                return (
                  <button
                    type="button"
                    disabled={!isSealed || busyKey === 'nudge:BREAK_BOARD'}
                    onClick={() =>
                      void onNudgePrice({ preset: 'BREAK_BOARD' }, '破盾反转')
                    }
                    title={
                      isSealed
                        ? '击穿当前冲顶/触底防线，制造剧烈反转名场面'
                        : '走势触及冲顶线或触底线后自动激活'
                    }
                    className={`col-span-2 flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2.5 text-xs font-extrabold transition active:scale-[0.98] disabled:opacity-60 sm:col-span-1 ${styleCls}`}
                  >
                    <Zap className="h-4 w-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })()}
            </div>

            {/* 1-Click Spectacle Test & Broadcast Cues (Pin-Bar Needle / Record Break) */}
            <div className="mt-3 border-t border-slate-800/80 pt-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                <span className="flex items-center gap-1.5 font-bold text-slate-200">
                  <Sparkles className="h-3.5 w-3.5 text-[#FFD166]" />
                  <span>名场面特效一键测试</span>
                </span>
                {spectacleStatus ? (
                  <span
                    className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold ${
                      spectacleStatus.ok
                        ? 'border-[#00D084]/45 bg-[#00D084]/15 text-[#6EE7B7]'
                        : 'border-[#FF3B4E]/45 bg-[#FF3B4E]/15 text-[#FF8A96]'
                    }`}
                  >
                    {spectacleStatus.ok
                      ? `✓ 已触发 ${spectacleStatus.label}`
                      : `✕ ${spectacleStatus.label} 触发失败`}
                  </span>
                ) : (
                  <span className="text-[10px] text-slate-500">
                    实时能量波物理驱动 · 自动联动舞台特效与音效
                  </span>
                )}
              </div>

              <div
                className={`grid gap-2 ${
                  compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'
                }`}
              >
                {SPECTACLE_BUTTONS.map((btn) => {
                  const isBusy = busyKey === `spectacle:${btn.action}`;
                  const spanCls =
                    btn.action === 'REPLAY_INTRO'
                      ? compact
                        ? 'col-span-2'
                        : 'col-span-2 sm:col-span-3 lg:col-span-2'
                      : '';
                  return (
                    <button
                      key={btn.action}
                      type="button"
                      disabled={isBusy}
                      title={btn.hint}
                      onClick={() => void handleTriggerSpectacle(btn.action, btn.label)}
                      className={`flex items-center justify-center gap-1 rounded-lg border px-2.5 py-2 text-xs font-extrabold transition active:scale-[0.98] disabled:opacity-50 ${spanCls} ${btn.className}`}
                    >
                      <span className="truncate">{btn.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="mt-3 rounded-lg border border-slate-800/80 bg-[#0B1020]/70 px-3 py-2 text-[11px] text-slate-400">
            提示：弹性阻尼防秒顶机制已开启，日常导播优先使用上方{' '}
            <strong className="text-[#FFD166]">12 种能量波趣味走势</strong> 或{' '}
            <strong className="text-slate-200">±2% 红绿轻推</strong>，走势更丝滑有悬念。
          </div>
        </section>
      </div>

      {/* 3.5. Auto Breakout BGM Rhythm Engine Strip */}
      <section className="rounded-xl border border-amber-400/30 bg-gradient-to-r from-[#11182E]/95 via-[#18142B]/95 to-[#10182B]/95 p-3.5 shadow-lg shadow-black/25">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Music className="h-4 w-4 text-[#FFD166]" />
            <h2 className="text-sm font-bold text-slate-100">
              🎵 上冲/下压高燃 BGM 律动引擎（bgm/ 目录）
            </h2>
            <span className="rounded-full border border-[#FFD166]/40 bg-[#FFD166]/12 px-2 py-0.5 font-mono text-[11px] font-bold text-[#FFD166] tabular-nums">
              当前曲库: {bgmCatalog?.tracks.length ?? 0} 首 · 拖入新 MP3 自动识别
            </span>
          </div>

          <button
            type="button"
            disabled={!onRefreshBgmCatalog || busyKey === 'bgm:refresh'}
            onClick={() => void onRefreshBgmCatalog?.()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700/90 bg-[#0B1020] px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition hover:border-[#38BDF8]/60 hover:text-white disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3 w-3 text-[#38BDF8] ${
                busyKey === 'bgm:refresh' ? 'animate-spin' : ''
              }`}
            />
            <span>刷新曲库</span>
          </button>
        </div>

        <div
          className={`mt-2.5 grid gap-2.5 ${
            compact ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'
          }`}
        >
          {/* Auto-Trigger Rules + Discovered Track Chips */}
          <div
            className={`space-y-2 rounded-lg border border-slate-800/90 bg-[#0B1020]/80 px-3 py-2 ${
              compact ? '' : 'lg:col-span-7'
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-300">
              <span className="font-mono text-[#FFD166]">
                高能场: 突破 ±8/14/20点 或 10秒急变≥5.5点 · 35秒冷却
              </span>
              <span className="text-slate-600">|</span>
              <span className="font-mono text-[#38BDF8]">
                标准场: 突破 ±4.5/7.5/10点 或 10秒急变≥3.2点 · 35秒冷却
              </span>
              <span className="rounded-full border border-[#00D084]/45 bg-[#00D084]/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#5EEAD4]">
                无人互动自动静默
              </span>
            </div>

            {bgmCatalog && bgmCatalog.tracks.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {bgmCatalog.tracks.slice(0, 12).map((track) => (
                  <button
                    key={track.id}
                    type="button"
                    disabled={!onControlBgm || busyKey?.startsWith('bgm:')}
                    onClick={() =>
                      void onControlBgm?.(
                        {
                          action: track.mood === 'BEAR' ? 'TRIGGER_DOWN' : 'TRIGGER_UP',
                          trackId: track.id,
                          reason: `试听 · ${track.name}`,
                        },
                        `已试听 BGM · ${track.name}`
                      )
                    }
                    title={`点击立即在舞台试听：${track.filename}`}
                    className={`inline-flex max-w-[190px] items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium transition hover:brightness-110 disabled:opacity-50 ${
                      track.mood === 'BULL'
                        ? 'border-[#FF3B4E]/45 bg-[#FF3B4E]/12 text-[#FF8A96]'
                        : track.mood === 'BEAR'
                          ? 'border-[#00D084]/45 bg-[#00D084]/12 text-[#2EF0A5]'
                          : 'border-slate-700/80 bg-slate-900/80 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <span className="truncate">{track.filename}</span>
                  </button>
                ))}
                {bgmCatalog.tracks.length > 12 && (
                  <span className="rounded-md bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                    +{bgmCatalog.tracks.length - 12} 首
                  </span>
                )}
              </div>
            ) : (
              <div className="text-[10px] text-slate-500">
                将 MP3 / WAV / OGG / M4A 放入项目根目录 <code className="font-mono text-slate-300">bgm/</code>，舞台每 30 秒自动热加载轮播
              </div>
            )}
          </div>

          {/* 3 Instant Test / Stop Buttons */}
          <div
            className={`grid grid-cols-3 gap-2 ${
              compact ? '' : 'lg:col-span-5'
            }`}
          >
            <button
              type="button"
              disabled={!onControlBgm || busyKey === 'bgm:TRIGGER_UP'}
              onClick={() =>
                void onControlBgm?.(
                  { action: 'TRIGGER_UP', reason: '🔥 上冲高燃测试' },
                  '已触发上冲高燃 BGM 测试'
                )
              }
              className="flex items-center justify-center gap-1.5 rounded-lg border border-[#FF3B4E]/60 bg-gradient-to-r from-[#FF3B4E]/28 to-[#F59E0B]/20 px-2.5 py-2 text-xs font-extrabold text-white transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
            >
              <span>🔥 测试上冲高燃 BGM</span>
            </button>

            <button
              type="button"
              disabled={!onControlBgm || busyKey === 'bgm:TRIGGER_DOWN'}
              onClick={() =>
                void onControlBgm?.(
                  { action: 'TRIGGER_DOWN', reason: '⚡ 下压高燃测试' },
                  '已触发下压高燃 BGM 测试'
                )
              }
              className="flex items-center justify-center gap-1.5 rounded-lg border border-[#00D084]/60 bg-gradient-to-r from-[#059669]/30 to-[#00D084]/20 px-2.5 py-2 text-xs font-extrabold text-white transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
            >
              <span>⚡ 测试下压高燃 BGM</span>
            </button>

            <button
              type="button"
              disabled={!onControlBgm || busyKey === 'bgm:STOP'}
              onClick={() =>
                void onControlBgm?.(
                  { action: 'STOP', reason: '导播手动停止' },
                  '已停止舞台 BGM'
                )
              }
              className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1020] px-2.5 py-2 text-xs font-bold text-slate-200 transition hover:border-slate-500 hover:text-white active:scale-[0.98] disabled:opacity-50"
            >
              <Square className="h-3.5 w-3.5 fill-current text-slate-400" />
              <span>⏹ 停止 BGM</span>
            </button>
          </div>
        </div>
      </section>

      {/* 4. 16 Pro-Macro & Meme Random Event Cards */}
      <section className="rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Flame className="h-4 w-4 text-[#FF3B4E]" />
            <h2 className="text-sm font-bold text-slate-100">
              趣味随机事件库
            </h2>
            <span className="rounded-full border border-[#FF3B4E]/35 bg-[#FF3B4E]/15 px-2 py-0.5 font-mono text-[11px] font-bold text-[#FF6B7B] tabular-nums">
              {eventTemplates.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['ALL', `全部 (${eventTemplates.length})`],
                ['BULL', `上冲加速 (${eventCategoryCounts.BULL})`],
                ['BEAR', `下压推进 (${eventCategoryCounts.BEAR})`],
                ['CHAOS', `风暴震荡 (${eventCategoryCounts.CHAOS})`],
                ['RESCUE', `全员回血 (${eventCategoryCounts.RESCUE})`],
                ['FREEZE', `冰封暂停 (${eventCategoryCounts.FREEZE})`],
              ] as const
            ).map(([cat, label]) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                  categoryFilter === cat
                    ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#38BDF8]'
                    : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Active Running Events Strip */}
        {snapshot && snapshot.activeEvents.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-[#FFD166]/30 bg-[#FFD166]/[0.06] px-2.5 py-2">
            <span className="text-[11px] font-bold text-[#FFD166]">进行中：</span>
            {snapshot.activeEvents.map((ev) => {
              const remain = Math.max(
                0,
                Math.ceil((ev.endsAt - snapshot.serverTime) / 1000)
              );
              return (
                <span
                  key={ev.id}
                  className="inline-flex items-center gap-1 rounded-md border border-[#FFD166]/35 bg-[#0B1020]/90 px-2 py-0.5 text-[11px] font-medium text-slate-100 tabular-nums"
                >
                  <Activity className="h-3 w-3 animate-pulse text-[#FFD166]" />
                  <span>{ev.title}</span>
                  <span className="font-mono text-[#38BDF8]">{remain}s</span>
                </span>
              );
            })}
          </div>
        )}

        <div
          className={`grid gap-2.5 ${
            compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4'
          }`}
        >
          {filteredTemplates.map((tpl) => {
            const cat = classifyEventCategory(tpl.kind);
            const style = CATEGORY_META[cat];
            const isActive = activeTemplateIds.has(tpl.id);
            const isBusy = busyKey === `event:${tpl.id}`;
            const driftLabel =
              tpl.driftPct === 0
                ? `振幅 ×${tpl.volatilityMult.toFixed(1)}`
                : formatSignedPct(tpl.driftPct, 1);

            return (
              <button
                key={tpl.id}
                type="button"
                disabled={isBusy}
                onClick={() => void onTriggerEvent({ templateId: tpl.id }, tpl.title)}
                className={`group relative flex flex-col justify-between rounded-xl border bg-[#0B1020]/85 p-3 text-left transition active:scale-[0.99] disabled:opacity-50 ${style.border} ${style.glow} ${
                  isActive ? 'ring-1 ring-[#FFD166]/70' : ''
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${style.badge}`}
                      >
                        {style.label}
                      </span>
                      {tpl.severity === 'EXTREME' && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-[#FFD166]">
                          高能
                        </span>
                      )}
                      {isActive && (
                        <span className="rounded bg-[#FFD166]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#FFD166]">
                          生效中
                        </span>
                      )}
                    </div>
                    <span
                      className={`font-mono text-xs font-extrabold tabular-nums ${style.accentText}`}
                    >
                      {driftLabel}
                    </span>
                  </div>

                  <div className="mt-2 text-sm font-bold text-slate-100 group-hover:text-white">
                    {tpl.title}
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                    {tpl.headline}
                  </p>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-800/80 pt-2 text-[10px] text-slate-400 tabular-nums">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3 text-slate-500" />
                      {tpl.durationSec}s
                    </span>
                    <span>波动 ×{tpl.volatilityMult.toFixed(2)}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    {tpl.reviveRooftop && (
                      <span className="rounded bg-[#FFD166]/15 px-1.5 py-0.5 font-semibold text-[#FFD166]">
                        🛵 全员脱袍返场
                      </span>
                    )}
                    {tpl.freezeMarketSec && (
                      <span className="rounded bg-[#38BDF8]/18 px-1.5 py-0.5 font-semibold text-[#38BDF8]">
                        ❄️ 冷静 {tpl.freezeMarketSec}s
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 5. Custom Breaking Meme News + Round & 12 #01~#12 Meme Track Switcher */}
      <div className={`grid gap-4 ${compact ? 'grid-cols-1' : 'grid-cols-1 xl:grid-cols-12'}`}>
        {/* Custom Event Composer */}
        <section
          className={`rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25 ${
            compact ? '' : 'xl:col-span-5'
          }`}
        >
          <div className="mb-3 flex items-center gap-2">
            <Megaphone className="h-4 w-4 text-[#38BDF8]" />
            <h2 className="text-sm font-bold text-slate-100">自定义突发播报</h2>
          </div>

          <form onSubmit={(e) => void handleSubmitCustomEvent(e)} className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                播报标题
              </label>
              <input
                type="text"
                maxLength={24}
                aria-invalid={customTitleForbidden}
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder="如：村长深夜派礼 / 神秘彩蛋降临"
                className={`w-full rounded-lg border bg-[#0B1020] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none transition ${
                  customTitleForbidden
                    ? 'border-[#FF3B4E] focus:border-[#FF3B4E]'
                    : 'border-slate-700/90 focus:border-[#38BDF8]'
                }`}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                舞台滚动横幅文案
              </label>
              <textarea
                rows={2}
                maxLength={90}
                aria-invalid={customHeadlineForbidden}
                value={customHeadline}
                onChange={(e) => setCustomHeadline(e.target.value)}
                placeholder="输入将展示在互动舞台上的热梗播报文案..."
                className={`w-full resize-none rounded-lg border bg-[#0B1020] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none transition ${
                  customHeadlineForbidden
                    ? 'border-[#FF3B4E] focus:border-[#FF3B4E]'
                    : 'border-slate-700/90 focus:border-[#38BDF8]'
                }`}
              />
            </div>

            {hasForbiddenCustomText && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-[#FF3B4E]/60 bg-[#FF3B4E]/15 px-3 py-2 text-[11px] text-[#FF8A96]"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#FF3B4E]" />
                <div className="space-y-0.5">
                  <div className="font-bold text-[#FF5C6C]">
                    合规拦截：检测到舞台敏感词，已禁止推送上屏
                  </div>
                  <div className="text-[10px] leading-relaxed text-[#FF9EA8]">
                    {customTitleForbidden && customHeadlineForbidden
                      ? '「播报标题」与「舞台滚动横幅文案」'
                      : customTitleForbidden
                        ? '「播报标题」'
                        : '「舞台滚动横幅文案」'}
                    触发合规风控拦截（含谐音/拆分/繁体变体），请修改为纯娱乐热梗表达后再播报。
                  </div>
                </div>
              </div>
            )}

            {/* Direction selector */}
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                赛场方向影响
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ['BULL', '上冲加速 (+)', 'border-[#FF3B4E]/60 bg-[#FF3B4E]/20 text-[#FF3B4E]'],
                    ['NEUTRAL', '风暴震荡 (0)', 'border-purple-400/60 bg-purple-500/20 text-purple-200'],
                    ['BEAR', '下压推进 (-)', 'border-[#00D084]/60 bg-[#00D084]/20 text-[#00D084]'],
                  ] as const
                ).map(([dir, label, activeCls]) => (
                  <button
                    key={dir}
                    type="button"
                    onClick={() => setCustomDirection(dir)}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] font-bold transition ${
                      customDirection === dir
                        ? activeCls
                        : 'border-slate-800 bg-[#0B1020] text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Sliders */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">平滑推力幅度</span>
                  <span className="font-mono font-bold text-slate-200 tabular-nums">
                    {customDirection === 'NEUTRAL'
                      ? '0%'
                      : `${customDirection === 'BULL' ? '+' : '-'}${customIntensityPct.toFixed(1)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={CUSTOM_EVENT_DRIFT_MIN_PCT}
                  max={CUSTOM_EVENT_DRIFT_MAX_PCT}
                  step={0.5}
                  disabled={customDirection === 'NEUTRAL'}
                  value={customIntensityPct}
                  onChange={(e) => setCustomIntensityPct(Number(e.target.value))}
                  className="h-1.5 w-full cursor-pointer accent-[#38BDF8] disabled:opacity-40"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">持续时长</span>
                  <span className="font-mono font-bold text-slate-200 tabular-nums">
                    {customDurationSec}s
                  </span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={30}
                  step={1}
                  value={customDurationSec}
                  onChange={(e) => setCustomDurationSec(Number(e.target.value))}
                  className="h-1.5 w-full cursor-pointer accent-[#38BDF8]"
                />
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]">
                <span className="text-slate-400">波动倍率</span>
                <span className="font-mono font-bold text-[#FFD166] tabular-nums">
                  ×{customVolatility.toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min={CUSTOM_EVENT_VOLATILITY_MIN}
                max={CUSTOM_EVENT_VOLATILITY_MAX}
                step={0.1}
                value={customVolatility}
                onChange={(e) => setCustomVolatility(Number(e.target.value))}
                className="h-1.5 w-full cursor-pointer accent-[#FFD166]"
              />
            </div>

            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-800 bg-[#0B1020]/70 px-3 py-2 text-xs text-slate-300">
              <span className="flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-[#FFD166]" />
                <span>同步清零外卖冷却 (全员脱袍满血返场)</span>
              </span>
              <input
                type="checkbox"
                checked={customReviveRooftop}
                onChange={(e) => setCustomReviveRooftop(e.target.checked)}
                className="h-4 w-4 accent-[#FFD166]"
              />
            </label>

            <button
              type="submit"
              disabled={
                busyKey === 'event:custom' ||
                !customTitle.trim() ||
                !customHeadline.trim() ||
                hasForbiddenCustomText
              }
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#38BDF8] to-blue-500 px-4 py-2.5 text-xs font-extrabold text-[#081020] shadow-md shadow-[#38BDF8]/20 transition hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>
                {hasForbiddenCustomText ? '包含敏感词 · 已禁用播报' : '立即播报自定义热讯'}
              </span>
            </button>
          </form>
        </section>

        {/* Round & 12 #01~#12 Meme Track Switcher */}
        <section
          className={`rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25 ${
            compact ? '' : 'xl:col-span-7'
          }`}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-[#FFD166]" />
              <h2 className="text-sm font-bold text-slate-100">回合阶段与主题赛道切换</h2>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!snapshot}
                onClick={() =>
                  void onControlRound(
                    { action: snapshot?.paused ? 'RESUME' : 'PAUSE' },
                    snapshot?.paused ? '赛场已恢复运行' : '赛场已暂停'
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0B1020] px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition hover:border-slate-600"
              >
                {snapshot?.paused ? (
                  <Play className="h-3 w-3 text-[#00D084]" />
                ) : (
                  <Pause className="h-3 w-3 text-[#FFD166]" />
                )}
                <span>{snapshot?.paused ? '恢复' : '暂停'}</span>
              </button>

              <button
                type="button"
                disabled={!snapshot || busyKey === 'round:NEXT_ROUND:'}
                onClick={() =>
                  void onControlRound({ action: 'NEXT_ROUND' }, '已立即开启下一局')
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[#38BDF8]/45 bg-[#38BDF8]/15 px-2.5 py-1 text-[11px] font-bold text-[#38BDF8] transition hover:bg-[#38BDF8]/25 disabled:opacity-50"
              >
                <SkipForward className="h-3 w-3" />
                <span>立刻开新局</span>
              </button>
            </div>
          </div>

          {/* 5 Round Phases Jump Strip */}
          <div className="mb-3.5">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px] font-medium text-slate-400">
              <span>一键跳转回合阶段</span>
              <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                对战总时长 {formatCountdown(activeBattleDurationSec)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
              {ROUND_PHASES.map((phase, idx) => {
                const isCurrent = snapshot?.phase === phase;
                const phaseDurSec = TIMING.PHASE_DURATIONS_SEC[phase] ?? 0;
                return (
                  <button
                    key={phase}
                    type="button"
                    disabled={busyKey === `round:SKIP_TO_PHASE:${phase}`}
                    onClick={() =>
                      void onControlRound(
                        { action: 'SKIP_TO_PHASE', phase },
                        `已切换至阶段 · ${PHASE_LABELS[phase]}`
                      )
                    }
                    className={`rounded-lg border px-2 py-2 text-center transition ${
                      isCurrent
                        ? 'border-[#FFD166]/70 bg-[#FFD166]/15 text-[#FFD166] shadow-sm shadow-[#FFD166]/15'
                        : 'border-slate-800 bg-[#0B1020]/80 text-slate-300 hover:border-[#38BDF8]/50 hover:text-white'
                    }`}
                  >
                    <div className="flex items-center justify-between font-mono text-[10px] opacity-70 tabular-nums">
                      <span>0{idx + 1}</span>
                      <span>{formatCountdown(phaseDurSec)}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] font-bold">
                      {PHASE_LABELS[phase]}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 12 #01~#12 Meme Tracks Grid */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-400">
              <span>切换热梗赛道 (#01~#12 · {stocks.length} 款)</span>
              <span className="text-[10px] text-slate-500">点击即刻切换赛道重开新局</span>
            </div>
            <div
              className={`grid gap-2 ${
                compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'
              }`}
            >
              {stocks.map((stock) => {
                const isCurrent = snapshot?.stock.code === stock.code;
                const isWildBand = stock.board === 'CHINEXT';
                return (
                  <button
                    key={stock.code}
                    type="button"
                    disabled={busyKey === `round:SWITCH_STOCK:${stock.code}`}
                    onClick={() =>
                      void onControlRound(
                        { action: 'SWITCH_STOCK', stockCode: stock.code },
                        `已切换赛道 · ${stock.code} ${stock.name}`
                      )
                    }
                    className={`relative rounded-xl border p-2.5 text-left transition ${
                      isCurrent
                        ? 'border-[#38BDF8]/80 bg-[#38BDF8]/12 ring-1 ring-[#38BDF8]/40'
                        : 'border-slate-800/90 bg-[#0B1020]/85 hover:border-slate-600 hover:bg-slate-900/90'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-[11px] font-bold text-[#38BDF8] tabular-nums">
                        {stock.code}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                          isWildBand
                            ? 'bg-purple-500/20 text-purple-300'
                            : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {isWildBand ? '⚡ 高能场' : '🎮 标准场'}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-1">
                      <span className="truncate text-xs font-bold text-slate-100">
                        {stock.name}
                      </span>
                      {isCurrent && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                      )}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500 tabular-nums">
                      <span className="truncate">{stock.sector}</span>
                      <span>基准 {formatPrice(stock.openPrice)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

export const MarketDirectorTab = memo(MarketDirectorTabImpl);
MarketDirectorTab.displayName = 'MarketDirectorTab';
