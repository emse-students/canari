import { IsDefined, IsOptional, IsUUID } from 'class-validator';

/**
 * Body of `POST /canaquiz/quizzes` and `PUT /canaquiz/quizzes/:id`.
 *
 * Every field is only DECLARED here (the global pipe strips what is not): their rules - lengths,
 * kinds, counts - live in `canaquiz-question.ts` and `canaquiz.service.ts`, which refuse with a
 * typed `code` + `reason` the client words, never a validator's English sentence.
 */
export class SaveQuizDto {
  @IsDefined()
  title: unknown;

  @IsOptional()
  description?: unknown;

  /** Seconds a question gives when it names none; absent: the default of the contract. */
  @IsOptional()
  defaultTimeLimitSec?: unknown;

  /** The questions in play order. */
  @IsDefined()
  questions: unknown;

  /** Creating only: the association this quiz belongs to; absent: a personal quiz. */
  @IsOptional()
  @IsUUID()
  associationId?: string;

  /** Editing only: the revision the editor was made on (`CANAQUIZ_REVISION_CONFLICT` when stale). */
  @IsOptional()
  revision?: unknown;
}
