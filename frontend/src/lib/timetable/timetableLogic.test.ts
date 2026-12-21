import { describe, expect, it } from 'vitest';
import type { LinkRead, TimetableLinkView } from './api';
import {
  addDays,
  eventsOnDay,
  hourBounds,
  isEmsePortalLink,
  layoutDay,
  monthGrid,
  readWindow,
  startOfWeek,
  stepAnchor,
  toCalEvents,
  toHttpsLink,
  touchesDay,
  weekDays,
  windowCovers,
  type CalEvent,
} from './timetableLogic';

const link = (id: string, hidden = false): TimetableLinkView => ({
  id,
  name: `Lien ${id}`,
  color: '#2f6fed',
  hidden,
  maskedUrl: 'https://portal.example.org/...',
});

/** A timed lesson on a local day, from `h1` to `h2` hours. */
function lesson(day: Date, h1: number, h2: number, title = 'Cours'): CalEvent {
  return {
    key: `${title}-${h1}`,
    linkId: 'a',
    linkName: 'A',
    color: '#2f6fed',
    uid: title,
    occ: '',
    title,
    allDay: false,
    start: new Date(day.getFullYear(), day.getMonth(), day.getDate(), h1),
    end: new Date(day.getFullYear(), day.getMonth(), day.getDate(), h2),
    room: null,
    description: null,
    teacher: null,
  };
}

const MONDAY = new Date(2026, 10, 9); // 9 November 2026 is a Monday

describe('weeks and months', () => {
  it('starts the week on Monday', () => {
    expect(startOfWeek(new Date(2026, 10, 15)).getDate()).toBe(9);
    expect(weekDays(new Date(2026, 10, 12)).map((d) => d.getDate())).toEqual([
      9, 10, 11, 12, 13, 14, 15,
    ]);
  });

  it('draws every week that touches the month, Monday first', () => {
    const weeks = monthGrid(new Date(2026, 10, 20));
    expect(weeks[0][0].getDate()).toBe(26); // 26 October
    expect(weeks[weeks.length - 1][6].getDate()).toBe(6); // 6 December
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });
});

describe('the previous and next arrows', () => {
  const wed = new Date(2026, 11, 16, 9, 30);

  it('moves the phone day by a whole week, keeping the weekday', () => {
    for (const view of ['day', 'week', 'list'] as const) {
      const next = stepAnchor(view, wed, 1);
      expect([next.getDate(), next.getMonth(), next.getDay()]).toEqual([23, 11, 3]);
      const prev = stepAnchor(view, wed, -1);
      expect([prev.getDate(), prev.getMonth(), prev.getDay()]).toEqual([9, 11, 3]);
    }
  });

  it('crosses a month and a year edge without losing the weekday', () => {
    const sat = new Date(2026, 11, 26);
    const next = stepAnchor('day', sat, 1);
    expect([next.getFullYear(), next.getMonth(), next.getDate(), next.getDay()]).toEqual([
      2027, 0, 2, 6,
    ]);
    expect(stepAnchor('day', next, -1).getDate()).toBe(26);
  });

  it('keeps the weekday across a clock change', () => {
    const sun = new Date(2026, 2, 22); // the week before the spring clock change (29 March)
    expect(stepAnchor('day', sun, 1).getDay()).toBe(0);
    expect(stepAnchor('day', sun, 1).getDate()).toBe(29);
  });

  it('moves the month view by one month, to its first day', () => {
    const next = stepAnchor('month', new Date(2026, 11, 16), 1);
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2027, 0, 1]);
    expect(stepAnchor('month', new Date(2026, 0, 31), 1).getMonth()).toBe(1);
  });
});

describe('overlap columns (the week grid)', () => {
  it('puts two simultaneous lessons side by side and gives a later one the full width again', () => {
    const placed = layoutDay(
      [lesson(MONDAY, 8, 10, 'A'), lesson(MONDAY, 9, 11, 'B'), lesson(MONDAY, 13, 14, 'C')],
      MONDAY
    );
    const by = Object.fromEntries(placed.map((p) => [p.event.title, p]));
    expect([by.A.column, by.B.column]).toEqual([0, 1]);
    expect([by.A.columns, by.B.columns]).toEqual([2, 2]);
    expect([by.C.column, by.C.columns]).toEqual([0, 1]);
  });

  it('reuses a freed column inside one overlapping group', () => {
    const placed = layoutDay(
      [lesson(MONDAY, 8, 12, 'long'), lesson(MONDAY, 8, 9, 'x'), lesson(MONDAY, 9, 10, 'y')],
      MONDAY
    );
    const by = Object.fromEntries(placed.map((p) => [p.event.title, p]));
    expect(by.x.column).not.toBe(by.long.column);
    expect(by.y.column).toBe(by.x.column);
    expect(by.long.columns).toBe(2);
  });

  it('keeps a zero-length lesson visible and widens the hours to hold early and late ones', () => {
    const placed = layoutDay([lesson(MONDAY, 6, 6, 'tot'), lesson(MONDAY, 21, 22, 'tard')], MONDAY);
    expect(placed[0].endMin - placed[0].startMin).toBeGreaterThan(0);
    expect(hourBounds(placed)).toEqual({ first: 6, last: 22 });
    expect(hourBounds([])).toEqual({ first: 8, last: 19 });
  });

  it('clips a lesson running past midnight to the day it is drawn on', () => {
    const night = lesson(MONDAY, 22, 23, 'nuit');
    night.end = new Date(2026, 10, 10, 2);
    expect(layoutDay([night], MONDAY)[0].endMin).toBe(1440);
    expect(layoutDay([night], addDays(MONDAY, 1))[0].startMin).toBe(0);
  });
});

describe('what a day holds', () => {
  it('lists all-day lessons first, a multi-day one on each of its days, and ends exclusive', () => {
    const holiday: CalEvent = {
      ...lesson(MONDAY, 0, 0, 'Vacances'),
      allDay: true,
      start: new Date(2026, 10, 11),
      end: new Date(2026, 10, 13),
    };
    const events = [lesson(MONDAY, 9, 10), holiday];
    expect(touchesDay(holiday, new Date(2026, 10, 11))).toBe(true);
    expect(touchesDay(holiday, new Date(2026, 10, 12))).toBe(true);
    expect(touchesDay(holiday, new Date(2026, 10, 13))).toBe(false);
    expect(
      eventsOnDay(
        [...events, lesson(new Date(2026, 10, 11), 8, 9, 'Tot')],
        new Date(2026, 10, 11)
      )[0].title
    ).toBe('Vacances');
  });
});

describe('toCalEvents - "Mes liens"', () => {
  const reads: LinkRead[] = [
    {
      linkId: 'a',
      status: 'ok',
      truncated: false,
      events: [
        {
          uid: '1',
          occ: '',
          title: 'Algebre',
          start: '2026-11-09T08:00:00.000Z',
          end: '2026-11-09T09:00:00.000Z',
          allDay: false,
          room: 'F-204',
          description: null,
          teacher: null,
        },
        {
          uid: '2',
          occ: '',
          title: 'Ferie',
          start: '2026-11-11',
          end: '2026-11-12',
          allDay: true,
          room: null,
          description: null,
          teacher: null,
        },
      ],
    },
    {
      linkId: 'b',
      status: 'ok',
      truncated: false,
      events: [
        {
          uid: '3',
          occ: '',
          title: 'Sport',
          start: '2026-11-09T10:00:00.000Z',
          end: '2026-11-09T11:00:00.000Z',
          allDay: false,
          room: null,
          description: null,
          teacher: null,
        },
      ],
    },
  ];

  it('draws the lessons of every shown link, with its colour and name', () => {
    const events = toCalEvents(reads, [link('a'), link('b')]);
    expect(events.map((e) => e.title)).toEqual(['Algebre', 'Sport', 'Ferie']);
    expect(events[0]).toMatchObject({ linkName: 'Lien a', color: '#2f6fed', room: 'F-204' });
  });

  it('leaves a hidden link out, and reads an all-day date as a local midnight', () => {
    const events = toCalEvents(reads, [link('a'), link('b', true)]);
    expect(events.map((e) => e.title)).toEqual(['Algebre', 'Ferie']);
    const day = events.find((e) => e.allDay)!;
    expect([
      day.start.getFullYear(),
      day.start.getMonth(),
      day.start.getDate(),
      day.start.getHours(),
    ]).toEqual([2026, 10, 11, 0]);
  });
});

describe('the read window', () => {
  it('is under the server cap and covers what it was built around', () => {
    const { from, to } = readWindow(MONDAY);
    expect((to.getTime() - from.getTime()) / 86_400_000).toBeLessThan(400);
    expect(
      windowCovers({ from: from.toISOString(), to: to.toISOString() }, MONDAY, addDays(MONDAY, 7))
    ).toBe(true);
    expect(
      windowCovers(
        { from: from.toISOString(), to: to.toISOString() },
        addDays(MONDAY, 400),
        addDays(MONDAY, 407)
      )
    ).toBe(false);
    expect(windowCovers(null, MONDAY, addDays(MONDAY, 1))).toBe(false);
  });
});

describe('a pasted link', () => {
  const FICTIONAL = 'portail.emse.fr/ics/fictional-code-0000.ics';
  it('reads webcal as https', () => {
    expect(toHttpsLink(` webcal://${FICTIONAL} `)).toBe(`https://${FICTIONAL}`);
    expect(toHttpsLink(`WEBCALS://${FICTIONAL}`)).toBe(`https://${FICTIONAL}`);
  });

  it('recognises the school portal host, and only it', () => {
    expect(isEmsePortalLink(`https://${FICTIONAL}`)).toBe(true);
    expect(isEmsePortalLink(`webcal://${FICTIONAL}`)).toBe(true);
    expect(isEmsePortalLink('https://portail.emse.fr.evil.example/ics/a.ics')).toBe(false);
    expect(isEmsePortalLink('https://example.org/a.ics')).toBe(false);
    expect(isEmsePortalLink('not a link')).toBe(false);
  });
});
