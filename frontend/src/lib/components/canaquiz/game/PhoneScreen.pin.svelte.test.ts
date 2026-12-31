// @vitest-environment happy-dom
/**
 * The phone's pin questions: the picture is drawn in every mode (it is the answer surface), "send" is
 * disabled until a pin is placed, and sends ONE `{ x, y }` in shares of the image. The reveal draws the
 * circle and the pins.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import PhoneScreen from './PhoneScreen.svelte';
import { DEFAULT_CHARACTER } from '$lib/canaquiz/character';
import type { GameState } from '$lib/canaquiz/gameTypes';
import { m } from '$lib/paraglide/messages';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

const IMAGE = '/api/media/public/11111111-1111-4111-8111-111111111111';
const base = {
  gameId: 'g1',
  status: 'question',
  mode: 'projector_phones',
  isHost: false,
  index: 0,
  questionCount: 2,
  serverNow: 5000,
  openedAt: 1000,
  closesAt: 21000,
  question: {
    kind: 'pin',
    prompt: 'Where is it?',
    points: 1000,
    timeLimitSec: 20,
    imageUrl: IMAGE,
    imageAlt: 'A map',
  },
  reveal: null,
  ranking: null,
  access: { guestsAllowed: false, pseudonyms: false, joinsClosed: false },
  characters: {},
  me: { playerId: 'p1', name: 'P', removed: false, answered: false, result: null },
} as unknown as GameState;

function mountIt(game: GameState, onAnswer: (a: unknown) => void = vi.fn()) {
  component = mount(PhoneScreen, {
    target: document.body,
    props: {
      game,
      character: { ...DEFAULT_CHARACTER },
      fetchedAt: Date.now(),
      still: true,
      onAnswer,
    },
  });
  flushSync();
}
const target = () => document.querySelector<HTMLButtonElement>('button.hit')!;
const send = () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === m.canaquiz_game_send()
  )!;

describe('answering a pin on the phone', () => {
  it('draws the picture even when the projector shows the question, with its alt', () => {
    mountIt(base);
    expect(document.querySelector('img')?.getAttribute('alt')).toBe('A map');
    expect(target().getAttribute('aria-label')).toBe(m.canaquiz_pin_answer_label());
    expect(document.querySelector('[data-testid="canaquiz-pin-marker"]')).toBeNull();
  });

  it('keeps "send" disabled until a pin is placed, then sends the shares of the image', () => {
    const onAnswer = vi.fn();
    mountIt(base, onAnswer);
    expect(send().disabled).toBe(true);
    const frame = document.querySelector<HTMLElement>('.frame')!;
    frame.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100 }) as DOMRect;
    target().dispatchEvent(
      new MouseEvent('click', { bubbles: true, clientX: 50, clientY: 25, detail: 1 })
    );
    flushSync();
    expect(document.querySelector('[data-testid="canaquiz-pin-marker"]')).not.toBeNull();
    expect(onAnswer).not.toHaveBeenCalled();
    send().click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith({ x: 0.25, y: 0.25 });
  });

  it('places the pin with the arrow keys and announces its position', () => {
    const onAnswer = vi.fn();
    mountIt(base, onAnswer);
    target().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    flushSync();
    expect(document.querySelector('figcaption')?.textContent).toBe(
      m.canaquiz_pin_placed({ x: 52, y: 50 })
    );
    send().click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledWith({ x: 0.52, y: 0.5 });
  });

  it('draws the circle and the pins at the reveal of a pin', () => {
    mountIt({
      ...base,
      status: 'reveal',
      reveal: {
        index: 0,
        kind: 'pin',
        scored: true,
        correct: null,
        counts: [1, 1],
        answered: 2,
        correctCount: 1,
        area: { cx: 0.5, cy: 0.5, r: 0.1, ratio: 1 },
        pins: [
          { x: 0.5, y: 0.5, correct: true },
          { x: 0.9, y: 0.9, correct: false },
        ],
      },
      me: {
        ...base.me,
        answered: true,
        result: { correct: false, gained: 0, streak: 0, answerMs: 1, choices: null },
      },
    } as unknown as GameState);
    expect(document.querySelector('[data-testid="canaquiz-pin-area"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid="canaquiz-pin"]')).toHaveLength(2);
    expect(document.querySelector('button.hit')).toBeNull();
  });
});
