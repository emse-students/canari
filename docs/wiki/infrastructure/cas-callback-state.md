# A sign-in that returns from the school CAS with no `code` and no `state`

Signing in to MiConnect through the school CAS (OIDC source `cas-emse`, [authentik](authentik.md)) sometimes fails once and then succeeds: the browser returns to `/source/oauth/callback/cas-emse/` with no query string, authentik logs `No state stored in the session`, restarts the flow itself, and the second pass works.

## What it is

- **Symptom on our side**: a callback without `code=` (a bare callback) from a browser, then a normal callback with `code=` from the same client seconds later.
- **Symptom on the CAS side**: `SERVICE_TICKET_VALIDATE_SUCCESS` with no `SERVICE_ACCESS_ENFORCEMENT_TRIGGERED` after it.
- **Cause (proven by an A/B on a lab CAS)**: the CAS keeps the pending authorization request in a cookie of its own (`DISSESSIONOauthOidcServerSupport`) that is by default **pinned to the client's IP address and user-agent when created** (`pinToSession`). If either differs when the browser comes back from the login page (a phone moving between Wi-Fi and cellular changes address by construction; the carriers measured are IPv6-only behind NAT64 and the CAS has no IPv6), the cookie is refused and the CAS redirects to our callback without a code.
- **Why it hides**: the CAS logs the same warning text for this cookie and for its single-sign-on cookie (`TGC`); only a controlled change of one variable tells them apart.

## The setting

On the CAS: `cas.authn.oauth.session-replication.cookie.pin-to-session=false` (the cookie stays encrypted and signed, no longer tied to address or user-agent). Alternatives that keep a pin: `allowed-ip-addresses-pattern`, `geo-locate-client-session`. The single-sign-on cookie keeps its pin, so a stolen session cookie is still refused elsewhere.

## Rules for anyone measuring it again

- Each measurement changes ONE variable between the redirect and the return, with a control repeating the run unchanged. The lab and test CAS went from 0 of 3 to 3 of 3 (and 12 of 12) with the setting; on the school production CAS the failure was 8 of 8 on IP only, 15 of 15 on user-agent only, with more than 80 controls passing.
- The school applied its own setting on its side and it was not seen: another setting could produce the same numbers, so ask which one before quoting it.
- Count callbacks of browsers in the identity provider's reverse-proxy log. **Never count a callback whose user-agent is the CAS's own HTTP client** (single logout calls our callback from the CAS side and raises the same warning). `docker logs` of the identity provider's server can stop at a NUL byte in its JSON log file: read the file as root with NUL bytes stripped before concluding a day has no lines.
- The share of bare callbacks was about 14 % before the school tightened its sign-in and about 4 % after; the cause of the drop is not established (a mandatory second factor was reported, and the redirect-to-callback time doubled). Do not attribute it without re-running the table on the production CAS, which needs one second-factor validation by a person.
- The measurement is now a tool, [`tools/cas-pin-probe/`](../../../tools/cas-pin-probe/README.md): a series in a real Chrome, one variable per run, beside a control and a deliberate refusal (`drop`, which deletes the pending request and must end bare); a series with no passing control or no failing `drop` gives no verdict.
- **Only the login-page path can be measured.** With a CAS session already open, the CAS answers `oidcAuthorize` with a code at once and never reads the pending request back, so a run that starts signed in proves nothing; each run forgets the CAS session and signs in again. For the MiConnect client the production CAS asks its second factor at the first sign-in of a browser and then trusts the device (`MFATRUSTED`). A run with no browser at all is not possible either: the CAS shows its login form to a TGC sent without the same browser's `XSRF-TOKEN` cookie.

## Measured again on 2026-12-23: the pending request is no longer pinned

The school reported `pin-to-session=false` on both production nodes, and the probe confirmed it for the pending request's cookie (the one this page is about; the single-sign-on cookie is pinned separately and still is, below), every run counted only when the change was seen at the return hop (the user-agent in the request headers; the address by the egress proxy routing the CAS's connections through a tunnel to another network):

| Variant | Runs | Code | Bare |
| --- | --- | --- | --- |
| control | 3 | 3 | 0 |
| user-agent changed | 3 | 3 | 0 |
| address changed | 3 | 3 | 0 |
| `drop` (must end bare) | 3 | 0 | 3 |

Before the setting the same two changes failed 15 of 15 and 8 of 8. Some phones still fail, on another error at the CAS (`Invalid cookie TGC. Required fields are missing`): its cause is below. On MiConnect's side such a browser is sent to the CAS and never comes back, or comes back bare; the bare share stayed near 8 % on the two days before the setting.

### Closed: PKCE is not the cause (tested 2026-12-23)

The school's CAS logs show the failing browsers authenticating (password, second factor, single-sign-on session) and then sent back to the login page at `oidcAuthorize` instead of being answered; the school noted MiConnect sends PKCE S256 and no nonce where its own portal sends a nonce and no PKCE, and asked for a test with PKCE off. Production's `cas-emse` source ran with `pkce: none`, set by hand, from 15:20:38 to 21:37:26 UTC on 2026-12-23, then went back to `S256` as this blueprint says (the scheduled blueprint dry-run was red in between, by design). Sign-ins without PKCE completed, and the outcome did not move: one failing account signed in through Firefox and, a minute later on the same phone and network, failed through Ecosia (the default browser, also the one the Android app opens). The difference is the browser, not the request. A nonce is not sent by authentik's OAuth source (`get_redirect_args`, 2026.11.1); only a fixed one written into `authorization_url` would be, which proves nothing. The source stores the refresh token the CAS returns but never uses it, so the client needs `authorization_code` only.

### Found: two cookies, one still pinned, and an "@" in the user-agent (2026-12-23)

Apereo CAS pins several cookies, each under its own setting: the pending request's (`DISSESSIONOauthOidcServerSupport`, `cas.session-replication.cookie.pin-to-session`) and the single-sign-on cookie (`TGC`, `cas.tgc.pin-to-session`), among others. The probe above changes the browser at the login page, so the TGC is written and read under the same browser: it measured the pending-request cookie only. Measured on the bench phone (Ecosia 158 driven over DevTools, a real account, the second factor trusted, the address moved through the egress proxy), each step against a control that passed:

| Change | Cookie it reaches | Result |
| --- | --- | --- |
| user-agent or address changed between leaving MiConnect and signing in | pending request | 3 of 3 back with a code: not pinned |
| user-agent changed after signing in, session reused | TGC | 4 of 4 sent to the login page, TGC dropped: pinned |
| address changed after signing in, session reused | TGC | 3 of 3 sent to the login page: pinned |
| an "@" anywhere in the user-agent (Chrome's string plus `probe@1`, or Ecosia's real one) | TGC | 3 of 3 sent to the login page right after a successful sign-in |
| Ecosia's string with its "@" replaced by "-" | TGC | 3 of 3 back with a code |

So the pending-request cookie is no longer pinned (the school's change) and the TGC still is. With pinning on, CAS writes the TGC as `ticket@address@user-agent` and reads it back by splitting on `@`, demanding exactly three parts (`DefaultCasCookieValueManager`, the same in 8.0.5): Ecosia sends `... Mobile Safari/537.36 (Ecosia android@158.0.0.0)`, four parts, so every read throws `Invalid cookie TGC. Required fields are missing` and `oidcAuthorize` sends the browser back to the login page, which is the loop; clearing cookies cannot help. The school kept TGC pinning (a stolen TGC replayed from another address stays refused; turning it off would expose every application behind CAS for up to 12 h) and fixed the cause instead: the httpd in front of CAS strips "@" from the User-Agent (`RequestHeader edit* User-Agent "@" ""`), on cas-test from 2026-12-23 23:40 and in production from 2026-12-24. Measured after the change, through MiConnect with Ecosia's real user-agent: sign-in back with a code (test 3/3, production 3/3), and a TGC reused with another user-agent or from another address still sent to the login page (test 4/4, production 2/2). The upstream defect is reported as apereo/cas#10137 (split the cookie into at most three parts); the httpd rule can go once a release carries it.

## Closed: no change on our side

The owner closed it twice: the school brings its own fix to production when it reaches it on its roadmap, and nothing is owed here. **Nothing in Canari or authentik can fix it**: a callback whose state check fails ends in `OAuthCallback.handle_login_failure`, which flashes "Authentication failed" and redirects to the default authentication flow, so the person lands on the sign-in page and presses the CAS button again (that IS the redirection; no flow, stage, policy or blueprint field sits on that path). The only other levers were a rule in the nginx fronting MiConnect (the school IT department's host) and the school's fix at the CAS: neither is taken.
