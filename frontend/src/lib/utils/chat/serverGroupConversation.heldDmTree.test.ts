/**
 * DISCOVERY DRAWS A HELD GROUP FROM ITS OWN TREE, NOT FROM THE SERVER'S NAME (review of #5363).
 * A foreign group named `me::alice`, joined in the background, must not be drawn as the DM with
 * Alice: a later real Welcome would re-key that row and graft the foreign messages into her thread.
 */
import type { Conversation } from '$lib/types';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { ensureConversationForServerGroup } from './serverGroupConversation';
import { forgetDirectReconfirmations, reconfirmDirectRowFromTree } from './directTree';

const ME = 'u1';
const GROUP = 'e4c1f0aa-0000-4000-8000-000000000009';

async function discover(
  held: boolean,
  tree: () => Promise<string[]>,
  conversations = new Map<string, Conversation>(),
  named = 'alice'
) {
  const log = vi.fn();
  await ensureConversationForServerGroup(
    { groupId: GROUP, name: `${ME}::${named}`, isGroup: false },
    {
      mlsService: {
        getLocalGroups: () => (held ? [GROUP] : []),
        getGroupMemberIdentities: vi.fn(tree),
        getGroupUserMembers: vi.fn(async () => []),
        notifyConversationAvailable: vi.fn(),
      } as unknown as IMlsService,
      userId: ME,
      conversations,
      saveConversation: vi.fn(async () => {}),
      owedExits: new Set<string>(),
      log,
    }
  );
  return conversations.get(GROUP);
}

describe('discovery of a group this device holds', () => {
  it('draws a group when the held tree is foreign, whatever the server name says', async () => {
    const row = await discover(true, async () => [ME, 'mallory', 'eve']);
    expect(row?.conversationType).toBe('group');
    expect(row?.directPeerId).toBeUndefined();
  });

  it('draws the DM when the held tree is this account plus the peer', async () => {
    const row = await discover(true, async () => [ME, 'alice']);
    expect(row?.conversationType).toBe('direct');
    expect(row?.directPeerId).toBe('alice');
  });

  it('keeps the name reading when the held tree cannot be read', async () => {
    const row = await discover(true, async () => {
      throw new Error('no state');
    });
    expect(row?.conversationType).toBe('direct');
  });

  it('a group not held here has no tree to read: the name reading stands until the Welcome', async () => {
    const row = await discover(false, async () => [ME, 'mallory', 'eve']);
    expect(row?.conversationType).toBe('direct');
  });

  it("a name for bob on a tree holding alice draws the DM with alice, the tree's peer", async () => {
    const row = await discover(true, async () => [ME, 'alice'], undefined, 'bob');
    expect(row?.conversationType).toBe('direct');
    expect(row?.directPeerId).toBe('alice');
  });

  it('THE RECOVERY ORDER: drawn while not held, held later with a foreign tree, the next pass re-types the row', async () => {
    const conversations = new Map<string, Conversation>();
    const first = await discover(false, async () => [ME, 'mallory', 'eve'], conversations);
    expect(first?.conversationType).toBe('direct');
    const second = await discover(true, async () => [ME, 'mallory', 'eve'], conversations);
    expect(second?.conversationType).toBe('group');
    expect(second?.directPeerId).toBeUndefined();
  });
});

describe('reconfirmDirectRowFromTree', () => {
  const row = (peer: string) =>
    ({
      id: GROUP,
      name: peer,
      contactName: peer,
      directPeerId: peer,
      conversationType: 'direct',
      messages: [],
      lifecycle: 'active',
      readWatermarks: { x: 1 },
    }) as unknown as Conversation;
  const run = async (held: boolean, tree: string[] | Error, r: Conversation) => {
    const conversations = new Map([[GROUP, r]]);
    const save = vi.fn(async () => {});
    const outcome = await reconfirmDirectRowFromTree(
      {
        getLocalGroups: () => (held ? [GROUP] : []),
        getGroupMemberIdentities: async () => {
          if (tree instanceof Error) throw tree;
          return tree;
        },
      } as never,
      conversations,
      GROUP,
      ME,
      vi.fn(),
      save
    );
    return { outcome, row: conversations.get(GROUP)!, save };
  };

  it('keeps a confirmed row and saves nothing', async () => {
    const r = await run(true, [ME, 'alice'], row('alice'));
    expect(r.outcome).toBe('confirmed');
    expect(r.save).not.toHaveBeenCalled();
  });
  it('takes the tree peer and keeps the watermarks', async () => {
    const r = await run(true, [ME, 'bob'], row('alice'));
    expect(r.outcome).toBe('repeered');
    expect(r.row.directPeerId).toBe('bob');
    expect(r.row.readWatermarks).toEqual({ x: 1 });
    expect(r.save).toHaveBeenCalled();
  });
  it('re-types a foreign row as a group', async () => {
    const r = await run(true, [ME, 'a', 'b'], row('alice'));
    expect(r.outcome).toBe('retyped');
    expect(r.row.conversationType).toBe('group');
  });
  it('leaves an unreadable row and a not-held row alone', async () => {
    expect((await run(true, new Error('x'), row('alice'))).outcome).toBe('left');
    expect((await run(false, [ME, 'a', 'b'], row('alice'))).outcome).toBe('not-applicable');
  });

  it("a REVOKED peer device (no peer leaf) or this account's OWN EVICTION leaves the DM a DM", async () => {
    const revoked = await run(true, [ME], row('alice'));
    expect(revoked.outcome).toBe('left');
    expect(revoked.row.conversationType).toBe('direct');
    expect(revoked.save).not.toHaveBeenCalled();
    const evicted = await run(true, ['alice'], row('alice'));
    expect(evicted.outcome).toBe('left');
    expect(evicted.row.conversationType).toBe('direct');
    expect(evicted.row.directPeerId).toBe('alice');
  });

  it('is memoised at the epoch: an unchanged epoch is not re-read, a moved one is', async () => {
    forgetDirectReconfirmations();
    const reads = vi.fn(async () => [ME, 'alice']);
    let epoch = 5;
    const mls = {
      getLocalGroups: () => [GROUP],
      getGroupMemberIdentities: reads,
      getEpoch: () => epoch,
    } as never;
    const conversations = new Map([[GROUP, row('alice')]]);
    for (let i = 0; i < 3; i++) {
      await reconfirmDirectRowFromTree(mls, conversations, GROUP, ME, vi.fn());
    }
    expect(reads).toHaveBeenCalledTimes(1);
    epoch = 6;
    await reconfirmDirectRowFromTree(mls, conversations, GROUP, ME, vi.fn());
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it('does nothing when the row stopped being a live DM while the tree was read', async () => {
    forgetDirectReconfirmations();
    const conversations = new Map([[GROUP, row('alice')]]);
    const outcome = await reconfirmDirectRowFromTree(
      {
        getLocalGroups: () => [GROUP],
        getGroupMemberIdentities: async () => {
          conversations.set(GROUP, { ...conversations.get(GROUP)!, conversationType: 'group' });
          return [ME, 'a', 'b'];
        },
      } as never,
      conversations,
      GROUP,
      ME,
      vi.fn()
    );
    expect(outcome).toBe('vanished');
    expect(conversations.get(GROUP)?.conversationType).toBe('group');
  });
});

describe('a known DM row at discovery', () => {
  const known = (): Map<string, Conversation> =>
    new Map([
      [
        GROUP,
        {
          id: GROUP,
          name: 'alice',
          contactName: 'alice',
          directPeerId: 'alice',
          conversationType: 'direct',
          messages: [],
          lifecycle: 'active',
        } as unknown as Conversation,
      ],
    ]);
  const sweepKnown = async (held: boolean, tree: string[], isGroup: boolean) => {
    forgetDirectReconfirmations();
    const conversations = known();
    await ensureConversationForServerGroup(
      { groupId: GROUP, name: 'x', isGroup },
      {
        mlsService: {
          getLocalGroups: () => (held ? [GROUP] : []),
          getGroupMemberIdentities: async () => tree,
        } as unknown as IMlsService,
        userId: ME,
        conversations,
        saveConversation: vi.fn(async () => {}),
        owedExits: new Set<string>(),
        log: vi.fn(),
      }
    );
    return conversations.get(GROUP);
  };

  it('a HELD 1:1 the server lists as isGroup:true stays a DM (the tree decides)', async () => {
    expect((await sweepKnown(true, [ME, 'alice'], true))?.conversationType).toBe('direct');
  });
  it('a held DM whose peer was revoked, or this account evicted, stays a DM', async () => {
    expect((await sweepKnown(true, [ME], true))?.conversationType).toBe('direct');
    expect((await sweepKnown(true, ['alice'], true))?.conversationType).toBe('direct');
  });
  it('a held row on a third-party tree becomes a group', async () => {
    expect((await sweepKnown(true, [ME, 'a', 'b'], false))?.conversationType).toBe('group');
  });
  it('control: for a group NOT held the server flag still re-types', async () => {
    expect((await sweepKnown(false, [], true))?.conversationType).toBe('group');
  });
});
