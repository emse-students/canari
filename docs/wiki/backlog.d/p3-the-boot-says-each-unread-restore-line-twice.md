## P3 - the boot says each `[RESTORE] <id> unread N of M held` line twice

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Found during the web boot-restore reading of 2026-12-07
([sitting](../device-verification.md#the-web-readings-of-2026-12-07-190-alpha7-the-chain-lesson-under-the-gesture-chooser-tab-4-on-one-account)).
On a cold start, `bootUnreadCount` in `frontend/src/lib/utils/chat/conversations.ts` logs one debug line
for each active row that has unread messages. It is called twice per row: once over the stored page and
once after the replay. So every line appears twice, a few milliseconds apart (15 rows gave 30 lines).
Removed rows had the same problem, and it was fixed by counting them into the census line. The active
rows were left out of that fix.

**What closes it:** each row is logged once per boot, on the call whose count the badge keeps. A test
asserts one line per row over a boot that runs both calls.
