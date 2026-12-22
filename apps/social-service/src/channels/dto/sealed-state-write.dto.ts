import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

/**
 * Body for `PUT /api/channels/workspace/:workspaceId/state-records` (sealed-names, slice E1b): one
 * sealed record as a writer stores it as `pending`. The bytes are base64 and bounded here at the
 * edge (the service checks the decoded sizes again, for any other caller). `minterUserId` is never
 * in the body: the server takes the caller.
 */
export class PutSealedStateRecordDto {
  @IsIn(['community', 'salon', 'roles'])
  kind!: 'community' | 'salon' | 'roles';

  /** The salon, for `kind = 'salon'` only. */
  @IsOptional()
  @IsUUID()
  channelId?: string;

  @IsInt()
  @Min(1)
  @Max(4294967295)
  counter!: number;

  @IsString()
  @MaxLength(64)
  sessionId!: string;

  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  basedOnPlainRev!: number;

  @IsIn(['authored', 'mirrored'])
  originHint!: 'authored' | 'mirrored';

  /** 12 bytes, base64. */
  @IsString()
  @MaxLength(24)
  nonce!: string;

  /** At most 4 KiB, base64. */
  @IsString()
  @MaxLength(5464)
  ciphertext!: string;

  /** 64 bytes, base64. */
  @IsString()
  @MaxLength(88)
  signature!: string;
}

/** Body for `POST .../state-records/confirm`: promotes the writer's own `pending` record, named by its session. */
export class ConfirmSealedStateRecordDto {
  @IsIn(['community', 'salon', 'roles'])
  kind!: 'community' | 'salon' | 'roles';

  @IsOptional()
  @IsUUID()
  channelId?: string;

  @IsString()
  @MaxLength(64)
  sessionId!: string;
}
