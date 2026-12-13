// @vitest-environment happy-dom
/**
 * A CALL ROW IS WORDED FROM ITS TYPED OUTCOME, in the active locale, never from the sentence baked
 * at write time (the stored text is only the fallback): one row per outcome and per side.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  getGlobalChat: () => null,
}));
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  peekUserDisplayName: (id: string) => (id === 'u-other' ? 'Alice' : null),
  resolveUserDisplayName: async () => 'Alice',
}));

import MessageBubble from './MessageBubble.svelte';
import { serializeEnvelope } from '$lib/envelope';
import type { CallEndReason } from '$lib/proto/codec';
import { m } from '$lib/paraglide/messages';

afterEach(() => {
  document.body.innerHTML = '';
});

function drawn(outcome: CallEndReason | undefined, starterId: string, failed = false): string {
  const content = serializeEnvelope({
    kind: 'system',
    text: 'STORED-TEXT',
    callEvent: {
      callId: 'c1',
      starterId,
      startedAt: 1,
      endedAt: 2,
      ...(outcome ? { outcome } : {}),
      ...(failed ? { failed: true } : {}),
    },
  });
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MessageBubble, {
    target,
    props: {
      messageId: 'call-c1',
      senderId: 'system',
      currentUserId: 'u-me',
      content,
      timestamp: new Date(),
      isOwn: false,
      isSystem: true,
    },
  });
  flushSync();
  const text = target.textContent ?? '';
  unmount(app);
  return text;
}

describe('a call row drawn from its outcome', () => {
  it.each([
    ['cancelled', 'u-me', () => m.chat_system_call_cancelled()],
    ['busy', 'u-me', () => m.chat_system_call_busy()],
    ['not-answered', 'u-me', () => m.chat_system_call_not_answered()],
    ['not-answered', 'u-other', () => m.chat_system_call_missed({ caller: 'Alice' })],
    ['cancelled', 'u-other', () => m.chat_system_call_missed({ caller: 'Alice' })],
    ['declined', 'u-me', () => m.chat_system_call_declined()],
    ['declined', 'u-other', () => m.chat_system_call_declined()],
    ['not-connected', 'u-other', () => m.chat_system_call_not_connected()],
  ] as const)('%s, started by %s, reads its own sentence', (outcome, starter, expected) => {
    const text = drawn(outcome, starter);
    expect(text).toContain(expected());
    expect(text).not.toContain('STORED-TEXT');
  });

  it('says the connection failed only when the record says it failed', () => {
    expect(drawn('not-connected', 'u-me', true)).toContain(m.chat_system_call_connection_failed());
  });

  it('keeps the stored text for an answered call and for a row written before outcomes', () => {
    expect(drawn(undefined, 'u-other')).toContain('STORED-TEXT');
  });
});
