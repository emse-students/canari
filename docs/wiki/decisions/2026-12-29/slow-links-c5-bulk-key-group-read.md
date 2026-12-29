# The key-group reads of a cold boot are one bulk request, and a bulk answer never decides a removal (2026-12-29)

**Decision (lead, reversible):** build C5 of the weak-network audit as `GET /api/channels/workspaces/key-group-reads`:
per community `{ groupRef, members, revokedLeaves }`, the client falling back to the per-community routes on an
older server (a dated shim in [legacy-compatibility](../../legacy-compatibility.md#2027-02-15---the-three-per-community-key-group-reads-for-a-server-without-key-group-reads-2026-12-29)).
A stale roster keeps today's behaviour: any destructive outcome (a stray user, a revoked leaf) is confirmed by running the
pass again on the live routes.

**Why.** A cold boot (the first pass of a process: the convergence record is session memory) read `members` then
`revoked-leaves` for each community, two serial levels each. The audit ranked it 6th, "2 RTT and ~3 requests per
community per boot" ([audit 3.10](../../frontend/weak-network-audit-2026-11-10.md#310-built-2026-12-29---c5-the-key-group-reads-of-a-cold-boot-are-one-request)).
`key-group-versions` already spares a converged resume, so the bulk read is asked only by a pass that actually runs.

**Options refused.** Carrying the key group's reference with the GroupInfo: the join reads it after MLS is ready (the
GRP-4 order) and the GroupInfo is the capability to external-join. Asking the bulk read at load start: a resume
whose communities all skip would pay it for nothing. Trusting the bulk roster for a removal: it is read before the
pass's tree read.

**Charter.** Principle 2 (the essential is never lost): no removal is decided from an older answer. Principle 7
(simplicity): one reader behind both revocation routes.

**To reopen:** a reading showing the confirming pass runs on most boots (the bulk answer is then stale by design,
and the saving is gone).
