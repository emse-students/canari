// @vitest-environment happy-dom
/** THE END-OF-GAME BANNER (owner, 2026-12-15): what the win unlocked, highest tier each, nothing when nothing. */
import { describe, it, expect, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MinesweeperAchievementBanner from './MinesweeperAchievementBanner.svelte';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;
function render(unlocked: { id: string; tier: number }[]) {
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
  it('draws nothing when the win unlocked nothing', () => {
    render([]);
    expect(banner()).toBeNull();
  });

  it('names one unlocked achievement', () => {
    render([{ id: 'pacifist', tier: 0 }]);
    expect(banner()?.textContent).toContain(m.minesweeper_ach_banner_one());
    expect(banner()?.textContent).toContain(m.minesweeper_ach_pacifist_name());
  });

  it('announces a gold win once, not with the bronze and silver it also holds', () => {
    render([
      { id: 'speed', tier: 1 },
      { id: 'speed', tier: 2 },
      { id: 'speed', tier: 3 },
      { id: 'flawless', tier: 0 },
    ]);
    expect(banner()?.textContent).toContain(m.minesweeper_ach_banner_many());
    expect(banner()?.querySelectorAll('li')).toHaveLength(2);
    expect(banner()?.textContent).toContain(m.minesweeper_ach_speed_desc({ minutes: '3' }));
    expect(banner()?.textContent).not.toContain(m.minesweeper_ach_speed_desc({ minutes: '10' }));
  });

  it('ignores an id this build does not know', () => {
    render([{ id: 'from_the_future', tier: 0 }]);
    expect(banner()).toBeNull();
  });
});
