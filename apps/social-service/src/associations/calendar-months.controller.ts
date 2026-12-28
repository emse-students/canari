import { Body, Controller, Get, Headers, Post, Put, Query, UseGuards } from '@nestjs/common';
import {
  PublishCalendarMonthBodyDto,
  SaveCalendarMonthBodyDto,
  UnpublishCalendarMonthBodyDto,
} from './calendar-month-bodies.dto';
import { seriesModeOf } from './calendar-series-read';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { GlobalAdminOrBdeSuperAdminGuard } from './guards/global-admin-or-bde-super-admin.guard';
import {
  CalendarMonthsService,
  type MonthCaller,
  type MonthEditorState,
  type MonthListItem,
  type MonthSpace,
  type PublishedMonthSheet,
} from './calendar-months.service';
import {
  parseFingerprint,
  parseMonthKey,
  parseMonthWindow,
  parsePhotoSource,
  parseSheetMediaRef,
  sanitizeSheetSettings,
} from './calendar-month-rules';

function caller(userId: string, ga: string | undefined): MonthCaller {
  return { userId, isGlobalAdmin: ga === 'true' };
}

/**
 * THE AGENDA'S MONTHS, SAVED AND PUBLISHED (owner, 2026-12-01; migration 190,
 * docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and publishing it freezes
 * two files").
 *
 * - `editor/...` - the export page's store: the spaces the caller manages, one month's project and
 *   the space's events it draws, its save, its publication. Behind the carte's door
 *   (`GlobalAdminOrBdeSuperAdminGuard`), then scoped per space by the service: another BDE's space
 *   is a 404. `calendar-months.controller.spec.ts` asserts the guard on every one of them.
 * - `published` - what the agenda's readers download: a signed-in member whose agenda reaches the
 *   space. No anonymous way in (D40 closed).
 *
 * No route carries a file: the editor uploads each object to the media service itself (chunked past
 * the host's 10 MiB body limit) and a write here names it by reference.
 *
 * Registered BEFORE {@link AssociationsController} so `associations/calendar-months` is not read as
 * `associations/:id`.
 */
@UseGuards(NginxAuthGuard)
@Controller('associations/calendar-months')
export class CalendarMonthsController {
  constructor(private readonly service: CalendarMonthsService) {}

  /** The spaces whose months the caller may edit. */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Get('editor/spaces')
  spaces(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<MonthSpace[]> {
    return this.service.listSpaces(caller(userId, ga));
  }

  /** Every saved month covering one of `?spaceIds=` (comma-separated), newest first. */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Get('editor/months')
  async months(
    @Query('spaceIds') spaceIds: string | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<MonthListItem[]> {
    return this.service.listMonths(await this.service.managedSpaces(spaceIds, caller(userId, ga)));
  }

  /** One month of the spaces `?spaceIds=a,b&month=YYYY-MM`. */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Get('editor')
  async state(
    @Query('spaceIds') spaceIds: string | undefined,
    @Query('month') month: string | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<MonthEditorState> {
    const who = caller(userId, ga);
    const spaces = await this.service.managedSpaces(spaceIds, who);
    return this.service.editorState(spaces, parseMonthKey(month), who);
  }

  /**
   * The events the sheet of one month of `?spaceIds=` draws, in `?from=&to=` (the month as the editor
   * reckons it in its own time zone): the union of the spaces' own feeds, the same for every editor.
   */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Get('editor/events')
  async events(
    @Query('spaceIds') spaceIds: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string,
    @Query('occurrences') occurrences?: string
  ) {
    const spaces = await this.service.managedSpaces(spaceIds, caller(userId, ga));
    return this.service.spaceEvents(spaces, parseMonthWindow(from, to), seriesModeOf(occurrences));
  }

  /**
   * Saves a month: `{ spaceIds, month, settings, photoSource }`, the photo source being `'current'`,
   * `'none'`, a month key to copy from, or `{ upload: reference }` for a photo just uploaded.
   */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Put('editor')
  async save(
    @Body() body: SaveCalendarMonthBodyDto | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<MonthEditorState> {
    const who = caller(userId, ga);
    const spaces = await this.service.managedSpaces(body?.spaceIds, who);
    return this.service.save(
      spaces,
      parseMonthKey(body?.month),
      sanitizeSheetSettings(body?.settings),
      parsePhotoSource(body?.photoSource),
      who
    );
  }

  /**
   * Publishes a SAVED month: `{ spaceIds, month, pdf, png, settingsFingerprint, eventsFingerprint }`
   * - the references of the two files the editor uploaded, and the fingerprints of what they were
   * rendered from, for the editor's "older than" notice.
   */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Post('editor/publish')
  async publish(
    @Body() body: PublishCalendarMonthBodyDto | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<MonthEditorState> {
    const who = caller(userId, ga);
    const spaces = await this.service.managedSpaces(body?.spaceIds, who);
    return this.service.publish(
      spaces,
      parseMonthKey(body?.month),
      { pdf: parseSheetMediaRef(body?.pdf, 'pdf'), png: parseSheetMediaRef(body?.png, 'png') },
      {
        settings: parseFingerprint(body?.settingsFingerprint, 'settingsFingerprint'),
        events: parseFingerprint(body?.eventsFingerprint, 'eventsFingerprint'),
      },
      who
    );
  }

  /** Takes a month's sheet offline: `{ spaceIds, month }`. */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Post('editor/unpublish')
  async unpublish(
    @Body() body: UnpublishCalendarMonthBodyDto | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<MonthEditorState> {
    const who = caller(userId, ga);
    const spaces = await this.service.managedSpaces(body?.spaceIds, who);
    return this.service.unpublish(spaces, parseMonthKey(body?.month), who);
  }

  /**
   * The published sheets of `?month=YYYY-MM` the caller may download, with the references that
   * open them; `[]` draws no button.
   */
  @Get('published')
  published(
    @Query('month') month: string | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<PublishedMonthSheet[]> {
    return this.service.publishedSheets(parseMonthKey(month), caller(userId, ga));
  }
}
