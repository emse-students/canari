# Offline and mail client rules

Canari runs as a web app and as a Tauri app (a Rust shell around a WebView) on Android and iOS. This page holds the rules for what the app does without a connection and for the built-in mail client, whose mailbox work partly runs in native code. Read it before changing a queue, a draft, the mail password handling, or anything that must keep working while the app is in the background.

## Where the code is

- `frontend/src/lib/utils/localDraft.ts` - the one per-account draft helper; `frontend/src/lib/mail/mailLocalDraft.ts` - the sealed mail draft.
- `frontend/src/lib/stores/connectivity.svelte.ts` - `connectivity.isOffline`, the one offline signal.
- `frontend/src/lib/mail/mailWatch.svelte.ts` - `PASSWORD_ASK_IS_A_FACT`; `frontend/src/lib/mail/tauriSocketTransport.ts` and `frontend/src-tauri/src/commands/mail_socket.rs` - the native mail socket.
- `frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/mail/MailShown.kt` - the Android mail notices.
- `frontend/src-tauri/src/commands/mod.rs` - the raw-body guard test.

## Rules

### Offline

- **Every user action that can be queued is queued durably; every action that cannot be queued says so before the tap; a screen opens on what the device has.** Because the owner's rule is that everything that can be done offline must be possible offline, and a queue held only in memory is a loss that has not happened yet. Durable means it survives an app kill. The web stays an online client (no service worker). Enforced by: the audit table in [offline](offline.md).
- **What the member is typing goes through the one helper `lib/utils/localDraft.ts` (a mail draft, sealed, through `lib/mail/mailLocalDraft.ts`), and its keys are registered in `accountLocalKeys`.** Because sign-out and account deletion sweep exactly the registered keys, so an unregistered draft would outlive the account.
- **A verdict (a payment, a seat, a slot, a moderator acting on shared state, a call) cannot be queued: it says "needs a connection" from `connectivity.isOffline` before the tap and never fails after it.** Because a verdict that was accepted offline and refused later is a lie to the member. Enforced by: `frontend/src/lib/components/ui/needsConnection.svelte.test.ts`.

### Mail credentials and state

- **A state that is not a fact about the password never erases a credential; only a fact does.** The states `device_locked` (the device key is not unlocked yet), `session_refused` and `unavailable` (the account is inactive at the school) say nothing about the password. Because a cold start once resumed the mailbox before the device key was in memory, read `device_locked`, and erased the sealed password as if it were gone. Enforced by: `frontend/src/lib/mail/mailClient.coldStart.svelte.test.ts`.
- **Each password-ask reason is decided in one exhaustive table, `PASSWORD_ASK_IS_A_FACT`; the state that was missing resumes by its own event (the key's arrival), never by a timer.** Because a second place that classifies reasons drifts from the first.

### Mail watching and notices on Android

- **On Android a backgrounded page never watches: work that must happen off screen is native, and who does it is a durable fact, never a hand-over per background trip.** Because a paused WebView defers the page's large IPC answers, so a page-side mail watch hangs on its delta until the app returns (even stopping it cannot finish, since a fresh connection's handshake is large too). The sealed copy decides: when armed, the native watcher watches whether or not a page exists; when not armed, the page watches on screen only and the UI says so.
- **A notice the app posted is followed until its object is dealt with, from durable state.** Because the native mail watch once looked only above its cursor and never cancelled a notice, so a mail read in the webmail kept its notice for good. The watch now lists the ids it shows beside the cursor and rechecks exactly those at every wake-up the mailbox already sends.
- **What the reader took away is known by the system's event for it, never by reading the shade.** Because `getActiveNotifications()` was refused as the reconciliation: `notify` is asynchronous, so a read can land between a post and its landing and drop a notice about to show; a delete intent and a tap's intent fire only after the notice was shown.

### Native socket

- **Tauri orders the messages of one channel, never of two, so a stream's bytes and its end travel on the same channel.** Because a raw payload of 1 KiB or more reaches the page through an asynchronous `fetch` while a small JSON is evaluated at once, so an "end" event on a channel of its own overtook the last bytes and turned a wrong-password answer into "check your connection". `mail_socket_open` takes ONE channel and the end is its last message. Anything that streams bytes natively and reports its end separately has this race.
- **No command reachable on Android reads a raw invoke body: bytes cross as base64 in a JSON argument.** Because Tauri's `ipc-protocol.js` never uses the custom protocol on Android, so every invoke is a JSON `postMessage` and a command reading `InvokeBody::Raw` works on desktop and iOS and refuses every call on Android (a lesson written only in a doc comment recurred, so it is a test now). Enforced by: `no_command_reads_a_raw_invoke_body_because_android_never_delivers_one` in `frontend/src-tauri/src/commands/mod.rs`.

## See also

- [offline](offline.md)
- [mail-client](mail-client.md)
- [mail-client-transport](mail-client-transport.md#d6---the-remembered-password-sealed-under-the-device-key), [the sealed copy decides who watches](mail-client-transport.md#android-the-sealed-copy-decides-who-watches-184-alpha6), [a notice goes when its mail is read](mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01), [the native socket](mail-client-transport.md#the-native-socket-tauri)
