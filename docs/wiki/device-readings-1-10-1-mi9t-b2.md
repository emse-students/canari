# The Mi 9T readings before the 1.10.1 stable (2026-12-11)

Bucket D (Mi 9T) of [the readings campaign](readings-campaign-1-10-1.md), taken on the `1.10.1-alpha.4`
build on the bench Mi 9T against dev, with fictional test accounts and one dev web seat as the peer.
Aggregates only; no id or name is recorded. The notification shade of the phone shows personal
notifications: none of it is recorded.

| Entry | Verdict | Evidence |
| --- | --- | --- |
| System actor's picture (P2) | **(a) and (c) PASS, (b) OPEN** | (a) the in-app notification list draws the Canari mark (dark disc, yellow bird), never "CA", on admin-queue and old profile-correction rows. (c) dev `post_notifications` of type `profile_correction_%` with an empty actorId: **0**. (b) not taken: an admin-report push showed `largeIcon=false` (content-free by design); a form opening reminder or waitlist promotion from a no-logo association is needed, and `form_stale_open` has no push. |
| Shade reply to a deleted conversation | **PASS on the visible behaviour, closed** | Reply typed in the banner in airplane mode, the peer deleted the conversation, back online the conversation returned with the reply as a failed bubble ("Echec") and the footer "Cette conversation a ete supprimee." with a delete button; the delete removed it from the list. Not read: the logcat adoption line (the page console is not in logcat) and the negative (a conversation deleted before the build). The header shows the peer's name for a DM. The entry's `am force-stop` step cannot deliver a banner (FCM delivery is cancelled); `am kill` after one launch does. |
| "Mes notes", Mi 9T half | **PASS, iPhone half OPEN** | Seeded notepad moved: server logged the move and the column is NULL; "Mes notes" holds ONE message "Votre bloc-notes du profil, deplace dans vos notes"; requests `notepad-held`, `me/notes`, `me/notes/moved` all 200. Text note sent. Delete asks first (confirmation dialog, cancelled). Not taken: photo and voice notes, loss notice. A webview-cached stale answer hid the move until the HTTP cache was cleared (seeding artefact, not a product defect). |
| Reply photo and quote thumbnail | **OPEN** | Not taken in this sitting (camera photo, crash, relaunch, peer seat check).|

Closed: 1 entry deleted (`READING_CEILING` 110 to 109). Three entries narrowed to what is still owed.
