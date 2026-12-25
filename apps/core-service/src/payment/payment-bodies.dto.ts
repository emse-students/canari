import { IsOptional } from 'class-validator';
import { NestedIfObject } from '../common/loose-body';

/**
 * Bodies of the payment routes that were typed inline, declared so the WAF leaf guard can MEASURE them
 * and the whitelist keeps what each handler reads. Scalars only, every field `@IsOptional()`: the
 * handlers keep their typed refusals.
 */

/** `{ requestId, connectAccountId }`: cancels a Lydia request. */
export class CancelRequestBodyDto {
  @IsOptional()
  requestId?: string;

  @IsOptional()
  connectAccountId?: string;
}

/** `{ sessionId, orderRef, connectAccountId, expectedAmountCents }`: reads a request's state. */
export class RequestStateBodyDto {
  @IsOptional()
  sessionId?: string;

  @IsOptional()
  orderRef?: string;

  @IsOptional()
  connectAccountId?: string;

  @IsOptional()
  expectedAmountCents?: number;
}

/** `{ associationId, vendorToken, contextPhone, cashierPhone, reason, claimToken }`. */
export class CashierErasureRevokeBodyDto {
  @IsOptional()
  associationId?: unknown;

  @IsOptional()
  vendorToken?: unknown;

  @IsOptional()
  contextPhone?: unknown;

  @IsOptional()
  cashierPhone?: unknown;

  @IsOptional()
  reason?: unknown;

  @IsOptional()
  claimToken?: unknown;
}

/** The legal profile Lydia's business/create needs: seven leaves. */
export class LegalProfileBodyDto {
  @IsOptional()
  name?: string;

  @IsOptional()
  address?: string;

  @IsOptional()
  zipcode?: string;

  @IsOptional()
  city?: string;

  @IsOptional()
  country?: string;

  @IsOptional()
  businessEmail?: string;

  @IsOptional()
  businessPhone?: string;
}

/** `{ associationId, existingAccountId, returnUrl, refreshUrl, legalProfile }`: starts an onboarding. */
export class OnboardingBodyDto {
  @IsOptional()
  associationId!: string;

  @IsOptional()
  existingAccountId?: string;

  @IsOptional()
  returnUrl?: string;

  @IsOptional()
  refreshUrl?: string;

  @NestedIfObject(LegalProfileBodyDto)
  legalProfile?: LegalProfileBodyDto;
}
