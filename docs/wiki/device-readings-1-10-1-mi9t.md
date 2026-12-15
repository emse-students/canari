# Mi 9T readings for 1.10.1 (2026-12-11)

Build `1.10.1-alpha.3` on the bench Mi 9T, dev estate, test accounts only. Procedure and rules:
[readings campaign](readings-campaign-1-10-1.md). A verdict here counts for the Mi 9T half only.

## Batch 1

| Reading | Verdict | Evidence |
| --- | --- | --- |
| Solved Minesweeper summary row at text 130 % | PASS (deleted) | font_scale 1.3 at 392 dp and at 360 dp (density 480): basics lesson and pattern B1 summaries show pill, title and count, no overlap, no clipped word; font_scale 1.0: pattern B1 same. A 360 px web emulation was not available (the web seat's PIN gate refused), the phone at 360 dp stands in; iPhone text size is not drivable. |
| Universal search | PARTIAL (open, Mi 9T half incomplete) | see the dated note in [universal-search](device-readings-1-10-1-emulator-final.md) |

Not taken in this sitting, still open, no verdict: admin queue badges, republish as association, jump
outline, reply photo, form clear answer, post-from-conversation back, Minesweeper hint, Minesweeper
tutorial path, Mes notes, post audio, reel overlay, birthdays, system actor picture, shade reply.

## Bucket D sitting

| Entry | Verdict | Evidence |
| --- | --- | --- |
| A recreated activity keeps the session | FAIL (log criteria) | Session kept, same pid. 4-5 `Ipc` dropped-message lines and 3-4 `cr_AwContents` destroyed-WebView stacks per recreation. Now a defect, see [the entry](backlog.d/android-native-and-the-tauri-shell.md#p2---a-recreated-android-activity-still-logs-destroyed-webview-calls-session-is-kept). |
| A pushed message is not announced again at a cold start | PARTIAL, still owed | Replay path: `replay UPGRADED lineWithdrawn=true`, one real-text line left, one `[PUSH_SHOW] outcome=posted`. App opened offline: `takenOverByApp`, notice retired. Steps 6-7 (two pushes, banner count) not run. |
| New-device alert posted once | SKIPPED | `reading-when: next-alpha`. |
| The other 49 entries | NOT TAKEN in this session | Time ran out before the rig could cover them; they stay owed, unchanged, for the lead to re-dispatch (groups: push/notification, calls, media, UI-only). |

Phone restored afterwards: airplane mode off, font_scale 1.0, density reset.

## Observations to triage (not part of any entry)

- At font 1.3 on the 392 dp phone the feed header hides the "+", bell and search icons (only the logo shows).
- At 360 dp with font 1.3 the lesson Objective bubble clips after about four lines, the solved bubble clips its hint line, and "Inverser" crowds the board bottom: a possible P3.
