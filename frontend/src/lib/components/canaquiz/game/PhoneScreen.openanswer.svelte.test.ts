// @vitest-environment happy-dom
/**
 * The phone's open-answer question: a text box labelled for an answer (long, 250 characters), one answer
 * `{ text }`, nothing sent for an empty box; at the reveal, the player is told the answer is on the big
 * screen and is shown no score (an open answer is unscored).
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
  question: { kind: 'open_answer', prompt: 'Your view?', points: 0, timeLimitSec: 20 },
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
const field = () => document.querySelector<HTMLInputElement>('#cq-typed')!;
const send = () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === m.canaquiz_game_send()
  )!;

describe('answering an open question on the phone', () => {
  it('asks for an answer, with the 250 characters limit on the box', () => {
    mountIt(base);
    expect(document.querySelector('label[for="cq-typed"]')?.textContent?.trim()).toBe(
      m.canaquiz_game_open_label()
    );
    expect(field().maxLength).toBe(250);
  });

  it('sends the typed text as `{ text }`, trimmed', () => {
    const onAnswer = vi.fn();
    mountIt(base, onAnswer);
    field().value = '  a long and sincere answer ';
    field().dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    send().click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledWith({ text: 'a long and sincere answer' });
  });

  it('sends nothing for an empty box', () => {
    const onAnswer = vi.fn();
    mountIt(base, onAnswer);
    send().click();
    flushSync();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('tells the player who answered that the answer is on the big screen, with no score', () => {
    mountIt({
      ...base,
      status: 'reveal',
      reveal: {
        index: 0,
        kind: 'open_answer',
        scored: false,
        correct: null,
        counts: [],
        answered: 3,
        correctCount: 0,
      },
      me: {
        ...base.me!,
        answered: true,
        result: { correct: null, gained: 0, streak: 0, answerMs: 900, choices: null },
      },
    } as unknown as GameState);
    expect(document.body.textContent).toContain(m.canaquiz_game_open_sent());
    expect(document.body.textContent).not.toContain(m.canaquiz_game_poll_none());
  });
});
