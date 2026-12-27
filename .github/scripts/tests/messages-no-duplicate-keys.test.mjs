#!/usr/bin/env bun
/**
 * A MESSAGE KEY IS DEFINED ONCE PER LOCALE FILE.
 *
 * JSON.parse keeps the LAST of two equal keys without a word, so `vss_ref_locked` was defined twice with two
 * different meanings (the locked door and the closed space) and one text was silently lost. This reads the raw
 * text, which parsing hides, and names every repeated top-level key.
 */
import { readFileSync } from 'node:fs';

/**
 * Names the top-level keys that appear more than once in a flat JSON object text.
 * @param {string} text raw JSON text of an object
 * @returns {string[]} the repeated keys, each once
 */
export function duplicateKeys(text) {
  const seen = new Set();
  const dup = new Set();
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const key = text.slice(i + 1, j);
      let k = j + 1;
      while (/\s/.test(text[k])) k += 1;
      if (depth === 1 && text[k] === ':') {
        if (seen.has(key)) dup.add(key);
        seen.add(key);
      }
      i = j;
    } else if (c === '{' || c === '[') depth += 1;
    else if (c === '}' || c === ']') depth -= 1;
  }
  return [...dup];
}

let failures = 0;
const ok = (what, cond) => {
  if (!cond) failures += 1;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${what}`);
};

ok(
  'the scanner names a repeated key',
  duplicateKeys('{"a": "x", "b": {"a": "n"}, "a": "y", "c": "a"}').join() === 'a',
);
ok('a value equal to a key is not a repeat', duplicateKeys('{"a": "b", "b": "a"}').length === 0);

for (const locale of ['en', 'fr']) {
  const text = readFileSync(new URL(`../../../frontend/messages/${locale}.json`, import.meta.url), 'utf8');
  const dups = duplicateKeys(text);
  ok(`${locale}.json has no repeated key${dups.length ? ` (${dups.join(', ')})` : ''}`, dups.length === 0);
}

if (failures > 0) process.exit(1);
