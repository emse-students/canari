### Changed - the school mail address is never typed: locked when known, activated from the feed when not

The Mail sign-in shows the MiConnect address as fixed text and asks only for the password. An account signed in before the claim has no Mail tab; a feed card ("Activer") runs the MiConnect sign-in that stores the address. The list's 4005 error now carries the MiConnect link too, so the sentence is actionable; the tab appears right after the "Activer" sign-in with no restart, an empty claim or a failed start is said on the card, and a restore keeps the device's address ([mail client](docs/wiki/mail-client-transport.md#the-activation-card-owner-2026-12-08)).

### Fixed - a reload no longer flashes the Mail sign-in before signing in by itself

A remembered mailbox now counts as a known address and, while its resume is owed or in flight (`MailSession.resumeOwed`), the screen shows a loading state: the form appears only once nothing is remembered or the password was refused ([mail client](docs/wiki/mail-client-transport.md#the-activation-card-owner-2026-12-08)).
