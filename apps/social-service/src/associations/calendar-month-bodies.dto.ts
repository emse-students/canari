import { IsOptional } from 'class-validator';
import { BoundedArray, NestedIfObject } from '../common/loose-body';

/**
 * The JSON bodies of the calendar-month editor (`calendar-months.controller.ts`), declared so the
 * WAF leaf guard can MEASURE them and the global whitelist keeps what the parsers read
 * (docs/wiki/infrastructure/request-body-ceiling.md). The parsers in `calendar-month-rules.ts` rebuild
 * every value field by field and answer a typed 400, so each field is `@IsOptional()` and a wrong
 * type reaches them; only the arrays and the nested objects are bounded.
 */

/**
 * The space ids a body names: the WAF ceiling less the 14 other leaves of the widest body (a
 * publish: month, two media refs of five leaves, two fingerprints). `parseSpaceIds` keeps its own
 * bound (`SHEET_MAX_SPACES`) and its typed `SPACE_IDS_INVALID` for anything between.
 */
export const CALENDAR_MONTH_SPACE_IDS_BODY_MAX = 986;

/** The sheet settings, one property per key `sanitizeSheetSettings` rebuilds (11 leaves). */
export class SheetSettingsBodyDto {
  @IsOptional()
  bgOpacity?: unknown;

  @IsOptional()
  scrimOpacity?: unknown;

  @IsOptional()
  vignetteOpacity?: unknown;

  @IsOptional()
  bgBlur?: unknown;

  @IsOptional()
  cellBgOpacity?: unknown;

  @IsOptional()
  logoOpacity?: unknown;

  @IsOptional()
  textColor?: unknown;

  @IsOptional()
  accentColor?: unknown;

  @IsOptional()
  cellBg?: unknown;

  @IsOptional()
  cellBorderWidth?: unknown;

  @IsOptional()
  cellBorderColor?: unknown;
}

/** A published file's reference, the fields `parseSheetMediaRef` rebuilds (5 leaves). */
export class SheetMediaRefBodyDto {
  @IsOptional()
  mediaId?: unknown;

  @IsOptional()
  key?: unknown;

  @IsOptional()
  iv?: unknown;

  @IsOptional()
  mimeType?: unknown;

  @IsOptional()
  size?: unknown;
}

/** `{ spaceIds, month, settings, photoSource }`: saves a month. */
export class SaveCalendarMonthBodyDto {
  @BoundedArray(CALENDAR_MONTH_SPACE_IDS_BODY_MAX)
  spaceIds?: unknown;

  @IsOptional()
  month?: unknown;

  @NestedIfObject(SheetSettingsBodyDto)
  settings?: unknown;

  @IsOptional()
  photoSource?: unknown;
}

/** `{ spaceIds, month, pdf, png, settingsFingerprint, eventsFingerprint }`: publishes a saved month. */
export class PublishCalendarMonthBodyDto {
  @BoundedArray(CALENDAR_MONTH_SPACE_IDS_BODY_MAX)
  spaceIds?: unknown;

  @IsOptional()
  month?: unknown;

  @NestedIfObject(SheetMediaRefBodyDto)
  pdf?: unknown;

  @NestedIfObject(SheetMediaRefBodyDto)
  png?: unknown;

  @IsOptional()
  settingsFingerprint?: unknown;

  @IsOptional()
  eventsFingerprint?: unknown;
}

/** `{ spaceIds, month }`: takes a month's sheet offline. */
export class UnpublishCalendarMonthBodyDto {
  @BoundedArray(CALENDAR_MONTH_SPACE_IDS_BODY_MAX)
  spaceIds?: unknown;

  @IsOptional()
  month?: unknown;
}
