// @vitest-environment happy-dom
/**
 * EACH SALON ROW IS PREFIXED BY A `#`, A PRIVATE ONE BY A LOCK, and neither is a `@lucide/svelte`
 * component: it is the one icon the sidebar draws once per row (see `SalonGlyph.svelte`).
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

import { flushSync, mount, unmount } from 'svelte';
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

describe('salon row glyph', () => {
  it('draws a lock for a private salon and a hash for the others, without lucide', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(Sidebar, {
      target,
      props: {
        viewMode: 'communities',
        conversations: new SvelteMap<string, Conversation>(),
        channelWorkspaces: [
          {
            id: 'w1',
            name: 'Alpha',
            avatarUserId: 'u',
            channels: [
              { id: 'channel-open', name: 'general' },
              { id: 'channel-private', name: 'bureau', isPrivate: true },
            ],
          },
        ],
        selectedContact: null,
        onAddContact: async () => ({ ok: true }) as never,
        onCreateGroup: async () => ({ ok: true }) as never,
        onSelectConversation: () => {},
        currentUserId: 'me',
      },
    });
    mounted.push(() => unmount(app));
    flushSync();

    const glyphs = [...target.querySelectorAll('[data-salon-glyph]')];
    expect(glyphs.map((g) => g.getAttribute('data-salon-glyph'))).toEqual(['hash', 'lock']);
    expect(glyphs[0].querySelectorAll('line')).toHaveLength(4);
    expect(glyphs[1].querySelector('rect')).not.toBeNull();
    for (const glyph of glyphs) expect(glyph.classList.contains('lucide')).toBe(false);
  });
});
