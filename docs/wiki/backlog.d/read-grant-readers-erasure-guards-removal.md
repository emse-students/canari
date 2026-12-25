## P3 - remove the erasure guards left for the dropped `read_grant_readers` table

target: 1.12.5

Held migration social-service 251 drops `read_grant_readers` (#5368), first on dev at the next pre-release, then on production at the `1.12.4` stable. Until every estate has run it, `apps/social-service/src/internal/account-erasure.ts` keeps its two `ifTable: 'read_grant_readers'` statements, so an estate that still holds the table keeps erasing its rows.

**Left, once 251 has run on production** (its ledger row read there):

- delete the two guarded statements in `account-erasure.ts`, which after the drop log "absent, skipped" on every erasure: noise;
- delete the `read_grant_readers` row of [legacy-compatibility](../legacy-compatibility.md) and its line in the register page `register-canari-feed.md`;
- the check-then-act window between `to_regclass` and the DELETE disappears with the statements.

**Rollback floor meanwhile:** no image older than `v1.12.3` (dev `v1.12.3-alpha.4`) may serve after 251 ([cicd](../cicd.md)). Confirm at the `1.12.4` stable that `1.12.3` was never rolled back.

Delete this entry in the pull request that removes the statements.

- Delete `RETIRED_GUARDED` in `apps/social-service/src/internal/account-erasure.integration.spec.ts` with the two guards.
