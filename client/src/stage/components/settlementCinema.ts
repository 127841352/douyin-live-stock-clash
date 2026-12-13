/**
 * Broadcast Settlement Cinema Engine for Energy Clash Arena.
 *
 * Pure animation math, choreographed multi-stage podium timeline, rolling score
 * odometer curves, audio-cue beat dispatcher, celebrated-winners selector, and
 * 60fps Canvas2D celebration renderer (spotlight beams, confetti ribbons, spinning
 * golden score medallions, rising starburst sparks, and MVP burst shockwaves).
 *
 * Strictly green-label compliant and OBS chroma-key safe (zero translucent green
 * glow halos or soft shadowBlur edges when `bg === 'chroma'`).
 */

import type { LeaderboardEntry, RoundSettlementSummary } from '@livestock/shared';

export type SettlementCinemaCue =
  | 'FANFARE_START'
  | 'PODIUM_23_REVEAL'
  | 'MVP_CROWN_BURST'
  | 'WINNERS_WALL_SHIMMER'
  | 'SCORE_TICK';

export type SettlementWinningCamp = RoundSettlementSummary['winningCamp'];

export const SETTLEMENT_REVEAL_TIMING_MS = {
  headerMs: 0,
  podium23Ms: 220,
  podium23OdometerDurationMs: 740,
  mvpMs: 520,
  mvpOdometerDurationMs: 920,
  winnersWallMs: 860,
  winnersWallOdometerDurationMs: 600,
  honorsVoteMs: 1150,
  completeMs: 1520,
} as const;

/** Monotonic beat timestamps for rolling-score tick sound accents. */
export const SETTLEMENT_SCORE_TICK_TIMES_MS: readonly number[] = [
  340,
  440,
  640,
  740,
  820,
];

/** Green-label compliant celebratory broadcast copy catalog. */
export const SETTLEMENT_CINEMA_COPY = {
  harvestKicker: '🏆 本局积分大丰收',
  ceremonySubtitle: '荣耀颁奖盛典',
  mvpTitle: '本局积分王者',
  mvpCrownPill: '👑 本局积分王者',
  runnerUpTitle: '榜眼选手',
  thirdPlaceTitle: '探花选手',
  realViewerBadgeHero: '✨ 真实观众 · LIVE',
  realViewerBadgeCompact: '✨ 真实观众',
  realViewerTagMini: '真实',
  winnersWallTitle: '🎉 满载而归榜 · 本局大丰收赢家墙',
  winnersWallExtendedTag: '同台喝彩 · 积分丰收榜',
  winnersWallFallbackTag: '本局正分赢家高光时刻',
  winnersWallEmptyCta: '🔥 下局积分大丰收等你领跑 · 扣 1/2 抢占赢家席位！',
  haulBadgeDouble: '🚀 逆天翻倍',
  haulBadgeFull: '🎁 积分满舱',
  haulBadgeSurge: '🔥 战绩飙升',
  haulBadgeHarvest: '💎 满载而归',
  haulBadgeSteady: '✨ 稳健收官',
  haulBadgeGuard: '🛡️ 顽强守阵',
  emptyPodiumTitle: '本局榜首虚位以待',
  emptyPodiumCta: '下一局马上开启 · 发「1」买涨 / 发「2」买跌 抢占榜首！',
  campDrawEven: '红绿激战平局',
  campDrawTug: '红绿激战平局',
  campBullWin: '买涨大胜',
  campBearWin: '买跌大胜',
  campBullEdge: '买涨险胜',
  campBearEdge: '买跌险胜',
  bestSniperTitle: '最佳选手',
  bestSniperEmpty: '本局暂无亮眼斩获',
  rooftopKingTitle: '黄袍外卖王',
  rooftopKingSafe: '本局全员稳健，无人黄袍加身送外卖!',
  campVerdictTitle: '红绿阵营战绩',
  bullCampLabel: '买涨总增分',
  bearCampLabel: '买跌总增分',
  countdownLabel: '下局开启倒计时',
  voteTotalPrefix: '实时总票数',
  voteLeadingPill: '🔥 领先',
} as const;

export interface SettlementRevealState {
  stage: 0 | 1 | 2 | 3 | 4;
  headerVisible: boolean;
  podium23Visible: boolean;
  mvpVisible: boolean;
  winnersWallVisible: boolean;
  honorsVoteVisible: boolean;
  headerHaulOdometer: number;
  podium23Odometer: number;
  mvpOdometer: number;
  winnersWallOdometer: number;
  odometersComplete: boolean;
}

export interface CelebratedWinnersSelection {
  /** Winner chips shown in the Winners Showcase Strip (up to 5 chips). */
  chips: LeaderboardEntry[];
  /** Count of positive-score traders found in topTraders. */
  positiveCount: number;
  /** Sum of positive virtual score gains across topTraders. */
  totalPositiveHaul: number;
  /** Selection mode for header copy and rank styling. */
  mode: 'EXTENDED' | 'PODIUM_FALLBACK' | 'EMPTY';
}

export interface WinnerHaulBadgeInfo {
  label: string;
  haulVerb: string;
  isPositive: boolean;
  isMega: boolean;
}

export interface SettlementPalette {
  beamPrimary: string;
  beamSecondary: string;
  chromaBeamPrimary: string;
  chromaBeamSecondary: string;
  shockwavePrimary: string;
  shockwaveSecondary: string;
  shockwaveSpark: string;
  confettiColors: readonly string[];
  coinFill: string;
  coinRim: string;
  coinHighlight: string;
  coinGlyph: string;
  sparkColors: readonly string[];
}

export interface CelebrationConfetti {
  x: number;
  y: number;
  vx: number;
  vy: number;
  width: number;
  height: number;
  rotation: number;
  vRot: number;
  tiltPhase: number;
  tiltSpeed: number;
  flutterPhase: number;
  flutterAmp: number;
  color: string;
  shape: 'RIBBON' | 'DIAMOND';
}

export interface CelebrationCoin {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  spinPhase: number;
  spinSpeed: number;
  life: number;
  maxLife: number;
  glyph: 'STAR' | 'PLUS';
}

export interface CelebrationSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  twinklePhase: number;
  twinkleSpeed: number;
  color: string;
  life: number;
  maxLife: number;
}

export interface CelebrationShockwave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  lineWidth: number;
  color: string;
  age: number;
  duration: number;
}

export interface CelebrationBurstNeedle {
  angle: number;
  dist: number;
  speed: number;
  length: number;
  color: string;
  age: number;
  duration: number;
}

export interface SettlementCelebrationState {
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
  winningCamp: SettlementWinningCamp;
  isChroma: boolean;
  palette: SettlementPalette;
  elapsedSec: number;
  beamAngle: number;
  innerBeamAngle: number;
  mvpBurstFired: boolean;
  mvpPulseEnergy: number;
  nextAmbientPulseSec: number;
  confetti: CelebrationConfetti[];
  coins: CelebrationCoin[];
  sparks: CelebrationSpark[];
  shockwaves: CelebrationShockwave[];
  needles: CelebrationBurstNeedle[];
}

export const MAX_CELEBRATION_CONFETTI = 72;
export const MAX_CELEBRATION_COINS = 26;
export const MAX_CELEBRATION_SPARKS = 44;
export const MAX_CELEBRATION_SHOCKWAVES = 8;
export const MAX_CELEBRATION_NEEDLES = 24;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Smooth, energetic ease-out curve for rolling score odometers.
 * Launches fast so big scores feel explosive, then decelerates cleanly onto the exact final digit.
 */
export function computeOdometerProgress(
  elapsedMs: number,
  startMs: number,
  durationMs: number
): number {
  if (!Number.isFinite(elapsedMs) || !Number.isFinite(startMs)) return 0;
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return elapsedMs >= startMs ? 1 : 0;
  }
  if (elapsedMs <= startMs) return 0;
  if (elapsedMs >= startMs + durationMs) return 1;

  const linear = (elapsedMs - startMs) / durationMs;
  return clamp01(1 - Math.pow(1 - linear, 2.6));
}

/** Interpolates integer score points along the rolling odometer progress. */
export function interpolateOdometerPoints(targetPoints: number, progress: number): number {
  if (!Number.isFinite(targetPoints)) return 0;
  const p = clamp01(progress);
  if (p <= 0) return 0;
  if (p >= 1) return Math.round(targetPoints);
  return Math.round(targetPoints * p);
}

/** Interpolates percentage ROI ratio along the rolling odometer progress. */
export function interpolateOdometerRoi(targetRoi: number, progress: number): number {
  if (!Number.isFinite(targetRoi)) return 0;
  const p = clamp01(progress);
  if (p <= 0) return 0;
  if (p >= 1) return targetRoi;
  return targetRoi * p;
}

/**
 * Deterministically computes the 5-stage choreographed reveal visibility & odometer
 * progress from monotonic `elapsedMs` since settlement overlay mount.
 */
export function computeSettlementRevealState(elapsedMs: number): SettlementRevealState {
  const safeMs = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const t = SETTLEMENT_REVEAL_TIMING_MS;

  const podium23Visible = safeMs >= t.podium23Ms;
  const mvpVisible = safeMs >= t.mvpMs;
  const winnersWallVisible = safeMs >= t.winnersWallMs;
  const honorsVoteVisible = safeMs >= t.honorsVoteMs;

  let stage: 0 | 1 | 2 | 3 | 4 = 0;
  if (honorsVoteVisible) {
    stage = 4;
  } else if (winnersWallVisible) {
    stage = 3;
  } else if (mvpVisible) {
    stage = 2;
  } else if (podium23Visible) {
    stage = 1;
  }

  const headerHaulOdometer = computeOdometerProgress(
    safeMs,
    t.headerMs,
    t.honorsVoteMs
  );
  const podium23Odometer = computeOdometerProgress(
    safeMs,
    t.podium23Ms,
    t.podium23OdometerDurationMs
  );
  const mvpOdometer = computeOdometerProgress(
    safeMs,
    t.mvpMs,
    t.mvpOdometerDurationMs
  );
  const winnersWallOdometer = computeOdometerProgress(
    safeMs,
    t.winnersWallMs,
    t.winnersWallOdometerDurationMs
  );

  const odometersComplete =
    honorsVoteVisible &&
    headerHaulOdometer >= 1 &&
    podium23Odometer >= 1 &&
    mvpOdometer >= 1 &&
    winnersWallOdometer >= 1;

  return {
    stage,
    headerVisible: true,
    podium23Visible,
    mvpVisible,
    winnersWallVisible,
    honorsVoteVisible,
    headerHaulOdometer,
    podium23Odometer,
    mvpOdometer,
    winnersWallOdometer,
    odometersComplete,
  };
}

/**
 * Computes which audio cues fall inside `(prevElapsedMs, nextElapsedMs]`.
 * Guarantees each stage cue fires at most once per mount and caps `SCORE_TICK` to at most
 * one per step so tab-switch frame jumps never burst-spam audio.
 */
export function collectDueSettlementCues(
  prevElapsedMs: number,
  nextElapsedMs: number,
  hasPodium = true
): SettlementCinemaCue[] {
  if (!Number.isFinite(nextElapsedMs)) return [];
  const prev = Number.isFinite(prevElapsedMs) ? prevElapsedMs : -1;
  if (nextElapsedMs <= prev) return [];

  const events: Array<{ at: number; cue: SettlementCinemaCue }> = [];
  const t = SETTLEMENT_REVEAL_TIMING_MS;

  if (prev < t.headerMs && nextElapsedMs >= t.headerMs) {
    events.push({ at: t.headerMs, cue: 'FANFARE_START' });
  }
  if (prev < t.podium23Ms && nextElapsedMs >= t.podium23Ms) {
    events.push({ at: t.podium23Ms, cue: 'PODIUM_23_REVEAL' });
  }
  if (prev < t.mvpMs && nextElapsedMs >= t.mvpMs) {
    events.push({ at: t.mvpMs, cue: 'MVP_CROWN_BURST' });
  }
  if (prev < t.winnersWallMs && nextElapsedMs >= t.winnersWallMs) {
    events.push({ at: t.winnersWallMs, cue: 'WINNERS_WALL_SHIMMER' });
  }

  if (hasPodium) {
    let emittedTick = false;
    for (const tickMs of SETTLEMENT_SCORE_TICK_TIMES_MS) {
      if (prev < tickMs && nextElapsedMs >= tickMs && !emittedTick) {
        events.push({ at: tickMs, cue: 'SCORE_TICK' });
        emittedTick = true;
      }
    }
  }

  events.sort((a, b) => a.at - b.at);
  return events.map((e) => e.cue);
}

/**
 * Extracts winners for the 「🎉 本局大丰收赢家墙 (Winners Showcase Strip)」.
 * Inspects up to top 8 traders: prioritizes positive performers beyond top 3 (#4..#8)
 * so more winning viewers get spotlighted; gracefully falls back to positive top-3
 * performers when fewer than 4 positive winners exist, or EMPTY when none are positive.
 */
export function selectCelebratedWinners(
  topTraders: readonly LeaderboardEntry[],
  maxChips = 5
): CelebratedWinnersSelection {
  const safeCap = Math.max(1, Math.min(8, Math.floor(maxChips)));
  const top8 = topTraders.slice(0, 8);

  let positiveCount = 0;
  let totalPositiveHaul = 0;
  for (const entry of topTraders) {
    if (Number.isFinite(entry.roundPnl) && entry.roundPnl > 0) {
      positiveCount += 1;
      totalPositiveHaul += entry.roundPnl;
    }
  }
  totalPositiveHaul = Math.round(totalPositiveHaul);

  const beyondTop3Positive = top8
    .slice(3)
    .filter((entry) => Number.isFinite(entry.roundPnl) && entry.roundPnl > 0)
    .slice(0, safeCap);

  if (beyondTop3Positive.length > 0) {
    return {
      chips: beyondTop3Positive,
      positiveCount,
      totalPositiveHaul,
      mode: 'EXTENDED',
    };
  }

  const podiumPositive = top8
    .slice(0, 3)
    .filter((entry) => Number.isFinite(entry.roundPnl) && entry.roundPnl > 0)
    .slice(0, safeCap);

  if (podiumPositive.length > 0) {
    return {
      chips: podiumPositive,
      positiveCount,
      totalPositiveHaul,
      mode: 'PODIUM_FALLBACK',
    };
  }

  return {
    chips: [],
    positiveCount: 0,
    totalPositiveHaul: 0,
    mode: 'EMPTY',
  };
}

/** Computes a truthful, celebratory green-label haul badge based on a winner's round score & ratio. */
export function resolveWinnerHaulBadge(entry: Pick<LeaderboardEntry, 'roundPnl' | 'roundRoi'>): WinnerHaulBadgeInfo {
  const pnl = Number.isFinite(entry.roundPnl) ? entry.roundPnl : 0;
  const roi = Number.isFinite(entry.roundRoi) ? entry.roundRoi : 0;

  if (pnl > 0) {
    if (roi >= 0.8 || pnl >= 1500) {
      return {
        label: SETTLEMENT_CINEMA_COPY.haulBadgeDouble,
        haulVerb: '狂揽',
        isPositive: true,
        isMega: true,
      };
    }
    if (pnl >= 600 || roi >= 0.4) {
      return {
        label: SETTLEMENT_CINEMA_COPY.haulBadgeFull,
        haulVerb: '狂揽',
        isPositive: true,
        isMega: true,
      };
    }
    if (pnl >= 200 || roi >= 0.15) {
      return {
        label: SETTLEMENT_CINEMA_COPY.haulBadgeSurge,
        haulVerb: '斩获',
        isPositive: true,
        isMega: false,
      };
    }
    return {
      label: SETTLEMENT_CINEMA_COPY.haulBadgeHarvest,
      haulVerb: '斩获',
      isPositive: true,
      isMega: false,
    };
  }

  if (pnl === 0) {
    return {
      label: SETTLEMENT_CINEMA_COPY.haulBadgeSteady,
      haulVerb: '稳守',
      isPositive: false,
      isMega: false,
    };
  }

  return {
    label: SETTLEMENT_CINEMA_COPY.haulBadgeGuard,
    haulVerb: '战绩',
    isPositive: false,
    isMega: false,
  };
}

/**
 * Resolves high-contrast broadcast palettes.
 * In `chroma` mode, strictly excludes green-adjacent hex hues so OBS chroma keying
 * against `#00FF00` never erodes or dark-fringes celebratory particles.
 */
export function resolveSettlementPalette(
  winningCamp: SettlementWinningCamp,
  isChroma: boolean
): SettlementPalette {
  if (isChroma) {
    if (winningCamp === 'BEAR') {
      return {
        beamPrimary: '#22D3EE',
        beamSecondary: '#FFD166',
        chromaBeamPrimary: '#13263B',
        chromaBeamSecondary: '#221E14',
        shockwavePrimary: '#22D3EE',
        shockwaveSecondary: '#FFD166',
        shockwaveSpark: '#F8FAFC',
        confettiColors: ['#FFD166', '#22D3EE', '#38BDF8', '#F59E0B', '#F8FAFC', '#C084FC'],
        coinFill: '#F59E0B',
        coinRim: '#FEF08A',
        coinHighlight: '#FFFBEB',
        coinGlyph: '#78350F',
        sparkColors: ['#FEF08A', '#67E8F9', '#F8FAFC', '#FFD166'],
      };
    }
    return {
      beamPrimary: '#FFD166',
      beamSecondary: '#FF3B4E',
      chromaBeamPrimary: '#241E12',
      chromaBeamSecondary: '#291522',
      shockwavePrimary: '#FFD166',
      shockwaveSecondary: '#FF4D62',
      shockwaveSpark: '#FEF08A',
      confettiColors: ['#FFD166', '#FF3B4E', '#FB923C', '#FEF08A', '#38BDF8', '#F8FAFC'],
      coinFill: '#F59E0B',
      coinRim: '#FEF08A',
      coinHighlight: '#FFFBEB',
      coinGlyph: '#78350F',
      sparkColors: ['#FEF08A', '#FFD166', '#FF7A88', '#F8FAFC'],
    };
  }

  if (winningCamp === 'BEAR') {
    return {
      beamPrimary: '#FFD166',
      beamSecondary: '#00D084',
      chromaBeamPrimary: '#13263B',
      chromaBeamSecondary: '#221E14',
      shockwavePrimary: '#FFD166',
      shockwaveSecondary: '#00D084',
      shockwaveSpark: '#A7F3D0',
      confettiColors: ['#FFD166', '#2EF0A5', '#00D084', '#F59E0B', '#FDE047', '#38BDF8'],
      coinFill: '#F59E0B',
      coinRim: '#FDE68A',
      coinHighlight: '#FFFBEB',
      coinGlyph: '#78350F',
      sparkColors: ['#FEF08A', '#6EE7B7', '#2EF0A5', '#FFFFFF'],
    };
  }

  return {
    beamPrimary: '#FFD166',
    beamSecondary: '#FF3B4E',
    chromaBeamPrimary: '#241E12',
    chromaBeamSecondary: '#291522',
    shockwavePrimary: '#FFD166',
    shockwaveSecondary: '#FF4D62',
    shockwaveSpark: '#FFF3B0',
    confettiColors: ['#FFD166', '#FF3B4E', '#FB923C', '#FEF08A', '#38BDF8', '#F472B6'],
    coinFill: '#F59E0B',
    coinRim: '#FDE68A',
    coinHighlight: '#FFFBEB',
    coinGlyph: '#78350F',
    sparkColors: ['#FEF08A', '#FFD166', '#FDA4AF', '#FFFFFF'],
  };
}

function pickRandom<T>(arr: readonly T[], rng: () => number): T {
  const idx = Math.floor(clamp01(rng()) * arr.length) % arr.length;
  return arr[idx];
}

function spawnConfettiPiece(
  width: number,
  height: number,
  palette: SettlementPalette,
  mode: 'CANNON_LEFT' | 'CANNON_RIGHT' | 'MVP_BURST' | 'RAIN',
  anchorX: number,
  anchorY: number,
  rng: () => number
): CelebrationConfetti {
  const color = pickRandom(palette.confettiColors, rng);
  const shape: 'RIBBON' | 'DIAMOND' = rng() > 0.28 ? 'RIBBON' : 'DIAMOND';

  if (mode === 'CANNON_LEFT' || mode === 'CANNON_RIGHT') {
    const fromLeft = mode === 'CANNON_LEFT';
    const x = fromLeft ? width * 0.04 : width * 0.96;
    const y = height * (0.48 + rng() * 0.14);
    const speed = 260 + rng() * 340;
    const angle = fromLeft
      ? -Math.PI * (0.24 + rng() * 0.24)
      : -Math.PI * (0.52 + rng() * 0.24);
    return {
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      width: 8 + rng() * 8,
      height: 4 + rng() * 5,
      rotation: rng() * Math.PI * 2,
      vRot: (rng() - 0.5) * 9,
      tiltPhase: rng() * Math.PI * 2,
      tiltSpeed: 4 + rng() * 6,
      flutterPhase: rng() * Math.PI * 2,
      flutterAmp: 18 + rng() * 28,
      color,
      shape,
    };
  }

  if (mode === 'MVP_BURST') {
    const angle = rng() * Math.PI * 2;
    const speed = 150 + rng() * 360;
    return {
      x: anchorX + (rng() - 0.5) * 44,
      y: anchorY + (rng() - 0.5) * 28,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 120,
      width: 9 + rng() * 8,
      height: 5 + rng() * 5,
      rotation: rng() * Math.PI * 2,
      vRot: (rng() - 0.5) * 11,
      tiltPhase: rng() * Math.PI * 2,
      tiltSpeed: 5 + rng() * 7,
      flutterPhase: rng() * Math.PI * 2,
      flutterAmp: 22 + rng() * 32,
      color,
      shape,
    };
  }

  return {
    x: rng() * width,
    y: -14 - rng() * height * 0.25,
    vx: (rng() - 0.5) * 45,
    vy: 68 + rng() * 96,
    width: 8 + rng() * 7,
    height: 4 + rng() * 5,
    rotation: rng() * Math.PI * 2,
    vRot: (rng() - 0.5) * 6.5,
    tiltPhase: rng() * Math.PI * 2,
    tiltSpeed: 3.5 + rng() * 5.5,
    flutterPhase: rng() * Math.PI * 2,
    flutterAmp: 20 + rng() * 30,
    color,
    shape,
  };
}

function spawnCoin(
  width: number,
  height: number,
  origin: 'FOUNTAIN' | 'MVP_BURST',
  anchorX: number,
  anchorY: number,
  rng: () => number
): CelebrationCoin {
  if (origin === 'MVP_BURST') {
    const angle = -Math.PI * (0.14 + rng() * 0.72);
    const speed = 190 + rng() * 280;
    return {
      x: anchorX + (rng() - 0.5) * 56,
      y: anchorY + (rng() - 0.5) * 22,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 65,
      radius: 9 + rng() * 6,
      spinPhase: rng() * Math.PI * 2,
      spinSpeed: 6.5 + rng() * 5.5,
      life: 0,
      maxLife: 2.3 + rng() * 1.4,
      glyph: rng() > 0.35 ? 'STAR' : 'PLUS',
    };
  }

  const fromLeft = rng() < 0.5;
  return {
    x: fromLeft ? width * (0.08 + rng() * 0.24) : width * (0.68 + rng() * 0.24),
    y: height * (0.72 + rng() * 0.25),
    vx: (fromLeft ? 1 : -1) * (22 + rng() * 64),
    vy: -(160 + rng() * 140),
    radius: 8 + rng() * 5.5,
    spinPhase: rng() * Math.PI * 2,
    spinSpeed: 5.5 + rng() * 4.8,
    life: 0,
    maxLife: 2.6 + rng() * 1.5,
    glyph: rng() > 0.4 ? 'STAR' : 'PLUS',
  };
}

function spawnSpark(
  width: number,
  height: number,
  palette: SettlementPalette,
  rng: () => number,
  initialSpread = false
): CelebrationSpark {
  return {
    x: rng() * width,
    y: initialSpread ? rng() * height : height * (0.62 + rng() * 0.4),
    vx: (rng() - 0.5) * 26,
    vy: -(34 + rng() * 68),
    size: 4.5 + rng() * 6.5,
    twinklePhase: rng() * Math.PI * 2,
    twinkleSpeed: 4 + rng() * 6,
    color: pickRandom(palette.sparkColors, rng),
    life: initialSpread ? rng() * 1.6 : 0,
    maxLife: 2.2 + rng() * 2.2,
  };
}

/**
 * Initializes the live Canvas2D celebration simulation for the settlement overlay.
 */
export function createSettlementCelebrationState(
  width: number,
  height: number,
  winningCamp: SettlementWinningCamp,
  isChroma: boolean,
  rng: () => number = Math.random
): SettlementCelebrationState {
  const safeW = Number.isFinite(width) && width > 32 ? width : 932;
  const safeH = Number.isFinite(height) && height > 32 ? height : 1060;
  const anchorX = safeW * 0.5;
  const anchorY = safeH * 0.31;
  const palette = resolveSettlementPalette(winningCamp, isChroma);

  const confetti: CelebrationConfetti[] = [];
  for (let i = 0; i < 44; i++) {
    const mode = i < 16 ? 'CANNON_LEFT' : i < 32 ? 'CANNON_RIGHT' : 'RAIN';
    confetti.push(
      spawnConfettiPiece(safeW, safeH, palette, mode, anchorX, anchorY, rng)
    );
  }

  const coins: CelebrationCoin[] = [];
  for (let i = 0; i < 12; i++) {
    coins.push(spawnCoin(safeW, safeH, 'FOUNTAIN', anchorX, anchorY, rng));
  }

  const sparks: CelebrationSpark[] = [];
  for (let i = 0; i < 32; i++) {
    sparks.push(spawnSpark(safeW, safeH, palette, rng, true));
  }

  // Opening fanfare ripple
  const shockwaves: CelebrationShockwave[] = [
    {
      x: anchorX,
      y: anchorY,
      radius: 26,
      maxRadius: Math.min(safeW, safeH) * 0.44,
      lineWidth: 4,
      color: palette.shockwavePrimary,
      age: 0,
      duration: 0.72,
    },
  ];

  return {
    width: safeW,
    height: safeH,
    anchorX,
    anchorY,
    winningCamp,
    isChroma,
    palette,
    elapsedSec: 0,
    beamAngle: 0,
    innerBeamAngle: 0.35,
    mvpBurstFired: false,
    mvpPulseEnergy: 0.45,
    nextAmbientPulseSec: 2.8,
    confetti,
    coins,
    sparks,
    shockwaves,
    needles: [],
  };
}

/** Resizes the celebration simulation cleanly while keeping particles inside bounds. */
export function resizeSettlementCelebration(
  state: SettlementCelebrationState,
  width: number,
  height: number
): void {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 32 || height <= 32) {
    return;
  }
  state.width = width;
  state.height = height;
  state.anchorX = width * 0.5;
  state.anchorY = height * 0.31;
}

/**
 * Triggers the centerpiece #1 MVP Winner burst: triple shockwave rings, radial golden
 * star needles, golden score medallion fountain, and celebratory confetti pop!
 */
export function triggerMvpBurst(
  state: SettlementCelebrationState,
  rng: () => number = Math.random
): void {
  state.mvpBurstFired = true;
  state.mvpPulseEnergy = 1;

  const baseMaxRadius = Math.min(state.width, state.height) * 0.58;
  const ringSpecs: ReadonlyArray<{
    delay: number;
    maxScale: number;
    lineWidth: number;
    color: string;
    duration: number;
  }> = [
    {
      delay: 0,
      maxScale: 1.0,
      lineWidth: 6.5,
      color: state.palette.shockwavePrimary,
      duration: 0.85,
    },
    {
      delay: -0.09,
      maxScale: 0.86,
      lineWidth: 4.5,
      color: state.palette.shockwaveSecondary,
      duration: 0.78,
    },
    {
      delay: -0.18,
      maxScale: 0.72,
      lineWidth: 3.0,
      color: state.palette.shockwaveSpark,
      duration: 0.68,
    },
  ];

  for (const spec of ringSpecs) {
    if (state.shockwaves.length >= MAX_CELEBRATION_SHOCKWAVES) {
      state.shockwaves.shift();
    }
    state.shockwaves.push({
      x: state.anchorX,
      y: state.anchorY,
      radius: 20,
      maxRadius: baseMaxRadius * spec.maxScale,
      lineWidth: spec.lineWidth,
      color: spec.color,
      age: spec.delay,
      duration: spec.duration,
    });
  }

  // 18 radial celebratory burst needles shooting out behind #1 MVP
  const needleCount = 18;
  for (let i = 0; i < needleCount; i++) {
    if (state.needles.length >= MAX_CELEBRATION_NEEDLES) {
      state.needles.shift();
    }
    const baseAngle = (i / needleCount) * Math.PI * 2;
    const jitter = (rng() - 0.5) * 0.14;
    state.needles.push({
      angle: baseAngle + jitter,
      dist: 36 + rng() * 24,
      speed: 360 + rng() * 240,
      length: 34 + rng() * 34,
      color: i % 2 === 0 ? state.palette.shockwavePrimary : state.palette.shockwaveSecondary,
      age: 0,
      duration: 0.55 + rng() * 0.22,
    });
  }

  // Burst extra golden score medallions from MVP podium
  for (let i = 0; i < 12; i++) {
    if (state.coins.length >= MAX_CELEBRATION_COINS) {
      state.coins.shift();
    }
    state.coins.push(
      spawnCoin(state.width, state.height, 'MVP_BURST', state.anchorX, state.anchorY, rng)
    );
  }

  // Extra confetti shower burst
  for (let i = 0; i < 24; i++) {
    if (state.confetti.length >= MAX_CELEBRATION_CONFETTI) {
      state.confetti.shift();
    }
    state.confetti.push(
      spawnConfettiPiece(
        state.width,
        state.height,
        state.palette,
        'MVP_BURST',
        state.anchorX,
        state.anchorY,
        rng
      )
    );
  }
}

/**
 * Advances all celebration particles, rotating beams, spinning coins, sparks, and shockwaves.
 */
export function stepSettlementCelebration(
  state: SettlementCelebrationState,
  dtSec: number,
  elapsedMs: number,
  rng: () => number = Math.random
): void {
  const dt = Number.isFinite(dtSec) ? Math.max(0, Math.min(0.05, dtSec)) : 0;
  state.elapsedSec += dt;

  if (!state.mvpBurstFired && elapsedMs >= SETTLEMENT_REVEAL_TIMING_MS.mvpMs) {
    triggerMvpBurst(state, rng);
  }

  // Gentle periodic encore shockwave & coin sparkle every ~3.2s while settlement stays open
  if (state.mvpBurstFired && state.elapsedSec >= state.nextAmbientPulseSec) {
    state.nextAmbientPulseSec = state.elapsedSec + 3.2;
    state.mvpPulseEnergy = Math.max(state.mvpPulseEnergy, 0.55);
    if (state.shockwaves.length < MAX_CELEBRATION_SHOCKWAVES) {
      state.shockwaves.push({
        x: state.anchorX,
        y: state.anchorY,
        radius: 30,
        maxRadius: Math.min(state.width, state.height) * 0.48,
        lineWidth: 3.5,
        color: state.palette.shockwavePrimary,
        age: 0,
        duration: 0.9,
      });
    }
  }

  state.beamAngle += dt * 0.24;
  state.innerBeamAngle -= dt * 0.14;
  state.mvpPulseEnergy = Math.max(0, state.mvpPulseEnergy - dt * 1.15);

  // 1. Confetti ribbons
  const gravityConfetti = 260;
  for (let i = 0; i < state.confetti.length; i++) {
    const c = state.confetti[i];
    c.vy = Math.min(230, c.vy + gravityConfetti * dt);
    c.vx *= 1 - Math.min(0.5, dt * 1.35);
    c.tiltPhase += c.tiltSpeed * dt;
    c.flutterPhase += dt * 3.2;
    c.rotation += c.vRot * dt;
    c.x += (c.vx + Math.sin(c.flutterPhase) * c.flutterAmp) * dt;
    c.y += c.vy * dt;

    if (c.y > state.height + 28 || c.x < -48 || c.x > state.width + 48) {
      state.confetti[i] = spawnConfettiPiece(
        state.width,
        state.height,
        state.palette,
        'RAIN',
        state.anchorX,
        state.anchorY,
        rng
      );
    }
  }

  // Keep continuous festive density alive
  while (state.confetti.length < 52) {
    state.confetti.push(
      spawnConfettiPiece(
        state.width,
        state.height,
        state.palette,
        'RAIN',
        state.anchorX,
        state.anchorY,
        rng
      )
    );
  }

  // 2. Spinning golden score medallions / coins
  const gravityCoin = 300;
  for (let i = state.coins.length - 1; i >= 0; i--) {
    const coin = state.coins[i];
    coin.life += dt;
    coin.vy += gravityCoin * dt;
    coin.vx *= 1 - Math.min(0.3, dt * 0.45);
    coin.x += coin.vx * dt;
    coin.y += coin.vy * dt;
    coin.spinPhase += coin.spinSpeed * dt;

    if (coin.life >= coin.maxLife || coin.y > state.height + 36) {
      state.coins.splice(i, 1);
    }
  }

  while (state.coins.length < 14 && state.coins.length < MAX_CELEBRATION_COINS) {
    state.coins.push(
      spawnCoin(state.width, state.height, 'FOUNTAIN', state.anchorX, state.anchorY, rng)
    );
  }

  // 3. Rising starburst sparks
  for (let i = 0; i < state.sparks.length; i++) {
    const s = state.sparks[i];
    s.life += dt;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.twinklePhase += s.twinkleSpeed * dt;
    if (s.life >= s.maxLife || s.y < -20) {
      state.sparks[i] = spawnSpark(state.width, state.height, state.palette, rng, false);
    }
  }
  while (state.sparks.length < 34 && state.sparks.length < MAX_CELEBRATION_SPARKS) {
    state.sparks.push(spawnSpark(state.width, state.height, state.palette, rng, false));
  }

  // 4. Shockwave rings
  for (let i = state.shockwaves.length - 1; i >= 0; i--) {
    const ring = state.shockwaves[i];
    ring.age += dt;
    if (ring.age >= ring.duration) {
      state.shockwaves.splice(i, 1);
    } else if (ring.age >= 0) {
      const p = clamp01(ring.age / ring.duration);
      const eased = 1 - Math.pow(1 - p, 3);
      ring.radius = 20 + (ring.maxRadius - 20) * eased;
    }
  }

  // 5. Radial burst needles
  for (let i = state.needles.length - 1; i >= 0; i--) {
    const needle = state.needles[i];
    needle.age += dt;
    needle.dist += needle.speed * dt;
    needle.speed *= 1 - Math.min(0.4, dt * 2.4);
    if (needle.age >= needle.duration) {
      state.needles.splice(i, 1);
    }
  }
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  outerR: number,
  innerR: number
): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (i * Math.PI) / 4;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * Renders all 5 celebration visual layers onto the settlement backdrop `<canvas>`.
 * Strictly respects `state.isChroma`: zero `shadowBlur`, zero soft radial alpha halos,
 * and crisp opaque vector shapes in chroma mode.
 */
export function renderSettlementCelebration(
  ctx: CanvasRenderingContext2D,
  state: SettlementCelebrationState
): void {
  const { width, height, anchorX, anchorY, isChroma, palette } = state;
  ctx.clearRect(0, 0, width, height);

  const rayReach = Math.hypot(width, height) * 0.92;
  const beamIntensity = 0.78 + state.mvpPulseEnergy * 0.32;

  // 1. Rotating Golden/Camp Spotlight Beams behind the MVP Podium
  ctx.save();
  ctx.translate(anchorX, anchorY);
  const outerBeamCount = 8;
  for (let i = 0; i < outerBeamCount; i++) {
    const centerA = state.beamAngle + (i * Math.PI * 2) / outerBeamCount;
    const halfSpread = i % 2 === 0 ? 0.155 : 0.095;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, rayReach, centerA - halfSpread, centerA + halfSpread);
    ctx.closePath();

    if (isChroma) {
      ctx.globalAlpha = 1;
      ctx.fillStyle =
        i % 2 === 0 ? palette.chromaBeamPrimary : palette.chromaBeamSecondary;
      ctx.fill();
    } else {
      const grad = ctx.createLinearGradient(
        0,
        0,
        Math.cos(centerA) * rayReach,
        Math.sin(centerA) * rayReach
      );
      const isPrimary = i % 2 === 0;
      const baseHex = isPrimary ? palette.beamPrimary : palette.beamSecondary;
      ctx.globalAlpha = (isPrimary ? 0.18 : 0.11) * beamIntensity;
      grad.addColorStop(0, baseHex);
      grad.addColorStop(0.55, baseHex);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fill();
    }
  }

  // Counter-rotating inner golden crown rays (non-chroma luminous accent)
  if (!isChroma) {
    const innerCount = 6;
    const innerReach = Math.min(width, height) * 0.44;
    for (let i = 0; i < innerCount; i++) {
      const centerA = state.innerBeamAngle + (i * Math.PI * 2) / innerCount;
      const halfSpread = 0.065;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, innerReach, centerA - halfSpread, centerA + halfSpread);
      ctx.closePath();
      const grad = ctx.createLinearGradient(
        0,
        0,
        Math.cos(centerA) * innerReach,
        Math.sin(centerA) * innerReach
      );
      ctx.globalAlpha = 0.16 * beamIntensity;
      grad.addColorStop(0, '#FFF3B0');
      grad.addColorStop(0.6, palette.beamPrimary);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // Warm radial MVP podium aura (strictly skipped in chroma!)
    const auraRadius = Math.min(width, height) * (0.28 + state.mvpPulseEnergy * 0.08);
    const aura = ctx.createRadialGradient(0, 0, 10, 0, 0, auraRadius);
    aura.addColorStop(0, 'rgba(255, 224, 130, 0.34)');
    aura.addColorStop(0.45, 'rgba(255, 209, 102, 0.14)');
    aura.addColorStop(1, 'rgba(255, 209, 102, 0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, 0, auraRadius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 2. MVP Burst Shockwaves & Radial Star Needles
  for (const ring of state.shockwaves) {
    if (ring.age < 0) continue;
    const p = clamp01(ring.age / ring.duration);
    if (isChroma && p > 0.88) continue;
    ctx.save();
    ctx.globalAlpha = isChroma ? 1 : (1 - p) * 0.85;
    ctx.strokeStyle = ring.color;
    ctx.lineWidth = Math.max(1.5, ring.lineWidth * (1 - p * 0.68));
    ctx.beginPath();
    ctx.arc(ring.x, ring.y, ring.radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  for (const needle of state.needles) {
    const p = clamp01(needle.age / needle.duration);
    if (isChroma && p > 0.82) continue;
    const x1 = anchorX + Math.cos(needle.angle) * needle.dist;
    const y1 = anchorY + Math.sin(needle.angle) * needle.dist;
    const segLen = needle.length * (1 - p * 0.45);
    const x2 = x1 + Math.cos(needle.angle) * segLen;
    const y2 = y1 + Math.sin(needle.angle) * segLen;
    ctx.save();
    ctx.globalAlpha = isChroma ? 1 : (1 - p) * 0.92;
    ctx.strokeStyle = needle.color;
    ctx.lineWidth = Math.max(1.5, 3.2 * (1 - p * 0.5));
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Rising Starburst Sparks
  for (const spark of state.sparks) {
    const lifeFrac = clamp01(spark.life / spark.maxLife);
    const fade =
      lifeFrac < 0.18
        ? lifeFrac / 0.18
        : lifeFrac > 0.75
          ? (1 - lifeFrac) / 0.25
          : 1;
    const twinkle = 0.62 + 0.38 * Math.sin(spark.twinklePhase);
    const r = spark.size * twinkle * (isChroma ? Math.max(0.45, fade) : 1);
    if (r < 1.2) continue;

    ctx.save();
    ctx.globalAlpha = isChroma ? 1 : clamp01(fade * twinkle * 0.92);
    ctx.fillStyle = spark.color;
    drawFourPointStar(ctx, spark.x, spark.y, r, r * 0.32);
    ctx.restore();
  }

  // 4. Spinning Golden Score Medallions / Coins
  for (const coin of state.coins) {
    const lifeFrac = clamp01(coin.life / coin.maxLife);
    const fade = lifeFrac > 0.8 ? (1 - lifeFrac) / 0.2 : 1;
    if (isChroma && fade < 0.2) continue;

    const flipX = Math.cos(coin.spinPhase);
    const absFlipX = Math.max(0.18, Math.abs(flipX));
    const r = coin.radius;

    ctx.save();
    ctx.translate(coin.x, coin.y);
    ctx.globalAlpha = isChroma ? 1 : clamp01(fade * 0.95);
    ctx.scale(absFlipX, 1);

    // Outer metallic rim
    ctx.fillStyle = palette.coinRim;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();

    // Inner gold face
    ctx.fillStyle = palette.coinFill;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
    ctx.fill();

    // Specular diagonal crescent highlight
    if (absFlipX > 0.45) {
      ctx.fillStyle = palette.coinHighlight;
      ctx.beginPath();
      ctx.arc(-r * 0.24, -r * 0.24, r * 0.24, 0, Math.PI * 2);
      ctx.fill();
    }

    // Center pure score emblem (4-point star or crisp plus sign — zero currency symbols)
    ctx.fillStyle = palette.coinGlyph;
    if (coin.glyph === 'STAR') {
      drawFourPointStar(ctx, 0, 0, r * 0.46, r * 0.18);
    } else {
      const arm = r * 0.42;
      const thick = Math.max(1.6, r * 0.18);
      ctx.fillRect(-arm, -thick * 0.5, arm * 2, thick);
      ctx.fillRect(-thick * 0.5, -arm, thick, arm * 2);
    }
    ctx.restore();
  }

  // 5. Continuous Tumbling Confetti Ribbons
  for (const c of state.confetti) {
    const tiltScale = Math.max(0.22, Math.abs(Math.cos(c.tiltPhase)));
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(c.rotation);
    ctx.scale(1, tiltScale);
    ctx.globalAlpha = isChroma ? 1 : 0.94;
    ctx.fillStyle = c.color;
    if (c.shape === 'DIAMOND') {
      const hw = c.width * 0.55;
      const hh = c.height * 0.85;
      ctx.beginPath();
      ctx.moveTo(0, -hh);
      ctx.lineTo(hw, 0);
      ctx.lineTo(0, hh);
      ctx.lineTo(-hw, 0);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillRect(-c.width * 0.5, -c.height * 0.5, c.width, c.height);
    }
    ctx.restore();
  }
}

/**
 * Helper for safe inline spring reveal transitions (GPU-composited transform & opacity only).
 */
export function getRevealTransitionStyle(
  visible: boolean,
  variant: 'SLAM' | 'SPRING' | 'SLIDE' = 'SPRING'
): {
  opacity: number;
  transform: string;
  transition: string;
} {
  if (visible) {
    return {
      opacity: 1,
      transform: 'translate3d(0, 0, 0) scale(1)',
      transition:
        variant === 'SLAM'
          ? 'opacity 220ms cubic-bezier(0.16, 1, 0.3, 1), transform 340ms cubic-bezier(0.22, 1.24, 0.36, 1)'
          : variant === 'SPRING'
            ? 'opacity 240ms cubic-bezier(0.16, 1, 0.3, 1), transform 400ms cubic-bezier(0.22, 1.28, 0.36, 1)'
            : 'opacity 260ms ease-out, transform 360ms cubic-bezier(0.16, 1, 0.3, 1)',
    };
  }

  return {
    opacity: 0,
    transform:
      variant === 'SLAM'
        ? 'translate3d(0, -16px, 0) scale(1.04)'
        : variant === 'SPRING'
          ? 'translate3d(0, 24px, 0) scale(0.84)'
          : 'translate3d(0, 16px, 0) scale(0.97)',
    transition: 'none',
  };
}
