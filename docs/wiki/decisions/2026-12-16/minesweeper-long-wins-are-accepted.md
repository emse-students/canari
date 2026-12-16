# A ranked win may last up to six hours (finding, 2026-12-16)

"Demineur : Director's cut" is a win of more than two hours, but a win over two hours was NOT accepted end to end: the
submit DTO capped `claimedDurationMs` and each move's `t` at 7 200 000 ms, and both `movePacking.ts` (server and
client) refused a move time above it. The service itself accepts late submits (`now > expiresAt` is a warning, the
statuses open, played and expired are submittable). All three limits are now 21 600 000 ms (six hours; the varint wire
format is unchanged), tested in `movePacking.spec.ts` and the client `movePacking.test.ts`.

**Charter.** Principle 2 (the essential is never lost: a long honest win must not be refused), [principes](../../../principes.md).
