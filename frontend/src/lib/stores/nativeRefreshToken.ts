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
 * Key holding the credentials of sign-outs whose revocation the server has NOT answered yet: a JSON
 * array of tokens, each ONE record of its own, never the live credential (`REFRESH_KEY`). A sign-out
 * moves the token here and a later sign-in writes `REFRESH_KEY` afresh, so the two can never be
 * mistaken for each other (a retry presents ONLY the parked token, which the server reads as its own
 * session's: `presentedRefreshToken` prefers the header over any cookie). An entry lives until a
 * status answers its revocation, see {@link settlePendingRevocation}.
 */
const PENDING_REVOCATIONS_KEY = 'pending_revocations';

/**
 * Why the store held no credential: the app never saved one on this install, it was erased by this
 * device's own sign-out, or it was saved and is GONE (the OS cleared the store, or the write was
 * lost) - the one cause that is a defect.
 */
export type MissingCredentialCause = 'never-written' | 'signed-out' | 'lost' | 'unreadable';

/** Header the credential is sent in. Must match `REFRESH_HEADER` on the server. */
export const REFRESH_HEADER = 'X-Canari-Refresh';

/**
 * True when this runtime cannot keep the refresh cookie, so the credential must be carried
 * explicitly.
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
  if (window.location.protocol === 'tauri:') return true;
  return !apiCanIssueThirdPartyCookie();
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
  if (window.location.protocol !== 'tauri:') return true;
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
  // THE LIVE CREDENTIAL ALONE CANNOT PROVE AN ABSENT FILE LOADED: a file holding only parked
  // revocations has no `refresh_token`, and a store that loaded empty over it would pass and then
  // save over them. Every writer here sets the last-event marker, so it stands in: an absent file's
  // marker must be the one the store read back.
  const expectedEvent = probe.state === 'absent' ? probe.lastEvent : null;
  const storeAgrees = async (): Promise<boolean> =>
    ((await store.get<string>(REFRESH_KEY)) ?? null) === expected &&
    (probe.state !== 'absent' ||
      ((await store.get<string>(LAST_EVENT_KEY)) ?? null) === expectedEvent);
  let agrees = await storeAgrees();
  if (!agrees) {
    // A store opened earlier in this process can be stale (another writer, a partial earlier load):
    // reload it from the file ONCE and compare again before refusing, so one disagreement does not
    // fail every later sign-in until a restart.
    console.warn(
      `[NATIVE_REFRESH] ${operation}: the opened store disagrees with the file (file=${probe.state}) - reloading it once`
    );
    try {
      await store.reload({ ignoreDefaults: true });
      agrees = await storeAgrees();
    } catch (e) {
      console.error(`[NATIVE_REFRESH] ${operation}: the reload failed: ${String(e)}`);
    }
  }
  if (!agrees) {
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

/** Reads the parked list from a proven-loaded store; a malformed value reads as empty (logged). */
async function pendingOf(store: Awaited<ReturnType<typeof openProvenStore>>): Promise<string[]> {
  const raw = await store.get<unknown>(PENDING_REVOCATIONS_KEY);
  if (raw === undefined || raw === null) return [];
  if (Array.isArray(raw) && raw.every((t) => typeof t === 'string')) return raw as string[];
  console.error('[NATIVE_REFRESH] the pending-revocation list is malformed - treated as empty');
  return [];
}

/**
 * SIGN-OUT: moves the live credential into the pending-revocation list in ONE save and returns it
 * (`null` when none is held). The credential stays on disk, in this same protected file, ONLY until
 * the server answers its revocation ({@link settlePendingRevocation}); until then it is the only way
 * to retry. REFUSES (throws {@link NativeCredentialUnreadableError}) when the store is not proven
 * loaded, like every writer here.
 */
export function parkNativeRefreshTokenForRevocation(): Promise<string | null> {
  return exclusively(async () => {
    const store = await openProvenStore('park');
    const token = (await store.get<string>(REFRESH_KEY)) ?? null;
    if (token === null) {
      console.debug('[NATIVE_REFRESH] park: no live credential held - nothing to revoke');
      return null;
    }
    const pending = await pendingOf(store);
    if (!pending.includes(token)) pending.push(token);
    await store.set(PENDING_REVOCATIONS_KEY, pending);
    await store.delete(REFRESH_KEY);
    await store.set(LAST_EVENT_KEY, 'cleared');
    await store.save();
    console.debug(
      `[NATIVE_REFRESH] park: credential kept for revocation (${pending.length} pending)`
    );
    return token;
  });
}

/**
 * ANDROID SIGN-OUT: parks a credential the page read out of the WebView jar (route (a) of
 * `docs/wiki/sessions.md`), in the same protected file and list as {@link
 * parkNativeRefreshTokenForRevocation}. Android has no live credential in this file, so only the
 * pending list and the last-event marker are written. REFUSES (throws) when the store is not proven
 * loaded. The file is excluded from every Android backup channel (`data_extraction_rules.xml`).
 */
export function parkCarriedTokenForRevocation(token: string): Promise<void> {
  return exclusively(async () => {
    const store = await openProvenStore('park-carried');
    const pending = await pendingOf(store);
    if (!pending.includes(token)) pending.push(token);
    await store.set(PENDING_REVOCATIONS_KEY, pending);
    await store.set(LAST_EVENT_KEY, 'cleared');
    await store.save();
    console.debug(`[NATIVE_REFRESH] park-carried: kept for revocation (${pending.length} pending)`);
  });
}

/** The credentials whose revocation is still owed, oldest first. Throws when the file is unreadable. */
export function readPendingRevocations(): Promise<string[]> {
  return exclusively(async () => {
    const store = await openProvenStore('read-pending');
    return await pendingOf(store);
  });
}

/**
 * The server ANSWERED the revocation of `token` (any HTTP status): erases it from the file. Never
 * called for a transport failure, which keeps it for the next attempt.
 */
export function settlePendingRevocation(token: string): Promise<void> {
  return exclusively(async () => {
    const store = await openProvenStore('settle');
    const pending = (await pendingOf(store)).filter((t) => t !== token);
    if (pending.length === 0) await store.delete(PENDING_REVOCATIONS_KEY);
    else await store.set(PENDING_REVOCATIONS_KEY, pending);
    await store.save();
    console.debug(`[NATIVE_REFRESH] settle: revocation answered, ${pending.length} still pending`);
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
