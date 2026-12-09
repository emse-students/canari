## The MiConnect sync in every service

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.10.0`)._

Canari now refreshes every field MiConnect holds, every 24 h, from MiConnect itself ([profiles-and-access](../profiles-and-access.md#the-miconnect-profile-sync-every-24-h-from-boot-owner-2026-12-08)): MiConnect is the single truth and wins on any difference (owner, 2026-12-08). Sky, MiGallery, Portail-etu and Le Cercle each keep their own copy of the profile and refresh it only at a sign-in, so an account that does not sign in drifts - a corrected name, a changed campus or cursus, a new Alumni link.

Do the same in each: a job (at boot, then every 24 h) reading the account from MiConnect with a read-only account, overwriting the local copy when it differs, never inventing a "left the school" signal (MiConnect has none), logging counts only (scanned, changed per field, unchanged, not found, errors; never an address or a name). Each repo's own chantier, its own pull request; this entry is the reminder and is deleted when the last of the four ships.
