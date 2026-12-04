## Reading owed - a passing-computer sign-in leaves no device and no local copy

target: 1.8.6

Built for `1.8.7` ([visitor-sign-in](../visitor-sign-in.md)). Reading on dev, in a desktop browser with a
test account, once the pre-release carrying it is deployed:

1. Tick « Ordinateur de passage », sign in, unlock: the PIN gate shows no « Rester connecté »; a message
   sent and received; the session listed with `visitor: true` in `GET /api/auth/sessions`.
2. Sign out: chat-delivery logs `[VISITOR_END]` for the device; the bench phone's next roster pass removes
   its leaf; the browser's IndexedDB holds no `CanariDB*_<user>` store.
3. Again, then CLOSE the browser instead: reopen the site - the refresh is refused and the console logs
   `[VISITOR] The passing-computer session ... has ended - erasing`; twelve hours later (or the sweep
   after an `expiresAt` moved back on dev) `[VISITOR] ... reached their idle deadline` and `[VISITOR_END]`.
4. A second account's ordinary session in another browser profile keeps its stores throughout.
