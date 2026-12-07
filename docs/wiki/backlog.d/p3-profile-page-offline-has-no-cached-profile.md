## P3 - offline, the profile page shows only "Impossible de charger le profil"

target: 1.9.1

Seen on the Mi 9T, `1.9.0-alpha.7`, 2026-12-07, network off: the avatar button (top right) opens a page that says only "Erreur - Impossible de charger le profil", with no cached profile. The profile the app already holds (name, avatar) should draw from the device and say it is the kept copy, as the mail does ([offline](../offline.md)). Also seen once in the same run, with low confidence and no cause found: the first offline composer tap after typing in the mail search box went to the search field.
