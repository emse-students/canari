# chat-delivery: one live 1:1, "Mes notes", log rates and expected log lines

## Purpose

Three server-side facts about conversations in `chat-delivery-service`: a person has at most one live 1:1
per creator and peer, an account's own notes are a special single-member MLS group, and a handful of
recurring log lines are deliberately reported as rates or once per episode. It is not the group lifecycle
or roster model (see [chat-delivery](chat-delivery.md)).

## Where it lives

| What | Path |
| --- | --- |
| Group creation, delete, 409s | `apps/chat-delivery-service/src/controllers/groups.controller.ts` |
| Pair lock and one-live check | `src/utils/direct-pair.ts` |
| Self conversation helpers | `src/utils/self-conversation.ts` |
| Refusal codes | `src/utils/refusal-codes.ts` |
| Self kind, capability | migration `056_dm_groups_self_kind.sql` (`dm_groups.kind`, `key_package.selfConversationVersion`) |
| Report ledger | `src/utils/report-accusations.ts` (`report_accusations`) |
| Log cutting and repeat counting | `src/utils/log-repeat.ts` |
| Client | `frontend/src/lib/utils/chat/groupCreation.ts`, `mls-client/mlsDeliveryApi.ts`, `services/BaseMlsService.ts` |

## How it works today

### One live 1:1 per creator and peer

- The 1:1's `name` is the caller's own `creator::peer` key. `POST mls/groups` for such a group runs
  `insertDirectGroupOnce` under `pg_advisory_xact_lock` keyed by the UNORDERED, lower-cased pair, looks for
  a live 1:1 that the caller CREATED and in which the caller holds a seat, and answers
  `409 DIRECT_CONVERSATION_EXISTS` with its `groupId` instead of writing.
- Client: `startNewConversation` is single-flight per (account, peer): a second start joins the first's
  promise and the entry leaves the map when it settles (no timer). On a 409 the client types it
  (`DirectConversationExistsError`) and re-runs the server-group lookup once, which finds and opens the group.
- If the lookup does not find the named group it is an unseated orphan (the app died between
  `createRemoteGroup` and `registerMember`): the client calls `DELETE mls/groups/:id?only=unseated`, which the
  server honours only through the creator's unseated shortcut (`isCreatorsUnseatedGroup`) and refuses with
  403 `NOT_A_MEMBER` for any group in which a seat exists, then creates once more. A refusal there is final; a
  409 after the repair is a refusal too.
- Scope: the caller's own groups. A peer-created group is not handed back, so a cross-creator race stays a
  client lookup matter; two creations racing before the first is seated are caught on one device by the
  single-flight, not by the server.
- MLS hand-off: `holdForHandOff` takes the MLS mutex and closes the catch-up gate. `createGroup` and
  `createRemoteGroup` park behind it (the latter BEFORE the server row is written); `registerMember` does
  not (it touches no MLS state).

### Mes notes (the self conversation)

An ordinary MLS group whose members are the devices of ONE account, carrying the same encrypted content types.

- `dm_groups.kind` is `'conversation'` or `'self'`. A CHECK pins a self row to `isGroup = false` and no
  workspace or channel. The unique partial index `idx_dm_groups_one_live_self_per_account ON ("createdBy")
  WHERE kind = 'self' AND "deletedAt" IS NULL` makes one live self conversation per account a database
  fact; the `Group` entity declares both under the same names.
- Creation: `POST /groups` with `kind: 'self'` inserts with `ON CONFLICT DO NOTHING RETURNING id`. No row
  back means `409 SELF_CONVERSATION_EXISTS` carrying the live `groupId` and `otherHolders` (the account's other
  devices with an `active` seat and a key package, `countOtherSelfHolders`). The client opens it if it holds it,
  waits for the Welcome if another holder exists, else asks again with `replaceUnheld: true`: the server then
  ends that group (`tombstoneGroupsIf`, the no-holder fact re-read under the group's seat lock) and writes a
  new one. Two requests at most.
- Refusals, each typed: `enrolAdmittedPeople` refuses any candidate of a self group (`admit_refused`); calls
  answer `403 SELF_CONVERSATION` (`CallsService.assertMembership`); a report naming the reporter's own account
  is `400 REPORT_SELF` (social-service).
- Push: an own-device frame draws nothing (`recipientId === senderId`).
- Erasure: a roster of one with `isGroup = false` is tombstoned like a 1:1; the index skips tombstones.
- Device capability, second one: `register-device` also states `composedTitlesVersion` (`key_package`, migration 243, 0 when absent), which only `sendPushToUser` reads, to send a device that composes channel titles itself no names ([E2c](../protocols/sealed-names-slice-e2-cd.md)).
- Device capability: each `register-device` states `selfConversationVersion` (stored on `key_package`, 0 when
  absent). `selfConversationUnawareDevices` keeps a device below the current version out of every door: no
  pending seat, no admit, no inline Welcome or external join in a commit (`403
  SELF_CONVERSATION_DEVICE_UNAWARE`), no stored Welcome, no relayed welcome request. The creating device must
  state it too.
- `DELETE mls/groups/:id` of a self group needs `?kind=self` (`403 SELF_CONVERSATION_KIND_UNSTATED`), asked only
  AFTER the caller is known allowed to end the group, so a stranger meets the plain `NOT_A_MEMBER`.
  The shim for older builds is in [legacy-compatibility](../legacy-compatibility.md).

### Log lines reported as rates or once

- `[DEVICE_MEMBERSHIPS]` prints when a device's answer changes (`invitations.controller.ts`);
  `[PUSH_SEND] No push token` prints once per device then at its 10th, 100th, 1000th send
  (`RepeatCounter` in `log-repeat.ts`). Ids are cut to 8 (user, `cutUserId`) and 12 (device, `cutDeviceId`, so
  the `web-`/`ios-` prefix survives). How many devices cannot be pushed is a population question, answered by
  `tools/cross-client-harness/devices.mjs --unpushable`, never by counting the line.
- `[CRON] reportQueueDepth`: one WARN when a device crosses the deep-queue threshold, one LOG when it leaves,
  through the `report_accusations` ledger (kind `deep_queue`); the WARN carries `oldest` and `lastKeyPackage`.
- `[PUSH_SECRET] rejected ... reason=no_stored_secret`: `session=ended` (the session end deleted the push row)
  is ONE INFO per device and episode (ledger kind `push_secret_refused`, released by the device's next
  `/register`); `session=live` or `unread` stays a WARN per call and carries `build=`
  (`readMissingRowEvidence`, `guards/push-secret.guard.ts`).
- FCM `registration-token-not-registered`: one INFO with the code, and the token row is deleted at every send
  site; any other FCM failure is a WARN.
- `[PUSH_PERMISSION_OFF]`: a per-build LOG line (`push-coverage.ts`); the total is in the daily `[PUSH_COVERAGE]`.
- `reclaimExpiredKeyPackages`: a device holding an expired last-resort package is named once through ledger
  kind `expired_last_resort`, released with one LOG when it republishes.

## Rules in force

- One live seated 1:1 per (creator, peer), decided by a pair-keyed advisory lock, because "look then create"
  with an `await` between was raced by five entry points.
- The unseated predicate is seat-based and the repair is refused for any group with a seat, because counting
  an unseated row would lock a person out of that peer for good.
- The pair key is parsed, matched and locked lower-cased, because `Alice::Bob` and `alice::bob` are one pair.
- A group the caller is seated in is a group the client lookup finds (`GET mls/users/:userId/groups` is
  seat-based), because a 409 must always name a group the client can open.
- One live self conversation per account is a unique index, not a read-then-write, because creation must be
  idempotent under concurrency.
- No other person is ever admitted to a self group, and it cannot be called, because it is private to one
  account.
- A device that does not state `selfConversationVersion` is kept out of a self group at every door, because an
  older build would render it as an ordinary group and offer rename, invite and delete (a delete would end the
  notes on every device).
- A repeat of one fact is stated once (ledger, `RepeatCounter`), because a line the reader learns to skip hides
  the next defect; expected refusals are INFO and unexplained ones stay WARN.
- A person switching push notifications off is not a defect: the breakdown is a LOG line, because it is their
  right (charter principle 3).
- Ids in log lines are cut, because a full 64-character user id names a person.

## How to verify

- `direct-pair.spec.ts`, `groups.controller.authz.spec.ts`, `groups.controller.get-group.spec.ts`,
  `056_dm_groups_self_kind.integration.spec.ts`, `group.entity.spec.ts`, `admission.integration.spec.ts`,
  `calls.service.spec.ts`, `log-repeat.spec.ts`, `report-accusations.spec.ts`, `push-coverage.spec.ts`
  (in `apps/chat-delivery-service/src`).
- Frontend: `groupCreation.singleFlight.test.ts`, `BaseMlsService.handOff.test.ts`,
  `mlsDeliveryApi.selfKind.test.ts`.
- Logs: `[CREATE_GROUP]` ("ANSWERED 409 direct"), `[CRON]`, `[PUSH_SECRET]`, `[PUSH_COVERAGE]`.

## See also

- [chat-delivery](chat-delivery.md) (index), [notification preferences](chat-delivery-notification-preferences.md)
- [mls-protocol](../protocols/mls-protocol.md), [legacy-compatibility](../legacy-compatibility.md)
- [principes](../../principes.md)
