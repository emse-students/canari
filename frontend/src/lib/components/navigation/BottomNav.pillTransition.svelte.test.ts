// @vitest-environment happy-dom
/**
 * A swipe between pages made the bottom bar blink (2026-12-09): the pill's background faded while the glyph's colour
 * flipped at once, so the new tab's ink glyph vanished on a bare bar. The colour must ride the same transition.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const badge = vi.hoisted(() => ({ kind: 'seen' as 'seen' | 'new' | 'none' }));
vi.mock('$lib/navigation/placeBadge.svelte', () => ({
  placeBadge: (id: string) =>
    id === 'chat' && badge.kind !== 'none'
      ? { kind: badge.kind, count: 3 }
      : { kind: 'none', count: 0 },
  placeBadgeLabel: () => 'label',
}));
vi.mock('$lib/mail/mailClient.svelte', () => ({
  mailTabVisible: () => false,
  watchMailTab: () => {},
  mailInboxUnread: () => 0,
  mailInboxKnown: () => false,
}));
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/posts') } }));
vi.mock('$lib/actions/preloadRouteOnView', () => ({ preloadRouteOnView: () => ({}) }));
vi.mock('$lib/guidance/guideAnchors.svelte', () => ({ guideAnchor: () => ({}) }));

import BottomNav from './BottomNav.svelte';

const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});
function draw(): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(BottomNav, { target });
  flushSync();
  cleanup.push(() => {
    void unmount(app);
    target.remove();
  });
  return target;
}

describe('BottomNav pill transition', () => {
  it('fades the glyph colour with the background, on the same duration, so the two never disagree', () => {
    badge.kind = 'none';
    const pill = draw().querySelector('[data-active-pill]');
    expect(pill?.className).toContain('motion-safe:transition-[transform,background-color,color]');
    expect(pill?.className).toContain('motion-safe:duration-200');
  });
});
