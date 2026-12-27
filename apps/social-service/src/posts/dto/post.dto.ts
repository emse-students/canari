import { Transform, Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsISO8601,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Matches,
  MaxLength,
  Min,
  Validate,
  ValidateIf,
  ValidateNested,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { COMMENT_MAX_LENGTH, COMMENT_PAGE_MAX, type CommentOrder } from '../comment-page';
import { LIST_POST_FEEDS, type ListPostsFeed } from '../list-feed';
import { FOR_YOU_AS_OF_PATTERN, FOR_YOU_CURSOR_PATTERN } from '../for-you-feed';
import { BELL_PAGE_MAX } from '../post-notifications.service';
import { POST_ATTACHMENTS_MAX } from '../post-attachment-cap';
import { InstitutionReachDto } from '../../spaces/institution-reach.dto';

/**
 * A post needs a body OR a media entry - the rule the composer's Publier button already applies
 * (`hasContent` in `frontend/src/lib/posts/composerReadiness.ts`, the client's one spelling).
 *
 * The body was `@IsNotEmpty()` alone, so a photo or a video posted without a caption - which the
 * composer enables and which a reel is by default - went through the whole publish (preparation,
 * encryption, upload) and was then refused here with a 400, the uploaded blob left behind. Found on
 * the Mi 9T on 2026-10-02 (`markdown should not be empty`). Whitespace counts as empty, as it does
 * on the client.
 */
@ValidatorConstraint({ name: 'postBodyOrMedia', async: false })
export class PostBodyOrMediaConstraint implements ValidatorConstraintInterface {
  validate(markdown: unknown, args: ValidationArguments): boolean {
    if (typeof markdown === 'string' && markdown.trim().length > 0) return true;
    const post = args.object as { media?: unknown[]; images?: unknown[] };
    return (post.media?.length ?? 0) + (post.images?.length ?? 0) > 0;
  }

  defaultMessage(): string {
    return 'markdown should not be empty unless the post carries media';
  }
}

/**
 * A comment says something: a non-blank text or its picture. Both fields are optional on the wire
 * (a picture-only comment is legitimate), so the DTO decides that one of them is there: a body with
 * neither (a misnamed field) was stored as an empty comment and pushed "Nouveau commentaire" to the
 * post's author. The refusal is a class-validator constraint (`commentTextOrMedia`); on the wire the
 * default ValidationPipe sends only a 400 with its message array, so that name is the type for the
 * spec and the validator, and no client branches on it.
 */
@ValidatorConstraint({ name: 'commentTextOrMedia', async: false })
export class CommentTextOrMediaConstraint implements ValidatorConstraintInterface {
  validate(text: unknown, args: ValidationArguments): boolean {
    if (typeof text === 'string' && text.trim().length > 0) return true;
    return (args.object as { media?: unknown }).media != null;
  }

  defaultMessage(): string {
    return 'a comment needs text or media';
  }
}

/** A ThumbHash is at most a few dozen bytes; its base64 never approaches this. */
export const MEDIA_PLACEHOLDER_MAX_LENGTH = 128;

/**
 * A video's sound as the PUBLISHER'S DEVICE measured it while preparing it (ITU-R BS.1770 / EBU R128,
 * `frontend/src/lib/video/loudnessMeter.ts`): every reader's player brings it toward one loudness
 * (owner, 2026-11-11, docs/wiki/frontend/modules/video-player.md#loudness). The server cannot measure
 * a ciphertext, so it only keeps what it is handed, bounded to what a real signal gives.
 */
export class PostMediaLoudnessDto {
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-70)
  @Max(0)
  integratedLufs: number;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Max(30)
  @Min(-200)
  samplePeakDbfs: number;
}

export class PostMediaDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(['image', 'video', 'audio', 'file'])
  type: string;

  @IsString()
  @IsNotEmpty()
  mediaId: string;

  @IsString()
  @IsNotEmpty()
  key: string;

  @IsString()
  @IsNotEmpty()
  iv: string;

  @IsString()
  @IsNotEmpty()
  mimeType: string;

  @IsNumber()
  @Min(0)
  size: number;

  @IsString()
  @IsOptional()
  fileName?: string;

  @IsInt()
  @IsOptional()
  @Min(1)
  width?: number;

  @IsInt()
  @IsOptional()
  @Min(1)
  height?: number;

  /**
   * How the blob is sealed (CanaReels R2, `frontend/src/lib/mediaSegmented.ts`): absent for the
   * single AES-GCM block every post was written with until then, `'segmented-v1'` for the STREAM
   * format a video can be played from while it downloads.
   *
   * DECLARED HERE IN THE READER RELEASE, BEFORE ANY CLIENT WRITES IT: `whitelist: true` deletes an
   * undeclared field, and a segmented blob stored without its encoding would be read by every
   * client as a single block and refused - the post's video lost, silently, at the first save.
   * A value outside the list is a 400, never stored: the server cannot read the bytes either way,
   * but it can refuse to record a format no client knows.
   */
  @IsString()
  @IsOptional()
  @IsIn(['segmented-v1'])
  encoding?: string;

  /**
   * A ThumbHash of the medium's picture - a video's FIRST FRAME - as base64, made by the PUBLISHER
   * (`frontend/src/lib/utils/mediaPlaceholder.ts`): the server transcodes nothing and draws no
   * thumbnail (CanaReels C3), so this ~25-byte blur is the only picture a reel has before its
   * bytes arrive. The reel viewer paints it from the first frame of the page instead of a play
   * glyph. Declared so `whitelist: true` keeps it; bounded, since a ThumbHash is a few dozen bytes
   * and anything longer is not one.
   */
  @IsString()
  @IsOptional()
  @MaxLength(MEDIA_PLACEHOLDER_MAX_LENGTH)
  @Matches(/^[A-Za-z0-9+/]*={0,2}$/, { message: 'placeholder must be base64' })
  placeholder?: string;

  /**
   * The measured sound of a video ({@link PostMediaLoudnessDto}). Declared so `whitelist: true`
   * keeps it; absent on every post before 2026-11-11 and on a silent video, which play as they are.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => PostMediaLoudnessDto)
  loudness?: PostMediaLoudnessDto;
}

/**
 * The most polls one post body carries, and options one poll carries: transport ceilings far above
 * what any composer offers (one poll, `POLL_MAX_OPTIONS` = 10 options in `pollDraft.ts`), there so
 * the body's worst case stays under the WAF's 1000 leaves
 * ([request-body-ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).
 */
export const POST_POLLS_MAX = 5;
export const POLL_OPTIONS_MAX = 20;

export class PollOptionInputDto {
  /**
   * The option's existing id, when a poll is being EDITED.
   *
   * It was not here, and `whitelist: true` therefore deleted it from every payload: each save
   * minted new ids, no stored vote matched an option any more, and fixing a typo in a question
   * emptied the poll. An option the editor did not touch keeps its id, and with it its votes.
   */
  @IsString()
  @IsOptional()
  id?: string;

  @IsString()
  @IsNotEmpty()
  label: string;
}

export class PollInputDto {
  @IsString()
  @IsOptional()
  id?: string;

  @IsString()
  @IsNotEmpty()
  question: string;

  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(POLL_OPTIONS_MAX)
  @ValidateNested({ each: true })
  @Type(() => PollOptionInputDto)
  options: PollOptionInputDto[];

  @IsBoolean()
  @IsOptional()
  multipleChoice?: boolean;

  /**
   * How many options one voter may pick, or absent/null for no limit.
   *
   * `@IsOptional()` passes `null` through untouched, which is how the composer CLEARS a cap: an
   * omitted field and an explicit `null` must mean the same thing here, because the update path
   * rebuilds the poll from this payload alone.
   */
  @IsInt()
  @Min(2)
  @IsOptional()
  maxSelections?: number | null;

  @IsDateString()
  @IsOptional()
  endsAt?: string;

  /**
   * Store votes without their voter: a tally and a list of who voted, never joined. FIXED at
   * creation - the stored value wins on an edit - and final for the voter (see `anonymous-poll.ts`).
   */
  @IsBoolean()
  @IsOptional()
  anonymous?: boolean;
}

/**
 * The bell rows a page seen takes off the unread count (`POST /posts/notifications/read`). The cap is
 * the bell's own page (`BELL_PAGE_MAX`), so a request names no more rows than a reader is ever shown.
 */
export class MarkNotificationsReadDto {
  @IsArray()
  @ArrayMaxSize(BELL_PAGE_MAX)
  @IsUUID('all', { each: true })
  ids!: string[];

  /**
   * The newest row the reader saw when the list was opened: every row created at or before it is
   * read too, so rows past the bell's page leave the server's unread state like the old read-all.
   */
  @IsISO8601({ strict: true })
  @IsOptional()
  upTo?: string;
}

/**
 * MIRRORED BY `POSTS_BY_IDS_MAX` in `frontend/src/lib/posts/api.ts`, which chunks to it: a request
 * over the cap is refused whole.
 */
export const POSTS_BY_IDS_MAX = 50;

/**
 * The body of `POST /posts/by-ids`: the posts a screen of previews (shared-post bubbles, campus-trend
 * rows) needs, in ONE request instead of one `GET /posts/:id` each.
 */
export class PostsByIdsDto {
  @IsArray()
  @ArrayMaxSize(POSTS_BY_IDS_MAX)
  @IsUUID('all', { each: true })
  ids!: string[];

  /** The client draws a live replay, as `GET /posts/:id?withReplays=true` says. */
  @IsOptional()
  @IsBoolean()
  withReplays?: boolean;
}

/**
 * The publish queue's withdrawal of a post it queued (`POST /posts/:id/withdraw`): the media it
 * uploaded for it, which social-service deletes unless a live row cites them.
 */
export class WithdrawPostDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  mediaIds?: string[];
}

export class CreatePostDto {
  /**
   * The post's id, minted by the CLIENT when it queued the post, so a resend after a lost answer
   * is answered from the row the first request wrote instead of making a second post
   * (`post-client-id.ts`). A random v4 UUID only (the nil UUID and other versions are refused): its
   * unguessability is what makes the 409 for another author's id harmless. Optional: without it
   * the database generates the id, as before.
   */
  @IsUUID('4')
  @IsOptional()
  id?: string;

  @IsString()
  @IsOptional()
  authorId?: string;

  /**
   * `'reel'` publishes a CanaReel (one video, expires after the reel lifetime in force); absent or `'post'` is the
   * post that has always existed. The rest of the reel's shape is `assertCreateKindShape`.
   */
  @IsIn(['post', 'reel'])
  @IsOptional()
  kind?: 'post' | 'reel';

  /**
   * The reel's length in ms as the CLIENT declares it; refused above `REEL_MAX_DURATION_MS` on a
   * square or landscape reel and above `REEL_VERTICAL_MAX_DURATION_MS` on a vertical one.
   */
  @IsInt()
  @IsOptional()
  durationMs?: number;

  /** Text or media (a reel always carries its video, so its caption may be empty). */
  @IsString()
  @Validate(PostBodyOrMediaConstraint)
  @MaxLength(50_000)
  markdown: string;

  @IsArray()
  @ArrayMaxSize(POST_ATTACHMENTS_MAX)
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => PostMediaDto)
  media?: PostMediaDto[];

  /** @deprecated Use `media` instead. Kept for backward-compatibility with older clients. */
  @IsArray()
  @ArrayMaxSize(POST_ATTACHMENTS_MAX)
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => PostMediaDto)
  images?: PostMediaDto[];

  /** The form the post carries: a uuid or nothing, refused with a 400 otherwise (as on update). */
  @IsOptional()
  @IsUUID()
  attachedFormId?: string;

  @IsArray()
  @ArrayMaxSize(POST_POLLS_MAX)
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => PollInputDto)
  polls?: PollInputDto[];

  /**
   * The retired inline `forms` list: no client of this repository ever wrote it (the composer has
   * sent `attachedFormId` since its first version), so `createPost` refuses it, typed
   * (`POST_FORMS_RETIRED`). Declared only so the whitelist hands it to that refusal instead of
   * dropping it unseen.
   */
  @Allow()
  forms?: unknown;

  /**
   * Publish AS this association (`canPostAs` decides whether the author may). A uuid or nothing: a
   * malformed id is the request's error, refused here with a 400 before it is compared to a uuid
   * column.
   */
  @IsOptional()
  @IsUUID()
  associationId?: string;

  /**
   * Server decides precedence when both are set: `PostsController.createPost` forces this false
   * whenever `associationId` is present, never trusting the client to have respected the
   * mutual exclusivity the composer's own UI already enforces.
   */
  @IsBoolean()
  @IsOptional()
  anonymous?: boolean;

  /**
   * "Entre étudiants" (owner, 2026-11-04): read only by students and the association's members.
   * Absent is OFF. Refused, typed, on a post that is not an association's or a list's
   * (`assertStudentsOnlyOffered`).
   */
  @IsBoolean()
  @IsOptional()
  studentsOnly?: boolean;

  /**
   * An institution's reach (owner, 2026-11-10): `{ spaces: [{formation, campus}], public }`.
   * MANDATORY on an institution's post and refused on any other; its shape and its spaces are judged
   * by `resolveInstitutionReachWrite`, which answers each refusal with its own typed `code`.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => InstitutionReachDto)
  reach?: InstitutionReachDto;

  @IsOptional()
  @ValidateIf((_, v) => typeof v === 'string' && v.length > 0)
  @IsUUID()
  linkedCalendarEventId?: string;

  @IsDateString()
  @IsOptional()
  scheduledAt?: string;
}

/**
 * The page a list of posts is read by: `?limit=` and `?offset=`, whole numbers or a 400. The
 * size asked is held to `POST_PAGE_MAX` by the controller (`postPageLimit`), never refused
 * for being large - an installed client that asks for more receives the largest page.
 */
export class PostPageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** The longest search words a search route reads: a longer string is a 400, never a scan key. */
export const SEARCH_QUERY_MAX_LENGTH = 200;

/** The deepest offset a search page may start at: past it the answer is a 400, not a scan. */
export const SEARCH_OFFSET_MAX = 1000;

/** The words and the page every search route shares, both bounded. */
export class SearchPageQueryDto extends PostPageQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_QUERY_MAX_LENGTH)
  q?: string;

  /** Re-declared with a ceiling: an ILIKE search pages by offset, so a deep one reads every row before it. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(SEARCH_OFFSET_MAX)
  offset?: number;
}

/** `GET /posts/search`: the words, and the page. */
export class SearchPostsQueryDto extends SearchPageQueryDto {
  /** Only this person's personal, non-anonymous posts (owner, 2026-11-19). */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  authorId?: string;

  /** Only the posts published as this association (owner, 2026-11-19). */
  @IsOptional()
  @IsUUID()
  associationId?: string;
}

/** `GET /posts/search/comments`: the words, and the page. */
export class SearchCommentsQueryDto extends SearchPageQueryDto {}

/**
 * `GET /posts/published-by`: the posts of ONE publisher, for its profile (`published-by.ts`) -
 * exactly one of `associationId` and `authorId`, checked by the route (400 otherwise).
 */
export class PublishedByQueryDto {
  /** An association, an institution or a campaign list: what it publishes and republishes. */
  @IsOptional()
  @IsUUID()
  associationId?: string;

  /** A person: their personal, non-anonymous posts. */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  authorId?: string;

  /** The `nextCursor` of the page before; absent for the first page. */
  @IsOptional()
  @Matches(FOR_YOU_CURSOR_PATTERN)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  /** A live replay comes only to a client that says it can draw one, as in the feed. */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  withReplays?: boolean;
}

export class ListPostsQueryDto extends PostPageQueryDto {
  /** Default `all` when omitted; `reels` is the CanaReels viewer's list, not a tab (`list-feed.ts`). */
  @IsOptional()
  @IsIn([...LIST_POST_FEEDS])
  feed?: ListPostsFeed;

  /**
   * Restricts the page to one kind. ABSENT MEANS BOTH - the feed shows reels where it shows posts
   * - and the full-screen reel viewer asks for `reel`.
   */
  @IsOptional()
  @IsIn(['post', 'reel'])
  kind?: 'post' | 'reel';

  /**
   * With `kind=reel`: the posts whose only content is pictures and videos come too - one, or two to
   * ten (a carousel), a link in the text allowed (`full-screen-post-sql.ts`). Ignored without
   * `kind=reel`. A query string carries text, so only the literal `true` turns it on. The older
   * `singlePhotos`, `singleMedia` and `withLinks` are gone since 2026-11-11 (the floor `1.6.6`
   * admits no client that relied on them); the whitelisting pipe strips them.
   */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  multiMedia?: boolean;

  /**
   * A LIVE REPLAY (`kind = 'replay'`, docs/wiki/live-replays.md) comes in this page only when the
   * client says it can draw one: a build that cannot draw a replay never receives one. With `kind=reel` it joins the CanaReels list; without `kind`, the feed.
   */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  withReplays?: boolean;

  /**
   * `feed=reels` only: the CanaReels viewer RANKED like Pour toi (owner, 2026-11-10, `for-you-feed.ts`)
   * rather than newest first. Sent by the 1.6.9 client; an installed one does not, and keeps the
   * order it pages by offset (docs/wiki/legacy-compatibility.md).
   */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  ranked?: boolean;

  /**
   * A ranked list only (`feed=foryou`, `feed=reels&ranked=true`): the `feedAsOf` its first page served, so a later page is a slice
   * of THAT ranking (`for-you-feed.ts`). Exactly the served spelling: it names a stored snapshot.
   */
  @IsOptional()
  @Matches(FOR_YOU_AS_OF_PATTERN)
  asOf?: string;

  /**
   * A ranked list's TAIL only: the `feedCursor` of the last tail row served, the keyset the next
   * page reads below (`for-you-feed.ts`). With `asOf`, never without.
   */
  @IsOptional()
  @Matches(FOR_YOU_CURSOR_PATTERN)
  cursor?: string;

  /** Custom feed: filter by author promotion (personal posts only). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  promo?: number;

  /** Custom feed: filter by author formation (personal posts only), substring match. */
  @IsOptional()
  @IsString()
  formation?: string;
}

/** Query of `GET :postId/comments`: one page of whole threads. See `pageComments`. */
export class ListCommentsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  cursor?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(COMMENT_PAGE_MAX)
  limit?: number;

  @IsOptional()
  @IsIn(['recent', 'oldest'])
  order?: CommentOrder;
}

/** Most options one vote may tick (a poll never offers more). */
export const VOTE_OPTIONS_MAX = 50;

export class VotePollDto {
  @IsString()
  @IsOptional()
  userId?: string;

  @IsArray()
  @ArrayMaxSize(VOTE_OPTIONS_MAX)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  optionIds: string[];
}

/** The most a comment's picture may weigh, sealed: the media service's own ceiling is higher, a comment's is not. */
export const COMMENT_MEDIA_MAX_BYTES = 16 * 1024 * 1024;

/**
 * THE ONE PICTURE (or GIF) A COMMENT CARRIES, validated field by field.
 *
 * It was `@IsObject()` alone, so a crafted request could store any shape - a video or a `file`
 * entry, a 4 GB `size`, an `iv` of a megabyte - in a row every reader of the post then renders. The
 * client's `CommentComposer` strips `type` from the ref it stages, so `type` is optional here but,
 * when sent, must say `image`; the `mimeType` must be an image either way. `encoding` is not
 * declared, so `whitelist` drops it: a comment's picture is one AES-GCM block, never the segmented video format.
 *
 * The uploader is checked at the write by `assertOwnMedia`; the blob's owner is recorded by the media
 * service, which deletes only an object its recorded uploader names (`commentMediaOwners`).
 */
export class CommentMediaDto {
  @IsOptional()
  @IsString()
  @IsIn(['image'])
  type?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  mediaId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  key: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  iv: string;

  @IsString()
  @Matches(/^image\/[a-z0-9.+-]{1,40}$/i, { message: 'mimeType must be an image type' })
  mimeType: string;

  @IsNumber()
  @Min(1)
  @Max(COMMENT_MEDIA_MAX_BYTES)
  size: number;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  fileName?: string;

  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(20000)
  width?: number;

  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(20000)
  height?: number;

  /** The publisher's ThumbHash, as a post's media carries it (see {@link PostMediaDto.placeholder}). */
  @IsString()
  @IsOptional()
  @MaxLength(MEDIA_PLACEHOLDER_MAX_LENGTH)
  @Matches(/^[A-Za-z0-9+/]*={0,2}$/, { message: 'placeholder must be base64' })
  placeholder?: string;
}

export class AddCommentDto {
  @IsString()
  @IsOptional()
  userId?: string;

  /**
   * The comment's id, minted by the CLIENT when its publish queue queued the comment, so a resend
   * after a lost answer is answered from the row the first request wrote (`comment-client-id.ts`).
   * A random v4 UUID only. Optional: without it the server mints the id, as before.
   */
  @IsOptional()
  @IsUUID('4')
  id?: string;

  /** Checked when present, and ALSO when the comment has no media: text-or-media is the contract. */
  @ValidateIf((o: AddCommentDto) => o.text != null || o.media == null)
  @IsString()
  @Validate(CommentTextOrMediaConstraint)
  @MaxLength(COMMENT_MAX_LENGTH)
  text?: string;

  @IsString()
  @IsOptional()
  parentId?: string;

  /** The reply this one answers (same thread as `parentId`); absent: it answers the root. */
  @IsString()
  @IsOptional()
  replyToId?: string;

  /**
   * Comment AS this association: needs `POST_AS_ASSO` there (the controller asks `canPostAs`).
   * Exclusive with `anonymous` - an association comment wins, like a post's.
   */
  @IsOptional()
  @IsUUID()
  associationId?: string;

  /** Comment anonymously: open to any member, the account stays known to moderation. */
  @IsOptional()
  @IsBoolean()
  anonymous?: boolean;

  /** The comment's ONE picture or GIF. See {@link CommentMediaDto}. */
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => CommentMediaDto)
  media?: CommentMediaDto;
}

export class AddReactionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  reactionType: string; // e.g. like, love, sad, laugh, angry, canari, hammer
}

/**
 * Body of a comment like. `liked` names the state the caller WANTS (true = held, false = taken back):
 * the write is then a SET, so a replay or a double delivery of an owed write lands on the same state.
 * Absent, the call TOGGLES, as every client before the owed writes sent it.
 */
export class LikeCommentDto {
  @IsOptional()
  @IsBoolean()
  liked?: boolean;
}

/**
 * Body of an OWED comment delete (tapped offline, replayed later): the ids of the replies its writer
 * saw. Absent, the delete is as it always was.
 */
/** The most replies an owed delete may name as seen; the client refuses to owe a bigger one, saying so. */
export const OWED_DELETE_MAX_SEEN = 1000;

export class DeleteCommentDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(OWED_DELETE_MAX_SEEN)
  @IsString({ each: true })
  seenReplyIds?: string[];
}

export class EditCommentDto {
  @IsString()
  @IsNotEmpty()
  // A whitespace-only edit would blank the comment: the same refusal as an empty one.
  @Matches(/\S/, { message: 'text should not be blank' })
  @MaxLength(COMMENT_MAX_LENGTH)
  text: string;
}

/** What a queued edit was written from (`assertEditBase`): the text and the media ids the post held. */
export class PostEditBaseDto {
  @IsString()
  @MaxLength(50_000)
  markdown: string;

  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  mediaIds: string[];
}

export class UpdatePostDto {
  /**
   * The id a QUEUED edit is sent under, minted by the client (`queued-edit.ts`): a resend of an
   * applied edit is answered from the post, a withdrawn one is a 410. Absent for a direct edit.
   */
  @IsUUID('4')
  @IsOptional()
  editId?: string;

  /** What a queued edit started from; a post no longer that is a 409 `POST_EDIT_STALE`. */
  @IsOptional()
  @ValidateNested()
  @Type(() => PostEditBaseDto)
  base?: PostEditBaseDto;

  /** Text or media, as on create; a reel's caption can only be emptied in a request that still names its media. */
  @IsString()
  @Validate(PostBodyOrMediaConstraint)
  @MaxLength(50_000)
  markdown: string;

  @IsArray()
  @ArrayMaxSize(POST_ATTACHMENTS_MAX)
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => PostMediaDto)
  media?: PostMediaDto[];

  /** @deprecated Use `media` instead. Kept for backward-compatibility with older clients. */
  @IsArray()
  @ArrayMaxSize(POST_ATTACHMENTS_MAX)
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => PostMediaDto)
  images?: PostMediaDto[];

  @IsArray()
  @ArrayMaxSize(POST_POLLS_MAX)
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => PollInputDto)
  polls?: PollInputDto[];

  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  attachedFormId?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => typeof v === 'string' && v.length > 0)
  @IsUUID()
  linkedCalendarEventId?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsDateString()
  scheduledAt?: string | null;

  /**
   * "Entre étudiants", changed after publication, both ways (owner, 2026-11-04, decision 5). Absent
   * leaves the stored value alone - a client older than the switch never clears it.
   */
  @IsBoolean()
  @IsOptional()
  studentsOnly?: boolean;

  /**
   * An institution's reach, changed after publication, both ways (owner, 2026-11-10). Absent leaves
   * the stored reach alone; present replaces it, judged as at the publish.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => InstitutionReachDto)
  reach?: InstitutionReachDto;
}

/**
 * The association a post is republished AS, or proposed TO (D38). One field for both routes: who
 * acts and what it means is the route's, never a flag in the body.
 */
export class RepublicationTargetDto {
  @IsUUID()
  associationId: string;
}

/** The author's account-wide consent to member reposts (WP-F6). */
export class RepostAccountConsentDto {
  @IsBoolean()
  allowReposts: boolean;
}

/** "Share my activity" (engagement decision 9): whether a campus trend may name the person as one who liked it. */
export class ActivitySettingsDto {
  @IsBoolean()
  shareActivity: boolean;
}

/** "Seen up to" (decision B of 2026-11-10): the publication instant of the newest post shown, epoch ms (before year 2100). */
export class SeenUpToDto {
  @IsInt()
  @Min(0)
  @Max(4_102_444_800_000)
  seenUpTo: number;
}

/** One post's override of that consent (WP-F6): `null` follows the account setting again. */
export class RepostPostConsentDto {
  @ValidateIf((_o, v) => v !== null)
  @IsBoolean()
  allowReposts: boolean | null;
}

/**
 * The body of `PATCH /api/posts/:postId/pin|unpin` (WP-PIN): the space to pin in, REQUIRED - a
 * request naming none is a 400, never a guess (the body-less shim of WP-PIN went with floor `1.6.6`).
 */
export class PinPostDto {
  @IsUUID()
  spaceId: string;
}
