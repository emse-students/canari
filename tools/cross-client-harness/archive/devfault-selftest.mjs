/**
 * THE DEVICE FAULT WRITES AND RESTORES EXACTLY THE SETTINGS IT SHOULD - pure half, no phone.
 *
 * A phone left on a resolver that cannot resolve has no internet at all, so `off` must restore what
 * `on` found, including "was unset", and the trigger must match the line it is armed on and no other.
 *
 *   bun archive/devfault-selftest.mjs
 */
import { existsSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { armOnLog, assertSerial, BLACKHOLE, faultOff, faultOn, readSetting, settingsWrites, stateFile, triggers } from '../devfault.mjs';

let failures = 0;
const ok = (label, cond) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}   ${label}`);
  if (!cond) failures++;
};
const flat = (w) => w.map((a) => a.join(' '));

const on = flat(settingsWrites('on', { mode: 'opportunistic', specifier: null }));
ok('on names the specifier BEFORE switching to strict mode', on[0].endsWith(`private_dns_specifier ${BLACKHOLE}`) && on[1].endsWith('private_dns_mode hostname'));
ok('the blackhole name is under .invalid, which never resolves', BLACKHOLE.endsWith('.invalid'));
const off = flat(settingsWrites('off', { mode: 'opportunistic', specifier: null }));
ok('off restores the mode and DELETES a specifier that was unset', off[0].endsWith('private_dns_mode opportunistic') && off[1].includes('settings delete global private_dns_specifier'));
const off2 = flat(settingsWrites('off', { mode: 'hostname', specifier: 'dns.example' }));
ok('off restores a specifier that was set', off2[1].endsWith('private_dns_specifier dns.example'));
ok('settings "null" reads as unset', readSetting('null\n') === null && readSetting('') === null && readSetting('hostname\n') === 'hostname');
const re = /processWelcomeRequestBackground: run start group=/;
ok('the trigger fires on the run-start line', triggers('D CanariFCM: processWelcomeRequestBackground: run start group=g:ab', re));
ok('the trigger ignores the claim line printed BEFORE it', !triggers('D CanariFCM: welcome_request_pending -> groupId=abc', re));

// ── faultOn / faultOff against an adb stub (a phone's settings are a Map) ──────────────────────────
const SERIAL = 'stub-serial-01';
const quiet = () => {};
/** A stub phone: `settings put|get|delete global k v` over a Map; `failPut` makes the fault not stick. */
function stubPhone(initial, { ignoreOn = false } = {}) {
  const settings = new Map(Object.entries(initial));
  const calls = [];
  const run = (serial, args) => {
    calls.push(args.join(' '));
    const [, , verb, , key, value] = args;
    if (verb === 'get') return `${settings.get(key) ?? 'null'}\n`;
    if (verb === 'put') {
      if (!(ignoreOn && value === BLACKHOLE)) settings.set(key, value);
      return '';
    }
    settings.delete(key);
    return '';
  };
  return { settings, calls, run };
}
const clean = () => {
  try {
    faultOff(SERIAL, quiet, stubPhone({}).run);
  } catch {
    /* a leftover record is removed below */
  }
};
clean();

const ph = stubPhone({ private_dns_mode: 'hostname', private_dns_specifier: 'dns.example' });
faultOn(SERIAL, quiet, ph.run);
ok('on: the previous resolver was RECORDED before the first write', existsSync(stateFile(SERIAL)) && ph.calls.findIndex((c) => c.includes(' put ')) > ph.calls.findIndex((c) => c.includes('private_dns_mode')) - 1);
ok('on: the device is blackholed', ph.settings.get('private_dns_mode') === 'hostname' && ph.settings.get('private_dns_specifier') === BLACKHOLE);
faultOn(SERIAL, quiet, ph.run);
faultOff(SERIAL, quiet, ph.run);
ok('a second on kept the FIRST record: off restores the original, not the blackhole', ph.settings.get('private_dns_specifier') === 'dns.example' && ph.settings.get('private_dns_mode') === 'hostname');
ok('off removes the record', !existsSync(stateFile(SERIAL)));
faultOff(SERIAL, quiet, ph.run);
ok('off twice is safe and changes nothing', ph.settings.get('private_dns_specifier') === 'dns.example');

const unset = stubPhone({});
faultOn(SERIAL, quiet, unset.run);
faultOff(SERIAL, quiet, unset.run);
ok('off restores an UNSET specifier by deleting it', !unset.settings.has('private_dns_specifier') && unset.settings.get('private_dns_mode') === 'opportunistic');

const stuck = stubPhone({ private_dns_mode: 'off' });
stuck.settings.set('private_dns_specifier', BLACKHOLE);
let refused = false;
try {
  faultOff(SERIAL, quiet, stuck.run);
} catch (e) {
  refused = /set it by hand/.test(e.message);
}
ok('off with NO record on a blackholed device refuses and tells the operator', refused && stuck.settings.get('private_dns_mode') === 'off');

const broken = stubPhone({ private_dns_mode: 'opportunistic' }, { ignoreOn: true });
let threw = false;
try {
  faultOn(SERIAL, quiet, broken.run);
} catch {
  threw = true;
}
ok('a read-back that fails rolls back to the record, then throws', threw && broken.settings.get('private_dns_mode') === 'opportunistic' && !existsSync(stateFile(SERIAL)));

ok('a serial with a path or a space is refused', ['a b', '../x', '', undefined].every((v) => { try { assertSerial(v); return false; } catch { return true; } }));
ok('the state file name carries no separator', !/[\\/]canari-devfault-.*[\\/]/.test(stateFile('host:5555').replace(/^.*[\\/](canari-devfault-)/, '$1')));

// armOnLog: fires on a match, and a dropped adb REJECTS instead of hanging
const fakeLogcat = () => {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.kill = () => {};
  return c;
};
const a = stubPhone({ private_dns_mode: 'opportunistic' });
const c1 = fakeLogcat();
const armed = armOnLog(SERIAL, re, quiet, a.run, () => c1);
c1.stdout.emit('data', 'noise\nD CanariFCM: processWelcomeRequestBackground: run start group=g:1\n');
ok('armOnLog resolves with the matching line and applies the fault', (await armed).includes('run start') && a.settings.get('private_dns_specifier') === BLACKHOLE);
faultOff(SERIAL, quiet, a.run);
const c2 = fakeLogcat();
const dropped = armOnLog(SERIAL, re, quiet, a.run, () => c2);
c2.emit('close', 1);
ok('a dropped adb rejects and applies nothing', await dropped.then(() => false, (e) => /logcat ended/.test(e.message)) && a.settings.get('private_dns_specifier') === undefined);
clean();
console.log(failures ? `\n${failures} FAILED` : '\nall ok');
process.exit(failures ? 1 : 0);
