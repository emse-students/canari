import { Body, Controller, Get, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { RefundBodyDto, RefundResolveBodyDto } from './refund-bodies.dto';
import { Throttle } from '@nestjs/throttler';
import { NginxAuthGuard } from '../../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../../common/guards/user-resource-throttler.guard';
import { RefundsService, type RefundInput } from './refunds.service';
import { RouteParams } from '../../common/route-params';

/**
 * The refund routes (enrolment chantier lot 4). Every one is for a `MANAGE_PAYOUT_ACCOUNT` holder of
 * the association whose Lydia Business took the payment (`RefundsService.assertPayoutManager`), the
 * permission of every other Lydia route - not `MANAGE_PRODUCTS`, which the purchases list asks.
 * Kept in its own controller so this lot touches none of `AssociationsController`'s routes.
 */
@RouteParams({ id: 'uuid', childId: 'uuid', purchaseId: 'uuid', refundId: 'uuid' })
@Controller('associations')
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  /** Per payment of the purchases list: refundable or why not, and every refund with its state. */
  @UseGuards(NginxAuthGuard)
  @Get(':id/refunds')
  async describe(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Param('id') id: string
  ) {
    await this.refunds.assertPayoutManager(userId, id, ga === 'true');
    return this.refunds.describe(id);
  }

  /**
   * The same for a DELEGATED child's payments that `:id`'s Business took: the receiver's delegation
   * section draws its "Refund" buttons from it. Same permission as every refund route
   * (`MANAGE_PAYOUT_ACCOUNT` of `:id`, the refunder); scoped to what that Business took.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/payment-delegation/children/:childId/refunds')
  async describeDelegated(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Param('id') id: string,
    @Param('childId') childId: string
  ) {
    await this.refunds.assertPayoutManager(userId, id, ga === 'true');
    return this.refunds.describeDelegated(id, childId);
  }

  /**
   * Refunds a payment: `{ kind: 'total' | 'partial', amountCents?, reason, idempotencyKey }`. The key
   * is a uuid the dialog draws once, so a resent click answers the same refund and sends nothing.
   */
  @UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/purchases/:purchaseId/refunds')
  @HttpCode(200)
  async refund(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Param('id') id: string,
    @Param('purchaseId') purchaseId: string,
    @Body() body: RefundBodyDto
  ) {
    await this.refunds.assertPayoutManager(userId, id, ga === 'true');
    return this.refunds.refund(id, purchaseId, userId, body as RefundInput);
  }

  /**
   * Settles a refund Lydia never confirmed, after the manager read Lydia's own statement:
   * `{ refunded: boolean }` - anything but a boolean is `LYDIA_REFUND_INVALID`, never read as "no".
   */
  @UseGuards(NginxAuthGuard)
  @Post(':id/refunds/:refundId/resolve')
  @HttpCode(200)
  async resolve(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Param('id') id: string,
    @Param('refundId') refundId: string,
    @Body() body: RefundResolveBodyDto
  ) {
    await this.refunds.assertPayoutManager(userId, id, ga === 'true');
    return this.refunds.resolve(id, refundId, userId, body?.refunded);
  }

  /**
   * The association's statement - payments and refunds with totals - as data; the client writes the
   * spreadsheet file in its own words.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/statement')
  async statement(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Param('id') id: string
  ) {
    await this.refunds.assertPayoutManager(userId, id, ga === 'true');
    return this.refunds.statement(id);
  }
}
