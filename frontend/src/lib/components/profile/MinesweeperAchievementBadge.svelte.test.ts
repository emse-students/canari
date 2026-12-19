// @vitest-environment happy-dom
/** THE ONE MEDAL COMPONENT (owner, 2026-12-19): a ring that says what kind of medal it is, the art inside it, tokens only. */
import { describe, it, expect, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MinesweeperAchievementBadge from './MinesweeperAchievementBadge.svelte';

let component: ReturnType<typeof mount> | null = null;
function render(props: Record<string, unknown>) {
  component = mount(MinesweeperAchievementBadge, { target: document.body, props });
  flushSync();
}
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});
const badge = () =>
  document.querySelector<SVGElement>('[data-testid="minesweeper-achievement-badge"]')!;

describe('the achievement medal', () => {
  it('draws the client art of a public id inside a ring, from tokens only', () => {
    render({ id: 'film', ring: 'unique' });
    expect(badge().getAttribute('data-ring')).toBe('unique');
    expect(badge().querySelectorAll('svg').length).toBe(1);
    expect(badge().innerHTML).toContain('--color-ach-ring-unique-0');
    expect(badge().innerHTML).not.toMatch(/#[0-9a-f]{3,6}/i);
  });

  it.each(['bronze', 'silver', 'gold', 'unique', 'secret'] as const)(
    'gives a %s ring its own gradient',
    (ring) => {
      render({ id: 'kachow', ring });
      expect(badge().getAttribute('data-ring')).toBe(ring);
      expect(badge().innerHTML).toContain(`url(#ach-ring-${ring})`);
      expect(badge().innerHTML).toContain(`--color-ach-ring-${ring}-2`);
    }
  );

  it('draws the server art of an earned secret one', () => {
    render({ ring: 'secret', art: '<svg data-x="1"></svg>' });
    expect(badge().querySelector('svg[data-x="1"]')).not.toBeNull();
    expect(badge().getAttribute('data-ring')).toBe('secret');
  });

  it('greys a medal still to earn', () => {
    render({ id: 'film', locked: true });
    expect(badge().classList.contains('ach-locked')).toBe(true);
  });

  it('draws a dashed placeholder with no art for a secret nobody has earned', () => {
    render({ mystery: true, id: 'film' });
    expect(badge().getAttribute('data-ring')).toBe('mystery');
    expect(badge().querySelectorAll('svg').length).toBe(0);
    expect(badge().innerHTML).toContain('stroke-dasharray');
  });
});
