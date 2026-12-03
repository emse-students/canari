### Fixed - a PIN change and a phone's resume no longer save a message's key step before the message itself

The device-key re-seal and the native resume's `live-ahead` write exported the MLS state outside the two rows-before-ratchet holds, so a kill right after could lose a message being stored; both now wait for those rows (the resume write is a full checkpoint, ledgers included) ([chat](docs/wiki/frontend/modules/chat.md#rows-before-ratchet-the-re-seal-and-the-resume-write-2026-12-02)).
