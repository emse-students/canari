// @vitest-environment happy-dom
/**
 * A REPLY'S QUOTE FOLLOWS ITS PARENT'S CURRENT STATE, at the level where it is drawn: the thread.
 * Live (the parent row turns deleted), parent not loaded (a deletion keyed by id), reload (the store
 * says the unheld parent is a tombstone) and a reply to a reply.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { writable } from 'svelte/store';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (route: string) => route }));
vi.mock('$lib/mobile/glassChrome', () => ({ usesGlassChrome: () => true }));
vi.mock('$lib/stores/presenceStore', () => ({
  presenceMap: writable({}),
  watchUsers: () => {},
  unwatchUsers: () => {},
}));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  getGlobalChat: () => null,
}));
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  getUserDisplayNameSync: (_id: string, fallback?: string) => fallback ?? 'Someone',
  getUserFirstNameSync: (_id: string, fallback: string) => fallback,
  resolveUserDisplayName: async () => null,
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));
vi.mock('$lib/media', async (orig) => ({
  ...(await orig<typeof import('$lib/media')>()),
  MediaService: class {
    downloadAndDecrypt(ref: { mediaId: string }) {
      return Promise.resolve(`blob:test/${ref.mediaId}`);
    }
  },
}));

import ChatMessageGroups from './ChatMessageGroups.svelte';
import {
  markQuoteParentDeleted,
  resetDeletedQuoteParents,
  setDeletedParentLookup,
} from '$lib/utils/chat/deletedQuoteParents.svelte';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';
import type { ChatMessage } from '$lib/types';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

afterAll(adoptTransitionAnimations());

const mounted: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal('fetch', () => Promise.reject(new Error('no network in this test')));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.cb([{ isIntersecting: true }]);
      }
      disconnect() {}
    }
  );
});
afterEach(() => {
  resetDeletedQuoteParents();
  vi.unstubAllGlobals();
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const DM = '11111111-2222-3333-4444-555555555555';
const SNAP = 'old words of the parent';
const row = (id: string, extra: Partial<ChatMessage> = {}) =>
  ({
    id,
    senderId: 'alice',
    content: 'hello',
    timestamp: new Date('2026-11-01T10:00:00Z'),
    isOwn: false,
    isSystem: false,
    ...extra,
  }) as ChatMessage;
const reply = (id: string, parentId: string, preview = SNAP) =>
  row(id, {
    content: `reply ${id}`,
    replyTo: { id: parentId, senderId: 'alice', content: preview },
  });

function mountThread(getGroups: () => { type: 'message'; message: ChatMessage }[]) {
  const target = document.body.appendChild(document.createElement('div'));
  const app = mount(ChatMessageGroups, {
    target,
    props: {
      get visibleMessageGroups() {
        return getGroups();
      },
      messageReactions: new ReactionsByConversation().of(DM),
      switchTime: 0,
      currentUserId: 'me',
      conversationId: DM,
      isMobile: true,
    } as never,
  });
  mounted.push(() => void unmount(app));
  return target;
}
const quotes = (t: HTMLElement) => [...t.querySelectorAll('[data-testid="reply-quote"]')];

it('live: the parent row turning deleted replaces the quote text', async () => {
  const state = $state({
    groups: [
      { type: 'message' as const, message: row('p') },
      { type: 'message' as const, message: reply('r', 'p') },
    ],
  });
  const t = mountThread(() => state.groups);
  await vi.waitFor(() => expect(quotes(t)).toHaveLength(1));
  expect(quotes(t)[0].textContent).toContain(SNAP);

  state.groups = [
    {
      type: 'message',
      message: row('p', { isDeleted: true, content: 'This message has been deleted.' }),
    },
    { type: 'message', message: reply('r', 'p') },
  ];
  flushSync();
  expect(quotes(t)[0].textContent).not.toContain(SNAP);
  expect(t.querySelector('[data-testid="reply-quote-deleted"]')).not.toBeNull();
});

it('parent not loaded: a deletion keyed by id reaches the quote', async () => {
  const t = mountThread(() => [{ type: 'message', message: reply('r', 'far') }]);
  await vi.waitFor(() => expect(quotes(t)).toHaveLength(1));
  expect(quotes(t)[0].textContent).toContain(SNAP);

  markQuoteParentDeleted(DM, 'far');
  flushSync();
  expect(quotes(t)[0].textContent).not.toContain(SNAP);
});

it('reload: an unheld parent the store holds as a tombstone is asked once and shown deleted', async () => {
  const lookup = vi.fn(async (_c: string, ids: string[]) => ids);
  setDeletedParentLookup(lookup);
  const t = mountThread(() => [{ type: 'message', message: reply('r', 'far') }]);
  await vi.waitFor(() =>
    expect(t.querySelector('[data-testid="reply-quote-deleted"]')).not.toBeNull()
  );
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(lookup.mock.calls[0]).toEqual([DM, ['far']]);
});

it('reply to a reply: deleting the middle reply spares the quote of a live message', async () => {
  const state = $state({
    groups: [
      { type: 'message' as const, message: row('a') },
      { type: 'message' as const, message: reply('b', 'a', 'A text') },
      { type: 'message' as const, message: reply('c', 'b', 'B text') },
    ],
  });
  const t = mountThread(() => state.groups);
  await vi.waitFor(() => expect(quotes(t)).toHaveLength(2));

  state.groups = [
    { type: 'message', message: row('a') },
    {
      type: 'message',
      message: {
        ...reply('b', 'a', 'A text'),
        isDeleted: true,
        content: 'This message has been deleted.',
      },
    },
    { type: 'message', message: reply('c', 'b', 'B text') },
  ];
  flushSync();
  const [bQuote, cQuote] = quotes(t);
  expect(bQuote.textContent).toContain('A text');
  expect(cQuote.textContent).not.toContain('B text');
  expect(cQuote.querySelector('[data-testid="reply-quote-deleted"]')).not.toBeNull();
});
