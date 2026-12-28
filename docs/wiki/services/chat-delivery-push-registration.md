# chat-delivery push: routes and registration

Purpose: the push routes of `chat-delivery-service`, how a device registers (and states why it
cannot), and how the server knows which phones hold no usable push. It is not the payload shape
([transport](chat-delivery-push-transport.md)), the counters
([delivery records](chat-delivery-push-delivery-records.md)) or the native notification code
([client](chat-delivery-push-client.md)).

## Where it lives

| What | Where |
| --- | --- |
| Push routes | `apps/chat-delivery-service/src/controllers/push.controller.ts` |
| Registration at unlock, metadata patch | `controllers/devices.controller.ts` (`register-device`, `mls/devices/:userId/:deviceId/metadata`) |
| Outcome, notification state, coverage report | `utils/push-coverage.ts` |
| Rows | `push_token` (`entities/push-token.entity.ts`), `key_package."pushOutcome"`, `"notificationState"`, `"notificationChannels"` |
| Client | `PushNotificationService`, `reconcilePushRegistration` (called from `TauriMlsService.publishKeyPackage`), `notificationReport.ts`, `commands/notification_delivery_state.rs` under `frontend/` |

## How it works today

### Routes

Two authentications: a user JWT behind nginx (`HeaderAuthGuard`, `UserThrottlerGuard`, 10 per minute
per user), and the per-device PushSecret (`Authorization: PushSecret ...`, `PushSecretGuard` then
`PushSecretThrottlerGuard`) for a killed app that has no session.

| Method | Path | Auth | Role |
| --- | --- | --- | --- |
| POST | `/api/mls/push/register` | JWT | Upsert the device's `push_token` row, answer `{status, pushSecret, mailCheck}` |
| POST | `/api/mls/push/unavailable` | JWT | A device that cannot get a token says so; stores nothing |
| POST | `/api/mls/push/mail-check` | JWT | `{deviceId, subscribed}` on the caller's own iOS row; non-boolean is 400 `MAIL_CHECK_UNREADABLE`, no such row 404 `MAIL_CHECK_NOT_REGISTERED` ([mail-client-transport](../mail-client-transport.md)) |
| POST | `/api/mls/push/refresh-token` | PushSecret | New FCM token and/or PushKit `voipToken` (each optional, one required) |
| GET | `/api/mls/push/wake` | PushSecret, 600/min | What a content-free wake left ([transport](chat-delivery-push-transport.md#the-wake)) |
| GET | `/api/mls/push/fetch-proto` | PushSecret | Ciphertext that did not fit inline |
| GET | `/api/mls/push/avatar/:targetUserId` | PushSecret | Avatar URL for a banner |
| GET | `/api/mls/push/media/:mediaId` | PushSecret | Proxy of an encrypted media blob, 2 MB cap (413 above) |
| POST | `/api/mls/push/channel-read` | PushSecret | A shut phone's "mark as read" on a salon, forwarded to social-service's internal read route; 403 not allowed, 502 refused, 503 unreachable or `INTERNAL_SECRET` unset |
| POST | `/api/mls/push/blind-banner` | PushSecret | A shut phone reports a banner drawn without text; logged, stored nowhere |
| POST | `/api/mls/push/membership-active`, `acquire-add-lock`, `release-add-lock`, `key-package`, `commits`, `send-welcome-and-commit`, `key-group-base`, `key-group-join`, `send` | PushSecret | The background join and send routes, see [chat-delivery](chat-delivery.md) |

The notification categories and per-conversation levels (`/api/mls/notification-preferences`) are
described in [chat-delivery](chat-delivery.md).

### Registering a token

`POST /api/mls/push/register` body: `token` (required, trimmed to 500), `deviceId`, `platform`
(`ios`, anything else is `android`), `voipToken` (iOS only: a token, `null` clears it, absent leaves
it), `locale` (first 5 characters), `wakeVersion` (0, 1 MLS frames, 2 envelopes) or the legacy
`wake: true` (= 1), `groupCallVersion`.

- The row is bound to the session: `X-Session-Id` is the `sid` claim set by nginx. A request with no
  session is refused 400 `SESSION_UNNAMED`. Ending that session deletes this row only.
- `wakeVersion` and `groupCallVersion` are written on every registration, 0 when absent or unreadable
  (WARN `[PUSH_REGISTER] ... unreadable`). The legacy `wakeCapable` boolean is no longer written (WP-W3c step 2); its column is dropped by held migration 245 (rollback floor `v1.12.4`).
- `locale` and `voipToken` are written only when stated, so an older client never erases them.
- A fresh random secret is generated, its SHA-256 stored, the raw value returned once.
- In the same transaction `claimDestination` deletes every other row naming the same token or
  `voipToken` (another account's row, or this account's row under another `deviceId`), then the
  push route's side effects run (`afterEviction`).
- The device's `push_envelope` rows are deleted (the app is open) and the refusal ledger entry for
  `pushSecretRefused` is released; each failure there is logged and never fails the registration.
- `mailCheck` in the answer is what the row holds after the upsert.

`refresh-token` updates the token or `voipToken` of the caller's row under the same one-destination rule.

### A device with no token

`POST /api/mls/push/unavailable` `{deviceId, platform, reason}` logs
`[PUSH_UNAVAILABLE] user= device= platform= reason=` at WARN and answers `{recorded: true}`. Reason
is the client's classification (`no-token`, `rejected`), printed verbatim capped at 120 characters,
`unstated` when missing. The client reports once, after its retry ladder ends without a token.
`POST /mls/push/blind-banner` is the same shape: `[PUSH_BLIND] ... missing= held= refused=` at WARN,
with `missing` and `refused` allowlisted (unknown prints `invalid`).

### The server's row decides whether a registration is owed

`POST /api/mls/register-device` (every unlock and key-package renewal) answers
`{status, push: {registered}}`: whether a `push_token` row exists for `(userId, deviceId)`. On
`false` the client drops its skip key and registers again (`reconcilePushRegistration`); `null`
(older server, failed lookup logged at error) changes nothing. Not re-driven: a registration in
progress, `refused` (server 4xx), `no-token` (each process start asks the OS again).

The same call carries what the phone says about itself:

- `pushOutcome`, the last final outcome of its registration, allowlisted by `parsePushOutcome`:
  `registered`, `no-token`, `rejected`, `secret-not-stored`, `refused`, `unauthorized`, `deferred`,
  `no-user`, `started`, `in-progress`, `none`, `unreadable`. `unauthorized:<reason>` (reasons
  `session-expired`, `device-revoked`, `signing-out`, `identity-split`, `renewed-refused`, `other`)
  and `in-progress:<stage>` / `started:<stage>` (stages `permission`, `os-token`, `session-token`,
  `sending`) are qualified. Missing is `unstated`, anything else `invalid`. Stored on
  `key_package."pushOutcome"` (NULL when unstated).
- `notificationState` `{permission, enabled, alerts?, channels?}`, reduced by
  `parseNotificationState` to one of `on`, `off`, `not-asked`, `channel-off`, `alerts-off`,
  `unknown` (absent: an old client), `invalid` (out of allowlist: stored NULL, WARN
  `NOTIFICATION_STATE_INVALID`), plus the Android channel importances in `"notificationChannels"`.

When no row exists, `pushPresenceLine` prints `[PUSH_MISSING] user device os build last=<outcome>`:
at log for `none`, `in-progress`, `no-token`, at WARN otherwise (`registered` accuses a server-side
deletion, any other outcome the client's attempt). Only installed-app devices (id prefix `tauri-`,
`INSTALLED_APP_DEVICE_PREFIX`) are judged: a phone browser reports an `android` or `ios` OS and
never holds a push row.

### The daily coverage report

`reportPushCoverage` (daily and in the initial sweep) runs `PUSH_COVERAGE_SQL` over installed-app
key packages created in the last 24 h and more than 10 minutes ago (`PUSH_REGISTRATION_GRACE_MS`),
not revoked, with a live session of their own account:

- one `[PUSH_COVERAGE]` line for the fleet; one WARN per `(os, build)` with devices holding no row,
  carrying `last:`, the tally of their stated outcomes;
- `noOsToken` devices (stated `no-token`) counted apart, never a WARN;
- `permissionOff`: devices holding a row whose state is `off`, `not-asked`, `channel-off` or
  `alerts-off`, as `[PUSH_PERMISSION_OFF]` (the server delivers, the phone stays silent);
- members reachable only through a mobile browser: one information line, no install prompt;
- ids of neither prefix (`tauri-`, `web-`): a WARN, since the count no longer measures them.

### What the phone reads from the OS

The page reads one typed command, `notification_delivery_state` (read-only, no prompt), which returns
a snapshot the native side writes (`notification_delivery_state.json`) at every launch and return to
the foreground. Android fields: `notificationsEnabled`, `postNotificationsGranted`,
`shouldShowRationale`, `channels {messages, posts}`, `isIgnoringBatteryOptimizations`,
`manufacturer`. iOS fields: `authorization`, `alert`, `sound`, `badge`, `timeSensitive`. The
manufacturer and battery fields stay on the device. After the snapshot is written the native side
dispatches `canari:notification-state`; the page re-reads and, when the report changed, `PATCH`es
`mls/devices/:userId/:deviceId/metadata` with `notificationState` (owner-bound; unreadable is 400).
A cold start finding no snapshot is expected and logged at info.

### The avatar line

`GET /push/avatar/:targetUserId` writes one `[PUSH_AVATAR] outcome= status= ms= device= target=`
line (target is the first 8 characters). Outcomes: `served`, `absent` (info); `unavailable`,
`unreachable`, `rejected` (WARN). Core's `GET /users/:id/avatar` writes the matching `[AVATAR]` line,
with `disabled` as a core-only warn outcome ([core-service](core-service.md)). Find failures with
`grep -E "PUSH_AVATAR|\[AVATAR\]" | grep -v -E "outcome=(served|absent) "`.

## Rules in force

- A push registration must name a session (`SESSION_UNNAMED`), because the row is deleted with the
  session that wrote it and a nameless row would never be cleaned.
- A token names one install, so registering or refreshing it removes every other row naming it,
  because an account that signed out offline on a shared phone would otherwise ring on the next
  account's screen.
- `/unavailable` and `/blind-banner` store nothing, because `push_token` already owns the state of a
  push chain and a second table would go stale the moment the device recovers.
- The server never rewrites a client's `reason`, `pushOutcome` qualifier or `missing` term into a
  known value: an unknown one is printed verbatim or as `invalid`, because normalising would delete
  the only evidence that a client learnt something the server was not taught.
- A device reports "no token" once, after its ladder ends; an `unauthorized` ladder sends no report,
  because the same bearer would be refused again.
- A client sees the server's answer on `register-device` (`push.registered`) and re-registers from
  it, never from a clock or from its own copy of a server fact.
- A final registration outcome is never overwritten by a ladder that starts, because the report would
  otherwise state an unknown for a known state at every short session.
- A sign-out supersedes the ladder of the account that left (session generation in
  `endPushRegistration`): it records nothing and sends nothing, because it would write account A's
  outcome into account B's state.
- An old client states no `notificationState`: NULL, unknown, never granted.
- Coverage counts installed-app devices only and treats an unrecognised id prefix as a WARN, because
  a mobile browser can never hold a token and an unknown prefix means the measure is blind.
- A shut phone's reads and writes use the PushSecret and are throttled per user once it is proven,
  because there is no session to rate-limit and a leaked secret must stay bounded.

## How to verify

- Server: `push.controller.register-session.spec.ts`, `push.controller.unavailable.spec.ts`,
  `push.controller.avatar.spec.ts`, `push.controller.blind-banner.spec.ts`,
  `push.controller.channel-read.spec.ts`, `push.controller.mail-check.spec.ts`,
  `devices.controller.push-presence.spec.ts`, `utils/push-coverage.spec.ts`,
  `utils/push-coverage.integration.spec.ts` (the SQL against PostgreSQL).
- Client: `PushNotificationService.reconcile.test.ts`, `PushNotificationService.refusal.test.ts`,
  `PushNotificationService.unavailable.test.ts`, `deviceIdPrefix.test.ts`.
- In production: the `[PUSH_COVERAGE]` WARN lines read zero for the current build.

## See also

- [chat-delivery](chat-delivery.md) (index), [transport](chat-delivery-push-transport.md),
  [delivery records](chat-delivery-push-delivery-records.md), [client](chat-delivery-push-client.md)
- [content-free-push](../protocols/content-free-push.md)
