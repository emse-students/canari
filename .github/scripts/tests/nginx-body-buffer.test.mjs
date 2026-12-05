#!/usr/bin/env bun
/**
 * THE ROUTES THAT CARRY MEASURED BODIES KEEP THEM IN MEMORY (2026-11-13, widened 2026-12-02).
 *
 * nginx writes a request body above `client_body_buffer_size` (16k by default) to a temp file and
 * logs a warning each time: about 4300 a day on production from `/api/mls/` and `/api/channels`,
 * then the last few from the routes below. `/api/mls/` (1m), `/api/channels` and `/api/minesweeper`
 * (128k) and `/api/media` (10m: a request carries at most 8 MiB, so nothing is ever spooled) are sized
 * to the bodies they really carry. `/api/posts` keeps the default on purpose, and no route turns
 * request buffering off.
 *
 * Static, like the other nginx shape tests: CI has no Docker daemon to run nginx in.
 *
 * Usage: bun .github/scripts/tests/nginx-body-buffer.test.mjs [repo-root]
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..', '..', '..'));
const lines = readFileSync(join(ROOT, 'infrastructure', 'local', 'Dockerfile.frontend'), 'utf8')
  .split('\n')
  .map((l) => l.replace(/\\n\\$/, '').trim());

/** The directives of `location <name> {` up to its closing brace, comments dropped. */
function block(name) {
  const start = lines.findIndex((l) => l === `location ${name} {`);
  if (start === -1) return null;
  const body = [];
  let depth = 1;
  for (const line of lines.slice(start + 1)) {
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    if (depth <= 0) break;
    if (!line.startsWith('#')) body.push(line);
  }
  return body;
}

/** The buffer each route keeps, and why (see docs/wiki/infrastructure/nginx.md). */
const EXPECTED = {
  '/api/mls/': '1m',
  '/api/channels': '128k',
  '/api/minesweeper': '128k',
  '/api/media': '10m',
};
/** Upload routes left on nginx's default on purpose: a large body there is supposed to be spooled. */
const DEFAULT_BUFFER = ['/api/posts'];

const failures = [];
for (const [name, size] of Object.entries(EXPECTED)) {
  const body = block(name);
  if (!body) failures.push(`location ${name} not found`);
  else if (!body.includes(`client_body_buffer_size ${size};`))
    failures.push(`location ${name} must set client_body_buffer_size ${size}`);
}
for (const name of DEFAULT_BUFFER) {
  const body = block(name);
  if (!body) failures.push(`location ${name} not found (the upload control is blind)`);
  else if (body.some((l) => l.startsWith('client_body_buffer_size')))
    failures.push(`location ${name} is an upload route: it must keep nginx's default buffer`);
}
// The 10m buffer is only right if a request may be that big at all: the limit that applies (the
// location's own, else the server's) must be at least the buffer, or the buffer is dead config.
const MIB = { k: 1024, m: 1024 * 1024 };
const bytes = (v) => Number.parseInt(v, 10) * MIB[v.slice(-1)];
const limitOf = (body) => {
  const own = body?.find((l) => l.startsWith('client_max_body_size '));
  const server = lines.find((l) => l.startsWith('client_max_body_size '));
  const value = (own ?? server)?.replace(/^client_max_body_sizes+/, '').replace(/;$/, '');
  return value ? bytes(value) : 0;
};
if (limitOf(block('/api/media')) < 10 * MIB.m)
  failures.push('location /api/media must accept a body of at least 10m (client_max_body_size)');
// Buffering stays ON for the media upload: turning it off hands a half-sent body to media-service.
const media = block('/api/media');
if (media?.some((l) => l.startsWith('proxy_request_buffering')))
  failures.push(
    'location /api/media must keep proxy_request_buffering on (an aborted upload would reach media-service)'
  );

if (failures.length > 0) {
  console.error(`nginx-body-buffer: ${failures.length} problem(s)\n`);
  for (const f of failures) console.error(`  FAIL  ${f}`);
  process.exit(1);
}
console.log('nginx-body-buffer: every measured body route keeps a buffer sized to its bodies');
