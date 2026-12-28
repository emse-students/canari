/**
 * A GROUP HELD AS A 1:1 IS RE-TYPED FROM THE SERVER'S `isGroup` (owner, iOS `1.8.5`, 2026-12-03).
 *
 * A build before 2026-09-21 typed an unnamed group `direct` from a push that could not say "group",
 * and the row was persisted as `self::sender` - the name of a 1:1 with that sender. Every boot read it
 * back as one, the label repair skipped it as a DM, and nothing asked the server again: the list showed
 * one member's name and initials above the real 1:1 with that person, with no member list and no group
 * panel. Discovery now reads the server's word and re-types the row, and the boot merge no longer
 * takes such a row for a duplicate 1:1 to fold and delete on the server.
 */
import type { Conversation } from '$lib/types';
import { registerFollowingOutbox } from '../../../test/groupFollowerFakes';
// The outbox is the one follower of a re-key (`groupFollowers.ts`); with none registered the merge
// keeps every duplicate it could not move queued entries off.
let unregisterOutbox: () => void = () => undefined;
beforeEach(() => {
  unregisterOutbox = registerFollowingOutbox();
});
afterEach(() => unregisterOutbox());

import type { ConversationMeta, IStorage } from '$lib/db/types';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { ensureConversationForServerGroup, type ServerGroupRow } from './serverGroupConversation';
import {
  isGroupHeldAsDirect,
  mergeDirectConversationDuplicates,
  resolveConversationListPresentation,
  restoredConversationRow,
  toConversationMeta,
} from './conversations';

const ME = 'aaaa0000-0000-4000-8000-000000000000';
const PEER = 'bbbb0000-0000-4000-8000-000000000000';
const GROUP_ID = 'c0c00000-0000-4000-8000-000000000001';
const DM_ID = 'd0d00000-0000-4000-8000-000000000002';

const HELD_MESSAGE = {
  id: 'm1',
  senderId: PEER,
  content: 'salut',
  timestamp: new Date(1000),
  isOwn: false,
};

/** The row a pre-2026-09-21 push placeholder left: typed `direct`, its peer the first sender. */
function heldAsDirect(): Map<string, Conversation> {
  return new Map([
    [
      GROUP_ID,
      {
        id: GROUP_ID,
        name: PEER,
        contactName: PEER,
        directPeerId: PEER,
        messages: [HELD_MESSAGE],
        lifecycle: 'active',
        mlsStateHex: null,
        conversationType: 'direct',
        unreadCount: 2,
      } as unknown as Conversation,
    ],
  ]);
}

function serverRow(over: Partial<ServerGroupRow> = {}): ServerGroupRow {
  return { groupId: GROUP_ID, name: null, isGroup: true, ...over };
}

async function sweep(conversations: Map<string, Conversation>, group: ServerGroupRow) {
  const saveConversation = vi.fn(async () => {});
  const log = vi.fn();
  const outcome = await ensureConversationForServerGroup(group, {
    mlsService: { getLocalGroups: () => [] } as unknown as IMlsService,
    userId: ME,
    conversations,
    saveConversation,
    owedExits: new Set<string>(),
    log,
  });
  return { outcome, saveConversation, log };
}

describe('isGroupHeldAsDirect', () => {
  it('is the server saying group over a row held as a 1:1, and nothing else', () => {
    expect(isGroupHeldAsDirect({ conversationType: 'direct' }, { isGroup: true })).toBe(true);
    expect(isGroupHeldAsDirect({ conversationType: 'direct' }, { isGroup: false })).toBe(false);
    expect(isGroupHeldAsDirect({ conversationType: 'group' }, { isGroup: true })).toBe(false);
    expect(
      isGroupHeldAsDirect({ conversationType: 'direct' }, { isGroup: true, kind: 'self' })
    ).toBe(false);
    // An unanswered kind is not a group.
    expect(isGroupHeldAsDirect({ conversationType: 'direct' }, {})).toBe(false);
  });
});

describe('discovery re-types a group held as a 1:1', () => {
  it('an unnamed group becomes a group with no peer, drawn as a group, and is saved', async () => {
    const conversations = heldAsDirect();
    const { outcome, saveConversation, log } = await sweep(conversations, serverRow());

    expect(outcome).toBe('existed');
    const row = conversations.get(GROUP_ID)!;
    expect(row.conversationType).toBe('group');
    expect(row.directPeerId).toBeUndefined();
    // The id is the placeholder the list draws by the members' first names - never the peer.
    expect(row.name).toBe(GROUP_ID);
    // Everything else it carried is kept.
    expect(row.messages).toEqual([HELD_MESSAGE]);
    expect(row.unreadCount).toBe(2);
    expect(saveConversation).toHaveBeenCalledWith(GROUP_ID);
    expect(log.mock.calls.flat().join('\n')).toContain('re-typed as a group');

    const shown = resolveConversationListPresentation({ ...row, nameAt: row.nameAt ?? null }, ME);
    expect(shown.conversationType).toBe('group');
    expect(shown.contactId).toBe(GROUP_ID);
  });

  it('a list still naming the group gives it no label: it is drawn by its id (sealed names, slice C)', async () => {
    const conversations = heldAsDirect();
    await sweep(conversations, serverRow({ name: 'Les amis' }));
    const row = conversations.get(GROUP_ID)!;
    expect(row.conversationType).toBe('group');
    expect(row.name).toBe(GROUP_ID);
  });

  it('stays a group across a reload: the stored name no longer parses as a 1:1', async () => {
    const conversations = heldAsDirect();
    await sweep(conversations, serverRow());
    const meta = toConversationMeta(GROUP_ID, conversations.get(GROUP_ID)!, ME);
    expect(meta.name).toBe(GROUP_ID);
    const restored = restoredConversationRow(meta, ME);
    expect(restored.conversationType).toBe('group');
    expect(restored.directPeerId).toBeUndefined();
  });

  it('leaves a real 1:1 alone', async () => {
    const conversations = heldAsDirect();
    const { saveConversation } = await sweep(conversations, serverRow({ isGroup: false }));
    expect(conversations.get(GROUP_ID)!.conversationType).toBe('direct');
    expect(conversations.get(GROUP_ID)!.directPeerId).toBe(PEER);
    expect(saveConversation).not.toHaveBeenCalled();
  });
});

describe('the boot merge never folds a group the server lists as one', () => {
  const NAME = `${ME}::${PEER}`;
  // The group is the lower id AND the most recent: the one shape the merge folds into.
  const metas = (): ConversationMeta[] => [
    { id: GROUP_ID, name: NAME, lifecycle: 'active', updatedAt: 2000 },
    { id: DM_ID, name: NAME, lifecycle: 'active', updatedAt: 1000 },
  ];
  const storage = () =>
    ({
      init: vi.fn(),
      saveConversation: vi.fn().mockResolvedValue(undefined),
      getConversations: vi.fn().mockResolvedValue([]),
      getConversation: vi.fn().mockResolvedValue(null),
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      deleteMessagesForConversation: vi.fn().mockResolvedValue(undefined),
      saveMessage: vi.fn().mockResolvedValue(undefined),
      saveMessages: vi.fn().mockResolvedValue(undefined),
      getMessages: vi.fn().mockResolvedValue([]),
      moveMessages: vi.fn().mockResolvedValue({ moved: [], alreadyThere: [], kept: [] }),
      countMessages: vi.fn().mockResolvedValue(0),
      getMessagesPage: vi.fn().mockResolvedValue([]),
      deleteOldMessages: vi.fn().mockResolvedValue(0),
    }) as unknown as IStorage;

  it('keeps both rows and deletes nothing when the server says one of them is a group', async () => {
    const store = storage();
    const deleteGroupOnServer = vi.fn(async () => {});
    const lines: string[] = [];
    const kept = await mergeDirectConversationDuplicates(
      metas(),
      ME,
      'k',
      store,
      (l) => lines.push(l),
      {
        getConversationKind: async () => ({ state: 'absent' as const }),
        getGroupMemberIdentities: async () => [ME, PEER],
        getLocalGroups: () => [GROUP_ID, DM_ID, 'e0e00000-0000-4000-8000-000000000003'],
        deleteGroupOnServer,
        getUserGroups: async () => [
          { groupId: GROUP_ID, name: '', isGroup: true },
          { groupId: DM_ID, name: NAME, isGroup: false },
        ],
      }
    );
    expect(kept.map((m) => m.id).sort()).toEqual([DM_ID, GROUP_ID].sort());
    expect(deleteGroupOnServer).not.toHaveBeenCalled();
    expect(store.deleteConversation).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('lists it as a group');
  });

  it('never deletes the group when the real 1:1 is the lower id and the most recent', async () => {
    // The reverse shape: the fold would KEEP the 1:1 and delete the group on the server.
    const LATE_GROUP = 'e0e00000-0000-4000-8000-000000000003';
    const store = storage();
    const deleteGroupOnServer = vi.fn(async () => {});
    const kept = await mergeDirectConversationDuplicates(
      [
        { id: LATE_GROUP, name: NAME, lifecycle: 'active', updatedAt: 1000 },
        { id: DM_ID, name: NAME, lifecycle: 'active', updatedAt: 2000 },
      ],
      ME,
      'k',
      store,
      () => {},
      {
        getConversationKind: async () => ({ state: 'absent' as const }),
        getGroupMemberIdentities: async () => [ME, PEER],
        getLocalGroups: () => [GROUP_ID, DM_ID, 'e0e00000-0000-4000-8000-000000000003'],
        deleteGroupOnServer,
        getUserGroups: async () => [
          { groupId: LATE_GROUP, name: '', isGroup: true },
          { groupId: DM_ID, name: NAME, isGroup: false },
        ],
      }
    );
    expect(kept.map((m) => m.id).sort()).toEqual([DM_ID, LATE_GROUP].sort());
    expect(deleteGroupOnServer).not.toHaveBeenCalled();
    expect(store.deleteConversation).not.toHaveBeenCalled();
  });

  it('folds nothing the server list does not name (an allowlist), and says so once', async () => {
    // An empty answer may be transient; a row it does not name is never deleted on a guess.
    const store = storage();
    const deleteGroupOnServer = vi.fn(async () => {});
    const first: string[] = [];
    const kept = await mergeDirectConversationDuplicates(
      metas(),
      ME,
      'k',
      store,
      (l) => first.push(l),
      {
        deleteGroupOnServer,
        getLocalGroups: () => [GROUP_ID, DM_ID],
        getConversationKind: async () => ({ state: 'absent' as const }),
        getGroupMemberIdentities: async () => [],
        getUserGroups: async () => [],
      }
    );
    expect(kept.map((m) => m.id).sort()).toEqual([DM_ID, GROUP_ID].sort());
    expect(deleteGroupOnServer).not.toHaveBeenCalled();
    expect(store.deleteConversation).not.toHaveBeenCalled();
    expect(first.join('\n')).toContain('does not name it');

    const second: string[] = [];
    await mergeDirectConversationDuplicates(metas(), ME, 'k', store, (l) => second.push(l), {
      getConversationKind: async () => ({ state: 'absent' as const }),
      getGroupMemberIdentities: async () => [ME, PEER],
      getLocalGroups: () => [GROUP_ID, DM_ID, 'e0e00000-0000-4000-8000-000000000003'],
      deleteGroupOnServer,
      getUserGroups: async () => [],
    });
    expect(second.join('\n')).not.toContain('not a fold candidate');
  });

  it('folds nothing when the server list does not answer', async () => {
    const store = storage();
    const deleteGroupOnServer = vi.fn(async () => {});
    const lines: string[] = [];
    await mergeDirectConversationDuplicates(metas(), ME, 'k', store, (l) => lines.push(l), {
      getConversationKind: async () => ({ state: 'absent' as const }),
      getGroupMemberIdentities: async () => [ME, PEER],
      getLocalGroups: () => [GROUP_ID, DM_ID, 'e0e00000-0000-4000-8000-000000000003'],
      deleteGroupOnServer,
      getUserGroups: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(deleteGroupOnServer).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('held this boot');
  });

  it('still folds two groups the server lists as 1:1s (anti-vacuity)', async () => {
    const store = storage();
    const deleteGroupOnServer = vi.fn(async () => {});
    const kept = await mergeDirectConversationDuplicates(metas(), ME, 'k', store, () => {}, {
      getConversationKind: async () => ({ state: 'absent' as const }),
      getGroupMemberIdentities: async () => [ME, PEER],
      getLocalGroups: () => [GROUP_ID, DM_ID, 'e0e00000-0000-4000-8000-000000000003'],
      deleteGroupOnServer,
      getUserGroups: async () => [
        { groupId: GROUP_ID, name: NAME, isGroup: false },
        { groupId: DM_ID, name: NAME, isGroup: false },
      ],
    });
    expect(kept.map((m) => m.id)).toEqual([GROUP_ID]);
    expect(deleteGroupOnServer).toHaveBeenCalledWith(DM_ID);
  });
});
