## Reading owed - Birthdays on profiles (#3180, first stable `v1.6.9`): "gone the next day" and the settings lock, owed on the phones (a reading moved to 1.7.1)

target: 1.10.1
reading-bucket: I
reading-also: E
reading-when: now
reading-fixtures: accounts beta, alpha (Mi), gamma (iPhone)
reading-procedure: Emulator half PASSED 2026-12-12 ([emulator page](../device-readings-1-10-1-emulator.md)): no ring and no birthday-today line for the staged 18 November row on the chat list, a conversation and the profile; alpha's settings lock readable and the staged rows retired. Left, iPhone only: the same "gone the next day" reading (stage a date the evening before and read the next Paris day) and the settings lock; PASS = no ring on beta's photo in the feed, chat list, a conversation and the profile, and no birthday-today line. Then gamma unfollows beta.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_Moved 2026-11-18 - owner, 2026-11-18: read after the `1.7.0` stable ([owner-decisions-of-2026-11-18.md](../decisions/owner-decisions-of-2026-11-18.md#the-morning)). The feature is `v1.6.9`'s; `git log v1.6.12..origin/main` on `apps/social-service/src/birthdays` and `frontend/src/lib/birthdays` changed a route-parameter declaration (#3564) and removed an unused constant, nothing of the ring or the day's computation. The staged check below can still be read on 2026-11-19, and its undo is owed either way._

**What is built:** birthdays on profiles (#3180, first stable `v1.6.9`; [birthdays](../birthdays.md))

**The reading that closes it:** on dev, a test account whose birthday is the day of the reading (the iPhone account's date set 2026-11-09 is held 30 days, so another account is simpler): the ring on both phones in the feed, the chat list, a conversation and the profile, on a photo and on initials, gone the next day; "C'est son anniversaire aujourd'hui" for a non-follower the visibility hides the date from, no date shown; the morning notice - one bell row and one push per follower allowed the date, Android and iOS (`social_birthday` texts in clear, the tap opening the profile), none again after a social-service restart; `Anniversaires` off - no push and no bell row (the notifier leaves a follower with the category off out of its recipients, `inAppCategoryOffSql`; "the bell row kept" was this entry's wording, never the code's); the settings locked with the day they reopen, the day after a save

**Triage 2026-11-14: both phones about 30 min today (the ring in the feed, list, conversation and profile; "C'est son anniversaire aujourd'hui"; the settings lock), and the morning notice on both phones tomorrow morning, about 15 min (set another account's date for tomorrow tonight, as on 2026-11-09). The production count is READ (2026-11-15, read-only): 49 rows, `school` 27, `followers` 20, `nobody` 2 - all three visibilities in use, nothing odd; it measures adoption, so no reading is owed on it.** The "gone the next day" half rides with the morning reading.

**iPhone 12 half, today's part READ 2026-11-15 (sitting 5, TestFlight `1.6.12-alpha.2`, dev).** The other account's birthday was set to today on dev with visibility `nobody` (a row written by hand and deleted at the end, so back to no row; no follow was changed), which bypasses the "counts from tomorrow" rule on purpose.
- **The ring.** A rainbow ring on the photo in the FEED post header, in the chat LIST tile (that account's tile had it, the neighbouring tile did not), on the PROFILE photo, and on the avatar beside a message IN the conversation. The conversation HEADER pill drew its avatar with a presence dot and no ring I could make out at that size; not counted as a defect, a human eye can confirm it.
- **The line.** The profile read "C'est son anniversaire aujourd'hui" with the party emoji and NO date, the visibility being `nobody` (`[BIRTHDAY] read ... date=false today=true`).
- **The settings lock.** The phone account's own Profile > Anniversaire (set 2026-11-09) showed Jour and Mois greyed, "Vous pourrez changer la date a partir du 9 decembre 2026", Enregistrer disabled, "Retirer mon anniversaire" available. READ.
- **Not read on the iPhone: the morning notice** (its own sitting, tomorrow morning). The ring on initials is DELETED, see the line of 2026-11-15 below.
- **A one-off:** the first open of that profile from a feed header showed "Impossible de charger ce profil" for about twenty seconds with no server error logged in that window; the second open loaded at once. Not repeated, not a verdict; if it recurs it is a defect of the profile load, not of birthdays.

**Production, read-only, 2026-11-15 - the morning notice's claim PASSES** ([readings](../device-verification.md#the-production-read-only-readings-of-2026-11-15)): the one celebrant in the window read was claimed at the first morning tick, one bell row per accepted follower, and the social-service restart of the `v1.6.12` deploy two hours later wrote no second row (`lastAnnouncedOn` unchanged). The push of that notice is not readable (the replaced container's log is gone). **Left: the phone halves - the morning notice's push and tap on both phones, `Anniversaires` off.**
**2026-11-15, owner decision, "Supprimer la lecture": the ring on initials is DELETED.** No bench account is without a photo (all four render an avatar image), so no author can draw initials in place of a face, and stripping a photo would write to an account the other sittings read. It is not a reading taken and no unit test stands in for it. What stays owed: the morning notice on both phones (tomorrow morning) and the "gone the next day" half that rides with it.

**Mi 9T, 2026-11-16 (`1.7.0-alpha.2`, dev): the ring READ in part, the morning notice STAGED for 08:13 Paris.** `beta` was given today's birthday (visibility `followers`; `dateSetAt` set two days back, because a date counts from the next Paris day): after a reload the Mi shows the gradient ring on `beta`'s photo in the conversation list and on the profile, with the date line and "C'est son anniversaire aujourd'hui" for `alpha`, who follows `beta`. **The morning notice runs at minute 13 of every hour and does nothing before 08:00 Paris**, so it can be read from **08:13 Paris** on: `beta`'s row (`profile_birthdays`, `lastAnnouncedOn` null, `alpha` following) is LEFT STAGED for it, and the sitting at 08:15 Paris reads the shade row, the bell row, then `Anniversaires` off (no push, the bell row kept). Delete the row afterwards (`WRITTEN-IDS.txt`). **The non-follower case READ:** with the follow removed (restored after) the profile draws the ring and "C'est son anniversaire aujourd'hui" with no date line. Not read on the Mi: the ring on initials and in the feed, the settings lock, "gone the next day".

**Mi 9T, 2026-11-16, the morning notice READ, PASS** ([readings](../device-verification.md#the-mi-9t-readings-of-2026-11-16-second-sitting-170-alpha2)). At 07:16Z (08:16 Paris) with the app backgrounded, one notification on channel `canari_social`: "C'est l'anniversaire de Canari Test Beta" / "Souhaitez-lui un bon anniversaire"; `lastAnnouncedOn` carries the day. `beta`'s fixture row was deleted afterwards. Left: the iPhone's morning notice.

**Mi 9T, 2026-11-17 (`1.7.0-alpha.7`): not taken.** The morning tick (minute 13 of the hour, from 08:00 Paris) had already run when the sitting started its readings, and a birthday cannot be set to "today" through the product (a date counts from the next Paris day), so no celebrant was staged. The Mi's morning notice was read PASS on 2026-11-16 (above). **Left:** `Anniversaires` off (no push, the bell row kept), "gone the next day", the settings lock on the Mi, and the iPhone's morning notice. To stage the next morning: set `beta`'s birthday to tomorrow through its profile this evening.

**Web rig, 2026-11-17: the 2026-11-18 morning tick is STAGED on `beta`.** Through `beta`'s own Profile > Anniversaire (W2) the date was saved as 18 November, visibility "Mes abonnes" (`followers`), `dateSetAt` 2026-11-17 07:45 UTC, so it counts from the next Paris day; `alpha` follows `beta`, so the 08:13 Paris tick of 2026-11-18 should write one bell row and one push for `alpha` and set `lastAnnouncedOn`. **Read it from 08:13 Paris**; then `Anniversaires` off, then delete the row (`Retirer mon anniversaire` through the product).

**iPhone 12, 2026-11-17 (`1.7.0-alpha.7`, [readings](../device-verification.md#ninth-sitting-continued-the-alpha7-code-the-institution-form-the-live-bars-trends-rotation-frame-timing)): the morning notice read in part.** A dev row for `delta` (today, `followers`) was announced to two followers at the 10:13 Paris tick (`told=2`); `gamma`'s bell row reads "Canari Test Delta fete son anniversaire aujourd'hui. Souhaitez-le-lui !" and its tap opens the profile with "C'est son anniversaire aujourd'hui". **The push did not ring: `push withheld by the bell from 1 of 2`, because `gamma` has reduced `delta`'s notifications to "Lives seulement".** Left on the iPhone: the push text (set "Tout recevoir" for `delta` in `gamma`'s settings first, then an hourly tick at minute 13), `Anniversaires` off, "gone the next day". The row was deleted.

**Both phones, 2026-11-17 (`1.7.0-alpha.8`, [readings](../device-verification.md#the-phone-readings-of-2026-11-17-170-alpha8-both-phones-one-sitting)): the push text `PASS`.** With `gamma` set to "Tout recevoir" for `delta` and a dev row for `delta` (today, `followers`), the 15:13 Paris tick logged `announced to 2 follower(s)`, `told=2 failed=0`; the iPhone (`gamma`) showed "C'est l'anniversaire de Canari Test Delta" / "Souhaitez-lui un bon anniversaire" with the avatar, and the Mi 9T (`alpha`) the same on `canari_social`; the Mi's tap opened the notifications list (the push's target is `notifications` by design), its top row "Canari Test Delta fête son anniversaire aujourd'hui. Souhaitez-le-lui !" with the ring. The row was deleted. **Left:** `Anniversaires` off, "gone the next day", and the 2026-11-18 morning tick staged on `beta`.

**Both phones, 2026-11-18 (`1.7.0-alpha.12`, sitting S6, [readings](../device-verification.md#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)): the morning tick with `Anniversaires` off `PASS`; the iPhone's morning notice `PASS`.** The staged row of `beta` (18 November, `followers`, set 2026-11-17) and its two accepted followers: `alpha` with `Anniversaires` off (`disabledCategories` `["birthdays"]`), `gamma` with it on. At 07:13:00Z the notifier logged `[BIRTHDAY_NOTICE] 2026-11-18 celebrant=<beta> announced to 1 follower(s)` and `due=1 claimed=1 told=1 failed=0`; `lastAnnouncedOn` became 2026-11-18; ONE bell row was written, for `gamma`, none for `alpha`. The iPhone (backgrounded) showed "C'est l'anniversaire de Canari Test Beta" / "Souhaitez-lui un bon anniversaire" with the avatar in Notification Centre ("now"), the extension logging both strings at 08:13:00 Paris; the Mi 9T (backgrounded) received nothing from Canari after 06:49Z (its shade held an earlier live push and an older notice only). `alpha`'s `Anniversaires` was switched back on through /settings/notifications afterwards.

**The settings lock on the Mi: STAGED for 2026-11-19, not read.** `alpha` saved 1 January (`followers`) through the Mi's Profile > Anniversaire at 07:15Z; the form stayed editable, by design (a same-day correction is accepted, [birthdays](../birthdays.md)), so the lock shows from the next Paris day.

**What tomorrow's reader (2026-11-19, either phone, any hour) must check, then undo:**
1. **Gone the next day:** `beta`'s row is LEFT in place (18 November). After Paris midnight, on the Mi as `alpha` and the iPhone as `gamma` (both follow `beta`): no ring on `beta`'s photo in the feed post header, the chat list tile, a conversation's message avatar and the profile, and no "C'est son anniversaire aujourd'hui" on the profile; the social-service log for the reader reads `today for ...: 0 celebrant(s) on 2026-11-19` (or no `beta` in it).
2. **The Mi's settings lock:** `alpha`'s Profile > Anniversaire shows Jour and Mois greyed, "Vous pourrez changer la date à partir du 18 décembre 2026" (`dateSetAt` 2026-11-18 + 30 days; the exact day is the server's `changeOpensOn`), Enregistrer disabled, "Retirer mon anniversaire" available.
3. **Undo:** "Retirer mon anniversaire" for `alpha` (the Mi) and for `beta` (W2); `gamma` unfollows `beta` (its follow was pending before 2026-11-18, accepted in S6). All three are in `WRITTEN-IDS.txt`.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev, stage a bench account (for example `beta`) with a birthday set through its profile the evening before (visibility `followers`, followed by the Mi's and the iPhone's accounts); the Mi's account saves its own date the same evening.
2. The next Paris day, on the Mi 9T and the iPhone 12. PASS: no ring on the celebrant's photo in the feed, the chat list, a conversation and the profile, and no 'C'est son anniversaire aujourd'hui' on the profile.
3. On the Mi, open the Mi's account Profile > Anniversaire. PASS: Jour and Mois greyed with 'Vous pourrez changer la date a partir du <day>' (the server's `changeOpensOn`), Enregistrer disabled, 'Retirer mon anniversaire' available.
4. Undo: 'Retirer mon anniversaire' for each staged account and unfollow as needed.
