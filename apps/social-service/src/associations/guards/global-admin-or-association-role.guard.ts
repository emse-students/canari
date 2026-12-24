import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AssociationPermissionFlag } from '../entities/association-member.entity';
import { AssociationsService } from '../associations.service';
import { associationRefusal } from '../../common/association-refusal-codes';

/**
 * Metadata key naming the `AssociationPermissionFlag` a route requires.
 *
 * Usage:
 *   @SetMetadata(PERM_FLAG_KEY, AssociationPermissionFlag.MANAGE_MEMBERS)
 *   @UseGuards(NginxAuthGuard, GlobalAdminOrAssociationRoleGuard)
 *
 * Omit it and the route asks for membership alone.
 */
export const PERM_FLAG_KEY = 'association_perm_flag';

/** Metadata key of a route that is a PLATFORM-LEVEL act (see {@link PlatformAct}). */
export const PLATFORM_ACT_KEY = 'association_platform_act';

/** Metadata key of a route reserved to the association's OWN members (see {@link MembersOnly}). */
export const MEMBERS_ONLY_KEY = 'association_members_only';

/**
 * Marks a route as one of the platform-level acts the platform administrator keeps WITHOUT being a
 * member (owner, 2026-12-24): seating a member, deciding a payment delegation as the receiver.
 * Every other guarded route asks the admin for membership with the flag, like anyone (the admin
 * seats themselves first, a journaled act). Use sparingly: the list of platform acts is the
 * decisions file's, and a route is added there before it is added here.
 */
export const PlatformAct = () => SetMetadata(PLATFORM_ACT_KEY, true);

/**
 * Marks a route as reserved to the association's OWN members holding the flag: neither the platform
 * administrator NOR the parent BDE's super-admin passes on their tier (owner, 2026-12-24: form
 * answers, the vault and notes, the exports of cotisants and purchases). Either may make themselves
 * a member holding the flag - a visible act, and the whole answer.
 */
export const MembersOnly = () => SetMetadata(MEMBERS_ONLY_KEY, true);

/**
 * Gates an association-scoped route on the flag declared via `@SetMetadata(PERM_FLAG_KEY, ...)`.
 *
 * It holds no policy of its own: the flag question goes to `AssociationsService.mayAct`, the one
 * predicate that knows the cross-association super-admin sits above an association's own bitmask
 * (and the platform administrator only for a route marked {@link PlatformAct}). A route declaring
 * no flag (the default 0) asks only for membership, which is a different question and is answered
 * here.
 */
@Injectable()
export class GlobalAdminOrAssociationRoleGuard implements CanActivate {
  private readonly logger = new Logger(GlobalAdminOrAssociationRoleGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly associationsService: AssociationsService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredFlag =
      this.reflector.get<AssociationPermissionFlag>(PERM_FLAG_KEY, context.getHandler()) ?? 0;
    const platformAct =
      this.reflector.get<boolean>(PLATFORM_ACT_KEY, context.getHandler()) === true;
    const membersOnly =
      this.reflector.get<boolean>(MEMBERS_ONLY_KEY, context.getHandler()) === true;

    const request = context.switchToHttp().getRequest();
    const userId = (request.headers['x-user-id'] as string | undefined)?.trim();
    const associationId = request.params?.id as string | undefined;

    if (!userId || !associationId) {
      throw new ForbiddenException(associationRefusal('GUARD_ASSOCIATION_CONTEXT_MISSING'));
    }

    const isGlobalAdmin = request.headers['x-global-admin'] === 'true';

    if (requiredFlag === 0) {
      // A route naming no flag asks each field or branch its own right inline (`PATCH :id`), so the
      // admin passes the door and is judged there.
      if (isGlobalAdmin) return true;
      // The super-admin OF this association (MANAGE_ASSO in its parent BDE, WP-D2), never any BDE.
      if (await this.associationsService.isAssociationSuperAdminOf(userId, associationId)) {
        return true;
      }
      if (await this.associationsService.isMember(userId, associationId)) return true;
      throw new ForbiddenException(associationRefusal('NOT_AN_ASSOCIATION_MEMBER'));
    }

    if (
      await this.associationsService.mayAct(userId, associationId, requiredFlag, {
        isGlobalAdmin,
        platformAct,
        withoutGoverningBde: membersOnly,
      })
    ) {
      return true;
    }

    // Two causes, two messages: a stranger to the association and a member missing one right are
    // different problems, and a single sentence for both sends the reader after the wrong one.
    this.logger.debug(
      `[PERM] route refused: user=${userId.slice(0, 8)} flag=${requiredFlag} assoc=${associationId.slice(0, 8)} admin=${isGlobalAdmin} platformAct=${platformAct} membersOnly=${membersOnly}`
    );
    if (isGlobalAdmin) {
      // The admin's own answer names the way through: seat yourself with the right (owner,
      // 2026-12-24), so the client shows the "add yourself" hint instead of a bare refusal.
      throw new ForbiddenException(associationRefusal('PLATFORM_ADMIN_ELEVATION_REQUIRED'));
    }
    if (!(await this.associationsService.isMember(userId, associationId))) {
      throw new ForbiddenException(associationRefusal('NOT_AN_ASSOCIATION_MEMBER'));
    }
    throw new ForbiddenException(associationRefusal('ASSOCIATION_PERMISSION_MISSING'));
  }
}
