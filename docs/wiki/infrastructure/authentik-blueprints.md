# Authentik: the configuration is code

Purpose: every flow, stage, prompt, policy, mapping, source, provider, application and the brand of
MiConnect is an authentik blueprint in `infrastructure/authentik/blueprints/`, applied by every stable
release. Users, groups' members and client secrets are not in it.

## Where it lives

| File | Holds |
| --- | --- |
| `10-mappings.yaml` | scope and claim mappings (`miconnect-claim-*`) |
| `20-enrollment.yaml` | the one enrolment flow `miconnect-enrollment`, bound to both sources |
| `30-sources.yaml` | the CAS (OAuth) and Alumni (SAML) sources |
| `40-authentication.yaml` | identification, password, CAS-only and invalidation flows |
| `45-consent.yaml` | the authorization flow with the terms ([terms](authentik-terms-of-use.md)) |
| `50-providers.yaml`, `60-applications.yaml` | providers and applications, both sorted by name |
| `55-handoff-reader.yaml` | the read-only account of Canari's handoff mint |
| `70-brand.yaml` | the brand and the login CSS |
| `apply-blueprints.py` (`exact_instance_settings`) | the instance settings no blueprint may name (authentik refuses `SystemSettings`): impersonation OFF (owner, 2026-10-23), proven by `test-system-settings.py`; on 2026.11 the system-settings row, on 2026.8 the `public` tenant row; authentik caches the setting per process for about 30 s, so it bites that long after the commit; it takes effect on production at the 1.12.2 stable's apply |
| `apply-blueprints.py` (`retire_unused_docker_connections`) | deletes every Docker service connection NO outpost references (an allowlist: one an outpost uses is kept and logged), reported as `DELETED  docker connection ...`; production kept a "Local Docker connection" from the days the socket was mounted and its monitor failed with `DockerException` every couple of minutes (owner, 2026-10-31: delete it). authentik makes the local one only when it finds the socket, so nothing refills it. Proven by `test-docker-connection.py` (plants one unused and one used by an outpost, a third apply must delete exactly the first; without the call it fails); a Postgres deadlock with the worker (it owns the other half of the lock order on the task rows; CI run 52322888704) is answered by ONE typed re-run of the whole atomic apply, logged as WARN, and a second deadlock fails the apply loudly (proved by `apply-blueprints-deadlock-retry.test.py`); the rig drains the worker's tasks for the planted objects (`drain`) before it deletes them, so its own delete never races; takes effect at the next stable's apply, dry-run first |
| `85-alumni-merge-push.yaml` | the notification rule and webhook transport that push an Alumni merge to Canari (`POST /api/hooks/miconnect/alumni-merge`); the body is only a hint, Canari re-reads MiConnect |
| `80-profile-editor.yaml` | the profile editor's service account and write flow |
| `85-campus-grid.yaml` | the group that holds the campus grid Canari pushes, and the write flow that is the only way to change it |
| `apply-blueprints.sh` / `.py` | `dry-run`, `apply`, `snapshot`; sends the files on stdin, nothing is mounted on the host |

| Who runs it | Mode | What it proves |
| --- | --- | --- |
| CI job `test-miconnect-blueprints` (when `infrastructure/authentik/` changes) | `fresh` leg: `apply` twice on a fresh authentik booted from the real `compose.yml`; `upgraded` leg: the first parent's blueprints (and image, when the pin moved), then these | every object builds, every `!Find`/`!Env` resolves, renames run, the second apply says `0 change(s)` |
| a pre-release | `dry-run` against production | prints what the stable will change, then rolls back (dev signs in through production MiConnect, so it must write nothing) |
| a stable, after the version step | `apply`, one transaction | a failure leaves MiConnect as it was and fails the job |
| daily `drift` | `dry-run` of the released tree | a change is a hand edit ([release-deploy](authentik-release-deploy.md#the-daily-drift-report)) |

## Rules in force

- **An edit made in the admin UI is reverted by the next stable**, because every release re-applies every
  entry. A hand change is written into the files in a pull request or it is lost.
- **Not in the blueprints, deliberately**: users and groups' members (the population); the providers'
  client secrets (an entry that names no field leaves it untouched, so no secret reaches this public
  repository; a restore of the database is what brings them back); the signing certificate (bootstrap
  creates it); authentik's default objects (ours `!Find` them). **The CAS client secret IS in them** as
  `!Env MICONNECT_CAS_CONSUMER_SECRET`, because authentik refuses an OAuth source without one;
  `compose.yml` declares it with `:?` so a missing value fails the start instead of blanking it.
- **A rename is two entries**, because an entry finds its object by the name it gives it: a `RENAMES`
  block opens the file, one entry per object with `conditions: [!Find <old>]`, found by `pk: !Find <old>`
  and setting only the new name. **By pk, never by `name: <old>`**: the importer merges an entry's
  identifiers back into its attributes, which would write the old name back. The applier refuses a
  commit that leaves an old name standing. A block is deleted once production took it.
- **Every name another system holds keeps its name**: source slugs `cas-emse` and `alumni` (in callback
  URLs registered at the CAS and Alumnforce), application slugs (in each client's issuer URL),
  `password-login` (`PASSWORD_LOGIN_FLOW_SLUG` of the test rig). Names read by nothing outside authentik
  follow the `miconnect-<kind>-<thing>` scheme.
- **A blueprint role's global permissions are EXACTLY its list**: authentik's apply only adds, so
  `apply-blueprints.py` revokes any other global permission of a blueprint role in the same transaction
  (`REVOKED`, plus an Event `custom_role_permission_revoked`).
- **Every file carries `blueprints.goauthentik.io/instantiate: "false"`** and the script is the ONE
  applier, because the worker's own discovery applies a file whenever its hash changes, concurrently.
- **`ak apply_blueprint` exits 0 when a blueprint fails**; `apply-blueprints.py` checks the importer's
  return value, exits non-zero and prints authentik's log lines.
- **A failed blueprint prints WHY, in two audiences** (2026-12-23). The PUBLIC deploy log gets `REASON` lines
  built from an ALLOWLIST: file, the entry's model, identifier KEYS, the failing field names with their DRF
  error codes, exception class names - never a message or a value (stock DRF/DB messages echo the input).
  The full text is on indented `DETAIL` lines, which `ak_redact_blueprint_output` withholds: read them with
  `apply-blueprints.sh dry-run` on the host, run by hand. A second validation that raises names the first
  invalid entry, or says it passed again (the failure did not reproduce), or that the failure was at apply
  time. The old silence: `Importer.validate()` returns its own `authentik.events.logs.capture_logs` list, and
  nesting `structlog.testing.capture_logs` around it swapped the processor chain, so only the bare
  "Blueprint validation failed" survived. Asserted by `.github/scripts/tests/blueprint-failure-reason.py`
  (pure helpers, adversarial values, piped through the real awk filter by `authentik-release.test.sh`);
  the end-to-end failure still needs the rig of `test-blueprints.sh`.
- **The 2026-12-23 transient, UNPROVEN.** The production deploy failed `30-sources.yaml` twice (13:55 and about
  13:59 UTC) with only "Blueprint validation failed"; a dry run 15 minutes later, same files, same instance,
  read `0 change(s)`. Leading hypothesis: validation of the `cas-emse` OAuth source is the one network-dependent
  entry - authentik's `OAuthSourceSerializer.validate` fetches `oidc_well_known_url` and `oidc_jwks_url`
  (the school CAS) and turns any failure into a validation error; a CAS blip fails the file, and the next run
  passes. The SAML source and the signing certificate are inline (no fetch). Not excluded: a save that lost a
  race with the worker (`_save_with_retry` returns None without logging). The next failure's `REASON` lines
  settle it (the codes name the field, the host DETAIL its text); no retry is added, the report is the fix.
- **`!Find`, `!Env` and `!File` resolve to null and carry on**: the applier refuses any `!Find`/`!Env`
  that resolves to nothing before it commits, and every `!Env` before anything applies
  (`UNRESOLVED <file> attrs.<field>`). The brand CSS is inline for that reason.
- **A policy bound to a stage binding or flow targets its `pbm_uuid`** (`authentik_policies.policybindingmodel`),
  never `!Find`'s `.pk` or the flow itself, or the second apply fails on a duplicate. A binding may name a
  GROUP instead of a policy; the change report names it by group.
- **The brand is found by `default: true`, not its domain** (it is `authentik-default`, renamed).
  `oidc_jwks` is a cache of the CAS keys and is left out. The brand pins `theme.base: dark`,
  `default-invalidation-flow` as its logout, and the authentication flow
  ([signing out](authentik.md#rules-in-force)).
- **Every provider pins `authentication_flow`** (`miconnect-auth`), because an unpinned one falls through
  to the BRAND's flow (`PolicyAccessView.handle_no_permission`). Assert it:
  `select p.name from authentik_core_provider p where p.authentication_flow_id is null;` returns 0 rows.
- **When comparing providers compare every field, not the one the symptom names**: a provider with an empty
  `grant_types` refuses every authorization with `invalid_request`, and the fault hid behind a missing
  redirect URI ([applications](authentik-applications.md#diagnosing-a-provider)).
- **The wait for authentik's 31 default blueprints ends on a proof, not a timeout**
  (`wait-default-blueprints.sh`): READY; a STALL (applied count unmoved for 60 s once it moved) re-applies
  what is not `successful` ONCE and warns naming it; a second stall, or 10 minutes with nothing applied,
  fails printing leftovers. Because `apply_blueprint` marks an instance `error` on a lost race at boot
  and never retries it until the file changes. A warning that keeps appearing is a race to fix. The
  `Default - Out-of-box-experience` instance showing `error` is that race, not a hand edit; applying it
  changes no object. Proved by `wait-default-blueprints.test.sh`.
- **Hot-path policies set no `execution_logging`** (merge, read, link step, gate), because each would
  write an Event per sign-in; they log their own decisions. authentik's own `binding failed re-evaluation`
  warning for a skipped `re_evaluate_policies` binding is an ordinary "this stage did not apply". Their
  writes take a row lock and save `update_fields=["attributes"]`, so a concurrent profile edit survives.
- **Flow titles use U+2019, never `'`**, since `flow.html` writes the title into a script and an escaped
  apostrophe shows as `&#x27;` (held by `miconnect-flow-shell.test.mjs`).
- **The proof that the files describe production**: `snapshot` prints every named object with relations
  by natural name and secrets by digest. Take it again after any hand edit:
  `AK_REMOTE="ssh <production-host>" bash infrastructure/authentik/apply-blueprints.sh snapshot`, and compare
  with a snapshot of an instance built by `test-blueprints.sh`.
- **The dev tiles are hidden, not gated**: `canari-dev` and `canari-local` carry `meta_hide: true` and NO
  binding, because a binding on an application also gates authorization and test accounts, pre-release
  builds and the local estate sign in through them (`LOGIN-POLISH-OK`). `test-blueprints.sh` derives its
  compose project from the checkout path (`MICONNECT_TEST_PROJECT`), so worktrees never share an instance.
- **Login button names**: the CAS source reads "Eleve ou personnel (compte de l'Ecole)" and the Alumni source
  "Ancien eleve (compte Alumni)" (French accents in the blueprint).

## The profile editor's one write path

authentik has no field-level permission, so the editor token's write right is narrowed to a PATH:
`80-profile-editor.yaml` gives the role `miconnect-profile-editor` `view_user` and
`view_usersourceconnection` only, in the group `miconnect-profile-editors`, with the account
`miconnect-canari-editor` and its token (`!Env MICONNECT_EDITOR_TOKEN`). Writes go through the flow
`miconnect-profile-write` (bound to that group only, policy mode `all`): one prompt stage with `target`
(an account uuid) and `changes` (a JSON object) whose validation policy WRITES.

- core-service sends one `POST /api/v3/flows/executor/miconnect-profile-write/?query=` with the token and
  the prompt, no session (`MiconnectEditorClient.writeUser`). `xak-flow-redirect` is the write done; the
  prompt back with `response_errors` a refusal; `ak-stage-access-denied` a caller not admitted. Anything
  but the first is `ProfileEditUpstreamError`.
- **Refusals carry a stable code** `refused:<code>: <reason>` that core-service types and never reads from
  prose: `malformed` and `not_editor` are faults (error), `no_account`, `not_a_person`, `superuser`,
  `mark_not_alumni` are answers the account's state explains (warning). `profile-write.contract.spec.ts`
  holds codes, name limit, byte cap and control characters of both sides.
- **The allowlist, decided in one transaction under the target's row lock**: `changes` at most 16 KiB of
  UTF-8, strict JSON, naming only `name` (no control character, at most 201 characters) and `attributes`;
  `attributes` names only `profile` (known keys keep the types readers rely on; unknown keys pass) and the
  merge mark's three keys (a string or `null`); exactly one target, `internal` or `external`, not a
  superuser; a mark key only on an `alumni-` account; caller the editor account. Named keys are MERGED, so
  nothing else is written and a writer using the same row lock (the Alumni merge) is not undone. A refusal
  writes nothing (`[PROFILE_WRITE]` warning); a write logs account pk and keys, never values.
- **Detection** (`editor-reach.sh`, daily and in CI): the account is not a superuser, is in the editor group
  alone and holds exactly one token; every role reaching it holds no object permission and no global one
  beyond the file; the write flow is bound exactly as declared; every Event the account authored that
  records a write is a `model_updated` through the write flow (an older `PATCH` is tolerated only before
  the FIRST `custom_role_permission_revoked` Event, a cutoff read from durable state, never a clock).
  Anything else is a `FINDING` until its id is listed in `editor-reach-known.txt`. Part 4 also reports a
  gated provider that offers refresh ([alumni and gates](authentik-alumni-and-gates.md#the-refresh-grant-is-closed-on-gated-providers)).
  CI proves the check red on a planted object permission, deletion, late PATCH, second token and second
  binding.
- **Deploy order**: `serve-prod.yml` deploys the estate BEFORE it applies the blueprints. A rollback of
  core-service to a release that still PATCHes leaves profile corrections answering
  `PROFILE_EDIT_UPSTREAM` (403 upstream) until it rolls forward; a hand re-grant would be reported by the
  dry run and `editor-reach.sh`.

## The handoff reader

`55-handoff-reader.yaml` builds the READ-ONLY account `miconnect-canari-handoff-reader` (token
`!Env MICONNECT_READER_TOKEN`, production only) that Canari's handoff mint asks whether a person may enter a
site ([sessions](../sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08)). Role: global `view_user`,
`view_policybinding`, `view_flow`, `view_flowstagebinding`, `view_system_settings` and
`view_usersourceconnection` (to read the Alumni link; without it authentik silently lists the caller's own
connections), plus `view_application` on `migallery`, `sky`, `cercle` only. Global on purpose for bindings
and flows: a grant on today's objects would not see tomorrow's. `test-handoff-reader.py` proves the reads
and that every write is `403`.

## Login page branding

The login CSS is `branding_custom_css` in `70-brand.yaml`, the only copy. Changing it is a release: edit the
file, the pre-release dry-run prints the change, the stable applies it, then check a flow page on a phone.

- **Preview before applying**: swap the page's brand stylesheet in a real browser over CDP
  (`adoptedStyleSheets` or the `<style>` holding `--mc-surface`, `replaceSync`); nothing on the server moves.
- **Check a flow page in BOTH colour schemes** (`emulate`), because the brand pins `theme.base: dark`:
  left `automatic`, a light-scheme browser kept PatternFly's light ink on the dark page (1.02:1 contrast).
- **A selector naming a Shadow DOM ancestor matches nothing in a stage's own root**: a layout fix is checked
  against the stage that renders it (the identification stage's `fieldset` needs its own bounded rule).
  One `--mc-inset` token pads header, body and footer.
- **`.pf-c-login` is a GRID**; overriding its `display` to flex made the header, card and footer one row
  that clips on a phone. A rule that changes a PatternFly wrapper's `display` is checked against every flow
  layout that reuses it, and sizing/centring stays on `.pf-c-login` alone, never on `ak-flow-card` or
  `.pf-c-form__group`.
- **Match inputs by tag** (`input`/`textarea`/`select`), not by `type`, so untyped fields get the light ink.
- **Checkbox and radio rows are one left-aligned row** (`.pf-c-check`, `.pf-c-radio` sit in no form group
  and would inherit the card's `text-align: center`); selectors stay bare compound ones so they match inside
  the shadow root; logo, titles and buttons stay centred.
- **The error-icon flash is an unstyled icon**: `pf-c-alert__icon` is bounded unconditionally rather than
  racing the stylesheet load.
- **A `z-index: -1` decoration needs `isolation: isolate` on its parent**, and an external `@import` is
  blocked by the default CSP (self-host a font).
- **The flat look**: one solid tonal card (`--mc-surface`) with a hairline border, no blur, gradient or
  shadow; every `.pf-c-button.pf-m-primary` (links included) is a flat accent fill; at `<= 600px` the card
  frame goes and content sits on the page with a 24 px gutter. The logo is `img.branding-logo`; the header
  is a fixed 120 px.

- **The sentence under the title is a bare `<p>` of the identification form**, not the header
  description, so it takes `:host(ak-stage-identification)`; field labels are left aligned and the
  language selector is pinned to the page corner. Pinned in `brand-css-alignment.test.mjs`.
- **The admin says a hand edit is overwritten**: `:host(ak-sidebar)::after` draws a notice at the foot of
  the admin's sidebar (the brand sheet reaches its shadow root; a recovery-link session disables custom
  branding, a normal one does not).
- **Every stage is read in a browser** by `tools/miconnect-layout` at 360, 768 and 1280 px, at the end of
  `test-blueprints.sh`: public, second factor, terms, refusal, first sign-in and TOTP setup, through the
  gate, with sessions made by `test-layout-states.py`. The verdict is geometry (nothing off the screen or
  the card, nothing clipped, labels on their field, selector in the corner, sentence centred, the 404 in
  French), never pixels; `MICONNECT_LAYOUT_OUT=<dir>` keeps screenshots. MiConnect has no recovery flow.
  The brand is cached: after a CSS apply, the first page may still carry the previous sheet.
- **The 404 and other server-rendered error pages** have hard-coded English titles upstream, so
  `custom-templates/if/error.html` overrides authentik's file with French ones. The release does NOT copy
  it ([reported](authentik-release-deploy.md#the-daily-drift-report)): copy it beside each stack's compose file and restart `server`. `test-blueprints.sh` fails when
  authentik's own file changes.

## How to verify

`bash infrastructure/authentik/test-blueprints.sh` (boots authentik and runs every `test-*.py`);
`apply-blueprints.sh dry-run` against production reads `0 change(s)` on a clean estate.

## See also

[authentik](authentik.md) · [release-deploy](authentik-release-deploy.md) ·
[applications](authentik-applications.md) · [alumni and gates](authentik-alumni-and-gates.md) ·
[terms](authentik-terms-of-use.md) · [profiles-and-access](../profiles-and-access.md)

## `85-campus-grid.yaml` (WP-D1b, 2026-12-24)

The enrolment never calls Canari: Canari pushes the campus grid into the group `canari-campus-grid` (its
`attributes.grid`) through the flow `miconnect-grid-write`, whose validation policy accepts only the exact payload
shape (campuses `{slug, label}`, formations `{slug, label, campuses}`, slug pattern, bounded labels, unique slugs,
non-empty, attached campuses exist) from the profile editors' group. The three expressions of `20-enrollment.yaml`
(between the `canari-grid-read` markers) read the group locally; an empty group shows one disabled
"momentanément indisponibles" choice and logs an error. `campus-grid-drift.sh` (daily, `scheduled.yml`) compares the
copy with `GET /api/public/campus-grid` and evaluates the expressions (only once the released tree carries this blueprint). A stable pushes the grid itself: after the blueprints, `serve-prod.yml` runs `publish-campus-grid.sh` then the same drift check, before `prod-released`; a rebuilt MiConnect is repaired by the admin's "publish again". Tests: `test-enrollment-flow.py`, `test-profile-editor.py`,
`campus-grid-parity.test.mjs` ([design](../spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24)).
