import { m } from '$lib/paraglide/messages';
import { gridCampusLabel, gridFormationLabel } from '$lib/grid/campusGrid.svelte';

// The campuses and the formations are DATA, edited in the platform settings (WP-D1b, owner 2026-12-24):
// the reactive lists live in the grid store and are re-exported here, where the profile code reads them.
export { CAMPUSES, FORMATIONS } from '$lib/grid/campusGrid.svelte';
/** The posts a person may hold, cumulative with a cursus. Mirrors `core-service` `POSTS`. */
export const POSTS = ['EMSE', 'ME', 'ALUMNI'] as const;

/** A campus slug, as the grid names it. */
export type Campus = string;
export type Post = (typeof POSTS)[number];

/**
 * The posts that make a person STAFF (owner, 2026-11-24): `EMSE` or `ME`, never `ALUMNI` alone, and
 * independent of a cursus - a person may be a student and staff at once. Mirrors social-service
 * `STAFF_POSTS`, which decides every audience; this copy only shapes what the client offers.
 */
const STAFF_POSTS: readonly Post[] = ['EMSE', 'ME'];

/** Whether `posts` holds a staff post ({@link STAFF_POSTS}). Absent or empty is not staff. */
export function holdsStaffPost(posts: readonly Post[] | null | undefined): boolean {
  return (posts ?? []).some((p) => STAFF_POSTS.includes(p));
}

/**
 * One line of a person's schooling: a formation, the year they entered it and the campus it is followed
 * on (D6 amended 2026-12-24: a person may hold several couples, on different campuses). `campus` is
 * absent only on an entry stored before migration core-053.
 */
export interface CursusEntry {
  formation: string;
  promo: number;
  campus?: string;
}

/** The name of a campus, as the platform admin set it. */
export function campusLabel(campus: Campus): string {
  return gridCampusLabel(campus);
}

/** The localized name of a post. */
export function postLabel(post: Post): string {
  switch (post) {
    case 'EMSE':
      return m.profile_post_emse();
    case 'ME':
      return m.profile_post_me();
    case 'ALUMNI':
      return m.profile_post_alumni();
  }
}

/** A formation slug, as the grid names it. */
export type Formation = string;

/** The name of a formation, as the platform admin set it. */
export function formationLabel(formation: Formation): string {
  return gridFormationLabel(formation);
}
