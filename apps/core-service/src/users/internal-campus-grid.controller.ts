import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpException,
  HttpStatus,
  Logger,
  Put,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsString, MaxLength, ValidateNested } from 'class-validator';
import { assertInternalSecret } from '../internal/internal-secret.util';
import { type CampusGridPayload, MiconnectEditorClient } from './miconnect-editor.client';
import {
  ProfileEditNotConfiguredError,
  ProfileEditUnavailableOnDevError,
  ProfileEditUpstreamError,
} from './profile-edit.errors';

/** The typed `code`s a grid push answers with (social-service reads `code`, never the message). */
export const GRID_PUSH_CODES = {
  invalid: 'GRID_PUSH_INVALID',
  notConfigured: 'GRID_PUSH_NOT_CONFIGURED',
  upstream: 'GRID_PUSH_UPSTREAM',
} as const;

/** A campus of the pushed grid: bounded here, strictly re-checked by {@link parseGridPayload}. */
class GridCampusDto {
  @IsString()
  @MaxLength(64)
  slug!: string;

  @IsString()
  @MaxLength(64)
  label!: string;
}

/** A formation of the pushed grid and the campus slugs it is attached to. */
class GridFormationDto extends GridCampusDto {
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  campuses!: string[];
}

/** The body of a grid push: the document `GET /api/public/campus-grid` serves. */
export class CampusGridDto {
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => GridCampusDto)
  campuses!: GridCampusDto[];

  @IsArray()
  @ArrayMaxSize(24)
  @ValidateNested({ each: true })
  @Type(() => GridFormationDto)
  formations!: GridFormationDto[];
}

const SLUG = /^[A-Za-z][A-Za-z0-9-]*$/;

/**
 * The grid document, or null when `body` is not one: exactly the shape `GET /api/public/campus-grid`
 * serves and MiConnect's write policy re-validates (a refusal there is the second lock, this the first).
 * Every formation's `campuses` must name a campus of the document, so a half-written grid is never pushed.
 */
export function parseGridPayload(body: unknown): CampusGridPayload | null {
  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  if (!obj || !Array.isArray(obj.campuses) || !Array.isArray(obj.formations)) return null;
  const named = (x: unknown): x is { slug: string; label: string } =>
    !!x &&
    typeof x === 'object' &&
    typeof (x as { slug?: unknown }).slug === 'string' &&
    SLUG.test((x as { slug: string }).slug) &&
    typeof (x as { label?: unknown }).label === 'string' &&
    (x as { label: string }).label.length > 0;
  if (!obj.campuses.every(named)) return null;
  const campuses = (obj.campuses as { slug: string; label: string }[]).map((c) => ({
    slug: c.slug,
    label: c.label,
  }));
  const known = new Set(campuses.map((c) => c.slug));
  const formations: CampusGridPayload['formations'] = [];
  for (const f of obj.formations as unknown[]) {
    if (!named(f)) return null;
    const attached = (f as { campuses?: unknown }).campuses;
    if (
      !Array.isArray(attached) ||
      !attached.every((c): c is string => typeof c === 'string' && known.has(c))
    ) {
      return null;
    }
    formations.push({ slug: f.slug, label: f.label, campuses: [...attached] });
  }
  return { campuses, formations };
}

/**
 * Social-service asks core-service to PUSH the grid into MiConnect (WP-D1b, owner 2026-12-24): core
 * holds the editor token (`MICONNECT_EDITOR_TOKEN`), social owns the grid. Gated on INTERNAL_SECRET,
 * not reachable through nginx.
 *
 * Answers: 200 `{ pushed: true }`; 200 `{ pushed: false, reason: 'dev_estate' }` on the dev estate
 * (which shares production MiConnect and must never write to it: not an error, nothing to retry);
 * 400 {@link GRID_PUSH_CODES.invalid}; 503 {@link GRID_PUSH_CODES.notConfigured} (a deployment fault);
 * 502 {@link GRID_PUSH_CODES.upstream} (MiConnect refused or did not answer, with its stable refusal).
 */
@Controller('internal/miconnect')
export class InternalCampusGridController {
  private readonly logger = new Logger(InternalCampusGridController.name);

  constructor(private readonly editor: MiconnectEditorClient) {}

  @Put('campus-grid')
  async push(
    @Body() body: CampusGridDto,
    @Headers('x-internal-secret') secret?: string
  ): Promise<{ pushed: boolean; reason?: 'dev_estate' }> {
    assertInternalSecret(secret);
    const grid = parseGridPayload(body);
    if (!grid) {
      this.logger.warn('[CAMPUS_GRID] push refused: the body is not a grid document');
      throw new BadRequestException({
        code: GRID_PUSH_CODES.invalid,
        message: 'The body is not a campus grid.',
      });
    }
    try {
      await this.editor.writeGrid(grid);
      return { pushed: true };
    } catch (e: unknown) {
      if (e instanceof ProfileEditUnavailableOnDevError) {
        this.logger.log('[CAMPUS_GRID] not pushed: the dev estate shares production MiConnect');
        return { pushed: false, reason: 'dev_estate' };
      }
      if (e instanceof ProfileEditNotConfiguredError) {
        throw new HttpException(
          { code: GRID_PUSH_CODES.notConfigured, missing: e.missing },
          HttpStatus.SERVICE_UNAVAILABLE
        );
      }
      if (e instanceof ProfileEditUpstreamError) {
        throw new HttpException(
          { code: GRID_PUSH_CODES.upstream, refusal: e.refusal, status: e.upstreamStatus },
          HttpStatus.BAD_GATEWAY
        );
      }
      this.logger.error(
        `[CAMPUS_GRID] push failed unexpectedly: ${e instanceof Error ? e.message : String(e)}`
      );
      throw e;
    }
  }
}
