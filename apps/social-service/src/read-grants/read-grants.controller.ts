import { Body, Controller, Get, Headers, HttpCode, Logger, Put, UseGuards } from '@nestjs/common';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { SetReadGrantCommentsDto, SetReadGrantDto } from './read-grants.dto';
import { ReadGrantsService } from './read-grants.service';

/**
 * The nominative read grants API (WP7). GLOBAL ADMIN ONLY, every route: a grant crosses spaces
 * (D24), and the list of named readers is internal - students are not told, so no non-admin route
 * reads it, not even for the grantee's own row. Registered BEFORE `AssociationsController`, whose
 * `associations/:id` would otherwise take the literal `read-grants`.
 */
@Controller('associations/read-grants')
@UseGuards(NginxAuthGuard, GlobalAdminGuard)
export class ReadGrantsController {
  private readonly logger = new Logger(ReadGrantsController.name);

  constructor(private readonly service: ReadGrantsService) {}

  /** Current grants and the journal of every change. */
  @Get()
  list() {
    return this.service.list();
  }

  /** Grants or revokes one (account x campus x formation) cell. Idempotent. */
  @Put()
  @HttpCode(204)
  async set(@Headers('x-user-id') actor: string, @Body() dto: SetReadGrantDto) {
    // `users.id` is the OIDC subject LOWERCASED: core-service lowercases `x-user-id` at the guard
    // (`NginxAuthGuard`), so every id stored or compared is lowercase. Both ids are normalised the
    // same way here, so a grant typed with a capital still matches the reader it names.
    await this.service.setCell(
      actor.trim().toLowerCase(),
      dto.userId.trim().toLowerCase(),
      dto.campus,
      dto.formation ?? null,
      dto.granted
    );
  }

  /**
   * LEGACY SHIM (docs/wiki/legacy-compatibility.md): the switch "voit les commentaires" is retired
   * (owner, 2026-12-23, one rule for everyone). An admin client older than that still sends this
   * route; it is answered 204 and does nothing, so that client keeps working until it updates.
   */
  @Put('comments')
  @HttpCode(204)
  setComments(@Headers('x-user-id') _actor: string, @Body() _dto: SetReadGrantCommentsDto): void {
    this.logger.debug('[READ_GRANT] retired comments switch asked by an old client: ignored');
  }
}
