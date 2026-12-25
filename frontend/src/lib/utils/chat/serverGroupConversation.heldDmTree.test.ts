/**
 * DISCOVERY DRAWS A HELD GROUP FROM ITS OWN TREE, NOT FROM THE SERVER'S NAME (review of #5363).
 * A foreign group named `me::alice`, joined in the background, must not be drawn as the DM with
 * Alice: a later real Welcome would re-key that row and graft the foreign messages into her thread.
 */
import type { Conversation } from '$lib/types';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { ensureConversationForServerGroup } from './serverGroupConversation';

const ME = 'u1';
const GROUP = 'e4c1f0aa-0000-4000-8000-000000000009';

async function discover(held: boolean, tree: () => Promise<string[]>) {
  const conversations = new Map<string, Conversation>();
  const log = vi.fn();
  await ensureConversationForServerGroup(
    { groupId: GROUP, name: `${ME}::alice`, isGroup: false },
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
});
