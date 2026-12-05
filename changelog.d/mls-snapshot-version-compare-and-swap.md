### Fixed - a second tab's MLS state write is no longer decided by comparing two tabs' counters

The snapshot version is a counter per tab, so the guard now compares it only within one tab, and across tabs writes by compare-and-swap on a writer record: a write lands only on the stored state its client was installed over, and a refused tab reloads instead of saving nothing ([mls-desync-prevention](docs/wiki/protocols/mls-desync-prevention.md#the-checkpoint-window-and-the-per-document-snapshot-counter-moved-from-the-backlog-2026-10-08)).
