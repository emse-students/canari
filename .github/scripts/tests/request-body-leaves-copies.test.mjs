#!/usr/bin/env bun
/**
 * THE REQUEST-BODY LEAF GUARD IS ONE FILE COPIED INTO EVERY NESTJS APP THAT TAKES A JSON BODY.
 *
 * `request-body-leaves.spec.ts` (docs/wiki/infrastructure/request-body-ceiling.md) computes from the
 * validation metadata the most JSON leaves a request body may carry, and fails above the shared host
 * WAF's ceiling. Each app runs it from its own `src/` because jest only sees its own tree. Only the
 * baseline JSON beside it differs between apps. A copy that drifted would be a guard that judges less
 * than the others, so this fails on any byte of difference.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const APPS = ['social-service', 'core-service', 'media-service', 'chat-delivery-service'];
const digest = (app) =>
  createHash('sha256')
    .update(readFileSync(join(ROOT, 'apps', app, 'src', 'request-body-leaves.spec.ts')))
    .digest('hex');

const first = digest(APPS[0]);
const drifted = APPS.slice(1).filter((app) => digest(app) !== first);
if (drifted.length > 0) {
  console.error(
    `request-body-leaves.spec.ts of ${drifted.join(', ')} differs from the one of ${APPS[0]}: copy it again`
  );
  process.exit(1);
}
// `common/loose-body.ts` (the body-field decorators) is one file too, in every app that has it.
const looseCopies = APPS.map((app) => join(ROOT, 'apps', app, 'src', 'common', 'loose-body.ts'))
  .filter((file) => existsSync(file))
  .map((file) => createHash('sha256').update(readFileSync(file)).digest('hex'));
if (new Set(looseCopies).size > 1) {
  console.error('common/loose-body.ts differs between the apps that carry it: copy it again');
  process.exit(1);
}
for (const app of APPS) {
  const baseline = JSON.parse(
    readFileSync(join(ROOT, 'apps', app, 'src', 'request-body-leaves.baseline.json'), 'utf8')
  );
  for (const key of ['exemptProperties', 'over', 'unbounded', 'untyped']) {
    if (!(key in baseline)) {
      console.error(`${app}: request-body-leaves.baseline.json lacks "${key}"`);
      process.exit(1);
    }
  }
  for (const [dto, entry] of Object.entries(baseline.over)) {
    if (!Number.isInteger(entry?.leaves) || entry.leaves <= 1000) {
      console.error(`${app}: over.${dto} must record its worst case as "leaves" (> 1000)`);
      process.exit(1);
    }
  }
}
// An app whose bodies are ALL classes keeps it so: its `untyped` list is empty for good (a new inline
// or `unknown` body would be invisible to the leaf guard and to the pipe's whitelist).
for (const app of ['chat-delivery-service', 'core-service', 'media-service']) {
  const baseline = JSON.parse(
    readFileSync(join(ROOT, 'apps', app, 'src', 'request-body-leaves.baseline.json'), 'utf8')
  );
  if (baseline.untyped.length > 0) {
    console.error(`${app}: request-body-leaves.baseline.json lists untyped bodies (${baseline.untyped.join(', ')}): give each a class`);
    process.exit(1);
  }
}
console.log(`request-body-leaves: ${APPS.length} identical copies`);
