/**
 * THE INPUT SIBLING GUARD: nothing absolutely positioned sits beside a `<Input`.
 *
 * WHY (Mi 9T reading of 1.10.3-alpha.5): the share sheet's search field lost its magnifier. The
 * markup was `<div class="relative"><Search class="absolute ..."/><Input /></div>`, but `ui/Input`
 * wraps its `<input>` in its OWN `relative` div, a positioned element that paints later than a
 * positioned sibling and so covered the icon. Per-site `z-10` would have worked and would have been
 * the band-aid the next call site forgets; the field takes `leading` / `trailing` snippets instead,
 * drawn inside its own wrapper with the room reserved (docs/wiki/frontend/controls.md).
 *
 * WHAT IT READS: every `.svelte` file outside `ui/`, as a stream of tags with a parent stack. An
 * `<Input` fails when a SIBLING element (same parent, before or after) wears `absolute` in its own
 * opening tag. Only `ui/Input.svelte` is excluded: it is where the pair is drawn, on purpose.
 */
import { describe, expect, it } from 'vitest';
import { sourceFiles } from '../../test/sourceTree';
import { withoutComments } from './markupSources';

const VOID = new Set(['input', 'img', 'br', 'hr', 'meta', 'link', 'source', 'path', 'circle']);

interface Tag {
  name: string;
  text: string;
  kind: 'open' | 'close' | 'self';
  parent: number;
}

/** The opening/closing tags of a template in order, `script` and `style` bodies removed, with each tag's parent. */
function tagsOf(source: string): Tag[] {
  // Stripped until stable: one pass can leave a block that a removal itself stitched together.
  let body = source;
  for (let previous = ''; previous !== body;) {
    previous = body;
    body = body.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '');
  }
  const tags: Tag[] = [];
  const stack: number[] = [];
  let i = 0;
  while (i < body.length) {
    const m = /^<(\/?)([A-Za-z][\w:.-]*)/.exec(body.slice(i, i + 80));
    if (body[i] !== '<' || !m) {
      i += 1;
      continue;
    }
    // Read to the closing `>` that is outside quotes and `{...}` expressions.
    let j = i + m[0].length;
    let depth = 0;
    let quote = '';
    for (; j < body.length; j += 1) {
      const c = body[j];
      if (quote) {
        if (c === quote) quote = '';
      } else if (depth === 0 && (c === '"' || c === "'")) quote = c;
      else if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      else if (c === '>' && depth === 0) break;
    }
    const text = body.slice(i, j + 1);
    const name = m[2];
    if (m[1]) {
      while (stack.length && tags[stack[stack.length - 1]].name !== name) stack.pop();
      stack.pop();
      tags.push({ name, text, kind: 'close', parent: stack.length ? stack[stack.length - 1] : -1 });
    } else {
      const self = text.endsWith('/>') || VOID.has(name);
      tags.push({
        name,
        text,
        kind: self ? 'self' : 'open',
        parent: stack.length ? stack[stack.length - 1] : -1,
      });
      if (!self) stack.push(tags.length - 1);
    }
    i = j + 1;
  }
  return tags;
}

/** Whether an opening tag carries `absolute` as a whole class token (not `not-absolute`, `[&_x]:absolute`). */
function wearsAbsolute(tagText: string): boolean {
  return /(?:^|[\s"'`{])absolute(?=[\s"'`}>/])/.test(tagText);
}

/** Whether an opening tag carries `relative` as a whole class token. */
function wearsRelative(tagText: string): boolean {
  return /(?:^|[\s"'`{])relative(?=[\s"'`}>/])/.test(tagText);
}

/**
 * The `<Input` tags of `source` that have an absolutely positioned element as a sibling of the Input
 * OR of any ancestor of it, up to (and including the children of) the nearest `relative` container:
 * the icon beside `<div {@attach fromAction(focusInput)}><Input/></div>` is covered just the same.
 */
export function inputsWithAbsoluteSibling(source: string): string[] {
  const tags = tagsOf(withoutComments(source));
  const bad: string[] = [];
  tags.forEach((tag, idx) => {
    if (tag.name !== 'Input' || tag.kind === 'close') return;
    let node = idx;
    for (;;) {
      const level = node;
      const sibling = tags.find(
        (o, k) =>
          k !== level &&
          o.kind !== 'close' &&
          o.parent === tags[level].parent &&
          wearsAbsolute(o.text)
      );
      if (sibling) {
        bad.push(sibling.text.replace(/\s+/g, ' ').slice(0, 90));
        return;
      }
      const parent = tags[level].parent;
      // Climb only through a bare WRAPPER of the Input (its parent has no other element child): that
      // is the old SearchRow shape. The nearest `relative` container is the positioning context, so
      // nothing above it matters; and a big container holding an overlay panel elsewhere is not a
      // wrapper of the field.
      if (parent < 0 || wearsRelative(tags[parent].text)) return;
      const children = tags.filter((o) => o.parent === parent && o.kind !== 'close').length;
      if (children !== 1) return;
      node = parent;
    }
  });
  return bad;
}

describe('inputsWithAbsoluteSibling', () => {
  it('catches the share sheet shape: an icon before the Input', () => {
    const src = `<div class="relative"><Search class="absolute left-3" /><Input class="x" /></div>`;
    expect(inputsWithAbsoluteSibling(src)).toHaveLength(1);
  });

  it('catches a button after the Input, even a multi-line one', () => {
    const src = `<div class="relative"><Input bind:value />
      {#if value}<Button
        class="absolute right-1"
        onclick={() => (value = '')}
      ><X /></Button>{/if}</div>`;
    expect(inputsWithAbsoluteSibling(src)).toHaveLength(1);
  });

  it('catches the old SearchRow shape: the icon beside a wrapper of the Input', () => {
    const src = `<div class="relative"><Search class="absolute left-3" /><div {@attach fromAction(focusInput, () => open)}><Input /></div></div>`;
    expect(inputsWithAbsoluteSibling(src)).toHaveLength(1);
  });

  it('matches the class token only, and stops at the nearest relative container', () => {
    const src = `<div class="relative"><Search class="not-absolute [&_x]:absolute" /><Input /></div>
      <div class="absolute"><div class="relative"><div><Input /></div></div></div>`;
    expect(inputsWithAbsoluteSibling(src)).toEqual([]);
  });

  it('accepts the snippets and an absolute element elsewhere', () => {
    const src = `<div class="relative"><Input>{#snippet leading()}<Search />{/snippet}</Input></div>
      <div><span class="absolute">x</span></div>
      <div class="a"><span class="absolute"><b /></span></div><p><Input /></p>`;
    expect(inputsWithAbsoluteSibling(src)).toEqual([]);
  });
});

describe('the whole tree', () => {
  const files = sourceFiles({ under: 'src', extensions: ['svelte'], tests: 'exclude' });

  it('reads the tree it thinks it reads', () => {
    expect(files.filter((f) => /<Input\b/.test(f.text)).length).toBeGreaterThan(20);
  });

  it('has no absolute element beside a ui/Input (use its leading / trailing snippets)', () => {
    const offenders = files
      .filter((f) => f.path !== 'src/lib/components/ui/Input.svelte')
      .flatMap((f) => inputsWithAbsoluteSibling(f.text).map((t) => `${f.path}: ${t}`));
    expect(offenders).toEqual([]);
  });
});
