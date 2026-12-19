### Changed - three Android seams the bench could not read are now JVM tests

The quick reply's record-and-sweep sequence and the shortcut push's record-then-publish sequence moved into pure Kotlin (`InFlightSweep`, `ShortcutPushFlow`) so a test can kill the handler between the record and the decision, plant a record of another account, and flip the signed-in file during a push. No behaviour change ([mobile push](docs/wiki/durable-rules-mobile-push-and-notifications.md)).

The quick reply handler's own record-before, clear-after order now runs through `InFlightSweep.around` and is tested; that the receiver wraps the right block stays a reading of the code, as the receiver needs Android.
