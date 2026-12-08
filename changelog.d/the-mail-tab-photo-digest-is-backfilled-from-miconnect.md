### Fixed - a school sender's Canari photo shows for members who had not signed in since 1.9.0

The school-mail digest was written only at a sign-in, so 122 of 132 accounts with a mail class had none. A core-service job now asks MiConnect (read-only) for each such account's address, digests it and discards it; Canari still keeps no address ([mail-client D13](docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30)).
