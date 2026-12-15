## P2 - Reading owed - group notification shows the group's picture

target: 1.10.3
reading-bucket: E
reading-when: next-alpha
reading-fixtures: bench Mi 9T with the alpha installed, a group with a picture, a message sent by another member while the app is closed
reading-procedure: open the app once so the group pictures are stated (any group, recent or not, with share suggestions on or off), close it, send a message from another member; PASS = the notification's header circle is the group's picture (initials of the title if the picture was never cached) and the message line shows the sender's face; a second message from a different member leaves the header unchanged.

**Built** (this pull request, [sharing](../frontend/sharing.md)): the group's conversation shortcut takes the group's own picture from the page's per-group picture statement, never the sender's, and carries no Person. The Android JVM tests pin the choice; the reading closes it on a device. Delete this entry the day it passes.
