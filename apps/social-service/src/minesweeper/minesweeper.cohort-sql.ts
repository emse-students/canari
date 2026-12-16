import { inReviewCohortSql, isInReviewCohort } from '../review-cohort';

/**
 * A SQL boolean on the player id `column`: the player stands on the same side of the review cohort's
 * boundary as `userId` (`review-cohort.ts`) - so a review account ranks among the cohort only, and a
 * member never sees a review account on the board. `true` with no cohort configured, or no user.
 */
export function sameSideAsSql(userId: string | undefined, column: string): string {
  const inCohort = inReviewCohortSql(column);
  if (inCohort === 'false' || userId === undefined) return 'true';
  return isInReviewCohort(userId) ? inCohort : `NOT ${inCohort}`;
}
