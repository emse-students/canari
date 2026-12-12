// @vitest-environment happy-dom
/**
 * The picker's group row draws the members' faces for an unnamed group (owner, 2026-12-09): the
 * `unnamedGroup` flag of the candidate reaches the ONE avatar component.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import type { Conversation } from '$lib/types';
import type { PickerSection, ShareCandidate } from '$lib/sharing/shareDestinations';

vi.mock('$lib/utils/chat/groupTreeMembers', () => ({
  unnamedGroupFaceIds: () => ['ann', 'bob'],
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));
vi.mock('$lib/utils/users/displayName', () => ({
  resolveUserDisplayName: async () => null,
  getUserDisplayNameSync: (_id: string, fallback: string) => fallback,
}));

import ConversationPickList from './ConversationPickList.svelte';

function cand(id: string, label: string, unnamedGroup: boolean): ShareCandidate {
  return {
    key: id,
    label,
    community: null,
    unnamedGroup,
    conversation: {
      id,
      name: '',
      contactName: label,
      messages: [],
      lifecycle: 'active',
      mlsStateHex: null,
      conversationType: 'group',
    } as unknown as Conversation,
  };
}

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function render(unnamedGroup: boolean) {
  const sections: PickerSection[] = [
    { id: 's', title: null, rows: [cand('g1', 'Ann, Bob', unnamedGroup)] },
  ];
  const c = mount(ConversationPickList, {
    target: document.body,
    props: {
      query: '',
      searchPlaceholder: 'Search',
      searchLabel: 'Search',
      currentUserId: 'me',
      sections,
      emptyText: 'Empty',
      onpick: () => {},
      trailing: createRawSnippet(() => ({ render: () => '<span></span>' })),
    },
  });
  mounted.push(() => void unmount(c));
  flushSync();
}

describe('ConversationPickList on an unnamed group', () => {
  it('draws the members faces', () => {
    render(true);
    expect(document.querySelectorAll('[data-unnamed-group-face]').length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the group avatar of a named group', () => {
    render(false);
    expect(document.querySelectorAll('[data-unnamed-group-face]')).toHaveLength(0);
  });

  it('fades a long name instead of cutting it with an ellipsis (owner, 2026-12-10)', () => {
    render(false);
    expect(document.querySelector('.text-fade')).not.toBeNull();
    expect(document.querySelector('.truncate')).toBeNull();
  });
});
