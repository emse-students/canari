## P2 - A keyset pull cursor replaces OFFSET paging and the millisecond/microsecond mismatch

target: 1.12.0

The pull (`fetchMessages`, `pullPendingMessagesJson`) pages with `after=<createdAt as a JSON date>` (milliseconds) over a column that holds microseconds, and with OFFSET inside a request. 1.11.0 closes the visible defect by comparing the cursor at millisecond resolution (`date_trunc('milliseconds', q.createdAt) > :after`, [chat](../frontend/modules/chat.md#the-pull-cursor-is-milliseconds-the-column-is-microseconds-2026-12-14)); this entry removes the cause.

**Build.** A keyset cursor: `(createdAt at full resolution, id)` carried as one opaque token, the filter `(createdAt, id) > (:t, :id)`, and a composite index `(recipientId, deviceId, createdAt, id)` serving both the filter and the order. OFFSET paging goes away, with the "a page never ends inside a group of rows sharing one createdAt" rule that exists only because the cursor lost resolution.

**Known edge of the interim fix, which this removes.** A row committed into the cursor's own millisecond AFTER the page was served is not listed by the next page of that pull (the comparison is strict at millisecond resolution); the next pull picks it up. No row is lost, it waits one pull.

**Done when** a real-PostgreSQL spec pages a queue of microsecond-spaced rows with a tiny limit and lists each exactly once, and the client's `lastCreatedAt === afterCreatedAt` termination is replaced by the token's own end marker.
