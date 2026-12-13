### Fixed - a phone that joins a new group while the app is closed learns the group's name

The visible `memberAdded` frame, the one frame a closed app decrypts in its own epoch, now carries the group's name. The native push decrypt keeps it as a provisional name, taken only for a group the app has never seen and replaced by any real statement or by the app's own word, so the join banner is titled with the group's name instead of its members' first names ([sealed names](docs/wiki/protocols/sealed-names.md)).
