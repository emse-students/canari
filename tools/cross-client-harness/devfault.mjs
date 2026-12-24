/**
 * THE PHONE'S API MADE UNREACHABLE WHILE ITS PUSH CHANNEL STAYS UP - per device, no root, no estate.
 *
 * ## Why this and not a proxy (measured 2026-12-23, Mi 9T, Android 16)
 *
 * The first design was a system HTTP proxy (`devproxy.mjs`). It holds the WebView's traffic and
 * NOTHING of the native push path: with the proxy ON, 100+ `PUSH_WAKE` envelope fetches and the whole
 * background admission ran with only six CONNECTs ever reaching it (`HttpURLConnection` in the
 * `CanariFirebaseMessagingService` process does not use the global proxy). A fault that the path under
 * test cannot see proves nothing, so it is kept for the page and this file is the one for the phone.
 *
 * ## The lever: strict Private DNS with a name that cannot resolve
 *
 *   adb shell settings put global private_dns_mode hostname
 *   adb shell settings put global private_dns_specifier blackhole.invalid
 *
 * Every NEW name lookup on the device fails (`UnknownHostException`, the same typed answer the app's
 * `Unreachable` branch reads), the network turns `validated=false`, and the long-lived FCM socket the
 * Play services already hold is NOT touched, so the wake still arrives. Restoring it makes the network
 * validate again, which is the real `network recovering` event the replay listens for. It acts on the
 * DEVICE (one phone, by serial), changes nothing in production code and nothing on the shared host.
 *
 * ## It cannot split ONE host by path, so the trigger is a LOG LINE
 *
 * An envelope wake fetches its envelope from the same API it then calls for the add lock. Blocking
 * from the start fails the envelope fetch (the frame is held, a different, older mechanism) and the
 * admission never starts. To reach the lock and the key-package fetch the fault must fall AFTER the
 * fetch: `--on-log <regex>` follows the phone's logcat and applies the fault on the first line that
 * matches (e.g. `processWelcomeRequestBackground: run start group=`). It ends on a FACT, never a clock.
 *
 *   bun devfault.mjs on  --serial <serial> [--on-log 'run start group=']
 *   bun devfault.mjs off --serial <serial>
 *   bun devfault.mjs status --serial <serial>
 *
 * `on` records the previous mode and specifier in a state file and `off` restores EXACTLY those, then
 * reads them back; a phone left with a broken resolver has no internet at all, so a setting that does
 * not read back is an error and `off` is safe to run twice.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The resolver name that cannot resolve (RFC 6761: `.invalid` never does). */
export const BLACKHOLE = 'blackhole.invalid';

/**
 * The `settings` writes that put a device in (`on`) or back from (`off`) the fault, as argv lists.
 *
 * @param {'on' | 'off'} direction
 * @param {{ mode: string, specifier: string | null }} previous what `on` found, restored by `off`
 * @returns {string[][]}
 */
export function settingsWrites(direction, previous) {
  const put = (key, value) => ['shell', 'settings', 'put', 'global', key, value];
  const del = (key) => ['shell', 'settings', 'delete', 'global', key];
  if (direction === 'on') return [put('private_dns_specifier', BLACKHOLE), put('private_dns_mode', 'hostname')];
  return [
    put('private_dns_mode', previous.mode),
    previous.specifier ? put('private_dns_specifier', previous.specifier) : del('private_dns_specifier'),
  ];
}

/** Normalises a `settings get` answer: the literal `null` means "unset". */
export const readSetting = (out) => (out.trim() === 'null' || out.trim() === '' ? null : out.trim());

/** True when `line` should fire the `--on-log` trigger. */
export const triggers = (line, re) => re.test(line);

/** An adb serial is letters, digits, `.`, `:`, `_` and `-` (USB serials and `host:port`); anything else is refused. */
export function assertSerial(serial) {
  if (typeof serial !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(serial)) {
    throw new Error(`--serial is required and must be an adb serial (the ONE device acted on), got "${serial}"`);
  }
  return serial;
}

/** The record of what `on` found, one file per device; the name is the sanitised serial. */
export const stateFile = (serial) => join(tmpdir(), `canari-devfault-${assertSerial(serial).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);

/** The real adb runner; tests pass a stub with the same shape `(serial, args) => stdout`. */
export function realAdb(serial, args) {
  const r = spawnSync('adb', ['-s', assertSerial(serial), ...args], { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  if (r.status !== 0) throw new Error(`adb ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}
const getter = (run) => (serial, key) => readSetting(run(serial, ['shell', 'settings', 'get', 'global', key]));

/**
 * Applies the fault. Idempotent: a second `on` keeps the FIRST run's record of the previous values.
 * The record is written BEFORE the first write; a read-back that fails rolls the device back to the
 * record before throwing, so a failed `on` never leaves the resolver broken.
 */
export function faultOn(serial, log = console.log, run = realAdb) {
  const get = getter(run);
  const file = stateFile(serial);
  if (!existsSync(file)) {
    const previous = { mode: get(serial, 'private_dns_mode') ?? 'opportunistic', specifier: get(serial, 'private_dns_specifier') };
    writeFileSync(file, JSON.stringify(previous));
  }
  const previous = JSON.parse(readFileSync(file, 'utf8'));
  try {
    for (const w of settingsWrites('on', previous)) run(serial, w);
    if (get(serial, 'private_dns_mode') !== 'hostname' || get(serial, 'private_dns_specifier') !== BLACKHOLE) {
      throw new Error('the fault did not read back');
    }
  } catch (e) {
    log(`${new Date().toISOString()} [devfault] ${serial} ON FAILED (${e.message}) - rolling back`);
    faultOff(serial, log, run);
    throw e;
  }
  log(`${new Date().toISOString()} [devfault] ${serial} DNS BLACKHOLE ON (was ${previous.mode}/${previous.specifier})`);
}

/**
 * Restores exactly what `on` found and reads it back. WITHOUT a record it never assumes the default
 * (that would overwrite a resolver this tool never touched): if the device is still blackholed it
 * REFUSES and says what to set by hand, otherwise there is nothing to restore. Safe to run twice.
 */
export function faultOff(serial, log = console.log, run = realAdb) {
  const get = getter(run);
  const file = stateFile(serial);
  if (!existsSync(file)) {
    if (get(serial, 'private_dns_specifier') === BLACKHOLE) {
      throw new Error(
        `no record of the previous resolver for ${serial} and it is still on ${BLACKHOLE}: set it by hand ` +
          `(adb -s ${serial} shell settings put global private_dns_mode <mode>; settings put|delete global private_dns_specifier)`
      );
    }
    log(`${new Date().toISOString()} [devfault] ${serial} nothing to restore (no record, not blackholed)`);
    return;
  }
  const previous = JSON.parse(readFileSync(file, 'utf8'));
  for (const w of settingsWrites('off', previous)) run(serial, w);
  if (get(serial, 'private_dns_mode') !== previous.mode || get(serial, 'private_dns_specifier') !== previous.specifier) {
    throw new Error('the restore did not read back');
  }
  rmSync(file, { force: true });
  log(`${new Date().toISOString()} [devfault] ${serial} DNS restored to ${previous.mode}/${previous.specifier}`);
}

const realLogcat = (serial) =>
  spawn('adb', ['-s', assertSerial(serial), 'logcat', '-v', 'threadtime', '-T', '1'], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } });

/**
 * Follows logcat and applies the fault on the first line matching `re`. Resolves with that line.
 * Rejects if adb drops (`error`, or `close` before a match), so a dropped adb never hangs the rig;
 * a SIGINT/SIGTERM while armed or after applying restores the device before exiting.
 */
export function armOnLog(serial, re, log = console.log, run = realAdb, spawnLogcat = realLogcat) {
  return new Promise((resolve, reject) => {
    const child = spawnLogcat(serial);
    let buf = '';
    let settled = false;
    const finish = (fn, v) => {
      if (settled) return;
      settled = true;
      child.kill();
      fn(v);
    };
    const onSignal = (sig) => {
      log(`${new Date().toISOString()} [devfault] ${sig} - restoring`);
      try {
        faultOff(serial, log, run);
      } catch (e) {
        log(`${new Date().toISOString()} [devfault] RESTORE FAILED: ${e.message}`);
      } finally {
        process.exit(130);
      }
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    log(`${new Date().toISOString()} [devfault] armed on /${re.source}/`);
    child.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (settled || !triggers(line, re)) continue;
        try {
          faultOn(serial, log, run);
          finish(resolve, line);
        } catch (e) {
          finish(reject, e);
        }
        return;
      }
    });
    child.on('error', (e) => finish(reject, new Error(`logcat failed: ${e.message}`)));
    child.on('close', (code) => finish(reject, new Error(`logcat ended (code ${code}) before a line matched`)));
  });
}

function arg(argv, name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  const serial = assertSerial(arg(rest, 'serial'));
  if (cmd === 'on') {
    const onLog = arg(rest, 'on-log');
    if (onLog) console.log(`triggered by: ${await armOnLog(serial, new RegExp(onLog))}`);
    else faultOn(serial);
  } else if (cmd === 'off') faultOff(serial);
  else if (cmd === 'status') console.log(`${getter(realAdb)(serial, 'private_dns_mode')}/${getter(realAdb)(serial, 'private_dns_specifier')}`);
  else {
    console.error('usage: devfault.mjs on|off|status --serial S [--on-log REGEX]');
    process.exit(2);
  }
}
