## P2 - A renamed group's push notification is titled with the sender's name

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Seen on the Mi 9T reading of `1.8.6-alpha.1` (2026-12-03): after a test group was renamed, the push
notification of a message in it carried the SENDER's name as its title instead of the group's name.

**Built (2026-12-08):** a push that declares no `isGroup` is a group when the device holds its sealed
name; every native composer asks the device first and says `[GROUP_KIND]` when neither is known
([sealed names](../protocols/sealed-names.md)). Static analysis did not reproduce the exact path of the
2026-12-03 reading (that build predates slice C), so this is the structural cause found, not a proven
match for that observation.

**THE cause candidate, still open:** the native names copy (`group_names.json`) learns a group's name
and its renames only from the WebView (`store_group_names`), so a group named or renamed while the
app is closed has no copy or a stale one. With no copy a declared group is titled by its members'
label, which for a group whose only other member is the sender is the sender's name: the same label
the app list draws, kept so banner and list agree. What it needs: the native push decrypt (Rust, in
the MLS decrypt path, under the engine lock) must read a name-statement frame and write the sealed
copy. That is plaintext it already holds and involves no key handling, but it IS MLS-engine code, so
it needs its own reviewed entry and was not built here. The server cannot help: a uuid names DMs and
groups alike, so it cannot classify an unreadable row.

Readings owed (Mi 9T AND iPhone, app killed): rename a group, including once while the app is closed,
send a message; the title is the group's current name, never the sender's, and no `[GROUP_KIND]` error
appears in logcat or the syslog. Delete this entry when both readings pass.
