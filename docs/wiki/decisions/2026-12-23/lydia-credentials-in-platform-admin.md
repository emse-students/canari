# Every Lydia credential is managed in Admin > Plateforme (owner, 2026-12-23)

**Why.** Lydia rotated the platform's Provider public token without warning on 2026-12-23. Production's
payments broke until the lead re-rendered the server secrets by redeploying: a direct write to
production, on the day it hurt. No Lydia endpoint lets a Provider rotate, regenerate or read a token,
and no webhook announces a change ([lydia-api](../../lydia-api.md#1-the-four-credentials-and-what-each-is-for)):
a rotation is Lydia's act, Canari can only DETECT it and ACCEPT the new value. So the accepting must be
a screen, not a deploy.

**Charter.** [Simplicity](../../../principes.md) (principle 7: a platform admin changes a token where
they look at payments, with no deploy) and [durability](../../../principes.md) (principle 8: a payment
path that survives a vendor changing a secret). Principle 2 (the essential is never lost) is why a
refused paste keeps the previous value.

## The decisions (owner, all final)

1. **ONE screen, platform admins only** (Admin > Plateforme, `LydiaCredentialsPanel`): the Provider pair
   AND the Business key of EVERY association Lydia account - Canari-enrolled and historical, active and
   bridge standby alike (migrations 167/168). Associations manage nothing: "je prefere que ce soient les
   admin plateforme qui gerent, comme ca on a la main sur tout". The association-level paste route is
   already gone (#4256); nothing here brings a paste back.
2. **Masked + verified.** A stored secret is never shown again: the screen draws its last four
   characters, when it was changed, by whom, and the result and date of the last check against Lydia.
   (The vendor token is public and drawn whole.)
3. **The database is the ONE source** of the Provider pair. At first start core moves the current env
   pair into the vault (`LydiaCredentialsService.seedFromEnv`, an INSERT that never replaces a row);
   from then on nothing reads the env values: `LydiaPaymentProvider` takes a credentials source and asks
   the vault at EVERY call. There is no fallback from the vault to the env (a fallback is a signal, never
   a path). Sealed like the Business keys: AES-256-GCM, `common/secret-box.ts`, HKDF from
   `LYDIA_KEY_ENCRYPTION_SECRET`, additional data `platform:<kind>`.
4. **Tested before taken.** A pasted value is checked against Lydia with a call that changes nothing;
   a refused value is stored nowhere and the previous one stays (typed 422 `LYDIA_CREDENTIAL_REFUSED`,
   reason `unknown` | `key-mismatch` | `unreachable` | `empty` | `storage-unavailable`):

   | Credential | Check | Verdict |
   |---|---|---|
   | Provider public token | `business/create` carrying ONLY `provider_token` | error 1 = known here; 104 = unknown here (or the other environment's) |
   | Business private key | `auth/vendortoken` (`vendor_token`, `vendor_id`) | `status: ok` pairs; 103 or 102 refuse |
   | **Provider PRIVATE token** | **none** | Lydia documents no call that verifies it without an effect: it only signs `business/addcashier`, which GRANTS rights. It is stored as pasted, shown "non verifiable" on the screen, and proves itself at its first use (the next Responsable add) |

   An unreachable Lydia concludes nothing: nothing is taken, and a daily check that cannot reach Lydia
   records nothing, so an outage never erases a refusal.
5. **Daily check, every key.** Core checks the Provider public token and `auth/vendortoken` over EVERY
   stored Business key - each association's active key AND each bridge's standby key (the BDE and Le
   Cercle hold a historical account active and a Canari-enrolled one on standby) - once the process has
   run two minutes, then every 24 h (the repo's core-service periodic jobs are `setInterval`, `unref`ed;
   a restart re-runs it). Each result is recorded beside the key. A refusal is an ERROR line
   (`[LYDIA-CREDENTIALS]`, no value) and a red row on the screen with a count banner.
6. **Association side.** `GET /api/associations/:id/payout-account` answers `lydiaKeyRefused` (true when
   the last check of ANY Business the association holds was a refusal); the payments panel shows a short
   alert "contact the platform admin" and nothing to paste. A callback whose signature fails to verify
   triggers ONE re-check of its Business (at most every five minutes, a load limit on calls to Lydia):
   the alert always rests on Lydia's own answer, never on a body anyone could forge.
7. **Where the code lives.** Social-service holds the encryption secret, so it holds the vault (table
   `lydia_platform_credentials`, `lydia_business_key_status`, migration 244, additive and not held) and
   exposes it on `internal/payments/lydia-credentials/*` (X-Internal-Secret, never routed by nginx).
   Core-service owns the admin routes (`users/admin/platform/lydia-credentials`), the checks (it holds the
   Lydia client) and the seed. Plaintext crosses the internal network only on a replace, the way the
   Business key already does at enrolment.

8. **A durable journal per Lydia account** (lead's requirement, same day). Container logs reset at each
   deploy and the readiness columns keep only the LAST cause, so "did Lydia ever send `BUSINESS_VALIDATED`
   for this account?" could not be answered. Table `lydia_account_events` (migration 244, append-only, only
   `appendLydiaAccountEvent` writes it) holds, for every held Business (active, standby, historical) or
   one whose enrolment is in flight: each business webhook received (type, always UNSIGNED, time -
   journaled by core before it acts, only for a token an account holds or is enrolling, so a forger cannot
   grow the table), each readiness change (the Lydia code 5 or 2701 and its stored sentence, or `ready`),
   each manual validation (the admin's id, sent as `X-Actor-Id`), each credential check (result) and each
   key change (actor and last four characters, NEVER the value). The screen shows the latest eight per
   account, newest first, in plain French behind a "Historique du compte" disclosure. The `actor` column is
   anonymised with the account (`account-erasure.ts`).

## What the lead removes next (owner-only files untouched here)

The env lines are still rendered (they feed the one-shot seed). After production and dev have seeded
(the screen shows each token "set", last four visible), the follow-up
([backlog](../../backlog.d/lydia-credentials-follow-up.md)) deletes `seedFromEnv`, the
`LYDIA_PROVIDER_TOKEN` and `LYDIA_PROVIDER_PRIVATE_TOKEN` rows of `infrastructure/deploy/env-manifest.tsv`
(and the `DEV_` twins), the compose lines, `render-env.sh`'s mentions, the `serve-prod.yml` and
`serve-dev.yml` secret lines, `.env.example` and the MIGRATION.md rows, and the GitHub secrets. If any
owner-only file (`deploy-environment.sh`, `release-preflight.sh`, `migration-approvals.txt`...) names
them, the follow-up PR body says exactly which line.

## Not done here, and why

- **No bell row or hub badge for the platform admins.** A new notification type touches the push
  categories, client floors and bell gates (a client older than the release draws a neutral row): too
  wide for this PR. The alert is the ERROR line, the red banner on the screen and the association's own
  alert. Filed in the backlog entry.
- **No measurement of the 104 wording per environment.** The probe says "unknown" for 104; telling "the
  other environment's token" from "an unknown token" needs a second call to the other base URL.
