/**
 * THE KEPT-ADMISSION VERDICTS TURN ON THE LINES THE READING NAMES - pure half, no phone.
 *
 * Each verdict is proved against a synthetic threadtime capture and then against its mutation (the
 * line that must fail it), so a verdict that cannot fail is caught here.
 *
 *   bun archive/keptadmission-selftest.mjs
 */
import { judgeCold, judgeHerd, judgeWarm, parseLine } from '../keptadmission.mjs';

let failures = 0;
const ok = (label, cond) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}   ${label}`);
  if (!cond) failures++;
};
let n = 0;
const L = (level, msg, tag = 'CanariFCM') => `12-23 10:00:${String(n++ % 60).padStart(2, '0')}.000  1111  2222 ${level} ${tag}: ${msg}`;
const cap = (...lines) => lines.join('\n');

ok('a threadtime line is parsed', parseLine(L('D', 'hello'))?.msg === 'hello' && parseLine(L('W', 'x'))?.level === 'W');
ok('a banner is not a line', parseLine('--------- beginning of main') === null);

const KEPT = (g) => L('I', `processWelcomeRequestBackground: UNREACHABLE for group=${g} -> kept for a replay by the next event`);
const LEFT = L('W', 'processWelcomeRequestBackground: add-lock not acquired for group=g:cd (Unreachable: UnknownHostException) -> not retried, left to the foreground');
const PASS_NET = L('I', '[PUSH_WAKE] replay pass source=network upgraded=0 replayed=2 drained=0 ended=2 failed=0 kept=0 untried=0 stoppedAt=none');
const PASS_EMPTY = L('D', '[PUSH_WAKE] replay pass source=network - no wake held');
const PASS_STILL = L('W', '[PUSH_WAKE] replay pass source=network upgraded=0 replayed=0 drained=0 ended=0 failed=0 kept=2 untried=0 stoppedAt=STILL_UNREACHABLE');
const HANDLED = L('I', '[PUSH_WAKE] replay HANDLED env-1 lineWithdrawn=false');

const good = cap(KEPT('g:ab'), KEPT('g:cd'), HANDLED, HANDLED, PASS_NET);
ok('cold: kept, replayed and admitted is PASS', judgeCold(good, { admitted: true }).verdict === 'PASS');
ok('cold: one group kept by several pushes is ONE replay', judgeCold(cap(KEPT('g:ab'), KEPT('g:ab'), KEPT('g:ab'), HANDLED, PASS_NET), { admitted: true }).verdict === 'PASS');
ok('cold: the admission not read is INCONCLUSIVE, never PASS', judgeCold(good).verdict === 'INCONCLUSIVE');
ok('cold: the device not admitted FAILS', judgeCold(good, { admitted: false }).verdict === 'FAIL');
ok('cold MUTATION: an unreachable refusal left to the foreground FAILS', judgeCold(cap(KEPT('g:ab'), LEFT, HANDLED, PASS_NET), { admitted: true }).verdict === 'FAIL');
ok('cold MUTATION: no network replay pass after the kept lines FAILS', judgeCold(cap(KEPT('g:ab'), HANDLED), { admitted: true }).verdict === 'FAIL');
ok('cold MUTATION: the empty "no wake held" pass is not a replay', judgeCold(cap(KEPT('g:ab'), PASS_EMPTY, HANDLED), { admitted: true }).verdict === 'FAIL');
ok('cold MUTATION: a pass that stopped STILL_UNREACHABLE with kept=2 is not a replay', judgeCold(cap(KEPT('g:ab'), KEPT('g:cd'), PASS_STILL, HANDLED, HANDLED), { admitted: true }).verdict === 'FAIL');
ok('cold MUTATION: HANDLED lines from before the kept line do not count', judgeCold(cap(HANDLED, HANDLED, KEPT('g:ab'), KEPT('g:cd'), PASS_NET), { admitted: true }).verdict === 'FAIL');
ok('cold MUTATION: a pass BEFORE the last kept line is not the replay', judgeCold(cap(PASS_NET, KEPT('g:ab'), HANDLED), { admitted: true }).verdict === 'FAIL');
ok('cold MUTATION: fewer HANDLED than kept groups FAILS', judgeCold(cap(KEPT('g:ab'), KEPT('g:cd'), HANDLED, PASS_NET), { admitted: true }).verdict === 'FAIL');
ok('cold MUTATION: the same lines under another tag do not count', judgeCold(cap(...good.split('\n').map((x) => x.replace(' CanariFCM:', ' OtherApp:'))), { admitted: true }).verdict === 'VACUOUS');
ok('cold: a capture with no kept line is VACUOUS', judgeCold(cap(L('D', 'nothing here')), { admitted: true }).verdict === 'VACUOUS');

const WARM = L('I', 'processWelcomeRequestBackground: WARM_PROCESS for group=g:ab -> kept for a replay by the next event');
const COLD_ONLY = (lv) => L(lv, '[PUSH_WAKE] replay COLD_ONLY env-2 lineWithdrawn=false');
ok('warm: kept lines and COLD_ONLY at DEBUG is PASS', judgeWarm(cap(WARM, COLD_ONLY('D'))).verdict === 'PASS');
ok('warm MUTATION: COLD_ONLY above DEBUG FAILS', judgeWarm(cap(WARM, COLD_ONLY('I'))).verdict === 'FAIL');
ok('warm MUTATION: kept lines with no COLD_ONLY is not a PASS', judgeWarm(cap(WARM)).verdict === 'FAIL');
ok('warm MUTATION: COLD_ONLY with no kept line is not a PASS', judgeWarm(cap(COLD_ONLY('D'))).verdict === 'FAIL');
ok('warm MUTATION: the same lines under another tag do not count', judgeWarm(cap(WARM, COLD_ONLY('D')).split(' CanariFCM:').join(' OtherApp:')).verdict === 'VACUOUS');
ok('warm: an empty capture is VACUOUS', judgeWarm(cap(L('D', 'x'))).verdict === 'VACUOUS');

const RUN = (g) => L('D', `processWelcomeRequestBackground: run start group=${g}`);
const CLAIM = L('D', 'welcome_request_pending -> groupId=abc requester=u:d - full background processing');
const five = cap(CLAIM, CLAIM, ...['a', 'b', 'c', 'd', 'e'].map(RUN));
ok('herd: one run per held copy is PASS (the claim line is not counted)', judgeHerd(five, { held: 5 }).verdict === 'PASS');
ok('herd MUTATION: a copy run twice FAILS', judgeHerd(cap(five, RUN('a')), { held: 5 }).verdict === 'FAIL');
ok('herd MUTATION: fewer runs than held copies FAILS', judgeHerd(cap(...['a', 'b', 'c'].map(RUN)), { held: 5 }).verdict === 'FAIL');
ok('herd MUTATION: an excessive cpu kill of the app FAILS', judgeHerd(cap(five, L('I', 'excessive cpu 10090 during 300076 dur=1263194 limit=2 for fr.emse.canari', 'ActivityManager')), { held: 5 }).verdict === 'FAIL');
ok('herd: a package that only starts with the app id is not the app', judgeHerd(cap(five, L('I', 'excessive cpu 1 for fr.emse.canari.other', 'ActivityManager')), { held: 5 }).verdict === 'PASS');
ok('herd: another app killed for cpu is not ours', judgeHerd(cap(five, L('I', 'excessive cpu 1 for com.other.app', 'ActivityManager')), { held: 5 }).verdict === 'PASS');
ok('herd MUTATION: run lines under another tag do not count', judgeHerd(five.split(' CanariFCM:').join(' OtherApp:'), { held: 5 }).verdict === 'VACUOUS');
ok('herd: no run line at all is VACUOUS', judgeHerd(cap(CLAIM), { held: 5 }).verdict === 'VACUOUS');
ok('herd: held must be a positive integer', (() => { try { judgeHerd(five, { held: 0 }); return false; } catch { return true; } })());

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall good');
process.exit(failures ? 1 : 0);
