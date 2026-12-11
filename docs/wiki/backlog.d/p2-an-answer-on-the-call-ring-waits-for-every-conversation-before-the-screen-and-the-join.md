## P2 - Reading owed - An answer on the call ring waited for every conversation's catch-up before the screen and the join (2026-11-28)

target: 1.10.1
reading-bucket: E
reading-also: D
reading-when: now
reading-fixtures: iPhone 12 (+ Mi 9T for the hang-up), seat W2 --fake-media
reading-procedure: iPhone app in the BACKGROUND with a backlog queued, seat calls, answer on the CallKit ring; PASS = "[CallAccept] timing: call screen shown as full screen" in about 1 s and "[Call] timing: group ... current (epoch-reached)" before "[QUEUE] Drain complete". Hang up on the connecting screen before the join (both phones); PASS = screen closes at once, "hangup notice of ... held until its group is proven current", then the seat's call ends.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11, iPhone 12 `1.10.1-alpha.3` on dev ([verdicts](../device-readings-1-10-1-iphone.md)): the answer half PASSES (app in the background, a web seat called, answered on the CallKit ring: "call screen shown as full screen" 899 ms after the native tap, "group ... current (epoch-reached)" before "[QUEUE] Drain complete"; the backlog was one frame, so the ordering is read on a small queue). The hang-up half is NOT read: it needs the Mi 9T ("both phones") and a tap on the iPhone landed after the join. Still owed: the hang-up before the join._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**Built for 1.8.4 and tested in vitest, never run on a device - the reading below closes it** ([calls](../frontend/modules/calls.md#the-answer-joins-on-its-own-group-184-2026-11-28); owner decision of 2026-11-28). On the owner's Android 1.8.2, an answer on the ring of a resumed phone waited 10.7 s for the catch-up of every conversation before the call screen and the join; the screen now shows at once and the keys and the "answered" notice wait only for the call's own group at the server's epoch, that group leading the drain.

**The reading, on the Mi 9T and the iPhone 12, on a pre-release carrying this:** with a backlog of other conversations' messages queued (the phone in the background a while, messages sent to it meanwhile), call it and answer on the native ring (app killed, and app in the background). Read in the exported log:

- `[CallAccept] timing: call screen shown as full screen` (or `as banner` behind the PIN) - the screen in about a second, before the conversation's messages finish;
- `[Call] timing: group ... current (epoch-reached) after N ms` - in well under the drain's `[QUEUE] Drain complete` time, with no `AHEAD of the server` or `could not be read` line, no pull asked by the wait (`a pull is asked for it`), and never `call=... not joined` (an answer of the wait: behind, ahead, not held, epoch unknown);
- `[CallAccept] timing: joined the room` and the `E2E proven` line's suffix against the 10.7 s + 2.3 s of 1.8.2;
- a hang-up on the connecting screen before the join: the screen closes at once, `hangup notice of ... held until its group is proven current` then the notice sent, the caller's call ended.

_2026-12-03: the one chain left in code - the wait's own pull (`pullForGroup`) resolved at the whole drain, never at its listing - is cut in 1.8.6 and read PASS on a device on `1.8.7-alpha.2` ([reading](../device-verification.md#the-mi-9t-and-web-readings-of-2026-12-04-187-alpha2-the-call-wait-reads-the-server-epoch-the-back-link-after-a-share))._

**Reading 2026-12-04, `1.8.7-alpha.3`, iPhone 12 (app killed): PASS for the answer from a dead app** ([evidence](../device-verification.md#the-iphone-12-and-mi-9t-readings-of-2026-12-04-187-alpha3-the-call-answered-cold-the-back-link-the-dead-app-pushes)).
The seat W2 (fake media) called the phone's account, the app ended with `terminate`; the CallKit ring
came, the accept tapped on the full-screen ring: `pending accept recorded ... 966 ms after the native tap`,
`call screen shown as full screen (987 ms)`, `the setup starts (1039 ms)`, `[Call] timing: group ...
current (epoch-reached) after 1355 ms`, keys 2324 ms, `joined the room (2978 ms)`, `E2E proven ...
(connect_ms=2545) (3514 ms after the native tap)`; no `AHEAD`, `could not be read`, `CallGroup*Error` or
`a pull is asked for it` line, and the seat read "Appel connecté". Against `1.8.2`'s 10.7 s + 2.3 s the
answer is 3.5 s. **Still owed on the iPhone:** the answer with the app in the BACKGROUND and the
hang-up on the connecting screen. **Rig note:** a tap on the CallKit banner's check mark only expands
it to the full-screen ring when the phone is awake; the accept is the blue button at the bottom right
(point 312,730), and two earlier tries of the sitting never answered for that reason (the seat read
"Appel annulé").

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. iPhone 12 on the latest pre-release: queue a backlog of other conversations' messages (the app in the background, a web seat sending to the phone's account), the seat then calls it; answer on the CallKit ring with the APP IN THE BACKGROUND (not terminated).
2. Read the exported log for the same timing lines as the dead-app reading: `[CallAccept] timing: call screen shown as full screen`, `[Call] timing: group ... current (epoch-reached) after N ms`, `joined the room`, `E2E proven`. PASS: the screen in about a second, the group current well before `[QUEUE] Drain complete`, no `AHEAD`, `could not be read` or `not joined` line.
3. Hang-up on the connecting screen before the join: the seat calls, answer, hang up at once. PASS: the screen closes at once, the log reads `hangup notice of ... held until its group is proven current`, then the notice is sent and the seat's call ended.
4. Rig note: the accept is the blue button at the bottom right of the full-screen ring, the phone awake.
