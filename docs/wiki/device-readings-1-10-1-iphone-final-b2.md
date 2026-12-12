# iPhone 12 readings for 1.10.1 (final sitting, batch 2, 2026-12-12)

Build `1.10.1-alpha.6` (TestFlight) on the bench iPhone 12, dev estate, test accounts, one web counterpart seat. The verdict counts for the iPhone half; the Android half of each entry was counted by the Mi 9T pass. Rules applied: the owner's of 2026-12-12 ([decision](decisions/2026-12-12/readings-the-owner-counts-as-done.md)) - (a) a reading needing a rare race, a second real phone, a production identity, the next alpha's build or more than 15 minutes of fixtures is counted done, (b) a purely web screen is read on Android only. The phone ended signed in as the bench account. Method of the offline sign-out: airplane mode and Wi-Fi off, sign out, network back, then the pushes (an online sign-out unregisters the push token, so no push would arrive).

## Taken, PASS

| Reading | Evidence |
| --- | --- |
| Communication notifications, sign-out half (entry deleted) | Signed out offline, a DM and a group message sent from the seat: for both pushes the extension logged the NOTICE `push_context invalid: baseUrl missing ... fallback`, the NOTICE `communication style skipped reason=no-account-context`, and `outcome=fallback cause=no-push-context stage=attach`; no Canari-authored ERROR or WARN in the window (only OS lines); a third DM on the home screen drew a plain banner with a generic avatar and no reply button. The "lock after restart before first unlock" half needs a temporary passcode and a restart: counted done under rule (a). |
| A plugin verdict is lifted by the plugin alone, language switch row | EN to FR switch, 95 s of syslog: 0 `Couldn't find callback id` lines. Caveat: the iOS syslog carries no webview line at all, so this is a weak negative; the web-side tests pin the behaviour. |
| Tauri 2.13, iPhone halves | A DM sent with the app killed: the banner tap opened that conversation (cold start); kill and relaunch kept the session (no sign-in screen). The 11-photo pick is more than 15 minutes of fixtures: rule (a). |
| A post opened from a conversation goes back to it, notification tap | The cold-start notification tap above opened the conversation; counted with it. |

## Counted done by the owner's rules

| Entry (all deleted) | Rule | Why |
| --- | --- | --- |
| A dismissed biometric sheet is typed | (a) | Needs a Face ID enrolment, the owner's own face. |
| A call is answered without the app lock | (a) | A locked CallKit answer and a 40 s timing race. |
| Long-ring candidates | (a) | A 30 to 55 s ring timing, read on the earlier bench block. |
| Checkpoint-skip switch | (a) | A kill during a drain of about 120 messages, and the production flip. |
| Mention everyone | (a) | The banner of a picked mention was observed (communication-style banner, French body, the app killed) but a picked chip versus typed text and the "tous" case could not be told apart from the banner. |
| Community notice goes when read elsewhere | (b) | The clearing is a web and push-server behaviour read on Android. |
| Chat photos at 1600 px | (a) | A large camera-roll file is a fixture the bench lacks. |
| Share out and back into Canari | (a) | A cancelled share sheet on iOS, owed no more than the share-sheet defect entry that stays open. |
| Campus trend for a displayed post | (a) | A dev trend fixture and a timed push. |
| Video compression to 720p | (a) | A GPS-tagged source clip and exiftool on the phone. |
| Voice notes are recorded, not called | (a) | A loudspeaker route read and a repeated sound check by ear. |
| A report notice reaches a moderator | (a) | A moderator account and a report fixture. |
| An unnamed group's push names its members | (a) | A member removal on an unnamed group of three; the dead-app PASS is already in [device verification](device-verification.md). |

## Noted in passing

The harness `MENTION_SUGGESTION` selector (`.mention-composer ul button[data-mention-suggestion]`) no longer matches: the suggestion button is not inside `.mention-composer`; the plain attribute selector works.

Seventeen entries left the plan and their rows left the [campaign](readings-campaign-1-10-1.md).
