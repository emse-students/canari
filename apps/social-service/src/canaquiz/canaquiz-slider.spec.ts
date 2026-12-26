import { buildReveal, publicQuestion, sliderCounts } from './canaquiz-game-view';
import { validateQuestion } from './canaquiz-question';
import { buildResults } from './canaquiz-results';
import type { GameQuestion } from './entities/quiz-game.entity';

const config = { min: 0, max: 99, correct: 42, margin: 3 };
const q: GameQuestion = {
  kind: 'slider',
  prompt: 'How many?',
  points: 1000,
  timeLimitSec: 20,
  config,
};
const row = (value: number, correct: boolean, id = String(value)) => ({
  playerId: id,
  answer: { value },
  correct,
  points: 0,
});

describe('a slider as the players see it', () => {
  it('carries the bounds and never the right value or the margin', () => {
    const view = publicQuestion(q);
    expect(view).toMatchObject({ kind: 'slider', min: 0, max: 99 });
    expect(JSON.stringify(view)).not.toContain('42');
    expect(view).not.toHaveProperty('correct');
    expect(view).not.toHaveProperty('margin');
  });
});

describe('the slider histogram', () => {
  it('spreads a wide range over 10 equal bars', () => {
    expect(sliderCounts(0, 99, [0, 9, 10, 99, 50])).toEqual([2, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });

  it('gives a narrow range one bar per value, a negative range included', () => {
    expect(sliderCounts(-2, 0, [-2, 0, 0])).toEqual([1, 0, 2]);
  });

  it('drops a value outside the range or not whole instead of counting it', () => {
    expect(sliderCounts(0, 9, [-1, 10, 1.5, NaN, 3])).toEqual([0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
  });
});

describe('the reveal of a slider', () => {
  it('names the right value and the margin, and counts every answer once', () => {
    const rev = buildReveal(0, q, [row(42, true), row(45, true), row(80, false)]);
    expect(rev.correct).toEqual([42]);
    expect(rev.margin).toBe(3);
    expect(rev.counts.reduce((a, b) => a + b, 0)).toBe(3);
    expect(rev.counts[4]).toBe(2); // 42 and 45 share the 40-49 bar
    expect(rev.answered).toBe(3);
    expect(rev.correctCount).toBe(2);
    expect(rev.scored).toBe(true);
  });

  it('with no answer, still names the value and counts nothing', () => {
    const rev = buildReveal(0, q, []);
    expect(rev.correct).toEqual([42]);
    expect(rev.counts).toEqual(Array.from({ length: 10 }, () => 0));
  });

  it('puts no margin on other kinds', () => {
    const tf: GameQuestion = { ...q, kind: 'true_false', config: { correct: true } };
    expect(buildReveal(0, tf, []).margin).toBeUndefined();
  });

  it('reaches the host results, so the PDF prints the same value and margin', () => {
    const res = buildResults([q], [[row(42, true)]], []);
    expect(res.questions[0].reveal.correct).toEqual([42]);
    expect(res.questions[0].reveal.margin).toBe(3);
    expect(res.questions[0].question).toMatchObject({ min: 0, max: 99 });
  });
});

describe('authoring a slider', () => {
  it('stores whole bounds and drops any unknown key', () => {
    const v = validateQuestion({
      kind: 'slider',
      prompt: 'Q',
      points: 1000,
      config: { ...config, extra: 'x' },
    });
    expect(v.config).toEqual(config);
  });
});
