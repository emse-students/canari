# Readings of 1.11.2-alpha.1 (2026-12-18)

Build `1.11.2-alpha.1` on the bench Mi 9T and iPhone, dev estate, test accounts only. This page holds the verdicts of the
`Reading owed` entry for the first `1.11.2` alpha, deleted when its last line was read. Every "not read" below names the
missing test or fixture, filed as its own `1.12.0` entry in [backlog.d](backlog.d/README.md).

| # | Reading | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | MLS hand-off gate (#4966), Mi 9T and iPhone | PASS | Three leave and return cycles on each phone, a web message sent while away arrived once each time, 0 `UNGATED` line. |
| 2 | Native residuals (#4974) | PASS, with four lines not read (below) | See the detail below. |
| 3 | Offline owed writes (#4977), Mi 9T | PASS | Like, edit, delete, block and unblock each applied once after the kill and the network back. |
| 4 | Audience of a new association or list (#4992), dev | PASS | The BDE could edit the audience. "Narrow" was not exercised strictly: the fictional BDE has a single formation. |
| 5 | Sealed records (#4967), both phones | PASS | Communities and salon names as before, no undecodable line. |
| 6 | Calendar sheet names (#4995) and nickname sort (#4993), dev | Sheet names PASS; nickname sort PASS-weak | The test accounts' given and family names sort identically, so the sort is not discriminating. |
| 7 | Concentric corners (#4969) | PASS | Measured on the Mi 9T, the iPhone and desktop, light and dark. |

## Line 2 in detail (#4974)

- **Mi 9T:** item 6 PASS; item 11 PASS on the observable.
- **iPhone:** share sheet PASS; factory wipe PASS-weak (the App Group domain was empty in a backup, but `graine_seeds` is
  excluded from backups and no `[RESET]` line was captured); glass pill on an unnamed group PASS on both phones (faces) and
  on named groups.
- **Not read:**
  - item 5 (reply then kill): `am kill` is refused while the handler runs and force-stop is forbidden on the bench;
  - item 7 (a DM and a sign-out in the same second): sign-out needs the app in front, where the push publishes no shortcut;
  - item 8 (record of an account no longer signed in): unreachable from the UI, because sign-out clears first;
  - the iPhone refused wake: needs the dev host unreachable while APNs still arrives.

## Also read on alpha.1, PASS

- The Android call ring with the app killed and the screen off (RingtonePlayer start, no stop until decline).
- Settings in two columns and the "tu" voice.
- The guest file on a public form.
- Request bursts with no 4xx.
- Link cards.
- An event notification opening the event.

## Defects found

- On iOS the header pill of a NAMED group that has a picture draws no picture, only the name (twice on alpha.1; not a
  regression of #4974): [entry](backlog.d/reading-owed-ios-named-group-pill-picture.md).
- The iOS share sheet still offers a "Canari Test Alpha" tile after Alpha signs out (already in the baseline):
  [entry](backlog.d/reading-owed-ios-share-sheet-stale-alpha-tile.md).
