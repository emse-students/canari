import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** The most characters a log text may have: the 4 MiB byte bound at 4 UTF-8 bytes per character. */
export const APP_LOG_MAX_TEXT_CHARS = 4 * 1024 * 1024 * 4;

/**
 * Body for `POST /api/users/me/app-log`. The exact UTF-8 byte bound (4 MiB, a typed 413) stays in
 * `AppLogService.submit`; this DTO only refuses a missing or absurd field with the global 400.
 */
export class SubmitAppLogDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(APP_LOG_MAX_TEXT_CHARS)
  text!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  version!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  platform!: string;
}
