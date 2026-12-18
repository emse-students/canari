import { describe, expect, it } from 'vitest';
import {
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
    const values = Array.from(
      { length: 100_000 },
      (_, i) => `20261215T${String(i % 24).padStart(2, '0')}0000Z`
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
    const lines = Array.from({ length: 200 }, () => `RDATE:${values.slice(0, 400).join(',')}`);
    const many = parseIcsEvents(
      wrap(ev('UID:y', 'DTSTART:20261201T080000Z', 'RRULE:FREQ=YEARLY;COUNT=1', ...lines)),
      dec
    );
    expect(many.events.length).toBeLessThanOrEqual(MAX_OCCURRENCES);
    expect(many.truncated).toBe(true);
    expect(many.work).toBeLessThanOrEqual(MAX_WORK + 1);
  });

  it('caps the BY* lists: a huge BYDAY list is read at 400 entries, an over-long line is dropped', () => {
    const big = parseIcsEvents(
      wrap(
        ev('UID:b', 'DTSTART:20261201T080000Z', `RRULE:FREQ=DAILY;BYDAY=${'MO,'.repeat(9000)}TU`)
      ),
      dec
    );
    expect(big.work).toBeLessThan(MAX_WORK);
    const huge = parseIcsEvents(
      wrap(
        ev('UID:h', 'DTSTART:20261201T080000Z', `RRULE:FREQ=DAILY;BYDAY=${'MO,'.repeat(700_000)}TU`)
      ),
      dec
    );
    // The line is over the cap: dropped, so the event is the single occurrence it declares.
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
