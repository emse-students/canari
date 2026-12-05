## Reading owed - a group the list showed as a 1:1 comes back as a group (owner, iOS 1.8.5, 2026-12-03)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

**Built** ([chat](../frontend/modules/chat.md#a-group-held-as-a-11-is-re-typed-from-the-servers-isgroup-2026-12-03)):
the discovery sweep re-types a row held as a 1:1 when the server lists its group as a group, and the
boot merge no longer folds (and deletes on the server) such a row as a duplicate of the real 1:1 with
its first sender. Unit-tested; no device has read it.

**Closes with:** on the owner's iPhone, once the alpha carrying this is installed and opened (a
connection sweep has run), the entry that showed one person's name on an initials tile shows a group
title (its members' first names, or its name) on a group tile, opens on the group header, and its
group panel lists every member; the real 1:1 with that person is still there, with its photo and its
messages. The web log says `[DISCOVERY] <id>... held as a 1:1 but listed as a group by the server -
re-typed as a group` once, and never again on the next launch.
