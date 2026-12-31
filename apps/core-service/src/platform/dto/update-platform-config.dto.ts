import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { FLOOR_VERSION_PATTERN } from '../semver';
import { RETENTION_SETTINGS, type RetentionKey } from '../retention';
import {
  CALLS_MODES,
  CALL_RELAYS,
  MEDIA_MAX_MB,
  LIVES_MODES,
  MAIL_MODES,
  type CallRelay,
  type CallsMode,
  type LivesMode,
  type MailMode,
} from '../entities/platform-config.entity';

/** The bounds of one retention setting - the same as its column's CHECK (migration 025). */
function bounds(key: RetentionKey): { minDays: number; maxDays: number } {
  const setting = RETENTION_SETTINGS.find((candidate) => candidate.key === key);
  if (!setting) throw new Error(`unknown retention setting ${key}`);
  return setting;
}

/** Body for PATCH /api/users/admin/platform - partial platform settings update. */
export class UpdatePlatformConfigDto {
  @IsOptional()
  @IsBoolean()
  maintenanceEnabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  maintenanceMessage?: string | null;

  @IsOptional()
  @IsString()
  @Matches(FLOOR_VERSION_PATTERN, {
    message: 'minClientVersion must be major.minor.patch, optionally followed by -alpha.N',
  })
  minClientVersion?: string;

  @IsOptional()
  @IsIn(['lydia', 'disabled'])
  paymentProvider?: 'lydia' | 'disabled';

  /** The calls kill switch: `off` refuses every call, `audio` refuses video, `audio_video` allows both. */
  @IsOptional()
  @IsIn(CALLS_MODES)
  callsMode?: CallsMode;

  /** The lives kill switch: `off` makes every live route answer 404, `on` lets them answer. */
  @IsOptional()
  @IsIn(LIVES_MODES)
  livesMode?: LivesMode;

  /** The mail switch: `off` hides the Mail tab, `on` shows it to eligible accounts (the web relay has its own switch). */
  @IsOptional()
  @IsIn(MAIL_MODES)
  mailMode?: MailMode;

  /**
   * Which relay carries a group call: `none` (the mesh only), `call-service` (our SFU) or
   * `cloudflare` (Cloudflare Realtime, proxied by chat-delivery-service).
   */
  @IsOptional()
  @IsIn(CALL_RELAYS)
  callRelay?: CallRelay;

  /**
   * The retention durations in whole days (migration 025), each within its column's CHECK, so a
   * value Postgres would refuse as a 500 is a 400 here. Applied to content created from now on.
   */
  @IsOptional()
  @IsInt()
  @Min(bounds('retentionReelDays').minDays)
  @Max(bounds('retentionReelDays').maxDays)
  retentionReelDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionLiveReplayDays').minDays)
  @Max(bounds('retentionLiveReplayDays').maxDays)
  retentionLiveReplayDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionChatReelDays').minDays)
  @Max(bounds('retentionChatReelDays').maxDays)
  retentionChatReelDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionIdleFileDays').minDays)
  @Max(bounds('retentionIdleFileDays').maxDays)
  retentionIdleFileDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionChannelMessageDays').minDays)
  @Max(bounds('retentionChannelMessageDays').maxDays)
  retentionChannelMessageDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionChannelTombstoneDays').minDays)
  @Max(bounds('retentionChannelTombstoneDays').maxDays)
  retentionChannelTombstoneDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionNotificationDays').minDays)
  @Max(bounds('retentionNotificationDays').maxDays)
  retentionNotificationDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionOpeningReminderDays').minDays)
  @Max(bounds('retentionOpeningReminderDays').maxDays)
  retentionOpeningReminderDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionHandledReportDays').minDays)
  @Max(bounds('retentionHandledReportDays').maxDays)
  retentionHandledReportDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionLiveCutDays').minDays)
  @Max(bounds('retentionLiveCutDays').maxDays)
  retentionLiveCutDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionBookingDays').minDays)
  @Max(bounds('retentionBookingDays').maxDays)
  retentionBookingDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionQueuedMessageDays').minDays)
  @Max(bounds('retentionQueuedMessageDays').maxDays)
  retentionQueuedMessageDays?: number;

  @IsOptional()
  @IsInt()
  @Min(bounds('retentionCommitLogDays').minDays)
  @Max(bounds('retentionCommitLogDays').maxDays)
  retentionCommitLogDays?: number;

  /**
   * The largest upload in MB (migration 049), within its column's CHECK so a value Postgres would
   * refuse as a 500 is a 400 here. A ceiling, not a target.
   */
  @IsOptional()
  @IsInt()
  @Min(MEDIA_MAX_MB.min)
  @Max(MEDIA_MAX_MB.max)
  mediaMaxMb?: number;
}
