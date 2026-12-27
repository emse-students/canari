# Authentik: the Alumni source and the per-application gates

Purpose: how MiConnect signs in alumni through SAML, how the cotisant and per-application gates decide who
may enter MiGallery, Le Cercle, MinoWiki and Sky, and why gated providers offer no refresh. What each
source sends and what applications receive is on [identity-sources](identity-sources.md); the routes a
person takes between sources are on [miconnect-sign-in-paths](miconnect-sign-in-paths.md).

## Where it lives

`30-sources.yaml` (sources, mappings `miconnect-alumni-identity`, flow `miconnect-alumni-authentication`),
`20-enrollment.yaml`, `40-authentication.yaml`, `45-consent.yaml` (link step), `60-applications.yaml`
(gates), `50-providers.yaml`. MiConnect is the Service Provider, Alumnforce (the alumni portal) the
Identity Provider. Tests: `test-enrollment-flow.py`, `test-consent-flow.py`, `test-refresh-gate.py`,
`libs/contracts/alumni-access.json` and `app-access.json`.

## The Alumni SAML source

- **SP metadata and entry**: the entity ID is the metadata URL `/source/saml/alumni/metadata/` of
  MiConnect's public name, the ACS `/source/saml/alumni/acs/` (HTTP-POST); the slug `alumni` is in both
  and is never renamed. Hand the `miconnect.emse.fr` form only (the older name redirects). The entry point
  is `/source/saml/alumni/`. The source has no signing key pair, so its requests are unsigned.
- **The IdP's side**: one SSO endpoint (HTTP-Redirect), a self-signed certificate attached as
  `verification_kp` `miconnect-alumni-idp-signing`, `signed_response` and `signed_assertion` true, signed
  and unencrypted with `rsa-sha256`. Its metadata announces only `transient`, but it sends `persistent`:
  the NameID is the alumni id `af_id` (5 digits), attributes `af_id`, `cotisant` ("1"/"0" as text),
  `email`, `firstname`, `lastname`. The blueprint sets `name_id_policy: persistent`.
- **The certificate's serial number is 0**: `cryptography` warns at every apply and will refuse it in a
  future release; the fix is a certificate with a positive serial from the IdP.
- **NameID formats in authentik**: a `transient` NameID skips every flow and creates a temporary user
  that can never be LINKED; a `persistent` one goes through the source flows with the NameID as username.
- **`binding_type: POST_AUTO`**, because authentik runs a SAML source's pre-authentication flow only for
  POST bindings; Alumnforce accepts the POSTed request. The confirmation page names the signed-in account
  and needs a tick; it confirms the person's intent for their own session (authentik attaches the identity
  to the account the session holds when Alumnforce answers). The link shows on Settings > Sources.
- **2026.11 verifies the SAML audience**: the `AudienceRestriction` must list the source's entity ID
  (`source.get_issuer(request)`; no issuer is set, so it is the request-built metadata URL, the same value
  our AuthnRequest sends). This is expected to hold, inferred and not measured. If a sign-in is refused,
  the server log reads `Assertion audience does not match source entity ID`. **The forward fix is not one
  line**: `issuer_override` changes the audience compared, the `Issuer` of every request AND the entity ID
  the IdP trusts, so it is set through `30-sources.yaml` to the value the IdP already trusts, never another.

## The Alumni SSO as built

| Decision | Where | What it does |
| --- | --- | --- |
| both ways in | `30-sources.yaml`, `40-authentication.yaml` | `promoted: true`; the Alumni source sits in `miconnect-identification` beside the CAS |
| account created through Alumni | mapping `miconnect-alumni-identity` | `username = alumni-<NameID>`, `name` from the two names taken as sent (not split by capitals); the e-mail is written by the enrolment and sent by no claim |
| the membership read | the same mapping, flow `miconnect-alumni-authentication` | the mapping carries `alumni_read = {cotisant, read_on}` (Paris date) under its own key, since the enrolment's cursus page REPLACES the prompt's `attributes`; the enrolment stores it as `attributes.alumni`, the source's own flow stores it at every later sign-in, its policy `miconnect-alumni-keep-only-the-read` reducing the data to that key IN PLACE (a CAS account is never renamed). A `cotisant` other than "1"/"0" writes nothing and logs a warning |
| routing page | `20-enrollment.yaml` | `miconnect-enrollment-alumni-route` on `miconnect-enrollment-from-alumni`: "I have a School account" redirects to the CAS-only flow `miconnect-auth-cas` then `miconnect-alumni-link`, with no second Alumnforce sign-in; "I have none" shows the two usual pages |
| cotisant gate | `60-applications.yaml` | policy `miconnect-access-window-post-or-cotisant` + group `acces-<app>` on `migallery`, `cercle`, `mino-wiki` (plus a binding admitting `mino-*` roles), engine mode `any` |
| claim `alumni_linked` | `10-mappings.yaml`, Canari's three providers | `miconnect-claim-alumni-linked`, scope `profile`: true when the account holds a `UserSourceConnection` to `alumni`; only Canari receives it |
| the merge at sign-in | `miconnect-alumni-authentication` order 1 | deny stage `miconnect-alumni-merge-refused` behind policy `miconnect-alumni-merge-or-refuse`: no mark skips it; a mark Canari wrote (`attributes.alumni_merge_into`) that holds moves the Alumni connection onto the target and deletes the duplicate in one transaction (only if the target holds a CAS link, its name equals the name asserted at THIS sign-in, folded as core-service's `normalizeName`, and the duplicate still carries the mark the sign-in began with), journalled as Event `custom_alumni_merge`; a mark that does not hold changes nothing, logs `[ALUMNI_MERGE]` at error, writes `custom_alumni_merge_refused` and shows the deny page; a mark whose target is gone is cleared |

**The link step (D44) is in the authorization flow**, because every application sign-in passes it and it
runs signed in (authentik links to the account of the session that reaches the source). In the CAS source's
own flow a person refusing the block would already be signed in. Rule: promo P is the EARLIEST cursus;
reminder from 1 September P+1; blocking from `max(1 February P+2, 2027-02-01)` (the `max` is the grace; no
launch date is written). No cursus, a link, or an impersonated session: nothing. "Today" is the Paris date
unless the plan carries `miconnect_today` (tests only). **The reminder shows once per MiConnect session**:
the policy writes the marker `miconnect/alumni-link-reminded` (= the account's pk) into the session AND into
that authorization's plan, because the executor re-evaluates a `re_evaluate_policies` binding at every request
of the stage, so without the plan marker the "Continuer" POST would drop the page. No clock, no account
attribute. The blocking page shows at every authorization.

- **The link resumes the authorization** without an Enterprise licence: authentik's Source stage is
  Enterprise, but `handle_existing_link` hands a signed-in link to `_prepare_flow(None)` when the session
  holds a flow token under `SESSION_KEY_OVERRIDE_FLOW_TOKEN`; the D49 policy plans `miconnect-alumni-link-done`
  and stores its token there ([miconnect-sign-in-paths](miconnect-sign-in-paths.md), the only copy). If a
  licence ever appears, an Enterprise Source stage could replace the token; the policies, the allowlist (a
  renamed stage must follow in `CONSENT_FLOW_ALLOWLIST`) and the case table stay.
- **Two implementations of one rule, kept equal by one table**: `libs/contracts/alumni-access.json` holds the
  constants and cases; core-service's spec runs them, `test-consent-flow.py` runs them through the real flow,
  with a case on each side of every date constant. Two, because `check_access?for_user` answers for a
  superuser only.
- **The handoff gate** refuses `policy_bound` for any enabled binding on the application, its provider's flows
  or their stage bindings, except an ALLOWLIST recognised by name (`miconnect-reader.client.ts`): the two
  terms bindings, the link step's two bindings (`CONSENT_FLOW_ALLOWLIST`), and the gate on MiGallery, Le
  Cercle and MinoWiki in its exact shape (mode `any`, the policy and `acces-<app>`, nothing else, none
  negated). The block and the gate are answered by `alumni-access.ts` with `alumni_link_required` or
  `alumni_cotisant_required` (403 at info); the site then opens through MiConnect, where the person sees why.
- **Smoke and review accounts must meet no link step**: `smoke-login.mjs` answers the terms prompt only. The
  dev smoke account (`DEV_SMOKE_USERNAME`) and the review cohort accounts get NO cursus and a post (`EMSE`),
  which opens MiGallery and Le Cercle whatever the date.
- **Owed after a stable that changes the Alumni flow**, by the lead with a real Alumni account: enrolment
  through Alumni ("I have none" yields `alumni-<af_id>` with `attributes.alumni` dated today; delete the test
  account), the read at sign-in (`read_on` is today, username unchanged), and the D49 confirmation. The log
  of the server is read for the audience line above.

## The refresh grant is closed on gated providers

**The rule: a provider whose application carries a policy binding offers no refresh.** `miconnect-migallery`,
`miconnect-cercle`, `miconnect-mino-wiki` (and `miconnect-reseau`) list `authorization_code` alone
(`50-providers.yaml`) and carry no `offline_access` mapping. Because authentik 2026.8's token endpoint re-runs
policies only for the `client_credentials`, `password` and token-exchange grants: a `refresh_token` grant mints
new tokens WITHOUT evaluating any binding, and a refresh token outlives both the gate and the sign-out
(`RefreshToken.session` is `SET_DEFAULT`; default validity 30 days). The grant type is refused first, at the
parse (`invalid_grant`, cause `grant_type_not_configured`), so even a planted or older token is refused. A
site needing a longer session signs in again, where the gate decides. No site refreshes (they redeem the code
once).

- **Guarded** by `test-refresh-gate.py` (after the apply, on the instance): every application with a policy
  binding (expired ones included) has a provider with no `refresh_token` and no `offline_access` mapping; a
  token planted on each is refused `400 invalid_grant`; and the control, the grant type put back for one
  request, refreshes. Binding a policy to another application turns its provider red until its refresh is
  closed too. Daily, read-only: part 4 of `editor-reach.py` reports a gated provider with an `offline_access`
  mapping or `refresh_token` grant.
- **Known design for the day a site needs refresh** (withdrawn, not built): an `offline_access` scope mapping
  that runs the application's `PolicyEngine` and raises a class that is both a `ControlFlowException` and a
  `TokenError("invalid_grant")`. It fails OPEN (`get_claims` swallows other exceptions), so the whole body must
  turn ANY failure into the refusal and the reliance on `include_claims_in_id_token` must be asserted; and a
  refresh validity must be pinned on the provider.

## The per-application gates (written disabled)

`60-applications.yaml` defines D15's expression policies `miconnect-profile-valid` (profile `version` 1 with a
cursus entry or a post) and `miconnect-cursus-icm` (Sky: ANY cursus of the ICM formation) and the groups
`acces-sky`, `acces-canari`, `acces-jeu-bde`. The bindings (Sky: `cursus-icm` + `acces-sky`; Canari and Jeu BDE:
`profile-valid` + their group; mode `any`) are `enabled: false`: a disabled binding gates nothing and is
invisible to the handoff gate. MiGallery, Le Cercle and MinoWiki keep the cotisant gate. Proven by
`libs/contracts/app-access.json` (`test-consent-flow.py` step 8; `alumni-access.spec.ts` `cursusIcmAdmits`).
The handoff gate recognises Sky's enabled shape EXACTLY and re-evaluates it from the profile and groups.

**Switching Sky's gate on, in this order, never reversed**:

1. Fill `acces-sky` with Sky's non-ICM administrators (provider-hashed ids resolved to MiConnect users);
   ICM students need no entry. Verify one of each with the application's "Check access" tab.
2. A pull request enables Sky's two bindings AND, in the same one, closes Sky's refresh grant
   (`miconnect-sky`: `authorization_code` alone, no `offline_access`), or `editor-reach.py` and
   `test-refresh-gate.py` go red. The next core-service boot line for `site=sky` must read `gate_bindings=2`.
3. Only then does a Sky pull request delete Sky's own ICM gate (`hooks.server.ts`, `SKY_ADMIN_SUBS`), because
   two copies of a rule are what D15 forbids and deleting first would open Sky to every account.

Canari's and Jeu BDE's bindings stay disabled until the owner decides: a binding there gates AUTHORIZATION,
so an invalid profile could no longer sign in at all. Undoing step 2 is the one-line change back.

## How to verify

`bash infrastructure/authentik/test-blueprints.sh` (the consent, enrolment, refresh-gate and handoff-reader
tests); `.github/scripts/tests/held-blueprints.test.sh`; core-service `alumni-access.spec.ts` and
`handoff-access.spec.ts`.

## See also

[authentik](authentik.md) · [blueprints](authentik-blueprints.md) · [terms](authentik-terms-of-use.md) ·
[identity-sources](identity-sources.md) · [miconnect-sign-in-paths](miconnect-sign-in-paths.md) ·
[profiles-and-access](../miconnect-alumni-link.md) · [mino-access](mino-access.md)
