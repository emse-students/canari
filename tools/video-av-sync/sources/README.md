# Committed AAC source

`beeps-aac-96.m4a` is 14 s of the rig's beep signal (`beepSample` from `../lib.mjs`, noise `seeded(11)`,
48 kHz stereo) encoded once as AAC-LC at 96 kb/s, so a runner whose Chrome has no AAC encoder (Linux)
can still run the copied-audio rows (`committed-*` in `../rig.mjs`). Rebuild it only if the signal
changes: write the signal as 16-bit stereo WAV, then
`ffmpeg -i beep.wav -c:a aac -b:a 96k -movflags +faststart beeps-aac-96.m4a`.
