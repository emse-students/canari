#!/usr/bin/env bun
/**
 * EVERY DESTRUCTIVE DOCKER COMMAND IN A TRACKED SCRIPT OR WORKFLOW NAMES WHAT CANARI OWNS (2026-12-03,
 * P1).
 *
 * The deploy ended on `image prune -af`, `container prune -f` and `builder prune -af` against the
 * whole daemon of a SHARED host, and every unused image of the other tenants went with each Canari
 * deploy - a co-tenant's whole rollback set among them. A destructive control needs an ALLOWLIST of
 * what it may touch (CLAUDE.md), so this fails on:
 *
 *   - an `image`, `container`, `volume` or `network` PRUNE whose command carries no
 *     `label=<key>=<value>` filter (the compose project label, or the image source label the release
 *     build stamps) - a bare `label=<key>` matches every tenant that happens to set the key;
 *   - ANY `system`, `builder` or `buildx` prune: the first reaches every kind at once, and the build
 *     cache has no filter that names an owner, so neither can be scoped at all;
 *   - every REMOVAL BY NAME - `rmi`, `image|container|volume|network rm`, a bare `docker rm`,
 *     `xargs docker rm`, `compose down -v|--volumes|--rmi` - unless `ALLOWLIST` below names the
 *     site and says why the names it removes are Canari's own. A name is not a filter this test can
 *     read, so a person has to, once, in review.
 *
 * What it reads: every tracked shell, python, javascript/typescript, YAML, Makefile, Dockerfile and
 * systemd/cron file. A shell `\` continuation (and an unclosed python/js parenthesis) is joined
 * first, so a filter on the next line still counts; the line is then cut at `;`, `&&`, `||` and `|`,
 * and a segment is a docker command when it names docker, compose or a `$DC`/`dc` wrapper - so
 * `docker -H x image prune`, `sudo docker rmi` and `xargs -r docker rm` are all read. Comment lines,
 * single-quoted shell text (a log line SAYING "image prune") and backticked spans in python (its
 * docstrings are prose) are not commands. docs/wiki/cicd.md#housekeeping-only-what-canari-owns-2026-12-03.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..', '..', '..'));
const SELF = '.github/scripts/tests/canari-prune-scope.test.mjs';

/**
 * The removals by name a person has read and found to touch only Canari's own resources. `match` is
 * a substring of the logical line; an entry that excuses nothing FAILS, so the list cannot rot.
 */
export const ALLOWLIST = [
  {
    path: 'infrastructure/backup/restore-test.sh',
    match: 'docker rm -f "$CONTAINER"',
    reason:
      'the throwaway scratch PostgreSQL this script started itself (canari-restore-test-<its own pid>), removed on exit',
  },
  {
    path: 'infrastructure/backup/restore-test.sh',
    match: 'docker rm -f "$name"',
    reason:
      'stale scratch containers of earlier runs: only names with the prefix canari-restore-test-, which only this script creates (a case allowlist guards the loop)',
  },
  {
    path: 'infrastructure/lib/canari-housekeeping.sh',
    match: '$docker_cli image rm "$ref"',
    reason:
      'the planned refs: <registry>/<owner>/<repo>/<repository>:v<semver> only, never -f, never one a container uses',
  },
  {
    path: 'infrastructure/docker-prune/prune.py',
    match: 'docker("image", "rm", entry["ref"])',
    reason: "plan_release_removal's refs: RELEASE_PREFIX + a v<semver> tag only, never -f",
  },
  {
    // The deploy library and the frozen copies of it the rolling fixture replays.
    path: /^(infrastructure\/lib\/rolling\.sh|\.github\/scripts\/tests\/rolling-fixture\/rolling-[\w-]+\.sh)$/,
    match: '$DOCKER_CLI rm',
    reason:
      "a replica of this estate's own service, by the container id containers_of read from the compose project",
  },
  {
    path: 'infrastructure/deploy/deploy-environment.sh',
    match: '$DOCKER_CLI rm -f "$cid"',
    reason:
      "on_port_conflict: only a container whose compose project label is THIS estate's and whose service is edge or frontend",
  },
  {
    path: 'Makefile',
    match: '$(LOCAL_COMPOSE) rm -sf garage',
    reason: 'the garage service of the local developer estate, on a workstation',
  },
  {
    path: 'Makefile',
    match:
      'docker compose -f infrastructure/docker-compose.prod.yml --env-file infrastructure/.env down -v',
    reason:
      "reset-services-prod: compose down acts on ONE project, the file's own `name: canari-prod`; a manual target, never run by CD",
  },
  {
    path: 'Makefile',
    match: '$(LOCAL_COMPOSE) down -v',
    reason: 'the local developer estate, project $(LOCAL_PROJECT) (canari-local), on a workstation',
  },
  {
    path: 'Makefile',
    match: 'docker volume rm -f $(LOCAL_PROJECT)_garage_meta $(LOCAL_PROJECT)_garage_data',
    reason: 'two volumes of the local developer estate, by their project-prefixed names',
  },
  {
    path: 'infrastructure/authentik/test-blueprints.sh',
    match: 'compose down -v --remove-orphans',
    reason: 'the throwaway compose project the blueprint test created itself',
  },
  {
    path: '.github/scripts/tests/deploy-rolling.test.sh',
    match: 'dc down -v',
    reason: "the rolling fixture's own throwaway compose project, on a CI runner",
  },
  {
    path: '.github/scripts/tests/deploy-rolling.test.sh',
    match: 'docker image rm -f',
    reason: 'the rolltest/* images this test built itself, on a CI runner',
  },
  {
    path: '.github/scripts/tests/deploy-rolling.test.sh',
    match: 'docker rm -f "$late"',
    reason: 'a container this test started itself',
  },
  {
    path: '.github/scripts/tests/local-migrations.test.sh',
    match: 'docker rm -f "$CONTAINER"',
    reason: 'the throwaway database container this test started itself',
  },
];

const PRUNE_KINDS = 'image|container|volume|network|builder|buildx|system';
const UNSCOPABLE = /\b(system|builder|buildx)\s+prune\b/;
/** A label filter with a value: `label=<key>=<value>`, the value possibly a variable. */
const LABEL_KV = /label=[\w.\-/]+=[^\s"'=]+/;
/** A segment that runs docker: docker itself, compose, or a `$DC` / `dc` wrapper. */
const DOCKER_TOKEN = /docker|compose|\$\{?DC\b|(^|[\s(])dc\s/i;
/**
 * The removals by name, read in the part of a docker segment FROM its docker word (so a shell
 * `rm "$dir/docker-compose.yml"` is a file) up to an `exec` or `run` (whose `rm` runs inside a
 * container), with its single-quoted text dropped.
 */
const dockerWords = (bare) => bare.slice(bare.search(DOCKER_TOKEN)).split(/\s(exec|run)\s/)[0];
const BY_NAME = [
  /(^|\s)rmi(\s|$)/,
  /\b(image|container|volume|network)\s+rm\b/,
  /(^|\s)rm(\s|$)/,
  /\bdown\b.*(\s-[a-z]*v[a-z]*\b|--volumes|--rmi)/,
];
/** The same, as quoted argv elements: `docker("image", "rm", ...)`, `['volume', 'prune']`. */
const ARGV_PRUNE = new RegExp(
  `["'](${PRUNE_KINDS})["']\\s*,\\s*["']prune["']|docker\\w*\\s*\\(.*["']prune["']`
);
const ARGV_UNSCOPABLE = /["'](system|builder|buildx)["']\s*,\s*["']prune["']/;
const ARGV_BY_NAME =
  /["'](image|container|volume|network)["']\s*,\s*["']rm["']|["']rmi["']|docker\w*\s*\(\s*["']rm["']/;

/** Cut a shell logical line into commands at `;`, `&&`, `||` and `|`. */
const segments = (line) => line.split(/\|\||&&|;|\|/);

/**
 * The violations in one file's text, as `{ line, text, why, excused }`. PURE, so the self-test below
 * can feed it fixtures; `excused` names the allowlist entry that covers it, if any.
 */
export function violations(path, text, allowlist = ALLOWLIST) {
  const isPython = path.endsWith('.py');
  const isScript = /\.(py|mjs|js|cjs|ts)$/.test(path);
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const start = i;
    let logical = lines[i];
    while (/\\\s*$/.test(logical) && i + 1 < lines.length)
      logical = logical.replace(/\\\s*$/, ' ') + lines[++i];
    if (isScript) {
      let depth = (logical.match(/\(/g) ?? []).length - (logical.match(/\)/g) ?? []).length;
      while (depth > 0 && i + 1 < lines.length && i - start < 10) {
        const next = lines[++i];
        logical += ' ' + next.trim();
        depth += (next.match(/\(/g) ?? []).length - (next.match(/\)/g) ?? []).length;
      }
    }
    const trimmed = logical.trim();
    if (/^(#|\/\/|\*|\/\*)/.test(trimmed)) continue;
    const code = isPython ? logical.replace(/`[^`]*`/g, '') : logical;
    const found = [];
    if (ARGV_PRUNE.test(code)) {
      if (ARGV_UNSCOPABLE.test(code))
        found.push('a system/builder/buildx prune cannot be scoped to Canari');
      else if (!LABEL_KV.test(code))
        found.push('a prune with no label=<key>=<value> filter reaches every tenant');
    }
    if (ARGV_BY_NAME.test(code))
      found.push("a removal by name needs an allowlist entry saying why the names are Canari's");
    if (!isPython) {
      for (const segment of segments(code)) {
        const bare = segment.replace(/'[^']*'/g, "''");
        if (!DOCKER_TOKEN.test(bare)) continue;
        if (new RegExp(`\\b(${PRUNE_KINDS})\\s+prune\\b`).test(bare)) {
          if (UNSCOPABLE.test(bare))
            found.push('a system/builder/buildx prune cannot be scoped to Canari');
          else if (!LABEL_KV.test(segment))
            found.push('a prune with no label=<key>=<value> filter reaches every tenant');
        } else if (BY_NAME.some((re) => re.test(dockerWords(bare)))) {
          found.push(
            "a removal by name needs an allowlist entry saying why the names are Canari's"
          );
        }
      }
    }
    for (const why of new Set(found)) {
      const entry = allowlist.find(
        (e) =>
          (e.path instanceof RegExp ? e.path.test(path) : e.path === path) &&
          trimmed.includes(e.match)
      );
      const excusable = why.startsWith('a removal by name');
      out.push({ line: start + 1, text: trimmed, why, excused: excusable ? entry : undefined });
    }
  }
  return out;
}

let failures = 0;
const check = (name, got, want) => {
  if (got === want) {
    console.log(`  ok   ${name}`);
  } else {
    console.log(`  FAIL ${name} (got ${got}, want ${want})`);
    failures++;
  }
};

console.log('the detector, on fixtures:');
const n = (path, text) => violations(path, text, []).length;
const fixtures = [
  [
    'a host-wide image prune',
    'a.sh',
    "$DOCKER_CLI image prune -af --filter 'until=24h' || true",
    1,
  ],
  ['a host-wide container prune', 'a.sh', 'docker container prune -f', 1],
  [
    'a builder prune, whatever its filter',
    'a.sh',
    "docker builder prune -af --filter 'until=168h'",
    1,
  ],
  [
    'a system prune even with a label',
    'a.yml',
    '        run: docker system prune -f --filter label=x=y',
    1,
  ],
  [
    'a prune with a bare label key',
    'a.sh',
    'docker container prune -f --filter label=com.docker.compose.project',
    1,
  ],
  ['a prune with a global flag before the kind', 'a.sh', 'docker -H ssh://x image prune -af', 1],
  ['a prune through a $DC wrapper', 'a.sh', '"${DC[@]}" system prune -f', 1],
  ['an rmi', 'a.sh', 'sudo docker rmi "$id"', 1],
  ['an image rm -f', 'a.sh', 'docker image rm -f "$ref"', 1],
  ['an xargs docker rm', 'a.sh', 'docker ps -aq | xargs -r docker rm -f', 1],
  ['a volume rm', 'a.sh', 'docker volume rm "$v"', 1],
  ['a compose down -v', 'a.sh', 'docker compose -f x.yml down -v', 1],
  ['a compose down --rmi', 'Makefile', '\t@$(COMPOSE) down --rmi all', 1],
  ['a python call without a label', 'p.py', '    output = docker(kind, "prune", "-f")', 1],
  ['a python builder call', 'p.py', '    docker("builder", "prune", "-f")', 1],
  ['a python image rm', 'p.py', '            docker("image", "rm", entry["ref"])', 1],
  [
    'a javascript argv prune without a label',
    'x.mjs',
    "spawnSync('docker', ['image', 'prune', '-f'])",
    1,
  ],
  [
    'a project-labelled container prune',
    'a.sh',
    'docker container prune -f --filter "label=com.docker.compose.project=$P"',
    0,
  ],
  [
    'a label on a continuation line',
    'a.sh',
    '$DOCKER image prune -f \\\n  --filter "label=org.opencontainers.image.source=$S"',
    0,
  ],
  [
    'a python call with a key=value label across lines',
    'p.py',
    '    output = docker(\n        "image", "prune", "-f", "--filter", f"label=org.opencontainers.image.source={S}"\n    )',
    0,
  ],
  ['a comment naming a prune', 'a.sh', '# the old `docker image prune -af` took everything', 0],
  [
    'a python docstring naming a prune',
    'p.py',
    'cannot tell, and `docker volume prune` neither',
    0,
  ],
  ['an unrelated prune', 'a.sh', 'git worktree prune', 0],
  ['a file rm next to a docker command', 'a.sh', 'docker info >/dev/null; rm -f "$tmp"', 0],
  ['docker run --rm', 'a.sh', 'docker run --rm alpine true', 0],
  ['an rm inside a container', 'a.sh', 'dc exec -T caller rm -f "/tmp/x.stop"', 0],
  ['a shell rm of a file named docker-compose', 'a.sh', 'rm "$work/docker-compose.dev.yml"', 0],
  [
    'a log line that says "docker image prune"',
    'a.sh',
    'printf \'WARN the docker image prune failed\\n\' "$p"',
    0,
  ],
];
for (const [name, path, text, want] of fixtures)
  check(`${want ? 'refused' : 'passes'}: ${name}`, n(path, text), want);
check(
  'an allowlist entry excuses a removal by name, and only that',
  violations('a.sh', 'docker rm -f "$c"\ndocker image prune -af', [
    { path: 'a.sh', match: 'docker' },
  ])
    .map((v) => (v.excused ? 'excused' : 'refused'))
    .join(' '),
  'excused refused'
);

const PATHSPECS = [
  '*.sh',
  '*.bash',
  '*.py',
  '*.mjs',
  '*.js',
  '*.cjs',
  '*.ts',
  '*.yml',
  '*.yaml',
  '*Makefile*',
  '*Dockerfile*',
  '*.service',
  '*.timer',
  '*crontab*',
];
const listed = execFileSync(
  'git',
  [
    '-C',
    ROOT,
    'grep',
    '-lIiE',
    'docker|compose|\\bdc\\b|\\$\\{?DC\\b|prune|rmi',
    '--',
    ...PATHSPECS,
  ],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
)
  .split('\n')
  .filter((p) => p && p !== SELF);

console.log(
  `\nevery tracked script and workflow (${listed.length} name docker, compose or a prune):`
);
let found = 0;
const used = new Set();
for (const path of listed) {
  for (const v of violations(path, readFileSync(join(ROOT, path), 'utf8'))) {
    if (v.excused) {
      used.add(v.excused);
      continue;
    }
    console.log(`  FAIL ${path}:${v.line} - ${v.why}\n       ${v.text}`);
    found++;
  }
}
if (found === 0)
  console.log('  ok   no destructive docker command reaches beyond what Canari owns');
for (const entry of ALLOWLIST) {
  if (!used.has(entry)) {
    console.log(
      `  FAIL the allowlist entry ${String(entry.path)} "${entry.match}" excuses nothing - delete it`
    );
    found++;
  }
}
failures += found;

if (failures > 0) {
  console.log(
    `\n${failures} failure(s). Scope a prune with a label=<key>=<value> filter; a removal by name takes an ALLOWLIST entry saying why the names are Canari's.`
  );
  process.exit(1);
}
