/**
 * THE COMMENT LIKE, EDIT AND DELETE, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`) ON EVERY
 * TAP: written to the device first as the TARGET STATE, then attempted at once through the base's own
 * delivery - the same one path as the post reaction (`postSetWritesOwed.ts`), never a second queue.
 *
 * - `comment-like`: the state wanted (held / taken back). The server SETS it (`liked` in the body), so a
 *   double delivery lands once; a server older than that field toggles, and an owed like is then the
 *   one thing a replay could flip, which is why the body names the state.
 * - `comment-edit`: the new text, latest wins per comment.
 * - `comment-delete`: idempotent (a comment already gone answers 404, which is a settled delete). It
 *   carries the replies the writer SAW, sent only when the delete is REPLAYED (a live one behaves as ever); the
 *   server refuses `COMMENT_CHANGED` when it serves them a reply not among those, so a reply the writer never
 *   read is never destroyed by a delete that waited for the network.
 *
 * A refusal is TOLD by the handler itself (a toast), so it also reaches a replay after a kill, when
 * no screen waits, and the server's own copy of the comment is shown (the server's answer wins). An
 * edit's text is kept in that toast: a refused edit never costs what was typed.
 */
import {
  deleteComment,
  editComment,
  getPost,
  likeComment,
  type CommentDeleteAnswer,
  type PostComment,
} from '$lib/posts/api';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { refusalCode } from '$lib/utils/apiRefusal';
import { COMMENT_REMOVED_BY_MODERATION } from '$lib/posts/commentRemovedRefusal';
import { showToast } from '$lib/stores/toast.svelte';
import {
  forgetOwedWrite,
  isOwedEntryCurrent,
  isTerminalRefusal,
  listOwedWrites,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';
import { deleteEffectOf, withDescendants, type CommentChange } from '$lib/posts/commentChange';
import { publishPostComments } from '$lib/posts/commentBus';
import type { PostEntity } from '$lib/posts/api';

/** Owed kind of a comment like; target is `<post id>:<comment id>`. */
export const OWED_COMMENT_LIKE = 'comment-like';
/** Owed kind of a comment edit; target is `<post id>:<comment id>`. */
export const OWED_COMMENT_EDIT = 'comment-edit';
/** Owed kind of a comment delete; target is `<post id>:<comment id>`. */
export const OWED_COMMENT_DELETE = 'comment-delete';

/** The server's refusal of an owed delete that met replies its writer never saw. */
const COMMENT_CHANGED = 'COMMENT_CHANGED';

interface CommentLikePayload {
  postId: string;
  commentId: string;
  liked: boolean;
}
interface CommentEditPayload {
  postId: string;
  commentId: string;
  text: string;
}
interface CommentDeletePayload {
  postId: string;
  commentId: string;
  /** The replies that stood under the comment, as this device held them, when it was tapped. */
  seenReplyIds: string[];
  /** The rows the tap took off the screen (the comment and its replies), and how many were COUNTED. */
  rowIds: string[];
  counted: number;
}

/** The kinds this module owns, for the overlay and the card's "kept" line. */
function isCommentWriteKind(kind: string): boolean {
  return kind === OWED_COMMENT_LIKE || kind === OWED_COMMENT_EDIT || kind === OWED_COMMENT_DELETE;
}

const target = (postId: string, commentId: string) => `${postId}:${commentId}`;

/**
 * WHO APPLIES THE SERVER'S ANSWER. A tap that is still waiting (`sinks`) applies it itself and
 * announces it to the other surfaces, exactly as a direct write did; a delivery nobody waits for (a
 * replay after a kill, or the reconnect that sends what a tap left pending) announces it on the
 * comment channel for every surface. Never both: a removal's count would be taken off twice.
 */
/** The most replies an owed delete may name as seen (the server's bound, DeleteCommentDto). */
export const OWED_DELETE_MAX_SEEN = 2000;

const sinks = new Map<string, (answer: unknown) => void>();
const sinkKey = (userId: string, clientId: string) => `${userId}|${clientId}`;

/** Hands `answer` to the tap waiting for `entry`, or to `replay` when none waits. */
function answered<T>(userId: string, entry: OwedWrite, answer: T, replay: (a: T) => void): void {
  const sink = sinks.get(sinkKey(userId, entry.clientId));
  if (sink) sink(answer);
  else replay(answer);
}

/** Owes the write and attempts it; `onAnswer` receives the server's answer while this tap waits. */
async function tap(
  userId: string,
  spec: { kind: string; target: string; payload: unknown },
  onAnswer: (answer: unknown) => void
): Promise<SetWriteResult> {
  const clientId = crypto.randomUUID();
  const key = sinkKey(userId, clientId);
  sinks.set(key, onAnswer);
  try {
    return await oweAndSend(userId, { ...spec, clientId });
  } finally {
    sinks.delete(key);
  }
}

/**
 * The thing every surface of the post is told when no thread of this page life made the write (a
 * replay after a kill, or a delivery that settles later): its own `from`, never a thread.
 */
const REPLAY_SOURCE = {};

function announce(postId: string, change: CommentChange): void {
  publishPostComments(postId, change, REPLAY_SOURCE);
}

/**
 * After a refusal: shows the server's own state of the comment to every surface, best effort (a
 * comment that is no longer there is removed). Logged inside: the tap does not wait for it.
 */
async function publishServedComment(postId: string, commentId: string): Promise<void> {
  try {
    const fresh = await getPost(postId);
    const row = (fresh.comments ?? []).find((c) => c.id === commentId);
    announce(
      postId,
      row ? { kind: 'upsert', comment: row } : { kind: 'remove', ids: [commentId], count: 0 }
    );
  } catch (e) {
    console.warn(
      `[COMMENT-OWED] could not re-read ${postId.slice(0, 8)} after a refusal: ${String(e)}`
    );
  }
}

/** Runs `send`; a terminal refusal of a CURRENT entry is told, and the served comment shown. */
async function deliverTelling(
  userId: string,
  entry: OwedWrite,
  postId: string,
  commentId: string,
  notApplied: (error: unknown) => string,
  send: () => Promise<void>
): Promise<void> {
  try {
    await send();
  } catch (error) {
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      console.warn(
        `[COMMENT-OWED] ${entry.key} refused, the server's answer wins: ${String(error)}`
      );
      showToast(notApplied(error), 'error');
      void publishServedComment(postId, commentId);
    }
    throw error;
  }
}

/** Handler of {@link OWED_COMMENT_LIKE}. */
export async function deliverCommentLike(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as CommentLikePayload;
  console.log(
    `[COMMENT-OWED] like on ${p.commentId.slice(0, 8)}: ${p.liked ? 'held' : 'taken back'}`
  );
  await deliverTelling(
    userId,
    entry,
    p.postId,
    p.commentId,
    // A comment moderation removed meanwhile has its own sentence: tapping again can never work.
    (error) =>
      refusalCode(error) === COMMENT_REMOVED_BY_MODERATION
        ? m.post_comment_removed_by_moderation_refusal()
        : m.post_comment_like_not_applied(),
    async () => {
      const served = await likeComment(p.postId, p.commentId, p.liked);
      if (!isOwedEntryCurrent(userId, entry)) {
        console.debug(`[COMMENT-OWED] ${entry.key}: a newer write stands, its answer is not drawn`);
        return;
      }
      answered(userId, entry, served.comment, (c) =>
        announce(p.postId, { kind: 'upsert', comment: c })
      );
    }
  );
}

/** Handler of {@link OWED_COMMENT_EDIT}. */
export async function deliverCommentEdit(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as CommentEditPayload;
  console.log(`[COMMENT-OWED] edit of ${p.commentId.slice(0, 8)} (${p.text.length} chars)`);
  await deliverTelling(
    userId,
    entry,
    p.postId,
    p.commentId,
    // The text is in the sentence: a refused edit never costs what was typed.
    () => m.post_comment_edit_not_applied({ text: p.text }),
    async () => {
      const served = await editComment(p.postId, p.commentId, p.text);
      if (!isOwedEntryCurrent(userId, entry)) {
        console.debug(`[COMMENT-OWED] ${entry.key}: a newer write stands, its answer is not drawn`);
        return;
      }
      answered(userId, entry, served.comment, (c) =>
        announce(p.postId, { kind: 'upsert', comment: c })
      );
    }
  );
}

/** Handler of {@link OWED_COMMENT_DELETE}. */
export async function deliverCommentDelete(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as CommentDeletePayload;
  // THE PRECONDITION BELONGS TO A REPLAY: a tap still waiting is a live delete and behaves as it
  // always did; one sent later (the reconnect, a restart) may meet replies its writer never saw.
  const replay = !sinks.has(sinkKey(userId, entry.clientId));
  console.log(
    `[COMMENT-OWED] delete of ${p.commentId.slice(0, 8)} (${p.seenReplyIds.length} repl(ies) seen, ${replay ? 'replay' : 'live'})`
  );
  let answer: CommentDeleteAnswer;
  try {
    answer = await deleteComment(
      p.postId,
      p.commentId,
      replay ? { seenReplyIds: p.seenReplyIds } : {}
    );
  } catch (error) {
    if (error instanceof ApiRefusalError && error.status === 404) {
      // Gone already (an earlier delivery landed, or another device deleted it): the state asked
      // for. This device still holds the rows and counted them, so the count the entry knew goes.
      console.log(`[COMMENT-OWED] ${entry.key}: the comment is already gone - settled`);
      answered(userId, entry, { ok: true, removedIds: p.rowIds, countedOut: p.counted }, (a) =>
        announceDelete(p, a)
      );
      return;
    }
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      const changed = refusalCode(error) === COMMENT_CHANGED;
      console.warn(
        `[COMMENT-OWED] ${entry.key} refused${changed ? ' (it received replies meanwhile)' : ''}: ${String(error)}`
      );
      showToast(
        changed ? m.post_comment_delete_changed() : m.post_comment_delete_not_applied(),
        'error'
      );
      void publishServedComment(p.postId, p.commentId);
    }
    throw error;
  }
  answered(userId, entry, answer, (a) => announceDelete(p, a));
}

/** Tells every surface what a delete answered (the replay path: no tap applies it). */
function announceDelete(p: CommentDeletePayload, answer: CommentDeleteAnswer): void {
  const effect = deleteEffectOf(answer, [], p.commentId);
  if (effect.skewed) console.warn('[VERSION-SKEW] owed comment delete answered without removedIds');
  announce(p.postId, { kind: 'remove', ids: effect.gone, count: effect.count });
  for (const tombstone of effect.tombstones) {
    announce(p.postId, { kind: 'upsert', comment: tombstone });
  }
}

/**
 * A tap on a heart: `liked` is the state wanted. A later tap on the same comment REPLACES this entry.
 */
export function tapCommentLike(
  userId: string,
  postId: string,
  commentId: string,
  liked: boolean,
  onServed: (comment: PostComment) => void
): Promise<SetWriteResult> {
  return tap(
    userId,
    {
      kind: OWED_COMMENT_LIKE,
      target: target(postId, commentId),
      payload: { postId, commentId, liked } satisfies CommentLikePayload,
    },
    (a) => onServed(a as PostComment)
  );
}

/** An edit: `text` is the whole new text; the latest edit of a comment is the only one owed. */
export function tapCommentEdit(
  userId: string,
  postId: string,
  commentId: string,
  text: string,
  onServed: (comment: PostComment) => void
): Promise<SetWriteResult> {
  return tap(
    userId,
    {
      kind: OWED_COMMENT_EDIT,
      target: target(postId, commentId),
      payload: { postId, commentId, text } satisfies CommentEditPayload,
    },
    (a) => onServed(a as PostComment)
  );
}

/**
 * A delete. What was owed for the comment before (an edit, a like) is forgotten: it would only be
 * refused once the comment is gone. `held` is what this device holds of it: the replies seen (sent only if the delete is replayed), the rows taken off the screen and how many were counted.
 */
export function tapCommentDelete(
  userId: string,
  postId: string,
  commentId: string,
  held: { seenReplyIds: string[]; rowIds: string[]; counted: number },
  onServed: (answer: CommentDeleteAnswer) => void
): Promise<SetWriteResult> {
  forgetOwedWrite(userId, OWED_COMMENT_EDIT, target(postId, commentId));
  forgetOwedWrite(userId, OWED_COMMENT_LIKE, target(postId, commentId));
  return tap(
    userId,
    {
      kind: OWED_COMMENT_DELETE,
      target: target(postId, commentId),
      payload: { postId, commentId, ...held } satisfies CommentDeletePayload,
    },
    (a) => onServed(a as CommentDeleteAnswer)
  );
}

/** The comment writes still owed for `postId`, for the card's overlay. */
export function commentWritesOwed(userId: string, postId: string): OwedWrite[] {
  return listOwedWrites(userId).filter(
    (e) => isCommentWriteKind(e.kind) && (e.payload as { postId?: string }).postId === postId
  );
}

/**
 * The post as the reader left it: what is owed for its comments laid over the server's copy, so a
 * heart, an edit or a delete tapped offline survives a kill ON SCREEN. Pure.
 */
export function applyOwedCommentsToPost(
  post: PostEntity,
  userId: string,
  owed: readonly OwedWrite[]
): PostEntity {
  let comments: PostComment[] = post.comments ?? [];
  for (const e of owed) {
    if (e.kind === OWED_COMMENT_LIKE) {
      const p = e.payload as CommentLikePayload;
      comments = comments.map((c) =>
        c.id !== p.commentId
          ? c
          : {
              ...c,
              likes: p.liked
                ? c.likes.includes(userId)
                  ? c.likes
                  : [...c.likes, userId]
                : c.likes.filter((id) => id !== userId),
            }
      );
    } else if (e.kind === OWED_COMMENT_EDIT) {
      const p = e.payload as CommentEditPayload;
      comments = comments.map((c) => (c.id === p.commentId ? { ...c, text: p.text } : c));
    } else if (e.kind === OWED_COMMENT_DELETE) {
      const p = e.payload as CommentDeletePayload;
      const gone = withDescendants(comments, p.commentId);
      comments = comments.filter((c) => !gone.has(c.id));
    }
  }
  return comments === (post.comments ?? []) ? post : { ...post, comments };
}
