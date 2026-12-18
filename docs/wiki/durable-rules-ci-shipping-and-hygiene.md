# Release and CI rules: migrations held for the owner, client floor, readings and hygiene

This page holds what protects production data and what keeps the release process tidy: the owner's hold on risky migrations, the order in which data repair and readers ship, the minimum client version, the rules for device readings (hands-on checks of a build) and the housekeeping after a task. Read it before you add a migration, raise a floor, touch the release branches or end a task.

## Where the code is

- `infrastructure/lib/migration-hold.sh`: the judge of which migrations need the owner's approval; `infrastructure/lib/migrations.sh` applies them; `infrastructure/migration-approvals.txt` holds the approvals.
- `infrastructure/backup/dump-auth-db.sh` and `infrastructure/deploy/deploy-environment.sh`: the dump taken before an approved migration.
- `.github/scripts/release-preflight.sh`: refuses a release carrying an unapproved migration.
- `.github/workflows/arm-auto-merge.yml`: never arms a pull request that touches the owner's files.
- `apps/chat-delivery-service/src/typeorm-synchronize.ts`: the explicit `TYPEORM_SYNCHRONIZE` flag (one copy per service that owns a TypeORM schema).
- `tools/backlog-plan/plan.mjs` and `.github/scripts/tests/backlog-plan.test.mjs`: readings, ceiling and the `--owed` stable gate.
- `frontend/src/lib/utils/jsonLeafBudget.ts`: the JSON body guard.

## Rules

### Production data and money

- **A migration the owner must see carries `-- canari:hold-for-owner`; "owed the owner's yes" in prose holds nothing.** Because migrations written that way were applied on the next deploy. A marked file, or one with any statement that is not plainly additive, is refused by the release preflight and by the deploy until `infrastructure/migration-approvals.txt` approves its checksum, so once on `main` it blocks every release. The judge is an allowlist matched on whole tokens, not a denylist of spellings (a prefix match let `DROP indexed_at` pass as `DROP INDEX`): any `DROP` except the re-create forms, `RENAME`, `TRUNCATE`, `DELETE FROM`, `MERGE`, a column `TYPE` change, dynamic `EXECUTE`, `COPY ... PROGRAM`, `DETACH PARTITION`, `CREATE RULE`, a psql backslash command. Where it cannot be sure it reads the text as psql does (a file it cannot lex, a byte-order mark, a non-ASCII byte outside a string or comment, a bare CR), it holds. Enforced by: `release-preflight.sh`, `deploy-migrations.test.sh`, `release-preflight.test.sh`.
- **A pull request touching the owner's files is never armed for auto-merge; the owner merges it by hand, then cuts a new pre-release tag.** Because armed, it would merge itself on a green CI and the approval, or the rule behind it, would be anybody's. The files are the approvals file, the judge, the loop, the deploy, the dump, the release gate, `arm-auto-merge.yml` and the three CODEOWNERS locations; an arming made by hand is undone (a writer can still merge by hand: the protection is "never by automation"). A rerun re-reads the old commit, so a new tag is needed. Enforced by: `arm-auto-merge-app.test.sh`, `release-chain.test.sh`.
- **The release gate judges the migrations added or renamed since `prod-released`, never since the latest stable tag, and never a file that was only edited.** Because `prod-released` is the commit production's ledger reflects.
- **The deploy dumps the database right before an approved migration, through the nightly backup's own `dump_auth_db`, and applies nothing if the dump fails.** The target is the `BACKUP_DIR=` of the deploy account's crontab, with no default (a default pointed at a box production had left). See `infrastructure/MIGRATION.md`.
- **No deployed schema is built by TypeORM.** Because `synchronize` would alter the schema outside the ledger and the owner's hold. It is an explicit `TYPEORM_SYNCHRONIZE=1`, refused next to `NODE_ENV=production`, any other value but `0` or unset throws. Enforced by: `typeorm-synchronize.ts`, `compose-wiring.test.sh`.
- **A new read path requires the repair of the old data before the release that ships it.** Because a reader that learns a new shape (format, header, column, stricter proof) meets every older row the moment it deploys and refuses, drops or mis-reads it. The repair (backfill, re-seal, migration, or a dual-read window with a measured drain) is part of the same change, run against the real population and measured before the tag is cut, never "afterwards if a report comes in".
- **On production, payments are touched by nobody but the owner; every real payment test runs on dev.** After a stable, an agent only reads production's payment state. See [payments](frontend/modules/payments.md).

### Client floor

- **Raise `minClientVersion` against the recorded population, never against a column most of the fleet did not write.** Because `deviceAppVersion` is NULL for most mobile and all desktop devices, so a floor would be decided about a minority. Measure the NULL share per `deviceOs` first. A browser always runs the build the estate serves, so desktop rows are safe for a reason that is not the column.
- **The floor moves when both stores serve the latest update, not on a per-entry gesture.** Raised on both estates to the latest stable once Play and the App Store both serve it, read and never inferred; a removal condition names the version, this rule moves the floor. See [legacy-compatibility](legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24).
- **An artifact that cannot be installed is not a delivery path.** Because a build step producing a file nobody can run delivers nothing and a green job hides it (an unsigned iOS bench artifact was refused until the workstation-signed `local_url` mode). See [mobile](frontend/mobile.md#a-build-for-the-phone-on-the-bench).

### Requests

- **No JSON body carries more than 1000 leaf values, and the guard is in one place.** Because the edge WAF refuses such a body with an HTML 403 before any service sees it (1000 passes, 1001 does not), so a list that grows with user data stops working at an untested size. A leaf is a string, number, boolean or null; objects and arrays are free. `trackedFetch` counts them and throws the typed `JsonBodyLeafBudgetError` above `JSON_BODY_LEAF_BUDGET` (990), logging the endpoint and the count, never an auth failure, never retried. A new endpoint whose body holds a list chunks it (`chunkForLeafBudget`), packs it into a text field, or caps it with a log, and its boundary test sends the limit and the limit plus one. A raw `fetch` bypasses the guard and chunks by hand. We conform to the WAF; we never ask the host to relax it. Enforced by: `jsonLeafBudget.test.ts`, `packed-body-copies.test.mjs`. See [json-body-leaf-budget](frontend/json-body-leaf-budget.md).

### Readings

- **No reading lingers in the backlog.** A reading the bench can take is taken on the alpha after its fix, or replaced by a test; otherwise it is closed with its reason. A reading is never queued for the owner's hand, and a closed one is listed in [device-verification](device-verification.md).
- **A reading carries its own triage, the count has a ceiling, and a stable is gated on its readings.** Because a triage kept in a commit message is redone by every sweep and an unbounded count only grows. A `Reading owed - ` entry holds `reading-bucket:` (C web/dev, D Android phone, E iPhone, G production read-only, H build mislabelled, I Android emulator, T closed by a provoking test), `reading-when:` (`now` or `next-alpha`) and a `reading-procedure:` line saying what to do and what PASS looks like. A stale or owner's-hand reading is deleted, never bucketed; never retitle a half-closed chantier `Reading owed` to keep it open. Enforced by: `backlog-plan.test.mjs` (a reading without triage, or more readings than `READING_CEILING`: raise it only in plain sight of the reviewer, lower it as readings are taken); `bun tools/backlog-plan/plan.mjs --owed <version>` exits 1 while a reading targets the version a stable is about to ship (the stable gate 9).
- **UI-only Android readings may be taken on the emulator (bucket I); hardware-bound ones stay on the phone; a reading waiting for a rare event is closed by a test that provokes it (bucket T).** The school-mail and payment-console readings are the owner's hand and counted passed. See [the decision](decisions/2026-12-11/readings-emulator-tests-and-owner-hand.md) and [campaign](readings-campaign-1-10-1.md).

### Branches, worktrees and cleanup

- **Delete every `release/v*` branch except the next stable's.** Because a stable ships the latest pre-release built on its branch, and once shipped it has nothing left to carry; a kept one is what a later push resurrects.
- **A worktree runs its own `bun install --frozen-lockfile`; `node_modules` is never a junction or a symlink to another checkout.** Because removing the worktree follows the link and empties the target (the main checkout, twice). If a link exists, delete the link itself (`cmd //c rmdir <path>`) before removing the worktree.
- **Always clean up after a task.** After a merge remove the pull request's worktree and local branch, delete `node_modules`, `target`, `dist` and `.svelte-kit` of inactive worktrees, clean the scratch directory, and stop the processes the session started, never another session's. Every worker brief carries this rule.

## See also

- [cicd](cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)
- [legacy-compatibility](legacy-compatibility.md)
- [device-verification](device-verification.md)
- [readings-campaign-1-10-1](readings-campaign-1-10-1.md)
- [json-body-leaf-budget](frontend/json-body-leaf-budget.md)
- [payments](frontend/modules/payments.md)
- [mobile](frontend/mobile.md)
- [infrastructure/MIGRATION.md](../../infrastructure/MIGRATION.md)
