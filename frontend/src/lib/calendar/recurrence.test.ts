import { describe, expect, it } from 'vitest';
import {
  blankEventFormValues,
  eventFormValuesFrom,
  toCreatePayload,
  toUpdatePayload,
  validateEventForm,
  type EventFormValues,
} from './eventForm';
import {
  defaultSeriesEnd,
  describeRecurrence,
  enableRecurrence,
  isoWeekdayOf,
  recurrenceDraftFrom,
  recurrencePayload,
  recurrenceRefusal,
} from './recurrence';
import { eventKey, onePerEvent } from './eventKey';

/**
 * RECURRING EVENTS, THE FORM'S HALF (owner, 2026-12-24). The rule, its validation and its expansion
 * are the server's (`calendar-recurrence.spec.ts`); what is pinned here is what the form SENDS and
 * the identity a list keys a session by.
 */
// Monday 2026-10-19, 18:00 local.
const MONDAY = '2026-10-19T18:00';

const form = (over: Partial<EventFormValues> = {}): EventFormValues => ({
  ...blankEventFormValues(),
  title: 'Theatre',
  start: MONDAY,
  end: '2026-10-19T20:00',
  ...over,
});

describe('the default end of a series', () => {
  it('is 30 June of this school year, or the next one from July', () => {
    expect(defaultSeriesEnd(new Date(2026, 9, 19))).toBe('2027-06-30');
    expect(defaultSeriesEnd(new Date(2027, 2, 1))).toBe('2027-06-30');
    expect(defaultSeriesEnd(new Date(2027, 6, 2))).toBe('2028-06-30');
  });
});

describe('switching "Repeat" on', () => {
  it('ticks the weekday of the start and proposes the end of the school year', () => {
    expect(isoWeekdayOf(MONDAY)).toBe(1);
    expect(isoWeekdayOf('2026-10-25T10:00')).toBe(7);
    const on = enableRecurrence(form().recurrence, MONDAY);
    expect(on).toMatchObject({
      enabled: true,
      weekdays: [1],
      intervalWeeks: 1,
      until: '2027-06-30',
    });
  });

  it('never erases a choice already made', () => {
    const chosen = {
      ...enableRecurrence(form().recurrence, MONDAY),
      weekdays: [1, 3],
      until: '2026-12-14',
    };
    expect(enableRecurrence(chosen, MONDAY)).toMatchObject({
      weekdays: [1, 3],
      until: '2026-12-14',
    });
  });
});

describe('what the form refuses before sending', () => {
  const on = enableRecurrence(form().recurrence, MONDAY);
  const refusal = (r: Partial<typeof on>) => recurrenceRefusal({ ...on, ...r }, MONDAY)?.() ?? null;

  it('nothing while the repetition is off, a sentence for each broken rule', () => {
    expect(recurrenceRefusal(form().recurrence, MONDAY)).toBeNull();
    expect(refusal({})).toBeNull();
    expect(refusal({ weekdays: [] })).toBeTruthy();
    expect(refusal({ weekdays: [3] })).toBeTruthy(); // the start is a Monday
    expect(refusal({ until: '' })).toBeTruthy(); // no series without an end
    expect(refusal({ until: '2026-10-12' })).toBeTruthy();
  });

  it('blocks the save through validateEventForm', () => {
    const values = form({ recurrence: { ...on, until: '' } });
    expect(validateEventForm(values, {}).ok).toBe(false);
    expect(validateEventForm(form({ recurrence: on }), {}).ok).toBe(true);
  });

  it('does not judge a repetition left on while the kind is a break (it is never sent)', () => {
    expect(
      validateEventForm(form({ kind: 'break', recurrence: { ...on, until: '' } }), {}).ok
    ).toBe(true);
  });
});

describe('the payloads', () => {
  const on = { ...enableRecurrence(form().recurrence, MONDAY), weekdays: [3, 1], intervalWeeks: 2 };

  it('a create carries the rule, weekdays sorted, and nothing when off or a break', () => {
    expect(toCreatePayload(form({ recurrence: on }), {}).recurrence).toEqual({
      weekdays: [1, 3],
      intervalWeeks: 2,
      until: '2027-06-30',
    });
    expect(toCreatePayload(form(), {})).not.toHaveProperty('recurrence');
    expect(
      toCreatePayload(form({ kind: 'break', recurrence: on }), { canSetKind: true })
    ).not.toHaveProperty('recurrence');
  });

  it('an update sends the rule from the organiser side only', () => {
    expect(toUpdatePayload(form({ recurrence: on }), {}).recurrence).toEqual(recurrencePayload(on));
    expect(toUpdatePayload(form({ recurrence: on, writeSide: 'partner' }), {})).not.toHaveProperty(
      'recurrence'
    );
    expect(toUpdatePayload(form({ recurrence: on, writeSide: 'unknown' }), {})).not.toHaveProperty(
      'recurrence'
    );
  });

  it('switching a stored series off sends null; an event that never repeated sends nothing', () => {
    const stored = recurrenceDraftFrom({ weekdays: [1], intervalWeeks: 1, until: '2026-12-14' });
    expect(
      toUpdatePayload(form({ recurrence: { ...stored, enabled: false } }), {}).recurrence
    ).toBeNull();
    expect(toUpdatePayload(form(), {})).not.toHaveProperty('recurrence');
  });
});

describe('a session opens the series, never itself', () => {
  it('seeds start, end and title from the series as stored and keeps the rule', () => {
    const rule = { weekdays: [1], intervalWeeks: 1, until: '2026-11-09' };
    const values = eventFormValuesFrom({
      associationId: 'a',
      // the session row: moved and reworded by an exception
      title: 'Theatre (salle B)',
      description: null,
      startsAt: '2026-11-03T17:30:00.000Z',
      endsAt: null,
      recurrence: rule,
      series: {
        startsAt: '2026-10-19T16:00:00.000Z',
        endsAt: '2026-10-19T18:00:00.000Z',
        title: 'Theatre',
        description: null,
      },
    });
    expect(values.title).toBe('Theatre');
    expect(new Date(values.start).toISOString()).toBe('2026-10-19T16:00:00.000Z');
    expect(values.recurrence).toMatchObject({ enabled: true, stored: true, weekdays: [1] });
  });
});

describe('describing a rule', () => {
  it('says every week, or one week in N, with the days and the end', () => {
    const weekly = describeRecurrence(
      { weekdays: [1, 3], intervalWeeks: 1, until: '2027-06-30' },
      'fr'
    );
    expect(weekly).toContain('lundi');
    expect(weekly).toContain('mercredi');
    expect(weekly).toContain('30 juin');
    expect(
      describeRecurrence({ weekdays: [3], intervalWeeks: 2, until: '2027-06-30' }, 'fr')
    ).toContain('Une semaine sur 2');
  });
});

describe('the key of a row', () => {
  it('a single event keeps its bare id, sessions of a series are told apart', () => {
    expect(eventKey({ id: 'e1' })).toBe('e1');
    expect(eventKey({ id: 'e1', occurrenceKey: 't1' })).toBe('e1~t1');
    expect(eventKey({ id: 'e1', occurrenceKey: 't1' })).not.toBe(
      eventKey({ id: 'e1', occurrenceKey: 't2' })
    );
  });

  it('onePerEvent keeps the first session of each event, in order', () => {
    const rows = [{ id: 'a', occurrenceKey: 't1' }, { id: 'b' }, { id: 'a', occurrenceKey: 't2' }];
    expect(onePerEvent(rows)).toEqual([rows[0], rows[1]]);
  });
});
