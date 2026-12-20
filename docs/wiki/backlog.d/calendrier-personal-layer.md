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

**Remaining:**
- **The UI**, after the pinned-card change of the desktop click has merged (it rewrites the same components): hide or show
  from the pinned card and the phone sheet, a note field under the lesson, "Cours masques" and the subject colour picker in
  the Calendrier settings, "Ajouter un creneau", Paraglide fr and en in the "tu" voice, and `applyLayer` applied in the views.
  The subject colours themselves come with the 1.12.1 automatic colours (this layer stores the override by subject key).
- **Adversarial review of the MLS-touching part** (`canari-deep-reviewer`): the handler branch, the carrier, the snapshot rules.
- **Reading owed - two devices:** a hide, a note and an own slot made on the Mi 9T appear on the iPhone and the web, a device
  added afterwards receives the layer from its first opening, and a note on a session the school removed disappears silently
  after the next read.
