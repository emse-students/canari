# Calls: the E2E path rules, and the media diagnostics

Part of the [calls module](calls.md). Two things live here: the ordering rules that keep every media frame
inside the E2E transform (and the checks that END a call that escapes it), and the diagnostics that tell a
phone's audio fault from a key fault.

## The Chromium bypass

**Chromium decides at the end of the task that CREATED a sender or transceiver: with no transform assigned by
then, it is SHORT-CIRCUITED for good.** A transform assigned later still gets its `rtctransform` event, the
worker counts a transformer, `sender.transform` reads back set, and nothing is ever handed to it (Mi 9T WebView
`Chrome/152` and desktop Chrome 155: assigned synchronously or in a microtask, frames flow; after a
`setTimeout(0)`, a worker round trip, or `setLocalDescription`, 0 frames and packets flow in clear). WebKit has
no such short-circuit. Clean audio is therefore never evidence of E2E, and a "noisy" call was the iPhone's
ciphertext fed to a Chromium decoder that was bypassing its receiver transform.

**The rules (primary path):**
1. `setupEncryption` puts the key INTO the worker (`ensureWorkerKeyReady`, logged `E2E worker holds the call
   key`) before signalling is joined, so before any track exists.
2. `attachSenderTransform` / `attachReceiverTransform` are SYNCHRONOUS and THROW when the worker holds no key
   (`keyedWorker`). `initPeerConnection` does `addTrack` and both transforms of its transceiver with nothing
   awaited between them; so does `toggleVideo` (and it removes the camera sender if an attach throws, before any
   negotiation carries it); `handleRemoteTrack` attaches a new m-line's receiver in the `ontrack` task.
3. **A transceiver the PEER's offer created is the same class**: Chromium decides when the transceiver is CREATED,
   by `setRemoteDescription` as by `addTrack`. `handleRemoteTrack` attaches the receiver AND the sender of that
   transceiver in the `ontrack` task, and `toggleVideo` always creates a FRESH transceiver (`addTransceiver`),
   never reusing the peer's (a reused bare sender sent clear while the screen kept its claim).
4. The fake worker in `CallService.p2p.test.ts` answers `keyReady` in a TASK of its own and the fake sender
   records a transform assigned after its creating task (`late`): the old code fails it. The audio rig rows
   `fault-transform-late` (must fail `transform-in-path`, tx=0 rx=0), `late-reuse` (PASS),
   `fault-reuse-bare-sender` (silence) pin the engine side.

**No claim without evidence, and no call around the worker:**
- `CallService.e2eProven` is `true` only once this call's worker posted `encryptOk` AND `decryptOk`. The screen
  shows "Appel chiffre de bout en bout" on that store and "Verification du chiffrement..." until then
  (`CallOverlay`, `call_e2e_verifying`).
- From the 5 s report on, `checkE2eInPath` reads RTP packet counts (`rtpPacketCounts`) against the worker's frames
  (`e2eBypassedSides`): packets sent with no sender frame, or received with no receiver frame, judged against the
  PREVIOUS check's packets, is media around the worker: `ERROR E2E path check: media flowed AROUND the transform
  on ...` and the call ENDS with `CallE2eBypassedError` (`call_e2e_bypassed`). A worker that does not answer, or
  stats that cannot be read, WITHDRAWS the claim (`WARN E2E claim withdrawn`): what cannot be read cannot be
  verified. The silent worker's ERROR is logged once per silence; frame evidence alone (`inPath`) does not bring
  the claim back, only an answered, conclusive check does. A PROOF from two counters, not a deadline.
- **Per kind and per peer connection**: each transform carries its connection's `epoch` (`transformEpoch`, never
  reset); the worker counts frames as `<epoch>|<side>|<kind>` (`framesInBy`) and posts `inPath` once per
  transformer on its first frame. A kind is a bypass only if it had packets at check N-1 and still no frame at
  check N, current epoch only. **Packets before frames in the SAME check is not enough**: a video frame reaches
  the receiver transform only once all its packets are in, so a healthy call checked early would have ended. A
  kind with packets and no frame and no earlier reading is too YOUNG: re-checked, never judged. The check runs 5 s
  after each connection's first `connected`, after the camera is added, and after a new remote m-line
  (`scheduleE2ePathCheck`). A rebuilt connection (`onPeerReady` for a replaced device) resets evidence and check;
  older-epoch or another call's evidence lends nothing. A transform that cannot attach ends the call with a typed
  `CallE2eSetupError` (`call_e2e_setup_failed`), never "connection lost".
- **When the check may not conclude**: zero packets of a kind is no leak and no proof. A pending check KEEPS its
  deadline (a later trigger only adds its reason). `inconclusiveMedia` lists what could not be judged (an m-line not
  negotiated yet, a negotiated direction whose kind carried no packet, a kind with packets and no frame yet) and
  re-arms the check (`CALL_E2E_PATH_RECHECKS`, a budget BY COUNT, one log line per CHANGE). Past the budget: WARN and
  WITHDRAW the claim; the next event that starts media re-checks with a fresh budget (`recheckE2eOnMediaStart`:
  signalling back to `stable`, a remote track unmuting, or ANY local track unmuting). A check that lists `carried
  packets, no frame yet` ALWAYS schedules its next check OUTSIDE the budget (that verdict is one check away). **A
  healthy call LOSES the claim by design**: a negotiated camera the OS keeps muted sends nothing, so after 6
  re-checks (about 35 s) the screen returns to "Verification..." until video starts; nothing ends, nothing was
  verified. A check whose connection was replaced while it waited is dropped before anything else. A rebuild also
  resets `e2eReportFired`.
- Keyed per KIND, not per m-line (a transform does not know its `mid`; the app carries at most one media m-line per
  kind and direction). **Two limits of cumulative per-kind counts**: a second m-line of the same kind (two cameras,
  a screen share sent as video) would let one fed transform mask a short-circuited one (keying by `mid` is owed that
  day); padding or probe packets count in `packetsSent` with no frame behind them (unmeasured: a call whose only
  video packets are probes could read `carried packets, no frame yet`, and with probes and no frame two checks
  running would be accused).
- Reports name the connection they judge (`frames in ... (peer connection N)`); `ontrack` names the side that threw;
  an offer-created sender it arms logs `armed, no track yet`.

## The worker report

The worker counts every frame each side is handed BEFORE anything can drop or throw, and answers `{ type: 'report'
}` from its `onmessage`. `CallService` asks 5 s after the first `connected` and at the end (before the worker is
terminated) and logs ONE line each (`utils/callE2eReport.ts`):

```
[Call] E2E worker report (5 s after connected): transformers sender=1 receiver=1 | frames in sender=250 receiver=251 | encrypted audio=250 video=0 | decrypted audio=249 video=0 | decrypt-failed=0 short=2 (empty 2) no-key=0 not-opus sender=0 receiver=0 double=0 | engine=Chrome/152 attr sender=native receiver=native
```

- It starts `ERROR` when a side has no transformer or no frame, or when non-Opus audio crossed. A missing NATIVE
  `transform` attribute is a fact, not a verdict: with a side at 0 frames it joins the `ERROR`; with both sides fed
  it is a note.
- "No frame" is judged at the end of a call ONLY if the 5 s report ran (decided by which report ran, not a clock).
  The end line carries the call id; no answer within 1.5 s is its own `ERROR ... the worker did not answer`; a call
  that never connected owes no report. A receiver frame shorter than an IV is counted in `short=` (empty ones
  without a line, a non-empty one named).
- **The Opus witness** (`utils/opusPacket.ts`, RFC 6716 R1-R7): the worker checks every plaintext audio payload on
  the sender BEFORE it encrypts and on the receiver AFTER it decrypts, and on a failing receiver payload tries to
  decrypt AGAIN (success proves the sender encrypted twice). It forwards everything unchanged (a witness, not a
  filter). Lines: `ERROR E2E sender: audio payload is not an Opus packet (N so far; len= toc= pt=)`, `ERROR E2E
  receiver: ...` with no sender line on the other device, `ERROR E2E receiver: audio frames decrypt TWICE`. Empty
  frames (DTX) and any frame whose metadata does not NAME `audio/opus` are exempt (a WebKit sender with no
  `mimeType` gives no sender line, which then proves nothing: read the Chromium receiver). A throwing
  `getMetadata()` is a worker `warn` and costs no frame. The sender-shape line (`E2E sender audio #N ... own-iv=
  repeated-ts= not-opus=`) and the `audio send=<mime> pt=` line 3 s after `connected` name what each direction is
  bound to.
- Reading it: `transformers sender=0|receiver=0` = the engine never handed that side's transformer; transformers 1
  with `frames in` 0 = media flows around it; `the worker did not answer` = once a transform is attached nothing the
  worker posts reaches the page; a wrong key gives SILENCE (every frame dropped), ciphertext or a double encryption
  fed to the decoder gives noise (about 53 % concealed, full-scale samples, half the frames rejected).

Desktop counterpart: `tools/cross-client-harness/callpeer.mjs` starts a harness profile with a fake microphone,
tracks the page's peer connections, dials or accepts, prints the receiver's concealed %, loss, jitter and codec
every 5 s and writes the `[Call]` lines to a JSON file
([README](../../../../tools/cross-client-harness/README.md#callpeermjs---a-desktop-chrome-as-the-other-end-of-a-phone-call)).

## Audio quality, as the rig measures it

The rig [`tools/call-audio-fidelity`](../../../../tools/call-audio-fidelity/README.md) runs two headless Chrome
processes with a fake microphone playing a known 12 s reference through the app's IMPORTED capture constraints,
sender parameters and E2E worker, in `CallService`'s order, and scores the decoded audio and every decrypted
payload (a 32-bit FNV-1a hash and length lookup among the payloads the other side encoded). `bun
tools/call-audio-fidelity/rig.mjs` (about 45 s a row), `--reanalyze <dir>` re-scores saved recordings, `bun test
tools/call-audio-fidelity` self-tests the metrics (in `make test-ci-scripts`). It FAILS a row whose log carries an
`opusInvalid` or `doubleEncrypted` line, an E2E row whose sender or receiver transform saw no frame
(`transform-in-path`), and a row with a transform attached late.

What it established (Chrome 155 to 155, loopback):
- The app's own path does not corrupt audio: every decrypted payload matches an encoded one, output correlates
  0.94-0.98 with the reference (clean, 5 % loss, RED, DTX, a new m-line); the E2E transform costs nothing
  measurable.
- Chrome's voice chain (`echoCancellation`, `noiseSuppression`, `autoGainControl`) sets the band (a sweep falls 10
  dB by 10.4 kHz and one ~170 ms onset after a pause is gated; 19.5 kHz with processing off): standard, not a
  defect. Opus concealment clips under loss (not gated on lossy rows).
- **DTX and E2E**: with `usedtx=1` Chrome hands the sender transform 0-byte frames in every pause and the worker
  encrypts them into 28-byte packets, so DTX would save nothing under E2E; the app does not negotiate DTX.
- Every rig row runs `host/udp` on loopback: nothing exercises TURN.

## Native lines of a call on Android, explained

`TURN CreatePermission error response` (`code=403` and `code=600`, about 30 a call): Cloudflare refusing to relay to
a private IPv4 or IPv6 peer that could never carry media, and `600` is libwebrtc's value for an error response with
no `ERROR-CODE`; libwebrtc asks a permission for every pair of a local relay candidate with a remote candidate, drops
the pair on the refusal, no selected pair was ever among them, none appear when both ends relay, and a refused
permission relays nothing so it costs nothing on the meter. **Nothing to change on the server**: no setting removes
the pairs without removing a path (`iceTransportPolicy: 'relay'` would bill every call; dropping private host
candidates would lose the LAN direct path). The web seat prints only `ICE candidate error ... code=701` because
`CreatePermission` refusals are libwebrtc's own log, which a page never sees. `stun_port.cc Binding request timed
out` on a connected call, and `AppOps: attributionTag  not declared in manifest` (the system's audio service,
[mobile](../mobile.md#appops-attributiontag--not-declared-in-manifest-is-the-systems-audio-service-not-this-app-2026-12-05)),
are not the call code.

## Noise suppression (RNNoise)

The call microphone can go through RNNoise with an in-call switch (the top-row `AudioLines` button of `CallOverlay`,
hidden where the pipeline could not be built). **It ships OFF by default** (owner, 2026-11-01,
`CALL_NOISE_SUPPRESSION_DEFAULT = false`): it goes back to ON only after the OWNER listens to a real call with it on
and likes it, because the gated clean-speech rig row fails (on the synthetic reference RNNoise cuts the high band,
gates syllables and doubles the spectral distance, while lowering a steady background by 25 dB; the reference is
synthetic and RNNoise was trained on real voices, so the verdict is a listening, not a number). Another model (GTCRN,
Speex) could be measured on the same rows.

- OFF builds nothing: no AudioContext, no worklet, no wasm fetched until the first ON of the call
  (`CallMicSwitch.ensurePipeline`, one build per call, inside the tap); `[CALL_REPORT] ns=off` is the ordinary value.
- Mechanism (`utils/callNoiseSuppression.ts`): raw capture -> MediaStreamSource -> AudioWorkletNode
  (`workers/rnnoise.worklet.ts`) -> MediaStreamDestination in a 48 kHz AudioContext; RNNoise is xiph's (BSD-3), compiled
  by `simple-rnnoise-wasm` (MIT, pinned `1.1.0`, bundled by Vite as an asset of the app's origin, no CDN); the wasm
  buffers 128-sample quanta into RNNoise's 480-sample frames (~10.7 ms added). The capture keeps the browser's echo
  canceller, so RNNoise runs AFTER AEC. **The call never waits for it**: `addTrack` takes the raw track and
  `CallMicSwitch` moves the SAME sender to the processed track with `replaceTrack` once the worklet PROVED it
  processes (`ready` after its first quantum) while its context runs; `replaceTrack` changes the track never the
  sender, so the E2E transform stays in the path and nothing renegotiates. One sender per leg in a group call.
- **Its lifetime is the call's, with no clock**: a build waiting on the worklet's `ready` is cancelled by the call's
  end (`CallMicSwitch.close` aborts its `AbortSignal`: it settles `cancelled` and closes context, worklet and source);
  switched OFF the context is SUSPENDED, switched ON it resumes inside the tap. `usable()` reads the context state,
  which an engine may report `running` while the worklet no longer processes, so each 10 s `[CALL_REPORT]` tick also
  reads the worklet's frame count: while the processed track is sent, a count that did not advance sends the raw
  capture again, `WARN noise suppression stopped processing`, counted in `ns_fallbacks`, `ns=unavailable` for the rest
  of the call.
- **The primary path failing is a signal**: no AudioWorklet or MediaStream destination, a refused context, a context
  not at 48 kHz, a worklet module or wasm that does not load, a worklet scope without WebAssembly: `[Call] WARN noise
  suppression unavailable (<cause>: <detail>) - the raw microphone is sent`, the call goes on. `[CALL_REPORT]` carries
  `ns=on|off|pending|unavailable` and `ns_fallbacks=<n>` (`pending` for a whole call is a worklet that never proved it
  ran); the end line `noise suppression end: ns= ns_fallbacks= frames= cost_ms_per_frame= realtime_pct=
  max_quantum_ms= clock=` (the worklet scope has no `performance`, so the clock is `Date.now()`). Cost read on
  phones: 0.5-1.3 ms per frame.
