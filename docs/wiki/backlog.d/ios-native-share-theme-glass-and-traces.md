## P2 - iOS native: share sheet and suggestions, system theme, glass pill, factory wipe and traces

target: 1.10.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - the iOS share sheet still offers the previous account's sender as a person after a sign-out (2026-11-24)


**How to verify the fix:** Signed in as gamma, delta (and beta) DM gamma while the app is killed ("donation ledger: owner recorded"); sign gamma out; Photos > Share at once and 2 min later; sign in as alpha and have delta DM alpha once. PASS = syslog (CanariNSE) "the donations of an account no longer signed in are erased" and within a minute no person suggestion from gamma's senders. If the line is present and senders stay, the cause is the system cache: keep the entry open with that evidence. Re-admit the device afterwards.

_2026-12-12: a DEFECT, not a reading: its reading FAILED on 2026-12-11 (still open), so the owner's rule (a) of 2026-12-12 does not close it; moved to `1.10.2` as a P2 to fix (lead)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-26: moved to 1.8.3 when 1.8.2 shipped, after the reading below._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

**Seen on the iPhone 12, `1.8.0-alpha.6`** ([sitting](../device-verification.md#the-readings-of-2026-11-24-180-alpha6-iphone-12-the-dm-thread-again-the-composer-the-ios-27-sdk-build-the-broadcasters-column-the-voice-note-the-sign-out-row)), reading row 6 of iPhone message banners as communication notifications. Not fixed here.

**What was seen.** `gamma` had received DMs from `delta` all day, so the notification extension had donated `delta` as a sender. `gamma` signed out from the dashboard: the app logged the sign-out (`logout 200`, `[SHARE] fenced at epoch 2 (signed out)`, `[Push] sign-out ended this device's push registration (ios)`, `signout: MiConnect end-session browser ended (cancelled)`). From Photos, Share on a photo: the share sheet still showed a person suggestion "Canari Test Delta" with the Canari badge, **90 s after the sign-out and again about 3 min after it**. The rule of this feature (the donations "leave with the account", [mobile](../frontend/mobile.md#communication-notifications-owner-2026-11-21)) says the next account's share sheet offers none of the previous account's senders.

**What is NOT known.** Whether `eraseAccountShortcuts` ran at all: its success line, `conversation shortcuts erased, 0 counted`, is `Log.d` in `shareTargetsNative.ts` and the exported in-app log records no DEBUG line, so a silent success and a silent skip look the same (the same lesson as #4023's fall line, which had to move to INFO). The syslog window around 09:21:56 carries no donation-delete line of the app either.

**Hypotheses, in order.** (1) The erase never ran or ran for an empty group: the ticket/owed-mark logic skipped it for this sign-out. (2) It ran, but the donations that feed the share sheet's people row are not in the group it deletes (the extension donates with one group identifier, the share suggestions with another), or the system's suggestion cache outlives the deletion for minutes. The first step is a line at INFO in the erase (`erased n group(s)` / `skipped: <reason>`), then the same gesture again.

**To close it.** Sign `gamma` out after a day of DMs: the share sheet offers no person from the previous account within a few seconds, and the log carries the erase at INFO.

**Fix (2026-11-24, native verified by compiling only).** The chain was sound: sign-out -> `eraseAccountShortcuts` -> `clear_conversation_shortcuts` -> `ShareSuggestions.clearMessageNotifications`, which awaits `INInteraction.delete(with:)` on the extension's group from the app process (a group delete reaches donations made by the extension: same app). Its success line was `Log.d`, hence invisible, so hypothesis (1) could not be told from (2). Two changes: (a) `clearMessageNotifications` now also awaits `INInteraction.deleteAll` after the group delete, and fails (so the erase stays owed on disk and is retried) if either fails; `deleteAll` is used ONLY here, never by the suggestions' publish or clear, which keep deleting their own group; (b) the web side says `conversation shortcuts erased` / `no ... erase owed` / `cleared n` at INFO (`shareTargetsNative.ts`). The erase is still not awaited by `clearAuth`: it waits on the push registration's network end and is owed on disk, so blocking the sign-out on it would trade a clock for a hang.

**Reading owed (iPhone 12).** After a day of DMs, sign `gamma` out: the share sheet offers no person from the previous account within seconds, and the exported log carries `conversation shortcuts erased, 0 counted (signed out)` (or the `already settled - skipped` line, which then points at hypothesis (1)). If the sender persists with that line present, the system's suggestion cache outlives `deleteAll` and the entry stays open with that evidence.

**2026-11-26, `1.8.2` (iPhone 12): FAIL with the erase proven, hypothesis (1) refuted**
([sitting](../device-verification.md#the-iphone-12-readings-of-2026-11-26-evening-182-build-100800209-five-iphone-entries-and-a-read-withheld-until-the-first-touch)). Signed out from the dashboard: `[ShareTargets] cleared 5
(signed out)` and `conversation shortcuts erased, 0 counted (signed out)` at INFO, the native
`clearMessageNotifications: the donation group and every other donation are deleted`. A fresh share
sheet 2 and 3.5 min later no longer offered the app's five suggestions, but still offered `delta` and
`beta`, Canari-badged and faceless. Both deletes answered success from the APP process.

**What is left to tell apart, and the test that does it.** (2a) The leftovers are the notification
extension's donations, and `INInteraction.delete(with:)` / `deleteAll` reach only what the CALLING
bundle donated: the extension is another bundle, so nothing the app runs can remove them. (2b) They
are the system's suggestion cache, which outlives any delete. The discriminator needs a build: have
the extension delete its own group (`messageNotificationsGroup`) when it starts with no account
context (`push_context.json` stripped at sign-out), sign out, send one push to the device while it is
still registered (or sign in as another account and receive one), then read a fresh share sheet. If
the two senders go, (2a) holds and the extension must be the one to erase; if they stay, (2b) holds
and the entry needs another answer (for example donating the sender with no suggestion at all). No
fix is guessed before that reading.

**Built (2026-11-27, `fix/share-sheet-sign-out`, Swift verified by compiling only): the extension
erases its own.** Hypothesis (2a) is taken as the working one, since nothing the app runs could tell
it from (2b) anyway. The notification extension keeps a ledger (`message_donations_owner`, the
account whose senders its group holds, written before every donation). At the start of EVERY run,
it deletes its own group when that owner is no longer the account `push_context.json` names. An
install from `1.8.2` or older has no ledger, so it erases once and writes the era marker
([mobile](../frontend/mobile.md#communication-notifications-owner-2026-11-21)). The share extension
uses a picked suggestion only while an account is signed in, and a leftover sender preselects
nothing in the page (`suggestionIfHeld`, [sharing](../frontend/sharing.md#share-suggestions-ios---lot-s5)).
The build IS the discriminator named above.

**Reading owed (iPhone 12, the first alpha that carries it).**
1. Install over `1.8.2`. On the first push, the syslog carries
   `[CanariNSE] the donations made before the ledger are erased, once`, and a fresh share sheet no
   longer offers `delta` or `beta`.
2. After a day of DMs to `gamma`, sign `gamma` out. Then let one push reach the device: a DM to
   `gamma` sent while the server still holds the registration, or sign in as another account and
   receive one. The syslog carries `[CanariNSE] the donations of an account no longer signed in
   are erased`, and a fresh share sheet then offers no sender of `gamma`'s.
3. Before that push, picking a leftover sender preselects nothing in the page. With nobody signed
   in, the extension logs `[CanariShare] a suggestion was not used: no account is signed in`.

**If the erase line is there and the senders stay**, (2b) holds - the system's suggestion cache
outlives the delete - and the entry stays open with that evidence. If no push can reach a
signed-out device, the senders stay until the next account's first push: record how long that
window is in practice.

**2026-11-30: nothing is built before this reading, and the steps are restated for the phone as it
is.** The build above (#4185) shipped in `1.8.3`; it IS the discriminator between (2a) and (2b), so a
further change now would be the guess this entry refuses. Two facts change the gesture: the bench
iPhone is already past `1.8.2`, so step 1's once-only erase has run or not at its first push since the
update; and a sign-out ends this device's push registration (the 2026-11-24 sitting: no banner, no
`CanariNSE` line after it), so step 2's "a DM while the server still holds the registration" cannot
be made - only the next account's first push runs the extension.

**The reading, on `1.8.4-alpha.6` or later (iPhone 12).**
1. Signed in as `gamma`, have `delta` and `beta` each send `gamma` one DM from the web, so the
   extension donates both as senders. Photos > a picture > Share: the person row may offer them.
2. Sign `gamma` out from the dashboard. A fresh share sheet (Photos > Share), at once and 2 min later:
   note whether `delta`/`beta` are still offered (expected yes: no extension has run since).
3. Pick a leftover `delta` suggestion with Canari's badge: the extension logs `[CanariShare] a
   suggestion was not used: no account is signed in`, and the page that opens preselects nothing.
4. Sign `alpha` in on the iPhone (local MiConnect login) and have `delta` send `alpha` one DM. The
   syslog (`python -m pymobiledevice3 syslog live`, filter `CanariNSE`) carries
   `[CanariNSE] the donations of an account no longer signed in are erased`.
5. A fresh share sheet within a minute: no person from `gamma`'s senders that `alpha` has not
   received from - `beta` gone; `delta` may come back, donated anew for `alpha`.

PASS closes the entry, with the window of step 2 recorded as "until the next account's first push".
If the erase line is in step 4 and `beta` stays, (2b) holds: the entry stays open with that evidence.


**2026-11-30 night, `1.8.4-alpha.8` (iPhone 12): BLOCKED by the same bench state ([sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)).** Step 1 needs a push to the device and step 2 a sign-out after a day of DMs; the bench account holds 15 devices and receives no push, and a sign-out could not be re-admitted. Unblock the account first (see the quick-reply entry).

**2026-12-01, `1.8.4-alpha.8` (iPhone 12): PARTIAL ([sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)).** After the re-admission a first push logged `[CanariNSE] the donations of an account no longer signed in are erased` (not the once-only `before the ledger` line) and the extension was then killed by jetsam at 65 MB (see the quick-reply entry). The sign-out and the share extension's `no account is signed in` line were not taken: the push path dies before the extension finishes and a sign-out would re-open the re-admission cycle.

**2026-12-01, `1.8.4-alpha.9` (iPhone 12): PARTIAL, the extension now finishes ([sitting](../device-verification.md#the-readings-of-2026-12-01-184-alpha9-build-100800409-the-extension-memory-the-quick-reply-the-notes-avatar-the-offline-writes-and-drafts)).** With #4337, a push to the killed app decrypts at a 40 MB peak, and the extension logs `donation ledger: owner recorded` and `communication style applied`. A Photos share sheet offered Canari-badged suggestions (test conversations and the notes conversation), but not yet the sender donated about 6 minutes earlier. Steps 2 to 5 (the sign-out, then another account) were not taken: they would discard the bench account's 31 MB MLS state and its device slot. They are best taken on a fresh test install, or at a sitting that re-admits the device afterwards.

**Deferred past the `1.8.4` stable (2026-12-01):** steps 2 to 5 need a sign-out of the bench iPhone, which would discard its 31 MB MLS state and device slot. This is not a regression, so it does not block the stable. A reading always sits in the earliest planned version (`plan.mjs` refuses any other), so its `target:` stays `1.8.4` until that version ships. It then moves to `1.8.5` with the tier list.

**2026-12-07, the reading that closes it (lead):** #4185 shipped in 1.8.3, and the alpha.9 reading of 2026-12-01 was PARTIAL (steps 2-5 deferred). On the bench iPhone 12, sign `gamma` out after DMs and let another account receive one push: the syslog shows `[CanariNSE] the donations of an account no longer signed in are erased` and the share sheet shows no leftover sender. Re-admit the iPhone afterwards (a sign-out discards its MLS state).

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. iPhone 12 on the current TestFlight build, signed in as account gamma; delta sends gamma a DM while the app is killed (syslog on `CanariNSE` shows `donation ledger: owner recorded`).
2. Sign gamma out from the dashboard, sign in as alpha, send alpha one DM so a push runs the extension.
3. PASS: syslog shows `[CanariNSE] the donations of an account no longer signed in are erased`, and within a minute Photos > Share offers no person suggestion for gamma's senders.
4. Re-admit the device afterwards (a sign-out discards its MLS state). Costliest reading of the list: take it last.

_2026-12-11: read again on the iPhone 12 (1.10.1-alpha.3, dev, [readings](../device-readings-1-10-1-iphone-b2.md)): STILL FAILS, same shape as before. A DM was delivered while the app was killed (`donation ledger` and `communication style applied`), the account was signed out offline, the network came back and a delivered push made the extension log `the donations of an account no longer signed in are erased`; the Safari share sheet at about 30 s and at 2 min STILL offered the previous account's contact. Caveat: the sender of the pre-sign-out DM was never itself offered before the sign-out, so the offered contact may come from an earlier donation; pin it with a sender never seen before in the next reading._

### P3 - the iOS tab bar is built with four tabs then five on every cold start: the server's mail mode is not known until /api/version answers


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Read on the iPhone 12, `1.9.0-alpha.2`: `TabBarOverlay apply tabs=4`, then `apply tabs=5` 157-320 ms
later, on every cold launch. `serverMailMode()` (`stores/appVersionCheck.svelte.ts`) reads `off` until
the live answer, so `mailTabVisible()` is false at the first configuration. The rebuild is correct
since 2026-12-06 ([mobile](../frontend/mobile.md#the-native-ios-tab-bar)); only its visibility is left.

**Why it is not in the fix that made the rebuild correct.** The cached server answer lives in
`sessionStorage` (`canari:last_server_version_info`), which a cold launch does not keep; the only
`localStorage` fact is the call-answer HINT, read by one consumer. Seeding `serverMailMode()` itself
from a persisted value would move the whole mail lifecycle before the live answer - the client built
and the mailbox opened from a remembered password (`watchMailTab`), the mail route, and
`serverMailModeKnown()`, which the iOS background-refresh decision waits on. And the tab also waits on
the account's eligibility (`MailClient.readEligibility`), asynchronous on its own.

**The shape to weigh.** A `localStorage` fact written by every LIVE answer (like
`adoptLiveCallAnswerUnlockMode`), read only by the navigation bars' first `places`, with the
eligibility the device last read for that account; the live answer then corrects a stale value
through the existing rebuild path (`configuredIds` against `places`). **A persisted hint the live
answer corrects is an ACCUSATION, never the normal path**: it is logged at a level that accuses (the
persisted fact was wrong, with both values), and its rate is measured against the cold starts before
the hint is believed - a hint corrected on most launches is a defect of the hint, not a working one. Closed by the same reading as
the places-once fix (read PASS 2026-12-06), plus no `apply tabs=4` while the
persisted mode is `on`.

**Built 2026-12-06 with the offline cold start fix** ([mail-client](../mail-client.md#the-tab-offline-2026-12-06)): the `localStorage` hint (`canari.mail.mode.hint`) is written by every live answer and read by `mailTabMode()`, the display switch the bars go by; the strict `serverMailMode()` is untouched. What stays owed is the reading: no `apply tabs=4` on an iPhone cold start while the persisted mode is `on`, and the rate of `the persisted mail mode was wrong` lines against cold starts.

### P3 - the iOS share suggestions carry no photo (2026-11-20)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The Android shortcuts now carry each conversation's picture ([sharing](../frontend/sharing.md)). The
iOS donation (`ShareSuggestions.swift`, one `INSendMessageIntent` per conversation with a
`speakableGroupName`) carries no `INImage`, so Siri's and the share sheet's suggestions show a
generic glyph where Messenger shows a face. Not trivial: an image per donation
(`INInteraction` / `setImage(_:forParameterNamed:)`) from a cached file the plugin can read, the
same two sources (peer photo, group or community media) and the same initials disc as
`canari_push.mm`'s `CanariInitialsImagePath`. Measure on the iPhone 12 first that the sheet shows
the image for a group-name intent at all.

**2026-11-23, `1.8.0-alpha.3` ([iPhone 12 sitting](../device-verification.md#the-readings-of-2026-11-23-180-alpha3-iphone-12-the-resume-from-settings-the-pushes-name-and-logo-the-banners-the-share-logos-the-ios-27-launch)): the measure is taken.** In the share sheet of Photos the Canari suggestions (a DM, a group, a salon channel, a community channel) are EMPTY grey circles with the Canari badge: no photo for the person who has one, no glyph, as the entry says. The donation is published at every launch (`[ShareSuggestions] publish: 5 of 5 donated`), so what is missing is the `INImage`, nothing else.

### P3 - iOS: the system theme does not follow a live switch of the phone's theme (2026-10-19)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Re-read 2026-11-11: unchanged** (no trait observer in the iOS sources).
The window override pins `prefers-color-scheme` to the page's own command, so in the `system` preference the iOS app reads the phone at start only (true since 2026-09-30; made explicit by the camera fix). Following it live needs native to post the screen's trait style to the page. [android-ios-parity](../frontend/android-ios-parity.md#the-system-theme-on-ios-is-read-at-start-only)

### P3 - an iOS trace item from the `1.7.3-alpha.7` iPhone reading: three "Raised" lines for two sends


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

- Three "Raised" log lines for two sends: find which line is the duplicate and whether a banner was posted twice. Needs the iPhone log of that reading (not in the repo); the web/iOS path logs `[NOTIF] Raised for <conv>.` once per constructed notification, so a third line is a third notification (a reaction or mention) or a double raise. Take a fresh iPhone log of two sends before reading code.

_2026-12-13: the second item (the generic banner for a first-seen group while suspended) is closed as decided: [mobile](../frontend/mobile.md#background-mls-decrypt-ladder)._

### P3 - the iOS factory wipe leaves the App Group copies other than the names, the share and the seeds (2026-10-19)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

**Re-read 2026-11-11: still true, and the list is longer.** On iOS, `wipe_native_app_data`
(`storage.rs`) removes three things from the App Group (`wipe_app_group`): the names copy, the Share
Extension's files and, since 2026-11-17, the seed mirror (`graine_seeds.json`, the iPhone's only copy
since [channel-encryption section 27](../protocols/channel-encryption.md#27-the-iphone-held-two-seed-mirrors-and-the-one-without-the-extensions-seeds-won---fixed-2026-11-17)). Its own doc comment says the other copies are not its
job. It does not remove these, which the container can hold:
- the account files the deletion sweeps there (`push::extension_account_files`): `push_context.json`
  with its bearer, `fcm_message_cache.ndjson`, the outbox and watermark files;
- the device-notice ledger (`device_notices/`).

**Not fixed in the triage, on purpose.** A list of those names would break the durable rule: a total
wipe's allowlist names what SURVIVES, and its default is delete
([durable-rules](../durable-rules.md)). What else lives in the container (shared preferences, caches,
the extensions' own files) has never been read.

**Owed:** list the container on the iPhone 12 (`bench_native_store list`). Then name what must
survive, and make the wipe delete the rest, with a test against a real directory like
`wipe_app_data`'s.

### P3 - The native glass pill draws an unnamed group's faces, not its first face only


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

From the review of #4655. `avatarBitmap.ts` (~104-130, `renderedAvatarPng`) rasterises only the FIRST face of an unnamed group, so the native glass pill disagrees with the header. Paint the `[data-unnamed-group-face]` stack with the surface ring, with a test, and update the decision [unnamed-group-is-drawn-by-its-members-everywhere](../decisions/2026-12-09/unnamed-group-is-drawn-by-its-members-everywhere.md) to say the native pill shows it from `1.10.1`. A phone reading is owed (the iPhone).

### P3 - Two names still end with an ellipsis after the fade sweep: the iOS native header title


Seen on the `1.10.1-alpha.3` readings (2026-12-11, [device-verification](../device-verification.md)). The
owner's rule is that a name is never cut with an ellipsis (`.text-fade`, #4736).
One place still ends one (the revealed author line was the other, now closed):

- _The post's revealed author line is closed: it fades (`text-fade`) at the head of the 1.10.2 branch; its computed `text-overflow` is `clip`._
- **The iOS native glass header title.** On the iPhone 12 (`101000103`) the conversation header pill
  reads `Bench-names-...` for the group `Bench-names-D2`: the title is drawn by the native piece, whose
  comment in `nativeGlassPiece.svelte.ts` says it is "truncated like the web's `truncate`". The web
  header title on the Mi 9T already fades (`text-fade`, computed `text-overflow: clip`), so the two
  platforms disagree on the same screen.

The reading that closes it: a long group name in the header on the iPhone fades or is shown whole. The native side needs a
fade (a gradient mask on the label) or a different rule agreed with the owner, since a native label
cannot take the CSS class.
