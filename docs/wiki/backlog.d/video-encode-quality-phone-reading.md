## P3 - Reading owed - video key frame interval and audio route on a real phone

target: 1.11.1
reading-bucket: D
reading-when: next-alpha
reading-procedure: On the Mi 9T, prepare a 1 minute 720p clip with a panning detailed shot through a post, pull the prepared file and ffprobe its packets. PASS: key frames every 5 s (not every 1 s; if the phone still gives 1 s, the hardware encoder inserts its own and the setting does not reach it: write it into video-preparation), and an AAC source above 128 kb/s comes out re-encoded near 128 kb/s.

Built: [video-preparation](../frontend/video-preparation.md#encoder-tuning-measured-2026-12-16).
