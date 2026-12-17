### Added - mail: open what you attach, big files sent piece by piece, a reaction only once

A file of the message being written (or of a reopened draft) opens in the same viewer and saves through the same path as a received one; an upload goes by 256 KiB slices with real progress and a cross that stops it between two slices; a reaction already sent shows as sent and is never sent twice, even after the mail is reopened ([decision](docs/wiki/decisions/2026-12-16/mail-composer-follow-up.md)).

A reaction is also refused (fail closed) until a read has shown the mailbox returning message headers, so a list or newsletter is never offered one by mistake.
