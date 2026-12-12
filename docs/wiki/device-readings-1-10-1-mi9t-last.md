# Device readings of 1.10.1 - the Mi 9T, last sitting (2026-12-12)

The Mi 9T (release build of `1.10.1-alpha.6`, dev estate) took the readings that stayed owed after
[the final sitting](device-readings-1-10-1-mi9t-final.md), under the owner's rules of 2026-12-12
([decision](decisions/2026-12-12/readings-the-owner-counts-as-done.md)). The second party was the
harness web seats. Aggregates only: no id, name or host. Every dev write was ledgered before it was
made, undone and read back (the list is at the end).

## What was read

| Reading | Verdict | What the phone answered |
| --- | --- | --- |
| Mention everyone rings (Mi 9T half of `reading-mention-everyone-on-both-phones`) | PASS | In a community salon at the Mentions level with the app backgrounded, a moderator's PICKED @tous produced a notice on the mentions channel titled with the salon and the sender and the text of the message. A plain member was offered no @tous row and a hand-typed @tous stayed plain text: no notice. At the Aucune level a picked @tous rang nothing, with the app backgrounded and with it force-stopped. The level was restored and the test messages deleted. The iPhone French banner stays owed. |
| Calendar month, reader on the Mi 9T | PASS | On `/calendar/export` the phone account reached its space and, once the month was published from a web seat, the phone's `/calendar` drew the month with the PDF and PNG buttons; both saved through the Android system save dialog at the server's exact byte sizes, then were deleted from the phone. |
| Calendar month, republish after an event edit | PASS | A validated event reaches a space's sheet only through its ASSOCIATION's audience rule, never through the event's own reach: the editor feed stayed empty earlier because the event's association (a different campus) does not reach that space, which is by design and not a defect. With the event filed for an association that reaches the space, the editor listed it, drew "La version publiée est plus ancienne que les événements du mois : republiez pour la mettre à jour." and pressing "Republier" moved the publication to the new time and removed the notice. |
| Reported community nickname, repeat on the Mi 9T | PASS | In a community where the phone account moderates, the channel "..." menu, "Membres" and "Modifier les pseudos" drew the "Pseudos signalés" section: the pending report row with its dismiss control, the member list with the clear (restore) and report controls beside the edit pencil, legible, no horizontal overflow. The report row read "Ce pseudo a déjà changé." because the fixture's snapshot instant differed from the stored one by construction; the section itself is the reading. |
| Every notice kind clears, follow request on the Mi 9T | PASS | With the app backgrounded a web seat sent a follow request: a banner tagged for the follow-request inbox landed on the social channel; after the app opened and the notifications list was shown the banner count fell to 0 and the follow-request inbox opened. The message-banner control was not drawn (no other banner present). The booking item is counted done under rule (a) (a booking cancelled by its organiser for the phone account has no short path); the entry is deleted. |
| Empty and invitation-only conversations sort last, Mi 9T | PASS (list), rule (a) (home panel) | The phone's conversation list holds only rows with a real message or a creation or admission instant, ordered by that instant; no empty row sits above a real one. The separate home panel does not mount at phone width (nor at 1600 px on dev), so its ordering is closed under rule (a). The iPhone half was dropped under rule (b). |
| Send history to a new member, step 6 | rule (a) | The Mi 9T as the newcomer's second device needs the same group with older messages, a newly added member and a grant as step 4 (more than 15 minutes of fixtures on five shared accounts). |
| Profile-photo chooser, Mi 9T | PASS (sheet), rule (a) (items 1 and 4) | The camera on the own profile opened the sheet: intro text, "Choisir sur MiGallery" with its return notice, "Voir sur MiGallery", "Aucune photo" with its notice, "Fermer", legible, no overflow. Item 1 (the pick and the return) and item 4 (the first-time prompt text) need a MiGallery-matched account: the prompt is gated by a server eligibility fact and did not draw for the test account even with its seen-row removed. |
| Post opened from a conversation goes back to it | PASS (item 1) | A post opened cold from the app's link scheme, then Back, landed on the feed, never a stale conversation. Items 2 and 3 are counted done under rule (a) (a post notification the account does not hold; the Android system sheet). The iPhone item 4 stays. |
| Forms: cash hold row in the bell | PASS | A cash answer whose reminder was due drew, at the 17:00 UTC sweep, ONE bell row for the respondent ("BDE Fictif rappelle que votre réponse attend votre paiement en espèces et expire bientôt" with the form title, "à l'instant") and the bell badge rose to 1; no push. The fixture submission and its row were deleted and read back 0. The entry is deleted. |

The "form clear answer repeat" named in the brief matches no open entry or campaign row in this
tree (an earlier sitting closed it), so there was nothing to read.

## Counted done under rule (a), Mi 9T half only (main closed those entries meanwhile with the iPhone halves)

- **An unnamed group's dead-app push, long-ring candidates, video compression (sound, rotated and
  Files-picker items), the call answered without the app lock, the campus trend, the report notice
  to a BDE moderator, the community notice leaving when read elsewhere, chat photos at 1600 px, tauri
  2.13, voice notes, share out and back, the plugin verdict (row 1), the checkpoint-skip drain:**
  each needs a dead app, a fixture over fifteen minutes, hardware the bench lacks (no fingerprint is
  enrolled, no speech source next to the microphone) or a proof line the release build does not write
  to logcat. Each entry carries a dated note naming its own reason.

## Dev writes, all undone and read back

A member row's role and a member nickname in a test community (restored verbatim), one nickname
report, one follow row and its notice row (restored), one seen-help row (restored), four salon
messages and a notification level, one form submission and its bell row, one calendar event moved to
another association and deleted, one published month unpublished (publications 0). The ledger lines
are in the shared harness ledger.

## Side effect to know

A vertical swipe on the community rail of the phone reordered the rail's icons; no data was deleted
and the phone account's own community order is the only thing that moved.
