# Sounds - every sound the app emits, and the output it holds

**The rule: the app holds NO audio output when it is not playing something.** An output is opened
for a sound and released when that sound ends or when the app leaves the screen - by events
(`ended`, `visibilitychange`, `canari:foreground`), never by a timer.

## Why the rule exists (measured 2026-10-09)

A Pixel 6a on the store app `1.1.2`, read with `adb shell dumpsys audio`: the Canari process held
an AAudio output stream (usage `MEDIA`, mono 48 kHz) in state `started` **permanently** - in the
background too, while Android's cached-app freezer had the process frozen. When a push thawed it,
logcat printed `AudioTrack: restartIfDisabled(): releaseBuffer() track ... disabled due to previous
underrun, restarting`, and the user heard strange looping noises exactly as notifications arrived.
`adb shell appops set fr.emse.canari PLAY_AUDIO deny` stopped the noises while the native banners
still posted, which put the source in the WebView's own output, not in the notification channel.

The holder was the notification tones' `AudioContext`: built on the first tone, never suspended,
never closed. A running context renders silence for ever, so its platform stream stays `started`
whether anything is audible or not; freezing the process starves that stream, and thawing it
replays what the buffer held.

**Android's visibility API never changes in a backgrounded Tauri app**
([appForeground.ts](../../../frontend/src/lib/utils/appForeground.ts)), so "the app left the screen" is
ONE question with two sources: `visibilitychange` on web and desktop, the `canari:foreground` event
on Android. `onAppScreenChange` subscribes to both, and every release below uses it.

## The inventory

| Sound                                                 | Trigger                                                                                                                       | Output                                                                                              | Released                                                                                   |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| "Message" trill (palette A; the "mention" one when it names the reader) | A message from someone else lands where the reader can see it (`canSeeArrival`); otherwise the OS notification sounds instead | the shared tone context ([toneOutput.ts](../../../frontend/src/lib/utils/toneOutput.ts)) | suspended when its oscillator ends |
| "Send" trill (palette A) | The reader sends a message | same | same |
| "Read" trill (palette A) | Messages the reader wrote are marked read | same | same |
| "Mail" - three steps (palette A, 2026-12-09) | A new mail notice, when the mail tab is on screen (`notifyUnlessOnScreen`, [mailWatch](../../../frontend/src/lib/mail/mailWatch.svelte.ts)); otherwise the OS notice sounds | same, through `playAppSound` | same |
| "Comment" - ti-ti-rou | A new unread comment or reply row on my post or comment (`postNotifStore.load`, via `hasNewCommentRow`); a like, a new post or a follower stay silent | same | same |
| "Payment" - the long whistle | A Lydia payment I made is OBSERVED going unpaid to confirmed: `createPaymentReader` (the form page, which started the checkout), `pollPaymentReturn` (the success page and the guest receipt, only after an unpaid read in the same poll) and `ProductPurchaseButton.readPending`. An answer already paid on its first read (a reload of an old success page or receipt) is silent, and the shared read helpers never sound | same | same |
| "Confirm" - pi-rou | A form or a booking is validated (`routes/forms/[id]`, `BookingSheet`) | same | same |
| "Call end" - two descents | A call that had connected ends (`CallService`) | same, a `call`-class cue played AFTER the call gate is released | same |
| "Error" - the question | A toast of type `error` raised while the user's own gesture is still active (`navigator.userActivation.isActive`, in `showToast`), so a background failure is never a surprise noise | same | same |
| "Delivered" - pip-pip | An owed write kept after a failure is finally delivered (`owedWrites`), ONCE per flush sweep however many writes it delivered, only if the screen is visible | same | same |
| Incoming-call ring (Canari's ring "C1", two canaries, 5 s loop - [below](#the-incoming-ring---c1-owners-choice-2026-11-01)) | An incoming call rings in the open app ([calls](modules/calls-screen-and-sounds.md#the-incoming-ring-canaris-own-owner-2026-11-01)) | ANDROID: a native `MediaPlayer` on the RINGTONE stream (`CallRingPlayer.kt`, through `canariCall.ringStart`); elsewhere the shared tone output, the file `static/sounds/canari_ring.wav` looped by its own `AudioBufferSourceNode` ([callRing.ts](../../../frontend/src/lib/utils/callRing.ts)), as a `call` tone (exempt from the call gate) | at the answer, decline or end; on leaving the screen (Android hands the call to the native CallStyle ring; web, desktop and the iPhone's open app post ONE OS notification), restarted on return while the call still rings |
| The caller's ringback (a canary roll and two falling whistles, 4 s loop) | The caller's invite has left and nobody answered yet (`CallService.ringingOut`) | a looping `<audio>` beside the call's voice in `CallOverlay` ([callRingback.ts](../../../frontend/src/lib/utils/callRingback.ts)), the file `static/sounds/canari_ringback.wav` | paused at the transition that ends the ring, and with the overlay |
| Voice notes, audio attachments                        | The reader presses play                                                                                                       | an `<audio>` element, under [playbackArbiter](../../../frontend/src/lib/actions/playbackArbiter.ts) | paused by another media starting, and on leaving the screen on a native phone              |
| Post, reel, live and conversation videos; the reel review | Scrolled into view (muted, ambient) or opened (audible)                                                                       | `<video>` elements, same arbiter                                                                    | ambient ones paused on leaving the screen everywhere                                       |
| A call's remote audio                                 | A call in progress                                                                                                            | the hidden sink in `CallOverlay`                                                                    | unbound (`srcObject = null`) when it stops carrying the stream                             |
| None: the voice-note waveform decode                  | A voice note is drawn                                                                                                         | an `OfflineAudioContext` - renders to memory, opens no device                                       | -                                                                                          |
| None: the reel editor's render                        | Publishing an edited video reel                                                                                               | a muted `<video>` captured into a recorder                                                          | element unloaded and both capture streams stopped when the render ends, success or failure |

The OS notification sounds (channels `canari_messages_v3`, `canari_mentions_v3`,
`canari_calls_v3`, `canari_mail_v3`, `canari_comments`, `canari_forms_v2`) and CallKit's ring are posted by the platform and are not
the app's output.

**During a call every sound above but the call's own is silenced** (2026-10-31): one gate,
[callSoundGate.ts](../../../frontend/src/lib/utils/callSoundGate.ts), held from the ring (out or in)
to the end - see [calls](modules/calls-screen-and-sounds.md#the-apps-other-sounds-during-a-call), which also
covers the native notifications.

## The palette - "A - Gazouillis" (user's choice, 2026-10-09)

ONE unique sound per event, each a light canary-bird trill, high but soft: **message** (two rising
chirps), **mention** (three rising chirps and a falling tail), **reaction** (one tiny high chirp),
**send** (one rising chirp), **read** (one tiny falling chirp). The parameters are a faithful port of
the listening prototype the user chose from, and live in ONE file,
[soundPalette.ts](../../../frontend/src/lib/utils/soundPalette.ts), read by both renderers:

- **In-app**: `scoreSound(name, ctx, startAt)` schedules the voices dry (the room reverb is omitted
  on purpose: the output suspends on the last oscillator's `ended`, which would cut a tail) at the
  prototype's 0.6 master gain. The vibrato oscillators are returned too, so none outlives the
  suspend. A mention shares the message rate limit (600 ms). **There is no in-app reaction tone**:
  a reaction to one's own message is drawn as a system notification by the push or by the frame trigger,
  so that sound exists as the Android channel ([how a reaction notifies its author](mobile.md#how-a-reaction-notifies-its-author---the-one-account)).
- **Android**: `bun tools/notification-sounds/render.mjs` renders message, mention and reaction
  offline (seeded room reverb, 44.1 kHz mono WAV, one common gain so the loudest peaks at -3 dBFS and
  relative levels hold) into `gen/android/app/src/main/res/raw/canari_gazouillis_*.wav`; `--check`
  fails on drift (tolerating a rounding step across platforms), and `notificationSoundsDrift.test.ts` runs it in CI. Re-run it after ANY palette edit and commit the files.
- **Channel ids moved to `_v2`** (then `_v3`, below). A channel's sound is immutable once created, so
  `canari_messages`, `canari_mentions` and `canari_reactions` are deleted at startup
  (`CanariApplication.deleteSupersededChannels`, `canari_reactions_v3` too since 2026-12-27: a reaction is a silent line of the conversation banner) and the three sounding channels are re-created as
  `canari_*_v2` with the bundled file.
  The group summary stays silent (`setOnlyAlertOnce` + `GROUP_ALERT_CHILDREN`). Pinned by
  `notificationChannels.test.ts` and `soundPalette.test.ts`.
### A channel sound is stored by name, never by numeric id (2026-12-09)

- **The rule.** Android stores a channel's
  sound as a URI and never lets the app change it. The first builds wrote
  `android.resource://<pkg>/<R.raw id>`, a number frozen on the day the channel was created.
  Measured on the Mi 9T (1.9.2-alpha.1): the channels held `2131623936`-`2131623939` (`0x7f0e0000`+),
  but the APK's `raw` entries had moved to `0x7f0f0000`+ (the mail notifications added a `plurals`
  type before `raw`, 1.8.4), so `0x7f0e0000` was `plurals/mail_notif_summary_title`: every phone whose
  channels pre-date that build played the DEFAULT sound for messages, mentions, reactions and the call
  ring, and `canari_mail_v2` was created with no sound at all. The rule: **every channel URI is built
  by `ChannelSound.uri` (`sound/ChannelSound.kt`) as `android.resource://<pkg>/raw/<name>`** - no build
  renumbers a name - and `notificationChannels.test.ts` fails on any `R.raw.` or hand-written
  `android.resource://` in the Kotlin sources (`ChannelSoundTest` holds the helper). The four channels
  and the mail one moved to `_v3` (`canari_messages_v3`, `_mentions_`, `_reactions_`, `_calls_`,
  `canari_mail_v3`, which now plays the message trill); the `_v2` ones are read first, then deleted
  AFTER the new exist. What the user set is carried: importance if they changed it (`hasUserSetImportance`),
  vibration, lock-screen, badge, and the sound ONLY when it is the user's (None, or a sound of their own);
  our own resource URI (stale numeric) and the system default are NOT a choice (`ChannelSound.carry`),
  so they become the house sound. **A user who picked the system default sound on an old channel therefore gets the house trill:** Android reports a channel left on the default as the `content://settings/system/` URI, the very value it substitutes when our frozen numeric id stops resolving, so the two cannot be told apart. **`res/raw/keep.xml` (`tools:keep="@raw/canari_*"`) keeps the wavs in the release APK:** the sounds are named by string only and the shrinker would otherwise drop them; `notificationChannels.test.ts` asserts the pattern covers every raw name `ChannelSound.kt` declares, and `android.yml` asserts the built APK holds at least four wavs. The "override Do Not Disturb" grant cannot be carried, so the existing
  one-time re-grant ask covers the calls channel again. **At startup, once per process,
  `ChannelSoundAndroid.auditOnce` reads each channel's stored sound and WARNS `[CHANNEL_SOUND]` when it
  is a stale own id or the system default, or the raw name does not resolve** - it never re-creates
  (a sound cannot change), it makes the next needed migration visible in a log.

### Seven more gazouillis, and what stays silent (owner, 2026-12-09)

The owner chose seven sounds from a listening page: mail (B "Trois pas"), comment (C "Ti-ti-rou"),
payment (C "Le long sifflet"), confirm (C "Pi-rou"), call end (A "Deux descentes"), error (C
"L'interrogation") and delivered (B "Pip-pip"). Their parameters are in `soundPalette.ts`
(`GAZOUILLIS`); every in-app one plays through `playAppSound` ([appSound.ts](../../../frontend/src/lib/utils/appSound.ts)),
the ONE place that checks the Bruitages setting (`settings.soundsEnabled`), that the app is in view
(no sound in the background) and a 600 ms rate limit per name, then hands the score to `playTone`,
which already honours the call gate and the Android ringer. **The 600 ms cap is a presentation cap
only, never a dedupe**: a real duplicate is removed at its source (a payment sounds on the observed
transition only, a flush sounds once), the cap just keeps two distinct events from stacking trills.
The error sound has a second gate, `playErrorSoundForUserAction`, a HEURISTIC: it plays only while
the browser's transient user activation holds (a tap or key within about five seconds). A failure
that lands in the background within that window of an unrelated tap can still sound; an explicit
`userInitiated` flag from every call site of `showToast` was judged too wide a change for this pass.

- **OS notifications**: mail, comment and confirm also have a rendered WAV (`render.mjs`, `SHIPPED`).
  Android: `canari_mail_v3` plays it, the comment pushes (those carrying `commentId`) go to the new
  `canari_comments` channel and form and booking pushes to `canari_forms_v2` (the first forms channel
  was created silent and a sound cannot be added later; it is read for its importance and deleted,
  and its null sound is NOT carried as the user's "None"). iOS: the APNs `sound` and the local
  twins in `canari_push.mm` name the same files, which are in both Resources phases.
- **Kept silent, on purpose** (likes, new posts and followers were silent too until the owner's
  2026-12-13 choice, [below](#five-more-gazouillis-for-the-kinds-that-had-none-owner-2026-12-13)): a followed live starting, a Minesweeper win, a birthday and the agenda. A sound there would compete for the reader's attention for no reason they
  asked for (principle 3, your attention is not for sale), and a sound on everything makes the ones
  that matter (a message, a payment) indistinguishable (principle 2, the essential is never lost).
  The iPhone is silent for them too ([the owner decision](../decisions/2026-12-09/on-the-iphone-the-social-kinds-are-silent-as-on-android.md)):
  the APNs `sound` key is omitted (`internalApnsSound` in `push-payload.ts` answers `undefined`, never
  `"default"`) and the local twin in `canari_push.mm` posts an empty sound; the banner still shows.
- **A mention inside a comment shares the comment sound**; no separate one was chosen.
- **Left on the platform default**: a security alert the owner did not put on the list (the new-device notice has its own sound since 2026-12-13).
- Pinned by `soundPalette.test.ts`, `appSound.test.ts`, `toastErrorSound.test.ts`,
  `owedWrites.test.ts`, `postNotifStore.svelte.test.ts`, `notificationChannels.test.ts`,
  `iosNotificationSounds.test.ts` and `push-payload.spec.ts`.

### Five more gazouillis, for the kinds that had none (owner, 2026-12-13)

[The decision](../decisions/2026-12-13/house-sounds-chosen.md) supersedes item 6 of 2026-12-09 for new
posts and the social kinds: `post` (a new post or repost), `social` (a reaction to a post, a follow
request or its acceptance, a campus trend), `device` (a device added to the account), `sync` (the
pending-send nudge) and `reply` (a quick reply not sent). The agenda, lives, birthdays and bookings stay
silent. Android: four new channels (`canari_posts`, `canari_engagement`, `canari_device`,
`canari_sync`) carry the importance of the silent `canari_social`, which stays; the kind is chosen by
`SocialSoundKinds.kindOf` (pure, `SocialSoundKindsTest`). iOS: `internalApnsSound`, the local twin in
`canari_push.mm` and the extension name the files; `iosNotificationSounds.test.ts` compares the three
key lists. They are device sounds only (not in the in-app Bruitages list), so the Bruitages setting does not gate them: like every
OS notification sound they follow the notification channel and the phone's ringer. Non-goal: Android's
"reply not sent" shares the conversation banner, so it has no sound of its own.

### iOS channel files (2026-10-17)

- **The same three files, NOT copied.** The hand-maintained `project.pbxproj` has
  a `NotificationSounds` group pointing at the Android `res/raw`, and each file is in the Resources
  phase of BOTH the app and the extension - so the drift test above covers the iPhone too. The
  banner's sound is a FILE NAME: the APNs `sound` the delivery service writes
  (`IOS_NOTIFICATION_SOUND`, choice per push in [chat-delivery](../services/chat-delivery.md)), the
  local notifications `canari_push.mm` posts (message, mention, reaction), and the "mention" trill
  the extension sets after decrypting, the one fact the server cannot see. A name a build does not
  bundle plays the default, silently, so `iosNotificationSounds.test.ts` holds the four spellings
  and the two Resources phases together.

**Owed:** a listen on the Mi 9T and the Pixel (channels, after upgrade: the old entries gone, the new
ones sounding) and on a browser (the in-app trills against the prototype); on the iPhone 12, a DM, a
mention and a reaction each heard as its trill (a TestFlight build carrying the bundle), and the
bundle read from the archive's `CompileC`/`CpResource` log lines.

## The incoming ring - "C1" (owner's choice, 2026-11-01)

Canari rings with its OWN tone, on every surface. The owner heard five candidate renders and chose
**C1**: a melody on the G major pentatonic (G6 B6 D7 B6 A6 / G6 B6 A6 E6 G6, a grace trill into D7)
sung by a canary, and a second, softer canary a third below it, 15 ms late, the pair resolving on a G
chord. 96 BPM, 8 beats: ONE seamless loop of exactly 5.000 s.

- **One definition.** `RING_PHRASE` and `RING_PERIOD_S` in
  [soundPalette.ts](../../../frontend/src/lib/utils/soundPalette.ts), the same voice model as the
  trills. `render.mjs` renders it with the same synthesis and room, then FOLDS every sample past the
  loop's end (the cadence's room tail) back onto its start, so `loop` playback has no seam; peak
  -1 dBFS (a ring must carry across a room, on the RINGTONE stream). The render is byte-identical to
  the file the owner approved. The room convolution is done by FFT since this sound (five seconds of
  sustained notes; the direct sum took minutes) - the other files' `--check` still passes unchanged.
- **Three files, one rendering**, all under `--check` (`notificationSoundsDrift.test.ts`):
  `res/raw/canari_ring.wav` (the Android channel and the native in-app player),
  `static/sounds/canari_ring.wav` (the web page), and `gen/apple/CallSounds/canari_ring_callkit.wav`
  - five loops, 25 s, seamless and under the 30 s Apple allows a bundled sound - for CallKit's
  `ringtoneSound`, which repeats it. `soundPalette.test.ts` pins the loop's length, that Android and
  the web ship the same bytes, and that the CallKit file is whole loops of it.
- **Android channel `canari_calls_v3`** (`_v2` until 2026-12-09, below). A channel's sound is immutable, so the Canari ring lives on a
  new id (`IncomingRing.CHANNEL_ID`, `call/IncomingRing.kt`); `canari_calls`, which rang the
  system's default ringtone, is deleted at startup with the palette's superseded ids. Same
  importance (HIGH), bypass-DND request, `USAGE_NOTIFICATION_RINGTONE` and vibration. The user can
  still pick another sound in the channel's settings; a per-channel setting on the old id is lost.
- **iPhone.** `CXProviderConfiguration.ringtoneSound = canari_ring_callkit.wav`, bundled in the app's
  Resources from the `CallSounds` group of the hand-maintained `project.pbxproj`
  (`iosNotificationSounds.test.ts`). A missing file is logged at ERROR and CallKit rings the system
  tone.
- **The iPhone with no VoIP token** gets the generic ring ALERT through FCM (`ringViaFcm` in
  chat-delivery's `calls.service.ts`), whose APNs `sound` is the same file (`IOS_CALL_RING_SOUND`
  in `push-payload.ts`; it named `default` until the backlog triage of 2026-11-11). The extension
  keeps the server's sound for a `call_ring`. `iosNotificationSounds.test.ts` holds the name, the
  service's use of it and the bundle together.
- **In the open app**: [calls](modules/calls-screen-and-sounds.md#the-incoming-ring-canaris-own-owner-2026-11-01).

## The tone output, in detail

`playTone(name, score)` is the only way a tone is played. `score` schedules sources - the palette's
oscillators, or the incoming ring's looping buffer, which its owner `stop()`s - and returns them
(so does `playTone`); each one is counted in flight, and the `ended` of the LAST one calls `suspend()` - the Web
Audio call that stops the platform stream. The next tone calls `resume()`. Leaving the screen calls
`close()` and forgets the context; the next tone builds a new one. A voice of a closed context that
ends late is ignored, so a new context always counts from zero. There is ONE context for the app,
where each of the two `useNotifications()` instances used to open its own.

Pinned by `toneOutput.test.ts` (suspend after the last tone, not the first; resume rather than a
second context; close on `visibilitychange` hidden and on `canari:foreground` false) and
`playbackArbiter.test.ts` (ambient paused on hide and resumed on return; every media paused on a
native phone).

**Owed:** the same `dumpsys audio` reading on the Pixel 6a once a build carrying this is installed -
no stream `started` while the app is backgrounded.

## The silent switch and the ringer: who owns the category (owner, 2026-11-04)

**Reported (iPhone, 2026-11-04):** *with the phone in silent mode, sending a message still plays the
send sound - every other app is silent.* **The owner's rule, the same day:** the app's own sounds
(send, receive, read, mention, reaction) ALWAYS obey the silent switch; a CanaReel STARTS MUTED, and
once the reader taps its speaker the reel's sound plays even in silent mode - an explicit request,
as on Instagram; a call has the microphone's category while it runs.

**The measured cause.** Nothing in Canari set an audio session category: no `setCategory` in
`canari_ios.mm`, `canari_push.mm`, the NSE, a plugin or the Rust (searched 2026-11-04; the only
`AVAudioSession` use is the call proximity's route READ). WebKit chose alone, in
`MediaSessionManagerCocoa::updateSessionState` (read in WebKit's source the same day): a category
OVERRIDE first; else PlayAndRecord while the microphone is captured (and while Web Audio plays
after it - it sticks); else MediaPlayback when any `<audio>`/`<video>` is audible OR **has played
audibly since the last interruption**; else AmbientSound for Web Audio alone. AmbientSound obeys
the switch; MediaPlayback does not. So one voice note, one unmuted reel or one ringback left the
session in MediaPlayback for as long as its element lived, and every tone - Web Audio,
[`toneOutput.ts`](../../../frontend/src/lib/utils/toneOutput.ts) - rode it through the switch.

**The fix: the page owns the category** ([`audioSession.ts`](../../../frontend/src/lib/utils/audioSession.ts)),
through WebKit's Audio Session API - `navigator.audioSession.type`, the override WebKit applies
before every rule above (`DOMAudioSessionEnabled`, status mature, on by default in WKWebView; iOS
16.4+). ONE decision, `decideAudioSessionType`, over three facts that arrive as events:

| Facts | Type | WebKit category |
| --- | --- | --- |
| a call placed or answered (`callSoundPhase` `calling` / `incall`), OR a microphone held by any capture (`captureUserMedia`) | `play-and-record` | PlayAndRecord, mode VideoChat - what capture already got, and the ONLY override under which WebKit lets `getUserMedia` capture audio |
| an unmuted registered media playing (`playbackArbiter`: a reel the reader unmuted, a voice note, a video) | `playback` | MediaPlayback - plays with the switch on |
| everything else: idle, every tone, a ring coming in (`incoming`) | `ambient` | AmbientSound - obeys the switch, mixes with other apps |

- **THE MICROPHONE IS A FACT OF ITS OWN (review of #3018).** Once the page sets an override, WebKit
  no longer reaches its own "capturing -> PlayAndRecord" rule, and `MediaDevices::getUserMedia`
  REJECTS an audio capture under any override but none (`auto`) or PlayAndRecord (`InvalidStateError`,
  "AudioSession category is not compatible with audio capture" - read in WebKit's source). So EVERY
  audio capture goes through `captureUserMedia(devices, constraints, holder)` in `audioSession.ts`: it
  holds the microphone BEFORE the ask and releases it when every audio track of the capture has
  stopped (the prototype's `stop`, wrapped once, since `stop()` fires no event) or ended. The sites:
  the voice note (`VoiceRecorder.svelte`), the reel camera and the post camera's microphone
  (`cameraAccess.ts`), the live camera and the live screen's microphone (`liveDevice.ts`), and the
  call's microphone (`CallService.setupMedia` - an ANSWER opens it while the phase is still
  `incoming`, `ambient`). While a microphone is held, an unmuted media starting or stopping does not
  move the type under the live capture. `audioSession.captureSites.test.ts` scans the source and
  fails on any other `getUserMedia` that asks for audio; a video-only one (a call's camera) stays
  direct.
- **Who tells it.** `callSoundGate` exposes `callSoundPhase`, the strongest phase among its holders
  (`incall` > `calling` > `incoming`); the arbiter re-reads "a registered media plays unmuted" on
  every `play`, `pause`, `ended`, `volumechange` and unmount. `playTone` and the arbiter ARM the
  owner before any sound, so the first tone of a session already plays under `ambient`. A type equal
  to the one applied is not set again: the in-app log carries one `Log.i` line per transition,
  `audio session <from> -> <to> (<reason>)`.
- **A ring coming in stays `ambient`, so the in-app ring obeys the iPhone's silent switch -
  deliberately** (owner's rule, 2026-11-04): CallKit's ring obeys it too, and Web Audio alone is
  what WebKit already put there. The caller's ringback plays in `calling`, when the microphone is already
  open (`setupMedia` runs before the ring), so its category is the one it always had.
- **Only on iOS** (the user agent, or "Macintosh" with more than one touch point - an iPad): no other system has a silent switch, so elsewhere nothing is set and nothing is said. `window.webkit.messageHandlers` is NOT the test - WebKitGTK (Linux Tauri) and older macOS have it, without the API.
- **The one native category** is the APP process's `ambient`, activated only to read the device volume; it is not the session WebKit plays and records in ([video-player](modules/video-player.md#the-sound-state)).
- **An engine without the API** (an iPhone before 16.4) keeps WebKit's own choice; the page says so
  ONCE, `[AUDIO] navigator.audioSession is absent`, at warn. A `type` the engine refuses
  (`InvalidStateError`) is said at error level and retried on the next change.

**Android: the ringer mode.** The WebView plays Web Audio on the MEDIA stream (`usage MEDIA`, the
2026-10-09 reading above), which ignores the ringer, and no web API reads it. So `MainActivity`
registers `window.canariAudio.ringerMode()` (`AudioManager.getRingerMode()`), and `playTone`
refuses an APP tone unless the mode is `RINGER_MODE_NORMAL`
([`androidRinger.ts`](../../../frontend/src/lib/mobile/androidRinger.ts)) - read at each tone,
never cached; an unknown mode plays, as `IncomingRing.plan` reads it; a missing bridge is said once
at error level. The call's own ring (`purpose: 'call'`) is not an app tone. Media the reader starts
(a voice note, an unmuted reel) is untouched on both platforms: the reader asked for it.

Pinned by `audioSession.test.ts` (the table and every transition: a microphone held before the ask and released at the stop of its last audio track, an unmuted media during a recording leaves the type alone, the camera path, a refused capture; arm -> ambient, media -> playback
-> ambient, call placed -> play-and-record -> ambient, ring in stays ambient, a call over a playing
media hands playback back, a refusal, the absent API), `audioSession.captureSites.test.ts`, `callSoundGate.test.ts` (the strongest
phase), `playbackArbiter.test.ts` (what is reported), `androidRinger.test.ts` and
`toneOutput.test.ts` (a silenced ringer opens no output).

**Owed on the phones** (nothing above was read on a device): iPhone 12, switch on SILENT - send a
message (no trill), play a voice note (heard), open a reel (muted; tap the speaker: heard), send
again while the reel plays and after it (no trill once it stopped), then a call placed and ended
(the call is heard; the next send is silent); record a voice note while a reel plays unmuted, film a reel with sound, ANSWER a call that rang in - each capture opens (no `InvalidStateError`), and the log shows `microphone held by ...` / `released` around it - and the in-app log's `audio session` lines for each.
Mi 9T: ringer on vibrate, then silent - a send makes no trill and the log says `the phone's ringer
is silent or vibrate`; normal - the trill is back.

## A voice note is a recording, not a call (owner, 2026-11-20)

**Reported:** voice messages often sound very bad. The capture line shipped with #3910 read on the
Mi 9T `capture: echo=true noise=true agc=true rate=48000Hz ch=1 mime=audio/mp4 bps=128000`: the
note was captured under a phone call's configuration.

**Who set it - no Canari code.** Native code sets `MODE_IN_COMMUNICATION` only in
`CallForegroundService.kt` (the ongoing call), and no Objective-C sets an `AVAudioSession` category
or mode. The ENGINE derived the call configuration from the capture's constraints:
`VoiceRecorder.svelte` asked `{ audio: true }`, which leaves echo cancellation, noise suppression
and auto gain ON. Read in the engines' sources on 2026-11-21:

- **Android (Chromium WebView).** Echo cancellation ON asks the platform canceller
  (`AudioParameters::ECHO_CANCELLER`, `audio_manager_android.cc`). The input stream is then opened
  with the `VOICE_COMMUNICATION` preset (`aaudio_stream_wrapper.cc`; `opensles_input.cc` the same),
  and `AudioManagerAndroid::MakeAudioInputStream` sets `MODE_IN_COMMUNICATION` on the FIRST input
  stream that carries an effect, restored by `ReleaseInputStream` once the LAST input stream closes.
  Output streams opened meanwhile take usage `VOICE_COMMUNICATION` (routed as a call's audio, the
  call volume). With every effect off the preset is `GENERIC` (`CAMCORDER` on OpenSL) and the mode is left alone.
- **iOS (WebKit).** Echo cancellation ON selects the Voice-Processing I/O unit (`CoreAudioCaptureUnit`,
  a telephone's chain that also ducks other audio); OFF selects `RemoteIO`. The CATEGORY is
  `play-and-record` (the page states it, [above](#the-silent-switch-and-the-ringer-who-owns-the-category-owner-2026-11-04)),
  and for that category WebKit forces the MODE to VideoChat (`MediaSessionManagerCocoa::updateSessionState`;
  VoiceChat when a call chose the receiver). **That mode is WebKit's and stays**: setting it
  natively would race WebKit's own `setCategory`, which runs on every session change.

**The fix** ([`recordingConstraints.ts`](../../../frontend/src/lib/utils/audio/recordingConstraints.ts)):
ONE constant, `RECORDING_AUDIO_CONSTRAINTS` (the three processings off, `channelCount: { ideal: 1 }`),
asked by the voice note, the reel camera and the live - the reel's measured constants
([reels](modules/reels.md)) moved there unchanged. `VoiceRecorder` logs its choice once per note,
`[VoiceRecorder] capture as recording (call phase none)`, before the existing `capture:` line
(`voiceNoteCaptureReport.ts`) reports what the engine granted.

**A live call keeps its configuration.** On iOS every capture of the page feeds from ONE shared
capture unit, and a source asking another echo setting RECONFIGURES it
(`CoreAudioCaptureSource::initializeToStartProducingData`): a note with processing off, recorded
during a call, would switch the CALL's echo canceller off. On Android a second input stream
reselects the communication device. So `voiceNoteCapture(callPhase)` returns EXACTLY the call's
constraints (`buildCallAudioConstraints`) while the call gate reads `calling` or `incall`, and the note
is logged `capture as call`. When the note ends during the call, nothing has to be restored: the
call's capture is still open, so Chromium keeps the mode (it restores after the LAST input stream),
the ongoing-call service's `MODE_IN_COMMUNICATION` and output are untouched, and the audio session
stays `play-and-record` because the call phase is a fact of its own (`audioSession.test.ts`, "a voice
note ending during a call"). A ring coming in (`incoming`) holds no microphone, so a note recorded
while it rings is a recording; answering then opens the call's capture with echo ON, which on iOS
moves the shared unit to voice processing for the rest of that note - the call is never the one
that loses.

**Pinned by** `recordingConstraints.test.ts` (the constant, the choice per phase, and two source
pins: only `CallForegroundService.kt` sets `MODE_IN_COMMUNICATION`, no native code sets an
`AVAudioSession` category or mode), `VoiceRecorder.gesture.svelte.test.ts` (what is asked, idle, in a
call, during a ring) and `audioSession.test.ts`. **Verified by compiling only**: the readings on
both phones are owed.

**One channel, whatever the engine granted (iPhone 12, `1.7.3-alpha.4`).** The note recorded on the
iPhone was AAC in TWO channels: WebKit implements no `channelCount` (absent from
`getSupportedConstraints()` and from `getSettings()`), so `{ ideal: 1 }` is ignored there, and with
echo cancellation off WebKit captures through `RemoteIO`, which hands the built-in microphones over in
two channels; its recorder writes the AAC file with the channel count it receives.
[`monoRecording.ts`](../../../frontend/src/lib/utils/audio/monoRecording.ts) decides ONCE per note, from
the track's REPORTED channel count: `1` is recorded as granted (Android, desktop Chromium - no graph);
anything else, two or nothing reported, is recorded through the engine's own downmix,
`MediaStreamSource -> MediaStreamAudioDestinationNode` pinned to one channel (`explicit`, `speakers`:
the spec's L/R average). The recorder AND the loudness tap read that stream, so the playback
normalisation measures the file that is sent. Its `AudioContext` lives exactly as long as the note, in
the foreground, and is closed with the device (the rule at the top of this page); its state is logged
when made and on every `statechange`. **The recorder starts only once the context RUNS**: the step
awaits `resume()`, and a context still not `running` after it rejects with `DownmixNotRunningError`
(an `error` line) - that graph would record silence. The rejection, like a graph the engine refuses,
fails the start through the recorder's refusal branch (everything released, the microphone toast):
neither a silent note nor a stereo one is sent instead.

**The capture line says what the engine does not implement** (`voiceNoteCaptureReport.ts`): each
setting prints its value, `unsupported` when the engine lists no such constraint
(`getSupportedConstraints()`), `unreported` when it lists it and reported nothing - never a bare
`undefined`, which on the iPhone proved nothing. It also prints `size=` (`sampleSize`, which WebKit
exposes), `rec=mono-downmix|as-granted` and `exposed=[...]`, every setting the engine did report
(the device and group ids left out). Expected on the iPhone: `echo=false noise=unsupported
agc=unsupported rate=48000 size=16 ch=unsupported rec=mono-downmix`.

**Other apps' audio is INTERRUPTED by a voice note on iOS, on purpose (owner, 2026-11-22).** Recording
a note stops the music another app plays, as WhatsApp does, and the owner wants that behaviour: no
code tries to mix with or duck other audio during a note. A reading that hears the music stop while
recording is a PASS, not a defect. ([decision](../decisions/owner-decisions-of-2026-11-22.md))

**The hold ends when a prompt takes the finger (iPhone 12, `1.7.3-alpha.4`).** On the FIRST note the
microphone permission prompt took the touch: no `pointerup` nor `pointercancel` reached the page, the
recorder went from `arming` to `holding` once the prompt was answered and stayed there - its clock
running, no slide, no bin - until the app was killed. `VoiceRecorder` now ends a POINTER hold on any
proof that the finger's gesture is over: `lostpointercapture` on the microphone, `blur` on the window
(an alert over the app), the page hidden. While arming that is a release before the microphone
opened (the device is handed back when `getUserMedia` resolves, nothing recorded); while holding, a
discard. A second finger or a palm (a non-primary pointer) is ignored and never ends a hold. Each
start carries its own attempt token, checked after every await, so a release then a new press while
the first microphone is still opening never runs two recorders. A keyboard start (no finger) and a
locked recording are not touched. Pinned by
`VoiceRecorder.gesture.svelte.test.ts` ("a permission prompt takes the finger").

**Not changed, and why.** No bitrate is asked (the Mi 9T's AAC already reads 128 kb/s), no new
loudness target and no high-pass: the research of 2026-11-20 ranked them after the processing, and
they are taken only if the readings below fail their acceptance. A Bluetooth headset in HFP stays
narrowband whatever the note asks (cause 2 of the research), which the `device=bluetooth` class of
the capture line names.

**A voice note plays under its OWN loudness law: -16 LUFS, a raise of at most +12 dB (owner, 2026-11-22, 1.8.2).**
Charter principle 2 ([principes](../../principes.md)): a heard message is never lost, so a whisper is lifted twice as
far as a video may be (the video law is -14 LUFS and +6 dB, [loudnessPlayback](../../../frontend/src/lib/video/loudnessPlayback.ts)),
and never turned into noise: the cap and the -1 dBFS peak clamp both hold. `VOICE_NOTE_LOUDNESS_LAW` is the same shape as
`VIDEO_LOUDNESS_LAW` with two other numbers, selected by `loudnessAudio.attach(el, { law })`; `VoiceMessagePlayer` passes it.
**Where the loudness is measured: at the recording, stored with the note** (`recordingLoudness.ts`, `MediaRef.loudness`),
so nothing is measured at play and a note sent before the measurement existed plays as it always did. Pinned by
`loudnessPlayback.test.ts` (the numbers, the cap on a whisper 40 dB under the target, the peak clamp, a loud note lowered),
`recordingLoudness.test.ts` (a quiet and a typical synthetic note through the recording tap and the law) and
`VoiceMessagePlayer.loudness.svelte.test.ts` (the gain the route is built at).

**What a bench could not read, pinned by tests (2026-11-22, `1.7.3-alpha.6`).** The decrypted file of a real note is
Opus, 48 kHz, ONE channel (read). `recordingLoudness.test.ts` runs a synthetic 48 kHz buffer (1 kHz and
14 kHz tones) through the recording tap and the playback law. **Under the video law that played a note then (-14 LUFS,
+6 dB) a note measured near -24 LUFS played at -18, and a quiet one (tones at -30 dBFS, -34 LUFS) at -28; under the voice
law (1.8.2) the same notes play at -16 and -22**. `monoRecording.test.ts` pins the
destination's configuration (one explicit channel, `speakers` interpretation); the averaging and the 12 kHz cutoff are the
engine's and the encoder's, read on a phone for the channel count only. `recordingConstraints.test.ts` pins the
pair: `incall` asks the call's own constraints, `none` asks `RECORDING_AUDIO_CONSTRAINTS`; the page never sets an OS
audio mode (`CallSoundHoldTest.kt` holds the call's).

## A catch-up is quiet per message (owner, 2026-12-07)

**Report:** *"Quand je me reconnecte sur un PC depuis longtemps, je ne veux pas 14000 sons de notification sur les anciens messages."* The drain after a reconnect or a resume decrypted each queued frame and handed it to the same tone and notification decisions as a live one; the 600 ms rate limit only spread them out.

**The discriminator is a fact of the source, not a clock.** `setupMessageHandler` knows the delivery route of every MLS frame (`deliveryMeta`) and already derives `isLiveDelivery` from it for reactions (a live socket frame, not ahead of the mailbox listing, not an address-only history answer). A message of a frame that is NOT live carries `AddMessageToChatOptions.catchUp = true` from there down through the bulk buffer and `batchAddMessages`. Messages with no queue route (own sends, notices, FCM previews, salon events) never carry it and behave as before.

**Every consumer of the arrival that plays a sound or notifies:**

| Consumer | Rule now |
| --- | --- |
| Single-path trill (`addMessageToChatOnce`, "Message" row above) | silent for `catchUp` |
| Single-path OS notification (`notifyInbound`) | not asked for `catchUp` (one `[NOTIF]` line says so) |
| Batch-path banner (`batchAddMessages`, one per flush) | stands for the live messages of the flush only; a flush of catch-up rows raises none |
| Reaction notification (`reactionNotification.ts`) | already live-only (`InboundReaction.live`) |
| "Read" and "Send" trills | not arrival events, unchanged |

**A mention is no exception:** a catch-up row that names the reader is as silent as any other (no mention trill, no notification); the drain's end trill is the ONE signal, and it is the plain one. **A catch-up row with no drain open** (a live frame that overtook the mailbox listing is marked `catchUp` too) is heard as the live message it is: quiet applies only while a window or overlay is draining (state, no timer), and a quiet row shown one by one inside a drain feeds the same end-of-drain trill as a flushed one. The trill is spent when the last window AND overlay of the drain have closed.

Native: an Android or iOS resume drain pulls rows the app had not acknowledged, which is exactly what the push announced, so the same rule removes the double there; the native push channels are untouched. Unread badges update as always.

**Decision (charter principle 3, your attention is not for sale; reversible):** the end of a drain that brought messages from others yields AT MOST ONE plain trill, and only when the reader could see the arrival land (`arrival.seen`, the same predicate as the live trill); it yields nothing when the reader cannot see it, and never a notification. It is `quietSignalAfterCatchUp`, spent at the close of the last buffering window; deleting its call makes a drain fully silent. Pinned by `useMessaging.catchUpQuiet.svelte.test.ts` (a drain of N gives 0 per-message sounds or banners, a live frame after it still sounds, the drain's end gives one trill or none) and `setupMessageHandler.test.ts` (which frames are marked).

### What no bench phone can provoke, and what closes it (2026-12-14)

- **The `canari_sync` ticks.** They play only when a drain RUNS and the server refuses a queued frame for good (`OutboxRetry.tells`, a final 4xx): with the network denied no drain runs (the retry worker waits on `NetworkType.CONNECTED`), with it restored everything sends. `PendingSyncTickTest.kt` drives the answer to the decision, `houseSoundProvoking.test.ts` pins the constraint and the channel.
- **The silent kinds** (birthday, agenda, live, booking) are held on three platforms by `SocialSoundKindsTest.kt`, `push-payload.spec.ts` and `iosNotificationSounds.test.ts`.
- **iPhone, owed**: the failed quick reply (lever: be removed from the conversation, then reply from the lock screen) and the new-device notice (it needs an alert message after the commit; an XCTest over `announceOwnDevicesAdded` would lift it). Both are pinned by source meanwhile.
