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
