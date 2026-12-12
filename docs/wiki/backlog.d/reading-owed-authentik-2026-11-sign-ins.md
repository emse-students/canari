## Reading owed - every sign-in path on authentik 2026.11 (dev)

target: 1.10.1
reading-bucket: C
reading-also: G
reading-when: now
reading-fixtures: dev test accounts, `gh`, private ops notes
reading-procedure: (1) Canari web on dev: sign in through the CAS, sign out, sign in again; PASS = both complete and the test worker logs no "Failed to decode task" after its first start on 2026.11. (2) A passing sign-in on dev ended from Canari reaches the CAS logout with no page on the way. (3) Morning preflight on the new pin is green on both stacks (`gh run list`). (4) Sky, MiGallery and Le Cercle sign-ins need production accounts: owner's-hand, considered passed. If production's MiConnect is on 2026.11, read its auth log read-only for failures.

_2026-12-12: owner rule (c) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): read on production, read-only ([production evidence](../device-readings-1-10-1-prod-evidence.md)): production MiConnect on 2026.11 since 2026-12-11 01:01 UTC: 250 authorizations, 75 CAS callbacks, 123 token answers 200, 13 completed sign-outs, 0 `Failed to decode task`, the 7 callback warnings no worse than the 2026.8.6 baseline. CLOSED: item 1 (CAS sign-in and sign-out, the worker queue) and the production half of item 4. LEFT: item 2, the passing sign-in ended from Canari on dev._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11: item 4 (Sky, MiGallery, Le Cercle production accounts) is an owner's-hand reading, considered passed per the 2026-12-07 decision._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Built** (2026-12-05): MiConnect's pin moved from authentik `2026.8.6` to `2026.11.0`, the scripts and
tests adapted, the release taught to refuse an upgrade that would find no base URL
([authentik](../infrastructure/authentik.md#authentik-202611-2026-12-05-what-changed-the-rollout-the-way-back)).
The blueprints and their flows are proven on 2026.11 by `MiConnect blueprints (fresh)` and
`(upgraded)`; what no test reaches is a real browser through the real hosts.

**The readings that close it**, the day the pre-release that carries the pin is installed (the test
MiConnect upgraded by it, dev pointing at it):

1. **Canari web on dev**: sign in through the CAS, sign out, sign in again. And the test stack's worker
   logs no `Failed to decode task` after its first start on 2026.11 (one burst at the upgrade is expected:
   the tasks 2026.8 left queued, measured in CI).
2. **Sky, MiGallery and Le Cercle**: one sign-in each through MiConnect (the handoff from Canari, and
   the direct sign-in on the site).
3. **The passing leave**: a passing sign-in on dev ended from Canari reaches the CAS's logout with no
   page on the way ([visitor-sign-in](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04)).
4. **The morning preflight on the new pin** passed on both stacks before the release (it refuses
   without the base URL secrets, and refuses an upgrade to 2026.11 that would start without a base
   URL; a stale outpost value is a warning).

**The precondition of the stable, taken 2026-12-05 by the lead with the owner on production 2026.8.6**
([authentik](../infrastructure/authentik.md#the-alumni-audience-check-inferred-not-measured-2026-12-05)):

- **The inference.** 2026.11's `_verify_audience` compares the assertion's audience with
  `source.get_issuer(request)`: for the Alumni source, which sets no issuer, its metadata URL built
  from the request - the very value our AuthnRequest sends as its `Issuer`. Two real Alumni sign-ins
  succeeded; the identity provider's login page named, as the requesting service provider, that same
  request-built entity ID; and the identity provider is SimpleSAMLphp, whose saml2 IdP sets the
  `AudienceRestriction` to the SP metadata entry's entity ID, keyed by that value. **The SAMLResponse
  itself was not captured** (the browser's network log keeps the last three navigations, and an
  injected script does not survive the identity provider's pages), so the audience is EXPECTED to
  match, by inference, not by measurement.
- **The residual risk.** It breaks only if the scheme or host authentik sees differs between the
  AuthnRequest and the ACS POST; the gate's forwarded headers make them identical today.
- **The forward fix, if an Alumni sign-in on production fails after the upgrade**: the source's `issuer_override`, in `30-sources.yaml`. It
  is not a one-line fix: it changes `source.get_issuer()` everywhere, so the `Issuer` of every
  AuthnRequest and the SP entity ID the identity provider trusts move with it. It is set to the value
  the identity provider already trusts (the request-built URL the failure log names), never another
  one without the identity provider's side changing too. The way back to 2026.8.6 is a restore that
  loses every write since the upgrade, so this is fixed forward.

So the stable may proceed once the base URL secrets are set and the morning preflight on the new pin
is green. The Alumni sign-in on production is considered read (owner, 2026-12-07: it needs his own account).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Dev web: sign in to Canari through the CAS, sign out, sign in again. PASS: both complete, and the test stack worker logs no `Failed to decode task` after its first start on 2026.11 (one upgrade burst is expected).
2. Sky, MiGallery and Le Cercle: one sign-in each through MiConnect (handoff from Canari and the direct sign-in), with a test account. PASS: each lands signed in.
3. A passing sign-in on dev ended from Canari: PASS it reaches the CAS logout with no page on the way.
4. Read the morning preflight run of the new pin (gh run list): PASS green on both stacks. The Alumni sign-in on production needs the owner's own account and is considered read (owner, 2026-12-07); the lead watches production auth logs read-only for failures after the stable.
