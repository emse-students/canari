### Fixed - the unread-mentions integration spec no longer depends on the host's time zone

The spec built `channel_messages.createdAt` as a bare timestamp (not the `timestamptz` of production), so on a non-UTC machine it asked the server to read past the newest message and tripped the log guard. The server's bounding was right; the spec's schema now matches production.
