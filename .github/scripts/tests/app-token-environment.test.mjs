// Every job that mints the arming App's token declares the ONE environment that holds its key.
// The App's private key lives only in the `automerge-app` environment, restricted to main and the release refs,
// which only admins and the App may create. A job that mints the token without declaring the environment
// would read nothing (or a repository-level copy, which the hardening deletes).
// a repository-level copy, which the hardening deletes). A new job joins by declaring it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ENV_NAME = 'automerge-app';
const MINT = 'actions/create-github-app-token';

/** Split a workflow into its jobs: name -> text of the block (two-space keys under `jobs:`). */
export function jobsOf(text) {
  const jobs = {};
  let inJobs = false;
  let cur = null;
  for (const line of text.split('\n')) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (inJobs && /^\S/.test(line) && !line.startsWith('#')) inJobs = false;
    if (!inJobs) continue;
    const m = /^  ([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (m) { cur = m[1]; jobs[cur] = ''; continue; }
    if (cur) jobs[cur] += line + '\n';
  }
  return jobs;
}

/** The jobs that mint the token but do not declare the environment at job level. */
export function offenders(text) {
  return Object.entries(jobsOf(text))
    .filter(([, body]) => body.includes(MINT))
    .filter(([, body]) => !new RegExp(`^    environment: ${ENV_NAME}\\s*$`, 'm').test(body))
    .map(([name]) => name);
}

let failures = 0;
const check = (ok, label) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failures++; };

// The check itself: a job that mints without the environment is caught, one that declares it is not.
const bad = 'jobs:\n  a:\n    runs-on: x\n    steps:\n      - uses: actions/create-github-app-token@v3\n';
const good = bad.replace('runs-on: x', `runs-on: x\n    environment: ${ENV_NAME}`);
check(offenders(bad).join() === 'a', 'a minting job without the environment is caught');
check(offenders(good).length === 0, 'a minting job with the environment passes');
check(offenders(bad.replace('    runs-on', `      environment: ${ENV_NAME}\n    runs-on`)).join() === 'a', 'a step-level mention is not the job-level declaration');

const dir = '.github/workflows';
let minting = 0;
for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
  const text = readFileSync(join(dir, f), 'utf8');
  minting += Object.values(jobsOf(text)).filter((b) => b.includes(MINT)).length;
  const bad = offenders(text);
  check(bad.length === 0, `${f}: every job minting the App token declares ${ENV_NAME}${bad.length ? ` (missing: ${bad.join(', ')})` : ''}`);
}
check(minting === 6, `six jobs mint the App token (found ${minting}); a new one must declare the environment and update this count`);
process.exit(failures ? 1 : 0);
