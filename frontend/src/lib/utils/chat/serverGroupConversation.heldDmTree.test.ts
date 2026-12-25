/**
 * DISCOVERY DRAWS A HELD GROUP FROM ITS OWN TREE, NOT FROM THE SERVER'S NAME (review of #5363).
 * A foreign group named `me::alice`, joined in the background, must not be drawn as the DM with
 * Alice: a later real Welcome would re-key that row and graft the foreign messages into her thread.
 */
import type { Conversation } from '$lib/types';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { ensureConversationForServerGroup } from './serverGroupConversation';
import { reconfirmDirectRowFromTree } from './directTree';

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
    expect((await run(true, new Error('x'), row('alice'))).outcome).toBe('unreadable');
    expect((await run(false, [ME, 'a', 'b'], row('alice'))).outcome).toBe('not-applicable');
  });
});
