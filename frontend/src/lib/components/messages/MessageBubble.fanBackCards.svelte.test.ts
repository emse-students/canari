// @vitest-environment happy-dom
/**
 * THE BACK CARDS OF A FAN RANK BY THE ROW, through the whole chain (owner, 2026-12-14):
 * `MessageBubble` -> `MessageMediaRenderer` -> `StackBackCard`. Each hop is an optional prop, so a
 * dropped hop compiles and silently reads as distance 0 (always visible, ahead of the nearest real
 * photo). The proof is that the back card asks with the SAME getter as the front photo.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const asked = vi.hoisted(() => [] as Array<{ id: string; distance: unknown; lane: unknown }>);

vi.mock('$lib/media', async (orig) => ({
  ...(await orig<typeof import('$lib/media')>()),
  MediaService: class {
    downloadAndDecrypt(
      ref: { mediaId: string },
      _signal?: AbortSignal,
      distance?: unknown,
      lane?: unknown
    ) {
      asked.push({ id: ref.mediaId, distance, lane });
      return Promise.resolve(`blob:test/${ref.mediaId}`);
    }
  },
}));

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  getGlobalChat: () => null,
}));

vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: () => 'Leon',
  getUserFirstNameSync: () => 'Leon',
  peekUserDisplayName: () => 'Leon',
  resolveUserDisplayName: () => Promise.resolve('Leon'),
}));

import MessageBubble from './MessageBubble.svelte';
import { serializeEnvelope, mkMediaEnvelope } from '$lib/envelope';
import { collapseMediaBatches } from '$lib/utils/chat/mediaBatchGrouping';
import type { MediaRef } from '$lib/media';
import type { ChatMessage } from '$lib/types';

const mounted: (() => void)[] = [];
beforeEach(() => {
  // The row downloads only near the viewport: the observer reports it there at once.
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
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = '';
  asked.length = 0;
});

function ref(i: number): MediaRef {
  return {
    type: 'image',
    mediaId: `media-${i}`,
    key: '00'.repeat(32),
    iv: '00'.repeat(12),
    mimeType: 'image/jpeg',
    size: 10,
    width: 400,
    height: 300,
    batchId: 'send-1',
    batchCount: 3,
  };
}

describe('MessageBubble - the back cards of a fan', () => {
  it('ask with the row distance getter the front photo uses, never without one', async () => {
    const messages: ChatMessage[] = Array.from({ length: 3 }, (_, i) => ({
      id: `m-${i}`,
      senderId: 'u-other',
      content: serializeEnvelope(mkMediaEnvelope(ref(i))),
      timestamp: new Date(1000 + i),
      isOwn: false,
    }));
    const { stacks } = collapseMediaBatches(
      messages.map((message) => ({ type: 'message', message }))
    );
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(MessageBubble, {
      target,
      props: {
        messageId: 'm-0',
        senderId: 'u-other',
        currentUserId: 'u-me',
        isOwn: false,
        content: messages[0].content,
        timestamp: messages[0].timestamp,
        mediaStack: stacks.get('m-0'),
      },
    });
    mounted.push(() => void unmount(app));
    for (let n = 0; n < 6; n++) {
      await Promise.resolve();
      flushSync();
    }
    const front = asked.find((c) => c.id === 'media-0');
    const back = asked.filter((c) => c.id !== 'media-0');
    expect(front?.distance).toBeTypeOf('function');
    expect(back.length).toBeGreaterThan(0);
    for (const call of back) {
      expect(call.distance).toBe(front?.distance);
      expect(call.lane).toBeUndefined();
    }
  });
});
