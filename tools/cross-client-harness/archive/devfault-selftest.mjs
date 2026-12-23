/**
 * THE DEVICE FAULT WRITES AND RESTORES EXACTLY THE SETTINGS IT SHOULD - pure half, no phone.
 *
 * A phone left on a resolver that cannot resolve has no internet at all, so `off` must restore what
 * `on` found, including "was unset", and the trigger must match the line it is armed on and no other.
 *
 *   bun archive/devfault-selftest.mjs
 */
import { BLACKHOLE, readSetting, settingsWrites, triggers } from '../devfault.mjs';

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
console.log(failures ? `\n${failures} FAILED` : '\nall ok');
process.exit(failures ? 1 : 0);
