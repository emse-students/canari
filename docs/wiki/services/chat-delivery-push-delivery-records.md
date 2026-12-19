# chat-delivery push: delivery records

Purpose: the durable, content-free evidence of what the push paths sent and whether a device
fetched it: daily counters, the last send and last fetch per registration, and the wake counters. It
is not a log of messages and holds no account, conversation or content in the counters.

## Where it lives

| What | Where |
| --- | --- |
| Tally, statements, recorder | `apps/chat-delivery-service/src/utils/push-delivery-records.ts` (`PushDeliveryTally`, `PushDeliveryRecorder`, singleton `PUSH_DELIVERY_RECORDER`) |
| Hook | `recordDeliveries` in `MessagingService` and `CallsService`; fetch routes in `push.controller.ts` |
| Device report parser | `utils/wake-device-report.ts`, contract `libs/contracts/wake-device-report.json` |
| Tables | `push_delivery_daily`, `push_wake_daily` (`entities/push-wake-daily.entity.ts`), `push_token."lastPushSentAt"`, `"lastPushFetchedAt"` |
| Exit drain | `drain-on-sigterm.ts`, `work-owed-before-exit.ts` |

## How it works today

### What is stored

`push_delivery_daily`: one counter per (UTC `day`, `kind`, `platform`, `outcome`, `code`).

- `kind`: `message` (an MLS frame to an offline device), `social` (`sendPushToUser`), `ring`,
  `ring_end`, `welcome_request`, `mail_check` (counted, never stamping `lastPushSentAt`),
  `wake_fetch`, `wake_device`.
- `outcome` for a send: `attempted`, `accepted`, `failed` (under `code`: the FCM `messaging/*` code,
  `none` when the throw carried none, `apns-voip/gone` or `apns-voip/refused`), `pruned` (the failure
  proved the token gone and it was removed, counted on top of its `failed`). Per row group
  `attempted = accepted + failed`. Nothing asked of a provider (no token, muted category, a wake
  whose envelope could not be stored) counts nothing.
- A wake that was accepted is also counted `woken` under `message/visible`, `message/silent` or
  `envelope`.
- Every answer of `GET /mls/push/wake` counts under `wake_fetch`: `served`, `served_again`
  (envelopes only, from `servedCount`) or `gone`, with the registration's platform (`unknown` if none).
  A refused request (400, bad PushSecret, 429) counts nothing.

`push_token."lastPushSentAt"`: the last time a provider ACCEPTED a push for that registration.
`"lastPushFetchedAt"`: the last time the native handler fetched what a push pointed at
(`fetch-proto` or `wake`, a `gone` answer included). A full push whose ciphertext rode inline is
never fetched, so that date speaks for wakes and referenced frames. Both die with the registration
row and survive a re-registration (the upsert names its columns).

### What the device reports

The Android handler counts the VISIBLE wakes it received and sends them in the header
`X-Canari-Wake-Report` (for example `received=3,held=1`) on its next `GET /mls/push/wake`. The server
adds them under kind `wake_device`, code `message/visible`:

| outcome | meaning |
| --- | --- |
| `received` | a visible wake reached its handler |
| `foreground` | the app was in front: nothing fetched on purpose |
| `held` | the fetch got no answer: held for a replay |
| `failed` | a failure a network cannot change: not held |
| `recovered` | a held wake's replay was answered and settled |

Counts only, one request carries each count once (claimed into an in-flight slot; restored on a
non-200), each token capped at 1000 (`MAX_COUNT`), the header at 200 characters; a malformed pair is
dropped and counted (`[PUSH_WAKE] ... unreadable pair(s)`). A response lost after the server counted
resends: a small over-count, accepted. A silent wake is not reported. The day is the day the report
arrives.

`push_wake_daily` repeats the `woken` sends and `wake_fetch` answers with `app_version`
(major.minor of `key_package."deviceAppVersion"`, `unknown`) and `notification_state`
(`key_package."notificationState"`, `unknown`). It is a separate table so a release without it still
upserts `push_delivery_daily` during a deploy or rollback. Both sides resolve the two dimensions the
same way, at flush, by one `LEFT JOIN` on the device's `key_package`, so `woken` and
`served`/`gone` of a device share keys. A failed write logs a WARN naming it.

### How a write happens

Each send path fills a `PushDeliveryTally` in memory (no I/O). When the batch settles, one hook
hands it to `PUSH_DELIVERY_RECORDER` from a `finally`, so a token prune that throws still records
the batch (as `failed`, never `pruned`). The recorder writes one thing at a time per process and
folds everything handed over meanwhile into the next write: at most one counter upsert per kind, one
UPDATE for `lastPushSentAt`, one for `lastPushFetchedAt`, on one pool connection. Fetch routes hand
over the device and answer at once.

Failures: a failed write logs `[PUSH_RECORD] ... NOT recorded|stamped` at WARN naming what was lost
and never fails a send or fetch; a throw out of the writer is an ERROR (`the writer failed - DROPPED`).
No timer, no retry: the next write starts when the previous ends.

At SIGTERM `drainOnSigterm` finishes the join-ask work, waits for tracked fan-out batches
(`trackBatch`; logs `[PUSH_RECORD] exit - N send batch(es) still waiting`), then
`PUSH_DELIVERY_RECORDER.drainForExit()`, which first logs synchronously what is not yet written
(`[PUSH_RECORD] exit - not yet written: ...`) and then waits for the writer. A process killed with no
SIGTERM loses what was pending, unlogged; a write that never settles stalls the writer (no timer
bounds it, the sends are unaffected).

### Queries

All read-only; the account id is the core-service user id. Member X per device:

```sql
SELECT "deviceId", platform, "createdAt" AS registered,
       "lastPushSentAt" AS last_sent, "lastPushFetchedAt" AS last_fetched, "wakeVersion"
  FROM push_token WHERE "userId" = :'user_id'
 ORDER BY "lastPushSentAt" DESC NULLS LAST;
```

No row: the device holds no registration (see `[PUSH_MISSING]`). `last_sent` recent and
`last_fetched` older on a wake-capable device: the provider took the push and the handler did not
fetch it (phone, OS or provider, not this server).

Per path and platform, last seven days:

```sql
SELECT "day", kind, platform,
       sum(count) FILTER (WHERE outcome = 'attempted') AS attempted,
       sum(count) FILTER (WHERE outcome = 'accepted')  AS accepted,
       sum(count) FILTER (WHERE outcome = 'failed')    AS failed,
       sum(count) FILTER (WHERE outcome = 'pruned')    AS pruned,
       string_agg(code || '=' || count, ' ' ORDER BY count DESC)
         FILTER (WHERE outcome = 'failed')             AS failures_by_code
  FROM push_delivery_daily
 WHERE "day" > (now() AT TIME ZONE 'UTC')::date - 7
 GROUP BY "day", kind, platform ORDER BY "day" DESC, kind, platform;
```

Unfetched wakes (`woken` minus answered), by platform, version band and state, visible wakes. **Read each platform on its own** (iOS declares version 2 since WP-W5): an iPhone with notifications denied still registers version 2 and is woken but never fetches, so an iOS row's unfetched share is never summed into the Android gate:

```sql
SELECT platform, app_version, notification_state,
       SUM(count) FILTER (WHERE outcome = 'woken') AS woken,
       SUM(count) FILTER (WHERE outcome IN ('served', 'gone')) AS answered
  FROM push_wake_daily
 WHERE platform IN ('android', 'ios') AND code = 'message/visible'
   AND day >= (now() AT TIME ZONE 'UTC')::date - 6
 GROUP BY 1, 2, 3 ORDER BY platform, woken DESC;
```

Reading it: `woken - received(wake_device)` bounds a push the provider never delivered together with a
push the OS never ran the handler for; `foreground` is not a defect and is subtracted from
`unfetched`; `held - recovered` is still unresolved; `failed` is accused at ERROR on the device. A
fetch can land on the UTC day after its send, so read a week's sum, not a day. A band under about 30
wakes is noise. A device reports its version and state at `register-device`, so an updated device
reads its older band until it registers again.

## Rules in force

- The counters hold no account, device or content, because they must be safe to keep and read in a
  public-repository setting; a measurement written into the repo names roles and counts, never people
  ([durable-rules](../durable-rules.md)).
- A recording failure never fails a send or a fetch, because the push is the product and the count is
  evidence.
- Every push-token row set locked at once is locked in `("userId", "deviceId")` order (counter rows in
  `(platform, outcome, code)` order, stamps with `FOR NO KEY UPDATE`), because two replicas writing the
  same rows must not deadlock; that includes `deleteAccountPushTokens`, `storeEnvelopes` and
  `deleteStalePushTokens`.
- `GREATEST` keeps a date from going back, and the day and dates come from the database clock (UTC),
  because replicas may disagree on time.
- `push_wake_daily` is separate from `push_delivery_daily`, because a rollback must not break the
  older table.
- The recorder is bounded per process (one write at a time), because un-awaited upserts on the same
  few hot rows each held a pool connection waiting on the row lock.

## How to verify

`utils/push-delivery-records.spec.ts`, `utils/wake-device-report.spec.ts`,
`services/messaging.push-delivery-records.spec.ts`, `services/calls.service.spec.ts`,
`controllers/push.controller.wake.spec.ts`, `migrations/054_push_delivery_records.integration.spec.ts`,
`migrations/065_push_wake_daily.integration.spec.ts`; client side `WakeReportTest`. Logs:
`[PUSH_RECORD]`, `[PUSH_WAKE]`.

## See also

[chat-delivery](chat-delivery.md), [transport](chat-delivery-push-transport.md),
[registration](chat-delivery-push-registration.md),
[content-free-push](../protocols/content-free-push.md),
[mobile](../frontend/mobile.md).
