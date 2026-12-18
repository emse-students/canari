# chat-delivery push: transport and payload

Purpose: how a push leaves `chat-delivery-service`: one FCM send per token carrying only the half the
platform reads, what the payload discloses, the size budget, the ring path, the wake fetch and how a
failure is classified. It is not registration ([registration](chat-delivery-push-registration.md)) or
the counters ([delivery records](chat-delivery-push-delivery-records.md)).

## Where it lives

| What | Where |
| --- | --- |
| Payload builders, size budget, sounds, fallback body | `apps/chat-delivery-service/src/services/push-payload.ts` |
| Sends: `sendFcmForQueued` (MLS frames), `sendPushToUser` (everything else), wake sends | `services/messaging.service.ts` |
| Internal entry for social-service | `controllers/internal.controller.ts` (`POST /api/internal/push/notify`) |
| Calls: ring, ring end, VoIP | `services/calls.service.ts`, `services/apns-voip.service.ts`, `services/call-ring-payload.ts`, `controllers/calls.controller.ts` (`calls/ring`, `calls/ring-end`) |
| Failure classification | `utils/fcm-errors.ts` |
| Wake routes | `controllers/push.controller.ts` (`GET mls/push/wake`, `fetch-proto`) |
| Envelopes | `utils/push-envelope.ts`, table `push_envelope` |

## How it works today

### One gateway, one half per platform

Everything goes through Firebase Cloud Messaging; the one exception is the iOS VoIP ring (below). For
each `push_token` row `MessagingService` issues one `getMessaging().send()` carrying only what that
token's platform reads:

- Android: the `data` map plus `android: {priority: 'high', ttl}` (24 h for a message frame, 1 h for a
  `welcome_request_pending` wake).
- iOS: the `apns` block alone, built by `buildApnsRequest` (MLS frames), `buildInternalApnsRequest`
  (everything social-service sends) or `buildWakeApnsRequest`.

FCM relays the `apns` block to APNs with the key held in the Firebase console. iOS registers its FCM
token, not a raw APNs token. The Firebase client files are injected by CI from secrets
(`GOOGLE_SERVICES_JSON`, `GOOGLE_SERVICE_INFO_PLIST`).

`POST /api/internal/push/notify` delegates to `sendPushToUser` and sends nothing itself, so every
non-MLS push carries an `apns` block (FCM turns a message with none into a data-only push that iOS
never shows).

### What decides which iOS process runs

- A visible push carries `mutable-content: 1`, priority 10, `alert` (title `senderName || groupName`,
  body the fallback sentence): the Notification Service Extension decrypts and rewrites it.
- A silent frame carries `content-available: 1`, `apns-push-type: background`, priority 5: the app
  handles it, the extension never runs. A silent type therefore needs no NSE branch.
- The alert's `sound` is a bundled trill (`IOS_NOTIFICATION_SOUND`, [sounds](../frontend/sounds.md)):
  "message" on an MLS alert (a `mentions`-level frame stays soundless; the extension sets "mention"
  after reading a mention). On an internal alert the trill matches the Android channel the same push
  lands on: salon message "mention" or "message" by the per-recipient `mentioned`, reaction
  "reaction", comment "comment", form "confirm", any other social kind none (key omitted).
  `channelPushFields.test.ts` pins both sides.
- A post's comments and reactions carry `collapseId` (`post_activity_<postId>`) and `quiet`:
  `buildInternalApnsRequest` sets the `apns-collapse-id` header (when at most 64 bytes) and the
  `thread-id` from it, and a quiet one gets `interruption-level: passive` and no sound.

### What the payload tells Google and Apple

The MLS ciphertext protects the content. In cleartext to FCM and APNs: `groupId`,
`queuedMessageId`, `senderId`, the `silent` / `isWelcome` / `isGroup` / `isKeyDistribution` flags and
`createdAt`. `senderName` and `groupName` (the only unbounded user text) travel only on a VISIBLE
frame: `buildPushDataFields` omits both keys (absent, not empty) on `silent: true`, because a silent
frame draws nothing. A visible frame keeps them, as the banner needs them before decryption and the
iPhone shows `senderName || groupName` when the extension cannot run.

### The size budget

FCM refuses a message over 4096 bytes and measures the whole message. Hence the single half per
platform. `inlineProtoBudget` builds the payload with an empty proto, measures both representations
(`measureDataFields`, `measureApnsPayload`, built with `LONGEST_FALLBACK_LOCALE`) and leaves
`FCM_DATA_LIMIT` minus the larger; `decideProtoCarriage` then inlines the ciphertext or has the device
fetch it (`GET mls/push/fetch-proto`). A ciphertext that does not fit is logged, not an error. A size
refusal logs `[PUSH_SIZE]` with both representations and the largest field.

### The one sentence the server composes

All wording is composed on the device (`contentKey`, `actorName`, `contentArg`) except
`APNS_FALLBACK_BODY`, the visible MLS alert body shown when the extension cannot run. It is chosen from
`push_token.locale` (set at registration from the app's own locale): `fr` "Nouveau message", `en`
"New message"; null or an unknown tag reads as the base locale `fr`. A registration is never refused
for its locale.

### Calls

The caller's client posts `POST /api/calls/ring` after sending the (silent) `CallMsg` invite; the
server checks membership and rings each member's tokens. The payload is ids only, never a name
(`type: call_ring, groupId, callId, callerId, hasVideo`).

- Android: a high-priority FCM data push.
- iOS with a `voipToken`: a direct APNs VoIP push (`ApnsVoipService`, the one non-FCM send): ES256
  provider JWT cached 40 min, HTTP/2, topic `<bundle>.voip` (`APNS_VOIP_TOPIC`), `apns-push-type: voip`,
  `apns-expiration` the ring's answer deadline. An APNs 410 clears the stored `voipToken`. Without the
  APNs key such a device is not rung and an ERROR is logged.
- iOS without a `voipToken` is not rung either (no FCM alert in its place).
- A group call is rung only to builds whose `groupCallVersion` supports it.

`POST /api/calls/ring-end` (`answered`, `cancelled`, `ended`) goes to every member including the
caller's own devices. Details of the ring on the phone: [calls](../frontend/modules/calls.md).

### The wake

A content-free wake carries only an id; the device fetches what the push meant.

- `GET /mls/push/wake?messageId=&silent=` (an MLS frame): `{status: 'frame', fields, presentation}` or
  `{status: 'gone'}`.
- `GET /mls/push/wake?envelopeId=` (a `sendPushToUser` push): `{status: 'push', fields, presentation}`
  or `gone`. Serving never deletes the envelope (`served again times=n`); another registration's id is
  logged `foreign` and answered `gone`.
- `presentation` is what iOS's `aps` would have said (title, body, thread, sound).
- Every fetch logs one `[PUSH_WAKE] served|gone` line and stamps `lastPushFetchedAt`.
- Which wake a device receives is its `wakeVersion` (0 full push, 1 MLS frames, 2 envelopes). A frame
  with `pushable` false (a TRANSPORT frame, 60 s rendezvous `DIGEST_TTL_MS`) wakes nobody.
- An envelope ends by proof, never a clock: its registration is deleted (foreign-key cascade), the
  device registers again (`sweepDeviceEnvelopes`), or the per-device cap `MAX_ENVELOPES_PER_DEVICE`
  (200) evicts it, served ones first ([content-free-push](../protocols/content-free-push.md)).

### Failure classification

`isTerminalPushTokenError` (`utils/fcm-errors.ts`, the one classifier, used by ring and message
pushes) reads the structured `code`: only `messaging/registration-token-not-registered` and
`messaging/invalid-registration-token` delete a `push_token` row. `describeFcmFailure` adds
`code=` to every failure line (`[ring]`, `[ring-end]`, `[PUSH_SEND]`, `[WELCOME_REQ]`,
`[SOCIAL_PUSH]`) and logs `messaging/authentication-error`, `mismatched-credential` and
`third-party-auth-error` at ERROR ("OUR credentials were refused"), never deleting a row.
`invalid-argument` keeps the row, because FCM returns it for a bad payload as well as a bad token.

## Rules in force

- A push carries only the half its platform reads, because FCM sizes the whole message and sending
  both doubled the ciphertext past 4096 bytes.
- The inline budget is computed from the built fields and the longest fallback language, never fixed
  ahead of them, because `senderName` and `groupName` are unbounded and one payload serves devices of
  different languages. Adding a language can only tighten it.
- Silent frames omit `senderName` and `groupName`, because nothing reads them and they are the only
  unbounded user text in a cleartext payload.
- Every non-MLS push goes through `sendPushToUser` and carries an `apns` block, because a message
  without one is never surfaced by iOS.
- A ring payload is ids only, because it is cleartext to FCM and APNs and the phone names the caller
  from its own copy of names.
- A token is deleted on its structured FCM `code` only, never on error prose, because a real
  `FirebaseMessagingError` stringifies to text that matches no list.
- A registration is never refused over its locale, because losing every notification to spare one
  word costs more than a wrong sentence.
- iOS VoIP is the only non-FCM send, because only a VoIP push may wake CallKit from a killed state.
- `call_ring_end` is processed before the foreground guard on the device, because a stale ring must
  clear even when the user has since opened the app.

## How to verify

`push-payload.spec.ts` (budget arithmetic, every language fits, silent omits the names),
`internal.controller.push.spec.ts` (the `apns` block on the message that reaches FCM),
`queuedDelivery.onePolicy.spec.ts`, `utils/fcm-errors.spec.ts`, `call-ring-payload.spec.ts`,
`calls.service.spec.ts`, `push.controller.wake.spec.ts`, `messaging.push-wake.spec.ts`,
`messaging.push-envelope.spec.ts`. Logs: `[PUSH_SIZE]`, `[PUSH_SEND]`, `[PUSH_WAKE]`, `[apns-voip]`.

## See also

[chat-delivery](chat-delivery.md), [registration](chat-delivery-push-registration.md),
[delivery records](chat-delivery-push-delivery-records.md), [client](chat-delivery-push-client.md),
[content-free-push](../protocols/content-free-push.md), [calls](../frontend/modules/calls.md).
