import { IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

/** `PUT /timetable/settings`. */
export class SetTimetableEnabledDto {
  @IsBoolean()
  enabled: boolean;
}

/**
 * `POST /timetable/links`. The shape (name length, colour, link) is judged by the service, which
 * answers a coded 400 the client renders; these bounds exist so no body is unbounded.
 */
export class AddTimetableLinkDto {
  @IsString()
  @MaxLength(200)
  name: string;

  @IsString()
  @MaxLength(2100)
  url: string;

  @IsString()
  @MaxLength(16)
  color: string;
}

/** `PATCH /timetable/links/:id`. */
export class UpdateTimetableLinkDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  color?: string;

  @IsOptional()
  @IsBoolean()
  hidden?: boolean;
}

/** `POST /timetable/links/test`: a saved link by id, or a pasted one. */
export class TestTimetableLinkDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2100)
  url?: string;
}
