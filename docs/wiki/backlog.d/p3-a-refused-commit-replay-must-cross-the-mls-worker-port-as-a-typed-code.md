## P3 - A refused commit replay must cross the MLS worker port as a typed code, not as an `instanceof`

target: 1.10.2

`fetchCommitsSince` raises `NotAGroupMemberError` and the epoch-gap arm of `setupMessageHandler.ts` matches it with `instanceof` (`retireIfServerRecordsRemoval`, [ladder](../protocols/mls-recovery-ladder.md)). An error class does not cross a worker port (`MlsHostCallError.errorName`, `mlsHostPort.ts`): once the MLS client moves to the shared worker, the arm would see a `MlsHostCallError` and never ask the removal record, falling back silently to the gap ladder. **Owed**: classify it at the port as a typed code (carried in `refusal`), match on that in the arm, with a test through the port double. Found in the review of the 2026-12-13 batch A pull request.
