import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { IsString, MaxLength } from 'class-validator';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import { GridService } from './grid.service';

/** The label of a campus or a formation (the slug is the path). */
export class SetGridLabelDto {
  @IsString()
  @MaxLength(200)
  label!: string;
}

/**
 * The campus and formation grid, platform admin only (owner, 2026-12-24). It lives under
 * `associations/spaces` - the prefix already routed to this service - and is registered BEFORE
 * `SpacesController`, whose `:id/bde` it can never shadow. Every write is journaled in the service.
 */
@RouteParams({ slug: 'opaque', formation: 'opaque', campus: 'opaque' })
@Controller('associations/spaces/grid')
@UseGuards(NginxAuthGuard, GlobalAdminGuard)
export class GridController {
  constructor(private readonly service: GridService) {}

  /** The grid, the outside-grid counters and the journal. */
  @Get()
  overview() {
    return this.service.overview();
  }

  @Put('campuses/:slug')
  @HttpCode(204)
  async saveCampus(
    @Param('slug') slug: string,
    @Headers('x-user-id') userId: string,
    @Body() dto: SetGridLabelDto
  ) {
    await this.service.upsertCampus(slug, dto.label, userId);
  }

  @Delete('campuses/:slug')
  @HttpCode(204)
  async deleteCampus(@Param('slug') slug: string, @Headers('x-user-id') userId: string) {
    await this.service.deleteCampus(slug, userId);
  }

  @Put('formations/:slug')
  @HttpCode(204)
  async saveFormation(
    @Param('slug') slug: string,
    @Headers('x-user-id') userId: string,
    @Body() dto: SetGridLabelDto
  ) {
    await this.service.upsertFormation(slug, dto.label, userId);
  }

  @Delete('formations/:slug')
  @HttpCode(204)
  async deleteFormation(@Param('slug') slug: string, @Headers('x-user-id') userId: string) {
    await this.service.deleteFormation(slug, userId);
  }

  /**
   * Pushes the grid into MiConnect again (the screen's "publish again", after a typed 502 on a write).
   * Idempotent; answers the same typed 502 when MiConnect still does not take it.
   */
  @Post('publish')
  @HttpCode(204)
  async publish(@Headers('x-user-id') userId: string) {
    await this.service.republish(userId);
  }

  /** What detaching the couple would delete (the confirmation dialog). */
  @Get('couples/:formation/:campus/impact')
  impact(@Param('formation') formation: string, @Param('campus') campus: string) {
    return this.service.impact(formation, campus);
  }

  @Put('couples/:formation/:campus')
  @HttpCode(204)
  async attach(
    @Param('formation') formation: string,
    @Param('campus') campus: string,
    @Headers('x-user-id') userId: string
  ) {
    await this.service.attach(formation, campus, userId);
  }

  /** Detaches the couple and cleans what named exactly it; answers what was removed. */
  @Delete('couples/:formation/:campus')
  detach(
    @Param('formation') formation: string,
    @Param('campus') campus: string,
    @Headers('x-user-id') userId: string
  ) {
    return this.service.detach(formation, campus, userId);
  }
}
