#!/usr/bin/env bun
/**
 * THE PACKED-BODY MIDDLEWARE IS ONE FILE COPIED INTO EVERY NESTJS APP THAT UNPACKS A BODY.
 *
 * `packed-body.ts` (docs/wiki/frontend/json-body-leaf-budget.md, "The packed envelope") turns the one
 * text leaf a client sends past the edge WAF's 1000-leaf wall back into the body it meant. Each app
 * runs it from its own `src/`; a copy that drifted would unpack differently from the others, so this
 * fails on any byte of difference, in the file and in its spec.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const APPS = ['social-service', 'chat-delivery-service'];
const digest = (app, file) =>
  createHash('sha256')
    .update(readFileSync(join(ROOT, 'apps', app, 'src', file)))
    .digest('hex');

for (const file of ['packed-body.ts', 'packed-body.spec.ts']) {
  const first = digest(APPS[0], file);
  const drifted = APPS.slice(1).filter((app) => digest(app, file) !== first);
  if (drifted.length > 0) {
    console.error(
      `${file} of ${drifted.join(', ')} differs from the one of ${APPS[0]}: copy it again`
    );
    process.exit(1);
  }
}
for (const app of APPS) {
  const main = readFileSync(join(ROOT, 'apps', app, 'src', 'main.ts'), 'utf8');
  if (!/app\.use\(createUnpackJsonBody\(PACKED_ROUTES\)\)/.test(main)) {
    console.error(`${app}: main.ts does not mount createUnpackJsonBody(PACKED_ROUTES)`);
    process.exit(1);
  }
}
const clientBudget = readFileSync(
  join(ROOT, 'frontend', 'src', 'lib', 'utils', 'jsonLeafBudget.ts'),
  'utf8'
).match(/JSON_BODY_LEAF_BUDGET\s*=\s*(\d+)/)?.[1];
const serverBudget = readFileSync(
  join(ROOT, 'apps', APPS[0], 'src', 'packed-body.ts'),
  'utf8'
).match(/PACKED_LEAF_BUDGET\s*=\s*(\d+)/)?.[1];
if (!clientBudget || clientBudget !== serverBudget) {
  console.error(
    `PACKED_LEAF_BUDGET (${serverBudget}) must equal the client JSON_BODY_LEAF_BUDGET (${clientBudget})`
  );
  process.exit(1);
}
console.log(`packed-body: ${APPS.length} identical copies, each mounted`);
