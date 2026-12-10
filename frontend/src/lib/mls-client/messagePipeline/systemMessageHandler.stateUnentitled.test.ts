import { handleSystemEvent } from './systemMessageHandler';
import {
  awaitProbe,
  digestIdentity,
  resetHistoryDigestRendezvousForTests,
} from '$lib/utils/chat/historyDigestRendezvous';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/**
 * A `history_state` frame carries the spans its sender was not entitled to (the entitlement floor):
 * the receiver hands them to the election's responder, which leaves them out of its own key. A frame
 * without the field is an older build's and keeps its exact old shape.
 */

const PEER = digestIdentity('peer', 'device-peer');
const GROUP = 'g1';

function makeCtx() {
  const conversations = new Map<string, any>();
  conversations.set(GROUP, { id: GROUP, unreadCount: 0, messages: [] });
  return {
    mlsService: { getDeviceId: () => 'device-me' },
    storage: null,
    userId: 'me',
    deviceKey: () => 'device-key',
    conversations,
    messageReactions: new ReactionsByConversation(),
    addMessageToChat: vi.fn(),
    batchAddMessages: vi.fn(),
    deleteConversation: vi.fn(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    getSelectedContact: () => null,
    setSelectedContact: vi.fn(),
    onReadStateAdvanced: vi.fn(),
    log: vi.fn(),
    convo: conversations.get(GROUP),
    convoKey: GROUP,
    senderNorm: 'peer',
    persistMlsStateNow: vi.fn(),
  };
}

const FRAME = { from: PEER, key: 'ab'.repeat(8), since: 0 };

beforeEach(() => {
  resetHistoryDigestRendezvousForTests();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('a history_state frame', () => {
  it('hands the stated windows to the responder', async () => {
    await handleSystemEvent(
      'history_state',
      { ...FRAME, unentitled: [[100, 200]] },
      makeCtx() as any
    );

    await expect(awaitProbe(GROUP, PEER, 5_000, 0)).resolves.toMatchObject({
      kind: 'state',
      unentitled: [{ from: 100, until: 200 }],
    });
  });

  it('keeps its exact shape without the field (an older build)', async () => {
    await handleSystemEvent('history_state', FRAME, makeCtx() as any);

    const probe = await awaitProbe(GROUP, PEER, 5_000, 0);
    expect(probe).toMatchObject({ kind: 'state' });
    expect(probe).not.toHaveProperty('unentitled');
  });

  it('reads malformed windows as none, without dropping the probe', async () => {
    await handleSystemEvent('history_state', { ...FRAME, unentitled: 'nope' }, makeCtx() as any);

    const probe = await awaitProbe(GROUP, PEER, 5_000, 0);
    expect(probe).toMatchObject({ kind: 'state', key: FRAME.key });
    expect(probe).not.toHaveProperty('unentitled');
  });
});
