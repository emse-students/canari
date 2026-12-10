// @vitest-environment happy-dom
import { vi } from 'vitest';
import { Log } from '$lib/utils/Log';

/**
 * A GROUND POSTED FOR ONE SURFACE OUTLIVES IT (owner's Pixel 6a, 2026-11-26): a conversation's grey,
 * posted on a keyboard rise, stayed under the feed's white tab bar. The ground is re-read on each
 * change of the bottom surface and follows it; an unchanged colour is not sent again.
 */
vi.mock('./imeGround', async (importOriginal) => {
  const real = await importOriginal<typeof import('./imeGround')>();
  return {
    ...real,
    // happy-dom has no canvas: the engine's conversion is replaced by an rgb() reader.
    cssColorToHex: (css: string): string | null => {
      const m = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(css);
      if (!m || (m[4] !== undefined && Number(m[4]) !== 1)) return null;
      return `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
    },
  };
});

import {
  forgetPostedGroundForTest,
  syncNativeGround,
  syncNativeGroundAfterTransitions,
} from './nativeGround';

const GREY = 'rgb(240, 242, 245)';
const WHITE = 'rgb(255, 255, 255)';
const DARK = 'rgb(24, 25, 26)';

let setGround: ReturnType<typeof vi.fn>;

/** Puts `background` at the bottom edge: the element the bottom row's hit test returns. */
function bottomSurface(background: string): HTMLElement {
  document.body.innerHTML = '';
  const el = document.createElement('div');
  el.style.backgroundColor = background;
  document.body.appendChild(el);
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(el);
  return el;
}

beforeEach(() => {
  forgetPostedGroundForTest();
  setGround = vi.fn();
  (window as unknown as { canariTheme: unknown }).canariTheme = { setGround };
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (document as unknown as { getAnimations?: unknown }).getAnimations;
  delete (window as unknown as { canariTheme?: unknown }).canariTheme;
});

describe('syncNativeGround', () => {
  it("follows a route change from a conversation's grey to the feed's tab bar", () => {
    bottomSurface(GREY);
    syncNativeGround('keyboard-rise');
    bottomSurface(WHITE);
    syncNativeGround('navigation');
    expect(setGround.mock.calls).toEqual([['#f0f2f5'], ['#ffffff']]);
  });

  it('follows a theme switch on the same surface', () => {
    const bar = bottomSurface(WHITE);
    syncNativeGround('bottom-bar');
    bar.style.backgroundColor = DARK;
    syncNativeGround('theme');
    expect(setGround.mock.calls).toEqual([['#ffffff'], ['#18191a']]);
  });

  it('does not send a repeat of the colour last posted', () => {
    bottomSurface(WHITE);
    syncNativeGround('navigation');
    syncNativeGround('theme');
    syncNativeGround('bottom-bar');
    expect(setGround).toHaveBeenCalledTimes(1);
  });

  it('keeps the native ground when nothing at the bottom edge is opaque', () => {
    bottomSurface(WHITE);
    syncNativeGround('navigation');
    bottomSurface('rgba(0, 0, 0, 0)');
    syncNativeGround('navigation');
    expect(setGround.mock.calls).toEqual([['#ffffff']]);
  });

  it("waits for the theme's background crossfade before reading", async () => {
    const bar = bottomSurface(WHITE);
    syncNativeGround('navigation');
    // The switch started the bar's 180 ms crossfade: read now, it still computes the old white.
    let land!: () => void;
    const finished = new Promise<void>((resolve) => (land = resolve));
    (document as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [
      { transitionProperty: 'background-color', finished },
      { transitionProperty: 'opacity', finished: new Promise(() => {}) },
    ];
    syncNativeGroundAfterTransitions('theme');
    expect(setGround).toHaveBeenCalledTimes(1);
    bar.style.backgroundColor = DARK;
    land();
    await finished;
    await Promise.resolve();
    expect(setGround.mock.calls).toEqual([['#ffffff'], ['#18191a']]);
  });

  it('reads at once when no background transition runs', () => {
    bottomSurface(WHITE);
    (document as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [];
    syncNativeGroundAfterTransitions('theme');
    expect(setGround.mock.calls).toEqual([['#ffffff']]);
  });

  it('is a no-op without the Android bridge (browser, iOS)', () => {
    delete (window as unknown as { canariTheme?: unknown }).canariTheme;
    const hit = vi.spyOn(document, 'elementFromPoint');
    syncNativeGround('navigation');
    syncNativeGroundAfterTransitions('theme');
    expect(hit).not.toHaveBeenCalled();
  });
});

describe('a bottom edge nothing is painted at yet', () => {
  function visibility(state: 'hidden' | 'visible'): void {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  }

  afterEach(() => {
    delete (document as unknown as { visibilityState?: unknown }).visibilityState;
  });

  it('is no evidence about the ground: debug, no warning, and a re-read once visible', () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    visibility('hidden');
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(null);
    syncNativeGround('boot-gate');
    expect(warn).not.toHaveBeenCalled();
    expect(setGround).not.toHaveBeenCalled();

    vi.restoreAllMocks();
    bottomSurface(WHITE);
    visibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(setGround.mock.calls).toEqual([['#ffffff']]);
  });

  it('still warns when something is hit and nothing under it is opaque', () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    bottomSurface('rgba(0, 0, 0, 0)');
    syncNativeGround('navigation');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('reads again on the next frame while the visible document has no layout, then posts', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    visibility('visible');
    document.body.innerHTML = '';
    const hit = vi.spyOn(document, 'elementFromPoint').mockReturnValue(null);
    syncNativeGround('boot-gate');
    syncNativeGround('boot-gate');
    expect(frames).toHaveLength(1);
    frames.shift()!(0);
    expect(frames).toHaveLength(1);
    const el = document.createElement('div');
    el.style.backgroundColor = WHITE;
    document.body.appendChild(el);
    hit.mockReturnValue(el);
    frames.shift()!(0);
    expect(setGround.mock.calls).toEqual([['#ffffff']]);
    expect(frames).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('accuses a mounted layout that still hits nothing, and does not poll', () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0);
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    visibility('visible');
    document.body.innerHTML = '<div></div>';
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(null);
    syncNativeGround('navigation');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(raf).not.toHaveBeenCalled();
  });
});
