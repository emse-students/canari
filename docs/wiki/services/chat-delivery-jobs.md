# chat-delivery-service: background jobs and health reports

## Purpose

Every recurring job of the service: the garbage collectors that bound table growth and the
read-only reports that name what no mechanism fixes. It does not describe what a collected thing
means (see the topical pages linked from the [index](chat-delivery.md)).

## Where it lives

- Scheduling: `AppController.onModuleInit` in `apps/chat-delivery-service/src/app.controller.ts`
  (`setInterval`, one per job, plain intervals rather than `@Cron`). Each job's failure is caught and
  logged as `[CRON] <name> failed`.
- Constants: `src/retention.constants.ts`; the commit-log bounds are in `messaging.service.ts`
  (`COMMIT_LOG_RETENTION_MS`, `COMMIT_LOG_MAX_PER_GROUP`).
- The accusation ledger: `src/utils/report-accusations.ts`, table `report_accusations`
  (migration `049`).
- Report helpers: `utils/orphan-devices.ts`, `utils/push-coverage.ts`, `utils/safe-browsing.ts`,
  `utils/uninvited-entries.ts`, `utils/pin-reset-attempts.ts`.
- Specs: `app.controller.*.spec.ts` (one per job family), `drain-on-sigterm.spec.ts`,
  `work-owed-before-exit.spec.ts`.

## How it works today

### The jobs

| Interval | Job | What it does |
| --- | --- | --- |
| 1 h | `detectStaleDevices` + `drainOwedSeatEvictions` | Demote `active` seats of devices with no key package inside `RETENTION_WINDOW_MS` to `pending`; settle owed key-group departures ([devices](chat-delivery-devices.md#leaving-three-ways)) |
| 1 h | `cleanupExpiredQueuedMessages` | Delete queued records, sent-frame receipts and last-message times older than 90 days, then unreferenced `queued_payload` rows ([queue](chat-delivery-queue.md#the-queue-and-its-bounds)) |
| 1 h | `cleanupStaleDevices` | Purge the whole footprint of stale devices, then retire `device_routes_owed` rows |
| 1 h | `pruneExpiredCommitLog` | Delete `mls_commit_log` rows older than 365 days, and rows more than 20,000 epochs behind the group's `activeEpoch` |
| 1 h | `reportQueueDepth` | Report: heaviest device queues by bytes (warn at 2000 rows or 32 MiB) |
| 1 h | `reportStrandedDeviceMemberships` | Report: `pending` memberships older than `STRANDED_PENDING_MEMBERSHIP_MS` (1 h), split by whether a Welcome is queued |
| 1 h | `reportStaleExternalJoinBases` | Report: groups whose stored external-join base is behind, split by whether an active device membership exists |
| 1 h | `reportSingleHolderGroups` | Report: conversations (at least `MIN_MEMBERS_FOR_HOLDER_REPORT` users) resting on one holder or none, holders counted as distinct users |
| 1 h | `reportCommitLogHealth` | Report: per-group re-key rate (warn above `COMMIT_RATE_WARN_PER_DEVICE_HOUR` = 8 commits by one device) and any hole in the log over `[min(baseEpoch), activeEpoch-1]` (error) |
| 6 h | `cleanupOrphanGroups` | Repair groups absent from `dm_groups` that still own something ([groups](chat-delivery-groups.md#orphan-sweep-two-discoveries-one-repair)) |
| 24 h | `cleanupSoftDeletedGroups` | Purge tombstones older than 90 days with everything they own |
| 24 h | `cleanupStalePushTokens` | Delete push tokens not renewed in 90 days |
| 24 h | `cleanupStalePendingInvitations` | Delete `pending` memberships older than `STALE_PENDING_INVITATION_MS` (14 days) |
| 24 h | `cleanupExpiredRevocations` | Reclaim bans past `DEVICE_REVOCATION_TTL_MS` (the bound itself is applied at lookup) |
| 24 h | `pruneUninvitedEntries` | Age out the de-duplication counts of `[UNINVITED_ENTRY]` lines (`uninvited_entries`) |
| 24 h | `prunePinResetAttempts` | Age out PIN reset attempts past their settle window |
| 24 h | `reclaimExpiredKeyPackages` | Delete one-time key packages past their own MLS `notAfter`; REPORT last-resort rows past theirs (they cannot be deleted: the device must re-register) |
| 24 h | `reportOrphanDevices` | Report: orphan device count ([devices](chat-delivery-devices.md#orphan-devices-counted-never-reaped)) |
| 24 h | `reportPushCoverage` | Report: per build, native devices that ran (key package inside the last day, older than 10 min), have a live session and hold no `push_token` |
| 24 h | `reportSafeBrowsing` | Report: Safe Browsing configuration refusals since the last report, at error when non-zero (not in the boot sweep) |
| 24 h | `reportKnownAccusations` | Daily summary of items the hourly reports already accused |

### Boot sweep

A `setInterval` first fires one interval after boot, so a daily job would never run in a service
redeployed more often than daily. `runInitialSweep` therefore runs every job above once,
sequentially, `INITIAL_SWEEP_DELAY_MS` (60 s) after boot, in an order that puts the reports after the
collectors whose output they read (`cleanupStalePendingInvitations` before the stranded report,
`pruneExpiredCommitLog` before the commit-log report, the GC before the orphan report, the four
ledger reports before `reportKnownAccusations`). One failing job is logged and does not stop the
others. Start-up also runs `checkDatabaseClockAgreement` (accused at error, never fatal), because
every arrival is read from the database clock and the application clock.

### The accusation ledger

The hourly reports name permanent states (a log hole, a closed conversation). Each hands its items to
`settleAccusations`, which answers from durable state (`report_accusations`) whether the item was
already accused in this exact state: `fresh` items are printed at the report's level, `known` ones are
counted by the daily `reportKnownAccusations` line, and an item the report stops naming leaves the
ledger and is logged once. Kinds: `commit_log_hole`, `holders`, `stranded_device`, `stale_base`,
`deep_queue`, `expired_last_resort`, `push_secret_refused`. A state is re-accused only when its
fingerprint changes, never because time passed.

## Rules in force

- Every collector is idempotent and bounded by age or by a proof, never by a clock-dependent
  guess, because a daily job must be safe to run twice at boot.
- Every daily job also runs in the boot sweep, because a redeploy more often than daily would
  otherwise skip it for ever.
- A report deletes nothing and repairs nothing, because it exists to name what no mechanism owns.
- A report carries the evidence separating the causes it cannot distinguish (for example the last key
  package time on a deep queue, the Welcome presence on a stranded seat), because a bare count sends
  the reader to the wrong fix.
- Each item is accused once per state; the ledger is never evidence that something is broken, because
  the report's own query is, every hour, and consulting the ledger would silence the trigger.
- A repeat line at ERROR every hour is noise and is not allowed, because the reader learns to skip the
  line that hides the next defect.
- Every replica runs every job, so one line per replica per run is expected.
- `COMMIT_LOG` age and per-group bounds are applied together; a log that merely starts late was
  trimmed and is not a hole.
- A job swallows nothing: each failure is logged with the `[CRON]` tag.

## How to verify

- `cd apps/chat-delivery-service && node --run test -- app.controller` (per-job specs).
- Logs after boot: `[CRON] initial sweep: running every GC job once` then `initial sweep: done`;
  `[CRON] <job>:` lines carry the counts; `grep "failed"` on `[CRON]` should be empty.

## See also

- [chat-delivery index](chat-delivery.md), [groups](chat-delivery-groups.md),
  [queue](chat-delivery-queue.md), [devices](chat-delivery-devices.md)
- [mls reports](chat-delivery-mls-reports.md), [durable-rules](../durable-rules.md), [infrastructure/databases](../infrastructure/databases.md)
