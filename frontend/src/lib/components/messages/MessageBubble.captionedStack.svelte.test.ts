// @vitest-environment happy-dom
/**
 * A CAPTIONED FOLDER PILE MUST NOT CLIP (owner, 2026-12-10): its tabs rise above the bubble on
 * hover, so the bubble drops `overflow-hidden` when it holds a stack, while a captioned single
 * photo keeps it (its corners are clipped by the bubble).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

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
import type { ChatMessage } from '$lib/stores/chatTypes';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = '';
});

function ref(i: number, batched: boolean): MediaRef {
  return {
    type: 'image',
    mediaId: `media-${i}`,
    key: '00'.repeat(32),
    iv: '00'.repeat(12),
    mimeType: 'image/jpeg',
    size: 10,
    width: 400,
    height: 300,
    ...(batched ? { batchId: 'send-1', batchCount: 3 } : {}),
  };
}

function bubbleClass(batched: boolean): string {
  const messages: ChatMessage[] = Array.from({ length: batched ? 3 : 1 }, (_, i) => ({
    id: `m-${i}`,
    senderId: 'u-me',
    content: serializeEnvelope(mkMediaEnvelope(ref(i, batched), i === 0 ? 'A caption' : undefined)),
    timestamp: new Date(1000 + i),
    isOwn: true,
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
      senderId: 'u-me',
      currentUserId: 'u-me',
      isOwn: true,
      content: messages[0].content,
      timestamp: messages[0].timestamp,
      mediaStack: batched ? stacks.get('m-0') : undefined,
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target.querySelector('[data-message-bubble]')!.className;
}

describe('MessageBubble - the clip of a captioned media', () => {
  it('a captioned stack does not clip, so the folder tabs can rise out of the bubble', () => {
    expect(bubbleClass(true)).not.toContain('overflow-hidden');
  });

  it('a captioned single photo still clips its corners to the bubble', () => {
    expect(bubbleClass(false)).toContain('overflow-hidden');
  });
});
