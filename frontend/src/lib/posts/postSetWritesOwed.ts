/**
 * THE POST SET WRITES, ONE PATH: a reaction on a post and a poll vote are OWED to the durable base
 * (`utils/chat/owedWrites.ts`) on EVERY tap - written to the device first as the TARGET STATE (the
 * reaction held or `null`, the whole poll answer) - and then attempted at once through the base's
 * own delivery. There is no second, live path beside it, so a stale entry can never replay over a
 * newer live write: a later tap on the same target REPLACES the entry, the base refuses to settle
 * an older version over it, and the handlers below draw the server's answer only while their entry
 * is still the current one (owner, 2026-11-30: what can be done offline is done offline).
 *
 * How a tap ends ({@link SetWriteResult}): `sent` (the server holds it), `pending` (no answer yet,
 * the entry stays and goes at the next reconnect or session start, also after a kill), `dropped` (the
 * server refused it: the screen goes back to what the server says) or `superseded` (a later tap
 * replaced it while it was in flight; that one will say how it ended). A refusal is TOLD by the
 * handler itself (a toast), so it also reaches a replay made after a kill, when no screen waits.
 */
import { addReaction, getPost, removeReaction, votePoll, type PostEntity } from '$lib/posts/api';
import { m } from '$lib/paraglide/messages';
import { MutedError, assertNotMuted } from '$lib/moderation/muteCheck';
import { showToast } from '$lib/stores/toast.svelte';
import {
  flushOwedWrites,
  isOwedEntryCurrent,
  isTerminalRefusal,
  listOwedWrites,
  oweWrite,
  type OwedOutcome,
  type OwedWrite,
} from '$lib/utils/chat/owedWrites';
import { applyPostPollVote } from '$lib/posts/pollVote';
import { PostListeners } from '$lib/posts/postListeners';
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

/** How a tap on a set write ended; see the module header. */
export type SetWriteResult = 'sent' | 'pending' | 'dropped' | 'superseded';

/** Cards listening for the polls the server served after a vote, by post id. */
const pollListeners = new PostListeners<[polls: PostEntity['polls']]>('post-poll', 'polls');

/** Listens for the polls served after a vote on `postId`. Returns the unsubscribe. */
export function onPostPolls(
  postId: string,
  listener: (polls: PostEntity['polls']) => void
): () => void {
  return pollListeners.on(postId, listener);
}

/**
 * After a refusal: shows the server's own state of the post to every card, best effort (the card
 * also goes back to what it showed before the tap, and keeps the newer of the two).
 */
async function publishServedState(postId: string): Promise<void> {
  try {
    const fresh = await getPost(postId);
    publishPostReactions(postId, {
      reactions: fresh.reactions ?? {},
      otherReactionCounts: fresh.otherReactionCounts,
    });
    pollListeners.publish(postId, fresh.polls);
  } catch (e) {
    console.warn(
      `[POST-OWED] could not re-read ${postId.slice(0, 8)} after a refusal: ${String(e)}`
    );
  }
}

/** Runs `send`; a terminal refusal of a CURRENT entry is told, and the served state shown. */
async function deliverTelling(
  userId: string,
  entry: OwedWrite,
  postId: string,
  notApplied: string,
  send: () => Promise<void>
): Promise<void> {
  try {
    await send();
  } catch (error) {
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      console.warn(`[POST-OWED] ${entry.key} refused, the server's answer wins: ${String(error)}`);
      // Moderation has its own sentence; any other refusal is "not applied".
      showToast(error instanceof MutedError ? m.post_action_not_allowed() : notApplied, 'error');
      void publishServedState(postId); // best effort and logged inside: the tap does not wait for a re-read
    }
    throw error;
  }
}

/** Handler of {@link OWED_POST_REACTION}: sends the state, draws the answer only while current. */
export async function deliverPostReaction(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as PostReactionPayload;
  console.log(`[POST-OWED] reaction on ${p.postId.slice(0, 8)}: ${p.reactionType ?? 'removed'}`);
  await deliverTelling(userId, entry, p.postId, m.post_reaction_not_applied(), async () => {
    // The mute pre-ask the direct path used to make: a muted account's entry is dropped, never replayed.
    await assertNotMuted();
    const served =
      p.reactionType === null
        ? await removeReaction(p.postId)
        : await addReaction(p.postId, p.reactionType);
    if (!isOwedEntryCurrent(userId, entry)) {
      console.debug(`[POST-OWED] ${entry.key}: a newer write stands, its answer is not drawn`);
      return;
    }
    publishPostReactions(p.postId, {
      reactions: served.reactions,
      otherReactionCounts: served.otherReactionCounts,
    });
  });
}

/** Handler of {@link OWED_POST_VOTE}: sends the answer, draws the served polls only while current. */
export async function deliverPostVote(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as PostVotePayload;
  console.log(`[POST-OWED] vote on poll ${p.pollId.slice(0, 8)}: ${p.optionIds.length} option(s)`);
  await deliverTelling(userId, entry, p.postId, m.post_vote_not_applied(), async () => {
    await assertNotMuted();
    const served = await votePoll(p.postId, p.pollId, { optionIds: p.optionIds });
    if (!isOwedEntryCurrent(userId, entry)) {
      console.debug(`[POST-OWED] ${entry.key}: a newer write stands, its answer is not drawn`);
      return;
    }
    pollListeners.publish(p.postId, served.polls);
  });
}

/** Owes the write (device first), attempts it, and says how this tap's entry ended. */
async function oweAndSend(
  userId: string,
  spec: {
    kind: string;
    target: string;
    payload: unknown;
  }
): Promise<SetWriteResult> {
  if (!userId.trim()) {
    console.warn(`[POST-OWED] ${spec.kind}:${spec.target} not owed: no signed-in account`);
    return 'dropped';
  }
  let outcome: OwedOutcome | undefined;
  const entry = oweWrite(userId, spec, (o) => {
    outcome = o;
  });
  await flushOwedWrites(userId, 'tap', entry.key);
  if (outcome) return outcome.kind === 'sent' ? 'sent' : 'dropped';
  return isOwedEntryCurrent(userId, entry) ? 'pending' : 'superseded';
}

/** A tap on a reaction: `reactionType` is the state wanted, `null` takes the reaction back. */
export function tapPostReaction(
  userId: string,
  postId: string,
  reactionType: string | null
): Promise<SetWriteResult> {
  return oweAndSend(userId, {
    kind: OWED_POST_REACTION,
    target: postId,
    payload: { postId, reactionType } satisfies PostReactionPayload,
  });
}

/** A vote: `optionIds` is the whole answer the reader now holds in the poll. */
export function tapPostVote(
  userId: string,
  postId: string,
  pollId: string,
  optionIds: string[]
): Promise<SetWriteResult> {
  return oweAndSend(userId, {
    kind: OWED_POST_VOTE,
    target: `${postId}:${pollId}`,
    payload: { postId, pollId, optionIds } satisfies PostVotePayload,
  });
}

/** Whether a write is still owed for `postId` (a reaction or a vote): the card says it is pending. */
export function postWritesOwed(userId: string, postId: string): OwedWrite[] {
  return listOwedWrites(userId).filter(
    (e) =>
      (e.kind === OWED_POST_REACTION || e.kind === OWED_POST_VOTE) &&
      (e.payload as { postId?: string }).postId === postId
  );
}

/**
 * The post as the reader left it: what is owed for it laid over the server's copy, so a like or a
 * vote tapped offline survives a kill ON SCREEN, not only on the device. Pure.
 */
export function applyOwedToPost(post: PostEntity, userId: string, owed: OwedWrite[]): PostEntity {
  let next = post;
  for (const e of owed) {
    if (e.kind === OWED_POST_REACTION) {
      const p = e.payload as PostReactionPayload;
      const reactions = { ...next.reactions };
      if (p.reactionType === null) delete reactions[userId];
      else reactions[userId] = p.reactionType;
      next = { ...next, reactions };
    } else if (e.kind === OWED_POST_VOTE) {
      const p = e.payload as PostVotePayload;
      next = applyPostPollVote(next, p.pollId, userId, p.optionIds);
    }
  }
  return next;
}
