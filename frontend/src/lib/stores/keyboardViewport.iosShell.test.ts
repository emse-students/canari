// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getKeyboardViewport, initKeyboardViewport } from './keyboardViewport.svelte';
import { noteKeyboardAtRest } from './keyboardTransition';
import { Log } from '$lib/utils/Log';

/**
 * THE FRAME IS THE KEYBOARD'S ONE INSET, AS `initKeyboardViewport` WIRES IT IN THE iOS SHELL (iPhone 12,
 * `1.8.0-alpha.6`, 2026-11-24: `keyboard open 602px` for a 301 pt keyboard). The page reads the frame
 * alone, accuses a second inset once per change and only where it can judge one (never a rotation half
 * way, never a height change it did not settle), and never keeps a hand-off its frame did not spend.
 */
vi.mock('$lib/mls-client/mlsPlatform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/mlsPlatform')>()),
  detectRuntimeDeviceOs: () => 'ios',
}));

type Hooks = {
  canariImeTarget?: (v: unknown) => boolean;
  canariKeyboardFall?: (v: unknown) => boolean;
  canariKeyboardSettled?: (v: unknown) => boolean;
  __TAURI_INTERNALS__?: unknown;
};
const hooks = () => window as unknown as Hooks;

/** iPhone 12 portrait: an 844 pt frame, 47 kept out of the layout viewport at the top. */
const FRAME = 844;
const TOP = 47;
const KEYBOARD = 301;

type Viewport = EventTarget & { width: number; height: number; offsetTop: number; scale: number };

describe('the iOS shell keyboard: one inset, one report per change', () => {
  let teardown: () => void;
  let vv: Viewport;
  let warn: ReturnType<typeof vi.spyOn>;

  /** Sets both viewports and dispatches the WebView's resize. */
  const windowIs = (layout: { w: number; h: number }, visual = layout) => {
    vi.stubGlobal('innerWidth', layout.w);
    vi.stubGlobal('innerHeight', layout.h);
    vv.width = visual.w;
    vv.height = visual.h;
    window.dispatchEvent(new Event('resize'));
  };
  const warned = (text: string) =>
    warn.mock.calls.filter((c: unknown[]) => String(c[1]).includes(text)).length;

  /** A rise as the shell makes it: the hand-off, the frame, the settle. */
  const rise = (px = KEYBOARD) => {
    expect(hooks().canariImeTarget?.(px)).toBe(true);
    windowIs({ w: 390, h: FRAME - TOP - px });
    expect(hooks().canariKeyboardSettled?.(FRAME - px)).toBe(true);
  };

  beforeEach(() => {
    hooks().__TAURI_INTERNALS__ = {};
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', FRAME - TOP);
    vv = Object.assign(new EventTarget(), {
      width: 390,
      height: FRAME - TOP,
      offsetTop: 0,
      scale: 1,
    });
    vi.stubGlobal('visualViewport', vv);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    warn = vi.spyOn(Log, 'w');
    teardown = initKeyboardViewport({ afterLayout: (_targets, start) => (start(), () => {}) });
    noteKeyboardAtRest('test start');
    // A settle with no keyboard: the reference the layout is compared with.
    expect(hooks().canariKeyboardSettled?.(FRAME)).toBe(true);
  });

  afterEach(() => {
    teardown();
    delete hooks().__TAURI_INTERNALS__;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reads a rise once, and reports nothing', () => {
    rise();
    expect(getKeyboardViewport().keyboardHeight).toBe(KEYBOARD);
    expect(warn).not.toHaveBeenCalled();
  });

  it('reports a second inset in the visual viewport once per change, never following it', () => {
    rise();
    const layout = { w: 390, h: FRAME - TOP - KEYBOARD };
    windowIs(layout, { w: 390, h: layout.h - KEYBOARD });
    windowIs(layout, { w: 390, h: layout.h - KEYBOARD });
    expect(warned('a second keyboard inset')).toBe(1);
    expect(getKeyboardViewport().keyboardHeight).toBe(KEYBOARD);
    const info = vi.spyOn(Log, 'i');
    windowIs(layout);
    expect(info.mock.calls.filter((c) => String(c[1]).includes('is gone')).length).toBe(1);
    windowIs(layout, { w: 390, h: layout.h - 100 });
    expect(warned('a second keyboard inset')).toBe(2);
  });

  it('accuses a layout viewport that gave up more than the frame (the 602 reading), once', () => {
    hooks().canariImeTarget?.(KEYBOARD);
    // WebKit's inset in the layout viewport too: 195 where the frame leaves 496.
    windowIs({ w: 390, h: FRAME - TOP - 2 * KEYBOARD });
    hooks().canariKeyboardSettled?.(FRAME - KEYBOARD);
    hooks().canariKeyboardSettled?.(FRAME - KEYBOARD);
    expect(warned("the layout viewport left the shell's frame")).toBe(1);
  });

  it('logs nothing on a rotation with the keyboard up, half-way or settled', () => {
    rise();
    // Half-way: the layout still portrait, the visual viewport already landscape.
    windowIs({ w: 390, h: FRAME - TOP - KEYBOARD }, { w: 844, h: 390 - 200 });
    // Settled landscape, with a landscape keyboard and its own frame.
    windowIs({ w: 844, h: 390 - 200 });
    hooks().canariKeyboardSettled?.(390 - 200);
    expect(warn).not.toHaveBeenCalled();
  });

  it('logs nothing for a height change after the rise (the predictive bar), mid-animation included', () => {
    rise();
    windowIs({ w: 390, h: FRAME - TOP - KEYBOARD - 30 }); // the frame animating
    windowIs({ w: 390, h: FRAME - TOP - KEYBOARD - 44 });
    hooks().canariKeyboardSettled?.(FRAME - KEYBOARD - 44);
    expect(warn).not.toHaveBeenCalled();
    expect(getKeyboardViewport().keyboardHeight).toBe(KEYBOARD + 44);
  });

  it('a fall withdraws a hand-off the page never saw land (a focus and a blur in one resize)', () => {
    hooks().canariImeTarget?.(KEYBOARD);
    expect(getKeyboardViewport().isOpen).toBe(true);
    // The frame shrank and grew back before the page read it: no resize ever showed it short.
    hooks().canariKeyboardFall?.({ durationMs: 250, curve: 7, fromPx: KEYBOARD });
    windowIs({ w: 390, h: FRAME - TOP });
    expect(getKeyboardViewport().isOpen).toBe(false);
  });

  it("the shell's 0 on a fall withdraws it as well", () => {
    hooks().canariImeTarget?.(KEYBOARD);
    hooks().canariImeTarget?.(0);
    expect(getKeyboardViewport().isOpen).toBe(false);
  });

  it('a settle drops a hand-off still held, loudly, and the page is full height again', () => {
    hooks().canariImeTarget?.(KEYBOARD);
    expect(hooks().canariKeyboardSettled?.(FRAME)).toBe(true);
    expect(warned('outlived its frame')).toBe(1);
    expect(getKeyboardViewport().isOpen).toBe(false);
  });
});
