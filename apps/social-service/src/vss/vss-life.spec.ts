import {
  DEFAULT_ERASE_DELAY_DAYS,
  DEFAULT_RETENTION_YEARS,
  deletableIn,
  destroyWeek,
  eraseDueWeek,
  mondayOnOrAfter,
  reminderDue,
  schemeNumbers,
} from './vss-life';

/** Every date here is a Monday unless it says otherwise: the server keeps nothing finer. */
describe('the weeks a dossier is acted on in', () => {
  it('rounds to the next Monday, never back', () => {
    expect(mondayOnOrAfter('2026-12-14')).toBe('2026-12-14');
    expect(mondayOnOrAfter('2026-12-15')).toBe('2026-12-21');
    expect(mondayOnOrAfter('2026-12-20')).toBe('2026-12-21');
  });

  it('falls due an erase no sooner than its delay after the END of the request week', () => {
    // Asked for in the week of the 14th (so by the end of the 20th at the latest): 14 days later is the 4th.
    expect(eraseDueWeek('2026-12-14', 14)).toBe('2027-01-04');
    // A delay that is not a whole number of weeks rounds up.
    expect(eraseDueWeek('2026-12-14', 15)).toBe('2027-01-11');
    expect(eraseDueWeek('2026-12-14', 1)).toBe('2026-12-28');
    for (const delay of [1, 7, 14, 15, 21, 30, 365]) {
      const due = new Date(`${eraseDueWeek('2026-12-14', delay)}T00:00:00Z`).getTime();
      const latestRequest = new Date('2026-12-21T00:00:00Z').getTime();
      expect(due - latestRequest).toBeGreaterThanOrEqual(delay * 86_400_000);
    }
  });

  it('destroys a closed dossier the stated years after the end of its closure week', () => {
    expect(destroyWeek('2026-12-14', 5)).toBe('2031-12-22');
    expect(destroyWeek('2026-12-14', 1)).toBe('2027-12-27');
    for (const years of [1, 5, 30]) {
      const due = new Date(`${destroyWeek('2026-12-14', years)}T00:00:00Z`);
      const latestClosure = new Date('2026-12-21T00:00:00Z');
      latestClosure.setUTCFullYear(latestClosure.getUTCFullYear() + years);
      expect(due.getTime()).toBeGreaterThanOrEqual(latestClosure.getTime());
    }
  });

  it('reminds a dossier left received from two weeks after its filing week, and not before', () => {
    expect(reminderDue('2026-12-14', '2026-12-21')).toBe(false);
    expect(reminderDue('2026-12-14', '2026-12-28')).toBe(true);
    expect(reminderDue('2026-12-14', '2027-03-01')).toBe(true);
  });
});

describe('the numbers a scheme publishes', () => {
  it('reads them from the signed document', () => {
    expect(schemeNumbers('{"retentionYears":7,"eraseDelayDays":30}')).toEqual({
      retentionYears: 7,
      eraseDelayDays: 30,
    });
  });

  it('gives the defaults for what it does not say, or says out of bounds', () => {
    const defaults = {
      retentionYears: DEFAULT_RETENTION_YEARS,
      eraseDelayDays: DEFAULT_ERASE_DELAY_DAYS,
    };
    expect(DEFAULT_RETENTION_YEARS).toBe(5);
    expect(DEFAULT_ERASE_DELAY_DAYS).toBe(14);
    for (const content of [null, 'not json', '[]', '{}', '{"retentionYears":"5"}']) {
      expect(schemeNumbers(content)).toEqual(defaults);
    }
    expect(schemeNumbers('{"retentionYears":0,"eraseDelayDays":0}')).toEqual(defaults);
    expect(schemeNumbers('{"retentionYears":31,"eraseDelayDays":366}')).toEqual(defaults);
    expect(schemeNumbers('{"retentionYears":2.5,"eraseDelayDays":1e9}')).toEqual(defaults);
    // One number out of bounds does not take the other with it.
    expect(schemeNumbers('{"retentionYears":9,"eraseDelayDays":0}')).toEqual({
      retentionYears: 9,
      eraseDelayDays: DEFAULT_ERASE_DELAY_DAYS,
    });
  });
});

describe('the allowlist of deletion', () => {
  const now = '2026-12-14';
  const row = (over: object) => ({
    state: 'taken' as const,
    closedWeek: null,
    destroyWeek: null,
    eraseDueWeek: null,
    ...over,
  });

  it('permits a due erase, and a closed dossier whose retention ran out', () => {
    expect(deletableIn(row({ eraseDueWeek: '2026-12-14' }), now)).toBe(true);
    expect(deletableIn(row({ eraseDueWeek: '2026-12-07' }), now)).toBe(true);
    expect(deletableIn(row({ state: 'closed', destroyWeek: '2026-12-14' }), now)).toBe(true);
  });

  it('permits nothing else', () => {
    expect(deletableIn(row({ eraseDueWeek: '2026-12-21' }), now)).toBe(false);
    expect(deletableIn(row({ state: 'closed', destroyWeek: '2026-12-21' }), now)).toBe(false);
    // A destruction date on a dossier that is not closed (no honest write leaves one) deletes nothing.
    for (const state of ['received', 'taken', 'withdrawn'] as const) {
      expect(deletableIn(row({ state, destroyWeek: '2020-01-06' }), now)).toBe(false);
    }
    expect(deletableIn(row({ state: 'closed' }), now)).toBe(false);
    expect(deletableIn(row({}), now)).toBe(false);
  });
});
