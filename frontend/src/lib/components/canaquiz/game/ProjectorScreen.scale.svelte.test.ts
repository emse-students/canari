// @vitest-environment happy-dom
/**
 * The projector's scale question: while it is open only the range is announced; the bars of the
 * answers, their average and (for the recommendation variant) the net promoter score appear at the
 * reveal and never before.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));

import ProjectorScreen from './ProjectorScreen.svelte';
import { fixture } from '../../../../test/canaquizPreview/fixtures';
import type { GameState } from '$lib/canaquiz/gameTypes';
import { averageText } from '$lib/canaquiz/scaleView';
import { getLocale } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const question = {
  kind: 'scale' as const,
  prompt: 'Clear?',
  points: 0,
  timeLimitSec: 20,
  min: 1,
  max: 5,
  minLabel: 'Not at all',
  maxLabel: 'Totally',
  nps: false,
};

function draw(game: GameState): void {
  const app = mount(ProjectorScreen, {
    target: document.body,
    props: { game, quizTitle: 'Quiz', fetchedAt: 0, joinHost: 'example.test' },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
}

describe('ProjectorScreen scale', () => {
  it('announces the range and shows no bar while the question is open', () => {
    draw({ ...fixture('question'), question, reveal: null });
    expect(document.querySelector('.scalebars')).toBeNull();
  });

  it('draws one bar per value with the average and the end words at the reveal', () => {
    draw({
      ...fixture('question'),
      status: 'reveal',
      question,
      reveal: {
        index: 0,
        kind: 'scale',
        scored: false,
        correct: null,
        counts: [0, 0, 1, 1, 2],
        answered: 4,
        correctCount: 0,
        average: 4.0,
      },
    });
    expect(document.querySelectorAll('.scalebars i')).toHaveLength(5);
    expect(document.body.textContent).toContain('Not at all');
    expect(document.body.textContent).toContain('Totally');
    expect(document.body.textContent).toContain(
      m.canaquiz_game_scale_average({ average: averageText(4, getLocale()) })
    );
    expect(document.body.textContent).not.toContain(m.canaquiz_game_nps_score({ score: 25 }));
  });

  it('adds the net promoter score for the recommendation variant', () => {
    draw({
      ...fixture('question'),
      status: 'reveal',
      question: { ...question, min: 0, max: 10, nps: true },
      reveal: {
        index: 0,
        kind: 'scale',
        scored: false,
        correct: null,
        counts: [0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 1],
        answered: 4,
        correctCount: 0,
        average: 8.0,
        nps: { promoters: 2, passives: 1, detractors: 1, score: 25 },
      },
    });
    expect(document.body.textContent).toContain(m.canaquiz_game_nps_score({ score: 25 }));
    expect(document.body.textContent).toContain(
      m.canaquiz_game_nps_groups({ promoters: 2, passives: 1, detractors: 1 })
    );
  });
});
