import { mergeDirectConversationDuplicates } from './conversations';
import { registerFollowingOutbox } from '../../../test/groupFollowerFakes';
// The outbox is the one follower of a re-key (`groupFollowers.ts`); with none registered the merge
// keeps every duplicate it could not move queued entries off.
let unregisterOutbox: () => void = () => undefined;
beforeEach(() => {
  unregisterOutbox = registerFollowingOutbox();
});
afterEach(() => unregisterOutbox());

import type { ConversationMeta } from '$lib/db/types';
import type { IStorage } from '$lib/db/types';
import type { IMlsService } from '$lib/mls-client/IMlsService';

const ME = 'aaaa0000-0000-0000-0000-000000000000';
const PEER = 'bbbb0000-0000-0000-0000-000000000000';
const PRED_ID = 'pred0000-0000-0000-0000-000000000000';
const SUCC_ID = 'succ0000-0000-0000-0000-000000000000';
const IND_A = 'inda0000-0000-0000-0000-000000000000';
const IND_B = 'indb0000-0000-0000-0000-000000000000';
const TOMB_ID = 'tomb0000-0000-0000-0000-000000000000';
const FRESH_ID = 'fres0000-0000-0000-0000-000000000000';
const NAME = `${ME}::${PEER}`;

function makeMeta(id: string, updatedAt = 1000): ConversationMeta {
  return { id, name: NAME, lifecycle: 'active', updatedAt };
}

function makeStorage(): IStorage {
  return {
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
  } as unknown as IStorage;
}

function makeMlsService(getGroupMetaImpl: (id: string) => unknown): IMlsService {
  return {
    getGroupMeta: vi.fn().mockImplementation((id: string) => Promise.resolve(getGroupMetaImpl(id))),
    deleteGroupOnServer: vi.fn().mockResolvedValue(undefined),
    getConversationKind: async () => ({ state: 'absent' as const }),
    getGroupMemberIdentities: vi.fn().mockResolvedValue([ME, PEER]),
    // Every id of this file is HELD here: the tree is the second witness of a fold.
    getLocalGroups: vi.fn(() => [
      PRED_ID,
      SUCC_ID,
      IND_A,
      IND_B,
      TOMB_ID,
      FRESH_ID,
      'cccc1111-0000-0000-0000-000000000001',
      'cccc1111-0000-0000-0000-000000000002',
    ]),
    // Every id of this file is a 1:1 on the server: a fold is allowed only on that word.
    getUserGroups: vi.fn().mockResolvedValue(
      [PRED_ID, SUCC_ID, IND_A, IND_B, TOMB_ID, FRESH_ID].map((groupId) => ({
        groupId,
        name: NAME,
        isGroup: false,
      }))
    ),
  } as unknown as IMlsService;
}

describe('mergeDirectConversationDuplicates', () => {
  it('decides nothing when the most recent group is not the lowest id', async () => {
    // SUCC is the more recent, PRED the lower id. Folding into SUCC would delete PRED on the server,
    // and a peer whose recency keeps PRED deletes SUCC: both gone. So both rows and groups stay.
    const storage = makeStorage();
    const mls = makeMlsService(() => null);

    const result = await mergeDirectConversationDuplicates(
      [makeMeta(PRED_ID, 900), makeMeta(SUCC_ID, 1000)],
      ME,
      'pin',
      storage,
      () => {},
      mls
    );

    expect(result.map((c) => c.id).sort()).toEqual([PRED_ID, SUCC_ID].sort());
    expect(storage.deleteConversation).not.toHaveBeenCalled();
    expect(mls.deleteGroupOnServer).not.toHaveBeenCalled();
  });

  it('folds into the lowest id when it is also the most recent, and deletes the other on the server', async () => {
    // Two independent groups for the same peer (two devices opened the conv at the same time).
    const storage = makeStorage();
    const mls = makeMlsService(() => null); // aucune relation successeur

    const lowerAndNewer = makeMeta(IND_A, 1000);
    const higherAndOlder = makeMeta(IND_B, 500);

    const result = await mergeDirectConversationDuplicates(
      [higherAndOlder, lowerAndNewer],
      ME,
      'pin',
      storage,
      () => {},
      mls
    );

    expect(result.map((c) => c.id)).toContain(IND_A);
    expect(result.map((c) => c.id)).not.toContain(IND_B);
    expect(storage.deleteConversation).toHaveBeenCalledWith(IND_B);
    // deleteGroupOnServer MUST be called to prevent resurrection via discoverMissingGroups
    expect((mls.deleteGroupOnServer as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    expect((mls.deleteGroupOnServer as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(IND_B);
  });

  it('never folds a group whose own MLS tree does not hold the pair peer, whatever the server lists (review of #5363)', async () => {
    const storage = makeStorage();
    const mls = makeMlsService(() => null);
    // IND_B is listed as a 1:1 with PEER, but its tree is this account plus a stranger.
    (mls.getGroupMemberIdentities as ReturnType<typeof vi.fn>).mockImplementation(
      async (id: string) =>
        id === IND_B ? [ME, 'cccc0000-0000-0000-0000-000000000000'] : [ME, PEER]
    );

    const result = await mergeDirectConversationDuplicates(
      [makeMeta(IND_B, 500), makeMeta(IND_A, 1000)],
      ME,
      'pin',
      storage,
      () => {},
      mls
    );

    expect(result.map((c) => c.id).sort()).toEqual([IND_A, IND_B].sort());
    expect(storage.deleteConversation).not.toHaveBeenCalled();
    expect(mls.deleteGroupOnServer).not.toHaveBeenCalled();
  });

  it('folds and deletes nothing when a candidate tree cannot be read', async () => {
    const storage = makeStorage();
    const mls = makeMlsService(() => null);
    (mls.getGroupMemberIdentities as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('no state')
    );

    const result = await mergeDirectConversationDuplicates(
      [makeMeta(IND_B, 500), makeMeta(IND_A, 1000)],
      ME,
      'pin',
      storage,
      () => {},
      mls
    );

    expect(result.map((c) => c.id).sort()).toEqual([IND_A, IND_B].sort());
    expect(storage.deleteConversation).not.toHaveBeenCalled();
    expect(mls.deleteGroupOnServer).not.toHaveBeenCalled();
  });

  it('says once, not at every boot, that a candidate tree does not confirm the peer', async () => {
    const A = 'cccc1111-0000-0000-0000-000000000001';
    const B = 'cccc1111-0000-0000-0000-000000000002';
    const storage = makeStorage();
    const mls = makeMlsService(() => null);
    (mls.getUserGroups as ReturnType<typeof vi.fn>).mockResolvedValue(
      [A, B].map((groupId) => ({ groupId, name: NAME, isGroup: false }))
    );
    (mls.getGroupMemberIdentities as ReturnType<typeof vi.fn>).mockResolvedValue([ME, 'x', 'y']);
    const lines: string[] = [];
    for (let boot = 0; boot < 2; boot++) {
      await mergeDirectConversationDuplicates(
        [makeMeta(A, 1000), makeMeta(B, 500)],
        ME,
        'pin',
        storage,
        (l) => lines.push(l),
        mls
      );
    }
    expect(lines.filter((l) => l.includes('tree does not confirm that peer')).length).toBe(2);
  });

  it('an UNHELD candidate never survives and never causes a server delete of a held 1:1 (round 6)', async () => {
    // F: foreign, unheld, lowest id AND most recent - the survivor the old rule would have picked.
    const F = 'aaaa9999-0000-0000-0000-000000000001';
    const R = 'dddd2222-0000-0000-0000-000000000002';
    const storage = makeStorage();
    const mls = makeMlsService(() => null);
    (mls.getUserGroups as ReturnType<typeof vi.fn>).mockResolvedValue(
      [F, R].map((groupId) => ({ groupId, name: NAME, isGroup: false }))
    );
    (mls.getLocalGroups as ReturnType<typeof vi.fn>).mockReturnValue([R]);
    const lines: string[] = [];

    const result = await mergeDirectConversationDuplicates(
      [makeMeta(F, 2000), makeMeta(R, 1000)],
      ME,
      'pin',
      storage,
      (l) => lines.push(l),
      mls
    );

    expect(mls.deleteGroupOnServer).not.toHaveBeenCalled();
    expect(mls.getGroupMemberIdentities).not.toHaveBeenCalledWith(F);
    expect(result.map((c) => c.id).sort()).toEqual([F, R].sort());
    expect(lines.some((l) => l.includes('holds no state for it'))).toBe(true);
  });

  it('an empty local group list folds nothing and says why once', async () => {
    const A = 'dddd2222-0000-0000-0000-000000000001';
    const B = 'dddd2222-0000-0000-0000-000000000002';
    const storage = makeStorage();
    const mls = makeMlsService(() => null);
    (mls.getUserGroups as ReturnType<typeof vi.fn>).mockResolvedValue(
      [A, B].map((groupId) => ({ groupId, name: NAME, isGroup: false }))
    );
    (mls.getLocalGroups as ReturnType<typeof vi.fn>).mockReturnValue([]);
    const lines: string[] = [];

    for (let i = 0; i < 2; i++) {
      const result = await mergeDirectConversationDuplicates(
        [makeMeta(B, 500), makeMeta(A, 1000)],
        ME,
        'pin',
        storage,
        (l) => lines.push(l),
        mls
      );
      expect(result.map((c) => c.id).sort()).toEqual([A, B]);
    }

    expect(mls.deleteGroupOnServer).not.toHaveBeenCalled();
    expect(mls.getGroupMemberIdentities).not.toHaveBeenCalled();
    expect(lines.filter((l) => l.includes('lists no local group state yet')).length).toBe(1);
  });
});

/**
 * A TOMBSTONE IS NOT A CANDIDATE, and this file is where the worse of its two consequences lives.
 *
 * Reported by the user 2026-08-23: a 1v1 pending local deletion blocked the arrival of the NEW
 * conversation with that same peer. Discovery merely declined to create a row - annoying. HERE the
 * same oversight DESTROYS: the merge picks the most RECENT of a peer's records as canonical and
 * deletes every other one locally AND on the server, so a tombstone that happens to be newer takes
 * the fresh conversation's messages and deletes the fresh group for BOTH parties.
 *
 * Both orderings are pinned, because `updatedAt` is what decided the outcome and either device may
 * hold either order. Recency still picks the group kept; a fold happens only into the lowest id.
 */
describe('mergeDirectConversationDuplicates - a record pending deletion', () => {
  const tomb = (updatedAt: number): ConversationMeta => ({
    id: TOMB_ID,
    name: NAME,
    lifecycle: 'removed',
    updatedAt,
  });

  it('does not take a fresh conversation with the same peer, even when it is the newer record', async () => {
    const storage = makeStorage();
    const mls = makeMlsService(() => null);

    const result = await mergeDirectConversationDuplicates(
      [tomb(2000), makeMeta(FRESH_ID, 1000)],
      ME,
      'pin',
      storage,
      () => {},
      mls
    );

    // BOTH SURVIVE. The tombstone stays until a MANUAL deletion (rules 2 and 4) and the new
    // conversation is untouched - nothing is merged, nothing is deleted, and above all the group
    // is not deleted on the server, which would take it from the peer as well.
    expect(result.map((c) => c.id).sort()).toEqual([FRESH_ID, TOMB_ID].sort());
    expect(storage.deleteConversation).not.toHaveBeenCalled();
    expect(mls.deleteGroupOnServer).not.toHaveBeenCalled();
  });

  it('is not absorbed INTO the fresh one either, when it is the older record', async () => {
    // The mirror case, and it is not symmetric: here the tombstone would be the one deleted, which
    // looks harmless and is not - a record kept deliberately until the user removes it would vanish
    // on a login, and its messages would surface inside a conversation the user thinks is new.
    const storage = makeStorage();
    const mls = makeMlsService(() => null);

    const result = await mergeDirectConversationDuplicates(
      [tomb(500), makeMeta(FRESH_ID, 1000)],
      ME,
      'pin',
      storage,
      () => {},
      mls
    );

    expect(result.map((c) => c.id).sort()).toEqual([FRESH_ID, TOMB_ID].sort());
    expect(storage.deleteConversation).not.toHaveBeenCalled();
    expect(mls.deleteGroupOnServer).not.toHaveBeenCalled();
  });

  it('still merges two LIVE duplicates, so the guard is the lifecycle and not the peer', async () => {
    // The anti-vacuity case: a guard that switched the merge off entirely would pass both cases
    // above and break the thing this function exists for.
    const storage = makeStorage();
    const mls = makeMlsService(() => null);

    const result = await mergeDirectConversationDuplicates(
      [makeMeta(IND_A, 1000), makeMeta(IND_B, 900)],
      ME,
      'pin',
      storage,
      () => {},
      mls
    );

    expect(result.map((c) => c.id)).toEqual([IND_A]);
    expect(storage.deleteConversation).toHaveBeenCalledWith(IND_B);
  });
});
