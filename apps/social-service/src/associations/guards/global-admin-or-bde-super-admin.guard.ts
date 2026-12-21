import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { AssociationsService } from '../associations.service';
import { associationRefusal } from '../../common/association-refusal-codes';

/**
 * Allows the request only for platform global admins (`X-Global-Admin: true`) or
 * BDE super-admins (a member of a BDE association holding `MANAGE_ASSO`). Used for
 * cross-association routes that carry no `:id` param (e.g. managing the global
 * document-reviewer grants).
 *
 * UNSCOPED ON PURPOSE, and only for those routes: a route naming an association asks
 * `isAssociationSuperAdminOf`: MANAGE_ASSO in its parent BDE (or itself when a BDE), WP-D2.
 */
@Injectable()
export class GlobalAdminOrBdeSuperAdminGuard implements CanActivate {
  constructor(private readonly associationsService: AssociationsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const userId = (request.headers['x-user-id'] as string | undefined)?.trim();
    if (!userId) {
      throw new ForbiddenException(associationRefusal('GUARD_USER_CONTEXT_MISSING'));
    }
    if (request.headers['x-global-admin'] === 'true') {
      return true;
    }
    if (await this.associationsService.isAssociationSuperAdmin(userId)) {
      return true;
    }
    throw new ForbiddenException(associationRefusal('BDE_SUPER_ADMIN_REQUIRED'));
  }
}
