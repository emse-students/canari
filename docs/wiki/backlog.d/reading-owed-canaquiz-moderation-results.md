## P2 - Reading owed - CanaQuiz moderation and results on dev

target: 1.11.0
reading-bucket: E
reading-when: next-alpha
reading-fixtures: dev with CANAQUIZ_ENABLED on, one host and two players on phones, one pseudonym and one typed spelling to hide
reading-procedure: on dev, hide a pseudonym (the projector and the other phones show the hidden-name label, the owner still sees their name), hide one typed spelling during its reveal (gone from every list, the host sees only a count, no phone state carries it), remove a player mid-game (ranks close up, the removed phone shows only that it was removed); finish the game, open Results from the host bar; PASS = no hidden pseudonym or hidden text anywhere in the results, nobody is shown last (the lowest group appears only as a count, "N autres participants", never by name), and the PDF downloads with the same content.

**Built** (this pull request and #4922, [canaquiz](../frontend/modules/canaquiz.md#results-and-the-30-day-sweep-slice-4-second-half), entry: [canaquiz-a-live-quiz-anyone-can-run](canaquiz-a-live-quiz-anyone-can-run.md)): moderation gestures, the host-only results view, a client-built summary PDF. The 30-day sweep is read by its specs only. Production keeps CanaQuiz closed in 1.11.0, so this reading is taken on the dev pre-release.
