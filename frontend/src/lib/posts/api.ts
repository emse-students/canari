import { searchQueryString, type PostSearchCriteria } from './postSearchFilters';
import { publishedByQuery, type ProfilePublisher } from './publishedBy';
import { apiFetch } from '$lib/utils/apiFetch';
import { ApiRefusalError, refusalFromResponse } from '$lib/utils/apiRefusalError';
import { responseOrigin } from '$lib/utils/apiJson';
import { socialUrl } from '$lib/utils/apiUrl';
import type { MediaRef } from '$lib/media';
import type { FormItem } from '$lib/forms/api';
import type { Campus, Formation } from '$lib/profile/miconnectProfile';
import { nextPostSequence, stampServed } from '$lib/posts/postCardSync';
import { actReasonBody, type ModerationActReason } from '$lib/moderation/reasons';
import {
  refreshAppVersionCheck,
  awaitVersionFirstAttempt,
  isVersionVerdictSettled,
  serverLiveReplaysMode,
  serverRankedFeeds,
} from '$lib/stores/appVersionCheck.svelte';
import { Log } from '$lib/utils/Log';
import { noteServedFollows } from '$lib/follows/servedFollows';
import { currentUserId as signedInUserId } from '$lib/stores/userState.svelte';
import type { InstitutionReach, ReachSpace } from '$lib/posts/institutionReach';
import { withClientVersionHeader } from '$lib/utils/appVersion';

export type PostMediaRef = MediaRef & { caption?: string };

/** @deprecated Use `PostMediaRef` instead. */
export type PostImageRef = PostMediaRef;

export interface PollOption {
  id: string;
  label: string;
  /**
   * The voters' ids on a named poll, or just the TALLY on an anonymous one - which never reveals
   * who voted for what (`Poll.anonymous`).
   */
  votes: string[] | number;
}

/**
 * A poll as it is SENT, which is neither the draft nor the stored shape.
 *
 * One type for creation and for the update, because they differed only in which fields each
 * happened to spell - the create shape had `endsAt` and no `id`, the update shape the reverse, and
 * neither omission was a rule: the server's `PollInputDto` has always accepted both. Two partial
 * copies of one contract is how `maxSelections` would have reached one path and not the other.
 */
export interface PollPayload {
  /** Existing poll ID - pass it to preserve vote history when options are unchanged. */
  id?: string;
  question: string;
  options: Array<{ label: string }>;
  multipleChoice?: boolean;
  /** How many options one voter may pick; omitted or `null` for no limit. */
  maxSelections?: number | null;
  /**
   * ISO 8601 instant at which the poll closes, or `null` to remove a deadline it had.
   *
   * The update path rebuilds the poll from this payload alone, so an omitted field and an explicit
   * `null` mean the same thing - the edit form sends the explicit one because it is EDITING a
   * field, and a cleared input is a decision rather than an absence.
   */
  endsAt?: string | null;
  /** Votes are stored without their voter and are final. Fixed at creation; the server keeps the stored value on an edit. */
  anonymous?: boolean;
}

export interface Poll {
  id: string;
  question: string;
  options: PollOption[];
  multipleChoice: boolean;
  /**
   * How many options one voter may pick, or absent/null for no limit.
   *
   * Only meaningful alongside `multipleChoice`, and enforced by the SERVER - see
   * `post-interactions.service.ts`. A poll written before 2026-09-23 has no such field.
   */
  maxSelections?: number | null;
  endsAt?: string;
  votesByUser: Record<string, string[]>;
  /**
   * Votes carry no voter and cannot be changed or retracted. Options then hold a TALLY, not a voter
   * list, and `votesByUser` is empty: the server does not know who chose what.
   */
  anonymous?: boolean;
  /** Anonymous polls only: whether THIS reader has voted. All the server can still say about them. */
  voted?: boolean;
}

export interface PostForm {
  id: string;
  title: string;
  eventId: string;
  basePrice: number;
  currency: string;
  items: FormItem[];
}

export interface PostComment {
  id: string;
  /**
   * The writer's account. ABSENT on an anonymous or an association comment for a reader who may not
   * see who is behind it (the server withholds it): no control derives a right from this field - the
   * server serves `canEdit` and `canDelete` per reader.
   */
  userId?: string;
  displayName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  text: string;
  parentId?: string | null;
  /**
   * The reply this one answers when that is not the thread root (replies are threaded flat under
   * the root). Absent on older comments and on a reply to the root: the "in reply to" line then
   * names the root's author.
   */
  replyToId?: string | null;
  likes: string[];
  createdAt: string;
  /** Set by the server when the text was edited; absent on a comment never touched. */
  editedAt?: string | null;
  /** Written anonymously: no name is served, and the account only to moderation and its writer. */
  anonymous?: boolean;
  /** For an anonymous comment on a PERSONAL post: whether it was written by the post's author. */
  byPostAuthor?: boolean;
  /** The association this comment speaks for, when it does (it then carries no personal name). */
  association?: { id: string; name: string; slug: string; logoUrl: string | null } | null;
  /** Whether THIS reader may edit it / delete it - served per reader, never derived from `userId`. */
  canEdit?: boolean;
  canDelete?: boolean;
  /** Encrypted media attached to this comment (GIF, screenshot, etc.). */
  media?: PostMediaRef;
  /**
   * A moderation TOMBSTONE (lead, 2026-11-04): the comment was removed by a moderator but replies it
   * may not remove still answer it, so its row stays with no text, author or media.
   */
  removedByModeration?: boolean;
  /**
   * A comment HIDDEN, never deleted (owner, 2026-11-15, decisions 5 and 17): by the post's publisher
   * (`hiddenBy: 'author'`) or after five reports (`'reports'`). Served with no text, writer or media
   * to a reader who may not restore it (a trace, like a tombstone); with the words to one who may
   * (`canRestore`), who sees the mark. Its writer reads it as any comment and is told nothing.
   */
  hidden?: boolean;
  hiddenBy?: 'author' | 'reports';
  /** Whether THIS reader may hide it (the post's publisher, on another's comment) / show it again. */
  canHide?: boolean;
  canRestore?: boolean;
}

/** The longest comment, in characters. The server copy is `COMMENT_MAX_LENGTH` in `apps/social-service/src/posts/comment-page.ts`. */
export const COMMENT_MAX_LENGTH = 2000;

/** One page of whole comment threads (a head and all its replies), as `GET /posts/:id/comments` serves it. */
export interface CommentPage {
  comments: PostComment[];
  /** Pass back as `cursor` for the next page; `null` when the page was empty. */
  nextCursor: number | null;
  hasMore: boolean;
}

export interface FetchCommentsOptions {
  cursor?: number | null;
  limit?: number;
  order?: 'recent' | 'oldest';
}

/** Query string of `fetchComments`; only the options actually given are sent. */
export function buildCommentsSearchParams(opts: FetchCommentsOptions): string {
  const params = new URLSearchParams();
  if (opts.cursor !== undefined && opts.cursor !== null) params.set('cursor', String(opts.cursor));
  if (opts.limit !== undefined) params.set('limit', String(opts.limit));
  if (opts.order) params.set('order', opts.order);
  const q = params.toString();
  return q ? `?${q}` : '';
}

/** Display payload for posts published as an association (author identity hidden). */
export interface PostAssociationAuthor {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  /** The entity's type - what decides whether its posts may be marked "Entre étudiants". */
  type?: 'association' | 'list' | 'institution';
}

/** Validated agenda event linked from a publication. */
export interface PostLinkedCalendarEvent {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string | null;
  associationSlug: string;
}

/** One request an association of the reader made for a personal post (D38b). */
export interface PersonalRepublicationRequestState {
  associationId: string;
  /** Named on the card: "Demande envoyee au nom de X". */
  associationName: string;
  /** The proposal, which the association withdraws while it is `pending`. */
  proposalId: string;
  status: 'pending' | 'refused';
}

export interface PostEntity {
  id: string;
  /**
   * The writer. On a post published under another name - an association's, or "Anonyme" - it is
   * served only to whoever moderates the post and to the writer (`PostsService.viewerSeesWriter`,
   * decision 11 of moderation-authority), and drawn as the small line under that name
   * (`revealedPostAuthor`); every other reader receives none.
   */
  authorId?: string;
  /**
   * The pencil and the bin: the post's publisher, a content moderator, or a platform admin.
   *
   * This and the two below are what the CALLING user may do with this post, one field per control,
   * answered by the server. None of them can be derived here: `authorId` is withheld from an
   * association post's readers (its moderators and its writer aside), and the post belongs to the
   * association rather than to its writer anyway - a client comparing ids finds no owner for the
   * very posts an association's officers manage, and nothing in a post says whether its reader
   * moderates the feed.
   */
  canManage?: boolean;
  /**
   * The pencil alone: the post's AUTHOR (its publisher). Nobody else changes a post's text - not a
   * moderator, not the platform admin (owner, 2026-11-02) - so it can be false where `canManage`
   * (the bin) is true. Absent from an older server: `canManage` decides both, as it did.
   */
  canEdit?: boolean;
  /**
   * The pin (WP-PIN): a promotion PER SPACE - true when `pinSpaces` is not empty, i.e. the reader
   * governs a space where the post is visible (the platform admin, or `MODERATE` in its BDE).
   */
  canPin?: boolean;
  /** WP-PIN: the spaces the pin menu lists for this reader, each with the pin's state there. */
  pinSpaces?: PinSpace[];
  /** The flag: a logged-in reader who is not the post's own publisher and may act on it. */
  canReport?: boolean;
  /**
   * The reader may react to and comment on the post. False only for a platform admin shown it by the
   * moderation read outside their own audience (2026-11-14): no reaction or comment control is drawn.
   * Absent is true (an older server).
   */
  canParticipate?: boolean;
  /**
   * Moderation hid this post and its own writer (or the association's holder) is reading it: the page
   * draws a banner and no control (decision 14, read-only). Absent on every other post.
   */
  hiddenReadOnly?: boolean;
  /** Clears `anonymous`, revealing the author again: a moderator of this post or a platform admin. */
  canUnmaskAnonymous?: boolean;
  /**
   * "Republier" (D38): an association post, and the reader may publish as another association that
   * has not republished it yet. Which one is chosen in `RepublishDialog`; the server checks it again.
   */
  canRepublish?: boolean;
  /**
   * The poll may be voted: false for a reader who sees the post only through a read grant, and for a
   * MUTED account (the mute refuses a vote; moderation-authority, decision 9).
   */
  canVote?: boolean;
  /**
   * A comment of this post may be liked by the reader: false for a muted account (and a post the
   * reader may not act on), so the heart is drawn disabled instead of refused after a tap. Absent is
   * true (an older server).
   */
  canLikeComments?: boolean;
  /**
   * The comments (button, count, thread) and the lists of people (who reacted, who voted what) are
   * shown. False only for a named reader whose ONLY door is a read grant with "voit les
   * commentaires" off (owner, 2026-11-04): the post then carries no `comments`/`commentCount`, its
   * `reactions` hold the reader's own only, `otherReactionCounts` the rest as a tally, and its polls
   * are tallies. Absent is true (an older server).
   */
  canSeeComments?: boolean;
  /** With `canSeeComments: false`: everybody else's reactions, counted by type - never an id. */
  otherReactionCounts?: Record<string, number>;
  /** "Proposer a une association": the reader publishes in this post's association's name. */
  canProposeRepublication?: boolean;
  /** The republishers (ids in `republishedBy`) whose republication this reader may withdraw. */
  canUnrepublishAs?: string[];
  /**
   * "Demander a republier" (D38b): a personal post its author may be ASKED about, by
   * an association of the reader's that has not asked yet. The author decides; nothing is shown
   * before they accept.
   */
  canRequestRepublication?: boolean;
  /**
   * What the reader's associations already asked for this personal post and still stands: `pending`
   * (the card says "Demande envoyee") or `refused` (recorded, and it stands).
   */
  republicationRequests?: PersonalRepublicationRequestState[];
  /**
   * The associations that republished this post, oldest first (D38) - the card's "Republie par"
   * line. A personal post carries it too once its author accepted a request (D38b).
   */
  republishedBy?: PostAssociationAuthor[];
  /**
   * WP-F6 "Republier pour mes abonnes": the reader may repost it to their accepted followers now.
   * The server's answer (consent, blocks, anonymity, visibility); checked again on the write.
   */
  canRepost?: boolean;
  /** WP-F6: the reader reposted it - the share sheet offers to take it back. */
  repostedByMe?: boolean;
  /** WP-F6: the people the reader follows who reposted it, oldest first - "Republie par Y". */
  repostedBy?: { id: string; name: string }[];
  /**
   * WP-F6: on the reader's OWN personal post only, its repost consent - the post's override (null
   * follows the account setting) and what applies now. Absent on every other card.
   */
  repostConsent?: { override: boolean | null; effective: boolean };
  /**
   * WP-F6: beside `repostConsent`, on the reader's OWN personal post only, how many people the
   * author is shown as having reposted it - the menu's "Republie par N personnes".
   */
  repostCount?: number;
  authorDisplayName?: string | null;
  authorFirstName?: string | null;
  authorLastName?: string | null;
  /**
   * Where the READER stands with the author, as the server stated it when it served the page:
   * `accepted`, `pending` or `none`. Absent from an older server, from a post with no person
   * author and from the reader's own. Never read from a stored copy of a page (a copy kept on the device may carry it and is never read for it) - it is handed to the
   * follow ledger at the live answer (`follows/servedFollows.ts`).
   */
  authorFollow?: 'accepted' | 'pending' | 'none';
  markdown: string;
  mentions: string[];
  links: Array<{ url: string }>;
  media: PostMediaRef[];
  /** @deprecated Use `media` instead. Kept for backward compatibility. */
  images: PostMediaRef[];
  polls: Poll[];
  forms?: PostForm[];
  attachedFormId?: string;
  associationId?: string;
  /** Present for association posts; use instead of author fields. */
  association?: PostAssociationAuthor;
  /**
   * Fixed at creation, mutually exclusive with `association`. Strips `authorId` (and the name
   * fields above) from every reader except its moderators and its own author - see
   * `canUnmaskAnonymous`. Always present regardless of viewer, so the client can render the
   * generic icon even when it never received an `authorId` to draw a real avatar from.
   */
  anonymous?: boolean;
  /**
   * "Entre étudiants" (owner, 2026-11-04): read only by students and the publishing association's
   * members, whatever the path. Served to every reader, so the card says so to all of them.
   */
  studentsOnly?: boolean;
  /**
   * The reach an institution chose for this post (owner, 2026-11-10): its spaces and its public.
   * Null on every other post, and on an institution post published before the reach existed.
   * Served to every reader, so the card says so to all of them.
   */
  reach?: InstitutionReach | null;
  linkedCalendarEventId?: string | null;
  linkedCalendarEvent?: PostLinkedCalendarEvent | null;
  reactions?: Record<string, string>; // userId -> reactionType
  comments?: PostComment[];
  /**
   * The post's comments in all, as the server counted them for this reader (blocked authors left
   * out). A list row carries only the newest twenty in `comments`, so the number shown is this one
   * (`posts/commentChange.ts`, `commentCountOf`); absent from a server older than the field.
   */
  commentCount?: number | null;
  /** WP-PIN: shown pinned in one of THIS READER's spaces (their own, or a read grant's cell). */
  pinned?: boolean;
  scheduledAt?: string | null;
  createdAt: string;
  /** When the post became visible: `scheduledAt` for a scheduled post, `createdAt` otherwise. The ONE time the feed orders by and the card shows. */
  publishedAt: string;
  updatedAt: string;
  /**
   * `'reel'` for a CanaReel - one vertical video that the server deletes, row and blob, at
   * `expiresAt` (C6). Absent on a server older than reels, which is a post.
   */
  kind?: StoredPostKind;
  /**
   * The live a `'replay'` shows (docs/wiki/live-replays.md); `null` on every other kind. A replay
   * carries no media: its segments come from `GET /api/lives/:id/replay`, keyed by this id.
   */
  liveId?: string | null;
  /** A reel's length as its author declared it (C4); `null` on a post. */
  durationMs?: number | null;
  /** When the server deletes a reel (`createdAt` + 30 days, set once); `null` on a post. */
  expiresAt?: string | null;
  /**
   * A REPLAY'S COVER: its live's last preview image, the one the live's card showed - opened with
   * `posterKey` (it opens that image and nothing else). Served on a `'replay'` row only, and null
   * when the live stored none.
   */
  poster?: { name: string; ageMs: number } | null;
  /** The key of `poster`; null whenever `poster` is. */
  posterKey?: string | null;
  /**
   * The server's clock when it served a `'replay'` row (the database's, the one that wrote
   * `expiresAt`): the time left is computed from the two, never from the phone's clock.
   */
  serverNow?: string;
  /**
   * A RANKED LIST's row only (Pour toi, the ranked CanaReels list, `rankedFeeds.ts`): the snapshot it
   * was served from, as the server spelled it - sent back as `asOf` for the next page.
   */
  feedAsOf?: string;
  /** A ranked list's row only: its place in the whole list; the next page starts after the last. */
  feedPosition?: number;
  /**
   * A ranked list's TAIL row only: the keyset of its place below the ranked window, sent back as
   * `cursor` when it is the last row served (`rankedFeeds.ts`).
   */
  feedCursor?: string;
  /** Pour toi only: a suggested post (engagement WP-7), drawn with the "Suggestion" badge. */
  feedSuggested?: boolean;
}

/** What a feed row is. A reel is a post of kind `'reel'`: same feed, comments, reactions, reports. */
export type PostKind = 'post' | 'reel';

/**
 * Every kind a served row can be: the two a client publishes, and `'replay'` - a finished live kept
 * three days (docs/wiki/live-replays.md), which only the server creates and which comes ONLY to a
 * client that asked for it (`withReplays`).
 */
export type StoredPostKind = PostKind | 'replay';

/** Whether a row is a CanaReel. */
export function isReel(post: Pick<PostEntity, 'kind'>): boolean {
  return post.kind === 'reel';
}

/**
 * The server's reel numbers - the ONE copy is the server's (`GET /api/posts/reel-limits`), so an
 * installed app never carries a stale cap: the camera asks before it arms its ring timer.
 */
export interface ReelLimits {
  maxDurationMs: number;
  /**
   * The longest reel sent in a conversation (60 s, D-size, `CHAT_REEL_MAX_DURATION_MS`), served since
   * 89a81ad7d5. Required: a chat reel is never filmed nor prepared without it, and never under the
   * 90 s reel cap instead (`servedChatCapMs` checks the answer at run time).
   */
  chatMaxDurationMs: number;
  /**
   * The most conversations one "Envoyer à..." press may reach (15, `CHAT_REEL_MAX_TARGETS`), served
   * since RC-14 and absent from an older server: read through `chatReelTargetCap`, which also holds
   * it to what one take may carry on this client.
   */
  chatReelMaxTargets?: number;
  /**
   * The widest frame a reel may have, `width / height` after rotation (4:5, owner 2026-11-09: every
   * VERTICAL video of 90 s or less is a CanaReel), served since that change and absent from an older
   * server - read through `reelRuleOf` (`reels/reelRule.ts`), the one classifier.
   */
  maxAspectRatio?: number;
  /**
   * The rule the server's door applies, `'vertical-or-short'` since 2026-11-14 (owner: every
   * vertical video, and every video of 90 s or less, is a CanaReel) and absent from an older server,
   * which refuses a landscape reel - read through `reelRuleOf`, the version-skew gate.
   */
  rule?: 'vertical-or-short';
  /** The longest VERTICAL reel (3 min, owner 2026-11-14), served with `rule`. */
  maxVerticalDurationMs?: number;
  retentionDays: number;
  warningWindowDays: number;
}

/**
 * The four feeds, as DATA rather than as a union spelled out at each call site: `associations`,
 * `foryou` ("Pour toi", ranked - it replaced "Suivis", `followed`, in 1.6.9), `all` ("Campus", "Mon
 * espace" until 1.6.9) and the promo/formation browse `custom`.
 *
 * It was a bare union type, and the list therefore existed twice: once here and once as a literal
 * array in `routes/posts/+page.ts`, which validated the `?feed=` parameter against it. A type
 * cannot be iterated, so a fifth feed would have compiled everywhere and been silently rejected
 * by the URL parser. It also now has a THIRD reader - the persisted preference, which is a string
 * off `localStorage` and therefore untrusted in exactly the same way a query parameter is.
 */
export const POST_FEEDS = ['all', 'foryou', 'custom', 'associations'] as const;

/** Which feed the posts page is showing. */
export type PostFeed = (typeof POST_FEEDS)[number];

/**
 * The feed a reader who has never chosen one gets.
 *
 * Association posts, because that is the half of the feed nobody can miss without missing an
 * event; the other three are refinements of it.
 */
export const DEFAULT_POST_FEED: PostFeed = 'associations';

/**
 * Narrows an untrusted string to a feed, or null when it names none.
 *
 * NULL RATHER THAN THE DEFAULT, so a caller can tell "not stated" from "stated as the default" -
 * the posts page has two sources to try in order and needs to fall through the first.
 */
export function parsePostFeed(value: string | null | undefined): PostFeed | null {
  // "Suivis" became "Pour toi" (owner, 2026-11-10): a tab remembered, or a link written, before 1.6.9
  // names the tab that took its place.
  if (value === RETIRED_FOLLOWED_FEED) return 'foryou';
  return POST_FEEDS.includes(value as PostFeed) ? (value as PostFeed) : null;
}

/** The id of the "Suivis" tab Pour toi replaced - still a server feed, for the installed clients. */
const RETIRED_FOLLOWED_FEED = 'followed';

export interface ListPostsOptions {
  limit?: number;
  offset?: number;
  /** A tab, or `reels` - the CanaReels viewer's list (`reels/allReels.ts`). */
  feed?: PostFeed | 'reels';
  /** With `feed: 'reels'`: ranked like Pour toi rather than newest first (owner, 2026-11-10). */
  ranked?: boolean;
  /** A ranked list's later page: the snapshot its first page served (`rankedFeeds.ts`). */
  asOf?: string;
  /** A ranked list's later tail page: the `feedCursor` of the last tail row served. */
  cursor?: string;
  /**
   * Whether the estate serves the ranked lists (`serverRankedFeeds`); left undefined, `listPosts`
   * reads it. Without them Pour toi is asked as the chronological `followed` and the CanaReels list
   * in its older shape, with neither `ranked` nor `asOf` - an older server refuses `foryou` `400`
   * (docs/wiki/legacy-compatibility.md, "a feed client newer than its server").
   */
  rankedFeeds?: boolean;
  promo?: number;
  formation?: string;
  /** Only reels, or only posts; absent means both, which is what the feed asks (C7). */
  kind?: PostKind;
  /**
   * With `kind: 'reel'`: the full-screen posts come too - one, or two to ten (a carousel), pictures
   * and videos only, a link in the text allowed (`reels/fullScreenPost.ts`). ONE switch since
   * 2026-11-11: every estate reads it, so the older `singlePhotos`, `singleMedia` and `withLinks`
   * are no longer sent (docs/wiki/legacy-compatibility.md).
   */
  multiMedia?: boolean;
  /**
   * The feed and the CanaReels list carry the live replays too (`kind = 'replay'`, docs/wiki/live-replays.md).
   * Left undefined, `listPosts` sends it exactly when the server's switch reads `on`
   * (`serverLiveReplaysMode`): with the switch off the question is never asked, and an older server
   * ignores it. A list that cannot draw a replay (search, a profile) passes `false`.
   */
  withReplays?: boolean;
}

/**
 * The future-scheduled posts the caller may EDIT - their own and an association's they speak for -
 * as whole feed cards, soonest first. The strip at the top of `/posts` draws them until they are due
 * (docs/wiki/frontend/modules/posts.md, "Scheduled posts"). Replaces `GET /api/posts/my-scheduled`
 * (docs/wiki/legacy-compatibility.md).
 */
export async function getScheduledPostsToEdit(): Promise<PostEntity[]> {
  return request<PostEntity[]>('/api/posts/scheduled-to-edit');
}

export interface CreatePostPayload {
  markdown: string;
  scheduledAt?: string;
  media?: PostMediaRef[];
  /** @deprecated Use `media` instead. */
  images?: PostMediaRef[];
  polls?: PollPayload[];
  attachedFormId?: string;
  associationId?: string;
  /** Mutually exclusive with `associationId` - the server ignores this whenever both are set. */
  anonymous?: boolean;
  /** "Entre étudiants" - offered on an association's or a list's post only (`studentsOnly.ts`). */
  studentsOnly?: boolean;
  /** The reach of an institution's post - REQUIRED there, refused anywhere else (`institutionReach.ts`). */
  reach?: InstitutionReach;
  linkedCalendarEventId?: string;
  /** `'reel'` publishes a CanaReel: exactly one video, no poll, form, event or schedule. */
  kind?: PostKind;
  /** A reel's length in ms, within `isReelVideo`'s cap for its frame; required on a reel, absent otherwise. */
  durationMs?: number;
}

/** Payload for PATCH /api/posts/:id. All fields except markdown are optional. */
export interface UpdatePostPayload {
  markdown: string;
  media?: PostMediaRef[];
  /** @deprecated Use `media` instead. */
  images?: PostMediaRef[];
  polls?: PollPayload[];
  attachedFormId?: string | null;
  linkedCalendarEventId?: string | null;
  scheduledAt?: string | null;
  /** "Entre étudiants", changed after publication; absent leaves it as stored. */
  studentsOnly?: boolean;
  /** An institution post's reach, changed after publication; absent leaves it as stored. */
  reach?: InstitutionReach;
  /**
   * The id a QUEUED edit is sent under (the queue's record id): the server claims it, so a resend of
   * an applied edit is answered from the post, and a Delete of the queued edit learns whether it
   * landed (`withdrawEdit`). Absent for a direct edit.
   */
  editId?: string;
  /** What a queued edit was written FROM: a post no longer that is refused `POST_EDIT_STALE` (409). */
  base?: { markdown: string; mediaIds: string[] };
}

/**
 * One call to social-service, refused as an `ApiRefusalError` carrying the status AND the server's
 * `code` (`refusalFromResponse`, the one reader). Exported as `socialRequest` for the generic
 * proposals (`$lib/proposals/api`) and the follows (`$lib/follows/api`), which live in the same
 * service and need the same refusal type rather than a second copy of this function.
 *
 * The code used to be dropped here (`null`, whatever the body said), so a screen mapping a social
 * refusal by its code - `PROPOSAL_SENDER_GONE`, `FOLLOW_BLOCKED` - could never see it.
 */
async function request<T>(
  path: string,
  init: RequestInit = {},
  opts: { strictOrigin?: boolean } = {}
): Promise<T> {
  const res = await apiFetch(`${socialUrl()}${path}`, init as any);

  if (!res.ok) {
    // A typed refusal: a screen reads the status and the code, never this sentence.
    throw await refusalFromResponse(res, `post-service ${path.split('?')[0]}`, opts);
  }
  // A 2xx that is not JSON is not the app's answer - a captive portal's page, an edge's: typed here,
  // at the throw, as the edge's, rather than left to the SyntaxError of `json()`.
  if (responseOrigin(res) === 'edge') {
    throw new ApiRefusalError(
      res.status,
      null,
      `post-service ${path.split('?')[0]} answered ${res.status} without JSON (edge)`,
      { origin: 'edge' }
    );
  }
  return (await res.json()) as T;
}

export { request as socialRequest };

/** The query string of a list read (exported for its test). */
export function buildListPostsSearchParams(options: ListPostsOptions): string {
  const p = new URLSearchParams();
  if (options.limit != null) p.set('limit', String(options.limit));
  if (options.offset != null) p.set('offset', String(options.offset));
  const feed = wireFeed(options);
  if (feed && feed !== 'all') p.set('feed', feed);
  if (options.rankedFeeds && feed === 'reels' && options.ranked) p.set('ranked', 'true');
  if (options.rankedFeeds && options.asOf) p.set('asOf', options.asOf);
  if (options.rankedFeeds && options.asOf && options.cursor) p.set('cursor', options.cursor);
  if (options.promo != null && !Number.isNaN(options.promo)) p.set('promo', String(options.promo));
  if (options.formation?.trim()) p.set('formation', options.formation.trim());
  if (options.kind) p.set('kind', options.kind);
  if (options.withReplays) p.set('withReplays', 'true');
  if (options.multiMedia) p.set('multiMedia', 'true');
  const s = p.toString();
  return s ? `?${s}` : '';
}

/**
 * The feed a list read names on the wire. Without the ranked lists (`rankedFeeds`), Pour toi is the
 * chronological `followed` it replaced, and the CanaReels list the `all` + `kind=reel` shape every
 * server reads as `reels` (`resolveListFeed`).
 */
function wireFeed(options: ListPostsOptions): string | undefined {
  if (options.rankedFeeds) return options.feed;
  if (options.feed === 'foryou') return RETIRED_FOLLOWED_FEED;
  if (options.feed === 'reels') return 'all';
  return options.feed;
}

/**
 * The post search: the words, and/or a person and an association (owner, 2026-11-19). The server
 * narrows what the reader may already see; a filter never widens it.
 */
export async function searchPosts(
  criteria: PostSearchCriteria,
  opts: { limit?: number; offset?: number } = {}
): Promise<PostEntity[]> {
  return readPosts<PostEntity[]>(`/api/posts/search?${searchQueryString(criteria, opts)}`);
}

/** One comment the comment search found: it names no writer (the server never says who). */
export interface CommentSearchHit {
  postId: string;
  commentId: string;
  text: string;
  createdAt: string | null;
}

/**
 * The comment search (`GET /api/posts/search/comments`): the comments whose text holds the words,
 * under the audience of the post each sits under - the server never answers a comment of a post the
 * reader cannot see.
 */
export async function searchComments(
  q: string,
  opts: { limit?: number; offset?: number } = {}
): Promise<CommentSearchHit[]> {
  const p = new URLSearchParams({ q: q.trim() });
  if (opts.limit != null) p.set('limit', String(opts.limit));
  if (opts.offset != null) p.set('offset', String(opts.offset));
  return request<CommentSearchHit[]>(`/api/posts/search/comments?${p.toString()}`);
}

/**
 * Whether a read of posts asks for live replays: the server switch reads `on`, AFTER the version check
 * has settled or ITS FIRST ATTEMPT has. `serverLiveReplaysMode()` answers `off` until `/api/version`
 * has answered, so a COLD page load (the first read leaves before the answer) asked without
 * `withReplays` and omitted a person's replay posts until an in-app navigation re-read them. The
 * wait is on the FACT, never on a clock, and never on the whole retry ladder (~26 s with the server
 * unanswered, a captive portal for one): a first attempt that failed leaves the switch `off`, and
 * the read goes WITHOUT replays; the next read, once the verdict has settled, asks again.
 */
async function liveReplaysWanted(): Promise<boolean> {
  if (!isVersionVerdictSettled()) {
    Log.d(
      'POSTS',
      'the live-replays switch is not known yet - the version check first attempt is awaited'
    );
    await awaitVersionFirstAttempt();
    if (!isVersionVerdictSettled() && serverLiveReplaysMode() !== 'on') {
      Log.d('POSTS', 'the version check is still retrying - this read goes without replays');
    }
  }
  return serverLiveReplaysMode() === 'on';
}

/**
 * One page of a publisher's posts, for its profile (`GET /api/posts/published-by`, `publishedBy.ts`):
 * the rows are stamped like every read of posts, and `nextCursor` is null on the last page.
 */
export async function listPublishedBy(
  publisher: ProfilePublisher,
  cursor: string | null,
  limit?: number
): Promise<{ posts: PostEntity[]; nextCursor: string | null }> {
  // The switch is awaited BEFORE the point is issued: the stamp must be the read's, not the wait's.
  const q = publishedByQuery(publisher, {
    cursor,
    limit,
    withReplays: await liveReplaysWanted(),
  });
  const issuedAt = nextPostSequence();
  const page = await request<{ posts: PostEntity[]; nextCursor: string | null }>(
    `/api/posts/published-by?${q}`
  );
  stampServed(page.posts, issuedAt);
  return page;
}

/**
 * A read of posts, its rows stamped with the point it was ISSUED at (`stampServed`): a card compares
 * that point with its own writes to know which of the two is newer (`PostCardLedger`).
 */
async function readPosts<T extends PostEntity | PostEntity[]>(path: string): Promise<T> {
  const issuedAt = nextPostSequence();
  const rows = await request<T>(path);
  stampServed(rows, issuedAt);
  return rows;
}

export async function getPost(postId: string): Promise<PostEntity> {
  // A replay opened by its link (a notification, a share) is served only to a client that says it can draw one.
  const q = (await liveReplaysWanted()) ? '?withReplays=true' : '';
  return readPosts<PostEntity>(`/api/posts/${postId}${q}`);
}

/**
 * MIRRORS `POSTS_BY_IDS_MAX` in social-service's `dto/post.dto.ts`: the most posts one
 * `POST /api/posts/by-ids` may ask for. A request over it is refused whole.
 */
export const POSTS_BY_IDS_MAX = 50;

/** One id's answer in a batch read: the post, or the status the single read would have refused with. */
export type PostByIdResult = { post: PostEntity } | { status: number };

/** A server older than `POST /api/posts/by-ids` answered 404 once: remembered for the session. */
let postsByIdsRouteMissing = false;

/** Forgets that the batch route was missing (tests). */
export function resetPostsByIdsRouteMemory(): void {
  postsByIdsRouteMissing = false;
}

/**
 * Reads MANY posts in ONE `POST /api/posts/by-ids` (previews of shared posts and campus trends: one
 * `GET /api/posts/:id` each is one distinct address each, which the host's crawl protection counts).
 * Each id is answered as the single read would: `{ post }`, or `{ status }` for a post this reader
 * may not see (a verdict, not a failure of the batch).
 *
 * Returns `null` when the server predates the route (404, warned once, remembered for the session):
 * the caller reads each post on its own, as every older client always did. Any other failure
 * (transport, 5xx) THROWS, and the caller treats it as a failed read - never one read per post into
 * a server that is failing.
 */
export async function getPostsByIds(ids: string[]): Promise<Record<string, PostByIdResult> | null> {
  if (postsByIdsRouteMissing) return null;
  const unique = [...new Set(ids)];
  Log.d('POSTS', `reading ${unique.length} posts in one request`);
  const withReplays = await liveReplaysWanted();
  const out: Record<string, PostByIdResult> = {};
  for (let i = 0; i < unique.length; i += POSTS_BY_IDS_MAX) {
    const chunk = unique.slice(i, i + POSTS_BY_IDS_MAX);
    const issuedAt = nextPostSequence();
    let page: { results?: Record<string, PostByIdResult> };
    try {
      page = await request<{ results?: Record<string, PostByIdResult> }>('/api/posts/by-ids', {
        method: 'POST',
        body: JSON.stringify(withReplays ? { ids: chunk, withReplays } : { ids: chunk }),
      });
    } catch (error) {
      if (error instanceof ApiRefusalError && error.status === 404) {
        postsByIdsRouteMissing = true;
        console.error(
          '[POSTS] posts by ids answered 404 - this server predates the route; each post is read on its own for this session'
        );
        return null;
      }
      throw error;
    }
    for (const [id, answer] of Object.entries(page.results ?? {})) {
      if (!chunk.includes(id)) continue;
      if ('post' in answer) stampServed(answer.post, issuedAt);
      out[id] = answer;
    }
  }
  return out;
}

export async function updatePost(postId: string, payload: UpdatePostPayload): Promise<PostEntity> {
  return request<PostEntity>(`/api/posts/${postId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

/**
 * Deletes a post. `why` is a MODERATOR's optional reason (decision 14): the server journals it only
 * for a moderator's delete, never for the publisher's own.
 */
export async function deletePost(
  postId: string,
  why?: ModerationActReason
): Promise<{ ok: boolean }> {
  // `strictOrigin`: the moderation page takes a 404 here as "already gone", so WHO answered is read
  // from the body too - a proxy or firewall page never counts as the post being gone.
  return request<{ ok: boolean }>(
    `/api/posts/${postId}`,
    { method: 'DELETE', body: actReasonBody(why) },
    { strictOrigin: true }
  );
}

/**
 * Takes back a post the publish queue may have created (`POST /api/posts/:id/withdraw`): the id is
 * retired on the server, so a create still on its way is refused, and the post is deleted if it
 * landed. `mediaIds` are the post's uploaded media: social-service deletes the ones no live row
 * cites, under this caller as their uploader. `deleted` says whether a row was there.
 */
export async function withdrawPost(
  postId: string,
  mediaIds: string[]
): Promise<{ ok: boolean; deleted: boolean }> {
  return request<{ ok: boolean; deleted: boolean }>(`/api/posts/${postId}/withdraw`, {
    method: 'POST',
    body: JSON.stringify({ mediaIds }),
  });
}

/**
 * Takes back an edit the publish queue may have sent (`POST /api/posts/:id/edits/:editId/withdraw`).
 * The server waits for a `PATCH` of the same id in flight, then says whether the edit LANDED:
 * `landed: true` (with the post as the server holds it) means nothing was undone; `false` means it
 * can no longer land, and the media it uploaded that no live row cites are deleted. `404` on an
 * estate without `queuedWrites`.
 */
export async function withdrawEdit(
  postId: string,
  editId: string,
  mediaIds: string[]
): Promise<{ ok: boolean; landed: boolean; post: PostEntity | null }> {
  return request<{ ok: boolean; landed: boolean; post: PostEntity | null }>(
    `/api/posts/${postId}/edits/${editId}/withdraw`,
    { method: 'POST', body: JSON.stringify({ mediaIds }) }
  );
}

/** @param limitOrOptions Pass a number for backward compatibility (`limit` only) or query options. */
/**
 * Whether to ask a list in its ranked shape, from the estate's ANSWER, never from its absence.
 *
 * The capability lives in `sessionStorage`, so on every cold start it is UNKNOWN (`null`) until the
 * root layout's `GET /api/version` answers - and the feed's first page is asked before that. Read
 * as "no", it sent Pour toi as the old `followed` list (associations included) to a server that
 * serves `foryou`, and that answer was drawn and stored as Pour toi (alpha.6 on both phones,
 * 2026-11-10). So a RANKED list with the capability unknown waits for the version check (the
 * same request the layout issued: `refreshAppVersionCheck` dedupes it) and decides on its answer.
 * THE CHECK MAY END WITH NO ANSWER (its whole retry ladder failed, nothing cached): the capability
 * is then still unknown, and unknown is NOT "no" - Pour toi is asked as `foryou` anyway. An older
 * estate refuses it (400), which the feed shows as an error, never as another list's rows; only an
 * explicit `rankedFeeds: false` falls back to `followed`. The wait is the check's own ladder: the
 * API holds no shorter bound that shares the layout's request, and a timer here would be a
 * clock-based fallback.
 * Every other list, and a known capability, decides at once.
 */
async function rankedFeedsKnown(opts: ListPostsOptions): Promise<boolean> {
  if (opts.feed !== 'foryou' && !opts.ranked) return serverRankedFeeds() === true;
  if (serverRankedFeeds() === null) {
    Log.d('POSTS', `${opts.feed}: the estate's ranked lists are not known yet - asked first`);
    await refreshAppVersionCheck();
    if (serverRankedFeeds() === null) {
      Log.w(
        'POSTS',
        `${opts.feed}: the check left the estate unknown - asked ranked, not as followed`
      );
      return true;
    }
  }
  return serverRankedFeeds() === true;
}

export async function listPosts(
  limitOrOptions: number | ListPostsOptions = 30
): Promise<PostEntity[]> {
  // The reader the page is asked FOR, taken before anything is awaited: an answer landing after an
  // account switch states another reader's follows (`follows/servedFollows.ts`).
  const reader = signedInUserId();
  const opts: ListPostsOptions =
    typeof limitOrOptions === 'number' ? { limit: limitOrOptions } : limitOrOptions;
  const withReplays = opts.withReplays ?? (await liveReplaysWanted());
  const rankedFeeds = opts.rankedFeeds ?? (await rankedFeedsKnown(opts));
  if (!rankedFeeds && (opts.feed === 'foryou' || opts.ranked)) {
    Log.d('POSTS', `this estate serves no ranked list - ${opts.feed} asked in its older shape`);
  }
  const q = buildListPostsSearchParams({ ...opts, withReplays, rankedFeeds });
  const rows = await readPosts<PostEntity[]>(`/api/posts${q}`);
  noteServedFollows(rows, reader);
  return rows;
}

/**
 * Whether the signed-in reader may use the feed at all - the very SQL `FeedAudienceGuard` refuses
 * with (WP6b). Read through `$lib/posts/feedAudience`, never directly.
 */
export async function fetchFeedAudience(): Promise<{ inAudience: boolean }> {
  return request<{ inAudience: boolean }>('/api/posts/audience');
}

/** The server's reel numbers (`ReelLimits`). */
export async function getReelLimits(): Promise<ReelLimits> {
  return request<ReelLimits>('/api/posts/reel-limits');
}

/**
 * The spaces institution `associationId` may target with a post: those of its own audience, sorted
 * campus then formation. 403 when the caller may not post as it; 400
 * `institution_reach_not_offered` when it is not an institution.
 */
export async function getInstitutionReachOptions(
  associationId: string
): Promise<{ spaces: ReachSpace[] }> {
  return request<{ spaces: ReachSpace[] }>(
    `/api/posts/reach-options/${encodeURIComponent(associationId)}`
  );
}

export async function createPost(payload: CreatePostPayload): Promise<PostEntity> {
  return request<PostEntity>('/api/posts', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function votePoll(
  postId: string,
  pollId: string,
  payload: { optionIds: string[] }
): Promise<PostEntity> {
  return request<PostEntity>(`/api/posts/${postId}/polls/${pollId}/vote`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function addReaction(
  postId: string,
  reactionType: string
): Promise<{
  ok: boolean;
  reactions: Record<string, string>;
  otherReactionCounts?: Record<string, number>;
}> {
  return request(`/api/posts/${postId}/reactions`, {
    method: 'POST',
    body: JSON.stringify({ reactionType }),
  });
}

export async function removeReaction(postId: string): Promise<{
  ok: boolean;
  reactions: Record<string, string>;
  otherReactionCounts?: Record<string, number>;
}> {
  return request(`/api/posts/${postId}/reactions`, { method: 'DELETE' });
}

export async function addComment(
  postId: string,
  payload: {
    /**
     * The comment's id, minted on the device by the publish queue: the server stores the comment
     * under it, so a resend of one whose answer was lost is the same comment (`comment-client-id.ts`).
     */
    id?: string;
    text: string;
    parentId?: string;
    /** The reply answered, inside the thread `parentId` heads; omitted when it is the root. */
    replyToId?: string;
    media?: PostImageRef;
    /** Comment AS this association (needs `POST_AS_ASSO` there; the server checks). */
    associationId?: string;
    /** Comment anonymously (any member may; exclusive with `associationId`). */
    anonymous?: boolean;
  }
): Promise<{ ok: boolean; comment: PostComment }> {
  return request(`/api/posts/${postId}/comments`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Takes back a comment the publish queue may have sent (`POST /api/posts/:id/comments/:cid/withdraw`):
 * the id is retired (a send still on its way is refused `410`), the comment deleted if it landed,
 * and the uploaded media no live row cites deleted. `404` on an estate without `queuedWrites`. A
 * `410` answer means moderation already removed the comment: nothing is left to take back, which is
 * what the member asked for, so it reads as `deleted: false`.
 */
export async function withdrawComment(
  postId: string,
  commentId: string,
  mediaIds: string[]
): Promise<{ ok: boolean; deleted: boolean }> {
  try {
    return await request<{ ok: boolean; deleted: boolean }>(
      `/api/posts/${postId}/comments/${commentId}/withdraw`,
      { method: 'POST', body: JSON.stringify({ mediaIds }) }
    );
  } catch (error) {
    if (error instanceof ApiRefusalError && error.status === 410) {
      return { ok: true, deleted: false };
    }
    throw error;
  }
}

/** One page of a post's comments, as whole threads - see `CommentPage`. */
export async function fetchComments(
  postId: string,
  opts: FetchCommentsOptions = {}
): Promise<CommentPage> {
  return request<CommentPage>(`/api/posts/${postId}/comments${buildCommentsSearchParams(opts)}`);
}

/**
 * Sets (or, without `liked`, TOGGLES) the reader's heart on a comment. `liked` is the state wanted:
 * the owed write names it so a replay lands on the same state. A server older than the field toggles.
 */
export async function likeComment(
  postId: string,
  commentId: string,
  liked?: boolean
): Promise<{ ok: boolean; comment: PostComment }> {
  return request(`/api/posts/${postId}/comments/${commentId}/like`, {
    method: 'POST',
    ...(liked === undefined ? {} : { body: JSON.stringify({ liked }) }),
  });
}

export async function editComment(
  postId: string,
  commentId: string,
  text: string
): Promise<{ ok: boolean; comment: PostComment }> {
  return request(`/api/posts/${postId}/comments/${commentId}`, {
    method: 'PATCH',
    body: JSON.stringify({ text }),
  });
}

/**
 * Hides a comment under a post the reader publishes: never a delete, and its writer is not told.
 * A refusal is the typed 403 `COMMENT_HIDE_FORBIDDEN`.
 */
export async function hideComment(
  postId: string,
  commentId: string
): Promise<{ ok: boolean; comment: PostComment }> {
  return request(`/api/posts/${postId}/comments/${commentId}/hide`, { method: 'POST' });
}

/** Shows a hidden comment again: the post's publisher, or a moderator of the comment. */
export async function restoreComment(
  postId: string,
  commentId: string
): Promise<{ ok: boolean; comment: PostComment }> {
  return request(`/api/posts/${postId}/comments/${commentId}/restore`, { method: 'POST' });
}

/** The server's answer to a comment's delete: what it dropped, and what it kept as a tombstone. */
export interface CommentDeleteAnswer {
  ok: boolean;
  /**
   * Every row the delete took: the comment and its descendants the deleter may remove. Absent from
   * a server older than the moderation tombstone (it answered `{ ok: true }` alone), which the thread
   * reads as version skew (`postCommentThread.remove`).
   */
  removedIds?: string[];
  /**
   * The rows kept as moderation tombstones (`removedByModeration`), served as this reader sees them:
   * a moderator's delete met a reply it does not moderate, which stays in its context. Absent when none.
   */
  tombstones?: PostComment[];
  /**
   * How many COUNTED comments left the thread: the live rows removed plus the rows turned into
   * tombstones (a tombstone is not counted, a pruned one already was not). Absent from an older server.
   */
  countedOut?: number;
}

/**
 * Deletes a comment. `seenReplyIds` is sent by a REPLAYED owed delete only (never by a live one): the
 * replies its writer saw, so the server refuses `COMMENT_CHANGED` when a reply it serves them was not
 * among them. The list travels as a body, and the `owed=1` query flag marks the replay: it cannot be
 * lost with the body, and the server refuses the flag without the list (400).
 */
export async function deleteComment(
  postId: string,
  commentId: string,
  opts: { seenReplyIds?: string[] } = {}
): Promise<CommentDeleteAnswer> {
  const owed = opts.seenReplyIds === undefined ? '' : '?owed=1';
  return request(`/api/posts/${postId}/comments/${commentId}${owed}`, {
    method: 'DELETE',
    ...(opts.seenReplyIds === undefined
      ? {}
      : { body: JSON.stringify({ seenReplyIds: opts.seenReplyIds }) }),
  });
}

/**
 * A pin's state in one space (WP-PIN): `shown` (one of the 3 that space's readers see first),
 * `pending` ("en attente": kept, not shown until a shown one is unpinned), or `null` (not pinned).
 */
export type PinState = 'shown' | 'pending' | null;

/** One space where the reader may pin a post, as the server serves it on the card. */
export interface PinSpace {
  spaceId: string;
  formation: Formation;
  campus: Campus;
  state: PinState;
}

/** What a pin or unpin answers: the post's state IN THAT SPACE after the act. */
export interface PinResult {
  ok: boolean;
  pinned: boolean;
  spaceId: string;
  state: PinState;
}

/**
 * Pins the post in ONE space, for that space's readers only (WP-PIN). A refusal is typed:
 * `space_pin_limit` (the space already shows 3), read with `refusalCode`.
 */
export async function pinPost(postId: string, spaceId: string): Promise<PinResult> {
  return request(`/api/posts/${postId}/pin`, {
    method: 'PATCH',
    body: JSON.stringify({ spaceId }),
  });
}

/** Unpins the post from ONE space (WP-PIN). */
export async function unpinPost(postId: string, spaceId: string): Promise<PinResult> {
  return request(`/api/posts/${postId}/unpin`, {
    method: 'PATCH',
    body: JSON.stringify({ spaceId }),
  });
}

/** Clears the anonymous flag on a post, revealing its author again. Content moderators. */
export async function unmaskPost(postId: string): Promise<{ ok: boolean }> {
  return request(`/api/posts/${postId}/unmask`, { method: 'PATCH' });
}

/**
 * Republishes the post AS `associationId`, at once (D38): the reader publishes in that
 * association's name and already sees the post. 409 when that association already did.
 */
export async function republishPost(postId: string, associationId: string): Promise<unknown> {
  return request(`/api/posts/${postId}/republications`, {
    method: 'POST',
    body: JSON.stringify({ associationId }),
  });
}

/** Withdraws `associationId`'s own republication of the post. */
export async function unrepublishPost(
  postId: string,
  associationId: string
): Promise<{ ok: boolean }> {
  return request(`/api/posts/${postId}/republications/${associationId}`, { method: 'DELETE' });
}

/**
 * Sends the post to ANOTHER association, whose publishers accept or refuse it on its management
 * page. 409 when that association already holds a proposal for it, or already republished it.
 */
export async function proposeRepublication(
  postId: string,
  associationId: string
): Promise<unknown> {
  return request(`/api/posts/${postId}/republication-proposals`, {
    method: 'POST',
    body: JSON.stringify({ associationId }),
  });
}

/**
 * Asks the AUTHOR of a personal post to let `associationId` carry it (D38b). Nothing is visible
 * before the author accepts. A refusal carries a typed `code` (`REPOST_PERSONAL_*`), read with
 * `refusalCode`: 409 for a request that already stands or a cap reached, 403 for a block.
 */
export async function requestPersonalRepublication(
  postId: string,
  associationId: string
): Promise<unknown> {
  return request(`/api/posts/${postId}/republication-requests`, {
    method: 'POST',
    body: JSON.stringify({ associationId }),
  });
}

/**
 * WP-F6: reposts the post to the caller's ACCEPTED followers. A refusal carries a typed `code`
 * (`MEMBER_REPOST_*`), read with `refusalCode`.
 */
export async function repostToFollowers(postId: string): Promise<{ postId: string }> {
  return request(`/api/posts/${postId}/reposts`, { method: 'POST' });
}

/** WP-F6: takes the caller's own repost back. */
export async function undoRepost(postId: string): Promise<{ ok: boolean }> {
  return request(`/api/posts/${postId}/reposts`, { method: 'DELETE' });
}

/** WP-F6: the caller's account-wide consent to member reposts (ON when never set). */
export async function getRepostSettings(): Promise<{ allowReposts: boolean }> {
  return request('/api/posts/me/repost-settings');
}

/** WP-F6: sets it; turning it off removes, at once, every repost it no longer covers. */
export async function setRepostSettings(
  allowReposts: boolean
): Promise<{ allowReposts: boolean; removed: number }> {
  return request('/api/posts/me/repost-settings', {
    method: 'PUT',
    body: JSON.stringify({ allowReposts }),
  });
}

/** Engagement WP-9: whether the caller's reactions and comments are told to their followers. */
export async function getActivitySettings(): Promise<{ shareActivity: boolean }> {
  return request('/api/posts/me/activity-settings');
}

/** Engagement WP-9: sets it; turning it off stops every notice not yet sent. */
export async function setActivitySettings(
  shareActivity: boolean
): Promise<{ shareActivity: boolean }> {
  return request('/api/posts/me/activity-settings', {
    method: 'PUT',
    body: JSON.stringify({ shareActivity }),
  });
}

/** WP-F6: the author's override for one post - true, false, or null to follow the setting. */
export async function setPostRepostConsent(
  postId: string,
  allowReposts: boolean | null
): Promise<{ override: boolean | null; effective: boolean; removed: number }> {
  return request(`/api/posts/${postId}/repost-consent`, {
    method: 'PUT',
    body: JSON.stringify({ allowReposts }),
  });
}

/** A post hidden by moderation, with its pending report count. Admin only. */
export interface HiddenPost {
  id: string;
  authorId: string | null;
  /** The association that published the post, or null for a personal one. */
  associationId: string | null;
  /** Its name and logo as the database holds them (null when `associationId` is). */
  associationName?: string | null;
  associationLogoUrl?: string | null;
  markdown: string;
  createdAt: string;
  pendingReportCount: number;
  /** The server's answer to "may THIS caller mute the writer": the mute control is drawn from it alone. */
  canMuteAuthor?: boolean;
}

/** Returns all posts currently hidden by moderation. Global admin only. */
export async function listHiddenPosts(): Promise<HiddenPost[]> {
  return request<HiddenPost[]>('/api/posts/hidden');
}

/** Hides a post from public feeds (moderation), with the optional reason its author reads on the notice. */
export async function hidePost(
  postId: string,
  why?: ModerationActReason
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/posts/${postId}/hide`, {
    method: 'PATCH',
    body: actReasonBody(why),
  });
}

/** Restores a moderation-hidden post back to the public feed. Global admin only. */
export async function unhidePost(postId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/posts/${postId}/unhide`, { method: 'PATCH' });
}

export interface PostNotification {
  id: string;
  type: string;
  postId: string;
  actorId: string;
  actorName: string;
  /**
   * The association the row speaks for (an association's post, republication, or a mention in its
   * post; a proposal, a booking, a live). Its logo is the row's avatar. On an association's post or
   * republication `actorId` is served empty: the member who acted is never shown (decision 11 of
   * moderation-authority).
   */
  associationId?: string | null;
  associationLogoUrl?: string | null;
  text: string;
  /** Structured facts a client draws itself (a booking notice's place, slot and zone); null on older rows. */
  meta?: Record<string, unknown> | null;
  /**
   * The comment the row is about, for a row a comment wrote (a comment, a reply, a mention in a
   * comment, a friend's comment); null otherwise and on rows written before migration 132.
   */
  commentId?: string | null;
  read: boolean;
  createdAt: string;
}

/**
 * The reader's bell. The read NAMES THIS BUILD (`X-Canari-Client-Version`): the server serves only
 * the types this build draws, so a type added after it never reaches it as an unknown row
 * (social-service `notification-client-floor.ts`, owner 2026-11-10).
 */
export async function getPostNotifications(limit = 30): Promise<PostNotification[]> {
  return request<PostNotification[]>(`/api/posts/notifications?limit=${limit}`, {
    headers: withClientVersionHeader(),
  });
}

export async function markPostNotificationsRead(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/posts/notifications/read-all', { method: 'POST' });
}

/**
 * Marks the named notification rows as read (the reader's own only; the server ignores any other id).
 * The one call every "the target was seen" event ends in, whatever the kind (`postNotifStore.seeRoute`).
 */
export async function markPostNotificationsReadByIds(ids: string[]): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/posts/notifications/read', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
}

/** Marks notifications about one post as read. */
export async function markPostNotificationsReadForPost(postId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/posts/${postId}/notifications/read`, { method: 'POST' });
}

// ── Form reminders ────────────────────────────────────────────────────────────

export async function subscribeFormReminder(formId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/forms/${encodeURIComponent(formId)}/remind`, {
    method: 'POST',
  });
}

export async function unsubscribeFormReminder(formId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/forms/${encodeURIComponent(formId)}/remind`, {
    method: 'DELETE',
  });
}

export async function checkFormReminder(formId: string): Promise<{ subscribed: boolean }> {
  return request<{ subscribed: boolean }>(`/api/forms/${encodeURIComponent(formId)}/remind`);
}
