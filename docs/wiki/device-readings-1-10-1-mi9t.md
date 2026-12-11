# Mi 9T readings of 1.10.1 (bucket D), 2026-12-11

Taken on the Mi 9T with 1.10.1-alpha.3 on dev, test accounts only. Index of the bucket: [readings campaign](readings-campaign-1-10-1.md).

| Entry | Verdict | Evidence |
| --- | --- | --- |
| A recreated activity keeps the session | FAIL (log criteria) | Session kept, same pid. 4-5 `Ipc` dropped-message lines and 3-4 `cr_AwContents` destroyed-WebView stacks per recreation. Now a defect, see [the entry](backlog.d/reading-owed-a-recreated-activity-keeps-the-session-and-shows-no-failure.md). |
| A pushed message is not announced again at a cold start | PARTIAL, still owed | Replay path: `replay UPGRADED lineWithdrawn=true`, one real-text line left, one `[PUSH_SHOW] outcome=posted`. App opened offline: `takenOverByApp`, notice retired. Steps 6-7 (two pushes, banner count) not run. |
| New-device alert posted once | SKIPPED | `reading-when: next-alpha`. |
| The other 49 entries | NOT TAKEN in this session | Time ran out before the rig could cover them; they stay owed, unchanged, for the lead to re-dispatch (groups: push/notification, calls, media, UI-only). |

Phone restored afterwards: airplane mode off, font_scale 1.0, density reset.
