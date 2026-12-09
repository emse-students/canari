import { EntityManager, ILike, In, IsNull } from 'typeorm';
import { Group, GROUP_KIND_CONVERSATION } from '../entities/group.entity';
import { GroupMember } from '../entities/group-member.entity';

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
 * WHAT "LIVE" MEANS: a live 1:1 the caller created AND HOLDS A SEAT IN (`dm_group_members`). The
 * invariant is "a group the caller is seated in is a group the client lookup finds"
 * (`GET mls/users/:userId/groups` is seat-based): so a 409 always names a group the client can open.
 * A row the caller created but never seated (the app was killed between `createRemoteGroup` and
 * `registerMember`, the permanent zero-member rows of `createGroup`'s own header) is invisible to that
 * lookup, so counting it would lock the person out of ever messaging that peer again; it is ignored
 * here and the client deletes it when a 409 names one it cannot find. The price: a creation racing
 * another one INSIDE the window before the first is seated is not caught by the server; the client
 * single-flight closes that on one device, and the cross-device case stays a measured question.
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
  return { first: parts[0].toLowerCase(), second: parts[1].toLowerCase() };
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
    // The name match is case-insensitive, like the lock key, so a key spelled with other capitals
    // still meets the row (ids are canonical lower-case, the stored name is whatever the client sent).
    const candidates = await tx.getRepository(Group).find({
      where: [
        { name: ILike(escapeLike(`${key.first}::${key.second}`)), createdBy: caller },
        { name: ILike(escapeLike(`${key.second}::${key.first}`)), createdBy: caller },
      ].map((w) => ({
        ...w,
        isGroup: false,
        kind: GROUP_KIND_CONVERSATION,
        deletedAt: IsNull(),
      })),
      select: { id: true },
      order: { createdAt: 'ASC' },
    });
    // Only a group the caller is SEATED in counts: that is what the client lookup finds.
    const seated =
      candidates.length === 0
        ? []
        : await tx.getRepository(GroupMember).find({
            where: { groupId: In(candidates.map((g) => g.id)), userId: caller },
            select: { groupId: true },
          });
    const seatedIds = new Set(seated.map((m) => m.groupId));
    const live = candidates.find((g) => seatedIds.has(g.id));
    if (live) return { existingId: live.id };
    return { created: await write(tx) };
  });
}

/** Escapes the LIKE wildcards of an id so `ILike` is an exact, case-insensitive comparison. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
