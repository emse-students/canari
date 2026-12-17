import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * THE NAME AND THE PICTURE OF A SECRET ACHIEVEMENT NEVER SHIP IN THE BUNDLE (owner, 2026-12-15 and 2026-12-16,
 * docs/wiki/decisions/2026-12-15/minesweeper-achievements-secret-text-lives-on-the-server.md). The server holds the
 * ids, the names (`minesweeper.achievements.texts.ts`) and the art (`minesweeper.achievements.art.ts`) and sends
 * them once earned. This reads those files as TEXT and fails if any secret id, name or picture reaches the client
 * messages, the client catalogue or the client art table - and checks that the colour tokens the server art uses
 * exist in `app.css`, since the art is drawn by the client's theme.
 */
const root = resolve(__dirname, '../../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

const serverTexts = read('apps/social-service/src/minesweeper/minesweeper.achievements.texts.ts');
const serverArt = read('apps/social-service/src/minesweeper/minesweeper.achievements.art.ts');
const secretIds = [...serverTexts.matchAll(/^ {2}(\w+): \{$/gm)].map((m) => m[1]);
const secretStrings = [
  ...serverTexts.matchAll(/label: ("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g),
].map((m) => m[1].slice(1, -1));
/** A name as a whole word: a two-letter name must not match inside "catalogue". */
const asWord = (name: string) => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, (c) => '\\' + c);
  return new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'u');
};

const secretArt = [...serverArt.matchAll(/'(<svg(?:[^'\\]|\\.)*)'/g)].map((m) => m[1]);

/** The client files a secret must not appear in: the catalogue and the art table (the declare events name FACTS, not ids). */
const clientSources = [
  'frontend/src/lib/minesweeper/achievements.ts',
  'frontend/src/lib/minesweeper/achievementArt.ts',
];

describe('the secret achievements stay on the server', () => {
  it('finds the nine secret ones, their names and their art to guard', () => {
    expect([...secretIds].sort()).toEqual([
      'ban',
      'chief',
      'lounes',
      'midi',
      'og',
      'paris',
      'super8',
      'tchao',
      'trap',
    ]);
    // One name per language and id.
    expect(secretStrings.length).toBe(18);
    expect(secretArt.length).toBe(9);
  });

  it.each(['frontend/messages/fr.json', 'frontend/messages/en.json'])(
    'names no secret id, name or picture in %s',
    (file) => {
      const text = read(file);
      for (const id of secretIds)
        expect(text, `id ${id}`).not.toMatch(new RegExp(`minesweeper_ach_${id}_`));
      for (const s of secretStrings) expect(text, `text ${s}`).not.toMatch(asWord(s));
      for (const art of secretArt) expect(text, 'a secret picture').not.toContain(art);
    }
  );

  it.each(clientSources)('names no secret id, name or picture in %s', (file) => {
    const text = read(file);
    for (const id of secretIds) expect(text, `id ${id}`).not.toMatch(new RegExp(`\\b${id}\\b`));
    for (const s of secretStrings) expect(text, `text ${s}`).not.toMatch(asWord(s));
    for (const art of secretArt) expect(text, 'a secret picture').not.toContain(art);
  });

  it('draws the server art with colour tokens that exist in app.css', () => {
    const css = read('frontend/src/app.css');
    const used = new Set(
      [...serverArt.matchAll(/var\((--color-(?:ach|pic)-[\w-]+)\)/g)].map((m) => m[1])
    );
    expect(used.size).toBeGreaterThan(0);
    for (const token of used) expect(css, `token ${token}`).toContain(`${token}:`);
  });
});
