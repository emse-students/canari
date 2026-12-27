// @vitest-environment happy-dom
/**
 * The phone's slider question: the thumb starts in the middle, moving it changes the shown value, and
 * "send" leaves ONE answer `{ value }` with the whole number on the thumb.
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

const game = {
  gameId: 'g1',
  status: 'question',
  mode: 'phones',
  isHost: false,
  index: 0,
  questionCount: 2,
  serverNow: 5000,
  openedAt: 1000,
  closesAt: 21000,
  question: {
    kind: 'slider',
    prompt: 'How many?',
    points: 1000,
    timeLimitSec: 20,
    min: 10,
    max: 30,
  },
  reveal: null,
  ranking: null,
  access: { guestsAllowed: false, pseudonyms: false, joinsClosed: false },
  characters: {},
  me: { playerId: 'p1', name: 'P', removed: false, answered: false, result: null },
} as unknown as GameState;

function mountIt(onAnswer: (a: unknown) => void) {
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
const range = () => document.querySelector<HTMLInputElement>('input[type="range"]')!;
const send = () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === m.canaquiz_game_send()
  )!;

describe('answering a slider on the phone', () => {
  it('starts in the middle of the range, within its bounds', () => {
    mountIt(vi.fn());
    expect(range().min).toBe('10');
    expect(range().max).toBe('30');
    expect(range().value).toBe('20');
    expect(document.querySelector('output')?.textContent).toBe('20');
  });

  it('sends the value on the thumb, as a number, when "send" is tapped', () => {
    const onAnswer = vi.fn();
    mountIt(onAnswer);
    range().value = '27';
    range().dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(document.querySelector('output')?.textContent).toBe('27');
    expect(onAnswer).not.toHaveBeenCalled();
    send().click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith({ value: 27 });
  });
});
