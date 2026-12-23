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

## Measured again on 2026-12-23: the setting is in force

The school reported `pin-to-session=false` on both production nodes, and the probe confirmed it on the production CAS, every run counted only when the change was seen at the return hop (the user-agent in the request headers; the address by the egress proxy routing the CAS's connections through a tunnel to another network):

| Variant | Runs | Code | Bare |
| --- | --- | --- | --- |
| control | 3 | 3 | 0 |
| user-agent changed | 3 | 3 | 0 |
| address changed | 3 | 3 | 0 |
| `drop` (must end bare) | 3 | 0 | 3 |

Before the setting the same two changes failed 15 of 15 and 8 of 8. Some phones still fail, on another error at the CAS: after the CAS's major version upgrade the school saw `Invalid cookie TGC. Required fields are missing` for them, and reads it as a single-sign-on cookie of the old version left in the browser (its advice: clear the site data of the CAS in that browser; not confirmed when this was written). On MiConnect's side such a browser is sent to the CAS and never comes back, or comes back bare; the bare share stayed near 8 % on the two days before the setting.

### Open: PKCE switched off in production for the school's test (2026-12-23)

The school's CAS logs show the failing browsers authenticating (password, second factor, single-sign-on session) and then sent back to the login page at `oidcAuthorize` instead of being answered; the school noted MiConnect sends PKCE S256 and no nonce where its own portal sends a nonce and no PKCE, and asked for a test with PKCE off. **Production's `cas-emse` source has `pkce: none` since 2026-12-23 15:20:38 UTC, set by hand; this blueprint still says `S256`**, so any deploy that applies blueprints puts S256 back (only the production deploy does; no stable is cut before this closes), and the scheduled dry-run of the blueprints against production (`blueprint-drift.sh`) reports the `pkce` drift as RED: expected, and never fixed by applying. A sign-in without PKCE was seen to complete in production right after the switch. A nonce cannot be added: authentik's OAuth source never sends one (`get_redirect_args`, 2026.11.1), and it stores the refresh token the CAS returns but never uses it, so the client needs `authorization_code` only. **To close:** if the failing browsers now pass, set `pkce: "none"` here; otherwise set production back to `S256`.

## Closed: no change on our side

The owner closed it twice: the school brings its own fix to production when it reaches it on its roadmap, and nothing is owed here. **Nothing in Canari or authentik can fix it**: a callback whose state check fails ends in `OAuthCallback.handle_login_failure`, which flashes "Authentication failed" and redirects to the default authentication flow, so the person lands on the sign-in page and presses the CAS button again (that IS the redirection; no flow, stage, policy or blueprint field sits on that path). The only other levers were a rule in the nginx fronting MiConnect (the school IT department's host) and the school's fix at the CAS: neither is taken.
