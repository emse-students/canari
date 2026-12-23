import { isReel, type PostEntity, type PostMediaRef } from '$lib/posts/api';
import { readPostCoalesced } from '$lib/posts/postReadBatch';
import { postAuthorName } from '$lib/posts/postAuthorName';
import { refusalStatus } from '$lib/utils/apiRefusal';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { isUuidLike } from '$lib/utils/uuidShape';
import { currentUserId } from '$lib/stores/user';
import { Log } from '$lib/utils/Log';

/**
 * WHAT THE SHARED-POST BUBBLE DRAWS (`SharedPostCard`): the Instagram-style card of a post or a
 * CanaReel whose link was sent into a conversation or a channel. The message itself stays a bare
 * link, so an older app keeps drawing its generic card; this card is how a NEW app reads the same
 * link. The post is read with the RECIPIENT's session (`getPost`), so a post that reader may not
 * see - deleted, an expired reel, hidden by moderation, from a blocked author, or "Entre etudiants"
 * for a staff recipient - comes back refused and the card draws {@link SharedPostPreview}
 * `unavailable`, never a thumbnail and never any of its text. A post OUTSIDE the recipient's audience
 * is NOT refused: since 2026-12-23 a post opens by its link to any signed-in account its public admits
 * (docs/wiki/decisions/2026-12-23/posts-open-by-link.md), so the card draws it like any other.
 */

/** The longest caption source kept: the card clamps it to a few lines, this only bounds the string. */
export const SHARED_POST_CAPTION_MAX = 600;

/**
 * The caption's MARKDOWN SOURCE, bounded: the card renders it with the feed's own renderer
 * (`PostMarkdown`), so the hashtags, mentions, links and line breaks of the post survive. A cut
 * that lands inside a `@[uuid]` mention token drops the torn token rather than draw its debris.
 */
export function sharedPostCaptionSource(markdown: string | null | undefined): string {
  // A picture written in the caption is its alt text here: the card is drawn in every chat that
  // shows the post, so a remote `![](https://...)` would be fetched by each reader (a tracking
  // pixel, charter principle 3). The post's own media are the only pictures a card loads.
  const source = (markdown ?? '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/!\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .trim();
  if (source.length <= SHARED_POST_CAPTION_MAX) return source;
  return (
    source
      .slice(0, SHARED_POST_CAPTION_MAX)
      .replace(/@\[[^\]]*$/, '')
      // A cut between the two halves of a surrogate pair leaves a lone one: a replacement glyph.
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd()
  );
}

/** Ratios the preview may take, width over height: Instagram's feed crop, 4:5 to 16:9. */
const MIN_ASPECT = 4 / 5;
const MAX_ASPECT = 16 / 9;
/** A reel is always the tall card, whatever its file declares. */
export const SHARED_REEL_ASPECT = 9 / 16;

/** The preview of a post the reader may see. */
export interface SharedPostReady {
  state: 'ready';
  postId: string;
  /** The post, for the avatar choice (`PostAuthorAvatar`) - never rendered as a whole. */
  post: PostEntity;
  authorName: string;
  /** The post's markdown source, bounded; empty when the post has none. */
  caption: string;
  /** The first picture or video, or `null` for a text-only post (or a file / audio first). */
  media: PostMediaRef | null;
  mediaKind: 'image' | 'video' | null;
  isReel: boolean;
  /** Width over height of the preview box. */
  aspect: number;
  /** The reel the viewer opens, when this is one. */
  reelPost: PostEntity | null;
}

/** A post this reader cannot see, or that no longer exists. Carries nothing of the post. */
export interface SharedPostUnavailable {
  state: 'unavailable';
}

/**
 * The read got no answer about the post (no network, a 5xx, a session being renewed): nothing is
 * known, so the card must not SAY the post is unavailable - it stays a link to the post's page, and
 * the next mount asks again. Carries nothing of the post.
 */
export interface SharedPostFailed {
  state: 'failed';
}

export type SharedPostPreview = SharedPostReady | SharedPostUnavailable | SharedPostFailed;

/**
 * The statuses that are a VERDICT about the post for this reader: `404` (deleted, an expired reel, a block, "Entre
 * etudiants" for staff), `403` (hidden by moderation, or a feed closed to the account),
 * `410`. A `401` is NOT one: it is about the session, which a renewal or a sign-in answers, and
 * remembering it would draw every share unavailable to the same account once it signs back in.
 */
const VERDICT_STATUSES = new Set([403, 404, 410]);

/** The ratio of the preview box for a media of `width` x `height`. */
export function sharedPostAspect(
  reel: boolean,
  media: Pick<PostMediaRef, 'width' | 'height'> | null
): number {
  if (reel) return SHARED_REEL_ASPECT;
  const w = media?.width;
  const h = media?.height;
  if (!w || !h || w <= 0 || h <= 0) return 1;
  return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, w / h));
}

/** Builds the ready preview of a post the reader was served. */
export function sharedPostReady(post: PostEntity): SharedPostReady {
  const first = post.media?.[0] ?? null;
  const kind = first?.type === 'image' || first?.type === 'video' ? first.type : null;
  const media = kind ? first : null;
  const reel = isReel(post);
  return {
    state: 'ready',
    postId: post.id,
    post,
    // The post header's own resolver: the association, "Anonyme" for an anonymous post, or the
    // author's name - never the author's id as a fallback.
    authorName: postAuthorName(post),
    caption: sharedPostCaptionSource(post.markdown),
    media,
    mediaKind: kind,
    isReel: reel,
    aspect: sharedPostAspect(reel, media),
    reelPost: reel ? post : null,
  };
}

const CACHE_MAX = 80;
/**
 * Verdicts and ready previews, keyed by VIEWER and post id: a verdict is about what ONE reader may
 * see, so an account switch on the same install can never read the previous account's answer.
 * Insertion order is the eviction order; a mounted card holds its own copy, so an eviction only
 * costs the NEXT mount a request. A `failed` read is never stored.
 */
const cache = new Map<string, SharedPostReady | SharedPostUnavailable>();
/** Reads in flight, so two bubbles of one post (or a remount) share ONE request. */
const inFlight = new Map<string, Promise<SharedPostPreview>>();

/** The cache key, or `null` with no signed-in viewer: an answer nobody owns is never kept. */
function keyOf(postId: string): string | null {
  const viewer = currentUserId();
  return viewer ? `${viewer}:${postId}` : null;
}

/** The preview already read for `postId` by this viewer, or `null`: lets a remounted row paint at once. */
export function cachedSharedPostPreview(postId: string): SharedPostPreview | null {
  const key = keyOf(postId);
  return key ? (cache.get(key) ?? null) : null;
}

function remember(key: string, preview: SharedPostReady | SharedPostUnavailable): void {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, preview);
}

/** Forgets everything read (tests). */
export function clearSharedPostPreviews(): void {
  cache.clear();
  inFlight.clear();
}

/**
 * Reads the post under the CURRENT session. A refusal that is a verdict (403/404/410) is cached as
 * `unavailable` for the session, which is as long as that answer is true; any other failure (no
 * network, a 5xx, a 401) is `failed` and NOT cached, so the next mount asks again - a dead link must
 * not turn a post into a tombstone for the session. An id that is no UUID is `unavailable` with no
 * request: the server refuses that shape (`ParseUUIDPipe`), and would on every mount. The reads of one
 * turn (the cards that became near together) leave as ONE `POST /api/posts/by-ids`
 * (`readPostCoalesced`); the card's viewport gate and this cache bound how many ask at all.
 */
export function fetchSharedPostPreview(postId: string): Promise<SharedPostPreview> {
  if (!isUuidLike(postId)) {
    Log.d('SHARED_POST', 'a post link whose id is no UUID: unavailable, nothing asked');
    return Promise.resolve({ state: 'unavailable' });
  }
  const key = keyOf(postId);
  const cached = key ? cache.get(key) : undefined;
  if (cached) return Promise.resolve(cached);
  const flightKey = key ?? `:${postId}`;
  const running = inFlight.get(flightKey);
  if (running) return running;
  Log.d('SHARED_POST', `reading the shared post ${postId.slice(0, 8)}`);
  const work = (async (): Promise<SharedPostPreview> => {
    try {
      const preview = sharedPostReady(await readPostCoalesced(postId));
      if (key) remember(key, preview);
      return preview;
    } catch (error) {
      const status = refusalStatus(error);
      if (status !== null && VERDICT_STATUSES.has(status)) {
        Log.d('SHARED_POST', `post ${postId.slice(0, 8)} refused to this reader (${status})`);
        const gone: SharedPostUnavailable = { state: 'unavailable' };
        if (key) remember(key, gone);
        return gone;
      }
      // Not a verdict, so not remembered - and never silent: this line is all a lost preview leaves.
      // A dead radio is expected and says so quietly; a 5xx, a 401 or a bug of ours accuses.
      if (isTransportFailure(error)) {
        Log.d('SHARED_POST', `post ${postId.slice(0, 8)} not read: no network answer`);
      } else {
        console.error(
          `[SHARED_POST] post ${postId.slice(0, 8)} could not be read (${status ?? 'no status'})`,
          error
        );
      }
      return { state: 'failed' };
    } finally {
      inFlight.delete(flightKey);
    }
  })();
  inFlight.set(flightKey, work);
  return work;
}
