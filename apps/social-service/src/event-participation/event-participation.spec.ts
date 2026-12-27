import {
  DEFAULT_PARTICIPATION_MODE,
  REMINDER_DELAYS,
  effectiveMode,
  eventReminderLine,
  isLimitReached,
  isOccurrenceKey,
  isReminderDelay,
  reminderDueAt,
} from './event-participation';

describe('event participation helpers', () => {
  it('offers exactly the four choices: none (null), 1 h, 1 day, 1 day and 1 h', () => {
    expect([...REMINDER_DELAYS]).toEqual([60, 1440, 1500]);
    for (const ok of [60, 1440, 1500]) expect(isReminderDelay(ok)).toBe(true);
    for (const bad of [0, 30, 120, 10080, '60', null, undefined, NaN]) {
      expect(isReminderDelay(bad)).toBe(false);
    }
  });

  it("keys a session by '' or the ORIGINAL instant t<ms>, and nothing else", () => {
    for (const ok of ['', 't0', 't1798000000000']) expect(isOccurrenceKey(ok)).toBe(true);
    for (const bad of [
      't',
      'T1',
      't-1',
      '1',
      't1.5',
      't12345678901234567',
      ' ',
      'x'.repeat(30),
      null,
    ]) {
      expect(isOccurrenceKey(bad)).toBe(false);
    }
  });

  it("recognises the database's seat refusal by its code AND its message, not another CHECK", () => {
    expect(isLimitReached({ code: '23514', message: 'event_participant_limit_reached' })).toBe(
      true
    );
    expect(
      isLimitReached({
        driverError: { code: '23514' },
        message: 'x: event_participant_limit_reached',
      })
    ).toBe(true);
    expect(
      isLimitReached({ code: '23514', message: 'violates check constraint "reminderMinutes"' })
    ).toBe(false);
    expect(isLimitReached({ code: '23505', message: 'event_participant_limit_reached' })).toBe(
      false
    );
    expect(isLimitReached(null)).toBe(false);
  });

  it('reads a form mode with no linked form as no registration at all', () => {
    expect(effectiveMode('form', null)).toBe('none');
    expect(effectiveMode('form', 'f')).toBe('form');
    expect(effectiveMode('simple', null)).toBe('simple');
    expect(DEFAULT_PARTICIPATION_MODE).toBe('none');
  });

  it('puts the reminder at the start minus the chosen delay', () => {
    const start = new Date('2027-01-20T19:00:00Z');
    expect(reminderDueAt(start, 1500).toISOString()).toBe('2027-01-19T18:00:00.000Z');
  });

  it("words the push line with the time alone on the event's own day, with the date otherwise", () => {
    const start = Date.parse('2027-01-20T19:00:00Z'); // 20:00 in Paris
    expect(
      eventReminderLine('Theatre', start, Date.parse('2027-01-20T16:00:00Z'), 'Europe/Paris')
    ).toBe('Theatre · 20:00');
    expect(
      eventReminderLine('Theatre', start, Date.parse('2027-01-19T18:00:00Z'), 'Europe/Paris')
    ).toBe('Theatre · 20/01 20:00');
  });
});
