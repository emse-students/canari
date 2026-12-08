import type { ListedSpace } from '$lib/bookings/api';
import { Log } from '$lib/utils/Log';

/** One section of the spaces list: the entity that owns the spaces, and its spaces by name. */
export interface SpaceGroup {
  /** Stable key: the association id, or `personal` for spaces with no owning entity. */
  key: string;
  /** The entity's name, or null for the personal section (the caller words it). */
  name: string | null;
  spaces: ListedSpace[];
}

const collator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });

/**
 * Groups listed spaces BY OWNING ENTITY (owner, 2026-12-08): sections sorted by entity name, the
 * personal section (no association) last, spaces sorted by name inside. A non-empty `query` keeps
 * the spaces whose name or entity matches and DROPS the sections left empty.
 */
export function groupSpaces(spaces: ListedSpace[], query = ''): SpaceGroup[] {
  const q = query.trim().toLocaleLowerCase();
  Log.d('BOOKINGS', `groupSpaces: ${spaces.length} spaces, query length ${q.length}`);
  const byKey = new Map<string, SpaceGroup>();
  for (const s of spaces) {
    if (q && !`${s.name} ${s.associationName ?? ''}`.toLocaleLowerCase().includes(q)) continue;
    const key = s.associationId ?? (s.associationName ? `name:${s.associationName}` : 'personal');
    let group = byKey.get(key);
    if (!group) {
      group = { key, name: s.associationName ?? null, spaces: [] };
      byKey.set(key, group);
    }
    group.spaces.push(s);
  }
  const groups = [...byKey.values()];
  for (const g of groups) g.spaces.sort((a, b) => collator.compare(a.name, b.name));
  groups.sort((a, b) => {
    if (a.name === null) return b.name === null ? 0 : 1;
    if (b.name === null) return -1;
    return collator.compare(a.name, b.name);
  });
  return groups;
}
