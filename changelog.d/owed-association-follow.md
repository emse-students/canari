### Changed - following or unfollowing an association with no network is kept and sent later

The follow chip and the association page used to roll the tap back with "could not reach the server". The tap is now an
owed write (kind `association-follow`): it keeps the state you asked for, says it is kept, and is sent once at the
reconnect, a kill included ([offline](docs/wiki/offline-comment-writes-and-saved-copies.md)).
