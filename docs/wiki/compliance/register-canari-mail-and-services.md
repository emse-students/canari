# Register of processing - Canari: the school mailbox, games, usage figures, diagnostics, notices (C28, C31, C33, C40, C41, C43)

Part of the [Art. 30 register](register-of-processing.md). Data subjects: members (C41 also guests who
join a game by code).

## C33 - The school mailbox in the Mail tab

Open only while `platform_config.mail_mode` is `on` (off by default). Charter 1 and 3. Sources:
[mail-client-transport](../mail-client-transport.md#as-built---lot-3),
[lot 4](../mail-client-transport.md#as-built---lot-4).

**Purpose.** Let a member read and write their school mail in Canari: their own mailbox, or ANY school
mailbox whose password they hold (a shared or association mailbox on the school domains). The address is
prefilled from the device's copy (C1) or typed; the relay admits on the Canari account's class, and the
school's server still demands that mailbox's password. Basis 6.1.b; a non-member sender's Gravatar
6.1.f (legitimate interest, [section 8](register-of-processing.md#8-processors-and-recipients)).

**On the server.**

- Nothing of the mail's content: chat-gateway relays the device's TLS byte stream to the school's mail
  server without being able to read it, and logs per connection end a shortened account id (8
  characters), the duration, the byte counts each way and the TLS record counts - no address, no content
  (`apps/chat-gateway/src/mail_relay.rs`). Who may open it is the class kept under C1.
- For an iPhone's new-mail notices: ONE boolean on that device's push registration,
  `push_token."mailCheck"` (chat-delivery migration 061): the device asked to be woken every ten minutes
  by a silent push carrying only its type (`mail_check`); the check itself runs on the phone, so the
  server learns no address, mail or count. `mail_check_round`: the last round sent, naming no one
  ([lot 4c](../mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a)).
- **The senders' faces (D13) are the one thing of a mailbox the server sees.** To draw a sender's Canari
  photo the device sends core-service the SCHOOL-domain addresses (`etu.emse.fr`, `emse.fr`) of the
  senders drawn in the inbox list or a conversation of the OPEN mailbox, at most 50 per request and 2,000
  distinct per account per day (`POST /api/users/mail-senders`, in the body, answered only while
  `mail_mode` is `on`). The server digests them under its key (C1) to answer which are members the
  caller may see, and neither stores nor logs any address (its log lines count them). The digests are
  written at a sign-in and by the MiConnect profile sync (C1): a read-only server-side read of the
  account's address from MiConnect, production only (`MiconnectProfileSyncService`), digested and
  discarded in the same call, never stored or logged. The server therefore learns, at each request, that
  those school addresses wrote to the mailbox on that member's screen. An outside sender's address is
  never sent for a Canari face; a new-mail notification asks nothing.
- For one warning line and the daily cap, core-service holds in memory, per account and UTC day, the
  16-hex prefixes of the digests asked (at most 2,000, dropped at the next day's first request or a
  restart).
- **A non-member sender's Gravatar (D14, ON by default, one switch per account and device,
  `canari_mail_gravatar:v1:<id>` holding only its OFF).** For an OUTSIDE sender only (not on
  `etu.emse.fr` / `emse.fr`; no school address's hash is ever sent, charter 1) whom Canari answered as no
  member - never while Canari cannot tell (Mail switch off, no digest key on the estate, an account
  without a mail class) - the device sends chat-delivery the SHA-256 of the sender's trimmed, lowercased
  address as 64 hex characters (`GET /api/mls/mail/gravatar?h=`, authenticated, so tied to the reader's
  account; never the address), answered only while `mail_mode` is `on` and only to an account with a mail
  class, `Cache-Control: no-store`; chat-delivery asks Gravatar (Automattic) for that hash's image with
  its own address and a constant User-Agent, never the reader's address, account, device or reading
  time. It keeps Gravatar's answer per hash in memory, per process, 24 h (a restart or eviction asks
  again). No log line carries a hash or prefix; nginx drops the query from its access line and keeps the
  route and the auth subrequest out of its error log; the device's uploaded log names the route without
  its query. **Accepted residual**: the server learns the SHA-256 of each outside sender drawn on that
  member's screen, tied to the account at that moment (kept in no log or record linked to the member),
  and Gravatar learns the hashes asked (testable against a guessed address: pseudonymous, not
  anonymous). Off, no hash leaves the device.

**On the device.**

- The mail session token in memory; the mail read in memory only (no cache of the mailbox at rest). The
  ONE exception is the mail being WRITTEN: sealed under the device key, bound to its mailbox
  (`canari_mail_local_draft:v1:<id>:<mailbox>|<kind>:<mail id or new>`) so a lost network or a kill does
  not lose it ([decision 14](../decisions/owner-decisions-of-2026-11-30.md)). The password ONLY when the
  member ticks "remember", sealed under the device key with the mailbox address
  (`canari_mail_sealed_password:v1:<id>`). Remote images are fetched only on the member's request, per
  message (D9), so no sender learns when or where a mail was read.
- New-mail notifications (a per-device switch, OFF by default): the switch
  (`canari_mail_notifications:v1:<id>`); a cursor (mailbox address and highest inbox item id already
  considered, no content; apps: native file `mail_watch/cursor_<id>.json`, web
  `canari_mail_watch_cursor:v1:<id>`); on an iPhone a flag file (`mail_watch_on`) telling the system to
  keep asking for background refreshes; on Android a SECOND sealed copy of the password for the native
  watcher that restarts at boot (only while "remember" is ticked AND the switch is on;
  `mail_watch/vault_<id>.bin`, under a non-exportable Android Keystore key, credential-encrypted
  storage); the notifications are built ON the device (sender and subject, never the body; the lock
  screen shows a version naming neither).
- **The sender's face on a new-mail notice adds ONE local store and no server processing.** On Android
  the device keeps, sealed under the install's native cache key, `mail_watch/mail_faces_<account>.bin`:
  school addresses the Mail screen already learned (never a new lookup) belonging to members the reader
  may see, each with the member's id and the instant it was learned; at most 500, none older than 30 days
  (dropped from the file itself at launch for the iOS files, at the first Mail write of a process, at the
  watcher's read that met one, and at every write); an address the lookup later answers "no member" for
  is removed; erased when a block changes, at a chosen sign-out, with the account's native mail state
  (the switch off, D8, the native end of a closed mailbox) and at the account's deletion; ONE deleter, in
  Rust under the writer's lock. The watcher reads it with no network call; a face is drawn only from a
  photo the app already mirrored (`files/avatar_<id>.jpg`). **The map (Android) and the iOS banner faces
  are kept ONLY while the new-mail notification switch is ON** (owner): with it off nothing reads them,
  so nothing is written, and every write asks the switch at the moment it happens. **On Android the face
  files themselves are the chat notifications' existing mirror, not a file of this feature**: the page
  writes one for every face it draws on any screen, whatever the switch, and nothing here adds to them.
  **On iOS only the faces of senders the Mail screen matched to a member are mirrored**, unsealed in the
  app's data directory but NAMED by a keyed hash (HKDF-SHA256 of the member id under the install's cache
  key, its own purpose), so a listing is not the list of who wrote to the mailbox; none older than 30
  days (pruned at launch and every write), each copied for the banner into the cache directory (swept
  after an hour); erased with the map's events; a sender later answered "no member" loses its file. A
  store that began before an erase is refused (a generation, checked by the page and by Rust under the
  erase lock). Nothing leaves the device.

**Retention.**

- The token and the mail: until the app closes or the member signs out. The mail being written: until
  the server holds it (sent or saved as a draft), the mailbox sign-out, a closed mailbox (D8), the Canari
  sign-out, and with the account's local keys at deletion.
- The sealed password: until unticked, the Canari sign-out (`MailSession.signOut`), a password the school
  refuses, or a closed mailbox (D8), and with the local keys at deletion. The notification switch and
  cursor: until the switch is turned off, a closed mailbox (D8), and with the local keys at deletion
  (the iOS flag cleared by the switch off, a mail sign-out or D8).
- The server's `"mailCheck"` boolean is set false when the device's want turns false (switch off,
  `mail_mode` off, a mailbox a check cannot read, a password no longer remembered - only a remembered
  password lets a woken phone check, so none subscribes without one) and is deleted with its
  registration row (session end, revocation, erasure, 90 days without renewal, a token the provider
  calls gone). The Android sealed copy: erased by every path that forgets the remembered password, by
  the switch off, `mail_mode` off, D8 and the account deletion.
- The relay's log lines: as the container logs (register section 7). Sender addresses sent for a face:
  the time of the request, never kept. A Gravatar answer per hash 24 h in memory, the face bytes on the
  device for the life of the page. **The Gravatar switch's OFF is deliberately kept through a closed
  mailbox (D8) and a sign-out, so an opt-out is never undone behind the member** (until switched back
  on, or with the local keys at deletion). The per-account digest prefixes until the next UTC day's first
  lookup or a core-service restart.

## Other rows

| # | Processing | Purpose | Data | Basis | Retention | Source |
| --- | --- | --- | --- | --- | --- | --- |
| C28 | Minesweeper ("Démineur", the Games page; "Nos principes") | a ranked game against the other members | a RANKED game only (a "Libre" game sends nothing): `minesweeper_challenges` (player, the board's seed and size, start and expiry, status); `minesweeper_scores` (player, challenge, a win's time and moves, when verified; **for moderation, numbers the server derives from the win's own log**: whether it saw the game begin, the odds of its guesses, gap and pace statistics, share of flags and taps in vain, whether the client saw the board drawn on, and, since migration 210, what the game was played with: the pointer of its presses and a coarse device class, never a device id, model or address; read only by global admins, which also shows the account's wins over the ranked games it started (computed when read); context for a person, the pointer and device never a reason to refuse or mark a win); `minesweeper_replays` (the timed dig and flag log of a win, shown to every signed-in member who opens the replay of a ranked player's BEST win from the ranking, to the player for any of their wins, to global admins for any score, a banned player's included, an admin's read logged); rankings show each ranked player's name, best time and rank to every signed-in account, the per-promo ranking also their PROMO (`users.promo`; an account without one is in no promo ranking); the profile shows a badge; moderation: `minesweeper_bans` (player, reason, banning global admin, when) and a score removed by a global admin; achievements (migration 217): `minesweeper_achievements` (player, achievement, tier, the win that earned it, when), derived from stored ranked wins and challenges (a started game never won counts as a loss, for the counts only; none is shown to another member) plus the few the phone declares; earned ones only, shown to every signed-in member and to the player at the end of a game; hidden for a banned player, revoked with the score that justified them, and five replay-derived facts (guesses survived, flag actions, useless moves, wrong flags, whether every mine was flagged) join `minesweeper_scores`, and, since migration 254, `bbbv` (the won board's 3BV, from the replay); **lost or left ranked games**: `minesweeper_loss_summaries` (player, challenge, duration, cells opened, mines found, flags put - never the moves), READ FOR THE PLAYER ALONE (their own totals) | 6.1.b | until the account's erasure, which deletes the player's rows in the five tables (achievements and loss summaries included; `account-erasure.ts`; a replay goes with its score by cascade); a removed score is deleted; a ban until lifted | [minesweeper](../frontend/modules/minesweeper.md#the-games-page-and-the-per-promo-ranking-owner-2026-11-10) |
| C31 | Usage dashboard (charter 1 and 3; migration 182) | let the PLATFORM ADMINS ONLY see how Canari is used, as aggregates, never a person: distinct people per day, week and month (overall, per platform category, per app version), a week-by-hour map, and six daily activity totals - for the platform's health, never an engagement target (no duration is computed for anyone; messages are a daily VOLUME for the whole platform, never per conversation, author, hour or platform, from a frame the server already accepted and never read) | **Redis** `usage:people:*` (chat-gateway): per Paris day, HyperLogLogs to which a KEYED HASH of the connected account's id is added (HMAC-SHA256 under a key derived from a secret the gateway holds and never stored in Redis); the id never reaches Redis, and without the key a copy of the counters cannot be tested for any account. One per day overall, per platform CATEGORY (app Android / iOS / desktop, web on an Android phone / iPhone or iPad / a computer, `other`; derived at the socket upgrade from the declared platform and the `User-Agent`, which is NOT kept) and per app version (a release number only, at most 32 a day, else `other`), and one per Paris hour overall. `usage:activity:{day}` (chat-delivery, social-service): six daily counters - messages somebody is told about, posts, CanaReels, lives, calls started, NAMED form answers (an anonymous form's answer is not counted, so it is not dated to the day). **PostgreSQL** `usage_figures`: numbers only (day/week/month, first day, metric, dimension, value); no account, device, content or address. Served by `GET /api/admin/usage` to platform admins only; no small-number threshold (owner) | 6.1.f | the day's Redis keys 40 days, the hour keys 30 days; an account erased stays inside the estimates until they expire (an id cannot be removed from a HyperLogLog, and none can be read from it); `usage_figures` with no limit (owner: anonymous, so one school year can be compared with the next), in the nightly backup | [usage-dashboard](../usage-dashboard.md) |
| C40 | The diagnostic log a member sends to the team | let a member who hits a problem hand the team their in-app log directly | `app_log_submissions` (core-service migration 047): account id, app version, platform, received date, and the in-app log AFTER its redaction (message contents reduced to `[N chars]`; e-mail addresses, names, passwords, PINs, keys and tokens removed; identifiers shortened). Written ONLY when the member presses "Envoyer mon journal a l'equipe" (Settings > About) and confirms a text saying what is sent and who reads it; at most 5 a day per account, at most 4 MiB a log (413 beyond, never truncated); readable only by platform administrators (`GET /api/users/admin/app-logs`, each read logged with the admin's id) | 6.1.a (the member's explicit, confirmed gesture) | 30 days after receipt, then deleted by an hourly sweep that logs each run (`AppLogRetentionService`); deleted at account deletion (`CORE_ERASURE_STATEMENTS`) | [app-log-submission](../app-log-submission.md) |
| C41 | CanaQuiz live games (behind a server switch) | let a host run a live quiz in a room and read its results afterwards | `quiz_games`, `quiz_players`, `quiz_answers` (social-service migrations 211, 216): the host's account id, the game's questions, each player's pseudonym, chosen character, answers (a choice, a truth value or a typed text), points and times, and the host's moderation marks (a hidden pseudonym, a hidden typed text, a removal). A guest joining by code holds NO account (a per-game token, no name beyond the chosen pseudonym). Read by the host alone; the results view and the summary PDF (built in the host's browser, hidden text left out) are drawn from the same rows. **A question image** (owner, 2026-12-29): a picture an author attached to a question, stored as a PUBLIC upload owned by the author (the post-photo route, media-service) and recorded in `quiz_question_images` (migration 262: media id, quiz id, uploader account id, date); it is shown to the players of a game and is NOT part of a game's results | 6.1.b | 30 days after the game ended (after its creation when it never ended), then deleted with its players and answers by a daily sweep on the database clock that logs each run (`CanaquizRetentionScheduler`); at account deletion a player's own rows are deleted and the host's game row is ANONYMISED (host id replaced), not deleted, then follows the 30 days (`account-erasure.ts`). A question image is kept as long as its quiz: deleted with the quiz (or when the question drops it), and with its uploader's account (the media service deletes the file, the erasure removes the row and strips the picture from the questions and from the frozen questions of a game not yet swept); an upload no quiz cites is deleted after 24 hours by an hourly reconciliation (`CanaquizImagesService`), and the 30-day sweep never touches it | [canaquiz](../frontend/modules/canaquiz.md#results-and-the-30-day-sweep-slice-4-second-half) |
| C43 | The MiGallery new-photos notice (charter 1 and 3; [migallery-notices](../migallery-notices.md)) | tell a member, by one fixed sentence, that MiGallery has new photos of them | **Received from MiGallery**, per member (MiConnect sub = Canari user id): a `newPhotos` count and a `toConfirm` count - no photo, no face data, no album. MiGallery sends for every member it has new photos of (it cannot know who opted in) and Canari drops the counts of the others. Canari validates and DROPS them: never stored, never logged per person. `external_notice_receipts` (migration 240: source, idempotency key, recipient count - no person). `gallery_notice_invitations` (migration 243: account id and date of the member's answer, one row per member a notice named while the `gallery` category was off, so the app offers the switch ONCE; no count, album, photo or batch key; **processing 6.1.f**). `external_notice_outbox` (account id, only for members whose `"enabledCategories"` holds `gallery`; one row per notice to deliver). The push is a FIXED sentence in wake mode (content-free envelope: Google and Apple see nothing, no count, no name); the member's opt-in is the `gallery` category (OFF by default, withdrawn in one gesture in Settings > Notifications). MiGallery is a controller sending Canari counts, not a processor | **6.1.f** for the transmission and Canari's validation of the counts (counts only, discarded on receipt, no profile built); **6.1.a** for the push (the `gallery` opt-in) | receipt 90 days (daily purge); outbox row deleted once delivered, else purged at 90 days, and erased with the account (`external_notice_outbox.userId` is `delete` in `account-erasure.ts`); the invitation flag until the account's erasure (it stops a second offer; `gallery_notice_invitations.userId` is `delete`); the counts not kept | `apps/social-service/src/gallery-notices/`, `apps/chat-delivery-service/src/utils/wake-only-push.ts` |
