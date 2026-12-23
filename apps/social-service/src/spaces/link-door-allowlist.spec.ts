import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

/**
 * THE LINK DOOR HAS AN ALLOWLIST (lead, 2026-12-23, docs/wiki/decisions/2026-12-23/posts-open-by-link.md).
 *
 * `linkDoor: true` opens a post by its ID to any signed-in account its public admits. That is right
 * for a path that ACTS ON AN ID the reader holds, and wrong for a list, a count, an announcement or a
 * fan-out (which would show or push a post to someone never shown it). A new file passing it must be
 * added HERE, by a person who has read the decision's consumer table and classified the new path as
 * by-id: this fails otherwise, naming the decision.
 */
const ALLOWED = new Set([
  'spaces/reader-spaces.ts', // the predicate itself
  'posts/post-openable.ts', // the by-id gate
  'posts/posts.service.ts', // openVerdict, capabilities, reaction answer
  'posts/republications.service.ts', // an association republishes by id
  'posts/personal-republications.service.ts', // a carry-ask by id
  'moderation/moderation.service.ts', // a report by id
]);

const SRC = join(__dirname, '..');

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) out.push(path);
  }
  return out;
}

describe('the link door allowlist', () => {
  it('only the listed by-id files pass `linkDoor`', () => {
    const offenders = sources(SRC)
      .map((path) => path.slice(SRC.length + 1).replace(/\\/g, '/'))
      .filter((rel) => /\blinkDoor\b/.test(readFileSync(join(SRC, rel), 'utf8')))
      .filter((rel) => !ALLOWED.has(rel));
    if (offenders.length > 0) {
      throw new Error(
        `${offenders.join(', ')}: a file uses the link door without being allowlisted: classify it as BY-ID (not a list, count, announcement or fan-out) in docs/wiki/decisions/2026-12-23/posts-open-by-link.md, then add it to ALLOWED`
      );
    }
    expect(offenders).toEqual([]);
  });

  it('every allowlisted file still uses it (the list stays honest)', () => {
    const unused = [...ALLOWED].filter(
      (rel) => !/\blinkDoor\b/.test(readFileSync(join(SRC, rel), 'utf8'))
    );
    expect(unused).toEqual([]);
  });
});
