// @vitest-environment happy-dom
/** THE END-OF-GAME BANNER (owner, 2026-12-15): what the game unlocked, highest tier each, nothing when nothing. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MinesweeperAchievementBanner from './MinesweeperAchievementBanner.svelte';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;
function render(unlocked: { id: string; tier: number; label?: string; art?: string }[]) {
  component = mount(MinesweeperAchievementBanner, { target: document.body, props: { unlocked } });
  flushSync();
}
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});
const banner = () => document.querySelector('[data-testid="minesweeper-achievement-banner"]');

describe('the minesweeper achievement banner', () => {
  it('draws nothing when the game unlocked nothing', () => {
    render([]);
    expect(banner()).toBeNull();
  });

  it('names one unlocked achievement', () => {
    render([{ id: 'film', tier: 0 }]);
    expect(banner()?.textContent).toContain(m.minesweeper_ach_banner_one());
    expect(banner()?.textContent).toContain(m.minesweeper_ach_film_name());
  });

  it('announces a gold win once, not with the bronze and silver it also holds', () => {
    render([
      { id: 'kachow', tier: 1 },
      { id: 'kachow', tier: 2 },
      { id: 'kachow', tier: 3 },
      { id: 'film', tier: 0 },
    ]);
    expect(banner()?.textContent).toContain(m.minesweeper_ach_banner_many());
    expect(banner()?.querySelectorAll('li')).toHaveLength(2);
  });

  it('announces an earned secret one by its name, with no condition line', () => {
    render([{ id: 'hidden_one', tier: 0, label: 'Name from the server', art: '<svg></svg>' }]);
    expect(banner()?.textContent).toContain('Name from the server');
    expect(banner()?.querySelectorAll('li span span')).toHaveLength(0);
    expect(
      banner()?.querySelector('[data-testid="minesweeper-achievement-badge"] svg')
    ).not.toBeNull();
  });

  it('ignores an id this build does not know', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    render([{ id: 'from_the_future', tier: 0 }]);
    expect(banner()).toBeNull();
  });
});
