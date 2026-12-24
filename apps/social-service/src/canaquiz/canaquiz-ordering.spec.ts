import {
  correctPositions,
  drawShownOrder,
  judgeOrder,
  shownOf,
  withShownOrders,
  type RandomInt,
} from './canaquiz-ordering';
import { judgeAnswer, scoreAnswer } from './canaquiz-scoring';
import { buildReveal, publicQuestion } from './canaquiz-game-view';
import type { GameQuestion } from './entities/quiz-game.entity';

const ITEMS = ['Antiquity', 'Middle Ages', 'Renaissance', 'Modern times'];

/** A deterministic generator (mulberry32) standing in for crypto randomness in the specs. */
function seeded(seed: number): RandomInt {
  let a = seed;
  return (max) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
}

const rawQuestion = (items: string[] = ITEMS) => ({
  kind: 'ordering',
  prompt: 'Oldest first',
  points: 1000,
  timeLimitSec: 20,
  config: { items },
});

/** The question as a game snapshots it, with its display order drawn from `rand`. */
const inGame = (rand: RandomInt, items: string[] = ITEMS): GameQuestion =>
  withShownOrders([rawQuestion(items)], rand)[0] as unknown as GameQuestion;

describe('drawing how an ordering is shown', () => {
  it('is a permutation, never the answer', () => {
    for (let seed = 0; seed < 200; seed++) {
      for (const n of [3, 4]) {
        const shown = drawShownOrder(n, seeded(seed));
        expect([...shown].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i));
        expect(shown.every((v, i) => v === i)).toBe(false);
      }
    }
  });

  it('redraws when the shuffle lands on the identity (no rotation bias)', () => {
    // Fisher-Yates with `j = i` at every step leaves the identity: the first draw is refused, the second is used.
    const script = [2, 1, /* identity */ 0, 0];
    let calls = 0;
    const rand: RandomInt = () => script[calls++] ?? 0;
    const shown = drawShownOrder(3, rand);
    expect(calls).toBe(4);
    expect(shown.every((v, i) => v === i)).toBe(false);
  });

  it('reaches every non-identity permutation of 3 items about equally', () => {
    const seen = new Map<string, number>();
    const rand = seeded(42);
    for (let i = 0; i < 3000; i++) {
      const key = drawShownOrder(3, rand).join('');
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    expect(seen.size).toBe(5);
    for (const count of seen.values()) {
      expect(count).toBeGreaterThan(450); // 600 expected each
      expect(count).toBeLessThan(750);
    }
  });
});

describe('the display order is no function of the items', () => {
  it('differs between two games of the SAME items, and is stored with the game', () => {
    const a = inGame(seeded(1));
    const b = inGame(seeded(2));
    expect(shownOf(a.config)).not.toEqual(shownOf(b.config));
    expect(publicQuestion(a).items).not.toEqual(publicQuestion(b).items);
  });

  it('depends on the random draws only: other items, same draws, same order', () => {
    const a = inGame(seeded(7), ITEMS);
    const b = inGame(seeded(7), ['w', 'x', 'y', 'z']);
    expect(shownOf(a.config)).toEqual(shownOf(b.config));
  });

  it('over many games of the same items, the brute-force narrowing finds no unique pattern', () => {
    // The old attack derived the shuffle from the items, so the shown list of a game narrowed the
    // candidates to a handful. With a stored random draw the same items show up in many different
    // orders across games: a function of the items would give exactly ONE.
    const permutations = (xs: number[]): number[][] =>
      xs.length <= 1
        ? [xs]
        : xs.flatMap((x, i) =>
            permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])
          );
    const rand = seeded(99);
    const shownLists = new Set<string>();
    for (let g = 0; g < 200; g++) shownLists.add(shownOf(inGame(rand).config).join(''));
    // 23 non-identity permutations of 4 items: a function of the items would give exactly one.
    expect(shownLists.size).toBeGreaterThan(15);
    expect(permutations([0, 1, 2, 3])).toHaveLength(24);
  });

  it('is never sent to the players beside the items', () => {
    const pub = publicQuestion(inGame(seeded(3)));
    expect(Object.keys(pub).sort()).toEqual(['items', 'kind', 'points', 'prompt', 'timeLimitSec']);
    expect([...(pub.items ?? [])].sort()).toEqual([...ITEMS].sort());
  });

  it('leaves other kinds untouched and refuses a question with no stored order', () => {
    const poll = { kind: 'poll', config: { multi: false, answers: [] } };
    expect(withShownOrders([poll], seeded(1))[0]).toBe(poll);
    expect(() => shownOf({ items: ITEMS })).toThrow(/stored display order/);
    expect(() => shownOf({ items: ITEMS, shown: [0, 0, 1, 2] })).toThrow(/stored display order/);
    expect(() => shownOf({ items: ITEMS, shown: [0, 1, 2] })).toThrow(/stored display order/);
  });
});

describe('judging an order', () => {
  const q = inGame(seeded(5));
  const shown = shownOf(q.config);
  const right = correctPositions(shown);

  it('accepts exactly the right order', () => {
    expect(right.map((pos) => shown[pos])).toEqual([0, 1, 2, 3]);
    expect(judgeOrder(shown, right)).toEqual({ order: right, correct: true });
  });

  it('marks any other permutation wrong, the display order itself included', () => {
    expect(judgeOrder(shown, [0, 1, 2, 3])?.correct).toBe(false);
    const swapped = [...right];
    [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
    expect(judgeOrder(shown, swapped)?.correct).toBe(false);
    expect(judgeOrder(shown, [...right].reverse())?.correct).toBe(false);
  });

  it('refuses what is not a permutation of the positions', () => {
    expect(judgeOrder(shown, [0, 1, 2])).toBeNull();
    expect(judgeOrder(shown, [0, 1, 2, 3, 0])).toBeNull();
    expect(judgeOrder(shown, [0, 0, 1, 2])).toBeNull();
    expect(judgeOrder(shown, [0, 1, 2, 4])).toBeNull();
    expect(judgeOrder(shown, [0, 1, 2, -1])).toBeNull();
    expect(judgeOrder(shown, [0, 1, 2, 1.5])).toBeNull();
    expect(judgeOrder(shown, ['0', '1', '2', '3'])).toBeNull();
    expect(judgeOrder(shown, [])).toBeNull();
    expect(judgeOrder(shown, undefined)).toBeNull();
    expect(judgeOrder(shown, { 0: 0 })).toBeNull();
  });

  it('goes through judgeAnswer as `{ order }`', () => {
    expect(judgeAnswer(q, { order: right })).toEqual({ answer: { order: right }, correct: true });
    expect(judgeAnswer(q, { order: [0, 1] })).toBeNull();
    expect(judgeAnswer(q, { choices: [0, 1, 2, 3] })).toBeNull();
  });

  it('ties: two right answers at the same instant earn the same points, a late one earns 0', () => {
    expect(scoreAnswer(1000, 4000, 20_000)).toBe(scoreAnswer(1000, 4000, 20_000));
    expect(scoreAnswer(1000, 20_001, 20_000)).toBe(0);
  });
});

describe('the reveal of an ordering', () => {
  const q = inGame(seeded(5));
  const right = correctPositions(shownOf(q.config));
  const row = (order: number[], correct: boolean) => ({
    playerId: order.join(''),
    answer: { order },
    correct,
    points: 0,
  });

  it('names the right order as display positions and counts the right item per rank', () => {
    const swapped = [...right];
    [swapped[2], swapped[3]] = [swapped[3], swapped[2]];
    const rev = buildReveal(0, q, [row(right, true), row(swapped, false)]);
    expect(rev.correct).toEqual(right);
    expect(rev.counts).toEqual([2, 2, 1, 1]);
    expect(rev.answered).toBe(2);
    expect(rev.correctCount).toBe(1);
    expect(rev.scored).toBe(true);
  });

  it('counts each rank on its own: one player right at rank 0 only, another right everywhere', () => {
    const justFirst = [right[0], ...right.slice(1).reverse()];
    const rev = buildReveal(0, q, [row(justFirst, false), row(right, true)]);
    expect(rev.counts?.[0]).toBe(2);
    expect(rev.counts?.[1]).toBe(1);
  });

  it('ignores an out-of-range stored position instead of counting or throwing', () => {
    const rev = buildReveal(0, q, [row([9, -1, 1.5, 7], false)]);
    expect(rev.counts).toEqual([0, 0, 0, 0]);
    expect(rev.answered).toBe(1);
  });

  it('with no answer at all, counts nothing and still names the right order', () => {
    const rev = buildReveal(0, q, []);
    expect(rev.counts).toEqual([0, 0, 0, 0]);
    expect(rev.answered).toBe(0);
    expect(rev.correct).toEqual(right);
  });
});
