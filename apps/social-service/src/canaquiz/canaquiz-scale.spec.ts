import { buildReveal, npsOf, publicQuestion, scaleSummary } from './canaquiz-game-view';
import { validateQuestion } from './canaquiz-question';
import { buildResults } from './canaquiz-results';
import { isScoredKind, judgeAnswer } from './canaquiz-scoring';
import type { GameQuestion } from './entities/quiz-game.entity';

const agreement: GameQuestion = {
  kind: 'scale',
  prompt: 'The talk was clear',
  points: 0,
  timeLimitSec: 20,
  config: { min: 1, max: 5, minLabel: 'Not at all', maxLabel: 'Totally', nps: false },
};
const nps: GameQuestion = {
  ...agreement,
  prompt: 'Would you recommend it?',
  config: { min: 0, max: 10, minLabel: '', maxLabel: '', nps: true },
};
const row = (value: number, id: string) => ({
  playerId: id,
  answer: { value },
  correct: null,
  points: 0,
});

describe('authoring a scale', () => {
  it('stores the bounds, the trimmed labels and the NPS flag, and drops unknown keys', () => {
    const v = validateQuestion({
      kind: 'scale',
      prompt: 'Q',
      points: 0,
      timeLimitSec: null,
      config: { min: 1, max: 5, minLabel: ' No ', extra: 1 },
    });
    expect(v.config).toEqual({ min: 1, max: 5, minLabel: 'No', maxLabel: '', nps: false });
  });

  it('is worth nothing, like a poll', () => {
    expect(() =>
      validateQuestion({
        kind: 'scale',
        prompt: 'Q',
        points: 1000,
        config: { min: 1, max: 5 },
      })
    ).toThrow(/CanaQuiz refused: points_invalid/);
    expect(isScoredKind('scale')).toBe(false);
  });

  it('refuses a range that is not a scale', () => {
    for (const config of [
      { min: 2, max: 6 },
      { min: 1, max: 2 },
      { min: 0, max: 11 },
    ]) {
      expect(() => validateQuestion({ kind: 'scale', prompt: 'Q', points: 0, config })).toThrow(
        /scale_range/
      );
    }
  });
});

describe('answering a scale', () => {
  it('takes a whole number on the scale and never scores it', () => {
    expect(judgeAnswer(agreement, { value: 4 })).toEqual({ answer: { value: 4 }, correct: null });
    expect(judgeAnswer(agreement, { value: 1 })).not.toBeNull();
    expect(judgeAnswer(agreement, { value: 5 })).not.toBeNull();
  });

  it.each([
    ['below the scale', { value: 0 }],
    ['above the scale', { value: 6 }],
    ['a fraction', { value: 2.5 }],
    ['a string', { value: '3' }],
    ['no value', { choices: [0] }],
  ])('refuses %s', (_name, raw) => {
    expect(judgeAnswer(agreement, raw)).toBeNull();
  });
});

describe('what a player is sent', () => {
  it('carries the bounds and labels, nothing else', () => {
    expect(publicQuestion(agreement)).toEqual({
      kind: 'scale',
      prompt: 'The talk was clear',
      points: 0,
      timeLimitSec: 20,
      min: 1,
      max: 5,
      minLabel: 'Not at all',
      maxLabel: 'Totally',
      nps: false,
    });
  });
});

describe('the reveal of a scale', () => {
  it('counts one bar per value from the lowest and gives the mean to one decimal', () => {
    expect(scaleSummary(1, 5, [5, 5, 4, 1])).toEqual({ counts: [1, 0, 0, 1, 2], average: 3.8 });
    expect(scaleSummary(1, 5, [])).toEqual({ counts: [0, 0, 0, 0, 0] });
  });

  it('ignores a stored value off the scale', () => {
    expect(scaleSummary(1, 5, [9, 3]).counts).toEqual([0, 0, 1, 0, 0]);
  });

  it('is built for the whole room, with no NPS block on an agreement scale', () => {
    const r = buildReveal(0, agreement, [row(5, 'a'), row(3, 'b')]);
    expect(r).toMatchObject({ kind: 'scale', scored: false, counts: [0, 0, 1, 0, 1], average: 4 });
    expect(r.nps).toBeUndefined();
    expect(r.typed).toBeUndefined();
  });

  it('has no mean when nobody answered', () => {
    expect(buildReveal(0, agreement, []).average).toBeUndefined();
  });

  it('adds the net promoter score on the NPS variant', () => {
    const answers = [10, 9, 9, 8, 7, 6, 0, 3].map((v, i) => row(v, `p${i}`));
    expect(buildReveal(0, nps, answers).nps).toEqual({
      promoters: 3,
      passives: 2,
      detractors: 3,
      score: 0,
    });
  });

  it('scores a loved and a hated question at the two ends', () => {
    expect(npsOf([0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2]).score).toBe(100);
    expect(npsOf([4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).score).toBe(-100);
    expect(npsOf(Array.from({ length: 11 }, () => 0)).score).toBe(0);
    // 2 promoters, 1 detractor, 1 passive: (2 - 1) / 4 = 25
    expect(npsOf([1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 2]).score).toBe(25);
  });

  it('reaches the host results with the same figures', () => {
    const results = buildResults([agreement], [[row(2, 'a'), row(4, 'b')]], []);
    expect(results.questions[0].reveal).toMatchObject({ average: 3, counts: [0, 1, 0, 1, 0] });
  });
});
