import type { ListedSpace } from '$lib/bookings/api';

/** One section of the spaces list: the entity that owns the spaces, and its spaces by name. */
export interface SpaceGroup {
  /** Stable key: the association id (or its name when there is no id), or `personal` for spaces with no owning entity. */
  key: string;
  /** The entity's name, or null for the personal section (the caller words it). */
  name: string | null;
  spaces: ListedSpace[];
}

/** Case and accent folding, so "ete" finds "Été" as the sort already treats them alike. */
const fold = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase().trim();

const collator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });

/**
 * Groups listed spaces BY OWNING ENTITY (owner, 2026-12-08): sections sorted by entity name, the
 * personal section (no association) last, spaces sorted by name inside. A non-empty `query` keeps
 * the spaces whose name or entity matches and DROPS the sections left empty.
 */
export function groupSpaces(spaces: ListedSpace[], query = ''): SpaceGroup[] {
  const q = fold(query);
  const byKey = new Map<string, SpaceGroup>();
  for (const s of spaces) {
    if (q && !fold(`${s.name} ${s.associationName ?? ''}`).includes(q)) continue;
    // No name means no section of its own: it joins the personal one, whatever its id.
    const key = s.associationName ? (s.associationId ?? `name:${s.associationName}`) : 'personal';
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
