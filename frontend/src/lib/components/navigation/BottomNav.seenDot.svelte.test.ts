// @vitest-environment happy-dom
/**
 * The bottom bar draws a yellow dot for a SEEN badge and a red one for a NEW badge (owner,
 * 2026-12-08), with the matching accessible label.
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

describe('BottomNav seen dot', () => {
  it('draws a yellow dot for a seen badge', async () => {
    badge.kind = 'seen';
    const container = draw();
    const dot = container.querySelector('[data-badge-kind]');
    expect(dot?.getAttribute('data-badge-kind')).toBe('seen');
    expect(dot?.className).toContain('bg-accent');
    expect(dot?.className).not.toContain('bg-red-500');
  });

  it('draws a red dot for a new badge', async () => {
    badge.kind = 'new';
    const container = draw();
    const dot = container.querySelector('[data-badge-kind]');
    expect(dot?.getAttribute('data-badge-kind')).toBe('new');
    expect(dot?.className).toContain('bg-red-500');
  });
});
