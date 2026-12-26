import { describe, expect, it } from 'vitest';
import { relativeTo, sourceFiles } from '../../test/sourceTree';
import { countSilentStorageCatches } from '../../test/silentCatches';

/**
 * The ratchet of the browser-storage catches that say nothing (backlog entry "frontend hygiene"):
 * a `try` over `localStorage` / `sessionStorage` whose handler holds no call and no `throw` turns a
 * quota, a blocked origin or a vanished storage into "nothing stored", with no line to explain it.
 * A storage call goes through `guardedStorage` / `guardedStorageRead` (`utils/browserStorage.ts`),
 * which types the throw and logs it once. The files below are the ones that CANNOT: the in-app log
 * cannot log through the log it feeds, and a probe whose whole point is the throw. A count may only
 * FALL; a new silent storage catch fails here.
 */
const ALLOWED: Record<string, number> = {
  'lib/utils/appLog.ts': 2,
  'lib/utils/isLikelyPrivateBrowsing.ts': 1,
  'lib/stores/keyboardHeightMemory.ts': 1,
};

describe('silent storage catch ratchet', () => {
  it(
    'every file holds exactly its triaged count of silent storage catches',
    { timeout: 60_000 },
    () => {
      const over: string[] = [];
      const seen = new Set<string>();
      const files = sourceFiles({
        under: 'src',
        extensions: ['ts', 'svelte'],
        tests: 'exclude',
        skipDirs: ['wasm', 'paraglide'],
      });
      expect(files.length).toBeGreaterThan(500);
      for (const { path, text } of files) {
        const rel = relativeTo(path, 'src');
        const n = countSilentStorageCatches(text, path);
        if (n > 0) seen.add(rel);
        if (n !== (ALLOWED[rel] ?? 0)) over.push(`${rel}: ${n} vs ${ALLOWED[rel] ?? 0}`);
      }
      expect(over).toEqual([]);
      expect(Object.keys(ALLOWED).filter((rel) => !seen.has(rel))).toEqual([]);
    }
  );
});

describe('countSilentStorageCatches', () => {
  it('counts a storage try whose handler returns or holds a comment, in TypeScript and a component', () => {
    const ts =
      "function a() { try { return localStorage.getItem('k'); } catch { return null; } }\n" +
      "function b() { try { sessionStorage.setItem('k', '1'); } catch (e) { /* why */ } }";
    expect(countSilentStorageCatches(ts, 'x.ts')).toBe(2);
    const svelte =
      '<script lang="ts">\n function a() { try { return sessionStorage.getItem("k"); } catch { return null; } }\n</script>';
    expect(countSilentStorageCatches(svelte, 'x.svelte')).toBe(1);
  });

  it('does not count a handler that calls something or rethrows, nor a try with no storage', () => {
    const ts =
      "function a() { try { localStorage.getItem('k'); } catch (e) { Log.w('t', 'x', e); } }\n" +
      "function b() { try { localStorage.getItem('k'); } catch (e) { throw e; } }\n" +
      'function c() { try { JSON.parse(x); } catch { return null; } }';
    expect(countSilentStorageCatches(ts, 'x.ts')).toBe(0);
    const svelte =
      '<script lang="ts">\n function a() { try { sessionStorage.getItem("k"); } catch (e) { console.warn(e); } }\n</script>';
    expect(countSilentStorageCatches(svelte, 'x.svelte')).toBe(0);
  });
});
