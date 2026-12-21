# DPIA - the MiGallery new-photos notice

Part of the [MiGallery DPIA](dpia-migallery-faces.md), split out for length. Register row C43
([register-of-processing](register-of-processing.md)); mechanism in
[migallery-notices](../migallery-notices.md). Written 2026-12-21; Canari's key was set on production the
same day.

## The flow

for every member with new face matches, whatever their Canari opt-in (which MiGallery cannot see), MiGallery sends Canari, per member (MiConnect sub), TWO COUNTS, both read from `face_matches` only (MiGallery `face-notices.ts`): `newPhotos`, the distinct visible matched assets not yet announced (not rejected, and `auto` or confirmed), and `toConfirm`, the `suggested` matches still pending. **Only the numbers leave MiGallery: no photo, no crop, no embedding, no face data, no distance.** Canari validates the counts and drops them (never stored or logged per person) and sends ONE fixed sentence in a content-free push. MiGallery keeps a ledger of (member, asset) pairs already announced, so no photo is announced twice; it is a pointer to an asset, not a template, and is erased with the member's withdrawal and with account deletion. A member without a current face-recognition consent (selfie, or the older `admin` and `legacy` origins until withdrawn) has no references, so no match, and MiGallery sends nothing about them; a withdrawal erases references, matches, the ledger and unsent numbers in one transaction. Bases: 6.1.f for the transmission (counts only), 6.1.a for the push (Canari's opt-in, off by default); Canari register row C43
