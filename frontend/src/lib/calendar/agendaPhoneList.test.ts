import { describe, expect, it } from 'vitest';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import {
  canShowNextMonth,
  canShowNextWeek,
  canShowPreviousMonth,
  canShowPreviousWeek,
  dayHeadingLabel,
  dayKey,
  dayMarks,
  monthEndOf,
  planScrollToDay,
  shiftWeek,
  weekDaysOf,
  weekNeedsData,
  weekStartOf,
  weekTitleMonth,
  withEmptyFirstDay,
} from './agendaPhoneList';

function ev(id: string, startsAt: string, kind = 'event'): AssociationCalendarFeedEvent {
  return {
    id,
    title: id,
    startsAt,
    endsAt: null,
    kind,
    presentation: 'association',
    status: 'validated',
    coOwners: [],
    associationId: 'a1',
    associationName: 'Cercle',
    associationColor: '#336699',
  } as unknown as AssociationCalendarFeedEvent;
}

const group = (y: number, m: number, d: number) => ({ date: new Date(y, m, d) });

describe('weeks', () => {
  it('finds the Monday of any day, Sunday included', () => {
    // 2026-12-21 is a Monday, 2026-12-27 the Sunday of that week.
    expect(dayKey(weekStartOf(new Date(2026, 11, 21, 15)))).toBe('2026-12-21');
    expect(dayKey(weekStartOf(new Date(2026, 11, 27)))).toBe('2026-12-21');
    expect(dayKey(weekStartOf(new Date(2026, 11, 28)))).toBe('2026-12-28');
  });

  it('lists seven days across a month and a year boundary', () => {
    const days = weekDaysOf(new Date(2026, 11, 28)).map(dayKey);
    expect(days).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
  });

  it('shifts by whole weeks, back as well', () => {
    expect(dayKey(shiftWeek(new Date(2026, 11, 21), 2))).toBe('2027-01-04');
    expect(dayKey(shiftWeek(new Date(2026, 11, 21), -1))).toBe('2026-12-14');
  });

  it('titles a week with the month holding its Thursday', () => {
    // Monday 28 Dec: Thursday is 31 Dec -> December. Monday 25 Jan 2027's week is January.
    expect(weekTitleMonth(new Date(2026, 11, 28)).getMonth()).toBe(11);
    // Monday 29 Mar 2027: Thursday is 1 April -> April, though Monday is in March.
    expect(weekTitleMonth(new Date(2027, 2, 29)).getMonth()).toBe(3);
  });

  it('has no past: the strip stops at the week of the window start', () => {
    const from = new Date(2026, 11, 23); // a Wednesday
    expect(canShowPreviousWeek(new Date(2026, 11, 21), from)).toBe(false);
    expect(canShowPreviousWeek(new Date(2026, 11, 28), from)).toBe(true);
  });

  it('stops at the horizon', () => {
    const horizonEnd = new Date(2027, 11, 31);
    expect(canShowNextWeek(new Date(2027, 11, 20), horizonEnd)).toBe(true);
    expect(canShowNextWeek(new Date(2027, 11, 27), horizonEnd)).toBe(false);
  });

  it('asks for more data only when the week reaches past the loaded end', () => {
    const loadedTo = new Date(2027, 1, 28);
    expect(weekNeedsData(new Date(2027, 1, 22), loadedTo)).toBe(false); // ends Sun 28 Feb
    expect(weekNeedsData(new Date(2027, 2, 1), loadedTo)).toBe(true); // Monday 1 March
  });
});

describe('planScrollToDay', () => {
  const groups = [group(2026, 11, 21), group(2026, 11, 24), group(2027, 0, 5)];
  const loaded = { to: new Date(2027, 2, 31), complete: false };

  it('goes to the row of the day itself', () => {
    expect(planScrollToDay(groups, new Date(2026, 11, 24), loaded)).toEqual({
      kind: 'scroll',
      index: 1,
    });
  });

  it('goes to the next row when the day holds nothing', () => {
    expect(planScrollToDay(groups, new Date(2026, 11, 25), loaded)).toEqual({
      kind: 'scroll',
      index: 2,
    });
  });

  it('treats a day before the window as the window start', () => {
    expect(planScrollToDay(groups, new Date(2026, 11, 1), loaded)).toEqual({
      kind: 'scroll',
      index: 0,
    });
  });

  it('asks for more when the day is beyond the loaded end and more can come', () => {
    expect(planScrollToDay(groups, new Date(2027, 5, 1), loaded)).toEqual({ kind: 'load' });
  });

  it('asks for more when the loaded tail holds no row at or after the day', () => {
    expect(planScrollToDay(groups, new Date(2027, 0, 20), loaded)).toEqual({ kind: 'load' });
  });

  it('settles on the foot once the horizon is reached', () => {
    const done = { ...loaded, complete: true };
    expect(planScrollToDay(groups, new Date(2027, 0, 20), done)).toEqual({ kind: 'end' });
    expect(planScrollToDay(groups, new Date(2028, 0, 20), done)).toEqual({ kind: 'end' });
  });
});

describe('withEmptyFirstDay', () => {
  const today = new Date(2026, 11, 21);

  it('keeps the groups when the first one is already that day', () => {
    const groups = [{ date: today, day: 21, events: [ev('x', '2026-12-21T19:00:00')] }];
    expect(withEmptyFirstDay(groups, today)).toBe(groups);
  });

  it('puts an empty day first when the first event is later, so the list opens on today', () => {
    const later = {
      date: new Date(2026, 11, 24),
      day: 24,
      events: [ev('x', '2026-12-24T19:00:00')],
    };
    const out = withEmptyFirstDay([later], today);
    expect(out.map((g) => dayKey(g.date))).toEqual(['2026-12-21', '2026-12-24']);
    expect(out[0].events).toEqual([]);
  });

  it('gives an empty window one empty day, not nothing', () => {
    expect(withEmptyFirstDay([], today)).toHaveLength(1);
  });
});

describe('dayMarks', () => {
  const events = [
    ev('a', '2026-12-21T09:00:00'),
    ev('b', '2026-12-21T12:00:00'),
    ev('c', '2026-12-21T14:00:00'),
    ev('d', '2026-12-21T18:00:00'),
    ev('brk', '2026-12-22T09:00:00', 'break'),
  ];

  it('caps the colours at three and keeps the true count', () => {
    const marks = dayMarks(events, new Date(2026, 11, 21));
    expect(marks.colours).toHaveLength(3);
    expect(marks.count).toBe(4);
    expect(marks.isBreak).toBe(false);
  });

  it('flags a break without counting it as an event', () => {
    const marks = dayMarks(events, new Date(2026, 11, 22));
    expect(marks.count).toBe(0);
    expect(marks.isBreak).toBe(true);
  });
});

describe('dayHeadingLabel', () => {
  it('writes the weekday and the date with a capital', () => {
    expect(dayHeadingLabel(new Date(2026, 2, 8), 'fr-FR')).toBe('Dimanche 8 mars');
  });
});

describe('the month sheet bounds', () => {
  it('stops at the window month and at the horizon month', () => {
    const from = new Date(2026, 11, 21);
    const horizonEnd = new Date(2027, 11, 31);
    expect(canShowPreviousMonth(new Date(2026, 11, 1), from)).toBe(false);
    expect(canShowPreviousMonth(new Date(2027, 0, 1), from)).toBe(true);
    expect(canShowNextMonth(new Date(2027, 10, 1), horizonEnd)).toBe(true);
    expect(canShowNextMonth(new Date(2027, 11, 1), horizonEnd)).toBe(false);
  });

  it('knows the last day of a month, leap February included', () => {
    expect(dayKey(monthEndOf(new Date(2028, 1, 10)))).toBe('2028-02-29');
    expect(dayKey(monthEndOf(new Date(2026, 11, 1)))).toBe('2026-12-31');
  });
});
