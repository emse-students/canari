import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { bridgeJoinSql, managedVendorTokenSql } from './lydia-account-bridge';
import { CURRENT_UNTRIED_SQL, PREVIOUS_UNTRIED_SQL } from './lydia-cashiers-list';

/**
 * THE ONE CLAIM OF EVERY LYDIA CASHIER OPERATION OF AN ASSOCIATION (lots 2 and 3): the
 * Responsable's step, an add, a role change, a removal and an erasure's removals. The claim is
 * `associations."lydiaResponsableStartedAt"` (migration 118) plus a random token
 * (`"lydiaCashierClaimToken"`, migration 119): it is taken in the SAME transaction that locks the
 * association row and reads the cashier rows, so what the checks read is what the operation acts
 * on; and only a release or a record carrying the token clears it, so a late caller can never
 * clear a claim another operation has taken since.
 */

/**
 * The `code` (409) of a record or release whose claim token is not the association's: the claim
 * was cleared (by a global admin) and possibly taken by another operation since. Nothing written.
 */
export const LYDIA_CASHIER_CLAIM_LOST = 'LYDIA_CASHIER_CLAIM_LOST';
/**
 * The `code` (409) of deleting an association, or unlinking its Business, while that Business still
 * lists a Tresorier, a Vendeur or a Responsable's other number: the act would close the rows and
 * leave the rights at Lydia with nothing in Canari to remove them. Lifted by removing those cashiers
 * first ("Retirer"; a departed member's are removed by the departure run).
 */
export const LYDIA_CASHIERS_LIVE = 'LYDIA_CASHIERS_LIVE';

/** The `code` (409) of a cashier operation (or a delete, an unlink) while one is in flight. */
export const LYDIA_CASHIER_IN_FLIGHT = 'LYDIA_CASHIER_IN_FLIGHT';

/**
 * The `code` (409) of a removal whose number is no longer the one sealed on the row it names: what
 * was removed at Lydia is not recorded against another number.
 */
export const LYDIA_CASHIER_NUMBER_CHANGED = 'LYDIA_CASHIER_NUMBER_CHANGED';
/**
 * The `code` (409) of a number already held by a live cashier row of the association (its own or a
 * Responsable's other number): one number, one row. Shared by the cashier steps and the
 * Responsable's step.
 */
export const LYDIA_CASHIER_PHONE_IN_USE = 'LYDIA_CASHIER_PHONE_IN_USE';

/** The `code` (400) of a record whose body does not say whether Lydia confirmed the rights. */
export const LYDIA_CASHIER_CONFIRMED_REQUIRED = 'LYDIA_CASHIER_CONFIRMED_REQUIRED';

/** The association row as a claim reads it, locked (`FOR UPDATE`) by the transaction. */
export interface LockedAssociation {
  /**
   * The Business the managers MANAGE (`managedVendorTokenSql`): on a bridge whose historical
   * account collects, the enrolled Business - never the historical account (owner, 2026-11-13).
   */
  vendorToken: string | null;
  claimed: boolean;
  claimToken: string | null;
}

/**
 * Locks association `id` in `manager`'s transaction (its row only: a bridge row is locked after it
 * by a bridge transition, never by a claim); null when it does not exist.
 */
export async function lockAssociation(
  manager: EntityManager,
  id: string
): Promise<LockedAssociation | null> {
  const rows: Array<{
    vendorToken: string | null;
    startedAt: Date | null;
    claimToken: string | null;
  }> = await manager.query(
    `SELECT ${managedVendorTokenSql('a', 'b')} AS "vendorToken",
            a."lydiaResponsableStartedAt" AS "startedAt", a."lydiaCashierClaimToken" AS "claimToken"
       FROM associations a ${bridgeJoinSql('a', 'b')} WHERE a.id = $1 FOR UPDATE OF a`,
    [id]
  );
  if (rows.length === 0) return null;
  return {
    vendorToken: rows[0].vendorToken?.trim() || null,
    claimed: rows[0].startedAt != null,
    claimToken: rows[0].claimToken ?? null,
  };
}

/**
 * REFUSES AN ACT THAT WOULD CLOSE THE CASHIER ROWS WITHOUT REMOVING THEM AT LYDIA - the association's
 * delete (the rows cascade) and the unlink of its Business (the rows are closed) - read under the
 * association's lock `manager` holds. The typed 409 `LYDIA_CASHIER_IN_FLIGHT` while a cashier
 * operation holds the claim: its record would land on a row the act took away, after Lydia acted
 * (a global admin clears a stuck claim, `releaseLydiaEnrolment('admin')`). The typed 409
 * `LYDIA_CASHIERS_LIVE` while a Tresorier, a Vendeur or a Responsable's other number is live.
 * `vendorToken` narrows to one Business's rows (a bridge's enrolled one). Answers the live rows left
 * - the Responsable's current number alone - for the caller to say.
 *
 * `overrideUnconfirmed` (a PLATFORM ADMIN's explicit act, never a manager's): lifts `LYDIA_CASHIERS_LIVE`
 * when EVERY owed number is already flagged NOT confirmed (`revokeUnconfirmedAt`,
 * `previousRevokeUnconfirmedAt`) - the durable proof that the verified removal was tried and Lydia
 * could not confirm it (a Business closed or blocked, a revoked key, no Responsable left). One owed
 * number never tried keeps the refusal; so does a claim in flight. The owed rows are answered with
 * `owed: true` for the caller to say at ERROR, one line per number left at Lydia.
 */
export async function assertNoCashierOwed(
  manager: EntityManager,
  id: string,
  vendorToken: string | null = null,
  overrideUnconfirmed = false
): Promise<Array<{ vendorToken: string; owed?: boolean }>> {
  const [claim]: Array<{ claimed: boolean }> = await manager.query(
    `SELECT ("lydiaResponsableStartedAt" IS NOT NULL) AS claimed FROM associations WHERE id = $1`,
    [id]
  );
  if (claim?.claimed === true) {
    throw new ConflictException({
      statusCode: 409,
      code: LYDIA_CASHIER_IN_FLIGHT,
      message: 'A Lydia cashier operation of this association is in flight',
    });
  }
  const live: Array<{ vendorToken: string; owed: boolean; untried: boolean }> = await manager.query(
    `SELECT c."vendorToken", (c.role <> 'responsable' OR c."previousPhoneSealed" IS NOT NULL) AS owed,
              (${CURRENT_UNTRIED_SQL} OR ${PREVIOUS_UNTRIED_SQL}) AS untried
         FROM lydia_cashiers c
        WHERE c."associationId" = $1 AND c."removedAt" IS NULL
          AND ($2::text IS NULL OR c."vendorToken" = $2::text)`,
    [id, vendorToken]
  );
  const owedRows = live.filter((row) => row.owed === true);
  if (
    overrideUnconfirmed &&
    owedRows.length > 0 &&
    owedRows.every((row) => row.untried === false)
  ) {
    // Every owed number carries the proof that its removal was tried: the admin may proceed.
    return live.map((row) =>
      row.owed === true
        ? { vendorToken: row.vendorToken, owed: true }
        : { vendorToken: row.vendorToken }
    );
  }
  if (owedRows.length > 0) {
    throw new ConflictException({
      statusCode: 409,
      code: LYDIA_CASHIERS_LIVE,
      message: 'Remove the Lydia cashiers of this association first',
    });
  }
  return live.map((row) => ({ vendorToken: row.vendorToken }));
}

/** Writes the claim and a NEW token on the association row locked by `manager`; answers the token. */
export async function writeClaim(manager: EntityManager, id: string): Promise<string> {
  const token = randomUUID();
  await manager.query(
    `UPDATE associations SET "lydiaResponsableStartedAt" = now(), "lydiaCashierClaimToken" = $2
      WHERE id = $1`,
    [id, token]
  );
  return token;
}

/**
 * Clears the claim of association `id` when, and only when, it carries `token`. Answers whether it
 * was cleared. `query` is a repository's or a transaction's.
 */
export async function clearClaim(
  query: (sql: string, params: unknown[]) => Promise<unknown>,
  id: string,
  token: string
): Promise<boolean> {
  const result = (await query(
    `UPDATE associations SET "lydiaResponsableStartedAt" = NULL, "lydiaCashierClaimToken" = NULL
      WHERE id = $1 AND "lydiaCashierClaimToken" = $2::uuid
      RETURNING id`,
    [id, token]
  )) as unknown[];
  const written = Array.isArray(result[0]) ? (result[0] as unknown[]).length : result.length;
  return written > 0;
}

/**
 * A record's `confirmed`, which must be an explicit boolean: absent (`undefined`) or anything else
 * is the typed 400 `LYDIA_CASHIER_CONFIRMED_REQUIRED`, never read as a falsy "unconfirmed".
 */
export function confirmedOf(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  throw new BadRequestException({
    statusCode: 400,
    code: LYDIA_CASHIER_CONFIRMED_REQUIRED,
    message:
      value === undefined
        ? 'confirmed is required (true or false)'
        : 'confirmed must be true or false',
  });
}

/** The typed 409 of a claim token that is not the association's (see `LYDIA_CASHIER_CLAIM_LOST`). */
export function claimLost(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: LYDIA_CASHIER_CLAIM_LOST,
    message: 'The claim of this cashier operation was cleared meanwhile',
  });
}

/**
 * Whether one of `sealedNumbers` holds `phone`: `'same'` when one opens to it, `'unreadable'` when
 * one does not open (counted as holding the number, refused rather than risked), null when none
 * does. Empty slots are skipped. `open` answers null for a seal that does not open and logs that
 * itself, under its caller's tag. The ONE number match of the cashier steps and the Responsable's.
 */
export function numberHeldBy(
  sealedNumbers: Iterable<string | null>,
  phone: string,
  open: (sealed: string) => string | null
): 'same' | 'unreadable' | null {
  for (const sealed of sealedNumbers) {
    if (!sealed) continue;
    const held = open(sealed);
    if (held === null) return 'unreadable';
    if (held === phone) return 'same';
  }
  return null;
}

/** A claim token as a body carries it: a UUID, or null. */
export function claimTokenOf(value: unknown): string | null {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim())
    ? value.trim()
    : null;
}

/** An add sent and not recorded yet (`lydia_cashier_add_attempts`, migration 277). */
export interface LydiaAddAttempt {
  id: string;
  userId: string;
  phoneSealed: string;
  /** Lydia had read the number as holding nothing right before that add was sent. */
  readDone: boolean;
}

/** The traces of this Business whose sealed number `isNumber` says is the one asked about. */
export async function addAttemptsOfNumber(
  query: (sql: string, params: unknown[]) => Promise<unknown>,
  associationId: string,
  vendorToken: string,
  isNumber: (phoneSealed: string) => boolean
): Promise<LydiaAddAttempt[]> {
  const rows = (await query(
    `SELECT id, "userId", "phoneSealed", "readDone" FROM lydia_cashier_add_attempts
      WHERE "associationId" = $1 AND "vendorToken" = $2`,
    [associationId, vendorToken]
  )) as LydiaAddAttempt[] | undefined;
  return (rows ?? []).filter((row) => isNumber(row.phoneSealed));
}

/**
 * Forgets every trace of a number a cashier row now records - whoever's, since the row tracks the
 * number from here. Called in the transaction of every record that writes a number.
 */
export async function endAddAttempts(
  query: (sql: string, params: unknown[]) => Promise<unknown>,
  associationId: string,
  vendorToken: string,
  isNumber: (phoneSealed: string) => boolean
): Promise<void> {
  const done = await addAttemptsOfNumber(query, associationId, vendorToken, isNumber);
  if (done.length === 0) return;
  await query(`DELETE FROM lydia_cashier_add_attempts WHERE id = ANY($1::uuid[])`, [
    done.map((row) => row.id),
  ]);
}
