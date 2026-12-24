import {
  expandSeries,
  MAX_SERIES_OCCURRENCES,
  normaliseRecurrence,
  occurrencesInWindow,
  parisInstant,
  parisTimeExists,
  parisWall,
  parseOccurrenceKey,
  RecurrenceError,
  type SeriesException,
} from './calendar-recurrence';

/** Monday 2026-10-19 18:00 in Paris (CEST, UTC+2) to 20:00. */
const START = new Date('2026-10-19T16:00:00Z');
const END = new Date('2026-10-19T18:00:00Z');

const exception = (over: Partial<SeriesException> & Pick<SeriesException, 'originalStart'>) =>
  ({
    scope: 'one',
    cancelled: false,
    title: null,
    description: null,
    shiftMinutes: null,
    durationMinutes: null,
    ...over,
  }) as SeriesException;

function refusal(fn: () => unknown): string | null {
  try {
    fn();
  } catch (e) {
    return e instanceof RecurrenceError ? e.code : `unexpected:${String(e)}`;
  }
  return null;
}

describe('normaliseRecurrence', () => {
  it('sorts and dedupes the weekdays and keeps the rule', () => {
    expect(
      normaliseRecurrence({ weekdays: [3, 1, 1], intervalWeeks: 2, until: '2026-12-14' }, START)
    ).toEqual({ weekdays: [1, 3], intervalWeeks: 2, until: '2026-12-14' });
  });

  it.each([
    [{ weekdays: [1], intervalWeeks: 1 }, 'RECURRENCE_UNTIL_REQUIRED'],
    [{ weekdays: [1], intervalWeeks: 1, until: '2026-02-30' }, 'RECURRENCE_UNTIL_INVALID'],
    [{ weekdays: [1], intervalWeeks: 1, until: '2026-10-12' }, 'RECURRENCE_UNTIL_BEFORE_START'],
    [{ weekdays: [1], intervalWeeks: 1, until: '2028-01-01' }, 'RECURRENCE_UNTIL_TOO_FAR'],
    [{ weekdays: [], intervalWeeks: 1, until: '2026-12-14' }, 'RECURRENCE_WEEKDAYS_INVALID'],
    [{ weekdays: [8], intervalWeeks: 1, until: '2026-12-14' }, 'RECURRENCE_WEEKDAYS_INVALID'],
    [{ weekdays: [1], intervalWeeks: 0, until: '2026-12-14' }, 'RECURRENCE_INTERVAL_INVALID'],
    [{ weekdays: [1], intervalWeeks: 1.5, until: '2026-12-14' }, 'RECURRENCE_INTERVAL_INVALID'],
    [{ weekdays: [2], intervalWeeks: 1, until: '2026-12-14' }, 'RECURRENCE_START_NOT_ON_WEEKDAY'],
    [
      { weekdays: [1, 2, 3, 4, 5, 6, 7], intervalWeeks: 1, until: '2027-11-01' },
      'RECURRENCE_TOO_MANY_SESSIONS',
    ],
  ])('refuses %j with %s', (rule, code) => {
    expect(refusal(() => normaliseRecurrence(rule, START))).toBe(code);
  });
});

describe('expandSeries', () => {
  const rule = normaliseRecurrence({ weekdays: [1], intervalWeeks: 1, until: '2026-11-09' }, START);

  it('keeps 18:00 Paris across the October DST change', () => {
    const all = expandSeries({ startsAt: START, endsAt: END }, rule);
    expect(all.map((o) => o.startsAt.toISOString())).toEqual([
      '2026-10-19T16:00:00.000Z',
      // 2026-10-25 is the end of DST: Monday 26 is 18:00 CET = 17:00 UTC.
      '2026-10-26T17:00:00.000Z',
      '2026-11-02T17:00:00.000Z',
      '2026-11-09T17:00:00.000Z',
    ]);
    expect(all.map((o) => parisWall(o.startsAt).hour)).toEqual([18, 18, 18, 18]);
    expect(all[1].endsAt?.toISOString()).toBe('2026-10-26T19:00:00.000Z');
  });

  it('one week in two, two weekdays', () => {
    const r = normaliseRecurrence(
      { weekdays: [1, 3], intervalWeeks: 2, until: '2026-11-11' },
      START
    );
    expect(
      expandSeries({ startsAt: START, endsAt: END }, r).map((o) => parisWall(o.startsAt).day)
    ).toEqual([19, 21, 2, 4]);
  });

  it('a Wednesday in a week the first Monday precedes is not skipped, an earlier weekday of week 0 is', () => {
    const wed = new Date('2026-10-21T16:00:00Z');
    const r = normaliseRecurrence({ weekdays: [1, 3], intervalWeeks: 1, until: '2026-10-28' }, wed);
    expect(
      expandSeries({ startsAt: wed, endsAt: null }, r).map((o) => parisWall(o.startsAt).day)
    ).toEqual([21, 26, 28]);
  });

  it('a cancelled session leaves the window but a moved one keeps its key', () => {
    const all0 = expandSeries({ startsAt: START, endsAt: END }, rule);
    const second = all0[1].originalStart;
    const third = all0[2].originalStart;
    const all = expandSeries({ startsAt: START, endsAt: END }, rule, [
      exception({ originalStart: second, cancelled: true }),
      // +1 day and 30 minutes later: a Tuesday at 18:30.
      exception({ originalStart: third, shiftMinutes: 24 * 60 + 30, title: 'Theatre (salle B)' }),
    ]);
    expect(all[1].state).toBe('cancelled');
    expect(all[2]).toMatchObject({
      state: 'changed',
      title: 'Theatre (salle B)',
      key: `t${third.getTime()}`,
    });
    expect(all[2].startsAt.toISOString()).toBe('2026-11-03T17:30:00.000Z');
    const live = occurrencesInWindow(all, null, null);
    expect(live.map((o) => o.key)).toEqual([all[0].key, all[2].key, all[3].key]);
  });

  it('a following exception applies from its key on and a later one overrides it', () => {
    const base = expandSeries({ startsAt: START, endsAt: END }, rule);
    const all = expandSeries({ startsAt: START, endsAt: END }, rule, [
      exception({
        originalStart: base[1].originalStart,
        scope: 'following',
        shiftMinutes: 60,
        title: 'Impro',
      }),
      exception({ originalStart: base[3].originalStart, scope: 'following', title: 'Finale' }),
    ]);
    expect(all.map((o) => o.title)).toEqual([null, 'Impro', 'Impro', 'Finale']);
    expect(all.map((o) => parisWall(o.startsAt).hour)).toEqual([18, 19, 19, 19]);
  });

  it('is bounded by the cap and the window filter honours multi-hour overlap', () => {
    const all = expandSeries({ startsAt: START, endsAt: END }, rule);
    expect(all.length).toBeLessThanOrEqual(MAX_SERIES_OCCURRENCES);
    const inside = occurrencesInWindow(
      all,
      new Date('2026-10-26T18:30:00Z'),
      new Date('2026-10-26T18:45:00Z')
    );
    expect(inside.map((o) => o.key)).toEqual([all[1].key]);
  });
});

describe('parseOccurrenceKey', () => {
  it('reads t<ms> and nothing else', () => {
    expect(parseOccurrenceKey('t1790000000000')?.getTime()).toBe(1790000000000);
    expect(parseOccurrenceKey('d2026-10-19')).toBeNull();
    expect(parseOccurrenceKey('t')).toBeNull();
  });
});

describe('parisInstant around the clock changes', () => {
  it('a normal time reads straight', () => {
    expect(parisInstant(Math.floor(Date.UTC(2026, 5, 1) / 86_400_000), 18 * 60).toISOString()).toBe(
      '2026-06-01T16:00:00.000Z'
    );
    expect(
      parisInstant(Math.floor(Date.UTC(2026, 11, 1) / 86_400_000), 18 * 60).toISOString()
    ).toBe('2026-12-01T17:00:00.000Z');
  });

  it('a repeated October time takes its FIRST reading (the earlier instant)', () => {
    const day = Math.floor(Date.UTC(2026, 9, 25) / 86_400_000);
    expect(parisInstant(day, 2 * 60 + 30).toISOString()).toBe('2026-10-25T00:30:00.000Z');
  });

  it('a March time that does not exist lands an hour later', () => {
    const day = Math.floor(Date.UTC(2026, 2, 29) / 86_400_000);
    expect(parisInstant(day, 2 * 60 + 30).toISOString()).toBe('2026-03-29T01:30:00.000Z');
    expect(parisTimeExists(day, 2 * 60 + 30)).toBe(false);
    expect(parisTimeExists(day, 3 * 60 + 30)).toBe(true);
  });
});

describe('a series whose session falls in the spring gap', () => {
  it('is refused with a typed code, so DTSTART, EXDATE and RECURRENCE-ID always agree', () => {
    // Sunday 2026-03-22 02:30 Paris exists (01:30Z); Sunday 2026-03-29 02:30 does not.
    const start = new Date('2026-03-22T01:30:00Z');
    expect(
      refusal(() =>
        normaliseRecurrence({ weekdays: [7], intervalWeeks: 1, until: '2026-04-05' }, start)
      )
    ).toBe('RECURRENCE_TIME_IN_DST_GAP');
    expect(
      refusal(() =>
        normaliseRecurrence({ weekdays: [7], intervalWeeks: 1, until: '2026-03-28' }, start)
      )
    ).toBeNull();
  });
});

describe('moves that wait for the BDE', () => {
  const rule = { weekdays: [1], intervalWeeks: 1, until: '2026-11-02' };
  const second = new Date('2026-10-26T17:00:00Z');
  const moved = (moveStatus: 'pending' | 'validated' | 'rejected') =>
    exception({
      originalStart: second,
      shiftMinutes: 120,
      moveStatus,
      moveRejectionReason: moveStatus === 'rejected' ? 'room taken' : null,
    });

  it('a pending move is not applied to a public read, and is flagged', () => {
    const o = expandSeries({ startsAt: START, endsAt: END }, rule, [moved('pending')])[1];
    expect(o.startsAt.toISOString()).toBe('2026-10-26T17:00:00.000Z');
    expect(o.movePending).toBe(true);
    expect(o.state).toBe('regular');
  });

  it('a reader of pending work sees it applied, still flagged', () => {
    const o = expandSeries({ startsAt: START, endsAt: END }, rule, [moved('pending')], {
      showPendingMoves: true,
    })[1];
    expect(o.startsAt.toISOString()).toBe('2026-10-26T19:00:00.000Z');
    expect(o.movePending).toBe(true);
  });

  it('a validated move is applied; a rejected one never is and says why', () => {
    const ok = expandSeries({ startsAt: START, endsAt: END }, rule, [moved('validated')])[1];
    expect(ok.startsAt.toISOString()).toBe('2026-10-26T19:00:00.000Z');
    const no = expandSeries({ startsAt: START, endsAt: END }, rule, [moved('rejected')], {
      showPendingMoves: true,
    })[1];
    expect(no.startsAt.toISOString()).toBe('2026-10-26T17:00:00.000Z');
    expect(no.moveRejected).toBe(true);
    expect(no.moveRejectionReason).toBe('room taken');
  });

  it('a pending move does not hold back a cancel or a reword of the same row', () => {
    const row = exception({
      originalStart: second,
      shiftMinutes: 120,
      moveStatus: 'pending',
      title: 'Special',
    });
    const o = expandSeries({ startsAt: START, endsAt: END }, rule, [row])[1];
    expect(o.title).toBe('Special');
    expect(o.startsAt.toISOString()).toBe('2026-10-26T17:00:00.000Z');
  });
});
