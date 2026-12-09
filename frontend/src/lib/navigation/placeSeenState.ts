/**
 * The pure half of the tab badge's "seen" state (owner, 2026-12-08): what a tab shows once the
 * reader has LOOKED at it while items stay unread on purpose.
 *
 * The state needs no server and no clock. Per tab the device keeps ONE number, the BASELINE: the
 * unread total the reader last accounted for. It is raised to the total while the tab is on screen
 * (looking at it accounts for everything listed there) and only ever lowered while away (reading an
 * item accounts for it). What exceeds the baseline therefore arrived after the last look, whatever
 * the reader read in between: 5 unread seen, 2 read (baseline 3), 1 arrives (total 4) -> 1 new.
 */

/** What a tab's dot says: nothing, "looked at, still unread" (yellow), or "new since" (red + count). */
export type PlaceBadge =
  | { kind: 'none'; count: 0 }
  | { kind: 'seen'; count: number }
  | { kind: 'new'; count: number };

export const NO_BADGE: PlaceBadge = { kind: 'none', count: 0 };

/**
 * The baseline after one observation of the tab's unread `total`.
 *
 * `known` is false while the total is not the real one yet (a cold start has no rows, a mailbox is
 * not opened): such an observation changes nothing, because an empty list that is merely not loaded
 * must not wipe what the reader had seen. `previous` null means the tab was never visited.
 */
export function advanceBaseline(
  previous: number | null,
  total: number,
  isActive: boolean,
  known: boolean
): number | null {
  if (!known) return previous;
  if (isActive) return total;
  if (previous === null) return null;
  return Math.min(previous, total);
}

/** The badge for an unread `total` against the tab's `baseline` (null: never visited). */
export function badgeFor(total: number, baseline: number | null): PlaceBadge {
  if (total <= 0) return NO_BADGE;
  if (baseline === null) return { kind: 'new', count: total };
  const fresh = total - baseline;
  return fresh > 0 ? { kind: 'new', count: fresh } : { kind: 'seen', count: total };
}
