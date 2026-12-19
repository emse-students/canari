## P2 - Calendrier: the personal layer (hide a session, note, own slots, subject colours), end-to-end through "Mes notes"

target: 1.12.2

Owner, 2026-12-19 ([decision](../decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md), [mechanism](../timetable.md#the-personal-layer-2026-12-19)).

**Built (draft PR):** the model and its merge (`timetable/personalLayer.ts`), the snapshot frame `calendar_personal` on the
self thread and its receiving half in the MLS pipeline, the sealed copy and the sync (`personalLayerSync.ts`), the store
and its gestures (`personalLayerStore.svelte.ts`), the session identity (`occ` in the parser), the silent purge after a
read, the legacy entry, the re-seal and erase hooks.

**Remaining:**
- **The UI**, after the pinned-card change of the desktop click has merged (it rewrites the same components): hide or show
  from the pinned card and the phone sheet, a note field under the lesson, "Cours masques" and the subject colour picker in
  the Calendrier settings, "Ajouter un creneau", Paraglide fr and en in the "tu" voice, and `applyLayer` applied in the views.
  The subject colours themselves come with the 1.12.1 automatic colours (this layer stores the override by subject key).
- **Adversarial review of the MLS-touching part** (`canari-deep-reviewer`): the handler branch, the carrier, the snapshot rules.
- **Reading owed - two devices:** a hide, a note and an own slot made on the Mi 9T appear on the iPhone and the web, a device
  added afterwards receives the layer from its first opening, and a note on a session the school removed disappears silently
  after the next read.
