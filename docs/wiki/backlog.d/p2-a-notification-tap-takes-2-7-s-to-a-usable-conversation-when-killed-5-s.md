## P2 - A notification tap takes 2.7 s to a usable conversation when killed, 5 s behind the PIN (measured 2026-10-11)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**Re-read 2026-11-11.** The goal (user): tap a message notification, be in the conversation, reply - fluid, killed or backgrounded. Measured on the Mi 9T on 2026-10-11: warm <= 0.35 s, killed 2.7 s, behind the PIN 5.0 s. F1-F3 and F9-F12 shipped since, F5 and F13 measured to nothing ([notification-to-conversation-latency](../frontend/notification-to-conversation-latency.md)). **Left**, ranked by evidence ([the page](../frontend/notification-to-conversation-latency.md#what-is-left-after-f9-to-f13-ranked-by-evidence-2026-10-12)): the thread mount, ~0.3 s of main thread warm or killed - the same work as the salon-page mount of [the community-open budget](../frontend/community-open-budget.md); the ~150-250 ms each request pays behind the edge (infrastructure); F6-F8, not built. F4 (making the no-PIN path the expected one) is the owner's call. T1 (push to banner) needs the dev Firebase secret, owed by the user. The readings (F1 on the Mi 9T, the four on an iPhone bench build) are a row of [the readings owed](../plan.md#readings-owed).

**2026-12-06: F14 built** ([the page](../frontend/notification-to-conversation-latency.md#f14---the-community-listing-waits-for-a-dm-or-group-landing-to-be-on-screen-2026-12-06-read-owed)): the community listing, the one boot job still running under the `/chat` mount without being needed by a DM or group landing, now waits until the target is on screen. Expected: the thread mount and first history rows lose the listing's main-thread share (a fraction of ~0.3 s; nothing on a DM-only account); not measured, no device in the build session. **Reading owed (rows of [the readings owed](../plan.md#readings-owed))**: the same cold-start tap on the Mi 9T (`am start` of the `fr.emse.canari://chat/<groupId>` link on a killed app, vault and PIN) and the iPhone (banner tap from the app switcher), timings from `[NotifTap] native tap taken`, `[notifNav] routing to /chat`, `[LANDING_PREVIEW] ... drawn`, `[SELECT] ... from=deep-link` and the `[WORKSPACE-LOAD] community listing waits` line, against alpha.6. Still left: the items above (thread mount, edge latency, F6-F8); this entry stays open until the reading is taken.

**2026-12-09:** the resumed-app tap that opened the tab with no conversation is fixed ([page](../frontend/notification-to-conversation-latency.md#a-tap-on-a-resumed-app-opened-the-tab-and-no-conversation-owners-log-2026-12-09)). The killed-start ask is BUILT in 1.10.0 ([page](../frontend/notification-to-conversation-latency.md#a-killed-app-tap-selects-from-the-device-copy-and-draws-the-tapped-message-before-mls-2026-12-09-reading-owed)): selection from the rail copy at router-ready, the FCM cache taken before the preview read, the pending-ask replay fixed. **Left:** the reading on the Mi 9T (cold tap, timings from the `[TAP #n]` lines, against alpha.1) and a salon's stored page drawn before key-ready.
