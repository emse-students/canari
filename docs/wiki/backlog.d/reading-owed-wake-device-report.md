## P2 - Reading owed - Android wake report and the offline wake

target: 1.11.0
reading-bucket: E
reading-when: next-alpha
reading-fixtures: bench Mi 9T with the alpha installed, a test account with a conversation, a second member who can send, a way to read `push_delivery_daily` on dev (read-only)
reading-procedure: (1) airplane mode on, the app closed; a message is sent to the phone; the phone shows nothing or the "could not be loaded" line once the push is delivered; airplane mode off; PASS = the real message replaces the line within a minute, with no second notification for it. (2) with the app in front, a message arrives and the phone fetches nothing for the wake; then close the app and send one more. (3) PASS on the server side = dev's `push_delivery_daily` kind `wake_device` shows `received`, `foreground`, `held` and `recovered` rows for that device's platform after (1) and (2), and the counts match what was sent.

**Built** (this pull request, [chat-delivery](../services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21)): `WakeReport` and `WakeReportStore` count the visible wakes on the device and `fetchWakeFrame` carries them in `X-Canari-Wake-Report`; the JVM tests pin the counts and the contract, the server spec pins the recording. The durable offline fetch itself is the 2026-12-03 held-wake path; this reading closes both on a device. Delete this entry the day it passes.
