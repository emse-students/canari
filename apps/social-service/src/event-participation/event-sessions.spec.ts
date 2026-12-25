import type { SeriesException } from '../associations/calendar-recurrence';
import { changedSessionKeys, isSeries, liveSessionsOf, type SeriesRow } from './event-sessions';

/** Mondays 18:00 Paris, four sessions: 2027-01-04, 11, 18, 25 (winter, UTC+1). */
const row: SeriesRow = {
  startsAt: new Date('2027-01-04T17:00:00Z'),
  endsAt: new Date('2027-01-04T19:00:00Z'),
  recurrence: { weekdays: [1], intervalWeeks: 1, until: '2027-01-25' },
};
const key = (iso: string) => `t${new Date(iso).getTime()}`;
const SECOND = '2027-01-11T17:00:00Z';

const move = (over: Partial<SeriesException>): SeriesException => ({
  originalStart: new Date(SECOND),
  scope: 'one',
  cancelled: false,
  title: null,
  description: null,
  shiftMinutes: null,
  durationMinutes: null,
  moveStatus: null,
  moveRejectionReason: null,
  ...over,
});

describe('liveSessionsOf', () => {
  it('lists every session of a series, keyed by its original instant', () => {
    expect(liveSessionsOf(row, []).map((s) => s.key)).toEqual([
      key('2027-01-04T17:00:00Z'),
      key(SECOND),
      key('2027-01-18T17:00:00Z'),
      key('2027-01-25T17:00:00Z'),
    ]);
  });

  it('drops a cancelled session and shows a validated move at its new time, under the same key', () => {
    const cancelled = liveSessionsOf(row, [move({ cancelled: true })]);
    expect(cancelled).toHaveLength(3);
    const moved = liveSessionsOf(row, [move({ shiftMinutes: 120, moveStatus: 'validated' })]);
    const second = moved.find((s) => s.key === key(SECOND))!;
    expect(second.startsAt.toISOString()).toBe('2027-01-11T19:00:00.000Z');
  });

  it('is empty for a row that is no series', () => {
    expect(liveSessionsOf({ ...row, recurrence: null }, [])).toEqual([]);
    expect(isSeries({ recurrence: null })).toBe(false);
    expect(isSeries(row)).toBe(true);
  });
});

describe('changedSessionKeys: only the session that moved', () => {
  it('names the ONE session a validated move shifts, never its siblings', () => {
    const after = [move({ shiftMinutes: 60, moveStatus: 'validated' })];
    expect(changedSessionKeys(row, [], after)).toEqual([key(SECOND)]);
  });

  it('names nothing for a move still waiting for the BDE, and nothing for a refused one', () => {
    expect(
      changedSessionKeys(row, [], [move({ shiftMinutes: 60, moveStatus: 'pending' })])
    ).toEqual([]);
    expect(
      changedSessionKeys(row, [], [move({ shiftMinutes: 60, moveStatus: 'rejected' })])
    ).toEqual([]);
  });

  it('names the session when the BDE then validates the move, and when the move is undone', () => {
    const pending = [move({ shiftMinutes: 60, moveStatus: 'pending' })];
    const validated = [move({ shiftMinutes: 60, moveStatus: 'validated' })];
    expect(changedSessionKeys(row, pending, validated)).toEqual([key(SECOND)]);
    expect(changedSessionKeys(row, validated, [])).toEqual([key(SECOND)]);
  });

  it('a reworded session keeps its time and its reminder', () => {
    expect(changedSessionKeys(row, [], [move({ title: 'Autre titre' })])).toEqual([]);
  });

  it('a "following" move names every session it reaches, and only those', () => {
    const following = move({ scope: 'following', shiftMinutes: 30, moveStatus: 'validated' });
    expect(changedSessionKeys(row, [], [following])).toEqual(
      [key(SECOND), key('2027-01-18T17:00:00Z'), key('2027-01-25T17:00:00Z')].sort()
    );
  });
});
