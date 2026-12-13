import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Database,
  ExternalLink,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trophy,
  Tv,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  ACHIEVEMENT_BADGES,
  COMPLIANCE_DISCLAIMER,
  ECONOMY,
  PORTS,
  formatShortViewerId,
  type CareerLeaderboardEntry,
  type GameStateSnapshot,
  type HostRoundControlRequest,
  type StageBgMode,
  type StageUrlOptions,
  type WealthLeaderboardEntry,
} from '@livestock/shared';
import {
  copyTextToClipboard,
  formatCompactNumber,
  formatDateTimeShort,
  formatPoints,
  formatPrice,
  formatSignedPct,
} from '../format';
import {
  HOST_WALLET_DEFAULT_LIMIT,
  HOST_WALLET_REASON_MAX_LEN,
  adjustHostWalletApi,
  buildHostWalletAdjustPayload,
  computeWalletBalancePreview,
  fetchHostWalletsApi,
  formatHostWalletAdjustSuccessToast,
  parseWalletAmountInput,
  type HostWalletAdjustMode,
  type HostWalletAdjustRequest,
  type HostWalletAdjustResponse,
  type HostWalletEntry,
  type HostWalletListResponse,
  type HostWalletLiveZone,
} from '../useConsoleApi';
import type { RoundHistoryRow } from '../types';

interface ObsAndRankingsTabProps {
  compact: boolean;
  snapshot: GameStateSnapshot | null;
  careerLeaderboard: CareerLeaderboardEntry[];
  wealthLeaderboard: WealthLeaderboardEntry[];
  roundHistory: RoundHistoryRow[];
  busyKey: string | null;
  onRefreshRankings: () => Promise<void>;
  onControlRound: (req: HostRoundControlRequest, label?: string) => Promise<boolean>;
  onNotify: (kind: 'success' | 'error' | 'info' | 'warning', title: string, detail?: string) => void;
  onFetchHostWallets?: (query?: string, limit?: number) => Promise<HostWalletListResponse | null>;
  onAdjustHostWallet?: (req: HostWalletAdjustRequest) => Promise<HostWalletAdjustResponse | null>;
  initialWallets?: HostWalletEntry[];
  initialWalletTotalCount?: number;
  initialEditingCanonicalId?: string | null;
  initialLeaderboardView?: 'CAREER' | 'WEALTH';
}

export interface WalletQuickChip {
  id: string;
  label: string;
  mode: HostWalletAdjustMode;
  amount: number;
  tone: 'positive' | 'negative' | 'reset';
}

export const WALLET_QUICK_CHIPS: readonly WalletQuickChip[] = [
  { id: 'plus_500', label: '+500', mode: 'DELTA', amount: 500, tone: 'positive' },
  { id: 'plus_1000', label: '+1000', mode: 'DELTA', amount: 1000, tone: 'positive' },
  { id: 'plus_5000', label: '+5000', mode: 'DELTA', amount: 5000, tone: 'positive' },
  { id: 'minus_500', label: '-500', mode: 'DELTA', amount: -500, tone: 'negative' },
  { id: 'minus_1000', label: '-1000', mode: 'DELTA', amount: -1000, tone: 'negative' },
  { id: 'reset_zero', label: '归零', mode: 'SET', amount: 0, tone: 'reset' },
] as const;

export const WALLET_REASON_PLACEHOLDER = '备注，如：活动奖励 / 误扣补发';

export function formatWalletLiveBadge(
  isOnline: boolean,
  liveZone?: HostWalletLiveZone
): { text: string; online: boolean; toneClass: string } {
  if (!isOnline) {
    return {
      text: '离线',
      online: false,
      toneClass: 'border-slate-700/80 bg-slate-900/90 text-slate-400',
    };
  }
  switch (liveZone) {
    case 'BULL':
      return {
        text: '🟢 在场 · 上冲',
        online: true,
        toneClass: 'border-[#FF3B4E]/45 bg-[#FF3B4E]/12 text-[#FF7B88]',
      };
    case 'BEAR':
      return {
        text: '🟢 在场 · 下压',
        online: true,
        toneClass: 'border-[#00D084]/45 bg-[#00D084]/12 text-[#24E69B]',
      };
    case 'ROOFTOP':
      return {
        text: '🟢 在场 · 冷却',
        online: true,
        toneClass: 'border-[#FFD166]/45 bg-[#FFD166]/12 text-[#FFD166]',
      };
    case 'CASH':
    default:
      return {
        text: '🟢 在场 · 围观',
        online: true,
        toneClass: 'border-[#00D084]/45 bg-[#00D084]/12 text-[#24E69B]',
      };
  }
}

export function isEditableRealViewerId(userId: string, isBot?: boolean): boolean {
  if (isBot) return false;
  const trimmed = typeof userId === 'string' ? userId.trim() : '';
  if (!trimmed) return false;
  return !trimmed.startsWith('bot:') && !trimmed.startsWith('sim_bot_');
}

type WalletEditSurface = 'wallet' | 'career' | 'wealth';

interface ActiveWalletEditorState {
  surface: WalletEditSurface;
  canonicalId: string;
  nickname: string;
  currentBalance: number;
  isOnline: boolean;
  mode: HostWalletAdjustMode;
  amountInput: string;
  reason: string;
  error?: string;
}

interface WalletInlineEditorProps {
  compact: boolean;
  editor: ActiveWalletEditorState;
  saving: boolean;
  onChangeMode: (mode: HostWalletAdjustMode) => void;
  onChangeAmount: (value: string) => void;
  onSelectChip: (chip: WalletQuickChip) => void;
  onChangeReason: (value: string) => void;
  onSubmit: (evt: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function WalletInlineEditorImpl({
  compact,
  editor,
  saving,
  onChangeMode,
  onChangeAmount,
  onSelectChip,
  onChangeReason,
  onSubmit,
  onCancel,
}: WalletInlineEditorProps) {
  const parsed = useMemo(
    () => parseWalletAmountInput(editor.amountInput, editor.mode),
    [editor.amountInput, editor.mode]
  );

  const preview = useMemo(() => {
    if (!parsed.valid || parsed.value === null) return null;
    return computeWalletBalancePreview(editor.currentBalance, editor.mode, parsed.value);
  }, [editor.currentBalance, editor.mode, parsed.valid, parsed.value]);

  const canSubmit = !saving && parsed.valid && parsed.value !== null;

  return (
    <form
      onSubmit={onSubmit}
      data-testid={`wallet-inline-editor-${editor.canonicalId}`}
      className="mt-2.5 space-y-2.5 rounded-xl border border-[#38BDF8]/40 bg-[#070D1D] p-3 shadow-inner shadow-black/40"
    >
      {/* Top Row: Mode Toggle + Live Target Preview */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="积分修改模式"
          className="inline-flex rounded-lg border border-slate-800 bg-[#0B1020] p-0.5 text-[11px]"
        >
          <button
            type="button"
            disabled={saving}
            onClick={() => onChangeMode('SET')}
            className={`rounded-md px-2.5 py-1 font-bold transition ${
              editor.mode === 'SET'
                ? 'bg-[#38BDF8]/20 text-[#38BDF8] shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            直接设为 (SET)
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => onChangeMode('DELTA')}
            className={`rounded-md px-2.5 py-1 font-bold transition ${
              editor.mode === 'DELTA'
                ? 'bg-[#FFD166]/20 text-[#FFD166] shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            增减调整 (DELTA)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
          {preview ? (
            <>
              <span className="text-slate-400">预览：</span>
              <span className="font-mono text-slate-300">
                {formatPoints(preview.previousBalance)}
              </span>
              <span className="text-slate-500">→</span>
              <span className="font-mono font-extrabold text-[#38BDF8]">
                {formatPoints(preview.nextBalance)}
              </span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  preview.delta > 0
                    ? 'bg-[#00D084]/15 text-[#24E69B]'
                    : preview.delta < 0
                      ? 'bg-[#FF3B4E]/15 text-[#FF7B88]'
                      : 'bg-slate-800 text-slate-400'
                }`}
              >
                {formatPoints(preview.delta, true)}
              </span>
              {preview.clampedLow && (
                <span className="rounded border border-amber-400/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                  下限归零
                </span>
              )}
              {preview.clampedHigh && (
                <span className="rounded border border-amber-400/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                  已达上限
                </span>
              )}
            </>
          ) : (
            <span className="text-amber-300">{parsed.error ?? '请输入有效积分数值'}</span>
          )}
        </div>
      </div>

      {/* Quick Adjust Chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[10px] font-semibold text-slate-500">快捷调整：</span>
        {WALLET_QUICK_CHIPS.map((chip) => {
          const isSelected =
            editor.mode === chip.mode &&
            parsed.valid &&
            parsed.value !== null &&
            parsed.value === chip.amount;
          const baseTone =
            chip.tone === 'positive'
              ? isSelected
                ? 'border-[#00D084] bg-[#00D084]/25 text-[#24E69B]'
                : 'border-[#00D084]/35 bg-[#00D084]/10 text-[#24E69B] hover:border-[#00D084]/70 hover:bg-[#00D084]/18'
              : chip.tone === 'negative'
                ? isSelected
                  ? 'border-[#FF5C6C] bg-[#FF3B4E]/25 text-[#FF9AA4]'
                  : 'border-[#FF3B4E]/35 bg-[#FF3B4E]/10 text-[#FF7B88] hover:border-[#FF5C6C]/70 hover:bg-[#FF3B4E]/18'
                : isSelected
                  ? 'border-amber-400 bg-amber-500/25 text-amber-200'
                  : 'border-amber-400/35 bg-amber-500/10 text-amber-300 hover:border-amber-400/70 hover:bg-amber-500/18';

          return (
            <button
              key={chip.id}
              type="button"
              disabled={saving}
              onClick={() => onSelectChip(chip)}
              className={`rounded-md border px-2 py-1 font-mono text-[11px] font-bold transition active:scale-[0.98] disabled:opacity-50 ${baseTone}`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* Inputs & Submit Row */}
      <div
        className={`grid gap-2 ${
          compact ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'
        }`}
      >
        <div className={compact ? '' : 'lg:col-span-4'}>
          <label className="mb-1 block text-[10px] font-medium text-slate-400">
            {editor.mode === 'SET' ? '目标永久积分（回车提交）' : '增减分值（正加负减，回车提交）'}
          </label>
          <input
            type="text"
            inputMode="decimal"
            value={editor.amountInput}
            disabled={saving}
            onChange={(e) => onChangeAmount(e.target.value)}
            placeholder={editor.mode === 'SET' ? '例如：5000' : '例如：+1000 或 -500'}
            aria-label={editor.mode === 'SET' ? '目标永久积分' : '增减分值'}
            className="w-full rounded-lg border border-slate-700 bg-[#0B1020] px-2.5 py-1.5 font-mono text-xs font-bold text-slate-100 placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 focus:border-[#38BDF8] focus:outline-none disabled:opacity-60"
          />
        </div>

        <div className={compact ? '' : 'lg:col-span-5'}>
          <label className="mb-1 block text-[10px] font-medium text-slate-400">
            调整备注（可选，写入审计流水）
          </label>
          <input
            type="text"
            maxLength={HOST_WALLET_REASON_MAX_LEN}
            value={editor.reason}
            disabled={saving}
            onChange={(e) => onChangeReason(e.target.value)}
            placeholder={WALLET_REASON_PLACEHOLDER}
            aria-label="调整备注"
            className="w-full rounded-lg border border-slate-700 bg-[#0B1020] px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-[#38BDF8] focus:outline-none disabled:opacity-60"
          />
        </div>

        <div
          className={`flex items-end justify-end gap-2 ${
            compact ? '' : 'lg:col-span-3'
          }`}
        >
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="rounded-lg border border-slate-700 bg-[#0B1020] px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-800 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#00D084] px-3 py-1.5 text-xs font-extrabold text-[#041410] transition hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45 lg:flex-none"
          >
            {saving ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>保存中...</span>
              </>
            ) : (
              <span>✅ 保存积分</span>
            )}
          </button>
        </div>
      </div>

      {/* Inline error feedback & live sync hint */}
      {editor.error ? (
        <div className="flex items-center gap-1.5 rounded-lg border border-[#FF3B4E]/45 bg-[#FF3B4E]/12 px-2.5 py-1.5 text-[11px] text-[#FFB3BC]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#FF5C6C]" />
          <span>{editor.error}</span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
          <span>
            正在编辑：<strong className="text-slate-300">{editor.nickname}</strong> (
            <code className="font-mono text-[#38BDF8]">
              #{formatShortViewerId(editor.canonicalId)}
            </code>
            )
          </span>
          <span>
            {editor.isOnline
              ? '🟢 该观众当前在场，保存后立即同步舞台与排行榜'
              : '离线观众保存后将写入 SQLite，下次进场自动生效'}
          </span>
        </div>
      )}
    </form>
  );
}

const WalletInlineEditor = memo(WalletInlineEditorImpl);
WalletInlineEditor.displayName = 'WalletInlineEditor';

const BADGE_MAP: Record<string, { name: string; icon: string }> = Object.fromEntries(
  Object.values(ACHIEVEMENT_BADGES).map((b) => [b.id, { name: b.name, icon: b.icon }])
);

export const PORTRAIT_OBS_CANVAS = {
  width: 1080,
  height: 1920,
  fps: 60,
  ratio: '9:16 抖音竖屏',
  badge: '抖音竖屏专版 · 1080×1920',
} as const;

export type PortraitStageUrlOptions = Omit<StageUrlOptions, 'layout'>;

export function buildPortraitStageUrl(
  baseOrigin: string,
  opts: PortraitStageUrlOptions
): string {
  const params = new URLSearchParams();
  params.set('layout', 'vertical');
  params.set('bg', opts.bg);
  params.set('audio', opts.audio ? '1' : '0');
  params.set('safezone', opts.safezone ? '1' : '0');
  params.set('obs', opts.obs ? '1' : '0');
  if (opts.hd === 2) {
    params.set('hd', '2');
  } else if (opts.hd === 1) {
    params.set('hd', '1');
  }
  return `${baseOrigin}/stage?${params.toString()}`;
}

export interface LeaderboardAvatarCellProps {
  avatarUrl?: string;
  nickname: string;
  /** External failed flag (e.g. parent broken-URL Set or unit test assertion) */
  failed?: boolean;
  onImageError?: (url: string) => void;
}

function LeaderboardAvatarCellImpl({
  avatarUrl,
  nickname,
  failed = false,
  onImageError,
}: LeaderboardAvatarCellProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const trimmedUrl = avatarUrl?.trim() || '';
  const showImage = Boolean(trimmedUrl) && !failed && failedUrl !== trimmedUrl;
  const initial = Array.from(nickname.trim())[0] ?? '?';

  if (showImage) {
    return (
      <img
        src={trimmedUrl}
        alt={nickname}
        referrerPolicy="no-referrer"
        onError={() => {
          setFailedUrl(trimmedUrl);
          onImageError?.(trimmedUrl);
        }}
        className="h-6 w-6 shrink-0 rounded-full border border-slate-700 object-cover"
      />
    );
  }

  return (
    <span
      aria-label={nickname}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#38BDF8]/35 bg-gradient-to-br from-[#1E293B] via-[#132544] to-[#0E3A5C] text-[10px] font-extrabold text-[#38BDF8]"
    >
      {initial}
    </span>
  );
}

export const LeaderboardAvatarCell = memo(LeaderboardAvatarCellImpl);
LeaderboardAvatarCell.displayName = 'LeaderboardAvatarCell';

function ObsAndRankingsTabImpl({
  compact,
  snapshot,
  careerLeaderboard,
  wealthLeaderboard,
  roundHistory,
  busyKey,
  onRefreshRankings,
  onControlRound,
  onNotify,
  onFetchHostWallets,
  onAdjustHostWallet,
  initialWallets,
  initialWalletTotalCount,
  initialEditingCanonicalId,
  initialLeaderboardView = 'CAREER',
}: ObsAndRankingsTabProps) {
  const [urlOpts, setUrlOpts] = useState<PortraitStageUrlOptions>({
    bg: 'dark',
    audio: true,
    safezone: false,
    obs: true,
    hd: 2,
  });
  const [originPreset, setOriginPreset] = useState<'current' | 'prod' | 'dev'>('current');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [careerFilter, setCareerFilter] = useState<'ALL' | 'HUMAN'>('ALL');
  const [leaderboardView, setLeaderboardView] = useState<'CAREER' | 'WEALTH'>(
    initialLeaderboardView
  );
  const [failedAvatars, setFailedAvatars] = useState<ReadonlySet<string>>(() => new Set());

  // Local SQLite Viewer Wallet Directory & Inline Score Editor State
  const [wallets, setWallets] = useState<HostWalletEntry[]>(() => initialWallets ?? []);
  const [walletTotalCount, setWalletTotalCount] = useState<number>(
    () => initialWalletTotalCount ?? initialWallets?.length ?? 0
  );
  const [walletQuery, setWalletQuery] = useState('');
  const [walletsLoading, setWalletsLoading] = useState(false);
  const [walletsLoadedOnce, setWalletsLoadedOnce] = useState(() => initialWallets !== undefined);
  const [walletsError, setWalletsError] = useState<string | null>(null);
  const [savingCanonicalId, setSavingCanonicalId] = useState<string | null>(null);
  const [recentlySavedId, setRecentlySavedId] = useState<string | null>(null);
  const [activeEditor, setActiveEditor] = useState<ActiveWalletEditorState | null>(() => {
    if (!initialEditingCanonicalId || !initialWallets) return null;
    const match = initialWallets.find((w) => w.canonicalId === initialEditingCanonicalId);
    if (!match) return null;
    return {
      surface: 'wallet',
      canonicalId: match.canonicalId,
      nickname: match.nickname,
      currentBalance: match.balance,
      isOnline: match.isOnline,
      mode: 'SET',
      amountInput: String(Math.round(match.balance)),
      reason: '',
    };
  });

  const mountedRef = useRef(true);
  const walletReqSeqRef = useRef(0);
  const recentlySavedTimerRef = useRef<number | null>(null);
  const skipInitialAutoFetchRef = useRef(initialWallets !== undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (recentlySavedTimerRef.current !== null) {
        window.clearTimeout(recentlySavedTimerRef.current);
      }
    };
  }, []);

  const loadWallets = useCallback(
    async (
      query: string,
      options?: { notifyOnSuccess?: boolean; notifyOnError?: boolean }
    ) => {
      const seq = ++walletReqSeqRef.current;
      setWalletsLoading(true);
      try {
        if (onFetchHostWallets) {
          const data = await onFetchHostWallets(query, HOST_WALLET_DEFAULT_LIMIT);
          if (!mountedRef.current || seq !== walletReqSeqRef.current) return;
          if (data) {
            setWallets(data.wallets);
            setWalletTotalCount(data.totalCount);
            setWalletsError(null);
            setWalletsLoadedOnce(true);
            if (options?.notifyOnSuccess) {
              onNotify('info', `本地人物库已刷新 · 共 ${data.totalCount} 位真实观众`);
            }
          } else {
            setWalletsError('读取本地人物库失败，请检查后端服务后重试');
            setWalletsLoadedOnce(true);
          }
          return;
        }

        const res = await fetchHostWalletsApi(query, HOST_WALLET_DEFAULT_LIMIT);
        if (!mountedRef.current || seq !== walletReqSeqRef.current) return;
        if (res.ok && res.data) {
          setWallets(res.data.wallets);
          setWalletTotalCount(res.data.totalCount);
          setWalletsError(null);
          setWalletsLoadedOnce(true);
          if (options?.notifyOnSuccess) {
            onNotify('info', `本地人物库已刷新 · 共 ${res.data.totalCount} 位真实观众`);
          }
        } else {
          const errMsg = res.error || '读取本地人物库失败';
          setWalletsError(errMsg);
          setWalletsLoadedOnce(true);
          if (options?.notifyOnError) {
            onNotify('error', '读取本地人物库失败', errMsg);
          }
        }
      } catch (err) {
        if (!mountedRef.current || seq !== walletReqSeqRef.current) return;
        const errMsg = err instanceof Error ? err.message : '网络连接失败';
        setWalletsError(errMsg);
        setWalletsLoadedOnce(true);
        if (options?.notifyOnError) {
          onNotify('error', '读取本地人物库失败', errMsg);
        }
      } finally {
        if (mountedRef.current && seq === walletReqSeqRef.current) {
          setWalletsLoading(false);
        }
      }
    },
    [onFetchHostWallets, onNotify]
  );

  // Initial fetch on mount & debounced search queries
  useEffect(() => {
    if (skipInitialAutoFetchRef.current && walletQuery === '') {
      skipInitialAutoFetchRef.current = false;
      return;
    }
    const delayMs = walletQuery.trim() === '' && !walletsLoadedOnce ? 0 : 220;
    const timer = window.setTimeout(() => {
      void loadWallets(walletQuery, { notifyOnError: false });
    }, delayMs);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletQuery, loadWallets]);

  const handleAvatarError = useCallback((url: string) => {
    setFailedAvatars((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }, []);

  const humanCareerCount = useMemo(
    () => careerLeaderboard.filter((entry) => !entry.isBot).length,
    [careerLeaderboard]
  );

  const filteredCareerLeaderboard = useMemo(
    () =>
      careerFilter === 'HUMAN'
        ? careerLeaderboard.filter((entry) => !entry.isBot)
        : careerLeaderboard,
    [careerFilter, careerLeaderboard]
  );

  // Build quick lookup maps for live trader status/vaultScore and persistent wealthLeaderboard totalScore
  const liveTraderByUserId = useMemo(() => {
    const map = new Map<
      string,
      { zone: HostWalletLiveZone; vaultScore: number; totalScore: number }
    >();
    for (const trader of snapshot?.traders ?? []) {
      map.set(trader.userId, {
        zone: trader.zone,
        vaultScore: trader.vaultScore ?? 0,
        totalScore: trader.totalScore ?? trader.equity + (trader.vaultScore ?? 0),
      });
    }
    return map;
  }, [snapshot?.traders]);

  const wealthByUserId = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of wealthLeaderboard) {
      map.set(entry.userId, entry.totalScore);
    }
    return map;
  }, [wealthLeaderboard]);

  const walletByCanonicalId = useMemo(() => {
    const map = new Map<string, HostWalletEntry>();
    for (const entry of wallets) {
      map.set(entry.canonicalId, entry);
    }
    return map;
  }, [wallets]);

  const openInlineEditor = useCallback(
    (params: {
      surface: WalletEditSurface;
      canonicalId: string;
      nickname: string;
      currentBalance: number;
      isOnline: boolean;
    }) => {
      setActiveEditor((prev) => {
        if (
          prev &&
          prev.surface === params.surface &&
          prev.canonicalId === params.canonicalId
        ) {
          return null;
        }
        return {
          surface: params.surface,
          canonicalId: params.canonicalId,
          nickname: params.nickname,
          currentBalance: params.currentBalance,
          isOnline: params.isOnline,
          mode: 'SET',
          amountInput: String(Math.round(Math.max(0, params.currentBalance))),
          reason: '',
        };
      });
    },
    []
  );

  const handleEditorModeChange = useCallback((nextMode: HostWalletAdjustMode) => {
    setActiveEditor((prev) => {
      if (!prev || prev.mode === nextMode) return prev;
      const baseBalanceStr = String(Math.round(Math.max(0, prev.currentBalance)));
      let nextAmount = prev.amountInput;
      if (nextMode === 'DELTA') {
        if (prev.amountInput.trim() === baseBalanceStr) {
          nextAmount = '';
        }
      } else {
        const parsedCurrent = parseWalletAmountInput(prev.amountInput, 'SET');
        if (!parsedCurrent.valid) {
          nextAmount = baseBalanceStr;
        }
      }
      return {
        ...prev,
        mode: nextMode,
        amountInput: nextAmount,
        error: undefined,
      };
    });
  }, []);

  const handleEditorAmountChange = useCallback((value: string) => {
    setActiveEditor((prev) => (prev ? { ...prev, amountInput: value, error: undefined } : prev));
  }, []);

  const handleEditorSelectChip = useCallback((chip: WalletQuickChip) => {
    setActiveEditor((prev) =>
      prev
        ? {
            ...prev,
            mode: chip.mode,
            amountInput: String(chip.amount),
            error: undefined,
          }
        : prev
    );
  }, []);

  const handleEditorReasonChange = useCallback((value: string) => {
    setActiveEditor((prev) => (prev ? { ...prev, reason: value, error: undefined } : prev));
  }, []);

  const handleEditorCancel = useCallback(() => {
    setActiveEditor(null);
  }, []);

  const handleSubmitWalletAdjust = useCallback(
    async (evt: FormEvent<HTMLFormElement>) => {
      evt.preventDefault();
      if (!activeEditor || savingCanonicalId !== null) return;

      const parsed = parseWalletAmountInput(activeEditor.amountInput, activeEditor.mode);
      if (!parsed.valid || parsed.value === null) {
        setActiveEditor((prev) =>
          prev ? { ...prev, error: parsed.error ?? '请输入有效的积分数值' } : prev
        );
        return;
      }

      const payload = buildHostWalletAdjustPayload({
        canonicalId: activeEditor.canonicalId,
        mode: activeEditor.mode,
        amount: parsed.value,
        reason: activeEditor.reason,
      });
      if (!payload) {
        setActiveEditor((prev) => (prev ? { ...prev, error: '积分调整参数无效' } : prev));
        return;
      }

      setSavingCanonicalId(payload.canonicalId);
      try {
        let result: HostWalletAdjustResponse | null = null;
        if (onAdjustHostWallet) {
          result = await onAdjustHostWallet(payload);
          if (!result) {
            if (mountedRef.current) {
              setActiveEditor((prev) =>
                prev ? { ...prev, error: '积分修改失败，请重试' } : prev
              );
            }
            return;
          }
        } else {
          const apiRes = await adjustHostWalletApi(payload);
          if (!mountedRef.current) return;
          if (!apiRes.ok || !apiRes.data) {
            const errMsg = apiRes.error || '积分修改失败';
            onNotify('error', '积分修改失败', errMsg);
            setActiveEditor((prev) => (prev ? { ...prev, error: errMsg } : prev));
            return;
          }
          result = apiRes.data;
          const toast = formatHostWalletAdjustSuccessToast(result);
          onNotify('success', toast.title, toast.detail);
          void onRefreshRankings();
        }

        if (!mountedRef.current) return;

        // Immediately reflect updated row in local list before background re-fetch completes
        const updatedWallet = result.wallet;
        setWallets((prev) => {
          const idx = prev.findIndex((item) => item.canonicalId === updatedWallet.canonicalId);
          const next =
            idx >= 0
              ? prev.map((item) =>
                  item.canonicalId === updatedWallet.canonicalId ? updatedWallet : item
                )
              : prev;
          return [...next].sort((a, b) => b.balance - a.balance || b.updatedAt - a.updatedAt);
        });
        setActiveEditor(null);
        setRecentlySavedId(updatedWallet.canonicalId);
        if (recentlySavedTimerRef.current !== null) {
          window.clearTimeout(recentlySavedTimerRef.current);
        }
        recentlySavedTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) {
            setRecentlySavedId(null);
          }
        }, 2200);

        void loadWallets(walletQuery, { notifyOnError: false });
      } catch (err) {
        if (!mountedRef.current) return;
        const errMsg = err instanceof Error ? err.message : '网络连接失败';
        onNotify('error', '积分修改失败', errMsg);
        setActiveEditor((prev) => (prev ? { ...prev, error: errMsg } : prev));
      } finally {
        if (mountedRef.current) {
          setSavingCanonicalId(null);
        }
      }
    },
    [
      activeEditor,
      savingCanonicalId,
      onAdjustHostWallet,
      onNotify,
      onRefreshRankings,
      loadWallets,
      walletQuery,
    ]
  );

  const handleWalletSearchSubmit = (evt: FormEvent<HTMLFormElement>) => {
    evt.preventDefault();
    void loadWallets(walletQuery, { notifyOnError: true });
  };

  const baseOrigin = useMemo(() => {
    if (originPreset === 'prod') return `http://127.0.0.1:${PORTS.SERVER}`;
    if (originPreset === 'dev') return `http://127.0.0.1:${PORTS.CLIENT}`;
    return typeof window !== 'undefined'
      ? window.location.origin
      : `http://127.0.0.1:${PORTS.SERVER}`;
  }, [originPreset]);

  const generatedStageUrl = useMemo(
    () => buildPortraitStageUrl(baseOrigin, urlOpts),
    [baseOrigin, urlOpts]
  );

  const handleCopyUrl = async () => {
    const ok = await copyTextToClipboard(generatedStageUrl);
    if (ok) {
      setCopiedUrl(true);
      onNotify('success', '已复制 OBS 舞台地址', generatedStageUrl);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } else {
      onNotify('error', '复制失败', '请手动选择下方地址复制');
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        onRefreshRankings(),
        loadWallets(walletQuery, { notifyOnError: false }),
      ]);
      onNotify('info', '积分榜与本地人物库已刷新');
    } finally {
      setRefreshing(false);
    }
  };

  const handleConfirmResetSeason = async () => {
    const ok = await onControlRound(
      { action: 'RESET_SEASON' },
      '新赛季已开启 · 积分榜与历史战报已重置'
    );
    if (ok) {
      setConfirmReset(false);
      void loadWallets(walletQuery, { notifyOnError: false });
    }
  };

  return (
    <div className="space-y-4">
      {/* 1. Local Viewer SQLite Wallet Directory & 2-Click Live Score Editor */}
      <section
        data-testid="local-wallet-editor-section"
        className="rounded-xl border border-[#38BDF8]/35 bg-[#10172A]/95 p-3.5 shadow-lg shadow-black/25"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Database className="h-4 w-4 text-[#38BDF8]" />
            <h2 className="text-sm font-bold text-slate-100">
              本地人物库 · 积分管理与编辑
            </h2>
            <span
              data-testid="local-wallet-total-badge"
              className="rounded-full border border-[#38BDF8]/40 bg-[#38BDF8]/12 px-2 py-0.5 font-mono text-[10px] font-bold text-[#38BDF8] tabular-nums"
            >
              本地库共 {walletTotalCount} 位真实观众
            </span>
            {walletQuery.trim() !== '' && walletsLoadedOnce && (
              <span className="rounded-full border border-[#FFD166]/35 bg-[#FFD166]/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#FFD166] tabular-nums">
                匹配 {wallets.length} 位
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={walletsLoading}
            onClick={() =>
              void loadWallets(walletQuery, { notifyOnSuccess: true, notifyOnError: true })
            }
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0B1020] px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:border-[#38BDF8] hover:text-[#38BDF8] disabled:opacity-60"
          >
            {walletsLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#38BDF8]" />}
            <span>{walletsLoading ? '刷新中...' : '🔄 刷新'}</span>
          </button>
        </div>

        {/* Search Bar */}
        <form onSubmit={handleWalletSearchSubmit} className="mb-3 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={walletQuery}
              onChange={(e) => setWalletQuery(e.target.value)}
              placeholder="搜索观众昵称 / 抖音 UID / 4位短ID..."
              aria-label="搜索本地人物库观众"
              className="w-full rounded-lg border border-slate-700/90 bg-[#0B1020] py-1.5 pl-8 pr-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-[#38BDF8] focus:outline-none"
            />
            {walletQuery !== '' && (
              <button
                type="button"
                aria-label="清空搜索词"
                onClick={() => setWalletQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {!compact && (
            <span className="shrink-0 text-[10px] text-slate-500">
              直播中点「✏️ 改积分」即可原地改分并实时同步舞台
            </span>
          )}
        </form>

        {/* Graceful API Error Banner */}
        {walletsError && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#FF3B4E]/45 bg-[#FF3B4E]/10 px-3 py-2 text-xs text-[#FFB3BC]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#FF5C6C]" />
              <span>人物库读取异常：{walletsError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadWallets(walletQuery, { notifyOnError: true })}
              className="rounded-md border border-[#FF5C6C]/50 bg-[#0B1020] px-2.5 py-1 text-[11px] font-bold text-[#FF7B88] hover:bg-[#FF3B4E]/15"
            >
              重试
            </button>
          </div>
        )}

        {/* Viewer Wallet Rows */}
        <div className="max-h-[440px] divide-y divide-slate-800/70 overflow-y-auto rounded-lg border border-slate-800/90 bg-[#0B1020]/90">
          {walletsLoading && !walletsLoadedOnce ? (
            <div className="flex items-center justify-center gap-2 px-4 py-8 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-[#38BDF8]" />
              <span>正在读取本地 SQLite 人物库...</span>
            </div>
          ) : wallets.length === 0 ? (
            <div className="px-4 py-7 text-center text-xs text-slate-400">
              <div className="font-semibold text-slate-300">
                {walletQuery.trim()
                  ? `未找到匹配「${walletQuery.trim()}」的本地观众`
                  : '本地人物库暂无真实观众记录'}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {walletQuery.trim() ? (
                  <button
                    type="button"
                    onClick={() => setWalletQuery('')}
                    className="font-semibold text-[#38BDF8] underline underline-offset-2 hover:brightness-110"
                  >
                    清空搜索词，查看全部本地观众
                  </button>
                ) : (
                  '仅收录真实抖音 UID/SecUID 观众永久积分；内置模拟观众与测试号不写入本地人物库。'
                )}
              </div>
            </div>
          ) : (
            wallets.map((w) => {
              const liveSnapshotTrader = liveTraderByUserId.get(w.canonicalId);
              const isOnline = Boolean(liveSnapshotTrader || w.isOnline);
              const liveZone = liveSnapshotTrader?.zone ?? w.liveZone;
              const liveTotalScore = liveSnapshotTrader?.totalScore ?? w.liveTotalScore;
              const liveBadge = formatWalletLiveBadge(isOnline, liveZone);
              const shortId = formatShortViewerId(w.canonicalId);
              const isEditingThis =
                activeEditor?.surface === 'wallet' &&
                activeEditor.canonicalId === w.canonicalId;
              const isRecentlySaved = recentlySavedId === w.canonicalId;
              const isSavingThis =
                savingCanonicalId === w.canonicalId ||
                busyKey === `wallet:adjust:${w.canonicalId}`;
              const showLiveDiff =
                isOnline &&
                typeof liveTotalScore === 'number' &&
                Math.abs(Math.round(liveTotalScore) - Math.round(w.balance)) >= 1;

              return (
                <div
                  key={w.canonicalId}
                  data-testid={`wallet-row-${w.canonicalId}`}
                  className={`px-3 py-2.5 transition ${
                    isEditingThis
                      ? 'bg-[#0F1B33]/95'
                      : isRecentlySaved
                        ? 'bg-[#00D084]/10'
                        : 'hover:bg-slate-900/70'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {/* Left: Avatar + Nickname + Short ID + Live Badge + Stats */}
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <LeaderboardAvatarCell
                        avatarUrl={w.avatarUrl}
                        nickname={w.nickname}
                        failed={Boolean(
                          w.avatarUrl && failedAvatars.has(w.avatarUrl.trim())
                        )}
                        onImageError={handleAvatarError}
                      />

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            title={w.nickname}
                            className={`truncate text-xs font-bold text-slate-100 ${
                              compact ? 'max-w-[116px]' : 'max-w-[180px]'
                            }`}
                          >
                            {w.nickname}
                          </span>
                          <span
                            title={
                              w.numericUid
                                ? `UID: ${w.numericUid} · ${w.canonicalId}`
                                : w.canonicalId
                            }
                            className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-300"
                          >
                            #{shortId}
                          </span>
                          <span
                            className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold leading-none ${liveBadge.toneClass}`}
                          >
                            {liveBadge.text}
                          </span>
                          {w.fansClubLevel > 0 && !compact && (
                            <span className="rounded border border-pink-400/35 bg-pink-500/10 px-1.5 py-0.5 text-[9px] font-bold text-pink-300">
                              粉丝团Lv.{w.fansClubLevel}
                            </span>
                          )}
                          {isRecentlySaved && (
                            <span className="rounded border border-[#00D084]/50 bg-[#00D084]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#24E69B]">
                              ✓ 已保存
                            </span>
                          )}
                        </div>

                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-400 tabular-nums">
                          <span>
                            {w.totalRounds} 局 · 👑 {w.championships} 冠
                            {w.top3Count > 0 ? ` · 前三 ${w.top3Count}` : ''}
                          </span>
                          {!compact && (
                            <span className="text-slate-500">
                              峰值 {formatPoints(w.peakBalance)}
                            </span>
                          )}
                          {!compact && w.updatedAt > 0 && (
                            <span className="text-slate-500">
                              更新 {formatDateTimeShort(w.updatedAt)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right: Permanent Score + Inline Edit Toggle */}
                    <div className="flex shrink-0 items-center gap-2.5 tabular-nums">
                      <div className="text-right">
                        <div className="font-mono text-xs font-extrabold text-[#38BDF8]">
                          {formatPoints(w.balance)}
                        </div>
                        {showLiveDiff && (
                          <div className="font-mono text-[10px] text-[#FFD166]">
                            场上 {formatPoints(liveTotalScore)}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={savingCanonicalId !== null && !isEditingThis}
                        onClick={() =>
                          openInlineEditor({
                            surface: 'wallet',
                            canonicalId: w.canonicalId,
                            nickname: w.nickname,
                            currentBalance: w.balance,
                            isOnline,
                          })
                        }
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition active:scale-[0.98] disabled:opacity-50 ${
                          isEditingThis
                            ? 'border-[#38BDF8] bg-[#38BDF8]/20 text-[#38BDF8]'
                            : 'border-[#FFD166]/45 bg-[#FFD166]/10 text-[#FFD166] hover:border-[#FFD166]/80 hover:bg-[#FFD166]/20'
                        }`}
                      >
                        {isEditingThis ? '收起' : '✏️ 改积分'}
                      </button>
                    </div>
                  </div>

                  {/* Inline Score Editor inside row */}
                  {isEditingThis && activeEditor && (
                    <WalletInlineEditor
                      compact={compact}
                      editor={activeEditor}
                      saving={isSavingThis}
                      onChangeMode={handleEditorModeChange}
                      onChangeAmount={handleEditorAmountChange}
                      onSelectChip={handleEditorSelectChip}
                      onChangeReason={handleEditorReasonChange}
                      onSubmit={(evt) => void handleSubmitWalletAdjust(evt)}
                      onCancel={handleEditorCancel}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* 2. Persistent Score & Career Leaderboard */}
      <section className="rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Trophy className="h-4 w-4 text-[#FFD166]" />
            <h2 className="text-sm font-bold text-slate-100">
              赛季积分总榜 (持久化 SQLite)
            </h2>
            <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
              {leaderboardView === 'CAREER'
                ? `${careerLeaderboard.length} 人`
                : `${wealthLeaderboard.length} 人`}
            </span>
            <span className="rounded-full border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-[10px] text-slate-400">
              仅持久化真实抖音 UID/SecUID 观众
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Permanent Leaderboard Switcher: Career vs Wealth */}
            <div className="flex rounded-lg border border-slate-800 bg-[#0B1020] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setLeaderboardView('CAREER')}
                className={`rounded-md px-2.5 py-0.5 font-semibold transition ${
                  leaderboardView === 'CAREER'
                    ? 'bg-[#38BDF8]/20 text-[#38BDF8]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                生涯段位榜 ({careerLeaderboard.length})
              </button>
              <button
                type="button"
                onClick={() => setLeaderboardView('WEALTH')}
                className={`rounded-md px-2.5 py-0.5 font-semibold transition ${
                  leaderboardView === 'WEALTH'
                    ? 'bg-[#FFD166]/20 text-[#FFD166]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                永久积分榜 ({wealthLeaderboard.length})
              </button>
            </div>

            {leaderboardView === 'CAREER' && (
              <div className="flex rounded-lg border border-slate-800 bg-[#0B1020] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setCareerFilter('ALL')}
                  className={`rounded-md px-2.5 py-0.5 font-semibold transition ${
                    careerFilter === 'ALL'
                      ? 'bg-[#38BDF8]/20 text-[#38BDF8]'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  全部 ({careerLeaderboard.length})
                </button>
                <button
                  type="button"
                  onClick={() => setCareerFilter('HUMAN')}
                  className={`rounded-md px-2.5 py-0.5 font-semibold transition ${
                    careerFilter === 'HUMAN'
                      ? 'bg-[#FFD166]/20 text-[#FFD166]'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  仅真人 ({humanCareerCount})
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0B1020] px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:border-[#38BDF8] hover:text-[#38BDF8]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>刷新榜单</span>
            </button>

            {!confirmReset && (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-[#FF3B4E]/45 bg-[#FF3B4E]/10 px-2.5 py-1 text-xs font-bold text-[#FF5C6C] transition hover:bg-[#FF3B4E]/20"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>重置赛季</span>
              </button>
            )}
          </div>
        </div>

        {/* Two-step Reset Season Confirmation */}
        {confirmReset && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FF3B4E]/60 bg-[#FF3B4E]/12 px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-xs text-[#FFB3BC]">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#FF3B4E]" />
              <span>
                <strong>二次确认：</strong>确定清空所有赛季积分、段位与历史回合记录吗？此操作不可撤销！
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="rounded-lg border border-slate-700 bg-[#0B1020] px-3 py-1 text-xs font-semibold text-slate-200 hover:bg-slate-800"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busyKey === 'round:RESET_SEASON:'}
                onClick={() => void handleConfirmResetSeason()}
                className="rounded-lg bg-[#FF3B4E] px-3 py-1 text-xs font-extrabold text-white transition hover:brightness-110 disabled:opacity-50"
              >
                确认清空重置
              </button>
            </div>
          </div>
        )}

        {leaderboardView === 'CAREER' ? (
          <div className="overflow-x-auto rounded-lg border border-slate-800/90 bg-[#0B1020]/90">
            <table className="w-full min-w-[820px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-[#080C18] text-[11px] text-slate-400">
                  <th className="px-3 py-2 font-semibold">#</th>
                  <th className="px-3 py-2 font-semibold">玩家</th>
                  <th className="px-3 py-2 font-semibold">生涯段位</th>
                  <th className="px-3 py-2 text-right font-semibold">总积分</th>
                  <th className="px-3 py-2 text-right font-semibold">金库</th>
                  <th className="px-3 py-2 text-right font-semibold">单局最高%</th>
                  <th className="px-3 py-2 text-center font-semibold">冠军数</th>
                  <th className="px-3 py-2 text-center font-semibold">黄袍次数</th>
                  <th className="px-3 py-2 text-center font-semibold">连胜</th>
                  <th className="px-3 py-2 font-semibold">徽章</th>
                  <th className="px-3 py-2 text-right font-semibold">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 tabular-nums">
                {filteredCareerLeaderboard.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="px-4 py-8 text-center text-slate-400">
                      <div className="font-semibold text-slate-300">
                        {careerFilter === 'HUMAN'
                          ? '暂无真实抖音 UID/SecUID 观众上榜'
                          : '暂无 SQLite 持久化积分排行记录'}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">
                        SQLite 仅持久化真实抖音{' '}
                        <code className="font-mono text-slate-300">UID/SecUID</code>{' '}
                        观众战绩；内置模拟观众与本地测试台角色 (
                        <code className="font-mono text-slate-400">bot:*</code> /{' '}
                        <code className="font-mono text-slate-400">host:*</code>)
                        仅在内存运行，不写入永久赛季榜。
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredCareerLeaderboard.map((row, idx) => {
                    const displayRank = careerFilter === 'HUMAN' ? idx + 1 : row.rank;
                    const liveInfo = liveTraderByUserId.get(row.userId);
                    const walletMatch = walletByCanonicalId.get(row.userId);
                    const totalScore =
                      walletMatch?.balance ??
                      row.totalScore ??
                      wealthByUserId.get(row.userId) ??
                      liveInfo?.totalScore ??
                      Math.max(0, ECONOMY.INITIAL_SCORE + row.totalProfit);
                    const vaultScore =
                      liveInfo?.vaultScore ??
                      Math.max(0, Math.round(totalScore - ECONOMY.TABLE_BUY_IN_CAP));
                    const editable = isEditableRealViewerId(row.userId, row.isBot);
                    const isOnline = Boolean(liveInfo || walletMatch?.isOnline);
                    const isEditingThis =
                      activeEditor?.surface === 'career' &&
                      activeEditor.canonicalId === row.userId;
                    const isSavingThis =
                      savingCanonicalId === row.userId ||
                      busyKey === `wallet:adjust:${row.userId}`;

                    const rankColor =
                      displayRank === 1
                        ? 'text-[#FFD166] font-black'
                        : displayRank === 2
                          ? 'text-slate-200 font-bold'
                          : displayRank === 3
                            ? 'text-amber-500 font-bold'
                            : 'text-slate-500';

                    return (
                      <Fragment key={row.userId}>
                        <tr className="transition hover:bg-slate-900/70">
                          <td className={`px-3 py-2 font-mono ${rankColor}`}>
                            {displayRank <= 3
                              ? ['🥇', '🥈', '🥉'][displayRank - 1]
                              : displayRank}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-2">
                              <LeaderboardAvatarCell
                                avatarUrl={row.avatarUrl}
                                nickname={row.nickname}
                                failed={
                                  Boolean(row.avatarUrl && failedAvatars.has(row.avatarUrl.trim()))
                                }
                                onImageError={handleAvatarError}
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="max-w-[120px] truncate font-semibold text-slate-100">
                                    {row.nickname}
                                  </span>
                                  {row.isBot ? (
                                    <span className="rounded border border-slate-700 bg-slate-800/90 px-1 py-0.5 leading-none text-[9px] font-semibold text-slate-400">
                                      模拟
                                    </span>
                                  ) : (
                                    <span className="rounded border border-[#38BDF8]/40 bg-[#38BDF8]/12 px-1 py-0.5 leading-none text-[9px] font-bold text-[#38BDF8]">
                                      真人
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10px] text-slate-500">
                                  {row.totalRounds} 局 · {row.careerExp} EXP
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <span className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-slate-200">
                              <span>{row.rankIcon}</span>
                              <span>{row.rankTierName}</span>
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-extrabold text-[#38BDF8]">
                            {formatPoints(totalScore)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold text-[#FFD166]">
                            {formatPoints(vaultScore)}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono font-bold ${
                              row.bestRoundRoi >= 0 ? 'text-[#FF5C6C]' : 'text-[#24E69B]'
                            }`}
                          >
                            {formatSignedPct(row.bestRoundRoi, 1)}
                          </td>
                          <td className="px-3 py-2 text-center font-mono">
                            <span className="font-bold text-[#FFD166]">
                              {row.championships}
                            </span>
                            <span className="ml-1 text-[10px] text-slate-500">
                              (前三 {row.top3Count})
                            </span>
                          </td>
                          <td className="px-3 py-2 text-center font-mono text-slate-300">
                            🛵 {row.liquidationCount}
                          </td>
                          <td className="px-3 py-2 text-center font-mono font-bold text-[#38BDF8]">
                            {row.winStreak}连
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-1">
                              {row.badges.length === 0 ? (
                                <span className="text-slate-600">-</span>
                              ) : (
                                row.badges.slice(0, 4).map((bId) => {
                                  const meta = BADGE_MAP[bId];
                                  return (
                                    <span
                                      key={bId}
                                      title={meta?.name ?? bId}
                                      className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px]"
                                    >
                                      {meta ? `${meta.icon} ${meta.name}` : bId}
                                    </span>
                                  );
                                })
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right">
                            {editable ? (
                              <button
                                type="button"
                                disabled={savingCanonicalId !== null && !isEditingThis}
                                onClick={() =>
                                  openInlineEditor({
                                    surface: 'career',
                                    canonicalId: row.userId,
                                    nickname: row.nickname,
                                    currentBalance: totalScore,
                                    isOnline,
                                  })
                                }
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-bold transition disabled:opacity-50 ${
                                  isEditingThis
                                    ? 'border-[#38BDF8] bg-[#38BDF8]/20 text-[#38BDF8]'
                                    : 'border-[#FFD166]/45 bg-[#FFD166]/10 text-[#FFD166] hover:border-[#FFD166]/80 hover:bg-[#FFD166]/20'
                                }`}
                              >
                                {isEditingThis ? '收起' : '✏️ 改分'}
                              </button>
                            ) : (
                              <span className="text-[10px] text-slate-600">仅内存</span>
                            )}
                          </td>
                        </tr>
                        {isEditingThis && activeEditor && (
                          <tr className="bg-[#091224]">
                            <td colSpan={11} className="px-3 pb-3 pt-1">
                              <WalletInlineEditor
                                compact={compact}
                                editor={activeEditor}
                                saving={isSavingThis}
                                onChangeMode={handleEditorModeChange}
                                onChangeAmount={handleEditorAmountChange}
                                onSelectChip={handleEditorSelectChip}
                                onChangeReason={handleEditorReasonChange}
                                onSubmit={(evt) => void handleSubmitWalletAdjust(evt)}
                                onCancel={handleEditorCancel}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-800/90 bg-[#0B1020]/90">
            <table className="w-full min-w-[680px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-[#080C18] text-[11px] text-slate-400">
                  <th className="px-3 py-2 font-semibold">#</th>
                  <th className="px-3 py-2 font-semibold">玩家</th>
                  <th className="px-3 py-2 font-semibold">段位</th>
                  <th className="px-3 py-2 text-right font-semibold">永久总积分</th>
                  <th className="px-3 py-2 text-right font-semibold">生涯战绩分</th>
                  <th className="px-3 py-2 text-center font-semibold">冠军数</th>
                  <th className="px-3 py-2 text-right font-semibold">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 tabular-nums">
                {wealthLeaderboard.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      暂无 SQLite 永久积分榜记录
                    </td>
                  </tr>
                ) : (
                  wealthLeaderboard.map((row) => {
                    const liveInfo = liveTraderByUserId.get(row.userId);
                    const walletMatch = walletByCanonicalId.get(row.userId);
                    const totalScore = walletMatch?.balance ?? row.totalScore;
                    const editable = isEditableRealViewerId(row.userId);
                    const isOnline = Boolean(liveInfo || walletMatch?.isOnline);
                    const isEditingThis =
                      activeEditor?.surface === 'wealth' &&
                      activeEditor.canonicalId === row.userId;
                    const isSavingThis =
                      savingCanonicalId === row.userId ||
                      busyKey === `wallet:adjust:${row.userId}`;
                    const rankColor =
                      row.rank === 1
                        ? 'text-[#FFD166] font-black'
                        : row.rank === 2
                          ? 'text-slate-200 font-bold'
                          : row.rank === 3
                            ? 'text-amber-500 font-bold'
                            : 'text-slate-500';

                    return (
                      <Fragment key={row.userId}>
                        <tr className="transition hover:bg-slate-900/70">
                          <td className={`px-3 py-2 font-mono ${rankColor}`}>
                            {row.rank <= 3 ? ['🥇', '🥈', '🥉'][row.rank - 1] : row.rank}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-2">
                              <LeaderboardAvatarCell
                                avatarUrl={row.avatarUrl}
                                nickname={row.nickname}
                                failed={
                                  Boolean(row.avatarUrl && failedAvatars.has(row.avatarUrl.trim()))
                                }
                                onImageError={handleAvatarError}
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="max-w-[130px] truncate font-semibold text-slate-100">
                                    {row.nickname}
                                  </span>
                                  <span className="rounded border border-slate-700/80 bg-slate-900 px-1 py-0.5 font-mono text-[9px] text-slate-400">
                                    #{formatShortViewerId(row.userId)}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <span className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-slate-200">
                              <span>{row.rankIcon}</span>
                              <span>{row.rankTierName}</span>
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-extrabold text-[#38BDF8]">
                            {formatPoints(totalScore)}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono font-bold ${
                              row.lifetimeTradingPnl >= 0 ? 'text-[#FF5C6C]' : 'text-[#24E69B]'
                            }`}
                          >
                            {formatPoints(row.lifetimeTradingPnl, true)}
                          </td>
                          <td className="px-3 py-2 text-center font-mono font-bold text-[#FFD166]">
                            👑 {row.championships}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {editable ? (
                              <button
                                type="button"
                                disabled={savingCanonicalId !== null && !isEditingThis}
                                onClick={() =>
                                  openInlineEditor({
                                    surface: 'wealth',
                                    canonicalId: row.userId,
                                    nickname: row.nickname,
                                    currentBalance: totalScore,
                                    isOnline,
                                  })
                                }
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-bold transition disabled:opacity-50 ${
                                  isEditingThis
                                    ? 'border-[#38BDF8] bg-[#38BDF8]/20 text-[#38BDF8]'
                                    : 'border-[#FFD166]/45 bg-[#FFD166]/10 text-[#FFD166] hover:border-[#FFD166]/80 hover:bg-[#FFD166]/20'
                                }`}
                              >
                                {isEditingThis ? '收起' : '✏️ 改分'}
                              </button>
                            ) : (
                              <span className="text-[10px] text-slate-600">仅内存</span>
                            )}
                          </td>
                        </tr>
                        {isEditingThis && activeEditor && (
                          <tr className="bg-[#091224]">
                            <td colSpan={7} className="px-3 pb-3 pt-1">
                              <WalletInlineEditor
                                compact={compact}
                                editor={activeEditor}
                                saving={isSavingThis}
                                onChangeMode={handleEditorModeChange}
                                onChangeAmount={handleEditorAmountChange}
                                onSelectChip={handleEditorSelectChip}
                                onChangeReason={handleEditorReasonChange}
                                onSubmit={(evt) => void handleSubmitWalletAdjust(evt)}
                                onCancel={handleEditorCancel}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. Interactive OBS Browser Source URL Builder */}
      <section className="rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Tv className="h-4 w-4 text-[#38BDF8]" />
            <h2 className="text-sm font-bold text-slate-100">
              OBS / 抖音直播伴侣 Browser Source 生成器
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full border border-[#38BDF8]/45 bg-[#38BDF8]/12 px-2 py-0.5 text-[10px] font-extrabold text-[#38BDF8]">
              <Smartphone className="h-3 w-3" />
              <span>{PORTRAIT_OBS_CANVAS.badge}</span>
            </span>
          </div>

          <div className="flex rounded-lg border border-slate-800 bg-[#0B1020] p-0.5 text-[10px]">
            {(
              [
                ['current', '当前地址'],
                ['dev', `开发 :${PORTS.CLIENT}`],
                ['prod', `生产 :${PORTS.SERVER}`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setOriginPreset(key)}
                className={`rounded-md px-2 py-0.5 font-semibold transition ${
                  originPreset === key
                    ? 'bg-[#38BDF8]/20 text-[#38BDF8]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className={`grid gap-4 ${compact ? 'grid-cols-1' : 'grid-cols-1 xl:grid-cols-12'}`}>
          {/* Left: Option Controls */}
          <div className={`space-y-3 ${compact ? '' : 'xl:col-span-7'}`}>
            {/* Locked 9:16 Douyin Portrait Layout */}
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-medium text-slate-400">
                <span>1. 画幅比例 (layout)</span>
                <span className="font-mono text-[10px] text-[#38BDF8]">
                  已锁定 layout=vertical
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#38BDF8]/70 bg-[#38BDF8]/10 px-3 py-2.5 text-white">
                <div className="flex items-center gap-2.5">
                  <Smartphone className="h-4 w-4 shrink-0 text-[#38BDF8]" />
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold">
                      <span>{PORTRAIT_OBS_CANVAS.ratio}</span>
                      <span className="rounded border border-[#38BDF8]/45 bg-[#081020]/70 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-[#38BDF8]">
                        {PORTRAIT_OBS_CANVAS.badge}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-300">
                      {PORTRAIT_OBS_CANVAS.width}×{PORTRAIT_OBS_CANVAS.height} ·{' '}
                      {PORTRAIT_OBS_CANVAS.fps}fps · 专为抖音竖屏手机直播优化
                    </div>
                  </div>
                </div>
                <span className="rounded-md border border-[#00D084]/45 bg-[#00D084]/15 px-2 py-0.5 font-mono text-[10px] font-bold text-[#24E69B]">
                  9:16 · 60 FPS
                </span>
              </div>
            </div>

            {/* Background Mode */}
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 text-[11px] font-medium text-slate-400">
                <span>2. 舞台背景 (bg)</span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#00D084]/45 bg-[#00D084]/12 px-2 py-0.5 text-[10px] font-bold text-[#24E69B]">
                  ★ OBS 叠加首选 透明 Alpha (bg=transparent)
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ['dark', '深色演播室', '独立开播直接用', null],
                    ['transparent', '透明 Alpha', '叠加真人摄像头 · 无绿边', 'OBS 推荐'],
                    ['chroma', '绿幕 #00FF00', 'OBS 色度抠像 (次选)', 'Similarity <= 320'],
                  ] as readonly [StageBgMode, string, string, string | null][]
                ).map(([bg, title, desc, badge]) => (
                  <button
                    key={bg}
                    type="button"
                    onClick={() => setUrlOpts((o) => ({ ...o, bg }))}
                    className={`rounded-lg border px-2.5 py-2 text-left transition ${
                      urlOpts.bg === bg
                        ? 'border-[#FFD166]/80 bg-[#FFD166]/15 text-[#FFD166]'
                        : bg === 'transparent'
                          ? 'border-[#00D084]/40 bg-[#0B1020] text-slate-200 hover:border-[#00D084]/70'
                          : 'border-slate-800 bg-[#0B1020] text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="text-xs font-bold">{title}</span>
                      {badge && (
                        <span
                          className={`rounded px-1.5 py-0.5 text-[9px] font-extrabold leading-none ${
                            bg === 'transparent'
                              ? 'border border-[#00D084]/45 bg-[#00D084]/15 text-[#24E69B]'
                              : 'border border-amber-400/35 bg-amber-500/10 text-amber-300'
                          }`}
                        >
                          {badge}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[10px] opacity-75">{desc}</div>
                  </button>
                ))}
              </div>
              {urlOpts.bg === 'chroma' ? (
                <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-[#FFD166]/45 bg-[#FFD166]/10 px-2.5 py-2 text-[11px] leading-relaxed text-[#FFD166]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    <strong>绿幕色度抠像提示：</strong>OBS 色度键滤镜建议控制{' '}
                    <code className="rounded bg-black/30 px-1 font-mono text-[10px] text-white">
                      Similarity &lt;= 320
                    </code>
                    ，防止误抠下压绿柱与边缘；若叠加摄像头或视频底图，更推荐直接改用{' '}
                    <button
                      type="button"
                      onClick={() => setUrlOpts((o) => ({ ...o, bg: 'transparent' }))}
                      className="font-bold text-[#24E69B] underline decoration-[#24E69B]/60 underline-offset-2 hover:brightness-110"
                    >
                      透明 Alpha (bg=transparent)
                    </button>
                    ，原生透明零绿边。
                  </span>
                </div>
              ) : urlOpts.bg === 'transparent' ? (
                <div className="mt-2 rounded-lg border border-[#00D084]/35 bg-[#00D084]/10 px-2.5 py-1.5 text-[11px] text-[#24E69B]">
                  <strong>★ OBS 叠加推荐模式：</strong>浏览器源原生输出透明 Alpha 通道，无需绿幕色度键滤镜，无绿边晕染且文字清晰锐利。
                </div>
              ) : null}
            </div>

            {/* Boolean Toggles */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setUrlOpts((o) => ({ ...o, audio: !o.audio }))}
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                  urlOpts.audio
                    ? 'border-[#00D084]/50 bg-[#00D084]/12 text-[#00D084]'
                    : 'border-slate-800 bg-[#0B1020] text-slate-400'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  {urlOpts.audio ? (
                    <Volume2 className="h-3.5 w-3.5" />
                  ) : (
                    <VolumeX className="h-3.5 w-3.5" />
                  )}
                  音效 audio
                </span>
                <span>{urlOpts.audio ? '开' : '关'}</span>
              </button>

              <button
                type="button"
                onClick={() => setUrlOpts((o) => ({ ...o, safezone: !o.safezone }))}
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                  urlOpts.safezone
                    ? 'border-[#FFD166]/55 bg-[#FFD166]/12 text-[#FFD166]'
                    : 'border-slate-800 bg-[#0B1020] text-slate-400'
                }`}
              >
                <span>安全区线 safezone</span>
                <span>{urlOpts.safezone ? '开' : '关'}</span>
              </button>

              <button
                type="button"
                onClick={() => setUrlOpts((o) => ({ ...o, obs: !o.obs }))}
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                  urlOpts.obs
                    ? 'border-[#38BDF8]/55 bg-[#38BDF8]/12 text-[#38BDF8]'
                    : 'border-slate-800 bg-[#0B1020] text-slate-400'
                }`}
              >
                <span>纯净模式 obs</span>
                <span>{urlOpts.obs ? '开' : '关'}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  setUrlOpts((o) => ({ ...o, hd: o.hd === 2 ? undefined : 2 }))
                }
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                  urlOpts.hd === 2
                    ? 'border-[#A78BFA]/65 bg-[#A78BFA]/15 text-[#DDD6FE]'
                    : 'border-slate-800 bg-[#0B1020] text-slate-400'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  <span>2× 超清锐化 (M4/Retina)</span>
                </span>
                <span>{urlOpts.hd === 2 ? '开' : '关'}</span>
              </button>
            </div>

            {/* Generated URL Box + Actions */}
            <div className="rounded-xl border border-[#38BDF8]/35 bg-[#080C18] p-3">
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                生成的浏览器源地址 (Browser Source URL)
              </div>
              <code className="block break-all rounded-lg border border-slate-800 bg-[#0B1020] px-3 py-2 font-mono text-xs text-[#38BDF8]">
                {generatedStageUrl}
              </code>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#38BDF8] px-3.5 py-2 text-xs font-extrabold text-[#081020] transition hover:brightness-110 active:scale-[0.99]"
                >
                  {copiedUrl ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedUrl ? '已复制 URL' : '一键复制 URL'}</span>
                </button>

                <a
                  href={generatedStageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-bold text-slate-100 transition hover:border-[#38BDF8] hover:text-[#38BDF8]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>新标签页预览</span>
                </a>
              </div>
            </div>
          </div>

          {/* Right: Recommended OBS Canvas Settings */}
          <div
            className={`flex flex-col justify-between rounded-xl border border-slate-800 bg-[#0B1020]/90 p-3.5 ${
              compact ? '' : 'xl:col-span-5'
            }`}
          >
            <div>
              <div className="mb-2.5 flex items-center gap-1.5 text-xs font-bold text-[#FFD166]">
                <ShieldCheck className="h-4 w-4" />
                <span>OBS Studio / 直播伴侣推荐参数</span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                <div className="rounded-lg border border-slate-800 bg-[#10172A] p-2.5">
                  <div className="text-[10px] text-slate-400">
                    画布与源分辨率 ({PORTRAIT_OBS_CANVAS.ratio})
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-extrabold text-white">
                    {PORTRAIT_OBS_CANVAS.width} × {PORTRAIT_OBS_CANVAS.height}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#10172A] p-2.5">
                  <div className="text-[10px] text-slate-400">推荐帧率</div>
                  <div className="mt-0.5 font-mono text-sm font-extrabold text-[#00D084]">
                    {PORTRAIT_OBS_CANVAS.fps} FPS
                  </div>
                </div>
              </div>

              <ul className="mt-3 space-y-1.5 text-[11px] leading-relaxed text-slate-300">
                <li>
                  • <strong className="text-white">音频控制：</strong>在 OBS 浏览器源属性勾选{' '}
                  <span className="text-[#38BDF8]">「通过 OBS 控制音频」</span>，便于独立调节音效音量。
                </li>
                <li>
                  • <strong className="text-white">稳定连线：</strong>请
                  <span className="text-[#FFD166]"> 取消勾选</span>「不可见时关闭源」，切换场景不掉线。
                </li>
                <li>
                  • <strong className="text-white">竖屏安全区：</strong>核心能量波与红绿对战大厅已严格约束在{' '}
                  <code className="font-mono text-[#38BDF8]">y=160..1540</code>，避开抖音原生按钮与弹幕遮挡。
                </li>
                <li>
                  • <strong className="text-white">透明叠加优先：</strong>叠加摄像头优先选{' '}
                  <code className="font-mono text-[#24E69B]">bg=transparent</code>（原生无绿边）；若必须使用绿幕{' '}
                  <code className="font-mono text-[#FFD166]">bg=chroma</code>，请控制 OBS 色度键{' '}
                  <code className="font-mono text-[#FFD166]">Similarity &lt;= 320</code>。
                </li>
                <li>
                  • <strong className="text-white">清晰度控制：</strong>
                  <code className="font-mono text-[#38BDF8]">obs=1</code> 默认锁定 DPR=1 并隐藏悬浮条；叠加{' '}
                  <code className="font-mono text-[#DDD6FE]">hd=2</code> 开启 2× 超采样，画面与文字零模糊。
                </li>
              </ul>

              <div className="mt-2.5 rounded-lg border border-[#A78BFA]/35 bg-[#A78BFA]/10 px-2.5 py-2 text-[11px] leading-relaxed text-slate-200">
                <strong className="text-[#DDD6FE]">🍎 macOS 原生独立舞台 App（推流免缩放模糊）：</strong>
                直接运行{' '}
                <code className="rounded bg-black/35 px-1 py-0.5 font-mono text-[10px] text-[#38BDF8]">
                  desktop/能量大乱斗舞台.app
                </code>
                （默认 <code className="font-mono text-[#FFD166]">540×960 pt = 1080×1920</code> Retina 原画 +{' '}
                <code className="font-mono text-[#DDD6FE]">hd=2</code>），抖音直播伴侣直接窗口采集！
              </div>
            </div>

            <div className="mt-3 rounded-lg border border-slate-800/80 bg-[#080C18] px-2.5 py-2 text-[10px] text-slate-400">
              <strong className="text-slate-300">常驻合规声明：</strong>
              {COMPLIANCE_DISCLAIMER}
            </div>
          </div>
        </div>
      </section>

      {/* 4. Recent Rounds History Table */}
      <section className="rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-[#38BDF8]" />
            <h2 className="text-sm font-bold text-slate-100">近期回合战报</h2>
            <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
              {roundHistory.length} 局
            </span>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-slate-800/90 bg-[#0B1020]/90">
          <table className="w-full min-w-[600px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-[#080C18] text-[11px] text-slate-400">
                <th className="px-3 py-2 font-semibold">局次</th>
                <th className="px-3 py-2 font-semibold">热梗赛道</th>
                <th className="px-3 py-2 text-right font-semibold">基准 → 结算</th>
                <th className="px-3 py-2 text-right font-semibold">波幅%</th>
                <th className="px-3 py-2 text-right font-semibold">互动笔数</th>
                <th className="px-3 py-2 font-semibold">本局积分王</th>
                <th className="px-3 py-2 text-right font-semibold">时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 tabular-nums">
              {roundHistory.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    暂无历史对局记录
                  </td>
                </tr>
              ) : (
                roundHistory.map((row) => {
                  const pctColor =
                    row.changePct > 0.0001
                      ? 'text-[#FF3B4E]'
                      : row.changePct < -0.0001
                        ? 'text-[#00D084]'
                        : 'text-slate-300';
                  return (
                    <tr
                      key={`${row.roundId}_${row.finishedAt}`}
                      className="transition hover:bg-slate-900/70"
                    >
                      <td className="px-3 py-2 font-mono font-bold text-[#38BDF8]">
                        #{row.roundId}
                      </td>
                      <td className="px-3 py-2">
                        <span className="mr-1.5 font-mono text-[11px] text-slate-400">
                          {row.stockCode}
                        </span>
                        <span className="font-semibold text-slate-100">
                          {row.stockName}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-slate-300">
                        {formatPrice(row.openPrice)} → {formatPrice(row.closePrice)}
                      </td>
                      <td className={`px-3 py-2 text-right font-mono font-bold ${pctColor}`}>
                        {formatSignedPct(row.changePct)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-slate-400">
                        {formatCompactNumber(row.totalTrades)} 笔
                      </td>
                      <td className="px-3 py-2">
                        {row.winnerNickname ? (
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-[#FFD166]">
                              👑 {row.winnerNickname}
                            </span>
                            {row.winnerRoi !== undefined && (
                              <span
                                className={`font-mono text-[11px] font-bold ${
                                  row.winnerRoi >= 0 ? 'text-[#FF5C6C]' : 'text-[#24E69B]'
                                }`}
                              >
                                ({formatSignedPct(row.winnerRoi, 1)})
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-600">-</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-[11px] text-slate-500">
                        {formatDateTimeShort(row.finishedAt)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export const ObsAndRankingsTab = memo(ObsAndRankingsTabImpl);
ObsAndRankingsTab.displayName = 'ObsAndRankingsTab';
