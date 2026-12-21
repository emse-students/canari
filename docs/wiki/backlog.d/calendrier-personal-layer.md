## P2 - Calendrier personal layer: adversarial review of the MLS part and a two-device reading

target: 1.12.2

The layer itself is built and merged (#5073, owner decision 2026-12-19: [decision](../decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md), [mechanism](../timetable.md#the-personal-layer-2026-12-19)). What is left:

- **Adversarial review of the MLS-touching part** (`canari-deep-reviewer`): the handler branch, the carrier, the snapshot rules.
- **Reading owed - two devices:** a hide, a note and an own slot made on the Mi 9T appear on the iPhone and the web, a device
  added afterwards receives the layer from its first opening, and a note on a session the school removed disappears silently
  after the next read.
