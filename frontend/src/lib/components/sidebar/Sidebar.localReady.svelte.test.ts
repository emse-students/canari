// @vitest-environment happy-dom
/**
 * AT localReady THE SIDEBAR CANNOT START A CONVERSATION (local-ready design 3): `MainChatPage` hands it
 * no `onAddContact` or `onCreateGroup` before mlsReady, so the "+" and the empty-state button are not
 * drawn. The real Sidebar is mounted here: a stub would hide a guard that lives in the component.
 */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';

// The own profile name, which a test makes arrive AFTER the first render.
const ownProfile = vi.hoisted(() => ({ resolve: (_name: string) => {} }));
vi.mock('$lib/utils/users/displayName', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/users/displayName')>();
  return {
    ...actual,
    resolveUserDisplayName: (id: string) =>
      id === 'me'
        ? new Promise<string>((resolve) => {
            ownProfile.resolve = resolve;
          })
        : actual.resolveUserDisplayName(id),
  };
});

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
import { seedUserDisplayName } from '$lib/utils/users/displayName';
import { SvelteMap } from 'svelte/reactivity';
import type { Conversation } from '$lib/types';
import {
  buildConversationRow,
  restoredConversationRow,
  selfConversationIdentity,
  toConversationMeta,
} from '$lib/utils/chat/conversations';
import Sidebar from './Sidebar.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

const mounted: (() => void)[] = [];
afterAll(adoptTransitionAnimations());
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function mountWith(withWrites: boolean) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Sidebar, {
    target,
    props: {
      conversations: new SvelteMap<string, Conversation>(),
      selectedContact: null,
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
