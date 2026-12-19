# chat-delivery-service: devices, registration, revocation and the stale-device GC

## Purpose

How a device enters (registration and its cap), how it leaves (owner revocation, retirement, the
90-day GC) and how the leftovers are counted. It does not cover key package pools, Welcomes or push
tokens (see the [index](chat-delivery.md)).

## Where it lives

| What | Where |
| --- | --- |
| Routes `POST mls/register-device`, `POST mls/register-device/prekeys`, `PATCH mls/devices/:userId/:deviceId/metadata`, `GET mls/devices/:userId`, `GET mls/devices/:userId/:deviceId/revoked`, `DELETE mls/devices/:userId/:deviceId[?reason=retired]` | `apps/chat-delivery-service/src/controllers/devices.controller.ts` |
| Visitor end (a passing computer's session ended) `DELETE internal/mls/devices/users/:userId/:deviceId/visitor-end` | `controllers/internal.controller.ts`, [visitor-sign-in](../visitor-sign-in.md) |
| The one sequence that ends a device | `src/utils/device-ban.ts` (`banAndPurgeDevice`), `MessagingService.purgeDeviceFootprintRows` / `purgeDeviceRows` / `dropOwedRoutes` / `notifyDeviceRevoked` |
| Ban rows and their bound | `src/utils/revocation.ts` (`activeRevocationWhere`, `revocationReasonOf`, `upsertRevocation`, `revokedDeviceRefusal`), entity `revoked_device` (column `reason`, migration `040`) |
| Registration write and locks | `src/utils/device-key-package.ts` (`upsertDeviceKeyPackage`, `takeEnrolmentLock`) |
| Constants | `src/retention.constants.ts` (`RETENTION_WINDOW_MS`, `MAX_DEVICES_PER_USER`, `DEVICE_ENROLMENT_GRACE_MS`, `DEVICE_REVOCATION_TTL_MS`) |
| GC | `AppController.detectStaleDevices`, `cleanupStaleDevices`, `cleanupExpiredRevocations` |
| Orphan device report | `src/utils/orphan-devices.ts`, `AppController.reportOrphanDevices` |
| Session end on owner revoke | `src/internal/device-sessions.ts` (`endDeviceSessions`, calls core-service) |
| Tables | `key_package`, `one_time_key_package`, `dm_device_group_memberships`, `push_token`, `revoked_device`, `dm_revoked_device_groups`, `device_routes_owed` |

## How it works today

### Registration

`POST mls/register-device` runs in one transaction under the account's enrolment lock
(`takeEnrolmentLock`, a transaction-scoped advisory lock shared with the PIN reset). In order:

1. Refuse a banned id (`refuseRevokedDevice`, also used by the prekey upload).
2. Refuse when the account already holds `MAX_DEVICES_PER_USER` (15) live devices
   (`400 DEVICE_LIMIT_REACHED`, warn `REFUSED device cap`). The device being registered is excluded
   from its own count.
3. Refuse an id held by another account (`409 device_id_taken`).
4. Record the signature key history (`ON CONFLICT DO NOTHING`), then `upsertDeviceKeyPackage`: one
   `INSERT ... ON CONFLICT ("userId","deviceId") DO UPDATE`. `keyPackage` and `notAfter` are always
   overwritten (`notAfter` even with null); `deviceName`, `deviceOs`, `deviceAppVersion` only when
   the call carries them; `createdAt` is reset to now (it is the enrolment date); `id` is kept.
   `isNew` comes from `RETURNING (xmax = 0)`.

`countLiveDevices` counts distinct devices of the account that have an active
`dm_device_group_memberships` row, or a `push_token` row, or a `key_package` newer than
`DEVICE_ENROLMENT_GRACE_MS` (7 days). The two halves bound different resources (tree leaves versus
rows) and are not merged. `updatedAt` is not consulted.

The client sends one key package round at a time (`generateKeyPackage` hands out the round in flight;
`republishKeyMaterial` and the connection sync ask for a fresh round queued behind it), in
`frontend/src/lib/services/BaseMlsService.ts` and `mlsDeliveryApi.ts`.

### Leaving: three ways

1. **The 90-day GC.** `detectStaleDevices` (hourly) takes every `active` membership whose device has
   no key package newer than `RETENTION_WINDOW_MS` (liveness is `KeyPackage.createdAt`, refreshed on
   each reconnect) and demotes it to `pending` through `deactivateDeviceMembership` (tag
   `CRON_STALE_DEVICE`, `removedFromTreeAt: null`). The same pass drains owed seat evictions.
   `cleanupStaleDevices` (hourly) purges the full footprint of devices whose key package is older
   than the window and that hold no active membership, and also of devices with memberships but no
   key package at all; then `retireOwedRoutes` walks the `device_routes_owed` rows. Until the window
   elapses a churned id keeps receiving fan-out: that is the designed offline window.
2. **Owner revocation** (`DELETE mls/devices/:userId/:deviceId`, no reason).
3. **Retirement** (`?reason=retired`): the install abandons its own id; the visitor-end route does the
   same with reason `retired`.

### Revocation

`banAndPurgeDevice` is the one sequence, shared by the owner delete and visitor end, in this order:

1. Purge the per-device rows in one transaction (memberships, key packages, one-time packages,
   queued rows), recording the key groups the device held in `dm_revoked_device_groups` (so members'
   clients can still name its leaf to remove it) and writing its `device_routes_owed` row.
2. Write the ban: `upsertRevocation`, one `INSERT ... ON CONFLICT DO UPDATE` whose `CASE` never
   downgrades an active owner ban to `retired`.
3. Drop the Redis routes (`dropOwedRoutes`); failure is logged and leaves the owed row for the hourly
   GC walk, it never throws.
4. Publish a `device_revoked` control frame to the device (`notifyDeviceRevoked`, best effort).

The route then, for an `owner` ban, asks core-service to end every session bound to that device except
the caller's (`endDeviceSessions`); any failure is `DeviceSessionsNotEndedError`, answered `503` and
logged at error. A reason other than absent or `retired` is `400`. An owner delete must come from a
named session (`X-Session-Id`; else `400 SESSION_UNNAMED`) and is refused for the session's own
device (`409 OWN_DEVICE`; `503` when the binding cannot be read).

A banned id is refused at registration with `403`: `{ code: 'DEVICE_REVOKED', reason: 'retired' }`
(client enrols under a fresh id: `rotateDeviceIdentity`, once) or `{ code: 'DEVICE_REVOKED_BY_OWNER',
reason: 'owner' }` (client wipes and signs out). A ban row with a NULL reason reads as `owner`.

The client treats `device_revoked` as a hint: `onDeviceRevoked` calls
`GET mls/devices/:userId/:deviceId/revoked` over the authenticated channel and wipes
(`wipeDeviceToFactory`) only on a `true` answer; an unreachable server never erases a device.

### The ban window

The ban lapses after `DEVICE_REVOCATION_TTL_MS` (10 years). The bound is applied at the question
(`activeRevocationWhere`, used at every site that asks "is this device banned"), not by the purge:
`cleanupExpiredRevocations` (daily) only reclaims space. The write-side lookup in `deleteDevice` is
not filtered by the window, and a re-revocation refreshes `revokedAt`.

### Orphan devices (counted, never reaped)

An orphan holds queued rows, no `auth_sessions` row, no `push_token`, no active ban, and showed no
life (key package, one-time package, commit, sent frame) in `ORPHAN_LIFE_WINDOW_MS` (7 days). The
90-day GC does not reach one that connected inside its window. `reportOrphanDevices` (daily and at
boot, read-only) prints
`[ORPHAN_DEVICES] devices= rows= insideGcWindow= web= ownerLiveElsewhere=`. `web` counts `web-` ids and
`ownerLiveElsewhere` those whose account published a key package from another device; neither selects
anything. The cleanup is a hand procedure (revoke each device, using `ORPHAN_DEVICE_LIST_SQL` and
`ORPHAN_DEVICE_RECHECK_SQL`, the same predicate as the count) described in
[prod-queue-and-epoch-audit-2026-10-12](../infrastructure/prod-queue-and-epoch-audit-2026-10-12.md#the-procedure-re-runnable).

## Rules in force

- The device cap counts live devices (membership, push token, or enrolment inside 7 days), because
  leaves multiply fan-out and enrolment attempts do not.
- Registration is one upsert statement, because a read-then-insert raced itself under a double POST
  and answered 500.
- The cross-account `device_id_taken` and the cap are reads before the write; closing their races
  would need a lock or unique index on `deviceId` alone (only a forged registration reaches the first).
- A device whose purge removes its footprint also records the key groups it held, because members must
  still be able to name and remove its leaf.
- An owner's ban is never downgraded to `retired`, and the merge is one statement, because a disowned
  device could otherwise delete itself as "retired" and enrol again.
- The owner's refusal is a distinct code, not a field of `DEVICE_REVOKED`, because an older client
  would read an unknown 403 and not re-enrol.
- The ban bound is applied at every lookup, never by the purge, because a purge that fails to run
  would keep banning devices the bound promised to release.
- A `device_revoked` frame is never an authority: the client confirms with the server first, because a
  wipe is destructive and a transport failure is not an answer.
- A queue that keeps refilling is closed by revoking the device, never by deleting rows, because the
  device stays a valid fan-out target.
- Anything that must stop a device receiving immediately acts on the Redis routing set and the seat
  rows directly, never waits for the GC, because a churned id keeps fan-out until the 90-day window.
- Orphan devices are counted, not reaped, because no durable server fact proves such a device is closed
  rather than returning (principle 2, [charter](../../principes.md)); the report has no threshold.
- Every ban sequence logs and an unready step is owed durably (`device_routes_owed`), never swallowed.

## How to verify

- `cd apps/chat-delivery-service && node --run test -- devices.controller device-key-package orphan`
  (`devices.controller.live-cap.spec.ts`, `devices.controller.revocation-reason.spec.ts`,
  `devices.controller.refusal-reason.spec.ts`, `device-key-package.integration.spec.ts` against
  PostgreSQL, `app.controller.cleanup-stale-devices.spec.ts`).
- Logs: `[REGISTER_DEVICE] REFUSED device cap`, `[DELETE_DEVICE] ... reason=`, `[DEVICE_REVOKED]
  signalled`, `[ORPHAN_DEVICES]`, `[CRON] Stale device reset`.

## See also

- [chat-delivery index](chat-delivery.md), [queue](chat-delivery-queue.md),
  [background jobs](chat-delivery-jobs.md)
- [mls-protocol: a revoked device's leaf](../protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation),
  [sessions](../sessions.md), [legacy-compatibility](../legacy-compatibility.md)
