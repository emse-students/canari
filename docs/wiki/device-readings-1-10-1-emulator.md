# Bucket I readings (Android emulator) of 1.10.1, first pass

Taken on dev on 2026-12-12 on the emulator seats E1 (owner seat account) and E2 (peer account), both on the `1.10.1-alpha.6` dev-debug build ([seats](../../tools/cross-client-harness/README.md#emulator-seats-e1-e2)). Index and closing rules: [readings-campaign-1-10-1](readings-campaign-1-10-1.md). No production access, no real device. Every write was a reversible dev fixture on a fictional account, logged on the private allowlist BEFORE it was written, undone through the product and read back; screenshots stay in the harness state directory and are not committed.

## The finding that limits this pass

The owner account is at the server's 15-device limit, so E1 shows "this device could not register" and stays out of every MLS conversation (its direct messages read "pending add"). E1 still serves everything that is not an encrypted send or receive (profile, posts, settings, forms, search, the viewers); E2 is enrolled and serves the chat readings, but nothing here had a second enrolled sender. What is needed: the stale devices of that account removed (through the device panel or the harness), then E1 enrolled again. The census is `bun tools/cross-client-harness/devices.mjs`; the purge helper refuses to run while the web seats are down. Nothing was deleted from that account in this pass (not mine, not reversible).

## Verdicts

| entry | verdict | evidence |
| --- | --- | --- |
| reading-owed-author-republishes-own-post-as-association | PARTIAL | E1, officer of the fictional photo association, republished one of her own personal posts through "Republier en tant que...": the card read "Republie par Club Photo Fictif" at once and the database held exactly one republication row. "Retirer la republication de ..." removed the label and the row (read back at zero). Left: the restricted-space post read as an association reader. |
| jump-outline-follows-the-bubble-reading | PARTIAL | E2, own group, own text bubbles then a reply: tapping the quote chip put the highlight animation on the bubble only (computed `animation-name` `messageJumpHighlight` for twelve samples); the "vous avez repondu" header and the row had no outline animation. Light theme only. Left: a peer's bubble, a poll, a live-arrived captioned photo, the dark theme (no second enrolled sender). |
| reading-owed-form-clear-answer-and-price-guide | PARTIAL | E1 form editor: "add a price to an option" turned the payment switch on. Left: the supplement column, items 1, 2 and 4 on a published form with a respondent. The editor autosaves a draft on the server; it was deleted through the list's menu and read back at zero. |
| reading-owed-the-minesweeper-hint | NOT TAKEN | A played game needs a sitting of its own; not reached. |
| reading-owed-the-minesweeper-tutorial-path | NOT TAKEN | Same. |
| reading-owed-post-audio-grid-download-and-full-text | PARTIAL | E1, a post with five pictures: Download from the "+N" cell offered the fourth file by name, after a swipe the fifth (never the previous one), and from a plain cell the second. Left: audio (no dev post carries an audio file) and the iPhone. |
| reading-owed-reel-overlay-tap-and-playback-bar | PARTIAL | E1, one-video post in the viewer: a 2.5 s press paused the video while held (`paused` true) and resumed on release; a double tap liked it (1 reaction, undone and read back at 0); a horizontal swipe and a rail tap left the overlay visible. Left: a CanaReel and a DM reel, the next reel showing the overlay again, the throttled cold open. |
| universal-search | PARTIAL | Sections People, Communities, Associations, Posts, Events, Rooms and Settings answered; for each query the page issued exactly three requests carrying it (posts, directory, comments) and none for messages; the field stayed pinned at the top with the keyboard up. A message word found nothing on E2 (no readable local history) and E1 has none. Left: the message sections and a row opening AT its message, the invisible comment for a second seat, recents, the Mi 9T log line with its time, the iPhone. |
| reading-owed-birthdays-on-profiles-3180-first-stable-v1-6-9-birthdays | PARTIAL | E1 as the other account's follower: with the staged 18 November row present, no ring on the chat list, the conversation or the profile and no birthday-today line. The settings lock showed the "from 18 December 2026" sentence, day and month greyed, Save disabled, "Retirer mon anniversaire" available. Both staged rows retired and read back. Left: the iPhone half (it needs the rows staged again). |
| reading-the-picked-file-copy-progress-and-too-large | PARTIAL | E2, system picker driven: a 40 MB PDF showed "Lecture du fichier..." rising 0 to 100 percent, one step at a time; a 215 MB archive showed "Ce fichier est trop volumineux ... Limite : 200 Mo." and one PickedFiles line "refused: application/zip over 200 MB". Nothing was sent. Left: a video over 200 MB, the single `[download]` line. |
| tutorial-path-and-refusal-fixes-reading | NOT TAKEN | A HEIC fixture could not be produced here. The iPhone half passed 2026-12-11. |

## Fixture state

Every fixture was undone and read back: both staged birthday rows retired, the outline group deleted, the republication withdrawn, the reel like removed, the form draft deleted, the two large files removed from the emulator. Nothing is left on dev from this pass.

Counts: 11 entries, 0 PASS closed whole, 8 PARTIAL, 3 NOT TAKEN, 0 FAIL; 0 entries deleted, 8 narrowed, 0 defects filed.
