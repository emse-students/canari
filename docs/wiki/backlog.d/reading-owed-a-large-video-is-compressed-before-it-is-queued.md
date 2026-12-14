## P2 - Reading owed - A ~1 GB video is compressed in the composer and in the editor, and publishes

target: 1.10.2
reading-bucket: D
reading-when: next-alpha
reading-fixtures: the Mi 9T signed in on dev, a ~1 GB video of about 15 minutes in the gallery, one existing post of the test account to edit
reading-procedure: Mi 9T: attach the large video to a NEW post and press Publish, then repeat by adding it to an EDIT of an existing post; PASS = both times a preparation progress line with a cancel button shows, the media thumbnails cannot be removed or added to while it runs, no "could not be saved on this device" message appears, and the post publishes with a playable video of 100 MB or less; a video of over 32 minutes is refused at pick with "Vidéo trop longue : 31 min maximum" (between 24 and 31 minutes the encoder may still refuse it after reading it, with its own message) and nothing is added; a cancel mid-way leaves the composer or editor as it was with no error. FAIL = an enqueue error, a crash, a stuck progress line, or a raw file queued.

Built (2026-12-13): a video above the raw ceiling is prepared before it is queued, by the post composer and the post editor alike (one step, `prepareFilesBeforeQueue`), so the raw file is never written whole to IndexedDB ([decision](../decisions/2026-12-13/a-large-video-is-compressed-before-it-is-queued.md)). Delete this entry once the reading passes.
