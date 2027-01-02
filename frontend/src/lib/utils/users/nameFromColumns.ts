/**
 * The name the three name columns of a row carry, or `''` when they carry none - the precedence of
 * `formatProfileDisplayName` (`displayName.ts`, which states why) WITHOUT its unknown-user label,
 * for a caller that holds a row (a post, a comment) and must say "nothing here" rather than claim
 * the person is unknown. A leaf module: a component that draws a row needs no name cache for it.
 */
export function nameFromColumns(profile: {
  firstName?: string | null;
  lastName?: string | null;
  displayName?: string | null;
}): string {
  const first = profile.firstName?.trim();
  const last = profile.lastName?.trim();

  if (first && last) {
    return `${first} ${last}`;
  }
  if (first) {
    return first;
  }
  if (last) {
    return last;
  }

  return profile.displayName?.trim() ?? '';
}
