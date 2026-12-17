/**
 * A CLASS DEFINED ONLY IN A COMPONENT'S SCOPED `<style>` MUST NOT BE HANDED TO A CHILD COMPONENT.
 *
 * Svelte scopes a `<style>` rule by stamping the file's own elements with a hash class. A `class="x"`
 * written on `<Button>` or any other component reaches an element the file does not own, which never
 * wears the hash, so the rule silently stops applying. Draining a hand-written `<button>` into
 * `<Button variant="bare" class="live-chat-glass">` did exactly that: white text on a bare video, with
 * `bun run check` answering with one warning nobody reads. The fix is `:global(.x)` in the style, and
 * THIS file is the test that makes a miss fail rather than ship.
 */
import { describe, expect, it } from 'vitest';
import { withoutAnyComments } from './markupSources';
import { svelteSources } from './markupTree';

/** The class names a `<style>` block scopes (a `:global(...)` selector is not scoped). */
export function scopedClassesOf(text: string): Set<string> {
  const style = /<style[^>]*>([\s\S]*?)<\/style>/.exec(text)?.[1];
  const found = new Set<string>();
  if (!style) return found;
  const css = withoutAnyComments(style)
    .replace(/:global\([^)]*\)/g, '')
    .replace(/:global\s*\{[\s\S]*?\}/g, '');
  // Only selectors (before a `{`), never a declaration value such as `0.5s`.
  for (const prelude of css.split('{').slice(0, -1)) {
    const afterBlock = prelude.slice(prelude.lastIndexOf('}') + 1);
    const selector = afterBlock.slice(afterBlock.lastIndexOf(';') + 1);
    for (const m of selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) found.add(m[1]);
  }
  return found;
}

/** The literal class tokens each component tag of the markup passes, with their line. */
export function componentClassTokens(text: string): { tag: string; token: string; line: number }[] {
  const markup = withoutAnyComments(text).replace(/<style[\s\S]*?<\/style>/, '');
  const out: { tag: string; token: string; line: number }[] = [];
  for (const open of markup.matchAll(/<([A-Z][\w.]*)(?=[\s/>])/g)) {
    let i = open.index + open[0].length;
    let quote = '';
    let depth = 0;
    for (; i < markup.length; i += 1) {
      const c = markup[i];
      if (quote) {
        if (c === quote && depth === 0) quote = '';
      } else if (c === '"' || c === "'") {
        if (depth === 0) quote = c;
      } else if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      else if (c === '>' && depth <= 0) break;
    }
    const attrs = markup.slice(open.index, i);
    const cls = /(?:^|\s)class="([^"]*)"/.exec(attrs)?.[1] ?? '';
    // Literal text only: the `{...}` parts of a class value are expressions, not tokens.
    const literal = cls.replace(/\{[^}]*\}/g, ' ');
    const line = markup.slice(0, open.index).split('\n').length;
    for (const token of literal.split(/\s+/).filter(Boolean))
      out.push({ tag: open[1], token, line });
  }
  return out;
}

describe('the scoped-class helpers', () => {
  it('reads scoped classes and skips :global ones and declaration values', () => {
    const text =
      '<style>.a { transition: 0.5s } :global(.b) { x: 1 } .c:hover, .d > .e { y: 2 }</style>';
    expect([...scopedClassesOf(text)].sort()).toEqual(['a', 'c', 'd', 'e']);
  });

  it('reads the literal classes a component tag receives', () => {
    const text =
      '<Button onclick={() => a > b} class="x y {cond ? \'z\' : \'\'}">t</Button><div class="no"></div>';
    expect(componentClassTokens(text).map((t) => t.token)).toEqual(['x', 'y']);
  });
});

describe('a scoped class on a component', () => {
  it('is never passed to a child component', () => {
    const offenders: string[] = [];
    for (const { path, text } of svelteSources('src/lib', 'src/routes')) {
      const scoped = scopedClassesOf(text);
      if (scoped.size === 0) continue;
      for (const { tag, token, line } of componentClassTokens(text)) {
        if (scoped.has(token)) offenders.push(`${path}:${line} <${tag} class="... ${token}">`);
      }
    }
    expect(
      offenders,
      "A class defined in a scoped <style> does not reach a child component's element: write it as :global(.x) in the style, or put the class on a plain element."
    ).toEqual([]);
  });
});
