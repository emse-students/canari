# Push and notification rules (native)

A message can reach a phone as a push (handled by native code, possibly with the app killed) or over the WebSocket (handled by the page). Each path builds its own banner, so any rule about notifications must hold in every builder. Read this page before touching the Android push service, the iOS notification extension (NSE), a notification channel, or the "seen" logic for notices.

## Where the code is

- `frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt` - Android push handler and banner builder.
- `frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/push/ServerFetch.kt`, `HeldFrameWorker.kt`, `MlsBackgroundWorker.kt` - the push fetch outcome types, the held-frame replay and the background sweep.
- `frontend/src-tauri/gen/apple/canari_NSE/NotificationService.swift` and `frontend/src-tauri/gen/apple/Sources/canari/canari_push.mm` - the iOS extension and push bridge.
- `frontend/src-tauri/src/commands/push.rs`, `commands/mls.rs` - `write_push_context_file`, `store_push_context`, `write_slot_mls_bin`.
- `frontend/src/lib/notifications/noticeSeen.ts` and `frontend/src/lib/stores/postNotifStore.svelte.ts` - the "seen" mechanism for notices.
- `frontend/src/lib/composables/useConversations.svelte.ts` - `pendingConversationSources`.

## Rules

### What an extension or background process reads

- **A file a background process must read is sealed under a key that never rotates, created by one native creator; "no key" means write nothing, never write in the clear.** Because the seed mirror and the push cache are read by processes that cannot re-seal a file across a change of a key (such as the PIN-rotated device key) that neither holds. Only Rust opens them; a platform asks it a yes/no. A new native cache goes through `native_cache.rs` and joins `nativeCacheSeal.test.ts`. Enforced by: `frontend/src/lib/mobile/nativeCacheSeal.test.ts`.
- **What an extension reads is written at the mutation, never at a lifecycle event.** Because a process killed in the foreground never resigns, so a copy made only at `didBecomeActive` or `willResignActive` misses every change since. Every slot write goes through `write_slot_mls_bin`, which carries the copy along (the atomic write is private to `slot_file`, so the compiler refuses any other writer); `push_context.json` follows every edit through `write_push_context_file`.
- **A file one event strips is rewritten by every path of the event that undoes it, not by the one that happens to hold a key.** Because a sign-out strips `baseUrl` from `push_context.json` and only the PIN sign-in wrote it back (the write was gated on a device key the biometric sign-in lacks). The key and the file are two facts with two writers: `store_push_context` takes the key as optional and writes the file at every sign-in, and a reader's refusal names `absent` or the missing field.
- **A new system framework imported by an `.mm` file is added to `canari_iOS`'s frameworks phase in `project.pbxproj` in the same commit.** Because Objective-C++ gets no module auto-linking, so the `#import` compiles and only the link fails, very late in the iOS build ("Undefined symbols").

### What a frame means

- **One field is not one fact: a value is a discriminator only for the question it can distinguish.** Because `groupName` is empty for a DM by contract, but also for an unnamed group and for a group row the server could not read, so four readers (web, Kotlin, Swift, ObjC++) that asked it "group or DM" drew a third of the unnamed groups as DMs. Carry the real discriminator (`isGroup`), and omit it rather than defaulting it when the server does not know: absent and `false` are different sentences.
- **A flag that says what to do with a frame does not say what is in it.** `silent` is a presentation property (raise no banner). Because the Android push service read it as "nothing to decrypt" and returned early, a silent frame whose plaintext matters (a seed delivered while the phone was shut) was thrown away. Decide on the kind of frame; do not learn the kind by decrypting to look (an MLS load and the state lock behind every read receipt); carry the discriminator from where it is known (the distribution group's `dm_groups` row, already read by the push) in cleartext. Ask of every early return what it would have to be told to stop being right.
- **A retry a comment promises names the mechanism that runs it, and a transport failure is not a refusal.** Because a comment once promised that `MlsBackgroundWorker` retries a refused push while the worker only swept the pending DB, and a catch-up fetch returned `null` for an unreachable host exactly as for an HTTP refusal. Classify the throw where it is thrown (`push/ServerFetch.kt`: an `IOException` is `Unreachable`; a lock timeout is `StateBusy`, a fact about the lock, never about the frame), carry it as its own outcome (`PushDecrypt.Unreachable`), hold the frame in durable state and replay it from a `NetworkType.CONNECTED` job whose real line supersedes the generic one. Enforced by: `ServerFetchTest.kt`.
- **A "have we finished loading" flag is owned by one loader and answers only for that loader.** Because a deep-link landing decided a conversation was "not on this device" from `conversationsRestored` (IndexedDB read into the map) before `consumeFcmCache`, the only route by which a first message from a new correspondent becomes a conversation, had run. Before a predicate concludes "absent means never", enumerate every writer of what it reads and show all have run; the set grows, so `pendingConversationSources` counts open spans instead of naming them. Rename the input when fixing one of these, so the next reader cannot re-derive the old premise.

### Building the banner

- **A dependency's default is part of your payload, and a `Vec` that serialises as `[]` is not an absent field.** Because `tauri-plugin-notification` sends `"inboxLines": []` on every notification and its Android half branches on `!= null`, so every notification got an `InboxStyle` with zero lines, which renders `textLines` and never `contentText`: the body was in the record and on no screen. A rendering defect cannot be found by reading the data that feeds it; look at the shade.
- **A mention is a token in the ciphertext (`@[<64 hex>]`), and every surface that renders text owes it a renderer.** Because the web splits it into a chip while a native push handler printed the raw 64-character blob, and nothing types a string as "already rendered". When a value has a display form, find every consumer of the raw form, native ones included. A renderer on a push path never resolves names over the network: it labels what it can prove and says plainly that it cannot name the rest.
- **When two builders can produce one artefact, every product rule is written in both.** Because which builder fires (`CanariFirebaseMessagingService` for a push, `tauri-plugin-notification` for a WebSocket arrival) is a fact about the conversation, not the phone, so a rule in one builder is non-deterministic: a mention landed on `canari_mentions` from one and `canari_messages` from the other, and a channel is the user's own mute, sound and DND switch. Enumerate the builders before trusting a per-message policy, and compute the discriminator where the facts already are.

### Notices and their banners

- **A notice the reader has dealt with stops asking for attention: its row and its banner go together, for every kind, through one mechanism.** Because marking read was once the notifications list's job alone, so a booking notice or a follow request kept its badge and shade entry until swiped. A notice is seen when its target is seen, and `postNotifStore.seeRoute` / `markAllRead` read the row and take the banner down in the same step, never per kind and never in the screen that resolves the request. A banner is identified by the `deepLink` the server writes once for its tap, resolved by the app's own router, so a new kind is covered the day it has a route. Enforced by: `frontend/src/lib/notifications/noticeSeen.test.ts`, a table over every known kind that fails until a new one declares how it is seen.
- **Never pass an empty `removeActive` list, and list the shade by tag in the app's own Kotlin.** Because the notification plugin reads an empty list as "cancel everything" and its `active()` reads every extra as a String (a stack per notification on Android 16). A push-only notice (a live's start) has no row, so opening the list must not take its banner down.

### Reading a push on a test device

- **A reading that needs a push to a killed phone runs on dev; it is never marked "waits" or "owner" for lack of a sender.** Because dev sends push (FCM, and the APNs VoIP key), and a pre-release store build points at dev. The one real exception is a development-signed iOS build, whose sandbox token needs the APNs key in Firebase's development slot.

## See also

- [mobile](frontend/mobile.md#the-extensions-copy-of-the-state-follows-every-write-2026-11-05), [a push the network refused is held and replayed](frontend/mobile.md#a-push-the-network-refused-is-held-and-replayed-2026-11-25)
- [content-free-push](protocols/content-free-push-wp-w4.md#who-writes-push_contextjson-and-when-2026-11-07)
- [channel-encryption](protocols/channel-encryption.md#14-the-seed-was-pushed-to-a-shut-phone-and-the-push-service-threw-it-away-unread---fixed-2026-09-21-android)
- [notice-seen](notice-seen.md)
- [dev-environment](infrastructure/dev-environment.md)
