// @vitest-environment happy-dom
/**
 * "MARQUER TOUT COMME LU" ON A COMMUNITY ICON (user, 2026-10-13): a long press under a finger, a
 * right click with a mouse, as on Discord. The rail is a `svelte-dnd-action` zone too, so what is
 * worth pinning is the boundary with the reorder: a hold the drag took opens nothing, a hold that
 * becomes a drag closes the menu, and the click that ends a hold never switches community.
 */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';

// Same import-cycle break as `Sidebar.creationRefusal.svelte.test.ts`.
vi.mock('$lib/stores/globalChatSingleton.svelte', async () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: (await import('./globalChannelsStub')).globalChannelsStub(),
  globalNotifs: {},
}));

import { flushSync, mount, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { TRIGGERS } from 'svelte-dnd-action';
import type { Conversation } from '$lib/types';
import Sidebar from './Sidebar.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { LONG_PRESS_MS } from '$lib/actions/longPress';
import { historyOverlayStackDepth, initHistoryOverlayStack } from '$lib/utils/historyOverlayStack';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];
afterAll(adoptTransitionAnimations());
afterEach(() => {
  vi.useRealTimers();
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const alpha = {
  id: 'w1',
  name: 'Alpha',
  avatarUserId: 'u',
  channels: [
    { id: 'channel_a1', name: 'general' },
    { id: 'channel_a2', name: 'random' },
  ],
};
const beta = { id: 'w2', name: 'Beta', avatarUserId: 'u', channels: [] };

function mountRail(conversations = new SvelteMap<string, Conversation>(), withHandler = true) {
  const onMarkCommunityRead = vi.fn();
  const onSelectCommunity = vi.fn();
  const onReorderCommunities = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Sidebar, {
    target,
    props: {
      viewMode: 'communities',
      conversations,
      channelWorkspaces: [alpha, beta],
      selectedContact: null,
      onAddContact: async () => ({ ok: true }) as never,
      onCreateGroup: async () => ({ ok: true }) as never,
      onSelectConversation: () => {},
      onSelectCommunity,
      onReorderCommunities,
      ...(withHandler ? { onMarkCommunityRead } : {}),
      currentUserId: 'me',
    },
  });
  mounted.push(() => unmount(app));
  flushSync();
  return { onMarkCommunityRead, onSelectCommunity, onReorderCommunities };
}

const railButton = (name: string) =>
  Array.from(document.querySelectorAll('button')).find((b) =>
    b.getAttribute('aria-label')?.startsWith(name)
  )!;
const menu = () => document.querySelector<HTMLElement>('[data-community-menu]');
const markItem = () => menu()?.querySelector<HTMLButtonElement>('[role="menuitem"]') ?? null;
const railZone = () => railButton('Alpha').parentElement!.parentElement!;

function rightClick(el: Element) {
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  flushSync();
}

function touchHold(el: Element) {
  vi.useFakeTimers();
  el.dispatchEvent(
    Object.assign(new Event('pointerdown', { bubbles: true }), {
      pointerType: 'touch',
      button: 0,
      clientX: 0,
      clientY: 0,
    })
  );
  vi.advanceTimersByTime(LONG_PRESS_MS + 20);
  flushSync();
}

function unread(): SvelteMap<string, Conversation> {
  return new SvelteMap([['channel_a2', { id: 'channel_a2', unreadCount: 3 } as Conversation]]);
}

describe('community rail menu', () => {
  it('a right click opens it, and picking the entry marks THAT community, once', () => {
    const { onMarkCommunityRead, onSelectCommunity } = mountRail(unread());
    rightClick(railButton('Alpha'));

    expect(menu()?.getAttribute('aria-label')).toBe(
      m.sidebar_community_menu_label({ name: 'Alpha' })
    );
    expect(markItem()?.textContent?.trim()).toBe(m.sidebar_community_mark_read());
    expect(markItem()?.getAttribute('aria-disabled')).toBe('false');

    markItem()!.click();
    flushSync();
    expect(onMarkCommunityRead).toHaveBeenCalledExactlyOnceWith('w1');
    expect(menu()).toBeNull();
    expect(onSelectCommunity).not.toHaveBeenCalled();
  });

  it('a touch hold opens it, and the click ending the hold does not switch community', () => {
    const { onSelectCommunity } = mountRail(unread());
    touchHold(railButton('Beta'));
    expect(menu()?.getAttribute('aria-label')).toBe(
      m.sidebar_community_menu_label({ name: 'Beta' })
    );

    // What `svelte-dnd-action` dispatches on `touchend` for a zone that prevented the touchstart.
    railButton('Beta').dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
    flushSync();
    expect(onSelectCommunity).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });

  it('offers the entry greyed and inert when nothing in the community is unread', () => {
    const { onMarkCommunityRead } = mountRail();
    rightClick(railButton('Beta'));
    expect(markItem()?.getAttribute('aria-disabled')).toBe('true');
    markItem()!.click();
    flushSync();
    expect(onMarkCommunityRead).not.toHaveBeenCalled();
  });

  it('a hold the drag already took opens nothing', () => {
    mountRail(unread());
    railZone().dispatchEvent(
      new CustomEvent('consider', {
        detail: { items: [alpha, beta], info: { trigger: TRIGGERS.DRAG_STARTED, id: 'w1' } },
      })
    );
    touchHold(railButton('Alpha'));
    expect(menu()).toBeNull();
  });

  it('a hold that becomes a drag closes the menu - it is a reorder now', () => {
    mountRail(unread());
    touchHold(railButton('Alpha'));
    expect(menu()).not.toBeNull();
    railZone().dispatchEvent(
      new CustomEvent('consider', {
        detail: { items: [alpha, beta], info: { trigger: TRIGGERS.DRAG_STARTED, id: 'w1' } },
      })
    );
    flushSync();
    expect(menu()).toBeNull();
  });

  it('Escape closes it, from the focused entry, and hands focus back to the icon', () => {
    mountRail(unread());
    rightClick(railButton('Alpha'));
    // The keyboard lands in the menu, so Escape comes from the entry and bubbles to the menu.
    expect(document.activeElement).toBe(markItem());
    markItem()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(railButton('Alpha'));
  });

  it('the system Back closes it, and it holds no history entry once closed', () => {
    mounted.push(initHistoryOverlayStack());
    mountRail(unread());
    rightClick(railButton('Alpha'));
    expect(historyOverlayStackDepth()).toBe(1);

    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    flushSync();
    expect(menu()).toBeNull();
    expect(historyOverlayStackDepth()).toBe(0);
  });

  it('is not offered where no handler is wired', () => {
    mountRail(unread(), false);
    rightClick(railButton('Alpha'));
    expect(menu()).toBeNull();
    expect(railButton('Alpha').hasAttribute('aria-haspopup')).toBe(false);
  });
});

describe('community rail reorder', () => {
  it('follows the zone while dragging and persists the order it was dropped in', () => {
    const { onReorderCommunities } = mountRail();
    const zone = railZone();
    const order = () =>
      Array.from(zone.querySelectorAll('button'), (b) => b.getAttribute('aria-label')?.[0]);
    const fire = (type: 'consider' | 'finalize', trigger: string) => {
      zone.dispatchEvent(
        new CustomEvent(type, {
          detail: { items: [beta, alpha], info: { trigger, id: 'w2', source: 'pointer' } },
        })
      );
      flushSync();
    };

    fire('consider', TRIGGERS.DRAGGED_OVER_INDEX);
    expect(order()).toEqual(['B', 'A']);
    expect(onReorderCommunities).not.toHaveBeenCalled();

    fire('finalize', TRIGGERS.DROPPED_INTO_ZONE);
    expect(onReorderCommunities).toHaveBeenCalledExactlyOnceWith([beta, alpha]);
  });
});

describe('community name header', () => {
  it('is a plain header of the panel: one bottom rule, no box, no glass, the 16px gutter', () => {
    mountRail();
    const header = document.querySelector<HTMLElement>('[data-community-header]')!;
    const cls = header.className.split(/\s+/);
    expect(cls).toContain('bg-cn-surface');
    expect(cls).toContain('border-b');
    expect(cls).toContain('px-4');
    expect(cls).not.toContain('glass-chrome');
    expect(cls).not.toContain('border');
    expect(cls).not.toContain('border-x-0');
  });
});
