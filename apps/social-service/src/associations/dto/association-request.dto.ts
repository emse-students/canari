import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ASSOCIATION_IMAGE_URL_MAX_LENGTH } from '../association-image-url';

/**
 * `POST associations/requests`: a student asks for an association or a list. The kind is a plain
 * string here and judged by the service (an institution is a typed refusal, not a generic 400), the
 * logo goes through the same allowlist as `POST /associations`, and the BDE may be left out when
 * exactly one governs the requester.
 */
export class FileAssociationRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsString()
  @MaxLength(16)
  type!: string;

  @IsOptional()
  @IsString()
  @MaxLength(ASSOCIATION_IMAGE_URL_MAX_LENGTH)
  logoUrl?: string;

  @IsOptional()
  @IsUUID()
  bdeId?: string;
}

/** `POST associations/requests/:id/refuse`: the reason is optional and bounded. */
export class RefuseAssociationRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
