// @vitest-environment happy-dom
/**
 * "TOUT MARQUER COMME LU" ON THE DISCUSSIONS AND COMMUNITIES LISTS (owner, 2026-12-09).
 *
 * Offered only while the list holds an unread item, absent before the session (no handler), and one
 * press calls the handler once.
 */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';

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
import type { Conversation } from '$lib/types';
import Sidebar from './Sidebar.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];
afterAll(adoptTransitionAnimations());
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const workspaces = [
  { id: 'w1', name: 'Alpha', avatarUserId: 'u', channels: [{ id: 'channel-a1', name: 'general' }] },
];

function mountSidebar(
  viewMode: 'chat' | 'communities',
  conversations: SvelteMap<string, Conversation>,
  handlers: { onMarkAllDiscussionsRead?: () => void; onMarkAllCommunitiesRead?: () => void }
) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Sidebar, {
    target,
    props: {
      viewMode,
      activeSidebarTab: 'discussions',
      conversations,
      channelWorkspaces: workspaces,
      selectedContact: null,
      onAddContact: async () => ({ ok: true }) as never,
      onCreateGroup: async () => ({ ok: true }) as never,
      onSelectConversation: () => {},
      currentUserId: 'me',
      ...handlers,
    },
  });
  mounted.push(() => unmount(app));
  flushSync();
}

const pill = () => document.querySelector<HTMLButtonElement>('[data-mark-all-read]');
const dm = (unread: number) =>
  new SvelteMap<string, Conversation>([
    [
      'me::peer',
      {
        id: 'me::peer',
        name: 'me::peer',
        messages: [],
        unreadCount: unread,
      } as unknown as Conversation,
    ],
  ]);

describe('Discussions: Tout marquer comme lu', () => {
  it('is absent with nothing unread, and without a handler', () => {
    mountSidebar('chat', dm(0), { onMarkAllDiscussionsRead: vi.fn() });
    expect(pill()).toBeNull();
    document.body.innerHTML = '';
    mountSidebar('chat', dm(2), {});
    expect(pill()).toBeNull();
  });

  it('is offered with an unread discussion and calls the handler once', () => {
    const onMarkAllDiscussionsRead = vi.fn();
    mountSidebar('chat', dm(2), { onMarkAllDiscussionsRead });
    expect(pill()?.textContent?.trim()).toBe(m.chat_mark_all_read());
    pill()!.click();
    expect(onMarkAllDiscussionsRead).toHaveBeenCalledTimes(1);
  });
});

describe('Communautes: Tout marquer comme lu', () => {
  const salon = (unread: number) =>
    new SvelteMap<string, Conversation>([
      [
        'channel-a1',
        {
          id: 'channel-a1',
          name: 'channel-a1',
          messages: [],
          unreadCount: unread,
        } as unknown as Conversation,
      ],
    ]);

  it('is absent when no community has a badge', () => {
    mountSidebar('communities', salon(0), { onMarkAllCommunitiesRead: vi.fn() });
    expect(pill()).toBeNull();
  });

  it('is offered with an unread salon and calls the handler once', () => {
    const onMarkAllCommunitiesRead = vi.fn();
    mountSidebar('communities', salon(3), { onMarkAllCommunitiesRead });
    expect(pill()).not.toBeNull();
    pill()!.click();
    expect(onMarkAllCommunitiesRead).toHaveBeenCalledTimes(1);
  });
});
