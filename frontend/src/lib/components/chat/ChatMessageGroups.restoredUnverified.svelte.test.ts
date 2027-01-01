// @vitest-environment happy-dom
/**
 * THE THREAD HANDS `restoredUnverified` TO A SYSTEM ROW (deep review of #5607): the `isSystem` branch
 * of `ChatMessageGroups` used to pass no such prop, so a restored notice kept its mark in storage and
 * never showed it. Mounted at the thread level, where the prop was dropped.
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
import { serializeEnvelope } from '$lib/envelope';
import { m } from '$lib/paraglide/messages';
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
  vi.unstubAllGlobals();
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const DM = '11111111-2222-3333-4444-555555555555';
const MARKER = '[data-testid="message-restored-unverified"]';

function mountThread(message: ChatMessage) {
  const target = document.body.appendChild(document.createElement('div'));
  const app = mount(ChatMessageGroups, {
    target,
    props: {
      visibleMessageGroups: [{ type: 'message', message }],
      messageReactions: new ReactionsByConversation().of(DM),
      switchTime: 0,
      currentUserId: 'me',
      conversationId: DM,
      isMobile: true,
    } as never,
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

const systemRow = (extra: Partial<ChatMessage>) =>
  ({
    id: 'n-1',
    senderId: 'system',
    content: serializeEnvelope({ kind: 'system', text: 'Alice added Bob' }),
    timestamp: new Date('2026-11-01T10:00:00Z'),
    isOwn: false,
    isSystem: true,
    ...extra,
  }) as ChatMessage;

it('draws the unverified marker on a restored system row', () => {
  const t = mountThread(systemRow({ restoredUnverified: true }));
  expect(t.querySelector(MARKER)?.textContent?.trim()).toBe(m.msg_restored_unverified());
});

it('draws no marker on a proven system row', () => {
  expect(mountThread(systemRow({})).querySelector(MARKER)).toBeNull();
});
