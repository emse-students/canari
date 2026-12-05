import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withoutAnyComments } from '$lib/styles/markupSources';

/**
 * EVERY "LEAVE THIS PAGE?" PROMPT GOES THROUGH `unloadPrompt.ts` (review of #4438), so a passing
 * computer's sign-out can never be held - or kept by "Stay" - by an editor's unsaved work. The browser
 * raises that prompt two ways, and {@link promptBypasses} refuses each outside its one home:
 * - a `beforeunload` listener, in any spelling (`addEventListener`, `onbeforeunload`, the legacy
 *   `<svelte:window on:beforeunload>`): only `unloadPrompt.ts` (which asks) and `utils/pageUnload.ts`
 *   (which only listens, and never asks). A listener whose event name is NOT a plain string literal
 *   (a template literal, a variable) in a file that mentions unloading is refused too: its name
 *   cannot be read;
 * - a `beforeNavigate` that cancels: every `cancel()` - `nav.cancel()` or a destructured `cancel` -
 *   must come after a GUARD in code (comments do not count): `if (!unloadPromptAllowed()) return`, or
 *   an `if (... willUnload ...) return` that lets an unloading navigation through.
 * The scan covers `src` (tests excepted), `src/app.html` and `static/**\/*.js`; its self-tests feed it
 * each bypass shape.
 */
const ROOT = process.cwd();

/** The two files a `beforeunload` listener may live in. */
const LISTENER_HOMES = ['src/lib/navigation/unloadPrompt.ts', 'src/lib/utils/pageUnload.ts'];

/** Code without its comments (line, block, HTML), so a word in a comment proves nothing. */
const code = withoutAnyComments;

/** A guard that withholds the browser's prompt before a `cancel()`. */
const GUARD =
  /if\s*\(\s*!\s*unloadPromptAllowed\(\)\s*\)\s*return\b|if\s*\([^;{]*(?<![!\w.])(?:\w+\.)?willUnload\b[^;{]*\)\s*return\b/;

/** Why `text` (at `path`, from the frontend root) could raise the prompt outside the gate; empty when it cannot. */
function promptBypasses(path: string, text: string): string[] {
  const src = code(text);
  const found: string[] = [];
  const home = LISTENER_HOMES.includes(path);
  if (
    !home &&
    (/addEventListener\(\s*['"`]beforeunload/.test(src) ||
      /\bonbeforeunload\b/.test(src) ||
      /\bon:beforeunload\b/.test(src))
  ) {
    found.push('a beforeunload listener outside unloadPrompt.ts');
  }
  if (!home && /unload/i.test(text) && /addEventListener\((?!\s*['"][\w:-]*['"])/.test(src)) {
    found.push(
      'an event listener whose name is not a plain string literal, in a file about unloading'
    );
  }
  if (/beforeNavigate/.test(src)) {
    const cancel = /\bcancel\s*\(\s*\)/g;
    for (let m = cancel.exec(src); m; m = cancel.exec(src)) {
      const start = src.lastIndexOf('beforeNavigate', m.index);
      if (start < 0 || !GUARD.test(src.slice(start, m.index))) {
        found.push('a beforeNavigate cancel() with no guard before it');
      }
    }
  }
  return found;
}

function sources(dir: string, keep: RegExp): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path, keep);
    return keep.test(name) && !/\.test\.ts$|\.test-helper\.ts$/.test(name) ? [path] : [];
  });
}

const files = [
  ...sources(join(ROOT, 'src'), /\.(ts|js|svelte)$/),
  join(ROOT, 'src/app.html'),
  ...sources(join(ROOT, 'static'), /\.js$/),
]
  .filter((path) => existsSync(path))
  .map((path) => ({
    path: relative(ROOT, path).split(sep).join('/'),
    text: readFileSync(path, 'utf8'),
  }));

describe('the unload prompt has one gate', () => {
  it('no file raises it outside the gate', () => {
    const bypasses = files.flatMap((f) =>
      promptBypasses(f.path, f.text).map((r) => `${f.path}: ${r}`)
    );
    expect(bypasses).toEqual([]);
  });

  it('the scan reads the app shell and the static scripts too', () => {
    expect(files.map((f) => f.path)).toContain('src/app.html');
  });

  it('pageUnload.ts only listens: it never asks for the prompt', () => {
    const pageUnload = files.find((f) => f.path === 'src/lib/utils/pageUnload.ts')!;
    expect(code(pageUnload.text)).not.toMatch(/preventDefault|returnValue\s*=/);
  });

  it('the two prompting sites still go through the gate', () => {
    const read = (p: string) => code(files.find((f) => f.path === p)!.text);
    expect(read('src/lib/navigation/unsavedChanges.ts')).toMatch(
      /if \(!unloadPromptAllowed\(\)\) return;/
    );
    expect(read('src/routes/admin/carte/[id]/+page.svelte')).toMatch(/promptBeforeUnload\(\)/);
  });
});

describe('the scanner refuses every bypass shape (self-test)', () => {
  const refused = (text: string, path = 'src/routes/x/+page.svelte') =>
    expect(promptBypasses(path, text), text).not.toEqual([]);
  const accepted = (text: string, path = 'src/routes/x/+page.svelte') =>
    expect(promptBypasses(path, text), text).toEqual([]);

  it('a beforeunload listener, in every spelling', () => {
    refused(`window.addEventListener('beforeunload', (e) => e.preventDefault());`);
    refused('window.addEventListener(`beforeunload`, ask);');
    refused(`window.onbeforeunload = () => '';`);
    refused(`<svelte:window onbeforeunload={ask} />`);
    refused(`<svelte:window on:beforeunload={ask} />`);
    refused(`<script>window.addEventListener("beforeunload", ask)</script>`, 'src/app.html');
    refused(`addEventListener('beforeunload', ask);`, 'static/sw-helper.js');
  });

  it('an event name that cannot be read, in a file about unloading', () => {
    refused('const ev = `before${"unload"}`; window.addEventListener(ev, ask);');
    refused('const name = "beforeunload"; window.addEventListener(name, ask);');
    refused('window.addEventListener(`before${x}`, ask); // unload');
    refused('window.addEventListener(\n  name,\n  ask\n); // unload');
  });

  it('a beforeNavigate cancel() with no guard, however it is spelt', () => {
    refused(`beforeNavigate((nav) => { nav.cancel(); });`);
    refused(`beforeNavigate(({ cancel }) => cancel());`);
    refused(`beforeNavigate(({ cancel, willUnload }) => { cancel(); });`);
    // The word in a comment is not a guard.
    refused(
      `beforeNavigate((nav) => {\n  // willUnload is handled elsewhere\n  nav.cancel();\n});`
    );
    // A guard that lets ONLY unloads through is the opposite of one.
    refused(`beforeNavigate((nav) => { if (!nav.willUnload) return; nav.cancel(); });`);
    // A guard AFTER the cancel guards nothing.
    refused(`beforeNavigate((nav) => { nav.cancel(); if (nav.willUnload) return; });`);
  });

  it('accepts the guarded shapes', () => {
    accepted(
      `beforeNavigate((nav) => { if (!dirty || nav.willUnload || !nav.to) return; nav.cancel(); });`
    );
    accepted(`beforeNavigate(({ cancel, willUnload }) => { if (willUnload) return; cancel(); });`);
    accepted(`beforeNavigate((nav) => { if (!unloadPromptAllowed()) return; nav.cancel(); });`);
    accepted(`window.addEventListener('pagehide', flush); // on unload`);
    accepted(`signal.addEventListener(\n  'abort',\n  stop\n); // unload`);
    accepted(`window.addEventListener('beforeunload', ask);`, 'src/lib/navigation/unloadPrompt.ts');
  });
});
