// @vitest-environment happy-dom
/** ONE ACHIEVEMENT CARD (owner, 2026-12-16): a tap shows the date; an earned secret one has no condition line. */
import { describe, it, expect, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MinesweeperAchievementCard from './MinesweeperAchievementCard.svelte';
import { publicCard, secretCard, type AchievementCard } from '$lib/minesweeper/achievements';
import { m } from '$lib/paraglide/messages';

let component: ReturnType<typeof mount> | null = null;
function render(props: { card: AchievementCard | null }) {
  const target = document.createElement('ul');
  document.body.append(target);
  component = mount(MinesweeperAchievementCard, { target, props });
  flushSync();
}
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});
const dateLine = () => document.querySelector('[data-testid="minesweeper-achievement-date"]');

describe('the achievement card', () => {
  it('shows the condition and the tier chips, and the date only after a tap', () => {
    render({ card: publicCard('kachow', { tier: 2, earnedAt: '2026-12-15T10:00:00.000Z' }) });
    expect(document.body.textContent).toContain(m.minesweeper_ach_kachow_desc());
    expect(document.querySelectorAll('[data-earned]')).toHaveLength(3);
    expect(dateLine()).toBeNull();
    document.querySelector('button')!.click();
    flushSync();
    expect(dateLine()?.textContent).toContain(m.minesweeper_ach_earned_on({ date: '' }).trim());
  });

  it('says each tier chip state in words, not by colour alone', () => {
    render({ card: publicCard('kachow', { tier: 2, earnedAt: '2026-12-15T10:00:00.000Z' }) });
    const chips = [...document.querySelectorAll('[data-earned]')];
    expect(chips.map((c) => c.querySelector('.sr-only')?.textContent)).toEqual([
      m.minesweeper_ach_chip_earned(),
      m.minesweeper_ach_chip_earned(),
      m.minesweeper_ach_chip_locked(),
    ]);
  });

  it('says a locked one is not earned yet when tapped', () => {
    render({ card: publicCard('film') });
    expect(
      document.querySelector('[data-testid="minesweeper-achievement-locked-public"]')
    ).not.toBeNull();
    document.querySelector('button')!.click();
    flushSync();
    expect(dateLine()?.textContent).toContain(m.minesweeper_ach_not_earned());
  });

  it('shows an earned secret one as its image and name only', () => {
    render({
      card: secretCard({ id: 'hidden_one', tier: 0, label: 'Name', art: '<svg id="x"></svg>' }),
    });
    expect(document.body.textContent).toContain('Name');
    expect(document.querySelector('.block.text-xs')).toBeNull();
    expect(document.querySelector('svg#x')).not.toBeNull();
  });

  it('draws the generic placeholder for a locked secret, naming nothing', () => {
    render({ card: null });
    const li = document.querySelector('[data-testid="minesweeper-achievement-locked"]');
    expect(li?.textContent).toContain(m.minesweeper_ach_locked_title());
    expect(li?.getAttribute('data-achievement')).toBeNull();
  });
});
