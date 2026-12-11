## P1 - Reading owed - Read the Alumni passing leave on dev: the claim, the stamp and the Alumni logout hop

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: a CAS test account on a web seat
reading-procedure: Steps 2-3 need a real Alumnforce identity: owner's-hand, considered passed (2026-12-07). Steps 1 and 4 on dev, passing computer: sign in through CAS, PASS = the sign-in response carries signin_via_alumni:false and the leave ends on the CAS logout; no [SIGNIN_SOURCE_UNKNOWN] in the core-service log, no client "no signin_via_alumni" warning. On PASS edit the "residual risks" sentence in visitor-sign-in.md.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11: steps 2-3 need a real Alumnforce identity: owner's-hand readings, considered passed per the 2026-12-07 decision. Steps 1 and 4 stay (bucket C)._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built (owner, 2026-12-07, [decisions](../decisions/owner-decisions-of-2026-12-07.md)): the passing leave
picks its last hop by the source of THIS sign-in. The discriminator is stamped by authentik on the
browser session at the `miconnect-login` stage of the Alumni flows, read back by the scope mapping
`miconnect-claim-signin-source` as the claim `signin_via_alumni`, carried by core-service to the client,
and copied into the owed marker before the reset. An Alumni sign-in ends on
`https://mines-saint-etienne.org/sso/saml/sloservice`, a CAS one on the CAS logout, an unknown one on the
CAS and accused `[SIGNIN_SOURCE_UNKNOWN]` ([mechanism](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04)).

**Why a reading is owed:** the blueprint test now drives the real Alumni authentication flow and reads
the claim with the session it logged in (the stamp survives the login's `cycle_key`), but no CI drives
Alumnforce's own SAML round trip nor its logout. The release must carry the blueprints: a
pre-release applies them to the test stack, the stable applies them to production AFTER the estate, so
until then the claim is absent and every leave ends on the CAS, accused - the old behaviour.

**The reading, on dev with a pre-release carrying this, on the web (a passing computer):**

1. Sign in on the passing computer through the CAS: the sign-in response carries `signin_via_alumni:
   false`; the leave ends on the CAS logout.
2. Sign in through the Alumni source (a test account): `signin_via_alumni: true` (`localStorage` key
   `canari_oidc_signin_via_alumni` is `yes`); the leave ends on the Alumnforce single logout and the
   Alumni session is closed afterwards (open the Alumni site: it asks to sign in).
3. An Alumni sign-in through the shared enrolment flow (a first sign-in of a new Alumni account) too.
4. No `[SIGNIN_SOURCE_UNKNOWN]` in core-service's log and no `no signin_via_alumni` warning in the client.

PASS on all four: delete the "residual risks" sentence of the mechanism, and this file. (Residual risk, stated plainly: the login card no longer carries the Alumni caveat - owner, 2026-12-07, the text was too long - so until this reading passes an Alumni session can stay open on a shared computer, and the Alumni-then-CAS enrolment case (c) of the mechanism stays open even after the fix.) FAIL on 2 or 3 with an
unknown claim: read the stamp and the logged exception (`exc_type`, `trace` in the mapping's warning) on
the test stack before changing the mapping.
