### Changed - campuses and formations are data in the platform settings, and a person may hold several couples

The campus and formation lists no longer live in the code: the platform admin edits them in the platform settings (a
formation is attached to one or several campuses, every change journaled), the screen counts the profiles outside the
grid, and MiConnect's enrolment reads the grid from Canari at run time so an unattached couple cannot be chosen. A cursus
entry now carries its own campus, so one person can hold ISMIN at Gardanne and ICM at Saint-Etienne
([design](docs/wiki/spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24)). Two migrations are held for the
owner: the removal of the four couples that do not exist, and the per-entry campus backfill.
