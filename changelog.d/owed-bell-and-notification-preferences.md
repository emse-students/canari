### Changed - marking bell rows read and the notification choices with no network are kept and sent later

Rows you read in the bell, and the categories you switch in the notification settings, used to be lost (or the switch
snapped back) without a connection. They are now owed writes: the screen keeps your choice, says it is kept, and sends it
once at the reconnect, a kill included; only a refusal puts a switch back
([offline](docs/wiki/offline-comment-writes-and-saved-copies.md)).
