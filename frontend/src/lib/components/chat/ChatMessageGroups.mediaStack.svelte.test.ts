// @vitest-environment happy-dom
/**
 * THE THREAD DRAWS ONE STACK PER SEND (owner, 2026-12-09), decided where the rows are drawn:
 * four photos sent together are ONE item with a count of four, two separate sends are two items,
 * a lone photo is an ordinary media, and a failed member keeps its own bubble (its retry).
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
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
import { patchUpload, clearUpload } from '$lib/utils/chat/uploadProgress.svelte';
import * as m from '$lib/paraglide/messages.js';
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

/** Opens the desktop menu of the stack's bubble and returns its menu items. */
function menuItems(): HTMLButtonElement[] {
  document
    .querySelector<HTMLButtonElement>(`[aria-label="${m.msg_more_actions_label()}"]`)
    ?.click();
  flushSync();
  return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
}

const ticks = async () => {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
};

const own = (batchId: string, extra: Partial<ChatMessage> = {}) =>
  photo(batchId, { isOwn: true, senderId: 'me', ...extra });

it('deleting my stack calls the delete once per member, in thread order', async () => {
  const messages = [own('a'), own('a'), own('a')];
  const onDelete = vi.fn();
  draw(messages, undefined, { onDelete, isMobile: false });
  const del = menuItems().find((el) => el.textContent?.includes(m.common_delete_button()));
  expect(del).toBeDefined();
  del!.click();
  await ticks();
  [...document.querySelectorAll<HTMLButtonElement>('button')]
    .filter((b) => b.getAttribute('role') !== 'menuitem')
    .find((b) => b.textContent?.trim() === m.common_delete_button())!
    .click();
  await ticks();
  expect(onDelete.mock.calls.map((c) => c[0])).toEqual(messages.map((x) => x.id));
});

it('offers no delete on the stack while a member still awaits its server id', () => {
  const messages = [own('a'), own('a', { awaitingServerId: true }), own('a')];
  draw(messages, undefined, { onDelete: vi.fn(), isMobile: false });
  const items = menuItems();
  expect(items.some((el) => el.textContent?.includes(m.common_delete_button()))).toBe(false);
});

it('cancelling one in-flight upload on a stack row never runs the whole-stack delete', async () => {
  const lead = own('a', { status: 'sending' });
  // An upload still on the device: its media has no server id yet.
  lead.content = lead.content.replace(/"mediaId":"[^"]*"/, '"mediaId":""');
  const messages = [lead, own('a'), own('a')];
  const onDelete = vi.fn();
  patchUpload(messages[0].id, { phase: 'uploading', loaded: 1, total: 10 });
  draw(messages, undefined, { onDelete, isMobile: false });
  const cancel = document.querySelector<HTMLButtonElement>(
    `button[aria-label="${m.upload_cancel_label()}"]`
  );
  expect(cancel).not.toBeNull();
  cancel!.click();
  await ticks();
  clearUpload(messages[0].id);
  // Only the message whose upload it is, never the other members of its send.
  expect(onDelete.mock.calls.map((c) => c[0])).toEqual([messages[0].id]);
});
