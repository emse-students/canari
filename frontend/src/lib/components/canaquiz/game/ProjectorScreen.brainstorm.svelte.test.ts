// @vitest-environment happy-dom
/**
 * The projector's brainstorm: an invitation and the idea counter while ideas come in, the groups the
 * host is sorting, the vote's progress, then the most voted groups at the reveal.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));

import ProjectorScreen from './ProjectorScreen.svelte';
import { fixture } from '../../../../test/canaquizPreview/fixtures';
import type { GameState } from '$lib/canaquiz/gameTypes';
import { m } from '$lib/paraglide/messages';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const question = { kind: 'brainstorm' as const, prompt: 'Ideas?', points: 0, timeLimitSec: 30 };

function draw(game: GameState): void {
  const app = mount(ProjectorScreen, {
    target: document.body,
    props: { game, quizTitle: 'Quiz', fetchedAt: 0, joinHost: 'example.test' },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
}

describe('ProjectorScreen brainstorm', () => {
  it('invites the room to send ideas and counts them', () => {
    draw({
      ...fixture('question'),
      question,
      reveal: null,
      brainstorm: { phase: 'collect', ideaCount: 7 },
    } as GameState);
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_proj_collect());
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_proj_ideas({ n: 7 }));
  });

  it('lists the groups the host is sorting, hidden ideas left out', () => {
    draw({
      ...fixture('question'),
      question,
      reveal: null,
      closesAt: null,
      brainstorm: {
        phase: 'group',
        ideaCount: 3,
        groups: [
          {
            groupId: 0,
            ideas: [
              { ideaId: 'a', text: 'Rude', hidden: true },
              { ideaId: 'b', text: 'Pizza night', hidden: false },
              { ideaId: 'c', text: 'pizza night', hidden: false },
            ],
          },
          { groupId: 5, ideas: [{ ideaId: 'd', text: 'Hidden only', hidden: true }] },
        ],
      },
    } as GameState);
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_proj_group());
    const chips = document.querySelector('[data-testid="proj-groups"]')!.textContent!;
    expect(chips).toContain('Pizza night · 2');
    expect(chips).not.toContain('Rude');
    expect(chips).not.toContain('Hidden only');
  });

  it('shows the groups to vote for and how many voted', () => {
    draw({
      ...fixture('question'),
      question,
      reveal: null,
      answeredCount: 4,
      brainstorm: {
        phase: 'vote',
        choices: [{ groupId: 0, text: 'Pizza night', ideaCount: 2, mine: false }],
      },
    } as GameState);
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_proj_vote());
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_proj_voters({ n: 4 }));
    expect(document.body.textContent).toContain('Pizza night');
  });

  it('draws the most voted groups at the reveal, with no author', () => {
    draw({
      ...fixture('reveal-poll'),
      question,
      brainstorm: undefined,
      reveal: {
        index: 0,
        kind: 'brainstorm',
        scored: false,
        correct: null,
        counts: [],
        answered: 5,
        correctCount: 0,
        brainstorm: {
          ideaCount: 6,
          groupCount: 3,
          top: [{ groupId: 0, text: 'Pizza night', votes: 4, ideaCount: 2 }],
        },
      },
    } as GameState);
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_reveal_title());
    expect(document.body.textContent).toContain('Pizza night');
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_reveal_votes({ n: 4 }));
  });
});
