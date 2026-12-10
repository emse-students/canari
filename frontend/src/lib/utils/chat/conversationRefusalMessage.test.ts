const showToast = vi.hoisted(() => vi.fn());
// The real store, with `showToast` spied: `showErrors` (several sentences, ONE pill) must be judged
// by what the store SHOWS, not by how many times a mock was called.
vi.mock('$lib/stores/toast.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/toast.svelte')>()),
  showToast,
}));
vi.mock('$lib/utils/appSound', () => ({ playErrorSoundForUserAction: vi.fn() }));
// The people an Add left out are named by display name: resolved here from a fixed table. A refusal
// names them from the LOCAL cache only (`getUserDisplayNameSync`), never awaiting the network.
const NAMES: Record<string, string> = { carol: 'Carol', dave: 'Dave' };
const resolveDisplayNames = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/users/displayName', () => ({
  resolveDisplayNames,
  getUserDisplayNameSync: (id: string, fallback: string) => NAMES[id] ?? fallback,
}));
resolveDisplayNames.mockImplementation(async () => (id: string) => NAMES[id] ?? id);

import { FollowerTabCommitError } from '$lib/mls-client/commitSubmission';
import { m } from '$lib/paraglide/messages';
import { dismissToast, toastStore } from '$lib/stores/toast.svelte';
import {
  conversationRefusalMessage,
  reportBulkAdditionOutcome,
  reportBulkAdditionRefusal,
  reportDelegationRefusal,
  reportFollowerTabRefusal,
  reportLostInvitation,
  reportMemberRemovalFailure,
} from './conversationRefusalMessage';
import { MemberRemovalNotCommittedError } from './memberRemovalError';
import { CommitRefusedError } from '$lib/mls-client/CommitRefusedError';
import { delegationCreationRefusal } from './groupCreation';

/**
 * A COMMIT REFUSED IN A FOLLOWER TAB IS SOMETHING THE MEMBER CAN ACT ON, so it reaches them as a
 * sentence - read from the error's TYPE, never its text, and every other failure is left alone.
 */
describe('reportFollowerTabRefusal', () => {
  beforeEach(() => {
    showToast.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('tells the member to use the main tab when a follower tab refused the commit', () => {
    expect(reportFollowerTabRefusal(new FollowerTabCommitError('g-1'))).toBe(true);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_error_follower_tab());
  });

  it('reaches the follower-tab refusal a recorded removal carries as its cause, by type', () => {
    const wrapped = new MemberRemovalNotCommittedError(
      'g-1',
      'user-b',
      'commit-not-landed',
      new FollowerTabCommitError('g-1')
    );
    expect(reportFollowerTabRefusal(wrapped)).toBe(true);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_error_follower_tab());
  });

  it('leaves every other failure to its caller, whatever its text says', () => {
    const lookalike = new Error(new FollowerTabCommitError('g-1').message);
    expect(reportFollowerTabRefusal(lookalike)).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('gives the creation modal the same sentence for the follower-tab refusal', () => {
    expect(conversationRefusalMessage('follower-tab')).toBe(m.chat_error_follower_tab());
  });
});

/**
 * A GESTURE HANDED TO THE MAIN TAB (`tabCommitDelegation.ts`) THAT IT DID NOT ANSWER ITSELF reaches the
 * member by its reason: the main tab closed mid-way (checked before retrying - never run twice), it
 * is locked or signed out, it cannot be asked, or it failed. A creation says it in its modal, through the creation refusals.
 */
describe('reportDelegationRefusal', () => {
  beforeEach(() => {
    showToast.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('says the main tab closed, as a warning', () => {
    reportDelegationRefusal('leader-gone');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_error_main_tab_gone(), 'error');
  });

  it('says the main tab is locked or signed out when it cannot serve', () => {
    reportDelegationRefusal('leader-unavailable');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_error_main_tab_unavailable(), 'error');
  });

  it('says to use the main tab when it cannot be asked', () => {
    reportDelegationRefusal('not-delegable');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_error_follower_tab(), 'error');
  });

  it('says the main tab could not complete it when it failed', () => {
    reportDelegationRefusal('failed');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_error_main_tab_failed(), 'error');
  });

  it('maps every reason to a creation refusal the modal has a sentence for', () => {
    expect(delegationCreationRefusal('leader-gone')).toBe('leader-gone');
    expect(delegationCreationRefusal('leader-unavailable')).toBe('leader-unavailable');
    expect(delegationCreationRefusal('not-delegable')).toBe('follower-tab');
    expect(delegationCreationRefusal('failed')).toBe('creation-failed');
    expect(conversationRefusalMessage('leader-gone')).toBe(m.chat_error_main_tab_gone());
    expect(conversationRefusalMessage('leader-unavailable')).toBe(
      m.chat_error_main_tab_unavailable()
    );
  });
});

/**
 * A REMOVAL THAT DID NOT COMPLETE REACHES THE MEMBER AS ONE OF TWO SENTENCES, read from the TYPE:
 * the person IS out and only the key change is late, or nothing was recorded and they are still in.
 */
describe('reportMemberRemovalFailure', () => {
  beforeEach(() => showToast.mockReset());

  it('says the person is removed and the key change follows, when only the commit is owed', () => {
    const e = new MemberRemovalNotCommittedError(
      'g-1',
      'user-b',
      'commit-not-landed',
      new Error('refused')
    );
    expect(reportMemberRemovalFailure(e)).toBe('recorded');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      m.chat_group_remove_member_keys_pending(),
      'error'
    );
  });

  it('says the removal failed for anything else - a bare commit refusal included', () => {
    expect(reportMemberRemovalFailure(new Error('503'))).toBe('not-removed');
    expect(reportMemberRemovalFailure(new CommitRefusedError('epoch_mismatch', 1, 2))).toBe(
      'not-removed'
    );
    expect(showToast).toHaveBeenCalledWith(m.chat_group_remove_member_failed());
  });
});

/**
 * AN INVITATION THAT ADDED NOBODY IS TOLD, NEVER ONLY LOGGED: a gesture has no durable row, so the
 * member is the one who retries it - a busy add lock and a lost race included (CC-4).
 */
describe('reportBulkAdditionRefusal', () => {
  beforeEach(() => {
    showToast.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('tells the member a busy add lock refused the invitation, so they retry it', () => {
    reportBulkAdditionRefusal('add-lock-busy');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_invite_error_add_lock_busy());
  });

  it('tells the member a lost commit race added nobody', () => {
    reportBulkAdditionRefusal('commit-race-lost');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_invite_error_commit_race_lost());
  });

  it('says an invitation that never started for want of an answer as a WARNING (NET-3)', () => {
    reportBulkAdditionRefusal('unreachable');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_invite_error_unreachable(), 'error');
    expect(m.chat_invite_error_unreachable()).not.toBe(m.chat_invite_error_failed());
  });

  it('says an add-lock request that got NO ANSWER as the same WARNING: nothing is known of another device', () => {
    reportBulkAdditionRefusal('add-lock-unanswered');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_invite_error_unreachable(), 'error');
  });

  it('logs NOTHING: the outcome was logged once where it was decided (TOK-2)', () => {
    const warn = vi.mocked(console.warn);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportBulkAdditionRefusal('failed');
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

/**
 * AN ADD THAT LEFT SOMEONE OUT WHILE ADDING OTHERS NAMES THEM (1.4.1 dev campaign): the gesture
 * reads as a success, so without this the member never learns a person was dropped.
 */
describe('reportBulkAdditionOutcome', () => {
  beforeEach(() => showToast.mockReset());

  it('names every person left out, by display name, in ONE pill (only one is ever shown)', async () => {
    await reportBulkAdditionOutcome({
      kind: 'added',
      addedUsers: ['bob'],
      leftOut: [
        { userId: 'carol', why: 'unchecked' },
        { userId: 'dave', why: 'no-device' },
        { userId: 'erin', why: 'no-key-package' },
      ],
    });
    const shown = toastStore.current;
    expect(shown?.type).toBe('error');
    expect(shown?.message).toContain(m.chat_invite_left_out_unchecked({ names: 'Carol' }));
    expect(shown?.message).toContain(m.chat_invite_left_out_no_device({ names: 'Dave' }));
    expect(shown?.message).toContain(m.chat_invite_left_out_no_key_package({ names: 'erin' }));
    if (shown) dismissToast(shown.id);
    expect(toastStore.current).toBeNull();
  });

  it('says nothing for a full success', async () => {
    await reportBulkAdditionOutcome({ kind: 'added', addedUsers: ['bob'] });
    expect(showToast).not.toHaveBeenCalled();
  });

  it('a refusal is the refusal sentence', async () => {
    await reportBulkAdditionOutcome({ kind: 'not-added', reason: 'add-lock-busy' });
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_invite_error_add_lock_busy());
  });

  // AN INVITATION THAT ADDED NOBODY NAMES WHO IS MISSING (owner, 2026-11-17): a new group's creation
  // reads as a success, so the sentence has to say who did not come in.
  it('a refusal names every person invited, by display name, before its reason', async () => {
    await reportBulkAdditionOutcome({ kind: 'not-added', reason: 'add-lock-busy' }, [
      'carol',
      'dave',
    ]);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      m.chat_invite_not_added({
        names: 'Carol, Dave',
        reason: m.chat_invite_error_add_lock_busy(),
      })
    );
  });

  it('a kept Add still finishing names nobody: it is no refusal', async () => {
    await reportBulkAdditionOutcome({ kind: 'not-added', reason: 'outcome-unknown' }, ['carol']);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_invite_pending_connection(), 'error');
  });

  it('names a refusal from the local cache, without a profile read', async () => {
    resolveDisplayNames.mockClear();
    await reportBulkAdditionOutcome({ kind: 'not-added', reason: 'commit-race-lost' }, ['erin']);
    expect(resolveDisplayNames).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      m.chat_invite_not_added({ names: 'erin', reason: m.chat_invite_error_commit_race_lost() })
    );
  });

  // OWED IS NOT REFUSED: the invitation met another device's add lock and finishes when it ends.
  it("an invitation owed on another device's lock says when it will finish, naming them, as a warning", async () => {
    await reportBulkAdditionOutcome({ kind: 'not-added', reason: 'add-lock-owed' }, [
      'carol',
      'dave',
    ]);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      m.chat_invite_owed_add_lock_named({ names: 'Carol, Dave' }),
      'error'
    );
  });

  it('a refusal said as a warning keeps its level when it names people', async () => {
    await reportBulkAdditionOutcome({ kind: 'not-added', reason: 'unreachable' }, ['dave']);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      m.chat_invite_not_added({ names: 'Dave', reason: m.chat_invite_error_unreachable() }),
      'error'
    );
  });

  it('a re-plan that completed but left someone out names them with the conversation', async () => {
    reportLostInvitation(
      { kind: 'completed', leftOut: [{ userId: 'carol', why: 'unchecked' }] },
      'Team'
    );
    await vi.waitFor(() =>
      expect(showToast).toHaveBeenCalledExactlyOnceWith(
        m.chat_invite_resumed_left_out({ conversation: 'Team', names: 'Carol' }),
        'error'
      )
    );
  });
});

/**
 * AN INVITATION KEPT ACROSS A LOST CONNECTION IS NEVER LOST SILENTLY (OFF-3): the gesture says it
 * will finish, and a re-plan that does not finish says so, naming the conversation the member is no
 * longer looking at.
 */
describe('reportLostInvitation and the kept invitation', () => {
  beforeEach(() => {
    showToast.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('the gesture whose Add got no answer is told it will finish, as a warning', () => {
    reportBulkAdditionRefusal('outcome-unknown');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(m.chat_invite_pending_connection(), 'error');
  });

  it('a person removed meanwhile is named as the reason', () => {
    reportLostInvitation({ kind: 'not-completed', reason: 'removed-meanwhile' }, 'Team');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      m.chat_invite_resumed_removed_meanwhile({ conversation: 'Team' })
    );
  });

  it('every other ending asks the member to invite again', () => {
    reportLostInvitation({ kind: 'not-completed', reason: 'tree-unconfirmed' }, 'Team');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      m.chat_invite_resumed_failed({ conversation: 'Team' })
    );
  });

  it('a GATE refusal (committer_not_member) never asks to invite again - re-inviting cannot work', () => {
    reportLostInvitation({ kind: 'refused', reason: 'committer_not_member' }, 'Team');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      m.chat_invite_resumed_refused({ conversation: 'Team' })
    );
    expect(m.chat_invite_resumed_refused({ conversation: 'Team' })).not.toBe(
      m.chat_invite_resumed_failed({ conversation: 'Team' })
    );
  });

  it('a retired conversation is said as gone', () => {
    reportLostInvitation({ kind: 'conversation-gone' }, 'Team');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      m.chat_invite_resumed_conversation_gone({ conversation: 'Team' })
    );
  });

  it('says nothing when it completed, when its commit is kept again, or while it waits', () => {
    reportLostInvitation({ kind: 'completed' }, 'Team');
    reportLostInvitation({ kind: 'kept' }, 'Team');
    reportLostInvitation({ kind: 'waiting', on: 'add-lock' }, 'Team');
    reportLostInvitation({ kind: 'waiting', on: 'connection' }, 'Team');
    expect(showToast).not.toHaveBeenCalled();
  });
});
