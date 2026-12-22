import { describe, it, expect } from 'vitest';
import { noteRosterIdentity, peekRosterIdentity } from './rosterIdentity';

describe('rosterIdentity', () => {
  it('keeps the earliest cursus entry, as the server search does', () => {
    noteRosterIdentity('AB12', {
      promo: 2030,
      formation: 'X',
      cursus: [
        { formation: 'ISMIN', promo: 2022 },
        { formation: 'ICM', promo: 2019 },
      ],
    });
    expect(peekRosterIdentity('ab12')).toEqual({ promo: 2019, formation: 'ICM', merging: false });
  });

  it('falls back to the legacy columns and carries the merging flag', () => {
    noteRosterIdentity('cd34', { promo: 2020, formation: 'ICM', merging: true });
    expect(peekRosterIdentity('cd34')).toEqual({ promo: 2020, formation: 'ICM', merging: true });
  });

  it('knows nothing of a profile never read', () => {
    expect(peekRosterIdentity('zz99')).toBeNull();
  });
});
