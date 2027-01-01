// @vitest-environment happy-dom
import { parse } from 'svelte/compiler';
import { relativeTo, sourceFiles } from '../../test/sourceTree';
import { bindFixedPopover, computeFixedPopoverPosition } from './fixedPopover';
import { initKeyboardViewport } from '$lib/stores/keyboardViewport.svelte';
import { rideKeyframes } from '$lib/stores/keyboardRide';

/** The OS the keyboard store asks about - a desktop has no on-screen keyboard, so no band. */
const platform = vi.hoisted(() => ({ os: 'linux' }));
vi.mock('$lib/mls-client/mlsPlatform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/mlsPlatform')>()),
  detectRuntimeDeviceOs: () => platform.os,
}));

describe('computeFixedPopoverPosition', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 600);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens upward when there is little space below', () => {
    const anchor = {
      getBoundingClientRect: () => ({
        top: 500,
        bottom: 540,
        left: 100,
        right: 200,
        width: 100,
        height: 40,
        x: 100,
        y: 500,
        toJSON: () => ({}),
      }),
    } as HTMLElement;

    const panel = {
      offsetWidth: 320,
      offsetHeight: 360,
    } as HTMLElement;

    const pos = computeFixedPopoverPosition(anchor, panel, { estimatedHeight: 360 });
    expect(pos.side).toBe('top');
    expect(pos.top).toBeLessThan(500);
  });

  it('docks to the bottom of the viewport whatever the anchor, even one filling the screen', () => {
    const anchor = {
      getBoundingClientRect: () => ({
        top: 10,
        bottom: 590,
        left: 0,
        right: 400,
        width: 400,
        height: 580,
        x: 0,
        y: 10,
        toJSON: () => ({}),
      }),
    } as HTMLElement;
    const panel = { offsetWidth: 320, offsetHeight: 360 } as HTMLElement;

    const pos = computeFixedPopoverPosition(anchor, panel, { dockBottom: true });
    expect(pos.top + 360).toBe(600 - 8);
    expect(pos.left).toBe(40);
  });

  it('lays out in what the keyboard leaves of the viewport, not under it', () => {
    const anchor = {
      getBoundingClientRect: () => ({
        top: 380,
        bottom: 420,
        left: 40,
        right: 180,
        width: 140,
        height: 40,
        x: 40,
        y: 380,
        toJSON: () => ({}),
      }),
    } as HTMLElement;
    const panel = { offsetWidth: 320, offsetHeight: 200 } as HTMLElement;

    // 600 tall, a 240 px keyboard: 360 visible. Docked, the panel rests on the keyboard's top edge;
    // anchored, the anchor itself is under the keyboard (380 > 360), so the panel opens above it and
    // is slid up until its bottom clears the keyboard's edge - never left hanging behind it.
    const docked = computeFixedPopoverPosition(anchor, panel, { dockBottom: true }, 240);
    expect(docked.top + 200).toBe(360 - 8);
    const anchored = computeFixedPopoverPosition(anchor, panel, {}, 240);
    expect({ side: anchored.side, bottom: anchored.top + 200 }).toEqual({
      side: 'top',
      bottom: 360 - 8,
    });
  });

  it("ends above the iOS native tab bar's band, which a web z-index cannot cover", () => {
    const anchor = {
      getBoundingClientRect: () => ({
        top: 200,
        bottom: 240,
        left: 40,
        right: 180,
        width: 140,
        height: 40,
        x: 40,
        y: 200,
        toJSON: () => ({}),
      }),
    } as HTMLElement;
    const panel = { offsetWidth: 224, offsetHeight: 300 } as HTMLElement;

    // 600 tall with a 100 px bar: the last row of a 300 px menu is held to end at 500 - 8 (its height may shrink), not at 548.
    const withBar = computeFixedPopoverPosition(anchor, panel, {}, 0, 100);
    expect(withBar.top + Math.min(300, withBar.maxHeight)).toBeLessThanOrEqual(600 - 100 - 8);
    const without = computeFixedPopoverPosition(anchor, panel, {}, 0, 0);
    expect(without.top + 300).toBeGreaterThan(600 - 100 - 8);
    // The keyboard replaces the bar on screen: the larger band wins, they never add up.
    const both = computeFixedPopoverPosition(anchor, panel, {}, 240, 100);
    expect(both.top + Math.min(300, both.maxHeight)).toBeLessThanOrEqual(600 - 240 - 8);
  });

  it('opens downward when there is room below', () => {
    const anchor = {
      getBoundingClientRect: () => ({
        top: 80,
        bottom: 120,
        left: 40,
        right: 180,
        width: 140,
        height: 40,
        x: 40,
        y: 80,
        toJSON: () => ({}),
      }),
    } as HTMLElement;

    const panel = {
      offsetWidth: 320,
      offsetHeight: 360,
    } as HTMLElement;

    const pos = computeFixedPopoverPosition(anchor, panel);
    expect(pos.side).toBe('bottom');
    expect(pos.top).toBeGreaterThanOrEqual(128);
  });

  it('takes the anchor width under matchAnchorWidth, ignoring the panel measurement', () => {
    const anchor = {
      getBoundingClientRect: () => ({
        top: 80,
        bottom: 120,
        left: 40,
        right: 180,
        width: 140,
        height: 40,
        x: 40,
        y: 80,
        toJSON: () => ({}),
      }),
    } as HTMLElement;

    // A portalled dropdown measures whatever its content is, never the field it belongs to.
    const panel = { offsetWidth: 320, offsetHeight: 100 } as HTMLElement;

    const pos = computeFixedPopoverPosition(anchor, panel, { matchAnchorWidth: true });
    expect(pos.width).toBe(140);
    // Left edge stays on the anchor: the wider panel measurement must not push it back inside.
    expect(pos.left).toBe(40);
  });

  /**
   * THE VERTICAL AXIS WAS NOT CLAMPED WHILE THE HORIZONTAL ONE WAS, and the emoji picker is where
   * the user met it: *"the panel frequently renders partly off-screen"*. `left` has always been
   * clamped into `[margin, innerWidth - width - margin]`; `top` was only floored at `margin`, so a
   * panel opening downward into a gap smaller than the useful-height floor was placed at
   * `anchor.bottom + offset` and hung off the bottom - where its content is unreachable and its own
   * scrolling cannot reach it either.
   */
  const anchorAt = (top: number, bottom: number) =>
    ({
      getBoundingClientRect: () => ({
        top,
        bottom,
        left: 40,
        right: 180,
        width: 140,
        height: bottom - top,
        x: 40,
        y: top,
        toJSON: () => ({}),
      }),
    }) as HTMLElement;

  it('slides a panel up rather than letting it hang off the bottom', () => {
    // THE GEOMETRY HAS TO PUT THE PANEL BELOW, WITH TOO LITTLE ROOM BELOW - and in a tall viewport
    // that pair cannot happen: the side choice already flips upward. It happens on a SHORT one,
    // which is a phone with its keyboard open. 200px of viewport, anchor 60-100: 92px below and
    // 52px above, so `bottom` wins on the comparison, and the floor still hands out 160. Placed at
    // `anchor.bottom + offset` that panel would run to 268 in a 200px window - 68px of it, with the
    // scroll affordance, off the screen entirely.
    vi.stubGlobal('innerHeight', 200);
    const panel = { offsetWidth: 320, offsetHeight: 160 } as HTMLElement;

    const pos = computeFixedPopoverPosition(anchorAt(60, 100), panel, { estimatedHeight: 360 });

    expect(pos.side).toBe('bottom');
    const height = Math.min(160, pos.maxHeight);
    expect(pos.top + height).toBeLessThanOrEqual(200 - 8);
    expect(pos.top).toBeGreaterThanOrEqual(8);
  });

  it('never gives a panel more height than the viewport itself', () => {
    // The floor is a preference and the viewport is a limit: there is nowhere to move a panel
    // taller than the screen, so the one thing the floor may not do is exceed it.
    vi.stubGlobal('innerHeight', 120);
    const panel = { offsetWidth: 320, offsetHeight: 360 } as HTMLElement;

    const pos = computeFixedPopoverPosition(anchorAt(40, 60), panel, { estimatedHeight: 360 });

    expect(pos.maxHeight).toBeLessThanOrEqual(120 - 8 * 2);
    expect(pos.top).toBeGreaterThanOrEqual(8);
  });

  it('still opens flush under the anchor when there IS room, and clamps nothing', () => {
    // The clamp must not move a panel that fits: this is the ordinary case, and a popover that
    // drifts away from its anchor is a different bug.
    const panel = { offsetWidth: 320, offsetHeight: 160 } as HTMLElement;

    const pos = computeFixedPopoverPosition(anchorAt(80, 120), panel, { estimatedHeight: 360 });

    expect(pos.side).toBe('bottom');
    expect(pos.top).toBe(128);
  });

  /**
   * A panel filling a phone screen is centred, because "beside the anchor" has stopped meaning
   * anything: it is wider than what it points at, and wider than half the room it has. Measured on
   * the Mi 9T at 436px, where the reaction picker sat at 54px with 30px left on the other side.
   */
  it('centres a panel that fills a narrow screen instead of aligning it to the anchor', () => {
    vi.stubGlobal('innerWidth', 436);
    const anchor = {
      getBoundingClientRect: () => ({
        top: 700,
        bottom: 740,
        left: 54,
        right: 345,
        width: 291,
        height: 40,
        x: 54,
        y: 700,
        toJSON: () => ({}),
      }),
    } as HTMLElement;
    const panel = { offsetWidth: 352, offsetHeight: 400 } as HTMLElement;

    const pos = computeFixedPopoverPosition(anchor, panel, { centreWhenWide: true });
    expect(pos.left).toBe(42);
    expect(436 - pos.left - pos.width).toBe(42);
  });

  it('centres it whichever edge the caller asked to align, since neither edge is available', () => {
    vi.stubGlobal('innerWidth', 436);
    const anchor = {
      getBoundingClientRect: () => ({
        top: 700,
        bottom: 740,
        left: 54,
        right: 345,
        width: 291,
        height: 40,
        x: 54,
        y: 700,
        toJSON: () => ({}),
      }),
    } as HTMLElement;
    const panel = { offsetWidth: 352, offsetHeight: 400 } as HTMLElement;

    expect(
      computeFixedPopoverPosition(anchor, panel, { alignEnd: true, centreWhenWide: true }).left
    ).toBe(42);
  });

  /**
   * THE RULE MUST NOT REACH A DESKTOP, and this is the assertion rather than the hope: the same
   * panel against the same anchor on a wide window is still placed by its anchor.
   */
  it('leaves a wide window anchored exactly as before', () => {
    vi.stubGlobal('innerWidth', 1280);
    const anchor = {
      getBoundingClientRect: () => ({
        top: 300,
        bottom: 340,
        left: 420,
        right: 711,
        width: 291,
        height: 40,
        x: 420,
        y: 300,
        toJSON: () => ({}),
      }),
    } as HTMLElement;
    const panel = { offsetWidth: 352, offsetHeight: 400 } as HTMLElement;

    expect(computeFixedPopoverPosition(anchor, panel, { centreWhenWide: true }).left).toBe(420);
    expect(
      computeFixedPopoverPosition(anchor, panel, { alignEnd: true, centreWhenWide: true }).left
    ).toBe(711 - 352);
  });

  /**
   * CENTRING IS OPT-IN, AND A PANEL THAT POINTS AT SOMETHING NEVER ASKS FOR IT (user report,
   * 2026-10-13, phone app): the "who reacted" list - 224 px of names against a 41 px chip at 390 px -
   * passed "wider than half the screen" and floated in the middle of the thread above the composer.
   * Measured on the real `MessageReactions` before the fix: a 205 px panel opened at 93-298 for a
   * chip at 60-101 AND for one at 297-338 - the same place for two chips a screen apart.
   */
  const chipAt = (left: number, top: number) =>
    ({
      getBoundingClientRect: () => ({
        top,
        bottom: top + 22,
        left,
        right: left + 41,
        width: 41,
        height: 22,
        x: left,
        y: top,
        toJSON: () => ({}),
      }),
    }) as HTMLElement;

  it('keeps a wide panel on its anchor when it did not ask to be centred', () => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
    const panel = { offsetWidth: 224, offsetHeight: 94 } as HTMLElement;

    // A received message's chip, at the left: the list opens from the chip's left edge.
    const left = computeFixedPopoverPosition(chipAt(60, 297), panel, { offset: 6 });
    expect(left.left).toBe(60);
    // An own message's chip, at the right: the same edge rule, clamped back into the screen - the
    // panel still spans the chip it names.
    const right = computeFixedPopoverPosition(chipAt(297, 718), panel, { offset: 6 });
    expect(right.left).toBe(390 - 224 - 8);
    expect(right.left).toBeLessThanOrEqual(297);
    expect(right.left + right.width).toBeGreaterThanOrEqual(297 + 41);
    // Two chips a screen apart never share a position.
    expect(left.left).not.toBe(right.left);
  });

  it('puts the panel above a chip near the bottom and below one near the top', () => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
    const panel = { offsetWidth: 224, offsetHeight: 94 } as HTMLElement;

    const low = computeFixedPopoverPosition(chipAt(60, 780), panel, { offset: 6 });
    expect(low.side).toBe('top');
    expect(low.top + 94).toBe(780 - 6);

    const high = computeFixedPopoverPosition(chipAt(60, 120), panel, { offset: 6 });
    expect(high.side).toBe('bottom');
    expect(high.top).toBe(120 + 22 + 6);
  });

  /**
   * THE SWEEP BEHIND "NEVER CENTRED UNLESS ASKED": every width the app is read at, an anchor in each
   * corner and one half off each side, the panel widths of every caller that does not opt in
   * (`ReactorsPanel` 160-224, `PostActionsMenu` 224, `EcosystemLauncher` 256, `FloatingSurface` 352),
   * both alignments, and a keyboard-open height. Three things hold for every one: the panel is inside
   * the viewport, it shares at least one column with the visible part of its anchor, and it leaves the
   * anchor uncovered whenever one side has the room.
   */
  it('keeps every non-centred panel on screen, over its anchor, and off it when there is room', () => {
    const margin = 8;
    const offset = 6;
    const failures: string[] = [];
    for (const vw of [320, 360, 390, 430, 768, 1280]) {
      for (const vh of [844, 400]) {
        vi.stubGlobal('innerWidth', vw);
        vi.stubGlobal('innerHeight', vh);
        const xs = [-20, margin, vw / 2 - 20, vw - 41 - margin, vw - 21];
        const ys = [margin, vh / 2, vh - 22 - margin];
        for (const pw of [160, 224, 256, 352]) {
          for (const alignEnd of [false, true]) {
            for (const x of xs) {
              for (const y of ys) {
                const panel = { offsetWidth: pw, offsetHeight: 94 } as HTMLElement;
                const p = computeFixedPopoverPosition(chipAt(x, y), panel, {
                  alignEnd,
                  offset,
                  estimatedHeight: vh,
                });
                const where = `${vw}x${vh} panel ${pw} alignEnd ${alignEnd} chip ${x},${y}`;
                const visL = Math.max(0, x);
                const visR = Math.min(vw, x + 41);
                if (p.left < margin || p.left + p.width > vw - margin) failures.push(`x ${where}`);
                if (p.top < margin || p.top + 94 > vh - margin) failures.push(`y ${where}`);
                if (p.left >= visR || p.left + p.width <= visL) failures.push(`off ${where}`);
                const roomy = vh - (y + 22) - margin >= 94 + offset || y - margin >= 94 + offset;
                const covers = p.top < y + 22 && p.top + 94 > y;
                if (roomy && covers) failures.push(`covers ${where}`);
              }
            }
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('clamps an anchor wider than the viewport', () => {
    const anchor = {
      getBoundingClientRect: () => ({
        top: 80,
        bottom: 120,
        left: 0,
        right: 900,
        width: 900,
        height: 40,
        x: 0,
        y: 80,
        toJSON: () => ({}),
      }),
    } as HTMLElement;

    const panel = { offsetWidth: 900, offsetHeight: 100 } as HTMLElement;

    const pos = computeFixedPopoverPosition(anchor, panel, { matchAnchorWidth: true, margin: 8 });
    expect(pos.width).toBe(384);
    expect(pos.left).toBe(8);
  });
});

/**
 * A PANEL THIS ACTION POSITIONS MUST BE PORTALLED, OR ITS COORDINATES MEAN SOMETHING ELSE.
 *
 * Everything above computes viewport coordinates. `position: fixed` only resolves against the
 * viewport while no ancestor establishes a containing block - and `.page-scroll-wrap` carries
 * `will-change: transform` for the swipe-between-tabs gesture, which does exactly that for every
 * `fixed` descendant in the chat tree.
 *
 * MEASURED, NOT FEARED. On 2026-09-09 `MessageEmojiPicker` was anchored correctly and still opened
 * in the wrong place: the action wrote `left: 958.8px`, the right answer, and the panel painted at
 * 1055. Ninety-six pixels of wrapper offset added to a number that was already correct, which is why
 * it survived a fix to the anchor - the anchor was never the problem. The user saw it as the panel
 * not being "au meme endroit que le reste", the quick bar beside it being `absolute` and landing
 * where it is put.
 *
 * The rule is therefore a property of the ACTION, not of one component: whatever it positions leaves
 * the tree first. This is a source scan because there is nothing to run - the fault is invisible
 * until a specific ancestor exists above a specific component, and by then it is a bug report.
 */
describe('every panel bound to this action', () => {
  it('is portalled out of the tree, so its viewport coordinates mean the viewport', () => {
    // Everything under `src/lib`, the directory above this action.
    const offenders = sourceFiles({ under: 'src/lib', extensions: ['svelte'], tests: 'include' })
      .filter(
        ({ text }) => text.includes('bindFixedPopover') && !/fromAction\(\s*portal/.test(text)
      )
      .map(({ path }) => relativeTo(path, 'src/lib'));

    expect(
      offenders,
      'These position a panel with viewport coordinates but leave it in the tree, where ' +
        '`will-change: transform` on an ancestor silently offsets it. Add `{@attach fromAction(portal)}`: ' +
        offenders.join(', ')
    ).toEqual([]);
  });
});

/**
 * THE SAME RULE FOR A CARD THAT DOES NOT GO THROUGH THE ACTION: any element that is `fixed` and placed
 * with `style:left|top|right|bottom` (or an inline `style="left: ..."`) in a component that reads
 * `getBoundingClientRect` is placed in VIEWPORT coordinates, and must carry the `portal` attachment itself.
 *
 * Measured 2026-12-19: the Calendrier's hover card was exactly that and landed far right and down of
 * the pointer, by the offset of the section backdrop above it - `bindFixedPopover` was not involved,
 * so the guard above never saw it. The match is on the ELEMENT's own opening tag (a portal
 * elsewhere in the file does not excuse it), and it needs both the rectangle read and the `fixed`
 * placement, so a `fixed` header or a rectangle read for a gesture is not an offender.
 *
 * It reads each file with the real Svelte parser (`svelte/compiler`, modern AST) and walks every
 * element and component node, so there is no text matching on markup at all.
 * WHAT IT SEES: on an element or a component tag, a `fixed` utility with any variant prefix
 * (`sm:fixed`) in `class="..."` or `class={...}`, or `position: fixed` in `style="..."`, placed by
 * `style:left|top|right|bottom` or `style="left: ..."`, and a `portal` / `portalWhile` attachment on THAT node.
 * WHAT IT CANNOT SEE: a class built in the script, `fixed` coming from a `<style>` rule or a wrapper
 * component, a placement written by an action other than `bindFixedPopover` (covered above) and a
 * rectangle measured in another file. Those are the cases a review reads, not this scan.
 */
interface MarkupNode {
  type: string;
  start: number;
  end: number;
  name?: string;
  attributes?: MarkupNode[];
  [key: string]: unknown;
}

/** Every element or component node of a component's markup (the script and style are not walked). */
function markupNodes(source: string): MarkupNode[] {
  const { fragment } = parse(source, { modern: true });
  const found: MarkupNode[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== 'object') return;
    const node = value as MarkupNode;
    if (Array.isArray(node.attributes)) found.push(node);
    for (const child of Object.values(node)) walk(child);
  };
  walk(fragment);
  return found;
}

/** Is this node `fixed` and placed by an explicit left, top, right or bottom, with no portal on it? */
function isUnportalledFixedCard(source: string, node: MarkupNode): boolean {
  const attributes = node.attributes ?? [];
  const text = (attribute: MarkupNode): string => source.slice(attribute.start, attribute.end);
  const fixed = attributes.some(
    (a) =>
      (a.type === 'Attribute' &&
        a.name === 'class' &&
        /(?<![\w-])(?:[a-z0-9-]+:)*fixed(?![\w-])/.test(text(a))) ||
      (a.type === 'Attribute' && a.name === 'style' && /position\s*:\s*fixed/.test(text(a)))
  );
  const placed = attributes.some(
    (a) =>
      (a.type === 'StyleDirective' && /^(left|top|right|bottom)$/.test(a.name ?? '')) ||
      (a.type === 'Attribute' &&
        a.name === 'style' &&
        /\b(left|top|right|bottom)\s*:/.test(text(a)))
  );
  const portalled = attributes.some(
    (a) => a.type === 'AttachTag' && /fromAction\(\s*portal(While)?\b/.test(text(a))
  );
  return fixed && placed && !portalled;
}

/** The files (path, text) that place a `fixed` element from a measured rectangle without portalling it. */
function unportalledFixedCards(files: { path: string; text: string }[]): string[] {
  return files
    .filter(({ text }) => text.includes('getBoundingClientRect'))
    .filter(({ text }) => markupNodes(text).some((node) => isUnportalledFixedCard(text, node)))
    .map(({ path }) => path);
}

describe('every fixed card placed from a measured rectangle', () => {
  it('is portalled out of the tree, whether or not it uses bindFixedPopover', () => {
    const offenders = unportalledFixedCards(
      sourceFiles({ under: 'src/lib', extensions: ['svelte'], tests: 'include' })
    ).map((path) => relativeTo(path, 'src/lib'));

    expect(
      offenders,
      'These place a `fixed` element in viewport coordinates from getBoundingClientRect but leave it ' +
        'in the tree, where a `backdrop-filter` or `will-change: transform` ancestor offsets it. ' +
        'Add `{@attach fromAction(portal)}` on that element: ' +
        offenders.join(', ')
    ).toEqual([]);
  });

  it('catches every spelling of the hover card, and lets a portalled or unmeasured one pass', () => {
    const rect = '<script>const r = a.getBoundingClientRect();</script>\n';
    const cases: Record<string, boolean> = {
      // The hover card as it was.
      [`<div class="fixed z-50 w-72" style:left="{x}px" style:top="{y}px"></div>`]: true,
      // A responsive or state variant of the utility.
      [`<div class="sm:fixed md:z-50" style:top="{y}px"></div>`]: true,
      [`<div class="hover:md:fixed" style:left="{x}px"></div>`]: true,
      // The conditional class, in the object and array forms.
      [`<div class={{ fixed: open }} style:left="{x}px"></div>`]: true,
      [`<div class={['z-50', { fixed: open }]} style:left="{x}px"></div>`]: true,
      // Inline styles only: `position: fixed` and a left written in the same attribute.
      [`<div style="position: fixed; left: {x}px"></div>`]: true,
      [`<div class="fixed" style="top:{y}px; z-index: 5"></div>`]: true,
      // `=>`, `>` and `<` inside attribute expressions do not end the tag before `style:`.
      [`<Card onclick={() => go(a < b)} class="fixed {a > b ? 'x' : 'y'}" style:left="{x}px" />`]: true,
      // Portalled on the element itself, or with the helper that returns it.
      [`<div {@attach fromAction(portal)} class="fixed" style:left="{x}px"></div>`]: false,
      [`<div {@attach fromAction(portalWhile, () => open)} class="fixed" style:left="{x}px"></div>`]: false,
      // A portal on ANOTHER element does not excuse this one.
      [`<div {@attach fromAction(portal)}></div>\n<div class="fixed" style:top="{y}px"></div>`]: true,
      // Fixed without a placement from a rectangle, placement without fixed, a word that merely contains it.
      [`<header class="fixed inset-x-0 top-0"></header>`]: false,
      [`<div class="absolute" style:left="{x}px"></div>`]: false,
      [`<div class="unfixed refixed" style:left="{x}px"></div>`]: false,
      // Code in a script block is not markup.
      [`<script>for (let i=0;i<n;i++) {}</script><div class="fixed"></div>`]: false,
    };
    // A component has ONE script: a fixture with its own gets the rectangle read inside it.
    const withRect = (markup: string): string =>
      markup.includes('<script>')
        ? markup.replace('<script>', '<script>a.getBoundingClientRect();')
        : rect + markup;
    const files = Object.keys(cases).map((markup, i) => ({
      path: `f${i}`,
      text: withRect(markup),
    }));
    const caught = unportalledFixedCards(files);
    expect(files.map(({ path }) => [path, caught.includes(path)])).toEqual(
      Object.values(cases).map((expected, i) => [`f${i}`, expected])
    );
    // Not measured in this file: not an offender whatever it looks like.
    expect(unportalledFixedCards([{ path: 'x', text: Object.keys(cases)[0] }])).toEqual([]);
  });
});

/**
 * A ZERO-SIZED ANCHOR IS THE ONE INPUT THAT LOOKS VALID AND IS NOT.
 *
 * Every other bad anchor announces itself - `null` returns early, an off-screen one is clamped back
 * in. All-zeros passes every check: it is a legal rect describing a legal point, the window origin,
 * and the panel is placed neatly beside it in the corner. It is what `getBoundingClientRect()`
 * returns for a `display: none` node, which is how the reaction picker came to open in the top-left
 * of a 620px window while being correct at 900px and 1920px.
 */
describe('an anchor with no box', () => {
  const observed: unknown[] = [];

  beforeEach(() => {
    observed.length = 0;
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 600);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function panelNode(): HTMLElement {
    const panel = document.createElement('div');
    Object.defineProperty(panel, 'offsetWidth', { value: 320 });
    Object.defineProperty(panel, 'offsetHeight', { value: 360 });
    return panel;
  }

  function anchorWith(width: number, height: number): HTMLElement {
    const anchor = document.createElement('div');
    anchor.getBoundingClientRect = () =>
      ({
        top: 100,
        bottom: 100 + height,
        left: 50,
        right: 50 + width,
        width,
        height,
        x: 50,
        y: 100,
        toJSON: () => ({}),
      }) as DOMRect;
    return anchor;
  }

  it('is refused rather than treated as the window origin', () => {
    const panel = panelNode();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const unbind = bindFixedPopover(panel, { anchor: () => anchorWith(0, 0) });

    // Nothing written at all: a panel that was never placed must not LOOK placed.
    expect({
      top: panel.style.top,
      left: panel.style.left,
      warned: warn.mock.calls.length,
    }).toEqual({ top: '', left: '', warned: 1 });
    unbind();
  });

  it('accuses, because a silent refusal is the same bug one layer down', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    bindFixedPopover(panelNode(), { anchor: () => anchorWith(0, 0) })();

    expect(String(warn.mock.calls[0][0])).toContain('anchor has no box');
  });

  it('still positions against an anchor that is a line with no height', () => {
    // Not a width check: an inline anchor can legitimately measure 0 tall and still have a place.
    // 50px, the anchor's own left edge: centring is opt-in (`centreWhenWide`) and this panel did not
    // ask. What this test pins is that a zero-HEIGHT anchor is laid out at all and draws no warning;
    // which horizontal policy applies is decided, and asserted, in `computeFixedPopoverPosition`.
    const panel = panelNode();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const unbind = bindFixedPopover(panel, { anchor: () => anchorWith(120, 0) });

    expect({ left: panel.style.left, warned: warn.mock.calls.length }).toEqual({
      left: '50px',
      warned: 0,
    });
    unbind();
  });
  it('follows the keyboard from the visual viewport, before the layout viewport catches up', () => {
    // Mi 9T, 2026-11-10, the reaction picker's search focused: the visual viewport shrank to 588 at
    // +357 ms, `innerHeight` stayed 945 until +1000 ms (one frame of it the double report, 588 over
    // 230), then both read 588. The panel must be above the keyboard from the FIRST of those events.
    platform.os = 'android';
    vi.stubGlobal('innerHeight', 945);
    const vv = Object.assign(new EventTarget(), { height: 945, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', vv);
    const teardown = initKeyboardViewport();
    const panel = panelNode();
    const unbind = bindFixedPopover(panel, { anchor: () => anchorWith(300, 40), dockBottom: true });
    const tops: string[] = [panel.style.top];

    vv.height = 588;
    vv.dispatchEvent(new Event('resize'));
    tops.push(panel.style.top);

    // The double report: the layout viewport gave the keyboard up, the visual one reads it twice.
    vi.stubGlobal('innerHeight', 588);
    vv.height = 230;
    vv.offsetTop = 15;
    window.dispatchEvent(new Event('resize'));
    tops.push(panel.style.top);

    vv.height = 588;
    vv.offsetTop = 0;
    vv.dispatchEvent(new Event('resize'));
    tops.push(panel.style.top);

    expect(tops).toEqual([
      `${945 - 8 - 360}px`,
      `${588 - 8 - 360}px`,
      `${588 - 8 - 360}px`,
      `${588 - 8 - 360}px`,
    ]);
    unbind();
    teardown();
    platform.os = 'linux';
  });

  it("follows the Android app's overlay keyboard, which fires no viewport event at all (F4)", () => {
    platform.os = 'android';
    vi.stubGlobal('innerHeight', 945);
    const vv = Object.assign(new EventTarget(), { height: 945, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', vv);
    const reactions: (() => void)[] = [];
    const teardown = initKeyboardViewport({
      afterLayout: (_targets, start) => (reactions.push(start), () => {}),
    });
    const panel = panelNode();
    const unbind = bindFixedPopover(panel, { anchor: () => anchorWith(300, 40), dockBottom: true });
    expect(panel.style.top).toBe(`${945 - 8 - 360}px`);
    // The shell announces the keyboard; the WebView keeps 945, nothing fires on `window`.
    const take = (window as unknown as { canariImeTarget: (v: unknown) => boolean })
      .canariImeTarget;
    expect(take({ px: 357 })).toBe(true);
    // Not inside the announcement - the placement reads layout - but once its layout is in.
    expect(panel.style.top).toBe(`${945 - 8 - 360}px`);
    for (const run of reactions.splice(0)) run();
    expect(panel.style.top).toBe(`${945 - 357 - 8 - 360}px`);
    unbind();
    teardown();
    platform.os = 'linux';
  });

  it('rides an animated Android keyboard from where it was drawn, placed before the ride reads it (N2)', () => {
    platform.os = 'android';
    vi.stubGlobal('innerHeight', 945);
    const vv = Object.assign(new EventTarget(), { height: 945, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', vv);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const reactions: (() => void)[] = [];
    const teardown = initKeyboardViewport({
      afterLayout: (_targets, start) => (reactions.push(start), () => {}),
      now: () => 0,
    });
    const panel = panelNode();
    document.body.append(panel);
    // The panel's drawn box is its inline top and its 360 px: what the ride reads (its bottom edge)
    // before and after the placement.
    panel.getBoundingClientRect = () => {
      const top = parseFloat(panel.style.top);
      return { top, bottom: top + 360 } as DOMRect;
    };
    const animate = vi.fn(() => ({
      finished: new Promise(() => {}),
      ready: Promise.resolve(),
      cancel() {},
    }));
    (panel as unknown as { animate: typeof animate }).animate = animate;
    const unbind = bindFixedPopover(panel, { anchor: () => anchorWith(300, 40), dockBottom: true });
    const take = (window as unknown as { canariImeTarget: (v: unknown) => boolean })
      .canariImeTarget;
    expect(take({ px: 357, durationMs: 285, curve: [0, 0.5, 1] })).toBe(true);
    // In the announcement's task: captured where it stands, not moved.
    expect(panel.style.top).toBe(`${945 - 8 - 360}px`);
    expect(animate).not.toHaveBeenCalled();
    // The rendering update's layout reactions: the placement first, then the ride from the old top.
    for (const run of reactions.splice(0)) run();
    expect(panel.style.top).toBe(`${945 - 357 - 8 - 360}px`);
    expect(animate).toHaveBeenCalledWith(rideKeyframes(-357), {
      duration: 285,
      easing: 'linear(0, 0.5, 1)',
    });
    unbind();
    teardown();
    panel.remove();
    platform.os = 'linux';
  });
});
