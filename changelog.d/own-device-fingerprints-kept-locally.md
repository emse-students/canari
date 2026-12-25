### Changed - the server can no longer hide a new device from you by lying about its age

Each device now keeps the key fingerprints of your own devices; once that record exists, a key it never kept alerts without asking the server anything, so a false or missing age, or an error, no longer silences it. Nothing changes for you, and the fingerprints sit in a collapsed expert block of the device list. A server that inserted a device before the record was first taken, or that withholds the adding commit, is not covered ([own-device fingerprints](docs/wiki/protocols/own-device-fingerprints.md)).
