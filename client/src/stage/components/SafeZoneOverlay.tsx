/**
 * Translucent Douyin Live 9:16 occlusion reference guide (?safezone=1).
 * Matches exact mobile vertical coordinates:
 *   - Top 0..160px: Anchor info / Online viewers / Close button
 *   - Safe Interactive Zone 160..1540px
 *   - Bottom 1540..1920px: Native Douyin Danmaku & Gift tray
 *   - Right Rail x=955..1080, y=940..1540: Like/Share/Gift buttons
 */
export function SafeZoneOverlay() {
  return (
    <div className="pointer-events-none absolute inset-0 z-[70]">
      {/* Top 0..160px Douyin Anchor Bar Occlusion */}
      <div
        className="absolute inset-x-0 top-0 flex items-center justify-center border-b-2 border-dashed border-rose-400/85 bg-rose-500/20"
        style={{ height: 160 }}
      >
        <span className="rounded-md bg-rose-950/90 px-3 py-1 text-sm font-black text-rose-200 ring-1 ring-rose-400/60">
          抖音顶部主播头像 / 在线人数遮挡区 (y = 0 ~ 160px)
        </span>
      </div>

      {/* Center Safe Area Frame (160..1540px) */}
      <div
        className="absolute inset-x-2 border-2 border-dashed border-emerald-400/80"
        style={{ top: 160, height: 1380 }}
      >
        <span className="absolute top-2 left-2 rounded bg-emerald-500/90 px-2.5 py-0.5 text-xs font-black text-slate-950">
          ✓ 核心安全互动区 (y = 160 ~ 1540px)
        </span>
      </div>

      {/* Right-side Floating Action Buttons Guide */}
      <div
        className="absolute right-0 flex items-center justify-center border-y-2 border-l-2 border-dashed border-amber-400/80 bg-amber-500/18"
        style={{ top: 940, width: 125, height: 600 }}
      >
        <span className="rotate-90 whitespace-nowrap rounded bg-amber-950/90 px-2.5 py-1 text-xs font-black text-amber-200">
          右侧点赞/分享按钮避让带
        </span>
      </div>

      {/* Bottom 1540..1920px Native Danmaku & Gift Bar Occlusion */}
      <div
        className="absolute inset-x-0 bottom-0 flex items-center justify-center border-t-2 border-dashed border-rose-400/85 bg-rose-500/20"
        style={{ height: 380 }}
      >
        <span className="rounded-md bg-rose-950/90 px-3.5 py-1.5 text-sm font-black text-rose-200 ring-1 ring-rose-400/60">
          抖音原生底部公屏弹幕 &amp; 礼物栏遮挡区 (y = 1540 ~ 1920px)
        </span>
      </div>
    </div>
  );
}
