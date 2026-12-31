## P2 - Named sends: run the whole send on the lock's one connection (no gate, no send_busy)

target: 1.12.6

A named send ([sealed group pictures](../protocols/sealed-group-pictures.md), the pull request that made every frame carry its messageId) holds its message's session advisory lock on a dedicated connection and runs the send's own queries (`sendFrame`: queue, append, receipt) on a SECOND one, so a send costs two connections and `NamedSendGate` (a third of `DB_POOL_MAX`) plus the 503 `send_busy` exist only to keep the pool from being taken whole.

Do it once: run `sendFrame`'s queries on the lock's own `queryRunner` (one connection per send, one transaction scope per step), so the gate, `NAMED_SEND_QUEUE_TIMEOUT_MS` and `send_busy` are deleted with their specs and the structural spec of `transaction-bodies.structure.spec.ts` keeps proving that no transaction body reaches the outer manager. Measure first, on dev, the pool use of an outbox flush of fifty texts after a restart, before and after.
