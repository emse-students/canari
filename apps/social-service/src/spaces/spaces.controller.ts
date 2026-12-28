import { Body, Controller, Get, Headers, HttpCode, Param, Put, UseGuards } from '@nestjs/common';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { SetAudiencesDto, SetDependencyDto, SetSpaceBdeDto } from './dto/space.dto';
import { SpacesService } from './spaces.service';
import { AssociationsService } from '../associations/associations.service';
import { RouteParams } from '../common/route-params';

/**
 * The spaces admin API (WP6d). Registered BEFORE `AssociationsController` in the module so its
 * literal `associations/spaces` route wins over `associations/:id`. Every route is global-admin
 * only: choosing a BDE is a cross-space right (D24).
 */
@RouteParams({ id: 'uuid', associationId: 'uuid' })
@Controller('associations/spaces')
@UseGuards(NginxAuthGuard, GlobalAdminGuard)
export class SpacesController {
  constructor(
    private readonly service: SpacesService,
    private readonly associations: AssociationsService
  ) {}

  /** Lists every space with its BDE. */
  @Get()
  list() {
    return this.service.list();
  }

  /**
   * Designates, or clears with `null`, the governor of a space (D22): a BDE or an institution
   * (reform 2.3), journaled with the admin who did it (2.7).
   */
  @Put(':id/bde')
  @HttpCode(204)
  async setBde(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Body() dto: SetSpaceBdeDto
  ) {
    await this.service.setBde(id, dto.associationId, { userId }, (eventIds, reason) =>
      this.associations.announceEventsReopened(eventIds, reason, userId)
    );
  }

  /** Every entity with its governing parent, its label and its mismatches (the Dependencies panel). */
  @Get('dependencies')
  dependencies() {
    return this.service.listDependencies();
  }

  /**
   * Sets the governing parent (and optionally the G3 label) of an association or a list (reform
   * 2.7): platform admin only, journaled. A refusal is a typed 409 (`spaces/dependency-rules.ts`).
   */
  @Put('dependencies/:associationId')
  @HttpCode(204)
  async setDependency(
    @Param('associationId') associationId: string,
    @Headers('x-user-id') userId: string,
    @Body() dto: SetDependencyDto
  ) {
    await this.service.setParent(
      associationId,
      dto.parentAssociationId,
      { userId },
      dto.displayParentAssociationId
    );
  }
}

/**
 * The audience rules of an association (D19): who it addresses. Reading and writing are a global
 * admin's OR a BDE star's (MANAGE_ASSO) inside its own campus - the policy is enforced in
 * `SpacesService.getAudiencesFor` / `setAudiences`, which need the caller, so the guard is not
 * class-wide.
 */
@RouteParams({ id: 'uuid' })
@Controller('associations/:id/audiences')
@UseGuards(NginxAuthGuard)
export class AssociationAudiencesController {
  constructor(
    private readonly service: SpacesService,
    private readonly associations: AssociationsService
  ) {}

  /** The rules of one association (global admin, or a BDE star within its campus). */
  @Get()
  get(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined
  ) {
    return this.service.getAudiencesFor(id, { userId, isGlobalAdmin: ga === 'true' });
  }

  /** Replaces the rules of one association (global admin, or a BDE star within its campus). */
  @Put()
  set(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Body() dto: SetAudiencesDto
  ) {
    return this.service.setAudiences(
      id,
      dto.rules,
      { userId, isGlobalAdmin: ga === 'true' },
      (eventIds, reason) => this.associations.announceEventsReopened(eventIds, reason, userId)
    );
  }
}
