### Added - the signed-avatar gate is measured in a table that survives a deploy

Core-service now counts avatar requests per UTC day and per access class (signed, unsigned via nginx or direct, with origin) in `avatar_access_daily`, and `tools/read-only-sql/avatar-unsigned-streak.sql` prints the streak of days under 1 % that lifts phase 2. The container log it replaces was reset at every deploy ([sessions](docs/wiki/sessions.md#the-avatar-token)).
