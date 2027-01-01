// @vitest-environment happy-dom
/**
 * EVERY ROW WITH `restoredUnverified` SHOWS THE MARKER, WHICHEVER BRANCH DRAWS IT (deep review of
 * #5607). The mark used to be drawn only by the ordinary bubble, so a restored system sentence, an
 * invitation card, or a user-sender row whose content is a system envelope carried it in storage and
 * showed nothing: the relayer's prose then read as the group's own.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  getGlobalChat: () => null,
}));

import MessageBubble from './MessageBubble.svelte';
import { mkChannelInviteEnvelope, serializeEnvelope } from '$lib/envelope';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const MARKER = '[data-testid="message-restored-unverified"]';

function render(props: Record<string, unknown>) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MessageBubble, {
    target,
    props: {
      messageId: 'row-1',
      currentUserId: 'u-me',
      timestamp: new Date(),
      isOwn: false,
      ...props,
    } as never,
  });
  mounted.push(() => unmount(app));
  flushSync();
  return target;
}

const sentence = serializeEnvelope({ kind: 'system', text: 'Alice added Bob' });
const card = serializeEnvelope(
  mkChannelInviteEnvelope('chan-1', 'Salon', 'Asso', 'Mallory', undefined)
);

describe('the unverified marker on a restored row that is not an ordinary bubble', () => {
  it('marks a system row (isSystem) with the bubble string', () => {
    const target = render({
      senderId: 'system',
      content: sentence,
      isSystem: true,
      restoredUnverified: true,
    });
    expect(target.querySelector(MARKER)?.textContent?.trim()).toBe(m.msg_restored_unverified());
  });

  it('marks a user-sender row whose content is a system envelope', () => {
    const target = render({
      senderId: 'alice',
      content: sentence,
      isSystem: false,
      restoredUnverified: true,
    });
    expect(target.querySelector(MARKER)?.textContent?.trim()).toBe(m.msg_restored_unverified());
  });

  it('marks an invitation card, never names an inviter on it, and keeps Join', () => {
    const target = render({
      senderId: 'system',
      content: card,
      isSystem: true,
      restoredUnverified: true,
    });
    expect(target.querySelector(MARKER)?.textContent?.trim()).toBe(m.msg_restored_unverified());
    expect(target.textContent).not.toContain('Mallory');
    expect(target.textContent).toContain(m.msg_channel_invite_join_button());
  });

  it('draws no marker on a proven row, and a proven card still names its inviter', () => {
    const plain = render({ senderId: 'system', content: sentence, isSystem: true });
    expect(plain.querySelector(MARKER)).toBeNull();
    const proven = render({ senderId: 'system', content: card, isSystem: true });
    expect(proven.querySelector(MARKER)).toBeNull();
    expect(proven.textContent).toContain('Mallory');
  });
});
