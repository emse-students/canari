/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { UsageActivity } from '../usage/usage-activity';
import { assertWithinPostAttachmentCap } from './post-attachment-cap';
import { readRetentionDays } from '../common/retention-settings';
import {
  memberRepostContext,
  EMPTY_MEMBER_REPOST_CONTEXT,
  type MemberRepostContext,
  type Reposter,
} from './member-repost-card';
import type { RepostConsent } from './member-reposts.service';
import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { AssociationsService } from '../associations/associations.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import { Post } from './entities/post.entity';
import { isUnsafeObjectKey } from '../common/object-keys';
import { RedisService } from '../common/redis/redis.service';
import { FollowsService } from '../follows/follows.service';
import { PostNotificationsService } from './post-notifications.service';
import {
  PostMediaRetentionService,
  commentMediaIds,
  commentMediaOwners,
  postMediaIds,
} from './post-media-retention.service';
import {
  DAY_MS,
  REEL_EXPIRY_WARNING_DAYS,
  isExpiredPost,
  reelLimits,
  type PostKind,
} from './reel.constants';
import { assertReelEditShape } from './reel-rules';
import { REEL_MEDIA_EXPIRED, type ReelPurgeReason } from '../internal/reel-media';
import { singleMediaModeOf, singleMediaSql, type SingleMediaMode } from './full-screen-post-sql';
import { publicationTime } from './publication-time';
import { clientIdVerdict } from './post-client-id';
import {
  assertEditNotWithdrawn,
  enterEdit,
  markEditApplied,
  POST_EDIT_STALE,
  retireEdit,
} from './queued-edit';
import { assertEditBase, type PostUpdateData } from './post-edit-base';
import { violatesUniqueColumns } from '../common/pg-errors';
import {
  invalidatePostListCache,
  postListCacheKey,
  readPostListPage,
  writePostListPage,
} from './post-list-cache';
import { STUDENTS_ONLY_NOT_OFFERED, assertStudentsOnlyOffered } from './students-only';
import {
  INSTITUTION_REACH_CODES,
  foldServedReach,
  institutionReachOptionsOffered,
  resolveInstitutionReachWrite,
  servedInstitutionReach,
  type InstitutionReachSpace,
} from '../spaces/institution-reach';
import {
  hasPostSearchCriteria,
  postSearchFilterSql,
  type PostSearchFilters,
} from './post-search-filters';
import { promoCutoffFor } from '../common/promo-visibility';
import { blockedAuthorSql, blockedUserIdsFor } from '../common/blocked-user-ids';
import { SUGGESTED_POSTS_MAX, suggestedPostIds } from './suggested-posts';
import { READ_ONLY_CAPABILITIES, readPostOpenVerdict, type PostOpenVerdict } from './post-openable';
import { readReplayRowFacts, type ReplayRowFacts } from '../lives/replay-row-facts';
import { pageComments, type CommentOrder } from './comment-page';
import { CommentIdentityService } from './comment-identity';
import { isAnonymousPoll, servePolls } from './anonymous-poll';
import {
  inAssociationsFeedSql,
  republishedFeedAtSql,
  followedFeedSql,
  forYouFollowedSql,
} from './republished-feed-sql';
import {
  feedVisibilityOpts,
  listKind,
  type ListPostsFeed,
  type ListPostsParams,
  VIEW_AS_FEEDS,
  type ViewAsFeed,
  viewAsReasonsFor,
} from './list-feed';
import { engagedAccountsSql } from './engagement-sql';
import {
  FOR_YOU_WINDOW_DAYS,
  FOR_YOU_WINDOW_MAX,
  forYouBandSql,
  forYouInstantTextSql,
  forYouScoreSql,
  forYouSlice,
  forYouSnapshotOf,
  readRankedSnapshot,
  writeRankedSnapshot,
  forYouCursorOf,
  parseForYouCursor,
  RANKING_GONE,
  RANKING_PAGE_INVALID,
  RANKING_UNAVAILABLE,
  type ForYouRankedRow,
  type RankedSnapshot,
} from './for-you-feed';
import { publishedBySql, type PublishedBy } from './published-by';
import {
  commentSearchableSql,
  commentShownSql,
  escapeLike,
  type CommentSearchHit,
  type CommentSearchRow,
} from './comment-search';

/** Binds one value as the next placeholder of a query being built, and returns its `$n`. */
type Bind = (value: unknown) => string;

/** A query's placeholders, numbered in the order the SQL text binds them. */
function sqlBinder(): { bind: Bind; params: unknown[] } {
  const params: unknown[] = [];
  return {
    params,
    bind: (value) => {
      params.push(value);
      return `$${params.length}`;
    },
  };
}

/** The number of a `$n` placeholder. */
function placeholderIndex(placeholder: string): number {
  return Number(placeholder.slice(1));
}

/**
 * A list ranked by `forYouScoreSql` with a snapshot (`for-you-feed.ts`): Pour toi, and the CanaReels
 * viewer asked `ranked`.
 */
interface RankedArm {
  /** Names the list in the snapshot's key and the logs. */
  list: string;
  /**
   * The joins after `FROM posts LEFT JOIN associations assoc`, the admission, the placement, as of
   * `asOf` (a `timestamptz` SQL expression: the ranking's instant).
   */
  candidates: (bind: Bind, asOf: string) => { join: string; admitted: string; at: string };
  /** Every filter a served row passes, on every page. */
  filters: (bind: Bind) => string;
  /** The reader's blocked accounts, for the select's comment filter. */
  blockedIds: string[];
  /** Posts merged into the window from outside the candidates (Pour toi's suggestions). */
  suggestedIds: () => Promise<string[]>;
  /** Pour toi: the bands (`forYouBandSql`) come before the score; CanaReels has none. */
  banded: boolean;
}
import {
  authorDoorHoldsSql,
  commentsWithheldFromViewerSql,
  postVisibilityReasonsSql,
  postVisibleToViewerSql,
  readInFeedAudience,
  reviewCohortAuthorFilterSql,
  type PostAccessIntent,
} from '../spaces/reader-spaces';
import {
  POST_EDIT_PUBLISHER_ONLY,
  POST_HIDDEN_READ_ONLY,
  bdeModerationReadsPostSql,
} from '../spaces/bde-moderation';
import { journalModerationAct, staffCapacity } from '../moderation/moderation-journal';
import { sameSideOfReviewCohort } from '../review-cohort';
import { PINNED_FOR_VIEWER_IDS_SQL, pinnedForViewerSql, type PinSpace } from './space-pins';
import { SpacePinsService } from './space-pins.service';
import { SCHEDULED_EDIT_CANDIDATES_SQL, SCHEDULED_EDIT_LIMIT } from './scheduled-edit';
import { assertFormNotDraft, respondentFormWhere } from '../forms/form-status';
import {
  assertAuthorManagesForm,
  assertFormOfAssociation,
  managesForm,
} from '../forms/form-ownership';
import { Form } from '../forms/entities/form.entity';
import {
  assertNoFormOnAnonymousPost,
  assertNoInlineFormsList,
  withholdFormsOfHiddenAuthor,
} from './attached-form';
import {
  commentsWithheldPostIds,
  ownEntryOnly,
  withheldReactions,
  withholdCommentsAndPeople,
} from './comments-withheld';
import {
  PERSONAL_REPUBLISHING_ASSOCIATION_TYPES,
  REPUBLISHING_ASSOCIATION_TYPES,
  dropRepublicationsOf,
  lockPostRow,
  republishersOf,
  type Republisher,
} from './republication-sql';
import { postAreaRefusal } from '../common/post-refusal-codes';

/** What the writer rule (`viewerSeesWriter`) reads of a reader: the moderation half of the context. */
type WriterViewer = Pick<PostViewerContext, 'viewerId' | 'isGlobalAdmin' | 'moderatedIds'>;

/** What the writer rule reads of a post: under which name it was published, and by whom. */
interface ServedWriterPost {
  id?: string;
  anonymous?: boolean;
  associationId?: string | null;
  authorId?: string | null;
}

/** A row of `/posts/hidden`: the post's id, and its columns as served to this moderator. */
type HiddenPostRow = Record<string, unknown> & { id: string };

/**
 * Who is reading, and what they already hold - resolved once per request and carried into every
 * shaping helper, so each row can be stamped with what that reader may do to it.
 */
interface PostViewerContext {
  /** The reader, when there is one. An anonymous reader manages nothing. */
  viewerId: string | undefined;
  /** Platform administrator: manages every post, member or not. */
  isGlobalAdmin: boolean;
  /**
   * Ids, among the batch, of the posts the reader moderates as a BDE `MODERATE` holder - those in
   * the spaces its BDE governs (owner, 2026-11-02; `AssociationsService.moderatedPostIds`). Empty for
   * a global admin, who moderates every post (`isGlobalAdmin` decides that).
   */
  moderatedIds: Set<string>;
  /** Associations where the reader holds `POST_AS_ASSO`, hence may manage what was said in their name. */
  managedAssociationIds: Set<string>;
  /**
   * Every association, of a kind that republishes, in whose name the reader may publish - the
   * associations they could republish a post AS (D38). Empty for a global admin, who may republish
   * as any (`isGlobalAdmin` decides that).
   */
  republishAsIds: Set<string>;
  /**
   * Ids, among the batch, of the posts the reader can see WITHOUT a nominative read grant - the
   * predicate every write a grant never opened (a vote, a republication) enforces. A grant-only
   * post is absent. Unused for a global admin, who sees every post by its id.
   */
  grantFreeIds: Set<string>;
  /**
   * Of `grantFreeIds`, those the reader sees FIRST-HAND - leaving member reposts out too
   * (`memberReposts: false`): what a republication enforces, so an association is never the second
   * step of a chain that began with a member's repost (WP-F6, Opus review 2026-11-01). A vote keeps
   * `grantFreeIds`: a repost opens a post to every reader-side act a follow opens.
   */
  firstHandIds: Set<string>;
  /**
   * D38b: the associations the reader may ask an author IN THE NAME OF - `POST_AS_ASSO` HELD (a
   * global admin included: the tier grants nothing here), of the kind that may ask, not archived.
   */
  personalRepublishAsIds: Set<string>;
  /**
   * D38b: ids, among the batch, of the personal posts the server would let this reader ask about -
   * `PersonalRepublicationsService.resolveRecipient`'s own refusals, read in ONE query.
   */
  requestablePersonalIds: Set<string>;
  /** D38b: per post, the standing requests of the reader's associations (any status but withdrawn). */
  personalRequests: Map<string, StandingPersonalRequest[]>;
  /** WP-F6: what the page's cards say and offer about member reposts (`memberRepostContext`). */
  memberReposts: MemberRepostContext;
  /**
   * WP-PIN: ids, among the batch, of the posts SHOWN pinned in one of the reader's pin spaces (their
   * own and their read grants' cells, `pinnedForViewerSql`) - the served `pinned`.
   */
  pinnedIds: Set<string>;
  /** WP-PIN: per post, the spaces where the reader may pin it, with the pin's state there. */
  pinSpaces: Map<string, PinSpace[]>;
  /**
   * Ids, among the batch, of the posts whose comments and people are WITHHELD from this reader: a
   * named reader whose only door is the read grant, switch "voit les commentaires" off (owner,
   * 2026-11-04) - `commentsWithheldPostIds`, the one predicate. Served as `canSeeComments: false`.
   */
  commentsWithheldIds: Set<string>;
  /**
   * Ids, among the batch, of the posts the reader may ACT on as a reader - open to them by the
   * audience predicate with no admin widening (`postVisibleToViewerSql`, grants counted, as a reaction
   * asks). `null` means every post of the batch: a reader who moderates none of it is only ever
   * served a post they see. Read for a platform admin and for a BDE moderator of a post of the
   * batch, who may be served it through the moderation read (2026-11-14; owner, 2026-11-15).
   * Served as `canParticipate`.
   */
  participableIds: Set<string> | null;
  /**
   * The reader's account is muted (`user_moderation.isMuted`, the row `assertNotMuted` reads):
   * their votes and comment likes are refused, so `canVote` and `canLikeComments` read false and
   * the client draws the controls disabled rather than refusing after a tap (moderation-authority,
   * decision 9). One read per request, none for a reader who is not logged in.
   */
  muted: boolean;
}

/** A request one of the reader's associations made for a personal post and that still stands (D38b). */
interface StandingPersonalRequest {
  associationId: string;
  /** Named on the card ("Demande envoyee au nom de X"). */
  associationName: string;
  proposalId: string;
  status: 'pending' | 'accepted' | 'refused';
}

/** What the card is told of one: the accepted ones are already in `republishedBy`. */
type PersonalRepublicationRequestState = StandingPersonalRequest & {
  status: 'pending' | 'refused';
};

/**
 * What one reader may do with one post, decided by the server and rendered as-is by the client.
 *
 * One field per control, because the controls do not share a rule: a moderator deletes and pins a
 * post they did not publish and may still report it, but never edits it; the association's own
 * officer edits and deletes but pins nothing and has nobody to report themselves to.
 */
interface PostCapabilities {
  /** The bin (and, for an older client, the pencil too - which is why `canEdit` was added beside it). */
  canManage: boolean;
  /**
   * The pencil: the post's AUTHOR alone (its publisher - for an association's post, whoever speaks
   * for it). Never a BDE moderator, never the platform admin (owner, 2026-11-02: "tout sauf changer
   * l'integrite du post"), so it can be false where `canManage` is true.
   */
  canEdit: boolean;
  /**
   * The pin (WP-PIN): a PROMOTION per space, not moderation - true when `pinSpaces` is not empty, i.e.
   * the reader governs (platform admin, or `MODERATE` in its BDE) a space where the post is visible.
   */
  canPin: boolean;
  /** WP-PIN: the spaces the pin menu lists, each `shown`, `pending` ("en attente") or not pinned. */
  pinSpaces: PinSpace[];
  /** WP-PIN: shown pinned in one of the READER's spaces (their own, or a read grant's cell). */
  pinned: boolean;
  /**
   * The flag. Withheld from the post's own publisher - reporting yourself means nothing - and from a
   * reader who may not act on it (`canParticipate` false): the report asks the reader's gate.
   */
  canReport: boolean;
  /**
   * The reader may react to and comment on this post: it is open to them as a reader. False only
   * for a platform admin served it by the moderation read (the post by id) outside their own
   * audience (2026-11-14): the card then offers no reaction, comment or report control.
   */
  canParticipate: boolean;
  /** Clears an anonymous post's flag, revealing its author. The moderation tier (`viewerModerates`). */
  canUnmaskAnonymous: boolean;
  /**
   * "Republier" (D38): an association post, and the reader may publish as at least one OTHER
   * association that has not republished it yet. The server checks the chosen one again.
   */
  canRepublish: boolean;
  /** "Proposer a une association": an association post its reader may publish in the name of. */
  canProposeRepublication: boolean;
  /**
   * The republishers (ids among `republishedBy`) whose republication this reader may withdraw - an
   * association removes its OWN (D38), so these are the ones the reader may publish as; and the
   * AUTHOR of a personal post removes ANY republication of it (D38b).
   */
  canUnrepublishAs: string[];
  /**
   * "Demander a republier" (D38b): a personal, non-anonymous post by somebody else,
   * seen without a grant, no block either way with its author, and at least one association of the
   * reader's (`POST_AS_ASSO` held, of the kind that may ask) neither carrying it nor having asked.
   * On the reader's OWN such post (D38b amended, 2026-11-29) it is "Republier en tant que...": the
   * same route republishes at once, so only an association already carrying it is left out.
   */
  canRequestRepublication: boolean;
  /**
   * The requests the reader's associations made for this personal post that still stand and are
   * not yet a republication (D38b): `pending` draws "Demande envoyee" and its withdrawal, `refused`
   * removes that association from the choices. Empty on any other post.
   */
  republicationRequests: PersonalRepublicationRequestState[];
  /**
   * The poll options may be voted: the reader sees the post by a right other than a read grant
   * (a grant opens read, react and comment, never a vote - `assertVisible` 'VOTE').
   */
  canVote: boolean;
  /**
   * The reader may like a comment of this post: they participate (`canParticipate`) and are not
   * muted - the mute refuses a comment like (`likeComment`), so the heart is drawn disabled.
   */
  canLikeComments: boolean;
  /**
   * The comments (the button, the count, the thread) and the lists of people on this post (who
   * reacted, who voted what) are shown to this reader. False only for a named reader whose ONLY door
   * is a read grant, switch "voit les commentaires" off (owner, 2026-11-04): their row then carries
   * no `comments` and no `commentCount`, its reactions are their own plus `otherReactionCounts`, and
   * its polls are tallies (`withholdCommentsAndPeople`).
   */
  canSeeComments: boolean;
  /** WP-F6 "Republier pour mes abonnes": the reader may repost it now (the write's own rules). */
  canRepost: boolean;
  /** WP-F6: the reader reposted it, so the card offers to take it back. */
  repostedByMe: boolean;
  /** WP-F6: the people the reader FOLLOWS who reposted it, oldest first - "Republie par Y". */
  repostedBy: Reposter[];
  /**
   * WP-F6: on the reader's OWN personal, non-anonymous post only, its repost consent (the post's
   * override and what applies); absent on every other card.
   */
  repostConsent?: RepostConsent;
  /**
   * WP-F6: beside `repostConsent`, on the reader's OWN personal post only, how many people its
   * author is shown as having reposted it ("Republie par N personnes", the list behind it).
   */
  repostCount?: number;
}

/** The most `getById` reads of one `getByIds` batch in flight at once. */
const POSTS_BY_IDS_CONCURRENCY = 8;

/** Core post service: creation, listing (with Redis cache), search, scheduling, and moderation. */
@Injectable()
export class PostsService {
  private readonly logger = new Logger(PostsService.name);
  private static readonly LIST_CACHE_TTL = 30; // seconds

  /** PostgreSQL BIGINT fields break JSON.stringify - convert to Number. */
  private stripBigIntForJson<T>(value: T): T {
    return JSON.parse(
      JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? Number(v) : v))
    ) as T;
  }

  constructor(
    @InjectRepository(Post) private readonly postRepo: Repository<Post>,
    private readonly redis: RedisService,
    private readonly followsService: FollowsService,
    private readonly associationsService: AssociationsService,
    private readonly notifications: PostNotificationsService,
    private readonly mediaRetention: PostMediaRetentionService,
    private readonly usage?: UsageActivity
  ) {}

  private commentIdentityService?: CommentIdentityService;
  private spacePinsService?: SpacePinsService;

  /**
   * The per-space pins (WP-PIN), for the page context only - the writes go through the controller's
   * injected instance. Built from what this service holds, like `commentIdentity`, so the specs that
   * construct this service by hand are not all re-wired; the service is stateless.
   */
  private get spacePins(): SpacePinsService {
    return (this.spacePinsService ??= new SpacePinsService(this.postRepo, this.redis));
  }

  /**
   * Who a comment speaks as and what each reader sees of it. Built from the two dependencies this
   * service already holds, so the fourteen specs that construct it by hand are not all re-wired.
   */
  private get commentIdentity(): CommentIdentityService {
    return (this.commentIdentityService ??= new CommentIdentityService(
      this.associationsService,
      this.postRepo
    ));
  }

  private listPostsCacheKey(
    feed: string,
    viewerUserId: string | undefined,
    promo: number | undefined,
    formation: string | undefined,
    limit: number,
    offset: number,
    kind: PostKind | undefined,
    singleMedia: SingleMediaMode | undefined,
    withReplays: boolean,
    ranked: boolean,
    asOf: string | undefined,
    cursor?: string
  ) {
    return postListCacheKey({
      ranked,
      asOf,
      cursor,
      feed,
      viewerUserId,
      promo,
      formation,
      limit,
      offset,
      kind,
      singleMedia,
      withReplays,
    });
  }

  /**
   * Excludes a row whose time is up - a reel past its month, a replay past its three days - in EVERY
   * read that serves posts, and a LIVE REPLAY from every read that has not said it can draw one.
   *
   * The worker deletes an expired row at its next hourly tick, and one whose blob will not delete
   * waits longer; neither may ever be on screen. So the rule that a row is dead past `expiresAt`
   * is a clause of the query, not a thing the worker's timing makes true. A post has a NULL
   * `expiresAt` and the first branch keeps it. A replay is served only where the client asked for
   * one (`withReplays`, the feed and the CanaReels list): search, the linked event, every other list
   * leave it out, so an installed build never draws one wrong (docs/wiki/live-replays.md).
   */
  private liveReelFilterSql(withReplays = false): string {
    return `AND (posts."expiresAt" IS NULL OR posts."expiresAt" > NOW())${
      withReplays
        ? ''
        : `
         AND posts.kind <> 'replay'`
    }`;
  }

  /**
   * THE REMOVED VIEWER (docs/wiki/live-replays.md section 4): a replay is never listed to a viewer
   * its broadcaster removed from the live - the list's statement of `readPostOpenVerdict`'s term.
   * `viewer` is the arm's placeholder for the reader's id. Empty without replays in the page.
   */
  private replayNotRemovedSql(withReplays: boolean, viewer: string): string {
    if (!withReplays) return '';
    return `AND (posts.kind <> 'replay' OR NOT EXISTS (SELECT 1 FROM live_removed_viewers rv
           WHERE rv."liveId" = posts."liveId" AND rv."viewerId" = ${viewer}))`;
  }

  /**
   * The `kind` the caller restricted the page to; ABSENT MEANS BOTH. The value is matched against
   * the two literals rather than interpolated, so nothing a client sends reaches the SQL text.
   */
  private kindFilterSql(kind: PostKind | undefined, singleMedia?: SingleMediaMode): string {
    // A replay is drawn full screen like a reel: it is in the CanaReels list when the page asked for
    // replays at all (`liveReelFilterSql` drops it otherwise).
    if (kind === 'reel' && singleMedia) {
      return `AND (posts.kind IN ('reel', 'replay') OR (posts.kind = 'post' AND ${singleMediaSql(singleMedia)}))`;
    }
    if (kind === 'reel') return `AND posts.kind IN ('reel', 'replay')`;
    if (kind === 'post') return `AND posts.kind = 'post'`;
    return '';
  }

  /**
   * A list page's order. THE CANAREELS LIST (`kind=reel`) IS NEWEST FIRST AND NOTHING ELSE (lead's
   * decision, 2026-10-19): a pin is a feed concept, and a pinned reel or photo post heading the
   * full-screen list would greet every reader with the same page. Every other list keeps its pinned
   * posts first - pinned FOR THIS READER, in one of their spaces (WP-PIN, `pinnedForViewerSql`):
   * `viewer` is the SQL placeholder holding their id, NULL for nobody. THE ORDER IS TOTAL: `id` breaks a tie of `publishedAt` (scheduled posts published
   * at the same instant), so an `OFFSET` page can neither repeat nor skip a row.
   *
   * `at` is the instant a row is placed at: its `publishedAt`, except in the Associations feed,
   * and "Suivis", where a carried post sits at its latest counted republication
   * (`republishedFeedAtSql`).
   */
  private listOrderSql(
    kind: PostKind | undefined,
    viewer: string,
    at = 'posts."publishedAt"'
  ): string {
    return kind === 'reel'
      ? `ORDER BY ${at} DESC, posts.id DESC`
      : `ORDER BY ${pinnedForViewerSql('posts', viewer)} DESC, ${at} DESC, posts.id DESC`;
  }

  /**
   * Throws the whole feed cache away, for every reader.
   *
   * It used to delete eight literal keys, and every one of them named the ANONYMOUS reader at
   * offset 0 - so a signed-in reader's page, whose key carries their own id, survived every create,
   * delete, pin and moderation hide until the 30-second TTL expired. `AssociationsService` already
   * swept the whole prefix for a branding change; the service that WRITES the posts covered less of
   * its own cache than the one that merely renames things in it. Both go through
   * `invalidatePostListCache` now, which is the only thing that knows the prefix.
   */
  private async invalidateListCache() {
    try {
      await invalidatePostListCache(this.redis);
    } catch (e: unknown) {
      // A SWALLOWED BRANCH LOGS: a sweep that failed leaves a deleted post on screen for up to the
      // TTL, and that is exactly the symptom nobody can attribute without this line.
      this.logger.warn(
        `[CACHE] feed cache invalidation failed - if the generation did not move, pages stay stale for up to ${PostsService.LIST_CACHE_TTL}s`,
        e
      );
    }
  }

  /** The reader who holds nothing: nobody is logged in, so no control is drawn and none is owed. */
  private static readonly EMPTY_VIEWER: PostViewerContext = {
    viewerId: undefined,
    isGlobalAdmin: false,
    moderatedIds: new Set(),
    managedAssociationIds: new Set(),
    republishAsIds: new Set(),
    grantFreeIds: new Set(),
    firstHandIds: new Set(),
    personalRepublishAsIds: new Set(),
    requestablePersonalIds: new Set(),
    personalRequests: new Map(),
    memberReposts: EMPTY_MEMBER_REPOST_CONTEXT,
    pinnedIds: new Set(),
    pinSpaces: new Map(),
    commentsWithheldIds: new Set(),
    participableIds: new Set(),
    muted: false,
  };

  /**
   * Builds the per-reader context for a batch of rows: two queries for a whole page, whatever its
   * length, and none at all for a reader whose answer is already known.
   *
   * A global administrator short-circuits the moderation and management fields - the admin tier
   * holds them. The grant-free set (a vote, a republication) and the D38b fields are read for an
   * administrator too: participating and asking an author are rights the administrator tier does
   * not grant (2026-11-14), so they need their own sight and memberships like anybody else.
   */
  private async viewerContext(
    rows: { id?: string; associationId?: string | null }[],
    viewerId: string | undefined,
    isGlobalAdmin: boolean
  ): Promise<PostViewerContext> {
    if (!viewerId) return PostsService.EMPTY_VIEWER;
    const muted = await this.viewerIsMuted(viewerId);
    const postIds = rows.map((row) => row.id).filter((id): id is string => !!id);
    const personalIds = rows
      .filter((row) => row.id && !row.associationId)
      .map((row) => row.id as string);
    if (isGlobalAdmin) {
      // Read only when the page holds a personal post: nothing else of an administrator's needs it.
      const memberships =
        personalIds.length > 0
          ? await this.republishAsOf(viewerId)
          : { all: new Set<string>(), personal: new Set<string>() };
      const adminAssociationIds = rows
        .map((row) => row.associationId)
        .filter((id): id is string => !!id);
      // A vote and a republication ask an admin the ordinary reader's right (2026-11-14), so their
      // controls are read from the same grant-free set as anyone's - one query for the page.
      const grantFree = await this.grantFreeVisibleIds(postIds, viewerId);
      // What they may act on, and whose comments are withheld from them, as the reader they are:
      // the moderation read opens a post to an admin, never a reaction or a comment (2026-11-14).
      const participableIds = await this.readerVisibleIds(postIds, viewerId);
      return {
        memberReposts: await memberRepostContext(this.postRepo.manager, postIds, viewerId),
        ...(await this.pinContext(postIds, viewerId, true)),
        commentsWithheldIds: await commentsWithheldPostIds(
          this.postRepo.manager,
          postIds.filter((id) => participableIds.has(id) && !grantFree.grantFreeIds.has(id)),
          viewerId
        ),
        participableIds,
        muted,
        viewerId,
        isGlobalAdmin: true,
        moderatedIds: new Set(),
        // Their OWN memberships, not the admin tier: the pencil is the author's alone, and an admin
        // is the author of an association's post only by holding POST_AS_ASSO there (2026-11-02).
        managedAssociationIds:
          adminAssociationIds.length > 0
            ? await this.associationsService.mayActOnAny(
                viewerId,
                adminAssociationIds,
                AssociationPermissionFlag.POST_AS_ASSO
              )
            : new Set<string>(),
        republishAsIds: new Set(),
        grantFreeIds: grantFree.grantFreeIds,
        firstHandIds: grantFree.firstHandIds,
        ...(await this.personalRequestContext(personalIds, viewerId, memberships.personal)),
      };
    }
    const associationIds = rows.map((row) => row.associationId).filter((id): id is string => !!id);
    const [managedAssociationIds, moderatedIds, memberships, grantFree, memberReposts, pins] =
      await Promise.all([
        this.associationsService.mayActOnAny(
          viewerId,
          associationIds,
          AssociationPermissionFlag.POST_AS_ASSO
        ),
        this.associationsService.moderatedPostIds(viewerId, postIds),
        this.republishAsOf(viewerId),
        this.grantFreeVisibleIds(postIds, viewerId),
        memberRepostContext(this.postRepo.manager, postIds, viewerId),
        this.pinContext(postIds, viewerId, false),
      ]);
    // A BDE moderator may be served a post they moderate through the moderation read (owner,
    // 2026-11-15: "Oui, dans ses espaces"), never to act on it outside their own audience: those
    // posts alone are asked the ordinary reader's predicate. `null` when they moderate none of the
    // page - every post served is then one they see, and no query is made.
    const participableIds =
      moderatedIds.size > 0 ? await this.participableAmong(postIds, moderatedIds, viewerId) : null;
    // Only a post the reader does NOT see without a grant can have its comments withheld (the
    // predicate's own last term), so the predicate is asked of those alone: none on an ordinary
    // reader's page, and no query for it at all. A post read as its moderator is not withheld.
    const commentsWithheldIds = await commentsWithheldPostIds(
      this.postRepo.manager,
      postIds.filter(
        (id) =>
          !grantFree.grantFreeIds.has(id) && (participableIds === null || participableIds.has(id))
      ),
      viewerId
    );
    return {
      memberReposts,
      ...pins,
      viewerId,
      isGlobalAdmin: false,
      moderatedIds,
      managedAssociationIds,
      republishAsIds: memberships.all,
      grantFreeIds: grantFree.grantFreeIds,
      firstHandIds: grantFree.firstHandIds,
      commentsWithheldIds,
      participableIds,
      muted,
      ...(await this.personalRequestContext(personalIds, viewerId, memberships.personal)),
    };
  }

  /**
   * Whether the reader's account is muted: the same `user_moderation.isMuted` row
   * `ModerationService.isUserMuted` answers, read here by one query so the served controls and the
   * guard cannot disagree.
   */
  private async viewerIsMuted(viewerId: string): Promise<boolean> {
    const rows: { isMuted: boolean }[] = await this.postRepo.manager.query(
      `SELECT "isMuted" FROM user_moderation WHERE "userId" = $1`,
      [viewerId]
    );
    return rows?.[0]?.isMuted === true;
  }

  /**
   * WP-PIN, for a page: which posts are pinned for this reader, and where the reader may pin each.
   * Two queries for the page, read with the same rank the feed sorts by (`space-pins.ts`).
   */
  private async pinContext(
    postIds: string[],
    viewerId: string,
    isGlobalAdmin: boolean
  ): Promise<Pick<PostViewerContext, 'pinnedIds' | 'pinSpaces'>> {
    if (postIds.length === 0) return { pinnedIds: new Set(), pinSpaces: new Map() };
    const [pinnedRows, pinSpaces] = await Promise.all([
      this.postRepo.manager.query(PINNED_FOR_VIEWER_IDS_SQL, [
        postIds,
        viewerId,
      ]) as Promise<unknown>,
      this.spacePins.pinSpacesFor(postIds, { userId: viewerId, isGlobalAdmin }),
    ]);
    const pinnedIds = new Set(
      Array.isArray(pinnedRows) ? (pinnedRows as { id: string }[]).map((r) => r.id) : []
    );
    return { pinnedIds, pinSpaces };
  }

  /**
   * Of `postIds`, those `viewerId` sees as an ORDINARY READER - the audience predicate, grants
   * counted, no admin widening: what a reaction or a comment asks (`readPostOpenVerdict` without
   * `allowHidden`). One query for the page; asked of whoever may be served a post through the
   * moderation read - a platform admin, a BDE moderator (`participableIds`).
   */
  private async readerVisibleIds(postIds: string[], viewerId: string): Promise<Set<string>> {
    if (postIds.length === 0) return new Set();
    const rows: unknown = await this.postRepo.manager.query(
      `SELECT posts.id FROM posts WHERE posts.id = ANY($1::uuid[])
         AND ${postVisibleToViewerSql('posts', '$2', { linkDoor: true })}`,
      [postIds, viewerId]
    );
    const ids = new Set((Array.isArray(rows) ? (rows as { id: string }[]) : []).map((r) => r.id));
    if (ids.size < postIds.length) {
      this.logger.debug(
        `[VISIBILITY] moderator ${viewerId.slice(0, 8)}: ${postIds.length - ids.size} of ${postIds.length} post(s) served by the moderation read only`
      );
    }
    return ids;
  }

  /**
   * A BDE moderator's `participableIds`: every post of the page they do not moderate (served to
   * them by the ordinary predicate, so seen), plus those they moderate AND see as a reader. Only
   * the moderated ones are queried.
   */
  private async participableAmong(
    postIds: string[],
    moderatedIds: Set<string>,
    viewerId: string
  ): Promise<Set<string>> {
    const moderated = postIds.filter((id) => moderatedIds.has(id));
    const seen = await this.readerVisibleIds(moderated, viewerId);
    return new Set(postIds.filter((id) => !moderatedIds.has(id) || seen.has(id)));
  }

  /**
   * Of `postIds`, those `viewerId` sees WITHOUT a read grant - ONE query for a page, through the
   * same `postVisibleToViewerSql` (`readGrants: false`) that `assertVisible(.., 'VOTE')` and the
   * republication path enforce, so a control is offered exactly when its write is accepted.
   */
  private async grantFreeVisibleIds(
    postIds: string[],
    viewerId: string
  ): Promise<{ grantFreeIds: Set<string>; firstHandIds: Set<string> }> {
    const grantFreeIds = new Set<string>();
    const firstHandIds = new Set<string>();
    if (postIds.length === 0) return { grantFreeIds, firstHandIds };
    const rows: unknown = await this.postRepo.manager.query(
      `SELECT posts.id,
              ${postVisibleToViewerSql('posts', '$2', { readGrants: false, memberReposts: false, linkDoor: true })} AS "firstHand"
         FROM posts WHERE posts.id = ANY($1::uuid[])
         AND ${postVisibleToViewerSql('posts', '$2', { readGrants: false, linkDoor: true })}`,
      [postIds, viewerId]
    );
    for (const r of Array.isArray(rows) ? (rows as { id: string; firstHand: boolean }[]) : []) {
      grantFreeIds.add(r.id);
      if (r.firstHand === true) firstHandIds.add(r.id);
    }
    return { grantFreeIds, firstHandIds };
  }

  /**
   * The associations `viewerId` could republish a post AS: membership rows holding `POST_AS_ASSO`,
   * of a type that republishes (`all`, D38), and among them those that may ASK an author (D38b:
   * `personal` - its own kind allowlist, which names the same kinds since 2026-11-02, and not
   * archived). Membership alone is exact here because
   * `POST_AS_ASSO` is in `SUPER_ADMIN_EXCLUDED_FLAGS` - no BDE tier borrows another association's
   * voice. ONE query for both.
   */
  private async republishAsOf(
    viewerId: string
  ): Promise<{ all: Set<string>; personal: Set<string> }> {
    const rows: unknown = await this.postRepo.manager.query(
      `SELECT am."associationId", a.type, COALESCE(a.archived, false) AS archived
         FROM association_members am
         JOIN associations a ON a.id = am."associationId"
        WHERE am."userId" = $1 AND (am.permissions & $2) <> 0 AND a.type = ANY($3::text[])`,
      [viewerId, AssociationPermissionFlag.POST_AS_ASSO, REPUBLISHING_ASSOCIATION_TYPES]
    );
    const list = Array.isArray(rows)
      ? (rows as { associationId: string; type?: string; archived?: boolean }[])
      : [];
    return {
      all: new Set(list.map((r) => r.associationId)),
      personal: new Set(
        list
          .filter(
            (r) =>
              !!r.type && PERSONAL_REPUBLISHING_ASSOCIATION_TYPES.includes(r.type) && !r.archived
          )
          .map((r) => r.associationId)
      ),
    };
  }

  /**
   * D38b, for a page: which personal posts the reader may ask about, and what their associations
   * already asked. Two queries, and none for a reader who speaks for no association that may ask or
   * a page with no personal post.
   *
   * The requestable set is `PersonalRepublicationsService.resolveRecipient`'s refusals as ONE
   * predicate - not withheld, personal, not anonymous, seen without a grant and without the
   * administrator's by-id reach, no block either way - so the menu entry is offered exactly when the
   * request would be accepted (the caps aside, which only a write can count). The reader's OWN post
   * is in it since 2026-11-29: the author asking republishes at once (D38b amended).
   */
  private async personalRequestContext(
    personalIds: string[],
    viewerId: string,
    personalRepublishAsIds: Set<string>
  ): Promise<
    Pick<
      PostViewerContext,
      'personalRepublishAsIds' | 'requestablePersonalIds' | 'personalRequests'
    >
  > {
    const none = {
      personalRepublishAsIds,
      requestablePersonalIds: new Set<string>(),
      personalRequests: new Map<string, StandingPersonalRequest[]>(),
    };
    if (personalIds.length === 0 || personalRepublishAsIds.size === 0) return none;
    const [requestable, standing]: unknown[] = await Promise.all([
      this.postRepo.manager.query(
        `SELECT posts.id AS "requestableId" FROM posts
          WHERE posts.id = ANY($1::uuid[]) AND posts."associationId" IS NULL
            AND NOT COALESCE(posts.anonymous, false)
            AND NOT posts."hiddenByModeration"
            AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= now())
            AND (posts."expiresAt" IS NULL OR posts."expiresAt" > now())
            AND posts.kind <> 'replay'
            AND ${postVisibleToViewerSql('posts', '$2', { readGrants: false, memberReposts: false, linkDoor: true })}
            AND NOT EXISTS (SELECT 1 FROM user_blocks req_block
              WHERE (req_block."blockerId" = $2 AND req_block."blockedId" = posts."authorId")
                 OR (req_block."blockerId" = posts."authorId" AND req_block."blockedId" = $2))`,
        [personalIds, viewerId]
      ),
      this.postRepo.manager.query(
        `SELECT p."subjectId", p."fromAssociationId", p.id, p.status, a.name AS "associationName"
           FROM proposals p JOIN associations a ON a.id = p."fromAssociationId"
          WHERE p.kind = 'repost-personal' AND p.status <> 'withdrawn'
            AND p."subjectId" = ANY($1::uuid[]) AND p."fromAssociationId" = ANY($2::uuid[])`,
        [personalIds, [...personalRepublishAsIds]]
      ),
    ]);
    const requestablePersonalIds = new Set(
      Array.isArray(requestable)
        ? (requestable as { requestableId: string }[]).map((r) => r.requestableId)
        : []
    );
    const personalRequests = new Map<string, StandingPersonalRequest[]>();
    const standingRows = Array.isArray(standing)
      ? (standing as {
          subjectId: string;
          fromAssociationId: string;
          associationName: string;
          id: string;
          status: StandingPersonalRequest['status'];
        }[])
      : [];
    for (const row of standingRows) {
      const list = personalRequests.get(row.subjectId) ?? [];
      list.push({
        associationId: row.fromAssociationId,
        associationName: row.associationName,
        proposalId: row.id,
        status: row.status,
      });
      personalRequests.set(row.subjectId, list);
    }
    return { personalRepublishAsIds, requestablePersonalIds, personalRequests };
  }

  /**
   * Stamps `republishedBy` ("Republie par X, Y") onto each post of a page, in ONE query, BEFORE the
   * rows are shaped - `canRepublish` reads it to leave out the associations that already did. A
   * PERSONAL post is stamped too since D38b: its author may have let associations carry it.
   */
  private async attachRepublishers(
    rows: { id: string; associationId?: string | null; republishedBy?: Republisher[] }[]
  ): Promise<void> {
    const byPost = await republishersOf(
      this.postRepo.manager,
      rows.map((r) => r.id)
    );
    for (const row of rows) row.republishedBy = byPost.get(row.id) ?? [];
  }

  /**
   * Is this reader the post's PUBLISHER - the one whose name is on it?
   *
   * The two kinds of post answer to two different owners, and conflating them is the bug this
   * replaced:
   * - a PERSONAL post belongs to whoever wrote it, and to nobody else;
   * - a post in an association's name belongs to the ASSOCIATION. Whoever may speak in its name may
   *   correct what was said, and authorship grants nothing extra - an officer who lost the right to
   *   speak for the association has no business editing what it said. That right is `POST_AS_ASSO`
   *   and nothing wider: a BDE super-admin is deliberately excluded from it
   *   (`SUPER_ADMIN_EXCLUDED_FLAGS`), speaking for an association being an identity rather than a
   *   right over its data. Everyone who ever published such a post held that flag at the time -
   *   `canPostAs` is the same predicate - so this takes nothing from anyone still entitled to it.
   */
  private viewerIsPublisher(
    post: { authorId?: string | null; associationId?: string | null },
    viewer: PostViewerContext
  ): boolean {
    if (!viewer.viewerId) return false;
    if (post.associationId) return viewer.managedAssociationIds.has(post.associationId);
    return !!post.authorId && post.authorId === viewer.viewerId;
  }

  /** The reader moderates this post: a platform admin, or a BDE whose governed spaces hold it. */
  private viewerModerates(post: { id?: string }, viewer: WriterViewer): boolean {
    return viewer.isGlobalAdmin || (!!post.id && viewer.moderatedIds.has(post.id));
  }

  /**
   * What this reader may do with this post - the answer behind every control on the card, and
   * behind the guards that accept the matching write.
   *
   * These are SERVED FIELDS rather than client-side comparisons because a post published in an
   * association's name has its `authorId` stripped from every response on purpose - that anonymity
   * is the feature - so no client can tell its own post from anyone else's, nor the association's
   * officers from strangers. It had to ask the only party that still knows.
   *
   * Three tiers reach a post, and they do not overlap tidily: the platform administrator holds
   * everything; a BDE `MODERATE` holder moderates the posts of the spaces its BDE governs, so it may
   * delete, pin and unmask what it did not publish - never EDIT it (owner, 2026-11-02) - while
   * remaining entitled to report it like any other reader; the publisher corrects and withdraws its
   * own words and pins nothing.
   */
  private viewerCapabilities(
    post: {
      id?: string;
      authorId?: string | null;
      associationId?: string | null;
      anonymous?: boolean;
      republishedBy?: Republisher[];
    },
    viewer: PostViewerContext
  ): PostCapabilities {
    const isPublisher = this.viewerIsPublisher(post, viewer);
    const isModeratorTier = this.viewerModerates(post, viewer);
    const pinSpaces = (post.id && viewer.pinSpaces.get(post.id)) || [];
    const participates =
      !!viewer.viewerId &&
      (viewer.participableIds === null || (!!post.id && viewer.participableIds.has(post.id)));
    return {
      canManage: isModeratorTier || isPublisher,
      // Never on a post moderation hid: the route refuses it (`POST_HIDDEN_READ_ONLY`, `assertMayEdit`),
      // so the pencil is not drawn for anyone - a moderator who wrote it included (they get the
      // moderation read, not the read-only one, and would otherwise be offered a 403).
      canEdit: isPublisher && !(post as { hiddenByModeration?: boolean }).hiddenByModeration,
      canPin: pinSpaces.length > 0,
      pinSpaces,
      pinned: !!post.id && viewer.pinnedIds.has(post.id),
      canReport: !!viewer.viewerId && !isPublisher && participates,
      canParticipate: participates,
      canUnmaskAnonymous: !!post.anonymous && isModeratorTier,
      canRepublish: this.viewerMayRepublish(post, viewer),
      canProposeRepublication:
        !!viewer.viewerId && !!post.associationId && (viewer.isGlobalAdmin || isPublisher),
      canUnrepublishAs: this.viewerMayUnrepublishAs(post, viewer),
      // An admin votes where an ordinary reader would (`assertMayVote`, 2026-11-14).
      canVote: !!viewer.viewerId && !viewer.muted && this.viewerSeesWithoutGrant(post, viewer),
      canLikeComments: participates && !viewer.muted,
      canSeeComments: !post.id || !viewer.commentsWithheldIds.has(post.id),
      canRequestRepublication: this.viewerMayRequestRepublication(post, viewer),
      republicationRequests: post.id
        ? (viewer.personalRequests.get(post.id) ?? []).filter(
            (r): r is PersonalRepublicationRequestState => r.status !== 'accepted'
          )
        : [],
      ...this.memberRepostFields(post.id, viewer),
    };
  }

  /** WP-F6: the card's member-repost fields, read from the page's context. */
  private memberRepostFields(
    postId: string | undefined,
    viewer: PostViewerContext
  ): Pick<
    PostCapabilities,
    'canRepost' | 'repostedByMe' | 'repostedBy' | 'repostConsent' | 'repostCount'
  > {
    const ctx = viewer.memberReposts;
    if (!viewer.viewerId || !postId) {
      return { canRepost: false, repostedByMe: false, repostedBy: [] };
    }
    const consent = ctx.consent.get(postId);
    return {
      canRepost: ctx.repostable.has(postId),
      repostedByMe: ctx.mine.has(postId),
      repostedBy: ctx.reposters.get(postId) ?? [],
      ...(consent
        ? { repostConsent: consent, repostCount: ctx.reposterCount.get(postId) ?? 0 }
        : {}),
    };
  }

  /**
   * `canUnrepublishAs`: an association withdraws its OWN republication (D38) - the ones the reader
   * publishes as, or all for a global admin - and the AUTHOR of a personal post withdraws any (D38b).
   */
  private viewerMayUnrepublishAs(
    post: {
      authorId?: string | null;
      associationId?: string | null;
      republishedBy?: Republisher[];
    },
    viewer: PostViewerContext
  ): string[] {
    if (!viewer.viewerId) return [];
    const ids = (post.republishedBy ?? []).map((r) => r.id);
    if (!post.associationId && post.authorId === viewer.viewerId) return ids;
    return ids.filter((id) => viewer.isGlobalAdmin || viewer.republishAsIds.has(id));
  }

  /** `canRequestRepublication`: see `PostCapabilities` (D38b). */
  private viewerMayRequestRepublication(
    post: { id?: string; authorId?: string | null; republishedBy?: Republisher[] },
    viewer: PostViewerContext
  ): boolean {
    if (!viewer.viewerId || !post.id || !viewer.requestablePersonalIds.has(post.id)) return false;
    // The author's own act settles a request still waiting on them and overrides their own earlier
    // refusal (`ProposalsService.proposeToUser`): only a carrier is taken.
    const own = post.authorId === viewer.viewerId;
    // A muted author's own request is refused (`authorMuted`): offered only when it would be taken.
    if (own && viewer.muted) return false;
    const asked = own ? [] : (viewer.personalRequests.get(post.id) ?? []);
    const taken = new Set([
      ...(post.republishedBy ?? []).map((r) => r.id),
      ...asked.map((r) => r.associationId),
    ]);
    return [...viewer.personalRepublishAsIds].some((id) => !taken.has(id));
  }

  /** The post is in the reader's grant-free set: the rule a vote and a republication enforce. */
  private viewerSeesWithoutGrant(post: { id?: string }, viewer: PostViewerContext): boolean {
    return !!post.id && viewer.grantFreeIds.has(post.id);
  }

  /** `canRepublish`: see `PostCapabilities`. A personal post is never republished AT ONCE (D38b asks its author). */
  private viewerMayRepublish(
    post: { id?: string; associationId?: string | null; republishedBy?: Republisher[] },
    viewer: PostViewerContext
  ): boolean {
    if (!viewer.viewerId || !post.associationId) return false;
    // A grant opens a post to read only, and a member's repost is not a door an association
    // republishes through (no chain): either is a 404 (`RepublicationsService`). An admin too: a
    // republication is participation, asked of their own first-hand sight (2026-11-14).
    if (!post.id || !viewer.firstHandIds.has(post.id)) return false;
    if (viewer.isGlobalAdmin) return true;
    const already = new Set((post.republishedBy ?? []).map((r) => r.id));
    return [...viewer.republishAsIds].some((id) => id !== post.associationId && !already.has(id));
  }

  /**
   * THE ONE RULE FOR "THE WRITER BEHIND A NAME": does THIS reader see the account that wrote a post
   * published under a name that is not that account's - "Anonyme", or an association's (decision
   * 11 of [moderation-authority](docs/wiki/moderation-authority.md), owner 2026-11-15).
   *
   * A personal post signed by its author has nothing to withhold. Otherwise the writer is seen by
   * whoever moderates the post (a platform admin, a BDE whose spaces hold it - `viewerModerates`)
   * and by the writer themself; nobody else, the association's other holders included (nothing was
   * decided for them). The anonymous half is a user request of 2026-09-17: *"il faut aussi qu'un
   * moderateur sache qu'un poste a ete publie en anonyme, meme s'il peut voir le nom du posteur -
   * pareil pour le posteur lui-meme quand il voit son post"*; the association half is the owner's,
   * as an association COMMENT's writer already is (`seesAccount`, `comment-identity.ts`).
   *
   * Every read that serves a post asks THIS, through `withholdWriterUnlessSeen` - the card, by id,
   * the feeds, the search and `/posts/hidden` - so no two screens can disagree about one post.
   */
  private viewerSeesWriter(post: ServedWriterPost, viewer: WriterViewer): boolean {
    if (!post.associationId && !post.anonymous) return true;
    if (this.viewerModerates(post, viewer)) return true;
    return !!viewer.viewerId && viewer.viewerId === post.authorId;
  }

  /**
   * Removes the writer from served row `out` when `viewerSeesWriter` says this reader does not see
   * it - the id and the name columns, and an anonymous post's forms (they would name their
   * manager). The ONLY place a served post loses its `authorId`: a read that builds its rows any
   * other way serves a writer the card hides, which is how `/posts/hidden` once did.
   */
  private withholdWriterUnlessSeen(
    out: Record<string, unknown>,
    post: ServedWriterPost,
    viewer: WriterViewer
  ): void {
    if (this.viewerSeesWriter(post, viewer)) return;
    if (!post.associationId) withholdFormsOfHiddenAuthor(out);
    delete out.authorId;
    delete out.authorDisplayName;
    delete out.authorFirstName;
    delete out.authorLastName;
  }

  /**
   * WITHHOLDS FROM A SERVED POST THE FORMS ITS READER MAY NOT READ (2026-12-19). `posts.forms` is a
   * snapshot `[{id, title}]` written at attach time, so a form since turned back to a draft, deleted,
   * or left in an archived association was still named to everyone, and every card then asked
   * `GET /api/forms/summaries` about it and was told nothing (production iOS log: 55 `not readable by
   * this reader`). The rule is `FormsService.readVerdict`'s, restated from its two parts: a form a
   * respondent can reach (`respondentFormWhere`), or one the reader manages (`managesForm`). Batched
   * per page and per DISTINCT form: two reads, plus one `mayAct` per unreachable form's association.
   * Mutates `rows` in place, beside `commentIdentity.serveRows`.
   */
  private async serveReadableForms(
    rows: { forms?: { id: string }[] | null; attachedFormId?: string | null }[],
    viewer: { userId?: string; isGlobalAdmin: boolean }
  ): Promise<void> {
    const ids = [
      ...new Set(
        rows
          .flatMap((r) => [...(r.forms ?? []).map((f) => f.id), r.attachedFormId ?? null])
          .filter((id): id is string => !!id)
      ),
    ];
    if (ids.length === 0) return;
    const formRepo = this.postRepo.manager.getRepository(Form);
    const reachable = new Set(
      (
        await formRepo.find({
          select: { id: true },
          where: ids.map((id) => respondentFormWhere(id)),
        })
      ).map((f) => f.id)
    );
    const unreachable = ids.filter((id) => !reachable.has(id));
    if (unreachable.length === 0) return;
    const hidden = new Set(unreachable);
    if (viewer.userId) {
      const stored = await formRepo.find({
        select: { id: true, associationId: true, ownerId: true },
        where: { id: In(unreachable), deletedAt: IsNull() },
      });
      for (const form of stored) {
        const manages = await managesForm(
          form,
          { userId: viewer.userId, isGlobalAdmin: viewer.isGlobalAdmin },
          (userId, associationId, flag, opts) =>
            this.associationsService.mayAct(userId, associationId, flag, opts)
        );
        if (manages) hidden.delete(form.id);
      }
    }
    if (hidden.size === 0) return;
    this.logger.debug(
      `[POSTS] ${hidden.size} attached form(s) withheld from a page: the reader may not read them`
    );
    for (const r of rows) {
      if (r.forms) r.forms = r.forms.filter((f) => !hidden.has(f.id));
      if (r.attachedFormId && hidden.has(r.attachedFormId)) r.attachedFormId = null;
    }
  }

  /** Strip publisher identity and attach association display for API responses. */
  private shapeListRow(p: any, viewer: PostViewerContext): any {
    const capabilities = this.viewerCapabilities(p, viewer);
    const polls = servePolls(p.polls, viewer.viewerId);
    const out: any = { ...p, ...capabilities, ...(p.polls !== undefined ? { polls } : {}) };
    foldServedReach(out);
    if (!capabilities.canSeeComments) withholdCommentsAndPeople(out, viewer.viewerId);
    this.withholdWriterUnlessSeen(out, p, viewer);
    if (!p.associationId) return out;
    if (out.assocJoinId) {
      out.association = {
        id: out.assocJoinId,
        name: out.assocName,
        slug: out.assocSlug,
        logoUrl: out.assocLogoUrl,
        type: out.assocType,
      };
    }
    delete out.assocJoinId;
    delete out.assocName;
    delete out.assocSlug;
    delete out.assocLogoUrl;
    delete out.assocType;
    return out;
  }

  /** Anonymize association-authored and flagged-anonymous posts loaded as TypeORM entities. */
  private async toPublicPostFromEntity(
    post: Post,
    viewer: PostViewerContext
  ): Promise<Record<string, unknown>> {
    const raw: any = { ...(post as any) };
    // WP-F6: the author's per-post consent is served to the author alone, as `repostConsent`.
    delete raw.allowReposts;
    foldServedReach(raw);
    // Backward compatibility: expose both `media` (canonical) and `images` (legacy clients).
    if (Array.isArray(raw.media)) {
      raw.images = raw.media;
    }
    await this.attachRepublishers([raw]);
    // BEFORE the author is withheld below: `byPostAuthor` is computed from it.
    if (Array.isArray(raw.comments)) {
      raw.comments = await this.commentIdentity.serve(raw.comments, raw, {
        viewerId: viewer.viewerId,
        isGlobalAdmin: viewer.isGlobalAdmin,
        isModerator: this.viewerModerates(raw, viewer),
      });
    }
    Object.assign(raw, this.viewerCapabilities(raw, viewer));
    if (raw.polls !== undefined) raw.polls = servePolls(raw.polls, viewer.viewerId);
    if (raw.canSeeComments === false) withholdCommentsAndPeople(raw, viewer.viewerId);
    this.withholdWriterUnlessSeen(raw, post, viewer);
    if (!raw.associationId) return raw;
    const rows: { id: string; name: string; slug: string; logoUrl: string | null; type: string }[] =
      await this.postRepo.manager.query(
        `SELECT id, name, slug, "logoUrl", type FROM associations WHERE id = $1`,
        [raw.associationId]
      );
    if (rows[0]) {
      raw.association = {
        id: rows[0].id,
        name: rows[0].name,
        slug: rows[0].slug,
        logoUrl: rows[0].logoUrl,
        type: rows[0].type,
      };
    }
    if (raw.linkedCalendarEventId) {
      raw.linkedCalendarEvent = await this.associationsService.findValidatedCalendarEventSummary(
        raw.linkedCalendarEventId as string,
        viewer.viewerId
      );
    }
    return raw;
  }

  /**
   * Creates a new post. Normalises polls (assigns UUIDs, default values),
   * saves to DB, invalidates the Redis list cache, and returns the public-shaped entity.
   *
   * `isGlobalAdmin` IS A PARAMETER BECAUSE IT WAS A HARDCODED `false`, AND THAT WAS THE DEFECT.
   * The controller consults it to ALLOW the write - `canPostAs(..., { isGlobalAdmin })` is how a
   * platform admin publishes in an association's name at all - and then this method stamped the
   * response for a reader it had decided was not one. A global admin therefore received their own
   * brand-new post with `canManage: false`: no pencil, no bin, on the card they had just made,
   * until something refetched the feed through a path that DID pass the flag. One request, one
   * identity, answered two ways. Reported by the user on 2026-09-17, who guessed the cause in the
   * asking: *"J'ai cree un post mais je ne pouvais pas le supprimer (je suis admin ?)"*.
   */

  /**
   * THE ONE PLACE A POLL BECOMES A STORED POLL - and the one that decides what an edit KEEPS.
   *
   * The create and the update path each carried this map, letter for letter. That is how a new
   * field reaches one path and not the other, and it is why `maxSelections` and `endsAt` are
   * spelled here once rather than twice.
   *
   * AND AN EDIT USED TO ERASE EVERY VOTE. The edit form sends the poll's id under a comment saying
   * it is there "to preserve vote history"; it preserved the id and nothing else. The tallies live
   * in `option.votes` and `votesByUser`, the update rebuilt each poll from the payload alone, and
   * `whitelist: true` strips any tally a client tries to send back - so correcting one word of a
   * question reset the poll to zero, silently, with the id intact to prove nothing had been lost.
   *
   * Votes are carried over from the STORED poll and matched BY OPTION ID: an option the editor
   * deleted takes its votes with it, one they kept keeps them, and a relabelled option keeps them
   * too, because the id is what a vote was cast against. `votesByUser` is then DERIVED from what
   * survived rather than copied alongside it - two stored copies of one tally is how they come to
   * disagree, and only one of them is what the options display.
   *
   * @param incoming The polls as the client sent them, already validated.
   * @param existing The polls currently stored on the post, empty on creation.
   * @returns The polls to store.
   */
  private normalizePolls(incoming: any[], existing: any[] = []): any[] {
    return incoming.map((poll: any) => {
      const previous = existing.find((p: any) => p?.id && p.id === poll.id);
      // ANONYMITY IS THE STORED POLL'S, NEVER THE REQUEST'S: an edit that flipped it would promise
      // anonymity to votes already recorded with a name, or strip the name from votes whose casters
      // were told it was kept.
      const anonymous = previous ? isAnonymousPoll(previous) : poll.anonymous === true;
      if (anonymous) {
        const options = (poll.options || []).map((opt: any) => {
          const id = opt.id || crypto.randomUUID();
          const previousVotes = previous?.options?.find((o: any) => o.id === id)?.votes;
          return { ...opt, id, votes: typeof previousVotes === 'number' ? previousVotes : 0 };
        });
        return {
          ...poll,
          id: poll.id || crypto.randomUUID(),
          anonymous: true,
          multipleChoice: poll.multipleChoice ?? false,
          maxSelections: poll.maxSelections ?? null,
          endsAt: poll.endsAt ?? null,
          voters: Array.isArray(previous?.voters) ? [...previous.voters] : [],
          votesByUser: {},
          options,
        };
      }
      const options = (poll.options || []).map((opt: any) => {
        const id = opt.id || crypto.randomUUID();
        const previousVotes = previous?.options?.find((o: any) => o.id === id)?.votes;
        return { ...opt, id, votes: Array.isArray(previousVotes) ? [...previousVotes] : [] };
      });
      // A user id is an arbitrary string, so it is accumulated in a `Map`, which has no property
      // names to shadow and needs no null prototype to say so. `Object.fromEntries` then defines
      // own data properties, which is what the column stores and what every client reads.
      //
      // The SKIP is the other half: these ids were stored by a `votePoll` that has refused this
      // shape only since 2026-09-23, so a poll written before it can still carry one, and
      // rebuilding the map is where it would be handed on to every reader.
      const votesByUser = new Map<string, string[]>();
      for (const opt of options) {
        for (const userId of opt.votes as string[]) {
          if (isUnsafeObjectKey(userId)) continue;
          const cast = votesByUser.get(userId);
          if (cast) cast.push(opt.id);
          else votesByUser.set(userId, [opt.id]);
        }
      }
      return {
        ...poll,
        id: poll.id || crypto.randomUUID(),
        // Spelled out so a request saying `true` cannot ride in on the spread above.
        anonymous: false,
        multipleChoice: poll.multipleChoice ?? false,
        // A cap that no longer fits the votes already cast is not rewritten: those votes are
        // history, and the cap only ever decides what the NEXT voter may do.
        maxSelections: poll.maxSelections ?? null,
        endsAt: poll.endsAt ?? null,
        votesByUser: Object.fromEntries(votesByUser),
        options,
      };
    });
  }

  /**
   * Proves, through the media service, that every blob a reel cites is the author's own.
   *
   * Not optional hygiene: the later purge deletes what the row names, and an id is not a secret. A
   * `refused` id (not theirs, unknown, already deleted, or a pending upload past its window) is a `400`; the media service being
   * unreachable is a `503` - a reel is never stored on trust, and never silently without a check.
   */
  private async claimReelBlob(authorId: string, mediaIds: string[]): Promise<void> {
    let refused: string[];
    let expired: string[];
    try {
      ({ refused, expired } = await this.mediaRetention.claimReelFor(authorId, mediaIds));
    } catch (e) {
      this.logger.warn(
        `[REEL] claim could not be confirmed for author ${authorId.slice(0, 8)}: ${
          e instanceof Error ? e.message : String(e)
        }`
      );
      throw new ServiceUnavailableException(postAreaRefusal('REEL_VIDEO_UNVERIFIABLE'));
    }
    if (refused.length > 0) {
      this.logger.warn(
        `[REEL] ${authorId.slice(0, 8)} cited ${refused.length} blob(s) that are not theirs, gone, or a pending upload past its window`
      );
      // EVERY refused blob is the author's own upload that only time took: TYPED, so the publisher
      // uploads it again rather than re-sending the same id for ever (it never reads the message).
      const expiredIds = new Set(expired);
      if (refused.every((id) => expiredIds.has(id))) {
        this.logger.warn(
          `[REEL] ${authorId.slice(0, 8)}: all ${refused.length} refused blob(s) are their own pending upload past its window - answered ${REEL_MEDIA_EXPIRED}`
        );
        throw new BadRequestException({
          statusCode: 400,
          code: REEL_MEDIA_EXPIRED,
          message: "the reel's upload expired before it was published - upload it again",
        });
      }
      // The pending window is the MEDIA service's (MEDIA_PENDING_REEL_TTL_MS), so it is not spelled
      // here: a duration written in this sentence is one env change away from a lie.
      throw new BadRequestException(postAreaRefusal('REEL_VIDEO_NOT_OWN_UPLOAD'));
    }
  }

  /** Whether `userId` may use the feed at all - the gate's question, for `GET /posts/audience`. */
  async isInFeedAudience(userId: string): Promise<boolean> {
    // No line per read: the answer IS the response body, and a refusal is already logged once by
    // `FeedAudienceGuard` where the decision that has a consequence is made.
    return readInFeedAudience(this.postRepo.manager, userId);
  }

  /**
   * `GET /api/posts/reel-limits`: the CanaReels numbers, the lifetime as the admin setting holds it
   * NOW (`platform_config.retention_reel_days`) - the one a reel published next is stamped with.
   */
  async reelLimitsInForce(): Promise<ReturnType<typeof reelLimits>> {
    const { reelDays } = await readRetentionDays(this.postRepo.manager, this.logger);
    return reelLimits(reelDays);
  }

  /**
   * Refuses a post `viewerId` may not open, by its id - THE SAME GATE AS `getById`
   * (`assertOpenable`, which is `readPostOpenVerdict`), so a reaction, a comment, a comment like or
   * the comment page is refused on every post the read refuses: outside the audience, a block
   * either way with the author, scheduled later, an expired reel (all 404), and hidden by moderation
   * (403, as the read). 404 and not 403 for "not visible": for that reader the post does not exist,
   * and saying "forbidden" would confirm the id. An absent viewer, or an absent post, sees nothing.
   *
   * THE INTENT IS EXPLICIT because a nominative read grant (WP7) opens a post to READ, REACT and
   * COMMENT only: `'READ_OR_REACT'` counts the grant, `'VOTE'` does not (a vote was never granted,
   * user 2026-10-07: read + react/comment). `'COMMENT'` counts it too, but refuses a named reader
   * whose only door is the grant with "voit les commentaires" off (owner, 2026-11-04). A caller must
   * say which one it is.
   *
   * @param opts.allowHidden a platform admin doing platform work (as `getById`'s flag). A write
   *   route never passes it: a hidden post takes no reaction, comment or like, an admin's included.
   * @returns the post and the reader's blocks, which the caller would otherwise read a second time.
   */
  async assertVisible(
    postId: string,
    viewerId: string | undefined,
    intent: PostAccessIntent,
    opts: { allowHidden?: boolean; isGlobalAdmin?: boolean } = {}
  ): Promise<{ post: Post; blockedIds: string[] }> {
    const post = await this.postRepo.findOne({ where: { id: postId } });
    if (!post) {
      this.logger.debug(`${intent} ${postId} withheld: no such post`);
      throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    }
    const blockedIds = await this.assertOpenable(post, { ...opts, viewerId }, intent);
    return { post, blockedIds };
  }

  /**
   * Refuses (400 `FORM_NOT_OF_ENTITY`) a post attaching a form that is not its own entity's: an
   * association's, institution's or list's post only its association's forms (the agenda event's
   * rule, `assertFormOfAssociation`), a personal post only a form its author manages
   * (`assertAuthorManagesForm` - what the composer offers a person), an ANONYMOUS post none
   * (400 `FORM_NOT_ON_ANONYMOUS_POST`: the form would name who manages it). Asked at create, and at
   * an edit that CHANGES the form, never for one the post already carries.
   */
  private async assertAttachableForm(
    formId: string,
    post: { associationId: string | null; anonymous: boolean },
    author: { userId: string; isGlobalAdmin: boolean },
    manager: EntityManager = this.postRepo.manager
  ): Promise<void> {
    assertNoFormOnAnonymousPost(post.anonymous, formId);
    const associationId = post.associationId;
    if (associationId) {
      await assertFormOfAssociation(manager, formId, associationId, 'a post attachment');
      return;
    }
    await assertAuthorManagesForm(
      manager,
      formId,
      author,
      (userId, assoc, flag, opts) => this.associationsService.mayAct(userId, assoc, flag, opts),
      'a personal post attachment'
    );
  }

  async createPost(data: any, isGlobalAdmin: boolean) {
    // A RESEND OF A QUEUED POST IS ONE POST (`post-client-id.ts`): the client minted the id, so a
    // row already holding it is this author's earlier request whose answer was lost. Answered
    // before anything is claimed or announced, so a replay claims no reel blob twice.
    const clientId: string | undefined = typeof data.id === 'string' ? data.id : undefined;
    if (clientId) {
      const replayed = await this.replayClientId(clientId, data.authorId, isGlobalAdmin);
      if (replayed) return replayed;
    }
    // "Entre étudiants": OFF unless asked, and refused (typed) where it is not offered.
    data.studentsOnly = data.studentsOnly === true;
    if (data.studentsOnly) {
      assertStudentsOnlyOffered(true, await this.associationTypeOf(data.associationId ?? null));
      this.logger.debug('[STUDENTS_ONLY] a post published for students only');
    }
    // An institution's reach (owner, 2026-11-10): its spaces and its public, chosen at EVERY post -
    // refused, typed, when missing on an institution's post or present on any other.
    const reach = await resolveInstitutionReachWrite(this.postRepo.manager, {
      mode: 'create',
      associationId: data.associationId ?? null,
      associationType: await this.associationTypeOf(data.associationId ?? null),
      raw: data.reach,
    });
    delete data.reach;
    data.reachPublic = reach?.reachPublic ?? null;
    data.reachSpaces = reach?.reachSpaces ?? null;
    // The event link is resolved where the row is written (`saveWithEventLink`), under the event's
    // lock - never here, where a presentation switch could land between the check and the insert.
    // A post is read by its audience: a DRAFT form attached to it would show them a form they cannot
    // open (`form-status.ts`). Published first, attached after.
    await assertFormNotDraft(this.postRepo.manager, data.attachedFormId, 'a post');
    // A post presents its OWN entity's form, as an agenda event does (`form-ownership.ts`), by
    // `attachedFormId` alone: the inline `forms` list no client ever wrote is refused.
    assertNoInlineFormsList(data.forms);
    delete data.forms;
    if (data.attachedFormId) {
      await this.assertAttachableForm(
        data.attachedFormId,
        { associationId: data.associationId ?? null, anonymous: data.anonymous === true },
        { userId: typeof data.authorId === 'string' ? data.authorId : '', isGlobalAdmin }
      );
    }
    if (Array.isArray(data.polls)) {
      data.polls = this.normalizePolls(data.polls);
    }
    // Extract mentions before saving so we can populate post.mentions
    const markdown: string = typeof data.markdown === 'string' ? data.markdown : '';
    const authorId: string = typeof data.authorId === 'string' ? data.authorId : '';
    // A mention never crosses the review cohort's boundary: it is neither stored nor notified.
    const mentionedIds = markdown
      ? this.notifications
          .resolveMentionedUserIds(markdown)
          .filter((id) => id !== authorId && sameSideOfReviewCohort(authorId, id))
      : [];
    if (mentionedIds.length > 0) {
      data.mentions = mentionedIds;
    }

    // Normalize media field: accept `media` (new) or `images` (legacy) from the client.
    if (Array.isArray(data.media)) {
      // already normalized
    } else if (Array.isArray(data.images)) {
      data.media = data.images;
    }
    delete data.images;
    // The cap on a post's attachments (typed 400); a reel carries its one video and never reaches it.
    assertWithinPostAttachmentCap(Array.isArray(data.media) ? data.media.length : 0);

    // THE KIND IS DECIDED HERE AND NOWHERE ELSE. The controller has already refused a malformed
    // reel (`assertCreateKindShape`); this stamps the three columns that stand or fall together and
    // proves the blob is the author's.
    let reelMediaIds: string[] = [];
    if (data.kind === 'reel') {
      reelMediaIds = postMediaIds({ media: data.media });
      // The lifetime IN FORCE NOW, stamped once (owner, 2026-11-14): a duration an admin lowers
      // later applies to reels published after it, never to this one. Read before the claim, so an
      // unreadable setting refuses the publish before the blob changes class.
      const { reelDays } = await readRetentionDays(this.postRepo.manager, this.logger);
      await this.claimReelBlob(authorId, reelMediaIds);
      data.expiresAt = new Date(Date.now() + reelDays * DAY_MS);
      this.logger.debug(`createPost: reel by ${authorId} expires in ${reelDays} days`);
    } else {
      data.kind = 'post';
      delete data.durationMs;
      // Every picture is the author's own upload: a delete of this post releases the blobs it names.
      await this.mediaRetention.assertOwnMedia(
        authorId,
        postMediaIds({ media: data.media }),
        'post'
      );
    }

    const post = this.postRepo.create(data) as unknown as Post;
    post.publishedAt = publicationTime(post.scheduledAt, new Date());
    let entity: Post;
    try {
      // A client id is INSERTED, never saved: `save` would turn into an UPDATE of a row that
      // appeared under that id since the check above, and a create must never overwrite a post.
      entity = await this.saveWithEventLink(post, true, (repo) =>
        clientId ? this.insertWithClientId(repo, post, clientId) : repo.save(post)
      );
    } catch (e) {
      // Two requests of one queued post raced past the check: the primary key took the first, and
      // this one is the replay it would have been a moment later. ITS reel claim is the row's that
      // won, so it is NOT handed back - the replay answers that row, which still shows the reel.
      if (
        clientId &&
        (await violatesUniqueColumns(e, ['id'], (q, p) => this.postRepo.query(q, p)))
      ) {
        const replayed = await this.replayClientId(clientId, data.authorId, isGlobalAdmin);
        if (replayed) return replayed;
      }
      // The blob was claimed for a reel that now will not exist. Hand it back to the idle clock so
      // it is not an exempt object nothing will ever reap - best-effort and logged by `release`.
      if (reelMediaIds.length > 0) await this.mediaRetention.release(reelMediaIds);
      throw e;
    }
    // A withdrawal that wrote the id's tombstone while this insert was on its way: the row must
    // not survive it. Read AFTER the insert committed, so either the withdrawal saw this row (and
    // deletes it) or this read sees its tombstone - never neither (`withdrawPost`).
    if (clientId && (await this.isDeletedPostId(clientId))) {
      this.logger.warn(
        `[POST-CREATE] post ${clientId.slice(0, 8)} withdrawn while it was created: removed again`
      );
      await this.postRepo.delete({ id: clientId });
      await this.mediaRetention.release(postMediaIds({ media: data.media }));
      throw new GoneException(postAreaRefusal('POST_DELETED'));
    }
    await this.invalidateListCache();
    // The usage dashboard's daily total (docs/wiki/usage-dashboard.md): a post or a CanaReel MADE
    // today - counted once its row committed, never for a replayed client id (answered above).
    void this.usage?.count(entity.kind === 'reel' ? 'reels' : 'posts');

    // The mentions are STORED here and told by `PostAnnounceScheduler` alone, under its one-shot
    // `feedNotifiedAt` claim, when the post is first published - at once (within a sweep) for a post
    // published now, at its date for a scheduled one. One teller, so no edit can tell them twice or
    // lose them (`notifyPostMentions`).
    if (mentionedIds.length > 0) {
      this.logger.debug(
        `[MENTION] post ${entity.id.slice(0, 8)}: ${mentionedIds.length} mention(s) left to its announcement`
      );
    }

    // The response goes back to the publisher, so it is stamped for them - an association post is
    // resolved through the flag like any other, never assumed from authorship, and a platform
    // admin is one here for the same reason they were one at the gate that let the write through.
    return this.toPublicPostFromEntity(
      entity,
      await this.viewerContext([entity], authorId || undefined, isGlobalAdmin)
    );
  }

  /**
   * The row an earlier request of the same queued post wrote under `clientId`, stamped for its
   * author as a create's answer is - or `null` when there is none and the create goes ahead.
   *
   * @throws ConflictException when the id is another author's post (`clientIdVerdict`).
   */
  private async replayClientId(clientId: string, authorId: string, isGlobalAdmin: boolean) {
    const existing = await this.postRepo.findOne({ where: { id: clientId } });
    const deleted = !existing && (await this.isDeletedPostId(clientId));
    if (deleted) {
      this.logger.warn(
        `[POST-CREATE] post ${clientId.slice(0, 8)} refused: that id belongs to a deleted post`
      );
    }
    if (clientIdVerdict(existing, deleted, authorId) === 'create') return null;
    this.logger.log(`[POST-CREATE] post ${clientId.slice(0, 8)} sent again: answered from its row`);
    return this.toPublicPostFromEntity(
      existing!,
      await this.viewerContext([existing!], authorId || undefined, isGlobalAdmin)
    );
  }

  /** Whether a post that held `postId` was deleted (`deleted_post_ids`, migration 135). */
  private async isDeletedPostId(postId: string): Promise<boolean> {
    const rows: unknown[] = await this.postRepo.query(
      'SELECT 1 FROM deleted_post_ids WHERE id = $1',
      [postId]
    );
    return rows.length > 0;
  }

  /**
   * THE AUTHOR TAKES BACK A POST THEY QUEUED, whether or not its create ever landed: the publish
   * queue's Delete (`posts.md#the-background-publish-queue`).
   *
   * Writes the id's tombstone FIRST, then deletes the row if there is one. A create of that id still
   * on its way either is seen here (and deleted) or sees the tombstone after its own insert (and
   * removes itself, `createPost`) - so the post never exists once this answered. Then the media the
   * queue uploaded for it (`mediaIds`) are deleted, except any a live row cites
   * (`deleteWithdrawnMedia`).
   *
   * ONLY EVER THE CALLER'S OWN POST, admin or not: the author is checked before the tombstone and
   * again on the row it would delete. Another author's post found on the second read (it was
   * created between the two) is left, and the tombstone this call wrote is taken back.
   *
   * @returns `deleted: true` when a row was removed, `false` when there was none (never created, or
   *          already gone) - both mean the post does not exist and never will.
   * @throws ConflictException when the id is another author's post.
   */
  async withdrawPost(postId: string, userId: string, mediaIds: string[] = []) {
    const before = await this.postRepo.findOne({ where: { id: postId } });
    if (before && before.authorId !== userId) {
      throw new ConflictException(postAreaRefusal('POST_ID_ANOTHER_AUTHOR'));
    }
    await this.postRepo.query(
      'INSERT INTO deleted_post_ids (id) VALUES ($1) ON CONFLICT (id) DO NOTHING',
      [postId]
    );
    const row = await this.postRepo.findOne({ where: { id: postId } });
    if (row && row.authorId !== userId) {
      // Created by another author between the two reads: their post stays, and so must its id.
      await this.postRepo.query('DELETE FROM deleted_post_ids WHERE id = $1', [postId]);
      this.logger.warn(
        `[POST-WITHDRAW] post ${postId.slice(0, 8)}: another author's row appeared - left, tombstone taken back`
      );
      throw new ConflictException(postAreaRefusal('POST_ID_ANOTHER_AUTHOR'));
    }
    // The ids the queue names are NOT released to the idle window first: released, they would no
    // longer be `archive`, media-service would refuse to delete them, and they would wait out the
    // sweep. `deleteWithdrawnMedia` deletes them now unless a live row cites them.
    //
    // HELD BACK means owed: an id held back and then NOT deleted (refused, missing from the answer,
    // or media-service unreachable) is released after all, or it would stay `archive` - exempt from
    // every sweep - for ever: a crafted request, or an app uninstalled between two attempts, would
    // otherwise strand it. Only the deleted row's own media can be held back (`deletePost` filters
    // its own list), so nothing another post holds is ever released here.
    const heldBack = row && row.kind !== 'reel' ? this.heldBackMedia(row, mediaIds) : [];
    if (row) await this.deletePost(postId, userId, false, { keep: mediaIds });
    let media: Awaited<ReturnType<PostMediaRetentionService['deleteWithdrawnMedia']>>;
    try {
      media = await this.mediaRetention.deleteWithdrawnMedia(userId, mediaIds);
    } catch (e) {
      if (heldBack.length > 0) {
        this.logger.warn(
          `[POST-WITHDRAW] post ${postId.slice(0, 8)}: media delete failed - ${heldBack.length} held-back media released to the idle window`
        );
        await this.mediaRetention.release(heldBack);
      }
      throw e;
    }
    const notTaken = new Set(media.notTaken);
    const stranded = heldBack.filter((id) => notTaken.has(id));
    if (stranded.length > 0) {
      this.logger.warn(
        `[POST-WITHDRAW] post ${postId.slice(0, 8)}: ${stranded.length} held-back media not deleted - released to the idle window`
      );
      await this.mediaRetention.release(stranded);
    }
    this.logger.log(
      `[POST-WITHDRAW] post ${postId.slice(0, 8)}: ${row ? 'deleted' : 'no row'}, the id is retired; media ${media.deleted} deleted, ${media.absent} gone, ${media.cited} cited, ${media.refused} refused`
    );
    return { ok: true, deleted: !!row };
  }

  /** The ids of `row`'s own media (its attachments and its comments') that `named` holds back. */
  private heldBackMedia(row: Post, named: string[]): string[] {
    const wanted = new Set(named);
    return [...postMediaIds(row), ...commentMediaIds(row.comments)].filter((id) => wanted.has(id));
  }

  /** INSERTs `post` under the client's id and reads back the row with its database defaults. */
  private async insertWithClientId(
    repo: Repository<Post>,
    post: Post,
    clientId: string
  ): Promise<Post> {
    post.id = clientId;
    await repo.insert(post);
    return repo.findOneOrFail({ where: { id: clientId } });
  }

  /**
   * Writes `post` through `write`, and when `linking` (the write SETS or CHANGES the link) and it
   * names an agenda event, resolves that link INSIDE the write's transaction under the event row's
   * `FOR SHARE` lock (`resolvePostCalendarEventLink`). An unchanged link is not re-checked: it is
   * already committed, so a presentation switch's linked-post check sees it, and an edit of the text
   * of a post whose event was since rejected or deleted stays possible.
   *
   * The presentation switch holds the same row `FOR NO KEY UPDATE` (`withEventLock`) while it asks
   * whether a post links the event, and the two locks conflict: either the post commits first and
   * the switch sees it (refused, `CALENDAR_NEUTRAL_LINKED_POST`), or the switch commits first and
   * the link reads the neutral row (refused, the same code). A check made before the transaction
   * left a window where both passed - a race that heals is still a defect.
   *
   * It locks the EVENT before writing the POST (an edit, which holds the post row first, takes the
   * event's `FOR SHARE` after it: nothing holding an event row locks a post row), which is safe only because `posts` holds no
   * foreign key to `associations` or to `association_calendar_events`, so the write takes no other
   * lock on them. Adding such a key must revisit the lock order documented on `withEventLock`.
   */
  private async saveWithEventLink(
    post: Post,
    linking: boolean,
    write: (repo: Repository<Post>) => Promise<Post>,
    within?: EntityManager
  ): Promise<Post> {
    const link = async (manager: EntityManager) => {
      post.linkedCalendarEventId = await this.associationsService.resolvePostCalendarEventLink(
        post.associationId,
        post.linkedCalendarEventId,
        manager
      );
      return write(manager.getRepository(Post));
    };
    // `within`: the caller's transaction already holds the post row (an edit), so the event's
    // `FOR SHARE` is taken on THAT connection - never a second one opened while it is held.
    if (within)
      return linking && post.linkedCalendarEventId
        ? link(within)
        : write(within.getRepository(Post));
    if (!linking || !post.linkedCalendarEventId) return write(this.postRepo);
    return this.postRepo.manager.transaction(link);
  }

  /**
   * Batches the distinct `linkedCalendarEventId`s off a page of rows into one summary per event -
   * `listPosts` and `searchPosts` both need it, and a summary per DISTINCT event rather than per
   * row is what keeps a page of "same event, many posts" from repeating the same lookup.
   */
  private async batchLoadLinkedCalendarEvents(
    rows: { linkedCalendarEventId?: string | null }[],
    viewerId: string | undefined
  ): Promise<Map<string, Record<string, unknown>>> {
    const eventIds = [
      ...new Set(rows.map((r) => r.linkedCalendarEventId).filter((id): id is string => !!id)),
    ];
    if (eventIds.length === 0) return new Map();
    const summaries = await Promise.all(
      // The event keeps its OWN visibility (an institution's reach, owner 2026-11-13).
      eventIds.map((id) => this.associationsService.findValidatedCalendarEventSummary(id, viewerId))
    );
    const map = new Map<string, Record<string, unknown>>();
    eventIds.forEach((id, i) => {
      const summary = summaries[i];
      if (summary) map.set(id, summary);
    });
    return map;
  }

  /**
   * Full-text search across post markdown and association names. Excludes future-scheduled posts.
   *
   * THE TWO FILTERS (owner, 2026-11-19, `post-search-filters.ts`): a person and an association,
   * alone or with the words. A filter only NARROWS: every audience rule below runs unchanged, so a
   * filter never returns a post the viewer could not read in the feed. A person's posts are their
   * PERSONAL, non-anonymous ones - an association's post names the association, never the officer
   * who typed it, and an anonymous one must not be reachable through its author.
   */
  async searchPosts(
    q: string,
    limit = 20,
    offset = 0,
    viewer?: { viewerUserId?: string; isAdmin?: boolean },
    filters: PostSearchFilters = {}
  ): Promise<any[]> {
    const term = q.trim();
    if (!hasPostSearchCriteria(term, filters)) return [];
    const isAdmin = viewer?.isAdmin === true;

    // A SEARCH RESULT RENDERS THE SAME CARD AS A FEED ROW, so it owes the same three exclusions.
    // It carried NONE of them: a post auto-hidden by the report threshold, which `listPosts` drops
    // from every feed, was reachable by anyone who typed a word of it - and so was the store-review
    // service account's. Whatever a feed refuses to show, a search over the same table refuses too.
    //
    // AND THE PROMO CUTOFF IS ONE OF THEM, which the first pass missed (user, 2026-08-23: "la
    // recherche desactive les filtres ?"): a search reached posts from before the viewer's arrival
    // that the feed stops at. It is a relevance limit, not a confidentiality one
    // (`promo-visibility.ts`), so this is consistency with the feed rather than a leak closed.
    const promoCutoff = await promoCutoffFor(this.postRepo.manager, viewer?.viewerUserId, isAdmin);
    const blockedIds = await blockedUserIdsFor(this.postRepo.manager, viewer?.viewerUserId);
    const { bind, params } = sqlBinder();
    bind(limit);
    bind(offset);
    const filterSql = postSearchFilterSql(term, filters, (value) => placeholderIndex(bind(value)));
    const bp = blockedIds.length > 0 ? placeholderIndex(bind(blockedIds)) : null;
    // THE AUDIENCE IS ONE PREDICATE, shared with the comment search (`searchComments`): what a
    // reader may see of a post is stated once (`readableByReaderSql`), never copied.
    const readable = this.readableByReaderSql(bind, {
      viewerUserId: viewer?.viewerUserId,
      isAdmin,
      promoCutoff,
      blockedIds,
      blockedParam: bp,
      withReplays: false,
    });
    const viewerParam = bind(viewer?.viewerUserId ?? null);

    const rawPosts: any[] = await this.postRepo.manager.query(
      `SELECT ${this.postSelectBody(bp)}
       FROM posts
       LEFT JOIN associations assoc ON assoc.id = posts."associationId"
       WHERE TRUE
         ${filterSql}
         AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
         ${readable}
       ORDER BY ${pinnedForViewerSql('posts', viewerParam)} DESC, posts."publishedAt" DESC, posts.id DESC
       LIMIT $1 OFFSET $2`,
      params
    );

    for (const post of rawPosts) {
      if (typeof post.mentions === 'string') {
        post.mentions = post.mentions ? post.mentions.split(',').filter(Boolean) : [];
      } else {
        post.mentions = post.mentions ?? [];
      }
      post.commentCount = Number(post.commentCount) || 0;
    }

    const authorIds = [
      ...new Set(
        rawPosts.filter((p: any) => !p.associationId && p.authorId).map((p: any) => p.authorId)
      ),
    ] as string[];

    let nameMap: Record<
      string,
      { displayName: string | null; firstName: string | null; lastName: string | null }
    > = {};
    if (authorIds.length > 0) {
      const rows: {
        id: string;
        displayName: string | null;
        firstName: string | null;
        lastName: string | null;
      }[] = await this.postRepo.manager.query(
        `SELECT id, "displayName", "firstName", "lastName" FROM users WHERE id = ANY($1)`,
        [authorIds]
      );
      nameMap = Object.fromEntries(
        rows.map((r) => [
          r.id,
          { displayName: r.displayName, firstName: r.firstName, lastName: r.lastName },
        ])
      );
    }

    await this.attachRepublishers(rawPosts);
    const viewerCtx = await this.viewerContext(rawPosts, viewer?.viewerUserId, isAdmin);
    const linkedEvents = await this.batchLoadLinkedCalendarEvents(rawPosts, viewerCtx.viewerId);

    await this.commentIdentity.serveRows(rawPosts, {
      viewerId: viewer?.viewerUserId,
      isGlobalAdmin: viewerCtx.isGlobalAdmin,
      moderatedPostIds: viewerCtx.moderatedIds,
    });
    await this.serveReadableForms(rawPosts, {
      userId: viewer?.viewerUserId,
      isGlobalAdmin: viewerCtx.isGlobalAdmin,
    });

    const result = rawPosts.map((p: any) => {
      let row = p;
      if (!p.associationId && p.authorId) {
        const info = nameMap[p.authorId] ?? { displayName: null, firstName: null, lastName: null };
        row = {
          ...p,
          authorDisplayName: info.displayName,
          authorFirstName: info.firstName,
          authorLastName: info.lastName,
        };
      }
      if (row.linkedCalendarEventId) {
        row = { ...row, linkedCalendarEvent: linkedEvents.get(row.linkedCalendarEventId) ?? null };
      }
      return this.shapeListRow(row, viewerCtx);
    });

    return this.stripBigIntForJson(result);
  }

  /**
   * THE COMMENT SEARCH of the universal search (owner, 2026-11-25/26): the comments whose text holds
   * the words, under the AUDIENCE OF THE POST THEY SIT UNDER. A member never finds a comment on a
   * post they cannot see: the post gate is `readableByReaderSql`, the very predicate `searchPosts`
   * runs (scheduled, hidden, review cohort, blocks, promo cutoff, `postVisibleToViewerSql`), and the
   * comment-level rules ride beside it - a comment withheld from a named read-grant reader
   * (`commentsWithheldFromViewerSql`), a blocked writer, a moderation tombstone and a hidden comment
   * never match (`commentSearchableSql`).
   *
   * A HIT NAMES NOBODY: it carries the post, the comment, its text and its date, never `userId` -
   * an anonymous comment or an association's must not be reachable through who wrote it, and the
   * universal search draws no face for a comment.
   */
  async searchComments(
    q: string,
    limit = 20,
    offset = 0,
    viewer?: { viewerUserId?: string; isAdmin?: boolean }
  ): Promise<CommentSearchHit[]> {
    const term = q.trim();
    if (!term) {
      this.logger.debug('[COMMENT_SEARCH] no words - empty answer');
      return [];
    }
    const isAdmin = viewer?.isAdmin === true;
    const promoCutoff = await promoCutoffFor(this.postRepo.manager, viewer?.viewerUserId, isAdmin);
    const blockedIds = await blockedUserIdsFor(this.postRepo.manager, viewer?.viewerUserId);
    const { bind, params } = sqlBinder();
    const like = bind(`%${escapeLike(term)}%`);
    const bp = blockedIds.length > 0 ? placeholderIndex(bind(blockedIds)) : null;
    const readable = this.readableByReaderSql(bind, {
      viewerUserId: viewer?.viewerUserId,
      isAdmin,
      promoCutoff,
      blockedIds,
      blockedParam: bp,
      withReplays: false,
    });
    const viewerParam = bind(viewer?.viewerUserId ?? null);
    const rows: CommentSearchRow[] = await this.postRepo.manager.query(
      `SELECT posts.id AS "postId", elem->>'id' AS "commentId", elem->>'text' AS text,
              elem->>'createdAt' AS "createdAt"
       FROM posts
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(posts.comments, '[]'::jsonb))
         WITH ORDINALITY AS t(elem, ord)
       WHERE elem->>'text' ILIKE ${like} ESCAPE '\\'
         AND ${commentSearchableSql(bp)}
         AND NOT ${commentsWithheldFromViewerSql('posts', viewerParam)}
         AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
         ${readable}
       ORDER BY posts."publishedAt" DESC, posts.id DESC, ord DESC
       LIMIT ${bind(limit)} OFFSET ${bind(offset)}`,
      params
    );
    this.logger.debug(
      `[COMMENT_SEARCH] ${viewer?.viewerUserId?.slice(0, 8) ?? 'anon'}: ${rows.length} hit(s)`
    );
    return rows.map((r) => ({
      postId: r.postId,
      commentId: r.commentId,
      text: r.text,
      createdAt: r.createdAt,
    }));
  }

  /**
   * The column list every feed and search query selects, shaped for ONE viewer.
   *
   * `blockedParam` is the 1-based placeholder holding the accounts hidden from that viewer, or null
   * when there are none - in which case not a clause of this is emitted and the query is the one
   * that ran before blocking touched the feed at all.
   *
   * THE COMMENT WINDOW AND THE COMMENT COUNT ARE BOTH FILTERED HERE, IN SQL, because they answer
   * two different questions: the window is the last 20 rows, the count is the TOTAL. Filtering the
   * rows in JS after the fact could only correct the window, and would leave the count promising
   * comments the viewer is never going to be shown.
   *
   * A comment IS filtered on its author, EXCEPT an anonymous one or one written as an association:
   * filtering those on `userId` would make a block a de-anonymisation probe, exactly as it would
   * for a post (see `blockedAuthorSql`).
   */
  private postSelectBody(blockedParam: number | null): string {
    // A moderation tombstone is always shown (it names nobody: `commentShownDespiteBlocks`), and
    // never COUNTED - the count says how many comments there are, and a tombstone is not one.
    const shown = commentShownSql(blockedParam);
    const visibleComment = blockedParam === null ? '' : `WHERE ${shown}`;
    const commentCount = `(SELECT COUNT(*)::integer
             FROM jsonb_array_elements(COALESCE(posts.comments, '[]'::jsonb)) AS elem
             WHERE ${shown} AND COALESCE(elem->>'removedByModeration', '') <> 'true')`;
    return `posts.id,
         posts."authorId", posts.anonymous, posts.markdown, posts."createdAt", posts."publishedAt", posts."updatedAt",
         posts.mentions, posts.links, posts."attachedFormId", posts."associationId",
         posts."linkedCalendarEventId",
         posts.images, posts.polls, posts.forms, posts.reactions, posts."scheduledAt",
         posts.kind, posts."durationMs", posts."expiresAt", posts."liveId", posts."studentsOnly",
         posts."reachPublic", posts."reachSpaces",
         ${commentCount} AS "commentCount",
         (
           SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb)
           FROM (
             SELECT elem, ord
             FROM jsonb_array_elements(COALESCE(posts.comments, '[]'::jsonb))
               WITH ORDINALITY AS t(elem, ord)
             ${visibleComment}
             ORDER BY ord DESC LIMIT 20
           ) sub
         ) AS comments,
         assoc.id AS "assocJoinId", assoc.name AS "assocName", assoc.slug AS "assocSlug", assoc."logoUrl" AS "assocLogoUrl",
         assoc.type AS "assocType"`;
  }

  /** Moderation-hidden posts are invisible to every reader but a platform admin. */
  private hiddenFilterSql(isAdmin: boolean): string {
    return isAdmin ? '' : `AND NOT COALESCE(posts."hiddenByModeration", false)`;
  }

  /**
   * The clause that keeps a blocked account's posts out of one viewer's feed - the shared
   * `blockedAuthorSql` (`common/blocked-user-ids.ts`), whose note says why an association post and
   * an anonymous one are exempt. It is applied to the `followed` feed too, where severing the two
   * follows has usually removed these posts already - `UserBlocksService.severFollows` is a
   * cross-service call that is BEST-EFFORT by design and logs rather than fails, so "usually" is
   * exactly what it is.
   */
  private blockedAuthorSql(blockedParam: number | null): string {
    return blockedAuthorSql(blockedParam);
  }

  /**
   * WHAT A READER MAY SEE OF THE POSTS TABLE, AS A LIST SEES IT: ONE statement of the filters, for
   * the ranked lists (Pour toi, CanaReels ranked) and a publisher's profile (`listPublishedBy`), so a
   * profile can never show what these lists withhold. Hidden by moderation (a platform admin
   * excepted), a dead or expired reel, a replay unless asked and one whose broadcaster removed the
   * reader, the store-review cohort, a block either way with a personal post's author, the promo
   * cutoff, and the WHOLE audience predicate (`postVisibleToViewerSql`: spaces, memberships,
   * republications, accepted follows, member reposts, read grants, an institution's reach). The
   * schedule is the caller's, written beside it: a ranked list reads it as of its ranking.
   *
   * Binds, in this order, the viewer, the blocked accounts (when any and not already bound) and the
   * cutoff (when any).
   */
  private readableByReaderSql(
    bind: Bind,
    reader: {
      viewerUserId: string | undefined;
      isAdmin: boolean;
      promoCutoff: string | null;
      blockedIds: string[];
      withReplays: boolean;
      kind?: PostKind;
      singleMedia?: SingleMediaMode;
      /**
       * The placeholder the statement already bound `blockedIds` at (its select reads them too),
       * so they are bound once; absent, they are bound here.
       */
      blockedParam?: number | null;
    }
  ): string {
    const viewer = bind(reader.viewerUserId ?? null);
    const blocked =
      reader.blockedParam !== undefined
        ? reader.blockedParam
        : reader.blockedIds.length > 0
          ? placeholderIndex(bind(reader.blockedIds))
          : null;
    const cutoff = reader.promoCutoff
      ? `AND posts."publishedAt" >= ${bind(reader.promoCutoff)}::timestamptz`
      : '';
    return `${this.hiddenFilterSql(reader.isAdmin)}
         ${this.liveReelFilterSql(reader.withReplays)}
         ${this.kindFilterSql(reader.kind, reader.singleMedia)}
         ${reviewCohortAuthorFilterSql(reader.isAdmin, reader.viewerUserId)}
         ${this.blockedAuthorSql(blocked)}
         ${cutoff}
         AND ${postVisibleToViewerSql('posts', viewer)} ${this.replayNotRemovedSql(reader.withReplays, viewer)}`;
  }

  /**
   * ONE PAGE OF A PUBLISHER'S POSTS, FOR ITS PROFILE (owner, 2026-12-05; `published-by.ts` says
   * which rows are the publisher's): what this reader may see of them, newest first, decorated like
   * every feed row. `cursor` is the `nextCursor` of the page before (a keyset on the placement
   * instant and the id, the ranked tail's spelling); `nextCursor` is null on the last page. Never
   * cached: a profile is opened, not refreshed every few seconds like a feed.
   */
  async listPublishedBy(params: {
    publisher: PublishedBy;
    viewerUserId: string;
    isAdmin: boolean;
    limit: number;
    cursor?: string;
    withReplays: boolean;
  }): Promise<{ posts: any[]; nextCursor: string | null }> {
    const rows = await this.listPublishedByRows(params);
    const more = rows.length > params.limit;
    const page = more ? rows.slice(0, params.limit) : rows;
    const last = page[page.length - 1];
    const nextCursor = more && last ? forYouCursorOf(last.profileAt, String(last.id)) : null;
    const bare = page.map(({ profileAt: _at, ...row }) => row);
    this.logger.debug(
      `[PUBLISHED_BY] ${params.publisher.kind} ${params.publisher.id.slice(0, 8)} for ${params.viewerUserId.slice(0, 8)}: ${bare.length} row(s)${params.cursor ? ' after a cursor' : ''}, ${more ? 'more' : 'the end'}`
    );
    const decorated = await this.decorateListRows(bare, params.viewerUserId, params.isAdmin);
    return {
      posts: await this.withAuthorFollowFacts(
        await this.withReplayRowFacts(decorated),
        params.viewerUserId
      ),
      nextCursor,
    };
  }

  /**
   * The rows of one profile page, undecorated, ONE more than `limit` (the next page exists when it
   * comes back). Split from `listPublishedBy` so the set is proven on PostgreSQL against the feed's
   * own arms (`published-by.integration.spec.ts`) without the decoration's reads.
   */
  private async listPublishedByRows(params: {
    publisher: PublishedBy;
    viewerUserId: string;
    isAdmin: boolean;
    limit: number;
    cursor?: string;
    withReplays: boolean;
  }): Promise<any[]> {
    const manager = this.postRepo.manager;
    const [promoCutoff, blockedIds] = await Promise.all([
      promoCutoffFor(manager, params.viewerUserId, params.isAdmin),
      blockedUserIdsFor(manager, params.viewerUserId),
    ]);
    const { bind, params: values } = sqlBinder();
    const bp = blockedIds.length > 0 ? placeholderIndex(bind(blockedIds)) : null;
    const own = publishedBySql(params.publisher, bind, params.viewerUserId);
    const below = params.cursor ? parseForYouCursor(params.cursor) : null;
    const keyset = below
      ? `AND (${own.at}, posts.id) < (${bind(below.at)}::timestamptz, ${bind(below.id)}::uuid)`
      : '';
    return manager.query(
      `SELECT ${this.postSelectBody(bp)}, ${forYouInstantTextSql(own.at)} AS "profileAt"
       FROM posts
       LEFT JOIN associations assoc ON assoc.id = posts."associationId"
       ${own.join}
       WHERE ${own.admitted}
         AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
         ${keyset}
         ${this.readableByReaderSql(bind, {
           viewerUserId: params.viewerUserId,
           isAdmin: params.isAdmin,
           promoCutoff,
           blockedIds,
           blockedParam: bp,
           withReplays: params.withReplays,
         })}
       ORDER BY ${own.at} DESC, posts.id DESC
       LIMIT ${bind(params.limit + 1)}`,
      values
    );
  }

  /**
   * Returns paginated posts for one of four feeds, or the CanaReels viewer's list:
   * - "associations": what associations publish or republish, a carried post at its latest
   *   republication (`republished-feed-sql.ts`)
   * - "all": every post, pinned first - filtered by SPACES: an accepted follower's reach across
   *   spaces (WP-F5) and a member repost (WP-F6) are not in it (decision 5)
   * - "followed": posts from associations and users the viewer follows, and what a followed
   *   association republished, placed at that republication - a followed person's post whatever
   *   their space (WP-F5)
   * - "custom": personal posts filtered by promo year and/or formation
   * - "reels": NOT a tab - the CanaReels viewer (`list-feed.ts`): every reel the reader may see,
   *   always `kind: 'reel'`, newest first by `publishedAt`
   *
   * Non-admin viewers with a promo year set cannot see posts published before
   * August 1st of their promo year.
   * Results are cached in Redis for 30 s. Future-scheduled posts are always excluded.
   */
  async listPosts(params: ListPostsParams) {
    const { feed, viewerUserId, isAdmin, promo, formation } = params;
    const kind = listKind(params);
    const singleMedia = kind === 'reel' ? singleMediaModeOf(params) : undefined;
    const limit = Number(params.limit);
    const offset = Number(params.offset);
    const cacheKey = this.listPostsCacheKey(
      feed,
      viewerUserId,
      promo,
      formation,
      limit,
      offset,
      kind,
      singleMedia,
      params.withReplays === true,
      feed === 'reels' && params.ranked === true,
      params.asOf,
      params.cursor
    );

    // The stamp is read BEFORE the page is computed, so a page computed across an invalidation is
    // stored under the generation it started in and never served (`readPostListPage`). No stamp
    // (Redis unreachable) means no page is stored either.
    // A RANKED FIRST PAGE IS NEVER CACHED: writing its snapshot IS the request. A cached one would
    // name a snapshot the trim may already have pushed out (`RANKED_SNAPSHOTS_KEPT`), and the
    // client's re-rank after a 410 would be handed that dead ranking again.
    const rankedFirstPage =
      !params.asOf && (feed === 'foryou' || (feed === 'reels' && params.ranked === true));
    let stamp: string | null = null;
    let cachedPage: unknown = undefined;
    if (rankedFirstPage) {
      this.logger.debug(`[RANKED] ${feed} first page: ranked now, never read from the list cache`);
    } else {
      try {
        const cached = (await Promise.race([
          readPostListPage(this.redis, cacheKey, viewerUserId),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Redis timeout')), 100)),
        ])) as { page: unknown; stamp: string };
        stamp = cached.stamp;
        cachedPage = cached.page;
      } catch {
        // Redis miss or error - fall through to DB
      }
    }
    // OUTSIDE the cache's try: only a Redis failure falls through to the database, never a failure
    // of what is served on top of the page. The stored page is what this method returned before,
    // parsed: as untyped as JSON.parse was.
    if (cachedPage !== undefined) {
      return await this.withAuthorFollowFacts(
        await this.withReplayRowFacts(cachedPage as any),
        viewerUserId
      );
    }

    const rawPosts = await this.listPostRows(params);
    const safe = await this.decorateListRows(rawPosts, viewerUserId, isAdmin === true);

    if (stamp !== null && !rankedFirstPage) {
      try {
        await writePostListPage(this.redis, cacheKey, stamp, safe, PostsService.LIST_CACHE_TTL);
      } catch {
        // Non-fatal
      }
    }

    // AFTER the page is stored: a replay's cover key and the server's clock, and where the reader
    // stands with each author, are read per serve.
    return await this.withAuthorFollowFacts(await this.withReplayRowFacts(safe), viewerUserId);
  }

  /**
   * "VOIR EN TANT QUE" (owner, 2026-12-17, docs/wiki/decisions/2026-12-17/admin-view-as-member-design.md):
   * one page of a chronological feed exactly as member `asUserId` is served it, for a platform admin
   * checking audiences. THE ONE IMPLEMENTATION: the rows come from `listPostRows` and the decoration
   * from `decorateListRows`, the very functions `listPosts` runs, with the member as the reader and
   * `isAdmin: false` - an admin member is shown the audience rules, which is what a permission check
   * is for (the moderation door that opens everything is not what they are checking).
   *
   * READ-ONLY BY CONSTRUCTION: no list cache is read or written (the page is not the admin's own, and
   * not the member's either), no ranked feed is reachable (`ViewAsFeed`; a ranked page writes its
   * snapshot), nothing is marked read or counted, nobody is notified, and NO LINE NAMES THE PERSON
   * (owner: "Aucune trace"). Every row carries `viewAsReasons`, the names of the doors that open it
   * to the member, read from the same fragments as the predicate (`postVisibilityReasonsSql`).
   */
  async listPostsAsMember(params: {
    asUserId: string;
    feed: ViewAsFeed;
    limit: number;
    offset: number;
    promo?: number;
    formation?: string;
    withReplays?: boolean;
  }): Promise<any[]> {
    if (!(VIEW_AS_FEEDS as readonly string[]).includes(params.feed)) {
      // A ranked feed WRITES its snapshot: refused here whatever the caller's validation did.
      this.logger.warn(`[VIEW_AS] refused feed ${String(params.feed)}: not a read-only feed`);
      throw new BadRequestException(postAreaRefusal('FEED_NOT_MEMBER_READABLE'));
    }
    this.logger.debug(`[VIEW_AS] list ${params.feed}: read-only, no cache, no snapshot`);
    const listParams: ListPostsParams = {
      limit: params.limit,
      offset: params.offset,
      feed: params.feed,
      viewerUserId: params.asUserId,
      isAdmin: false,
      promo: params.promo,
      formation: params.formation,
      withReplays: params.withReplays === true,
    };
    const rows = await this.listPostRows(listParams);
    const reasons = await this.visibilityReasonsFor(
      rows.map((r: any) => r.id),
      params.asUserId,
      params.feed
    );
    const decorated = await this.decorateListRows(rows, params.asUserId, false);
    const page = await this.withAuthorFollowFacts(
      await this.withReplayRowFacts(decorated),
      params.asUserId
    );
    return (page as any[]).map((p) => ({
      ...p,
      viewAsReasons: viewAsReasonsFor(p.anonymous, reasons.get(p.id) ?? []),
    }));
  }

  /**
   * WHY ONE POST IS, OR IS NOT, IN MEMBER `asUserId`'s AUDIENCE: `visible` from the real predicate
   * (`postVisibleToViewerSql`), `reasons` the doors that open it, `publicGate` whether the post's
   * "for students" and institution-public gates admit the member. Content-free: no body, no author.
   * Null when the post or the member does not exist. Read-only, and logs no identity.
   */
  async explainPostAsMember(
    asUserId: string,
    postId: string
  ): Promise<{ visible: boolean; reasons: string[]; publicGate: boolean } | null> {
    this.logger.debug('[VIEW_AS] explain one post: read-only');
    const { reasons, gate } = postVisibilityReasonsSql('vp', 'vu', { readGrants: true });
    const rows: {
      visible: boolean;
      reasons: string[];
      publicGate: boolean;
      anonymous: boolean | null;
    }[] = await this.postRepo.manager.query(
      `SELECT ${postVisibleToViewerSql('vp', '$2')} AS visible,
           ${reasons} AS reasons, ${gate} AS "publicGate", vp.anonymous AS anonymous
         FROM posts vp JOIN users vu ON vu.id = $2
         WHERE vp.id = $1::uuid`,
      [postId, asUserId]
    );
    if (!rows[0]) {
      this.logger.debug('[VIEW_AS] explain: post or member not found');
      return null;
    }
    // An anonymous post's doors would name its writer: see `viewAsReasonsFor`.
    const { anonymous, ...answer } = rows[0];
    return { ...answer, reasons: viewAsReasonsFor(anonymous, answer.reasons) };
  }

  /** The door names that open each post of `ids` to the member, read with the feed's own options. */
  private async visibilityReasonsFor(
    ids: string[],
    asUserId: string,
    feed: ListPostsFeed
  ): Promise<Map<string, string[]>> {
    if (ids.length === 0) return new Map();
    const { reasons } = postVisibilityReasonsSql('vp', 'vu', {
      ...feedVisibilityOpts(feed),
      readGrants: true,
    });
    const rows: { id: string; reasons: string[] }[] = await this.postRepo.manager.query(
      `SELECT vp.id, ${reasons} AS reasons
       FROM posts vp JOIN users vu ON vu.id = $2
       WHERE vp.id = ANY($1::uuid[])`,
      [ids, asUserId]
    );
    return new Map(rows.map((r) => [r.id, r.reasons]));
  }

  /**
   * WHERE THE READER STANDS WITH EACH SERVED AUTHOR, ON THE ROW (`authorFollow`: `accepted`,
   * `pending` or `none`), so the feed's "Suivre" chips draw with the page instead of one round trip
   * after it (the client asked `me/follow-statuses` once the rows had named their authors: the
   * weak-network audit's C2, docs/wiki/frontend/weak-network-audit-2026-11-10.md). Added at SERVE
   * time on the cached and the computed page alike and never stored with it: the reader's follows
   * change on their own clock, and a page held 30 s must not state a follow that ended.
   *
   * Only rows that SERVE an `authorId` carry it (an association's, an anonymous one withheld from
   * this reader, and the reader's own carry none): the fact is the one `follow-statuses` answers for
   * that id, from the same method. A read that fails is logged at ERROR and the rows go out without
   * the field - the client then asks as it always did - never a 500 for a chip.
   */
  private async withAuthorFollowFacts<T>(page: T, viewerUserId: string | undefined): Promise<T> {
    if (!viewerUserId || !Array.isArray(page)) return page;
    const names = (p: any): p is { authorId: string } =>
      !!p && !p.associationId && typeof p.authorId === 'string' && p.authorId !== viewerUserId;
    const ids = [...new Set(page.filter(names).map((p) => p.authorId))];
    if (ids.length === 0) return page;
    let statuses: Record<string, string>;
    try {
      statuses = await this.followsService.userFollowStatuses(viewerUserId, ids);
    } catch (e) {
      this.logger.error(
        `[FEED_FOLLOW] ${ids.length} author(s) served without the reader's follow status: ${e instanceof Error ? e.message : String(e)}`
      );
      return page;
    }
    return page.map((p: any) =>
      names(p) ? { ...p, authorFollow: statuses[p.authorId] ?? 'none' } : p
    ) as T;
  }

  /**
   * THE VIEWER'S SUGGESTED POSTS (engagement WP-7, decision 8), decorated like every feed row: the
   * ids come from `suggestedPostIds` (the space rule, the feed's block filter, popularity - its note
   * holds every rule), the rows from the feed's own select, in that order. Not cached: one read per
   * Mon espace opening, bounded at {@link SUGGESTED_POSTS_MAX}.
   */
  async listSuggestedPosts(viewerUserId: string, isAdmin: boolean): Promise<any> {
    const ids = await suggestedPostIds(
      this.postRepo.manager,
      viewerUserId,
      isAdmin,
      SUGGESTED_POSTS_MAX
    );
    this.logger.debug(`[SUGGESTED_POSTS] ${viewerUserId.slice(0, 8)} ${ids.length} post(s)`);
    if (ids.length === 0) return [];
    const blockedIds = await blockedUserIdsFor(this.postRepo.manager, viewerUserId);
    const bp = blockedIds.length > 0 ? 2 : null;
    const rows: any[] = await this.postRepo.manager.query(
      `SELECT ${this.postSelectBody(bp)}
       FROM posts
       LEFT JOIN associations assoc ON assoc.id = posts."associationId"
       WHERE posts.id = ANY($1::uuid[])`,
      [ids, ...(blockedIds.length > 0 ? [blockedIds] : [])]
    );
    const rank = new Map(ids.map((id, i) => [id, i]));
    rows.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
    return this.decorateListRows(rows, viewerUserId, isAdmin);
  }

  /**
   * A page of raw list rows made into what the client draws: mentions parsed, the authors' names,
   * the republishers, the viewer's context, the comment identities, the linked events, then
   * `shapeListRow` - the decoration of every feed page, and of the suggested posts (WP-7), which are
   * feed rows like any other.
   */
  private async decorateListRows(
    rawPosts: any[],
    viewerUserId: string | undefined,
    isAdmin: boolean
  ): Promise<any> {
    for (const post of rawPosts) {
      if (typeof post.mentions === 'string') {
        post.mentions = post.mentions ? post.mentions.split(',').filter(Boolean) : [];
      } else {
        post.mentions = post.mentions ?? [];
      }
      post.commentCount = Number(post.commentCount) || 0;
    }

    const authorIds = [
      ...new Set(
        rawPosts.filter((p: any) => !p.associationId && p.authorId).map((p: any) => p.authorId)
      ),
    ] as string[];

    let nameMap: Record<
      string,
      { displayName: string | null; firstName: string | null; lastName: string | null }
    > = {};
    if (authorIds.length > 0) {
      const rows: {
        id: string;
        displayName: string | null;
        firstName: string | null;
        lastName: string | null;
      }[] = await this.postRepo.manager.query(
        `SELECT id, "displayName", "firstName", "lastName" FROM users WHERE id = ANY($1)`,
        [authorIds]
      );
      nameMap = Object.fromEntries(
        rows.map((r) => [
          r.id,
          { displayName: r.displayName, firstName: r.firstName, lastName: r.lastName },
        ])
      );
    }

    await this.attachRepublishers(rawPosts);
    const viewerCtx = await this.viewerContext(rawPosts, viewerUserId, isAdmin);
    const linkedEvents = await this.batchLoadLinkedCalendarEvents(rawPosts, viewerCtx.viewerId);

    await this.commentIdentity.serveRows(rawPosts, {
      viewerId: viewerUserId,
      isGlobalAdmin: viewerCtx.isGlobalAdmin,
      moderatedPostIds: viewerCtx.moderatedIds,
    });
    await this.serveReadableForms(rawPosts, {
      userId: viewerUserId,
      isGlobalAdmin: viewerCtx.isGlobalAdmin,
    });

    const result = rawPosts.map((p: any) => {
      let row = p;
      if (!p.associationId && p.authorId) {
        const authorInfo = nameMap[p.authorId] ?? {
          displayName: null,
          firstName: null,
          lastName: null,
        };
        row = {
          ...p,
          authorDisplayName: authorInfo.displayName,
          authorFirstName: authorInfo.firstName,
          authorLastName: authorInfo.lastName,
        };
      }
      if (row.linkedCalendarEventId) {
        row = { ...row, linkedCalendarEvent: linkedEvents.get(row.linkedCalendarEventId) ?? null };
      }
      return this.shapeListRow(row, viewerCtx);
    });

    return this.stripBigIntForJson(result);
  }

  /**
   * A LIVE REPLAY'S ROW, AS SERVED (docs/wiki/live-replays.md, WP-R4): its live's last preview as the
   * cover (`poster`, `posterKey`) and the database's clock (`serverNow`) beside its `expiresAt`, so
   * the feed card draws the time left without the phone's clock (`readReplayRowFacts`). Added at
   * serve time on the cached and the computed page alike, never stored with the page. A page with no
   * replay - every page while `live_replays_mode` is off - reads nothing and is returned as it is.
   * A read that fails is logged at ERROR and the rows go out without the facts - never a 500.
   */
  private async withReplayRowFacts<T>(page: T): Promise<T> {
    if (!Array.isArray(page)) return page;
    const liveIds = page
      .filter((p: any) => p?.kind === 'replay' && typeof p.liveId === 'string')
      .map((p: any) => p.liveId as string);
    if (liveIds.length === 0) return page;
    let facts: Map<string, ReplayRowFacts>;
    try {
      facts = await readReplayRowFacts(this.postRepo.manager, liveIds);
    } catch (e) {
      // A MISSING COVER NEVER FAILS THE FEED: the rows go out with no cover and no server clock
      // (the card then draws neither), and the cause is named here.
      this.logger.error(
        `[LIVE_REPLAY] ${liveIds.length} replay row(s) served without cover or clock: ${e instanceof Error ? e.message : String(e)}`
      );
      return page;
    }
    return page.map((p: any) => {
      const f = p?.kind === 'replay' ? facts.get(p.liveId) : undefined;
      if (p?.kind === 'replay' && !f) {
        this.logger.warn(`[LIVE_REPLAY] row ${p.id} served without its facts (live ${p.liveId})`);
      }
      return f ? { ...p, ...f } : p;
    }) as T;
  }

  /**
   * The rows of one list page, undecorated: the one query of the requested arm, its filters and its
   * order. Split from `listPosts` so the set each arm returns is compared on PostgreSQL
   * (`reels-list.integration.spec.ts`) without the decoration's own reads.
   */
  private async listPostRows(params: ListPostsParams): Promise<any[]> {
    const { feed, viewerUserId, isAdmin, promo, formation } = params;
    const kind = listKind(params);
    const singleMedia = kind === 'reel' ? singleMediaModeOf(params) : undefined;
    const limit = Number(params.limit);
    const offset = Number(params.offset);

    // Promo-based date gate: a viewer cannot see posts published before the August their own
    // promo opens on. SHARED WITH THE AGENDA since 2026-09-20 - the rule, and why it is a
    // relevance limit rather than a confidentiality one, is in `promo-visibility.ts`.
    const promoCutoff = await promoCutoffFor(this.postRepo.manager, viewerUserId, isAdmin);

    // Read AFTER the cache and never before it: the cache key already names the viewer, so a hit
    // needs none of this and a miss pays one indexed lookup bounded at 200 rows. A block therefore
    // reaches the feed at the end of that 30 s window rather than on the next request, which is
    // the cache's own staleness and not a second mechanism.
    const blockedIds = await blockedUserIdsFor(this.postRepo.manager, viewerUserId);
    const blockedParams = blockedIds.length > 0 ? [blockedIds] : [];

    // The blocked-accounts array is appended LAST to every arm's parameters, so its placeholder is
    // whichever index that arm leaves free - and null when there is nobody to hide, which emits no
    // clause at all and leaves the query byte-identical to the one that ran before.
    const blockedAt = (next: number) => (blockedIds.length > 0 ? next : null);

    // SQL fragment added to every query when a promo cutoff applies.
    // The parameter index is computed per-query below.
    const promoSql = (idx: number) =>
      promoCutoff ? `AND posts."publishedAt" >= $${idx}::timestamptz` : '';

    let followedAssocIds: string[] | undefined;
    let followedUserIds: string[] | undefined;
    if (feed === 'followed' || feed === 'foryou') {
      [followedAssocIds, followedUserIds] = await Promise.all([
        this.followsService.getFollowedAssociationIdsForUser(viewerUserId),
        this.followsService.getFollowedUserIdsForUser(viewerUserId),
      ]);
      // Pour toi is not empty without a follow: it still holds the suggested posts.
      if (feed === 'followed' && followedAssocIds.length === 0 && followedUserIds.length === 0) {
        return [];
      }
    }

    let rawPosts: any[];
    const promoParam = promo === undefined ? null : promo;
    const formationParam = formation === undefined || formation === '' ? null : formation;

    const hiddenFilter = this.hiddenFilterSql(isAdmin === true);
    // A dead reel is excluded in EVERY arm, and `kind` (absent = both) narrows every arm alike.
    const withReplays = params.withReplays === true;
    const reelFilters = `${this.liveReelFilterSql(withReplays)}\n         ${this.kindFilterSql(kind, singleMedia)}`;
    const serviceAccountFilter = reviewCohortAuthorFilterSql(isAdmin === true, viewerUserId);
    // WHICH POSTS THIS READER MAY SEE (WP6b), in every arm. The viewer goes LAST, after the optional
    // promo cutoff and blocked list (`tail`), so its placeholder is the next free index of each arm.
    const tail = [...(promoCutoff ? [promoCutoff] : []), ...blockedParams];
    const viewerParam = viewerUserId ?? null;
    const visibleAt = (index: number) =>
      `AND ${postVisibleToViewerSql('posts', `$${index}`)} ${this.replayNotRemovedSql(withReplays, `$${index}`)}`;
    // "Tout" and the promo/formation browse are feeds of SPACES (decision 5 of the follow requests,
    // user 2026-10-25): what an accepted follower reads across spaces (WP-F5) appears in Suivis,
    // never in these two - the predicate without its follower disjunct.
    const spaceVisibleAt = (index: number) =>
      `AND ${postVisibleToViewerSql('posts', `$${index}`, feedVisibilityOpts('all'))} ${this.replayNotRemovedSql(withReplays, `$${index}`)}`;
    // "Associations" lists what associations publish and republish; a MEMBER repost is a person's
    // reach, and appears in Suivis only (WP-F6) - an entity post a reader sees only because someone
    // they follow reposted it is not in this feed.
    const associationsVisibleAt = (index: number) =>
      `AND ${postVisibleToViewerSql('posts', `$${index}`, feedVisibilityOpts('associations'))} ${this.replayNotRemovedSql(withReplays, `$${index}`)}`;

    if (feed === 'foryou' || (feed === 'reels' && params.ranked === true)) {
      // THE RANKED LISTS (`for-you-feed.ts`): every filter of the arms above, bound per query.
      const filters = (bind: Bind) =>
        this.readableByReaderSql(bind, {
          viewerUserId,
          isAdmin: isAdmin === true,
          promoCutoff,
          blockedIds,
          withReplays,
          kind,
          singleMedia,
        });
      // Everything that changes the candidates names the snapshot: two lists never share one.
      const rankedList = `${feed}:${kind ?? '-'}${singleMedia ? `+${singleMedia}` : ''}${withReplays ? '+replays' : ''}`;
      const arm: RankedArm =
        feed === 'foryou'
          ? {
              // Pour toi: what PEOPLE the reader follows write or repost (owner, 2026-11-10).
              list: rankedList,
              candidates: (bind, asOf) =>
                forYouFollowedSql(bind(followedUserIds ?? []), bind(viewerParam), asOf),
              filters,
              blockedIds,
              suggestedIds: () =>
                suggestedPostIds(
                  this.postRepo.manager,
                  viewerUserId,
                  isAdmin === true,
                  SUGGESTED_POSTS_MAX,
                  { peopleOnly: true }
                ),
              banded: true,
            }
          : {
              // CanaReels: every reel the reader may see (the `reels` arm's set), ranked.
              list: rankedList,
              candidates: () => ({ join: '', admitted: 'TRUE', at: 'posts."publishedAt"' }),
              filters,
              blockedIds,
              suggestedIds: () => Promise.resolve([]),
              banded: false,
            };
      return this.listRankedRows(params, arm);
    }

    if (feed === 'associations') {
      // $1=limit, $2=offset, $3=promoCutoff (optional), $4=blockedIds (optional)
      // What associations publish AND republish (`republished-feed-sql.ts`): a member's post an
      // association carries is in it, so `blockedAuthorSql` applies as in every other arm - it
      // exempts association and anonymous posts by itself.
      const bp = blockedAt(promoCutoff ? 4 : 3);
      rawPosts = await this.postRepo.manager.query(
        `SELECT ${this.postSelectBody(bp)}
       FROM posts
       LEFT JOIN associations assoc ON assoc.id = posts."associationId"
       WHERE ${inAssociationsFeedSql(`$${3 + tail.length}`)}
         AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
         ${hiddenFilter}
         ${reelFilters}
         ${serviceAccountFilter}
         ${this.blockedAuthorSql(bp)}
         ${promoSql(3)}
         ${associationsVisibleAt(3 + tail.length)}
       ${this.listOrderSql(kind, `$${3 + tail.length}`, republishedFeedAtSql(`$${3 + tail.length}`))}
       LIMIT $1 OFFSET $2`,
        [limit, offset, ...tail, viewerParam]
      );
    } else if (feed === 'all' || feed === 'reels') {
      // $1=limit, $2=offset, $3=promoCutoff (optional), $4=blockedIds (optional)
      // ONE query for "Mon espace" and the CanaReels viewer, differing in the predicate only: the
      // viewer is every reel the reader may see (`list-feed.ts`), so it asks the WHOLE predicate -
      // the follower and member-repost doors included, which the tab leaves to Suivis (decision 5).
      // Every other clause - hidden, live reel, review cohort, blocks, schedule, promo cutoff - is
      // the one every arm applies. A row is one post, so a reel reached through a follow AND a
      // repost is listed once, at its `publishedAt`.
      const bp = blockedAt(promoCutoff ? 4 : 3);
      const allVisibleAt = feed === 'reels' ? visibleAt : spaceVisibleAt;
      this.logger.debug(
        `list ${feed}: ${feed === 'reels' ? 'the whole visibility predicate' : 'filtered by spaces'}`
      );
      rawPosts = await this.postRepo.manager.query(
        `SELECT ${this.postSelectBody(bp)}
       FROM posts
       LEFT JOIN associations assoc ON assoc.id = posts."associationId"
       WHERE (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
         ${hiddenFilter}
         ${reelFilters}
         ${serviceAccountFilter}
         ${this.blockedAuthorSql(bp)}
         ${promoSql(3)}
         ${allVisibleAt(3 + tail.length)}
       ${this.listOrderSql(kind, `$${3 + tail.length}`)}
       LIMIT $1 OFFSET $2`,
        [limit, offset, ...tail, viewerParam]
      );
    } else if (feed === 'followed') {
      // $1=limit, $2=offset, $3=followedAssocIds, $4=followedUserIds, $5=promoCutoff (optional),
      // $6=blockedIds (optional)
      const bp = blockedAt(promoCutoff ? 6 : 5);
      const followed = followedFeedSql('$3', '$4', `$${5 + tail.length}`);
      rawPosts = await this.postRepo.manager.query(
        `SELECT ${this.postSelectBody(bp)}
       FROM posts
       LEFT JOIN associations assoc ON assoc.id = posts."associationId"
       ${followed.join}
       WHERE ${followed.admitted}
         AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
         ${hiddenFilter}
         ${reelFilters}
         ${serviceAccountFilter}
         ${this.blockedAuthorSql(bp)}
         ${promoSql(5)}
         ${visibleAt(5 + tail.length)}
       ${this.listOrderSql(kind, `$${5 + tail.length}`, followed.at)}
       LIMIT $1 OFFSET $2`,
        [limit, offset, followedAssocIds, followedUserIds, ...tail, viewerParam]
      );
    } else {
      // $1=limit, $2=offset, $3=promoParam, $4=formationParam, $5=promoCutoff (optional),
      // $6=blockedIds (optional)
      const bp = blockedAt(promoCutoff ? 6 : 5);
      rawPosts = await this.postRepo.manager.query(
        `SELECT ${this.postSelectBody(bp)}
       FROM posts
       INNER JOIN users u ON u.id = posts."authorId"
       LEFT JOIN associations assoc ON assoc.id = posts."associationId"
       WHERE posts."associationId" IS NULL
         AND ($3::integer IS NULL OR u.promo = $3::integer)
         AND ($4::text IS NULL OR u.formation ILIKE ('%' || $4::text || '%'))
         AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
         ${hiddenFilter}
         ${reelFilters}
         ${serviceAccountFilter}
         ${this.blockedAuthorSql(bp)}
         ${promoSql(5)}
         ${spaceVisibleAt(5 + tail.length)}
       ${this.listOrderSql(kind, `$${5 + tail.length}`)}
       LIMIT $1 OFFSET $2`,
        [limit, offset, promoParam, formationParam, ...tail, viewerParam]
      );
    }

    return rawPosts;
  }

  /**
   * ONE PAGE OF A RANKED LIST - Pour toi, or the CanaReels viewer asked `ranked` (`for-you-feed.ts`
   * holds the design): without `asOf`, the window is ranked now, kept as a snapshot and its first
   * slice served; with it, a slice of that snapshot, then of the tail below `cursor`. Every row
   * carries `feedAsOf`, `feedPosition`, for a suggestion `feedSuggested`, for a tail row
   * `feedCursor`.
   *
   * The arm's filters apply to every row served, on every page: a post deleted, hidden, blocked or
   * no longer readable since the ranking is not served, and takes no position from the rows after
   * it. A snapshot that is gone is a 410, a Redis that does not answer a 503 - never an empty page.
   */
  private async listRankedRows(params: ListPostsParams, arm: RankedArm): Promise<any[]> {
    const viewerKey = params.viewerUserId ?? 'anon';
    const limit = Number(params.limit);
    const offset = Number(params.offset);
    const manager = this.postRepo.manager;

    if (!params.asOf && (offset > 0 || params.cursor)) {
      // A later page names its ranking: one asked without is a client that mixed two shapes of
      // one list (a first page in the older shape, then a ranked one) - refused, never re-ranked.
      this.logger.warn(
        `[RANKED] ${arm.list}: a page at offset ${offset} without the asOf of its ranking - refused`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: RANKING_PAGE_INVALID,
        message: 'A later page of a ranked list names the asOf of its first page',
      });
    }

    let snapshot: RankedSnapshot | null;
    if (params.asOf) {
      try {
        snapshot = await readRankedSnapshot(this.redis, arm.list, viewerKey, params.asOf);
      } catch (e) {
        this.logger.error(
          `[RANKED] ${arm.list}: the ranking of ${params.asOf} could not be read - 503: ${e instanceof Error ? e.message : String(e)}`
        );
        throw new ServiceUnavailableException({
          statusCode: 503,
          code: RANKING_UNAVAILABLE,
          message: 'The ranking could not be read',
        });
      }
      if (!snapshot) {
        // Expected after RANKED_SNAPSHOT_TTL_SECONDS without a page, or once RANKED_SNAPSHOTS_KEPT
        // newer rankings pushed it out: the client ranks anew.
        this.logger.log(
          `[RANKED] ${arm.list}: the ranking of ${params.asOf} is gone (offset ${offset}) - 410`
        );
        throw new GoneException({
          statusCode: 410,
          code: RANKING_GONE,
          message: 'The ranking is gone',
        });
      }
    } else {
      snapshot = await this.rankWindow(arm);
      try {
        const dropped = await writeRankedSnapshot(this.redis, arm.list, viewerKey, snapshot);
        if (dropped > 0) {
          this.logger.debug(
            `[RANKED] ${arm.list} ${viewerKey.slice(0, 8)}: ${dropped} older ranking(s) dropped`
          );
        }
      } catch (e) {
        // Never a first page whose page 2 would have nothing to be a slice of.
        this.logger.error(
          `[RANKED] ${arm.list}: the ranking of ${snapshot.asOf} could not be kept - 503: ${e instanceof Error ? e.message : String(e)}`
        );
        throw new ServiceUnavailableException({
          statusCode: 503,
          code: RANKING_UNAVAILABLE,
          message: 'The ranking could not be kept',
        });
      }
    }
    const kept = snapshot;
    const { asOf } = kept;
    if (params.cursor ? offset < kept.ids.length : offset > kept.ids.length) {
      // A cursor names a tail row, so it follows the window; past the window, the tail is read
      // below the cursor and never from an offset (which a withdrawn row would shift).
      this.logger.warn(
        `[RANKED] ${arm.list}: offset ${offset} ${params.cursor ? 'with' : 'without'} a tail cursor, window of ${kept.ids.length} - refused`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: RANKING_PAGE_INVALID,
        message: 'A tail page names the cursor of the last tail row, and only past the window',
      });
    }

    const out: any[] = [];
    let tailLimit: number | null = limit;
    if (offset < kept.ids.length) {
      // The slice, in two reads: which of the ids left still pass the filters (ids only), then the
      // full rows of the first `limit` of those - never the full rows of the whole window left.
      const remaining = kept.ids.slice(offset);
      const passing = await (async () => {
        const { bind, params: values } = sqlBinder();
        const rows: { id: string }[] = await manager.query(
          `SELECT posts.id::text AS id
         FROM posts
         LEFT JOIN associations assoc ON assoc.id = posts."associationId"
         WHERE posts.id = ANY(${bind(remaining)}::uuid[])
           AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
           ${arm.filters(bind)}`,
          values
        );
        return new Set(rows.map((r) => r.id));
      })();
      const slice = forYouSlice({ ids: kept.ids, offset, limit, served: passing });
      tailLimit = slice.tail;
      if (slice.picks.length > 0) {
        const { bind, params: values } = sqlBinder();
        const bp = arm.blockedIds.length > 0 ? placeholderIndex(bind(arm.blockedIds)) : null;
        const rows: any[] = await manager.query(
          `SELECT ${this.postSelectBody(bp)}
         FROM posts
         LEFT JOIN associations assoc ON assoc.id = posts."associationId"
         WHERE posts.id = ANY(${bind(slice.picks.map((p) => p.id))}::uuid[])
           AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
           ${arm.filters(bind)}`,
          values
        );
        const byId = new Map(rows.map((r) => [String(r.id), r]));
        const suggested = new Set(kept.suggested);
        for (const { id, position } of slice.picks) {
          const row = byId.get(id);
          if (!row) continue; // withdrawn between the two reads: it takes no place
          out.push({
            ...row,
            feedAsOf: asOf,
            feedPosition: position,
            ...(suggested.has(id) ? { feedSuggested: true } : {}),
          });
        }
      }
    }

    if (tailLimit !== null) {
      // THE TAIL: the candidates placed below the window's boundary - or below the last tail row
      // served (`cursor`, a keyset) - newest first, as of the ranking (reposts after `asOf` do not
      // count), never a post of the snapshot.
      const below = params.cursor ? parseForYouCursor(params.cursor) : kept.tailBefore;
      const firstPosition = params.cursor ? offset : kept.ids.length;
      const { bind, params: values } = sqlBinder();
      const bp = arm.blockedIds.length > 0 ? placeholderIndex(bind(arm.blockedIds)) : null;
      const asOfSql = `${bind(asOf)}::timestamptz`;
      const c = arm.candidates(bind, asOfSql);
      const rows: any[] = await manager.query(
        `SELECT ${this.postSelectBody(bp)}, ${forYouInstantTextSql(c.at)} AS "rankedAt"
       FROM posts
       LEFT JOIN associations assoc ON assoc.id = posts."associationId"
       ${c.join}
       WHERE ${c.admitted}
         AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
         AND posts."publishedAt" <= ${asOfSql}
         AND (${c.at}, posts.id) < (${bind(below.at)}::timestamptz, ${bind(below.id)}::uuid)
         AND posts.id <> ALL(${bind(kept.ids)}::uuid[])
         ${arm.filters(bind)}
       ORDER BY ${c.at} DESC, posts.id DESC
       LIMIT ${bind(tailLimit)}`,
        values
      );
      rows.forEach(({ rankedAt, ...row }, i) =>
        out.push({
          ...row,
          feedAsOf: asOf,
          feedPosition: firstPosition + i,
          feedCursor: forYouCursorOf(rankedAt, String(row.id)),
        })
      );
    }
    this.logger.debug(
      `[RANKED] ${arm.list} ${viewerKey.slice(0, 8)} as of ${asOf}: offset ${offset}${params.cursor ? ' (tail cursor)' : ''}, ${out.length} row(s), window ${kept.ids.length} (${kept.suggested.length} suggested)`
    );
    return out;
  }

  /**
   * How many candidates a ranked window holds at most ({@link FOR_YOU_WINDOW_MAX}). A field so an
   * integration spec can prove the cut and the tail below it with a handful of rows.
   */
  rankedWindowMax = FOR_YOU_WINDOW_MAX;

  /**
   * RANKS A LIST NOW: the arm's candidates placed in the window, and the arm's suggestions (Pour
   * toi's, WP-7's rules unchanged), ordered by ONE score (`forYouScoreSql`) with no quota (owner,
   * 2026-11-10) - in Pour toi, within its bands (`forYouBandSql`: the followed posts of the last 48 h,
   * then the suggestions, then the rest) - as a snapshot. ONE ROW PER POST: the candidates are one
   * row per post (the repost lateral aggregates), and a post both a candidate and a suggestion is the
   * candidate.
   */
  private async rankWindow(arm: RankedArm): Promise<RankedSnapshot> {
    const manager = this.postRepo.manager;
    const windowMax = this.rankedWindowMax;
    const [clock]: { asOf: string; windowStart: string }[] = await manager.query(
      `SELECT ${forYouInstantTextSql('now()')} AS "asOf",
              ${forYouInstantTextSql(`now() - make_interval(days => ${FOR_YOU_WINDOW_DAYS})`)} AS "windowStart"`
    );
    const suggestedIds = await arm.suggestedIds();
    const { bind, params: values } = sqlBinder();
    const asOf = `${bind(clock.asOf)}::timestamptz`;
    const c = arm.candidates(bind, asOf);
    const engaged = engagedAccountsSql('posts');
    const ranked: ForYouRankedRow[] = await manager.query(
      `WITH fw AS (
         SELECT posts.id, ${c.at} AS at, ${engaged} AS engaged
           FROM posts
           LEFT JOIN associations assoc ON assoc.id = posts."associationId"
           ${c.join}
          WHERE ${c.admitted}
            AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= ${asOf})
            AND posts."publishedAt" <= ${asOf}
            AND ${c.at} >= ${asOf} - make_interval(days => ${FOR_YOU_WINDOW_DAYS})
            ${arm.filters(bind)}
          ORDER BY at DESC, posts.id DESC
          LIMIT ${bind(windowMax)}
       ), sg AS (
         SELECT posts.id, posts."publishedAt" AS at, ${engaged} AS engaged
           FROM posts
          WHERE posts.id = ANY(${bind(suggestedIds)}::uuid[]) AND posts.id NOT IN (SELECT fw.id FROM fw)
       ), ranked AS (
         SELECT id, at, engaged, false AS suggested FROM fw
         UNION ALL
         SELECT id, at, engaged, true AS suggested FROM sg
       )
       SELECT ranked.id::text AS id, ${forYouInstantTextSql('ranked.at')} AS at, ranked.suggested
         FROM ranked
        ORDER BY ${arm.banded ? `${forYouBandSql('ranked.suggested', 'ranked.at', asOf)},` : ''}
                 ${forYouScoreSql('ranked.engaged', 'ranked.at', asOf)} DESC, ranked.at DESC, ranked.id DESC`,
      values
    );
    return forYouSnapshotOf(clock.asOf, clock.windowStart, ranked, windowMax);
  }

  /**
   * Returns the posts currently hidden by moderation, with their pending report count, within the
   * caller's scope (owner, 2026-11-02): every one for a platform admin, those of its governed spaces
   * for a BDE `MODERATE` holder its moderation read (`bdeModerationReadsPostSql`: a hidden post
   * scheduled later only while an open report targets it, owner 2026-11-15, "Exclure les posts
   * programmes"). The caller is a moderator already.
   *
   * A post an association published carries that association's id, name and logo as the database
   * holds them (`associationName`, `associationLogoUrl`), so the row names the institution that
   * spoke and the person only second (principes: an institution's word is the institution's).
   */
  async getHiddenPosts(scope: {
    userId: string;
    isGlobalAdmin: boolean;
  }): Promise<HiddenPostRow[]> {
    const rows: (ServedWriterPost & { id: string })[] = await this.postRepo.manager.query(
      `SELECT p.id, p."authorId", p.anonymous, p.markdown, p."createdAt", p."associationId",
              a.name AS "associationName", a."logoUrl" AS "associationLogoUrl",
              (SELECT COUNT(*)::int FROM content_reports cr
               WHERE cr."contentId" = p.id::text AND cr.status = 'pending') AS "pendingReportCount"
       FROM posts p
       LEFT JOIN associations a ON a.id = p."associationId"
       WHERE p."hiddenByModeration" = true
         AND ($2::boolean OR ${bdeModerationReadsPostSql('$1', 'p')})
       ORDER BY p."createdAt" DESC
       LIMIT 200`,
      [scope.userId ?? '', scope.isGlobalAdmin]
    );
    // The writer is served by the card's own rule (decision 11), never as a raw column: every row
    // here is in the caller's scope, so a moderator sees each writer - because the rule says so.
    const viewer: WriterViewer = {
      viewerId: scope.userId || undefined,
      isGlobalAdmin: scope.isGlobalAdmin,
      moderatedIds: scope.isGlobalAdmin
        ? new Set<string>()
        : await this.associationsService.moderatedPostIds(
            scope.userId,
            rows.map((r) => r.id)
          ),
    };
    // Which writer this caller may MUTE - asked of the unredacted column, answered as a bare fact:
    // the "delete and mute" control is drawn from it alone, never offered to be refused (a BDE mutes
    // the people of its own spaces only, an institution's `MODERATE` holder none).
    const mutable = await this.associationsService.moderatedUserIds(
      scope.userId,
      rows.map((r) => (typeof r.authorId === 'string' ? r.authorId : '')),
      { isGlobalAdmin: scope.isGlobalAdmin }
    );
    const served = rows.map((row) => {
      const out: HiddenPostRow = { ...row };
      this.withholdWriterUnlessSeen(out, row, viewer);
      out.canMuteAuthor = typeof row.authorId === 'string' && mutable.has(row.authorId);
      return out;
    });
    this.logger.debug(
      `[MODERATION] hidden posts (${scope.isGlobalAdmin ? 'admin' : 'bde'}): ${served.length} row(s), ` +
        `${served.filter((r) => r.authorId === undefined).length} writer(s) withheld`
    );
    return served;
  }

  /**
   * Hides a post from public feeds pending review. Moderators of it only (`mayModeratePost`). The
   * act is journaled in its transaction (decision 13); a post already hidden is no act.
   */
  async hidePostByModeration(
    postId: string,
    actor: { userId: string; isGlobalAdmin: boolean },
    reason?: string
  ): Promise<{ ok: boolean }> {
    const exists = await this.postRepo.exists({ where: { id: postId } });
    if (!exists) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    // A CONDITIONAL write, as an unhide's: of two concurrent hides one changes the row, and only that
    // one drops the republications and is journaled.
    await this.moderatePostFlag(
      postId,
      actor,
      'post_hidden',
      `"hiddenByModeration" = true`,
      `"hiddenByModeration" = false`,
      {
        alsoOnChange: async (manager) => {
          // D38: a hidden post loses every republication and pending repost proposal.
          const dropped = await dropRepublicationsOf(manager, postId);
          this.logger.log(
            `[MODERATION] post ${postId} hidden: ${dropped.republications} republication(s), ` +
              `${dropped.proposals} pending proposal(s) removed`
          );
        },
        reason,
      }
    );
    return { ok: true };
  }

  /**
   * Restores a moderation-hidden post to the feeds. Moderators of it only (`mayModeratePost`).
   * Journaled when it changed something: a post that was not hidden is no act.
   */
  async unhidePost(
    postId: string,
    actor: { userId: string; isGlobalAdmin: boolean }
  ): Promise<{ ok: boolean }> {
    await this.moderatePostFlag(
      postId,
      actor,
      'post_unhidden',
      `"hiddenByModeration" = false`,
      `"hiddenByModeration" = true`
    );
    return { ok: true };
  }

  /** Clears the anonymous flag, revealing the post's author again. One-directional: an author who
   *  did not choose anonymity at creation has no route back into it later. Journaled (decision 13). */
  async clearAnonymousFlag(
    postId: string,
    actor: { userId: string; isGlobalAdmin: boolean }
  ): Promise<{ ok: boolean }> {
    await this.moderatePostFlag(
      postId,
      actor,
      'post_unmasked',
      `anonymous = false`,
      `anonymous = true`
    );
    return { ok: true };
  }

  /**
   * One moderation write of a post's flag and its journal row, in ONE transaction: `set` is applied
   * where `was` holds, and only a row that changed is an act to journal (a repeat changes nothing and
   * says nothing).
   */
  private async moderatePostFlag(
    postId: string,
    actor: { userId: string; isGlobalAdmin: boolean },
    act: 'post_hidden' | 'post_unhidden' | 'post_unmasked',
    set: string,
    was: string,
    opts: {
      /** What else the change does, in its transaction - run only when this call changed the row. */
      alsoOnChange?: (manager: EntityManager) => Promise<void>;
      /** The moderator's reason ({@link composeActReason}), journaled with the act. */
      reason?: string;
    } = {}
  ): Promise<void> {
    const { alsoOnChange, reason } = opts;
    const changed = await this.postRepo.manager.transaction(async (manager) => {
      // THE POST'S LOCK FIRST (`FOR UPDATE`): a republication holds only `FOR KEY SHARE` while it
      // reads an audience, which a plain UPDATE never waits for - a hide that did not wait would
      // delete before the republication committed and leave its row on a hidden post (D38).
      await lockPostRow(manager, postId);
      const [, affected] = (await manager.query(
        `UPDATE posts SET ${set} WHERE id = $1 AND ${was}`,
        [postId]
      )) as [unknown, number];
      if (affected === 0) return false;
      if (alsoOnChange) await alsoOnChange(manager);
      await journalModerationAct(manager, {
        act,
        capacity: staffCapacity(actor.isGlobalAdmin),
        actorId: actor.userId,
        target: { kind: 'post', id: postId },
        reason,
      });
      return true;
    });
    this.logger.log(
      `[MODERATION] post ${postId} ${act} by ${actor.userId.slice(0, 8)}: ${changed ? 'changed' : 'already so'}`
    );
    await this.invalidateListCache();
  }

  /**
   * The future-scheduled posts THIS CALLER MAY EDIT, soonest first, each as the whole card the feed
   * draws (`serveToReader`) - what the top of `/posts` shows an editor until the post is due
   * (owner, 2026-11-13). Nobody else is ever handed one: the feed's audience predicate is untouched
   * and a scheduled post is still invisible to every reader.
   *
   * WHO MAY EDIT is `isPublisherOf` - the very predicate `assertMayEdit` (so `updatePost`) applies:
   * the author of a personal post, or whoever holds `POST_AS_ASSO` in the association a post speaks
   * for (authorship grants an officer nothing there). The SQL only narrows to candidates (own
   * personal posts, every association post); `isPublisherOf` decides, once per association.
   */
  async getScheduledPostsIMayEdit(userId: string): Promise<Record<string, any>[]> {
    if (!userId) return [];
    const candidates: { id: string; authorId: string | null; associationId: string | null }[] =
      await this.postRepo.manager.query(SCHEDULED_EDIT_CANDIDATES_SQL, [userId]);
    const verdictByAssociation = new Map<string, boolean>();
    const editable: string[] = [];
    for (const c of candidates) {
      if (editable.length >= SCHEDULED_EDIT_LIMIT) break;
      let ok: boolean;
      if (c.associationId) {
        if (!verdictByAssociation.has(c.associationId)) {
          verdictByAssociation.set(c.associationId, await this.isPublisherOf(c as Post, userId));
        }
        ok = verdictByAssociation.get(c.associationId) === true;
      } else {
        ok = await this.isPublisherOf(c as Post, userId);
      }
      if (ok) editable.push(c.id);
    }
    this.logger.debug(
      `[SCHEDULED] ${userId.slice(0, 8)}: ${candidates.length} candidate(s), ${editable.length} editable`
    );
    if (editable.length === 0) return [];
    const posts = await this.postRepo.find({ where: { id: In(editable) } });
    const order = new Map(editable.map((id, i) => [id, i]));
    posts.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const out: Record<string, any>[] = [];
    for (const post of posts) {
      out.push(await this.serveToReader(post, { viewerId: userId }));
    }
    return out;
  }

  /** Loads a single post by ID and returns the public-shaped version (association identity applied). */
  /**
   * The most recent post linking to this calendar event, if any and if this viewer may see it -
   * the reverse of `linkedCalendarEventId`, which lives on the post, never on the event.
   *
   * Reported by a user: linking an event on a post only ever showed the event ON the post; the
   * event's own card showed nothing back. There is no `linkedPostId` column to read the other way
   * because a post always names its event, never the reverse, so this asks the table that holds
   * the fact rather than inventing a second, invertible copy of it that could drift from the
   * first. `linkedCalendarEventId` is only ever set together with an `associationId`
   * (`resolvePostCalendarEventLink` requires one), so the row this finds is always an association
   * post - its writer is served by `viewerSeesWriter` like any association post's, and `shapeListRow`
   * runs, for the same moderation-hidden and capability fields every other read path carries.
   *
   * ONLY AN EVENT PRESENTED IN ITS ASSOCIATION'S NAME (`event-presentation.ts`): a post card names
   * its association, so the post of a neutral event would name the owner the presentation hides.
   * The link write and the presentation switch exclude each other (`saveWithEventLink`), so no
   * post links a neutral event; this join is the read's own statement of the same rule.
   *
   * ONLY A PUBLISHED POST (audience audit, 2026-11-14): a post scheduled for later is not served,
   * its author included - the rule of every LIST (the feeds, the search), which an event's card
   * is. Only the by-id gate exempts the author (`readPostOpenVerdict`, term 4), and the author
   * reads a scheduled post there and in "my scheduled posts". Without the term, every reader of
   * the association read a scheduled post here before its hour.
   */
  async findPostLinkedToCalendarEvent(
    eventId: string,
    viewerId: string | undefined,
    isGlobalAdmin: boolean
  ): Promise<Record<string, unknown> | null> {
    // The same card as a feed row, so the same block rule and the same two exemptions.
    const blockedIds = await blockedUserIdsFor(this.postRepo.manager, viewerId);
    const bp = blockedIds.length > 0 ? 2 : null;
    const rows: any[] = await this.postRepo.manager.query(
      `SELECT posts.id, posts."authorId", posts.anonymous, posts.markdown, posts."createdAt",
              posts."associationId", posts."linkedCalendarEventId", posts."hiddenByModeration",
              posts."studentsOnly", posts."reachPublic", posts."reachSpaces",
              assoc.id AS "assocJoinId", assoc.name AS "assocName", assoc.slug AS "assocSlug",
              assoc."logoUrl" AS "assocLogoUrl", assoc.type AS "assocType"
       FROM posts
       JOIN association_calendar_events linked_ev
         ON linked_ev.id = posts."linkedCalendarEventId" AND linked_ev.presentation = 'association'
       LEFT JOIN associations assoc ON assoc.id = posts."associationId"
       WHERE posts."linkedCalendarEventId" = $1
         AND NOT COALESCE(posts."hiddenByModeration", false)
         AND (posts."scheduledAt" IS NULL OR posts."scheduledAt" <= NOW())
         ${this.liveReelFilterSql()}
         ${this.blockedAuthorSql(bp)}
         AND ${postVisibleToViewerSql('posts', `$${blockedIds.length > 0 ? 3 : 2}`)}
       ORDER BY posts."publishedAt" DESC, posts.id DESC
       LIMIT 1`,
      [eventId, ...(blockedIds.length > 0 ? [blockedIds] : []), viewerId ?? null]
    );
    const post = rows[0];
    if (!post) return null;
    await this.attachRepublishers([post]);
    const viewerCtx = await this.viewerContext([post], viewerId, isGlobalAdmin);
    await this.commentIdentity.serveRows([post], {
      viewerId,
      isGlobalAdmin: viewerCtx.isGlobalAdmin,
      moderatedPostIds: viewerCtx.moderatedIds,
    });
    await this.serveReadableForms([post], {
      userId: viewerId,
      isGlobalAdmin: viewerCtx.isGlobalAdmin,
    });
    return this.stripBigIntForJson(this.shapeListRow(post, viewerCtx));
  }

  async getById(
    id: string,
    opts?: {
      /**
       * An already-decided moderation read. Absent, it is asked here of the one predicate,
       * `mayReadToModeratePost` (owner, 2026-11-15: a platform admin, a BDE moderator in scope).
       */
      allowHidden?: boolean;
      viewerId?: string;
      isGlobalAdmin?: boolean;
      /** The client draws a live replay; without it a replay is the 404 of a missing post. */
      withReplays?: boolean;
    }
  ) {
    const post = await this.postRepo.findOne({ where: { id } });
    if (!post) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    if (post.kind === 'replay' && opts?.withReplays !== true) {
      this.logger.debug(
        `[VISIBILITY] ${id} is a replay, withheld from a client that cannot draw one`
      );
      throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    }
    const allowHidden = opts?.allowHidden ?? (await this.moderatesPost(post.id, opts));
    // THE ONE PURE READ that opens a post moderation hid to the person whose content it is, read-only
    // (decision 14): every write route asks `assertOpenable` without `readOwnHidden` and keeps its 403.
    const verdict = await this.openVerdict(
      post,
      {
        viewerId: opts?.viewerId,
        allowHidden,
        isGlobalAdmin: opts?.isGlobalAdmin === true,
        readOwnHidden: true,
      },
      'READ_OR_REACT'
    );
    const served = await this.serveToReader(
      post,
      { viewerId: opts?.viewerId, isGlobalAdmin: opts?.isGlobalAdmin === true },
      verdict.blockedIds
    );
    // The client draws a banner and no control: nothing on it can be written, the server refuses it.
    if (verdict.readOnly) {
      served.hiddenReadOnly = true;
      Object.assign(served, READ_ONLY_CAPABILITIES);
      delete served.repostConsent;
      delete served.repostCount;
      // No thread to offer: its routes are refused for a hidden post, so no control may lead there.
      withholdCommentsAndPeople(served, opts?.viewerId);
    }
    return served;
  }

  /**
   * MANY POSTS BY ID IN ONE READ (`POST /posts/by-ids`): each id goes through `getById` itself, so a
   * post the reader may not see is refused with the SAME verdict the single read gives (404, 403)
   * and no second copy of the visibility rule exists. A refusal is an ANSWER per id (`status`), not
   * a failure of the batch; anything that is not an HTTP refusal is a defect and fails the request.
   */
  async getByIds(
    ids: string[],
    opts: { viewerId?: string; isGlobalAdmin?: boolean; withReplays?: boolean }
  ): Promise<Record<string, { post: unknown } | { status: number }>> {
    const unique = [...new Set(ids)];
    this.logger.debug(`[POSTS_BY_IDS] ${unique.length} asked`);
    // BOUNDED CONCURRENCY: `getById` holds no shared transaction or connection (each call is its own
    // repository reads), so the reads may overlap; at most `POSTS_BY_IDS_CONCURRENCY` at a time keeps
    // a 50-id batch from taking 50 pool connections at once. Answers are stored by index, so the
    // order and every per-id verdict are the ones a serial loop gives.
    const answers: Array<{ post: unknown } | { status: number }> = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < unique.length) {
        const index = next++;
        const id = unique[index];
        try {
          answers[index] = { post: await this.getById(id, opts) };
        } catch (error) {
          if (!(error instanceof HttpException)) throw error;
          this.logger.debug(`[POSTS_BY_IDS] ${id} refused (${error.getStatus()})`);
          answers[index] = { status: error.getStatus() };
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(POSTS_BY_IDS_CONCURRENCY, unique.length) }, () => worker())
    );
    const out: Record<string, { post: unknown } | { status: number }> = {};
    unique.forEach((id, i) => (out[id] = answers[i]));
    return out;
  }

  /**
   * THE MODERATION READ'S ONE QUESTION (owner, 2026-11-15: "Oui, dans ses espaces"): does this reader
   * moderate this post - a platform admin, a BDE `MODERATE` holder within its scope, a scheduled post
   * excepted for the latter (`AssociationsService.mayReadToModeratePost`, the one predicate). Asked
   * by the reads that may open a post to moderate it - by id, its comment page - never by a write.
   */
  private async moderatesPost(
    postId: string,
    reader: { viewerId?: string; isGlobalAdmin?: boolean } | undefined
  ): Promise<boolean> {
    if (!reader?.viewerId && reader?.isGlobalAdmin !== true) return false;
    return this.associationsService.mayReadToModeratePost(reader?.viewerId, postId, {
      isGlobalAdmin: reader?.isGlobalAdmin === true,
    });
  }

  /**
   * EVERY REFUSAL A READER MEETS ON ONE POST, BY ID - `readPostOpenVerdict`, the ONE predicate
   * `getById`, the vote route (`assertMayVote`) and every write route (`assertVisible`) go through,
   * so nothing is written to a post the read would refuse. Returns the reader's blocks, which the
   * serving that follows needs anyway.
   *
   * @param intent `'VOTE'` asks the grant-free audience, as a vote requires.
   * @throws NotFoundException for an expired reel, a post outside the reader's audience, a post
   *   scheduled later (not the reader's), or one whose author and reader are blocked either way.
   * @throws ForbiddenException for a post hidden by moderation.
   */
  private async assertOpenable(
    post: Post,
    opts: { allowHidden?: boolean; viewerId?: string; isGlobalAdmin?: boolean },
    intent: PostAccessIntent
  ): Promise<string[]> {
    return (await this.openVerdict(post, opts, intent)).blockedIds;
  }

  /** {@link assertOpenable}, answering the whole verdict (a read-only open of one's own hidden post). */
  private async openVerdict(
    post: Post,
    opts: {
      allowHidden?: boolean;
      viewerId?: string;
      isGlobalAdmin?: boolean;
      readOwnHidden?: boolean;
    },
    intent: PostAccessIntent
  ): Promise<PostOpenVerdict> {
    // Every caller of this gate holds a post ID (a read, a reaction, a comment, a vote, a share),
    // so the link door is open here; the mention fan-out asks `readPostOpenVerdict` itself, without.
    const verdict = await readPostOpenVerdict(
      this.postRepo.manager,
      post,
      { ...opts, linkDoor: true },
      intent
    );
    if (verdict.refusal === null) return verdict;
    this.logger.debug(
      `[VISIBILITY] ${intent} ${post.id} withheld from ${opts.viewerId?.slice(0, 8)}: ${verdict.why}`
    );
    // The 403 only ever follows a passed audience term, so it confirms nothing to an outsider.
    if (verdict.refusal === 'hidden')
      throw new ForbiddenException(postAreaRefusal('POST_NOT_AVAILABLE'));
    throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
  }

  /**
   * THE REACTIONS A REACTION ROUTE ANSWERS WITH, as this reader may see them. The add and the removal
   * answer with the post's reactions, and the stored map is `userId -> type`: who reacted. A reader
   * who may open the post with its people gets it whole; a named reader from whom they are withheld
   * (`commentsWithheldFromViewerSql`, owner 2026-11-04) gets their own entry and
   * `otherReactionCounts`; a reader who cannot open the post at all - the removal is not gated, it
   * adds nothing - gets their own entry only, so an id lifted from a link never lists its reactors.
   *
   * `opened` (the ADD route, which passed `assertVisible`): the reader has opened the post, by its
   * link too (2026-12-23), so the link door counts. The removal never passes it: it asks the audience
   * alone, and hands an id's holder their own entry (it checks no hide, block or expiry).
   */
  async serveReactionsTo(
    postId: string,
    viewerId: string,
    answer: { ok: boolean; reactions: Record<string, string> },
    opened = false
  ): Promise<{
    ok: boolean;
    reactions: Record<string, string>;
    otherReactionCounts?: Record<string, number>;
  }> {
    const rows: { visible: boolean; withheld: boolean }[] = await this.postRepo.manager.query(
      `SELECT ${postVisibleToViewerSql('posts', '$2', { linkDoor: opened })} AS visible,
              ${commentsWithheldFromViewerSql('posts', '$2')} AS withheld
         FROM posts WHERE posts.id = $1`,
      [postId, viewerId]
    );
    const ownOnly = ownEntryOnly(
      viewerId,
      answer.reactions?.[viewerId],
      (v): v is string => typeof v === 'string'
    );
    if (rows[0]?.visible !== true) {
      this.logger.debug(`[REACTION] ${postId.slice(0, 8)}: answered with the reader's own only`);
      return { ok: answer.ok, reactions: ownOnly };
    }
    if (rows[0].withheld === true) {
      return { ok: answer.ok, ...withheldReactions(answer.reactions, viewerId) };
    }
    return answer;
  }

  /**
   * Refuses a vote on a post its voter could not open (`assertOpenable` with the vote's audience).
   * Never `allowHidden`: a moderation-hidden post takes no votes, a platform admin's included.
   */
  async assertMayVote(postId: string, viewerId: string): Promise<void> {
    await this.assertVisible(postId, viewerId, 'VOTE');
  }

  /**
   * ONE WHOLE POST AS ONE READER MAY SEE IT - the shaping every route that answers with a single
   * post row goes through, so none of them hands out the stored row.
   *
   * The stored row carries what the served one withholds per reader (`toPublicPostFromEntity`,
   * `CommentIdentityService.serve`), so a route answering with the entity it just wrote would skip
   * all of it. This is `getById`'s shaping, unchanged, made reachable by the routes that write a
   * post and answer with it. It does NOT check visibility: the caller has already done that (a
   * write route through `assertVisible`, `getById` through its own checks).
   *
   * @param blockedIds the reader's blocks when the caller already read them; read here otherwise.
   */
  async serveToReader(
    post: Post,
    reader: { viewerId?: string; isGlobalAdmin?: boolean },
    blockedIds?: string[]
  ): Promise<Record<string, any>> {
    const blocked = blockedIds ?? (await blockedUserIdsFor(this.postRepo.manager, reader.viewerId));
    this.logger.debug(
      `serveToReader ${post.id}: reader ${reader.viewerId ? 'known' : 'none'}, ${blocked.length} blocked`
    );
    const shaped: Record<string, any> = await this.toPublicPostFromEntity(
      post,
      await this.viewerContext([post], reader.viewerId, reader.isGlobalAdmin === true)
    );
    // The entity path carries the WHOLE comment array rather than a window and a count, so unlike
    // the feed queries it is filtered here, exactly and in one place.
    if (blocked.length > 0 && Array.isArray(shaped.comments)) {
      shaped.comments = shaped.comments.filter(
        (c: { userId?: string; anonymous?: boolean; association?: unknown }) =>
          !blocked.includes(c?.userId ?? '') || c.anonymous === true || !!c.association
      );
    }
    // Attach author name fields (same source as listPosts - local users table).
    if (!shaped.associationId && shaped.authorId) {
      const rows: {
        displayName: string | null;
        firstName: string | null;
        lastName: string | null;
      }[] = await this.postRepo.manager.query(
        `SELECT "displayName", "firstName", "lastName" FROM users WHERE id = $1`,
        [shaped.authorId]
      );
      if (rows[0]) {
        shaped.authorDisplayName = rows[0].displayName;
        shaped.authorFirstName = rows[0].firstName;
        shaped.authorLastName = rows[0].lastName;
      }
    }
    await this.serveReadableForms([shaped], {
      userId: reader.viewerId,
      isGlobalAdmin: reader.isGlobalAdmin === true,
    });
    // A live replay's cover and the server's clock, as on a list row.
    if (shaped.kind === 'replay') return (await this.withReplayRowFacts([shaped]))[0];
    return shaped;
  }

  /**
   * One page of a post's comments as WHOLE THREADS (`pageComments`), for the comment sheet.
   *
   * Visibility is `getById`'s: a post this reader may not open is a 404 here too, so the comment
   * route is no side door around the audience or the block rules. Blocked accounts are dropped
   * the way `getById` drops them from the full array.
   */
  async listComments(
    postId: string,
    viewerId: string | undefined,
    opts: { cursor?: number; limit?: number; order?: CommentOrder; isGlobalAdmin?: boolean }
  ) {
    // `getById`'s gate, the moderation read included: whoever moderates the post reads its comments
    // as they read the post itself (owner, 2026-11-15).
    // `'COMMENT'`: a named reader from whom the comments are withheld gets the 404 of a missing post.
    const { post, blockedIds } = await this.assertVisible(postId, viewerId, 'COMMENT', {
      allowHidden: await this.moderatesPost(postId, {
        viewerId,
        isGlobalAdmin: opts.isGlobalAdmin === true,
      }),
      isGlobalAdmin: opts.isGlobalAdmin === true,
    });
    const page = pageComments((post.comments ?? []) as any[], { ...opts, blockedIds });
    const isGlobalAdmin = opts.isGlobalAdmin === true;
    page.comments = (await this.commentIdentity.serve(page.comments, post, {
      viewerId,
      isGlobalAdmin,
    })) as any[];
    this.logger.debug(
      `listComments ${postId}: ${page.comments.length} rows, cursor=${String(opts.cursor)} hasMore=${page.hasMore}`
    );
    return page;
  }

  /**
   * Updates a post's content. Its author alone: see `assertMayEdit`.
   *
   * An edit the app QUEUED carries its own `editId` (`queued-edit.ts`): the claim row is taken first
   * and held until this transaction ends, so a deletion of the queued edit waits for it and learns
   * whether it landed; a resend of an applied edit is answered from the post as it stands, never
   * applied twice; a withdrawn id is a 410. EVERY edit - queued or not - runs on ONE connection: the
   * post's row lock, the claim, the save (and the event link's own lock) and the claim's `appliedAt`
   * commit or roll back together.
   */
  async updatePost(postId: string, userId: string, data: PostUpdateData, isGlobalAdmin = false) {
    const { editId } = data;
    // WHAT DOES NOT DEPEND ON THE LOCK IS ASKED BEFORE IT: the editor's right (the post's author and
    // association never change) and the ownership of the media the edit adds (an HTTP call to the
    // media service) run on the pool, so the post row is never held across another service's answer
    // and no request holds one pooled connection while asking for a second.
    const proven = await this.assertEditProofs(postId, userId, data, isGlobalAdmin);
    // ONE TRANSACTION, ONE CONNECTION: the claim, the post row lock, the save and the claim's
    // `appliedAt` commit or roll back together, so a failure after the save never leaves an edit
    // landed with its id unclaimed (a resend would 409 and a delete would say `landed: false`).
    const outcome = await this.postRepo.manager.transaction(async (m) => {
      // The row is locked BEFORE it is read, before the claim and before it is compared with `base`:
      // two edits of one post run one after the other, so the second compares with what the first
      // left (never a stale read both pass), and EVERY writer takes the post's lock before the
      // claim row's - the one order, so nothing can deadlock on the pair. A post a delete took is
      // a 404 here, and its claims went with it (migration 199's trigger).
      const locked = await m
        .getRepository(Post)
        .findOne({ where: { id: postId }, lock: { mode: 'pessimistic_write' } });
      if (!locked) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
      if (editId && (await enterEdit(m, editId, postId, userId)) === 'replay') {
        return { post: locked, applied: false };
      }
      const post = await this.applyPostUpdate(m, locked, userId, data, isGlobalAdmin, proven);
      if (editId) await markEditApplied(m, editId);
      return { post, applied: true };
    });
    // After the commit: a cache drop or a presentation failure must not undo a saved edit.
    if (outcome.applied) await this.invalidateListCache();
    return this.serveToReader(outcome.post, { viewerId: userId, isGlobalAdmin });
  }

  /**
   * The proofs an edit owes that need no lock, read from the post as it stands (unlocked): 404 for
   * a post that is not there, 403 `POST_EDIT_PUBLISHER_ONLY` (`assertMayEdit`), and for a post's own
   * edit (a reel's is its caption alone) the media it ADDS are the editor's (`assertOwnMedia`). A
   * withdrawn queued edit is a 410 before anything else (`assertEditNotWithdrawn`).
   *
   * @returns the media ids PROVEN here: the ones the unlocked post already cited plus the ones just
   * checked. The post may change before the lock (a concurrent edit removes M, this one re-adds it),
   * so `applyPostUpdate` re-derives what the LOCKED post lacks and refuses any id outside this set
   * rather than asking the media service while it holds the row.
   */
  private async assertEditProofs(
    postId: string,
    userId: string,
    data: PostUpdateData,
    isGlobalAdmin: boolean
  ): Promise<ReadonlySet<string>> {
    if (data.editId)
      await assertEditNotWithdrawn(this.postRepo.manager, data.editId, postId, userId);
    const post = await this.postRepo.findOne({ where: { id: postId } });
    if (!post) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    await this.assertMayEdit(post, userId, isGlobalAdmin);
    const proven = new Set(postMediaIds(post));
    if (post.kind === 'reel' || post.kind === 'replay') return proven;
    const nextMedia = data.media ?? data.images;
    if (nextMedia === undefined) return proven;
    assertWithinPostAttachmentCap(nextMedia.length);
    const added = postMediaIds({ media: nextMedia }).filter((id) => !proven.has(id));
    await this.mediaRetention.assertOwnMedia(userId, added, 'post');
    for (const id of added) proven.add(id);
    return proven;
  }

  /**
   * THE QUEUE'S DELETE OF AN EDIT IT QUEUED (`POST /posts/:postId/edits/:editId/withdraw`): the id is
   * retired under the row lock a `PATCH` in flight holds, so the answer is certain. `landed: true`:
   * the edit is on the post - nothing is discarded and the post is returned as the server holds it.
   * `landed: false`: the edit can no longer land, and the media it uploaded are deleted unless a live
   * row cites them. Idempotent.
   */
  async withdrawEdit(
    postId: string,
    editId: string,
    userId: string,
    mediaIds: string[],
    isGlobalAdmin = false
  ) {
    const { landed } = await this.postRepo.manager.transaction((m) =>
      retireEdit(m, editId, postId, userId)
    );
    if (landed) {
      const post = await this.postRepo.findOne({ where: { id: postId } });
      return {
        ok: true as const,
        landed: true as const,
        post: post ? await this.serveToReader(post, { viewerId: userId, isGlobalAdmin }) : null,
      };
    }
    const media = await this.mediaRetention.deleteWithdrawnMedia(userId, mediaIds);
    this.logger.log(
      `[EDIT-QUEUE] edit ${editId.slice(0, 8)} withdrawn, not landed: media ${media.deleted} deleted, ${media.absent} gone, ${media.cited} cited, ${media.refused} refused`
    );
    return { ok: true as const, landed: false as const, post: null };
  }

  /**
   * The body of an edit: see {@link updatePost}. `post` is the row `updatePost` locked, and every
   * read and write of the post goes through `m`. The lock order is safe against an event lock:
   * nothing holding an event row locks a post row, only the event's `FOR SHARE` is taken after the
   * post's (`saveWithEventLink`).
   */
  private async applyPostUpdate(
    m: EntityManager,
    post: Post,
    userId: string,
    data: PostUpdateData,
    isGlobalAdmin: boolean,
    proven: ReadonlySet<string>
  ): Promise<Post> {
    const repo = m.getRepository(Post);
    // The editor's right and the proof of the media were asked before the lock (`assertEditProofs`).
    assertEditBase(post, data.base);
    await this.applyStudentsOnly(post, data.studentsOnly, m);
    await this.applyInstitutionReach(post, data.reach, m);

    // A reel - and a live replay, whose shape the server wrote (docs/wiki/live-replays.md) - is
    // edited by its caption alone; a post's text-or-media rule is the DTO's.
    if (post.kind === 'reel' || post.kind === 'replay') {
      if (isExpiredPost(post)) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
      assertReelEditShape(data);
      post.markdown = data.markdown;
      return repo.save(post);
    }
    post.markdown = data.markdown;

    // `media` wins over the legacy `images`; a null `media` now falls through to `images` (it used to
    // write null) and, with neither, leaves the stored attachments alone.
    const nextMedia = data.media ?? data.images;
    if (nextMedia !== undefined) {
      assertWithinPostAttachmentCap(nextMedia.length);
      // What the LOCKED post lacks must have been proven before the lock; an id outside that set
      // means the post changed in between (another edit dropped it): refuse, never skip the proof.
      const unproven = postMediaIds({ media: nextMedia }).filter(
        (id) => !postMediaIds(post).includes(id) && !proven.has(id)
      );
      if (unproven.length > 0) {
        this.logger.warn(
          `[EDIT-QUEUE] post ${post.id.slice(0, 8)} changed between the proofs and the lock: ${unproven.length} media not proven, edit refused`
        );
        throw new ConflictException({
          statusCode: 409,
          code: POST_EDIT_STALE,
          message: 'This post changed while the edit was sent',
        });
      }
      post.media = nextMedia;
    }

    if (data.polls !== undefined) {
      post.polls = this.normalizePolls(data.polls, post.polls ?? []);
    }

    if ('attachedFormId' in data) {
      if (data.attachedFormId !== post.attachedFormId) {
        await assertFormNotDraft(m, data.attachedFormId, 'a post');
        // Judged for the post's AUTHOR, who presents it: an editor's own rights add nothing, and a
        // global admin's count only on their own post (as at create).
        if (data.attachedFormId) {
          await this.assertAttachableForm(
            data.attachedFormId,
            { associationId: post.associationId ?? null, anonymous: post.anonymous === true },
            { userId: post.authorId, isGlobalAdmin: isGlobalAdmin && post.authorId === userId },
            m
          );
        }
      }
      post.attachedFormId = data.attachedFormId ?? null;
    }

    // Resolved by `saveWithEventLink` under the event's lock, where the row is written - and only
    // when the link is set or CHANGED: the edit form sends the current link with every edit.
    const linkedBefore = post.linkedCalendarEventId ?? null;
    let linking = false;
    if ('linkedCalendarEventId' in data) {
      const next = data.linkedCalendarEventId?.trim() || null;
      linking = next !== null && next !== linkedBefore;
      post.linkedCalendarEventId = linking ? data.linkedCalendarEventId : next;
    }

    if ('scheduledAt' in data) {
      // A post already visible and un-scheduled keeps the instant it appeared; every other change
      // re-derives it, so the order key never disagrees with the visibility predicate.
      const wasVisible = !post.scheduledAt || post.scheduledAt.getTime() <= Date.now();
      post.scheduledAt = data.scheduledAt ? new Date(data.scheduledAt) : null;
      if (post.scheduledAt || !wasVisible) {
        post.publishedAt = publicationTime(post.scheduledAt, new Date());
      }
    }

    // Stored only: the announce sweep tells them, once, when it first publishes the post - so an
    // edit of the schedule, or of the text, never tells anyone (`notifyPostMentions`).
    const mentionedIds = post.markdown
      ? this.notifications
          .resolveMentionedUserIds(post.markdown)
          .filter((id) => id !== post.authorId && sameSideOfReviewCohort(post.authorId, id))
      : [];
    post.mentions = mentionedIds;

    return this.saveWithEventLink(post, linking, (r) => r.save(post), m);
  }

  /**
   * The type of association `associationId` (`association`, `list`, `institution`), or `null` for a
   * personal post (no id) or an id no row has - which the switch reads as "not offered".
   */
  private async associationTypeOf(
    associationId: string | null,
    within: EntityManager = this.postRepo.manager
  ): Promise<string | null> {
    if (!associationId) return null;
    const rows: { type: string }[] = await within.query(
      `SELECT type FROM associations WHERE id = $1`,
      [associationId]
    );
    return rows[0]?.type ?? null;
  }

  /**
   * Changes the "Entre étudiants" switch of `post` when an edit names it (owner, 2026-11-04,
   * decision 5: both ways, at any time). Turning it on is refused, typed, where it is not offered;
   * turning it off never is. The caller saves the row and drops every cached feed page
   * (`invalidateListCache`), so the change reaches every path on the next read: the predicate reads
   * the row, and nothing else holds the audience.
   *
   * Notifications already delivered stay as they are: the bell re-asks the predicate at every read
   * (`bellRowShownSql`), so closing hides the rows from the readers it withdraws and reopening shows
   * them again, with nothing deleted; a push already on a phone cannot be recalled, and opening it
   * answers the 404 of a post not seen. Reopening tells nobody new (the post was announced once).
   */
  private async applyStudentsOnly(
    post: Post,
    next: boolean | undefined,
    within: EntityManager
  ): Promise<void> {
    if (next === undefined || next === post.studentsOnly) return;
    if (post.kind === 'replay' && next) {
      // A live replay has exactly its live's audience (owner, 2026-11-09, D8): the switch is not
      // offered on it, whatever the association's type.
      this.logger.warn(`[STUDENTS_ONLY] refused on live replay ${post.id.slice(0, 8)} (D8)`);
      throw new BadRequestException({
        statusCode: 400,
        code: STUDENTS_ONLY_NOT_OFFERED,
        message: 'A live replay keeps the audience of its live.',
      });
    }
    assertStudentsOnlyOffered(
      next,
      await this.associationTypeOf(post.associationId ?? null, within)
    );
    this.logger.log(
      `[STUDENTS_ONLY] post ${post.id.slice(0, 8)}: switch turned ${next ? 'ON - withdrawn from readers outside students and members' : 'OFF - given back to its audience'}`
    );
    post.studentsOnly = next;
  }

  /**
   * Changes an institution post's REACH when an edit names it (owner, 2026-11-10: editable after
   * publishing, both ways). Narrowing withdraws the post from the readers it leaves out at once,
   * widening gives it back - the predicate reads the row, and the caller drops every cached feed page.
   * No notification is sent: the post was announced once, and a bell row already delivered is
   * re-asked against the predicate at every read (`bellRowShownSql`), as for the students-only switch.
   * Absent leaves the stored reach alone (an institution post written before the reach keeps its
   * whole audience until an edit chooses one). A live replay keeps its live's audience (D8).
   */
  private async applyInstitutionReach(
    post: Post,
    raw: unknown,
    within: EntityManager
  ): Promise<void> {
    if (raw === undefined) return;
    if (post.kind === 'replay') {
      this.logger.warn(`[INSTITUTION_REACH] refused on live replay ${post.id.slice(0, 8)} (D8)`);
      throw new BadRequestException({
        statusCode: 400,
        code: INSTITUTION_REACH_CODES.notOffered,
        message: 'A live replay keeps the audience of its live.',
      });
    }
    const reach = await resolveInstitutionReachWrite(within, {
      mode: 'edit',
      associationId: post.associationId ?? null,
      associationType: await this.associationTypeOf(post.associationId ?? null, within),
      raw,
    });
    if (!reach) return;
    const before = servedInstitutionReach(post);
    this.logger.log(
      `[INSTITUTION_REACH] post ${post.id.slice(0, 8)}: reach ${before ? `${before.public}/${before.spaces.length}` : 'none'} -> ${reach.reachPublic}/${reach.reachSpaces.length} space(s), read at once by every path`
    );
    post.reachPublic = reach.reachPublic;
    post.reachSpaces = reach.reachSpaces;
  }

  /**
   * The spaces `userId` may target when publishing as institution `associationId` - the composer's
   * reach options (owner, 2026-11-10), the SAME statement the write checks a reach against. Refused
   * like the publish itself: 403 for a caller who may not post as it, 400
   * `institution_reach_not_offered` for an entity that is not an institution.
   */
  async listInstitutionReachOptions(
    associationId: string,
    userId: string,
    isGlobalAdmin: boolean
  ): Promise<{ spaces: InstitutionReachSpace[] }> {
    const canPost = await this.associationsService.canPostAs(userId, associationId, {
      isGlobalAdmin,
    });
    if (!canPost) {
      this.logger.debug(
        `[INSTITUTION_REACH] options of ${associationId.slice(0, 8)}: not a publisher`
      );
      throw new ForbiddenException(postAreaRefusal('PUBLISH_AS_ASSOCIATION_FORBIDDEN'));
    }
    // The not-offered refusal and the statement are the shared module's, which the event form's
    // options route asks too (owner, 2026-11-13: one model with posts).
    return institutionReachOptionsOffered(
      this.postRepo.manager,
      associationId,
      await this.associationTypeOf(associationId),
      'post'
    );
  }

  /**
   * Is `userId` the post's PUBLISHER - its author, or for a post in an association's name an officer
   * holding `POST_AS_ASSO` there (`viewerIsPublisher`'s server half)? `mayAct` WITHOUT the global
   * admin tier: being the platform admin publishes nothing, and `POST_AS_ASSO` is excluded from the
   * BDE super-admin tier (`SUPER_ADMIN_EXCLUDED_FLAGS`), so this is the member bitmask alone.
   */
  private async isPublisherOf(post: Post, userId: string): Promise<boolean> {
    if (!userId) return false;
    return post.associationId
      ? this.associationsService.mayAct(
          userId,
          post.associationId,
          AssociationPermissionFlag.POST_AS_ASSO
        )
      : post.authorId === userId;
  }

  /**
   * A POST'S INTEGRITY: ONLY ITS AUTHOR CHANGES ITS TEXT (owner, 2026-11-02). Nobody else edits it -
   * not a BDE moderator, NOT THE PLATFORM ADMIN: moderation hides, deletes, pins and unmasks, and
   * never puts words in someone's mouth. "Author" is the publisher (`isPublisherOf`): for a post in an
   * association's name, the association, i.e. whoever speaks for it.
   *
   * Anyone else - a moderator, the platform admin, any other reader - is refused 403
   * `POST_EDIT_PUBLISHER_ONLY`: a 403 and never a 401, which may log a user out (review of #2953).
   */
  private async assertMayEdit(post: Post, userId: string, isGlobalAdmin: boolean): Promise<void> {
    if (await this.isPublisherOf(post, userId)) {
      // The read-only view of one's own hidden post draws no pencil (`READ_ONLY_CAPABILITIES`): the
      // route agrees, or a PATCH from a stale client would edit what moderation took down.
      if (post.hiddenByModeration === true) {
        this.logger.log(`[PERM] edit of post ${post.id} refused: moderation hid it (read-only)`);
        throw new ForbiddenException({
          statusCode: 403,
          code: POST_HIDDEN_READ_ONLY,
          message: 'This post was hidden by moderation and can only be read',
        });
      }
      return;
    }
    this.logger.log(
      `[PERM] edit of post ${post.id} refused to ${userId ? userId.slice(0, 8) : 'anonymous'} (admin=${isGlobalAdmin}): the author alone edits`
    );
    throw new ForbiddenException({
      statusCode: 403,
      code: POST_EDIT_PUBLISHER_ONLY,
      message: "Only a post's author may change its text",
    });
  }

  /**
   * Refuses the DELETE to whoever may not take this post down - the server half of `canManage`, so
   * a visible bin and an accepted delete cannot disagree: its publisher, a platform admin, or a BDE
   * `MODERATE` holder whose governed spaces hold it (`mayModeratePost`, owner 2026-11-02). Anyone
   * else is a typed 403 (`refuseModeration`: `MODERATION_OUT_OF_SCOPE` or `MODERATOR_REQUIRED`).
   *
   * @returns in which capacity the caller acts: `publisher` (the post's author, or its association's
   *   officer) or `moderator` (a content moderator or a global admin acting on someone else's post) -
   *   what a reel's delete tells the media service (reels-in-chat 15.4: a moderator's purge erases a
   *   file the take also sent to conversations; the author's releases the post's hold alone).
   */
  private async assertMayManage(
    post: Post,
    userId: string,
    isGlobalAdmin: boolean
  ): Promise<'publisher' | 'moderator'> {
    if (isGlobalAdmin) return post.authorId === userId ? 'publisher' : 'moderator';
    if (!userId) throw new UnauthorizedException(postAreaRefusal('NOT_YOUR_POST'));
    if (await this.isPublisherOf(post, userId)) return 'publisher';
    if (await this.associationsService.mayModeratePost(userId, post.id)) return 'moderator';
    this.logger.debug(
      `[PERM] ${userId.slice(0, 8)} refused management of post ${post.id} (assoc=${post.associationId ?? 'none'})`
    );
    return this.associationsService.refuseModeration(userId, { kind: 'post', id: post.id });
  }

  /** Permanently deletes a post. See `assertMayManage` for who may. */
  async deletePost(
    postId: string,
    userId: string,
    isAdmin: boolean,
    opts: {
      /** Ids the caller deletes itself (a withdrawal): not released to the idle window here. */
      keep?: string[];
      /** A moderator's reason, `'<code>: <words>'` ({@link composeActReason}); ignored for a publisher. */
      reason?: string;
    } = {}
  ) {
    const post = await this.postRepo.findOne({ where: { id: postId } });
    if (!post) throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));
    const capacity = await this.assertMayManage(post, userId, isAdmin);
    // Read before the row goes: its media ids are only in the row.
    const orphanedMedia = [...postMediaIds(post), ...commentMediaIds(post.comments)];
    // The repository's remove clears `post.id` on the entity it was given, so the id is kept here
    // for the reel log lines below (they read `delete of undefined`).
    const removedPostId = post.id;
    // A moderator's delete is an act its peers read (decision 13): journaled in the delete's own
    // transaction, BEFORE the row goes, so the place is read from it. The publisher's is not moderation.
    await this.postRepo.manager.transaction(async (manager) => {
      if (capacity === 'moderator') {
        await journalModerationAct(manager, {
          act: 'post_deleted',
          capacity: staffCapacity(isAdmin),
          actorId: userId,
          target: { kind: 'post', id: removedPostId },
          reason: opts.reason,
        });
      }
      await manager.withRepository(this.postRepo).remove(post);
    });
    // After the delete has committed, and never gating it. The post is gone either way; the worst
    // a failure here costs is objects kept past the moment they stopped being referenced, which
    // the next `release` or a manual sweep still reaches.
    if (post.kind === 'reel') {
      await this.discardReelBlobs(
        post,
        removedPostId,
        orphanedMedia,
        capacity === 'moderator' ? 'moderation' : 'author'
      );
    } else {
      const kept = new Set(opts.keep ?? []);
      await this.mediaRetention.release(orphanedMedia.filter((id) => !kept.has(id)));
    }
    return { ok: true };
  }

  /**
   * The blobs of a reel that was just deleted by hand: deleted NOW, as the worker would at expiry,
   * because a reel's storage is the whole reason it expires. `reason` says by whom: the publisher's
   * delete (`author`) releases the post's hold, so a file the take also sent to conversations stays
   * for them until its 30 days (D-postdelete); a moderator's (`moderation`) erases it everywhere
   * (reels-in-chat 15.4).
   *
   * Whatever is not confirmed gone (`failed`, or an unreachable media service) falls back to the
   * idle clock through `release` - the row no longer exists, so the worker will never come back for
   * it, and an object left in class `reel` would be exempt from the sweep for ever. `refused` is a
   * blob that was not the uploader's: left alone on purpose and logged.
   */
  private async discardReelBlobs(
    post: Post,
    postId: string,
    allMediaIds: string[],
    reason: Extract<ReelPurgeReason, 'author' | 'moderation'>
  ): Promise<void> {
    const items = [
      ...postMediaIds(post).map((mediaId) => ({ mediaId, ownerId: post.authorId })),
      ...commentMediaOwners(post.comments),
    ];
    this.logger.log(
      `[REEL] delete of ${postId} by its ${reason === 'author' ? 'publisher' : 'moderator'}: ${items.length} blob(s), reason ${reason}`
    );
    try {
      const results = await this.mediaRetention.purgeReelBlobs(items, reason);
      const notGone = items
        .filter(({ mediaId }) => (results[mediaId] ?? 'failed') === 'failed')
        .map(({ mediaId }) => mediaId);
      if (notGone.length > 0) {
        this.logger.warn(
          `[REEL] delete of ${postId}: ${notGone.length} blob(s) not deleted, released to the idle clock`
        );
        await this.mediaRetention.release(notGone);
      }
    } catch (e) {
      this.logger.warn(
        `[REEL] delete of ${postId}: the media service was unreachable (${
          e instanceof Error ? e.message : String(e)
        }), blobs released to the idle clock`
      );
      await this.mediaRetention.release(allMediaIds);
    }
  }

  /**
   * The caller's OWN live reels, soonest expiry first, with the signal that tells the client which
   * ones to offer "save to the gallery" for (decision C6).
   *
   * `serverNow` travels with the answer so a phone with a skewed clock draws the right countdown,
   * and `expiringSoon` is decided HERE from the server's clock, so the one definition of "about to
   * expire" is `REEL_EXPIRY_WARNING_DAYS` and not a number each client chose. The row carries the
   * media key and IV - which is why this is the author's route and no one else's: it is what a
   * client needs to decrypt and save the video before the worker deletes it. Anonymous reels are
   * included, they are the caller's; an association's reel only while the caller holds its author's
   * door (`authorDoorHoldsSql`: a membership of the association, 2026-11-14) - a member who left
   * gets neither its key nor its row. A reel past its expiry is not listed.
   */
  async getMyReels(userId: string) {
    // ONE clock for both questions: the database's. `expiringSoon` and the row filter are computed
    // by it, so `serverNow` must be too, or a reel could read "soon" against a different instant.
    const [{ now }]: Array<{ now: Date }> =
      await this.postRepo.manager.query(`SELECT NOW() AS now`);
    const reels: Array<Record<string, unknown>> = await this.postRepo.manager.query(
      `SELECT id, "createdAt", "expiresAt", "durationMs", markdown, images AS media,
              (("expiresAt" - $3::timestamptz) <= make_interval(days => $2)) AS "expiringSoon"
         FROM posts
        WHERE ${authorDoorHoldsSql('posts', '$1')} AND kind = 'reel' AND "expiresAt" > $3::timestamptz
        ORDER BY "expiresAt" ASC`,
      [userId, REEL_EXPIRY_WARNING_DAYS, now]
    );
    this.logger.debug(`[REEL] own reels of ${userId.slice(0, 8)}: ${reels.length} listed`);
    return {
      serverNow: new Date(now).toISOString(),
      warningWindowDays: REEL_EXPIRY_WARNING_DAYS,
      reels,
    };
  }
}
