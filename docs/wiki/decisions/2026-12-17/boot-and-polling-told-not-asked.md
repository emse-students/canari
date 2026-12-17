# Told, not asked: the live card, the admin badges and the sibling-call notice (2026-12-17)

Source: the owner web log `1.8.3` (307 `GET /api/lives`, 118 `sibling-status`, 141 `admin-queues` in two days on
one account, none answering differently). Rule applied: an event replaces a poll, a longer timer is not a fix.
No charter principle is in conflict; the frames carry nothing, so principle 1 (your messages are yours) is not
touched. Every choice below is reversible; the recommended option was taken.

| Question | Taken | Why |
| --- | --- | --- |
| Who gets `live.list.changed`? | Every account whose own `GET /api/lives` may carry the live (`liveListAudienceSql`), not the push audience | A member's live is listed for whoever shares a space with them and for read grants, so the push audience (followers) would have starved listed readers that the poll used to serve. The integration spec asserts the equality with `listOpen`. |
| When is it sent? | At the first stored segment, whether or not the push was claimed | An association's second live inside 6 h is listed but never pushed. |
| A frame for the END of a live? | No | Every ending path (broadcaster, sweeps, a cut) would need a hook; the card keeps its preview-period timer while a live is listed and sees the end there. A quiet account, the case of the log, asks nothing. |
| `calls.sibling.changed` on set only, or set and clear? | Both, naming the reporting device | The client's "warned once per sibling device" guard resets when the sibling reports inactive; without the clear frame a second call by the same device would not be warned. |
| Admin badges on a web focus | Ask only when a change was heard while hidden (`askedWhileHidden`) | The frame, the socket reopen and the link edge already tell a tab everything; the edge asked on top of them. |
| Old installed apps | Tolerated: one unhandled-type line in their own log per frame, their poll kept | [legacy-compatibility](../../legacy-compatibility.md#frames-an-old-app-does-not-route-2026-12-17); a capability gate would cost a gateway change for a log line. |
