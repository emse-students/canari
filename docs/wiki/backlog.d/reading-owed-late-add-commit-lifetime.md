## P2 - Reading owed - a stuck web tab recovers on the build that no longer refuses a late Add commit

target: 1.12.4

reading-bucket: E
reading-when: next-alpha
reading-procedure: On dev with the build carrying the vendored openmls patch, take a web tab whose group sits at an epoch behind its traffic with the log line `KeyPackageVerifyError(LifetimeError(Expired ...))` (or reproduce: add a member with a short-lived KeyPackage, let it elapse, open the group from a tab that has not read the commit). Load the fixed build: the next reconcile replays the missing epochs (`[GAP] replay`) with no rejoin, and the conversation shows its messages. PASS deletes this entry. A native device that hit the refusal on 0.9.1 may instead wait for the stuck-gap re-Welcome, see the page.

Page: [late-add-commit-lifetime](../protocols/late-add-commit-lifetime.md#the-stuck-member).
