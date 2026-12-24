// @vitest-environment happy-dom
/**
 * The phone's ordering question: tapping the items one after the other builds the order, the answer
 * leaves once every item is placed (and not before), a placed item cannot be tapped twice, and "undo"
 * takes the last one back.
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
    kind: 'ordering',
    prompt: 'Oldest first',
    points: 1000,
    timeLimitSec: 20,
    items: ['Gamma', 'Alpha', 'Beta'],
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
const tile = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    b.textContent?.includes(text)
  )!;

describe('answering an ordering on the phone', () => {
  it('sends the positions in tap order once the last item is placed', () => {
    const onAnswer = vi.fn();
    mountIt(onAnswer);
    tile('Alpha').click();
    flushSync();
    tile('Beta').click();
    flushSync();
    expect(onAnswer).not.toHaveBeenCalled();
    tile('Gamma').click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith({ order: [1, 2, 0] });
  });

  it('does not take the same item twice, and undo gives the last one back', () => {
    const onAnswer = vi.fn();
    mountIt(onAnswer);
    tile('Alpha').click();
    flushSync();
    expect(tile('Alpha').disabled).toBe(true);
    tile(m.canaquiz_game_order_undo()).click();
    flushSync();
    expect(tile('Alpha').disabled).toBe(false);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('sends ONE answer when the last tile is tapped twice', () => {
    const onAnswer = vi.fn();
    mountIt(onAnswer);
    tile('Alpha').click();
    flushSync();
    tile('Beta').click();
    flushSync();
    const last = tile('Gamma');
    last.click();
    last.click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });
});
