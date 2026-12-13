import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  Crown,
  Flame,
  Mountain,
  Sparkles,
  Swords,
  Trophy,
  Vote,
  Zap,
} from 'lucide-react';
import {
  sanitizeDisplayName,
  type GameStateSnapshot,
  type LeaderboardEntry,
  type RoundSettlementSummary,
  type StageBgMode,
} from '@livestock/shared';
import { isDocumentHidden } from '../canvasPerfKit';
import {
  formatCompactScore,
  formatCountdown,
  formatPoints,
  truncateName,
} from '../formatters';
import {
  SETTLEMENT_CINEMA_COPY,
  SETTLEMENT_REVEAL_TIMING_MS,
  collectDueSettlementCues,
  computeSettlementRevealState,
  createSettlementCelebrationState,
  getRevealTransitionStyle,
  interpolateOdometerPoints,
  renderSettlementCelebration,
  resizeSettlementCelebration,
  resolveWinnerHaulBadge,
  selectCelebratedWinners,
  stepSettlementCelebration,
  type SettlementCinemaCue,
  type SettlementRevealState,
} from './settlementCinema';

export type { SettlementCinemaCue } from './settlementCinema';

export interface SettlementOverlayProps {
  snapshot: GameStateSnapshot;
  bg?: StageBgMode;
  onCinemaCue?: (cue: SettlementCinemaCue) => void;
}

const SPECIAL_LABELS: Record<string, { label: string; color: string; chromaColor: string }> = {
  FLOOR_TO_CEILING: {
    label: '⚡ 传说深V逆转达成',
    color: 'from-amber-400 to-rose-500',
    chromaColor: 'from-amber-400 to-rose-500',
  },
  CEILING_TO_FLOOR: {
    label: '🌪️ 极限过山车反转',
    color: 'from-emerald-400 to-cyan-400',
    chromaColor: 'from-[#06b6d4] to-[#38bdf8]',
  },
  LIMIT_UP_CLOSE: {
    label: '🚀 冲顶满格终局',
    color: 'from-rose-500 to-amber-400',
    chromaColor: 'from-rose-500 to-amber-400',
  },
  LIMIT_DOWN_CLOSE: {
    label: '⚡ 触底满格终局',
    color: 'from-emerald-400 to-teal-300',
    chromaColor: 'from-[#06b6d4] to-[#22d3ee]',
  },
};

function isSafeAvatarUrl(url?: string): url is string {
  if (!url) return false;
  return url.startsWith('https://') || url.startsWith('http://') || url.startsWith('/');
}

function getSafeNickname(raw: string, maxChars: number): string {
  return truncateName(sanitizeDisplayName(raw), maxChars);
}

function getInitialChar(raw: string): string {
  const clean = sanitizeDisplayName(raw);
  const chars = Array.from(clean);
  return chars[0] ?? '冠';
}

/**
 * 9:16 Douyin Mobile Vertical Settlement Cinema Overlay.
 * Centered cleanly across the full 988px safe zone (`pl-[46px] pr-[46px]`, `max-w-[988px]`)
 * with low-bitrate-proof 14px+ labels and strict OBS chroma-key safety.
 */
export function SettlementOverlay({
  snapshot,
  bg = 'dark',
  onCinemaCue,
}: SettlementOverlayProps) {
  const s = snapshot.settlement;
  if (snapshot.phase !== 'SETTLEMENT' || !s) return null;

  return (
    <SettlementCinemaStage
      key={s.roundId}
      snapshot={snapshot}
      settlement={s}
      bg={bg}
      onCinemaCue={onCinemaCue}
    />
  );
}

interface SettlementCinemaStageProps {
  snapshot: GameStateSnapshot;
  settlement: RoundSettlementSummary;
  bg: StageBgMode;
  onCinemaCue?: (cue: SettlementCinemaCue) => void;
}

function SettlementCinemaStage({
  snapshot,
  settlement: s,
  bg,
  onCinemaCue,
}: SettlementCinemaStageProps) {
  const isChroma = bg === 'chroma';
  const isTransparent = bg === 'transparent';

  // In SSR / static markup, render the complete settled state so every winner score & badge is visible
  const [reveal, setReveal] = useState<SettlementRevealState>(() =>
    computeSettlementRevealState(
      typeof window === 'undefined' ? SETTLEMENT_REVEAL_TIMING_MS.completeMs : 0
    )
  );

  const stageCardRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cueCallbackRef = useRef<SettlementOverlayProps['onCinemaCue']>(onCinemaCue);
  cueCallbackRef.current = onCinemaCue;
  const hasPodiumRef = useRef<boolean>(s.topTraders.length > 0);
  hasPodiumRef.current = s.topTraders.length > 0;

  // Monotonic choreographed reveal timeline + live Canvas2D celebration loop
  useEffect(() => {
    let rafId = 0;
    let disposed = false;
    const mountAt = performance.now();
    let prevFrameAt = mountAt;
    let lastCueElapsedMs = -1;
    let lastReactSyncAt = -100;
    let odometersDone = false;

    const emitDueCues = (elapsedMs: number) => {
      const cues = collectDueSettlementCues(
        lastCueElapsedMs,
        elapsedMs,
        hasPodiumRef.current
      );
      lastCueElapsedMs = elapsedMs;
      const cb = cueCallbackRef.current;
      if (cb && cues.length > 0) {
        for (const cue of cues) {
          cb(cue);
        }
      }
    };

    // Fire opening Stage 0 fanfare immediately on mount
    emitDueCues(0);
    setReveal(computeSettlementRevealState(0));

    const canvas = canvasRef.current;
    const cardEl = stageCardRef.current;
    let ctx: CanvasRenderingContext2D | null = null;
    if (canvas) {
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
    }

    const readDims = () => {
      const w = cardEl?.clientWidth || canvas?.clientWidth || 988;
      const h = cardEl?.clientHeight || canvas?.clientHeight || 1080;
      return { width: Math.max(320, w), height: Math.max(420, h) };
    };

    const initialDims = readDims();
    const sim = createSettlementCelebrationState(
      initialDims.width,
      initialDims.height,
      s.winningCamp,
      isChroma
    );

    const syncCanvasBacking = () => {
      if (!canvas || !ctx) return;
      const dims = readDims();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(dims.width * dpr);
      const targetH = Math.round(dims.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      resizeSettlementCelebration(sim, dims.width, dims.height);
    };

    syncCanvasBacking();

    let ro: ResizeObserver | null = null;
    if (cardEl && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncCanvasBacking);
      ro.observe(cardEl);
    }

    const tick = (now: number) => {
      if (disposed) return;

      if (isDocumentHidden()) {
        prevFrameAt = now;
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      const elapsedMs = Math.max(0, now - mountAt);
      const dtSec = Math.max(0, Math.min(0.05, (now - prevFrameAt) / 1000));
      prevFrameAt = now;

      emitDueCues(elapsedMs);

      // Update React reveal & odometer numbers cleanly until settled, then 0 React re-renders!
      if (!odometersDone) {
        const nextReveal = computeSettlementRevealState(elapsedMs);
        if (nextReveal.odometersComplete || now - lastReactSyncAt >= 28) {
          lastReactSyncAt = now;
          setReveal(nextReveal);
          if (nextReveal.odometersComplete) {
            odometersDone = true;
          }
        }
      }

      if (ctx) {
        stepSettlementCelebration(sim, dtSec, elapsedMs);
        renderSettlementCelebration(ctx, sim);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [s.roundId, s.winningCamp, isChroma]);

  const rawEnergyDelta = Number.isFinite(s.closePrice - s.openPrice)
    ? s.closePrice - s.openPrice
    : 0;
  const energyDelta = Math.abs(rawEnergyDelta) < 0.05 ? 0 : rawEnergyDelta;
  const isUp = energyDelta >= 0;
  const downTextCls = isChroma ? 'text-[#67e8f9]' : 'text-[#2ef0a5]';

  const top1: LeaderboardEntry | undefined = s.topTraders[0];
  const top2: LeaderboardEntry | undefined = s.topTraders[1];
  const top3: LeaderboardEntry | undefined = s.topTraders[2];

  const winnersSelection = useMemo(
    () => selectCelebratedWinners(s.topTraders, 5),
    [s.topTraders]
  );

  const voteOptions =
    snapshot.nextStockCandidates.length > 0
      ? snapshot.nextStockCandidates
      : s.nextStockCandidates;
  const totalVotes = Math.max(
    1,
    voteOptions.reduce((sum, opt) => sum + opt.votes, 0)
  );
  const maxVotes = Math.max(0, ...voteOptions.map((o) => o.votes));
  const specialInfo = s.specialAchievement ? SPECIAL_LABELS[s.specialAchievement] : null;

  const bothNegative = s.bullCampPnl < 0 && s.bearCampPnl < 0;
  const campBadgeText =
    s.winningCamp === 'DRAW'
      ? bothNegative
        ? SETTLEMENT_CINEMA_COPY.campDrawTug
        : SETTLEMENT_CINEMA_COPY.campDrawEven
      : bothNegative
        ? s.winningCamp === 'BULL'
          ? SETTLEMENT_CINEMA_COPY.campBullEdge
          : SETTLEMENT_CINEMA_COPY.campBearEdge
        : s.winningCamp === 'BULL'
          ? SETTLEMENT_CINEMA_COPY.campBullWin
          : SETTLEMENT_CINEMA_COPY.campBearWin;

  const campBadgeCls =
    s.winningCamp === 'DRAW'
      ? 'bg-slate-700 text-slate-100 border border-slate-500/60'
      : bothNegative
        ? isChroma
          ? 'bg-[#3b290a] text-[#fde68a] border border-[#f59e0b]'
          : 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/50'
        : s.winningCamp === 'BULL'
          ? 'bg-[#ff3b4e] text-white'
          : isChroma
            ? 'bg-[#06b6d4] text-slate-950'
            : 'bg-[#00d084] text-slate-950';

  // Camp score battle swing bar share
  const bullMag = Math.max(0, s.bullCampPnl);
  const bearMag = Math.max(0, s.bearCampPnl);
  const campTotalMag = bullMag + bearMag;
  const bullBarPct =
    campTotalMag > 0
      ? Math.max(12, Math.min(88, Math.round((bullMag / campTotalMag) * 100)))
      : 50;

  // In chroma/transparent modes, never draw semi-transparent dark scrim over #00FF00 or alpha=0
  const overlayBgCls =
    isChroma || isTransparent ? 'bg-transparent' : 'bg-[#050814]/86 backdrop-blur-md';

  const cardSurfaceCls = isChroma
    ? 'border-2 border-[#ffd166] bg-[#0d1426] shadow-none'
    : 'border border-amber-400/60 bg-gradient-to-b from-[#111936]/96 via-[#0b1024]/96 to-[#070b17]/98 shadow-[0_0_72px_rgba(255,209,102,0.28)]';

  const battleStripCls = isChroma
    ? 'border border-amber-400/55 bg-[#121a30]'
    : 'border border-amber-400/30 bg-slate-950/62';

  const winnersWallSurfaceCls = isChroma
    ? 'border-2 border-[#f59e0b] bg-[#14192d]'
    : 'border border-amber-400/45 bg-gradient-to-r from-amber-950/42 via-slate-900/78 to-rose-950/38';

  const subCardBlueCls = isChroma
    ? 'border border-sky-400/65 bg-[#101c34]'
    : 'border border-sky-400/30 bg-sky-950/42';
  const subCardSlateCls = isChroma
    ? 'border border-slate-600 bg-[#121a2f]'
    : 'border border-slate-600/45 bg-slate-900/76';
  const subCardAmberCls = isChroma
    ? 'border border-amber-400/60 bg-[#1b1714]'
    : 'border border-amber-400/32 bg-amber-950/32';
  const voteBoxCls = isChroma
    ? 'border border-sky-400/60 bg-[#0b1222]'
    : 'border border-sky-400/32 bg-slate-950/78';

  const bestSniperPositive = (s.bestSniper?.tradeRoi ?? 0) >= 0;

  return (
    <div
      data-settlement-overlay="true"
      data-settlement-bg={bg}
      data-settlement-stage={reveal.stage}
      className={`anim-banner-in absolute inset-0 z-50 flex items-center justify-center py-3 pl-[46px] pr-[46px] ${overlayBgCls}`}
    >
      <div
        ref={stageCardRef}
        className={`relative flex w-full max-w-[988px] flex-col gap-3 overflow-hidden rounded-3xl p-4 ${cardSurfaceCls}`}
      >
        {/* Live Canvas2D Celebration Layer strictly behind podium cards & centered across full 988px safe zone */}
        <canvas
          ref={canvasRef}
          data-settlement-celebration-canvas="true"
          className="pointer-events-none absolute inset-0 z-0 h-full w-full"
          aria-hidden="true"
        />

        {/* Top Golden Rim */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-1.5"
          style={{
            background: isChroma
              ? 'linear-gradient(90deg, #ff3b4e, #ffd166, #06b6d4)'
              : 'linear-gradient(90deg, #ff3b4e, #ffd166, #00d084)',
          }}
        />

        {/* Stage 0 (0ms): Victory Header Banner + Winning Camp Badge + Camp Battle Summary */}
        <div
          data-settlement-section="header"
          className="relative z-10 flex flex-col gap-2.5"
          style={getRevealTransitionStyle(reveal.headerVisible, 'SLAM')}
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-3.5">
              <div
                className={`relative flex h-13 w-13 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-gradient-to-br from-[#fef08a] via-[#ffd166] to-[#f59e0b] text-slate-950 ${
                  isChroma ? '' : 'anim-float shadow-lg shadow-amber-500/40'
                }`}
              >
                {!isChroma && (
                  <span className="anim-shimmer-fast pointer-events-none absolute inset-y-0 w-8 bg-gradient-to-r from-transparent via-white/55 to-transparent" />
                )}
                <Trophy className="relative h-7 w-7" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`relative inline-flex items-center overflow-hidden rounded-full px-2.5 py-0.5 text-[14.5px] font-black tracking-wide ${
                      isChroma
                        ? 'border border-[#ffd166] bg-[#3b290a] text-[#fef08a]'
                        : 'bg-gradient-to-r from-[#ffd166] to-[#f59e0b] text-slate-950 shadow-sm shadow-amber-400/35'
                    }`}
                  >
                    {!isChroma && (
                      <span className="anim-shimmer-fast pointer-events-none absolute inset-y-0 w-10 bg-gradient-to-r from-transparent via-white/50 to-transparent" />
                    )}
                    <span className="relative">{SETTLEMENT_CINEMA_COPY.harvestKicker}</span>
                  </span>
                  <span className="text-[15px] font-black tracking-wider text-amber-200">
                    第 {s.roundId} 局 · {SETTLEMENT_CINEMA_COPY.ceremonySubtitle}
                  </span>
                  <span
                    className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[14.5px] font-black ${campBadgeCls}`}
                  >
                    {campBadgeText}
                  </span>
                  {specialInfo && (
                    <span
                      className={`rounded-full bg-gradient-to-r px-2.5 py-0.5 text-[14.5px] font-black text-slate-950 ${
                        isChroma ? specialInfo.chromaColor : specialInfo.color
                      }`}
                    >
                      {specialInfo.label}
                    </span>
                  )}
                </div>
                <h2 className="mt-0.5 truncate text-[26px] leading-snug font-black tracking-tight text-white">
                  {s.stock.name} ({s.stock.code}) · 终局能量{' '}
                  <span className={`num-tabular ${isUp ? 'text-[#ff5263]' : downTextCls}`}>
                    {s.closePrice.toFixed(1)} ({energyDelta >= 0 ? '+' : ''}
                    {energyDelta.toFixed(1)})
                  </span>
                </h2>
              </div>
            </div>

            <div
              className={`flex shrink-0 items-center gap-2.5 rounded-xl border border-amber-400/50 px-3.5 py-2 ${
                isChroma ? 'bg-[#241b09]' : 'bg-amber-500/16'
              }`}
            >
              <span className="text-[15px] font-bold text-amber-200">
                {SETTLEMENT_CINEMA_COPY.countdownLabel}
              </span>
              <span className="num-tabular text-[28px] leading-none font-black text-[#ffd166]">
                {formatCountdown(snapshot.phaseRemainingSec)}
              </span>
            </div>
          </div>

          {/* Camp Score Battle Swing & Round Harvest Summary Bar */}
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2 ${battleStripCls}`}
          >
            <div className="flex items-center gap-2 text-[15px] font-black">
              <span className="text-rose-300">
                买涨{' '}
                <span className="num-tabular text-white">
                  {formatPoints(s.bullCampPnl, true)}
                </span>
              </span>
              <div className="flex h-2.5 w-32 overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full bg-[#ff3b4e]"
                  style={{ width: `${bullBarPct}%` }}
                />
                <div
                  className={`h-full flex-1 ${isChroma ? 'bg-[#06b6d4]' : 'bg-[#00d084]'}`}
                />
              </div>
              <span className={downTextCls}>
                买跌{' '}
                <span className="num-tabular text-white">
                  {formatPoints(s.bearCampPnl, true)}
                </span>
              </span>
            </div>

            {winnersSelection.positiveCount > 0 ? (
              <div className="inline-flex items-center gap-1.5 text-[15px] font-black text-[#ffd166]">
                <Flame className="h-4 w-4 shrink-0 text-[#fb923c]" />
                <span>
                  共 <span className="num-tabular text-white">{winnersSelection.positiveCount}</span> 位榜单选手满载而归 · 合计狂揽{' '}
                  <span className="num-tabular text-[#fef08a]">
                    {formatPoints(
                      interpolateOdometerPoints(
                        winnersSelection.totalPositiveHaul,
                        reveal.headerHaulOdometer
                      ),
                      true
                    )}
                  </span>
                </span>
              </div>
            ) : (
              <div className="inline-flex items-center gap-1.5 text-[14.5px] font-bold text-slate-300">
                <Sparkles className="h-4 w-4 text-[#ffd166]" />
                <span>红绿激战收官 · 下局主题地图蓄势待发</span>
              </div>
            )}
          </div>
        </div>

        {/* Stages 1 & 2: Choreographed Championship Podium (220ms: #2 & #3, 520ms: #1 MVP Center Spotlight) */}
        <div className="relative z-10">
          {s.topTraders.length === 0 ? (
            <div
              style={getRevealTransitionStyle(reveal.podium23Visible, 'SPRING')}
              className={`flex flex-col items-center justify-center gap-2 rounded-2xl border px-6 py-8 text-center ${
                isChroma
                  ? 'border-2 border-[#ffd166] bg-[#1e180d]'
                  : 'border-[#ffd166]/80 bg-gradient-to-r from-rose-950/60 via-amber-900/40 to-sky-950/60 shadow-[0_0_32px_rgba(255,209,102,0.22)]'
              }`}
            >
              <div className="flex items-center gap-2 text-[15px] font-black tracking-widest text-[#ffd166]">
                <Crown className="h-5 w-5 shrink-0 text-[#ffd166]" />
                <span>{SETTLEMENT_CINEMA_COPY.emptyPodiumTitle}</span>
              </div>
              <div className="text-[20px] leading-snug font-black tracking-wide text-white">
                {SETTLEMENT_CINEMA_COPY.emptyPodiumCta}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-3 items-end gap-3.5 pt-2">
              <div
                data-settlement-podium-rank="2"
                style={getRevealTransitionStyle(reveal.podium23Visible, 'SPRING')}
              >
                <PodiumCard
                  entry={top2}
                  rank={2}
                  isChroma={isChroma}
                  odometerProgress={reveal.podium23Odometer}
                />
              </div>

              <div
                data-settlement-podium-rank="1"
                style={getRevealTransitionStyle(reveal.mvpVisible, 'SPRING')}
              >
                <PodiumCard
                  entry={top1}
                  rank={1}
                  isChroma={isChroma}
                  odometerProgress={reveal.mvpOdometer}
                />
              </div>

              <div
                data-settlement-podium-rank="3"
                style={getRevealTransitionStyle(reveal.podium23Visible, 'SPRING')}
              >
                <PodiumCard
                  entry={top3}
                  rank={3}
                  isChroma={isChroma}
                  odometerProgress={reveal.podium23Odometer}
                />
              </div>
            </div>
          )}
        </div>

        {/* Stage 3 (860ms): 「🎉 满载而归榜 · 本局大丰收赢家墙 (Winners Showcase Strip)」 */}
        <div
          data-settlement-section="winners-wall"
          data-winners-mode={winnersSelection.mode}
          style={getRevealTransitionStyle(reveal.winnersWallVisible, 'SLIDE')}
          className={`relative z-10 overflow-hidden rounded-2xl px-4 py-3 ${winnersWallSurfaceCls}`}
        >
          {!isChroma && winnersSelection.chips.length > 0 && (
            <span className="anim-shimmer pointer-events-none absolute inset-y-0 w-24 bg-gradient-to-r from-transparent via-amber-200/14 to-transparent" />
          )}

          <div className="relative mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[16px] font-black tracking-wide text-[#ffd166]">
              <span>{SETTLEMENT_CINEMA_COPY.winnersWallTitle}</span>
            </span>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[14px] font-black ${
                isChroma
                  ? 'border border-amber-400/65 bg-[#291f0b] text-[#fde68a]'
                  : 'bg-amber-400/18 text-amber-200'
              }`}
            >
              {winnersSelection.mode === 'EXTENDED'
                ? SETTLEMENT_CINEMA_COPY.winnersWallExtendedTag
                : winnersSelection.mode === 'PODIUM_FALLBACK'
                  ? SETTLEMENT_CINEMA_COPY.winnersWallFallbackTag
                  : '🔥 蓄力冲榜中'}
            </span>
          </div>

          {winnersSelection.chips.length > 0 ? (
            <div className="relative flex flex-wrap items-stretch gap-2">
              {winnersSelection.chips.map((winner) => (
                <WinnerShowcaseChip
                  key={`${winner.rank}-${winner.userId}`}
                  entry={winner}
                  isChroma={isChroma}
                  odometerProgress={reveal.winnersWallOdometer}
                />
              ))}
            </div>
          ) : (
            <div className="relative flex items-center justify-center rounded-xl border border-dashed border-amber-400/40 bg-slate-950/45 py-2.5 text-[15px] font-black text-amber-200">
              {SETTLEMENT_CINEMA_COPY.winnersWallEmptyCta}
            </div>
          )}
        </div>

        {/* Stage 4 (1150ms): Special Honors Row + Live 3-Track Next-Round Meme Voting Box */}
        <div
          data-settlement-section="honors-vote"
          style={getRevealTransitionStyle(reveal.honorsVoteVisible, 'SLIDE')}
          className="relative z-10 flex flex-col gap-3"
        >
          {/* Special Honors Row: 最佳选手, 黄袍外卖王, 红绿阵营战绩 */}
          <div className="grid grid-cols-3 gap-3">
            {/* Best Sniper */}
            <div className={`rounded-2xl p-3.5 ${subCardBlueCls}`}>
              <div className="mb-1 flex items-center gap-1.5 text-[15px] font-black text-sky-300">
                <Zap className="h-4 w-4 shrink-0 text-[#ffd166]" />
                {SETTLEMENT_CINEMA_COPY.bestSniperTitle}
              </div>
              {s.bestSniper ? (
                <>
                  <div className="truncate text-[18px] font-black text-white">
                    {getSafeNickname(s.bestSniper.nickname, 8)}
                  </div>
                  <div
                    className={`num-tabular mt-0.5 text-[15px] font-bold ${
                      bestSniperPositive ? 'text-[#ff6272]' : downTextCls
                    }`}
                  >
                    高光斩获 {formatPoints(s.bestSniper.profit, true)}
                  </div>
                </>
              ) : (
                <div className="text-[14px] text-slate-400">
                  {SETTLEMENT_CINEMA_COPY.bestSniperEmpty}
                </div>
              )}
            </div>

            {/* Mountain Wind King */}
            <div className={`rounded-2xl p-3.5 ${subCardSlateCls}`}>
              <div className="mb-1 flex items-center gap-1.5 text-[15px] font-black text-sky-200">
                <Mountain className="h-4 w-4 shrink-0 text-sky-400" />
                {SETTLEMENT_CINEMA_COPY.rooftopKingTitle}
              </div>
              {s.rooftopKing ? (
                <>
                  <div className="truncate text-[18px] font-black text-white">
                    {getSafeNickname(s.rooftopKing.nickname, 8)}
                  </div>
                  <div className="num-tabular mt-0.5 text-[14.5px] font-bold text-sky-300">
                    黄袍加身 {s.rooftopKing.liquidations} 次 · 全场送外卖 {s.totalLiquidations} 人次
                  </div>
                </>
              ) : (
                <div className={`text-[14px] ${downTextCls}`}>
                  {SETTLEMENT_CINEMA_COPY.rooftopKingSafe}
                </div>
              )}
            </div>

            {/* Red vs Green Camp Verdict */}
            <div className={`rounded-2xl p-3.5 ${subCardAmberCls}`}>
              <div className="mb-1 flex items-center justify-between gap-1 text-[15px] font-black">
                <span className="inline-flex shrink-0 items-center gap-1 text-amber-300">
                  <Swords className="h-4 w-4 shrink-0" />
                  {SETTLEMENT_CINEMA_COPY.campVerdictTitle}
                </span>
                <span
                  className={`truncate rounded px-2 py-0.5 text-[14px] font-black ${campBadgeCls}`}
                >
                  {campBadgeText}
                </span>
              </div>
              <div className="mt-1 flex flex-col gap-0.5 text-[15px] font-bold">
                <div className="flex justify-between">
                  <span className="text-rose-300">{SETTLEMENT_CINEMA_COPY.bullCampLabel}</span>
                  <span className="num-tabular text-white">
                    {formatPoints(s.bullCampPnl, true)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className={downTextCls}>
                    {SETTLEMENT_CINEMA_COPY.bearCampLabel}
                  </span>
                  <span className="num-tabular text-white">
                    {formatPoints(s.bearCampPnl, true)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Live 3-Track Next-Round Theme Map Voting Cards */}
          <div className={`rounded-2xl p-3.5 ${voteBoxCls}`}>
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-[16.5px] font-black text-white">
                <Vote className="h-5 w-5 shrink-0 text-[#ffd166]" />
                发弹幕扣 <span className="text-[#ffd166]">【1 / 2 / 3】</span> 或{' '}
                <span className="text-sky-300">【选1 / 选2 / 选3】</span> 投下局主题地图!
              </span>
              <span className="num-tabular shrink-0 text-[15px] font-bold text-slate-300">
                {SETTLEMENT_CINEMA_COPY.voteTotalPrefix}{' '}
                {voteOptions.reduce((sum, o) => sum + o.votes, 0)}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-3">
              {voteOptions.map((opt, idx) => {
                const pct = Math.round((opt.votes / totalVotes) * 100);
                const isLeading = opt.votes > 0 && opt.votes === maxVotes;
                const voteNum = idx + 1;
                return (
                  <div
                    key={opt.stock.code}
                    className={`relative overflow-hidden rounded-xl border p-3 transition ${
                      isLeading
                        ? isChroma
                          ? 'border-2 border-[#ffd166] bg-[#1f180b]'
                          : 'border-[#ffd166] bg-amber-500/14 shadow-[0_0_20px_rgba(255,209,102,0.25)]'
                        : isChroma
                          ? 'border-slate-600 bg-[#121a2f]'
                          : 'border-slate-700/70 bg-slate-900/75'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-2">
                        <span
                          className={`num-tabular flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-full text-[17px] font-black ${
                            isLeading
                              ? 'bg-gradient-to-b from-[#fef08a] to-[#f59e0b] text-slate-950 ring-2 ring-[#ffd166]/60'
                              : 'border border-sky-400/60 bg-sky-500/20 text-sky-200'
                          }`}
                        >
                          {voteNum}
                        </span>
                        <span
                          className={`text-[14.5px] font-black ${
                            isLeading ? 'text-[#ffd166]' : 'text-sky-200'
                          }`}
                        >
                          扣 {voteNum} / 选{voteNum}
                        </span>
                      </div>

                      {isLeading && (
                        <span className="shrink-0 rounded-full bg-gradient-to-r from-[#ff3b4e] to-[#f59e0b] px-2.5 py-0.5 text-[14px] font-black text-white">
                          {SETTLEMENT_CINEMA_COPY.voteLeadingPill}
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 truncate text-[18px] font-black text-white">
                      {opt.stock.name}
                    </div>
                    <div className="truncate text-[14px] text-slate-300">
                      {opt.stock.code} · {opt.stock.sector}
                    </div>

                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${Math.max(4, pct)}%`,
                          background: isLeading
                            ? 'linear-gradient(90deg, #ff3b4e, #ffd166)'
                            : 'linear-gradient(90deg, #38bdf8, #818cf8)',
                        }}
                      />
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[14.5px] font-bold">
                      <span className="num-tabular text-slate-300">{opt.votes} 票</span>
                      <span className="num-tabular font-black text-[#ffd166]">{pct}%</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function WinnerAvatar({
  entry,
  rank,
  size,
  isChroma,
}: {
  entry: LeaderboardEntry;
  rank: number;
  size: 'hero' | 'podium' | 'chip';
  isChroma: boolean;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const canUseImage =
    isSafeAvatarUrl(entry.avatarUrl) && failedSrc !== entry.avatarUrl;

  const sizeCls =
    size === 'hero'
      ? 'h-[72px] w-[72px]'
      : size === 'podium'
        ? 'h-[54px] w-[54px]'
        : 'h-6 w-6';

  const ringCls =
    rank === 1
      ? isChroma
        ? 'border-[3px] border-[#ffd166] bg-[#2a1f09]'
        : 'border-[3px] border-[#ffd166] bg-gradient-to-br from-amber-500/40 to-rose-600/40 shadow-[0_0_24px_rgba(255,209,102,0.65)]'
      : rank === 2
        ? 'border-2 border-slate-300 bg-gradient-to-br from-slate-600 to-slate-800'
        : rank === 3
          ? 'border-2 border-amber-600 bg-gradient-to-br from-amber-700 to-slate-900'
          : !entry.isBot
            ? 'border border-sky-300 bg-gradient-to-br from-sky-600 to-indigo-900'
            : 'border border-amber-400/70 bg-gradient-to-br from-amber-600 to-rose-900';

  const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : null;
  const fallbackText = getInitialChar(entry.nickname);

  return (
    <div className="relative inline-flex shrink-0 items-center justify-center">
      {size === 'hero' && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute -inset-2 rounded-full ${
            isChroma
              ? 'border-2 border-[#f59e0b]'
              : 'anim-podium-glow border-2 border-[#ffd166]/80'
          }`}
        />
      )}
      <div
        className={`relative flex items-center justify-center overflow-hidden rounded-full ${sizeCls} ${ringCls}`}
      >
        {canUseImage ? (
          <img
            src={entry.avatarUrl}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setFailedSrc(entry.avatarUrl ?? null)}
            className="h-full w-full object-cover"
          />
        ) : (
          <span
            className={`font-black text-white ${
              size === 'hero'
                ? 'text-[26px]'
                : size === 'podium'
                  ? 'text-[20px]'
                  : 'text-[14px]'
            }`}
          >
            {fallbackText}
          </span>
        )}
      </div>
      {medal && size !== 'chip' && (
        <span
          className={`pointer-events-none absolute -right-1.5 -bottom-1 flex items-center justify-center rounded-full border border-slate-900 bg-slate-950 leading-none ${
            size === 'hero' ? 'h-7 w-7 text-[16px]' : 'h-6 w-6 text-[14px]'
          }`}
        >
          {medal}
        </span>
      )}
    </div>
  );
}

function PodiumCard({
  entry,
  rank,
  isChroma,
  odometerProgress,
}: {
  entry?: LeaderboardEntry;
  rank: 1 | 2 | 3;
  isChroma: boolean;
  odometerProgress: number;
}) {
  const isFirst = rank === 1;
  const title =
    rank === 1
      ? SETTLEMENT_CINEMA_COPY.mvpTitle
      : rank === 2
        ? SETTLEMENT_CINEMA_COPY.runnerUpTitle
        : SETTLEMENT_CINEMA_COPY.thirdPlaceTitle;

  const isWin = (entry?.roundPnl ?? 0) >= 0;
  const downColorCls = isChroma ? 'text-[#67e8f9]' : 'text-[#2ef0a5]';
  const pointsColorCls = isFirst
    ? isWin
      ? 'text-[#ffd166]'
      : downColorCls
    : isWin
      ? 'text-[#ff6b7b]'
      : downColorCls;

  const cardCls = isFirst
    ? isChroma
      ? 'border-2 border-[#ffd166] bg-[#1e180d]'
      : 'border-2 border-[#ffd166] bg-gradient-to-b from-amber-500/30 via-rose-500/14 to-slate-950/92 shadow-[0_0_40px_rgba(255,209,102,0.34)]'
    : rank === 2
      ? isChroma
        ? 'border-2 border-slate-400 bg-[#121a2f]'
        : 'border border-slate-300/55 bg-gradient-to-b from-slate-700/35 via-slate-900/86 to-slate-950/92'
      : isChroma
        ? 'border-2 border-amber-600 bg-[#14192b]'
        : 'border border-amber-600/60 bg-gradient-to-b from-amber-800/30 via-slate-900/84 to-slate-950/92';

  const haulInfo = entry ? resolveWinnerHaulBadge(entry) : null;
  const isRealViewer = Boolean(entry && !entry.isBot);
  const displayedPnl = entry
    ? interpolateOdometerPoints(entry.roundPnl, odometerProgress)
    : 0;
  const finalTotalScore = entry ? Math.round(entry.totalScore ?? entry.equity) : 0;

  return (
    <div
      className={`relative flex flex-col items-center overflow-hidden rounded-2xl text-center ${cardCls} ${
        isFirst ? 'px-4 pt-5 pb-5' : 'px-3.5 pt-4 pb-4'
      }`}
    >
      {/* Golden sheen sweep across MVP card (disabled in chroma mode) */}
      {isFirst && !isChroma && (
        <span className="anim-shimmer-fast pointer-events-none absolute inset-y-0 w-24 bg-gradient-to-r from-transparent via-[#fef08a]/22 to-transparent" />
      )}

      {/* Top Rank Crest Pill */}
      <div
        className={`relative mb-2 inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-[14.5px] font-black tracking-wide ${
          isFirst
            ? isChroma
              ? 'border border-[#ffd166] bg-[#3b290a] text-[#fef08a]'
              : 'bg-gradient-to-r from-[#fef08a] via-[#ffd166] to-[#f59e0b] text-slate-950 shadow-sm shadow-amber-400/40'
            : rank === 2
              ? 'bg-slate-700/85 text-slate-100'
              : 'bg-amber-900/75 text-amber-200'
        }`}
      >
        {!isFirst && (
          <Award
            className={`h-4 w-4 shrink-0 ${
              rank === 2 ? 'text-slate-200' : 'text-amber-400'
            }`}
          />
        )}
        <span>{isFirst ? SETTLEMENT_CINEMA_COPY.mvpCrownPill : title}</span>
      </div>

      {entry && haulInfo ? (
        <>
          {/* Winner Avatar with Halo & Rank Medal */}
          <div className="relative mt-0.5 mb-2">
            <WinnerAvatar
              entry={entry}
              rank={rank}
              size={isFirst ? 'hero' : 'podium'}
              isChroma={isChroma}
            />
          </div>

          {/* Nickname + Distinct Real-Viewer Cyan-Gold Crest */}
          <div
            className={`relative max-w-full truncate font-black text-white ${
              isFirst ? 'text-[23px] leading-tight' : 'text-[19px] leading-tight'
            }`}
          >
            {entry.rankIcon} {getSafeNickname(entry.nickname, 8)}
          </div>

          {isRealViewer && (
            <div
              data-real-viewer-badge="true"
              className={`relative mt-1 inline-flex items-center rounded-full px-2.5 py-0.5 text-[14px] font-black tracking-wide ${
                isChroma
                  ? 'border border-[#38bdf8] bg-[#0b273b] text-[#bae6fd]'
                  : 'border border-cyan-300/75 bg-gradient-to-r from-cyan-500/28 via-sky-500/24 to-amber-400/28 text-[#e0f2fe]'
              }`}
            >
              {isFirst
                ? SETTLEMENT_CINEMA_COPY.realViewerBadgeHero
                : SETTLEMENT_CINEMA_COPY.realViewerBadgeCompact}
            </div>
          )}

          {/* Pulsing Hero Haul Badge (MVP & High Winners) */}
          <div
            className={`relative mt-2 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[14px] font-black ${
              haulInfo.isPositive
                ? isFirst
                  ? isChroma
                    ? 'border border-[#ffd166] bg-[#362308] text-[#fef08a]'
                    : 'anim-cta-pulse bg-gradient-to-r from-[#ff3b4e] via-[#f59e0b] to-[#ffd166] text-slate-950 shadow-sm shadow-amber-500/40'
                  : isChroma
                    ? 'border border-amber-400/65 bg-[#291e0a] text-[#fde68a]'
                    : 'bg-amber-500/22 text-[#fde68a]'
                : 'bg-slate-800/85 text-slate-300'
            }`}
          >
            <span>{haulInfo.label}</span>
            {haulInfo.isPositive && (
              <span>· {haulInfo.haulVerb}</span>
            )}
          </div>

          {/* Giant Live Rolling Earned Virtual Points Odometer */}
          <div
            data-odometer-points={rank}
            className={`num-tabular relative mt-1.5 leading-none font-black tracking-tight ${
              isFirst ? 'text-[38px]' : 'text-[28px]'
            } ${pointsColorCls} ${isFirst && !isChroma ? 'dock-headline-shadow' : ''}`}
          >
            {formatPoints(displayedPnl, true)}
          </div>

          {/* Pure Arcade Score Summary Row (Zero stock % cues) */}
          <div className="relative mt-2 flex flex-wrap items-center justify-center gap-1.5">
            <span
              data-odometer-roi={rank}
              className={`num-tabular rounded-full px-2.5 py-0.5 text-[14.5px] font-black ${
                entry.roundPnl >= 0
                  ? isChroma
                    ? 'border border-[#ff4d62] bg-[#3d111a] text-[#ffd4d9]'
                    : 'bg-rose-500/22 text-[#ff8a96]'
                  : isChroma
                    ? 'border border-[#06b6d4] bg-[#0b2a3e] text-[#67e8f9]'
                    : 'bg-[#00d084]/20 text-[#2ef0a5]'
              }`}
            >
              {entry.roundPnl >= 0 ? '🔥 积分领跑' : '🛡️ 积蓄战力'}
            </span>
            <span className="num-tabular rounded-full bg-white/10 px-2.5 py-0.5 text-[14px] font-bold text-slate-200">
              总分 {formatPoints(finalTotalScore, false, false)}
            </span>
          </div>

          {/* Rank Tier & Optional Fansclub Tag */}
          <div className="relative mt-1.5 flex items-center justify-center gap-1.5 text-[14px] font-semibold text-slate-300">
            <span className="rounded-full bg-white/8 px-2.5 py-0.5">
              {entry.rankTierName}
            </span>
            {entry.fansClubLevel && entry.fansClubLevel > 0 ? (
              <span className="rounded-full bg-rose-500/22 px-2.5 py-0.5 font-bold text-rose-200">
                粉丝团 Lv.{entry.fansClubLevel}
              </span>
            ) : null}
          </div>
        </>
      ) : (
        <div className="py-10 text-[15px] font-semibold text-slate-500">虚位以待</div>
      )}
    </div>
  );
}

function WinnerShowcaseChip({
  entry,
  isChroma,
  odometerProgress,
}: {
  entry: LeaderboardEntry;
  isChroma: boolean;
  odometerProgress: number;
}) {
  const displayedPnl = interpolateOdometerPoints(entry.roundPnl, odometerProgress);
  const totalPts = Math.round(entry.totalScore ?? entry.equity);
  const isReal = !entry.isBot;
  const rankBadge =
    entry.rank === 1
      ? '🥇'
      : entry.rank === 2
        ? '🥈'
        : entry.rank === 3
          ? '🥉'
          : `#${entry.rank}`;

  return (
    <div
      data-winner-chip={entry.rank}
      className={`relative flex min-w-[156px] flex-1 flex-col justify-between gap-1.5 overflow-hidden rounded-xl border px-2.5 py-2 ${
        isReal
          ? isChroma
            ? 'border-[#38bdf8] bg-[#0e2236]'
            : 'border-cyan-400/55 bg-sky-950/55'
          : isChroma
            ? 'border-amber-400/55 bg-[#1a1d32]'
            : 'border-amber-400/35 bg-slate-900/76'
      }`}
    >
      {/* Row 1: Avatar Dot + Rank Badge + Full Truncated Nickname + Real Viewer Tag */}
      <div className="flex min-w-0 items-center gap-1.5">
        <WinnerAvatar
          entry={entry}
          rank={entry.rank}
          size="chip"
          isChroma={isChroma}
        />
        <span className="num-tabular shrink-0 text-[14px] font-black text-[#ffd166]">
          {rankBadge}
        </span>
        <span className="min-w-0 flex-1 truncate text-[15px] font-black text-white">
          {getSafeNickname(entry.nickname, 6)}
        </span>
        {isReal && (
          <span
            className={`shrink-0 rounded px-1.5 py-0.5 text-[14px] leading-none font-black ${
              isChroma
                ? 'bg-[#0b3a4f] text-[#bae6fd]'
                : 'bg-cyan-400/25 text-cyan-200'
            }`}
          >
            {SETTLEMENT_CINEMA_COPY.realViewerTagMini}
          </span>
        )}
      </div>

      {/* Row 2: Total Score + Gleaming Golden Score Haul Pill */}
      <div className="flex items-center justify-between gap-1.5">
        <span className="num-tabular text-[14px] font-bold text-sky-200">
          总分 {formatCompactScore(totalPts, false)}
        </span>
        <span
          className={`num-tabular shrink-0 rounded-lg px-2 py-0.5 text-[14.5px] leading-tight font-black ${
            isChroma
              ? 'bg-[#ffd166] text-slate-950'
              : 'bg-gradient-to-r from-[#fef08a] via-[#ffd166] to-[#f59e0b] text-slate-950 shadow-sm shadow-amber-500/35'
          }`}
        >
          {formatCompactScore(displayedPnl, true)}
        </span>
      </div>
    </div>
  );
}
