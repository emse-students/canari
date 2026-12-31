// @vitest-environment happy-dom
/**
 * The host's group step: every group with its ideas, a hide toggle per idea, and a "move to" list of the
 * other groups (a group of its own only for an idea that shares its group).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import BrainstormGroups from './BrainstormGroups.svelte';
import { m } from '$lib/paraglide/messages';
import { adoptTransitionAnimations } from '../../../../test/adoptTransitionAnimations';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

afterAll(adoptTransitionAnimations());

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
const moves = () => [...document.querySelectorAll<HTMLElement>('[data-testid="idea-move"]')];
const trigger = (i: number) => moves()[i].querySelector<HTMLButtonElement>('button')!;
/** Opens the move list of one idea and returns its option buttons. */
async function openMove(i: number): Promise<HTMLButtonElement[]> {
  trigger(i).click();
  await tick();
  flushSync();
  return [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
}
const pick = (options: HTMLButtonElement[], label: string) =>
  options.find((o) => o.textContent?.includes(label))!.click();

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

  it('moves an idea to another group', async () => {
    const { onMove } = draw();
    pick(await openMove(0), 'Karaoke');
    expect(onMove).toHaveBeenCalledWith('a', 4);
  });

  it('moves an idea to a group of its own, offered only when its group holds several', async () => {
    const { onMove } = draw();
    const own = m.canaquiz_brainstorm_idea_move_own();
    const first = await openMove(0);
    expect(first.map((o) => o.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining(own)])
    );
    pick(first, own);
    expect(onMove).toHaveBeenCalledWith('a', null);
  });

  it('offers no group of its own to the only idea of a group', async () => {
    draw();
    const options = await openMove(2);
    expect(
      options.some((o) => o.textContent?.includes(m.canaquiz_brainstorm_idea_move_own()))
    ).toBe(false);
  });

  it('disables every control while a command runs', () => {
    const { onMove } = draw(vi.fn(), vi.fn(), true);
    expect(onMove).not.toHaveBeenCalled();
    expect(hideButtons().every((b) => b.disabled)).toBe(true);
    expect(moves().every((s) => s.querySelector('button')!.disabled)).toBe(true);
  });
});
