import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsOptional, IsString, ValidateNested } from 'class-validator';
import { MAX_REACH_SPACES } from './institution-reach';

/**
 * One ticked space of a request's reach. Both fields are optional HERE on purpose: a pair missing
 * one is the typed `institution_reach_invalid` of `parseInstitutionReach`, decided where the
 * reach is judged, not a generic 400 from the validation pipe. What the pipe adds is the
 * TYPE (a string), so the body's worst case is countable: a wrong TYPE is a generic 400
 * (`institution-reach.pipe.spec.ts`), a missing field is still the typed refusal.
 */
export class InstitutionReachSpaceDto {
  @IsOptional()
  @IsString()
  formation?: string;

  @IsOptional()
  @IsString()
  campus?: string;
}

/**
 * The reach an institution's post or calendar event carries, as a request body declares it
 * (`{ spaces: [{formation, campus}], public }`). A declared shape instead of `Record<string,
 * unknown>` so the WAF body guard (`request-body-leaves.spec.ts`) can measure it: at most
 * {@link MAX_REACH_SPACES} spaces of two leaves, one public, 129 leaves in all. Who may choose
 * which spaces, and every typed refusal, stay in `resolveInstitutionReachWrite`.
 */
export class InstitutionReachDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_REACH_SPACES)
  @ValidateNested({ each: true })
  @Type(() => InstitutionReachSpaceDto)
  spaces?: InstitutionReachSpaceDto[];

  @IsOptional()
  @IsString()
  public?: string;
}
