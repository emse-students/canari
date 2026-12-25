import { describe, expect, it } from 'vitest';
import {
  isSession,
  movesSession,
  occurrenceFormValuesFrom,
  occurrencePayload,
  wallMinutes,
  type EditableSession,
} from './occurrenceChange';
import { toDatetimeLocalValue } from '$lib/utils/dates';

/** A device-local wall time as an ISO instant, so the test holds in any time zone. */
const at = (y: number, mo: number, d: number, h: number, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).toISOString();

const session = (
  over: Partial<EditableSession> = {}
): EditableSession & { originalStartsAt: string } => ({
  title: 'Theatre',
  description: null,
  startsAt: at(2026, 10, 26, 18),
  endsAt: at(2026, 10, 26, 20),
  occurrenceKey: 't1',
  originalStartsAt: at(2026, 10, 26, 18),
  series: {
    startsAt: at(2026, 10, 19, 18),
    endsAt: at(2026, 10, 19, 20),
    title: 'Theatre',
    description: null,
  },
  ...over,
});

describe('wallMinutes', () => {
  it('reads a datetime-local as wall minutes, so a difference ignores the zone', () => {
    expect(wallMinutes('2026-10-26T19:30')! - wallMinutes('2026-10-26T18:00')!).toBe(90);
    expect(wallMinutes('2026-10-27T18:00')! - wallMinutes('2026-10-26T18:00')!).toBe(1440);
  });
  it('refuses what is not a local time', () => {
    expect(wallMinutes('')).toBeNull();
    expect(wallMinutes('2026-10-26')).toBeNull();
  });
});

describe('occurrencePayload: the difference from the SERIES, never from the shown session', () => {
  it('an untouched form sends only the scope (the server clears the row)', () => {
    const ev = session();
    expect(occurrencePayload(ev, occurrenceFormValuesFrom(ev), 'one')).toEqual({ scope: 'one' });
  });

  it('a later start is a shift in wall minutes from the ORIGINAL instant', () => {
    const ev = session();
    const v = {
      ...occurrenceFormValuesFrom(ev),
      start: toDatetimeLocalValue(at(2026, 10, 26, 19, 30)),
      end: toDatetimeLocalValue(at(2026, 10, 26, 21, 30)),
    };
    expect(occurrencePayload(ev, v, 'following')).toEqual({ scope: 'following', shiftMinutes: 90 });
  });

  it('a moved session resends its shift when only the title changes, or the PUT would drop the move', () => {
    const ev = session({ startsAt: at(2026, 10, 27, 18), endsAt: at(2026, 10, 27, 20) });
    const v = { ...occurrenceFormValuesFrom(ev), title: 'Theatre (salle B)' };
    expect(occurrencePayload(ev, v, 'one')).toEqual({
      scope: 'one',
      title: 'Theatre (salle B)',
      shiftMinutes: 1440,
    });
  });

  it('a different length is sent as the duration, the series length is not', () => {
    const ev = session();
    const longer = {
      ...occurrenceFormValuesFrom(ev),
      end: toDatetimeLocalValue(at(2026, 10, 26, 21)),
    };
    expect(occurrencePayload(ev, longer, 'one')).toEqual({ scope: 'one', durationMinutes: 180 });
  });

  it('an end before the start is refused', () => {
    const ev = session();
    const v = { ...occurrenceFormValuesFrom(ev), end: toDatetimeLocalValue(at(2026, 10, 26, 17)) };
    expect(occurrencePayload(ev, v, 'one')).toBeNull();
  });
});

describe('movesSession and isSession', () => {
  it('only a shift or a duration moves a session', () => {
    expect(movesSession({ scope: 'one', title: 'x' })).toBe(false);
    expect(movesSession({ scope: 'one', shiftMinutes: 5 })).toBe(true);
    expect(movesSession({ scope: 'one', durationMinutes: 5 })).toBe(true);
  });
  it('a row is a session when it carries its key and original instant', () => {
    expect(isSession({ occurrenceKey: 't1', originalStartsAt: 'x' })).toBe(true);
    expect(isSession({ occurrenceKey: 't1' })).toBe(false);
    expect(isSession({})).toBe(false);
  });
});
