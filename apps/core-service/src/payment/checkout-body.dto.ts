import { IsOptional } from 'class-validator';
import type { WireLineItem } from './payment-provider.interface';
import { BoundedString, NestedEach, NestedIfObject, StrictBody } from '../common/loose-body';

/**
 * Body of `POST /payments/create-checkout-session`, SERVER-TO-SERVER (social-service: a shop product,
 * `associations/products.service.ts`, and a paid form, `forms/forms.service.ts`; those two send the
 * same keys and are the only callers). Every field is `@IsOptional()`: the handler keeps its typed
 * `CHECKOUT_REQUEST_INVALID` 400s. Strict: a key outside this set is a caller this contract does not
 * know, refused and logged by name.
 */

/** `{ name }` of a line item's product. */
export class CheckoutProductDataBodyDto {
  @IsOptional()
  @BoundedString(512)
  name?: unknown;
}
StrictBody()(CheckoutProductDataBodyDto);

/** `{ currency, unit_amount, product_data }` of a line item (the Stripe-shaped wire form). */
export class CheckoutPriceDataBodyDto {
  @IsOptional()
  @BoundedString(16)
  currency?: unknown;

  @IsOptional()
  unit_amount?: unknown;

  @IsOptional()
  @NestedIfObject(CheckoutProductDataBodyDto)
  product_data?: unknown;
}
StrictBody()(CheckoutPriceDataBodyDto);

/** One line item: `{ price_data, quantity }`. */
export class CheckoutLineItemBodyDto {
  @IsOptional()
  quantity?: unknown;

  @IsOptional()
  @NestedIfObject(CheckoutPriceDataBodyDto)
  price_data?: unknown;
}
StrictBody()(CheckoutLineItemBodyDto);

/** What a checkout records beside the request: ids the callers use to find their row again. */
export class CheckoutMetadataBodyDto {
  @IsOptional()
  @BoundedString(256)
  productId?: unknown;

  @IsOptional()
  @BoundedString(256)
  userId?: unknown;

  @IsOptional()
  @BoundedString(256)
  checkoutId?: unknown;

  @IsOptional()
  @BoundedString(256)
  submissionId?: unknown;

  @IsOptional()
  @BoundedString(256)
  formId?: unknown;
}
StrictBody()(CheckoutMetadataBodyDto);

/** The checkout request. At most 20 line items (both callers send one). */
export class CreateCheckoutBodyDto {
  @NestedEach(CheckoutLineItemBodyDto, 20)
  lineItems!: WireLineItem[];

  @IsOptional()
  @BoundedString(4096)
  successUrl!: string;

  @IsOptional()
  @BoundedString(4096)
  cancelUrl!: string;

  @IsOptional()
  @NestedIfObject(CheckoutMetadataBodyDto)
  metadata?: Record<string, string>;

  @IsOptional()
  @BoundedString(256)
  connectAccountId?: string;

  @IsOptional()
  @BoundedString(256)
  idempotencyKey?: string;

  @IsOptional()
  @BoundedString(512)
  payerEmail?: string;

  @IsOptional()
  expireAfterSeconds?: number;
}
StrictBody()(CreateCheckoutBodyDto);
