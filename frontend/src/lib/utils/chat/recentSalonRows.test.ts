import { describe, expect, it } from 'vitest';
import type { Conversation } from '$lib/types';
import type { ChannelSidebarWorkspace } from '$lib/composables/useChannelWorkspaces.svelte';
import { compareConversationRecency } from './conversations';
import { recentSalonRows } from './recentSalonRows';

const GENERAL = 'channel_aaaaaaaa-0000-0000-0000-000000000001';
const QUIET = 'channel_aaaaaaaa-0000-0000-0000-000000000002';
const EMPTY = 'channel_aaaaaaaa-0000-0000-0000-000000000003';
const SEEN = 'channel_aaaaaaaa-0000-0000-0000-000000000004';
const DIRECT = 'dddddddd-0000-0000-0000-000000000001';

function conv(id: string, over: Partial<Conversation> = {}): Conversation {
  return { id, messages: [], unreadCount: 0, lifecycle: 'active', ...over } as Conversation;
}

const workspaces: ChannelSidebarWorkspace[] = [
  {
    id: 'club',
    name: 'Club Demo',
    avatarUserId: 'Club Demo',
    imageMediaId: 'media-1',
    channels: [
      { id: GENERAL, name: 'general' },
      { id: QUIET, name: 'quiet' },
      { id: EMPTY, name: 'empty' },
      { id: SEEN, name: 'staff', hasAccess: false },
    ],
  },
];

describe('recentSalonRows', () => {
  const map = new Map<string, Conversation>([
    [GENERAL, conv(GENERAL, { serverLastMessageAt: 5000 })],
    [QUIET, conv(QUIET, { serverLastMessageAt: 9000 })],
    [EMPTY, conv(EMPTY)],
    [SEEN, conv(SEEN, { serverLastMessageAt: 9500 })],
    [DIRECT, conv(DIRECT, { serverLastMessageAt: 7000 })],
  ]);

  it('lists an active salon of a community, with the community naming it', () => {
    const rows = recentSalonRows(map.entries(), workspaces, () => false);
    const general = rows.find((r) => r.key === GENERAL);
    expect(general).toMatchObject({
      salonName: 'general',
      communityName: 'Club Demo',
      communityAvatarSeed: 'Club Demo',
      communityImageMediaId: 'media-1',
    });
  });

  it('leaves out a muted salon, a salon with no activity, one only seen, and any non-salon', () => {
    const rows = recentSalonRows(map.entries(), workspaces, (id) => id === QUIET);
    expect(rows.map((r) => r.key)).toEqual([GENERAL]);
  });

  it('leaves out a salon that is no longer in any community of the account', () => {
    const rows = recentSalonRows(map.entries(), [], () => false);
    expect(rows).toEqual([]);
  });

  it('orders with the conversations by the one recency rule, salons and chats interleaved', () => {
    const rows = recentSalonRows(map.entries(), workspaces, () => false);
    const merged = [...rows.map((r) => r.conv), map.get(DIRECT)!].sort(compareConversationRecency);
    expect(merged.map((c) => c.id)).toEqual([QUIET, DIRECT, GENERAL]);
  });
});
