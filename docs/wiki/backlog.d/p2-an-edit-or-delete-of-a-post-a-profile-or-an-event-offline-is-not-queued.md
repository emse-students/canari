## P2 - a post edit or delete, a profile edit, an event create or edit, and an association create or edit offline are told and kept as text only; they must be queued (2026-11-30)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 16, 17, 28, 36, 40). **Built in
1.8.5**: the typed fields of a post edit, the bio and the association create and edit forms are kept
on the device (`lib/utils/localDraft.ts`), so nothing typed is lost. They are still SENT only when the
member comes back and presses save.

**What a fix has to say**: a post delete is idempotent by id (tombstone semantics, like the salon
delete); a post edit and a profile edit are SET writes, latest-wins per target, on the durable
owed-write base, with the conflicts to moderation and multi-media edits decided (the text-only edit
first); an event create can carry a client id and a delete is idempotent, with the server's
permission and co-organiser checks answering at replay; an association create or edit needs the
server's permission and uniqueness answers, so it keeps the draft and says "needs a connection".
An avatar upload is a file and rides the resumable blob store.
