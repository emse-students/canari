## Reading owed - a passing-computer sign-in leaves no device and no local copy

target: 1.8.6

Built for `1.8.7` ([visitor-sign-in](../visitor-sign-in.md)). Reading on dev, in a desktop browser with a
test account, once the pre-release carrying it is deployed:

1. Tick « Ordinateur de passage », sign in, unlock: the PIN gate shows no « Rester connecté »; a message
   sent and received; the session listed with `visitor: true` in `GET /api/auth/sessions`.
2. Sign out: chat-delivery logs `[VISITOR_END]` for the device; the bench phone's next roster pass removes
   its leaf; the browser's IndexedDB holds no `CanariDB*_<user>` store.
3. With a SECOND, ordinary account kept in the same browser profile: a passing sign-in and sign-out of
   the test account leave the ordinary account's stores and session intact; a passing sign-in of the
   ordinary account itself is refused with the « garde déjà votre compte » message.
4. Again, then CLOSE the browser instead: reopen the site - the refresh is refused and the console logs
   `[VISITOR] The passing-computer session ... has ended - erasing`; twelve hours later (or the sweep
   after an `expiresAt` moved back on dev) `[VISITOR] ... reached their deadline` and `[VISITOR_END]`.
5. A tab left open: no refresh carries the session past twelve hours from the sign-in.
