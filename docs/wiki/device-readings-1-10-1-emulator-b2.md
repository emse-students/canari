# Bucket I readings (Android emulator) of 1.10.1, second pass

Taken on dev on 2026-12-12 on the emulator seats E1 (owner seat account) and E2 (peer account), both on the `1.10.1-alpha.6` dev-debug build ([seats](../../tools/cross-client-harness/README.md#emulator-seats-e1-e2)). Follows the [first pass](device-readings-1-10-1-emulator.md); index in [readings-campaign-1-10-1](readings-campaign-1-10-1.md). No production access, no real device. Writes were fictional dev fixtures, logged on the private allowlist before they were written; screenshots stay out of the repository.

## What this pass fixed

The first pass found E1 out of every MLS conversation because its account sat at the 15-device limit. Seven stale android devices of that account were removed through E1's own device panel, one allowlisted row at a time (the harness purge helper refuses while the web seats are down), the app was relaunched and the PIN entered: the census shows a new E1 device, direct messages no longer read "pending add", and E1 received and decrypted a message sent by E2. E1 now serves chat readings.

## Verdicts

| entry | verdict | evidence |
| --- | --- | --- |
| reading-owed-the-minesweeper-hint | PARTIAL | E1, unranked Debutant game played to the end with the lamp on every step (239 presses): every ring settled a cell, no hidden cell was lit, never a guess, the game was won and the end dialog offered a new game (items 2, 3 and the unguessed Debutant game PASS). Ranked: the pastille read the ranked mode, 18x32 board, no lamp button before or after the first dig (items 1, 8 PASS). The mode sheet closed on Back, on the scrim and on the cross (item 13). The replay of a ranked game opened full screen with a back arrow, a fitted grid, play, seek and speed controls and the move counter clear of the bottom edge (item 10 PASS). Left: item 5 (never arose), item 9 in landscape (the emulator stays portrait), the iPhone. |
| reading-owed-the-minesweeper-tutorial-path | PARTIAL | E1: the path page and lesson 1 read; the lamp halo animation ran before the first use and stopped once the lamp was pressed; in the dark theme (system night mode) the lesson with its hint, the highlight ring and the legend were legible. Left: reduced motion (the emulator animation scales do not reach the WebView media query), the Pic at 56/160 px, the iPhone, a short phone at text 130 %. |
| universal-search | PARTIAL | E1 (enrolled): a word sent by E2 appeared under Discussions with its sender and age, with the local-history line shown while it read. Left: the accented word, opening a row at its message, recents, sign-out/in, the Mi 9T log line, the iPhone. E2 composer sends driven over the debug port did not register (the send button stayed disabled until a real tap focused the field), which cost the accent and far-above cases. |
| tutorial-path-and-refusal-fixes-reading | NOT TAKEN | Not reached; a HEIC fixture is still missing. |
| jump-outline-follows-the-bubble-reading | NOT TAKEN | Not reached (the dark theme and a peer bubble are now possible on E1). |
| reading-owed-reel-overlay-tap-and-playback-bar | NOT TAKEN | Not reached. |

## Fixture state

Seven stale devices of the owner account were deleted on dev (irreversible by design, all of them dead emulator or old installs). One test message from E2 to the owner account is still in their direct conversation and is to be deleted for everyone through the product. Emulator display settings (night mode, rotation, animation scales) were restored.

Counts: 6 entries, 0 PASS closed whole, 3 PARTIAL, 3 NOT TAKEN, 0 FAIL; 0 entries deleted, 3 narrowed, 0 defects filed.
