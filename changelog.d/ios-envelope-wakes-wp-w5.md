### Changed - the iPhone takes the content-free envelope wake (inert until the push switch moves)

The iOS app and its notification extension now fetch an envelope wake (`envelopeId`), draw it as the full push (thread, sound, one notification per post) and declare `wakeVersion` 2; a background launch no longer registers. Nothing changes for users until the estate's push switch leaves `full` ([as built](docs/wiki/protocols/content-free-push-wp-w5.md)).
