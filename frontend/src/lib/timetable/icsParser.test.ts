import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  INSTANT_COST,
  MAX_OCCURRENCES,
  MAX_WORK,
  cachedZoneCount,
  localToInstant,
  parseIcsEvents,
  resolveZone,
} from './icsParser';

const wrap = (...events: string[]): string =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//fiction//EN', ...events, 'END:VCALENDAR', ''].join(
    '\r\n'
  );
const ev = (...lines: string[]): string => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const window = (from: string, to: string) => ({ from: new Date(from), to: new Date(to) });

describe('parseIcsEvents - single events', () => {
  it('reads a UTC event with room, description and organiser, and nothing invented', () => {
    const ics = wrap(
      ev(
        'UID:a1',
        'DTSTART:20261109T080000Z',
        'DTEND:20261109T094500Z',
        'SUMMARY:Algebre\\, TD 3',
        'LOCATION:Salle F-204',
        'DESCRIPTION:Chapitre 4\\nApporter la calculatrice',
        'ORGANIZER;CN="Dupont, Anne":mailto:x@example.org'
      ),
      ev('UID:a2', 'DTSTART:20261109T100000Z', 'DTEND:20261109T113000Z', 'SUMMARY:Sans details')
    );
    const { events } = parseIcsEvents(ics, window('2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z'));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      title: 'Algebre, TD 3',
      start: '2026-11-09T08:00:00.000Z',
      end: '2026-11-09T09:45:00.000Z',
      room: 'Salle F-204',
      description: 'Chapitre 4\nApporter la calculatrice',
      teacher: 'Dupont, Anne',
      allDay: false,
    });
    expect(events[1]).toMatchObject({ room: null, description: null, teacher: null });
  });

  it('unfolds long lines', () => {
    const ics = wrap(
      ev(
        'UID:f',
        'DTSTART:20261109T080000Z',
        'DTEND:20261109T090000Z',
        'SUMMARY:Un titre tres',
        ' long qui continue'
      )
    );
    expect(
      parseIcsEvents(ics, window('2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z')).events[0].title
    ).toBe('Un titre treslong qui continue');
  });

  it('reads TZID local times in their zone, summer and winter', () => {
    const ics = wrap(
      ev(
        'UID:s',
        'DTSTART;TZID=Europe/Paris:20260709T080000',
        'DTEND;TZID=Europe/Paris:20260709T100000',
        'SUMMARY:Ete'
      ),
      ev(
        'UID:w',
        'DTSTART;TZID=Europe/Paris:20261209T080000',
        'DTEND;TZID=Europe/Paris:20261209T100000',
        'SUMMARY:Hiver'
      )
    );
    const { events } = parseIcsEvents(ics, window('2026-07-01T00:00:00Z', '2026-12-31T00:00:00Z'));
    expect(events.map((e) => e.start)).toEqual([
      '2026-07-09T06:00:00.000Z',
      '2026-12-09T07:00:00.000Z',
    ]);
  });

  it('reads a Windows zone name, and floating times in the default zone', () => {
    expect(resolveZone('Romance Standard Time')).toBe('Europe/Paris');
    expect(resolveZone('Not/AZone')).toBeNull();
    const ics = wrap(
      ev('UID:fl', 'DTSTART:20261209T080000', 'DTEND:20261209T090000', 'SUMMARY:Flottant')
    );
    expect(
      parseIcsEvents(ics, window('2026-12-09T00:00:00Z', '2026-12-10T00:00:00Z')).events[0].start
    ).toBe('2026-12-09T07:00:00.000Z');
  });

  it('reads all-day events with an exclusive end, and DURATION', () => {
    const ics = wrap(
      ev('UID:d', 'DTSTART;VALUE=DATE:20261211', 'DTEND;VALUE=DATE:20261213', 'SUMMARY:Vacances'),
      ev('UID:e', 'DTSTART;VALUE=DATE:20261215', 'SUMMARY:Un jour'),
      ev('UID:g', 'DTSTART:20261209T080000Z', 'DURATION:PT1H30M', 'SUMMARY:Duree')
    );
    const { events } = parseIcsEvents(ics, window('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z'));
    const byUid = Object.fromEntries(events.map((e) => [e.uid, e]));
    expect(byUid.d).toMatchObject({ allDay: true, start: '2026-12-11', end: '2026-12-13' });
    expect(byUid.e).toMatchObject({ allDay: true, start: '2026-12-15', end: '2026-12-16' });
    expect(byUid.g.end).toBe('2026-12-09T09:30:00.000Z');
  });

  it('keeps only events inside the window and drops cancelled ones', () => {
    const ics = wrap(
      ev('UID:in', 'DTSTART:20261109T080000Z', 'DTEND:20261109T090000Z', 'SUMMARY:Dedans'),
      ev('UID:out', 'DTSTART:20261201T080000Z', 'DTEND:20261201T090000Z', 'SUMMARY:Dehors'),
      ev(
        'UID:x',
        'DTSTART:20261109T100000Z',
        'DTEND:20261109T110000Z',
        'STATUS:CANCELLED',
        'SUMMARY:Annule'
      )
    );
    expect(
      parseIcsEvents(ics, window('2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z')).events.map(
        (e) => e.uid
      )
    ).toEqual(['in']);
  });
});

describe('parseIcsEvents - recurrences', () => {
  it('expands a weekly rule at the same wall time across the autumn DST change', () => {
    const ics = wrap(
      ev(
        'UID:r',
        'DTSTART;TZID=Europe/Paris:20261019T080000',
        'DTEND;TZID=Europe/Paris:20261019T100000',
        'RRULE:FREQ=WEEKLY;COUNT=3',
        'SUMMARY:Cours'
      )
    );
    const { events } = parseIcsEvents(ics, window('2026-10-01T00:00:00Z', '2026-12-31T00:00:00Z'));
    expect(events.map((e) => e.start)).toEqual([
      '2026-10-19T06:00:00.000Z',
      '2026-10-26T07:00:00.000Z',
      '2026-11-02T07:00:00.000Z',
    ]);
    expect(events[1].end).toBe('2026-10-26T09:00:00.000Z');
  });

  it('honours BYDAY, INTERVAL, UNTIL and EXDATE', () => {
    const ics = wrap(
      ev(
        'UID:r',
        'DTSTART:20261102T080000Z',
        'DTEND:20261102T090000Z',
        'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20261130T235959Z',
        'EXDATE:20261111T080000Z',
        'SUMMARY:Cours'
      )
    );
    const { events } = parseIcsEvents(ics, window('2026-11-01T00:00:00Z', '2027-01-01T00:00:00Z'));
    // 2 Nov (Mon), 4 Nov (Wed), then the week of 9 is skipped by INTERVAL=2, 16 Nov (Mon), 18 (Wed), 30 Nov (Mon)
    // 11 Nov would be in an off week; the EXDATE is exercised in the next test with an on-week date.
    expect(events.map((e) => e.start.slice(0, 10))).toEqual([
      '2026-11-02',
      '2026-11-04',
      '2026-11-16',
      '2026-11-18',
      '2026-11-30',
    ]);
  });

  it('removes an EXDATE occurrence', () => {
    const ics = wrap(
      ev(
        'UID:r',
        'DTSTART:20261102T080000Z',
        'DTEND:20261102T090000Z',
        'RRULE:FREQ=DAILY;COUNT=4',
        'EXDATE:20261103T080000Z',
        'SUMMARY:C'
      )
    );
    expect(
      parseIcsEvents(ics, window('2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z')).events.map((e) =>
        e.start.slice(0, 10)
      )
    ).toEqual(['2026-11-02', '2026-11-04', '2026-11-05']);
  });

  it('replaces an occurrence by its RECURRENCE-ID override and drops a cancelled override', () => {
    const ics = wrap(
      ev(
        'UID:r',
        'DTSTART:20261102T080000Z',
        'DTEND:20261102T090000Z',
        'RRULE:FREQ=DAILY;COUNT=3',
        'SUMMARY:Normal'
      ),
      ev(
        'UID:r',
        'RECURRENCE-ID:20261103T080000Z',
        'DTSTART:20261103T140000Z',
        'DTEND:20261103T150000Z',
        'SUMMARY:Deplace'
      ),
      ev(
        'UID:r',
        'RECURRENCE-ID:20261104T080000Z',
        'DTSTART:20261104T080000Z',
        'DTEND:20261104T090000Z',
        'STATUS:CANCELLED',
        'SUMMARY:Annule'
      )
    );
    const { events } = parseIcsEvents(ics, window('2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z'));
    expect(events.map((e) => `${e.title}@${e.start.slice(0, 13)}`)).toEqual([
      'Normal@2026-11-02T08',
      'Deplace@2026-11-03T14',
    ]);
  });

  it('expands MONTHLY with an ordinal weekday and the last Friday', () => {
    const ics = wrap(
      ev(
        'UID:m',
        'DTSTART:20261002T120000Z',
        'DTEND:20261002T130000Z',
        'RRULE:FREQ=MONTHLY;BYDAY=1FR;COUNT=3',
        'SUMMARY:Premier vendredi'
      ),
      ev(
        'UID:l',
        'DTSTART:20261030T120000Z',
        'DTEND:20261030T130000Z',
        'RRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=3',
        'SUMMARY:Dernier vendredi'
      )
    );
    const { events } = parseIcsEvents(ics, window('2026-10-01T00:00:00Z', '2027-01-31T00:00:00Z'));
    expect(events.filter((e) => e.uid === 'm').map((e) => e.start.slice(0, 10))).toEqual([
      '2026-10-02',
      '2026-11-06',
      '2026-12-04',
    ]);
    expect(events.filter((e) => e.uid === 'l').map((e) => e.start.slice(0, 10))).toEqual([
      '2026-10-30',
      '2026-11-27',
      '2026-12-25',
    ]);
  });

  it('expands YEARLY and an all-day recurrence', () => {
    const ics = wrap(
      ev('UID:y', 'DTSTART;VALUE=DATE:20250101', 'RRULE:FREQ=YEARLY', 'SUMMARY:Nouvel an')
    );
    const { events } = parseIcsEvents(ics, window('2026-12-01T00:00:00Z', '2028-01-31T00:00:00Z'));
    expect(events.map((e) => e.start)).toEqual(['2027-01-01', '2028-01-01']);
  });

  it('skips a month with no 31st rather than overflowing', () => {
    const ics = wrap(
      ev(
        'UID:z',
        'DTSTART:20261031T100000Z',
        'DTEND:20261031T110000Z',
        'RRULE:FREQ=MONTHLY;COUNT=4',
        'SUMMARY:Fin de mois'
      )
    );
    const { events } = parseIcsEvents(ics, window('2026-10-01T00:00:00Z', '2027-06-01T00:00:00Z'));
    expect(events.map((e) => e.start.slice(0, 10))).toEqual([
      '2026-10-31',
      '2026-12-31',
      '2027-01-31',
      '2027-03-31',
    ]);
  });

  it('CAPS the occurrences and says so (a daily rule over a wide window)', () => {
    const ics = wrap(
      ev(
        'UID:a',
        'DTSTART:20200101T080000Z',
        'DTEND:20200101T090000Z',
        'RRULE:FREQ=DAILY',
        'SUMMARY:A'
      ),
      ev(
        'UID:b',
        'DTSTART:20200101T080000Z',
        'DTEND:20200101T090000Z',
        'RRULE:FREQ=DAILY',
        'SUMMARY:B'
      )
    );
    const out = parseIcsEvents(ics, {
      ...window('2020-01-01T00:00:00Z', '2021-02-05T00:00:00Z'),
      maxOccurrences: 500,
    });
    expect(out.events.length).toBeLessThanOrEqual(500);
    expect(out.truncated).toBe(true);
    expect(MAX_OCCURRENCES).toBe(4000);
  });

  it('cuts a rule that would generate endlessly without a match (bounded candidates)', () => {
    const ics = wrap(
      ev(
        'UID:n',
        'DTSTART:20261002T120000Z',
        'DTEND:20261002T130000Z',
        'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30',
        'SUMMARY:Jamais'
      )
    );
    const out = parseIcsEvents(ics, window('2026-10-01T00:00:00Z', '2027-10-01T00:00:00Z'));
    expect(out.events).toEqual([]);
  });

  it('counts a rule part it does not support instead of failing', () => {
    const ics = wrap(
      ev(
        'UID:u',
        'DTSTART:20261102T080000Z',
        'DTEND:20261102T090000Z',
        'RRULE:FREQ=YEARLY;BYWEEKNO=20;COUNT=1',
        'SUMMARY:U'
      )
    );
    expect(
      parseIcsEvents(ics, window('2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z')).unsupported
    ).toBe(1);
  });
});

describe('parseIcsEvents - malformed input', () => {
  it('skips events without a start or with a bad date, keeps the good ones, never throws', () => {
    const ics = wrap(
      ev('UID:1', 'SUMMARY:Pas de debut'),
      ev('UID:2', 'DTSTART:not-a-date', 'SUMMARY:Date cassee'),
      ev('UID:3', 'DTSTART:20261109T080000Z', 'DTEND:20261109T090000Z', 'SUMMARY:Bon'),
      'BEGIN:VEVENT\r\nUID:4\r\nDTSTART:20261109T100000Z\r\n'
    );
    const out = parseIcsEvents(ics, window('2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z'));
    expect(out.events.map((e) => e.uid)).toEqual(['3']);
    expect(out.skipped).toBe(3);
  });

  it('answers nothing for text that is no calendar, and ignores alarms and unknown components', () => {
    expect(
      parseIcsEvents('garbage\r\n\x00\x01', window('2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z'))
        .events
    ).toEqual([]);
    const ics = wrap(
      'BEGIN:VTIMEZONE\r\nTZID:Europe/Paris\r\nEND:VTIMEZONE',
      ev(
        'UID:v',
        'DTSTART:20261109T080000Z',
        'DTEND:20261109T090000Z',
        'SUMMARY:Avec alarme',
        'BEGIN:VALARM',
        'SUMMARY:alarme',
        'TRIGGER:-PT10M',
        'END:VALARM'
      )
    );
    const out = parseIcsEvents(ics, window('2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z'));
    expect(out.events).toHaveLength(1);
    expect(out.events[0].title).toBe('Avec alarme');
  });

  it('clips an enormous description', () => {
    const ics = wrap(
      ev(
        'UID:big',
        'DTSTART:20261109T080000Z',
        'DTEND:20261109T090000Z',
        'SUMMARY:S',
        `DESCRIPTION:${'x'.repeat(10000)}`
      )
    );
    expect(
      parseIcsEvents(ics, window('2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z')).events[0]
        .description
    ).toHaveLength(2000);
  });
});

describe('localToInstant', () => {
  it('is the wall time in the zone, either side of a change', () => {
    const f = { y: 2026, mo: 3, d: 29, h: 12, mi: 0, s: 0 };
    expect(new Date(localToInstant(f, 'Europe/Paris')).toISOString()).toBe(
      '2026-03-29T10:00:00.000Z'
    );
    expect(new Date(localToInstant({ ...f, d: 28 }, 'Europe/Paris')).toISOString()).toBe(
      '2026-03-28T11:00:00.000Z'
    );
  });
});

describe('parseIcsEvents - hostile files (the work is bounded by a count, never a clock)', () => {
  const DAY = 86_400_000;
  const dec = window('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z');

  it('fast-forwards a series that began in 1990: 50 daily series cost a few thousand units, not a walk', () => {
    const one = (i: number) =>
      ev(
        `UID:d${i}`,
        'DTSTART;TZID=Europe/Paris:19900101T080000',
        'DTEND;TZID=Europe/Paris:19900101T090000',
        'RRULE:FREQ=DAILY;UNTIL=20991231T000000Z'
      );
    const ics = wrap(...Array.from({ length: 50 }, (_, i) => one(i)));
    const r = parseIcsEvents(ics, dec);
    expect(r.truncated).toBe(false);
    expect(r.events).toHaveLength(50 * 31);
    expect(r.work).toBeLessThan(MAX_WORK / 3);
  });

  it('lands on the right days after the fast-forward (the interval stays aligned on the first day)', () => {
    const days = (r: { events: { start: string }[] }) =>
      r.events.map((e) => e.start.slice(0, 10)).sort();
    const daily = parseIcsEvents(
      wrap(ev('UID:a', 'DTSTART:19900101T080000Z', 'RRULE:FREQ=DAILY;INTERVAL=3')),
      dec
    );
    const expected: string[] = [];
    for (let d = 1; d <= 31; d += 1) {
      const gap = (Date.UTC(2026, 11, d) - Date.UTC(1990, 0, 1)) / DAY;
      if (gap % 3 === 0) expected.push(`2026-12-${String(d).padStart(2, '0')}`);
    }
    expect(days(daily)).toEqual(expected);

    const weekly = parseIcsEvents(
      wrap(ev('UID:b', 'DTSTART:19900101T080000Z', 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE')),
      dec
    );
    const weeks: string[] = [];
    for (let d = 1; d <= 31; d += 1) {
      const t = Date.UTC(2026, 11, d);
      const dow = new Date(t).getUTCDay();
      const monday = t - ((dow + 6) % 7) * DAY;
      const w = (monday - Date.UTC(1990, 0, 1)) / DAY / 7;
      if ((dow === 1 || dow === 3) && w % 2 === 0)
        weeks.push(`2026-12-${String(d).padStart(2, '0')}`);
    }
    expect(days(weekly)).toEqual(weeks);

    const monthly = parseIcsEvents(
      wrap(ev('UID:c', 'DTSTART:19900115T080000Z', 'RRULE:FREQ=MONTHLY;INTERVAL=7')),
      window('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z')
    );
    expect(days(monthly)).toEqual(['2026-10-15']);
    const yearly = parseIcsEvents(
      wrap(ev('UID:y', 'DTSTART:19900305T080000Z', 'RRULE:FREQ=YEARLY;INTERVAL=4')),
      window('2026-03-01T00:00:00Z', '2026-04-01T00:00:00Z')
    );
    expect(days(yearly)).toEqual(['2026-03-05']);
  });

  it('stops a file that spends its whole budget, and says so', () => {
    const one = (i: number) =>
      ev(`UID:c${i}`, 'DTSTART;TZID=Europe/Paris:20260101T080000', 'RRULE:FREQ=DAILY;COUNT=100000');
    const r = parseIcsEvents(wrap(...Array.from({ length: 3000 }, (_, i) => one(i))), dec);
    expect(r.truncated).toBe(true);
    expect(r.work).toBeLessThanOrEqual(MAX_WORK + 1);
  });

  it('counts RDATE against the occurrence cap and the budget (a long list is read at 400 values)', () => {
    // Distinct in-window instants (RDATE repeats are folded now): minute, hour, day of December.
    const pad = (n: number) => String(n).padStart(2, '0');
    const values = Array.from(
      { length: 100_000 },
      (_, i) =>
        `202612${pad(1 + (Math.floor(i / 1440) % 31))}T${pad(Math.floor(i / 60) % 24)}${pad(i % 60)}00Z`
    );
    const one = parseIcsEvents(
      wrap(
        ev(
          'UID:x',
          'DTSTART:20261201T080000Z',
          'RRULE:FREQ=YEARLY;COUNT=1',
          `RDATE:${values.slice(0, 1500).join(',')}`
        )
      ),
      dec
    );
    expect(one.events.length).toBeLessThanOrEqual(401);
    // 200 RDATE lines of 400 values each: the occurrence cap stops them.
    const lines = Array.from(
      { length: 200 },
      (_, k) => `RDATE:${values.slice(k * 400, k * 400 + 400).join(',')}`
    );
    const many = parseIcsEvents(
      wrap(ev('UID:y', 'DTSTART:20261201T080000Z', 'RRULE:FREQ=YEARLY;COUNT=1', ...lines)),
      dec
    );
    expect(many.events.length).toBeLessThanOrEqual(MAX_OCCURRENCES);
    expect(many.truncated).toBe(true);
    expect(many.work).toBeLessThanOrEqual(MAX_WORK + 1);
  });

  it('an over-long BYDAY line is dropped whole: the event is the single occurrence it declares', () => {
    const huge = parseIcsEvents(
      wrap(
        ev('UID:h', 'DTSTART:20261201T080000Z', `RRULE:FREQ=DAILY;BYDAY=${'MO,'.repeat(700_000)}TU`)
      ),
      dec
    );
    expect(huge.events).toHaveLength(1);
    expect(huge.work).toBeLessThan(100);
  });

  it('reads the calendar zone line by line (no regex over the whole text)', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'X-WR-TIMEZONE:America/New_York',
      ev('UID:z', 'DTSTART:20261109T080000', 'DTEND:20261109T090000'),
      'END:VCALENDAR',
    ].join('\r\n');
    const r = parseIcsEvents(ics, window('2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z'));
    expect(r.events[0].start).toBe('2026-11-09T13:00:00.000Z');
    const noise = `BEGIN:VCALENDAR\r\n${'X-WR-TIMEZONE\n'.repeat(15_000)}END:VCALENDAR`;
    expect(parseIcsEvents(noise, dec).work).toBe(0);
  });

  it('never caches an invented TZID: the formatter cache holds real zones only', () => {
    resolveZone('Europe/Paris');
    const before = cachedZoneCount();
    for (let i = 0; i < 5000; i += 1) expect(resolveZone(`Invented/Zone${i}`)).toBeNull();
    expect(cachedZoneCount()).toBe(before);
    expect(resolveZone('europe/paris')).toBe('Europe/Paris');
  });
});

/**
 * COST, not units: the real primitives the parser leans on are COUNTED from outside (every date
 * arithmetic goes through `Date.UTC`, every wall-clock conversion through `Intl`'s
 * `formatToParts`), so a bound here cannot be satisfied by a charge that is cheaper than the work.
 * No clock is read.
 */
describe('parseIcsEvents - what a hostile file may cost', () => {
  afterEach(() => vi.restoreAllMocks());

  const dec = window('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z');
  /** The most primitive calls one budget unit may stand for (a conversion is 3 `Date.UTC` per 10 units). */
  const UTC_PER_UNIT = 3;

  function cost(ics: string, win = dec) {
    const utc = vi.spyOn(Date, 'UTC');
    const parts = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
    const result = parseIcsEvents(ics, win);
    const counted = { utc: utc.mock.calls.length, parts: parts.mock.calls.length };
    vi.restoreAllMocks();
    return { result, ...counted };
  }

  /** The budget plus the one charge that may cross it, and the primitives that budget can buy. */
  function expectBounded(c: ReturnType<typeof cost>) {
    expect(c.result.work).toBeLessThanOrEqual(MAX_WORK + 5000);
    expect(c.utc).toBeLessThanOrEqual(UTC_PER_UNIT * (MAX_WORK + 5000));
    expect(c.parts).toBeLessThanOrEqual((2 * (MAX_WORK + 5000)) / INSTANT_COST);
  }

  const many = (n: number, rrule: string, start = '20260101T080000Z') =>
    wrap(
      ...Array.from({ length: n }, (_, i) => ev(`UID:e${i}`, `DTSTART:${start}`, `RRULE:${rrule}`))
    );

  it('400 copies of MO in BYDAY are one MO: the same lessons, the work of one entry', () => {
    const dup = `FREQ=MONTHLY;BYDAY=${'MO,'.repeat(400)}MO;BYMONTHDAY=13,14`;
    const one = 'FREQ=MONTHLY;BYDAY=MO;BYMONTHDAY=13,14';
    const a = cost(many(1, dup));
    const b = cost(many(1, one));
    expect(a.result.events).toEqual(b.result.events);
    expect(a.result.work).toBe(b.result.work);
  });

  it('the reviewed case: a megabyte of events with 400 BYDAY entries and BYMONTHDAY=13,14 stays bounded', () => {
    const rule = `FREQ=MONTHLY;BYDAY=${'MO,'.repeat(399)}MO;BYMONTHDAY=13,14`;
    const ics = many(800, rule);
    expect(ics.length).toBeGreaterThan(900_000);
    const c = cost(ics);
    expectBounded(c);
    // Duplicates are folded, so all of it fits in the budget and every event is read.
    expect(c.result.truncated).toBe(false);
  });

  it('BYMONTHDAY=32 is no rule at all: the event is its single occurrence, for almost no work', () => {
    const c = cost(many(3000, 'FREQ=MONTHLY;BYDAY=MO,MO,MO;BYMONTHDAY=32'));
    expectBounded(c);
    expect(c.result.unsupported).toBe(3000);
    expect(c.result.work).toBe(3000 * (1 + INSTANT_COST));
  });

  it('distinct BYDAY entries are charged for what they cost, and the file ends at its budget', () => {
    const days = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
    const every = [1, 2, 3, 4, 5, -1, -2, -3, -4, -5]
      .flatMap((n) => days.map((d) => `${n}${d}`))
      .concat(days)
      .join(',');
    const c = cost(many(3000, `FREQ=MONTHLY;COUNT=100000;BYDAY=${every}`, '19900101T080000Z'));
    expectBounded(c);
    expect(c.result.truncated).toBe(true);
  });

  it('a month that selects nothing still ends the rule at the window end (BYMONTHDAY=31 in February)', () => {
    const c = cost(many(1, 'FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=31;COUNT=5'));
    expect(c.result.events).toHaveLength(0);
    expect(c.result.truncated).toBe(false);
    // Twelve months of nothing, not the 4000 steps a rule that never stopped would take.
    expect(c.result.work).toBeLessThan(500);
  });

  it('a rule that never selects, with a COUNT, from 1990: bounded by the window end and the budget', () => {
    const c = cost(many(3000, 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30;COUNT=9', '19900101T080000Z'));
    expectBounded(c);
  });

  it('a huge INTERVAL stays inside the range of a Date: one occurrence, no garbage dates', () => {
    for (const freq of ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']) {
      const c = cost(many(1, `FREQ=${freq};INTERVAL=99999999999`, '20261201T080000Z'));
      expect(c.result.events).toHaveLength(1);
      expect(c.result.events[0].start).toBe('2026-12-01T08:00:00.000Z');
    }
  });
});

describe('parseIcsEvents - recurrence details', () => {
  const dec = window('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z');
  const DAY_MS = 86_400_000;
  const days = (r: { events: { start: string }[] }) => r.events.map((e) => e.start.slice(0, 10));

  it('the fast-forward keeps an occurrence that began before the window and is still running', () => {
    // 15-day lessons starting every day: the ones that began two weeks ago still touch 1 December.
    const r = parseIcsEvents(
      wrap(
        ev('UID:long', 'DTSTART:20260101T080000Z', 'DTEND:20260116T080000Z', 'RRULE:FREQ=DAILY')
      ),
      window('2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z')
    );
    expect(days(r)[0]).toBe('2026-11-16');
    expect(r.events).toHaveLength(16);
  });

  it('an RDATE on an event with no RRULE is an added occurrence, at its own time', () => {
    const r = parseIcsEvents(
      wrap(
        ev('UID:r', 'DTSTART:20261201T080000Z', 'DTEND:20261201T090000Z', 'RDATE:20261215T140000Z')
      ),
      dec
    );
    expect(r.events.map((e) => e.start)).toEqual([
      '2026-12-01T08:00:00.000Z',
      '2026-12-15T14:00:00.000Z',
    ]);
    expect(r.events[1].end).toBe('2026-12-15T15:00:00.000Z');
  });

  it('an RDATE beside a rule keeps its own time, not the start time', () => {
    const r = parseIcsEvents(
      wrap(
        ev(
          'UID:r2',
          'DTSTART:20261201T080000Z',
          'RRULE:FREQ=WEEKLY;COUNT=1',
          'RDATE:20261216T170000Z'
        )
      ),
      dec
    );
    expect(r.events.map((e) => e.start)).toEqual([
      '2026-12-01T08:00:00.000Z',
      '2026-12-16T17:00:00.000Z',
    ]);
  });

  it('EXDATE removes an RDATE occurrence too, and an RDATE equal to DTSTART is not a second lesson', () => {
    const r = parseIcsEvents(
      wrap(
        ev(
          'UID:x',
          'DTSTART:20261201T080000Z',
          'DTEND:20261201T090000Z',
          'RDATE:20261201T080000Z,20261210T080000Z,20261215T080000Z',
          'EXDATE:20261210T080000Z'
        )
      ),
      dec
    );
    expect(r.events.map((e) => e.start)).toEqual([
      '2026-12-01T08:00:00.000Z',
      '2026-12-15T08:00:00.000Z',
    ]);
    // Beside a rule too: the 8th is both a weekly occurrence and an RDATE.
    const withRule = parseIcsEvents(
      wrap(
        ev(
          'UID:y',
          'DTSTART:20261201T080000Z',
          'RRULE:FREQ=WEEKLY;COUNT=2',
          'RDATE:20261208T080000Z'
        )
      ),
      dec
    );
    expect(withRule.events).toHaveLength(2);
  });

  it('an RDATE PERIOD value is counted unsupported, not read as a date', () => {
    const r = parseIcsEvents(
      wrap(
        ev(
          'UID:p',
          'DTSTART:20261201T080000Z',
          'RDATE;VALUE=PERIOD:20261215T080000Z/20261215T090000Z'
        )
      ),
      dec
    );
    expect(r.events).toHaveLength(1);
    expect(r.unsupported).toBe(1);
  });

  it('a floating UNTIL is read in the zone of the event, not in the fallback zone', () => {
    const r = parseIcsEvents(
      wrap(
        ev(
          'UID:u',
          'DTSTART;TZID=America/New_York:20261201T080000',
          'RRULE:FREQ=DAILY;UNTIL=20261203T080000'
        )
      ),
      dec
    );
    // Dec 3 08:00 in New York is the last occurrence; read in Paris it would be one short.
    expect(days(r)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
  });

  it('a DAILY COUNT series that began in 2000 reaches the window with its count intact', () => {
    const lastDay = Date.UTC(2026, 11, 15);
    const count = (lastDay - Date.UTC(2000, 0, 1)) / DAY_MS + 1;
    const r = parseIcsEvents(
      wrap(ev('UID:c', 'DTSTART:20000101T080000Z', `RRULE:FREQ=DAILY;COUNT=${count}`)),
      dec
    );
    expect(r.truncated).toBe(false);
    expect(days(r)).toEqual(
      Array.from({ length: 15 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`)
    );
    // And a series that ended before the window gives nothing, without walking it.
    const over = parseIcsEvents(
      wrap(ev('UID:o', 'DTSTART:20000101T080000Z', 'RRULE:FREQ=DAILY;COUNT=500')),
      dec
    );
    expect(over.events).toHaveLength(0);
    expect(over.truncated).toBe(false);
  });

  it('a WEEKLY COUNT series matches a brute-force walk, a first week that starts mid-week included', () => {
    for (const [start, interval, byDay] of [
      ['20000105', 1, 'MO,WE'],
      ['20000105', 2, 'MO,WE,FR'],
      ['20000103', 3, 'TU'],
    ] as const) {
      const expected: string[] = [];
      const t0 = Date.UTC(+start.slice(0, 4), +start.slice(4, 6) - 1, +start.slice(6, 8));
      const want = byDay.split(',').map((d) => ({ MO: 1, TU: 2, WE: 3, TH: 4, FR: 5 })[d as 'MO']);
      const count = 1400;
      let produced = 0;
      for (let d = t0; produced < count; d += DAY_MS) {
        const dow = new Date(d).getUTCDay();
        const weekMonday = d - ((dow + 6) % 7) * DAY_MS;
        const week = Math.round(
          (weekMonday - (t0 - ((new Date(t0).getUTCDay() + 6) % 7) * DAY_MS)) / DAY_MS / 7
        );
        if (!want.includes(dow) || week % interval !== 0) continue;
        produced += 1;
        if (d >= Date.UTC(2026, 11, 1) && d < Date.UTC(2027, 0, 1)) {
          expected.push(new Date(d).toISOString().slice(0, 10));
        }
      }
      const r = parseIcsEvents(
        wrap(
          ev(
            'UID:w',
            `DTSTART:${start}T080000Z`,
            `RRULE:FREQ=WEEKLY;INTERVAL=${interval};BYDAY=${byDay};COUNT=${count}`
          )
        ),
        dec
      );
      expect(days(r)).toEqual(expected);
    }
  });
});

describe('parseIcsEvents - the occurrence key a personal note hangs on', () => {
  const w = window('2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z');

  it('is empty for an event that does not repeat, so a school moving it keeps the note', () => {
    const at = (start: string) =>
      parseIcsEvents(wrap(ev('UID:one', `DTSTART:${start}`, 'SUMMARY:Conf')), w).events[0];
    expect(at('20261109T080000Z').occ).toBe('');
    expect(at('20261110T150000Z').occ).toBe('');
  });

  it('is null for an event the file gave no UID, so a made-up uid is never a session identity', () => {
    const e = parseIcsEvents(wrap(ev('DTSTART:20261109T080000Z', 'SUMMARY:Conf')), w).events[0];
    expect(e.uid).not.toBe('');
    expect(e.occ).toBeNull();
    const series = parseIcsEvents(
      wrap(ev('DTSTART:20261102T080000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'SUMMARY:M')),
      w
    ).events;
    expect(series.map((x) => x.occ)).toEqual([null, null]);
  });

  it('is the original instant of each occurrence of a series, distinct per occurrence', () => {
    const ics = wrap(
      ev('UID:ser', 'DTSTART:20261102T080000Z', 'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:Maths')
    );
    const occs = parseIcsEvents(ics, w).events.map((e) => e.occ);
    expect(occs).toEqual([
      `t${Date.UTC(2026, 10, 2, 8)}`,
      `t${Date.UTC(2026, 10, 9, 8)}`,
      `t${Date.UTC(2026, 10, 16, 8)}`,
    ]);
  });

  it('keeps the RECURRENCE-ID of a moved occurrence, so moving one session keeps its note', () => {
    const series = ev(
      'UID:ser',
      'DTSTART:20261102T080000Z',
      'RRULE:FREQ=WEEKLY;COUNT=3',
      'SUMMARY:Maths'
    );
    const moved = ev(
      'UID:ser',
      'RECURRENCE-ID:20261109T080000Z',
      'DTSTART:20261111T140000Z',
      'SUMMARY:Maths (deplace)'
    );
    const before = parseIcsEvents(wrap(series), w).events.find(
      (e) => e.start === '2026-11-09T08:00:00.000Z'
    )!;
    const after = parseIcsEvents(wrap(series, moved), w).events.find(
      (e) => e.start === '2026-11-11T14:00:00.000Z'
    )!;
    expect(after.occ).toBe(before.occ);
  });
});
