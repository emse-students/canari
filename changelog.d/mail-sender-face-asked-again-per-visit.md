### Fixed - a Mail sender who joined Canari after the first lookup gets his face at the next mailbox visit

A "no member" answer used to be held until the app process died (days on Android); it is now dropped when a Mail screen opens or the app returns to the foreground, members already found stay. See [mail-client](docs/wiki/mail-client.md) (D13).
