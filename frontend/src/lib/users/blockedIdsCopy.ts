import { createLastAnswerCache } from '$lib/localCopies/lastAnswerCache';
import { listOwedWrites } from '$lib/utils/chat/owedWrites';
import { OWED_USER_BLOCK } from '$lib/users/blockKind';

/**
 * THE ACCOUNTS THIS READER HAS BLOCKED, as last read, sealed on the device (one slot, one key). A
 * saved copy of a screen that lists people (the directory) must not show someone the reader blocked,
 * so it is filtered with this list - plus the blocks still OWED, which the server does not know yet.
 */
const cache = createLastAnswerCache<string[]>({
  slot: 'copy:blocked-ids',
  max: 1,
  parse: (v) =>
    Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null,
});
const KEY = 'ids';

/** Keeps the blocks the server just answered. */
export function rememberBlockedIds(ids: string[]): void {
  void cache.remember(KEY, ids);
}

/**
 * Who a saved copy must hide from `readerId`: the last known blocks, minus the unblocks still owed,
 * plus the blocks still owed. Never rejects: no stored list means only the owed blocks.
 */
export async function hiddenFromCopies(readerId: string): Promise<Set<string>> {
  const known = (await cache.recall(KEY)) ?? [];
  const hidden = new Set(known);
  for (const e of listOwedWrites(readerId)) {
    if (e.kind !== OWED_USER_BLOCK) continue;
    const p = e.payload as { userId: string; blocked: boolean };
    if (p.blocked) hidden.add(p.userId);
    else hidden.delete(p.userId);
  }
  return hidden;
}
