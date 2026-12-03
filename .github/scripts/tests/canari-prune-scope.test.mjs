#!/usr/bin/env bun
/**
 * EVERY DOCKER PRUNE IN A TRACKED SCRIPT OR WORKFLOW NAMES WHAT CANARI OWNS (2026-12-03, P1).
 *
 * The deploy ended on `image prune -af`, `container prune -f` and `builder prune -af` against the
 * whole daemon of a SHARED host, and every unused image of the other tenants went with each Canari
 * deploy - a co-tenant's whole rollback set among them. A destructive control needs an ALLOWLIST of
 * what it may touch (CLAUDE.md), so this fails on:
 *
 *   - an `image`, `container`, `volume` or `network` prune whose command carries no `label=` filter
 *     (the compose project label, or the image source label the release build stamps);
 *   - ANY `system`, `builder` or `buildx` prune: the first reaches every kind at once, and the build
 *     cache has no filter that names an owner, so neither can be scoped at all.
 *
 * What it reads: every tracked shell, python, javascript/typescript, YAML, Makefile, Dockerfile and
 * systemd/cron file. Comment lines are skipped (prose may NAME a prune), and so are backticked spans
 * in python (its docstrings are prose); a shell `\` continuation is joined first, so a filter on the
 * next line still counts. docs/wiki/cicd.md#housekeeping-only-what-canari-owns-2026-12-03.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..', '..', '..'));
const SELF = '.github/scripts/tests/canari-prune-scope.test.mjs';

const KINDS = 'image|container|volume|network|builder|buildx|system';
/**
 * `docker image prune`, `$DOCKER_CLI container prune`, `"$docker_cli" volume prune`: a word naming
 * docker right before the kind, so a log line or a `case` label that merely SAYS "image prune" is
 * not one. A docker command held in a variable whose name does not say docker is out of its sight.
 */
const SHELL_PRUNE = new RegExp(`docker[\\w}"']*\\s+(${KINDS})\\s+prune\\b`, 'i');
/** `docker("image", "prune", ...)`, `docker(kind, "prune", ...)` in python or javascript. */
const CALL_PRUNE = /docker\w*\s*\(.*["']prune["']/;
/** `spawnSync('docker', ['image', 'prune'])`: the kind and the verb as two quoted arguments. */
const ARGV_PRUNE = new RegExp(`["'](${KINDS})["']\\s*,\\s*["']prune["']`);
const UNSCOPABLE =
  /\b(system|builder|buildx)["']?\s+prune\b|["'](system|builder|buildx)["']\s*,\s*["']prune["']/;

/**
 * The violations in one file's text, as `{ line, text, why }`. PURE, so the self-test below can feed
 * it fixtures.
 */
export function violations(path, text) {
  const isPython = path.endsWith('.py');
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const start = i;
    let logical = lines[i];
    while (/\\\s*$/.test(logical) && i + 1 < lines.length)
      logical = logical.replace(/\\\s*$/, ' ') + lines[++i];
    const trimmed = logical.trim();
    if (/^(#|\/\/|\*|\/\*)/.test(trimmed)) continue;
    const code = isPython ? logical.replace(/`[^`]*`/g, '') : logical;
    const isPrune = SHELL_PRUNE.test(code) || CALL_PRUNE.test(code) || ARGV_PRUNE.test(code);
    if (!isPrune) continue;
    if (UNSCOPABLE.test(code)) {
      out.push({
        line: start + 1,
        text: trimmed,
        why: 'a system/builder/buildx prune cannot be scoped to Canari',
      });
    } else if (!/label=/.test(code)) {
      out.push({
        line: start + 1,
        text: trimmed,
        why: 'no label= filter: it reaches every tenant of the daemon',
      });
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
const n = (path, text) => violations(path, text).length;
check(
  'a host-wide image prune is refused',
  n('a.sh', "$DOCKER_CLI image prune -af --filter 'until=24h' || true"),
  1
);
check('a host-wide container prune is refused', n('a.sh', 'docker container prune -f'), 1);
check(
  'a builder prune is refused, whatever its filter',
  n('a.sh', "docker builder prune -af --filter 'until=168h'"),
  1
);
check(
  'a system prune is refused even with a label',
  n('a.yml', '        run: docker system prune -f --filter label=x=y'),
  1
);
check(
  'a project-labelled container prune passes',
  n('a.sh', 'docker container prune -f --filter "label=com.docker.compose.project=$P"'),
  0
);
check(
  'a label on a continuation line counts',
  n('a.sh', '$DOCKER image prune -f\\\n  --filter "label=org.opencontainers.image.source=$S"'),
  0
);
check(
  'a comment naming a prune is prose',
  n('a.sh', '# the old `docker image prune -af` took everything'),
  0
);
check(
  'a python call without a label is refused',
  n('p.py', '    output = docker(kind, "prune", "-f")'),
  1
);
check(
  'a python call with a label passes',
  n('p.py', '    output = docker("image", "prune", "-f", "--filter", f"label={L}")'),
  0
);
check('a python builder call is refused', n('p.py', '    docker("builder", "prune", "-f")'), 1);
check(
  'a python docstring naming a prune is prose',
  n('p.py', 'cannot tell, and `docker volume prune` neither'),
  0
);
check(
  'a javascript argv without a label is refused',
  n('x.mjs', "spawnSync('docker', ['image', 'prune', '-f'])"),
  1
);
check('an unrelated prune is not a docker prune', n('a.sh', 'git worktree prune'), 0);
check(
  'a log line that says "container prune" is not one',
  n('a.sh', 'printf \'WARN the container prune of project %s failed\\n\' "$p"'),
  0
);
check(
  'a sudo docker held in a variable is still read',
  n('a.sh', 'sudo docker image prune -af'),
  1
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
const listed = execFileSync('git', ['-C', ROOT, 'grep', '-lI', '-E', 'prune', '--', ...PATHSPECS], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\n')
  .filter((p) => p && p !== SELF);

console.log(`\nevery tracked script and workflow (${listed.length} mention "prune"):`);
let found = 0;
for (const path of listed) {
  for (const v of violations(path, readFileSync(join(ROOT, path), 'utf8'))) {
    console.log(`  FAIL ${path}:${v.line} - ${v.why}\n       ${v.text}`);
    found++;
  }
}
if (found === 0) console.log('  ok   no docker prune reaches beyond what Canari owns');
failures += found;

if (failures > 0) {
  console.log(
    `\n${failures} failure(s). Scope the prune with a label= filter, or enumerate Canari's own resources by name.`
  );
  process.exit(1);
}
