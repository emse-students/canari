// @vitest-environment happy-dom
/**
 * The brainstorm reveal: "nobody voted" and "the authors win 1 000 points" must never be said together.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import BrainstormReveal from './BrainstormReveal.svelte';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

function draw(
  top: { groupId: number; text: string; votes: number; ideaCount: number }[],
  gained?: number
) {
  component = mount(BrainstormReveal, {
    target: document.body,
    props: { reveal: { ideaCount: 3, groupCount: 2, top }, gained },
  });
  flushSync();
  return document.body.textContent ?? '';
}

describe('BrainstormReveal copy', () => {
  it('says only that nobody voted, on the projector, when the top is empty', () => {
    const text = draw([]);
    expect(text).toContain(m.canaquiz_brainstorm_reveal_none());
    expect(text).not.toContain(m.canaquiz_brainstorm_reveal_hint());
  });

  it('promises the points on the projector once a group was voted', () => {
    const text = draw([{ groupId: 0, text: 'Pizza', votes: 2, ideaCount: 1 }]);
    expect(text).not.toContain(m.canaquiz_brainstorm_reveal_none());
    expect(text).toContain(m.canaquiz_brainstorm_reveal_hint());
  });

  it('tells a phone it gained nothing when nobody voted', () => {
    const text = draw([], 0);
    expect(text).toContain(m.canaquiz_brainstorm_reveal_no_gain());
    expect(text).not.toContain(m.canaquiz_brainstorm_reveal_hint());
  });
});
