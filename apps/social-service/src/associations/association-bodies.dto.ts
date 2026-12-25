import { IsOptional } from 'class-validator';

/**
 * The JSON bodies of the association routes that were typed inline, declared so the WAF leaf guard
 * (`request-body-leaves.spec.ts`) can MEASURE them and the global `ValidationPipe` whitelist keeps
 * exactly the fields a handler reads (docs/wiki/infrastructure/request-body-ceiling.md).
 *
 * Scalars only, every field `@IsOptional()`: each handler checks its own values and answers its own
 * typed 400, so the class only declares the properties (at most five leaves a body).
 */

/** `{ campus, formation, associationId }`: what a calendar feed subscription or signature names. */
export class CalendarFeedSelectionBodyDto {
  @IsOptional()
  campus?: string;

  @IsOptional()
  formation?: string;

  @IsOptional()
  associationId?: string;
}

/** `{ customAmountCents, successUrl, cancelUrl, payerEmail }`: a shop checkout. */
export class ShopCheckoutBodyDto {
  @IsOptional()
  customAmountCents?: unknown;

  @IsOptional()
  successUrl?: string;

  @IsOptional()
  cancelUrl?: string;

  @IsOptional()
  payerEmail?: string;
}

/** `{ lydiaAccountId, lydiaDashboardUrl, businessPrivateToken }`: an association's Lydia account. */
export class LydiaAccountBodyDto {
  @IsOptional()
  lydiaAccountId?: unknown;

  @IsOptional()
  lydiaDashboardUrl?: unknown;

  @IsOptional()
  businessPrivateToken?: unknown;
}

/** `{ checkoutId, requestId, vendorToken }`: core-service's verified Lydia confirm trigger. */
export class PurchaseCompletedBodyDto {
  @IsOptional()
  checkoutId?: unknown;

  @IsOptional()
  requestId?: unknown;

  @IsOptional()
  vendorToken?: unknown;
}
