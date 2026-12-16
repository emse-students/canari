// @vitest-environment happy-dom
/**
 * The projector's live answer counter agrees in number with its count: "1 réponse", never
 * "1 réponses" (dev reading, 1.11.0-alpha.4, 2026-12-16), the same rule as the lobby's player count.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));

import ProjectorScreen from './ProjectorScreen.svelte';
import { fixture } from '../../../../test/canaquizPreview/fixtures';
import { m } from '$lib/paraglide/messages';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

/** The counter's text on the host's question screen with `answeredCount` answers in. */
function counterWith(answeredCount: number): string {
  document.body.innerHTML = '';
  const game = { ...fixture('question'), answeredCount, reveal: null };
  const app = mount(ProjectorScreen, {
    target: document.body,
    props: { game, quizTitle: 'Quiz', fetchedAt: 0, joinHost: 'example.test' },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  const cells = [...document.body.querySelectorAll('.cnt')];
  return cells.map((c) => c.textContent?.trim() ?? '').join(' | ');
}

describe('ProjectorScreen answer counter', () => {
  it('says one answer in the singular', () => {
    expect(counterWith(1)).toBe(`1${m.canaquiz_game_answers_count_one()}`);
  });

  it('says two answers in the plural', () => {
    expect(counterWith(2)).toBe(`2${m.canaquiz_game_answers_count()}`);
  });

  it('keeps the singular for no answer yet, like the player count', () => {
    expect(counterWith(0)).toBe(`0${m.canaquiz_game_answers_count_one()}`);
  });
});
