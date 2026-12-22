import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RefusalCode, refusalBody } from '../common/refusal-codes';
import { AccountSuspension } from './entities/account-suspension.entity';
import { User } from './entities/user.entity';
import { UserRowGoneError } from './user-write';

/** The longest reason a suspension carries: it is shown to the person, so it is bounded. */
export const SUSPENSION_REASON_MAX = 500;

/** What a suspended account is, as every refusal and the person's own screen read it. */
export interface Suspension {
  suspendedAt: Date;
  reason: string | null;
}

/** The outcome of a suspend: whether THIS call changed the account, and since when it is suspended. */
export interface SuspendChange {
  /** False when the account already was suspended (an idempotent retry: no second journal row). */
  changed: boolean;
  suspendedAt: Date;
}

/** The outcome of a lift: whether THIS call changed the account (false when it was not suspended). */
export interface LiftChange {
  changed: boolean;
}

/**
 * THE ACCOUNT SUSPENSION: one durable column on `users` (`suspendedAt`, migration 051) and its journal
 * (`account_suspensions`), changed together in ONE transaction. Read by `/api/auth/verify`, the
 * refresh, the sign-in and the restore (`AuthController`), so a suspended account is refused at every
 * door from this one fact (docs/wiki/services/account-suspension.md).
 *
 * Charter: principle 1 (your messages are yours) - nothing here touches a message, a key or a device,
 * and the others in a conversation are told nothing; principle 2 (the essential is never lost) - the
 * person's devices keep their encrypted state, and a lift needs no re-enrolment.
 */
@Injectable()
export class AccountSuspensionService {
  private readonly logger = new Logger(AccountSuspensionService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * The suspension of `userId`, or null for a live account (and for an id naming no row: the caller
   * of an unknown id has no suspension to read). ONE primary-key read of two columns - this is the read
   * `/api/auth/verify` makes on every authenticated request, so it selects nothing else.
   *
   * A database failure propagates: it is not an answer, and the verify route turns it into a 5xx,
   * which a client keeps its session on.
   */
  async suspensionOf(userId: string): Promise<Suspension | null> {
    const rows: { suspendedAt: Date | null; suspensionReason: string | null }[] =
      await this.dataSource.query(
        'SELECT "suspendedAt", "suspensionReason" FROM users WHERE id = $1',
        [userId]
      );
    const row = rows[0];
    if (!row || row.suspendedAt === null || row.suspendedAt === undefined) return null;
    return { suspendedAt: new Date(row.suspendedAt), reason: row.suspensionReason ?? null };
  }

  /**
   * Suspends `targetId`: the column, the reason and the journal row in ONE transaction, under a row
   * lock so two admins acting at once write one journal row, not two. A platform admin is refused
   * (403 `SUSPENSION_OF_ADMIN`: the flag is removed first, which is itself journaled), a missing row is
   * a 404, and an account already suspended answers `changed: false` and writes nothing.
   */
  async suspend(targetId: string, actorId: string, reason: string): Promise<SuspendChange> {
    this.logger.log(
      `[SUSPENSION] suspend target=${targetId.slice(0, 8)} by=${actorId.slice(0, 8)}`
    );
    return this.dataSource.transaction(async (manager) => {
      const rows: { admin: boolean; suspendedAt: Date | null }[] = await manager.query(
        'SELECT admin, "suspendedAt" FROM users WHERE id = $1 FOR UPDATE',
        [targetId]
      );
      const row = rows[0];
      if (!row) {
        this.logger.warn(`[SUSPENSION] refused: no row for target=${targetId.slice(0, 8)}`);
        throw new UserRowGoneError(targetId);
      }
      if (row.admin) {
        this.logger.warn(
          `[SUSPENSION] refused: target=${targetId.slice(0, 8)} is a platform admin - the flag goes first`
        );
        throw new ForbiddenException(
          refusalBody(
            RefusalCode.SUSPENSION_OF_ADMIN,
            'A platform administrator is not suspended: remove the flag first.'
          )
        );
      }
      if (row.suspendedAt) {
        this.logger.log(
          `[SUSPENSION] target=${targetId.slice(0, 8)} already suspended - nothing written`
        );
        return { changed: false, suspendedAt: new Date(row.suspendedAt) };
      }
      const at = new Date();
      await manager.update(User, { id: targetId }, { suspendedAt: at, suspensionReason: reason });
      await manager.insert(AccountSuspension, {
        actorId,
        targetId,
        action: 'suspended',
        reason,
        at,
      });
      return { changed: true, suspendedAt: at };
    });
  }

  /**
   * Lifts the suspension of `targetId`: clears both columns and journals the lift in ONE
   * transaction. An account that is not suspended answers `changed: false` and writes nothing. A lift
   * does not restore the sessions the suspension ended: the person signs in again.
   */
  async lift(targetId: string, actorId: string): Promise<LiftChange> {
    this.logger.log(`[SUSPENSION] lift target=${targetId.slice(0, 8)} by=${actorId.slice(0, 8)}`);
    return this.dataSource.transaction(async (manager) => {
      const rows: { suspendedAt: Date | null }[] = await manager.query(
        'SELECT "suspendedAt" FROM users WHERE id = $1 FOR UPDATE',
        [targetId]
      );
      const row = rows[0];
      if (!row) {
        this.logger.warn(`[SUSPENSION] lift refused: no row for target=${targetId.slice(0, 8)}`);
        throw new UserRowGoneError(targetId);
      }
      if (!row.suspendedAt) {
        this.logger.log(
          `[SUSPENSION] target=${targetId.slice(0, 8)} not suspended - nothing written`
        );
        return { changed: false };
      }
      await manager.update(User, { id: targetId }, { suspendedAt: null, suspensionReason: null });
      await manager.insert(AccountSuspension, {
        actorId,
        targetId,
        action: 'lifted',
        reason: null,
      });
      return { changed: true };
    });
  }

  /**
   * Refuses (403 `SESSIONS_END_OF_ADMIN`) ending the sessions of another platform administrator from
   * the people panel, like a suspension is refused for one: the flag goes first, and that is journaled.
   * A missing row is a 404. Reads the flag only; the caller ends the sessions.
   */
  async refuseSessionsEndOfAdmin(targetId: string): Promise<void> {
    const rows: { admin: boolean }[] = await this.dataSource.query(
      'SELECT admin FROM users WHERE id = $1',
      [targetId]
    );
    const row = rows[0];
    if (!row) {
      this.logger.warn(
        `[SUSPENSION] sessions end refused: no row for target=${targetId.slice(0, 8)}`
      );
      throw new UserRowGoneError(targetId);
    }
    if (row.admin) {
      this.logger.warn(
        `[SUSPENSION] sessions end refused: target=${targetId.slice(0, 8)} is a platform admin`
      );
      throw new ForbiddenException(
        refusalBody(
          RefusalCode.SESSIONS_END_OF_ADMIN,
          'The sessions of a platform administrator are not ended from here: remove the flag first.'
        )
      );
    }
  }
}
