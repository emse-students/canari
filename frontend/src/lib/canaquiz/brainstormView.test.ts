import { describe, expect, it } from 'vitest';
import {
  answeredOf,
  cleanIdeas,
  groupCards,
  phoneStep,
  toggleVote,
  MAX_IDEAS,
} from './brainstormView';
import { hostNext } from './gameView';
import { parseGameState } from './gameWire';
import type { BrainstormState, GameState } from './gameTypes';

const game = (brainstorm: BrainstormState | undefined, answered = false): GameState =>
  ({
    status: 'question',
    question: { kind: 'brainstorm', prompt: 'Ideas?', points: 0, timeLimitSec: 30 },
    brainstorm,
    me: { playerId: 'p', name: 'A', answered, removed: false, result: null },
  }) as unknown as GameState;

describe('the step a phone draws', () => {
  it('follows the server step and the caller answered flag', () => {
    expect(phoneStep(game({ phase: 'collect' }))).toBe('collect');
    expect(phoneStep(game({ phase: 'collect', myIdeas: ['a'] }, true))).toBe('collected');
    expect(phoneStep(game({ phase: 'group' }, true))).toBe('group');
    expect(phoneStep(game({ phase: 'vote', choices: [] }))).toBe('vote');
    expect(phoneStep(game({ phase: 'vote', choices: [] }, true))).toBe('voted');
  });

  it('is null outside an open brainstorm', () => {
    expect(phoneStep({ ...game({ phase: 'collect' }), status: 'reveal' })).toBeNull();
    expect(phoneStep(game(undefined))).toBeNull();
    expect(
      phoneStep({
        ...game({ phase: 'collect' }),
        question: { kind: 'poll' },
      } as unknown as GameState)
    ).toBeNull();
  });
});

describe('the ideas a phone sends', () => {
  it('trims, drops blanks and repeats, and keeps five at most', () => {
    expect(cleanIdeas([' A  b ', 'a B', '', '  ', 'C'])).toEqual(['A b', 'C']);
    expect(cleanIdeas(['1', '2', '3', '4', '5', '6', '7'])).toHaveLength(MAX_IDEAS);
  });

  it('leaves out an idea over 100 characters, counted in code points', () => {
    expect(cleanIdeas(['x'.repeat(101)])).toEqual([]);
    expect(cleanIdeas(['🍕'.repeat(100)])).toHaveLength(1);
  });
});

describe('the votes a phone picks', () => {
  it('toggles a group and stops at three', () => {
    let picked: number[] = [];
    for (const g of [1, 2, 3, 4]) picked = toggleVote(picked, g, true);
    expect(picked).toEqual([1, 2, 3]);
    expect(toggleVote(picked, 2, true)).toEqual([1, 3]);
  });

  it('refuses a group only the voter wrote, but lets a pick be taken back', () => {
    expect(toggleVote([], 5, false)).toEqual([]);
    expect(toggleVote([5], 5, false)).toEqual([]);
  });
});

describe('the host group list', () => {
  const groups = [
    {
      groupId: 0,
      ideas: [
        { ideaId: 'a', text: 'Pizza', hidden: true },
        { ideaId: 'b', text: 'pizza night', hidden: false },
      ],
    },
    { groupId: 3, ideas: [{ ideaId: 'c', text: 'Karaoke', hidden: false }] },
  ];

  it('labels a group by its first shown idea and offers every other group as a target', () => {
    const cards = groupCards(groups);
    expect(cards.map((c) => c.label)).toEqual(['pizza night', 'Karaoke']);
    expect(cards[0].targets).toEqual([
      { groupId: 3, label: 'Karaoke' },
      { groupId: null, label: '' },
    ]);
  });

  it('offers no group of its own to a lone idea', () => {
    expect(groupCards(groups)[1].targets).toEqual([{ groupId: 0, label: 'pizza night' }]);
  });

  it('skips an empty group', () => {
    expect(groupCards([{ groupId: 1, ideas: [] }])).toEqual([]);
  });
});

describe('the host button', () => {
  const at = (phase: BrainstormState['phase']) => hostNext(game({ phase }));
  it('names the next step of the question and sends from=question and the step it saw', () => {
    expect(at('collect')).toEqual({ from: 'question', phase: 'collect', label: 'group' });
    expect(at('group')).toEqual({ from: 'question', phase: 'group', label: 'vote' });
    expect(at('vote')).toEqual({ from: 'question', phase: 'vote', label: 'reveal' });
  });
});

describe('the wire', () => {
  it('keeps the brainstorm block of a state as the server sent it', () => {
    const parsed = parseGameState({
      gameId: 'g',
      status: 'question',
      mode: 'projector_phones',
      isHost: true,
      index: 0,
      questionCount: 1,
      serverNow: '2026-12-31T10:00:00.000Z',
      openedAt: null,
      closesAt: null,
      question: null,
      reveal: null,
      ranking: null,
      access: { guestsAllowed: false, pseudonyms: false, joinsClosed: false },
      characters: {},
      me: null,
      brainstorm: { phase: 'group', ideaCount: 1, groups: [{ groupId: 0, ideas: [] }] },
    });
    expect(parsed.brainstorm?.phase).toBe('group');
    expect(parsed.closesAt).toBeNull();
    expect(answeredOf({ answeredCount: undefined })).toBe(0);
  });
});
