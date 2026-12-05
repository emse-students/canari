## Reading owed - P1 - a wake-up push whose fetch could not reach the server becomes its message once the network is back, on the Mi 9T

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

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

**2026-12-03, `1.8.6-alpha.1` (build `100800601`), Mi 9T on dev (`push_mode = wake`): items 1, 2, 3 and 6 PASS, item 4 PARTIAL, item 5 NOT TAKEN** ([sitting](../device-verification.md#the-mi-9t-readings-of-2026-12-03-186-alpha1-a-wake-or-a-push-the-network-refused-the-reaction-kept-the-smoke)). The radio was cut by a trigger ON the phone (`logcat -e "onMessageReceived: type=wake" -m 1` then airplane mode ON), because an airplane toggle from the workstation always let the fetch succeed (FCM delivers only once the radio is back). Item 1: `[PUSH_WAKE] no response (phase=awaiting-response): UnknownHostException net(restrictBackground=disabled active=false internet=? validated=?)`, `fetch FAILED queued=<id> stage=transport ... held for a replay once a network is back`, `hold: frame held for a replay group=g:wake held=1`; airplane OFF, then `[PUSH_WAKE] replay UPGRADED queued=<id> lineWithdrawn=true` and `[PUSH_WAKE] replay pass source=job upgraded=1 replayed=0 drained=0 ended=0 failed=0 kept=0 untried=0 stoppedAt=none` at `I`; the shade holds the DM's line once (`placeholder=false`), the not-loaded line `9995` gone. Item 2 (a reaction from the web seat): `fetch FAILED ... silent=true ... nothing drawn, held`, then `replay REPLAYED ... lineWithdrawn=false` and the pass line `replayed=1`, no `[PUSH_SHOW]`. Item 3: `takenOverByApp: 1 held frame(s) kept`, `handBack`, then the pass line `drained=1`, no line drawn for the DM. Item 6: four starts (an update, three `am force-stop` + launch) each logged ONE `[PROCESS_EXIT] the previous process ended at <instant>` for its own predecessor and none repeated an earlier instant (logcat; the in-app export was not read). **Item 4, PARTIAL:** only `restrictBackground` moved (`disabled` -> `ENABLED` with Data Saver ON); `validated` read `?` every time because airplane mode leaves no active network; **Battery Saver never engaged** - the phone is USB-powered and every `[PUSH_SHOW]` read `powerSave=false` with `low_power=1` - so Defect B (DNS or the OS withholding the network) is NOT settled by this sitting. Under Data Saver on Wi-Fi the replay delivered with `source=job`. **Item 5, NOT TAKEN:** the SIM reads `OUT_OF_SERVICE`, so there is no metered network for Data Saver to withhold. **Still owed:** item 4's Battery Saver half on battery power and a cut that is not airplane mode, and item 5 on mobile data.
