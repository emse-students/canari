import { IsOptional } from 'class-validator';
import { StrictBody } from '../common/loose-body';

/**
 * The request bodies of `locks.controller.ts` that were inline types, read off `mlsDeliveryApi.ts`
 * (the add-lock acquire and release). Every field is `@IsOptional()` only: the handler keeps its
 * typed 400s.
 */

/** `POST mls/add-lock`: the group and the calling device. */
@StrictBody()
export class AcquireAddLockBodyDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  deviceId!: string;
}

/**
 * `DELETE mls/add-lock`: group, device, the acquisition `token` (absent from a client that predates
 * it) and `owed: true` for a release owed from an earlier acquisition.
 */
@StrictBody()
export class ReleaseAddLockBodyDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  deviceId!: string;
  @IsOptional()
  token?: string;
  @IsOptional()
  owed?: unknown;
}
