import { describe, expect, it } from 'vitest';
import {
  ALPHABET,
  OTHER_LETTER,
  LETTER_TARGET_PX,
  arrivedInLetterOrder,
  groupByLetter,
  letterOf,
  letterStates,
  needsMorePagesFor,
  visibleLetters,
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

describe('letterOf folds like the server', () => {
  it.each([
    ['Øystein', 'O'],
    ['ørjan', 'O'],
    ['Æble', 'A'],
    ['Œuvre', 'O'],
    ['Łukasz', 'L'],
    ['ßeta', 'S'],
    ['Đorđe', 'D'],
    ['Þór', 'T'],
    ['\u00a0 \t Zoe', 'Z'],
    ['  alice', 'A'],
    ['-Alice', OTHER_LETTER],
    ['.hidden', OTHER_LETTER],
    ['_x', OTHER_LETTER],
  ])('files %j under %s', (name, letter) => {
    expect(letterOf(name)).toBe(letter);
  });
});

describe('an out-of-order first page', () => {
  const nameOfP = (p: { name: string | null }) => p.name;
  it('detects the order the pages arrived in', () => {
    expect(arrivedInLetterOrder([named('Alice'), named('Bob'), named('7')], nameOfP)).toBe(true);
    expect(arrivedInLetterOrder([named('Zoe'), named('Alice')], nameOfP)).toBe(false);
    expect(arrivedInLetterOrder([named('7'), named('Alice')], nameOfP)).toBe(false);
  });

  it('never rules a letter out by being passed when the order is not trusted', () => {
    const groups = groupByLetter([named('Zoe'), named('Alice')], nameOfP);
    expect(letterStates(groups, true, true).M).toBe('absent');
    expect(letterStates(groups, true, false).M).toBe('unloaded');
    expect(letterStates(groups, false, false).M).toBe('absent');
  });
});

describe('visibleLetters', () => {
  it('shows all 26 when each fits a full tap target', () => {
    expect(visibleLetters(26 * LETTER_TARGET_PX)).toEqual({ letters: [...ALPHABET], step: 1 });
  });

  it('shows every other letter when only half fit, every third when a third do', () => {
    const half = visibleLetters(13 * LETTER_TARGET_PX);
    expect(half.step).toBe(2);
    expect(half.letters.join('')).toBe('ACEGIKMOQSUWY');
    expect(visibleLetters(9 * LETTER_TARGET_PX).step).toBe(3);
  });

  it('never keeps a bar of fewer than one target', () => {
    expect(visibleLetters(0).letters).toEqual(['A']);
    expect(visibleLetters(-50).letters).toEqual(['A']);
  });
});
