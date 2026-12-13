import { ALLOWED_LEVERAGES, ECONOMY, type LeverageOption } from './constants.js';
import { stripInvisibleChars } from './safety.js';

export type CommandType =
  | 'BUY'
  | 'SHORT'
  | 'CLOSE'
  | 'FLIP'
  | 'SET_LEVERAGE'
  | 'REVIVE'
  | 'QUERY'
  | 'VOTE'
  | 'CHEER';

export interface ParsedCommand {
  type: CommandType;
  /** Two-tier 500 / 1,000 unit count (1 = 500 score unit, 2 = 1,000 score max cap) */
  units?: 1 | 2;
  /** True when a CLOSE command closes the entire active position (`33` / `收` / `落袋`) */
  closeAll?: boolean;
  /** Fraction of available round score or active stance (0.1 to 1.0) */
  ratio?: number;
  /** Optional explicit multiplier silently tolerated from legacy commands */
  leverage?: LeverageOption;
  /** Whether the user explicitly requested full-power charge */
  allIn?: boolean;
  /** Target side for FLIP when explicitly stated */
  targetSide?: 'LONG' | 'SHORT';
  /** Vote index (0, 1, 2) for next-round meme index poll */
  voteIndex?: number;
  /** Safe cheer text for avatar jump bubble */
  cheerText?: string;
  /** Original trimmed text (NEVER echo raw text directly onto stage; use clean system copy!) */
  raw: string;
}

const MAX_RAW_COMMAND_CHARS = 256;

function normalizeInput(raw: string): string {
  return stripInvisibleChars(raw)
    .normalize('NFKC')
    .trim()
    .replace(/[！!？?，,。.、~～@#$^&*()_+=\-[\]{}|\\:;"'<>`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLeverage(text: string): LeverageOption | undefined {
  const match = text.match(/(10|5|2|1)\s*(?:倍|x|X)/i);
  if (match) {
    const num = Number(match[1]) as LeverageOption;
    if ((ALLOWED_LEVERAGES as readonly number[]).includes(num)) return num;
  }
  if (/十倍/.test(text)) return 10;
  if (/五倍/.test(text)) return 5;
  if (/两倍|二倍|双倍/.test(text)) return 2;
  if (/一倍/.test(text)) return 1;
  return undefined;
}

function extractRatio(text: string): { ratio?: number; allIn: boolean } {
  if (
    /全火力|满格|梭哈|满仓|全仓|all\s*in|满上|全买涨|满买涨|全买跌|满买跌|全买|全多|全涨|全空|全跌|全砸|全平|全收|清仓|全红|满红|全蓝|满蓝|全压|全锁|全冲|全上冲|满上冲|全下压|满下压/i.test(
      text
    )
  ) {
    return { ratio: 1, allIn: true };
  }
  const pctMatch = text.match(/(\d{1,3})\s*%/);
  if (pctMatch) {
    const pct = Math.min(100, Math.max(10, Number(pctMatch[1])));
    return { ratio: pct / 100, allIn: pct >= 99 };
  }
  if (/半仓|一半|5成|五成/.test(text)) return { ratio: 0.5, allIn: false };
  if (/轻仓|三成|3成|四分之一/.test(text)) return { ratio: 0.25, allIn: false };
  if (/重仓|八成|8成|七成|7成/.test(text)) return { ratio: 0.8, allIn: false };
  return { ratio: undefined, allIn: false };
}

/**
 * Parses raw Douyin danmaku text into a structured game command.
 *
 * V2 core simplified stage mapping:
 * - `1` / `多` / `涨` / `拉升` / `看涨` / `抄底` => `BUY`
 * - `2` / `空` / `跌` / `砸盘` / `看跌` => `SHORT`
 * - `3` / `收` / `落袋` / `撤` / `跑` / `平` / `卖` => `CLOSE`
 *
 * Silently tolerates legacy phrases (`买`/`做多`/`做空`/`平仓`/`梭哈`/`满仓`/`反手`/`查`/`复活`/`选1/2/3`)
 * in the backend ONLY — callers MUST emit sanitized green-label battle reports, never echoing raw words.
 */
export function parseDanmakuCommand(rawText: string): ParsedCommand | null {
  if (typeof rawText !== 'string' || rawText.length > MAX_RAW_COMMAND_CHARS) return null;

  const raw = stripInvisibleChars(rawText).trim();
  if (!raw || raw.length > 48) return null;

  const norm = normalizeInput(raw);
  const lower = norm.toLowerCase();
  if (!norm) return null;

  // 1. Intuitive two-tier digit-count & stage-prompted hotkey commands:
  //    `1` / `扣1` / `1买涨` / `1上冲` => 1 unit (500), `11`/`1 1`/`扣11`/`11买涨` => 2 units (1,000 cap)
  //    `2` / `扣2` / `2买跌` / `2下压` => 1 unit (500), `22`/`2 2`/`扣22`/`22买跌` => 2 units (1,000 cap)
  //    `3` / `扣3` / `3落袋` / `3锁分` => close 1 unit (500), `33`/`3 3`/`扣33`/`33落袋` => close full position
  if (/^(?:扣\s*)?(?:1\s*){2,}(?:买涨队|买涨|看涨|上冲队|上冲阵营|上冲|多|涨|红队|红|冲锋|冲)?$/.test(norm)) {
    return { type: 'BUY', units: 2, ratio: 1, allIn: true, raw };
  }
  if (
    /^(?:扣\s*)?1\s*(?:买涨队|买涨|看涨|上冲队|上冲阵营|上冲|多|涨|红队|红|冲锋|冲)?$/.test(norm) ||
    lower === 'b' ||
    lower === 'buy' ||
    lower === 'long' ||
    lower === 'up'
  ) {
    return { type: 'BUY', units: 1, ratio: ECONOMY.DEFAULT_ORDER_PCT, raw };
  }
  if (/^(?:扣\s*)?(?:2\s*){2,}(?:买跌队|买跌|看跌|下压队|下压阵营|下压|空|跌|绿队|绿|蓝队|蓝|压制|压)?$/.test(norm)) {
    return { type: 'SHORT', units: 2, ratio: 1, allIn: true, raw };
  }
  if (
    /^(?:扣\s*)?2\s*(?:买跌队|买跌|看跌|下压队|下压阵营|下压|空|跌|绿队|绿|蓝队|蓝|压制|压)?$/.test(norm) ||
    lower === 'short' ||
    lower === 'bear' ||
    lower === 'down'
  ) {
    return { type: 'SHORT', units: 1, ratio: ECONOMY.DEFAULT_ORDER_PCT, raw };
  }
  if (/^(?:扣\s*)?(?:3\s*){2,}(?:落袋|收分|锁分|收|锁|平|卖)?$/.test(norm)) {
    return { type: 'CLOSE', units: 2, closeAll: true, ratio: 1, raw };
  }
  if (/^(?:扣\s*)?3\s*(?:落袋|收分|锁分|收|锁|平|卖)?$/.test(norm)) {
    return { type: 'CLOSE', units: 1, closeAll: false, ratio: 1, raw };
  }
  if (lower === 's' || lower === 'sell' || lower === 'close') {
    return { type: 'CLOSE', units: 2, closeAll: true, ratio: 1, raw };
  }

  // 2. Next-round track voting (`投1`, `选2`, `选A`, `投票3`)
  const voteMatch = norm.match(/^(?:投|选|投票|换赛道|换股)\s*([123aAbBcC])$/);
  if (voteMatch) {
    const token = voteMatch[1].toUpperCase();
    const map: Record<string, number> = { '1': 0, A: 0, '2': 1, B: 1, '3': 2, C: 2 };
    return { type: 'VOTE', voteIndex: map[token] ?? 0, raw };
  }

  // 3. Delivery cooldown return (`复活`, `重生`, `下班`, `脱袍`, `返场`, legacy `下山`/`下天台`)
  // Removed forbidden terms: `借钱`, `贷款`.
  if (/复活|重生|下班|脱袍|收工|跑完单|下山|下天台|返场|救命|回血|东山再起|revive/i.test(norm)) {
    return { type: 'REVIVE', raw };
  }

  // 4. Score & rank query (`积分`, `积分查询`, `查询积分`, `查`, `查分`, `查积分`, `查我的积分`, `查一下积分`, `查下分`, `查查分`, `查询`, `多少分`, `多少积分`, `分数查询`, `战绩查询`, `扣查`, `扣积分`, `我的积分`, `看积分`, `查我的`, `余额`, `战绩`)
  if (
    /^(?:扣\s*)?(?:(?:查|查询|查一下|查下|查查|看|看一下|看下|看看)\s*(?:我的\s*)?(?:积分|分数|分|资产|仓|战绩|排名|余额)|(?:积分|分数|战绩|余额|排名)\s*查询|(?:我|还有|我有)?\s*多少\s*(?:积分|分)|查|查询|查我的|我的积分|我的分数|资产|持仓|战绩|排名|我的|余额|积分|rank|me)$/i.test(
      norm
    )
  ) {
    return { type: 'QUERY', raw };
  }

  const leverage = extractLeverage(norm);
  const { ratio, allIn } = extractRatio(norm);

  // 5. Flip camp (`换队`, `翻红`, `翻绿`, `翻蓝`, `掉头`, plus legacy `反手`/`翻多`/`翻空`)
  if (/反手|翻多|翻空|翻红|翻绿|翻蓝|换队|掉头/.test(norm)) {
    const targetSide = /翻空|翻绿|翻蓝|反手.*(?:空|跌|绿|蓝|下压)|换.*(?:绿|蓝|下压|买跌)/.test(norm)
      ? 'SHORT'
      : /翻多|翻红|反手.*(?:多|涨|红|上冲)|换.*(?:红|上冲|买涨)/.test(norm)
        ? 'LONG'
        : undefined;
    return { type: 'FLIP', targetSide, leverage, raw };
  }

  // 6. Down / Bear Camp (`2`, `买跌`, `买跌队`, `下压`, `下压队`, `压`, `压制`, `绿队`, `蓝`/`蓝队`, plus legacy `空`/`跌`/`砸盘`/`看跌`/`做空`/`卖空`)
  // Checked BEFORE CLOSE and BUY so `买跌`, `全买跌`, `卖空`, `加仓空`, `满上空`, `5倍空`, `全砸`, `下压`, `蓝队压制` resolve as SHORT.
  // Carefully avoids false positives like `空仓` (close), `空调`, `低空`, `太空`, `没空`, `别跌了`, `蓝天`, `蓝牙`, `压力`.
  const isShortIntent =
    /做空|卖空|看空|看跌|买跌队|买跌|全买跌|满买跌|砸盘|空头|放空|开空|追空|加空|补空|加仓空|满上空|满仓空|梭哈空|全仓空|全空|全跌|全砸|干空|冲空|全火力空|全火力砸|下压|绿队|蓝队|压制|全蓝|满蓝|全压|满压|全火力压|全火力蓝|(?:^|\s|倍|x|X|%|仓|成|半|全|满|重|轻|上|哈|干|冲|扣)(?:空|跌|蓝|压)(?:$|[\s空跌蓝压\d%倍xX半一全满轻重])/.test(
      norm
    );
  if (isShortIntent) {
    const hasExplicitPct = ratio !== undefined && !allIn;
    const isDoubleShort = allIn || /^(?:空{2,}|跌{2,}|蓝{2,}|压{2,}|(?:下压){2,}|(?:买跌){2,})$/.test(norm);
    return {
      type: 'SHORT',
      units: hasExplicitPct ? undefined : isDoubleShort ? 2 : 1,
      ratio: ratio ?? (isDoubleShort ? 1 : ECONOMY.DEFAULT_ORDER_PCT),
      leverage,
      allIn: isDoubleShort,
      raw,
    };
  }

  // 7. Close / Lock score (`3`, `33`, `落袋`, `锁`, `锁分`, `收`, `收分`, `锁定积分`, `撤`, `跑`, plus legacy `平`/`卖`/`平仓`/`清仓`/`空仓`)
  // Checked BEFORE BUY so `全平` / `清仓` / `半仓卖` do not fall into BUY.
  // Carefully avoids false positives like `收到`, `收获`, `水平`, `解锁`, `门锁`, `连锁`.
  const isCloseIntent =
    /平仓|清仓|空仓|止盈|止损|落袋|锁分|收分|锁定积分|跑路|快跑|撤退|出货|全卖|全平|全收|全锁|满锁|卖一半|平一半|卖出|(?:^|\s|%|仓|成|半|全|满|轻|重|一|扣)(?:收|锁|卖|平|跑|撤)(?:$|[\s收锁卖平跑撤\d%一全半])/.test(
      norm
    );
  if (isCloseIntent) {
    const hasExplicitPartial = ratio !== undefined && !allIn;
    return {
      type: 'CLOSE',
      units: hasExplicitPartial ? undefined : 2,
      closeAll: !hasExplicitPartial,
      ratio: ratio ?? 1,
      raw,
    };
  }

  // 8. Up / Bull Camp (`1`, `11`, `买涨`, `买涨队`, `上冲`, `上冲队`, `红`, `红队`, `冲`, `冲锋`, plus legacy `多`/`涨`/`拉升`/`看涨`/`抄底`/`买`/`做多`/`梭哈`/`满仓`)
  // Carefully avoids false positives like `多谢`, `多少`, `会涨吗`, `小红`, `网红`, `红心`, `冲冲冲` (CHEER), `冲啊` (CHEER), `冲顶` (CHEER).
  const isBuyIntent =
    /做多|买入|抄底|拉升|看涨|买涨队|买涨|全买涨|满买涨|加仓|追涨|追多|建仓|看多|多头|开多|补仓|加多|全火力|梭哈|满仓|全仓|all\s*in|满上|全买|全多|全涨|干多|冲多|上冲|红队|冲锋|全红|满红|全冲|满冲|^(?:扣\s*)?冲$|(?:^|\s|倍|x|X|%|仓|成|半|全|满|重|轻|扣)(?:买|多|涨|干|红)(?:$|[\s买多涨干红\d%倍xX半一全满轻重])|(?:倍|x|X|%|仓|成|半|全|满|重|轻)冲(?:$|[\s\d%倍xX半一全满轻重])/i.test(
      norm
    );
  if (isBuyIntent) {
    const hasExplicitPct = ratio !== undefined && !allIn;
    const isDoubleBuy = allIn || /^(?:多{2,}|涨{2,}|买{2,}|红{2,}|(?:上冲){2,}|(?:买涨){2,})$/.test(norm);
    return {
      type: 'BUY',
      units: hasExplicitPct ? undefined : isDoubleBuy ? 2 : 1,
      ratio: ratio ?? (isDoubleBuy ? 1 : ECONOMY.DEFAULT_ORDER_PCT),
      leverage,
      allIn: isDoubleBuy,
      raw,
    };
  }

  // 9. Silent numeric multiplier adjustment (`10倍`, `5倍`, `2倍`, `1倍`)
  if (leverage !== undefined) {
    return {
      type: 'SET_LEVERAGE',
      leverage,
      raw,
    };
  }

  // 10. Clean hype cheers (removed forbidden words: `牛逼`, `牛批`, `发财`, `暴富`)
  if (/^(?:666+|起飞|冲冲冲|冲啊|芜湖|太刺激了|绝了|稳了|冲顶|深V|逆转|过山车)$/i.test(norm)) {
    return {
      type: 'CHEER',
      cheerText: norm.slice(0, 12),
      raw,
    };
  }

  return null;
}

export interface CommandHelpItem {
  cmd: string;
  label: string;
  desc: string;
  camp: 'BULL' | 'BEAR' | 'CASH';
}

/** Ultra-clean 3-pill stage command strip */
export const COMMAND_HELP_ITEMS: readonly CommandHelpItem[] = [
  { cmd: '1 买涨', label: '1 买涨', desc: '买涨队', camp: 'BULL' },
  { cmd: '2 买跌', label: '2 买跌', desc: '买跌队', camp: 'BEAR' },
  { cmd: '3 落袋', label: '3 落袋', desc: '锁定积分', camp: 'CASH' },
] as const;
