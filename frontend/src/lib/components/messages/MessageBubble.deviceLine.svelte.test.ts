// @vitest-environment happy-dom
/**
 * A DEVICE LINE IS WORDED BY THE READER (iPhone, English UI, 2027-01-02: "X a ajouté un appareil").
 * Its sentence was stored in the language of the device that wrote it; the row's id says who the
 * line is about, so it is drawn again in the reader's language.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import { deviceAddedLineId } from '$lib/utils/chat/listPreview';
import { seedUserDisplayName } from '$lib/utils/users/displayName';
import { m } from '$lib/paraglide/messages';

afterEach(() => {
  document.body.innerHTML = '';
});

/** A sentence in another language than the reader's, as the row stored it. */
const STORED = 'Alpha Test added a device';

function draw(messageId: string, isSystem: boolean): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MessageBubble, {
    target,
    props: {
      messageId,
      senderId: isSystem ? 'system' : 'u-peer',
      currentUserId: 'u-me',
      content: STORED,
      timestamp: new Date(),
      isOwn: false,
      isSystem,
    },
  });
  flushSync();
  const text = target.textContent ?? '';
  unmount(app);
  target.textContent = text;
  return target;
}

const id = deviceAddedLineId('g1', 'u-alpha:ios-u-alpha-abc-1234|00ff11aa');

describe('the device-added line', () => {
  it("is drawn in the reader's language, not the one it was stored in", () => {
    seedUserDisplayName('u-alpha', 'Alpha Test');
    const text = draw(id, true).textContent;
    expect(text).toContain(m.chat_system_device_added({ user: 'Alpha Test' }));
    expect(text).not.toContain(STORED);
  });

  // A GUARD, not a regression test: it also passes without the redraw. It holds the system gate.
  it("guard: leaves a peer's message that borrows the id as its own text", () => {
    seedUserDisplayName('u-alpha', 'Alpha Test');
    expect(draw(id, false).textContent).toContain(STORED);
  });
});
