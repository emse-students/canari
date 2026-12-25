import { IsOptional } from 'class-validator';
import { BoundedString, NestedEach, NestedIfObject, StrictBody } from '../common/loose-body';

/**
 * Body of `PUT /users/admin/platform/lydia-contract`: the whole settings object the admin screen
 * read (`frontend/src/lib/admin/lydiaContract.ts` sends `LydiaContractSettings` back unchanged).
 * Every field is `@IsOptional()`: `parseLydiaContractTerms` keeps its typed `LYDIA_CONTRACT_INVALID`
 * refusals. Every class is strict, because the terms are confidential figures: a typo in a key must
 * be refused, never silently dropped (the parser's own rule, "refusing, never correcting").
 */

/** `{ percentBps, fixedCents }`. */
export class LydiaFeeBodyDto {
  @IsOptional()
  percentBps?: unknown;

  @IsOptional()
  fixedCents?: unknown;
}
StrictBody()(LydiaFeeBodyDto);

/** The fee per payment kind (`LYDIA_PAYMENT_KINDS`: remote, qr, tap_to_pay). */
export class LydiaFeesBodyDto {
  @IsOptional()
  @NestedIfObject(LydiaFeeBodyDto)
  remote?: unknown;

  @IsOptional()
  @NestedIfObject(LydiaFeeBodyDto)
  qr?: unknown;

  @IsOptional()
  @NestedIfObject(LydiaFeeBodyDto)
  tap_to_pay?: unknown;
}
StrictBody()(LydiaFeesBodyDto);

/** One band: `{ fromCents, fees }`. */
export class LydiaBandBodyDto {
  @IsOptional()
  fromCents?: unknown;

  @IsOptional()
  @NestedIfObject(LydiaFeesBodyDto)
  fees?: unknown;
}
StrictBody()(LydiaBandBodyDto);

/** `MAX_BANDS` of `lydia-contract.ts`, the parser's own bound. */
export const LYDIA_CONTRACT_BANDS_BODY_MAX = 50;

/** The settings: anniversary, flux target, VAT, the base fees and the bands. */
export class PutLydiaContractBodyDto {
  @IsOptional()
  @BoundedString(64)
  anniversary?: unknown;

  @IsOptional()
  fluxTargetCents?: unknown;

  @IsOptional()
  vatBps?: unknown;

  @IsOptional()
  @NestedIfObject(LydiaFeesBodyDto)
  fees?: unknown;

  @NestedEach(LydiaBandBodyDto, LYDIA_CONTRACT_BANDS_BODY_MAX)
  bands?: unknown;
}
StrictBody()(PutLydiaContractBodyDto);
