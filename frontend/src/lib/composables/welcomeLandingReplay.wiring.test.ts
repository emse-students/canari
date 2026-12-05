/**
 * FROM THE WELCOME'S LANDING TO THE REPLAY, END TO END (review of #4455).
 *
 * An archive replay of a group not held yet consumes nothing (`history.unheldGroup.test.ts`); the
 * frames it left are read by the replay the landing fires. That chain crosses three modules - the
 * session registers the listener, the shell hands `options` through, the composable runs the load -
 * and a break in any link leaves the frames to the next cold start. This drives the chain from the
 * registration's handler to `replayConversationHistory`, with a stored page AND a cursor in place:
 * the state in which a non-forced load probes, finds nothing new, and never replays.
 */
import { withoutAnyComments } from '$lib/styles/markupSources';
import type { Conversation } from '$lib/types';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';
import { readSource } from '../../test/sourceTree';

const replayConversationHistory = vi.hoisted(() => vi.fn());
const readHistoryStreamCursor = vi.hoisted(() => vi.fn());
const reconcileGroup = vi.hoisted(() => vi.fn());

vi.mock('$lib/utils/chat/history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/chat/history')>();
  return { ...actual, replayConversationHistory, readHistoryStreamCursor };
});
vi.mock('$lib/utils/chat/historyReconcile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/historyReconcile')>()),
  reconcileGroup,
}));
vi.mock('$lib/mls-client/mlsBulkIngest', () => ({
  withMlsBulkIngest: async (_mls: unknown, fn: () => unknown) => fn(),
}));
// The composable is reachable from the global chat singleton's module-scope instantiation, so
// importing it directly would close a cycle (same isolation as the other composable tests).
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

const { useConversations } = await import('./useConversations.svelte');
const { answerWelcomeProcessed } = await import('./session/sessionAuth');

const GROUP = 'e4c1f0aa-0000-4000-8000-0000000000a1';

/** Collapses whitespace so a reformat of the call cannot defeat the read. */
const flat = (text: string): string => withoutAnyComments(text).replace(/\s+/g, ' ');

describe('the Welcome landing replays its group', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reconcileGroup.mockResolvedValue(undefined);
    replayConversationHistory.mockResolvedValue(undefined);
    // A cursor AND a stored page: a non-forced load would stop at the probe.
    readHistoryStreamCursor.mockReturnValue('1786655250000-0');
  });

  it('is registered by the session, and the shells hand the force through', () => {
    const session = flat(readSource('src/lib/composables/session/sessionAuth.ts'));
    expect(session).toContain(
      'onWelcomeProcessed((groupId?: string, installed?: boolean) => answerWelcomeProcessed(mlsService, ctx, cb, groupId, installed) )'
    );
    for (const shell of [
      'src/lib/components/layout/ChatBackgroundService.svelte',
      'src/lib/components/MainChatPage.svelte',
    ]) {
      expect(flat(readSource(shell))).toMatch(
        /onLoadHistoryForConversation: \( contactName: string, groupId: string, options\?: \{ force\?: boolean \} \) => \w+\.loadHistoryForConversation\(contactName, groupId, convCtx\(\), options\)/
      );
    }
  });

  it('runs the replay from the handler, past the probe a non-forced load would stop at', async () => {
    const convs = useConversations();
    convs.conversations.set(GROUP, {
      id: GROUP,
      name: 'Equipe',
      messages: [],
    } as unknown as Conversation);
    const fetchHistory = vi.fn().mockResolvedValue({ rows: [] });
    const ctx = {
      storage: {
        getMessagesPage: vi
          .fn()
          .mockResolvedValue([
            { id: 'stored-1', conversationId: GROUP, senderId: 'bob', content: 'x', timestamp: 1 },
          ]),
      },
      ensureMls: () => ({
        fetchHistory,
        getDeviceId: () => 'dev-1',
        getLocalGroups: () => [GROUP],
      }),
      userId: 'u1',
      deviceKeyB64: 'k',
      messageReactions: new ReactionsByConversation(),
      log: vi.fn(),
      addMessageToChat: vi.fn(),
    } as never;
    // The shell's wiring, as both shells write it (pinned by the case above). The load is fired and
    // not awaited by the handler, so its promise is kept here to be awaited - no polling.
    let load: Promise<void> | undefined;
    const cb = {
      log: vi.fn(),
      conversations: convs.conversations,
      saveConversation: vi.fn().mockResolvedValue(undefined),
      loadAndRestoreConversations: vi.fn().mockResolvedValue(undefined),
      onLoadHistoryForConversation: (
        contactName: string,
        groupId: string,
        options?: { force?: boolean }
      ) => (load = convs.loadHistoryForConversation(contactName, groupId, ctx, options)),
    };

    await answerWelcomeProcessed({} as never, { getUserId: () => 'u1' }, cb as never, GROUP, true);
    await load;

    expect(replayConversationHistory).toHaveBeenCalledTimes(1);

    expect(replayConversationHistory.mock.calls[0][0]).toMatchObject({ id: GROUP });
    // Forced: the probe that would have answered "nothing new" was never asked.
    expect(fetchHistory).not.toHaveBeenCalled();
  });
});
