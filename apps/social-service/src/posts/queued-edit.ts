import { ConflictException, GoneException, Logger } from '@nestjs/common';
import type { ClaimQuery } from './comment-client-id';
import { postAreaRefusal } from '../common/post-refusal-codes';

const logger = new Logger('QueuedEdit');

/**
 * AN EDIT THE APP QUEUED IS SENT UNDER ITS OWN ID, AND DELETING IT HAS ONE ANSWER (decided in the
 * review of #4484). The queue sends an edit of a post (new media, then ONE `PATCH`) again until an
 * answer arrives, and the member may delete it while the request is on the wire. The two must not
 * cross: the client has to know whether the edit LANDED, or it shows "cancelled" over an edit the
 * server holds, and a discard of the edit's media can run between the edit's ownership check and its
 * save, leaving the post citing deleted media for good.
 *
 * `queued_edit_ids` (migration 199) is the arbiter, and its ROW LOCK is the order:
 *
 * - the `PATCH` claims its id and holds the row for the whole of its work, marking it applied in the
 *   transaction that ends it;
 * - the withdrawal claims the same row, retired: it waits for a `PATCH` in flight, then reads what
 *   happened. Applied: it LANDED (`landed: true`), nothing is discarded and the client shows the post
 *   as the server holds it. Retired (nothing was applied): `landed: false`, and the media the edit
 *   uploaded may be deleted - no `PATCH` can still cite them, because a `PATCH` of a retired id is a
 *   410.
 *
 * Both orders are decided by durable state, never by a clock. A row holds an id, the post, the
 * writer, and the two dates (retention as the comment claims': as long as the post; the erasure of
 * the account empties `userId`).
 */
export interface EditClaim {
  postId: string;
  userId: string | null;
  appliedAt: Date | string | null;
  retiredAt: Date | string | null;
}

/** 409 `code`: the post changed since the edit was written - nothing was overwritten. */
export const POST_EDIT_STALE = 'POST_EDIT_STALE';

/**
 * What a `PATCH` carrying `editId` must do, given the claim it met (`null`: it just made it).
 *
 * @returns `apply` for a fresh claim, `replay` for an edit already applied (answer lost, sent again).
 * @throws ConflictException when the id is another writer's or another post's.
 * @throws GoneException when the edit was withdrawn: it must never land.
 */
export function editClaimVerdict(
  claim: EditClaim | null,
  postId: string,
  writerId: string
): 'apply' | 'replay' {
  if (!claim) return 'apply';
  if (claim.postId !== postId || claim.userId !== writerId) {
    throw new ConflictException(postAreaRefusal('EDIT_ID_TAKEN'));
  }
  if (claim.retiredAt) throw new GoneException(postAreaRefusal('EDIT_WITHDRAWN'));
  if (claim.appliedAt) return 'replay';
  // Neither applied nor retired is a row nobody committed: it cannot be read. Never apply twice.
  throw new GoneException(postAreaRefusal('EDIT_NOT_AVAILABLE'));
}

/**
 * Claims `editId` for the transaction `m` and locks its row until that transaction ends. A claim that
 * already exists is read WITH its lock (`FOR UPDATE`), which waits for a withdrawal or a `PATCH` in
 * flight on the same id.
 */
export async function enterEdit(
  m: ClaimQuery,
  editId: string,
  postId: string,
  userId: string
): Promise<'apply' | 'replay'> {
  const inserted = (await m.query(
    `INSERT INTO queued_edit_ids (id, "postId", "userId") VALUES ($1, $2, $3)
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [editId, postId, userId]
  )) as unknown[];
  if (inserted.length > 0) return 'apply';
  const rows = (await m.query(
    `SELECT "postId", "userId", "appliedAt", "retiredAt" FROM queued_edit_ids WHERE id = $1 FOR UPDATE`,
    [editId]
  )) as EditClaim[];
  const verdict = editClaimVerdict(rows[0] ?? null, postId, userId);
  logger.log(`[EDIT-QUEUE] edit ${editId.slice(0, 8)}: ${verdict} (claim already held)`);
  return verdict;
}

/**
 * Refuses, before any other proof is asked, the PATCH of an edit that was withdrawn: it must never
 * land and it is a 410 whatever else is wrong with it. The withdrawal deleted the edit's media, so
 * without this a late PATCH met the media-ownership check first and was refused (and logged) as an
 * ownership failure it is not. An unlocked read: the claim is read again under its lock by
 * {@link enterEdit}, which stays the arbiter; this only names the cause early and truthfully.
 *
 * @throws GoneException when the id is retired for this writer and post.
 */
export async function assertEditNotWithdrawn(
  m: ClaimQuery,
  editId: string,
  postId: string,
  userId: string
): Promise<void> {
  const rows = (await m.query(
    `SELECT "postId", "userId", "appliedAt", "retiredAt" FROM queued_edit_ids WHERE id = $1`,
    [editId]
  )) as EditClaim[];
  const claim = rows[0];
  if (claim?.retiredAt && claim.postId === postId && claim.userId === userId) {
    logger.log(
      `[EDIT-QUEUE] edit ${editId.slice(0, 8)}: a PATCH arrived after its withdrawal - 410, nothing checked or applied`
    );
    throw new GoneException(postAreaRefusal('EDIT_WITHDRAWN'));
  }
}

/** Marks the claim applied, in the transaction that saved the edit. */
export async function markEditApplied(m: ClaimQuery, editId: string): Promise<void> {
  await m.query(`UPDATE queued_edit_ids SET "appliedAt" = now() WHERE id = $1`, [editId]);
}

/**
 * Retires `editId` in the transaction `m`, waiting for a `PATCH` of the same id in flight.
 *
 * @returns `landed`: whether the edit was applied (so it can no longer be taken back).
 * @throws ConflictException when the id is another writer's or another post's: nothing is retired.
 */
export async function retireEdit(
  m: ClaimQuery,
  editId: string,
  postId: string,
  userId: string
): Promise<{ landed: boolean }> {
  // The post's row first (`FOR KEY SHARE`: waits for an edit holding it, never blocks a reader), then
  // the claim's: the order an edit takes them in. It also makes a claim of a post that a delete just
  // took impossible - the delete waits for this transaction and its trigger then removes the row,
  // or the post is already gone, there is nothing to take back, and nothing is written.
  const post = (await m.query(`SELECT 1 FROM posts WHERE id = $1 FOR KEY SHARE`, [
    postId,
  ])) as unknown[];
  if (post.length === 0) {
    logger.log(`[EDIT-QUEUE] edit ${editId.slice(0, 8)}: its post is gone, nothing to take back`);
    return { landed: false };
  }
  const inserted = (await m.query(
    `INSERT INTO queued_edit_ids (id, "postId", "userId", "retiredAt") VALUES ($1, $2, $3, now())
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [editId, postId, userId]
  )) as unknown[];
  if (inserted.length > 0) {
    logger.log(`[EDIT-QUEUE] edit ${editId.slice(0, 8)} withdrawn before it landed`);
    return { landed: false };
  }
  const rows = (await m.query(
    `SELECT "postId", "userId", "appliedAt", "retiredAt" FROM queued_edit_ids WHERE id = $1 FOR UPDATE`,
    [editId]
  )) as EditClaim[];
  const claim = rows[0];
  if (!claim || claim.postId !== postId || claim.userId !== userId) {
    logger.warn(`[EDIT-QUEUE] edit ${editId.slice(0, 8)}: another writer's or post's id - refused`);
    throw new ConflictException(postAreaRefusal('EDIT_ID_NOT_YOURS'));
  }
  if (claim.appliedAt) {
    logger.log(`[EDIT-QUEUE] edit ${editId.slice(0, 8)} had landed: nothing is taken back`);
    return { landed: true };
  }
  await m.query(
    `UPDATE queued_edit_ids SET "retiredAt" = COALESCE("retiredAt", now()) WHERE id = $1`,
    [editId]
  );
  return { landed: false };
}
