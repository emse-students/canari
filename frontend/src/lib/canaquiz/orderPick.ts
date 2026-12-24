/**
 * The phone's way of answering an ordering: tap the items one after the other, first rank first. Pure,
 * so the rules (a position is taken once, the answer is complete at the last one) are tested without a
 * screen. A position is an index in the list the server SHOWED (`question.items`).
 */

/** The picks after a tap on `position`: a position already picked, or out of range, changes nothing. */
export function pickPosition(picked: readonly number[], position: number, total: number): number[] {
  if (!Number.isInteger(position) || position < 0 || position >= total) return [...picked];
  if (picked.includes(position) || picked.length >= total) return [...picked];
  return [...picked, position];
}

/** The picks without the last one (nothing to undo: unchanged). */
export function undoPick(picked: readonly number[]): number[] {
  return picked.slice(0, -1);
}

/** Every position is placed: the answer can be sent. */
export function isComplete(picked: readonly number[], total: number): boolean {
  return total > 0 && picked.length === total;
}
