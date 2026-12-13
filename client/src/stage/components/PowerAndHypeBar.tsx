import { memo } from 'react';
import { ECONOMY, type GameStateSnapshot, type StageBgMode } from '@livestock/shared';

export interface PowerAndHypeBarProps {
  snapshot: GameStateSnapshot;
  bg: StageBgMode;
}

/**
 * 9:16 Mobile Vertical Full-Width Single-Row Power Strip (54px, oversized 19–20px low-bitrate-proof typography).
 */
function PowerAndHypeBarImpl({ snapshot, bg }: PowerAndHypeBarProps) {
  const { sentiment, orderFlow, likeCannon } = snapshot;

  const rawBuyPct = Number.isFinite(orderFlow?.buyRatioPct)
    ? Math.round(orderFlow.buyRatioPct)
    : Math.round(sentiment.bullPowerPct);
  const buyRatioPct = Math.max(0, Math.min(100, rawBuyPct));
  const sellRatioPct = Math.max(0, 100 - buyRatioPct);
  const slimVisualBullWidth = Math.max(29, Math.min(71, buyRatioPct));

  const targetLikes = Math.max(1, likeCannon?.targetLikes ?? ECONOMY.LIKE_CANNON_TARGET);
  const bullLikes = Math.max(0, likeCannon?.bullLikes ?? 0);
  const bearLikes = Math.max(0, likeCannon?.bearLikes ?? 0);
  const bullCooling = Boolean(
    likeCannon?.bullCoolingDown || (likeCannon?.bullCooldownMs ?? 0) > 0
  );
  const bearCooling = Boolean(
    likeCannon?.bearCoolingDown || (likeCannon?.bearCooldownMs ?? 0) > 0
  );
  const bullCannonPct = Math.min(100, (bullLikes / targetLikes) * 100);
  const bearCannonPct = Math.min(100, (bearLikes / targetLikes) * 100);
  const bullHot = !bullCooling && bullCannonPct >= 75;
  const bearHot = !bearCooling && bearCannonPct >= 75;

  const isChroma = bg === 'chroma';
  const glassCls =
    bg === 'transparent'
      ? 'stage-glass-transparent'
      : isChroma
        ? 'stage-glass-chroma'
        : 'stage-glass';

  const bearBarGrad = isChroma
    ? 'linear-gradient(90deg, #67e8f9 0%, #06b6d4 45%, #0e7490 100%)'
    : 'linear-gradient(90deg, #34f5ae 0%, #00d084 40%, #047857 100%)';
  const bearCannonRingCls = isChroma ? 'ring-[#06b6d4]/60' : 'ring-[#00d084]/50';
  const bearCannonGrad = isChroma
    ? bearHot
      ? 'linear-gradient(90deg, #06b6d4 0%, #38bdf8 60%, #e0f2fe 100%)'
      : 'linear-gradient(90deg, #0e7490 0%, #06b6d4 70%, #22d3ee 100%)'
    : bearHot
      ? 'linear-gradient(90deg, #00d084 0%, #38bdf8 60%, #a5f3fc 100%)'
      : 'linear-gradient(90deg, #047857 0%, #00d084 70%, #34f5ae 100%)';

  return (
    <div
      className={`grid h-[54px] grid-cols-12 items-center gap-2.5 rounded-xl px-2.5 ${glassCls}`}
    >
      {/* Left 6 cols: Chunky h-10 Animated Red-vs-Green Tug-of-War Bar with Sheen & Electric Clash Spark */}
      <div className="col-span-6">
        <div className="relative flex h-10 w-full overflow-hidden rounded-full bg-slate-950/90 ring-1 ring-white/20">
          {/* Bull Camp Side */}
          <div
            className="relative flex items-center justify-start overflow-hidden pl-3 transition-all duration-300"
            style={{
              width: `${slimVisualBullWidth}%`,
              background: 'linear-gradient(90deg, #b91c34 0%, #ff3b4e 62%, #fb923c 100%)',
            }}
          >
            {!isChroma && (
              <div className="anim-shimmer-fast pointer-events-none absolute inset-y-0 w-16 bg-gradient-to-r from-transparent via-white/30 to-transparent" />
            )}
            <span className="num-tabular relative z-10 whitespace-nowrap text-[20px] leading-none font-black text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)]">
              🔥 买涨 {buyRatioPct}%
            </span>
          </div>

          {/* Bear Camp Side */}
          <div
            className="relative flex flex-1 items-center justify-end overflow-hidden pr-3 transition-all duration-300"
            style={{ background: bearBarGrad }}
          >
            {!isChroma && (
              <div className="anim-shimmer pointer-events-none absolute inset-y-0 w-16 bg-gradient-to-r from-transparent via-white/25 to-transparent" />
            )}
            <span className="num-tabular relative z-10 whitespace-nowrap text-[20px] leading-none font-black text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.85)]">
              买跌 {sellRatioPct}% ⚡
            </span>
          </div>

          {/* Pulsing Electric Clash Spark Divider */}
          <div
            className={`anim-clash-spark pointer-events-none absolute top-0 bottom-0 z-20 w-2 bg-white transition-all duration-300 ${
              isChroma ? '' : 'shadow-[0_0_14px_#ffffff,0_0_24px_#ffd166]'
            }`}
            style={{ left: `${slimVisualBullWidth}%` }}
          />
        </div>
      </div>

      {/* Right 6 cols: Dual Self-Explanatory Like-Cannon Progress Bars (full 988px span, 19px font-black) */}
      <div className="col-span-6 flex items-center gap-2 border-l border-slate-700/60 pl-2.5">
        {/* Bull Cannon */}
        <div
          className={`relative h-10 flex-1 overflow-hidden rounded-full bg-slate-950/90 ring-1 ${
            bullCooling ? 'ring-slate-500/70' : 'ring-[#ff3b4e]/60'
          }`}
        >
          <div
            className="relative h-full overflow-hidden rounded-full transition-all duration-300"
            style={{
              width: `${bullCooling ? 100 : Math.max(10, bullCannonPct)}%`,
              background: bullCooling
                ? 'linear-gradient(90deg, #1e293b 0%, #334155 100%)'
                : bullHot
                  ? 'linear-gradient(90deg, #ff3b4e 0%, #f59e0b 55%, #ffd166 100%)'
                  : 'linear-gradient(90deg, #be123c 0%, #ff3b4e 70%, #fb7185 100%)',
            }}
          >
            {!isChroma && !bullCooling && (
              <div
                className={`${
                  bullHot ? 'anim-shimmer-fast' : 'anim-shimmer'
                } absolute inset-y-0 w-10 bg-gradient-to-r from-transparent via-white/45 to-transparent`}
              />
            )}
          </div>
          <div
            className={`pointer-events-none absolute inset-0 flex items-center justify-center px-2 text-[19px] leading-none font-black drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)] ${
              bullCooling ? 'text-slate-200' : 'text-white'
            }`}
          >
            <span className="num-tabular truncate">
              {bullCooling ? '⏳ 买涨赞炮冷却中' : `❤️ 买涨赞炮 ${bullLikes}/${targetLikes}`}
            </span>
          </div>
        </div>

        {/* Bear Cannon */}
        <div
          className={`relative h-10 flex-1 overflow-hidden rounded-full bg-slate-950/90 ring-1 ${
            bearCooling ? 'ring-slate-500/70' : bearCannonRingCls
          }`}
        >
          <div
            className="relative h-full overflow-hidden rounded-full transition-all duration-300"
            style={{
              width: `${bearCooling ? 100 : Math.max(10, bearCannonPct)}%`,
              background: bearCooling
                ? 'linear-gradient(90deg, #1e293b 0%, #334155 100%)'
                : bearCannonGrad,
            }}
          >
            {!isChroma && !bearCooling && (
              <div
                className={`${
                  bearHot ? 'anim-shimmer-fast' : 'anim-shimmer'
                } absolute inset-y-0 w-10 bg-gradient-to-r from-transparent via-white/45 to-transparent`}
              />
            )}
          </div>
          <div
            className={`pointer-events-none absolute inset-0 flex items-center justify-center px-2 text-[19px] leading-none font-black drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)] ${
              bearCooling ? 'text-slate-200' : 'text-white'
            }`}
          >
            <span className="num-tabular truncate">
              {bearCooling
                ? '⏳ 买跌赞炮冷却中'
                : `💚 买跌赞炮 ${bearLikes}/${targetLikes}`}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function arePowerAndHypeBarPropsEqual(
  prev: PowerAndHypeBarProps,
  next: PowerAndHypeBarProps
): boolean {
  if (prev.bg !== next.bg) return false;
  const a = prev.snapshot;
  const b = next.snapshot;
  if (a === b) return true;
  const aBuy = Number.isFinite(a.orderFlow?.buyRatioPct)
    ? Math.round(a.orderFlow!.buyRatioPct)
    : Math.round(a.sentiment.bullPowerPct);
  const bBuy = Number.isFinite(b.orderFlow?.buyRatioPct)
    ? Math.round(b.orderFlow!.buyRatioPct)
    : Math.round(b.sentiment.bullPowerPct);
  return (
    aBuy === bBuy &&
    (a.likeCannon?.targetLikes ?? ECONOMY.LIKE_CANNON_TARGET) ===
      (b.likeCannon?.targetLikes ?? ECONOMY.LIKE_CANNON_TARGET) &&
    (a.likeCannon?.bullLikes ?? 0) === (b.likeCannon?.bullLikes ?? 0) &&
    (a.likeCannon?.bearLikes ?? 0) === (b.likeCannon?.bearLikes ?? 0) &&
    Boolean(a.likeCannon?.bullCoolingDown || (a.likeCannon?.bullCooldownMs ?? 0) > 0) ===
      Boolean(b.likeCannon?.bullCoolingDown || (b.likeCannon?.bullCooldownMs ?? 0) > 0) &&
    Boolean(a.likeCannon?.bearCoolingDown || (a.likeCannon?.bearCooldownMs ?? 0) > 0) ===
      Boolean(b.likeCannon?.bearCoolingDown || (b.likeCannon?.bearCooldownMs ?? 0) > 0)
  );
}

export const PowerAndHypeBar = memo(PowerAndHypeBarImpl, arePowerAndHypeBarPropsEqual);
