import { memo } from 'react';
import { Flame, Zap } from 'lucide-react';
import {
  TIMING,
  type GameStateSnapshot,
  type RoundPhase,
  type StageBgMode,
} from '@livestock/shared';
import { formatCountdown } from '../formatters';

export const STAGE_HEADER_BRAND_LABEL = 'DeepSeek已接入';

export interface StockHeaderProps {
  snapshot: GameStateSnapshot;
  bg: StageBgMode;
}

const ACTIVE_TRADING_PHASES: readonly RoundPhase[] = [
  'MORNING_SESSION',
  'MIDDAY_EVENT',
  'CLOSING_BELL',
];

export interface RoundCountdownState {
  /** Seconds displayed on the header timer (15:00 -> 00:00 across active battle; phase sec in PRE_OPEN/SETTLEMENT) */
  remainingSec: number;
  /** Total denominator seconds for progress bar (900s in active battle; phase duration otherwise) */
  totalSec: number;
  /** Remaining bar percentage (0..100) */
  progressPct: number;
  /** Whether the round is in one of the 3 active trading phases */
  isActiveBattle: boolean;
  /** True during final 30s of CLOSING_BELL when unpaused (pulses urgent red) */
  isUrgent: boolean;
}

/**
 * Computes the unified 15:00 active-round countdown across MORNING_SESSION + MIDDAY_EVENT + CLOSING_BELL,
 * while keeping PRE_OPEN (00:15) and SETTLEMENT (00:20) on their individual phase timers.
 */
export function computeRoundCountdown(
  phase: RoundPhase,
  phaseRemainingSec: number,
  paused: boolean
): RoundCountdownState {
  const safeRem = Number.isFinite(phaseRemainingSec) ? Math.max(0, phaseRemainingSec) : 0;
  const activeIdx = ACTIVE_TRADING_PHASES.indexOf(phase);

  if (activeIdx !== -1) {
    const totalActiveSec = ACTIVE_TRADING_PHASES.reduce(
      (sum, p) => sum + (TIMING.PHASE_DURATIONS_SEC[p] ?? 0),
      0
    );
    let remainingAfterCurrent = 0;
    for (let i = activeIdx + 1; i < ACTIVE_TRADING_PHASES.length; i++) {
      remainingAfterCurrent += TIMING.PHASE_DURATIONS_SEC[ACTIVE_TRADING_PHASES[i]] ?? 0;
    }
    const remainingSec = Math.min(totalActiveSec, safeRem + remainingAfterCurrent);
    const progressPct = Math.max(
      0,
      Math.min(100, (remainingSec / Math.max(1, totalActiveSec)) * 100)
    );
    const isUrgent = phase === 'CLOSING_BELL' && !paused && remainingSec <= 30;
    return {
      remainingSec,
      totalSec: totalActiveSec,
      progressPct,
      isActiveBattle: true,
      isUrgent,
    };
  }

  const totalPhaseSec = TIMING.PHASE_DURATIONS_SEC[phase] ?? 60;
  const progressPct = Math.max(
    0,
    Math.min(100, (safeRem / Math.max(1, totalPhaseSec)) * 100)
  );
  return {
    remainingSec: safeRem,
    totalSec: totalPhaseSec,
    progressPct,
    isActiveBattle: false,
    isUrgent: false,
  };
}

/**
 * 9:16 Douyin Mobile Vertical Hero Header (fixed 72px single bold row, ZERO micro-text).
 * Displays unified 15:00 active-round countdown with final-30s urgent red pulse in CLOSING_BELL.
 */
function StockHeaderImpl({ snapshot, bg }: StockHeaderProps) {
  const { currentPrice, changeAmount, limitStatus, phase } = snapshot;
  const safeEnergy = Number.isFinite(currentPrice) ? currentPrice : 0;
  const rawDelta = Number.isFinite(changeAmount) ? changeAmount : 0;
  const safeDelta = Math.abs(rawDelta) < 0.05 ? 0 : rawDelta;
  const isUp = safeDelta >= 0;
  const isLimitUp = limitStatus.state === 'LIMIT_UP';
  const isLimitDown = limitStatus.state === 'LIMIT_DOWN';
  const isPreOpen = phase === 'PRE_OPEN';
  const isClosing = phase === 'CLOSING_BELL';

  const countdown = computeRoundCountdown(phase, snapshot.phaseRemainingSec, snapshot.paused);
  const { progressPct, isUrgent } = countdown;

  const isChroma = bg === 'chroma';
  const glassCls =
    bg === 'transparent'
      ? 'stage-glass-transparent'
      : isChroma
        ? 'stage-glass-chroma'
        : 'stage-glass';
  const bearHex = isChroma ? '#06b6d4' : '#00d084';
  const formattedEnergy = safeEnergy.toFixed(1);
  const formattedDelta = `${safeDelta >= 0 ? '+' : ''}${safeDelta.toFixed(1)}`;

  const climaxBadge = limitStatus.isFloorToCeiling
    ? {
        text: '⚡ 深V逆转',
        cls: 'border-amber-300/80 bg-gradient-to-r from-rose-500/35 to-amber-400/35 text-amber-100 animate-pulse',
      }
    : limitStatus.isCeilingToFloor
      ? {
          text: '🌪️ 过山车',
          cls: isChroma
            ? 'border-[#06b6d4] bg-[#0b2a3e] text-[#67e8f9] animate-pulse'
            : 'border-[#2ef0a5]/85 bg-[#00d084]/28 text-[#d1fae5] animate-pulse',
        }
      : isLimitUp
        ? {
            text: '🔥 冲顶满格',
            cls: 'border-[#ffd166]/85 bg-[#ff3b4e]/35 text-[#ffd166] animate-pulse',
          }
        : isLimitDown
          ? {
              text: '⚡ 触底满格',
              cls: isChroma
                ? 'border-[#67e8f9] bg-[#0b2a3e] text-[#bae6fd] animate-pulse'
                : 'border-[#2ef0a5]/85 bg-[#00d084]/30 text-[#6ee7b7] animate-pulse',
            }
          : null;

  return (
    <header
      className={`relative flex h-[72px] items-center justify-between gap-3 overflow-hidden rounded-2xl px-3.5 py-1.5 ${glassCls} ${
        isLimitUp
          ? isChroma
            ? 'border-[#ff3b4e]'
            : 'border-[#ff3b4e]/85 shadow-[0_0_26px_rgba(255,59,78,0.36)]'
          : isLimitDown
            ? isChroma
              ? 'border-[#06b6d4]'
              : 'border-[#00d084]/85 shadow-[0_0_26px_rgba(0,208,132,0.36)]'
            : isUrgent
              ? isChroma
                ? 'border-[#ff3b4e]'
                : 'border-[#ff3b4e]/85 shadow-[0_0_24px_rgba(255,59,78,0.35)]'
              : isClosing
                ? 'border-amber-400/65'
                : ''
      }`}
    >
      {/* Top Dynamic Accent Line */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[3px]"
        style={{
          background: isLimitUp
            ? 'linear-gradient(90deg, #ff3b4e, #ffd166, #ff3b4e)'
            : isLimitDown
              ? `linear-gradient(90deg, ${bearHex}, ${isChroma ? '#38bdf8' : '#2ef0a5'}, ${bearHex})`
              : isUp
                ? 'linear-gradient(90deg, rgba(255,59,78,0.2), #ff3b4e, rgba(255,209,102,0.7))'
                : isChroma
                  ? 'linear-gradient(90deg, rgba(6,182,212,0.25), #06b6d4, rgba(56,189,248,0.85))'
                  : 'linear-gradient(90deg, rgba(0,208,132,0.25), #00d084, rgba(46,240,165,0.85))',
        }}
      />

      {/* Left: DeepSeek AI Connected Brand Title + Optional Extreme Climax Badge */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span
          aria-hidden="true"
          className={`h-3 w-3 shrink-0 rounded-full bg-[#38bdf8] ${
            isChroma ? '' : 'animate-pulse shadow-[0_0_12px_rgba(56,189,248,0.95)]'
          }`}
        />
        <h1 className="truncate text-[34px] leading-none font-black tracking-tight text-white">
          {STAGE_HEADER_BRAND_LABEL}
        </h1>
        {climaxBadge && (
          <span
            className={`shrink-0 rounded-lg border px-2.5 py-1 text-[18px] leading-none font-black tracking-wide ${climaxBadge.cls}`}
          >
            {climaxBadge.text}
          </span>
        )}
      </div>

      {/* Center: Arcade Energy Score + Subtle Energy Tag + Signed Energy Delta Pill */}
      <div className="flex shrink-0 items-center gap-2.5">
        <div className="flex items-baseline gap-1.5">
          <span
            className={`num-tabular text-[44px] leading-none font-black tracking-tight ${
              isChroma ? '' : 'drop-shadow-[0_0_16px_rgba(0,0,0,0.65)]'
            } ${
              isLimitUp
                ? 'text-[#ff5263]'
                : isLimitDown
                  ? isChroma
                    ? 'text-[#67e8f9]'
                    : 'text-[#2ef0a5]'
                  : isUp
                    ? 'text-[#ff3b4e]'
                    : isChroma
                      ? 'text-[#67e8f9]'
                      : 'text-[#00d084]'
            }`}
          >
            {formattedEnergy}
          </span>
          <span className="text-[17px] leading-none font-black tracking-wide text-slate-300">
            能量
          </span>
        </div>

        <span
          className={`num-tabular relative inline-flex items-center gap-1 overflow-hidden rounded-xl px-3 py-1.5 text-[28px] leading-none font-black ${
            isChroma ? '' : 'shadow-lg'
          } ${
            isUp
              ? 'border border-[#ff3b4e]/75 bg-[#ff3b4e]/25 text-[#ff8a96]'
              : isChroma
                ? 'border border-[#06b6d4]/85 bg-[#06b6d4]/25 text-[#67e8f9]'
                : 'border border-[#00d084]/75 bg-[#00d084]/25 text-[#34f5ae]'
          }`}
        >
          {!isChroma && (
            <span className="anim-shimmer pointer-events-none absolute inset-y-0 w-10 bg-gradient-to-r from-transparent via-white/20 to-transparent" />
          )}
          {isUp ? (
            <Flame className="h-5 w-5 shrink-0" />
          ) : (
            <Zap className="h-5 w-5 shrink-0" />
          )}
          <span className="relative">{formattedDelta}</span>
        </span>
      </div>

      {/* Right: Unified 15:00 Active Round Countdown Box + Full-Round Progress Bar */}
      <div
        className={`flex w-[152px] shrink-0 flex-col items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 ${
          isUrgent
            ? 'animate-pulse border-[#ff3b4e]/90 bg-[#3a0b15]/90'
            : isPreOpen
              ? 'border-amber-400/75 bg-slate-950/88'
              : isClosing
                ? 'border-amber-400/70 bg-slate-950/85'
                : 'border-slate-700/75 bg-slate-950/80'
        }`}
      >
        <div className="flex items-center justify-center gap-1.5">
          {isPreOpen && !snapshot.paused && (
            <span className="shrink-0 rounded bg-amber-400/22 px-1.5 py-0.5 text-[15px] leading-none font-black tracking-wide text-[#ffd166] ring-1 ring-amber-400/55">
              预热
            </span>
          )}
          <span
            className={`num-tabular leading-none font-black tracking-wider ${
              isPreOpen && !snapshot.paused ? 'text-[25px]' : 'text-[28px]'
            } ${
              snapshot.paused
                ? 'text-amber-300'
                : isUrgent
                  ? 'text-[#ff5263]'
                  : isPreOpen
                    ? 'text-[#fef08a]'
                    : 'text-white'
            }`}
          >
            {snapshot.paused ? '暂停' : formatCountdown(countdown.remainingSec)}
          </span>
        </div>

        <div className="relative h-2 w-full overflow-hidden rounded-full bg-slate-800/95">
          <div
            className="relative h-full overflow-hidden rounded-full transition-all duration-300"
            style={{
              width: `${Math.max(4, progressPct)}%`,
              background: isUrgent
                ? 'linear-gradient(90deg, #ff1e38, #ff5c6c)'
                : isPreOpen
                  ? 'linear-gradient(90deg, #f59e0b, #ffd166)'
                  : isClosing
                    ? 'linear-gradient(90deg, #ff3b4e, #ffd166)'
                    : 'linear-gradient(90deg, #38bdf8, #818cf8)',
              boxShadow: isChroma
                ? undefined
                : isUrgent || isClosing
                  ? '0 0 10px rgba(255, 59, 78, 0.9)'
                  : isPreOpen
                    ? '0 0 10px rgba(255, 209, 102, 0.75)'
                    : '0 0 10px rgba(56, 189, 248, 0.75)',
            }}
          >
            {!isChroma && (
              <div className="anim-shimmer-fast absolute inset-y-0 w-8 bg-gradient-to-r from-transparent via-white/45 to-transparent" />
            )}
          </div>
        </div>
      </div>

      {/* Integrated Zero-Height-Jump Extreme Ceiling / Floor Seal Bar along bottom rim */}
      {(isLimitUp || isLimitDown) && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[4px] bg-slate-950/80">
          <div
            className="h-full transition-all duration-300"
            style={{
              width: `${Math.max(6, Math.min(100, limitStatus.sealStrength))}%`,
              background: isLimitUp
                ? 'linear-gradient(90deg, #ff3b4e, #ffd166)'
                : `linear-gradient(90deg, ${bearHex}, ${isChroma ? '#38bdf8' : '#2ef0a5'})`,
            }}
          />
        </div>
      )}
    </header>
  );
}

function areStockHeaderPropsEqual(prev: StockHeaderProps, next: StockHeaderProps): boolean {
  if (prev.bg !== next.bg) return false;
  const a = prev.snapshot;
  const b = next.snapshot;
  if (a === b) return true;
  return (
    a.currentPrice === b.currentPrice &&
    a.changeAmount === b.changeAmount &&
    a.changePct === b.changePct &&
    a.phase === b.phase &&
    a.paused === b.paused &&
    Math.ceil(a.phaseRemainingSec) === Math.ceil(b.phaseRemainingSec) &&
    Math.round(a.phaseRemainingSec * 4) === Math.round(b.phaseRemainingSec * 4) &&
    a.limitStatus.state === b.limitStatus.state &&
    a.limitStatus.isFloorToCeiling === b.limitStatus.isFloorToCeiling &&
    a.limitStatus.isCeilingToFloor === b.limitStatus.isCeilingToFloor &&
    a.limitStatus.sealStrength === b.limitStatus.sealStrength
  );
}

export const StockHeader = memo(StockHeaderImpl, areStockHeaderPropsEqual);
