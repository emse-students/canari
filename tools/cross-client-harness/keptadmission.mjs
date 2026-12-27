/**
 * THE KEPT-ADMISSION READING, JUDGED FROM A LOGCAT CAPTURE - three verdicts, no human reading the lines.
 *
 * The reading owed on the Mi 9T (backlog entry "Android: the kept admission ends admitted, and a clean
 * 3-push herd") is three claims about the phone's own log while `devfault.mjs` keeps its API
 * unreachable and its push channel up. This file turns each claim into a verdict over a saved logcat
 * (`adb -s <serial> logcat -d -v threadtime > capture.txt`, taken after the restore), so the lead's
 * reading is `devfault on --on-log`, the mint, `devfault off`, one capture, one command here.
 *
 *   bun keptadmission.mjs cold  --logcat capture.txt [--admitted yes|no]
 *   bun keptadmission.mjs warm  --logcat capture.txt
 *   bun keptadmission.mjs herd  --logcat capture.txt --held 5
 *
 * ## What each verdict claims (the app's own words, never a clock)
 *
 * - `cold`: with the API unreachable, every `welcome_request_pending` run that could not run for
 *   `UNREACHABLE` logs `UNREACHABLE for group=G -> kept for a replay`, NEVER `-> not retried, left to the foreground`;
 *   restoring the network logs `[PUSH_WAKE] replay pass source=network` and one `replay HANDLED` per
 *   kept request. That the device was then ADMITTED is not in the phone's log: the caller states it
 *   (`--admitted yes|no`, read from the server's member rows). Without it the verdict is INCONCLUSIVE
 *   at best, never PASS - a log cannot say a leaf exists.
 * - `warm`: the lines read `WARM_PROCESS ... kept`, and a later push shows `replay COLD_ONLY` at
 *   DEBUG (logcat level `D`) - at any other level the replay is noisy by design.
 * - `herd`: with N copies held and a burst of pushes, ONE `processWelcomeRequestBackground: run start
 *   group=` per held copy (the `welcome_request_pending -> groupId=` line is printed BEFORE the claim
 *   and is not counted), and no `excessive cpu` kill of the app. Two runs of one copy fail it.
 *
 * A capture with none of the lines a verdict turns on is VACUOUS (the reading did not happen), not a
 * PASS: the same rule as every row of this rig.
 */
import { readFileSync } from 'node:fs';

/**
 * Splits a `-v threadtime` logcat line into level, tag and message; a line that is not one (a banner,
 * a blank) yields null so it never counts.
 *
 * @param {string} line
 * @returns {{ level: string, tag: string, msg: string } | null}
 */
export function parseLine(line) {
  const m = /^\d\d-\d\d \d\d:\d\d:\d\d\.\d+\s+\d+\s+\d+\s+([VDIWEFA])\s+([^:]+?)\s*:\s(.*)$/.exec(line);
  return m ? { level: m[1], tag: m[2], msg: m[3] } : null;
}

/** The app's own tag: every kept, replay and run line is emitted under it (`CanariFirebaseMessagingService.TAG`). */
export const APP_TAG = 'CanariFCM';

const parsed = (text) => text.split('\n').map(parseLine).filter(Boolean);
/** The lines the app's push service wrote: the same words under another tag are somebody else's. */
const fromApp = (text) => parsed(text).filter((l) => l.tag === APP_TAG);

/** Fixed verdict order: a log that did not show the thing is not a pass. */
function finish(unmet, vacuous, inconclusive, detail) {
  const verdict = unmet.length ? 'FAIL' : vacuous ? 'VACUOUS' : inconclusive ? 'INCONCLUSIVE' : 'PASS';
  return { verdict, unmet, detail };
}

/** The group references of the requests kept for a given reason (`UNREACHABLE`, `WARM_PROCESS`, ...): the ONE line a hold writes. */
function keptGroups(lines, why) {
  const re = new RegExp(`^processWelcomeRequestBackground: ${why} for group=(\\S+) -> kept for a replay by the next event$`);
  const groups = new Set();
  let lastIndex = -1;
  lines.forEach((l, i) => {
    const m = re.exec(l.msg);
    if (m) {
      groups.add(m[1]);
      lastIndex = i;
    }
  });
  return { groups, lastIndex };
}

/**
 * COLD process: the unreachable requests are kept (counted by DISTINCT group, never by line: one group
 * kept by several pushes is one replay), no unreachable refusal is left to the foreground, and AFTER the
 * last kept line a network replay pass settled with nothing kept and nothing stopping it, with a
 * `replay HANDLED` for each kept group after that same point. The admission is the caller's to state.
 *
 * @param {string} logcat
 * @param {{ admitted?: boolean }} [opts] whether the server shows the device admitted (undefined = not read)
 */
export function judgeCold(logcat, { admitted } = {}) {
  console.log('[keptadmission] judgeCold');
  const lines = fromApp(logcat);
  const { groups, lastIndex } = keptGroups(lines, 'UNREACHABLE');
  const leftUnreachable = lines.filter((l) => /add-lock not acquired .*Unreachable.*-> not retried, left to the foreground/.test(l.msg));
  // A real pass is the summary with counts; `- no wake held` is the empty one and proves nothing was replayed.
  const settledPass = (l) => {
    const m = /^\[PUSH_WAKE\] replay pass source=network upgraded=(\d+) replayed=(\d+) .* kept=(\d+) untried=(\d+) stoppedAt=(\w+)/.exec(l.msg);
    return !!m && Number(m[3]) === 0 && Number(m[4]) === 0 && m[5].toLowerCase() === 'none' && Number(m[1]) + Number(m[2]) > 0;
  };
  const after = lines.slice(lastIndex + 1);
  const passes = after.filter(settledPass);
  const handled = after.filter((l) => /^\[PUSH_WAKE\] replay HANDLED\b/.test(l.msg));
  const unmet = [];
  if (leftUnreachable.length) unmet.push(`${leftUnreachable.length} unreachable refusal(s) were left to the foreground instead of kept`);
  if (groups.size && !passes.length) unmet.push('requests were kept but no settled network replay pass (kept=0, stoppedAt=none, something replayed) followed the last kept line');
  if (groups.size && passes.length && handled.length < groups.size) unmet.push(`${groups.size} group(s) kept but only ${handled.length} replay HANDLED after the last kept line`);
  if (admitted === false) unmet.push('the server shows the device NOT admitted after the replay');
  const detail = { keptGroups: groups.size, leftUnreachable: leftUnreachable.length, settledNetworkPasses: passes.length, replayHandledAfterKept: handled.length, admitted: admitted ?? null };
  console.log(`[keptadmission] cold ${JSON.stringify(detail)} unmet=${unmet.length}`);
  return finish(unmet, groups.size === 0 && leftUnreachable.length === 0, admitted === undefined, detail);
}

/** WARM process: BOTH halves are required - requests kept as `WARM_PROCESS`, and `replay COLD_ONLY` at DEBUG only. */
export function judgeWarm(logcat) {
  console.log('[keptadmission] judgeWarm');
  const lines = fromApp(logcat);
  const { groups } = keptGroups(lines, 'WARM_PROCESS');
  const coldOnly = lines.filter((l) => /^\[PUSH_WAKE\] replay COLD_ONLY\b/.test(l.msg));
  const loud = coldOnly.filter((l) => l.level !== 'D');
  const unmet = [];
  if (loud.length) unmet.push(`${loud.length} replay COLD_ONLY line(s) above DEBUG`);
  if (groups.size && !coldOnly.length) unmet.push('requests were kept as WARM_PROCESS but no later push showed replay COLD_ONLY');
  if (!groups.size && coldOnly.length) unmet.push('replay COLD_ONLY was shown but no request was kept as WARM_PROCESS');
  const detail = { warmKeptGroups: groups.size, coldOnly: coldOnly.length, coldOnlyAboveDebug: loud.length };
  console.log(`[keptadmission] warm ${JSON.stringify(detail)} unmet=${unmet.length}`);
  return finish(unmet, groups.size === 0 && coldOnly.length === 0, false, detail);
}

/**
 * THE HERD: one `run start group=` per held copy (fewer is unmet too: a copy that never ran was lost),
 * never two for the same group, and no cpu kill of exactly the app.
 *
 * @param {string} logcat
 * @param {{ held: number }} opts how many copies were held when the pushes were sent
 */
export function judgeHerd(logcat, { held }) {
  console.log(`[keptadmission] judgeHerd held=${held}`);
  if (!Number.isInteger(held) || held < 1) throw new Error(`--held must be a positive integer, got ${held}`);
  const runs = new Map();
  for (const l of fromApp(logcat)) {
    const m = /processWelcomeRequestBackground: run start group=(\S+)/.exec(l.msg);
    if (m) runs.set(m[1], (runs.get(m[1]) ?? 0) + 1);
  }
  const twice = [...runs].filter(([, n]) => n > 1);
  const total = [...runs.values()].reduce((a, b) => a + b, 0);
  // The kill line comes from the system's activity manager, so it is bound to the package, EXACTLY:
  // `fr.emse.canari.other` is not the app.
  const cpuKill = parsed(logcat).filter((l) => /excessive cpu/.test(l.msg) && /(?:^|[\s(=])fr\.emse\.canari(?![\w.])/.test(l.msg));
  const unmet = [];
  for (const [g, n] of twice) unmet.push(`group ${g} ran ${n} times in the burst`);
  if (total > held) unmet.push(`${total} runs for ${held} held copies`);
  if (total > 0 && runs.size < held) unmet.push(`only ${runs.size} distinct group(s) ran for ${held} held copies: a copy never ran`);
  if (cpuKill.length) unmet.push(`${cpuKill.length} excessive cpu kill line(s) of the app`);
  const detail = { held, runStarts: total, groups: runs.size, ranTwice: twice.map(([g]) => g), cpuKills: cpuKill.length };
  console.log(`[keptadmission] herd ${JSON.stringify(detail)} unmet=${unmet.length}`);
  return finish(unmet, total === 0, false, detail);
}

function arg(argv, name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  const file = arg(rest, 'logcat');
  if (!['cold', 'warm', 'herd'].includes(cmd) || !file) {
    console.error('usage: keptadmission.mjs cold|warm|herd --logcat FILE [--admitted yes|no] [--held N]');
    process.exit(2);
  }
  const text = readFileSync(file, 'utf8');
  const admittedArg = arg(rest, 'admitted');
  const result =
    cmd === 'cold'
      ? judgeCold(text, { admitted: admittedArg === undefined ? undefined : admittedArg === 'yes' })
      : cmd === 'warm'
        ? judgeWarm(text)
        : judgeHerd(text, { held: Number(arg(rest, 'held')) });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.verdict === 'PASS' ? 0 : 1);
}
