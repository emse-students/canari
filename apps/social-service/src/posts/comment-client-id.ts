import { ConflictException, GoneException } from '@nestjs/common';

/**
 * A COMMENT SENT TWICE IS ONE COMMENT: the id is the client's, so a resend is recognised by DURABLE
 * STATE (the claim row of the id), never by a time window or a content match. The same rule as a
 * queued post's (`post-client-id.ts`), for the app's background publish queue, which sends a
 * comment that carries a picture after the picture is uploaded and sends it again when an answer
 * was lost.
 *
 * A COMMENT ID IS UNIQUE ACROSS EVERY POST, NOT ONLY WITHIN ONE. A comment lives inside its post's
 * `jsonb` array and public ids are copyable, while moderation looks a comment up by id alone: a
 * writer who posted another's id on their own post would aim a report or a delete at the wrong
 * comment. So an id is CLAIMED in `comment_client_ids` (migration 199) under the post's lock, and
 * the claim names the post and the writer: a replay needs both, anything else is a 409. An id that
 * a comment of ANOTHER post already holds without a claim (written before the table) is a 409 too.
 *
 * A COMMENT THAT WENT STAYS GONE. The claim's `deletedAt` is set by every path that removes the
 * comment (`retireCommentIds`, run by `writeComments` itself, so a path added later cannot forget),
 * and a moderation tombstone is gone for the writer as well: a create under such an id is a 410.
 *
 * RETENTION. A claim lives as long as its comment could be sent again, which is as long as its post:
 * it holds an id, the post's id, the writer and a date, no text. The erasure of the writer's account
 * empties `userId` and keeps the row, so the id stays unique and stays retired.
 */
export type CommentClientIdVerdict = 'create' | 'replay';

/** The row of `comment_client_ids`. */
export interface CommentClaim {
  postId: string;
  userId: string | null;
  deletedAt: Date | string | null;
}

/** What the claim, the stored rows and the other posts say about an id an add carries. */
export interface CommentIdFacts {
  /** The EXISTING claim, or `null` when this very request just made it (the id was free). */
  claim: CommentClaim | null;
  /** The comment of THIS post holding the id, if any. */
  held: { userId?: string | null; removedByModeration?: boolean } | null;
  /** Whether a comment of ANOTHER post holds the id (one written before the claim table). */
  elsewhere: boolean;
}

/**
 * What an add carrying a client id must do.
 *
 * @throws ConflictException when the id belongs to another writer or another post.
 * @throws GoneException when the id's comment was removed, by its writer or by moderation.
 */
export function commentClientIdVerdict(
  facts: CommentIdFacts,
  postId: string,
  writerId: string
): CommentClientIdVerdict {
  const { claim, held, elsewhere } = facts;
  if (claim) {
    if (claim.postId !== postId || claim.userId !== writerId) {
      throw new ConflictException('This comment id is already taken');
    }
    if (claim.deletedAt) throw new GoneException('This comment was deleted');
    // Claimed and live but no row: it left without being retired. Gone, never recreated.
    if (!held) throw new GoneException('This comment was deleted');
    if (held.removedByModeration === true) {
      throw new GoneException('This comment was removed by moderation');
    }
    return 'replay';
  }
  if (elsewhere) throw new ConflictException('This comment id is already taken');
  if (held) {
    if (held.userId === writerId && held.removedByModeration !== true) return 'replay';
    throw new ConflictException('This comment id is already taken');
  }
  return 'create';
}

/** The query surface the claim helpers need: a transaction's manager, or a spec's stand-in. */
export interface ClaimQuery {
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

/** Matches the ids a claim may hold: only a client-minted (uuid) id is ever written. */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Claims `id` for (`postId`, `userId`) - the caller holds the post's lock. The primary key decides
 * between two requests of one id on two posts: the second waits for the first to commit, then reads
 * its claim.
 *
 * @returns `null` when the id was free and is now this request's, else the claim already there.
 */
export async function claimCommentId(
  m: ClaimQuery,
  id: string,
  postId: string,
  userId: string
): Promise<CommentClaim | null> {
  const inserted = (await m.query(
    `INSERT INTO comment_client_ids (id, "postId", "userId") VALUES ($1, $2, $3)
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [id, postId, userId]
  )) as unknown[];
  if (inserted.length > 0) return null;
  // Gone between the two statements is impossible (no delete path), but a missing row must not
  // read as "free": it is the claim of nobody, so it names another post and another writer.
  return (await readCommentClaim(m, id)) ?? { postId: '', userId: null, deletedAt: null };
}

/** The claim row of `id`, or `null` when none was ever written. */
export async function readCommentClaim(m: ClaimQuery, id: string): Promise<CommentClaim | null> {
  const rows = (await m.query(
    `SELECT "postId", "userId", "deletedAt" FROM comment_client_ids WHERE id = $1`,
    [id]
  )) as CommentClaim[];
  return rows[0] ?? null;
}

/** Whether a comment of a post OTHER than `postId` holds `id` (the scan moderation's lookup does). */
export async function commentHeldElsewhere(
  m: ClaimQuery,
  id: string,
  postId: string
): Promise<boolean> {
  const rows = (await m.query(
    `SELECT 1 FROM posts WHERE id <> $1 AND comments @> $2::jsonb LIMIT 1`,
    [postId, JSON.stringify([{ id }])]
  )) as unknown[];
  return rows.length > 0;
}

/**
 * Retires the claim of each of `rows` (a removed comment): `deletedAt` is set, once. A row never
 * claimed (a server-minted id) gets its claim written already retired. A claim of ANOTHER post is
 * never touched.
 *
 * @returns how many ids were retired.
 */
export async function retireCommentIds(
  m: ClaimQuery,
  postId: string,
  rows: readonly { id?: string | null; userId?: string | null }[]
): Promise<number> {
  const wanted = rows.filter((r) => typeof r.id === 'string' && UUID_SHAPE.test(r.id));
  if (wanted.length === 0) return 0;
  await m.query(
    `INSERT INTO comment_client_ids (id, "postId", "userId", "deletedAt")
     SELECT x.id, $2::uuid, x.u, now() FROM unnest($1::uuid[], $3::text[]) AS x(id, u)
     ON CONFLICT (id) DO UPDATE
       SET "deletedAt" = COALESCE(comment_client_ids."deletedAt", now())
       WHERE comment_client_ids."postId" = $2::uuid`,
    [wanted.map((r) => r.id), postId, wanted.map((r) => r.userId ?? null)]
  );
  return wanted.length;
}

/** Whether `id` may be a claim's id: the table's column is a uuid, and a comment route's id is opaque. */
export function isClaimableCommentId(id: string): boolean {
  return UUID_SHAPE.test(id);
}
