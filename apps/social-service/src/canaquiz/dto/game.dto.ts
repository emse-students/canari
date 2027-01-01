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

  /**
   * A brainstorm question only: the step (`collect`, `group`, `vote`) the screen showed. Optional so an
   * older client keeps working (it then guards on `from` alone); when sent, a step that moved on is a
   * refused tap, never a skipped step.
   */
  @IsOptional()
  phase?: string;
}

/** Body of `POST /canaquiz/games/:id/players/:playerId/name-hidden`. */
export class SetNameHiddenDto {
  /** True hides the pseudonym from every other client; false shows it again. */
  @IsDefined()
  hidden: unknown;
}

/** Body of `POST /canaquiz/games/:id/ideas/:ideaId` (the host's group step). */
export class EditIdeaDto {
  /** The group to move the idea to (an existing group id), or null for a group of its own. */
  @IsOptional()
  groupId?: unknown;

  /** True hides the idea from the vote and the results; false shows it again. */
  @IsOptional()
  hidden?: unknown;
}

/** Body of `POST /canaquiz/games/:id/answers/hide-text`. */
export class HideTypedTextDto {
  @IsDefined()
  questionIndex: unknown;

  /** The exact spelling, as the host's list showed it. */
  @IsDefined()
  text: unknown;
}
