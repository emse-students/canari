## Drop the legacy calendar_month_projects spaceId column (owner, 2026-12-16)

target: 1.12.1

Migration 218 moved the month-to-space link into `calendar_month_project_spaces` and left
`calendar_month_projects."spaceId"` nullable and unused, to keep 218 free of a DROP COLUMN (which
the migration hold would stop). Once 218 has shipped in a stable and the rollback window has
passed, drop the column in a held migration (owner approval line), and update the DOWN block and
the calendar wiki page. Delete this entry in that PR.
