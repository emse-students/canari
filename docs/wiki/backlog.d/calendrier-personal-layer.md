## P2 - Calendrier personal layer: adversarial review of the MLS part and a two-device reading

target: 1.12.3

The layer itself is built and merged (#5073, owner decision 2026-12-19: [decision](../decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md), [mechanism](../timetable.md#the-personal-layer-2026-12-19)). What is left:

- **Review done (2026-12-21):** the deep review found three blockers, fixed with their tests in the PR this line ships in: a read of the sealed copy records the text it read BEFORE opening it and a screen's reload runs through the same chain and Web Lock as a write; an answer that could not be sent marks the layer lost and flushes; the encode and the enqueue of a snapshot run under one cross-tab Web Lock.
- **Reading owed - two devices:** a hide, a note and an own slot made on the Mi 9T appear on the iPhone and the web, a device
  added afterwards receives the layer from its first opening, and a note on a session the school removed disappears silently
  after the next read.
