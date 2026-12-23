# The heal of the sealed names is automatic

Owner, 2026-12-23 (answer "Automatique", relayed by the lead). Charter principle 7 (simplicity) and
principle 1 (your messages are yours, and what names them is part of that), [principes](../../../principes.md).

**The question.** The mirrored heal ([page](../../protocols/sealed-names-mirrored-heal.md)) seals the
names that already exist, signed by an administrator's device. How does it start for an administrator?

**The decision.** By itself. When an administrator's device lists a community it manages, it seals the
scopes that have no record, once per account and community per app session, from the leader tab only,
one at a time, logged at every step. No button, no card, no message: a person has nothing to
understand.

**What was built first and replaced.** A button in the community settings ("Chiffrer les noms"),
chosen because the device signs what the server serves. It would have needed an administrator to tap
it in each of the 22 communities. It was removed the same day.

**What keeps the safety of the explicit step.** The record is labelled `mirrored` and the server
refuses it over an `authored` one (a race included); only a holder of the permission can write; a
scope with a record is never touched, so running it again costs one read; the reader refuses a row
whose stated origin differs from the signed one.

**The limit it accepts (trust on first use).** The healing administrator's device signs the plaintext the
server served to ITS read, so a hostile server could serve a doctored name to that one read and get it
signed as `mirrored`. A reader shows a `mirrored` record like an `authored` one, and an authored
rename always supersedes it. The server already held the name in clear before this step, so no
confidentiality is lost; what is not gained is proof that the sealed name is the one the community chose
until someone renames on purpose.
