import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Columns2,
  Grid,
  Palette,
  Sliders,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { StageBgMode, StageUrlOptions } from '@livestock/shared';
import type { AppRouteMode } from '../../App';

export interface StageToolbarProps {
  options: StageUrlOptions;
  audioUnlocked: boolean;
  onUnlockAudio: () => void;
  onChangeOptions?: (patch: Partial<StageUrlOptions>) => void;
  onNavigate?: (mode: AppRouteMode, opts?: StageUrlOptions) => void;
}

const NEXT_BG: Record<StageBgMode, StageBgMode> = {
  dark: 'transparent',
  transparent: 'chroma',
  chroma: 'dark',
};

const BG_LABELS: Record<StageBgMode, string> = {
  dark: '深色',
  transparent: '透明',
  chroma: '绿幕',
};

/**
 * Sleek single-row collapsible preview dock anchored at bottom-center for the 9:16 mobile stage.
 * Completely hidden when `?obs=1` or inside `/studio`.
 */
export function StageToolbar({
  options,
  audioUnlocked,
  onUnlockAudio,
  onChangeOptions,
  onNavigate,
}: StageToolbarProps) {
  const [collapsed, setCollapsed] = useState(false);
  const posCls = 'fixed bottom-2.5 left-1/2 z-[80] -translate-x-1/2';

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        className={`${posCls} inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-[#0b1020]/88 px-3 py-1 text-[11px] font-bold text-slate-300 shadow-xl backdrop-blur-md transition hover:border-sky-400/60 hover:text-white`}
        title="展开舞台控制栏"
      >
        <ChevronUp className="h-3.5 w-3.5 text-sky-400" />
        播控工具栏
      </button>
    );
  }

  return (
    <div
      className={`${posCls} flex max-w-[96vw] items-center gap-1 overflow-x-auto rounded-full border border-slate-700/80 bg-[#0b1020]/90 px-2 py-1 text-[11px] whitespace-nowrap shadow-2xl backdrop-blur-md`}
    >
      <button
        type="button"
        onClick={() => onChangeOptions?.({ bg: NEXT_BG[options.bg] })}
        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 font-bold text-slate-200 transition hover:border-amber-400/60 hover:text-white"
        title="切换背景模式 (深色 / 透明 / 绿幕)"
      >
        <Palette className="h-3 w-3 text-amber-300" />
        {BG_LABELS[options.bg]}
      </button>

      <button
        type="button"
        onClick={() => onChangeOptions?.({ safezone: !options.safezone })}
        className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 font-bold transition ${
          options.safezone
            ? 'border-amber-400/70 bg-amber-400/20 text-amber-200'
            : 'border-slate-700/80 bg-slate-900/90 text-slate-300 hover:border-slate-500'
        }`}
      >
        <Grid className="h-3 w-3" />
        安全区
      </button>

      <button
        type="button"
        onClick={() => {
          if (options.audio && !audioUnlocked) {
            onUnlockAudio();
          } else {
            onChangeOptions?.({ audio: !options.audio });
            if (!options.audio) onUnlockAudio();
          }
        }}
        className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 font-bold transition ${
          options.audio
            ? audioUnlocked
              ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-200'
              : 'border-amber-400/70 bg-amber-500/20 text-amber-200'
            : 'border-slate-700/80 bg-slate-900/90 text-slate-400'
        }`}
      >
        {options.audio ? (
          <>
            <Volume2 className="h-3 w-3" />
            {audioUnlocked ? '音效开' : '激活音效'}
          </>
        ) : (
          <>
            <VolumeX className="h-3 w-3" />
            静音
          </>
        )}
      </button>

      <div className="mx-0.5 h-3.5 w-px shrink-0 bg-slate-700/80" />

      <button
        type="button"
        onClick={() => onNavigate?.('studio')}
        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-400/40 bg-sky-500/15 px-2.5 py-1 font-bold text-sky-200 transition hover:bg-sky-500/25"
      >
        <Columns2 className="h-3 w-3" />
        /studio
      </button>

      <button
        type="button"
        onClick={() => onNavigate?.('console')}
        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-rose-400/40 bg-rose-500/15 px-2.5 py-1 font-bold text-rose-200 transition hover:bg-rose-500/25"
      >
        <Sliders className="h-3 w-3" />
        /console
      </button>

      <button
        type="button"
        onClick={() => setCollapsed(true)}
        className="inline-flex shrink-0 items-center justify-center rounded-full p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
        title="收起工具栏"
      >
        <ChevronDown className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
