## P3 - Reading owed - iOS: the video speaker follows the device volume

target: 1.12.6
deferred: 2026-12-31 hardware-absent: the bench iPhone is not detected over USB (usbmux lists no device) since 2026-12-24; no iOS reading can be taken before it is back.
reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone with an installed pre-release: (1) force-quit the app, set the phone volume to 0 with the side buttons, cold-launch, open a feed video WITHOUT playing it and note the glyph; start playback, the glyph must be struck within a second (the `play` re-pull); (2) raise the volume while the video plays, the glyph returns to the reader's own answer; (3) background the app, change the volume, return, the glyph follows (visibility re-pull). PASS = all three, and `canari-video-sound` never changes. A struck glyph only after the first play is the documented limit of a paused video, not a defect. On a fail read the in-app log for `listening for the device volume` and `device volume ... sent`: a value that never arrives names the cause (handler missing, or `outputVolume` unreadable before the audio session is active; then activate the session in the shell and re-read).

Built: `AVAudioSession.outputVolume` KVO in `canari_ios.mm` (`CanariObserveDeviceVolume`), answering the page's `canariDeviceVolume` pull message with the same `canari-device-volume` event as Android; the page side is pinned by `deviceVolumeBridge.pull.test.ts` ([video-player](../frontend/modules/video-player.md#the-sound-state)). The native half is verified by compiling only, so the iPhone is the proof.
