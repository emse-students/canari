import { judgeAnswer, scoreAnswer, scoreSlider } from './canaquiz-scoring';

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

  it('ignores invisible characters in a typed answer, and never stores them', () => {
    const q = { kind: 'typed_answer' as const, config: { accepted: ['ASSE'] } };
    const judged = judgeAnswer(q, { text: '\u202EAS\u200BSE' });
    expect(judged?.correct).toBe(true);
    expect(judged?.answer).toEqual({ text: 'ASSE' });
    expect(judgeAnswer(q, { text: '\u200B' })?.correct).toBe(false);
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

describe('the slider question', () => {
  const slider = (margin: number) => ({
    kind: 'slider' as const,
    config: { min: 0, max: 100, correct: 50, margin },
  });
  const LIMIT = 20_000;

  it('judges a value inside the margin right, with accuracy 1 on the exact value', () => {
    expect(judgeAnswer(slider(5), { value: 50 })).toEqual({
      answer: { value: 50 },
      correct: true,
      accuracy: 1,
    });
    const edge = judgeAnswer(slider(5), { value: 55 });
    expect(edge?.correct).toBe(true);
    expect(edge?.accuracy).toBeCloseTo(1 / 6);
    expect(judgeAnswer(slider(5), { value: 47 })?.accuracy).toBeCloseTo(1 - 3 / 6);
  });

  it('judges a value past the margin wrong, with no accuracy', () => {
    expect(judgeAnswer(slider(5), { value: 56 })).toEqual({
      answer: { value: 56 },
      correct: false,
      accuracy: 0,
    });
    expect(judgeAnswer(slider(0), { value: 51 })?.correct).toBe(false);
    expect(judgeAnswer(slider(0), { value: 50 })?.correct).toBe(true);
  });

  it('refuses what is not a whole number inside the range', () => {
    for (const value of [-1, 101, 50.5, '50', null, NaN, Infinity, true]) {
      expect(judgeAnswer(slider(5), { value })).toBeNull();
    }
    expect(judgeAnswer(slider(5), {})).toBeNull();
    expect(judgeAnswer(slider(5), { choices: [1] })).toBeNull();
  });

  it('splits the points 80 % accuracy and 20 % speed', () => {
    expect(scoreSlider(1000, 1, 0, LIMIT)).toBe(1000);
    expect(scoreSlider(1000, 1, LIMIT, LIMIT)).toBe(800);
    expect(scoreSlider(1000, 0.5, 0, LIMIT)).toBe(600);
    expect(scoreSlider(1000, 0.5, LIMIT / 2, LIMIT)).toBe(500);
    expect(scoreSlider(2000, 1, 0, LIMIT)).toBe(2000);
  });

  it('earns 0 when late, with no accuracy, or for a question worth nothing', () => {
    expect(scoreSlider(1000, 1, LIMIT + 1, LIMIT)).toBe(0);
    expect(scoreSlider(1000, 0, 0, LIMIT)).toBe(0);
    expect(scoreSlider(0, 1, 0, LIMIT)).toBe(0);
  });

  it('pays a closer answer more, and never more than the points', () => {
    const close = scoreSlider(1000, judgeAnswer(slider(5), { value: 51 })!.accuracy!, 4000, LIMIT);
    const far = scoreSlider(1000, judgeAnswer(slider(5), { value: 55 })!.accuracy!, 4000, LIMIT);
    expect(close).toBeGreaterThan(far);
    expect(far).toBeGreaterThan(0);
    expect(scoreSlider(1000, 7, -50, LIMIT)).toBe(1000);
  });
});
