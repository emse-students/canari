const { noteRepairLanded } = vi.hoisted(() => ({ noteRepairLanded: vi.fn() }));
vi.mock('$lib/utils/chat/historyReconcile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/historyReconcile')>()),
  noteRepairLanded,
}));

import { handleSystemEvent } from './systemMessageHandler';
import { digestIdentity } from '$lib/utils/chat/historyDigestRendezvous';
import {
  forgetHistoryAsks,
  mintHistoryRequestId,
  noteHistoryAsk,
} from '$lib/utils/chat/historyAddressing';
import { historyStateKey } from '$lib/utils/chat/historyStateKey';
import { m } from '$lib/paraglide/messages';
import { historySealAad, mintHistoryAnswerKey, sealHistoryContent } from '$lib/crypto/historySeal';
import { fakeHistorySealEngine } from '$lib/mls-client/test/fixtures/fakeHistorySealEngine';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/**
 * A `history_bundle` reaches the rows memory does not show, and carries a deletion onto a row this
 * device holds even when it is the addressed answer to an ask (2026-11-02, the follow-up of the
 * owner's deleted-message report).
 *
 * The relayer is the AUTHOR throughout, which is what lets a bundle mutate a row without a
 * signature (`relayerVouches`, `bundleVetting.ts`) - the signed path is pinned by
 * `systemMessageHandler.bundleAuthorship.test.ts`.
 */
const ME = 'me';
const MY_DEVICE = 'device-me';
const GROUP = 'g1';
const AUTHOR = 'alice';
/** The seal's rules without its cryptography: every answer to an ask is sealed to its key. */
const sealEngine = fakeHistorySealEngine();

function makeCtx(senderNorm: string, rows: Record<string, any>, shown: any[] = []) {
  const conversations = new Map<string, any>();
  conversations.set(GROUP, { id: GROUP, unreadCount: 0, messages: shown });
  const store = new Map<string, any>(Object.entries(rows));
  const storage = {
    getMessagesByIds: vi.fn(async (_c: string, ids: string[]) => ({
      rows: new Map(ids.filter((id) => store.has(id)).map((id) => [id, { ...store.get(id) }])),
      unreadable: new Set<string>(),
    })),
    mergeMessages: vi.fn(async (_c: string, ids: string[], merge: (row: any) => any) => {
      const written = new Set<string>();
      for (const id of ids) {
        const row = store.get(id);
        const next = row ? merge({ ...row }) : null;
        if (next) {
          store.set(id, next);
          written.add(id);
        }
      }
      return written;
    }),
    getPendingMutations: vi.fn(async () => ({ entries: [], removedUnreadable: 0 })),
    updateMessage: vi.fn(async (id: string, patch: any) => {
      const row = store.get(id);
      if (!row) return;
      const next = { ...row };
      for (const [k, v] of Object.entries(patch)) if (v !== undefined) next[k] = v;
      store.set(id, next);
    }),
  };
  const ctx = {
    mlsService: {
      getDeviceId: () => MY_DEVICE,
      historySealEngine: () => sealEngine,
      getGroupWithheld: vi.fn().mockResolvedValue(new Map([[ME, []]])),
    },
    storage,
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
    convo: conversations.get(GROUP),
    convoKey: GROUP,
    senderNorm,
    persistMlsStateNow: vi.fn(),
  };
  return { ctx, store };
}

const STORED = {
  id: 'm1',
  conversationId: GROUP,
  senderId: AUTHOR,
  content: 'hello',
  timestamp: 1000,
};
/** The author's own copy of `m1`, deleted, as `serializeForBundle` relays a tombstone. */
const TOMBSTONE = {
  id: 'm1',
  senderId: AUTHOR,
  content: 'deleted',
  timestamp: 1000,
  isDeleted: true,
};

beforeEach(() => {
  forgetHistoryAsks();
  noteRepairLanded.mockClear();
});

describe('history_bundle - the repair landing', () => {
  // THE ONE DISCHARGE of a proof of incompleteness (HEAL-repair): this device's store changed, so
  // every member that said it holds nothing we lack compared against a store we no longer have.
  it('discharges the proof when it ADDS a message, and only then', async () => {
    const { ctx } = makeCtx(AUTHOR, { m1: STORED });

    await handleSystemEvent('history_bundle', { messages: [TOMBSTONE] }, ctx as any);
    expect(noteRepairLanded).not.toHaveBeenCalled();

    await handleSystemEvent(
      'history_bundle',
      { messages: [{ id: 'm2', senderId: AUTHOR, content: 'new', timestamp: 2000 }] },
      ctx as any
    );
    expect(ctx.batchAddMessages).toHaveBeenCalled();
    expect(noteRepairLanded).toHaveBeenCalledWith(GROUP, AUTHOR, expect.any(Function));
  });
});

describe('history_bundle - a held DEVICE-LOCAL row a peer relays is shared', () => {
  // The peer holds the same id unflagged (an old build, or a copy from before the property): this
  // device never describes the id, so every exchange asks for it again until the flag is cleared.
  it('clears the flag on the stored row, once the bundle is vetted', async () => {
    const { ctx, store } = makeCtx(AUTHOR, { m1: { ...STORED, deviceLocal: true } });

    await handleSystemEvent(
      'history_bundle',
      { messages: [{ id: 'm1', senderId: AUTHOR, content: 'hello', timestamp: 1000 }] },
      ctx as any
    );

    expect(store.get('m1').deviceLocal).not.toBe(true);
  });

  it('leaves a flagged row alone when the bundle does not name it', async () => {
    const { ctx, store } = makeCtx(AUTHOR, { m1: { ...STORED, deviceLocal: true } });

    await handleSystemEvent(
      'history_bundle',
      { messages: [{ id: 'm2', senderId: AUTHOR, content: 'new', timestamp: 2000 }] },
      ctx as any
    );

    expect(store.get('m1').deviceLocal).toBe(true);
  });
});

describe('history_bundle - rows memory does not show', () => {
  it('tombstones a STORED row the bundle names, and never adds it again', async () => {
    const { ctx, store } = makeCtx(AUTHOR, { m1: STORED });

    await handleSystemEvent('history_bundle', { messages: [TOMBSTONE] }, ctx as any);

    expect(store.get('m1')).toMatchObject({ isDeleted: true, authorship: null });
    expect(store.get('m1').content).toBe(m.chat_system_message_deleted());
    expect(ctx.batchAddMessages).not.toHaveBeenCalled();
  });

  it('takes nothing onto a stored row from a relayer that is not its author', async () => {
    const { ctx, store } = makeCtx('mallory', { m1: STORED });

    await handleSystemEvent('history_bundle', { messages: [TOMBSTONE] }, ctx as any);

    expect(store.get('m1')).toEqual(STORED);
  });
});

describe('history_bundle - an addressed answer carries a deletion onto a held row', () => {
  /**
   * An answer to the digest this device asked, as the reconciliation exchange delivers it: sealed to
   * the ask's key by the answering device (`ctx.senderNorm` on `device-alice`).
   */
  async function answer(ctx: any, messages: unknown[]) {
    const requestId = mintHistoryRequestId();
    const key = await mintHistoryAnswerKey(sealEngine);
    noteHistoryAsk(GROUP, requestId, { kind: 'digest', since: 0, askedAt: 1_000_000 }, key.secret);
    const to = digestIdentity(ME, MY_DEVICE);
    const sealed = await sealHistoryContent(
      sealEngine,
      key.answerKey,
      historySealAad(GROUP, requestId, to, digestIdentity(ctx.senderNorm, 'device-alice')),
      { messages }
    );
    await handleSystemEvent(
      'history_bundle',
      { sealed, requestId, to, last: true },
      { ...ctx, deliveryMeta: { addressed: true, senderDeviceId: 'device-alice' } }
    );
  }

  it('applies it - shown and stored - so the two state keys agree and the exchange stops', async () => {
    const shownRow = { id: 'm1', senderId: AUTHOR, content: 'hello', timestamp: new Date(1000) };
    const { ctx, store } = makeCtx(AUTHOR, { m1: STORED }, [shownRow]);
    const answerer = [{ ...STORED, isDeleted: true, content: 'deleted' }];
    expect(await historyStateKey([store.get('m1')])).not.toBe(await historyStateKey(answerer));

    await answer(ctx, [TOMBSTONE]);

    expect(ctx.conversations.get(GROUP).messages[0].isDeleted).toBe(true);
    expect(store.get('m1').isDeleted).toBe(true);
    expect(await historyStateKey([store.get('m1')])).toBe(await historyStateKey(answerer));
  });

  it('still refuses it from a relayer that is not the author', async () => {
    const { ctx, store } = makeCtx('mallory', { m1: STORED });

    await answer(ctx, [TOMBSTONE]);

    expect(store.get('m1').isDeleted).toBeUndefined();
  });

  it('changes nothing else on a held row - an addressed answer still only adds', async () => {
    const { ctx, store } = makeCtx(AUTHOR, { m1: STORED });

    await answer(ctx, [{ ...STORED, content: 'edited', isEdited: true, editedAt: 5000 }]);

    expect(store.get('m1')).toEqual(STORED);
  });
});
