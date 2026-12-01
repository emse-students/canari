import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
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
  assertPublishedFile,
  parseFingerprint,
  parseMonthKey,
  parsePhotoSource,
  publishedFileName,
  PUBLISHED_FILE_MAX_BYTES,
  parseAttempt,
  parseFileKind,
  sanitizeSheetSettings,
  CALENDAR_MONTH_ERROR,
} from './calendar-month-rules';

/** The photo route's ceiling: media-service's public image bound (`PUBLIC_LOGO_MAX_BYTES`). */
const PHOTO_MAX_BYTES = 2 * 1024 * 1024;

/** An uploaded part as Multer hands it over (memory storage). */
interface UploadedPart {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

function caller(userId: string, ga: string | undefined): MonthCaller {
  return { userId, isGlobalAdmin: ga === 'true' };
}

/** A multipart text field that carries JSON (the settings beside a photo). */
function jsonField(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    throw new BadRequestException({
      code: CALENDAR_MONTH_ERROR.SETTINGS_INVALID,
      message: 'settings must be JSON',
    });
  }
}

/**
 * THE AGENDA'S MONTHS, SAVED AND PUBLISHED (owner, 2026-12-01; migration 189,
 * docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and publishing it freezes
 * two files").
 *
 * - `editor/...` - the export page's store: the spaces the caller manages, one month's project,
 *   its save, its photo, its publication. Behind the carte's door (`GlobalAdminOrBdeSuperAdminGuard`),
 *   then scoped per space by the service: another BDE's space is a 404.
 * - `published...` - what the agenda's readers download: a signed-in member whose agenda reaches
 *   the space. No anonymous way in (D40 closed).
 *
 * Registered BEFORE {@link AssociationsController} so `associations/calendar-months` is not read as
 * `associations/:id`.
 */
@UseGuards(NginxAuthGuard)
@RouteParams({ id: 'uuid' })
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

  /** Every saved month of `?spaceId=`, newest first. */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Get('editor/months')
  async months(
    @Query('spaceId') spaceId: string | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<MonthListItem[]> {
    return this.service.listMonths(await this.service.managedSpace(spaceId, caller(userId, ga)));
  }

  /** One month of one space: `?spaceId=&month=YYYY-MM`. */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Get('editor')
  async state(
    @Query('spaceId') spaceId: string | undefined,
    @Query('month') month: string | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<MonthEditorState> {
    const space = await this.service.managedSpace(spaceId, caller(userId, ga));
    return this.service.editorState(space, parseMonthKey(month));
  }

  /** Saves a month: `{ spaceId, month, settings, photoSource: 'current' | 'none' | YYYY-MM }`. */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Put('editor')
  async save(
    @Body() body: Record<string, unknown> | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Headers('authorization') authorization: string | undefined
  ): Promise<MonthEditorState> {
    const space = await this.service.managedSpace(body?.spaceId, caller(userId, ga));
    return this.service.save(
      space,
      parseMonthKey(body?.month),
      sanitizeSheetSettings(body?.settings),
      parsePhotoSource(body?.photoSource),
      authorization
    );
  }

  /** Sets the month's photo, saving it with `settings` (a JSON field): multipart `file`. */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: PHOTO_MAX_BYTES } }))
  @Post('editor/photo')
  async photo(
    @UploadedFile() file: UploadedPart | undefined,
    @Body() body: Record<string, unknown> | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Headers('authorization') authorization: string | undefined
  ): Promise<MonthEditorState> {
    const space = await this.service.managedSpace(body?.spaceId, caller(userId, ga));
    const month = parseMonthKey(body?.month);
    const settings = sanitizeSheetSettings(jsonField(body?.settings));
    const bearer = authorization?.trim();
    if (!bearer?.startsWith('Bearer ')) throw new BadRequestException('Missing Bearer token');
    if (!file?.buffer) throw new BadRequestException('Missing file');
    return this.service.setPhoto(
      space,
      month,
      settings,
      { buffer: file.buffer, mimetype: file.mimetype },
      bearer
    );
  }

  /**
   * Stages one file of a publish: multipart `file`, with `spaceId`, `month`, `kind` (`pdf` or
   * `png`) and `attempt` (a UUID the editor draws once per publish). One file per request: the host
   * drops a body over 10 MiB, and the two together can exceed it.
   */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: PUBLISHED_FILE_MAX_BYTES + 1 } }))
  @Post('editor/publish/part')
  async publishPart(
    @UploadedFile() file: UploadedPart | undefined,
    @Body() body: Record<string, unknown> | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<{ ok: true }> {
    const space = await this.service.managedSpace(body?.spaceId, caller(userId, ga));
    const kind = parseFileKind(body?.kind);
    await this.service.stagePart(
      space,
      parseMonthKey(body?.month),
      kind,
      parseAttempt(body?.attempt),
      assertPublishedFile(file?.buffer, kind)
    );
    return { ok: true };
  }

  /**
   * Publishes a SAVED month from the two files staged under `attempt`:
   * `{ spaceId, month, attempt, settingsFingerprint, eventsFingerprint }` - the fingerprints of
   * what they were rendered from, for the editor's "older than" notice.
   */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Post('editor/publish')
  async publish(
    @Body() body: Record<string, unknown> | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<MonthEditorState> {
    const who = caller(userId, ga);
    const space = await this.service.managedSpace(body?.spaceId, who);
    return this.service.publish(
      space,
      parseMonthKey(body?.month),
      parseAttempt(body?.attempt),
      {
        settings: parseFingerprint(body?.settingsFingerprint, 'settingsFingerprint'),
        events: parseFingerprint(body?.eventsFingerprint, 'eventsFingerprint'),
      },
      who
    );
  }

  /** Takes a month's sheet offline: `{ spaceId, month }`. */
  @UseGuards(GlobalAdminOrBdeSuperAdminGuard)
  @Post('editor/unpublish')
  async unpublish(
    @Body() body: Record<string, unknown> | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<MonthEditorState> {
    const who = caller(userId, ga);
    const space = await this.service.managedSpace(body?.spaceId, who);
    return this.service.unpublish(space, parseMonthKey(body?.month), who);
  }

  /** The published sheets of `?month=YYYY-MM` the caller may download; `[]` draws no button. */
  @Get('published')
  published(
    @Query('month') month: string | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<PublishedMonthSheet[]> {
    return this.service.publishedSheets(parseMonthKey(month), caller(userId, ga));
  }

  /** The published PDF of month project `:id`. */
  @Get('published/:id/pdf')
  pdf(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Res() res: Response
  ): Promise<void> {
    return this.send(id, 'pdf', caller(userId, ga), res);
  }

  /** The published PNG of month project `:id`. */
  @Get('published/:id/png')
  png(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Res() res: Response
  ): Promise<void> {
    return this.send(id, 'png', caller(userId, ga), res);
  }

  /**
   * Sends one published file as a download. `private, no-cache`: the answer depends on who asks,
   * so no shared cache may keep it, and a republish must reach the next download.
   */
  private async send(
    id: string,
    kind: 'pdf' | 'png',
    who: MonthCaller,
    res: Response
  ): Promise<void> {
    const file = await this.service.publishedFile(id, kind, who);
    res.set({
      'Content-Type': kind === 'pdf' ? 'application/pdf' : 'image/png',
      'Content-Length': String(file.bytes.length),
      'Content-Disposition': `attachment; filename="${publishedFileName(file.month, kind)}"`,
      'Cache-Control': 'private, no-cache',
    });
    res.send(file.bytes);
  }
}
