// @vitest-environment happy-dom
import {
  computeSnapshot,
  hasVirtualKeyboard,
  isDoubleReport,
  isSettledWindow,
  keyboardFreeViewportHeight,
  keyboardInsetBottom,
  keyboardMoved,
  keyboardCovers,
  keyboardRevealOnUpdate,
  keyboardSafeAreaBottomOverride,
  overlaySettledAroundFocus,
  pinSafeAreaBottom,
  revealBehavior,
  scrollFocusedFieldIntoView,
  pageRevealsField,
  readShellFrame,
  settledFrameMismatch,
  shiftedPageBox,
  strayInsetJudged,
  type ViewportMeasurement,
} from './keyboardViewport.svelte';
import { readFileSync } from 'node:fs';

describe('hasVirtualKeyboard', () => {
  it('is false on desktop, where a shorter window is a resize and not a keyboard', () => {
    for (const os of ['windows', 'macos', 'linux']) expect(hasVirtualKeyboard(os)).toBe(false);
  });

  it('is true on phones and tablets', () => {
    for (const os of ['android', 'ios']) expect(hasVirtualKeyboard(os)).toBe(true);
  });
});

const IOS_THRESHOLD = 100;
const baseline = 800;

/** Builds a measurement with sensible defaults (at-rest, no keyboard, no zoom). */
function measure(overrides: Partial<ViewportMeasurement> = {}): ViewportMeasurement {
  return { winH: baseline, vvHeight: baseline, offsetTop: 0, scale: 1, ...overrides };
}

describe('computeSnapshot', () => {
  it('reports closed at rest', () => {
    const snap = computeSnapshot(measure(), baseline, IOS_THRESHOLD);
    expect(snap.isOpen).toBe(false);
    expect(snap.zoomed).toBe(false);
    expect(snap.viewportHeight).toBe(baseline);
    expect(snap.insetBottom).toBe(0);
  });

  it('detects an open keyboard when the visual viewport shrinks (adjustResize)', () => {
    // winH also shrank: adjustResize resized the layout viewport.
    const snap = computeSnapshot(measure({ winH: 480, vvHeight: 480 }), baseline, IOS_THRESHOLD);
    expect(snap.isOpen).toBe(true);
    expect(snap.zoomed).toBe(false);
    expect(snap.viewportHeight).toBe(480);
    // Layout shrank -> fixed UI needs no extra lift.
    expect(snap.layoutInsetBottom).toBe(0);
  });

  it('leaves no band below the shell once the native layer resizes (iOS keyboard)', () => {
    // THE GEOMETRY THAT WAS WRONG ON iOS, and the one property that separates the two worlds.
    // WKWebView is not resized for the keyboard on its own: `winH` stays full while only the
    // visual viewport shrinks, so the shell gets pinned to 480 inside a document still 800 tall
    // and a keyboard-tall empty band opens below it - which WebKit then scrolls onto when it
    // reveals the focused field. Both worlds report `layoutInsetBottom: 0`, so that field cannot
    // tell them apart; what can is whether the shell height IS the layout viewport.
    const withoutNativeResize = computeSnapshot(
      measure({ vvHeight: 480 }),
      baseline,
      IOS_THRESHOLD
    );
    expect(withoutNativeResize.isOpen).toBe(true);
    expect(withoutNativeResize.viewportHeight).toBeLessThan(800); // shell 480, document 800

    // With canari_ios.mm's CanariApplyKeyboardLayout shrinking the WebView, the layout viewport
    // itself moves, so the two agree and the band cannot exist.
    const withNativeResize = computeSnapshot(
      measure({ winH: 480, vvHeight: 480 }),
      baseline,
      IOS_THRESHOLD
    );
    expect(withNativeResize.viewportHeight).toBe(480);
    expect(withNativeResize.insetBottom).toBe(0);
    expect(withNativeResize.layoutInsetBottom).toBe(0);
  });

  it('carries the pan offset through when the page is panned (adjustPan)', () => {
    // winH stays full, only the visual viewport shrinks and is offset (iOS adjustPan).
    const snap = computeSnapshot(
      measure({ vvHeight: 480, offsetTop: 40 }),
      baseline,
      IOS_THRESHOLD
    );
    expect(snap.isOpen).toBe(true);
    expect(snap.insetBottom).toBe(280); // 800 - 480 - 40
    expect(snap.offsetTop).toBe(40);
  });

  it('root-cause guard: a pinch-zoom (scale > 1) is NOT a keyboard', () => {
    // Same shrink as a keyboard, but the user zoomed in. Must stay closed + full height.
    const snap = computeSnapshot(
      measure({ vvHeight: 480, offsetTop: 120, scale: 2.3 }),
      baseline,
      IOS_THRESHOLD
    );
    expect(snap.zoomed).toBe(true);
    expect(snap.isOpen).toBe(false);
    // Shell height is left at the baseline (never collapsed onto the zoomed viewport).
    expect(snap.viewportHeight).toBe(baseline);
    expect(snap.offsetTop).toBe(0);
    expect(snap.insetBottom).toBe(0);
    expect(snap.layoutInsetBottom).toBe(0);
  });

  it('treats a scale barely above 1 as at rest, not zoomed', () => {
    const snap = computeSnapshot(measure({ scale: 1.005 }), baseline, IOS_THRESHOLD);
    expect(snap.zoomed).toBe(false);
  });
});

describe("readShellFrame - the iOS shell frame is the keyboard's one inset (iPhone 12, 2026-11-24)", () => {
  // The sitting's numbers: a 797 CSS px keyboard-free layout, a 301 pt keyboard, the frame 496 tall.
  const shellBaseline = 797;
  const keyboard = 301;
  const framed = shellBaseline - keyboard;

  it('reads the keyboard once when WebKit adds its own inset under the shrunk frame', () => {
    // WebKit measured the keyboard against a frame still on its way (overlap 200, not 301): the
    // visual viewport stands 200 below the layout, a shape the double report does not absorb.
    const stray = 200;
    const twice = measure({ winH: framed, vvHeight: framed - stray });
    expect(computeSnapshot(twice, shellBaseline, IOS_THRESHOLD).keyboardHeight).toBe(
      keyboard + stray
    );
    const { measurement, strayInsetPx } = readShellFrame(twice);
    expect(strayInsetPx).toBe(stray);
    const snap = computeSnapshot(measurement, shellBaseline, IOS_THRESHOLD);
    expect(snap.keyboardHeight).toBe(keyboard);
    expect(snap.shellHeight).toBe(framed);
    expect(snap.viewportHeight).toBe(framed);
    expect(keyboardInsetBottom(measurement, shellBaseline)).toBe(0);
  });

  it('reads the exact double (layout 496, visual 195) as 301 too, and reports the 301 it refused', () => {
    // The raw path absorbs this one shape as a double report; the frame reading needs no shape.
    const doubled = measure({ winH: framed, vvHeight: framed - keyboard });
    expect(computeSnapshot(doubled, shellBaseline, IOS_THRESHOLD).keyboardHeight).toBe(keyboard);
    const { measurement, strayInsetPx } = readShellFrame(doubled);
    expect(strayInsetPx).toBe(keyboard);
    expect(computeSnapshot(measurement, shellBaseline, IOS_THRESHOLD).keyboardHeight).toBe(
      keyboard
    );
  });

  it('reads the frame unchanged when the shell is alone', () => {
    const alone = measure({ winH: framed, vvHeight: framed - 0.4 });
    const { measurement, strayInsetPx } = readShellFrame(alone);
    expect(strayInsetPx).toBe(0);
    expect(computeSnapshot(measurement, shellBaseline, IOS_THRESHOLD).keyboardHeight).toBe(
      keyboard
    );
  });

  it("does not open a keyboard from WebKit's inset on a full-height frame", () => {
    // The rise's first moment: WebKit insets before the shell has set the frame.
    const { measurement, strayInsetPx } = readShellFrame(
      measure({ winH: shellBaseline, vvHeight: framed, offsetTop: 12 })
    );
    expect(strayInsetPx).toBe(keyboard);
    expect(measurement.offsetTop).toBe(0);
    expect(computeSnapshot(measurement, shellBaseline, IOS_THRESHOLD).isOpen).toBe(false);
  });

  it('leaves a pinch-zoom as measured, so the snapshot still bails out on it', () => {
    const zoomed = measure({ vvHeight: 400, scale: 2 });
    expect(readShellFrame(zoomed)).toEqual({ measurement: zoomed, strayInsetPx: 0 });
    expect(computeSnapshot(zoomed, shellBaseline, IOS_THRESHOLD).zoomed).toBe(true);
  });
});

describe('strayInsetJudged - a second inset is judged only on a settled width, with a keyboard in play', () => {
  const reading = (o: Partial<{ winW: number; vvWidth: number }> = {}) => ({
    winW: 390,
    vvWidth: 390,
    winH: 496,
    vvHeight: 195,
    offsetTop: 0,
    scale: 1,
    ...o,
  });

  it('judges a reading whose widths agree while a keyboard is in play', () => {
    expect(strayInsetJudged(reading(), true)).toBe(true);
  });

  it('never judges a rotation half-way (layout 390 wide, visual 844)', () => {
    expect(strayInsetJudged(reading({ vvWidth: 844 }), true)).toBe(false);
  });

  it('never judges with no keyboard in play', () => {
    expect(strayInsetJudged(reading(), false)).toBe(false);
  });
});

describe("settledFrameMismatch - the layout viewport against the shell's settled frame", () => {
  // iPhone 12 portrait: the frame 844 with the layout 797 (47 kept out at the top), a 301 pt keyboard.
  const free = { width: 390, framePt: 844, layoutPx: 797 };

  it('cannot judge without a reference, or across a rotation', () => {
    expect(settledFrameMismatch(null, free)).toBeNull();
    expect(
      settledFrameMismatch(free, { width: 844, framePt: 390 - 301, layoutPx: 390 - 301 })
    ).toBeNull();
  });

  it('is 0 when the layout moved exactly as the frame (a rise, a height change, a fall)', () => {
    const risen = { width: 390, framePt: 543, layoutPx: 496 };
    expect(settledFrameMismatch(free, risen)).toBe(0);
    expect(settledFrameMismatch(risen, { width: 390, framePt: 456, layoutPx: 409.4 })).toBe(0);
    expect(settledFrameMismatch(risen, free)).toBe(0);
  });

  it('names the 301 the layout viewport gave up beyond the frame (the 602 reading)', () => {
    expect(settledFrameMismatch(free, { width: 390, framePt: 543, layoutPx: 195 })).toBe(301);
  });
});

describe('computeSnapshot - keyboardHeight', () => {
  it('is what the keyboard took from the baseline, on every platform shape', () => {
    // The app shrinks the layout viewport too (iOS native, Android padding)...
    expect(
      computeSnapshot(measure({ winH: 464, vvHeight: 464 }), baseline, IOS_THRESHOLD).keyboardHeight
    ).toBe(336);
    // ...a phone browser only the visual one.
    expect(
      computeSnapshot(measure({ vvHeight: 464 }), baseline, IOS_THRESHOLD).keyboardHeight
    ).toBe(336);
  });

  it('is zero while closed (a URL bar sliding is not a keyboard) and while zoomed', () => {
    expect(
      computeSnapshot(measure({ vvHeight: 744 }), baseline, IOS_THRESHOLD).keyboardHeight
    ).toBe(0);
    expect(
      computeSnapshot(measure({ vvHeight: 400, scale: 2 }), baseline, IOS_THRESHOLD).keyboardHeight
    ).toBe(0);
  });
});

describe('computeSnapshot - the Android double report (Mi 9T, 2026-10-02 and 2026-10-13)', () => {
  const ANDROID_THRESHOLD = 160;
  const androidBaseline = 945;

  it('reads a visual viewport that counts the keyboard again as the layout viewport', () => {
    // 945 - 357 = 588: the layout already gave up the keyboard's room; the visual viewport then
    // read 230 = 588 - 358 for 60-100 ms. Trusted, it pinned the shell at 230 and the composer
    // jumped 358 px up and back.
    const snap = computeSnapshot(
      { winH: 588, vvHeight: 230, offsetTop: 0, scale: 1 },
      androidBaseline,
      ANDROID_THRESHOLD
    );
    expect(snap.isOpen).toBe(true);
    expect(snap.viewportHeight).toBe(588);
    expect(snap.insetBottom).toBe(0);
    expect(snap.layoutInsetBottom).toBe(0);
    expect(snap.keyboardHeight).toBe(357);
  });

  it('gives the same snapshot before and during the double report', () => {
    const settled = computeSnapshot(
      { winH: 588, vvHeight: 588, offsetTop: 0, scale: 1 },
      androidBaseline,
      ANDROID_THRESHOLD
    );
    const doubled = computeSnapshot(
      { winH: 588, vvHeight: 230, offsetTop: 0, scale: 1 },
      androidBaseline,
      ANDROID_THRESHOLD
    );
    expect(doubled).toEqual(settled);
  });

  it('leaves a pan alone: the layout did not shrink, so a short visual viewport is real', () => {
    const snap = computeSnapshot(
      { winH: androidBaseline, vvHeight: 588, offsetTop: 0, scale: 1 },
      androidBaseline,
      ANDROID_THRESHOLD
    );
    expect(snap.viewportHeight).toBe(588);
    expect(snap.insetBottom).toBe(357);
  });

  /**
   * Replays one rise, event by event, and returns the distinct shell heights it would pin, to the
   * whole CSS px (the settled visual viewport reads 587.9 against a layout of 588).
   */
  function shellHeights(rise: Array<[winH: number, vvHeight: number]>): number[] {
    const heights = rise.map(
      ([winH, vvHeight]) =>
        computeSnapshot(
          { winH, vvHeight, offsetTop: 0, scale: 1 },
          androidBaseline,
          ANDROID_THRESHOLD
        ).viewportHeight
    );
    return [...new Set(heights.map((h) => Math.round(h)))];
  }

  it('absorbs the double report of the system keyboard as read on the bench (LatinIME, 2026-10-13)', () => {
    // checkW-mi9t.json, rises 1-4: rest 945 / 945.5, one frame 588 / 230.3, settled 588 / 587.9.
    expect(
      shellHeights([
        [945, 945.5],
        [588, 230.3],
        [588, 587.9],
      ])
    ).toEqual([946, 588]);
  });

  it('absorbs the double report of a 90 px keyboard, which the old 160 px gate let through', () => {
    // The bench's ADB keyboard: the layout gives up 90, the visual viewport reads 90 below it.
    // Trusted, the shell went to 765 for one frame and the composer drew at 702 before 792.
    const doubled = computeSnapshot(
      { winH: 855, vvHeight: 765, offsetTop: 0, scale: 1 },
      androidBaseline,
      ANDROID_THRESHOLD
    );
    const settled = computeSnapshot(
      { winH: 855, vvHeight: 855, offsetTop: 0, scale: 1 },
      androidBaseline,
      ANDROID_THRESHOLD
    );
    expect(doubled).toEqual(settled);
    expect(
      shellHeights([
        [945, 945],
        [855, 765],
        [855, 855],
      ])
    ).toEqual([945, 855]);
  });

  it('recognises the double report at every keyboard height, with no size in the decision', () => {
    for (const keyboard of [40, 90, 159, 160, 161, 250, 357, 450]) {
      const winH = androidBaseline - keyboard;
      expect(
        isDoubleReport({ winH, vvHeight: winH - keyboard, offsetTop: 0, scale: 1 }, androidBaseline)
      ).toBe(true);
      // The same frame with its device-pixel rounding (0.4 CSS px on the Mi 9T) still is one.
      expect(
        isDoubleReport(
          { winH, vvHeight: winH - keyboard - 0.7, offsetTop: 0, scale: 1 },
          androidBaseline
        )
      ).toBe(true);
      // And the settled frame never is.
      expect(
        isDoubleReport({ winH, vvHeight: winH, offsetTop: 0, scale: 1 }, androidBaseline)
      ).toBe(false);
    }
  });

  it('trusts a visual viewport that moves first, before the layout gives anything up', () => {
    // The other order seen on the bench: `innerHeight` still 945 while the visual viewport already
    // reads 855. Nothing was given up, so nothing can have been counted twice.
    expect(
      isDoubleReport({ winH: 945, vvHeight: 855, offsetTop: 0, scale: 1 }, androidBaseline)
    ).toBe(false);
  });

  it('trusts a keyboard over a layout that is short for another reason (a URL bar)', () => {
    // A phone browser: the bar slid in (layout 56 short) and a 300 px keyboard covers the visual
    // viewport only. Below the layout is the keyboard, above it the bar: not the same height.
    const snap = computeSnapshot(
      { winH: 889, vvHeight: 589, offsetTop: 0, scale: 1 },
      androidBaseline,
      ANDROID_THRESHOLD
    );
    expect(snap.viewportHeight).toBe(589);
    expect(snap.isOpen).toBe(true);
  });
});

describe('keyboardSafeAreaBottomOverride and pinSafeAreaBottom - the iOS stale inset', () => {
  it('pins 0 only while an iOS keyboard is open', () => {
    expect(keyboardSafeAreaBottomOverride(true, 'ios')).toBe('0px');
    expect(keyboardSafeAreaBottomOverride(false, 'ios')).toBeNull();
    expect(keyboardSafeAreaBottomOverride(true, 'android')).toBeNull();
  });

  it('puts back the inline value it replaced (app.html pins 0px outside Tauri)', () => {
    const root = document.createElement('div').style;
    root.setProperty('--safe-area-inset-bottom', '12px');
    pinSafeAreaBottom(root, '0px');
    expect(root.getPropertyValue('--safe-area-inset-bottom')).toBe('0px');
    pinSafeAreaBottom(root, null);
    expect(root.getPropertyValue('--safe-area-inset-bottom')).toBe('12px');

    const bare = document.createElement('div').style;
    pinSafeAreaBottom(bare, '0px');
    pinSafeAreaBottom(bare, null);
    expect(bare.getPropertyValue('--safe-area-inset-bottom')).toBe('');
  });
});

describe('overlaySettledAroundFocus - the reveal redone once the overlay stops moving (iPhone 12, 2026-10-15)', () => {
  function overlayWithField(): { overlay: HTMLElement; field: HTMLInputElement } {
    const overlay = document.createElement('div');
    overlay.setAttribute('data-keyboard-aware-overlay', '');
    const field = document.createElement('input');
    overlay.appendChild(field);
    return { overlay, field };
  }

  it('is true when the overlay holding the focused field ends its HEIGHT transition', () => {
    const { overlay, field } = overlayWithField();
    expect(overlaySettledAroundFocus('height', overlay, field)).toBe(true);
  });

  it('is false for another property, another element, or a focus outside the overlay', () => {
    const { overlay, field } = overlayWithField();
    expect(overlaySettledAroundFocus('padding-bottom', overlay, field)).toBe(false);
    expect(overlaySettledAroundFocus('height', field, field)).toBe(false);
    expect(overlaySettledAroundFocus('height', overlay, document.createElement('input'))).toBe(
      false
    );
    expect(overlaySettledAroundFocus('height', overlay, null)).toBe(false);
  });
});

describe('the reveal of a focused field (iPhone 12, v1.2.9-alpha.4)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  function focusedModalField(): ReturnType<typeof vi.fn> {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 0;
    });
    const overlay = document.createElement('div');
    overlay.setAttribute('data-keyboard-aware-overlay', '');
    const field = document.createElement('input');
    const scrollIntoView = vi.fn();
    field.scrollIntoView = scrollIntoView;
    overlay.appendChild(field);
    document.body.appendChild(overlay);
    field.focus();
    return scrollIntoView;
  }

  it('stays `nearest` inside a modal, so a field already in view never jumps', () => {
    const scrollIntoView = focusedModalField();
    scrollFocusedFieldIntoView('auto');
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: 'nearest',
      inline: 'nearest',
      behavior: 'auto',
    });
  });

  it('never animates for someone who asked for reduced motion', () => {
    expect(revealBehavior('smooth', true)).toBe('auto');
    expect(revealBehavior('smooth', false)).toBe('smooth');
    expect(revealBehavior('auto', false)).toBe('auto');
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) => ({ matches: query.includes('reduce'), media: query }) as MediaQueryList
    );
    const scrollIntoView = focusedModalField();
    scrollFocusedFieldIntoView('smooth');
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }));
  });

  /**
   * THE PAGE IS THE ONE REVEAL IN THE iOS SHELL (review of #4058): WebKit's reveal waits for a keyboard
   * will-show the shell detached from the WebView, so a field the page leaves alone is left behind the
   * keyboard. Outside the iOS shell the main page's fields stay the engine's (Chromium reveals them).
   */
  it('reveals every field but the composer in the iOS shell, and leaves the main page to the engine elsewhere', () => {
    const inside = (...classes: string[]) => {
      let parent: HTMLElement = document.body;
      for (const c of classes) {
        const box = document.createElement('div');
        box.className = c;
        parent.appendChild(box);
        parent = box;
      }
      const field = document.createElement('input');
      parent.appendChild(field);
      return field;
    };
    const composer = inside('app-layout', 'chat-composer-footer');
    const mainPage = inside('app-layout', 'post-comments');
    const modal = inside('modal');
    expect(pageRevealsField(composer, true)).toBe(false);
    expect(pageRevealsField(composer, false)).toBe(false);
    expect(pageRevealsField(mainPage, true)).toBe(true);
    expect(pageRevealsField(mainPage, false)).toBe(false);
    expect(pageRevealsField(modal, true)).toBe(true);
    expect(pageRevealsField(modal, false)).toBe(true);
  });

  it('names a pinned box of the main page a scroll moved off its top, and nothing else', () => {
    const box = (className: string, top: number, overflowY = 'hidden') => {
      const el = document.createElement('div');
      el.className = className;
      el.style.overflowY = overflowY;
      document.body.appendChild(el);
      el.scrollTop = top;
      return el;
    };
    expect(shiftedPageBox(box('page-scroll-wrap', 39))).toBe('.page-scroll-wrap');
    expect(shiftedPageBox(box('app-layout', 12))).toBe('.app-layout');
    expect(shiftedPageBox(box('app-layout', 12, 'clip'))).toBe('.app-layout');
    expect(shiftedPageBox(box('app-layout', 0))).toBeNull();
    expect(shiftedPageBox(box('chat-messages-scroll', 500))).toBeNull();
    expect(shiftedPageBox(null)).toBeNull();
  });

  it('never names the page scroller the reader scrolls (iPhone 12, 1.8.0-alpha.7: eight WARNs on plain scrolling)', () => {
    // Every ordinary page scrolls in .page-scroll-wrap; only around the chat shell is it pinned.
    const feed = document.createElement('div');
    feed.className = 'page-scroll-wrap';
    feed.style.overflowY = 'auto';
    document.body.appendChild(feed);
    feed.scrollTop = 14;
    expect(shiftedPageBox(feed)).toBeNull();
    feed.remove();
  });

  // WHY A SOURCE TEST (WP-T5: keep). `scroll-margin` is a CSS rule and happy-dom computes no style,
  // so the scroll above is driven and the margin it relies on is read from `app.css`.
  it('a modal field carries the scroll margin that keeps the NEXT field above the footer', () => {
    const css = readFileSync('src/app.css', 'utf8');
    const rule = css.match(/\[data-keyboard-aware-overlay\]\s*:is\(([^{]+)\)\s*\{([^}]*)\}/);
    expect(rule, 'the overlay field rule is gone from app.css').not.toBeNull();
    expect(rule![1]).toContain('input');
    expect(rule![2]).toMatch(/scroll-margin-block-end:\s*6\.5rem/);
  });
});

describe('keyboardInsetBottom', () => {
  // Mi 9T, 2026-11-10: baseline 945, a 357 px keyboard; the visual viewport moves first.
  const m = (winH: number, vvHeight: number, offsetTop = 0, scale = 1): ViewportMeasurement => ({
    winH,
    vvHeight,
    offsetTop,
    scale,
  });

  it('is the band the keyboard covers while the layout viewport has not caught up', () => {
    expect(keyboardInsetBottom(m(945, 588), 945)).toBe(357);
  });

  it('is zero for the double report, whose visual viewport counts the keyboard twice', () => {
    expect(keyboardInsetBottom(m(588, 230.3, 15.35), 945)).toBe(0);
  });

  it('is zero once the layout viewport has given the keyboard its room', () => {
    expect(keyboardInsetBottom(m(588, 588), 945)).toBe(0);
  });

  it('is zero when pinch-zoomed, which shrinks the visual viewport with no keyboard', () => {
    expect(keyboardInsetBottom(m(945, 400, 0, 2), 945)).toBe(0);
  });
});

describe('keyboardFreeViewportHeight - a picture does not shrink because someone started typing (Mi 9T, 2026-11-13)', () => {
  const m = (winH: number, vvHeight: number): ViewportMeasurement => ({
    winH,
    vvHeight,
    offsetTop: 0,
    scale: 1,
  });
  const ANDROID_THRESHOLD = 160;

  /**
   * The height `60svh` resolves to in the app, where the WebView itself is resized: the layout
   * viewport's. `--media-max-height` is 0.6 x the held height when one is written, else that.
   */
  function mediaCeiling(frame: ViewportMeasurement, baseline: number): number {
    const snap = computeSnapshot(frame, baseline, ANDROID_THRESHOLD);
    const held = keyboardFreeViewportHeight(snap.isOpen, frame.winH, baseline);
    return Math.round((held ?? frame.winH) * 0.6 * 10) / 10;
  }

  it('holds the ceiling at 567 px through the whole LatinIME rise and fall the bench measured', () => {
    // Measured: 60svh read 567.3 closed and 352.7 open (innerHeight 945 -> 588). Every frame of the
    // rise, double report included, and the fall must leave the ceiling where it was.
    const rise = [m(945, 945), m(945, 588), m(588, 230.3), m(588, 587.9), m(945, 945)];
    expect(rise.map((f) => mediaCeiling(f, 945))).toEqual([567, 567, 567, 567, 567]);
  });

  it('without the held height the same frames give the 353 px the owner saw cropped', () => {
    expect(Math.round(588 * 0.6)).toBe(353);
  });

  it('writes nothing while the keyboard is closed: a desktop resize and a rotation stay CSS', () => {
    expect(keyboardFreeViewportHeight(false, 700, 945)).toBeNull();
  });

  it('writes nothing in a phone browser, whose keyboard leaves the layout viewport (and svh) alone', () => {
    const frame = m(945, 588);
    const snap = computeSnapshot(frame, 945, ANDROID_THRESHOLD);
    expect(snap.isOpen).toBe(true);
    expect(keyboardFreeViewportHeight(snap.isOpen, frame.winH, 945)).toBeNull();
  });

  it('holds the baseline once the layout viewport has given the keyboard its room', () => {
    expect(keyboardFreeViewportHeight(true, 588, 945)).toBe(945);
  });

  it('is what app.css reads, with plain svh when nothing is written', () => {
    const css = readFileSync('src/app.css', 'utf8');
    expect(css).toContain(
      '--media-max-height: calc(var(--keyboard-free-viewport-height, 100svh) * 0.6);'
    );
  });
});

describe('keyboardCovers - what a reveal asks, which is not isOpen (review of #3556)', () => {
  const ANDROID_THRESHOLD = 160;
  it('under the overlay, any keyboard above 0 covers - a 48 px one-row IME included', () => {
    const small = computeSnapshot(measure({ overlayPx: 48 }), 900, ANDROID_THRESHOLD);
    expect(small.isOpen).toBe(false);
    expect(keyboardCovers(small, true)).toBe(true);
    const gone = computeSnapshot(measure({ overlayPx: 0 }), 900, ANDROID_THRESHOLD);
    expect(keyboardCovers(gone, true)).toBe(false);
  });

  it('where the engine resizes for the keyboard, isOpen stays the answer', () => {
    const closed = computeSnapshot(measure(), baseline, IOS_THRESHOLD);
    expect(keyboardCovers(closed, false)).toBe(closed.isOpen);
    const open = { ...closed, isOpen: true, occlusionBottom: 300 };
    expect(keyboardCovers(open, false)).toBe(true);
    expect(keyboardCovers({ ...open, isOpen: false }, false)).toBe(false);
  });
});

describe('keyboardRevealOnUpdate - an opening reveals at once, both halves of the Android hand-off (review of #3490, S3)', () => {
  const base = {
    covers: true,
    openedNow: false,
    targetSpent: false,
    hasFocus: true,
    keyboardMoved: true,
  };

  it('is instant on the opening, and on the real resize that spends the announced target', () => {
    expect(keyboardRevealOnUpdate({ ...base, openedNow: true })).toBe('auto');
    expect(keyboardRevealOnUpdate({ ...base, targetSpent: true })).toBe('auto');
    // The opening reveals whatever the inset did on that update.
    expect(keyboardRevealOnUpdate({ ...base, openedNow: true, keyboardMoved: false })).toBe('auto');
  });

  it('is smooth on a later update with a focused field, and nothing with the keyboard down', () => {
    expect(keyboardRevealOnUpdate(base)).toBe('smooth');
    expect(keyboardRevealOnUpdate({ ...base, hasFocus: false })).toBeNull();
    expect(keyboardRevealOnUpdate({ ...base, covers: false, targetSpent: true })).toBeNull();
  });

  it('is nothing on a later update that moved nothing (the WebView resize after an overlay announcement, N3)', () => {
    // Mi 9T, #3556: a window and a visual-viewport `resize` with no size changed followed every
    // announcement, and each re-revealed the field - three reveals per rise.
    expect(keyboardRevealOnUpdate({ ...base, keyboardMoved: false })).toBeNull();
  });
});

describe('keyboardMoved - the inset OR the visible height (second review of #3556, P2)', () => {
  it('is a move when only the visible height changes: the iOS WebView resized, its inset always 0', () => {
    expect(
      keyboardMoved(
        { insetBottom: 0, viewportHeight: 543 },
        { insetBottom: 0, viewportHeight: 503 }
      )
    ).toBe(true);
  });

  it('is a move when only the band changes: a phone browser that pans', () => {
    expect(
      keyboardMoved(
        { insetBottom: 0, viewportHeight: 588 },
        { insetBottom: 40, viewportHeight: 588 }
      )
    ).toBe(true);
  });

  it("is no move when neither changes: the Android overlay's no-op resizes", () => {
    const over = { insetBottom: 357.98, viewportHeight: 945 - 357.98 };
    expect(keyboardMoved(over, { ...over })).toBe(false);
  });
});

describe('isSettledWindow - the fact a new baseline is taken from (second review of #3556)', () => {
  const w = { winW: 844, vvWidth: 844, winH: 390, vvHeight: 390, offsetTop: 0, scale: 1 };

  it('is settled when both viewports agree on the size, within rounding', () => {
    expect(isSettledWindow(w)).toBe(true);
    expect(isSettledWindow({ ...w, vvHeight: 389.6 })).toBe(true);
  });

  it('is not settled mid-turn: a layout height or width the visual viewport does not share', () => {
    expect(isSettledWindow({ ...w, winH: 430 })).toBe(false);
    expect(isSettledWindow({ ...w, vvWidth: 390 })).toBe(false);
  });
});
