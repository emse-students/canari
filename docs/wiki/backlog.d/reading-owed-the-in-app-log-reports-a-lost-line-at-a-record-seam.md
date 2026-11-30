## Reading owed - the in-app log reports a line lost at a record seam

target: 1.8.4

Built and unit-tested, never read on a device ([mobile](../frontend/mobile.md#a-line-lost-at-a-record-seam-is-counted-not-inferred-184)).

**On the iPhone 12 and the Mi 9T:** use the app for a few minutes with background trips, export the in-app log, read the header. **Passes when** it carries `N lines missing at a record seam` and the number is 0 (it excludes the lines `dropped` by the memory bound) and `lines stored twice` is 0. A non-zero count with nothing dropped is the first proof that a seam loses lines: its `[APPLOG]` warning and the record around it name where, and that is the next fix.
