#!/usr/bin/env bun
/**
 * EVERY EXTERNAL IMAGE A DOCKERFILE OR A COMPOSE FILE NAMES IS `name:tag@sha256:<digest>`.
 *
 * A tag is a name its publisher may move. `FROM rust:slim-bookworm` builds whatever the name points
 * at on the day of the build, so what runs is never what was scanned. The digest names one image for
 * ever, and the version stays beside it for a reader and for Dependabot, whose `docker` and
 * `docker-compose` ecosystems (`.github/dependabot.yml`) move the tag and the digest together.
 *
 * A PIN NOTHING UPDATES IS FROZEN, so every directory holding a Dockerfile or a compose file must be
 * read by one of those ecosystems; this test asserts the cover too.
 *
 * Exempt, by an explicit entry in EXEMPT with its reason (never silently):
 * - a build stage name (`FROM builder`) and `scratch`;
 * - the images this repository BUILDS (`${REGISTRY}/${IMAGE_PREFIX}/...:${TAG}`), whose digest does
 *   not exist until the build has run;
 * - files that no estate runs.
 *
 * THE CI WORKFLOWS ARE CHECKED TOO (`image:` of a service container, the image a `docker run` step
 * starts): Dependabot does not read them, so they are pinned by hand and would drift from what the
 * estates run. Each must carry a digest, and an image the deployed compose files also name (same
 * repository and tag) must carry the SAME digest: CI then exercises exactly what production runs.
 *
 * Usage: bun .github/scripts/tests/image-digest-pins.test.mjs
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const DIGEST = /@sha256:[0-9a-f]{64}$/;

/**
 * What is allowed to carry no digest, each with the reason. `file` matches the repo-relative path,
 * `ref` (optional) the image reference; an entry without `ref` exempts the whole file.
 */
export const EXEMPT = [
  {
    file: /^\.github\/scripts\/tests\/rolling-fixture\//,
    reason: 'a throwaway fixture the rolling-deploy self-test boots; it is never deployed',
  },
  {
    file: /^infrastructure\/local\/_archived\//,
    reason: 'kept for reference, built by nothing (also declared out of Dependabot on purpose)',
  },
  {
    file: /^infrastructure\/docker-compose\.(dev|prod)\.yml$/,
    ref: /^\$\{REGISTRY[^}]*\}\/\$\{IMAGE_PREFIX[^}]*\}\//,
    reason: 'an image this repository builds and pushes; its digest exists only after the build',
  },
  {
    file: /^infrastructure\/authentik\/compose\.yml$/,
    ref: /^ghcr\.io\/goauthentik\/server:/,
    reason:
      'the authentik release gate (ak_pin_image, ak_decide) reads this line as ONE literal orderable version and compares it with the running tag; a digest needs that logic taught first (backlog entry infrastructure-images-pins-and-dated-drift)',
  },
  {
    ref: /^scratch$/,
    reason: 'the empty image has no registry digest',
  },
];

/** Repo-relative paths of every tracked Dockerfile and compose file. */
export function trackedImageFiles(files) {
  return files.filter((path) => {
    const name = posix.basename(path);
    return /^Dockerfile(\..+)?$/.test(name) || /\.Dockerfile$/.test(name) || /^(docker-)?compose(\..+)?\.ya?ml$/.test(name) || /^docker-compose(\..+)?\.ya?ml$/.test(name);
  });
}

/** Every image reference of a file's text, `{ line, ref }`; stage aliases are resolved away. */
export function imageRefsOf(path, text) {
  const isDockerfile = !/\.ya?ml$/.test(path);
  const stages = new Set();
  const found = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/\s+#.*$/, '');
    if (isDockerfile) {
      const from = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
      if (!from) return;
      if (!stages.has(from[1].toLowerCase())) found.push({ line: index + 1, ref: from[1] });
      if (from[2]) stages.add(from[2].toLowerCase());
    } else {
      const image = /^\s*(?:-\s+)?image:\s*["']?([^\s"']+)["']?\s*$/.exec(line);
      if (image) found.push({ line: index + 1, ref: image[1] });
    }
  });
  return found;
}

/** The exemption covering `ref` in `path`, or undefined. */
export function exemptionOf(path, ref) {
  return EXEMPT.find((entry) => (!entry.file || entry.file.test(path)) && (!entry.ref || entry.ref.test(ref)));
}

/** The violations of one file: references with no digest and no exemption. */
export function unpinnedIn(path, text) {
  return imageRefsOf(path, text).filter(({ ref }) => !DIGEST.test(ref) && !exemptionOf(path, ref));
}

/** Directories (`/a/b`) read by the Dependabot ecosystems `docker` and `docker-compose`, per ecosystem. */
export function dependabotDirectories(text) {
  const result = { docker: [], 'docker-compose': [] };
  const blocks = text.split(/^\s*-\s+package-ecosystem:\s*/m).slice(1);
  for (const block of blocks) {
    const eco = /^["']?([\w-]+)["']?/.exec(block)?.[1];
    if (!(eco in result)) continue;
    const many = /^\s*directories:\s*\n((?:\s*-\s*\S+\s*\n?)+)/m.exec(block);
    const inline = /^\s*directories:\s*\[([^\]]*)\]/m.exec(block);
    const one = /^\s*directory:\s*(\S+)/m.exec(block);
    const raw = many ? many[1].split('\n').map((l) => l.replace(/^\s*-\s*/, '')) : inline ? inline[1].split(',') : one ? [one[1]] : [];
    for (const entry of raw) {
      const dir = entry.trim().replace(/^["']|["']$/g, '');
      if (dir) result[eco].push(dir);
    }
  }
  return result;
}

/** Whether Dependabot reads `file` through the ecosystem its kind belongs to. */
export function coveredByDependabot(file, directories) {
  const dir = '/' + (posix.dirname(file) === '.' ? '' : posix.dirname(file));
  const eco = /\.ya?ml$/.test(file) ? 'docker-compose' : 'docker';
  return directories[eco].includes(dir === '/' ? '/' : dir);
}

/** Docker run flags whose next token is a value, never the image. */
const VALUE_FLAGS = new Set(['-p', '-v', '-e', '--name', '--network', '-w', '-u', '--user', '--entrypoint', '--env-file', '--label', '-l', '--add-host', '--mount', '--platform']);

/** Every image reference a workflow's text starts: `image:` lines and the image of each `docker run`. */
export function workflowImageRefs(text) {
  const found = [];
  for (const m of text.matchAll(/^\s*(?:-\s+)?image:\s*["']?([^\s"']+)["']?\s*$/gm)) found.push(m[1]);
  const joined = text.replace(/\\\r?\n/g, ' ');
  for (const line of joined.split(/\r?\n/)) {
    const at = line.indexOf('docker run ');
    if (at < 0 || /^\s*#/.test(line)) continue;
    const tokens = line.slice(at + 'docker run '.length).trim().split(/\s+/);
    for (let i = 0; i < tokens.length; i += 1) {
      if (VALUE_FLAGS.has(tokens[i])) i += 1;
      else if (!tokens[i].startsWith('-')) {
        found.push(tokens[i]);
        break;
      }
    }
  }
  return found;
}

/** `{ nameTag, digest }` of a pinned reference, or null when it carries no digest. */
export function splitPin(ref) {
  const m = /^(.+)@(sha256:[0-9a-f]{64})$/.exec(ref);
  return m ? { nameTag: m[1], digest: m[2] } : null;
}

/** Problems of the workflow refs against the deployed pins (`Map nameTag -> Set digest`). */
export function workflowPinProblems(refs, deployed) {
  const out = [];
  for (const ref of refs) {
    const pin = splitPin(ref);
    if (!pin) out.push(`${ref} lacks @sha256:<digest>`);
    else if (deployed.has(pin.nameTag) && !(deployed.get(pin.nameTag).size === 1 && deployed.get(pin.nameTag).has(pin.digest))) {
      out.push(`${ref} differs from the digest the compose files pin for ${pin.nameTag}`);
    }
  }
  return out;
}

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) return console.log(`ok   ${name}`);
  failures += 1;
  console.error(`FAIL ${name}${detail ? `\n${detail}` : ''}`);
}

// --- the checker itself, on synthetic inputs (a mutation of a rule turns one of these red) ---------
const df = (body) => unpinnedIn('infrastructure/local/Dockerfile.x', body).map((u) => u.ref);
check('a tag-only FROM is reported', df('FROM rust:slim\n').join() === 'rust:slim');
check('a digest FROM passes', df(`FROM rust:slim@sha256:${'a'.repeat(64)} AS b\n`).length === 0);
check('a short digest is reported', df('FROM rust:slim@sha256:abc\n').length === 1);
check('a stage alias is not an image', df(`FROM rust:slim@sha256:${'a'.repeat(64)} AS b\nFROM b\n`).length === 0);
check('--platform before the image is parsed', df('FROM --platform=linux/amd64 nginx:1\n').join() === 'nginx:1');
const cy = (body) => unpinnedIn('infrastructure/local/docker-compose.yml', body).map((u) => u.ref);
check('a tag-only compose image is reported', cy('services:\n  a:\n    image: redis:8\n').join() === 'redis:8');
check('a bare compose image is reported', cy('    image: coturn/coturn\n').join() === 'coturn/coturn');
check('a digest compose image passes', cy(`    image: redis:8@sha256:${'b'.repeat(64)}\n`).length === 0);
check(
  'a built image is exempt only in the deployed compose files',
  unpinnedIn('infrastructure/docker-compose.prod.yml', '    image: ${REGISTRY:-ghcr.io}/${IMAGE_PREFIX:-x}/api:${TAG}\n').length === 0 &&
    cy('    image: ${REGISTRY:-ghcr.io}/${IMAGE_PREFIX:-x}/api:${TAG}\n').length === 1,
);
check('every exemption carries a reason', EXEMPT.every((entry) => entry.reason.length > 10));

const D = (c) => `sha256:${c.repeat(64)}`;
const dep = new Map([['redis:8', new Set([D('a')])]]);
check('a workflow image without digest is reported', workflowPinProblems(['redis:8'], dep).length === 1);
check('a workflow digest differing from the deployed one is reported', workflowPinProblems([`redis:8@${D('b')}`], dep).length === 1);
check('a workflow digest equal to the deployed one passes', workflowPinProblems([`redis:8@${D('a')}`], dep).length === 0);
check('an image the compose files never name only needs a digest', workflowPinProblems([`x:1@${D('c')}`], dep).length === 0);
check(
  'a docker run image is found past flags and values',
  workflowImageRefs('  docker run -d --name g -p 1:2 \\\n    -e A=b \\\n    img:1 /cmd -x\n').join() === 'img:1',
);
check('an image: line is found', workflowImageRefs('    image: pg:18@x\n').join() === 'pg:18@x');

// --- the repository -------------------------------------------------------------------------------
const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
const files = trackedImageFiles(tracked);
check('the tracked Dockerfiles and compose files are found', files.length >= 10, files.join('\n'));

for (const path of files) {
  const bad = unpinnedIn(path, readFileSync(join(ROOT, path), 'utf8'));
  check(
    `${path}: every image is pinned by digest`,
    bad.length === 0,
    bad.map((u) => `  line ${u.line}: ${u.ref} lacks @sha256:<digest> (resolve it with the registry, keep the tag)`).join('\n'),
  );
}

const directories = dependabotDirectories(readFileSync(join(ROOT, '.github', 'dependabot.yml'), 'utf8'));
for (const path of files) {
  if (EXEMPT.some((entry) => !entry.ref && entry.file.test(path))) continue;
  check(
    `${path}: its directory is read by Dependabot`,
    coveredByDependabot(path, directories),
    `  add ${posix.dirname(path)} to the ${/\.ya?ml$/.test(path) ? 'docker-compose' : 'docker'} ecosystem of .github/dependabot.yml`,
  );
}
check('the Dependabot parser reads both ecosystems', directories.docker.length > 0 && directories['docker-compose'].length >= 3, JSON.stringify(directories));

const deployed = new Map();
for (const path of files.filter((f) => /^infrastructure\/docker-compose\.(dev|prod)\.yml$/.test(f))) {
  for (const { ref } of imageRefsOf(path, readFileSync(join(ROOT, path), 'utf8'))) {
    const pin = splitPin(ref);
    if (!pin) continue;
    if (!deployed.has(pin.nameTag)) deployed.set(pin.nameTag, new Set());
    deployed.get(pin.nameTag).add(pin.digest);
  }
}
check('the deployed pins are read', deployed.size >= 4, [...deployed.keys()].join('\n'));
for (const path of tracked.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f))) {
  const refs = workflowImageRefs(readFileSync(join(ROOT, path), 'utf8'));
  const problems = workflowPinProblems(refs, deployed);
  check(`${path}: every image it starts is pinned like the deployed one`, problems.length === 0, problems.map((p) => `  ${p}`).join('\n'));
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall image pins hold');
