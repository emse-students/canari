## P2 - Reading owed - The profile-photo screen: "Aucune photo" and the return from MiGallery, read on dev and a phone

target: 1.10.1

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-12-06 ([core-service](../services/core-service.md#the-avatar-choice-owner-2026-12-06)): the
camera on the own profile opens "Choisir sur MiGallery" (MiGallery's own picker) and "Aucune photo".
Migration 044 ships with it.

**What closes it**, on dev with a matched member and on the bench phone:
1. tap the camera, "Choisir sur MiGallery": MiGallery opens on "Mes photos"; pick a photo there, come
   back: the own header shows the new photo without a reload;
2. "Aucune photo": initials everywhere, and the add-a-photo prompt does not appear;
3. "Reprendre la photo de MiGallery": the gallery's photo is back;
4. a member with no recognised photo reads, in the prompt, how to turn recognition on.
