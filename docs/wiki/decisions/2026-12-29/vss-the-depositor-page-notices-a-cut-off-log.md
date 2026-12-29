# VSS: the depositor's page notices a log served shorter or different (2026-12-29)

**Charter**: principle 1 (your messages are yours), then 2 (the essential is never lost),
[principes](../../../principes.md). Owner decision, recorded so it is not asked again.

**The depositor's app remembers the last entry it saw and warns discreetly when the server serves fewer or
another. Nothing is asked of the user.** It closes the gap "a missing tail is not detected" of
[vss-security-model](../../vss-security-model.md). No cryptographic design or signed format changes.

- Built: the check within a visit ([anonymous path](../../protocols/vss-dossiers-anonymous-path.md#the-depositors-page-notices-a-cut-off-log)).
- **Open question, parked**: the memory across visits is a record on the device, and
  [2026-12-19](../2026-12-19/vss-the-tracking-code-is-never-kept-on-the-phone.md) chose that nothing of a report is
  written there. Options: (A, recommended) keep one small record per dossier, an opaque hash of the dossier id
  with the count and the hash of the last entry, never the code, with a "forget on this device" action, and
  record in the 2026-12-19 decision that it is amended; (B) keep nothing, detection stays within a visit.
