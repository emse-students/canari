/**
 * The pure half of the CAS pin probe: what a run's documents mean, whether a run really changed the
 * variable it names, and what a series proves. No browser here, so every verdict is tested on
 * fixtures (`hops.test.mjs`); `pin-series.mjs` only drives Chrome.
 *
 * What is measured: the school CAS keeps a sign-in's pending authorization request in a cookie of
 * its own, which `pin-to-session` ties to the browser's address and user-agent. It is read back at
 * `callbackAuthorize`, after the person signs in at the CAS login page; a refused cookie sends the
 * browser to the callback with no code. See docs/wiki/infrastructure/cas-callback-state.md.
 */

/** The cookie that holds the pending authorization request at the CAS. */
export const PENDING_REQUEST_COOKIE = "DISSESSIONOauthOidcServerSupport";

/**
 * The variants of a run. `control` changes nothing; `ua` and `ip` change one variable between the
 * CAS writing the pending request and reading it back; `drop` deletes the pending request there,
 * which MUST end bare: it is the series' proof that it can see a refusal at all.
 */
export const VARIANTS = ["control", "ua", "ip", "drop"];

/** True for the hop where the CAS reads the pending request back. */
export const isReturnHop = (url) => new URL(url).pathname.endsWith("/oauth2.0/callbackAuthorize");

/**
 * How a run ended, from the documents the tab loaded in order: `code` (the CAS returned to the
 * callback with a code), `bare` (returned with none: the pending request was refused), or
 * `no_return` (it never came back).
 */
export function returnKind(documents, callback) {
  const back = documents.find((u) => u.startsWith(callback));
  if (!back) return "no_return";
  return new URL(back).searchParams.has("code") ? "code" : "bare";
}

/**
 * Whether a run is evidence for its variant: a `ua` run only if the return hop was REQUESTED with the
 * other user-agent, an `ip` run only if the CAS was reached through the other egress after the
 * switch, and every other run only if nothing changed. A run that does not count is reported, never
 * folded into the table.
 */
export function runCounts({ variant, returnUa, altUa, reachedThroughTunnel }) {
  const uaChanged = returnUa === altUa;
  if (variant === "ua") return uaChanged;
  if (variant === "ip") return reachedThroughTunnel && !uaChanged;
  return !uaChanged && !reachedThroughTunnel;
}

/**
 * Removes every secret-bearing query value before a URL reaches a log line, including the ones
 * URL-encoded inside another parameter (the CAS nests the whole authorization in `service=`).
 */
export function redact(url) {
  return url.replace(
    /((?:[?&]|%26|%3F)(?:state|code|ticket|code_challenge|nonce|client_secret)(?:=|%3D))(?:(?!&|%26)[^&])*/gi,
    "$1...",
  );
}

/**
 * The verdict of a series, over the runs that count: the control must get a code every time and
 * `drop` must end bare every time, or the series proves nothing and says so instead of giving a
 * table.
 */
export function judge(results) {
  const counted = results.filter((r) => r.counts);
  const of = (variant) => counted.filter((r) => r.variant === variant);
  const invalid = [];
  if (of("control").length === 0) invalid.push("no control run");
  if (of("control").some((r) => r.kind !== "code"))
    invalid.push("a control run did not get a code");
  if (of("drop").length === 0)
    invalid.push("no drop run: the series never showed it can see a refusal");
  if (of("drop").some((r) => r.kind !== "bare")) invalid.push("a drop run did not end bare");
  const table = Object.fromEntries(
    VARIANTS.filter((v) => of(v).length > 0).map((v) => [
      v,
      {
        runs: of(v).length,
        code: of(v).filter((r) => r.kind === "code").length,
        bare: of(v).filter((r) => r.kind === "bare").length,
      },
    ]),
  );
  return {
    valid: invalid.length === 0,
    invalid,
    notCounted: results.length - counted.length,
    table,
  };
}
