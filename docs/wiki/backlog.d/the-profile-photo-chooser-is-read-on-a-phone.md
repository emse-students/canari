## P2 - Reading owed - The profile-photo screen: "Aucune photo" and the return from MiGallery, read on dev and a phone

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: a dev account matched to MiGallery, one without a recognised photo
reading-procedure: "Choisir sur MiGallery" then back; PASS = the header shows the new photo without a reload, "Aucune photo" gives initials everywhere and no add-a-photo prompt, "Reprendre la photo de MiGallery" restores it, an unrecognised member reads how to turn recognition on. Web first, then once on a phone. If dev has no matched MiGallery account, that half is owner's-hand, considered passed.

_2026-12-12: items 2 and 3 PASS on dev web with an account that has no MiGallery match, see [verdicts](../device-readings-1-10-1-web-final.md); item 1 (the pick on MiGallery and the return) and the matched photo come back need a MiGallery-matched account, owner rule (a) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)). Left: the Mi 9T, items 1 and 4._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11: if dev has no MiGallery-matched account, that half is an owner's-hand reading, considered passed per the 2026-12-07 decision._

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
