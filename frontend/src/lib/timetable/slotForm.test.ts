import { describe, expect, it } from 'vitest';
import { slotFromForm } from './slotForm';

const base = {
  title: ' Revision ',
  allDay: false,
  start: '2026-12-22T14:00',
  end: '2026-12-22T16:00',
  day: '2026-12-22',
};

describe('slotFromForm', () => {
  it('builds a timed slot as two instants, with the title trimmed', () => {
    const out = slotFromForm(base);
    expect(out).toMatchObject({ ok: true, slot: { t: 'Revision', ad: false } });
    if (out.ok) {
      expect(new Date(out.slot.s).getTime()).toBe(new Date('2026-12-22T14:00').getTime());
      expect(new Date(out.slot.e).getTime()).toBe(new Date('2026-12-22T16:00').getTime());
    }
  });

  it('builds an all-day slot ending the NEXT day, as the parser reads an all-day event', () => {
    expect(slotFromForm({ ...base, allDay: true })).toEqual({
      ok: true,
      slot: { t: 'Revision', s: '2026-12-22', e: '2026-12-23', ad: true },
    });
    expect(slotFromForm({ ...base, allDay: true, day: '2026-12-31' })).toMatchObject({
      slot: { e: '2027-01-01' },
    });
  });

  it('refuses an empty title, an end that is not after the start, and a date that does not parse', () => {
    expect(slotFromForm({ ...base, title: '  ' })).toEqual({ ok: false, reason: 'title' });
    expect(slotFromForm({ ...base, end: base.start })).toEqual({ ok: false, reason: 'end' });
    expect(slotFromForm({ ...base, start: '' })).toEqual({ ok: false, reason: 'invalid' });
    expect(slotFromForm({ ...base, allDay: true, day: '' })).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });
});
