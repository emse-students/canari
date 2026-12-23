import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { blockedUserIdsFor } from '../common/blocked-user-ids';
import {
  authorDoorHoldsSql,
  postVisibleToViewerSql,
  type PostAccessIntent,
} from '../spaces/reader-spaces';
import { isExpiredPost, type StoredPostKind } from './reel.constants';
import { journalModerationAct, staffCapacity } from '../moderation/moderation-journal';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';

/**
 * The columns of a `posts` row the open-a-post gate reads - an entity or a raw row both fit, so a
 * service that cannot inject `PostsService` (moderation, which `PostsModule` imports) asks the SAME
 * gate from its own query.
 */
export interface OpenablePost {
  id: string;
  authorId: string;
  associationId?: string | null;
  anonymous?: boolean | null;
  hiddenByModeration?: boolean | null;
  scheduledAt?: Date | string | null;
  kind?: StoredPostKind | null;
  expiresAt?: Date | string | null;
  /** The live a `replay` names; read only for that kind. */
  liveId?: string | null;
}

/**
 * The gate's answer. `refusal` is null when the post opens; `not-found` is every refusal the read
 * answers with a 404 (for that reader the post does not exist); `hidden` is the one it answers with
 * a 403 (moderation hid a post the reader may otherwise see). `why` is for the caller's log line,
 * never for a response body. `blockedIds` (the reader's blocks, either way) is read only when the
 * gate got that far, and empty otherwise. `readOnly` is true when the post opens ONLY because it is
 * the reader's own content that moderation hid (`readOwnHidden`): the caller serves it to be READ and
 * never reacted to, commented or shared.
 */
export interface PostOpenVerdict {
  refusal: 'not-found' | 'hidden' | null;
  why: string;
  blockedIds: string[];
  readOnly: boolean;
}

const refuse = (refusal: 'not-found' | 'hidden', why: string): PostOpenVerdict => ({
  refusal,
  why,
  blockedIds: [],
  readOnly: false,
});

/** The flag that speaks for an association: the one that makes someone a holder of its content. */
const POST_AS_ASSO = String(AssociationPermissionFlag.POST_AS_ASSO);

/** The moderation read's one log line (`readPostOpenVerdict`). */
const moderationReadLog = new Logger('PostModerationRead');

/**
 * WHETHER ONE READER MAY OPEN ONE POST - THE ONE PREDICATE every path that acts on a post asks:
 * the read by id (`PostsService.getById`), a vote, a reaction, a comment, a comment like, the
 * comment page, the recipients of a mention, and a report. A write or a notification that skipped a
 * term of it would reach a post the read refuses: a mention would push the text of a post to a
 * reader outside its audience, a reaction would land on a post its author's block hides, and a
 * report - five of which hide a post - could be filed by someone who was never shown it.
 *
 * The terms, IN THIS ORDER (the order is the read's, and it matters for what a refusal reveals):
 * 1. a reel past its month is gone for everyone (`isExpiredPost`);
 * 2. the audience - `postVisibleToViewerSql`, plus the LINK DOOR for a caller that passes `linkDoor`
 *    (a by-id path: any signed-in reader the post's public admits, outside its audience). Every term below it is passed ONLY by `allowHidden`,
 *    the MODERATION READ: the caller moderates this post (`AssociationsService.mayReadToModeratePost`,
 *    asked by the read that passes it - the post by id, its comment page, a replay's moderation
 *    read; owner 2026-11-15, "Oui, dans ses espaces"). Every other caller - a reaction, a comment, a
 *    comment like or edit, a vote, a report, a mention - asks the ordinary reader's right, so a
 *    moderator reads by id and never participates outside their own audience (2026-11-14,
 *    profiles-and-access.md). Each read it opened past a term is logged `[MODERATION_READ]`. `adminSeesCohort` is a live replay's
 *    watch, the live's own exception (a review account's replay, to judge a report);
 *    a read grant counts for `'READ_OR_REACT'` and `'COMMENT'`, never for `'VOTE'`. BEFORE the
 *    moderation term, whose 403 would otherwise confirm the id to someone outside the audience;

 * 3. hidden by moderation, unless `allowHidden` (the moderation read);
 * 4. scheduled later, unless the reader holds its author's door (`authorDoorHoldsSql`: wrote it, and
 *    for an entity's post is still a member there) or `allowHidden`: an unpublished post's existence
 *    is itself what is hidden;
 * 5. a block either way between the reader and the author of a PERSONAL, NON-ANONYMOUS post (or
 *    `allowHidden`). An association or anonymous post is exempt, as in every feed: filtering it on
 *    its author would make a block a de-anonymisation oracle (`PostsService.blockedAuthorSql`).
 *
 * Returns the reader's blocks on success: the serving that follows needs them anyway.
 */
export async function readPostOpenVerdict(
  manager: EntityManager,
  post: OpenablePost,
  opts: {
    viewerId?: string;
    allowHidden?: boolean;
    adminSeesCohort?: boolean;
    /** The moderation read's capacity, for its journal row: the platform admin's claim. */
    isGlobalAdmin?: boolean;
    /**
     * THE LINK DOOR (owner, 2026-12-23, `postLinkDoorSql`): the post was reached BY ITS ID, so a
     * signed-in reader its public admits opens it outside its audience. A caller that ACTS ON AN ID
     * the reader holds passes it; a FAN-OUT (a mention's recipients, which would push the text of a
     * post to someone never shown it) never does - the default is the audience alone.
     */
    linkDoor?: boolean;
    /**
     * A PURE READ (never a reaction, a comment, a vote or a share): a post moderation hid opens,
     * read-only, to the person whose content it is - its author, or for content in an association's
     * name any holder of it (decision 14: "savoir seulement", principle 1, it is theirs). Every
     * caller that writes leaves it unset and keeps the 403.
     */
    readOwnHidden?: boolean;
  },
  intent: PostAccessIntent
): Promise<PostOpenVerdict> {
  if (isExpiredPost(post)) return refuse('not-found', `reel expired at ${String(post.expiresAt)}`);
  // THE MODERATION READ (`allowHidden`): the caller MODERATES this post - decided by the one
  // predicate, `AssociationsService.mayReadToModeratePost`, where the read is asked (owner, 2026-11-15:
  // "Oui, dans ses espaces": a platform admin, a BDE `MODERATE` holder within its scope). It reads
  // past every term of a viewer's gate; it never reacts, comments, votes or reports outside the
  // reader's own audience (2026-11-14) - no write route passes it.
  const moderates = opts.allowHidden === true;
  /** The viewer's terms the moderation read passed, for its log line. */
  const passed: string[] = [];
  const audienceOpts = {
    adminSeesCohort: opts.adminSeesCohort === true,
    readGrants: intent !== 'VOTE',
  };
  // `native`: the reader is in the post's AUDIENCE; `visible`: they open it, by its link too.
  const rows: { visible: boolean; native: boolean }[] = await manager.query(
    `SELECT ${postVisibleToViewerSql('posts', '$2', { ...audienceOpts, linkDoor: opts.linkDoor === true })} AS visible,
            ${postVisibleToViewerSql('posts', '$2', audienceOpts)} AS native
       FROM posts WHERE posts.id = $1`,
    [post.id, opts.viewerId ?? null]
  );
  const native = rows[0]?.native === true;
  if (rows[0]?.visible !== true) {
    if (!moderates) return refuse('not-found', 'outside its audience');
  }
  // A moderator reading OUTSIDE THE AUDIENCE is journaled even when the link door would admit them:
  // the entry records what the moderation read passed, not what the door allowed.
  if (!native && moderates) passed.push('outside its audience');
  if (post.kind === 'replay' && (await removedFromReplayLive(manager, post, opts.viewerId))) {
    if (!moderates) return refuse('not-found', 'removed from the live by its broadcaster');
    passed.push('removed from the live');
  }
  const scheduledAt = post.scheduledAt ? new Date(post.scheduledAt) : null;
  if (
    scheduledAt &&
    scheduledAt.getTime() > Date.now() &&
    !(await viewerHoldsAuthorDoor(manager, post, opts.viewerId))
  ) {
    if (!moderates) return refuse('not-found', `scheduled for ${scheduledAt.toISOString()}`);
    passed.push('scheduled later');
  }
  const blockedIds = await blockedUserIdsFor(manager, opts.viewerId);
  // A live replay is the broadcaster on screen: a block hides it as it hid the live, an
  // association's live included (docs/wiki/live-replays.md section 4).
  if (
    (!post.associationId || post.kind === 'replay') &&
    !post.anonymous &&
    blockedIds.includes(post.authorId)
  ) {
    if (!moderates) return refuse('not-found', 'a block stands between the reader and its author');
    passed.push('a block with its author');
  }
  // THE HIDE comes AFTER the scheduled and block terms (lead, 2026-12-23): a refusal there answers the
  // same 404 whether or not moderation hid the post, so a hide is never confirmed to someone those
  // terms already refuse. And only a reader IN THE AUDIENCE is told it was hidden (403); a reader who
  // holds the post by its link alone gets the 404 of a post that is not there.
  let readOnly = false;
  if (post.hiddenByModeration) {
    if (moderates) {
      passed.push('hidden by moderation');
    } else if (
      opts.readOwnHidden === true &&
      (await viewerHoldsContent(manager, post, opts.viewerId))
    ) {
      readOnly = true;
      moderationReadLog.log(
        `[HIDDEN_OWN] post ${post.id.slice(0, 8)} opened read-only to ${String(opts.viewerId).slice(0, 8)}, whose content it is`
      );
    } else if (!native) {
      return refuse('not-found', 'hidden by moderation (link-only reader)');
    } else {
      return refuse('hidden', 'hidden by moderation');
    }
  }
  if (passed.length > 0) {
    // An expected event, one line per moderation read that opened what the reader's gate refuses.
    moderationReadLog.log(
      `[MODERATION_READ] ${intent} post ${post.id.slice(0, 8)} opened to ${String(opts.viewerId).slice(0, 8)} as its moderator, past: ${passed.join(', ')}`
    );
    // The moderation read is an act its peers read (decision 13), journaled before the post is
    // served - once per moderator and post (`UQ_moderation_journal_read`).
    if (opts.viewerId) {
      await journalModerationAct(manager, {
        act: 'moderation_read',
        capacity: staffCapacity(opts.isGlobalAdmin === true),
        actorId: opts.viewerId,
        target: { kind: 'post', id: post.id },
      });
    }
  }
  return {
    refusal: null,
    why: moderates ? 'open (moderation read)' : readOnly ? 'open (own hidden, read-only)' : 'open',
    blockedIds,
    readOnly,
  };
}

/**
 * The viewer's own content: the post's author (their door, `authorDoorHoldsSql`), or - for a post in
 * an association's name, a replay included - a holder of `POST_AS_ASSO` there, who speaks for it.
 */
async function viewerHoldsContent(
  manager: EntityManager,
  post: OpenablePost,
  viewerId: string | undefined
): Promise<boolean> {
  if (!viewerId) return false;
  const rows: { holds: boolean }[] = await manager.query(
    `SELECT (${authorDoorHoldsSql('posts', '$2')}
        OR (posts."associationId" IS NOT NULL AND EXISTS (SELECT 1 FROM association_members hm
             WHERE hm."associationId" = posts."associationId" AND hm."userId" = $2
               AND (hm.permissions & ${POST_AS_ASSO}) <> 0))) AS holds
       FROM posts WHERE posts.id = $1`,
    [post.id, viewerId]
  );
  return rows[0]?.holds === true;
}

/**
 * The viewer holds the post's AUTHOR'S DOOR (`authorDoorHoldsSql`): its writer, and for a post in an
 * entity's name only while they are still a member there - what "unless the reader wrote it" means
 * for a post scheduled later. Asked of a scheduled post alone, so an ordinary read pays no query.
 */
async function viewerHoldsAuthorDoor(
  manager: EntityManager,
  post: OpenablePost,
  viewerId: string | undefined
): Promise<boolean> {
  if (!viewerId || viewerId !== post.authorId) return false;
  const rows: { holds: boolean }[] = await manager.query(
    `SELECT ${authorDoorHoldsSql('posts', '$2')} AS holds FROM posts WHERE posts.id = $1`,
    [post.id, viewerId]
  );
  return rows[0]?.holds === true;
}

/**
 * A LIVE REPLAY IS NEVER SHOWN TO A VIEWER ITS BROADCASTER REMOVED FROM THE LIVE (lead decision,
 * docs/wiki/live-replays.md section 4): a removal was the broadcaster's statement about that person,
 * and a replay served to them would undo it. Read from `live_removed_viewers`, whose rows live as long
 * as the live row - which the purge deletes only once the replay post is gone. Asked of a `replay`
 * alone, after the audience term (so it confirms nothing to an outsider). The author is never removed.
 */
async function removedFromReplayLive(
  manager: EntityManager,
  post: OpenablePost,
  viewerId: string | undefined
): Promise<boolean> {
  if (!viewerId || viewerId === post.authorId) return false;
  const rows: unknown[] = await manager.query(
    `SELECT 1 FROM live_removed_viewers rv JOIN posts p ON p."liveId" = rv."liveId"
      WHERE p.id = $1 AND rv."viewerId" = $2`,
    [post.id, viewerId]
  );
  return rows.length > 0;
}

/**
 * EVERY WRITE CAPABILITY A READ-ONLY POST CLEARS, EXCEPT THE ONE `canManage` ALREADY ANSWERS (decision 14):
 * the own hidden post is served to be read, so the card draws no pencil, pin, flag, reaction, vote,
 * republication or repost, whatever the reader's rights would be on a visible post. **`canManage` (the
 * bin) is deliberately NOT in this list**: the author keeps the right to take down their own content
 * (charter principle 1, GDPR Art. 17), and `viewerCapabilities` computes it from the same test
 * `deletePost` applies, so the client draws the bin exactly when the server accepts the delete - an
 * author who lost `POST_AS_ASSO` but is still a member of the association sees no bin, rather than a bin
 * that answers 403. One list beside the verdict that raises `readOnly`, so a capability added later is
 * cleared here or fails the spec that reads the keys.
 */
export const READ_ONLY_CAPABILITIES = {
  canEdit: false,
  canPin: false,
  pinSpaces: [] as never[],
  canReport: false,
  canParticipate: false,
  canUnmaskAnonymous: false,
  canRepublish: false,
  canProposeRepublication: false,
  canUnrepublishAs: [] as string[],
  canRequestRepublication: false,
  canVote: false,
  canLikeComments: false,
  canRepost: false,
} as const;
