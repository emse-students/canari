import { buildReveal, typedSpellings } from './canaquiz-game-view';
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
