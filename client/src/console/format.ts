export function formatPrice(price: number | undefined | null): string {
  if (price === undefined || price === null || !Number.isFinite(price)) return '--';
  return price.toFixed(2);
}

export function formatIndexPoints(price: number | undefined | null): string {
  if (price === undefined || price === null || !Number.isFinite(price)) return '--';
  return `${price.toFixed(2)} 点`;
}

export function formatSignedPct(ratio: number | undefined | null, decimals = 2): string {
  if (ratio === undefined || ratio === null || !Number.isFinite(ratio)) return '--';
  const pct = ratio * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(decimals)}%`;
}

/**
 * Formats virtual arena scores as crisp integer points (ZERO currency symbols or big-money units).
 */
export function formatPoints(amount: number | undefined | null, signed = false): string {
  if (amount === undefined || amount === null || !Number.isFinite(amount)) return '--';
  const rounded = Math.round(amount);
  const abs = Math.abs(rounded);
  const sign = rounded < 0 ? '-' : signed && rounded > 0 ? '+' : '';
  return `${sign}${abs.toLocaleString('zh-CN')} 分`;
}

export function formatCompactNumber(value: number | undefined | null): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return '0';
  const rounded = Math.round(value);
  if (Math.abs(rounded) >= 100_000) {
    return `${(rounded / 1_000).toFixed(1)}K`;
  }
  return rounded.toLocaleString('zh-CN');
}

export function formatCountdown(sec: number | undefined | null): string {
  if (sec === undefined || sec === null || !Number.isFinite(sec)) return '00:00';
  const clamped = Math.max(0, Math.ceil(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatClockTime(ts: number | undefined | null): string {
  if (!ts || !Number.isFinite(ts)) return '--:--:--';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatDateTimeShort(ts: number | undefined | null): string {
  if (!ts || !Number.isFinite(ts)) return '--';
  const d = new Date(ts);
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${mo}-${da} ${hh}:${mm}`;
}

/**
 * 100% compliant fun workplace-roast & gamer/TA nicknames for Host Console interactive testing
 * (ZERO real markets, money units, self-harm, profanity, or military terms).
 */
export const SAMPLE_VIEWER_NAMES = [
  '反画饼先锋',
  '改稿第八版',
  '工位摸鱼王',
  '发际线守卫',
  '早八受难人',
  '冰美式续命哥',
  '拼好饭凑单王',
  '排位连跪侠',
  '相亲反吹牛办',
  '哈基米铲屎官',
  '周末赖床冠军',
  '前任吃瓜群众',
  '带薪发呆课代表',
  '会议室隐身侠',
  '周报文学大师',
  '上冲先锋阿强',
  '能量画图师',
  '烈焰小仙女',
  '烤冷面上冲王',
  '深夜吃瓜下压哥',
  '黄袍外卖侠',
  '深V逆转大师',
  '节奏带飞哥',
  '全糖去冰上冲姐',
  '摸鱼玩家小陈',
  '落袋稳健姐',
  '深V狙击手',
  '突刺反击王',
  '三角突破手',
  '哈基米护盾侠',
  '排位逆风翻局',
] as const;

let lastPickedIdx = -1;

export function generateRandomChineseNickname(): string {
  let idx = Math.floor(Math.random() * SAMPLE_VIEWER_NAMES.length);
  if (idx === lastPickedIdx) {
    idx = (idx + 1) % SAMPLE_VIEWER_NAMES.length;
  }
  lastPickedIdx = idx;
  return SAMPLE_VIEWER_NAMES[idx];
}

export function deriveConsoleUserId(nickname: string): string {
  const trimmed = nickname.trim() || '测试玩家';
  // Deterministic FNV-1a lightweight hash so repeated actions with the same nickname act on the same trader
  let hash = 2166136261;
  for (let i = 0; i < trimmed.length; i++) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `host_${(hash >>> 0).toString(36)}`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy execCommand fallback
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
