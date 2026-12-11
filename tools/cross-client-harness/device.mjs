/**
 * WHICH CLIENT AN ATOM IS ABOUT, resolved once, in one place.
 *
 * WHY IT EXISTS: I WROTE THE SECOND COPY THE SAME DAY I WROTE THE FIRST. `login.mjs` gained
 * `--android`, `useDevice` and `ensure` on 2026-09-04; an hour later `pin.mjs` needed exactly the
 * same twelve lines and got them by copy. That is the duplication the user reported - *"tu as
 * recode des choses qui existaient deja"* - happening in real time, and a third command (`send.mjs`)
 * was about to make it three. Two copies of a resolver is two places for the phone-arming ladder to
 * drift, and a drift there means two atoms disagreeing about WHICH PHONE they are driving.
 *
 * IT RESOLVES, IT DOES NOT PARSE THE WORLD. Given the argv of any atom it answers the same four
 * questions - which named device, on which devtools port, as which account, and is it a phone - and
 * arms the phone when it is one. Nothing else belongs here: a gesture is not a device.
 *
 * **A DEVICE NAME CARRIES ITS PLATFORM.** `W1`/`W2`/`W3` are Chrome profiles, `A1`/`A2` are Android,
 * `I1` is the iPhone (`phone-ios.mjs`).
 * It is a convention rather than a probe on purpose: which client a run is about must be decidable
 * BEFORE anything is plugged in or woken, and asking adb what is attached cannot answer a question
 * about intent.
 */
import { APP_TAB } from './chat.mjs';
import { ACCOUNT_OF, PORTS } from './names.mjs';
import * as androidPhone from './phone.mjs';
import * as iosPhone from './phone-ios.mjs';
import { isEmulatorName, isIosName, seatName } from './phone-platform.mjs';

/**
 * `A1`, `A2`, ... (Android) and `I1`, ... (the iPhone) - the rig's spelling for "this client is a
 * phone app". Which phone module arms it follows the same letter, in {@link armIfPhone}.
 */
export const isPhoneName = (name) => /^A\d+$/.test(name ?? '') || isEmulatorName(name) || isIosName(name);

/**
 * WHICH DEVTOOLS TARGET TO ATTACH TO, for a client that may be a phone.
 *
 * **A PHONE IS NOT SERVED BY THE ESTATE, AND `APP_TAB` IS AN ESTATE HOST.** `frontendDist:
 * "../build"` means the Android app EMBEDS the frontend, so its WebView sits on
 * `http://tauri.localhost/...` and never on `localhost:8081`. Passing `APP_TAB` therefore matches
 * nothing on a phone and `client()` throws `no target on 9333 matching localhost:8081` - which says
 * the tab is missing when the truth is that the needle was written for a different platform.
 *
 * I WROTE THAT BUG TWICE IN ONE AFTERNOON, in `logs.mjs` and in `shot.mjs --webview`, which is why
 * this is a function rather than a line each of them gets right on its own. `state.mjs` had known
 * to pass `null` since long before; the knowledge existed and was not reachable.
 *
 * `null` means "whatever single target this port has", which is correct for the phone (one WebView)
 * and for the ad-hoc 9222 profile, and wrong for a browser where several tabs are open - hence the
 * estate host stays the needle there.
 */
export const tabMatchFor = ({ isPhone, port }) => (isPhone || port === 9222 ? null : APP_TAB);

/**
 * Reads `--device` / `--android` / `--port` / `--account` out of an argv, without arming anything.
 *
 * `--android` IS `--device A1`, and it contradicts a `--device` naming anything else rather than
 * silently winning: a run that says two different things about its target has a bug in the caller,
 * and guessing which half was meant is how the wrong phone gets driven.
 *
 * THE ACCOUNT IS DERIVED FROM THE DEVICE, never defaulted to a spelt key. A spelt key is an identity
 * in a public repository, and it is the wrong answer the moment the same command is pointed at the
 * other browser - the login then fails on credentials that are perfectly correct for someone else.
 *
 * @param argv typically `process.argv.slice(2)`
 * @param defaultPort the port to assume when nothing names a device (the historical W2 default)
 */
export function resolveDevice(argv, { defaultPort = PORTS.W2 } = {}) {
  const opt = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i === -1 ? fallback : argv[i + 1];
  };

  const android = argv.includes('--android');
  const spelt = seatName(opt('device', null));
  if (android && spelt && spelt !== 'A1') {
    throw new Error(`--android IS --device A1, so --device ${spelt} contradicts it`);
  }
  const device = android ? 'A1' : spelt;
  if (device && !PORTS[device]) {
    throw new Error(`unknown device ${device} - known: ${Object.keys(PORTS).join(' ')}`);
  }

  const port = Number(opt('port', device ? PORTS[device] : defaultPort));
  const forPort = Object.keys(PORTS).find((d) => PORTS[d] === port);
  const account = opt('account', device ? ACCOUNT_OF[device] : ACCOUNT_OF[forPort]);

  // `isPhone` FOLLOWS THE RESOLVED NAME, NOT THE SPELT ONE. This line already resolves a port back
  // to its device for `account` and for `device` itself, and then used to throw that away for
  // `isPhone` - so `--port 9333` was A1 for every purpose except the one that ARMS it. `armIfPhone`
  // no-opped, nothing re-established the adb forward, and the caller connected to a socket belonging
  // to a process that no longer existed.
  //
  // It cost COMM-18 twice on 2026-09-05. `unlockClient` spawns `pin.mjs --port <n> --account <n>`,
  // and that row FORCE-STOPS the app before following a deep link: the devtools socket is named
  // after the pid (`webview_devtools_remote_<pid>`), so the relaunched app answers on a different
  // one and `http://127.0.0.1:9333/json/list` returns ECONNRESET. The row recorded `a1Gate: LOCKED`
  // - a phone that was never reached, reported as a phone that refused its PIN.
  const resolved = device ?? forPort ?? null;
  return { device: resolved, port, account, isPhone: isPhoneName(resolved) };
}

/**
 * The SAME QUESTION FOR SEVERAL CLIENTS: which set is this command about.
 *
 * WHY IT TAKES BOTH SPELLINGS, AND WHY THAT IS NOT A FALLBACK PATH. The rig grew two vocabularies
 * for one fact: every atom written since `device.mjs` says `--device W1`, while `unlock.mjs` and
 * `reload.mjs` - older, and about SETS rather than one client - say `--ports 9224,9223`. A port is
 * the transport; a name is the subject, and `PORTS` already maps one to the other. Making the
 * operator hold the port numbers in their head is the same class of defect as making them type an
 * account key: the mapping is DATA and nothing has to be memorised.
 *
 * `--ports` is kept because it is in transcripts, in the campaign pages and in muscle memory, and
 * because the two are not rival paths - they are two spellings resolved by ONE implementation into
 * the same list. `--device` is the spelling to write; a run naming both is a caller that disagrees
 * with itself and is refused rather than silently resolved, exactly as `--android` contradicting
 * `--device` is.
 *
 * @param fallback device names to use when the argv names nothing - the caller's own default set,
 *   because "every client" means something different to an unlock than to a bundle reload.
 */
export function resolveDevices(argv, { fallback = [] } = {}) {
  const opt = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i === -1 ? null : argv[i + 1];
  };
  const split = (s) =>
    String(s)
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);

  const spelt = opt('device');
  const ports = opt('ports');
  if (spelt && ports) {
    throw new Error(
      `--device ${spelt} and --ports ${ports} name the set twice; pass one. --device is the spelling.`,
    );
  }

  let names;
  if (spelt) {
    names = split(spelt).map(seatName);
  } else if (ports) {
    // A port with no name is still addressable - the rig has run against an ad-hoc profile before -
    // so an unknown one is carried as a bare port rather than refused.
    names = split(ports).map((p) => {
      const n = Number(p);
      return Object.keys(PORTS).find((d) => PORTS[d] === n) ?? n;
    });
  } else {
    names = fallback;
  }

  return names.map((n) => {
    if (typeof n === 'number') {
      return { device: null, port: n, account: ACCOUNT_OF[n] ?? null, isPhone: false };
    }
    if (!PORTS[n]) throw new Error(`unknown device ${n} - known: ${Object.keys(PORTS).join(' ')}`);
    return { device: n, port: PORTS[n], account: ACCOUNT_OF[n], isPhone: isPhoneName(n) };
  });
}

/**
 * Brings a phone to a state CDP can actually measure, and returns what it bound. A no-op for a
 * browser, so every atom can call it unconditionally.
 *
 * `ensure` is the ladder that already knows every way this goes wrong: wake, launch if the process
 * is gone, foreground it (a backgrounded WebView keeps its devtools socket listed and then answers
 * nothing), re-point the `adb forward` at the CURRENT pid - the socket name carries it, so a
 * relaunch or a reinstall invalidates the old one - and report success only once CDP has answered.
 * Every one of those steps has produced a wrong verdict on its own.
 *
 * The bound is 10 s rather than `ensure`'s 20 s default: ten seconds is long enough to show that a
 * launch worked, and a phone that needs longer is one worth being told about rather than waited for.
 *
 * @param label what to print in front of the lines, usually the atom's name and account
 */
export async function armIfPhone({ device, port, isPhone }, label) {
  if (!isPhone) return null;
  const { ensure, useDevice } = isIosName(device) ? iosPhone : androidPhone;
  const bound = useDevice(device);
  console.log(`[${label}] device ${device} -> ${bound}`);
  const up = await ensure({ port, timeoutMs: 10_000 });
  if (!up.ok) throw new Error(`the phone is not measurable: ${up.reason}`);
  console.log(`[${label}] phone armed over ${up.how}, app pid ${up.pid}, CDP answering on ${port}`);
  return up;
}
