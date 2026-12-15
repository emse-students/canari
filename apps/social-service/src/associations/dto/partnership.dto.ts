import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import type { PartnershipClaimMode } from '../entities/partnership-card.entity';

const CLAIM_MODES: PartnershipClaimMode[] = ['code_pool', 'shared_code', 'text'];

/**
 * DTO for creating a partnership card. `sharedCode`/`staticText` are validated only when
 * `claimMode` requires them; `PartnershipsService.assertModeShape` additionally rejects the
 * field belonging to a DIFFERENT mode being set, which `@ValidateIf` alone can't express.
 * Deliberately has no `codes` field - codes are added via a separate bulk-add endpoint once the
 * card exists.
 */
export class CreatePartnershipCardDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  /**
   * Markdown, rendered by `ProfileBioMarkdown` on the card. Capped at the same 2000 the association
   * description uses: this was the one field of the form with NO length while `title` had 200 and
   * `link` 500, and it reaches a `text` column, so nothing downstream would have stopped it either.
   */
  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string;

  @IsUrl()
  @IsOptional()
  @MaxLength(500)
  link?: string;

  @IsIn(CLAIM_MODES)
  claimMode: PartnershipClaimMode;

  @ValidateIf((o) => o.claimMode === 'shared_code')
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  sharedCode?: string;

  @ValidateIf((o) => o.claimMode === 'text')
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  staticText?: string;

  /** Reserved to holders of the association's active cotisation tag. */
  @IsBoolean()
  @IsOptional()
  membersOnly?: boolean;

  /**
   * Short decorative label shown as a pill on the card (e.g. "Nouveau", "Offre limitee").
   *
   * IT IS ACCEPTED HERE BECAUSE THE UPDATE DTO ACCEPTS IT, and a field that can only be set on the
   * SECOND save is a field the create form cannot show - which is what made the manage screen two
   * different shapes for one object. Nothing about a badge needs the card to exist first.
   */
  @IsString()
  @IsOptional()
  @MaxLength(30)
  badgeText?: string;
}

/**
 * DTO for partial updates to a partnership card. `claimMode` is intentionally absent: changing
 * mode after creation is disallowed (delete and recreate instead) since existing claims would
 * otherwise need to be migrated.
 */
export class UpdatePartnershipCardDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @IsOptional()
  title?: string;

  /**
   * Markdown, rendered by `ProfileBioMarkdown` on the card. Capped at the same 2000 the association
   * description uses: this was the one field of the form with NO length while `title` had 200 and
   * `link` 500, and it reaches a `text` column, so nothing downstream would have stopped it either.
   */
  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string;

  @IsUrl()
  @IsOptional()
  @MaxLength(500)
  link?: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  sharedCode?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  staticText?: string;

  @IsBoolean()
  @IsOptional()
  membersOnly?: boolean;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  /** Short decorative label shown as a pill on the card (e.g. "Nouveau", "Offre limitée"). Pass null to clear it. */
  @IsString()
  @IsOptional()
  @MaxLength(30)
  badgeText?: string | null;
}

/**
 * Most codes one bulk add may carry (one leaf each; the WAF ceiling is 1000 per body). Pinned to
 * `libs/contracts/partnership-codes.json` by `partnership-codes-contract.spec.ts`.
 */
export const PARTNERSHIP_CODES_MAX = 500;

/** DTO for bulk-adding codes to a `code_pool` card. Already-stored codes are silently skipped. */
export class AddPartnershipCodesDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(PARTNERSHIP_CODES_MAX)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  codes: string[];
}
