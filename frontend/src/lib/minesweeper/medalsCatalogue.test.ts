import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACHIEVEMENT_ART, ACHIEVEMENT_FAMILY } from './achievementArt';
import { PUBLIC_ACHIEVEMENT_IDS, publicCard, secretCard } from './achievements';
import { withMedalDefaults } from './api';

/**
 * THE 37 DRAWINGS ARE PINNED (owner, 2026-12-19, the validated sheet of 2026-12-17): 28 public ones in the client table,
 * the 9 secret ones in the server's, each the family disc and one drawing, every colour a token that `app.css` defines,
 * never a hex. A medal added to the catalogue without its drawing, or drawn with a colour the theme lacks, fails here.
 */
const root = resolve(__dirname, '../../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
const css = read('frontend/src/app.css');
const serverCatalogue = read('apps/social-service/src/minesweeper/minesweeper.achievements.ts');
const serverArt = read('apps/social-service/src/minesweeper/minesweeper.achievements.art.ts');

const catalogue = [
  ...serverCatalogue.matchAll(/def\('(\w+)', '\w+'(?:, (\d+))?(?:, (true))?\)/g),
].map((m) => ({ id: m[1], tiers: Number(m[2] ?? 0), secret: m[3] === 'true' }));
const secretArt = Object.fromEntries(
  [...serverArt.matchAll(/^ {2}(\w+):\s*'(<svg(?:[^'\\]|\\.)*)'/gm)].map((m) => [m[1], m[2]])
);
const tokensOf = (svg: string) => [...svg.matchAll(/var\((--color-[\w-]+)\)/g)].map((m) => m[1]);

describe('the 37 medals', () => {
  it('are 28 public and 9 secret, and the client draws exactly the public ones', () => {
    expect(catalogue.length).toBe(37);
    const secret = catalogue.filter((d) => d.secret).map((d) => d.id);
    expect(secret.length).toBe(9);
    expect(Object.keys(secretArt).sort()).toEqual([...secret].sort());
    const pub = catalogue.filter((d) => !d.secret).map((d) => d.id);
    expect([...PUBLIC_ACHIEVEMENT_IDS].sort()).toEqual([...pub].sort());
    expect(Object.keys(ACHIEVEMENT_ART).sort()).toEqual([...pub].sort());
    expect(Object.keys(ACHIEVEMENT_FAMILY).sort()).toEqual([...pub].sort());
  });

  it('keep the id of "You\'ll be back", which the server judges', () => {
    expect(ACHIEVEMENT_ART.youllbeback).toBeDefined();
    expect(catalogue.some((d) => d.id === 'youllbeback')).toBe(true);
  });

  it.each([...Object.entries(ACHIEVEMENT_ART), ...Object.entries(secretArt)])(
    'draws %s on a disc, with tokens only',
    (_id, svg) => {
      expect(svg.startsWith('<svg viewBox="0 0 64 64"')).toBe(true);
      expect(svg).toMatch(/fill:url\(#ach-disc-\w+\)/);
      expect(svg).not.toMatch(/(?:fill|stroke|stop-color)="#/i);
      expect(svg).not.toMatch(/#[0-9a-f]{3,8}\b(?!\))/i);
      for (const token of tokensOf(svg)) {
        expect(css, `${token} is defined in app.css`).toContain(`${token}:`);
      }
    }
  );

  it('gives the tiered medals a ring by tier, a single level the navy one, and a secret the violet one', () => {
    const tiered = catalogue.filter((d) => d.tiers > 0).map((d) => d.id);
    expect(tiered.sort()).toEqual(['brain', 'gamble', 'infinity', 'kachow']);
    const at = (id: string, tier: number) => publicCard(id, { tier, earnedAt: null })?.ring;
    expect(at('kachow', 1)).toBe('bronze');
    expect(at('kachow', 2)).toBe('silver');
    expect(at('kachow', 3)).toBe('gold');
    expect(publicCard('kachow')?.ring).toBe('bronze');
    expect(at('film', 0)).toBe('unique');
    expect(secretCard({ id: 'x', tier: 0, label: 'n', art: '<svg/>' })?.ring).toBe('secret');
  });
});

describe('a view from an older server', () => {
  it('is the same view with no strip, nothing hidden and no figure', () => {
    const old = { earned: [], lockedSecrets: 9, total: 37 };
    expect(withMedalDefaults(old)).toEqual({
      ...old,
      strip: [],
      chosen: false,
      masked: [],
      rarity: {},
    });
  });

  it('keeps what a current server sent', () => {
    const view = {
      earned: [],
      lockedSecrets: 1,
      total: 37,
      strip: ['film'],
      chosen: true,
      masked: ['back'],
      rarity: { film: 3 },
    };
    expect(withMedalDefaults(view)).toEqual(view);
  });
});
