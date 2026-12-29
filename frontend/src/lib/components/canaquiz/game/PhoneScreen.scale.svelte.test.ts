// @vitest-environment happy-dom
/**
 * The phone's scale question: one tap per value from the lowest to the highest, a tap sends ONE
 * answer `{ value }`, the words under the two ends are shown; at the reveal the player is thanked,
 * with no score (a scale is an opinion).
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

const base = {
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
    kind: 'scale',
    prompt: 'Clear?',
    points: 0,
    timeLimitSec: 20,
    min: 1,
    max: 5,
    minLabel: 'Not at all',
    maxLabel: 'Totally',
    nps: false,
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
const taps = () => [...document.querySelectorAll<HTMLButtonElement>('.sc-tap')];

describe('answering a scale on the phone', () => {
  it('offers one tap per value and the words under the ends', () => {
    mountIt(base);
    expect(taps().map((t) => t.textContent?.trim())).toEqual(['1', '2', '3', '4', '5']);
    expect(document.body.textContent).toContain('Not at all');
    expect(document.body.textContent).toContain('Totally');
  });

  it('draws 0 to 10 for a recommendation scale', () => {
    mountIt({ ...base, question: { ...base.question!, min: 0, max: 10, nps: true } });
    expect(taps()).toHaveLength(11);
  });

  it('sends the tapped value as `{ value }`', () => {
    const onAnswer = vi.fn();
    mountIt(base, onAnswer);
    taps()[3].click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledWith({ value: 4 });
  });

  it('thanks the player at the reveal, with no score and no "no answer"', () => {
    mountIt({
      ...base,
      status: 'reveal',
      reveal: {
        index: 0,
        kind: 'scale',
        scored: false,
        correct: null,
        counts: [0, 0, 1, 1, 1],
        answered: 3,
        correctCount: 0,
        average: 4,
      },
      me: {
        ...base.me!,
        answered: true,
        result: { correct: null, gained: 0, streak: 0, answerMs: 900, choices: null },
      },
    } as unknown as GameState);
    expect(document.body.textContent).toContain(m.canaquiz_game_scale_sent());
    expect(document.body.textContent).not.toContain(m.canaquiz_game_poll_none());
  });
});
