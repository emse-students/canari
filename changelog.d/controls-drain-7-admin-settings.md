### Changed - the admin pages, the account settings and the minesweeper draw their controls with the shared components

Zone 7 of 8 of the controls drain: 53 hand-drawn buttons and fields in the admin pages (moderation, spaces, the map editor, Le Cercle, platform, status, storage), the backup and account-deletion fields and the minesweeper became `ui/Button` and `ui/Input`, so they share the app's 40px row, 8px corner and field edge ([controls](docs/wiki/frontend/controls.md), [entry](docs/wiki/backlog.d/ui-raw-controls-drain-to-zero.md)).
