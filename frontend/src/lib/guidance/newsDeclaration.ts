/**
 * THE ONE READING OF "IS A WHAT'S-NEW DECLARED FOR THIS VERSION", shared by `guideNews.test.ts` (which
 * judges the tree on main and on every pull request) and `.github/scripts/news-gate.mjs` (which
 * judges a version BEFORE the release bump moves `frontend/package.json` to it). Two readings would
 * one day disagree, and the disagreement is the defect: main went red three times because the bump
 * moved the version first and only the test knew a news was owed.
 *
 * Pure on purpose (no svelte, no `$lib` alias, no fs): bun runs it from the gate, vitest from the test.
 */

/** `1.6.4-alpha.3` -> `1-6-4`: the version a what's-new id must name. */
export const baseVersionId = (v: string): string => v.replace(/-.*$/, '').replaceAll('.', '-');

/** `1.6.4-alpha.3` -> `1.6.4`. */
export const baseVersion = (v: string): string => v.replace(/-.*$/, '');

/** The version the store notes are written for: the `version: X.Y.Z` first line of store/whats-new.txt. */
export const storeNotesVersion = (notes: string): string | null =>
  /^version:\s*(\S+)\s*$/m.exec(notes)?.[1] ?? null;

/**
 * The problem a declared news (or NO_NEWS_FOR) has with a version, or null when it matches. One
 * function so the real check, its mutation proof and the release gate run the same code.
 */
export function newsMismatch(
  ids: string[],
  noNewsFor: string | null,
  version: string
): string | null {
  const base = `whats-new-${baseVersionId(version)}`;
  if (ids.length === 0) return noNewsFor === version ? null : `no news declared for ${version}`;
  return ids.every((id) => id.replace(/-mail$/, '') === base) ? null : `stale news for ${version}`;
}

/**
 * The what's-new ids and NO_NEWS_FOR declared in the SOURCE of the guides (the gate cannot import
 * them: they pull svelte and the message catalogue). A what's-new is the only guide whose id starts
 * `whats-new-`; `NO_NEWS_FOR` is the one exported constant in guides/index.ts.
 */
export function declaredNewsFromSource(
  guideSources: string[],
  indexSource: string
): { ids: string[]; noNewsFor: string | null } {
  const ids = guideSources.flatMap((src) =>
    [...src.matchAll(/\bid:\s*'(whats-new-[0-9a-z-]+)'/g)].map((m) => m[1])
  );
  const noNewsFor = /export const NO_NEWS_FOR[^=]*=\s*'([^']+)'/.exec(indexSource)?.[1] ?? null;
  return { ids: [...new Set(ids)].sort(), noNewsFor };
}

/**
 * Everything a first pre-release of `version` owes, as one list of problems (empty = go): a news
 * (or NO_NEWS_FOR) naming the base version, and store notes whose first line names it too. Each
 * message says exactly what to write.
 */
export function newsGateProblems(input: {
  version: string;
  ids: string[];
  noNewsFor: string | null;
  storeNotes: string;
}): string[] {
  const base = baseVersion(input.version);
  const problems: string[] = [];
  if (newsMismatch(input.ids, input.noNewsFor, base) !== null) {
    problems.push(
      `no what's-new names ${base}: add a guide with id 'whats-new-${baseVersionId(base)}' ` +
        `(frontend/src/lib/guidance/guides/) or set NO_NEWS_FOR = '${base}' in guides/index.ts ` +
        `(declared: ids [${input.ids.join(', ')}], NO_NEWS_FOR ${input.noNewsFor ?? 'null'})`
    );
  }
  const notes = storeNotesVersion(input.storeNotes);
  if (notes !== base) {
    problems.push(
      `store/whats-new.txt names ${notes ?? 'no version'}, not ${base}: its first line must be ` +
        `"version: ${base}"`
    );
  }
  return problems;
}
