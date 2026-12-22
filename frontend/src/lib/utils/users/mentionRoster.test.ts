import { describe, it, expect } from 'vitest';
import { buildMentionRoster, suggestFromRoster } from './mentionRoster';
import { distinguishHomonyms } from './distinguishHomonyms';
import type { RosterIdentity } from './rosterIdentity';

describe('buildMentionRoster', () => {
  it('stamps each member with their latest non-system message, matching ids case-insensitively', () => {
    const roster = buildMentionRoster(
      ['Alice', 'bob', 'carl'],
      [
        { senderId: 'alice', timestamp: new Date(1000), isSystem: false },
        { senderId: 'ALICE', timestamp: new Date(5000), isSystem: false },
        { senderId: 'bob', timestamp: new Date(9000), isSystem: true },
      ]
    );
    expect(roster).toEqual([
      { id: 'Alice', lastSpokeAt: 5000 },
      { id: 'bob', lastSpokeAt: undefined },
      { id: 'carl', lastSpokeAt: undefined },
    ]);
  });
});

describe('suggestFromRoster', () => {
  it('leaves out a member whose name is unknown and de-duplicates ids', () => {
    const rows = suggestFromRoster(
      [{ id: 'a', displayName: 'Ana' }, { id: 'A', displayName: 'Ana' }, { id: 'b' }],
      '',
      { excludeIds: [], resolveName: () => null }
    );
    expect(rows).toEqual([{ id: 'a', displayName: 'Ana' }]);
  });
});

describe('suggestFromRoster identity', () => {
  const roster = [
    { id: 'a', displayName: 'Camille Durand' },
    { id: 'b', displayName: 'Camille Durand' },
    { id: 'dup', displayName: 'Camille Durand' },
  ];
  const identities: Record<string, RosterIdentity> = {
    a: { promo: 2018, formation: 'ICM', merging: false },
    b: { promo: 2021, formation: 'ICM', merging: false },
    dup: { promo: 2021, formation: 'ICM', merging: true },
  };

  it('carries each member promo and formation, so two homonyms read apart', () => {
    const rows = suggestFromRoster(roster, 'camille', {
      excludeIds: [],
      resolveName: () => null,
      resolveIdentity: (id) => identities[id] ?? null,
    });
    expect(rows.map((r) => [r.id, r.promo])).toEqual([
      ['a', 2018],
      ['b', 2021],
    ]);
    const details = distinguishHomonyms(rows);
    expect(details.get('a')).not.toBe(details.get('b'));
  });

  it('never offers an account mid Alumni merge', () => {
    const rows = suggestFromRoster(roster, 'camille', {
      excludeIds: [],
      resolveName: () => null,
      resolveIdentity: (id) => identities[id] ?? null,
    });
    expect(rows.map((r) => r.id)).not.toContain('dup');
  });

  it('keeps the plain row for a member whose profile was never read', () => {
    const rows = suggestFromRoster([{ id: 'x', displayName: 'Ana' }], '', {
      excludeIds: [],
      resolveName: () => null,
      resolveIdentity: () => null,
    });
    expect(rows).toEqual([{ id: 'x', displayName: 'Ana' }]);
  });
});
