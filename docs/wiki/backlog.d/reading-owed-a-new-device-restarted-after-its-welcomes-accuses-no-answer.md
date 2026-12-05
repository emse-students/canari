## Reading owed - a new device whose page restarts after its Welcomes takes the inviter's push and accuses no answer

target: 1.9.0

Built 2026-12-05 (`fix/unsolicited-join-push-refused`). A freshly minted device logged error-level
`[HISTORY_ADDRESSED] REFUSED an addressed history_bundle ... no-open-ask` lines (S4 and S7 of
2026-11-18, and the readings of 2026-12-01, 12-04 and 12-05). The console logs kept show the page
restarting within seconds of the Welcomes, and every refused frame arriving after it: the inviter's
push for an admission the earlier page had logged, or the sealed answer to a digest it had sent. The
server routes an answer to the device, and the asks lived in the memory of the page that made them.
The admission and the id of every keyed ask are now durable, per account and device: a later page
takes the push, and refuses an answer to an earlier page's ask as `ask-no-longer-held`, at debug
([history-answer-addressing](../protocols/history-answer-addressing.md#an-answer-outlives-the-page-that-asked-2026-12-05)).
S7's 43-message line was one device answering one ask twice, fixed by #4061.

The reading, on dev, on the first alpha carrying it, on the web rig: mint a new device of an account
that holds several group conversations (`becomeANewDeviceAndConfirm`), let the rig reload the page as
it does after a mint, and keep the console. It passes when, from that device's first minute, the
console holds no `[HISTORY_ADDRESSED] REFUSED` line, every group whose push arrived after the reload
logs `register received (join push)`, and any answer to a digest sent before the reload appears only
as `answers an ask this device made that this page no longer holds`. A digest re-sent by the new page
must still be answered and its messages restored.
