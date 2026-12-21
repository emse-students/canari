## P2 - Calendrier: the personal layer (hide a session, note, own slots, subject colours), end-to-end through "Mes notes"

target: 1.12.2

Owner, 2026-12-19 ([decision](../decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md), [mechanism](../timetable.md#the-personal-layer-2026-12-19)).

**Built (draft PR):** the model and its merge (`timetable/personalLayer.ts`), the snapshot frame `calendar_personal` on the
self thread and its receiving half in the MLS pipeline, the sealed copy and the sync (`personalLayerSync.ts`), the store
and its gestures (`personalLayerStore.svelte.ts`), the session identity (`occ` in the parser), the silent purge after a
read (two successive reads, never after a read that skipped events or found none), the legacy entry, the re-seal and erase
hooks, and the review round: "Mes notes" is confirmed from the group's own MLS members before a self-only frame is sent,
the answer rule compares the sender's claims so two builds cannot answer each other for ever, an edit that shrinks the
layer is never refused and a semester of hides makes room by forgetting the oldest sessions, an unreadable sealed copy is
never read as empty or written over, and an unopenable one restarts empty and asks its peers.

**UI built in the same PR:** hide or show from the pinned card and the phone sheet, a note field, "Cours masques" and the
subject colour picker in the Calendrier settings, "Ajouter un creneau", Paraglide fr and en, `applyLayer` in every view.
The layer is bounded by age (a growing edit past a bound is refused with a message, nothing is evicted).

**Review done (2026-12-21):** the adversarial review found three blockers, fixed with their tests: a read of the sealed copy
now records the text it read BEFORE opening it and a screen's reload runs through the same chain and Web Lock as a write; an
answer that could not be sent marks the layer lost so the next flush announces; the encode and the enqueue of a snapshot run
under one cross-tab Web Lock. A flush in flight stands down when the carrier changes.

**Remaining:**
- **Reading owed - two devices:** a hide, a note and an own slot made on the Mi 9T appear on the iPhone and the web, a device
  added afterwards receives the layer from its first opening, and a note on a session the school removed disappears silently
  after the next read.
