# The mail client - the school mailbox inside Canari

**Status: DECIDED by the owner on 2026-11-27, planned for `1.10.0`
([entry](backlog.d/mail-client-for-the-school-mailbox.md#the-mail-client-for-the-school-mailbox-partage-in-four-lots-owner-2026-11-27)), built in lots, behind a server switch
that is off by default.** It started as an open question the same day ("could Canari carry a mail
client like Thunderbird?"). The measurements below answered it and the owner validated the mockups.
**Lot 1, the transport, is built** ([mail-client-transport](mail-client-transport.md), the page of
what was built); the decisions below are written as it built them, and each deviation from the first
design is marked as decided, with its reason.

## What it is, and for whom

A conventional mailbox (folders, conversations, reading, writing, search, attachments, the school
directory, swipe and bulk actions) in Canari's own style, on the web, the phones and the desktop app
([entry](backlog.d/a-desktop-app-for-windows-macos-and-linux.md)). It reads and writes the account's
**RENATER Partage** mailbox (`partage.emse.fr`) and nothing else.

**Eligible accounts** (owner, 2026-11-27): students (`@etu.emse.fr`) and staff (`@emse.fr`), as
D1 says how it is known.

**The charter, cited** ([principes](../principes.md)):

- **1 - your messages are yours.** Mail is not end-to-end encrypted, so the design keeps every
  Canari SERVER out of the mailbox: no server stores the password, a session token or a byte of
  plaintext, and the relay carries ciphertext only (D4, D5). The device speaks TLS to Partage
  itself, and a remembered password is sealed ON THE DEVICE (D6). **What this does not cover, said
  plainly, as facts of the chosen design** (lead, 2026-11-28):
  - on the web, the code that reads the password from the field and hands it to the WASM TLS is
    JavaScript SERVED BY OUR SERVER: a compromise of that server, or of what serves its files, could
    serve code that captures the password as it is typed, or opens the sealed one. That is the threat
    model of every web page that takes a password. The Tauri apps ship their code in the
    store-signed package, so a server compromise does not change what they run;
  - on the web and the desktop the device key is derived from the Canari PIN, so a remembered
    password taken with the device's storage can be guessed OFFLINE against a weak PIN. On a phone the
    ciphertext is in the same storage, but its key is held only by the hardware keystore (Keystore,
    Keychain), which offers no such guess.
- **2 - the essential is not lost.** The school's announcements, the administration and the teaching
  staff live in this mailbox. Having them in the same place as the rest is the point of the feature.
- **3 - your attention is not for sale.** Remote images are blocked by default (tracking pixels).
  Mail notifications are their own type and are switched off in one gesture.
- **4 - independent.** No third party is added to the MAIL PATH: Partage is the school's provider, and
  the relay is ours. The one third party beside it is Gravatar, for the face of a non-member sender,
  asked by our server and never by the device, and switched off in one gesture (D14). Cloudflare Email Routing was weighed for notifications and REFUSED (D11, owner 2026-11-29).
- **7 - simple.** One account, the school's, with no IMAP-generic multi-account client.

## The decisions

| #   | Decision | Why |
| --- | --- | --- |
| D1  | **Eligibility is the account's mail CLASS (`student`, `staff`), learnt from MiConnect's `school_mail` claim and stored on `users."mailClass"`**. The claim carries the account's address only if the CAS created the account and the address is on `etu.emse.fr` or `emse.fr`; the domain-to-class list is ONE contract, `libs/contracts/mail-domains.json`, held equal by a test on each side. The server keeps the class, never the address; the device keeps the address for the sign-in's prefill. **Deviation from the first design ("the account's address domain"), decided 2026-11-27**: MiConnect's `email` claim is synthetic (`<username>@canari.emse.fr`) and cannot answer, and an Alumni-created account carries the Alumni address ([eligibility](mail-client-transport.md#eligibility)) | owner (the two populations); a fact both sides read, never a status inferred |
| D2  | **One protocol everywhere: Zimbra JSON SOAP over HTTPS to `partage.emse.fr:443`** | the production host's egress allows 443 only (measured on 2026-11-27 on the host production runs on today; no estate move is ahead, [decisions](decisions/owner-decisions-of-2026-12-05.md)); one protocol for web and apps |
| D3  | **TLS in the client: rustls, ONE crate (`frontend/mail-tls`), compiled to WASM and run by the page on EVERY platform**, the Tauri apps included: their native side carries ciphertext bytes only. **Deviation from the first design ("natively in Tauri"), decided 2026-11-27**: one TLS code path means the same bytes, the same certificate judgement and the same typed errors everywhere; the crate still builds natively, as a library, for its tests. TLS 1.3 only, the ring provider, Mozilla's roots compiled in | production-grade TLS; the prototype's `subtls` is "not ready for production" in its own words |
| D4  | **Two transports, one client**: web = a WebSocket to a blind relay in `chat-gateway`; apps and desktop = a native TCP socket opened by Tauri. The TLS bytes are the same | the relay never terminates TLS, and the apps put no load on our server |
| D5  | **The relay, as built**: exactly ONE destination (`MAIL_RELAY_UPSTREAM`, one `host:port`; anything else stops the gateway at boot); signed-in ELIGIBLE accounts only (D1, asked of core-service per connection); the `/api/ws` origin and token checks; **per account** at most 8 connections held (since lot 4: the screens' connection and the watcher's, two clients, a reconnect each), 20 NEW connections per rolling minute and 512 MiB over a rolling hour, both ways and all its connections together; 400 connections in all, of which new-mail watchers (declared `?use=watch`) may hold 300, the rest kept for screens; 256 MiB per connection; nginx's 10 opens per second per address in front; an idle close at 90 s, below every hop. An ACCOUNT is refused after the upgrade with a typed close code (4005 not eligible, 4006 a cap, 4007 eligibility unknown, 4008 a watcher past the watchers' share), because a browser cannot read the status of a refused upgrade. One line per connection end, naming the account by the first 8 characters of its id, with byte and TLS record counts, never content. **Deviations, decided**: the per-user byte cap became a per-CONNECTION cap plus a per-account budget over a window (lead, 2026-11-28: a per-connection cap alone let an account reopen and pull without end through the one egress address), the rate per account was added for the same address, and the refusals became close codes (lead, 2026-11-28) ([the relay](mail-client-transport.md#the-relay)) | a destructive or open proxy needs an allowlist, never a denylist; ONE egress address carries every student towards RENATER |
| D6  | **"Retenir le mot de passe" seals the PASSWORD on the device**, on every platform and with no warning (owner, 2026-11-27 *"Partout, sans rien dire"*, confirmed 2026-11-28). On EVERY platform it is sealed with `sealBytes` (AES-256-GCM) under the Canari device key, and the ciphertext is kept in `localStorage`; what differs is the key: on the phones a random key that only the hardware keystore holds (Keystore on Android, Keychain on iOS), on the web and the desktop the key derived from the Canari PIN. On Android, while "remember" AND the new-mail notifications are on, lot 4b keeps a SECOND copy for the native watcher, sealed under a non-exportable Android Keystore key and erased by every forget path ([transport](mail-client-transport.md#d6---the-remembered-password-sealed-under-the-device-key)). The Zimbra token (about 48 h, measured) lives in memory and is re-obtained from the sealed password when it lapses. Unticked: the token lives in memory only, and the password is asked again | owner, 2026-11-28 ([below](#d6---the-remembered-password-owner-2026-11-28)): the token alone would ask the password every two days and leave no background path |
| D7  | Errors are TYPED where they are thrown, from the Zimbra fault code: bad password, account closed or inactive, transport, server fault; the relay's refusals from its close code (D5) | never branch on a message |
| D8  | An account closed (D7) erases the mail store and the sealed password on the device, and says why, using an allowlist of what it may delete | staff and students leave the school; nothing is kept on our side anyway. Since 2026-11-30 the allowlist also covers the mail being written, kept SEALED on the device (`lib/mail/mailLocalDraft.ts`, [decision 14](decisions/owner-decisions-of-2026-11-30.md)), and since 2026-12-05 the device copy (D15) and the outbox (D16): three account-scoped prefixes, `mailLocalPrefixes` |
| D9  | HTML mail is shown in a sandboxed frame (no scripts, no remote loads). Remote images are blocked until the reader allows them for that message | principle 3; Zimbra's defanging is a first layer only |
| D10 | A tab "Mail" in the navigation, with the inbox unread count as its badge; its sign-in is the account's address as FIXED TEXT and a password - **no address is ever typed, and the tab is shown only once the address is known; without it the feed's card offers the MiConnect sign-in (owner, 2026-12-08, reversing 2026-11-29; [the screen](mail-client-transport.md#the-sign-in-screen), [the card](mail-client-transport.md#the-activation-card-owner-2026-12-08))**. **During the rollout, an account that can NEVER have a school address (non-CAS, Alumni-created) does not see it** (lead, 2026-11-29, reversible). "Never" is its own stored state since 2026-12-05: a MiConnect sign-in GRANTED `school_mail` that carries no address writes `users."mailClass"` = `none` (NULL stays "not known yet"), the sign-in answer says `no_school_mail`, and the device keeps that fact beside the address; the tab is hidden on it alone ([eligibility](mail-client-transport.md#eligibility)) | owner; the hiding rule is the lead's |
| D11 | **Notifications, first version**: Android keeps one persistent connection from the phone (the Thunderbird / K-9 model), behind a settings switch and after a battery measurement on the bench Mi 9T; iOS refreshes when the system allows; desktop is live while the tray app runs. **Refused** (owner, 2026-11-29, *"On ne modifie pas Partage, jamais."*, [decision 7](decisions/owner-decisions-of-2026-11-29.md)): any server-side signal - a filter rule, an alert address or any other setting written to the member's mailbox, Cloudflare Email Routing (lot 5, #4219, closed unmerged) or a service mailbox. Canari never writes to the member's Partage mailbox, and no third party sits in the mail path; the device-only path above is the only one. **The open list follows the same watch with the switch off, and a first-opening card offers the switch once** ([transport](mail-client-transport.md#the-live-list-owner-2026-12-08)) | Canari never writes to the member's mailbox and no third party sits in the mail path (decision 7, charter principles 1 and 4); no password on a server |
| D12 | **Two switches, both off by default.** The RELAY's is an environment variable of chat-gateway, `MAIL_RELAY_ENABLED` (read at boot; an unreadable value stops the gateway): off, `/api/mail/relay` answers 404. The TAB's is a server mode published to clients like the others, lot 3's `mail_mode`. Dev first, then production (**the lead switches both on in production by itself, for everyone, once the mail readings pass and the mail P2 fixes are merged, then watches Partage refusals for 48 h and switches off if needed**, owner, 2026-12-05, [decisions](decisions/owner-decisions-of-2026-12-05.md)): **ON on dev since 2026-11-29** (the Android new-mail watch is recorded there for Google Play's `FOREGROUND_SERVICE_SPECIAL_USE` declaration), **ON on production since the pull request that made `compute_mail_relay_enabled` unconditional (shipping in 1.9.1, owner decision 2026-12-05; the RENATER limits re-measure was dropped). Off path: revert that compute in a commit, or `mail_mode` off at /admin/platform, which closes every client at once without a deploy**; the value is COMPUTED per estate by `render-env.sh` (`compute_mail_relay_enabled`, a row of `env-manifest.tsv`), so a stable release cannot carry dev's `true` to production. **Deviation from the first design ("a server switch published to clients"), decided 2026-11-27**: the relay is a route of a gateway that has no platform-config reader, and a switch read at boot cannot be flipped half-way through a connection; the tab's switch is the published one | the usual path for a feature |
| D13 | **A sender who is a Canari member shows their Canari face** (inbox rows, the conversation, the web banner from answers already held), matched on a KEYED DIGEST of the verified school address (`users."schoolMailDigest"`, never the address), through `POST /api/users/mail-senders`; a block hides it. **The trade:** the server learns, unstored, the school-domain senders drawn on screen (lead, 2026-11-30, [below](#d13---a-senders-canari-face-lead-2026-11-30)) | owner, 2026-11-30; charter 1 (no address kept) and 6 (a block is honoured) |
| D14 | **A sender who is NOT a Canari member shows their Gravatar**, after the Canari face and before the initials, ON by default with one switch per account and device; the device sends a SHA-256 of the address to chat-delivery (`GET /api/mls/mail/gravatar`), which asks Gravatar and caches its answer, the "none" included, for 24 h. **The trade:** Gravatar sees the hashes of the senders asked, never a reader ([below](#d14---a-non-members-gravatar-through-canaris-server-owner-2026-11-30)) | owner, 2026-11-30; charter 1 and 4 |
| D15 | **The device copy of the mailbox** (decision 14 of [2026-11-30](decisions/owner-decisions-of-2026-11-30.md), built 2026-12-05): the account, the folder tree, the first page (50) of each folder opened and the threads opened (newest-opened first, a thread over 128 Ki characters not kept), the WHOLE copy within ONE budget of 800 000 characters sealed (`MAIL_COPY_BUDGET_CHARS`: ~1.6 MB as UTF-16, a third of WebKit's ~5 MB per origin, which every other store of the app shares; past it the oldest-opened threads go first, then the lists, the account and the tree stay) are kept SEALED under the device key exactly like the remembered password (`sealedDraftStore`, AES-256-GCM, the plaintext naming the Canari account, the slot and the mailbox), one `localStorage` key per slot under `canari_mail_local_copy:v1:<id>:` (`lib/mail/mailLocalCopy.ts`). The screens DRAW IT FIRST and the server's answer replaces it and is kept in turn - never a fallback for a failed read. With no session at a cold start (the network failed) and a remembered password, the mailbox is drawn from the copy alone (`MailStore.showDeviceCopy`, a line says "Hors ligne · copie gardée sur cet appareil"); a refresh, the app's return on screen and the app's PROVEN reachability (`connectivity.onReconnect`, never the browser's `online` alone: it fires before DNS works, [the fix](#the-network-returns-the-mail-client-follows-the-proven-reconnect-2026-12-07)) make it try to open. Erased with the mailbox: its sign-out, a closed account (D8, the prefix allowlist `mailLocalPrefixes`), every Canari sign-out (`localDraftErase.ts`) and the account deletion (`accountLocalKeys.ts`); re-sealed by every device key change (`pinChange.ts`). **Why `localStorage` and not the sealed `feed_pages` copies of the feed** ([offline](offline.md) Q8): the decision asks for the remembered password's sealing and an EAGER erasure listed in D8's allowlist, where the feed copies end lazily by an epoch and are dropped, not re-sealed, by a key change; the budget keeps it inside the origin's quota, and the copy yields to the outbox (D16) when the browser refuses a write for room. An action applied to a kept thread is applied to its copy (read, unread, flag, unflag; a deletion drops it), so a thread read offline is not owed a second `read` when it is reopened. Shown offline, the failure that led there is cleared: the banner says it, no error line under it | principle 1 (sealed, erased with the mailbox), principle 2 (the school's mail opens without the network) |
| D16 | **The outbox: every send, and every folder action the network stopped, is owed durably** (`lib/mail/mailOutbox.svelte.ts`, built 2026-12-05, reworked after its adversarial review the same day). "Envoyer" writes the message to the outbox FIRST, sealed like D15 (`canari_mail_outbox:v1:<id>:<sequence>:send:<suid>`, the slot names in `mailOutboxSlots.ts`), then drains it in order - ONE path from the press to `SendMsg`. A send the network stopped stays owed and the composer closes saying WHY in the reader's words (no network, a session to reopen, or a server unavailable for now: `mailSendQueuedText`). A folder action the network stopped, or made while the mailbox is shown from the copy, is owed and applied to the list at once; **and while ANY action is owed, every new one goes through the outbox behind it** (`MailStore.act`, `owesActions`), so an older owed action never lands after a newer direct one; ONE press is DECIDED at a time (answered, or sealed into the outbox, before the next press is decided: an action whose call failed is never overtaken while it is sealed), and with nothing queueable a press behind owed actions the drain could not replay is refused `not_sent`, never sent ahead of them; a replayed action is a SET (Zimbra puts an item in a state), so twice is once, and an item the mailbox no longer holds owes nothing. An action REFUSED, or whose answer is unreadable, is HELD like a send and shown above the list with "Supprimer" (and "Réessayer" when uncertain): no owed action is without an exit. **The order is per item**: a held entry, or one the server asked for again (`try_again`), blocks only the later entries touching the same conversation (or the same send), and the drain goes on with the others. **A send is sent once**: its `suid` is fixed when the composer opens and carried by every replay, by "Reprendre" and by "Renvoyer". Zimbra's `SendMsg` (zm-mailbox `SendMsg.java`, read from source, not measured on Partage) keeps the LAST 5 suids per mailbox IN MEMORY: one it already sent is answered with that send's id, one still in flight is waited for 4 s then answered `mail.SENDING_MESSAGE_IN_PENDING_STATE_TRY_AGAIN` (kind `try_again`: owed, nothing done), and one it REFUSED is forgotten (`clearPendingSend`), so resending a refused suid is safe. The residual risk is bounded and logged: a replay of a send whose answer was never read, after the server restarted or the mailbox sent 5 other mails meanwhile, can deliver twice; its attempt count is written BEFORE each call, a failure that proves the call did not run (any typed answer: a fault, a relay refusal, `not_sent`) writes it back, and a replay after an unread answer is logged at WARN. One drain runs at a time per document and across tabs behind one Web Lock; a press whose send another tab's drain answered resolves from the entry (sent, held, or owed), never a blind "queued". **Three outcomes, never conflated**: a REFUSAL is an answer, never retried - too large, quota, an unknown recipient, a fault, or a proxy 4xx with no fault (`ZimbraHttpRefusal`, typed at the throw: 413 is `too_large`, any other 4xx `server`; a 429 is `try_again`): the send is HELD `refused` and shown above the list with its reason ("Non envoyé : <sujet>. <raison>"), and the reader takes it back into the composer (the SAME suid; the entry discarded once the server holds it) or deletes it; an expired upload (`mail.NO_SUCH_UPLOAD`, kind `upload_expired`: Zimbra keeps an upload 15 minutes after its last use, `FileUploadServlet.UPLOAD_TIMEOUT_MSEC`, reaped every minute - from source, not measured) is dropped from the retaken message, and the reader is told how many to add again (`retakenMessage`). An UNREADABLE answer (a proxy 502/504, a 200 with no message id: `answer_unreadable`) or a throw no layer typed (`internal`) may have SENT it: the send is HELD `uncertain`, shown as "Envoi incertain" with a hint to check the sent mail, and sent again only by the reader's "Renvoyer", under the same suid. Only what says the network or the session is not there now waits (`mailFailureWaits`, plus `try_again` and the account-level failures); a transport that never opened (`unreachable`) is `not_sent`: the request did not leave. **The outbox comes before the copy**: a write the browser refuses for room (`QuotaExceededError`, typed by its name: `SealedWrite` `quota`) erases the D15 copy and is made once more, a priority between two stores; a send that still cannot be kept is a `device_storage` failure to the press; a held mark that cannot be written is held in memory for the document's life, so a refused send is never resent by every drain; a write that failed is told apart from an erase (`failed` vs `erased`). **An entry that no longer opens is PARKED** (`unopenable: 'park'` in `sealedDraftStore`), counted on the screen with a "Supprimer", never dropped unseen; a re-seal is one attempt per entry. **Queued only what can be replayed**: with "Retenir" unticked no session reopens unattended, so the send is made at once as before and a failure keeps the composer open (its text sealed by `mailLocalDraft.ts`). No timer: a drain runs when the session turns ready, after every enqueue, at the app's return on screen and when connectivity is PROVEN again (`connectivity.onReconnect`, not the bare `online` event). **A hung `SendMsg` is ended by the transport, never by a timer of ours** (review S5): the native socket holds TCP keepalive and `TCP_USER_TIMEOUT` (`mail_socket.rs`: the kernel ends a dead path within ~105 s), the web relay closes an idle connection at 90 s (D5), every screen edge retires the connection (`ZimbraSoapClient.retire`), and the server's own proxy timeout answers 502/504, which is `answer_unreadable` - so a drain stuck on one send ends by a proof from below, and the send is then owed or held by what that proof says. Re-sealed as D15, erased with the mailbox (its sign-out, D8), the account deletion and **a Canari sign-out SOMEONE CHOSE, which says first how many sends it would erase**: every button that signs out (the navbar, the dashboard, the PIN gate, the platform gate, the identity-split notice) asks `confirmChosenSignOut` before anything ends, the count being every account's on the device (`owedMailSendCountOnDevice`, the keys alone), because the sweep erases every account's. **An end nobody chose KEEPS it** (an expired session: `clearAuth(cause, { keepOwedMail: true })`, the login's `SessionExpiredError` branch): the entries stay sealed under the device key, which an expiry does not touch, bound to the Canari account and its mailbox, and drain once the same account signs in again and the mailbox opens; the device copy goes either way. A revoked device erases them with its device key: nothing could open them again | principle 2 (a mail sent is never lost to a kill, the network or a full device); principle 1 (sealed, erased with the mailbox); the user's rule: idempotence from durable state, a refusal said, an uncertainty said as one |

## D6 - the remembered password (owner, 2026-11-28)

**The question.** The adversarial review of lot 1 (F0-1) proposed sealing only the Zimbra auth token,
never the school SSO password, under charter principle 1: the password opens the whole school
account, not only the mailbox. The lead wrote that down on 2026-11-28; **the owner decided the
other way the same day**, asked directly by the mail session: *"Le plus pratique est le mieux. Encore
une fois, si le mdp est stocké dans le navigateur, c'est pas plus sécurisé"* - confirming his
*"Partout, sans rien dire"* of 2026-11-27.

**The measured reason.** The Zimbra auth token lives about 48 hours (measured 2026-11-27). Sealing
the token alone would make every user type the school password again every two days, and would
end every BACKGROUND path, which must sign in again with nobody at the screen: lot 4b's native watch,
and iOS's background refresh.

**The trade-off, against principle 1.** Principle 1 keeps the password away from every Canari
SERVER, and D6 does not move it there: it is sealed on the device only, under the device key (held
by the phone's hardware keystore, or derived from the PIN on the web and the desktop). What the owner
accepts is the residual risk stated as a fact in the charter paragraph above - on the web our server
serves the code that handles the password, and a weak PIN leaves the sealed value open to an offline
guess on the web and the desktop - in exchange for a mailbox that stays signed in and can notify.
Reversible: a device forgets the password when "Retenir" is unticked, at the mail sign-out AND at the
Canari sign-out (lot 2), and when Partage refuses it.

## The lead's decisions of the review (lead, 2026-11-28)

Each is reversible and was taken under the owner's absence rule (the recommended option when
reversible, written here). The review's finding is in brackets.

- **Lot 0 folded into lot 1 [owner rule, no standalone docs PRs].** This page, its backlog entry, the
  roadmap line and the index line ship in lot 1's pull request (#4198); #4193 is closed.
- **D6 [F0-1]: the lead proposed sealing the token only; the OWNER decided to keep sealing the
  password** (owner, 2026-11-28, [above](#d6---the-remembered-password-owner-2026-11-28)). What stays
  from the finding is the threat model, written as a fact of the design under principle 1.
- **The relay's per-account rate and byte budget [F0-2, F1-1, F1-3].** Every relay connection leaves
  through ONE egress address, which RENATER sees for every student at once: one account's loop could
  spend that address's standing for all. D5 now caps each account's new connections per minute and
  its bytes over a rolling hour, server-side (`mail_relay.rs`), each refusal a typed close and each
  line naming the account. RENATER's per-IP limits are NOT a precondition of the production flip (owner, 2026-12-05: "on testera et on verra bien", [decisions](decisions/owner-decisions-of-2026-12-05.md)): the relay is watched once it is on, through its per-account caps and its typed closes.
- **D1, D3, D5 and D12 rewritten as built [F0-3]**, each deviation marked decided, with its reason
  (the table above).
- **D2 was measured on the host production runs on [F0-4]** (2026-11-27); the consolidation onto the school host happened on 2026-09-24, so no re-measure is owed.
- **The MiConnect terms version moves [F1-2]**: the school address to Canari is a NEW PURPOSE, a
  material change, so `acceptedVersion` and the version literal of `45-consent.yaml` move together
  (2026-11-29, the merge day) and every account is asked once more. It moved again to `2026-11-30`
  before reaching production, for the Jeu BDE's real e-mail address
  ([decisions](decisions/owner-decisions-of-2026-11-30.md) item 11), so the `1.8.4` stable asks ONE
  text that carries both.
- **The idle close at 90 s [F1-4]**: clearly below the Cloudflare edge's 100 s and nginx's 120 s,
  both held by `mail-relay-route.test.mjs`.
- **The refusals are close codes [F1-5]**: 4005, 4006, 4007, read by `relayTransport.ts` as a type
  (`MailTransportError` `refused`, with its `refusal`).
- **A call never sent is sent once more [F1-6]**: `ZimbraSoapClient.call` re-sends exactly once, on a
  fresh connection, a call that failed `not_sent` (it never left the device); never one that failed
  `ended`.
- **The owed readings planned [F1-7]**: [an entry](backlog.d/mail-client-for-the-school-mailbox.md#the-mail-eligibility-readings-owed-once-lot-1-and-its-claim-ship-real-miconnect-sign-ins-and-the-activer-le-mail-button-lead-2026-11-28)
  in `1.10.0`.
- **The macOS build measured [F1-8]**: the ring build's Homebrew LLVM ran in CI (run 46019027381) and
  costs about 45 s and 457 MB on a cache miss ([transport](mail-client-transport.md#the-crypto-provider)).
- **The sign-in answer keeps its behaviour [F1-9]**: only the mail class waits for its write before it
  joins the returned row; the other claims join it as before (`findOrCreateFromOidc`, pinned by its test).
- **The register and the device's copy [F1-10]**: the relay's connection log is declared in the
  register by the pull request that turns `MAIL_RELAY_ENABLED` on on dev (precondition entry); the
  school address leaves the device at sign-out, as the privacy policy says ("jusqu'à votre
  déconnexion") and [the transport page](mail-client-transport.md#eligibility) details.

## D13 - a sender's Canari face (lead, 2026-11-30)

**The request** (owner, 2026-11-30): *"Si le mail vient d'une personne enregistrée sur Canari (on peut
le savoir via son mail), on peut afficher son image de profil, comme pour un message."* Built in the
inbox rows and the conversation (`MailSenderAvatar`), and on the WEB new-mail banner; taken under the
absence rule (the recommended option, reversible: a column, a route and a component), planned for
`1.8.5` (reading).

**Which address is a member's.** Only a VERIFIED one: the school address MiConnect's `school_mail`
claim carries (CAS-created accounts, `etu.emse.fr` / `emse.fr`, D1). Never an address a member typed,
never the Alumni one, never a name matched against a name (homonyms; and a sender can write any
display name).

**Charter 1 - Canari keeps no address.** D1 and the register say the server keeps the CLASS and never
the address. That holds: core-service keeps a KEYED DIGEST, `users."schoolMailDigest"` (migration
040) = HMAC-SHA-256 under `SCHOOL_MAIL_DIGEST_KEY` (one per estate) of the normalised address, written
by exactly the sign-ins that write the class (`parseProfileClaims`; a sign-in that cannot compute it
leaves it, a granted sign-in with no school address clears it, unless it keeps a known class - `[MAIL_CLASS_KEPT]` - when the digest is kept with it). **Why keyed:** every school member
holds the school directory, so an UNKEYED hash would be the address to each of them; keyed, a copy of
the database alone tests nothing. **What it does not hide, said plainly:** whoever holds the database
AND the key can test a guessed address - pseudonymous personal data, declared in the register (C1)
and the privacy policy. **Refused:** resolving the address through MiConnect at each lookup (no
storage at all) - it needs a read-all-users MiConnect key on DEV, which the lead refused on
2026-11-11 (`MICONNECT_READER_TOKEN`, [MIGRATION](../../infrastructure/MIGRATION.md)), and dev is
the only estate the Mail tab runs on (D12); and it would put the IdP on a shared host in the path of
every inbox page.

**2026-12-08 - the digest is ALSO written by the MiConnect sync (every 24 h from boot)** (owner, same day; charter 1).
Measured on production: 132 accounts held a class and only 10 a digest, because the digest is written
at a sign-in carrying `school_mail`, which shipped with 1.9.0, so every account not signed in since
had no Canari face on its mail. The fix is the general one: `MiconnectProfileSyncService` (core-service,
a boot run then every 24 h, no workflow) reads every account linked to MiConnect and overwrites
Canari's copy of each field MiConnect holds, the digest among them ([profiles-and-access](profiles-and-access.md#the-miconnect-profile-sync-every-24-h-from-boot-owner-2026-12-08)).
The address is read server-side and read-only (`MiconnectAccountClient`, the handoff reader's grants:
no new secret, the repository being at GitHub's 100-secret cap), turned into the claim the sign-in
would carry (`school_mail`, by the same rule as the `miconnect-claim-school-mail` mapping: a CAS-created
account on a school domain), read by the same `parseProfileClaims` / `readSchoolMail`, digested and
DROPPED - Canari still stores none. **It never erases a digest because the address is missing** (a
departed member's photo still shows on the mail they sent) and changes the class only from an address
MiConnect states positively, never to `none`: MiConnect has no "left the school" signal today, and none
is invented. One `[MICONNECT_SYNC]` line per run (counts only, never an address or a name). **Production
only** like the token: dev holds none, says so once at warn and syncs nothing, so a dev account gets its
digest at its next sign-in. This is not the refused per-lookup resolution above: one read per account,
every 24 h, off the inbox path.

**The lookup, minimal.** `POST /api/users/mail-senders` `{ addresses }` -> `{ senders: { address:
userId } }` (`UsersService.mailSendersOf`):

- a POST, so addresses travel in the body and never in a URL an access log keeps; no log line names
  an address (they are counted);
- open only while `platform_config.mail_mode` is `on` (the window register C33 declares; review of
  #4289): otherwise the answer is `{ senders: {}, unknown: true }`, "cannot tell", and no address is
  read - the same answer as an estate with no `SCHOOL_MAIL_DIGEST_KEY`;
- authenticated, and only for a caller WITH a mail class (403 otherwise, said at warn once per
  account per process): the school mailbox's own users, who already hold the school directory;
- only school addresses are looked at, normalised lowercase (`readSchoolMail`, the claim's rule); the
  client sends no other (`mailClassOf`);
- at most 50 per request (a refusal, never a truncation), 20 requests per minute per account
  (`AccountThrottlerGuard`); an address over 320 characters is answered "no member" and never fails
  the request; both bounds are DATA, `libs/contracts/mail-senders.json`, asserted by a test on each
  side;
- the pickers' visibility: an Alumni duplicate waiting for its merge is hidden as in the search and
  the directory (`applyMergingDuplicateVisibility`, D56), so its target, the same person, is the one
  match; a digest two VISIBLE rows still hold matches NOBODY (said at warn once per digest per
  process, naming no piece of the digest: an ambiguity is never resolved by picking one).

**What the server learns, said plainly - the charter-1 trade.** Principle 1 (*your messages are
yours*) is why the relay cannot read a mail, and this lookup is the ONE place where something of a
mailbox reaches Canari's server: **the school-domain addresses of the senders the device is drawing**
(the inbox list, a conversation), of the mailbox OPEN - the member's own, or ANY shared or association
mailbox they hold the password of. At the moment of each request the server therefore learns that
these school addresses wrote to the mailbox on that member's screen. It keeps none of it (no column,
no log line with an address, no cache), and it learns nothing of an outside sender (never sent: an
outside sender cannot be a verified member, so asking would buy no face and only tell the server who
writes). What a school sender costs is accepted for the face, by the lead under the absence rule,
and is written in the register (C33) and the privacy policy ("Messagerie de l'Ecole"). A member
cannot turn the faces off today; a switch would be a reversible addition, not built unasked. Hashing on the wire was weighed and refused: a digest of an address from a public
directory is the address to anyone with the directory, so it would only look private.

**Not a new oracle for the CALLER, and how much it can be walked.** "This school address has a Canari
account" is what the Canari directory, open to every member (C1), already says by name, joined with
the school directory every caller holds. The bounds are 50 addresses x 20 requests a minute = **1,000
addresses a minute per account**: the whole school directory (719 CAS-created accounts measured on
2026-11-27, [identity-sources](infrastructure/identity-sources.md)) can be tested by one account in
a few minutes. The throttle bounds the pace,
not the walk; so an account past **500 distinct school senders in a UTC day** is said at warn, once a
day, and a request that would take it past **2,000** is REFUSED, 429 coded `MAIL_SENDERS_DAILY_CAP`
(review of #4289; the senders already answered that day stay answerable, so a screen keeps its
faces, and the client holds the refusal for the page) (`mail-sender-volume.ts`: a per-process ledger of 16-hex digest prefixes, keyed by the request's
day, never a timer; a restart can repeat the line, never miss the next day's - a durable row would be
a write on every lookup for a report). A reader's inbox shows tens of distinct school senders a day, a
busy association mailbox a few hundred.

**Charter 6 - a block hides the face.** A block either way (`invisibleUserIdsFor`) or the review
cohort's boundary answers "no member", the same answer as a stranger's, so no single reply tells a
blocked person they were blocked (a reader comparing replies over time - a face there yesterday,
gone today - can infer a change, as a chat would show it; both directions are proven against the
real `user_blocks` query in `mail-senders-blocks.integration.spec.ts`). A member with no photo, or who removed it in MiGallery, gets the
initials through the ordinary avatar path (seeded by their user id, as everywhere in the app; a
sender not known to be a member is seeded by the address).

**The client, no clock** (`mailSenderFaces.svelte.ts`). Only a face drawn on screen asks. Every row of
a burst asks in ONE request; a MEMBER answer is held for the life of the page, keyed by
the normalised address; a NEGATIVE one (no member, cannot tell) is dropped when a Mail screen opens and when the app returns to the foreground (`reaskUnmatchedMailSenders`: on Android a page lives for days, and a sender who joined or whose digest the nightly sync wrote would keep initials); both are forgotten when the reader changes or blocks/unblocks someone on this
device (every face on screen then asks again; an answer to a request sent before the forget is
dropped). A failed request is no answer: the initials stay and the next row drawn asks again. A
refusal about the READER - 403 (no mail class) or the daily cap - is held for the page: nothing more
is asked until the reader changes. `unknown` is held as "no member". The
face is the shared `Avatar`, so its cache and absence ledger serve it (`userAvatarCache.ts`; the
URL's token: [sessions](sessions.md#the-avatar-token)).

**Notifications.** The WEB banner carries the face as its `icon` ONLY from an answer the page already
holds (a sender the inbox or a conversation has drawn): **a new mail asks the server nothing**. The
watcher runs whether or not the Mail tab is on screen, and a lookup per arrival would hand the server
the senders as the mail lands - a second, continuous flow the face does not need. A sender the page
has not drawn yet gets the plain banner. The phones and the desktop are the next section.

### The new-mail notice draws the sender's face on Android (2026-12-20)

**Owner, 2026-12-20, "Liste sur le telephone"** (charter 1: no new flow to the server). The native watcher posts a notice with no page alive, so its
face comes from two things already on the device and NOTHING else - **no network call, ever, for a
face**:

1. **A sealed address-to-member map.** The page writes down the members its Mail screen ALREADY
   learned through the one sender lookup above (`mailSenderFaces.svelte.ts` -> `mailFacesMirror.ts`
   -> `mail_faces_remember`): no new lookup, no bulk directory fetch. Rust keeps it in
   `mail_watch/mail_faces_<account>.bin`, SEALED under the install's native cache key
   (`commands/mail_faces.rs`, `Purpose::MailFaces`, joined to `nativeCacheSeal.test.ts`), the owner
   inside the seal; **bounded by 500 addresses and 30 days** (a clock only as a bound on how long the
   device keeps a fact about a third party; the expired entries are dropped from the FILE at the
   watcher's read that met one, at every write and **at launch (iOS files) and at the first Mail write of a process (maps)**, never only hidden,
   and the iOS faces too). A lookup that answers "no member" for an
   address REMOVES it (a block made on another device, a member who left); "cannot tell" changes
   nothing. **What reaches the map, exactly:** the page asks again about the senders it holds as
   members each time a Mail screen opens and each time the app returns to the foreground
   (`revalidateHeldMailSenders`), so a block made elsewhere reaches the map the next time the app
   is opened - never earlier: the background watcher reads the map as last written, and makes no
   request to check. A sender that flips to "no member" leaves the map and, on iOS, loses its face
   file; one still a member refreshes the map's instant.
   **Only while the new-mail notification switch is ON (owner decision, 2026-12-20):** the Android
   map and the iOS face files are not written with it off, since nothing reads them and their names
   or entries would be a list of who wrote to the mailbox. (Android's `avatar_<id>.jpg` files are the
   chat push's existing mirror of every face drawn, Mail tab included, and are not gated: the claim
   is about the map.) The check runs when
   each write happens, so the switch-off erase is not undone by the next Mail visit. **One deleter:** Kotlin never deletes the file, it calls the JNI `nativeMailFacesErase`
   into Rust, which erases under the same lock as the page's writes, so a write in flight cannot
   bring a map back after it. Only members the reader may see: the answers are the
   server's, which already leave out a block either way, and **a block changed on the device erases
   the file at once** (the screen asks again and restates what it may still show). It is erased with
   the account's native mail state (`MailWatchVault.eraseFaces`, Rust `forget`: the switch off, D8,
   the account's deletion and local wipe, and the native end of a closed mailbox), at a chosen sign-out and at the account's erasure
   (`forgetMailFacesMirror`). Register C33 and the privacy policy say what, where and how long.
2. **The mirrored face file.** `files/avatar_<id>.jpg`, written by `avatarMirror.ts` when the page
   DREW that member (the chat pushes read the same file). A shared helper, `AvatarIcon.kt`, owns the
   file name, the bounded decode and the circle crop - extracted from the FCM service's companion so
   the two notifications cannot drift; its pure rules (`avatar/AvatarIconRules.kt`) run on a JVM.

`NativeMailWatcher.postNotices` asks Rust ONCE per batch for the members behind the senders
(`MailFaces.memberIdsOf`, JNI `nativeMailFacesOf`), and `MailWatchBridge.post` draws the large icon.
A sender the map does not hold, or a member whose file is not mirrored, gets NO icon - the plain
notice - said at debug once per reason per process. The page's own `notify` op (the app on screen on
another tab) carries the member id the page already holds.

**iOS.** The plugin's `icon` is a bundled resource name; its `attachments` take a local file
(documented for iOS). The page asks `mail_notice_face`, which COPIES the mirrored file (the system
MOVES what it is given, and reads the type from the extension, so the copy is named for the sniffed
type: jpeg, png or gif; a webp has none) and the banner attaches it as a thumbnail - only for a
member the page already holds, never a lookup. **On iOS `avatarMirror.ts` mirrors ONLY the faces of members the Mail screen
matched to a sender** (`mailSenderMembers.ts`; Android mirrors every face, for the chat push), so a
chat face is not kept unsealed on the phone; those files (`files/avatar_*`, pruned at 30 days) and
the banner copies go with the map's erasure events (`erase_mirrored_faces`). **The file names are
keyed:** `avatar_<hex>`, an HKDF-SHA256 of the member id under the install's cache key
(`keyed_face_stem`, purpose `mail-face-name`), so the directory listing is not the list; the banner
path (`mail_notice_face`) resolves the same name. **A store that began before an erase never lands
after it:** the page captures an erase generation before it reads the bytes and re-checks it (and
the membership and the switch) immediately before the call, and Rust refuses a store older than its
last erase, under the same lock as the erase (`store_mirrored_face`). The banner goes through
the plugin's `notify` command awaited directly: the plugin's JS `sendNotification` returns void and
never rejects, so a face the system refuses (it throws in `makeAttachments` and takes the whole
request) is only catchable on that call; it is then posted plain, said at warn. **Desktop: not supported** - the plugin's desktop path does not use `attachments`, so a desktop
banner has no face (the web's still does, from its `icon`).

**What a build cannot show.** All of this compiles and is unit tested; what a phone DRAWS is a reading
(`Reading owed - ` entry in the backlog file).

**The key, and what a rotation costs.** The digest is written ONLY by a full MiConnect sign-in (the
OIDC callback, `parseProfileClaims`), never by a session refresh, and a member stays signed in for
months. So a rotated or lost `SCHOOL_MAIL_DIGEST_KEY` is a near-permanent loss of every face: each
stored digest stops matching and is rewritten only when its account next signs in from scratch. Do
not rotate it without a reason that outweighs that ([MIGRATION](../../infrastructure/MIGRATION.md)).
How many accounts hold a digest against how many hold a class is the reading's measurement
(reading).

**Not built:** the desktop. The plugin's desktop path ignores `attachments`, so a desktop banner has no face (the web's does).

## D14 - a non-member's Gravatar, through Canari's server (owner, 2026-11-30)

**The decision** (owner, 2026-11-30, verbatim): *"J'aimerais que ce soit pratique comme GMail. On peut
imaginer faire ton compromis comme on fait Klipy non ?"* The compromise it answers: a sender who has
no Canari account gets their Gravatar, fetched BY THE CANARI SERVER and never by the phone, cached
with its negative answers, ON by default. Planned for `1.8.5`, stacked on D13
(reading).

**2026-12-05 - no school address's hash goes to Gravatar** (lead, review of #4323, reversible;
charter principle 1, *your messages are yours*): an `etu.emse.fr` / `emse.fr` sender never gets a
Gravatar, whatever Canari answered (`mailClassOf(address) !== null` is "no Gravatar", on the device,
before anything is hashed). A school sender is a person of the school whose face, if any, is their
Canari photo (D13); asking Gravatar about them would only tell a third party who writes to a school
mailbox. So the Gravatar is for OUTSIDE senders only, and the D13 cases that answer a member as a
stranger (a block, the review cohort's boundary, a shared digest) can no longer send a member's hash
out.

**The order of a face** (`MailSenderAvatar`): the Canari photo (D13) first; then, for an address
OUTSIDE the school domains, once Canari has ANSWERED "no member" and while the reader's switch is on,
the Gravatar; then the coloured initials.

**"Unknown" is not "no member"** (review of #4323). Canari has three answers, and only one opens the
way to Gravatar: a member's id (the Canari face), `null` - NOT RECOGNISED as a member - and `false`,
CANNOT TELL. `false` is what an estate without `SCHOOL_MAIL_DIGEST_KEY` answers (`{ senders: {},
unknown: true }`, never an empty match) and what a 403 means (an account without a mail class): such
a sender gets the initials and nothing is asked of Gravatar. `null` covers more than strangers, by
design: an outside address (never asked, it cannot be a verified member), a school address that
matches nobody, and three cases D13 answers exactly like a stranger so the reply reveals nothing - a
block either way, the review cohort's boundary, and a digest two accounts hold. Those three are
school addresses, so since 2026-12-05 they ask Gravatar nothing either (above).
A school sender whose Canari answer is still out asks Gravatar nothing, so a member's hash never
reaches Gravatar for a face Canari would draw. A member with no Canari photo keeps the initials of
`Avatar` (seeded by their id): the Canari answer decides, never a mix. The initials are drawn at
once and stay underneath; the Gravatar is laid over them in the same box when its bytes are in (no
layout shift), and it is asked only when the face comes near the viewport (`nearViewport`).

**Why chat-delivery, not core-service.** D13's lookup is core-service's because it reads `users`.
The Gravatar relay reads nothing of ours: it is an outbound image fetch, and chat-delivery already
holds every piece of one - the KLIPY relay's SSRF-pinned fetch (`ssrfSafeFetch`), the bounded
`TtlCache`, the relayed-image headers (`writeRelayedImageHeaders`, `nosniff`) and the per-account
throttler (`UserThrottlerGuard`). Putting it in core-service would copy all four.

**Charter 1 - the client hashes.** The device computes the SHA-256 of the trimmed, lowercased
address (the key Gravatar takes) and sends only that: `GET /api/mls/mail/gravatar?h=<64 hex>`. The
server never needs the address - Gravatar is asked with the hash - so it never receives one. D13
refused hashing on the wire because a digest of an address from a public directory IS the address
to whoever holds the directory; that remains true here and is said below. What the hash buys is
narrower: no plaintext address in a request, a log or a cache of ours.

**Charter 4 - Gravatar sees our server, never a reader.** As with KLIPY: Gravatar receives this
server's address, a constant User-Agent and the hash, never the reader's address, account, device
or reading time. The route is authenticated, so the device fetches it with its Bearer into an object
URL, never as an `<img src>`.

**The server** (`mail-gravatar.controller.ts`, `utils/gravatar.ts`):

- answers only while `platform_config.mail_mode` is `on` and only to an account whose stored mail
  class admits it (`student`/`staff`; not NULL, not `none`), read from `auth_db` per request
  (`mail-access.ts`, review of #4323): anyone else gets a 403 before the hash is read, and
  the client holds that refusal for the page;
- EVERY non-image answer (403, 400, 502/504, and "no face" as 200 `{"found":false}`; a 404 is reserved for no such route) carries a JSON body (`refuse`), and a face carries `X-Canari-Api` (`api-answer.ts`, exposed in CORS, read by `responseOrigin`): the client reads WHO answered from the `Content-Type` alone (`responseOrigin`), and a bodyless 404 was logged as "not proven to be the API" on every face (production 1.9.1, 2026-12-08). The route itself was never missing; a spec pins the client path to the controller route and the nginx location;
- asks `https://gravatar.com/avatar/<sha256>?d=404&s=128`; ONE size, so one cache entry per address
  (the largest face drawn is 44 CSS px, 132 device px at 3x); redirects refused, 5 s for the whole
  request. `gravatar.com` answers that URL itself, with no redirect (measured 2026-12-05: 404 for
  an address with none, 200 `image/png` for one with a face), so the host asked IS the final host;
- caches Gravatar's ANSWER per hash for 24 h - a face, or "none" (a 404, a type outside the
  allowlist, a face over the cap) - so an address is asked about once a day whoever reads it (a restart or an LRU eviction asks again);
  identical misses share one request; a failure to answer (5xx, redirect, timeout, unreachable) is
  NOT cached and answers 502/504;
- serves only PNG, JPEG, GIF or WebP whose BYTES are the type declared (magic number), 256 KiB at
  most (declared or streamed); never SVG; `nosniff`, and `Cache-Control: no-store` on every answer
  (review of #4323: the client holds each answer for the page, so a browser cache would only be a
  second, on-disk copy of which senders the reader saw);
- 120 lookups a minute per account (`UserThrottlerGuard`, after `HeaderAuthGuard`);
- NO HASH IN ANY LOG, NOT EVEN A PREFIX (review of #4323: 8 hex characters are 32 bits, enough to
  pick one address out of the school directory): the lines count outcomes instead - hits, misses,
  shared requests - once per kind and then at each power of ten (`RepeatCounter`). nginx drops the
  route's query from its access line, whatever its case or a trailing slash, and the route has its
  own `location` with `error_log ... crit`, so an upstream failure cannot print the request line;
  so does the auth subrequest every authenticated route passes through (`/internal/auth/verify`,
  review of #4323), whose errors are logged with the CLIENT's request line - the hash here, the
  socket and call tokens of `/api/ws` and `/api/call` (`Dockerfile.frontend`,
  `access-log-redaction.test.mjs`). On the device, a request line logged by
  the connectivity tracker (`trackedFetch.ts`) keeps its path and drops its query, since that log is
  uploaded;
- a failure is a signal: `[GRAVATAR] FALLBACK to initials` at warn, once per reason and then at each
  power of ten, never per request; so is an ANOMALOUS answer (not an image, over the cap, bytes that
  are not the declared type), which is cached like a "none" but said.

The cache is in process memory, like the GIF caches: chat-delivery runs as one instance, and a
restart only costs a lower hit rate. No Redis or table was added.

**The client** (`mailGravatarFaces.svelte.ts`, `mailGravatarSwitch.svelte.ts`). An answer - a face
or none - is held for the life of the page, keyed by the normalised address, and forgotten when the
reader changes (object URLs revoked). A failure is held as "none" for the page, said once per status:
the initials until the next load, never a retry loop - except a 429 from our own limiter, which is
no answer about the sender: nothing is held, and the face is offered again at the next EVENT that
shows the quota may have room - another face asking, or another answer coming back - never by a
timer. A 403 is an answer about the READER (the Mail switch off on the server, or no mail class):
held for the page, nothing more asked until the reader changes. At most 4 requests are out at once. Every ask carries the reader's switch, read again just before the
request leaves; turning the switch OFF drops the queue and aborts the requests in flight
(`stopMailGravatarAsks`), so no hash leaves the device after the gesture.

**The switch** "Photos Gravatar des expéditeurs" (Preferences, shown with the Mail tab): ON by
default (the owner's choice: Gmail-like convenience), per account and per device; the storage holds
only its OFF (`canari_mail_gravatar:v1:<id>`). Off, no hash leaves the device. **The OFF survives**
a closed mailbox (it is NOT one of the D8 keys) and a sign-out (review of #4323): the key names one
account and reveals nothing to another reader, and wiping an opt-out would turn the sending back on
behind the member's back (charter 1 and 3). Only the account's deletion sweeps it, with everything
else of an account that no longer exists (`accountLocalStorageKeysIn`).

**The accepted residual, said plainly.** Gravatar (Automattic, USA) sees the SHA-256 of each
sender's address it is asked about. A SHA-256 of an e-mail address is not anonymous: anyone who
guesses the address can test it, and a directory of addresses turns the hashes back into addresses.
So Gravatar learns which OUTSIDE addresses some Canari reader received mail from, about once a day
per address, without knowing which reader. Canari's server learns, at the moment of each request
and tied to the authenticated reader, the SHA-256 of each outside sender drawn on that reader's
screen - which D13 never sent - and keeps per hash only Gravatar's answer, unlinked to the reader,
for 24 h; no log line holds a hash or a prefix of one. Declared in the register
(C33, section 8: legal basis 6.1.f) and the privacy policy (sections 2, 4 and 5).

## The order: newest first in a list, oldest first in a thread (owner, 2026-12-05, thread reversed 2026-12-10)

Every list asks Partage for `sortBy: dateDesc` and the client never re-sorts or reverses a page (the
pagination append keeps the server's order, a page only being stably sorted on its rows' received date). An opened
conversation is laid out OLDEST first, the last message open at the bottom (2026-12-10, [mail-thread](mail-thread.md)); the
answer buttons sit in each message header (see below). There is no setting.

## A row's names and faces (owner, 2026-12-09)

Decision: [decisions/2026-12-09/mail-row-names-newest-first-and-faces-of-the-others.md](decisions/2026-12-09/mail-row-names-newest-first-and-faces-of-the-others.md).

**Zimbra lists a conversation's participants OLDEST first** (`SearchResponse` `c.e`, type `f`: the
order they first wrote; reported on the web 2026-12-09 - a thread Arnauld, Jacques, Anne showed
"Arnauld" and his photo - and zm-mailbox's `SenderList`, which appends as messages arrive; read from
source, not re-measured on Partage). The summary has NO date per participant (only the conversation's
own `d`), so `rowParticipants` (`lib/mail/mailFormat.ts`) reverses the server's list: newest first, each
person once, the account ("moi") always last. A person who wrote first AND last stands where they first
wrote, the one thing the summary cannot tell. `ConversationSummary.senders` stays in Zimbra's order.

- **Names** (`sendersLine`): at most three, then "+N" (`mail_senders_more`) counting the rest, "moi"
  included when cut off. ONE other person: their full display name ("Sandrine BONNY, moi"); two or
  more others: FIRST names, like an unnamed group of the chat (`mailFirstName`, the first word, trimmed
  by the chat's own `trimLabelName`): "Anne, Jacques, Arnauld"; "Marc, Léa, Anne +2".
- **Faces** (`rowFaces`, `MailRowFaces.svelte`): the OTHER participants, never the account. One is
  one face (the Canari photo, Gravatar or coloured initials, `MailSenderAvatar`); two or more are the
  two most recent stacked as in the chat's unnamed group, the most recent in front. The account's own
  face only when it is the only participant.
- **Selection** swaps the faces for one circle ([decision](decisions/2026-12-10/mail-list-selection-is-one-circle.md)).
- **The thread count** (owner, 2026-12-10): its own muted pill after the names on line 1
  (`data-mail-row-count`, aria-label `mail_thread_count`), never text of the subject, in every folder. The
  subject stays heavier (`font-medium` read, bold unread) than the muted regular fragment.
- **Sent keeps the senders' names**: a conversation summary carries only the `f` participants, not the
  recipients, so an "À : X" naming would need a new field read from `c.e` (not measured on Partage); until
  then "X, moi" names who wrote in the thread. Both photos of the two-face stack are clipped round.
- The thread view is chronological, oldest on top (2026-12-10): [mail-thread](mail-thread.md).

## What was measured (2026-11-27)

From public DNS, anonymous probes, and the owner's own account with the owner's approval. A session
token was used; the password never entered a transcript.

- `partage.emse.fr` is RENATER Partage, Zimbra `9.0.0_ZEXTRAS_9046` (CNAME
  `emse.partage.renater.fr`; the MX is `relay.renater.fr`).
- IMAP 993 and SMTP 465/587 answer; IMAP offers `AUTH=PLAIN` only (no OAuth); there is no JMAP. The
  ENT password logs in over IMAP and over SOAP (`AuthRequest`).
- The SOAP endpoint sends no `Access-Control-Allow-Origin`, so a web page cannot call it directly.
  The webmail sends `X-Frame-Options: sameorigin`, so it cannot be embedded.
- **From the production host, egress to Partage on 993, 465 and 587 is blocked; 443 is open.** That
  is the host production runs on, measured 2026-11-27 (D2).
- The account's features: filters are enabled but **forwarding in filters is disabled**; the new-mail
  alert to an address is enabled (`zimbraFeatureNewMailNotificationEnabled`); app-specific passwords
  are enabled but two-factor is unavailable, so they are probably unusable; ActiveSync and the Zextras
  mobile push are disabled. Zimbra does not send its alert when the alert address is the account
  itself. None of these is used: Canari writes no setting to the mailbox (D11, refused server path).
- **The prototype** (local, nothing deployed):
  - a ~60-line bun relay, WebSocket to TCP to `partage.emse.fr:443` only;
  - TLS 1.3 done in the client by `subtls` (pure JS on WebCrypto);
  - Zimbra JSON SOAP over HTTP/1.1 inside the tunnel.

  The results:
  - Partage negotiates `TLS_AES_128_GCM_SHA256`, P-256, RSA-PSS. Its chain (GEANT TLS RSA 1, then
    HARICA TLS RSA Root CA 2021) verifies from the HARICA root, and a wrong root is refused.
  - The relay saw handshake records, then application data only.
  - `GetInfo`, `GetFolder`, `Search`, `GetMsg` and `SendMsg` (to the account itself, accents intact,
    received) each took 80-225 ms, in bun and in headless Chrome.
  - `GetMsg` with `html: 1` returns Zimbra's defanged HTML.
  - A token from one login served every call. It lasts two days.

**Refused, and why.** A Roundcube-style webmail on our server would hold the password and read every
mail (principle 1), and would need a new service on a host we do not own. Mailu is a mail server, and
there is nothing to host. Framing the school's webmail is blocked by its own header.

## The lots

1. **Transport** (#4198, built) - the rustls crate, the relay route in `chat-gateway` (D5), the Tauri
   socket, HTTP/1.1 and Zimbra SOAP on bytes, the eligibility class (D1), and an end-to-end test
   against Partage with no credential ([as built](mail-client-transport.md)).
2. **The Zimbra client** (#4205) - sign-in, the token and the sealed password (D6), folders, search,
   conversations, reading, sending, drafts, actions (read, flag, move, trash, spam), the directory, and
   typed errors (D7, D8).
3. **The screens** (#4211) - the tab (D10) and the validated mockups, with Paraglide strings, the HTML
   sandbox (D9), and the register and privacy-policy lines for the relay's connection metadata.
4. **Android notifications** (#4212) - the persistent connection behind its switch, with the battery
   measurement.

## The tab offline (2026-12-06)

Read on the Mi 9T, `1.9.0-alpha.6`: cold start with the network off showed four tabs and "La boite mail de l'ecole n'est pas encore ouverte", and did not recover when the network returned. **Two causes.** (1) The tab and the screen went by `serverMailMode()`, which reads `off` until a live `/api/version` answer, and none can come offline. The eligibility is NOT a network fact (`schoolMailAddress()` is read from the device). (2) The `online` event fires before the reachability probe has restored the link, so its `refreshAppVersionCheck()` ran in the offline branch and asked nothing; nothing re-asked at the reconnect.

**The fix.** Every LIVE answer writes the switch to `localStorage` (`canari.mail.mode.hint`, `{ v: 1, mode }`, `lib/mail/mailModeHint.ts`). `mailTabMode()` (`stores/appVersionCheck.svelte.ts`) reads the live answer, else the hint, else `off`; ONLY the display reads it (`mailTabVisible`, `watchMailTab`, the `/mail` route), so the sealed copy (D15) opens offline. `serverMailMode()` and `serverMailModeKnown()` stay strict: the new-mail watch and the iOS background-refresh flag never act on a hint. The root layout also refreshes at `connectivity.onReconnect` (an event, no timer); the first live answer corrects the hint, and a wrong one is logged at warn (`the persisted mail mode was wrong`), its rate to be measured against cold starts. A switch turned `off` hides the tab and ends the client once the answer is known. **The hint reader imports `MAIL_MODES` from the LEAF `lib/mail/mailModes.ts` (no imports; `utils/appVersion.ts` re-exports it), never from `appVersion.ts`**: `appVersion` reaches `appVersionCheck.svelte` (`openExternal` -> `checkLinkSafety` -> `apiFetch` -> `auth`), which reads the hint at import, so in the built bundle the reader ran before `appVersion` had evaluated and saw `MAIL_MODES` undefined (1.9.1-alpha.1: `[MAIL] the stored mail-mode hint is unreadable ... reading 'find'` on every launch, and the hint never served a cold start; guarded by `mailModeHint.importCycle.test.ts`, as vitest cannot reproduce the order). **The cycle itself is cut at its SOURCE since the follow-up**: `utils/appVersion.ts` no longer imports `openExternal` statically (`openLatestAppUpdate` moved to its own module `utils/openLatestAppUpdate.ts`, which imports it statically, so there is no dynamic-import build warning; `appVersion.ts` takes `isTauriRuntime` from `utils/tauriRuntime`), so its static import closure never contains `appVersionCheck.svelte.ts`, whose import-time `hydrateFromCachedServerInfo()` reads that file's mode lists and `DEFAULT_MAINTENANCE`; guarded by `appVersion.importClosure.test.ts`. `loadCachedServerInfo` and `loadRetentionRead` log their catch (`[VERSION] ... unreadable and ignored`): the TypeError had been swallowed silently on every reload with a cached blob.

## The tab opens at once from the device copy (2026-12-09)

Owner, web, reload on `/mail`: the mail took ~1.5 s to show anything and "it feels like being signed out". **Measured from the console export.** Device key held at +0.0 s; the mail-tls WASM load ~0.6 s, the relay ~0.3 s, the TLS handshake 0.1 s, `AuthRequest` 0.45 s, `GetInfoRequest` 0.06 s; only THEN was the device copy (folder tree, last list) drawn. **Two causes.** (1) The copy was drawn only once the session was `ready`, though it is sealed under the device key and needs no network. (2) Between the tab being shown and the key arriving the session reads `needs_password` / `device_locked`, which `resumeOwed` did not cover, so the sign-in form was drawn (the "disconnected" look).

**The fix, all event-driven.** `MailClient.warmUp` draws the copy IN PARALLEL with the resume (`drawCopyWhileResuming` -> `MailStore.showDeviceCopy(mailbox, resuming = true)`) as soon as the key is held and a password is remembered (the copy is read for the remembered mailbox of THIS Canari account only; no key, nothing remembered, no copy: nothing drawn). While `MailStore.resuming` the screen shows a small "Actualisation..." line, never the offline banner (`copyBanner`); the session turning ready replaces the copy (`onReady`). A resume that ends without a mailbox (password refused, a non-network failure) withdraws the copy (`dropDeviceCopy`); a network failure keeps it and turns the line into the offline banner. `MailSession.resumeOwed` also holds for `needs_password` with `device_locked` while a password is remembered, so the screen draws the spinner panel (`MailStatePanel spin`), never the sign-in form, until the key arrives; a first open with no copy shows that spinner. `buildClient` starts `loadMailTlsEngine()` when a password is remembered, before the eligibility is read, so the ~0.6 s WASM fetch overlaps the rest of the boot (the relay itself is still opened by the first request). One `[MAIL] timing:` line at the folder tree gives the copy-drawn and session-ready milliseconds. Guarded by `mailClient.copyFirst.svelte.test.ts`. Reading owed: reading-owed-mail-opens-from-the-device-copy.

## A transport failure is not an expired session (2026-12-07)

Read on the Mi 9T, `1.9.0-alpha.7`, offline: ~24 directory lookups in a burst (one per keystroke) and the draft save all ended "La session mail a expiré". **Cause.** A cold start offline opens the mailbox before the Canari unlock holds the device key, so the session asks for the password with reason `device_locked`; `resumeOnDeviceKey` then resumes it, the network failure ends that resume, and the stale `needs_password` state remained, which `withToken` answers `session_expired` (`password-needed`) without sending anything. **Fix.** `withToken` treats `device_locked` with the key now held as "nothing missing but a sign-in": the call makes the renewal itself (the one shared `renewOnce`), so an unreachable network surfaces typed (`not_sent`) and the network returning opens the mailbox on the next call, no password. The recipient field takes `unreachable` from `store.offline` and does not ask the directory while it is true. Only a 401/403 class answer (a status code) may say the session ended. The cost is bounded: offline in `device_locked` with the key held, each call makes ONE serialized renewal attempt (the shared `renewOnce`) and fails typed, with no loop and no timer. The recipient field's `unreachable` is a prop fed from `store.offline` (no MailScreen wiring test); text already typed is not re-asked when the network returns, only on the next keystroke.

**The reading of the sealed copy and the owed send (D15, D16) passed** on the Mi 9T, `1.9.0-alpha.7`, 2026-12-07: the copy and a thread offline; a send queued offline ("1 mail en attente d'envoi", the flag sub-step not exercised on a real mailbox); exactly one send, once, after the network returned (but only after a background-foreground cycle, now its own entry); the sign-out confirmation naming the owed mail, then the login screen. The iPhone 12 half is not read.

## Open

- _2026-12-05: removed. No warning precedes the closing of a departing member's mailbox; the clear error already shown when it is closed is enough (owner, [decisions](decisions/owner-decisions-of-2026-12-05.md))._
- Production: the relay is on since the compute became unconditional; the lead flips `MAIL_RELAY_ENABLED` and `mail_mode` for everyone and watches Partage refusals for 48 h (no RENATER request, no re-measure of D2;
  the register line is already in).

### The network returns: the mail client follows the proven reconnect (2026-12-07)

Read on the Mi 9T, `1.9.0-alpha.7`: the mailbox retried ONCE on the browser `online` event, before DNS worked (`unreachable`), then never again; the app's own `[PROMOTE] Network is back` resumed nothing, and "Hors ligne · 1 mail en attente" stayed until a background-to-foreground cycle. `MailClient.followReconnect` now follows `connectivity.onReconnect` (the first answered request after an unreachable spell) and the screen edge, and no longer the bare `online` event: an open mailbox drains its outbox, one shown from the device copy tries to open, and a client in neither state is handled as below. No timer. Test: `mailClient.reconnect.svelte.test.ts` (fails with the `online` listener). The watcher's retry pause (`pauseUntilRetry`) ends early on the same proven reconnect and the screen edge, no longer on `online`. A reconnect with the session signed out or unavailable and no device copy (a cold start that failed `unreachable`) resumes it through `warmUp`; one with the session waiting for the member (`needs_password`, `closed`) resumes nothing and logs a warning. **The gap, stated:** the mail transport does not report to `connectivity`, so a drain started by a proven reconnect that fails `unreachable` AGAIN is retried by the next enqueue, the next return on screen or the next proven reconnect (another episode seen by the app's other traffic), never by a clock; the mail only owes the member that, and the entry stays sealed meanwhile.

## The design pass (2026-12-08)

Owner feedback on the Mail tab, from the Mi 9T:

- **Fields.** The glow on every compose field came from the shared `Input` (`controlClass`: a border, a fill and a 4 px yellow focus halo), which the composer only made transparent, never removed. `Input quiet` is a variant (`.ui-control--quiet`: no edge, fill or halo, row height kept); the shared look is untouched. The composer's To, Cc, Bcc and Subject lines use it, separated by hairlines; the caret is the only focus cue. An invalid quiet field falls back to the boxed look so an error stays visible.
- **Suggestions.** The directory list is `max-h-[40dvh] overflow-y-auto touch-pan-y` (it was unbounded inside the composer scroller, so with the keyboard open the page scrolled instead) and keeps up to 20 answers instead of 6. It does not trap the page scroll: no `overscroll-contain`.
- **One common header (2026-12-09, owner, [decisions](decisions/2026-12-09/mail-tab-common-header-with-smaller-title.md)).** The Canari phone header is shown on `/mail` like on every tab (`hidesPhoneHeader` is gone: #4609 had hidden it); the list's own title is the section title of Discussions and Communautes (`text-base font-bold`, `SidebarHeaderControls`), on phone and desktop alike, not the 28 px display face. Test: `MailScreen.searchField.svelte.test.ts`. On desktop, the folder and list cards are 0.75rem apart like every pair (`.sidebar-panel + .sidebar-panel`, `mailPanelGutters.test.ts`). The tab bar stays.
- **List.** Hairline between rows, no tinted background for unread (bold sender and subject carry it), the filter chips on one scrolling line.
- **Answer buttons and the quote (2026-12-09).** Reply, Reply all (only when the message has other recipients) and Forward are icon buttons in EACH message header, beside the date (`data-mail-message-actions`); the bar under the thread is gone. In the composer the body field holds only what the reader writes: a reply's or forward's quoted original is split off (`splitQuote`), shown below the field collapsed behind a "..." toggle (attribution then the original, chevrons removed, left rule) and joined back on send, on save and in the device copy (`joinQuote`, `bodyWithoutQuote`), so the wire text is byte-identical to what `replyMessage` and `forwardMessage` build. A kept copy whose text no longer ends with the quote keeps its text and drops the quote (nothing shown twice). The field grows with its text (the dialog scrolls as one surface) and the free height below it puts the caret in the field.
- **Day headings, preview length, chip thumbnails (2026-12-17).** The list opens each run of a day group (`mailDayGroup`: today, yesterday, the week, the month, older) with a sticky heading in `MailList` (the row keeps its date); Settings > Preferences "Longueur de l'aperçu" sets one, two or three lines of preview per device (`mailListDensity.svelte.ts`, `ACCOUNT_KEY.mailPreviewLines`, passed down by `MailScreen` as `previewLines`); a picture chip in the composer draws a thumbnail (`MailChipThumb`, `chipThumbEligible`). A new mail whose body starts with a reaction sentence raises no banner (`isReactionNotice`, `nativeIsReactionFragment`, applied in the watcher before the notice is made, so the cursor still moves). [decision](decisions/2026-12-17/mail-list-density-and-day-groups.md).
- **Search in the header (2026-12-20, Gmail's shape).** The permanent field row under the title is gone. The header (`MailScreen`) draws the folder title, a magnifier (`data-mail-search-open`) and, on phones, the "+"; the magnifier (or the `/` key on the wide layout) turns the header into the shared `SearchRow` field (`#mail-search`, focused as it mounts) with a close button before it (`data-mail-search-close`). Closing, or Escape in the field, lists the folder again only when the store holds a search; text typed but never submitted is just emptied, nothing is listed. Picking a folder closes the field too. The field takes the focus only when the magnifier or `/` opens it, never on a remount. The field starts open whenever the store holds a search (a remount never hides a filter under a title). The form, submit and empty-field logic moved from `MailList` to `MailScreen`; the quick filters stay in the list. Tests: `MailScreen.searchField.svelte.test.ts`, `mailPanelGutters.test.ts`. **Owed: one phone reading** (magnifier, keyboard opens, close restores the title, the "+" still opens the composer).
- **Unsubscribe (2026-12-24, client side only).** A mail whose `List-Unsubscribe` header (already read, `listUnsubscribe`) names a `mailto:` or an `https:` entry shows a link "Se désabonner" above its body (never in the Junk folder: unsubscribing from spam confirms the address is live; read strictly: one plain `to`, cc and bcc dropped, an https URL must parse with a host and hold no blank or control character, a header over 2000 characters is ignored; the check is silent, the click logs) (`mailUnsubscribe.ts`, `unsubscribeTarget`): a `mailto:` opens the composer prefilled through `mailtoMessage` (subject defaults to `unsubscribe`, the user presses Send), an `https:` URL goes through `openExternal` (Safe Browsing gate, no site handoff); `http:` and every other scheme are dropped. No RFC 8058 one-click POST and no snooze: both refused ([decision](decisions/2026-12-24/mail-snooze-and-one-click-unsubscribe-refused.md)).
- **Left for later:** [p3-mail-design-benchmark-follow-ups](backlog.d/mail-client-for-the-school-mailbox.md#p3---mail-design-the-benchmark-improvements-that-need-more-than-styling).
- **Account block.** The folder column header shows the member's photo (shared `Avatar`) and NAME as the title, the address below ("Mail de l'ecole" dropped). **Desktop cards.** Folders, list and reader are the chat's own `.sidebar-panel` / `.chat-thread-panel` cards on the tinted ground; the list title is `text-base font-bold` like "Discussions".
- **Reader.** On desktop one header row: subject and star left, the action icons right (`MailActionBar inline`); the reply buttons follow the last message instead of a pinned bar; the phone keeps its top app bar. The recipients line is one button: click shows every name and address (To and Cc apart), click again folds it (`foldRecipients`). Opening rule (`initiallyExpanded`, `lib/mail/mailThread.ts`): a lone message opens expanded; in a thread the LAST and every unread one do, earlier read ones stay collapsed and clickable ([mail-thread](mail-thread.md)).
- **Filter chips (Non lus, Suivis, Pieces jointes) did nothing.** Cause: the screen's `view` is only set by the screen that opened the list; when the store was already opened (the badge warm-up) it stayed `null`, and `onQuery` / `refresh` ran `if (view) ...`. Fix: `activeView(view, store.currentFolderId)` derives the view from the store's folder; the query is Zimbra's (`is:unread`, `is:flagged`, `has:attachment`), no local filtering. Tests: `mailView.test.ts` (one per chip).
- **Tout marquer comme lu.** One `FolderActionRequest op=read` on the folder listed (`MailStore.markFolderRead`), optimistic with a rollback and a typed, logged failure; the folder count and the badge follow through `refreshFolders`. Not offered for a search or the Suivis view, and refused (`transport`) offline since a folder-wide read cannot be replayed as ids.
- **Delete key.** On desktop, Delete (Backspace on a Mac) on a selected or open mail runs the SAME `apply('trash')` as the trash button, then opens the next mail (`mailShortcuts.ts`); ignored while a field has focus; the key is named in the button's title. It never permanently deletes: the Corbeille's "Supprimer definitivement" stays the menu action.
- **Row menu and star.** Right click (desktop), long press (touch), the Menu key or Shift+F10 on a row opens `MailRowMenu` (the shared `MenuList` in the app's popover shell, Esc and outside click close it, focus returns to the row): Ouvrir, lu / non lu, Suivre / Ne plus suivre, Archiver (not in the archive), Deplacer vers, Supprimer (to the Corbeille). A menu only NAMES the action (`MailRowMenuKey`); `MailScreen.rowAction` runs the same `apply` as the buttons, so there is one handler per action. A star on each row flips the flag (visible on hover or focus on desktop, always once flagged, hidden on phones). A flag in a filtered list ("Suivis", the flagged chip) re-asks the server instead of flipping locally, so the row leaves at once. Selection on touch is the avatar press (the hold now opens the menu).
- **Swipes (a setting per device, owner 2026-12-10).** Settings > Preferences, "Glisser vers la gauche" and "Glisser vers la droite" (drawn where the Mail tab is) each pick archive, delete, mark read / unread, flag / unflag, move to a folder, or no action. **The defaults are the old swipe exactly** (right = read / unread, left = Archive); an absent or unreadable value reads as the default, never as "none". The choice is context aware (`mailSwipeActionFor`): "archive" in the archive folder is "unarchive" (back to the inbox), and "delete" in the Trash is a RESTORE to the inbox, never a permanent delete from a swipe ([decision](decisions/2026-12-10/mail-swipe-actions-are-a-setting.md)). The revealed colour, icon and words follow the action (`MailRow` `swipeLook`); a "none" side does not move the row. Same shared `apply` as the buttons. **EVERY swipe offers an "Annuler" pill**: a move (archive, unarchive, delete, restore, move) sends the messages it moved back to their own folders (`undoMove`); a toggle (read, flag) reads the messages BEFORE and puts back exactly the ones it changed (`mailToggleUndo.ts`, `undoToggle`), the conversation-level inverse when they could not be read. The "Suivis" view now offers the move undo too (each message returns to its own folder). **A move owed to the outbox (offline, or queued after a transport failure) has the pill too**: the origin is the folder being viewed, `store.actSlotted` returns the outbox slot, and the undo (`undoQueuedMove`) CANCELS the still-owed slot (`MailOutbox.cancelAction`, under the same Web Lock as the drain, decided from the durable entry, so nothing is sent and the rows come back in place); a slot the drain already replayed is undone by a move back to the folder viewed. ONE pill is shown (never a "queued" notice then the pill); only the "Suivis" view (no single origin) still says "queued" with no pill. **Only the LATEST action is undoable**: a new undo pill REPLACES the one on screen and a plain notice never replaces a pill but waits behind it (both are the single held pill of the notices, #4706). Stored per device and account in `localStorage` (`ACCOUNT_KEY.mailSwipe`, `mailSwipeSetting.svelte.ts`); the in-memory copy is dropped at account erasure and re-read on a `storage` event, so another tab's change shows. Colours: `bg-accent` (read, move), `bg-green-solid` (archive), `bg-red-solid` (delete), `bg-amber-warn` (flag).
- **HTML body in dark mode** (`mailHtml.ts`, `MailHtmlFrame`). A mail that sets no colours is drawn on a transparent frame in the theme's text colour, padded 12 px. One that sets colours is adapted in dark by an injected CSS inversion (`invert + hue-rotate`, images re-inverted; no script, sandbox and CSP unchanged) and the control "Afficher les couleurs d'origine" above the body renders it untouched on a light panel. Light mode is unchanged except the padding.

### Review follow-ups (2026-12-08)

"Tout marquer comme lu" shows only when a whole folder is listed (no query, a folder open, something unread: `canMarkFolderRead`). The action takes the same `actTurn` as `act` and `decide`, waits for the outbox to drain and is refused (`behind-owed-actions`) if it still owes, so it never overtakes an older queued `unread`. A failed read restores only the rows it changed, and a live `reloadListed` mid-flight keeps the rows the optimistic read cleared (`clearedByFolderRead`). The Delete key ignores key repeat and an open compose; the row menu traps Tab. On the phone `/mail` wears the same top bar as every tab: the phone header owns the status strip, one surface ([section-backdrops](frontend/section-backdrops.md#the-top-bar-one-surface-glass-or-solid)).

## The search belongs to the list, and a new list starts clean (owner, 2026-12-08)

A member searched, left the Mail tab, came back: the field was empty ("Rechercher dans les mails", filter "Tous") under a list of the two hits. The field and the pills were screen state, the query was store state, and a remount parted them. Emptying the field with its native clear button fired no submit either, so the list stayed filtered.

- **One source of truth.** `MailStore.searchText` and `MailStore.filter` (set by `openFolder(folderId, query, { search, filter })`, cleared by `reset`) hold what the reader typed and picked; `query` stays the two ANDed, as the server is asked. `MailScreen` draws the field from the store, so a remount shows the search the list is filtered by.
- **Emptying the field, by any means, lists again without the search** (`MailList.clearedSearch`, on `input`).
- **Owner's rule:** changing folder, view or quick filter (Tous, Non lus, Suivis, Pieces jointes) CLEARS the search: the field empties and the full list of the new folder or filter is shown. A search stays only on the same folder and filter, and always shows in the field. Pressing the filter already picked keeps the search.
- Tests: `MailScreen.searchField.svelte.test.ts` (remount, emptied field, folder change, filter change, field vs list), `mailStore.svelte.test.ts`.

## The usual tools (2026-12-08)

- **Select all, and the whole folder (2026-12-09).** The selection menu has a "Tout selectionner / Tout deselectionner" entry (`store.selectAll()`, also Ctrl/Cmd+A): it selects the conversations LOADED. When every loaded row is selected and the server holds more (`hasMore`), `MailSelectBanner` (under the bar) offers "Selectionner toutes les conversations de <dossier>"; pressing it calls `store.selectWhole()`: Zimbra reports NO conversation total (the folder's `n` counts messages, a `SearchResponse` only says `more`), so the count IS a walk of the folder's (or search's) pages for ids (`collectAllIds`, 500 per page, ends on the server's `more`), exact and the same set the action then runs on. The selection becomes a MODE (`wholeTotal`, `wholeSelected`: every counted id still selected; a toggle, a clear, another folder leave it) and the banner says "Les N conversations sont selectionnees. Annuler la selection". A bulk action in that mode (archive, trash, delete, read, unread, move) runs through the SAME `act` / `archive` the buttons use, in batches of 200 ids (`runInBatches`, `store.actWhole`), one after the other: progress is `store.wholeProgress`, a TRANSIENT failed batch (transport, not_sent, relay_unavailable: typed by kind) is counted and the rest CONTINUE, any other (auth, a refused request, and the WAIT kinds relay_cap, try_again, maintenance) STOPS the run, says what failed and keeps every id not done selected; the bar is disabled and a press refused while a run goes, and batching depends on SIZE (any selection over 200, such as a retry of the failed ids, goes in batches and is confirmed too), the folder counts reload once after the run, no timer; the list updates as each batch lands. A delete or trash first asks the confirm dialog naming N (`wholeConfirmText`). No undo toast in this mode (it would read every message first). No query-level Zimbra op is used: `ConvActionRequest` takes ids only, `FolderActionRequest` offers `read` and `empty` only. Decision: [owner-decisions-of-2026-12-09](decisions/2026-12-09/mail-select-the-whole-folder-in-batches.md).
- **Desktop selection.** Avatar click toggles, Ctrl/Cmd+click toggles, Shift+click selects the range from the row last toggled (`store.selectRange`, `mailSelection.rangeBetween`). On hover the photo fades and a faint check appears over it (selected: the check is full, the photo stays; selection mode: every row shows the faint check). Phone keeps the long press; a tap toggles once selecting.
- **Keyboard (wide layout only).** One pure map, `mailKeyAction(event, mac)` in `mailShortcuts.ts`; `MailScreen.onKey` only dispatches. Ctrl/Cmd+A select all, Escape clears the selection or closes the thread, Delete (Backspace on a Mac) trash, E archive, Shift+U unread, Shift+I read, R reply, A reply all, F forward, C compose, `/` search, J/K next/previous, `?` the help sheet (also a button in the header). Silent in a field, a contenteditable, a dialog, a menu, and while the composer or a sheet is open. A held key acts once (`repeat` ignored, except J/K). Delete inside the Trash does nothing (no permanent delete by key). Keys act on the selection, else the open mail.
- **Mark all read** is the existing one-request `FolderActionRequest op=read`.
- **Empty trash / junk.** A danger button at the top of those two folders (`canEmpty`: an ALLOWLIST of the trash and junk roles, never a search result, never offline), behind a destructive confirmation, one `FolderActionRequest {op:'empty', recursive:true}` (the webmail's "Empty Trash"; `recursive` also empties subfolders). The confirmation names the subfolders that go with it (`emptyConfirmText`, count from `subfolderCount`), since `recursive` deletes their mails too; the store refuses, logged, when the folder confirmed is no longer the one listed. A thread kept open when its mail disappears is closed by the screen.
- **Undo.** After an archive, trash, spam, not-spam or move that was APPLIED (not queued offline) a toast offers Undo. It moves back EXACTLY the messages that action moved, by MESSAGE id (`MsgActionRequest`), never the whole conversation: BEFORE the action the screen reads each conversation's messages (`store.messagesToMove`, a `GetConvRequest` without bodies) and keeps `{id, folderId}` of those the action will really take (`movedMessages`: not the messages in Trash, Junk, Sent and Drafts nor in their subfolders - the same rule as the conversation `tcon`, read conservatively since the subtree reading of `t` and `j` is unverified here - and not those already in the destination, for which the server's move is a no-op). So a message trashed or archived on an earlier day is not pulled out by the undo of a later action, and a message from a user folder goes back to ITS folder. The undo is one message-level `act` per ORIGIN folder through the same durable queue (`store.undoMove`, `groupByOrigin`; `mailUndo.moveDestination` names the destination); an owed one is stored with `target: 'message'` in the outbox entry, keyed `msg:<id>` for the per-item order (an entry with no `target` is a conversation action, so older entries replay as before). The reads run six conversations at a time. When the messages cannot be read before the action, or offline (nothing is read: the action is only queued), no undo is offered: a guess would move other messages. No timer delay, no undo for a permanent delete or the Suivis view (no single folder to return to).

### The list is a Discussions list (2026-12-09, owner)

`MailRow` takes `ConversationTile`'s geometry: `h-18`, `gap-3 px-3`, the `xl` avatar size (`h-14 w-14`), `text-sm` first line, no divider (`li` has no border). Line 2 is one truncated span: subject (main colour, bold while unread), the count digit, then " · " and the fragment (muted); the clip ends the line. The row keeps its own swipe, selection and star, so the component is not shared with `ConversationTile`; the sizes are the same classes. On PHONES create is a "+" in the screen's header (`MailScreen`, `data-mail-compose`, beside the magnifier; it sat beside the search field until 2026-12-20) and the floating button (it hid the last row) is removed; on DESKTOP the folder column keeps its big "Ecrire un mail" button (owner, 2026-12-09). The selection bar is close, a one-line count, Archive, Delete and "..." (select all and read toggle in the menu, `mailSelectionMenu.ts`). The phone header shows the bell, launcher and avatar on every tab (`phoneHeaderControls`). Tests: `MailRow.svelte.test.ts`, `MailList.svelte.test.ts`, `mailPanelGutters.test.ts`. **Owed: one phone reading** (the rows against Discussions, light and dark; the "+" opens the composer).

### Undo send (owner, 2026-12-10)

"Envoyer" writes the send to the outbox (D16) with a `notBefore` of now + `UNDO_SEND_MS` (5 s) and attempts nothing; the screen shows the pill "Envoyé · Annuler" (`undoSendPill.ts`, owned by `MailScreen`). `drainOnce` skips a send whose `notBefore` is ahead and arms a wake-up (a nudge only), so the first drain after the window sends it, once, under its own suid, even after a kill; a send that succeeded after a window is silent, a failure or a hold is still told. `MailOutbox.cancelSend(slot)` runs under the same Web Lock as the drain and acts only if the entry is still there, kind send, never attempted, not held and inside its window. THE TAKE-BACK NEVER DELETES THE MAIL: it first writes the message (text, uploads) as a DEVICE DRAFT of its composer's slot (`takenBackSlot`, the sealed store of `mailLocalDraft.ts`) and clears the outbox entry only once that write succeeded, so the content moves from "to send" to "draft" and is never in neither place (a kill between the two leaves both: the mail goes out once and a draft waits, never a loss; a draft that cannot be written leaves the send queued). It returns the message and the composer reopens with it (`keep`: the composer then owns the draft and clears it once the server holds the mail). The pill outlives the screen but its restore writes INTO the screen, so leaving Mail ends the pill (`undoSendPill.leave`): the undo is forfeited, never the mail, which still leaves at the end of the window; a take-back already in flight when the screen leaves has already become that draft, and a small pill says so (`mail_undo_send_kept_as_draft`). There is no requeue path any more. A `notBefore` further ahead than the window itself (a clock that went BACKWARDS) is treated as due, never as a send held for an hour (`windowOpen`). A send queued just before the app is backgrounded leaves at the NEXT drain (the app back on screen, back online, a session ready), not at the instant the window ends: the wake-up timer does not fire in a frozen page, and the entry is durable. Otherwise it returns null and the pill says it is too late. Items inside the window are hidden from `items` (the list of what is owed). Tests: `mailOutbox.svelte.test.ts` ("the undo window", the clock going back), `undoSendPill.test.ts` (the screen leaving). Decision: [every notice is a small pill](decisions/2026-12-10/every-notice-is-a-small-pill-and-a-sent-mail-can-be-taken-back.md). Transport background: [mail-client-transport](mail-client-transport.md).

## Autosave of the draft (owner, 2026-12-16)

Ask: after a few seconds of inactivity, the mail being written lands in Drafts. `lib/mail/mailDraftAutosave.ts` (`DraftAutosave`, wired in `MailCompose.svelte`) does it:

- **When**: `MAIL_DRAFT_AUTOSAVE_IDLE_MS` = 4 s after the last change. The timer only decides when to LOOK; **whether to save** is a content fingerprint (every field but the draft id), so an unchanged mail never re-saves and the id the server answers is not an edit.
- **Replace, never pile up**: the id `SaveDraft` returns is put on the message, and every later save (autosave, close, send) carries it. A send carries it too, so the sent mail removes the draft as before.
- **One in flight**: a timer firing during a save owes exactly one follow-up, which reads the latest content when it runs. A close or a send cancels the timer and waits for the running save first, so it never overlaps one, and a close whose content the autosave already holds saves nothing more.
- **Failure and offline**: a failed save is logged at warn with its classified kind and shown as "Brouillon non enregistré" in the status line (no toast per keystroke), with no timer-driven retry; the next change or the mailbox coming back (`unreachable` turning false) tries again. While `unreachable` or `navigator.onLine === false` no attempt is made. The sealed device copy (D15) is independent and keeps working.
- **What Zimbra does on its own (checked 2026-12-16)**: nothing, for a message composed through SOAP. Its own web client autosaves from the browser (an interval preference driving `SaveDraftRequest`); the server never creates a draft by itself, and a draft exists only because a `SaveDraftRequest` was sent (the SOAP reference describes `id` on `m` as "updating an existing draft" and returns the saved draft's id; it does not say whether the id survives, so the composer ADOPTS the id every save answers, which is correct either way). So there is nothing to fight and nothing to ignore: one composition = one draft id.
- **One draft per composition, every path**: the id lives on the composer's message and is carried by the idle autosave, the close save and the send (`did`, which deletes it). A composer opened with an existing `draftId` (a draft made by the Zimbra web UI or an earlier session) replaces that draft. Today no screen reopens a Drafts-folder message in the composer; the one that does must open it with `draftId` set to the message id, and the tests (`MailCompose.svelte.test.ts`, "opened from an existing draft") hold the rest.
- **Stops for good** once the server holds the message (sent, or saved by a close).
- **Attachments across autosaves, and the device copy queue.** ONE model, no part-to-chip mapping ever (it replaced a five-flag name-matching proof, which could not be sound: Zimbra renumbers every part and names none). Every chip has a local source: a file attached here keeps its bytes (`sources`, released on destroy), and the files of a REOPENED draft are chips from the very read that opened it (`keptFiles`, `kept:<part>` ids, real filename and an X, part of the opened baseline so not an edit) with NO download at open (mobile data): their bytes are fetched (`fetchKept`) ONCE, in the prepare phase of the first save that would REPLACE the opened draft (the original message id and part ids die with that save and are never used again), so a failed fetch commits nothing and that save does not happen (blocked line, retried on the next change); a send, which keeps the draft, fetches only what a rebuild needs. A save needs ONE record, `saved: { draftId, partIds, chipIds } | null`, seeded from the open read of a reopened draft and afterwards written ONLY from a successful read-back (`readBackSaved`, `MailApi.message`) of the save that carried exactly `chipIds` and whose stored attachment count equals the parts it carried (otherwise untrusted, logged); the close path also clears it before its save; a failed save, a failed read-back or a save in flight leaves it null. `soundOutgoing` then decides by comparison, with no special case for a removal or an add during a save: every saved chip id still present -> KEEP all parts by `mp` (the part ids of that read-back, as `OWN_DRAFT` parts) and send only the files added since; otherwise (a removal, or no trusted read-back) REBUILD: every chip is uploaded afresh from its source, `aid` parts only and no `mp`. An upload id is spent by use (`spent`), so it is NEVER named twice: a chip already sent is uploaded again from its bytes. Nothing is committed on a failed upload (`mail_attachments_rebuild_failed`, the chips stay). Attaching is refused with a toast (`mail_attach_busy`) once a send or a close began, and a close first waits for the uploads already in flight, so a file is never silently lost; removing is ignored while one is in flight. The fingerprint takes a reader-level `attachedKey` (chip upload ids, foreign forwarded message ids), never a Zimbra part id: part ids change at every save and would re-save for ever. `adoptSavedId` is awaited inside the save (`onSaved`), so a close or a send waits for it. The device copy has ONE write queue: each write carries the slot and base it was typed under, and the slot move is an item of the same queue, so no write lands on a slot the move cleared and none carries the old base into the new slot (`MailCompose.svelte.test.ts`, "a write in flight when the id is adopted"). An upload the server named nothing carries `filename: null`, never an empty string. The autosave snapshot is empty while a close is saving (`closing`), so a slow close save never races a second `saveDraft`. The upload placeholders are `$state.raw` (a proxied entry never equalled its source, so the send button stayed disabled after an upload).

## Offline, a sender's face is deferred and never an ERROR (2026-12-13)

Read on the Mi 9T, `1.9.0-alpha.7`, network off: `N sender(s) not looked up (TransportFailureError)` and `FALLBACK to initials ... Gravatar not answered` at ERROR. Offline is expected, so the classification was wrong, not the level. Both face lookups (`mailSenderFaces.svelte.ts`, `mailGravatarFaces.svelte.ts`) now ask the connectivity store first: known offline means no request, nothing held, ONE debug line, and the next draw (senders) or the reconnect (both stores, `connectivity.onReconnect`, bumping a retry epoch that `MailSenderAvatar.svelte` reads in its effects, so a mounted avatar asks again by itself) asks again. A `TransportFailureError` under an ask that began online is classified at the throw (`isTransportFailure`): debug, nothing held as "no face". Any other throw keeps its ERROR. Tests: `MailSenderAvatar.reconnect.svelte.test.ts` (the reactive path), `mailSenderFaces.svelte.test.ts`, `mailGravatarFaces.svelte.test.ts`. The cold-start sign-in flash of the same reading was already closed by `resumeOwed` (a `device_locked` session with a remembered password is a wait, never the form: `MailScreen.reload.svelte.test.ts`, `mailClient.copyFirst.svelte.test.ts`).

- **Font (2026-12-16, owner, [decision](decisions/2026-12-16/mail-font-canari-by-default.md)).** The picked font is applied to the writing `<textarea>` itself (`mailEditorFontStack`; it was set on the preview only, so choosing did nothing visible). The composer opens on `canari`; `default` is "System" and sends no font; an untouched default sends none either (`mailFontPicked`), so a plain mail stays plain text. The reading frame's base font is Nunito latin embedded as a `data:` URL (`mailHtml.ts`, `MAIL_FRAME_FONT_STACK`), a mail's own font winning. The woff2 is a copy in `frontend/src/lib/assets/mail/` (the package `exports` hide `files/`; `nunito@5.3.1`), imported with `?inline`; the @font-face and the whole base sheet are built ONCE at module level, so open frames share one string. **Cost:** about 52 KB of base64 per OPEN frame in its srcdoc, parsed by each frame (N open frames = N copies in the browser); a folded message builds no frame. **Not taken:** a static hashed asset behind a `font-src` entry (one fetch, cached across frames), because it changes the frame's CSP and needs the owner. Tests: `mailFont.test.ts`, `MailCompose.svelte.test.ts`, `mailHtml.test.ts`.

## Resuming a draft from the Drafts folder (2026-12-16)

Owner screenshot, web, production: the Drafts folder listed his draft as "Expéditeur inconnu" with a "?" avatar, and a press opened an empty thread (the thread leaves folder 6 out, [mail-thread](mail-thread.md#drafts-scrolling-and-the-fallback-warning)). A draft has no sender worth showing and nothing resumed it.

- **The row** (`MailRow` `draft`, set by `MailList` when the folder role is `drafts`): the recipients ("À : Bob DURAND", several by first name, at most three then "+N", `recipientsLine`/`recipientFaces` in `mailFormat.ts`) or "Sans destinataire", plus a red "Brouillon" marker. `ConversationSummary.recipients` is the `e` entries of type `t`. **Owed on dev, not measured:** that a conversation search in the Drafts folder carries `t="t"` entries (read from the Zimbra source, not seen on Partage); if it gives none the row says "Sans destinataire", which is wrong only for a draft that has recipients.
- **A press** (`MailScreen.openRow`): in Drafts it reads the conversation (`GetConvRequest`), takes the message whose folder is the open folder, and opens the composer on `draftMessage(message)`: to, cc, bcc, subject, text, the font recovered from the saved html (`fontOfHtml`, the `<div style="font-family:...">` `composeSent` writes), the server attachments as existing parts (`forwardedParts`), what it answers (`origid`, `rt`, In-Reply-To) and `draftId` = the message id. A draft that cannot be read says so in a toast (`mail_draft_resume_failed`); nothing navigates.
- **One composition, one draft.** `draftId` rides every save (`SaveDraftRequest` `m.id`: it REPLACES the draft under a NEW id, so the id changes on every save) and a send removes it (`m.did`). Deleting from the list is unchanged (it acts on the conversation). A conversation holding several drafts opens the NEWEST (by date) and logs a warning.
- **The kept device copy** (sealed, one slot per composition) keeps its slot across saves by FOLLOWING the draft id: a resumed draft has the slot `draft:<id>` (`RESUMED_KIND`, `mailDraftSlot`), and before opening `adoptKeptCopy` moves a copy of the SAME `draftId` from the `new` / reply / forward slots to it (cleared only once the move is written). After each save the composer calls `adoptSavedId(saved)` (exported by `MailCompose`): it sets `draftId`, then `moveKeptCopy` rewrites the copy under the slot of the new id, so a kill after a save still finds the text. Residual: a kill between the server save and the slot move leaves the copy under the old id; it is orphaned (same text as the server's minus typing after the save), never restored, and erased at sign-out.
- **The server wins when it moved on.** The kept copy of a resumed draft records the server draft's date it was typed on top of (`basedDate`, `null` once this composer saved the draft itself) and its `draftId`. `keptCopyIsCurrent`: same id, and the same date when the copy has one. Otherwise the draft was edited elsewhere (another client, another id): the server text opens, the copy is cleared and the reader is told (`mail_draft_server_newer`).
- **Part references survive a re-id** (contract for the autosave). A server-held attachment of the draft is a `forwardedParts` entry whose `messageId` is the sentinel `OWN_DRAFT` (`'@draft'`, `mailTypes.ts`); `ownDraftParts` (`zimbraRequests.ts`) resolves it to the CURRENT `draftId` when `attach.mp` is built, and drops it with a warning when there is no id. Nothing rewrites `forwardedParts` on a save, so an autosave fingerprint needs no part ids, and it must only call `adoptSavedId(saved)` after each save that returns a new id.
- **Keyboard** next/previous is off in Drafts (it navigates threads, which a draft is not).
- Tests: `MailScreen.drafts.svelte.test.ts` (row, resume, replace-on-save with the part, untouched close, Inbox unchanged, newest of several drafts), `MailCompose.svelte.test.ts` (server newer than the copy, slot follows the id), `zimbraRequests.test.ts` (sentinel resolution), `mailCompose.test.ts`, `mailLocalDraft.test.ts`, `mailFont.test.ts`, `mailFormat.test.ts`, `zimbraParse.test.ts`.

## The attachments of a message being written can be opened and saved (owner, 2026-12-16)

A chip of the composer (a file attached here, or a file of a reopened draft) opens in the SAME viewers as a
received attachment and saves through the SAME path: `mailAttachmentView.svelte.ts` (`AttachmentViewer`: open in
`MailAttachmentViewer` or, with no viewer for the type, save; `save` = `downloadDecryptedFile`, the document picker
where the platform offers it, Android's `save_staged_document_as` path included, a toast with the outcome). `MailThread`
and `MailCompose` both use it, so there is one implementation, not two. Where the bytes come from stays with the caller:
the reader downloads the part, the composer reads the `File` it kept (`sources`) or, for a file of a reopened draft not
fetched yet, downloads it from the draft once (`fetchKept`, kept for the first replacing save and for the next open); a
failed fetch is told ("... was not attached", `mail_attach_failed`) and logged, and opens nothing. Chips: the name
opens (or saves, for a type with no viewer), a download icon saves, the cross removes. No file name is logged.

**Uploads are sliced and show real progress** ([transport](mail-client-transport.md#an-upload-is-sent-slice-by-slice-owner-2026-12-16)):
the chip of a file being sent shows the percentage of the bytes that really left and a cross that stops it between two slices.
Tests: `MailCompose.svelte.test.ts` ("attachments: opened, saved and sent slice by slice"), `MailThread.svelte.test.ts`.
