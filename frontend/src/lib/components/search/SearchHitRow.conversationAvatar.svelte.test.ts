// @vitest-environment happy-dom
/**
 * A search hit that stands for a conversation wears the avatar the chat list draws for it, from the
 * ONE `ConversationAvatar`, and never the section's placeholder icon (owner, 2026-12-08).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { SearchHit } from '$lib/search/types';

vi.mock('$lib/components/shared/Avatar.svelte', async () => ({
  default: (await import('$lib/components/reels/AvatarStub.test-helper.svelte')).default,
}));
vi.mock('$lib/components/shared/GroupAvatar.svelte', async () => ({
  default: (await import('./GroupAvatarStub.test-helper.svelte')).default,
}));

import SearchHitRow from './SearchHitRow.svelte';
import ConversationTile from '$lib/components/chat/ConversationTile.svelte';
import MessageCircleStub from './IconStub.test-helper.svelte';

let cmp: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (cmp) unmount(cmp);
  cmp = null;
  document.body.innerHTML = '';
});

const group: NonNullable<SearchHit['conversation']> = {
  conversationId: 'g-1',
  contactName: '',
  displayName: 'Canari x BDE',
  conversationType: 'group',
  imageMediaId: 'media-1',
};

function row(hit: SearchHit) {
  cmp = mount(SearchHitRow, {
    target: document.body,
    props: { hit, icon: MessageCircleStub as never },
  });
  flushSync();
}

describe('a conversation search hit', () => {
  it("draws the group avatar with the tile's input and no placeholder icon", () => {
    row({ key: 'conversation/g-1', title: 'Canari x BDE', conversation: group });
    const face = document.querySelector('[data-group-avatar-stub]');
    expect(face?.getAttribute('data-id')).toBe('g-1');
    expect(face?.getAttribute('data-image')).toBe('media-1');
    expect(face?.getAttribute('data-name')).toBe('Canari x BDE');
    expect(document.querySelector('[data-icon-stub]')).toBeNull();
  });

  it('is the same face the chat list tile draws for that conversation', () => {
    row({ key: 'conversation/g-1', title: 'Canari x BDE', conversation: group });
    const inSearch = document.querySelector('[data-group-avatar-stub]')!.outerHTML;
    unmount(cmp!);
    document.body.innerHTML = '';
    cmp = mount(ConversationTile, {
      target: document.body,
      props: {
        conversationId: 'g-1',
        contactName: '',
        displayName: 'Canari x BDE',
        conversationType: 'group',
        imageMediaId: 'media-1',
        lastMessage: '',
        isReady: true,
        isSelected: false,
        unreadCount: 0,
        onClick: () => {},
      } as never,
    });
    flushSync();
    expect(document.querySelector('[data-group-avatar-stub]')!.outerHTML).toBe(inSearch);
  });

  it("draws a direct conversation as its peer's face", () => {
    row({
      key: 'conversation/d-1',
      title: 'Lea',
      conversation: {
        ...group,
        conversationId: 'd-1',
        contactName: 'u-lea',
        conversationType: 'direct',
      },
    });
    expect(document.querySelector('[data-avatar-stub="u-lea"]')).not.toBeNull();
    expect(document.querySelector('[data-icon-stub]')).toBeNull();
  });

  it('keeps the section icon for a hit that is no conversation', () => {
    row({ key: 'x', title: 'Settings', href: '/settings' });
    expect(document.querySelector('[data-icon-stub]')).not.toBeNull();
  });
});
