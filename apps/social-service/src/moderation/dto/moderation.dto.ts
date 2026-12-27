import { IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { LIVE_CHAT_REPORT_TEXT_MAX_BYTES } from '../../lives/live.constants';
import { REASON_CODES } from '../moderation-notice';
import { REPORT_CONTENT_TYPES, type ReportContentType } from '../entities/content-report.entity';

/** DTO for reporting a piece of content. */
export class CreateReportDto {
  @IsIn(REPORT_CONTENT_TYPES)
  contentType: ReportContentType;

  @IsString()
  @IsNotEmpty()
  contentId: string;

  @IsIn(['spam', 'harassment', 'inappropriate', 'other'])
  reason: string;

  @IsString()
  @IsOptional()
  @MaxLength(1000)
  details?: string;

  /**
   * `live_chat` only (WP-L8b): the live the line was read on. The server reads the live from the
   * message row; a value naming another live is refused as `LIVE_NOT_FOUND`.
   */
  @IsUUID()
  @IsOptional()
  liveId?: string;

  /**
   * `live_chat` only: the line's PLAINTEXT as the reporter's client opened it. The server checks it
   * against the sealed line (`LIVE_CHAT_REPORT_MISMATCH` otherwise) and keeps it for staff. Bounded
   * by what a stored sealed line can hold (the service checks the UTF-8 bytes; a UTF-16 unit is at
   * least one byte, so this bound on units never refuses a line the service would take).
   */
  @IsString()
  @IsOptional()
  @MaxLength(LIVE_CHAT_REPORT_TEXT_MAX_BYTES)
  message?: string;

  /**
   * `nickname` only: the nickname text the reporter's device read, so a moderator keeps reading what
   * was reported when the server holds no plaintext to look it up in. Refused (400) on any other
   * type. The reporter's word: the server normalizes it and never treats it as its own fact.
   */
  @IsString()
  @IsOptional()
  @MaxLength(400)
  carriedText?: string;
}

/** DTO for reviewing a report (dismiss or mark actioned). */
export class ReviewReportDto {
  @IsIn(['reviewed', 'dismissed'])
  action: 'reviewed' | 'dismissed';
}

/**
 * The optional reason of a hide, a delete or a comment delete (decision 14): a code of the one reason
 * list and the moderator's words, validated as the mute's reason is (a string, 500 characters).
 * Neither is ever required: an urgent removal is not blocked on a form.
 */
export class ModerationActReasonDto {
  @IsIn([...REASON_CODES])
  @IsOptional()
  reason?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  note?: string;
}

/** DTO for muting a user. */
export class MuteUserDto {
  /** The free-text message the muted person reads in the app (unchanged for older clients). */
  @IsString()
  @IsOptional()
  @MaxLength(500)
  reason?: string;

  /** A code of the one reason list, so the mute notice translates it for its reader like the other acts. */
  @IsIn([...REASON_CODES])
  @IsOptional()
  reasonCode?: string;
}
