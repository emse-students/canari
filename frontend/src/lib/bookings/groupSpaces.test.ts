import { describe, it, expect } from 'vitest';
import type { ListedSpace } from '$lib/bookings/api';
import { groupSpaces } from './groupSpaces';

const sp = (id: string, name: string, assoc: string | null) =>
  ({
    id,
    name,
    associationId: assoc ? `id-${assoc}` : null,
    associationName: assoc,
    resourceCount: 1,
  }) as unknown as ListedSpace;

const list = [
  sp('1', 'Salle de piano', 'BDA'),
  sp('2', 'Terrain de Tennis', 'BDS'),
  sp('3', 'Salle Cine', "Mines'ramax"),
  sp('4', 'Salle de musique', 'BDA'),
  sp('5', 'Salle de Squash', 'BDS'),
  sp('6', 'Mon espace', null),
];

describe('groupSpaces', () => {
  it('makes one section per entity, sorted by name, personal last', () => {
    expect(groupSpaces(list).map((g) => g.name)).toEqual(['BDA', 'BDS', "Mines'ramax", null]);
  });

  it('sorts the spaces by name inside a section', () => {
    expect(groupSpaces(list)[0].spaces.map((s) => s.name)).toEqual([
      'Salle de musique',
      'Salle de piano',
    ]);
  });

  it('filters across sections and hides the emptied ones', () => {
    const g = groupSpaces(list, 'squash');
    expect(g.map((x) => x.name)).toEqual(['BDS']);
    expect(g[0].spaces.map((s) => s.id)).toEqual(['5']);
  });

  it('matches on the entity name too, and returns nothing for no match', () => {
    expect(groupSpaces(list, 'bda')[0].spaces).toHaveLength(2);
    expect(groupSpaces(list, 'zzz')).toEqual([]);
  });
});
