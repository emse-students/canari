// @vitest-environment happy-dom
/** ONE ACHIEVEMENT CARD (owner, 2026-12-16): a tap shows the date; an earned secret one has no condition line. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

/**
 * The earned tier chip is the accent FILL, so its text is `on-accent` (the app's token for ink on yellow), never white
 * (reading of 1.11.1-alpha.1: white on yellow was hard to read). The ratio is computed from the REAL tokens of
 * `app.css` in both themes, WCAG 1.4.3: 4.5:1.
 */
describe('the earned tier chip contrast', () => {
  const css = readFileSync(resolve(__dirname, '../../../app.css'), 'utf8');
  const darkAt = css.indexOf(":root[data-theme='dark'] {");
  const rgbOf = (name: string, from: number): [number, number, number] => {
    const hit = new RegExp(String.raw`--${name}:\s*#([0-9a-fA-F]{6})`).exec(css.slice(from));
    if (!hit) throw new Error(`token --${name} not found`);
    const n = parseInt(hit[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const lum = (rgb: number[]) => {
    const [r, g, b] = rgb.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  it('writes the earned chip in on-accent ink, and white nowhere', () => {
    render({ card: publicCard('kachow', { tier: 1, earnedAt: '2026-12-15T10:00:00.000Z' }) });
    const earned = document.querySelector('[data-earned="true"]')!;
    expect(earned.classList.contains('bg-accent')).toBe(true);
    expect(earned.classList.contains('text-on-accent')).toBe(true);
    expect(earned.classList.contains('text-white')).toBe(false);
  });

  it.each([
    ['light', 0],
    ['dark', darkAt],
  ])('on-accent ink on the accent fill is at least 4.5:1 in %s', (_theme, from) => {
    expect(ratio(rgbOf('on-accent', from), rgbOf('accent', from))).toBeGreaterThanOrEqual(4.5);
  });

  it('white on the light accent is below 4.5:1, which is why it was replaced', () => {
    expect(ratio([255, 255, 255], rgbOf('accent', 0))).toBeLessThan(4.5);
  });
});
