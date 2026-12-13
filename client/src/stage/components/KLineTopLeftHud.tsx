import { memo, useEffect, useRef, useState } from 'react';
import {
  containsForbiddenStageText,
  formatShortViewerId,
  sanitizeChatText,
  sanitizeDisplayName,
  type AutoReplyItem,
  type GameStateSnapshot,
  type StageBgMode,
  type StageEffectEvent,
  type TradeFeedItem,
} from '@livestock/shared';
import type { StageEffectListener } from '../../net/useStageSocket';
import { truncateName } from '../formatters';

export interface KLineTopLeftHudProps {
  snapshot: GameStateSnapshot;
  bg: StageBgMode;
  subscribeEffects: (listener: StageEffectListener) => () => void;
}

export interface EffectAutoReplyState {
  roundKey: string;
  reply: AutoReplyItem;
}

export type ClashMomentumVerdict = '上冲压制' | '下压压制' | '势均力敌';

export interface ClashPulseSummary {
  buy10s: number;
  sell10s: number;
  verdict: ClashMomentumVerdict;
  tone: 'bull' | 'bear' | 'even';
}

export const KLINE_HUD_IDLE_PROMPT = '公屏问「怎么玩」或发弹幕互动，AI嘴替秒回翻牌！';
export const KLINE_HUD_EMPTY_FEED_PROMPT = '⚡ 等待本局首波冲锋 · 扣 1 买涨 / 2 买跌进场！';
export const KLINE_HUD_SAFE_REPLY_FALLBACK = '扣 1 买涨 · 扣 2 买跌！';
export const KLINE_HUD_SAFE_TOPIC_FALLBACK = '互动翻牌';
export const KLINE_HUD_IDLE_ROTATE_MS = 8_000;
export const KLINE_HUD_REPLY_TTL_MS = 4_200;
export const KLINE_HUD_SCORE_TTL_MS = 5_500;
export const KLINE_HUD_TYPEWRITER_CHAR_MS = 16;

export function buildHudRoundKey(
  snapshot: Pick<GameStateSnapshot, 'roundId' | 'roundStartedAt' | 'stock'>
): string {
  return `${snapshot.roundId}:${snapshot.roundStartedAt ?? 0}:${snapshot.stock.code}`;
}

export function sanitizeHudCopy(
  text: string | undefined | null,
  fallback: string,
  maxChars = 64
): string {
  if (typeof text !== 'string') return fallback;
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  if (!containsForbiddenStageText(trimmed)) {
    const chars = Array.from(trimmed);
    return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('')}…` : trimmed;
  }
  const scrubbed = sanitizeChatText(trimmed, maxChars);
  if (!scrubbed || scrubbed === '[已过滤]' || containsForbiddenStageText(scrubbed)) {
    return fallback;
  }
  return scrubbed;
}

export function sanitizeHudNickname(nickname: string | undefined | null): string {
  const safe = sanitizeDisplayName(nickname);
  return truncateName(safe, 8);
}

export function resolveHudViewerShortId(userId: string | undefined | null): string | null {
  return typeof userId === 'string' && userId.trim() ? formatShortViewerId(userId) : null;
}

/**
 * Compresses any AutoReplyItem into an ultra-short, single-line giant-font punchline
 * (<= ~14–19 chars, 100% green-label compliant) for instant 9:16 mobile readability.
 */
export function formatShortAutoReply(
  reply: Pick<AutoReplyItem, 'topic' | 'replyText'>
): string {
  switch (reply.topic) {
    case 'HOW_TO_PLAY':
      return '首发领1000分！1买涨·2买跌·3落袋';
    case 'ROAST_BOSS':
      return '拆穿大饼！扣2买跌冲！';
    case 'BULL_CALL':
      return '买涨点火！扣1冲锋！';
    case 'BEAR_CALL':
      return '买跌集合！扣2发力！';
    case 'MOUNTAIN_SOS':
      return '黄袍加身！点赞秒返场！';
    case 'SCORE_CHECK': {
      const safeText = sanitizeHudCopy(reply.replyText, '', 64);
      const scoreMatch = safeText.match(/(\d[\d,.]*[Kk]?)\s*分/);
      const rankHashMatch = safeText.match(/#(\d{1,4})/);
      const rankZhMatch = safeText.match(/第\s*(\d{1,4})\s*名/);
      const scorePart = scoreMatch ? `${scoreMatch[1]}分` : '';
      const rankNum = rankHashMatch?.[1] ?? rankZhMatch?.[1];
      const rankPart = rankNum ? `#${rankNum}` : '';
      if (scorePart && rankPart) {
        return sanitizeHudCopy(`${scorePart} ${rankPart}！`, '战绩已亮屏！', 16);
      }
      if (scorePart) {
        return sanitizeHudCopy(`战绩 ${scorePart}！`, '战绩已亮屏！', 16);
      }
      if (rankPart) {
        return sanitizeHudCopy(`当前 ${rankPart} 冲榜中！`, '战绩已亮屏！', 16);
      }
      return '战绩已亮屏！';
    }
    case 'GIFT_THANKS':
      return '感谢大佬强力助威！';
    case 'HYPE_BANTER':
      return '扣 1 买涨 · 扣 2 买跌！';
    default:
      return sanitizeHudCopy(reply.replyText, KLINE_HUD_SAFE_REPLY_FALLBACK, 14);
  }
}

/**
 * Returns true only while an active auto-reply is within the 4.2s pop-in display window.
 */
export function isAutoReplyFresh(
  reply: AutoReplyItem | null,
  serverTime: number,
  ttlMs = KLINE_HUD_REPLY_TTL_MS
): boolean {
  if (!reply) return false;
  if (!Number.isFinite(serverTime) || !Number.isFinite(reply.timestamp)) return true;
  const ageMs = serverTime - reply.timestamp;
  return ageMs <= ttlMs;
}

/**
 * Resolves the freshest active AutoReplyItem across live `stage:effect` (`AUTO_REPLY`)
 * and 250ms `snapshot.autoReplies?.[0]`, resetting cleanly on round switches or `GO_LIVE_CLEAN`.
 */
export function resolveActiveAutoReply(params: {
  snapshot: Pick<
    GameStateSnapshot,
    'roundId' | 'roundStartedAt' | 'stock' | 'serverTime' | 'autoReplies'
  >;
  effectState: EffectAutoReplyState | null;
  prevSnapshotHadReplies: boolean;
}): AutoReplyItem | null {
  const { snapshot, effectState, prevSnapshotHadReplies } = params;
  const roundKey = buildHudRoundKey(snapshot);
  const snapshotReplies = snapshot.autoReplies ?? [];
  const snapshotTop = snapshotReplies[0] ?? null;

  // If snapshot previously carried replies and just became empty (e.g. GO_LIVE_CLEAN), drop stale effect
  const clearedInSnapshot = prevSnapshotHadReplies && snapshotReplies.length === 0;

  let validEffect: AutoReplyItem | null = null;
  if (effectState && effectState.roundKey === roundKey && !clearedInSnapshot) {
    const expiredWithoutSnapshotEcho =
      snapshotReplies.length === 0 &&
      Number.isFinite(snapshot.serverTime) &&
      snapshot.serverTime > effectState.reply.timestamp + 2500;
    if (!expiredWithoutSnapshotEcho) {
      validEffect = effectState.reply;
    }
  }

  if (validEffect && snapshotTop) {
    if (validEffect.id === snapshotTop.id) return snapshotTop;
    return validEffect.timestamp >= snapshotTop.timestamp ? validEffect : snapshotTop;
  }

  return validEffect ?? snapshotTop;
}

/**
 * Backwards-compatible helper retained for unit test coverage.
 */
export function resolveIdleHudBody(
  snapshot: Pick<GameStateSnapshot, 'stock' | 'serverTime'>
): { text: string; slotKey: string } {
  const safeTagline = sanitizeHudCopy(
    snapshot.stock.tagline,
    KLINE_HUD_IDLE_PROMPT,
    60
  );
  const slot = Math.floor(Math.max(0, snapshot.serverTime) / KLINE_HUD_IDLE_ROTATE_MS) % 2;
  if (slot === 0) {
    return {
      text: safeTagline,
      slotKey: `idle-tag-${snapshot.stock.code}`,
    };
  }
  return {
    text: KLINE_HUD_IDLE_PROMPT,
    slotKey: `idle-cta-${snapshot.stock.code}`,
  };
}

/**
 * Backwards-compatible helper retained for unit test coverage.
 */
export function resolveClashPulseSummary(
  snapshot: Pick<GameStateSnapshot, 'orderFlow' | 'sentiment'>
): ClashPulseSummary {
  const buy10s = Math.max(0, Math.round(snapshot.orderFlow?.buyOrderCount10s ?? 0));
  const sell10s = Math.max(0, Math.round(snapshot.orderFlow?.sellOrderCount10s ?? 0));
  const buyRatioPct =
    snapshot.orderFlow?.buyRatioPct ?? snapshot.sentiment?.bullPowerPct ?? 50;
  const diff = buy10s - sell10s;

  if (
    diff >= 2 ||
    (diff === 1 && buyRatioPct >= 54) ||
    (diff === 0 && buy10s > 0 && buyRatioPct >= 58)
  ) {
    return { buy10s, sell10s, verdict: '上冲压制', tone: 'bull' };
  }

  if (
    diff <= -2 ||
    (diff === -1 && buyRatioPct <= 46) ||
    (diff === 0 && sell10s > 0 && buyRatioPct <= 42)
  ) {
    return { buy10s, sell10s, verdict: '下压压制', tone: 'bear' };
  }

  return { buy10s, sell10s, verdict: '势均力敌', tone: 'even' };
}

/**
 * Backwards-compatible helper retained for unit test coverage.
 */
export function pickStandoutTradeFeed(
  tradeFeed: readonly TradeFeedItem[] | undefined
): TradeFeedItem | null {
  if (!tradeFeed || tradeFeed.length === 0) return null;
  const top = tradeFeed[0];
  if (!top) return null;
  if (top.kind !== 'ENTER' || top.highlight || top.isBot === false) {
    return top;
  }
  const standout = tradeFeed.find(
    (item) => item.kind !== 'ENTER' || item.highlight || item.isBot === false
  );
  return standout ?? top;
}

export function formatStandoutFeedLine(item: TradeFeedItem | null): string {
  if (!item) return KLINE_HUD_EMPTY_FEED_PROMPT;
  return sanitizeHudCopy(item.message, KLINE_HUD_EMPTY_FEED_PROMPT, 42);
}

function getPillAccentTheme(
  accent: AutoReplyItem['accent'],
  isChroma: boolean
): {
  pillCls: string;
  cursorColor: string;
} {
  if (accent === 'bull') {
    return {
      pillCls: isChroma
        ? 'border-[#ff4d5e] bg-[#0b1222]'
        : 'border-[#ff4d5e] bg-[#061124]/95 shadow-[0_0_28px_rgba(255,59,78,0.42),0_10px_28px_rgba(0,0,0,0.68)]',
      cursorColor: '#ff6b7b',
    };
  }
  if (accent === 'bear') {
    return {
      pillCls: isChroma
        ? 'border-[#06b6d4] bg-[#0b1222]'
        : 'border-[#00d084] bg-[#061124]/95 shadow-[0_0_28px_rgba(0,208,132,0.4),0_10px_28px_rgba(0,0,0,0.68)]',
      cursorColor: isChroma ? '#67e8f9' : '#2ef0a5',
    };
  }
  if (accent === 'gold') {
    return {
      pillCls: isChroma
        ? 'border-[#f59e0b] bg-[#0b1222]'
        : 'border-amber-400 bg-[#061124]/95 shadow-[0_0_28px_rgba(255,209,102,0.4),0_10px_28px_rgba(0,0,0,0.68)]',
      cursorColor: '#ffd166',
    };
  }
  return {
    pillCls: isChroma
      ? 'border-[#38bdf8] bg-[#0b1222]'
      : 'border-sky-400 bg-[#061124]/95 shadow-[0_0_28px_rgba(56,189,248,0.42),0_10px_28px_rgba(0,0,0,0.68)]',
    cursorColor: '#38bdf8',
  };
}

function PillTypewriterText({
  text,
  cursorColor,
  isChroma,
}: {
  text: string;
  cursorColor: string;
  isChroma: boolean;
}) {
  const chars = Array.from(text);
  const total = chars.length;
  const isBrowser = typeof window !== 'undefined';

  const [visibleCount, setVisibleCount] = useState<number>(() => (isBrowser ? 1 : total));
  const [showCursor, setShowCursor] = useState<boolean>(() => isBrowser);

  useEffect(() => {
    setVisibleCount(1);
    setShowCursor(true);
    let current = 1;
    let tailTimer: number | undefined;
    const interval = window.setInterval(() => {
      current += 1;
      if (current >= total) {
        setVisibleCount(total);
        window.clearInterval(interval);
        tailTimer = window.setTimeout(() => {
          setShowCursor(false);
        }, 320);
      } else {
        setVisibleCount(current);
      }
    }, KLINE_HUD_TYPEWRITER_CHAR_MS);

    return () => {
      window.clearInterval(interval);
      if (tailTimer !== undefined) {
        window.clearTimeout(tailTimer);
      }
    };
  }, [text, total]);

  const revealed = chars.slice(0, visibleCount).join('');

  return (
    <>
      <span>{revealed}</span>
      {showCursor && (
        <span
          aria-hidden="true"
          className="ml-0.5 inline-block animate-pulse align-baseline font-black"
          style={{
            color: cursorColor,
            textShadow: isChroma ? undefined : `0 0 10px ${cursorColor}`,
          }}
        >
          ▌
        </span>
      )}
    </>
  );
}

/**
 * Low-bitrate-proof Bottom-Right Safe-Area Score Query & AI Auto-Reply Card (`right-[64px] bottom-[158px] z-[38]`).
 * - Appears ONLY when a fresh AutoReplyItem arrives (5.5s for SCORE_CHECK, 4.2s for other topics), keeping the arena 100% open when idle.
 * - Giant 38px instant-render score typography (0ms) & 28px banter typography with 16ms/char typewriter + glowing neon cursor.
 */
export const KLINE_GUIDE_GIFT_LINE = '进队助威+护盾 · 围观直领积分';
export const KLINE_GUIDE_LIKE_LINE = '充能赞炮齐射 · 外卖10赞返场';

export interface KLineGiftLikeGuideHudProps {
  bg: StageBgMode;
}

/**
 * Crisp 2-row low-bitrate-proof Gift & Like Guide HUD tucked cleanly into the top-center/right
 * margin of KLineCanvas (`left: 316px, right: 18px, top: 3px, h: 52px`), clearing the top-left pattern badge.
 */
function KLineGiftLikeGuideHudImpl({ bg }: KLineGiftLikeGuideHudProps) {
  const isChroma = bg === 'chroma';
  const surfaceCls = isChroma
    ? 'border border-[#38bdf8]/75 bg-[#0b1222]'
    : bg === 'transparent'
      ? 'border border-amber-400/40 bg-[#080d1a]/90'
      : 'border border-amber-400/35 bg-[#0a1022]/88';
  const giftBadgeCls = isChroma
    ? 'border border-[#ffd166] bg-[#5c2b06] text-[#fef08a]'
    : 'border border-amber-400/70 bg-amber-500/22 text-[#fde68a]';
  const likeBadgeCls = isChroma
    ? 'border border-[#ff3b4e] bg-[#4c101b] text-[#ffd4d9]'
    : 'border border-rose-400/70 bg-rose-500/22 text-[#fecdd3]';

  return (
    <div
      data-testid="kline-gift-like-guide"
      className="pointer-events-none absolute top-[3px] right-[18px] left-[316px] z-[16]"
    >
      <div
        className={`flex h-[52px] flex-col justify-center gap-[3px] overflow-hidden rounded-xl px-3.5 ${surfaceCls}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`inline-flex shrink-0 items-center rounded-md px-2 py-[2px] text-[16px] leading-none font-black whitespace-nowrap ${giftBadgeCls}`}
          >
            🎁 送礼
          </span>
          <span className="truncate text-[18px] leading-none font-black tracking-wide text-amber-100">
            {KLINE_GUIDE_GIFT_LINE}
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`inline-flex shrink-0 items-center rounded-md px-2 py-[2px] text-[16px] leading-none font-black whitespace-nowrap ${likeBadgeCls}`}
          >
            ❤️ 点赞
          </span>
          <span className="truncate text-[18px] leading-none font-black tracking-wide text-sky-100">
            {KLINE_GUIDE_LIKE_LINE}
          </span>
        </div>
      </div>
    </div>
  );
}

export const KLineGiftLikeGuideHud = memo(KLineGiftLikeGuideHudImpl);

export function KLineTopLeftHud({
  snapshot,
  bg,
  subscribeEffects,
}: KLineTopLeftHudProps) {
  const [effectState, setEffectState] = useState<EffectAutoReplyState | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  const [fadingId, setFadingId] = useState<string | null>(null);

  const roundKey = buildHudRoundKey(snapshot);
  const roundKeyRef = useRef(roundKey);
  roundKeyRef.current = roundKey;

  const prevRoundKeyRef = useRef(roundKey);
  const prevSnapshotHadRepliesRef = useRef((snapshot.autoReplies?.length ?? 0) > 0);

  if (prevRoundKeyRef.current !== roundKey) {
    prevRoundKeyRef.current = roundKey;
    prevSnapshotHadRepliesRef.current = (snapshot.autoReplies?.length ?? 0) > 0;
  }

  const snapshotTopReplyRef = useRef<AutoReplyItem | null>(snapshot.autoReplies?.[0] ?? null);
  snapshotTopReplyRef.current = snapshot.autoReplies?.[0] ?? null;

  useEffect(() => {
    return subscribeEffects((effect: StageEffectEvent) => {
      if (effect.type === 'LIQUIDATION_BURST') {
        // Auto-dismiss redundant ambient MOUNTAIN_SOS pill when grand LIQUIDATION_BURST spectacle takes over
        setEffectState((prev) => {
          if (prev?.reply.topic === 'MOUNTAIN_SOS') {
            setDismissedId(prev.reply.id);
            return null;
          }
          return prev;
        });
        if (snapshotTopReplyRef.current?.topic === 'MOUNTAIN_SOS') {
          setDismissedId(snapshotTopReplyRef.current.id);
        }
        return;
      }
      if (effect.type !== 'AUTO_REPLY' || !effect.autoReply) return;
      const incoming = effect.autoReply;
      setEffectState((prev) => {
        if (
          prev &&
          prev.roundKey === roundKeyRef.current &&
          prev.reply.timestamp > incoming.timestamp
        ) {
          return prev;
        }
        return {
          roundKey: roundKeyRef.current,
          reply: incoming,
        };
      });
    });
  }, [subscribeEffects]);

  const snapshotReplyCount = snapshot.autoReplies?.length ?? 0;

  useEffect(() => {
    setEffectState((prev) => {
      if (!prev) return null;
      if (prev.roundKey !== roundKey) return null;
      if (prevSnapshotHadRepliesRef.current && snapshotReplyCount === 0) {
        return null;
      }
      return prev;
    });
    prevSnapshotHadRepliesRef.current = snapshotReplyCount > 0;
  }, [roundKey, snapshotReplyCount]);

  const showAutoReplyModule = snapshot.autoReplyEnabled !== false;
  const candidateReply = showAutoReplyModule
    ? resolveActiveAutoReply({
        snapshot,
        effectState,
        prevSnapshotHadReplies: prevSnapshotHadRepliesRef.current,
      })
    : null;

  const candidateTtlMs =
    candidateReply?.topic === 'SCORE_CHECK'
      ? KLINE_HUD_SCORE_TTL_MS
      : KLINE_HUD_REPLY_TTL_MS;
  const isFresh = isAutoReplyFresh(candidateReply, snapshot.serverTime, candidateTtlMs);
  const activeReply =
    candidateReply && isFresh && candidateReply.id !== dismissedId ? candidateReply : null;

  const activeReplyId = activeReply?.id ?? null;
  const activeReplyTimestamp = activeReply?.timestamp ?? 0;
  const activeReplyTtlMs =
    activeReply?.topic === 'SCORE_CHECK'
      ? KLINE_HUD_SCORE_TTL_MS
      : KLINE_HUD_REPLY_TTL_MS;

  // Local auto-fade & auto-hide timer (5.5s for SCORE_CHECK, 4.2s otherwise) so the card always clears cleanly even if serverTime pauses
  useEffect(() => {
    if (!activeReplyId) return;
    setFadingId(null);
    const elapsed = Number.isFinite(snapshot.serverTime)
      ? Math.max(0, snapshot.serverTime - activeReplyTimestamp)
      : 0;
    const remainingMs = Math.max(0, activeReplyTtlMs - elapsed);
    const fadeDelayMs = Math.max(0, remainingMs - 360);

    const fadeTimer = window.setTimeout(() => {
      setFadingId(activeReplyId);
    }, fadeDelayMs);
    const hideTimer = window.setTimeout(() => {
      setDismissedId(activeReplyId);
    }, remainingMs);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(hideTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeReplyId, activeReplyTimestamp, activeReplyTtlMs]);

  if (!activeReply) {
    return null;
  }

  const isChroma = bg === 'chroma';
  const theme = getPillAccentTheme(activeReply.accent, isChroma);
  const textShadowCls = isChroma ? '' : 'dock-headline-shadow';
  const shortLine = formatShortAutoReply(activeReply);
  const safeNick = sanitizeHudNickname(activeReply.nickname);
  const shortId = resolveHudViewerShortId(activeReply.userId);
  const isScoreCheck = activeReply.topic === 'SCORE_CHECK';
  const idBadgeCls = isChroma
    ? isScoreCheck
      ? 'border-[1.5px] border-[#38bdf8] bg-[#0b2536] text-[#bae6fd]'
      : 'border border-[#38bdf8] bg-[#0b2536] text-[#bae6fd]'
    : isScoreCheck
      ? 'border border-sky-400/55 bg-sky-500/20 text-sky-100 ring-1 ring-sky-300/75 shadow-[0_0_10px_rgba(56,189,248,0.45)]'
      : 'border border-sky-400/55 bg-sky-500/20 text-sky-100';
  const scoreBadgeCls = isChroma
    ? 'border border-[#f59e0b] bg-[#452408] text-[#fef08a]'
    : 'border border-amber-300/80 bg-amber-400/25 text-[#FEF08A]';
  const isFading = fadingId === activeReply.id;

  return (
    <div
      data-testid="kline-top-left-hud"
      className={`pointer-events-none absolute right-[64px] bottom-[158px] z-[38] min-w-[360px] max-w-[520px] transition-all duration-300 ${
        isFading ? 'translate-y-1 opacity-0' : 'translate-y-0 opacity-100'
      }`}
    >
      <div
        key={activeReply.id}
        className={`anim-banner-in relative overflow-hidden rounded-2xl border-[2.5px] px-5 py-3.5 ${theme.pillCls}`}
      >
        {!isChroma && (
          <div className="anim-shimmer-fast pointer-events-none absolute inset-y-0 w-16 bg-gradient-to-r from-transparent via-white/18 to-transparent" />
        )}
        <div className="relative flex flex-col gap-2">
          <div className="flex items-center gap-2 text-[20px] leading-none font-black text-[#FFD166]">
            <span aria-hidden="true">🤖</span>
            <span className={`min-w-0 truncate ${textShadowCls}`}>@{safeNick}</span>
            {shortId && (
              <span
                data-testid="kline-hud-viewer-id"
                className={`inline-flex shrink-0 items-center rounded-md px-2 py-0.5 font-mono text-[17px] leading-none font-black tracking-wider whitespace-nowrap ${idBadgeCls}`}
              >
                ID:{shortId}
              </span>
            )}
            {isScoreCheck && (
              <span
                data-testid="kline-hud-score-badge"
                className={`ml-auto inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-[16px] leading-none font-black whitespace-nowrap ${scoreBadgeCls}`}
              >
                🏆 查分结果
              </span>
            )}
          </div>
          <p
            className={`font-black ${
              isScoreCheck
                ? 'whitespace-nowrap text-[38px] leading-[1.12] tracking-wide text-[#FFFBEB] tabular-nums'
                : 'text-[28px] leading-[1.2] tracking-wide text-white'
            } ${textShadowCls}`}
          >
            {isScoreCheck ? (
              <span>{shortLine}</span>
            ) : (
              <PillTypewriterText
                key={activeReply.id}
                text={shortLine}
                cursorColor={theme.cursorColor}
                isChroma={isChroma}
              />
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
