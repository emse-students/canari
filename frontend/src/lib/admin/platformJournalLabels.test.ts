import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { PLATFORM_OWNED_FIELDS } from '$lib/admin/platformConfig';
import { journalFieldLabel, journalValueLabel } from './platformJournalLabels';

describe('platform journal labels', () => {
  it('labels every field a section owns, never leaving the raw name', () => {
    for (const field of Object.values(PLATFORM_OWNED_FIELDS).flat()) {
      expect(journalFieldLabel(field), field).not.toBe(field);
    }
  });

  it('reads a mode value as its picker label and a payment provider as its name', () => {
    expect(journalValueLabel('mailMode', 'on')).toBe(m.admin_platform_mail_mode_on());
    expect(journalValueLabel('paymentProvider', 'lydia')).toBe('Lydia');
  });

  it('names a retired setting in plain words, so its past changes stay readable', () => {
    expect(journalFieldLabel('liveReplaysMode')).toBe(
      m.admin_platform_retired_live_replays_mode_label()
    );
    expect(journalValueLabel('liveReplaysMode', 'on')).toBe('on');
  });

  it('keeps the retired group calls switch readable: its own name and its two option labels', () => {
    expect(journalFieldLabel('groupCallsMode')).toBe(
      m.admin_platform_retired_group_calls_mode_label()
    );
    expect(journalValueLabel('groupCallsMode', 'mesh')).toBe(
      m.admin_platform_group_calls_mode_mesh()
    );
    expect(journalValueLabel('groupCallsMode', 'off')).toBe(
      m.admin_platform_group_calls_mode_off()
    );
  });

  it('keeps the retired push switch readable: its own name and its two option labels', () => {
    expect(journalFieldLabel('pushMode')).toBe(m.admin_platform_retired_push_mode_label());
    expect(journalValueLabel('pushMode', 'wake')).toBe(m.admin_platform_push_mode_wake());
    expect(journalValueLabel('pushMode', 'full')).toBe(m.admin_platform_push_mode_full());
    expect(journalValueLabel('pushMode', 'newmode')).toBe('newmode');
    expect(journalValueLabel('pushMode', null)).toBeNull();
  });

  it('leaves an unknown field, an unknown value, a free value and null as they are', () => {
    expect(journalFieldLabel('futureSetting')).toBe('futureSetting');
    expect(journalValueLabel('futureSetting', 'x')).toBe('x');
    expect(journalValueLabel('minClientVersion', '1.2.3')).toBe('1.2.3');
    expect(journalValueLabel('minClientVersion', null)).toBeNull();
  });
});
