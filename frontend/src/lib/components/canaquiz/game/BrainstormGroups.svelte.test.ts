// @vitest-environment happy-dom
/**
 * The host's group step: every group with its ideas, a hide toggle per idea, and a "move to" list of the
 * other groups (a group of its own only for an idea that shares its group).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import BrainstormGroups from './BrainstormGroups.svelte';
import { m } from '$lib/paraglide/messages';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

const groups = [
  {
    groupId: 0,
    ideas: [
      { ideaId: 'a', text: 'Pizza night', hidden: false },
      { ideaId: 'b', text: 'pizza night', hidden: true },
    ],
  },
  { groupId: 4, ideas: [{ ideaId: 'c', text: 'Karaoke', hidden: false }] },
];

function draw(onMove = vi.fn(), onHide = vi.fn(), disabled = false) {
  component = mount(BrainstormGroups, {
    target: document.body,
    props: { groups, onMove, onHide, disabled },
  });
  flushSync();
  return { onMove, onHide };
}
const hideButtons = () => [
  ...document.querySelectorAll<HTMLButtonElement>('[data-testid="idea-hide"]'),
];
const moves = () => [...document.querySelectorAll<HTMLSelectElement>('[data-testid="idea-move"]')];

describe('BrainstormGroups', () => {
  it('lists every group with its ideas and marks a hidden one', () => {
    draw();
    expect(document.querySelectorAll('article')).toHaveLength(2);
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_group_title({ n: 2 }));
    expect(document.body.textContent).toContain(m.canaquiz_brainstorm_idea_hidden());
  });

  it('hides a shown idea and shows a hidden one again', () => {
    const { onHide } = draw();
    hideButtons()[0].click();
    hideButtons()[1].click();
    expect(onHide).toHaveBeenNthCalledWith(1, 'a', true);
    expect(onHide).toHaveBeenNthCalledWith(2, 'b', false);
  });

  it('moves an idea to another group', () => {
    const { onMove } = draw();
    const select = moves()[0];
    select.value = '4';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onMove).toHaveBeenCalledWith('a', 4);
  });

  it('moves an idea to a group of its own, offered only when its group holds several', () => {
    const { onMove } = draw();
    const options = (s: HTMLSelectElement) => [...s.options].map((o) => o.value);
    expect(options(moves()[0])).toContain('own');
    expect(options(moves()[2])).not.toContain('own');
    const select = moves()[0];
    select.value = 'own';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onMove).toHaveBeenCalledWith('a', null);
  });

  it('ignores the placeholder option and disables every control while a command runs', () => {
    const { onMove } = draw(vi.fn(), vi.fn(), true);
    const select = moves()[0];
    select.value = '';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onMove).not.toHaveBeenCalled();
    expect(hideButtons().every((b) => b.disabled)).toBe(true);
    expect(moves().every((s) => s.disabled)).toBe(true);
  });
});
