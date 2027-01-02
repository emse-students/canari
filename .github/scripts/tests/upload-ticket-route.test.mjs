#!/usr/bin/env bun
/**
 * `^~ /api/media/upload/ticket/` is an UNAUTHENTICATED door into media-service (a phone with no access
 * token, only the ticket of one upload session). It must expose two things and no third: PUT a part,
 * GET which parts are held. Held on both sides, since `auth-request-coverage.test.mjs` cannot see a
 * `^~` block: the location is method-limited, and media-service has no other handler under it
 * (docs/wiki/services/media-streaming-upload.md).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO = join(import.meta.dirname, '..', '..', '..');
const failures = [];

const nginx = readFileSync(join(REPO, 'infrastructure', 'local', 'Dockerfile.frontend'), 'utf8')
  .split('\n')
  .map((line) => line.replace(/\\n\\\s*$/, '').trim())
  .filter((line) => !line.startsWith('#'));
const start = nginx.indexOf('location ^~ /api/media/upload/ticket/ {');
let block = '';
if (start < 0) {
  failures.push('the `^~ /api/media/upload/ticket/` location is gone, or no longer spelled so');
} else {
  let depth = 0;
  for (const line of nginx.slice(start)) {
    block += `${line}\n`;
    depth += line.split('{').length - line.split('}').length;
    if (depth === 0) break;
  }
  if (!/limit_except GET PUT \{\s*deny all;\s*\}/.test(block)) {
    failures.push('the ticket location is not limited to GET and PUT (`limit_except GET PUT { deny all; }`)');
  }
}

const EXPECTED = [
  "Get('upload/ticket/session/:id')",
  "Put('upload/ticket/session/:id/parts/:index')",
];
const sources = join(REPO, 'apps', 'media-service', 'src');
const handlers = readdirSync(sources, { recursive: true })
  .map(String)
  .filter((file) => file.endsWith('.controller.ts'))
  .flatMap((file) => [
    ...readFileSync(join(sources, file), 'utf8').matchAll(
      /^\s*@((?:Get|Post|Put|Patch|Delete|All|Head|Options)\(\s*['"`]\/?upload\/ticket[^)]*\))/gm
    ),
  ])
  .map((match) => match[1])
  .sort();
if (JSON.stringify(handlers) !== JSON.stringify(EXPECTED)) {
  failures.push(
    `media-service handlers under upload/ticket are ${JSON.stringify(handlers)}, expected exactly ${JSON.stringify(EXPECTED)}: a handler there answers without an account`
  );
}

if (failures.length) {
  for (const failure of failures) console.error(`FAIL  ${failure}`);
  process.exit(1);
}
console.log('OK: the ticket location takes GET and PUT only, over the two ticket handlers');
