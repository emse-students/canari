### Fixed - the stored mail-mode hint is read at every launch

The hint was read through an import cycle before its list of modes existed, so every launch logged it as unreadable and a cold start with no network never showed the Mail tab from it; it now reads from a module with no imports. [mail-client](docs/wiki/mail-client.md)
