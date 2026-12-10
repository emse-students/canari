## P3 - Reading owed - A mail from someone who is not on Canari shows their Gravatar: the reading

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Built** ([mail-client D14](../mail-client.md#d14---a-non-members-gravatar-through-canaris-server-owner-2026-11-30)),
stacked on D13 ([its reading](reading-owed-mail-sender-avatar.md)): after the Canari face and before
the initials, a non-member sender gets their Gravatar, through chat-delivery's
`GET /api/mls/mail/gravatar?h=<sha256>`, ON by default ("Photos Gravatar des expéditeurs").

**The reading that closes it, on dev with a bench account that has a mail class:**

1. A mail from an outside address that HAS a Gravatar (a bench address registered on gravatar.com)
   shows that Gravatar in the inbox row and the conversation; one with none keeps its initials; a
   Canari member keeps their Canari photo (D13) and causes no Gravatar request.
2. The device's network log holds requests to `/api/mls/mail/gravatar?h=` only - none to any
   `gravatar.com` host - each carrying a 64-hex hash and no `@`.
3. Reloading and reopening the inbox within the day: chat-delivery's log shows `cache hit` for those
   hashes and no new Gravatar request; its lines carry no hash and no prefix of one; nginx's
   access line reads `/api/mls/mail/gravatar?query-redacted`.
4. Switched OFF in Preferences: every non-member shows initials, and no `/api/mls/mail/gravatar`
   request leaves the device; switched back on, the faces return.
5. No row jumps when a Gravatar lands (the initials are replaced in the same box).
6. Switched OFF while a long inbox is still loading faces: the network log shows no
   `/api/mls/mail/gravatar` request after the gesture. Closing the mailbox (D8) or signing out and
   back in leaves the switch OFF.
