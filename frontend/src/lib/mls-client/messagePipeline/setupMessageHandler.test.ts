vi.mock('$lib/utils/chat/backgroundJoins', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/backgroundJoins')>()),
  forgetBackgroundJoin: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('$lib/utils/hex', () => ({
  saveMlsState: vi.fn().mockResolvedValue(undefined),
  saveMlsStateEncrypted: vi.fn().mockResolvedValue(undefined),
  purgeLegacyPlainMlsState: vi.fn().mockResolvedValue(undefined),
  fromBase64: vi.fn(() => new Uint8Array([1])),
  toBase64: vi.fn((bytes: Uint8Array) => `b64:${bytes.length}`),
}));

vi.mock('$lib/proto/codec', () => ({
  decodeAppMessage: vi.fn(() => ({ text: { body: 'hello-from-proto' }, messageId: 'mid-1' })),
  encodeAppMessage: vi.fn(() => new Uint8Array([1])),
  mkSystem: vi.fn(() => new Uint8Array([2])),
}));

vi.mock('$lib/envelope', async (importOriginal) => ({
  // The real body rules (an edit applied to a stored body), with the two builders this suite reads.
  ...(await importOriginal<typeof import('$lib/envelope')>()),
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

vi.mock('$lib/utils/graine/distributionGroup', () => ({
  convergeAfterWelcomeInstall: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('$lib/utils/chat/recovery', () => ({
  requestReAdd: vi.fn().mockResolvedValue(undefined),
  cancelReAdd: vi.fn(),
  // Default `false`: the pipeline asks this about every Remove commit, and the suite's subject is
  // the eviction path. The re-admission case has its own tests in `eviction.test.ts`.
  reAddIsInFlight: vi.fn(() => false),
  resetReAddCooldowns: vi.fn(),
  endOnKindRewrite: vi.fn(),
}));

import { convergeAfterWelcomeInstall } from '$lib/utils/graine/distributionGroup';
import { treeGenerationOf } from '$lib/utils/chat/treeGeneration';
import { forgetConversationMoves, movedKeyOf } from '$lib/utils/chat/conversationMoves';
import { registerFollowingOutbox, registerMovingOutbox } from '../../../test/groupFollowerFakes';
import { setupMessageHandler } from './setupMessageHandler';
import { isRegisterOwed } from '$lib/utils/chat/registerOwed';
import { adoptBackgroundJoins, forgetBackgroundJoin } from '$lib/utils/chat/backgroundJoins';
import { takeAddressedAsk } from '$lib/utils/chat/historyAddressing';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { messageRowStore, placement, storedRow } from '../test/fixtures/messageRowStore';
import { resetUnackedFrames } from './unackedFrames';
import { activeMlsStatePersister } from '../mlsStatePersisterRegistry';
import { m } from '$lib/paraglide/messages';
import * as codec from '$lib/proto/codec';
import * as messageUtils from '$lib/utils/chat/messageUtils';
import { createMlsServiceStub } from '../test/fixtures/mlsServiceStub';
import { openExternalCommitWindow } from '$lib/utils/chat/externalCommitVerdict';
import { compareConversationRecency, conversationRecency } from '$lib/utils/chat/conversations';
import {
  createTestConversations,
  createTestMessageReactions,
  emptyConversation,
} from '../test/fixtures/conversationMap';

describe('setupMessageHandler (MLS inbound + channel events)', () => {
  // Console spies a test installs, restored even when one of its assertions fails.
  const restores: (() => void)[] = [];
  afterEach(() => restores.splice(0).forEach((restore) => restore()));
  // This file runs without a DOM, and a processed Welcome writes the durable register-owed marker
  // (`registerOwed.ts`): a store in memory, so the write is real and nothing says it failed.
  beforeEach(() => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const groupId = '11111111-1111-4111-8111-111111111111';

  function baseDeps(overrides: Record<string, unknown> = {}) {
    const conversations = createTestConversations([
      [groupId, emptyConversation(groupId, { lifecycle: 'pending' })],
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
      // REQUIRED: every installed group is announced ready (`announceGroupReady` in the session).
      onGroupReady: vi.fn(),
      log: vi.fn(),
      ...overrides,
    };
  }

  it('registers onMessage and onChannelEvent on the MLS service', () => {
    const deps = baseDeps();
    setupMessageHandler(deps as any);
    expect(deps.mlsService.onMessage).toHaveBeenCalled();
    expect(typeof (deps.mlsService as any).onChannelEvent).toBe('function');
  });

  it('routes a key-distribution frame to the Graine handler, never to a conversation', async () => {
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    const distributionGroup = '22222222-2222-4222-8222-222222222222';
    mls.isDistributionGroup = vi.fn((g: string) => g === distributionGroup);
    mls.getLocalGroups = vi.fn().mockReturnValue([]);
    setupMessageHandler(deps as any);
    const cb = mls.onMessage.mock.calls[0][0];

    const acked = await cb(
      'peer',
      new Uint8Array([1, 2]),
      distributionGroup,
      false,
      undefined,
      false,
      { senderDeviceId: 'peer-phone', channel: 'live', aheadOfMailbox: true }
    );

    // The branch has to come FIRST. This group has no conversation, so the known-group path would
    // return without acknowledging and the seed would be redelivered for ever; and it is joined by
    // external commit, so the unknown-group path would ask for a Welcome nobody sends.
    expect(acked).toBe(true);
    // The sending DEVICE travels too: a seed answer is addressed to the device that asked
    // (channel-encryption section 23).
    expect(mls.routeDistributionFrame).toHaveBeenCalledWith(
      distributionGroup,
      'peer',
      new Uint8Array([1, 2]),
      'peer-phone',
      // The arrival stamp too: a live frame that arrived before the mailbox was listed on this link
      // steps no commit when it is ahead of the local epoch (`routeDistributionFrame`).
      true
    );
    expect(deps.addMessageToChat).not.toHaveBeenCalled();
  });

  it('retires the conversation the moment a Remove commit naming this device is applied', async () => {
    // THE POINT OF THE WHOLE MECHANISM. Before this, applying the commit that evicted us produced
    // the same `Ok(null)` as any other structural commit, so the client only learnt it had been
    // removed when a later send was refused - and the outbox read that refusal as transient and
    // retried it up its full backoff ladder against a group that would refuse every attempt.
    const deps = baseDeps();
    // A member's row: a `pending` one over an evicted group is one awaiting its re-admission, which
    // the eviction policy leaves to the Welcome (2026-10-31).
    deps.conversations.set(groupId, emptyConversation(groupId, { lifecycle: 'active' }));
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.isGroupActive = vi.fn().mockResolvedValue(false);
    setupMessageHandler(deps as any);
    const cb = mls.onMessage.mock.calls[0][0];

    const acked = await cb('peer', new Uint8Array([9, 9, 9]), groupId, false, undefined, true);

    expect(acked).toBe(true);
    expect(mls.isGroupActive).toHaveBeenCalledWith(groupId);
    expect(deps.conversations.get(groupId)!.lifecycle).toBe('removed');
  });

  it('does NOT retire when the Remove is the first half of a re-admission it asked for', async () => {
    // THE PIPELINE MUST ASK, and a unit test of the policy cannot prove that it does. MLS cannot
    // Welcome a leaf still in the tree, so the member answering a `welcome_request` removes us and
    // adds us back - and this exact frame arrived on a production handset on 2026-09-15, three
    // seconds before the Welcome, leaving a permanent "you were removed" notice in a conversation
    // that worked.
    const { reAddIsInFlight } = await import('$lib/utils/chat/recovery');
    vi.mocked(reAddIsInFlight).mockReturnValue(true);

    const deps = baseDeps();
    // From `active`, so `pending` below is the transition and not the fixture's default.
    deps.conversations.set(groupId, emptyConversation(groupId, { lifecycle: 'active' }));
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.isGroupActive = vi.fn().mockResolvedValue(false);
    setupMessageHandler(deps as any);
    const cb = mls.onMessage.mock.calls[0][0];

    const acked = await cb('peer', new Uint8Array([9, 9, 9]), groupId, false, undefined, true);

    expect(acked).toBe(true);
    expect(reAddIsInFlight).toHaveBeenCalledWith(groupId);
    expect(deps.conversations.get(groupId)!.lifecycle).toBe('pending');
    expect(deps.addMessageToChat).not.toHaveBeenCalled();

    vi.mocked(reAddIsInFlight).mockReturnValue(false);
  });

  it('does not ask about membership on an application message', async () => {
    // Only a commit can change membership. Asking on every frame would put a WASM call on the
    // hottest path in the app for an answer that cannot have changed.
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    setupMessageHandler(deps as any);
    const cb = mls.onMessage.mock.calls[0][0];

    await cb('peer', new Uint8Array([1, 2, 3]), groupId, false, undefined, false);

    expect(mls.isGroupActive).not.toHaveBeenCalled();
  });

  it('leaves the conversation alone when a commit does not remove this device', async () => {
    // Every add and every removal of SOMEBODY ELSE reaches the same line. Retiring on any commit
    // would delete a conversation on a peer joining it.
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.isGroupActive = vi.fn().mockResolvedValue(true);
    setupMessageHandler(deps as any);
    const cb = mls.onMessage.mock.calls[0][0];

    await cb('peer', new Uint8Array([4, 5, 6]), groupId, false, undefined, true);

    expect(deps.conversations.get(groupId)!.lifecycle).not.toBe('removed');
  });

  it('ACKs a frame that arrives after eviction, and asks for no repair', async () => {
    // The third path, and the expensive one. This frame is legitimate - in flight when the commit
    // landed, or routed by the registry the removal cleans best-effort - and it used to fall
    // through to the out-of-sync arm: `requestReAdd`, asking the server to undo a moderation
    // action, then a commit request that can only return 403.
    const deps = baseDeps();
    deps.conversations.set(groupId, emptyConversation(groupId, { lifecycle: 'active' }));
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.isGroupActive = vi.fn().mockResolvedValue(false);
    mls.processIncomingMessage = vi.fn().mockRejectedValue(new Error(`EVICTED: ${groupId}`));
    setupMessageHandler(deps as any);
    const cb = mls.onMessage.mock.calls[0][0];

    const acked = await cb('peer', new Uint8Array([7, 7, 7]), groupId, false, undefined, false);

    // ACKed: leaving it queued would have the server redeliver it for ever.
    expect(acked).toBe(true);
    // And the frame is what taught us, so the conversation is retired here too - the commit that
    // said so may never have reached this device, which is exactly why the frame exists.
    expect(deps.conversations.get(groupId)!.lifecycle).toBe('removed');
    // Nothing asked to come back. `requestReAdd` reaches the network through `recovery.ts`; the
    // observable proof at this seam is that the recovery narration never happened.
    const said = (deps.log as any).mock.calls.flat().join(' ');
    expect(said).not.toContain('re-add');
    expect(said).not.toContain('Out-of-sync');
    expect(said).toContain('no repair owed');
  });

  it('propagates channel.member.joined to callback', async () => {
    const onChannelMemberJoined = vi.fn();
    const deps = baseDeps({ onChannelMemberJoined });
    setupMessageHandler(deps as any);
    const mlsAny = deps.mlsService as any;
    await mlsAny.onChannelEvent({
      type: 'channel.member.joined',
      data: { channelId: 'c1', channelName: 'general', workspaceId: 'ws1' },
    });
    expect(onChannelMemberJoined).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: 'c1', channelName: 'general', workspaceId: 'ws1' })
    );
  });

  it('epoch_rejected envoie un welcome_request (requestReAdd)', async () => {
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    setupMessageHandler(deps as any);
    await mls.onChannelEvent({
      type: 'epoch_rejected',
      data: { groupId, currentEpoch: 7 },
    });
    // New behaviour: requestReAdd is called (which sends sendWelcomeRequest).
    const { requestReAdd } = await import('$lib/utils/chat/recovery');
    expect(vi.mocked(requestReAdd)).toHaveBeenCalledWith(groupId, expect.anything());
  });

  it('processes Welcome for known placeholder conversation (not ready)', async () => {
    const onGroupReady = vi.fn();
    const deps = baseDeps({ onGroupReady });
    const mls = deps.mlsService as any;
    mls.processWelcome = vi.fn().mockResolvedValue(undefined);
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;
    const ok = await onMsg('peer-user', new Uint8Array([1, 2]), groupId, true, undefined, false);
    expect(ok).toBe(true);
    expect(mls.processWelcome).toHaveBeenCalled();
    // AND IT DOES NOT REGISTER ITSELF. This asserted the opposite until 2026-09-05, pinning a
    // "safety net" that the delivery service refuses by construction: a joiner is not yet a member
    // of the group it is being welcomed into, and `assertCallerMayMutateMembership` only exempts
    // the creator of an EMPTY group. So the call was redundant when the inviter had already
    // registered this user and a 403 when it had not - the sole case it existed for - and it spoke
    // at ERROR level either way. GRP-5 and GRP-8 recorded PASS-DIRTY on nothing else.
    expect(mls.registerMember).not.toHaveBeenCalled();
    expect(deps.conversations.get(groupId)?.lifecycle).toBe('active');
    // THE FRESH JOIN ANNOUNCES THE GROUP READY, with the row already `active`: it is what resumes
    // the messages the outbox held for it (`resumeOutboxGroup`). Pinned since 2026-10-31 - only the
    // redelivered-Welcome path was.
    expect(onGroupReady).toHaveBeenCalledWith(groupId);
  });

  /**
   * THE ADMISSION MAKES THE DEVICE OWE ITSELF THE CONVERSATION'S STATE (`registerOwed.ts`): written
   * durably beside the in-memory join ask, so a device the inviter's push never reached - offline at
   * the delivery, or reloaded before it - asks for it by its own reconciliation.
   */
  it.each([
    ['a conversation group owes its register', false, true],
    ['a key group owes none - it has no conversation state', true, false],
  ])('a processed Welcome: %s', async (_case, keyGroup, owed) => {
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.processWelcome = vi.fn().mockResolvedValue(groupId);
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    mls.isDistributionGroup = vi.fn(() => keyGroup);
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;
    await onMsg('peer-user', new Uint8Array([1, 2]), groupId, true, undefined, false);

    expect(isRegisterOwed('user-a', groupId)).toBe(owed);
    // A FRESH JOIN, told to the announcement as a fact: what runs the newcomer's reconciliation. A
    // key group's Welcome takes the Graine handler, which announces nothing to the conversation layer.
    expect(mls.noteWelcomeInstalled.mock.calls).toEqual(keyGroup ? [] : [[groupId]]);
  });

  it("the page's own install forgets the group's background note - the next start owes nothing again (P2-2)", async () => {
    vi.mocked(forgetBackgroundJoin).mockClear();
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.processWelcome = vi.fn().mockResolvedValue(groupId);
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean
    ) => Promise<boolean>;
    await onMsg('peer-user', new Uint8Array([1, 2]), groupId, true);

    expect(vi.mocked(forgetBackgroundJoin).mock.calls).toEqual([[groupId]]);
  });

  it('a Welcome delivered with no envelope group id is noted under the INSTALLED group id - the drain reads it for an untagged Welcome', async () => {
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.processWelcome = vi.fn().mockResolvedValue(groupId);
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean
    ) => Promise<boolean>;
    await onMsg('peer-user', new Uint8Array([1, 2]), undefined, true);

    expect(mls.processWelcome).toHaveBeenCalled();
    expect(mls.noteWelcomeInstalled.mock.calls).toEqual([[groupId]]);
  });

  /**
   * A RECEIVED DM IS KEYED BY ITS GROUP ID, LIKE EVERY OTHER ROW - the fact the 2026-10-04 key-vs-id
   * audit rests on (`docs/wiki/frontend/modules/chat.md`, "One key per conversation").
   *
   * `upsertConversation` is the only writer of the conversation map whose key is not spelled `id`
   * at the call: it matches an existing DM by PEER and keeps that row's key. If it ever kept a key
   * that is not the joined group id, every `conversations.get(groupId)` consumer
   * (`processPendingInvitations`, `handleWelcomeRequest`, `handleHistoryRequest`, the redelivery
   * branch above) would miss the conversation silently. So both shapes are pinned here: a first DM
   * with this peer, and a Welcome into a second group for a peer this device already has a DM with.
   */
  describe('a Welcome into a DM keys the row by the joined group id, never by the peer', () => {
    // The outbox is the one follower of a re-key (`groupFollowers.ts`); a test that exercises it
    // registers its own over its store.
    let unregisterOutbox: () => void = () => undefined;
    beforeEach(() => {
      unregisterOutbox = registerFollowingOutbox();
    });
    afterEach(() => unregisterOutbox());

    const dmGroup = '22222222-2222-4222-8222-222222222222';
    const olderDmGroup = '33333333-3333-4333-8333-333333333333';

    async function deliverDmWelcome(
      initial: Array<[string, ReturnType<typeof emptyConversation>]>,
      overrides: Record<string, unknown> = {},
      meta: Record<string, unknown> = { name: 'user-a::peer-user', isGroup: false },
      tree?: string[],
      /** The group is held only once its Welcome is processed - a device that did not hold it before. */
      installsOnWelcome = false
    ) {
      const deps = baseDeps({ conversations: createTestConversations(initial), ...overrides });
      const mls = deps.mlsService as any;
      mls.getGroupMeta = vi.fn().mockResolvedValue(meta);
      // A DM Welcome is confirmed by the joined group's tree, never by the server's name.
      mls.getGroupMemberIdentities = vi.fn(async (g: string) =>
        g === dmGroup ? (tree ?? ['user-a', 'peer-user']) : []
      );
      if (tree) mls.getLocalGroups = vi.fn().mockReturnValue([dmGroup]);
      mls.processWelcome = vi.fn().mockResolvedValue(dmGroup);
      if (installsOnWelcome) {
        let installed = false;
        mls.getLocalGroups = vi.fn(() => (installed ? [dmGroup] : []));
        mls.processWelcome = vi.fn(async () => {
          installed = true;
          return dmGroup;
        });
      }
      mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (
        a: string,
        b: Uint8Array,
        c?: string,
        d?: boolean
      ) => Promise<boolean>;
      expect(await onMsg('peer-user', new Uint8Array([1]), dmGroup, true)).toBe(true);
      return deps;
    }

    function expectEveryKeyIsItsRowId(conversations: Map<string, { id: string }>) {
      for (const [key, convo] of conversations) expect(key).toBe(convo.id);
    }

    it("a group the server labels self is the account's own conversation only when its MLS tree is the account's alone", async () => {
      const own = await deliverDmWelcome([], {}, { name: '', isGroup: false, kind: 'self' }, [
        'user-a:dev-x',
        'user-a:dev-y',
      ]);
      expect(own.conversations.get(dmGroup)?.conversationType).toBe('self');
    });

    it("does not treat a labelled-self group as the account's own when another member is in its tree", async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const other = await deliverDmWelcome([], {}, { name: '', isGroup: false, kind: 'self' }, [
        'user-a:dev-x',
        'peer-user:phone',
      ]);
      expect(other.conversations.get(dmGroup)?.conversationType).not.toBe('self');
    });

    it('a row already typed self (drawn from the label) is no longer typed self when the installed tree holds a stranger', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const drawn = emptyConversation(dmGroup, { lifecycle: 'pending' });
      const other = await deliverDmWelcome(
        [[dmGroup, { ...drawn, conversationType: 'self' } as typeof drawn]],
        {},
        { name: '', isGroup: false, kind: 'self' },
        ['user-a:dev-x', 'attacker:phone'],
        true
      );
      // Whatever the rest of the join reads it as (the label says a 1:1), it is never "Mes notes" any more.
      expect(other.conversations.get(dmGroup)?.conversationType).not.toBe('self');
    });

    it('an UNREADABLE tree never re-types a row typed self (only a foreign one does)', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const drawn = emptyConversation(dmGroup, { lifecycle: 'pending' });
      const deps = baseDeps({
        conversations: createTestConversations([
          [dmGroup, { ...drawn, conversationType: 'self' } as typeof drawn],
        ]),
      });
      const mls = deps.mlsService as any;
      mls.getGroupMeta = vi.fn().mockResolvedValue({ name: '', isGroup: false, kind: 'self' });
      let installed = false;
      mls.getLocalGroups = vi.fn(() => (installed ? [dmGroup] : []));
      mls.getGroupMemberIdentities = vi.fn().mockRejectedValue(new Error('state not loaded'));
      mls.processWelcome = vi.fn(async () => {
        installed = true;
        return dmGroup;
      });
      mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (
        a: string,
        b: Uint8Array,
        c?: string,
        d?: boolean
      ) => Promise<boolean>;
      await onMsg('peer-user', new Uint8Array([1]), dmGroup, true);
      expect(deps.conversations.get(dmGroup)?.conversationType).toBe('self');
    });

    it('a first DM with this peer', async () => {
      const deps = await deliverDmWelcome([]);

      const row = deps.conversations.get(dmGroup);
      expect(row?.conversationType).toBe('direct');
      expect(row?.directPeerId).toBe('peer-user');
      expect(deps.conversations.has('peer-user')).toBe(false);
      expectEveryKeyIsItsRowId(deps.conversations);
    });

    it('a DM with a peer this device already holds under another group is RE-KEYED onto the new one', async () => {
      const deps = await deliverDmWelcome([
        [
          olderDmGroup,
          emptyConversation(olderDmGroup, {
            lifecycle: 'active',
            conversationType: 'direct',
            directPeerId: 'peer-user',
            contactName: 'peer-user',
          }),
        ],
      ]);

      expect(deps.conversations.get(dmGroup)?.directPeerId).toBe('peer-user');
      expect(deps.conversations.has(olderDmGroup)).toBe(false);
      expect(deps.conversations.has('peer-user')).toBe(false);
      expectEveryKeyIsItsRowId(deps.conversations);
    });

    /**
     * A DM THE PEER DELETED IS NEVER CARRIED INTO THE NEXT ONE (owner, 2026-11-10). The retired row
     * (`removed`) keeps its entry and its stored rows; the new group starts empty. Moved, those rows
     * carried proofs naming the old group, and every device receiving them in a history bundle marked
     * them "non verifie" - and the startup merge already refused a tombstone, so the two disagreed.
     */
    describe('the stored rows of the previous DM with that peer', () => {
      const heldRow = {
        id: 'old-msg-1',
        conversationId: olderDmGroup,
        senderId: 'peer-user',
        content: 'hello',
        timestamp: 1,
      };

      function storageStub() {
        return {
          getConversation: vi.fn().mockResolvedValue(null),
          getMessagesByIds: vi.fn().mockResolvedValue({
            rows: new Map([[heldRow.id, heldRow]]),
            unreadable: new Set<string>(),
          }),
          saveMessages: vi.fn().mockResolvedValue(undefined),
          saveMessagesIfAbsent: vi.fn().mockResolvedValue(undefined),
        };
      }

      function previousDm(lifecycle: 'active' | 'removed') {
        return emptyConversation(olderDmGroup, {
          lifecycle,
          conversationType: 'direct',
          directPeerId: 'peer-user',
          contactName: 'peer-user',
          messages: [
            {
              id: heldRow.id,
              senderId: 'peer-user',
              content: 'hello',
              timestamp: new Date(1),
              status: 'sent',
            } as never,
          ],
        });
      }

      it('a RETIRED DM is not adopted: the new group starts empty, the retired one keeps its rows', async () => {
        const storage = storageStub();
        const deps = await deliverDmWelcome([[olderDmGroup, previousDm('removed')]], { storage });

        const fresh = deps.conversations.get(dmGroup);
        expect(fresh?.lifecycle).toBe('active');
        expect(fresh?.directPeerId).toBe('peer-user');
        expect(fresh?.messages).toEqual([]);
        // The retired conversation stays exactly as it was, its own entry.
        const retired = deps.conversations.get(olderDmGroup);
        expect(retired?.lifecycle).toBe('removed');
        expect(retired?.messages.map((msg) => msg.id)).toEqual([heldRow.id]);
        // Nothing read to move, nothing written under the new group.
        expect(storage.getMessagesByIds).not.toHaveBeenCalled();
        expect(storage.saveMessages).not.toHaveBeenCalled();
        expect(storage.saveMessagesIfAbsent).not.toHaveBeenCalled();
        expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('starts empty'));
        expectEveryKeyIsItsRowId(deps.conversations);
      });

      it('a LIVE DM is still adopted, its stored rows moved onto the new group', async () => {
        const store = messageRowStore([storedRow('m1', olderDmGroup)]);
        const deps = await deliverInto(store, [[olderDmGroup, heldDuplicate()]]);

        expect(deps.conversations.has(olderDmGroup)).toBe(false);
        expect(placement(store)).toEqual({ m1: dmGroup });
      });

      it('a re-Welcome into the SAME retired group revives it, as any re-add does', async () => {
        const deps = await deliverDmWelcome([
          [
            dmGroup,
            emptyConversation(dmGroup, {
              lifecycle: 'removed',
              conversationType: 'direct',
              directPeerId: 'peer-user',
              contactName: 'peer-user',
            }),
          ],
        ]);

        expect(deps.conversations.get(dmGroup)?.lifecycle).toBe('active');
        expectEveryKeyIsItsRowId(deps.conversations);
      });
    });

    const heldDuplicate = () =>
      emptyConversation(olderDmGroup, {
        lifecycle: 'active',
        conversationType: 'direct',
        directPeerId: 'peer-user',
        contactName: 'peer-user',
      });

    /** `saveConversation` writing the map's row to `store`, as the session's does. */
    function savingInto(store: ReturnType<typeof messageRowStore>) {
      return (deps: { conversations: Map<string, { id: string; name?: string }> }) =>
        vi.fn(async (id: string) => {
          const row = deps.conversations.get(id);
          if (row) await store.saveConversation({ id, name: row.name ?? id } as never);
        });
    }

    async function deliverInto(
      store: ReturnType<typeof messageRowStore>,
      initial: Array<[string, ReturnType<typeof emptyConversation>]>,
      tune?: (mls: any) => void
    ) {
      store.conversations.set(olderDmGroup, {
        id: olderDmGroup,
        name: 'user-a::peer-user',
      } as never);
      const conversations = createTestConversations(initial);
      const deps = baseDeps({ conversations, storage: store });
      deps.saveConversation = savingInto(store)({ conversations });
      const mls = deps.mlsService as any;
      mls.getGroupMeta = vi.fn().mockResolvedValue({ name: 'user-a::peer-user', isGroup: false });
      mls.getGroupMemberIdentities = vi.fn().mockResolvedValue(['user-a', 'peer-user']);
      // The duplicate DM of these tests is HELD here and its own tree confirms the peer (an unheld
      // row with stored messages is refused, see the pinned case); `tune` may say otherwise.
      mls.getLocalGroups = vi.fn().mockReturnValue([olderDmGroup]);
      mls.processWelcome = vi.fn().mockResolvedValue(dmGroup);
      mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
      tune?.(mls);
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (
        a: string,
        b: Uint8Array,
        c?: string,
        d?: boolean
      ) => Promise<boolean>;
      expect(await onMsg('peer-user', new Uint8Array([1]), dmGroup, true)).toBe(true);
      return deps;
    }

    function logged(deps: { log: ReturnType<typeof vi.fn> }, part: string): boolean {
      return deps.log.mock.calls.some((c: unknown[]) => String(c[0]).includes(part));
    }

    it('a held DM restored as a stub (no message in memory) moves EVERY stored row onto the joined group', async () => {
      // The peer merged its duplicate into `dmGroup`; this device still holds the duplicate, read
      // from storage at boot as a row with no page loaded yet.
      const store = messageRowStore([
        storedRow('m1', olderDmGroup),
        storedRow('m2', olderDmGroup),
        storedRow('m3', olderDmGroup),
      ]);
      const deps = await deliverInto(store, [[olderDmGroup, heldDuplicate()]]);

      expect(placement(store)).toEqual({ m1: dmGroup, m2: dmGroup, m3: dmGroup });
      expect([...store.byId.values()].map((r) => r.content)).toEqual([
        'body of m1',
        'body of m2',
        'body of m3',
      ]);
      // What the joined group's history bundle then reads: every row is its own, no foreign row.
      const read = await store.getMessagesByIds(dmGroup, ['m1', 'm2', 'm3']);
      expect(read.rows.size).toBe(3);
      expect(store.foreign).toEqual([]);
      // The joined group's row was saved BEFORE the move; the duplicate's row is KEPT - which of
      // the two survives is the boot merge's decision.
      expect(store.saveConversation.mock.invocationCallOrder[0]).toBeLessThan(
        store.moveMessages.mock.invocationCallOrder[0]
      );
      expect(store.conversations.has(dmGroup)).toBe(true);
      expect(store.conversations.has(olderDmGroup)).toBe(true);
      expect(store.deleteConversation).not.toHaveBeenCalled();
      expect(logged(deps, '3 stored row(s) moved, 0 row(s) only memory held written')).toBe(true);
    });

    it('moves the stored rows and writes only the messages memory alone holds', async () => {
      const store = messageRowStore([storedRow('s1', olderDmGroup), storedRow('s2', olderDmGroup)]);
      const convo = heldDuplicate();
      convo.messages = [
        {
          id: 's1',
          senderId: 'peer-user',
          content: 'screen copy of s1',
          timestamp: new Date(1000),
        },
        { id: 'mem1', senderId: 'peer-user', content: 'only on screen', timestamp: new Date(2000) },
      ] as never;
      const deps = await deliverInto(store, [[olderDmGroup, convo]], (mls) => {
        // The duplicate is HELD here and its own tree confirms the same peer: the adoption's witness.
        mls.getLocalGroups = vi.fn().mockReturnValue([olderDmGroup]);
      });

      expect(placement(store)).toEqual({ s1: dmGroup, s2: dmGroup, mem1: dmGroup });
      expect(store.byId.get('s1')?.content).toBe('body of s1');
      expect(store.byId.get('mem1')?.content).toBe('only on screen');
      expect(logged(deps, '2 stored row(s) moved, 1 row(s) only memory held written')).toBe(true);
    });

    it('an edited or deleted stored row is moved as stored, never written over by the copy on screen', async () => {
      const store = messageRowStore([
        storedRow('e1', olderDmGroup, { content: 'edited body', isEdited: true }),
        storedRow('d1', olderDmGroup, { content: '', isDeleted: true }),
      ]);
      const convo = heldDuplicate();
      convo.messages = [
        { id: 'e1', senderId: 'peer-user', content: 'original body', timestamp: new Date(1000) },
        { id: 'd1', senderId: 'peer-user', content: 'deleted body', timestamp: new Date(1000) },
      ] as never;
      await deliverInto(store, [[olderDmGroup, convo]], (mls) => {
        mls.getLocalGroups = vi.fn().mockReturnValue([olderDmGroup]);
      });

      expect(store.byId.get('e1')).toMatchObject({
        conversationId: dmGroup,
        content: 'edited body',
        isEdited: true,
      });
      expect(store.byId.get('d1')).toMatchObject({
        conversationId: dmGroup,
        content: '',
        isDeleted: true,
      });
    });

    it('a row that does not open stays under the duplicate, and the log names it', async () => {
      const store = messageRowStore([
        storedRow('ok1', olderDmGroup),
        storedRow('sealed1', olderDmGroup, { unreadable: true }),
      ]);
      const deps = await deliverInto(store, [[olderDmGroup, heldDuplicate()]]);

      expect(placement(store)).toEqual({ ok1: dmGroup, sealed1: olderDmGroup });
      expect(logged(deps, '1 row(s) did not open and stay under 33333333…')).toBe(true);
    });

    it('a delete, an edit and a reaction kept under the joined group for an old row settle once it moves', async () => {
      // The joined group's buffered frames replay BEFORE the move: each found no row under the joined
      // group and was kept there as a pending mutation.
      const store = messageRowStore([
        storedRow('d1', olderDmGroup),
        // A full body, not a push preview: an edit waits for a preview's body (`settleableNow`).
        storedRow('e1', olderDmGroup, {
          content: JSON.stringify({ kind: 'text', text: 'before' }),
        }),
        storedRow('r1', olderDmGroup),
      ]);
      const base = { conversationId: dmGroup, at: 1, slot: '' };
      for (const entry of [
        { ...base, messageId: 'd1', sender: 'peer-user', kind: 'delete', rank: 0 },
        {
          ...base,
          messageId: 'e1',
          sender: 'peer-user',
          kind: 'edit',
          rank: 5000,
          text: 'edited text',
        },
        { ...base, messageId: 'r1', sender: 'user-a', kind: 'reaction', slot: 'x', rank: 6000 },
      ] as const) {
        await store.putPendingMutation(entry as never);
      }
      await deliverInto(store, [[olderDmGroup, heldDuplicate()]]);

      expect(placement(store)).toEqual({ d1: dmGroup, e1: dmGroup, r1: dmGroup });
      expect(store.byId.get('d1')?.isDeleted).toBe(true);
      expect(store.byId.get('e1')?.isEdited).toBe(true);
      expect(store.byId.get('e1')?.content).toContain('edited text');
      expect(store.byId.get('r1')?.reactions?.map((r) => r.emoji)).toEqual(['x']);
      expect(store.pending.size).toBe(0);
    });

    it('the mutations kept under the OLD group go with its rows, and settle under the joined one', async () => {
      const store = messageRowStore([storedRow('d1', olderDmGroup)]);
      const base = { conversationId: olderDmGroup, at: 1, slot: '', kind: 'delete', rank: 0 };
      // One whose row moves now, one whose message neither group holds yet.
      await store.putPendingMutation({ ...base, messageId: 'd1', sender: 'peer-user' } as never);
      await store.putPendingMutation({ ...base, messageId: 'later', sender: 'peer-user' } as never);
      await deliverInto(store, [[olderDmGroup, heldDuplicate()]]);

      expect(placement(store)).toEqual({ d1: dmGroup });
      expect(store.byId.get('d1')?.isDeleted).toBe(true);
      // The one still waiting waits under the joined group, where its message will arrive.
      expect([...store.pending.values()].map((e) => [e.conversationId, e.messageId])).toEqual([
        [dmGroup, 'later'],
      ]);
    });

    it('the move runs after the MLS lock is released, never inside it', async () => {
      const store = messageRowStore([storedRow('m1', olderDmGroup)]);
      let inLock = false;
      const movedInLock: boolean[] = [];
      const getMessages = store.getMessages;
      store.getMessages = vi.fn(async (conv: string) => {
        movedInLock.push(inLock);
        return getMessages(conv);
      }) as typeof store.getMessages;
      await deliverInto(store, [[olderDmGroup, heldDuplicate()]], (mls) => {
        mls.runUnderMlsLock = vi.fn(async (fn: () => Promise<unknown>) => {
          inLock = true;
          try {
            return await fn();
          } finally {
            inLock = false;
          }
        });
      });

      expect(placement(store)).toEqual({ m1: dmGroup });
      expect(movedInLock).toEqual([false]);
    });

    it('the Welcome re-key re-addresses the old group queued outbox entries to the joined group, in the same move as its rows', async () => {
      const store = messageRowStore([storedRow('m1', olderDmGroup)]);
      const unregister = registerMovingOutbox(store);
      await deliverInto(store, [[olderDmGroup, heldDuplicate()]]);
      unregister();
      expect(store.moveOutboxEntries).toHaveBeenCalledWith(olderDmGroup, dmGroup);
      // After the rows, so the move that failed leaves the rows moved and the entries retried.
      expect(store.moveMessages.mock.invocationCallOrder[0]).toBeLessThan(
        store.moveOutboxEntries.mock.invocationCallOrder[0]
      );
    });

    it('a Welcome whose outbox move fails says the queued messages are not all under the joined group yet', async () => {
      const store = messageRowStore([storedRow('m1', olderDmGroup)]);
      store.moveOutboxEntries.mockRejectedValue(new Error('disk'));
      const unregister = registerMovingOutbox(store);
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const deps = await deliverInto(store, [[olderDmGroup, heldDuplicate()]]);
      unregister();
      expect(placement(store)).toEqual({ m1: dmGroup });
      expect(logged(deps, 'queued messages of')).toBe(true);
      error.mockRestore();
    });

    it('a joined row that could not be saved moves nothing, and says so', async () => {
      const store = messageRowStore([storedRow('m1', olderDmGroup)]);
      store.saveConversation = vi.fn(async () => {
        throw new Error('store refuses the row');
      }) as typeof store.saveConversation;
      const deps = await deliverInto(store, [[olderDmGroup, heldDuplicate()]]);

      expect(placement(store)).toEqual({ m1: olderDmGroup });
      expect(store.getMessages).not.toHaveBeenCalled();
      expect(logged(deps, 'are NOT moved, the next boot')).toBe(true);
    });

    it('a store that refuses the move: the joined group is shown and saved, the rows stay, it says so', async () => {
      const store = messageRowStore([storedRow('m1', olderDmGroup)], { failSave: true });
      const deps = await deliverInto(store, [[olderDmGroup, heldDuplicate()]]);

      expect(deps.conversations.get(dmGroup)?.directPeerId).toBe('peer-user');
      expect(store.conversations.has(dmGroup)).toBe(true);
      expect(placement(store)).toEqual({ m1: olderDmGroup });
      expect(store.conversations.has(olderDmGroup)).toBe(true);
      expect(logged(deps, '[WELCOME] FAILED to re-key the rows of 33333333…')).toBe(true);
    });

    it('leaves alone a GROUP with the same peer and a DM with another peer', async () => {
      const groupWithPeer = '44444444-4444-4444-8444-444444444444';
      const dmWithOther = '55555555-5555-4555-8555-555555555555';
      const store = messageRowStore([
        storedRow('g1', groupWithPeer),
        storedRow('o1', dmWithOther),
        storedRow('d1', olderDmGroup),
      ]);
      const deps = await deliverInto(store, [
        [
          groupWithPeer,
          emptyConversation(groupWithPeer, {
            lifecycle: 'active',
            conversationType: 'group',
            contactName: 'peer-user',
          }),
        ],
        [
          dmWithOther,
          emptyConversation(dmWithOther, {
            lifecycle: 'active',
            conversationType: 'direct',
            directPeerId: 'other-user',
            contactName: 'other-user',
          }),
        ],
        [olderDmGroup, heldDuplicate()],
      ]);

      expect(placement(store)).toEqual({ g1: groupWithPeer, o1: dmWithOther, d1: dmGroup });
      expect(deps.conversations.has(groupWithPeer)).toBe(true);
      expect(deps.conversations.has(dmWithOther)).toBe(true);
      expect(deps.conversations.has(olderDmGroup)).toBe(false);
    });

    describe("the joined group's tree decides a DM, never the server's name (review of #5283)", () => {
      const realDm = () =>
        emptyConversation(olderDmGroup, {
          lifecycle: 'active',
          conversationType: 'direct',
          directPeerId: 'alice',
          contactName: 'alice',
        });
      const forged = { name: 'user-a::alice', isGroup: false };

      it("a forged me::alice name onto a tree with no leaf of Alice leaves Alice's DM untouched", async () => {
        const deps = await deliverDmWelcome(
          [[olderDmGroup, realDm()]],
          {},
          forged,
          ['user-a', 'mallory', 'eve'],
          true
        );
        expect(deps.conversations.get(olderDmGroup)?.directPeerId).toBe('alice');
        expect(deps.conversations.get(olderDmGroup)?.id).toBe(olderDmGroup);
        expect(deps.conversations.get(dmGroup)?.conversationType).toBe('group');
      });

      it("a two-person tree with another peer than the name is a DM with the TREE peer, Alice's row untouched", async () => {
        const deps = await deliverDmWelcome([[olderDmGroup, realDm()]], {}, forged, [
          'user-a',
          'mallory',
        ]);
        expect(deps.conversations.get(olderDmGroup)?.directPeerId).toBe('alice');
        expect(deps.conversations.get(dmGroup)?.directPeerId).toBe('mallory');
      });

      it('an unreadable tree confirms nothing: no adoption, the named peer stays a DM', async () => {
        const deps = baseDeps({
          conversations: createTestConversations([[olderDmGroup, realDm()]]),
        });
        const mls = deps.mlsService as any;
        mls.getGroupMeta = vi.fn().mockResolvedValue(forged);
        mls.getGroupMemberIdentities = vi.fn().mockRejectedValue(new Error('no state'));
        mls.processWelcome = vi.fn().mockResolvedValue(dmGroup);
        mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
        setupMessageHandler(deps as any);
        const onMsg = mls.onMessage.mock.calls[0][0];
        await onMsg('alice', new Uint8Array([1]), dmGroup, true);
        expect(deps.conversations.get(olderDmGroup)?.directPeerId).toBe('alice');
        // An unreadable tree proves nothing against the 1:1: a DM with the NAMED peer, as discovery draws it.
        expect(deps.conversations.get(dmGroup)?.conversationType).toBe('direct');
        expect(deps.conversations.get(dmGroup)?.directPeerId).toBe('alice');
      });

      it('a foreign Welcome onto a row discovery drew as a DM with alice re-types it as a group, no directPeerId', async () => {
        const drawn = emptyConversation(dmGroup, {
          lifecycle: 'pending',
          conversationType: 'direct',
          directPeerId: 'alice',
          contactName: 'alice',
        });
        const deps = await deliverDmWelcome(
          [[dmGroup, drawn]],
          {},
          forged,
          ['user-a', 'x', 'y'],
          true
        );
        const row = deps.conversations.get(dmGroup);
        expect(row?.conversationType).toBe('group');
        expect(row?.directPeerId).toBeUndefined();
      });

      it('a row drawn as a DM with alice whose tree holds mallory keeps its watermarks and is a DM with mallory', async () => {
        const drawn = emptyConversation(dmGroup, {
          lifecycle: 'pending',
          conversationType: 'direct',
          directPeerId: 'alice',
          contactName: 'alice',
          historyFloor: 1234,
        });
        const deps = await deliverDmWelcome(
          [[dmGroup, drawn]],
          {},
          forged,
          ['user-a', 'mallory'],
          true
        );
        const row = deps.conversations.get(dmGroup);
        expect(row?.directPeerId).toBe('mallory');
        expect(row?.historyFloor).toBe(1234);
      });

      it("the tree read is the JOINED group's, even when processWelcome returns another id than the envelope", async () => {
        const joinedElsewhere = '66666666-6666-4666-8666-666666666666';
        const deps = baseDeps({
          conversations: createTestConversations([[olderDmGroup, realDm()]]),
        });
        const mls = deps.mlsService as any;
        mls.getGroupMeta = vi.fn().mockResolvedValue(forged);
        mls.getGroupMemberIdentities = vi.fn(async (g: string) =>
          g === joinedElsewhere ? ['user-a', 'mallory', 'eve'] : ['user-a', 'alice']
        );
        mls.processWelcome = vi.fn().mockResolvedValue(joinedElsewhere);
        mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
        setupMessageHandler(deps as any);
        const onMsg = mls.onMessage.mock.calls[0][0];
        await onMsg('alice', new Uint8Array([1]), dmGroup, true);
        expect(deps.conversations.get(olderDmGroup)?.directPeerId).toBe('alice');
        expect(mls.getGroupMemberIdentities).not.toHaveBeenCalledWith(dmGroup);
      });

      it('a Welcome does not adopt a live DM row whose own held tree is foreign (the graft by a drawn row)', async () => {
        const graft = '77777777-7777-4777-8777-777777777777';
        const deps = baseDeps({
          conversations: createTestConversations([
            [
              graft,
              emptyConversation(graft, {
                lifecycle: 'active',
                conversationType: 'direct',
                directPeerId: 'alice',
                contactName: 'alice',
              }),
            ],
          ]),
        });
        const mls = deps.mlsService as any;
        mls.getGroupMeta = vi.fn().mockResolvedValue(forged);
        mls.getLocalGroups = vi.fn().mockReturnValue([graft]);
        mls.getGroupMemberIdentities = vi.fn(async (g: string) =>
          g === graft ? ['user-a', 'mallory', 'eve'] : ['user-a', 'alice']
        );
        mls.processWelcome = vi.fn().mockResolvedValue(dmGroup);
        mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
        setupMessageHandler(deps as any);
        const onMsg = mls.onMessage.mock.calls[0][0];
        await onMsg('alice', new Uint8Array([1]), dmGroup, true);
        expect(deps.conversations.has(graft)).toBe(true);
        expect(deps.conversations.get(dmGroup)?.directPeerId).toBe('alice');
      });

      it('a rebuilt row keeps its prior lastMessageAt and admittedAt, never the new seed', async () => {
        const drawn = emptyConversation(dmGroup, {
          lifecycle: 'pending',
          conversationType: 'direct',
          directPeerId: 'alice',
          contactName: 'alice',
          lastMessageAt: 5000,
          admittedAt: 4000,
        });
        const deps = baseDeps({ conversations: createTestConversations([[dmGroup, drawn]]) });
        const mls = deps.mlsService as any;
        mls.getGroupMeta = vi.fn().mockResolvedValue(forged);
        mls.getGroupMemberIdentities = vi.fn(async () => ['user-a', 'mallory']);
        mls.getLocalGroups = vi.fn().mockReturnValue([]);
        mls.processWelcome = vi.fn().mockResolvedValue(dmGroup);
        mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
        setupMessageHandler(deps as any);
        const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;
        await onMsg('alice', new Uint8Array([1]), dmGroup, true, undefined, false, {
          queuedCreatedAt: 9000,
        });
        const row = deps.conversations.get(dmGroup);
        expect(row?.directPeerId).toBe('mallory');
        expect(row?.lastMessageAt).toBe(5000);
        expect(row?.admittedAt).toBe(4000);
      });

      const withMessages = () =>
        emptyConversation(olderDmGroup, {
          lifecycle: 'active',
          conversationType: 'direct',
          directPeerId: 'alice',
          contactName: 'alice',
          messages: [
            {
              id: 'm1',
              senderId: 'alice',
              content: 'hi',
              timestamp: new Date(1),
              status: 'sent',
            } as never,
          ],
        });

      it('PINNED: a live DM row with messages and NO held group is refused, never adopted on a name alone', async () => {
        const deps = await deliverDmWelcome([[olderDmGroup, withMessages()]], {}, forged, [
          'user-a',
          'alice',
        ]);
        expect(deps.conversations.has(olderDmGroup)).toBe(true);
        expect(deps.conversations.get(olderDmGroup)?.messages).toHaveLength(1);
        expect(deps.conversations.get(dmGroup)?.messages ?? []).toHaveLength(0);
        expect(logged(deps, 'may hold, messages')).toBe(true);
      });

      it('an EMPTY unheld row is adopted and records NO conversation move', async () => {
        forgetConversationMoves();
        const deps = await deliverDmWelcome([[olderDmGroup, realDm()]], {}, forged, [
          'user-a',
          'alice',
        ]);
        expect(deps.conversations.has(olderDmGroup)).toBe(false);
        expect(movedKeyOf(olderDmGroup)).toBeNull();
      });

      it('a HELD duplicate (confirmed) is adopted and its move IS recorded', async () => {
        forgetConversationMoves();
        const store = messageRowStore([storedRow('s1', olderDmGroup)]);
        await deliverInto(store, [[olderDmGroup, heldDuplicate()]], (mls) => {
          mls.getLocalGroups = vi.fn().mockReturnValue([olderDmGroup]);
        });
        expect(movedKeyOf(olderDmGroup)).toBe(dmGroup);
        forgetConversationMoves();
      });

      it('a Welcome flagged isGroup:true re-types a stored DM row of the joined group on a third-party tree, and keeps it on a confirmed one', async () => {
        for (const [tree, expected] of [
          [['user-a', 'x', 'y'], 'group'],
          [['user-a', 'alice'], 'direct'],
        ] as const) {
          const drawn = emptyConversation(dmGroup, {
            lifecycle: 'active',
            conversationType: 'direct',
            directPeerId: 'alice',
            contactName: 'alice',
          });
          const deps = await deliverDmWelcome(
            [[dmGroup, drawn]],
            {},
            { name: 'x', isGroup: true },
            [...tree],
            true
          );
          expect(deps.conversations.get(dmGroup)?.conversationType).toBe(expected);
        }
      });

      it('an INCOMPLETE tree (the peer holds no leaf) with no prior row is a DM with the named peer, as discovery draws it, and adopts no other row', async () => {
        const deps = await deliverDmWelcome(
          [[olderDmGroup, realDm()]],
          {},
          forged,
          ['user-a'],
          true
        );
        expect(deps.conversations.get(dmGroup)?.conversationType).toBe('direct');
        expect(deps.conversations.get(dmGroup)?.directPeerId).toBe('alice');
        expect(deps.conversations.has(olderDmGroup)).toBe(true);
      });

      it('an INCOMPLETE tree with nothing else is a DM, not a group (no fork of the DM)', async () => {
        const deps = await deliverDmWelcome([], {}, forged, ['user-a'], true);
        expect(deps.conversations.get(dmGroup)?.conversationType).toBe('direct');
      });

      it('the candidate row is re-read after the await: one deleted meanwhile is not adopted', async () => {
        const graft = '88888888-8888-4888-8888-888888888888';
        const deps = baseDeps({
          conversations: createTestConversations([
            [
              graft,
              emptyConversation(graft, {
                lifecycle: 'active',
                conversationType: 'direct',
                directPeerId: 'alice',
                contactName: 'alice',
              }),
            ],
          ]),
        });
        const mls = deps.mlsService as any;
        mls.getGroupMeta = vi.fn().mockResolvedValue(forged);
        mls.getLocalGroups = vi.fn().mockReturnValue([graft]);
        mls.getGroupMemberIdentities = vi.fn(async (g: string) => {
          if (g === graft) deps.conversations.delete(graft);
          return ['user-a', 'alice'];
        });
        mls.processWelcome = vi.fn().mockResolvedValue(dmGroup);
        mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
        setupMessageHandler(deps as any);
        const onMsg = mls.onMessage.mock.calls[0][0];
        await onMsg('alice', new Uint8Array([1]), dmGroup, true);
        expect(deps.conversations.has(graft)).toBe(false);
        expect(deps.conversations.get(dmGroup)?.directPeerId).toBe('alice');
        expect(deps.conversations.get(dmGroup)?.messages ?? []).toHaveLength(0);
      });

      it('a LEGACY row (hasRealMessage unknown) whose stored page holds messages is not adopted', async () => {
        const storage = {
          getConversation: vi.fn().mockResolvedValue(null),
          countMessages: vi.fn().mockResolvedValue(3),
        };
        const deps = await deliverDmWelcome(
          [[olderDmGroup, realDm()]],
          { storage },
          forged,
          ['user-a', 'alice'],
          true
        );
        expect(storage.countMessages).toHaveBeenCalledWith(olderDmGroup);
        expect(deps.conversations.has(olderDmGroup)).toBe(true);
      });

      it('a legacy row whose stored page is empty is adopted, and no move is recorded', async () => {
        forgetConversationMoves();
        const storage = {
          getConversation: vi.fn().mockResolvedValue(null),
          countMessages: vi.fn().mockResolvedValue(0),
        };
        const deps = await deliverDmWelcome(
          [[olderDmGroup, realDm()]],
          { storage },
          forged,
          ['user-a', 'alice'],
          true
        );
        expect(deps.conversations.has(olderDmGroup)).toBe(false);
        expect(movedKeyOf(olderDmGroup)).toBeNull();
      });

      it('a row re-typed while its stored count is read is not re-keyed (round 7)', async () => {
        const row = realDm();
        const storage: {
          getConversation: ReturnType<typeof vi.fn>;
          countMessages: ReturnType<typeof vi.fn>;
        } = {
          getConversation: vi.fn().mockResolvedValue(null),
          // The adoption gate counts first (empty); the re-key counts again, and the row is re-typed
          // while THAT count is read.
          countMessages: vi.fn(async () => {
            if (storage.countMessages.mock.calls.length > 1) {
              (row as { conversationType: string }).conversationType = 'group';
            }
            return 0;
          }),
        };
        const deps = await deliverDmWelcome(
          [[olderDmGroup, row]],
          { storage },
          forged,
          ['user-a', 'alice'],
          true
        );
        expect(deps.conversations.get(olderDmGroup)?.conversationType).toBe('group');
        expect(deps.conversations.get(dmGroup)?.conversationType).toBe('direct');
        expect(movedKeyOf(olderDmGroup)).toBeNull();
      });

      describe('the row already under the joined group speaks before the server name (round 9)', () => {
        const heldDm = () =>
          emptyConversation(dmGroup, {
            lifecycle: 'active',
            conversationType: 'direct',
            directPeerId: 'alice',
            contactName: 'alice',
            name: 'alice',
          });
        const forgedMallory = { name: 'user-a::mallory', isGroup: false };

        it('an INCOMPLETE tree with no lone user keeps the row peer, never the name peer', async () => {
          const deps = await deliverDmWelcome(
            [[dmGroup, heldDm()]],
            {},
            forgedMallory,
            ['user-a'],
            true
          );
          expect(deps.conversations.get(dmGroup)?.directPeerId).toBe('alice');
          expect(deps.conversations.get(dmGroup)?.conversationType).toBe('direct');
        });

        it('an UNREADABLE tree keeps the row peer too', async () => {
          const deps = baseDeps({ conversations: createTestConversations([[dmGroup, heldDm()]]) });
          const mls = deps.mlsService as any;
          mls.getGroupMeta = vi.fn().mockResolvedValue(forgedMallory);
          let installed = false;
          mls.getLocalGroups = vi.fn(() => (installed ? [dmGroup] : []));
          mls.getGroupMemberIdentities = vi.fn().mockRejectedValue(new Error('no state'));
          mls.processWelcome = vi.fn(async () => {
            installed = true;
            return dmGroup;
          });
          mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
          setupMessageHandler(deps as any);
          const onMsg = mls.onMessage.mock.calls[0][0];
          await onMsg('peer-user', new Uint8Array([1]), dmGroup, true);
          expect(deps.conversations.get(dmGroup)?.directPeerId).toBe('alice');
        });

        it('a REAL group row (dated name) is never promoted to a DM by a two-member tree', async () => {
          const group = emptyConversation(dmGroup, {
            lifecycle: 'active',
            conversationType: 'group',
            name: 'Projet',
            contactName: 'Projet',
            nameAt: 5,
          });
          const deps = await deliverDmWelcome(
            [[dmGroup, group]],
            {},
            undefined,
            ['user-a', 'peer-user'],
            true
          );
          const row = deps.conversations.get(dmGroup);
          expect(row?.conversationType).toBe('group');
          expect(row?.name).toBe('Projet');
          expect(row?.nameAt).toBe(5);
        });

        it('an ACTIVE group whose name is its id (no dated name) is not promoted: pending is part of the test', async () => {
          const g = emptyConversation(dmGroup, {
            lifecycle: 'active',
            conversationType: 'group',
            neutralPlaceholder: true,
            name: dmGroup,
            contactName: dmGroup,
          });
          const deps = await deliverDmWelcome(
            [[dmGroup, g]],
            {},
            undefined,
            ['user-a', 'peer-user'],
            true
          );
          expect(deps.conversations.get(dmGroup)?.conversationType).toBe('group');
        });

        it('a PENDING group with a dated name is not promoted: the date is part of the test', async () => {
          const g = emptyConversation(dmGroup, {
            lifecycle: 'pending',
            conversationType: 'group',
            neutralPlaceholder: true,
            name: dmGroup,
            contactName: dmGroup,
            nameAt: 9,
          });
          const deps = await deliverDmWelcome(
            [[dmGroup, g]],
            {},
            undefined,
            ['user-a', 'peer-user'],
            true
          );
          expect(deps.conversations.get(dmGroup)?.conversationType).toBe('group');
        });

        it('a PENDING group with a chosen name is not promoted: the name is part of the test', async () => {
          const g = emptyConversation(dmGroup, {
            lifecycle: 'pending',
            conversationType: 'group',
            neutralPlaceholder: true,
            name: 'Projet',
            contactName: 'Projet',
          });
          const deps = await deliverDmWelcome(
            [[dmGroup, g]],
            {},
            undefined,
            ['user-a', 'peer-user'],
            true
          );
          expect(deps.conversations.get(dmGroup)?.conversationType).toBe('group');
        });

        it('a Welcome landing before the restore never writes a placeholder over a STORED real group', async () => {
          const storage = {
            getConversation: vi.fn(async () => ({
              id: dmGroup,
              name: 'Projet',
              lifecycle: 'active',
              updatedAt: 3,
              nameAt: 5,
            })),
          };
          const saveConversation = vi.fn(async () => {});
          const deps = await deliverDmWelcome(
            [],
            { storage, saveConversation },
            undefined,
            ['user-a', 'peer-user'],
            true
          );
          expect(deps.conversations.get(dmGroup)?.conversationType).toBe('group');
          expect(deps.conversations.get(dmGroup)?.name).toBe('Projet');
        });

        it('an unnamed INVITEE group (pending, name = id, undated, but NO marker) is never promoted (round 11)', async () => {
          const g = emptyConversation(dmGroup, {
            lifecycle: 'pending',
            conversationType: 'group',
            name: dmGroup,
            contactName: dmGroup,
          });
          const deps = await deliverDmWelcome(
            [[dmGroup, g]],
            {},
            undefined,
            ['user-a', 'peer-user'],
            true
          );
          expect(deps.conversations.get(dmGroup)?.conversationType).toBe('group');
        });

        it('a Welcome that resolves a marked placeholder as a GROUP clears the marker', async () => {
          const placeholder = emptyConversation(dmGroup, {
            lifecycle: 'pending',
            conversationType: 'group',
            name: dmGroup,
            contactName: dmGroup,
            neutralPlaceholder: true,
          } as never);
          const deps = await deliverDmWelcome(
            [[dmGroup, placeholder]],
            {},
            { name: 'x', isGroup: true },
            ['user-a', 'peer-user'],
            true
          );
          expect(deps.conversations.get(dmGroup)?.conversationType).toBe('group');
          expect(deps.conversations.get(dmGroup)?.neutralPlaceholder).toBeUndefined();
        });

        it('an UNREADABLE store: the Welcome neither promotes nor saves over the stored row (round 11)', async () => {
          const storage = { getConversation: vi.fn().mockRejectedValue(new Error('db locked')) };
          const saveConversation = vi.fn(async () => {});
          const deps = await deliverDmWelcome(
            [],
            { storage, saveConversation },
            undefined,
            ['user-a', 'peer-user'],
            true
          );
          expect(saveConversation).not.toHaveBeenCalled();
          expect(deps.conversations.get(dmGroup)?.conversationType).not.toBe('direct');
        });

        it('the early PLACEHOLDER is promoted, and leaves its group-only fields behind', async () => {
          const placeholder = emptyConversation(dmGroup, {
            lifecycle: 'pending',
            conversationType: 'group',
            name: dmGroup,
            contactName: dmGroup,
            imageMediaId: 'img-1',
            awaitingAdmission: true,
            historyFloor: 5,
            lastMessageAt: 77,
            neutralPlaceholder: true,
          } as never);
          const deps = await deliverDmWelcome(
            [[dmGroup, placeholder]],
            {},
            undefined,
            ['user-a', 'peer-user'],
            true
          );
          const row = deps.conversations.get(dmGroup);
          expect(row?.conversationType).toBe('direct');
          expect(row?.directPeerId).toBe('peer-user');
          expect(row?.imageMediaId).toBeUndefined();
          expect(row?.awaitingAdmission).toBeUndefined();
          // The floor is monotone on any conversation: a re-type never lowers it.
          expect(row?.historyFloor).toBe(5);
          expect(row?.lastMessageAt).toBe(77);
        });
      });

      it('control: the real peer in the tree still adopts the live row', async () => {
        const deps = await deliverDmWelcome([[olderDmGroup, realDm()]], {}, forged, [
          'user-a',
          'alice',
        ]);
        expect(deps.conversations.has(olderDmGroup)).toBe(false);
        expect(deps.conversations.get(dmGroup)?.directPeerId).toBe('alice');
      });
    });
  });

  // The ROUTING is the subject: the frame reaches the salon handler. A frame without a ciphertext
  // names an author nobody proved, so the handler it reaches refuses it rather than rendering it.
  it('routes channel.message.created to the salon handler, which refuses one without a ciphertext', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    restores.push(() => error.mockRestore());
    const channelKey = 'channel_chan-99';
    const conversations = createTestConversations([
      [
        channelKey,
        emptyConversation(channelKey, { lifecycle: 'active', conversationType: 'channel' }),
      ],
    ]);
    const deps = baseDeps({ conversations });
    setupMessageHandler(deps as any);
    const mls = deps.mlsService as any;
    await mls.onChannelEvent({
      type: 'channel.message.created',
      data: {
        channelId: 'chan-99',
        senderId: 'u-sender',
        plaintext: 'hi-channel',
        createdAt: new Date('2020-01-01').toISOString(),
        messageId: 'ext-1',
      },
    });
    expect(deps.addMessageToChat).not.toHaveBeenCalled();
    expect(
      error.mock.calls.some(
        (c) => String(c[0]).includes('REFUSED') && String(c[0]).includes('ext-1')
      )
    ).toBe(true);
  });

  it('propagates channel.member.kicked with the removed user', async () => {
    const onChannelMemberKicked = vi.fn();
    const deps = baseDeps({ onChannelMemberKicked });
    setupMessageHandler(deps as any);
    await (deps.mlsService as any).onChannelEvent({
      type: 'channel.member.kicked',
      data: { channelId: 'c2', kickedBy: 'admin', kickedUserId: 'u-bob', isPrivate: true },
    });
    // kickedUserId is what tells the receiver the removal is theirs - dropping it made every
    // member purge the channel on somebody else's kick.
    expect(onChannelMemberKicked).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'c2',
        kickedBy: 'admin',
        kickedUserId: 'u-bob',
        channelIsPrivate: true,
      })
    );
  });

  it('normalises channel.member.removed onto the same callback', async () => {
    const onChannelMemberKicked = vi.fn();
    const deps = baseDeps({ onChannelMemberKicked });
    setupMessageHandler(deps as any);
    await (deps.mlsService as any).onChannelEvent({
      type: 'channel.member.removed',
      data: { channelId: 'c3', removedBy: 'admin', removedUserId: 'u-bob', isPrivate: false },
    });
    expect(onChannelMemberKicked).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'c3',
        kickedBy: 'admin',
        kickedUserId: 'u-bob',
        channelIsPrivate: false,
      })
    );
  });

  it('marks a community-wide removal by the absence of a channel', async () => {
    const onChannelMemberKicked = vi.fn();
    const deps = baseDeps({ onChannelMemberKicked });
    setupMessageHandler(deps as any);
    await (deps.mlsService as any).onChannelEvent({
      type: 'channel.member.kicked',
      data: { workspaceId: 'ws-1', kickedUserId: 'u-bob', kickedBy: 'admin' },
    });
    expect(onChannelMemberKicked).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: '', workspaceId: 'ws-1', kickedUserId: 'u-bob' })
    );
  });

  it('logs when channel.message.created targets unknown channel', async () => {
    const deps = baseDeps();
    setupMessageHandler(deps as any);
    await (deps.mlsService as any).onChannelEvent({
      type: 'channel.message.created',
      data: {
        channelId: 'unknown',
        messageId: 'm-unknown',
        senderId: 'x',
        ciphertext: 'Y2lwaGVy',
        createdAt: new Date().toISOString(),
      },
    });
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('unknown channel'));
  });

  it('propagates channel.updated and workspace.updated', async () => {
    const onChannelUpdated = vi.fn();
    const onWorkspaceUpdated = vi.fn();
    const deps = baseDeps({ onChannelUpdated, onWorkspaceUpdated });
    setupMessageHandler(deps as any);
    const mls = deps.mlsService as any;
    await mls.onChannelEvent({
      type: 'channel.updated',
      data: { channelId: 'c1', name: 'new', workspaceId: 'w1' },
    });
    await mls.onChannelEvent({
      type: 'workspace.updated',
      data: { workspaceId: 'w1', imageMediaId: 'img1' },
    });
    expect(onChannelUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: 'c1', name: 'new' })
    );
    expect(onWorkspaceUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'w1', imageMediaId: 'img1' })
    );
  });

  it('forwards the history rule a workspace.updated carries, so the admin card keeps what was saved', async () => {
    const onWorkspaceUpdated = vi.fn();
    const deps = baseDeps({ onWorkspaceUpdated });
    setupMessageHandler(deps as any);
    const mls = deps.mlsService as any;
    await mls.onChannelEvent({
      type: 'workspace.updated',
      data: { workspaceId: 'w1', historyVisibility: 'shared' },
    });
    await mls.onChannelEvent({ type: 'workspace.updated', data: { workspaceId: 'w1' } });
    expect(onWorkspaceUpdated).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ workspaceId: 'w1', historyVisibility: 'shared' })
    );
    expect(onWorkspaceUpdated.mock.calls[1][0].historyVisibility).toBeUndefined();
  });

  it('propagates workspace.deleted so members drop a community an admin removed', async () => {
    const onWorkspaceDeleted = vi.fn();
    const deps = baseDeps({ onWorkspaceDeleted });
    setupMessageHandler(deps as any);
    const mls = deps.mlsService as any;
    await mls.onChannelEvent({
      type: 'workspace.deleted',
      data: { workspaceId: 'w1', deletedBy: 'admin-1' },
    });
    expect(onWorkspaceDeleted).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'w1', deletedBy: 'admin-1' })
    );
  });

  it('Welcome (NoMatchingKeyPackage) → republishes key material + externalJoin-first requestReAdd', async () => {
    const recovery = await import('$lib/utils/chat/recovery');
    vi.mocked(recovery.requestReAdd).mockClear();
    // Unique groupId: the NoMatchingKeyPackage failure counter is module-level.
    const gid = 'a1111111-1111-4111-8111-111111111111';
    const deps = baseDeps({
      conversations: createTestConversations([
        [gid, emptyConversation(gid, { lifecycle: 'pending' })],
      ]),
    });
    const mls = deps.mlsService as any;
    mls.processWelcome = vi
      .fn()
      .mockRejectedValue(new Error('NoMatchingKeyPackage - key consumed'));
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;
    const ok = await onMsg('peer', new Uint8Array([1]), gid, true, undefined);
    expect(ok).toBe(true);
    // First detection: republish fresh key material, then drive the externalJoin-first seam.
    expect(mls.republishKeyMaterial).toHaveBeenCalledWith('device-key');
    // `welcomeHandled`: the recovery starts before this Welcome's ACK, so the server may still list
    // it as queued - and the seam must not wait for the Welcome this device just spent (#2466).
    expect(recovery.requestReAdd).toHaveBeenCalledWith(gid, expect.anything(), {
      welcomeHandled: true,
    });
    // The self-heal seam owns welcome_request (fallback); the handler no longer calls it directly.
    expect(mls.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('Welcome (NoMatchingKeyPackage) → externalJoin-first recovery fires on the FIRST failure', async () => {
    const recovery = await import('$lib/utils/chat/recovery');
    vi.mocked(recovery.requestReAdd).mockClear();
    const gid = 'a2222222-2222-4222-8222-222222222222';
    const deps = baseDeps({
      conversations: createTestConversations([
        [gid, emptyConversation(gid, { lifecycle: 'pending' })],
      ]),
    });
    const mls = deps.mlsService as any;
    mls.processWelcome = vi.fn().mockRejectedValue(new Error('NoMatchingKeyPackage'));
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;
    // No 3-strike wait: the peer-independent externalJoin (via requestReAdd) is attempted at once,
    // so a device whose peers have suspended re-adds can still self-heal.
    await onMsg('peer', new Uint8Array([1]), gid, true, undefined);
    expect(recovery.requestReAdd).toHaveBeenCalledWith(gid, expect.anything(), {
      welcomeHandled: true,
    });
  });

  it('Welcome (NoMatchingKeyPackage) -> the ask it leads to names the spent Welcome by its queue id', async () => {
    // THE COMMIT GATE REFUSES AN ADD OF A DEVICE WHOSE ADMISSION'S WELCOME IS STILL QUEUED
    // (`admit_redundant`), and this Welcome's ACK is sent only after the recovery started: the ask
    // names it, so the server acknowledges it before any member answers (`spentWelcomeId`).
    const recovery = await import('$lib/utils/chat/recovery');
    vi.mocked(recovery.requestReAdd).mockClear();
    const gid = 'a3333333-3333-4333-8333-333333333333';
    const deps = baseDeps({
      conversations: createTestConversations([
        [gid, emptyConversation(gid, { lifecycle: 'pending' })],
      ]),
    });
    const mls = deps.mlsService as any;
    mls.processWelcome = vi.fn().mockRejectedValue(new Error('NoMatchingKeyPackage'));
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;

    await onMsg('peer', new Uint8Array([1]), gid, true, undefined, false, {
      queuedMessageId: 'q-welcome-1',
    });

    expect(recovery.requestReAdd).toHaveBeenCalledWith(gid, expect.anything(), {
      welcomeHandled: true,
      spentWelcomeId: 'q-welcome-1',
    });
  });

  it('Welcome installed -> the join is REPORTED before the handler lets the drain ACK it', async () => {
    // A joined device whose Welcome is acknowledged before its `active` report reads, at the gate,
    // as an admitted seat whose Welcome was spent without a join - which a stale ask's re-Add may
    // replace. So the ACK (the handler's `true`) waits for the report.
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([]);
    mls.processWelcome = vi.fn().mockResolvedValue(groupId);
    let release!: () => void;
    mls.updateInvitationStatus = vi.fn(
      () =>
        new Promise<{ kind: 'reported' }>((resolve) => {
          release = () => resolve({ kind: 'reported' });
        })
    );
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;

    let acked = false;
    const handled = onMsg('peer', new Uint8Array([1]), groupId, true, undefined).then((ok) => {
      acked = ok;
      return ok;
    });
    await vi.waitFor(() => expect(mls.updateInvitationStatus).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(acked).toBe(false);

    release();
    await expect(handled).resolves.toBe(true);
  });

  // THE ACK WAITS FOR AN ANSWER, NOT FOR AN ATTEMPT: a report nobody answered leaves the seat
  // admitted-pending with its Welcome gone - the gate's "lost Welcome" - while the device holds a fresh
  // leaf. So the Welcome is held (redelivered, reported again); a refusal is an answer and is ACKed.
  it.each([
    [
      'unanswered (transport or 5xx)',
      () => Promise.resolve({ kind: 'unanswered', status: null }),
      false,
    ],
    ['thrown (unresolved identity)', () => Promise.reject(new Error('UnresolvedIdentity')), false],
    [
      'refused (an answer)',
      () =>
        Promise.resolve({ kind: 'refused', status: 403, code: 'NOT_A_MEMBER', reason: 'no_seat' }),
      true,
    ],
  ])('Welcome installed, join report %s -> ACK %s', async (_label, report, ack) => {
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([]);
    mls.processWelcome = vi.fn().mockResolvedValue(groupId);
    mls.updateInvitationStatus = vi.fn(report);
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;

    await expect(onMsg('peer', new Uint8Array([1]), groupId, true, undefined)).resolves.toBe(ack);
  });

  it('Welcome refused by the held conversation kind -> the heal ENDS (typed), no recovery, ACK', async () => {
    const recovery = await import('$lib/utils/chat/recovery');
    vi.mocked(recovery.requestReAdd).mockClear();
    vi.mocked(recovery.endOnKindRewrite).mockClear();
    const gid = 'b3333333-3333-4333-8333-333333333333';
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.processWelcome = vi
      .fn()
      .mockRejectedValue(new Error(`CONVERSATION_KIND_REWRITE: same-epoch refusal group=${gid}`));
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;
    const ok = await onMsg('peer', new Uint8Array([1]), gid, true, undefined);
    expect(ok).toBe(true);
    expect(recovery.endOnKindRewrite).toHaveBeenCalledWith(gid, expect.anything());
    expect(recovery.requestReAdd).not.toHaveBeenCalled();
    expect(mls.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('Welcome (GroupAlreadyExists) → noop, ACK', async () => {
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.processWelcome = vi.fn().mockRejectedValue(new Error('GroupAlreadyExists for this id'));
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;
    const ok = await onMsg('peer', new Uint8Array([1]), groupId, true, undefined);
    expect(ok).toBe(true);
    // No sendWelcomeRequest and no thrown error.
    expect(mls.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  it('Welcome redelivered for already-held group → idempotent, no re-join or welcome_request', async () => {
    // Regression: a redelivered Welcome (server requeue after restart) for a group
    // we already hold locally must NOT call processWelcome (which would fail with
    // NoMatchingKeyPackage and trigger a destructive kick+re-add on the inviter side).
    const onGroupReady = vi.fn();
    const deps = baseDeps({ onGroupReady });
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.processWelcome = vi.fn().mockResolvedValue(groupId);
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;
    const ok = await onMsg('peer', new Uint8Array([1]), groupId, true, undefined);
    expect(ok).toBe(true);
    expect(mls.processWelcome).not.toHaveBeenCalled();
    expect(mls.sendWelcomeRequest).not.toHaveBeenCalled();
    expect(onGroupReady).toHaveBeenCalledWith(groupId);
    // Joins nothing, so the announcement must not reconcile it as a fresh join.
    expect(mls.noteWelcomeInstalled).not.toHaveBeenCalled();
  });

  it('Welcome redelivered for a held group whose join report gets no answer -> held, not ACKed', async () => {
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.updateInvitationStatus = vi.fn().mockResolvedValue({ kind: 'unanswered', status: 503 });
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;

    await expect(onMsg('peer', new Uint8Array([1]), groupId, true, undefined)).resolves.toBe(false);
    expect(mls.processWelcome).not.toHaveBeenCalled();
  });

  it('the redelivered Welcome of a group the push service JOINED is its admission - once', async () => {
    // P2-a of the review of #3777: an Android background join installs the group with no page
    // running, so the page's first Welcome for it is this redelivery.
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.isDistributionGroup = vi.fn().mockReturnValue(false);
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    adoptBackgroundJoins(
      mls,
      'me',
      [groupId],
      () => true,
      () => {}
    );
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;

    expect(await onMsg('peer', new Uint8Array([1]), groupId, true, undefined)).toBe(true);
    expect(mls.noteWelcomeInstalled.mock.calls).toEqual([[groupId]]);
    // The inviter's push is solicited, from the user the Welcome came from only.
    expect(takeAddressedAsk(groupId, undefined, 'carol:carol-dev', true).refused).toBe(
      'not-the-inviter'
    );
    expect(takeAddressedAsk(groupId, undefined, 'peer:peer-dev', true).taken?.ask.kind).toBe(
      'join'
    );

    // A second redelivery is a redelivery like any other.
    expect(await onMsg('peer', new Uint8Array([1]), groupId, true, undefined)).toBe(true);
    expect(mls.noteWelcomeInstalled).toHaveBeenCalledTimes(1);
  });

  it("binds the session's account and device: an admission survives a restarted handler, its push taken there", async () => {
    // Review of #4454: `setupMessageHandler` starts the asks with `startHistoryAskSession(userId,
    // device)`, so the admission a page recorded is honoured by the next page of the same device.
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.isDistributionGroup = vi.fn().mockReturnValue(false);
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    adoptBackgroundJoins(
      mls,
      'me',
      [groupId],
      () => true,
      () => {}
    );
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;
    expect(await onMsg('peer', new Uint8Array([1]), groupId, true, undefined)).toBe(true);
    expect(localStorage.getItem(ACCOUNT_KEY.historyJoinAsks('user-a'))).toContain('dev-x');

    // The page restarts: a new handler, nothing in memory - and the push is still the inviter's.
    setupMessageHandler(baseDeps({ mlsService: mls }) as any);
    expect(takeAddressedAsk(groupId, undefined, 'peer:peer-dev', true).taken?.ask.kind).toBe(
      'join'
    );
  });

  it("a conversation Welcome arriving while this device's own external commit awaits the gate installs once it is refused", async () => {
    // The key group's race (iPhone 12, 2026-11-16) on the conversation path: the same predicate.
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    let held = [groupId];
    mls.getLocalGroups = vi.fn(() => held);
    mls.isGroupActive = vi.fn().mockResolvedValue(true);
    mls.processWelcome = vi.fn().mockResolvedValue(groupId);
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    const closeWindow = openExternalCommitWindow(mls, groupId);
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;

    const ack = onMsg('peer', new Uint8Array([1]), groupId, true, undefined);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(mls.processWelcome).not.toHaveBeenCalled();
    held = [];
    closeWindow();

    expect(await ack).toBe(true);
    expect(mls.processWelcome).toHaveBeenCalled();
  });

  it('a conversation Welcome waits for a join that took the MLS lock after its settled read', async () => {
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    let held: string[] = [];
    mls.getLocalGroups = vi.fn(() => held);
    mls.isGroupActive = vi.fn().mockResolvedValue(true);
    mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
    let closeWindow: (() => void) | undefined;
    mls.processWelcome = vi.fn(async () => {
      if (held.length > 0) throw new Error('GROUP_ALREADY_HELD: ' + groupId);
      return groupId;
    });
    let calls = 0;
    mls.runUnderMlsLock = vi.fn(async (fn: () => Promise<unknown>) => {
      if (calls++ === 0) {
        closeWindow = openExternalCommitWindow(mls, groupId);
        held = [groupId];
      }
      return fn();
    });
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;

    const ack = onMsg('peer', new Uint8Array([1]), groupId, true, undefined);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(mls.processWelcome).not.toHaveBeenCalled();
    held = [];
    closeWindow!();

    expect(await ack).toBe(true);
    expect(mls.processWelcome).toHaveBeenCalledTimes(1);
    await expect(mls.processWelcome.mock.results[0].value).resolves.toBe(groupId);
  });

  /**
   * A JOINED CONVERSATION IS ORDERED BY ITS ADMISSION, never by 0 (iPhone 12, `1.7.0-alpha.5`,
   * 2026-11-16: two groups joined with the list in front were not drawn for minutes, then listed
   * on the first screen after a resume). The row a Welcome writes holds notices at most - and a
   * notice is not activity (`conversationRecency`) - so with no seed its sort key was 0: the LAST row
   * of a long list, below the screen, where a phone's visible tree never reached it. The creator's
   * row is seeded with its creation moment (`groupCreation`); the joiner's now carries the server's
   * time of the Welcome that admitted it.
   */
  describe('a Welcome orders the joined conversation by the server time of its admission', () => {
    const joined = '55555555-5555-4555-8555-555555555555';
    const older = '66666666-6666-4666-8666-666666666666';
    const ADMITTED_AT = 1_763_302_051_000;

    async function deliverWelcome(
      meta: unknown,
      deliveryMeta: { queuedCreatedAt?: number } | undefined,
      overrides: Record<string, unknown> = {}
    ) {
      const deps = baseDeps({
        conversations: createTestConversations([
          [
            older,
            emptyConversation(older, {
              lifecycle: 'active',
              conversationType: 'group',
              lastMessageAt: ADMITTED_AT - 60_000,
            }),
          ],
        ]),
        ...overrides,
      });
      const mls = deps.mlsService as any;
      mls.getGroupMeta = vi.fn().mockResolvedValue(meta);
      mls.getGroupMemberIdentities = vi.fn().mockResolvedValue(['user-a', 'peer-user']);
      mls.processWelcome = vi.fn().mockResolvedValue(joined);
      mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;
      expect(
        await onMsg('peer-user', new Uint8Array([1]), joined, true, undefined, false, deliveryMeta)
      ).toBe(true);
      return { deps, mls };
    }

    it('a new group sorts above a conversation last active before the admission', async () => {
      const { deps } = await deliverWelcome(
        { name: 'IPH6G', isGroup: true },
        { queuedCreatedAt: ADMITTED_AT }
      );

      const row = deps.conversations.get(joined)!;
      expect(row.lastMessageAt).toBe(ADMITTED_AT);
      expect(conversationRecency(row)).toBe(ADMITTED_AT);
      const order = [...deps.conversations.values()].sort(compareConversationRecency);
      expect(order.map((c) => c.id)).toEqual([joined, older]);
    });

    it('a new DM is seeded the same way', async () => {
      const { deps } = await deliverWelcome(
        { name: 'user-a::peer-user', isGroup: false },
        { queuedCreatedAt: ADMITTED_AT }
      );

      expect(deps.conversations.get(joined)?.conversationType).toBe('direct');
      expect(deps.conversations.get(joined)?.lastMessageAt).toBe(ADMITTED_AT);
    });

    it('a group joined in the background gets the seed from its redelivered Welcome', async () => {
      const deps = baseDeps({ conversations: createTestConversations([]) });
      const mls = deps.mlsService as any;
      mls.getLocalGroups = vi.fn().mockReturnValue([joined]);
      mls.getGroupMeta = vi.fn().mockResolvedValue({ name: 'Equipe', isGroup: true });
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;

      await onMsg('peer', new Uint8Array([1]), joined, true, undefined, false, {
        queuedCreatedAt: ADMITTED_AT,
      });

      expect(deps.conversations.get(joined)?.lastMessageAt).toBe(ADMITTED_AT);
    });

    it('a row that already has a seed keeps it: a re-Welcome is no reason to move it', async () => {
      const seeded = ADMITTED_AT - 3_600_000;
      const { deps } = await deliverWelcome(
        { name: 'Equipe', isGroup: true },
        { queuedCreatedAt: ADMITTED_AT },
        {
          conversations: createTestConversations([
            [joined, emptyConversation(joined, { lifecycle: 'pending', lastMessageAt: seeded })],
          ]),
        }
      );

      expect(deps.conversations.get(joined)?.lastMessageAt).toBe(seeded);
    });

    // `admittedAt` is the durable fact the sidebar keys a message-less row on: written by the first
    // Welcome, kept by a repair re-Welcome of a member, taken anew by a rejoin after a removal.
    it('admittedAt: the first Welcome writes it, a re-Welcome of an active row keeps it, a rejoin takes the new one', async () => {
      const first = await deliverWelcome(
        { name: 'Equipe', isGroup: true },
        { queuedCreatedAt: ADMITTED_AT }
      );
      expect(first.deps.conversations.get(joined)?.admittedAt).toBe(ADMITTED_AT);

      const OLD = ADMITTED_AT - 3_600_000;
      const kept = await deliverWelcome(
        { name: 'Equipe', isGroup: true },
        { queuedCreatedAt: ADMITTED_AT },
        {
          conversations: createTestConversations([
            [joined, emptyConversation(joined, { lifecycle: 'active', admittedAt: OLD })],
          ]),
        }
      );
      expect(kept.deps.conversations.get(joined)?.admittedAt).toBe(OLD);

      const rejoined = await deliverWelcome(
        { name: 'Equipe', isGroup: true },
        { queuedCreatedAt: ADMITTED_AT },
        {
          conversations: createTestConversations([
            [joined, emptyConversation(joined, { lifecycle: 'removed', admittedAt: OLD })],
          ]),
        }
      );
      expect(rejoined.deps.conversations.get(joined)?.admittedAt).toBe(ADMITTED_AT);
      expect(rejoined.deps.conversations.get(joined)?.lifecycle).toBe('active');
    });

    it('admittedAt: a Welcome with no server time never erases the one a row holds', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      restores.push(() => warn.mockRestore());
      const OLD = ADMITTED_AT - 3_600_000;
      const { deps } = await deliverWelcome({ name: 'Equipe', isGroup: true }, undefined, {
        conversations: createTestConversations([
          [joined, emptyConversation(joined, { lifecycle: 'removed', admittedAt: OLD })],
        ]),
      });
      expect(deps.conversations.get(joined)?.admittedAt).toBe(OLD);
    });

    it('a row restored with the persisted 0 of an unseeded row takes the admission', async () => {
      // `toConversationMeta` writes `updatedAt` as the recency, 0 for a row with no message, seed or
      // start, and the load reads it back as `lastMessageAt: 0` - a value that is the ABSENCE of a seed.
      const { deps } = await deliverWelcome(
        { name: 'Equipe', isGroup: true },
        { queuedCreatedAt: ADMITTED_AT },
        {
          conversations: createTestConversations([
            [joined, emptyConversation(joined, { lifecycle: 'pending', lastMessageAt: 0 })],
          ]),
        }
      );

      expect(deps.conversations.get(joined)?.lastMessageAt).toBe(ADMITTED_AT);
    });

    // SEALED NAMES, SLICE C: a group is never labelled by the server or the sender. A re-Welcome (a
    // re-add, a repair) into a group whose row holds the members' name keeps it, whatever the
    // server's row says; a new row is labelled by its id, never by the sender (2026-09-08).
    it('a re-Welcome keeps the name its row holds; a new group row is labelled by its id', async () => {
      const dated = Date.UTC(2026, 10, 17);
      const { deps } = await deliverWelcome(
        { name: 'Stale server name', isGroup: true },
        { queuedCreatedAt: ADMITTED_AT },
        {
          conversations: createTestConversations([
            [
              joined,
              emptyConversation(joined, {
                lifecycle: 'pending',
                conversationType: 'group',
                name: 'Les ROOTz',
                nameAt: dated,
              }),
            ],
          ]),
        }
      );
      expect(deps.conversations.get(joined)).toMatchObject({ name: 'Les ROOTz', nameAt: dated });

      const fresh = await deliverWelcome({ isGroup: true }, { queuedCreatedAt: ADMITTED_AT });
      expect(fresh.deps.conversations.get(joined)?.name).toBe(joined);
      expect(fresh.deps.conversations.get(joined)?.name).not.toBe('peer-user');
    });

    it('a Welcome with no server time leaves no seed, and says so at warn', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      restores.push(() => warn.mockRestore());

      const { deps } = await deliverWelcome({ name: 'IPH6G', isGroup: true }, undefined);

      expect(deps.conversations.get(joined)?.lastMessageAt).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('no server time'));
    });
  });

  /**
   * A group the push service joined in the BACKGROUND is held with no conversation row, and the
   * redelivered Welcome at the next cold start used to promote an existing row and create none: every
   * frame of the group was then refused `absent-conversation`, and 47 of 150 were lost once the gap
   * healer had jumped the epochs they were sent in (Pixel 6a, prod 1.2.7, 2026-10-14).
   */
  describe('a group joined in the background, held with no conversation row', () => {
    const bgGroup = '44444444-4444-4444-8444-444444444444';

    beforeEach(() => resetUnackedFrames());

    function heldWithoutRow(meta: unknown) {
      const deps = baseDeps({ conversations: createTestConversations([]) });
      const mls = deps.mlsService as any;
      mls.getLocalGroups = vi.fn().mockReturnValue([bgGroup]);
      mls.getGroupMeta = vi.fn().mockResolvedValue(meta);
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;
      return { deps, mls, onMsg };
    }

    it('the redelivered Welcome writes the row from the server row and announces it', async () => {
      // An OLDER server's row still carrying a name: never read for a group (sealed names, slice C).
      const { deps, mls, onMsg } = heldWithoutRow({ name: 'Equipe', isGroup: true });

      expect(await onMsg('peer', new Uint8Array([1]), bgGroup, true, undefined)).toBe(true);

      expect(mls.processWelcome).not.toHaveBeenCalled();
      const row = deps.conversations.get(bgGroup);
      // Labelled by its id: the placeholder the list draws by its members until a member names it.
      expect(row).toMatchObject({ id: bgGroup, name: bgGroup, lifecycle: 'active' });
      expect(row?.conversationType).toBe('group');
      expect(deps.saveConversation).toHaveBeenCalledWith(bgGroup);
      // The frames refused for lack of this row are what the announcement re-fetches.
      expect(mls.notifyConversationAvailable).toHaveBeenCalledWith(bgGroup);
    });

    it('an unreadable server row gives an id placeholder, never a label guessed from the sender', async () => {
      const { deps, mls, onMsg } = heldWithoutRow(null);

      await onMsg('peer', new Uint8Array([1]), bgGroup, true, undefined);

      const row = deps.conversations.get(bgGroup);
      expect(row?.name).toBe(bgGroup);
      expect(row?.lifecycle).toBe('active');
      expect(mls.notifyConversationAvailable).toHaveBeenCalledWith(bgGroup);
    });

    it('a row STORAGE holds and the restore has not seeded yet is put back as stored, never overwritten', async () => {
      // Cold start before the restore: the map is empty for every group, including those with a
      // stored row. Writing a fresh one from the server row would erase its read watermarks.
      const stored = {
        id: bgGroup,
        name: 'Equipe',
        lifecycle: 'pending' as const,
        updatedAt: 1_700_000_000_000,
        readWatermarks: { 'user-b': 1_699_000_000_000 },
        historyFloor: 1_600_000_000_000,
      };
      const deps = baseDeps({
        conversations: createTestConversations([]),
        storage: { getConversation: vi.fn().mockResolvedValue(stored) },
      });
      const mls = deps.mlsService as any;
      mls.getLocalGroups = vi.fn().mockReturnValue([bgGroup]);
      mls.getGroupMeta = vi.fn().mockResolvedValue({ name: 'Renamed on server', isGroup: true });
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;

      await onMsg('peer', new Uint8Array([1]), bgGroup, true, undefined);

      const row = deps.conversations.get(bgGroup);
      expect(row).toMatchObject({
        lifecycle: 'active',
        readWatermarks: stored.readWatermarks,
        historyFloor: stored.historyFloor,
      });
      expect(row?.name).toBe('Equipe');
      // Written back only to promote `pending` -> `active`, from the row that carries the watermarks.
      expect(deps.saveConversation).toHaveBeenCalledWith(bgGroup);
      expect(mls.notifyConversationAvailable).toHaveBeenCalledWith(bgGroup);
    });

    it('a stored DM row of a held group is re-confirmed from its tree: a third-party tree re-types it, an evicted one does not', async () => {
      for (const [tree, expected] of [
        [['user-a', 'x', 'y'], 'group'],
        [['alice'], 'direct'],
      ] as const) {
        const stored = {
          id: bgGroup,
          name: 'user-a::alice',
          lifecycle: 'active' as const,
          updatedAt: 1_700_000_000_000,
        };
        const deps = baseDeps({
          conversations: createTestConversations([]),
          storage: { getConversation: vi.fn().mockResolvedValue(stored) },
        });
        const mls = deps.mlsService as any;
        mls.getLocalGroups = vi.fn().mockReturnValue([bgGroup]);
        mls.getGroupMemberIdentities = vi.fn().mockResolvedValue([...tree]);
        mls.getGroupMeta = vi.fn().mockResolvedValue({ name: 'user-a::alice', isGroup: false });
        setupMessageHandler(deps as any);
        const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;
        await onMsg('peer', new Uint8Array([1]), bgGroup, true, undefined);
        expect(deps.conversations.get(bgGroup)?.conversationType).toBe(expected);
      }
    });

    it('a FAILED storage read is not "no stored row": nothing is written, nothing announced', async () => {
      const deps = baseDeps({
        conversations: createTestConversations([]),
        storage: { getConversation: vi.fn().mockRejectedValue(new Error('SQLITE_BUSY')) },
      });
      const mls = deps.mlsService as any;
      mls.getLocalGroups = vi.fn().mockReturnValue([bgGroup]);
      mls.getGroupMeta = vi.fn().mockResolvedValue({ name: 'Equipe', isGroup: true });
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await onMsg('peer', new Uint8Array([1]), bgGroup, true, undefined);

      expect(deps.conversations.get(bgGroup)).toBeUndefined();
      expect(deps.saveConversation).not.toHaveBeenCalled();
      expect(mls.notifyConversationAvailable).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('UNREADABLE'));
      warn.mockRestore();
    });

    it('control: a held group that HAS a row gets no second row and no announcement', async () => {
      const deps = baseDeps();
      const mls = deps.mlsService as any;
      mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;

      await onMsg('peer', new Uint8Array([1]), groupId, true, undefined);

      expect(deps.conversations.size).toBe(1);
      expect(mls.notifyConversationAvailable).not.toHaveBeenCalled();
    });
  });

  /**
   * The gap healer replays COMMITS from the archive, never the application frames between them. When
   * those frames are still in the server queue - refused earlier for lack of a row - a replay jumps
   * the group past their epochs and every one of them is then lost as a past-epoch frame.
   */
  describe('an epoch gap while frames refused for lack of a row are still queued', () => {
    const gapGroup = '55555555-5555-4555-8555-555555555555';
    const live = { channel: 'live', queuedMessageId: 'q-live' };
    const pulled = { channel: 'pull', queuedMessageId: 'q-live' };

    beforeEach(() => resetUnackedFrames());

    function gapSetup() {
      const deps = baseDeps({ conversations: createTestConversations([]) });
      const mls = deps.mlsService as any;
      mls.getLocalGroups = vi.fn().mockReturnValue([gapGroup]);
      mls.getEpoch = vi.fn().mockReturnValue(1);
      mls.processIncomingMessage = vi
        .fn()
        .mockRejectedValue(new Error('Process error: epoch gap [msg_epoch=18, group_epoch=1]'));
      mls.fetchCommitsSince = vi.fn().mockResolvedValue({
        commits: [],
        activeEpoch: 18,
        belowFloor: false,
      });
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;
      const frame = (meta: unknown) =>
        onMsg('peer', new Uint8Array([7]), gapGroup, false, undefined, false, meta);
      return { deps, mls, frame };
    }

    it('a live frame is held behind the backlog: not ACKed, no commit replay, the backlog re-fetched', async () => {
      const { deps, mls, frame } = gapSetup();
      // The backlog: refused while the group had no row.
      expect(await frame({ channel: 'pull', queuedMessageId: 'q-old' })).toBe(false);
      deps.conversations.set(gapGroup, emptyConversation(gapGroup, { lifecycle: 'active' }));

      expect(await frame(live)).toBe(false);

      expect(mls.fetchCommitsSince).not.toHaveBeenCalled();
      expect(mls.notifyConversationAvailable).toHaveBeenCalledWith(gapGroup);
    });

    it('terminates: the pull that hands the held frame back runs the ladder on it', async () => {
      const { deps, mls, frame } = gapSetup();
      await frame({ channel: 'pull', queuedMessageId: 'q-old' });
      deps.conversations.set(gapGroup, emptyConversation(gapGroup, { lifecycle: 'active' }));
      await frame(live);

      await frame(pulled);

      expect(mls.fetchCommitsSince).toHaveBeenCalled();
    });

    it('control: with no refused backlog, a live gap frame goes straight to the commit replay', async () => {
      const { deps, mls, frame } = gapSetup();
      deps.conversations.set(gapGroup, emptyConversation(gapGroup, { lifecycle: 'active' }));

      expect(await frame(live)).toBe(true);

      expect(mls.fetchCommitsSince).toHaveBeenCalled();
      expect(mls.notifyConversationAvailable).not.toHaveBeenCalled();
    });
  });

  describe('a Welcome into a KEY-DISTRIBUTION group (channel-encryption section 20)', () => {
    const keyGroup = '33333333-3333-4333-8333-333333333333';
    beforeEach(() => vi.mocked(convergeAfterWelcomeInstall).mockClear());

    function keyGroupDeps(meta: Record<string, unknown>) {
      const deps = baseDeps();
      const mls = deps.mlsService as any;
      mls.getGroupMeta = vi.fn().mockResolvedValue({ groupId: keyGroup, ...meta });
      mls.noteDistributionGroup = vi.fn();
      mls.processWelcome = vi.fn().mockResolvedValue(keyGroup);
      mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (
        a: string,
        b: Uint8Array,
        c?: string,
        d?: boolean
      ) => Promise<boolean>;
      return { deps, mls, onMsg };
    }

    it('installs it as a seed carrier and builds NO conversation row for it', async () => {
      const { deps, mls, onMsg } = keyGroupDeps({ distributionWorkspaceId: 'ws-1' });

      const ok = await onMsg('admin', new Uint8Array([1]), keyGroup, true);

      expect(ok).toBe(true);
      // Registered BEFORE the install, so the seed frame behind the Welcome routes to Graine.
      expect(mls.registerDistributionGroup).toHaveBeenCalledWith(
        { kind: 'workspace', workspaceId: 'ws-1' },
        keyGroup
      );
      expect(mls.processWelcome).toHaveBeenCalled();
      expect(mls.updateInvitationStatus).toHaveBeenCalledWith(
        'dev-x',
        'user-a',
        keyGroup,
        'active'
      );
      // The install owns the reconciliation and the history request: a pass that found this
      // Welcome owed ran neither.
      expect(convergeAfterWelcomeInstall).toHaveBeenCalledWith(mls, keyGroup, deps.log);
      // The whole reason for the branch: a key group is not a conversation.
      expect(deps.conversations.has(keyGroup)).toBe(false);
      expect(deps.saveConversation).not.toHaveBeenCalled();
    });

    it('notes a private salon group whose community this session never loaded', async () => {
      const { mls, onMsg } = keyGroupDeps({ distributionChannelId: 'salon-unknown' });

      await onMsg('admin', new Uint8Array([1]), keyGroup, true);

      expect(mls.noteDistributionGroup).toHaveBeenCalledWith(keyGroup);
      expect(mls.registerDistributionGroup).not.toHaveBeenCalled();
      expect(mls.processWelcome).toHaveBeenCalled();
    });

    it('treats a redelivery for a held, live key group as idempotent', async () => {
      const { mls, onMsg } = keyGroupDeps({ distributionWorkspaceId: 'ws-1' });
      mls.getLocalGroups = vi.fn().mockReturnValue([keyGroup]);
      mls.isGroupActive = vi.fn().mockResolvedValue(true);

      expect(await onMsg('admin', new Uint8Array([1]), keyGroup, true)).toBe(true);
      expect(mls.processWelcome).not.toHaveBeenCalled();
      expect(mls.updateInvitationStatus).toHaveBeenCalled();
      expect(convergeAfterWelcomeInstall).not.toHaveBeenCalled();
    });

    /**
     * THE IPHONE 12 READING OF 2026-11-16. The key group was held by this device's own external
     * commit, built on a base read before the admitter's Add and not yet answered by the gate. The
     * Welcome read that as "already held" and was thrown away; the gate then refused the commit
     * (`epoch_mismatch`), the state was dropped, and the salon stayed unreadable for good.
     */
    describe("arriving while this device's own external commit awaits the gate", () => {
      it('installs once the gate REFUSES the commit and the state is dropped', async () => {
        const { deps, mls, onMsg } = keyGroupDeps({ distributionWorkspaceId: 'ws-1' });
        // Held, with this device's leaf in it: exactly what an unanswered external commit leaves.
        let held = [keyGroup];
        mls.getLocalGroups = vi.fn(() => held);
        mls.isGroupActive = vi.fn().mockResolvedValue(true);
        const closeWindow = openExternalCommitWindow(mls, keyGroup);

        const ack = onMsg('admin', new Uint8Array([1]), keyGroup, true);
        for (let i = 0; i < 20; i++) await Promise.resolve();
        expect(mls.processWelcome).not.toHaveBeenCalled();

        // The refusal: `externalJoin` drops the state, then closes the window.
        held = [];
        closeWindow();

        expect(await ack).toBe(true);
        expect(mls.processWelcome).toHaveBeenCalled();
        const lines = deps.log.mock.calls.map((c: unknown[]) => String(c[0]));
        expect(lines.some((l: string) => l.includes('redelivered Welcome ignored'))).toBe(false);
        expect(
          lines.some((l: string) =>
            l.includes('awaited the gate - read after its answer, held now: false')
          )
        ).toBe(true);
      });

      it('a join that takes the MLS lock between the settled read and the install is waited for too', async () => {
        // The read and the install are two steps: a join of this group whose base predated the Add
        // can take the lock in between and build, and an install then would land on a group held by
        // a commit nobody has accepted - refused by the engine, ACKed, and gone when the gate refuses.
        const { mls, onMsg } = keyGroupDeps({ distributionWorkspaceId: 'ws-1' });
        let held: string[] = [];
        mls.getLocalGroups = vi.fn(() => held);
        mls.isGroupActive = vi.fn().mockResolvedValue(true);
        let closeWindow: (() => void) | undefined;
        let installedWhileOpen = false;
        mls.processWelcome = vi.fn(async () => {
          if (closeWindow && held.length > 0) installedWhileOpen = true;
          return keyGroup;
        });
        let calls = 0;
        mls.runUnderMlsLock = vi.fn(async (fn: () => Promise<unknown>) => {
          // The first time, `externalJoin` was granted the lock first: it opened its window and built.
          if (calls++ === 0) {
            closeWindow = openExternalCommitWindow(mls, keyGroup);
            held = [keyGroup];
          }
          return fn();
        });

        const ack = onMsg('admin', new Uint8Array([1]), keyGroup, true);
        for (let i = 0; i < 20; i++) await Promise.resolve();
        expect(installedWhileOpen).toBe(false);
        expect(mls.processWelcome).not.toHaveBeenCalled();

        held = [];
        closeWindow!();

        expect(await ack).toBe(true);
        expect(mls.processWelcome).toHaveBeenCalledTimes(1);
        expect(installedWhileOpen).toBe(false);
      });

      it('control: an ACCEPTED commit leaves the group joined, and the Welcome is redundant', async () => {
        const { mls, onMsg } = keyGroupDeps({ distributionWorkspaceId: 'ws-1' });
        mls.getLocalGroups = vi.fn(() => [keyGroup]);
        mls.isGroupActive = vi.fn().mockResolvedValue(true);
        const closeWindow = openExternalCommitWindow(mls, keyGroup);

        const ack = onMsg('admin', new Uint8Array([1]), keyGroup, true);
        closeWindow();

        expect(await ack).toBe(true);
        expect(mls.processWelcome).not.toHaveBeenCalled();
      });
    });

    it('ACKs a Welcome that fails to install, asking for no recovery - the own load is the door', async () => {
      const { deps, mls, onMsg } = keyGroupDeps({ distributionWorkspaceId: 'ws-1' });
      mls.processWelcome = vi.fn().mockRejectedValue(new Error('NoMatchingKeyPackage'));

      expect(await onMsg('admin', new Uint8Array([1]), keyGroup, true)).toBe(true);
      expect(mls.updateInvitationStatus).not.toHaveBeenCalled();
      expect(mls.sendWelcomeRequest).not.toHaveBeenCalled();
      expect(deps.conversations.has(keyGroup)).toBe(false);
    });

    /**
     * A RESTART RE-DELIVERS THE WELCOME AFTER THE STARTUP WALK REGISTERED THE GROUP, and the server
     * row may then be unreadable. The row's test alone sent it down the conversation path, whose
     * held-without-row branch writes an id placeholder row and announces it.
     */
    it('an unreadable server row still routes a group this session names as a key group', async () => {
      const deps = baseDeps({ conversations: createTestConversations([]) });
      const mls = deps.mlsService as any;
      mls.getGroupMeta = vi.fn().mockResolvedValue(null);
      mls.isDistributionGroup = vi.fn((g: string) => g === keyGroup);
      mls.getLocalGroups = vi.fn().mockReturnValue([keyGroup]);
      mls.isGroupActive = vi.fn().mockResolvedValue(true);
      mls.noteDistributionGroup = vi.fn();
      mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;

      expect(await onMsg('admin', new Uint8Array([1]), keyGroup, true, undefined)).toBe(true);

      expect(deps.conversations.has(keyGroup)).toBe(false);
      expect(deps.saveConversation).not.toHaveBeenCalled();
      expect(mls.notifyConversationAvailable).not.toHaveBeenCalled();
      // The session's own registration is kept: an unreadable row names no scope to replace it with.
      expect(mls.registerDistributionGroup).not.toHaveBeenCalled();
      expect(mls.noteDistributionGroup).not.toHaveBeenCalled();
      expect(mls.updateInvitationStatus).toHaveBeenCalledWith(
        'dev-x',
        'user-a',
        keyGroup,
        'active'
      );
    });

    it('a FAILED row read (getGroupMeta throws) is logged and routes like an unreadable row', async () => {
      const deps = baseDeps({ conversations: createTestConversations([]) });
      const mls = deps.mlsService as any;
      mls.getGroupMeta = vi.fn().mockRejectedValue(new Error('network down'));
      mls.isDistributionGroup = vi.fn((g: string) => g === keyGroup);
      mls.getLocalGroups = vi.fn().mockReturnValue([keyGroup]);
      mls.isGroupActive = vi.fn().mockResolvedValue(true);
      mls.noteDistributionGroup = vi.fn();
      mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;

      expect(await onMsg('admin', new Uint8Array([1]), keyGroup, true, undefined)).toBe(true);

      expect(deps.conversations.has(keyGroup)).toBe(false);
      expect((deps.log as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))).toEqual(
        expect.arrayContaining([
          expect.stringContaining('group row unreadable (Error: network down)'),
        ])
      );
    });

    it('a readable conversation row outranks what this session remembers', async () => {
      const deps = baseDeps({ conversations: createTestConversations([]) });
      const mls = deps.mlsService as any;
      mls.getGroupMeta = vi
        .fn()
        .mockResolvedValue({ groupId: keyGroup, name: 'Equipe', isGroup: true });
      mls.isDistributionGroup = vi.fn().mockReturnValue(true);
      mls.getLocalGroups = vi.fn().mockReturnValue([keyGroup]);
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0] as (...a: unknown[]) => Promise<boolean>;

      await onMsg('peer', new Uint8Array([1]), keyGroup, true, undefined);

      // A row is written; a group's label is its id, never the server's name (sealed names, slice C).
      expect(deps.conversations.get(keyGroup)).toMatchObject({
        name: keyGroup,
        conversationType: 'group',
      });
    });
  });

  it('Welcome for a HELD but EVICTED group → re-admission: forget the old state, process it', async () => {
    // HELD IS NOT THE SAME AS USABLE, and the guard above used to ask only the easier question. An
    // evicted group stays in the WASM store, so every Welcome re-admitting this device was dropped
    // as a redelivery and the device stayed out for good. This is reached by ANY legitimate
    // kick-and-re-add - precisely the outcome the duplicate-leaf repair is designed to produce - so
    // it outlives the GRP-4 race that exposed it. The old state is forgotten first: the new Welcome
    // must install on nothing, and the evicted state can neither read nor send anything anyway.
    const onGroupReady = vi.fn();
    const deps = baseDeps({ onGroupReady });
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.isGroupActive = vi.fn().mockResolvedValue(false);
    mls.processWelcome = vi.fn().mockResolvedValue(groupId);
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;

    const ok = await onMsg('peer', new Uint8Array([1]), groupId, true, undefined);

    expect(ok).toBe(true);
    expect(mls.forgetGroup).toHaveBeenCalledWith(groupId, 0);
    expect(mls.processWelcome).toHaveBeenCalled();
    // The re-admission's Welcome is what resumes the messages held while the row awaited it.
    expect(onGroupReady).toHaveBeenCalledWith(groupId);
  });

  it('Welcome after the ANNOUNCEMENT path → the notice is withdrawn although no state is held', async () => {
    // THE ONE PATH THAT ALWAYS POSTS THE NOTICE WAS THE ONE PATH THAT COULD NEVER WITHDRAW IT.
    // `memberRemoved` naming this device calls `dropGroupState` and THEN `recordEviction`
    // (systemMessageHandler.ts), so by the time the re-admission Welcome arrives
    // `holdsGroupState` is false. The retraction used to hang off `readmittedAfterEviction`,
    // which is `heldLocally && !isGroupActive` - false here for the first half. The removal
    // that the remover immediately undoes therefore left a permanent, undismissable
    // "you were removed from this group" above a conversation that works perfectly.
    // Reported from a real client, 2026-09-22.
    //
    // THE WELCOME IS THE PROOF, and it is the same proof whether or not the old state survived,
    // so the withdrawal belongs on the install and not on one of the two ways of reaching it.
    const notice = m.chat_system_removed_from_group();
    const deps = baseDeps();
    deps.conversations.set(groupId, {
      ...deps.conversations.get(groupId)!,
      lifecycle: 'removed',
      messages: [
        { id: 'm1', isSystem: false, content: 'before' },
        { id: 'm2', isSystem: true, content: notice },
      ],
    } as any);
    const mls = deps.mlsService as any;
    // The announcement already forgot it: nothing is held.
    mls.getLocalGroups = vi.fn().mockReturnValue([]);
    mls.processWelcome = vi.fn().mockResolvedValue(groupId);
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;

    const ok = await onMsg('peer', new Uint8Array([1]), groupId, true, undefined);

    expect(ok).toBe(true);
    expect(mls.processWelcome).toHaveBeenCalled();
    expect(deps.conversations.get(groupId)!.messages.map((x) => x.id)).toEqual(['m1']);
  });

  it('withdraws nothing when the Welcome FAILS to install', async () => {
    // The retraction used to run before `processWelcome`, so a Welcome that then failed took the
    // notice with it and left the user evicted in silence. The proof is the install, not the frame.
    const notice = m.chat_system_removed_from_group();
    const deps = baseDeps();
    deps.conversations.set(groupId, {
      ...deps.conversations.get(groupId)!,
      lifecycle: 'removed',
      messages: [{ id: 'm2', isSystem: true, content: notice }],
    } as any);
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([]);
    mls.processWelcome = vi.fn().mockRejectedValue(new Error('NoMatchingKeyPackage'));
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;

    await onMsg('peer', new Uint8Array([1]), groupId, true, undefined);

    expect(deps.conversations.get(groupId)!.messages.map((x) => x.id)).toEqual(['m2']);
  });

  it('Welcome for a held group whose membership cannot be READ → stays idempotent', async () => {
    // The third answer again: `null` is not an eviction. Treating an unreadable membership as one
    // would forget a group this device is still a member of and hand a redelivered Welcome a
    // KeyPackage that was consumed at the original join - turning a free no-op into a real loss.
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.isGroupActive = vi.fn().mockRejectedValue(new Error('store unreadable'));
    mls.processWelcome = vi.fn().mockResolvedValue(groupId);
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array
    ) => Promise<boolean>;

    const ok = await onMsg('peer', new Uint8Array([1]), groupId, true, undefined);

    expect(ok).toBe(true);
    expect(mls.forgetGroup).not.toHaveBeenCalled();
    expect(mls.processWelcome).not.toHaveBeenCalled();
  });

  /**
   * A FRAME HELD FOR ITS WELCOME KEEPS ITS DELIVERY. The inviter's addressed history answer can
   * reach a joining device before the Welcome it rides behind; replayed without its delivery it
   * read as a broadcast, skipping the ask check of an addressed answer, and its sending device was
   * not compared with the credential.
   */
  describe('a frame buffered before its Welcome is replayed with the delivery it arrived with', () => {
    const addressed = { addressed: true, senderDeviceId: 'peer-phone', channel: 'live' };

    async function bufferThenWelcome(appMsg: unknown) {
      const deps = baseDeps({ batchAddMessages: vi.fn().mockResolvedValue(undefined) });
      const mls = deps.mlsService as any;
      mls.getLocalGroups = vi.fn().mockReturnValue([]);
      mls.processWelcome = vi.fn().mockResolvedValue(undefined);
      mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
      mls.processIncomingMessage = vi
        .fn()
        .mockResolvedValue({ plaintext: new Uint8Array([7]), author: 'unsigned' });
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0];
      const frame = new Uint8Array([5, 5]);
      expect(await onMsg('peer', frame, groupId, false, undefined, false, addressed)).toBe(false);
      vi.mocked(codec.decodeAppMessage).mockReturnValue(appMsg as any);
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      restores.push(() => {
        error.mockRestore();
        vi.mocked(codec.decodeAppMessage).mockImplementation(
          () => ({ text: { body: 'hello-from-proto' }, messageId: 'mid-1' }) as any
        );
      });
      await onMsg('peer', new Uint8Array([1]), groupId, true, undefined, false);
      return { deps, mls, frame, error };
    }

    it('checks an addressed history answer against the asks this device holds, from the device it came from', async () => {
      // A system frame renders no envelope; the suite's mock renders one for every frame.
      vi.mocked(messageUtils.appMsgToEnvelope).mockReturnValueOnce(null);
      const { mls, frame, error } = await bufferThenWelcome({
        system: {
          event: 'history_bundle',
          data: JSON.stringify({ to: 'someone:else', messages: [] }),
        },
        messageId: 'mid-b',
      });

      expect(mls.processIncomingMessage).toHaveBeenCalledWith(groupId, frame, {
        userId: 'peer',
        deviceId: 'peer-phone',
        path: 'welcome-replay',
      });
      expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
        '[HISTORY_ADDRESSED] REFUSED an addressed history_bundle'
      );
    });

    it('a buffered commit replayed after the Welcome moves the tree generation AFTER the Welcome (round 6)', async () => {
      const before = treeGenerationOf(groupId);
      await bufferThenWelcome({ text: { body: 'x' }, messageId: 'mid-g' });
      // One bump for the Welcome, one for the buffered frame replayed on top of it.
      expect(treeGenerationOf(groupId) - before).toBe(2);
    });

    it('refuses an addressed frame that is not a history answer, as the live path does', async () => {
      const { deps, error } = await bufferThenWelcome({
        text: { body: 'only you see this' },
        messageId: 'mid-t',
      });

      expect((deps as any).batchAddMessages).not.toHaveBeenCalled();
      expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
        '[HISTORY_ADDRESSED] REFUSED an addressed'
      );
    });
  });

  it('commit for unknown group → buffered + recovery seam fired immediately', async () => {
    const unknownGroupId = 'aaaaaaaa-0000-4000-8000-000000000001';
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    // Groupe absent du WASM local
    mls.getLocalGroups = vi.fn().mockReturnValue([]);
    const { requestReAdd } = await import('$lib/utils/chat/recovery');
    vi.mocked(requestReAdd).mockClear();
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;
    const result = await onMsg('peer', new Uint8Array([1]), unknownGroupId, false, undefined, true);
    // false → message kept in server queue (pending buffer)
    expect(result).toBe(false);
    // The single recovery seam is fired at once (no 10 s timer); it sends the welcome_request and
    // marks the group not-ready for the SYNC_WATCHDOG cadence.
    expect(vi.mocked(requestReAdd)).toHaveBeenCalledWith(unknownGroupId, expect.anything());
  });

  /**
   * A FRAME FOR A GROUP THIS DEVICE KNOWS IS GONE IS ANSWERED, NOT RECOVERED.
   *
   * `requestReAdd` already returns immediately for a `removed` conversation, but `startRecovery`
   * is `void`-ed - so before that seam had even read the map, the handler had buffered the frame,
   * logged that a welcome_request was sent, and returned `false`, which keeps the frame in the
   * SERVER queue with nothing that will ever take it out: the group is deleted, no Welcome is
   * coming, and the row is redelivered on every reconnect for ever.
   *
   * Measured on DEL-6, 2026-09-05, on the peer that had just been told the group was deleted. The
   * campaign's classifier holds `[PIPELINE] Recovery attempt finished` as a REGRESSION SENTINEL
   * for GRP-3/GRP-8 - a device asking to rejoin what it is legitimately no longer in - and that
   * is what surfaced it.
   */
  it('frame for a RETIRED group -> acknowledged and dropped, with no recovery at all', async () => {
    const deadGroupId = 'cccccccc-0000-4000-8000-000000000001';
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([]);
    // The durable fact, in the map, exactly as a peer's deletion leaves it.
    (deps.conversations as any).set(deadGroupId, {
      ...emptyConversation(deadGroupId, { lifecycle: 'removed' }),
    });
    const { requestReAdd } = await import('$lib/utils/chat/recovery');
    vi.mocked(requestReAdd).mockClear();
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;

    const result = await onMsg('peer', new Uint8Array([1]), deadGroupId, false, undefined, true);

    // `true` = ACKed, so the row leaves the server queue instead of being redelivered for ever.
    expect(result).toBe(true);
    expect(vi.mocked(requestReAdd)).not.toHaveBeenCalled();
  });
  it('second frame for the same unknown group → no duplicate recovery (buffer dedup)', async () => {
    const unknownGroupId = 'bbbbbbbb-0000-4000-8000-000000000001';
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([]);
    const { requestReAdd } = await import('$lib/utils/chat/recovery');
    vi.mocked(requestReAdd).mockClear();
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;
    await onMsg('peer', new Uint8Array([1]), unknownGroupId, false, undefined, true);
    await onMsg('peer', new Uint8Array([2]), unknownGroupId, false, undefined, true);

    // Recovery is fired once on the first frame; the second frame only appends to the buffer.
    expect(vi.mocked(requestReAdd)).toHaveBeenCalledTimes(1);
  });

  it('known group, decryption fails → requestReAdd + ACK', async () => {
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    mls.processIncomingMessage = vi.fn().mockRejectedValue(new Error('WrongEpoch'));
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;
    const ok = await onMsg('peer', new Uint8Array([1]), groupId, false, undefined, false);
    expect(ok).toBe(true);
    const { requestReAdd } = await import('$lib/utils/chat/recovery');
    expect(vi.mocked(requestReAdd)).toHaveBeenCalledWith(groupId, expect.anything());
  });

  it('names the sender in the ONE canonical user id - ASCII letters folded, nothing else', async () => {
    // leafIdentity.ts `canonicalUserId`, as the replay and MLS read it: 'Élise' keeps its 'É'.
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.processIncomingMessage = vi
      .fn()
      .mockResolvedValue({ plaintext: new Uint8Array([9, 9]), author: 'unsigned' });
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;
    await onMsg('ÉLISE', new Uint8Array([1]), groupId, false, undefined, false);
    expect(deps.addMessageToChat).toHaveBeenCalledWith(
      'Élise',
      expect.anything(),
      groupId,
      expect.anything()
    );
  });

  it('delivers decrypted app text for known group (non-welcome)', async () => {
    vi.mocked(codec.decodeAppMessage).mockReturnValueOnce({
      text: { body: 'hello-dm' },
      messageId: 'mid-dm',
    } as any);
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.processIncomingMessage = vi
      .fn()
      .mockResolvedValue({ plaintext: new Uint8Array([9, 9]), author: 'unsigned' });
    // The group must be in getLocalGroups() to be processed (WASM = source of truth).
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;
    const ok = await onMsg('peer', new Uint8Array([1]), groupId, false, undefined, false);
    expect(ok).toBe(true);
    expect(mls.processIncomingMessage).toHaveBeenCalledWith(groupId, expect.any(Uint8Array), {
      userId: 'peer',
      deviceId: undefined,
      path: 'live',
    });
    expect(deps.addMessageToChat).toHaveBeenCalledWith(
      'peer',
      'rendered',
      groupId,
      expect.objectContaining({})
    );
  });

  /**
   * ONLY MLS-CORE'S VERDICT KEEPS A PROOF. A group field (wire types 3 and 4) ahead of a field 14:
   * mls-core reads no group, finds no trailer and answers `unsigned`, while protobufjs skips the
   * group and would find one. Recorded, it would be relayed in this device's bundles as proven.
   */
  describe('the author proof of a live frame is kept on the verdict alone', () => {
    const body = new Uint8Array([0x0a, 0x02, 0x0a, 0x00]);
    const proof = new Uint8Array([0x08, 0x01, 0x12, 0x03, 0x61, 0x3a, 0x62, 0x1a, 0x01, 0x00]);
    const plaintext = new Uint8Array([...body, 0x7b, 0x7c, 0x72, proof.length, ...proof]);

    async function deliver(author: 'unsigned' | 'verified') {
      const deps = baseDeps();
      const mls = deps.mlsService as any;
      mls.processIncomingMessage = vi.fn().mockResolvedValue({ plaintext, author });
      mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0];
      // A frame of its own per case: the same bytes twice would be dropped as already processed.
      const frame = new Uint8Array([author === 'verified' ? 0x51 : 0x52, 0x2a]);
      await onMsg('peer', frame, groupId, false, undefined, false);
      return vi.mocked(deps.addMessageToChat).mock.calls[0][3] as Record<string, unknown>;
    }

    it('records nothing for a frame mls-core called unsigned, whatever its bytes end with', async () => {
      expect((await deliver('unsigned')).authorship).toBeUndefined();
    });

    it('records the proof mls-core verified', async () => {
      expect((await deliver('verified')).authorship).toEqual(
        expect.objectContaining({ group: groupId })
      );
    });
  });

  /**
   * HOW A FRAME ARRIVED IS SAID WHERE IT IS KNOWN (`AddMessageToChatOptions.catchUp`): a frame that
   * was not handed over live is a catch-up's and must raise no per-message tone or notification.
   */
  describe('a frame that was not live is marked as a catch-up', () => {
    const body = new Uint8Array([0x0a, 0x02, 0x0a, 0x00]);

    async function optionsFor(meta: unknown, salt: number) {
      const deps = baseDeps();
      const mls = deps.mlsService as any;
      mls.processIncomingMessage = vi
        .fn()
        .mockResolvedValue({ plaintext: body, author: 'unsigned' });
      mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0];
      await onMsg('peer', new Uint8Array([0x61, salt]), groupId, false, undefined, false, meta);
      return vi.mocked(deps.addMessageToChat).mock.calls[0][3] as Record<string, unknown>;
    }

    it('marks a pulled row', async () => {
      expect((await optionsFor({ channel: 'pull', queuedMessageId: 'q1' }, 1)).catchUp).toBe(true);
    });

    it('marks a live frame that overtook the mailbox listing', async () => {
      expect(
        (await optionsFor({ channel: 'live', aheadOfMailbox: true, queuedMessageId: 'q2' }, 2))
          .catchUp
      ).toBe(true);
    });

    it('leaves a live frame unmarked, so it still sounds', async () => {
      expect(
        (await optionsFor({ channel: 'live', queuedMessageId: 'q3' }, 3)).catchUp
      ).toBeUndefined();
    });
  });

  /**
   * A PIN CHANGE MOVES THE KEY UNDER A HANDLER THAT LIVES ON. The handler is set up once per login
   * and nothing rebuilds it; `performPinChange` re-seals the store and calls `setDeviceKey`. It used
   * to capture the key as a value, so every message written after the change was sealed under the
   * key the store had just been migrated off - unreadable at the next launch. The deps carry a
   * getter now, and these pin that every write reads it at the write.
   */
  describe('the device key is read at each write, never captured at setup', () => {
    it('seals a reaction arriving after the key changed under the NEW key', async () => {
      let currentKey = 'key-before-pin-change';
      const mergeMessages = vi.fn(
        async (_c: string, ids: string[], merge: (row: any) => any, _key: string) =>
          merge(target) ? new Set(ids) : new Set()
      );
      const target = { id: 'm-target', senderId: 'user-a', content: 'hi' } as any;
      const conversations = createTestConversations([
        [groupId, emptyConversation(groupId, { messages: [target] })],
      ]);
      const deps = baseDeps({
        conversations,
        // Shown AND stored: a reaction is written at rest only to a row that stands there.
        storage: {
          mergeMessages,
          getMessagesByIds: vi.fn(async () => ({
            rows: new Map([['m-target', target]]),
            unreadable: new Set(),
          })),
        },
        deviceKey: () => currentKey,
      });
      const mls = deps.mlsService as any;
      mls.processIncomingMessage = vi
        .fn()
        .mockResolvedValue({ plaintext: new Uint8Array([7]), author: 'unsigned' });
      mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0];

      // The PIN change happens AFTER setup, exactly as it does in a session.
      currentKey = 'key-after-pin-change';
      vi.mocked(codec.decodeAppMessage).mockReturnValueOnce({
        reaction: { messageId: 'm-target', emoji: '+1', at: 1, removed: false },
        messageId: 'mid-r',
      } as any);
      const ok = await onMsg('peer', new Uint8Array([1]), groupId, false, undefined, false);

      expect(ok).toBe(true);
      expect(mergeMessages).toHaveBeenCalledTimes(1);
      expect(mergeMessages.mock.calls[0][3]).toBe('key-after-pin-change');
    });

    it('republishes key material under the NEW key after a PIN change', async () => {
      let currentKey = 'key-before-pin-change';
      // Unique groupId: the NoMatchingKeyPackage failure counter is module-level.
      const gid = 'a5555555-1111-4111-8111-111111111111';
      const deps = baseDeps({
        conversations: createTestConversations([
          [gid, emptyConversation(gid, { lifecycle: 'pending' })],
        ]),
        deviceKey: () => currentKey,
      });
      const mls = deps.mlsService as any;
      mls.processWelcome = vi.fn().mockRejectedValue(new Error('NoMatchingKeyPackage'));
      mls.getDeviceId = vi.fn().mockReturnValue('dev-x');
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0];

      currentKey = 'key-after-pin-change';
      await onMsg('peer', new Uint8Array([1]), gid, true, undefined);

      expect(mls.republishKeyMaterial).toHaveBeenCalledWith('key-after-pin-change');
      expect(mls.republishKeyMaterial).not.toHaveBeenCalledWith('key-before-pin-change');
    });
  });

  /**
   * THE FRAME TRIGGER OF A REACTION NOTIFICATION (review of #3792): every applied reaction frame is
   * handed to `onInboundReaction` with what `applyReactionFrame` established - whether it changed
   * anything, whose message it landed on (the shown row, else the STORED row) - and whether it came
   * live (`isLiveDelivery`). The decision is the caller's; these pin what it is told.
   */
  describe('a reaction frame is handed to onInboundReaction', () => {
    const REACTION = { messageId: 'm-mine', emoji: '+1', at: 1_700_000_000_123, removed: false };

    async function deliver(
      opts: {
        shown: boolean;
        meta?: Record<string, unknown>;
        stored?: unknown;
        storeThrows?: boolean;
        stated?: string;
      },
      frames = 1
    ) {
      const mine = { id: 'm-mine', senderId: 'user-a', content: 'hi' } as any;
      const onInboundReaction = vi.fn();
      const deps = baseDeps({
        conversations: createTestConversations([
          [groupId, emptyConversation(groupId, { messages: opts.shown ? [mine] : [] })],
        ]),
        storage: {
          mergeMessages: vi.fn(async (_c: string, ids: string[]) => new Set(ids)),
          getMessagesByIds: vi.fn(async () => {
            if (opts.storeThrows) throw new Error('store closed');
            return {
              rows: new Map(opts.stored ? [['m-mine', opts.stored]] : []),
              unreadable: new Set(),
            };
          }),
        },
        onInboundReaction,
      });
      const mls = deps.mlsService as any;
      mls.processIncomingMessage = vi
        .fn()
        .mockResolvedValue({ plaintext: new Uint8Array([7]), author: 'unsigned' });
      mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
      setupMessageHandler(deps as any);
      const onMsg = mls.onMessage.mock.calls[0][0];
      for (let i = 0; i < frames; i++) {
        vi.mocked(codec.decodeAppMessage).mockReturnValueOnce({
          reaction: opts.stated ? { ...REACTION, targetAuthorId: opts.stated } : REACTION,
          messageId: `mid-r-${i}`,
        } as any);
        await onMsg('Peer', new Uint8Array([1]), groupId, false, undefined, false, opts.meta);
      }
      return onInboundReaction;
    }

    it('tells a LIVE fresh reaction to my shown message, with its author and its own instant', async () => {
      const seen = await deliver({ shown: true, meta: { channel: 'live' } });
      expect(seen).toHaveBeenCalledTimes(1);
      expect(seen).toHaveBeenCalledWith({
        conversationKey: groupId,
        messageId: 'm-mine',
        reactorId: 'peer',
        emoji: '+1',
        at: 1_700_000_000_123,
        removed: false,
        changed: true,
        parked: false,
        messageAuthorId: 'user-a',
        authorLookupFailed: false,
        live: true,
      });
    });

    it('says a reaction parked for its absent message is PARKED, not a replay', async () => {
      const seen = await deliver({ shown: false, meta: { channel: 'live' }, stated: 'user-a' });
      expect(seen.mock.calls[0][0]).toMatchObject({ changed: false, parked: true });
    });

    it('names the author the frame STATES when this device holds no copy of the message', async () => {
      const seen = await deliver({ shown: false, meta: { channel: 'live' }, stated: 'user-a' });
      expect(seen.mock.calls[0][0]).toMatchObject({
        messageAuthorId: 'user-a',
        authorLookupFailed: false,
      });
    });

    it('prefers the row it holds over the stated author', async () => {
      const seen = await deliver({
        shown: true,
        meta: { channel: 'live' },
        stated: 'someone-else',
      });
      expect(seen.mock.calls[0][0].messageAuthorId).toBe('user-a');
    });

    it('says the store FAILED, so a null author is a real unknown', async () => {
      const seen = await deliver({ shown: false, meta: { channel: 'live' }, storeThrows: true });
      expect(seen.mock.calls[0][0]).toMatchObject({
        messageAuthorId: null,
        authorLookupFailed: true,
      });
    });

    it('names the author from the STORED row when the message is not in memory', async () => {
      const seen = await deliver({
        shown: false,
        meta: { channel: 'live' },
        stored: { id: 'm-mine', senderId: 'user-a', content: 'hi', reactions: [] },
      });
      expect(seen.mock.calls[0][0]).toMatchObject({ changed: true, messageAuthorId: 'user-a' });
    });

    it('names nobody, and changes nothing, for a message held neither shown nor stored', async () => {
      const seen = await deliver({ shown: false, meta: { channel: 'live' } });
      expect(seen.mock.calls[0][0]).toMatchObject({
        changed: false,
        messageAuthorId: null,
        authorLookupFailed: false,
      });
    });

    it('says a replay changed nothing', async () => {
      const seen = await deliver({ shown: true, meta: { channel: 'live' } }, 2);
      expect(seen.mock.calls.map((c) => c[0].changed)).toEqual([true, false]);
    });

    it.each([
      ['a pulled row', { channel: 'pull' }],
      ['a frame ahead of an unlisted mailbox', { channel: 'live', aheadOfMailbox: true }],
      ['a frame with no delivery facts', undefined],
    ])('marks %s as not live', async (_, meta) => {
      const seen = await deliver({ shown: true, meta });
      expect(seen.mock.calls[0][0].live).toBe(false);
    });
  });

  /**
   * AN UNDECODABLE PAYLOAD IS ACKNOWLEDGED, AND THAT IS THE ONLY DISPOSITION THAT TERMINATES.
   *
   * `false` from this handler keeps the row in `queued_message` so it is replayed once the group or
   * the conversation is back - right for a frame that is merely EARLY. Bytes the decoder refuses are
   * not early: they will be refused on the hundredth delivery exactly as on the first, so withholding
   * the ACK would re-fetch the same row on every reconnect for the ninety days of the retention
   * window, and the retention sweep would be the only thing that ever ended it.
   *
   * It returns `true`. Nothing asserted that until now, which is the gap worth closing rather than
   * the behaviour: the difference between the two dispositions is one `return`, and a future edit
   * moving it would produce a permanent redelivery loop whose only symptom is a backlog that never
   * shrinks - indistinguishable, from the server, from a device that simply has nothing to do.
   */
  it('ACKS an undecodable payload rather than leaving it to be re-fetched for ninety days', async () => {
    vi.mocked(codec.decodeAppMessage).mockReturnValueOnce(null);
    const deps = baseDeps();
    const mls = deps.mlsService as any;
    mls.processIncomingMessage = vi
      .fn()
      .mockResolvedValue({ plaintext: new Uint8Array([9, 9]), author: 'unsigned' });
    mls.getLocalGroups = vi.fn().mockReturnValue([groupId]);
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;

    const ok = await onMsg('peer', new Uint8Array([1]), groupId, false, undefined, false);

    // ACKed, and nothing rendered: the frame is dropped on purpose, because no redelivery of the
    // same bytes could ever produce a message.
    expect(ok).toBe(true);
    expect(deps.addMessageToChat).not.toHaveBeenCalled();
  });

  it('epoch gap web (WASM) with the commits pruned → forget + requestReAdd AT ONCE', async () => {
    // `belowFloor` is a PROOF that no later attempt can succeed, so the 30 s wait this test used to
    // assert bought nothing: a frozen outbox, one wasted round trip per arriving frame, and every
    // one of those frames ACKed and dropped meanwhile. That is how twelve messages were lost on
    // prod on 2026-09-02 (DM `7da231f8`). The clock still governs a rung-1 attempt that merely
    // FAILED - the case below this one.
    vi.useFakeTimers();
    const gid = 'c4444444-4444-4444-8444-444444444444';
    const deps = baseDeps({
      conversations: createTestConversations([
        [gid, emptyConversation(gid, { lifecycle: 'active' })],
      ]),
    });
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([gid]);
    mls.processIncomingMessage = vi
      .fn()
      .mockRejectedValue(new Error('Process error: epoch gap [msg_epoch=13, group_epoch=7]'));
    mls.forgetGroup = vi.fn();
    // Rung-1 replay cannot help here: the missing commits were pruned (belowFloor) -> rung-2.
    mls.fetchCommitsSince = vi
      .fn()
      .mockResolvedValue({ commits: [], activeEpoch: 20, belowFloor: true });
    const { requestReAdd } = await import('$lib/utils/chat/recovery');
    vi.mocked(requestReAdd).mockClear();
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;

    const ok1 = await onMsg('peer', new Uint8Array([1]), gid, false, undefined, false);

    // No clock was advanced between the frame and these assertions.
    expect(ok1).toBe(true);
    expect(mls.forgetGroup).toHaveBeenCalledWith(gid, 0);
    expect(vi.mocked(requestReAdd)).toHaveBeenCalledWith(gid, expect.anything());
    vi.useRealTimers();
  });

  it('an epoch gap whose replay merely FAILED still waits out the threshold', async () => {
    // The other half of the same decision: nothing here says the commits are unobtainable, only
    // that this attempt did not land. Destroying local state on one bad answer would make every
    // transient failure a full re-Welcome.
    vi.useFakeTimers();
    const gid = 'c7777777-7777-4777-8777-777777777777';
    const deps = baseDeps({
      conversations: createTestConversations([
        [gid, emptyConversation(gid, { lifecycle: 'active' })],
      ]),
    });
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([gid]);
    mls.getEpoch = vi.fn().mockReturnValue(7);
    mls.processIncomingMessage = vi
      .fn()
      .mockRejectedValue(new Error('Process error: epoch gap [msg_epoch=13, group_epoch=7]'));
    mls.forgetGroup = vi.fn();
    // The log covers the range and has no hole: rung 1 is entitled to another go.
    mls.fetchCommitsSince = vi.fn().mockResolvedValue({
      commits: [{ baseEpoch: 7, proto: 'AQID' }],
      activeEpoch: 20,
      belowFloor: false,
    });
    const { requestReAdd } = await import('$lib/utils/chat/recovery');
    vi.mocked(requestReAdd).mockClear();
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;

    const ok1 = await onMsg('peer', new Uint8Array([1]), gid, false, undefined, false);
    expect(ok1).toBe(true);
    expect(mls.forgetGroup).not.toHaveBeenCalled();
    expect(vi.mocked(requestReAdd)).not.toHaveBeenCalled();

    vi.advanceTimersByTime(31_000);
    await onMsg('peer', new Uint8Array([1]), gid, false, undefined, false);
    expect(mls.forgetGroup).toHaveBeenCalledWith(gid, 0);
    expect(vi.mocked(requestReAdd)).toHaveBeenCalledWith(gid, expect.anything());
    vi.useRealTimers();
  });

  it('GAP_QUEUED with the commits pruned → forget + requestReAdd AT ONCE', async () => {
    vi.useFakeTimers();
    const gid = 'b3333333-3333-4333-8333-333333333333';
    const deps = baseDeps({
      conversations: createTestConversations([
        [gid, emptyConversation(gid, { lifecycle: 'active' })],
      ]),
    });
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([gid]);
    mls.processIncomingMessage = vi
      .fn()
      .mockRejectedValue(new Error(`GAP_QUEUED:${gid}:msg_epoch=4:group_epoch=2`));
    mls.forgetGroup = vi.fn();
    // Rung-1 replay cannot help here: the missing commits were pruned (belowFloor) -> rung-2.
    mls.fetchCommitsSince = vi
      .fn()
      .mockResolvedValue({ commits: [], activeEpoch: 20, belowFloor: true });
    const { requestReAdd } = await import('$lib/utils/chat/recovery');
    vi.mocked(requestReAdd).mockClear();
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;

    // The native gap arm reaches the same ladder, so it inherits the same proof: forget +
    // welcome_request on the FIRST frame, with no timer advanced.
    const ok1 = await onMsg('peer', new Uint8Array([1]), gid, false, undefined, false);
    expect(ok1).toBe(true);
    expect(mls.forgetGroup).toHaveBeenCalledWith(gid, 0);
    expect(vi.mocked(requestReAdd)).toHaveBeenCalledWith(gid, expect.anything());
    vi.useRealTimers();
  });

  it('a recovery that never settles does not block the message callback', async () => {
    // Measured on the device 2026-08-06: `requestReAdd` never returned, the callback never
    // returned, `isDraining` stayed true and every later inbound message was enqueued and never
    // processed - no error, no line in the log. The callback must answer ACK/no-ACK on its own.
    const gid = 'b5555555-5555-4555-8555-555555555555';
    const deps = baseDeps({
      conversations: createTestConversations([
        [gid, emptyConversation(gid, { lifecycle: 'active' })],
      ]),
    });
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([gid]);
    mls.processIncomingMessage = vi
      .fn()
      .mockRejectedValue(new Error('SecretTreeError(TooDistantInTheFuture)'));
    mls.forgetGroup = vi.fn();
    const { requestReAdd } = await import('$lib/utils/chat/recovery');
    vi.mocked(requestReAdd).mockClear();
    vi.mocked(requestReAdd).mockReturnValue(new Promise<void>(() => {}));
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;

    // Awaited bare: a handler that blocked would hang here and fail on the test timeout, which is a
    // failure mode, not a duration the assertion depends on.
    const verdict = await onMsg('peer', new Uint8Array([1]), gid, false, undefined, false);

    expect(verdict).toBe(true);
    expect(vi.mocked(requestReAdd)).toHaveBeenCalled();
    vi.mocked(requestReAdd).mockResolvedValue(undefined);
  });

  it('a generation too far ahead escalates at once instead of waiting on a replay that cannot help', async () => {
    const gid = 'b4444444-4444-4444-8444-444444444444';
    const deps = baseDeps({
      conversations: createTestConversations([
        [gid, emptyConversation(gid, { lifecycle: 'active' })],
      ]),
    });
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([gid]);
    // The native wrapper: `GAP_QUEUED` on the outside, the real cause inside. Same epoch on both
    // sides, so no commit exists to replay - the old code applied 0, called that healed, and ACKed.
    mls.processIncomingMessage = vi
      .fn()
      .mockRejectedValue(
        new Error(
          `GAP_QUEUED:${gid}:Process error: ValidationError(UnableToDecrypt(SecretTreeError(TooDistantInTheFuture))) [msg_epoch=1, group_epoch=1]`
        )
      );
    mls.forgetGroup = vi.fn();
    mls.fetchCommitsSince = vi.fn();
    const { requestReAdd } = await import('$lib/utils/chat/recovery');
    vi.mocked(requestReAdd).mockClear();
    setupMessageHandler(deps as any);
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;

    // No threshold and no replay: every later frame from this sender fails identically, so waiting
    // 30 s only loses more of them.
    const ok = await onMsg('peer', new Uint8Array([1]), gid, false, undefined, false);
    expect(ok).toBe(true);
    expect(mls.fetchCommitsSince).not.toHaveBeenCalled();
    expect(mls.forgetGroup).toHaveBeenCalledWith(gid, 0);
    expect(vi.mocked(requestReAdd)).toHaveBeenCalledWith(gid, expect.anything());
  });

  it('asks for a checkpoint when a replay applied commits without closing the gap', async () => {
    const gid = 'c5555555-5555-4555-8555-555555555555';
    const deps = baseDeps({
      conversations: createTestConversations([
        [gid, emptyConversation(gid, { lifecycle: 'active' })],
      ]),
    });
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([gid]);
    mls.getEpoch = vi.fn().mockReturnValue(7);
    // The live frame fails with an epoch gap; the replayed commit then applies, but the epoch the
    // stub reports never reaches the server's, so the gap is NOT healed (applied=1, healed=false).
    mls.processIncomingMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error('Process error: epoch gap [msg_epoch=13, group_epoch=7]'))
      .mockResolvedValue(null);
    mls.fetchCommitsSince = vi.fn().mockResolvedValue({
      commits: [{ baseEpoch: 7, proto: 'AQ==' }],
      activeEpoch: 20,
      belowFloor: false,
    });
    setupMessageHandler(deps as any);
    const persistNow = vi.spyOn(activeMlsStatePersister()!, 'persistNow');
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;

    await onMsg('peer', new Uint8Array([1]), gid, false, undefined, false);

    expect(mls.processIncomingMessage).toHaveBeenCalledTimes(2);
    expect(persistNow).toHaveBeenCalled();
  });

  it('counts a frame refused for its sender as a spent generation for the persister', async () => {
    const { SenderMismatchError } = await import('$lib/mls-client/verifiedSender');
    const gid = 'c6666666-6666-4666-8666-666666666666';
    const deps = baseDeps({
      conversations: createTestConversations([
        [gid, emptyConversation(gid, { lifecycle: 'active' })],
      ]),
    });
    const mls = deps.mlsService as any;
    mls.getLocalGroups = vi.fn().mockReturnValue([gid]);
    mls.processIncomingMessage = vi.fn().mockRejectedValue(new SenderMismatchError(gid, 'user'));
    setupMessageHandler(deps as any);
    const note = vi.spyOn(activeMlsStatePersister()!, 'noteReceivedFrame');
    const onMsg = mls.onMessage.mock.calls[0][0] as (
      a: string,
      b: Uint8Array,
      c?: string,
      d?: boolean,
      e?: Uint8Array,
      f?: boolean
    ) => Promise<boolean>;

    expect(await onMsg('mallory', new Uint8Array([1]), gid, false, undefined, false)).toBe(true);

    expect(note).toHaveBeenCalledWith(false);
  });
});
