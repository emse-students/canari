// @vitest-environment happy-dom
import { handleSystemEvent } from './systemMessageHandler';
import { fakeHistorySealEngine } from '$lib/mls-client/test/fixtures/fakeHistorySealEngine';
import { digestIdentity } from '$lib/utils/chat/historyDigestRendezvous';
import {
  forgetHistoryAsks,
  noteHistoryAsk,
  noteJoinSolicited,
  startHistoryAskSession,
} from '$lib/utils/chat/historyAddressing';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/**
 * A PAGE STARTED BETWEEN AN ASK AND ITS ANSWER (docs/wiki/protocols/history-answer-addressing.md, "An
 * answer outlives the page that asked"). Read on dev, 2026-11-18 and 2026-12-05: a new device,
 * admitted to many groups at once, restarted its page within seconds of the Welcomes; the inviters'
 * pushes and the answers to its first digests then reached the NEW page and were refused at error as
 * unsolicited - the same line a forged frame earns.
 */
const ME = 'me';
const MY_DEVICE = 'device-me';
const INVITER = 'peer';
const ASKED_AT = 1_700_000_000_000;
const sealEngine = fakeHistorySealEngine();
const ADDRESSED = { channel: 'live', addressed: true, senderDeviceId: 'peer-phone' };

function makeCtx(group: string) {
  const conversations = new Map<string, any>();
  conversations.set(group, { id: group, unreadCount: 0, messages: [] });
  return {
    mlsService: {
      getDeviceId: () => MY_DEVICE,
      historySealEngine: () => sealEngine,
      getGroupWithheld: vi.fn().mockResolvedValue(new Map([[ME, []]])),
    },
    storage: null,
    userId: ME,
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
    convo: conversations.get(group),
    convoKey: group,
    senderNorm: INVITER,
    persistMlsStateNow: vi.fn(),
    deliveryMeta: ADDRESSED,
  };
}

/** A new page of the same device: nothing held in memory, the same account and device bound. */
const restartPage = () => startHistoryAskSession(ME, () => MY_DEVICE);

describe('history_bundle - an answer reaching a page started after the ask', () => {
  beforeEach(() => {
    localStorage.clear();
    restartPage();
  });
  afterEach(() => forgetHistoryAsks());

  it("a device admitted to many groups at once takes every inviter's push after a restart, and accuses nobody", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const groups = Array.from({ length: 6 }, (_, i) => `group-${i}`);
    for (const g of groups) noteJoinSolicited(g, INVITER, ASKED_AT);
    restartPage();

    for (const g of groups) {
      const ctx = makeCtx(g);
      await handleSystemEvent(
        'history_bundle',
        {
          messages: [],
          to: digestIdentity(ME, MY_DEVICE),
          join: true,
          last: true,
          readWatermarks: { [INVITER]: 5000 },
        },
        ctx as any
      );
      // The push's state is taken - it is the one answer that may hand it over.
      expect(ctx.conversations.get(g).readWatermarks).toEqual({ [INVITER]: 5000 });
    }

    expect(error.mock.calls.filter(([l]) => String(l).includes('REFUSED'))).toEqual([]);
    error.mockRestore();
  });

  it('an answer to a digest an earlier page sent is not ingested, and is said as what it is - not at error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secret = crypto.getRandomValues(new Uint8Array(32)).map((b) => b | 1);
    noteHistoryAsk(
      'group-0',
      'req-00000001',
      { kind: 'digest', since: 0, askedAt: ASKED_AT },
      secret
    );
    restartPage();
    const ctx = makeCtx('group-0');

    await handleSystemEvent(
      'history_bundle',
      {
        to: digestIdentity(ME, MY_DEVICE),
        requestId: 'req-00000001',
        last: true,
        sealed: 'sealed-to-the-key-the-earlier-page-held',
      },
      ctx as any
    );

    expect(ctx.batchAddMessages).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(ctx.log.mock.calls.join(' ')).toContain(
      'answers an ask an earlier page of this device made'
    );
    error.mockRestore();
  });

  it('an answer naming an id this device never made still accuses, at error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx('group-0');

    await handleSystemEvent(
      'history_bundle',
      { to: digestIdentity(ME, MY_DEVICE), requestId: 'req-99999999', last: true, sealed: 'x' },
      ctx as any
    );

    expect(error.mock.calls.join(' ')).toContain(' - no-open-ask ');
    error.mockRestore();
  });
});
