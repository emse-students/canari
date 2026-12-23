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
 *   bun devfault.mjs on  --serial fa71073b [--on-log 'run start group=']
 *   bun devfault.mjs off --serial fa71073b
 *   bun devfault.mjs status --serial fa71073b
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

const stateFile = (serial) => join(tmpdir(), `canari-devfault-${serial}.json`);

function adb(serial, args) {
  const r = spawnSync('adb', ['-s', serial, ...args], { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  if (r.status !== 0) throw new Error(`adb ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}
const get = (serial, key) => readSetting(adb(serial, ['shell', 'settings', 'get', 'global', key]));

/** Applies the fault. Idempotent: a second `on` keeps the FIRST run's record of the previous values. */
export function faultOn(serial, log = console.log) {
  const file = stateFile(serial);
  if (!existsSync(file)) {
    const previous = { mode: get(serial, 'private_dns_mode') ?? 'opportunistic', specifier: get(serial, 'private_dns_specifier') };
    writeFileSync(file, JSON.stringify(previous));
  }
  const previous = JSON.parse(readFileSync(file, 'utf8'));
  for (const w of settingsWrites('on', previous)) adb(serial, w);
  if (get(serial, 'private_dns_mode') !== 'hostname' || get(serial, 'private_dns_specifier') !== BLACKHOLE) {
    throw new Error('the fault did not read back');
  }
  log(`${new Date().toISOString()} [devfault] ${serial} DNS BLACKHOLE ON (was ${previous.mode}/${previous.specifier})`);
}

/** Restores exactly what `on` found and reads it back. */
export function faultOff(serial, log = console.log) {
  const file = stateFile(serial);
  const previous = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { mode: 'opportunistic', specifier: null };
  for (const w of settingsWrites('off', previous)) adb(serial, w);
  if (get(serial, 'private_dns_mode') !== previous.mode || get(serial, 'private_dns_specifier') !== previous.specifier) {
    throw new Error('the restore did not read back');
  }
  rmSync(file, { force: true });
  log(`${new Date().toISOString()} [devfault] ${serial} DNS restored to ${previous.mode}/${previous.specifier}`);
}

/** Follows logcat and applies the fault on the first line matching `re`. Resolves with that line. */
export function armOnLog(serial, re, log = console.log) {
  return new Promise((resolve, reject) => {
    const child = spawn('adb', ['-s', serial, 'logcat', '-v', 'threadtime', '-T', '1'], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
    let buf = '';
    log(`${new Date().toISOString()} [devfault] armed on /${re.source}/`);
    child.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!triggers(line, re)) continue;
        child.kill();
        try {
          faultOn(serial, log);
          resolve(line);
        } catch (e) {
          reject(e);
        }
        return;
      }
    });
    child.on('error', reject);
  });
}

function arg(argv, name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  const serial = arg(rest, 'serial');
  if (!serial) throw new Error('--serial is required: the fault names the ONE device it acts on');
  if (cmd === 'on') {
    const onLog = arg(rest, 'on-log');
    if (onLog) console.log(`triggered by: ${await armOnLog(serial, new RegExp(onLog))}`);
    else faultOn(serial);
  } else if (cmd === 'off') faultOff(serial);
  else if (cmd === 'status') console.log(`${get(serial, 'private_dns_mode')}/${get(serial, 'private_dns_specifier')}`);
  else {
    console.error('usage: devfault.mjs on|off|status --serial S [--on-log REGEX]');
    process.exit(2);
  }
}
