# The Mi 9T readings on 1.10.1-alpha.5 (2026-12-12)

Bucket D (Mi 9T) of [the readings campaign](readings-campaign-1-10-1.md), taken on the
`1.10.1-alpha.5` release build on the bench Mi 9T against dev, with fictional test accounts and one
dev web seat as the sender. Aggregates only; no id or name is recorded. The notification shade of the
phone shows personal notifications: none of it is recorded.

| Entry | Verdict | Evidence |
| --- | --- | --- |
| Media redraw when the link returns | **PARTIAL: the conversation half PASSES** | Airplane on, force-stop, cold launch, DM with a photo: the bubble shows the connection-failed message with a retry button, one `[MEDIA_RETRY] media waiting for the link` line. Airplane off, nothing touched: the picture draws in about 9 s; one `[CATCHUP] link back` and one `[MEDIA_RETRY] link back: drawing 1 waiting media again`, no "waiting" line after it. Not taken: feed, shared-media panel, reel, comment thread (the bench feed had no post pictures). |
| Pushed message not announced again at a cold start | **PARTIAL, one defect-shaped observation** | Network cut on the first `type=wake`: the fetch failed (`stage=transport`), the "not loaded" notice (id 9995) was drawn and the message held. Network back: the job replay upgraded it (`replay UPGRADED`, `outcome=posted`), one line for the message, the generic line withdrawn. The app-open path ("replaced silently at its place") was not reached: the replay won the race. Step 5 (generic line swiped first): the replay still posted the real text, where the entry expects "already announced -> nothing posted". Sound and heads-up could not be read. Steps 6-7 (catch-up banner with several pushes) not taken. |
| A push the network refused is replayed | **NOT PRODUCED** | The wake "not loaded" notice carries no Reply or Mark-as-read action; step 4 concerns the decrypt-failed generic new-message line, which the rig could not produce on a dev wake push. |
| Picked file: copy progress and too large | **PARTIAL: the over-200-MB half PASSES** | A 241 MB non-video file picked from Downloads: banner "Ce fichier est trop volumineux ... Limite : 200 Mo." and one `PickedFiles ... pick 0 refused: application/octet-stream over 200 MB` line. The progress half (40 MB PDF) and the video half were not read: the system picker was slow to drive and the copy is too fast to catch by adb dump. |
| Sync notice by a deferral, new-device alert, PIN salt fence, FCM cache take | **NOT TAKEN** | The refused-frame path, a newer APK to stage the new-device alert, and a shade reply behind the PIN gate cannot be driven safely; the PIN fence risks the shared account. |

Closed: no entry deleted (`READING_CEILING` unchanged). Four entries narrowed to what is still owed.
