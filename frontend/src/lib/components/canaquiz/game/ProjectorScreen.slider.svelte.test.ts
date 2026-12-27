// @vitest-environment happy-dom
/**
 * The projector's slider question: while it is open only the range is announced; the right value and the
 * margin, with the bars of the answers, appear at the reveal and never before.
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
  kind: 'slider' as const,
  prompt: 'How many?',
  points: 1000,
  timeLimitSec: 20,
  min: 0,
  max: 99,
};

function draw(game: GameState): void {
  const app = mount(ProjectorScreen, {
    target: document.body,
    props: { game, quizTitle: 'Quiz', fetchedAt: 0, joinHost: 'example.test' },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
}

describe('ProjectorScreen slider', () => {
  it('announces the range and shows no bar and no value while the question is open', () => {
    draw({ ...fixture('question'), question, reveal: null });
    expect(document.querySelector('.sliderbars')).toBeNull();
    expect(document.body.textContent).toContain('0');
    expect(document.body.textContent).toContain('99');
  });

  it('draws a bar per bucket at the reveal, marking the ones inside the margin', () => {
    draw({
      ...fixture('question'),
      status: 'reveal',
      question,
      reveal: {
        index: 0,
        kind: 'slider',
        scored: true,
        correct: [42],
        counts: [0, 0, 0, 0, 3, 1, 0, 0, 0, 1],
        margin: 8,
        answered: 5,
        correctCount: 4,
      },
    });
    const bars = [...document.querySelectorAll('.sliderbars i')];
    expect(bars).toHaveLength(10);
    // 42 +- 8 = 34..50 -> buckets 3, 4 and 5
    expect(bars.map((b) => b.classList.contains('good'))).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
    expect(document.body.textContent).toContain('42');
  });
});
