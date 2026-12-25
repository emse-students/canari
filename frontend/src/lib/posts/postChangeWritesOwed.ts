/**
 * A POST DELETE AND A POST EDIT, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`; offline audit
 * rows 16 and 17): written to the device first, then attempted at once through the base's own
 * delivery - the same one path as the reaction and the comment writes, never a second queue.
 *
 * - `post-delete`: idempotent by id. A post already gone answers 404, which is a settled delete (the
 *   state asked for), so a replay after a kill, a second device or a double flush lands once. What was
 *   owed for the same post (a reaction, a vote, an edit) is forgotten when the delete is taken: it would
 *   only be refused once the post is gone.
 * - `post-edit`: a SET write, LATEST WINS per post. The whole edit rides (text, media kept, poll...), but
 *   only an edit that adds NO new file is owed: a file is a blob and rides the publish queue
 *   (`publishQueue/queuedWrite.ts`). The server's own guard decides at replay: the edit carries what it
 *   started from (`base`), and a post that is no longer that is refused `POST_EDIT_STALE`, so an offline
 *   edit never overwrites a newer one. Permission and moderation answer at replay too.
 *
 * A refusal ends the entry (terminal, by type) and is TOLD: a live tap hands the refusal back to its
 * form (which stays open on what was typed), a replay no screen waits for says it in a toast that keeps
 * the typed text, so a refused edit never costs it.
 */
import { deletePost, updatePost, type PostEntity, type UpdatePostPayload } from '$lib/posts/api';
import { m } from '$lib/paraglide/messages';
import { describeModerationRefusal } from '$lib/moderation/moderationRefusal';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { showToast } from '$lib/stores/toast.svelte';
import {
  forgetOwedWrite,
  isOwedEntryCurrent,
  isTerminalRefusal,
  isWriteOwed,
  listOwedWrites,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';
import { publishPostEdited } from '$lib/posts/postEdit';
import { OWED_POST_REACTION, OWED_POST_VOTE } from '$lib/posts/postSetWritesOwed';

/** Owed kind of a post delete; target is the post id. */
export const OWED_POST_DELETE = 'post-delete';
/** Owed kind of a post edit; target is the post id. */
export const OWED_POST_EDIT = 'post-edit';

interface PostDeletePayload {
  postId: string;
}
interface PostEditPayload {
  postId: string;
  /** The whole edit as the form built it, `base` included (the server's stale guard). */
  update: UpdatePostPayload;
}

/** How a tap that is still waiting ended, for the form that made it: the refusal it was answered with. */
const refusals = new Map<string, unknown>();
/** Taps still waiting for their first attempt, by client id: a delivery of any other entry is a REPLAY. */
const waiting = new Set<string>();

/** Handler of {@link OWED_POST_DELETE}: a post already gone is the state asked for. */
export async function deletePostOwed(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as PostDeletePayload;
  console.log(`[POST-OWED] delete of ${p.postId.slice(0, 8)}`);
  try {
    await deletePost(p.postId);
  } catch (error) {
    if (error instanceof ApiRefusalError && error.status === 404) {
      console.log(`[POST-OWED] ${entry.key}: the post is already gone - settled`);
      return;
    }
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      console.warn(`[POST-OWED] ${entry.key} refused, the post stays: ${String(error)}`);
      refusals.set(entry.clientId, error);
      showToast(describeModerationRefusal(error) ?? m.post_unable_to_delete_post(), 'error');
    }
    throw error;
  }
}

/** Handler of {@link OWED_POST_EDIT}: sends the edit; the answer is drawn only while current. */
export async function editPostOwed(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as PostEditPayload;
  const replay = !waiting.has(entry.clientId);
  console.log(`[POST-OWED] edit of ${p.postId.slice(0, 8)} (${replay ? 'replay' : 'live'})`);
  try {
    const updated = await updatePost(p.postId, p.update);
    if (!isOwedEntryCurrent(userId, entry)) {
      console.debug(`[POST-OWED] ${entry.key}: a newer write stands, its answer is not drawn`);
      return;
    }
    // A live tap's form closes on `sent` and the card draws the answer through the same bus the
    // publish queue's edits use; a replay has no form, the bus alone tells every card.
    publishPostEdited(p.postId, updated);
  } catch (error) {
    if (error instanceof ApiRefusalError && error.status === 404) {
      console.log(
        `[POST-OWED] ${entry.key}: the post is gone, the edit has nothing to apply to - settled`
      );
      return;
    }
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      console.warn(`[POST-OWED] ${entry.key} refused: ${String(error)}`);
      refusals.set(entry.clientId, error);
      // A live form says it itself and is still open on the text; only a replay needs the toast.
      if (replay) showToast(m.post_edit_not_applied({ text: p.update.markdown }), 'error');
    }
    throw error;
  }
}

/** What a tap came to, and the refusal when the server said no (for the form's own sentence). */
export interface PostChangeTap {
  result: SetWriteResult;
  refusal?: unknown;
}

/** Owes `spec` and attempts it; reads back the refusal this tap was answered with, if any. */
async function tap(
  userId: string,
  spec: { kind: string; target: string; payload: unknown }
): Promise<PostChangeTap> {
  const clientId = crypto.randomUUID();
  waiting.add(clientId);
  try {
    const result = await oweAndSend(userId, { ...spec, clientId });
    return result === 'dropped' ? { result, refusal: refusals.get(clientId) } : { result };
  } finally {
    waiting.delete(clientId);
    refusals.delete(clientId);
  }
}

/**
 * Takes a delete: what was owed for the post before (an edit, a reaction, a vote) is forgotten, then
 * the delete is owed and attempted. `sent` and `pending` both mean the post is as good as gone.
 */
export function tapPostDelete(userId: string, postId: string): Promise<PostChangeTap> {
  forgetOwedWrite(userId, OWED_POST_EDIT, postId);
  forgetOwedWrite(userId, OWED_POST_REACTION, postId);
  forgetOwedWrite(userId, OWED_POST_VOTE, postId);
  return tap(userId, {
    kind: OWED_POST_DELETE,
    target: postId,
    payload: { postId } satisfies PostDeletePayload,
  });
}

/** Takes an edit that adds no new file: latest wins per post. */
export function tapPostEdit(
  userId: string,
  postId: string,
  update: UpdatePostPayload
): Promise<PostChangeTap> {
  return tap(userId, {
    kind: OWED_POST_EDIT,
    target: postId,
    payload: { postId, update } satisfies PostEditPayload,
  });
}

/** Whether a delete is owed for `postId`: the card is as good as gone, on screen too. */
export function isPostDeleteOwed(userId: string, postId: string): boolean {
  return isWriteOwed(userId, OWED_POST_DELETE, postId);
}

/**
 * The post as the author left it after an edit still owed: the text and the media the edit keeps laid
 * over the server's copy, so an edit made offline survives a kill ON SCREEN. Pure.
 */
export function applyOwedEditToPost(post: PostEntity, owed: readonly OwedWrite[]): PostEntity {
  let next = post;
  for (const e of owed) {
    if (e.kind !== OWED_POST_EDIT) continue;
    const { update } = e.payload as PostEditPayload;
    next = {
      ...next,
      markdown: update.markdown,
      ...(update.media ? { media: update.media } : {}),
    };
  }
  return next;
}

/** The edit still owed for `postId` (zero or one: latest wins), for the card's overlay. */
export function postEditOwed(userId: string, postId: string): OwedWrite[] {
  return listOwedWrites(userId).filter((e) => e.kind === OWED_POST_EDIT && e.target === postId);
}
