import { describe, expect, it } from 'vitest';
import {
  ALPHABET,
  OTHER_LETTER,
  groupByLetter,
  letterOf,
  letterStates,
  needsMorePagesFor,
} from './grouping';

const named = (name: string | null) => ({ name });
const nameOf = (p: { name: string | null }) => p.name;

describe('letterOf', () => {
  it('files a name under its upper-cased first letter, accents stripped', () => {
    expect(letterOf('alice')).toBe('A');
    expect(letterOf('Émile Zola')).toBe('E');
    expect(letterOf('  çedric')).toBe('C');
  });

  it('files a digit, a symbol and a missing name under the # section', () => {
    expect(letterOf('42 Club')).toBe(OTHER_LETTER);
    expect(letterOf('(anon)')).toBe(OTHER_LETTER);
    expect(letterOf('')).toBe(OTHER_LETTER);
    expect(letterOf(null)).toBe(OTHER_LETTER);
    expect(letterOf('Ωmega')).toBe(OTHER_LETTER);
  });
});

describe('groupByLetter', () => {
  it('makes one section per letter, in alphabet order, keeping the order inside a section', () => {
    const groups = groupByLetter(
      [named('Zoe'), named('adam'), named('Émile'), named('Alice'), named('Eve')],
      nameOf
    );
    expect(groups.map((g) => g.letter)).toEqual(['A', 'E', 'Z']);
    expect(groups[0].items.map(nameOf)).toEqual(['adam', 'Alice']);
    expect(groups[1].items.map(nameOf)).toEqual(['Émile', 'Eve']);
  });

  it('puts the # section last, nameless people included, whatever the order they came in', () => {
    const groups = groupByLetter([named('7up'), named('Bob'), named(null)], nameOf);
    expect(groups.map((g) => g.letter)).toEqual(['B', OTHER_LETTER]);
    expect(groups[1].items).toHaveLength(2);
  });

  it('lets a page appended later join the section it belongs to', () => {
    const first = [named('Alice'), named('Bob')];
    const both = [...first, named('Anna'), named('Carl')];
    expect(groupByLetter(first, nameOf).map((g) => g.letter)).toEqual(['A', 'B']);
    const groups = groupByLetter(both, nameOf);
    expect(groups.map((g) => g.letter)).toEqual(['A', 'B', 'C']);
    expect(groups[0].items.map(nameOf)).toEqual(['Alice', 'Anna']);
  });

  it('makes no section from nothing', () => {
    expect(groupByLetter([], nameOf)).toEqual([]);
  });
});

describe('letterStates and the jump', () => {
  const groups = groupByLetter([named('Alice'), named('Carl'), named('Eve')], nameOf);

  it('enables the letters present, disables the empty ones once everything is loaded', () => {
    const states = letterStates(groups, false);
    expect(states.A).toBe('present');
    expect(states.C).toBe('present');
    expect(states.B).toBe('absent');
    expect(states.Z).toBe('absent');
    expect(Object.keys(states)).toEqual([...ALPHABET]);
  });

  it('keeps the letters past the last loaded one reachable while pages remain', () => {
    const states = letterStates(groups, true);
    expect(states.B).toBe('absent');
    expect(states.F).toBe('unloaded');
    expect(states.Z).toBe('unloaded');
  });

  it('asks for another page only for an unloaded letter', () => {
    expect(needsMorePagesFor('Z', groups, true)).toBe(true);
    expect(needsMorePagesFor('Z', groups, false)).toBe(false);
    expect(needsMorePagesFor('C', groups, true)).toBe(false);
    expect(needsMorePagesFor('B', groups, true)).toBe(false);
  });
});
