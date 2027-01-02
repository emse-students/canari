## P2 - Repeated server reads of the same answer: one phone-log measurement and the readings

target: 1.12.6

The measurements of the server side are taken and recorded, and the one defect they found (the native
apps never got a 304) is fixed: [chat-delivery](../services/chat-delivery-api.md#per-group-reads-revalidate-and-what-that-saves-measured-2027-01-02),
[mobile](../frontend/mobile.md#the-delivery-clients-reads-are-the-webviews-too-2027-01-02).

**Measurement left: spent key packages.** `processPendingInvitations` claims the device's package before
the Add is staged, so an Add that fails and leaves the row `pending` has spent it. The server saw no
claim in the window read, so there was nothing to judge. It needs a day with an Add and the inviting
phone's log (the lead's Mi 9T pass,
[decision](../decisions/2027-01-01/the-leads-decisions-of-2027-01-01.md)): per (group, device), count
the `[PENDING] Add of <device> ... refused`, `Epoch moved under the Add` and `Add error` lines against
the access log's claiming `key-package` 200s. A pair repeating across sweeps is the leak; the fix is
then to keep the claimed package for the session, a design to write with that reading.

**Readings owed (delivery reads through the WebView):** on the Mi 9T and the iPhone, on the first build
carrying it: sign in, open a conversation and a salon, send and receive, then start the app twice. The
access log shows `users/:id/groups` answered 304 to the phone, and the log shows no `[STUCK_READ]`,
CORS or "unreachable" line. On a pending rename the server clock is still read (`Date` is exposed).
Time a cold start too: each distinct URL pays a CORS preflight (reused 10 minutes at most on WebKit).
Then run a wipe on the iPhone and confirm it completes: it now clears every WebView store.

**Readings owed (`/api/version`, built):** on the bench phones, a return from the identity provider's
browser (Custom Tab on Android, ASWebAuthenticationSession on iOS) fires exactly one `/api/version`; and
on the Mi 9T, leaving the app and coming back fires exactly one. **Owed (unread-counts):** open a salon on
a second device of the same account while the first is idle and confirm one
`GET /api/channels/:channelId/unread-count`, no batch.
