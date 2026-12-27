# The empty-pool warn is said once per episode (2026-12-27)

Split from [key-package-pool](key-package-pool.md) (page budget).

`[KP] one-time pool EMPTY` fired once per serve (176 lines for one device in one night, 2026-11-06).
The claim now counts the serves of a device's CURRENT empty episode with the shared `RepeatCounter`
(`utils/log-repeat.ts`) and prints the first serve and each power of ten (1, 10, 100 ...), the line
carrying the ordinal (`serve #10 of this empty episode`); the other serves log at debug. An episode
ends when a claim finds a package for the device again (`RepeatCounter.end`, one `[KP] ... serves
again` line), so the next dry spell is reported afresh. No clock decides it, and the map is
per process and bounded (a restart or an overflow only makes a device say its line again, the
conservative direction). Each replica of the service keeps its own map, so N replicas can print up
to N lines per episode, the device's serve count split between them. A peek never reaches it. The count is the witness a rate needs; it replaces
the "hourly count" first sketched, which would have needed a timer. Pinned in
`devices.controller.static-fallback.spec.ts`.

**What was NOT built from the C4 audit row (`register-device` answering the published count).** The
count decides how many bundles the round MINTS, and `register-device` is sent after the mint, so its
answer cannot replace that read; the later `prekeys/list` read feeds the orphan check and needs the
rows, not a number. The merge stays designed as "one read carried to the path's later questions" in
[slow-and-weak-links](../backlog.d/slow-and-weak-links.md).
