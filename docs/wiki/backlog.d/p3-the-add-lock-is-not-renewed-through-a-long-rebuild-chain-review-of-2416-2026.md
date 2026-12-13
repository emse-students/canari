## P3 - The add lock is not renewed through a long rebuild chain (review of #2416, 2026-10-25)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

An Add takes the server's add lock (`ADD_LOCK_TTL_SEC`, `apps/chat-delivery-service/src/utils/add-lock.ts`)
once, and nothing renews it while `rebuildOnRace` rebuilds. Each rebuild now adds round trips (the
confirmed tree, the premise re-reads), so a long chain can outlive the TTL, and a second Add could
take the lock while the first is still staging. Candidate fixes: renew the lock in each attempt, or
bound the chain by the TTL and surface `add-lock-busy`. Not built.

Re-read 2026-11-11 (batch 12): still real - no renewal exists and `ADD_LOCK_TTL_SEC` is 30. Re-read again 2026-12-11.

_2026-12-13, examined and left open (MEDIUM, not a P3 batch item): the server does not check the lock
at commit time, so renewing it needs a new route plus its push-controller twin. Bounding the chain
client-side by the TTL needs a clock (the 30 s is a server number), which the no-timer rule refuses.
The honest options are the server route (renew per rebuild attempt) or having the server answer
`add-lock-busy` on the commit itself._
