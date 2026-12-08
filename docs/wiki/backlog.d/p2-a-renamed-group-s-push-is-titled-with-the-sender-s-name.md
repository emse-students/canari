## P2 - A renamed group's push notification is titled with the sender's name

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Seen on the Mi 9T reading of `1.8.6-alpha.1` (2026-12-03): after a test group was renamed, the push
notification of a message in it carried the SENDER's name as its title instead of the group's name.

**Built (2026-12-08):** a push that declares no `isGroup` is a group when the device holds its sealed
name; every native composer asks the device first and says `[GROUP_KIND]` when neither is known
([sealed names](../protocols/sealed-names.md)). Static analysis did not reproduce the exact path of the
2026-12-03 reading (that build predates slice C), so this is the structural cause found, not a proven
match for that observation.

Second path (declared `isGroup`, no held name): the members' label of a group whose only other member
is the sender is the sender's name; it is now dropped for the generic title, with a warn. The
server cannot send the kind itself when the row is unreadable (a uuid names DMs and groups alike).

**What remains:** a rename made while the app was closed leaves `group_names.json` stale until the app
opens (the native path applies no rename frame), so the title would be the old name, not the sender's.
Readings owed (Mi 9T AND iPhone, app killed): rename a group, including once while the app is closed,
send a message; the title is the group's current name, never the sender's, and no `[GROUP_KIND]` error
appears in logcat or the syslog. Delete this entry when both readings pass.
