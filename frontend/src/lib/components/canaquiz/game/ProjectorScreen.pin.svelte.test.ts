// @vitest-environment happy-dom
/**
 * The projector's pin questions: the picture shows while the question is open with no circle and no
 * pin; the reveal draws the right area and every pin (inside marked), and a drop pin only the pins.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));

import ProjectorScreen from './ProjectorScreen.svelte';
import { fixture } from '../../../../test/canaquizPreview/fixtures';
import type { GameState } from '$lib/canaquiz/gameTypes';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const IMAGE = '/api/media/public/11111111-1111-4111-8111-111111111111';
const question = (kind: 'pin' | 'drop_pin') => ({
  kind,
  prompt: 'Where?',
  points: kind === 'pin' ? 1000 : 0,
  timeLimitSec: 20,
  imageUrl: IMAGE,
  imageAlt: 'A map',
});

function draw(game: GameState): void {
  const app = mount(ProjectorScreen, {
    target: document.body,
    props: { game, quizTitle: 'Quiz', fetchedAt: 0, joinHost: 'example.test' },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
}

describe('ProjectorScreen pin', () => {
  it('shows the picture and no circle or pin while the question is open', () => {
    draw({ ...fixture('question'), question: question('pin'), reveal: null });
    expect(document.querySelector('img')?.getAttribute('alt')).toBe('A map');
    expect(document.querySelector('[data-testid="canaquiz-pin-area"]')).toBeNull();
    expect(document.querySelectorAll('[data-testid="canaquiz-pin"]')).toHaveLength(0);
  });

  it('draws the right area and every pin at the reveal, with ONE picture', () => {
    draw({
      ...fixture('question'),
      status: 'reveal',
      question: question('pin'),
      reveal: {
        index: 0,
        kind: 'pin',
        scored: true,
        correct: null,
        counts: [2, 1],
        answered: 3,
        correctCount: 2,
        area: { cx: 0.5, cy: 0.5, r: 0.1, ratio: 1 },
        pins: [
          { x: 0.5, y: 0.5, correct: true },
          { x: 0.52, y: 0.5, correct: true },
          { x: 0.9, y: 0.1, correct: false },
        ],
      },
    });
    expect(document.querySelectorAll('img')).toHaveLength(1);
    expect(document.querySelector('[data-testid="canaquiz-pin-area"]')).not.toBeNull();
    const pins = [...document.querySelectorAll('[data-testid="canaquiz-pin"]')];
    expect(pins.map((p) => p.classList.contains('good'))).toEqual([true, true, false]);
  });

  it('draws the pins of a drop pin and no circle', () => {
    draw({
      ...fixture('question'),
      status: 'reveal',
      question: question('drop_pin'),
      reveal: {
        index: 0,
        kind: 'drop_pin',
        scored: false,
        correct: null,
        counts: [],
        answered: 2,
        correctCount: 0,
        pins: [
          { x: 0.1, y: 0.2 },
          { x: 0.7, y: 0.8 },
        ],
      },
    });
    expect(document.querySelector('[data-testid="canaquiz-pin-area"]')).toBeNull();
    expect(document.querySelectorAll('[data-testid="canaquiz-pin"]')).toHaveLength(2);
  });
});
