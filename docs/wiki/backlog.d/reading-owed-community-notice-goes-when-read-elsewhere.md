## Reading owed - a community notice on the Mi 9T goes when the web reads the last salon message (2026-12-06)

target: 1.9.0

**Built, JVM-tested and unit-tested, never seen on a device** ([the mechanism](../frontend/mobile.md#a-salon-notice-goes-when-its-message-is-read-elsewhere-2026-12-06)). Owner's report: a salon message notified on one device and read on another left the first device's notice standing, unless a newer message was read or the owner wrote. Cause: the silent `channel_read` push carried no mark, so a banner still being built when it landed was posted after the cancel.

**What to read** (Mi 9T with a build carrying this change, app in the background; web logged in as the test account with the salon open and the window active; only `dumpsys notification` for `fr.emse.canari` and the Canari pid's logcat, never a body):

1. **The last message**: another account writes in the salon. The web reads it on arrival. The Mi 9T's logcat says `type=channel_read ... readAt=<ms>`, and `dumpsys notification` holds NO salon notice (a notice posted after the frame is refused: `already read on another device -> nothing posted`).
2. **Opened afterwards**: with the web window on another page, write a message from the other account; the Mi 9T shows its notice. Open the salon on the web: the notice goes, with the same `readAt` line.
3. **A middle message**: two messages from the other account; the web reads only up to the first (an older web tab). The notice stays (`kept ... a line newer than the read stays unread`); reading the second removes it.
4. **A DM** read on the web still clears the phone's notice as before (no change expected).

**What closes it**: items 1 to 3 pass on the Mi 9T. A failure names the item.
