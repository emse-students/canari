## Reading owed - the in-app log reports a line lost at a record seam

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built and unit-tested, never read on a device ([mobile](../frontend/mobile.md#a-line-lost-at-a-record-seam-is-counted-not-inferred-184)).

**On the iPhone 12 and the Mi 9T:** use the app for a few minutes with background trips, export the in-app log, read the header. **Passes when** it carries `N lines missing at a record seam` and the number is 0 (it excludes the lines `dropped` by the memory bound) and `lines stored twice` is 0. A non-zero count with nothing dropped is the first proof that a seam loses lines: its `[APPLOG]` warning and the record around it name where, and that is the next fix.


**2026-11-30 night, `1.8.4-alpha.8` ([sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)).** Mi 9T: PASS on the stored records. The export header was not taken (the save dialog kills the process under a one-time grant); the build's `countSeamGaps` run over the 21 sequenced records of 3 sessions and about thirty Home trips read `missing 0`, `overlap 0`, no `droppedFront`. **Still owed:** the iPhone 12 (`applog.mjs` returns no header or record numbers: pull the header through Settings > About, or extend the tool), and one real export header on the Mi 9T.
