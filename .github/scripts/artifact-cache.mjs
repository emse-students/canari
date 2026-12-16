#!/usr/bin/env bun
/**
 * CLI over lib/artifact-cache.mjs, called by `local-ci.sh` (`frontend_generated`).
 *
 *   artifact-cache.mjs key <kind> name=value...    prints the key of these inputs
 *   artifact-cache.mjs restore <kind> <key> <dir>  exit 0 and "hit", or exit 3 and "miss"/"corrupt"
 *   artifact-cache.mjs store <kind> <key> <dir>    prints "stored" or "present"
 *   artifact-cache.mjs root                        prints the cache directory
 *
 * A failure to restore or store is the caller's to log and survive (the cache is an accelerator:
 * a miss just means the build runs), so those exits are distinct from a hit.
 */
import { cacheKey, cacheRoot, restoreEntry, storeEntry } from './lib/artifact-cache.mjs';

const [cmd, kind, a, b] = process.argv.slice(2);
const say = (line) => process.stderr.write(`artifact-cache: ${line}\n`);
const root = cacheRoot();

if (cmd === 'root') {
  console.log(root);
} else if (cmd === 'key') {
  const parts = {};
  for (const arg of process.argv.slice(4)) {
    const i = arg.indexOf('=');
    if (i < 1) {
      say(`bad input '${arg}', expected name=value`);
      process.exit(2);
    }
    parts[arg.slice(0, i)] = arg.slice(i + 1);
  }
  console.log(cacheKey(kind, parts));
} else if (cmd === 'restore') {
  say(`restore ${kind} ${a.slice(0, 12)} into ${b} (cache ${root})`);
  const state = restoreEntry(root, kind, a, b);
  if (state === 'corrupt') say(`the entry ${a.slice(0, 12)} failed its manifest check and was removed`);
  console.log(state);
  process.exit(state === 'hit' ? 0 : 3);
} else if (cmd === 'store') {
  say(`store ${kind} ${a.slice(0, 12)} from ${b} (cache ${root})`);
  console.log(storeEntry(root, kind, a, b));
} else {
  say(`unknown command '${cmd ?? ''}'`);
  process.exit(2);
}
