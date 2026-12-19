### Changed - the unused single-space column of the agenda's month projects is dropped

Migration 235 removes `calendar_month_projects."spaceId"`, left unused since 218 moved the month-to-space link into its own table. It is a held migration and ships only with the owner's approval line ([calendar](docs/wiki/frontend/modules/calendar.md)).
