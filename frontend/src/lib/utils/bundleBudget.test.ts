import { describe, expect, it } from 'vitest';
import { measure, nodesOf, staticClosure } from '../../../scripts/check-bundle-budget.mjs';

const appJs = `export const dictionary = {
  "/": [6],
  "/admin": [8,[2]],
  "/chat": [~9],
};`;

const node = (n: number) => `.svelte-kit/generated/build/client-optimized/nodes/${n}.js`;
const manifest: Record<string, { file: string; imports?: string[]; dynamicImports?: string[] }> = {
  'x/runtime/client/entry.js': { file: 'start.js' },
  '.svelte-kit/generated/build/client-optimized/app.js': { file: 'app.js', imports: ['_a'] },
  _a: { file: 'a.js' },
  _lazy: { file: 'lazy.js' },
  [node(0)]: { file: 'n0.js', imports: ['_a'] },
  [node(9)]: { file: 'n9.js', imports: ['_a'], dynamicImports: ['_lazy'] },
};

const sizeOf = () => 1000;

describe('the bundle budget', () => {
  it('reads a route nodes from the dictionary: root layout, layouts, leaf', () => {
    expect(nodesOf(appJs, '/chat')).toEqual([0, 9]);
    expect(nodesOf(appJs, '/admin')).toEqual([0, 2, 8]);
    expect(() => nodesOf(appJs, '/nope')).toThrow();
  });

  it('counts each static import once and no dynamic import', () => {
    expect([...staticClosure(manifest, [node(9)])].sort()).toEqual([node(9), '_a'].sort());
    const [chat] = measure({
      manifest,
      appJs,
      sizeOf,
      budgets: { '/chat': { kB: 5, files: 5 } },
    });
    expect(chat).toEqual({ route: '/chat', kB: 5, files: 5, over: false });
  });

  it('is over on bytes alone and on files alone', () => {
    const over = (budget: { kB: number; files: number }) =>
      measure({ manifest, appJs, sizeOf, budgets: { '/chat': budget } })[0].over;
    expect(over({ kB: 4, files: 5 })).toBe(true);
    expect(over({ kB: 5, files: 4 })).toBe(true);
    expect(over({ kB: 5, files: 5 })).toBe(false);
  });

  it('refuses a manifest that lacks an imported entry rather than counting less', () => {
    expect(() => staticClosure({ a: { imports: ['gone'] } }, ['a'])).toThrow();
  });
});
