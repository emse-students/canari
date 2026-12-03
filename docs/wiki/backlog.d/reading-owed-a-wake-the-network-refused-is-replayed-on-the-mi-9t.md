## Reading owed - P1 - a wake-up push whose fetch could not reach the server becomes its message once the network is back, on the Mi 9T

target: 1.8.5

**Built (2026-12-03), verified by the JVM suite and by COMPILING only**
([mobile](../frontend/mobile.md#a-wake-up-push-the-network-refused-is-held-too-2026-12-03)): a wake
whose fetch failed in transport or while connecting is held in the held-frame store under one key, and
the `NetworkType.CONNECTED` job fetches it again and dispatches it as the full push. No test runs
WorkManager, the shade, Battery Saver or a real resolver.

**What closes it, on the bench Mi 9T, on the first pre-release that carries it** (production or dev
with `push_mode = wake`; the app in the background, a test account):

1. **Visible wake, network back.** Battery Saver ON. Airplane mode ON, then from another device send
   a DM to the bench account, then airplane mode OFF a few seconds later (FCM delivers the wake as the
   radio comes back, before the app's own requests resolve - if the fetch succeeds at once, repeat with
   a shorter gap). The exported log holds `[PUSH_WAKE] no response (phase=connecting)` ending in
   `net(restrictBackground=... active=... internet=... validated=...)`, then `fetch FAILED ...
   held for a replay once a network is back` and `hold: frame held for a replay group=wake`. Once the
   network is up: `doWork: replay UPGRADED group=wake`, the DM's real line in the shade, and the "could
   not be loaded" line GONE.
2. **Silent wake.** The same with a silent frame (a reaction or a mentions-only conversation that does
   not mention the account): `doWork: replay REPLAYED group=wake`, nothing drawn.
3. **The app opens first, online.** Same as 1, but open the app before the job runs and send it back:
   `doWork: replay DRAINED group=wake` and no second line for that DM.
4. **The diagnostics.** Read the `net(...)` fragment of item 1 with Battery Saver ON and OFF, and with
   Data Saver ON for Canari: say which of `restrictBackground` and `validated` moved. That reading
   settles Defect B (a DNS failure, or the OS withholding the network from a background app).
5. **`[PROCESS_EXIT]` once.** Across three starts after an exit is reported, the same
   `[PROCESS_EXIT] ... at <instant>` line appears ONCE in the exported log.
