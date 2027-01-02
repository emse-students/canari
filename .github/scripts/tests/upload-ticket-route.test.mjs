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

/** The string literals of a decorator's argument; `null` when it names a path this cannot read. */
function literals(args) {
  const text = args.trim();
  if (text === '') return [''];
  const path = text.startsWith('{') ? (text.match(/\bpath\s*:\s*(\[[^\]]*\]|[^,}]+)/)?.[1] ?? "''") : text;
  const found = [...path.matchAll(/'([^']*)'|"([^"]*)"|`([^`$]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  const rest = path.replace(/'[^']*'|"[^"]*"|`[^`$]*`/g, '').replace(/[\s,[\]]/g, '');
  return found.length && !rest ? found : null;
}

/**
 * Every handler of one controller source whose FULL path (the `@Controller` prefix and the method's
 * own) is under `media/upload/ticket`, spelled as `Verb full/path`; an unreadable path is reported,
 * never skipped.
 */
function ticketHandlers(source, file) {
  const out = [];
  let prefixes = [''];
  const decorator =
    /^[ \t]*@(Controller|Get|Post|Put|Patch|Delete|All|Head|Options|Search)\(((?:[^()]|\([^()]*\))*)\)/gm;
  for (const [, verb, args] of source.matchAll(decorator)) {
    const paths = literals(args);
    if (!paths) {
      failures.push(`${file}: @${verb}(${args.trim()}) names a path this gate cannot read`);
      continue;
    }
    if (verb === 'Controller') {
      prefixes = paths;
      continue;
    }
    for (const prefix of prefixes) {
      for (const path of paths) {
        const full = `${prefix}/${path}`.split('/').filter(Boolean).join('/');
        if (`${full}/`.startsWith('media/upload/ticket/')) out.push(`${verb} ${full}`);
      }
    }
  }
  return out;
}

// THE GATE'S OWN FIXTURE: a controller whose PREFIX carries the path, which no method spells.
const FIXTURE = `@Controller('media/upload/ticket')
export class Sneaky {
  @Post('session/:id/complete')
  complete() {}
}
@Controller({ path: 'media' })
export class Plain {
  @Delete('upload/ticket/session/:id')
  cancel() {}
  @Get('upload/session/:id')
  status() {}
}`;
const seen = ticketHandlers(FIXTURE, 'fixture');
const wanted = ['Post media/upload/ticket/session/:id/complete', 'Delete media/upload/ticket/session/:id'];
if (JSON.stringify(seen) !== JSON.stringify(wanted)) {
  failures.push(`the parser reads ${JSON.stringify(seen)} in its fixture, expected ${JSON.stringify(wanted)}`);
}

const EXPECTED = [
  'Get media/upload/ticket/session/:id',
  'Put media/upload/ticket/session/:id/parts/:index',
];
const sources = join(REPO, 'apps', 'media-service', 'src');
const handlers = readdirSync(sources, { recursive: true })
  .map(String)
  .filter((file) => file.endsWith('.controller.ts'))
  .flatMap((file) => ticketHandlers(readFileSync(join(sources, file), 'utf8'), file))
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
