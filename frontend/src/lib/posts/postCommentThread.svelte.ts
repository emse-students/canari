/**
 * ONE PATH FOR WRITING A POST'S COMMENTS, WHEREVER THE THREAD IS SHOWN.
 *
 * A reel is a post (C2), so its comments are the post's: the same rows, the same moderation, the
 * same composer and the same requests. Until 2026-10-19 the only place they were written was
 * `PostCard`, inline; the CanaReels comments sheet (user, 2026-10-19: a reel's comment button opens
 * them over the playing reel, as on Instagram) is a second surface, so the writes live here once.
 *
 * WHERE THE POST IS HELD AND HOW A FAILURE IS SAID STAY WITH EACH SURFACE (`CommentThreadHost`): the
 * card keeps a ledger of its own writes and an inline line, the viewer keeps its array of reels and
 * says a refusal in a toast. What both need - the comment shown before it is sent under a LOCAL id
 * (`pending`), the refusal known before any request, the request behind `assertNotMuted`, the
 * row-by-row rollback - is the class below.
 *
 * A write on one surface is announced to the others showing the same post AS A CHANGE
 * ({@link publishPostComments}, `posts/commentChange.ts`), never as a list - so closing the reel
 * viewer shows the card with the comment just written there, and the card keeps every row it held.
 * Every write keeps the post's `commentCount` (the server's total) in step.
 */
import { SvelteSet } from 'svelte/reactivity';
import {
  addComment,
  fetchComments,
  hideComment as hideCommentApi,
  restoreComment as restoreCommentApi,
  type PostComment,
  type PostEntity,
  type PostMediaRef,
} from '$lib/posts/api';
import { assertNotMuted, cachedMuteStatus } from '$lib/moderation/muteCheck';
import { describeModerationRefusal } from '$lib/moderation/moderationRefusal';
import { publishFailureMessage } from '$lib/posts/publishFailure';
import {
  deleteEffectOf,
  withCommentCountDelta,
  withDescendants,
  type CommentChange,
} from '$lib/posts/commentChange';
import {
  OWED_DELETE_MAX_SEEN,
  tapCommentDelete,
  tapCommentEdit,
  tapCommentLike,
} from '$lib/posts/commentWritesOwed';
import { showToast } from '$lib/stores/toast.svelte';
import { publishPostComments } from '$lib/posts/commentBus';
import { uploadCommentPicture, type PreparedPicture } from '$lib/posts/commentPicture';
import { serverQueuedWrites } from '$lib/stores/appVersionCheck.svelte';
import { imageNotCleanableMessage } from '$lib/utils/imageFormat';
import { isQuotaError } from '$lib/db/outboxBlob';
import { queueComment } from '$lib/posts/publishQueue/queueWrites';
import {
  PERSONAL_COMMENT_IDENTITY,
  commentIdentityFields,
  type CommentIdentity,
} from '$lib/posts/postIdentity';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';

/** What a surface showing a post's comments lends the thread. */
export interface CommentThreadHost {
  /** The signed-in reader. */
  userId(): string;
  /** The post as this surface holds it now. */
  read(): PostEntity;
  /** Replaces this surface's copy of the post. */
  write(next: PostEntity): void;
  /** A write of the comments starts; the card's ledger holds the field until `end`. */
  begin(): void;
  /** That write is over, whichever way it went. */
  end(): void;
  /** An answer replaced the comments outright (an edit, a deletion). */
  answered(): void;
  /** A refusal or a failure, in the reader's words: the card's line, the viewer's toast. */
  fail(message: string): void;
}

/**
 * How a new comment ended: sent, QUEUED (it is on the device and the publish queue sends it: a comment
 * with a picture always, a comment of text when the link is down or got no answer), refused before
 * anything was written, or failed after.
 */
export type CommentOutcome = 'sent' | 'queued' | 'refused' | 'failed';

export { onPostComments, publishPostComments } from '$lib/posts/commentBus';

/** The ids of `rows`, for the membership tests below (not observed by any template). */
function idsOf(rows: readonly PostComment[]): Set<string> {
  return new Set(rows.map((c) => c.id));
}

export { withDescendants } from '$lib/posts/commentChange';

/** Threads asked per page:the server's own default, so a page is one request of the usual size. */
export const COMMENT_PAGE_SIZE = 20;

/**
 * `post` with the rows of a page ADDED: a row already held is kept as it is, never replaced.
 *
 * The held rows are authoritative - they carry the feed row, and every write this device made
 * (a heart tapped while the page was in flight is newer than the page's copy of that comment) - so
 * a page can only bring what was not held, never undo what was. `removed` names the comments taken
 * away on this device: a page read before the deletion answered still carries them.
 */
function withOlderComments(
  post: PostEntity,
  page: PostComment[],
  removed: ReadonlySet<string>
): PostEntity {
  const held = post.comments ?? [];
  const known = idsOf(held);
  // A comment removed here while the page was in flight is in that page's copy: it stays gone.
  const added = page.filter((c) => !known.has(c.id) && !removed.has(c.id));
  return added.length === 0 ? post : { ...post, comments: [...held, ...added] };
}

/** The comments of `post` with `id` replaced by `row` (or removed when `row` is null). */
function withComment(post: PostEntity, id: string, row: PostComment | null): PostEntity {
  const comments = post.comments ?? [];
  return {
    ...post,
    comments: row
      ? comments.map((c) => (c.id === id ? row : c))
      : comments.filter((c) => c.id !== id),
  };
}

/** The comment writes of one surface, over its {@link CommentThreadHost}. */
export class PostCommentThread {
  /**
   * Comments written into the list before the server acknowledged them, by their LOCAL id.
   * `PostComments` withholds every control that would name such an id to the server.
   */
  readonly pending = new SvelteSet<string>();
  /** True while a new comment is on its way, so the composer cannot send it twice. */
  submitting = $state(false);

  constructor(private readonly host: CommentThreadHost) {}

  /** Announces this surface's write to the others showing the same post. */
  private announce(change: CommentChange): void {
    publishPostComments(this.host.read().id, change, this);
  }

  /**
   * Adds a comment (or a reply to `parentId`) of text and/or an ALREADY UPLOADED `media` (the direct
   * way, `addWithPicture`). A picture still to upload is {@link addWithPicture}'s.
   *
   * THE COMMENT IS COMPLETE BEFORE IT IS SENT, so it is shown before it is sent, under a local id
   * listed in `pending`, and `clear` empties the caller's box at that moment. A mute already known
   * refuses before anything moves ('refused', the box keeps the text); a failure afterwards removes
   * ONLY the row this write added ('failed', the caller puts the text back).
   *
   * `identity` is who the comment is written as. The row is drawn as THAT identity at once - an
   * anonymous comment never flashes the writer's name, an association's carries its card - and the
   * request carries the same choice, so the row and the answer cannot disagree about whose it is.
   */
  async add(
    text: string,
    parentId: string | undefined,
    clear: () => void,
    identity: CommentIdentity = PERSONAL_COMMENT_IDENTITY,
    media?: PostMediaRef,
    replyToId?: string
  ): Promise<CommentOutcome> {
    const userId = this.host.userId().trim();
    if ((!text && !media) || !userId) return 'refused';
    if (cachedMuteStatus()?.isMuted) {
      Log.d('PostCommentThread.add', 'refused: the reader is muted');
      this.host.fail(m.post_action_not_allowed());
      return 'refused';
    }

    const pendingId = `pending-${crypto.randomUUID()}`;
    // THE COMMENT'S OWN ID, minted before anything leaves: the request carries it, and the queue
    // holds it if the request gets no answer, so a repeat is one comment (`comment-client-id.ts`).
    // Only an estate that stores it is sent it; an older one would drop it and double a replay.
    const owable = serverQueuedWrites() === true && !media;
    const clientId = crypto.randomUUID();
    const row: PostComment = {
      id: pendingId,
      // The account is withheld from an anonymous or association row, as the server withholds it.
      ...(identity.kind === 'personal' ? { userId } : {}),
      ...(identity.kind === 'anonymous' ? { anonymous: true } : {}),
      ...(identity.kind === 'association' ? { association: { ...identity.association } } : {}),
      text,
      parentId: parentId ?? null,
      ...(replyToId ? { replyToId } : {}),
      likes: [],
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a stamp written once, never observed
      createdAt: new Date().toISOString(),
      ...(media ? { media } : {}),
    };
    this.pending.add(pendingId);
    const before = this.host.read();
    this.host.write(
      withCommentCountDelta({ ...before, comments: [...(before.comments ?? []), row] }, 1)
    );
    // A comment owed at once (the link is known down) empties the box only AFTER the queue holds it
    // (`handToQueue`): a kill in between must not lose the text. Every other path is shown and sent,
    // and the box is empty from here.
    const offline = owable && connectivity.isOffline;
    if (!offline) clear();
    this.submitting = true;

    this.host.begin();
    try {
      if (offline) {
        // The link is known to be down: nothing is asked of it, the comment is owed at once.
        Log.d('PostCommentThread.add', 'the device is offline: the comment is queued, not sent');
        return await this.handToQueue(
          userId,
          pendingId,
          clientId,
          text,
          parentId,
          identity,
          replyToId,
          clear
        );
      }
      await assertNotMuted();
      const result = await addComment(this.host.read().id, {
        ...(owable ? { id: clientId } : {}),
        text,
        parentId,
        ...(replyToId ? { replyToId } : {}),
        media,
        ...commentIdentityFields(identity),
      });
      this.host.write(withComment(this.host.read(), pendingId, result.comment));
      this.announce({ kind: 'upsert', comment: result.comment });
      return 'sent';
    } catch (err) {
      if (owable && isTransportFailure(err)) {
        // NO ANSWER is not a refusal: the request may even have landed, which the client id makes
        // harmless. The text is kept on the device as a queued comment, never handed back.
        Log.w('PostCommentThread.add', `a comment got no answer - queued: ${String(err)}`);
        return await this.handToQueue(
          userId,
          pendingId,
          clientId,
          text,
          parentId,
          identity,
          replyToId,
          clear
        );
      }
      // Two causes wear this sentence: moderation refusing, and `addComment` failing. Only the row
      // this write added goes; the list carries the reader's other writes, which this says nothing about.
      console.error('[post-comments] comment refused', err);
      this.host.write(withCommentCountDelta(withComment(this.host.read(), pendingId, null), -1));
      this.host.fail(publishFailureMessage(err, m.post_unable_to_comment()));
      return 'failed';
    } finally {
      this.host.end();
      this.pending.delete(pendingId);
      this.submitting = false;
    }
  }

  /**
   * Hands a comment that could not be sent to the publish queue under its client id, and takes its
   * provisional row off the thread: the queue's banner is its progress line and the comment arrives
   * in the thread, under the same id, when it lands (`publishPostComments`), as a picture comment's
   * does. A device that cannot hold it (a full disk) keeps nothing queued: the row goes and the
   * caller is told 'failed', which hands the text back to the box. `clear` runs only once it is held.
   */
  private async handToQueue(
    userId: string,
    pendingId: string,
    clientId: string,
    text: string,
    parentId: string | undefined,
    identity: CommentIdentity,
    replyToId: string | undefined,
    clear: () => void
  ): Promise<CommentOutcome> {
    Log.d('PostCommentThread.handToQueue', `queueing comment ${clientId}`);
    this.host.write(withCommentCountDelta(withComment(this.host.read(), pendingId, null), -1));
    try {
      await queueComment(userId, {
        postId: this.host.read().id,
        id: clientId,
        payload: {
          text,
          ...(parentId ? { parentId } : {}),
          ...(replyToId ? { replyToId } : {}),
          ...commentIdentityFields(identity),
        },
      });
      // On the device now: only here is the caller's box emptied.
      clear();
      return 'queued';
    } catch (err) {
      console.error('[post-comments] a comment could not be queued', err);
      this.host.fail(
        isQuotaError(err) ? m.publish_queue_enqueue_storage_full() : m.publish_queue_enqueue_error()
      );
      return 'failed';
    }
  }

  /** Sends a comment from a composer: with a picture it is queued, without one it is shown and sent. */
  send(
    text: string,
    parentId: string | undefined,
    picture: PreparedPicture | undefined,
    clear: () => void,
    identity: CommentIdentity = PERSONAL_COMMENT_IDENTITY,
    replyToId?: string
  ): Promise<CommentOutcome> {
    return picture
      ? this.addWithPicture(text, parentId, picture, clear, identity, replyToId)
      : this.add(text, parentId, clear, identity, undefined, replyToId);
  }

  /**
   * Adds a comment that carries a PICTURE: queued on the device, then sent by the publish queue
   * (`queueComment`) - the picture goes up in resumable parts and the comment follows under its
   * client id, so a weak link or a suspended app never loses it. NO ROW IS DRAWN BEFORE THE SERVER
   * HOLDS IT: the queue's banner is the progress line, and the comment arrives in the thread when it
   * lands (`publishPostComments`). `clear` empties the caller's box once the comment is on the
   * device; a failure to write it (a full disk) keeps everything and says why.
   */
  async addWithPicture(
    text: string,
    parentId: string | undefined,
    picture: PreparedPicture,
    clear: () => void,
    identity: CommentIdentity = PERSONAL_COMMENT_IDENTITY,
    replyToId?: string
  ): Promise<CommentOutcome> {
    const userId = this.host.userId().trim();
    if (!userId) return 'refused';
    if (cachedMuteStatus()?.isMuted) {
      Log.d('PostCommentThread.addWithPicture', 'refused: the reader is muted');
      this.host.fail(m.post_action_not_allowed());
      return 'refused';
    }
    // WHICH WAY THE PICTURE TRAVELS IS DECIDED BY WHAT THE ESTATE SERVES, never by a failure: until
    // `/api/version` advertises `queuedWrites` (production before its deploy - a tester build reaches
    // phones first) the picture is uploaded here and the comment sent with it, as it always was.
    if (serverQueuedWrites() !== true) {
      Log.d(
        'PostCommentThread.addWithPicture',
        `queuedWrites not served (${String(serverQueuedWrites())}): the picture uploads from the thread`
      );
      return this.addDirectWithPicture(text, parentId, picture, clear, identity, replyToId);
    }
    this.submitting = true;
    try {
      await queueComment(userId, {
        postId: this.host.read().id,
        payload: {
          text,
          ...(parentId ? { parentId } : {}),
          ...(replyToId ? { replyToId } : {}),
          ...commentIdentityFields(identity),
        },
        picture: picture.file,
        dims: picture.dims,
      });
      clear();
      return 'queued';
    } catch (err) {
      console.error('[post-comments] a comment with a picture could not be queued', err);
      this.host.fail(
        isQuotaError(err) ? m.publish_queue_enqueue_storage_full() : m.publish_queue_enqueue_error()
      );
      return 'failed';
    } finally {
      this.submitting = false;
    }
  }

  /** The direct way of {@link addWithPicture}: upload the picture, then add the comment carrying it. */
  private async addDirectWithPicture(
    text: string,
    parentId: string | undefined,
    picture: PreparedPicture,
    clear: () => void,
    identity: CommentIdentity,
    replyToId?: string
  ): Promise<CommentOutcome> {
    this.submitting = true;
    let media: PostMediaRef;
    try {
      media = await uploadCommentPicture(picture);
    } catch (err) {
      console.error('[post-comments] the comment picture could not be uploaded', err);
      this.host.fail(imageNotCleanableMessage(err) ?? m.post_comment_media_error());
      return 'failed';
    } finally {
      this.submitting = false;
    }
    return this.add(text, parentId, clear, identity, media, replyToId);
  }

  /**
   * Toggles the reader's heart on a comment. The heart is a membership test on an array this device
   * holds, so it moves on the tap. The write is OWED (`commentWritesOwed.ts`): kept on the device,
   * sent at once, and sent at the reconnect - a kill included - when no answer came. A refusal puts
   * back THIS comment only (the base told the reader why).
   */
  async like(commentId: string): Promise<void> {
    const userId = this.host.userId();
    const previous = (this.host.read().comments ?? []).find((c) => c.id === commentId);
    if (!previous) {
      Log.d('PostCommentThread.like', `unknown comment ${commentId.slice(0, 8)}`);
      return;
    }
    this.host.begin();
    const liked = !previous.likes.includes(userId);
    const likes = liked
      ? [...previous.likes, userId]
      : previous.likes.filter((id) => id !== userId);
    this.host.write(withComment(this.host.read(), commentId, { ...previous, likes }));
    try {
      const result = await tapCommentLike(
        userId,
        this.host.read().id,
        commentId,
        liked,
        (served) => {
          this.host.write(withComment(this.host.read(), commentId, served));
          this.announce({ kind: 'upsert', comment: served });
        }
      );
      Log.d('PostCommentThread.like', `${commentId.slice(0, 8)} ${result}`);
      if (result === 'dropped') {
        this.host.write(withComment(this.host.read(), commentId, previous));
      } else if (result === 'pending') {
        showToast(m.post_comment_owed(), 'info');
      }
    } catch (err) {
      Log.d('PostCommentThread.like failed', err);
      this.host.write(withComment(this.host.read(), commentId, previous));
    } finally {
      this.host.end();
    }
  }

  /**
   * Replaces a comment's text. OWED like the heart: the text shows at once, the write is kept on the
   * device and sent at the reconnect when it got no answer. A refusal puts the old text back and the
   * base says so WITH the typed text, which is never lost.
   */
  async edit(commentId: string, text: string): Promise<void> {
    const userId = this.host.userId();
    const previous = (this.host.read().comments ?? []).find((c) => c.id === commentId);
    if (!previous) {
      Log.d('PostCommentThread.edit', `unknown comment ${commentId.slice(0, 8)}`);
      return;
    }
    this.host.write(withComment(this.host.read(), commentId, { ...previous, text }));
    try {
      const result = await tapCommentEdit(
        userId,
        this.host.read().id,
        commentId,
        text,
        (served) => {
          this.host.answered();
          this.host.write(withComment(this.host.read(), commentId, served));
          this.announce({ kind: 'upsert', comment: served });
        }
      );
      Log.d('PostCommentThread.edit', `${commentId.slice(0, 8)} ${result}`);
      if (result === 'dropped') {
        this.host.write(withComment(this.host.read(), commentId, previous));
      } else if (result === 'pending') {
        showToast(m.post_comment_owed(), 'info');
      }
    } catch (err) {
      Log.d('PostCommentThread.edit failed', err);
      this.host.write(withComment(this.host.read(), commentId, previous));
      this.host.fail(m.post_unable_to_edit_comment());
    }
  }

  /**
   * Hides a comment under this reader's post, or shows it again: the server's answer replaces the
   * row (served as this reader may see it) and is announced to the other surfaces like an edit.
   * Neither changes the comment count: a hidden comment is still a comment.
   */
  async setHidden(commentId: string, hide: boolean): Promise<void> {
    try {
      const postId = this.host.read().id;
      const result = hide
        ? await hideCommentApi(postId, commentId)
        : await restoreCommentApi(postId, commentId);
      this.host.answered();
      this.host.write(withComment(this.host.read(), commentId, result.comment));
      this.announce({ kind: 'upsert', comment: result.comment });
    } catch (err) {
      Log.d('PostCommentThread.setHidden failed', err);
      this.host.fail(
        describeModerationRefusal(err) ??
          (hide ? m.post_unable_to_hide_comment() : m.post_unable_to_restore_comment())
      );
    }
  }

  /**
   * Deletes a comment and what the server took with it. OWED like the heart: the thread under it
   * leaves the screen at once, the write is kept on the device and sent at the reconnect when it got
   * no answer. It carries how many replies were SEEN: if more stand when it leaves, the server
   * refuses and nothing is deleted (a reply nobody read is never destroyed by a delete that waited).
   *
   * The server decides, level by level, what goes (`removedIds`) and what stays as a moderation
   * tombstone (`tombstones`: a moderator's delete that met a reply it does not moderate, lead
   * 2026-11-04) - so this copy applies its answer (`deleteEffectOf`, shared with the replay) and never
   * guesses the thread from the rows it happens to hold, a server older than that answer excepted.
   */
  async remove(commentId: string): Promise<void> {
    const userId = this.host.userId();
    const before = this.host.read();
    const subtree = withDescendants(before.comments ?? [], commentId);
    // An owed delete names every reply it saw, and the server takes a bounded list: a thread beyond
    // it is NOT owed (it would be refused for good and lost silently). Said, nothing is removed.
    if (subtree.size - 1 > OWED_DELETE_MAX_SEEN) {
      console.warn(
        `[COMMENT-OWED] delete of ${commentId.slice(0, 8)} not taken: ${subtree.size - 1} replies exceed ${OWED_DELETE_MAX_SEEN}`
      );
      this.host.fail(m.post_comment_delete_too_many_replies());
      return;
    }
    // The rows leave the screen now; the COUNT moves with the server's answer, so a delete that waits
    // for the network never leaves the count short.
    this.host.write({
      ...before,
      comments: (before.comments ?? []).filter((c) => !subtree.has(c.id)),
    });
    this.noteRemoved([...subtree]);
    try {
      const result = await tapCommentDelete(
        userId,
        before.id,
        commentId,
        {
          seenReplyIds: [...subtree].filter((id) => id !== commentId),
          rowIds: [...subtree],
          counted: (before.comments ?? []).filter(
            (c) => subtree.has(c.id) && c.removedByModeration !== true
          ).length,
        },
        (answer) => {
          this.host.answered();
          const effect = deleteEffectOf(answer, before.comments ?? [], commentId);
          if (effect.skewed) {
            // A server older than the tombstone answers `{ ok: true }` alone. It took the comment and
            // every reply, as it always did, so the same is dropped here - and said, because reaching
            // this line means this app is talking to a server older than itself (version skew).
            console.warn(
              `[VERSION-SKEW] comment delete answered without removedIds - dropped ${effect.gone.length} rows locally`
            );
          }
          Log.d(
            'PostCommentThread.remove',
            `removed=${effect.gone.length} tombstoned=${effect.tombstones.length} comment=${commentId.slice(0, 8)}`
          );
          let post = this.host.read();
          // eslint-disable-next-line svelte/prefer-svelte-reactivity -- as above
          const gone = new Set(effect.gone);
          // The whole subtree left the screen at the tap; the server keeps the rows a MODERATOR's
          // delete may not take (a tombstone's context), so those come back, in their place.
          // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lookups local to this call, never observed
          const shown = new Set((post.comments ?? []).map((c) => c.id));
          // eslint-disable-next-line svelte/prefer-svelte-reactivity -- as above
          const order = new Map((before.comments ?? []).map((c, i) => [c.id, i] as const));
          const kept = (before.comments ?? []).filter(
            (c) => subtree.has(c.id) && !gone.has(c.id) && !shown.has(c.id)
          );
          post = {
            ...post,
            comments: [...(post.comments ?? []), ...kept]
              .filter((c) => !gone.has(c.id))
              .sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity)),
          };
          for (const tombstone of effect.tombstones)
            post = withComment(post, tombstone.id, tombstone);
          this.noteRemoved(effect.gone);
          // A tombstone is not a comment: the server says how many COUNTED rows left.
          this.host.write(withCommentCountDelta(post, -effect.count));
          if (effect.gone.length > 0 || effect.count > 0) {
            this.announce({ kind: 'remove', ids: effect.gone, count: effect.count });
          }
          for (const tombstone of effect.tombstones) {
            this.announce({ kind: 'upsert', comment: tombstone });
          }
        }
      );
      Log.d('PostCommentThread.remove', `${commentId.slice(0, 8)} ${result}`);
      if (result === 'dropped') {
        // Refused: the rows come back (the base told the reader why and shows the served copy).
        this.forgetRemoved([...subtree]);
        this.host.write({ ...this.host.read(), comments: before.comments });
      } else if (result === 'pending') {
        showToast(m.post_comment_owed(), 'info');
      }
    } catch (err) {
      Log.d('PostCommentThread.remove failed', err);
      this.forgetRemoved([...subtree]);
      this.host.write({ ...this.host.read(), comments: before.comments });
      this.host.fail(describeModerationRefusal(err) ?? m.post_unable_to_delete_comment());
    }
  }

  // --- Paging -------------------------------------------------------------------------------------
  // A feed row carries the newest few threads. The rest is read PAGE BY PAGE from
  // `GET /posts/:id/comments` (whole threads, newest first), the cursor being where the last page
  // ended, so a long thread is never read in one go.

  /** Where the last page ended; `undefined` before the first page, `null` once the server said no more. */
  private cursor: number | null | undefined = undefined;
  /** Pages read so far: while any were, a fresher feed row must not cut the thread back (`keepHeld`). */
  private pagesRead = 0;
  /** Comments removed since this thread was drawn (by it, or by another surface it was told of). */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping read only inside this class's methods, never in a template
  private readonly removed = new Set<string>();

  /**
   * Remembers comments that were removed, so a page read BEFORE the removal answered cannot bring
   * them back. `remove` calls it; so does a surface told of another surface's removal.
   */
  noteRemoved(ids: readonly string[]): void {
    for (const id of ids) this.removed.add(id);
  }

  /** Forgets removals that did not stand (the server refused the delete): their rows may be paged again. */
  private forgetRemoved(ids: readonly string[]): void {
    for (const id of ids) this.removed.delete(id);
  }

  /** True while a page is on its way, so the button cannot ask twice. */
  loadingMore = $state(false);
  /** The server's answer to "is there more": `undefined` until a page has told us. */
  hasMore = $state<boolean | undefined>(undefined);

  /** Whether any page was read: the card keeps those rows when its feed row is replaced. */
  get hasPages(): boolean {
    return this.pagesRead > 0;
  }

  /**
   * Reads the next page of older threads and ADDS them. A failure is said (`fail`), never silent: a
   * reader who tapped "older comments" and saw nothing happen would tap again to no effect.
   */
  async loadMore(): Promise<void> {
    if (this.loadingMore || this.hasMore === false) return;
    this.loadingMore = true;
    try {
      const page = await fetchComments(this.host.read().id, {
        cursor: this.cursor,
        limit: COMMENT_PAGE_SIZE,
        order: 'recent',
      });
      this.host.write(withOlderComments(this.host.read(), page.comments, this.removed));
      this.cursor = page.nextCursor;
      this.hasMore = page.hasMore;
      this.pagesRead++;
    } catch (err) {
      Log.d('PostCommentThread.loadMore failed - the thread shown is kept', err);
      this.host.fail(m.post_comment_load_older_error());
    } finally {
      this.loadingMore = false;
    }
  }

  /**
   * `adopted` - the post a fresher feed row produced - with the older rows this thread had read and
   * the row does not carry. A feed row holds only the newest few threads, so adopting it alone would
   * cut the thread the reader had extended back to those few (and move the page under their thumb);
   * the row's own copy of a comment still wins, being the fresher. Nothing is read again.
   */
  keepHeld(before: PostEntity, adopted: PostEntity): PostEntity {
    const carried = idsOf(adopted.comments ?? []);
    const kept = (before.comments ?? []).filter(
      (c) => !carried.has(c.id) && !this.removed.has(c.id)
    );
    return kept.length === 0
      ? adopted
      : { ...adopted, comments: [...(adopted.comments ?? []), ...kept] };
  }
}
