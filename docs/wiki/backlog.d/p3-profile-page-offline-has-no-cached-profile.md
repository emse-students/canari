## P3 - offline, the profile page shows only "Impossible de charger le profil"

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.1`, shipped)._

_2026-12-09: retargeted from `1.9.1` (shipped 2026-12-08)._

Seen on the Mi 9T, `1.9.0-alpha.7`, 2026-12-07, network off: the avatar button (top right) opens a page that says only "Erreur - Impossible de charger le profil", with no cached profile. The profile the app already holds (name, avatar) should draw from the device and say it is the kept copy, as the mail does ([offline](../offline.md)).