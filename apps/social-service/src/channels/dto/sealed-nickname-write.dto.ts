import { IsBoolean, IsInt, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

/**
 * Body for `PUT /api/channels/workspaces/:workspaceId/nickname-records` (sealed-names, nicknames N2):
 * one sealed nickname record as a writer stores it as `pending`. Bytes are base64, bounded at the edge
 * (the service checks the decoded sizes again). `minterUserId` is never in the body: the server takes
 * the caller.
 */
export class PutSealedNicknameRecordDto {
  /** The membership row the nickname is about (`channel_members.id`). */
  @IsUUID()
  memberId!: string;

  @IsInt()
  @Min(1)
  @Max(4294967295)
  counter!: number;

  @IsString()
  @MaxLength(64)
  sessionId!: string;

  /** The `rev` the plaintext write answered; the confirm refuses a record the revision has passed. */
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  basedOnPlainRev!: number;

  /** Whether the sealed body is a reset; decides who may write it, so the server never reads the text. */
  @IsBoolean()
  isReset!: boolean;

  /** 12 bytes, base64. */
  @IsString()
  @MaxLength(24)
  nonce!: string;

  /** At most 1 KiB, base64. */
  @IsString()
  @MaxLength(1368)
  ciphertext!: string;

  /** 64 bytes, base64. */
  @IsString()
  @MaxLength(88)
  signature!: string;
}

/** Body for `POST .../nickname-records/confirm`: promotes the writer's own `pending` record. */
export class ConfirmSealedNicknameRecordDto {
  @IsUUID()
  memberId!: string;

  @IsString()
  @MaxLength(64)
  sessionId!: string;
}
