# Backlog closures of 2026-12-13

Owner goal of the day: fewer backlog entries. Each closure below deletes its entry; the facts that were
still true moved to the page named. Charter: principle 7 (simplicity) for the closures, principle 1 (your
messages are yours) for the mark-all-read decision.

## Closed, not reproduced

- **Dev's public path stalled 10 s after a deploy.** One occurrence (run of `v1.8.4-alpha.2`,
  2026-11-29, `deployed-wasm-check.mjs`, 10.1 s), never seen again. The check makes one attempt of 30 s
  and prints the `server`, `cf-ray` and `cf-cache-status` headers on failure, so a recurrence names the
  hop; a retry stays rejected on purpose ([cicd](../../cicd.md)).
- **The rolling replace answered two posts 502 across a release.** Cause never found, not reproduced.
- **A live ended itself ("upload too slow" after 256 s) on the iPhone.** Not reproduced on three builds
  ([device-verification](../../device-verification.md)).

## Closed as decided or done

- **Orphan devices refill the queue.** Closed as decided (owner, 2026-11-01): no reaper. The daily count and
  the hand procedure stay in [chat-delivery](../../services/chat-delivery.md).
- **The repository holds GitHub's 100-secret maximum.** Owner: close it all. The cap and the three levels
  are documented ([cicd](../../cicd.md), `infrastructure/MIGRATION.md`); the tidy phases need secret values
  re-supplied by hand, which is an OWNER ONE-OFF, not a backlog entry (measured 2026-12-07: 88 repository
  secrets, 45 in each environment).
- **Campus and formation admin.** ~~Abandoned (owner): campus and formations stay code-managed~~ **REVERSED by the owner on
  2026-12-24**: they become data, edited in the platform settings
  ([decisions](../owner-decisions-of-2026-12-24-campus-formations.md)).
- **The Lydia enrolment and cashier chantier.** Done: `LYDIA_REFUND_NOTIFICATIONS_ENABLED` is true and the
  entry said nothing was owed ([payments](../../frontend/modules/payments.md)).
- **Three open items the CLAUDE.md queue carried.** Stale; the SEO leftover is not actionable.
- **Encrypt the names of groups, communities and salons.** Superseded: slices A to C are built, slice D and
  slice E have their own entries ([sealed-names](../../protocols/sealed-names.md)).
- **Institution events reach staff by campus.** BUILT today: `eventVisibleToUserSql` now carries the shared
  staff-campus door, behind the public gate ([profiles-and-access](../../profiles-and-access.md)).
- **Two entries whose items live in the owner's private notes** (authorization audit of the group routes,
  session liveness beyond the verifier): deleted, the pointer was all they held.
- **The MLS guide's "user's read".** Dropped under the owner-hand rule of 2026-12-07; the Settings link and
  the SharedWorker line stay in their entry.

## Decided, entry stays open

- **Mark all read syncs across own devices:** the owner chose the end-to-end encrypted self-addressed MLS
  frame, not a server marker (principle 1). Build is MEDIUM.
- **iOS new-mail notifications:** the owner sends the notification-filter entitlement request to Apple
  today (2026-12-13), submitted the same day; the entry stays open until Apple answers.
- **New-device notices:** answers 2 and 3 already hold and are pinned by tests; the background local
  notification is not small and is kept as its own entry.
