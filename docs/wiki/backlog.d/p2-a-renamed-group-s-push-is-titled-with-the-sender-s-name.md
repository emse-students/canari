## P2 - A renamed group's push notification is titled with the sender's name

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Seen on the Mi 9T reading of `1.8.6-alpha.1` (2026-12-03): after a test group was renamed, the push
notification of a message in it carried the SENDER's name as its title instead of the group's name.

The cause is not investigated. Candidates are the sealed group name not reaching the push path after a
rename, and the title falling back to the sender when the name is stale or absent on the device; neither
is verified.

What a fix must test, on Android AND on iOS: the notification title of a message in a group that was
renamed (both a rename seen while the app is running and one that happened while it was closed) is the
group's current name, never the sender's. A fallback to the sender is a signal, not a path: if the name
is unknown, that is logged at a level that accuses.
