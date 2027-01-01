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

/** What the walk needs besides the node: where the expression came from, to resolve and to accuse. */
interface Context {
  source: string;
  file: string;
}

/**
 * A `const` bound to ONE plain string literal. A literal carrying a backslash or a `$` is left out:
 * its source text is not its value, so the name is kept instead.
 */
const STRING_CONST = /\bconst ([\w$]+)(?:\s*:[^=;]+)?\s*=\s*(['"`])((?:(?!\2)[^\\$])*)\2/g;

/**
 * A NAMED reference (`class={BOX}`, `class={row.cls}`). A `const` of this source bound to one string
 * literal is read through; anything else (a prop, an import, a computed value) cannot be read from
 * this text and is kept as `{name}`, so the attribute is never reported as empty.
 */
function reference(name: string, { source }: Context): string {
  const declaration = [...source.matchAll(STRING_CONST)].find((match) => match[1] === name);
  return declaration ? declaration[3] : `{${name}}`;
}

/**
 * The static class names of an expression: string literals and object keys, never conditions. A node
 * this walk does not know THROWS: returning nothing would make every gate pass on what it cannot see.
 */
function collect(node: Expr | null, context: Context, out: string[]): void {
  // A hole in an array literal (`[a, , b]`) is no expression at all.
  if (!node) return;
  const child = (key: string) => node[key] as Expr;
  const all = (key: string) => (node[key] as Expr[]) ?? [];
  const walk = (next: Expr) => collect(next, context, out);
  switch (node.type) {
    case 'Literal':
      // `null`, `false` and numbers name no class.
      if (typeof node.value === 'string') out.push(node.value);
      return;
    case 'Identifier':
      if (node.name !== 'undefined') out.push(reference(String(node.name), context));
      return;
    case 'MemberExpression': {
      // `['a', b].join(' ')` is read through its object; `row.cls` is a named reference.
      const object = child('object');
      if (object.type === 'ArrayExpression') return walk(object);
      const span = node as unknown as { start: number; end: number };
      out.push(`{${context.source.slice(span.start, span.end)}}`);
      return;
    }
    case 'TemplateLiteral':
      for (const quasi of all('quasis')) out.push((quasi.value as { raw: string }).raw);
      for (const inner of all('expressions')) walk(inner);
      return;
    case 'ArrayExpression':
      for (const element of all('elements')) walk(element);
      return;
    case 'SpreadElement':
      walk(child('argument'));
      return;
    case 'ObjectExpression':
      for (const property of all('properties')) {
        if (property.type === 'SpreadElement') walk(property);
        else {
          const key = property.key as Expr;
          out.push(String(key.type === 'Identifier' ? key.name : key.value));
        }
      }
      return;
    case 'ConditionalExpression':
      walk(child('consequent'));
      walk(child('alternate'));
      return;
    case 'LogicalExpression':
    case 'BinaryExpression':
      // `a === 'poll'` compares and names no class; `+`, `||`, `&&` and `??` build one.
      if (/^(===?|!==?|[<>]=?)$/.test(String(node.operator))) return;
      // The left of `&&` is its condition, as a ternary's test is.
      if (node.operator !== '&&') walk(child('left'));
      walk(child('right'));
      return;
    case 'UnaryExpression':
      // `!open` is a boolean, which names no class.
      return;
    case 'CallExpression':
      walk(child('callee'));
      for (const argument of all('arguments')) walk(argument);
      return;
    case 'TSAsExpression':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
    case 'ChainExpression':
      walk(child('expression'));
      return;
    default:
      throw new Error(
        `classValues: ${context.file} writes a class with a ${node.type}, which this reader cannot ` +
          'read. Teach classValues.ts that node rather than let a gate see nothing.'
      );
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

/** The index of the `"` ending the attribute opened at `open`, `{...}` interpolations skipped. */
function closingQuote(source: string, open: number): number {
  for (let i = open + 1; i < source.length; i += 1) {
    if (source[i] === '"') return i;
    if (source[i] !== '{') continue;
    const end = closingBrace(source, i);
    if (end === -1) return -1;
    i = end;
  }
  return -1;
}

/**
 * One string per `class` attribute of `source`, whitespace collapsed. `class="..."` gives its text as
 * written, interpolations included; `class={...}` gives its static names joined by a space (see
 * {@link reference} for a name it cannot follow). A fragment such as one opening tag is accepted.
 * What cannot be read THROWS, naming `file`: skipping it would be silent blindness.
 */
export function classValues(source: string, file: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/(?<![\w:-])class=(["{])/g)) {
    const start = match.index + match[0].length - 1;
    const end = match[1] === '"' ? closingQuote(source, start) : closingBrace(source, start);
    if (end === -1) {
      throw new Error(`classValues: ${file} opens a class attribute that never closes.`);
    }
    if (match[1] === '"') {
      out.push(source.slice(start + 1, end).replace(/\s+/g, ' '));
      continue;
    }
    const snippet = `<script lang="ts"></script><div class=${source.slice(start, end + 1)}></div>`;
    const element = parse(snippet, { modern: true }).fragment.nodes.at(-1) as unknown as {
      attributes: { value: { expression: Expr } }[];
    };
    const names: string[] = [];
    // Node positions are the snippet's, so a member expression is sliced from it; consts are read
    // from the source.
    collect(element.attributes[0].value.expression, { source: snippet + source, file }, names);
    out.push(names.join(' ').replace(/\s+/g, ' ').trim());
  }
  return out;
}
