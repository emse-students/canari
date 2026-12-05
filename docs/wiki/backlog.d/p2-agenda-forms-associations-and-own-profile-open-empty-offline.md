## P2 - the agenda, the forms list and a form to fill, the associations and the directory, and the reader's own profile open on nothing offline (2026-11-30)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.7 shipped._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 27, 30, 35, 38). None keeps a
stored copy: the agenda fetches by month range, a form is read per open, the associations sit in
`SharedCache` (memory, five minutes, gone at a restart) and `/profile/me` has no copy although `/profile/[id]` does.

**One mechanism fixes them**: the sealed `localCopyStore` slot the feed, the bell, the opened profiles
and the community list already use. Keep the last viewed agenda months, the questions of the forms
opened, "my associations" with the first page of the directory and the last details, and the reader's
own profile (the machinery of `profileCopies` exists). The fill page still needs the server for seat
holds, prices and the waitlist: it opens from the copy and says so before the send. A screen never
spins forever offline; that needs a measurement on the Mi 9T in airplane mode, which the audit did not
take.
