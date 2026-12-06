/**
 * WHAT DIFFERS BETWEEN THE THREE WRITES THE PUBLISH QUEUE CARRIES - a new post, an edit that adds
 * media, a comment with a picture - and nothing else: the request that ends the write, how a Delete
 * takes it back, and which capability of `/api/version` it waits for. The pass itself
 * (`publishQueue.ts`) never branches on a kind; it asks here. Each composer is a thin caller of
 * `queueEdit` / `queueComment` (`queueWrites.ts`) and of `enqueuePost`.
 * `docs/wiki/frontend/modules/posts.md#the-other-composers-on-the-same-queue`.
 */
import type { CreatePostPayload, PostMediaRef } from '$lib/posts/api';
import type { InstitutionReach } from '$lib/posts/institutionReach';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import type { PublishQueueDeps } from './publishQueue';
import type { QueuedPost } from './publishQueueStore';

/** What a queued record writes (`QueuedPost.kind`, absent for a new post). */
export type QueuedWriteKind = 'post' | 'edit' | 'comment';

/** The kind of `post`, the one reading of the optional discriminant. */
export function queuedWriteKind(post: Pick<QueuedPost, 'kind'>): QueuedWriteKind {
  return post.kind ?? 'post';
}

/**
 * Whether the estate serves what `post`'s write sends. A new post needs the publish queue; an EDIT or
 * a COMMENT needs `queuedWrites` as well (the comment's client id, the withdrawal routes of a
 * comment and of an edit), which an older estate does not have - and a store build reaches phones before
 * production deploys. `null` is "not known yet", never "yes".
 */
export function queuedWriteReady(
  post: Pick<QueuedPost, 'kind'>,
  estate: { publishQueue: boolean | null; queuedWrites: boolean | null }
): boolean {
  if (estate.publishQueue !== true) return false;
  return post.kind === undefined || estate.queuedWrites === true;
}

/** The comment's picture as the comment route takes it: its own fields, nothing a post's media adds. */
export function commentMediaOf(ref: PostMediaRef): PostMediaRef {
  const { mediaId, key, iv, mimeType, size, fileName, width, height } = ref;
  return {
    type: 'image',
    mediaId,
    key,
    iv,
    mimeType,
    size,
    ...(fileName ? { fileName } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
  };
}

/**
 * Sends the request that ENDS `post`'s write, its media all uploaded. `declared` is the CanaReel
 * declaration of a new post (`null` for the other two kinds, which are never reels).
 *
 * @returns the server's answer: the created or edited post, or the comment.
 */
export function sendQueuedWrite(
  deps: Pick<PublishQueueDeps, 'createPost' | 'updatePost' | 'addComment'>,
  post: QueuedPost,
  declared: { kind: 'reel'; durationMs: number } | null
): Promise<unknown> {
  const refs = post.media.map((m) => m.ref!);
  switch (post.kind) {
    case 'edit':
      return deps.updatePost(post.postId, {
        ...post.payload,
        media: [...post.keep, ...refs],
        editId: post.id,
        ...(post.base ? { base: post.base } : {}),
      });
    case 'comment':
      return deps.addComment(post.postId, {
        ...post.payload,
        id: post.id,
        ...(refs[0] ? { media: commentMediaOf(refs[0]) } : {}),
      });
    default:
      return deps.createPost({
        ...post.payload,
        ...declared,
        id: post.id,
        media: refs,
      } satisfies CreatePostPayload & { id: string });
  }
}

/** What taking a write back found: whether it had landed, and for an edit that did, the post as it stands. */
export interface TakenBack {
  landed: boolean;
  /** The edited post as the server holds it, when an EDIT had landed (`withdrawEdit`'s answer). */
  post?: unknown;
}

/** What the queue reads of a post to decide whether an edit is on it. */
export interface ServedPostFacts {
  markdown?: string | null;
  media?: Array<{ mediaId: string }> | null;
  images?: Array<{ mediaId: string }> | null;
  studentsOnly?: boolean | null;
  reach?: InstitutionReach | null;
  attachedFormId?: string | null;
  linkedCalendarEventId?: string | null;
  scheduledAt?: string | null;
  polls?: Array<{ question: string; options: Array<{ label: string }> }> | null;
}

/** The scalar fields an edit may carry besides its text, each compared as stored or as null. */
const EDIT_SCALAR_FIELDS = ['studentsOnly', 'attachedFormId', 'linkedCalendarEventId'] as const;

/** Two reaches as the same choice: the same public and the same spaces, in any order. */
function sameReach(a: InstitutionReach | null, b: InstitutionReach | null): boolean {
  if (!a || !b) return a === b;
  const spaces = (r: InstitutionReach) => r.spaces.map((s) => `${s.formation}|${s.campus}`).sort();
  return a.public === b.public && JSON.stringify(spaces(a)) === JSON.stringify(spaces(b));
}

/** Two instants as the same moment, whatever the notation each side used. */
function sameInstant(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  const [x, y] = [Date.parse(a), Date.parse(b)];
  return !Number.isNaN(x) && x === y;
}

/**
 * Whether `edit` (a queued edit) is on `served`: EVERY field it carries - its text, its media (every
 * one it uploaded), its reach, its audience, its form and event links, its schedule and its polls.
 * A field the edit does not carry is not compared (absent leaves it as stored). An edit that only
 * changed the reach is on the post only when the reach is there: comparing the text alone would call
 * it landed and discard nothing while the change was lost.
 */
function editIsOn(edit: QueuedPost, served: ServedPostFacts, uploaded: string[]): boolean {
  const payload = (edit as { payload?: Record<string, unknown> }).payload;
  if (!payload || (served.markdown ?? '') !== ((payload.markdown as string | undefined) ?? '')) {
    return false;
  }
  const held = new Set((served.media ?? served.images ?? []).map((r) => r.mediaId));
  if (!uploaded.every((id) => held.has(id))) return false;
  for (const field of EDIT_SCALAR_FIELDS) {
    if (payload[field] === undefined) continue;
    if ((served[field] ?? null) !== (payload[field] ?? null)) return false;
  }
  if (payload.reach !== undefined) {
    if (!sameReach(served.reach ?? null, (payload.reach as InstitutionReach | null) ?? null)) {
      return false;
    }
  }
  if (payload.scheduledAt !== undefined) {
    if (!sameInstant(served.scheduledAt ?? null, (payload.scheduledAt as string | null) ?? null)) {
      return false;
    }
  }
  if (Array.isArray(payload.polls)) {
    const shape = (polls: Array<{ question: string; options: Array<{ label: string }> }>) =>
      JSON.stringify(polls.map((p) => [p.question, p.options.map((o) => o.label)]));
    if (shape(served.polls ?? []) !== shape(payload.polls as never)) return false;
  }
  return true;
}

/**
 * Takes `post`'s write back everywhere (the member's Delete), idempotently: a post is withdrawn (its
 * id retired, the row deleted if it landed, its uncited media deleted), a comment likewise, and an
 * EDIT is withdrawn by its own id. THE SERVER ANSWERS WHETHER THE EDIT LANDED, after waiting for a
 * `PATCH` still on the wire (`queued-edit.ts`): when it did, nothing is discarded - the post cites
 * its media - and the caller shows the post as the server holds it; when it did not, it never will,
 * and its uploaded media are deleted. A landed edit is never reported as cancelled.
 *
 * A BARE `404` (no refusal code: the server's own handlers never answer a 404 on these routes, a
 * target that is gone is answered ok) from an edit's or a comment's withdrawal route is the
 * ESTATE having lost the capability (a server rolled back after the app cached `queuedWrites:
 * true`). It is ACCUSED (error level) and the capability is asked again (`onQueuedWritesAbsent`),
 * but the OUTCOME IS UNKNOWN, never "not landed": the older server ignores the edit's id and applies
 * the PATCH, so an edit may well be on the post. An edit's outcome is DECIDED by re-reading the post
 * (`readPost`): it landed when the post now holds the edit's text and every media it uploaded. A
 * comment's cannot be decided - the older server dropped its id, so nothing identifies it and the
 * withdrawal route that could delete it is missing - and is read as not landed, said at error level.
 *
 * @param mediaIds the `archive` blobs this write uploaded.
 */
export async function takeBackQueuedWrite(
  deps: Pick<
    PublishQueueDeps,
    'withdrawPost' | 'withdrawComment' | 'withdrawEdit' | 'onQueuedWritesAbsent' | 'readPost'
  >,
  post: QueuedPost,
  mediaIds: string[]
): Promise<TakenBack> {
  const routeMissing = (error: unknown): boolean => {
    if (!(error instanceof ApiRefusalError) || error.status !== 404 || error.code !== null) {
      return false;
    }
    console.error(
      `[PUBLISH-QUEUE] ${post.id} the withdrawal route of a queued ${queuedWriteKind(post)} answered 404: the estate no longer serves queuedWrites, the outcome is unknown`,
      error
    );
    deps.onQueuedWritesAbsent();
    return true;
  };
  switch (post.kind) {
    case 'edit': {
      try {
        const out = await deps.withdrawEdit(post.postId, post.id, mediaIds);
        return { landed: out.landed, post: out.post };
      } catch (error) {
        if (!routeMissing(error)) throw error;
        // UNKNOWN: decided by what the post holds now, never assumed.
        const served = await deps.readPost(post.postId);
        const landed = served !== null && editIsOn(post, served, mediaIds);
        console.error(
          `[PUBLISH-QUEUE] ${post.id} unknown edit outcome decided by re-reading the post: ${landed ? 'it landed' : 'it did not land'}`
        );
        return { landed, post: landed ? served : null };
      }
    }
    case 'comment':
      try {
        return { landed: (await deps.withdrawComment(post.postId, post.id, mediaIds)).deleted };
      } catch (error) {
        if (!routeMissing(error)) throw error;
        console.error(
          `[PUBLISH-QUEUE] ${post.id} a queued comment may be on the post under another id: it cannot be taken back`
        );
        return { landed: false };
      }
    default:
      return { landed: (await deps.withdrawPost(post.id, mediaIds)).deleted };
  }
}
