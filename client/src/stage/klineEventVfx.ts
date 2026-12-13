import type { MarketEventCategory } from '@livestock/shared';
import {
  MIN_RIGHT_TAG_RESERVE,
  formatEventPinLabel,
  generateLightningBolt,
  layoutCandleEventMarkers,
  resolveMarketEventCategory,
  type CandleEventMarker,
  type RectBox,
} from './klineGeometry';

export { formatEventPinLabel as shortPinLabel, resolveMarketEventCategory as inferEventCategory };

export type MacroEventVfxFlavor =
  | 'DEFAULT'
  | 'RATE_CUT'
  | 'SHORT_SQUEEZE'
  | 'QUANT_SCAN'
  | 'GOLDEN_CROSS'
  | 'GOLDEN_PIT'
  | 'TRENDING_HOT'
  | 'BLACK_SWAN'
  | 'RATE_HIKE'
  | 'GRAY_RHINO'
  | 'TRAP_GATE'
  | 'DEATH_CROSS'
  | 'WHIPSAW_PIN'
  | 'WASHOUT'
  | 'LIQUIDITY_TIDE'
  | 'WARM_RESCUE'
  | 'CALM_FREEZE';

export function resolveMacroEventFlavor(text: string): MacroEventVfxFlavor {
  // 1. Exact templateId match FIRST (guarantees strict 1-to-1 mapping across all 16 arcade events!)
  if (text.includes('viral_hype_wave')) return 'RATE_CUT';
  if (text.includes('short_squeeze_rally')) return 'SHORT_SQUEEZE';
  if (text.includes('boss_support_surge')) return 'QUANT_SCAN';
  if (text.includes('mood_warm_breeze')) return 'GOLDEN_CROSS';
  if (text.includes('crowd_resonance_rally')) return 'GOLDEN_PIT';
  if (text.includes('trending_top_one')) return 'TRENDING_HOT';
  if (text.includes('sudden_roast_wave')) return 'BLACK_SWAN';
  if (text.includes('heavy_bear_pressure')) return 'RATE_HIKE';
  if (text.includes('hype_cooldown_fade')) return 'GRAY_RHINO';
  if (text.includes('plot_twist_drop')) return 'TRAP_GATE';
  if (text.includes('death_cross_alert')) return 'DEATH_CROSS';
  if (text.includes('whipsaw_pinbar')) return 'WHIPSAW_PIN';
  if (text.includes('rollercoaster_washout')) return 'WASHOUT';
  if (text.includes('liquidity_tide')) return 'LIQUIDITY_TIDE';
  if (text.includes('warm_wind_rescue')) return 'WARM_RESCUE';
  if (text.includes('midgame_calm_pause')) return 'CALM_FREEZE';

  // 2. Disjoint pure-arcade Chinese title/headline keywords (1-to-1 across all 16 templates)
  // UP SURGE (6)
  if (/奶茶|续命|\u964d\u606f/.test(text)) return 'RATE_CUT';
  if (/连击狂潮|上冲连击|红方连击|红队连击|超级连击|狂飙|\u903c\u7a7a/.test(text)) return 'SHORT_SQUEEZE';
  if (/哈基米|萌宠助攻|能量道具|\u91cf\u5316|\u626b\u76d8/.test(text)) return 'QUANT_SCAN';
  if (/热力烟花|霓虹烟花|烈焰交汇|上冲爆发|红波爆发|热力交汇|\u9ec4\u91d1\u4ea4\u53c9|\u91d1\u53c9/.test(text)) return 'GOLDEN_CROSS';
  if (/深V逆袭|绝地反击|全民共振|\u9ec4\u91d1\u5751|\u6df1V\u53cd\u62bd/.test(text)) return 'GOLDEN_PIT';
  if (/热搜第一|全网热搜|热搜|\u5229\u597d\u7a81\u88ad/.test(text)) return 'TRENDING_HOT';
  // DOWN SURGE (5)
  if (/暴雨|大雨|黑洞|\u9ed1\u5929\u9e45/.test(text)) return 'BLACK_SWAN';
  if (/空调|16度|十六度|寒潮|\u52a0\u606f/.test(text)) return 'RATE_HIKE';
  if (/极地寒流|极地冷风|泡面诱惑|\u7070\u7280\u725b/.test(text)) return 'GRAY_RHINO';
  if (/剧情.*反转|反转陷阱|反转门|\u5047\u7a81\u7834|\u8bf1\u591a|\u753b\u95e8/.test(text)) return 'TRAP_GATE';
  if (/冰风暴|冰封风暴|疾风交汇|下压突袭|蓝波压制|极寒交汇|\u6b7b\u4ea1\u4ea4\u53c9|\u6b7b\u53c9/.test(text)) return 'DEATH_CROSS';
  // CHAOS (3)
  if (/极速突刺|双向.*突刺|突刺|\u63d2\u9488|\u53cc\u6740/.test(text)) return 'WHIPSAW_PIN';
  if (/过山车|狂暴漩涡|大乱斗|\u6d17\u76d8/.test(text)) return 'WASHOUT';
  if (/能量潮汐|潮汐|\u6d41\u52a8\u6027/.test(text)) return 'LIQUIDITY_TIDE';
  // RESCUE & FREEZE (2)
  if (/外卖免单|全员免单|暖风|情绪修复/.test(text)) return 'WARM_RESCUE';
  if (/冷静蓄力|冷静暂停|中场冷静|冷静期/.test(text)) return 'CALM_FREEZE';
  return 'DEFAULT';
}

export interface EventSpectacleParticle {
  /** Normalized X coordinate (0..1) inside plot */
  nx: number;
  /** Normalized Y coordinate (0..1) inside plot */
  ny: number;
  /** Normalized velocity X per second */
  vx: number;
  /** Normalized velocity Y per second */
  vy: number;
  size: number;
  length: number;
  phase: number;
  spin: number;
  tone: number;
}

export interface EventSpectacle {
  id: string;
  eventKey: string;
  category: MarketEventCategory;
  flavor: MacroEventVfxFlavor;
  bannerText: string;
  createdAt: number;
  durationMs: number;
  bannerDurationMs: number;
  seed: number;
  lastStrikeIndex: number;
  particles: EventSpectacleParticle[];
}

export interface EventCategoryPalette {
  primary: string;
  secondary: string;
  bright: string;
  bgFill: string;
  border: string;
  text: string;
  glow: string;
}

export const EVENT_BANNER_DURATION_MS = 2800;

export function getEventCategoryPalette(
  category: MarketEventCategory,
  isChroma: boolean
): EventCategoryPalette {
  switch (category) {
    case 'BULL':
      return {
        primary: '#FF4D6D',
        secondary: '#FFD166',
        bright: '#FFF3B0',
        bgFill: isChroma ? 'rgba(68, 12, 22, 0.98)' : 'rgba(68, 12, 22, 0.92)',
        border: '#FFD166',
        text: '#FFF7ED',
        glow: '#FF4D6D',
      };
    case 'BEAR':
      return isChroma
        ? {
            primary: '#06B6D4',
            secondary: '#22D3EE',
            bright: '#E0F2FE',
            bgFill: 'rgba(8, 30, 56, 0.98)',
            border: '#67E8F9',
            text: '#ECFEFF',
            glow: '#06B6D4',
          }
        : {
            primary: '#00D084',
            secondary: '#2EF0A5',
            bright: '#D1FAE5',
            bgFill: 'rgba(6, 56, 44, 0.94)',
            border: '#2EF0A5',
            text: '#ECFDF5',
            glow: '#00D084',
          };
    case 'CHAOS':
      return {
        primary: '#FF4D6D',
        secondary: isChroma ? '#22D3EE' : '#2EF0A5',
        bright: '#FFD166',
        bgFill: isChroma ? 'rgba(34, 16, 46, 0.98)' : 'rgba(30, 14, 44, 0.93)',
        border: '#FF9F43',
        text: '#FEF3C7',
        glow: '#FF9F43',
      };
    case 'RESCUE':
      return {
        primary: '#FFD166',
        secondary: '#FB7185',
        bright: '#FFFBEB',
        bgFill: isChroma ? 'rgba(56, 30, 8, 0.98)' : 'rgba(58, 30, 8, 0.92)',
        border: '#FFD166',
        text: '#FFFBEB',
        glow: '#FFD166',
      };
    case 'FREEZE':
      return {
        primary: '#38BDF8',
        secondary: '#BAE6FD',
        bright: '#F0F9FF',
        bgFill: isChroma ? 'rgba(10, 32, 56, 0.98)' : 'rgba(10, 32, 56, 0.92)',
        border: '#7DD3FC',
        text: '#F0F9FF',
        glow: '#38BDF8',
      };
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function envelopeAlpha(progress: number, attackFrac = 0.08, releaseStart = 0.72): number {
  if (progress <= 0 || progress >= 1) return 0;
  if (progress < attackFrac) return progress / attackFrac;
  if (progress > releaseStart) return Math.max(0, (1 - progress) / (1 - releaseStart));
  return 1;
}

export function createEventSpectacle(params: {
  id: string;
  eventKey: string;
  category: MarketEventCategory;
  bannerText: string;
  now: number;
}): EventSpectacle {
  const { id, eventKey, category, bannerText, now } = params;
  const seed = Math.floor((now * 13.7 + id.length * 97) % 1_000_000) | 1;
  const particles: EventSpectacleParticle[] = [];

  if (category === 'BULL') {
    // 20 ascending flame speed-lines
    for (let i = 0; i < 20; i++) {
      particles.push({
        nx: 0.04 + Math.random() * 0.92,
        ny: 0.1 + Math.random() * 1.15,
        vx: (Math.random() - 0.5) * 0.04,
        vy: -(0.62 + Math.random() * 0.72),
        size: 1.6 + Math.random() * 2.1,
        length: 44 + Math.random() * 68,
        phase: Math.random() * Math.PI * 2,
        spin: 0,
        tone: i % 3 === 0 ? 1 : 0,
      });
    }
  } else if (category === 'BEAR') {
    // 22 downward kinetic electric-chill streaks
    for (let i = 0; i < 22; i++) {
      particles.push({
        nx: 0.04 + Math.random() * 0.92,
        ny: -0.25 + Math.random() * 1.15,
        vx: -0.05 + (Math.random() - 0.5) * 0.05,
        vy: 0.72 + Math.random() * 0.78,
        size: 1.5 + Math.random() * 1.9,
        length: 40 + Math.random() * 62,
        phase: Math.random() * Math.PI * 2,
        spin: 0,
        tone: i % 3,
      });
    }
  } else if (category === 'CHAOS') {
    // 18 orbiting vortex energy sparks around live candle tip
    for (let i = 0; i < 18; i++) {
      particles.push({
        nx: (i / 18) * Math.PI * 2, // orbital angle
        ny: 0.35 + (i % 4) * 0.22, // orbital radius scale
        vx: (i % 2 === 0 ? 1 : -1) * (3.2 + Math.random() * 2.6), // angular speed rad/s
        vy: (Math.random() - 0.5) * 0.6, // vertical tilt factor
        size: 2.1 + Math.random() * 2.1,
        length: 0.42 + Math.random() * 0.36, // angular trail arc
        phase: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 0.5,
        tone: i % 3,
      });
    }
  } else if (category === 'RESCUE') {
    // 14 diagonal golden meteors with glowing stardust tails
    for (let i = 0; i < 14; i++) {
      particles.push({
        nx: -0.15 + Math.random() * 1.05,
        ny: -0.25 + Math.random() * 0.95,
        vx: 0.42 + Math.random() * 0.32,
        vy: 0.36 + Math.random() * 0.28,
        size: 2.2 + Math.random() * 2.2,
        length: 62 + Math.random() * 66,
        phase: Math.random() * Math.PI * 2,
        spin: 0,
        tone: i % 2,
      });
    }
  } else {
    // FREEZE: 24 sparkling drifting hexagonal snowflakes
    for (let i = 0; i < 24; i++) {
      particles.push({
        nx: 0.03 + Math.random() * 0.94,
        ny: -0.1 + Math.random() * 1.1,
        vx: (Math.random() - 0.5) * 0.05,
        vy: 0.1 + Math.random() * 0.14,
        size: 4.5 + Math.random() * 5.8,
        length: 0,
        phase: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 1.6,
        tone: i % 2,
      });
    }
  }

  const durationMs =
    category === 'CHAOS' || category === 'RESCUE'
      ? 4400
      : category === 'FREEZE'
        ? 4000
        : 4200;

  return {
    id,
    eventKey,
    category,
    flavor: resolveMacroEventFlavor(`${eventKey} ${bannerText}`),
    bannerText,
    createdAt: now,
    durationMs,
    bannerDurationMs: EVENT_BANNER_DURATION_MS,
    seed,
    lastStrikeIndex: -1,
    particles,
  };
}

/**
 * Layer 1 (BEHIND candlesticks): renders atmospheric sweeps, chevron columns,
 * kinetic streaks, cyber radar + scanlines, aurora + golden meteors, or frost + hexagonal snowflakes.
 */
export function drawEventSpectacleBackdrop(params: {
  ctx: CanvasRenderingContext2D;
  spectacle: EventSpectacle;
  now: number;
  dt: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  tipX: number;
  tipY: number;
  isChroma: boolean;
}) {
  const { ctx, spectacle, now, dt, padLeft, padTop, plotW, priceH, tipX, tipY, isChroma } = params;
  const elapsed = now - spectacle.createdAt;
  const progress = elapsed / spectacle.durationMs;
  const masterAlpha = envelopeAlpha(progress, 0.08, 0.72);
  if (masterAlpha <= 0.005) return;
  const vfxScale = Math.max(1, Math.min(1.55, priceH / 310));

  ctx.save();
  ctx.beginPath();
  ctx.rect(padLeft, padTop, plotW, priceH);
  ctx.clip();

  if (spectacle.category === 'BULL') {
    // 1. Warm golden-crimson upward base surge aura
    const surgeGrad = ctx.createLinearGradient(0, padTop + priceH, 0, padTop + priceH * 0.12);
    surgeGrad.addColorStop(0, `rgba(255, 59, 78, ${0.26 * masterAlpha})`);
    surgeGrad.addColorStop(0.45, `rgba(255, 209, 102, ${0.14 * masterAlpha})`);
    surgeGrad.addColorStop(1, 'rgba(255, 59, 78, 0)');
    ctx.fillStyle = surgeGrad;
    ctx.fillRect(padLeft, padTop, plotW, priceH);

    // 2. Five ascending translucent ▲ chevron columns sweeping upward
    const cols = [0.11, 0.29, 0.47, 0.65, 0.83];
    const scrollPx = (elapsed / 1000) * (124 * vfxScale);
    const chevSpacing = 54 * vfxScale;
    for (let c = 0; c < cols.length; c++) {
      const cx = padLeft + cols[c] * plotW;
      const colOffset = (scrollPx + c * 22 * vfxScale) % chevSpacing;
      const chevW = 25 * vfxScale;
      const chevH = 13 * vfxScale;
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let y = padTop + priceH + chevSpacing - colOffset; y >= padTop - chevH; y -= chevSpacing) {
        const normY = (y - padTop) / Math.max(1, priceH);
        const edgeFade = Math.sin(Math.max(0, Math.min(1, normY)) * Math.PI);
        if (edgeFade <= 0.04) continue;
        ctx.save();
        ctx.globalAlpha = masterAlpha * edgeFade * 0.26;
        ctx.strokeStyle = c % 2 === 0 ? '#FFD166' : '#FF5C6C';
        ctx.beginPath();
        ctx.moveTo(cx - chevW, y + chevH);
        ctx.lineTo(cx, y);
        ctx.lineTo(cx + chevW, y + chevH);
        ctx.stroke();

        // Soft translucent triangle body fill
        ctx.globalAlpha = masterAlpha * edgeFade * 0.085;
        ctx.fillStyle = c % 2 === 0 ? '#FFD166' : '#FF3B4E';
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // 3. Ascending golden-crimson flame speed-lines
    for (const p of spectacle.particles) {
      p.ny += p.vy * dt;
      p.nx += p.vx * dt;
      if (p.ny < -0.25) {
        p.ny = 1.18;
        p.nx = 0.04 + ((p.nx + 0.37) % 0.92);
      }
      const x = padLeft + p.nx * plotW;
      const yHead = padTop + p.ny * priceH;
      const yTail = yHead + p.length;
      const grad = ctx.createLinearGradient(x, yTail, x, yHead);
      grad.addColorStop(0, 'rgba(255, 59, 78, 0)');
      grad.addColorStop(0.55, p.tone === 1 ? 'rgba(255, 209, 102, 0.72)' : 'rgba(255, 59, 78, 0.72)');
      grad.addColorStop(1, '#FFF7CC');

      ctx.save();
      ctx.globalAlpha = masterAlpha * 0.72;
      ctx.strokeStyle = grad;
      ctx.lineWidth = p.size;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, yTail);
      ctx.lineTo(x, yHead);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Bespoke BULL Backdrop Accents: QUANT_SCAN vertical sweep curtain & RATE_CUT rising liquidity shimmer
    if (spectacle.flavor === 'QUANT_SCAN') {
      const sweepCycle = ((elapsed / 1000) * 0.72) % 1;
      const scanX = padLeft + sweepCycle * plotW;
      const trailW = Math.max(58, plotW * 0.16);
      const scanGrad = ctx.createLinearGradient(scanX - trailW, 0, scanX + 10, 0);
      scanGrad.addColorStop(0, 'rgba(34, 211, 238, 0)');
      scanGrad.addColorStop(0.6, `rgba(34, 211, 238, ${0.14 * masterAlpha})`);
      scanGrad.addColorStop(0.92, `rgba(255, 209, 102, ${0.26 * masterAlpha})`);
      scanGrad.addColorStop(1, 'rgba(255, 243, 176, 0)');
      ctx.fillStyle = scanGrad;
      ctx.fillRect(Math.max(padLeft, scanX - trailW), padTop, trailW + 10, priceH);
    } else if (spectacle.flavor === 'RATE_CUT') {
      // Shimmering golden liquidity reservoir glow at bottom edge
      const poolH = Math.min(72, priceH * 0.28);
      const poolGrad = ctx.createLinearGradient(0, padTop + priceH, 0, padTop + priceH - poolH);
      poolGrad.addColorStop(0, `rgba(255, 209, 102, ${0.32 * masterAlpha})`);
      poolGrad.addColorStop(0.55, `rgba(56, 189, 248, ${0.12 * masterAlpha})`);
      poolGrad.addColorStop(1, 'rgba(255, 209, 102, 0)');
      ctx.fillStyle = poolGrad;
      ctx.fillRect(padLeft, padTop + priceH - poolH, plotW, poolH);
    }
  } else if (spectacle.category === 'BEAR') {
    // 1. Stormy electric violet-cyan upper storm wash
    const stormGrad = ctx.createLinearGradient(0, padTop, 0, padTop + priceH * 0.65);
    stormGrad.addColorStop(0, `rgba(124, 58, 237, ${0.26 * masterAlpha})`);
    stormGrad.addColorStop(
      0.48,
      isChroma
        ? `rgba(6, 182, 212, ${0.14 * masterAlpha})`
        : `rgba(56, 189, 248, ${0.14 * masterAlpha})`
    );
    stormGrad.addColorStop(1, 'rgba(8, 12, 24, 0)');
    ctx.fillStyle = stormGrad;
    ctx.fillRect(padLeft, padTop, plotW, priceH);

    // 2. Downward falling kinetic chill-voltage streaks
    for (const p of spectacle.particles) {
      p.ny += p.vy * dt;
      p.nx += p.vx * dt;
      if (p.ny > 1.24) {
        p.ny = -0.18;
        p.nx = 0.06 + ((p.nx + 0.41 + 1) % 0.9);
      }
      const xHead = padLeft + p.nx * plotW;
      const yHead = padTop + p.ny * priceH;
      const xTail = xHead - p.vx * 85;
      const yTail = yHead - p.length;
      const midCol =
        p.tone === 0
          ? isChroma
            ? 'rgba(6, 182, 212, 0.78)'
            : 'rgba(0, 208, 132, 0.78)'
          : p.tone === 1
            ? 'rgba(168, 85, 247, 0.72)'
            : isChroma
              ? 'rgba(103, 232, 249, 0.78)'
              : 'rgba(46, 240, 165, 0.72)';
      const grad = ctx.createLinearGradient(xTail, yTail, xHead, yHead);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0)');
      grad.addColorStop(0.6, midCol);
      grad.addColorStop(1, '#F0F9FF');

      ctx.save();
      ctx.globalAlpha = masterAlpha * 0.68;
      ctx.strokeStyle = grad;
      ctx.lineWidth = p.size;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(xTail, yTail);
      ctx.lineTo(xHead, yHead);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Bespoke BEAR Backdrop Accents: BLACK_SWAN wing silhouette flash & RATE_HIKE pulsing shock-bars
    if (spectacle.flavor === 'BLACK_SWAN') {
      const wingFlash =
        elapsed < 1200
          ? Math.sin((elapsed / 1200) * Math.PI)
          : elapsed > 1400 && elapsed < 2500
            ? Math.sin(((elapsed - 1400) / 1100) * Math.PI) * 0.72
            : 0;
      if (wingFlash > 0.03) {
        const cx = padLeft + plotW * 0.5;
        const cy = padTop + priceH * 0.44;
        const span = Math.min(plotW * 0.46, priceH * 0.72) * (0.76 + wingFlash * 0.28);
        const wingH = span * 0.52;
        ctx.save();
        ctx.globalAlpha = wingFlash * masterAlpha * 0.78;
        const wingGrad = ctx.createRadialGradient(
          cx,
          cy,
          Math.min(10, span * 0.2),
          cx,
          cy,
          Math.max(14, span * 1.1)
        );
        wingGrad.addColorStop(0, 'rgba(88, 28, 135, 0.58)');
        wingGrad.addColorStop(0.55, 'rgba(30, 12, 58, 0.52)');
        wingGrad.addColorStop(1, 'rgba(15, 10, 32, 0)');
        ctx.fillStyle = wingGrad;
        for (const side of [-1, 1] as const) {
          ctx.beginPath();
          ctx.moveTo(cx, cy + 8);
          ctx.bezierCurveTo(
            cx + side * span * 0.34,
            cy - wingH * 0.95,
            cx + side * span * 0.78,
            cy - wingH * 0.72,
            cx + side * span,
            cy - wingH * 0.14
          );
          ctx.quadraticCurveTo(
            cx + side * span * 0.72,
            cy + wingH * 0.22,
            cx + side * span * 0.54,
            cy + wingH * 0.08
          );
          ctx.quadraticCurveTo(
            cx + side * span * 0.36,
            cy + wingH * 0.42,
            cx + side * span * 0.22,
            cy + wingH * 0.2
          );
          ctx.quadraticCurveTo(cx + side * span * 0.1, cy + wingH * 0.36, cx, cy + 16);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
    } else if (spectacle.flavor === 'RATE_HIKE') {
      // Pulsing horizontal red/violet shock-bars cascading downward
      const barCount = 4;
      const beat = 0.55 + 0.45 * Math.sin(elapsed / 95);
      for (let b = 0; b < barCount; b++) {
        const bp = ((elapsed / 1050) + b * 0.25) % 1;
        const by = padTop + bp * (priceH - 22);
        const bh = 16 + (1 - bp) * 14;
        const colRgb = b % 2 === 0 ? '255, 59, 78' : '168, 85, 247';
        const g = ctx.createLinearGradient(0, by - bh * 0.5, 0, by + bh * 0.5);
        g.addColorStop(0, `rgba(${colRgb}, 0)`);
        g.addColorStop(0.5, `rgba(${colRgb}, ${(0.22 + beat * 0.12) * masterAlpha * (1 - bp * 0.5)})`);
        g.addColorStop(1, `rgba(${colRgb}, 0)`);
        ctx.fillStyle = g;
        ctx.fillRect(padLeft, by - bh * 0.5, plotW, bh);
      }
    }
  } else if (spectacle.category === 'CHAOS') {
    const cyanCol = isChroma ? '#22D3EE' : '#38BDF8';
    const cyanRgb = isChroma ? '34, 211, 238' : '56, 189, 248';

    // 1. Subtle animated horizontal cyber CRT scanlines
    ctx.save();
    ctx.fillStyle = `rgba(255, 255, 255, ${0.032 * masterAlpha})`;
    const scanOffset = ((elapsed / 1000) * 34) % 8;
    for (let sy = padTop + scanOffset; sy < padTop + priceH; sy += 8) {
      ctx.fillRect(padLeft, sy, plotW, 1.5);
    }
    ctx.restore();

    // 2. Dual counter-scrolling horizontal neon laser scan beams (crimson down, cyan up)
    const downY = padTop + (((elapsed / 1000) * 165) % (priceH + 60)) - 30;
    const upY = padTop + priceH - (((elapsed / 1000) * 145) % (priceH + 60)) + 30;

    const drawScanBeam = (y: number, rgb: string, solid: string, dir: 1 | -1) => {
      const bandH = 34;
      const g = ctx.createLinearGradient(0, y - dir * bandH, 0, y);
      g.addColorStop(0, `rgba(${rgb}, 0)`);
      g.addColorStop(1, `rgba(${rgb}, ${0.24 * masterAlpha})`);
      ctx.fillStyle = g;
      ctx.fillRect(padLeft, Math.min(y, y - dir * bandH), plotW, bandH);

      ctx.save();
      ctx.globalAlpha = masterAlpha * 0.85;
      ctx.strokeStyle = solid;
      ctx.lineWidth = 2;
      ctx.shadowColor = solid;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      ctx.restore();
    };
    drawScanBeam(downY, '255, 59, 78', '#FF5C6C', 1);
    drawScanBeam(upY, cyanRgb, cyanCol, -1);

    // 3. Dual-color expanding cyber radar ripples from live candle & plot center
    const centerX = padLeft + plotW * 0.5;
    const centerY = padTop + priceH * 0.5;
    for (let r = 0; r < 4; r++) {
      const rp = ((elapsed / 1350) + r * 0.25) % 1;
      const ringAlpha = masterAlpha * (1 - rp) * 0.62;
      const isBullRing = r % 2 === 0;
      const col = isBullRing ? '#FF3B4E' : cyanCol;
      const radius = 14 + rp * Math.min(plotW * 0.36, priceH * 0.85);

      ctx.save();
      ctx.globalAlpha = ringAlpha;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2 - rp * 1.1;
      ctx.setLineDash(isBullRing ? [10, 6] : [6, 5]);
      ctx.beginPath();
      ctx.arc(tipX, tipY, radius, 0, Math.PI * 2);
      ctx.stroke();

      // Secondary concentric radar pulse at plot center
      ctx.globalAlpha = ringAlpha * 0.45;
      ctx.setLineDash([4, 8]);
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius * 1.15, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  } else if (spectacle.category === 'RESCUE') {
    // 1. Soft warm golden-rose aurora band sweep across upper-mid canvas
    const waveShift = (elapsed / 1000) * 1.8;
    const auroraY = padTop + priceH * 0.34;
    ctx.save();
    ctx.globalAlpha = masterAlpha * 0.9;
    const auroraGrad = ctx.createLinearGradient(padLeft, auroraY - 65, padLeft + plotW, auroraY + 65);
    auroraGrad.addColorStop(0, 'rgba(255, 209, 102, 0.02)');
    auroraGrad.addColorStop(0.28, 'rgba(255, 209, 102, 0.24)');
    auroraGrad.addColorStop(0.56, 'rgba(251, 113, 133, 0.18)');
    auroraGrad.addColorStop(0.82, 'rgba(56, 189, 248, 0.14)');
    auroraGrad.addColorStop(1, 'rgba(255, 209, 102, 0.02)');

    ctx.beginPath();
    ctx.moveTo(padLeft, auroraY - 26 + Math.sin(waveShift) * 18);
    ctx.bezierCurveTo(
      padLeft + plotW * 0.32,
      auroraY - 72 + Math.cos(waveShift * 1.2) * 22,
      padLeft + plotW * 0.68,
      auroraY + 14 + Math.sin(waveShift * 0.9) * 24,
      padLeft + plotW,
      auroraY - 34 + Math.cos(waveShift) * 18
    );
    ctx.lineTo(padLeft + plotW, auroraY + 56 + Math.cos(waveShift) * 18);
    ctx.bezierCurveTo(
      padLeft + plotW * 0.66,
      auroraY + 96 + Math.sin(waveShift * 0.9) * 20,
      padLeft + plotW * 0.34,
      auroraY + 18 + Math.cos(waveShift * 1.2) * 20,
      padLeft,
      auroraY + 62 + Math.sin(waveShift) * 16
    );
    ctx.closePath();
    ctx.fillStyle = auroraGrad;
    ctx.fill();
    ctx.restore();

    // 2. Diagonal golden meteor shower with glowing stardust tails
    for (const p of spectacle.particles) {
      p.nx += p.vx * dt;
      p.ny += p.vy * dt;
      if (p.nx > 1.22 || p.ny > 1.22) {
        p.nx = -0.14 + Math.random() * 0.72;
        p.ny = -0.18 - Math.random() * 0.2;
      }

      const hx = padLeft + p.nx * plotW;
      const hy = padTop + p.ny * priceH;
      const spd = Math.hypot(p.vx * plotW, p.vy * priceH) || 1;
      const ux = (p.vx * plotW) / spd;
      const uy = (p.vy * priceH) / spd;
      const tx = hx - ux * p.length;
      const ty = hy - uy * p.length;

      ctx.save();
      ctx.globalAlpha = masterAlpha * 0.92;
      const tailGrad = ctx.createLinearGradient(tx, ty, hx, hy);
      tailGrad.addColorStop(0, 'rgba(255, 209, 102, 0)');
      tailGrad.addColorStop(0.55, p.tone === 0 ? 'rgba(245, 158, 11, 0.68)' : 'rgba(251, 113, 133, 0.6)');
      tailGrad.addColorStop(1, '#FFFBEB');

      ctx.strokeStyle = tailGrad;
      ctx.lineWidth = p.size * 1.05;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();

      // 4-point star glint head
      ctx.fillStyle = '#FFFBEB';
      ctx.shadowColor = '#FFD166';
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(hx, hy, p.size * 0.9, 0, Math.PI * 2);
      ctx.fill();

      const flare = p.size * 3.1;
      ctx.strokeStyle = 'rgba(255, 243, 176, 0.85)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(hx - flare, hy);
      ctx.lineTo(hx + flare, hy);
      ctx.moveTo(hx, hy - flare);
      ctx.lineTo(hx, hy + flare);
      ctx.stroke();

      // Trailing stardust sparkles along tail
      ctx.shadowBlur = 0;
      for (let s = 1; s <= 3; s++) {
        const frac = s * 0.24;
        const jitter = Math.sin(now / 120 + p.phase + s * 2.1) * 4;
        const sx = hx - ux * p.length * frac - uy * jitter;
        const sy = hy - uy * p.length * frac + ux * jitter;
        ctx.fillStyle = s === 1 ? '#FEF08A' : '#FFD166';
        ctx.globalAlpha = masterAlpha * (0.75 - frac * 0.65);
        ctx.beginPath();
        ctx.arc(sx, sy, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  } else if (spectacle.category === 'FREEZE') {
    // 1. Crystalline frost vignette hugging edges (center remains ultra clear for candles)
    const frostCenterX = padLeft + plotW * 0.5;
    const frostCenterY = padTop + priceH * 0.5;
    const outerR = Math.hypot(plotW * 0.54, priceH * 0.58);
    const frostGrad = ctx.createRadialGradient(
      frostCenterX,
      frostCenterY,
      outerR * 0.42,
      frostCenterX,
      frostCenterY,
      outerR
    );
    frostGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
    frostGrad.addColorStop(0.68, `rgba(56, 189, 248, ${0.14 * masterAlpha})`);
    frostGrad.addColorStop(1, `rgba(186, 230, 253, ${0.34 * masterAlpha})`);
    ctx.fillStyle = frostGrad;
    ctx.fillRect(padLeft, padTop, plotW, priceH);

    // 2. Sparkling drifting hexagonal snowflakes
    for (const p of spectacle.particles) {
      p.ny += p.vy * dt;
      p.nx += (p.vx + Math.sin(now / 700 + p.phase) * 0.028) * dt;
      p.phase += p.spin * dt;
      if (p.ny > 1.12) {
        p.ny = -0.08;
        p.nx = 0.04 + ((p.nx + 0.31 + 1) % 0.92);
      }
      const x = padLeft + p.nx * plotW;
      const y = padTop + p.ny * priceH;
      const twinkle = 0.55 + 0.45 * Math.sin(now / 180 + p.phase * 2.5);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(p.phase);
      ctx.globalAlpha = masterAlpha * twinkle * 0.82;
      ctx.strokeStyle = p.tone === 0 ? '#E0F2FE' : '#7DD3FC';
      ctx.lineWidth = 1.35;
      ctx.lineCap = 'round';

      const r = p.size;
      for (let arm = 0; arm < 6; arm++) {
        const ang = (arm * Math.PI) / 3;
        const ax = Math.cos(ang) * r;
        const ay = Math.sin(ang) * r;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(ax, ay);
        // Tiny crystalline V-barb at 62% along each hexagonal arm
        const bx = ax * 0.62;
        const by = ay * 0.62;
        const barb = r * 0.32;
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(ang + 0.72) * barb, by + Math.sin(ang + 0.72) * barb);
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(ang - 0.72) * barb, by + Math.sin(ang - 0.72) * barb);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  ctx.restore();
}

/**
 * Layer 4 (FOREGROUND over live candles): renders fiery radial bursts & shockwaves (BULL),
 * procedural branching lightning bolts onto the active candle (BEAR), orbiting vortex sparks (CHAOS),
 * golden recovery halos (RESCUE), or crisp icy border shimmer (FREEZE).
 *
 * Returns a micro-shake intensity (> 0) when a new lightning strike lands so KLineCanvas applies
 * dt-normalized camera micro-shake cleanly.
 */
export function drawEventSpectacleForeground(params: {
  ctx: CanvasRenderingContext2D;
  spectacle: EventSpectacle;
  now: number;
  dt: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  tipX: number;
  tipY: number;
  isChroma: boolean;
  candleColumns?: ReadonlyArray<{ x: number; yHigh: number; yLow: number; bodyW: number }>;
}): { microShake: number; flashColor?: string; flashAlpha?: number } {
  const {
    ctx,
    spectacle,
    now,
    dt,
    padLeft,
    padTop,
    plotW,
    priceH,
    tipX,
    tipY,
    isChroma,
    candleColumns,
  } = params;
  const elapsed = now - spectacle.createdAt;
  const progress = elapsed / spectacle.durationMs;
  const masterAlpha = envelopeAlpha(progress, 0.05, 0.74);
  if (masterAlpha <= 0.005) return { microShake: 0 };
  const vfxScale = Math.max(1, Math.min(1.55, priceH / 310));

  let microShake = 0;
  let flashColor: string | undefined;
  let flashAlpha: number | undefined;

  ctx.save();
  ctx.beginPath();
  ctx.rect(padLeft, padTop, plotW, priceH);
  ctx.clip();

  if (spectacle.category === 'BULL') {
    // 1. Fiery radial light burst emanating from live candle tip (first 1.2s)
    if (elapsed < 1250) {
      const bp = elapsed / 1250;
      const burstAlpha = (1 - bp) * 0.88;
      const rayCount = 16;
      ctx.save();
      ctx.globalAlpha = burstAlpha;
      for (let i = 0; i < rayCount; i++) {
        const ang = (i / rayCount) * Math.PI * 2 + bp * 0.45;
        const innerR = (8 + bp * 24) * vfxScale;
        const outerR = (34 + bp * (i % 2 === 0 ? 124 : 84)) * vfxScale;
        const x1 = tipX + Math.cos(ang) * innerR;
        const y1 = tipY + Math.sin(ang) * innerR;
        const x2 = tipX + Math.cos(ang) * outerR;
        const y2 = tipY + Math.sin(ang) * outerR;
        const g = ctx.createLinearGradient(x1, y1, x2, y2);
        g.addColorStop(0, '#FFF7CC');
        g.addColorStop(0.5, i % 2 === 0 ? '#FFD166' : '#FF3B4E');
        g.addColorStop(1, 'rgba(255, 59, 78, 0)');
        ctx.strokeStyle = g;
        ctx.lineWidth = i % 2 === 0 ? 3.2 : 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Three staggered expanding glowing golden-crimson shockwave rings from active candle tip
    const ringDelays = [0, 240, 520];
    for (let r = 0; r < ringDelays.length; r++) {
      const local = elapsed - ringDelays[r];
      const dur = 1150;
      if (local < 0 || local > dur) continue;
      const rp = local / dur;
      const eased = 1 - Math.pow(1 - rp, 2.4);
      const radius = (8 + eased * (120 + r * 24)) * vfxScale;
      const alpha = (1 - rp) * 0.9;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = r === 1 ? '#FF5C6C' : '#FFD166';
      ctx.lineWidth = Math.max(1.2, 4.4 * (1 - rp));
      ctx.shadowColor = r === 1 ? '#FF3B4E' : '#FFD166';
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.arc(tipX, tipY, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Bespoke pro-macro BULL accents (RATE_CUT rising golden liquidity droplets, QUANT_SCAN vertical neon scanner, GOLDEN_CROSS flare)
    if (spectacle.flavor === 'RATE_CUT') {
      // Shimmering golden liquidity droplets rising cleanly from bottom edge + ripple rings
      const dropCount = 18;
      ctx.save();
      for (let d = 0; d < dropCount; d++) {
        const cycle = ((elapsed / 1000) * (0.48 + (d % 4) * 0.14) + d * 0.19) % 1;
        const dx =
          padLeft +
          (0.05 + ((d + 0.5) / dropCount) * 0.9) * plotW +
          Math.sin(elapsed / 260 + d * 1.4) * 6;
        const dy = padTop + priceH - cycle * (priceH * 0.96);
        const fade = Math.sin(cycle * Math.PI) * masterAlpha;
        const r = (3.4 + (d % 3) * 1.35) * vfxScale;

        ctx.save();
        ctx.globalAlpha = fade * 0.92;
        const dGrad = ctx.createRadialGradient(dx, dy + r * 0.2, 0.8, dx, dy, r * 1.6);
        dGrad.addColorStop(0, '#FFFBEB');
        dGrad.addColorStop(0.55, d % 3 === 0 ? '#38BDF8' : '#FFD166');
        dGrad.addColorStop(1, 'rgba(255, 209, 102, 0)');
        ctx.fillStyle = dGrad;
        if (!isChroma) {
          ctx.shadowColor = '#FFD166';
          ctx.shadowBlur = 10;
        }
        // Teardrop liquidity droplet silhouette
        ctx.beginPath();
        ctx.moveTo(dx, dy - r * 1.45);
        ctx.bezierCurveTo(dx + r * 1.05, dy - r * 0.15, dx + r * 0.95, dy + r, dx, dy + r);
        ctx.bezierCurveTo(dx - r * 0.95, dy + r, dx - r * 1.05, dy - r * 0.15, dx, dy - r * 1.45);
        ctx.fill();

        // Tiny bright specular sparkle inside droplet
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(dx - r * 0.25, dy + r * 0.1, r * 0.28, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      if (elapsed < 2200) {
        for (let d = 0; d < 3; d++) {
          const local = elapsed - d * 340;
          if (local < 0 || local > 1200) continue;
          const dp = local / 1200;
          const r = (14 + dp * 96) * vfxScale;
          ctx.save();
          ctx.globalAlpha = (1 - dp) * 0.72;
          ctx.strokeStyle = d % 2 === 0 ? '#38BDF8' : '#FFD166';
          ctx.lineWidth = Math.max(1.2, 3.0 * (1 - dp));
          ctx.setLineDash([7, 5]);
          ctx.beginPath();
          ctx.arc(tipX, tipY, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();
    } else if (spectacle.flavor === 'QUANT_SCAN') {
      // Bright full-height vertical neon scanner sweeping left-to-right lighting up every candle column!
      const sweepCycle = ((elapsed / 1000) * 0.72) % 1;
      const scanX = padLeft + sweepCycle * plotW;
      const scanCyan = isChroma ? '#22D3EE' : '#38BDF8';

      ctx.save();
      // Full-height vertical outer glow rail
      ctx.globalAlpha = masterAlpha * 0.92;
      const railGrad = ctx.createLinearGradient(scanX, padTop, scanX, padTop + priceH);
      railGrad.addColorStop(0, scanCyan);
      railGrad.addColorStop(0.5, '#FFD166');
      railGrad.addColorStop(1, scanCyan);
      ctx.strokeStyle = railGrad;
      ctx.lineWidth = 4.2;
      if (!isChroma) {
        ctx.shadowColor = '#FFD166';
        ctx.shadowBlur = 16;
      }
      ctx.beginPath();
      ctx.moveTo(scanX, padTop);
      ctx.lineTo(scanX, padTop + priceH);
      ctx.stroke();

      // Razor-sharp pure white laser core
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(scanX, padTop);
      ctx.lineTo(scanX, padTop + priceH);
      ctx.stroke();

      // Luminous scanning reticle notches & candle-column illumination glints along vertical beam
      const notchCount = 7;
      for (let n = 1; n <= notchCount; n++) {
        const ny = padTop + (n / (notchCount + 1)) * priceH;
        const flareW = 8 + Math.abs(Math.sin(elapsed / 95 + n * 1.3)) * 12;
        ctx.globalAlpha = masterAlpha * 0.85;
        ctx.strokeStyle = n % 2 === 0 ? '#FFD166' : scanCyan;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(scanX - flareW, ny);
        ctx.lineTo(scanX + flareW, ny);
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(scanX, ny, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }

      // Illuminate every candle column cleanly as the vertical neon scanner sweeps across it
      if (candleColumns && candleColumns.length > 0) {
        const hitSpan = 34;
        for (const col of candleColumns) {
          const dist = Math.abs(col.x - scanX);
          if (dist > hitSpan) continue;
          const intensity = Math.pow(1 - dist / hitSpan, 1.6);
          const colTop = Math.max(padTop + 2, col.yHigh - 5);
          const colBot = Math.min(padTop + priceH - 2, col.yLow + 5);
          const colH = Math.max(10, colBot - colTop);
          const colW = col.bodyW + 4;

          ctx.globalAlpha = masterAlpha * intensity * 0.52;
          ctx.fillStyle = scanCyan;
          ctx.fillRect(col.x - colW / 2, colTop, colW, colH);

          ctx.globalAlpha = masterAlpha * intensity * 0.92;
          ctx.strokeStyle = '#FFF3B0';
          ctx.lineWidth = 1.4;
          ctx.strokeRect(col.x - colW / 2, colTop, colW, colH);
        }
      }
      ctx.restore();
    } else if (spectacle.flavor === 'GOLDEN_CROSS' && elapsed < 1600) {
      const gp = elapsed / 1600;
      const arm = (22 + (1 - Math.pow(1 - gp, 2)) * 68) * vfxScale;
      ctx.save();
      ctx.globalAlpha = (1 - gp) * 0.92;
      ctx.strokeStyle = '#FFD166';
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.shadowColor = '#FFD166';
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.moveTo(tipX - arm, tipY - arm * 0.65);
      ctx.lineTo(tipX + arm, tipY + arm * 0.65);
      ctx.moveTo(tipX - arm, tipY + arm * 0.65);
      ctx.lineTo(tipX + arm, tipY - arm * 0.65);
      ctx.stroke();
      ctx.restore();
    }
  } else if (spectacle.category === 'BEAR') {
    // Procedural branching lightning bolts striking top edge -> live candle tip (3 dramatic strikes)
    const strikes: ReadonlyArray<{ startMs: number; endMs: number; offsetX: number }> = [
      { startMs: 0, endMs: 820, offsetX: -18 },
      { startMs: 740, endMs: 1560, offsetX: 28 },
      { startMs: 1480, endMs: 2280, offsetX: -10 },
    ];

    const boltHalo = '#A855F7';
    const boltMid = isChroma ? '#22D3EE' : '#38BDF8';
    const boltEdge = isChroma ? '#67E8F9' : '#2EF0A5';

    for (let s = 0; s < strikes.length; s++) {
      const st = strikes[s];
      if (elapsed < st.startMs || elapsed > st.endMs) continue;

      if (s > spectacle.lastStrikeIndex) {
        spectacle.lastStrikeIndex = s;
        microShake = s === 0 ? 7.5 : 4.8;
        flashColor = isChroma ? '#06B6D4' : '#A855F7';
        flashAlpha = s === 0 ? 0.16 : 0.1;
      }

      const local = elapsed - st.startMs;
      const dur = st.endMs - st.startMs;
      const sp = local / dur;
      // Sharp lightning flicker envelope
      const flicker = 0.62 + 0.38 * Math.abs(Math.sin(local / 28));
      const strikeAlpha = (sp < 0.12 ? sp / 0.12 : 1 - (sp - 0.12) / 0.88) * flicker;
      const reseedStep = Math.floor(local / 90);

      const startX = Math.max(padLeft + 18, Math.min(padLeft + plotW - 18, tipX + st.offsetX));
      const bolt = generateLightningBolt({
        startX,
        startY: padTop,
        endX: tipX,
        endY: tipY,
        segments: 11,
        jitterX: Math.round(30 * vfxScale),
        seed: spectacle.seed + s * 131 + reseedStep * 29,
      });

      const strokePolyline = (pts: ReadonlyArray<{ x: number; y: number }>) => {
        if (pts.length < 2) return;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
      };

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Outer electric violet/cyan glow halo
      ctx.globalAlpha = strikeAlpha * 0.38;
      ctx.strokeStyle = boltHalo;
      ctx.lineWidth = 11;
      ctx.shadowColor = boltHalo;
      ctx.shadowBlur = 18;
      strokePolyline(bolt.mainPath);

      // Mid high-voltage cyan/emerald arc
      ctx.globalAlpha = strikeAlpha * 0.92;
      ctx.strokeStyle = s === 1 ? boltEdge : boltMid;
      ctx.lineWidth = 3.8;
      ctx.shadowColor = boltMid;
      ctx.shadowBlur = 12;
      strokePolyline(bolt.mainPath);

      // Pure white electric filament core
      ctx.globalAlpha = Math.min(1, strikeAlpha * 1.1);
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.5;
      ctx.shadowBlur = 6;
      strokePolyline(bolt.mainPath);

      // Procedural branching forks
      for (const branch of bolt.branches) {
        ctx.globalAlpha = strikeAlpha * 0.65;
        ctx.strokeStyle = boltMid;
        ctx.lineWidth = 2.1;
        ctx.shadowColor = boltHalo;
        ctx.shadowBlur = 8;
        strokePolyline(branch);

        ctx.globalAlpha = strikeAlpha * 0.9;
        ctx.strokeStyle = '#F0F9FF';
        ctx.lineWidth = 0.95;
        ctx.shadowBlur = 0;
        strokePolyline(branch);
      }

      // Electric voltage ring & core flash right on the candle tip
      const hitRadius = (8 + sp * 58) * vfxScale;
      ctx.globalAlpha = strikeAlpha * 0.85;
      ctx.strokeStyle = boltMid;
      ctx.lineWidth = Math.max(1.2, 3.2 * (1 - sp));
      ctx.shadowColor = boltHalo;
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(tipX, tipY, hitRadius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.globalAlpha = strikeAlpha * 0.9;
      ctx.beginPath();
      ctx.arc(tipX, tipY, 5.5 * (1 - sp * 0.5), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Bespoke pro-macro BEAR accents (BLACK_SWAN wing silhouette slash + lightning, RATE_HIKE shock-bars, TRAP_GATE dual-color glitch gate)
    if (spectacle.flavor === 'BLACK_SWAN' && elapsed < 2300) {
      const bp = elapsed / 2300;
      const wingAlpha = bp < 0.14 ? bp / 0.14 : Math.max(0, 1 - (bp - 0.14) / 0.86);
      const span = (38 + Math.sin(Math.min(1, bp * 1.4) * Math.PI) * 86) * vfxScale;
      ctx.save();
      ctx.globalAlpha = wingAlpha * 0.92;
      ctx.strokeStyle = isChroma ? '#22D3EE' : '#C084FC';
      ctx.lineWidth = Math.max(1.8, 4.4 * (1 - bp * 0.65));
      ctx.lineCap = 'round';
      if (!isChroma) {
        ctx.shadowColor = '#A855F7';
        ctx.shadowBlur = 16;
      }
      // Twin sweeping razor wing-edge arcs flanking the active candle
      for (const side of [-1, 1] as const) {
        ctx.beginPath();
        ctx.moveTo(tipX, tipY + 6);
        ctx.quadraticCurveTo(
          tipX + side * span * 0.55,
          tipY - span * 0.58,
          tipX + side * span,
          tipY - span * 0.12
        );
        ctx.stroke();

        ctx.globalAlpha = wingAlpha * 0.65;
        ctx.strokeStyle = '#F5F3FF';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(tipX + side * 6, tipY + 2);
        ctx.quadraticCurveTo(
          tipX + side * span * 0.48,
          tipY - span * 0.42,
          tipX + side * span * 0.86,
          tipY - span * 0.04
        );
        ctx.stroke();
        ctx.strokeStyle = isChroma ? '#22D3EE' : '#C084FC';
        ctx.lineWidth = Math.max(1.8, 4.4 * (1 - bp * 0.65));
      }
      ctx.restore();
    } else if (spectacle.flavor === 'RATE_HIKE') {
      // Pulsing horizontal red/violet shock-bars slamming across full width
      const beat = 0.55 + 0.45 * Math.sin(elapsed / 85);
      for (let b = 0; b < 3; b++) {
        const bp = ((elapsed / 950) + b * 0.33) % 1;
        const slamY = padTop + 14 + bp * (priceH - 28);
        const col = b % 2 === 0 ? '#FF3B4E' : '#A855F7';
        ctx.save();
        ctx.globalAlpha = masterAlpha * (1 - bp * 0.55) * (0.58 + beat * 0.38);
        ctx.strokeStyle = col;
        ctx.lineWidth = 3.2;
        if (!isChroma) {
          ctx.shadowColor = col;
          ctx.shadowBlur = 12;
        }
        ctx.beginPath();
        ctx.moveTo(padLeft + 6, slamY);
        ctx.lineTo(padLeft + plotW - 6, slamY);
        ctx.stroke();

        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#FFF1F2';
        ctx.lineWidth = 1.15;
        ctx.setLineDash([14, 8]);
        ctx.beginPath();
        ctx.moveTo(padLeft + 10, slamY);
        ctx.lineTo(padLeft + plotW - 10, slamY);
        ctx.stroke();
        ctx.restore();
      }
    } else if (spectacle.flavor === 'TRAP_GATE' && elapsed < 2600) {
      // Dual-color chromatic glitch gate outline (crimson + cyan/amber offset arch frames)
      const tp = elapsed / 2600;
      const fade = tp < 0.1 ? tp / 0.1 : tp > 0.72 ? Math.max(0, (1 - tp) / 0.28) : 1;
      const gw = Math.min(plotW * 0.34, (44 + tp * 34) * vfxScale);
      const gh = Math.min(priceH * 0.38, (36 + tp * 28) * vfxScale);
      const glitchJit = Math.sin(elapsed / 38) > 0.45 ? (Math.sin(elapsed / 19) * 5.5) : 1.8;
      const gx = Math.max(padLeft + gw + 8, Math.min(padLeft + plotW - gw - 8, tipX));
      const gy = Math.max(padTop + gh + 8, Math.min(padTop + priceH - gh - 8, tipY));

      const drawGateOutline = (ox: number, oy: number, col: string, dash: number[]) => {
        ctx.save();
        ctx.globalAlpha = fade * 0.88;
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.4;
        ctx.setLineDash(dash);
        if (!isChroma) {
          ctx.shadowColor = col;
          ctx.shadowBlur = 10;
        }
        // Dramatic glitch trap gate arch: left pillar -> top crossbar -> right pillar
        ctx.beginPath();
        ctx.moveTo(gx - gw + ox, gy + gh + oy);
        ctx.lineTo(gx - gw + ox, gy - gh + oy);
        ctx.lineTo(gx + gw + ox, gy - gh + oy);
        ctx.lineTo(gx + gw + ox, gy + gh + oy);
        ctx.stroke();
        ctx.restore();
      };

      drawGateOutline(-glitchJit, -1.5, '#FF3B4E', [10, 5]);
      drawGateOutline(glitchJit, 1.5, isChroma ? '#22D3EE' : '#38BDF8', [7, 5]);

      // Horizontal glitch-slice tear streaks flashing inside gate
      if (Math.abs(glitchJit) > 2.2) {
        ctx.save();
        ctx.globalAlpha = fade * 0.72;
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 1.6;
        const sliceY = gy - gh * 0.4 + ((elapsed * 0.13) % (gh * 1.4));
        ctx.beginPath();
        ctx.moveTo(gx - gw - 8, sliceY);
        ctx.lineTo(gx + gw + 8, sliceY);
        ctx.stroke();
        ctx.restore();
      }
    }
  } else if (spectacle.category === 'CHAOS') {
    // 18 orbiting dual-color vortex energy sparks spiraling around live candle tip
    const cyanCol = isChroma ? '#22D3EE' : '#38BDF8';
    const breathe = 0.78 + 0.32 * Math.sin(elapsed / 260);
    for (const p of spectacle.particles) {
      p.nx += p.vx * dt;
      const rx = (28 + p.ny * 102) * breathe * vfxScale;
      const ry = (15 + p.ny * 52) * breathe * vfxScale;
      const col = p.tone === 0 ? '#FF3B4E' : p.tone === 1 ? cyanCol : '#FFD166';

      const px = tipX + Math.cos(p.nx) * rx;
      const py = tipY + Math.sin(p.nx) * ry + Math.cos(p.nx * 2 + p.phase) * 6;
      const tailAng = p.nx - Math.sign(p.vx) * p.length;
      const tx = tipX + Math.cos(tailAng) * rx;
      const ty = tipY + Math.sin(tailAng) * ry + Math.cos(tailAng * 2 + p.phase) * 6;

      ctx.save();
      ctx.globalAlpha = masterAlpha * 0.88;
      const grad = ctx.createLinearGradient(tx, ty, px, py);
      grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      grad.addColorStop(1, col);
      ctx.strokeStyle = grad;
      ctx.lineWidth = p.size * 0.95;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(px, py);
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = col;
      ctx.shadowBlur = 9;
      ctx.beginPath();
      ctx.arc(px, py, p.size * 0.75, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Bespoke WHIPSAW_PIN (双向突刺) twin opposing vertical laser spikes
    if (spectacle.flavor === 'WHIPSAW_PIN' && elapsed < 2600) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed / 65);
      const pinFade = elapsed < 200 ? elapsed / 200 : Math.max(0, 1 - (elapsed - 200) / 2400);
      const sep = 10 + pulse * 4;
      const leftX = Math.max(padLeft + 10, tipX - sep);
      const rightX = Math.min(padLeft + plotW - 10, tipX + sep);

      const drawSpike = (sx: number, col: string, tipDir: -1 | 1) => {
        ctx.save();
        ctx.globalAlpha = pinFade * (0.55 + pulse * 0.42);
        const grad = ctx.createLinearGradient(sx, padTop, sx, padTop + priceH);
        grad.addColorStop(0, tipDir === -1 ? '#FFFFFF' : 'rgba(255,255,255,0)');
        grad.addColorStop(0.5, col);
        grad.addColorStop(1, tipDir === 1 ? '#FFFFFF' : 'rgba(255,255,255,0)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 3.6;
        if (!isChroma) {
          ctx.shadowColor = col;
          ctx.shadowBlur = 14;
        }
        ctx.beginPath();
        ctx.moveTo(sx, padTop + 8);
        ctx.lineTo(sx, padTop + priceH - 8);
        ctx.stroke();

        // Sharp white inner needle core
        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(sx, padTop + 14);
        ctx.lineTo(sx, padTop + priceH - 14);
        ctx.stroke();

        // Laser arrowhead cap at spike apex
        const apexY = tipDir === -1 ? padTop + 12 : padTop + priceH - 12;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(sx, apexY + tipDir * 10);
        ctx.lineTo(sx - 6, apexY - tipDir * 4);
        ctx.lineTo(sx + 6, apexY - tipDir * 4);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      };

      // Twin opposing spikes: upward crimson spike + downward cyan spike
      drawSpike(leftX, '#FF3B4E', -1);
      drawSpike(rightX, cyanCol, 1);

      // Horizontal voltage clash bar joining the twin spikes at live candle tip
      ctx.save();
      ctx.globalAlpha = pinFade * 0.9;
      ctx.strokeStyle = '#FFD166';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(leftX - 10, tipY);
      ctx.lineTo(rightX + 10, tipY);
      ctx.stroke();
      ctx.restore();
    }
  } else if (spectacle.category === 'RESCUE') {
    // Soft expanding golden restoration rings from active candle
    for (let r = 0; r < 2; r++) {
      const local = elapsed - r * 420;
      const dur = 1500;
      if (local < 0 || local > dur) continue;
      const rp = local / dur;
      const radius = (10 + (1 - Math.pow(1 - rp, 2)) * 112) * vfxScale;
      ctx.save();
      ctx.globalAlpha = (1 - rp) * 0.82;
      ctx.strokeStyle = r === 0 ? '#FFD166' : '#FFFBEB';
      ctx.lineWidth = Math.max(1.2, 3.4 * (1 - rp));
      ctx.shadowColor = '#FFD166';
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(tipX, tipY, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  } else if (spectacle.category === 'FREEZE') {
    // Crisp icy border shimmer tracing around plot perimeter + frosted corner crystals
    ctx.save();
    ctx.globalAlpha = masterAlpha * 0.88;
    const sweepPos = ((elapsed / 1000) * 0.55) % 1;
    const bx = padLeft + 2;
    const by = padTop + 2;
    const bw = plotW - 4;
    const bh = priceH - 4;

    const borderGrad = ctx.createLinearGradient(
      bx + bw * (sweepPos - 0.35),
      by,
      bx + bw * (sweepPos + 0.35),
      by + bh
    );
    borderGrad.addColorStop(0, 'rgba(56, 189, 248, 0.32)');
    borderGrad.addColorStop(0.45, 'rgba(186, 230, 253, 0.85)');
    borderGrad.addColorStop(0.5, '#FFFFFF');
    borderGrad.addColorStop(0.55, 'rgba(186, 230, 253, 0.85)');
    borderGrad.addColorStop(1, 'rgba(56, 189, 248, 0.32)');

    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = 2.6;
    ctx.shadowColor = '#38BDF8';
    ctx.shadowBlur = 12;
    drawRoundedRectPath(ctx, bx, by, bw, bh, 8);
    ctx.stroke();

    // Faceted frosted corner crystalline brackets
    const cornerLen = 22;
    ctx.strokeStyle = '#E0F2FE';
    ctx.lineWidth = 2.2;
    ctx.shadowBlur = 8;
    const corners: ReadonlyArray<[number, number, number, number]> = [
      [bx + 4, by + 4, 1, 1],
      [bx + bw - 4, by + 4, -1, 1],
      [bx + 4, by + bh - 4, 1, -1],
      [bx + bw - 4, by + bh - 4, -1, -1],
    ];
    for (const [cx, cy, sx, sy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx, cy + sy * cornerLen);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + sx * cornerLen, cy);
      ctx.moveTo(cx + sx * 6, cy + sy * 6);
      ctx.lineTo(cx + sx * 13, cy + sy * 13);
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.restore();
  return { microShake, flashColor, flashAlpha };
}

/**
 * Layer 3 (PERMANENT EVENT MARKER PINS): anchors a glowing vertical event beam + compact
 * pure-game arcade event pill (`🌧️ 突降暴雨` / `🧊 空调16度` / `🧋 奶茶续命` / `🚀 连击狂潮` / `⚡ 双向突刺`)
 * directly onto the exact candle index where each event struck — scrolling cleanly with candles.
 */
export function drawCandleEventMarkers(params: {
  ctx: CanvasRenderingContext2D;
  markers: readonly CandleEventMarker[];
  now: number;
  firstVisibleIndex: number;
  lastVisibleIndex: number;
  stepX: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceH: number;
  rightTagReserve: number;
  priceToY: (price: number) => number;
  obstacles: readonly RectBox[];
  isChroma: boolean;
}) {
  const {
    ctx,
    markers,
    now,
    firstVisibleIndex,
    lastVisibleIndex,
    stepX,
    padLeft,
    padTop,
    plotW,
    priceH,
    rightTagReserve,
    priceToY,
    obstacles,
    isChroma,
  } = params;

  if (markers.length === 0) return;

  ctx.font = '900 12.5px "PingFang SC", sans-serif';
  const placed = layoutCandleEventMarkers({
    markers,
    firstVisibleIndex,
    lastVisibleIndex,
    stepX,
    padLeft,
    padTop,
    plotW,
    priceH,
    rightTagReserve,
    priceToY,
    measureText: (txt) => ctx.measureText(txt).width,
    obstacles,
  });

  if (placed.length === 0) return;

  for (const item of placed) {
    const pal = getEventCategoryPalette(item.marker.category, isChroma);
    const ageMs = Math.max(0, now - item.marker.createdAt);
    const isFresh = ageMs < 6000;
    const pulse = isFresh ? 0.65 + 0.35 * Math.sin(now / 150) : 0;

    ctx.save();

    // 1. Glowing vertical event beam anchored to exact candle X
    const beamGrad = ctx.createLinearGradient(0, padTop + 4, 0, padTop + priceH - 2);
    beamGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    beamGrad.addColorStop(0.22, pal.primary);
    beamGrad.addColorStop(0.85, pal.border);
    beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');

    ctx.globalAlpha = isFresh ? 0.24 + pulse * 0.16 : 0.12;
    ctx.fillStyle = beamGrad;
    ctx.fillRect(item.beamX - (isFresh ? 5 : 2.5), padTop + 4, isFresh ? 10 : 5, priceH - 6);

    ctx.globalAlpha = isFresh ? 0.88 : 0.48;
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = isFresh ? 1.8 : 1.15;
    ctx.setLineDash(isFresh ? [5, 3] : [3, 4]);
    ctx.beginPath();
    ctx.moveTo(item.beamX, padTop + 8);
    ctx.lineTo(item.beamX, item.pillBox.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // 2. Luminous diamond anchor pin on the exact candle price point
    ctx.globalAlpha = isFresh ? 1 : 0.86;
    ctx.shadowColor = pal.glow;
    ctx.shadowBlur = isFresh ? 12 : 6;
    ctx.fillStyle = pal.border;
    ctx.beginPath();
    ctx.moveTo(item.beamX, item.anchorY - 5.5);
    ctx.lineTo(item.beamX + 5.5, item.anchorY);
    ctx.lineTo(item.beamX, item.anchorY + 5.5);
    ctx.lineTo(item.beamX - 5.5, item.anchorY);
    ctx.closePath();
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(item.beamX, item.anchorY, 1.8, 0, Math.PI * 2);
    ctx.fill();

    // 3. Compact rounded marker pin pill (clear of right-edge TA pills)
    const { x, y, w, h } = item.pillBox;
    ctx.globalAlpha = isFresh ? 0.98 : 0.86;
    if (isFresh) {
      ctx.shadowColor = pal.glow;
      ctx.shadowBlur = 10;
    }
    drawRoundedRectPath(ctx, x, y, w, h, 5);
    ctx.fillStyle = pal.bgFill;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = isFresh ? 1.5 : 1.1;
    ctx.stroke();

    ctx.font = '900 12.5px "PingFang SC", sans-serif';
    ctx.fillStyle = pal.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(item.marker.pinLabel, x + w / 2, y + h / 2 + 0.5, w - 8);

    ctx.restore();
  }
}

export const EVENT_BANNER_TYPEWRITER_MS = 520;
export const EVENT_BANNER_CURSOR_TAIL_MS = 300;

export interface TypewriterRevealState {
  visibleText: string;
  visibleCount: number;
  totalCount: number;
  isTyping: boolean;
  showCursor: boolean;
}

/**
 * Pure character-by-character typewriter state helper for canvas breaking event banners.
 * Reveals all code points over `revealDurationMs` (default 520ms) with a glowing blinking
 * cursor during typing and a brief `cursorTailMs` (default 300ms) after finishing.
 */
export function computeBannerTypewriterState(
  text: string,
  elapsedMs: number,
  revealDurationMs = EVENT_BANNER_TYPEWRITER_MS,
  cursorTailMs = EVENT_BANNER_CURSOR_TAIL_MS
): TypewriterRevealState {
  const chars = Array.from(text);
  const totalCount = chars.length;
  if (totalCount === 0) {
    return {
      visibleText: '',
      visibleCount: 0,
      totalCount: 0,
      isTyping: false,
      showCursor: false,
    };
  }
  const safeElapsed = Math.max(0, elapsedMs);
  const progress = Math.min(1, safeElapsed / Math.max(1, revealDurationMs));
  const visibleCount =
    progress >= 1 ? totalCount : Math.max(1, Math.ceil(progress * totalCount));
  const isTyping = visibleCount < totalCount;
  const inTail = !isTyping && safeElapsed < revealDurationMs + cursorTailMs;
  const blinkOn = isTyping ? true : Math.floor(safeElapsed / 95) % 2 === 0;
  return {
    visibleText: chars.slice(0, visibleCount).join(''),
    visibleCount,
    totalCount,
    isTyping,
    showCursor: (isTyping || inTail) && blinkOn,
  };
}

/**
 * Layer 5 (UPPER-CENTER CINEMATIC TITLE STRIP, 2.8s): renders a high-impact neon banner
 * (`⚡ 随机事件 · 风向突变`) with kinetic character-by-character typewriter reveal & glowing
 * neon block cursor, strictly below the top-left pattern radar (`padTop + 8`) and
 * strictly clear of right-edge TA pills (`rightTagReserve >= 96px`).
 */
export function drawEventImpactBanner(params: {
  ctx: CanvasRenderingContext2D;
  spectacle: EventSpectacle;
  now: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  rightTagReserve: number;
  isChroma: boolean;
  beat?: number;
}): boolean {
  const {
    ctx,
    spectacle,
    now,
    padLeft,
    padTop,
    plotW,
    rightTagReserve,
    isChroma,
    beat = 0,
  } = params;
  const elapsed = now - spectacle.createdAt;
  if (elapsed < 0 || elapsed >= spectacle.bannerDurationMs) return false;

  const beatBoost = Math.max(0, Math.min(1, beat));
  const p = elapsed / spectacle.bannerDurationMs;
  const enterP = Math.min(1, elapsed / 220);
  const baseScale =
    enterP < 1
      ? 0.84 + (1 - Math.pow(1 - enterP, 3)) * 0.2 - Math.sin(enterP * Math.PI) * 0.04
      : 1;
  const scale = baseScale * (1 + beatBoost * 0.025);
  const fadeOut = p > 0.82 ? Math.max(0, (1 - p) / 0.18) : 1;
  const slideY = p > 0.82 ? -(1 - fadeOut) * 10 : (1 - enterP) * -8;
  const alpha = Math.min(1, enterP * 1.45) * fadeOut;
  if (alpha <= 0.01) return false;

  const pal = getEventCategoryPalette(spectacle.category, isChroma);
  const safeReserve = Math.max(MIN_RIGHT_TAG_RESERVE, rightTagReserve);
  const safeLeft = padLeft + 14;
  const safeRight = Math.max(safeLeft + 210, padLeft + plotW - safeReserve - 12);
  const availW = safeRight - safeLeft;

  const bannerFont = '900 24px "PingFang SC", "Inter", sans-serif';
  ctx.save();
  ctx.font = bannerFont;
  const fullTextW = ctx.measureText(spectacle.bannerText).width;
  const pillW = Math.min(availW - 18, Math.max(232, fullTextW + 64));
  const pillH = 50;
  const centerX = safeLeft + availW / 2;
  const centerY = padTop + 32 + slideY;

  ctx.globalAlpha = alpha;
  ctx.translate(centerX, centerY);
  ctx.scale(scale, scale);

  // Dark glass backing halo so breaking event banner pops cleanly over candles
  if (!isChroma) {
    ctx.save();
    ctx.globalAlpha = alpha * 0.72;
    drawRoundedRectPath(ctx, -pillW / 2 - 12, -pillH / 2 - 8, pillW + 24, pillH + 16, 18);
    ctx.fillStyle = 'rgba(2, 6, 16, 0.76)';
    ctx.fill();
    ctx.restore();
  }

  // Expanding neon shockwave ring on entry (elapsed < 450ms)
  if (elapsed < 450) {
    const ringP = elapsed / 450;
    const expandX = ringP * 38;
    const expandY = ringP * 20;
    const ringAlpha = (1 - ringP) * 0.88 * alpha;
    ctx.save();
    ctx.globalAlpha = ringAlpha;
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = Math.max(1.2, 3.2 * (1 - ringP));
    if (!isChroma) {
      ctx.shadowColor = pal.glow;
      ctx.shadowBlur = 18;
    }
    drawRoundedRectPath(
      ctx,
      -pillW / 2 - expandX,
      -pillH / 2 - expandY,
      pillW + expandX * 2,
      pillH + expandY * 2,
      14 + ringP * 8
    );
    ctx.stroke();
    ctx.restore();
  }

  // Beat-pulsing neon side laser flares left & right
  const baseFlareW = Math.min(64, Math.max(24, (availW - pillW) * 0.44));
  const flareW = baseFlareW * (1 + beatBoost * 0.45);
  const flareHalfH = 5.5 + beatBoost * 3.5;
  const pulseFlare = Math.min(1, 0.72 + 0.22 * Math.sin(now / 110) + beatBoost * 0.35);
  const leftFlare = ctx.createLinearGradient(-pillW / 2 - flareW, 0, -pillW / 2, 0);
  leftFlare.addColorStop(0, 'rgba(255, 255, 255, 0)');
  leftFlare.addColorStop(1, pal.border);
  ctx.save();
  ctx.globalAlpha = alpha * pulseFlare * 0.95;
  if (!isChroma) {
    ctx.shadowColor = pal.glow;
    ctx.shadowBlur = 10 + beatBoost * 12;
  }
  ctx.fillStyle = leftFlare;
  ctx.beginPath();
  ctx.moveTo(-pillW / 2 - flareW, 0);
  ctx.lineTo(-pillW / 2 + 2, -flareHalfH);
  ctx.lineTo(-pillW / 2 + 2, flareHalfH);
  ctx.closePath();
  ctx.fill();

  const rightFlare = ctx.createLinearGradient(pillW / 2, 0, pillW / 2 + flareW, 0);
  rightFlare.addColorStop(0, pal.border);
  rightFlare.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = rightFlare;
  ctx.beginPath();
  ctx.moveTo(pillW / 2 + flareW, 0);
  ctx.lineTo(pillW / 2 - 2, -flareHalfH);
  ctx.lineTo(pillW / 2 - 2, flareHalfH);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Main banner body with dual neon edge glow
  ctx.save();
  if (!isChroma) {
    ctx.shadowColor = pal.glow;
    ctx.shadowBlur = 24 + beatBoost * 14;
  }
  drawRoundedRectPath(ctx, -pillW / 2, -pillH / 2, pillW, pillH, 13);
  ctx.fillStyle = pal.bgFill;
  ctx.fill();
  ctx.shadowBlur = 0;

  // Animated diagonal light sheen sweeping smoothly across banner
  ctx.save();
  drawRoundedRectPath(ctx, -pillW / 2, -pillH / 2, pillW, pillH, 13);
  ctx.clip();
  const sheenP = ((elapsed / 1050) % 1) * 1.65 - 0.32;
  const sheenX = -pillW / 2 + sheenP * pillW;
  const sheenGrad = ctx.createLinearGradient(sheenX - 36, -pillH / 2, sheenX + 36, pillH / 2);
  sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
  sheenGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.34)');
  sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sheenGrad;
  ctx.fillRect(-pillW / 2, -pillH / 2, pillW, pillH);
  ctx.restore();

  // Crisp double neon border
  drawRoundedRectPath(ctx, -pillW / 2, -pillH / 2, pillW, pillH, 13);
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  if (!isChroma) {
    drawRoundedRectPath(ctx, -pillW / 2 + 3, -pillH / 2 + 3, pillW - 6, pillH - 6, 10);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Kinetic character-by-character typewriter headline + glowing neon block cursor
  const typed = computeBannerTypewriterState(spectacle.bannerText, elapsed);
  const maxTextW = Math.max(80, pillW - 36);
  const fitScale = fullTextW > maxTextW ? maxTextW / fullTextW : 1;
  const renderedFullW = Math.min(fullTextW, maxTextW);
  const startX = -renderedFullW / 2;

  ctx.font = bannerFont;
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  if (!isChroma) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 7;
  }

  const typedRawW = ctx.measureText(typed.visibleText).width;
  const typedRenderedW = typedRawW * fitScale;
  if (fitScale < 1) {
    ctx.fillText(typed.visibleText, startX, 1, typedRenderedW);
  } else {
    ctx.fillText(typed.visibleText, startX, 1);
  }

  if (typed.showCursor) {
    const cursorX = Math.min(pillW / 2 - 14, startX + typedRenderedW + 4);
    const cursorW = 9;
    const cursorH = 22;
    ctx.save();
    ctx.fillStyle = pal.border;
    if (!isChroma) {
      ctx.shadowColor = pal.glow;
      ctx.shadowBlur = 12;
    }
    drawRoundedRectPath(ctx, cursorX, -cursorH / 2 + 0.5, cursorW, cursorH, 2.5);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  ctx.restore();
  return true;
}
