// @vitest-environment happy-dom
/**
 * THE THREAD DRAWS ONE STACK PER SEND (owner, 2026-12-09), decided where the rows are drawn:
 * four photos sent together are ONE item with a count of four, two separate sends are two items,
 * a lone photo is an ordinary media, and a failed member keeps its own bubble (its retry).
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
import { serializeEnvelope, mkMediaEnvelope } from '$lib/envelope';
import type { ChatMessage } from '$lib/types';
import type { MediaRef } from '$lib/media';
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

let n = 0;
function photo(batchId: string | null, extra: Partial<ChatMessage> = {}): ChatMessage {
  n += 1;
  const ref: MediaRef = {
    type: 'image',
    mediaId: `media-${n}`,
    key: '00'.repeat(32),
    iv: '00'.repeat(12),
    mimeType: 'image/jpeg',
    size: 1,
    ...(batchId ? { batchId, batchCount: 4 } : {}),
  };
  return {
    id: `m${n}`,
    senderId: 'alice',
    content: serializeEnvelope(mkMediaEnvelope(ref)),
    timestamp: new Date(Date.parse('2026-11-01T10:00:00Z') + n),
    isOwn: false,
    isSystem: false,
    ...extra,
  } as ChatMessage;
}

function draw(
  messages: ChatMessage[],
  seenBy?: Map<string, string[]>,
  extra: Record<string, unknown> = {}
): HTMLElement {
  const target = document.body.appendChild(document.createElement('div'));
  const app = mount(ChatMessageGroups, {
    target,
    props: {
      visibleMessageGroups: messages.map((message) => ({ type: 'message' as const, message })),
      switchTime: 0,
      currentUserId: 'me',
      conversationId: '11111111-2222-3333-4444-555555555555',
      isMobile: true,
      seenBy,
      ...extra,
    } as never,
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

it('four photos of one send are ONE stack with a count of four', () => {
  const target = draw([photo('a'), photo('a'), photo('a'), photo('a')]);
  const stacks = target.querySelectorAll('[data-media-stack]');
  expect(stacks).toHaveLength(1);
  expect(stacks[0].getAttribute('data-media-stack')).toBe('4');
  expect(target.querySelectorAll('[data-own]')).toHaveLength(1);
});

it('two separate sends are two stacks, never one', () => {
  const target = draw([photo('a'), photo('a'), photo('b'), photo('b')]);
  expect(target.querySelectorAll('[data-media-stack]')).toHaveLength(2);
});

it('a lone photo is an ordinary media, no stack', () => {
  const target = draw([photo(null)]);
  expect(target.querySelector('[data-media-stack]')).toBeNull();
  expect(target.querySelectorAll('[data-own]')).toHaveLength(1);
});

it('a failed member keeps its own bubble, so its retry stays reachable', () => {
  const target = draw([photo('a'), photo('a', { status: 'error' }), photo('a'), photo('a')]);
  expect(target.querySelectorAll('[data-own]')).toHaveLength(3);
  expect(target.querySelector('[data-media-stack="2"]')).not.toBeNull();
});

it('a head sitting under a hidden member is drawn once, under the stack', () => {
  const messages = [photo('a'), photo('a'), photo('a')];
  const target = draw(messages, new Map([[messages[2].id, ['bob']]]));
  expect(target.querySelectorAll('[data-seen-by]')).toHaveLength(1);
  expect(target.querySelector(`[data-seen-by="${messages[0].id}"]`)).not.toBeNull();
});

it('the stack shows the reaction an old client put on a hidden member', () => {
  const messages = [photo('a'), photo('a'), photo('a')];
  const reactions = new Map([[messages[2].id, [{ emoji: '🔥', userId: 'bob', at: 5 }]]]);
  const target = draw(messages, undefined, {
    messageReactions: { get: (id: string) => reactions.get(id) },
  });
  expect(target.textContent).toContain('🔥');
});
