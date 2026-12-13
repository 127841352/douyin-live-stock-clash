import { memo } from 'react';
import { Trophy } from 'lucide-react';
import type { GameStateSnapshot, StageBgMode } from '@livestock/shared';
import { truncateName } from '../formatters';

export interface VerticalTop5RibbonProps {
  snapshot: GameStateSnapshot;
  bg: StageBgMode;
}

function formatLeaderboardScore(roundPnl: number, equity: number): {
  text: string;
  isPositive: boolean;
} {
  const safePnl = Number.isFinite(roundPnl) ? Math.round(roundPnl) : 0;
  if (safePnl !== 0) {
    const abs = Math.abs(safePnl);
    const sign = safePnl > 0 ? '+' : '-';
    const body = abs >= 10_000 ? `${(abs / 1000).toFixed(1)}k` : abs.toLocaleString('en-US');
    return {
      text: `${sign}${body}分`,
      isPositive: safePnl > 0,
    };
  }
  const safeEq = Number.isFinite(equity) ? Math.max(0, Math.round(equity)) : 0;
  const body = safeEq >= 10_000 ? `${(safeEq / 1000).toFixed(1)}k` : safeEq.toLocaleString('en-US');
  return {
    text: `${body}分`,
    isPositive: true,
  };
}

/**
 * Spacious Full-Width Top-3 Glowing Podium Ribbon for 9:16 Vertical Stage (50px tall).
 * Low-bitrate-proof 19px names & 20px scores strictly inside Douyin mobile safe zone.
 */
function VerticalTop5RibbonImpl({ snapshot, bg }: VerticalTop5RibbonProps) {
  const top3 = snapshot.leaderboard.slice(0, 3);
  const isChroma = bg === 'chroma';
  const glassCls =
    bg === 'transparent'
      ? 'stage-glass-transparent'
      : isChroma
        ? 'stage-glass-chroma'
        : 'stage-glass';

  const medals = ['🥇', '🥈', '🥉'] as const;
  const emptyPlaceholders = [
    { medal: '🥇', label: '扣1/2抢榜首' },
    { medal: '🥈', label: '扣1/2抢榜眼' },
    { medal: '🥉', label: '扣1/2抢探花' },
  ] as const;

  return (
    <div
      className={`flex h-[50px] shrink-0 items-center gap-2 rounded-xl px-2.5 ${glassCls}`}
    >
      {/* Compact Trophy Crest */}
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-amber-400/45 bg-amber-400/15">
        <Trophy className="h-5 w-5 text-[#ffd166]" />
      </div>

      {/* 3 Spacious Glowing Podium Cards (fills missing Top-3 slots with welcoming placeholders) */}
      <div className="grid min-w-0 flex-1 grid-cols-3 gap-2">
        {([0, 1, 2] as const).map((idx) => {
          const entry = top3[idx];
          if (!entry) {
            const ph = emptyPlaceholders[idx];
            return (
              <div
                key={`podium-placeholder-${idx}`}
                className={`flex h-[40px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-dashed px-2.5 ${
                  idx === 0
                    ? 'border-amber-400/55 bg-amber-500/12 text-[#ffd166]'
                    : 'border-slate-500/55 bg-slate-900/60 text-slate-200'
                }`}
              >
                <span className="shrink-0 text-[20px] leading-none">{ph.medal}</span>
                <span className="truncate text-[19px] leading-none font-black tracking-wide">
                  {ph.label}
                </span>
              </div>
            );
          }

          const scoreDisplay = formatLeaderboardScore(entry.roundPnl, entry.equity);
          const isWin = scoreDisplay.isPositive;
          const isFirst = idx === 0;
          const isSecond = idx === 1;
          const isReal = !entry.isBot;
          return (
            <div
              key={entry.userId}
              className={`relative flex h-[40px] min-w-0 items-center justify-between gap-1.5 overflow-hidden rounded-lg border px-2.5 ${
                isFirst
                  ? `border-[#ffd166]/80 bg-gradient-to-r from-amber-500/28 via-rose-500/16 to-amber-500/20 ${
                      isChroma ? '' : 'anim-podium-glow'
                    }`
                  : isReal
                    ? 'border-sky-400/75 bg-sky-950/65'
                    : isSecond
                      ? 'border-slate-300/45 bg-slate-800/70'
                      : 'border-amber-600/50 bg-amber-950/45'
              }`}
            >
              {isFirst && !isChroma && (
                <div className="anim-shimmer pointer-events-none absolute inset-y-0 w-14 bg-gradient-to-r from-transparent via-amber-200/22 to-transparent" />
              )}

              <div className="relative flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-[20px] leading-none">
                  {medals[idx] ?? '🏅'}
                </span>
                <span className="truncate text-[19px] leading-none font-black text-white">
                  {entry.isMarketMaker ? '👑' : ''}
                  {truncateName(entry.nickname, 6)}
                </span>
              </div>

              <span
                className={`num-tabular relative shrink-0 text-[20px] leading-none font-black ${
                  isWin
                    ? isFirst
                      ? 'text-[#ffd166]'
                      : 'text-[#ff7a88]'
                    : isChroma
                      ? 'text-[#67e8f9]'
                      : 'text-[#34f5ae]'
                }`}
              >
                {scoreDisplay.text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function areVerticalTop5PropsEqual(
  prev: VerticalTop5RibbonProps,
  next: VerticalTop5RibbonProps
): boolean {
  if (prev.bg !== next.bg) return false;
  if (prev.snapshot === next.snapshot) return true;
  const aList = prev.snapshot.leaderboard;
  const bList = next.snapshot.leaderboard;
  for (let i = 0; i < 3; i++) {
    const a = aList[i];
    const b = bList[i];
    if (!a && !b) continue;
    if (!a || !b) return false;
    if (
      a.userId !== b.userId ||
      a.nickname !== b.nickname ||
      a.roundPnl !== b.roundPnl ||
      a.equity !== b.equity ||
      a.isBot !== b.isBot ||
      a.isMarketMaker !== b.isMarketMaker
    ) {
      return false;
    }
  }
  return true;
}

export const VerticalTop5Ribbon = memo(
  VerticalTop5RibbonImpl,
  areVerticalTop5PropsEqual
);
