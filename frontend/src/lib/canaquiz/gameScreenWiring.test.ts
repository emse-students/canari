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
