# VSS security model - changes and inconsistencies

Part of [the VSS security model](../vss-security-model.md).

## Inconsistencies found, FIXED on 2026-12-23 in this pull request

Found while synthesising the sources, each corrected at its source (decision files are history, so one got a
"superseded" note instead of a rewrite):

1. **The register omitted two tables.** Row C42 did not name `vss_dossier_blobs` (migration 233, the attachment
   chunks) nor `vss_dossier_notes` (migration 234, the referents' private notes). Added to the row. The privacy
   policy already names both categories (encrypted attachments, encrypted notes), so its text needed no change.
2. **"A demonstration runs in production" was stale.** `vss-reporting.md` now says a demonstration scheme may be
   created in production by an administrator, is marked by a banner and never takes a real report, with no standing
   one; the 2026-12-15 framing decision carries a "superseded 2026-12-19" note.
3. **Stale slice status.** `protocols/vss-dossiers.md` said slices 1, 2 and 3a; `vss-reporting.md` titled built slices
   "planned". Both now say all four are built.
4. **Which stable switched VSS on.** The backlog entry and the 2026-12-21 roadmap line said `1.12.2`; the `v1.12.1`
   tag already carries `VSS_ENABLED` as `literal:true` (`v1.12.0` carries `false`). The backlog entry is corrected
   and a correction row is appended to the roadmap log.

Not inconsistencies, listed so an auditor does not look for them: the referents' notification category is
documented as opt-in and is opt-in in code today (`notification-category.ts`); #5225 changes both, in one
pull request. A release build of the desktop shell refuses to mint a referent key, while a DEBUG build may
(`commands/vss.rs`, `cfg!(any(android, ios)) || cfg!(debug_assertions)`): the documentation says "a release
build", which is exact.

## Change log of the security model

| Date | Decision | Link |
| --- | --- | --- |
| 2026-12-15 | Framing: end-to-end sealed dossiers, readable by named referents only, no recovery key, anonymous or identified each time, anyone may deposit, signed referent chain | [decision](../decisions/2026-12-15/the-vss-reporting-scheme-framing.md) |
| 2026-12-17 | v3 design: a dossier key replaces "one MLS group per dossier"; forward secrecy given up for the handover and the follow-up code; chain rules, vouchers, exclusions | [vss-dossiers](../protocols/vss-dossiers.md) |
| 2026-12-18 | Split of referent devices and the referents' space from the product page | [vss-referent-devices](../protocols/vss-referent-devices.md) |
| 2026-12-19 | The tracking code is never kept on the phone; the short signing hint; the creator's name stays as written | [code](../decisions/2026-12-19/vss-the-tracking-code-is-never-kept-on-the-phone.md), [hint](../decisions/2026-12-19/vss-the-signing-hint-is-the-short-one.md), [name](../decisions/2026-12-19/vss-the-creator-name-stays-as-written.md) |
| 2026-12-19 | Attachments (5 files of 10 MB, padded chunks), the referents' notes, the presence-bound referent key (#5043, #5048) | [attachments](../protocols/vss-attachments.md), [notes](../protocols/vss-notes.md), [bench reading](../vss-referents-space.md#bench-reading-2026-12-19) |
| 2026-12-19 | Life cycle: states, retention (5 years), deferred erase (14 days), consented export, tombstones (#5063) | [decision](../decisions/2026-12-19/vss-the-life-cycle-of-a-dossier.md) |
| 2026-12-19 | `VSS_ENABLED` ON in production with no scheme | [decision](../decisions/2026-12-19/vss-switched-on-in-production-without-a-scheme.md) |
| 2026-12-20 | An extension of retention does not survive a reopen | [decision](../decisions/2026-12-20/vss-an-extension-does-not-survive-a-reopen.md) |
| 2026-12-23 | **Built and merged (#5225)**: the owner creates the first real scheme, runbook and pin tool, "notified of new activity" on by default, plain-language screens; security model unchanged (phone only stays) | [decision](../decisions/2026-12-23/vss-the-first-real-scheme.md), [vss-first-scheme](../vss-first-scheme.md) |
| 2026-12-23 | **Design merged (#5224), slices 0 to 3 and 5 built (1.12.3), the gesture and the web opening not**: referents on a PC, a web device that reads and works and never governs, entry type 12, four accepted risks | [decision](../decisions/2026-12-23/vss-referents-on-a-pc.md), [vss-referent-pc](../protocols/vss-referent-pc.md) |
| 2026-12-23 | This audit page written | [the model](../vss-security-model.md) |
| 2026-12-29 | The depositor's page notices a log served shorter or forked than it saw; no new key, no signed format touched. The memory across visits waits on an owner question | [anonymous path](../protocols/vss-dossiers-anonymous-path.md#the-depositors-page-notices-a-cut-off-log) |
2026-12-29: #5224 and #5225 are both merged; their rows above are corrected. The phone-only sentence stays until
slice 4 of #5224 (the web opening) is built.
