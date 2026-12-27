import { describe, expect, it, vi, beforeEach } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';
import { SocialApiError } from '$lib/associations/api';
import {
  REMINDER_DELAYS,
  eventReminderFromValue,
  eventReminderLabel,
  eventReminderOptions,
  participationErrorMessage,
  seriesShortcuts,
  sessionOptions,
  type SessionSummary,
} from './eventParticipation';

beforeEach(() => setLocale('fr', { reload: false }));

describe('the four reminder choices (owner, 2026-12-24)', () => {
  it('offers none, 1 h, 1 day and 1 day and 1 h, in that order, each worded in French', () => {
    expect(REMINDER_DELAYS).toEqual([60, 1440, 1500]);
    expect(eventReminderOptions().map((o) => o.label)).toEqual([
      'Pas de rappel',
      '1 h avant',
      '1 jour avant',
      '1 jour et 1 h avant',
    ]);
    expect(eventReminderOptions().map((o) => o.value)).toEqual(['none', '60', '1440', '1500']);
  });

  it('reads a picked value back to a delay, and anything else as no reminder (never a guess)', () => {
    expect(eventReminderFromValue('1500')).toBe(1500);
    expect(eventReminderFromValue('none')).toBeNull();
    expect(eventReminderFromValue('90')).toBeNull();
    expect(eventReminderFromValue('')).toBeNull();
    expect(eventReminderLabel(null)).toBe(m.event_participation_reminder_none());
  });
});

describe('participationErrorMessage', () => {
  const refusal = (code: string, status = 409) => new SocialApiError('x', code, status);

  it('words each typed refusal, the full session included, from its CODE', () => {
    expect(participationErrorMessage(refusal('EVENT_PARTICIPATION_FULL'))).toBe(
      m.event_participation_error_full()
    );
    expect(participationErrorMessage(refusal('EVENT_PARTICIPATION_MODE_HAS_PARTICIPANTS'))).toBe(
      m.event_participation_error_mode_has_participants()
    );
  });

  it("never prints the server's English for a code it does not know", () => {
    const text = participationErrorMessage(
      new SocialApiError('Server said something', 'WHATEVER', 500)
    );
    expect(text).not.toContain('Server said something');
    expect(vi.isMockFunction(text)).toBe(false);
  });
});

describe('the series shortcuts (owner, 2026-12-24: toutes les seances)', () => {
  const session = (over: Partial<SessionSummary> = {}): SessionSummary => ({
    key: 't1',
    startsAt: '2027-01-04T17:00:00.000Z',
    count: 0,
    full: false,
    joined: false,
    ...over,
  });

  it('offers nothing for a single event, or a series with one session left', () => {
    expect(seriesShortcuts(null)).toEqual({ join: false, leave: false });
    expect(seriesShortcuts([session()])).toEqual({ join: false, leave: false });
  });

  it('offers to join while a session is still open to the reader, and to leave once in one', () => {
    expect(seriesShortcuts([session(), session({ key: 't2' })])).toEqual({
      join: true,
      leave: false,
    });
    expect(seriesShortcuts([session({ joined: true }), session({ key: 't2' })])).toEqual({
      join: true,
      leave: true,
    });
    expect(
      seriesShortcuts([session({ joined: true }), session({ key: 't2', joined: true })])
    ).toEqual({ join: false, leave: true });
  });

  it('does not offer to join when every session the reader is not in is full', () => {
    expect(
      seriesShortcuts([session({ joined: true }), session({ key: 't2', full: true })]).join
    ).toBe(false);
  });

  it('names each session by its day and time, and says where the reader stands', () => {
    const options = sessionOptions([
      session({ key: 'a', joined: true }),
      session({ key: 'b', full: true }),
      session({ key: 'c' }),
    ]);
    expect(options.map((o) => o.value)).toEqual(['a', 'b', 'c']);
    expect(options[0].description).toBe(m.event_participation_session_joined());
    expect(options[1].description).toBe(m.event_participation_session_full());
    expect(options[2].description).toBeUndefined();
    expect(options[0].label).toMatch(/\d/);
  });

  it('words the two new refusals from their CODE', () => {
    expect(
      participationErrorMessage(new SocialApiError('x', 'EVENT_PARTICIPATION_NOT_A_SERIES', 409))
    ).toBe(m.event_participation_error_not_a_series());
    expect(
      participationErrorMessage(new SocialApiError('x', 'EVENT_PARTICIPATION_BAD_OCCURRENCE', 400))
    ).toBe(m.event_participation_error_bad_session());
  });
});
