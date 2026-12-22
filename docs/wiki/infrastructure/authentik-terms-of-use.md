# Authentik: the terms of use are a stage of the authorization flow

Purpose: how MiConnect asks every account to accept its terms, once per version, whichever service starts
the sign-in. Signing in through the CAS or the Alumni source is a consent to the collection of name and first
name, as one required tick, for new AND existing accounts (owner decision).

## Where it lives

`infrastructure/authentik/blueprints/45-consent.yaml` builds the flow `miconnect-authorization`;
`50-providers.yaml` names it as the authorization flow of EVERY provider. The text is `/legal/miconnect` on
the Canari web app (`frontend/src/routes/legal/miconnect/+page.svelte`). Tests: `test-consent-flow.py`,
`check-consent-version.sh`, `.github/scripts/tests/held-blueprints.test.sh`,
`.github/scripts/tests/miconnect-flow-shell.test.mjs`.

## How it works today

- **State**: `attributes.cgu_version` and `attributes.cgu_accepted_at` on the account. The stages (prompt,
  then user write) are bound to the policy `miconnect-consent-needed`, true while the stored version differs
  from the current one, so each version is asked once for all services. The enrolment flow would have been
  wrong: it runs once, so existing accounts and a new text would never be asked.
- **The version is a literal in five places**: the policy and the hidden prompt in `45-consent.yaml`,
  `acceptedVersion` of the legal page, `VERSION` in `test-consent-flow.py`, `CONSENT_VERSION` in core-service's
  `miconnect-reader.client.ts`. `check-consent-version.sh`, the first step of `test-blueprints.sh`, fails while
  they disagree or while the page's `updated` is earlier. **A MINOR revision moves `updated` alone and asks
  nobody**; the notice shown (two sentences and the link) changes with no version.
- **The tick is validated by policy** `miconnect-consent-validate-accept`, because authentik builds a checkbox
  as `BooleanField(required=False)` (only the browser enforces `required`). **A hidden field writes its
  INITIAL value**: the date uses `initial_value_expression`, since a `placeholder_expression` is never
  evaluated for the write. Hidden values come from the server-side definition, never the POST, so a forged
  version or date is ignored; the write keeps every other attribute.
- **Never in an impersonated session**: `miconnect-consent-needed` returns false when the session carries
  `authentik/impersonate/user`, because `request.user` is the person impersonated and the administrator's tick
  would land on THAT account.
- **Which failure is open and which closed**: OPEN: if `miconnect-consent-needed` ERRORS, authentik skips the
  stage and the person passes without the page; the only trace is a `policy_exception` event (execution
  logging is off on both consent policies, which keeps errors and drops per-evaluation noise), so a broken
  policy is found in those events. CLOSED: if `miconnect-consent-validate-accept` or the user write fails, the
  person is stuck on the page and no code is issued.
- **Rollback**: merge a revert of the pull request; the next stable writes the implicit-consent flow back. A
  hand rollback (setting a provider's `authorization_flow` to
  `default-provider-authorization-implicit-consent`) is an identity-provider write needing the owner's yes, and
  the next stable overwrites it unless the revert is merged first.
- **Holding a provider back** is removing it from `BOUND` in `held-blueprints.test.sh` and
  `test-consent-flow.py` and from the flow in `50-providers.yaml`, in one pull request. The set is asserted
  twice (the blueprint without Docker; a built instance, fresh and upgraded).
- **The handoff mint follows the same text**: core-service's gate recognises, by an ALLOWLIST of names, exactly
  the two bindings of `miconnect-consent-needed` on the stage bindings `miconnect-consent-ask` and
  `miconnect-consent-write`, and for those mints only a person whose `attributes.cgu_version` is the current
  version; anyone else bound still refuses `policy_bound`, and an older text refuses `terms_not_accepted` (403
  `HANDOFF_TERMS_NOT_ACCEPTED`) until the person authorizes once through MiConnect. **That refusal is expected
  and population-wide** right after a stable that ships a version, so it logs at INFO (server and app), never
  warn. The allowlist trusts NAMES, not content: the reader cannot read a policy expression, and whoever can
  rewrite the policy is already an administrator. The binding is matched by asking each consent stage binding
  alone (`target_in`), because a binding's own `target` field never matched on a real authentik.
- **The automated dev sign-ins answer the terms**: `serve-dev.yml`'s smoke account ticks it once per version
  ([cicd](../cicd.md#the-smoke-sign-in-wp-smoke-login-decided-2026-10-18)), the cross-client rig does it in
  `tools/cross-client-harness/idpform.mjs` (which also passes the Alumni-link reminder), and `test-pkce.py`
  gives its probe user the current version.
- **Reading it again** (counts only, never a name): the read-only join of `authentik_core_provider` on
  `authentik_flows_flow` with `default_transaction_read_only=on`, and `GROUP BY attributes->>'cgu_version'` on
  `authentik_core_user`. A stable's apply keeps the providers on this flow; check after one.

## No flow page when nothing is owed

A person who owes nothing must never see a flow page, since the flow page's loading card prints the flow's
title before the first challenge (the title read `d&#x27;utilisation`: Django escapes the apostrophe inside the
script, and a JS string keeps it literally; every title we write uses U+2019).

- **Every binding is `evaluate_on_plan: true`** (with `re_evaluate_policies` kept for a stage that IS in the
  plan), because authentik's authorize view answers with the code ITSELF only when the plan holds nothing but
  its fulfilment stage and no binding carries a re-evaluation marker (`FlowPlan.requires_flow_executor`).
## Stale plans and the cache lines

**A stale plan that OMITS a stage lets a person past it.** authentik caches a flow plan per flow and account
and a policy result per session and account, 300 s each, and saving the account invalidates neither. A cached
plan that holds a stage only costs a flash; one that LEFT ONE OUT replays: an administrator impersonating X
builds a stageless plan keyed on X, X's own authorization replays it without the terms; a session already
reminded caches a plan with no reminder; a plan built before a date boundary replays after it. So
`AUTHENTIK_CACHE__TIMEOUT_FLOWS` and `AUTHENTIK_CACHE__TIMEOUT_POLICIES` are `"0"` on server and worker of
production (django's 0 is stored already expired), because MiConnect's volume makes the uncached evaluation
free and no clock may decide. The stable writes them (`deploy-stack.sh set-caches`) and gates its blueprint
apply on them (`caches`) ([release-deploy](authentik-release-deploy.md)). The test MiConnect keeps the 300 s
defaults, so a dev reading may meet a stale plan within 300 s of an acceptance or session change: that is
the test stack, not production.

- **Two authorizations at once in one session** share ONE plan (`authentik/flows/plan`): a second tab
overwrites the first tab's plan and a silent one clears it. authentik's own behaviour, not fixed here.
- Held by `miconnect-flow-shell.test.mjs` (the four flags, the two cache settings, no escapable character in a
flow title) and driven by `test-consent-flow.py` (served titles; the code at once in the same session after
acceptance, for every provider, and after the reminder). `authentik-release.test.sh` drives `set-caches` and
`caches` against its fake stack.

## How to verify

`bash infrastructure/authentik/test-blueprints.sh` (runs `check-consent-version.sh` then
`test-consent-flow.py`: notice and link reach the challenge, a POST without the tick is refused and writes
nothing, the tick writes version and ISO date and ends on a code, a second authorization skips the page, an
older version is asked again, the impersonated session writes nothing); `miconnect-flow-shell.test.mjs`.

## See also

[authentik](authentik.md) · [blueprints](authentik-blueprints.md) ·
[alumni and gates](authentik-alumni-and-gates.md) · [sessions](../sessions.md) ·
[register of processing](../compliance/register-of-processing.md)
