/**
 * Counts the promise rejection handlers of a source text that take the rejection and return
 * nothing: `.catch(() => {})`, `.catch(() => undefined)`, `.catch(() => null)`, with a named or
 * underscore parameter, `async`, or a formatter-wrapped call (`.catch(\n () => {}\n)`).
 *
 * Comments are blanked first and the CONTENT of string literals too, so a shape quoted in a comment
 * or a message is not counted and a `//` inside a URL does not start a comment. A body holding only
 * a comment (`() => { /* why *\/ }`) is still empty and still counted.
 */
const EMPTY_HANDLER =
  /\.catch\(\s*(?:async\s*)?\(\s*(?:_\w*|\w+)?\s*\)\s*=>\s*(?:\{\s*\}|undefined|null|void 0)\s*,?\s*\)/g;

/** The text with comments and string contents replaced by spaces (newlines kept). */
export function blankCommentsAndStrings(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      for (; i < text.length && text[i] !== '\n'; i++) out += ' ';
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      for (; i < stop; i++) out += text[i] === '\n' ? '\n' : ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      out += c;
      i++;
      while (i < text.length && text[i] !== c) {
        if (text[i] === '\\') {
          out += ' ';
          i++;
        }
        if (i < text.length) out += text[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** How many empty rejection handlers `text` holds. */
export function countSilentCatches(text: string): number {
  return (blankCommentsAndStrings(text).match(EMPTY_HANDLER) ?? []).length;
}
