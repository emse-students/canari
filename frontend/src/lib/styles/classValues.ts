/**
 * THE CLASS TOKENS A FILE'S MARKUP DECLARES, whichever way the attribute is written.
 *
 * A gate that matched `class="..."` went blind to `class={['a', { b: c }]}` the day the Svelte 5.63
 * migration replaced the `class:` directives, and an absence assertion that reads nothing passes
 * forever. Every gate about classes reads through here. Test-only: it uses the Svelte compiler.
 */
import { parse } from 'svelte/compiler';

/** A node of the ESTree expression inside `class={...}`, as far as this walk looks at it. */
type Expr = { type: string; [key: string]: unknown };

/** The static class names of an expression: string literals and object keys, never conditions. */
function collect(node: Expr | null | undefined, out: string[]): void {
  if (!node) return;
  const child = (key: string) => node[key] as Expr;
  const all = (key: string) => (node[key] as Expr[]) ?? [];
  switch (node.type) {
    case 'Literal':
      if (typeof node.value === 'string') out.push(node.value);
      return;
    case 'TemplateLiteral':
      for (const quasi of all('quasis')) out.push((quasi.value as { raw: string }).raw);
      for (const inner of all('expressions')) collect(inner, out);
      return;
    case 'ArrayExpression':
      for (const element of all('elements')) collect(element, out);
      return;
    case 'ObjectExpression':
      for (const property of all('properties')) {
        const key = property.key as Expr | undefined;
        if (key) out.push(String(key.type === 'Identifier' ? key.name : key.value));
      }
      return;
    case 'ConditionalExpression':
      collect(child('consequent'), out);
      collect(child('alternate'), out);
      return;
    case 'LogicalExpression':
    case 'BinaryExpression':
      // `a === 'poll'` compares and names no class; `+`, `||`, `&&` and `??` build one.
      if (/^(===?|!==?|[<>]=?)$/.test(String(node.operator))) return;
      collect(child('left'), out);
      collect(child('right'), out);
      return;
    case 'CallExpression':
      collect(child('callee'), out);
      for (const argument of all('arguments')) collect(argument, out);
      return;
    case 'MemberExpression':
      collect(child('object'), out);
      return;
    case 'TSAsExpression':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
      collect(child('expression'), out);
      return;
  }
}

/** The index of the `}` closing the `{` at `open`, strings skipped, or -1. */
function closingBrace(source: string, open: number): number {
  let depth = 0;
  let quote = '';
  for (let i = open; i < source.length; i += 1) {
    const c = source[i];
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth += 1;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

/**
 * One string per `class` attribute of `source`, whitespace collapsed. `class="..."` gives its text as
 * written; `class={...}` gives its static names joined by a space. A fragment such as one opening tag
 * is accepted. An expression the compiler cannot read THROWS: skipping it would be silent blindness.
 */
export function classValues(source: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/(?<![\w:-])class=(["{])/g)) {
    const start = match.index + match[0].length - 1;
    if (match[1] === '"') {
      const end = source.indexOf('"', start + 1);
      if (end !== -1) out.push(source.slice(start + 1, end).replace(/\s+/g, ' '));
      continue;
    }
    const end = closingBrace(source, start);
    if (end === -1) continue;
    const snippet = `<script lang="ts"></script><div class=${source.slice(start, end + 1)}></div>`;
    const element = parse(snippet, { modern: true }).fragment.nodes.at(-1) as unknown as {
      attributes: { value: { expression: Expr } }[];
    };
    const names: string[] = [];
    collect(element.attributes[0].value.expression, names);
    out.push(names.join(' ').replace(/\s+/g, ' ').trim());
  }
  return out;
}
