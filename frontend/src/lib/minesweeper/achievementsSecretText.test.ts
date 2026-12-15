import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * THE TEXT OF A SECRET ACHIEVEMENT NEVER SHIPS IN THE BUNDLE (owner, 2026-12-15,
 * docs/wiki/decisions/2026-12-15/minesweeper-achievements-secret-text-lives-on-the-server.md). The server holds the
 * ids and the texts (`minesweeper.achievements.texts.ts`) and sends them once earned. This reads that file as TEXT
 * and fails if any secret id or any of its strings reaches the client messages or the client catalogue.
 */
const root = resolve(__dirname, '../../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

const serverTexts = read('apps/social-service/src/minesweeper/minesweeper.achievements.texts.ts');
const secretIds = [...serverTexts.matchAll(/^ {2}(\w+): \{$/gm)].map((m) => m[1]);
const secretStrings = [
  ...serverTexts.matchAll(/(?:label|criterion): ("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g),
].map((m) => m[1].slice(1, -1));

describe('the secret achievements stay on the server', () => {
  it('finds the four secret ones and their texts to guard', () => {
    expect(secretIds.sort()).toEqual(['insomniac', 'kamikaze', 'one_cell_left', 'shadow']);
    expect(secretStrings.length).toBe(16);
  });

  it.each(['frontend/messages/fr.json', 'frontend/messages/en.json'])(
    'names no secret id or text in %s',
    (file) => {
      const text = read(file);
      for (const id of secretIds) expect(text, `id ${id}`).not.toContain(`minesweeper_ach_${id}`);
      for (const s of secretStrings) expect(text, `text ${s}`).not.toContain(s);
    }
  );

  it('names no secret id or text in the client catalogue', () => {
    const text = read('frontend/src/lib/minesweeper/achievements.ts');
    // The catalogue's own documentation may say "secret"; it must not name one of the four ids or texts.
    for (const id of secretIds) expect(text, `id ${id}`).not.toMatch(new RegExp(`\\b${id}\\b`));
    for (const s of secretStrings) expect(text, `text ${s}`).not.toContain(s);
  });
});
