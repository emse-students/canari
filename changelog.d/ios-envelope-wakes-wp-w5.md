### Changed - the iPhone takes the content-free wake (DMs, groups, envelopes) once a stable carries it

The iOS app and its notification extension now fetch an envelope wake (`envelopeId`), draw it as the full push (thread, sound, one notification per post) and declare `wakeVersion` 2; a background launch no longer registers. Production already runs the wake switch, so the stable carrying this turns the wake on for every iPhone at its next registration, guarded by the iPhone reading owed against that version ([as built](docs/wiki/protocols/content-free-push-wp-w5.md)).
