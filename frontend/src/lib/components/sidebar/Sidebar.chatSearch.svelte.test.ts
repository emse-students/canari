// @vitest-environment happy-dom
/**
 * THE CHAT LIST'S FILTER FIELD (owner, 2026-12-08): typing swaps the conversation tiles for the
 * results of the universal search's Discussions provider, in place; clearing (the button or Escape)
 * brings the tiles back and drops the decrypted index.
 */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';

const wiring = vi.hoisted(() => ({
  close: vi.fn(),
  /** The in-place opener the Sidebar hands the real wiring (third argument). */
  openInPlace: undefined as undefined | ((id: string, messageId?: string) => boolean),
  people: vi.fn(async (_q?: unknown) => ({
    hits: [{ key: 'bob', title: 'Bob Martin', avatarUserId: 'bob' }] as {
      key: string;
      title: string;
      avatarUserId: string;
      open?: () => void;
    }[],
  })),
  search: vi.fn(async ({ query }: { query: string }) => ({
    hits: [
      { key: 'conversation/alice', title: `name:${query}`, open: () => {} },
      { key: 'message/alice/m1', title: 'Alice', snippet: { text: 'hello', ranges: [] } },
    ],
  })),
}));
vi.mock('$lib/search/wiring', () => ({
  wireDiscussionsSearch: (
    _changed: () => void,
    start: (peerId: string) => void,
    openInPlace?: (id: string, messageId?: string) => boolean
  ) => {
    wiring.openInPlace = openInPlace;
    return {
      provider: { section: 'discussions', source: 'device', search: wiring.search },
      people: {
        section: 'people',
        source: 'server',
        search: async (q: unknown) => {
          const a = await wiring.people(q as never);
          return { hits: a.hits.map((h) => ({ ...h, open: () => start(h.key) })) };
        },
      },
      close: wiring.close,
    };
  },
}));
vi.mock('$lib/stores/globalChatSingleton.svelte', async () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: (await import('./globalChannelsStub')).globalChannelsStub(),
  globalNotifs: {},
}));
// The presence poll asks /api/presence at once now that nothing waits on /api/version (legacy sweep):
// these cases are about the list, not the network, so the poll is a no-op like in the chat tests.
vi.mock('$lib/stores/presenceStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/presenceStore')>()),
  watchUsers: () => {},
  unwatchUsers: () => {},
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

function mountSidebar(
  onAddContact: (id: string) => Promise<unknown> = async () => ({ ok: true }),
  onSelectConversation: (id: string) => void = () => {}
) {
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
      onAddContact: onAddContact as never,
      onCreateGroup: async () => ({ ok: true }) as never,
      onSelectConversation,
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

describe('the gap under the search row', () => {
  it('the list adds no top padding of its own: the row meets the search row at its standard gap', () => {
    const t = mountSidebar();
    const list = t.querySelector('[data-conversation-tile]')!.closest('.overflow-y-auto')!;
    // THE CAUSE OF THE 2026-12-09 BAND: the list wore p-2.5 on top of the search row's own bottom
    // padding (and the tile's inner space), stacking three paddings under the field.
    expect(list.classList.contains('pt-0')).toBe(true);
    expect(list.classList.contains('p-2.5')).toBe(false);
    expect(list.classList.contains('pt-2.5')).toBe(false);
  });
});

describe('a tap on a conversation hit (owner, 1.9.2: "the tap does nothing")', () => {
  it('opens a conversation this page holds in place: selected at once, no pending ask written', async () => {
    sessionStorage.clear();
    const picked: string[] = [];
    const t = mountSidebar(undefined, (id) => picked.push(id));
    await type(t, 'al');
    expect(wiring.openInPlace).toBeTypeOf('function');
    expect(wiring.openInPlace!('alice')).toBe(true);
    expect(picked).toEqual(['alice']);
    // A stored ask is what replayed later as `from=pending-open` after a tab switch.
    expect(sessionStorage.length).toBe(0);
  });

  it('declines a conversation this page does not hold, so the landing path takes the ask', async () => {
    const picked: string[] = [];
    const t = mountSidebar(undefined, (id) => picked.push(id));
    await type(t, 'al');
    expect(wiring.openInPlace!('ghost')).toBe(false);
    expect(picked).toEqual([]);
  });
});

describe('the chat list filter field', () => {
  it('swaps the tiles for the results while typing, names row first', async () => {
    const t = mountSidebar();
    expect(t.querySelector('[data-conversation-tile]')).not.toBeNull();
    await type(t, 'al');
    await settled();
    flushSync();
    expect(t.querySelector('[data-conversation-tile]')).toBeNull();
    const rows = [...t.querySelectorAll('[data-chat-search-results] [data-search-hit]')].filter(
      (r) => !r.closest('[data-chat-search-people]')
    );
    expect(rows.map((r) => r.textContent?.trim().slice(0, 8))).toEqual(['name:al', 'Alice he']);
    expect(wiring.search).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'al' }));
  });

  it('ends with a row that searches the same words everywhere', async () => {
    const t = mountSidebar();
    await type(t, 'al x');
    await settled();
    flushSync();
    const link = t.querySelector('[data-chat-search-everywhere]');
    expect(link?.getAttribute('href')).toBe('/search?q=al%20x');
    expect(link?.textContent).toContain('al x');
  });

  it('the clear button brings the conversations back and drops the index', async () => {
    const t = mountSidebar();
    await type(t, 'al');
    await settled();
    flushSync();
    (t.querySelector('[data-search-row-clear]') as HTMLElement).click();
    flushSync();
    expect(input(t).value).toBe('');
    expect(t.querySelector('[data-chat-search-results]')).toBeNull();
    expect(t.querySelector('[data-conversation-tile]')).not.toBeNull();
    await settled();
    expect(wiring.close).toHaveBeenCalled();
  });

  it('lists the people with no conversation under the conversations, and a tap starts the DM once', async () => {
    const add = vi.fn(async () => ({ ok: true }));
    const t = mountSidebar(add);
    await type(t, 'bo');
    await vi.waitFor(() => {
      flushSync();
      expect(t.querySelector('[data-chat-search-people] [data-search-hit]')).not.toBeNull();
    });
    const section = t.querySelector('[data-chat-search-people]')!;
    expect(section.textContent).toContain('Bob Martin');
    // The people come AFTER the conversation rows.
    const all = [...t.querySelectorAll('[data-search-hit]')];
    expect(all[all.length - 1]).toBe(section.querySelector('[data-search-hit]'));
    (section.querySelector('[data-search-hit]') as HTMLElement).click();
    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    expect(add).toHaveBeenCalledWith('bob');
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
