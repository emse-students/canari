# chat-delivery: the hourly MLS health reports and the accusation ledger

## Purpose

The reports `chat-delivery-service` runs on a timer to name MLS states no request would report
(stranded seats, holes in the commit log, high re-key rates) and the ledger that makes each named item
appear once. They only observe: they delete and repair nothing.

## Where it lives

| What | Where |
| --- | --- |
| The reports | `reportStrandedDeviceMemberships`, `reportCommitLogHealth`, `reportSingleHolderGroups`, `reportStaleExternalJoinBases`, `reportKnownAccusations` in `apps/chat-delivery-service/src/app.controller.ts` (hourly, the last daily) |
| Constants | `STRANDED_PENDING_MEMBERSHIP_MS` (1 h), `STRANDED_MEMBERSHIP_REPORT_TOP_N` (10), `COMMIT_RATE_WARN_PER_DEVICE_HOUR` (8) in `retention.constants.ts` |
| Ledger | `utils/report-accusations.ts` (`settleAccusations`), table `report_accusations`, migration `049_report_accusations.sql`, entity `entities/report-accusation.entity.ts` |

## How it works today

### Stranded seats

`reportStrandedDeviceMemberships` selects `pending` device seats older than
`STRANDED_PENDING_MEMBERSHIP_MS` and partitions them with one grouped query on whether a Welcome is
queued for that device and group:

- **awaiting a queued Welcome** - healthy (the device is offline). LOG only.
- **a further device awaiting a member's device** (`kickedAt IS NULL`, `furtherDeviceAskedAt IS NOT NULL`,
  no Welcome; migration 251, 2026-12-31) - the device's own ask (`selfJoinIfNobody`, only a further
  device sends it) stamps its `pending` seat; every writer that moves the seat on clears it. The ask is
  the device's word, so the report also requires the SERVER-KNOWN fact that the member holds another
  `active` seat in the group; an asker without one stays in the report (and is said at WARN). LOG only,
  counted apart like a seat awaiting an invitation-link answer, so the next line reads as defects again.
  A KICKED seat is never counted here.
- **never added** (`kickedAt IS NULL`, no Welcome, no such ask) - the device was seated but its KeyPackage was
  skipped. WARN, with `By the inviter's reason: ...` from `skippedReasonBreakdown` (`unreported` is a
  seat no inviter reported).
- **kicked with no re-add** (`kickedAt IS NOT NULL`, no Welcome) - the Add after a Remove threw on the
  answering device. ERROR, dated by the kick, because this is the only place the failure is reported.

Both defect halves name the oldest `STRANDED_MEMBERSHIP_REPORT_TOP_N` as `deviceId@groupId(ISO)`.

### Commit log health

`reportCommitLogHealth` (scheduled with the sweep after `pruneExpiredCommitLog`):

- **Rate.** One query over the last hour of `mls_commit_log` grouped by `(groupId, senderDeviceId)`.
  Every run LOGs the distribution (`per group p50/p90/max`, `busiest single committer per group`). It
  WARNs only for a group where ONE device made `COMMIT_RATE_WARN_PER_DEVICE_HOUR` or more commits.
- **Hole.** One query (window `LEAD` over the log) for any epoch between the oldest retained
  `baseEpoch` and `activeEpoch - 1` with no row. ERROR, newest first. The floor is the oldest RETAINED
  commit, because a pruned floor is not a hole.
- An application frame from a device whose membership is not `active` is refused in `sendMessage`
  (`403 sender_not_active`, ERROR `[SEND][trace] REJECT sender_not_active`); that line is the evidence,
  no counter exists.

### Accusation ledger

The four reports (`commit_log_hole`, `holders`, `stranded_device`, `stale_base`) hand each item and a
FINGERPRINT of its accusable state to `settleAccusations`, and print at their level only items no
earlier run accused in that state.

| Report | Item | State accused (not in it) |
| --- | --- | --- |
| holes | group | first hole epoch and number missing (not head or floor) |
| single holder | group | `holders 0` or `holders 1` (not the epoch) |
| stranded | device | its sorted stranded seats `groupId:never` or `groupId:kicked` |
| stale base | group | `base <base>/<head>`, head commit recorded or absent (not the age) |

A changed state is accused again. An item the report stops naming leaves the ledger and is logged once
at LOG. Measurement lines (the partition, the rate distribution, all-clear lines) print every run.
`reportKnownAccusations` (24 h and once in `runInitialSweep`) logs one line per report, zero included:
`<report>: daily summary - N <items> already accused, unchanged since ...`.

The claim is one statement, `INSERT ... ON CONFLICT (report, "itemId") DO UPDATE ... WHERE state IS
DISTINCT FROM EXCLUDED.state RETURNING`, so of two replicas only the writer accuses; the release is one
`DELETE ... RETURNING`.

## Rules in force

- The ledger answers only "was this item accused in this state", never "is it broken", because reading
  it to decide brokenness would silence the trigger it de-duplicates; the report's own query decides.
- No clock decides anything: a state is re-accused when its fingerprint changes, never because time
  passed, because a wrong clock would mean more or less noise.
- A hole is accused only if it is a hole in the retained range, because pruning trims from the bottom.
- The reports delete nothing, because a missing commit is ciphertext only its author held.
- The commit-rate threshold is per committer, not per group, because a community taking ten newcomers
  records ten commits by ten devices (growth) while the churn watched is one device re-keying.
- `report_accusations` rows are bounded by what the reports name; a rollback is safe (no earlier
  release reads it) and `DROP TABLE report_accusations` undoes the migration.

## How to verify

`app.controller.{commit-log-report,holder-report,stranded-memberships,stale-bases}.spec.ts`
(first sighting, same state, changed state, item left), `utils/report-accusations.integration.spec.ts`
(PostgreSQL: migration replay, claim and release, two replicas, daily summary), and the hourly log
lines named above.

## See also

[chat-delivery](chat-delivery.md), [roster seats](chat-delivery-mls-roster.md),
[mls-graine-state-machine](../protocols/mls-graine-state-machine.md),
[mls-availability-no-holder](../protocols/mls-availability-no-holder.md).
