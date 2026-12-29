/**
 * A CREATION THAT FAILS MUST SAY WHICH FAILURE IT WAS, AND THE ANSWER IS A TYPE.
 *
 * `createNewGroup` and `startNewConversation` used to return `void`. Every way they can decline -
 * a duplicate name, a block, an unreachable block check, a peer who has never signed in, and
 * anything thrown - ended in a `log()` line and nothing else, so the creation modal closed on every
 * call. The member was shown an unchanged sidebar and left to work out why, and nothing on screen
 * ever said.
 *
 * This suite pins the discriminators rather than the sentences: the screen maps them in exactly one
 * place (`conversationRefusalMessage`), and a test that asserted prose would be the second reader
 * of that prose - the thing the repo's "never branch on an error MESSAGE" rule exists to prevent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: {
    isMessageCatchupActive: false,
    resetMessageCatchupState: vi.fn(),
  },
}));

vi.mock('$lib/users/blocks', () => ({ isBlockedWith: vi.fn(async () => false) }));

import { isBlockedWith } from '$lib/users/blocks';
import { createNewGroup, startNewConversation, type ConversationRefusal } from './groupCreation';
import { conversationRefusalMessage } from './conversationRefusalMessage';
import { FollowerTabCommitError } from '$lib/mls-client/commitSubmission';
import { CommitRefusedError } from '$lib/mls-client/CommitRefusedError';

/** Deps for the named-group path. Everything succeeds unless a case replaces one mock. */
function groupDeps(conversations = new SvelteMap<string, { name?: string }>()) {
  const local = new Set<string>();
  const mlsService = {
    createRemoteGroup: vi.fn(async () => 'g-new'),
    registerMember: vi.fn(async () => {}),
    createGroup: vi.fn(async (id: string) => {
      local.add(id);
    }),
    fetchUserDevices: vi.fn(async () => []),
    getDeviceId: vi.fn(() => 'dev-1'),
    getLocalGroups: vi.fn(() => Array.from(local)),
    deleteGroupOnServer: vi.fn(async () => {}),
  };
  return {
    mlsService,
    args: {
      mlsService: mlsService as never,
      storage: null,
      userId: 'me',
      deviceKeyB64: 'k',
      historyBaseUrl: 'https://example.invalid',
      conversations,
      selectConversation: vi.fn(),
      saveConversation: vi.fn(async () => {}),
      log: vi.fn(),
    },
  };
}

/** Deps for the direct-conversation path, with a peer that has one device. */
function dmDeps() {
  const local = new Set<string>();
  const mlsService = {
    getUserGroups: vi.fn(async () => []),
    fetchUserDevices: vi.fn(async (uid: string) =>
      uid === 'peer' ? [{ deviceId: 'peer-dev' }] : []
    ),
    getDeviceId: vi.fn(() => 'dev-1'),
    createRemoteGroup: vi.fn(async () => 'g-dm'),
    registerMember: vi.fn(async () => {}),
    createGroup: vi.fn(async (id: string) => {
      local.add(id);
    }),
    getLocalGroups: vi.fn(() => Array.from(local)),
    acquireAddLock: vi.fn(async () => true),
    acquireAddLockAnswer: vi.fn(async () => 'taken'),
    releaseAddLock: vi.fn(async () => {}),
    // The tree the Add reads first (`addDevicesRebuildingOnRace`): nobody invited holds a leaf yet.
    getGroupMemberIdentities: vi.fn(async () => [] as string[]),
    // The Add reads its tree under the MLS lock (`readConfirmedTree`).
    runUnderMlsLock: vi.fn((fn: () => Promise<unknown>) => fn()),
    // The epoch a confirmed reading carries (`readConfirmedTree`).
    getEpoch: vi.fn().mockReturnValue(0),
    addMembersBulk: vi.fn(async () => ({
      addedDeviceIds: ['peer-dev'],
      skipped: [],
      welcome: new Uint8Array([1]),
    })),
    sendWelcome: vi.fn(async () => {}),
    deleteGroupOnServer: vi.fn(async () => {}),
  };
  return {
    local,
    mlsService,
    args: {
      mlsService: mlsService as never,
      storage: null,
      userId: 'me',
      deviceKeyB64: 'k',
      historyBaseUrl: 'https://example.invalid',
      conversations: new SvelteMap<string, { lifecycle?: string }>(),
      selectConversation: vi.fn(),
      saveConversation: vi.fn(async () => {}),
      log: vi.fn(),
    },
  };
}

beforeEach(() => {
  vi.mocked(isBlockedWith).mockResolvedValue(false);
});

describe('createNewGroup names its refusal', () => {
  it('answers `duplicate-group-name` rather than silently doing nothing', async () => {
    const conversations = new SvelteMap<string, { name?: string }>([
      ['g-old', { name: 'Equipe', conversationType: 'group' } as never],
    ]);
    const d = groupDeps(conversations);

    const outcome = await createNewGroup('equipe', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'duplicate-group-name' });
    // Nothing was created: the refusal is the whole of what happened.
    expect(d.mlsService.createRemoteGroup).not.toHaveBeenCalled();
  });

  it('answers `creation-failed` when the group could not be built', async () => {
    const d = groupDeps();
    d.mlsService.registerMember = vi.fn(async () => {
      throw new Error('server said no');
    });

    const outcome = await createNewGroup('Equipe', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'creation-failed' });
    // And the orphan is still cleaned up - answering does not replace the repair.
    expect(d.mlsService.deleteGroupOnServer).toHaveBeenCalledWith('g-new');
  });

  /**
   * A follower tab commits nothing, so the group cannot be completed there: answered by TYPE, as the
   * one refusal the member can act on, instead of the generic failure.
   */
  it('answers `follower-tab` when this tab may not commit the add of its own devices', async () => {
    const d = groupDeps();
    Object.assign(d.mlsService, {
      fetchUserDevices: vi.fn(async () => [{ deviceId: 'dev-2' }]),
      acquireAddLock: vi.fn(async () => true),
      acquireAddLockAnswer: vi.fn(async () => 'taken'),
      releaseAddLock: vi.fn(async () => {}),
      // The tree the Add reads first (`addDevicesRebuildingOnRace`): nobody invited holds a leaf yet.
      getGroupMemberIdentities: vi.fn(async () => [] as string[]),
      // The Add reads its tree under the MLS lock (`readConfirmedTree`).
      runUnderMlsLock: vi.fn((fn: () => Promise<unknown>) => fn()),
      // The epoch a confirmed reading carries (`readConfirmedTree`).
      getEpoch: vi.fn().mockReturnValue(0),
      addMembersBulk: vi.fn(async () => {
        throw new FollowerTabCommitError('g-new');
      }),
    });

    const outcome = await createNewGroup('Equipe', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'follower-tab' });
    expect(d.mlsService.deleteGroupOnServer).toHaveBeenCalledWith('g-new');
  });

  it('answers with the key of the group it created', async () => {
    const d = groupDeps();

    const outcome = await createNewGroup('Equipe', d.args as never);

    expect(outcome).toEqual({ ok: true, key: 'g-new' });
  });
});

describe('startNewConversation names its refusal', () => {
  it('answers `blocked` when a block stands between the two accounts', async () => {
    vi.mocked(isBlockedWith).mockResolvedValue(true);
    const d = dmDeps();

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'blocked' });
    expect(d.mlsService.createRemoteGroup).not.toHaveBeenCalled();
  });

  it('separates "could not ask about blocks" from "blocked"', async () => {
    // A failure to ask is not an answer, and the two must not collapse: one is the member's peer
    // refusing contact, the other is core-service being unreachable for a moment.
    vi.mocked(isBlockedWith).mockRejectedValue(new Error('core-service unreachable'));
    const d = dmDeps();

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'block-check-unavailable' });
    expect(d.mlsService.createRemoteGroup).not.toHaveBeenCalled();
  });

  it('answers `peer-has-no-device` when the peer has never signed in', async () => {
    const d = dmDeps();
    d.mlsService.fetchUserDevices = vi.fn(async () => []);

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'peer-has-no-device' });
    expect(d.mlsService.createRemoteGroup).not.toHaveBeenCalled();
  });

  it('answers `creation-failed` when the local state vanished mid-creation', async () => {
    const d = dmDeps();
    d.mlsService.addMembersBulk = vi.fn(async () => {
      d.local.delete('g-dm');
      return { addedDeviceIds: [], skipped: [], welcome: undefined as never };
    });

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'creation-failed' });
    expect(d.mlsService.deleteGroupOnServer).toHaveBeenCalledWith('g-dm');
  });

  it('answers `follower-tab` when this tab may not commit the add', async () => {
    const d = dmDeps();
    d.mlsService.addMembersBulk = vi.fn(async () => {
      throw new FollowerTabCommitError('g-dm');
    });

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'follower-tab' });
  });

  it('abandons the Add at once when the gate refuses to admit the peer - nothing is staged again', async () => {
    const d = dmDeps();
    d.mlsService.addMembersBulk = vi.fn(async () => {
      throw new CommitRefusedError('admit_refused', 1, 1, null, ['peer']);
    });

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'creation-failed' });
    // A conversation without its peer is never re-staged for the creator alone.
    expect(d.mlsService.addMembersBulk).toHaveBeenCalledTimes(1);
    expect(d.mlsService.sendWelcome).not.toHaveBeenCalled();
    expect(d.mlsService.deleteGroupOnServer).toHaveBeenCalledWith('g-dm');
  });

  /**
   * DECISION 2 of the conversation-kind marker: a creation that meets a peer device whose KeyPackage
   * lacks the capability refuses with a TYPED error and never makes an unmarked group in its place.
   */
  it('answers `peer-needs-update` when a peer device cannot join the marked conversation', async () => {
    const d = dmDeps();
    d.mlsService.addMembersBulk = vi.fn(async () => ({
      addedDeviceIds: [],
      skipped: [{ deviceId: 'peer-dev', reason: 'conversation-kind-unsupported' }],
      welcome: undefined as never,
    })) as never;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'peer-needs-update' });
    // Logged at warning level, nothing delivered, and the group is dropped on both estates.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[ADD][KIND]'));
    expect(d.mlsService.sendWelcome).not.toHaveBeenCalled();
    expect(d.mlsService.deleteGroupOnServer).toHaveBeenCalledWith('g-dm');
    // Exactly one group was created: no unmarked one in its place.
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('does not refuse when only ANOTHER reason skipped the peer device', async () => {
    const d = dmDeps();
    d.mlsService.addMembersBulk = vi.fn(async () => ({
      addedDeviceIds: ['peer-dev'],
      skipped: [{ deviceId: 'my-old-phone', reason: 'conversation-kind-unsupported' }],
      welcome: new Uint8Array([1]),
    })) as never;

    const outcome = await startNewConversation('peer', d.args as never);

    // An OWN device that cannot join is logged by the shared skip report, not a reason to refuse.
    expect(outcome).toEqual({ ok: true, key: 'g-dm' });
  });

  it('answers with the key of the conversation it opened', async () => {
    const d = dmDeps();

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: true, key: 'g-dm' });
  });
});

describe('every refusal has a sentence', () => {
  /**
   * Listed by hand rather than derived: TypeScript already makes the MAPPING total, and this array
   * is the other half - a member added to the type and to the map but left out here fails the
   * length assertion, which is what catches a reason nobody wrote a message for.
   */
  const ALL: ConversationRefusal[] = [
    'duplicate-group-name',
    'blocked',
    'block-check-unavailable',
    'peer-has-no-device',
    'peer-needs-update',
    'follower-tab',
    'creation-failed',
  ];

  it('renders a distinct, non-empty line for each', () => {
    const lines = ALL.map(conversationRefusalMessage);

    expect(lines).toHaveLength(7);
    for (const line of lines) expect(line.trim().length).toBeGreaterThan(0);
    // Two refusals sharing a sentence would tell the member the same thing about different causes.
    expect(new Set(lines).size).toBe(ALL.length);
  });
});
