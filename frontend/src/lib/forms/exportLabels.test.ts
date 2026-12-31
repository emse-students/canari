import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { exportLabels } from './api';

describe('exportLabels - the accounting words (G-EXPORT)', () => {
  it('carries the method and reference headers and the word of each stored method', () => {
    const labels = exportLabels({ anonymous: false });
    expect(labels.method).toBe(m.form_export_col_method());
    expect(labels.reference).toBe(m.form_export_col_reference());
    expect(labels.methods).toEqual({
      online: m.form_responses_method_online(),
      cash: m.form_responses_method_cash(),
    });
  });
});

describe('exportLabels - the seat and early-bird words (G-SEATS, G-DATEPRICE)', () => {
  it('carries the three headers', () => {
    const labels = exportLabels({ anonymous: false });
    expect(labels.seats).toBe(m.form_export_col_seats());
    expect(labels.seatNames).toBe(m.form_export_col_seat_names());
    expect(labels.earlyBird).toBe(m.form_export_col_early_bird());
  });
});
