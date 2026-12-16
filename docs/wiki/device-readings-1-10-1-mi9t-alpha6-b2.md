# Device readings of 1.10.1 - the Mi 9T, alpha.6, second sitting (2026-12-12)

The Mi 9T (release build of `1.10.1-alpha.6`, dev estate) read with adb, the accessibility tree and
screenshots; the second party (author, reporter, moderator) was a web seat of the bench. Aggregates
only: no id, name or host. Part of [the readings campaign](readings-campaign-1-10-1.md); first
sitting: [alpha.6](device-readings-1-10-1-mi9t-alpha6.md). Every fixture was written to the
private ledger first, undone and read back.

| Entry | Verdict | Evidence |
| --- | --- | --- |
| A person whose bio was erased reads the notice, on a phone | **PASS, entry closed** | A platform admin erased the account's bio with a reason (204, `bio_erasures` row with `actorRole` platform-admin and `toldAt` set). On the phone the bell shows "Votre bio a été effacée par l'administration de Canari ... Motif : ..." with no person or avatar named; the row does not navigate; `dumpsys notification` holds no push carrying it; the profile reads "Aucune bio pour le moment." The bio was restored and read back empty. |
| A moderator erases a bio (phone view, item 6) | **PASS** (entry narrowed to item 5) | Same sitting as above. Item 5 (account erasure of an actor and target pair) is not taken: account sign-in is production MiConnect only, so two erasable accounts need an identity-provider write that needs the owner's yes. |
| A hidden comment: hide and restore on the phone (items 1 and 3) | **PASS** (entry narrowed) | The post author hid a comment from the row menu ("Masquer ce commentaire"): the author sees the whole text, the line "Masqué pour les lecteurs (par l'auteur du post)" and the control "Afficher à nouveau ce commentaire"; the server flag read `hidden` while hidden; the restore removed the line and the flag. Post deleted, read back. Left: the fifth-report auto-hide restored by a non-author moderator (five reporters cannot be produced, the harness SQL is read-only) and the iPhone repeat. |
| An association repost tells the readers never told | **PASS, entry closed** | A campus-restricted association posted; the announce sweep told 9 readers, the author-bench account was not among them. A member who can read the original republished it from another association: `newlyReached` 20, the phone got a push "... a relayé une publication" and one bell row "... a relayé : ..."; the 9 already-told readers got no repost row; a second republication by a third association reached 0 and added no row. Fixtures undone and read back 0. |
| Media that failed offline redraw by themselves | **PASS for the feed** (entry narrowed) | Airplane mode on, app force-stopped and cold-launched: the feed says "Fil enregistré sur l'appareil" and a never-loaded picture shows "Connexion impossible : le média n'a pas pu être téléchargé." with "Réessayer". Airplane mode off, nothing touched: the picture drew about 4 seconds later. A picture already seen before (the fixture posts) is served from the cache and never failed, so the shared-media panel, the reel and the comment thread were not exercised; the release build writes no console line to logcat, so the single `link back` line could not be read. |
| The picked file's copy and the too-large message | **PASS for item 3** (entry narrowed) | A 285 MB video picked from Downloads in a conversation: staged, "Préparation de la vidéo..." shown, sent as a 22 MB video, then the message and the file deleted. A 42 MB PDF staged without error but its progress line was not caught in six samples (the copy ends within a second). |

## Not taken, and why

- **Audiences, campus prompt and check 2.** No bench account lacks a campus and the harness SQL is
  read-only, so removing one would be a write by no product path, on an account other sessions use.
  Check 2 needs an account only the production identity provider can sign in; none is claimed in the rig.
- **Bio item 5, the auto-hide restore, the media redraw's other surfaces, the PDF progress, the Google
  Photos cloud item and the Downloads log save** stay on their narrowed entries.
- The bench web account of the second party left one browser device row; `stale-devices.mjs` refuses
  while other sessions' seats are unreadable, so it is for the lead to reap.

Counts: two entries closed (bio notice, repost push), so `READING_CEILING` goes down by two (69 to 67 after merging main).
