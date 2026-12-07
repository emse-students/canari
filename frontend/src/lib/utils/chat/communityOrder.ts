/**
 * The order of the community rail follows the ACCOUNT: the server keeps it per member
 * (`channel_members.sortOrder`) and every listing answers in it. These are the pure rules that
 * apply that answer to what a device already draws, kept out of the composable so each is tested
 * without a DOM. See `docs/wiki/frontend/community-rail-order.md`.
 */
import { orderByIds } from './channelOrder';

/**
 * The list drawn after a listing answered in `serverOrderSlugs` order.
 *
 * - A community the answer names goes where the answer puts it.
 * - A community the answer does not name (drawn from a live event after the question went out) keeps
 *   its relative place AFTER the named ones: the end, the same place a join takes server side.
 * - A slug naming nothing on screen is ignored.
 *
 * Returns `current` itself when nothing moves, so a caller assigns (and re-renders) only on change.
 */
export function adoptServerOrder<T extends { id: string }>(
  current: readonly T[],
  serverOrderSlugs: readonly string[]
): readonly T[] {
  const next = orderByIds(current, serverOrderSlugs);
  const same = next.length === current.length && next.every((item, i) => item === current[i]);
  return same ? current : next;
}
