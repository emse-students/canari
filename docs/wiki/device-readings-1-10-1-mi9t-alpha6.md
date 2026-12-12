# Device readings of 1.10.1 - the Mi 9T, alpha.6 (2026-12-12)

The Mi 9T (release build of `1.10.1-alpha.6`, dev estate) read with adb and the accessibility tree
plus screenshots (the release build has no devtools). Aggregates only: no id, name or host. Part of
[the readings campaign](readings-campaign-1-10-1.md).

| Entry | Verdict | Evidence |
| --- | --- | --- |
| The group panel lists roster seats that hold no device (phone look) | **PASS, entry closed** | A dev fixture set one member's ten device rows of one group to the state "no active device" (the server answers `none`); the phone's group panel keeps the person listed, dims the name, shows the "Aucun appareil actif" badge and keeps the remove control. With the same rows set to a pending join the badge reads "En cours d'ajout" and the name is not dimmed. The two other members show no badge in either state. Rows restored from a saved copy and read back (all active, none kicked). |
| Audiences: the Audience block on the phone | **PASS** (entry narrowed) | As a platform admin the association Profil section ends with the "Qui voit cette page" block: both campus choices, the campus picker, the save control and the grid link render, nothing is cut off. |

## Not taken in this sitting

The bio-erase pair, the hidden comment repeat, the association repost push, the media redraw and the
picked-file readings stay owed on their entries: each needs a staged pair of accounts or a dev post
picture that this sitting did not build, and none was sampled.

The profile campus prompt cannot be shown with the bench accounts (all hold a campus); it stays on the
audiences entry with check 2.

Counts: one entry closed, so `READING_CEILING` goes down by one.
