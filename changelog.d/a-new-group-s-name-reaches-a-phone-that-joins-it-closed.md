### Fixed - a phone that joins a new group while the app is closed learns the group's name

The visible `memberAdded` frame, the one frame a closed app decrypts in its own epoch, now carries the group's name, and the native push decrypt takes it as a provisional relayed name for a newcomer only (a group the app has never seen) (any real statement or the app's own word overrides it), so the join banner is titled with the group's name instead of its members' first names ([sealed names](docs/wiki/protocols/sealed-names.md)).
