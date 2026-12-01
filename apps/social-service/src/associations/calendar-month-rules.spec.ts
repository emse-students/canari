import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import {
  assertPublishedFile,
  CALENDAR_MONTH_ERROR,
  parseFingerprint,
  parseMonthKey,
  parsePhotoSource,
  publishedFileName,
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

  describe('parsePhotoSource', () => {
    it('reads the three sources', () => {
      expect(parsePhotoSource('current')).toEqual({ kind: 'current' });
      expect(parsePhotoSource('none')).toEqual({ kind: 'none' });
      expect(parsePhotoSource('2026-11')).toEqual({ kind: 'month', month: '2026-11' });
    });

    it('refuses a media id: the client never names one', () => {
      expect(codeOf(() => parsePhotoSource('0123456789abcdef'))).toBe(
        CALENDAR_MONTH_ERROR.PHOTO_SOURCE_INVALID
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

  describe('assertPublishedFile reads the bytes, never the declared type', () => {
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(32)]);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(32),
    ]);

    it('accepts a PDF as a PDF and a PNG as a PNG', () => {
      expect(assertPublishedFile(pdf, 'pdf')).toBe(pdf);
      expect(assertPublishedFile(png, 'png')).toBe(png);
    });

    it('refuses a PNG sent as the PDF, and a missing file', () => {
      expect(codeOf(() => assertPublishedFile(png, 'pdf'))).toBe(CALENDAR_MONTH_ERROR.FILE_INVALID);
      expect(codeOf(() => assertPublishedFile(undefined, 'png'))).toBe(
        CALENDAR_MONTH_ERROR.FILE_INVALID
      );
    });
  });

  it('names a download as the export page names it: canari-agenda-YYYY-MM', () => {
    expect(publishedFileName('2026-12', 'png')).toBe('canari-agenda-2026-12.png');
  });
});
