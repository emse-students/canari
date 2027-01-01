import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { InjectRepository } from '@nestjs/typeorm';
import { firstValueFrom } from 'rxjs';
import type { EntityManager, Repository } from 'typeorm';
import { Association } from './entities/association.entity';
import {
  AssociationsService,
  LYDIA_CASHIER_PHONE_PURPOSE,
  LYDIA_RESPONSABLE_PHONE_LOCKED,
} from './associations.service';
import { LydiaCashierNotifier } from './lydia-payments-notifier.service';
import { isSecretBoxConfigured, openSecret, sealSecret } from '../common/secret-box';
import { sanitizeLog } from '../common/log.utils';
import type {
  LydiaCashierDeparturePort,
  LydiaCashierDepartureTrigger,
} from './lydia-cashier-departures.port';
import {
  CASHIER_DEPARTED_SQL,
  CURRENT_UNTRIED_SQL,
  PREVIOUS_UNTRIED_SQL,
  countCashierDebt,
  listLydiaCashiers,
  type LydiaCashierDebtReport,
  type LydiaCashierNumber,
  type LydiaCashierRole,
  type LydiaCashierView,
} from './lydia-cashiers-list';
import {
  LYDIA_CASHIERS_LIVE,
  LYDIA_CASHIER_IN_FLIGHT,
  LYDIA_CASHIER_NUMBER_CHANGED,
  LYDIA_CASHIER_PHONE_IN_USE,
  claimLost,
  claimTokenOf,
  clearClaim,
  confirmedOf,
  lockAssociation,
  numberHeldBy,
  writeClaim,
  addAttemptsOfNumber,
  endAddAttempts,
} from './lydia-cashier-claim';
import { bridgeJoinSql, managedVendorTokenSql } from './lydia-account-bridge';
import { AssociationPermissionFlag } from './entities/association-member.entity';
import {
  LYDIA_RESPONSABLE_HANDOVER_CASHIER_NUMBER,
  LYDIA_RESPONSABLE_HANDOVER_DISABLED,
  LYDIA_RESPONSABLE_HANDOVER_ENABLED,
  handoverOutcome,
  heirRefused,
  planHandover,
  type HandoverOutcome,
  type HandoverPlan,
} from './lydia-responsable-handover';
import { coreUrl } from '../internal/service-urls';
import { internalCoreRequestConfig } from '../internal/core-request';
import { describeHttpError } from '../common/http-error-log';
import { associationRefusal } from '../common/association-refusal-codes';
import { associationNotFoundBody } from '../common/refusal-codes';

/**
 * What a hand-over's record answers core: its outcome, and the number core removes next through the
 * verified path - `previous` (the old Responsable's, or an untracked heir's who left) or `current`
 * (a promoted cashier's who left) of row `cashierId` - or none.
 */
export interface HandoverRecordResult {
  outcome: HandoverOutcome;
  cashierId: string;
  remove: LydiaCashierNumber | null;
}

/** The `code` (400) of a cashier who is not a member of the association. */
export const LYDIA_CASHIER_NOT_A_MEMBER = 'LYDIA_CASHIER_NOT_A_MEMBER';
/** The `code` (409) of adding a member who already is a live cashier of the association. */
export const LYDIA_CASHIER_ALREADY_SET = 'LYDIA_CASHIER_ALREADY_SET';
/** The `code` (409) when the association has no CONFIRMED Responsable: no cashier step runs before one. */
export const LYDIA_CASHIER_NO_RESPONSABLE = 'LYDIA_CASHIER_NO_RESPONSABLE';
/** The `code` (409) of removing the Responsable's current number: it is managed by its own step. */
export const LYDIA_CASHIER_RESPONSABLE_NUMBER = 'LYDIA_CASHIER_RESPONSABLE_NUMBER';
/** The `code` (404) of a cashier row (or other number) that is not live on the current Business. */
export const LYDIA_CASHIER_NOT_FOUND = 'LYDIA_CASHIER_NOT_FOUND';
/** The `code` (409) of changing the Responsable's role: that is lot 2's step, never a role change. */
export const LYDIA_CASHIER_ROLE_FIXED = 'LYDIA_CASHIER_ROLE_FIXED';
/** core-service's `code` (409) of an association with no Business linked, reused for the cashier steps. */
export const LYDIA_NO_BUSINESS = 'LYDIA_NO_BUSINESS';
export {
  LYDIA_CASHIER_IN_FLIGHT,
  LYDIA_CASHIER_NUMBER_CHANGED,
  LYDIA_CASHIER_PHONE_IN_USE,
  LYDIA_CASHIERS_LIVE,
};

/** What a cashier phone must look like: E.164, no French trunk `0`, as core-service validated it. */
const E164_RE = /^\+(?!330)[1-9]\d{7,14}$/;

/**
 * The ceiling on keeping the sealed number of an erased cashier while Lydia has not confirmed its
 * removal (owner, 2026-12-28; register entry C23, the privacy policy says the same number).
 */
export const DETACHED_CASHIER_RETENTION_DAYS = 30;

/** The actor a departure's removal is recorded under: no manager pressed "Retirer". */
const DEPARTURE_ACTOR = 'departure';

/** One live cashier row whose person is no longer a member, and the numbers it owes Lydia. */
interface DepartedRow {
  id: string;
  /** NULL for a detached row (migration 260). */
  userId: string | null;
  role: LydiaCashierRole;
  hasPrevious: boolean;
  /** The current number is owed and was never recorded NOT confirmed (`CURRENT_UNTRIED_SQL`). */
  currentUntried: boolean;
  /** The other number was never recorded NOT confirmed (`PREVIOUS_UNTRIED_SQL`). */
  previousUntried: boolean;
}

/** What core-service answered to one removal asked for a departure. */
type CoreRemoval =
  | { kind: 'answered'; verified: boolean; held: number | null }
  /** core answered a typed refusal: by `removeCashier`'s contract, nothing changed at Lydia. */
  | { kind: 'refused'; status: number; detail: unknown }
  /** No answer: whether Lydia removed the number is unknown. */
  | { kind: 'unanswered'; detail: unknown };

/** A departure's number that its claim found no longer owed (row closed, or the person is back). */
class DepartureNotOwed extends Error {}

/** How long one erasure removal may take at core-service before it is given up (best effort). */
export const ERASURE_REVOKE_TIMEOUT_MS = 30_000;

/** What the call needs from this service, and the claim. */
export interface LydiaCashierRevokeTarget {
  vendorToken: string;
  cashierPhone: string;
  contextPhone: string;
  claimToken: string;
}

/** A live row as the checks read it, sealed phones included (never returned to a caller). */
interface LiveRow {
  id: string;
  /** NULL for a detached row (migration 260): it is nobody's membership. */
  userId: string | null;
  role: LydiaCashierRole;
  phoneSealed: string | null;
  previousPhoneSealed: string | null;
  confirmedAt: Date | null;
}

/** The live rows of a Business, LOCKED by the transaction that reads them. */
const LIVE_ROWS_SQL = `SELECT id, "userId", role, "phoneSealed", "previousPhoneSealed", "confirmedAt"
  FROM lydia_cashiers
 WHERE "associationId" = $1 AND "vendorToken" = $2 AND "removedAt" IS NULL
 ORDER BY id
 FOR UPDATE`;

function conflict(code: string, message: string): ConflictException {
  return new ConflictException({ statusCode: 409, code, message });
}

/** The claim token of a body, or the 400 that says it is missing. */
function requiredClaimToken(value: unknown): string {
  const token = claimTokenOf(value);
  if (!token) throw new BadRequestException(associationRefusal('CASHIER_CLAIM_TOKEN_REQUIRED'));
  return token;
}

/**
 * THE CASHIERS OF AN ASSOCIATION'S LYDIA BUSINESS BEYOND THE RESPONSABLE (Lydia enrolment lot 3):
 * the checks and the claim before core-service asks Lydia anything, the record of what Lydia
 * answered, and the removal before an account's erasure. Lydia itself is only ever called by
 * core-service; this service owns the rows, the sealed numbers and the one claim every cashier
 * operation of an association takes, the Responsable's step included (`lydia-cashier-claim.ts`) -
 * so two operations on the cashiers of one Business never reach Lydia together. Every claim is taken
 * in the transaction that LOCKS the rows its checks read and opens the numbers it answers, and every
 * record re-opens the number it acts on in its own locked transaction: an operation addressed to one
 * number never lands on another. Phones are never logged.
 */
@Injectable()
export class LydiaCashiersService implements OnModuleInit, LydiaCashierDeparturePort {
  private readonly logger = new Logger(LydiaCashiersService.name);

  constructor(
    @InjectRepository(Association)
    private readonly assoRepo: Repository<Association>,
    private readonly associations: AssociationsService,
    private readonly notifier: LydiaCashierNotifier,
    private readonly httpService: HttpService
  ) {}

  onModuleInit(): void {
    this.associations.registerCashierDepartures(this);
  }

  /**
   * A MEMBERSHIP THAT ENDED OWES ITS LYDIA RIGHTS (review of the 1.7.1 flip): every live row of
   * association `id`'s managed Business whose person is no longer a member (`CASHIER_DEPARTED_SQL`)
   * has its numbers removed through the SAME verified path a manager's "Retirer" takes - the claim
   * and its checks (`revokeTarget`), core's removal and `getpermission` re-read (0 rights = removed),
   * the locked record (`recordRevoke`: closed, or flagged NOT confirmed at ERROR, which the card
   * shows). A Tresorier or Vendeur owes every number; a Responsable only their other number - their
   * current one stays, the Business needs a manager - said at ERROR for `departedUserId` alone.
   *
   * Each number takes its own claim WITHOUT waiting and re-reads, under the association's lock,
   * that the row is live and its person still not a member: a row closed or a member back meanwhile
   * is no longer owed (debug). A busy claim leaves the number owed: the holder's own run re-reads the
   * debt before it ends, and a manager's step triggers it on release (`claim-released`). The run
   * re-reads the debt until nothing it has not attempted is left - it terminates because the set of
   * attempted numbers only grows. core's typed refusal changed nothing at Lydia; no answer leaves the
   * outcome unknown: both are recorded NOT confirmed, since the rights may still be there. Never throws.
   */
  async settleDepartures(
    id: string,
    trigger: LydiaCashierDepartureTrigger,
    departedUserId?: string
  ): Promise<void> {
    const where = `association ${sanitizeLog(id)}`;
    const attempted = new Set<string>();
    let first = true;
    for (;;) {
      let rows: DepartedRow[];
      try {
        rows = (await this.assoRepo.query(
          `SELECT c.id, c."userId", c.role, (c."previousPhoneSealed" IS NOT NULL) AS "hasPrevious",
                  ${CURRENT_UNTRIED_SQL} AS "currentUntried",
                  ${PREVIOUS_UNTRIED_SQL} AS "previousUntried"
             FROM lydia_cashiers c
             JOIN associations a ON a.id = c."associationId"
             ${bridgeJoinSql('a', 'b')}
            WHERE c."associationId" = $1 AND c."removedAt" IS NULL
              AND c."vendorToken" = ${managedVendorTokenSql('a', 'b')}
              AND ${CASHIER_DEPARTED_SQL}
              AND ($2::boolean = false OR c."detachedAt" IS NOT NULL)
            ORDER BY c."addedAt"`,
          [id, trigger === 'detached-sweep']
        )) as DepartedRow[];
      } catch (err: unknown) {
        this.logger.error(
          `[LYDIA-CASHIER] departure on ${where}: the cashier rows could not be read (${trigger}) - ` +
            `the debt stays owed`,
          describeHttpError(err as Error)
        );
        return;
      }
      if (first) {
        first = false;
        const kept = rows.find((r) => r.role === 'responsable' && r.userId === departedUserId);
        if (kept) {
          this.logger.error(
            `[LYDIA-CASHIER] departure on ${where}: the Responsable (row ` +
              `${sanitizeLog(kept.id).slice(0, 8)}) is no longer a member - their current number ` +
              `keeps every right at Lydia, the Business needs a new Responsable (a platform administrator)`
          );
        }
      }
      // The other number first: closing the row (its current number) clears it with the row. A
      // number already recorded NOT confirmed is asked again only by a new departure: a card read
      // or a release would otherwise call Lydia, and hold the claim, on every open (its flag is on
      // the card, and "Retirer" asks again).
      const retry = trigger === 'departure' || trigger === 'detached-sweep';
      const pending = rows
        .flatMap((row) => [
          ...(row.hasPrevious && (retry || row.previousUntried)
            ? [{ row, number: 'previous' as const }]
            : []),
          ...(row.role !== 'responsable' && (retry || row.currentUntried)
            ? [{ row, number: 'current' as const }]
            : []),
        ])
        .filter(({ row, number }) => !attempted.has(`${row.id}:${number}`));
      if (pending.length === 0) {
        if (attempted.size === 0) {
          this.logger.debug(`[LYDIA-CASHIER] departure on ${where}: nothing owed (${trigger})`);
        }
        return;
      }
      for (const { row, number } of pending) {
        attempted.add(`${row.id}:${number}`);
        await this.settleOneDeparture(id, row.id, number, trigger);
      }
    }
  }

  /** One owed number of a departed row, through the verified removal path; never throws. */
  private async settleOneDeparture(
    id: string,
    cashierId: string,
    number: LydiaCashierNumber,
    trigger: LydiaCashierDepartureTrigger
  ): Promise<void> {
    const what =
      `[LYDIA-CASHIER] departure on association ${sanitizeLog(id)}: row ` +
      `${sanitizeLog(cashierId).slice(0, 8)} (${number} number, ${trigger})`;
    let target: LydiaCashierRevokeTarget;
    try {
      target = await this.claimWithin(
        id,
        `departure removal (${number})`,
        async (_vendor, rows, manager) => {
          const row = rows.find((r) => r.id === cashierId);
          if (!row) throw new DepartureNotOwed('the row is no longer live');
          // Another run removed that number meanwhile (its record cleared it): nothing to ask.
          if (number === 'previous' && !row.previousPhoneSealed) {
            throw new DepartureNotOwed('the other number is already removed');
          }
          if (number === 'current' && row.role === 'responsable') {
            throw new DepartureNotOwed('the current number of a Responsable is kept');
          }
          const member = (await manager.query(
            `SELECT 1 FROM association_members WHERE "associationId" = $1 AND "userId" = $2`,
            [id, row.userId]
          )) as unknown[];
          if (member.length > 0) throw new DepartureNotOwed('the person is a member again');
          return this.revokeTarget(id, { cashierId, number }, rows);
        },
        { busyIsExpected: true }
      );
    } catch (err: unknown) {
      if (err instanceof DepartureNotOwed) {
        this.logger.debug(`${what}: no longer owed - ${err.message}`);
        return;
      }
      const code = (err as { response?: { code?: unknown } })?.response?.code;
      if (code === LYDIA_CASHIER_IN_FLIGHT) {
        // The holder's run re-reads the debt, or its release triggers it: still owed, by design.
        this.logger.log(`${what}: another cashier operation is in flight - still owed`);
      } else {
        this.logger.error(
          `${what}: refused before Lydia was asked (${typeof code === 'string' ? code : 'untyped'}) ` +
            `- still owed`,
          describeHttpError(err as Error)
        );
      }
      return;
    }
    const removal = await this.removeThroughCore(id, target, 'departure');
    if (removal.kind !== 'answered') {
      // The rights may still be there: recorded NOT confirmed below, so the card shows it.
      this.logger.warn(
        `${what}: ${
          removal.kind === 'refused'
            ? `core refused the removal (HTTP ${removal.status}) - nothing changed at Lydia`
            : 'core did not answer - the outcome at Lydia is unknown'
        }`,
        removal.detail
      );
    }
    const verified = removal.kind === 'answered' && removal.verified;
    try {
      await this.recordRevoke(id, {
        cashierId,
        number,
        verified,
        actorId: DEPARTURE_ACTOR,
        cashierPhone: target.cashierPhone,
        claimToken: target.claimToken,
      });
    } catch (err: unknown) {
      this.logger.error(
        `${what}: the outcome (verified=${verified}) could not be recorded - still owed`,
        describeHttpError(err as Error)
      );
      await this.releaseQuietly(id, target.claimToken, what);
    }
  }

  /**
   * Asks core-service's internal route for ONE verified removal (preconditions, Lydia's removal, the
   * `getpermission` re-read). An HTTP answer that is not 2xx is core's typed refusal, given before
   * anything changed at Lydia (`removeCashier` catches every failure once it asked); no answer at all
   * leaves the outcome unknown. Classified on the presence of an HTTP response, never on a message.
   * Logs nothing: the caller says what it does with each outcome.
   */
  private async removeThroughCore(
    associationId: string,
    target: LydiaCashierRevokeTarget,
    reason: 'departure'
  ): Promise<CoreRemoval> {
    try {
      const res = await firstValueFrom(
        this.httpService.post<{ verified: boolean; held: number | null }>(
          coreUrl('internal/lydia-cashiers/revoke'),
          {
            associationId,
            vendorToken: target.vendorToken,
            contextPhone: target.contextPhone,
            cashierPhone: target.cashierPhone,
            reason,
            claimToken: target.claimToken,
          },
          { ...internalCoreRequestConfig(), timeout: ERASURE_REVOKE_TIMEOUT_MS }
        )
      );
      return {
        kind: 'answered',
        verified: res.data?.verified === true,
        held: typeof res.data?.held === 'number' ? res.data.held : null,
      };
    } catch (err: unknown) {
      const status = (err as { response?: { status?: unknown } })?.response?.status;
      const detail = describeHttpError(err as Error);
      return typeof status === 'number'
        ? { kind: 'refused', status, detail }
        : { kind: 'unanswered', detail };
    }
  }

  /**
   * THE DAILY SWEEP OF DETACHED ROWS (migration 260, owner 2026-12-28): the cashier rows whose person's
   * account was erased while Lydia had not confirmed the removal of their number. (1) Every owed number
   * of each detached row is asked again through the verified removal path (`detached-sweep`): a
   * confirmation deletes the row (`recordRevoke`) - the proof that ends it. (2) The hard ceiling: a row
   * detached more than {@link DETACHED_CASHIER_RETENTION_DAYS} days ago is deleted anyway, sealed
   * number included, and said at ERROR naming the ASSOCIATION (never a person: none is left) so a human
   * removes the number in the Lydia console. A row already closed is deleted without noise. Never throws.
   */
  async sweepDetached(): Promise<{ retried: number; expired: number; closed: number }> {
    this.logger.debug('[LYDIA-CASHIER] detached sweep: starting');
    let associationIds: string[] = [];
    try {
      const rows = (await this.assoRepo.query(
        `SELECT DISTINCT "associationId" FROM lydia_cashiers
          WHERE "detachedAt" IS NOT NULL AND "removedAt" IS NULL`
      )) as Array<{ associationId: string }>;
      associationIds = rows.map((r) => r.associationId);
    } catch (err: unknown) {
      this.logger.error(
        '[LYDIA-CASHIER] detached sweep: the detached rows could not be read - none retried today',
        describeHttpError(err as Error)
      );
    }
    for (const id of associationIds) {
      try {
        await this.settleDepartures(id, 'detached-sweep');
      } catch (err: unknown) {
        this.logger.error(
          `[LYDIA-CASHIER] detached sweep: the retry on association ${sanitizeLog(id)} failed`,
          describeHttpError(err as Error)
        );
      }
    }
    let expired = 0;
    let closed = 0;
    try {
      const raw = (await this.assoRepo.query(
        `DELETE FROM lydia_cashiers
          WHERE "detachedAt" IS NOT NULL
            AND ("removedAt" IS NOT NULL OR "detachedAt" < now() - ($1::int * interval '1 day'))
        RETURNING "associationId", ("removedAt" IS NULL) AS owed`,
        [DETACHED_CASHIER_RETENTION_DAYS]
      )) as unknown[];
      const deleted = (Array.isArray(raw[0]) ? raw[0] : raw) as Array<{
        associationId: string;
        owed: boolean;
      }>;
      const owedByAssociation = new Map<string, number>();
      for (const row of deleted) {
        if (row.owed === true) {
          owedByAssociation.set(
            row.associationId,
            (owedByAssociation.get(row.associationId) ?? 0) + 1
          );
          expired++;
        } else {
          closed++;
        }
      }
      for (const [associationId, count] of owedByAssociation) {
        this.logger.error(
          `[AUDIT] [LYDIA] a detached cashier row of association ${sanitizeLog(associationId)} ` +
            `expired after ${DETACHED_CASHIER_RETENTION_DAYS} days without Lydia confirming the ` +
            `removal (${count} row(s) deleted, sealed number included): a number may still be a ` +
            `cashier of that Business - remove it in the Lydia console`
        );
      }
    } catch (err: unknown) {
      this.logger.error(
        '[LYDIA-CASHIER] detached sweep: the expired rows could not be deleted - the ceiling is not enforced today',
        describeHttpError(err as Error)
      );
    }
    // The same ceiling for the add attempts nobody retried (migration 277): forgetting one only makes
    // its retry answer 409 again, the safe side.
    try {
      await this.assoRepo.query(
        `DELETE FROM lydia_cashier_add_attempts
          WHERE "attemptedAt" < now() - ($1::int * interval '1 day')`,
        [DETACHED_CASHIER_RETENTION_DAYS]
      );
    } catch (err: unknown) {
      this.logger.error(
        '[LYDIA-CASHIER] detached sweep: the old add attempts could not be deleted - the ceiling is not enforced today',
        describeHttpError(err as Error)
      );
    }
    this.logger.log(
      `[LYDIA-CASHIER] detached sweep: associations=${associationIds.length} expired=${expired} closedDeleted=${closed}`
    );
    return { retried: associationIds.length, expired, closed };
  }

  /** The platform's cashier debt (flagged and departed rows, per association), ids and counts only. */
  async cashierDebt(): Promise<LydiaCashierDebtReport> {
    return countCashierDebt((sql, params) => this.assoRepo.query(sql, params));
  }

  /**
   * Whether association `id`'s claim still carries `claimToken`: core-service asks it right BEFORE
   * it sends Lydia a removal on a departure's or an erasure's behalf, so a removal that outlived
   * social's wait (`ERASURE_REVOKE_TIMEOUT_MS`, the claim then released and possibly re-taken by a
   * re-add of the same number) is not sent (the fence narrows that window, it does not close it). Read only.
   */
  async claimIsHeld(id: string, claimToken: string): Promise<boolean> {
    const rows: unknown[] = await this.assoRepo.query(
      `SELECT 1 FROM associations WHERE id = $1 AND "lydiaCashierClaimToken" = $2::uuid`,
      [id, claimToken]
    );
    const held = rows.length > 0;
    this.logger.debug(
      `[LYDIA-CASHIER] claim check on association ${sanitizeLog(id)}: ${held ? 'held' : 'NOT held'}`
    );
    return held;
  }

  /** Releases claim `claimToken` of association `id`; a failure is said, never thrown. */
  private async releaseQuietly(id: string, claimToken: string, what: string): Promise<void> {
    try {
      await this.release(id, claimToken);
    } catch (err: unknown) {
      this.logger.error(
        `${what}: the claim could not be released - a global admin clears it`,
        describeHttpError(err as Error)
      );
    }
  }

  /** Opens a sealed number of association `id`; null (said at ERROR) when the seal does not open. */
  private open(id: string, sealed: string | null, what: string): string | null {
    if (!sealed) return null;
    try {
      return openSecret(LYDIA_CASHIER_PHONE_PURPOSE, id, sealed);
    } catch (err: unknown) {
      this.logger.error(
        `[LYDIA-CASHIER] ${what} of association ${sanitizeLog(id)} cannot be opened - counted as ` +
          `holding this number: ` +
          `${err instanceof Error ? err.name : String(err)}`
      );
      return null;
    }
  }

  /**
   * The CONFIRMED Responsable's row and current number, opened. The typed 409
   * `LYDIA_CASHIER_NO_RESPONSABLE` when there is none (or it is not confirmed), a 503 when its seal does
   * not open.
   */
  private confirmedResponsableOrThrow(
    id: string,
    rows: LiveRow[]
  ): { row: LiveRow; phone: string } {
    const responsable = rows.find((row) => row.role === 'responsable' && row.confirmedAt != null);
    if (!responsable) {
      this.logger.warn(`[LYDIA-CASHIER] refused on ${sanitizeLog(id)}: no confirmed Responsable`);
      throw conflict(
        LYDIA_CASHIER_NO_RESPONSABLE,
        'The Responsable must be confirmed by Lydia first'
      );
    }
    const phone = this.open(id, responsable.phoneSealed, "the Responsable's number");
    if (!phone)
      throw new ServiceUnavailableException(associationRefusal('RESPONSABLE_NUMBER_UNREADABLE'));
    return { row: responsable, phone };
  }

  /**
   * THE claim of a cashier operation, in ONE transaction: the association row is locked, its
   * Business read (`LYDIA_NO_BUSINESS` when none), the live rows of that Business locked and handed
   * to `check` - whose typed refusals come first - and only then the claim written with a new token
   * (the typed 409 `LYDIA_CASHIER_IN_FLIGHT` while another operation holds it). What `check` read
   * and opened is therefore what the operation acts on. Answers `check`'s result, the Business and
   * the token.
   */
  private async claimWithin<T extends object>(
    id: string,
    what: string,
    check: (vendorToken: string, rows: LiveRow[], manager: EntityManager) => T | Promise<T>,
    opts: { busyIsExpected?: boolean } = {}
  ): Promise<T & { vendorToken: string; claimToken: string }> {
    return this.assoRepo.manager.transaction(async (manager: EntityManager) => {
      const asso = await lockAssociation(manager, id);
      if (!asso) throw new NotFoundException(associationNotFoundBody());
      if (!asso.vendorToken) {
        this.logger.warn(
          `[LYDIA-CASHIER] ${what} refused on ${sanitizeLog(id)}: no Business linked`
        );
        throw conflict(LYDIA_NO_BUSINESS, 'No Lydia Business is linked to this association');
      }
      const rows = (await manager.query(LIVE_ROWS_SQL, [id, asso.vendorToken])) as LiveRow[];
      const result = await check(asso.vendorToken, rows, manager);
      if (asso.claimed) {
        // A departure's removal meets a busy claim by design (the holder's release triggers it
        // again): said at debug there, at WARN for a manager's step.
        const line = `[LYDIA-CASHIER] ${what} refused on ${sanitizeLog(id)}: another cashier operation is in flight`;
        if (opts.busyIsExpected) this.logger.debug(line);
        else this.logger.warn(line);
        throw conflict(LYDIA_CASHIER_IN_FLIGHT, 'Another cashier operation is in flight');
      }
      const claimToken = await writeClaim(manager, id);
      this.logger.log(`[LYDIA-CASHIER] ${what} claimed on association ${sanitizeLog(id)}`);
      return { ...result, vendorToken: asso.vendorToken, claimToken };
    });
  }

  /**
   * Releases the claim after an outcome core-service knows, when it still carries `claimToken`;
   * never on an unknown add. Answers whether it was released.
   */
  async release(id: string, claimToken: string): Promise<boolean> {
    const released = await clearClaim((s, p) => this.assoRepo.query(s, p), id, claimToken);
    if (released) {
      this.logger.log(`[LYDIA-CASHIER] claim released on association ${sanitizeLog(id)}`);
    } else {
      this.logger.warn(
        `[LYDIA-CASHIER] release on association ${sanitizeLog(id)} ignored: the claim no longer ` +
          `carries that token`
      );
    }
    return released;
  }

  /**
   * The checks and claim before Lydia is asked to add `userId` (number `phone`) as a `role`: a
   * Business is linked (`LYDIA_NO_BUSINESS`), the person is a member (`LYDIA_CASHIER_NOT_A_MEMBER`)
   * and not already a live cashier (`LYDIA_CASHIER_ALREADY_SET`), a confirmed Responsable exists
   * (`LYDIA_CASHIER_NO_RESPONSABLE`: no cashier is added before one), and the number is not
   * one a live row holds (`LYDIA_CASHIER_PHONE_IN_USE`).
   * A row whose seal does not open counts as holding the number - refused rather than risked.
   */
  async claimAdd(
    id: string,
    input: { userId: string; phone: string; role: string }
  ): Promise<{ vendorToken: string; claimToken: string; attempted: boolean }> {
    this.logger.debug(`[LYDIA-CASHIER] add claim asked on ${sanitizeLog(id)}`);
    if (!E164_RE.test(input.phone) || (input.role !== 'tresorier' && input.role !== 'vendeur')) {
      this.logger.warn(`[LYDIA-CASHIER] add claim refused on ${sanitizeLog(id)}: malformed body`);
      throw new BadRequestException(associationRefusal('CASHIER_PHONE_AND_ROLE_REQUIRED'));
    }
    if (!(await this.associations.isMember(input.userId, id))) {
      this.logger.warn(`[LYDIA-CASHIER] add refused on ${sanitizeLog(id)}: not a member`);
      throw new BadRequestException({
        statusCode: 400,
        code: LYDIA_CASHIER_NOT_A_MEMBER,
        message: 'A cashier must be a member of the association',
      });
    }
    const claimed = await this.claimWithin(id, 'add', async (vendor, rows, manager) => {
      if (rows.some((row) => row.userId === input.userId)) {
        this.logger.warn(`[LYDIA-CASHIER] add refused on ${sanitizeLog(id)}: already a cashier`);
        throw conflict(LYDIA_CASHIER_ALREADY_SET, 'This member already is a cashier');
      }
      this.confirmedResponsableOrThrow(id, rows);
      const match = numberHeldBy(
        rows.flatMap((row) => [row.phoneSealed, row.previousPhoneSealed]),
        input.phone,
        (sealed) => this.open(id, sealed, 'a cashier number')
      );
      if (match) {
        this.logger.warn(
          `[LYDIA-CASHIER] add refused on ${sanitizeLog(id)}: the number is held by a live row` +
            (match === 'unreadable' ? ' (or its seal does not open)' : '')
        );
        throw conflict(LYDIA_CASHIER_PHONE_IN_USE, 'This number already is a cashier number');
      }
      // Only this member's own trace whose read showed nothing held lets the retry skip the read.
      const attempted = (await this.addAttemptsFor(manager, id, vendor, input.phone)).some(
        (trace) => trace.userId === input.userId && trace.readDone
      );
      if (attempted) {
        this.logger.log(
          `[LYDIA-CASHIER] add on ${sanitizeLog(id)}: Canari already sent an add for this number ` +
            `and no row followed - a retry, its rights may be Canari's own`
        );
      }
      return { attempted };
    });
    const { vendorToken, claimToken, attempted } = claimed;
    return { vendorToken, claimToken, attempted };
  }

  /** {@link addAttemptsOfNumber} inside a transaction; a seal that does not open matches nothing. */
  private addAttemptsFor(manager: EntityManager, id: string, vendorToken: string, phone: string) {
    return addAttemptsOfNumber(
      (sql, params) => manager.query(sql, params),
      id,
      vendorToken,
      (sealed) => this.open(id, sealed, 'an add attempt') === phone
    );
  }

  /** {@link endAddAttempts} inside a record's transaction. */
  private endAttempts(manager: EntityManager, id: string, vendorToken: string, phone: string) {
    return endAddAttempts(
      (sql, params) => manager.query(sql, params),
      id,
      vendorToken,
      (sealed) => this.open(id, sealed, 'an add attempt') === phone
    );
  }

  /**
   * THE DURABLE TRACE OF AN ADD ABOUT TO BE SENT: core calls it right before `business/addcashier`
   * (after the read showed nothing held, when `LYDIA_CASHIER_PRECHECK` is on), under the add's claim
   * (`LYDIA_CASHIER_CLAIM_LOST` otherwise, `LYDIA_BUSINESS_CHANGED` if the Business moved). It is what
   * lets a retry of an add that left no row overwrite the rights Canari itself granted. Written here and
   * not at the claim: a claim is taken before the read, and a number holding console rights must never
   * be traced. A trace is the member's AND the number's (`readDone` says whether the read ran). An
   * existing one keeps its own claim token, so a later refused retry cannot discard it - except that a
   * read which now showed nothing held upgrades an unread trace and takes it over. A failure throws: the add is then not sent. The phone is never logged.
   */
  async recordAddAttempt(
    id: string,
    input: {
      vendorToken: unknown;
      userId: unknown;
      phone: unknown;
      claimToken: unknown;
      readDone?: unknown;
    }
  ): Promise<void> {
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const vendorToken = text(input.vendorToken);
    const userId = text(input.userId);
    const phone = text(input.phone);
    const claimToken = requiredClaimToken(input.claimToken);
    const readDone = input.readDone === true;
    this.logger.debug(`[LYDIA-CASHIER] add attempt asked on ${sanitizeLog(id)}`);
    if (!vendorToken || !userId || !E164_RE.test(phone)) {
      this.logger.warn(`[LYDIA-CASHIER] add attempt refused on ${sanitizeLog(id)}: malformed body`);
      throw new BadRequestException(associationRefusal('CASHIER_PHONE_AND_ROLE_REQUIRED'));
    }
    if (!isSecretBoxConfigured()) {
      this.logger.error(
        `[LYDIA-CASHIER] add attempt refused on ${sanitizeLog(id)}: LYDIA_KEY_ENCRYPTION_SECRET is not configured`
      );
      throw new ServiceUnavailableException(
        associationRefusal('CASHIER_PHONE_STORAGE_NOT_CONFIGURED')
      );
    }
    await this.assoRepo.manager.transaction(async (manager: EntityManager) => {
      await this.lockForRecord(manager, id, vendorToken, claimToken, 'add attempt');
      const traces = await this.addAttemptsFor(manager, id, vendorToken, phone);
      const mine = traces.filter((trace) => trace.userId === userId);
      // The add about to be sent, read or not, may put THIS member's rights on the number: another
      // member's trace no longer proves the rights there are their own, so their retry reads again.
      const others = traces.filter((trace) => trace.userId !== userId && trace.readDone);
      if (others.length > 0) {
        await manager.query(
          `UPDATE lydia_cashier_add_attempts SET "readDone" = false WHERE id = ANY($1::uuid[])`,
          [others.map((trace) => trace.id)]
        );
        this.logger.log(
          `[LYDIA-CASHIER] ${others.length} add attempt(s) of another member must be read again on ${sanitizeLog(id)}`
        );
      }
      if (mine.length > 0) {
        if (!readDone || mine.some((trace) => trace.readDone)) return;
        await manager.query(
          `UPDATE lydia_cashier_add_attempts
              SET "readDone" = true, "claimToken" = $2::uuid, "attemptedAt" = now()
            WHERE id = ANY($1::uuid[])`,
          [mine.map((trace) => trace.id), claimToken]
        );
        this.logger.log(`[LYDIA-CASHIER] add attempt on ${sanitizeLog(id)} now read as clean`);
        return;
      }
      await manager.query(
        `INSERT INTO lydia_cashier_add_attempts
           ("associationId", "vendorToken", "userId", "phoneSealed", "claimToken", "readDone")
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          id,
          vendorToken,
          userId,
          sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, id, phone),
          claimToken,
          readDone,
        ]
      );
      this.logger.log(
        `[LYDIA-CASHIER] add attempt kept on ${sanitizeLog(id)} (phone ending ${phone.slice(-2)})`
      );
    });
  }

  /**
   * Forgets the trace this claim wrote, for an add core KNOWS changed nothing at Lydia (a typed
   * refusal). A trace an EARLIER claim wrote stays: that add may have taken effect.
   */
  async discardAddAttempt(id: string, claimToken: string): Promise<void> {
    try {
      await this.assoRepo.query(
        `DELETE FROM lydia_cashier_add_attempts WHERE "associationId" = $1 AND "claimToken" = $2::uuid`,
        [id, claimToken]
      );
      this.logger.debug(
        `[LYDIA-CASHIER] add attempt of a refused claim discarded on ${sanitizeLog(id)}`
      );
    } catch (err: unknown) {
      // The claim is released all the same; a kept trace lets one retry skip the read before it.
      this.logger.error(
        `[LYDIA-CASHIER] the add attempt of a refused claim could not be discarded on ${sanitizeLog(id)}`,
        describeHttpError(err as Error)
      );
    }
  }

  /**
   * The checks and claim before Lydia is asked to change cashier `cashierId`'s role (a re-add with
   * the new set): the row is live on the current Business (`LYDIA_CASHIER_NOT_FOUND`) and is not
   * the Responsable (`LYDIA_CASHIER_ROLE_FIXED`), and its number is not one of the Responsable's
   * (`LYDIA_CASHIER_PHONE_IN_USE`; a seal that does not open counts as one), and its person is still a
   * member (`LYDIA_CASHIER_NOT_A_MEMBER`, the claim released). Answers its number, opened, for the re-add.
   */
  async claimRoleChange(
    id: string,
    input: { cashierId: string; role: string }
  ): Promise<{ vendorToken: string; phone: string; userId: string; claimToken: string }> {
    if (input.role !== 'tresorier' && input.role !== 'vendeur') {
      throw new BadRequestException(associationRefusal('CASHIER_ROLE_INVALID'));
    }
    const claimed = await this.claimWithin(id, 'role change', (_vendor, rows) => {
      const row = rows.find((r) => r.id === input.cashierId);
      if (!row) {
        this.logger.warn(`[LYDIA-CASHIER] role change refused on ${sanitizeLog(id)}: no such row`);
        throw new NotFoundException({
          statusCode: 404,
          code: LYDIA_CASHIER_NOT_FOUND,
          message: 'No such cashier',
        });
      }
      if (row.role === 'responsable') {
        this.logger.warn(`[LYDIA-CASHIER] role change refused on ${sanitizeLog(id)}: Responsable`);
        throw conflict(LYDIA_CASHIER_ROLE_FIXED, "The Responsable's role is not changed here");
      }
      const phone = this.open(id, row.phoneSealed, "a cashier's number");
      if (!phone)
        throw new ServiceUnavailableException(associationRefusal('CASHIER_NUMBER_UNREADABLE'));
      const match = numberHeldBy(
        rows
          .filter((r) => r.role === 'responsable')
          .flatMap((r) => [r.phoneSealed, r.previousPhoneSealed]),
        phone,
        (sealed) => this.open(id, sealed, "a Responsable's number")
      );
      if (match) {
        this.logger.error(
          `[LYDIA-CASHIER] role change refused on ${sanitizeLog(id)}: the row's number is ` +
            `the Responsable's` +
            (match === 'unreadable' ? ' (or its seal does not open)' : '')
        );
        throw conflict(LYDIA_CASHIER_PHONE_IN_USE, 'This number is the Responsable number');
      }
      return { phone, userId: row.userId };
    });
    // A member who left keeps the row (and Lydia's rights) until a manager removes it; giving them
    // a role is never offered (review of the 1.7.1 flip). Read after the claim, released on refusal.
    if (!(await this.associations.isMember(claimed.userId, id))) {
      this.logger.warn(`[LYDIA-CASHIER] role change refused on ${sanitizeLog(id)}: not a member`);
      await this.release(id, claimed.claimToken);
      throw new BadRequestException({
        statusCode: 400,
        code: LYDIA_CASHIER_NOT_A_MEMBER,
        message: 'A cashier must be a member of the association',
      });
    }
    return claimed;
  }

  /**
   * THE CHECKS AND CLAIM BEFORE A HAND-OVER of the Responsable to member `userId` (number `phone`):
   * `planHandover` on the rows the claim locks, the target's membership read in the same
   * transaction - so the identity, the numbers and the membership checked are what the hand-over
   * acts on. Typed refusals first, then the claim (`LYDIA_CASHIER_IN_FLIGHT` while held). Answers
   * the Business, the claim token and the Responsable row being replaced.
   */
  async claimHandover(
    id: string,
    ask: { actorId: string; globalAdmin: boolean; userId: string; phone: string }
  ): Promise<HandoverPlan & { vendorToken: string; claimToken: string }> {
    this.logger.debug(`[LYDIA-CASHIER] Responsable hand-over claim asked on ${sanitizeLog(id)}`);
    this.assertHandoverEnabled(id, 'claim');
    if (!E164_RE.test(ask.phone) || !ask.userId || !ask.actorId) {
      this.logger.warn(
        `[LYDIA-CASHIER] hand-over claim refused on ${sanitizeLog(id)}: malformed body`
      );
      throw new BadRequestException(associationRefusal('CASHIER_ACTOR_USER_PHONE_REQUIRED'));
    }
    const claimed = await this.claimWithin(
      id,
      'Responsable hand-over',
      async (_vendor, rows, manager) => {
        const target = await this.membershipIn(manager, id, ask.userId);
        try {
          return planHandover(
            rows,
            ask,
            target,
            (sealed) => this.open(id, sealed, 'a cashier number'),
            {
              noResponsable: LYDIA_CASHIER_NO_RESPONSABLE,
              notAMember: LYDIA_CASHIER_NOT_A_MEMBER,
              phoneLocked: LYDIA_RESPONSABLE_PHONE_LOCKED,
            }
          );
        } catch (err: unknown) {
          const code = (err as { response?: { code?: unknown } })?.response?.code;
          this.logger.warn(
            `[LYDIA-CASHIER] hand-over refused on ${sanitizeLog(id)}: ` +
              `${typeof code === 'string' ? code : 'untyped'}`
          );
          throw err;
        }
      }
    );
    this.logger.log(
      `[LYDIA-CASHIER] hand-over of the Responsable claimed on ${sanitizeLog(id)} ` +
        `(asked by ${sanitizeLog(ask.actorId).slice(0, 8)}${ask.globalAdmin ? ', a platform admin' : ''}; ` +
        `${claimed.heirCashierId ? 'a cashier promoted' : claimed.retry ? 'a retry of the tracked number' : 'a new number'})`
    );
    return claimed;
  }

  /** The social switch of the hand-over (OFF, equal to core's): a spec opens it. */
  handoverEnabled(): boolean {
    return LYDIA_RESPONSABLE_HANDOVER_ENABLED;
  }

  /**
   * Defence in depth: core refuses a hand-over while its switch is off, and so does this service's
   * own route - a call that reached it anyway is a 409 `LYDIA_RESPONSABLE_HANDOVER_DISABLED`, WARN.
   */
  private assertHandoverEnabled(id: string, step: string): void {
    if (this.handoverEnabled()) return;
    this.logger.warn(
      `[LYDIA-CASHIER] hand-over ${step} refused on ${sanitizeLog(id)}: switched off`
    );
    throw conflict(
      LYDIA_RESPONSABLE_HANDOVER_DISABLED,
      'Handing the Responsable over is not open yet'
    );
  }

  /** The association's name, read in `manager`'s transaction (the heir's notice carries it). */
  private async nameIn(manager: EntityManager, id: string): Promise<string> {
    const rows = (await manager.query(`SELECT name FROM associations WHERE id = $1`, [
      id,
    ])) as Array<{ name: string | null }>;
    return rows[0]?.name ?? '';
  }

  /**
   * Whether `userId` is a member of association `id`, and holds MANAGE_PAYOUT_ACCOUNT there, read
   * in `manager`'s transaction. The member bitmask IS the whole rule for that flag:
   * `mayAct` grants it to no super-admin (`SUPER_ADMIN_EXCLUDED_FLAGS`), and the kinds that exclude
   * it hold no Lydia Business.
   */
  private async membershipIn(
    manager: EntityManager,
    id: string,
    userId: string
  ): Promise<{ isMember: boolean; managesPayout: boolean }> {
    const rows = (await manager.query(
      `SELECT permissions FROM association_members WHERE "associationId" = $1 AND "userId" = $2`,
      [id, userId]
    )) as Array<{ permissions: number }>;
    if (rows.length === 0) return { isMember: false, managesPayout: false };
    return {
      isMember: true,
      managesPayout:
        (Number(rows[0].permissions) & AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT) !== 0,
    };
  }

  /**
   * RECORDS A HAND-OVER Lydia answered (`confirmed`: its read-back showed the 13 rights), under the
   * claim `claimToken`, in ONE transaction that locks the association row and the live cashier rows:
   * the Business must still be `vendorToken` (`LYDIA_BUSINESS_CHANGED`), the target's membership is
   * re-read there, and so is the heir's own cashier row (a Tresorier or Vendeur PROMOTED in one step,
   * owner, 2026-11-20 - its number must still be the one Lydia was asked about). Then
   * (`handoverOutcome`):
   * - `handed-over`: the heir's cashier row (if any) and the old Responsable row are CLOSED and the
   *   target inserted as the live, confirmed Responsable, the old number moved to the new row's OTHER
   *   number - the slot every removal path, the departure debt and the delete/unlink guard already
   *   read - for core to remove next (`remove: 'previous'`). Close first, insert second: the partial
   *   unique indexes keep ONE live Responsable and one live row per member at every statement. With
   *   no old row left (an erasure took it meanwhile), the target is recorded alone, confirmed or not.
   * - `unconfirmed`: nothing moves. A promoted cashier's row is marked UNCONFIRMED (its rights are
   *   unknown now, as after a role change Lydia did not confirm); any other number is tracked as the
   *   OLD Responsable's other number, so the card names it and a retry or "Retirer" ends it.
   * - `target-left` (no longer a member) and `heir-ineligible` (MANAGE_PAYOUT_ACCOUNT taken away since
   *   the claim, re-read HERE): whatever Lydia answered, the same tracking and its removal next
   *   (`remove`) - the number may hold every right for someone who must not hold it. With no old
   *   Responsable left, no other Responsable number remains to remove it with, so the heir is
   *   RECORDED as the Responsable: a `target-left` one as a departed Responsable (a platform admin
   *   hands the role over, which removes it); a `heir-ineligible` one answered as recorded
   *   (`handed-over` or `unconfirmed`), the card naming the missing permission.
   * The claim is cleared in the same transaction, and released on every typed refusal. The heir is
   * told by a bell row once the hand-over is made (no acceptance step, owner, 2026-11-20); the
   * association's name it carries is read INSIDE the transaction, so nothing after the commit can
   * fail the answer of a hand-over that happened. Answers the row and the number core removes next,
   * if any. The phone is never logged.
   */
  async recordHandover(
    id: string,
    input: {
      vendorToken: unknown;
      userId: unknown;
      phone: unknown;
      previousResponsableId: unknown;
      actorId: unknown;
      confirmed: unknown;
      claimToken: unknown;
    }
  ): Promise<HandoverRecordResult> {
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const vendorToken = text(input.vendorToken);
    const userId = text(input.userId);
    const phone = text(input.phone);
    const previousId = text(input.previousResponsableId);
    const actorId = text(input.actorId);
    const claimToken = requiredClaimToken(input.claimToken);
    let confirmed: boolean;
    try {
      this.assertHandoverEnabled(id, 'record');
      if (!vendorToken || !userId || !actorId || !previousId || !E164_RE.test(phone)) {
        this.logger.warn(
          `[LYDIA-CASHIER] hand-over record refused on ${sanitizeLog(id)}: malformed body`
        );
        throw new BadRequestException(associationRefusal('CASHIER_HANDOVER_FIELDS_REQUIRED'));
      }
      confirmed = confirmedOf(input.confirmed);
    } catch (err: unknown) {
      await this.release(id, claimToken);
      throw err;
    }
    if (!isSecretBoxConfigured()) {
      this.logger.error(
        `[LYDIA-CASHIER] hand-over record refused on ${sanitizeLog(id)}: LYDIA_KEY_ENCRYPTION_SECRET is not configured`
      );
      throw new ServiceUnavailableException(
        associationRefusal('CASHIER_PHONE_STORAGE_NOT_CONFIGURED')
      );
    }
    const sealed = sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, id, phone);
    const phoneEnd = phone.slice(-2);
    let result: HandoverRecordResult;
    /** The association's name for the heir's notice, read under the record's lock. */
    let assoName = '';
    // Set when the old Responsable row was gone and the heir recorded alone: said AFTER the commit,
    // so a rollback (a unique index) never leaves a line claiming a row that does not exist.
    let recordedAlone: string | null = null;
    try {
      result = await this.assoRepo.manager.transaction(async (manager: EntityManager) => {
        await this.lockForRecord(manager, id, vendorToken, claimToken, 'hand-over record');
        const previous: Array<{
          id: string;
          phoneSealed: string | null;
          phoneEnd: string | null;
          previousPhoneSealed: string | null;
        }> = await manager.query(
          `SELECT id, "phoneSealed", "phoneEnd", "previousPhoneSealed" FROM lydia_cashiers
            WHERE id = $1 AND "associationId" = $2 AND "vendorToken" = $3 AND role = 'responsable'
              AND "removedAt" IS NULL
            FOR UPDATE`,
          [previousId, id, vendorToken]
        );
        const heirRows: Array<{ id: string; phoneSealed: string | null }> = await manager.query(
          `SELECT id, "phoneSealed" FROM lydia_cashiers
            WHERE "associationId" = $1 AND "vendorToken" = $2 AND "userId" = $3
              AND role <> 'responsable' AND "removedAt" IS NULL
            FOR UPDATE`,
          [id, vendorToken, userId]
        );
        const heir = heirRows[0];
        if (heir && this.open(id, heir.phoneSealed, "the heir's cashier number") !== phone) {
          // The claim refused another number; only a cleared and retaken claim could reach this.
          this.logger.error(
            `[LYDIA-CASHIER] hand-over on ${sanitizeLog(id)} NOT recorded: the heir's cashier number ` +
              `changed meanwhile - the number ending ${phoneEnd} may hold rights at Lydia with no row`
          );
          throw conflict(
            LYDIA_RESPONSABLE_HANDOVER_CASHIER_NUMBER,
            "The heir's cashier number changed"
          );
        }
        const old = previous[0];
        const target = await this.membershipIn(manager, id, userId);
        const outcome = handoverOutcome(confirmed, target);
        const refused = heirRefused(outcome);
        const closeHeirRow = async () => {
          if (!heir) return;
          await manager.query(
            `UPDATE lydia_cashiers SET "removedAt" = now(), "phoneSealed" = NULL, "phoneEnd" = NULL,
                    "revokeUnconfirmedAt" = NULL
              WHERE id = $1`,
            [heir.id]
          );
        };
        const insertHeir = async (previousNumber: { sealed: string; end: string | null } | null) =>
          (
            (await manager.query(
              `INSERT INTO lydia_cashiers
                 ("associationId", "vendorToken", "userId", "phoneSealed", "phoneEnd", role,
                  "addedByUserId", "confirmedAt", "previousPhoneSealed", "previousPhoneEnd")
               VALUES ($1, $2, $3, $4, $5, 'responsable', $6, CASE WHEN $7 THEN now() END, $8, $9)
               RETURNING id`,
              [
                id,
                vendorToken,
                userId,
                sealed,
                phoneEnd,
                actorId,
                confirmed,
                previousNumber?.sealed ?? null,
                previousNumber?.end ?? null,
              ]
            )) as Array<{ id: string }>
          )[0].id;
        const done = async (r: HandoverRecordResult) => {
          await this.endAttempts(manager, id, vendorToken, phone);
          await clearClaim((s, p) => manager.query(s, p), id, claimToken);
          return r;
        };
        if (!old) {
          // No Responsable left to replace (an erasure removed the row meanwhile): the target IS the
          // Responsable now, as lot 2 records one - confirmed or not. Nothing else could hold the
          // number: a removal needs a Responsable number as its context, and none is left. So an heir
          // who lost MANAGE_PAYOUT_ACCOUNT is recorded too, and ANSWERED as recorded (handed over, or
          // unconfirmed) - never "not made" over a row that says otherwise; the card names the missing
          // permission (`withoutPayout`). A target who left is a departed Responsable, which only a
          // platform admin's hand-over ends: `target-left` stays the answer, the card says departed.
          const recorded: HandoverOutcome =
            outcome === 'heir-ineligible' ? (confirmed ? 'handed-over' : 'unconfirmed') : outcome;
          recordedAlone =
            outcome === 'target-left'
              ? ' (target-left): a platform admin hands the role over'
              : outcome === 'heir-ineligible'
                ? ` (${recorded}) WITHOUT MANAGE_PAYOUT_ACCOUNT: a manager grants it, or a ` +
                  'platform admin hands the role over'
                : '';
          if (recorded === 'handed-over') assoName = await this.nameIn(manager, id);
          await closeHeirRow();
          return done({ outcome: recorded, cashierId: await insertHeir(null), remove: null });
        }
        const trackedHere = this.open(
          id,
          old.previousPhoneSealed,
          "the Responsable's other number"
        );
        if (!heir && old.previousPhoneSealed && trackedHere !== phone) {
          // The claim refused this; only a cleared and retaken claim could reach it. Lydia holds the
          // asked number, which no row then names.
          this.logger.error(
            `[LYDIA-CASHIER] hand-over on ${sanitizeLog(id)} NOT recorded: the Responsable's other ` +
              `number changed meanwhile - the number ending ${phoneEnd} may be listed at Lydia with no row`
          );
          throw conflict(LYDIA_RESPONSABLE_PHONE_LOCKED, "The Responsable's other number changed");
        }
        if (outcome === 'handed-over') {
          if (!old.phoneSealed) {
            this.logger.error(
              `[LYDIA-CASHIER] hand-over on ${sanitizeLog(id)} NOT recorded: the Responsable row ` +
                `${sanitizeLog(old.id).slice(0, 8)} stores no number - the number ending ${phoneEnd} ` +
                `holds every right at Lydia with no row; the claim stays until a global admin clears it`
            );
            throw new ServiceUnavailableException(
              associationRefusal('RESPONSABLE_NUMBER_NOT_STORED')
            );
          }
          assoName = await this.nameIn(manager, id);
          await closeHeirRow();
          await manager.query(
            `UPDATE lydia_cashiers SET "removedAt" = now(), "phoneSealed" = NULL, "phoneEnd" = NULL,
                    "previousPhoneSealed" = NULL, "previousPhoneEnd" = NULL,
                    "revokeUnconfirmedAt" = NULL, "previousRevokeUnconfirmedAt" = NULL
              WHERE id = $1`,
            [old.id]
          );
          const cashierId = await insertHeir({ sealed: old.phoneSealed, end: old.phoneEnd });
          return done({ outcome, cashierId, remove: 'previous' });
        }
        const remove = refused;
        if (heir) {
          // A promoted cashier's number: its rights are unknown now (Lydia was asked for the 13).
          await manager.query(
            `UPDATE lydia_cashiers SET "confirmedAt" = NULL, "revokeUnconfirmedAt" = NULL
              WHERE id = $1`,
            [heir.id]
          );
          return done({ outcome, cashierId: heir.id, remove: remove ? 'current' : null });
        }
        if (!old.previousPhoneSealed) {
          await manager.query(
            `UPDATE lydia_cashiers
                SET "previousPhoneSealed" = $2, "previousPhoneEnd" = $3,
                    "previousRevokeUnconfirmedAt" = NULL
              WHERE id = $1`,
            [old.id, sealed, phoneEnd]
          );
        }
        return done({ outcome, cashierId: old.id, remove: remove ? 'previous' : null });
      });
    } catch (err: unknown) {
      if ((err as { code?: unknown })?.code === '23505') {
        this.logger.error(
          `[LYDIA-CASHIER] hand-over on ${sanitizeLog(id)} NOT recorded: a unique index refused ` +
            `it - the number ending ${phoneEnd} may be listed at Lydia with no row`
        );
        await this.release(id, claimToken);
        throw conflict(
          LYDIA_CASHIER_ALREADY_SET,
          'The cashiers changed meanwhile: a unique index refused the hand-over record'
        );
      }
      if (err instanceof ConflictException || err instanceof NotFoundException) {
        await this.release(id, claimToken);
      }
      throw err;
    }
    if (recordedAlone !== null) {
      this.logger.error(
        `[LYDIA-CASHIER] hand-over on ${sanitizeLog(id)}: the old Responsable row was gone - ` +
          `the new one was recorded alone` +
          recordedAlone
      );
    }
    const audit =
      `Lydia Responsable hand-over on association ${sanitizeLog(id)}: to user ` +
      `${sanitizeLog(userId).slice(0, 8)}, phone ending ${phoneEnd}, by ` +
      `${sanitizeLog(actorId).slice(0, 8)} - ${result.outcome}`;
    if (result.outcome === 'handed-over') {
      this.logger.log(
        `[AUDIT] ${audit}` +
          (result.remove ? '; the old number is removed next' : '; no old Responsable left')
      );
      // Never throws (the notifier logs its own failure): the hand-over is committed.
      if (confirmed) await this.notifier.tellResponsable({ id, name: assoName }, userId);
    } else if (result.outcome === 'unconfirmed') {
      this.logger.error(
        `[AUDIT] ${audit}: Lydia did not confirm the rights - the Responsable is unchanged unless ` +
          `none was left; the number is tracked for a retry or a removal`
      );
    } else {
      this.logger.warn(
        `[AUDIT] ${audit}: the new holder ` +
          (result.outcome === 'target-left'
            ? 'left meanwhile'
            : 'no longer manages the payout account') +
          (result.remove
            ? ' - not recorded as the Responsable; their number is tracked and removed next'
            : ' - recorded as a DEPARTED Responsable (no old Responsable was left to keep): a ' +
              'platform admin hands the role over, which removes the number')
      );
    }
    return result;
  }

  /**
   * Records what Lydia answered to an add (`cashierId` absent) or a role change (`cashierId`),
   * under the operation's claim (`claimToken`; `LYDIA_CASHIER_CLAIM_LOST` when the association's
   * claim no longer carries it). `confirmed` - an explicit boolean (`LYDIA_CASHIER_CONFIRMED_REQUIRED`)
   * - is true when the read-back showed exactly the role's rights; UNCONFIRMED otherwise (Lydia holds
   * a cashier anyway). ONE transaction, the association row and the cashier row locked: the Business
   * must still be `vendorToken` (`LYDIA_BUSINESS_CHANGED`); a role change applies only while the
   * row's number is still `phone` (`LYDIA_CASHIER_NUMBER_CHANGED`) and clears a removal flag (the
   * number holds the new role's rights again); a concurrent add of the same member is refused by the
   * one-live-row-per-member index (`LYDIA_CASHIER_ALREADY_SET`, never a 500). Releases the claim in
   * the same transaction, and on every typed refusal. A NEW cashier confirmed by Lydia is told by a
   * bell row (`LydiaCashierNotifier`, switched off until the floor version).
   */
  async record(
    id: string,
    input: {
      vendorToken: unknown;
      userId: unknown;
      phone: unknown;
      role: unknown;
      addedByUserId: unknown;
      confirmed: unknown;
      cashierId?: unknown;
      claimToken: unknown;
    }
  ): Promise<LydiaCashierView> {
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const vendorToken = text(input.vendorToken);
    const userId = text(input.userId);
    const phone = text(input.phone);
    const role = text(input.role);
    const addedBy = text(input.addedByUserId);
    const cashierId = text(input.cashierId);
    const claimToken = requiredClaimToken(input.claimToken);
    let confirmed: boolean;
    try {
      if (
        !vendorToken ||
        !userId ||
        !addedBy ||
        !E164_RE.test(phone) ||
        (role !== 'tresorier' && role !== 'vendeur')
      ) {
        this.logger.warn(`[LYDIA-CASHIER] record refused on ${sanitizeLog(id)}: malformed body`);
        throw new BadRequestException(associationRefusal('CASHIER_ADD_WITH_ROLE_FIELDS_REQUIRED'));
      }
      confirmed = confirmedOf(input.confirmed);
    } catch (err: unknown) {
      // A malformed record is a typed outcome too: its claim is released, never left stuck.
      await this.release(id, claimToken);
      throw err;
    }
    if (!isSecretBoxConfigured()) {
      this.logger.error(
        `[LYDIA-CASHIER] record refused on ${sanitizeLog(id)}: LYDIA_KEY_ENCRYPTION_SECRET is not configured`
      );
      throw new ServiceUnavailableException(
        associationRefusal('CASHIER_PHONE_STORAGE_NOT_CONFIGURED')
      );
    }
    let rowId = cashierId;
    try {
      await this.assoRepo.manager.transaction(async (manager: EntityManager) => {
        await this.lockForRecord(manager, id, vendorToken, claimToken, 'record');
        if (cashierId) {
          const rows: Array<{ phoneSealed: string | null }> = await manager.query(
            `SELECT "phoneSealed" FROM lydia_cashiers
              WHERE id = $1 AND "associationId" = $2 AND "removedAt" IS NULL
                AND role <> 'responsable'
              FOR UPDATE`,
            [cashierId, id]
          );
          if (rows.length === 0) {
            this.logger.warn(`[LYDIA-CASHIER] record refused on ${sanitizeLog(id)}: row gone`);
            throw new NotFoundException({
              statusCode: 404,
              code: LYDIA_CASHIER_NOT_FOUND,
              message: 'No such cashier',
            });
          }
          this.assertSameNumber(id, rows[0].phoneSealed, phone, 'role change');
          await manager.query(
            `UPDATE lydia_cashiers
                SET role = $3, "confirmedAt" = CASE WHEN $4 THEN now() END,
                    "revokeUnconfirmedAt" = NULL,
                    "addedByUserId" = $5, "addedAt" = now()
              WHERE id = $1 AND "associationId" = $2`,
            [cashierId, id, role, confirmed, addedBy]
          );
        } else {
          const inserted: Array<{ id: string }> = await manager.query(
            `INSERT INTO lydia_cashiers
               ("associationId", "vendorToken", "userId", "phoneSealed", "phoneEnd", role,
                "addedByUserId", "confirmedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $8 THEN now() END)
             RETURNING id`,
            [
              id,
              vendorToken,
              userId,
              sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, id, phone),
              phone.slice(-2),
              role,
              addedBy,
              confirmed,
            ]
          );
          rowId = inserted[0].id;
        }
        // The row tracks the number now; the traces of it have done their work.
        await this.endAttempts(manager, id, vendorToken, phone);
        await clearClaim((s, p) => manager.query(s, p), id, claimToken);
      });
    } catch (err: unknown) {
      if ((err as { code?: unknown })?.code === '23505') {
        this.logger.warn(
          `[LYDIA-CASHIER] record refused on ${sanitizeLog(id)}: a concurrent add of the same member won`
        );
        await this.release(id, claimToken);
        throw conflict(LYDIA_CASHIER_ALREADY_SET, 'This member already is a cashier');
      }
      if (err instanceof ConflictException || err instanceof NotFoundException) {
        await this.release(id, claimToken);
      }
      throw err;
    }
    const audit =
      `Lydia cashier ${cashierId ? 'role changed' : 'added'} on association ${sanitizeLog(id)}: ` +
      `user ${sanitizeLog(userId).slice(0, 8)} as ${role}, phone ending ${phone.slice(-2)}, by ` +
      `${sanitizeLog(addedBy).slice(0, 8)}`;
    if (confirmed) {
      this.logger.log(`[AUDIT] ${audit}`);
      if (!cashierId) {
        const asso: Array<{ name: string }> = await this.assoRepo.query(
          `SELECT name FROM associations WHERE id = $1`,
          [id]
        );
        await this.notifier.tellAdded({ id, name: asso[0]?.name ?? '' }, userId);
      }
    } else {
      this.logger.error(`[AUDIT] ${audit} - UNCONFIRMED: Lydia did not confirm the rights`);
    }
    const view = (
      await listLydiaCashiers((s, p) => this.assoRepo.query(s, p), id, vendorToken)
    ).find((row) => row.id === rowId);
    if (!view) throw new Error('the cashier row just written cannot be read back');
    return view;
  }

  /**
   * The association-row checks every record makes in its transaction: the row exists and is
   * locked, its claim carries `claimToken` (`LYDIA_CASHIER_CLAIM_LOST`, at ERROR: Lydia may have
   * changed something this record then does not keep), and its Business is `vendorToken` when
   * given (`LYDIA_BUSINESS_CHANGED`).
   */
  private async lockForRecord(
    manager: EntityManager,
    id: string,
    vendorToken: string | null,
    claimToken: string,
    what: string
  ): Promise<void> {
    const asso = await lockAssociation(manager, id);
    if (!asso) throw new NotFoundException(associationNotFoundBody());
    if (asso.claimToken !== claimToken) {
      this.logger.error(
        `[LYDIA-CASHIER] ${what} refused on ${sanitizeLog(id)}: the claim no longer carries its ` +
          `token - Lydia's answer is not recorded`
      );
      throw claimLost();
    }
    if (vendorToken !== null && asso.vendorToken !== vendorToken) {
      this.logger.warn(`[LYDIA-CASHIER] ${what} refused on ${sanitizeLog(id)}: Business changed`);
      throw conflict('LYDIA_BUSINESS_CHANGED', 'The Lydia Business of this association changed');
    }
  }

  /**
   * Refuses (`LYDIA_CASHIER_NUMBER_CHANGED`, at ERROR) unless `sealed`, opened HERE inside the
   * locked transaction, is `phone`: what Lydia was asked about is recorded on that number only.
   */
  private assertSameNumber(id: string, sealed: string | null, phone: string, what: string): void {
    if (this.open(id, sealed, 'the number acted on') === phone) return;
    this.logger.error(
      `[LYDIA-CASHIER] ${what} on ${sanitizeLog(id)} NOT recorded: the row no longer holds the ` +
        `number Lydia was asked about`
    );
    throw conflict(
      LYDIA_CASHIER_NUMBER_CHANGED,
      'The cashier number changed while Lydia was being asked'
    );
  }

  /**
   * The checks and claim before Lydia is asked to remove a number of row `cashierId`: `current`
   * (the row's own number) or `previous` (a Responsable's OTHER number). The row must be live on
   * the current Business (`LYDIA_CASHIER_NOT_FOUND`, also for a `previous` that is not there); the
   * Responsable's CURRENT number is never removed, by its own row or through another row holding the
   * same number (`LYDIA_CASHIER_RESPONSABLE_NUMBER`); the association must have a
   * CONFIRMED Responsable (`LYDIA_CASHIER_NO_RESPONSABLE`). The numbers the removal needs are opened inside
   * the transaction that locks the rows and takes the claim, and answered for core-service alone with
   * the claim token; a seal that does not open is a 503, nothing claimed.
   */
  async claimRevoke(
    id: string,
    input: { cashierId: string; number: LydiaCashierNumber }
  ): Promise<LydiaCashierRevokeTarget> {
    this.logger.debug(`[LYDIA-CASHIER] revoke claim asked on ${sanitizeLog(id)} (${input.number})`);
    return this.claimWithin(id, `revoke (${input.number})`, (_vendor, rows) =>
      this.revokeTarget(id, input, rows)
    );
  }

  /**
   * The checks of a removal, on the rows `claimWithin` locked: the number exists on a live row, is
   * not the Responsable's current one (by role and by value), and a confirmed Responsable gives the
   * context number. Answers the two numbers opened. Shared by a manager's "Retirer" and a departure.
   */
  private revokeTarget(
    id: string,
    input: { cashierId: string; number: LydiaCashierNumber },
    rows: LiveRow[]
  ): { cashierPhone: string; contextPhone: string } {
    const row = rows.find((r) => r.id === input.cashierId);
    if (!row || (input.number === 'previous' && !row.previousPhoneSealed)) {
      this.logger.warn(`[LYDIA-CASHIER] revoke refused on ${sanitizeLog(id)}: no such number`);
      throw new NotFoundException({
        statusCode: 404,
        code: LYDIA_CASHIER_NOT_FOUND,
        message: 'No such cashier',
      });
    }
    if (input.number === 'current' && row.role === 'responsable') {
      this.logger.warn(
        `[LYDIA-CASHIER] revoke refused on ${sanitizeLog(id)}: the Responsable's current number`
      );
      throw conflict(
        LYDIA_CASHIER_RESPONSABLE_NUMBER,
        "The Responsable's current number is not removed"
      );
    }
    const responsable = this.confirmedResponsableOrThrow(id, rows);
    const cashierPhone = this.open(
      id,
      input.number === 'previous' ? row.previousPhoneSealed : row.phoneSealed,
      'the number to remove'
    );
    if (!cashierPhone)
      throw new ServiceUnavailableException(associationRefusal('NUMBER_UNREADABLE'));
    if (cashierPhone === responsable.phone) {
      this.logger.error(
        `[LYDIA-CASHIER] revoke refused on ${sanitizeLog(id)}: the number to remove is the ` +
          `Responsable's current number`
      );
      throw conflict(
        LYDIA_CASHIER_RESPONSABLE_NUMBER,
        "The Responsable's current number is not removed"
      );
    }
    return { cashierPhone, contextPhone: responsable.phone };
  }

  /**
   * Records a removal's outcome under its claim and releases it, in ONE transaction locking the
   * association row and the cashier row: the claim must carry `claimToken`
   * (`LYDIA_CASHIER_CLAIM_LOST`), and the row's `number` must still be `cashierPhone`, opened here
   * (`LYDIA_CASHIER_NUMBER_CHANGED`: nothing is written about another number). `verified` (Lydia's
   * re-read showed 0 rights): `current` closes the row (`removedAt`, every phone and phone ending
   * cleared, as the unlink does), `previous` clears the other number. Not verified: the row stays
   * live and is FLAGGED (`revokeUnconfirmedAt` / `previousRevokeUnconfirmedAt`, migration 119) - ERROR.
   */
  async recordRevoke(
    id: string,
    input: {
      cashierId: string;
      number: LydiaCashierNumber;
      verified: boolean;
      actorId: string;
      cashierPhone: string;
      claimToken: string;
    }
  ): Promise<void> {
    const sql =
      input.number === 'current'
        ? input.verified
          ? `UPDATE lydia_cashiers SET "removedAt" = now(), "phoneSealed" = NULL, "phoneEnd" = NULL,
                    "previousPhoneSealed" = NULL, "previousPhoneEnd" = NULL,
                    "revokeUnconfirmedAt" = NULL, "previousRevokeUnconfirmedAt" = NULL
              WHERE id = $1 AND "associationId" = $2 RETURNING id`
          : `UPDATE lydia_cashiers SET "revokeUnconfirmedAt" = now()
              WHERE id = $1 AND "associationId" = $2 RETURNING id`
        : input.verified
          ? `UPDATE lydia_cashiers SET "previousPhoneSealed" = NULL, "previousPhoneEnd" = NULL,
                    "previousRevokeUnconfirmedAt" = NULL
              WHERE id = $1 AND "associationId" = $2 RETURNING id`
          : `UPDATE lydia_cashiers SET "previousRevokeUnconfirmedAt" = now()
              WHERE id = $1 AND "associationId" = $2 RETURNING id`;
    const audit =
      `Lydia cashier removal on association ${sanitizeLog(id)}: row ` +
      `${sanitizeLog(input.cashierId).slice(0, 8)} (${input.number} number), by ` +
      `${sanitizeLog(input.actorId).slice(0, 8)}`;
    try {
      await this.assoRepo.manager.transaction(async (manager: EntityManager) => {
        await this.lockForRecord(manager, id, null, input.claimToken, 'removal record');
        const rows: Array<{ phoneSealed: string | null; previousPhoneSealed: string | null }> =
          await manager.query(
            `SELECT "phoneSealed", "previousPhoneSealed" FROM lydia_cashiers
              WHERE id = $1 AND "associationId" = $2 AND "removedAt" IS NULL FOR UPDATE`,
            [input.cashierId, id]
          );
        if (rows.length === 0) {
          this.logger.warn(`[AUDIT] ${audit} - the row was no longer live, nothing written`);
        } else {
          this.assertSameNumber(
            id,
            input.number === 'previous' ? rows[0].previousPhoneSealed : rows[0].phoneSealed,
            input.cashierPhone,
            'removal'
          );
          await manager.query(sql, [input.cashierId, id]);
          if (input.verified) {
            this.logger.log(`[AUDIT] ${audit} - confirmed by Lydia (0 rights)`);
            // A DETACHED row (its person erased, migration 260) was kept only until this proof: once
            // closed it names nobody and holds no number, so it goes now.
            const goneRaw = (await manager.query(
              `DELETE FROM lydia_cashiers
                WHERE id = $1 AND "associationId" = $2 AND "detachedAt" IS NOT NULL
                  AND "removedAt" IS NOT NULL
                RETURNING id`,
              [input.cashierId, id]
            )) as unknown[];
            // A raw DELETE answers `[rows, count]`; a driver double may answer the rows themselves.
            const gone = Array.isArray(goneRaw[0]) ? (goneRaw[0] as unknown[]) : goneRaw;
            if (gone.length > 0) {
              this.logger.log(`[AUDIT] ${audit} - the detached row is deleted: Lydia confirmed`);
            }
          } else {
            this.logger.error(
              `[AUDIT] ${audit} - NOT confirmed by Lydia: the row stays live, flagged; Lydia may still list that number`
            );
          }
        }
        await clearClaim((s, p) => manager.query(s, p), id, input.claimToken);
      });
    } catch (err: unknown) {
      if (err instanceof ConflictException) await this.release(id, input.claimToken);
      throw err;
    }
  }

  /**
   * BEFORE AN ACCOUNT'S ERASURE: asks Lydia (through core-service) to remove every number the
   * account's LIVE cashier rows hold, best effort - an unanswered or unconfirmed removal is logged
   * and the erasure goes on regardless. Per association it takes the cashier claim WITHOUT waiting
   * (another operation in flight: that association is skipped, at ERROR), so the numbers opened
   * under that lock are the numbers removed. A Responsable's own current number is never removed,
   * nor any number another live row holds; no row without a confirmed Responsable can be acted on -
   * all logged and left to the caller's ERROR audit line. Answers the rows (association and Business)
   * whose every number Lydia CONFIRMED removed, which the caller does not accuse. Never throws.
   */
  async revokeBeforeErasure(userId: string): Promise<Set<string>> {
    const who = sanitizeLog(userId).slice(0, 8);
    const cleared = new Set<string>();
    let rows: Array<{ id: string; associationId: string; vendorToken: string }>;
    try {
      rows = (await this.assoRepo.query(
        `SELECT c.id, c."associationId", c."vendorToken"
           FROM lydia_cashiers c
          WHERE c."userId" = $1 AND c."removedAt" IS NULL`,
        [userId]
      )) as Array<{ id: string; associationId: string; vendorToken: string }>;
    } catch (err: unknown) {
      this.logger.error(
        `[LYDIA-CASHIER] erasure of user=${who}: the cashier rows could not be read - erasure goes on`,
        describeHttpError(err as Error)
      );
      return cleared;
    }
    for (const mine of rows) {
      const where = `association ${sanitizeLog(mine.associationId)}`;
      let claimToken: string | null = null;
      try {
        const plan = await this.claimWithin(mine.associationId, 'erasure', (vendorToken, all) =>
          this.erasurePlan(mine, vendorToken, all, who, where)
        );
        claimToken = plan.claimToken;
        let allVerified = plan.complete;
        for (const cashierPhone of plan.targets) {
          const verified = await this.revokeThroughCore(
            mine.associationId,
            plan.vendorToken,
            plan.contextPhone,
            cashierPhone,
            plan.claimToken
          );
          allVerified = allVerified && verified;
        }
        if (allVerified) cleared.add(`${mine.associationId}:${plan.vendorToken}`);
      } catch (err: unknown) {
        this.logger.error(
          `[LYDIA-CASHIER] erasure of user=${who}: the removal on ${where} failed or was skipped ` +
            `- erasure goes on`,
          describeHttpError(err as Error)
        );
      } finally {
        if (claimToken) {
          try {
            await this.release(mine.associationId, claimToken);
          } catch (err: unknown) {
            this.logger.error(
              `[LYDIA-CASHIER] erasure of user=${who}: the claim on ${where} could not be ` +
                `released - a global admin clears it`,
              describeHttpError(err as Error)
            );
          }
        }
      }
    }
    return cleared;
  }

  /**
   * What an erasure removes for row `mine`, read under the claim's lock: its numbers, each opened
   * here, minus the Responsable's current number and any number another live row holds, each skip
   * said at ERROR. Another row's seal that does not open counts as holding the number (`numberHeldBy`),
   * so that number is skipped rather than risked. `complete` is false when anything is left behind. Throws - so no claim is taken - when the row is gone or there is no confirmed
   * Responsable (`LYDIA_CASHIER_NO_RESPONSABLE`).
   */
  private erasurePlan(
    mine: { id: string; associationId: string; vendorToken: string },
    vendorToken: string,
    all: LiveRow[],
    who: string,
    where: string
  ): { targets: string[]; contextPhone: string; complete: boolean } {
    const id = mine.associationId;
    const row = all.find((r) => r.id === mine.id);
    if (!row || vendorToken !== mine.vendorToken) {
      throw new NotFoundException(
        associationRefusal(
          'CASHIER_ROW_NOT_LIVE',
          `the row is no longer live on the Business of ${where}`
        )
      );
    }
    const responsable = this.confirmedResponsableOrThrow(id, all);
    const othersSealed = all
      .filter((other) => other.id !== row.id)
      .flatMap((other) => [other.phoneSealed, other.previousPhoneSealed]);
    let complete = row.role !== 'responsable';
    if (!complete) {
      this.logger.error(
        `[LYDIA-CASHIER] erasure of user=${who}: the Responsable of ${where} - their current ` +
          `number is not removed at Lydia`
      );
    }
    const targets: string[] = [];
    const mineSealed =
      row.role === 'responsable'
        ? [row.previousPhoneSealed]
        : [row.phoneSealed, row.previousPhoneSealed];
    for (const sealed of mineSealed) {
      if (!sealed) continue;
      const phone = this.open(id, sealed, 'the number to remove');
      const held = !phone
        ? null
        : phone === responsable.phone
          ? 'same'
          : numberHeldBy(othersSealed, phone, (other) =>
              this.open(id, other, 'another cashier number')
            );
      if (!phone || held) {
        this.logger.error(
          `[LYDIA-CASHIER] erasure of user=${who}: a number on ${where} is not removed - ` +
            (!phone
              ? 'its seal does not open'
              : held === 'unreadable'
                ? "another live row's seal does not open"
                : 'another live cashier holds it')
        );
        complete = false;
        continue;
      }
      targets.push(phone);
    }
    return { targets, contextPhone: responsable.phone, complete };
  }

  /** One removal through core-service's internal route; false on any failure, never a throw. */
  private async revokeThroughCore(
    associationId: string,
    vendorToken: string,
    contextPhone: string,
    cashierPhone: string,
    claimToken: string
  ): Promise<boolean> {
    try {
      const res = await firstValueFrom(
        this.httpService.post<{ verified: boolean; held: number | null }>(
          coreUrl('internal/lydia-cashiers/revoke'),
          { associationId, vendorToken, contextPhone, cashierPhone, claimToken },
          { ...internalCoreRequestConfig(), timeout: ERASURE_REVOKE_TIMEOUT_MS }
        )
      );
      const verified = res.data?.verified === true;
      if (verified) {
        this.logger.log(
          `[LYDIA-CASHIER] erasure: number ending ${cashierPhone.slice(-2)} removed at Lydia on ` +
            `association ${sanitizeLog(associationId)} (confirmed, 0 rights)`
        );
      } else {
        this.logger.error(
          `[LYDIA-CASHIER] erasure: number ending ${cashierPhone.slice(-2)} on association ` +
            `${sanitizeLog(associationId)} - removal NOT confirmed (held=${String(res.data?.held)})`
        );
      }
      return verified;
    } catch (err: unknown) {
      this.logger.error(
        `[LYDIA-CASHIER] erasure: removal on association ${sanitizeLog(associationId)} got no ` +
          `answer from core-service - erasure goes on`,
        describeHttpError(err as Error)
      );
      return false;
    }
  }
}
