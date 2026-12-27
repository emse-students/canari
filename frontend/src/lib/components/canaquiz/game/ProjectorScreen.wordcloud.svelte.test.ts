// @vitest-environment happy-dom
/**
 * The projector's word cloud: while the question is open it only waits for the phones; at the reveal
 * each word is drawn with a size that grows with how often it came, and a tap hides one word.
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

const question = { kind: 'word_cloud' as const, prompt: 'One word?', points: 0, timeLimitSec: 20 };
const reveal = {
  index: 0,
  kind: 'word_cloud' as const,
  scored: false,
  correct: null,
  counts: [],
  answered: 6,
  correctCount: 0,
  typed: [
    { text: 'lundi', count: 4, correct: false },
    { text: 'cafe', count: 1, correct: false },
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
const sizeOf = (word: string): number => {
  const span = [...document.querySelectorAll<HTMLElement>('.typedl.cloud span')].find((s) =>
    s.textContent?.includes(word)
  )!;
  return Number(span.dataset.size);
};

describe('ProjectorScreen word cloud', () => {
  it('shows no word while the question is open, only the invitation', () => {
    draw({ ...fixture('question'), question, reveal: null });
    expect(document.querySelector('.typedl')).toBeNull();
    expect(document.body.textContent).toContain(m.canaquiz_game_cloud_wait());
  });

  it('draws the more frequent word larger at the reveal', () => {
    draw({ ...fixture('question'), status: 'reveal', question, reveal });
    expect(sizeOf('lundi')).toBeGreaterThan(sizeOf('cafe'));
    expect(document.body.textContent).toContain(m.canaquiz_game_hint_cloud());
  });

  it('hides the word that is tapped, by its stored text', () => {
    const onHide = vi.fn();
    draw({ ...fixture('question'), status: 'reveal', question, reveal }, onHide);
    const btn = [...document.querySelectorAll<HTMLButtonElement>('.typedl.cloud button')].find(
      (b) => b.textContent?.includes('cafe')
    )!;
    btn.click();
    expect(onHide).toHaveBeenCalledExactlyOnceWith('cafe');
  });
});
