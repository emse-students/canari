import type { RefreshProtocol } from './auth-sessions.service';
import { compareSemver } from '../platform/semver-compare';

/**
 * How a client carries its refresh credential, decided from the ONE fact that settles it.
 *
 * The refresh credential is an HttpOnly cookie everywhere it can be, and that is not everywhere.
 * A native shell's document is its own origin (`tauri://localhost` on iOS/macOS/Linux,
 * `http://tauri.localhost` on Android/Windows) while the credential belongs to `canari.emse.fr`, so
 * the cookie is THIRD-PARTY by construction. Android blocks that class by default and exposes one
 * opt-in the app calls (`CookieManager.setAcceptThirdPartyCookies`, `MainActivity.kt`), which is why
 * Android sessions survive a restart. WKWebView blocks it through ITP and publishes NO equivalent
 * API - measured on production 2026-08-27, where an iPhone presented `cookies=[]` on 120 consecutive
 * refreshes while an Android device on the same server answered 200.
 *
 * So on those platforms the credential travels in the request HEADER and the response BODY instead.
 *
 * **This is a platform property, not a fallback.** The decision is made from the caller's `Origin`,
 * which the server already has, rather than by handing the request to a cookie jar known to refuse
 * it and classifying the refusal. One discriminator, evaluated on both sides of the wire from the
 * same fact: the client's twin is `usesBodyRefreshTransport()` in
 * `frontend/src/lib/stores/nativeRefreshToken.ts`.
 */

/** Header carrying the refresh credential when the client's engine cannot keep the cookie. */
export const REFRESH_HEADER = 'x-canari-refresh';

/**
 * Origins whose ENGINE cannot keep a third-party cookie, whatever the deployment does.
 *
 * ONLY the custom-scheme spelling. WKWebView blocks the class through ITP and publishes no opt-in,
 * so no server-side cookie attribute can rescue it: these clients carry the credential on every
 * deployment, including production.
 */
export const BODY_TRANSPORT_ORIGINS = ['tauri://localhost'] as const;

/**
 * Origins that are third-party to this API but whose engine WILL keep the cookie - provided the
 * deployment can issue one a third-party context accepts.
 *
 * Android and Windows serve the shell from `http(s)://tauri.localhost`, and Android opts into the
 * class explicitly (`CookieManager.setAcceptThirdPartyCookies`, `MainActivity.kt`). Their
 * persistence is proven on hardware (WP-ANDROID-SESS-1) and must keep working, which is why they
 * are NOT in the list above - the cookie is still the path for them wherever it can be issued.
 */
export const THIRD_PARTY_SHELL_ORIGINS = [
  'http://tauri.localhost',
  'https://tauri.localhost',
] as const;

/**
 * True when this request's client cannot keep the refresh cookie.
 *
 * TWO REASONS A COOKIE CANNOT BE KEPT, AND THEY ARE NOT THE SAME REASON. The first is the engine:
 * WKWebView refuses the third-party class outright, so `tauri://localhost` carries the credential
 * everywhere. The second is the DEPLOYMENT, and it was missed until 2026-09-04. `setRefreshCookie`
 * issues `SameSite=None; Secure` over HTTPS and `SameSite=Lax` without `Secure` over plain HTTP -
 * there is no third option, since `None` requires `Secure` and `Secure` requires TLS - and **a
 * `Lax` cookie cannot be SET in a third-party context at all.** So on an HTTP deployment the
 * Android shell is handed a cookie its engine discards on arrival: measured on the local estate,
 * `Network.getAllCookies` returned 0 matching cookies on the phone against 3 in a browser, the
 * server logged `no canari_refresh cookie. cookies=[] origin=http://tauri.localhost`, and three
 * `auth_sessions` rows were created and never used again. The device logged itself out before it
 * had published a key package.
 *
 * `thirdPartyCookieIsIssuable` is that second fact, and the caller has it: it is the negation of
 * `ALLOW_INSECURE_COOKIES`, the same flag `setRefreshCookie` reads. It is REQUIRED rather than
 * defaulted, because a default here would silently pick a transport for a deployment that never
 * said which it was - and the flag itself has no default for exactly that reason.
 *
 * This stays a property, never a fallback: nothing is handed to a cookie jar known to refuse it in
 * order to classify the refusal. Both facts are known before the response is written, and the
 * client's twin computes the same answer from the same two facts -
 * `usesBodyRefreshTransport()` in `frontend/src/lib/stores/nativeRefreshToken.ts`, which reads the
 * API's scheme where this reads the flag that scheme decides.
 *
 * A missing `Origin` is FALSE: a request with no origin is not a browser document, so it has no
 * cookie problem to solve, and answering true would hand a refresh token in the body to anything
 * that omits the header.
 */
export function usesBodyRefreshTransport(
  origin: string | undefined,
  thirdPartyCookieIsIssuable: boolean
): boolean {
  if (!origin) return false;
  if ((BODY_TRANSPORT_ORIGINS as readonly string[]).includes(origin)) return true;
  if (thirdPartyCookieIsIssuable) return false;
  return (THIRD_PARTY_SHELL_ORIGINS as readonly string[]).includes(origin);
}

/**
 * The query parameter by which a client's refresh DECLARES that it takes part in the receipt protocol
 * (`RefreshProtocol` in `auth-sessions.service.ts`). A query parameter, like `clientVersion`, so no
 * service needs a CORS allowance for a new header. Its twin is `REFRESH_RECEIPT_PARAM` in
 * `frontend/src/lib/stores/auth.ts`, sent by the code that publishes the access token only after the
 * rotated refresh token is durable - so the declaration and the behaviour ship in ONE bundle.
 */
export const REFRESH_RECEIPT_PARAM = 'receipt';

/** The value a declaring client sends; anything else, absence included, is labelled `clock`. */
export const REFRESH_RECEIPT_VALUE = '1';

/**
 * The label a refresh's lines carry, from the declaration alone: exactly `1` is `receipt`, absent or
 * any other value `clock`. It decides no answer since 2026-12-06 - one rule judges every client
 * (`isPreviousTokenAnswerable`) - and only says which builds a line came from.
 */
export function refreshProtocolOf(declared: string | undefined): RefreshProtocol {
  return declared === REFRESH_RECEIPT_VALUE ? 'receipt' : 'clock';
}

/**
 * The query parameter by which a client says it HELD a signed-in user when it asked (`held=1`). An
 * empty `Cookie` header from a browser is an anonymous first visit or a credential that was lost, and
 * only the client knows which, so it says so. It decides the LEVEL of one refusal line and nothing
 * else. Its twin is `REFRESH_HELD_PARAM` in `frontend/src/lib/stores/auth.ts`.
 */
export const REFRESH_HELD_PARAM = 'held';

/** The value a client holding a user sends; anything else, absence included, states nothing. */
export const REFRESH_HELD_VALUE = '1';

/**
 * The first build that sends NO refresh from a signed-out cold start when the credential it carries
 * is empty (`recoverSessionWithoutSavedUser`, frontend, 2026-12-02). It first shipped in
 * `1.8.6-alpha.1`, so that pre-release is the floor.
 */
export const NATIVE_LAUNCH_GUARD_FLOOR = '1.8.6-alpha.1';

/**
 * Whether a refresh from a native shell that carried NO credential is the known behaviour of a build
 * that PREDATES the launch guard, rather than a defect of a current one.
 *
 * WHY THE SERVER MAY SAY SO. Before the floor, every signed-out iPhone or iPad cold start sent a
 * refresh with nothing to carry (production `1.8.4`, 48 h: 54 of 62 lines from `tauri://localhost`,
 * 43 of those on `1.8.3`). That population cannot be fixed from here - the build is on the device -
 * and the refusal it earns is the right answer, so the line says nothing a reader can act on: it
 * names an old build, and old builds leave as people update. `client=` is the discriminator the
 * server already holds, and `unstated` is older still (the parameter predates the guard by months). A version that is `0.0.0` or
 * does not parse is a broken stamp on a current build, and stays a WARN.
 *
 * ONLY the body-transport origin: on `http://tauri.localhost` (Android) the credential is the cookie
 * jar's, which the page cannot see, so an empty jar is the cookie path's own witness whatever the
 * version, and that line stays a WARN. A current build on ANY origin stays a WARN too, since it is
 * the one cause that is a client defect (a store that came back empty while a session was believed).
 *
 * @param origin - the request's `Origin`.
 * @param clientVersion - the `clientVersion` query value, or `undefined` when unstated.
 */
export function isPreGuardNativeRefresh(
  origin: string | undefined,
  clientVersion: string | undefined
): boolean {
  if (!origin || !(BODY_TRANSPORT_ORIGINS as readonly string[]).includes(origin)) return false;
  const stated = clientVersion?.trim();
  // ABSENT is a build older than the parameter itself (sent by every build since 2026-08-28).
  if (!stated) return true;
  // A stamp that is missing or unreadable is what a CURRENT build with a broken release stamp sends
  // (`getClientAppVersion()` falls back to '0.0.0'): never excused, so a broken stamp cannot hide the
  // defect this line exists to name.
  if (!/^\d+\.\d+\.\d+/.test(stated) || /^0\.0\.0(?:[-+]|$)/.test(stated)) return false;
  return compareSemver(stated, NATIVE_LAUNCH_GUARD_FLOOR) < 0;
}
