import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import {
  campusSectionKey,
  campusSections,
  disambiguationLabels,
  nameKey,
  type Distinguishable,
} from './disambiguate';

const rule = (formation: string | null, campus: string | null) =>
  ({ formation, campus }) as NonNullable<Distinguishable['reach']>[number];

const asso = (id: string, name: string, reach: Distinguishable['reach'], over = {}) =>
  ({ id, name, type: 'association', reach, ...over }) as Distinguishable;

const SE = m.profile_campus_saint_etienne();
const GARDANNE = m.profile_campus_gardanne();

describe('nameKey: the comparison of two names', () => {
  it('folds case, accents and whitespace', () => {
    expect(nameKey('  B\u00e9d\u00e9   Des  \u00c9l\u00e8ves ')).toBe('bede des eleves');
    expect(nameKey('BDA')).toBe(nameKey('bda'));
  });
});

describe('disambiguationLabels', () => {
  it('labels nothing when every name is alone', () => {
    const labels = disambiguationLabels([
      asso('a', 'BDA', [rule(null, 'gardanne')]),
      asso('b', 'BDS', [rule(null, 'saint-etienne')]),
    ]);
    expect(labels.size).toBe(0);
  });

  it('the campus is enough: BDA of Saint-Etienne and BDA of Gardanne', () => {
    const labels = disambiguationLabels([
      asso('se', 'BDA', [rule(null, 'saint-etienne')]),
      asso('g', 'BDA', [rule(null, 'gardanne')]),
    ]);
    expect(labels.get('se')).toBe(SE);
    expect(labels.get('g')).toBe(GARDANNE);
  });

  it('the formation joins when the campus does not separate: the BDE and the BDE FISA', () => {
    const labels = disambiguationLabels([
      asso('all', 'BDE - Bureau des \u00c9l\u00e8ves', [rule(null, 'saint-etienne')]),
      asso('fisa', 'BDE - Bureau des Eleves', [rule('FISA', 'saint-etienne')]),
      asso('g', 'BDE - Bureau des \u00c9l\u00e8ves', [rule(null, 'gardanne')]),
    ]);
    // Three homonyms: the campus alone ties two of them, so the formation is spelt for all three.
    expect(labels.get('all')).toBe(`${SE} \u00b7 ${m.asso_label_all_formations()}`);
    expect(labels.get('fisa')).toBe(`${SE} \u00b7 FISA`);
    expect(labels.get('g')).toBe(`${GARDANNE} \u00b7 ${m.asso_label_all_formations()}`);
    expect(new Set(labels.values()).size).toBe(3);
  });

  it('spells the rules out when campuses and formations tie but their pairing differs', () => {
    const labels = disambiguationLabels([
      asso('x', 'Club', [rule('ICM', 'saint-etienne'), rule('FISA', 'gardanne')]),
      asso('y', 'Club', [rule('ICM', 'gardanne'), rule('FISA', 'saint-etienne')]),
    ]);
    expect(labels.get('x')).not.toBe(labels.get('y'));
  });

  it('the year only for a list WITHOUT a logo, and only when still needed', () => {
    const list = (id: string, promo: number, over = {}) =>
      asso(id, 'Iron Mines', [rule(null, 'saint-etienne')], { type: 'list', promo, ...over });
    const bare = disambiguationLabels([list('a', 2013), list('b', 2018)]);
    expect(bare.get('a')).toContain(m.asso_label_promo({ year: 2013 }));
    expect(bare.get('b')).toContain(m.asso_label_promo({ year: 2018 }));
    // With a logo the year is never printed: the logo tells them apart.
    const logo = disambiguationLabels([
      list('a', 2013, { logoUrl: '/a.png' }),
      list('b', 2018, { logoUrl: '/b.png' }),
    ]);
    expect(logo.get('a') ?? '').not.toContain('2013');
    // Campuses already separate two lists: no year.
    const apart = disambiguationLabels([
      list('a', 2013),
      asso('c', 'Iron Mines', [rule(null, 'gardanne')], { type: 'list', promo: 2018 }),
    ]);
    expect(apart.get('a')).toBe(SE);
  });

  it('never prints the parent BDE', () => {
    const labels = disambiguationLabels([
      {
        ...asso('a', 'Gala', [rule(null, 'gardanne')]),
        parentName: 'BDE Parent',
      } as Distinguishable,
      asso('b', 'Gala', [rule(null, 'saint-etienne')]),
    ]);
    expect([...labels.values()].join(' ')).not.toContain('Parent');
  });
});

describe('campusSections', () => {
  const items = [
    asso('z', 'Zeta', [rule(null, 'gardanne')]),
    asso('a', 'Alpha', [rule(null, 'saint-etienne')]),
    asso('b', 'Beta', [rule(null, 'saint-etienne')]),
    asso('m', 'Multi', [rule(null, 'saint-etienne'), rule(null, 'gardanne')]),
    asso('n', 'Nobody', []),
  ];

  it('heads sections by campus when the rows span several, alphabetical inside, several last', () => {
    const sections = campusSections(items);
    expect(sections.map((s) => s.label)).toEqual([SE, GARDANNE, m.asso_section_several_campuses()]);
    expect(sections[0].items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(sections[2].items.map((i) => i.id)).toEqual(['m', 'n']);
  });

  it('draws no heading with one campus only', () => {
    const sections = campusSections([items[1], items[2]]);
    expect(sections).toHaveLength(1);
    expect(sections[0].label).toBeNull();
  });

  it('files an entity reaching several campuses once, under "several"', () => {
    expect(campusSectionKey(items[3])).toBe('several');
    expect(campusSectionKey(asso('e', 'Ecole', [rule(null, null)]))).toBe('several');
  });
});
