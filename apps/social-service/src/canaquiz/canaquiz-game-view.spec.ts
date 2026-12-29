import { buildReveal, publicQuestion, typedSpellings } from './canaquiz-game-view';
import type { GameQuestion } from './entities/quiz-game.entity';

const typed = (text: string, correct: boolean) => ({
  playerId: text,
  answer: { text },
  correct,
  points: 0,
});

describe('the typed list of a reveal', () => {
  it('groups spellings, the most given first, and marks one accepted if any copy was', () => {
    const list = typedSpellings([
      typed('Paris', true),
      typed('Paris', true),
      typed('Lyon', false),
      typed('  ', false),
      typed('Rome', false),
      typed('Rome', false),
      typed('Rome', false),
    ]);
    expect(list).toEqual([
      { text: 'Rome', count: 3, correct: false },
      { text: 'Paris', count: 2, correct: true },
      { text: 'Lyon', count: 1, correct: false },
    ]);
    expect(typedSpellings([typed('a', false), typed('b', false)], 1)).toHaveLength(1);
  });

  it('is given to the host only', () => {
    const q = {
      kind: 'typed_answer',
      prompt: 'x?',
      points: 1000,
      timeLimitSec: 10,
      config: { accepted: ['Paris'] },
    } as GameQuestion;
    const answers = [typed('Paris', true)];
    expect(buildReveal(0, q, answers, true).typed).toHaveLength(1);
    expect(buildReveal(0, q, answers)).not.toHaveProperty('typed');
  });
});

describe('a typed text the host hid', () => {
  const q = {
    kind: 'typed_answer',
    prompt: 'x',
    config: { accepted: ['Paris'] },
  } as unknown as GameQuestion;
  const hidden = { ...typed('Rude', false), textHidden: true };

  it('is listed to no one but still counted as answered', () => {
    expect(typedSpellings([typed('Paris', true), hidden])).toEqual([
      { text: 'Paris', count: 1, correct: true },
    ]);
    const rev = buildReveal(0, q, [typed('Paris', true), hidden], true);
    expect(rev.answered).toBe(2);
    expect(JSON.stringify(rev)).not.toContain('Rude');
  });

  it('shows the host only how many were hidden, and the room nothing', () => {
    expect(buildReveal(0, q, [hidden], true).typedHidden).toBe(1);
    expect(buildReveal(0, q, [hidden], false)).not.toHaveProperty('typedHidden');
  });
});

describe('the image of a question reaches the players', () => {
  const base = { kind: 'true_false', prompt: 'Q', points: 1000, timeLimitSec: 20 } as const;

  it('shows the picture and its alternative to the players, beside the key-free question', () => {
    const q = publicQuestion({
      ...base,
      config: { correct: true, imageUrl: '/api/media/public/abc', imageAlt: 'a map' },
    } as GameQuestion);
    expect(q).toMatchObject({ imageUrl: '/api/media/public/abc', imageAlt: 'a map' });
    expect(q).not.toHaveProperty('correct');
  });

  it('carries no image fields when the author set none', () => {
    const q = publicQuestion({ ...base, config: { correct: true } } as GameQuestion);
    expect(q).not.toHaveProperty('imageUrl');
    expect(q).not.toHaveProperty('imageAlt');
  });
});

describe('the image of an answer reaches the players', () => {
  const base = { kind: 'multiple_choice', prompt: 'Q', points: 1000, timeLimitSec: 20 } as const;

  it('sends the pictures parallel to the choices, and never the correct flag', () => {
    const q = publicQuestion({
      ...base,
      config: {
        multi: false,
        answers: [
          { text: 'Paris', correct: true, imageUrl: '/api/media/public/abc' },
          { text: 'Lyon', correct: false },
        ],
      },
    } as GameQuestion);
    expect(q.choices).toEqual(['Paris', 'Lyon']);
    expect(q.choiceImages).toEqual(['/api/media/public/abc', null]);
    expect(JSON.stringify(q)).not.toContain('correct');
  });

  it('carries no choiceImages when no answer has a picture', () => {
    const q = publicQuestion({
      ...base,
      config: { multi: false, answers: [{ text: 'A', correct: true }, { text: 'B' }] },
    } as GameQuestion);
    expect(q).not.toHaveProperty('choiceImages');
  });
});
