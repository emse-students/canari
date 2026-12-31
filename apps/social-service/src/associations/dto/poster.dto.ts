import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/**
 * Payload for creating a poster project. `layout` defaults to an empty document.
 *
 * `spaceId` names the space the map is drawn for (owner, 2026-11-08) and is required: a map belongs
 * to one space from its creation, and the caller must manage that space (`poster-scope.ts`).
 */
export class CreatePosterProjectDto {
  @IsString()
  @MaxLength(120)
  name: string;

  @IsUUID()
  spaceId: string;

  // No `layout`: no client sends one at creation (the editor saves its first layout through the
  // update, which keeps only current members in a bureau), and a create that stored one would be a
  // second, unfiltered door for an account id. The global pipe's `whitelist` strips it if sent.
}

/**
 * Partial update of a poster project: rename, replace the layout, or ATTACH a map that has no space
 * (a map left unattached by migration 147). An attached map never changes space.
 */
export class UpdatePosterProjectDto {
  @IsString()
  @MaxLength(120)
  @IsOptional()
  name?: string;

  @IsObject()
  @IsOptional()
  layout?: Record<string, unknown>;

  /**
   * The layout as JSON TEXT, sent by builds since 1.10.1 in place of `layout`: the edge WAF in front
   * of the service refuses a JSON body of more than 1000 leaves, and a drawn map has thousands. The
   * controller parses it into `layout` before anything reads it; text that is not a JSON object is a 400.
   */
  @IsString()
  @MaxLength(2_000_000)
  @IsOptional()
  layoutText?: string;

  @IsUUID()
  @IsOptional()
  spaceId?: string;
}

/** A zone's label, on creation or rename. */
export class PosterZoneDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  label: string;
}

/** The map's zones, top to bottom: every zone of the map, each exactly once. */
export class ReorderPosterZonesDto {
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  orderedIds: string[];
}

/** One association's switch and zone on a map; an absent field is left as it is. */
export class PosterEntryDto {
  @IsUUID()
  associationId: string;

  @IsBoolean()
  @IsOptional()
  enabled?: boolean;

  /** A zone of this map, or null to unzone. */
  @IsOptional()
  @IsUUID()
  zoneId?: string | null;
}

/**
 * The most entries one write carries: each is three JSON leaves, and the edge WAF refuses a body of
 * more than 1000 ([request-body-ceiling](docs/wiki/infrastructure/request-body-ceiling.md)), so 333
 * entries is the largest body that always passes. Since 1.11.0 the client sends a longer list in chunks
 * (`chunkForLeafBudget`, 330 entries a chunk), each an idempotent write.
 */
export const POSTER_ENTRIES_MAX = 333;

/** Several switches at once - one toggle, or "mark every new association as seen". */
export class SetPosterEntriesDto {
  @IsArray()
  @ArrayMaxSize(POSTER_ENTRIES_MAX)
  @ValidateNested({ each: true })
  @Type(() => PosterEntryDto)
  entries: PosterEntryDto[];
}

/**
 * `POST poster/:id/publish`: the published map and the fingerprint of the layout it was built from.
 * Both are declared only so the global pipe's `whitelist` keeps them and the WAF guard
 * (`request-body-leaves.spec.ts`) sees a class instead of an untyped body; neither is judged here,
 * because each has a typed refusal in `PosterService.readPublishBody` and the document is
 * re-validated field by field by `sanitizePublishedCarte` before anything is stored or served.
 *
 * `carte` is JSON TEXT from builds since 1.10.1 (ONE leaf however large the map is) and the object
 * itself from older builds, whose body the edge WAF refuses above 1000 leaves, so it cannot be
 * bounded by an array cap: its size is bounded by the 15 MB body parser, and a text is parsed once.
 */
export class PublishCarteBodyDto {
  @IsOptional()
  carte?: unknown;

  @IsOptional()
  fingerprint?: unknown;
}
