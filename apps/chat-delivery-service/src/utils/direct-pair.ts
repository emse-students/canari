import { EntityManager, IsNull } from 'typeorm';
import { Group, GROUP_KIND_CONVERSATION } from '../entities/group.entity';

/**
 * ONE LIVE DIRECT CONVERSATION PER (CREATOR, PEER), DECIDED UNDER A LOCK KEYED BY THE PAIR.
 *
 * A 1:1's `name` is the canonical `creator::peer` key (`sealed-group-name.ts`). Two creations for
 * the same person racing each other (a phone resumed mid-creation replayed the open - 2026-12-09)
 * used to mint two live groups, each fully built, and the user then saw two threads with one person.
 *
 * WHY A LOCK AND NOT A UNIQUE INDEX. Production already holds duplicate pairs written before this
 * rule; `CREATE UNIQUE INDEX` over them fails, and deleting one of two conversations is not ours to
 * decide. A transaction-scoped advisory lock keyed by the UNORDERED pair serialises the "is one live"
 * read and the insert, so the second creation reads the first's committed row. Existing duplicates
 * stay untouched and simply stop multiplying.
 *
 * SCOPE: groups the caller created. A peer-created group is not offered to the caller (the caller
 * holds no seat in it, so handing it back would be a 403 at the next step); the cross-creator race
 * is closed on the client, where a person is looked up by membership before any creation.
 */

/** The two ids of a `a::b` DM key, lower-cased; `null` for any other name. */
export function parseDirectKey(name: unknown): { first: string; second: string } | null {
  if (typeof name !== 'string') return null;
  const parts = name.split('::');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { first: parts[0], second: parts[1] };
}

/** The lock key of an unordered pair: the same string whichever side asks. */
export function directPairLockKey(a: string, b: string): string {
  return [a.toLowerCase(), b.toLowerCase()].sort().join('::');
}

/**
 * Creates the DM row, or answers the live one the caller already created with that peer. `write`
 * runs inside the same transaction as the check, holding the pair's lock.
 */
export async function insertDirectGroupOnce(
  manager: EntityManager,
  caller: string,
  key: { first: string; second: string },
  write: (tx: EntityManager) => Promise<Group>
): Promise<{ created: Group } | { existingId: string }> {
  return manager.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `dm-pair:${directPairLockKey(key.first, key.second)}`,
    ]);
    const live = await tx.getRepository(Group).findOne({
      where: [
        { name: `${key.first}::${key.second}`, createdBy: caller },
        { name: `${key.second}::${key.first}`, createdBy: caller },
      ].map((w) => ({
        ...w,
        isGroup: false,
        kind: GROUP_KIND_CONVERSATION,
        deletedAt: IsNull(),
      })),
      select: { id: true },
      order: { createdAt: 'ASC' },
    });
    if (live) return { existingId: live.id };
    return { created: await write(tx) };
  });
}
