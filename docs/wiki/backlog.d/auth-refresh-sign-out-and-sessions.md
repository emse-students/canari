## P2 - Sign-in and sessions: two unexplained refresh failures, the mobile sign-in return link, and a socket ticket timing

target: 1.12.6

### P2 - Two KILL-2 cases the 60 s rotation floor does not cover, unexplained (2026-10-25)

The rotation floor itself is built and READ (rig KILL-2, 2026-12-23: [campaign](../cross-client-campaign-1-4-1.md#kill-2-read-on-dev-after-the-rotation-floor-2026-12-23), [sessions](../sessions.md#rotation-replay-and-the-race)).

**Two cases the fix would NOT cover, unexplained:** (a) the first KILL-2 failure presented a refresh cookie for a
DIFFERENT session, refused `no such session`; (b) a browser relaunched about 74 s after a rotation and a hard kill
arrived with an EMPTY `Cookie` header although the profile's cookie file held the current cookie (TAB-3b now
asserts the jar before relaunching, [rig helpers](../../../tools/cross-client-harness/cookiejar.mjs)). Neither recurred in the 11 relaunches of the 2026-12-23 reading; they stay open until one is explained or stops being reported. Procedure for the 1.12.4 alpha, run by the lead with the rig and never a `Reading owed - ` entry: repeat the KILL-2 relaunch loop (at least 30 relaunches, one every 60 to 90 s after a rotation, with the jar asserted before each) and read the server's refusal lines, which now carry what separates the causes
([sessions](../sessions.md#rotation-replay-and-the-race): `user`, `tokenAge`, the account's newest sessions; `held=1`
makes a browser's empty jar a `warn` with its cookie names). **Left because it is a reading:** if neither case recurs
in 30, delete this section.

### P2 - The mobile sign-in returns through a custom scheme: PKCE binds the code, not the app (2026-10-23)

The `https` return is built and switched off; what it is and the two decisions of 2027-01-02 (scheme kept below
iOS 17.4, only `/auth/mobile-callback` on the production link hosts) are in
[auth](../frontend/modules/auth.md#the-phone-sign-ins-https-return). **Left, two readings:**

- A stable must ship the association file and the dev provider's redirect URI before the iPhone probe; then
  `HTTPS_SIGN_IN_SERVED` is turned on.
- The iPhone probe (and the Mi 9T's): a signed-out sign-in on a dev alpha comes back into the app. Then register the
  URI on production's provider and ship it to production builds; the custom scheme comes off the providers once no
  supported iOS needs it.

### P3 - the WebSocket credential moves out of the URL (design improvement, 2026-11-13)

**Built 2026-12-26 to 2026-12-31:** the single-use ticket for `/api/ws`, `/api/mail/relay` and `/api/call`, the REFUSAL of
`?token=` by the three servers, and the client half (a failed mint is a typed `SocketTicketMintError`, no socket, no token in
the URL; [socket-ticket](../services/socket-ticket.md)). **Left, a reading:** on both bench phones on a weak
link, the `socket ticket minted in N ms` line of the app log (`Sec-WebSocket-Protocol` is built only if it shows the round
trip too slow).
