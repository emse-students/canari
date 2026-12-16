import { IsDefined, IsOptional } from 'class-validator';

/** Body of `POST /canaquiz/quizzes/:id/games`. Rules live in the service (typed refusals). */
export class CreateGameDto {
  /** `projector`, `projector_phones` (default) or `phones`. */
  @IsOptional()
  mode?: string;

  /** Whether visitors with no account may join (default: members only). */
  @IsOptional()
  guestsAllowed?: boolean;

  /** Whether a member plays under a typed pseudonym (default: under the display name). */
  @IsOptional()
  pseudonyms?: boolean;
}

/** Body of `POST /canaquiz/games/:id/joins`: the host closes or reopens the lobby to new players. */
export class SetJoinsDto {
  @IsDefined()
  open: unknown;
}

/** Body of `POST /canaquiz/public/games/join`: a visitor with no account joins by code. */
export class GuestJoinDto {
  @IsDefined()
  code: string;

  @IsOptional()
  pseudonym?: string;

  /** The character the guest drew (seven catalogue indices); validated by the service. */
  @IsOptional()
  character?: unknown;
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

/** Body of `POST /canaquiz/games/:id/players/:playerId/name-hidden`. */
export class SetNameHiddenDto {
  /** True hides the pseudonym from every other client; false shows it again. */
  @IsDefined()
  hidden: unknown;
}

/** Body of `POST /canaquiz/games/:id/answers/hide-text`. */
export class HideTypedTextDto {
  @IsDefined()
  questionIndex: unknown;

  /** The exact spelling, as the host's list showed it. */
  @IsDefined()
  text: unknown;
}
