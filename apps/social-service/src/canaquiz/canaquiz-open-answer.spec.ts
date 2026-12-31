import { buildReveal, publicQuestion } from './canaquiz-game-view';
import { validateQuestion } from './canaquiz-question';
import { buildResults } from './canaquiz-results';
import { isScoredKind, judgeAnswer, openAnswerText } from './canaquiz-scoring';
import { CANAQUIZ_OPEN_ANSWERS_SHOWN } from './canaquiz-game.constants';
import type { GameQuestion } from './entities/quiz-game.entity';

const q: GameQuestion = {
  kind: 'open_answer',
  prompt: 'What did you think?',
  points: 0,
  timeLimitSec: 20,
  config: {},
};
const row = (text: string, id: string, textHidden = false) => ({
  playerId: id,
  answer: { text },
  correct: null,
  points: 0,
  textHidden,
});

describe('authoring an open answer', () => {
  it('stores an empty config and drops any unknown key', () => {
    const v = validateQuestion({
      kind: 'open_answer',
      prompt: 'Q',
      points: 0,
      timeLimitSec: null,
      config: { correct: 'x' },
    });
    expect(v.config).toEqual({});
  });

  it('is worth nothing, like a poll', () => {
    expect(() =>
      validateQuestion({ kind: 'open_answer', prompt: 'Q', points: 1000, config: {} })
    ).toThrow(/CanaQuiz refused: points_invalid/);
    expect(isScoredKind('open_answer')).toBe(false);
  });
});

describe('answering an open question', () => {
  it('keeps the text trimmed, on one line, with its case', () => {
    expect(openAnswerText('  Hello \n  World  ')).toBe('Hello World');
    expect(judgeAnswer(q, { text: '  Hello  World ' })).toEqual({
      answer: { text: 'Hello World' },
      correct: null,
    });
  });

  it.each([
    ['empty', { text: '   ' }],
    ['only punctuation', { text: '?!' }],
    ['over 250 characters', { text: 'x'.repeat(251) }],
    ['over the raw bound', { text: 'x'.repeat(1001) }],
    ['not a string', { text: 5 }],
    ['no text', { choices: [0] }],
  ])('refuses an answer that is %s', (_name, raw) => {
    expect(judgeAnswer(q, raw)).toBeNull();
  });

  it('accepts a sentence of exactly 250 characters, and an emoji counts as one', () => {
    expect(judgeAnswer(q, { text: 'x'.repeat(250) })).not.toBeNull();
    expect(judgeAnswer(q, { text: '\u{1F600}'.repeat(250) })).not.toBeNull();
    expect(judgeAnswer(q, { text: '\u{1F600}'.repeat(251) })).toBeNull();
  });

  it('refuses a text made only of invisible characters and strips them from a real one', () => {
    expect(judgeAnswer(q, { text: '\u200B\u202E' })).toBeNull();
    expect(judgeAnswer(q, { text: '\u202Eabc\u200B' })?.answer).toEqual({ text: 'abc' });
  });
});

describe('the reveal of an open question', () => {
  it('is never sent to the players', () => {
    const rows = [row('fine', 'a'), row('fine', 'b')];
    expect(buildReveal(0, q, rows, false).typed).toBeUndefined();
    expect(publicQuestion(q)).not.toHaveProperty('typed');
  });

  it('gives the host each text, with no correct mark, and says it scored nothing', () => {
    const rev = buildReveal(
      0,
      q,
      [row('Too early', 'a'), row('Fine', 'b'), row('Fine', 'c')],
      true
    );
    expect(rev.typed).toEqual([
      { text: 'Fine', count: 2, correct: false },
      { text: 'Too early', count: 1, correct: false },
    ]);
    expect(rev.scored).toBe(false);
  });

  it('leaves a hidden text out of the list and counts it apart', () => {
    const rev = buildReveal(0, q, [row('rude', 'a', true), row('ok', 'b')], true);
    expect(rev.typed).toEqual([{ text: 'ok', count: 1, correct: false }]);
    expect(rev.typedHidden).toBe(1);
    expect(JSON.stringify(rev)).not.toContain('rude');
  });

  it('keeps a hidden text out of the results the PDF is drawn from', () => {
    const res = buildResults([q], [[row('rude', 'a', true), row('ok', 'b')]], []);
    expect(JSON.stringify(res)).not.toContain('rude');
    expect(res.questions[0].reveal.typedHidden).toBe(1);
  });

  it('lists at most its own cap of texts (long cards), fewer than a word cloud', () => {
    const many = Array.from({ length: 30 }, (_, i) => row(`t${i}`, String(i)));
    expect(buildReveal(0, q, many, true).typed).toHaveLength(CANAQUIZ_OPEN_ANSWERS_SHOWN);
  });
});
