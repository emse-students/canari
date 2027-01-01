import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const page = (rel: string) => readFileSync(resolve(here, '../../routes', rel), 'utf8');

/**
 * The three game pages (host projector, member phone, guest phone) must each keep the screen on
 * through `GameScreenHold` and let it go on leaving. A page that drops the wiring dims mid-game.
 */
describe.each([
  ['host', 'canaquiz/game/[gameId]/+page.svelte'],
  ['member phone', 'canaquiz/play/+page.svelte'],
  ['guest phone', 'q/+page.svelte'],
])('the %s page keeps the screen on', (_name, rel) => {
  const source = page(rel);
  it('takes the hold from the game state and watches visibility', () => {
    expect(source).toContain("screenAwakeHolder('canaquiz')");
    expect(source).toContain('screenHold.watchVisibility()');
    expect(source).toContain('screenHold.sync(gameNeedsScreen(game))');
  });
  it('lets the screen go and stops watching when the page is destroyed', () => {
    const destroy = source.slice(source.indexOf('onDestroy(() => {'));
    expect(destroy).toContain('stopWatching();');
    expect(destroy).toContain('screenHold.sync(false);');
  });
  it('shows the offline notice only for a lost connection, never a refused pass', () => {
    expect(source).toMatch(/session\??\.offline/);
    expect(source).not.toMatch(
      /\{#if session\??\.failed\}<span|failure\}<\/p>\{:else if session\?\.failed/
    );
  });
});

it('the host stop goes through endThenLeave, so a refused end keeps the host on the game', () => {
  const host = page('canaquiz/game/[gameId]/+page.svelte');
  expect(host).toContain('endThenLeave(');
  expect(host).not.toMatch(/await command\(\(\) => endGame\(gameId\)\);\s*await goto/);
});

/**
 * The host page is its own scroll container: a full-screen place makes the shell's wrapper
 * overflow:hidden, so a page that relies on the shell cannot be scrolled by touch (read on a phone,
 * 2027-01-01). It also pays its own safe-area insets, and its bar wraps.
 */
describe('the host page layout on a phone', () => {
  const style = page('canaquiz/game/[gameId]/+page.svelte').split('<style>')[1];
  /** The whole block of the rule whose selector is EXACTLY `selector` (a line of its own), braces matched. */
  const rule = (selector: string): string => {
    const start = style.search(
      new RegExp(`^  ${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{`, 'm')
    );
    expect(start).toBeGreaterThanOrEqual(0);
    const open = style.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < style.length; i++) {
      if (style[i] === '{') depth++;
      if (style[i] === '}' && --depth === 0) return style.slice(open, i + 1);
    }
    throw new Error(`rule ended nowhere: ${selector}`);
  };

  it('scrolls by itself and reaches its content from the top', () => {
    const host = rule('.host');
    expect(host).toContain('height: 100dvh');
    expect(host).toContain('overflow-y: auto');
    expect(host).toContain('justify-content: safe center');
    expect(host).not.toContain('min-height');
  });

  it('keeps clear of the status bar, the gesture bar and the side cutouts', () => {
    const host = rule('.host');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      expect(host).toContain(`var(--safe-area-inset-${side}, 0px)`);
    }
  });

  it('wraps its bar and gives a notice a row of its own', () => {
    expect(rule('.bar')).toContain('flex-wrap: wrap');
    expect(style).toContain("[role='alert']");
    expect(style).toContain('flex: 1 0 100%');
  });
});
