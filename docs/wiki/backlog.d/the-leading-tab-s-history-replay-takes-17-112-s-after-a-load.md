## P2 - the leading tab's history replay takes 17-112 s after a load (owner web log `1.8.3`, 2026-11-28)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

After every load of the leading tab, phase 2 of the restore (`restoreConversations` in
`utils/chat/conversations.ts`: decrypt the stored pages and replay each conversation's remote
history, serialised, in one bulk-ingest window) runs between `[RESTORE] ... seeded - history follows`
and `[RESTORE] unread census`. In the owner's web log `1.8.3` (189 conversations) those two lines are
18 s apart (2026-11-27 13:59:35), 112 s (17:34:23), 17 s (2026-11-28 21:01:58), 23 s (21:09:33) and
42 s (21:42:03). Nothing said the duration: it was only the gap between two lines.

**Built in the pull request that filed this entry:** the census line now ends with
`the history replay of N conversation(s) took X ms on screen, Y ms hidden` (`startVisibleStopwatch`,
`utils/visibleClock.ts`), so the next log names the time and tells a hidden tab's throttling from
real work.

**Owed:** read that line on the next web log, then find where the time goes. The
`replayConversationHistory` calls are serial on purpose (one WASM client), so the levers are the
number of conversations replayed on a load (most have nothing new) and the round trip each one
costs. A replay with nothing to fetch should cost no request.
