# cas-pin-probe - does the school CAS still pin a sign-in to the browser?

Measures whether the school CAS refuses a sign-in whose browser changed its user-agent or its
address between leaving for the CAS and coming back (`pin-to-session`). The history, the method
and the last result are on [cas-callback-state](../../docs/wiki/infrastructure/cas-callback-state.md).

## What a series is

Runs in a real Chrome, one variable changed per run, interleaved round by round:

| Variant | What changes after the CAS wrote the pending request | Expected if pinned | Expected if not |
| --- | --- | --- | --- |
| `control` | nothing | code | code |
| `ua` | the browser's user-agent | bare | code |
| `ip` | the browser's egress (through `egress-proxy.mjs`) | bare | code |
| `drop` | the pending-request cookie is deleted | bare | bare |

A run counts only when the change is SEEN at the return hop (`callbackAuthorize`): the user-agent in
the request headers, the egress in the proxy's connection log. The series gives no verdict unless
every counted `control` got a code and every counted `drop` ended bare (exit 2), because a probe that
never showed it can see a refusal proves nothing.

## Why a real browser and a real sign-in

With a CAS session open, the CAS answers `oidcAuthorize` with a code at once and never reads the
pending request back, so each run forgets the CAS session (TGC) and signs in again at the login
page, which is the path a student takes. The CAS also refuses a TGC sent without the same
browser's `XSRF-TOKEN`, so a script without a browser cannot stand in. The password is typed by the
person, or saved in that Chrome profile, in which case `--submit` clicks the button; it is never
read or passed to the tool. The first sign-in of the profile asks the CAS's second factor; the
trusted-device cookie it leaves is kept between runs.

## Running it

```sh
# 1. A throwaway Chrome profile with a DevTools port (and, for `ip`, behind the proxy).
chrome --user-data-dir=<scratch>/chrome-cas --remote-debugging-port=9333 \
  [--proxy-server=http://127.0.0.1:8899] about:blank
# 2. For `ip` only: a SOCKS tunnel to another network, then the proxy.
ssh -N -D 127.0.0.1:1080 <host on another network>
bun tools/cas-pin-probe/egress-proxy.mjs
# 3. Sign in once by hand in that Chrome (second factor; optionally save the password), then:
bun tools/cas-pin-probe/pin-series.mjs --variants control,drop,ua,ip --runs 3 [--submit]
```

Each run signs the account in to MiConnect (the CAS's code is used). Afterwards close Chrome, stop
the tunnel and the proxy, and DELETE the scratch profile: it holds the CAS session, the
trusted-device cookie and any saved password.

## Files

- `pin-series.mjs` - drives Chrome over DevTools, one run per variant per round, prints the series.
- `egress-proxy.mjs` - CONNECT proxy whose route flips from direct to a SOCKS tunnel on request,
  closing the CAS host's open tunnels so the next request leaves through the new route.
- `hops.mjs` - the pure part (how a run ended, whether it counts, the verdict, log redaction),
  tested by `hops.test.mjs` (`make test-ci-scripts`).
