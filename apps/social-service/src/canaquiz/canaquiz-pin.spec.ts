import { buildReveal, publicQuestion } from './canaquiz-game-view';
import { validateQuestion } from './canaquiz-question';
import { buildResults } from './canaquiz-results';
import { judgeAnswer, pinDistance, scoreSlider } from './canaquiz-scoring';
import type { GameQuestion } from './entities/quiz-game.entity';

const IMAGE = '/api/media/public/11111111-1111-4111-8111-111111111111';
const area = { cx: 0.5, cy: 0.5, r: 0.1, ratio: 1 };
const pin: GameQuestion = {
  kind: 'pin',
  prompt: 'Where?',
  points: 1000,
  timeLimitSec: 20,
  config: { ...area, imageUrl: IMAGE },
};
const drop: GameQuestion = {
  kind: 'drop_pin',
  prompt: 'Where would you go?',
  points: 0,
  timeLimitSec: 20,
  config: { imageUrl: IMAGE },
};

describe('authoring a pin', () => {
  const ok = (config: Record<string, unknown>, kind = 'pin') =>
    validateQuestion({ kind, prompt: 'Where?', points: kind === 'pin' ? 1000 : 0, config });
  const reason = (config: Record<string, unknown>, kind = 'pin') => {
    try {
      ok(config, kind);
      return null;
    } catch (e) {
      return (e as { getResponse(): { reason: string } }).getResponse().reason;
    }
  };

  it('accepts a circle over an image and stores nothing else', () => {
    expect(ok({ ...area, imageUrl: IMAGE, extra: 1 }).config).toEqual({
      ...area,
      imageUrl: IMAGE,
    });
  });

  it('refuses a missing image, an area off the image and a non-number', () => {
    expect(reason({ ...area })).toBe('pin_image');
    expect(reason({ ...area, imageUrl: 'https://x/y.png' })).toBe('pin_image');
    expect(reason({ ...area, cx: 1.1, imageUrl: IMAGE })).toBe('pin_area');
    expect(reason({ ...area, r: 0, imageUrl: IMAGE })).toBe('pin_area');
    expect(reason({ ...area, r: 1.5, imageUrl: IMAGE })).toBe('pin_area');
    expect(reason({ ...area, ratio: 50, imageUrl: IMAGE })).toBe('pin_area');
    expect(reason({ ...area, cx: '0.5', imageUrl: IMAGE })).toBe('config_invalid');
  });

  it('needs an image for a drop pin too, and nothing more', () => {
    expect(reason({}, 'drop_pin')).toBe('pin_image');
    expect(ok({ imageUrl: IMAGE }, 'drop_pin').config).toEqual({ imageUrl: IMAGE });
  });

  it('keeps a drop pin and a brainstorm worth nothing', () => {
    expect(() =>
      validateQuestion({ kind: 'drop_pin', prompt: 'x', points: 1000, config: { imageUrl: IMAGE } })
    ).toThrow(/points_invalid/);
    expect(
      validateQuestion({ kind: 'brainstorm', prompt: 'Ideas?', points: 0, config: {} }).kind
    ).toBe('brainstorm');
    expect(() =>
      validateQuestion({ kind: 'brainstorm', prompt: 'Ideas?', points: 1000, config: {} })
    ).toThrow(/points_invalid/);
  });
});

describe('a pin as the players see it', () => {
  it('carries the picture and never the circle', () => {
    const view = publicQuestion(pin);
    expect(view).toMatchObject({ kind: 'pin', imageUrl: IMAGE });
    for (const secret of ['cx', 'cy', 'ratio', '"r"']) {
      expect(JSON.stringify(view)).not.toContain(secret);
    }
  });
});

describe('judging a pin', () => {
  it('is correct inside the circle, with accuracy falling from the centre to the edge', () => {
    const centre = judgeAnswer(pin, { x: 0.5, y: 0.5 });
    const near = judgeAnswer(pin, { x: 0.55, y: 0.5 });
    const edge = judgeAnswer(pin, { x: 0.6, y: 0.5 });
    expect(centre).toMatchObject({ correct: true, accuracy: 1 });
    expect(near?.accuracy).toBeGreaterThan(edge?.accuracy as number);
    expect(edge).toMatchObject({ correct: true });
    expect(edge?.accuracy).toBeGreaterThan(0);
  });

  it('is wrong outside the circle', () => {
    expect(judgeAnswer(pin, { x: 0.61, y: 0.5 })).toMatchObject({ correct: false, accuracy: 0 });
  });

  it('measures a vertical gap by the image ratio, so the area is a circle on the picture', () => {
    const wide: GameQuestion = { ...pin, config: { ...pin.config, ratio: 0.5 } };
    // 0.15 of the height is 0.075 of the width on a 2:1 picture: inside r = 0.1.
    expect(judgeAnswer(wide, { x: 0.5, y: 0.65 })).toMatchObject({ correct: true });
    expect(judgeAnswer(pin, { x: 0.5, y: 0.65 })).toMatchObject({ correct: false });
    expect(pinDistance(wide.config, 0.5, 0.65)).toBeCloseTo(0.075);
  });

  it('refuses a pin off the image, a non-number and a missing coordinate', () => {
    for (const bad of [
      { x: -0.1, y: 0.5 },
      { x: 0.5, y: 1.1 },
      { x: '0.5', y: 0.5 },
      { x: 0.5 },
      {},
    ]) {
      expect(judgeAnswer(pin, bad)).toBeNull();
      expect(judgeAnswer(drop, bad)).toBeNull();
    }
  });

  it('never judges a drop pin', () => {
    expect(judgeAnswer(drop, { x: 0.2, y: 0.9 })).toEqual({
      answer: { x: 0.2, y: 0.9 },
      correct: null,
    });
  });

  it('scores like a slider: 80 percent accuracy and 20 percent speed', () => {
    const judged = judgeAnswer(pin, { x: 0.5, y: 0.5 });
    expect(scoreSlider(1000, judged?.accuracy as number, 0, 20_000)).toBe(1000);
    expect(scoreSlider(1000, judged?.accuracy as number, 20_000, 20_000)).toBe(800);
  });
});

describe('the reveal of a pin and of a drop pin', () => {
  const row = (x: number, y: number, correct: boolean | null, id: string) => ({
    playerId: id,
    answer: { x, y },
    correct,
    points: 0,
  });

  it('draws the circle, counts inside and outside, and lists the pins without a player', () => {
    const rev = buildReveal(0, pin, [row(0.5, 0.5, true, 'a'), row(0.9, 0.9, false, 'b')]);
    expect(rev.area).toEqual(area);
    expect(rev.counts).toEqual([1, 1]);
    expect(rev.pins).toEqual([
      { x: 0.5, y: 0.5, correct: true },
      { x: 0.9, y: 0.9, correct: false },
    ]);
    expect(JSON.stringify(rev)).not.toContain('"a"');
  });

  it('lists the pins of a drop pin with no judgement and no circle', () => {
    const rev = buildReveal(1, drop, [row(0.1, 0.2, null, 'a')]);
    expect(rev.pins).toEqual([{ x: 0.1, y: 0.2 }]);
    expect(rev).not.toHaveProperty('area');
    expect(rev.scored).toBe(false);
  });

  it('caps the pins listed', () => {
    const many = Array.from({ length: 1200 }, (_, i) => row(0.1, 0.1, null, String(i)));
    expect(buildReveal(1, drop, many).pins).toHaveLength(1000);
  });

  it('is in the host results too', () => {
    const res = buildResults([pin], [[row(0.5, 0.5, true, 'a')]], []);
    expect(res.questions[0].reveal.area).toEqual(area);
    expect(res.questions[0].reveal.pins).toHaveLength(1);
  });
});
