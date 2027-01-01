import { describe, expect, it } from 'vitest';
import { classValues } from './classValues';

describe('classValues', () => {
  it('reads a string attribute, wrapped over lines', () => {
    expect(classValues('<div\n  class="mx-auto\n   max-w-4xl"\n>')).toEqual(['mx-auto max-w-4xl']);
  });

  it('reads the strings and object keys of the array and object forms, not the conditions', () => {
    const source = `<div class={['fixed inset-0', { 'z-50': open, large, hidden: kind === 'poll' }]}>
<p class={{ good: a }}></p>
<i class={[wide ? 'w-1' : 'w-2', extra && 'mt-1', \`k\${i}\`]}></i>`;
    expect(classValues(source)).toEqual([
      'fixed inset-0 z-50 large hidden',
      'good',
      'w-1 w-2 mt-1 k',
    ]);
  });

  it('is not misled by another attribute ending in class', () => {
    expect(classValues('<div data-class="x" videoClass={y}>')).toEqual([]);
  });

  it('throws on an expression it cannot read rather than skipping it', () => {
    expect(() => classValues('<div class={[)}>')).toThrow();
  });
});
