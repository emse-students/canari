import { ConflictException, GoneException, Logger } from '@nestjs/common';
import { associationRefusal } from '../common/association-refusal-codes';

const logger = new Logger('EventClaim');

/**
 * AN EVENT FILED TWICE IS ONE EVENT: the id is the client's, so a resend is recognised by DURABLE
 * STATE (the claim row of the id and the primary key of the event), never by a time window or a
 * content match. The same rule as a queued comment's (`posts/comment-client-id.ts`), for the app's
 * owed event create: the member files an event with no connection, the device keeps it with the
 * UUID it minted and sends it again until an answer arrives (migration 267).
 *
 * THE CLAIM names the owner association and the writer: a replay needs both, anything else is a 409.
 * It is written in the SAME transaction as the event. `deletedAt` is stamped by a trigger when the
 * event row goes, by ANY path (the organiser's delete, an owed delete, a retention pass), so an event
 * that went stays gone: a create under such an id is a 410. An event moderation REJECTED stays as a
 * row, but is gone for the writer as well: also a 410.
 *
 * RETENTION. A claim lives as long as its association (a trigger deletes them with it). It holds an
 * id, the association's id, the writer and two dates, no text. The erasure of the writer's account
 * empties `userId` and keeps the row.
 */
export type EventClientIdVerdict = 'create' | 'replay';

/** The row of `event_client_ids`. */
export interface EventClaim {
  associationId: string;
  userId: string | null;
  deletedAt: Date | string | null;
}

/** What the claim and the stored row say about an id a create carries. */
export interface EventIdFacts {
  /** The EXISTING claim, or `null` when this very request just made it (the id was free). */
  claim: EventClaim | null;
  /** The event row holding the id, if any. */
  event: { status: string } | null;
}

/**
 * What a create carrying a client id must do.
 *
 * @throws ConflictException when the id belongs to another writer, another association, or to an
 *   event nobody claimed.
 * @throws GoneException when the id's event was deleted or rejected by moderation.
 */
export function eventClientIdVerdict(
  facts: EventIdFacts,
  associationId: string,
  writerId: string
): EventClientIdVerdict {
  const { claim, event } = facts;
  if (claim) {
    if (claim.associationId !== associationId || claim.userId !== writerId) {
      logger.warn('[EVENT-CLAIM] an id was sent by another writer or for another association');
      throw new ConflictException(associationRefusal('EVENT_ID_TAKEN'));
    }
    if (claim.deletedAt) throw new GoneException(associationRefusal('EVENT_DELETED'));
    // Claimed and live but no row: it left without the trigger (never expected: the creating
    // transaction reads the event row FOR SHARE before the claim, so a delete cannot slip between
    // the two reads). Gone, never recreated.
    if (!event) {
      logger.warn('[EVENT-CLAIM] a live claim has no event row: answered gone');
      throw new GoneException(associationRefusal('EVENT_DELETED'));
    }
    if (event.status === 'rejected') {
      throw new GoneException(associationRefusal('EVENT_REJECTED_BY_MODERATION'));
    }
    return 'replay';
  }
  // The id was free and is now this request's: an event already holding it was never claimed
  // (a server-minted id), so it is another's.
  if (event) throw new ConflictException(associationRefusal('EVENT_ID_TAKEN'));
  return 'create';
}

/** The query surface the claim helpers need: a transaction's manager, or a spec's stand-in. */
export interface EventClaimQuery {
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

/**
 * Reads the claim of `id` without writing one: the replay fast path asks it BEFORE any other check,
 * so a create that landed answers `replay` even when the organiser lost the right meanwhile.
 *
 * @returns the claim, or `null` when nobody holds the id.
 */
export async function readEventClaim(m: EventClaimQuery, id: string): Promise<EventClaim | null> {
  logger.debug(`[EVENT-CLAIM] reading the claim of ${id.slice(0, 8)}`);
  const rows = (await m.query(
    `SELECT "associationId", "userId", "deletedAt" FROM event_client_ids WHERE id = $1`,
    [id]
  )) as EventClaim[];
  return rows[0] ?? null;
}

/**
 * Claims `id` for (`associationId`, `userId`) inside the creating transaction. The primary key
 * decides between two requests of one id: the second waits for the first to commit, then reads its
 * claim.
 *
 * @returns `null` when the id was free and is now this request's, else the claim already there.
 */
export async function claimEventId(
  m: EventClaimQuery,
  id: string,
  associationId: string,
  userId: string
): Promise<EventClaim | null> {
  logger.debug(`[EVENT-CLAIM] claiming ${id.slice(0, 8)}`);
  const inserted = (await m.query(
    `INSERT INTO event_client_ids (id, "associationId", "userId") VALUES ($1, $2, $3)
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [id, associationId, userId]
  )) as unknown[];
  if (inserted.length > 0) return null;
  const existing = await readEventClaim(m, id);
  if (existing) return existing;
  // Gone between the two statements (its association was deleted): the claim of nobody, so it names
  // another association and another writer - refused as taken, and said.
  logger.warn(
    `[EVENT-CLAIM] the claim of ${id.slice(0, 8)} was there, then gone: refused as taken`
  );
  return { associationId: '', userId: null, deletedAt: null };
}
