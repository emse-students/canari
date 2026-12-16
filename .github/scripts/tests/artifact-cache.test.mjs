#!/usr/bin/env bun
/**
 * THE ARTEFACT CACHE: A KEY THAT FOLLOWS ITS INPUTS, AN ATOMIC STORE, AND NO CORRUPT ENTRY SERVED.
 * Usage: bun .github/scripts/tests/artifact-cache.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cacheKey,
  cacheRoot,
  entryPath,
  restoreEntry,
  storeEntry,
  verifyEntry,
} from '../lib/artifact-cache.mjs';

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL  ${name}\n        ${e.message}`);
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'canari-artifact-cache-test-'));
const root = join(scratch, 'cache');
function makeSrc(name, files) {
  const dir = join(scratch, name);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

console.log('the key');
const parts = { 'mls-wasm': 'aaa', 'mls-core': 'bbb', toolchain: '1.97', 'wasm-pack': '0.15.0' };
check('same inputs give the same key, whatever the order they are given in', () => {
  const reordered = Object.fromEntries(Object.entries(parts).reverse());
  assert.equal(cacheKey('wasm', parts), cacheKey('wasm', reordered));
});
for (const name of Object.keys(parts)) {
  check(`a changed '${name}' changes the key`, () =>
    assert.notEqual(cacheKey('wasm', parts), cacheKey('wasm', { ...parts, [name]: 'other' })));
}
check('an added input changes the key', () =>
  assert.notEqual(cacheKey('wasm', parts), cacheKey('wasm', { ...parts, extra: '1' })));
check('another kind of artefact never shares a key', () =>
  assert.notEqual(cacheKey('wasm', parts), cacheKey('proto', parts)));
check('a name/value boundary cannot be forged', () =>
  assert.notEqual(cacheKey('k', { a: 'b=c' }), cacheKey('k', { 'a=b': 'c' })));
check('a key with no inputs is refused', () => assert.throws(() => cacheKey('wasm', {})));

console.log('the location');
check('an explicit override wins', () =>
  assert.equal(cacheRoot({ CANARI_ARTIFACT_CACHE: '/x/y' }, 'linux', '/h'), '/x/y'));
check('Windows uses LOCALAPPDATA', () =>
  assert.match(cacheRoot({ LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\h'), /canari[\\/]artifact-cache$/));
check('Linux uses XDG_CACHE_HOME, else ~/.cache', () => {
  assert.ok(cacheRoot({ XDG_CACHE_HOME: '/xdg' }, 'linux', '/h').includes('xdg'));
  assert.ok(cacheRoot({}, 'linux', '/h').includes('.cache'));
});

console.log('store and restore');
const src = makeSrc('src', {
  'a.wasm': 'binary-a',
  'mail-tls/b.wasm': 'binary-b',
  '.canari-source-key': 'bookkeeping, never cached',
});
const key = cacheKey('wasm', parts);
check('a miss on an empty cache', () =>
  assert.equal(restoreEntry(root, 'wasm', key, join(scratch, 'out0')), 'miss'));
check('a store then a restore gives the same bytes, without the bookkeeping file', () => {
  assert.equal(storeEntry(root, 'wasm', key, src), 'stored');
  const out = join(scratch, 'out1');
  assert.equal(restoreEntry(root, 'wasm', key, out), 'hit');
  assert.equal(readFileSync(join(out, 'a.wasm'), 'utf8'), 'binary-a');
  assert.equal(readFileSync(join(out, 'mail-tls', 'b.wasm'), 'utf8'), 'binary-b');
  assert.equal(existsSync(join(out, '.canari-source-key')), false);
});
check('a restore replaces what the destination held', () => {
  const out = makeSrc('out2', { 'stale.wasm': 'old' });
  assert.equal(restoreEntry(root, 'wasm', key, out), 'hit');
  assert.equal(existsSync(join(out, 'stale.wasm')), false);
  assert.deepEqual(readdirSync(scratch).filter((n) => n.includes('.restoring-')), []);
});
check('storing a key already present changes nothing ("present")', () => {
  const other = makeSrc('src-other', { 'a.wasm': 'DIFFERENT' });
  assert.equal(storeEntry(root, 'wasm', key, other), 'present');
  const out = join(scratch, 'out3');
  restoreEntry(root, 'wasm', key, out);
  assert.equal(readFileSync(join(out, 'a.wasm'), 'utf8'), 'binary-a');
});
check('a store leaves no temp directory behind, and a crash-left one is never an entry', () => {
  mkdirSync(join(root, 'wasm', '.tmp-999-dead'), { recursive: true });
  const k2 = cacheKey('wasm', { ...parts, toolchain: '1.98' });
  assert.equal(verifyEntry(root, 'wasm', k2), 'miss');
  storeEntry(root, 'wasm', k2, src);
  const names = readdirSync(join(root, 'wasm'));
  assert.ok(names.includes(k2));
  assert.equal(names.filter((n) => n.startsWith('.tmp-') && n !== '.tmp-999-dead').length, 0);
});
check('an empty source is refused rather than cached as a hit', () => {
  const empty = makeSrc('empty', { '.canari-source-key': 'x' });
  assert.throws(() => storeEntry(root, 'wasm', cacheKey('wasm', { e: '1' }), empty));
});
check('a different key never serves another key\'s output', () => {
  const k3 = cacheKey('wasm', { ...parts, 'mls-core': 'changed' });
  assert.equal(restoreEntry(root, 'wasm', k3, join(scratch, 'out4')), 'miss');
  assert.equal(existsSync(join(scratch, 'out4')), false);
});

console.log('corruption');
check('a file altered after the store is detected, removed, and never served', () => {
  writeFileSync(join(entryPath(root, 'wasm', key), 'files', 'a.wasm'), 'tampered');
  const out = join(scratch, 'out5');
  assert.equal(restoreEntry(root, 'wasm', key, out), 'corrupt');
  assert.equal(existsSync(out), false);
  assert.equal(existsSync(entryPath(root, 'wasm', key)), false);
  // The caller rebuilds and stores again: the entry heals.
  assert.equal(storeEntry(root, 'wasm', key, src), 'stored');
  assert.equal(restoreEntry(root, 'wasm', key, out), 'hit');
});
check('a missing file is detected', () => {
  rmSync(join(entryPath(root, 'wasm', key), 'files', 'mail-tls', 'b.wasm'));
  assert.equal(verifyEntry(root, 'wasm', key), 'corrupt');
  rmSync(entryPath(root, 'wasm', key), { recursive: true });
});
check('an extra file is detected', () => {
  storeEntry(root, 'wasm', key, src);
  writeFileSync(join(entryPath(root, 'wasm', key), 'files', 'extra.wasm'), 'x');
  assert.equal(verifyEntry(root, 'wasm', key), 'corrupt');
});
check('a missing manifest is detected', () => {
  rmSync(entryPath(root, 'wasm', key), { recursive: true });
  storeEntry(root, 'wasm', key, src);
  rmSync(join(entryPath(root, 'wasm', key), 'manifest.json'));
  assert.equal(verifyEntry(root, 'wasm', key), 'corrupt');
});

rmSync(scratch, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
