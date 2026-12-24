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

1. **ONE screen, platform admins only** (Admin > Plateforme > Paiements > Identifiants, the `payments/credentials` entry of `platformSections.ts`, component `CredentialsSection`; the Paiements sub-hub row says "Refusées par Lydia : N" or "Tout est vérifié"): the Provider pair
   AND the Business key of EVERY association Lydia account - Canari-enrolled and historical, active and
   bridge standby alike (migrations 167/168). Associations manage nothing: "je prefere que ce soient les
   admin plateforme qui gerent, comme ca on a la main sur tout". The association-level paste route is
   already gone (#4256); nothing here brings a paste back.
2. **Masked + verified.** A stored secret is never shown again: the screen draws its last four
   characters, when it was changed, by whom, and the result and date of the last check against Lydia.
   (The vendor token is public and drawn whole.)
3. **The database is the ONE source** of the Provider pair. The first READ of the pair that the
   vault ANSWERS as empty moves the current env pair into it (`LydiaVault.healedProviderPair`, see the
   deploy-race paragraph below; the boot call of `seedFromEnv` is only an early attempt, and the vault writes the pair
   together, under a table lock, only when it holds NO Provider row - so a pasted public token is never
   paired with the env private token, and two instances booting together seed once);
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
   | Business private key | `auth/vendortoken` (`vendor_token`, `vendor_id`) | `status: ok` pairs; 103 refuses; 102 (vendor token unknown) says nothing about the key, so it concludes nothing |
   | **Provider PRIVATE token** | **none** | Lydia documents no call that verifies it without an effect: it only signs `business/addcashier`, which GRANTS rights. It is stored as pasted, shown "non verifiable" on the screen, and proves itself at its first use (the next Responsable add) |

   An unreachable Lydia concludes nothing: nothing is taken, and a daily check that cannot reach Lydia
   records nothing, so an outage never erases a refusal.
5. **Daily check, every key.** Core checks the Provider public token and `auth/vendortoken` over EVERY
   stored Business key - each association's active key AND each bridge's standby key (the BDE and Le
   Cercle hold a historical account active and a Canari-enrolled one on standby) - once a day. The
   rhythm comes from durable state, never from a process clock: core polls (first after two minutes, then
   every six hours, `setInterval`, `unref`ed) and RUNS only when it wins the claim in `lydia_check_runs`
   (one row: the claim and the completion), refused while a check completed less than 24 h ago or another
   instance holds a claim younger than its one-hour lease. A restart or a second instance therefore never
   repeats the day's check; a run that concluded nothing leaves its claim to lapse. The screen's "Tout
   verifier" button is not gated. Each result is recorded beside the key. A refusal is an ERROR line
   (`[LYDIA-CREDENTIALS]`, no value) and a red row on the screen with a count banner.
6. **Association side.** `GET /api/associations/:id/payout-account` answers `lydiaKeyRefused` (true when
   the last check of an ACTIVE or PENDING Business of the association was a refusal, on the key it holds
   NOW: a verdict stores the hash of the key it ran on, so any later write of the key - the admin
   replace, the onboarding link, a re-issue - makes it inapplicable without any writer having to reset it); the payments panel shows a short
   alert "contact the platform admin" and nothing to paste. A callback whose signature fails to verify
   triggers ONE re-check of its Business (at most every five minutes, a load limit on calls to Lydia):
   the alert always rests on Lydia's own answer, never on a body anyone could forge.
7. **Where the code lives.** A paste for a vendor token no association holds is a 404 asked of the vault
   BEFORE Lydia is probed. Social-service holds the encryption secret, so it holds the vault (table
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
   journaled by core before it acts, only for a token an account holds or is enrolling), each readiness change (the Lydia code 5 or 2701 and its stored sentence, or `ready`),
   each manual validation (the admin's id, sent as `X-Actor-Id`), each credential check (result) and each
   key change (actor and last four characters, NEVER the value). **Webhooks are folded per token and
   event, and checks per token and result**: one row each, carrying a count, the first and the last time
   seen (a unique index and an upsert), so a message that repeats - the route is public upstream and the
   tokens are not secret - can neither grow the table nor push the other facts out of the screen. Every
   other kind is one row per real event. The screen reads the latest FIVE rows of EACH kind per account
   (a per-account, per-kind read on the `(vendorToken, kind, at DESC)` index, bounded by accounts times
   kinds, never by the table), newest first, in plain French behind a "Historique du compte" disclosure; a
   folded row says how many times it was seen.
   Readiness transitions are one row per real transition. **A verdict belongs to the key that was
   checked:** core reads a Business key together with the hash of the sealed key (`business-check-key`),
   and sends that hash back with the verdict; the vault records it only while the current sealed key still
   has that hash, and otherwise discards it with an ERROR line - a key an admin pastes while a check is
   in flight is never marked by the old key's verdict, in either direction. The write runs in a transaction that first takes the
   association row `FOR SHARE` (a key replace holds it `FOR UPDATE` until it commits), so a replace
   that has not committed yet is waited for and the hash is re-read after it, never overwritten. A
   discarded verdict is its own outcome on the screen ("key changed during the check"), counted apart from
   an unreachable Lydia. The daily claim is a token
   (a uuid minted with the claim); its completion counts only while the claim is still the caller's, and a
   run that outlived its one-hour lease says so loudly on both sides. `changedBy` of both vault tables
   is anonymised with the account, like `actor`. The `actor` column is
   anonymised with the account (`account-erasure.ts`).

## The seed decides from a vault answer, never from the boot (2026-12-24)

Dev on `1.12.3-alpha.3`: core-service booted 10 s before the new social-service replica, the old replica
(no `provider-pair` route yet) answered 404, the one boot call logged and ended, and the vault stayed
empty (`isConfigured()` is false on an empty vault, so Lydia payments were OFF there). Production would
have raced the same way: the two services roll independently. The fix is at the cause: EVERY reader of
the pair (a payment, the daily check, the admin screen) goes through `LydiaVault.healedProviderPair`,
which seeds from the env when the vault ANSWERS "no public token" and an env pair exists. A 404 or a
transport failure THROWS (it is not "empty") and ends nothing: the next read asks again, with no timer
and no retry loop. The vault still writes under its lock only when it holds no Provider row, so two
instances, or a read racing an admin paste, never overwrite. Only the caller whose seed WROTE logs the accusing line (N concurrent readers log it once). A seed refused while the vault still has no public token means a private-only row exists (a private token pasted alone): that definite answer is remembered, ONE error says payments are off until an admin pastes the public token, and no further seed is posted until a read shows a public token (filling only the public half would pair the env public token with another Provider's private one). Chosen over moving the seed into
social-service because the env pair lives in core-service's environment only.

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


## The refusal bell and the vendor token (2026-12-24)

The bell row told to the global admins when a check turns refused names its credential in `meta.subject`: a Provider kind, or a Business **vendor token**. The vendor token is the public account identifier Lydia gives (it is already shown on this admin screen and travels in Lydia callbacks); the Business KEY and the Provider tokens are the secrets, and none is ever in a bell row. A credential has at most ONE notice: a new refusal deletes the earlier rows of the same subject in the transaction that records it, so a recovery then a new refusal never shows the old notice beside the new one.
