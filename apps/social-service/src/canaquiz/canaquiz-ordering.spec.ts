import { correctPositions, judgeOrder, shownOrder } from './canaquiz-ordering';
import { judgeAnswer, scoreAnswer } from './canaquiz-scoring';
import { buildReveal, publicQuestion } from './canaquiz-game-view';
import type { GameQuestion } from './entities/quiz-game.entity';

const ITEMS = ['Antiquity', 'Middle Ages', 'Renaissance', 'Modern times'];

const ordering = (items: string[] = ITEMS): GameQuestion =>
  ({
    kind: 'ordering',
    prompt: 'Oldest first',
    points: 1000,
    timeLimitSec: 20,
    config: { items },
  }) as unknown as GameQuestion;

describe('how an ordering is shown', () => {
  it('is a permutation, never the answer, and the same on every call', () => {
    for (const items of [
      ITEMS,
      ITEMS.slice(0, 3),
      ['a', 'b', 'c'],
      ['b', 'a', 'c'],
      ['x', 'y', 'z', 'w'],
    ]) {
      const shown = shownOrder(items);
      expect([...shown].sort((a, b) => a - b)).toEqual(items.map((_, i) => i));
      expect(shown.every((v, i) => v === i)).toBe(false);
      expect(shownOrder(items)).toEqual(shown);
    }
  });

  it('rotates when the shuffle would land on the answer, instead of showing the solution', () => {
    // Many small item sets: whatever the seed, the identity is never shown.
    for (let i = 0; i < 300; i++) {
      const items = [`p${i}`, `q${i}`, `r${i}`];
      expect(shownOrder(items).every((v, k) => v === k)).toBe(false);
    }
  });

  it('is not leaked by the public question: items are shuffled, no key, no stored order', () => {
    const pub = publicQuestion(ordering());
    expect(pub.items).toHaveLength(4);
    expect([...(pub.items ?? [])].sort()).toEqual([...ITEMS].sort());
    expect(pub.items).not.toEqual(ITEMS);
    expect(Object.keys(pub).sort()).toEqual(['items', 'kind', 'points', 'prompt', 'timeLimitSec']);
  });
});

describe('judging an order', () => {
  const shown = shownOrder(ITEMS);
  const right = correctPositions(ITEMS);

  it('accepts exactly the right order', () => {
    expect(right.map((pos) => shown[pos])).toEqual([0, 1, 2, 3]);
    expect(judgeOrder(ITEMS, right)).toEqual({ order: right, correct: true });
  });

  it('marks any other permutation wrong, the display order itself included', () => {
    expect(judgeOrder(ITEMS, [0, 1, 2, 3])?.correct).toBe(false);
    const swapped = [...right];
    [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
    expect(judgeOrder(ITEMS, swapped)?.correct).toBe(false);
    expect(judgeOrder(ITEMS, [...right].reverse())?.correct).toBe(false);
  });

  it('refuses what is not a permutation of the positions', () => {
    expect(judgeOrder(ITEMS, [0, 1, 2])).toBeNull(); // too short
    expect(judgeOrder(ITEMS, [0, 1, 2, 3, 0])).toBeNull(); // too long
    expect(judgeOrder(ITEMS, [0, 0, 1, 2])).toBeNull(); // repeated
    expect(judgeOrder(ITEMS, [0, 1, 2, 4])).toBeNull(); // out of range
    expect(judgeOrder(ITEMS, [0, 1, 2, -1])).toBeNull();
    expect(judgeOrder(ITEMS, [0, 1, 2, 1.5])).toBeNull();
    expect(judgeOrder(ITEMS, ['0', '1', '2', '3'])).toBeNull();
    expect(judgeOrder(ITEMS, [])).toBeNull(); // no answer
    expect(judgeOrder(ITEMS, undefined)).toBeNull();
    expect(judgeOrder(ITEMS, { 0: 0 })).toBeNull();
  });

  it('goes through judgeAnswer as `{ order }`', () => {
    const q = ordering();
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
  const q = ordering();
  const right = correctPositions(ITEMS);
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

  it('with no answer at all, counts nothing and still names the right order', () => {
    const rev = buildReveal(0, q, []);
    expect(rev.counts).toEqual([0, 0, 0, 0]);
    expect(rev.answered).toBe(0);
    expect(rev.correct).toEqual(right);
  });
});
