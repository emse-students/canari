import type { ProfileSnapshot } from './miconnect-profile';

/** At most this many ids are resolved to names by one request (`UsersService.personNames`). */
export const PEOPLE_NAMES_MAX = 100;

/** The fields a profile edit can move, in the order the history names them. */
const FIELDS = ['firstName', 'lastName', 'campus', 'cursus', 'posts'] as const;

/** One of {@link FIELDS}. */
export type ProfileField = (typeof FIELDS)[number];

/** One history row as the route serves it: what changed, never the values. */
export interface ProfileChangeRow {
  id: string;
  actorId: string;
  requestId: string | null;
  fields: ProfileField[];
  at: string;
}

/** One page, newest first, and the cursor of the next one (`null` on the last). */
export interface ProfileChangePage {
  rows: ProfileChangeRow[];
  next: string | null;
}

/**
 * The fields an edit changed. With no earlier profile (`before` null) every field of the written one
 * counts: the edit CREATED the profile. Compared as JSON, which is how both snapshots are stored.
 */
export function changedProfileFields(
  before: ProfileSnapshot | null,
  after: ProfileSnapshot
): ProfileField[] {
  return FIELDS.filter(
    (field) => before === null || JSON.stringify(before[field]) !== JSON.stringify(after[field])
  );
}
