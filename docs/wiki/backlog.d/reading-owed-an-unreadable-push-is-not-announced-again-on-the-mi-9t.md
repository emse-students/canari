## Reading owed - P2 - a message whose push could not be decrypted is not announced again when the app opens, on the Mi 9T

target: 1.8.4

**Built (2026-12-01), verified by the JVM suite and by COMPILING only**
([mobile](../frontend/mobile.md#what-the-shade-cannot-remember)): the generic line of a push that
could not be decrypted is recorded in the announced set by its server instant, and the app's later
post of the same message either replaces that line silently at its place (still in the shade) or
posts nothing (swiped). Owner report of 2026-12-01: the evening's message notices posted again when
Canari was opened in the morning.

**The reading that closes it**, on the Mi 9T with the build that carries it:

1. App in the background, a DM sent from a web seat whose push the phone cannot decrypt - a message
   too long to ride inline (its ciphertext is fetched) sent while the background fetch fails, or a
   peer commit in the conversation just before the message, with the commit fetch failing. The
   shade shows the generic line; logcat or the in-app `[NATIVE_PUSH]` lines name the outcome.
2. Open the app on a route that does not show that conversation (`/posts`). Expected: the generic
   line becomes the real text with NO sound and NO heads-up (`replaced silently at its place`), and
   `dumpsys notification --noredact` shows one line for that message, not two.
3. Repeat with the generic line swiped away before opening. Expected: nothing is posted
   (`already announced -> nothing posted`).
4. Control: a DM whose push DID decrypt, app opened afterwards - still one line, no alert (measured
   PASS on `1.8.4-alpha.8`, the drain logs `0 added, 2 upgraded`).
