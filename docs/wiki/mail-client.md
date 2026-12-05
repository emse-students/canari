# The mail client - the school mailbox inside Canari

**Status: DECIDED by the owner on 2026-11-27, planned for `1.10.0`
([entry](backlog.d/the-mail-client-for-the-school-mailbox.md)), built in lots, behind a server switch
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
- **4 - independent.** No third party is added: Partage is the school's provider, and the relay is
  ours. Cloudflare Email Routing was weighed for notifications and REFUSED (D11, owner 2026-11-29).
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
| D8  | An account closed (D7) erases the mail store and the sealed password on the device, and says why, using an allowlist of what it may delete | staff and students leave the school; nothing is kept on our side anyway. Since 2026-11-30 the allowlist also covers the mail being written, kept SEALED on the device (`lib/mail/mailLocalDraft.ts`, [decision 14](decisions/owner-decisions-of-2026-11-30.md)) |
| D9  | HTML mail is shown in a sandboxed frame (no scripts, no remote loads). Remote images are blocked until the reader allows them for that message | principle 3; Zimbra's defanging is a first layer only |
| D10 | A tab "Mail" in the navigation, with the inbox unread count as its badge; its sign-in is an address and a password, the address prefilled when the device knows it (owner, 2026-11-29, [the screen](mail-client-transport.md#the-sign-in-screen)). **During the rollout, an account that can NEVER have a school address (non-CAS, Alumni-created) does not see it** (lead, 2026-11-29, reversible). "Never" is its own stored state since 2026-12-05: a MiConnect sign-in GRANTED `school_mail` that carries no address writes `users."mailClass"` = `none` (NULL stays "not known yet"), the sign-in answer says `no_school_mail`, and the device keeps that fact beside the address; the tab is hidden on it alone ([eligibility](mail-client-transport.md#eligibility)) | owner; the hiding rule is the lead's |
| D11 | **Notifications, first version**: Android keeps one persistent connection from the phone (the Thunderbird / K-9 model), behind a settings switch and after a battery measurement on the bench Mi 9T; iOS refreshes when the system allows; desktop is live while the tray app runs. **Refused** (owner, 2026-11-29, *"On ne modifie pas Partage, jamais."*, [decision 7](decisions/owner-decisions-of-2026-11-29.md)): any server-side signal - a filter rule, an alert address or any other setting written to the member's mailbox, Cloudflare Email Routing (lot 5, #4219, closed unmerged) or a service mailbox. Canari never writes to the member's Partage mailbox, and no third party sits in the mail path; the device-only path above is the only one | Canari never writes to the member's mailbox and no third party sits in the mail path (decision 7, charter principles 1 and 4); no password on a server |
| D12 | **Two switches, both off by default.** The RELAY's is an environment variable of chat-gateway, `MAIL_RELAY_ENABLED` (read at boot; an unreadable value stops the gateway): off, `/api/mail/relay` answers 404. The TAB's is a server mode published to clients like the others, lot 3's `mail_mode`. Dev first, then production (**the lead switches both on in production by itself, for everyone, once the mail readings pass and the mail P2 fixes are merged, then watches Partage refusals for 48 h and switches off if needed**, owner, 2026-12-05, [decisions](decisions/owner-decisions-of-2026-12-05.md)): **ON on dev since 2026-11-29** (the Android new-mail watch is recorded there for Google Play's `FOREGROUND_SERVICE_SPECIAL_USE` declaration), OFF on production; the value is COMPUTED per estate by `render-env.sh` (`compute_mail_relay_enabled`, a row of `env-manifest.tsv`), so a stable release cannot carry dev's `true` to production. **Deviation from the first design ("a server switch published to clients"), decided 2026-11-27**: the relay is a route of a gateway that has no platform-config reader, and a switch read at boot cannot be flipped half-way through a connection; the tab's switch is the published one | the usual path for a feature |
| D13 | **A sender who is a Canari member shows their Canari face** (inbox rows, the conversation, the web banner from answers already held), matched on a KEYED DIGEST of the verified school address (`users."schoolMailDigest"`, never the address), through `POST /api/users/mail-senders`; a block hides it. **The trade:** the server learns, unstored, the school-domain senders drawn on screen (lead, 2026-11-30, [below](#d13---a-senders-canari-face-lead-2026-11-30)) | owner, 2026-11-30; charter 1 (no address kept) and 6 (a block is honoured) |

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
- **The owed readings planned [F1-7]**: [an entry](backlog.d/the-mail-eligibility-readings-once-lot-1-ships.md)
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
`1.8.5` ([reading](backlog.d/reading-owed-mail-sender-avatar.md)).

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
a burst asks in ONE request; an answer (a member, or none) is held for the life of the page, keyed by
the normalised address, and forgotten when the reader changes or blocks/unblocks someone on this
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
has not drawn yet gets the plain banner. The Tauri plugin (iOS, desktop) takes a bundled resource,
not a URL, and Android's are posted natively, the page-less watcher included: neither shows a face
yet, and no network call is added to the native watcher. The native half - reading the mirrored
`avatar_<id>` files the chat notifications already use, from an address -> member map the page hands
the watcher - is [a follow-up](backlog.d/the-mail-notification-shows-the-senders-canari-face-on-the-phones.md).

**The key, and what a rotation costs.** The digest is written ONLY by a full MiConnect sign-in (the
OIDC callback, `parseProfileClaims`), never by a session refresh, and a member stays signed in for
months. So a rotated or lost `SCHOOL_MAIL_DIGEST_KEY` is a near-permanent loss of every face: each
stored digest stops matching and is rewritten only when its account next signs in from scratch. Do
not rotate it without a reason that outweighs that ([MIGRATION](../../infrastructure/MIGRATION.md)).
How many accounts hold a digest against how many hold a class is the reading's measurement
([reading](backlog.d/reading-owed-mail-sender-avatar.md)).

## The order: newest on top, fixed (owner, 2026-12-05)

Every list asks Partage for `sortBy: dateDesc` and the client never re-sorts or reverses a page (the
pagination append keeps the server's order). An opened conversation is parsed newest first
(`parseConversation`), the newest is the one open, and the reply bar answers it. There is no setting.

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

## Open

- _2026-12-05: removed. No warning precedes the closing of a departing member's mailbox; the clear error already shown when it is closed is enough (owner, [decisions](decisions/owner-decisions-of-2026-12-05.md))._
- Before production: the mail readings and the mail P2 fixes, then the lead flips `MAIL_RELAY_ENABLED` and `mail_mode` for everyone and watches Partage refusals for 48 h (no RENATER request, no re-measure of D2;
  the register line is already in).
