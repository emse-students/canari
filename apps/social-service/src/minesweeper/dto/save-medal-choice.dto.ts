import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength } from 'class-validator';
import { STRIP_SIZE } from '../minesweeper.medals';

/**
 * The player's choice of medals: the five of the profile strip (`null` or absent = the default, the five rarest they
 * hold) and the ones hidden from the other members. The ids must be held, which the service checks.
 */
export class SaveMedalChoiceDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(STRIP_SIZE)
  @IsString({ each: true })
  @MaxLength(32, { each: true })
  strip?: string[] | null;

  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(32, { each: true })
  masked!: string[];
}
