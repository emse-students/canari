### Fixed - the mailbox no longer says "the mail server does not answer" after the app was in the background

Every screen edge retires the mail connection, so the first call after a return (a notice's tap included) opens a fresh one; the native socket carries a TCP keepalive and, on Android, a user timeout, and "Réessayer" starts on a new connection instead of joining a call that never answered ([mail-client-transport](docs/wiki/mail-client-transport.md#a-connection-is-reused-only-while-its-liveness-is-followed-2026-11-30)).
