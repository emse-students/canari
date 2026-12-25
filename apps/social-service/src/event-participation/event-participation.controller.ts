import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { RouteParams } from '../common/route-params';
import { REMINDER_DELAYS } from './event-participation';
import { EventParticipationService } from './event-participation.service';

/** Reads of the participation state per minute: the event page asks once per opening. */
export const PARTICIPATION_READS_PER_MINUTE = 60;
/** Writes per minute: a person taps a button, a loop is stopped. */
export const PARTICIPATION_WRITES_PER_MINUTE = 20;

/** A reminder delay body: one of the offered minutes, or `null` for none. */
export class ReminderDelayDto {
  @IsOptional()
  @IsString()
  @MaxLength(24)
  occurrence?: string;

  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @IsIn([...REMINDER_DELAYS])
  minutes: number | null;
}

/**
 * PARTICIPATION IN AN AGENDA EVENT, under `/api/associations/calendar/events/:eventId/...` and the
 * reader's own default (docs/wiki/event-participation.md). The header names the person, never the
 * URL; `occurrence` is '' for a single event and `t<ms>` for a session of a series.
 */
@RouteParams({ eventId: 'uuid' })
@Controller('associations/calendar')
@UseGuards(NginxAuthGuard)
export class EventParticipationController {
  constructor(private readonly participation: EventParticipationService) {}

  /** The reader's view: mode, count, own registration and reminder. */
  @Get('events/:eventId/participation')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: PARTICIPATION_READS_PER_MINUTE, ttl: 60_000 } })
  state(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Query('occurrence') occurrence?: string
  ) {
    return this.participation.state(eventId, occurrence, userId.trim(), ga === 'true');
  }

  /** "Je participe". */
  @Put('events/:eventId/participation')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: PARTICIPATION_WRITES_PER_MINUTE, ttl: 60_000 } })
  join(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Query('occurrence') occurrence?: string
  ) {
    return this.participation.join(eventId, occurrence, userId.trim(), ga === 'true');
  }

  /** Leaves. */
  @Delete('events/:eventId/participation')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: PARTICIPATION_WRITES_PER_MINUTE, ttl: 60_000 } })
  leave(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Query('occurrence') occurrence?: string
  ) {
    return this.participation.leave(eventId, occurrence, userId.trim(), ga === 'true');
  }

  /** "Toutes les seances": joins every upcoming session of a series. `occurrence` is the session the page shows. */
  @Put('events/:eventId/participation/series')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: PARTICIPATION_WRITES_PER_MINUTE, ttl: 60_000 } })
  joinSeries(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Query('occurrence') occurrence?: string
  ) {
    return this.participation.joinSeries(eventId, occurrence, userId.trim(), ga === 'true');
  }

  /** Leaves every upcoming session of a series. */
  @Delete('events/:eventId/participation/series')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: PARTICIPATION_WRITES_PER_MINUTE, ttl: 60_000 } })
  leaveSeries(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Query('occurrence') occurrence?: string
  ) {
    return this.participation.leaveSeries(eventId, occurrence, userId.trim(), ga === 'true');
  }

  /** The reader's own reminder delay for this event. */
  @Patch('events/:eventId/participation/reminder')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: PARTICIPATION_WRITES_PER_MINUTE, ttl: 60_000 } })
  reminder(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Body() body: ReminderDelayDto
  ) {
    return this.participation.setReminder(
      eventId,
      body.occurrence,
      userId.trim(),
      body.minutes,
      ga === 'true'
    );
  }

  /** The organisers' list. Everyone else is refused (they read the count in `state`). */
  @Get('events/:eventId/participants')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: PARTICIPATION_READS_PER_MINUTE, ttl: 60_000 } })
  participants(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Query('occurrence') occurrence?: string
  ) {
    return this.participation.list(eventId, occurrence, userId.trim(), ga === 'true');
  }

  /** The reader's default reminder delay (settings). */
  @Get('reminder-default')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: PARTICIPATION_READS_PER_MINUTE, ttl: 60_000 } })
  readDefault(@Headers('x-user-id') userId: string) {
    return this.participation.readDefault(userId.trim());
  }

  @Put('reminder-default')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: PARTICIPATION_WRITES_PER_MINUTE, ttl: 60_000 } })
  writeDefault(@Headers('x-user-id') userId: string, @Body() body: ReminderDelayDto) {
    return this.participation.writeDefault(userId.trim(), body.minutes);
  }
}
