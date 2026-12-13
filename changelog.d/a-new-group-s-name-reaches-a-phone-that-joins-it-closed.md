### Fixed - a phone that joins a new group while the app is closed learns the group's name

The visible `memberAdded` frame, the one frame a closed app decrypts in its own epoch, now carries the inviter's dated group name, and the native push decrypt reads it as a name statement, so the join banner is titled with the group's name instead of its members' first names ([sealed names](docs/wiki/protocols/sealed-names.md)).
