## P2 - the forms list and a form to fill, the associations and the directory open on nothing offline (2026-11-30)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 27, 30, 35, 38). None keeps a
stored copy: the agenda fetches by month range, a form is read per open, the associations sit in
`SharedCache` (memory, five minutes, gone at a restart) and `/profile/me` has no copy although `/profile/[id]` does.

_2026-12-08: the agenda (27) and the reader's own profile (38) shipped on the shared primitive `lib/localCopies/lastAnswerCache.ts` ([offline](../offline.md#the-last-answer-cache-192)). Left: rows 30 and 35 below, which are to be built on that same primitive; and move `profileCopies.ts` (opened profiles, which predates it) onto `createLastAnswerCache`. The primitive recalls only after a `TransportFailureError` / `RequestDeadlineError`: a 5xx the server answered shows the error, not the copy (whether a 5xx should recall is open)._

**One mechanism fixes them**: the sealed `localCopyStore` slot the feed, the bell, the opened profiles
and the community list already use. Keep the last viewed agenda months, the questions of the forms
opened, "my associations" with the first page of the directory and the last details, and the reader's
own profile (the machinery of `profileCopies` exists). The fill page still needs the server for seat
holds, prices and the waitlist: it opens from the copy and says so before the send. A screen never
spins forever offline; that needs a measurement on the Mi 9T in airplane mode, which the audit did not
take.
