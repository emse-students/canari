import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { controlClass } from './controlClasses';

/**
 * NO FOCUS HIGHLIGHT ON A TEXT FIELD (owner, 2026-12-09): the caret is the signal. Keyboard focus
 * rings stay on buttons, links, tabs and toggles; this guard looks at text-entry elements only.
 */
const FOCUS_HIGHLIGHT = /(?:focus|focus-within|focus-visible):(?:ring|border|shadow|bg)[^\s'"`]*/;
const NON_TEXT = /type\s*=\s*["'](?:checkbox|radio|range|color|file|button|submit)["']/;

function svelteFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) svelteFiles(p, out);
    else if (p.endsWith('.svelte')) out.push(p);
  }
  return out;
}

/** Every `<input ...>` / `<textarea ...>` opening tag, ending at the first `>` outside quotes and braces. */
function openingTags(src: string): string[] {
  const tags: string[] = [];
  const start = /<(?:input|textarea)\b/gi;
  for (let m = start.exec(src); m; m = start.exec(src)) {
    let depth = 0;
    let quote = '';
    let i = m.index;
    for (; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    tags.push(src.slice(m.index, i + 1));
  }
  return tags;
}

describe('text fields carry no focus highlight', () => {
  it('no <input> / <textarea> tag in the app has a focus ring, border, shadow or fill class', () => {
    const offenders: string[] = [];
    for (const file of svelteFiles('src')) {
      const src = readFileSync(file, 'utf8');
      for (const tag of openingTags(src)) {
        if (NON_TEXT.test(tag)) continue;
        const hit = FOCUS_HIGHLIGHT.exec(tag);
        if (hit) offenders.push(`${file}: ${hit[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  }, 60_000);

  it('no wrapper highlights a field area with focus-within (a ring, border, shadow or fill)', () => {
    // The poster picker is a file chooser, not text entry: its keyboard ring is the one allowed.
    const allowed = new Set(['SpacePosterField.svelte']);
    const offenders: string[] = [];
    for (const file of svelteFiles('src')) {
      if (allowed.has(file.split(/[\\/]/).pop() ?? '')) continue;
      const hit = /focus-within:(?:ring|border|shadow|bg)[^\s'"`]*/.exec(
        readFileSync(file, 'utf8')
      );
      if (hit) offenders.push(`${file}: ${hit[0]}`);
    }
    expect(offenders).toEqual([]);
  }, 60_000);

  it('the shared control class (Input, Select) has no focus highlight, valid or invalid', () => {
    for (const invalid of [false, true]) {
      for (const quiet of [false, true]) {
        expect(controlClass(invalid, 'default', quiet)).not.toMatch(FOCUS_HIGHLIGHT);
      }
    }
  });

  it('the shared SearchRow field has no focus highlight', () => {
    const src = readFileSync('src/lib/components/search/SearchRow.svelte', 'utf8');
    const boxes = [...src.matchAll(/const (?:LINK|INPUT)_BOX =([^;]*);/gs)].map((x) => x[1]);
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(box).not.toMatch(FOCUS_HIGHLIGHT);
  });
});
