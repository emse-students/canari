import { judgeAnswer, scoreAnswer } from './canaquiz-scoring';

describe('scoreAnswer (half flat, half decaying with the server-measured time)', () => {
  const LIMIT = 20_000;

  it('gives the full points to an instant answer', () => {
    expect(scoreAnswer(1000, 0, LIMIT)).toBe(1000);
  });

  it('gives three quarters at half the time and half the points at the limit', () => {
    expect(scoreAnswer(1000, 10_000, LIMIT)).toBe(750);
    expect(scoreAnswer(1000, 20_000, LIMIT)).toBe(500);
    expect(scoreAnswer(2000, 5_000, LIMIT)).toBe(1750);
  });

  it('gives 0 after the limit, and for a question worth nothing', () => {
    expect(scoreAnswer(1000, 20_001, LIMIT)).toBe(0);
    expect(scoreAnswer(0, 1_000, LIMIT)).toBe(0);
  });

  it('never exceeds the points when the clock steps backwards', () => {
    expect(scoreAnswer(1000, -50, LIMIT)).toBe(1000);
  });

  it('is monotonic: a later answer never earns more', () => {
    let previous = Infinity;
    for (let t = 0; t <= LIMIT; t += 250) {
      const s = scoreAnswer(1000, t, LIMIT);
      expect(s).toBeLessThanOrEqual(previous);
      previous = s;
    }
  });
});

describe('judgeAnswer', () => {
  const mc = (multi: boolean) => ({
    kind: 'multiple_choice' as const,
    config: {
      multi,
      answers: [{ text: 'a', correct: true }, { text: 'b' }, { text: 'c', correct: multi }],
    },
  });

  it('judges a single choice', () => {
    expect(judgeAnswer(mc(false), { choices: [0] })?.correct).toBe(true);
    expect(judgeAnswer(mc(false), { choices: [1] })?.correct).toBe(false);
    expect(judgeAnswer(mc(false), { choices: [0, 1] })).toBeNull();
  });

  it('judges a multi choice all or nothing', () => {
    expect(judgeAnswer(mc(true), { choices: [2, 0] })?.correct).toBe(true);
    expect(judgeAnswer(mc(true), { choices: [0] })?.correct).toBe(false);
    expect(judgeAnswer(mc(true), { choices: [0, 1, 2] })?.correct).toBe(false);
  });

  it('refuses a choice out of range, repeated, empty or of the wrong type', () => {
    expect(judgeAnswer(mc(true), { choices: [3] })).toBeNull();
    expect(judgeAnswer(mc(true), { choices: [0, 0] })).toBeNull();
    expect(judgeAnswer(mc(true), { choices: [] })).toBeNull();
    expect(judgeAnswer(mc(true), { choices: ['0'] })).toBeNull();
    expect(judgeAnswer(mc(true), 'x')).toBeNull();
  });

  it('judges true/false', () => {
    const q = { kind: 'true_false' as const, config: { correct: false } };
    expect(judgeAnswer(q, { value: false })?.correct).toBe(true);
    expect(judgeAnswer(q, { value: true })?.correct).toBe(false);
    expect(judgeAnswer(q, { value: 'true' })).toBeNull();
  });

  it('compares a typed answer with the authoring normaliser (case, punctuation, spaces; accents count)', () => {
    const q = { kind: 'typed_answer' as const, config: { accepted: ['Saint-Étienne', 'ASSE'] } };
    expect(judgeAnswer(q, { text: '  saint   etienne ' })?.correct).toBe(false);
    expect(judgeAnswer(q, { text: 'SAINTÉTIENNE' })?.correct).toBe(true);
    expect(judgeAnswer(q, { text: 'a.s.s.e!' })?.correct).toBe(true);
    expect(judgeAnswer(q, { text: '...' })?.correct).toBe(false);
    expect(judgeAnswer(q, { text: 'x'.repeat(101) })).toBeNull();
  });

  it('has no right answer for a poll, and answers nothing for a slide', () => {
    const poll = {
      kind: 'poll' as const,
      config: { multi: false, answers: [{ text: 'a' }, { text: 'b' }] },
    };
    expect(judgeAnswer(poll, { choices: [1] })?.correct).toBeNull();
    expect(judgeAnswer({ kind: 'slide', config: { body: '' } }, { choices: [0] })).toBeNull();
  });
});
