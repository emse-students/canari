// @vitest-environment happy-dom
/**
 * THE CHAT LIST'S FILTER FIELD (owner, 2026-12-08): typing swaps the conversation tiles for the
 * results of the universal search's Discussions provider, in place; clearing (the button or Escape)
 * brings the tiles back and drops the decrypted index.
 */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';

const wiring = vi.hoisted(() => ({
  close: vi.fn(),
  search: vi.fn(async ({ query }: { query: string }) => ({
    hits: [
      { key: 'conversation/alice', title: `name:${query}`, open: () => {} },
      { key: 'message/alice/m1', title: 'Alice', snippet: { text: 'hello', ranges: [] } },
    ],
  })),
}));
vi.mock('$lib/search/wiring', () => ({
  wireDiscussionsSearch: () => ({
    provider: { section: 'discussions', source: 'device', search: wiring.search },
    close: wiring.close,
  }),
}));
vi.mock('$lib/stores/globalChatSingleton.svelte', async () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: (await import('./globalChannelsStub')).globalChannelsStub(),
  globalNotifs: {},
}));
vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));

import { flushSync, mount, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { seedUserDisplayName } from '$lib/utils/users/displayName';
import type { Conversation } from '$lib/types';
import Sidebar from './Sidebar.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

const mounted: (() => void)[] = [];
afterAll(adoptTransitionAnimations());
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  wiring.close.mockClear();
  wiring.search.mockClear();
});

function mountSidebar() {
  seedUserDisplayName('alice', 'alice', 'alice');
  const alice = {
    id: 'alice',
    name: 'alice',
    contactName: 'alice',
    conversationType: 'direct',
    directPeerId: 'alice',
    messages: [],
    lifecycle: 'active',
    mlsStateHex: null,
    unreadCount: 0,
    lastMessageAt: 1,
    hasRealMessage: true,
  } as Conversation;
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Sidebar, {
    target,
    props: {
      conversations: new SvelteMap([[alice.id, alice]]),
      selectedContact: null,
      onAddContact: async () => ({ ok: true }) as never,
      onCreateGroup: async () => ({ ok: true }) as never,
      onSelectConversation: () => {},
      currentUserId: 'me',
    },
  });
  mounted.push(() => unmount(app));
  flushSync();
  return target;
}

const input = (t: HTMLElement) =>
  t.querySelector('[data-sidebar-search-input]') as HTMLInputElement;
async function type(t: HTMLElement, value: string) {
  input(t).value = value;
  input(t).dispatchEvent(new Event('input', { bubbles: true }));
  await vi.waitFor(() => {
    flushSync();
    expect(wiring.search).toHaveBeenCalled();
  });
}
const settled = () => new Promise((r) => setTimeout(r, 0));

describe('the chat list filter field', () => {
  it('swaps the tiles for the results while typing, names row first', async () => {
    const t = mountSidebar();
    expect(t.querySelector('[data-conversation-tile]')).not.toBeNull();
    await type(t, 'al');
    await settled();
    flushSync();
    expect(t.querySelector('[data-conversation-tile]')).toBeNull();
    const rows = [...t.querySelectorAll('[data-chat-search-results] [data-search-hit]')];
    expect(rows.map((r) => r.textContent?.trim().slice(0, 8))).toEqual(['name:al', 'Alice he']);
    expect(wiring.search).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'al' }));
  });

  it('ends with a row that searches the same words everywhere', async () => {
    const t = mountSidebar();
    await type(t, 'al x');
    await settled();
    flushSync();
    const link = t.querySelector('[data-chat-search-everywhere]');
    expect(link?.getAttribute('href')).toBe('/posts?q=al%20x');
    expect(link?.textContent).toContain('al x');
  });

  it('the clear button brings the conversations back and drops the index', async () => {
    const t = mountSidebar();
    await type(t, 'al');
    await settled();
    flushSync();
    (t.querySelector('[data-sidebar-search-clear]') as HTMLElement).click();
    flushSync();
    expect(input(t).value).toBe('');
    expect(t.querySelector('[data-chat-search-results]')).toBeNull();
    expect(t.querySelector('[data-conversation-tile]')).not.toBeNull();
    await settled();
    expect(wiring.close).toHaveBeenCalled();
  });

  it('Escape clears the words', async () => {
    const t = mountSidebar();
    await type(t, 'al');
    await settled();
    flushSync();
    input(t).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(t.querySelector('[data-chat-search-results]')).toBeNull();
  });
});
