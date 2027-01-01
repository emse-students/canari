// @vitest-environment happy-dom
/**
 * AT localReady THE SIDEBAR CANNOT START A CONVERSATION (local-ready design 3): `MainChatPage` hands it
 * no `onAddContact` or `onCreateGroup` before mlsReady, so the "+" and the empty-state button are not
 * drawn. The real Sidebar is mounted here: a stub would hide a guard that lives in the component.
 */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';

// Same import-cycle break as `Sidebar.creationRefusal.svelte.test.ts`.
vi.mock('$lib/stores/globalChatSingleton.svelte', async () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: (await import('./globalChannelsStub')).globalChannelsStub(),
  globalNotifs: {},
}));

// The presence poll asks /api/presence at once now that nothing waits on /api/version (legacy sweep):
// these cases are about the list, not the network, so the poll is a no-op like in the chat tests.
vi.mock('$lib/stores/presenceStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/presenceStore')>()),
  watchUsers: () => {},
  unwatchUsers: () => {},
}));
vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));

import { flushSync, mount, unmount } from 'svelte';
import * as m from '$lib/paraglide/messages';
import { SvelteMap } from 'svelte/reactivity';
import type { Conversation } from '$lib/types';
import Sidebar from './Sidebar.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

const mounted: (() => void)[] = [];
afterAll(adoptTransitionAnimations());
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function mountWith(withWrites: boolean, listPending = false) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Sidebar, {
    target,
    props: {
      conversations: new SvelteMap<string, Conversation>(),
      selectedContact: null,
      listPending,
      ...(withWrites
        ? {
            onAddContact: async () => ({ ok: true }) as never,
            onCreateGroup: async () => ({ ok: true }) as never,
          }
        : {}),
      onSelectConversation: () => {},
      currentUserId: 'me',
    },
  });
  mounted.push(() => unmount(app));
  flushSync();
  return target;
}

describe('the sidebar before the writes exist', () => {
  it('draws no way to start a conversation at localReady', () => {
    const target = mountWith(false);
    expect(target.textContent).not.toContain(m.chat_new_discussion_label());
    expect(target.querySelector(`[aria-label="${m.chat_new_discussion_label()}"]`)).toBeNull();
  });

  it('draws it once the handlers exist', () => {
    const target = mountWith(true);
    expect(target.querySelector(`[aria-label="${m.chat_new_discussion_label()}"]`)).not.toBeNull();
  });
});

describe('the empty state at localReady', () => {
  it('waits for the local load: an account with conversations never flashes "no conversations"', () => {
    const pending = mountWith(true, true);
    expect(pending.textContent).not.toContain(m.sidebar_no_conversations_title());
    document.body.innerHTML = '';
    const answered = mountWith(true, false);
    expect(answered.textContent).toContain(m.sidebar_no_conversations_title());
  });
});
