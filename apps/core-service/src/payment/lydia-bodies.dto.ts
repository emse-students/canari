import { IsOptional } from 'class-validator';

/**
 * JSON bodies of the Lydia cashier and refund routes, declared so the WAF guard
 * (`request-body-leaves.spec.ts`) can measure them (docs/wiki/infrastructure/request-body-ceiling.md).
 * Every field is a scalar, so the worst case is the number of fields (at most 4 leaves).
 *
 * `@IsOptional()` alone, on purpose: each handler already types the value and answers its own 400, so
 * the decorator only keeps the property on the `whitelist: true` allowlist without changing what is
 * accepted.
 */

/** `{ userId, phone, role }`: add a cashier. */
export class AddLydiaCashierBodyDto {
  @IsOptional()
  userId?: unknown;

  @IsOptional()
  phone?: unknown;

  @IsOptional()
  role?: unknown;
}

/** `{ role }`: change a cashier's role. */
export class ChangeLydiaCashierRoleBodyDto {
  @IsOptional()
  role?: unknown;
}

/** `{ userId, phone }`: hand the Lydia responsable over. */
export class HandOverResponsableBodyDto {
  @IsOptional()
  userId?: unknown;

  @IsOptional()
  phone?: unknown;
}

/** `{ number }`: which of a cashier's two numbers a revoke names. */
export class RevokeLydiaCashierBodyDto {
  @IsOptional()
  number?: unknown;
}

/** `{ userId, phone, mode }`: set the Lydia responsable. */
export class SetLydiaResponsableBodyDto {
  @IsOptional()
  userId?: unknown;

  @IsOptional()
  phone?: unknown;

  @IsOptional()
  mode?: unknown;
}

/** `{ vendorToken, orderRef, amountCents }`: a Lydia refund. */
export class LydiaRefundBodyDto {
  @IsOptional()
  vendorToken?: unknown;

  @IsOptional()
  orderRef?: unknown;

  @IsOptional()
  amountCents?: unknown;
}
