## P3 - Read which owner the stray `[TAURI] Couldn't find callback id` lines name

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

The 1.9.2 log of the owner's Mi 9T holds 20 of them, one new id each, on a page that never reloaded,
mostly right after entering /mail. The cause is not established from source (see
[mobile](../frontend/mobile.md#the-seven-lines-of-the-192-log-owners-mi-9t-2026-12-09)); the audit
line added next to each warning carries the id's age and the frames that registered it.

**Owed (lead, on the bench Mi 9T with a mailbox, or from the owner's next log):** enter /mail a few
times and read the `[TAURI] callback N was registered ... ms ago by ...` lines. Seconds old: a
channel unregistered while native still sends, so fix its close and make the native side drop
answers to it. Milliseconds old: a command answered twice, so find it. Delete this entry once the
line is gone or its owner fixed.
