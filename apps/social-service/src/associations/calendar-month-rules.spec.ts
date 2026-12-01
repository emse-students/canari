import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import {
  CALENDAR_MONTH_ERROR,
  parseFingerprint,
  parseMonthKey,
  parseMonthWindow,
  parsePhotoSource,
  parseSheetMediaRef,
  sanitizeSheetSettings,
  SHEET_CHOICES,
  SHEET_COLOUR_KEYS,
  SHEET_NUMBER_BOUNDS,
} from './calendar-month-rules';

/** The shared contract the export page's controls are also asserted against. */
const CONTRACT = JSON.parse(
  readFileSync(
    join(__dirname, '..', '..', '..', '..', 'libs', 'contracts', 'calendar-sheet-settings.json'),
    'utf8'
  )
) as {
  numbers: Record<string, { min: number; max: number; default: number }>;
  colors: Record<string, string>;
  choices: Record<string, { values: unknown[]; default: unknown }>;
};

/** The contract's defaults, as a valid settings object. */
function defaults(): Record<string, unknown> {
  return {
    ...Object.fromEntries(Object.entries(CONTRACT.numbers).map(([k, v]) => [k, v.default])),
    ...CONTRACT.colors,
    ...Object.fromEntries(Object.entries(CONTRACT.choices).map(([k, v]) => [k, v.default])),
  };
}

/** The `code` a refusal carried, or a failure naming what was thrown instead. */
function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (!(err instanceof BadRequestException)) throw err;
    return (err.getResponse() as { code: string }).code;
  }
  throw new Error('expected a refusal');
}

describe('calendar-month-rules', () => {
  describe('the settings bounds are the shared contract', () => {
    it('names the same numbers, with the same bounds', () => {
      expect(
        Object.fromEntries(
          Object.entries(CONTRACT.numbers).map(([k, v]) => [k, { min: v.min, max: v.max }])
        )
      ).toEqual(SHEET_NUMBER_BOUNDS);
    });

    it('names the same colours and choices', () => {
      expect(Object.keys(CONTRACT.colors).sort()).toEqual([...SHEET_COLOUR_KEYS].sort());
      expect(
        Object.fromEntries(Object.entries(CONTRACT.choices).map(([k, v]) => [k, v.values]))
      ).toEqual(SHEET_CHOICES);
    });

    it("accepts the contract's defaults as they are", () => {
      expect(sanitizeSheetSettings(defaults())).toEqual(defaults());
    });
  });

  describe('sanitizeSheetSettings', () => {
    it('drops an unknown key rather than storing it', () => {
      const out = sanitizeSheetSettings({ ...defaults(), bgDataUrl: 'data:image/png;base64,AAAA' });
      expect(out).not.toHaveProperty('bgDataUrl');
    });

    it('lowercases a colour', () => {
      expect(sanitizeSheetSettings({ ...defaults(), accentColor: '#A01F2D' }).accentColor).toBe(
        '#a01f2d'
      );
    });

    it.each([
      ['a missing number', { bgOpacity: undefined }],
      ['a number above its bound', { scrimOpacity: 81 }],
      ['a fraction', { bgBlur: 1.5 }],
      ['a three-digit colour', { textColor: '#fff' }],
      ['a border width the controls do not offer', { cellBorderWidth: 4 }],
      ['an ink the controls do not offer', { cellBorderColor: 'red' }],
    ])('refuses %s', (_name, patch) => {
      expect(codeOf(() => sanitizeSheetSettings({ ...defaults(), ...patch }))).toBe(
        CALENDAR_MONTH_ERROR.SETTINGS_INVALID
      );
    });

    it('refuses something that is not an object', () => {
      expect(codeOf(() => sanitizeSheetSettings([]))).toBe(CALENDAR_MONTH_ERROR.SETTINGS_INVALID);
    });
  });

  describe('parseMonthKey', () => {
    it('accepts YYYY-MM', () => {
      expect(parseMonthKey('2026-12')).toBe('2026-12');
    });

    it.each(['2026-13', '2026-00', '2026-1', '2026-12-01', undefined])('refuses %s', (raw) => {
      expect(codeOf(() => parseMonthKey(raw))).toBe(CALENDAR_MONTH_ERROR.MONTH_INVALID);
    });
  });

  const ref = (over: Record<string, unknown> = {}) => ({
    mediaId: '0123ABCD-0000-4000-8000-000000000001',
    key: 'A'.repeat(64),
    iv: 'b'.repeat(24),
    mimeType: 'image/webp',
    size: 1234,
    ...over,
  });

  describe('parseSheetMediaRef', () => {
    it("rebuilds a reference field by field, lowercased, without the body's other keys", () => {
      expect(parseSheetMediaRef({ ...ref(), extra: 'x' }, 'photo')).toEqual({
        mediaId: '0123abcd-0000-4000-8000-000000000001',
        key: 'a'.repeat(64),
        iv: 'b'.repeat(24),
        mimeType: 'image/webp',
        size: 1234,
      });
    });

    it.each([
      ['a PDF in the PNG slot', ref({ mimeType: 'application/pdf' }), 'png' as const],
      ['an image in the PDF slot', ref(), 'pdf' as const],
      ['a short key', ref({ key: 'a'.repeat(10) }), 'photo' as const],
      ['no id', ref({ mediaId: undefined }), 'photo' as const],
      ['an empty file', ref({ size: 0 }), 'photo' as const],
      ['not an object', 'x', 'photo' as const],
    ])('refuses %s', (_what, raw, slot) => {
      expect(codeOf(() => parseSheetMediaRef(raw, slot))).toBe(
        CALENDAR_MONTH_ERROR.MEDIA_REF_INVALID
      );
    });
  });

  describe('parsePhotoSource', () => {
    it('reads the four sources', () => {
      expect(parsePhotoSource('current')).toEqual({ kind: 'current' });
      expect(parsePhotoSource('none')).toEqual({ kind: 'none' });
      expect(parsePhotoSource('2026-11')).toEqual({ kind: 'month', month: '2026-11' });
      expect(parsePhotoSource({ upload: ref() })).toMatchObject({ kind: 'upload' });
    });

    it('refuses a bare id: an upload carries its whole reference', () => {
      expect(codeOf(() => parsePhotoSource('0123456789abcdef'))).toBe(
        CALENDAR_MONTH_ERROR.PHOTO_SOURCE_INVALID
      );
      expect(codeOf(() => parsePhotoSource({ upload: ref({ mimeType: 'image/gif' }) }))).toBe(
        CALENDAR_MONTH_ERROR.MEDIA_REF_INVALID
      );
    });
  });

  describe('parseFingerprint', () => {
    it('accepts 64 lowercase hex characters and refuses anything else', () => {
      expect(parseFingerprint('a'.repeat(64), 'f')).toBe('a'.repeat(64));
      expect(codeOf(() => parseFingerprint('A'.repeat(64), 'f'))).toBe(
        CALENDAR_MONTH_ERROR.FINGERPRINT_INVALID
      );
    });
  });

  describe('parseMonthWindow', () => {
    it('accepts a month as the editor reckons it', () => {
      expect(parseMonthWindow('2026-11-30T23:00:00.000Z', '2026-12-31T22:59:59.999Z')).toEqual({
        from: '2026-11-30T23:00:00.000Z',
        to: '2026-12-31T22:59:59.999Z',
      });
    });

    it.each([
      ['reversed', '2026-12-31T00:00:00Z', '2026-12-01T00:00:00Z'],
      ['a year', '2026-01-01T00:00:00Z', '2026-12-31T00:00:00Z'],
      ['not a date', 'x', '2026-12-31T00:00:00Z'],
    ])('refuses a window %s', (_what, from, to) => {
      expect(codeOf(() => parseMonthWindow(from, to))).toBe(CALENDAR_MONTH_ERROR.WINDOW_INVALID);
    });
  });
});
