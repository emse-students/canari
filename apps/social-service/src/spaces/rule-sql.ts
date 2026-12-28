/**
 * Rule row `rule` (an `association_audiences` row: formation/campus, NULL =
 * any) reaches space row `space` - the SQL twin of `ruleReachesSpace` in `spaces.service.ts`.
 *
 * Its own module, importing nothing, because two places splice it: the readers
 * (`reader-spaces.ts`) and the BDE governance predicate (`bde.ts`), and `bde.ts` is imported by the
 * `Association` entity - so whatever it imports must not reach back into the entities.
 */
export function ruleReachesSpaceSql(rule: string, space: string): string {
  return `((${rule}.formation IS NULL OR ${rule}.formation = ${space}.formation)
    AND (${rule}.campus IS NULL OR ${rule}.campus = ${space}.campus))`;
}

/**
 * THE SPACES AN INSTITUTION TICKED (owner, 2026-11-10 for posts, migration 162; 2026-11-13 for
 * calendar events, migration 165): space row `space` is one that row `item` - a post or an
 * `association_calendar_events` row, both carrying `"reachSpaces"` - reaches through its OWN
 * association. The item carries no reach (`reachSpaces` NULL: every space of the association's
 * audience, as before), or the space is one of its ticked pairs. Containment (`@>`) as `users.cursus`
 * is read: a malformed value contains nothing, so the item then reaches nobody through its rules (it
 * fails closed). Always ANDed with the association's own rules reaching that same space, so the reach
 * never widens the audience and shrinks with it.
 */
export function institutionReachHoldsSpaceSql(item: string, space: string): string {
  return `(${item}."reachSpaces" IS NULL OR ${item}."reachSpaces" @> jsonb_build_array(
      jsonb_build_object('formation', ${space}.formation, 'campus', ${space}.campus)))`;
}
