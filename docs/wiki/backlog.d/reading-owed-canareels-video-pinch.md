## P2 - Reading owed - CanaReels: pinch to peek on a video

target: 1.11.0
reading-bucket: E
reading-when: next-alpha
reading-fixtures: Mi 9T and bench iPhone 12 with the alpha installed, a reel video and a photo reel on dev
reading-procedure: open a video reel in CanaReels and pinch it with two fingers; PASS = it enlarges under the fingers (up to 4x), follows them, the clip keeps playing and its sound goes on, it animates back on release and stays paused or playing as before, no reel change and no pause toggle; then start a vertical swipe with one finger and land a second one: the page springs back, no reel change; lift one finger first, keep dragging the other: no swipe; a one-finger swipe, a tap pause, a double-tap like still work; the enlarged copy keeps moving (not frozen) while the clip plays, on both phones; pinch a photo reel too; then pinch with the first finger near the left or right screen edge on the Mi 9T: no Back.

**Built** (this pull request, [posts](../frontend/modules/posts.md#pinch-to-peek-on-a-photo-owner-2026-12-13)): the photo's pinch-to-peek action now also takes a video, drawing a canvas copy from the playing element at every presented frame. Unit tests prove the wiring only; the engine's pinch handling, the canvas copy of a real decoded stream and the system edge-back are what this reading settles.
