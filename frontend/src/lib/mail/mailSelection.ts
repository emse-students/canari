/**
 * The ids from `fromId` to `toId` in `listed` (the list's order), both included, whichever comes
 * first - what a Shift+click selects. Empty when either is not listed (the anchor left the list: the
 * click is then a plain toggle, the caller's choice, never a guess at a range).
 */
export function rangeBetween(listed: readonly string[], fromId: string, toId: string): string[] {
  const from = listed.indexOf(fromId);
  const to = listed.indexOf(toId);
  if (from < 0 || to < 0) return [];
  return listed.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/**
 * The conversation `step` rows from `openId` in `listed` (J is +1, K is -1), clamped to the ends;
 * the first one when none is open. `null` when the list is empty.
 */
export function neighbourId(
  listed: readonly string[],
  openId: string | null,
  step: 1 | -1
): string | null {
  if (listed.length === 0) return null;
  const at = openId === null ? -1 : listed.indexOf(openId);
  if (at < 0) return listed[0];
  return listed[Math.min(listed.length - 1, Math.max(0, at + step))];
}
