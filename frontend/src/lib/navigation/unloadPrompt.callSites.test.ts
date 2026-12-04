import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * EVERY "LEAVE THIS PAGE?" PROMPT GOES THROUGH `unloadPrompt.ts` (review of #4438), so a passing
 * computer's sign-out can never be held - or kept by "Stay" - by an editor's unsaved work. The browser
 * raises that prompt two ways, and each is pinned to its one allowed home:
 * - a `beforeunload` listener: only `unloadPrompt.ts` (which asks) and `utils/pageUnload.ts` (which
 *   only listens, and never asks);
 * - a `beforeNavigate` that cancels a navigation the browser carries out (`leave`, `willUnload`): only
 *   `unsavedChanges.ts`, which asks the gate. Any other `beforeNavigate` that cancels must step aside
 *   for an unloading navigation (`willUnload`).
 */
const SRC = join(process.cwd(), 'src');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|svelte)$/.test(name) && !/\.test\.ts$|\.test-helper\.ts$/.test(name)
      ? [path]
      : [];
  });
}

const files = sources(SRC).map((path) => ({
  path: relative(SRC, path).split(sep).join('/'),
  text: readFileSync(path, 'utf8'),
}));

describe('the unload prompt has one gate', () => {
  it('a `beforeunload` listener lives only in unloadPrompt.ts and pageUnload.ts', () => {
    const listening = files
      .filter((f) => /addEventListener\(\s*['"]beforeunload|onbeforeunload/.test(f.text))
      .map((f) => f.path);
    expect(listening.sort()).toEqual(['lib/navigation/unloadPrompt.ts', 'lib/utils/pageUnload.ts']);
  });

  it('pageUnload.ts only listens: it never asks for the prompt', () => {
    const pageUnload = files.find((f) => f.path === 'lib/utils/pageUnload.ts')!;
    expect(pageUnload.text).not.toMatch(/preventDefault|returnValue\s*=/);
  });

  it('only unsavedChanges.ts cancels an unloading navigation, and it asks the gate', () => {
    const cancelling = files.filter(
      (f) => /beforeNavigate/.test(f.text) && /\.cancel\(\)/.test(f.text)
    );
    for (const f of cancelling) {
      if (f.path === 'lib/navigation/unsavedChanges.ts') {
        expect(f.text).toMatch(/if \(!unloadPromptAllowed\(\)\) return;/);
      } else {
        // It must let an unloading navigation through before it cancels anything.
        expect(f.text, f.path).toMatch(/willUnload/);
      }
    }
    expect(cancelling.map((f) => f.path)).toContain('lib/navigation/unsavedChanges.ts');
  });
});
