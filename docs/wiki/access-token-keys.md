# Access tokens are signed with a private key (owner, 2026-12-24)

Owner, 2026-12-24: *"Cle publique / privee"* ([hardening decisions](decisions/2026-12-24/hardening-decisions-of-2026-12-24.md),
decision d). Charter principles 1 (your messages are yours) and 7 (simplicity). **Nobody sees anything:** no banner,
no sign-out, no new step.

## What changed

Before, ONE shared secret (`JWT_SECRET`), held by core-service, media-service, chat-gateway, call-service and
social-service, signed AND verified every access token: a break-in at any of them could mint a token for any account.

Now **core-service alone holds the private key** (`ACCESS_TOKEN_SIGNING_KEY`, ES256, P-256) and signs; every other
verifier holds the **public key** (`ACCESS_TOKEN_PUBLIC_KEY`) and can read a token but never write one. Handoff tokens
already worked this way ([sessions](sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08)); the keys are
different and a verifier refuses a token of the other kind.

The refresh token is NOT an access token and does not change: HS256 under `JWT_SECRET`, read by core-service only.

## Every verifier of an access token (enumerated, 2026-12-24)

| Verifier | Where | What it holds now |
| --- | --- | --- |
| core-service, routes that read the token themselves (`requireAccessToken`, the session routes) | `auth.controller.ts` | private key (signs) and its public half |
| core-service, nginx's `auth_request` (`check`, i.e. `GET/HEAD /api/auth/verify`) | `auth.controller.ts` | same |
| core-service, the suspension answer for a socket credential (`answerSuspendedSocket`; expiry ignored) | `auth.controller.ts` | same |
| core-service, the per-account throttle (`AccountThrottlerGuard`) | `common/guards/account-throttler.guard.ts` | same |
| media-service, every member route and the form-file dating | `media/access-token.ts`, `media/access-keys.ts` | public key |
| chat-gateway, the member socket (`/api/ws`, cookie `canari_ws_token` or `?token=`) and the mail relay | `src/access_token.rs`, `models.rs`, `mail_relay.rs` | public key |
| call-service, the signalling socket (same cookie or query) | `src/access_token.rs`, `main.rs` | public key |

**Not verifiers of an access token** (looked at, left alone): social-service and chat-delivery-service trust the
`X-User-Id` that nginx sets after `auth_request` and read no JWT (their `JWT_SECRET` uses are derived keys, below);
the call room token (`CALL_ROOM_SECRET`), the CanaQuiz guest token and the usage key (HKDF of `JWT_SECRET`), the
avatar token (`AVATAR_TOKEN_SECRET`), the handoff token (`HANDOFF_SIGNING_KEY`), the internal service tokens
(`INTERNAL_SECRET`, `INTERNAL_SHARED_SECRET`) and the push secret are all different credentials with their own keys.

## The rolling window (a legacy shim, dated)

An access token lives one hour (`ACCESS_TOKEN_TTL_SECONDS`, `token-lifetimes.ts`). Nobody is signed out: while
`ACCESS_TOKEN_LEGACY_HS256_UNTIL` (unix seconds, or the word `open` for step 1 below, a window with no deadline) is ahead
of the verifier's clock an HS256 token is still verified with `JWT_SECRET`; at that instant and after it is refused (`LegacyWindowClosed` in the Rust services, `legacy-window-closed`
in core-service, a 401 in media-service). The clock is read at the call and passed in (`now`/`nowSec`), so the tests move
it. The entry, its dates and its removal: [legacy-compatibility](legacy-compatibility.md#access-tokens-signed-hs256-2026-12-24-code-removed-from-2027-01-08).

A verifier REFUSES TO START when it could verify nothing (no public key and no open window), so a missing secret is a
loud boot failure and never a quiet sign-out of everybody. core-service also refuses a public key that is not the
public half of its private key, and **refuses to start without the private key unless the window is exactly `open`**:
"no signing key and a closed window" is unreachable at runtime, not merely loud.

## The rollout, in the order that signs nobody out

1. **Verifiers first.** Provision the pair (below), then deploy with `ACCESS_TOKEN_PUBLIC_KEY` set,
   `ACCESS_TOKEN_LEGACY_HS256_UNTIL=open` and **no** `ACCESS_TOKEN_SIGNING_KEY`: core-service keeps signing HS256 (logged
   at `warn`) and every verifier accepts both. **Step 1 has no deadline**, so a step 2 that slips by a day or a month
   can never close the estate: the window is open until a signing key exists. A numeric deadline is refused here.
2. **The signer, and the deadline, in ONE deploy.** Add `ACCESS_TOKEN_SIGNING_KEY` and set
   `ACCESS_TOKEN_LEGACY_HS256_UNTIL` to the moment of that deploy plus two hours (an access token lives
   `ACCESS_TOKEN_TTL_SECONDS` = one hour, plus `CREDENTIAL_SKEW_SECONDS` = 120 s and the sockets' 60 s leeway). New tokens
   are ES256 from then on; the last HS256 one expires inside the window.
3. **Nothing to deploy.** At the deadline every HS256 access token answers 401 and a client renews through its refresh
   token. Check it on the estate, then clear the variable (a stale one beside a signing key only renders with a
   warning) before the removal date of the shim.

A step 2 BEFORE step 1 would make an old verifier reject every new token: the order is the whole point.

## The state that must not exist, made impossible at the deploy

While core-service has no private key it signs HS256, which every verifier refuses once a deadline has passed: a
401, renew, 401 loop for everybody. A deadline set at step 1 would be a clock that closes the estate if step 2
slips, so **step 1 has none**, and `infrastructure/deploy/render-env.sh` refuses the deploy that would reintroduce
one (before any container is touched; the clock of the render is injectable for the tests):

- no `ACCESS_TOKEN_SIGNING_KEY`: `ACCESS_TOKEN_LEGACY_HS256_UNTIL` must be exactly `open`; unset or ANY numeric value is
  refused (a deadline is only accepted beside a signing key);
- a signing key: `open` is refused; a numeric deadline must be a whole number at most 30 days ahead (a milliseconds
  typo is refused); one already past or closing within one access-token lifetime (3600 s, asserted equal to
  `token-lifetimes.ts` by `deploy-env.test.sh`) is ACCEPTED WITH A WARNING, because with a signing key it only decides
  how long old HS256 tokens are honoured; unset is the final state and renders;
- the local override `ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER` is refused on a deployed estate, and
  `deploy-env.test.sh` asserts that no deployed compose file or serve workflow names it.

The services add their own lines: a deadline more than 30 days ahead is refused at boot in all four verifiers, whatever
`JWT_SECRET` holds; core-service refuses to START as a signer with no private key unless the window is `open`; its `signAccessJwt`
takes the clock and, past a deadline with no private key (a state the boot check makes unreachable), signs nothing,
says so at `error` (once an hour, counting the refusals it held back) and throws a typed `signing-unavailable`
refusal. The controller asks `canSignAccessJwt` BEFORE it creates a session row or rotates a refresh token, so a
refused signature leaves no orphan. Inside the last 24 hours of a numeric deadline an hourly warning names
`HS256 window closes in N h and no signing key is set`.

## What the lead provisions, once per estate (never an agent)

Production and dev each get their OWN pair (dev's token must be refused by production). Generate, delete the file, and
store **only what the step needs**: step 1 stores the public key and `ACCESS_TOKEN_LEGACY_HS256_UNTIL=open` (the signing
key is stored at step 2, so it never sits in an environment that cannot use it). **No estate deploys this change until
`ACCESS_TOKEN_PUBLIC_KEY` and `ACCESS_TOKEN_LEGACY_HS256_UNTIL=open` exist on BOTH environments**: the first is a
`required` row (the deploy fails without it) and the render refuses a missing `open`.

```sh
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out access.pem
openssl pkcs8 -topk8 -nocrypt -outform DER -in access.pem | base64 -w0    # -> ACCESS_TOKEN_SIGNING_KEY
openssl pkey -in access.pem -pubout -outform DER | base64 -w0             # -> ACCESS_TOKEN_PUBLIC_KEY
rm access.pem
```

Names per environment: `ACCESS_TOKEN_SIGNING_KEY`, `ACCESS_TOKEN_PUBLIC_KEY`, `ACCESS_TOKEN_LEGACY_HS256_UNTIL` on
production, the same prefixed `DEV_` on dev ([MIGRATION](../../infrastructure/MIGRATION.md), the secret-levels table).
`ACCESS_TOKEN_PUBLIC_KEY` is a `required` row of `env-manifest.tsv`: a deploy without it fails BEFORE any container is
touched. The local stack needs none: its compose file sets `ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER=1` (a window that never closes, which no production compose line or deploy render carries, and the render refuses) and core-service signs HS256
under the local `JWT_SECRET` (`env-from-prod.sh` blanks all three, so a production private key never lands on a laptop).

A rotation: generate a new pair and redeploy; tokens of the old key are refused and each client renews through its
refresh token (a 401 renews, [sessions](sessions.md#a-401-renews-the-token-and-sends-the-same-request-once---one-rule-every-caller)),
so nobody is signed out.

## Proof

- `libs/contracts/access-token-es256.json`: throwaway vectors (public key, a token of the issuer, one of a second key,
  a refresh-kind one), verified by core-service, media-service, chat-gateway and call-service alike. Its private halves
  were discarded when it was written.
- core-service `access-token-keys.spec.ts` and `auth.controller.access-token.spec.ts`; media-service
  `access-token.spec.ts`; the Rust `access_token.rs` tests in both crates. Each asserts: the issuer's token is accepted,
  a token of a non-issuer is rejected, a legacy token is accepted before the deadline and refused AT it and after (the
  clock injected), an HS256 token keyed with the public key's bytes is refused (no algorithm confusion), and a verifier
  with nothing to verify with does not start.
- The specs of these services sign HS256, so their jest setup (`jest-access-token.cjs`, `jest.temp-cwd.cjs`) and the
  call-service test binary hold the window open with `ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER=1`; the specs of the keys use their own environment.

## The derived keys have their own secrets (2026-12-26)

Four keys were HKDF- or HMAC-derived from `JWT_SECRET`. Each now has a secret of its own, one name per key
(never one shared by two purposes), so `JWT_SECRET` signs refresh tokens in core-service and nothing else (and, until
the window closes, verifies HS256 access tokens):

| Key | Secret | Held by | What a rotation costs (so it is rotated only on purpose) |
| --- | --- | --- | --- |
| CanaQuiz guest token | `CANAQUIZ_GUEST_TOKEN_SECRET` | social-service (mints), chat-gateway (verifies) | every guest pass ends; a guest rejoins with the game code |
| Usage dashboard element key | `USAGE_KEY_SECRET` | chat-gateway | a person is counted twice in the day, week, month and hour that span it ([usage-dashboard](usage-dashboard.md)) |
| Erased-owner record | `MEDIA_ERASED_OWNER_SECRET` | media-service | records written before are unreadable: an erasure of the last 24 h stops refusing a token it still could (a record is kept 24 h, so the gap closes by itself) |
| VSS work challenge MAC | `VSS_WORK_SECRET` | social-service | a challenge minted before (valid one hour) fails; the visitor asks for a new one |

**Continuity decision (reversible, taken 2026-12-26).** The first value of each secret is a NEW random value, not
the old derived key re-exported: nothing is carried over, and the costs above are paid once, at the deploy that
introduces it. The alternative (the lead computes today's derived key from `JWT_SECRET` and stores it) was refused:
it would put a key that a `JWT_SECRET` holder can compute into the very secret meant to cut that dependence.
Deploy these at a month boundary when possible (the usage double count is permanent once folded).

**There is no fallback to `JWT_SECRET`.** A service with its secret unset refuses to start (media-service in
`bootMediaIndex`, social-service in `main.ts` through `assertOwnSecretsConfigured`, chat-gateway in `DerivedSecrets::from_env`), each
naming the variable; the specs assert that `JWT_SECRET` alone does not stand in. Both compose files and the manifest
mark all four `required`: a deploy without them fails before any container is touched. social-service no longer
receives `JWT_SECRET` at all. media-service and chat-gateway still read it, for the HS256 window only
(`access-keys.ts`, `access_token.rs`), and call-service for the same.

## What is left

Production step 2 was stored on 2026-12-31, just before the `1.12.5` stable, with the deadline `2027-01-03T23:27Z`: three
days rather than the two hours above, because production deploys only once both stores took the version. Remove the HS256
window from every verifier one week after the PRODUCTION deploy of that stable, not on a fixed date
([legacy-compatibility](legacy-compatibility.md#access-tokens-signed-hs256-2026-12-24-code-removed-from-2027-01-08)):
that deletes the last read of `JWT_SECRET` in media-service, chat-gateway and call-service, and the line in their
compose entries. [The remaining entry](backlog.d/hardening-asymmetric-access-token-signing.md).
