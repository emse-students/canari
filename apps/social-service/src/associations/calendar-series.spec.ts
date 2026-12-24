import { buildAggregatedCalendarIcs } from './calendar-ics.util';
import { normaliseRecurrence, type SeriesException } from './calendar-recurrence';
import { applySeries, seriesModeOf, type SeriesWindow } from './calendar-series-read';
import { planOccurrenceChange, SeriesWriteError } from './calendar-series-write';

const START = new Date('2026-10-19T16:00:00Z'); // Monday 18:00 Paris (CEST)
const END = new Date('2026-10-19T18:00:00Z');
const rule = normaliseRecurrence({ weekdays: [1], intervalWeeks: 1, until: '2026-11-09' }, START);
const OPEN: SeriesWindow = { from: null, to: null, notBefore: null };

const series = {
  id: 'ser1',
  title: 'Theatre',
  description: null as string | null,
  startsAt: START.toISOString(),
  endsAt: END.toISOString(),
  recurrence: rule,
};
const single = {
  id: 'one1',
  title: 'Gala',
  description: null as string | null,
  startsAt: '2026-10-21T18:00:00.000Z',
  endsAt: null,
  recurrence: null,
};
const none = () => [] as SeriesException[];

describe('applySeries', () => {
  it('expand: one entry per session, all carrying the series id and their own key', () => {
    const out = applySeries([series, single], none, OPEN, 'expand') as Array<
      typeof series & { occurrenceKey?: string }
    >;
    expect(out.map((r) => r.id)).toEqual(['ser1', 'one1', 'ser1', 'ser1', 'ser1']);
    const keys = out.filter((r) => r.id === 'ser1').map((r) => r.occurrenceKey);
    expect(new Set(keys).size).toBe(4);
    expect(keys[0]).toBe(`t${START.getTime()}`);
    // a single event is served exactly as before: no new field on it
    expect(out.find((r) => r.id === 'one1')).toEqual(single);
  });

  it('next: the first live session in the window, as an ordinary row (what an older build reads)', () => {
    const out = applySeries(
      [series],
      none,
      { from: new Date('2026-10-27T00:00:00Z'), to: null, notBefore: null },
      'next'
    );
    expect(out).toHaveLength(1);
    expect(out[0].startsAt).toBe('2026-11-02T17:00:00.000Z');
  });

  it('a series with no session left in the window is dropped, not served empty', () => {
    expect(
      applySeries(
        [series],
        none,
        { from: new Date('2027-01-01Z'), to: null, notBefore: null },
        'next'
      )
    ).toEqual([]);
  });

  it('the reader promo cutoff cuts sessions one by one', () => {
    const out = applySeries(
      [series],
      none,
      { from: null, to: null, notBefore: new Date('2026-11-01T00:00:00Z') },
      'expand'
    );
    expect(out.map((r) => r.startsAt)).toEqual([
      '2026-11-02T17:00:00.000Z',
      '2026-11-09T17:00:00.000Z',
    ]);
  });

  it('raw: the row untouched with its changes attached for the iCal export', () => {
    const second = new Date('2026-10-26T17:00:00Z');
    const out = applySeries(
      [series],
      () => [
        {
          originalStart: second,
          scope: 'one',
          cancelled: true,
          title: null,
          description: null,
          shiftMinutes: null,
          durationMinutes: null,
        },
      ],
      OPEN,
      'raw'
    ) as unknown as Array<{ seriesChanges: Array<{ state: string; key: string }> }>;
    expect(out).toHaveLength(1);
    expect(out[0].seriesChanges).toEqual([
      expect.objectContaining({ state: 'cancelled', key: `t${second.getTime()}` }),
    ]);
  });

  it('a corrupt stored rule is served as its first session and reported', () => {
    const seen: string[] = [];
    const out = applySeries(
      [{ ...series, recurrence: { weekdays: 'x' } as never }],
      none,
      OPEN,
      'expand',
      false,
      (id) => seen.push(id)
    );
    expect(out).toHaveLength(1);
    expect(seen).toEqual(['ser1']);
  });

  it('only an explicit opt-in expands', () => {
    expect(seriesModeOf('1')).toBe('expand');
    expect(seriesModeOf('true')).toBe('expand');
    expect(seriesModeOf(undefined)).toBe('next');
    expect(seriesModeOf('0')).toBe('next');
  });
});

describe('planOccurrenceChange', () => {
  const base = { startsAt: START, endsAt: END };
  const key = (iso: string) => `t${new Date(iso).getTime()}`;
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return e instanceof SeriesWriteError ? e.code : 'other';
    }
    return null;
  };

  it('cancelling this session only is an exception row keyed by its original instant', () => {
    expect(
      planOccurrenceChange(base, rule, [], key('2026-10-26T17:00:00Z'), {
        scope: 'one',
        cancelled: true,
      })
    ).toMatchObject({
      kind: 'upsert',
      row: { cancelled: true, scope: 'one', originalStart: new Date('2026-10-26T17:00:00Z') },
    });
  });

  it('cancelling the following ends the series on the last kept session', () => {
    expect(
      planOccurrenceChange(base, rule, [], key('2026-11-02T17:00:00Z'), {
        scope: 'following',
        cancelled: true,
      })
    ).toEqual({
      kind: 'truncate',
      until: '2026-10-26',
      deleteFrom: new Date('2026-11-02T17:00:00Z'),
    });
  });

  it('refuses with typed codes', () => {
    const at = (k: string, input: Parameters<typeof planOccurrenceChange>[4]) =>
      code(() => planOccurrenceChange(base, rule, [], k, input));
    expect(at('nope', { scope: 'one', cancelled: true })).toBe('OCCURRENCE_KEY_INVALID');
    expect(at('t1', { scope: 'one', cancelled: true })).toBe('OCCURRENCE_NOT_FOUND');
    expect(at(key('2026-10-19T16:00:00Z'), { scope: 'following', cancelled: true })).toBe(
      'OCCURRENCE_CANCEL_ALL'
    );
    expect(at(key('2026-10-26T17:00:00Z'), { scope: 'one', shiftMinutes: 8 * 24 * 60 })).toBe(
      'OCCURRENCE_SHIFT_TOO_FAR'
    );
    expect(at(key('2026-10-26T17:00:00Z'), { scope: 'one', durationMinutes: 0 })).toBe(
      'OCCURRENCE_DURATION_INVALID'
    );
  });

  it('an empty change restores the session', () => {
    expect(
      planOccurrenceChange(base, rule, [], key('2026-10-26T17:00:00Z'), { scope: 'one' })
    ).toMatchObject({ kind: 'clear', scope: 'one' });
  });
});

describe('the series in the iCal export', () => {
  const row = {
    id: 'ser1',
    title: 'Theatre',
    description: null,
    startsAt: START.toISOString(),
    endsAt: END.toISOString(),
    associationName: 'BDA',
    associationSlug: 'bda',
    recurrence: rule,
    seriesChanges: [
      {
        key: 'k1',
        originalStart: '2026-10-26T17:00:00.000Z',
        state: 'cancelled' as const,
        startsAt: '2026-10-26T17:00:00.000Z',
        endsAt: null,
        title: null,
        description: null,
      },
      {
        key: 'k2',
        originalStart: '2026-11-02T17:00:00.000Z',
        state: 'changed' as const,
        startsAt: '2026-11-03T17:30:00.000Z',
        endsAt: '2026-11-03T19:30:00.000Z',
        title: 'Theatre (salle B)',
        description: null,
      },
    ],
  };
  const ics = buildAggregatedCalendarIcs([row, { ...row, id: 'x', recurrence: null }], {
    frontendBaseUrl: 'http://x',
  });

  it('writes one RRULE in Paris local time, with its zone, an EXDATE and a RECURRENCE-ID override', () => {
    expect(ics).toContain('BEGIN:VTIMEZONE\r\nTZID:Europe/Paris');
    expect(ics).toContain('DTSTART;TZID=Europe/Paris:20261019T180000');
    expect(ics).toContain('RRULE:FREQ=WEEKLY;INTERVAL=1;WKST=MO;BYDAY=MO;UNTIL=20261109T225900Z');
    expect(ics).toContain('EXDATE;TZID=Europe/Paris:20261026T180000');
    expect(ics).toContain('RECURRENCE-ID;TZID=Europe/Paris:20261102T180000');
    expect(ics).toContain('DTSTART;TZID=Europe/Paris:20261103T183000');
    expect(ics).toContain('SUMMARY:Theatre (salle B) - BDA');
    // master and override share the UID: that is what binds them
    expect(ics.match(/UID:ser1@canari/g)).toHaveLength(2);
  });

  it('keeps a well-formed calendar and leaves a feed without series exactly as it was', () => {
    expect(ics.startsWith('BEGIN:VCALENDAR')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR')).toBe(true);
    const plain = buildAggregatedCalendarIcs([{ ...row, recurrence: null }], {
      frontendBaseUrl: 'http://x',
    });
    expect(plain).not.toContain('VTIMEZONE');
    expect(plain).not.toContain('RRULE');
  });
});
