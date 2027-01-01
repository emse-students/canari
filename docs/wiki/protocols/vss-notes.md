# VSS referents' notes - the second log of a dossier (2026-12-19)

**Status: built (slice 3b).** The rule is stated once in [vss-dossiers](vss-dossiers.md), "Referents'
notes"; this page holds how it is built and every choice the specification left open. The screens:
[vss-referents-space](../vss-referents-space.md).

## What it is

A dossier's referents keep notes the depositor never reads: a SECOND log per dossier, in the main log's
format under the label `canari-vss-notes-v2`, with its own key. The core's `Dossier` carries a
`LogKind` (`Main`, `Notes`) instead of being copied (`mls-core/src/vss/dossier.rs`); `notes.rs` wraps it
and hands it the main log at each call, since the notes are judged on it.

- **Opened by the first note.** Wire type 1 in the notes log is `open-notes`: a new key sealed to the
  owed readers, and the first note's text. Its author must be in post and among the seals; the seals
  must be exactly the owed readers. A second `open-notes` is void (`Subject`).
- **Owed** is the chain's referents at the quoted chain head, minus the exclusions the MAIN log held at
  the quoted MAIN head. Never the depositor: the notes have no depositor reader at all (a depositor
  who is also a referent of the scheme reads them through their referent phones, as they read the
  main log through them).
- The first phone to see a dossier writes in them its one identity verdict, every dossier alike
  ([vss-referents-space](../vss-referents-space.md#the-screens)).
- **Every notes entry quotes the main log's head** (length and hash) after the chain head. A head past
  what this phone holds is `chain-behind` (read the dossier again, then the notes); another history is a
  fork and the entry void (`Head`); a head older than one already quoted is void (`Head`): no note is
  ever judged on an older list of exclusions than the last one seen.
- **An exclusion or a chain removal** in the main log makes the notes owe a new key (`needsRekey`), and
  the referent's app writes it before anything else: the first thing an excluded person must not read
  is a note naming them. Admissions of newcomers and faulty seals work as in the main log.
- Types 4 and 6 of the main log (the depositor's own acts) are malformed in the notes.

The shared vectors are `mls-core/tests/fixtures/vss-notes-vectors.txt` (each verdict, replayed by the
core and by the server's mirror) and `vss-notes-story.txt`, a short story the server mirror replays.

## The choices the specification left open

Each takes the conservative, reversible option.

- **An open is valid while the notes hold no key, not only at seq 0.** A void first entry (a stranger's,
  a stale one) would otherwise block the notes for good. The server keeps nothing void, so this only
  matters to a server that misbehaves.
- **The server refuses a note that is not fresh**: it must quote the chain's AND the main log's current
  heads (`broken-chain`, 409), so nothing is sealed under a list of readers already out of date. The
  writer reads the three logs again and decides again; its progress key is
  `chain:dossier:notes`.
- **Served to the readers of the main log's current key alone** (`vss_dossier_readers`, the main log's
  gate): an excluded referent reads neither log. The routes are the referents' (signed in):
  `GET dossiers/:id/notes?from=` (paged), `POST dossiers/:id/notes`, `POST dossiers/:id/notes/restore`.
  Nothing on the depositor's anonymous routes names them.
- **Room of their own** (`vss-room.ts`, `notesTakes`): 2000 entries or 48 MiB in all; ordinary notes stop
  at 1800 entries or 44 MiB, and each referent's share is 700 entries or 4 MiB; a new key over a reader who
  left meets no wall at all, and the rest of what is owed
  keeps its room. A full talk never blocks the notes, nor the reverse.
- **No week column** (`vss_dossier_notes`, migration 234): the dossier row already carries its week,
  and a note's own date would tell when a referent was at work.
- **A note's text** is sealed as a talk message (`{ v, text }`, `encodeMessage`), so one decoder reads
  both logs.
- **A restored server** is handed back the notes it lost, once per read, like the main log
  (`restoreNoteEntries`); a loss that persists is told on the screen.
- **A failing notes read does not hide the dossier**: the page tells it and keeps the report and talk.

## Where it lives

| Part | File |
| --- | --- |
| Core rules | `frontend/mls-core/src/vss/dossier.rs`, `notes.rs`, tests in `notes_tests.rs`, `notes_vectors.rs` |
| The screen's view and writes | `referent.rs` (`notes_view`, `notes_write`) |
| Native commands | `src-tauri/src/commands/vss.rs` (`vss_referent_notes`, `vss_referent_notes_write`, memory `notes-<id>.bin`) |
| Server mirror | `apps/social-service/src/vss/vss-dossier.ts` (`LogKind`), `vss.service.ts` ("The referents' notes"), `vss-notes.integration.spec.ts` |
| Client | `frontend/src/lib/vss/referent/space.svelte.ts` (`DossierNotes`, `keepUp`), the dossier page |

## A restore and freshness

A hand-back (`restoreNotes`, and `restoreDossier` for the main log) is judged by the log and the room,
NOT by the freshness of now: a lost entry quotes the heads of its own time, and nothing tells an
honest lost entry from a stale one that continues the log. So until the next entry lands, an entry
sealed before an exclusion (or, in the main log, before a removal) can be handed back by a reader and
kept, readable by whom it was sealed to. Bounded: one entry at the log's end, by a reader of the
dossier, and the next entry closes it. `vss-notes.integration.spec.ts` pins it.
