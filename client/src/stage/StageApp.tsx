import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { WifiOff } from 'lucide-react';
import {
  APP_NAME_EN,
  APP_NAME_ZH,
  COMPLIANCE_DISCLAIMER,
  containsForbiddenStageText,
  sanitizeChatText,
  type BgmTriggerDirection,
  type RoundPhase,
  type RoundSettlementSummary,
  type StageBgMode,
  type StageEffectEvent,
  type StageUrlOptions,
} from '@livestock/shared';
import type { AppRouteMode } from '../App';
import { useStageSocket } from '../net/useStageSocket';
import { IDLE_FEVER_PULSE, StageAudioEngine } from './audioEngine';
import { BgmBreakoutDetector, IDLE_BGM_RHYTHM } from './bgmRhythmEngine';
import { isDocumentHidden } from './canvasPerfKit';
import { KLineCanvas, type KLineVfxAudioEvent } from './KLineCanvas';
import {
  IDLE_SURGE_ZOOM_RENDER,
  SURGE_ZOOM_BADGE_UP,
  createSurgeZoomController,
  ingestSurgeZoomEffect,
  ingestSurgeZoomRecordBreak,
  ingestSurgeZoomSnapshot,
  setSurgeZoomIntroActive,
  stepSurgeZoom,
  type SurgeZoomControllerState,
  type SurgeZoomDirection,
  type SurgeZoomPhase,
  type SurgeZoomRenderState,
} from './klineSurgeZoom';
import {
  OffscreenAmbientLayer,
  type OffscreenAmbientLayerHandle,
} from './OffscreenAmbientLayer';
import { TradingFloorCanvas } from './TradingFloorCanvas';
import { StockHeader } from './components/StockHeader';
import { PowerAndHypeBar } from './components/PowerAndHypeBar';
import {
  CommentatorNewsDock,
  GiftAndSplashOverlay,
} from './components/EventAndGiftBanners';
import { FullScreenChuuniOverlay } from './components/FullScreenChuuniOverlay';
import { KLineGiftLikeGuideHud, KLineTopLeftHud } from './components/KLineTopLeftHud';
import { VerticalTop5Ribbon } from './components/LeaderboardPanel';
import {
  IDLE_ROUND_INTRO_VISIBILITY,
  RoundIntroSequence,
  getModuleRevealStyle,
  type RoundIntroAudioCue,
  type RoundIntroVisibilityState,
} from './components/RoundIntroSequence';
import {
  SettlementOverlay,
  type SettlementCinemaCue,
} from './components/SettlementOverlay';
import { SafeZoneOverlay } from './components/SafeZoneOverlay';
import { StageToolbar } from './components/StageToolbar';

export const STAGE_TOP_GAME_TAG = '🎮 娱乐小游戏';
export const STAGE_TOP_GAME_RULES =
  '直接发弹幕玩！扣 1/11 买涨 · 2/22 买跌 · 3/33 落袋 · 扣 积分 查分';
export const STAGE_TOP_GAME_RULES_DETAIL =
  '单字投500分 · 双字投1000分 · 扣反方向换边 · 走反5点进外卖30秒(点10赞复活)';
export const STAGE_BGM_PILL_UP_PREFIX = '🎵 上冲狂飙燃曲中';
export const STAGE_BGM_PILL_DOWN_PREFIX = '🎵 下压突袭燃曲中';

export const STAGE_BOTTOM_CMD_LONG = '1/11 买涨';
export const STAGE_BOTTOM_CMD_SHORT = '2/22 买跌';
export const STAGE_BOTTOM_CMD_CLOSE = '3/33 落袋收分';
export const STAGE_BOTTOM_CMD_QUERY = '查/积分 查分';
export const STAGE_BOTTOM_LIKE_CTA = '点赞 充能赞炮';
export const STAGE_BOTTOM_RULES_ROW2 =
  '【怎么玩】首发送1000分→扣1/11买涨(500/1000)·2/22买跌·3/33落袋保分';
export const STAGE_BOTTOM_RULES_ROW3 =
  '扣反方向直接换边 · 走反5点进外卖冷却30秒（狂点10赞立刻复活领500分）';
export const STAGE_BOTTOM_RULES_NOTE = `${STAGE_BOTTOM_RULES_ROW2}\n${STAGE_BOTTOM_RULES_ROW3}`;

export type StageOnboardingStepTone = 'gold' | 'bull' | 'bear' | 'sky' | 'purple';

export interface StageOnboardingStep {
  readonly step: number;
  readonly tone: StageOnboardingStepTone;
  readonly badge: string;
  readonly text: string;
}

export const STAGE_STEP_ROTATE_MS = 4_000;

export const STAGE_ONBOARDING_STEPS: readonly StageOnboardingStep[] = [
  {
    step: 1,
    tone: 'gold',
    badge: '第 1 步',
    text: '免关注直接玩！首次发弹幕自动送 1,000 虚拟积分上场！',
  },
  {
    step: 2,
    tone: 'bull',
    badge: '第 2 步',
    text: '公屏扣 1 买涨(投500分) · 扣 11 全买涨(投1000分)！',
  },
  {
    step: 3,
    tone: 'bear',
    badge: '第 3 步',
    text: '公屏扣 2 买跌(投500分) · 扣 22 全买跌(投1000分)！',
  },
  {
    step: 4,
    tone: 'sky',
    badge: '第 4 步',
    text: '扣 3/33 落袋保分 · 扣反方向换边 · 扣 积分 查战绩！',
  },
  {
    step: 5,
    tone: 'purple',
    badge: '第 5 步',
    text: '走反 5 点进外卖30秒，狂点 10 赞秒复活！点赞还能充赞炮！',
  },
] as const;

/**
 * Formats the live BGM FFT pill label with strict green-label compliance.
 * Produces e.g. `🎵 上冲狂飙燃曲中 · +4.0点` or `🎵 下压突袭燃曲中 · -4.0点`.
 */
export function formatStageBgmPillLabel(
  direction: BgmTriggerDirection,
  reasonLabel?: string
): string {
  const prefix =
    direction === 'UP' ? STAGE_BGM_PILL_UP_PREFIX : STAGE_BGM_PILL_DOWN_PREFIX;
  const raw = (reasonLabel ?? '').trim();
  if (!raw || containsForbiddenStageText(raw)) return prefix;

  const deltaMatch = raw.match(/([+-]\d+(?:\.\d+)?点)/);
  if (deltaMatch) {
    const candidate = `${prefix} · ${deltaMatch[1]}`;
    return containsForbiddenStageText(candidate) ? prefix : candidate;
  }

  const cleaned = sanitizeChatText(raw, 12).replace(/^[🔥⚡🚀🎵🔇\s]+/u, '').trim();
  if (!cleaned || cleaned.includes('[已过滤]') || containsForbiddenStageText(cleaned)) {
    return prefix;
  }
  const candidate = `${prefix} · ${cleaned}`;
  return containsForbiddenStageText(candidate) ? prefix : candidate;
}

export interface StageTopGameRulesBarProps {
  bg: StageBgMode;
  connectionState: 'connecting' | 'connected' | 'reconnecting';
}

function StageTopGameRulesBarImpl({ bg, connectionState }: StageTopGameRulesBarProps) {
  const isChroma = bg === 'chroma';
  const barSurfaceCls =
    bg === 'transparent'
      ? 'border border-amber-400/45 bg-[#080c18]/88 shadow-[0_8px_24px_rgba(0,0,0,0.5)]'
      : isChroma
        ? 'border-[1.5px] border-[#f59e0b] bg-[#0d1426]'
        : 'border border-amber-400/45 bg-gradient-to-r from-[#141c33]/92 via-[#1f162e]/92 to-[#141c33]/92 shadow-[0_6px_22px_rgba(0,0,0,0.45),0_0_18px_rgba(245,158,11,0.18)]';

  const gameTagCls = isChroma
    ? 'border border-[#ffd166] bg-[#7c2d12] text-[#fef08a]'
    : 'border border-amber-400/75 bg-gradient-to-r from-[#ff3b4e]/35 via-[#f59e0b]/35 to-[#ffd166]/30 text-[#fef08a] shadow-[0_0_12px_rgba(255,209,102,0.28)]';

  return (
    <div className="relative flex h-[160px] shrink-0 items-end justify-center px-[52px] pb-1">
      <div
        className={`inline-flex max-w-full flex-col items-center justify-center gap-[3px] rounded-2xl px-3.5 py-1 ${barSurfaceCls}`}
      >
        <div className="flex items-center justify-center gap-2">
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[21px] leading-none font-black tracking-normal whitespace-nowrap ${gameTagCls}`}
          >
            {STAGE_TOP_GAME_TAG}
          </span>
          <span className="text-[22px] leading-none font-black tracking-normal whitespace-nowrap text-slate-100">
            {STAGE_TOP_GAME_RULES}
          </span>
        </div>
        <div
          className={`w-full border-t pt-1 text-center text-[19.5px] leading-[1.15] font-bold tracking-normal whitespace-nowrap text-[#FDE68A] ${
            isChroma ? 'border-amber-400/35' : 'border-white/10'
          }`}
        >
          {STAGE_TOP_GAME_RULES_DETAIL}
        </div>
      </div>
      {connectionState !== 'connected' && (
        <span
          className={`absolute right-[52px] bottom-2.5 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[14px] font-bold ${
            isChroma
              ? 'border-[#f59e0b] bg-[#451a03] text-[#fde68a]'
              : 'border-amber-400/50 bg-amber-500/20 text-amber-200'
          }`}
        >
          <WifiOff className="h-3.5 w-3.5" />
          正在重连互动舞台…
        </span>
      )}
    </div>
  );
}

export const StageTopGameRulesBar = memo(StageTopGameRulesBarImpl);

export interface StageBottomCommandCardProps {
  bg: StageBgMode;
}

function StageBottomCommandCardImpl({ bg }: StageBottomCommandCardProps) {
  const isChroma = bg === 'chroma';
  const cardSurfaceCls =
    bg === 'transparent'
      ? 'stage-glass-transparent'
      : isChroma
        ? 'stage-glass-chroma'
        : 'border border-amber-400/45 bg-gradient-to-r from-[#171f36]/95 via-[#1c1528]/95 to-[#171f36]/95';

  const longPillCls = isChroma
    ? 'border border-[#ff3b4e] bg-[#4c101b] text-[#ffd4d9]'
    : 'border border-[#ff3b4e]/80 bg-[#ff3b4e]/25 text-[#ff9aa4]';

  const shortPillCls = isChroma
    ? 'border border-[#06b6d4] bg-[#0b2a3e] text-[#67e8f9]'
    : 'border border-[#00d084]/80 bg-[#00d084]/22 text-[#34f5ae]';

  const closePillCls = isChroma
    ? 'border border-[#f59e0b] bg-[#452408] text-[#fde68a]'
    : 'border border-amber-400/80 bg-amber-400/22 text-[#ffe08a]';

  const queryPillCls = isChroma
    ? 'border border-[#38bdf8] bg-[#0b2536] text-[#bae6fd]'
    : 'border border-sky-400/80 bg-sky-500/22 text-sky-200';

  return (
    <div className="flex shrink-0 flex-col">
      <div className={`flex flex-col overflow-hidden rounded-xl px-2.5 py-1.5 ${cardSurfaceCls}`}>
        {/* Row 1: 5 edge-to-edge full-width bold plain-text command buttons (27px font-black) */}
        <div className="flex w-full items-stretch gap-1.5 text-[27px] leading-none font-black tracking-tight">
          <span
            className={`inline-flex flex-auto items-center justify-center rounded-xl px-2 py-2 whitespace-nowrap ${longPillCls}`}
          >
            {STAGE_BOTTOM_CMD_LONG}
          </span>
          <span
            className={`inline-flex flex-auto items-center justify-center rounded-xl px-2 py-2 whitespace-nowrap ${shortPillCls}`}
          >
            {STAGE_BOTTOM_CMD_SHORT}
          </span>
          <span
            className={`inline-flex flex-auto items-center justify-center rounded-xl px-2 py-2 whitespace-nowrap ${closePillCls}`}
          >
            {STAGE_BOTTOM_CMD_CLOSE}
          </span>
          <span
            className={`inline-flex flex-auto items-center justify-center rounded-xl px-2 py-2 whitespace-nowrap ${queryPillCls}`}
          >
            {STAGE_BOTTOM_CMD_QUERY}
          </span>
          <span
            className={`relative inline-flex flex-auto items-center justify-center overflow-hidden rounded-xl border border-transparent bg-gradient-to-r from-[#ff3b4e] to-[#f59e0b] px-2 py-2 text-[27px] leading-none font-black tracking-tight whitespace-nowrap text-white ${
              isChroma ? '' : 'shadow-[0_0_18px_rgba(255,59,78,0.65)]'
            }`}
          >
            {!isChroma && (
              <span className="anim-shimmer-fast pointer-events-none absolute inset-y-0 w-10 bg-gradient-to-r from-transparent via-white/40 to-transparent" />
            )}
            <span className="anim-cta-pulse relative inline-block">{STAGE_BOTTOM_LIKE_CTA}</span>
          </span>
        </div>

        {/* Row 2: Full-width bold plain-Chinese how-to-play line (26px font-black amber-100, zero clip across CJK fonts) */}
        <div
          className={`mt-1 w-full border-t pt-1 text-center text-[26px] leading-[1.18] font-black tracking-[-0.02em] whitespace-nowrap text-amber-100 ${
            isChroma ? 'border-slate-600/60' : 'border-white/10'
          }`}
        >
          {STAGE_BOTTOM_RULES_ROW2}
        </div>

        {/* Row 3: Full-width camp switch & delivery revival line (27px font-black slate-100) */}
        <div className="mt-0.5 w-full text-center text-[27px] leading-[1.18] font-black tracking-[-0.015em] whitespace-nowrap text-slate-100">
          {STAGE_BOTTOM_RULES_ROW3}
        </div>
      </div>
    </div>
  );
}

export const StageBottomCommandCard = memo(StageBottomCommandCardImpl);

export interface StageBottomStepGuideProps {
  bg: StageBgMode;
  stepIndex?: number;
}

function getStepGuideTheme(
  tone: StageOnboardingStepTone,
  bg: StageBgMode
): {
  cardCls: string;
  badgeCls: string;
  dotActiveCls: string;
  progressBarCls: string;
} {
  const isChroma = bg === 'chroma';
  const isTransparent = bg === 'transparent';

  if (tone === 'bull') {
    return {
      cardCls: isChroma
        ? 'border-2 border-[#ff3b4e] bg-[#0b1222]'
        : isTransparent
          ? 'border-[1.5px] border-[#ff3b4e]/70 bg-[#080c18]/90 shadow-[0_8px_24px_rgba(0,0,0,0.55)]'
          : 'border-[1.5px] border-[#ff3b4e]/60 bg-gradient-to-r from-[#1a1020]/95 via-[#13192f]/95 to-[#1a1020]/95 shadow-[0_8px_24px_rgba(0,0,0,0.5),0_0_20px_rgba(255,59,78,0.2)]',
      badgeCls: isChroma
        ? 'border-[1.5px] border-[#ff3b4e] bg-[#4c101b] text-[#ffd4d9]'
        : 'border border-[#ff3b4e]/85 bg-[#ff3b4e]/25 text-[#ffd4d9] shadow-[0_0_12px_rgba(255,59,78,0.34)]',
      dotActiveCls: isChroma
        ? 'bg-[#ff3b4e]'
        : 'bg-[#ff3b4e] shadow-[0_0_10px_rgba(255,59,78,0.85)]',
      progressBarCls: isChroma
        ? 'bg-[#ff3b4e]'
        : 'bg-gradient-to-r from-[#ff3b4e] to-[#ff6272]',
    };
  }

  if (tone === 'bear') {
    return {
      cardCls: isChroma
        ? 'border-2 border-[#06b6d4] bg-[#0b1222]'
        : isTransparent
          ? 'border-[1.5px] border-[#00d084]/70 bg-[#080c18]/90 shadow-[0_8px_24px_rgba(0,0,0,0.55)]'
          : 'border-[1.5px] border-[#00d084]/60 bg-gradient-to-r from-[#0d1f26]/95 via-[#101c2d]/95 to-[#0d1f26]/95 shadow-[0_8px_24px_rgba(0,0,0,0.5),0_0_20px_rgba(0,208,132,0.2)]',
      badgeCls: isChroma
        ? 'border-[1.5px] border-[#22d3ee] bg-[#0b2a3e] text-[#67e8f9]'
        : 'border border-[#00d084]/85 bg-[#00d084]/22 text-[#34f5ae] shadow-[0_0_12px_rgba(0,208,132,0.34)]',
      dotActiveCls: isChroma
        ? 'bg-[#22d3ee]'
        : 'bg-[#00d084] shadow-[0_0_10px_rgba(0,208,132,0.85)]',
      progressBarCls: isChroma
        ? 'bg-[#06b6d4]'
        : 'bg-gradient-to-r from-[#00d084] to-[#2ef0a5]',
    };
  }

  if (tone === 'sky') {
    return {
      cardCls: isChroma
        ? 'border-2 border-[#38bdf8] bg-[#0b1222]'
        : isTransparent
          ? 'border-[1.5px] border-sky-400/70 bg-[#080c18]/90 shadow-[0_8px_24px_rgba(0,0,0,0.55)]'
          : 'border-[1.5px] border-sky-400/60 bg-gradient-to-r from-[#0d1b32]/95 via-[#121a30]/95 to-[#0d1b32]/95 shadow-[0_8px_24px_rgba(0,0,0,0.5),0_0_20px_rgba(56,189,248,0.2)]',
      badgeCls: isChroma
        ? 'border-[1.5px] border-[#38bdf8] bg-[#0b2536] text-[#bae6fd]'
        : 'border border-sky-400/85 bg-sky-500/24 text-sky-100 shadow-[0_0_12px_rgba(56,189,248,0.34)]',
      dotActiveCls: isChroma
        ? 'bg-[#38bdf8]'
        : 'bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.85)]',
      progressBarCls: isChroma
        ? 'bg-[#38bdf8]'
        : 'bg-gradient-to-r from-sky-400 to-cyan-300',
    };
  }

  if (tone === 'purple') {
    return {
      cardCls: isChroma
        ? 'border-2 border-[#a855f7] bg-[#0b1222]'
        : isTransparent
          ? 'border-[1.5px] border-purple-400/70 bg-[#080c18]/90 shadow-[0_8px_24px_rgba(0,0,0,0.55)]'
          : 'border-[1.5px] border-purple-400/60 bg-gradient-to-r from-[#1a1230]/95 via-[#151830]/95 to-[#1a1230]/95 shadow-[0_8px_24px_rgba(0,0,0,0.5),0_0_20px_rgba(168,85,247,0.22)]',
      badgeCls: isChroma
        ? 'border-[1.5px] border-[#a855f7] bg-[#2e1065] text-[#e9d5ff]'
        : 'border border-purple-400/85 bg-purple-500/26 text-purple-100 shadow-[0_0_12px_rgba(168,85,247,0.36)]',
      dotActiveCls: isChroma
        ? 'bg-[#a855f7]'
        : 'bg-purple-400 shadow-[0_0_10px_rgba(168,85,247,0.85)]',
      progressBarCls: isChroma
        ? 'bg-[#a855f7]'
        : 'bg-gradient-to-r from-purple-400 to-fuchsia-400',
    };
  }

  return {
    cardCls: isChroma
      ? 'border-2 border-[#f59e0b] bg-[#0b1222]'
      : isTransparent
        ? 'border-[1.5px] border-amber-400/70 bg-[#080c18]/90 shadow-[0_8px_24px_rgba(0,0,0,0.55)]'
        : 'border-[1.5px] border-amber-400/60 bg-gradient-to-r from-[#1c1720]/95 via-[#161a30]/95 to-[#1c1720]/95 shadow-[0_8px_24px_rgba(0,0,0,0.5),0_0_20px_rgba(245,158,11,0.22)]',
    badgeCls: isChroma
      ? 'border-[1.5px] border-[#ffd166] bg-[#5c2b06] text-[#fef08a]'
      : 'border border-amber-300/85 bg-gradient-to-r from-[#f59e0b]/35 to-[#ffd166]/30 text-[#fef08a] shadow-[0_0_12px_rgba(255,209,102,0.34)]',
    dotActiveCls: isChroma
      ? 'bg-[#ffd166]'
      : 'bg-[#ffd166] shadow-[0_0_10px_rgba(255,209,102,0.85)]',
    progressBarCls: isChroma
      ? 'bg-[#f59e0b]'
      : 'bg-gradient-to-r from-[#f59e0b] to-[#ffd166]',
  };
}

function StageBottomStepGuideImpl({ bg, stepIndex }: StageBottomStepGuideProps) {
  const [autoIndex, setAutoIndex] = useState<number>(0);

  useEffect(() => {
    if (typeof stepIndex === 'number') return;
    const timer = window.setInterval(() => {
      setAutoIndex((prev) => (prev + 1) % STAGE_ONBOARDING_STEPS.length);
    }, STAGE_STEP_ROTATE_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [stepIndex]);

  const count = STAGE_ONBOARDING_STEPS.length;
  const activeIndex =
    typeof stepIndex === 'number'
      ? ((Math.trunc(stepIndex) % count) + count) % count
      : autoIndex;
  const activeStep = STAGE_ONBOARDING_STEPS[activeIndex] ?? STAGE_ONBOARDING_STEPS[0];
  const isChroma = bg === 'chroma';
  const theme = getStepGuideTheme(activeStep.tone, bg);

  return (
    <div
      data-testid="stage-bottom-step-guide"
      data-step={activeStep.step}
      data-tone={activeStep.tone}
      data-bg-mode={bg}
      className={`relative flex h-[74px] w-full items-center justify-between gap-3.5 overflow-hidden rounded-2xl px-4 ${
        isChroma ? '' : 'transition-colors duration-300'
      } ${theme.cardCls}`}
    >
      <div
        key={activeStep.step}
        className="anim-step-ticker-in flex min-w-0 flex-1 items-center gap-3.5"
      >
        <span
          data-testid="stage-bottom-step-badge"
          className={`inline-flex shrink-0 items-center justify-center rounded-xl px-3.5 py-1.5 text-[19px] leading-none font-black tracking-wide whitespace-nowrap ${theme.badgeCls}`}
        >
          {activeStep.badge}
        </span>
        <span
          data-testid="stage-bottom-step-text"
          className={`text-[23px] leading-none font-black tracking-wide whitespace-nowrap text-white ${
            isChroma ? '' : 'dock-headline-shadow'
          }`}
        >
          {activeStep.text}
        </span>
      </div>

      <div
        data-testid="stage-bottom-step-dots"
        className="flex shrink-0 items-center gap-1.5"
        aria-label={`第 ${activeStep.step} 步，共 ${count} 步`}
      >
        {STAGE_ONBOARDING_STEPS.map((step, idx) => {
          const isActive = idx === activeIndex;
          return (
            <span
              key={step.step}
              data-step-dot={step.step}
              data-active={isActive ? 'true' : 'false'}
              className={
                isActive
                  ? `h-2.5 w-7 rounded-full transition-all duration-300 ${theme.dotActiveCls}`
                  : `h-2.5 w-2.5 rounded-full transition-all duration-300 ${
                      isChroma ? 'bg-[#334155]' : 'bg-slate-500/55'
                    }`
              }
            />
          );
        })}
      </div>

      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-[3px] ${
          isChroma ? 'bg-[#1e293b]' : 'bg-white/10'
        }`}
      >
        <div
          key={`progress-${activeStep.step}`}
          className={`anim-step-ticker-progress h-full w-full ${theme.progressBarCls}`}
          style={{ animationDuration: `${STAGE_STEP_ROTATE_MS}ms` }}
        />
      </div>
    </div>
  );
}

export const StageBottomStepGuide = memo(StageBottomStepGuideImpl);

export interface StageAppProps {
  options: StageUrlOptions;
  studioPreview?: boolean;
  onChangeOptions?: (patch: Partial<StageUrlOptions>) => void;
  onNavigate?: (mode: AppRouteMode, opts?: StageUrlOptions) => void;
}

const VERTICAL_W = 1080;
const VERTICAL_H = 1920;

/**
 * Delay before starting the camp victory outro music after entering SETTLEMENT,
 * giving SettlementOverlay's choreographed 0..1.48s fanfare, podium, MVP crown burst,
 * and winners-wall shimmer cues clean sonic headroom with zero clash.
 */
export const SETTLEMENT_MUSIC_DELAY_MS = 1500;

export function isReplayIntroEffect(effect: StageEffectEvent): boolean {
  return effect.type === 'ROUND_BELL' && effect.meta?.replayIntro === true;
}

export function resolveSettlementFeverTheme(
  winningCamp: 'BULL' | 'BEAR' | 'DRAW' = 'BULL',
  specialAchievement?: RoundSettlementSummary['specialAchievement']
): 'BEAR_ALARM' | 'JACKPOT_GOLD' {
  const isEpicBull =
    specialAchievement === 'FLOOR_TO_CEILING' || specialAchievement === 'LIMIT_UP_CLOSE';
  const isBearSettlement =
    !isEpicBull &&
    (winningCamp === 'BEAR' ||
      specialAchievement === 'LIMIT_DOWN_CLOSE' ||
      specialAchievement === 'CEILING_TO_FLOOR');
  return isBearSettlement ? 'BEAR_ALARM' : 'JACKPOT_GOLD';
}

/**
 * Prevents live KLineCanvas from visually double-rendering underneath RoundIntroSequence's
 * blackout curtain or zoomed 1.16x K-line loader (especially critical in chroma/transparent modes),
 * then hands off cleanly as the zoomed K-line docks back onto y=304..940 during MODULES_REVEAL.
 * Emits `{}` when idle so K-line typography & borders remain 100% vector-sharp at rest.
 */
export function getKLineIntroContainerStyle(
  visibility: RoundIntroVisibilityState,
  bg: StageBgMode
): CSSProperties {
  if (!visibility.active) {
    return {};
  }
  if (visibility.phase === 'BLACKOUT' || visibility.phase === 'KLINE_ZOOM_LOAD') {
    return {
      opacity: 0,
      pointerEvents: 'none',
    };
  }
  if (bg === 'chroma') {
    return {
      opacity: 1,
      transition: 'opacity 60ms linear 160ms',
    };
  }
  return {
    opacity: 1,
    transition: 'opacity 260ms cubic-bezier(0.16, 1, 0.3, 1) 110ms',
  };
}

export function StageApp({
  options,
  studioPreview = false,
  onChangeOptions,
  onNavigate,
}: StageAppProps) {
  const { snapshot, connectionState, subscribeEffects } = useStageSocket();

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState<number>(0.5);

  const audioRef = useRef<StageAudioEngine | null>(null);
  const bgmDetectorRef = useRef<BgmBreakoutDetector>(new BgmBreakoutDetector());
  const stageMotionRef = useRef<HTMLDivElement | null>(null);
  const bgmPillRef = useRef<HTMLDivElement | null>(null);
  const bgmLabelRef = useRef<HTMLSpanElement | null>(null);
  const bgmBarRefs = useRef<Array<HTMLSpanElement | null>>([
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
  ]);
  const isChromaRef = useRef<boolean>(options.bg === 'chroma');
  isChromaRef.current = options.bg === 'chroma';
  const snapshotPausedRef = useRef<boolean>(false);
  snapshotPausedRef.current = Boolean(snapshot?.paused);
  const ambientLayerRef = useRef<OffscreenAmbientLayerHandle | null>(null);
  const feverOverlayRef = useRef<HTMLDivElement | null>(null);
  const surgeZoomCtrlRef = useRef<SurgeZoomControllerState>(createSurgeZoomController());
  const surgeZoomRenderRef = useRef<SurgeZoomRenderState>(IDLE_SURGE_ZOOM_RENDER);
  const klineZoomWrapperRef = useRef<HTMLDivElement | null>(null);
  const klineHudFadeRef = useRef<HTMLDivElement | null>(null);
  const surgeBackdropRef = useRef<HTMLDivElement | null>(null);
  const surgeBadgeHostRef = useRef<HTMLDivElement | null>(null);
  const surgeBadgeTitleRef = useRef<HTMLSpanElement | null>(null);
  const surgeBadgeDeltaRef = useRef<HTMLSpanElement | null>(null);
  const klineVfxListenersRef = useRef<Set<(ev: KLineVfxAudioEvent) => void>>(new Set());
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(false);
  const [introVisibility, setIntroVisibility] = useState<RoundIntroVisibilityState>(
    IDLE_ROUND_INTRO_VISIBILITY
  );
  const [introReplayNonce, setIntroReplayNonce] = useState<number>(0);

  setSurgeZoomIntroActive(surgeZoomCtrlRef.current, introVisibility.active);

  const getSurgeZoomState = useCallback(() => surgeZoomRenderRef.current, []);

  const subscribeKLineVfx = useCallback((listener: (ev: KLineVfxAudioEvent) => void) => {
    klineVfxListenersRef.current.add(listener);
    return () => {
      klineVfxListenersRef.current.delete(listener);
    };
  }, []);

  const handleRoundIntroCue = useCallback((cue: RoundIntroAudioCue) => {
    audioRef.current?.playRoundIntroCue(cue);
  }, []);

  const handleSettlementCinemaCue = useCallback((cue: SettlementCinemaCue) => {
    audioRef.current?.playSettlementCinemaCue(cue);
  }, []);

  const lastTickSecRef = useRef<number>(-1);
  const lastFeedIdRef = useRef<string | null>(null);
  const lastBigOrderAudioRef = useRef<{ userId?: string; at: number }>({ at: 0 });
  const lastPhaseRef = useRef<RoundPhase | null>(null);
  const settlementMusicTimerRef = useRef<number | null>(null);

  // Create & cleanly dispose StageAudioEngine on mount/unmount (8-hour + StrictMode + OBS Browser Source safe)
  useEffect(() => {
    const engine = new StageAudioEngine(options.audio);
    audioRef.current = engine;
    engine.startBgmCatalogPolling();
    const unsubscribeUnlock = engine.subscribeUnlock((unlocked) => {
      setAudioUnlocked(unlocked);
    });
    if (options.audio) {
      // Eagerly initialize & attempt resume on mount for OBS Browser Source (?audio=1&obs=1)
      engine.unlock((unlocked) => {
        if (audioRef.current === engine) {
          setAudioUnlocked(unlocked);
        }
      });
    }
    setAudioUnlocked(engine.isUnlocked());
    return () => {
      if (settlementMusicTimerRef.current !== null) {
        window.clearTimeout(settlementMusicTimerRef.current);
        settlementMusicTimerRef.current = null;
      }
      unsubscribeUnlock();
      engine.dispose();
      if (audioRef.current === engine) {
        audioRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep AudioEngine enabled flag synchronized with URL option
  useEffect(() => {
    const engine = audioRef.current;
    if (!engine) return;
    engine.setEnabled(options.audio);
    setAudioUnlocked(engine.isUnlocked());
  }, [options.audio]);

  // Lightweight 60fps rAF driving Pachinko LED beat frame, whole-screen BGM rhythm motion, 8-band FFT pill, & dramatic chart surge zoom (ZERO React re-renders!)
  useEffect(() => {
    let rafId = 0;
    let lastTheme = 'NONE';
    let wasActive = false;
    let wasMotionActive = false;
    let wasPillVisible = false;
    let lastPillDir: BgmTriggerDirection = 'UP';
    let lastPillLabel = '';
    let lastZoomPhase: SurgeZoomPhase = 'IDLE';
    let lastZoomStartedAt = 0;
    let wasSurgeZoomActive = false;
    let wasHudFaded = false;
    let wasBackdropVisible = false;
    let wasBadgeVisible = false;
    let lastBadgeDir: SurgeZoomDirection = 'UP';
    let lastBadgeTitle = '';
    let lastBadgeDelta = '';

    const tick = () => {
      if (isDocumentHidden()) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      const engine = audioRef.current;
      const sampleNow = performance.now();
      const bgm = engine?.getBgmRhythmState(sampleNow) ?? IDLE_BGM_RHYTHM;
      const pulse = engine?.getFeverPulseState(sampleNow) ?? IDLE_FEVER_PULSE;

      // 0. 60fps Symmetric Cinema Spotlight Framing + Continuous Energy-Charging Audio (direct DOM refs, ZERO re-renders)
      const zoomCtrl = surgeZoomCtrlRef.current;
      const surgeZoom = stepSurgeZoom(zoomCtrl, sampleNow);
      surgeZoomRenderRef.current = surgeZoom;

      engine?.updateSurgeChargeAudio({
        active: surgeZoom.active,
        progress: surgeZoom.progress,
        dir: surgeZoom.dir,
        intensity: surgeZoom.chargeIntensity,
        velocity: surgeZoom.chargeVelocity,
        deltaPct: surgeZoom.liveDeltaPct,
      });

      if (
        surgeZoom.phase === 'ZOOM_IN' &&
        (lastZoomPhase !== 'ZOOM_IN' || zoomCtrl.zoomStartedAt !== lastZoomStartedAt)
      ) {
        engine?.playSurgeZoomIn(surgeZoom.dir);
      } else if (surgeZoom.phase === 'ZOOM_OUT' && lastZoomPhase !== 'ZOOM_OUT') {
        engine?.playSurgeZoomOut();
      }
      lastZoomPhase = surgeZoom.phase;
      lastZoomStartedAt = zoomCtrl.zoomStartedAt;

      const zoomWrapperEl = klineZoomWrapperRef.current;
      if (zoomWrapperEl) {
        if (surgeZoom.active && surgeZoom.progress > 0.001) {
          if (zoomWrapperEl.style.willChange !== 'transform') {
            zoomWrapperEl.style.willChange = 'transform';
          }
          zoomWrapperEl.style.transformOrigin = '50% 50%';
          zoomWrapperEl.style.transform = `translate3d(0, ${surgeZoom.translateY.toFixed(2)}px, 0) scale(${surgeZoom.scale.toFixed(4)})`;
          zoomWrapperEl.style.zIndex = '45';
          zoomWrapperEl.dataset.surgeActive = 'true';
          zoomWrapperEl.dataset.surgeDir = surgeZoom.dir;
          zoomWrapperEl.style.setProperty('--surge-progress', surgeZoom.progress.toFixed(3));
          zoomWrapperEl.style.setProperty('--surge-intensity', surgeZoom.chargeIntensity.toFixed(3));
          wasSurgeZoomActive = true;
        } else if (wasSurgeZoomActive) {
          zoomWrapperEl.style.transform = '';
          zoomWrapperEl.style.transformOrigin = '';
          zoomWrapperEl.style.willChange = '';
          zoomWrapperEl.style.zIndex = '';
          zoomWrapperEl.style.removeProperty('--surge-progress');
          zoomWrapperEl.style.removeProperty('--surge-intensity');
          zoomWrapperEl.dataset.surgeActive = 'false';
          wasSurgeZoomActive = false;
        }
      }

      // Smoothly fade out ALL chart DOM overlays (KLineGiftLikeGuideHud + GiftAndSplashOverlay) during active focus
      const hudFadeEl = klineHudFadeRef.current;
      if (hudFadeEl) {
        if (surgeZoom.active && surgeZoom.progress > 0.08) {
          const hudOpacity = Math.max(0, Math.min(1, 1 - (surgeZoom.progress - 0.08) / 0.22));
          hudFadeEl.style.opacity = hudOpacity <= 0.001 ? '0' : hudOpacity.toFixed(3);
          wasHudFaded = true;
        } else if (wasHudFaded) {
          hudFadeEl.style.opacity = '';
          wasHudFaded = false;
        }
      }

      const backdropEl = surgeBackdropRef.current;
      if (backdropEl) {
        if (!isChromaRef.current && surgeZoom.active && surgeZoom.dimOpacity > 0.002) {
          backdropEl.style.visibility = 'visible';
          backdropEl.style.opacity = surgeZoom.dimOpacity.toFixed(3);
          wasBackdropVisible = true;
        } else if (wasBackdropVisible) {
          backdropEl.style.opacity = '0';
          backdropEl.style.visibility = 'hidden';
          wasBackdropVisible = false;
        }
      }

      const badgeHostEl = surgeBadgeHostRef.current;
      if (badgeHostEl) {
        if (surgeZoom.active && surgeZoom.progress > 0.08) {
          const badgeAlpha = Math.min(1, Math.max(0, (surgeZoom.progress - 0.08) / 0.34));
          const badgeScale = 0.88 + 0.12 * badgeAlpha;
          const badgeShiftY = (1 - badgeAlpha) * -14;
          badgeHostEl.style.visibility = 'visible';
          badgeHostEl.style.opacity = badgeAlpha.toFixed(3);
          badgeHostEl.style.transform = `translate3d(0, ${badgeShiftY.toFixed(2)}px, 0) scale(${badgeScale.toFixed(4)})`;
          if (lastBadgeDir !== surgeZoom.dir) {
            badgeHostEl.dataset.surgeDir = surgeZoom.dir;
            lastBadgeDir = surgeZoom.dir;
          }
          if (lastBadgeTitle !== surgeZoom.badgeTitle && surgeBadgeTitleRef.current) {
            surgeBadgeTitleRef.current.textContent = surgeZoom.badgeTitle;
            lastBadgeTitle = surgeZoom.badgeTitle;
          }
          if (lastBadgeDelta !== surgeZoom.badgeDelta && surgeBadgeDeltaRef.current) {
            surgeBadgeDeltaRef.current.textContent = surgeZoom.badgeDelta;
            surgeBadgeDeltaRef.current.style.display = surgeZoom.badgeDelta ? 'inline-flex' : 'none';
            lastBadgeDelta = surgeZoom.badgeDelta;
          }
          wasBadgeVisible = true;
        } else if (wasBadgeVisible) {
          badgeHostEl.style.opacity = '0';
          badgeHostEl.style.visibility = 'hidden';
          badgeHostEl.style.transform = 'translate3d(0, -14px, 0) scale(0.88)';
          wasBadgeVisible = false;
        }
      }

      // 1. Whole-Screen Centered Heavy-Bass Beat Pump (zero-wobble: strictly locked to bgm.kickBeat, zero rotate tilt!)
      // Gently attenuated during close-up surge zoom so the right price pill stays razor-locked inside x=1064px.
      const motionEl = stageMotionRef.current;
      if (motionEl) {
        const rawBeatPunch =
          (bgm.playing || bgm.intensity > 0.01) && bgm.kickBeat > 0.03
            ? Math.pow(bgm.kickBeat, 0.85) * bgm.intensity
            : 0;
        const beatPunch = rawBeatPunch * (1 - surgeZoom.progress * 0.65);
        if (beatPunch > 0.005) {
          const scalePulse = 1 + beatPunch * 0.022;
          const thumpY = beatPunch * 2.6;
          if (motionEl.style.willChange !== 'transform') {
            motionEl.style.willChange = 'transform';
          }
          motionEl.style.transform = `translate3d(0, ${thumpY.toFixed(2)}px, 0) scale(${scalePulse.toFixed(4)})`;

          if (!isChromaRef.current) {
            const bright = 1 + beatPunch * 0.065;
            const sat = 1 + beatPunch * 0.16;
            motionEl.style.filter = `brightness(${bright.toFixed(3)}) saturate(${sat.toFixed(3)})`;
          } else if (motionEl.style.filter) {
            motionEl.style.filter = '';
          }
          wasMotionActive = true;
        } else if (wasMotionActive) {
          motionEl.style.transform = '';
          motionEl.style.willChange = '';
          motionEl.style.filter = '';
          wasMotionActive = false;
        }
      }

      // 2. Live 8-Band FFT BGM Pill (visible ONLY while bgm.playing === true)
      const pillEl = bgmPillRef.current;
      if (pillEl) {
        if (bgm.playing) {
          if (!wasPillVisible) {
            pillEl.dataset.bgmActive = 'true';
            wasPillVisible = true;
          }
          if (lastPillDir !== bgm.direction) {
            pillEl.dataset.bgmDir = bgm.direction;
            pillEl.style.setProperty(
              '--bgm-accent',
              bgm.direction === 'DOWN'
                ? isChromaRef.current
                  ? '#06b6d4'
                  : '#00d084'
                : '#ff3b4e'
            );
            lastPillDir = bgm.direction;
          }
          pillEl.style.setProperty('--bgm-beat', bgm.kickBeat.toFixed(3));
          const nextLabel = formatStageBgmPillLabel(bgm.direction, bgm.reasonLabel);
          if (nextLabel !== lastPillLabel && bgmLabelRef.current) {
            bgmLabelRef.current.textContent = nextLabel;
            lastPillLabel = nextLabel;
          }
          const bars = bgmBarRefs.current;
          for (let i = 0; i < 8; i++) {
            const barEl = bars[i];
            if (!barEl) continue;
            const energy = bgm.bands[i] ?? 0;
            const barScale = Math.min(1, Math.max(0.16, 0.16 + energy * 0.84 + bgm.kickBeat * 0.14));
            barEl.style.transform = `scaleY(${barScale.toFixed(3)})`;
          }
        } else if (wasPillVisible) {
          pillEl.dataset.bgmActive = 'false';
          pillEl.style.setProperty('--bgm-beat', '0');
          const bars = bgmBarRefs.current;
          for (let i = 0; i < 8; i++) {
            const barEl = bars[i];
            if (barEl) barEl.style.transform = 'scaleY(0.16)';
          }
          wasPillVisible = false;
        }
      }

      // 3. Pachinko LED Beat Frame & Spotlight Vignette (auto-driven by live MP3 FFT during BGM!)
      const el = feverOverlayRef.current;
      if (el) {
        if (pulse.active && pulse.intensity > 0.005) {
          if (lastTheme !== pulse.theme) {
            el.dataset.feverTheme = pulse.theme;
            lastTheme = pulse.theme;
          }
          el.style.setProperty('--fever-beat', pulse.beat.toFixed(3));
          el.style.setProperty('--fever-intensity', pulse.intensity.toFixed(3));
          el.style.setProperty('--fever-spotlight', pulse.spotlight.toFixed(3));
          wasActive = true;
        } else if (wasActive) {
          el.dataset.feverTheme = 'NONE';
          el.style.setProperty('--fever-beat', '0');
          el.style.setProperty('--fever-intensity', '0');
          el.style.setProperty('--fever-spotlight', '0');
          lastTheme = 'NONE';
          wasActive = false;
        }
      }

      // 4. Dedicated OffscreenCanvas Web Worker Ambient Layer (imperative push, ZERO React re-renders!)
      ambientLayerRef.current?.pushPulse({
        beat: Math.max(bgm.kickBeat, pulse.active ? pulse.beat : 0),
        energy: Math.max(bgm.intensity, pulse.active ? pulse.intensity : 0),
        theme: pulse.active ? pulse.theme : 'NONE',
        direction: bgm.direction,
        paused: snapshotPausedRef.current,
      });

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      audioRef.current?.updateSurgeChargeAudio({
        active: false,
        progress: 0,
        dir: 'UP',
        intensity: 0,
        velocity: 0,
        deltaPct: 0,
      });
    };
  }, []);

  // Responsive crisp viewport scaling so 1080x1920 9:16 mobile stage fits any window or OBS source
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const updateScale = () => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      const s = Math.min(w / VERTICAL_W, h / VERTICAL_H);
      setScale(s);
    };
    updateScale();

    const ro = new ResizeObserver(updateScale);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // First-click audio unlock resolves asynchronously via ctx.resume() & ctx.onstatechange
  const handleUnlockAudio = () => {
    const engine = audioRef.current;
    if (!engine) return;
    void engine.unlockAsync().then((ok) => {
      if (audioRef.current === engine) {
        setAudioUnlocked(ok);
      }
    });
  };

  // Pipe live stage effects to WebAudio engine (including manual Host Console BGM & REPLAY_INTRO controls)
  useEffect(() => {
    return subscribeEffects((effect) => {
      if (effect.type === 'BGM_TRIGGER') {
        const action = effect.meta?.bgmAction;
        if (action === 'STOP') {
          audioRef.current?.stopBgm();
        } else if (action === 'TRIGGER_UP' || action === 'TRIGGER_DOWN') {
          const dir: BgmTriggerDirection = action === 'TRIGGER_DOWN' ? 'DOWN' : 'UP';
          const reason =
            (typeof effect.meta?.reason === 'string' && effect.meta.reason.trim()) ||
            effect.subtitle ||
            effect.title;
          void audioRef.current?.triggerBgm(dir, reason, effect.meta?.trackId);
        }
        return;
      }
      if (isReplayIntroEffect(effect)) {
        setSurgeZoomIntroActive(surgeZoomCtrlRef.current, true);
        if (settlementMusicTimerRef.current !== null) {
          window.clearTimeout(settlementMusicTimerRef.current);
          settlementMusicTimerRef.current = null;
        }
        setIntroReplayNonce((prev) => prev + 1);
        return;
      }
      if ((effect.type as string) === 'SURGE_ZOOM') {
        ingestSurgeZoomEffect(surgeZoomCtrlRef.current, effect, performance.now());
        return;
      }
      ingestSurgeZoomEffect(surgeZoomCtrlRef.current, effect, performance.now());
      if (effect.type === 'BIG_ORDER') {
        lastBigOrderAudioRef.current = {
          userId: effect.userId,
          at: performance.now(),
        };
      }
      audioRef.current?.handleStageEffect(effect);
    });
  }, [subscribeEffects]);

  // Pipe chart canvas VFX (breakout laser, sonic boom, cross, record break, streak) to WebAudio, cinema zoom & Chuuni Cut-In overlay
  const handleKLineVfxEvent = (ev: KLineVfxAudioEvent) => {
    for (const listener of klineVfxListenersRef.current) {
      listener(ev);
    }
    if (ev.kind === 'RECORD_BREAK') {
      ingestSurgeZoomRecordBreak(surgeZoomCtrlRef.current, ev.recordKind, performance.now());
    }
    const engine = audioRef.current;
    if (!engine) return;
    switch (ev.kind) {
      case 'LEVEL_BREAKOUT':
        engine.playLevelBreakout(ev.level, ev.dir);
        break;
      case 'SONIC_BOOM':
        engine.playSonicBoom(ev.isBull);
        break;
      case 'CROSSOVER':
        engine.playCrossover(ev.crossKind);
        break;
      case 'RECORD_BREAK':
        engine.playRecordBreak(ev.recordKind);
        break;
      case 'STREAK':
        engine.playStreak(ev.direction, ev.count);
        break;
      case 'PATTERN_APPEAR':
        engine.playPatternAppear(ev.category);
        break;
      case 'PATTERN_OUTCOME':
        engine.playPatternOutcome(ev.outcome, ev.category);
        break;
      case 'NEEDLE_STAB':
        engine.playNeedleStab(ev.dir);
        break;
      case 'NEEDLE_SNAPBACK':
        engine.playNeedleSnapback(ev.dir);
        break;
      case 'VOLUME_SIGNAL':
        engine.playVolumeSignal(ev.signalKind);
        break;
    }
  };

  // Final sprint 10s heartbeat tick + phase music (round open / settlement) + breakout BGM + trade action blips
  useEffect(() => {
    if (!snapshot) return;

    ingestSurgeZoomSnapshot(surgeZoomCtrlRef.current, snapshot, performance.now());

    // Dual-condition breakout BGM detector (milestone breakouts with hysteresis + 12s surge/plunge velocity)
    const engine = audioRef.current;
    if (engine) {
      const breakout = bgmDetectorRef.current.evaluate(
        snapshot,
        engine.getBgmPlaybackStatus()
      );
      if (breakout) {
        void engine.triggerBgm(breakout.direction, breakout.label);
      }
    }

    // Cancel any pending delayed settlement outro if phase left SETTLEMENT
    if (snapshot.phase !== 'SETTLEMENT' && settlementMusicTimerRef.current !== null) {
      window.clearTimeout(settlementMusicTimerRef.current);
      settlementMusicTimerRef.current = null;
    }

    // Phase-transition short music segments (seeded silently on initial mount / F5)
    const prevPhase = lastPhaseRef.current;
    if (prevPhase !== null && prevPhase !== snapshot.phase) {
      if (
        snapshot.phase === 'MORNING_SESSION' &&
        (prevPhase === 'PRE_OPEN' || prevPhase === 'SETTLEMENT')
      ) {
        audioRef.current?.playRoundOpenMusic();
      } else if (snapshot.phase === 'MIDDAY_EVENT') {
        audioRef.current?.playMiddayShiftMusic();
      } else if (snapshot.phase === 'CLOSING_BELL') {
        audioRef.current?.playClosingSprintMusic();
      } else if (snapshot.phase === 'SETTLEMENT' && snapshot.settlement) {
        const { winningCamp, specialAchievement } = snapshot.settlement;
        audioRef.current?.triggerFeverAtmosphere(
          resolveSettlementFeverTheme(winningCamp, specialAchievement),
          2400,
          148,
          0.65
        );
        if (settlementMusicTimerRef.current !== null) {
          window.clearTimeout(settlementMusicTimerRef.current);
        }
        settlementMusicTimerRef.current = window.setTimeout(() => {
          settlementMusicTimerRef.current = null;
          if (lastPhaseRef.current === 'SETTLEMENT') {
            audioRef.current?.playSettlementMusic(winningCamp, specialAchievement);
          }
        }, SETTLEMENT_MUSIC_DELAY_MS);
      }
    }
    lastPhaseRef.current = snapshot.phase;

    if (snapshot.phase === 'CLOSING_BELL' && !snapshot.paused) {
      const sec = Math.ceil(snapshot.phaseRemainingSec);
      if (sec <= 10 && sec >= 1 && sec !== lastTickSecRef.current) {
        lastTickSecRef.current = sec;
        audioRef.current?.playClosingTick();
      }
    } else {
      lastTickSecRef.current = -1;
    }

    const latest = snapshot.tradeFeed[0];
    if (latest) {
      if (lastFeedIdRef.current === null) {
        // Seed silently on initial mount / F5 so stale historical feed items never fire audio
        lastFeedIdRef.current = latest.id;
      } else if (latest.id !== lastFeedIdRef.current) {
        lastFeedIdRef.current = latest.id;
        if (latest.kind === 'CLOSE') {
          // CLOSE never emits BIG_ORDER and sets highlight=true for all human & big closes,
          // so always play close audio independently of BIG_ORDER dedupe.
          audioRef.current?.playCloseTrade((latest.pnl ?? 0) >= 0);
        } else {
          const now = performance.now();
          const recentBig =
            now - lastBigOrderAudioRef.current.at < 400 &&
            (!lastBigOrderAudioRef.current.userId ||
              lastBigOrderAudioRef.current.userId === latest.userId);
          const isAlreadyBigOrder = Boolean(latest.highlight || (latest.notional ?? 0) >= 1200);
          if (!recentBig && !isAlreadyBigOrder) {
            if (latest.kind === 'BUY') {
              audioRef.current?.playTrade('LONG', false);
            } else if (latest.kind === 'SHORT') {
              audioRef.current?.playTrade('SHORT', false);
            }
          }
        }
      }
    }
  }, [snapshot]);

  const outerBgCls =
    options.bg === 'transparent'
      ? 'bg-transparent'
      : options.bg === 'chroma'
        ? 'bg-[#00ff00]'
        : studioPreview
          ? 'bg-transparent'
          : 'bg-[#050811]';

  const stageSurfaceCls =
    options.bg === 'transparent'
      ? 'bg-transparent'
      : options.bg === 'chroma'
        ? 'bg-[#00ff00]'
        : 'stage-cyber-bg';

  const isLimitUp = snapshot?.limitStatus.state === 'LIMIT_UP';
  const isLimitDown = snapshot?.limitStatus.state === 'LIMIT_DOWN';
  const isClosingUrgent =
    snapshot?.phase === 'CLOSING_BELL' &&
    !snapshot.paused &&
    snapshot.phaseRemainingSec <= 15;
  const isExactNativeScale = Math.abs(scale - 1) < 0.002;

  return (
    <div
      ref={viewportRef}
      className={`relative flex h-full w-full items-center justify-center overflow-hidden select-none ${outerBgCls}`}
    >
      {/* Non-OBS Preview Quick Controls */}
      {!options.obs && !studioPreview && (
        <StageToolbar
          options={options}
          audioUnlocked={audioUnlocked}
          onUnlockAudio={handleUnlockAudio}
          onChangeOptions={onChangeOptions}
          onNavigate={onNavigate}
        />
      )}

      {/* Fixed 9:16 Broadcast Canvas (1080×1920) Scaled Smoothly into Viewport */}
      <div
        className="relative shrink-0 overflow-hidden"
        style={{
          width: isExactNativeScale ? VERTICAL_W : Math.round(VERTICAL_W * scale),
          height: isExactNativeScale ? VERTICAL_H : Math.round(VERTICAL_H * scale),
          borderRadius: studioPreview ? 22 : 0,
          boxShadow: studioPreview
            ? '0 24px 64px rgba(0,0,0,0.75), 0 0 0 2px rgba(148,163,184,0.22)'
            : undefined,
        }}
      >
        <div
          className={`relative origin-top-left overflow-hidden ${stageSurfaceCls}`}
          style={{
            width: VERTICAL_W,
            height: VERTICAL_H,
            transform: isExactNativeScale ? undefined : `scale(${scale})`,
          }}
        >
          {/* Whole-Screen Physical BGM Rhythm Motion Container (1080×1920, dynamic will-change only during beat punch) */}
          <div
            ref={stageMotionRef}
            className="relative h-full w-full origin-center"
          >
            {/* Dedicated OffscreenCanvas Worker Ambient Atmosphere Layer (z-[2], behind cards, null in chroma/obs) */}
            <OffscreenAmbientLayer
              bg={options.bg}
              obs={options.obs}
              width={VERTICAL_W}
              height={VERTICAL_H}
              stageScale={scale}
              studioPreview={studioPreview}
              hd={options.hd}
              controlRef={ambientLayerRef}
            />

            {/* Live 8-Band FFT BGM Pill (visible ONLY when BGM is playing, sits cleanly in y=48..86 above 2-row rules bar) */}
            <div
              ref={bgmPillRef}
              data-bgm-active="false"
              data-bgm-dir="UP"
              className="bgm-rhythm-pill-host pointer-events-none absolute inset-x-0 top-[48px] z-[55] flex justify-center"
            >
              <div
                className={`bgm-rhythm-pill inline-flex h-[38px] items-center gap-2.5 rounded-full px-4 ${
                  options.bg === 'chroma'
                    ? 'bgm-rhythm-pill-chroma'
                    : options.bg === 'transparent'
                      ? 'bgm-rhythm-pill-transparent'
                      : 'bgm-rhythm-pill-dark'
                }`}
              >
                <span className="inline-flex h-[20px] items-end gap-[3px]" aria-hidden="true">
                  {[0, 1, 2, 3, 4, 5, 6, 7].map((bandIdx) => (
                    <span
                      key={bandIdx}
                      ref={(node) => {
                        bgmBarRefs.current[bandIdx] = node;
                      }}
                      className="bgm-eq-bar inline-block h-[18px] w-[4px] origin-bottom rounded-full"
                      style={{ transform: 'scaleY(0.16)' }}
                    />
                  ))}
                </span>
                <span
                  ref={bgmLabelRef}
                  className="text-[16px] leading-none font-black tracking-wide whitespace-nowrap text-white"
                >
                  {STAGE_BGM_PILL_UP_PREFIX}
                </span>
              </div>
            </div>

            {/* Cinema Dimming Backdrop for Full-Screen Live-Bar Surge Zoom (z-[40], hidden in chroma to protect #00FF00!) */}
            {options.bg !== 'chroma' && (
              <div
                ref={surgeBackdropRef}
                data-testid="kline-surge-backdrop"
                className="kline-surge-backdrop pointer-events-none absolute inset-0 z-[40]"
              />
            )}

            {/* Floating Top-Center Cinema Focus Pill (z-[48], positioned cleanly right above the subtly zoomed frame) */}
            <div
              ref={surgeBadgeHostRef}
              data-testid="kline-surge-badge"
              data-surge-dir="UP"
              data-bg-mode={options.bg}
              className="kline-surge-badge-host pointer-events-none absolute inset-x-0 top-[276px] z-[48] flex justify-center px-[52px]"
            >
              <div
                className={`inline-flex h-[52px] max-w-full items-center gap-3 rounded-full px-6 ${
                  options.bg === 'chroma'
                    ? 'kline-surge-badge-chroma'
                    : options.bg === 'transparent'
                      ? 'kline-surge-badge-transparent'
                      : 'kline-surge-badge-dark'
                }`}
              >
                <span
                  ref={surgeBadgeTitleRef}
                  className="text-[23px] leading-none font-black tracking-wide whitespace-nowrap text-white"
                >
                  {SURGE_ZOOM_BADGE_UP}
                </span>
                <span
                  ref={surgeBadgeDeltaRef}
                  style={{ display: 'none' }}
                  className="kline-surge-badge-delta num-tabular items-center rounded-full px-3 py-1 text-[21px] leading-none font-black tracking-tight whitespace-nowrap"
                />
              </div>
            </div>

            {/* Full-Stage Electric Pulse Border (disabled in chroma to prevent dark-green shadow halo!) */}
          {options.bg !== 'chroma' && (isLimitUp || isLimitDown || isClosingUrgent) && (
            <div
              className={`pointer-events-none absolute inset-0 z-[60] ${
                isLimitUp
                  ? 'anim-limit-up'
                  : isLimitDown
                    ? 'anim-limit-down'
                    : 'anim-closing-heartbeat'
              }`}
            />
          )}

          {/* Full-Screen Chuunibyou / Anime Cut-In & Domain-Expansion Layer (z-[52]) */}
          <FullScreenChuuniOverlay
            subscribeEffects={subscribeEffects}
            subscribeKLineVfx={subscribeKLineVfx}
            bg={options.bg}
          />

          {/* Beat-Synced Pachinko LED Edge Frame, Corner Laser Flares & Spotlight Vignette (ZERO React re-renders) */}
          <div
            ref={feverOverlayRef}
            data-fever-theme="NONE"
            className="fever-atmosphere-layer pointer-events-none absolute inset-0 z-[55] overflow-hidden"
          >
            {options.bg === 'chroma' ? (
              <div className="fever-chroma-border" />
            ) : (
              <>
                <div className="fever-spotlight-vignette" />
                <div className="fever-led-rail-left" />
                <div className="fever-led-rail-right" />
                <div className="fever-led-rail-top" />
                <div className="fever-led-rail-bottom" />
                <div className="fever-corner-flare fever-corner-tl" />
                <div className="fever-corner-flare fever-corner-tr" />
                <div className="fever-corner-flare fever-corner-bl" />
                <div className="fever-corner-flare fever-corner-br" />
              </>
            )}
          </div>

          {/* Waiting / Connecting State or 9:16 Douyin Mobile Vertical Stage (1080 × 1920) */}
          {!snapshot ? (
            <div className="relative z-[10] h-full w-full">
              <StageConnectingState connectionState={connectionState} />
            </div>
          ) : (
            <div className="relative flex h-full w-full flex-col">
              {/* y = 0..160: Centered Game Label + Core Rules Onboarding Bar */}
              <div
                className="relative z-[10] shrink-0"
                style={getModuleRevealStyle(introVisibility, 'TOP_RULES')}
              >
                <StageTopGameRulesBar bg={options.bg} connectionState={connectionState} />
              </div>

              {/* y = 160..1540 (1380px): Core Interactive Safe Zone (46px universal phone-safe horizontal inset on both edges) */}
              <div className="relative flex h-[1380px] shrink-0 flex-col gap-1.5 px-[46px]">
                {/* 1 & 2. Slim Giant-Title Track Header + Commentator Breaking News Dock */}
                <div
                  className="relative z-[10] flex shrink-0 flex-col gap-1.5"
                  style={getModuleRevealStyle(introVisibility, 'HEADER_NEWS')}
                >
                  {/* 1. Slim Giant-Title Meme Track Header (72px, y=160..232) */}
                  <div className="shrink-0">
                    <StockHeader snapshot={snapshot} bg={options.bg} />
                  </div>

                  {/* 2. High-Visibility Broadcast Commentator & Breaking Meme Dock (66px, y=238..304) */}
                  <CommentatorNewsDock
                    snapshot={snapshot}
                    bg={options.bg}
                    subscribeEffects={subscribeEffects}
                  />
                </div>

                {/* 3. Giant Hero Technical-Analysis Chart Battleground (600px, y=310..910 — rises to z-[45] during surge zoom!) */}
                <div
                  className="relative h-[600px] shrink-0"
                  style={getKLineIntroContainerStyle(introVisibility, options.bg)}
                >
                  <div
                    ref={klineZoomWrapperRef}
                    data-testid="kline-surge-zoom-frame"
                    data-surge-active="false"
                    data-surge-dir="UP"
                    data-bg-mode={options.bg}
                    className="kline-surge-zoom-frame relative z-[12] h-full w-full rounded-xl"
                  >
                    <KLineCanvas
                      snapshot={snapshot}
                      obs={options.obs}
                      bg={options.bg}
                      stageScale={scale}
                      studioPreview={studioPreview}
                      hd={options.hd}
                      subscribeEffects={subscribeEffects}
                      onVfxEvent={handleKLineVfxEvent}
                      getFeverPulse={() =>
                        audioRef.current?.getFeverPulseState() ?? IDLE_FEVER_PULSE
                      }
                      getSurgeZoomState={getSurgeZoomState}
                    />
                    <div
                      ref={klineHudFadeRef}
                      data-testid="kline-surge-overlays-fade"
                      className="pointer-events-none absolute inset-0 z-[30]"
                    >
                      <KLineGiftLikeGuideHud bg={options.bg} />
                      <GiftAndSplashOverlay subscribeEffects={subscribeEffects} bg={options.bg} />
                    </div>
                  </div>
                </div>

                {/* 4 & 5. Full-Width (988px) Tug-of-War Power Bar (54px) + Top-3 Podium Ribbon (50px) */}
                <div
                  className="relative z-[10] flex shrink-0 flex-col gap-1.5"
                  style={getModuleRevealStyle(introVisibility, 'POWER_PODIUM')}
                >
                  {/* 4. Single-Row Animated Tug-of-War & Dual Cannon Strip (54px, full 988px width) */}
                  <div className="shrink-0">
                    <PowerAndHypeBar snapshot={snapshot} bg={options.bg} />
                  </div>

                  {/* 5. Spacious Top-3 Glowing Podium Ribbon (50px, full 988px width) */}
                  <div className="shrink-0">
                    <VerticalTop5Ribbon snapshot={snapshot} bg={options.bg} />
                  </div>
                </div>

                {/* 6. Live Animated Arena Floor (~400px flex-1, full 988px width) */}
                <div
                  className="relative z-[10] min-h-0 flex-1"
                  style={getModuleRevealStyle(introVisibility, 'ARENA_FLOOR')}
                >
                  <TradingFloorCanvas
                    snapshot={snapshot}
                    obs={options.obs}
                    bg={options.bg}
                    stageScale={scale}
                    studioPreview={studioPreview}
                    hd={options.hd}
                    subscribeEffects={subscribeEffects}
                    onFloorVfxEvent={(ev) => audioRef.current?.playCampCheer(ev.side)}
                    getFeverPulse={() =>
                      audioRef.current?.getFeverPulseState() ?? IDLE_FEVER_PULSE
                    }
                  />
                </div>

                {/* 7. Full-Width (988px) 3-Row Plain-Text Command & How-to-Play Card (~102px) */}
                <div
                  className="relative z-[10] shrink-0"
                  style={getModuleRevealStyle(introVisibility, 'BOTTOM_CMD')}
                >
                  <StageBottomCommandCard bg={options.bg} />
                </div>

                {/* Settlement Podium Overlay anchored strictly inside Safe Zone */}
                <SettlementOverlay
                  snapshot={snapshot}
                  bg={options.bg}
                  onCinemaCue={handleSettlementCinemaCue}
                />
              </div>

              {/* y = 1540..1920 (380px): Rotating Onboarding Step Guide (y=1552..1626) + Bottom Danmaku Safe Zone */}
              <div className="relative z-[10] flex h-[380px] shrink-0 flex-col justify-start px-[46px] pt-3">
                <div
                  className="w-full shrink-0"
                  style={getModuleRevealStyle(introVisibility, 'BOTTOM_CMD')}
                >
                  <StageBottomStepGuide bg={options.bg} />
                </div>
              </div>

              {/* Bottom-Right Safe-Area Player Score Query & AI Auto-Reply Card (right-[64px] bottom-[158px], z-[38]) */}
              {!introVisibility.active && snapshot.phase !== 'SETTLEMENT' && (
                <KLineTopLeftHud
                  snapshot={snapshot}
                  bg={options.bg}
                  subscribeEffects={subscribeEffects}
                />
              )}
            </div>
          )}

            {/* Cinematic New-Round / New-Track Launch Bootloader (z-[70], above stage content, below safezone guides & toolbar) */}
            <RoundIntroSequence
              snapshot={snapshot}
              bg={options.bg}
              obs={options.obs}
              stageScale={scale}
              studioPreview={studioPreview}
              hd={options.hd}
              replayNonce={introReplayNonce}
              onIntroCue={handleRoundIntroCue}
              onVisibilityChange={setIntroVisibility}
            />

            {/* Optional Douyin 9:16 Safe-Zone Calibration Guides (?safezone=1) */}
            {options.safezone && <SafeZoneOverlay />}
          </div>
        </div>
      </div>
    </div>
  );
}

function StageConnectingState({
  connectionState,
}: {
  connectionState: 'connecting' | 'connected' | 'reconnecting';
}) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-5 px-8 text-center">
      <div className="relative flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-[#ff3b4e] via-[#f59e0b] to-[#ffd166] shadow-[0_0_50px_rgba(255,59,78,0.45)]">
        <span className="text-4xl font-black text-slate-950">斗</span>
        <span className="absolute -inset-2 animate-ping rounded-3xl border border-rose-400/40" />
      </div>
      <div className="space-y-1.5">
        <h1 className="text-3xl font-black tracking-tight text-white">
          {APP_NAME_ZH} · {APP_NAME_EN}
        </h1>
        <p className="text-sm font-semibold text-slate-400">
          {connectionState === 'reconnecting'
            ? '正在重新连接实时互动舞台引擎 (/ws/stage)…'
            : '正在连接实时互动游戏舞台服务器 (/ws/stage)…'}
        </p>
      </div>
      <div className="max-w-md rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-2 text-[14px] text-slate-400">
        {COMPLIANCE_DISCLAIMER}
      </div>
    </div>
  );
}
