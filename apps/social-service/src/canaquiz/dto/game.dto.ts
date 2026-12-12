import { IsDefined, IsOptional } from 'class-validator';

/** Body of `POST /canaquiz/quizzes/:id/games`. Rules live in the service (typed refusals). */
export class CreateGameDto {
  /** `projector`, `projector_phones` (default) or `phones`. */
  @IsOptional()
  mode?: string;
}

/** Body of `POST /canaquiz/games/join`. */
export class JoinGameDto {
  @IsDefined()
  code: string;

  /** The name shown in the ranking; the member's own choice of the day. */
  @IsOptional()
  pseudonym?: string;
}

/** Body of `POST /canaquiz/games/:id/answer`. */
export class AnswerDto {
  @IsDefined()
  questionIndex: unknown;

  /** The kind's own shape: `{choices}`, `{value}` or `{text}`. */
  @IsDefined()
  answer: unknown;
}

/** Body of `POST /canaquiz/games/:id/next`. */
export class NextDto {
  /** The state the host's screen showed when it clicked: required, the guard against a late click. */
  @IsDefined()
  from: string;
}
