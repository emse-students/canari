import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AssociationsService } from '../associations/associations.service';
import { epochDayToDate, occurrenceKeyOf, parisWall } from '../associations/calendar-recurrence';
import { EventParticipationService } from './event-participation.service';

const DAY = 86_400_000;

/**
 * A series of three weekly sessions, the first one tomorrow at 12:00 UTC (never in a DST gap). `exceptions`
 * are the stored rows, `full` the session keys the "database" refuses ("event_participant_limit_reached").
 */
function build(opts: {
  mode?: string;
  limit?: number | null;
  recurring?: boolean;
  /** Days from today to the first session (default 1; negative = already started). */
  startOffsetDays?: number;
  /** The stored exceptions, given the first session's instant. */
  exceptions?: (first: Date) => Array<Record<string, unknown>>;
  /** Indexes of the sessions the "database" refuses as full. */
  full?: number[];
  /** The refused insert comes from a TWIN of the same person: their row exists once the trigger has spoken. */
  twinOnFull?: boolean;
  /** [session index, user] registrations that already exist. */
  already?: Array<[number, string]>;
}) {
  const first = new Date(
    Math.floor(Date.now() / DAY) * DAY + (opts.startOffsetDays ?? 1) * DAY + 12 * 3_600_000
  );
  const wall = parisWall(first);
  const until = epochDayToDate(wall.epochDay + 15);
  const keys = [0, 1, 2].map((i) => occurrenceKeyOf(new Date(first.getTime() + i * 7 * DAY)));
  const rows = new Set<string>((opts.already ?? []).map(([i, u]) => `${keys[i]}|${u}`));
  const fullKeys = (opts.full ?? []).map((i) => keys[i]);
  const log: string[] = [];
  const event = {
    id: 'e',
    associationId: 'a',
    startsAt: first,
    endsAt: null,
    recurrence:
      opts.recurring === false ? null : { weekdays: [wall.isoWeekday], intervalWeeks: 1, until },
    status: 'validated',
    participationMode: opts.mode ?? 'simple',
    participantLimit: opts.limit ?? null,
    linkedFormId: null,
  };
  const query = jest.fn(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('FROM association_calendar_events WHERE id')) return [event];
    if (sql.includes('association_calendar_event_exceptions'))
      return opts.exceptions?.(first) ?? [];
    if (sql.includes('user_event_reminder_default')) return [];
    if (
      sql.startsWith('INSERT INTO event_participants') ||
      sql.includes('INSERT INTO event_participants')
    ) {
      const [, key, user] = args as [string, string, string];
      if (fullKeys.includes(key)) {
        if (opts.twinOnFull) rows.add(`${key}|${user}`);
        throw Object.assign(new Error('event_participant_limit_reached'), { code: '23514' });
      }
      rows.add(`${key}|${user}`);
      log.push(`insert ${key}`);
      return [];
    }
    if (sql.includes('DELETE FROM event_participants') && !sql.includes('ANY')) {
      const [, key, user] = args as [string, string, string];
      rows.delete(`${key}|${user}`);
      return [];
    }
    if (sql.includes('DELETE FROM event_participants') && sql.includes('ANY')) {
      const [, user, ks] = args as [string, string, string[]];
      const gone = [...rows].filter((r) => r.endsWith(`|${user}`) && ks.includes(r.split('|')[0]));
      for (const g of gone) rows.delete(g);
      log.push(`delete-series ${gone.length}`);
      return gone.map(() => ({ id: 'x' }));
    }
    if (
      sql.includes(
        'count(*)::int AS n FROM event_participants WHERE "eventId" = $1 AND "occurrenceKey" = $2'
      )
    ) {
      return [{ n: [...rows].filter((r) => r.startsWith(`${String(args[1])}|`)).length }];
    }
    if (sql.includes('GROUP BY "occurrenceKey"')) {
      const ks = args[1] as string[];
      return ks
        .map((k) => ({
          occurrenceKey: k,
          n: [...rows].filter((r) => r.startsWith(`${k}|`)).length,
        }))
        .filter((r) => r.n > 0);
    }
    if (sql.includes('SELECT "occurrenceKey" FROM event_participants')) {
      const ks = args[2] as string[];
      return [...rows]
        .filter((r) => r.endsWith(`|${String(args[1])}`) && ks.includes(r.split('|')[0]))
        .map((r) => ({ occurrenceKey: r.split('|')[0] }));
    }
    if (sql.includes('SELECT 1 FROM event_participants')) {
      return rows.has(`${String(args[1])}|${String(args[2])}`) ? [{}] : [];
    }
    if (sql.includes('SELECT "reminderMinutes" FROM event_participants')) return [];
    return [];
  });
  const db = { query, manager: { query } } as unknown as DataSource;
  const associations = {
    findCalendarEventForViewer: jest.fn(async () => ({ id: 'e' })),
    mayActOnAny: jest.fn(async () => new Set<string>()),
  } as unknown as AssociationsService;
  return { service: new EventParticipationService(db, associations), keys, rows, log, first };
}

describe('EventParticipationService on a series', () => {
  beforeAll(() => {
    for (const level of ['log', 'warn', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });
  afterAll(() => jest.restoreAllMocks());

  it('joins ONE named session: a registration of that session alone', async () => {
    const { service, keys, rows } = build({});
    const state = await service.join('e', keys[1], 'u');
    expect(rows).toEqual(new Set([`${keys[1]}|u`]));
    expect(state).toMatchObject({ occurrence: keys[1], joined: true, count: 1 });
    expect(state.sessions!.map((s) => [s.key, s.joined])).toEqual([
      [keys[0], false],
      [keys[1], true],
      [keys[2], false],
    ]);
  });

  it('refuses a write with no session named, and a key that is no live session', async () => {
    const { service, keys } = build({});
    await expect(service.join('e', '', 'u')).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_BAD_OCCURRENCE' },
    });
    await expect(service.join('e', 't1000', 'u')).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_BAD_OCCURRENCE' },
    });
    expect(keys).toHaveLength(3);
  });

  it('refuses a cancelled session, and a session key on a single event', async () => {
    const { service, keys } = build({
      exceptions: (first) => [
        {
          originalStart: first,
          scope: 'one',
          cancelled: true,
          title: null,
          description: null,
          shiftMinutes: null,
          durationMinutes: null,
          moveStatus: null,
          moveRejectionReason: null,
        },
      ],
    });
    await expect(service.join('e', keys[0], 'u')).rejects.toMatchObject({ status: 400 });
    const single = build({ recurring: false });
    await expect(single.service.join('e', single.keys[0], 'u')).rejects.toMatchObject({
      status: 400,
    });
  });

  it('a READ with no session named answers about the next upcoming one and says which', async () => {
    const { service, keys } = build({});
    await expect(service.state('e', '', 'u')).resolves.toMatchObject({
      occurrence: keys[0],
      sessions: expect.any(Array),
    });
  });

  it('"toutes les seances" joins every upcoming session, and a second tap changes nothing', async () => {
    const { service, keys, rows } = build({});
    const first = await service.joinSeries('e', keys[1], 'u');
    expect(first).toMatchObject({ sessions: 3, joined: 3, alreadyIn: 0, full: 0 });
    expect(rows.size).toBe(3);
    expect(first.state.sessions!.every((s) => s.joined)).toBe(true);
    const again = await service.joinSeries('e', keys[1], 'u');
    expect(again).toMatchObject({ joined: 0, alreadyIn: 3, full: 0 });
    expect(rows.size).toBe(3);
  });

  it('a full session does not stop the others, and the reader is NOT in it', async () => {
    const { service, keys, rows } = build({ full: [1] });
    const r = await service.joinSeries('e', keys[0], 'u');
    expect(r).toMatchObject({ sessions: 3, joined: 2, alreadyIn: 0, full: 1 });
    expect(rows).toEqual(new Set([`${keys[0]}|u`, `${keys[2]}|u`]));
  });

  it('a single join on the full session is the typed FULL refusal', async () => {
    const { service, keys } = build({ full: [1] });
    await expect(service.join('e', keys[1], 'u')).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_FULL' },
    });
  });

  it('"toutes les seances" is refused on a single event and on a form event', async () => {
    const single = build({ recurring: false });
    await expect(single.service.joinSeries('e', '', 'u')).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_NOT_A_SERIES' },
    });
    const form = build({ mode: 'form' });
    await expect(form.service.joinSeries('e', '', 'u')).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_NOT_SIMPLE' },
    });
  });

  it('leaving every upcoming session removes the reader alone, from every session', async () => {
    const { service, keys, rows } = build({
      already: [
        [0, 'u'],
        [1, 'u'],
        [2, 'u'],
        [1, 'other'],
      ],
    });
    const r = await service.leaveSeries('e', keys[0], 'u');
    expect(r.left).toBe(3);
    expect(rows).toEqual(new Set([`${keys[1]}|other`]));
  });

  it('lets a person leave a session that was cancelled after they joined, and answers about the default session', async () => {
    const { service, keys, rows } = build({
      already: [
        [0, 'u'],
        [1, 'u'],
      ],
      exceptions: (first) => [
        {
          originalStart: first,
          scope: 'one',
          cancelled: true,
          title: null,
          description: null,
          shiftMinutes: null,
          durationMinutes: null,
          moveStatus: null,
          moveRejectionReason: null,
        },
      ],
    });
    const state = await service.leave('e', keys[0], 'u');
    expect(rows).toEqual(new Set([`${keys[1]}|u`]));
    expect(state.occurrence).toBe(keys[1]);
    // A malformed key is still refused before anything is read.
    await expect(service.leave('e', 'nope', 'u')).rejects.toMatchObject({ status: 400 });
  });

  it('a person who got in through a twin call is "already in", never told the session is full', async () => {
    const { service, keys } = build({ full: [1], twinOnFull: true });
    await expect(service.joinSeries('e', keys[0], 'u')).resolves.toMatchObject({
      joined: 2,
      alreadyIn: 1,
      full: 0,
    });
  });

  it('judges "started" on the SESSION, not on the first session of the series', async () => {
    // The first two sessions are behind us: they are closed, the third is open, and the shortcut takes it alone.
    const { service, keys, rows } = build({ startOffsetDays: -8 });
    await expect(service.join('e', keys[0], 'u')).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_OVER' },
    });
    await expect(service.join('e', keys[2], 'u')).resolves.toMatchObject({ over: false });
    const r = await service.joinSeries('e', keys[2], 'v');
    expect(r).toMatchObject({ sessions: 1, joined: 1 });
    expect(rows.has(`${keys[2]}|v`)).toBe(true);
    expect(rows.has(`${keys[0]}|v`)).toBe(false);
  });
});
