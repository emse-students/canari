import { Logger } from '@nestjs/common';
import { isUnsafeObjectKey, withOwnEntry } from '../common/object-keys';

/**
 * WHAT A POST SERVED WITHOUT ITS THREAD CARRIES. Since 2026-12-23 (owner: one rule for everyone) the
 * only post served so is the reader's own post moderation hid, opened read-only (decision 14); the
 * grant switch "voit les commentaires" that once withheld a thread from a grant-only reader is gone.
 * No comment and no comment count, the reactions and the poll votes as TOTALS, never who.
 */

const logger = new Logger('CommentsWithheld');

/**
 * `{ [viewerId]: value }` as a prototype-less map, or an empty one when there is no viewer, no
 * value, or a viewer id that is no safe property name (`common/object-keys.ts`) - the one entry a
 * withheld reader keeps of a map keyed by people. Built through `withOwnEntry`, never a computed
 * key, so an id off a request cannot reach a prototype.
 */
export function ownEntryOnly<V>(
  viewerId: string | undefined,
  value: V | undefined,
  isValue: (v: unknown) => v is V
): Record<string, V> {
  if (!viewerId || !isValue(value)) return Object.create(null) as Record<string, V>;
  if (isUnsafeObjectKey(viewerId)) {
    logger.warn(`[COMMENTS_WITHHELD] own entry not served: viewer id is no safe key`);
    return Object.create(null) as Record<string, V>;
  }
  return withOwnEntry<V>(null, viewerId, value);
}

const isString = (v: unknown): v is string => typeof v === 'string';

/**
 * The reaction types of everybody BUT `viewerId`, counted: the tally a withheld reader is shown.
 * Counted in a `Map` and served as a prototype-less object: a reaction type is a string the client
 * sent, so a type that is no safe property name (`__proto__`, ...) is skipped and logged, as
 * `sanitizeReactions` skips such a user id - it is no reaction the app draws.
 */
export function otherReactionCounts(
  reactions: Record<string, string> | null | undefined,
  viewerId: string | undefined
): Record<string, number> {
  const counts = new Map<string, number>();
  for (const [userId, type] of Object.entries(reactions ?? {})) {
    if (userId === viewerId || typeof type !== 'string') continue;
    if (isUnsafeObjectKey(type)) {
      logger.warn(`[COMMENTS_WITHHELD] a reaction of an unsafe type left out of the tally`);
      continue;
    }
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return Object.assign(Object.create(null) as Record<string, number>, Object.fromEntries(counts));
}

/**
 * The reactions a withheld reader is handed: their OWN entry (so their reaction still shows as
 * theirs and toggles) and everybody else's as `otherReactionCounts` - never an id.
 */
export function withheldReactions(
  reactions: Record<string, string> | null | undefined,
  viewerId: string | undefined
): { reactions: Record<string, string>; otherReactionCounts: Record<string, number> } {
  const own = viewerId ? reactions?.[viewerId] : undefined;
  return {
    reactions: ownEntryOnly(viewerId, own, isString),
    otherReactionCounts: otherReactionCounts(reactions, viewerId),
  };
}

/**
 * A served poll list as a withheld reader is handed it: a NAMED poll's voter ids become a tally,
 * the way an anonymous poll already stores them (`anonymous-poll.ts`), and `votesByUser` keeps the
 * reader's own choice only. An anonymous poll is passed through: it names nobody already.
 */
export function withheldPolls(polls: unknown, viewerId: string | undefined): unknown {
  if (!Array.isArray(polls)) return polls;
  return polls.map((poll: Record<string, any>) => {
    if (!poll || poll.anonymous === true || !Array.isArray(poll.options)) return poll;
    const byUser: Record<string, unknown> =
      poll.votesByUser && typeof poll.votesByUser === 'object' ? poll.votesByUser : {};
    const mine = viewerId ? byUser[viewerId] : undefined;
    return {
      ...poll,
      options: poll.options.map((option: Record<string, any>) => ({
        ...option,
        votes: Array.isArray(option.votes)
          ? new Set(option.votes).size
          : typeof option.votes === 'number'
            ? option.votes
            : 0,
      })),
      votesByUser: ownEntryOnly(viewerId, mine, (v): v is unknown[] => Array.isArray(v)),
    };
  });
}

/**
 * Strips, IN PLACE, what a withheld reader is not handed of one served post: `comments` and
 * `commentCount` go, the reactions become their own entry plus `otherReactionCounts`, the polls
 * become tallies, and `canSeeComments: false` tells the client to draw no comment control. Called by
 * the one point that serves a reader's OWN moderation-hidden post read-only
 * (`PostsService.toPublicPostFromEntity`), after `servePolls`.
 */
export function withholdCommentsAndPeople(
  post: Record<string, any>,
  viewerId: string | undefined
): void {
  delete post.comments;
  delete post.commentCount;
  if (post.reactions !== undefined) {
    const shaped = withheldReactions(post.reactions, viewerId);
    post.reactions = shaped.reactions;
    post.otherReactionCounts = shaped.otherReactionCounts;
  }
  if (post.polls !== undefined) post.polls = withheldPolls(post.polls, viewerId);
  post.canSeeComments = false;
}
