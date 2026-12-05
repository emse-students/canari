import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { rowsOf } from '../common/query-rows';
import { writeSystemBellRows } from '../posts/system-bell-rows';
import { AssociationPermissionFlag } from './entities/association-member.entity';

/**
 * THE RECEIVER IS TOLD OF A PAYMENT DELEGATION REQUEST (owner, 2026-12-01, "Oui, sobrement";
 * docs/wiki/frontend/modules/payments.md, "The receiver is told of a request").
 *
 * Until then nobody was: a request waited in the receiver's delegation section until someone
 * happened to open it (three requests had waited up to 119 days). Now ONE bell row per request goes
 * to the receiver's `MANAGE_PRODUCTS` holders - the only members who may accept or refuse it
 * (`receiverActorRole`, the governing BDE's tier dropped; no global administrator, #2228). No push:
 * a request waits days, and the bell is read.
 *
 * WHICH REQUEST: `associations."paymentDelegationRequestedAt"` (migration 191), written with the
 * rows in ONE transaction, and named by each row (`meta.requestedAt`). The row is shown while THAT
 * request is still pending (`BELL_ROW_GATE.delegation_requested`): accepted, refused, cancelled or
 * replaced by a new request, it is gone from every receiver's bell at once.
 *
 * THE REQUESTS MADE BEFORE (NULL there) are told ONCE by the backfill
 * ({@link claimUntoldDelegationRequest}): the claim writes the column on a still-pending request
 * whose column is NULL, in the transaction of its rows, so a re-run, a second replica or a crash
 * tells nobody twice. No clock decides it.
 */
export const DELEGATION_REQUESTED_TYPE = 'delegation_requested';

const logger = new Logger('DelegationRequestNotice');

const short = (id: string) => id.slice(0, 8);

/** A request the receiver is told of: the requesting entity, its receiver and the request's stamp. */
export interface DelegationRequest {
  childId: string;
  childName: string;
  receiverId: string;
  requestedAt: Date;
}

/**
 * Stamps a NEW request on `childId` (already set `pending` by the caller, in the same transaction)
 * and answers its stamp: the transaction's clock to the millisecond, the precision a row's
 * `meta.requestedAt` carries, so the bell's equality holds.
 */
export async function stampDelegationRequest(
  m: Pick<EntityManager, 'query'>,
  childId: string
): Promise<Date> {
  const [row] = rowsOf<{ at: Date | string }>(
    await m.query(
      `UPDATE associations SET "paymentDelegationRequestedAt" = date_trunc('milliseconds', now())
        WHERE id = $1 RETURNING "paymentDelegationRequestedAt" AS at`,
      [childId]
    )
  );
  return new Date(row.at);
}

/**
 * The receiver's members who may answer a request: their OWN rights there hold `MANAGE_PRODUCTS`,
 * aggregated with `bit_or` exactly as the bell gate re-reads them (`holdsFlagSql`).
 */
async function requestAnswerers(
  m: Pick<EntityManager, 'query'>,
  receiverId: string
): Promise<string[]> {
  const rows = rowsOf<{ userId: string }>(
    await m.query(
      `SELECT m."userId" FROM association_members m
        WHERE m."associationId" = $1
        GROUP BY m."userId"
        HAVING (bit_or(m.permissions) & $2::int) <> 0
        ORDER BY m."userId"`,
      [receiverId, AssociationPermissionFlag.MANAGE_PRODUCTS]
    )
  );
  return rows.map((r) => r.userId);
}

/**
 * Writes the receiver's bell rows for one request, in the caller's transaction (the one that set the
 * request or claimed it). Answers how many rows were written; a receiver with nobody to answer is
 * said at WARN - the request then waits unannounced, as before.
 */
export async function tellDelegationRequest(
  m: EntityManager,
  request: DelegationRequest
): Promise<number> {
  const told = await writeSystemBellRows(m, {
    type: DELEGATION_REQUESTED_TYPE,
    postId: request.receiverId,
    text: request.childName,
    meta: { childId: request.childId, requestedAt: request.requestedAt.toISOString() },
    recipients: await requestAnswerers(m, request.receiverId),
  });
  if (told === 0) {
    logger.warn(
      `[DELEGATION-NOTIFY] request ${short(request.childId)} -> ${short(request.receiverId)}: ` +
        'the receiver has no MANAGE_PRODUCTS holder - nobody told'
    );
  } else {
    logger.log(
      `[DELEGATION-NOTIFY] request ${short(request.childId)} -> ${short(request.receiverId)}: ` +
        `told ${told} manager(s) of the receiver`
    );
  }
  return told;
}

/** The pending requests never told (no stamp), oldest first - read only, nothing claimed. */
export async function untoldDelegationRequestIds(
  db: Pick<EntityManager, 'query'>
): Promise<string[]> {
  const rows = rowsOf<{ id: string }>(
    await db.query(
      `SELECT a.id FROM associations a
        WHERE a."paymentDelegationStatus" = 'pending'
          AND a."paymentParentAssociationId" IS NOT NULL
          AND a."paymentDelegationRequestedAt" IS NULL
        ORDER BY a.id`
    )
  );
  return rows.map((r) => r.id);
}

/**
 * Claims ONE untold pending request: stamps it (to the millisecond, as {@link stampDelegationRequest})
 * on the row it locks (`SKIP LOCKED`: a request another replica holds is theirs), or answers `null`
 * when it is no longer pending, already told, or held. Run INSIDE the transaction that writes its
 * rows ({@link tellDelegationRequest}). Idempotent: a second call claims nothing.
 */
export async function claimUntoldDelegationRequest(
  m: Pick<EntityManager, 'query'>,
  childId: string
): Promise<DelegationRequest | null> {
  const [claimed] = rowsOf<{ id: string; name: string; receiverId: string; at: Date | string }>(
    await m.query(
      `WITH due AS (
         SELECT a.id FROM associations a
          WHERE a.id = $1 AND a."paymentDelegationStatus" = 'pending'
            AND a."paymentParentAssociationId" IS NOT NULL
            AND a."paymentDelegationRequestedAt" IS NULL
          FOR UPDATE OF a SKIP LOCKED)
       UPDATE associations a SET "paymentDelegationRequestedAt" = date_trunc('milliseconds', now())
         FROM due
        WHERE a.id = due.id
       RETURNING a.id, a.name, a."paymentParentAssociationId" AS "receiverId",
                 a."paymentDelegationRequestedAt" AS at`,
      [childId]
    )
  );
  logger.log(`[DELEGATION-NOTIFY] backfill claim ${short(childId)} taken=${!!claimed}`);
  if (!claimed) return null;
  return {
    childId: claimed.id,
    childName: claimed.name,
    receiverId: claimed.receiverId,
    requestedAt: new Date(claimed.at),
  };
}
