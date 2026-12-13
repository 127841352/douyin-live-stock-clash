import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Bot,
  CheckCircle2,
  Clapperboard,
  Crown,
  Dices,
  Eye,
  Flame,
  Gift,
  Heart,
  LogIn,
  MessageSquare,
  Mountain,
  Rocket,
  Send,
  Share2,
  Shield,
  ShieldOff,
  Sliders,
  Sparkles,
  User,
  UserCheck,
  UserPlus,
  UserX,
  Zap,
} from 'lucide-react';
import {
  ECONOMY,
  lookupKnownGift,
  resolveGiftEffectRule,
  type GameStateSnapshot,
  type GiftTier,
  type HostInjectActionRequest,
  type HostPatternTriggerRequest,
  type HostPriceNudgeRequest,
  type HostRoundControlRequest,
  type HostSimulatorUpdateRequest,
  type HostTriggerEventRequest,
  type KnownDouyinGift,
  type SimulatorConfig,
  type SimulatorIntensity,
  type TraderZone,
} from '@livestock/shared';
import {
  deriveConsoleUserId,
  formatPoints,
  formatPrice,
  formatSignedPct,
  generateRandomChineseNickname,
} from '../format';
import { FOLLOW_GATE_REASSURANCE_NOTE } from '../bridgeDiagnostics';
import { GO_LIVE_CLEAN_SUCCESS_TOAST } from '../useConsoleApi';

export const SOLO_TEST_VIEWER_NICKNAME = '测试员1号';
export const SOLO_TEST_MODE_LABEL = '空房单人测试';

export function buildSoloTestInjectRequest(
  nickname: string,
  kind: 'ENTER' | 'FOLLOW' | 'CHAT' | 'LIKE' | 'GIFT',
  extra?: Partial<HostInjectActionRequest>
): HostInjectActionRequest {
  const safeNickname = nickname.trim() || SOLO_TEST_VIEWER_NICKNAME;
  return {
    ...extra,
    kind,
    userId: deriveConsoleUserId(safeNickname),
    nickname: safeNickname,
  };
}

export interface InteractivePlaygroundTabProps {
  compact: boolean;
  snapshot: GameStateSnapshot | null;
  gifts: readonly KnownDouyinGift[];
  busyKey: string | null;
  goLiveCleanAck?: boolean;
  requestedNickname?: string | null;
  requestedNicknameSeq?: number;
  onInjectAction: (req: HostInjectActionRequest, label?: string) => Promise<boolean>;
  onUpdateSimulator: (
    req: HostSimulatorUpdateRequest,
    silent?: boolean
  ) => Promise<boolean>;
  onGoLiveClean?: (includeHostTestUsers?: boolean) => Promise<boolean>;
  onTriggerPattern: (req: HostPatternTriggerRequest, label?: string) => Promise<boolean>;
  onTriggerEvent: (req: HostTriggerEventRequest, label?: string) => Promise<boolean>;
  onNudgePrice: (req: HostPriceNudgeRequest, label?: string) => Promise<boolean>;
  onControlRound?: (req: HostRoundControlRequest, label?: string) => Promise<boolean>;
  onNotify: (
    kind: 'success' | 'error' | 'info' | 'warning',
    title: string,
    detail?: string
  ) => void;
}

const COMMAND_CHIPS: readonly {
  cmd: string;
  hint?: string;
  tone: 'bull' | 'bear' | 'neutral' | 'gold' | 'cyan';
}[] = [
  { cmd: '1', hint: '500上冲', tone: 'bull' },
  { cmd: '11', hint: '1000满冲', tone: 'bull' },
  { cmd: '2', hint: '500下压', tone: 'bear' },
  { cmd: '22', hint: '1000满压', tone: 'bear' },
  { cmd: '3', hint: '落袋500', tone: 'neutral' },
  { cmd: '33', hint: '全落袋', tone: 'neutral' },
  { cmd: '掉头', hint: '换队', tone: 'gold' },
  { cmd: '查', hint: '查分', tone: 'cyan' },
  { cmd: '积分', hint: '查战绩', tone: 'cyan' },
  { cmd: '选1', tone: 'cyan' },
  { cmd: '选2', tone: 'cyan' },
  { cmd: '选3', tone: 'cyan' },
];

export const AUTO_REPLY_COMMENT_PRESETS: readonly {
  id: string;
  label: string;
  text: string;
  tone: 'bull' | 'bear' | 'neutral' | 'gold' | 'cyan';
}[] = [
  { id: 'how_to_play', label: '💬 问「怎么玩呀？」', text: '怎么玩呀？', tone: 'cyan' },
  { id: 'roast_boss', label: '👔 吐槽「老板又在画大饼！」', text: '老板又在画大饼！', tone: 'gold' },
  { id: 'bull_call', label: '🔥 喊「上冲还能继续狂飙吗？」', text: '上冲还能继续狂飙吗？', tone: 'bull' },
  { id: 'mountain_sos', label: '🛵 喊「黄袍加身送外卖救命」', text: '黄袍加身送外卖救命', tone: 'bear' },
];

const CHIP_STYLES: Record<(typeof COMMAND_CHIPS)[number]['tone'], string> = {
  bull: 'border-[#FF3B4E]/45 bg-[#FF3B4E]/12 text-[#FF5C6C] hover:bg-[#FF3B4E]/25',
  bear: 'border-[#00D084]/45 bg-[#00D084]/12 text-[#24E69B] hover:bg-[#00D084]/25',
  neutral: 'border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700',
  gold: 'border-[#FFD166]/45 bg-[#FFD166]/12 text-[#FFD166] hover:bg-[#FFD166]/25',
  cyan: 'border-[#38BDF8]/40 bg-[#38BDF8]/12 text-[#38BDF8] hover:bg-[#38BDF8]/25',
};

const ZONE_META: Record<TraderZone, { label: string; cls: string }> = {
  BULL: {
    label: '上冲阵营',
    cls: 'border-[#FF3B4E]/50 bg-[#FF3B4E]/15 text-[#FF5C6C]',
  },
  BEAR: {
    label: '下压阵营',
    cls: 'border-[#00D084]/50 bg-[#00D084]/15 text-[#24E69B]',
  },
  CASH: {
    label: '围观席',
    cls: 'border-slate-600 bg-slate-800/80 text-slate-200',
  },
  ROOFTOP: {
    label: '🛵 黄袍加身',
    cls: 'border-[#FFD166]/55 bg-[#FFD166]/15 text-[#FFD166]',
  },
};

const GIFT_TIER_BADGE: Record<GiftTier, string> = {
  MICRO: 'bg-slate-800 text-slate-300 border-slate-700',
  SMALL: 'bg-sky-500/15 text-[#38BDF8] border-[#38BDF8]/35',
  MEDIUM: 'bg-purple-500/15 text-purple-300 border-purple-400/35',
  LARGE: 'bg-[#FF3B4E]/15 text-[#FF5C6C] border-[#FF3B4E]/40',
  WHALE: 'bg-amber-500/20 text-[#FFD166] border-[#FFD166]/45',
  EPIC: 'bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-400/50',
  LEGENDARY:
    'bg-gradient-to-r from-[#FFD166]/25 to-[#FF3B4E]/25 text-[#FFD166] border-[#FFD166]/60',
};

const INTENSITY_PRESETS: readonly {
  id: SimulatorIntensity;
  label: string;
  desc: string;
  defaultBots: number;
}[] = [
  { id: 'QUIET', label: '安静', desc: '慢热暖场', defaultBots: 25 },
  { id: 'LIVELY', label: '热闹', desc: '默认标准', defaultBots: 65 },
  { id: 'FRENZY', label: '狂热', desc: '高频互动', defaultBots: 130 },
  { id: 'MEGA', label: '爆满', desc: '百人激战', defaultBots: 210 },
];

const GIFT_FREQ_OPTIONS: readonly {
  id: SimulatorConfig['giftFrequency'];
  label: string;
}[] = [
  { id: 'OFF', label: '关闭' },
  { id: 'LOW', label: '低频' },
  { id: 'MEDIUM', label: '中频' },
  { id: 'HIGH', label: '高频' },
];

const DEFAULT_SIM: SimulatorConfig = {
  enabled: true,
  intensity: 'LIVELY',
  targetBotCount: 65,
  sentimentBias: 0,
  giftFrequency: 'LOW',
  leverageAppetite: 0.45,
};

type DemoScriptId = 'pattern_top_show' | 'mountain_flip_show' | 'full_comeback_show';
type SoloRoomMode = 'solo_guest' | 'solo_follower' | 'zero_room' | 'restore_sim';

function InteractivePlaygroundTabImpl({
  compact,
  snapshot,
  gifts,
  busyKey,
  goLiveCleanAck = false,
  requestedNickname,
  requestedNicknameSeq,
  onInjectAction,
  onUpdateSimulator,
  onGoLiveClean,
  onTriggerPattern,
  onTriggerEvent,
  onNudgePrice,
  onControlRound,
  onNotify,
}: InteractivePlaygroundTabProps) {
  // Manual Event Injector state (100% compliant defaults)
  const [nickname, setNickname] = useState(
    () => requestedNickname?.trim() || SOLO_TEST_VIEWER_NICKNAME
  );
  const [chatText, setChatText] = useState('1');
  const [soloQuickChat, setSoloQuickChat] = useState('');
  const [soloModeActionBusy, setSoloModeActionBusy] = useState<SoloRoomMode | null>(null);
  const [customLikeCount, setCustomLikeCount] = useState(20);
  const [selectedGiftName, setSelectedGiftName] = useState(gifts[0]?.name ?? '小心心');
  const [giftCount, setGiftCount] = useState(1);
  const [giftListAtBottom, setGiftListAtBottom] = useState(false);
  const [runningScript, setRunningScript] = useState<DemoScriptId | null>(null);
  const [guestTestBusy, setGuestTestBusy] = useState(false);

  // Simulator local mirror with debounce for smooth slider drag
  const [simDraft, setSimDraft] = useState<SimulatorConfig>(
    snapshot?.simulator ?? DEFAULT_SIM
  );
  const isEditingSliderRef = useRef(false);
  const sliderDebounceRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (sliderDebounceRef.current !== null) {
        window.clearTimeout(sliderDebounceRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (requestedNickname && requestedNickname.trim()) {
      setNickname(requestedNickname.trim());
    }
  }, [requestedNickname, requestedNicknameSeq]);

  useEffect(() => {
    if (snapshot?.simulator && !isEditingSliderRef.current) {
      setSimDraft(snapshot.simulator);
    }
  }, [snapshot?.simulator]);

  const selectedGift = useMemo(
    () => gifts.find((g) => g.name === selectedGiftName) ?? gifts[0],
    [gifts, selectedGiftName]
  );

  const quickHeartGift = useMemo(
    () =>
      gifts.find((g) => g.name === '小心心') ??
      lookupKnownGift('小心心') ?? { name: '小心心', diamonds: 1, icon: '❤️' },
    [gifts]
  );

  const quickPorscheGift = useMemo(
    () =>
      gifts.find((g) => g.name === '保时捷') ??
      lookupKnownGift('保时捷') ?? { name: '保时捷', diamonds: 1200, icon: '🏎️' },
    [gifts]
  );

  const totalGiftDiamonds = (selectedGift?.diamonds ?? 1) * Math.max(1, giftCount);
  const resolvedGiftRule = useMemo(
    () =>
      resolveGiftEffectRule(
        selectedGift?.name ?? '小心心',
        totalGiftDiamonds,
        giftCount
      ),
    [selectedGift?.name, totalGiftDiamonds, giftCount]
  );

  const effectiveNickname = nickname.trim() || SOLO_TEST_VIEWER_NICKNAME;
  const effectiveUserId = useMemo(
    () => deriveConsoleUserId(effectiveNickname),
    [effectiveNickname]
  );

  // Locate current test viewer live in snapshot.traders
  const activeViewerState = useMemo(() => {
    if (!snapshot) return null;
    const canonicalHostId = `host:${effectiveUserId}`;
    return (
      snapshot.traders.find(
        (t) => t.userId === effectiveUserId || t.userId === canonicalHostId
      ) ??
      snapshot.traders.find((t) => t.nickname === effectiveNickname) ??
      null
    );
  }, [snapshot, effectiveUserId, effectiveNickname]);

  const sendInject = async (
    partial: Omit<HostInjectActionRequest, 'nickname' | 'userId'>,
    label?: string
  ) => {
    await onInjectAction(
      {
        ...partial,
        userId: effectiveUserId,
        nickname: effectiveNickname,
      },
      label
    );
  };

  const handleChatSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const content = chatText.trim();
    if (!content) return;
    await sendInject({ kind: 'CHAT', content }, `${effectiveNickname} 发送「${content}」`);
  };

  const handleSoloQuickChatSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const content = soloQuickChat.trim();
    if (!content) return;
    const ok = await onInjectAction(
      buildSoloTestInjectRequest(effectiveNickname, 'CHAT', { content }),
      `${effectiveNickname} 发送「${content}」`
    );
    if (ok && mountedRef.current) {
      setSoloQuickChat('');
    }
  };

  const handleSoloRoomMode = async (mode: SoloRoomMode) => {
    if (soloModeActionBusy) return;
    setSoloModeActionBusy(mode);
    try {
      if (mode === 'restore_sim') {
        setSimDraft((prev) => ({ ...prev, enabled: true }));
        await onUpdateSimulator({ enabled: true });
        return;
      }

      if (onGoLiveClean) {
        const cleaned = await onGoLiveClean(true);
        if (!cleaned || !mountedRef.current) return;
      } else {
        await onUpdateSimulator({
          enabled: false,
          clearBots: true,
          includeHostTestUsers: true,
        });
        if (!mountedRef.current) return;
      }

      if (mode === 'solo_guest') {
        await onInjectAction(
          buildSoloTestInjectRequest(effectiveNickname, 'ENTER', { isFollower: false }),
          `1人空房就绪：${effectiveNickname} 未关注进场`
        );
      } else if (mode === 'solo_follower') {
        await onInjectAction(
          buildSoloTestInjectRequest(effectiveNickname, 'FOLLOW', { isFollower: true }),
          `1人空房就绪：${effectiveNickname} 已关注上场`
        );
      } else {
        onNotify(
          'info',
          '纯0人空房已就绪',
          '已清空全部模拟观众与测试角色，当前直播间为 0 人状态'
        );
      }
    } finally {
      if (mountedRef.current) {
        setSoloModeActionBusy(null);
      }
    }
  };

  const waitMs = (ms: number) =>
    new Promise<void>((resolve) => {
      window.setTimeout(resolve, ms);
    });

  // 1-Click Test Unfollowed Guest Speaking (triggers follow-gate spotlight bubble on stage)
  const handleTestUnfollowedGuest = async () => {
    if (guestTestBusy) return;
    setGuestTestBusy(true);
    try {
      const suffix = Math.floor(100 + Math.random() * 900);
      const guestNick = `围观路人${suffix}`;
      const guestId = `host_guest_${Date.now().toString(36)}_${suffix}`;
      await onInjectAction(
        {
          kind: 'ENTER',
          userId: guestId,
          nickname: guestNick,
          isFollower: false,
        },
        `${guestNick} 进入围观席 (未关注)`
      );
      await waitMs(180);
      if (!mountedRef.current) return;
      await onInjectAction(
        {
          kind: 'CHAT',
          userId: guestId,
          nickname: guestNick,
          content: '1',
          isFollower: false,
        },
        `${guestNick} 未关注尝试扣「1」`
      );
      onNotify(
        'info',
        `👀 已测试未关注路人「${guestNick}」发言`,
        !requireFollowToTrade
          ? '免关注直接进队成功（首次发送自动送 1,000 分）！如需测试拦截引导，可在 Tab 1 开启「关注后解锁弹幕互动」'
          : '舞台已弹出「点关注领 1,000 分进队竞技」引导气泡！'
      );
    } finally {
      if (mountedRef.current) {
        setGuestTestBusy(false);
      }
    }
  };

  // 3 Compliant One-Click Drama Presets
  const runDemoScript = async (scriptId: DemoScriptId) => {
    if (runningScript) return;
    setRunningScript(scriptId);
    try {
      const targetUser = {
        userId: effectiveUserId,
        nickname: effectiveNickname,
      };

      if (scriptId === 'pattern_top_show') {
        await onInjectAction(
          { kind: 'FOLLOW', ...targetUser, isFollower: true },
          `${effectiveNickname} 关注上场`
        );
        await onInjectAction(
          { kind: 'CHAT', ...targetUser, content: '1', isFollower: true },
          `${effectiveNickname} 扣「1」上冲冲锋`
        );
        await onTriggerPattern({ patternId: 'W_BOTTOM' }, '双谷反弹突破');
        await onTriggerEvent({ templateId: 'boss_support_surge' }, '超级加速浪');
        await waitMs(450);
        if (!mountedRef.current) return;
        await onNudgePrice({ preset: 'SEAL_LIMIT_UP' }, '冲顶测试');
        onNotify(
          'success',
          '🔥 波形冲顶秀已引爆！',
          `${effectiveNickname} 站队上冲 + 双谷反弹突破 + 冲顶线测试`
        );
      } else if (scriptId === 'mountain_flip_show') {
        let curPrice = snapshot?.currentPrice ?? ECONOMY.SCORE_BASE_PRICE;
        const floorPrice = snapshot?.limitDownPrice ?? 90;
        const ceilingPrice = snapshot?.limitUpPrice ?? 110;

        if (snapshot?.phase === 'SETTLEMENT' && onControlRound) {
          await onControlRound({ action: 'NEXT_ROUND' }, '开启新局');
          await onControlRound(
            { action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' },
            '进入红绿激战'
          );
          curPrice = ECONOMY.SCORE_BASE_PRICE;
        } else if (snapshot?.phase === 'PRE_OPEN' && onControlRound) {
          await onControlRound(
            { action: 'SKIP_TO_PHASE', phase: 'MORNING_SESSION' },
            '进入红绿激战'
          );
        }

        await onInjectAction(
          { kind: 'FOLLOW', ...targetUser, isFollower: true },
          `${effectiveNickname} 关注上场`
        );
        if (activeViewerState?.onRooftop) {
          const neededLikes = Math.max(
            45,
            Math.ceil(
              (activeViewerState.cooldownTotalMs || ECONOMY.COOLDOWN_MS) /
                ECONOMY.LIKE_REDUCE_COOLDOWN_MS
            ) + 5
          );
          await onInjectAction(
            { kind: 'LIKE', ...targetUser, likeCount: neededLikes, isFollower: true },
            `${effectiveNickname} 点赞秒脱袍重返赛场`
          );
        } else if (activeViewerState?.position) {
          // Clear any pre-existing low-entry position so fresh `11` enters at the peak!
          await onInjectAction(
            { kind: 'CHAT', ...targetUser, content: '33', isFollower: true },
            `${effectiveNickname} 落袋重置准备高位重开`
          );
        }

        // Guarantee >= 10.0 pts downward room above floor right before entry so a sharp >= 5.00 pt drop
        // always wipes out all 4 positions without getting clamped by limit-down!
        if (curPrice - floorPrice < 10.0) {
          const targetLift = Math.min(ceilingPrice - 1.5, floorPrice + 11.2);
          const liftPct = Number((targetLift / Math.max(1, curPrice) - 1).toFixed(4));
          if (liftPct > 0.005) {
            await onNudgePrice({ deltaPct: liftPct }, '拉高蓄势点位');
            curPrice = targetLift;
          }
        }

        const stamp = Date.now().toString(36);
        const squad = [
          targetUser,
          { userId: `host_wipe_${stamp}_1`, nickname: '满档冲锋小李' },
          { userId: `host_wipe_${stamp}_2`, nickname: '追风先锋大刘' },
          { userId: `host_wipe_${stamp}_3`, nickname: '重拳出击阿凯' },
        ];
        await Promise.all(
          squad.map((member, idx) =>
            onInjectAction(
              { kind: 'CHAT', ...member, content: '11', isFollower: true },
              idx === 0
                ? `${effectiveNickname} 扣「11」满档 1,000 分上冲`
                : undefined
            )
          )
        );

        await waitMs(260);
        if (!mountedRef.current) return;

        // Sharp -6.80 pt drop (>= 5.00 pt wipeout threshold & >= 2.8 pt volatility threshold, staying clear of limit-down seal)
        const dropPct = Number((-6.8 / Math.max(1, curPrice)).toFixed(4));
        await onNudgePrice({ deltaPct: dropPct }, '短时急降 >5点 连环清零');
        onNotify(
          'warning',
          '🛵 黄袍翻车秀 + 风暴大动画已触发！',
          '满档上冲遭遇 >5.00 点急降连环清零并触发风暴大动画 — 点击下方「+20 减CD」体验点赞加速脱袍返场'
        );
      } else if (scriptId === 'full_comeback_show') {
        await onInjectAction(
          { kind: 'FOLLOW', ...targetUser, isFollower: true },
          `${effectiveNickname} 霸气返场`
        );
        await onInjectAction(
          {
            kind: 'GIFT',
            ...targetUser,
            giftName: '嘉年华',
            giftCount: 1,
            diamondCount: 30000,
            isFollower: true,
          },
          `${effectiveNickname} 送出 🎡嘉年华×1 (MAX推力)`
        );
        await onTriggerEvent({ templateId: 'warm_wind_rescue' }, '全员暖风回血');
        await waitMs(450);
        if (!mountedRef.current) return;
        if (snapshot?.limitStatus.state === 'LIMIT_DOWN') {
          await onNudgePrice({ preset: 'BREAK_BOARD' }, '破盾反转');
        } else {
          await onNudgePrice({ deltaPct: 0.02 }, '+2% 上冲助推');
        }
        onNotify(
          'success',
          '👑 满血逆转秀已引爆！',
          '外卖骑手全员清零冷却 + 嘉年华 MAX 终极推力平缓反攻'
        );
      }
    } finally {
      if (mountedRef.current) {
        setRunningScript(null);
      }
    }
  };

  const commitSimImmediate = (patch: HostSimulatorUpdateRequest, silent = false) => {
    setSimDraft((prev) => ({ ...prev, ...patch }));
    void onUpdateSimulator(patch, silent);
  };

  const scheduleSimSlider = (patch: HostSimulatorUpdateRequest) => {
    isEditingSliderRef.current = true;
    setSimDraft((prev) => ({ ...prev, ...patch }));
    if (sliderDebounceRef.current !== null) {
      window.clearTimeout(sliderDebounceRef.current);
    }
    sliderDebounceRef.current = window.setTimeout(() => {
      void onUpdateSimulator(patch, true).finally(() => {
        isEditingSliderRef.current = false;
      });
    }, 160);
  };

  // Live Mountain Cooldown calculation
  const serverTime = snapshot?.serverTime ?? Date.now();
  const cooldownExpiry = activeViewerState
    ? Math.max(activeViewerState.cooldownUntil ?? 0, activeViewerState.reviveReadyAt ?? 0)
    : 0;
  const mountainCooldownSec =
    activeViewerState?.onRooftop && cooldownExpiry > serverTime
      ? Math.ceil((cooldownExpiry - serverTime) / 1000)
      : 0;
  const mountainTotalSec = Math.max(
    1,
    Math.round((activeViewerState?.cooldownTotalMs || ECONOMY.COOLDOWN_MS) / 1000)
  );
  const mountainProgressPct = activeViewerState?.onRooftop
    ? Math.max(0, Math.min(100, (mountainCooldownSec / mountainTotalSec) * 100))
    : 0;

  const cannonTarget = Math.max(
    240,
    snapshot?.likeCannon?.targetLikes ?? 240
  );
  const bullLikes = snapshot?.likeCannon?.bullLikes ?? 0;
  const bearLikes = snapshot?.likeCannon?.bearLikes ?? 0;
  const bullCooldownSec =
    snapshot?.likeCannon?.bullCoolingDown && snapshot.likeCannon.bullCooldownMs
      ? Math.ceil(snapshot.likeCannon.bullCooldownMs / 1000)
      : 0;
  const bearCooldownSec =
    snapshot?.likeCannon?.bearCoolingDown && snapshot.likeCannon.bearCooldownMs
      ? Math.ceil(snapshot.likeCannon.bearCooldownMs / 1000)
      : 0;
  const isGoLiveCleanBusy = busyKey === 'round:GO_LIVE_CLEAN:';
  const requireFollowToTrade = snapshot?.requireFollowToTrade ?? false;
  const totalTraders = snapshot
    ? snapshot.sentiment.bullCount +
      snapshot.sentiment.bearCount +
      snapshot.sentiment.cashCount +
      snapshot.sentiment.rooftopCount
    : 0;
  const isSimEnabled = snapshot?.simulator.enabled ?? simDraft.enabled;
  const isCleanSoloRoom = Boolean(snapshot) && totalTraders <= 1 && !isSimEnabled;

  return (
    <div className="space-y-4">
      {/* 0. Empty-Room Solo Practical Test Deck (VERY TOP, zero-scroll 1-person controls) */}
      <section
        data-testid="solo-empty-room-card"
        className="space-y-3 rounded-xl border border-[#38BDF8]/45 bg-gradient-to-br from-[#0F1B33] via-[#10182C] to-[#0E1E29] p-3.5 shadow-lg shadow-black/30"
      >
        {/* Header + Live Empty-Room Telemetry Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <User className="h-4 w-4 shrink-0 text-[#38BDF8]" />
            <h2 className="text-sm font-extrabold text-white">
              空直播间 · 单人实战测试台
            </h2>
            <span className="text-[11px] text-slate-400">
              模仿 0→1 人冷启动空直播间，一键清场并单人操控进场、关注、进队与互动
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
            <span
              data-testid="solo-room-total-traders"
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono font-bold ${
                isCleanSoloRoom
                  ? 'border-[#00D084]/60 bg-[#00D084]/18 text-[#6EE7B7] shadow-sm shadow-[#00D084]/15'
                  : 'border-slate-700 bg-slate-900/90 text-slate-200'
              }`}
            >
              全房总人数: {totalTraders} 人
            </span>
            <span
              data-testid="solo-room-sim-status"
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-bold ${
                !isSimEnabled
                  ? 'border-[#00D084]/55 bg-[#00D084]/15 text-[#6EE7B7]'
                  : 'border-amber-400/55 bg-amber-500/15 text-amber-200'
              }`}
            >
              模拟观众: {isSimEnabled ? '运行中' : '已关闭'}
            </span>
          </div>
        </div>

        {/* Live Single Test Viewer Status Pill */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/90 bg-[#090F1E]/90 px-2.5 py-2 text-[11px] tabular-nums">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-semibold text-slate-400">当前测试角色:</span>
            <span className="font-bold text-white">{effectiveNickname}</span>
            {activeViewerState ? (
              <>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                    ZONE_META[activeViewerState.zone].cls
                  }`}
                >
                  {ZONE_META[activeViewerState.zone].label}
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                    activeViewerState.isFollower
                      ? 'border-[#00D084]/45 bg-[#00D084]/15 text-[#24E69B]'
                      : 'border-[#FFD166]/45 bg-[#FFD166]/12 text-[#FFD166]'
                  }`}
                >
                  {activeViewerState.isFollower ? '已关注' : '未关注'}
                </span>
                <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-100">
                  本局积分 {formatPoints(activeViewerState.equity)}
                </span>
                {activeViewerState.position && (
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                      activeViewerState.position.unrealizedPnl >= 0
                        ? 'border-[#FF3B4E]/40 bg-[#FF3B4E]/12 text-[#FF6B7B]'
                        : 'border-[#00D084]/40 bg-[#00D084]/12 text-[#24E69B]'
                    }`}
                  >
                    {activeViewerState.position.side === 'LONG' ? '上冲浮动 ' : '下压浮动 '}
                    {formatPoints(activeViewerState.position.unrealizedPnl, true)}
                  </span>
                )}
                {activeViewerState.onRooftop && (
                  <span className="rounded border border-[#FFD166]/50 bg-[#FFD166]/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#FFD166]">
                    🛵 冷却 {mountainCooldownSec > 0 ? `${mountainCooldownSec}s` : '已清零'}
                  </span>
                )}
              </>
            ) : (
              <span className="rounded border border-dashed border-slate-700 bg-slate-900/70 px-1.5 py-0.5 text-[10px] text-slate-400">
                尚未进场 · 点击下方「1人空房」或「进场 / 点关注」立刻上场
              </span>
            )}
          </div>
          <span className="font-mono text-[10px] text-slate-500">
            UID: {effectiveUserId}
          </span>
        </div>

        {/* 4 One-Click Room Mode Buttons */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <button
            type="button"
            disabled={!snapshot || soloModeActionBusy !== null || isGoLiveCleanBusy}
            onClick={() => void handleSoloRoomMode('solo_guest')}
            className="flex flex-col items-start justify-between rounded-lg border border-[#38BDF8]/55 bg-[#38BDF8]/14 px-2.5 py-2 text-left transition hover:bg-[#38BDF8]/24 active:scale-[0.99] disabled:opacity-50"
          >
            <span className="text-xs font-extrabold text-white">1人空房(未关注进场)</span>
            <span className="mt-0.5 text-[10px] text-sky-200/80">
              清场假人 → {effectiveNickname} 围观席
            </span>
          </button>

          <button
            type="button"
            disabled={!snapshot || soloModeActionBusy !== null || isGoLiveCleanBusy}
            onClick={() => void handleSoloRoomMode('solo_follower')}
            className="flex flex-col items-start justify-between rounded-lg border border-[#00D084]/55 bg-[#00D084]/14 px-2.5 py-2 text-left transition hover:bg-[#00D084]/24 active:scale-[0.99] disabled:opacity-50"
          >
            <span className="text-xs font-extrabold text-emerald-100">1人空房(已关注直接上场)</span>
            <span className="mt-0.5 text-[10px] text-emerald-200/80">
              清场假人 → 直接领分立刻开打
            </span>
          </button>

          <button
            type="button"
            disabled={!snapshot || soloModeActionBusy !== null || isGoLiveCleanBusy}
            onClick={() => void handleSoloRoomMode('zero_room')}
            className="flex flex-col items-start justify-between rounded-lg border border-slate-600/80 bg-slate-800/75 px-2.5 py-2 text-left transition hover:bg-slate-700/85 active:scale-[0.99] disabled:opacity-50"
          >
            <span className="text-xs font-extrabold text-slate-100">纯0人空房</span>
            <span className="mt-0.5 text-[10px] text-slate-400">
              清空全部假人与测试号 (0人)
            </span>
          </button>

          <button
            type="button"
            disabled={!snapshot || soloModeActionBusy !== null}
            onClick={() => void handleSoloRoomMode('restore_sim')}
            className="flex flex-col items-start justify-between rounded-lg border border-[#FFD166]/45 bg-[#FFD166]/10 px-2.5 py-2 text-left transition hover:bg-[#FFD166]/20 active:scale-[0.99] disabled:opacity-50"
          >
            <span className="text-xs font-extrabold text-[#FFD166]">恢复模拟观众</span>
            <span className="mt-0.5 text-[10px] text-[#FFD166]/75">
              重新开启内置 AI 观众暖场
            </span>
          </button>
        </div>

        {/* Zero-Scroll 1-Person Instant Controls */}
        <div className="space-y-2 rounded-lg border border-slate-800/90 bg-[#0A1020]/85 p-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busyKey === 'inject:ENTER'}
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'ENTER', { isFollower: false }),
                  `${effectiveNickname} 进入围观席`
                )
              }
              className="rounded-md border border-[#38BDF8]/45 bg-[#38BDF8]/12 px-2 py-1 text-[11px] font-bold text-[#38BDF8] transition hover:bg-[#38BDF8]/25 active:scale-95 disabled:opacity-50"
            >
              进场
            </button>
            <button
              type="button"
              disabled={busyKey === 'inject:FOLLOW'}
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'FOLLOW', { isFollower: true }),
                  `${effectiveNickname} 点关注上场`
                )
              }
              className="rounded-md border border-[#FF3B4E]/50 bg-[#FF3B4E]/15 px-2 py-1 text-[11px] font-bold text-[#FF6B7B] transition hover:bg-[#FF3B4E]/28 active:scale-95 disabled:opacity-50"
            >
              点关注
            </button>
            <button
              type="button"
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'CHAT', { content: '1' }),
                  `${effectiveNickname} 扣「1」(500上冲)`
                )
              }
              className="rounded-md border border-[#FF3B4E]/45 bg-[#FF3B4E]/12 px-2 py-1 text-[11px] font-bold text-[#FF5C6C] transition hover:bg-[#FF3B4E]/25 active:scale-95"
            >
              1 (500上冲)
            </button>
            <button
              type="button"
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'CHAT', { content: '11' }),
                  `${effectiveNickname} 扣「11」(1000上冲)`
                )
              }
              className="rounded-md border border-[#FF3B4E]/60 bg-[#FF3B4E]/20 px-2 py-1 text-[11px] font-extrabold text-[#FF6B7B] transition hover:bg-[#FF3B4E]/32 active:scale-95"
            >
              11 (1000上冲)
            </button>
            <button
              type="button"
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'CHAT', { content: '2' }),
                  `${effectiveNickname} 扣「2」(500下压)`
                )
              }
              className="rounded-md border border-[#00D084]/45 bg-[#00D084]/12 px-2 py-1 text-[11px] font-bold text-[#24E69B] transition hover:bg-[#00D084]/25 active:scale-95"
            >
              2 (500下压)
            </button>
            <button
              type="button"
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'CHAT', { content: '22' }),
                  `${effectiveNickname} 扣「22」(1000下压)`
                )
              }
              className="rounded-md border border-[#00D084]/60 bg-[#00D084]/20 px-2 py-1 text-[11px] font-extrabold text-[#6EE7B7] transition hover:bg-[#00D084]/32 active:scale-95"
            >
              22 (1000下压)
            </button>
            <button
              type="button"
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'CHAT', { content: '3' }),
                  `${effectiveNickname} 扣「3」(落袋500)`
                )
              }
              className="rounded-md border border-slate-700 bg-slate-800/85 px-2 py-1 text-[11px] font-bold text-slate-200 transition hover:bg-slate-700 active:scale-95"
            >
              3 (落袋500)
            </button>
            <button
              type="button"
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'CHAT', { content: '33' }),
                  `${effectiveNickname} 扣「33」(全落袋)`
                )
              }
              className="rounded-md border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] font-bold text-white transition hover:bg-slate-700 active:scale-95"
            >
              33 (全落袋)
            </button>
            <button
              type="button"
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'CHAT', { content: '积分' }),
                  `${effectiveNickname} 扣「积分」(查战绩)`
                )
              }
              className="rounded-md border border-[#38BDF8]/50 bg-[#38BDF8]/15 px-2 py-1 text-[11px] font-bold text-[#38BDF8] transition hover:bg-[#38BDF8]/28 active:scale-95"
            >
              查积分
            </button>
            <button
              type="button"
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'LIKE', { likeCount: 20 }),
                  `${effectiveNickname} 点赞×20`
                )
              }
              className="rounded-md border border-[#FFD166]/45 bg-[#FFD166]/12 px-2 py-1 text-[11px] font-bold text-[#FFD166] transition hover:bg-[#FFD166]/24 active:scale-95"
            >
              点赞×20
            </button>
            <button
              type="button"
              disabled={busyKey === 'inject:GIFT'}
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'GIFT', {
                    giftName: quickHeartGift.name,
                    giftCount: 1,
                    diamondCount: quickHeartGift.diamonds,
                  }),
                  `${effectiveNickname} 送出 ${quickHeartGift.icon}${quickHeartGift.name}×1`
                )
              }
              className="rounded-md border border-pink-400/45 bg-pink-500/12 px-2 py-1 text-[11px] font-bold text-pink-200 transition hover:bg-pink-500/24 active:scale-95 disabled:opacity-50"
            >
              送小心心
            </button>
            <button
              type="button"
              disabled={busyKey === 'inject:GIFT'}
              onClick={() =>
                void onInjectAction(
                  buildSoloTestInjectRequest(effectiveNickname, 'GIFT', {
                    giftName: quickPorscheGift.name,
                    giftCount: 1,
                    diamondCount: quickPorscheGift.diamonds,
                  }),
                  `${effectiveNickname} 送出 ${quickPorscheGift.icon}${quickPorscheGift.name}×1`
                )
              }
              className="rounded-md border border-amber-400/55 bg-amber-500/15 px-2 py-1 text-[11px] font-extrabold text-[#FFD166] transition hover:bg-amber-500/28 active:scale-95 disabled:opacity-50"
            >
              送保时捷
            </button>
          </div>

          {/* Inline Quick Chat Form */}
          <form onSubmit={(e) => void handleSoloQuickChatSubmit(e)} className="flex items-center gap-2">
            <input
              type="text"
              maxLength={40}
              value={soloQuickChat}
              onChange={(e) => setSoloQuickChat(e.target.value)}
              placeholder="输入测试弹幕，回车发送"
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#10172A] px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none transition focus:border-[#38BDF8]"
            />
            <button
              type="submit"
              disabled={!soloQuickChat.trim()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#38BDF8] px-3 py-1.5 text-xs font-extrabold text-[#081020] transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>发送</span>
            </button>
          </form>
        </div>
      </section>

      {/* 1. 3 Compliant One-Click Drama Presets */}
      <section className="rounded-xl border border-[#FFD166]/35 bg-gradient-to-r from-[#14192E] via-[#12182D] to-[#1A1528] p-3.5 shadow-lg shadow-black/25">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clapperboard className="h-4 w-4 text-[#FFD166]" />
            <h2 className="text-sm font-bold text-slate-100">一键高潮演示剧本</h2>
            <span className="text-[11px] text-slate-400">
              以当前测试玩家「{effectiveNickname}」为主角，1秒联排全合规高能名场面
            </span>
          </div>
          {runningScript && (
            <span className="rounded-full bg-[#FFD166]/20 px-2 py-0.5 text-[10px] font-bold text-[#FFD166] animate-pulse">
              剧本演绎中...
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <button
            type="button"
            disabled={runningScript !== null}
            onClick={() => void runDemoScript('pattern_top_show')}
            className="group flex flex-col justify-between rounded-xl border border-[#FF3B4E]/50 bg-[#FF3B4E]/12 px-3 py-2.5 text-left transition hover:bg-[#FF3B4E]/22 active:scale-[0.99] disabled:opacity-50"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-white">🔥 波形冲顶秀</span>
              <span className="rounded bg-[#FF3B4E]/25 px-1.5 py-0.5 text-[9px] font-bold text-[#FF8A96]">
                上冲狂欢
              </span>
            </div>
            <p className="mt-1 text-[10px] text-slate-300">
              关注扣 1 上冲 → 双谷反弹突破 + 超级加速浪 → 冲顶线测试
            </p>
          </button>

          <button
            type="button"
            disabled={runningScript !== null}
            onClick={() => void runDemoScript('mountain_flip_show')}
            className="group flex flex-col justify-between rounded-xl border border-[#00D084]/50 bg-[#00D084]/12 px-3 py-2.5 text-left transition hover:bg-[#00D084]/22 active:scale-[0.99] disabled:opacity-50"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-white">🛵 黄袍翻车秀</span>
              <span className="rounded bg-[#00D084]/25 px-1.5 py-0.5 text-[9px] font-bold text-[#6EE7B7]">
                黄袍名场面
              </span>
            </div>
            <p className="mt-1 text-[10px] text-slate-300">
              满档 11 上冲 → 急降 &gt;5点 连环清零 → 舞台风暴大动画 + 黄袍送外卖
            </p>
          </button>

          <button
            type="button"
            disabled={runningScript !== null}
            onClick={() => void runDemoScript('full_comeback_show')}
            className="group flex flex-col justify-between rounded-xl border border-[#FFD166]/60 bg-gradient-to-r from-[#FFD166]/18 to-[#F59E0B]/12 px-3 py-2.5 text-left transition hover:brightness-110 active:scale-[0.99] disabled:opacity-50"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-[#FFD166]">👑 满血逆转秀</span>
              <span className="rounded bg-[#FFD166]/25 px-1.5 py-0.5 text-[9px] font-bold text-[#FFD166]">
                全员返场
              </span>
            </div>
            <p className="mt-1 text-[10px] text-slate-300">
              送出嘉年华 MAX 推力 → 暖风情绪修复清零冷却 → 深V破盾反攻
            </p>
          </button>
        </div>
      </section>

      <div className={`grid gap-4 ${compact ? 'grid-cols-1' : 'grid-cols-1 xl:grid-cols-12'}`}>
        {/* Left: Manual Live Event Injector */}
        <section
          className={`space-y-4 rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25 ${
            compact ? '' : 'xl:col-span-7'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#38BDF8]" />
              <h2 className="text-sm font-bold text-slate-100">手动互动测试注入台</h2>
            </div>
            <span className="font-mono text-[10px] text-slate-500">
              UID: {effectiveUserId}
            </span>
          </div>

          {/* Viewer Identity + Live Status Card + Lifecycle Actions */}
          <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-slate-400">
                模拟观众昵称 (同名自动复用同一角色，实时同步积分、金库与冷却状态)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  maxLength={14}
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="输入玩家昵称"
                  className="min-w-[140px] flex-1 rounded-lg border border-slate-700 bg-[#10172A] px-3 py-2 text-xs font-semibold text-white outline-none transition focus:border-[#38BDF8]"
                />
                <button
                  type="button"
                  onClick={() => setNickname(generateRandomChineseNickname())}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/12 px-3 py-2 text-xs font-semibold text-[#38BDF8] transition hover:bg-[#38BDF8]/25 active:scale-[0.98]"
                  title="随机生成合规热梗昵称"
                >
                  <Dices className="h-3.5 w-3.5" />
                  <span>随机昵称</span>
                </button>
              </div>
            </div>

            {/* Live Current Test Viewer Status Card */}
            {activeViewerState ? (
              <div className="rounded-lg border border-[#38BDF8]/30 bg-[#10182E]/90 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <UserCheck className="h-3.5 w-3.5 text-[#38BDF8]" />
                    <span className="text-xs font-bold text-white">
                      {activeViewerState.nickname}
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                        ZONE_META[activeViewerState.zone].cls
                      }`}
                    >
                      {ZONE_META[activeViewerState.zone].label}
                    </span>

                    {/* Follow Status Badge */}
                    {activeViewerState.isFollower ? (
                      <span className="inline-flex items-center gap-0.5 rounded border border-[#00D084]/45 bg-[#00D084]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#24E69B]">
                        <UserCheck className="h-2.5 w-2.5" />
                        已关注
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 rounded border border-[#FFD166]/45 bg-[#FFD166]/12 px-1.5 py-0.5 text-[10px] font-bold text-[#FFD166]">
                        <UserX className="h-2.5 w-2.5" />
                        未关注围观
                      </span>
                    )}

                    {/* Gift Shield Status Badge */}
                    {activeViewerState.hasGiftShield ? (
                      <span className="inline-flex items-center gap-0.5 rounded border border-[#38BDF8]/55 bg-[#38BDF8]/18 px-1.5 py-0.5 text-[10px] font-bold text-[#38BDF8]">
                        <Shield className="h-2.5 w-2.5" />
                        护盾生效
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-400">
                        <ShieldOff className="h-2.5 w-2.5" />
                        无护盾
                      </span>
                    )}

                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                      {activeViewerState.rankIcon} {activeViewerState.rankTierName}
                    </span>

                    {activeViewerState.isMarketMaker && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-[#FFD166]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#FFD166]">
                        <Crown className="h-3 w-3" />
                        赛场大拿
                      </span>
                    )}
                  </div>

                  <span
                    className="inline-flex items-baseline gap-1 font-mono tabular-nums"
                    title="本局净增分 = 当前本局积分 - 开局初始积分（含此前已落袋积分）"
                  >
                    <span className="text-[10px] font-medium text-slate-400">
                      本局净增分
                    </span>
                    <span
                      className={`text-xs font-extrabold ${
                        activeViewerState.roundPnl > 0
                          ? 'text-[#FF3B4E]'
                          : activeViewerState.roundPnl < 0
                            ? 'text-[#00D084]'
                            : 'text-slate-300'
                      }`}
                    >
                      {formatPoints(activeViewerState.roundPnl, true)} (
                      {formatSignedPct(activeViewerState.roundRoi, 1)})
                    </span>
                  </span>
                </div>

                {/* 3-Column Score Card: 本局积分 / 金库积分 / 总积分 */}
                <div className="mt-2 grid grid-cols-3 gap-2 border-t border-slate-800/80 pt-2 text-[11px] tabular-nums">
                  <div className="rounded bg-[#0B1020]/70 px-2 py-1">
                    <div className="text-[10px] text-slate-500">本局积分</div>
                    <div className="font-mono font-bold text-slate-100">
                      {formatPoints(activeViewerState.equity)}
                    </div>
                  </div>
                  <div className="rounded bg-[#0B1020]/70 px-2 py-1">
                    <div className="text-[10px] text-slate-500">金库积分</div>
                    <div className="font-mono font-bold text-[#FFD166]">
                      {formatPoints(activeViewerState.vaultScore ?? 0)}
                    </div>
                  </div>
                  <div className="rounded bg-[#0B1020]/70 px-2 py-1">
                    <div className="text-[10px] text-slate-500">总积分</div>
                    <div className="font-mono font-bold text-[#38BDF8]">
                      {formatPoints(
                        activeViewerState.totalScore ??
                          activeViewerState.equity + (activeViewerState.vaultScore ?? 0)
                      )}
                    </div>
                  </div>
                </div>

                {/* Active Stance Strip */}
                {activeViewerState.position && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-slate-800 bg-[#0B1020] px-2.5 py-1.5 font-mono text-[10px] tabular-nums">
                    <span
                      className={`font-bold ${
                        activeViewerState.position.side === 'LONG'
                          ? 'text-[#FF5C6C]'
                          : 'text-[#24E69B]'
                      }`}
                    >
                      当前阵营：
                      {activeViewerState.position.side === 'LONG'
                        ? '🔥 上冲冲锋'
                        : '⚡ 下压突袭'}
                    </span>
                    <span className="text-slate-400">
                      进队 {formatPrice(activeViewerState.position.entryPrice)} · 翻车线{' '}
                      <strong className="text-[#FFD166]">
                        {formatPrice(activeViewerState.position.liquidationPrice)}
                      </strong>
                    </span>
                    <span
                      className={`font-bold ${
                        activeViewerState.position.unrealizedPnl >= 0
                          ? 'text-[#FF3B4E]'
                          : 'text-[#00D084]'
                      }`}
                      title="当前积分浮动 = 当前未落袋积分相对进队点位的实时浮动"
                    >
                      <span className="font-normal text-slate-400">当前积分浮动 </span>
                      {formatPoints(activeViewerState.position.unrealizedPnl, true)} (
                      {formatSignedPct(activeViewerState.position.unrealizedRoi, 1)})
                    </span>
                  </div>
                )}

                {/* Mountain Cooldown Countdown Banner */}
                {activeViewerState.onRooftop && (
                  <div className="mt-2 space-y-1.5 rounded-md border border-[#FFD166]/45 bg-[#FFD166]/10 px-2.5 py-2 text-[11px] text-[#FFD166] tabular-nums">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-bold">
                        <Mountain className="h-3.5 w-3.5" />
                        🛵 送外卖冷却倒计时：
                        <strong className="font-mono text-xs text-white">
                          {mountainCooldownSec > 0
                            ? `${mountainCooldownSec}s`
                            : '冷却已清零'}
                        </strong>
                      </span>
                      <span className="font-mono text-[10px]">
                        点赞加速 {activeViewerState.reviveLikesProgress}/
                        {activeViewerState.reviveLikesNeeded} (每赞 -2s)
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-900">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#38BDF8] to-[#FFD166] transition-all duration-300"
                        style={{ width: `${mountainProgressPct}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between rounded-lg border border-dashed border-slate-800 bg-[#0E1528]/60 px-3 py-1.5 text-[11px] text-slate-400">
                <span>
                  「{effectiveNickname}」尚未出现在舞台席位中
                </span>
                <span className="text-[10px] text-[#38BDF8]">点击下方「进场 / 关注」激活</span>
              </div>
            )}

            {/* Lifecycle Action Buttons */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <button
                type="button"
                disabled={busyKey === 'inject:ENTER'}
                title="进入围观席（未关注状态，不直接领上场积分）"
                onClick={() =>
                  void sendInject(
                    { kind: 'ENTER', isFollower: false },
                    `${effectiveNickname} 进入围观席`
                  )
                }
                className="flex flex-col items-center justify-center rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-2 py-1.5 text-xs font-bold text-[#38BDF8] transition hover:bg-[#38BDF8]/20 active:scale-[0.98]"
              >
                <span className="inline-flex items-center gap-1">
                  <LogIn className="h-3.5 w-3.5" />
                  <span>进场围观</span>
                </span>
                <span className="mt-0.5 text-[9px] font-medium text-[#38BDF8]/75">
                  围观席就位
                </span>
              </button>

              <button
                type="button"
                disabled={busyKey === 'inject:FOLLOW'}
                title={
                  requireFollowToTrade
                    ? `点关注解锁互动：${ECONOMY.INITIAL_SCORE.toLocaleString('zh-CN')}分上场 + ${ECONOMY.FOLLOW_BONUS_SCORE}分关注奖`
                    : `关注助威奖励：${ECONOMY.INITIAL_SCORE.toLocaleString('zh-CN')}分首发 + ${ECONOMY.FOLLOW_BONUS_SCORE}分关注奖`
                }
                onClick={() =>
                  void sendInject(
                    { kind: 'FOLLOW', isFollower: true },
                    `${effectiveNickname} 关注助威 (+${ECONOMY.FOLLOW_BONUS_SCORE}分关注奖)`
                  )
                }
                className="flex flex-col items-center justify-center rounded-lg border border-[#FF3B4E]/40 bg-[#FF3B4E]/10 px-2 py-1.5 text-xs font-bold text-[#FF5C6C] transition hover:bg-[#FF3B4E]/20 active:scale-[0.98]"
              >
                <span className="inline-flex items-center gap-1">
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>关注 +{ECONOMY.FOLLOW_BONUS_SCORE}分</span>
                </span>
                <span className="mt-0.5 text-center text-[9px] font-medium leading-tight text-[#FF8A96]/90">
                  {ECONOMY.INITIAL_SCORE.toLocaleString('zh-CN')}分上场 +{' '}
                  {ECONOMY.FOLLOW_BONUS_SCORE}分关注奖
                </span>
              </button>

              <button
                type="button"
                disabled={busyKey === 'inject:SHARE'}
                title={`分享直播间获得 +${ECONOMY.SHARE_BONUS_SCORE} 分局内加分`}
                onClick={() =>
                  void sendInject(
                    { kind: 'SHARE' },
                    `${effectiveNickname} 分享直播间 (+${ECONOMY.SHARE_BONUS_SCORE}分)`
                  )
                }
                className="flex flex-col items-center justify-center rounded-lg border border-[#00D084]/40 bg-[#00D084]/10 px-2 py-1.5 text-xs font-bold text-[#24E69B] transition hover:bg-[#00D084]/20 active:scale-[0.98]"
              >
                <span className="inline-flex items-center gap-1">
                  <Share2 className="h-3.5 w-3.5" />
                  <span>分享 +{ECONOMY.SHARE_BONUS_SCORE}分</span>
                </span>
                <span className="mt-0.5 text-[9px] font-medium text-[#24E69B]/75">
                  单日分享加分
                </span>
              </button>

              <button
                type="button"
                disabled={busyKey === 'inject:FANSCLUB'}
                title={`亮粉丝团灯牌：+${ECONOMY.FANSCLUB_BONUS_SCORE}分奖励，本局上限提升至 ${ECONOMY.FANSCLUB_TABLE_CAP.toLocaleString('zh-CN')} 分`}
                onClick={() =>
                  void sendInject(
                    {
                      kind: 'FANSCLUB',
                      isFollower: true,
                      fansClubLevel: 3,
                      fansClubLit: true,
                    },
                    `${effectiveNickname} 亮粉丝团灯牌 (+${ECONOMY.FANSCLUB_BONUS_SCORE}分)`
                  )
                }
                className="flex flex-col items-center justify-center rounded-lg border border-purple-400/45 bg-purple-500/12 px-2 py-1.5 text-xs font-bold text-purple-300 transition hover:bg-purple-500/22 active:scale-[0.98]"
              >
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>粉丝团 +{ECONOMY.FANSCLUB_BONUS_SCORE}分</span>
                </span>
                <span className="mt-0.5 text-[9px] font-medium text-purple-300/75">
                  灯牌 · {ECONOMY.FANSCLUB_TABLE_CAP.toLocaleString('zh-CN')}分上限
                </span>
              </button>
            </div>

            {/* 1-Click Unfollowed Guest Test CTA */}
            <button
              type="button"
              disabled={guestTestBusy}
              onClick={() => void handleTestUnfollowedGuest()}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#FFD166]/50 bg-[#FFD166]/12 px-3 py-2 text-xs font-extrabold text-[#FFD166] transition hover:bg-[#FFD166]/20 active:scale-[0.99] disabled:opacity-50"
            >
              <Eye className="h-3.5 w-3.5" />
              <span>
                {requireFollowToTrade
                  ? '👀 测试未关注路人发言 (验证舞台「点关注上场」气泡)'
                  : '👀 测试未关注路人发言 (验证免关注首发送1,000分直接进队)'}
              </span>
            </button>
            <div className="rounded-lg border border-[#00D084]/25 bg-[#00D084]/[0.06] px-2.5 py-1.5 text-[10px] leading-relaxed text-[#A7F3D0]">
              <strong className="text-[#24E69B]">
                关注门槛 ({requireFollowToTrade ? '已开启' : '已关闭'})：
              </strong>
              {FOLLOW_GATE_REASSURANCE_NOTE}
            </div>
          </div>

          {/* CHAT Injector + Simplified Command Chips */}
          <div className="rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
            <div className="mb-2 flex items-center justify-between gap-2 text-xs font-bold text-slate-200">
              <span className="flex items-center gap-1.5">
                <MessageSquare className="h-3.5 w-3.5 text-[#38BDF8]" />
                <span>极简弹幕指令注入 (CHAT)</span>
              </span>
              <span className="text-[10px] font-normal text-slate-400">
                1/11 上冲(500/1000) ｜ 2/22 下压 ｜ 3/33 落袋 ｜ 查/积分
              </span>
            </div>

            <form onSubmit={(e) => void handleChatSubmit(e)} className="flex gap-2">
              <input
                type="text"
                maxLength={40}
                value={chatText}
                onChange={(e) => setChatText(e.target.value)}
                placeholder="输入指令，例如：1 / 11 / 2 / 22 / 3 / 33 / 查 / 积分 / 掉头"
                className="flex-1 rounded-lg border border-slate-700 bg-[#10172A] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none transition focus:border-[#38BDF8]"
              />
              <button
                type="submit"
                disabled={!chatText.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#38BDF8] px-3.5 py-2 text-xs font-extrabold text-[#081020] transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>发送</span>
              </button>
            </form>

            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {COMMAND_CHIPS.map(({ cmd, hint, tone }) => (
                <button
                  key={cmd}
                  type="button"
                  onClick={() => {
                    setChatText(cmd);
                    void sendInject(
                      { kind: 'CHAT', content: cmd },
                      `${effectiveNickname} 扣弹幕「${cmd}」`
                    );
                  }}
                  className={`rounded-md border px-2.5 py-1 text-xs font-bold transition active:scale-95 ${CHIP_STYLES[tone]}`}
                >
                  <span>{cmd}</span>
                  {hint && (
                    <span className="ml-1 text-[10px] font-medium opacity-75">
                      {hint}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {/* 1-Click Viewer Comment Auto-Reply Testers */}
            <div className="mt-3 border-t border-slate-800/85 pt-2.5">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
                <span className="text-[11px] font-bold text-slate-200">
                  💬 模拟观众评论（测试舞台左上角 AI 自动回复）
                </span>
                <span className="text-[10px] text-slate-400">
                  点击一键发送弹幕并触发左上角 AI 嘴替翻牌
                </span>
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {AUTO_REPLY_COMMENT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={busyKey === 'inject:CHAT'}
                    onClick={() => {
                      setChatText(preset.text);
                      void sendInject(
                        { kind: 'CHAT', content: preset.text },
                        `${effectiveNickname} 评论「${preset.text}」`
                      );
                    }}
                    className={`flex items-center justify-start rounded-lg border px-2.5 py-1.5 text-left text-xs font-bold transition active:scale-[0.98] disabled:opacity-50 ${CHIP_STYLES[preset.tone]}`}
                  >
                    <span className="truncate">{preset.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* LIKE Burst Injector (+1 / +20减CD / +target 充爆赞炮) */}
          <div className="rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
                <Heart className="h-3.5 w-3.5 text-[#FF3B4E]" />
                <span>点赞加速与双阵营赞炮注入 (LIKE)</span>
              </div>
              <div className="flex items-center gap-2 font-mono text-[10px] tabular-nums">
                <span className="text-[#FF5C6C]">
                  🔴 上冲赞炮 {bullLikes}/{cannonTarget}
                  {bullCooldownSec > 0 ? ` (冷却 ${bullCooldownSec}s)` : ''}
                </span>
                <span className="text-slate-600">|</span>
                <span className="text-[#24E69B]">
                  💚 下压赞炮 {bearLikes}/{cannonTarget}
                  {bearCooldownSec > 0 ? ` (冷却 ${bearCooldownSec}s)` : ''}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                onClick={() =>
                  void sendInject(
                    { kind: 'LIKE', likeCount: 1 },
                    `${effectiveNickname} 点赞 +1 (-2s 外卖CD)`
                  )
                }
                className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-2 text-xs font-bold text-slate-100 transition hover:bg-slate-700 active:scale-[0.98]"
              >
                +1 点赞 (-2s CD)
              </button>

              <button
                type="button"
                onClick={() =>
                  void sendInject(
                    { kind: 'LIKE', likeCount: 20 },
                    `${effectiveNickname} 狂点赞 +20 (-40s 外卖CD)`
                  )
                }
                className="rounded-lg border border-[#FFD166]/45 bg-[#FFD166]/12 px-2.5 py-2 text-xs font-bold text-[#FFD166] transition hover:bg-[#FFD166]/22 active:scale-[0.98]"
              >
                +20 减CD
              </button>

              <button
                type="button"
                onClick={() =>
                  void sendInject(
                    { kind: 'LIKE', likeCount: cannonTarget },
                    `${effectiveNickname} 点赞 +${cannonTarget} 充爆阵营赞炮！`
                  )
                }
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#FF3B4E]/75 bg-gradient-to-r from-[#FF3B4E]/30 to-[#FFD166]/20 px-2.5 py-2 text-xs font-extrabold text-white transition hover:brightness-110 active:scale-[0.98]"
              >
                <Flame className="h-3.5 w-3.5 text-[#FFD166]" />
                <span>+{cannonTarget} 充爆赞炮</span>
              </button>
            </div>

            <div className="mt-2 flex items-center gap-2">
              <span className="text-[11px] text-slate-400">自定义点赞数:</span>
              <input
                type="number"
                min={1}
                max={9999}
                value={customLikeCount}
                onChange={(e) =>
                  setCustomLikeCount(Math.max(1, Number(e.target.value) || 1))
                }
                className="w-24 rounded-md border border-slate-700 bg-[#10172A] px-2 py-1 font-mono text-xs text-slate-100 tabular-nums outline-none focus:border-[#FF3B4E]"
              />
              <button
                type="button"
                onClick={() =>
                  void sendInject(
                    { kind: 'LIKE', likeCount: customLikeCount },
                    `${effectiveNickname} 点赞 +${customLikeCount}`
                  )
                }
                className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-700"
              >
                发送点赞
              </button>
            </div>
          </div>

          {/* GIFT Injector (All Updated 2026 Gifts with 2倍 → MAX Camp Multiplier Preview) */}
          <div className="rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
                <Gift className="h-3.5 w-3.5 text-[#FFD166]" />
                <span>2026 抖音礼物阵营推力测试 ({gifts.length} 款 · 2倍→MAX)</span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] tabular-nums">
                <span className="text-slate-400">数量:</span>
                {[1, 5, 10, 52].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setGiftCount(n)}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold transition ${
                      giftCount === n
                        ? 'border-[#FFD166]/70 bg-[#FFD166]/20 text-[#FFD166]'
                        : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    ×{n}
                  </button>
                ))}
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={giftCount}
                  onChange={(e) => setGiftCount(Math.max(1, Number(e.target.value) || 1))}
                  className="w-14 rounded border border-slate-700 bg-[#10172A] px-1.5 py-0.5 text-center font-mono text-[11px] text-slate-100 outline-none focus:border-[#FFD166]"
                />
              </div>
            </div>

            <div className="relative">
              <div
                onScroll={(e) => {
                  const el = e.currentTarget;
                  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 8;
                  if (nearBottom !== giftListAtBottom) {
                    setGiftListAtBottom(nearBottom);
                  }
                }}
                className={`grid max-h-[310px] gap-1.5 overflow-y-auto pb-1 pr-0.5 ${
                  compact ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'
                }`}
              >
                {gifts.map((gift) => {
                  const selected = gift.name === selectedGift?.name;
                  const singleRule = resolveGiftEffectRule(gift.name, gift.diamonds, 1);
                  return (
                    <button
                      key={gift.name}
                      type="button"
                      onClick={() => setSelectedGiftName(gift.name)}
                      className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition ${
                        selected
                          ? 'border-[#FFD166] bg-[#FFD166]/15 ring-1 ring-[#FFD166]/40'
                          : 'border-slate-800 bg-[#10172A]/80 hover:border-slate-700'
                      }`}
                    >
                      <span className="text-base leading-none">{gift.icon}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="truncate text-xs font-bold text-slate-100">
                            {gift.name}
                          </span>
                          {gift.officialMiniGame && (
                            <span
                              className="shrink-0 rounded bg-[#38BDF8]/15 px-1 text-[8px] font-bold text-[#38BDF8]"
                              title="抖音官方小玩法标准礼物"
                            >
                              小玩法
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 text-[10px] text-slate-400 tabular-nums">
                          <span
                            className={`rounded border px-1 text-[9px] font-extrabold ${
                              GIFT_TIER_BADGE[singleRule.tier]
                            }`}
                          >
                            {singleRule.orderMultiplierLabel}
                          </span>
                          <span className="truncate text-[9px] text-slate-500">
                            💎{gift.diamonds}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {gifts.length > 20 && !giftListAtBottom && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-[#0B1020] via-[#0B1020]/70 to-transparent"
                />
              )}
            </div>

            {gifts.length > 20 && (
              <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                <span>
                  {giftListAtBottom
                    ? `已展示全部 ${gifts.length} 款礼物`
                    : '↓ 向下滚动查看更多高阶礼物（火箭 / 抖音一号 / 抖音飞艇 / 嘉年华）'}
                </span>
                <span className="font-mono text-slate-600 tabular-nums">
                  {gifts.length} 款
                </span>
              </div>
            )}

            {/* Gift Rule Preview + Send CTA */}
            {selectedGift && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-[#FFD166]/30 bg-[#FFD166]/[0.06] px-3 py-2.5">
                <div className="min-w-0 flex-1 space-y-1 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-slate-100">
                    <span>
                      {selectedGift.icon} {selectedGift.name} ×{giftCount}
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-extrabold ${
                        GIFT_TIER_BADGE[resolvedGiftRule.tier]
                      }`}
                    >
                      {resolvedGiftRule.orderMultiplierLabel} · {resolvedGiftRule.label}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                      (💎{totalGiftDiamonds.toLocaleString('zh-CN')})
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-slate-400 tabular-nums">
                    <span>
                      平缓推力 ±{(resolvedGiftRule.maxPriceShiftPct * 100).toFixed(2)}% (
                      {(resolvedGiftRule.flowDurationMs / 1000).toFixed(1)}s)
                    </span>
                    <span>
                      积分加成 {formatPoints(resolvedGiftRule.senderBonusScore, true)}
                    </span>
                    <span>赞炮 +{resolvedGiftRule.hypeBoost}</span>
                    {resolvedGiftRule.grantsShield && (
                      <span className="font-semibold text-[#38BDF8]">🛡️ 护盾</span>
                    )}
                    {resolvedGiftRule.grantsCrown && (
                      <span className="font-semibold text-[#FFD166]">👑 赛场大拿</span>
                    )}
                    {resolvedGiftRule.reviveAllMountain ? (
                      <span className="font-semibold text-[#00D084]">
                        🛵 全场脱袍返场
                      </span>
                    ) : resolvedGiftRule.reviveCampMountain ? (
                      <span className="font-semibold text-[#00D084]">
                        🛵 召回己方阵营骑手
                      </span>
                    ) : null}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busyKey === 'inject:GIFT'}
                  onClick={() =>
                    void sendInject(
                      {
                        kind: 'GIFT',
                        giftName: selectedGift.name,
                        giftCount,
                        diamondCount: selectedGift.diamonds,
                      },
                      `${effectiveNickname} 送出 ${selectedGift.icon}${selectedGift.name}×${giftCount} (${resolvedGiftRule.orderMultiplierLabel})`
                    )
                  }
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#FFD166] to-[#F59E0B] px-4 py-2 text-xs font-black text-[#0B1020] shadow-md shadow-[#FFD166]/20 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
                >
                  <Zap className="h-3.5 w-3.5" />
                  <span>送出礼物</span>
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Right: Live Crowd Simulator Controller */}
        <section
          className={`flex flex-col justify-between space-y-4 rounded-xl border border-slate-800/90 bg-[#10172A]/90 p-3.5 shadow-lg shadow-black/25 ${
            compact ? '' : 'xl:col-span-5'
          }`}
        >
          <div className="space-y-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 text-[#00D084]" />
                  <div>
                    <h2 className="text-sm font-bold text-slate-100">内置模拟观众引擎</h2>
                    <p className="text-[11px] text-slate-400">
                      {simDraft.enabled
                        ? '关闭右侧开关将自动清空场上全部 AI 模拟观众'
                        : '✓ 模拟引擎已关闭（场上 AI 模拟观众已自动清场）'}
                    </p>
                  </div>
                </div>

                {/* Master ON/OFF Toggle */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={simDraft.enabled}
                  title={
                    simDraft.enabled
                      ? '关闭模拟观众引擎并自动清空场上 AI 角色'
                      : '开启内置模拟观众引擎'
                  }
                  onClick={() =>
                    commitSimImmediate(
                      simDraft.enabled
                        ? { enabled: false, clearBots: true }
                        : { enabled: true }
                    )
                  }
                  className={`relative inline-flex h-7 w-14 shrink-0 items-center rounded-full border p-0.5 transition ${
                    simDraft.enabled
                      ? 'border-[#00D084]/70 bg-[#00D084]/25'
                      : 'border-slate-700 bg-slate-800'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full transition-transform ${
                      simDraft.enabled
                        ? 'translate-x-7 bg-[#00D084] shadow-md shadow-[#00D084]/50'
                        : 'translate-x-0.5 bg-slate-400'
                    }`}
                  />
                </button>
              </div>

              {/* 1-Click GO_LIVE_CLEAN Control inside Simulator Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-400/40 bg-gradient-to-r from-[#00D084]/12 via-[#0D1E2E]/90 to-[#38BDF8]/10 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-bold text-emerald-100">
                    正式开播前一键清场
                  </div>
                  <div className="text-[10px] text-slate-300">
                    停模拟 + 清空模拟与测试角色 + 开纯净新局（保留真观众永久积分）
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!snapshot || isGoLiveCleanBusy}
                  onClick={() => void onGoLiveClean?.(true)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-400/75 bg-[#00D084]/20 px-3 py-1.5 text-xs font-extrabold text-emerald-100 shadow-sm shadow-[#00D084]/20 transition hover:bg-[#00D084]/30 active:scale-[0.98] disabled:opacity-50"
                >
                  <Rocket
                    className={`h-3.5 w-3.5 text-[#00D084] ${isGoLiveCleanBusy ? 'animate-bounce' : ''}`}
                  />
                  <span>{isGoLiveCleanBusy ? '清场中...' : '🚀 正式开播清场'}</span>
                </button>
              </div>

              {goLiveCleanAck && (
                <div
                  role="status"
                  className="flex items-center gap-1.5 rounded-lg border border-[#00D084]/50 bg-[#00D084]/15 px-2.5 py-1.5 text-[11px] font-bold text-[#6EE7B7]"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#00D084]" />
                  <span>{GO_LIVE_CLEAN_SUCCESS_TOAST}</span>
                </div>
              )}
            </div>

            <div
              className={`space-y-4 transition-opacity ${
                simDraft.enabled ? 'opacity-100' : 'opacity-55'
              }`}
            >
              {/* Intensity Presets */}
              <div>
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
                  <Sliders className="h-3.5 w-3.5 text-[#38BDF8]" />
                  <span>氛围强度预设</span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {INTENSITY_PRESETS.map((preset) => {
                    const active = simDraft.intensity === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          commitSimImmediate({
                            intensity: preset.id,
                            targetBotCount: preset.defaultBots,
                          })
                        }
                        className={`rounded-lg border px-2 py-2 text-center transition ${
                          active
                            ? 'border-[#38BDF8]/80 bg-[#38BDF8]/15 text-[#38BDF8]'
                            : 'border-slate-800 bg-[#0B1020] text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-xs font-bold">{preset.label}</div>
                        <div className="mt-0.5 text-[10px] opacity-70">{preset.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Bot Count Slider + Exact Custom Numeric Input + Quick Presets (0..250) */}
              <div className="rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
                <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-300">
                    在线模拟观众规模（支持自定义 0~250）
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      aria-label="自定义模拟AI人数"
                      min={0}
                      max={250}
                      step={1}
                      value={simDraft.targetBotCount}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === '') return;
                        const parsed = Number(raw);
                        if (!Number.isFinite(parsed)) return;
                        const clamped = Math.max(0, Math.min(250, Math.round(parsed)));
                        scheduleSimSlider({ targetBotCount: clamped });
                      }}
                      onBlur={(e) => {
                        const parsed = Number(e.target.value);
                        const clamped = Number.isFinite(parsed)
                          ? Math.max(0, Math.min(250, Math.round(parsed)))
                          : 0;
                        void commitSimImmediate({ targetBotCount: clamped }, true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const parsed = Number((e.target as HTMLInputElement).value);
                          const clamped = Number.isFinite(parsed)
                            ? Math.max(0, Math.min(250, Math.round(parsed)))
                            : 0;
                          void commitSimImmediate({ targetBotCount: clamped }, true);
                        }
                      }}
                      className="w-16 rounded-md border border-[#38BDF8]/45 bg-[#080D1A] px-2 py-0.5 text-right font-mono text-xs font-bold text-[#38BDF8] tabular-nums focus:border-[#38BDF8] focus:outline-none"
                    />
                    <span className="font-mono font-bold text-slate-400">人</span>
                  </div>
                </div>
                <input
                  type="range"
                  min={0}
                  max={250}
                  step={1}
                  value={simDraft.targetBotCount}
                  onChange={(e) =>
                    scheduleSimSlider({ targetBotCount: Number(e.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer accent-[#38BDF8]"
                />
                <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-500 tabular-nums">
                  <span>0</span>
                  <span>10</span>
                  <span>65</span>
                  <span>150</span>
                  <span>250</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {[0, 1, 3, 5, 10, 30, 65, 120].map((presetCount) => {
                    const active = simDraft.targetBotCount === presetCount;
                    return (
                      <button
                        key={presetCount}
                        type="button"
                        onClick={() =>
                          void commitSimImmediate({ targetBotCount: presetCount }, true)
                        }
                        className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums transition ${
                          active
                            ? 'border-[#38BDF8]/80 bg-[#38BDF8]/20 text-[#38BDF8]'
                            : 'border-slate-800 bg-[#080D1A] text-slate-400 hover:border-slate-700 hover:text-slate-200'
                        }`}
                      >
                        {presetCount}人
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Up / Down Camp Bias Slider */}
              <div className="rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300">红绿阵营倾向</span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        simDraft.sentimentBias > 0.08
                          ? 'text-[#FF3B4E]'
                          : simDraft.sentimentBias < -0.08
                            ? 'text-[#00D084]'
                            : 'text-slate-300'
                      }`}
                    >
                      {simDraft.sentimentBias > 0 ? '+' : ''}
                      {simDraft.sentimentBias.toFixed(2)}{' '}
                      {simDraft.sentimentBias > 0.2
                        ? '(偏上冲)'
                        : simDraft.sentimentBias < -0.2
                          ? '(偏下压)'
                          : '(均衡)'}
                    </span>
                    {simDraft.sentimentBias !== 0 && (
                      <button
                        type="button"
                        onClick={() => commitSimImmediate({ sentimentBias: 0 }, true)}
                        className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-400 hover:text-white"
                      >
                        归零
                      </button>
                    )}
                  </div>
                </div>
                <div className="relative">
                  <div className="mb-1 h-1.5 w-full rounded-full bg-gradient-to-r from-[#00D084] via-slate-600 to-[#FF3B4E] opacity-65" />
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={simDraft.sentimentBias}
                    onChange={(e) =>
                      scheduleSimSlider({ sentimentBias: Number(e.target.value) })
                    }
                    className="h-1.5 w-full cursor-pointer accent-[#FFD166]"
                  />
                </div>
                <div className="mt-1 flex justify-between text-[10px] text-slate-500">
                  <span className="text-[#00D084]">-1.0 强下压</span>
                  <span>0.0 均衡</span>
                  <span className="text-[#FF3B4E]">+1.0 强上冲</span>
                </div>
              </div>

              {/* Gift Frequency */}
              <div className="rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300">模拟送礼频率</span>
                  <span className="text-[11px] font-semibold text-[#FFD166]">
                    {GIFT_FREQ_OPTIONS.find((f) => f.id === simDraft.giftFrequency)?.label}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {GIFT_FREQ_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => commitSimImmediate({ giftFrequency: opt.id })}
                      className={`rounded-lg border py-1.5 text-xs font-bold transition ${
                        simDraft.giftFrequency === opt.id
                          ? 'border-[#FFD166]/70 bg-[#FFD166]/15 text-[#FFD166]'
                          : 'border-slate-800 bg-[#10172A] text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Risk / Drama Appetite Slider (100% compliant copy) */}
              <div className="rounded-xl border border-slate-800 bg-[#0B1020]/85 p-3">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300">
                    激进冲锋偏好 (黄袍加身戏剧性)
                  </span>
                  <span className="font-mono font-bold text-[#FF5C6C] tabular-nums">
                    {Math.round(simDraft.leverageAppetite * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={simDraft.leverageAppetite}
                  onChange={(e) =>
                    scheduleSimSlider({ leverageAppetite: Number(e.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer accent-[#FF3B4E]"
                />
                <div className="mt-1 flex justify-between text-[10px] text-slate-500">
                  <span>0% 稳健防守</span>
                  <span>50% 攻守均衡</span>
                  <span>100% 全火力猛冲</span>
                </div>
              </div>
            </div>
          </div>

          {/* Live Simulator Status Footer */}
          <div className="rounded-lg border border-slate-800/80 bg-[#0B1020]/70 px-3 py-2 text-[11px] text-slate-400">
            提示：关闭上方开关会自动清退全部 AI 模拟观众；正式开播前点击{' '}
            <strong className="text-emerald-200">🚀 正式开播清场</strong>{' '}
            可同步清除排练测试角色并开启纯净第 1 局（不抹除真实观众 SQLite 永久积分）。
          </div>
        </section>
      </div>
    </div>
  );
}

export const InteractivePlaygroundTab = memo(InteractivePlaygroundTabImpl);
InteractivePlaygroundTab.displayName = 'InteractivePlaygroundTab';
