import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, symlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildManifest, manifestDigest } from './manifest.mjs';

const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const ABC_SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'wbh-'));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, body);
  }
  return root;
}

describe('buildManifest', () => {
  it('lists every file in sha256sum format, sorted, dotfiles included', () => {
    const root = tree({ 'b.js': 'abc', 'a/z.css': '', '.well-known/assetlinks.json': 'abc' });
    try {
      expect(buildManifest([root])).toBe(
        `${ABC_SHA}  .well-known/assetlinks.json\n${EMPTY_SHA}  a/z.css\n${ABC_SHA}  b.js\n`
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('lets a later root override an earlier one, like the image copy order', () => {
    const client = tree({ 'robots.txt': 'old', 'x.js': 'abc' });
    const pre = tree({ 'robots.txt': '' });
    try {
      const m = buildManifest([client, pre]);
      expect(m).toContain(`${EMPTY_SHA}  robots.txt\n`);
      expect(m).toContain(`${ABC_SHA}  x.js\n`);
    } finally {
      rmSync(client, { recursive: true, force: true });
      rmSync(pre, { recursive: true, force: true });
    }
  });

  it('is deterministic and the digest changes with one byte', () => {
    const a = tree({ 'a.js': 'abc' });
    const b = tree({ 'a.js': 'abd' });
    try {
      expect(buildManifest([a])).toBe(buildManifest([a]));
      expect(manifestDigest(buildManifest([a]))).not.toBe(manifestDigest(buildManifest([b])));
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  });

  it('refuses a symlink in the served tree', () => {
    const root = tree({ 'a.js': 'abc' });
    try {
      symlinkSync(join(root, 'a.js'), join(root, 'link.js'));
      expect(() => buildManifest([root])).toThrow('neither a regular file');
    } catch (e) {
      if (e.code === 'EPERM') return; // no symlink right on this machine
      throw e;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a missing or empty tree instead of publishing an empty manifest', () => {
    const empty = tree({});
    try {
      expect(() => buildManifest([join(empty, 'nope')])).toThrow('not a directory');
      expect(() => buildManifest([empty])).toThrow('no file');
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
