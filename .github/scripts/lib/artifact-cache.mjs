/**
 * A CONTENT-ADDRESSED, MACHINE-WIDE CACHE FOR GENERATED ARTEFACTS (owner, 2026-12-16).
 *
 * WHY. The WASM build (`frontend-generated`) cost ~360 s and was redone in every worktree on every
 * push although its output is a pure function of its inputs. Ten worktrees pushing meant ten
 * identical builds. The output is built once per machine and copied into every checkout that asks
 * for the same inputs.
 *
 * THE KEY IS A HASH OF THE INPUTS AND NOTHING ELSE: the caller passes every input that can change
 * the output as `name -> value` parts (tree hashes of the crates, the toolchain pin, tool versions,
 * the build recipe), and the key is the SHA-256 of their canonical form. No clock, no TTL, no
 * "latest": a changed input is a different key, so a stale entry is unreachable rather than
 * expired. Entries are never rewritten, so there is nothing to invalidate.
 *
 * A CORRUPT OR PARTIAL ENTRY CANNOT BE SERVED. A store writes into a temp directory beside the
 * entries and atomically renames it to `<key>`: the entry either exists whole or not at all, and a
 * crash leaves only a `.tmp-*` directory no key can name. Every entry also carries a manifest of
 * the SHA-256 of each file; a restore verifies it first, and an entry that fails (a disk fault, a
 * hand edit) is reported as corrupt, removed, and treated as a miss. Two stores of one key racing:
 * the loser's rename finds the entry and discards its copy (both are byte-identical by
 * construction).
 *
 * WHERE. Outside every repository: `CANARI_ARTIFACT_CACHE` if set, else `%LOCALAPPDATA%\canari\artifact-cache`
 * on Windows, `$XDG_CACHE_HOME` or `~/.cache` + `canari/artifact-cache` elsewhere. It only grows
 * (a few MB per distinct set of inputs); `rm -rf` the directory at any time, the next run rebuilds.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

/** Bumped when the entry layout changes, so an old layout is a miss and never misread. */
const SCHEMA = 1;
const MANIFEST = 'manifest.json';
const FILES = 'files';

/** The cache directory for this machine and user. */
export function cacheRoot(env = process.env, platform = process.platform, home = homedir()) {
  if (env.CANARI_ARTIFACT_CACHE) return env.CANARI_ARTIFACT_CACHE;
  if (platform === 'win32') {
    return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'canari', 'artifact-cache');
  }
  return join(env.XDG_CACHE_HOME || join(home, '.cache'), 'canari', 'artifact-cache');
}

/**
 * The key of one artefact: the hash of its kind and every input, in a canonical order. Same inputs
 * give the same key, any changed input (or kind, or schema) a different one.
 * @param {string} kind what is cached ("wasm")
 * @param {Record<string, string>} parts every input that can change the output
 */
export function cacheKey(kind, parts) {
  const names = Object.keys(parts).sort();
  if (names.length === 0) throw new Error('cacheKey: a key with no inputs would match everything');
  const canonical = JSON.stringify([SCHEMA, kind, names.map((n) => [n, String(parts[n])])]);
  return createHash('sha256').update(canonical).digest('hex');
}

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** Every file under <dir> as a posix-style relative path, sorted. */
function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(relative(dir, p).split('\\').join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

/** Files a checkout writes beside the artefact for its own bookkeeping, never part of it. */
const isBookkeeping = (rel) => rel.split('/').some((seg) => seg.startsWith('.canari-'));

/** The path of an entry. */
export const entryPath = (root, kind, key) => join(root, kind, key);

/**
 * Stores <srcDir> under <key>. Returns 'stored', or 'present' when the entry already exists (a
 * concurrent store or an earlier one). Throws when <srcDir> is missing or empty: caching nothing
 * would make every later restore a "hit" on an empty entry.
 */
export function storeEntry(root, kind, key, srcDir) {
  const final = entryPath(root, kind, key);
  if (existsSync(final)) return 'present';
  const files = listFiles(srcDir).filter((f) => !isBookkeeping(f));
  if (files.length === 0) throw new Error(`storeEntry: ${srcDir} holds no files to cache`);
  mkdirSync(join(root, kind), { recursive: true });
  const tmp = join(root, kind, `.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
  try {
    const manifest = {};
    for (const rel of files) {
      const to = join(tmp, FILES, rel);
      mkdirSync(join(to, '..'), { recursive: true });
      cpSync(join(srcDir, rel), to);
      manifest[rel] = sha256(to);
    }
    writeFileSync(join(tmp, MANIFEST), JSON.stringify({ schema: SCHEMA, key, files: manifest }));
    try {
      renameSync(tmp, final);
    } catch (e) {
      // The entry appeared while we copied (a racing store, byte-identical by construction): ours
      // is surplus. Anything else is a real failure.
      if (!existsSync(final)) throw e;
      return 'present';
    }
    return 'stored';
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * The state of an entry: 'miss' (absent), 'corrupt' (manifest or a file does not match), or 'hit'.
 * Pure read; `restoreEntry` acts on it.
 */
export function verifyEntry(root, kind, key) {
  const dir = entryPath(root, kind, key);
  if (!existsSync(dir)) return 'miss';
  try {
    const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8'));
    if (manifest.schema !== SCHEMA || manifest.key !== key) return 'corrupt';
    const have = listFiles(join(dir, FILES));
    const want = Object.keys(manifest.files).sort();
    if (have.join('\n') !== want.join('\n') || want.length === 0) return 'corrupt';
    for (const rel of want) {
      if (sha256(join(dir, FILES, rel)) !== manifest.files[rel]) return 'corrupt';
    }
    return 'hit';
  } catch {
    return 'corrupt';
  }
}

/**
 * Copies the entry into <destDir>, replacing what is there. Returns 'hit', 'miss' or 'corrupt'
 * (a corrupt entry is removed, so the caller's rebuild-and-store heals it). The copy goes to a
 * sibling directory and is swapped in, so an interrupted restore never leaves a half-written
 * destination under the real name.
 */
export function restoreEntry(root, kind, key, destDir) {
  const state = verifyEntry(root, kind, key);
  if (state === 'corrupt') {
    rmSync(entryPath(root, kind, key), { recursive: true, force: true });
    return 'corrupt';
  }
  if (state !== 'hit') return state;
  const staging = `${destDir}.restoring-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  cpSync(join(entryPath(root, kind, key), FILES), staging, { recursive: true });
  rmSync(destDir, { recursive: true, force: true });
  renameSync(staging, destDir);
  return 'hit';
}

/** Used by tests: the size of an entry's files, in bytes (0 when absent). */
export function entryBytes(root, kind, key) {
  const dir = join(entryPath(root, kind, key), FILES);
  if (!existsSync(dir)) return 0;
  return listFiles(dir).reduce((n, rel) => n + statSync(join(dir, rel)).size, 0);
}
