import {
  BadRequestException,
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import {
  LydiaCashiersService,
  type HandoverRecordResult,
  type LydiaCashierRevokeTarget,
} from '../associations/lydia-cashiers.service';
import type { LydiaCashierNumber, LydiaCashierView } from '../associations/lydia-cashiers-list';
import { claimTokenOf } from '../associations/lydia-cashier-claim';
import {
  CashierAddAttemptBodyDto,
  CashierAddClaimBodyDto,
  CashierRecordBodyDto,
  CashierRoleClaimBodyDto,
  ClaimTokenBodyDto,
  HandoverClaimBodyDto,
  HandoverRecordBodyDto,
  RecordRevokeBodyDto,
  RevokeClaimBodyDto,
} from './internal-lydia-bodies.dto';
import { assertInternalSecret } from './internal-secret.util';
import { RouteParams } from '../common/route-params';
import { internalAreaRefusal } from '../common/internal-refusal-codes';

/** The text of a body field, trimmed; '' when absent or not a string. */
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** A row id from the body, or a 400. */
function cashierIdOf(body: { cashierId?: unknown } | undefined): string {
  const cashierId = text(body?.cashierId);
  if (!isUUID(cashierId))
    throw new BadRequestException(internalAreaRefusal('LYDIA_CASHIER_ID_REQUIRED'));
  return cashierId;
}

/** The claim token of a body, or a 400. */
function claimTokenOrThrow(body: { claimToken?: unknown } | undefined): string {
  const token = claimTokenOf(body?.claimToken);
  if (!token) throw new BadRequestException(internalAreaRefusal('LYDIA_CLAIM_TOKEN_REQUIRED'));
  return token;
}

/** `current` or `previous`, or a 400. */
function numberOf(body: { number?: unknown } | undefined): LydiaCashierNumber {
  if (body?.number === 'current' || body?.number === 'previous') return body.number;
  throw new BadRequestException(internalAreaRefusal('LYDIA_NUMBER_INVALID'));
}

/**
 * The internal routes of Lydia enrolment lot 3 - the cashiers beyond the Responsable, and removing
 * a number - called by core-service only (docs/wiki/frontend/modules/payments.md). Under
 * `/api/internal/`, which nginx does not route, `X-Internal-Secret` guarded and `no-store`. Phones
 * travel in the BODY (both ways), never a path, and nothing here logs one.
 */
@RouteParams({ id: 'uuid' })
@Controller('internal/associations')
export class InternalLydiaCashiersController {
  constructor(private readonly cashiers: LydiaCashiersService) {}

  /** The checks and claim before an add (`LydiaCashiersService.claimAdd`). */
  @Post(':id/lydia-cashier-add-claim')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async addClaim(
    @Headers('x-internal-secret') headerSecret: string,
    @Param('id') id: string,
    @Body() body: CashierAddClaimBodyDto
  ): Promise<{ vendorToken: string; claimToken: string; attempted: boolean }> {
    assertInternalSecret(headerSecret);
    const userId = text(body?.userId);
    if (!userId) throw new BadRequestException(internalAreaRefusal('USER_ID_REQUIRED'));
    return this.cashiers.claimAdd(id, { userId, phone: text(body?.phone), role: text(body?.role) });
  }

  /**
   * The trace of an add core is about to send (`LydiaCashiersService.recordAddAttempt`), with
   * whether Lydia read the number as holding nothing first (`readDone`).
   */
  @Post(':id/lydia-cashier-add-attempt')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async addAttempt(
    @Headers('x-internal-secret') headerSecret: string,
    @Param('id') id: string,
    @Body() body: CashierAddAttemptBodyDto
  ): Promise<{ ok: true }> {
    assertInternalSecret(headerSecret);
    await this.cashiers.recordAddAttempt(id, {
      vendorToken: body?.vendorToken,
      userId: body?.userId,
      phone: body?.phone,
      claimToken: body?.claimToken,
      readDone: body?.readDone,
    });
    return { ok: true };
  }

  /** The checks and claim before a role change; answers the cashier's number for the re-add. */
  @Post(':id/lydia-cashier-role-claim')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async roleClaim(
    @Headers('x-internal-secret') headerSecret: string,
    @Param('id') id: string,
    @Body() body: CashierRoleClaimBodyDto
  ): Promise<{ vendorToken: string; phone: string; userId: string; claimToken: string }> {
    assertInternalSecret(headerSecret);
    return this.cashiers.claimRoleChange(id, {
      cashierId: cashierIdOf(body),
      role: text(body?.role),
    });
  }

  /** Records an add or a role change Lydia answered (confirmed or not); releases the claim. */
  @Post(':id/lydia-cashier')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async record(
    @Headers('x-internal-secret') headerSecret: string,
    @Param('id') id: string,
    @Body() body: CashierRecordBodyDto
  ): Promise<{ cashier: LydiaCashierView }> {
    assertInternalSecret(headerSecret);
    if (body?.cashierId !== undefined) cashierIdOf(body);
    try {
      return {
        cashier: await this.cashiers.record(id, {
          vendorToken: body?.vendorToken,
          userId: body?.userId,
          phone: body?.phone,
          role: body?.role,
          addedByUserId: body?.addedByUserId,
          confirmed: body?.confirmed,
          cashierId: body?.cashierId,
          claimToken: body?.claimToken,
        }),
      };
    } finally {
      this.afterRelease(id);
    }
  }

  /**
   * A cashier step released the claim (or tried to): a departure that met it busy is owed now
   * (`LydiaCashiersService.settleDepartures`, `claim-released`). Never waited on, never throws.
   */
  private afterRelease(id: string): void {
    void this.cashiers.settleDepartures(id, 'claim-released');
  }

  /**
   * Whether the association's claim still carries `claimToken` - the fence core-service reads
   * before it sends Lydia a removal for a departure or an erasure (read only, nothing written).
   */
  @Post(':id/lydia-cashier-claim-check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async claimCheck(
    @Headers('x-internal-secret') headerSecret: string,
    @Param('id') id: string,
    @Body() body: ClaimTokenBodyDto
  ): Promise<{ held: boolean }> {
    assertInternalSecret(headerSecret);
    return { held: await this.cashiers.claimIsHeld(id, claimTokenOrThrow(body)) };
  }

  /** Releases a cashier operation's claim after a typed outcome core-service knows (its token). */
  @Post(':id/lydia-cashier-release')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async release(
    @Headers('x-internal-secret') headerSecret: string,
    @Param('id') id: string,
    @Body() body: ClaimTokenBodyDto
  ): Promise<{ ok: true; released: boolean }> {
    assertInternalSecret(headerSecret);
    try {
      const claimToken = claimTokenOrThrow(body);
      // Core releases over this route only for an outcome that changed nothing at Lydia. The trace
      // goes BEFORE the claim: once released, a new claim must not meet it.
      await this.cashiers.discardAddAttempt(id, claimToken);
      const released = await this.cashiers.release(id, claimToken);
      return { ok: true, released };
    } finally {
      this.afterRelease(id);
    }
  }

  /**
   * The checks and claim before a hand-over of the Responsable (`LydiaCashiersService.claimHandover`):
   * the asker (`actorId`, `globalAdmin` - as core read them from nginx's headers) must be the
   * Responsable or a platform admin.
   */
  @Post(':id/lydia-responsable-handover-claim')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async handoverClaim(
    @Headers('x-internal-secret') headerSecret: string,
    @Param('id') id: string,
    @Body() body: HandoverClaimBodyDto
  ): Promise<{
    vendorToken: string;
    claimToken: string;
    previousResponsableId: string;
    retry: boolean;
    heirCashierId: string | null;
  }> {
    assertInternalSecret(headerSecret);
    return this.cashiers.claimHandover(id, {
      actorId: text(body?.actorId),
      globalAdmin: body?.globalAdmin === true,
      userId: text(body?.userId),
      phone: text(body?.phone),
    });
  }

  /** Records a hand-over Lydia answered (confirmed or not); releases the claim. */
  @Post(':id/lydia-responsable-handover')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async handoverRecord(
    @Headers('x-internal-secret') headerSecret: string,
    @Param('id') id: string,
    @Body() body: HandoverRecordBodyDto
  ): Promise<HandoverRecordResult> {
    assertInternalSecret(headerSecret);
    try {
      return await this.cashiers.recordHandover(id, {
        vendorToken: body?.vendorToken,
        userId: body?.userId,
        phone: body?.phone,
        previousResponsableId: body?.previousResponsableId,
        actorId: body?.actorId,
        confirmed: body?.confirmed,
        claimToken: body?.claimToken,
      });
    } finally {
      this.afterRelease(id);
    }
  }

  /**
   * The checks and claim before a removal; answers what the removal call needs, opened, and the
   * claim token - for core-service alone.
   */
  @Post(':id/lydia-cashier-revoke-claim')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async revokeClaim(
    @Headers('x-internal-secret') headerSecret: string,
    @Param('id') id: string,
    @Body() body: RevokeClaimBodyDto
  ): Promise<LydiaCashierRevokeTarget> {
    assertInternalSecret(headerSecret);
    return this.cashiers.claimRevoke(id, { cashierId: cashierIdOf(body), number: numberOf(body) });
  }

  /**
   * Records a removal's outcome (closed, or flagged when Lydia did not confirm it), under the claim
   * token, for the number core-service removed (`cashierPhone`, compared with the row's).
   */
  @Post(':id/lydia-cashier-revoke')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async recordRevoke(
    @Headers('x-internal-secret') headerSecret: string,
    @Param('id') id: string,
    @Body() body: RecordRevokeBodyDto
  ): Promise<{ ok: true }> {
    assertInternalSecret(headerSecret);
    if (typeof body?.verified !== 'boolean')
      throw new BadRequestException(internalAreaRefusal('LYDIA_VERIFIED_REQUIRED'));
    const cashierPhone = text(body?.cashierPhone);
    if (!cashierPhone)
      throw new BadRequestException(internalAreaRefusal('LYDIA_CASHIER_PHONE_REQUIRED'));
    try {
      await this.cashiers.recordRevoke(id, {
        cashierId: cashierIdOf(body),
        number: numberOf(body),
        verified: body.verified,
        actorId: text(body?.actorId),
        cashierPhone,
        claimToken: claimTokenOrThrow(body),
      });
    } finally {
      this.afterRelease(id);
    }
    return { ok: true };
  }
}
