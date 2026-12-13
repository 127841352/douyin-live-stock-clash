import {
  DEFAULT_ANONYMOUS_NAME,
  type StageBgMode,
  type StageLayoutMode,
  type StageUrlOptions,
} from '@livestock/shared';

export function formatPrice(value: number): string {
  if (!Number.isFinite(value)) return '100.00';
  return value.toFixed(2);
}

export function formatSignedPct(pct: number, decimals = 2): string {
  if (!Number.isFinite(pct)) return '+0.00%';
  const val = pct * 100;
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(decimals)}%`;
}

/**
 * Formats virtual arena scores as crisp 3–4 digit integers (e.g. `1,000 分`, `+240 分`).
 * Strictly pure virtual score points with zero currency symbols or oversized unit suffixes.
 */
export function formatPoints(amount: number, signed = false, withUnit = true): string {
  if (!Number.isFinite(amount)) return withUnit ? '0 分' : '0';
  const rounded = Math.round(amount);
  const sign = signed ? (rounded > 0 ? '+' : rounded < 0 ? '-' : '') : rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  const numStr =
    abs >= 100_000
      ? `${(abs / 1_000).toFixed(1)}K`
      : abs.toLocaleString('en-US');
  return withUnit ? `${sign}${numStr} 分` : `${sign}${numStr}`;
}

/** Compact score label without space for tight badges and floating canvas popups (e.g. `+240分`). */
export function formatCompactScore(amount: number, signed = false): string {
  if (!Number.isFinite(amount)) return '0分';
  const rounded = Math.round(amount);
  const sign = signed ? (rounded > 0 ? '+' : rounded < 0 ? '-' : '') : rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  const numStr =
    abs >= 100_000
      ? `${(abs / 1_000).toFixed(1)}K`
      : abs.toLocaleString('en-US');
  return `${sign}${numStr}分`;
}

export function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function truncateName(name: string, maxChars = 6): string {
  if (!name) return DEFAULT_ANONYMOUS_NAME;
  const chars = Array.from(name);
  if (chars.length <= maxChars) return name;
  return `${chars.slice(0, maxChars).join('')}…`;
}

export function parseStageUrlOptions(search: string): StageUrlOptions {
  const params = new URLSearchParams(search);
  // Locked to 9:16 Douyin mobile vertical stage (gracefully ignores ?layout=landscape)
  const layout: StageLayoutMode = 'vertical';

  const rawBg = params.get('bg');
  const bg: StageBgMode =
    rawBg === 'transparent' || rawBg === 'chroma' ? rawBg : 'dark';

  const rawAudio = params.get('audio');
  const audio = rawAudio === '0' || rawAudio === 'false' ? false : true;

  const rawSafezone = params.get('safezone');
  const safezone = rawSafezone === '1' || rawSafezone === 'true';

  const rawObs = params.get('obs');
  const obs = rawObs === '1' || rawObs === 'true';

  const rawHd = params.get('hd');
  const hd: 1 | 2 | undefined = rawHd === '2' ? 2 : rawHd === '1' ? 1 : undefined;

  return hd !== undefined
    ? { layout, bg, audio, safezone, obs, hd }
    : { layout, bg, audio, safezone, obs };
}

export function buildStageQueryString(opts: StageUrlOptions): string {
  const params = new URLSearchParams();
  params.set('layout', 'vertical');
  params.set('bg', opts.bg);
  params.set('audio', opts.audio ? '1' : '0');
  if (opts.safezone) params.set('safezone', '1');
  if (opts.obs) params.set('obs', '1');
  if (opts.hd === 2 || opts.hd === 1) params.set('hd', String(opts.hd));
  return params.toString();
}
