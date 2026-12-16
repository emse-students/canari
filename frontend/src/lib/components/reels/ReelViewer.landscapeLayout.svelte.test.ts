// @vitest-environment happy-dom
/**
 * THE VIEWER TURNED ON A PHONE (owner, 2026-12-14; docs/wiki/frontend/modules/reels.md): the order tabs
 * and the status bar are gone, the action column leaves the bottom for the side (vertically
 * centred, inside the safe area), and the seek line sits on the picture's own bottom edge. Portrait
 * keeps the tabs, the bottom column and the safe-area line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

vi.mock('$lib/utils/appVersion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/appVersion')>()),
  isAndroidTauriRuntime: () => true,
  isIosTauriRuntime: () => false,
}));
vi.mock('$lib/reels/reelPreload', () => ({
  worthPreloading: () => true,
  ReelPreload: class {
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
vi.mock('$lib/utils/historyOverlayStack', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/historyOverlayStack')>()),
  pushHistoryOverlay: vi.fn(),
  closeHistoryOverlayFromUi: vi.fn((close: () => void) => close()),
}));

import ReelViewer from './ReelViewer.svelte';
import type { PostEntity } from '$lib/posts/api';
import {
  resetScreenOrientationForTest,
  viewportOrientation,
} from '$lib/mobile/screenOrientation.svelte';
import { resetStatusBarForTest } from '$lib/mobile/nativeStatusBar';
import { resetMediaSizeCacheForTests } from '$lib/utils/mediaSizeCache';

type Win = Window & {
  canariOrientation?: { set: (m: string) => void };
  canariTheme?: { set: (t: string) => void; setStatusBarHidden: (h: boolean) => void };
};

const LAND: PostEntity = {
  id: 'la',
  kind: 'reel',
  markdown: 'caption',
  mentions: [],
  links: [],
  media: [
    {
      type: 'video',
      mediaId: 'm-la',
      key: 'k',
      iv: 'i',
      mimeType: 'video/mp4',
      size: 1,
      width: 1920,
      height: 1080,
    },
  ],
  images: [],
  polls: [],
  authorFirstName: 'Ada',
  authorLastName: 'L',
  createdAt: '2026-10-01T00:00:00Z',
  publishedAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
} as PostEntity;

const mounted: Record<string, unknown>[] = [];
let bar: boolean[];

async function settle() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
}

async function render() {
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(
    mount(ReelViewer, {
      target,
      props: {
        startPost: LAND,
        onClose: vi.fn(),
        loadPage: vi.fn(async () => []),
        orderChoice: { value: 'ranked', onChange: vi.fn() },
      },
    })
  );
  await settle();
}

const q = (sel: string) => document.querySelector(sel);

beforeEach(() => {
  resetScreenOrientationForTest();
  resetMediaSizeCacheForTests();
  resetStatusBarForTest();
  bar = [];
  (window as Win).canariOrientation = { set: () => {} };
  (window as Win).canariTheme = { set: () => {}, setStatusBarHidden: (h) => bar.push(h) };
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }));
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  delete (window as Win).canariOrientation;
  delete (window as Win).canariTheme;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the viewer in portrait', () => {
  it('keeps the tabs, the bottom column and the safe-area seek line', async () => {
    await render();
    expect(q('[data-reel-order]')).not.toBeNull();
    expect(q('[data-reel-rail-zone="bottom"]')).not.toBeNull();
    expect(q('[data-reel-rail-zone="side"]')).toBeNull();
    expect(bar).toEqual([]);
  });
});

describe('the viewer turned on a phone', () => {
  beforeEach(() => {
    viewportOrientation.landscape = true;
  });

  it('hides the order tabs and the status bar', async () => {
    await render();
    expect(q('[data-reel-order]')).toBeNull();
    expect(bar).toEqual([true]);
  });

  it('shows the status bar again when the viewer closes', async () => {
    await render();
    unmount(mounted.pop()!);
    await settle();
    expect(bar).toEqual([true, false]);
  });

  it('puts the column at the side, centred, inside the right safe area', async () => {
    await render();
    const zone = q('[data-reel-rail-zone="side"]')!;
    expect(zone).not.toBeNull();
    expect(zone.className).toContain('inset-y-0');
    expect(zone.className).toContain('items-center');
    expect(zone.className).toContain('var(--safe-area-inset-right');
    expect(zone.hasAttribute('style')).toBe(false);
    expect(q('[data-reel-rail-zone="bottom"]')).toBeNull();
    // Heart, comments, share and "..." only.
    expect(zone.querySelectorAll('[data-reel-rail] button').length).toBeLessThanOrEqual(4);
  });

  it('keeps the caption in the frame when no side margin is wide enough', async () => {
    await render();
    expect(q('[data-reel-caption-zone="frame"]')).not.toBeNull();
  });
});
