#!/usr/bin/env bun
/**
 * THE INLANG PLUGINS COME FROM PINNED LOCAL DEPENDENCIES, NEVER FROM A CDN.
 *
 * Release run of v1.10.1-alpha.7: paraglide fetched its plugins from jsdelivr, the fetch failed, and the
 * messages compiled incomplete. A build that downloads code is neither deterministic nor reproducible.
 * Also pins that the completeness guard exists and refuses a missing message module.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { missingMessageModules } from '../../../frontend/scripts/assert-paraglide-complete.mjs';

let failures = 0;
const ok = (what, cond) => {
  if (!cond) failures += 1;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${what}`);
};

const settings = JSON.parse(readFileSync('frontend/project.inlang/settings.json', 'utf8'));
const pkg = JSON.parse(readFileSync('frontend/package.json', 'utf8'));

for (const mod of settings.modules) {
  ok(`module ${mod} is a local path, not a URL`, !/^[a-z]+:\/\//i.test(mod));
  const name = mod.match(/node_modules\/(@inlang\/[^/]+)\//)?.[1];
  ok(`module ${mod} is a package under node_modules`, Boolean(name));
  ok(`${name} is a devDependency pinned to an exact version`, /^\d+\.\d+\.\d+$/.test(pkg.devDependencies?.[name] ?? ''));
}
ok('two plugins are declared', settings.modules.length === 2);

const dir = mkdtempSync(join(tmpdir(), 'paraglide-guard-'));
try {
  writeFileSync(join(dir, 'fr.json'), JSON.stringify({ $schema: 'x', a_key: 'A', b_key: 'B' }));
  mkdirSync(join(dir, 'out/messages'), { recursive: true });
  writeFileSync(join(dir, 'out/messages/a_key.js'), '');
  ok('a missing message module is reported', missingMessageModules(join(dir, 'fr.json'), join(dir, 'out')).join() === 'b_key');
  writeFileSync(join(dir, 'out/messages/b_key.js'), '');
  ok('a complete output passes', missingMessageModules(join(dir, 'fr.json'), join(dir, 'out')).length === 0);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(failures ? 1 : 0);
