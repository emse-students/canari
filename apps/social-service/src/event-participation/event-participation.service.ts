import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { AssociationsService } from '../associations/associations.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { seatHoldingSql } from '../forms/seat-hold';
import { refusalBody } from '../common/refusal-body';
import { eventNotFoundBody } from '../common/refusal-codes';
import {
  PARTICIPATION_ERROR_CODES as CODES,
  effectiveMode,
  isLimitReached,
  isOccurrenceKey,
  isReminderDelay,
  type ParticipationMode,
} from './event-participation';

const TAG = '[EVENT_PARTICIPATION]';

/** The event row's facts this service decides on. */
interface EventFacts {
  id: string;
  associationId: string;
  startsAt: Date;
  status: string;
  mode: ParticipationMode;
  limit: number | null;
  linkedFormId: string | null;
}

/** What the event page draws of an event's participation, for one reader. */
export interface ParticipationState {
  /** The mode the event EFFECTIVELY has (a form mode with no form reads `none`). */
  mode: ParticipationMode;
  /** The organiser's seat limit ("simple" mode), or null. */
  limit: number | null;
  /** Registered people of the session: the one count everyone sees. */
  count: number;
  /** Whether the seat limit is reached (simple mode). */
  full: boolean;
  /** Whether the reader is registered (a row in "simple", a seat-holding answer in "form"). */
  joined: boolean;
  /** The reader's own delay in minutes, null = no reminder. */
  reminderMinutes: number | null;
  /** The delay a new participation of the reader starts with, null = none. */
  defaultReminderMinutes: number | null;
  /** Whether the reader is an organiser, who may read the list. */
  canSeeList: boolean;
  /** The event started: nobody joins any more. */
  over: boolean;
  /** The linked form, in "form" mode: the button opens it. */
  linkedFormId: string | null;
}

/** One line of the organisers' list. */
export interface ParticipantRow {
  userId: string;
  name: string;
  joinedAt: string;
}

/**
 * PARTICIPATION IN AN AGENDA EVENT (docs/wiki/event-participation.md): join, leave, count, the
 * organisers' list, the reader's reminder. Every decision is read from durable rows.
 *
 * ONE LIST, ONE COUNT, WHATEVER THE MODE: "simple" counts `event_participants` rows; "form" counts
 * the form's seat-holding answers (`seatHoldingSql`, the predicate the form's own capacity uses -
 * never a second count, never a second limit).
 */
@Injectable()
export class EventParticipationService {
  private readonly logger = new Logger(EventParticipationService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly associations: AssociationsService
  ) {}

  /** The event, only when the reader's own agenda shows it (the feed's rules decide, never the link). */
  private async visibleEvent(eventId: string, viewerId: string, isGlobalAdmin: boolean) {
    const shown = await this.associations.findCalendarEventForViewer(eventId, {
      includePending: false,
      viewer: { userId: viewerId, isGlobalAdmin },
    });
    if (!shown) {
      this.logger.debug(`${TAG} event ${eventId.slice(0, 8)} not shown to ${viewerId.slice(0, 8)}`);
      throw new NotFoundException(eventNotFoundBody());
    }
    return this.factsOf(this.db.manager, eventId);
  }

  private async factsOf(m: EntityManager, eventId: string): Promise<EventFacts> {
    const rows: Array<{
      id: string;
      associationId: string;
      startsAt: Date;
      status: string;
      participationMode: ParticipationMode;
      participantLimit: number | null;
      linkedFormId: string | null;
    }> = await m.query(
      `SELECT id, "associationId", "startsAt", status, "participationMode", "participantLimit", "linkedFormId"
         FROM association_calendar_events WHERE id = $1`,
      [eventId]
    );
    const r = rows[0];
    if (!r) throw new NotFoundException(eventNotFoundBody());
    return {
      id: r.id,
      associationId: r.associationId,
      startsAt: new Date(r.startsAt),
      status: r.status,
      mode: effectiveMode(r.participationMode, r.linkedFormId),
      limit: r.participantLimit,
      linkedFormId: r.linkedFormId,
    };
  }

  private occurrence(raw: string | undefined): string {
    const key = raw ?? '';
    // Until the series wiring lands (backlog: event-participation-series-wiring) only the single-event key
    // exists; a session key would write a row nothing plans a reminder for.
    if (key !== '' || !isOccurrenceKey(key)) {
      this.logger.debug(`${TAG} occurrence key "${key}" refused`);
      throw new BadRequestException(refusalBody(400, CODES.BAD_OCCURRENCE));
    }
    return key;
  }

  /** Whether `userId` organises the event: PROPOSE_EVENT in its association or an accepted partner's. */
  async isOrganiser(
    userId: string,
    ev: Pick<EventFacts, 'id' | 'associationId'>
  ): Promise<boolean> {
    const partners: Array<{ association_id: string }> = await this.db.query(
      `SELECT association_id FROM association_calendar_event_co_owners WHERE event_id = $1`,
      [ev.id]
    );
    const held = await this.associations.mayActOnAny(
      userId,
      [ev.associationId, ...partners.map((p) => p.association_id)],
      AssociationPermissionFlag.PROPOSE_EVENT,
      { withoutGoverningBde: true }
    );
    return held.size > 0;
  }

  /** The count of the session: rows in "simple", seat-holding answers in "form" (the form's predicate). */
  private async countOf(m: EntityManager, ev: EventFacts, occurrenceKey: string): Promise<number> {
    if (ev.mode === 'simple') {
      const [r]: Array<{ n: number }> = await m.query(
        `SELECT count(*)::int AS n FROM event_participants WHERE "eventId" = $1 AND "occurrenceKey" = $2`,
        [ev.id, occurrenceKey]
      );
      return r.n;
    }
    if (ev.mode === 'form' && ev.linkedFormId) {
      const [r]: Array<{ n: number }> = await m.query(
        `SELECT count(*)::int AS n FROM submissions s WHERE s."formId" = $1 AND ${seatHoldingSql('s')}`,
        [ev.linkedFormId]
      );
      return r.n;
    }
    return 0;
  }

  /** Whether `userId` is registered: a row ("simple") or a seat-holding answer ("form"). */
  private async isRegistered(
    m: EntityManager,
    ev: EventFacts,
    occurrenceKey: string,
    userId: string
  ): Promise<boolean> {
    if (ev.mode === 'simple') {
      const rows: unknown[] = await m.query(
        `SELECT 1 FROM event_participants WHERE "eventId" = $1 AND "occurrenceKey" = $2 AND "userId" = $3`,
        [ev.id, occurrenceKey, userId]
      );
      return rows.length > 0;
    }
    if (ev.mode === 'form' && ev.linkedFormId) {
      const rows: unknown[] = await m.query(
        `SELECT 1 FROM submissions s WHERE s."formId" = $1 AND s."userId" = $2 AND ${seatHoldingSql('s')} LIMIT 1`,
        [ev.linkedFormId, userId]
      );
      return rows.length > 0;
    }
    return false;
  }

  private async defaultOf(m: EntityManager, userId: string): Promise<number | null> {
    const rows: Array<{ reminderMinutes: number }> = await m.query(
      `SELECT "reminderMinutes" FROM user_event_reminder_default WHERE "userId" = $1`,
      [userId]
    );
    return rows[0]?.reminderMinutes ?? null;
  }

  /** The reader's view of the event's participation. */
  async state(
    eventId: string,
    occurrence: string | undefined,
    viewerId: string,
    isGlobalAdmin = false
  ): Promise<ParticipationState> {
    const key = this.occurrence(occurrence);
    this.logger.debug(`${TAG} state event=${eventId.slice(0, 8)} occ="${key}"`);
    const ev = await this.visibleEvent(eventId, viewerId, isGlobalAdmin);
    const m = this.db.manager;
    const [count, joined, def, own, organiser] = await Promise.all([
      this.countOf(m, ev, key),
      this.isRegistered(m, ev, key, viewerId),
      this.defaultOf(m, viewerId),
      m.query(
        `SELECT "reminderMinutes" FROM event_participants WHERE "eventId" = $1 AND "occurrenceKey" = $2 AND "userId" = $3`,
        [ev.id, key, viewerId]
      ) as Promise<Array<{ reminderMinutes: number | null }>>,
      ev.mode === 'none' ? Promise.resolve(false) : this.isOrganiser(viewerId, ev),
    ]);
    // A registered reader in "form" mode with no row of their own is reminded at their default
    // (the scheduler's third branch): the page shows what will happen.
    const reminderMinutes = own[0]
      ? own[0].reminderMinutes
      : joined && ev.mode === 'form'
        ? def
        : null;
    return {
      mode: ev.mode,
      limit: ev.mode === 'simple' ? ev.limit : null,
      count,
      full: ev.mode === 'simple' && ev.limit !== null && count >= ev.limit,
      joined,
      reminderMinutes,
      defaultReminderMinutes: def,
      canSeeList: organiser,
      over: ev.startsAt.getTime() <= Date.now(),
      linkedFormId: ev.mode === 'form' ? ev.linkedFormId : null,
    };
  }

  /**
   * "Je participe". Idempotent. THE SEAT LIMIT IS THE DATABASE'S (migration 250's trigger): this
   * method only translates its refusal into the typed 409; it never counts before inserting.
   */
  async join(
    eventId: string,
    occurrence: string | undefined,
    userId: string,
    isGlobalAdmin = false
  ): Promise<ParticipationState> {
    const key = this.occurrence(occurrence);
    this.logger.log(
      `${TAG} join event=${eventId.slice(0, 8)} occ="${key}" by=${userId.slice(0, 8)}`
    );
    const ev = await this.visibleEvent(eventId, userId, isGlobalAdmin);
    if (ev.mode !== 'simple') {
      this.logger.debug(`${TAG} join refused: event ${eventId.slice(0, 8)} mode=${ev.mode}`);
      throw new ConflictException(refusalBody(409, CODES.NOT_SIMPLE));
    }
    if (ev.startsAt.getTime() <= Date.now()) {
      this.logger.debug(`${TAG} join refused: event ${eventId.slice(0, 8)} has started`);
      throw new ConflictException(refusalBody(409, CODES.OVER));
    }
    // Already in: nothing to insert (an insert on a full session would be refused by the trigger).
    if (!(await this.isRegistered(this.db.manager, ev, key, userId))) {
      const def = await this.defaultOf(this.db.manager, userId);
      try {
        await this.db.query(
          `INSERT INTO event_participants ("eventId", "occurrenceKey", "userId", "reminderMinutes", "reminderSetAt")
           VALUES ($1, $2, $3, $4, now())
           ON CONFLICT ("eventId", "occurrenceKey", "userId") DO NOTHING`,
          [ev.id, key, userId, def]
        );
      } catch (e) {
        if (isLimitReached(e)) {
          this.logger.log(`${TAG} full event=${eventId.slice(0, 8)} occ="${key}"`);
          throw new ConflictException(refusalBody(409, CODES.FULL));
        }
        this.logger.error(`${TAG} join failed event=${eventId.slice(0, 8)}: ${String(e)}`);
        throw e;
      }
    }
    return this.state(eventId, key, userId, isGlobalAdmin);
  }

  /** Leaves a "simple" participation (the row, and with it the reminder). In "form" mode the form decides. */
  async leave(
    eventId: string,
    occurrence: string | undefined,
    userId: string,
    isGlobalAdmin = false
  ): Promise<ParticipationState> {
    const key = this.occurrence(occurrence);
    this.logger.log(
      `${TAG} leave event=${eventId.slice(0, 8)} occ="${key}" by=${userId.slice(0, 8)}`
    );
    const ev = await this.visibleEvent(eventId, userId, isGlobalAdmin);
    if (ev.mode === 'form') {
      // Registration is the form's: only the reminder choice is dropped, the answer stays.
      this.logger.debug(
        `${TAG} leave in form mode: only the reminder row of ${userId.slice(0, 8)} goes`
      );
    }
    if (ev.mode === 'form') {
      // The answer stays; a NULL-delay row is the opt-out. Deleting the row would let the default-claim
      // path (a row-less registrant is reminded at the default) remind the person a second time.
      if (await this.isRegistered(this.db.manager, ev, key, userId)) {
        await this.db.query(
          `INSERT INTO event_participants ("eventId", "occurrenceKey", "userId", "reminderMinutes", "reminderSetAt")
           VALUES ($1, $2, $3, NULL, now())
           ON CONFLICT ("eventId", "occurrenceKey", "userId")
           DO UPDATE SET "reminderMinutes" = NULL, "reminderSetAt" = now()`,
          [ev.id, key, userId]
        );
      }
    } else {
      await this.db.query(
        `DELETE FROM event_participants WHERE "eventId" = $1 AND "occurrenceKey" = $2 AND "userId" = $3`,
        [ev.id, key, userId]
      );
    }
    return this.state(eventId, key, userId, isGlobalAdmin);
  }

  /** Sets the reader's own reminder delay (`null` = none) and re-arms the claim. */
  async setReminder(
    eventId: string,
    occurrence: string | undefined,
    userId: string,
    minutes: number | null,
    isGlobalAdmin = false
  ): Promise<ParticipationState> {
    const key = this.occurrence(occurrence);
    this.logger.log(
      `${TAG} reminder event=${eventId.slice(0, 8)} occ="${key}" by=${userId.slice(0, 8)} minutes=${minutes}`
    );
    if (minutes !== null && !isReminderDelay(minutes)) {
      throw new BadRequestException(refusalBody(400, CODES.BAD_DELAY));
    }
    const ev = await this.visibleEvent(eventId, userId, isGlobalAdmin);
    if (ev.mode === 'none' || !(await this.isRegistered(this.db.manager, ev, key, userId))) {
      this.logger.debug(`${TAG} reminder refused: ${userId.slice(0, 8)} is not registered`);
      throw new ConflictException(refusalBody(409, CODES.NOT_REGISTERED));
    }
    if (ev.mode === 'simple') {
      // Simple mode: the row IS the participation, so a reminder change is an UPDATE of it and never creates
      // one (a leave racing this call must not resurrect the participation, and an INSERT would fire the seat
      // trigger on a full session).
      const updated: unknown[] = await this.db.query(
        `UPDATE event_participants SET "reminderMinutes" = $4, "reminderSetAt" = now(), "reminderSentAt" = NULL
          WHERE "eventId" = $1 AND "occurrenceKey" = $2 AND "userId" = $3 RETURNING 1`,
        [ev.id, key, userId, minutes]
      );
      if (updated.length === 0) {
        this.logger.debug(`${TAG} reminder refused: ${userId.slice(0, 8)} left meanwhile`);
        throw new ConflictException(refusalBody(409, CODES.NOT_REGISTERED));
      }
    } else {
      // Form mode: registration is the form's, the row only carries the reminder choice (no seat limit here).
      await this.db.query(
        `INSERT INTO event_participants ("eventId", "occurrenceKey", "userId", "reminderMinutes", "reminderSetAt", "reminderSentAt")
         VALUES ($1, $2, $3, $4, now(), NULL)
         ON CONFLICT ("eventId", "occurrenceKey", "userId")
         DO UPDATE SET "reminderMinutes" = EXCLUDED."reminderMinutes", "reminderSetAt" = now(), "reminderSentAt" = NULL`,
        [ev.id, key, userId, minutes]
      );
    }
    return this.state(eventId, key, userId, isGlobalAdmin);
  }

  /**
   * THE ORGANISERS' LIST - and only theirs: everyone else sees the count (owner, 2026-12-24).
   * Members only; a guest's answer on a form has no account and no line here.
   */
  async list(
    eventId: string,
    occurrence: string | undefined,
    viewerId: string,
    isGlobalAdmin = false
  ): Promise<{ count: number; participants: ParticipantRow[] }> {
    const key = this.occurrence(occurrence);
    this.logger.debug(
      `${TAG} list event=${eventId.slice(0, 8)} occ="${key}" by=${viewerId.slice(0, 8)}`
    );
    const ev = await this.visibleEvent(eventId, viewerId, isGlobalAdmin);
    if (!(await this.isOrganiser(viewerId, ev))) {
      this.logger.log(
        `${TAG} list refused: ${viewerId.slice(0, 8)} does not organise ${eventId.slice(0, 8)}`
      );
      throw new ForbiddenException(refusalBody(403, CODES.ORGANISER_ONLY));
    }
    let rows: Array<{
      userId: string;
      joinedAt: Date;
      firstName: string | null;
      lastName: string | null;
    }> = [];
    if (ev.mode === 'simple') {
      rows = await this.db.query(
        `SELECT p."userId", p."createdAt" AS "joinedAt", u."firstName", u."lastName"
           FROM event_participants p LEFT JOIN users u ON u.id = p."userId"
          WHERE p."eventId" = $1 AND p."occurrenceKey" = $2
          ORDER BY p."createdAt" ASC, p.id ASC`,
        [ev.id, key]
      );
    } else if (ev.mode === 'form' && ev.linkedFormId) {
      rows = await this.db.query(
        `SELECT DISTINCT ON (s."userId") s."userId", s."createdAt" AS "joinedAt", u."firstName", u."lastName"
           FROM submissions s LEFT JOIN users u ON u.id = s."userId"
          WHERE s."formId" = $1 AND s."userId" IS NOT NULL AND ${seatHoldingSql('s')}
          ORDER BY s."userId", s."createdAt" ASC`,
        [ev.linkedFormId]
      );
    }
    const count = await this.countOf(this.db.manager, ev, key);
    return {
      count,
      participants: rows
        .map((r) => ({
          userId: r.userId,
          name: [r.firstName, r.lastName].filter(Boolean).join(' ').trim() || r.userId,
          joinedAt: new Date(r.joinedAt).toISOString(),
        }))
        .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt)),
    };
  }

  /** The reader's default delay for new participations (null = none). */
  async readDefault(userId: string): Promise<{ reminderMinutes: number | null }> {
    return { reminderMinutes: await this.defaultOf(this.db.manager, userId) };
  }

  /** Sets (or clears, `null`) the reader's default delay. NO ROW is no default: principle 3. */
  async writeDefault(
    userId: string,
    minutes: number | null
  ): Promise<{ reminderMinutes: number | null }> {
    this.logger.log(`${TAG} default ${userId.slice(0, 8)} minutes=${minutes}`);
    if (minutes !== null && !isReminderDelay(minutes)) {
      throw new BadRequestException(refusalBody(400, CODES.BAD_DELAY));
    }
    if (minutes === null) {
      await this.db.query(`DELETE FROM user_event_reminder_default WHERE "userId" = $1`, [userId]);
    } else {
      await this.db.query(
        `INSERT INTO user_event_reminder_default ("userId", "reminderMinutes", "updatedAt") VALUES ($1, $2, now())
         ON CONFLICT ("userId") DO UPDATE SET "reminderMinutes" = EXCLUDED."reminderMinutes", "updatedAt" = now()`,
        [userId, minutes]
      );
    }
    return { reminderMinutes: minutes };
  }
}
