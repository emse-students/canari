/**
 * THE POST SET WRITES OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`): a reaction on a post
 * and a poll vote that met NO ANSWER (a transport failure) are kept on the device and sent when the
 * network is back, instead of being rolled back and thrown away (owner, 2026-11-30: what can be done
 * offline is done offline).
 *
 * Both SET a state per (account, target) - the reaction the reader holds on a post (or none), the
 * options the reader holds in a poll - so the entry carries the TARGET STATE, never a toggle: a
 * second tap on the same post replaces the first (latest wins) and a replay after a lost answer is
 * a no-op. The kinds and payloads live here, apart from the handlers, so the cards and the base can
 * both name them without importing each other.
 *
 * A write the server refuses on replay (the poll closed, the post is gone, the reader was muted
 * meanwhile) is dropped by the base and TOLD here: the server's answer wins, never silently.
 */
import { addReaction, removeReaction, votePoll } from '$lib/posts/api';
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import { oweWrite, type OwedOutcome } from '$lib/utils/chat/owedWrites';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { publishPostReactions } from '$lib/posts/postReaction';

/** Owed kind of a post reaction; target is the post id. */
export const OWED_POST_REACTION = 'post-reaction';
/** Owed kind of a poll vote; target is `<post id>:<poll id>`. */
export const OWED_POST_VOTE = 'post-vote';

/** Payload of an owed reaction: the state the reader wants, `null` for "no reaction". */
export interface PostReactionPayload {
  postId: string;
  reactionType: string | null;
}

/** Payload of an owed vote: the whole answer the reader holds in the poll (empty = withdrawn). */
export interface PostVotePayload {
  postId: string;
  pollId: string;
  optionIds: string[];
}

/** Delivers an owed reaction; resolves when the server holds the state. */
export async function deliverPostReaction(p: PostReactionPayload): Promise<void> {
  console.log(`[POST-OWED] reaction on ${p.postId.slice(0, 8)}: ${p.reactionType ?? 'removed'}`);
  const served =
    p.reactionType === null
      ? await removeReaction(p.postId)
      : await addReaction(p.postId, p.reactionType);
  // Cards still on screen show what the server now says, never the optimistic guess.
  publishPostReactions(p.postId, {
    reactions: served.reactions,
    otherReactionCounts: served.otherReactionCounts,
  });
}

/** Delivers an owed vote; resolves when the server holds the answer. */
export async function deliverPostVote(p: PostVotePayload): Promise<void> {
  console.log(`[POST-OWED] vote on poll ${p.pollId.slice(0, 8)}: ${p.optionIds.length} option(s)`);
  await votePoll(p.postId, p.pollId, { optionIds: p.optionIds });
}

function tellIfDropped(message: string): (outcome: OwedOutcome) => void {
  return (outcome) => {
    if (outcome.kind !== 'dropped') return;
    console.warn(`[POST-OWED] refused on replay, the server's answer wins: ${message}`);
    showToast(message, 'error');
  };
}

/**
 * Owes the reaction `reactionType` (`null` = take it back) on `postId` when `err` is a missing answer.
 * Returns true when it is owed (the caller keeps its optimistic state and says it is pending); false
 * when `err` is an answer or there is no signed-in account (the caller rolls back and says why).
 */
export function oweReactionOnNoAnswer(
  err: unknown,
  postId: string,
  reactionType: string | null
): boolean {
  const userId = currentUserId();
  if (!isTransportFailure(err) || !userId) {
    console.debug(
      `[POST-OWED] reaction on ${postId.slice(0, 8)} not owed (an answer, or no account)`
    );
    return false;
  }
  oweWrite(
    userId,
    {
      kind: OWED_POST_REACTION,
      target: postId,
      payload: { postId, reactionType } satisfies PostReactionPayload,
    },
    tellIfDropped(m.post_reaction_not_applied())
  );
  return true;
}

/** As {@link oweReactionOnNoAnswer}, for the answer `optionIds` the reader holds in a poll. */
export function oweVoteOnNoAnswer(
  err: unknown,
  postId: string,
  pollId: string,
  optionIds: string[]
): boolean {
  const userId = currentUserId();
  if (!isTransportFailure(err) || !userId) {
    console.debug(
      `[POST-OWED] vote on poll ${pollId.slice(0, 8)} not owed (an answer, or no account)`
    );
    return false;
  }
  oweWrite(
    userId,
    {
      kind: OWED_POST_VOTE,
      target: `${postId}:${pollId}`,
      payload: { postId, pollId, optionIds } satisfies PostVotePayload,
    },
    tellIfDropped(m.post_vote_not_applied())
  );
  return true;
}
