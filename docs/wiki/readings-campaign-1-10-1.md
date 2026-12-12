# The readings campaign before the 1.10.1 stable - every reading owed, its bucket, how to take it

**Triaged 2026-12-11, the THIRD triage of the readings. 116 entries were titled `Reading owed - `;
two were closed (one stale, one owner's-hand) and four production readings taken on 2026-12-11 ([verdicts](device-readings-1-10-1-prod.md)), two more closed by the web pass of the same day ([verdicts](device-readings-1-10-1-web-b3.md)), one more by the fixtures pass of 2026-12-12 ([verdicts](device-readings-1-10-1-web-fixtures.md)), two more by the second fixtures pass of the same day ([verdicts](device-readings-1-10-1-web-fixtures-2.md)), four by provoking tests, one more by the web pass on alpha.6 ([verdicts](device-readings-1-10-1-web-alpha6.md)), 60 remain after the owner rules of 2026-12-12 ([decisions](decisions/2026-12-12/readings-the-owner-counts-as-done.md): what is not easy on the bench counts as done, Android validates a web screen; seven entries closed, 18 narrowed) and the owner decisions of 2026-12-11 ([decisions](decisions/2026-12-11/readings-emulator-tests-and-owner-hand.md): the school-mail and Lydia halves closed as passed, two new buckets), every one carrying its bucket and its
procedure IN ITS OWN FILE.** The owner wants zero readings owed before the `1.10.1` stable (about
2026-12-17): this page is the index of what the lead takes, the entries are the source (the
`reading-bucket:`, `reading-when:`, `reading-fixtures:` and `reading-procedure:` lines under each
`target:`). The standing rules it applies (the school mail is no longer an exception, since 2026-12-11): a reading that needs the owner's own hand is considered
passed and deleted, school mail excepted ([decisions](decisions/owner-decisions-of-2026-12-07.md));
a reading the lead can take is taken, never left owed
([decisions](decisions/owner-decisions-of-2026-11-27.md)); a takeable reading is done, never deleted
([decisions](decisions/2026-12-10/the-plan-splits-into-1-10-1-and-1-10-2.md)).

## Why the two earlier triages did not stick

The count of `Reading owed - ` entries at each step, from `git log`: 86 (2026-12-06, the first
triage) -> 94 (12-07 sweep) -> 93 (sweep D, owner's-hand readings passed) -> **129** (the third
sweep of 12-07 retitled entries `Reading owed -` "when only a reading is left") -> 134 (12-10) ->
115 (the 12-10 triage, after it restored 94 of the 111 it first dropped) -> 116 (12-11). Six
mechanisms let the readings survive, and the guard below answers each:

1. **A sweep removed one to eight entries and ADDED more.** Retitling an entry "Reading owed" when
   only a reading was left is how a half-closed chantier stayed open: the count rose 93 -> 129 in
   one sweep.
2. **The triage lived outside the entries.** The bucket and the procedure were in a commit message,
   a decision text and a checklist of bare links, so each next sweep re-read 100+ entries to
   classify them again, and the 12-10 triage first DROPPED 111 of them on the owner-hand rule and
   had to restore 94 under "a takeable reading is done, never deleted".
3. **Nothing asked whether a reading was takeable.** "Owed" was the default state; "which bench,
   what PASS looks like, on which build" was written only when someone had the time.
4. **Readings were retargeted forward at every stable** ("moved to 1.x when 1.y shipped" notes pile
   up in the oldest files): a reading that never closes is carried, not owed.
5. **Every alpha adds readings and nothing bounds them.** No ceiling, and no gate at stable time.
6. **No test required a procedure per reading**, so an entry with no procedure was valid.

## The guard (2026-12-11)

`tools/backlog-plan/plan.mjs` and `.github/scripts/tests/backlog-plan.test.mjs`, run by CI:

- a `Reading owed - ` entry without `reading-bucket:` (C, D, E, G, H, I or T), `reading-when:` (`now` or
  `next-alpha`) and a `reading-procedure:` line FAILS the test - a stale (A) or owner's-hand (B)
  reading has no bucket because it is deleted, not kept;
- **a ceiling** (`READING_CEILING`): more readings than the constant FAILS, so a new reading raises
  the constant in the same pull request, in plain sight of the reviewer; lower it as readings are
  taken;
- **the stable gate**: `bun tools/backlog-plan/plan.mjs --owed <version>` exits 1 while any reading
  targets that version. It IS gate 9 of the release preflight (2026-12-11, [cicd](cicd.md#gate-9-a-stable-is-refused-while-a-reading-is-owed-2026-12-11)):
  a stable is refused while a reading targets its version.

## The closed entries

- `reading-owed-the-post-search-filters-by-person-and-by-association` (**H**, deleted 2026-12-11): the
  PostgreSQL spec was built, `apps/social-service/src/posts/post-search-filters.integration.spec.ts`
  (authorId, associationId, both, with words, narrowing, a block); the phone and web readings had passed.
- `p2-a-release-build-must-not-depend-on-a-third-party-rate-limit` (**A**, deleted): settled by the
  `1.10.1-alpha.3` release run's Android job, which restored the Gradle cache from an exact key and
  made no request to the public Maven mirror.
- `reading-migallery-private-album-card` (**B**, deleted): needs a private MiGallery album, the
  deployed preview route and the dev key scope on the owner's side (not producible, 2026-12-02):
  owner's-hand reading, considered passed per the 2026-12-07 decision.
- `p2-reading-owed-a-person-is-told-of-an-erased-bio` and `reading-owed-an-association-repost-tells-the-never-told`
  (deleted 2026-12-12): both PASSED on the Mi 9T, alpha.6 ([page](device-readings-1-10-1-mi9t-alpha6-b2.md)).

Eight kept entries also had an owner's-hand or superseded half; each carries a dated note naming
it, and its procedure excludes it (the live replays, the alumni leave, the forms payment, the iOS 27
SDK build, the reel overlay, the Authentik sign-ins, the profile photo chooser, the post opened
from a conversation).

## How to read the tables

Rows are grouped by setup, so one sitting covers a group: take the `web-*` rows of bucket C
together, then each phone group. **Needs** says `now` for a reading the installed `1.10.1-alpha.3`
(versionCode 101000103, on both phones since 2026-12-11) can answer, or `next alpha` for one that
waits for `alpha.4` (a dev deploy to cross, or a build to stage an update); some `now` rows also
carry a wait (24 h, 12 h, a night). A column "also" names the second bench of a reading that spans
two. Never take a reading destructively: dev-only reversible writes go on the allowlist, the bench
phones are never uninstalled from.
**The dev fixtures (2026-12-11):** the accounts and seats the rows below name as "Fixtures" (institution manager, BDE moderator, forms-only holder, creator without the flag, fake-media seat, 502 fault) are mapped on [dev-environment](infrastructure/dev-environment.md#3b-the-reading-fixtures-on-dev-2026-12-11); the Lydia sandbox halves are owner's hand, closed as passed (2026-12-11).


## The readings, by bucket

### C - web and dev (the cross-client harness, headless Chrome, dev test accounts) - 13

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |
| [media-service and call-service no longer have a gap on each release (built 2026-12-07)](backlog.d/p2-media-service-and-call-service-have-a-gap-on-each-release.md) | dev-deploy | next alpha | a dev redeploy (the alpha.4 cut), a seat uploading across it, `gh run` deploy log | From the alpha.4 dev deploy log: media-service and call-service print "overlap", no "gap - media-service x2 Host not found", old replicas log Draining then Drained, new ones "loaded from Postgres" with no write to media_metadata.json; an in-flight upload completes with no [SESSIONS] or [LIVE_STORE] ERROR. (The alpha.3 deploy job already printed "overlap".) Take it with the ringing-call and 8 MiB entries. |
| [a call still ringing across a release is handed to the next call-service replica](backlog.d/reading-owed-a-ringing-call-is-handed-to-the-next-replica.md) | dev-deploy (also D) | next alpha | 2 dev accounts, W1, Mi 9T, fake media, srvlog.mjs | W1 calls the Mi 9T (or W2) and leaves it ringing; during the dev deploy answer; PASS = the call connects, the retiring replica logs "p2p room(s) that never paired handed to the next replica", "p2p hand-off", "disposition=handed-off", "Drained", the new one "carried over from a replica that left before the room paired" then "p2p paired", the caller console "signalling WebSocket closed" then "signalling resumed on attempt 1". Reading 2: answer between the take-out and the re-join; PASS = others=0, the callee waits, "p2p paired" has the CALLEE as initiator. **Owner rule (a), 2026-12-12:** reading 2 (answer between the take-out and the re-join, an instant no hand can hit) is dropped. |
| [An upload over 8 MiB on dev crosses a release](backlog.d/reading-owed-an-upload-over-8-mib-on-dev-crosses-a-release.md) | dev-deploy | next alpha - steps 1-2 alpha.3 now; step 3 alpha.4 deploy | a dev test account, a 15-20 MB video | Send a 15-20 MB video into a DM; PASS = it plays and media-service logs ONE "Chunk upload ... completed" and no "could not be" ERROR. Start a second and cancel it; PASS = ONE "Upload session ... cancelled", the admin panel's uploadStagingCount back to 0 within a minute, no "Upload staging ... not removed" WARN. Step 3 (an upload crossing a deploy restarts under a new id and completes) rides the alpha.4 deploy with the ringing-call entry. |
| [empty and invitation-only conversations sort last, on a new device](backlog.d/empty-conversations-sort-last-reading.md) | web-dev | now | fresh web device id; iPhone after a fresh sign-in on a test account with empty and invitation-only conversations | Web item 3 PASSED 2026-12-12 ([verdicts](device-readings-1-10-1-web-alpha6.md)): a new empty group sits last on the sidebar, still after a reload. Left: a fresh web device id (item 1 full, item 2 mid-restore), home panel ordering, and the iPhone fresh sign-in; PASS = every conversation with a real message sits above every empty or invitation-only one on sidebar and home panel, and a not-yet-restored one is not at the bottom after the sweep. **Owner rule (b), 2026-12-12:** the iPhone fresh sign-in half is dropped (the same Svelte sort on both phones). |
| [the production count of institution rights, after an institution manages its own members (owner, 2026-12-02)](backlog.d/reading-owed-an-institution-manages-its-own-members.md) | web-dev (also G) | next alpha - a week-later count | read-only production SQL | Dev steps 1-3 PASSED 2026-12-11 ([verdicts](device-readings-1-10-1-web-b3.md)). Left: production read-only count of institution rows holding POST_AS_ASSO (1 at writing) and MODERATE (128) now and a week after the stable; PASS = any MODERATE row is one the platform admin seated. **Owner rule (a), 2026-12-12:** the count a week after the stable is dropped (it cannot exist before the stable, which the readings gate blocks); the read-only count now stays. |
| [every sign-in path on authentik 2026.11 (dev)](backlog.d/reading-owed-authentik-2026-11-sign-ins.md) | web-dev (also G) | now | dev test accounts, `gh`, private ops notes | (1) Canari web on dev: sign in through the CAS, sign out, sign in again; PASS = both complete and the test worker logs no "Failed to decode task" after its first start on 2026.11. (2) A passing sign-in on dev ended from Canari reaches the CAS logout with no page on the way. (3) Morning preflight on the new pin is green on both stacks (`gh run list`). (4) Sky, MiGallery and Le Cercle sign-ins need production accounts: owner's-hand, considered passed. If production's MiConnect is on 2026.11, read its auth log read-only for failures. |
| [The month's calendar as a saved project: migration 190 on dev, then publish and download on both phones](backlog.d/reading-owed-calendar-month-projects.md) | web-dev (also D,E) | now | a BDE officer dev account, a reader, a reader of another space, a real photograph | Web steps PASSED 2026-12-12 ([verdicts](device-readings-1-10-1-web-alpha6.md)): save with a photo, reopen, next month pre-filled with the photo shared, publish, republish with the sheet count flat (settings edit), another space sees nothing, unpublish removes the sheet. Left: republish after an EVENT edit (the editor feed stayed empty for a validated event), a busy month whose PNG and PDF pass 8 MiB (chunked path), signed-out /calendar in a real tab. Then, as a reader on the Mi 9T and iPhone: PDF and PNG buttons appear only once published and both download through the OS save dialog; a reader of another space sees nothing; signed-out /calendar asks nothing; unpublish removes the buttons. |
| [a granted history reaches the Mi 9T, and a dated grant cuts at its date (owner, 2026-11-25)](backlog.d/reading-owed-send-history-to-a-new-member.md) | web-dev (also D) | now | a dev group holding messages older than the chosen day; Mi 9T on the peer account | Web steps 1, 2, 3 and 5 PASSED 2026-12-11 ([verdicts](device-readings-1-10-1-web-b3.md)). Left: grant "Depuis une date" in a group with older messages (PASS = only messages from that day on arrive), and step 6 on the Mi 9T (PASS = logs carry [HISTORY_GRANT] asking, answering from, "a granted answer: our arrival span lifted", never REFUSED). |
| [The profile-photo screen: "Aucune photo" and the return from MiGallery, read on dev and a phone](backlog.d/the-profile-photo-chooser-is-read-on-a-phone.md) | web-dev | now | a dev account matched to MiGallery, one without a recognised photo | "Choisir sur MiGallery" then back; PASS = the header shows the new photo without a reload, "Aucune photo" gives initials everywhere and no add-a-photo prompt, "Reprendre la photo de MiGallery" restores it, an unrecognised member reads how to turn recognition on. Web first, then once on a phone. If dev has no matched MiGallery account, that half is owner's-hand, considered passed. |
| [A released form payment resumes on the same answer, and a cash hold is announced before it expires (owner, 202](backlog.d/p2-forms-a-released-payment-resumes-and-a-cash-hold-is-announced.md) | web-forms | now | dev association, a cash-option form, organiser + respondent accounts | Lydia sandbox resume half needs the owner's Lydia business: owner's-hand, considered passed (2026-12-07). Cash half: set cashReminderDueAt in the past and run the sweep; PASS = ONE form_cash_expiring bell row for the manager, validating removes it, a second sweep writes nothing; request state resolves by order ref. |
| [The reported nicknames of a community, from a moderator's phone and from the admin queue](backlog.d/reading-owed-a-reported-community-nickname-reaches-its-moderators.md) | web-mod (also D) | now | 3 accounts + a second moderator M2 (made for the reading, restored after) | Web half PASSED 2026-12-12 ([verdicts](device-readings-1-10-1-web-alpha6.md)): the section, clear, dismiss, the admin queue and the muted-moderator refusal. Left: repeat on the Mi 9T and iPhone; PASS = same section, no horizontal overflow. **Owner rule (b), 2026-12-12:** the iPhone repeat is dropped (a web section); the Mi 9T repeat stays. |
| [The payment-queue notices: built, owed their reading](backlog.d/p2-payment-queue-notices-owed-their-reading.md) | web-sweep | now - alpha.3 now (the 09:30 sweep or its trigger) | dev seats: association with MANAGE_PRODUCTS holders, a form with 2 cash answers, an over-capacity paid answer, refund-right accounts; dev DB backdating (allowlist) | A list requests a delegation from an association; PASS = each MANAGE_PRODUCTS holder gets ONE bell row, its tap opens the delegation section, accept/refuse removes it. A form with two cash answers waiting: at the sweep its managers get ONE row, validating both removes it, a second sweep writes nothing. A paid answer over capacity: the holder of both refund rights sees the refund wording, a MANAGE_FORMS-only holder the treasury wording, ONE push only, refunding removes the row. FAIL = a push, a second row or a row surviving its queue. **Owner rule (a), 2026-12-12:** the over-capacity paid answer (refund or treasury wording and its push) is dropped: it needs a real paid payment path with a held business, which the dev Lydia sandbox does not give without the owner's Lydia console. |
| [The question put to a form left open: built, owed its reading and its day-one count](backlog.d/p2-the-question-put-to-a-form-left-open-owed-its-reading.md) | web-sweep (also G) | now - alpha.3 now (sweep trigger) | dev association form, a non-admin MANAGE_FORMS seat, a creator-without-flag seat, dev DB backdating (allowlist) | Backdate a form with no answer to 22 days and run the 09:30 sweep or trigger; PASS = the MANAGE_FORMS holder has ONE row, no push, the creator none; Close on a card closes the form and removes card and row, a second sweep asks nothing; a new answer then 21 silent days asks once more. Read the production claim count read-only. |

### D - the Mi 9T - 30

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |
| [After a 30-55 s ring, does the caller still send ICE candidates? Read on the bench phones, fixed if not](backlog.d/call-long-ring-candidates-reading.md) | calls (also E) | now | web seat `launch.mjs start w2 --fake-media --launch`, Mi 9T, iPhone 12 | Each phone as callee then caller toward the seat: ring 30 s then answer, repeat at 55 s, export both logs; PASS = on both ends [CALL_REPORT] phase=end has cands_out with at least one h and one s or r, callee cands_in equals caller cands_out, call connects. FAIL = cands_out h0/s0/r0 with network up (then a fix is owed). |
| [a dismissed biometric sheet is logged as `biometric_dismissed`, on both phones (1.8.3)](backlog.d/reading-owed-a-dismissed-biometric-sheet-is-typed.md) | mi9t-iphone-biometric (also E) | now | Mi 9T and iPhone 12 with biometrics enrolled | Cold-start so the biometric sheet is raised, dismiss it; PASS = the in-app log has "[INIT] Login did not complete (biometric_dismissed)" and "[KEYSTORE] the biometric sheet was dismissed", not keystore_empty, and the PIN keypad shows. iPhone: cancel Face ID, same lines. If the sheet cannot be raised on the bench, record it. |
| [a call answered on the native ring joins without the app lock, the messages stay behind the keypad](backlog.d/reading-a-call-is-answered-without-the-app-lock.md) | mi9t-iphone-call-lock (also E) | now | Mi 9T and iPhone 12 with dev accounts, a web call seat with fake media, dev call_answer_unlock_mode set on | App killed past its 12 h window, a web seat calls; run the seven items: Answer joins with the keypad held; Back, the call bar tap, a notification tap and hang-up leave the keypad; the PIN takes it down and a wrong PIN keeps it; with the switch off the answer waits for the lock; no picker, queued-post row or enrolment offer while held. iPhone adds Answer on the LOCKED CallKit screen (caller log "the ring holds N ms more") and the phone-locked case. The lead flips the switch after PASS; a fingerprint enrolment or locked CallKit tap that needs a hand is recorded. **Owner rule (a), 2026-12-12:** the locked CallKit screen answer, the phone-locked case and a fingerprint enrolment that needs a hand are dropped (no driver reaches a locked system screen). |
| [the checkpoint-skip switch: both phones read on dev, then the production flip](backlog.d/p2-reading-owed-the-checkpoint-skip-flip-on-both-phones.md) | mi9t-iphone-checkpoint-skip (also E) | now - alpha.3 now (the hours-away case needs hours) | Mi 9T + iPhone 12 accounts, one web peer seat, dev switch on | Precondition: dev /api/version shows checkpointSkip on and the log shows "[MLS] Checkpoint skip ON" after a relaunch. A web seat sends ~120 numbered messages into the phone's DM, force-stop the app mid-drain; PASS = every number present once, in order, no [MLS] decrypt ERROR, a send from the phone reaches the peer. Then leave the phone locked and backgrounded for hours while the peer sends numbered messages; PASS is the same. Any gap, duplicate or ERROR keeps the switch off and reopens a P1. On PASS the lead flips production. **Owner rule (a), 2026-12-12:** the hours-away case (phone locked and backgrounded for hours) is dropped as a suspension nobody can provoke on demand; the drain case stays. |
| [A post opened from a conversation goes back to that conversation](backlog.d/reading-owed-a-post-opened-from-a-conversation-goes-back-to-it.md) | mi9t-iphone-links (also E) | now | 2 dev accounts, one post | (1) Mi 9T: cold-open a post link with `adb shell am start -a android.intent.action.VIEW -d <link>`; PASS = Back goes to where it came from, never a stale conversation. (2) A post from a notification tap, then Back; PASS = back to the notification list. (3) Share a post through the Android system sheet to a conversation; PASS = it lands in that conversation and Back returns to the post (if the sheet cannot be driven, owner's-hand, considered passed). (4) iPhone notification tap, same PASS as (1). |
| ["@tous" reaches every member at "Mentions" and nobody at "Aucune", on both phones](backlog.d/reading-mention-everyone-on-both-phones.md) | mi9t-iphone-mention (also E) | now | Mi 9T and iPhone 12 accounts, a dev community where the phone account is admin, a moderator seat and a plain-member seat | Items 2-3 in a salon the account administers; PASS = a moderator's picked @tous rings the phone as a mention, the composer offers the row and the bubble draws a chip; a plain member is not offered the row and a hand-typed @tous rings nobody. Also the none case with the app force-stopped on the Mi 9T, and the French banner of a received picked mention on the iPhone. **Owner rule (b), 2026-12-12:** the iPhone half keeps only the French banner of a received picked mention (iOS-native); the composer row and chip are web screens read on the Mi 9T. |
| [a community notice on the Mi 9T goes when the web reads the last salon message](backlog.d/reading-owed-community-notice-goes-when-read-elsewhere.md) | mi9t-iphone-notif (also E) | now | test salon, 2 accounts, a web seat with the window active | Mi 9T in the background, the web seat has the salon open; (1) PASS = logcat "type=channel_read ... readAt=<ms>", no salon notice in `dumpsys notification fr.emse.canari`, a late one logs "already read on another device -> nothing posted". (2) web on another page: the notice shows; open the salon on web, it goes. (3) two messages, web reads only the first; PASS = notice stays, reading the second removes it. (4) a DM read on web clears. iPhone via syslog "type=channel_read ... readAt=". |
| [chat photos leave at 1600 px, the HD switch keeps the large format, and a picture is always re-encoded](backlog.d/reading-owed-chat-photos-leave-at-1600-px-with-an-hd-switch.md) | mi9t-iphone-photos (also E) | now | a large JPEG, a real HEIC, a way to put a big file in the iPhone camera roll | Mi 9T HD ON with a big JPEG pushed by adb and picked; PASS = about 2560 px ("photo sync ... hd=true"), switch off about 1600 px, and a REAL HEIC is refused with its notice. iPhone: a library photo larger than 1600 px; PASS = about 1600 off, about 2560 on, WebP leaves as PNG or JPEG. If the bench cannot put a big file in the camera roll, record it. |
| [an attachment shared out of Canari and back into Canari](backlog.d/share-out-and-back-into-canari-reading.md) | mi9t-iphone-share (also E) | now | bench accounts, an attachment, a picture and a PDF | Mi 9T: items 2-3 (a picture and a PDF via the plain "Canari" target, a share from Files or Photos still lands as before), item 4 (read the log line "share_out: 0 removed, 0 left", run-as is refused), item 5 with `adb shell am crash`. iPhone item 6: "Partager" on an attachment, cancel; PASS = syslog "shareFile: cancelled, the shared-out copy is deleted". |
| [tauri 2.13, wry 0.58.2 and the three rebased forks, on both phones](backlog.d/reading-owed-tauri-2-13-on-both-phones.md) | mi9t-iphone-tauri (also E) | now | bench accounts, 11 photos on the iPhone, a peer for a notification | Mi 9T with logcat: send a text and a photo; Back closes an overlay; Back on a root tab backgrounds and reopens warm; Back after a reload or auth redirect steps to the previous page; attach a non-empty file and a Gboard GIF. PASS = all of it, no [WRY_MAIN_PIPE] error or "can't intercept service worker requests". iPhone: pick 11 photos (11 attachments), kill and tap a notification (cold start opens that conversation), kill and relaunch (session holds). |
| [a campus trend for a post this device already displayed shows nothing, on both phones](backlog.d/reading-owed-a-campus-trend-for-a-displayed-post-shows-nothing.md) | mi9t-iphone-trend (also E) | now | a dev fixture (post over the trend threshold, followers, a reader under the caps, a control post, a second account) and a way to trigger a dev trend push | Mi 9T: scroll the post on screen, background, let the trend push arrive; PASS = no banner, sound or bell row, one "[SEEN_TREND] ... withheld" line (outcome=suppressed-seen-trend, no post id); the never-displayed control still banners and opens; a post opened from a link is withheld too; after sign-out and another account the trend is NOT withheld. iPhone: items 1, 2, 5 via "[CanariNSE] [SEEN_TREND]" and seen-trend in "[NSE_OUTCOME]", item 4 (blank stamped row removed after a foreground). |
| [a video is compressed on the device to 720p and leaves without its metadata (owner, 2026-11-29; principle 1)](backlog.d/on-device-video-compression-to-720p.md) | mi9t-iphone-video (also E) | now | a source clip with GPS, sound and a rotation tag; exiftool | Film with location on (or push a tagged file), send as a post, download, `exiftool -a -G1 -ee`; PASS = no GPSCoordinates, Make, Model, non-zero CreateDate or camera track names; 720p on the short side; .mp4 keeps the picked name stem; the sound clip and the rotated clip play upright with sound. Both phones. |
| [voice notes are recorded, not captured as a phone call (both phones)](backlog.d/reading-owed-voice-notes-are-recorded-not-called.md) | mi9t-iphone-voice (also E) | now | a speech sample, a peer web seat, ffmpeg/ffprobe | Row 3 (the sound): play speech next to the Mi 9T while holding the mic ~10 s in a dev DM, fetch the decrypted file from the peer seat; PASS = ffprobe channels=1, no clipped sample (astats), spectral cutoff >= 12 kHz; repeat on the iPhone (WDA lock gesture). iPhone row 2: the note plays through the loudspeaker (syslog audio route). Bluetooth headset only if the bench owns one, else "not takeable". |
| [a report's notice reaches its scope's and its community's moderators, by bell and push, and clears for all](backlog.d/reading-owed-a-report-notice-reaches-a-bde-moderator.md) | mi9t-mod-seat (also E) | now | Mi 9T account alpha granted MODERATE in a BDE (not platform admin), a reporter account, a test community | A second account reports a personal post in that BDE's space; PASS = the new-report push arrives, tap opens /admin/moderation listing it, social-service logs "[ADMIN_QUEUES] admin_report <id> told to N of N handler(s)". Make alpha a community moderator, a member reports a nickname; PASS = the reported-nickname push opens the notifications list, clearing it takes the row off the bell. Control: an out-of-scope report moves nothing. Revoke the grants afterwards. |
| [a verdict the plugin earned is lifted by the plugin alone, and a salon of the history flap is counted once](backlog.d/reading-owed-a-plugin-verdict-is-lifted-by-the-plugin-alone.md) | mi9t-net (also E) | now | Mi 9T, iPhone 12, dev account | Row 1, Mi 9T: block DNS for the app only (adb private DNS to an unresolvable host, Wi-Fi up), send a message; PASS = ONE "server unreachable (transport failure: string, plugin stack)", no "server reachable again" while blocked, then ONE "server reachable again (N answer(s) from the webview stack did not lift it)" and one outbox flush after unblocking. Row 3, iPhone: switch language and count "[TAURI] Couldn't find callback id" over 90 s in the syslog; PASS = 0. |
| [Read on both phones: a push raised while the app is dead titles an unnamed group by its members' first names (](backlog.d/an-unnamed-group-s-push-names-its-members-by-first-name.md) | push-dead-app (also E) | now | unnamed group of 3 on dev (bench account + 2 seats), a web seat that types real input, pymobiledevice3 syslog | Dead-app push: Mi 9T `am crash` (not force-stop), remove a member from the web, send a text; PASS = logcat [GROUP_LABEL] titled by first names and the banner names the one member left. iPhone: terminate, same. Renamed group (typed input then Valider), kill, send; PASS = banner uses the stored name. |

### E - the iPhone 12 - 7

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |
| [every notice kind becomes seen and leaves the shade, on both phones](backlog.d/reading-owed-every-notice-kind-clears.md) | iphone-notif | now | iPhone account gamma, a web seat, pymobiledevice3 syslog filtered on CanariPush | iPhone follow request and comment kinds PASS 2026-12-12; owed: a booking notice on the iPhone, follow request and booking on the Mi 9T. Original: App backgrounded, a web seat sends a follow request; the banner lands, open the follow-request inbox; PASS = the banner is gone, syslog "notice banner(s) removed", a message banner kept as a control stays, the badge unchanged. Also a booking notice and a comment notice if time permits. Withdraw the request afterwards. Take it in the same sitting as the community-notice entry. |
| [iPhone: every message push after a sign-out logs an ERROR line in the notification extension: built 2026-12-11, reading owed](backlog.d/ios-communication-notifications.md) | iphone-push | now | iPhone 12, 2 test accounts, pymobiledevice3 syslog | Sign out the test account, send a DM and a group message from a second account so a push is still delivered; PASS = plain banner with no reply button and syslog reason=no-account-context, no WARN and no ERROR on any push. Lock after a restart before first unlock and send once; PASS = skipped once with the same reason, no ERROR or WARN. |

### G - production, read-only - 0 (4 taken 2026-12-11, [verdicts](device-readings-1-10-1-prod.md))

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |

### I - the Android emulator (UI-only readings) - 10

Re-bucketed 2026-12-12, after the emulator sign-in passed on alpha.6 (E1 and E2, [seats](../../tools/cross-client-harness/README.md#emulator-seats-e1-e2)): every reading whose substance is the screen only. **Criterion, emulator or Mi 9T:**
a reading that only needs the Android UI (display, navigation, Minesweeper, forms) is taken on the
official Android emulator on the lead's PC, in parallel with the other sittings. Anything bound to
hardware or the vendor's Android stays on the real Mi 9T: push and FCM, calls, camera, battery, OEM
restrictions, biometrics. When in doubt it is a Mi 9T reading (bucket D).

**Second emulator pass, 2026-12-12 ([verdicts](device-readings-1-10-1-emulator-b2.md)): E1 freed of its stale devices and enrolled, three entries read (both Minesweeper entries, universal search), none closed whole, 0 FAIL, 0 entries deleted.**

**First emulator pass, 2026-12-12 ([verdicts](device-readings-1-10-1-emulator.md)): 8 of the 11 entries read, none closed whole, 8 PARTIAL (each entry now names only what is left in its own `reading-procedure:`), 3 not taken (the two Minesweeper entries and the HEIC/GIF notice), 0 FAIL, 0 entries deleted.** Finding: the owner seat on the emulator (E1) cannot enroll, because its account is at the 15-device limit, so every reading needing an MLS send or receive from E1 (peer bubbles, a message word in the local index, a DM reel) waits for the account to be freed of stale devices.

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |

### T - closed by a provoking test - 12

A reading that waits for a rare event nobody can cause by hand (a `[ROW_HEALTH]`
episode in production, a network cut at an exact instant) is closed by an automated, reproducible
test that provokes the event and asserts the behaviour; the test stays in CI, and a field
observation is a bonus, not a debt. Its PASS line names the test file.

Closed 2026-12-11, each entry deleted with its mutation proof (the test fails with the behaviour removed):

- Salon texts held by a `502` posted out of order: the T1..T8 drill in `frontend/src/lib/composables/useMessaging.salonOrder.svelte.test.ts` (mutation: `salonLaneTurnAhead` returns null, 12 of 16 fail).
- A request cut by the suspension is not a server failure: `suspensionEpoch.test.ts` and the `*.suspension.test.ts` files (mutation: `markIfSuspended` returns false).
- The in-app log reports a line lost at a record seam: the many-Home-trips soak in `frontend/src/lib/utils/appLog.test.ts` (mutation: `requeue()` drops the cut batch, 5 fail).
- KeyPackage pool topped up while connected: the `key_packages_low` refill test in `frontend/src/lib/services/WebMlsService.keyPackageRound.test.ts` (mutation: the generate call removed). Not observed: the production `key_package` row ages, a read-only measurement covered by `frontend/mls-core/tests/last_resort_rotation.rs`.
- Rows before ratchet, withheld-ack metric: the `row-health` wiring test in `frontend/src/lib/services/BaseMlsService.leadLostAck.test.ts` (mutation: the post replaced by a no-op). Server format: `messaging.controller.row-health.spec.ts`. Not observed: a production `[ROW_HEALTH]` count.
- Rows before ratchet, Tauri resume live-ahead persist: `TauriMlsService.resumeReload.test.ts` (mutation: `persistCheckpoint()` no-op, 3 fail).
- Rows before ratchet, `changeDeviceKey`: `BaseMlsService.rowsBeforeRatchet.test.ts` (mutation: the re-seal checkpoint bypassed, 4 fail).
- A Welcome sent again is published once: the "same Welcome sent again" tests in `apps/chat-delivery-service/src/services/messaging.welcome-membership.spec.ts` (mutation: the `already_ran` branch disabled, 2 fail). Not observed: a production `DELIVERY_ALREADY_RAN` count.

Closed 2026-12-12 (second pass), each entry deleted with its mutation proof:

- The FCM cache take runs on the native signal, the five-second timer is gone: `frontend/src/lib/utils/chat/fcmCacheSignal.test.ts` now asserts the refusal line a reading looks for, the take owed to the drain's end, and a source guard on `ChatBackgroundService.svelte` (mutations: `catchupEnded` returns early, 3 fail; the refusal line reworded, 1 fails; the gate forced open, 4 fail; a `setInterval` calling `take_fcm_cache` added, the guard fails). Not observed: the native `tellPage` hop at the PIN gate on a device (the Kotlin and Swift sources are only guarded statically).
- Signing out logs no push deregistration 401: `frontend/src/lib/composables/session/signOutEndsLiveSession.test.ts` (client sends no unregister; mutation: the call reintroduced, 1 fails) and `apps/chat-delivery-service/src/controllers/internal.controller.session-end.spec.ts` (the server deletes the ended session's push row; mutation: the by-session delete removed, 2 fail).
- A phone with notifications off is counted under `[PUSH_PERMISSION_OFF]`: `apps/chat-delivery-service/src/utils/push-coverage.spec.ts` (mutation: the count forced to 0, 1 fails). Not observed: the SQL against a real Postgres (its text is asserted) and a daily line on dev.
- The native socket's typed connect failure and the media bubble's reconnect: `frontend/src/lib/mls-client/initializeConnection.test.ts` (mutation: the transport branch disabled, 1 fails), `nativeSocketConnect.test.ts` (`kind: 'connect'` no longer typed, 1 fails), `mediaErrors.test.ts` (unreachable logged at error, 2 fail) and `useMediaReconnectRetry.svelte.test.ts` with `MessageBubble.mediaReconnect.svelte.test.ts` (the reconnect subscription removed, 3 fail). Not observed: the real Wi-Fi cut on the phones.

### H - not a reading: a build - 1

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |

## Closing a reading

Take it, then delete the entry (or, when part of the chantier remains, retitle it to name what is
LEFT). **Four ways to close one:** take it on the bench (the Mi 9T, the iPhone, the web, dev), take
it on the Android emulator when it is bucket I, write the test that provokes the event and assert the
behaviour when it is bucket T (the entry is deleted when that test is merged and green in CI), or
count it passed when it needs the owner's own hand (the school mailbox and the Lydia console
included, since 2026-12-11). Lower `READING_CEILING` in `tools/backlog-plan/plan.mjs` by the number closed. A reading that
fails is not closed: it becomes a P1 or P2 fix entry. Before the stable is cut, `bun
tools/backlog-plan/plan.mjs --owed 1.10.1` must pass. The rule behind it is in
[durable-rules](durable-rules.md#release-and-ci---cicd) (a reading carries its triage; the count has
a ceiling; a stable is gated on its readings).
