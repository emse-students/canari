import { m } from '$lib/paraglide/messages';
import type {
  BulkAdditionOutcome,
  BulkAdditionRefusal,
  ConversationRefusal,
  InviteeLeftOut,
  LostInvitationOutcome,
} from '$lib/utils/chat/groupCreation';
import { FollowerTabCommitError } from '$lib/mls-client/commitSubmission';
import { showErrors, showToast } from '$lib/stores/toast.svelte';
import { getUserDisplayNameSync, resolveDisplayNames } from '$lib/utils/users/displayName';
import { MemberRemovalNotCommittedError } from './memberRemovalError';
import type { DelegationRefusal } from './tabCommitDelegation';

/**
 * THE ONE PLACE A REFUSAL BECOMES A SENTENCE, AND THE REASON IT IS A TABLE.
 *
 * `Record<ConversationRefusal, ...>` is total by construction: adding a member to the refusal type
 * fails to compile until this file has a sentence for it. That is the whole point of the file -
 * a `switch` with a default, or a lookup with a fallback, would let a new refusal ship silently as
 * whatever the fallback says, which is the shape of the defect this replaced (every refusal
 * rendered as nothing at all).
 *
 * The values are thunks because Paraglide's compiled messages read the ambient locale when CALLED.
 * Evaluating them into a plain string at module scope would freeze whichever locale happened to be
 * active at import time.
 */
const SENTENCES: Record<ConversationRefusal, () => string> = {
  'duplicate-group-name': () => m.chat_modal_error_duplicate_group(),
  blocked: () => m.chat_modal_error_blocked(),
  'block-check-unavailable': () => m.chat_modal_error_block_check_unavailable(),
  'peer-has-no-device': () => m.chat_modal_error_peer_has_no_device(),
  'peer-needs-update': () => m.chat_modal_error_peer_needs_update(),
  'follower-tab': () => m.chat_error_follower_tab(),
  'leader-gone': () => m.chat_error_main_tab_gone(),
  'leader-unavailable': () => m.chat_error_main_tab_unavailable(),
  'self-conversation-arriving': () => m.conversation_self_arriving(),
  'self-conversation-unsupported': () => m.conversation_self_unsupported(),
  'creation-failed': () => m.chat_modal_error_creation_failed(),
};

/** What a gesture handed to the main tab came to when the main tab did not answer it itself. */
const DELEGATION_SENTENCES: Record<DelegationRefusal, () => string> = {
  'leader-gone': () => m.chat_error_main_tab_gone(),
  'leader-unavailable': () => m.chat_error_main_tab_unavailable(),
  'not-delegable': () => m.chat_error_follower_tab(),
  failed: () => m.chat_error_main_tab_failed(),
};

/**
 * Tells the member that a gesture this tab handed to the main tab (`tabCommitDelegation.ts`) was not
 * answered by it: it closed while running it (`leader-gone`, checked before retrying - it is never
 * run twice), it is locked or signed out (`leader-unavailable`), it cannot be asked
 * (`not-delegable`), or it failed (`failed`). Read from the reason,
 * never a log.
 */
export function reportDelegationRefusal(reason: DelegationRefusal): void {
  console.warn(`[TAB-COMMIT] the member is told: a gesture handed to the main tab ended ${reason}`);
  showToast(DELEGATION_SENTENCES[reason](), 'error');
}

/**
 * The localized line a creation modal shows when a conversation was refused.
 *
 * @param reason - the discriminator the creation path returned, never its log text.
 * @returns a sentence in the active locale.
 */
export function conversationRefusalMessage(reason: ConversationRefusal): string {
  return SENTENCES[reason]();
}

/**
 * Tells the member, when a group action failed because this tab may not commit
 * (`FollowerTabCommitError`), that it must be done in the main tab. Read from the error's TYPE,
 * never its text. Every other failure is left to the caller's own handling.
 *
 * @param e - what the group action threw.
 * @returns whether the failure was that refusal and was shown.
 */
export function reportFollowerTabRefusal(e: unknown): boolean {
  // A removal the server recorded and then could not commit carries the refusal as its cause: the
  // member still learns WHY, by type (`MemberRemovalNotCommittedError`).
  const refusal = e instanceof MemberRemovalNotCommittedError ? e.cause : e;
  if (!(refusal instanceof FollowerTabCommitError)) return false;
  console.warn(
    `[GROUP] a group action was refused in a follower tab (${refusal.groupId.slice(0, 8)}...)`
  );
  showToast(conversationRefusalMessage('follower-tab'));
  return true;
}

/**
 * Tells the member what a removal they asked for came to when it did not complete - read from the
 * error's TYPE, never its text. Two outcomes the member must not confuse:
 *
 * - {@link MemberRemovalNotCommittedError}: the person IS removed (the server recorded it, no message
 *   reaches them) and only the key change is late - it completes at the next connection, by the
 *   collector that compares the roster with the tree;
 * - anything else: nothing was recorded, the person is still a member, and the gesture can be
 *   retried.
 *
 * A follower-tab refusal is not handled here: {@link reportFollowerTabRefusal} has its own sentence.
 *
 * @param e - what `removeMemberAndBroadcast` threw.
 * @returns `recorded` when the removal stands and only its commit is owed, `not-removed` otherwise.
 */
export function reportMemberRemovalFailure(e: unknown): 'recorded' | 'not-removed' {
  const ending = e instanceof MemberRemovalNotCommittedError ? 'recorded' : 'not-removed';
  reportMemberRemovalEnding(ending);
  return ending;
}

/**
 * The sentence of an incomplete removal, by its ending - the ONE place both a removal run here
 * ({@link reportMemberRemovalFailure}) and one the main tab ran for this tab say it.
 */
export function reportMemberRemovalEnding(ending: 'recorded' | 'not-removed'): void {
  if (ending === 'recorded') showToast(m.chat_group_remove_member_keys_pending(), 'error');
  else showToast(m.chat_group_remove_member_failed());
}

/** Every way an invitation can add nobody, as a sentence - total for the reason the file gives. */
const INVITE_SENTENCES: Record<BulkAdditionRefusal, () => string> = {
  'nobody-named': () => m.chat_invite_error_nobody_named(),
  'nobody-reachable': () => m.chat_invite_error_nobody_reachable(),
  'no-devices': () => m.chat_invite_error_no_devices(),
  'add-lock-busy': () => m.chat_invite_error_add_lock_busy(),
  'add-lock-owed': () => m.chat_invite_error_add_lock_owed(),
  'add-lock-unanswered': () => m.chat_invite_error_unreachable(),
  'no-device-added': () => m.chat_invite_error_no_device_added(),
  'commit-race-lost': () => m.chat_invite_error_commit_race_lost(),
  'removed-meanwhile': () => m.chat_invite_error_removed_meanwhile(),
  'tree-unconfirmed': () => m.chat_invite_error_tree_unconfirmed(),
  'outcome-unknown': () => m.chat_invite_pending_connection(),
  'previous-commit-unresolved': () => m.chat_invite_error_previous_commit_unresolved(),
  unreachable: () => m.chat_invite_error_unreachable(),
  failed: () => m.chat_invite_error_failed(),
};

/**
 * The reasons said as a WARNING rather than an error: nothing about the invitation is wrong, it is
 * waiting on the connection - kept and finishing by itself (`outcome-unknown`), or never started
 * (`unreachable`, or the add-lock request that got no answer, `add-lock-unanswered`).
 */
const INVITE_WARNINGS: ReadonlySet<BulkAdditionRefusal> = new Set([
  'outcome-unknown',
  'add-lock-owed',
  'unreachable',
  'add-lock-unanswered',
]);

/**
 * The outcomes said with the names of the people not added (owner, 2026-11-17: an invitation that
 * added nobody says so, naming who is missing) - every one but `nobody-named`, which has nobody to
 * name, and `outcome-unknown`, which is no refusal: its commit is kept and finishes by itself.
 */
const NAMES_THE_MISSING: ReadonlySet<BulkAdditionRefusal> = new Set(
  (Object.keys(INVITE_SENTENCES) as BulkAdditionRefusal[]).filter(
    (r) => r !== 'nobody-named' && r !== 'outcome-unknown'
  )
);

/**
 * The sentence naming `names`: the owed invitation says when it will finish; every refusal says who
 * was not added, then why.
 */
function namedInviteSentence(reason: BulkAdditionRefusal, names: string): string {
  if (reason === 'add-lock-owed') return m.chat_invite_owed_add_lock_named({ names });
  return m.chat_invite_not_added({ names, reason: INVITE_SENTENCES[reason]() });
}

/**
 * Tells the member that an invitation they made added nobody, and why - read from the outcome's
 * `reason`, never a log. AN INVITATION IS A GESTURE WITH NO DURABLE ROW: a new person enters only by
 * a member's own Add (2026-10-23), so a refused one - a lost race, a busy add lock - is not retried by
 * any sweep, and the member is the one who retries. Saying nothing is how CC-4 lost an Add for good.
 *
 * `outcome-unknown` is the one reason that is not a refusal: the commit is kept and finishes by
 * itself (`owedInvitations.ts`), so it is said as a warning, and {@link reportLostInvitation} speaks
 * if it does not finish.
 *
 * LOGS NOTHING: the outcome was logged once where it was decided (`processBulkAddition`, TOK-2) - a
 * second line here would be the same fact said twice.
 *
 * @param reason - the refusal `inviteMembersToGroup` returned.
 * @param invited - the user ids the invitation named: the sentence names them, for every outcome
 *   in {@link NAMES_THE_MISSING}.
 */
export function reportBulkAdditionRefusal(
  reason: BulkAdditionRefusal,
  invited: readonly string[] = []
): void {
  // Named FROM THE LOCAL CACHE, and only for the outcomes that show names: the people were just
  // chosen in a panel that drew their names, and a refusal - an offline one first - must not wait on
  // the network to be said. An id the cache lacks is said as itself.
  const message =
    invited.length > 0 && NAMES_THE_MISSING.has(reason)
      ? namedInviteSentence(reason, invited.map((id) => getUserDisplayNameSync(id, id)).join(', '))
      : INVITE_SENTENCES[reason]();
  if (INVITE_WARNINGS.has(reason)) showToast(message, 'error');
  else showToast(message);
}

/**
 * Tells the member what an invitation they made came to: a refusal ({@link reportBulkAdditionRefusal}),
 * or an Add that LEFT SOMEONE OUT while adding others - named, by display name, one sentence per
 * reason ({@link reportLeftOut}). A full success says nothing: the member list shows it.
 *
 * @param outcome - what `inviteMembersToGroup` returned.
 * @param invited - the user ids the invitation named: a refusal names every one of them, since it
 *   added nobody.
 */
export async function reportBulkAdditionOutcome(
  outcome: BulkAdditionOutcome,
  invited: readonly string[] = []
): Promise<void> {
  if (outcome.kind === 'not-added') {
    reportBulkAdditionRefusal(outcome.reason, invited);
    return;
  }
  if (outcome.leftOut?.length) await reportLeftOut(outcome.leftOut);
}

/** The display names of `people`, joined for a sentence - an id where no name resolves. */
async function namesOf(people: readonly InviteeLeftOut[]): Promise<string> {
  const ids = people.map((p) => p.userId);
  const nameOf = await resolveDisplayNames(ids);
  return ids.map(nameOf).join(', ');
}

/**
 * Names the people an Add left out ({@link InviteeLeftOut}), as a warning - the Add itself happened
 * for the others. `conversation` is set for a re-planned invitation, whose member is no longer
 * looking at it: one sentence naming the conversation. Otherwise one sentence per reason, since
 * only `unchecked` is worth inviting again.
 */
async function reportLeftOut(
  leftOut: readonly InviteeLeftOut[],
  conversation?: string
): Promise<void> {
  if (conversation !== undefined) {
    showToast(
      m.chat_invite_resumed_left_out({ conversation, names: await namesOf(leftOut) }),
      'error'
    );
    return;
  }
  const unchecked = leftOut.filter((l) => l.why === 'unchecked');
  const noDevice = leftOut.filter((l) => l.why === 'no-device');
  const noKeyPackage = leftOut.filter((l) => l.why === 'no-key-package');
  // ONE pill: there is never a stack, so a pill per reason would keep only the last (principle 2:
  // the member is told every person left out).
  const sentences: string[] = [];
  if (unchecked.length > 0) {
    sentences.push(m.chat_invite_left_out_unchecked({ names: await namesOf(unchecked) }));
  }
  if (noDevice.length > 0) {
    sentences.push(m.chat_invite_left_out_no_device({ names: await namesOf(noDevice) }));
  }
  if (noKeyPackage.length > 0) {
    sentences.push(m.chat_invite_left_out_no_key_package({ names: await namesOf(noKeyPackage) }));
  }
  showErrors(sentences);
}

/**
 * Tells the member how an invitation they made BEFORE A LOST CONNECTION ended, once its kept commit
 * was found not to have landed and it was re-planned (`replanLostInvitation`). Named after the
 * conversation, since the member is no longer looking at it. Silent when it completed - the member
 * list shows it - when its commit is kept again, and when it waits: both end here later.
 *
 * Only a refusal re-inviting could lift says "invite them again": a gate refusal (`refused`, e.g.
 * `committer_not_member`) and a retired conversation have their own sentences.
 *
 * @param outcome - what the re-plan came to.
 * @param conversation - the conversation's display name.
 */
export function reportLostInvitation(outcome: LostInvitationOutcome, conversation: string): void {
  // A completion that left someone out names them (async: their display names); it was logged once
  // where it was decided, by the Add's own line.
  if (outcome.kind === 'completed' && outcome.leftOut?.length) {
    void reportLeftOut(outcome.leftOut, conversation).catch((e: unknown) =>
      console.warn(
        `[INVITE_OWED] the people a re-plan left out could not be named: ${String(e).slice(0, 120)}`
      )
    );
    return;
  }
  if (outcome.kind === 'completed' || outcome.kind === 'kept' || outcome.kind === 'waiting') return;
  const why = outcome.kind === 'not-completed' ? outcome.reason : outcome.kind;
  console.warn(
    `[INVITE_OWED] the member is told: an invitation lost a connection ago was not completed (${why}${outcome.kind === 'refused' ? `: ${outcome.reason ?? 'no reason'}` : ''})`
  );
  if (outcome.kind === 'refused') {
    showToast(m.chat_invite_resumed_refused({ conversation }));
  } else if (outcome.kind === 'conversation-gone') {
    showToast(m.chat_invite_resumed_conversation_gone({ conversation }));
  } else if (outcome.reason === 'removed-meanwhile') {
    showToast(m.chat_invite_resumed_removed_meanwhile({ conversation }));
  } else {
    showToast(m.chat_invite_resumed_failed({ conversation }));
  }
}
