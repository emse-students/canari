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
import type { ChatMessage } from '$lib/types';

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

type Position = 'single' | 'start' | 'middle' | 'end';

function bubbleEl(batched: boolean, groupPosition: Position = 'single', isOwn = true): HTMLElement {
  const messages: ChatMessage[] = Array.from({ length: batched ? 3 : 1 }, (_, i) => ({
    id: `m-${i}`,
    senderId: 'u-me',
    content: serializeEnvelope(mkMediaEnvelope(ref(i, batched), i === 0 ? 'A caption' : undefined)),
    timestamp: new Date(1000 + i),
    isOwn,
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
      isOwn,
      groupPosition,
      content: messages[0].content,
      timestamp: messages[0].timestamp,
      mediaStack: batched ? stacks.get('m-0') : undefined,
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target.querySelector<HTMLElement>('[data-message-bubble]')!;
}

function bubbleClass(batched: boolean): string {
  return bubbleEl(batched).className;
}

describe('MessageBubble - the clip of a captioned media', () => {
  it('a captioned stack does not clip, so the folder tabs can rise out of the bubble', () => {
    expect(bubbleClass(true)).not.toContain('overflow-hidden');
  });

  it('a captioned single photo still clips its corners to the bubble', () => {
    expect(bubbleClass(false)).toContain('overflow-hidden');
  });

  it.each<[Position, boolean]>([
    ['single', false],
    ['start', false],
    ['middle', false],
    ['end', false],
    ['middle', true],
  ])(
    'a captioned stack in a %s bubble (own: %s) paints its fill BELOW the tabs, not behind them',
    (position, own) => {
      const el = bubbleEl(true, position, own);
      // The fill is a layer that starts under the tab strip (3 photos = 2 tabs = 1rem) ...
      expect(el.className).toContain('bubble-pile');
      // The fill's top corners are the photo's: the full bubble radius whatever the group position
      // (the bubble's own corner may be the 0.25rem tail, which left a wedge under the tabs).
      expect(el.className.split(/\s+/)).toContain('before:rounded-t-bubble');
      expect(el.style.getPropertyValue('--pile-reserve')).toBe('1rem');
      // ... so the element itself carries no background that would show behind the tabs.
      expect(el.className).toContain(own ? 'before:bg-bubble-out' : 'before:bg-bubble-in');
      expect(el.className.split(/\s+/)).not.toContain(own ? 'bg-bubble-out' : 'bg-bubble-in');
    }
  );

  it('a captioned single photo keeps the plain background (no pile layer)', () => {
    const el = bubbleEl(false, 'middle');
    expect(el.className).not.toContain('bubble-pile');
    expect(el.className.split(/\s+/)).toContain('bg-bubble-out');
  });
});
