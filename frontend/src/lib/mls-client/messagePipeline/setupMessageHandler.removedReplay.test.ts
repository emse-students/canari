// @vitest-environment happy-dom
/**
 * THE WIRING OF A REMOVED DEVICE'S REFUSED REPLAY (P3, CC-2): an epoch-gap frame whose commit replay is
 * answered "not a member" asks the server's own removal record, and retires the conversation only
 * when that record confirms it. The decision is unit-pinned in `eviction.test.ts`; this pins that the
 * epoch-gap arm of the pipeline actually asks, and clears the gap so the watchdog never escalates.
 */
vi.mock('$lib/utils/hex', () => ({
  saveMlsState: vi.fn().mockResolvedValue(undefined),
  saveMlsStateEncrypted: vi.fn().mockResolvedValue(undefined),
  purgeLegacyPlainMlsState: vi.fn().mockResolvedValue(undefined),
  fromBase64: vi.fn(() => new Uint8Array([1])),
}));

vi.mock('$lib/proto/codec', () => ({
  decodeAppMessage: vi.fn(() => ({ text: { body: 'hello-from-proto' }, messageId: 'mid-1' })),
  encodeAppMessage: vi.fn(() => new Uint8Array([1])),
  mkSystem: vi.fn(() => new Uint8Array([2])),
}));

vi.mock('$lib/envelope', () => ({
  serializeEnvelope: (x: unknown) => `env:${JSON.stringify(x)}`,
  mkTextEnvelope: (t: string) => ({ plain: t }),
}));

vi.mock('$lib/crypto/ChannelKeyVault', () => ({
  channelKeyManager: {
    getVault: vi.fn(() => ({ rotateKey: vi.fn().mockResolvedValue(undefined) })),
    decryptMessage: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
  },
}));

vi.mock('$lib/services/ChannelService', () => ({
  ChannelService: class MockChannelService {
    markKeyDistributionReceived = vi.fn().mockResolvedValue(undefined);
    ackKeyDistribution = vi.fn().mockResolvedValue(undefined);
    getChannelKeyBootstrap = vi.fn();
    sendMessage = vi.fn().mockResolvedValue(undefined);
  },
}));

vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: vi.fn((id: string) => `Name(${id})`),
}));

vi.mock('$lib/utils/chat/messageUtils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/chat/messageUtils')>();
  return {
    ...actual,
    appMsgToEnvelope: vi.fn(() => ({ content: 'rendered', options: { messageId: 'mid-1' } })),
  };
});

vi.mock('$lib/utils/chat/recovery', () => ({
  requestReAdd: vi.fn().mockResolvedValue(undefined),
  cancelReAdd: vi.fn(),
  // Default `false`: the pipeline asks this about every Remove commit, and the suite's subject is
  // the eviction path. The re-admission case has its own tests in `eviction.test.ts`.
  reAddIsInFlight: vi.fn(() => false),
  resetReAddCooldowns: vi.fn(),
}));

import { setupMessageHandler } from './setupMessageHandler';
import { NotAGroupMemberError } from '$lib/mls-client/mlsDeliveryApi';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import type { MlsHostCallOutcome } from '$lib/mls-client/mlsHost/mlsHostConnection';
import { MlsHostCallError, createPortMlsHost } from '$lib/mls-client/mlsHost/mlsHostPort';
import { createMlsHostServiceRunner } from '$lib/mls-client/mlsHost/mlsHostService';
import {
  clearEpochGap,
  isInEpochGap,
  resetEpochGapRegistry,
} from '$lib/utils/chat/epochGapRegistry';
import { createMlsServiceStub } from '../test/fixtures/mlsServiceStub';
import {
  createTestConversations,
  createTestMessageReactions,
  emptyConversation,
} from '../test/fixtures/conversationMap';

const groupId = '11111111-1111-4111-8111-111111111111';

function baseDeps(overrides: Record<string, unknown> = {}) {
  const conversations = createTestConversations([
    [groupId, emptyConversation(groupId, { lifecycle: 'active' })],
  ]);
  const mls = createMlsServiceStub({
    getUserGroups: vi.fn().mockResolvedValue([{ groupId, name: 'Test', isGroup: true }]),
  });
  return {
    mlsService: mls,
    storage: null,
    userId: 'user-a',
    deviceKey: () => 'device-key',
    historyBaseUrl: 'https://hist',
    conversations,
    messageReactions: createTestMessageReactions(),
    recoveryTimers: new Map(),
    getSelectedContact: () => null,
    setSelectedContact: vi.fn(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    addMessageToChat: vi.fn().mockResolvedValue(undefined),
    loadHistoryForConversation: vi.fn().mockResolvedValue(undefined),
    log: vi.fn(),
    ...overrides,
  };
}

describe('setupMessageHandler - an epoch-gap replay refused as a non-member', () => {
  beforeEach(() => resetEpochGapRegistry());

  async function gapFrame(
    removal: { kind: string; at?: number },
    refusal: Error = new NotAGroupMemberError(groupId)
  ) {
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.processIncomingMessage = vi
      .fn()
      .mockRejectedValue(new Error('Process error: epoch gap [msg_epoch=5, group_epoch=4]'));
    mls.fetchCommitsSince = vi.fn().mockRejectedValue(refusal);
    mls.ownRemovalAt = vi.fn().mockResolvedValue(removal);
    setupMessageHandler(deps as any);
    const cb = mls.onMessage.mock.calls[0][0];
    await cb('peer', new Uint8Array([6, 6, 6]), groupId, false, undefined, false);
    return { deps, mls };
  }

  it('retires the conversation and clears the gap when the server records the removal', async () => {
    const { deps, mls } = await gapFrame({ kind: 'at', at: 1000 });
    expect(mls.ownRemovalAt).toHaveBeenCalledWith(groupId);
    expect((deps.conversations as Map<string, any>).get(groupId).lifecycle).toBe('removed');
    expect(isInEpochGap(groupId)).toBe(false);
  });

  it('retires it too when the refusal CROSSED THE MLS WORKER PORT: the typed code, not the class, decides', async () => {
    // The worker answers the throw as an outcome; the page's port host raises it as a MlsHostCallError.
    const outcome = await createMlsHostServiceRunner({
      create: async () =>
        ({
          fetchCommitsSince: async () => {
            throw new NotAGroupMemberError(groupId);
          },
        }) as unknown as IMlsService,
      log: () => {},
    }).run({ member: 'fetchCommitsSince', args: [groupId, 4] }, {});
    const host = createPortMlsHost(
      { call: async () => outcome as MlsHostCallOutcome },
      () => {}
    ) as unknown as { fetchCommitsSince(g: string, e: number): Promise<unknown> };
    const crossed = await host.fetchCommitsSince(groupId, 4).catch((e: unknown) => e);
    expect(crossed).toBeInstanceOf(MlsHostCallError);
    expect(crossed).not.toBeInstanceOf(NotAGroupMemberError);

    const { deps, mls } = await gapFrame({ kind: 'at', at: 1000 }, crossed as Error);

    expect(mls.ownRemovalAt).toHaveBeenCalledWith(groupId);
    expect((deps.conversations as Map<string, any>).get(groupId).lifecycle).toBe('removed');
  });

  it('does NOT retire on a port failure of another kind: only the typed answer is a question for the server', async () => {
    const { deps, mls } = await gapFrame(
      { kind: 'at', at: 1000 },
      new MlsHostCallError('fetchCommitsSince', 'worker-gone', 'the worker died; may have run')
    );
    expect(mls.ownRemovalAt).not.toHaveBeenCalled();
    expect((deps.conversations as Map<string, any>).get(groupId).lifecycle).toBe('active');
    clearEpochGap(groupId);
  });

  it('keeps the gap ladder when the server holds no removal of this device', async () => {
    const { deps, mls } = await gapFrame({ kind: 'none' });
    expect(mls.ownRemovalAt).toHaveBeenCalledWith(groupId);
    expect((deps.conversations as Map<string, any>).get(groupId).lifecycle).toBe('active');
    expect(isInEpochGap(groupId)).toBe(true);
    clearEpochGap(groupId);
  });
});
