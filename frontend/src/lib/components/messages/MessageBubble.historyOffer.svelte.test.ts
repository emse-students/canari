// @vitest-environment happy-dom
/**
 * The "Envoyer l'historique" button of a `memberAdded` notice asks its caller about THIS notice (by
 * id), so two additions of one group can answer differently: the one at the very start offers
 * nothing, a later one after real messages keeps its button.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  getGlobalChat: () => null,
}));

vi.mock('$lib/stores/user', () => ({
  currentUserId: vi.fn(() => 'u-me'),
  getSavedDisplayName: vi.fn(() => null),
  fetchUserProfile: vi.fn(() => new Promise(() => {})),
  isAbsentUserError: () => false,
  isDeletedAccountError: () => false,
  MalformedUserIdError: class MalformedUserIdError extends Error {},
}));

import MessageBubble from './MessageBubble.svelte';
import { m } from '$lib/paraglide/messages';
import { mkNoticeEnvelope, serializeEnvelope } from '$lib/envelope';

afterEach(() => {
  document.body.innerHTML = '';
});

function draw(
  noticeId: string,
  offerHistoryTo: (user: string, noticeId: string) => boolean,
  onSendHistory: (ids: string[]) => void = () => {}
) {
  const content = serializeEnvelope(
    mkNoticeEnvelope('added', { event: 'memberAdded', actor: 'u-adder', targets: ['u-a', 'u-b'] })
  );
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MessageBubble, {
    target,
    props: {
      messageId: noticeId,
      senderId: 'system',
      currentUserId: 'u-me',
      content,
      timestamp: new Date(),
      isOwn: false,
      isSystem: true,
      offerHistoryTo,
      onSendHistory,
    },
  });
  flushSync();
  const buttons = [...target.querySelectorAll<HTMLElement>('[data-testid="history-grant-button"]')];
  const text = buttons.map((b) => b.textContent?.trim());
  buttons[0]?.click();
  unmount(app);
  return { count: buttons.length, text };
}

it('draws no button for an addition nothing precedes, and ONE for a later one', () => {
  const answer = (_user: string, noticeId: string) => noticeId === 'added-later';
  expect(draw('added-first', answer).count).toBe(0);
  const later = draw('added-later', answer);
  expect(later.count).toBe(1);
  expect(later.text).toEqual([m.chat_history_grant_button_many()]);
});

it('names the person when only one can still receive it, and hands every added person to the dialog', () => {
  const onSend = vi.fn();
  const one = draw('n', (user) => user === 'u-a', onSend);
  expect(one.count).toBe(1);
  expect(one.text[0]).not.toBe(m.chat_history_grant_button_many());
  expect(one.text[0]).toContain(m.chat_history_grant_button_for({ name: '' }).trim());
  expect(onSend).toHaveBeenCalledWith(['u-a', 'u-b']);
});
