import { describe, expect, it } from 'vitest';
import { countSilentCatches } from './silentCatches';

describe('countSilentCatches', () => {
  it.each([
    ['one line', 'p.catch(() => {});'],
    ['undefined', 'p.catch(() => undefined);'],
    ['null', 'p.catch(() => null);'],
    ['a wrapped call', 'await invoke("x").catch(\n  () => {}\n);'],
    ['an underscore parameter', 'p.catch((_e) => {});'],
    ['a named parameter', 'p.catch((err) => {});'],
    ['async', 'p.catch(async () => {});'],
    ['a body that holds only a comment', 'p.catch(() => {\n  // why\n});'],
  ])('counts %s', (_name, code) => {
    expect(countSilentCatches(code)).toBe(1);
  });

  it('does not count a handler that logs, a quoted shape or a commented one', () => {
    expect(countSilentCatches('p.catch((e) => log(e));')).toBe(0);
    expect(countSilentCatches('p.catch(swallowed("A", "b"));')).toBe(0);
    expect(countSilentCatches('// p.catch(() => {})\n/* q.catch(() => null) */')).toBe(0);
    expect(countSilentCatches('const s = "p.catch(() => {})";')).toBe(0);
  });

  it('is not thrown off by a URL in a string before the shape', () => {
    expect(countSilentCatches("fetch('http://x').catch(() => {});")).toBe(1);
  });
});
