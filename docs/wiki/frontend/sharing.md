# Sharing into and out of Canari

The OS share sheet, both ways, the way Messenger or Discord use it (user, 2026-10-11; made a
priority 2026-10-21). **In**: another app's "Partager" offers Canari, the member picks a conversation
or a salon, and the content waits in that conversation's composer. **Out**: "Partager..." on a
message, a picture or a post opens the system sheet.

## The lots and where each stands

| Lot | What | State |
| --- | --- | --- |
| S1+S2 | Share IN on Android: the intent filter, the native copy, the "Envoyer a..." picker, the composer staging | built (this page) |
| S3 | Share OUT (Android + iOS): `share_text` / `share_staged`, message and post menus | built - [share-out](share-out.md) |
| S4 | Share IN on iOS: a Share Extension `CanariShare` in the App Group, a third signing profile | **built (2026-10-22), owed the iPhone readings** - [the iOS path](#share-in-ios---the-path) |
| S5 | Conversation suggestions in the share sheet: Android sharing shortcuts, iOS `INSendMessageIntent` donations read back by `CanariShare` | built - [Android](#share-suggestions-android---lot-s5); **iOS built (2026-10-27), owed a CI compile and the iPhone readings** - [iOS](#share-suggestions-ios---lot-s5) |
| S6 | A post's or a reel's share sheet, Instagram's: send into a conversation, copy the link, the system sheet; a shared reel's card opens the viewer | built, design decided 2026-10-23 - [below](#a-post-or-a-reel-shared-from-its-sheet---lot-s6) |

## Share IN, Android - the path

1. **The manifest** offers `SEND` and `SEND_MULTIPLE` for `text/*`, `image/*`, `video/*`, `audio/*`
   and `application/*` on `MainActivity` (`singleTask`), hand-maintained OUTSIDE the deep-link
   plugin's generated block. Guard: `src/lib/mobile/androidShareManifest.test.ts`. The deep-link
   plugin only reads `VIEW` intents, so a share never reaches `onOpenUrl`.
2. **`IncomingShare.kt` copies at once, off the UI thread, one capture at a time.** A `content://`
   grant lasts only as long as the sender lets this activity hold it, and the page reads much later,
   after the PIN. Each stream is streamed (64 KiB buffer, never whole in memory) into
   `cache/shared_inbox/<share id>/`. Refused, and counted (`share/ShareRules.kt`, JVM-tested in
   `android-tests`):
   - a non-`content://` URI: a `file://` would let the sender name our own data;
   - one of THIS app's authorities (`fr.emse.canari.fileprovider` exposes parts of our cache): the
     sender would make us copy our own private file back to ourselves (a confused deputy) -
     **with ONE exception: exactly `fr.emse.canari.fileprovider/share_out/<token>/<name>`, and only
     under the token of the share Canari is making, consumed on use** (`ShareRules.sharedOutToken`,
     `IncomingShare.claimSharedOut`). See
     [the round trip](#a-message-shared-out-and-back-into-canari-2026-12-03);
   - a URI under a grant Canari HOLDS (`persistedUriPermissions`): a document the member gave to
     Canari, not to the sender;
   - an unreadable stream, more than 10 files, a file over 200 MB, or a share past 300 MB in all -
     bounds on DISK. The upload ceiling is the SERVER's number, which only the page can ask, so the
     page applies it (step 6).
   Names are reduced to their last segment and a conservative character set
   (`share/SharedFileName.kt`). `onCreate` skips a relaunch (`savedInstanceState`,
   `FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY`) so a share is never offered twice.
   **A share that kept no file keeps no folder**: a text share, or one whose every stream was
   refused, deletes its `shared_inbox/<id>/` before the manifest is written. No manifest entry names
   that folder, so nothing else would delete it while the process lives - text shares left one
   empty folder each until 2026-10-27 (Mi 9T); `sweepOrphansOnce` removes those at the next process
   start. Guard: `androidShareInbox.test.ts`.
   **At rest**: the manifest (files dir) and the copies (`cache/shared_inbox/`) live in the app's
   credential-encrypted storage - unreadable until the first unlock after boot, then readable by the
   app's uid alone - and neither is backed up (the cache never is; the data domain is excluded).
   Nothing is added on top: an app-held key protects nothing against an attacker who can already
   act as the app (the reasoning is under the iOS path, "At rest").
3. **The handoff is a file, `pending_share.json`** in the Tauri data directory, because a cold start
   gets the intent before the page exists and a value pushed into a page that then navigates is
   lost. It is written to a `.tmp` and renamed into place, so a drain on a return to the foreground
   never reads half of it. `read_and_clear_pending_share` (`commands/handoff.rs`, the same helper as
   the CallKit answer's `pending_call_accept.json`) hands it over exactly once: it **claims the file
   by renaming it before reading it**, so a newer manifest renamed into place meanwhile waits for
   the next drain instead of being deleted unread. It answers `{ manifest, epoch }`: the manifest
   carries the share epoch its capture started in, and an older one than the current is stale (see
   the sign-out decision below). A capture replacing an undrained share claims
   the older manifest the same way, so each manifest has exactly one taker.
   **Nothing older is deleted until a new share is handed over**: a capture that throws or keeps
   nothing leaves the share before it intact (refusals of an all-refused share are added to the
   waiting manifest, or handed over alone). Then each copy is deleted by whoever ends its share -
   the staging releasing it (`release_picked_file`), the page dropping it unread on cancel, on a
   replacement or over the ceiling (`release_picked_file`, the same allowlist), or the capture that
   replaces an undrained share. What a dead page leaves is swept **once per process, at the first
   `onCreate`** - when no page exists to be staging anything - keeping only what the waiting
   manifest names (`IncomingShare.sweepOrphansOnce`). An activity re-created INSIDE a living process
   does not sweep: what its dead page held waits for the next process start.
   The claim is atomic because `rename(2)` resolves its path atomically (Android, iOS); a Rust test
   races two takers on it (`commands/handoff.rs`, POSIX only - Windows renames by handle).
   The Kotlin half (claim, replace, sweep) has no JVM test: it is Android-only, and is read on the
   Mi 9T (Owed).
4. **The page drains** (`IncomingShareHost.svelte`, mounted on every route by
   `ChatBackgroundService`) at mount, on `canari:incoming-share` (the native side announcing a share
   to a live page) and on `canari:foreground`. The listener is registered before the first drain,
   so no share falls between the two. **The drain takes the text and the file NAMES, no bytes**: it
   runs before the PIN, and reading a share there would hold it in the WebView for as long as the
   member takes to unlock and choose. What the native side refused is said in a toast
   (`share_items_lost`).
5. **"Envoyer a..."** is the forward picker (`ForwardMessageModal`, `variant="share"`): DMs, groups
   and salons, **most recent first** like every other share surface, alphabetical once a search is
   typed (decided by the lead on 2026-11-12, under the owner's delegation: it used to be alphabetical
   always, so the conversation just left was buried only here; reversible). It opens only when the session is up, so the PIN always comes first, with no clock.
   The pick is published as a deep-link landing (`notifNav.navigate`, and NOTHING else), so the
   conversation opens exactly as a tapped notification would, salons under `/communities` included:
   the landing effect in `ChatBackgroundService` routes and selects. `landShareOn` used to `goto`
   the route as well, and on a phone already on `/chat` that navigation's `beforeNavigate` drained
   the overlay stack AFTER the effect had opened the conversation - the share was staged in a
   composer that closed at once (read on the Mi 9T, 2026-10-27, `1.5.0`).
   **A landing that ends without displaying its target** (abandoned, or the member went elsewhere)
   gives the share back to the picker (`incomingShare.releaseTarget`): the landing ending is the
   fact that says so.
6. **The chat page stages it** once that conversation is the one displayed
   (`incomingShare.takeFor`): the text joins the draft (in front of anything already typed), and the
   files are read NOW and **one at a time** (`stageSharedFiles`), behind the same session hold as a
   picked file (`whenSessionUp`), every one into the conversation the share was taken by - read ONCE,
   so a member opening another one during a video re-encode does not receive the rest - each read BY RANGES (`fileFromNativePick`, never whole into the WebView: 2026-12-14, [mobile](mobile.md#a-picked-file-never-crosses-into-the-webview-whole-ios-2026-12-14)),
   released once read, and staged before the next is read. **A non-video over
   the composer's ceiling is deleted unread**: the manifest carries each copy's size, and the share
   applies the composer's own predicate (`refusedBeforePreparation`, `media.ts`) against the
   server's `uploadLimits()`; a video goes to the encoder, which is its ceiling. Its allowlist names the inbox itself and NOT the app cache around it, which also
   holds the WebView's files and the gallery's decrypted staging; on Android its other roots are the
   EXTERNAL cache and the process temp directory, so the two names are pinned equal by a test. The
   files then go through `handleFilesSelected` - the same size ceiling, compression and video
   re-encode as a picked file. **The member sends with Send. A share is never sent on its own.**

## Share suggestions, Android - lot S5

Android's share sheet shows Canari's recent conversations as direct targets, like Messenger
(user, 2026-10-22). Picking one opens the same "Envoyer a..." picker with that conversation first
and highlighted; **the member still taps it, and still sends with Send** - a suggestion is a
preselection, never a destination by itself.

- **What is published** (`sharing/shareTargets.ts`): the picker's own destinations
  (`sharing/shareDestinations.ts`, the names the picker shows; a salon carries its community),
  restricted to conversations that can receive (`lifecycle === 'active'`) and whose name is known,
  ordered by the sidebar's one recency key (`compareConversationRecency`), the top
  `MAX_SHARE_TARGETS` (5). Each is a DYNAMIC shortcut `c:<conversation id>`, labelled with the
  name, in the share-target category of `res/xml/shortcuts.xml` (the `android.app.shortcuts`
  meta-data on MainActivity, hand-maintained; its types are the SEND filter's). A tap from the
  launcher's long-press menu, where dynamic shortcuts also appear, opens the conversation's
  `fr.emse.canari://chat/<id>` link like a notification. **Each target carries a picture**
  (the "picture of a shortcut" bullet below).
- **The picture of a shortcut (2026-11-20).** Until then a target was published with no icon, and the
  launcher's long-press menu drew an empty white circle where Messenger and Google Messages draw a
  face (owner's screenshot). Now:
  - **What the page sends** (`ShareTarget.avatar`, `shareTargets.ts`): an id and a kind, never a
    location and never bytes - `{ kind: 'user', id }` for a DM's peer, `{ kind: 'media', id }` for a
    group's `imageMediaId` or, for a salon, its community's logo (`channelCommunityLogos`, from
    `WorkspaceLike.imageMediaId`): what `ConversationPickList` draws. None known -> the key is absent
    and the native side draws the initials of the label. The picture is part of the "last told" key
    (`keyOf`), so a changed group image is republished at the next departure.
  - **Who fetches** (`ShortcutIcons.Source`, the plugin's seam): the avatar fetch needs the push
    secret, the 24 h file cache and the remembered absence of a photo, which live in the APP module
    (`CanariFirebaseMessagingService`: `fetchAvatar`, `fetchPublicMediaIcon`, `cachedRemoteIcon`,
    `generateInitialsBitmap`) - and the plugin cannot reach the app. `CanariApplication.onCreate`
    registers `shortcutIconSource`, so the shortcuts use THE SAME fetch, the SAME cache files and the
    SAME initials disc as every notification, sized like a fetched picture (`notificationIconSizePx`, so a
    disc and a photo sit alike on the icon canvas). Nothing crosses the bridge but the id. `ShortcutIcons`
    (public) carries `Avatar`, the two kind constants and `Cached`; `ShareTargets` stays internal to the plugin.
  - **A publish never waits for the network.** `cachedIconState` (the ONE place the picture's and the
    absence's freshness are tested, asked first by `cachedRemoteIcon` too) answers from the cache alone,
    silently - no line per target. `ShareTargets.publish` pushes each target with the cached picture, else the
    initials disc; the cache answers `Cached.Hit`, `Cached.Absent` (the server answered there is no photo,
    remembered: initials, nothing fetched, nothing logged) or `Cached.Miss`; only the misses are then
    fetched one at a time on `ShareTargets.iconThread` and pushed AGAIN under the same id, which
    replaces the shortcut (idempotent; `pushOne` serves both pushes). No timer. A target whose photo
    is cached costs one push, so the platform's background rate limit on shortcut updates is spent
    only by genuine misses.
  - **A late fetch cannot outlive a clear.** `UpgradeGeneration` (pure, JVM-tested by `UpgradeGenerationTest`) starts a
    generation at every publish - BEFORE it removes any stale id, or an upgrade of the previous publish
    could push a removed id back and leave an orphan - and ends it at every clear; an upgrade pushes only through
    `runIfCurrent`, the check and the push one step under its lock, and the
    sign-out's `clear` therefore drops one still in flight - it cannot put a conversation back.
  - **One icon helper for both kinds of shortcut** (`ShortcutIcons.adaptive`): the circular picture
    (or disc) is centred on a 108-unit adaptive canvas at 72 units - the window every launcher mask
    shows (`IconCompat.createWithAdaptiveBitmap`) - so a circle mask shows the whole face, uncropped,
    and no white ring appears. `publishConversationShortcut` (the notification's `chat_<group>`)
    uses it too, so the two paths look identical. A launcher with a squircle mask shows the circle
    inside it.
  - **Privacy.** No new file: the pictures are the avatar and logo caches the notifications already
    keep (`avatar_<id>.jpg`, `assologo_<id>.jpg`, `.absent`), which the app deliberately keeps at
    sign-out (`backup_exclusion.rs`, `AtSignOut::Kept`: refetched on a miss, and a member's directory
    photo is the same one the whole directory shows). What identifies the account in a shortcut -
    its name and its icon - is erased with the shortcut itself, by the same record-and-clear as
    before. Logs carry no name: an avatar kind's length, a rank, an exception class.
  - **Wiring is pinned** by `androidShortcutsManifest.test.ts` (both publishers use `adaptive`, the
    app registers the source, the cached half never asks the network, a clear supersedes a late
    upgrade) and `shareTargets.test.ts` (which picture each kind of destination names). The Kotlin is
    compiled by CI's APK build only.
- **When**: when the member LEAVES the app (`followShareTargets`, `sharing/shareTargetsFollow.svelte.ts`,
  on `onAppScreenChange`), and when the member moves the switch (off clears at once, on publishes
  at once) - never on a change of the conversation map. The list has one kind of reader, the
  system share sheet and the launcher, and both are outside the app. Following the map (an
  `$effect` in `IncomingShareHost` until 2026-11-18) made every provisional state of a first sync a
  publish - 23 in one sync on the Mi 9T: rows a Welcome makes are seeded with the admission's time
  and fall to their real place when their history lands from a peer, a DM's name is read from a
  cache no effect tracks, a salon's community loads late - and the end of a first sync is not a
  fact the client holds ([read on both phones](../device-verification.md)).
  The list is sent only when its ordered ids and names differ from what the native side was last
  told (`shareTargetsNative.ts`) - idempotence from that state, no debounce and no clock. A
  signed-out or still-loading session publishes nothing and erases nothing: the gate is
  `conversationSourcesSettled`, whose restore half (`conversationsRestored`) is reset at sign-out
  with the map (`invalidateRestores`), so a departure during the next account's restore sends
  nothing and the following one sends its list. The conversation map is read only at a trigger.
  On iOS the departure's publish runs under `holdWhileLeaving` (`utils/backgroundFlush.ts`): the
  native side replaces its donations one by one, and a suspension mid-way would leave none or a
  few. **Accepted stale cases** (each corrected at the next departure): Android split screen with
  both apps resumed (Canari never leaves, so nothing is sent); Canari's own in-app share sheet on
  iOS (it opens over the app, which does not leave); a departure mid-first-sync, which sends the
  provisional list of that moment.
  Each publish writes ONE in-app log line saying how it differs from the one before
  (`[ShareTargets] published (<reason>): added [id8], removed [id8], N relabelled, reordered|same order; N of M present, N stale left`,
  `describeShareTargetsChange`) - ids as prefixes, never a name.
- **Native** (`tauri-plugin-gallery`, `ShareTargets.kt`, beside S3's commands): `publish_share_targets`
  adds by its own ids and removes the ids it published before and no longer names;
  `clear_share_targets` removes every id it ever recorded. The ids are recorded in the plugin's
  preferences (`ShortcutRecord`) BEFORE the platform is touched, and a record that cannot be
  written aborts the call, so a later process removes exactly them - an allowlist, never a
  pattern. A publish answers what the platform LISTS afterwards (`present`, read back with
  `getDynamicShortcuts`, since the per-activity cap can evict a push at once) and the stale ids it
  could not remove (`leftover`); a leftover makes the page forget what it told the native side, so
  the next call is sent whatever it asks. It never calls `setDynamicShortcuts` or `removeAllDynamicShortcuts`:
  the long-lived `chat_<group>` shortcuts that make message notifications conversations
  (`CanariFirebaseMessagingService.publishConversationShortcut`) share the dynamic set. NOT
  long-lived: the sheet needs no cached copy, so removing the dynamic shortcut removes it
  everywhere. Capped at `getMaxShortcutCountPerActivity`.
- **A group's shortcut carries the GROUP's picture, never the sender's (2026-12-15).** On API 30+ the
  `chat_<group>` shortcut's icon is the notification's header circle. It was published with the
  sender's face on every post (the last speaker won) and with that sender as its Person. Now
  `ConversationShortcutIcon.plan` (pure, JVM-tested; the FCM service hands the shortcut nothing but
  its output) gives a DM the peer's face and Person, and a group its own picture, else the initials
  of its title, and NO Person. The group's picture is known natively through its own statement,
  `publish_group_pictures` (`groupPicturesNative.ts`, `GroupPictures.kt`, prefs `canari_group_pictures`):
  group id to public media id for EVERY group row the page holds, the whole set restated on change,
  with the lifetime of the sealed group names (`groupNameMirror.ts`) and erased at sign-out by
  `clear_conversation_shortcuts` (`ConversationShortcuts.clear`). It is NOT part of the share
  suggestions, so it does not depend on the five most recent conversations nor on the member leaving
  suggestions on. The push reads the file cache only (`ConversationShortcutIcon.groupPicture`; an
  unreadable store or cache is logged and draws the placeholder): no network on the post path. The
  statement also fetches, off its own answer (`GroupPictures.prefetch`, one thread), every stated
  picture the cache lacks, so the NEXT push finds it; a miss draws the placeholder now. The message line
  keeps the sender's face (the MessagingStyle Person). iOS is not affected the same way: the NSE
  intent sets no group image, the sender's `INPerson` image is Apple's own banner avatar for a
  message, so the page never states group pictures on iOS (Android gate in `publishGroupPictures`;
  the Swift handler stays only as the registered command's answer and is unreachable). A sign-out
  erase bumps a generation: a statement queued before it is dropped (logged), and an in-flight one
  does not mark its set as stated. The prefetch queues a media id once while it is pending.
  An ENCRYPTED group picture (2026-12-30, [sealed group pictures](../protocols/sealed-group-pictures.md)) is never served, so the prefetch cannot fetch it: the page decrypts it and hands the bytes over first (`cache_group_picture`, `cacheSealedGroupPictures`, `GroupPictures.store`), into the file a fetched picture lands in, then states the group to media id map.
- **A salon never publishes a conversation shortcut** (2026-11-01), though its notification takes
  the group shape since then: the cap above is shared, a busy salon posting one per message would
  evict the DMs' shortcuts and these suggestions, and the sheet offers conversations, not salons.
  `showMessageNotification` skips `publishConversationShortcut` for a `channel_` id and keeps the
  large icon (the speaker's face or initials). The `chat_channel_*` shortcuts the WebSocket trigger
  published before that are retired ONCE PER INSTALL: `CanariApplication` calls
  `ConversationShortcuts.removeRecordedWithPrefix` (`removeLongLivedShortcuts`, the record rewritten,
  the count logged at INFO) and then writes the done flag `salon_shortcuts_retired`
  (SharedPreferences `canari_one_time_steps`) - only after a removal that did not fail, and never on
  an unreadable record (`ShortcutRecord.readOrNull` answers null), so either is tried again at the
  next start. **A salon shortcut the user pinned to the home screen is disabled
  too** (`disablePinnedShortcuts`): it stays on the launcher, greyed out, and says it is no longer
  available.
- **Erased at sign-out, with the notifications' conversation shortcuts** (an account switch
  included, the user's rule for the pending share too: nothing of an account stays for the next
  one). `clearAuthUnderway` calls `eraseAccountShortcuts` beside `discardSharedOut`, for
  `clearAuth` and `clearAuthLocally` alike. It ALWAYS asks the native side to clear the
  suggestions (only the native record knows for certain; the setting's own clear may skip when the
  page knows it published nothing), resets the "last told" state so the next account publishes its
  own, and calls `clear_conversation_shortcuts`. The calls are queued, so they land after any
  publish already in flight. That last erase is OWED ON DISK from before the sign-out strips the
  push context (`notification_shortcuts_erase_owed`), settled once the native side answered, and
  completed at the next launch or before the next session's context if the app did not live to
  finish it ([mobile](mobile.md#communication-notifications-owner-2026-11-21)).
- **The conversation shortcuts** (`chat_<group>`, long-lived, a name and a Person each): the
  messaging service pushes them only through `ConversationShortcuts.push` (in the plugin, which the
  app module depends on), which records the id before pushing - an unrecorded push is refused - and
  keeps at most `ConversationShortcuts.CAP` (30): past it, the conversation whose notification is
  the oldest is removed. The sign-out clear removes every recorded id with
  `removeLongLivedShortcuts` (the dynamic shortcut and, on API 30+, the system's cached copy),
  disables the pinned ones, and empties the record only on success.
- **The hint is checked against the account**: `IncomingShare.kt` copies `EXTRA_SHORTCUT_ID` into
  `pending_share.json` as `target` only when it has the `c:` shape; the page parses it
  (`conversationIdFromShareTarget`) and preselects it only if the signed-in account's list holds
  that conversation (`suggestionIfHeld`) - a stale shortcut from another account targets nothing,
  and says so in the log.
- **The setting** "Suggestions dans le partage" (Settings > Preferences, both phone apps, ON by
  default, per device): off clears at once. The names leave Canari for the system (launcher, share
  sheet), which the user accepted knowingly; the privacy policy (section 7) and the register (C22)
  say so.

#### The picture of a shortcut: absence yields to presence

A remembered 404 (`avatar_<id>.absent`, 24 h) answers only "did the server say none when I asked".
Mi 9T, `1.8.0-alpha.1`: three contacts had photos (`avatar-presence` listed them) and their shortcuts
kept initials because the 404 predated the upload. The fact now invalidates the marker: `selectShareTargets`
sets `avatar.hasPhoto: true` for a DM peer when the session already knows the photo exists
(`knownAvatarPresence`, no request at a departure), `hasPhoto` is part of the publish key so it is
sent even when nothing else changed, and `ShareTargets.publish` calls `Source.forgetAbsence` before
reading the cache (`AvatarAbsence.yieldToPresence`). Not knowing is never a claim: the clock stays
as the fallback. Tests: `AvatarAbsenceTest.kt`, `shareTargets.test.ts`.

**The deeper cause (found in review of #3982): the Rust command dropped the picture.** `publish_share_targets`
deserializes into the plugin's `ShareTarget`, which had only `id`, `label` and `link`, so serde discarded
`avatar` before Kotlin was called: NO share-target picture, user or media, ever arrived through this
path since #3908 (2026-11-20, the commit that added the picture to the page and to Kotlin but not to the Rust struct, which dates from #2292), and every shortcut was initials whatever the cache held. That alone explains
the Mi 9T reading, media icons included; the absent marker was a second, hidden defect behind it.
`ShareTarget` now carries `avatar` (`kind`, `id`, `hasPhoto`, camelCase), pinned by a serde test in
`commands.rs`, and Kotlin logs the counts per publish (`publishShareTargets: N user avatar(s), N media
avatar(s), N known to have a photo`) so a reading can prove the field arrived.

**A bounded stale-true loop.** `known` presence lives for the session: a photo removed afterwards keeps
`hasPhoto` true, so each publish drops the marker and costs one extra avatar request for that user; the
404 re-creates the marker, and the next publish drops it again. One request per publish for that user,
until the app restarts. No test covers the re-creation of the marker by the 404 (it is in the FCM
service's fetch path, which a JVM test cannot reach).

**Known limits.** Android 9 (API 28, the app's minimum) does not list them: that needs
`androidx.sharetarget` and its chooser service, not shipped for one API level. A shortcut with a
picture NOT yet cached shows the initials until the fetch lands (seconds; the process may be frozen
after the departure, in which case the next departure completes it). A shortcut the
member PINNED from the launcher menu cannot be removed by any app: it is disabled at the next
publish or clear that drops it, and the launcher decides whether its label stays. iOS: its own
half, [below](#share-suggestions-ios---lot-s5), which had the same gap and now donates an
`INImage` per suggestion (read owed, [entry](../backlog.d/reading-owed-ios-share-photo-live-theme-and-sender.md)).

**The late picture, pinned by a JVM test (2026-11-22, `1.7.3-alpha.6`).** No test account has a profile photo and a
sign-out would drop the shared bench seat's state, so the upgrade is `ShareTargetsUpgradeTest.kt` over
`pure/ShareTargetsUpgrade.kt` (the loop `ShareTargets.upgradeIcons` runs, with the platform calls passed in): one
pending picture pushes the SAME shortcut id and the pass ends `upgradeIcons: 1 of 1 picture(s) set`; a `clear()` or a
later publish ends the pass and nothing is pushed back. The menu and the notification header draw their circle through
the one `ShortcutIcons.adaptive` helper (a source-level assertion: a `Bitmap` cannot be built on the JVM). Still read by
eye: a real face inside the circle, not cropped.

## Share suggestions, iOS - lot S5

The iPhone twin of the Android suggestions above, with the same decisions: the same list (the
picker's destinations, `lifecycle === 'active'`, named, `compareConversationRecency`, the top
`MAX_SHARE_TARGETS` = 5), the same JS path and the same triggers (`followShareTargets`: the
member leaving the app, and the switch; `syncShareTargets` -> `publishShareTargets` /
`clearShareTargets`, the "last told" state, the queue), the same setting (now shown on both phone
apps), the same erase at sign-out, and the same rule that **the picked suggestion is only a hint
and the picker still opens**. What differs is only what the platform holds.

- **What is donated** (`tauri-plugin-gallery/ios/Sources/ShareSuggestions.swift`, behind the same
  `publish_share_targets` / `clear_share_targets` commands, which no longer refuse iOS): one
  `INInteraction` per target, OUTGOING, wrapping an `INSendMessageIntent` whose
  `conversationIdentifier` is the Android shortcut id `c:<conversation id>` and whose
  `speakableGroupName` is the name; no recipients. **Each carries an `INImage`** on that parameter
  (`setImage(_:forParameterNamed:)`; the page's `avatar` now reaches Swift): the file the
  notification extension caches in the App Group (`avatar_<id>.jpg` for a person,
  `assologo_<id>.jpg` for a public media object, its 24 h window, the same 40-character id), else for
  a media object ONE unauthenticated fetch of `/api/media/public/<id>.webp` into that cache, else the
  indigo initials disc (192 px, letter ratio 0.4, the twin of `CanariInitialsImagePath`). A person's
  photo therefore appears only once the extension or the app cached it: the plugin holds no push
  secret to fetch it. Before this, the sheet drew empty grey circles (`1.8.0-alpha.3`). Each carries the group identifier
  `fr.emse.canari.share-suggestions`, and is donated oldest first so the most recent is the last
  the system learns. The targets are validated with Android's bounds (`c:` prefix, 200 for the id,
  100 for the label).
- **What is removed, and how it is known.** `INInteraction.delete(with: groupIdentifier)` - the
  group is a name this app alone writes, so the delete takes exactly what the suggestions donated,
  whichever process donated it, and never `deleteAll` (what the system learned of the app beyond
  them). A publish DELETES the group FIRST and donates only once the delete succeeded: a failed
  delete donates nothing and fails the call, so the page forgets what it told the native side and
  sends the next list whatever it asks - the old account's suggestions are never left beside new
  ones. The platform neither lists nor counts donations, so `present` is the number it accepted,
  `leftover` is always 0, and a clear answers how many the last publish left (`UserDefaults`). One
  serial queue orders a sign-out's clear after a publish in flight.
- **ON by default on iOS too - owner decision, 2026-11-08.** A donated `INSendMessageIntent` with a
  `speakableGroupName` feeds Siri suggestions BEYOND the share sheet: the names may appear in
  Spotlight, the Siri suggestions widget and possibly the lock screen (while Canari's "Show on Lock
  Screen" is on in iOS Settings). The owner kept the Android default (ON) and asked that it be said
  plainly: the setting's own text (`settings_share_suggestions_desc_ios` and `_android`, one per platform), the privacy policy's iPhone
  row and register row C22 name those places and say that the setting turns it off. Turning it off
  deletes the donation group (`clear_share_targets`). No behaviour differs from Android's.
- **What is never donated**: a message. The intent's `content`, `recipients`, `sender` and
  `attachments` are all nil - a conversation's NAME and its id are all the system receives (no
  avatar either: the plugin has no file of it, as on Android). The native lines log counts and
  `NSError` codes only, through `GalleryLog` (`Logger`, every interpolation `.public` and never a
  label), never a Swift `NSLog` (`nativeLogContent.test.ts`).
- **Erased at sign-out**, an account switch included (on one install, B signs in only after A
  signed out, [backlog](../plan.md#readings-owed)): `eraseAccountShortcuts` asks `clear_share_targets` on iOS too, ALWAYS
  (`force`), and since 2026-11-21 `clear_conversation_shortcuts` too: the iOS notification
  extension now donates an INCOMING `INSendMessageIntent` per message banner (a sender's name and
  face, the conversation's id and name - [communication
  notifications](mobile.md#communication-notifications-owner-2026-11-21)) in its own group,
  `fr.emse.canari.message-notifications`, which that command deletes
  (`ShareSuggestions.clearMessageNotifications`). It answers 0: the platform does not count a group.
- **The pick comes back through the Share Extension.** Its `Info.plist` declares
  `IntentsSupported` = [`INSendMessageIntent`] under `NSExtensionAttributes` - without it the sheet
  offers none of the donations. When the member picks a suggestion, `extensionContext.intent` is
  that `INSendMessageIntent`; `ShareViewController` reads its `conversationIdentifier`, checks the
  shape Android checks (`ShareRules.suggestedTarget`: `c:` and 3 to 200 characters, a malformed one
  logged and dropped) and the capture writes it into `pending_share.json` under Android's key
  `target`. The app's import carries every manifest key through unchanged (a Rust test pins
  `target`), and from there the page is Android's: `conversationIdFromShareTarget`, then
  `suggestionIfHeld` against the signed-in account.
- **A pick is a hint only while an account is signed in (2026-11-27).** `ShareRules.suggestionUsable`
  drops it, said at `notice`, when `push_context.json` (whole, as the notification extension reads
  it) names nobody. WHICH conversation it may preselect stays the page's question: the sheet can
  still show a previous account's senders (the notification extension erases its donations on its
  next run, [mobile](mobile.md#communication-notifications-owner-2026-11-21)), and such a pick
  preselects nothing because `suggestionIfHeld` takes only a conversation the signed-in account
  holds (`shareTargets.test.ts`). Refusing in the extension on the donations' owner would also have
  dropped the new account's own suggestions until that run.
- **Intents is linked by hand** in `project.pbxproj` into the app (where the plugin's static library
  donates) and `CanariShare` (which reads the picked intent). No capability, no entitlement and no
  portal step: Apple documents none for donating an interaction or declaring `IntentsSupported` in
  a share extension (the Siri capability is for apps that HANDLE intents); the iPhone reading
  confirms it.
- **What Apple's text was read for** ([Supporting suggestions in your app's share
  extension](https://developer.apple.com/documentation/foundation/supporting-suggestions-in-your-app-s-share-extension)):
  the extension's `IntentsSupported`, the donation of an `INSendMessageIntent` with
  `speakableGroupName` and `conversationIdentifier`, `extensionContext.intent` in the extension.
  It does not mention `NSUserActivityTypes` in the app's `Info.plist`, so none was added at first -
  **and that was the defect**: the first iPhone syslog (2026-11-08, `1.6.8-alpha.3`) read
  `publishShareTargets: 5 target(s)`, five `Can NOT donate INSendMessageIntent for fr.emse.canari`,
  `target #N was not donated (code 1901)`, `publish: 0 of 5 donated`. The donating app must declare
  the intent in `NSUserActivityTypes`; `canari_iOS/Info.plist` now does (a tracked, hand-kept file:
  `gen/apple/README.md` forbids a blind `tauri ios init`, `tauri.conf.json` carries no plist merge,
  and CI only patches the export-compliance key into it, so the key survives). No entitlement was
  added. **A compile proves nothing about a donation: the iPhone reading after the next pre-release
  (`donate`, not `0 of N`, then the sheet offering the conversations) is the proof, and is owed.** It says to donate when a message is sent or
  received; this donates the recency list instead, the Android decision - whether iOS ranks such
  donations into the sheet is the first thing the iPhone reading answers.
- Guards: `iosShareExtension.test.ts` (the plist key, the donation, the group delete before every
  publish and at every clear, the bounds against Kotlin and the page, the commands both sides name,
  the intent read and the `target` key, the sign-out path, Intents in both frameworks phases),
  `shareTargets.test.ts` (iOS publishes and clears through the same commands, and erases no
  conversation shortcut), `app_group_share.rs` (`target` survives the import).

## A post or a reel, shared from its sheet - lot S6

**Asked by the user on 1.4.0 (2026-10-23):** *"Le partage d'un post/reel devrait permettre de
partager dans l'app, et avoir un 'copier le lien', comme sur instagram"* - and to look at the design
together. The design was proposed with six questions, and the user answered them the same day
(the decisions close the section).

**What existed before it.** A post's menu had "Partager" (the system sheet on the phone apps, a
copied link elsewhere) and, on the phone apps only, "Copier le lien"; the reel rail's send was the
same "Partager" ([share-out](share-out.md)). Nothing sent a post INTO a conversation. But the pieces
were all there: a link to `/posts/<id>` pasted in a conversation already draws an in-app card
(`LinkPreviewCard` -> `canariLinkPreview.ts`), and a share from another app already travels
picker -> landing -> composer (lots S1+S2, above).

**Instagram's sheet, read on the user's phone (2026-10-23).** A bottom sheet with a grabber; a
search field with an "add people" icon; a three-column grid of recent conversations and people
(round avatar, name under it, a green dot when active, stacked avatars for a group), scrolling; a
fixed bottom row of round labelled actions scrolling sideways - "Copier le lien" first, WhatsApp,
"Ajouter a la story", "Partager" (the system sheet), Snapchat... The post behind is dimmed. A tap
on a person SELECTS it (several can be), and a "write a message" field and a Send button appear.

**What is built (`PostShareSheet.svelte`).** "Partager" in a post's menu, the rail's send and the
post page's header all open it. Canari has no presence and no story, so neither is copied.
- A grabber, the search field (name or community), and the grid of the picker's own destinations
  (`shareCandidates`, the function `ForwardMessageModal` now reads too), **most recent first**
  (`compareConversationRecency`, the sidebar's key); a salon shows its community under its name.
- The bottom row: **"Copier le lien"** first, then **"Partager via..."** (the system sheet) where
  one exists (`canShareOut`, the phone apps). On the web "Partager" no longer means "copy": the
  sheet is the same everywhere, minus the system row.
- **A tap on a conversation sends the post's link INTO it the way a share from another app goes**
  (`sendPostLinkInApp`): `incomingShare.offerTo` offers the link with its destination already
  picked - so the S1 picker never opens for it - `landShareOn` opens that conversation as a tapped
  notification would, and the chat page puts the link in the composer (`takeFor`). **The member
  sends with Send; a word can be typed first**, which is Instagram's message field without a second
  one. The landing does not navigate when the conversation's section is already shown, so nothing
  drains the overlay stack then: the sheet closes itself, and **the reel viewer closes on the
  sheet's `onSentInApp`**, called only when the landing was published (`sendPostLinkInApp` returns
  true). Without it a reel sent from `/chat` or `/communities` left the viewer over the composer
  holding the link (review of #2609, 2026-10-27).
- The sheet is loaded on its first open (`import()`), never with a card: it reads the conversation
  list (`globalChatSingleton`), which a feed scrolled past must not pay for.
- `offerTo` stamps the share with the page's current FLOOR (the last sign-out it saw): it was made
  after it, so the fence cannot refuse it, and a sign-out still drops it like any held share
  (`eraseIncomingShare` -> `incomingShare.drop`).

**What the link reveals, and to whom.** The link is `https://canari.emse.fr/posts/<id>`
(`postShareUrl`), the same for every row: the id and nothing else.
- **In a conversation**, the card is fetched by EACH READER under their own session (`getPost`): a
  reader the post's spaces exclude, or who is signed out, gets the fallback card ("unavailable",
  the route's generic label) - not a word of the post. The message itself stays end-to-end
  encrypted; an in-app link never goes through the server's link-preview fetch (`isInAppHref`
  branch), so no server learns which post was sent where.
- **Opened**, the link is the app's (Universal / App Link, `/posts/*` is claimed) or the web page,
  both behind sign-in and the post's own audience - a reader who may not see it gets "not found".
- **Pasted outside Canari** (copy, system sheet), an unfurler reads the server-rendered card: an
  ASSOCIATION post's text and picture to anyone holding the link, whatever its spaces; a personal
  post gets the generic card. **Kept as it is, by the user's decision** (2026-10-23, below;
  [seo](seo.md#a-shared-post-and-the-ten-days-it-previewed-as-nothing)).
- No new data is collected: no share count, no log of who shared what to whom.

**Decided by the user (2026-10-23), on the six questions this section first asked.**
1. **A shared reel's card opens the reel in the reels viewer**, not its page - BUILT. The in-app
   preview carries the post whole when it is a reel (`reelPost`, `canariLinkPreview.ts`; it is the
   post the READER's session read), and a tap on the card mounts `ReelViewer` on it (loaded on the
   tap, like the card's `PostMedia`), continuing with the other reels. There was no deep-link entry
   into the viewer to reuse: it is opened by its owner, as `PostContent` and `ReelsEntryButton`
   do. A tap before the card has read its post still opens the page - the card does not know yet.
   **One owner decides the tap**: once the card holds its `reelPost` its anchor carries
   `OWNS_CLICK_ATTRIBUTE` (`utils/openExternal.ts`), which the document's capture-phase
   `handleAppLinkClick` steps aside for, as it does for `ECOSYSTEM_SITE_ATTRIBUTE`; before that
   listener learned it, it navigated to `/posts/<id>` first and the card's `preventDefault` came too
   late (S10, both phones). Tested through the document listener in `SharedPostCard.svelte.test.ts`.
2. **The post page's header "Partager" opens the same sheet** - BUILT (`routes/posts/[postId]`);
   its in-place "Lien copie !" is gone, and its string with it.
3. **No sender warning** about recipients outside the post's spaces: it would be a new question
   asked of the server about other members. Not to be built.
4. **No dedicated MLS message type**: a shared post is its link and the in-app card. Not to be
   built.
5. **The external link preview stays as it is** ([seo](seo.md#a-shared-post-and-the-ten-days-it-previewed-as-nothing));
   the open question it was is closed.
6. **One destination per share stays**; sending to several at once from the sheet is LATER, not
   now. It would mean building the chat page's messaging context outside it.

**Owed**: on the Mi 9T and the iPhone - the sheet from a feed card, from a reel (it must sit above
the viewer) and from the post page; a tap lands in the conversation with the link in the composer,
Send draws the card; a tap on a reel's card opens the viewer; the recipient without the post's space
sees "unavailable"; "Copier le lien" and "Partager via..." from both. Tests:
`PostShareSheet.svelte.test.ts`, `sharePost.test.ts`, `shareDestinations.test.ts`,
`incomingShare.svelte.test.ts` (`offerTo`), `ReelViewer.rail` (the send opens the sheet, a sent reel closes the viewer),
`LinkPreviewCard.reel.svelte.test.ts` and `canariLinkPreview.test.ts` (a reel's card opens the
viewer, a post's its page).

## The shared-post bubble (owner, 2026-11-09: "comme Instagram")

A link to `/posts/<id>` in a conversation or a channel draws `SharedPostCard` (chosen in
`MessageTextBody`), no longer the generic `LinkPreviewCard`: author avatar and name, the first
picture decrypted by `PostMedia` (client-side CEK, no new crypto), a video as its ThumbHash with the
decorative flat white play glyph (`VideoRestingPlay`, no button; the glass glyph was retired 2026-12-23), a reel as the 9:16 card with a
"CanaReel" chip and a tap that opens the reels viewer, the caption on four lines.
- **The caption is the feed's own rendering** (owner, 2026-11-16: it was flat text, line breaks and `#` lost). The preview kept `markdownToPlainText(post.markdown)`; it now keeps the bounded markdown SOURCE (`sharedPostCaptionSource`, 600 chars, a torn `@[uuid]` dropped) and the card draws it through `PostMarkdown`, the component of the feed and the reel viewer (hashtags, mentions, links, emphasis, line breaks, no raw HTML). A picture written in the caption (`![](https://...)`) is reduced to its alt text by `sharedPostCaptionSource`: the card is drawn in every chat showing the post, a remote image would be a tracking fetch per reader (principle 3). It is `inert` and `pointer-events-none`: the whole card is the one link, so a tap on a hashtag opens the post, not the hashtag feed (a nested link would be a second control). The card reads the live post, not a stored excerpt, so no old message needs a migration. Read on both phones for a post (S3) and a CanaReel ([S6](../device-verification.md)), 2026-11-18.
- **Wire format unchanged**: the message is still the bare link, so an older app draws its generic card.
- **Recipient's rights**: `sharedPostPreview.ts` reads `GET /api/posts/:id` under the reader's
  session. 403/404/410 is a verdict (cached per viewer for the session, drawn "Publication
  indisponible", nothing of the post kept). A 401, a 5xx or no answer is `failed`: NOT cached, and
  drawn as a plain link to the post ("Aperçu non chargé"), never as the verdict. An id that is no
  UUID is unavailable with no request (the route's `ParseUUIDPipe` would refuse it on every mount).
  No signed-in viewer, nothing cached. A reel file answering `expired` turns the card unavailable;
  any other picture failure drops the picture, keeps the text. The name is `postAuthorName`, the
  post header's own resolver.
- **Requests**: no batched post read exists on the server. The card asks only once within the
  viewport band (`nearViewport`); answers are cached (80, keyed viewer + post; a mounted card keeps
  its own copy, so an eviction costs only the next mount) and a post shared twice is one in-flight
  read, cleared on success and failure alike.
- **One reel opener**: `SharedReelViewer` (static `ReelViewer`, live token at the open) is what both this
  card and `LinkPreviewCard` mount; neither carries its own copy.
- A post link typed inside a POST body (`PostContent`) keeps the generic card.

## Share IN, iOS - the path

iOS has no intent: another app's sheet runs a SEPARATE process, the Share Extension, which cannot
reach the app's sandbox. So the extension writes into the App Group (`group.fr.emse.canari`, the
container the NSE already shares), and the app carries the share out of it into exactly the layout
Android leaves - from there, steps 3 to 6 above are the same code.

1. **The extension** (`gen/apple/canari_Share/`, target `CanariShare`, bundle
   `fr.emse.canari.share`, App Groups entitlement only, no keychain) is activated for text, one web
   URL, and up to 10 images, movies or files (`Info.plist`). `ShareCapture.swift` is
   `IncomingShare.kt`'s twin: it takes `<AppGroup>/shared_inbox.lock` (`flock`, exclusive) for the
   whole capture, reads `<AppGroup>/share_epoch` ONCE it holds it, streams each item
   (`loadFileRepresentation`, 64 KiB chunks, never whole in memory) into
   `<AppGroup>/shared_inbox/<uuid>/` under Android's caps and names (`ShareRules.swift` - 10 files,
   200 MB each, 300 MB in all; a `file://` URL as TEXT and a file inside the App Group are refused;
   and 1 MiB of TEXT for the whole share, `maxTextBytes` - the bound Android has unnamed, an intent
   extra past about 1 MB failing its binder transaction - a part that would pass it refused and
   counted like a file over its ceiling),
   then writes `<AppGroup>/pending_share.json` in Android's schema (tmp + rename), with Android's
   claim/replace/refusal-merge rules by epoch. Every branch logs (`os_log`, subsystem
   `fr.emse.canari`, category `share`). Drift against the Kotlin is a vitest:
   `src/lib/mobile/iosShareExtension.test.ts`. **The capture runs under
   `performExpiringActivity`**: when the system takes its time back mid-copy it is cancelled at the
   next chunk (the provider load under way is cancelled too), deletes its partial directory and
   releases the lock before the expiry handler returns - an extension suspended holding a lock on a
   shared-container file is killed (`0xdead10cc`). **The app is signalled only AFTER the lock is
   released**, or its try-lock import would answer Busy. The activation counts are PER KIND (10
   pictures, 10 videos, 10 files): a mixed share over 10 in all is offered, and the copy keeps the
   first 10 and counts the rest as refused.
2. **It does not open the app.** An extension has no public API to launch its host app, and the
   responder-chain `openURL:` trick is undocumented private behaviour App Review may refuse, so it posts a
   LOCAL notification, "Choisissez la conversation" (fr/en from its own `Localizable.strings`, in
   the SYSTEM language - the extension cannot read the app's chosen locale), and says on its card to
   open Canari when notifications are off. The banner carries `canariLocal: incoming_share` and no
   `deepLink`: `canari_push.mm` recognises it, shows nothing while the app is on screen, and its tap
   only opens the app - it never reaches the push routing (which would accuse a missing target).
   A running app also gets the Darwin notification `fr.emse.canari.share-ready`.
3. **The app imports** (`commands/app_group_share.rs`, Rust so it is tested here and so ONE
   implementation serves every caller): at bootstrap, on `didBecomeActive`, on the Darwin signal, at
   the unlock (item 5), and inside `read_and_clear_pending_share` itself before its claim. It TRIES the lock (never waits: a
   capture in progress is `Busy`, and the next activation imports), claims the group manifest by
   rename, MOVES `<AppGroup>/shared_inbox/<id>` to the app cache's `shared_inbox/<id>` (one volume,
   a rename - a failed move deletes the source and errors, there is no copy fallback), rewrites each
   path to the moved file of the same name, and hands over to the data directory's
   `pending_share.json` with Android's replace-by-epoch semantics. When it imported, `canari_ios.mm`
   removes the banner and dispatches `canari:incoming-share`. The once-per-process orphan sweep
   covers BOTH inboxes (the App Group one only when the lock is free), and settles the leftover claim
   and staging files of the app data directory and - with the lock held - of the App Group store (an
   allowlist: `pending_share.json.draining`, `.importing`, `.replacing`, `.tmp`, `share_epoch.tmp` -
   the NSE's files sit beside them; a claim is put back or deleted as lost, item 5). **The launch import
   and sweep run before the Rust logger exists**, so they answer CODES that `canari_ios.mm` NSLogs
   (`IMPORT_*`; the sweep's `CanariShareSweep` report with its `SWEEP_*` bits), pinned on both sides
   by the vitest. Deferring them until the logger exists was refused: Tauri creates the WebView
   BEFORE the setup hook, so a page could claim a manifest and be staging copies the sweep would
   then delete.
   Once the page has read or discarded a share's last copy, its emptied `shared_inbox/<id>/` is
   removed at once (`remove_dir`, which refuses a directory still holding a copy).
4. **Sign-out leaves nothing in the App Group** with the same two page commands as Android:
   `advance_share_epoch` also writes `<AppGroup>/share_epoch` and FAILS CLOSED when it cannot
   (a stale group epoch would let an old capture look current), and `read_and_clear_pending_share`
   imports before it claims, so the erase deletes the group's share too. `share_epoch` is now kept
   across the app-data wipe (`storage.rs`, `KEPT_AT_TOP_LEVEL`): a reset count would make an old
   share look current against the group's copy - and on Android against a capture in flight.
   **A failed App Group copy is repaired at its source**: the launch sweep finds the group's epoch
   behind the app's (or unreadable), rewrites it, and says so at ERROR level; it never lowers it.
   The factory wipe (`clear_app_data`) also removes the group's `pending_share.json` and
   `shared_inbox/`, under the lock - an allowlist of those two paths.
5. **At rest: out of backups, NOT sealed.** The App Group and the app data directory were backed up
   on iOS until 1.7.2, which excludes both whole at every launch - the App Group through its `store/`
   directory, where every path above lives, since its container root refuses the flag
   ([mobile](mobile.md#the-app-group-a-store-directory-never-the-root-172))
   ([mobile](mobile.md#nothing-local-travels-to-another-phone-2026-11-20)); a waiting share holds what the member shared - the manifest
   carries the shared TEXT in the clear. The manifest sits under the flagged store, so neither writer
   (the extension's `writePending`, the app's `write_pending`) flags it per file any more (deleted in
   1.8.2, [mobile](mobile.md#the-native-caches-are-sealed-at-rest-and-kept-out-of-backups-2026-10-22)).
   The extension also excludes the WHOLE `<AppGroup>/shared_inbox/` directory on every capture - it
   holds share copies and nothing else, unlike the App Group store.
   **At rest, a waiting share is LOCKED WITH THE DEVICE (2026-10-27).** The extension writes its
   folder, every copy and the manifest under Data Protection's `CompleteUnlessOpen` class
   (`ShareCapture.lockedAtRest`, `.completeFileProtectionUnlessOpen`): a CLOSED file cannot be opened
   while the phone is locked, as under `Complete`, but a capture the lock interrupts can finish - it
   runs under an expiring activity (a long iCloud video), and under `Complete` its open copies stop
   writing and no new file can be created once the phone locks, losing the share. The app's
   `write_pending` gives the app-side manifest `Complete` while it is still empty
   (`native_cache::protect_until_unlocked`, failing closed - a persistent refusal there loses the
   share, said at ERROR, never routed around). The App Group's default,
   `CompleteUntilFirstUserAuthentication`, left all of it readable on a locked phone once it had been
   unlocked since boot. The move into the app cache is a rename, and a class belongs to the file, not
   the path; the import READS it back on the first copy (`[SHARE] share <id>: moved copy protection =
   ...`) rather than assuming it.
   **A locked read deletes nothing.** Every claim goes through `handoff::claim_and_read` (the
   extension's `claimPending` is its Swift twin): a read refused with `EPERM` - the OS error CODE iOS
   answers for a protected file while locked, never a message; in Swift the POSIX error under
   Foundation's read error, by domain and code - moves the claim back and answers `Protected`. The
   move back is `renamex_np(RENAME_EXCL)`, so a manifest that landed meanwhile is never overwritten:
   the claim then stays under its claim name. Any other failure is a broken file and is still
   deleted, so "locked" is no hiding place for corruption. **The code cannot say why**: an `EPERM`
   from another cause is treated the same, and that file is kept - put back at every claim, its
   inbox never swept, said each time.
   **The app consumes nothing while its side is locked.** Before it claims the App Group manifest,
   the import reads (never claims) the app data's waiting manifest and probes a protected write
   there (`app_side_locked`, `probe_protected_write`); either refused by Data Protection answers
   `IMPORT_PROTECTED` with the share still whole in the App Group, and the unlock imports it with
   the ordinary newest-wins rule, both shares readable then. Only a lock in the instant between
   that check and the hand-over's claim still meets a locked waiting share: that answers its own
   code, `IMPORT_DROPPED_OVER_LOCKED`, NSLogged at ERROR (at launch the only logger), never the
   "imported once unlocked" of `IMPORT_PROTECTED`. The probe's refusal keeps its code at every
   step - the create, the protection (`native_cache::protect_until_unlocked` reads the `NSError`'s
   POSIX code, top level or under `NSUnderlyingErrorKey`) and the reopen - so a locked device is
   classified, never reported as a failed hand-over. A lock landing AFTER the hand-over has claimed
   the waiting share and before it writes the new manifest refuses both writes: both shares are
   lost, in a window of a few file calls, and one ERROR line names both.
   **A share arriving over a LOCKED waiting one is the one that goes - keep-old, against the usual
   newest-wins, deliberately.** It is reached in that instant on the app side, and in the extension
   when the phone locks during a capture (a long iCloud video) while an older share waits. Why: the
   waiting share cannot be read, so neither its session (epoch) nor its copies can be known - to
   replace it would delete a share the member was already told is ready ("Choisissez la
   conversation"), unseen; dropping the new one is said to the member who is sharing right now (the
   extension answers `.failed`, its card says the share could not be prepared), and at ERROR in both
   logs. The alternative (leave the old claim as `.replacing`, write the new manifest, and let the
   launch sweep delete the old as `SWEEP_CLAIM_LOST`) was rejected: once an import has carried the
   newer share out, no manifest waits beside that claim, so the sweep PUTS IT BACK and the next
   import replaces the newer share with the older one.
   **The sweep** leaves an inbox whose manifest is locked whole (`SWEEP_PROTECTED`): which copies it
   names cannot be read. A CLAIM a dead process left (`.draining`, `.importing`, `.replacing`, in the
   app data directory and the App Group) is a whole share nobody took: put back when no manifest
   waits (`SWEEP_CLAIM_RESTORED`) - a rename, which works while locked - and deleted as lost when one
   does (`SWEEP_CLAIM_LOST`, an ERROR line). A staging `.tmp` is deleted.
   **Who asks about the lock.** The launch sweep and import run from `canari_ios_bootstrap`, BEFORE
   `ffi::start_app()` creates the application object, so they put no question to UIKit (one put there
   answers NO on every launch) - a locked launch is Rust's to answer, safely. Where the application
   object exists (an activation, the extension's signal) the import is not tried while
   `isProtectedDataAvailable` is false, and says so only when a share waits. **The unlock is an
   event**: `UIApplicationProtectedDataDidBecomeAvailable` (also delivered to an app resumed after
   it) imports the App Group share and, when a manifest already waits in the app data directory - a
   drain that found it locked after a locked launch - sends the page `canari:incoming-share`, the
   page draining only at its mount and on that event. Nothing retries on a timer. Tests:
   `handoff.rs` (a locked read leaves the file, a file landing meanwhile is never overwritten, a
   broken one is deleted), `app_group_share.rs` (a locked manifest leaves both inboxes whole; a
   locked App Group share, a locked app data manifest and a refused protected write consume
   nothing; a share or refusals arriving over a locked one answer `DroppedOverLocked` and delete
   nothing waiting; a leftover claim is put back or deleted as lost), `iosShareExtension.test.ts`
   (the classes, the put-back, every import code said by its own case, no UIKit question at
   bootstrap, the unlock observer).
   **Why not an app-level seal.** The backlog's first shape sealed the text with the install's cache
   key (`CNSEAL1`). Rejected: it protected the text while the copies stayed plain, cost two crypto
   twins of the envelope (Kotlin, Swift) or the Rust library in a memory-capped extension, and an
   attacker who reads the app's files on an unlocked phone can use its Keystore or Keychain entry
   too. The platform's protection covers text and files alike.
   **No log line names a shared file**: a copy is `<index>_<sender's name>`, so the picked-file commands
   say the byte count, never the path.

## Decisions

- **Destinations are conversations and salons, never a post** (user, 2026-10-11): a post's text is
  readable by the server, a message is end-to-end encrypted.
- **No server data is added.** The copies live in the app cache until the page reads them, and what
  is sent is an ordinary message.
- **A share is ERASED AT SIGN-OUT, an account switch included (user, 2026-10-22)** - it must never
  land in the account signed in next. This REVERSES the first decision ("a share belongs to the
  device holder", kept so a session expired at cold start would not lose it): the user chose the
  other risk. `clearAuthUnderway` calls `eraseIncomingShare` (`mobile/incomingShareSignOut.ts`):
  - the page's share is dropped and its copies deleted unread (`incomingShare.drop`);
  - a manifest not yet drained is CLAIMED through the drain's own command
    (`read_and_clear_pending_share`) and the copies it names are deleted unread;
  - what neither can see is closed by an ORDER, the share EPOCH (`share_epoch` in the app data
    directory, `commands/handoff.rs`). The erase ADVANCES it first. `IncomingShare.kt` reads it when
    a capture STARTS and stamps it on the manifest, and the drain returns the manifest with the
    current epoch: a capture still running natively at the sign-out lands STALE, and the next drain
    deletes it unread and offers nothing. The store is FENCED at the new epoch
    (`incomingShare.fence`), so a drain that claimed its manifest before the sign-out and offers it
    after is refused, its copies deleted. **The epoch fails CLOSED and never moves back**: an
    unreadable file is an error, not 0 - the drain then offers nothing, an advance refuses rather
    than restart the count, and a failed advance fences this process at `Infinity`. **It orders the
    native side too**: an older capture never replaces a newer session's waiting share (captures
    queue on one lock in no set order), a refusal count never crosses a sign-out, and the sweep at
    the first `onCreate` drops a waiting manifest from a signed-out session, so its copies do not
    wait on disk for the next account. A manifest the erase finds with the NEW epoch - a capture
    started in the instant after the advance - is the next session's, and is kept;
  - a staging in progress is checked against the sign-out generation read when the share was taken
    (`MainChatPage`): before each file (`stageSharedFiles`' `stillWanted`, the rest deleted unread),
    AFTER each file's preparation (`handleFilesSelected`'s, since a video re-encode takes seconds and
    `forgetAccount` has already emptied the queues), and a share held for the session
    (`whenSessionUp`) that is dropped or misdirected deletes its copies (`HeldSend.discard`). Nobody
    is told - nobody is signed in to be told.
  What is left: an unreadable claimed manifest keeps its copies until the next process start sweeps
  what no manifest names; and a persistently unreadable epoch file disables sharing INTO Canari (accused at
  every drain) until the app data is cleared - the price of never guessing which session a share is
  from. Tests: `incomingShareSignOut.test.ts` (nothing left in the
  page, on disk or as a copy; a running capture lands stale; a drain racing the sign-out cannot
  offer), `auth.shareErase.test.ts` (both sign-out exits reach it), `incomingShare.svelte.test.ts`
  (the fence), `useMessaging.mediaEnqueue.svelte.test.ts` (a sign-out mid-preparation stages
  nothing), `heldSends.test.ts`, and the `share_epoch` name pinned on both sides
  (`androidShareManifest.test.ts`).

- **The confused-deputy check is narrow, and that is accepted (Master review, 2026-10-21).** It
  refuses our own authorities and the grants Canari holds; a sender holding `READ_MEDIA_*` can
  still name a `content://media/...` URI the member never picked. The bytes only reach a composer
  the member sends by hand, in a conversation they chose, so the residual is low.

## Owed

**Where it stands (2026-11-18, the reading entry closed):** on the Mi 9T, every bullet of the
first two below was read between 2026-11-15 and 2026-11-18. The last were the sign-out
(`ShareTargets: clear: 5 target(s) removed`, `ConversationShortcuts: clear: 13 ... removed`, 0
shortcuts left) and a second account publishing only its own five targets
([S6](../device-verification.md)).
On the iPhone 12, S4 was read from Photos, Safari, Notes and Files, cold behind the PIN, and as a
share then a sign-out. S5's suggestion row and its pick were read ten of ten on `1.7.0-alpha.5`, and
so was a finger tap on the banner. Never read, and not part of the closed entry: the launcher's
long-press menu after a second account, the lock screen, Spotlight and the Siri widget, and a kill
right after a sign-out. Those bullets below stay as the description of what is unproven.

**Read on the Mi 9T on 2026-10-28**:
a text warm and cold behind the PIN, one and several pictures, a refused stream, an undrained share
kept across a kill, S3 and S6, and the S5 suggestions appearing in the sheet. Left on the Mi 9T:

- **S5**: picking a suggestion opens the picker with it preselected; the toggle off removes them; a
  sign-out removes them; a second account never sees the first's - nor its conversation shortcuts
  (a notification's conversation header, the launcher's long-press menu).
  `adb logcat -s ShareTargets GalleryPlugin IncomingShare` and the page's `[SHARE]` lines tell each step.
- **Share in**: a PDF from Files and a video, and a second share while the first waits (the first's
  copies go). A share already drained into the picker dies with its page on a kill (decided
  2026-11-11); only an UNDRAINED one is kept. `adb logcat -s IncomingShare` and the page's `[SHARE]`
  lines tell each step.
- **S4, on the iPhone - nothing on Windows compiles Swift, Objective-C or the iOS `cfg` of the
  Rust**, so CI's archive is the first compile and these are the first proof: Canari in the share
  sheet of Photos (one screenshot, several pictures, a video), Safari (a URL), Notes (text) and Files
  (a PDF); the banner when notifications are allowed, the card's "open Canari" line when they are
  not; a tap on the banner opening the picker, cold and warm, with the PIN gate up; a share while the
  app is on screen (the Darwin signal, no banner); a second share while the first waits; a share
  then a sign-out (nothing offered to the next account, the App Group's `shared_inbox` empty); and
  the logs - Console filtered on subsystem `fr.emse.canari`, category `share`, plus the app's
  `[SHARE]` lines, and the `[CanariShare]` NSLog lines of the launch import and sweep. Unproven until
  then: the cross-container rename staying one volume, `flock` between the two processes,
  `loadFileRepresentation` on Photos assets, the activation rule, and the expiring activity's
  cancel path (a long video shared, then the sheet left at once). The project itself is linted by
  Xcode at the start of every `ios.yml` run (`plutil -lint`, `xcodebuild -list`) and parsed whole by
  the vitest, after a pbxproj with two unclosed objects passed every Windows check.
- **S5 on the iPhone - first a CI compile** (`compile-ios-app` in `ci.yml` on the pull request, then
  `ios.yml`: the plugin's `ShareSuggestions.swift`, the extension's `import Intents`, the two Intents
  links), then:
  - after a few conversations, they appear in the share sheet's suggestion row of Photos and
    Safari. Apple ranks donations itself - whether a recency list with no message sent is ranked at
    all is THE question. **Read a "never appears" with this in mind: `publish()` deletes the whole
    donation group before every donation**, so each publish resets whatever frequency or recency
    signal Apple had accumulated for those conversations; an empty row may be that reset, not a
    refusal of recency lists;
  - **where else the names show** (`speakableGroupName` feeds Siri suggestions, not only the sheet):
    the lock screen (with Canari's "Show on Lock Screen" in Settings > Siri on and off), Spotlight
    (a search and the empty-search suggestions), and the Siri suggestions widget - each read, and
    each gone once the setting is turned off;
  - picking one opens Canari's picker with it preselected, cold and warm, with the PIN gate up;
  - a suggestion picked after a sign-out and a second account preselects nothing (the
    `[SHARE] ... ignored` line);
  - the toggle off and a sign-out remove them from the sheet;
  - **a kill right after a sign-out** (before the queued clear reaches Swift) leaves the previous
    account's names in the sheet and Siri's suggestions until the next sign-in's publish (or the
    next clear) replaces them - expected from the code, to be seen and timed;
  - the logs - `[ShareSuggestions]` and `[GalleryPlugin]` lines (`GalleryLog`, Console category
    `gallery`, each donate or delete error by its code), Console category `share` for the
    extension's `suggestion=true`, and the page's `[SHARE]` lines.

## A message shared out and back into Canari (2026-12-03)

**The path, and it is the intended one** (owner, 2026-12-03): the long-press "Partager" on an
attachment opens the SYSTEM sheet on its decrypted copy ([share-out](share-out.md)), and the member
picks Canari, or one of its conversation suggestions, in it. The file then comes back through the
share intake like any other app's share. "Transférer" stays the in-app forward (same blob, same key,
no plaintext on disk); "Partager" through Canari is NOT redirected to it.

**The defect, Android only** (production `1.8.5`, reproduced on the Mi 9T on `1.8.6-alpha.2`): every
such share ended in the red toast `share_items_lost`, "1 élément partagé n'a pas pu être repris".
The stream is `content://fr.emse.canari.fileprovider/share_out/<name>`, Canari's OWN FileProvider,
and the capture refused every own authority as a confused deputy:

```
I/IncomingShare: share received: action=android.intent.action.SEND type=audio/mp4 text=0 chars, 1 stream(s), suggestion=true
W/IncomingShare: stream 0 refused: authority 'fr.emse.canari.fileprovider' is this app's own
W/IncomingShare: a share kept nothing: 1 refusal(s) reported
```

Not a type refusal, not a timing race, not an expired copy: the refusal is the first check and
deterministic, for every kind of attachment. **iOS is not affected**: the extension reads the file
through `loadFileRepresentation`, which hands it a copy outside the App Group, and both an image and
a voice note (`audio/x-m4a`) were captured, imported and offered on the iPhone 12 the same day
(`share ready: 1 file(s) ... 0 refused`).

**The fix, at the refusal - bound to the ONE share Canari made.** A SHAPE is not a permission:
`MainActivity` is exported with SEND, so any app can hand Canari a `share_out` URI, and Canari, owning
the provider, needs no grant to read it - a first version that allowed the shape alone let an app
that never received the file stage a decrypted copy into a composer of its choosing
(`EXTRA_SHORTCUT_ID` picks the conversation), blocked in review on 2026-12-03. So:

1. **`share_staged` (gallery plugin) puts each share under a fresh token**:
   `share_out/<32 lowercase hex>/<name>`, 16 random bytes (`getrandom`), and records that token in
   `cache/share_out.token` (written to a `.tmp`, renamed into place) - the app cache ROOT, which no
   `file_paths.xml` entry exposes (pinned by `androidShareManifest.test.ts`).
2. **The capture takes back an own-authority URI only when** its authority is exactly
   `<package>.fileprovider`, its decoded path is exactly `share_out/<token>/<name>` with a
   well-formed token and one plain name (no `.`, `..`, separator, NUL or other control character -
   `ShareRules.sharedOutToken`, on `uri.encodedPath` through `ShareRules.pathSegmentsOf`, so the JVM
   suite tests what the device parses), AND that token equals the recorded one
   (`ShareRules.takesBack`). A match DELETES the record (`claimSharedOut`): a replay finds none. A
   mismatch leaves it, so a forged URI cannot revoke the member's own round trip either.
3. **The round trip deletes the shared-out copy at once**, kept or refused (`deleteSharedOut`),
   instead of at the next share, sign-out or launch.

`isOwnAuthority` now also case-folds, so an authority spelled in capitals is still refused as ours.
Every other own URI (the gallery staging under `tauri_cache`, the picker's `picked_inbox`) stays
refused.

**A cold start BY the share intent keeps the token** (review of #4413). When the OS killed Canari
while the receiving app held the URI, that app's share back recreates the process, and the gallery
plugin's setup (`sweep_staged`) runs on tao's `main` thread - spawned from `super.onCreate`
(`ndk_glue::onFirstActivityCreate`), unordered against the capture thread `onCreate` starts next -
so a launch sweep there could delete the token or the file before `claimSharedOut` reads them, and
the member would see "n'a pas pu être repris" again. On Android the plugin's launch sweep therefore
leaves `share_out/` alone (`SWEEP_SHARE_OUT_AT_LAUNCH`), and the activity empties it instead
(`IncomingShare.sweepSharedOutOnce` -> `ShareRules.emptySharedOut`) at the process's FIRST
`onResume`, and not at all when a capture began in that process (`SharedOutGate`). **Why the first
resume and not `onCreate`**: `MainActivity` is `singleTask`, so when the OS killed Canari while the
receiving app held the URI the task usually stays in recents, and the relaunch runs `onCreate` with a
saved state and the OLD intent - the share then arrives through `onNewIntent`. Android delivers
`onNewIntent` before `onResume`, so by the first resume both doors have told the gate
(`IncomingShare.capture` calls `captureBegan()` on the UI thread, before its copy thread). A process
that took in a share from another app leaves the copy to the next share, sign-out or launch.

**A sign-out cuts a take-back in flight, by design**: a cold start whose refresh answers 401 runs
`clearAuth` -> `discard_shared_out`, which revokes the token and deletes the copy; a capture that has
not claimed it yet is then refused. The session the copy was decrypted in has ended, and the copy
goes with it (charter principle 1). The copy is taken at once into `shared_inbox/`, so the next share out emptying
`share_out/` cannot race it.

**What the token does not cover, knowingly**: an app the member picked in the sheet INSTEAD of
Canari received the URI, so it holds the token, and could send it back to Canari while the token
lives (until the next share, sign-out or launch). It gains nothing it does not already have: the
member handed it the file, which it could share into Canari from its own provider like any app.

**Charter, principle 1**: no new plaintext is written, and the existing copy lives less. Android
deletes it when Canari takes it back; iOS deletes it when the sheet is CANCELLED
(`completionWithItemsHandler` with `completed == false` AND `activityType == nil`: since iOS 13 a cancelled share extension reports `completed == false` with its `activityType` while the sheet stays open, and the member may still pick another target). A completed share to another app keeps it -
that app reads it on its own schedule - until the next share, sign-out or launch; Android's
chooser reports no cancellation at all, so there the same three bound it. The intake's own copy is
deleted as the composer reads it, like every share.

Guards: `ShareRulesTest` (JVM: taken back under its token; a well-formed URI with a wrong or a
consumed token refused; other roots, `..`, encoded separators, NUL and control characters,
`share_out` spelled with a Cyrillic o, an uppercase or lookalike authority refused; one case through
`java.net.URI`'s raw path), the gallery plugin's `cargo test` (a token is 32 lowercase hex and
fresh, recorded beside the share, revoked with it) and `androidShareManifest.test.ts` (one root name
in the rule, `SHARE_OUT_DIR` and `file_paths.xml`; one token file name on both sides; no
FileProvider path exposes the cache root; the capture claims the token before reading; on Android
the launch sweep of `share_out/` is `onResume`'s, never `onCreate`'s, `onNewIntent`'s or the plugin
setup's, and the capture tells the gate before its thread starts), the plugin's
`the_android_launch_sweep_leaves_a_pending_share_out_to_the_intake`,
`ShareRulesTest.emptyingTheLastShareOutRemovesTheTokenItsTmpAndEveryShare` and `SharedOutGateTest`
(a fresh task and a task recreated from recents whose share arrives by `onNewIntent` both keep it). Owed: the reading on the Mi 9T
(backlog).

## One copy helper, one share-failure path (2026-10-30)

A tap on "Copier le lien" in the bookings space page, the message long-press sheet and the two invite panels gave NO confirmation (owner report, 2026-10-30): each call site wrote `navigator.clipboard.writeText` itself, and the ones that confirmed drew a private "Copie" state that stayed true when the write had been refused.

- **`utils/clipboard.ts` `copyText(text, { what })`** is the only clipboard write. `what` (`link | code | text | id`) picks the Paraglide confirmation toast; a refusal or a context without `navigator.clipboard` returns a typed `CopyResult` (`refused` / `unavailable`), is logged, and shows `clipboard_copy_failed`. `silent` skips only the success toast. One backend, no `execCommand` fallback: the web and the Tauri WebViews all expose `navigator.clipboard`, and no Tauri clipboard plugin is installed.
- `copyPublicShareLink(path)` (`utils/copyShareLink.ts`) is `copyText` over the public origin; `copyId` is `copyText` for an id.
- **`sharing/shareOut.ts` `runShareOut(what, open)`** runs any share-sheet call and owns the log and the `share_out_failed` toast (message bubble and post sheet shared two copies). It never falls back to a copy: the sheet's rows are only drawn where a sheet exists (`canShareOut`).
- The inline "Copie" states (forms list and page, calendar subscribe, backup code, group and community invite panels) were deleted: the toast is the single confirmation.
- The async invite panels copy after a network round trip, outside the tap's gesture: Safari may refuse, and the failure toast then points at the link field the panel keeps visible.
- **A text still being produced goes to `copyText` as a PROMISE, synchronously from the tap.** WebKit refuses a clipboard write after an awaited round trip, and both invite panels mint their link on the tap (a server call), so they cannot pre-hold it. A promise takes `navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })])`, which WebKit accepts inside the gesture while the promise resolves; a rejection of the promise is rethrown to the panel (its own error line), never reported as a copy failure. Superseded: the previous bullet's "Safari may refuse" caveat.

## Which Canari links preview as what they name (2026-11-13)

One resolver (`fetchCanariLinkPreview`, `canariLinkPreview.ts`) and one card (`LinkPreviewCard`, which
both a post body and a chat message render) read a Canari link from Canari's OWN APIs with the viewer's
session, never from the external unfurler. A form shared as `/f/<id>` (the guest address
`formSharePath` hands out for a public form) previewed as the generic "Lien / Ouvrir dans Canari"
card because only `/forms/<id>` was parsed; both now resolve (`guest-form` target).

| Link | Card |
| --- | --- |
| `/forms/<id>`, `/f/<id>` | title, banner (else the association's logo), association name and state (closed / opens on / full / open). Member read first, then the guest read (`getPublicForm`) when the session is refused |
| `/posts/<id>` | author, first line, first photo (decrypted by `PostMedia`, loaded on demand) |
| `/associations/<slug>`, `/lists/<slug>` | name, logo, one-line description (institutions are associations of type `institution`) |
| `/profile/<id>` | resolved display name and avatar (`avatarUrl`) |
| `/c/join/`, `/g/join/` | the invitation's name |

Left generic on purpose: events (no address of their own - `/events` redirects to the calendar) and
lives (opening one takes a seat, a preview must not). A 4xx is the server's ANSWER and the generic
card is cached; a transport failure shows the same card but is not remembered, so the next card asks
again. Both log at debug under `LINK_PREVIEW`. Tests: `canariLinkPreview.kinds.test.ts`.

**A thumbnail URL is absolute (2026-12-09).** A community invite's image was the relative
`/api/media/public/<id>`, which on `tauri://localhost` reaches no API (broken icon on iOS). Every
public media id now goes through `publicMediaSrc` (`apiUrl.ts`, built on `mediaUrl()`), shared with
`GroupAvatar` and the `/c/join` page. A card with no image, or whose image errors (logged under
`LINK_PREVIEW`), draws the shared avatar placeholder with the community's initials
(`CanariLinkPreview.placeholder`). Tests: `canariLinkPreview.communityInvite.test.ts`,
`CanariLinkPreviewMedia.svelte.test.ts`.

## A link shows its address, its card names the page (2026-12-13)

In message text `AppLink` shows `shortUrlForDisplay(href)` (scheme and `www.` dropped, punycode never decoded, full URL in `title` and `aria-label`); the in-app card title comes from the `ROUTE_LABELS` table in `publicAppUrl.ts`, and is "Lien" when the reader cannot see the target. [Decision](../decisions/2026-12-13/a-link-shows-where-it-goes.md).

## Every page has a card, every entity its own (2026-12-17)

Owner: a link to `/games/player/<id>` drew "Canari / Lien". Cause: only the entities of #4833 had a card and every route without a case fell to the generic label. Now:

- **Names.** `routeNameFor` (`utils/canariLinkRoutes.ts`) is the ONE answer for a page: the `ROUTE_LABELS` wording of 2026-12-13 first, then the tab titles of `resolveSeoForPath` (settings and profile sections included), then a small `SECTION_NAMES` table for the CanaQuiz game pages and the app shell. The icon is the SECTION's (`SECTION_ICONS`, drawn by `CanariLinkPreviewMedia` on the tile instead of the logo).
- **Neutral pages.** `/vss` (the reporting scheme) and `/live-reports` draw the brand name and NO glyph (`isNeutralRoute`, same rule as `seo/resolve.ts`, whose VSS tab says nothing of the page: someone else may be looking at the screen, and the card sits in a chat they can read). `canariLinkRoutes.coverage.test.ts` asserts `icon === null` and the brand title for every such path.
- **Entities** (read with the reader's own session, existing reads only, no public route): a minesweeper player (`fetchUserProfile`, the typed read: a 4xx answer, a deleted account or a nameless profile is the page card, with no avatar request; a transport failure is NOT cached and is retried at the next near-view), a replay and a rhythm profile (`fetchMinesweeperReplay` / `Profile`, a global admin's reads), an agenda event (`/calendar?event=<uuid>`, `GET /api/associations/calendar/events/:id`: title, date, association, none for a masked owner), a live (the open-lives list, which takes no seat, unlike opening a live), a booking space (`getSpace`; replay, profile and space ids are shape-checked as UUIDs before any request, like event ids), and the public sections of an association page. Communities and chat have no address that names a space or a channel (a name is sealed and the page takes no id), and a shop item has none: they keep their section card.
- **What the reader may not see is never named.** An entity the server refuses, hides or does not know draws the PAGE card (section name, icon, "unavailable"): the same card for a refused id and an unknown one (`canariLinkPreview.entities.test.ts`). "Lien" is left only for an address the app does not know.
- **Cost.** One read per distinct link: the per-href cache, plus an in-flight map so a card drawn twice at once joins the read, plus one shared open-lives read for several live links. A card still reads nothing until it is near the viewport (`nearViewport`), so a conversation the reader is not looking at sends nothing.
- **The gate.** `canariLinkRoutes.coverage.test.ts` walks the route tree (`import.meta.glob`) and fails for a page that is neither an entity card nor named with a section icon, unless listed in `GENERIC_ON_PURPOSE` with a reason (empty today). It failed on four pages the day it was written.
- **External preview.** The Open Graph head already takes its title from `resolveSeoForPath` and an anonymous visitor gets what `serverSeo` allows for that page; nothing here widens it.
