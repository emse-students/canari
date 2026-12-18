import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { RouteParams } from '../common/route-params';
import {
  AddTimetableLinkDto,
  SetTimetableEnabledDto,
  TestTimetableLinkDto,
  UpdateTimetableLinkDto,
} from './dto/timetable.dto';
import { type TimetableEvents, type TimetableState, TimetableService } from './timetable.service';

/** Opening the section reads every link: a few openings a minute is use, a loop is not. */
export const TIMETABLE_READS_PER_MINUTE = 12;
/** Testing and adding a link each make one outbound request. */
export const TIMETABLE_TESTS_PER_MINUTE = 10;
/** Cheap writes on the account's own rows. */
export const TIMETABLE_WRITES_PER_MINUTE = 60;

/**
 * THE PERSONAL TIMETABLE (docs/wiki/timetable.md). Every route is the caller's own (the header,
 * never an id) and every answer is `no-store`: nothing a read returned may be kept by a cache.
 * The throttle is per signed-in user, the per-user rate limit of the outbound reads.
 */
@RouteParams({ id: 'uuid' })
@Controller('timetable')
@UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
export class TimetableController {
  constructor(private readonly timetable: TimetableService) {}

  /** `{ enabled, links: [{ id, name, color, hidden, maskedUrl }] }`. */
  @Get('settings')
  @Throttle({ default: { limit: TIMETABLE_WRITES_PER_MINUTE, ttl: 60_000 } })
  settings(
    @Headers('x-user-id') userId: string,
    @Res({ passthrough: true }) res: Response
  ): Promise<TimetableState> {
    res.setHeader('Cache-Control', 'no-store');
    return this.timetable.state(userId);
  }

  /** `{ enabled: boolean }`: switches the section on or off. */
  @Put('settings')
  @Throttle({ default: { limit: TIMETABLE_WRITES_PER_MINUTE, ttl: 60_000 } })
  setEnabled(
    @Headers('x-user-id') userId: string,
    @Body() body: SetTimetableEnabledDto
  ): Promise<TimetableState> {
    return this.timetable.setEnabled(userId, body);
  }

  /** `{ name, url, color }`: adds a link, stored encrypted. */
  @Post('links')
  @Throttle({ default: { limit: TIMETABLE_TESTS_PER_MINUTE, ttl: 60_000 } })
  add(
    @Headers('x-user-id') userId: string,
    @Body() body: AddTimetableLinkDto
  ): Promise<TimetableState> {
    return this.timetable.addLink(userId, body);
  }

  /** `{ id }` or `{ url }`: reads one link and says whether it is a calendar. Stores nothing. */
  @Post('links/test')
  @Throttle({ default: { limit: TIMETABLE_TESTS_PER_MINUTE, ttl: 60_000 } })
  test(@Headers('x-user-id') userId: string, @Body() body: TestTimetableLinkDto) {
    return this.timetable.test(userId, body);
  }

  /** `{ name?, color?, hidden? }`. */
  @Patch('links/:id')
  @Throttle({ default: { limit: TIMETABLE_WRITES_PER_MINUTE, ttl: 60_000 } })
  update(
    @Headers('x-user-id') userId: string,
    @Param('id') id: string,
    @Body() body: UpdateTimetableLinkDto
  ): Promise<TimetableState> {
    return this.timetable.updateLink(userId, id, body);
  }

  @Delete('links/:id')
  @Throttle({ default: { limit: TIMETABLE_WRITES_PER_MINUTE, ttl: 60_000 } })
  remove(@Headers('x-user-id') userId: string, @Param('id') id: string): Promise<TimetableState> {
    return this.timetable.removeLink(userId, id);
  }

  /** `?from=ISO&to=ISO` (at most 400 days): the events of every link, read now, kept nowhere. */
  @Get('events')
  @Throttle({ default: { limit: TIMETABLE_READS_PER_MINUTE, ttl: 60_000 } })
  events(
    @Headers('x-user-id') userId: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Res({ passthrough: true }) res: Response
  ): Promise<TimetableEvents> {
    res.setHeader('Cache-Control', 'no-store');
    return this.timetable.events(userId, from, to);
  }
}
