## P3 - A video trim in the post composer

target: 1.12.2

When a picked video is too long to keep 720p under the size ceiling, the composer only WARNS
(`video_pick_lower_quality`, [decision](../decisions/2026-12-13/a-large-video-is-compressed-before-it-is-queued.md)).
No trim UI exists, so the member cannot shorten it in place. Build a start/end trim over the picked
video in the post composer and editor, feeding the preparation a sliced range, and offer it from the
warning. Owed: a reading on the Mi 9T and the web.
