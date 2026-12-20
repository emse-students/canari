### Fixed - the unread-mentions integration spec no longer depends on the host's time zone

`channel_messages."createdAt"` is a bare timestamp in production (`baseline.sql`), read by node-pg in the process zone; on a non-UTC machine the spec asked the server to read past the newest message by the zone offset and tripped the log guard. The spec now pins PostgreSQL's session and the timestamp parser to UTC, as production runs. The server's bounding warning was right and is unchanged.
