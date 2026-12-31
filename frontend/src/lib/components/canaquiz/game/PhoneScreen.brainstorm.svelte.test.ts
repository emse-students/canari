// @vitest-environment happy-dom
/**
 * The phone's brainstorm question: up to five ideas sent once as `{ ideas }`, then the player's own
 * ideas and a wait; no timer in the group step; in the vote step up to three groups sent as
 * `{ groups }`, a group only the player wrote takes no vote; at the reveal the top groups and the gain.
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
  question: { kind: 'brainstorm', prompt: 'Ideas for the party?', points: 0, timeLimitSec: 20 },
  reveal: null,
  ranking: null,
  brainstorm: { phase: 'collect' },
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
const type = (i: number, value: string) => {
  const box = document.querySelector<HTMLInputElement>(`#cq-idea-${i}`)!;
  box.value = value;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
};
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    b.textContent?.trim().startsWith(label)
  )!;

describe('collecting ideas on the phone', () => {
  it('offers five boxes of 100 characters and sends the typed ones as `{ ideas }`, trimmed', () => {
    const onAnswer = vi.fn();
    mountIt(base, onAnswer);
    expect(document.querySelectorAll('input.bs-idea, [id^="cq-idea-"]')).toHaveLength(5);
    expect(document.querySelector<HTMLInputElement>('#cq-idea-0')!.maxLength).toBe(100);
    type(0, '  Pizza night ');
    type(2, 'Karaoke');
    button(m.canaquiz_brainstorm_send_ideas()).click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledWith({ ideas: ['Pizza night', 'Karaoke'] });
  });

  it('sends nothing when every box is empty', () => {
    const onAnswer = vi.fn();
    mountIt(base, onAnswer);
    button(m.canaquiz_brainstorm_send_ideas()).click();
    flushSync();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('shows the player their own ideas once sent, and waits', () => {
    mountIt({
      ...base,
      brainstorm: { phase: 'collect', myIdeas: ['Pizza night', 'Karaoke'] },
      me: { ...base.me!, answered: true },
    } as GameState);
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_sent_title());
    expect(document.body.textContent).toContain('Pizza night');
    expect(document.querySelector('#cq-idea-0')).toBeNull();
  });
});

describe('the group step on the phone', () => {
  it('says the host is sorting, with no timer', () => {
    mountIt({
      ...base,
      closesAt: null,
      brainstorm: { phase: 'group' },
      me: { ...base.me!, answered: true },
    } as GameState);
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_group_phone());
    expect(document.querySelector('.pbar')).toBeNull();
  });
});

describe('voting on the phone', () => {
  const vote = {
    ...base,
    brainstorm: {
      phase: 'vote',
      choices: [
        { groupId: 0, text: 'Pizza night', ideaCount: 2, mine: false },
        { groupId: 2, text: 'Karaoke', ideaCount: 1, mine: true },
        { groupId: 3, text: 'Escape game', ideaCount: 1, mine: false },
        { groupId: 4, text: 'Hike', ideaCount: 1, mine: false },
        { groupId: 5, text: 'Quiz', ideaCount: 1, mine: false },
      ],
    },
  } as unknown as GameState;
  const choice = (id: number) => document.querySelector<HTMLButtonElement>(`[data-group="${id}"]`)!;

  it('sends the picked groups as `{ groups }`, three at most', () => {
    const onAnswer = vi.fn();
    mountIt(vote, onAnswer);
    for (const id of [0, 3, 4, 5]) {
      choice(id).click();
      flushSync();
    }
    button(m.canaquiz_brainstorm_send_votes()).click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledWith({ groups: [0, 3, 4] });
  });

  it('says one pick in the singular and several in the plural', () => {
    mountIt(vote);
    choice(0).click();
    flushSync();
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_vote_count_one({ max: 3 }));
    choice(3).click();
    flushSync();
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_vote_count({ n: 2, max: 3 }));
  });

  it('does not let a group only the player wrote take a vote', () => {
    const onAnswer = vi.fn();
    mountIt(vote, onAnswer);
    expect(choice(2).disabled).toBe(true);
    expect(button(m.canaquiz_brainstorm_send_votes()).disabled).toBe(true);
  });

  it('thanks the player once the votes are sent', () => {
    mountIt({ ...vote, me: { ...vote.me!, answered: true } } as GameState);
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_voted_title());
    expect(document.querySelector('[data-group]')).toBeNull();
  });
});

describe('the brainstorm reveal on the phone', () => {
  const reveal = {
    ...base,
    status: 'reveal',
    closesAt: null,
    reveal: {
      index: 0,
      kind: 'brainstorm',
      scored: false,
      correct: null,
      counts: [],
      answered: 3,
      correctCount: 0,
      brainstorm: {
        ideaCount: 4,
        groupCount: 2,
        top: [{ groupId: 0, text: 'Pizza night', votes: 2, ideaCount: 3 }],
      },
    },
    me: {
      ...base.me!,
      answered: true,
      result: { correct: null, gained: 1000, streak: 0, answerMs: null, choices: null },
    },
  } as unknown as GameState;

  it('lists the most voted groups and what the player gained', () => {
    mountIt(reveal);
    expect(document.body.textContent).toContain('Pizza night');
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_reveal_gained({ n: 1000 }));
  });

  it('says so when nobody earned anything', () => {
    mountIt({
      ...reveal,
      me: { ...reveal.me!, result: { ...reveal.me!.result!, gained: 0 } },
    } as GameState);
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_reveal_no_gain());
  });
});
