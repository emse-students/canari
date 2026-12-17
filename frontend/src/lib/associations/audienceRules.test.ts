import { describe, expect, it } from 'vitest';
import {
  ALL_CELLS,
  campusCells,
  cellOf,
  coverage,
  inheritedRules,
  offersCampus,
  offersEveryone,
  reachChoiceToRules,
  reachedCells,
  toggleGroup,
  toRules,
} from './audienceRules';

describe('audience rules as pairs', () => {
  it('reads null as any', () => {
    expect(reachedCells([{ formation: null, campus: null }]).size).toBe(ALL_CELLS.length);
    expect(reachedCells([{ formation: null, campus: 'gardanne' }])).toEqual(
      new Set(campusCells('gardanne'))
    );
    expect(reachedCells([{ formation: 'ICM', campus: 'saint-etienne' }])).toEqual(
      new Set([cellOf('ICM', 'saint-etienne')])
    );
  });

  it('writes the smallest equivalent rule set', () => {
    expect(toRules(new Set(ALL_CELLS))).toEqual([{ formation: null, campus: null }]);
    expect(toRules(new Set(campusCells('saint-etienne')))).toEqual([
      { formation: null, campus: 'saint-etienne' },
    ]);
    expect(toRules(new Set([cellOf('ICM', 'gardanne'), cellOf('FISA', 'gardanne')]))).toEqual([
      { formation: 'ICM', campus: 'gardanne' },
      { formation: 'FISA', campus: 'gardanne' },
    ]);
    expect(toRules(new Set())).toEqual([]);
  });

  it('round-trips: a stored rule set is read back as the same pairs', () => {
    const rules = [
      { formation: null, campus: 'saint-etienne' as const },
      { formation: 'ISMIN' as const, campus: 'gardanne' as const },
    ];
    expect(reachedCells(toRules(reachedCells(rules)))).toEqual(reachedCells(rules));
  });

  it('turning one formation off inside a whole campus leaves the others', () => {
    const reached = reachedCells([{ formation: null, campus: 'saint-etienne' }]);
    reached.delete(cellOf('FISA', 'saint-etienne'));
    expect(toRules(reached)).toEqual([
      { formation: 'ICM', campus: 'saint-etienne' },
      { formation: 'ISMIN', campus: 'saint-etienne' },
      { formation: 'PDIS', campus: 'saint-etienne' },
      { formation: 'Autre', campus: 'saint-etienne' },
    ]);
  });

  it('toggles a group like a parent checkbox, and reports partial coverage', () => {
    const none = new Set<ReturnType<typeof cellOf>>();
    const campus = campusCells('gardanne');
    const all = toggleGroup(none, campus);
    expect(coverage(campus, all)).toBe('all');
    expect(toggleGroup(all, campus).size).toBe(0);
    const some = new Set([cellOf('ICM', 'gardanne')]);
    expect(coverage(campus, some)).toBe('some');
    expect(coverage(campus, toggleGroup(some, campus))).toBe('all');
  });
});

describe('who a grid offers the everyone box to', () => {
  it('offers it to an institution alone: what the server would refuse is not offered', () => {
    expect(offersEveryone('institution')).toBe(true);
    for (const type of ['association', 'list', 'a type added later']) {
      expect(offersEveryone(type)).toBe(false);
    }
  });
});

describe('which campus a grid offers once one is set', () => {
  const se = new Set([cellOf('ICM', 'saint-etienne')]);

  it('offers every campus while nothing is reached, then only the one that is', () => {
    for (const type of ['association', 'list', 'a type added later']) {
      expect(offersCampus(type, new Set(), 'saint-etienne')).toBe(true);
      expect(offersCampus(type, new Set(), 'gardanne')).toBe(true);
      expect(offersCampus(type, se, 'saint-etienne')).toBe(true);
      expect(offersCampus(type, se, 'gardanne')).toBe(false);
    }
  });

  it('offers nothing more to an entity already on two campuses: it can only be brought back to one', () => {
    const both = new Set([cellOf('ICM', 'saint-etienne'), cellOf('ICM', 'gardanne')]);
    expect(offersCampus('association', both, 'saint-etienne')).toBe(false);
    expect(offersCampus('association', both, 'gardanne')).toBe(false);
  });

  it('offers both campuses to an institution, whatever it reaches', () => {
    expect(offersCampus('institution', se, 'gardanne')).toBe(true);
    expect(offersCampus('institution', new Set(ALL_CELLS), 'saint-etienne')).toBe(true);
  });
});

describe('reachChoiceToRules', () => {
  it('maps each choice to its rule set', () => {
    expect(reachChoiceToRules('none', '', '')).toEqual([]);
    expect(reachChoiceToRules('school', '', '')).toEqual([{ formation: null, campus: null }]);
    expect(reachChoiceToRules('campus', 'saint-etienne', '')).toEqual([
      { formation: null, campus: 'saint-etienne' },
    ]);
    expect(reachChoiceToRules('cell', 'gardanne', 'ICM')).toEqual([
      { formation: 'ICM', campus: 'gardanne' },
    ]);
  });

  it('custom writes the ticked pairs as the grid would: a union across campuses', () => {
    const cells = new Set([cellOf('ICM', 'gardanne'), cellOf('ISMIN', 'saint-etienne')]);
    expect(reachChoiceToRules('custom', '', '', cells)).toEqual([
      { formation: 'ISMIN', campus: 'saint-etienne' },
      { formation: 'ICM', campus: 'gardanne' },
    ]);
    expect(reachChoiceToRules('custom', '', '', new Set(ALL_CELLS))).toEqual([
      { formation: null, campus: null },
    ]);
    expect(reachChoiceToRules('custom', '', '')).toEqual([]);
  });

  it('never widens a half-filled choice', () => {
    expect(reachChoiceToRules('campus', '', '')).toEqual([]);
    expect(reachChoiceToRules('cell', 'gardanne', '')).toEqual([]);
    expect(reachChoiceToRules('cell', '', 'ICM')).toEqual([]);
  });
});

/** The same cases as the server's `associations.service.create-default-audience.spec.ts`. */
describe('inheritedRules', () => {
  const whole = { formation: null, campus: 'saint-etienne' } as const;
  const icmGardanne = { formation: 'ICM', campus: 'gardanne' } as const;

  it('hands down a one-campus audience as it is, whatever the creator campus', () => {
    expect(inheritedRules([whole], 'gardanne')).toEqual([whole]);
    expect(inheritedRules([whole], '')).toEqual([whole]);
    expect(inheritedRules([], '')).toEqual([]);
  });

  it('keeps the creator campus of a parent reaching two, and narrows everyone to it', () => {
    expect(inheritedRules([whole, icmGardanne], 'gardanne')).toEqual([icmGardanne]);
    expect(inheritedRules([{ formation: null, campus: null }], 'saint-etienne')).toEqual([whole]);
  });

  it('promises nothing when the server would refuse', () => {
    expect(inheritedRules([whole, icmGardanne], '')).toBeNull();
  });
});
