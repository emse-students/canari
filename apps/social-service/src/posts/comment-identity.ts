import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AssociationsService } from '../associations/associations.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { Post } from './entities/post.entity';
import type { ModerationTarget } from '../spaces/bde-moderation';
import { blockedUserIdsFor } from '../common/blocked-user-ids';

/**
 * WHO A COMMENT SPEAKS AS, AND WHAT EACH READER MAY KNOW OF IT (2026-10-21).
 *
 * A stored comment keeps the REAL `userId` of its writer whatever it says it is - the mute, the
 * report, the ban and the account erasure all act on that account. What differs is what is SERVED:
 *
 * - `anonymous: true` - no name is stored at all, and `userId` is withheld from every reader but
 *   the writer, a content moderator and a platform admin (the rule posts follow, and the post's
 *   author has NO privilege of revelation). The row says whether the writer is the post's own
 *   author (`byPostAuthor`), and only on a personal post: an association post hides its author
 *   even from admins, so the answer there would name them.
 * - `associationId` - the comment belongs to the association, not to its writer: `userId` is
 *   withheld the same way, the association card is served, and EVERY holder of `POST_AS_ASSO`
 *   may edit or delete it; a platform admin may delete it, never edit it (owner, 2026-11-02).
 *
 * Withholding `userId` breaks the client's `userId === currentUserId` control checks, so the
 * server serves `canEdit` and `canDelete` PER READER and the client derives nothing from `userId`.
 * The fields are only ever ADDED: an older client still draws its own controls from `userId`.
 */

/** What decides a reader's view of a comment. */
export interface CommentViewer {
  viewerId?: string;
  isGlobalAdmin: boolean;
  /**
   * The reader moderates the POST these comments sit under (a BDE `MODERATE` holder whose governed
   * spaces hold it, owner 2026-11-02): a comment is judged where it is shown.
   */
  isModerator: boolean;
  /**
   * Associations in which the reader REALLY holds `POST_AS_ASSO` - for a platform admin too, their
   * own memberships and not the admin tier: holding it is what makes them the comment's author.
   */
  managedAssociationIds: ReadonlySet<string>;
  /**
   * Associations whose PUBLISHED content the reader moderates (lowercase ids,
   * `AssociationsService.moderatedAssociationIds`): as their BDE - never another BDE, never an
   * institution (owner, 2026-11-03) - or as an institution's own moderator. A comment in an
   * association's name is that association's content, so moderating the post it sits under is not
   * enough. Unread for a platform admin, who moderates everything.
   */
  moderatedAssociationIds: ReadonlySet<string>;
  /**
   * Institutions in which the reader holds `MODERATE` (lowercase ids,
   * `AssociationsService.moderatedInstitutionIds`): a comment in such a name is that institution's
   * content WHEREVER it sits, so it is moderated without the post (owner, 2026-11-15, decision 4).
   */
  moderatedInstitutionIds: ReadonlySet<string>;
  /**
   * The reader is the PUBLISHER of the post these comments sit under (`isPublisherOf`: its author,
   * or a `POST_AS_ASSO` holder for an association's post) - the one who may hide a comment under
   * it. Never a platform admin as such; absent means false.
   */
  isPostPublisher?: boolean;
  /**
   * The writers of this page's HIDDEN comments the reader has a block with (either way), asked only
   * when such a comment is there ({@link CommentIdentityService.blockedHiddenWriters}): the hidden
   * comment is exempt from the block filter because it is served as a trace, so a reader who would
   * be served it WHOLE and has blocked its writer gets the trace too (lead's review of #4300).
   */
  blockedWriterIds?: ReadonlySet<string>;
}

/** The facts about the post a comment sits under. */
export interface CommentPostFacts {
  /** Its id: what the moderator scope of its comments is asked of. */
  id?: string;
  authorId?: string | null;
  associationId?: string | null;
}

export interface AssociationCard {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
}

/** A comment as `posts.comments` stores it (only the fields these rules read are named). */
export interface StoredComment {
  id?: string;
  /** The comment this one replies to: deleting that one takes this one with it (or tombstones it). */
  parentId?: string | null;
  /** The reply this one answers when that is not the thread root (`comment-reply-target.ts`). */
  replyToId?: string | null;
  userId?: string | null;
  anonymous?: boolean;
  associationId?: string | null;
  /** A moderation tombstone (`comment-removal.ts`): kept only so its replies keep their context. */
  removedByModeration?: boolean;
  /**
   * A comment HIDDEN, never deleted: its text, media and writer stay stored (so a restore brings
   * it back whole) and are served only to those who may restore it and to its writer. `by`
   * says who: the post's publisher (`author`, owner 2026-11-15, decision 5) or five pending reports
   * (`reports`, decision 17).
   */
  hidden?: CommentHidden;
  [key: string]: unknown;
}

/** Why and when a comment is hidden ({@link StoredComment.hidden}). */
export interface CommentHidden {
  by: 'author' | 'reports';
  at: string;
}

/** The associations these comments speak for. */
function associationIdsOf(comments: readonly StoredComment[]): string[] {
  return comments.map((c) => c.associationId).filter((id): id is string => !!id);
}

/** True for a comment that is not the writer's own name on it - exempt from the block filter. */
export function isMaskedComment(c: {
  anonymous?: boolean;
  associationId?: string | null;
}): boolean {
  return c.anonymous === true || !!c.associationId;
}

/** The reader moderates what comment `c` is published as: a person's always, an association's per the set. */
function moderatesPublisher(c: StoredComment, v: CommentViewer): boolean {
  return !c.associationId || v.moderatedAssociationIds.has(c.associationId.toLowerCase());
}

/**
 * May reader `v` moderate (delete) comment `c`? The in-memory twin of `bdeModeratesCommentSql`
 * (`spaces/bde-moderation.ts`), on the same publisher sets: a platform admin always; a moderator of
 * the post (`isModerator`) when it also moderates the comment's own publisher - a BDE never an
 * institution's or another BDE's (owner, 2026-11-03); and an institution's own moderator a comment in
 * that institution's name, wherever it sits (owner, 2026-11-15, decision 4). Judged on the comment
 * ITSELF: its replies do not shield it (lead, 2026-11-04) - the delete tombstones it instead of taking
 * a reply it may not (`comment-removal.ts`). A tombstone is moderated like a person's comment: it
 * names nobody.
 */
export function moderatesComment(c: StoredComment, v: CommentViewer): boolean {
  if (v.isGlobalAdmin) return true;
  if (c.associationId && v.moderatedInstitutionIds.has(c.associationId.toLowerCase())) return true;
  return v.isModerator && moderatesPublisher(c, v);
}

/**
 * May reader `v`, deleting a comment AS A MODERATOR, take descendant `c` with it? What it could
 * delete on its own (`commentRights`), or a tombstone it moderates - the rule `planCommentRemoval`
 * applies at every level of the subtree (lead, 2026-11-04).
 */
export function mayRemoveAsModerator(c: StoredComment, v: CommentViewer): boolean {
  return c.removedByModeration === true ? moderatesComment(c, v) : commentRights(c, v).canDelete;
}

/**
 * The ONE statement of who may edit and delete a comment. It serves the controls AND enforces the
 * write, so the button a reader is shown and the refusal they would get cannot disagree. It reads
 * the comment and its post's standing ONLY - never its replies, which a feed window may not hold -
 * so a single served comment (a like, an edit, an add) answers what the route will.
 */
export function commentRights(
  c: StoredComment,
  v: CommentViewer
): { canEdit: boolean; canDelete: boolean } {
  // A tombstone is the moderation's trace, not anyone's words: nobody edits it, and it leaves by
  // itself with its last reply (`comment-removal.ts`).
  if (c.removedByModeration === true) return { canEdit: false, canDelete: false };
  // A comment's integrity, as a post's (owner, 2026-11-02): only its author changes its text. The
  // association is the author of its comment, so its POST_AS_ASSO holders edit it.
  const author = c.associationId
    ? v.managedAssociationIds.has(c.associationId)
    : !!v.viewerId && c.userId === v.viewerId;
  // MODERATE deletes within its scope (owner, 2026-11-02, 2026-11-03): a platform admin anything; a
  // BDE moderator of THIS post a comment whose publisher it moderates - never an institution's or
  // another BDE's - and never rewrites one. The same answer `POST /moderation/comments/:id/delete`
  // gives, so the bin and the route agree.
  return { canEdit: author, canDelete: author || moderatesComment(c, v) };
}

/** True for a comment that is hidden, whoever hid it. */
export function isHiddenComment(c: StoredComment): boolean {
  return !!c.hidden && c.removedByModeration !== true;
}

/** Whether `v` wrote comment `c`: the writer's own name, or any holder of the association it speaks for. */
function isWriterOf(c: StoredComment, v: CommentViewer): boolean {
  return c.associationId
    ? v.managedAssociationIds.has(c.associationId)
    : !!v.viewerId && c.userId === v.viewerId;
}

/**
 * May `v` HIDE comment `c`, whatever its state: the post's publisher, on a comment that is not its
 * own - never one it wrote, nor one in the name of an association it holds `POST_AS_ASSO` in (those
 * it edits or deletes as their author) - and never a tombstone. A hide is not a delete.
 */
export function mayHideComment(c: StoredComment, v: CommentViewer): boolean {
  return c.removedByModeration !== true && v.isPostPublisher === true && !isWriterOf(c, v);
}

/**
 * May `v` SHOW comment `c` again, whatever its state. An AUTO-hide (five reports, `by: 'reports'`)
 * is restorable by the comment's moderators alone - the platform admin, BDE moderators
 * (`moderatesComment`) - never by the post's publisher, who could otherwise undo the community's
 * reports on a comment under their own post (lead, 2026-11-30, reversible). The publisher's own
 * hide (`by: 'author'`) is theirs to undo, and a moderator's too.
 */
export function mayRestoreComment(c: StoredComment, v: CommentViewer): boolean {
  if (c.removedByModeration === true) return false;
  if (c.hidden?.by === 'reports') return moderatesComment(c, v);
  return v.isPostPublisher === true || moderatesComment(c, v);
}

/**
 * WHO MAY HIDE AND RESTORE A COMMENT (owner, 2026-11-15, decisions 5, 15, 17), as served per comment:
 * `canHide` on a comment that is shown, `canRestore` on one that is hidden ({@link mayHideComment},
 * {@link mayRestoreComment}).
 */
export function commentHideRights(
  c: StoredComment,
  v: CommentViewer
): { canHide: boolean; canRestore: boolean } {
  if (isHiddenComment(c)) return { canHide: false, canRestore: mayRestoreComment(c, v) };
  return { canHide: mayHideComment(c, v), canRestore: false };
}

/** What a reader who may not see a hidden comment is served: where it sits and when, never its words or writer. */
function hiddenTrace(c: StoredComment): Record<string, unknown> {
  return {
    id: c.id,
    parentId: c.parentId ?? null,
    createdAt: c.createdAt,
    text: '',
    likes: [],
    hidden: true,
    hiddenBy: c.hidden?.by,
    canEdit: false,
    canDelete: false,
    canHide: false,
    canRestore: false,
  };
}

/** Whether this reader may see the real account behind a masked comment. */
function seesAccount(c: StoredComment, v: CommentViewer): boolean {
  // Reading who wrote an association's comment is moderating that association's content.
  if (moderatesComment(c, v)) return true;
  // The association's comment is not its writer's own, so the writer is not special there.
  return c.anonymous === true && !c.associationId && !!v.viewerId && c.userId === v.viewerId;
}

/** One comment as `v` may see it: identity withheld where it must be, the controls attached. */
export function serveComment<T extends StoredComment>(
  c: T,
  v: CommentViewer,
  post: CommentPostFacts,
  cards: ReadonlyMap<string, AssociationCard>
): Record<string, unknown> {
  if (c.removedByModeration === true) {
    // The trace of a moderation, served to everyone alike: where it sat and when, never who wrote
    // what was removed - the client draws "Commentaire retiré par la modération".
    return {
      id: c.id,
      parentId: c.parentId ?? null,
      createdAt: c.createdAt,
      text: '',
      likes: [],
      removedByModeration: true,
      ...commentRights(c, v),
    };
  }
  const hideRights = commentHideRights(c, v);
  if (isHiddenComment(c) && !isWriterOf(c, v)) {
    const blockedWriter = !isMaskedComment(c) && v.blockedWriterIds?.has(c.userId ?? '') === true;
    if (!hideRights.canRestore || blockedWriter) return hiddenTrace(c);
  }
  const out: Record<string, unknown> = { ...c, ...commentRights(c, v), ...hideRights };
  // Silent for its writer (decision 15): they read their own words and nothing here tells them.
  // Whoever may restore it is told it is hidden, and by what.
  if (isHiddenComment(c) && hideRights.canRestore) {
    out.hidden = true;
    out.hiddenBy = c.hidden?.by;
  } else {
    delete out.hidden;
  }
  delete out.associationId;
  if (c.associationId) {
    out.association = cards.get(c.associationId) ?? null;
  }
  if (isMaskedComment(c) && !seesAccount(c, v)) {
    delete out.userId;
  }
  if (c.anonymous === true) {
    delete out.displayName;
    delete out.firstName;
    delete out.lastName;
    if (!post.associationId) {
      out.byPostAuthor = !!post.authorId && c.userId === post.authorId;
    }
  }
  return out;
}

/** Reads `anonymous`/`associationId` from the request into the stored pair; exclusive, like a post's. */
export function commentIdentityOf(data: { anonymous?: boolean; associationId?: string }): {
  anonymous: boolean;
  associationId: string | null;
} {
  const associationId = data.associationId || null;
  return { associationId, anonymous: !!data.anonymous && !associationId };
}

/** Whether `viewerId` publishes `post`: its author, or - for an association's post - a `POST_AS_ASSO` holder there. */
export function publishesPost(
  post: CommentPostFacts | undefined,
  viewerId: string | undefined,
  managedAssociationIds: ReadonlySet<string>
): boolean {
  if (!post || !viewerId) return false;
  return post.associationId
    ? managedAssociationIds.has(post.associationId)
    : post.authorId === viewerId;
}

/** Resolves a reader's standing and the association cards, then serves comments through `serveComment`. */
@Injectable()
export class CommentIdentityService {
  private readonly logger = new Logger(CommentIdentityService.name);

  constructor(
    private readonly associations: AssociationsService,
    @InjectRepository(Post) private readonly postRepo: Repository<Post>
  ) {}

  /** The typed moderation refusal (`AssociationsService.refuseModeration`), for a comment's write path. */
  refuseModeration(userId: string, target: ModerationTarget): Promise<never> {
    return this.associations.refuseModeration(userId, target);
  }

  /** Everyone who speaks for the association: who a reply to its comment must notify. */
  holdersOf(associationId: string): Promise<string[]> {
    return this.associations.listFlagHolders(associationId, AssociationPermissionFlag.POST_AS_ASSO);
  }

  /**
   * The reader's standing over these comments, all under post `who.postId`; `isModerator` is taken
   * when the caller knows it, and otherwise asked of THAT post (`mayModeratePost`) - never "does the
   * reader moderate somewhere", which is the door and not the reach.
   */
  async viewerFor(
    comments: StoredComment[],
    who: {
      viewerId?: string;
      isGlobalAdmin?: boolean;
      isModerator?: boolean;
      postId?: string;
      /** The post itself, to tell whether the reader publishes it ({@link CommentViewer.isPostPublisher}). */
      post?: CommentPostFacts;
      /** Associations of the posts of a page, when the comments of several are served at once. */
      postAssociationIds?: readonly string[];
    }
  ): Promise<CommentViewer> {
    const isGlobalAdmin = who.isGlobalAdmin === true;
    const assocIds = associationIdsOf(comments);
    // The post's own association is asked in the same membership read: publishing it is holding
    // `POST_AS_ASSO` there, and an ordinary reader pays no query more.
    const standingIds = [
      ...new Set([
        ...assocIds,
        ...(who.post?.associationId ? [who.post.associationId] : []),
        ...(who.postAssociationIds ?? []),
      ]),
    ];
    const [isModerator, standings] = await Promise.all([
      // A platform admin moderates everywhere: nothing to ask of the post.
      who.isModerator !== undefined
        ? Promise.resolve(who.isModerator)
        : !isGlobalAdmin && who.viewerId && who.postId
          ? this.associations.mayModeratePost(who.viewerId, who.postId, { isGlobalAdmin })
          : Promise.resolve(isGlobalAdmin),
      // No admin tier: the pencil is the author's alone (owner, 2026-11-02). The same membership
      // read names the institutions whose MODERATE the reader holds (decision 4), so an ordinary
      // reader pays nothing more for them.
      this.associations.commentStandings(who.viewerId, standingIds),
    ]);
    const moderatedAssociationIds = await this.moderatedPublishers(
      who.viewerId,
      isModerator && !isGlobalAdmin,
      assocIds
    );
    return {
      viewerId: who.viewerId,
      isGlobalAdmin,
      isModerator,
      managedAssociationIds: standings.postAs,
      moderatedAssociationIds,
      moderatedInstitutionIds: standings.moderatedInstitutions,
      isPostPublisher: publishesPost(who.post, who.viewerId, standings.postAs),
    };
  }

  /**
   * The publishers among `assocIds` a BDE moderator moderates - asked ONLY of a reader who moderates
   * the post as a BDE and only when an association's comment is there: everyone else (an ordinary
   * reader, the platform admin, who moderates everything) never pays the query.
   */
  private async moderatedPublishers(
    viewerId: string | undefined,
    bdeModerator: boolean,
    assocIds: string[]
  ): Promise<ReadonlySet<string>> {
    if (!bdeModerator || !viewerId || assocIds.length === 0) return new Set();
    return this.associations.moderatedAssociationIds(viewerId, assocIds);
  }

  private async cardsFor(comments: StoredComment[]): Promise<Map<string, AssociationCard>> {
    const ids = [
      ...new Set(comments.map((c) => c.associationId).filter((id): id is string => !!id)),
    ];
    if (ids.length === 0) return new Map();
    const rows: AssociationCard[] = await this.postRepo.manager.query(
      `SELECT id, name, slug, "logoUrl" FROM associations WHERE id = ANY($1::uuid[])`,
      [ids]
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  /**
   * Of the hidden, unmasked comments among `comments`, the writers `viewerId` has a block with. ONE
   * query, and only when such a comment is there and the reader is signed in.
   */
  private async blockedHiddenWriters(
    comments: readonly StoredComment[],
    viewerId: string | undefined
  ): Promise<ReadonlySet<string>> {
    if (!viewerId) return new Set();
    const writers = new Set(
      comments
        .filter((c) => isHiddenComment(c) && !isMaskedComment(c) && c.userId)
        .map((c) => c.userId as string)
    );
    if (writers.size === 0) return new Set();
    const blocked = await blockedUserIdsFor(this.postRepo.manager, viewerId);
    return new Set(blocked.filter((id) => writers.has(id)));
  }

  /** `comments` of one post, served to one reader. */
  async serve(
    comments: StoredComment[] | null | undefined,
    post: CommentPostFacts,
    who: { viewerId?: string; isGlobalAdmin?: boolean; isModerator?: boolean }
  ): Promise<Record<string, unknown>[]> {
    const list = comments ?? [];
    if (list.length === 0) return [];
    const [viewer, cards, blockedWriterIds] = await Promise.all([
      this.viewerFor(list, { ...who, postId: post.id, post }),
      this.cardsFor(list),
      this.blockedHiddenWriters(list, who.viewerId),
    ]);
    viewer.blockedWriterIds = blockedWriterIds;
    return list.map((c) => serveComment(c, viewer, post, cards));
  }

  /**
   * Serves the comment window of every row of a page, in place, in ONE standing query and ONE card
   * query for the whole page. Rows are RAW (they still carry `authorId`, which `byPostAuthor`
   * needs and the post's own shaping will withhold), so this runs BEFORE that shaping.
   */
  async serveRows(
    rows: Array<{
      id?: string;
      comments?: unknown;
      authorId?: string | null;
      associationId?: string | null;
    }>,
    who: { viewerId?: string; isGlobalAdmin?: boolean; moderatedPostIds: ReadonlySet<string> }
  ): Promise<void> {
    const all = rows.flatMap((r) =>
      Array.isArray(r.comments) ? (r.comments as StoredComment[]) : []
    );
    if (all.length === 0) return;
    // The standing is read once for the page; the moderator half is per ROW, each post's own scope,
    // and the publishers it moderates are read once too - only when it moderates some row at all.
    const [base, cards, moderatedAssociationIds, blockedWriterIds] = await Promise.all([
      this.viewerFor(all, {
        viewerId: who.viewerId,
        isGlobalAdmin: who.isGlobalAdmin,
        isModerator: false,
        postAssociationIds: rows.map((r) => r.associationId).filter((id): id is string => !!id),
      }),
      this.cardsFor(all),
      this.moderatedPublishers(
        who.viewerId,
        who.isGlobalAdmin !== true && who.moderatedPostIds.size > 0,
        associationIdsOf(all)
      ),
      this.blockedHiddenWriters(all, who.viewerId),
    ]);
    for (const row of rows) {
      if (!Array.isArray(row.comments)) continue;
      const viewer: CommentViewer = {
        ...base,
        isModerator: !!row.id && who.moderatedPostIds.has(row.id),
        moderatedAssociationIds,
        isPostPublisher: publishesPost(row, who.viewerId, base.managedAssociationIds),
        blockedWriterIds,
      };
      row.comments = (row.comments as StoredComment[]).map((c) =>
        serveComment(c, viewer, row, cards)
      );
    }
    this.logger.debug(`serveRows: ${all.length} comments over ${rows.length} rows`);
  }
}
