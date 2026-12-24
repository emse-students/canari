// @vitest-environment happy-dom
/**
 * The projector's ordering question: during the question it shows the items in the SHUFFLED order only,
 * and the right order (the key) appears at the reveal and never before.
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

const question = {
  kind: 'ordering' as const,
  prompt: 'Oldest first',
  points: 1000,
  timeLimitSec: 20,
  items: ['Gamma', 'Alpha', 'Beta'],
};

function draw(game: GameState): void {
  const app = mount(ProjectorScreen, {
    target: document.body,
    props: { game, quizTitle: 'Quiz', fetchedAt: 0, joinHost: 'example.test' },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
}

describe('ProjectorScreen ordering', () => {
  it('shows the shuffled items and no key while the question is open', () => {
    draw({ ...fixture('question'), question, reveal: null });
    expect(document.querySelector('.orderl')).toBeNull();
    const shown = [...document.querySelectorAll('.pt')].map((e) => e.textContent?.trim());
    expect(shown).toEqual(['Gamma', 'Alpha', 'Beta']);
  });

  it('shows the right order, with its counts, at the reveal', () => {
    draw({
      ...fixture('question'),
      status: 'reveal',
      question,
      reveal: {
        index: 0,
        kind: 'ordering',
        scored: true,
        correct: [1, 2, 0],
        counts: [3, 2, 1],
        answered: 4,
        correctCount: 1,
      },
    });
    const rows = [...document.querySelectorAll('.orderl li')].map((e) => e.textContent?.trim());
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('Alpha');
    expect(rows[1]).toContain('Beta');
    expect(rows[2]).toContain('Gamma');
  });
});
