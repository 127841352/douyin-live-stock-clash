import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  CachedTextMeasurer,
  DEFAULT_GLOW_ATLAS_MAX_ENTRIES,
  DEFAULT_TEXT_CACHE_MAX_ENTRIES,
  GlowSpriteAtlas,
  computeAdaptiveCanvasDpr,
  isDocumentHidden,
  type GlowSpriteSurface,
} from './canvasPerfKit';
import {
  OffscreenAmbientLayer,
  isOffscreenAmbientWorkerActive,
} from './OffscreenAmbientLayer';
import { buildStageQueryString, parseStageUrlOptions } from './formatters';
import { createStageAmbientWorkerController } from './stageAmbientWorker';

function createMockGlowSurfaceFactory() {
  let createdCount = 0;
  const createSurface = (size: number): GlowSpriteSurface => {
    createdCount += 1;
    const stops: Array<[number, string]> = [];
    const mockCtx = {
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      fillStyle: '' as string | CanvasGradient,
      globalAlpha: 1,
      createRadialGradient: vi.fn(() => ({
        addColorStop: (offset: number, color: string) => {
          stops.push([offset, color]);
        },
      })),
    };
    return {
      width: size,
      height: size,
      getContext: vi.fn(() => mockCtx),
      __stops: stops,
    } as unknown as GlowSpriteSurface;
  };
  return { createSurface, getCreatedCount: () => createdCount };
}

describe('computeAdaptiveCanvasDpr', () => {
  it('reduces Retina /studio preview backing buffer to dpr=1 for 75% pixel savings', () => {
    const studioDpr = computeAdaptiveCanvasDpr({
      obs: false,
      devicePixelRatio: 2,
      stageScale: 0.38,
      studioPreview: true,
    });
    expect(studioDpr).toBe(1);

    const naiveRetinaPixels = 1080 * 2 * (1920 * 2);
    const adaptiveStudioPixels = 1080 * studioDpr * (1920 * studioDpr);
    const pixelSavings = 1 - adaptiveStudioPixels / naiveRetinaPixels;
    expect(pixelSavings).toBe(0.75);

    // Fallback studioPreview scale without explicit stageScale also resolves to 1
    expect(
      computeAdaptiveCanvasDpr({
        obs: false,
        devicePixelRatio: 2,
        studioPreview: true,
      })
    ).toBe(1);
  });

  it('keeps full-screen Retina /stage sharp at dpr=2 and medium scale at dpr=1.5', () => {
    expect(
      computeAdaptiveCanvasDpr({
        obs: false,
        devicePixelRatio: 2,
        stageScale: 1.0,
      })
    ).toBe(2);

    expect(
      computeAdaptiveCanvasDpr({
        obs: false,
        devicePixelRatio: 2,
        stageScale: 0.85,
      })
    ).toBe(2);

    expect(
      computeAdaptiveCanvasDpr({
        obs: false,
        devicePixelRatio: 2,
        stageScale: 0.65,
      })
    ).toBe(1.5);
  });

  it('always locks OBS capture to dpr=1 and handles edge inputs safely', () => {
    expect(
      computeAdaptiveCanvasDpr({
        obs: true,
        devicePixelRatio: 2,
        stageScale: 1.0,
      })
    ).toBe(1);

    expect(
      computeAdaptiveCanvasDpr({
        obs: false,
        devicePixelRatio: 1,
        stageScale: 1.0,
      })
    ).toBe(1);

    expect(
      computeAdaptiveCanvasDpr({
        obs: false,
        devicePixelRatio: Number.NaN,
        stageScale: -1,
      })
    ).toBe(1);
  });

  it('honors explicit hd=2 supersampling override (even with obs=true & scaled viewports) and hd=1 lock', () => {
    expect(
      computeAdaptiveCanvasDpr({
        obs: true,
        devicePixelRatio: 1,
        stageScale: 0.5,
        hd: 2,
      })
    ).toBe(2);

    expect(
      computeAdaptiveCanvasDpr({
        obs: false,
        devicePixelRatio: 2,
        stageScale: 0.38,
        studioPreview: true,
        hd: 2,
      })
    ).toBe(2);

    expect(
      computeAdaptiveCanvasDpr({
        obs: false,
        devicePixelRatio: 2,
        stageScale: 1.0,
        hd: 1,
      })
    ).toBe(1);

    // URL query round-trip preserves hd=2 and hd=1 while omitting hd when absent
    const defaultParsed = parseStageUrlOptions('?layout=vertical&bg=dark&obs=1');
    expect(defaultParsed.hd).toBeUndefined();
    expect(buildStageQueryString(defaultParsed)).not.toContain('hd=');

    const hd2Parsed = parseStageUrlOptions('?layout=vertical&bg=dark&obs=1&hd=2');
    expect(hd2Parsed.hd).toBe(2);
    expect(buildStageQueryString(hd2Parsed)).toContain('hd=2');

    const hd1Parsed = parseStageUrlOptions('?layout=vertical&bg=dark&hd=1');
    expect(hd1Parsed.hd).toBe(1);
    expect(buildStageQueryString(hd1Parsed)).toContain('hd=1');

    const invalidHdParsed = parseStageUrlOptions('?hd=3');
    expect(invalidHdParsed.hd).toBeUndefined();
  });
});

describe('CachedTextMeasurer', () => {
  it('achieves >95% cache hit rate on repeated 60fps avatar and price labels', () => {
    const measurer = new CachedTextMeasurer();
    const rawMeasure = vi.fn((txt: string) => ({ width: txt.length * 8.5 }));
    const ctx = {
      font: '900 13px "PingFang SC", sans-serif',
      measureText: rawMeasure,
    };

    const labels = [
      ...Array.from({ length: 48 }, (_, i) => `盘手_${i + 1}`),
      ...Array.from({ length: 12 }, (_, i) => `10${i}.25`),
    ];

    // Simulate 60 consecutive animation frames measuring all 60 labels each frame
    for (let frame = 0; frame < 60; frame++) {
      for (const label of labels) {
        const w = measurer.measure(ctx, label);
        expect(w).toBeCloseTo(label.length * 8.5, 5);
      }
    }

    const stats = measurer.getStats();
    expect(rawMeasure).toHaveBeenCalledTimes(labels.length);
    expect(stats.misses).toBe(labels.length);
    expect(stats.hits).toBe(labels.length * 59);
    expect(stats.hitRate).toBeGreaterThan(0.95);
    expect(stats.size).toBe(labels.length);
  });

  it('isolates cached widths by font string', () => {
    const measurer = new CachedTextMeasurer();
    const ctx = {
      font: '900 12px "Inter", monospace',
      measureText: vi.fn((txt: string) => ({
        width: ctx.font.includes('16px') ? txt.length * 11 : txt.length * 7,
      })),
    };

    const w12 = measurer.measure(ctx, '104.50');
    ctx.font = '900 16px "Inter", monospace';
    const w16 = measurer.measure(ctx, '104.50');

    expect(w12).toBe(6 * 7);
    expect(w16).toBe(6 * 11);
    expect(measurer.getStats().size).toBe(2);
    expect(measurer.getStats().misses).toBe(2);
  });

  it('enforces strict 512-entry LRU capacity and preserves recently accessed hot keys', () => {
    const measurer = new CachedTextMeasurer();
    expect(measurer.getStats().maxEntries).toBe(DEFAULT_TEXT_CACHE_MAX_ENTRIES);
    expect(DEFAULT_TEXT_CACHE_MAX_ENTRIES).toBe(512);

    const rawMeasure = vi.fn((txt: string) => ({ width: txt.length * 9 }));
    const ctx = { font: '900 13px sans-serif', measureText: rawMeasure };

    // Fill all 512 slots
    for (let i = 0; i < 512; i++) {
      measurer.measure(ctx, `label_${i}`);
    }
    expect(measurer.getStats().size).toBe(512);
    expect(rawMeasure).toHaveBeenCalledTimes(512);

    // Touch label_0 so it moves to MRU tail, leaving label_1 as oldest LRU entry
    measurer.measure(ctx, 'label_0');
    expect(rawMeasure).toHaveBeenCalledTimes(512);

    // Insert 100 more unique keys -> size remains strictly 512
    for (let i = 512; i < 612; i++) {
      measurer.measure(ctx, `label_${i}`);
    }
    expect(measurer.getStats().size).toBe(512);

    // label_0 must still be cached (0 new measureText calls)
    const callsBeforeHotCheck = rawMeasure.mock.calls.length;
    measurer.measure(ctx, 'label_0');
    expect(rawMeasure.mock.calls.length).toBe(callsBeforeHotCheck);

    // label_1 was evicted (1 new measureText call)
    measurer.measure(ctx, 'label_1');
    expect(rawMeasure.mock.calls.length).toBe(callsBeforeHotCheck + 1);

    measurer.dispose();
    expect(measurer.getStats().size).toBe(0);
  });
});

describe('GlowSpriteAtlas', () => {
  it('caches glow orb sprites by normalized color, enforces LRU bound, and disposes cleanly', () => {
    const factory = createMockGlowSurfaceFactory();
    const atlas = new GlowSpriteAtlas({
      maxEntries: 3,
      createSurface: factory.createSurface,
    });

    const drawImage = vi.fn();
    const ctx = { globalAlpha: 0.8, drawImage };

    expect(atlas.drawGlowOrb(ctx, 100, 50, 12, '#ff3b4e', 0.5)).toBe(true);
    expect(ctx.globalAlpha).toBe(0.8); // Restores globalAlpha cleanly
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(drawImage.mock.calls[0].slice(1)).toEqual([88, 38, 24, 24]);

    // Same color in uppercase hits cache (0 new sprites created)
    expect(atlas.drawGlowOrb(ctx, 200, 80, 10, '#FF3B4E', 1)).toBe(true);
    expect(atlas.getStats()).toEqual({
      cachedSprites: 1,
      hits: 1,
      misses: 1,
      maxEntries: 3,
    });
    expect(factory.getCreatedCount()).toBe(1);

    // Fill to maxEntries=3 then add a 4th color -> LRU eviction caps cachedSprites at 3
    atlas.drawGlowOrb(ctx, 10, 10, 8, '#FFD166', 0.9);
    atlas.drawGlowOrb(ctx, 20, 20, 8, '#00D084', 0.9);
    atlas.drawGlowOrb(ctx, 30, 30, 8, '#38BDF8', 0.9);
    expect(atlas.getStats().cachedSprites).toBe(3);

    atlas.dispose();
    expect(atlas.getStats().cachedSprites).toBe(0);
  });

  it('defaults to 64-entry LRU capacity and gracefully falls back in headless Node without throwing', () => {
    const atlas = new GlowSpriteAtlas();
    expect(atlas.getStats().maxEntries).toBe(DEFAULT_GLOW_ATLAS_MAX_ENTRIES);
    expect(DEFAULT_GLOW_ATLAS_MAX_ENTRIES).toBe(64);

    const drawImage = vi.fn();
    const ctx = { globalAlpha: 1, drawImage };

    // In headless Node (no OffscreenCanvas / document), returns false cleanly with zero throws
    const drawn = atlas.drawGlowOrb(ctx, 40, 40, 16, '#FF3B4E', 0.75);
    expect(drawn).toBe(false);
    expect(drawImage).not.toHaveBeenCalled();
    expect(atlas.getStats().cachedSprites).toBe(0);
    expect(ctx.globalAlpha).toBe(1);
  });
});

describe('isDocumentHidden & OffscreenAmbientLayer / Worker Protocol', () => {
  it('safely detects hidden document state', () => {
    expect(isDocumentHidden()).toBe(false);
    const originalDoc = globalThis.document;
    try {
      Object.defineProperty(globalThis, 'document', {
        value: { hidden: true },
        configurable: true,
      });
      expect(isDocumentHidden()).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'document', {
        value: originalDoc,
        configurable: true,
      });
    }
  });

  it('OffscreenAmbientLayer renders null in chroma and OBS modes and reports inactive when headless', () => {
    expect(isOffscreenAmbientWorkerActive()).toBe(false);

    const chromaHtml = renderToStaticMarkup(
      createElement(OffscreenAmbientLayer, { bg: 'chroma', obs: false })
    );
    expect(chromaHtml).toBe('');

    const obsHtml = renderToStaticMarkup(
      createElement(OffscreenAmbientLayer, { bg: 'dark', obs: true })
    );
    expect(obsHtml).toBe('');

    const darkHtml = renderToStaticMarkup(
      createElement(OffscreenAmbientLayer, { bg: 'dark', obs: false })
    );
    expect(darkHtml).toContain('z-[2]');
  });

  it('worker controller pauses rAF on VISIBILITY hidden=true, resumes on visible, and cleans up on DISPOSE', () => {
    let nextRafId = 1;
    const rafCallbacks = new Map<number, (time: number) => void>();
    const scope = {
      onmessage: null,
      requestAnimationFrame: vi.fn((cb: (time: number) => void) => {
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      }),
      cancelAnimationFrame: vi.fn((id: number) => {
        rafCallbacks.delete(id);
      }),
      setTimeout,
      clearTimeout,
    };

    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      drawImage: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
    };
    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => mockCtx),
    } as unknown as OffscreenCanvas;

    const controller = createStageAmbientWorkerController(scope);
    controller.handleMessage({
      type: 'INIT',
      canvas: mockCanvas,
      width: 1080,
      height: 1920,
      dpr: 1,
    });
    expect(controller.isRunning()).toBe(true);
    expect(mockCanvas.width).toBe(1080);
    expect(mockCanvas.height).toBe(1920);

    // Feed a strong beat pulse and step one rAF frame
    controller.handleMessage({
      type: 'PULSE',
      beat: 0.72,
      energy: 0.8,
      theme: 'BULL_FEVER',
      direction: 'UP',
      paused: false,
    });
    const firstFrame = Array.from(rafCallbacks.values())[0];
    rafCallbacks.clear();
    firstFrame?.(1000);
    expect(mockCtx.clearRect).toHaveBeenCalledWith(0, 0, 1080, 1920);

    // Resize updates backing buffer
    controller.handleMessage({ type: 'RESIZE', width: 1080, height: 1920, dpr: 1.5 });
    expect(mockCanvas.width).toBe(1620);
    expect(mockCanvas.height).toBe(2880);

    // Hidden tab pauses the worker rAF loop immediately
    controller.handleMessage({ type: 'VISIBILITY', hidden: true });
    expect(controller.isHidden()).toBe(true);
    expect(controller.isRunning()).toBe(false);
    expect(scope.cancelAnimationFrame).toHaveBeenCalled();

    // Returning to visible resumes cleanly
    controller.handleMessage({ type: 'VISIBILITY', hidden: false });
    expect(controller.isHidden()).toBe(false);
    expect(controller.isRunning()).toBe(true);

    // Dispose terminates loop permanently
    controller.handleMessage({ type: 'DISPOSE' });
    expect(controller.isDisposed()).toBe(true);
    expect(controller.isRunning()).toBe(false);
  });
});
