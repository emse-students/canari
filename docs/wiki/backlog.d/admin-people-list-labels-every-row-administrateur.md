## P3 - The admin people list labels every row "Administrateur"

target: 1.12.1

Seen on dev while reading "Voir en tant que" (`1.12.1-alpha.1`, 2026-12-19): `/admin/people` shows the
"Administrateur" label on EVERY person's row, although dev has exactly two platform admins. The
"Administrateurs seulement" filter lists the right two, so the data is right and the row's label is
not reading it. Find what the row binds the label to, fix it, and pin it with a component test that
renders an admin and a non-admin row. Delete this entry in that pull request.
