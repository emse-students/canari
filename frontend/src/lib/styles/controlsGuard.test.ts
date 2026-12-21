/**
 * THE CONTROLS GUARD: a screen does not hand-build a button, a select or a text field.
 *
 * WHY (owner, 2026-11-07): *"les boutons ne sont pas alignes, ont des hauteurs differentes et des
 * styles differents. Il faudrait rendre toute l'application homogene et coherente."* One admin row
 * held a select, a yellow button and a black-bordered button, three heights and three styles - each
 * one correct where it stood, which is exactly how 285 files drifted apart. The decision was
 * "mandatory components plus a test": `ui/Button`, `ui/Input` (the text field) and `ui/Select`
 * (`ui/Picker` under it) are the only things allowed to draw those three, and THIS file is the test.
 * The convention itself: docs/wiki/frontend/controls.md.
 *
 * WHAT IT COUNTS. A `<button>`, a `<select>`, and a text-like `<input>` (see `rawControls.ts`) in
 * any `.svelte` file (and a `<button` inside a `.ts` / `.js` string) outside `src/lib/components/ui/`, where the primitives live.
 *
 * IT IS ABSOLUTE (2026-12-21): the stock of 285 files was drained zone by zone and the list that
 * recorded it is gone, so there is nothing to add a file to. A screen that draws one fails here, and
 * the answer is `ui/Button`, `ui/Select` or `ui/Input`, never an exception.
 *
 * It is a vitest file and therefore already part of `bun run test` / `make test-frontend`; no
 * workflow was added for it (CLAUDE.md: four visible workflows, deliberately).
 */
import { describe, expect, it } from 'vitest';
import { sourceFiles } from '../../test/sourceTree';
import { rawControlsIn, totalRawControls, type RawControlCounts } from './rawControls';

/** Where the primitives live and may draw what the rest of the app may not. */
const PRIMITIVES_DIR = 'src/lib/components/ui/';

/** `.ts` / `.js` are scanned too: a `<button` inside a string is a button drawn by hand. */
const SCANNED = ['svelte', 'ts', 'js'];

/** The raw controls of every screen file, by path; files with none are absent. */
function scan(): Record<string, RawControlCounts> {
  const found: Record<string, RawControlCounts> = {};
  for (const file of sourceFiles({ under: 'src', extensions: SCANNED, tests: 'exclude' })) {
    if (file.path.startsWith(PRIMITIVES_DIR)) continue;
    const counts = rawControlsIn(file.text);
    if (totalRawControls(counts) > 0) found[file.path] = counts;
  }
  return found;
}

describe('rawControlsIn', () => {
  it('counts a button, a select and a text field, and nothing else', () => {
    const counts = rawControlsIn(
      '<button class="x">a</button><select></select><input type="text" /><input />' +
        '<input type="checkbox" /><input type="file" /><input type="range" />'
    );
    expect(counts).toEqual({ button: 1, select: 1, input: 2 });
  });

  it('reads past a `>` inside an attribute expression', () => {
    // The old `[^>]*` reading ended this tag at `=>`, saw no `type`, and counted a checkbox.
    const counts = rawControlsIn('<input onchange={(e) => go(e)} type="checkbox" />');
    expect(counts.input).toBe(0);
  });

  it('is not tripped by a comment describing the rule', () => {
    const counts = rawControlsIn(
      '<!-- <button> -->\n<script>\n// <select>\n/* <input> */\n</script>'
    );
    expect(totalRawControls(counts)).toBe(0);
  });

  it('counts the spellings that draw a button without being `<button>`', () => {
    const counts = rawControlsIn(
      '<input type="submit" /><input type="button" value="x" />' +
        '<svelte:element this="button" /><svelte:element this="div" />' +
        'const html = \'<button class="x">\';'
    );
    expect(counts).toEqual({ button: 4, select: 0, input: 0 });
  });

  it('does not take `<Button` or `<Input` for a raw tag', () => {
    expect(totalRawControls(rawControlsIn('<Button>a</Button><Input /><Select />'))).toBe(0);
  });
});

describe('the controls guard', () => {
  it('reads the tree it thinks it is reading', () => {
    // A scan that walked nothing would pass the assertion below.
    expect(
      sourceFiles({ under: 'src', extensions: ['svelte'], tests: 'exclude' }).length
    ).toBeGreaterThan(300);
  });

  it('lets no file outside ui/ hand-build a button, a select or a text field', () => {
    const offenders = Object.entries(scan()).map(
      ([path, c]) => `${path}: ${c.button} button, ${c.select} select, ${c.input} input`
    );
    expect(
      offenders,
      'These files draw a button, select or text field by hand. Use ui/Button, ui/Select or ui/Input ' +
        '(docs/wiki/frontend/controls.md). There is no list to add a file to.'
    ).toEqual([]);
  });
});
