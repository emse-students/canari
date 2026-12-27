import { type SeriesException } from './calendar-recurrence';
import { planOccurrenceChange, SeriesWriteError } from './calendar-series-write';

const BASE = {
  startsAt: new Date('2026-10-19T16:00:00Z'),
  endsAt: new Date('2026-10-19T18:00:00Z'),
};
const RULE = { weekdays: [1], intervalWeeks: 1, until: '2026-11-02' };
const KEY = (iso: string) => `t${new Date(iso).getTime()}`;
const SECOND = KEY('2026-10-26T17:00:00Z');

function code(fn: () => unknown): string | null {
  try {
    fn();
  } catch (e) {
    return e instanceof SeriesWriteError ? e.code : `unexpected:${String(e)}`;
  }
  return null;
}

const cancelRow = (iso: string): SeriesException => ({
  originalStart: new Date(iso),
  scope: 'one',
  cancelled: true,
  title: null,
  description: null,
  shiftMinutes: null,
  durationMinutes: null,
});

describe('planOccurrenceChange: moves ask again on a validated series (owner, 2026-12-24)', () => {
  it('a move of a validated series is pending, alone', () => {
    const plan = planOccurrenceChange(
      BASE,
      RULE,
      [],
      SECOND,
      { scope: 'one', shiftMinutes: 60 },
      true
    );
    expect(plan).toMatchObject({ kind: 'upsert', row: { moveStatus: 'pending' } });
  });

  it('a move of a series still pending rides on the series validation', () => {
    const plan = planOccurrenceChange(
      BASE,
      RULE,
      [],
      SECOND,
      { scope: 'one', shiftMinutes: 60 },
      false
    );
    expect(plan).toMatchObject({ row: { moveStatus: 'validated' } });
  });

  it('a cancel or a reword needs no validation', () => {
    const plan = planOccurrenceChange(
      BASE,
      RULE,
      [],
      SECOND,
      { scope: 'one', title: 'Sketch' },
      true
    );
    expect(plan).toMatchObject({ row: { moveStatus: null } });
  });

  it('resending an identical accepted move keeps it accepted; another move asks again', () => {
    const accepted: SeriesException = {
      originalStart: new Date('2026-10-26T17:00:00Z'),
      scope: 'one',
      cancelled: false,
      title: null,
      description: null,
      shiftMinutes: 60,
      durationMinutes: null,
      moveStatus: 'validated',
    };
    expect(
      planOccurrenceChange(BASE, RULE, [accepted], SECOND, { scope: 'one', shiftMinutes: 60 }, true)
    ).toMatchObject({ row: { moveStatus: 'validated' } });
    expect(
      planOccurrenceChange(BASE, RULE, [accepted], SECOND, { scope: 'one', shiftMinutes: 90 }, true)
    ).toMatchObject({ row: { moveStatus: 'pending' } });
  });
});

describe('planOccurrenceChange: never cancel the last live session', () => {
  it('refuses cancelling the last live one by one', () => {
    const others = [cancelRow('2026-10-19T16:00:00Z'), cancelRow('2026-10-26T17:00:00Z')];
    expect(
      code(() =>
        planOccurrenceChange(BASE, RULE, others, KEY('2026-11-02T17:00:00Z'), {
          scope: 'one',
          cancelled: true,
        })
      )
    ).toBe('OCCURRENCE_CANCEL_ALL');
  });

  it('refuses ending the series when every earlier session is already cancelled', () => {
    expect(
      code(() =>
        planOccurrenceChange(BASE, RULE, [cancelRow('2026-10-19T16:00:00Z')], SECOND, {
          scope: 'following',
          cancelled: true,
        })
      )
    ).toBe('OCCURRENCE_CANCEL_ALL');
  });

  it('still allows cancelling a session while another stays live', () => {
    expect(
      planOccurrenceChange(BASE, RULE, [], SECOND, { scope: 'one', cancelled: true })
    ).toMatchObject({ kind: 'upsert' });
  });
});

describe('planOccurrenceChange: a pending move survives a change that carries no date', () => {
  const waiting: SeriesException = {
    originalStart: new Date('2026-10-26T17:00:00Z'),
    scope: 'one',
    cancelled: false,
    title: null,
    description: null,
    shiftMinutes: 90,
    durationMinutes: null,
    moveStatus: 'pending',
  };

  it('a reword keeps the waiting shift, still pending', () => {
    const plan = planOccurrenceChange(
      BASE,
      RULE,
      [waiting],
      SECOND,
      { scope: 'one', title: 'Sketch' },
      true
    );
    expect(plan).toMatchObject({
      kind: 'upsert',
      row: { title: 'Sketch', shiftMinutes: 90, moveStatus: 'pending' },
    });
  });

  it('an explicit new shift replaces it; a rejected move is not carried', () => {
    expect(
      planOccurrenceChange(BASE, RULE, [waiting], SECOND, { scope: 'one', shiftMinutes: 30 }, true)
    ).toMatchObject({ row: { shiftMinutes: 30, moveStatus: 'pending' } });
    const refused = { ...waiting, moveStatus: 'rejected' as const };
    expect(
      planOccurrenceChange(BASE, RULE, [refused], SECOND, { scope: 'one', title: 'Sketch' }, true)
    ).toMatchObject({ row: { shiftMinutes: null, moveStatus: null } });
  });
});
