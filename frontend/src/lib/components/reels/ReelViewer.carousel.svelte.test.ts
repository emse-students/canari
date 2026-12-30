// @vitest-environment happy-dom
/**
 * A post of several pictures and videos in the reel viewer (owner, 2026-11-06, as on Instagram):
 * left and right step its media, up and down still step the posts, the visible media is kept per
 * post, only the visible video plays, its neighbours and the next post's opening media are fetched
 * once it has settled, and the rail's save follows the visible media. The media layer is replaced
 * (`PostMedia`, `ReelPreload`); reduced motion makes every step land at once.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import ReelViewer from './ReelViewer.svelte';
import { pushHistoryOverlay } from '$lib/utils/historyOverlayStack';
import type { PostEntity, PostMediaRef } from '$lib/posts/api';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

afterAll(adoptTransitionAnimations());

const preloads: string[] = [];
vi.mock('$lib/reels/reelPreload', () => ({
  worthPreloading: () => true,
  ReelPreload: class {
    constructor(ref: { mediaId: string }) {
      preloads.push(ref.mediaId);
    }
    stop() {}
  },
}));
vi.mock('$lib/actions/playWhileVisible', () => ({ holdPlayback: () => () => {} }));
vi.mock('$lib/reels/reelPosters.svelte', () => ({
  reelPosterUrl: () => null,
  captureReelPoster: vi.fn(async () => {}),
}));
vi.mock('$lib/components/posts/PostMedia.svelte', async () => ({
  default: (await import('./PostMediaStub.test-helper.svelte')).default,
}));
const saveReel = vi.hoisted(() => vi.fn(async (_reel: unknown) => 'downloaded' as const));
vi.mock('$lib/reels/saveReel', async (orig) => ({
  ...(await orig<typeof import('$lib/reels/saveReel')>()),
  saveReel,
}));
vi.mock('$lib/utils/historyOverlayStack', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/historyOverlayStack')>()),
  pushHistoryOverlay: vi.fn(),
  closeHistoryOverlayFromUi: vi.fn((close: () => void) => close()),
}));

const ref = (type: 'image' | 'video', mediaId: string): PostMediaRef =>
  ({
    type,
    mediaId,
    key: 'k',
    iv: 'i',
    mimeType: type === 'image' ? 'image/webp' : 'video/mp4',
    fileName: `${mediaId}.jpg`,
    size: 1,
  }) as PostMediaRef;

function post(id: string, kind: 'post' | 'reel', media: PostMediaRef[]): PostEntity {
  return {
    id,
    kind,
    markdown: `caption ${id}`,
    mentions: [],
    links: [],
    media,
    images: [],
    polls: [],
    authorFirstName: 'Ada',
    authorLastName: 'L',
    createdAt: '2026-10-01T00:00:00Z',
    publishedAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
  };
}

const carousel = post('car', 'post', [ref('image', 'p1'), ref('video', 'v2'), ref('image', 'p3')]);
const nextReel = post('next', 'reel', [ref('video', 'm-next')]);

const mounted: Record<string, unknown>[] = [];

/** Opens the "..." menu of the carousel's slide, if it is shut. */
async function openMenu() {
  if (document.querySelector('[data-reel-slide="car"] [data-reel-more-menu]')) return;
  document
    .querySelector<HTMLButtonElement>('[data-reel-slide="car"] [data-reel-more-button]')!
    .click();
  await settle();
}

/** Whether the information panel is on show (the slide's own marker). */
function infoOpen(): boolean {
  return !!document.querySelector('[data-reel-info-state="open"]');
}

async function settle() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
}

async function render(startMediaIndex?: number) {
  const onClose = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(
    mount(ReelViewer, {
      target,
      props: {
        startPost: carousel,
        onClose,
        loadPage: vi.fn(async () => [carousel, nextReel]),
        ...(startMediaIndex !== undefined ? { startMediaIndex } : {}),
      },
    })
  );
  await settle();
  const frame = document.querySelector('[data-reel-viewer] .touch-none')!;
  /** The media drawn in full (a picture mounted, a video's player), in DOM order. */
  const drawn = () =>
    [...document.querySelectorAll('[data-post-media-stub]')].map((e) =>
      e.getAttribute('data-post-media-stub')
    );
  const players = () =>
    [...document.querySelectorAll('[data-post-media-stub][data-minimal-player]')].map((e) =>
      e.getAttribute('data-post-media-stub')
    );
  const current = () =>
    [...document.querySelectorAll('[data-reel-carousel-dot]')].findIndex(
      (d) => d.getAttribute('data-reel-carousel-dot') === 'current'
    );
  const swipe = async (dx: number, dy: number) => {
    const fire = (type: string, x: number, y: number) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      const t = [{ clientX: x, clientY: y }];
      Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : t });
      Object.defineProperty(e, 'changedTouches', { value: t });
      frame.dispatchEvent(e);
    };
    fire('touchstart', 200, 400);
    fire('touchmove', 200 + dx / 2, 400 + dy / 2);
    fire('touchmove', 200 + dx, 400 + dy);
    fire('touchend', 200 + dx, 400 + dy);
    await settle();
  };
  const key = async (k: string) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: k }));
    await settle();
  };
  /** The visible media reports itself whole (and playing): what lets its neighbours fetch. */
  const settleVisible = async () => {
    const stub = document.querySelector('[data-reel-media-active] [data-post-media-stub]')!;
    stub.dispatchEvent(new Event('stubloaded'));
    stub.dispatchEvent(new Event('playing'));
    await settle();
  };
  return { onClose, frame, drawn, players, current, swipe, key, settleVisible };
}

beforeEach(() => {
  preloads.length = 0;
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') }));
  // The frame has no layout in happy-dom: a width makes the commit ratio meaningful.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
});

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a carousel page in the reel viewer', () => {
  it('opens on its first media, with one dot per media, the first lit and named', async () => {
    const { current, drawn } = await render();
    expect(document.querySelector('[data-reel-page="carousel"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-reel-carousel-dot]')).toHaveLength(3);
    expect(current()).toBe(0);
    expect(document.querySelector('[data-reel-carousel-dots]')?.getAttribute('aria-label')).toBe(
      '1 sur 3'
    );
    // Only the visible picture is fetched until it settles: nothing competes with it.
    expect(drawn()).toEqual(['p1']);
    expect(preloads).toEqual([]);
  });

  /**
   * The dots are the FIRST ROW of the caption block, inside the frame: on the media's bottom edge,
   * directly above the author line, rising with the unfolded caption, and nowhere near the top
   * bar's order switch (owner, 2026-11-11: the switch covered them under the top bar).
   */
  it('puts the dots in the caption block above the author line, away from the order switch', async () => {
    await render();
    const dots = document.querySelector('[data-reel-carousel-dots]')!;
    const caption = document.querySelector('[data-reel-caption]')!;
    expect(caption.firstElementChild).toBe(dots);
    expect(dots.nextElementSibling?.querySelector('[data-reel-author]')).not.toBeNull();
    expect(dots.closest('[data-reel-frame]')).not.toBeNull();
    // Not in the top bar's area, and not styled as a top-anchored overlay.
    expect(dots.closest('[data-reel-order]')).toBeNull();
    expect(dots.className).not.toContain('top-');
    // Purely informative: no control, transparent to the pointer, still named.
    expect(dots.className).toContain('pointer-events-none');
    expect(dots.querySelector('button, a, [tabindex]')).toBeNull();
    expect(dots.getAttribute('role')).toBe('img');
  });

  it('a drag starting inside the file chips box is not a gesture (it scrolls the box)', async () => {
    const { frame, current } = await render();
    const box = document.createElement('div');
    box.setAttribute('data-reel-file-chips', '');
    frame.appendChild(box);
    const fire = (type: string, x: number, y: number) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      const t = [{ clientX: x, clientY: y }];
      Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : t });
      Object.defineProperty(e, 'changedTouches', { value: t });
      box.dispatchEvent(e);
    };
    fire('touchstart', 200, 400);
    fire('touchmove', 100, 400);
    fire('touchmove', 0, 400);
    fire('touchend', 0, 400);
    await settle();
    expect(current()).toBe(0);
    box.remove();
  });

  it('shows the position as a "3/9" counter beside the dots, and moves it with a swipe', async () => {
    const { swipe } = await render();
    const counter = () =>
      document.querySelector('[data-reel-carousel-counter]')?.textContent?.trim();
    expect(counter()).toBe('1/3');
    await swipe(-200, 0);
    expect(counter()).toBe('2/3');
    // Stop at the edge: a swipe past the last media does not wrap to the first.
    await swipe(-200, 0);
    await swipe(-200, 0);
    expect(counter()).toBe('3/3');
  });

  /** A tap on a grid's video in the feed opens full screen on THAT video (owner, 2026-11-10). */
  it('opens on the media it was asked for, the tapped video playing', async () => {
    const { current, players } = await render(1);
    expect(current()).toBe(1);
    expect(players()).toEqual(['v2']);
  });

  it('a swipe left shows the next media, and only the VISIBLE video has a player', async () => {
    const { current, players, swipe } = await render();
    await swipe(-200, 10);
    expect(current()).toBe(1);
    expect(players()).toEqual(['v2']);
    await swipe(-200, 0);
    expect(current()).toBe(2);
    // The video left the screen: its player unmounted, so it no longer plays.
    expect(players()).toEqual([]);
  });

  it('a swipe right steps back, and on the first media it springs back, never closing', async () => {
    const { current, swipe, onClose } = await render();
    await swipe(-200, 0);
    await swipe(200, 0);
    expect(current()).toBe(0);
    await swipe(200, 0);
    expect(current()).toBe(0);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a mostly vertical drag pages the POST, never the media', async () => {
    const { current, swipe, players } = await render();
    await swipe(-60, -400);
    expect(players()).toEqual(['m-next']);
    await swipe(0, 400);
    expect(current()).toBe(0);
  });

  it('keeps the visible media per post: scrolled away and back, the post opens where it was left', async () => {
    const { current, swipe, players } = await render();
    await swipe(-200, 0);
    await swipe(0, -400);
    await swipe(0, 400);
    expect(current()).toBe(1);
    expect(players()).toEqual(['v2']);
  });

  it('once the visible media has settled, its neighbours and the next post are fetched', async () => {
    const { swipe, drawn, settleVisible } = await render();
    await swipe(-200, 0);
    expect(preloads).toEqual([]);
    await settleVisible();
    // The neighbour pictures mount; the next post's opening video is fetched ahead.
    expect(drawn()).toEqual(expect.arrayContaining(['p1', 'v2', 'p3']));
    expect(preloads).toEqual(['m-next']);
  });

  it("a media swipe in a settled page keeps the next post's preload going", async () => {
    const { current, swipe, settleVisible } = await render();
    await settleVisible();
    expect(preloads.filter((id) => id === 'm-next')).toEqual(['m-next']);
    await swipe(-200, 0);
    await swipe(-200, 0);
    // Not aborted and restarted: still the one fetch.
    expect(preloads.filter((id) => id === 'm-next')).toEqual(['m-next']);
    expect(current()).toBe(2);
  });

  it('the next media of a settled picture is fetched ahead when it is a video', async () => {
    const { settleVisible } = await render();
    await settleVisible();
    expect(preloads).toEqual(expect.arrayContaining(['v2', 'm-next']));
  });

  it('the arrow keys and the buttons step the media; off a carousel the keys are free', async () => {
    const { current, key } = await render();
    await key('ArrowRight');
    expect(current()).toBe(1);
    await key('ArrowLeft');
    expect(current()).toBe(0);
    (document.querySelector('[data-reel-carousel-next]') as HTMLButtonElement).click();
    await settle();
    expect(current()).toBe(1);
    (document.querySelector('[data-reel-carousel-prev]') as HTMLButtonElement).click();
    await settle();
    expect(current()).toBe(0);
    expect(document.querySelector('[data-reel-carousel-prev]')).toBeNull();
  });

  it('a mouse drag steps the media, and the click it ends with is not a tap', async () => {
    const { current, frame } = await render();
    const pointer = (type: string, x: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerType: 'mouse',
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: x,
        clientY: 400,
      });
    frame.dispatchEvent(pointer('pointerdown', 300));
    window.dispatchEvent(pointer('pointermove', 200));
    window.dispatchEvent(pointer('pointermove', 100));
    window.dispatchEvent(pointer('pointerup', 100));
    // The browser dispatches the click in the same task as the pointerup. The document's link
    // handler (capture) must never see it live, or a drag ending on a caption's link would open
    // it: the window's capture stops it before the document.
    let seenByDocument: boolean | null = null;
    const documentHandler = (e: Event) => (seenByDocument = e.defaultPrevented);
    document.addEventListener('click', documentHandler, true);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    document.querySelector('[data-reel-slide] [data-reel-caption]')!.dispatchEvent(click);
    document.removeEventListener('click', documentHandler, true);
    expect(click.defaultPrevented).toBe(true);
    expect(seenByDocument).toBeNull();
    await settle();
    expect(current()).toBe(1);
    // The next click is a tap again.
    const next = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    document.querySelector('[data-reel-slide]')!.dispatchEvent(next);
    expect(next.defaultPrevented).toBe(false);
  });

  it('a mouse drag whose pointerup was lost (a context menu) is cancelled on the next move', async () => {
    const { current, frame } = await render();
    const pointer = (type: string, x: number, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerType: 'mouse',
        button: 0,
        buttons,
        clientX: x,
        clientY: 400,
      });
    frame.dispatchEvent(pointer('pointerdown', 300, 1));
    window.dispatchEvent(pointer('pointermove', 100, 1));
    // The button came up elsewhere: the next move carries no button.
    window.dispatchEvent(pointer('pointermove', 50, 0));
    window.dispatchEvent(pointer('pointerup', 50, 0));
    await settle();
    expect(current()).toBe(0);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    document.querySelector('[data-reel-slide]')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });

  it('a drag that makes no click does not swallow the next real tap', async () => {
    const { frame } = await render();
    const pointer = (type: string, x: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerType: 'mouse',
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: x,
        clientY: 400,
      });
    frame.dispatchEvent(pointer('pointerdown', 300));
    window.dispatchEvent(pointer('pointermove', 100));
    window.dispatchEvent(pointer('pointerup', 100));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const tap = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    document.querySelector('[data-reel-slide]')!.dispatchEvent(tap);
    expect(tap.defaultPrevented).toBe(false);
  });

  it("the rail's save and information are every media's: a picture has them as a video does", async () => {
    const { key } = await render();
    const tool = (name: string) => document.querySelector(`[data-reel-slide="car"] [${name}]`);
    expect(tool('data-reel-save'), 'the save is a row of the menu, closed by default').toBeNull();
    await openMenu();
    expect(tool('data-reel-save'), 'a picture offers its save').not.toBeNull();
    expect(tool('data-reel-info'), 'and its information').not.toBeNull();
    await key('ArrowRight');
    await openMenu();
    expect(tool('data-reel-save'), 'a video keeps its save').not.toBeNull();
    expect(tool('data-reel-info')).not.toBeNull();
  });

  it('the information button opens the lightbox panel for the media on show, and its close ends it', async () => {
    await render();
    await openMenu();
    const info = document.querySelector<HTMLButtonElement>('[data-reel-info]')!;
    expect(info.getAttribute('role')).toBe('menuitem');
    expect(infoOpen()).toBe(false);
    info.click();
    await settle();
    expect(infoOpen()).toBe(true);
    expect(
      document.querySelector('[data-reel-more-menu]'),
      'the menu closed on the row'
    ).toBeNull();
    const panel = document.querySelector('[data-media-info-panel]');
    expect(panel).not.toBeNull();
    expect(panel!.textContent).toContain('p1.jpg');
    panel!.querySelector<HTMLButtonElement>('button')!.click();
    await settle();
    // The panel leaves with a transition, so the slide's state is what says it is closed.
    expect(infoOpen()).toBe(false);
  });

  describe('with the information panel open', () => {
    const openPanel = async () => {
      await openMenu();
      document.querySelector<HTMLButtonElement>('[data-reel-info]')!.click();
      await settle();
    };
    const isOpen = () => infoOpen();

    it('Escape closes ONLY the panel, then the next Escape closes the viewer', async () => {
      const { onClose, key } = await render();
      await openPanel();
      expect(isOpen()).toBe(true);
      await key('Escape');
      expect(isOpen(), 'the panel closed').toBe(false);
      expect(onClose, 'the viewer stayed').not.toHaveBeenCalled();
      await key('Escape');
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('Back closes ONLY the panel: the newest history entry is the panel own', async () => {
      const { onClose } = await render();
      const before = vi.mocked(pushHistoryOverlay).mock.calls.length;
      await openPanel();
      const pushed = vi.mocked(pushHistoryOverlay).mock.calls.slice(before);
      // The menu held an entry that its row closed; the panel's is the newest.
      (pushed.at(-1)![0] as () => void)();
      await settle();
      expect(isOpen()).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('the arrow keys never page the viewer under it', async () => {
      const { key, current } = await render();
      await openPanel();
      await key('ArrowRight');
      await key('ArrowDown');
      expect(current(), 'no media step').toBe(0);
      expect(document.querySelector('[data-reel-slide="car"]')).not.toBeNull();
    });

    it('a touch or a wheel on the panel is the panel own: the pager never hears it', async () => {
      await render();
      await openPanel();
      const panel = document.querySelector('[data-media-info-panel]')!;
      const heard = vi.fn();
      document.querySelector('[data-reel-viewer]')!.addEventListener('wheel', heard);
      document.querySelector('[data-reel-viewer]')!.addEventListener('touchstart', heard);
      panel.dispatchEvent(new Event('wheel', { bubbles: true }));
      panel.dispatchEvent(new Event('touchstart', { bubbles: true }));
      expect(heard).not.toHaveBeenCalled();
    });
  });

  it("the rail's save on a picture saves THAT picture of the post", async () => {
    saveReel.mockClear();
    const { key } = await render();
    await openMenu();
    document.querySelector<HTMLButtonElement>('[data-reel-slide="car"] [data-reel-save]')!.click();
    await settle();
    expect(saveReel).toHaveBeenCalledTimes(1);
    const saved = saveReel.mock.calls[0][0] as { id: string; mediaIndex: number };
    expect(saved.id).toBe('car');
    expect(saved.mediaIndex).toBe(0);
    await key('ArrowRight');
    await key('ArrowRight');
    saveReel.mockClear();
    await openMenu();
    document.querySelector<HTMLButtonElement>('[data-reel-slide="car"] [data-reel-save]')!.click();
    await settle();
    expect((saveReel.mock.calls[0][0] as { mediaIndex: number }).mediaIndex).toBe(2);
  });
});
