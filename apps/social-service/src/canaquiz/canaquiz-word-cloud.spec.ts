import { buildReveal, publicQuestion } from './canaquiz-game-view';
import { validateQuestion } from './canaquiz-question';
import { buildResults } from './canaquiz-results';
import { cloudWord, isScoredKind, judgeAnswer } from './canaquiz-scoring';
import { CANAQUIZ_CLOUD_WORDS_SHOWN } from './canaquiz-game.constants';
import type { GameQuestion } from './entities/quiz-game.entity';

const q: GameQuestion = {
  kind: 'word_cloud',
  prompt: 'One word for Monday?',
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

describe('authoring a word cloud', () => {
  it('stores an empty config and drops any unknown key', () => {
    const v = validateQuestion({
      kind: 'word_cloud',
      prompt: 'One word?',
      points: 0,
      timeLimitSec: null,
      config: { correct: 'x' },
    });
    expect(v.config).toEqual({});
  });

  it('is worth nothing, like a poll', () => {
    expect(() =>
      validateQuestion({ kind: 'word_cloud', prompt: 'Q', points: 1000, config: {} })
    ).toThrow(/CanaQuiz refused: points_invalid/);
    expect(isScoredKind('word_cloud')).toBe(false);
  });
});

describe('answering a word cloud', () => {
  it('keeps the word in its grouping form, so Chat and "chat " are one word', () => {
    expect(cloudWord('  Chat   NOIR ')).toBe('chat noir');
    expect(judgeAnswer(q, { text: '  Chat  ' })).toEqual({
      answer: { text: 'chat' },
      correct: null,
    });
    expect(judgeAnswer(q, { text: 'chat' })?.answer).toEqual(
      judgeAnswer(q, { text: 'CHAT ' })?.answer
    );
  });

  it.each([
    ['empty', { text: '   ' }],
    ['only punctuation', { text: '?!' }],
    ['over 20 characters', { text: 'x'.repeat(21) }],
    ['not a string', { text: 5 }],
    ['no text', { choices: [0] }],
  ])('refuses an answer that is %s', (_name, raw) => {
    expect(judgeAnswer(q, raw)).toBeNull();
  });

  it('accepts exactly 20 characters', () => {
    expect(judgeAnswer(q, { text: 'x'.repeat(20) })).not.toBeNull();
  });

  it('refuses a word made only of invisible characters, which would be an empty pill', () => {
    expect(judgeAnswer(q, { text: '\u200B\u200B' })).toBeNull();
    expect(judgeAnswer(q, { text: ' \u200D\uFEFF\u202E ' })).toBeNull();
    expect(judgeAnswer(q, { text: '\u0007\t' })).toBeNull();
  });

  it('drops the right-to-left override and zero-width characters from a real word', () => {
    expect(cloudWord('\u202Eabc')).toBe('abc');
    expect(judgeAnswer(q, { text: 'ca\u200Bfe' })?.answer).toEqual({ text: 'cafe' });
    // A tab or a newline separates two words, it does not glue them.
    expect(cloudWord('a\tb\nc')).toBe('a b c');
  });

  it('keeps a combining sequence whole and counts it by what is typed', () => {
    const accented = 'e\u0301'.repeat(20); // 20 letters, 40 code points
    expect(judgeAnswer(q, { text: 'e\u0301' })?.answer).toEqual({ text: 'e\u0301' });
    expect(judgeAnswer(q, { text: accented })).toBeNull();
  });

  it('counts an emoji as one character: 20 of them pass, 21 do not', () => {
    expect(judgeAnswer(q, { text: '\u{1F600}'.repeat(20) })).not.toBeNull();
    expect(judgeAnswer(q, { text: '\u{1F600}'.repeat(21) })).toBeNull();
  });
});

describe('the reveal of a word cloud', () => {
  it('is never sent to the players, as a typed text is not', () => {
    const rows = [row('lundi', 'a'), row('lundi', 'b'), row('cafe', 'c')];
    expect(buildReveal(0, q, rows, false).typed).toBeUndefined();
    expect(publicQuestion(q)).not.toHaveProperty('typed');
  });

  it('gives the host each word with how often it came, the most given first', () => {
    const rev = buildReveal(0, q, [row('cafe', 'c'), row('lundi', 'a'), row('lundi', 'b')], true);
    expect(rev.typed).toEqual([
      { text: 'lundi', count: 2, correct: false },
      { text: 'cafe', count: 1, correct: false },
    ]);
    expect(rev.scored).toBe(false);
    expect(rev.answered).toBe(3);
  });

  it('leaves a hidden word out of the list and counts it apart', () => {
    const rev = buildReveal(
      0,
      q,
      [row('rude', 'a', true), row('rude', 'b', true), row('ok', 'c')],
      true
    );
    expect(rev.typed).toEqual([{ text: 'ok', count: 1, correct: false }]);
    expect(rev.typedHidden).toBe(2);
    expect(JSON.stringify(rev)).not.toContain('rude');
  });

  it('keeps a hidden word out of the results the PDF is drawn from', () => {
    const res = buildResults([q], [[row('rude', 'a', true), row('ok', 'b')]], []);
    expect(JSON.stringify(res)).not.toContain('rude');
    expect(res.questions[0].reveal.typedHidden).toBe(1);
  });

  it('lists more words than a typed answer does, up to its own cap', () => {
    const many = Array.from({ length: 60 }, (_, i) => row(`w${i}`, String(i)));
    expect(buildReveal(0, q, many, true).typed).toHaveLength(CANAQUIZ_CLOUD_WORDS_SHOWN);
  });
});
