## P2 - Reading owed - A call that never paired, and a ring for a call already hung up (2026-10-20)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: Mi 9T, iPhone 12, dev call-service docker log
reading-procedure: Make the Mi 9T chat socket a zombie (airplane ~60 s, screen on, restore until "4 pings without server response - closing zombie connection"), call the iPhone within 60 s and answer, x3; PASS = 0 stalls in 3. LATE-RING: Mi 9T offline, iPhone calls and hangs up after 3 s, restore; PASS = no stale full-screen ring and a new outgoing call is not refused busy. Export both logs and service lines before naming a cause; if not reproduced write "not reproduced".

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

CALL-PAIR-STALL and CALL-LATE-RING, met on the bench while measuring WP-C-BG-I, both after the
Mi 9T's chat socket had gone zombie ([device readings](../device-readings-2026-10.md#found-on-the-way-not-filed-against-wp-c-bg-i)).
Owed first: the dev `call-service` log of that minute (did the callee's `Join` arrive?) and the
iPhone's exported log, before any cause is named.

_2026-12-02: still a reading, nothing to build; the reading script is #4296 (see the calls wiki). Not reproduced or refuted on a current pre-release yet._

**No code is owed until the reading below names a cause** (a fix on the 2026-10-20 console excerpt alone would guess; the dev log of that minute is long rotated). The reading reproduces the trigger on a current pre-release, with BOTH logs taken at once.

**The reading, Mi 9T (caller) and iPhone 12 (callee), dev, on the pre-release:**

1. Make the Mi 9T's chat socket a zombie: app open, put the phone in airplane mode for a minute with the screen on, then restore the network. Wait for `[WS] 4 pings without server response - closing zombie connection` (or any reconnect line). Note the time.
2. Inside the 60 s that follow the reconnect, call the iPhone from the Mi 9T and answer on the iPhone. Read:
   - **PAIR-STALL**: on the Mi 9T, `call_answered` then `PeerReady` (pair), or the `1006` at +60 s (`signalling pair broken`). On the dev `call-service` (`docker logs`, the minute of the call): did the callee's `Join` arrive, and did the caller's `Join` arrive? If the callee's `Join` is absent, the fault is the iPhone's join (its log: the room-token request and the socket open); if both arrived, it is the pairing in the service.
   - Repeat 3 times; a pair that stalls once in three is the defect, none in three is "not reproduced on this build" (write that, close nothing).
3. **LATE-RING**: with the Mi 9T's socket zombie as in step 1 (still offline), call it from the iPhone, hang up on the iPhone after 3 s, restore the Mi 9T's network. Read on the Mi 9T: the invite and the hang-up arriving together, whether the full-screen ring appears or stays, and whether a new outgoing call is then refused as `busy (state=incoming ...)`.
4. Export both phones' logs and the service log lines; attach the excerpts here and name the cause (or the refutation) before any code.
