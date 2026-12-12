# The iPhone 12 readings of 2026-12-11 (1.10.1-alpha.3, dev)

Taken on the bench iPhone 12 (TestFlight `1.10.1-alpha.3`, signed in as the alpha test account on dev) with one web seat of the harness as the counterpart, from [the campaign page](readings-campaign-1-10-1.md), table E. Evidence is the in-app log, the iPhone syslog (`[CanariPush]`, `[CanariNSE]`, SpringBoard "Posting banner") and screenshots, all kept outside the repository.

Two caveats hold for the whole page. A force-quit (app-switcher swipe) cannot be driven through the device bridge, so "app swiped away" is read with an OS-level terminate of the app, a labelled substitute. Banners were also read from the Notification Center where a live banner was gone before a tap could land.

| Entry | Verdict | Evidence |
| --- | --- | --- |
| A conversation landed from a banner tap is read without a touch | PASS, closed | Tapping the push cleared the shade notice (syslog `cancelConversationNotification ... removed=1`) and the seat showed "Message lu" for the alpha account. Tapped from the Notification Center, not a live banner. |
| A page opened by a link starts at its top; a comment push centres its comment | PASS, closed | A reply push opened the post page at its top with the reply centred in the comment sheet, not first; 12 main-tab swipes all opened at offset 0. The Mi 9T half passed 2026-11-30. |
| Opening a salon loads the history page once | PASS, closed | One salon open logged exactly one `[CHANNEL] history load ... starts`; one DM open logged one stored-page draw and no extra load. The list was not strictly cold. |
| iOS 27 SDK build, and an upload without ITMS-90725 | PASS, closed | The received-photo viewer offers Back, Download and Info; Download opens the native Files "Save" sheet, a long press opens nothing, so no save-to-Photos surface exists (the "gallery" half closes by its own procedure). An audio call from the seat rang through CallKit in the background and connected on accept. The alpha.3 "Build iOS IPA" run uploaded with no errors and no ITMS-90725. Face ID is the owner's hand, counted passed. |
| The iOS "View the form" opens the form in place | FAIL, now a defect for 1.10.2 | The fill page opens in place, but its Back arrow lands on the Feed, not the manager, twice. [Defect](backlog.d/p3-ios-view-the-form-opens-nothing.md): `formViewHref` passes no `?redirect=`. |
| An answer on the call ring waits for every conversation before the screen and the join | PARTIAL, left open | Answer half PASS: call screen 899 ms after the native tap, the group current before `[QUEUE] Drain complete` (backlog of one frame). The hang-up half needs the Mi 9T, and the one iPhone attempt landed after the join. |
| Every notice kind becomes seen and leaves the shade | PARTIAL, left open | Comment kind PASS (opening the list logged "1 notice banner(s) removed - their notice was seen"; a message banner kept as control stayed). Follow request: a request is told once per pair and the bench pair was already told, so nothing was pushed. Booking: not taken. |
| Games > Learn opens at its top, and a lesson's buttons clear the tab bar (iPhone bullets) | PASS, entry stays open for the Mi 9T | "Games" back link visible under the header, again after leaving and re-entering; "Back to the path" pinned above the tab bar after a solved lesson. The HEIC then GIF bullet is the Mi 9T's. |
| Reaction notification, iOS half (extra reading) | PASS: a banner shows | With the app suspended, a web seat reacting to the alpha account's message produced NSE `type=social`, a badge update and a SpringBoard banner. After an OS terminate (substitute for a swipe) the same lines and a banner; the Notification Center row read "reacted to your message". The Android result is in [mobile](frontend/mobile.md). |
| Sign-out row, plain banner | Not taken | No sign-out row was reachable on the Menu hub of this build from the bridge. |
| A shared iPhone rings only the signed-in account | Not taken | Needs two accounts signed in turn and the dev chat-delivery server log, which is behind private notes. |
| The share sheet offers the previous account's sender after a sign-out | Not taken | Needs several DMs, sign-outs, a Photos share and the syslog; the costliest row, left for a dedicated session. |
| Send after an overnight suspension | Waiting | Needs a night in the background. |
| Campus trends and the daily cap | Not takeable | Needs three non-author likers and weekly slots; only one seat was allowed. |
| Replay seek | Not takeable | Needs a dev replay or broadcast. |
| Salon texts held by a 502 | Not takeable | Needs a dev service stop through private notes. |
| Institution chooses each post's spaces | Not takeable | Needs a non-admin institution-manager account. |
