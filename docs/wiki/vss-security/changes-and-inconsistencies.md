# VSS security model - changes and inconsistencies

Part of [the VSS security model](../vss-security-model.md).

## Inconsistencies found (code, docs and decisions that disagree)

Written on 2026-12-23 while synthesising the sources. None is resolved here: the auditor is told, and the
fixes are one backlog entry ([vss-docs-register-and-status-drift](../backlog.d/p3-vss-docs-register-and-status-drift.md)).

1. **The register omits two tables.** Register row C42 names `vss_dossiers`, `vss_dossier_entries`,
   `vss_dossier_readers` (migration 222), the lifecycle columns and the tombstones (237), `vss_dispositifs`,
   `vss_chain_entries` and `vss_documents`. It does not name `vss_dossier_blobs` (migration 233, the
   encrypted attachment chunks) nor `vss_dossier_notes` (migration 234, the referents' private notes). Both
   exist in the code and are documented in the protocol pages, so the register understates what is stored.
2. **The "demonstration in production" no longer matches.** [vss-reporting](../vss-reporting.md#entry-point-and-the-demonstration)
   and the 2026-12-15 framing decision say the demonstration runs in production, unadvertised, with fictional
   referents. The 2026-12-19 decision says production is switched on with NO scheme, and the owner creates the
   only one, a real one. The demonstration scheme the benches opened is on the dev estate. The production
   statement is stale.
3. **`protocols/vss-dossiers.md` states a stale status.** Its header says slices 1, 2 and 3a are built. Slices
   3b (files, notes, the bound key) and 4 (life cycle) are built and merged, as
   [the backlog entry](../backlog.d/vss-reporting-scheme.md) says. Its "specified and NOT built yet" line is
   right for the last-entry display and, until #5225, for any real pin.
4. **Which stable switched VSS on.** The backlog entry's section "read 2026-12-21" says `1.12.2` is the stable
   that ships the switch, and the roadmap line of 2026-12-21 moves "VSS on" to `1.12.2`. The tag `v1.12.1` already
   carries `VSS_ENABLED` as `literal:true` in `infrastructure/deploy/env-manifest.tsv`, `v1.12.0` carries
   `false`, and the other pages (vss-reporting, the decision, register C42) say "from 1.12.1". The code agrees
   with the other pages; the backlog section and that roadmap line are the stale ones.
5. **`vss-reporting.md` titles its last section "Slices (planned)"** while all four are built.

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
| 2026-12-23 | **Decided, not shipped (#5225)**: the owner creates the first real scheme, runbook and pin tool, "notified of new activity" on by default, plain-language screens; security model unchanged (phone only stays) | decision `2026-12-23/vss-the-first-real-scheme.md` on branch `feat/vss-first-scheme` |
| 2026-12-23 | **Decided, not shipped (#5224)**: referents on a PC, a web device that reads and works and never governs, entry type 12, four accepted risks | decision `2026-12-23/vss-referents-on-a-pc.md` and `protocols/vss-referent-pc.md` on branch `docs/vss-referent-pc` |
| 2026-12-23 | This audit page written | [the model](../vss-security-model.md) |

When #5224 or #5225 merges, move its row from "decided" to "built" here and on the model page, and remove the
phone-only sentences it replaces.
