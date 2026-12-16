import { describe, expect, it } from 'vitest';
import { countSilentCatches } from './silentCatches';

describe('countSilentCatches (TypeScript)', () => {
  it.each([
    ['one line', 'p.catch(() => {});'],
    ['undefined', 'p.catch(() => undefined);'],
    ['null', 'p.catch(() => null);'],
    ['void 0', 'p.catch(() => void 0);'],
    ['a wrapped call', 'await invoke("x").catch(\n  () => {}\n);'],
    ['a trailing comma', 'p.catch(\n  () => {},\n);'],
    ['an underscore parameter', 'p.catch((_e) => {});'],
    ['a named parameter', 'p.catch((err) => {});'],
    ['a typed parameter', 'p.catch((e: unknown) => {});'],
    ['async', 'p.catch(async () => {});'],
    ['an optional chain', 'p?.catch(() => {});'],
    ['a body that holds only a comment', 'p.catch(() => {\n  // why\n});'],
  ])('counts %s', (_name, code) => {
    expect(countSilentCatches(code)).toBe(1);
  });

  it('does not count a handler that logs, a quoted shape or a commented one', () => {
    expect(countSilentCatches('p.catch((e) => log(e));')).toBe(0);
    expect(countSilentCatches('p.catch(() => false);')).toBe(0);
    expect(countSilentCatches('p.catch(() => ({}));')).toBe(0);
    expect(countSilentCatches('p.catch(swallowed("A", "b"));')).toBe(0);
    expect(countSilentCatches('// p.catch(() => {})\n/* q.catch(() => null) */')).toBe(0);
    expect(countSilentCatches('const s = "p.catch(() => {})";')).toBe(0);
    expect(countSilentCatches('const s = `p.catch(() => {})`;')).toBe(0);
  });

  it('is not thrown off by a URL in a string before the shape', () => {
    expect(countSilentCatches("fetch('http://x').catch(() => {});")).toBe(1);
  });

  it('sees a catch after a quote inside a regex literal', () => {
    const code = 'const re = /^([^;]+);\\s*codecs=([^;"]+)$/;\nfoo().catch(() => {});';
    expect(countSilentCatches(code)).toBe(1);
    expect(countSilentCatches("const re = /don't/;\nfoo().catch(() => {});")).toBe(1);
  });

  it('reads nested template literals as code only inside ${}', () => {
    const code =
      'const a = `x ${`y ${f().catch(() => {})} z`} w .catch(() => {})`;\ng().catch(() => null);';
    expect(countSilentCatches(code)).toBe(2);
  });
});

describe('countSilentCatches (Svelte)', () => {
  const svelte = (markup: string, script = '') => `<script lang="ts">${script}</script>\n${markup}`;

  it('counts a handler in a script block and one in markup', () => {
    expect(countSilentCatches(svelte('<p>hi</p>', 'x().catch(() => {});'), 'a.svelte')).toBe(1);
    expect(
      countSilentCatches(
        svelte('<button onclick={() => x().catch(() => {})}>go</button>'),
        'a.svelte'
      )
    ).toBe(1);
  });

  it('is not thrown off by an apostrophe in the markup text before a handler', () => {
    const markup = "<p>Don't panic</p>\n<button onclick={() => x().catch(() => {})}>go</button>";
    expect(countSilentCatches(svelte(markup), 'a.svelte')).toBe(1);
  });

  it('does not count a quoted or commented shape, or a logging handler', () => {
    const markup =
      '<!-- x().catch(() => {}) -->\n<p>{"a.catch(() => {})"}</p>\n<i onclick={() => x().catch((e) => log(e))}>i</i>';
    expect(countSilentCatches(svelte(markup, '// y().catch(() => {})'), 'a.svelte')).toBe(0);
  });
});

describe('countSilentCatches (unparseable source)', () => {
  it('throws, naming the file, instead of under-counting a partial tree', () => {
    expect(() => countSilentCatches('foo().catch(() => {}); const = ;', 'broken.ts')).toThrow(
      /broken\.ts does not parse/
    );
  });
});
