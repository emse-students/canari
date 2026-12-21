/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Post } from './entities/post.entity';
import { sameSideOfReviewCohort } from '../review-cohort';
import { isUnsafeObjectKey, withOwnEntry } from '../common/object-keys';
import { commentNotFoundBody, mutedRefusalBody } from '../common/refusal-codes';
import {
  ANONYMOUS_NOTIFICATION_ACTOR_ID,
  ANONYMOUS_NOTIFICATION_ACTOR_NAME,
  PostNotificationsService,
} from './post-notifications.service';
import { PushService } from '../push/push.service';
import { isAnonymousPoll, recordAnonymousVote } from './anonymous-poll';
import {
  CommentIdentityService,
  commentIdentityOf,
  mayHideComment,
  mayRestoreComment,
  commentRights,
  isHiddenComment,
  mayRemoveAsModerator,
  type StoredComment,
} from './comment-identity';
import {
  countedOutBy,
  idsOfRows,
  planCommentRemoval,
  refuseRemovedByModeration,
  rowsReleasedBy,
} from './comment-removal';
import { forgetCommentNotices, writeComments } from './comment-write';
import {
  claimCommentId,
  commentClientIdVerdict,
  isClaimableCommentId,
  readCommentClaim,
  retireCommentIds,
} from './comment-client-id';
import { announceCampusTrend } from './campus-trend';
import { authorNoticeKind } from './post-activity-notice';
import {
  COMMENT_DELETE_FORBIDDEN,
  COMMENT_CHANGED,
  COMMENT_EDIT_AUTHOR_ONLY,
  COMMENT_HIDE_FORBIDDEN,
  COMMENT_RESTORE_FORBIDDEN,
} from '../spaces/bde-moderation';
import { journalModerationAct, staffCapacity } from '../moderation/moderation-journal';
import { PostMediaRetentionService, commentMediaIds } from './post-media-retention.service';
import { isExpiredPost } from './reel.constants';
import { resolveReplyToId } from './comment-reply-target';
import { servedThreadIds } from './comment-page';
import {
  reactionContent,
  reactionTypeToEmoji,
  commentContent,
  replyContent,
  mentionContent,
  previewOf,
} from '../push/push-content';
import { postAreaRefusal } from '../common/post-refusal-codes';

/** Handles reactions, comments, polls, and form submissions on posts. */
@Injectable()
export class PostInteractionsService {
  private readonly logger = new Logger(PostInteractionsService.name);

  constructor(
    @InjectRepository(Post) private readonly postRepo: Repository<Post>,
    private readonly notifications: PostNotificationsService,
    private readonly push: PushService,
    private readonly mediaRetention: PostMediaRetentionService,
    private readonly identity: CommentIdentityService
  ) {}

  /**
   * Copies a reactions map into a null-prototype object to prevent prototype-pollution
   * attacks where a user ID like "__proto__" could shadow Object properties.
   *
   * @see isUnsafeObjectKey - the list this spelled out, which differed from the three other copies.
   */
  private sanitizeReactions(
    raw: Record<string, string> | null | undefined
  ): Record<string, string> {
    const out = Object.create(null) as Record<string, string>;
    if (!raw || typeof raw !== 'object') return out;
    for (const key of Object.keys(raw)) {
      if (isUnsafeObjectKey(key)) continue;
      out[key] = raw[key];
    }
    return out;
  }

  /**
   * Sets or replaces the reaction emoji for a user on a post (one reaction per user).
   *
   * @param opened the row the route's gate (`PostsService.assertVisible`) just loaded, so the post
   *   is read once per reaction; read here when absent.
   */
  async addReaction(postId: string, userId: string, reactionType: string, opened?: Post) {
    if (isUnsafeObjectKey(userId)) {
      throw new BadRequestException(postAreaRefusal('USER_ID_INVALID'));
    }
    const post = opened ?? (await this.postRepo.findOne({ where: { id: postId } }));
    // A reel past its expiry is dead to every reader until the worker removes it; a reaction on it
    // would be content nobody can ever see.
    if (!post || isExpiredPost(post))
      throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    const reactions = this.sanitizeReactions(post.reactions);
    const isNew = !reactions[userId];
    reactions[userId] = reactionType;
    post.reactions = reactions;
    await this.postRepo.save(post);

    // Notify post author of a new reaction (not for self-reactions or changes), never across the
    // review cohort's boundary (review-cohort.ts), and for an entity's post only while its writer
    // is still a member there (`postAuthorIsTold`, 2026-11-14).
    if (
      isNew &&
      post.authorId &&
      post.authorId !== userId &&
      sameSideOfReviewCohort(userId, post.authorId)
    ) {
      void (async () => {
        try {
          if (!(await this.notifications.postAuthorIsTold(postId))) return;
          const actorName = await this.notifications.resolveActorName(userId);
          // ONE NOTIFICATION PER POST, never counted (owner, 2026-11-14): it alerts when the post had
          // no unread row, and updates silently otherwise. THE ACTOR'S FACE, AND THE EMOJI RATHER
          // THAN THE STORED LABEL (user, 2026-10-08 - six faceless "a réagi Marteau" for one post).
          await this.notifications.notifyPostActivity({
            recipientId: post.authorId,
            type: 'reaction',
            postId,
            actorId: userId,
            actorName,
            text: reactionType,
            content: (others) =>
              reactionContent(
                actorName,
                reactionTypeToEmoji(reactionType),
                { kind: 'user', userId },
                others
              ),
          });
        } catch (e) {
          this.logger.warn(
            `[NOTIFY] reaction notification failed for post.authorId=${post.authorId}`,
            e
          );
        }
      })();
    }

    // A NEW reaction only - changing the emoji is not news: this write may make the post take off.
    if (isNew) this.evaluateTrend(post.id);

    return { ok: true, reactions: post.reactions };
  }

  /**
   * Fire-and-forget, after a new reaction or a comment is stored: CAMPUS TRENDS (engagement WP-10) -
   * this write may be the one that makes the post take off. Friends' activity is no longer a
   * notification of its own (owner, 2026-11-10): the followed people who reacted are NAMED in the
   * trend instead (`campus-trend.ts`). The act is already stored; a failure is logged, nothing else.
   */
  private evaluateTrend(postId: string): void {
    void announceCampusTrend(
      { manager: this.postRepo.manager, notifications: this.notifications },
      postId
    ).catch((e: unknown) => {
      this.logger.warn(`[TREND] post=${postId.slice(0, 8)} not told: ${String(e)}`);
    });
  }

  /** Removes the user's reaction from a post. */
  async removeReaction(postId: string, userId: string) {
    if (isUnsafeObjectKey(userId)) {
      throw new BadRequestException(postAreaRefusal('USER_ID_INVALID'));
    }
    const post = await this.postRepo.findOne({ where: { id: postId } });
    if (!post) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    const reactions = this.sanitizeReactions(post.reactions);
    delete reactions[userId];
    post.reactions = reactions;
    await this.postRepo.save(post);
    return { ok: true, reactions: post.reactions };
  }

  /**
   * Appends a comment to a post. Fires notifications fire-and-forget style: the post author gets
   * a "comment" notification; the parent comment author gets a "reply".
   *
   * `data.anonymous` / `data.associationId` say who the comment speaks as (`comment-identity.ts`).
   * The caller has already checked the right to speak for an association. EITHER WAY the REAL
   * `userId` is stored - mute, report and erasure act on the account - but then NO NAME is: a
   * name in `post.comments` would reach every reader of the array. Notifications are masked HERE,
   * at the write, because a notification row has no read-time shaping.
   *
   * @returns the comment as its writer is to see it.
   */
  async addComment(
    postId: string,
    data: {
      userId: string;
      /** The client's id for the comment (`comment-client-id.ts`); absent: the server mints it. */
      id?: string;
      text?: string;
      parentId?: string;
      /** The reply this one answers, inside the thread `parentId` heads (`comment-reply-target.ts`). */
      replyToId?: string;
      media?: any;
      anonymous?: boolean;
      associationId?: string;
    },
    isGlobalAdmin = false
  ) {
    const post = await this.postRepo.findOne({ where: { id: postId } });
    if (!post || isExpiredPost(post))
      throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));

    // The picture must be the writer's own upload: deleting this comment releases the blob it names.
    if (data.media?.mediaId) {
      await this.mediaRetention.assertOwnMedia(
        data.userId,
        [String(data.media.mediaId)],
        'comment'
      );
    }

    const { anonymous, associationId } = commentIdentityOf(data);
    const masked = anonymous || !!associationId;

    let displayName: string | null = null;
    let firstName: string | null = null;
    let lastName: string | null = null;
    if (!masked) {
      try {
        const rows: any[] = await this.postRepo.manager.query(
          `SELECT "displayName", "firstName", "lastName" FROM users WHERE id = $1 LIMIT 1`,
          [data.userId]
        );
        if (rows[0]) {
          ({ displayName = null, firstName = null, lastName = null } = rows[0]);
        }
      } catch {
        /* non-fatal */
      }
    }

    const comment: Record<string, unknown> & { id: string } = {
      id: data.id ?? crypto.randomUUID(),
      userId: data.userId,
      ...(masked ? {} : { displayName, firstName, lastName }),
      ...(anonymous ? { anonymous: true } : {}),
      ...(associationId ? { associationId } : {}),
      text: data.text ?? '',
      parentId: data.parentId ?? null,
      likes: [] as string[],
      createdAt: new Date().toISOString(),
      ...(data.media ? { media: data.media } : {}),
    };
    // The parent is read under the post's lock, with the append: a moderation delete that lands
    // first is seen here, never overwritten by this write (`writeComments`).
    const { parent, replay } = await writeComments(
      this.postRepo.manager,
      postId,
      async (existing, m) => {
        // EVERY comment's id is claimed under the lock, from durable state: one row for the id
        // across EVERY post (`comment-client-id.ts`). A server-minted id is always free, so its
        // verdict is `create`; a client's decides between a replay, a 409 and a 410.
        const claim = await claimCommentId(m, comment.id, postId, data.userId);
        const held = existing.find((c) => c.id === comment.id) ?? null;
        if (commentClientIdVerdict({ claim, held }, postId, data.userId) === 'replay') {
          return { result: { parent: undefined, replay: held as StoredComment } };
        }
        const found = data.parentId ? existing.find((c) => c.id === data.parentId) : undefined;
        if (data.parentId) {
          if (!found) throw new NotFoundException(postAreaRefusal('PARENT_COMMENT_NOT_FOUND'));
          refuseRemovedByModeration(found, 'reply');
          // Enforce max nesting depth of 3 to prevent DoS via deeply nested threads.
          let depth = 1;
          let current: StoredComment | undefined = found;
          while (current?.parentId) {
            const parentId: string = current.parentId;
            current = existing.find((c) => c.id === parentId);
            depth++;
            if (depth >= 3) throw new BadRequestException(postAreaRefusal('COMMENT_NESTING_LIMIT'));
          }
        }
        const replyToId = resolveReplyToId(existing, data.parentId, data.replyToId);
        if (replyToId) comment.replyToId = replyToId;
        return { next: [...existing, comment], result: { parent: found, replay: undefined } };
      },
      { requirePublished: true }
    ); // a scheduled post takes no comment: decided under the lock, DB clock
    if (replay) {
      // NOTHING IS APPENDED AND NOBODY IS NOTIFIED AGAIN: the first request did both.
      this.logger.log(
        `[COMMENT-CREATE] comment ${String(replay.id).slice(0, 8)} sent again: answered from its row`
      );
      const [servedAgain] = await this.identity.serve([replay], post, {
        viewerId: data.userId,
        isGlobalAdmin,
      });
      return { ok: true, comment: servedAgain };
    }
    post.comments = [...(post.comments ?? []), comment];

    // Fire-and-forget: notify the post author (also for an association post), the parent comment
    // author, and mentioned users.
    // Each recipient is isolated in its own try/catch so that a DB failure for one
    // recipient does not prevent the others from being notified.
    void (async () => {
      const text = data.text ?? (data.media ? '📷 Image' : '');
      const preview = previewOf(text);
      // The stored row keeps its mention tokens for the app to resolve; a push cannot.
      const pushPreview = await this.notifications.renderMentionsForPush(preview);
      // WHO THE NOTICE SAYS IT IS FROM: nobody for an anonymous comment, the association for an
      // association's. The real id still keeps the writer out of their own notices below.
      let actorId = data.userId;
      let actorName: string;
      if (anonymous) {
        actorId = ANONYMOUS_NOTIFICATION_ACTOR_ID;
        actorName = ANONYMOUS_NOTIFICATION_ACTOR_NAME;
      } else if (associationId) {
        actorId = ANONYMOUS_NOTIFICATION_ACTOR_ID;
        actorName = await this.associationName(associationId);
      } else {
        actorName = await this.notifications.resolveActorName(data.userId);
      }
      const alreadyNotified = new Set<string>([data.userId]);
      const notify = (recipientId: string, type: 'reply' | 'mention') =>
        this.notifications.createNotification({
          recipientId,
          type,
          postId,
          actorId,
          actorName: masked ? actorName : undefined,
          text: preview,
          commentId: comment.id,
          skipPush: true,
        });
      const pushContentFor = {
        reply: replyContent,
        mention: mentionContent,
      };
      const send = async (recipientId: string, type: 'comment' | 'reply' | 'mention') => {
        // Never across the review cohort's boundary (review-cohort.ts), whatever names the
        // recipient: the post's author, the parent's, or a mention in the text.
        if (!sameSideOfReviewCohort(data.userId, recipientId)) {
          this.logger.log(`[NOTIFY] ${type} not sent: across the review cohort's boundary`);
          return;
        }
        if (type === 'comment') {
          // ONE NOTIFICATION PER POST, never counted (owner, 2026-11-14): the post's author is told
          // of every comment, alerting only when the post had no unread row.
          await this.notifications.notifyPostActivity({
            recipientId,
            type,
            postId,
            actorId,
            actorName,
            text: preview,
            commentId: comment.id,
            content: (others) => commentContent(actorName, pushPreview, undefined, others),
            pushData: { commentId: comment.id },
          });
          return;
        }
        await notify(recipientId, type);
        // Replies and mentions are never counted (`PUSH_BUDGET`); asked all the same, so the one
        // table stays the one answer.
        const [pushTo] = await this.notifications.withinPushBudget(type, [recipientId]);
        if (!pushTo) return;
        await this.push.notifyContent(recipientId, pushContentFor[type](actorName, pushPreview), {
          type: 'social',
          postId,
          commentId: comment.id,
        });
      };

      // The parent comment's association holders, read ONCE for both uses below: the author's notice
      // kind (a reply to a comment spoken for an association the author holds) and the reply's
      // recipients. null = unreadable or no association.
      let parentHolders: string[] | null = null;
      if (parent?.associationId) {
        try {
          parentHolders = await this.identity.holdersOf(parent.associationId);
        } catch (e) {
          this.logger.warn(
            `[NOTIFY] holders of association ${String(parent.associationId)} unreadable: the author's notice stays a comment and the reply goes to no holder`,
            e
          );
        }
      }

      if (post.authorId && !alreadyNotified.has(post.authorId)) {
        // A reply to the author's own comment, or a mention of them, rings of its own and is never
        // folded into the post's live notification (owner, 2026-11-15); the rest keeps the fold.
        const kind = authorNoticeKind({
          authorId: post.authorId,
          parentWriterId: parent?.userId,
          authorHoldsParentAssociation: parentHolders?.includes(post.authorId) ?? false,
          mentionedIds: data.text ? this.notifications.resolveMentionedUserIds(data.text) : [],
        });
        try {
          // The post's comment notice reaches an entity post's writer only while they are still a
          // member there (2026-11-14); a reply to their own comment or a mention of them is theirs
          // as that writer, under those rules, whatever the post.
          if (kind === 'comment' && !(await this.notifications.postAuthorIsTold(postId))) {
            this.logger.log(
              `[NOTIFY] post=${postId.slice(0, 8)} author notice not sent: no longer a member of its entity`
            );
          } else {
            alreadyNotified.add(post.authorId);
            this.logger.log(
              `[NOTIFY] post=${postId.slice(0, 8)} author notice kind=${kind} ` +
                (kind === 'comment'
                  ? '(folded into the post activity notification)'
                  : '(targets the author: rings of its own, outside the fold)')
            );
            await send(post.authorId, kind);
          }
        } catch (e) {
          this.logger.warn(
            `[NOTIFY] comment notification failed for post.authorId=${post.authorId}`,
            e
          );
        }
      }

      if (parent) {
        // A reply to an association's comment reaches everyone who speaks for it; to an anonymous
        // one, the real account behind it - the replier never learns who that is.
        let recipients: string[] = parent?.userId ? [parent.userId] : [];
        if (parent?.associationId) recipients = parentHolders ?? [];
        // A reply pushes ITS text: only to who may read this post's comments, through the same gate
        // as a mention (`'COMMENT'`) - a named reader whose comments are withheld (owner,
        // 2026-11-04), or a parent's writer who has lost the post since, is told nothing. The post's
        // author, above, needs no gate: authorship is a door of its own, never a grant.
        try {
          recipients = await this.notifications.mentionRecipientsOf(
            post,
            data.userId,
            recipients.filter((id) => !alreadyNotified.has(id)),
            'COMMENT'
          );
        } catch (e) {
          this.logger.warn(`[NOTIFY] reply recipients of post=${postId} unreadable`, e);
          recipients = [];
        }
        for (const recipientId of recipients) {
          if (alreadyNotified.has(recipientId)) continue;
          alreadyNotified.add(recipientId);
          try {
            await send(recipientId, 'reply');
          } catch (e) {
            this.logger.warn(
              `[NOTIFY] reply notification failed for parent.userId=${recipientId}`,
              e
            );
          }
        }
      }

      // Mention notifications - only to who may open the post, with no block with the writer: the
      // read's gate (`mentionRecipientsOf`), so a mention never pushes this text past it.
      if (data.text) {
        let mentionedIds: string[] = [];
        try {
          mentionedIds = await this.notifications.mentionRecipientsOf(
            post,
            data.userId,
            this.notifications
              .resolveMentionedUserIds(data.text)
              .filter((id) => !alreadyNotified.has(id)),
            'COMMENT'
          );
        } catch (e) {
          this.logger.warn(`[NOTIFY] mention recipients of post=${postId} unreadable`, e);
        }
        for (const recipientId of mentionedIds) {
          if (alreadyNotified.has(recipientId)) continue;
          alreadyNotified.add(recipientId);
          try {
            await send(recipientId, 'mention');
          } catch (e) {
            this.logger.warn(
              `[NOTIFY] mention notification failed for recipientId=${recipientId}`,
              e
            );
          }
        }
      }
    })().finally(() => {
      // Only once the comment's own notices are written: a reader this comment answers or mentions
      // has a row for the post by then, so a trend it makes is not told to them on top.
      this.evaluateTrend(post.id);
    });

    const [served] = await this.identity.serve([comment], post, {
      viewerId: data.userId,
      isGlobalAdmin,
    });
    return { ok: true, comment: served };
  }

  /** The association's display name for a notice, or a neutral word when it cannot be read. */
  private async associationName(associationId: string): Promise<string> {
    try {
      const rows: { name: string }[] = await this.postRepo.manager.query(
        `SELECT name FROM associations WHERE id = $1`,
        [associationId]
      );
      if (rows[0]?.name) return rows[0].name;
      this.logger.warn(`[NOTIFY] association ${associationId} has no name row`);
    } catch (e) {
      this.logger.warn(`[NOTIFY] association ${associationId} name unreadable`, e);
    }
    return ANONYMOUS_NOTIFICATION_ACTOR_NAME;
  }

  /**
   * Toggles a like on a comment - adds the userId if not present, removes it if already liked. A
   * moderation tombstone takes none (409 `COMMENT_REMOVED_BY_MODERATION`).
   *
   * THE MUTE IS JUDGED BY STATE, never by the message: a muted caller (`opts.muted`) who does not
   * like the comment yet would ADD a like, which the mute refuses (403, decision 9); one who already
   * likes it would only take it back, which adds nothing and goes through - the rationale of
   * `removeReaction`. The state is read under the comment write's own lock, so it is the one the
   * toggle acts on.
   */
  async likeComment(
    postId: string,
    commentId: string,
    userId: string,
    isGlobalAdmin = false,
    opts: { muted?: boolean; liked?: boolean } = {}
  ) {
    const post = await this.postRepo.findOne({ where: { id: postId } });
    if (!post) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    const comment = await writeComments(this.postRepo.manager, postId, (comments) => {
      const found = comments.find((c) => c.id === commentId);
      if (!found) throw new NotFoundException(commentNotFoundBody());
      refuseRemovedByModeration(found, 'like');
      const likes = (found.likes as string[] | undefined) ?? [];
      const holds = likes.includes(userId);
      // `liked` is the state wanted (an owed write replayed twice lands once); absent it toggles.
      const want = opts.liked ?? !holds;
      if (opts.muted && want && !holds) {
        throw new ForbiddenException(mutedRefusalBody());
      }
      const liked = {
        ...found,
        likes: want ? (holds ? likes : [...likes, userId]) : likes.filter((id) => id !== userId),
      };
      return { next: comments.map((c) => (c === found ? liked : c)), result: liked };
    });
    const [served] = await this.identity.serve([comment], post, {
      viewerId: userId,
      isGlobalAdmin,
    });
    return { ok: true, comment: served };
  }

  /**
   * Updates the text of a comment. `commentRights` says who: its author only - the writer of an
   * ordinary or an anonymous comment, any holder of `POST_AS_ASSO` for an association's (owner,
   * 2026-11-02). Anyone else - a moderator of the post, the platform admin, any other reader - is
   * refused 403 `COMMENT_EDIT_AUTHOR_ONLY`: never a 401, which may log a user out.
   */
  async editComment(
    postId: string,
    commentId: string,
    userId: string,
    text: string,
    isGlobalAdmin = false
  ) {
    const post = await this.postRepo.findOne({ where: { id: postId } });
    if (!post) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    const comment = await writeComments(this.postRepo.manager, postId, async (comments) => {
      const found = comments.find((c) => c.id === commentId);
      if (!found) throw new NotFoundException(commentNotFoundBody());
      const viewer = await this.identity.viewerFor([found], {
        viewerId: userId,
        isGlobalAdmin,
        postId,
      });
      if (!commentRights(found, viewer).canEdit) {
        this.logger.warn(
          `[PERM] comment edit refused: not its author user=${userId.slice(0, 8)} post=${postId.slice(0, 8)} moderator=${viewer.isModerator}`
        );
        throw new ForbiddenException({
          statusCode: 403,
          code: COMMENT_EDIT_AUTHOR_ONLY,
          message: "Only a comment's author may change its text",
        });
      }
      // Served as "(modifie)" - the client had no way to tell an edited comment from the original.
      const edited = { ...found, text, editedAt: new Date().toISOString() };
      return { next: comments.map((c) => (c === found ? edited : c)), result: edited };
    });
    const [served] = await this.identity.serve([comment], post, {
      viewerId: userId,
      isGlobalAdmin,
    });
    return { ok: true, comment: served };
  }

  /**
   * HIDES a comment under a post the caller publishes (owner, 2026-11-15, decision 5): the author of
   * a personal post, or a `POST_AS_ASSO` holder for an association's. Never a delete - the row, its
   * likes, its replies and its media stay, only what is SERVED changes (`serveComment`: a trace for
   * every reader but the writer, who reads their own words, and those who may restore it). Silent
   * (decision 15): the writer is not told, and no moderation notice applies - this is the place
   * owner's lighter act, not moderation. The rights are `mayHideComment`, asked under the lock.
   *
   * @throws ForbiddenException 403 `COMMENT_HIDE_FORBIDDEN` when the caller may not.
   */
  hideComment(postId: string, commentId: string, userId: string, isGlobalAdmin = false) {
    return this.setCommentHidden(postId, commentId, userId, isGlobalAdmin, true);
  }

  /**
   * Shows a hidden comment again - the publisher's own hide: the publisher or a moderator of the
   * comment (the platform admin included); an auto-hide (five reports): a moderator only
   * (`mayRestoreComment`). Silent either way.
   * Pending reports on it stay for review.
   *
   * @throws ForbiddenException 403 `COMMENT_RESTORE_FORBIDDEN` when the caller may not.
   */
  restoreComment(postId: string, commentId: string, userId: string, isGlobalAdmin = false) {
    return this.setCommentHidden(postId, commentId, userId, isGlobalAdmin, false);
  }

  /** The one write of the hidden mark, for both directions; idempotent (a repeat changes nothing). */
  private async setCommentHidden(
    postId: string,
    commentId: string,
    userId: string,
    isGlobalAdmin: boolean,
    hide: boolean
  ) {
    const post = await this.postRepo.findOne({ where: { id: postId } });
    if (!post) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    const { comment, changed } = await writeComments(
      this.postRepo.manager,
      postId,
      async (comments, m) => {
        const found = comments.find((c) => c.id === commentId);
        if (!found) throw new NotFoundException(commentNotFoundBody());
        const viewer = await this.identity.viewerFor([found], {
          viewerId: userId,
          isGlobalAdmin,
          postId,
          post,
        });
        // Rights first, then the idempotent no-op: a caller who may not is refused (403) whatever
        // the state, so the answer never tells them whether the comment is hidden.
        if (hide ? !mayHideComment(found, viewer) : !mayRestoreComment(found, viewer)) {
          this.logger.warn(
            `[PERM] comment ${hide ? 'hide' : 'restore'} refused user=${userId.slice(0, 8)} post=${postId.slice(0, 8)} comment=${commentId.slice(0, 12)}`
          );
          throw new ForbiddenException({
            statusCode: 403,
            code: hide ? COMMENT_HIDE_FORBIDDEN : COMMENT_RESTORE_FORBIDDEN,
            message: hide
              ? "Only the post's publisher may hide a comment under it"
              : 'You may not show this comment again',
          });
        }
        // Already in the asked state: nothing to write, and nothing to say.
        if (isHiddenComment(found) === hide) return { result: { comment: found, changed: false } };
        const { hidden: _was, ...rest } = found;
        const marked: StoredComment = hide
          ? { ...found, hidden: { by: 'author', at: new Date().toISOString() } }
          : rest;
        // Journaled in this transaction (decision 13). The capacity: a hide is always the place
        // owner's (`mayHideComment`); a restore is a moderator's for an auto-hide (`by: 'reports'`),
        // else the owner's when the caller publishes the post, else the moderator's.
        const asOwner = viewer.isPostPublisher === true && found.hidden?.by !== 'reports';
        await journalModerationAct(m, {
          act: hide ? 'comment_hidden' : 'comment_restored',
          capacity: hide || asOwner ? 'owner' : staffCapacity(isGlobalAdmin),
          actorId: userId,
          target: { kind: 'comment', id: commentId, postId },
        });
        return {
          next: comments.map((c) => (c === found ? marked : c)),
          result: { comment: marked, changed: true },
        };
      }
    );
    if (changed) {
      this.logger.log(
        `[MODERATION] comment ${hide ? 'hidden' : 'restored'} by user=${userId.slice(0, 8)} post=${postId.slice(0, 8)} comment=${commentId.slice(0, 12)}`
      );
    }
    const [served] = await this.identity.serve([comment], post, {
      viewerId: userId,
      isGlobalAdmin,
    });
    return { ok: true, comment: served };
  }

  /**
   * THE QUEUE'S DELETE OF A COMMENT IT QUEUED, whether or not its add landed (`POST
   * /posts/:postId/comments/:commentId/withdraw`): the id is retired FIRST, so an add still on its
   * way is refused (410) or removes itself; then the writer's own comment, if one holds the id, is
   * deleted through {@link deleteComment}, and the picture the queue uploaded is deleted unless a
   * live row cites it. Only ever the caller's own comment, admin or not. Every step is idempotent.
   *
   * No held-back release as for a post: a comment's picture released by its delete is no longer
   * `archive`, so media-service refuses the deletion and the idle sweep ends it instead.
   *
   * @returns `deleted: true` when a comment was removed, `false` when there was none.
   * @throws ConflictException when the id is another writer's or another post's (nothing is retired).
   * @throws GoneException when moderation already removed the comment: there is nothing to take back.
   *
   * NEVER A 404: a post or a comment that is gone is answered `ok`, never refused. The client reads a BARE
   * 404 on this route as "the estate does not serve it" (`takeBackQueuedWrite`).
   */
  async withdrawComment(
    postId: string,
    commentId: string,
    userId: string,
    mediaIds: string[] = []
  ): Promise<{ ok: true; deleted: boolean }> {
    // The route's comment id is opaque (other routes carry server-minted ids): only a client-minted
    // uuid can have been queued, so anything else is not a thing this route can take back.
    if (!isClaimableCommentId(commentId)) {
      throw new BadRequestException(postAreaRefusal('COMMENT_ID_NOT_QUEUED'));
    }
    // THE CHECK AND THE RETIREMENT ARE ONE LOCKED STEP: an add of this id holds the same post lock
    // for its own claim and append (`addComment`), so either it landed first - and is seen here, then
    // deleted - or it comes after the retirement and is refused (410). Two plain reads around an
    // unlocked write left a window where an add committed after the second read and survived.
    let row: StoredComment | null;
    try {
      row = await writeComments(this.postRepo.manager, postId, async (comments, m) => {
        const held = comments.find((c) => c.id === commentId) ?? null;
        // The claim names the writer even when moderation blanked the row's own `userId`.
        const claim = await readCommentClaim(m, commentId);
        if (claim && (claim.postId !== postId || claim.userId !== userId)) {
          this.logger.warn(
            `[COMMENT-WITHDRAW] comment ${commentId.slice(0, 8)}: another writer's or post's id - refused`
          );
          throw new ConflictException(postAreaRefusal('COMMENT_ID_NOT_YOURS'));
        }
        if (held?.removedByModeration === true) {
          this.logger.log(
            `[COMMENT-WITHDRAW] comment ${commentId.slice(0, 8)}: removed by moderation`
          );
          throw new GoneException(postAreaRefusal('COMMENT_ID_REMOVED_BY_MODERATION'));
        }
        if (held && held.userId !== userId) {
          this.logger.warn(
            `[COMMENT-WITHDRAW] comment ${commentId.slice(0, 8)}: another writer's id - refused`
          );
          throw new ConflictException(postAreaRefusal('COMMENT_ID_ANOTHER_WRITER'));
        }
        await retireCommentIds(m, postId, [{ id: commentId, userId }]);
        return { result: held };
      });
    } catch (e) {
      // The post is gone: no add can land on it any more, so there is nothing to retire.
      if (!(e instanceof NotFoundException)) throw e;
      this.logger.log(`[COMMENT-WITHDRAW] comment ${commentId.slice(0, 8)}: its post is gone`);
      row = null;
    }
    if (row) {
      try {
        await this.deleteComment(postId, commentId, userId, false);
      } catch (e) {
        // The delete is a second transaction: the comment (its writer deleted it) or its post went in
        // between. Either way the row this call saw is gone, which is what the withdrawal asked for -
        // an answer, never a 404, which the client reads as "this route is not served" (a rolled-back
        // estate). Anything else is the failure it is.
        if (!(e instanceof NotFoundException)) throw e;
        this.logger.log(
          `[COMMENT-WITHDRAW] comment ${commentId.slice(0, 8)}: gone before its delete ran (${e.message})`
        );
      }
    }
    const media = await this.mediaRetention.deleteWithdrawnMedia(userId, mediaIds);
    this.logger.log(
      `[COMMENT-WITHDRAW] comment ${commentId.slice(0, 8)}: ${row ? 'deleted' : 'no row'}, the id is retired; media ${media.deleted} deleted, ${media.absent} gone, ${media.cited} cited, ${media.refused} refused`
    );
    return { ok: true, deleted: !!row };
  }

  /**
   * Removes a comment and its descendants, for whoever `commentRights` lets: the writer (any
   * association holder for its own), a platform admin, or a moderator of this post whose publisher
   * it moderates (owner, 2026-11-03).
   *
   * WHAT GOES WITH IT is `planCommentRemoval` (`comment-removal.ts`), shared with the moderation
   * route: the writer's own delete takes every descendant, as it always took its replies; a
   * MODERATOR's takes each descendant it may itself delete, and leaves a tombstone where a reply it
   * may not (an institution's, another BDE's) must keep its context (lead, 2026-11-04).
   *
   * `precondition` is what an OWED delete (tapped offline, REPLAYED later) carries: the ids of the
   * replies its writer SAW under the comment. A reply this reader is served (the page's own walk
   * with the reader's own blocks - the page's own rule, so a reply of a blocked account the writer never
   * saw does not count) that is not among them arrived, or was never loaded, since: the delete is refused
   * 409 `COMMENT_CHANGED` and nothing is written - a reply the writer never saw is not theirs to destroy.
   * A moderation tombstone names nobody and is exempt. Judged on the rows read under the lock, so a reply
   * landing meanwhile cannot slip by. Absent (a live delete, and every client before the owed writes),
   * the delete is as it always was.
   * @returns `removedIds` (every row gone) and `tombstone` (the comment's served trace, when one was
   *   left) - what the client needs to update its list without re-reading it.
   */
  async deleteComment(
    postId: string,
    commentId: string,
    userId: string,
    isAdmin = false,
    precondition?: { seenReplyIds: readonly string[]; blockedIds: readonly string[] }
  ) {
    const post = await this.postRepo.findOne({ where: { id: postId } });
    if (!post) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    const { plan, asWriter } = await writeComments(
      this.postRepo.manager,
      postId,
      async (comments, m) => {
        const comment = comments.find((c) => c.id === commentId);
        if (!comment) throw new NotFoundException(commentNotFoundBody());
        // The moderator half is asked of THIS post, and of each publisher the delete meets - on the
        // rows read under the lock, so a reply that landed meanwhile is judged too.
        const viewer = await this.identity.viewerFor(comments, {
          viewerId: userId,
          isGlobalAdmin: isAdmin,
          postId,
        });
        const rights = commentRights(comment, viewer);
        if (!rights.canDelete) {
          this.logger.warn(
            `[PERM] comment delete refused user=${userId.slice(0, 8)} post=${postId.slice(0, 8)} moderator=${viewer.isModerator}`
          );
          // A moderator of the post refused for WHO publishes the comment: the moderation refusal, typed.
          if (viewer.isModerator) {
            await this.identity.refuseModeration(userId, {
              kind: 'comment',
              id: commentId,
              postId,
            });
          }
          throw new ForbiddenException({
            statusCode: 403,
            code: COMMENT_DELETE_FORBIDDEN,
            message: 'You may not delete this comment',
          });
        }
        // The writer's delete is not moderation: it takes its whole subtree, as it always did.
        const writer = rights.canEdit;
        const planned = planCommentRemoval(
          comments,
          commentId,
          writer ? () => true : (c) => mayRemoveAsModerator(c, viewer),
          new Date().toISOString()
        );
        if (precondition) {
          const seen = new Set(precondition.seenReplyIds);
          const blocked = new Set(precondition.blockedIds);
          // Served = reachable from the comment through shown replies, by the page's own walk.
          const served = servedThreadIds(
            comments as Parameters<typeof servedThreadIds>[0],
            commentId,
            blocked
          );
          const unseen = [...planned.removed, ...planned.tombstoned.map((t) => t.before)].filter(
            (c) =>
              c.id !== commentId &&
              c.removedByModeration !== true &&
              !seen.has(c.id) &&
              served.has(c.id)
          );
          if (unseen.length > 0) {
            this.logger.warn(
              `[OWED] comment delete refused: ${unseen.length} reply(ies) not seen by the writer post=${postId.slice(0, 8)}`
            );
            throw new ConflictException({
              statusCode: 409,
              code: COMMENT_CHANGED,
              message: 'The comment received replies since you asked to delete it',
            });
          }
        }
        // The writer's delete is not moderation; anyone else's is, journaled before the rewrite.
        if (!writer) {
          await journalModerationAct(m, {
            act: 'comment_removed',
            capacity: staffCapacity(isAdmin),
            actorId: userId,
            target: { kind: 'comment', id: commentId, postId },
            // Every writer whose comment this delete takes is told (decision 14), the actor excepted.
            told: rowsReleasedBy(planned).map((c) => c.userId),
          });
        }
        return { next: planned.comments, result: { plan: planned, asWriter: writer } };
      }
    );
    this.logger.log(
      `[MODERATION] comment delete post=${postId.slice(0, 8)} comment=${commentId.slice(0, 12)} writer=${asWriter} removed=${plan.removed.length} tombstoned=${plan.tombstoned.length}`
    );
    // What goes, its media go with it - a tombstone's too: nothing on screen points at them any more.
    await this.mediaRetention.release(commentMediaIds(rowsReleasedBy(plan)));
    const removedIds = idsOfRows(plan.removed);
    await forgetCommentNotices(
      this.postRepo.manager,
      postId,
      removedIds,
      idsOfRows(plan.tombstoned.map((t) => t.after))
    );
    const tombstones =
      plan.tombstoned.length === 0
        ? []
        : await this.identity.serve(
            plan.tombstoned.map((t) => t.after),
            post,
            { viewerId: userId, isGlobalAdmin: isAdmin }
          );
    return { ok: true, removedIds, tombstones, countedOut: countedOutBy(plan) };
  }

  /**
   * Records a poll vote. Clears the user's previous votes across all options first,
   * then adds their new selection. Supports multiple-choice polls via optionIds array.
   * Also persists votesByUser so the frontend can restore the selection on reload.
   *
   * IT ENFORCED NOTHING UNTIL 2026-09-23, AND THE RULES IT DID NOT APPLY WERE ALL WRITTEN DOWN.
   * `multipleChoice: false` was a CLIENT convention - the radio inputs sent one id, so one id was
   * what arrived, and a request that sent five recorded five votes on a single-choice poll. An
   * `endsAt` in the past only ever hid the buttons. And an option id belonging to no option of
   * this poll cast no vote but was still written into `votesByUser`, so it came back to every
   * reader as part of somebody's selection.
   *
   * A CAP ONLY THE CLIENT APPLIES IS A CAP A CRAFTED REQUEST IGNORES. The three rules now live in
   * `pollDraft.ts` (what may be composed), `pollVote.ts` (what may be selected) and here (what may
   * be RECORDED), and only this one is not advisory.
   *
   * @throws BadRequestException when the poll has closed, or the selection exceeds what the poll
   *   allows - a refusal, never a silent truncation, because a vote is not a thing to guess at.
   * @returns the STORED post, which is not an answer to anybody: the route serves it through
   *   `PostsService.serveToReader`, as every single-post response is served.
   */
  async votePoll(
    postId: string,
    pollId: string,
    data: { userId: string; optionIds: string[] }
  ): Promise<Post> {
    // Use a pessimistic write lock to prevent two concurrent votes from silently
    // overwriting each other (check-then-act race on the JSON polls column).
    let result: any;
    await this.postRepo.manager.transaction(async (manager) => {
      const post = await manager
        .createQueryBuilder(Post, 'post')
        .where('post.id = :postId', { postId })
        .setLock('pessimistic_write')
        .getOne();
      if (!post) throw new NotFoundException(postAreaRefusal('POLL_NOT_FOUND'));

      let updated = false;
      for (const poll of (post as any).polls ?? []) {
        if (poll.id !== pollId) continue;

        if (poll.endsAt && new Date(poll.endsAt).getTime() <= Date.now()) {
          throw new BadRequestException(postAreaRefusal('POLL_CLOSED'));
        }
        // The channel poll has refused this since CodeQL #2477/#2476; the post poll kept only the
        // null-prototype map, which stops the shadowing and not the key being CARRIED.
        if (isUnsafeObjectKey(data.userId)) {
          throw new BadRequestException(postAreaRefusal('USER_ID_INVALID'));
        }
        // An id this poll does not have is not a refusal, it is nothing: it can only come from a
        // stale option list, and dropping it leaves the rest of the selection standing.
        const known = new Set<string>(poll.options.map((o: any) => o.id));
        const selectedIds = [...new Set<string>(data.optionIds)].filter((id) => known.has(id));
        // `maxSelections` is only ever consulted alongside `multipleChoice`, exactly as
        // `normalizeMaxSelections` composes it - a single-choice poll is capped at one and carries
        // no second number saying so.
        const allowed = poll.multipleChoice
          ? typeof poll.maxSelections === 'number'
            ? poll.maxSelections
            : poll.options.length
          : 1;
        if (selectedIds.length > allowed) {
          throw new BadRequestException(postAreaRefusal('POLL_TOO_MANY_OPTIONS'));
        }
        // An anonymous poll cannot be changed or retracted - that needs the previous choice, which
        // it does not keep - so it takes the vote once and is done (see `anonymous-poll.ts`).
        if (isAnonymousPoll(poll)) {
          try {
            recordAnonymousVote(poll, data.userId, selectedIds);
          } catch (e) {
            throw new BadRequestException(
              postAreaRefusal('ANONYMOUS_VOTE_REFUSED', (e as Error).message)
            );
          }
          updated = true;
          continue;
        }
        for (const opt of poll.options) {
          opt.votes = (Array.isArray(opt.votes) ? opt.votes : []).filter(
            (v: string) => v !== data.userId
          );
        }
        for (const opt of poll.options) {
          if (selectedIds.includes(opt.id)) opt.votes.push(data.userId);
        }
        // A new null-prototype map, the key written as an own entry (`withOwnEntry`), never by
        // assignment: the id was refused above, and the write itself cannot walk a prototype.
        poll.votesByUser = withOwnEntry<string[]>(poll.votesByUser, data.userId, selectedIds);
        updated = true;
      }

      // Every poll that matches either records the vote or throws, so nothing recorded means no
      // poll of this post has that id: a vote on nothing, answered as such.
      if (!updated) {
        this.logger.debug(`votePoll ${postId.slice(0, 8)}: no poll ${pollId.slice(0, 8)}`);
        throw new NotFoundException(postAreaRefusal('POLL_NOT_FOUND'));
      }
      const saved = await manager.save(post as any);
      result = Array.isArray(saved) ? saved[0] : saved;
    });
    return result as Post;
  }
}
