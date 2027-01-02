#!/usr/bin/env bun
/**
 * EVERY PRODUCTION SERVICE HAS A MEMORY CEILING (2027-01-02). Production had none, so one leaking
 * container could take the whole shared host, which also runs MiConnect and other sites. The services
 * are DERIVED from the compose file, so the next one is covered the day it is declared.
 *
 * Refused, per service: no `deploy.resources.limits.memory` (the mechanism of docker-compose.dev.yml),
 * a size Docker would not read, a `memswap_limit` below the ceiling, and for Redis a ceiling at or
 * under its own `--maxmemory` (the kernel would kill it before its eviction policy could act).
 * Why these sizes: docs/wiki/infrastructure/docker.md#memory-limits-in-production.
 *
 * Usage: bun .github/scripts/tests/compose-memory-limits.test.mjs [compose file]   (no network)
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FILE = resolve(process.argv[2] ?? join(ROOT, 'infrastructure', 'docker-compose.prod.yml'));

/**
 * A compose byte size (`512M`, `3g`, `2gb`) in bytes, or null when it is not one.
 * @param {unknown} value
 * @returns {number | null}
 */
export function bytes(value) {
  const m = /^(\d+(?:\.\d+)?)\s*([kmg])b?$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * 1024 ** ('kmg'.indexOf(m[2].toLowerCase()) + 1);
}

/**
 * Every reason a compose document is refused, one line each.
 * @param {{ services?: Record<string, any> }} doc
 * @returns {string[]}
 */
export function memoryProblems(doc) {
  const services = Object.entries(doc?.services ?? {});
  if (services.length === 0) return ['no service found (the derivation is blind)'];
  const out = [];
  for (const [name, service] of services) {
    const limit = service?.deploy?.resources?.limits?.memory;
    const ceiling = bytes(limit);
    if (ceiling === null) {
      out.push(`${name}: no readable deploy.resources.limits.memory (got ${limit ?? 'nothing'})`);
      continue;
    }
    const swap = service.memswap_limit;
    if (swap !== undefined && String(swap) !== '-1' && !(bytes(swap) >= ceiling)) {
      out.push(`${name}: memswap_limit ${swap} is below the memory limit ${limit}`);
    }
    const command = [service.command ?? []].flat();
    const at = command.indexOf('--maxmemory');
    if (at >= 0 && !(ceiling > bytes(command[at + 1]))) {
      out.push(`${name}: memory limit ${limit} is not above --maxmemory ${command[at + 1]}`);
    }
  }
  return out;
}

let failed = 0;
const check = (ok, label, detail) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) {
    failed++;
    if (detail) console.log(`       ${detail}`);
  }
};
const refused = (yaml) => memoryProblems(Bun.YAML.parse(yaml)).length > 0;
const limited = (memory, extra = '') =>
  `services:\n  a:\n    deploy:\n      resources:\n        limits:\n          memory: ${memory}\n${extra}`;

console.log('the detector itself');
check(!refused(limited('1G')), 'a limited service passes');
check(!refused('x-l: &l\n  deploy:\n    resources:\n      limits:\n        memory: 1G\nservices:\n  a:\n    <<: *l\n'), 'a limit merged from an anchor passes');
check(refused(`${limited('1G')}  b:\n    image: x\n`), 'a second service without a limit is refused');
check(refused(limited('plenty')), 'an unreadable size is refused');
check(refused(limited('1G', '    memswap_limit: 512M\n')), 'a swap limit below the memory limit is refused');
check(refused(limited('512M', '    command: [redis-server, --maxmemory, 2gb]\n')), 'a ceiling under --maxmemory is refused');
check(refused('services: {}\n'), 'a file with no service is refused');

console.log(FILE);
const problems = memoryProblems(Bun.YAML.parse(readFileSync(FILE, 'utf8')));
check(problems.length === 0, 'every service has a memory limit it can live under', problems.join('\n       '));

console.log(failed ? `\n${failed} failure(s)` : '\nall memory limits present');
process.exit(failed ? 1 : 0);
