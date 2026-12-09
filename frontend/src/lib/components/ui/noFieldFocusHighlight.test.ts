import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { controlClass } from './controlClasses';
import { withoutComments } from '../../styles/markupSources';

/**
 * NO FOCUS HIGHLIGHT ON A TEXT FIELD (owner, 2026-12-09): the caret is the signal. Keyboard focus
 * rings stay on buttons, links, tabs and toggles; this guard looks at text-entry elements only
 * (`<input>`, `<textarea>`, the shared `Input`/`Textarea`, a `contenteditable` editor, and any
 * component handed an `editorClass` / `inputClass` / `fieldClass`).
 *
 * It is written to be hard to walk around: it reads Tailwind variants token by token (`focus:`,
 * `focus-visible:`, `focus-within:`, `group-focus:`, `peer-focus:`, `has-[:focus]:`, `[&:focus]:`),
 * resolves a class constant or helper function used by a field tag (in a `.svelte` OR a `.ts`
 * file), and reads the CSS rules of every `<style>` block and stylesheet. The helpers are
 * self-tested below on synthetic sources, so a regression in the guard itself fails too.
 */

/** Utilities that paint something around or behind a field. */
const PAINT_UTILITY = /^(?:ring|inset-ring|border|shadow|drop-shadow|bg|outline)(?:$|-)/;
/** The utilities that REMOVE paint, never a highlight. */
const NO_PAINT =
  /^(?:ring-0|ring-transparent|shadow-none|outline-none|outline-hidden|outline-transparent|border-transparent)$/;
/** Input types that are not text entry: a button, a toggle, a file chooser or a swatch. */
const NON_TEXT_TYPE =
  /\btype\s*=\s*["'](?:checkbox|radio|range|color|file|button|submit|reset|image)["']/;
/** An attribute that makes a component's editor a field. */
const FIELD_PROP = /\b(?:editorClass|inputClass|fieldClass)\s*=/;

type FocusKind = 'focus' | 'visible' | 'within';

/** Classifies one Tailwind variant: which focus state it reacts to, or null when it is not a focus one. */
export function focusKind(variant: string): FocusKind | null {
  const v = variant.replace(/^(?:group|peer)(?:\/[\w-]+)?-/, '');
  const bare = v.replace(/\/[\w-]+$/, '');
  if (bare === 'focus-within') return 'within';
  if (bare === 'focus-visible') return 'visible';
  if (bare === 'focus') return /^(?:group|peer)/.test(variant) ? 'within' : 'focus';
  const arbitrary = /^(?:has-\[|\[&)([^\]]*)\]$/.exec(variant);
  if (arbitrary) {
    if (/:focus-within\b/.test(arbitrary[1])) return 'within';
    if (/:focus-visible\b/.test(arbitrary[1])) return 'visible';
    if (/:focus\b/.test(arbitrary[1])) return 'within';
  }
  return null;
}

/** Splits `a:b:[&:focus]:ring-2` on the colons that are outside square brackets. */
function splitVariants(token: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of token) {
    if (c === '[') depth++;
    if (c === ']') depth--;
    if (c === ':' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  return parts;
}

/**
 * Every class token in `text` that paints on a focus state. `reach` selects which states count:
 * `field` (a text field's own tag: every state), `wrapper` (anywhere: only the states that
 * highlight an ancestor or a sibling of a field, so a button's own `focus-visible:` ring stays legal).
 */
export function focusHighlights(text: string, reach: 'field' | 'wrapper'): string[] {
  const hits: string[] = [];
  for (const token of text.split(/[\s'"`{}()]+/)) {
    if (!token.includes(':')) continue;
    const parts = splitVariants(token);
    const utility = (parts.pop() ?? '').replace(/^[!-]+/, '');
    if (!PAINT_UTILITY.test(utility) || NO_PAINT.test(utility)) continue;
    const kinds = parts.map(focusKind);
    // `[&_input]:focus:ring-2` on a wrapper paints the field it contains: the same highlight.
    const onDescendantField = parts.some((v) => /^\[&[^\]]*(?:input|textarea)/.test(v));
    const hit =
      reach === 'field'
        ? kinds.some(Boolean)
        : kinds.includes('within') || (onDescendantField && kinds.some(Boolean));
    if (hit) hits.push(token);
  }
  return hits;
}

/** True when a declaration paints (a colour, a shadow, a border), false for `none`, `0`, `transparent`. */
function paintsValue(value: string): boolean {
  const v = value.trim().toLowerCase();
  return !(/^(?:none|0|inherit|initial|unset)$/.test(v) || /\btransparent$/.test(v));
}

/** Every focus rule in a stylesheet that sets a visible edge, shadow or fill on a field, as `selector`. */
export function focusStyleRules(css: string): string[] {
  const hits: string[] = [];
  const clean = withoutComments(css);
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim();
    if (!/:focus(?:-visible|-within)?\b/.test(selector)) continue;
    // The skip link is a link, whose yellow outline is its keyboard access.
    if (/\.skip-link\b/.test(selector)) continue;
    const onField =
      /\b(?:input|textarea)\b|contenteditable|\.ui-textarea|textbox|:focus-within/i.test(
        selector
      ) || /:focus(?!-)/.test(selector);
    if (!onField) continue;
    const paints = m[2].split(';').some((decl) => {
      const [prop, ...rest] = decl.split(':');
      if (
        !/^\s*(?:box-shadow|border(?:-[a-z-]+)?|background(?:-color)?|outline(?:-color)?)\s*$/.test(
          prop
        )
      )
        return false;
      return paintsValue(rest.join(':'));
    });
    if (paints) hits.push(selector);
  }
  return hits;
}

/** Every opening tag of a text field, ending at the first `>` outside quotes and braces. */
export function fieldTags(src: string): string[] {
  if (!/<(?:input|textarea)\b|contenteditable|editorClass|inputClass|fieldClass/i.test(src))
    return [];
  const tags: string[] = [];
  const start = /<([A-Za-z][\w.:-]*)/g;
  for (let m = start.exec(src); m; m = start.exec(src)) {
    let depth = 0;
    let quote = '';
    let i = m.index;
    let closed = false;
    for (; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) {
        closed = true;
        break;
      }
    }
    if (!closed) continue;
    const tag = src.slice(m.index, i + 1);
    const isField =
      /^(?:input|textarea)$/i.test(m[1]) || /\bcontenteditable\b/.test(tag) || FIELD_PROP.test(tag);
    // A literal non-text type is a button or a toggle; a dynamic `type={...}` stays a text field.
    if (isField && !NON_TEXT_TYPE.test(tag)) tags.push(tag);
  }
  return tags;
}

/** The text between the braces of a tag: the expressions that can name a class constant. */
function braceText(tag: string): string {
  let depth = 0;
  let out = '';
  for (const c of tag) {
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      out += ' ';
    } else if (depth > 0) out += c;
  }
  return out;
}

/** The text of a declaration or function body starting at `from`, up to its `;` or matching `}`. */
function bodyFrom(src: string, from: number, braceBody: boolean): string {
  let depth = 0;
  let quote = '';
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') {
      depth--;
      if (braceBody && depth === 0) return src.slice(from, i + 1);
    } else if (c === ';' && depth === 0 && !braceBody) return src.slice(from, i);
  }
  return src.slice(from);
}

/** Every `const|let|var NAME = ...` and `function NAME(...) {...}` of a file, by name. */
export function declarations(src: string, exportedOnly = false): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (name: string, body: string) => out.set(name, [...(out.get(name) ?? []), body]);
  const exp = exportedOnly ? String.raw`\bexport\s+(?:async\s+)?` : String.raw`\b`;
  const name = String.raw`([A-Za-z_$][\w$]*)`;
  const consts = new RegExp(`${exp}(?:const|let|var)\\s+${name}\\s*(?::[^=;]+)?=`, 'g');
  const funcs = new RegExp(`${exp}function\\s+${name}\\s*\\([^)]*\\)[^{;]*\\{`, 'g');
  for (const m of src.matchAll(consts)) add(m[1], bodyFrom(src, m.index + m[0].length, false));
  for (const m of src.matchAll(funcs)) add(m[1], bodyFrom(src, m.index + m[0].length - 1, true));
  return out;
}

/**
 * Offenders in one source: field-tag classes, and the class constants those tags use. A name is
 * looked up in the file itself (any declaration) and in `pool` (what OTHER files export), so a
 * shared `export const BOX` is followed and a local `id` elsewhere is not mistaken for a class.
 */
export function fieldOffenders(src: string, pool: Map<string, string[]>): string[] {
  const offenders: string[] = [];
  const local = declarations(src);
  for (const tag of fieldTags(src)) {
    for (const hit of focusHighlights(tag, 'field')) offenders.push(hit);
    const names = new Set(braceText(tag).match(/[A-Za-z_$][\w$]*/g) ?? []);
    for (const name of names) {
      for (const body of [...(local.get(name) ?? []), ...(pool.get(name) ?? [])]) {
        for (const hit of focusHighlights(body, 'field')) offenders.push(`${name} -> ${hit}`);
      }
    }
  }
  return offenders;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(?:svelte|css)$/.test(p) || (p.endsWith('.ts') && !/\.(?:test|d)\.ts$/.test(p)))
      out.push(p);
  }
  return out;
}

const FILES = sourceFiles('src').map((file) => ({ file, src: readFileSync(file, 'utf8') }));
const POOL = new Map<string, string[]>();
for (const { file, src } of FILES) {
  if (file.endsWith('.css')) continue;
  for (const [name, bodies] of declarations(src, true))
    POOL.set(name, [...(POOL.get(name) ?? []), ...bodies]);
}

describe('text fields carry no focus highlight', () => {
  it('no text field tag, nor a class constant it uses, paints on a focus state', () => {
    const offenders: string[] = [];
    for (const { file, src } of FILES) {
      if (file.endsWith('.css')) continue;
      for (const hit of fieldOffenders(src, POOL)) offenders.push(`${file}: ${hit}`);
    }
    expect(offenders).toEqual([]);
  }, 60_000);

  it('no wrapper or sibling highlights a field area through focus-within, group-focus or peer-focus', () => {
    // The poster picker is a file chooser, not text entry: its keyboard ring is the one allowed.
    const allowed = new Set(['SpacePosterField.svelte']);
    const offenders: string[] = [];
    for (const { file, src } of FILES) {
      if (file.endsWith('.css') || allowed.has(file.split(/[\\/]/).pop() ?? '')) continue;
      for (const hit of focusHighlights(src, 'wrapper')) offenders.push(`${file}: ${hit}`);
    }
    expect(offenders).toEqual([]);
  }, 60_000);

  it('no stylesheet or scoped <style> rule paints a focused field', () => {
    const offenders: string[] = [];
    for (const { file, src } of FILES) {
      const blocks = file.endsWith('.css')
        ? [src]
        : file.endsWith('.svelte')
          ? [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1])
          : [];
      for (const css of blocks) {
        for (const selector of focusStyleRules(css)) offenders.push(`${file}: ${selector}`);
      }
    }
    expect(offenders).toEqual([]);
  }, 60_000);

  it('the shared control class (Input, Select) has no focus highlight, valid or invalid', () => {
    for (const invalid of [false, true]) {
      for (const quiet of [false, true]) {
        expect(focusHighlights(controlClass(invalid, 'default', quiet), 'field')).toEqual([]);
      }
    }
  });
});

describe('a select keeps a keyboard focus ring', () => {
  it('a select styled by controlClass has a focus-visible ring, valid or invalid', () => {
    for (const invalid of [false, true]) {
      const cls = controlClass(invalid, 'default', false, true);
      expect(cls).toMatch(/(?:^|\s)focus-visible:ring-\d/);
      expect(cls).not.toMatch(/(?:^|\s)focus:/);
    }
    // The text-field variant stays bare.
    expect(controlClass()).not.toContain('focus-visible:ring');
  });

  it('every <select> in the app wears the select variant of controlClass', () => {
    const offenders: string[] = [];
    for (const { file, src } of FILES) {
      if (!file.endsWith('.svelte')) continue;
      for (const m of src.matchAll(/<select\b[^>]*?class=\{controlClass\(([^)]*)\)\}/g)) {
        if (!/,\s*true\s*$/.test(m[1])) offenders.push(`${file}: controlClass(${m[1]})`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('the guard itself', () => {
  it('reads every variant spelling', () => {
    for (const bad of [
      'focus:ring-2',
      'focus-visible:border-accent',
      'dark:focus:bg-black/60',
      'focus:shadow-md',
      'focus:outline-2',
      'focus:outline',
      'group-focus:ring-2',
      'peer-focus:border-accent',
      'has-[:focus]:ring-2',
      '[&:focus]:border-accent',
      '[&:focus-visible]:ring-2',
      'focus-within:bg-cn-surface',
    ]) {
      expect(focusHighlights(`class="x ${bad}"`, 'field'), bad).toEqual([bad]);
    }
    for (const fine of [
      'focus:outline-none',
      'focus:ring-0',
      'focus:shadow-none',
      'focus:text-main',
      'hover:ring-2',
      'ring-2',
    ]) {
      expect(focusHighlights(`class="x ${fine}"`, 'field'), fine).toEqual([]);
    }
  });

  it('a wrapper check spares a button own focus-visible ring but not focus-within', () => {
    expect(focusHighlights('class="focus-visible:ring-2 focus:ring-2"', 'wrapper')).toEqual([]);
    expect(focusHighlights('class="focus-within:ring-2"', 'wrapper')).toEqual([
      'focus-within:ring-2',
    ]);
    expect(focusHighlights('class="peer-focus:border-x"', 'wrapper')).toEqual([
      'peer-focus:border-x',
    ]);
    expect(focusHighlights('class="[&_input]:focus:ring-2"', 'wrapper')).toEqual([
      '[&_input]:focus:ring-2',
    ]);
    expect(focusHighlights('class="[&_input:focus]:border-x"', 'wrapper')).toEqual([
      '[&_input:focus]:border-x',
    ]);
    expect(focusHighlights('class="[&_input]:rounded-full"', 'wrapper')).toEqual([]);
    expect(focusHighlights('class="has-[:focus]:ring-2"', 'wrapper')).toEqual([
      'has-[:focus]:ring-2',
    ]);
  });

  it('treats reset, image and button types as non-text and a dynamic type as text', () => {
    const ring = 'class="focus:ring-2"';
    expect(fieldTags(`<input type="reset" ${ring} />`)).toEqual([]);
    expect(fieldTags(`<input type="image" ${ring} />`)).toEqual([]);
    expect(fieldTags(`<input type='checkbox' ${ring} />`)).toEqual([]);
    expect(fieldTags(`<input type={kind} ${ring} />`)).toHaveLength(1);
    expect(fieldTags(`<input type="text" ${ring} />`)).toHaveLength(1);
    expect(fieldTags(`<INPUT ${ring} />`)).toHaveLength(1);
  });

  it('covers contenteditable editors, shared components and editor class props', () => {
    expect(fieldTags('<div contenteditable="true" class="x"></div>')).toHaveLength(1);
    expect(fieldTags('<Input class="x" />')).toHaveLength(1);
    expect(fieldTags('<Textarea class="x" />')).toHaveLength(1);
    expect(fieldTags('<MarkdownComposerField editorClass="focus:ring-2" />')).toHaveLength(1);
    expect(fieldTags('<button class="focus:ring-2">ok</button>')).toEqual([]);
  });

  it('follows a class constant or helper used by a field, in the same or another file', () => {
    const lib = declarations(
      "export const BOX = 'rounded focus:ring-2';\nexport function fieldClass(x: boolean) { return x ? 'a' : 'focus-visible:border-accent'; }",
      true
    );
    const view =
      '<input class={BOX} />\n<input class="{fieldClass(true)} w-full" />\n<input class={OTHER} />';
    expect(fieldOffenders(view, lib)).toEqual([
      'BOX -> focus:ring-2',
      'fieldClass -> focus-visible:border-accent',
    ]);
    expect(fieldOffenders('<button class={BOX}></button>', lib)).toEqual([]);
    const local = "<script>const BOX2 = 'focus:ring-2';</script><input class={BOX2} />";
    expect(fieldOffenders(local, new Map())).toEqual(['BOX2 -> focus:ring-2']);
    // A non-exported name in another file is not a class constant of this one.
    expect(declarations("const id = 'focus:ring-2';", true).size).toBe(0);
  });

  it('reads scoped style rules on a focused field, and spares transparent or button ones', () => {
    expect(focusStyleRules('input:focus { box-shadow: 0 0 0 3px red; }')).toEqual(['input:focus']);
    expect(focusStyleRules('.x textarea:focus-visible { border-color: gold }')).toEqual([
      '.x textarea:focus-visible',
    ]);
    expect(focusStyleRules('.wrap:focus-within { background: var(--a) }')).toEqual([
      '.wrap:focus-within',
    ]);
    expect(focusStyleRules('.group-name:focus { outline: 2px solid red }')).toEqual([
      '.group-name:focus',
    ]);
    expect(focusStyleRules('input:focus { outline: 2px solid transparent; }')).toEqual([]);
    expect(focusStyleRules('input:focus { outline: none }')).toEqual([]);
    expect(focusStyleRules('.btn:focus-visible { outline: 2px solid red }')).toEqual([]);
    expect(focusStyleRules('input { border: 1px solid red }')).toEqual([]);
  });
});
