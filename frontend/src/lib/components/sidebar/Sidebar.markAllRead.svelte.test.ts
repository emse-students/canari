// @vitest-environment happy-dom
/**
 * "TOUT MARQUER COMME LU" ON THE DISCUSSIONS AND COMMUNITIES LISTS (owner, 2026-12-09).
 *
 * A HEADER ICON, NEVER A LIST ROW (owner, 2026-12-10): the row appeared with every unread message and
 * pushed the list down. The button is always in the header next to the "+", disabled while nothing is
 * unread (so its presence never changes), absent before the session (no handler), and one press calls
 * the handler once.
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
  handlers: { onMarkAllDiscussionsRead?: () => void; onMarkAllCommunitiesRead?: () => void },
  extra: Record<string, unknown> = {}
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
      ...extra,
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

const header = () => document.querySelector<HTMLElement>('[data-sidebar-search-input]');

describe('Discussions: Tout marquer comme lu', () => {
  it('is absent without a handler', () => {
    mountSidebar('chat', dm(2), {});
    expect(pill()).toBeNull();
  });

  it('is a header control beside the "+", and no list-flow row remains', () => {
    mountSidebar('chat', dm(2), { onMarkAllDiscussionsRead: vi.fn() });
    expect(pill()).not.toBeNull();
    expect(document.querySelector('[data-mark-all-read-row]')).toBeNull();
    const plus = document.querySelector(
      '[data-guide-anchor="chat.new"], button[aria-label="' + m.chat_new_discussion_label() + '"]'
    );
    expect(plus).not.toBeNull();
    expect(pill()!.parentElement).toBe(plus!.parentElement);
    expect(pill()!.closest('.overflow-y-auto')).toBeNull();
  });

  it('is disabled with nothing unread and enabled otherwise, and stays the same element', () => {
    const conversations = dm(0);
    mountSidebar('chat', conversations, { onMarkAllDiscussionsRead: vi.fn() });
    const before = pill()!;
    const siblingsBefore = before.parentElement!.children.length;
    expect(before.disabled).toBe(true);
    for (const [k, v] of dm(2)) conversations.set(k, v);
    flushSync();
    // Structural no-shift: the same node, the same sibling count, and no row in the list flow.
    expect(pill()).toBe(before);
    expect(before.parentElement!.children.length).toBe(siblingsBefore);
    expect(before.disabled).toBe(false);
    expect(document.querySelector('[data-mark-all-read-row]')).toBeNull();
    expect(header()).not.toBeNull();
  });

  it('calls the handler once, labelled by the Paraglide message', () => {
    const onMarkAllDiscussionsRead = vi.fn();
    mountSidebar('chat', dm(2), { onMarkAllDiscussionsRead });
    expect(pill()!.getAttribute('aria-label')).toBe(m.chat_mark_all_read());
    pill()!.click();
    expect(onMarkAllDiscussionsRead).toHaveBeenCalledTimes(1);
  });
});

describe('Discussions: the button offers only what the press would change', () => {
  it('is disabled when the only count is an undated row ahead of the server clock', () => {
    const map = new SvelteMap<string, Conversation>([
      [
        'me::peer',
        {
          id: 'me::peer',
          name: 'me::peer',
          unreadCount: 1,
          messages: [
            {
              id: 'u',
              senderId: 'peer',
              content: 'x',
              timestamp: new Date(9_000_000_000_000),
              isOwn: false,
            },
          ],
        } as unknown as Conversation,
      ],
    ]);
    mountSidebar('chat', map, { onMarkAllDiscussionsRead: vi.fn() });
    expect(pill()!.disabled).toBe(true);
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

  it('is disabled when no community has a badge', () => {
    mountSidebar('communities', salon(0), { onMarkAllCommunitiesRead: vi.fn() });
    expect(pill()!.disabled).toBe(true);
  });

  it('is offered with an unread salon and calls the handler once', () => {
    const onMarkAllCommunitiesRead = vi.fn();
    mountSidebar('communities', salon(3), { onMarkAllCommunitiesRead });
    expect(pill()).not.toBeNull();
    pill()!.click();
    expect(onMarkAllCommunitiesRead).toHaveBeenCalledTimes(1);
  });

  it('sits in the community header, never in the list flow', () => {
    mountSidebar(
      'communities',
      salon(3),
      { onMarkAllCommunitiesRead: vi.fn() },
      { selectedCommunityWorkspaceId: 'w1' }
    );
    expect(document.querySelectorAll('[data-mark-all-read]')).toHaveLength(1);
    expect(pill()!.closest('[data-community-header]')).not.toBeNull();
    expect(document.querySelector('[data-mark-all-read-row]')).toBeNull();
  });
});
