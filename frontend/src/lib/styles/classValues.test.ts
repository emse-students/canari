import { describe, expect, it } from 'vitest';
import { classValues } from './classValues';

describe('classValues', () => {
  it('reads a string attribute, wrapped over lines', () => {
    expect(classValues('<div\n  class="mx-auto\n   max-w-4xl"\n>', 'x')).toEqual([
      'mx-auto max-w-4xl',
    ]);
  });

  it('reads the strings and object keys of the array and object forms, not the conditions', () => {
    const source = `<div class={['fixed inset-0', { 'z-50': open, large, hidden: kind === 'poll' }]}>
<p class={{ good: a }}></p>
<i class={[wide ? 'w-1' : 'w-2', extra && 'mt-1', \`k\${i}\`]}></i>`;
    expect(classValues(source, 'x')).toEqual([
      'fixed inset-0 z-50 large hidden',
      'good',
      'w-1 w-2 mt-1 k {i}',
    ]);
  });

  it('is not misled by another attribute ending in class', () => {
    expect(classValues('<div data-class="x" videoClass={y}>', 'x')).toEqual([]);
  });

  it('reads through a spread and a const of the source, and keeps a name it cannot follow', () => {
    const source = `<script>const BOX = 'h-9 w-9';</script>
<div class={[...['z-10'], { ...{ lit: on } }]}></div><div class={BOX}></div>
<div class={[className, row.cls]}></div>`;
    expect(classValues(source, 'x')).toEqual(['z-10 lit', 'h-9 w-9', '{className} {row.cls}']);
  });

  it('keeps a backslash in a class string, and does not read through an escaped const', () => {
    const source = String.raw`<script>const DOT = 'content-[\'.\']';</script>
<p class="after:content-['\2022']"></p><p class={['content-[\\2022]', DOT]}></p>`;
    expect(classValues(source, 'x')).toEqual([
      String.raw`after:content-['\2022']`,
      String.raw`content-[\2022] {DOT}`,
    ]);
  });

  it('reads a quoted string nested in an interpolation', () => {
    expect(classValues('<p class="a {on ? "b" : \'\'} c">', 'x')).toEqual([
      'a {on ? "b" : \'\'} c',
    ]);
  });

  it('throws, naming the file, on what it cannot read rather than skipping it', () => {
    expect(() => classValues('<div class={[)}>', 'x')).toThrow();
    expect(() => classValues('<div class={() => 1}>', 'some/File.svelte')).toThrow(
      /some\/File\.svelte.*ArrowFunctionExpression/
    );
    expect(() => classValues('<div class="open {a', 'x')).toThrow(/never closes/);
  });
});
