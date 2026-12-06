## P2 - the profile-photo chooser: MiGallery's routes deployed first, then read on dev and a phone

target: 1.9.1

Built 2026-12-06 (owner decision): a member chooses their Canari photo among the MiGallery photos where
they are recognised, cuts a square, or picks "Aucune photo" ([core-service](../services/core-service.md#the-avatar-choice-owner-2026-12-06)).
The Canari half ships with migration 043; the MiGallery half is a separate pull request (its three
read routes `avatar-candidates` and `avatar-crop`) and must be deployed to the estate first, or the
chooser answers "MiGallery ne repond pas" and nothing is stored.

**What closes it**, on dev with a real matched member and on the bench phone:
1. open the own profile, tap the camera: the grid lists the member's photos (thumbnails load);
2. pick one, move and resize the square (the face stays inside), save: the header face changes at once
   and the other screens on the next load of the app;
3. "Aucune photo": initials everywhere, and the "add a photo" prompt does not return;
4. "Photo automatique": MiGallery's own pick is back;
5. a member with face matching off sees the empty state and the MiGallery link.

Not owed to a human hand beyond the phone; the lead takes it the day the pre-release is installed.
