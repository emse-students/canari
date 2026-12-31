/**
 * Pins `serverwindow.mjs`: the server's window reaches the ledger row, a dirty one demotes a PASS,
 * and an unreadable one is never recorded as clean. The reader is injected - no estate needed.
 */
import { foldServerWindow, serverWindowDetail, takeServerWindow } from '../serverwindow.mjs';

let failures = 0;
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    failures += 1;
    console.log(`FAIL ${label}\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}`);
  }
};

const quiet = () => [];
const clean = takeServerWindow(quiet, '2026-10-01T00:00:00.000Z');
check('a quiet window is clean', clean.clean, true);
check('and carries no dirt', clean.dirt, undefined);
check('and records where it began', clean.since, '2026-10-01T00:00:00.000Z');

const noisy = (service) => (service === 'core-service' ? ['totally unclassified line'] : []);
const dirty = takeServerWindow(noisy, '2026-10-01T00:00:00.000Z');
check('an unclassified line makes the window dirty', dirty.clean, false);
check('naming the service and the count', dirty.dirt['core-service'].unexplained.count, 1);
check('and the line', dirty.dirt['core-service'].unexplained.lines, ['totally unclassified line']);
check('other services are not blamed', Object.keys(dirty.dirt), ['core-service']);

// THE ROW DECIDES A 1.4.1 LINE (`srvlog.mjs` `ROW_RULES`): the same window is clean as DUP-1's and
// dirty as anybody else's, and the ledger names the line under `outOfRow`.
const dupLine = '[Nest] 1  - 10/24/2026, 12:43:51 PM     LOG [MessagingService] [COMMIT][commit-1234abcd] DUPLICATE group=g-1 device=web-a baseEpoch=4 - already accepted, answered again';
const dupReader = (service) => (service === 'chat-delivery-service' ? [dupLine] : []);
check('a duplicate commit is clean in the DUP-1 row that armed it', takeServerWindow(dupReader, 's', [], 'DUP-1').clean, true);
const elsewhere = takeServerWindow(dupReader, 's', [], 'FLOOR-1');
check('and dirty in FLOOR-1', elsewhere.clean, false);
check('recorded under outOfRow, with its count', elsewhere.dirt['chat-delivery-service'].outOfRow.count, 1);

// THE ROW'S OWN USERS PARTITION THE WINDOW (RM-5, 2026-12-23: PASS-DIRTY on whatever else ran on the shared
// dev in the same minutes). A line naming only OTHER users is reported under `foreign` and never gates; a
// line naming a subject, or nobody, stays ours to explain; with no subjects nothing is foreign.
const OURS = 'f7a9bb80';
const theirs = '[X] unclassified chatter for user=afc13486 in a mail round';
const mine = `[X] unclassified chatter for user=${OURS} in a mail round`;
const nobody = '[X] unclassified chatter naming nobody';
const mixed = (lines) => (service) => (service === 'core-service' ? lines : []);
check('another user\'s unclassified line does not gate a partitioned window', takeServerWindow(mixed([theirs]), 's', [OURS]).clean, true);
check('the same line gates an unpartitioned window', takeServerWindow(mixed([theirs]), 's', []).clean, false);
check('a line naming a subject still gates', takeServerWindow(mixed([mine]), 's', [OURS]).clean, false);
check('a line naming nobody still gates (infrastructure is ours to explain)', takeServerWindow(mixed([nobody]), 's', [OURS]).clean, false);

const down = takeServerWindow(() => {
  throw new Error('docker unreachable');
}, '2026-10-01T00:00:00.000Z');
check('an unreachable service is NOT clean', down.clean, false);
check('and the reason is recorded per service', Object.values(down.dirt).every((d) => /docker unreachable/.test(d.unreachable)), true);

const gatedClean = { verdict: 'PASS', detail: { clean: true } };
check('a PASS over a clean window stays PASS', foldServerWindow(gatedClean, clean).verdict, 'PASS');
check('and stays clean', foldServerWindow(gatedClean, clean).detail.clean, true);
const foldedDirty = foldServerWindow(gatedClean, dirty);
check('a PASS over a dirty window is PASS-DIRTY', foldedDirty.verdict, 'PASS-DIRTY');
check('and the row is no longer clean', foldedDirty.detail.clean, false);
check('with the server named beside the clients', foldedDirty.detail.dirt_server['core-service'].unexplained.count, 1);
check('a FAIL is never rewritten', foldServerWindow({ verdict: 'FAIL', detail: { clean: true } }, dirty).verdict, 'FAIL');
check('a dirty client stays dirty over a clean server', foldServerWindow({ verdict: 'PASS-DIRTY', detail: { clean: false } }, clean).detail.clean, false);
check('an unreachable window is not clean and says why', foldServerWindow(gatedClean, down).detail.dirt_server !== undefined, true);
check('no window leaves the row exactly as gate() made it', foldServerWindow(gatedClean, null), gatedClean);
check('and carries no serverClean, which marks the server as unobserved', 'serverClean' in foldServerWindow(gatedClean, null).detail, false);
check('the row carries the window and a flat flag', ['serverWindow', 'serverClean'].every((k) => k in foldedDirty.detail), true);
check('a hand-built report condenses the same way', serverWindowDetail({ since: 's', clean: true }), { since: 's', clean: true });

if (failures) {
  console.log(`${failures} failure(s)`);
  process.exit(1);
}
console.log('serverwindow-selftest OK');
