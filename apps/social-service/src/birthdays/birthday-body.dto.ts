import { IsOptional } from 'class-validator';

/** `{ month, day, visibility }`: one's own birthday; the service keeps its typed refusals. */
export class BirthdayBodyDto {
  @IsOptional()
  month?: unknown;

  @IsOptional()
  day?: unknown;

  @IsOptional()
  visibility?: unknown;
}
