// @vitest-environment happy-dom
/**
 * The projector's open answers: while the question is open it only waits for the phones; at the reveal
 * each answer is a card, and a tap hides one answer.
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

const question = {
  kind: 'open_answer' as const,
  prompt: 'Your view?',
  points: 0,
  timeLimitSec: 20,
};
const reveal = {
  index: 0,
  kind: 'open_answer' as const,
  scored: false,
  correct: null,
  counts: [],
  answered: 6,
  correctCount: 0,
  typed: [
    { text: 'Monday is fine by me', count: 2, correct: false },
    { text: 'Too early', count: 1, correct: false },
  ],
};

function draw(game: GameState, onHideText?: (t: string) => void): void {
  const app = mount(ProjectorScreen, {
    target: document.body,
    props: { game, quizTitle: 'Quiz', fetchedAt: 0, joinHost: 'example.test', onHideText },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
}
describe('ProjectorScreen open answers', () => {
  it('shows no answer while the question is open, only the invitation', () => {
    draw({ ...fixture('question'), question, reveal: null });
    expect(document.querySelector('.typedl')).toBeNull();
    expect(document.body.textContent).toContain(m.canaquiz_game_open_wait());
  });

  it('lists each answer as a card at the reveal, with the unscored hint', () => {
    draw({ ...fixture('question'), status: 'reveal', question, reveal });
    const cards = [...document.querySelectorAll('.typedl.openl span')];
    expect(cards.map((c) => c.textContent?.trim())).toEqual(['Monday is fine by me', 'Too early']);
    expect(document.body.textContent).toContain(m.canaquiz_game_hint_open());
  });

  it('hides the answer that is tapped, by its stored text', () => {
    const onHide = vi.fn();
    draw({ ...fixture('question'), status: 'reveal', question, reveal }, onHide);
    const btn = [...document.querySelectorAll<HTMLButtonElement>('.typedl.openl button')].find(
      (b) => b.textContent?.includes('Too early')
    )!;
    btn.click();
    expect(onHide).toHaveBeenCalledExactlyOnceWith('Too early');
  });

  it('draws no card when nobody answered', () => {
    draw({ ...fixture('question'), status: 'reveal', question, reveal: { ...reveal, typed: [] } });
    expect(document.querySelector('.typedl')).toBeNull();
  });
});
