import { BadRequestException } from '@nestjs/common';

/**
 * THE RULES OF A SAVED AND PUBLISHED MONTH OF THE AGENDA (owner, 2026-12-01), the pure half of
 * `calendar-months.service.ts`: what a month key is, which settings a month may store, what a
 * photo source names, and what a published file must be. docs/wiki/frontend/modules/calendar.md,
 * "A month is a saved project, and publishing it freezes two files".
 */

/** Typed refusals of the month routes; a client tells them apart by `code`, never by message. */
export const CALENDAR_MONTH_ERROR = {
  /** A space the caller does not manage, or that does not exist: one answer, a 404. */
  SPACE_UNKNOWN: 'CALENDAR_MONTH_SPACE_UNKNOWN',
  /** A month that is not `YYYY-MM`. */
  MONTH_INVALID: 'CALENDAR_MONTH_INVALID',
  /** A setting missing, of the wrong type, or outside the bounds of `calendar-sheet-settings.json`. */
  SETTINGS_INVALID: 'CALENDAR_MONTH_SETTINGS_INVALID',
  /** A photo source that is neither `current`, `none` nor a month key. */
  PHOTO_SOURCE_INVALID: 'CALENDAR_MONTH_PHOTO_SOURCE_INVALID',
  /** A publish or an unpublish of a month that was never saved: what goes live is what was saved. */
  NOT_SAVED: 'CALENDAR_MONTH_NOT_SAVED',
  /** A published file that is not the PDF or the PNG it claims to be, or is too large. */
  FILE_INVALID: 'CALENDAR_MONTH_FILE_INVALID',
  /** A publish attempt id that is not a UUID. */
  ATTEMPT_INVALID: 'CALENDAR_MONTH_ATTEMPT_INVALID',
  /**
   * A publish whose two files were not both received for its attempt: a part failed, or another
   * attempt replaced one. Nothing went live; the editor publishes again.
   */
  PARTS_MISSING: 'CALENDAR_MONTH_PARTS_MISSING',
  /** A fingerprint that is not 64 lowercase hex characters. */
  FINGERPRINT_INVALID: 'CALENDAR_MONTH_FINGERPRINT_INVALID',
} as const;

/** `YYYY-MM`, months 01 to 12: the key of a month, the same as the migration's CHECK. */
const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A six-digit hex colour, the only form the sheet's colour pickers produce. */
const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;

/** A SHA-256 written as the client writes it (`sha256HexOfText`). */
const FINGERPRINT = /^[0-9a-f]{64}$/;

/**
 * THE SETTINGS OF A SHEET, mirrored from `libs/contracts/calendar-sheet-settings.json` - the
 * export page's controls read the same file, and `calendar-month-rules.spec.ts` asserts these
 * equal it. Integers only: every control is a slider or a choice.
 */
export const SHEET_NUMBER_BOUNDS = {
  bgOpacity: { min: 0, max: 100 },
  scrimOpacity: { min: 0, max: 80 },
  vignetteOpacity: { min: 0, max: 100 },
  bgBlur: { min: 0, max: 40 },
  cellBgOpacity: { min: 0, max: 100 },
  logoOpacity: { min: 0, max: 100 },
} as const;

/** The three colours of the sheet. */
export const SHEET_COLOUR_KEYS = ['textColor', 'accentColor', 'cellBg'] as const;

/** The frame widths and inks a sheet may draw (`CELL_BORDER_WIDTHS` / `CELL_BORDER_COLORS`). */
export const SHEET_CHOICES = {
  cellBorderWidth: [0, 1, 2, 3],
  cellBorderColor: ['dark', 'light'],
} as const;

/** A sheet's settings as stored: every key present, every value inside its bound. */
export type SheetSettings = Record<keyof typeof SHEET_NUMBER_BOUNDS, number> &
  Record<(typeof SHEET_COLOUR_KEYS)[number], string> & {
    cellBorderWidth: (typeof SHEET_CHOICES.cellBorderWidth)[number];
    cellBorderColor: (typeof SHEET_CHOICES.cellBorderColor)[number];
  };
/**
 * The largest file of a publish, PDF or PNG: the client's single-request budget
 * (`MEDIA_REQUEST_BODY_BUDGET_BYTES`, 8 MiB), because the host drops any body over 10 MiB
 * (docs/wiki/infrastructure/host-waf-body-limit.md) - so each file travels in a request of its own.
 * Measured: ~1 MB for the PDF and 4.1 MB for the PNG at scale 2 with a busy photograph.
 */
export const PUBLISHED_FILE_MAX_BYTES = 8 * 1024 * 1024;

/** The two files a published month stores. */
export type PublishedFileKind = 'pdf' | 'png';

/** The kind `raw` names, or a typed 400. */
export function parseFileKind(raw: unknown): PublishedFileKind {
  if (raw === 'pdf' || raw === 'png') return raw;
  refuse(CALENDAR_MONTH_ERROR.FILE_INVALID, "kind must be 'pdf' or 'png'");
}

/** A publish attempt's id, a UUID the client draws once per publish, or a typed 400. */
export function parseAttempt(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(raw)
  ) {
    refuse(CALENDAR_MONTH_ERROR.ATTEMPT_INVALID, 'attempt must be a lowercase UUID');
  }
  return raw;
}

/** The first bytes of every PDF. */
const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');

/** The eight-byte signature of every PNG. */
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function refuse(code: string, message: string): never {
  throw new BadRequestException({ code, message });
}

/**
 * The month key `raw` names, or a typed 400. A month is stored as its key (`2026-12`), not as a
 * date: a date carries a time zone the month does not have.
 */
export function parseMonthKey(raw: unknown): string {
  if (typeof raw !== 'string' || !MONTH_KEY.test(raw)) {
    refuse(CALENDAR_MONTH_ERROR.MONTH_INVALID, 'month must be YYYY-MM');
  }
  return raw;
}

/**
 * The settings `raw` describes, re-built key by key: unknown keys are DROPPED (never echoed into a
 * column), a missing or out-of-bound one is a typed 400 - never clamped, because a value the
 * controls cannot produce is a client that disagrees with this file, and the disagreement is what
 * must be seen.
 */
export function sanitizeSheetSettings(raw: unknown): SheetSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    refuse(CALENDAR_MONTH_ERROR.SETTINGS_INVALID, 'settings must be an object');
  }
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, { min, max }] of Object.entries(SHEET_NUMBER_BOUNDS)) {
    const v = input[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      refuse(CALENDAR_MONTH_ERROR.SETTINGS_INVALID, `${key} must be an integer in ${min}..${max}`);
    }
    out[key] = v;
  }
  for (const key of SHEET_COLOUR_KEYS) {
    const v = input[key];
    if (typeof v !== 'string' || !HEX_COLOUR.test(v)) {
      refuse(CALENDAR_MONTH_ERROR.SETTINGS_INVALID, `${key} must be a #rrggbb colour`);
    }
    out[key] = v.toLowerCase();
  }
  for (const [key, values] of Object.entries(SHEET_CHOICES)) {
    const v = input[key];
    if (!(values as readonly unknown[]).includes(v)) {
      refuse(CALENDAR_MONTH_ERROR.SETTINGS_INVALID, `${key} must be one of ${values.join(', ')}`);
    }
    out[key] = v;
  }
  return out as SheetSettings;
}

/**
 * Which photo a save keeps: the month's own (`current`), none, or the photo of ANOTHER month of the
 * same space (`YYYY-MM`) - the pre-fill of a month never saved, which the server copies from that
 * month's row rather than taking an id from the client (a client never names a media id here; see
 * `CalendarMonthsService.save`).
 */
export type PhotoSource = { kind: 'current' } | { kind: 'none' } | { kind: 'month'; month: string };

/** The photo source `raw` names, or a typed 400. */
export function parsePhotoSource(raw: unknown): PhotoSource {
  if (raw === 'current') return { kind: 'current' };
  if (raw === 'none') return { kind: 'none' };
  if (typeof raw === 'string' && MONTH_KEY.test(raw)) return { kind: 'month', month: raw };
  refuse(
    CALENDAR_MONTH_ERROR.PHOTO_SOURCE_INVALID,
    "photoSource must be 'current', 'none' or YYYY-MM"
  );
}

/** The fingerprint `raw` carries, or a typed 400. */
export function parseFingerprint(raw: unknown, name: string): string {
  if (typeof raw !== 'string' || !FINGERPRINT.test(raw)) {
    refuse(CALENDAR_MONTH_ERROR.FINGERPRINT_INVALID, `${name} must be 64 lowercase hex characters`);
  }
  return raw;
}

/**
 * Asserts `buffer` is a file of `kind` under its bound, read from its BYTES (never the client's
 * declared type): the file is served back to every reader of the agenda, so a publish cannot store
 * anything else under the name of a sheet.
 */
export function assertPublishedFile(buffer: Buffer | undefined, kind: PublishedFileKind): Buffer {
  const magic = kind === 'pdf' ? PDF_MAGIC : PNG_MAGIC;
  const max = PUBLISHED_FILE_MAX_BYTES;
  if (!buffer || buffer.length === 0) {
    refuse(CALENDAR_MONTH_ERROR.FILE_INVALID, `the ${kind} file is missing`);
  }
  if (buffer.length > max) {
    refuse(CALENDAR_MONTH_ERROR.FILE_INVALID, `the ${kind} file exceeds ${max} bytes`);
  }
  if (buffer.length < magic.length || !buffer.subarray(0, magic.length).equals(magic)) {
    refuse(CALENDAR_MONTH_ERROR.FILE_INVALID, `the ${kind} file is not a ${kind}`);
  }
  return buffer;
}

/** The name a downloaded sheet is saved under: the export page's own (`canari-agenda-2026-12`). */
export function publishedFileName(month: string, kind: 'pdf' | 'png'): string {
  return `canari-agenda-${month}.${kind}`;
}
