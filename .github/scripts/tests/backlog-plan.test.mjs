#!/usr/bin/env bun
/**
 * EVERY BACKLOG ENTRY NAMES THE VERSION IT IS PLANNED FOR, AND THE PLAN PAGE IS WHAT THOSE LINES SAY.
 *
 * WHY. The owner, 2026-11-13: every entry of the backlog is planned on a version, and the plan is
 * amended in the same pull request that adds an entry. A plan kept by hand beside the entries was
 * the roadmap's annexes: stale the day after. So each fragment of `docs/wiki/backlog.d/` carries
 * `target: <version>` under its title, `tools/backlog-plan/plan.mjs` derives `docs/wiki/plan.md`
 * from those lines, and this test fails when:
 *   1. a fragment has no `target:` line, or one naming a version outside `TIERS` (the one place
 *      the allowed set is written - every tier a real version number, no `later`);
 *   2. a reading (`Reading owed - ` title) targets anything but the earliest version without a
 *      `deferred: <date> <kind>: <why>` line (owner, 2026-12-27); a `waits-on-entry:` blocker whose entry
 *      is gone or planned later than the reading is refused too;
 *   3. the page `render()` produces does not list every entry exactly once, under its own version,
 *      or loses the `Readings owed` anchor the wiki links to, even when none is owed;
 *   4. a reading has no triage in its own file (`reading-bucket:`, `reading-when:`,
 *      `reading-procedure:`), or the readings outnumber `READING_CEILING` (a ratchet), or the
 *      stable-gate check (`owedAgainst`) stops seeing a reading that targets a version.
 *      Third triage in a week, 2026-12-11: the count went 86 -> 134 because nothing recorded, in
 *      the entry, what each reading was and how to take it. docs/wiki/readings-campaign-1-10-1.md.
 *   5. `docs/wiki/plan.md` is TRACKED. It is generated where it is read and gitignored
 *      (2026-11-21): committed, it made every open pull request conflict with every merge, because
 *      two pull requests filing a new entry each insert at the same line of it. A page nobody
 *      commits cannot be stale in git, and cannot conflict. docs/wiki/cicd.md, "The plan page is
 *      generated where it is read".
 *
 * Usage: bun .github/scripts/tests/backlog-plan.test.mjs [repo root]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { collect, owedAgainst, PAGE, READING_CEILING, READING_TITLE, render, TIERS } from '../../../tools/backlog-plan/plan.mjs';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..', '..', '..'));
let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const no = (m, details = []) => {
  failures++;
  console.error(`  FAIL  ${m}`);
  for (const d of details) console.error(`          ${d}`);
};

console.log('\nevery backlog entry names a planned version');
const { entries, problems } = collect(ROOT);
if (problems.length) no(`${problems.length} entr(ies) without a valid target`, problems);
else ok(`${entries.length} entries, each targeting one of ${TIERS.join(', ')}`);

console.log('\nthe generated page lists every entry once, under its version');
const page = render(entries);
const sections = new Map();
let tier = null;
for (const line of page.split('\n')) {
  const heading = /^## (\S+)$/.exec(line);
  if (heading) tier = heading[1];
  const link = /^- .*\]\(backlog\.d\/([^)]+)\)$/.exec(line);
  if (link) sections.set(link[1], [...(sections.get(link[1]) ?? []), tier]);
}
const misplaced = entries
  .filter((e) => e.target)
  .filter((e) => (sections.get(e.file) ?? []).join() !== e.target)
  .map((e) => `${e.file}: targets ${e.target}, listed under ${(sections.get(e.file) ?? ['nothing']).join(' and ')}`);
if (misplaced.length) no(`${misplaced.length} entr(ies) missing, doubled or misplaced on the page`, misplaced);
else ok(`${sections.size} entries listed, each once, under the version it targets`);
const readings = entries.some((e) => READING_TITLE.test(e.title));
if (!/^### Readings owed$/m.test(page)) no('the page has no `### Readings owed` heading, readings or not - every `plan.md#readings-owed` link is dead');
else ok(readings ? 'the `Readings owed` anchor is there' : 'no reading owed, and the `Readings owed` anchor is still there');

// GATE 9 READS THE TITLE: a `reading-owed-*` file whose heading does not match READING_TITLE is not
// counted as a reading, so a stable would ship unread with the gate green (found 2026-12-25: five
// files named like readings, none titled like one).
const blind = entries
  .filter((e) => /^reading-owed-/.test(e.file) && !READING_TITLE.test(e.title))
  .map((e) => `${e.file}: title "${e.title}" does not match ${READING_TITLE}`);
if (blind.length) no(`${blind.length} reading-owed file(s) the readings gate cannot see`, blind);
else ok('every reading-owed-* file is titled as a reading');

// A reading keeps the severity it was filed with: `P2 - Reading owed - x` is a reading AND a P2.
const scratch = mkdtempSync(join(tmpdir(), 'backlog-plan-'));
try {
  mkdirSync(join(scratch, 'docs', 'wiki', 'backlog.d'), { recursive: true });
  const tri = 'reading-bucket: C\nreading-when: now\nreading-procedure: Open the page on dev; PASS = it renders with no console error.\n';
  writeFileSync(join(scratch, 'docs', 'wiki', 'backlog.d', 'p2-x.md'), `## P2 - Reading owed - x\n\ntarget: ${TIERS[0]}\n${tri}`);
  const sample = collect(scratch);
  const e = sample.entries[0];
  const listed = render(sample.entries).includes('[x](backlog.d/p2-x.md)');
  if (sample.problems.length || !e?.reading || e.severity !== 'P2' || !listed) {
    no('a `P2 - Reading owed - x` entry is not a reading that keeps its P2', [JSON.stringify(e), ...sample.problems]);
  } else ok('a `P2 - Reading owed - x` entry lands under Readings owed with its P2 kept');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log('\n--owed fails closed on a fragment it cannot read');
// A reading whose `target:` line is malformed has target=null: it must not slip past the stable gate.
const gate = mkdtempSync(join(tmpdir(), 'backlog-owed-'));
try {
  mkdirSync(join(gate, 'docs', 'wiki', 'backlog.d'), { recursive: true });
  mkdirSync(join(gate, 'tools', 'backlog-plan'), { recursive: true });
  copyFileSync(join(ROOT, 'tools', 'backlog-plan', 'plan.mjs'), join(gate, 'tools', 'backlog-plan', 'plan.mjs'));
  writeFileSync(join(gate, 'docs', 'wiki', 'backlog.d', 'broken-reading.md'), '## Reading owed - broken\n\ntarget 1.10.1\n');
  const run = () => spawnSync(process.execPath, [join(gate, 'tools', 'backlog-plan', 'plan.mjs'), '--owed', TIERS[0]], { encoding: 'utf8' });
  const r = run();
  if (r.status === 1 && r.stderr.includes('broken-reading.md')) ok('a reading with a malformed target line fails --owed, naming the fragment');
  else no('a reading with a malformed target line did not fail --owed', [`status ${r.status}`, r.stderr, r.stdout]);
  rmSync(join(gate, 'docs', 'wiki', 'backlog.d', 'broken-reading.md'));
  const clean = run();
  if (clean.status === 0) ok('an empty backlog passes --owed');
  else no('an empty backlog failed --owed', [clean.stderr]);
} finally {
  rmSync(gate, { recursive: true, force: true });
}

console.log('\nevery reading carries its triage, the count has a ceiling, a stable is gated on its readings');
const owedReadings = entries.filter((e) => e.reading);
if (owedReadings.length > READING_CEILING) {
  no(`${owedReadings.length} readings, the ceiling is ${READING_CEILING}`, ['Take readings (delete the entry) rather than file more; raising READING_CEILING in plan.mjs is a visible, reviewed act.']);
} else ok(`${owedReadings.length} readings, within the ceiling of ${READING_CEILING}`);

// Mutation checks on synthetic fixtures: each guard must fire when its input is wrong.
const bare = mkdtempSync(join(tmpdir(), 'backlog-triage-'));
try {
  mkdirSync(join(bare, 'docs', 'wiki', 'backlog.d'), { recursive: true });
  const w = (n, body) => writeFileSync(join(bare, 'docs', 'wiki', 'backlog.d', n), body);
  w('p3-no-triage.md', `## P3 - Reading owed - y\n\ntarget: ${TIERS[0]}\n`);
  w('p3-bad-bucket.md', `## P3 - Reading owed - z\n\ntarget: ${TIERS[0]}\nreading-bucket: B\nreading-when: now\nreading-procedure: ${'x'.repeat(50)}\n`);
  const sample = collect(bare);
  const named = (f) => sample.problems.some((p) => p.startsWith(f));
  if (named('p3-no-triage.md') && named('p3-bad-bucket.md')) ok('a reading with no triage, or filed in a closed bucket, is refused');
  else no('a reading with no triage (or bucket B) is not refused', sample.problems);
  w('p3-bucket-f.md', `## P3 - Reading owed - f\n\ntarget: ${TIERS[0]}\nreading-bucket: F\nreading-when: now\nreading-procedure: ${'x'.repeat(50)}\n`);
  w('p3-bucket-i.md', `## P3 - Reading owed - i\n\ntarget: ${TIERS[0]}\nreading-bucket: I\nreading-when: now\nreading-procedure: ${'x'.repeat(50)}\n`);
  w('p3-bucket-t.md', `## P3 - Reading owed - t\n\ntarget: ${TIERS[0]}\nreading-bucket: T\nreading-when: now\nreading-procedure: ${'x'.repeat(50)}\n`);
  const sample2 = collect(bare);
  const named2 = (f) => sample2.problems.some((p) => p.startsWith(f));
  if (named2('p3-bucket-f.md') && !named2('p3-bucket-i.md') && !named2('p3-bucket-t.md')) ok('bucket F is closed, the emulator bucket I and the provoking-test bucket T are accepted');
  else no('buckets F (refused), I and T (accepted) are not as decided on 2026-12-11', sample2.problems);
  const owed = owedAgainst(sample.entries, TIERS[0]).length;
  if (owed === 2 && owedAgainst(sample.entries, TIERS[1]).length === 0) ok('the stable gate sees the readings that target its version, and only those');
  else no('owedAgainst does not return the readings targeting the version', [String(owed)]);
} finally {
  rmSync(bare, { recursive: true, force: true });
}

console.log('\na reading may target a later tier only with a machine-readable, checked deferral');
const defer = mkdtempSync(join(tmpdir(), 'backlog-defer-'));
try {
  mkdirSync(join(defer, 'docs', 'wiki', 'backlog.d'), { recursive: true });
  const w = (n, body) => writeFileSync(join(defer, 'docs', 'wiki', 'backlog.d', n), body);
  const tri = 'reading-bucket: E\nreading-when: next-alpha\nreading-procedure: Open the page on the phone; PASS = it renders with no console error.\n';
  const why = 'the bench iPhone is not detected over USB';
  w('r-bare.md', `## Reading owed - bare\n\ntarget: ${TIERS[1]}\n${tri}`);
  w('r-kind.md', `## Reading owed - kind\n\ntarget: ${TIERS[1]}\ndeferred: 2026-12-27 hardware-absent: ${why}\n${tri}`);
  w('r-badkind.md', `## Reading owed - badkind\n\ntarget: ${TIERS[1]}\ndeferred: 2026-12-27 lazy: ${why}\n${tri}`);
  w('r-gone.md', `## Reading owed - gone\n\ntarget: ${TIERS[1]}\ndeferred: 2026-12-27 waits-on-entry:nope.md: ${why}\n${tri}`);
  w('r-late.md', `## Reading owed - late\n\ntarget: ${TIERS[1]}\ndeferred: 2026-12-27 waits-on-entry:work-late.md: ${why}\n${tri}`);
  w('r-onwork.md', `## Reading owed - onwork\n\ntarget: ${TIERS[2]}\ndeferred: 2026-12-27 waits-on-entry:work-ok.md: ${why}\n${tri}`);
  w('r-self.md', `## Reading owed - self\n\ntarget: ${TIERS[1]}\ndeferred: 2026-12-27 waits-on-entry:r-self.md: ${why}\n${tri}`);
  w('r-onread.md', `## Reading owed - onread\n\ntarget: ${TIERS[2]}\ndeferred: 2026-12-27 waits-on-entry:r-kind.md: ${why}\n${tri}`);
  w('r-onchain.md', `## Reading owed - onchain\n\ntarget: ${TIERS[2]}\ndeferred: 2026-12-27 waits-on-entry:work-def.md: ${why}\n${tri}`);
  w('work-def.md', `## P2 - Work\n\ntarget: ${TIERS[1]}\ndeferred: 2026-12-27 owner-decision: ${why}\n`);
  w('r-prose.md', `## Reading owed - prose\n\ntarget: ${TIERS[1]}\n\nSome prose.\ndeferred: 2026-12-27 hardware-absent: ${why}\n\`\`\`\ndeferred: 2026-12-27 hardware-absent: ${why}\n\`\`\`\n${tri}`);
  w('r-future.md', `## Reading owed - future\n\ntarget: ${TIERS[1]}\ndeferred: 2999-01-01 hardware-absent: ${why}\n${tri}`);
  w('work-late.md', `## P2 - Work\n\ntarget: ${TIERS[2]}\n`);
  w('work-ok.md', `## P2 - Work\n\ntarget: ${TIERS[2]}\n`);
  const d = collect(defer);
  const named = (f) => d.problems.some((p) => p.startsWith(`${f}:`));
  const checks = [
    ['an undeferred later reading is refused', named('r-bare.md')],
    ['a reading with a valid blocker kind is accepted', !named('r-kind.md')],
    ['an unknown blocker kind is refused', named('r-badkind.md')],
    ['a wait on a vanished entry is refused', named('r-gone.md')],
    ['a wait on an entry planned later than the reading is refused', named('r-late.md')],
    ['a wait on itself is refused', named('r-self.md')],
    ['a wait on another reading is refused', named('r-onread.md')],
    ['a wait on an entry that is itself deferred is refused', named('r-onchain.md')],
    ['a deferred: line outside the header block (prose, fence) is no deferral', named('r-prose.md')],
    ['a deferral dated in the future is refused', named('r-future.md')],
    ['a wait on an entry planned no later than the reading is accepted', !named('r-onwork.md')],
  ];
  for (const [what, pass] of checks) pass ? ok(what) : no(`${what} - failed`, d.problems);
  const rendered = render(d.entries);
  if (rendered.includes('### Readings deferred to this version') && rendered.includes(`_deferred, 2026-12-27 hardware-absent: ${why}_`)) ok('the page lists a deferred reading with its blocker');
  else no('the page does not show the blocker of a deferred reading', [rendered]);
  if (owedAgainst(d.entries, TIERS[0]).length === 0 && owedAgainst(d.entries, TIERS[1]).some((e) => e.file === 'r-kind.md')) ok('--owed keeps listing only the readings targeting the asked version');
  else no('owedAgainst changed meaning for deferred readings');
} finally {
  rmSync(defer, { recursive: true, force: true });
}

console.log('\ndocs/wiki/plan.md is generated where it is read, never committed');
const rel = relative(ROOT, PAGE(ROOT)).split(sep).join('/');
try {
  execFileSync('git', ['rev-parse', '--git-dir'], { cwd: ROOT, stdio: 'ignore' });
} catch {
  console.error('FAIL this check needs a git checkout (it asks git whether plan.md is tracked and ignored); run it inside the repository, not an export');
  process.exit(1);
}
const tracked = execFileSync('git', ['ls-files', '--', rel], { cwd: ROOT, encoding: 'utf8' }).trim();
if (tracked) no(`${rel} is tracked`, ['Every merge would make every open pull request conflict on it again: `git rm --cached` it.']);
else ok(`${rel} is not tracked`);
let ignored = true;
try {
  execFileSync('git', ['check-ignore', '-q', '--no-index', rel], { cwd: ROOT });
} catch {
  ignored = false;
}
if (!ignored) no(`${rel} is not gitignored`, ['A generated page would sit in `git status` of every checkout, one `git add -A` from being committed.']);
else ok(`${rel} is gitignored`);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
