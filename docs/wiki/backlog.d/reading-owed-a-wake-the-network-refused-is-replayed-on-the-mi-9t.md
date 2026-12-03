## Reading owed - P1 - a wake-up push whose fetch could not reach the server becomes its message once the network is back, on the Mi 9T

target: 1.8.6

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

**Built (2026-12-03), verified by the JVM suite and by COMPILING only**
([mobile](../frontend/mobile.md#a-wake-up-push-the-network-refused-is-held-too-2026-12-03)): a wake
whose fetch never started or got no answer is held in the held-frame store under one key, and is
re-arrived in passes (a probe, then two at a time, stopped at the first unanswered) by the
`NetworkType.CONNECTED` job, by any background push, and by a network-recovery watch (plus an
`UNMETERED` job under Data Saver). No test runs WorkManager, the shade, Battery Saver, the network
callback or a real resolver.

**What closes it, on the bench Mi 9T, on the first pre-release that carries it** (production or dev
with `push_mode = wake`; the app in the background, a test account):

1. **Visible wake, network back.** Battery Saver ON. Airplane mode ON, then from another device send
   a DM to the bench account, then airplane mode OFF a few seconds later (FCM delivers the wake as the
   radio comes back, before the app's own requests resolve - if the fetch succeeds at once, repeat with
   a shorter gap). The exported log holds `[PUSH_WAKE] no response (phase=connecting)` ending in
   `net(restrictBackground=... active=... internet=... validated=...)`, then `fetch FAILED ...
   held for a replay once a network is back` and `hold: frame held for a replay group=wake`. Once the
   network is up: `[PUSH_WAKE] replay pass source=<job|push|network> upgraded=1 ... stoppedAt=none` at
   INFO, the DM's real line in the shade ONCE, and the "could not be loaded" line GONE.
2. **Silent wake.** The same with a silent frame (a reaction or a mentions-only conversation that does
   not mention the account): the pass line with `replayed=1`, nothing drawn.
3. **The app opens first, online.** Same as 1, but open the app before the job runs and send it back:
   the pass line with `drained=1` (or `ended=1`) and no second line for that DM.
4. **The diagnostics.** Read the `net(...)` fragment of item 1 with Battery Saver ON and OFF, and with
   Data Saver ON for Canari: say which of `restrictBackground` and `validated` moved. That reading
   settles Defect B (a DNS failure, or the OS withholding the network from a background app).
5. **Data Saver.** Data Saver ON for Canari, on mobile data, a wake failing as in 1: the pass line
   at WARN with `stoppedAt=STILL_UNREACHABLE net(restrictBackground=ENABLED ...)`, the wake still held;
   then join a Wi-Fi network (or allow Canari in Data Saver): a pass with `source=network`,
   `source=data-saver` or `source=job` delivers the message.
6. **`[PROCESS_EXIT]` once.** Across three starts after an exit is reported, the same
   `[PROCESS_EXIT] ... at <instant>` line appears ONCE in the exported log.
