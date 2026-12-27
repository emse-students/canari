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
import type { SeriesException } from '../associations/calendar-recurrence';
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
import { isSeries, liveSessionsOf, type LiveSession } from './event-sessions';

const TAG = '[EVENT_PARTICIPATION]';

/** The event row's facts this service decides on. */
interface EventFacts {
  id: string;
  associationId: string;
  startsAt: Date;
  endsAt: Date | null;
  /** The stored rule of a series (its row is the FIRST session), null on a single event. */
  recurrence: unknown;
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
  /** The session this state is about: '' for a single event (and the form of a series), `t<ms>` otherwise. */
  occurrence: string;
  /** The UPCOMING sessions of a "simple" series, for the picker and the shortcut; null otherwise. */
  sessions: SessionSummary[] | null;
}

/** One upcoming session of a series, as the picker draws it. */
export interface SessionSummary {
  key: string;
  startsAt: string;
  count: number;
  full: boolean;
  joined: boolean;
}

/** What the "toutes les seances" shortcut did, session by session. */
export interface SeriesJoinResult {
  /** Upcoming sessions of the series. */
  sessions: number;
  /** Sessions the reader joined by this call. */
  joined: number;
  /** Sessions the reader was already in. */
  alreadyIn: number;
  /** Sessions with no seat left (the database refused): the reader is NOT in them. */
  full: number;
  /** The state of the session the page shows (see `state`). */
  state: ParticipationState;
}

/** What leaving every upcoming session did. */
export interface SeriesLeaveResult {
  left: number;
  state: ParticipationState;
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
      endsAt: Date | null;
      recurrence: unknown;
      status: string;
      participationMode: ParticipationMode;
      participantLimit: number | null;
      linkedFormId: string | null;
    }> = await m.query(
      `SELECT id, "associationId", "startsAt", "endsAt", recurrence, status, "participationMode", "participantLimit", "linkedFormId"
         FROM association_calendar_events WHERE id = $1`,
      [eventId]
    );
    const r = rows[0];
    if (!r) throw new NotFoundException(eventNotFoundBody());
    return {
      id: r.id,
      associationId: r.associationId,
      startsAt: new Date(r.startsAt),
      endsAt: r.endsAt ? new Date(r.endsAt) : null,
      recurrence: r.recurrence,
      status: r.status,
      mode: effectiveMode(r.participationMode, r.linkedFormId),
      limit: r.participantLimit,
      linkedFormId: r.linkedFormId,
    };
  }

  /** The key as sent, checked for its SHAPE only (before any read): '' or `t<ms>`. */
  private occurrence(raw: string | undefined): string {
    const key = raw ?? '';
    if (!isOccurrenceKey(key)) {
      this.logger.debug(`${TAG} occurrence key "${String(raw)}" refused`);
      throw new BadRequestException(refusalBody(400, CODES.BAD_OCCURRENCE));
    }
    return key;
  }

  /** The stored exceptions of a series: what moved or dropped a session. */
  private async exceptionsOf(m: EntityManager, eventId: string): Promise<SeriesException[]> {
    const rows: Array<Omit<SeriesException, 'originalStart'> & { originalStart: Date | string }> =
      await m.query(
        `SELECT original_start AS "originalStart", scope, cancelled, title, description,
                shift_minutes AS "shiftMinutes", duration_minutes AS "durationMinutes",
                move_status AS "moveStatus", move_rejection_reason AS "moveRejectionReason"
           FROM association_calendar_event_exceptions WHERE event_id = $1`,
        [eventId]
      );
    return rows.map((r) => ({ ...r, originalStart: new Date(r.originalStart) }));
  }

  /**
   * THE SESSION A CALL IS ABOUT, judged against the event (the pure rules are `event-sessions.ts`):
   *
   * - a single event, or a series in "form" mode (the form is one registration): only the key '';
   * - a series in "simple" mode: a LIVE session key (a cancelled or unknown session is refused, typed).
   *   The empty key is accepted only when `defaultToNext` (a read: the page asks which session to
   *   show), and means the next upcoming one - or the last when none is left; a WRITE with no key is
   *   refused, so a stale client never joins a session it did not name.
   *
   * `startsAt` is the instant the session is shown at: what "started" is judged on.
   */
  private async session(
    m: EntityManager,
    ev: EventFacts,
    key: string,
    defaultToNext = false
  ): Promise<{ key: string; startsAt: Date; live: LiveSession[] | null }> {
    if (!isSeries(ev)) {
      if (key !== '') {
        this.logger.debug(
          `${TAG} session key "${key}" refused: event ${ev.id.slice(0, 8)} is no series`
        );
        throw new BadRequestException(refusalBody(400, CODES.BAD_OCCURRENCE));
      }
      return { key, startsAt: ev.startsAt, live: null };
    }
    const live = liveSessionsOf(ev, await this.exceptionsOf(m, ev.id));
    if (ev.mode !== 'simple') {
      if (key !== '') {
        this.logger.debug(`${TAG} session key "${key}" refused: series mode=${ev.mode}`);
        throw new BadRequestException(refusalBody(400, CODES.BAD_OCCURRENCE));
      }
      // The form is the whole series' registration: the series is over when its last session has started.
      const last = live[live.length - 1];
      return { key, startsAt: last?.startsAt ?? ev.startsAt, live: null };
    }
    let wanted = key;
    if (wanted === '' && defaultToNext && live.length > 0) {
      const now = Date.now();
      wanted = (live.find((s) => s.startsAt.getTime() > now) ?? live[live.length - 1]).key;
      this.logger.debug(`${TAG} no session named on a read: ${wanted}`);
    }
    const found = live.find((s) => s.key === wanted);
    if (!found) {
      this.logger.debug(`${TAG} session "${key}" of ${ev.id.slice(0, 8)} is not a live session`);
      throw new BadRequestException(refusalBody(400, CODES.BAD_OCCURRENCE));
    }
    return { key: found.key, startsAt: found.startsAt, live };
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
    const asked = this.occurrence(occurrence);
    this.logger.debug(`${TAG} state event=${eventId.slice(0, 8)} occ="${asked}"`);
    const ev = await this.visibleEvent(eventId, viewerId, isGlobalAdmin);
    const m = this.db.manager;
    const { key, startsAt, live } = await this.session(m, ev, asked, true);
    const [count, joined, def, own, organiser, sessions] = await Promise.all([
      this.countOf(m, ev, key),
      this.isRegistered(m, ev, key, viewerId),
      this.defaultOf(m, viewerId),
      m.query(
        `SELECT "reminderMinutes" FROM event_participants WHERE "eventId" = $1 AND "occurrenceKey" = $2 AND "userId" = $3`,
        [ev.id, key, viewerId]
      ) as Promise<Array<{ reminderMinutes: number | null }>>,
      ev.mode === 'none' ? Promise.resolve(false) : this.isOrganiser(viewerId, ev),
      live ? this.summarise(m, ev, live, viewerId) : Promise.resolve(null),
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
      over: startsAt.getTime() <= Date.now(),
      linkedFormId: ev.mode === 'form' ? ev.linkedFormId : null,
      occurrence: key,
      sessions,
    };
  }

  /**
   * The upcoming sessions of a "simple" series with their count and the reader's own place, in TWO
   * queries whatever the series' length (the table's session key groups them).
   */
  private async summarise(
    m: EntityManager,
    ev: EventFacts,
    live: LiveSession[],
    userId: string
  ): Promise<SessionSummary[]> {
    const now = Date.now();
    const upcoming = live.filter((s) => s.startsAt.getTime() > now);
    if (upcoming.length === 0) return [];
    const keys = upcoming.map((s) => s.key);
    const [counts, mine]: [
      Array<{ occurrenceKey: string; n: number }>,
      Array<{ occurrenceKey: string }>,
    ] = await Promise.all([
      m.query(
        `SELECT "occurrenceKey", count(*)::int AS n FROM event_participants
          WHERE "eventId" = $1 AND "occurrenceKey" = ANY($2::text[]) GROUP BY "occurrenceKey"`,
        [ev.id, keys]
      ),
      m.query(
        `SELECT "occurrenceKey" FROM event_participants
          WHERE "eventId" = $1 AND "userId" = $2 AND "occurrenceKey" = ANY($3::text[])`,
        [ev.id, userId, keys]
      ),
    ]);
    const countOf = new Map(counts.map((c) => [c.occurrenceKey, c.n]));
    const joinedKeys = new Set(mine.map((r) => r.occurrenceKey));
    return upcoming.map((s) => {
      const count = countOf.get(s.key) ?? 0;
      return {
        key: s.key,
        startsAt: s.startsAt.toISOString(),
        count,
        full: ev.limit !== null && count >= ev.limit,
        joined: joinedKeys.has(s.key),
      };
    });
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
    const asked = this.occurrence(occurrence);
    this.logger.log(
      `${TAG} join event=${eventId.slice(0, 8)} occ="${asked}" by=${userId.slice(0, 8)}`
    );
    const ev = await this.visibleEvent(eventId, userId, isGlobalAdmin);
    if (ev.mode !== 'simple') {
      this.logger.debug(`${TAG} join refused: event ${eventId.slice(0, 8)} mode=${ev.mode}`);
      throw new ConflictException(refusalBody(409, CODES.NOT_SIMPLE));
    }
    const { key, startsAt } = await this.session(this.db.manager, ev, asked);
    if (startsAt.getTime() <= Date.now()) {
      this.logger.debug(
        `${TAG} join refused: session "${key}" of ${eventId.slice(0, 8)} has started`
      );
      throw new ConflictException(refusalBody(409, CODES.OVER));
    }
    const def = await this.defaultOf(this.db.manager, userId);
    if ((await this.insertParticipant(ev, key, userId, def)) === 'full') {
      throw new ConflictException(refusalBody(409, CODES.FULL));
    }
    return this.state(eventId, key, userId, isGlobalAdmin);
  }

  /**
   * One registration, idempotent. Already in: nothing to insert (an insert on a full session would be
   * refused by the trigger). The seat limit is the DATABASE's, so a refusal is read from its error.
   */
  private async insertParticipant(
    ev: EventFacts,
    key: string,
    userId: string,
    def: number | null
  ): Promise<'joined' | 'already' | 'full'> {
    if (await this.isRegistered(this.db.manager, ev, key, userId)) return 'already';
    try {
      await this.db.query(
        `INSERT INTO event_participants ("eventId", "occurrenceKey", "userId", "reminderMinutes", "reminderSetAt")
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT ("eventId", "occurrenceKey", "userId") DO NOTHING`,
        [ev.id, key, userId, def]
      );
      return 'joined';
    } catch (e) {
      if (isLimitReached(e)) {
        // The trigger refuses before the conflict check can: a person who got in meanwhile (a twin of
        // this call) is IN, whatever the count says, and must never be told the session is full.
        if (await this.isRegistered(this.db.manager, ev, key, userId)) {
          this.logger.debug(`${TAG} already in event=${ev.id.slice(0, 8)} occ="${key}" (raced)`);
          return 'already';
        }
        this.logger.log(`${TAG} full event=${ev.id.slice(0, 8)} occ="${key}"`);
        return 'full';
      }
      this.logger.error(`${TAG} join failed event=${ev.id.slice(0, 8)}: ${String(e)}`);
      throw e;
    }
  }

  /**
   * "TOUTES LES SEANCES" (owner, 2026-12-24): joins every UPCOMING session of a "simple" series in one
   * gesture. Each session is its own registration with its own seat, so a full session does not stop
   * the others: it is counted in `full` and the reader is NOT in it. Idempotent, so a second tap (or
   * a session added since) completes the set. `shown` is the session the page displays, for the
   * state that comes back.
   */
  async joinSeries(
    eventId: string,
    shown: string | undefined,
    userId: string,
    isGlobalAdmin = false
  ): Promise<SeriesJoinResult> {
    const asked = this.occurrence(shown);
    this.logger.log(`${TAG} join-series event=${eventId.slice(0, 8)} by=${userId.slice(0, 8)}`);
    const ev = await this.visibleEvent(eventId, userId, isGlobalAdmin);
    const upcoming = await this.upcomingSessions(ev, userId);
    const def = await this.defaultOf(this.db.manager, userId);
    const result = { sessions: upcoming.length, joined: 0, alreadyIn: 0, full: 0 };
    for (const s of upcoming) {
      const outcome = await this.insertParticipant(ev, s.key, userId, def);
      if (outcome === 'joined') result.joined += 1;
      else if (outcome === 'already') result.alreadyIn += 1;
      else result.full += 1;
    }
    this.logger.log(`${TAG} join-series ${eventId.slice(0, 8)}: ${JSON.stringify(result)}`);
    return { ...result, state: await this.state(eventId, asked, userId, isGlobalAdmin) };
  }

  /** Leaves every UPCOMING session of the series (past sessions keep their row: they happened). */
  async leaveSeries(
    eventId: string,
    shown: string | undefined,
    userId: string,
    isGlobalAdmin = false
  ): Promise<SeriesLeaveResult> {
    const asked = this.occurrence(shown);
    this.logger.log(`${TAG} leave-series event=${eventId.slice(0, 8)} by=${userId.slice(0, 8)}`);
    const ev = await this.visibleEvent(eventId, userId, isGlobalAdmin);
    const upcoming = await this.upcomingSessions(ev, userId);
    // A CTE, because the driver answers a bare DELETE ... RETURNING as [rows, count].
    const gone: unknown[] = await this.db.query(
      `WITH gone AS (
         DELETE FROM event_participants WHERE "eventId" = $1 AND "userId" = $2
            AND "occurrenceKey" = ANY($3::text[]) RETURNING id
       ) SELECT id FROM gone`,
      [ev.id, userId, upcoming.map((s) => s.key)]
    );
    this.logger.log(`${TAG} leave-series ${eventId.slice(0, 8)}: left ${gone.length}`);
    return { left: gone.length, state: await this.state(eventId, asked, userId, isGlobalAdmin) };
  }

  /** The upcoming live sessions of a "simple" series; a typed refusal for anything else. */
  private async upcomingSessions(ev: EventFacts, userId: string): Promise<LiveSession[]> {
    if (!isSeries(ev)) {
      this.logger.debug(`${TAG} series call refused: ${ev.id.slice(0, 8)} is no series`);
      throw new ConflictException(refusalBody(409, CODES.NOT_A_SERIES));
    }
    if (ev.mode !== 'simple') {
      this.logger.debug(
        `${TAG} series call by ${userId.slice(0, 8)} refused: event ${ev.id.slice(0, 8)} mode=${ev.mode}`
      );
      throw new ConflictException(refusalBody(409, CODES.NOT_SIMPLE));
    }
    const now = Date.now();
    return liveSessionsOf(ev, await this.exceptionsOf(this.db.manager, ev.id)).filter(
      (s) => s.startsAt.getTime() > now
    );
  }

  /** Leaves a "simple" participation (the row, and with it the reminder). In "form" mode the form decides. */
  async leave(
    eventId: string,
    occurrence: string | undefined,
    userId: string,
    isGlobalAdmin = false
  ): Promise<ParticipationState> {
    const asked = this.occurrence(occurrence);
    this.logger.log(
      `${TAG} leave event=${eventId.slice(0, 8)} occ="${asked}" by=${userId.slice(0, 8)}`
    );
    const ev = await this.visibleEvent(eventId, userId, isGlobalAdmin);
    // LEAVING NEEDS NO LIVE SESSION: a person registered to a session the organiser later cancelled (or
    // that left the series) must be able to drop it, or the seat stays taken and the registration comes
    // back with the session if it is restored. Any well-formed key deletes the reader's own row.
    const key = asked;
    const known = await this.isKnownSession(this.db.manager, ev, key);
    if (!known) {
      this.logger.log(
        `${TAG} leave of session "${key}" of ${eventId.slice(0, 8)}: no longer a live session, the row goes anyway`
      );
    }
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
    // The state of a session that is gone cannot be read: answer about the default one instead.
    return this.state(eventId, known ? key : '', userId, isGlobalAdmin);
  }

  /** Whether `key` names a session this event serves now (see `session`): the test, without the refusal. */
  private async isKnownSession(m: EntityManager, ev: EventFacts, key: string): Promise<boolean> {
    if (!isSeries(ev) || ev.mode !== 'simple') return key === '';
    return liveSessionsOf(ev, await this.exceptionsOf(m, ev.id)).some((s) => s.key === key);
  }

  /** Sets the reader's own reminder delay (`null` = none) and re-arms the claim. */
  async setReminder(
    eventId: string,
    occurrence: string | undefined,
    userId: string,
    minutes: number | null,
    isGlobalAdmin = false
  ): Promise<ParticipationState> {
    const asked = this.occurrence(occurrence);
    this.logger.log(
      `${TAG} reminder event=${eventId.slice(0, 8)} occ="${asked}" by=${userId.slice(0, 8)} minutes=${minutes}`
    );
    if (minutes !== null && !isReminderDelay(minutes)) {
      throw new BadRequestException(refusalBody(400, CODES.BAD_DELAY));
    }
    const ev = await this.visibleEvent(eventId, userId, isGlobalAdmin);
    const { key } = await this.session(this.db.manager, ev, asked);
    if (ev.mode === 'none' || !(await this.isRegistered(this.db.manager, ev, key, userId))) {
      this.logger.debug(`${TAG} reminder refused: ${userId.slice(0, 8)} is not registered`);
      throw new ConflictException(refusalBody(409, CODES.NOT_REGISTERED));
    }
    if (ev.mode === 'simple') {
      // Simple mode: the row IS the participation, so a reminder change is an UPDATE of it and never creates
      // one (a leave racing this call must not resurrect the participation, and an INSERT would fire the seat
      // trigger on a full session).
      const updated: unknown[] = await this.db.query(
        `WITH updated AS (
           UPDATE event_participants SET "reminderMinutes" = $4, "reminderSetAt" = now(), "reminderSentAt" = NULL
            WHERE "eventId" = $1 AND "occurrenceKey" = $2 AND "userId" = $3 RETURNING 1
         ) SELECT 1 FROM updated`,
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
    const asked = this.occurrence(occurrence);
    this.logger.debug(
      `${TAG} list event=${eventId.slice(0, 8)} occ="${asked}" by=${viewerId.slice(0, 8)}`
    );
    const ev = await this.visibleEvent(eventId, viewerId, isGlobalAdmin);
    if (!(await this.isOrganiser(viewerId, ev))) {
      this.logger.log(
        `${TAG} list refused: ${viewerId.slice(0, 8)} does not organise ${eventId.slice(0, 8)}`
      );
      throw new ForbiddenException(refusalBody(403, CODES.ORGANISER_ONLY));
    }
    const { key } = await this.session(this.db.manager, ev, asked);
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
