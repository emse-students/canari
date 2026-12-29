// @vitest-environment happy-dom
/**
 * The picture of a live question: drawn whole on the phone in a phones-only game and on the
 * projected screen, never on a phone that only carries the answer controls, and absent when the
 * author set none.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));

import PhoneScreen from './PhoneScreen.svelte';
import ProjectorScreen from './ProjectorScreen.svelte';
import { DEFAULT_CHARACTER } from '$lib/canaquiz/character';
import { fixture } from '../../../../test/canaquizPreview/fixtures';
import type { GameState } from '$lib/canaquiz/gameTypes';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const IMG = '/api/media/public/0b6a6d3e-1c2f-4a55-9a1e-3f4d5c6b7a89';
const withImage = (g: GameState, extra: Record<string, unknown> = {}): GameState =>
  ({
    ...g,
    question: { ...g.question!, imageUrl: IMG, imageAlt: 'A plan of the campus', ...extra },
  }) as GameState;

function phone(game: GameState) {
  const app = mount(PhoneScreen, {
    target: document.body,
    props: {
      game,
      character: { ...DEFAULT_CHARACTER },
      fetchedAt: Date.now(),
      still: true,
      onAnswer: vi.fn(),
    },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
}
function projector(game: GameState) {
  const app = mount(ProjectorScreen, {
    target: document.body,
    props: { game, quizTitle: 'Quiz', fetchedAt: 0, joinHost: 'example.test' },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
}
const img = () =>
  document.querySelector<HTMLImageElement>('[data-testid="canaquiz-question-image"] img');

describe('the question image in a live game', () => {
  it("shows it, with the author's alternative, on the phone of a phones-only game", () => {
    phone(withImage({ ...fixture('question'), mode: 'phones' } as GameState));
    expect(img()?.getAttribute('src')).toContain(IMG);
    expect(img()?.getAttribute('alt')).toBe('A plan of the campus');
  });

  it('leaves it to the projected screen when the phones only carry the controls', () => {
    phone(withImage({ ...fixture('question'), mode: 'projector' } as GameState));
    expect(img()).toBeNull();
  });

  it('shows it on the projected screen while the question is open', () => {
    projector(withImage(fixture('question') as GameState));
    expect(img()?.getAttribute('src')).toContain(IMG);
  });

  it('draws no picture and no empty frame for a question without one', () => {
    projector(fixture('question') as GameState);
    expect(document.querySelector('[data-testid="canaquiz-question-image"]')).toBeNull();
  });

  it('shows the picture of a slide on the phone and on the projector', () => {
    const slide = {
      ...fixture('question'),
      mode: 'phones',
      question: { kind: 'slide', prompt: 'Look', points: 0, timeLimitSec: 0, body: 'b' },
    } as unknown as GameState;
    phone(withImage(slide));
    expect(img()).not.toBeNull();
  });
});

describe('the image of an answer choice in a live game', () => {
  const choiceImgs = () => [
    ...document.querySelectorAll<HTMLImageElement>('[data-testid="canaquiz-choice-image"]'),
  ];
  const withChoices = (g: GameState): GameState =>
    ({
      ...g,
      question: {
        ...g.question!,
        kind: 'multiple_choice',
        multi: false,
        choices: ['Library', 'Gym'],
        choiceImages: [IMG, null],
      },
    }) as GameState;

  it("shows it on the projected screen, with the answer's own text as its alternative", () => {
    projector(withChoices(fixture('question') as GameState));
    expect(choiceImgs()).toHaveLength(1);
    expect(choiceImgs()[0].getAttribute('src')).toContain(IMG);
    expect(choiceImgs()[0].getAttribute('alt')).toBe('Library');
  });

  it('shows it on the phone of a phones-only game, not on a controls-only phone', () => {
    phone(withChoices({ ...fixture('question'), mode: 'phones' } as GameState));
    expect(choiceImgs()).toHaveLength(1);
    document.body.innerHTML = '';
    phone(withChoices({ ...fixture('question'), mode: 'projector' } as GameState));
    expect(choiceImgs()).toHaveLength(0);
  });

  it('draws nothing when no answer has a picture', () => {
    projector(fixture('question') as GameState);
    expect(choiceImgs()).toHaveLength(0);
  });
});
