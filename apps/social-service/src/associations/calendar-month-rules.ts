import { BadRequestException } from '@nestjs/common';

/**
 * THE RULES OF A SAVED AND PUBLISHED MONTH OF THE AGENDA (owner, 2026-12-01), the pure half of
 * `calendar-months.service.ts`: what a month key is, which settings a month may store, what a
 * photo source names, and what a media reference must be. docs/wiki/frontend/modules/calendar.md,
 * "A month is a saved project, and publishing it freezes two files".
 */

/** Typed refusals of the month routes; a client tells them apart by `code`, never by message. */
export const CALENDAR_MONTH_ERROR = {
  /** A space the caller does not manage, or that does not exist: one answer, a 404. */
  SPACE_UNKNOWN: 'CALENDAR_MONTH_SPACE_UNKNOWN',
  /** The spaces of a request are missing, malformed or too many: a 400, before any lookup. */
  SPACE_IDS_INVALID: 'CALENDAR_MONTH_SPACE_IDS_INVALID',
  /** A month that is not `YYYY-MM`. */
  MONTH_INVALID: 'CALENDAR_MONTH_INVALID',
  /** A setting missing, of the wrong type, or outside the bounds of `calendar-sheet-settings.json`. */
  SETTINGS_INVALID: 'CALENDAR_MONTH_SETTINGS_INVALID',
  /** A photo source that is neither `current`, `none`, a month key nor an uploaded reference. */
  PHOTO_SOURCE_INVALID: 'CALENDAR_MONTH_PHOTO_SOURCE_INVALID',
  /** A publish or an unpublish of a month that was never saved: what goes live is what was saved. */
  NOT_SAVED: 'CALENDAR_MONTH_NOT_SAVED',
  /**
   * A publish or an unpublish whose ticked spaces are not the spaces the saved project covers (or
   * that would still merge several saved projects): save first, then publish - what goes live is
   * what was saved, for exactly the spaces it was saved for.
   */
  SPACES_NOT_SAVED: 'CALENDAR_MONTH_SPACES_NOT_SAVED',
  /**
   * A save that would take over a saved project covering a space the caller does not manage: the
   * month of another BDE's space is not theirs to merge or shrink (the platform admin may).
   */
  SPACE_TAKEN: 'CALENDAR_MONTH_SPACE_TAKEN',
  /** A media reference that is malformed, or of a type its slot does not take. */
  MEDIA_REF_INVALID: 'CALENDAR_MONTH_MEDIA_REF_INVALID',
  /**
   * The media service refused to claim a referenced object for the space: not the caller's own
   * fresh `calendar-sheet-pending` upload (another member's, another surface's, too old).
   */
  MEDIA_NOT_YOURS: 'CALENDAR_MONTH_MEDIA_NOT_YOURS',
  /** The media service did not answer the claim: nothing was written; the editor tries again. */
  TRY_AGAIN: 'CALENDAR_MONTH_TRY_AGAIN',
  /** A fingerprint that is not 64 lowercase hex characters. */
  FINGERPRINT_INVALID: 'CALENDAR_MONTH_FINGERPRINT_INVALID',
  /** A window of events that is not one month's: malformed, reversed or longer than 32 days. */
  WINDOW_INVALID: 'CALENDAR_MONTH_WINDOW_INVALID',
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
 * A MEDIA REFERENCE as a month stores it: an AES-256-GCM object of the media service, uploaded by the
 * editor as `calendar-sheet-pending` and claimed for the space when a row cites it. The key is
 * stored beside the id because it IS the access control: `GET /media/:id` has no per-object ACL,
 * so a reader gets the key only from the route that checks their reach.
 */
export interface SheetMediaRef {
  mediaId: string;
  /** Hex, 32 bytes. */
  key: string;
  /** Hex, 12 bytes. */
  iv: string;
  mimeType: string;
  /** Plaintext bytes. */
  size: number;
}

/** The types each slot of a month takes: a photo is an image, a published file is its format. */
export const SHEET_MEDIA_TYPES = {
  photo: ['image/jpeg', 'image/png', 'image/webp'],
  pdf: ['application/pdf'],
  png: ['image/png'],
} as const;
export type SheetMediaSlot = keyof typeof SHEET_MEDIA_TYPES;

/** The largest object a reference may name: well above a busy PNG (~4 MB), far below abuse. */
export const SHEET_MEDIA_MAX_BYTES = 64 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX_KEY = /^[0-9a-f]{64}$/;
const HEX_IV = /^[0-9a-f]{24}$/;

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
 * The reference `raw` describes for `slot`, re-built field by field (the body's own keys are never
 * stored), ids and hex lowercased, or a typed 400. It proves only the SHAPE: that the object is the
 * caller's own fresh upload is the media service's claim, made by the service inside the write.
 */
export function parseSheetMediaRef(raw: unknown, slot: SheetMediaSlot): SheetMediaRef {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<
    string,
    unknown
  >;
  const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : '');
  const ref: SheetMediaRef = {
    mediaId: lower(r.mediaId),
    key: lower(r.key),
    iv: lower(r.iv),
    mimeType: typeof r.mimeType === 'string' ? r.mimeType : '',
    size: typeof r.size === 'number' ? r.size : -1,
  };
  if (
    !UUID.test(ref.mediaId) ||
    !HEX_KEY.test(ref.key) ||
    !HEX_IV.test(ref.iv) ||
    !(SHEET_MEDIA_TYPES[slot] as readonly string[]).includes(ref.mimeType) ||
    !Number.isInteger(ref.size) ||
    ref.size <= 0 ||
    ref.size > SHEET_MEDIA_MAX_BYTES
  ) {
    refuse(
      CALENDAR_MONTH_ERROR.MEDIA_REF_INVALID,
      `${slot} must be { mediaId, key, iv, mimeType: ${SHEET_MEDIA_TYPES[slot].join(' | ')}, size }`
    );
  }
  return ref;
}

/**
 * Which photo a save keeps: the month's own (`current`), none, the photo of ANOTHER month of the
 * same space (`YYYY-MM`) - the pre-fill of a month never saved, which the server copies from that
 * month's row - or a NEW upload (`{ upload: ref }`), which the save claims for the space.
 */
export type PhotoSource =
  | { kind: 'current' }
  | { kind: 'none' }
  | { kind: 'month'; month: string }
  | { kind: 'upload'; ref: SheetMediaRef };

/** The photo source `raw` names, or a typed 400. */
export function parsePhotoSource(raw: unknown): PhotoSource {
  if (raw === 'current') return { kind: 'current' };
  if (raw === 'none') return { kind: 'none' };
  if (typeof raw === 'string' && MONTH_KEY.test(raw)) return { kind: 'month', month: raw };
  if (raw && typeof raw === 'object' && 'upload' in raw) {
    return {
      kind: 'upload',
      ref: parseSheetMediaRef((raw as { upload: unknown }).upload, 'photo'),
    };
  }
  refuse(
    CALENDAR_MONTH_ERROR.PHOTO_SOURCE_INVALID,
    "photoSource must be 'current', 'none', YYYY-MM or { upload: reference }"
  );
}

/** The fingerprint `raw` carries, or a typed 400. */
export function parseFingerprint(raw: unknown, name: string): string {
  if (typeof raw !== 'string' || !FINGERPRINT.test(raw)) {
    refuse(CALENDAR_MONTH_ERROR.FINGERPRINT_INVALID, `${name} must be 64 lowercase hex characters`);
  }
  return raw;
}

/** The longest window the editor's events route answers: a month, and a day of slack either side. */
const MONTH_WINDOW_MAX_MS = 33 * 24 * 60 * 60 * 1000;

/**
 * The window `from`/`to` names, as the editor computes a month in its own time zone, or a typed 400:
 * both ISO instants, `from` before `to`, at most a month and its slack apart.
 */
export function parseMonthWindow(from: unknown, to: unknown): { from: string; to: string } {
  const a = typeof from === 'string' ? new Date(from) : new Date(NaN);
  const b = typeof to === 'string' ? new Date(to) : new Date(NaN);
  if (
    Number.isNaN(a.getTime()) ||
    Number.isNaN(b.getTime()) ||
    a > b ||
    b.getTime() - a.getTime() > MONTH_WINDOW_MAX_MS
  ) {
    refuse(CALENDAR_MONTH_ERROR.WINDOW_INVALID, 'from and to must name one month');
  }
  return { from: a.toISOString(), to: b.toISOString() };
}

/** The most spaces one sheet may cover: far above the real vocabulary, far below abuse. */
export const SHEET_MAX_SPACES = 64;

/**
 * The ids of the spaces a sheet covers, from a JSON array (a body) or a comma-separated string (a
 * query), de-duplicated and sorted. A typed 400 when none is named, one is not a uuid, or there
 * are more than {@link SHEET_MAX_SPACES}: the sheet of NO space is not a sheet.
 */
export function parseSpaceIds(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const ids = [...new Set(list.map((v) => (typeof v === 'string' ? v.trim() : '')))];
  if (ids.length === 0 || ids.length > SHEET_MAX_SPACES || ids.some((id) => !UUID.test(id))) {
    refuse(
      CALENDAR_MONTH_ERROR.SPACE_IDS_INVALID,
      `spaceIds must name 1 to ${SHEET_MAX_SPACES} space ids`
    );
  }
  return ids.sort();
}
