/**
 * The CAS pin probe's pure half: how a run ended, whether a run is evidence for its variant, what
 * reaches a log line, and when a series refuses to give a verdict.
 */
import { describe, expect, test } from "bun:test";
import { isReturnHop, judge, redact, returnKind, runCounts } from "./hops.mjs";

const CALLBACK = "https://miconnect.emse.fr/source/oauth/callback/cas-emse/";
const RETURN = "https://cas.emse.fr/cas/oauth2.0/callbackAuthorize?client_id=miconnect&ticket=ST-1";
const LOGIN = "https://cas.emse.fr/cas/login?service=x";

describe("returnKind", () => {
  test("a return to the callback with a code", () => {
    expect(returnKind([LOGIN, RETURN, `${CALLBACK}?code=OC-1&state=s`], CALLBACK)).toBe("code");
  });
  test("a return to the callback with no code is bare", () => {
    expect(returnKind([LOGIN, RETURN, CALLBACK], CALLBACK)).toBe("bare");
  });
  test("no return at all", () => {
    expect(returnKind([LOGIN, LOGIN], CALLBACK)).toBe("no_return");
  });
});

describe("isReturnHop", () => {
  test("only callbackAuthorize is where the pending request is read back", () => {
    expect(isReturnHop(RETURN)).toBe(true);
    expect(isReturnHop(LOGIN)).toBe(false);
  });
});

describe("runCounts", () => {
  const ALT = "Firefox cas-pin-probe";
  test("a ua run counts only if the return hop carried the other user-agent", () => {
    expect(
      runCounts({ variant: "ua", returnUa: ALT, altUa: ALT, reachedThroughTunnel: false }),
    ).toBe(true);
    expect(
      runCounts({ variant: "ua", returnUa: "Chrome", altUa: ALT, reachedThroughTunnel: false }),
    ).toBe(false);
  });
  test("an ip run counts only through the tunnel, with the user-agent unchanged", () => {
    expect(
      runCounts({ variant: "ip", returnUa: "Chrome", altUa: ALT, reachedThroughTunnel: true }),
    ).toBe(true);
    expect(
      runCounts({ variant: "ip", returnUa: "Chrome", altUa: ALT, reachedThroughTunnel: false }),
    ).toBe(false);
    expect(
      runCounts({ variant: "ip", returnUa: ALT, altUa: ALT, reachedThroughTunnel: true }),
    ).toBe(false);
  });
  test("a control or drop run counts only if nothing changed", () => {
    expect(
      runCounts({
        variant: "control",
        returnUa: "Chrome",
        altUa: ALT,
        reachedThroughTunnel: false,
      }),
    ).toBe(true);
    expect(
      runCounts({ variant: "control", returnUa: ALT, altUa: ALT, reachedThroughTunnel: false }),
    ).toBe(false);
    expect(
      runCounts({ variant: "drop", returnUa: "Chrome", altUa: ALT, reachedThroughTunnel: true }),
    ).toBe(false);
  });
});

describe("redact", () => {
  test("no state, code or ticket reaches a log line", () => {
    expect(redact(`${CALLBACK}?code=OC-1&state=s`)).toBe(`${CALLBACK}?code=...&state=...`);
    expect(redact(RETURN)).toBe(
      "https://cas.emse.fr/cas/oauth2.0/callbackAuthorize?client_id=miconnect&ticket=...",
    );
  });
  test("values URL-encoded inside service= are removed too", () => {
    const nested =
      "https://cas.emse.fr/cas/login?service=https%3A%2F%2Fcas.emse.fr%2Fcb%3Fclient_id%3Dm%26state%3DSECRET1%26code_challenge%3DSECRET2%26client_name%3DC";
    const out = redact(nested);
    expect(out).not.toContain("SECRET");
    expect(out).toContain("%26client_name%3DC");
  });
});

describe("judge", () => {
  const r = (variant, kind, counts = true) => ({ variant, kind, counts });
  test("a sound series gives its table", () => {
    const v = judge([r("control", "code"), r("drop", "bare"), r("ua", "code"), r("ua", "bare")]);
    expect(v.valid).toBe(true);
    expect(v.table.ua).toEqual({ runs: 2, code: 1, bare: 1 });
  });
  test("a run that does not count stays out of the table and is reported", () => {
    const v = judge([r("control", "code"), r("drop", "bare"), r("ua", "code", false)]);
    expect(v.table.ua).toBeUndefined();
    expect(v.notCounted).toBe(1);
  });
  test("no control, no verdict", () => {
    expect(judge([r("drop", "bare"), r("ua", "code")]).valid).toBe(false);
  });
  test("a control without a code voids the series", () => {
    expect(judge([r("control", "bare"), r("drop", "bare")]).invalid).toContain(
      "a control run did not get a code",
    );
  });
  test("a series without a drop never showed it can see a refusal", () => {
    expect(judge([r("control", "code"), r("ua", "code")]).valid).toBe(false);
  });
  test("a drop that got a code voids the series", () => {
    expect(judge([r("control", "code"), r("drop", "code")]).invalid).toContain(
      "a drop run did not end bare",
    );
  });
});
