/**
 * THE PLAN BY VERSION, GENERATED FROM THE `target:` LINE OF EVERY BACKLOG ENTRY.
 *
 * WHY THIS EXISTS. The owner, 2026-11-13: *"Ce serait bien d'organiser TOUTES les entrees du backlog
 * selon un plan sur 1.7.0, les mineures, et 1.8.0 etc. Histoire d'avoir vraiment un plan pour la
 * suite."* A hand-kept plan is the roadmap's annexes again: 590 rows copied out of the entries, stale
 * the day after (its release train still forecast engagement packages two releases after they
 * shipped). So the version an entry is planned for lives IN the entry, as one line under its title -
 * `target: 1.8.0` - and this page is derived from those lines. Replanning is changing one line; no
 * file ever moves.
 *
 * WHAT A FRAGMENT MUST CARRY. `docs/wiki/backlog.d/<name>.md` opens with its `## ` title, and the
 * first non-blank line after it is `target: <version>`, one of `TIERS` below - the ONE place the
 * allowed set is written. Every tier is a real version number (owner, 2026-11-13: no `later`, no
 * `x`): an entry nobody will do is deleted with its evidence, not parked in a tier with no number.
 *
 * READINGS ARE A CHECKLIST OF THE EARLIEST TIER. An entry whose title opens with `Reading owed - ` (after an optional `P1 - `, `P2 - ` or `P3 - `, which keeps its place in the order)
 * is owed a measurement and nothing else (on a phone, on dev or on production). The owner,
 * 2026-11-13: *"au plus tot, marre de trainer ca"* - so a reading may only target the EARLIEST tier,
 * and the page lists them under one `### Readings owed` heading, an anchor that therefore never
 * moves, with or without a reading owed (it then reads "None owed").
 *
 * A DEFERRAL IS MACHINE-READABLE (owner, 2026-12-27, "Autoriser un report motive"): a reading may
 * target a later tier only with a `deferred: <date> <kind>: <why>` line, the kind one of
 * `DEFER_KINDS` or `waits-on-entry:<file>.md` (that entry must exist and target no later than the
 * reading). `--owed X` still lists only the readings targeting X, so a deferred reading never blocks
 * the stable it was moved past, and gate 9 needs no change.
 *
 * THE ORDER INSIDE A TIER. P1 first, then the entries with no severity (the chantiers, decisions and
 * questions the owner placed in the tier), then P2, then P3; inside a group the OLDEST first (the
 * owner's order of 2026-11-11), the age being the earliest `YYYY-MM-DD` in the title, else the first
 * one in the body; the file name breaks ties.
 *
 * THE PAGE IS GENERATED WHERE IT IS READ, AND NEVER COMMITTED (2026-11-21). It was committed from
 * 2026-11-13, and nearly every pull request touches an entry, so every merge to `main` left the
 * other open pull requests CONFLICTING on it and their automatic merge stalled until somebody
 * merged `main` by hand. The order above makes the collision certain: a new entry is the youngest
 * of its group, so two pull requests filing one each insert at the SAME line (15 pairs out of 15
 * conflicted). No order lifts it - two insertions between the same neighbours always conflict, so
 * a re-sorted page only moves the collisions. So `docs/wiki/plan.md` is gitignored, the git hooks
 * (`.husky/post-checkout`, `post-merge`, and the commit tier of `local-ci.sh`) rewrite it, and
 * `wiki-links.test.mjs` resolves the links into it from `render()`. The reasoning and the
 * measurement: docs/wiki/cicd.md, "The plan page is generated where it is read".
 *
 * Usage:
 *   bun tools/backlog-plan/plan.mjs            # write docs/wiki/plan.md (gitignored)
 *   bun tools/backlog-plan/plan.mjs --check    # exit 1 if a target is missing or unknown; writes nothing
 *   bun tools/backlog-plan/plan.mjs --owed 1.10.1   # the stable gate: exit 1 while a reading targets that version
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The allowed targets, in version order, earliest first. A shipped tier is removed from the head; a
 * new one is INSERTED where its version falls (1.8.1 between 1.8.0 and 1.9.0), its opening logged in
 * roadmap.md.
 */
export const TIERS = ['1.12.4', '1.12.5', '1.12.6', '1.12.7'];

/** The title prefix that makes an entry a reading - owed a measurement and nothing else. */
export const READING_PREFIX = 'Reading owed - ';

/** A reading title, with or without its severity: `Reading owed - X` or `P2 - Reading owed - X`. */
export const READING_TITLE = /^(?:P[123] - )?Reading owed - /;

/**
 * The buckets a reading may sit in, after the triage of 2026-12-11 (docs/wiki/readings-campaign-1-10-1.md):
 * C web or dev, D the Mi 9T, E the iPhone 12, G a read-only production measurement, H a build
 * mislabelled as a reading, I the Android emulator (UI-only readings, owner 2026-12-11), T closed by
 * an automated test that provokes a rare event (owner 2026-12-11). A (stale), B (the owner own hand)
 * and F (the school mailbox, closed as passed 2026-12-11) are never kept: the entry is deleted, so
 * none is allowed here.
 */
export const READING_BUCKETS = 'CDEGHIT';

/** When a reading can be taken: on the build already installed, or only on the next alpha. */
export const READING_WHEN = ['now', 'next-alpha'];

/**
 * Why a reading may target a later tier than the earliest (owner, 2026-12-27, "Autoriser un report
 * motive"): a closed set of blocker kinds, each written as a `deferred: <date> <kind>: <text>` line.
 * `waits-on-entry:<file>.md` names a backlog entry that must still exist and target a version no
 * later than the reading's own, so the wait cannot outlive what it waits on.
 */
export const DEFER_KINDS = ['hardware-absent', 'access-missing', 'owner-decision'];

/** One `deferred:` line: date, kind (or `waits-on-entry:<file>.md`), then a reason of some substance. */
const DEFERRED = /^deferred: (\d{4}-\d{2}-\d{2}) (hardware-absent|access-missing|owner-decision|waits-on-entry:([A-Za-z0-9._-]+\.md)): (.{15,})$/;

/**
 * The most readings the backlog may hold. A RATCHET: a new reading raises it in the same pull
 * request, in plain sight of the reviewer, instead of the count growing in silence (it went from 86
 * to 134 across three triages, 2026-12-06 to 2026-12-10). Lower it whenever readings are taken. Two
 * pull requests raising it in parallel each see their own count only: the second to merge leaves main
 * red, and the fix is one more raise (2026-12-19, #5057 and #5061).
 */
// Raised 5 -> 6 for the iOS Reduce Transparency reading (reading-owed-ios-reduce-transparency.md).
// Raised 6 -> 7 for the Mi 9T reading of the native TinyASR engine (reading-owed-android-native-tinyasr-transcription.md).
export const READING_CEILING = 7;

const VERSION = /^\d+\.\d+\.\d+$/;
const GROUPS = [
  { key: 'P1', label: 'P1 - security, or a user-facing path that is broken' },
  { key: '-', label: 'Chantiers, decisions and questions (no severity)' },
  { key: 'P2', label: 'P2 - correctness' },
  { key: 'P3', label: 'P3 - hygiene' },
];

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * The triage a reading carries in its own file: `reading-bucket:`, `reading-when:` and
 * `reading-procedure:` lines under `target:`. It lives IN the entry because a triage kept only in a
 * checklist or a decision text was redone from scratch by every sweep (2026-12-11).
 * @param {string[]} lines the file's lines
 * @returns {{bucket: string, when: string, procedure: string}}
 */
export function readTriage(lines) {
  const get = (key) => lines.find((l) => l.startsWith(`${key}: `))?.slice(key.length + 2).trim() ?? '';
  return { bucket: get('reading-bucket'), when: get('reading-when'), procedure: get('reading-procedure') };
}

/**
 * The `deferred:` lines of a fragment, parsed; an unparsable one is returned in `bad`.
 * @param {string[]} lines the file's lines
 * @returns {{ ok: Array<{date: string, kind: string, waitsOn: string|null, text: string}>, bad: string[] }}
 */
export function readDeferred(lines) {
  const ok = [];
  const bad = [];
  // Only the header block counts: the lines glued to `target:` with no blank line between them. A
  // `deferred:` quoted in prose, a procedure or a fenced block is text, not a deferral.
  const at = lines.findIndex((x) => x.startsWith('target: '));
  const header = [];
  for (let i = at < 0 ? lines.length : at + 1; i < lines.length && lines[i].trim() !== ''; i++) header.push(lines[i]);
  for (const l of header.filter((x) => x.startsWith('deferred:'))) {
    const m = DEFERRED.exec(l.trim());
    if (m && m[1] > new Date().toISOString().slice(0, 10)) bad.push(`${l.trim()} (dated in the future)`);
    else if (m) ok.push({ date: m[1], kind: m[3] ? 'waits-on-entry' : m[2], waitsOn: m[3] ?? null, text: m[4] });
    else bad.push(l.trim());
  }
  return { ok, bad };
}

/**
 * What is wrong with a reading's triage, one sentence each; empty when it is complete.
 * @param {{bucket: string, when: string, procedure: string}} t
 * @returns {string[]}
 */
export function triageProblems(t) {
  const out = [];
  if (t.bucket.length !== 1 || !READING_BUCKETS.includes(t.bucket)) {
    out.push(`a reading needs 'reading-bucket: <${READING_BUCKETS.split('').join('|')}>' (A, B and F are closed, not kept)`);
  }
  if (!READING_WHEN.includes(t.when)) out.push(`a reading needs 'reading-when: <${READING_WHEN.join('|')}>'`);
  if (t.procedure.length < 40) out.push("a reading needs a 'reading-procedure:' line saying what to do and what PASS looks like");
  return out;
}

/**
 * The readings still owed against a version. A stable ships the latest alpha of its version, so a
 * reading targeting it and still open means the stable would ship unread.
 * @param {ReturnType<typeof collect>['entries']} entries
 * @param {string} version
 */
export function owedAgainst(entries, version) {
  return entries.filter((e) => e.reading && e.target === version);
}

/**
 * Reads every fragment of `backlog.d/` into what the plan needs. Never throws on a bad fragment:
 * the problem is returned, so `--check` and the CI test can name every one at once.
 * @param {string} root the repository root
 * @returns {{ entries: Array<{file: string, title: string, target: string|null, severity: string, date: string, reading: boolean, deferred: Array<{date: string, kind: string, waitsOn: string|null, text: string}>}>, problems: string[] }}
 */
export function collect(root = ROOT) {
  const dir = join(root, 'docs', 'wiki', 'backlog.d');
  const entries = [];
  const problems = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md').sort()) {
    const lines = readFileSync(join(dir, file), 'utf8').replace(/\r/g, '').split('\n');
    const title = (lines[0] ?? '').replace(/^## +/, '').trim();
    const next = lines.slice(1).find((l) => l.trim() !== '') ?? '';
    const m = /^target: (\S+)$/.exec(next.trim());
    let target = m ? m[1] : null;
    if (!m) {
      problems.push(`${file}: the first line after the title must be 'target: <version>' (one of ${TIERS.join(', ')})`);
    } else if (!TIERS.includes(target) || !VERSION.test(target)) {
      problems.push(`${file}: 'target: ${target}' is not a planned version (${TIERS.join(', ')})`);
      target = null;
    }
    const reading = READING_TITLE.test(title);
    const deferred = readDeferred(lines);
    for (const b of deferred.bad) {
      problems.push(`${file}: unreadable '${b.slice(0, 60)}': write 'deferred: YYYY-MM-DD <${DEFER_KINDS.join('|')}|waits-on-entry:<file>.md>: <why, at least 15 characters>'`);
    }
    if (reading && target && target !== TIERS[0] && !deferred.ok.length) {
      problems.push(`${file}: a reading targets the earliest version, ${TIERS[0]}, not ${target}, unless it carries a 'deferred: <date> <blocker kind>: <why>' line (kinds: ${DEFER_KINDS.join(', ')}, waits-on-entry:<file>.md)`);
    }
    const triage = reading ? readTriage(lines) : null;
    if (reading) for (const p of triageProblems(triage)) problems.push(`${file}: ${p}`);
    const sev = /^P([123])\b/.exec(title);
    const date =
      /\d{4}-\d{2}-\d{2}/.exec(title)?.[0] ?? /\d{4}-\d{2}-\d{2}/.exec(lines.slice(1).join('\n'))?.[0] ?? '9999-99-99';
    entries.push({ file, title, target, severity: sev ? `P${sev[1]}` : '-', date, reading, triage, deferred: deferred.ok });
  }
  // A wait on an entry is true only while that entry exists and is planned no later than the reading.
  for (const e of entries) {
    for (const d of e.deferred.filter((x) => x.waitsOn)) {
      const w = entries.find((x) => x.file === d.waitsOn);
      if (!w) problems.push(`${e.file}: waits-on-entry:${d.waitsOn}, which does not exist (it shipped or was deleted: take the reading)`);
      else if (w.file === e.file) problems.push(`${e.file}: waits-on-entry names itself`);
      else if (w.reading) problems.push(`${e.file}: waits-on-entry:${d.waitsOn} is itself a reading, not a blocker`);
      else if (w.deferred.length) problems.push(`${e.file}: waits-on-entry:${d.waitsOn} is itself deferred, a chain with no real blocker`);
      else if (!w.target || !e.target || TIERS.indexOf(w.target) > TIERS.indexOf(e.target)) {
        problems.push(`${e.file}: waits-on-entry:${d.waitsOn} targets ${w.target}, later than the reading's ${e.target}`);
      }
    }
  }
  for (const t of TIERS) if (!VERSION.test(t)) problems.push(`TIERS holds '${t}', which is not a version number`);
  return { entries, problems };
}

/** A title as a link label: inner links flattened to their label, brackets escaped. */
function label(title) {
  return title.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/([[\]])/g, '\\$1');
}

const byAge = (a, b) => a.date.localeCompare(b.date) || a.file.localeCompare(b.file);

/**
 * The page, from the entries. Pure: the same fragments always give the same bytes.
 * @param {ReturnType<typeof collect>['entries']} entries
 * @param {string} [stamp] the provenance line (see `provenance`); empty in the tests, which compare entries only
 */
export function render(entries, stamp = '') {
  const out = [
    '# Plan - every open backlog entry, by version',
    '',
    ...(stamp ? [`<!-- ${stamp} -->`, ''] : []),
    '<!-- GENERATED by tools/backlog-plan/plan.mjs from the `target:` line of each docs/wiki/backlog.d/ file, and gitignored. Do not edit: change that line; the git hooks rewrite this page after every checkout, merge and commit, and `bun tools/backlog-plan/plan.mjs` does it by hand. -->',
    '',
    '**This page is generated, in your checkout, and never committed.** Each entry of [the backlog](backlog.d/README.md)',
    'names the version it is planned for in one line under its title (`target: 1.8.0`); this page lists',
    'them by version. To replan, change that line - `make test-ci-scripts` fails while an entry has no',
    'target or an unknown one. Versions are named, not dated',
    '(owner, 2026-11-13: *"les dates ne sont qu\'une estimation, en vrai on fait le plus vite',
    'possible"*). The hypotheses, the dated commitments and the log of every replanning are on the',
    '[roadmap](roadmap.md).',
    '',
    `Order inside a version: P1, then the entries with no severity, then P2, then P3; the oldest first`,
    'inside each group. The readings - an entry owed a measurement and nothing else - sit in the',
    'earliest version, as a checklist; one deferred later, with its blocker, is listed under that version.',
    '',
  ];
  for (const tier of TIERS) {
    const mine = entries.filter((e) => e.target === tier);
    out.push(`## ${tier}`, '');
    const work = mine.filter((e) => !e.reading);
    if (!work.length) out.push('_No entry planned beyond its readings._', '');
    for (const g of GROUPS) {
      const rows = work.filter((e) => e.severity === g.key).sort(byAge);
      if (!rows.length) continue;
      out.push(`**${g.label}**`, '');
      for (const e of rows) out.push(`- [${label(e.title)}](backlog.d/${e.file})`);
      out.push('');
    }
    const readings = mine.filter((e) => e.reading).sort(byAge);
    if (tier === TIERS[0]) {
      // The earliest tier ALWAYS carries the heading, even with nothing owed: CHANGELOG.md links to
      // `plan.md#readings-owed`, and the day the last reading closes must not break those links.
      out.push('### Readings owed', '');
      if (!readings.length) out.push('_None owed._', '');
    } else if (readings.length) {
      out.push('### Readings deferred to this version', '');
    }
    for (const e of readings) {
      const why = e.deferred.map((d) => `${d.date} ${d.kind === 'waits-on-entry' ? `waits on ${d.waitsOn}` : d.kind}: ${d.text}`).join('; ');
      out.push(`- [ ] ${why ? `_deferred, ${label(why)}_ ` : ''}[${label(e.title.replace(READING_TITLE, ''))}](backlog.d/${e.file})`);
    }
    if (readings.length || tier === TIERS[0]) out.push('');
  }
  return out.join('\n').replace(/\n+$/, '\n');
}

const STAMP = /^<!-- generated from commit (\w+)/m;

/**
 * Which commit the page was written from, and whether the backlog tree differed from it, so a page
 * that a hook-less git operation (`rebase --abort`, `reset --hard`, `stash pop`, `cherry-pick`,
 * `restore`) left behind says it is stale instead of looking current.
 * @returns {{ head: string, dirty: boolean }}
 */
export function provenance(root = ROOT) {
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
  return { head: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--', 'docs/wiki/backlog.d', 'docs/wiki/backlog.md').length > 0 };
}

/** Where the page lives. */
export const PAGE = (root = ROOT) => join(root, 'docs', 'wiki', 'plan.md');

if (import.meta.main) {
  const check = process.argv.includes('--check');
  const { entries, problems } = collect(ROOT);
  const owedAt = process.argv.indexOf('--owed');
  if (owedAt > 0) {
    // The stable gate: a stable of this version is refused while a reading still targets it.
    const version = process.argv[owedAt + 1] ?? '';
    // A fragment whose target line is malformed has target=null and would pass unseen: it is
    // a refusal too, naming the fragment, because the gate cannot tell what it owes.
    for (const p of problems) console.error(`FAIL ${version} cannot be decided, ${p}`);
    const owed = owedAgainst(entries, version);
    for (const e of owed) console.error(`FAIL ${version} still owes a reading: ${e.file}`);
    if (owed.length || problems.length) process.exit(1);
    console.log(`ok   no reading is owed against ${version}`);
    process.exit(0);
  }
  if (check) {
    for (const p of problems) console.error(`FAIL ${p}`);
    if (problems.length) process.exit(1);
    const page = PAGE();
    if (existsSync(page)) {
      const had = STAMP.exec(readFileSync(page, 'utf8'))?.[1];
      const { head } = provenance();
      if (had !== head) console.error(`WARN page generated from ${had ? had.slice(0, 9) : 'an unknown commit'}, HEAD is ${head.slice(0, 9)}: run bun tools/backlog-plan/plan.mjs`);
    } else console.error('WARN docs/wiki/plan.md is missing: run bun tools/backlog-plan/plan.mjs');
    console.log(`ok   every one of ${entries.length} entries targets a planned version`);
  } else {
    for (const p of problems) console.error(`WARN ${p}`);
    const { head, dirty } = provenance();
    writeFileSync(PAGE(), render(entries, `generated from commit ${head}${dirty ? ' + uncommitted backlog.d changes' : ''}; stale if HEAD differs: rerun bun tools/backlog-plan/plan.mjs`));
    console.log(`wrote docs/wiki/plan.md - ${entries.length} entries${problems.length ? `, ${problems.length} problem(s)` : ''}`);
  }
}
