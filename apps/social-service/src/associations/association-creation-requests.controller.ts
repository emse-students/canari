import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Logger,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { AssociationCreationRequestsService } from './association-creation-requests.service';
import {
  FileAssociationRequestDto,
  RefuseAssociationRequestDto,
} from './dto/association-request.dto';

/**
 * Requests a person may file per minute. The LIMIT THAT MATTERS is not this one but the count of
 * pending requests (`ASSOCIATION_REQUEST_PENDING_LIMIT`, read from the table); this only stops a
 * stuck form or a script from hammering the route.
 */
export const ASSOCIATION_REQUESTS_PER_MINUTE = 10;

/**
 * THE ASSOCIATION CREATION REQUESTS (owner, 2026-12-24: any student asks, the BDE decides). Registered
 * BEFORE `AssociationsController` so the literal `associations/requests` wins over `associations/:id`.
 * Filing, listing one's own and withdrawing need only a signed-in account; deciding is judged by the
 * service (`mayAct(user, bde, MANAGE_ASSO)`), never by a role the route trusts.
 */
@Controller('associations/requests')
@RouteParams({ id: 'uuid' })
@UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
export class AssociationCreationRequestsController {
  private readonly logger = new Logger(AssociationCreationRequestsController.name);

  constructor(private readonly service: AssociationCreationRequestsService) {}

  /** What the request form needs: the BDEs the caller may address and how many places they have left. */
  @Get('options')
  async options(@Headers('x-user-id') userId: string) {
    const [bdes, allowance] = await Promise.all([
      this.service.requestableBdes(userId),
      this.service.pendingAllowance(userId),
    ]);
    return { bdes, ...allowance };
  }

  /** Files a request; the answer is the stored request. */
  @Post()
  @Throttle({ default: { limit: ASSOCIATION_REQUESTS_PER_MINUTE, ttl: 60_000 } })
  async file(@Headers('x-user-id') userId: string, @Body() dto: FileAssociationRequestDto) {
    this.logger.log(`[REQUEST] file by ${userId.slice(0, 8)}`);
    return this.service.file(userId, dto);
  }

  /** The caller's own requests, every status. */
  @Get('mine')
  mine(@Headers('x-user-id') userId: string) {
    return this.service.mine(userId);
  }

  /** The queue the caller may decide: `canDecide` false (and no rows) for anyone who decides nothing. */
  @Get('pending')
  async pending(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined
  ) {
    const isGlobalAdmin = ga === 'true';
    if (!(await this.service.mayDecideSomething(userId, isGlobalAdmin))) {
      return { canDecide: false, requests: [] };
    }
    return { canDecide: true, requests: await this.service.pendingFor(userId, isGlobalAdmin) };
  }

  @Post(':id/accept')
  accept(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Param('id') id: string
  ) {
    return this.service.accept(userId, ga === 'true', id);
  }

  @Post(':id/refuse')
  refuse(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Param('id') id: string,
    @Body() dto: RefuseAssociationRequestDto
  ) {
    return this.service.refuse(userId, ga === 'true', id, dto.reason);
  }

  /** The requester withdraws their own pending request. */
  @Delete(':id')
  withdraw(@Headers('x-user-id') userId: string, @Param('id') id: string) {
    return this.service.withdraw(userId, id);
  }
}
