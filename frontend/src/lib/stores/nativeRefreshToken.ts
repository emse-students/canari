/**
 * The refresh credential on the platforms whose WebView cannot keep a cookie.
 *
 * The app's refresh credential is an HttpOnly cookie everywhere it can be, and that is not
 * everywhere. In a native shell the document's origin is the SHELL's and the cookie's is the
 * BACKEND's, so the cookie is third-party by construction. Android blocks that class by default and
 * exposes one opt-in the app calls (`CookieManager.setAcceptThirdPartyCookies`, `MainActivity.kt`),
 * which is why an Android session survives a kill - measured on A1 2026-08-27, one `refresh 200` in
 * 218 ms after `am force-stop`, no login. WKWebView blocks it too and publishes NO equivalent API:
 * the same day, an iPhone sent 120 refreshes in 45 minutes and presented `cookies=[]` on every one.
 *
 * So on those platforms the credential travels explicitly: sent in a header, received in the body,
 * and kept here between launches. The server's twin is
 * `apps/core-service/src/auth/refresh-transport.ts`, which decides the same thing from the same
 * fact - the request's `Origin` - so neither side infers the other's platform.
 *
 * **Why a store file and not the keychain.** `patches/tauri-plugin-keystore` exists but its iOS path
 * builds `SecAccessControlCreateWithFlags` with biometric flags, because it guards the MLS device
 * key - reading it raises Face ID, which cannot sit in front of every cold start. This file is the
 * mechanism this module already uses for OIDC state, and on iOS it lives in the app's sandboxed data
 * directory under Data Protection: the same protection class as the Chromium cookie file Android
 * keeps its own refresh token in, so it matches the behaviour Android already has rather than
 * inventing a weaker or stronger one. Moving it into the keychain WITHOUT biometric flags is a
 * strict improvement and is filed as such (`docs/wiki/backlog.md`); it needs a new command in the
 * vendored plugin and an iOS build to verify.
 */

import { invoke } from '@tauri-apps/api/core';
import { coreUrl } from '$lib/utils/apiUrl';
import { isTauriRuntime } from '$lib/utils/openExternal';
import { detectRuntimeDeviceOs } from '$lib/mls-client/mlsPlatform';

/** Store file holding the native refresh credential. Separate from OIDC state, which is per-login. */
const NATIVE_AUTH_STORE_FILE = 'auth-native.json';

/** Key inside {@link NATIVE_AUTH_STORE_FILE}. */
const REFRESH_KEY = 'refresh_token';

/**
 * Key holding the LAST thing this device did to the credential, so an empty store can name its cause
 * on the next launch: `written` (a session was saved) or `cleared` (a sign-out erased it).
 */
const LAST_EVENT_KEY = 'refresh_token_last_event';

/**
 * Why the store held no credential: the app never saved one on this install, it was erased by this
 * device's own sign-out, or it was saved and is GONE (the OS cleared the store, or the write was
 * lost) - the one cause that is a defect.
 */
export type MissingCredentialCause = 'never-written' | 'signed-out' | 'lost' | 'unreadable';

/** Header the credential is sent in. Must match `REFRESH_HEADER` on the server. */
export const REFRESH_HEADER = 'X-Canari-Refresh';

/**
 * True when this runtime carries its refresh credential explicitly: EVERY native shell, since
 * 2026-12-21 (the body of this function says why: the production origin is an ordered pair and a
 * cookie belongs to one host). The history below is why the first two platform groups did already.
 *
 * TWO REASONS, AND THEY ARE NOT THE SAME REASON.
 *
 * **The engine.** `tauri://localhost` - iOS, macOS, a Linux desktop build - is WKWebView, which
 * blocks the third-party class through ITP and publishes no opt-in. No server can rescue it, so
 * those clients carry the credential on every deployment. Decided on the document's SCHEME rather
 * than the user agent: the platform is a consequence here, not the cause, and the scheme is exactly
 * what the server sees as the request's `Origin`.
 *
 * **The deployment, and this half was missing until 2026-09-04.** On `http://tauri.localhost`
 * (Android, Windows) the engine keeps the cookie - Android opts in explicitly and its durability is
 * proven on hardware (WP-ANDROID-SESS-1) - but only if the server can ISSUE one a third-party
 * context accepts. It can issue `SameSite=None; Secure` over HTTPS and only `SameSite=Lax` over
 * plain HTTP, since `None` requires `Secure` and `Secure` requires TLS; and **a `Lax` cookie cannot
 * be SET in a third-party context.** Against an HTTP deployment the shell is therefore handed a
 * cookie its engine discards on arrival - measured on the local estate, where the phone held 0
 * matching cookies against a browser's 3, the server logged `cookies=[]`, and the device logged
 * itself out before publishing a key package.
 *
 * So the second fact is the API's SCHEME, which this build already knows: `coreUrl()` is where the
 * refresh call goes. **In production and on `dev.canari-emse.fr` it is `https:`, so Android keeps
 * taking the cookie path exactly as it does today** and nothing that was proven on hardware is
 * re-decided. The twin is `usesBodyRefreshTransport(origin, thirdPartyCookieIsIssuable)` in
 * `apps/core-service/src/auth/refresh-transport.ts`, which reads `ALLOW_INSECURE_COOKIES` where this
 * reads the scheme that flag describes.
 */
export function usesBodyRefreshTransport(): boolean {
  if (!isTauriRuntime()) return false;
  if (typeof window === 'undefined') return false;
  // EVERY native shell carries its credential (2026-12-21), Android and Windows included: a cookie is
  // bound to ONE host and the production origin is an ordered pair (`originChoice.ts`), so after a
  // switch to the fallback a cookie-only session would be signed out by its first refresh. The
  // cookie is still sent beside the header, so the first refresh after the upgrade - a store still
  // empty, a cookie in the jar - is answered and returns the credential for the store to keep.
  return true;
}

/**
 * True when NO cookie can carry this runtime's session, so the credential carried here is the only
 * one there is - and an empty store then proves there is no session, without asking the server.
 *
 * A NARROWER QUESTION than {@link usesBodyRefreshTransport}, which answers "must the credential be
 * carried". This one answers "is the carried credential ALL there is", and it is true for:
 * - **iOS** (`tauri://localhost` on an iPhone or iPad): WKWebView drops the third-party cookie on
 *   every deployment - an iPhone presented `cookies=[]` on each of 120 refreshes (2026-08-27);
 * - **a `tauri.localhost` shell (Android, Windows) against a plain-HTTP API**: the only cookie such a
 *   server can issue is `SameSite=Lax`, which cannot be SET in a third-party context.
 *
 * NOT for macOS or a Linux desktop build: the same `tauri://localhost` scheme, but whether their
 * engine keeps the cookie was never measured (`docs/wiki/sessions.md`), so an empty store proves
 * nothing there and the request stays the only witness. The platform is read from the compile-time
 * target (`detectRuntimeDeviceOs`), never the user agent, which calls an iPad a Mac.
 */
export function onlyCarriedCredentialCanExist(): boolean {
  if (!usesBodyRefreshTransport()) return false;
  // A `tauri.localhost` shell (Android, Windows) can ALSO keep a cookie wherever the API is HTTPS, and
  // that cookie is what a build upgraded from before 2026-12-21 holds with an empty store: an empty
  // store proves nothing there. Only a plain-HTTP API leaves the carried credential as all there is.
  if (window.location.protocol !== 'tauri:') return !apiCanIssueThirdPartyCookie();
  return detectRuntimeDeviceOs('desktop') === 'ios';
}

/**
 * Whether the deployment this build talks to can issue a cookie a third-party context accepts.
 *
 * `coreUrl()` always returns an absolute origin - the configured `VITE_CORE_URL`, or
 * `window.location.origin` when it is unset - so this parses without a guard. A native build with
 * no `VITE_CORE_URL` would fall back to the shell's own origin, which is never `https:`, and would
 * answer false: the safe direction, since a client carrying its credential explicitly still works
 * against a server that also sets the cookie, while the reverse strands it.
 */
function apiCanIssueThirdPartyCookie(): boolean {
  return new URL(coreUrl(), window.location.href).protocol === 'https:';
}

/**
 * What the native side says the credential file holds (`native_credential_probe`,
 * `src-tauri/src/commands/native_credential.rs`). THE PLUGIN'S OWN LOAD CANNOT BE TRUSTED FOR THIS: it
 * swallows a failed read into an empty map, which is the same answer as "signed out" (see
 * {@link NativeCredentialUnreadableError}).
 */
type NativeCredentialProbe =
  | { state: 'absent'; lastEvent: string | null }
  | { state: 'present'; token: string }
  | { state: 'unreadable'; kind: string; errno: number | null }
  | { state: 'corrupt' };

/**
 * The credential file could not be read NOW - which is NOT evidence about the session.
 *
 * On iOS the file is under Data Protection (complete until first user authentication): a process a
 * push launches after a reboot and before the first unlock cannot read it. `tauri-plugin-store` turns
 * that failure into an empty store cached for the process, and an empty store looks exactly like a
 * sign-out - so a guard acting on it ended a live session, and the sign-out's `save()` on the cached
 * empty map overwrote the valid file after the unlock. Every reader therefore treats this as "no
 * answer": nothing is sent, no verdict is reached, no latch is set, and the next read (the next
 * resume or process) asks again. Every writer refuses.
 */
export class NativeCredentialUnreadableError extends Error {
  constructor(
    readonly operation: string,
    readonly detail: string
  ) {
    super(`the carried credential is not readable now (${operation}): ${detail}`);
    this.name = 'NativeCredentialUnreadableError';
  }
}

/**
 * THE TAIL OF THE QUEUE every access to the file goes through - see {@link exclusively}.
 */
let fileQueue: Promise<unknown> = Promise.resolve();

/**
 * Runs `task` once every access queued before it has settled, and before any queued after it. The
 * plugin's `save()` is a truncate-then-write (not atomic), so a probe landing in the middle reads a
 * TORN file and would answer `corrupt`, which the page takes for a lost credential. Serialising this
 * module's own reads behind its own writes is what keeps `corrupt` final: a read never overlaps the
 * save it would tear. A failed task does not break the queue for the next.
 */
function exclusively<T>(task: () => Promise<T>): Promise<T> {
  const run = fileQueue.then(task, task);
  fileQueue = run.catch((e) => {
    // The caller of this task gets the rejection; the queue only has to outlive it. Said, so a
    // swallowed branch is never silent.
    console.debug(
      `[NATIVE_REFRESH] a queued access failed (its caller has the error): ${String(e)}`
    );
  });
  return run;
}

/** Asks the native side what the file holds, without touching the plugin store. */
async function probeNativeCredential(): Promise<NativeCredentialProbe> {
  return await invoke<NativeCredentialProbe>('native_credential_probe');
}

/**
 * Opens the plugin store ONLY once the file is proven readable, and proves the loaded map is the
 * file's: the plugin caches a store for the life of the process, so one opened over an unreadable
 * file would hold `{}` for good and let a later `save()` write it back over the real credential.
 * Throws {@link NativeCredentialUnreadableError} (logged as an error) when that cannot be proven.
 */
async function openProvenStore(operation: string) {
  // Called only from a task already inside {@link exclusively}.
  const probe = await probeNativeCredential();
  if (probe.state === 'unreadable') {
    const detail = `${probe.kind} errno=${probe.errno ?? 'n/a'}`;
    console.error(
      `[NATIVE_REFRESH] ${operation} refused: the credential file is unreadable (${detail}) - the store is NOT opened, so no empty map can overwrite it`
    );
    throw new NativeCredentialUnreadableError(operation, detail);
  }
  const { load } = await import('@tauri-apps/plugin-store');
  // `autoSave` is deliberately OFF: it debounces, and a debounced write is exactly the hazard
  // {@link writeNativeRefreshToken} exists to close. Every write here saves explicitly.
  const store = await load(NATIVE_AUTH_STORE_FILE, { autoSave: false, defaults: {} });
  const expected = probe.state === 'present' ? probe.token : null;
  let held = (await store.get<string>(REFRESH_KEY)) ?? null;
  if (held !== expected) {
    // A store opened earlier in this process can be stale (another writer, a partial earlier load):
    // reload it from the file ONCE and compare again before refusing, so one disagreement does not
    // fail every later sign-in until a restart.
    console.warn(
      `[NATIVE_REFRESH] ${operation}: the opened store disagrees with the file (file=${probe.state}) - reloading it once`
    );
    try {
      await store.reload({ ignoreDefaults: true });
      held = (await store.get<string>(REFRESH_KEY)) ?? null;
    } catch (e) {
      console.error(`[NATIVE_REFRESH] ${operation}: the reload failed: ${String(e)}`);
    }
  }
  if (held !== expected) {
    console.error(
      `[NATIVE_REFRESH] ${operation} refused: the opened store disagrees with the file (file=${probe.state}) - it did not load, and saving it would overwrite the file`
    );
    throw new NativeCredentialUnreadableError(operation, 'the store did not load the file');
  }
  return store;
}

/**
 * Reads the stored credential, or `null` when this device PROVABLY holds none (no file, or a file
 * without one). Throws {@link NativeCredentialUnreadableError} when the file could not be read: that
 * is not `null`.
 */
export function readNativeRefreshToken(): Promise<string | null> {
  return exclusively(readNativeRefreshTokenNow);
}

async function readNativeRefreshTokenNow(): Promise<string | null> {
  const probe = await probeNativeCredential();
  switch (probe.state) {
    case 'present':
      return probe.token;
    case 'unreadable': {
      const detail = `${probe.kind} errno=${probe.errno ?? 'n/a'}`;
      console.warn(`[NATIVE_REFRESH] read: the credential file is unreadable (${detail})`);
      throw new NativeCredentialUnreadableError('read', detail);
    }
    default:
      return null;
  }
}

/**
 * Writes the credential and does not return until it is ON DISK.
 *
 * The awaited `save()` is the whole point, and the reason is the same one that cost Android a
 * revoked session (WP-ANDROID-SESS-1): rotation makes durability part of the protocol. From the
 * instant the server answers, the ONLY token it will accept is the one it just issued, and the
 * previous one becomes a REPLAY 60 s later - which the server punishes by deleting the session row,
 * permanently and correctly. A process death between the response and a debounced write would
 * therefore hand the next cold start a superseded token and lose the session for good.
 */
export function writeNativeRefreshToken(token: string): Promise<void> {
  return exclusively(async () => {
    const store = await openProvenStore('write');
    await store.set(REFRESH_KEY, token);
    await store.set(LAST_EVENT_KEY, 'written');
    await store.save();
  });
}

/**
 * Erases the credential. Used on logout, where the server has revoked the row anyway. REFUSES (throws
 * {@link NativeCredentialUnreadableError}) when the store is not proven loaded: a `save()` of an
 * unloaded map would replace a valid file with an empty one.
 */
export function clearNativeRefreshToken(): Promise<void> {
  return exclusively(async () => {
    const store = await openProvenStore('clear');
    await store.delete(REFRESH_KEY);
    await store.set(LAST_EVENT_KEY, 'cleared');
    await store.save();
  });
}

/**
 * Names why {@link readNativeRefreshToken} came back empty, from the last event this device recorded.
 * Called only when the read returned `null`; it never throws, and says `unreadable` when the file
 * cannot be read (which is not an empty store) and `never-written` when nothing can be learnt.
 */
export function whyNoNativeRefreshToken(): Promise<MissingCredentialCause> {
  return exclusively(whyNoNativeRefreshTokenNow);
}

async function whyNoNativeRefreshTokenNow(): Promise<MissingCredentialCause> {
  try {
    const probe = await probeNativeCredential();
    if (probe.state === 'unreadable') return 'unreadable';
    if (probe.state === 'corrupt') return 'lost';
    if (probe.state === 'absent') {
      if (probe.lastEvent === 'cleared') return 'signed-out';
      if (probe.lastEvent === 'written') return 'lost';
    }
    return 'never-written';
  } catch (e) {
    console.warn(`[NATIVE_REFRESH] the last-event marker could not be read (${String(e)})`);
    return 'never-written';
  }
}
