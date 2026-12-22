/**
 * The source scanner behind the "no bare sentence" guard of `refusal-body.spec.ts` (test support: no
 * production code imports it). It reads TypeScript text as a stream of brackets, skipping strings,
 * templates and comments, so an argument is parsed by balanced brackets and never by a regex that a
 * `:` or a `)` of later code can fool.
 */

/**
 * Walks `text` skipping strings, templates and comments, and calls `visit(index, char, depth)` for
 * every other character (`depth` counts the brackets open BEFORE it; a closer is visited at the depth
 * it closes). Returning true from `visit` stops the walk and returns that index (-1 when it never
 * stopped).
 */
export function walk(
  text: string,
  visit: (i: number, c: string, depth: number) => boolean | void
): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) return -1;
      i++;
    } else if (c === '(' || c === '{' || c === '[') {
      if (visit(i, c, depth)) return i;
      depth++;
    } else if (c === ')' || c === '}' || c === ']') {
      depth--;
      if (visit(i, c, depth)) return i;
    } else if (visit(i, c, depth)) return i;
  }
  return -1;
}

/** Index of the bracket that closes the one at `open`, or -1 when it never closes. */
export function closing(text: string, open: number): number {
  const at = walk(text.slice(open), (i, c, depth) => i > 0 && depth === 0 && ')}]'.includes(c));
  return at < 0 ? -1 : open + at;
}

/** Splits `text` at every `sep` outside brackets, strings and comments. */
export function splitTop(text: string, sep: string): string[] {
  const parts: string[] = [];
  let from = 0;
  walk(text, (i, c, depth) => {
    if (depth === 0 && c === sep) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  });
  parts.push(text.slice(from));
  return parts;
}

/** The two branches of a top-level `cond ? a : b` (nested ternaries nest), or undefined. */
export function ternaryBranches(text: string): [string, string] | undefined {
  let question = -1;
  let colon = -1;
  let nested = 0;
  walk(text, (i, c, depth) => {
    if (depth !== 0) return;
    if (c === '?' && text[i + 1] !== '.' && text[i + 1] !== '?' && text[i - 1] !== '?') {
      if (question < 0) question = i;
      else nested++;
    } else if (c === ':' && question >= 0) {
      if (nested === 0) {
        colon = i;
        return true;
      }
      nested--;
    }
  });
  if (question < 0 || colon < 0) return undefined;
  return [text.slice(question + 1, colon), text.slice(colon + 1)];
}

/** One `new XxxException(...)` of a source: its class, the text of its FIRST argument, its offset. */
export interface ExceptionSite {
  className: string;
  /** The first argument, trimmed ('' when the call has none). */
  first: string;
  index: number;
}

/**
 * Every `new XxxException(...)` of `source`, with the first argument read by balanced brackets: a
 * multi-line body is read whole and `new HttpException(body, status)` yields `body`.
 */
export function exceptionSites(source: string): ExceptionSite[] {
  return [...source.matchAll(/new (\w+Exception)\(/g)].map((m) => {
    const open = m.index + m[0].length - 1;
    const end = closing(source, open);
    const inner = source.slice(open + 1, end < 0 ? undefined : end);
    return { className: m[1], first: splitTop(inner, ',')[0].trim(), index: m.index };
  });
}
