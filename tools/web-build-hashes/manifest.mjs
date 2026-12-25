#!/usr/bin/env bun
/**
 * The hash manifest of the web client a release serves (backlog entry "published web build hashes",
 * owner decision of 2026-12-24: invisible to ordinary users, available to experts).
 *
 * WHAT IT HASHES: exactly the static tree nginx serves, i.e. `build/client` overlaid by
 * `build/prerendered`, in that order, the way `Dockerfile.frontend` copies them (a prerendered file
 * wins over a client file of the same path). The server-rendered HTML is NOT in it: it is computed
 * per request, so no stable hash exists; every script and style it loads IS in the manifest.
 *
 * OUTPUT: `sha256sum` format (`<64 hex>  <path>`), paths relative to the served root, sorted by code-unit order (exact for the ASCII names a build emits),
 * LF line ends. Deterministic: the same tree always gives the same bytes, so the manifest itself can be
 * hashed and compared.
 *
 * Usage: `bun tools/web-build-hashes/manifest.mjs <client-dir> [<prerendered-dir>] > web-build-hashes.txt`
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const noop = () => {};

/**
 * Lists every regular file under `root` (dotfiles included: `.well-known` carries the App Links), as
 * paths relative to it with `/` separators.
 */
export function listFiles(root, log = noop, prefix = '') {
  log(`listFiles ${root}${prefix ? `/${prefix}` : ''}`);
  const out = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(root, log, rel));
    else if (entry.isFile()) out.push(rel);
    else {
      // A symlink or special file in the served tree is a fact the manifest cannot vouch for.
      log(`refusing ${rel}: neither a regular file nor a directory`);
      throw new Error(`web build hashes: ${rel} is neither a regular file nor a directory`);
    }
  }
  return out;
}

/** SHA-256 of one file, lowercase hex. */
export function hashFile(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * Builds the manifest text for the given roots, later roots overriding earlier ones for the same
 * relative path. A missing root is an error: an empty manifest would read as a valid one.
 */
export function buildManifest(roots, log = noop) {
  log(`buildManifest over ${roots.length} root(s)`);
  /** @type {Map<string, string>} relative path -> absolute path */
  const served = new Map();
  for (const root of roots) {
    if (!existsSync(root) || !statSync(root).isDirectory()) {
      throw new Error(`web build hashes: ${root} is not a directory`);
    }
    for (const rel of listFiles(root, log)) served.set(rel, join(root, rel));
  }
  if (served.size === 0) throw new Error('web build hashes: the build tree holds no file');
  const paths = [...served.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return paths.map((p) => `${hashFile(served.get(p))}  ${p}\n`).join('');
}

/** SHA-256 of the manifest text: ONE value an expert can compare for the whole build. */
export function manifestDigest(manifest) {
  return createHash('sha256').update(manifest).digest('hex');
}

if (import.meta.main) {
  const roots = process.argv.slice(2);
  if (roots.length === 0) {
    console.error('usage: manifest.mjs <client-dir> [<prerendered-dir>]');
    process.exit(2);
  }
  const manifest = buildManifest(roots, (m) => console.error(m));
  process.stdout.write(manifest);
  console.error(`manifest digest ${manifestDigest(manifest)} (${manifest.split('\n').length - 1} files)`);
}
