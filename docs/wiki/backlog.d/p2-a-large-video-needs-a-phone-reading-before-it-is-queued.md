## P2 - A ~1 GB video: read the compress-before-queue path on the Mi 9T

target: 1.10.2

Filed as a plain entry, not `Reading owed - `, because the reading ceiling (2) is already reached on `main`; promote it to a reading entry (with its triage lines) when a slot frees, or take the reading and delete it.

Built (2026-12-13): a video above the raw ceiling is prepared in the composer before it is queued, so the raw file is never written whole to IndexedDB ([decision](../decisions/2026-12-13/a-large-video-is-compressed-before-it-is-queued.md)).

The reading: on the Mi 9T signed in on dev, attach a ~1 GB video of about 15 minutes to a new post and press Publish. PASS = a preparation progress line with a cancel button shows, no "could not be saved on this device" message, and the post publishes with a playable video of 100 MB or less; a cancel mid-way leaves the post in the editor with no error. FAIL = the enqueue error, a crash, or a stuck progress line. Delete this entry once it passes.
