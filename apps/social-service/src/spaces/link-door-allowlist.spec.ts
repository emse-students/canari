import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

/**
 * THE LINK DOOR HAS AN ALLOWLIST, PER CALL SITE (lead, 2026-12-23,
 * docs/wiki/decisions/2026-12-23/posts-open-by-link.md).
 *
 * `linkDoor` opens a post by its ID to any signed-in account its public admits. That is right for a
 * path that ACTS ON AN ID the reader holds, and wrong for a list, a count, an announcement or a
 * fan-out (which would show or push a post to someone never shown it). A new call site must be added
 * HERE, as `file::function`, by a person who has read the decision's consumer table and classified
 * the new path as by-id: this fails otherwise, naming the decision. It is per FUNCTION, not per file:
 * a new list query inside `posts.service.ts` is a new offender even though the file is listed.
 *
 * A call site is a line that PASSES the option (`linkDoor: true`, `linkDoor: opened`, a spread of
 * it), not the places that declare or read it (`linkDoor?:`, `opts.linkDoor !== true`).
 */
const ALLOWED_SITES = new Set([
  'posts/post-openable.ts::readPostOpenVerdict', // the by-id gate itself
  'posts/posts.service.ts::readerVisibleIds', // capability: what a moderator may act on
  'posts/posts.service.ts::grantFreeVisibleIds', // capability: canVote / canRepublish, as the write accepts
  'posts/posts.service.ts::personalRequestContext', // capability: canRequestRepublication
  'posts/posts.service.ts::openVerdict', // getById, assertVisible, assertMayVote, comments
  'posts/posts.service.ts::serveReactionsTo', // the answer of the ADD route
  'posts/republications.service.ts::assertVisibleTo', // an association republishes by id
  'posts/personal-republications.service.ts::assertVisibleWithoutGrant', // a carry-ask by id
  'moderation/moderation.service.ts::assertOpenableBy', // a report by id
]);

/** Files that declare or implement the option, not pass it. */
const DECLARING = new Set(['spaces/reader-spaces.ts']);

const SRC = join(__dirname, '..');

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) out.push(path);
  }
  return out;
}

const METHOD = /^ {2}(?:private |public |protected )?(?:async )?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\(/;
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return']);
const FUNCTION = /^(?:export )?(?:async )?function (\w+)/;

/**
 * Whether a line PASSES the option, whatever its value spelling (`linkDoor: true`, `linkDoor: allow`,
 * `linkDoor:` with the value on the next line, the shorthand `linkDoor,` / `{ linkDoor }`). Not a
 * pass: a declaration (`linkDoor?:`, `linkDoor: boolean`), a read (`opts.linkDoor`), an explicit off
 * (`linkDoor: false` / `undefined`).
 */
function passesLinkDoor(line: string): boolean {
  const named = /(?<![.\w])linkDoor\b(?!\?)\s*(?:[:,}]|$)/.test(line);
  return named && !/(?<![.\w])linkDoor\s*:\s*(?:false|undefined|boolean)\b/.test(line);
}

/** `file::function` of every line that passes the option. */
function callSites(): Map<string, number> {
  const found = new Map<string, number>();
  for (const path of sources(SRC)) {
    const rel = path.slice(SRC.length + 1).replace(/\\/g, '/');
    if (DECLARING.has(rel)) continue;
    const lines = readFileSync(path, 'utf8').split('\n');
    let current = '(top level)';
    lines.forEach((line) => {
      const m = METHOD.exec(line) ?? FUNCTION.exec(line);
      if (m && !KEYWORDS.has(m[1])) current = m[1];
      const code = line.trim();
      if (code.startsWith('*') || code.startsWith('//') || code.startsWith('/*')) return;
      if (!passesLinkDoor(line)) return;
      const key = `${rel}::${current}`;
      found.set(key, (found.get(key) ?? 0) + 1);
    });
  }
  return found;
}

describe('the link door allowlist', () => {
  it('only the listed by-id call sites pass `linkDoor`', () => {
    const offenders = [...callSites().keys()].filter((k) => !ALLOWED_SITES.has(k));
    if (offenders.length > 0) {
      throw new Error(
        `${offenders.join(', ')}: a call site passes the link door without being allowlisted: classify it as BY-ID (not a list, count, announcement or fan-out) in docs/wiki/decisions/2026-12-23/posts-open-by-link.md, then add it to ALLOWED_SITES`
      );
    }
    expect(offenders).toEqual([]);
  });

  it('recognises every spelling of a pass, and nothing else', () => {
    const passes = [
      '    linkDoor: true,',
      '    linkDoor: allow,',
      '    linkDoor:',
      '  { linkDoor }',
      '    linkDoor,',
      '    linkDoor: opts.linkDoor === true,',
    ];
    const notPasses = [
      '  linkDoor?: boolean;',
      '  linkDoor: boolean;',
      '    if (opts.linkDoor) {',
      '    linkDoor: false,',
      '    linkDoor: undefined,',
      '    const linkDoorSql = x;',
    ];
    expect(passes.filter((l) => !passesLinkDoor(l))).toEqual([]);
    expect(notPasses.filter((l) => passesLinkDoor(l))).toEqual([]);
  });

  it('every allowlisted call site still passes it (the list stays honest)', () => {
    const present = callSites();
    const stale = [...ALLOWED_SITES].filter((k) => !present.has(k));
    expect(stale).toEqual([]);
  });
});
