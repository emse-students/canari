// @vitest-environment happy-dom
/** THE ONE BADGE COMPONENT (owner, 2026-12-16): art by id or from the server, the family gradient from tokens, a lock for a locked secret. */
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
  document.querySelector<HTMLElement>('[data-testid="minesweeper-achievement-badge"]')!;

describe('the achievement badge', () => {
  it('draws the client art of a public id on its family gradient, from tokens only', () => {
    render({ id: 'film', colour: 'debut' });
    expect(badge().querySelector('svg')).not.toBeNull();
    expect(badge().style.background).toContain('--color-ach-fam-debut-a');
    expect(badge().style.background).not.toMatch(/#[0-9a-f]{3,6}/i);
  });

  it('draws the server art of an earned secret one', () => {
    render({ colour: 'secret', art: '<svg data-x="1"></svg>' });
    expect(badge().querySelector('svg[data-x="1"]')).not.toBeNull();
    expect(badge().style.background).toContain('--color-ach-secret-a');
  });

  it('greys a locked one, and draws the lock when there is no art at all', () => {
    render({ colour: 'secret', locked: true });
    expect(badge().classList.contains('ach-locked')).toBe(true);
    expect(badge().querySelector('svg')).not.toBeNull();
  });
});
