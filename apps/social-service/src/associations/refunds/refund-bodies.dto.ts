import { IsOptional } from 'class-validator';

/** `{ kind, amountCents, reason, idempotencyKey }`: a refund; the service keeps its typed 400. */
export class RefundBodyDto {
  @IsOptional()
  kind?: unknown;

  @IsOptional()
  amountCents?: unknown;

  @IsOptional()
  reason?: unknown;

  @IsOptional()
  idempotencyKey?: unknown;
}

/** `{ refunded }`: the manager's reading of Lydia's own statement. */
export class RefundResolveBodyDto {
  @IsOptional()
  refunded?: unknown;
}
